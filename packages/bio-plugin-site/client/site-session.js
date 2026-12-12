/**
 * 场地会话：把纯函数契约接到 `bio-geo` 的 HTTP 上（ADR-0065 M0）。
 *
 * 依赖**注入的 `fetch`**（浏览器传 `globalThis.fetch`，测试传假实现），因此
 * 本文件在 Node 与浏览器里跑的是同一份逻辑；不 import DOM / three / bio-ui。
 *
 * 所有失败都返回 `{ ok: false, message }`，不抛异常——插件是服务端原样下发
 * 的浏览器模块，一次网络抖动不该让面板/装配炸掉。HTTP 非 2xx 时会带上
 * `status`，方便 UI 区分"没数据"与"服务端坏了"。
 *
 * ## 写路径与 undo
 *
 * - `writeContext`：一次 `POST /api/geo/document` = **一条 undo**。写之前先
 *   `GET /api/geo/state`，把文档里**其它** `userStrings` 原样合并回去（该接口
 *   是整体替换语义，只发一个键会把别的插件/用户的键清空）。
 * - `bindBoundary`：给对象写 `bio.site.role`（`POST /api/geo/update`）与文档写
 *   `siteBoundary`（`POST /api/geo/document`）是两个不同的写入端点，**无法合并
 *   进同一条 undo**；M0 如实做成两次写，README 已写明。任一失败都返回失败，
 *   不宣称成功（可能留下"对象有角色、文档还没写 area"的中间态，M2 的
 *   重试/修复能力再处理）。
 *
 * ## 变更推送
 *
 * 订阅方**只在本会话自己的写操作成功后**收到通知；外部（CAD 视口、另一个
 * 标签页、`.3dm` 打开）改文档**不会**自动推送。M0 不做轮询——轮询会把
 * "没变"也变成流量，还会在视口高刷新时抖动。M2 由 cad3d 的文档变更事件接入
 * （见 README「已知限制」）。
 */

import {
  SITE_STRING_KEYS,
  boundaryPolygonFromDocument,
  markRole,
  normalizeSiteContext,
  parseSiteContext,
  polygonArea2d,
  serializeSiteContext,
  siteContextFromDocument,
} from './site-context.js'

/** 这些路径与 `server.ts` 的 `/api/geo/*` 路由一一对应。 */
const STATE_URL = '/api/geo/state'
const DOCUMENT_URL = '/api/geo/document'
const UPDATE_URL = '/api/geo/update'

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 建一个场地会话。
 *
 * @param {{
 *   fetch: (input: string, init?: object) => Promise<{ok?: boolean, status?: number, json: () => Promise<unknown>}>,
 *   notify?: (message: string, kind?: 'info' | 'warn' | 'error') => void
 * }} options
 */
