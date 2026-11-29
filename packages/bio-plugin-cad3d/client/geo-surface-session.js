/**
 * 曲面内核会话（P172/M3）：**文档曲面 → 内核 surface → 显示网格**的纯逻辑层。
 *
 * ```
 * 文档（/api/geo/state）
 *   └─ 每个曲面对象 ── GET  /api/geo/surface-spec?objectId=sf-1
 *                     POST /api/geo/surface           （请求体就是 spec）
 *                     POST /api/geo/surface/tessellate（取 mesh + 面积）
 *                     POST /api/geo/surface/dispose   （删除对象/定义变化/退出）
 * ```
 *
 * 拆成独立会话（而不是塞进 `geo-viewport.js`）的理由：
 *  - 请求序列、缓存与错误映射要能在 Node 里用 mock fetch 单测，不加载 three/DOM；
 *  - 视口与面板共享同一份内核状态，面积（面板）与网格（视口）不会各拉一次；
 *  - 内核是**可选能力**：503/网络错误只进 `error` 字段并如实显示，不伪造网格或面积。
 *
 * 缓存键是 `surfaceDefinitionSignature`（几何签名，含引用点坐标）：引用点没动、
 * 参数没变时一个请求都不发；定义变了才 dispose 旧面并重建。改颜色/改名/换图层
 * 不触发重建——那些不是内核几何。
 *
 * 本文件不 import three、不碰 DOM。
 */

import {
  isArchDocument,
  isSurfaceObject,
  surfaceDefinitionSignature,
} from './geo-model.js'

/** 曲面内核端点（与 `examples/bio-demo-web/server.ts` 的 P172 路由一致）。 */
export const GEO_SURFACE_ENDPOINTS = Object.freeze({
  spec: '/api/geo/surface-spec',
  create: '/api/geo/surface',
  tessellate: '/api/geo/surface/tessellate',
  dispose: '/api/geo/surface/dispose',
})

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function specPath(objectId) {
  return `${GEO_SURFACE_ENDPOINTS.spec}?objectId=${encodeURIComponent(objectId)}`
}

/**
 * 非 2xx / `{ok:false}` → 带原文的失败。
 *
 * 内核错误（503、solid-*）的 message 是用户能看懂的原因，**原样保留**；
 * 只有服务端没给 message 时才按状态码补一句可操作的兜底。
 */
function failureFromResponse(status, body) {
  const error = isRecord(body) && isRecord(body.error) ? body.error : {}
  const code =
    typeof error.code === 'string' && error.code !== ''
      ? error.code
      : status > 0
        ? `geo-http-${status}`
        : 'surface-request-failed'
  let message =
    typeof error.message === 'string' && error.message.trim() !== '' ? error.message.trim() : ''
  if (message === '') {
    message =
      status >= 500
        ? `曲面内核暂时不可用（HTTP ${status}）。`
        : status > 0
          ? `曲面内核请求失败（HTTP ${status}）。`
          : '曲面内核请求失败。'
  }
  const result = { ok: false, code, message, status }
  if (typeof error.field === 'string' && error.field !== '') result.field = error.field
  return result
}

/**
 * 网格的 HTTP 形态校验：positions/indices 是绘制的硬前提，缺了就不画；
 * normals/edges 可选（视图层可自己算法线）。坏响应落到 `error`，不抛异常。
 */
function normalizeMesh(value) {
  if (!isRecord(value)) return null
  if (!Array.isArray(value.positions) || !Array.isArray(value.indices)) return null
  if (value.indices.length === 0 || value.positions.length < 9) return null
  const edges = []
  if (Array.isArray(value.edges)) {
    for (const edge of value.edges) {
      if (!isRecord(edge) || !Array.isArray(edge.points)) continue
      if (edge.points.length < 6) continue
      const item = { points: edge.points }
      if (Array.isArray(edge.faceIds)) item.faceIds = edge.faceIds
      edges.push(item)
    }
  }
  return {
    positions: value.positions,
    normals: Array.isArray(value.normals) ? value.normals : [],
    indices: value.indices,
    faceOfTriangle: Array.isArray(value.faceOfTriangle) ? value.faceOfTriangle : [],
    edges,
  }
}

