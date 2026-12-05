/**
 * 中性 B-Rep 的**显示三角化调度**（M2-B，浏览器侧）。
 *
 * 定位：`geo-viewport` 只负责"哪些 brep 现在可见/值得画"，本模块负责"用几个
 * 并发请求把它们换成真实网格"，`index.js` 负责把两边的状态接到面板/状态栏。
 * 三角化求值在服务端 `geom-sidecar`（见 `/api/geo/brep/tessellate`）。
 *
 * 关键约束：
 *  - mesh 是**显示缓存**，不写文档、不产生 undo；文档写回/撤销会整份替换对象，
 *    所以缓存按 id 存，用 `brepFingerprint`（规范化 JSON 哈希）判断几何是否
 *    仍是同一份；几何变了就丢掉旧网格，重新排队。
 *  - 队列按优先级取（选中 > 近相机；`priority` 越小越急），并发 2（可配 1–4）。
 *  - 预算：一次会话最多三角化 `budget` 个 brep；超出后不再排队，状态里明确
 *    写"预算用尽"，**不**无限吃 CPU/内存。
 *  - 失败不伪造网格：该 brep 保持 bbox 占位，错误按 id 记录并在属性面板可读；
 *    不自动重试（避免坏对象每个相机变化都再跑一遍），由 `retry(id, ...)` 手动。
 *  - 取消：`cancel(id)` / `clear()` 会 abort 在飞请求并移除排队项；文档关闭/
 *    卸载时 `dispose()` 释放计时器与订阅。
 */

/** 服务端路由（与 `examples/bio-demo-web/server.ts` 一致）。 */
export const BREP_TESSELLATE_ENDPOINT = '/api/geo/brep/tessellate'

/** 显示三角化缺省参数（服务端会再做上限校验）。 */
export const BREP_TESSELLATE_DEFAULTS = Object.freeze({
  deflection: 0.01,
  angle: 0.35,
  maxTriangles: 120_000,
  concurrency: 2,
  budget: 200,
  requestTimeoutMs: 120_000,
  maxPerPass: 24,
})

const DEFAULT_PARAMS = Object.freeze({
  deflection: BREP_TESSELLATE_DEFAULTS.deflection,
  angle: BREP_TESSELLATE_DEFAULTS.angle,
  maxTriangles: BREP_TESSELLATE_DEFAULTS.maxTriangles,
})

