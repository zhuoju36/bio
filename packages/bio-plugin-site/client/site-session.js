/**
 * 场地会话：把纯函数契约接到 `bio-geo` 的 HTTP 上（ADR-0065 M0；M2 追加
 * `writeContextPatch`，供遮挡体标记/地形在**文档最新上下文**上打补丁）。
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
 *
 * ## M1 追加：退界线生成（`generateSetback`）
 *
 * ```text
 * GET  /api/geo/state           读红线多边形（M0 的 boundaryPolygonFromDocument）
 * POST /api/geo/script          create 退界线 + update 写 bio.site.role='setback'
 *                               = 同一次提交，**一条 undo**
 * POST /api/geo/document        写 constraints.setbackRules = 第二条 undo
 * ```
 *
 * 为什么用 `script` 而不是"先 create 再 update"：退界线的角色标记是新对象的
 * 一部分，两步写会留下"线建好了、角色还没写"的中间态，而且多一条 undo。
 * `/api/geo/script` 允许后一个动作看见前一个动作的结果，所以可以先 create、
 * 再按 `cv-{counters.curve+1}` 给同一条新线打角色。
 *
 * **id 预测**：`nextGeoObjectId('polyline', counters) = 'cv-' + (counters.curve+1)`，
 * 而 `counters` 来自同一次 GET 的文档。极端情况下（读到状态与提交之间别的
 * 客户端也建了曲线）预测会落空，此时整条脚本**原子失败、零写入**，这里退回
 * "先 create 再 update"的两步路径（三条 undo），不重试脚本、不猜第二次 id。
 *
 * **图层**：`POST /api/geo/objects` 与脚本 create 都不接受 `layerId`，新对象一律
 * 落进**当前图层**（`document.currentLayerId`）。"图层沿用红线"因此**没有**
 * 在 M1 做到；要改图层只能再发一次 `/api/geo/layers/assign`（又一条 undo），
 * 本模块不做这件悄悄改图层的事。README「已知限制」已写明。
 */

import { t } from './i18n.js'
import {
  SITE_STRING_KEYS,
  boundaryPolygonFromDocument,
  markRole,
  normalizeSiteContext,
  parseSiteContext,
  polygonArea2d,
  serializeSiteContext,
  siteContextFromDocument,
} from '@building-in-one/bio-site-context'
import { offsetPolygon2d } from './offset-polygon.js'

/** 这些路径与 `server.ts` 的 `/api/geo/*` 路由一一对应。 */
const STATE_URL = '/api/geo/state'
const DOCUMENT_URL = '/api/geo/document'
const UPDATE_URL = '/api/geo/update'
const OBJECTS_URL = '/api/geo/objects'
const SCRIPT_URL = '/api/geo/script'

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 对象顶点所在的 Z（mm）：包络底面与退界线都在红线的水平面上。
 *
 * 读不到（圆弧/复合曲线/坏数据）按 0——M1 只支持平坦红线；有高程需求是 M2
 * 地形的事，这里不猜。
 */
function objectBaseZ(object) {
  if (!isRecord(object)) return 0
  const vertices = object.vertices
  if (!Array.isArray(vertices) || !Array.isArray(vertices[0])) return 0
  const z = vertices[0][2]
  return typeof z === 'number' && Number.isFinite(z) ? z : 0
}

/**
 * 把生成退界线时**实际用到的**逐边距离写成 M0 的 `constraints.setbackRules`。
 *
 * M0 的规则形状只有 `{default?, bySide?}`（`normalizeSetbackRules` 会丢掉其它
 * 字段），所以逐边距离用 `bySide['edge-N']` 表达（口径见 `offset-polygon.js`）：
 *
 * - 给了 `default`：只额外记与 default 不同的边；
 * - 没给 default（纯逐边/按方向规则）：**每条边**都记进 `bySide`，这样这份规则
 *   单独重放也能算出同一条退界线。
 */
