/**
 * 累计日照的执行器（M2，[ADR-0064](../../../../docs/adr/0064-arch-scheme-sunlight-analysis.md) M2）。
 *
 * 一个执行器对应一个"分析任务"：有 WebWorker 就用 Worker，没有就退化为
 * **分块主线程计算**。模式如实报告为 `mode: 'worker' | 'inline'`，不假装。
 *
 * ## 为什么需要 inline 退化
 *
 * Worker 不是所有运行环境都有：Node 单测、旧浏览器、被安全策略禁用的
 * 嵌入式 WebView。没有 Worker 时"完全不分析"是最差的降级；分块主线程
 * 计算至少能出结果，代价是占用 UI 线程。分块策略：
 *
 * - 每块目标 **≤ 40ms**（留 10ms 给渲染/输入到 50ms 的感知阈值）；
 * - 自适应：块耗时 > 40ms 就减半，< 10ms 就翻倍（夹在 64…4096 点）；
 * - 每块之后 `await` 一次让出（默认 `setTimeout(0)`；测试可注入微任务让出）。
 *
 * 分块不会改变结果：`accumulate.js` 对每个采样点独立计算，按块拼接与一次
 * 算完完全一致（`runner.test.js` 用直接调 `accumulate` 的结果钉住）。
 *
 * ## Worker 生命周期（terminate + 重开）
 *
 * **每个任务一个 Worker**：任务结束（done/error/cancel）就 `terminate()`。
 * 再次执行或取消都会先终止旧 Worker 再建新的，因此"取消后不再回调 done"
 * 是结构性保证，而不是靠消息竞态——旧 Worker 已经被杀掉，晚到的消息到不了
 * 这里。
 *
 * ## 协议（与 `sunlight-worker.js` 对应）
 *
 * ```text
 * 主线程 → worker  {type:'run', meshes, samples, sunVectors, stepMinutes,
 *                   samplesPerMessage, epsilon, maxDistance}
 * 主线程 → worker  {type:'cancel'}
 * worker → 主线程  {type:'progress', done, total}     // done/total = 采样点数
 * worker → 主线程  {type:'done', minutes, stats}      // minutes 是 Transferable
 * worker → 主线程  {type:'cancelled', done, total}
 * worker → 主线程  {type:'error', message, code?}
 * ```
 *
 * `mode` 只在**主线程**判定（Worker 构造成功与否）；结果里的 `mode` 是本次
 * 任务实际用的模式，不会被下一次任务覆盖。
 *
 * ## 结果形状
 *
 * ```js
 * {
 *   mode: 'worker' | 'inline',
 *   cancelled: false,
 *   minutes: Float32Array,   // 每采样点有效日照分钟数
 *   hits: Uint8Array | null, // M3：逐时刻命中位（仅 recordHits:true 时非 null）
 *   stats: { sampleCount, sunDirectionCount, stepMinutes, windowMinutes, min, max, mean, … },
 * }
 * ```
 *
 * `hits` 长度 = 采样点数 × 时刻数（行优先），给 `standards.js` 的连续日照
 * 判定用；不请求时是 `null`（不分配几十万字节）。
 *
 * 失败时**不 reject**：`result` 解析为 `{mode, cancelled:false, error}` 并回调
 * `onError(error)`。这样调用方只用回调也不会产生 unhandled rejection。
 */

import { buildTriangleBvh } from '@building-in-one/bio-solar'
import {
  DEFAULT_SUNLIGHT_EPSILON,
  accumulateSunlightMinutes,
  computeSunlightStats,
  countAboveHorizon,
} from '@building-in-one/bio-solar'

const F32 = Float32Array

/** 默认每条 worker 消息处理的采样点数（也是 inline 初始块大小）。 */
export const DEFAULT_SAMPLES_PER_MESSAGE = 512

/** inline 分块硬上限：块再大也不能超过 4096 点（保护大场景的响应性）。 */
export const MAX_INLINE_CHUNK_SAMPLES = 4096

/** inline 分块硬下限：块再小会让调度开销超过计算本身。 */
export const MIN_INLINE_CHUNK_SAMPLES = 64

