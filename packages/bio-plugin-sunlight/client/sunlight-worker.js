/**
 * 累计日照 WebWorker 入口（M2，[ADR-0064](../../docs/adr/0064-arch-scheme-sunlight-analysis.md) §4）。
 *
 * 这个文件有两个身份：
 *
 * 1. **浏览器 worker 入口**：当它被 `new Worker(new URL('../sunlight-worker.js',
 *    import.meta.url), {type:'module'})` 加载时，模块顶层检测到 worker scope
 *    并装上消息处理；
 * 2. **Node 可测模块**：`handleMessage(message, context)` 与
 *    `installWorkerMessageHandler(scope)` 都是纯函数/纯装配，不依赖 DOM、
 *    不依赖 `self`，所以 `client/test/sunlight-worker.test.js` 能用假
 *    `postMessage` 直接驱动协议。
 *
 * ## 协议
 *
 * ```text
 * 主线程 → worker  {type:'run', meshes, samples, sunVectors, stepMinutes,
 *                   samplesPerMessage?, epsilon?, maxDistance?, recordHits?}
 * 主线程 → worker  {type:'cancel'}
 * worker → 主线程  {type:'progress', done, total}   // done/total = 采样点数
 * worker → 主线程  {type:'done', minutes: Float32Array, hits?: Uint8Array, stats}  // 走 Transferable
 * worker → 主线程  {type:'cancelled', done, total}
 * worker → 主线程  {type:'error', code, message}
 * ```
 *
 * - `done`/`total` 的单位是**采样点数**（进度条按"点"走）；一个点要乘上
 *   `sunDirectionCount` 条射线，所以进度 50% 不代表射线数 50%（不同时刻
 *   地平线以下时射线数本来就不同）；
 * - `{type:'cancel'}` 不是即时的：worker 在**每块之间**检查取消标志。块大小
 *   `samplesPerMessage`（默认 512 点）同时决定进度粒度与取消延迟；默认配置下
 *   单块在毫秒量级，取消的感知延迟可以忽略；
 * - 取消后**不再发 done**（发 `{type:'cancelled'}`）；主线程 `runner.js`
 *   通常直接 `terminate()`，这条消息只是能自证协议完整；
 * - 结果 `minutes` 通过 Transferable 移交（`postMessage(message, [buffer])`），
 *   避免每次分析把几十万浮点数再复制一遍；移交后 worker 内的 `minutes`
 *   被 detach，不能再读（也符合"发完就结束"的语义）。
 *
 * ## 为什么 meshes 复制、minutes 移交
 *
 * `meshes` 是 `api.viewport.sceneMesh()` 的只读快照数组，归视口所有；
 * 把它放进 Transferable 会 **detach 视口的几何缓冲**，下次渲染直接坏掉。
 * 所以 `meshes` 只做结构化克隆（复制），只有本任务新建的 `minutes` 走
 * Transferable。这是 M2 的一条硬约束（见 ADR-0064 §3 的只读桥接）。
 */

const F32 = Float32Array
const FALLBACK_DEFAULT_SUNLIGHT_EPSILON = 1e-6
const NODE_SOLAR_SPECIFIER = '@building-in-one/bio-solar'
const BROWSER_SOLAR_VENDOR_PATH = '/vendor/bio-solar/index.js'

/** 协议版本（消息里可带 `protocol`；不匹配时仍按当前版本尽力处理）。 */
export const SUNLIGHT_WORKER_PROTOCOL = 1

/** 每条进度消息默认处理的采样点数。 */
export const WORKER_DEFAULT_SAMPLES_PER_MESSAGE = 512

/** @type {Map<string, object>} */
const loadedSolarModules = new Map()
/** @type {Map<string, Promise<object>>} */
const pendingSolarModules = new Map()

function isNodeRuntime() {
  return (
    typeof process === 'object' &&
    process !== null &&
    typeof process.versions === 'object' &&
    process.versions !== null &&
    typeof process.versions.node === 'string'
  )
}

/**
 * 解析 `@building-in-one/bio-solar` 模块地址：
 * - 显式传入 `solarModuleUrl` 时优先使用（相对路径按当前 worker/模块 URL 补全）；
 * - Node 测试环境使用包名；
 * - 浏览器专用模块 Worker 不继承页面 `<script type="importmap">`，默认回退到
 *   `/vendor/bio-solar/index.js`。
 *
 * @param {unknown} [explicitUrl]
 * @returns {string}
 */