const MESH_BYTES_PER_NUMBER = 8

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function clampInteger(value, fallback, min, max) {
  if (!Number.isSafeInteger(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 53 位字符串哈希（与 `bio-geom` 的 `hashTessellationText` 同算法）。 */
export function hashText(text, seed = 0) {
  let h1 = 0xdeadbeef ^ seed
  let h2 = 0x41c6ce57 ^ seed
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507)
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507)
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

/**
 * Brep 的显示缓存指纹。
 *
 * 用规范化 JSON 的 53 位哈希（服务端文档的字段顺序稳定）。每次文档写回都会
 * 换对象引用，所以用 WeakMap 按对象缓存结果：同一份文档多次 sync/绘制只算
 * 一次；新文档只对**已缓存/在队的 brep** 重算，不会对 3 万对象全量 stringify。
 */
const fingerprintCache = new WeakMap()

export function brepFingerprint(brep) {
  if (!isRecord(brep)) return 'invalid'
  const cached = fingerprintCache.get(brep)
  if (typeof cached === 'string') return cached
  let json
  try {
    json = JSON.stringify(brep)
  } catch {
    json = ''
  }
  const fingerprint = `${hashText(json)}:${json.length}`
  fingerprintCache.set(brep, fingerprint)
  return fingerprint
}

/** 缓存键：指纹 + 实际生效的三角化参数（不同 LOD 不能复用同一格网格）。 */
export function brepTessellationKey(brep, params = {}) {
  const resolved = resolveParams(params)
  return (
    `${brepFingerprint(brep)}|d=${resolved.deflection}|a=${resolved.angle}|` +
    `t=${resolved.maxTriangles}`
  )
}

function resolveParams(params) {
  const source = isRecord(params) ? params : {}
  const deflection =
    typeof source.deflection === 'number' && Number.isFinite(source.deflection) && source.deflection > 0
      ? source.deflection
      : DEFAULT_PARAMS.deflection
  const angle =
    typeof source.angle === 'number' && Number.isFinite(source.angle) && source.angle > 0
      ? source.angle
      : DEFAULT_PARAMS.angle
  const maxTriangles =
    Number.isSafeInteger(source.maxTriangles) && source.maxTriangles > 0
      ? source.maxTriangles
      : DEFAULT_PARAMS.maxTriangles
  return { deflection, angle, maxTriangles }
}

function meshBytes(mesh) {
  const positions = Array.isArray(mesh?.positions) ? mesh.positions.length : 0
  const indices = Array.isArray(mesh?.indices) ? mesh.indices.length : 0
  const normals = Array.isArray(mesh?.normals) ? mesh.normals.length : 0
  return (positions + indices + normals) * MESH_BYTES_PER_NUMBER
}

/** 服务端网格响应校验：坏响应按错误处理，不把半截数组塞进视口。 */
export function normalizeMeshPayload(value) {
  if (!isRecord(value)) return null
  const positions = value.positions
  const indices = value.indices
  const normals = value.normals
  if (!Array.isArray(positions) || !Array.isArray(indices) || !Array.isArray(normals)) return null
  if (positions.length < 9 || positions.length % 3 !== 0) return null
  if (normals.length !== positions.length) return null
  if (indices.length < 3 || indices.length % 3 !== 0) return null
  if (!positions.every((entry) => typeof entry === 'number' && Number.isFinite(entry))) return null
  if (!normals.every((entry) => typeof entry === 'number' && Number.isFinite(entry))) return null
  const vertexCount = positions.length / 3
  for (const index of indices) {
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) return null
    if (index >= vertexCount) return null
  }
  return {
    positions,
    normals,
    indices,
    triangleCount: indices.length / 3,
    vertexCount,
  }
}

/**
 * 创建调度器。
 *
 * @param {{
 *   fetchImpl?: Function,
 *   endpoint?: string,
 *   concurrency?: number,
 *   budget?: number,
 *   params?: object,
 *   requestTimeoutMs?: number,
 *   onChange?: Function,
 *   onMesh?: (id: string, mesh: object) => void,
 *   onError?: (id: string, error: object) => void,
 * }} options
 */
export function createBrepTessellationScheduler(options = {}) {
  const settings = isRecord(options) ? options : {}
  const fetchImpl =
    typeof settings.fetchImpl === 'function'
      ? settings.fetchImpl
      : (path, init) => globalThis.fetch(path, init)
  const endpoint =
    typeof settings.endpoint === 'string' && settings.endpoint !== ''
      ? settings.endpoint
      : BREP_TESSELLATE_ENDPOINT
  const concurrency = clampInteger(
    settings.concurrency,
    BREP_TESSELLATE_DEFAULTS.concurrency,
    1,
    4,
  )
  let budgetLimit = clampInteger(settings.budget, BREP_TESSELLATE_DEFAULTS.budget, 1, 5000)
  const requestTimeoutMs = clampInteger(
    settings.requestTimeoutMs,
    BREP_TESSELLATE_DEFAULTS.requestTimeoutMs,
    50,
    600_000,
  )
  const baseParams = resolveParams(settings.params)
  const onChange = typeof settings.onChange === 'function' ? settings.onChange : null
  const onMesh = typeof settings.onMesh === 'function' ? settings.onMesh : null
  const onError = typeof settings.onError === 'function' ? settings.onError : null
  const listeners = new Set()

  /** id → { mesh, fingerprint, key, triangleCount, vertexCount, bytes } */
  const meshById = new Map()
  /** id → { status:'queued'|'running'|'done'|'error', ... } */
  const statusById = new Map()
  /** 排队项：{id, brep, priority, params, key} */
  const queue = []
  /** 在飞：id → { controller, item, startedAt } */
  const inFlight = new Map()
  /** 失败项的 brep 引用，供 `retry(id)` 使用（只留失败项，量小）。 */
  const failedBreps = new Map()
  let scheduledTotal = 0
  let doneCount = 0
  let failedCount = 0
  let triangleTotal = 0
  let cacheBytes = 0
  let budgetExhausted = false
  let disposed = false
  let processScheduled = false
  let changeScheduled = false

  function state() {
    return {
      queued: queue.length,
      running: inFlight.size,
      done: doneCount,
      failed: failedCount,
      triangles: triangleTotal,
      scheduled: scheduledTotal,
      cached: meshById.size,
      cacheBytes,
      budget: budgetLimit,
      budgetExhausted,
      concurrency,
      inFlight: [...inFlight.keys()],
    }
  }

  function emit() {
    if (disposed) return
    const snapshot = state()
    for (const listener of listeners) {
      try {
        listener(snapshot)
      } catch (error) {
        console.warn('[bio-plugin-cad3d] 三角化订阅者失败', error)
      }
    }
    if (onChange !== null) {
      try {
        onChange(snapshot)
      } catch (error) {
        console.warn('[bio-plugin-cad3d] 三角化进度回调失败', error)
      }
    }
  }

  /** 合并同一轮内的多次状态变化，避免一帧内多次刷面板。 */
  function requestEmit() {
    if (disposed || changeScheduled) return
    changeScheduled = true
    queueMicrotask(() => {
      changeScheduled = false
      if (!disposed) emit()
    })
  }

  function statusOf(id) {
    return statusById.get(id) ?? null
  }

  /**
   * 缓存的网格；指纹不匹配（文档里几何被换掉）时立即失效并返回 null。
   * `geo-viewport` 每次重建都会对**已缓存** id 调用，未缓存 id 只查 Map。
   */
  function meshOf(id, brep) {
    const entry = meshById.get(id)
    if (entry === undefined) return null
    if (brep !== undefined && brep !== null && brepFingerprint(brep) !== entry.fingerprint) {
      // 只拒绝返回，不在这里扣计数：删除/计数同步统一走 syncDocument，避免
      // 一次重建里删了条目却没扣 doneCount（状态栏数字会漂）。
      return null
    }
    return entry.mesh
  }

  function hasMesh(id, brep) {
    return meshOf(id, brep) !== null
  }

  function infoOf(id) {
    const status = statusById.get(id)
    const entry = meshById.get(id)
    if (entry !== undefined) {
      return {
        status: 'done',
        triangleCount: entry.triangleCount,
        vertexCount: entry.vertexCount,
        bytes: entry.bytes,
        error: null,
      }
    }
    if (status === undefined) return { status: 'idle', triangleCount: 0, error: null }
    return {
      status: status.status,
      triangleCount: 0,
      error: status.error ?? null,
    }
  }

  /** 状态栏文案：运行中显示 N/M，结束后显示三角数/失败数。 */
  function statusText() {
    const active = queue.length + inFlight.size
    if (active > 0) {
      const total = doneCount + failedCount + active
      return `三角化中 ${doneCount}/${total}`
    }
    if (failedCount > 0) {
      return `三角化 · ${failedCount} 失败`
    }
    if (doneCount > 0) {
      return `三角化 · ${doneCount} 个 / ${formatCount(triangleTotal)} 三角`
    }
    if (budgetExhausted) return '三角化 · 预算用尽'
    return '三角化 · 待命'
  }

  function formatCount(value) {
    return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  }

  function scheduleProcess() {
    if (disposed || processScheduled) return
    processScheduled = true
    queueMicrotask(() => {
      processScheduled = false
      void processQueue()
    })
  }

  function takeNext() {
    if (queue.length === 0) return null
    // 队列很小（≤ 预算/每轮上限），插入排序 + 稳定取最小足够。
    queue.sort((left, right) => left.priority - right.priority)
    return queue.shift() ?? null
  }

  async function processQueue() {
    if (disposed) return
    while (inFlight.size < concurrency) {
      const item = takeNext()
      if (item === null) break
      if (item.key !== brepTessellationKey(item.brep, item.params)) {
        // 排队期间文档又换了一版几何：丢弃旧请求，重新入队最新版本。
        enqueue({ id: item.id, brep: item.brep, priority: item.priority, params: item.params })
        continue
      }
      const controller = new AbortController()
      inFlight.set(item.id, { controller, item })
      statusById.set(item.id, { status: 'running', error: null })
      void requestOne(item, controller)
    }
    requestEmit()
    if (queue.length === 0 && inFlight.size === 0) {
      requestEmit()
    }
  }

  function failure(code, message) {
    return { code, message }
  }

  async function requestOne(item, controller) {
    let timer = null
    if (requestTimeoutMs > 0) {
      timer = setTimeout(() => controller.abort(), requestTimeoutMs)
    }
    // cancel()/文档删除会 abort；即使注入的 fetch 不监听 signal，计时器也不该
    // 继续挂 120 s 把进程/测试拖住。
    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
    }
    controller.signal.addEventListener('abort', clearTimer, { once: true })
    let response = null
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({
          breps: [{ id: item.id, brep: item.brep }],
          deflection: item.params.deflection,
          angle: item.params.angle,
          maxTriangles: item.params.maxTriangles,
        }),
        signal: controller.signal,
      })
    } catch (error) {
      // 主动 cancel 的那条已经被移出 inFlight，不再记一条失败（否则状态栏
      // 会把“用户取消/对象删除”误报成三角化失败）。
      if (!inFlight.has(item.id)) return
      finishFailure(
        item,
        controller.signal.aborted
          ? failure('geo-tessellate-timeout', `三角化超时（>${requestTimeoutMs} ms）`)
          : failure('geo-tessellate-network-error', `三角化请求失败：${messageOf(error)}`),
      )
      return
    } finally {
      clearTimer()
    }
    if (!inFlight.has(item.id)) return

    let body = null
    try {
      body = await response.json()
    } catch {
      body = null
    }
    if (!response.ok) {
      finishFailure(item, errorFromEnvelope(body, `三角化服务返回 HTTP ${response.status}`))
      return
    }
    if (!isRecord(body) || body.ok !== true || !Array.isArray(body.meshes)) {
      finishFailure(item, errorFromEnvelope(body, '三角化响应缺少 meshes 数组'))
      return
    }
    const result =
      body.meshes.find((entry) => isRecord(entry) && entry.id === item.id) ?? body.meshes[0]
    if (!isRecord(result)) {
      finishFailure(item, failure('geo-tessellate-missing-mesh', '三角化响应缺少该 Brep 的结果'))
      return
    }
    if (isRecord(result.error)) {
      finishFailure(item, errorFromEnvelope(result, '三角化失败'))
      return
    }
    const mesh = normalizeMeshPayload(result.mesh)
    if (mesh === null) {
      finishFailure(
        item,
        failure('geo-tessellate-invalid-response', '三角化响应的网格字段不合法'),
      )
      return
    }
    finishSuccess(item, mesh)
  }

  function errorFromEnvelope(value, fallbackMessage) {
    if (isRecord(value) && isRecord(value.error)) {
      const code =
        typeof value.error.code === 'string' && value.error.code !== ''
          ? value.error.code
          : 'geo-tessellate-failed'
      const message =
        typeof value.error.message === 'string' && value.error.message !== ''
          ? value.error.message
          : fallbackMessage
      return { code, message }
    }
    return { code: 'geo-tessellate-failed', message: fallbackMessage }
  }

  function finishSuccess(item, mesh) {
    if (!inFlight.has(item.id)) return
    inFlight.delete(item.id)
    const entry = {
      mesh,
      fingerprint: item.fingerprint,
      key: item.key,
      triangleCount: mesh.triangleCount,
      vertexCount: mesh.vertexCount,
      bytes: meshBytes(mesh),
    }
    const existing = meshById.get(item.id)
    if (existing !== undefined) cacheBytes -= existing.bytes
    meshById.set(item.id, entry)
    cacheBytes += entry.bytes
    if (statusOf(item.id)?.status !== 'done') {
      doneCount += 1
      triangleTotal += mesh.triangleCount
    }
    statusById.set(item.id, { status: 'done', error: null })
    failedBreps.delete(item.id)
    if (onMesh !== null) {
      try {
        onMesh(item.id, mesh)
      } catch (error) {
        console.warn('[bio-plugin-cad3d] 三角化到达回调失败', error)
      }
    }
    requestEmit()
    scheduleProcess()
  }

  function finishFailure(item, error) {
    if (!inFlight.has(item.id)) return
    inFlight.delete(item.id)
    if (statusOf(item.id)?.status !== 'error') failedCount += 1
    statusById.set(item.id, { status: 'error', error })
    failedBreps.set(item.id, { brep: item.brep, params: item.params })
    if (onError !== null) {
      try {
        onError(item.id, error)
      } catch (callbackError) {
        console.warn('[bio-plugin-cad3d] 三角化失败回调失败', callbackError)
      }
    }
    requestEmit()
    scheduleProcess()
  }

  /**
   * 入队一个 brep。
   *
   * 已缓存（指纹相同）/已在队/在飞/已失败时返回 false 且不重复排队；预算用尽
   * 时返回 false 并置 `budgetExhausted`。`priority` 越小越先处理。
   */
  function enqueue(entry) {
    if (disposed || !isRecord(entry)) return false
    const id = typeof entry.id === 'string' ? entry.id : ''
    const brep = entry.brep
    if (id === '' || !isRecord(brep)) return false
    const params = resolveParams({ ...baseParams, ...(isRecord(entry.params) ? entry.params : {}) })
    const fingerprint = brepFingerprint(brep)
    const key = `${fingerprint}|d=${params.deflection}|a=${params.angle}|t=${params.maxTriangles}`
    const cached = meshById.get(id)
    if (cached !== undefined && cached.fingerprint === fingerprint) return false
    const status = statusById.get(id)
    if (status?.status === 'queued' || status?.status === 'running') {
      // 已排队/在飞：只允许把优先级提前（选中后要立刻插队）。
      const queued = queue.find((item) => item.id === id)
      if (queued !== undefined && Number.isFinite(entry.priority)) {
        queued.priority = Math.min(queued.priority, entry.priority)
      }
      return false
    }
    if (status?.status === 'error') return false
    if (status?.status === 'done' && cached?.fingerprint === fingerprint) return false
    if (scheduledTotal >= budgetLimit) {
      budgetExhausted = true
      requestEmit()
      return false
    }
    queue.push({
      id,
      brep,
      priority: Number.isFinite(entry.priority) ? entry.priority : Number.MAX_SAFE_INTEGER,
      params,
      key,
      fingerprint,
    })
    statusById.set(id, { status: 'queued', error: null })
    scheduledTotal += 1
    requestEmit()
    scheduleProcess()
    return true
  }

  /** 手动重试失败项（文档修好/用户点重试）；需要传入当前 brep 引用。 */
  function retry(id, entry = null) {
    if (disposed || typeof id !== 'string') return false
    const status = statusOf(id)
    if (status?.status !== 'error') return false
    const stored = failedBreps.get(id)
    const brep = isRecord(entry) && isRecord(entry.brep) ? entry.brep : stored?.brep
    if (!isRecord(brep)) return false
    statusById.delete(id)
    failedBreps.delete(id)
    failedCount = Math.max(0, failedCount - 1)
    return enqueue({
      id,
      brep,
      priority: isRecord(entry) && Number.isFinite(entry.priority) ? entry.priority : -1,
      ...(isRecord(entry) && isRecord(entry.params) ? { params: entry.params } : stored?.params === undefined ? {} : { params: stored.params }),
    })
  }

  /** 取消一个排队/在飞 brep（对象删除、预算收回、文档替换）。 */
  function cancel(id) {
    if (disposed) return false
    const index = queue.findIndex((item) => item.id === id)
    if (index >= 0) {
      queue.splice(index, 1)
      statusById.delete(id)
      requestEmit()
      return true
    }
    const running = inFlight.get(id)
    if (running !== undefined) {
      running.controller.abort()
      inFlight.delete(id)
      statusById.delete(id)
      requestEmit()
      scheduleProcess()
      return true
    }
    return false
  }

  /**
   * 文档变化后同步缓存：删掉已不存在/几何已变的对象；同时更新失败项。
   *
   * 只遍历**已缓存/在队/失败**的 id（≤ 预算 + 队长），不对整份文档扫描；
   * 3 万 brep 的文档里这个函数是 O(缓存数)。
   */
  function syncDocument(document) {
    if (disposed || !isRecord(document) || !Array.isArray(document.objects)) return
    const byId = new Map()
    for (const object of document.objects) {
      if (isRecord(object) && typeof object.id === 'string' && object.kind === 'brep') {
        byId.set(object.id, object.brep)
      }
    }
    for (const id of [...meshById.keys()]) {
      const brep = byId.get(id)
      const entry = meshById.get(id)
      if (brep === undefined || entry === undefined || brepFingerprint(brep) !== entry.fingerprint) {
        cacheBytes -= entry?.bytes ?? 0
        meshById.delete(id)
        if (statusOf(id)?.status === 'done') statusById.delete(id)
        doneCount = Math.max(0, doneCount - 1)
        triangleTotal = Math.max(0, triangleTotal - (entry?.triangleCount ?? 0))
      }
    }
    for (const id of [...queue.map((item) => item.id)]) {
      if (!byId.has(id)) cancel(id)
    }
    for (const id of [...inFlight.keys()]) {
      if (!byId.has(id)) cancel(id)
    }
    for (const id of [...statusById.keys()]) {
      if (!byId.has(id)) {
        statusById.delete(id)
        failedBreps.delete(id)
      }
    }
    requestEmit()
  }

  /** 清空缓存/队列（关闭文档、释放内存；不改文档）。 */
  function clear() {
    for (const item of queue) statusById.delete(item.id)
    queue.length = 0
    for (const running of inFlight.values()) running.controller.abort()
    inFlight.clear()
    meshById.clear()
    statusById.clear()
    failedBreps.clear()
    cacheBytes = 0
    doneCount = 0
    failedCount = 0
    triangleTotal = 0
    scheduledTotal = 0
    budgetExhausted = false
    requestEmit()
  }

  /**
   * 调整预算（验收/调试用；产品不提供入口）。调大不会自动排队，调小只影响
   * 之后的新入队；已排队/在飞的项继续完成，避免"改预算把已画一半的网格丢掉"。
   */
  function setBudget(value) {
    if (!Number.isSafeInteger(value) || value <= 0) return budgetLimit
    budgetLimit = value
    budgetExhausted = scheduledTotal >= budgetLimit
    requestEmit()
    return budgetLimit
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  function dispose() {
    clear()
    disposed = true
    listeners.clear()
  }

  return {
    endpoint,
    concurrency,
    enqueue,
    retry,
    cancel,
    clear,
    dispose,
    syncDocument,
    setBudget,
    meshOf,
    hasMesh,
    info: infoOf,
    state,
    statusText,
    subscribe,
    /** 供验收：当前排队项（只读快照）。 */
    queued: () => queue.map((item) => ({ id: item.id, priority: item.priority })),
    /** 供验收：失败原因表。 */
    failures: () =>
      [...statusById.entries()]
        .filter(([, status]) => status.status === 'error')
        .map(([id, status]) => ({ id, error: status.error })),
  }
}