/** 单块目标耗时（毫秒）。 */
export const INLINE_CHUNK_TARGET_MS = 40

function defaultNow() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now()
  }
  return Date.now()
}

function defaultYieldToEventLoop() {
  return new Promise((resolve) => {
    if (typeof setTimeout === 'function') setTimeout(resolve, 0)
    else resolve()
  })
}

/**
 * 默认 Worker 工厂：浏览器里 `new Worker(url, {type:'module'})`。
 *
 * `import.meta.url` 是 `client/analysis/runner.js`（浏览器里是
 * `/plugins/<id>/analysis/runner.js`），所以 worker 入口的 URL 是
 * `../sunlight-worker.js` → `/plugins/<id>/sunlight-worker.js`，正好落在
 * demo 静态服务的插件目录下。Node 里 `Worker` 不存在 → 返回 null → inline。
 */
function defaultWorkerFactory(workerUrl) {
  if (typeof Worker !== 'function') return null
  return new Worker(workerUrl, { type: 'module' })
}

/**
 * 解析主线程视角的 `@building-in-one/bio-solar` 模块 URL，传给模块 Worker 使用。
 * 浏览器专用模块 Worker 不继承页面 `<script type="importmap">`，在主线程先经
 * `import.meta.resolve` 解析出真实 URL（或退到 `/vendor/bio-solar/index.js`）
 * 可确保部署在任意路径下都能准确加载。
 */
function resolveDefaultSolarModuleUrl() {
  try {
    if (typeof import.meta.resolve === 'function') {
      const resolved = import.meta.resolve('@building-in-one/bio-solar')
      if (typeof resolved === 'string' && resolved.length > 0) return resolved
    }
  } catch {
    // 某些运行环境可能不支持对 bare specifier 调 import.meta.resolve。
  }
  return '/vendor/bio-solar/index.js'
}