export function resolveDefaultSolarModuleUrl(explicitUrl) {
  const base =
    typeof location === 'object' && location !== null && typeof location.href === 'string'
      ? location.href
      : import.meta.url
  if (typeof explicitUrl === 'string' && explicitUrl.trim() !== '') {
    const trimmed = explicitUrl.trim()
    if (trimmed.startsWith('/') || trimmed.startsWith('./') || trimmed.startsWith('../')) {
      try {
        return new URL(trimmed, base).href
      } catch {
        return trimmed
      }
    }
    return trimmed
  }
  if (isNodeRuntime()) return NODE_SOLAR_SPECIFIER
  try {
    return new URL(BROWSER_SOLAR_VENDOR_PATH, base).href
  } catch {
    return BROWSER_SOLAR_VENDOR_PATH
  }
}

function defaultSolarEpsilon() {
  for (const mod of loadedSolarModules.values()) {
    if (typeof mod?.DEFAULT_SUNLIGHT_EPSILON === 'number') {
      return mod.DEFAULT_SUNLIGHT_EPSILON
    }
  }
  return FALLBACK_DEFAULT_SUNLIGHT_EPSILON
}

function getLoadedSolar(specifier) {
  return loadedSolarModules.get(specifier) ?? null
}

function loadSolarModule(specifier) {
  const cached = loadedSolarModules.get(specifier)
  if (cached !== undefined) return Promise.resolve(cached)
  const inflight = pendingSolarModules.get(specifier)
  if (inflight !== undefined) return inflight
  const promise = import(specifier).then(
    (mod) => {
      loadedSolarModules.set(specifier, mod)
      pendingSolarModules.delete(specifier)
      return mod
    },
    (error) => {
      pendingSolarModules.delete(specifier)
      throw error
    },
  )
  pendingSolarModules.set(specifier, promise)
  return promise
}

function defaultYieldToEventLoop() {
  return new Promise((resolve) => {
    if (typeof setTimeout === 'function') setTimeout(resolve, 0)
    else resolve()
  })
}

function errorMessageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 处理一条 worker 消息（纯函数；`context` 提供副作用出口）。
 *
 * @param {any} message 结构化克隆后的消息
 * @param {{
 *   post?: (message: object, transfer?: Transferable[]) => void,
 *   shouldCancel?: () => boolean,
 *   yieldToEventLoop?: () => Promise<unknown>,
 *   onProgress?: (done:number, total:number) => void,
 * }} [context]
 * @returns {Promise<object>} 处理结果（`{done}` / `{cancelled}` / `{error}` / `{ignored}`）
 */
export async function handleMessage(message, context = {}) {
  const post = typeof context.post === 'function' ? context.post : () => {}
  const shouldCancel =
    typeof context.shouldCancel === 'function' ? context.shouldCancel : () => false
  const yieldToEventLoop =
    typeof context.yieldToEventLoop === 'function'
      ? context.yieldToEventLoop
      : defaultYieldToEventLoop
  const onProgress =
    typeof context.onProgress === 'function' ? context.onProgress : () => {}

  if (message === null || typeof message !== 'object') {
    const text = '日照 worker 收到非法消息（不是对象）。'
    post({ type: 'error', code: 'invalid-message', message: text })
    return { error: text, cancelled: false }
  }

  if (message.type === 'cancel') {
    // 直接收到 cancel（没有在跑的任务）：回一条 cancelled 证明协议闭环。
    post({ type: 'cancelled', done: 0, total: 0 })
    return { cancelled: true }
  }

  if (message.type !== 'run') {
    const text = `日照 worker 不认识的消息类型：${String(message.type)}。`
    post({ type: 'error', code: 'unsupported-message', message: text })
    return { error: text, cancelled: false }
  }

  let solar = null
  try {
    if (context.solar !== undefined && context.solar !== null) {
      solar = context.solar
    } else if (typeof context.loadSolar === 'function') {
      solar = await context.loadSolar(resolveDefaultSolarModuleUrl(message.solarModuleUrl))
    } else {
      const specifier = resolveDefaultSolarModuleUrl(message.solarModuleUrl)
      solar = getLoadedSolar(specifier) ?? (await loadSolarModule(specifier))
    }
  } catch (error) {
    const text = errorMessageOf(error)
    post({ type: 'error', code: 'module-load-failed', message: text })
    return { error: text, cancelled: false }
  }

  if (shouldCancel()) {
    const rawSamples = message.samples
    const sampleValues =
      rawSamples !== null &&
      typeof rawSamples === 'object' &&
      !(rawSamples instanceof F32) &&
      typeof rawSamples.length !== 'number' &&
      rawSamples.positions !== undefined
        ? rawSamples.positions
        : rawSamples
    const total =
      sampleValues !== null &&
      sampleValues !== undefined &&
      typeof sampleValues.length === 'number'
        ? Math.floor(sampleValues.length / 3)
        : 0
    post({ type: 'cancelled', done: 0, total })
    return { cancelled: true, done: 0, total }
  }

  try {
    const {
      buildTriangleBvh,
      accumulateSunlightMinutes,
      computeSunlightStats,
      countAboveHorizon,
      DEFAULT_SUNLIGHT_EPSILON,
    } = solar
    const request = normalizeRunMessage(message, DEFAULT_SUNLIGHT_EPSILON)
    const occluder =
      request.meshes.length === 0 ? null : buildTriangleBvh(request.meshes)
    const sampleCount = request.sampleCount
    const minutes = new F32(sampleCount)
    // M3：逐时刻命中位（连续日照判定用）；不请求时不分配。
    const hits = request.recordHits
      ? new Uint8Array(sampleCount * request.sunCount)
      : null
    const aboveHorizonCount = countAboveHorizon(request.sunVectors)
    post({ type: 'progress', done: 0, total: sampleCount })
    onProgress(0, sampleCount)

    const chunkSize = request.samplesPerMessage
    let done = 0
    while (done < sampleCount) {
      if (shouldCancel()) {
        post({ type: 'cancelled', done, total: sampleCount })
        return { cancelled: true, done, total: sampleCount }
      }
      const take = Math.min(chunkSize, sampleCount - done)
      const part = accumulateSunlightMinutes({
        samples: request.samples.subarray(done * 3, (done + take) * 3),
        occluder,
        sunVectors: request.sunVectors,
        stepMinutes: request.stepMinutes,
        epsilon: request.epsilon,
        maxDistance: request.maxDistance,
        recordHits: hits !== null,
      })
      minutes.set(part.minutesPerSample, done)
      if (hits !== null && part.hits !== null) {
        hits.set(part.hits, done * request.sunCount)
      }
      done += take
      post({ type: 'progress', done, total: sampleCount })
      onProgress(done, sampleCount)
      await yieldToEventLoop()
    }

    if (shouldCancel()) {
      post({ type: 'cancelled', done, total: sampleCount })
      return { cancelled: true, done, total: sampleCount }
    }

    const stats = computeSunlightStats(minutes, {
      stepMinutes: request.stepMinutes,
      sunCount: request.sunCount,
      aboveHorizonCount,
      epsilon: request.epsilon,
      castRayCount: sampleCount * aboveHorizonCount,
    })
    // Transferable：把本任务新建的 buffer 移交主线程（meshes 绝不移交）。
    if (hits === null) {
      post({ type: 'done', minutes, stats }, [minutes.buffer])
    } else {
      post({ type: 'done', minutes, hits, stats }, [minutes.buffer, hits.buffer])
    }
    return { done: true, stats }
  } catch (error) {
    const text = errorMessageOf(error)
    post({ type: 'error', code: 'run-failed', message: text })
    return { error: text, cancelled: false }
  }
}