function setbackRulesForDocument(rules, resolved) {
  const record = isRecord(rules) ? rules : {}
  const defaultDistance =
    typeof record.default === 'number' && Number.isFinite(record.default) && record.default > 0
      ? record.default
      : undefined
  /** @type {Record<string, number>} */
  const bySide = {}
  for (let index = 0; index < resolved.distances.length; index += 1) {
    const distance = resolved.distances[index]
    if (defaultDistance !== undefined && Math.abs(distance - defaultDistance) <= 1e-9) continue
    bySide[`edge-${index + 1}`] = distance
  }
  /** @type {Record<string, unknown>} */
  const documentRules = {}
  if (defaultDistance !== undefined) documentRules.default = defaultDistance
  if (Object.keys(bySide).length > 0) documentRules.bySide = bySide
  return documentRules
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
    throw new TypeError(t("site.createsitesession-needs-an-injected-fetch"))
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
  async function fetchDocument() {
    let response
    try {
      response = await fetch(STATE_URL, { method: 'GET' })
    } catch (error) {
      return failure(t("site.failed-to-read-the-document-get-0-1", { 0: STATE_URL, 1: errorMessage(error) }))
    }
    if (responseFailed(response)) {
      return failure(
        t("site.failed-to-read-the-document-get-0-http-1", { 0: STATE_URL, 1: String(statusOf(response) ?? 'unknown') }),
        statusOf(response),
      )
    }
    let body
    try {
      body = await response.json()
    } catch (error) {
      return failure(t("site.failed-to-read-the-document-get-0-response-is", { 0: STATE_URL, 1: errorMessage(error) }))
    }
    if (!isRecord(body) || body.ok !== true) {
      return failure(t("site.failed-to-read-the-document-get-0-the-server", { 0: STATE_URL }))
    }
    if (!isRecord(body.document)) {
      return failure(t("site.failed-to-read-the-document-get-0-the-response", { 0: STATE_URL }))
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
      return failure(t("site.write-failed-post-0-1", { 0: path, 1: errorMessage(error) }))
    }
    if (responseFailed(response)) {
      return failure(
        t("site.write-failed-post-0-http-1", { 0: path, 1: String(statusOf(response) ?? 'unknown') }),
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
          : t("site.write-failed-post-0-the-server-returned-ok-false", { 0: path })
      return failure(message, statusOf(response))
    }
    return { ok: true, body: reply }
  }

  /** 保留文档级其它 userStrings，只替换/新增场地上下文键。 */
  function mergeDocumentContext(document, serialized) {
    const existing = isRecord(document.userStrings) ? document.userStrings : {}
    return { ...existing, [SITE_STRING_KEYS.context]: serialized }
  }

  /**
   * 写文档级 `SiteContext`：先 GET 保留其它 userStrings，再一次 POST（一条 undo）。
   *
   * @param {object} context
   */
  async function writeContextInternal(context) {
    const normalized = normalizeSiteContext(context)
    if (!normalized.ok) {
      const message = t("site.invalid-sitecontext-0", { 0: normalized.errors.join('；') })
      report(message)
      return failure(message)
    }
    const document = await fetchDocument()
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
     * 失败分支（reason 可读）。
     *
     * **成功读到时必须通知订阅方**：首屏恢复是消费方（sunlight/metrics）第一次
     * 拿到真实真北/净用地的唯一时机。早先版本"读不通知"，结果 metrics 在页面
     * 刷新后永远看到 null（真机验收发现）；恢复出来的值对订阅方就是新信息。
     */
    async readContext() {
      const document = await fetchDocument()
      if (!document.ok) return document
      const parsed = siteContextFromDocument(document.document)
      if (!parsed.ok) return failure(parsed.reason)
      current = parsed.value
      emit(current)
      return { ok: true, context: current }
    },

    /**
     * GET `/api/geo/state` → 文档快照（**只读**：不进会话快照、不通知订阅方）。
     *
     * 面板用它列出"文档里所有闭合对象"（红线候选）并读对象级 `bio.site.role`；
     * 文档可能很大，所以只返回这次读取的结果，不在这里缓存第二份几何。
     */
    async readDocument() {
      return await fetchDocument()
    },

    /**
     * 写文档级 `SiteContext`（`POST /api/geo/document`）。
     *
     * 先 GET 保留其它 userStrings；成功后更新快照并通知订阅方。
     */
    writeContext: writeContextInternal,

    /**
     * 在当前文档上下文上打一个浅补丁再写回（M2：遮挡体标记 / 地形）。
     *
     * 与 `writeContext` 一样是**一条 undo**，区别是补丁以**文档里的最新上下文**
     * 为基准，而不是调用方可能已经过时的 `state.context`；`undefined` 值表示
     * 删除该字段（例如清空地形）。文档还没有上下文时返回可读失败，不凭空造
     * 一个没有任何场地参数的上下文。
     *
     * @param {Record<string, unknown>} patch
     */
    async writeContextPatch(patch) {
      if (patch === null || typeof patch !== 'object') {
        return failure(t("site.writecontextpatch-needs-an-object-patch"))
      }
      const document = await fetchDocument()
      if (!document.ok) {
        report(document.message)
        return document
      }
      const parsed = siteContextFromDocument(document.document)
      if (!parsed.ok) {
        const message =
          t("site.the-document-has-no-usable-site-context-0-write", { 0: parsed.reason })
        report(message)
        return failure(message)
      }
      const merged = { ...parsed.value }
      for (const key of Object.keys(patch)) {
        if (patch[key] === undefined) delete merged[key]
        else merged[key] = patch[key]
      }
      return writeContextInternal(merged)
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
        return failure(t("site.objectid-must-be-a-non-empty-string"))
      }
      const document = await fetchDocument()
      if (!document.ok) {
        report(document.message)
        return document
      }
      const polygon = boundaryPolygonFromDocument(document.document, objectId)
      if (!polygon.ok) {
        const message = t("site.failed-to-bind-the-boundary-0", { 0: polygon.reason })
        report(message)
        return failure(message)
      }
      const userStrings = isRecord(document.document.userStrings)
        ? document.document.userStrings
        : {}
      const parsed = parseSiteContext(userStrings[SITE_STRING_KEYS.context])
      if (!parsed.ok) {
        const message = t("site.failed-to-bind-the-boundary-the-document-has-no", { 0: parsed.reason })
        report(message)
        return failure(message)
      }
      const object = document.document.objects.find(
        (candidate) => isRecord(candidate) && candidate.id === objectId,
      )
      if (!isRecord(object)) {
        const message = t("site.failed-to-bind-the-boundary-object-0-was-not", { 0: objectId })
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

    /**
     * 按退距规则生成**退界控制线**（红线向内偏移），并写回文档。
     *
     * 写路径（见文件头）：
     *
     *  1. `POST /api/geo/script`：create 闭合折线 + update 同一对象的
     *     `bio.site.role='setback'`——同一次提交，**一条 undo**；
     *  2. `POST /api/geo/document`：`constraints.setbackRules`——**第二条 undo**。
     *
     * 脚本失败（id 预测落空等）时退回"create + update"两步（共三条 undo），
     * 返回的 `undoCount` 如实告诉调用方这次是几条。
     *
     * 偏移本身用纯函数 `offsetPolygon2d`（内缩 / miter / 尖角截断 / 自交校验）；
     * 失败时**不创建任何对象**，只返回可读 reason。
     *
     * @param {{objectId: string, rules: object}} options
     * @returns {Promise<
     *   {ok:true, context:object, objectId:string, polygon:number[][], area:number,
     *    warnings:object[], undoCount:number, rules:object}
     *   | {ok:false, message:string, status?:number}>}
     */
    async generateSetback(options) {
      const objectId = options?.objectId
      if (typeof objectId !== 'string' || objectId.trim() === '') {
        return failure(t("site.bind-a-site-boundary-before-generating-a-2"))
      }
      const document = await fetchDocument()
      if (!document.ok) {
        report(document.message)
        return document
      }
      const polygon = boundaryPolygonFromDocument(document.document, objectId)
      if (!polygon.ok) {
        const message = t("site.failed-to-generate-the-setback-line-0", { 0: polygon.reason })
        report(message)
        return failure(message)
      }
      const userStrings = isRecord(document.document.userStrings) ? document.document.userStrings : {}
      const parsed = parseSiteContext(userStrings[SITE_STRING_KEYS.context])
      if (!parsed.ok) {
        const message = t("site.failed-to-generate-the-setback-line-the", { 0: parsed.reason })
        report(message)
        return failure(message)
      }

      const offset = offsetPolygon2d(polygon.points, options.rules ?? {})
      if (!offset.ok) {
        const message = t("site.failed-to-generate-the-setback-0", { 0: offset.reason })
        report(message)
        return failure(message)
      }

      const object = document.document.objects.find(
        (candidate) => isRecord(candidate) && candidate.id === objectId,
      )
      if (!isRecord(object)) {
        const message = t("site.failed-to-generate-the-setback-line-object-0", { 0: objectId })
        report(message)
        return failure(message)
      }
      const baseZ = objectBaseZ(object)
      const vertices = offset.points.map(([x, y]) => [x, y, baseZ])
      const createSpec = { kind: 'polyline', vertices, closed: true }
      const counters = document.document.counters
      const predictedId =
        isRecord(counters) && Number.isInteger(counters.curve)
          ? `cv-${counters.curve + 1}`
          : null

      let undoCount = 0
      let createdId = null

      // 路径 A：一次脚本事务 = create + role（一条 undo）。
      if (predictedId !== null) {
        const scriptWritten = await postJson(SCRIPT_URL, {
          actions: [
            { op: 'create', objects: [createSpec] },
            {
              op: 'update',
              patches: [{ id: predictedId, patch: { userStrings: markRole({}, 'setback') } }],
            },
          ],
        })
        if (scriptWritten.ok) {
          createdId = predictedId
          undoCount = 1
        }
        // 脚本失败是原子的（零写入），可以直接退回两步路径；不重试脚本。
      }

      // 路径 B：create + update（两条 undo）。只在路径 A 没跑成时执行。
      if (createdId === null) {
        const created = await postJson(OBJECTS_URL, { objects: [createSpec] })
        if (!created.ok) {
          report(created.message)
          return created
        }
        const id = isRecord(created.body) && typeof created.body.id === 'string' ? created.body.id : null
        if (id === null) {
          const message = t("site.failed-to-generate-the-setback-line-the-create")
          report(message)
          return failure(message)
        }
        const roleWritten = await postJson(UPDATE_URL, {
          id,
          patch: { userStrings: markRole({}, 'setback') },
        })
        if (!roleWritten.ok) {
          report(roleWritten.message)
          return roleWritten
        }
        createdId = id
        undoCount = 2
      }

      // 文档级：constraints.setbackRules（第二条 undo）。
      const setbackRules = setbackRulesForDocument(options.rules ?? {}, offset)
      const nextContext = {
        ...parsed.value,
        constraints: {
          ...(isRecord(parsed.value.constraints) ? parsed.value.constraints : {}),
          setbackRules,
        },
      }
      const documentWritten = await postJson(DOCUMENT_URL, {
        userStrings: mergeDocumentContext(
          document.document,
          serializeSiteContext(nextContext),
        ),
      })
      if (!documentWritten.ok) {
        report(documentWritten.message)
        return documentWritten
      }
      undoCount += 1

      current = nextContext
      emit(current)
      return {
        ok: true,
        context: current,
        objectId: createdId,
        polygon: offset.points,
        area: offset.area,
        warnings: offset.warnings,
        undoCount,
        rules: setbackRules,
      }
    },

    /** 订阅本会话写操作后的快照；返回退订。 */
    subscribe(listener) {
      if (typeof listener !== 'function') {
        throw new TypeError(t("site.session-subscribe-listener-needs-a-function"))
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
