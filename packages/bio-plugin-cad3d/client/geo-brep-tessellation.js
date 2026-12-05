/**
 * 中性 B-Rep 的**显示三角化调度**（M2-B 起步，M3 加 LOD 两档）。
 *
 * 定位：`geo-viewport` 只负责"哪些 brep 现在可见/值得画"，本模块负责"用几个
 * 并发请求把它们换成真实网格"，`index.js` 负责把两边的状态接到面板/状态栏。
 * 三角化求值在服务端 `geom-sidecar`（见 `/api/geo/brep/tessellate`）。
 *
 * 关键约束：
 *  - mesh 是**显示缓存**，不写文档、不产生 undo；文档写回/撤销会整份替换对象，
 *    所以缓存按 id 存，用 `brepFingerprint`（规范化 JSON 哈希）判断几何是否
 *    仍是同一份；几何变了就丢掉旧网格，重新排队。
 *  - M3 LOD：`coarse`（deflection 0.1 / 3 万三角）先出形，`fine`
 *    （deflection 0.01 / 12 万三角）在选中/屏幕足够大时再补。同一 id 的请求
 *    带**版本号**：几何换版后旧响应一律丢弃；细档结果不会被迟到的粗档覆盖，
 *    粗档先到则先换上、细档到达再原地替换。
 *  - 队列按优先级取（选中 > 近相机；`priority` 越小越急），并发 2（可配 1–4）。
 *  - 预算：一次会话最多**粗档**三角化 `budget` 个 brep（细档是已入预算对象的
 *    升级，不重复计数）；超出后不再排队，状态里明确写"预算用尽"。
 *  - 失败不伪造网格：该 brep 保持 bbox 占位，错误按 id 记录并在属性面板可读；
 *    不自动重试（避免坏对象每个相机变化都再跑一遍），由 `retry(id, ...)` 手动。
 *    细档失败时**保留已有粗档**，只把 `fineError` 记下来（可读回退）。
 *  - 取消：`cancel(id)` / `retain(keepIds)`（相机移动后清掉不再可见的排队/在飞
 *    请求）/ `clear()` 会 abort 在飞请求并移除排队项；文档关闭/卸载时
 *    `dispose()` 释放计时器与订阅。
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

/**
 * LOD 两档参数（M3，与服务端 `tessellationTierParams` 同口径）。
 *
 * coarse 的目标是"200 Brep < 30 s 先出形"：deflection 0.2 / maxTriangles 2 万
 * （M2-B 的 0.1 档在软件 GL 下 33 s，主要卡在逐帧光栅化，不是三角化本身）；
 * fine 沿用 M2-B 的显示口径。
 */
export const BREP_TESSELLATE_TIER_DEFAULTS = Object.freeze({
  coarse: Object.freeze({ deflection: 0.2, angle: 0.6, maxTriangles: 20_000 }),
  fine: Object.freeze({ deflection: 0.01, angle: 0.35, maxTriangles: 120_000 }),
})

/** 屏幕直径达到该值（CSS 像素）就值得细档；选中对象无条件细档。 */
export const BREP_FINE_MIN_PIXELS = 220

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

/** 档位归一化：未知/缺省按粗档（先出形，绝不因为坏入参不画）。 */
export function normalizeTier(tier) {
  return tier === 'fine' ? 'fine' : 'coarse'
}

/**
 * 选中/屏幕像素 → LOD 档位（纯函数，验收直接断言）。
 *
 * - 选中对象：用户正在看它，直接细档（哪怕屏幕还小）；
 * - 屏幕直径 ≥ `fineMinPixels`（缺省 220 px）：细档；
 * - 其余：粗档先出形，相机靠近后由 `geo-viewport` 再补 fine。
 */
export function selectBrepTessellationTier(input = {}) {
  const settings = isRecord(input) ? input : {}
  if (settings.selected === true) return 'fine'
  const pixels = Number.isFinite(settings.pixels) ? settings.pixels : 0
  const threshold = Number.isFinite(settings.fineMinPixels)
    ? settings.fineMinPixels
    : BREP_FINE_MIN_PIXELS
  return pixels >= threshold ? 'fine' : 'coarse'
}