/** 校验 `run` 消息；非法输入抛出可读错误（由 handleMessage 转成 error 消息）。 */
export function normalizeRunMessage(message, defaultEpsilon = defaultSolarEpsilon()) {
  const rawSamples = message.samples
  const sampleValues =
    rawSamples !== null &&
    typeof rawSamples === 'object' &&
    !(rawSamples instanceof F32) &&
    typeof rawSamples.length !== 'number' &&
    rawSamples.positions !== undefined
      ? rawSamples.positions
      : rawSamples
  const samples = sampleValues instanceof F32
    ? sampleValues
    : new F32(sampleValues ?? [])
  if (samples.length % 3 !== 0) {
    throw new RangeError(`samples 长度必须是 3 的倍数（收到 ${samples.length}）。`)
  }
  const sunVectors = message.sunVectors instanceof F32
    ? message.sunVectors
    : new F32(message.sunVectors ?? [])
  if (sunVectors.length % 3 !== 0) {
    throw new RangeError(`sunVectors 长度必须是 3 的倍数（收到 ${sunVectors.length}）。`)
  }
  const stepMinutes = message.stepMinutes
  if (typeof stepMinutes !== 'number' || !Number.isFinite(stepMinutes) || !(stepMinutes > 0)) {
    throw new TypeError(`stepMinutes 必须是 > 0 的有限数（收到 ${String(stepMinutes)}）。`)
  }
  const samplesPerMessage =
    message.samplesPerMessage === undefined
      ? WORKER_DEFAULT_SAMPLES_PER_MESSAGE
      : message.samplesPerMessage
  if (!Number.isInteger(samplesPerMessage) || samplesPerMessage < 1) {
    throw new RangeError('samplesPerMessage 必须是 ≥ 1 的整数。')
  }
  const meshes = message.meshes === undefined || message.meshes === null ? [] : message.meshes
  if (!Array.isArray(meshes)) {
    throw new TypeError('meshes 必须是 M0 快照的 meshes 数组。')
  }
  const epsilon =
    message.epsilon === undefined
      ? defaultEpsilon
      : message.epsilon
  if (typeof epsilon !== 'number' || !Number.isFinite(epsilon) || epsilon < 0) {
    throw new TypeError(`epsilon 必须是 ≥ 0 的有限数（收到 ${String(epsilon)}）。`)
  }
  const maxDistance =
    message.maxDistance === undefined ? Infinity : message.maxDistance
  if (typeof maxDistance !== 'number' || Number.isNaN(maxDistance) || maxDistance < 0) {
    throw new TypeError(`maxDistance 必须是 ≥ 0 的数（收到 ${String(maxDistance)}）。`)
  }
  return {
    meshes,
    samples,
    sunVectors,
    stepMinutes,
    samplesPerMessage,
    epsilon,
    maxDistance,
    // M3：只认严格 true；其它值一律当"不记录"（与 runner 同口径）。
    recordHits: message.recordHits === true,
    sampleCount: samples.length / 3,
    sunCount: sunVectors.length / 3,
  }
}

