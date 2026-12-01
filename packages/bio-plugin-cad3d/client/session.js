/**
 * 三维会话：**数据在服务端，界面状态在这里**。
 *
 * 视口与功能区都只和这个会话交互：
 *
 * ```
 * 命令（Ribbon） ─┐
 *                 ├─ session ── /api/solid/* ── P8.0 内核
 * 视口（three）  ─┘   ├─ kernel 状态（ready / 体数 / 内存 / 原文错误）
 *                     └─ bodies（bodyId + 归一化网格，供视口画）
 * ```
 *
 * 本文件不 import three、不碰 DOM，因此能直接在 Node 里用 mock fetch 测。
 * 所有动作返回 `{ok:false,message}` 而不是抛异常：命令把 **message 原文**
 * 交给 `api.notify`，验收要能读到内核说的那句话。
 *
 * 关键约束（P8.1）：**内核未就绪时不伪造几何**。创建/清空/导入在
 * `kernel.ready !== true` 时直接拒绝并返回状态里的原文原因；视口仍然显示空
 * 网格背景。会话不会把"请求失败"写成"已创建 1 个体"。
 */

import {
  SOLID_ENDPOINTS,
  buildTessellatePayload,
  createBodyPayload,
  describeHttpFailure,
  normalizeStatus,
  normalizeTessellation,
} from './solid-api.js'

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function bodyKey(bodyId) {
  return String(bodyId)
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 初始内核状态：**未读取**与"读取后未就绪"分开，前者文案不给假体数。 */
function initialKernel() {
  return {
    ready: false,
    message: '尚未读取三维内核状态。',
    code: 'solid-status-not-read',
    version: null,
    heapBytes: null,
    bodyCount: 0,
    bodyIds: [],
    bodies: [],
  }
}

/**
 * 创建会话。
 *
 * @param {object} [options]
 * @param {(path:string, init?:object)=>Promise<Response>} [options.fetchImpl]
 * @param {(message:string, kind?:string)=>void} [options.notify]
 * @param {(snapshot:object)=>void} [options.onChange] 每次状态变化的回调（测试/宿主扩展）
 */
export function createSolidSession(options = {}) {
  const fetchImpl =
    typeof options.fetchImpl === 'function'
      ? options.fetchImpl
      : (path, init) => globalThis.fetch(path, init)
  const notify = typeof options.notify === 'function' ? options.notify : () => {}
  const listeners = new Set()
  /** 树/视口里被眼睛关闭的体；只影响显示与拾取，不 dispose 内核几何。 */
  const hiddenBodyIds = new Set()

  const state = {
    kernel: initialKernel(),
    bodies: [],
    busy: false,
    lastError: null,
    /**
     * 选中体的顺序即选择顺序：最后一项是"主选中体"（面板/命令的默认目标，
     * 面选择也挂在它上面）。brep 截面需要两个体，所以这里是数组而不是单值。
     */
    selectedBodyIds: [],
    /** 主选中体上被拾取的 B-Rep 面号（tessellate 的 faceId 同口径）。 */
    selectedFaceIds: [],
  }

  function snapshot() {
    const selectedBodyIds = [...state.selectedBodyIds]
    return {
      kernel: state.kernel,
      bodies: state.bodies.map((body) => ({
        ...body,
        visible: !hiddenBodyIds.has(bodyKey(body.bodyId)),
      })),
      busy: state.busy,
      lastError: state.lastError,
      selectedBodyIds,
      selectedBodyId: selectedBodyIds.at(-1) ?? null,
      selectedFaceIds: [...state.selectedFaceIds],
    }
  }

  function emit() {
    const value = snapshot()
    for (const listener of listeners) {
      try {
        listener(value)
      } catch (error) {
        // 一个订阅者（通常是视口）出错不能拖垮其它订阅者与命令。
        console.warn('[bio-plugin-cad3d] 会话订阅者失败', error)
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

  function fail(message, code = 'solid-request-failed') {
    const text = typeof message === 'string' && message.trim() !== '' ? message : '三维操作失败。'
    state.lastError = text
    return { ok: false, code, message: text }
  }

  function failFrom(result) {
    return fail(result.message, result.code)
  }

  function setKernel(next) {
    state.kernel = next
    emit()
  }

  /** 统一的请求入口：非 2xx 与 `{ok:false}` 都折成带原文的失败。 */
  async function requestJson(path, payload, method = 'POST') {
    let response
    try {
      response = await fetchImpl(path, {
        method,
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      })
    } catch (error) {
      return fail(`三维内核请求失败：${messageOf(error)}`, 'solid-network-error')
    }
    let body = null
    try {
      body = await response.json()
    } catch {
      body = null
    }
    if (!response.ok) return describeHttpFailure(response.status, body)
    if (!isRecord(body) || body.ok !== true) return describeHttpFailure(response.status, body)
    return { ok: true, payload: body }
  }

  /**
   * 读取内核状态（`GET /api/solid/status`）。
   *
   * 任何失败都只是"未就绪"：不抛、不清空已有 body（内核可能只是暂时忙），
   * 也不把 503 当成功。
   */
  async function refreshStatus() {
    let response
    try {
      response = await fetchImpl(SOLID_ENDPOINTS.status, {
        method: 'GET',
        headers: { accept: 'application/json' },
        // 状态是"此刻"的事实：浏览器缓存住第一次的 0 体会让状态栏永远慢一拍。
        cache: 'no-store',
      })
    } catch (error) {
      setKernel({
        ...initialKernel(),
        code: 'solid-network-error',
        message: `读取三维内核状态失败：${messageOf(error)}`,
      })
      return fail(state.kernel.message, 'solid-network-error')
    }
    let payload = null
    try {
      payload = await response.json()
    } catch {
      payload = null
    }
    if (!response.ok) {
      const failure = describeHttpFailure(response.status, payload)
      setKernel({
        ...initialKernel(),
        code: failure.code,
        message: failure.message,
      })
      return failure
    }
    const normalized = normalizeStatus(payload)
    setKernel({
      ...initialKernel(),
      ...normalized,
      ready: normalized.ready,
    })
    if (!normalized.ready) return { ok: false, code: normalized.code, message: normalized.message }
    return { ok: true, status: normalized }
  }

  /** 合并/替换一个 body 的网格（保留顺序：先创建的在前）。 */
  function putBody(bodyId, mesh, extra = {}) {
    const entry = {
      bodyId,
      mesh,
      mass: Number.isFinite(extra.mass) ? extra.mass : null,
      faceCount: Number.isInteger(extra.faceCount) ? extra.faceCount : null,
      triangleCount: Number.isInteger(extra.triangleCount) ? extra.triangleCount : null,
    }
    const key = bodyKey(bodyId)
    const next = state.bodies.filter((item) => bodyKey(item.bodyId) !== key)
    next.push(entry)
    state.bodies = next
    pruneSelection()
    emit()
  }

  function findBody(bodyId) {
    const key = bodyKey(bodyId)
    return state.bodies.find((item) => bodyKey(item.bodyId) === key)
  }

  function primaryBodyId() {
    return state.selectedBodyIds.at(-1) ?? null
  }

  /** 丢掉已不存在的体/面选择，避免命令拿到悬空 id 去发请求。 */
  function pruneSelection() {
    const known = new Set(state.bodies.map((item) => bodyKey(item.bodyId)))
    state.selectedBodyIds = state.selectedBodyIds.filter((id) => known.has(bodyKey(id)))
    const primary = findBody(primaryBodyId())
    const faceCount = Number.isInteger(primary?.faceCount) ? primary.faceCount : null
    state.selectedFaceIds = state.selectedFaceIds.filter(
      (faceId) => Number.isInteger(faceId) && faceId >= 0 && (faceCount === null || faceId < faceCount),
    )
  }

  function removeBody(bodyId) {
    const key = bodyKey(bodyId)
    hiddenBodyIds.delete(key)
    state.bodies = state.bodies.filter((item) => bodyKey(item.bodyId) !== key)
    pruneSelection()
    emit()
  }

  /**
   * 显示/隐藏一个体（树里的眼睛）。只改客户端显示状态：内核几何还在，
   * 隐藏的体不画、不可拾取，但 status 的体数仍是真实值。
   */
  function setBodyVisible(bodyId, visible) {
    const body = findBody(bodyId)
    if (body === undefined) return fail(`未找到三维体 ${String(bodyId)}。`, 'solid-body-not-found')
    const key = bodyKey(body.bodyId)
    if (visible === true) hiddenBodyIds.delete(key)
    else hiddenBodyIds.add(key)
    emit()
    return { ok: true, bodyId: body.bodyId, visible: visible === true }
  }

  /**
   * 释放一个体（删除）：`POST /api/solid/dispose`，成功后从本地画布移除。
   * 删除是内核操作，不是客户端隐藏；失败时保留体并透出服务端原文。
   */
  async function disposeBody(bodyId) {
    if (state.busy) return fail('正在执行其它三维操作。', 'solid-busy')
    if (state.kernel.ready !== true) return fail(state.kernel.message, 'solid-kernel-not-ready')
    const body = findBody(bodyId)
    if (body === undefined) return fail(`未找到三维体 ${String(bodyId)}。`, 'solid-body-not-found')
    state.busy = true
    emit()
    try {
      const disposed = await requestJson(SOLID_ENDPOINTS.dispose, { bodyId: body.bodyId })
      if (!disposed.ok) return failFrom(disposed)
      removeBody(body.bodyId)
      void refreshStatus()
      state.lastError = null
      return { ok: true, bodyId: body.bodyId }
    } finally {
      state.busy = false
      emit()
    }
  }

  /**
   * 变换一个体（`POST /api/solid/transform`）：内核就地替换几何、bodyId 不变。
   * 变换后必须重新 tessellate，否则视口还画着旧网格（“数值变了画面没变”）。
   *
   * @param {string|number} bodyId
   * @param {{translate?:number[], rotate?:{axis:number[],angle:number,center?:number[]}, scale?:number}} spec
   */
  async function transformBody(bodyId, spec) {
    if (state.busy) return fail('正在执行其它三维操作。', 'solid-busy')
    if (state.kernel.ready !== true) return fail(state.kernel.message, 'solid-kernel-not-ready')
    const body = findBody(bodyId)
    if (body === undefined) return fail(`未找到三维体 ${String(bodyId)}。`, 'solid-body-not-found')
    if (!isRecord(spec)) return fail('变换需要参数对象。', 'solid-invalid-parameter')
    const payload = { bodyId: body.bodyId }
    if (Array.isArray(spec.translate)) payload.translate = spec.translate
    if (isRecord(spec.rotate)) payload.rotate = spec.rotate
    if (typeof spec.scale === 'number') payload.scale = spec.scale
    if (payload.translate === undefined && payload.rotate === undefined && payload.scale === undefined) {
      return fail('变换至少需要 translate / rotate / scale 之一。', 'solid-invalid-parameter')
    }
    state.busy = true
    emit()
    try {
      const transformed = await requestJson(SOLID_ENDPOINTS.transform, payload)
      if (!transformed.ok) return failFrom(transformed)
      const tessellated = await tessellateInto(body.bodyId, {
        mass: transformed.payload.mass,
      })
      if (!tessellated.ok) return tessellated
      void refreshStatus()
      state.lastError = null
      return { ok: true, bodyId: body.bodyId }
    } finally {
      state.busy = false
      emit()
    }
  }

  /**
   * 选中体：传 `null` 清空；传 id 时替换整个选择并清空面选择。
   *
   * 点击空白/切换目标体时清面是刻意的：面选择只在"当前这个体"上有意义，
   * 留着上一个体的面号会被抽壳命令当成另一个体的开口。
   */
  function selectBody(bodyId) {
    if (bodyId === null || bodyId === undefined) {
      state.selectedBodyIds = []
      state.selectedFaceIds = []
      emit()
      return { ok: true, selectedBodyId: null }
    }
    const body = findBody(bodyId)
    if (body === undefined) {
      return fail(`未找到三维体 ${String(bodyId)}。`, 'solid-body-not-found')
    }
    state.selectedBodyIds = [body.bodyId]
    state.selectedFaceIds = []
    emit()
    return { ok: true, selectedBodyId: body.bodyId }
  }

  /**
   * 直接设置选中的体列表（验收/脚本用；界面走 selectBody/toggleBodySelection）。
   *
   * 顺序即选择顺序；重复 id 只保留第一次出现的位置。任一 id 不存在则整批
   * 失败且**不改**当前选择——半批选中会让截面的 a/b 语义变得不可预期。
   */
  function selectBodies(bodyIds) {
    if (bodyIds === null || bodyIds === undefined) return selectBody(null)
    if (!Array.isArray(bodyIds)) {
      return fail('选中体列表必须是数组。', 'solid-invalid-selection')
    }
    const next = []
    for (const id of bodyIds) {
      if (findBody(id) === undefined) {
        return fail(`未找到三维体 ${String(id)}。`, 'solid-body-not-found')
      }
      if (!next.some((item) => bodyKey(item) === bodyKey(id))) next.push(findBody(id).bodyId)
    }
    state.selectedBodyIds = next
    state.selectedFaceIds = []
    emit()
    return { ok: true, selectedBodyIds: [...next] }
  }

  /** Ctrl/⌘ 点击的加选/取消：移除以主选中体时同时清空面选择。 */
  function toggleBodySelection(bodyId) {
    const body = findBody(bodyId)
    if (body === undefined) {
      return fail(`未找到三维体 ${String(bodyId)}。`, 'solid-body-not-found')
    }
    const key = bodyKey(body.bodyId)
    const existed = state.selectedBodyIds.some((id) => bodyKey(id) === key)
    if (existed) {
      const wasPrimary = bodyKey(primaryBodyId()) === key
      state.selectedBodyIds = state.selectedBodyIds.filter((id) => bodyKey(id) !== key)
      if (wasPrimary) state.selectedFaceIds = []
    } else {
      state.selectedBodyIds = [...state.selectedBodyIds, body.bodyId]
      state.selectedFaceIds = []
    }
    emit()
    return { ok: true, selectedBodyIds: [...state.selectedBodyIds] }
  }

  /** 拾取一个面：再点同一个面取消（toggle）；没有主选中体时拒绝。 */
  function selectFace(faceId) {
    const primary = findBody(primaryBodyId())
    if (primary === undefined) {
      return fail('先选中一个三维实体，再拾取面。', 'solid-no-body-selected')
    }
    if (!Number.isInteger(faceId) || faceId < 0) {
      return fail(`面号必须是非负整数（收到 ${String(faceId)}）。`, 'solid-invalid-face')
    }
    if (Number.isInteger(primary.faceCount) && faceId >= primary.faceCount) {
      return fail(
        `面号 ${faceId} 超出实体 ${String(primary.bodyId)} 的面数 ${primary.faceCount}。`,
        'solid-invalid-face',
      )
    }
    const existing = state.selectedFaceIds.indexOf(faceId)
    if (existing >= 0) state.selectedFaceIds = state.selectedFaceIds.filter((id) => id !== faceId)
    else state.selectedFaceIds = [...state.selectedFaceIds, faceId].sort((a, b) => a - b)
    emit()
    return { ok: true, selectedFaceIds: [...state.selectedFaceIds] }
  }

  function clearFaces() {
    if (state.selectedFaceIds.length === 0) return { ok: true, selectedFaceIds: [] }
    state.selectedFaceIds = []
    emit()
    return { ok: true, selectedFaceIds: [] }
  }

  /** 网格化一个已存在的 body 并放进会话；失败保留原文，不补假几何。 */
  async function tessellateInto(bodyId, extra = {}) {
    const tessellated = await requestJson(
      SOLID_ENDPOINTS.tessellate,
      buildTessellatePayload(bodyId),
    )
    if (!tessellated.ok) return failFrom(tessellated)
    const normalized = normalizeTessellation(tessellated.payload)
    if (!normalized.ok) return fail(normalized.message, normalized.code)
    putBody(bodyId, normalized.mesh, {
      ...extra,
      faceCount: normalized.faceCount,
      triangleCount: normalized.triangleCount,
    })
    return { ok: true, mesh: normalized.mesh }
  }

  /**
   * 把内核里已有、但本地还没有网格的 body 拉回来（刷新页面后恢复画面）。
   *
   * 单个体失败只记一笔，不影响其它体；**不**向用户弹 N 条错误。
   */
  async function syncExistingBodies() {
    if (state.kernel.ready !== true) return fail(state.kernel.message, 'solid-kernel-not-ready')
    const known = new Set(state.bodies.map((item) => bodyKey(item.bodyId)))
    const pending = state.kernel.bodyIds.filter((id) => !known.has(bodyKey(id)))
    if (pending.length === 0) return { ok: true, added: 0 }
    let added = 0
    const problems = []
    for (const id of pending) {
      const result = await tessellateInto(id)
      if (result.ok) added += 1
      else problems.push(result.message)
    }
    if (problems.length > 0) return fail(problems[0], 'solid-sync-failed')
    return { ok: true, added }
  }

  /**
   * 创建实体：create → tessellate → 放进视口。
   *
   * 两步之间失败时**不**把半成品塞进视口；服务端可能已经有这个体，
   * 下一次 status 的体数会如实显示它（不掩饰）。
   */
  async function create(kind) {
    if (state.busy) return fail('正在执行其它三维操作。', 'solid-busy')
    if (state.kernel.ready !== true) return fail(state.kernel.message, 'solid-kernel-not-ready')
    state.busy = true
    emit()
    try {
      const request = createBodyPayload(kind, state.bodies.length)
      const created = await requestJson(SOLID_ENDPOINTS.create, request)
      if (!created.ok) return failFrom(created)
      const bodyId = created.payload.bodyId
      if (
        bodyId === undefined ||
        bodyId === null ||
        (typeof bodyId !== 'string' && typeof bodyId !== 'number') ||
        bodyId === ''
      ) {
        return fail('创建响应缺少可用的 bodyId。', 'solid-invalid-response')
      }
      state.lastError = null
      const tessellated = await tessellateInto(bodyId, { mass: created.payload.mass })
      if (!tessellated.ok) return tessellated
      // 体数以服务端为准：本地的乐观计数不能代替 status。
      void refreshStatus()
      return { ok: true, bodyId }
    } finally {
      state.busy = false
      emit()
    }
  }

  /**
   * 清空三维模型：逐个 dispose 后清本地网格。
   *
   * 有失败时仍清空本地画布（否则用户无法继续），但返回**第一条服务端原文**；
   * 内核里残留的体会出现在下一次 status 的体数里，不会被藏起来。
   */
  async function deleteAll() {
    if (state.busy) return fail('正在执行其它三维操作。', 'solid-busy')
    if (state.kernel.ready !== true) return fail(state.kernel.message, 'solid-kernel-not-ready')
    state.busy = true
    emit()
    try {
      // 清空前先问一次内核：本地 status 可能是上一次操作后的快照，期间别的入口
      // （脚本/导入/布尔结果）可能又建了体。不刷新就只能清掉"视口知道的"几个，
      // 状态栏会一直剩 N 体，看起来像清空失败。
      await refreshStatus()
      const problems = []
      // 以"本地网格 ∪ 内核 status 的体"为准：页面刷新后本地可能还没同步，
      // 或内核里还有别的入口建出来的体——「清空三维模型」应当把它们都清掉。
      const ids = []
      const seen = new Set()
      for (const body of state.bodies) {
        const key = bodyKey(body.bodyId)
        if (seen.has(key)) continue
        seen.add(key)
        ids.push(body.bodyId)
      }
      for (const id of state.kernel.bodyIds ?? []) {
        const key = bodyKey(id)
        if (seen.has(key)) continue
        seen.add(key)
        ids.push(id)
      }
      for (const id of ids) {
        const disposed = await requestJson(SOLID_ENDPOINTS.dispose, { bodyId: id })
        if (!disposed.ok) problems.push(disposed.message)
      }
      const cleared = state.bodies.length
      hiddenBodyIds.clear()
      state.bodies = []
      state.selectedBodyIds = []
      state.selectedFaceIds = []
      emit()
      void refreshStatus()
      if (problems.length > 0) return fail(problems[0], 'solid-dispose-failed')
      state.lastError = null
      return { ok: true, cleared }
    } finally {
      state.busy = false
      emit()
    }
  }

  /** 从响应里收集 bodyId：兼容 `bodyId` / `bodyIds` / `bodies[]` 三种口径。 */
  function collectBodyIds(payload) {
    const ids = []
    const push = (value) => {
      if (typeof value === 'string' || typeof value === 'number') ids.push(value)
    }
    push(payload.bodyId)
    if (Array.isArray(payload.bodyIds)) payload.bodyIds.forEach(push)
    if (Array.isArray(payload.bodies)) {
      for (const item of payload.bodies) {
        if (typeof item === 'string' || typeof item === 'number') push(item)
        else if (isRecord(item)) push(item.bodyId ?? item.id)
      }
    }
    return [...new Set(ids.map(String))].map((id) => {
      const numeric = Number(id)
      return Number.isFinite(numeric) && String(numeric) === id ? numeric : id
    })
  }

  /** 导入 STEP（`{ name, dataBase64 }`）；成功后就地网格化新体。 */
  async function importStep(file) {
    if (state.busy) return fail('正在执行其它三维操作。', 'solid-busy')
    if (state.kernel.ready !== true) return fail(state.kernel.message, 'solid-kernel-not-ready')
    if (!isRecord(file) || typeof file.name !== 'string' || typeof file.dataBase64 !== 'string') {
      return fail('导入需要文件名与 base64 内容。', 'solid-invalid-import')
    }
    state.busy = true
    emit()
    try {
      const imported = await requestJson(SOLID_ENDPOINTS.importStep, {
        format: 'step',
        dataBase64: file.dataBase64,
      })
      if (!imported.ok) return failFrom(imported)
      const ids = collectBodyIds(imported.payload)
      let added = 0
      for (const id of ids) {
        const result = await tessellateInto(id)
        if (result.ok) added += 1
      }
      if (ids.length === 0) {
        await refreshStatus()
        const synced = await syncExistingBodies()
        if (!synced.ok) return synced
        added = synced.added
      } else {
        void refreshStatus()
      }
      state.lastError = null
      return { ok: true, added, bodyIds: ids }
    } finally {
      state.busy = false
      emit()
    }
  }

  /**
   * 导出 STEP。
   *
   * 响应允许两种形态：JSON `{ok,fileName,dataBase64|text}`（便于错误也走 JSON）
   * 或直接是 STEP 文本。两者都返回 `{ok,fileName,dataBase64?,text?}` 给宿主下载。
   */
  async function exportStep() {
    if (state.kernel.ready !== true) return fail(state.kernel.message, 'solid-kernel-not-ready')
    let response
    try {
      const bodyId = state.bodies.length > 0
        ? state.bodies[0].bodyId
        : (state.kernel.bodyIds?.[0] ?? undefined)
      if (bodyId === undefined) {
        return fail('没有可导出的三维体：先创建或导入一个体。', 'solid-nothing-to-export')
      }
      response = await fetchImpl(SOLID_ENDPOINTS.exportStep, {
        method: 'POST',
        headers: { accept: 'application/json, text/plain', 'content-type': 'application/json' },
        body: JSON.stringify({ bodyId, format: 'step' }),
      })
    } catch (error) {
      return fail(`导出 STEP 请求失败：${messageOf(error)}`, 'solid-network-error')
    }
    let text = ''
    try {
      text = await response.text()
    } catch (error) {
      return fail(`读取导出响应失败：${messageOf(error)}`, 'solid-network-error')
    }
    let payload = null
    try {
      payload = JSON.parse(text)
    } catch {
      payload = null
    }
    if (!response.ok) return describeHttpFailure(response.status, payload)
    if (payload === null) {
      if (text.trim() === '') return fail('导出响应为空。', 'solid-invalid-response')
      return { ok: true, fileName: 'model.step', text }
    }
    if (!isRecord(payload) || payload.ok !== true) {
      return describeHttpFailure(response.status, payload)
    }
    const fileName =
      typeof payload.fileName === 'string' && payload.fileName.trim() !== ''
        ? payload.fileName
        : 'model.step'
    if (typeof payload.dataBase64 === 'string' && payload.dataBase64 !== '') {
      return { ok: true, fileName, dataBase64: payload.dataBase64 }
    }
    if (typeof payload.text === 'string' && payload.text !== '') {
      return { ok: true, fileName, text: payload.text }
    }
    if (typeof payload.step === 'string' && payload.step !== '') {
      return { ok: true, fileName, text: payload.step }
    }
    return fail('导出响应缺少 dataBase64 或 text。', 'solid-invalid-response')
  }

  function release() {
    listeners.clear()
  }

  return {
    subscribe,
    getState,
    refreshStatus,
    syncExistingBodies,
    create,
    deleteAll,
    disposeBody,
    transformBody,
    setBodyVisible,
    importStep,
    exportStep,
    selectBody,
    selectBodies,
    toggleBodySelection,
    selectFace,
    clearFaces,
    release,
    // 供命令外的宿主/验收读原文；不参与 UI 文案。
    notify,
  }
}