/** 档位参数：档位缺省 + 显式覆盖（与服务端 `tessellationTierParams` 同口径）。 */
export function resolveTierParams(tier, params = {}) {
  const source = isRecord(params) ? params : {}
  const defaults = BREP_TESSELLATE_TIER_DEFAULTS[normalizeTier(tier)]
  return {
    deflection:
      typeof source.deflection === 'number' && Number.isFinite(source.deflection) && source.deflection > 0
        ? source.deflection
        : defaults.deflection,
    angle:
      typeof source.angle === 'number' && Number.isFinite(source.angle) && source.angle > 0
        ? source.angle
        : defaults.angle,
    maxTriangles:
      Number.isSafeInteger(source.maxTriangles) && source.maxTriangles > 0
        ? source.maxTriangles
        : defaults.maxTriangles,
  }
}

/** 缓存键：指纹 + 实际生效的三角化参数 + 档位（不同 LOD 不能复用同一格网格）。 */
export function brepTessellationKey(brep, params = {}, tier = undefined) {
  const resolved = resolveTierParams(tier ?? 'fine', params)
  return (
    `${brepFingerprint(brep)}|d=${resolved.deflection}|a=${resolved.angle}|` +
    `t=${resolved.maxTriangles}` +
    (tier === undefined ? '' : `|tier=${normalizeTier(tier)}`)
  )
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
 *   batchSize?: number,
 *   budget?: number,
 *   params?: object,
 *   tier?: 'coarse'|'fine',
 *   requestTimeoutMs?: number,
 *   onChange?: Function,
 *   onMesh?: (id: string, mesh: object, meta: {tier: string}) => void,
 *   onError?: (id: string, error: object, meta: {tier: string}) => void,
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
  // M3：粗档要 <30 s；上限从 4 提到 8（sidecar 单线程，16 核机器可并行 8 个）。
  const concurrency = clampInteger(
    settings.concurrency,
    BREP_TESSELLATE_DEFAULTS.concurrency,
    1,
    8,
  )
  /** 单次 HTTP 请求合并几个 Brep（服务端单次上限 16）；1 = 逐条（旧行为）。 */
  const batchSize = clampInteger(settings.batchSize, 1, 1, 16)
  let budgetLimit = clampInteger(settings.budget, BREP_TESSELLATE_DEFAULTS.budget, 1, 5000)
  const requestTimeoutMs = clampInteger(
    settings.requestTimeoutMs,
    BREP_TESSELLATE_DEFAULTS.requestTimeoutMs,
    50,
    600_000,
  )
  // 调用方显式参数（**不填缺省**）：档位缺省由 `resolveTierParams` 提供，
  // 这里若先填 M2-B 的 fine 缺省，会把 coarse 的 deflection=0.1 覆盖回 0.01。
  const baseParams = isRecord(settings.params) ? settings.params : {}
  const defaultTier = normalizeTier(settings.tier)
  const onChange = typeof settings.onChange === 'function' ? settings.onChange : null
  const onMesh = typeof settings.onMesh === 'function' ? settings.onMesh : null
  const onError = typeof settings.onError === 'function' ? settings.onError : null
  const listeners = new Set()

  /** id → { mesh, fingerprint, key, tier, triangleCount, vertexCount, bytes } */
  const meshById = new Map()
  /** id → { status:'queued'|'running'|'done'|'error', tier, error, fineError } */
  const statusById = new Map()
  /** 排队项：{id, brep, priority, tier, params, key, fingerprint, version} */
  const queue = []
  /** 在飞：id → { controller, item, startedAt } */
  const inFlight = new Map()
  /**
   * 在飞**请求批次**（并发上限按批次数，不是条目数）。
   *
   * 一个批次可带 1–16 个 Brep；若按条目数算并发，batchSize=8 时第一批就把
   * 全部槽位占满，等于串行跑 sidecar（真机实测粗档反而更慢）。这里按批次
   * 计数，8 个批次可并行 = 8 个 sidecar。
   */
  const inFlightBatches = new Set()
  /** id → { version, targetTier, fingerprint }：版本号防旧结果覆盖；目标档位只升不降。 */
  const idStateById = new Map()
  /** 已占用预算的 id（细档升级不再重复计数）。 */
  const budgetedIds = new Set()
  /** 失败项的 brep 引用，供 `retry(id)` 使用（只留失败项，量小）。 */
  const failedBreps = new Map()
  let scheduledTotal = 0
  let doneCount = 0
  let failedCount = 0
  let triangleTotal = 0
  let coarseDone = 0
  let fineDone = 0
  let coarseTriangles = 0
  let fineTriangles = 0
  /** 累计完成的请求数（按档位；细档替换粗档不会让粗档完成数回退）。 */
  let coarseCompleted = 0
  let fineCompleted = 0
  let coarseFailed = 0
  let fineFailed = 0
  /** 验收/性能诊断：服务端自报耗时与客户端请求往返耗时（累计）。 */
  let serverMs = 0
  let clientMs = 0
  let requestCount = 0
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
      coarseDone,
      fineDone,
      coarseCompleted,
      fineCompleted,
      coarseFailed,
      fineFailed,
      coarseTriangles,
      fineTriangles,
      serverMs,
      clientMs,
      requestCount,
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

  function idStateOf(id) {
    let record = idStateById.get(id)
    if (record === undefined) {
      record = { version: 0, targetTier: defaultTier, fingerprint: undefined }
      idStateById.set(id, record)
    }
    return record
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
        tier: entry.tier,
        triangleCount: entry.triangleCount,
        vertexCount: entry.vertexCount,
        bytes: entry.bytes,
        // 细档失败但粗档可用：状态仍是 done（可读回退），原因单独给出。
        error: status?.fineError ?? null,
      }
    }
    if (status === undefined) return { status: 'idle', tier: null, triangleCount: 0, error: null }
    return {
      status: status.status,
      tier: status.tier ?? null,
      triangleCount: 0,
      error: status.error ?? null,
    }
  }

  /** 状态栏文案：运行中显示 N/M 与粗/细档进度，结束后显示三角数/失败数。 */
  function statusText() {
    const active = queue.length + inFlight.size
    if (active > 0) {
      const total = doneCount + failedCount + active
      const tierText = fineDone > 0 ? `（粗 ${coarseDone} / 细 ${fineDone}）` : ''
      return `三角化中 ${doneCount}/${total}${tierText}`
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

  /** 批次里已没有在飞条目时释放并发槽位（fetch 不响应 abort 的注入实现也不会卡住队列）。 */
  function releaseBatchIfEmpty(batch) {
    for (const item of batch.items) {
      if (inFlight.get(item.id)?.item === item) return false
    }
    inFlightBatches.delete(batch)
    return true
  }

  function sameParams(left, right) {
    return (
      left.deflection === right.deflection &&
      left.angle === right.angle &&
      left.maxTriangles === right.maxTriangles
    )
  }

  async function processQueue() {
    if (disposed) return
    while (inFlightBatches.size < concurrency) {
      const first = takeNext()
      if (first === null) break
      const items = [first]
      // 合并同档位/同参数的排队项：一次 HTTP 让 sidecar 处理多个 Brep，
      // 把 200 次进程启动/HTTP 往返压成 ~25 次（服务端单次上限 16）。
      if (batchSize > 1) {
        for (let index = 0; index < queue.length && items.length < batchSize; ) {
          const candidate = queue[index]
          if (candidate === undefined) break
          if (candidate.tier !== first.tier || !sameParams(candidate.params, first.params)) {
            index += 1
            continue
          }
          queue.splice(index, 1)
          items.push(candidate)
        }
      }
      const prepared = []
      for (const item of items) {
        const idState = idStateById.get(item.id)
        if (
          item.fingerprint !== brepFingerprint(item.brep) ||
          (idState !== undefined && item.version !== idState.version)
        ) {
          // 排队期间文档又换了一版几何：丢弃旧请求，重新入队最新版本。
          enqueue({
            id: item.id,
            brep: item.brep,
            priority: item.priority,
            tier: item.tier,
          })
          continue
        }
        prepared.push(item)
      }
      if (prepared.length === 0) continue
      const controller = new AbortController()
      const batch = { controller, items: prepared, timedOut: false, abortReason: null }
      inFlightBatches.add(batch)
      for (const item of prepared) {
        inFlight.set(item.id, { controller, item, batch })
        statusById.set(item.id, { status: 'running', tier: item.tier, error: null })
      }
      void requestBatch(batch)
    }
    requestEmit()
    if (queue.length === 0 && inFlight.size === 0) {
      requestEmit()
    }
  }

  function failure(code, message) {
    return { code, message }
  }

  /** 批量请求的传输层失败：取消 → 其余条目重新排队；超时/网络 → 逐条失败。 */
  function finishBatchTransport(batch, error) {
    if (batch.abortReason === 'cancel') {
      for (const item of batch.items) {
        if (inFlight.get(item.id)?.item !== item) continue
        inFlight.delete(item.id)
        statusById.delete(item.id)
        // 取消只针对某一条（相机移走/对象删除），同批其它条目仍在视口里：
        // 重新入队，不能因为同一批被 abort 就整批丢失。
        enqueue({ id: item.id, brep: item.brep, priority: item.priority, tier: item.tier })
      }
      requestEmit()
      scheduleProcess()
      return
    }
    for (const item of batch.items) {
      if (inFlight.get(item.id)?.item !== item) continue
      finishFailure(
        item,
        batch.controller.signal.aborted
          ? failure('geo-tessellate-timeout', `三角化超时（>${requestTimeoutMs} ms）`)
          : failure('geo-tessellate-network-error', `三角化请求失败：${messageOf(error)}`),
      )
    }
  }

  async function requestBatch(batch) {
    try {
      await requestBatchInner(batch)
    } finally {
      inFlightBatches.delete(batch)
      scheduleProcess()
    }
  }

  /** 发送一批（1..16）Brep：一次 HTTP、一次 sidecar；逐条回填成功/失败。 */
  async function requestBatchInner(batch) {
    const items = batch.items
    const first = items[0]
    if (first === undefined) return
    const controller = batch.controller
    const requestStartedAt = performance.now()
    let timer = null
    if (requestTimeoutMs > 0) {
      timer = setTimeout(() => {
        batch.timedOut = true
        controller.abort()
      }, requestTimeoutMs)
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
          breps: items.map((item) => ({ id: item.id, brep: item.brep })),
          tier: first.tier,
          deflection: first.params.deflection,
          angle: first.params.angle,
          maxTriangles: first.params.maxTriangles,
        }),
        signal: controller.signal,
      })
    } catch (error) {
      clearTimer()
      finishBatchTransport(batch, error)
      return
    } finally {
      clearTimer()
    }

    let body = null
    try {
      body = await response.json()
    } catch {
      body = null
    }
    // 诊断：把服务端自报耗时与实际往返分开累计（验收/性能回归用）。
    requestCount += 1
    clientMs += performance.now() - requestStartedAt
    const serverElapsed = isRecord(body) && isRecord(body.stats) ? body.stats.elapsedMs : undefined
    if (typeof serverElapsed === 'number' && Number.isFinite(serverElapsed)) {
      serverMs += serverElapsed
    }
    const active = items.filter((item) => inFlight.get(item.id)?.item === item)
    if (active.length === 0) return
    if (!response.ok) {
      const error = errorFromEnvelope(body, `三角化服务返回 HTTP ${response.status}`)
      for (const item of active) finishFailure(item, error)
      return
    }
    if (!isRecord(body) || body.ok !== true || !Array.isArray(body.meshes)) {
      const error = errorFromEnvelope(body, '三角化响应缺少 meshes 数组')
      for (const item of active) finishFailure(item, error)
      return
    }
    const byId = new Map()
    const byOrder = []
    for (const entry of body.meshes) {
      byOrder.push(entry)
      if (isRecord(entry) && typeof entry.id === 'string') byId.set(entry.id, entry)
    }
    for (let index = 0; index < active.length; index += 1) {
      const item = active[index]
      const result = byId.get(item.id) ?? byOrder[index]
      if (!isRecord(result)) {
        finishFailure(item, failure('geo-tessellate-missing-mesh', '三角化响应缺少该 Brep 的结果'))
        continue
      }
      if (isRecord(result.error)) {
        finishFailure(item, errorFromEnvelope(result, '三角化失败'))
        continue
      }
      const mesh = normalizeMeshPayload(result.mesh)
      if (mesh === null) {
        finishFailure(
          item,
          failure('geo-tessellate-invalid-response', '三角化响应的网格字段不合法'),
        )
        continue
      }
      finishSuccess(item, mesh)
    }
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

  /** 写入/替换该 id 的当前网格，并同步缓存字节/三角数/档位计数。 */
  function setMeshEntry(id, entry) {
    const existing = meshById.get(id)
    if (existing !== undefined) {
      cacheBytes -= existing.bytes
      triangleTotal -= existing.triangleCount
      if (existing.tier === 'fine') {
        fineDone -= 1
        fineTriangles -= existing.triangleCount
      } else {
        coarseDone -= 1
        coarseTriangles -= existing.triangleCount
      }
    }
    meshById.set(id, entry)
    cacheBytes += entry.bytes
    triangleTotal += entry.triangleCount
    if (entry.tier === 'fine') {
      fineDone += 1
      fineTriangles += entry.triangleCount
    } else {
      coarseDone += 1
      coarseTriangles += entry.triangleCount
    }
  }

  function dropMesh(id) {
    const existing = meshById.get(id)
    if (existing === undefined) return
    meshById.delete(id)
    cacheBytes -= existing.bytes
    triangleTotal -= existing.triangleCount
    if (existing.tier === 'fine') {
      fineDone -= 1
      fineTriangles -= existing.triangleCount
    } else {
      coarseDone -= 1
      coarseTriangles -= existing.triangleCount
    }
  }

  function finishSuccess(item, mesh) {
    // attempt 身份校验：同一 id 的旧 attempt 迟到时不得删掉/覆盖新的在飞条目。
    const active = inFlight.get(item.id)
    if (active === undefined || active.item !== item) return
    inFlight.delete(item.id)
    const idState = idStateOf(item.id)
    // 版本/几何校验：迟到的旧响应不得写进当前缓存（防旧结果覆盖新结果）。
    if (item.version !== idState.version || item.fingerprint !== brepFingerprint(item.brep)) {
      requestEmit()
      scheduleProcess()
      return
    }
    const existing = meshById.get(item.id)
    // 细档已经画上时，迟到的粗档不得把它降级。
    if (existing !== undefined && existing.tier === 'fine' && item.tier !== 'fine') {
      requestEmit()
      scheduleProcess()
      return
    }
    const entry = {
      mesh,
      fingerprint: item.fingerprint,
      key: item.key,
      tier: item.tier,
      triangleCount: mesh.triangleCount,
      vertexCount: mesh.vertexCount,
      bytes: meshBytes(mesh),
    }
    if (item.tier === 'fine') fineCompleted += 1
    else coarseCompleted += 1
    setMeshEntry(item.id, entry)
    const previousStatus = statusOf(item.id)
    if (previousStatus?.status !== 'done') {
      doneCount += 1
    }
    statusById.set(item.id, { status: 'done', tier: item.tier, error: null })
    failedBreps.delete(item.id)
    if (onMesh !== null) {
      try {
        onMesh(item.id, mesh, { tier: item.tier })
      } catch (error) {
        console.warn('[bio-plugin-cad3d] 三角化到达回调失败', error)
      }
    }
    // 粗档先到、目标档位是细：立刻排细档（同一个版本号）。
    if (item.tier !== 'fine' && idState.targetTier === 'fine') {
      enqueue({ id: item.id, brep: item.brep, priority: item.priority, tier: 'fine' })
    }
    requestEmit()
    scheduleProcess()
  }

  function finishFailure(item, error) {
    const active = inFlight.get(item.id)
    if (active === undefined || active.item !== item) return
    inFlight.delete(item.id)
    if (item.tier === 'fine') fineFailed += 1
    else coarseFailed += 1
    const existing = meshById.get(item.id)
    if (existing !== undefined) {
      // 已有网格（粗档/旧细档）时失败**保留**它：LOD 失败可读回退，不回退到 bbox。
      const previous = statusOf(item.id)
      statusById.set(item.id, {
        status: 'done',
        tier: existing.tier,
        error: null,
        fineError: error,
      })
      if (previous?.status !== 'done') doneCount += 1
    } else {
      if (statusOf(item.id)?.status !== 'error') failedCount += 1
      statusById.set(item.id, { status: 'error', tier: item.tier, error })
      failedBreps.set(item.id, { brep: item.brep, tier: item.tier, params: item.params })
    }
    if (onError !== null) {
      try {
        onError(item.id, error, { tier: item.tier })
      } catch (callbackError) {
        console.warn('[bio-plugin-cad3d] 三角化失败回调失败', callbackError)
      }
    }
    requestEmit()
    scheduleProcess()
  }

  /**
   * 入队一个 brep（`tier` 缺省 coarse）。
   *
   * 已缓存（指纹 + 档位足够）/已在队/在飞/已失败时返回 false 且不重复排队；
   * 缓存是粗档而请求细档时会排一次细档（这是 LOD 升级，不占新预算）；预算
   * 用尽时返回 false 并置 `budgetExhausted`。`priority` 越小越先处理。
   */
  function enqueue(entry) {
    if (disposed || !isRecord(entry)) return false
    const id = typeof entry.id === 'string' ? entry.id : ''
    const brep = entry.brep
    if (id === '' || !isRecord(brep)) return false
    const tier = normalizeTier(
      entry.tier !== undefined
        ? entry.tier
        : isRecord(entry.params) && entry.params.tier !== undefined
          ? entry.params.tier
          : defaultTier,
    )
    const overrideParams = isRecord(entry.params) ? entry.params : {}
    const params = resolveTierParams(tier, { ...baseParams, ...overrideParams })
    const fingerprint = brepFingerprint(brep)
    const key = `${fingerprint}|d=${params.deflection}|a=${params.angle}|t=${params.maxTriangles}|tier=${tier}`
    const priority = Number.isFinite(entry.priority) ? entry.priority : Number.MAX_SAFE_INTEGER

    const idState = idStateOf(id)
    const cached = meshById.get(id)
    // 几何换版判断要同时看**已缓存网格**与**在队/在飞请求**的指纹：第一次
    // 三角化还没回来时缓存是空的，只比缓存会漏掉"排队期间文档换了几何"。
    const geometryChanged =
      (cached !== undefined && cached.fingerprint !== fingerprint) ||
      (idState.fingerprint !== undefined && idState.fingerprint !== fingerprint)
    if (geometryChanged) {
      // 文档里几何换了：旧网格立即失效，版本号 +1，旧响应作废；在飞/排队的
      // 旧请求也一并取消（否则并发槽位还被旧几何占着，新请求发不出去）。
      dropMesh(id)
      idState.version += 1
      idState.targetTier = tier
      const running = inFlight.get(id)
      if (running !== undefined) {
        running.controller.abort()
        inFlight.delete(id)
        if (running.batch !== undefined) releaseBatchIfEmpty(running.batch)
      }
      const queuedIndex = queue.findIndex((item) => item.id === id)
      if (queuedIndex >= 0) queue.splice(queuedIndex, 1)
      statusById.delete(id)
    }
    idState.fingerprint = fingerprint
    // 目标档位只升不降：一旦要过细档，后续粗档请求不再降低目标。
    const targetTier = tier === 'fine' || idState.targetTier === 'fine' ? 'fine' : 'coarse'
    idState.targetTier = targetTier

    const current = statusOf(id)
    if (cached !== undefined && !geometryChanged) {
      if (cached.tier === 'fine') return false
      if (tier === 'coarse') return false
      // 粗档已缓存、请求细档：排队升级。
    }
    if (current?.status === 'queued' || current?.status === 'running') {
      if (!geometryChanged) {
        if (tier === 'fine' && current.status === 'queued') {
          // 队列里还是粗档：原地升级参数/键，避免先跑一遍粗档再跑细档。
          const queued = queue.find((item) => item.id === id)
          if (queued !== undefined) {
            queued.tier = 'fine'
            queued.params = params
            queued.key = key
            queued.fingerprint = fingerprint
            queued.priority = Math.min(queued.priority, priority)
            statusById.set(id, { status: 'queued', tier: 'fine', error: null })
            requestEmit()
            return false
          }
        }
        if (tier === 'fine' && current.status === 'running') {
          // 在飞粗档：让它先完成出形，成功后自动补细档（finishSuccess 里排）。
          return false
        }
        if (Number.isFinite(entry.priority)) {
          const queued = queue.find((item) => item.id === id)
          if (queued !== undefined) queued.priority = Math.min(queued.priority, priority)
        }
        return false
      }
      // 几何换版：取消旧请求，走下面重新入队。
      const running = inFlight.get(id)
      if (running !== undefined) {
        running.controller.abort()
        inFlight.delete(id)
        if (running.batch !== undefined) releaseBatchIfEmpty(running.batch)
      }
      const queuedIndex = queue.findIndex((item) => item.id === id)
      if (queuedIndex >= 0) queue.splice(queuedIndex, 1)
    }
    if (current?.status === 'error' && !geometryChanged && tier === 'coarse') return false
    if (statusOf(id)?.status === 'done' && cached?.fingerprint === fingerprint) {
      if (cached?.tier === 'fine' || tier === 'coarse') return false
    }
    if (!budgetedIds.has(id)) {
      if (scheduledTotal >= budgetLimit) {
        budgetExhausted = true
        requestEmit()
        return false
      }
      budgetedIds.add(id)
      scheduledTotal += 1
    }
    queue.push({
      id,
      brep,
      priority,
      tier,
      params,
      key,
      fingerprint,
      version: idState.version,
    })
    statusById.set(id, { status: 'queued', tier, error: null })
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
      tier: isRecord(entry) && entry.tier !== undefined ? entry.tier : (stored?.tier ?? 'coarse'),
      priority: isRecord(entry) && Number.isFinite(entry.priority) ? entry.priority : -1,
      ...(isRecord(entry) && isRecord(entry.params)
        ? { params: entry.params }
        : stored?.params === undefined
          ? {}
          : { params: stored.params }),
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
      // 同批其它条目由 finishBatchTransport 重新入队（只取消这一条）。
      running.batch.abortReason = 'cancel'
      running.controller.abort()
      inFlight.delete(id)
      statusById.delete(id)
      releaseBatchIfEmpty(running.batch)
      requestEmit()
      scheduleProcess()
      return true
    }
    return false
  }

  /**
   * 相机移动后保留集合：取消**不再可见**的排队/在飞请求（AbortSignal）。
   *
   * 只动排队/在飞，不清已缓存网格；返回取消的数量。宁可多取消一次重发，
   * 也不让拖动相机后继续算一批已经离开视锥的对象。
   */
  function retain(keepIds) {
    if (disposed) return 0
    const keep = keepIds instanceof Set ? keepIds : new Set(Array.isArray(keepIds) ? keepIds : [])
    let cancelled = 0
    for (let index = queue.length - 1; index >= 0; index -= 1) {
      const item = queue[index]
      if (item === undefined || keep.has(item.id)) continue
      queue.splice(index, 1)
      statusById.delete(item.id)
      cancelled += 1
    }
    for (const [id, running] of [...inFlight.entries()]) {
      if (keep.has(id)) continue
      running.batch.abortReason = 'cancel'
      running.controller.abort()
      inFlight.delete(id)
      statusById.delete(id)
      releaseBatchIfEmpty(running.batch)
      cancelled += 1
    }
    if (cancelled > 0) {
      requestEmit()
      scheduleProcess()
    }
    return cancelled
  }

  /** 对已缓存粗档再要一次细档（选中/相机靠近时由视口调用）。 */
  function requestFine(id, brep, priority = -1) {
    return enqueue({ id, brep, tier: 'fine', priority })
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
        dropMesh(id)
        if (statusOf(id)?.status === 'done') statusById.delete(id)
        doneCount = Math.max(0, doneCount - 1)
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
    inFlightBatches.clear()
    meshById.clear()
    statusById.clear()
    failedBreps.clear()
    idStateById.clear()
    budgetedIds.clear()
    cacheBytes = 0
    doneCount = 0
    failedCount = 0
    triangleTotal = 0
    coarseDone = 0
    fineDone = 0
    coarseTriangles = 0
    fineTriangles = 0
    coarseCompleted = 0
    fineCompleted = 0
    coarseFailed = 0
    fineFailed = 0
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
    requestFine,
    retry,
    cancel,
    retain,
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
    queued: () => queue.map((item) => ({ id: item.id, tier: item.tier, priority: item.priority })),
    /** 供验收：失败原因表。 */
    failures: () =>
      [...statusById.entries()]
        .filter(([, status]) => status.status === 'error')
        .map(([id, status]) => ({ id, tier: status.tier ?? null, error: status.error })),
  }
}