/**
 * 把协议装到一个 worker 作用域上（`self` 或测试的假 scope）。
 *
 * 返回 `onMessage`，方便测试直接驱动；浏览器入口会把它挂到
 * `addEventListener('message')`（没有 addEventListener 的宿主退到
 * `scope.onmessage`）。**同一时刻只允许一个 run**：并发 run 回 `busy` 错误，
 * 避免两个任务抢同一个 `cancel` 标志与同一份进度。
 *
 * @param {{ postMessage: (message: object, transfer?: Transferable[]) => void }} scope
 */
export function installWorkerMessageHandler(scope, options = {}) {
  if (scope === null || typeof scope !== 'object' || typeof scope.postMessage !== 'function') {
    throw new TypeError('installWorkerMessageHandler 需要一个带 postMessage 的 worker scope。')
  }
  let cancelled = false
  let running = false
  let lastDone = 0
  let lastTotal = 0

  const post = (message, transfer) => {
    if (transfer === undefined) scope.postMessage(message)
    else scope.postMessage(message, transfer)
  }

  async function onMessage(event) {
    const message = event?.data ?? event
    if (message !== null && typeof message === 'object' && message.type === 'cancel') {
      cancelled = true
      // 没有在跑的任务：立即回 cancelled（跑着的任务会在块边界自己回）。
      if (!running) post({ type: 'cancelled', done: lastDone, total: lastTotal })
      return
    }
    if (running) {
      post({
        type: 'error',
        code: 'busy',
        message: '日照 worker 正在执行上一个任务；请先 cancel 再 run。',
      })
      return
    }
    running = true
    cancelled = false
    try {
      await handleMessage(message, {
        post,
        shouldCancel: () => cancelled,
        onProgress(done, total) {
          lastDone = done
          lastTotal = total
        },
        ...(options.solar !== undefined ? { solar: options.solar } : {}),
        ...(typeof options.loadSolar === 'function' ? { loadSolar: options.loadSolar } : {}),
        ...(typeof options.yieldToEventLoop === 'function'
          ? { yieldToEventLoop: options.yieldToEventLoop }
          : {}),
      })
    } finally {
      running = false
      cancelled = false
    }
  }

  return { onMessage }
}

/**
 * worker scope 检测。
 *
 * 三个条件同时成立才算 worker：
 *  - 有 `postMessage`；
 *  - 没有 `document`（浏览器主线程有）；
 *  - 没有 `window`（浏览器主线程有）。
 *
 * Node（`node --test`）三个条件一个都不成立，所以 import 本文件不会装消息
 * 处理，可以安全地被测试直接 import。
 */
function detectWorkerScope() {
  const candidate =
    typeof self !== 'undefined' && self !== null && typeof self === 'object' ? self : null
  if (candidate === null) return null
  if (typeof candidate.postMessage !== 'function') return null
  if (typeof candidate.document !== 'undefined') return null
  if (typeof window !== 'undefined') return null
  return candidate
}

const workerScope = detectWorkerScope()
if (workerScope !== null) {
  // 先同步挂好消息监听，避免主线程紧随 `new Worker()` 发出的首条 `run` 消息在
  // 异步模块加载完成前丢失；真正的 `@building-in-one/bio-solar` 在消息处理内按需加载。
  const { onMessage } = installWorkerMessageHandler(workerScope)
  if (typeof workerScope.addEventListener === 'function') {
    workerScope.addEventListener('message', (event) => {
      void onMessage(event)
    })
  } else {
    workerScope.onmessage = (event) => {
      void onMessage(event)
    }
  }
} else if (isNodeRuntime()) {
  // Node 单测环境：模块顶层预热缓存，使 `handleMessage` 首块同步行为与既有测试一致。
  const mod = await loadSolarModule(NODE_SOLAR_SPECIFIER)
  if (typeof import.meta.resolve === 'function') {
    try {
      loadedSolarModules.set(import.meta.resolve(NODE_SOLAR_SPECIFIER), mod)
    } catch {
      // 忽略不支持 import.meta.resolve 的宿主。
    }
  }
}