export function createSiteSession({ fetch, notify }) {
  if (typeof fetch !== 'function') {
    throw new TypeError('createSiteSession 需要注入 fetch 函数')
  }
  const notifyFn = typeof notify === 'function' ? notify : null

  /** 最近一次由本会话读到/写入的快照；外部改动不会更新它。 */
  let current = null
  /** @type {Set<(value: object | null) => void>} */
  const listeners = new Set()

  function report(message) {
    if (notifyFn === null) return
    try {
      notifyFn(message, 'warn')
    } catch {
      // notify 是宿主给的提示通道，它自己炸了不影响写路径。
    }
  }

  function emit(value) {
    for (const listener of [...listeners]) {
      try {
        listener(value)
      } catch (error) {
        console.error('[bio-plugin-site] site session listener 抛错：', error)
      }
    }
  }

  /** 判定 HTTP 响应是否成功；假 fetch 只给 status 也应按它判断。 */
  function responseFailed(response) {
    if (response === null || typeof response !== 'object') return true
    if (response.ok === false) return true
    const status = response.status
    return typeof status === 'number' && status >= 400
  }

  function statusOf(response) {
    const status = response !== null && typeof response === 'object' ? response.status : undefined
    return typeof status === 'number' ? status : undefined
  }

  function failure(message, status) {
    return status === undefined ? { ok: false, message } : { ok: false, message, status }
  }

  /** GET /api/geo/state → document。 */
  async function readDocument() {
    let response
    try {
      response = await fetch(STATE_URL, { method: 'GET' })
    } catch (error) {
      return failure(`读取文档失败（GET ${STATE_URL}）：${errorMessage(error)}`)
    }
    if (responseFailed(response)) {
      return failure(
        `读取文档失败（GET ${STATE_URL}）：HTTP ${String(statusOf(response) ?? 'unknown')}`,
        statusOf(response),
      )
    }
    let body
    try {
      body = await response.json()
    } catch (error) {
      return failure(`读取文档失败（GET ${STATE_URL}）：响应不是合法 JSON（${errorMessage(error)}）`)
    }
    if (!isRecord(body) || body.ok !== true) {
      return failure(`读取文档失败（GET ${STATE_URL}）：服务端没有返回 ok:true`)
    }
    if (!isRecord(body.document)) {
      return failure(`读取文档失败（GET ${STATE_URL}）：响应缺少 document`)
    }
    return { ok: true, document: body.document }
  }

  /** POST JSON；把 HTTP/网络错误统一成 `{ok:false,message,status?}`。 */
  async function postJson(path, body) {
    let response
    try {
      response = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    } catch (error) {
      return failure(`写入失败（POST ${path}）：${errorMessage(error)}`)
    }
    if (responseFailed(response)) {
      return failure(
        `写入失败（POST ${path}）：HTTP ${String(statusOf(response) ?? 'unknown')}`,
        statusOf(response),
      )
    }
    let reply
    try {
      reply = await response.json()
    } catch {
      // 写成功但响应体不是 JSON（例如代理改写）：本次写入已被服务端接受，
      // 不把它降级成失败，只返回成功（调用方只需要知道写没写进去）。
      return { ok: true, body: null }
    }
    if (isRecord(reply) && reply.ok === false) {
      const error = isRecord(reply.error) ? reply.error : undefined
      const message =
        error !== undefined && typeof error.message === 'string'
          ? error.message
          : `写入失败（POST ${path}）：服务端返回 ok:false`
      return failure(message, statusOf(response))
    }
    return { ok: true, body: reply }
  }

  /** 保留文档级其它 userStrings，只替换/新增场地上下文键。 */
  function mergeDocumentContext(document, serialized) {
    const existing = isRecord(document.userStrings) ? document.userStrings : {}
    return { ...existing, [SITE_STRING_KEYS.context]: serialized }
  }

  return {
    /** 当前快照（可能过时；外部改动不推送）。 */
    get() {
      return current
    },

    /**
     * GET `/api/geo/state` → 文档级 `SiteContext`。
     *
     * 读失败返回 `{ok:false,message,status?}`；文档还没写过场地上下文也走
     * 失败分支（reason 可读）。读本身不通知订阅方（只有本会话的写才通知）。
     */
    async readContext() {
      const document = await readDocument()
      if (!document.ok) return document
      const parsed = siteContextFromDocument(document.document)
      if (!parsed.ok) return failure(parsed.reason)
      current = parsed.value
      return { ok: true, context: current }
    },

    /**
     * 写文档级 `SiteContext`（`POST /api/geo/document`）。
     *
     * 先 GET 保留其它 userStrings；成功后更新快照并通知订阅方。
     */
    async writeContext(context) {
      const normalized = normalizeSiteContext(context)
      if (!normalized.ok) {
        const message = `siteContext 不合法：${normalized.errors.join('；')}`
        report(message)
        return failure(message)
      }
      const document = await readDocument()
      if (!document.ok) {
        report(document.message)
        return document
      }
      const userStrings = mergeDocumentContext(
        document.document,
        serializeSiteContext(normalized.value),
      )
      const written = await postJson(DOCUMENT_URL, { userStrings })
      if (!written.ok) {
        report(written.message)
        return written
      }
      current = normalized.value
      emit(current)
      return { ok: true, context: current }
    },

    /**
     * 把闭合曲线对象绑定成用地红线：对象 `userStrings` 写
     * `bio.site.role = site-boundary`，文档 `userStrings` 写
     * `siteBoundary`（objectId / netArea / polygon2d）。
     *
     * 两次写、两条 undo（端点不同，见文件头）。绑定前要求文档已有可用的
     * `SiteContext`（经纬度/真北不能由绑定动作凭空造出来）。
     */
    async bindBoundary(objectId) {
      if (typeof objectId !== 'string' || objectId.trim() === '') {
        return failure('objectId 必须是非空字符串')
      }
      const document = await readDocument()
      if (!document.ok) {
        report(document.message)
        return document
      }
      const polygon = boundaryPolygonFromDocument(document.document, objectId)
      if (!polygon.ok) {
        const message = `绑定红线失败：${polygon.reason}`
        report(message)
        return failure(message)
      }
      const userStrings = isRecord(document.document.userStrings)
        ? document.document.userStrings
        : {}
      const parsed = parseSiteContext(userStrings[SITE_STRING_KEYS.context])
      if (!parsed.ok) {
        const message = `绑定红线失败：文档还没有可用的场地上下文（${parsed.reason}）；请先写入经纬度与真北`
        report(message)
        return failure(message)
      }
      const object = document.document.objects.find(
        (candidate) => isRecord(candidate) && candidate.id === objectId,
      )
      if (!isRecord(object)) {
        const message = `绑定红线失败：找不到对象 ${objectId}`
        report(message)
        return failure(message)
      }

      // 第一次写：对象角色（保留对象其它 userStrings）。
      const objectUserStrings = isRecord(object.userStrings) ? object.userStrings : {}
      const roleWritten = await postJson(UPDATE_URL, {
        id: objectId,
        patch: { userStrings: markRole(objectUserStrings, 'site-boundary') },
      })
      if (!roleWritten.ok) {
        report(roleWritten.message)
        return roleWritten
      }

      // 第二次写：文档 siteBoundary（保留其它 userStrings）。
      const nextContext = {
        ...parsed.value,
        siteBoundary: {
          objectId,
          netArea: polygonArea2d(polygon.points),
          polygon2d: polygon.points,
        },
      }
      const documentUserStrings = mergeDocumentContext(
        document.document,
        serializeSiteContext(nextContext),
      )
      const boundaryWritten = await postJson(DOCUMENT_URL, {
        userStrings: documentUserStrings,
      })
      if (!boundaryWritten.ok) {
        report(boundaryWritten.message)
        return boundaryWritten
      }

      current = nextContext
      emit(current)
      return { ok: true, context: current }
    },

    /** 订阅本会话写操作后的快照；返回退订。 */
    subscribe(listener) {
      if (typeof listener !== 'function') {
        throw new TypeError('session.subscribe(listener) 需要函数')
      }
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    /** 清空订阅（插件卸载时调用；不发起网络请求）。 */
    dispose() {
      listeners.clear()
      current = null
    },
  }
}
