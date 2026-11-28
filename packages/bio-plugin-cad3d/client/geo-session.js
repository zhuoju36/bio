/**
 * 几何文档的**客户端会话**：数据在服务端，选择/忙闲/错误在这里。
 *
 * ```
 * 命令 / 对话框 / 面板 ─┐
 *                      ├─ geoSession ── /api/geo/* ── bio-geo-model
 * 视口覆盖层（three）  ─┘   ├─ document（服务端返回的整份文档）
 *                          ├─ history（canUndo / canRedo / depth）
 *                          ├─ selectedId（视口与列表共享同一份选择）
 *                          └─ 失败原文（命令/对话框直接显示，不加工）
 * ```
 *
 * 本文件不 import three、不碰 DOM，因此能在 Node 里用 mock fetch 直接测。
 * 所有动作返回 `{ok:false, code, message}` 而不是抛异常；409 额外带
 * `referrers`，命令据此把"被谁引用"原样告诉用户。
 *
 * 关键约束：
 *  - **没有文档不伪造对象**：未加载时写操作直接拒绝；
 *  - 每次成功写入都用响应里的 `document` 整体替换，不在客户端做增量合并——
 *    服务端才是 id/计数器/引用的唯一事实来源；
 *  - undo/redo 后如果选中的对象已不存在，选择自动清空。
 */

import { GEO_KIND_LABELS, isArchDocument, objectCount } from './geo-model.js'

/** `/api/geo/*` 端点（与 docs/p169-geo-foundation.md §4 一致）。 */
export const GEO_ENDPOINTS = Object.freeze({
  state: '/api/geo/state',
  objects: '/api/geo/objects',
  update: '/api/geo/update',
  delete: '/api/geo/delete',
  undo: '/api/geo/undo',
  redo: '/api/geo/redo',
  save: '/api/geo/save',
  open: '/api/geo/open',
  new: '/api/geo/new',
})

const EMPTY_HISTORY = Object.freeze({ canUndo: false, canRedo: false, depth: 0 })

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function emptyState() {
  return {
    document: null,
    history: { ...EMPTY_HISTORY },
    selectedId: null,
    loaded: false,
    busy: false,
    status: 'idle',
    lastError: null,
  }
}

function normalizeHistory(value) {
  if (!isRecord(value)) return { ...EMPTY_HISTORY }
  const history = {
    canUndo: value.canUndo === true,
    canRedo: value.canRedo === true,
    depth: Number.isInteger(value.depth) && value.depth >= 0 ? value.depth : 0,
  }
  if (typeof value.undoLabel === 'string' && value.undoLabel !== '') history.undoLabel = value.undoLabel
  if (typeof value.redoLabel === 'string' && value.redoLabel !== '') history.redoLabel = value.redoLabel
  return history
}

/** 引用者列表 → `cv-1 直线、sf-3 面`（没有名称时用类型名）。 */
export function formatReferrers(referrers) {
  if (!Array.isArray(referrers)) return ''
  const parts = []
  for (const referrer of referrers) {
    if (!isRecord(referrer) || typeof referrer.id !== 'string' || referrer.id === '') continue
    if (typeof referrer.name === 'string' && referrer.name.trim() !== '') {
      parts.push(`${referrer.id}（${referrer.name.trim()}）`)
      continue
    }
    const kind = typeof referrer.kind === 'string' ? referrer.kind : ''
    const label = GEO_KIND_LABELS[kind] ?? kind
    parts.push(label === '' ? referrer.id : `${referrer.id} ${label}`)
  }
  return parts.join('、')
}

/**
 * 创建几何会话。
 *
 * @param {object} [options]
 * @param {(path:string, init?:object)=>Promise<Response>} [options.fetchImpl]
 * @param {(message:string, kind?:string)=>void} [options.notify]
 * @param {(snapshot:object)=>void} [options.onChange] 每次状态变化回调（测试用）
 */