function assertFiniteNumber(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${name} 必须是有限数（收到 ${String(value)}）。`)
  }
  return value
}

function toFloat32Array(values, name) {
  if (values === null || values === undefined) throw new TypeError(`${name} 不能为空。`)
  if (values instanceof F32) return values
  if (typeof values.length !== 'number') {
    throw new TypeError(`${name} 必须是可索引的数值序列（Float32Array/数组）。`)
  }
  const out = new F32(values.length)
  for (let index = 0; index < values.length; index += 1) out[index] = values[index]
  return out
}

/**
 * 校验并规范化一次请求。
 *
 * `samples` 可以是扁平坐标数组，也可以是 `sampling.vertexSamples()` 的返回
 * 对象（取 `positions`）。`meshes` 是 M0 快照的 `meshes` 数组——**原样**交给
 * worker（结构化克隆复制，不 transfer：这些数组属于视口，不能被 detach）。
 */
function normalizeRequest(request) {
  if (request === null || typeof request !== 'object') {
    throw new TypeError('runner.run(request) 需要对象参数。')
  }
  const rawSamples = request.samples
  const sampleValues =
    rawSamples !== null &&
    typeof rawSamples === 'object' &&
    !(rawSamples instanceof F32) &&
    typeof rawSamples.length !== 'number' &&
    rawSamples.positions !== undefined
      ? rawSamples.positions
      : rawSamples
  const samples = toFloat32Array(sampleValues, 'samples')
  if (samples.length % 3 !== 0) {
    throw new RangeError(`samples 长度必须是 3 的倍数（收到 ${samples.length}）。`)
  }
  const sunVectors = toFloat32Array(request.sunVectors, 'sunVectors')
  if (sunVectors.length % 3 !== 0) {
    throw new RangeError(`sunVectors 长度必须是 3 的倍数（收到 ${sunVectors.length}）。`)
  }
  const stepMinutes = assertFiniteNumber(request.stepMinutes, 'stepMinutes')
  if (!(stepMinutes > 0)) throw new RangeError('stepMinutes 必须 > 0。')
  const epsilon =
    request.epsilon === undefined
      ? DEFAULT_SUNLIGHT_EPSILON
      : assertFiniteNumber(request.epsilon, 'epsilon')
  if (epsilon < 0) throw new RangeError('epsilon 必须 ≥ 0。')
  const maxDistance =
    request.maxDistance === undefined
      ? Infinity
      : assertFiniteNumber(request.maxDistance, 'maxDistance')
  if (!(maxDistance >= 0)) throw new RangeError('maxDistance 必须 ≥ 0。')
  const meshes = request.meshes === undefined || request.meshes === null ? [] : request.meshes
  if (!Array.isArray(meshes)) {
    throw new TypeError('meshes 必须是 M0 快照的 meshes 数组。')
  }
  // M3：逐时刻命中序列（连续日照用）。只接受布尔语义，缺省 false。
  const recordHits = request.recordHits === true
  return {
    meshes,
    samples,
    sunVectors,
    stepMinutes,
    epsilon,
    maxDistance,
    recordHits,
    sampleCount: samples.length / 3,
    sunCount: sunVectors.length / 3,
  }
}

/**
 * 创建执行器。
 *
 * @param {{
 *   workerUrl?: URL | string,
 *   workerFactory?: ((url: URL|string) => object | null) | null,
 *   samplesPerMessage?: number,
 *   inlineChunkSamples?: number,
 *   yieldToEventLoop?: () => Promise<unknown>,
 *   now?: () => number,
 * }} [options]
 */
export function createSunlightRunner(options = {}) {
  const workerUrl = options.workerUrl ?? new URL('../sunlight-worker.js', import.meta.url)
  const solarModuleUrl =
    typeof options.solarModuleUrl === 'string' && options.solarModuleUrl.trim() !== ''
      ? options.solarModuleUrl.trim()
      : resolveDefaultSolarModuleUrl()
  const workerFactory =
    options.workerFactory === undefined ? defaultWorkerFactory : options.workerFactory
  const samplesPerMessageRaw =
    options.samplesPerMessage === undefined
      ? DEFAULT_SAMPLES_PER_MESSAGE
      : options.samplesPerMessage
  if (!Number.isInteger(samplesPerMessageRaw) || samplesPerMessageRaw < 1) {
    throw new RangeError('samplesPerMessage 必须是 ≥ 1 的整数。')
  }
  const samplesPerMessage = samplesPerMessageRaw
  const inlineChunkSamplesRaw =
    options.inlineChunkSamples === undefined ? samplesPerMessage : options.inlineChunkSamples
  if (!Number.isInteger(inlineChunkSamplesRaw) || inlineChunkSamplesRaw < 1) {
    throw new RangeError('inlineChunkSamples 必须是 ≥ 1 的整数。')
  }
  const inlineChunkSamples = Math.min(
    MAX_INLINE_CHUNK_SAMPLES,
    Math.max(1, inlineChunkSamplesRaw),
  )
  const yieldToEventLoop =
    typeof options.yieldToEventLoop === 'function'
      ? options.yieldToEventLoop
      : defaultYieldToEventLoop
  const now = typeof options.now === 'function' ? options.now : defaultNow

  let active = null
  let disposed = false

  function cancel() {
    if (active !== null) active.cancel()
  }

  function dispose() {
    cancel()
    disposed = true
  }

  /**
   * 启动一次分析。
   *
   * @param {object} request 见 {@link normalizeRequest}
   * @param {{
   *   onProgress?: (progress: {done:number, total:number, mode:'worker'|'inline'}) => void,
   *   onDone?: (result: object) => void,
   *   onError?: (error: Error) => void,
   * }} [callbacks]
   * @returns {{
   *   mode:'worker'|'inline',
   *   request: object,
   *   result: Promise<object>,
   *   cancel: () => void,
   * }}
   */
  function run(request, callbacks = {}) {
    if (disposed) throw new Error('执行器已 dispose，不能再 run。')
    cancel()
    const normalized = normalizeRequest(request)
    const onProgress = typeof callbacks.onProgress === 'function' ? callbacks.onProgress : () => {}
    const onDone = typeof callbacks.onDone === 'function' ? callbacks.onDone : () => {}
    const onError = typeof callbacks.onError === 'function' ? callbacks.onError : () => {}

    let worker = null
    let fallbackReason = null
    if (typeof workerFactory === 'function') {
      try {
        worker = workerFactory(workerUrl)
      } catch (error) {
        // Worker 构造失败（CSP/跨源/不支持 module worker）：退回 inline。
        // 不当作任务失败（结果仍然可用），但把原因放在 handle 上，界面可以
        // 如实写"当前模式 inline（原因）"。
        worker = null
        fallbackReason = normalizeError(error).message
      }
    }
    if (worker === null && fallbackReason === null) {
      fallbackReason = '当前宿主没有 WebWorker（Worker 构造函数不可用）'
    }
    let currentMode = worker !== null ? 'worker' : 'inline'
    let currentFallbackReason = fallbackReason
    let workerResponded = false

    let cancelled = false
    let settled = false
    let resolveResult = () => {}
    const result = new Promise((resolve) => {
      resolveResult = resolve
    })

    const handle = {
      get mode() {
        return currentMode
      },
      /** inline 模式下 Worker 缺席/构造失败/启动失败的原因（worker 模式为 null）。 */
      get fallbackReason() {
        return currentFallbackReason
      },
      request: normalized,
      result,
      cancel() {
        if (cancelled || settled) return
        cancelled = true
        if (currentMode === 'worker') terminateWorker()
        active = null
        settled = true
        resolveResult({ mode: currentMode, cancelled: true })
      },
    }

    function terminateWorker() {
      if (worker === null) return
      const instance = worker
      worker = null
      instance.onmessage = null
      instance.onerror = null
      try {
        instance.terminate?.()
      } catch {
        // terminate 在已死掉的 worker 上是无害的；不同宿主实现可能抛错。
      }
    }

    function settle(value) {
      if (settled) return
      settled = true
      active = null
      resolveResult(value)
    }

    function fail(error) {
      const normalizedError = normalizeError(error)
      if (currentMode === 'worker') terminateWorker()
      if (settled) return
      onError(normalizedError)
      settle({ mode: currentMode, cancelled: false, error: normalizedError })
    }

    function startInline() {
      // ── inline：分块主线程计算 ──────────────────────────────────
      void (async () => {
        try {
          // 先让出一拍：调用方（面板）刚 setState/改按钮，先让界面画出来再
          // 开始建树（建树本身是同步的，无法切块）。
          await yieldToEventLoop()
          if (cancelled || settled) return
          const occluder =
            normalized.meshes.length === 0 ? null : buildTriangleBvh(normalized.meshes)
          const sampleCount = normalized.sampleCount
          const minutes = new F32(sampleCount)
          const hits = normalized.recordHits
            ? new Uint8Array(sampleCount * normalized.sunCount)
            : null
          const aboveHorizonCount = countAboveHorizon(normalized.sunVectors)
          const maxChunk = Math.max(1, Math.min(MAX_INLINE_CHUNK_SAMPLES, sampleCount))
          let chunk = Math.max(1, Math.min(inlineChunkSamples, maxChunk))
          let done = 0
          while (done < sampleCount) {
            if (cancelled || settled) return
            const take = Math.min(chunk, sampleCount - done)
            const startedAt = now()
            const part = accumulateSunlightMinutes({
              samples: normalized.samples.subarray(done * 3, (done + take) * 3),
              occluder,
              sunVectors: normalized.sunVectors,
              stepMinutes: normalized.stepMinutes,
              epsilon: normalized.epsilon,
              maxDistance: normalized.maxDistance,
              recordHits: hits !== null,
            })
            minutes.set(part.minutesPerSample, done)
            if (hits !== null && part.hits !== null) {
              hits.set(part.hits, done * normalized.sunCount)
            }
            done += take
            onProgress({ done, total: sampleCount, mode: 'inline' })
            const elapsed = now() - startedAt
            if (elapsed > INLINE_CHUNK_TARGET_MS && chunk > MIN_INLINE_CHUNK_SAMPLES) {
              chunk = Math.max(MIN_INLINE_CHUNK_SAMPLES, Math.floor(chunk / 2))
            } else if (elapsed < INLINE_CHUNK_TARGET_MS / 4 && chunk < maxChunk) {
              chunk = Math.min(maxChunk, chunk * 2)
            }
            await yieldToEventLoop()
          }
          if (cancelled || settled) return
          const stats = computeSunlightStats(minutes, {
            stepMinutes: normalized.stepMinutes,
            sunCount: normalized.sunCount,
            aboveHorizonCount,
            epsilon: normalized.epsilon,
            castRayCount: sampleCount * aboveHorizonCount,
          })
          const value = { mode: 'inline', cancelled: false, minutes, hits, stats }
          settle(value)
          onDone(value)
        } catch (error) {
          fail(error)
        }
      })()
    }

    function fallbackToInline(reason) {
      if (cancelled || settled || currentMode === 'inline') return
      terminateWorker()
      currentMode = 'inline'
      currentFallbackReason = reason
      startInline()
    }

    active = handle

    if (currentMode === 'worker') {
      worker.onmessage = (event) => {
        if (settled || cancelled) return
        const message = event?.data
        if (message === null || typeof message !== 'object') return
        switch (message.type) {
          case 'progress':
            workerResponded = true
            onProgress({
              done: Number(message.done) || 0,
              total: Number(message.total) || 0,
              mode: 'worker',
            })
            return
          case 'done': {
            workerResponded = true
            if (cancelled || settled) return
            const minutes = message.minutes instanceof F32
              ? message.minutes
              : new F32(message.minutes ?? [])
            const value = {
              mode: 'worker',
              cancelled: false,
              minutes,
              // M3：只有请求了 recordHits 才有；worker 用 Transferable 移交。
              hits: message.hits instanceof Uint8Array ? message.hits : null,
              stats: message.stats,
            }
            terminateWorker()
            if (settled) return
            settle(value)
            onDone(value)
            return
          }
          case 'cancelled':
            workerResponded = true
            // 主动 cancel 已经 resolve 过了；这里只处理"worker 自己停下"。
            terminateWorker()
            if (!settled) settle({ mode: currentMode, cancelled: true })
            return
          case 'error':
            if (!workerResponded && message.code === 'module-load-failed') {
              fallbackToInline(
                message.message === undefined || message.message === ''
                  ? '日照分析 worker 模块加载失败。'
                  : `日照分析 worker 模块加载失败：${message.message}`,
              )
              return
            }
            workerResponded = true
            fail(new Error(message.message ?? '日照分析 worker 报错。'))
            return
          default:
            return
        }
      }
      worker.onerror = (event) => {
        if (settled || cancelled) return
        const reason =
          event?.message === undefined || event.message === ''
            ? '日照分析 worker 启动失败。'
            : `日照分析 worker 启动失败：${event.message}`
        // 尚未收到 worker 任何有效消息（progress/done/error）：说明在模块解析或
        // 启动阶段失败，终止 worker 并平滑退回 inline，而不是直接中断分析。
        if (!workerResponded) {
          event?.preventDefault?.()
          fallbackToInline(reason)
          return
        }
        fail(new Error(reason))
      }
      try {
        worker.postMessage({
          type: 'run',
          meshes: normalized.meshes,
          samples: normalized.samples,
          sunVectors: normalized.sunVectors,
          stepMinutes: normalized.stepMinutes,
          epsilon: normalized.epsilon,
          maxDistance: normalized.maxDistance,
          recordHits: normalized.recordHits,
          samplesPerMessage,
          solarModuleUrl,
        })
      } catch (error) {
        fail(error)
      }
      return handle
    }

    startInline()

    return handle
  }

  return {
    /** 当前是否有一个未结束的任务。 */
    get running() {
      return active !== null && !disposed
    },
    /** 本次进程里 Worker 是否可用（构造失败过一次也会如实反映）。 */
    get workerAvailable() {
      return typeof Worker === 'function'
    },
    run,
    cancel,
    dispose,
  }
}

function normalizeError(error) {
  if (error instanceof Error) return error
  return new Error(typeof error === 'string' ? error : String(error))
}