/** 对外可见的状态（不含 mesh，避免调试钩子每帧序列化大数组）。 */
function publicRecord(record) {
  return {
    objectId: record.objectId,
    kind: record.kind,
    definitionHash: record.definitionHash,
    surfaceId: record.surfaceId,
    area: Number.isFinite(record.area) ? record.area : null,
    info: record.info,
    faceCount: Number.isFinite(record.faceCount) ? record.faceCount : null,
    loading: record.loading === true,
    error: record.error,
    hasMesh: record.mesh !== null,
  }
}

/**
 * 创建曲面内核会话。
 *
 * @param {object} [options]
 * @param {(path:string, init?:object)=>Promise<Response>} [options.fetchImpl]
 * @param {(states:object[])=>void} [options.onChange] 每次状态变化回调（测试用）
 */
export function createGeoSurfaceSession(options = {}) {
  const fetchImpl =
    typeof options.fetchImpl === 'function'
      ? options.fetchImpl
      : (path, init) => globalThis.fetch(path, init)
  const listeners = new Set()
  /** objectId → 缓存记录；记录里带 mesh（大数组），对外只给 publicRecord。 */
  const records = new Map()
  /** 串行化 sync：文档连续变化时按到达顺序对账，避免同一对象并发建两次。 */
  let chain = Promise.resolve()
  let lastDocument = null
  let released = false

  function emit() {
    const states = state()
    for (const listener of listeners) {
      try {
        listener(states)
      } catch (error) {
        // 一个订阅者（视口/面板）出错不能拖垮内核会话。
        console.warn('[bio-plugin-cad3d] 曲面会话订阅者失败', error)
      }
    }
    options.onChange?.(states)
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  /** 每个曲面对象的内核状态（surfaceId/area/loading/error），调试钩子即读这个。 */
  function state() {
    return [...records.values()].map(publicRecord)
  }

  /** 单个对象的完整记录（含 mesh）；视图层按 id 取网格。 */
  function get(objectId) {
    return records.get(objectId)
  }

  /** 单个对象的元数据（面板/调试用，不含 mesh）。 */
  function getInfo(objectId) {
    const record = records.get(objectId)
    return record === undefined ? undefined : publicRecord(record)
  }

  async function requestJson(path, request = {}) {
    const method = request.method ?? 'POST'
    const init = {
      method,
      headers: { accept: 'application/json' },
      ...(request.payload === undefined
        ? {}
        : {
            headers: { accept: 'application/json', 'content-type': 'application/json' },
            body: JSON.stringify(request.payload),
          }),
    }
    let response
    try {
      response = await fetchImpl(path, init)
    } catch (error) {
      return {
        ok: false,
        code: 'surface-network-error',
        message: `曲面内核请求失败：${messageOf(error)}`,
        status: 0,
      }
    }
    let body = null
    try {
      body = await response.json()
    } catch {
      body = null
    }
    if (!response.ok) return failureFromResponse(response.status, body)
    if (!isRecord(body) || body.ok !== true) return failureFromResponse(response.status, body)
    return { ok: true, payload: body }
  }

  /**
   * 释放一个内核曲面。dispose 是幂等的（不存在回 `disposed:false`），
   * 失败也不该阻塞文档对账——记录已经从客户端消失，最多泄漏到 worker 重启。
   */
  async function disposeSurface(surfaceId) {
    if (typeof surfaceId !== 'string' || surfaceId === '') return
    const result = await requestJson(GEO_SURFACE_ENDPOINTS.dispose, {
      method: 'POST',
      payload: { surfaceId },
    })
    if (!result.ok) {
      console.warn(`[bio-plugin-cad3d] 释放曲面 ${surfaceId} 失败：${result.message}`)
    }
  }

  function resetGeometry(record) {
    record.surfaceId = null
    record.mesh = null
    record.area = undefined
    record.info = null
    record.faceCount = undefined
  }

  /**
   * 保证一个曲面对象有最新的内核面与网格。
   *
   * 签名相同直接命中缓存（零请求）；签名不同才 dispose 旧面并走
   * spec → create → tessellate。每一步失败都把**服务端原文**写进 error 并结束，
   * 不拿上一版网格冒充当前定义。
   */
  async function ensureSurface(document, object) {
    const signature = surfaceDefinitionSignature(document, object)
    const existing = records.get(object.id)
    if (existing !== undefined && existing.definitionHash === signature) return existing

    const record =
      existing ?? {
        objectId: object.id,
        kind: object.kind,
        definitionHash: null,
        surfaceId: null,
        mesh: null,
        area: undefined,
        info: null,
        faceCount: undefined,
        loading: false,
        error: null,
      }
    record.kind = object.kind
    record.loading = true
    record.error = null
    records.set(object.id, record)
    emit()

    // 定义变了：旧内核面先释放，避免视口叠着两张不同定义的网格。
    if (typeof record.surfaceId === 'string' && record.surfaceId !== '') {
      const previous = record.surfaceId
      resetGeometry(record)
      await disposeSurface(previous)
      if (released) return record
    }

    const spec = await requestJson(specPath(object.id), { method: 'GET' })
    if (!spec.ok) {
      record.loading = false
      record.error = spec.message
      // 失败也记签名：同一份坏文档不要在每个会话事件上重试成请求风暴；
      // 文档一改签名就变，会自然重试。
      record.definitionHash = signature
      emit()
      return record
    }
    if (released) return record

    if (!isRecord(spec.payload.spec)) {
      // trimmed-surface / joined-surface 没有单一 spec，返回 {steps, sourceIds}：
      // 内核按曲线修剪尚未接线，如实提示而不是伪造网格。
      const isHistorySurface = Array.isArray(spec.payload.steps)
      record.loading = false
      record.error = isHistorySurface
        ? '该曲面是修剪/缝合历史（trimmed/joined）：内核按曲线修剪尚未接线，暂不能显示网格。'
        : 'surface-spec 响应缺少 spec，无法建内核面。'
      record.definitionHash = signature
      emit()
      return record
    }

    const created = await requestJson(GEO_SURFACE_ENDPOINTS.create, {
      method: 'POST',
      payload: spec.payload.spec,
    })
    if (!created.ok) {
      record.loading = false
      record.error = created.message
      record.definitionHash = signature
      emit()
      return record
    }
    const surface = isRecord(created.payload.surface) ? created.payload.surface : null
    if (surface === null || typeof surface.surfaceId !== 'string' || surface.surfaceId === '') {
      record.loading = false
      record.error = '曲面内核返回的 surface 缺少 surfaceId。'
      record.definitionHash = signature
      emit()
      return record
    }
    record.surfaceId = surface.surfaceId
    record.info = surface
    if (Number.isFinite(surface.area)) record.area = surface.area
    if (Number.isFinite(surface.faceCount)) record.faceCount = surface.faceCount
    if (released) {
      // 会话已释放（profile 切换/页面卸载）：把刚建的面还回去，不泄漏内核资源。
      const orphan = record.surfaceId
      resetGeometry(record)
      await disposeSurface(orphan)
      return record
    }

    const tessellated = await requestJson(GEO_SURFACE_ENDPOINTS.tessellate, {
      method: 'POST',
      payload: { surfaceId: record.surfaceId },
    })
    if (!tessellated.ok) {
      // 面积已经拿到：保留 info/area（面板能显示），只是没有网格可画。
      record.loading = false
      record.error = tessellated.message
      record.definitionHash = signature
      emit()
      return record
    }
    const mesh = normalizeMesh(tessellated.payload.mesh)
    if (mesh === null) {
      record.loading = false
      record.error = '曲面内核返回的网格无法识别（缺 positions/indices）。'
      record.definitionHash = signature
      emit()
      return record
    }
    record.mesh = mesh
    if (Number.isFinite(tessellated.payload.faceCount)) {
      record.faceCount = tessellated.payload.faceCount
    }
    record.loading = false
    record.error = null
    record.definitionHash = signature
    emit()
    return record
  }

  async function run(document) {
    lastDocument = document
    if (released) {
      return { ok: false, code: 'surface-released', message: '曲面内核会话已释放。' }
    }
    const objects = isArchDocument(document)
      ? document.objects.filter((object) => isSurfaceObject(object))
      : []
    const targetIds = new Set(objects.map((object) => object.id))

    // 对象删除/换文档：释放它占的内核面。先删记录再发请求，避免对账中途
    // 又把已删除对象当成缓存命中。
    for (const [objectId, record] of [...records]) {
      if (targetIds.has(objectId)) continue
      records.delete(objectId)
      emit()
      if (typeof record.surfaceId === 'string' && record.surfaceId !== '') {
        await disposeSurface(record.surfaceId)
      }
    }

    for (const object of objects) {
      if (released) break
      await ensureSurface(document, object)
    }
    return { ok: true, states: state() }
  }

  /**
   * 与文档对账（视口/面板由会话事件触发；测试直接 await）。
   * 连续调用按顺序串行执行，最后一个快照决定最终状态。
   */
  function sync(document) {
    const task = chain.then(() => run(document))
    chain = task.then(
      () => undefined,
      () => undefined,
    )
    return task
  }

  /** 失败重试：清掉错误记录的签名，再用最近一次文档重跑（面板/命令可调）。 */
  function retry() {
    for (const record of records.values()) {
      if (record.error !== null) record.definitionHash = null
    }
    return sync(lastDocument)
  }

  /**
   * 保证**指定**文档曲面已有内核面，返回它的 `surface-N`（命令入口用）。
   *
   * 与 `sync` 共用串行链和缓存：签名没变时零请求；记录处于错误态时清签名重试
   * ——用户显式点了命令，不应被上一次瞬时失败一直挡住。失败返回 `{ok:false}`，
   * `message` 是服务端原文，命令层直接显示，不伪造 surfaceId。
   *
   * 传入 `document` 是因为命令可能先于首次 `sync` 到达；没有文档时按未找到处理，
   * 不缓存在 `lastDocument` 里制造假状态。
   *
   * @param {string} objectId 文档曲面对象 id（`sf-N`）
   * @param {object} [document] 当前文档快照；缺省用最近一次 sync 的文档
   */
  function ensure(objectId, document = lastDocument) {
    const task = chain.then(async () => {
      if (released) {
        return { ok: false, code: 'surface-released', message: '曲面内核会话已释放。' }
      }
      if (typeof objectId !== 'string' || objectId === '') {
        return {
          ok: false,
          code: 'surface-invalid-parameter',
          message: '需要非空的曲面对象 id（sf-N）。',
        }
      }
      const snapshot = isArchDocument(document) ? document : null
      const object = snapshot?.objects.find((candidate) => candidate.id === objectId)
      if (object === undefined) {
        return {
          ok: false,
          code: 'surface-not-found',
          message: `未找到曲面对象 ${objectId}（可能已被删除）。`,
        }
      }
      if (!isSurfaceObject(object)) {
        return {
          ok: false,
          code: 'surface-not-found',
          message: `对象 ${objectId} 不是曲面（kind=${String(object.kind)}），不能送内核。`,
        }
      }
      const existing = records.get(objectId)
      // 显式 ensure 视为一次重试：上次失败留下的定义签名不应继续命中缓存。
      if (existing !== undefined && existing.error !== null) existing.definitionHash = null
      lastDocument = snapshot
      const record = await ensureSurface(snapshot, object)
      if (record.error !== null) {
        return { ok: false, code: 'surface-ensure-failed', message: record.error }
      }
      if (typeof record.surfaceId !== 'string' || record.surfaceId === '') {
        return {
          ok: false,
          code: 'surface-ensure-failed',
          message: `曲面 ${objectId} 尚未在内核就绪。`,
        }
      }
      return {
        ok: true,
        objectId,
        surfaceId: record.surfaceId,
        area: Number.isFinite(record.area) ? record.area : null,
        faceCount: Number.isFinite(record.faceCount) ? record.faceCount : null,
        hasMesh: record.mesh !== null,
      }
    })
    chain = task.then(
      () => undefined,
      () => undefined,
    )
    return task
  }

  /** 释放全部内核曲面（删除全部对象/插件卸载/新文档）。 */
  async function disposeAll() {
    const pending = [...records.values()]
    records.clear()
    emit()
    for (const record of pending) {
      if (typeof record.surfaceId === 'string' && record.surfaceId !== '') {
        await disposeSurface(record.surfaceId)
      }
    }
    return { ok: true, disposed: pending.length }
  }

  /** 结束会话：不再接受 sync；监听者清空（内核面由 disposeAll 先行释放）。 */
  function release() {
    released = true
    listeners.clear()
    records.clear()
  }

  return {
    subscribe,
    state,
    get,
    getInfo,
    sync,
    ensure,
    retry,
    disposeAll,
    release,
    endpoints: GEO_SURFACE_ENDPOINTS,
  }
}