export function createGeoSession(options = {}) {
  const fetchImpl =
    typeof options.fetchImpl === 'function'
      ? options.fetchImpl
      : (path, init) => globalThis.fetch(path, init)
  const listeners = new Set()

  let state = emptyState()

  function snapshot() {
    return {
      document: state.document,
      history: { ...state.history },
      selectedId: state.selectedId,
      loaded: state.loaded,
      busy: state.busy,
      status: state.status,
      lastError: state.lastError,
      objectCount: objectCount(state.document),
    }
  }

  function emit() {
    const value = snapshot()
    for (const listener of listeners) {
      try {
        listener(value)
      } catch (error) {
        // 一个订阅者（视口/面板）出错不能拖垮其它订阅者与命令。
        console.warn('[bio-plugin-cad3d] 几何会话订阅者失败', error)
      }
    }
    options.onChange?.(value)
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  function getState() {
    return snapshot()
  }

  function fail(message, code = 'geo-request-failed', extra = {}) {
    const text =
      typeof message === 'string' && message.trim() !== '' ? message.trim() : '几何操作失败。'
    state.lastError = text
    return { ok: false, code, message: text, ...extra }
  }

  /** 把非 2xx / `{ok:false}` 折成带原文的失败；409 额外保留 referrers。 */
  function failureFromResponse(status, body) {
    const error = isRecord(body) && isRecord(body.error) ? body.error : {}
    const code =
      typeof error.code === 'string' && error.code !== ''
        ? error.code
        : status > 0
          ? `geo-http-${status}`
          : 'geo-request-failed'
    let message =
      typeof error.message === 'string' && error.message.trim() !== '' ? error.message.trim() : ''
    if (message === '') {
      message =
        status >= 500
          ? `几何服务暂时不可用（HTTP ${status}）。`
          : status > 0
            ? `几何请求失败（HTTP ${status}）。`
            : '几何请求失败。'
    }
    const referrers =
      isRecord(error) && Array.isArray(error.referrers)
        ? error.referrers
            .filter((item) => isRecord(item) && typeof item.id === 'string')
            .map((item) => ({
              id: item.id,
              kind: typeof item.kind === 'string' ? item.kind : '',
              ...(typeof item.name === 'string' && item.name !== '' ? { name: item.name } : {}),
            }))
        : []
    // 服务端可能只给码不给引用者文案；客户端统一补一句，验收能直接读到 id。
    if (code === 'geo-in-use') {
      const list = formatReferrers(referrers)
      if (list !== '' && !message.includes(list)) message = `${message}（引用者：${list}）`
    }
    const result = { ok: false, code, message, status, referrers }
    if (typeof error.field === 'string' && error.field !== '') result.field = error.field
    return result
  }

  /**
   * 统一请求入口。
   *
   * @param {string} path
   * @param {{method?:string, payload?:object}} [request]
   */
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
      return fail(`几何服务请求失败：${messageOf(error)}`, 'geo-network-error')
    }
    let body = null
    try {
      body = await response.json()
    } catch {
      body = null
    }
    if (!response.ok) return failureFromResponse(response.status, body)
    if (!isRecord(body) || body.ok !== true) {
      return failureFromResponse(response.status, body)
    }
    return { ok: true, payload: body }
  }

  function selectedStillExists(document, id) {
    if (id === null || !isArchDocument(document)) return null
    return document.objects.some((object) => object?.id === id) ? id : null
  }

  /**
   * 用响应里的 document/history 整体替换状态。
   *
   * @param {object} payload
   * @param {{select?:string|null, keepSelection?:boolean}} [selection]
   */
  function applyDocument(payload, selection = {}) {
    if (!isArchDocument(payload?.document)) {
      return fail('几何服务返回的文档无法识别。', 'geo-invalid-response')
    }
    const previousSelection = state.selectedId
    state.document = payload.document
    state.history = normalizeHistory(payload.history)
    state.loaded = true
    state.status = 'ready'
    state.lastError = null
    if (selection.select !== undefined) {
      state.selectedId = selection.select
    } else if (selection.keepSelection !== true) {
      state.selectedId = null
    } else {
      state.selectedId = selectedStillExists(payload.document, previousSelection)
    }
    state.selectedId = selectedStillExists(payload.document, state.selectedId)
    emit()
    return { ok: true, document: state.document, history: state.history }
  }

  function requireDocument() {
    if (!state.loaded || !isArchDocument(state.document)) {
      return fail('几何文档尚未加载。', 'geo-not-loaded')
    }
    return null
  }

  /** 所有写操作前的公共检查：未加载 / 忙时直接拒绝，不发请求。 */
  function guardWrite() {
    const missing = requireDocument()
    if (missing !== null) return missing
    if (state.busy) return fail('正在执行其它几何操作，请稍候。', 'geo-busy')
    return null
  }

  async function withBusy(task) {
    state.busy = true
    emit()
    try {
      return await task()
    } finally {
      state.busy = false
      emit()
    }
  }

  /** `GET /api/geo/state`：首屏/重试读取。失败时保留上一份文档（如果有）。 */
  async function load() {
    if (state.busy) return fail('正在执行其它几何操作，请稍候。', 'geo-busy')
    state.status = state.loaded ? 'ready' : 'loading'
    emit()
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.state, { method: 'GET' })
      if (!result.ok) {
        state.status = state.loaded ? 'ready' : 'error'
        state.lastError = result.message
        emit()
        return result
      }
      return applyDocument(result.payload, { keepSelection: true })
    })
  }

  /**
   * 创建对象。
   *
   * 请求体直接由调用方给，与 `POST /api/geo/objects` 的字段白名单一一对应
   * （P170/M2a 起含曲线族；服务端拒绝多余字段，客户端不再维护第二份白名单）：
   *  - `{kind:'point', point:[x,y,z]}`；
   *  - `{kind:'line', start, end}`；
   *  - `{kind:'polyline', points:[...], closed}`；
   *  - `{kind:'circle', center, normal:[x,y,z], radius}`；
   *  - `{kind:'arc', start, through, end}`；
   *  - `{kind:'ellipse', center, normal, majorRadius, minorRadius, rotation}`（rotation 弧度）；
   *  - `{kind:'spline', fitPoints:[...], closed}`；
   *  - `{kind:'planar-surface', origin, u, v}`。
   *
   * 成功后就地选中服务端返回的新 id；响应缺 id 时用"写入前后差集"兜底。
   */
  async function create(payload) {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    if (!isRecord(payload) || typeof payload.kind !== 'string' || payload.kind === '') {
      return fail('创建几何对象需要 kind 参数。', 'geo-invalid-parameter')
    }
    const before = new Set((state.document?.objects ?? []).map((object) => object?.id))
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.objects, { payload })
      if (!result.ok) return result
      const responseId =
        typeof result.payload.id === 'string' && result.payload.id !== '' ? result.payload.id : null
      const applied = applyDocument(result.payload, {
        select: responseId ?? findNewObjectId(result.payload.document, before),
        keepSelection: false,
      })
      if (!applied.ok) return applied
      return { ok: true, id: state.selectedId, document: state.document, history: state.history }
    })
  }

  function findNewObjectId(document, before) {
    if (!isArchDocument(document)) return null
    let found = null
    for (const object of document.objects) {
      if (typeof object?.id !== 'string') continue
      if (before.has(object.id)) continue
      if (found !== null) return null
      found = object.id
    }
    return found
  }

  /**
   * `POST /api/geo/update`：patch 只带要改的字段。
   *
   * 移动点用 `{ point:[x,y,z] }`；曲线族按 kind 传各自字段（circle：
   * center/normal/radius；arc：start/through/end；ellipse：center/normal/
   * majorRadius/minorRadius/rotation；spline：fitPoints/closed），
   * 白名单由服务端按 kind 校验，前端只负责把值原样送过去。
   */
  async function update(id, patch) {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    if (typeof id !== 'string' || id === '') {
      return fail('更新几何对象需要 id。', 'geo-invalid-parameter')
    }
    if (!isRecord(patch)) return fail('更新需要 patch 对象。', 'geo-invalid-parameter')
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.update, { payload: { id, patch } })
      if (!result.ok) return result
      return applyDocument(result.payload, { keepSelection: true })
    })
  }

  /**
   * 删除对象；被引用时服务端 409（`geo-in-use`），**不自动 force**。
   * 命令据此把引用者列给用户，让用户先删引用者。
   */
  async function remove(id, options = {}) {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    if (typeof id !== 'string' || id === '') {
      return fail('删除几何对象需要 id。', 'geo-invalid-parameter')
    }
    const payload = { id }
    if (options.force === true) payload.force = true
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.delete, { payload })
      if (!result.ok) {
        if (result.code === 'geo-in-use' && result.referrers.length > 0 && !result.message.includes('引用者')) {
          const list = formatReferrers(result.referrers)
          if (list !== '') result.message = `${result.message}（引用者：${list}）`
        }
        return result
      }
      const deleted = result.payload.deleted ?? id
      const applied = applyDocument(result.payload, { keepSelection: true })
      if (!applied.ok) return applied
      return { ok: true, deleted, document: state.document, history: state.history }
    })
  }

  async function undo() {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.undo)
      if (!result.ok) return result
      return applyDocument(result.payload, { keepSelection: true })
    })
  }

  async function redo() {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.redo)
      if (!result.ok) return result
      return applyDocument(result.payload, { keepSelection: true })
    })
  }

  /** `POST /api/geo/save`：响应只有 path/savedAt，不动文档与历史。 */
  async function save() {
    const missing = requireDocument()
    if (missing !== null) return missing
    if (state.busy) return fail('正在执行其它几何操作，请稍候。', 'geo-busy')
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.save)
      if (!result.ok) return result
      const path = typeof result.payload.path === 'string' ? result.payload.path : ''
      const savedAt = typeof result.payload.savedAt === 'string' ? result.payload.savedAt : ''
      state.lastError = null
      return { ok: true, path, savedAt, document: state.document, history: state.history }
    })
  }

  /** `POST /api/geo/open`：读文件并清历史；失败保留当前文档。 */
  async function open() {
    if (state.busy) return fail('正在执行其它几何操作，请稍候。', 'geo-busy')
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.open)
      if (!result.ok) return result
      return applyDocument(result.payload, { keepSelection: false })
    })
  }

  /** `POST /api/geo/new`：空文档、清历史；成功后清空选择。 */
  async function newDocument() {
    if (state.busy) return fail('正在执行其它几何操作，请稍候。', 'geo-busy')
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.new)
      if (!result.ok) return result
      return applyDocument(result.payload, { keepSelection: false })
    })
  }

  /**
   * 设置当前选择（视口点选 / 列表点击共用）。
   * 无效 id（对象已不存在）按清空处理，避免属性面板展示一个幽灵对象。
   */
  function select(id) {
    const next = selectedStillExists(state.document, typeof id === 'string' ? id : null)
    if (next === state.selectedId) return next
    state.selectedId = next
    emit()
    return next
  }

  /** 当前选中对象的 id；没有选中时 null。 */
  function getSelectedId() {
    return state.selectedId
  }

  function release() {
    listeners.clear()
  }

  return {
    subscribe,
    getState,
    load,
    create,
    update,
    remove,
    undo,
    redo,
    save,
    open,
    new: newDocument,
    newDocument,
    select,
    getSelectedId,
    release,
    // 供命令外的宿主/验收读原文；不参与 UI 文案。
    endpoints: GEO_ENDPOINTS,
  }
}
