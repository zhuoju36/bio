/**
 * 累计日照分析的**共享执行链**（M3，[ADR-0064](../../../docs/adr/0064-arch-scheme-sunlight-analysis.md) M3）。
 *
 * M2 把"读快照 → 采样 → 太阳向量 → runner → 云图"整条链写在分析面板里。
 * M3 需要**第二个调用方**（`sunlight.run_analysis` AI 工具）走同一条链，并且
 * 报告必须与屏幕摘要同源，于是把这条链抽成会话对象：
 *
 * ```text
 * state（城市/日期/真北）+ 面板/工具给的窗口与步长
 *   → api.viewport.sceneMesh()      M0 只读快照
 *   → vertexSamples()               采样点
 *   → sunVectorsForWindow()         时间窗 → 太阳方向
 *   → runner.run()                  worker / inline
 *   → record（本次运行的全部数据）   ← 面板摘要、报告导出、AI 工具都读它
 * ```
 *
 * ## 为什么 record 里带 `state`
 *
 * 报告要写"当时用的城市/日期/真北"。如果报告读的是"点击导出那一刻"的
 * state，用户中途切了城市就会得到一份**条件与结果不匹配**的报告。所以
 * `record.state` 是运行开始时的快照，报告用它，屏幕摘要也用它。
 *
 * ## 场地联动（ADR-0065 M2）
 *
 * 可选注入 `site`（`createSiteLink()`）：地形高程加到**采样点 Z** 的副本上
 * （`Z += h`），只影响 ray-cast；`result.positions` 仍是模型坐标（云图/CSV
 * 对齐）。`record.result.siteBasis` 记录本次运行时的真北来源、地形、遮挡体
 * 计数，报告与摘要读它而不是"导出那一刻"的实时上下文。没有 site 时行为与
 * M2 之前逐值一致。
 *
 * ## 错误用 code 而不是文案
 *
 * 同一类失败要在面板（中文 i18n）与 AI 工具（中文可操作提示）里说清楚，
 * 但两处措辞不同。会话只抛带 `code` 的 `Error`（`SUNLIGHT_SESSION_ERRORS`），
 * 展示层按 code 换成自己的文案；`message` 保留技术细节（日志/兜底用）。
 *
 * ## 逐时刻命中序列的开关
 *
 * `recordHits` 默认开，但只在 `采样点数 × 时刻数 ≤ SUNLIGHT_MAX_HIT_SERIES_CELLS`
 * （400 万格 ≈ 4 MB Uint8Array）时才真的请求——连续日照判定需要它，但
 * "1 分钟步长 × 2 万采样点"会要 9600 万格，那种规模只给累计值并在界面
 * 写明"未记录逐时刻命中"。
 *
 * ## 生命周期
 *
 * `dispose()` 取消进行中的任务并清空 `lastRun`；重复 `dispose()` 安全。
 * 面板卸载只 cancel，不 dispose（AI 工具可能还在用它）。
 */

import { SUNLIGHT_ANALYSIS_DEFAULT_MAX_SAMPLES, sunVectorsForWindow, windowTimeCount } from '@building-in-one/bio-solar'
import { vertexSamples } from '@building-in-one/bio-solar'
import { createSunlightRunner } from './analysis/runner.js'
import { stateSunlightInput } from './viewer-state.js'
import { describeTerrainText, terrainElevationAt } from './site-linkage.js'

/** 逐时刻命中序列的格数上限（采样点数 × 时刻数）。 */
export const SUNLIGHT_MAX_HIT_SERIES_CELLS = 4000000

/** 会话错误 code（展示层按它换文案）。 */
export const SUNLIGHT_SESSION_ERRORS = Object.freeze({
  disposed: 'sunlight-disposed',
  running: 'sunlight-running',
  noViewport: 'sunlight-no-viewport',
  noModel: 'sunlight-no-model',
  noSamples: 'sunlight-no-samples',
  badWindow: 'sunlight-bad-window',
  zeroSun: 'sunlight-zero-sun',
  runFailed: 'sunlight-run-failed',
})

/**
 * 造一个带 code 的会话错误。
 *
 * @param {string} code @param {string} message
 */
export function createSunlightSessionError(code, message) {
  const error = new Error(message)
  error.name = 'SunlightSessionError'
  error.code = code
  return error
}

/** 一次分析用的窗口（校验 + 归一化）；非法时抛 `badWindow`。 */
function normalizeWindow(params, stateSnapshot) {
  const startMinutes = params.startMinutes
  const endMinutes = params.endMinutes
  const stepMinutes = params.stepMinutes
  try {
    windowTimeCount(startMinutes, endMinutes, stepMinutes)
  } catch (error) {
    throw createSunlightSessionError(
      SUNLIGHT_SESSION_ERRORS.badWindow,
      `${error instanceof Error ? error.message : String(error)}` +
        `（城市 ${stateSnapshot.cityId}，${stateSnapshot.year}-${stateSnapshot.month}-${stateSnapshot.day}）`,
    )
  }
  return { startMinutes, endMinutes, stepMinutes }
}

/** 快照里出现的网格 bodyId 数（报告里"遮挡体"的计数口径）。 */
function countOccluderBodies(meshes) {
  const ids = new Set()
  for (const mesh of meshes) {
    const bodyId = mesh?.bodyId
    ids.add(bodyId === undefined || bodyId === null ? '' : String(bodyId))
  }
  return ids.size
}

/**
 * 创建共享分析会话。
 *
 * @param {{
 *   state: {get: () => object},
 *   viewport?: object|null,
 *   runner?: object|null,
 *   heatmap?: {setResult: (result: object) => unknown, clear?: () => unknown}|null,
 *   site?: {getContext: () => object|null, terrainText: () => string}|null,
 *   workerFactory?: ((url: URL|string) => object|null)|null,
 *   now?: () => number,
 * }} options
 */
export function createSunlightAnalysisSession(options = {}) {
  const state = options.state
  if (state === null || typeof state !== 'object' || typeof state.get !== 'function') {
    throw new TypeError('createSunlightAnalysisSession 需要 viewer-state 实例。')
  }
  const viewport = options.viewport ?? null
  const heatmap = options.heatmap ?? null
  // M2 场地联动：只读 `site.context.v1`（没有服务时 null → 行为与基线一致）。
  const site = options.site ?? null
  const now =
    typeof options.now === 'function'
      ? options.now
      : () => (typeof performance !== 'undefined' ? performance.now() : Date.now())
  const runner =
    options.runner ??
    createSunlightRunner({ workerFactory: options.workerFactory })
  const ownsRunner = options.runner === undefined || options.runner === null

  let active = null
  let lastRun = null
  let disposed = false
  const listeners = new Set()

  function emit() {
    for (const listener of [...listeners]) {
      try {
        listener(lastRun)
      } catch (error) {
        console.error('[bio-plugin-sunlight] 分析会话订阅回调失败', error)
      }
    }
  }

  /**
   * 启动一次分析（同步返回句柄；结果在 `promise` 上）。
   *
   * 校验失败**同步抛**带 code 的 Error（调用方不必处理半启动状态）；
   * runner 的失败在 promise 上 reject 同一个 code。
   *
   * @param {{startMinutes:number, endMinutes:number, stepMinutes:number,
   *   maxSamples?:number, recordHits?:boolean}} params
   * @param {{onProgress?: (progress:object) => void}} [callbacks]
   */
  function run(params = {}, callbacks = {}) {
    if (disposed) {
      throw createSunlightSessionError(
        SUNLIGHT_SESSION_ERRORS.disposed,
        '日照分析会话已释放，不能再执行分析。',
      )
    }
    if (active !== null) {
      throw createSunlightSessionError(
        SUNLIGHT_SESSION_ERRORS.running,
        '已有一次日照分析在运行；请等待完成或先取消。',
      )
    }
    if (viewport === null || typeof viewport.sceneMesh !== 'function') {
      throw createSunlightSessionError(
        SUNLIGHT_SESSION_ERRORS.noViewport,
        '没有 api.viewport.sceneMesh()，读不到场景网格。',
      )
    }
    const stateSnapshot = state.get()
    const window = normalizeWindow(params, stateSnapshot)
    const maxSamples =
      params.maxSamples === undefined
        ? SUNLIGHT_ANALYSIS_DEFAULT_MAX_SAMPLES
        : params.maxSamples
    if (!Number.isInteger(maxSamples) || maxSamples < 1) {
      throw createSunlightSessionError(
        SUNLIGHT_SESSION_ERRORS.badWindow,
        `采样上限必须是 ≥ 1 的整数（收到 ${String(params.maxSamples)}）。`,
      )
    }

    let snapshot
    try {
      snapshot = viewport.sceneMesh()
    } catch (error) {
      throw createSunlightSessionError(
        SUNLIGHT_SESSION_ERRORS.runFailed,
        `读取场景网格快照失败：${error instanceof Error ? error.message : String(error)}`,
      )
    }
    const meshes = Array.isArray(snapshot?.meshes) ? snapshot.meshes : []
    if (meshes.length === 0) {
      throw createSunlightSessionError(
        SUNLIGHT_SESSION_ERRORS.noModel,
        '场景里没有可分析的三角网格（快照 meshes 为空）。',
      )
    }

    let samples
    try {
      samples = vertexSamples(meshes, { maxSamples })
    } catch (error) {
      throw createSunlightSessionError(
        SUNLIGHT_SESSION_ERRORS.runFailed,
        `采样失败：${error instanceof Error ? error.message : String(error)}`,
      )
    }
    if (samples.count === 0) {
      throw createSunlightSessionError(
        SUNLIGHT_SESSION_ERRORS.noSamples,
        '网格里没有可用顶点（全部非有限或已被隐藏）。',
      )
    }

    /**
     * 场地联动（M2）：地形高程作为**采样点 Z 的基准**（`Z += h`）。
     *
     * 只改交给 ray-cast 的采样点副本，`samples.positions`（云图/CSV 用的模型
     * 坐标）保持原样——否则云图会浮在体块上方，CSV 里的 z 也不再是模型坐标。
     * 遮挡体集合仍是**全部**场景网格（保守），不因 `contextOccluders` 标记而减少。
     */
    const siteContext = site === null ? null : site.getContext()
    const terrain = siteContext !== null && typeof siteContext === 'object'
      ? siteContext.terrain ?? null
      : null
    let analysisPositions = samples.positions
    let terrainApplied = false
    let elevationMin = null
    let elevationMax = null
    if (terrain !== null && typeof terrain === 'object') {
      const shifted = new Float32Array(samples.positions.length)
      shifted.set(samples.positions)
      let applied = false
      for (let index = 0; index < samples.count; index += 1) {
        const base = index * 3
        const elevation = terrainElevationAt(
          terrain,
          shifted[base],
          shifted[base + 1],
        )
        if (elevation === null) continue
        shifted[base + 2] += elevation
        applied = true
        if (elevationMin === null || elevation < elevationMin) elevationMin = elevation
        if (elevationMax === null || elevation > elevationMax) elevationMax = elevation
      }
      if (applied) {
        analysisPositions = shifted
        terrainApplied = true
      }
    }
    const contextOccluderCount = Array.isArray(siteContext?.contextOccluders)
      ? siteContext.contextOccluders.length
      : 0

    let sun
    try {
      sun = sunVectorsForWindow({
        ...stateSunlightInput(stateSnapshot),
        year: stateSnapshot.year,
        month: stateSnapshot.month,
        day: stateSnapshot.day,
        startMinutes: window.startMinutes,
        endMinutes: window.endMinutes,
        stepMinutes: window.stepMinutes,
      })
    } catch (error) {
      throw createSunlightSessionError(
        SUNLIGHT_SESSION_ERRORS.badWindow,
        error instanceof Error ? error.message : String(error),
      )
    }
    if (sun.aboveHorizonCount === 0) {
      throw createSunlightSessionError(
        SUNLIGHT_SESSION_ERRORS.zeroSun,
        '时间窗内没有任何地平线以上的时刻。',
      )
    }

    const cells = samples.count * sun.count
    const recordHits = params.recordHits !== false && cells <= SUNLIGHT_MAX_HIT_SERIES_CELLS
    const startedAt = now()

    const handle = runner.run(
      {
        meshes,
        samples: analysisPositions,
        sunVectors: sun.vectors,
        stepMinutes: window.stepMinutes,
        recordHits,
      },
      {
        onProgress(progress) {
          if (typeof callbacks.onProgress === 'function') callbacks.onProgress(progress)
        },
      },
    )

    const promise = new Promise((resolve, reject) => {
      handle.result.then(
        (value) => {
          active = null
          if (value === null || typeof value !== 'object') {
            reject(
              createSunlightSessionError(
                SUNLIGHT_SESSION_ERRORS.runFailed,
                '日照分析没有返回结果。',
              ),
            )
            return
          }
          if (value.cancelled === true) {
            resolve({ cancelled: true, mode: value.mode ?? handle.mode })
            return
          }
          if (value.error !== undefined && value.error !== null) {
            const message =
              value.error instanceof Error ? value.error.message : String(value.error)
            reject(createSunlightSessionError(SUNLIGHT_SESSION_ERRORS.runFailed, message))
            return
          }
          const elapsedMs = Math.max(0, now() - startedAt)
          const record = {
            state: stateSnapshot,
            window: {
              startMinutes: window.startMinutes,
              endMinutes: window.endMinutes,
              stepMinutes: window.stepMinutes,
              windowMinutes: sun.windowMinutes,
            },
            meshes,
            samples,
            sun,
            mode: value.mode ?? handle.mode,
            fallbackReason: handle.fallbackReason ?? null,
            elapsedMs,
            result: {
              mode: value.mode ?? handle.mode,
              minutes: value.minutes,
              hits: value.hits ?? null,
              positions: samples.positions,
              windowMinutes: sun.windowMinutes,
              startMinutes: window.startMinutes,
              endMinutes: window.endMinutes,
              stepMinutes: window.stepMinutes,
              sunDirectionCount: sun.count,
              aboveHorizonCount: sun.aboveHorizonCount,
              stats: value.stats,
              occluderBodyCount: countOccluderBodies(meshes),
              contextOccluderCount,
              lengthUnit:
                typeof snapshot?.lengthUnit === 'string' ? snapshot.lengthUnit : null,
              recordHits,
              hitSeriesCells: recordHits ? cells : 0,
            },
            /**
             * 场地联动（M2）：报告与摘要按这份“运行时的场地基准”写，不读
             * “点导出那一刻”的上下文（用户中途改场地不会污染旧结果）。
             */
            siteBasis: {
              linked: siteContext !== null,
              locationSource: stateSnapshot.locationSource ?? 'local',
              trueNorthSource: stateSnapshot.trueNorthSource ?? 'local',
              terrain: terrainApplied ? terrain : null,
              // 用**运行时**读到的那份地形，不读"导出那一刻"的实时上下文。
              terrainText:
                terrain === null ? '未设置' : describeTerrainText(terrain),
              terrainApplied,
              elevationRange:
                elevationMin === null || elevationMax === null
                  ? null
                  : { min: elevationMin, max: elevationMax },
              contextOccluderCount,
              occluderBodyCount: countOccluderBodies(meshes),
              lengthUnit:
                typeof snapshot?.lengthUnit === 'string' ? snapshot.lengthUnit : null,
            },
            finishedAt: Date.now(),
          }
          lastRun = record
          if (heatmap !== null && typeof heatmap.setResult === 'function') {
            try {
              heatmap.setResult({
                positions: record.result.positions,
                minutes: record.result.minutes,
                windowMinutes: record.result.windowMinutes,
                meshes,
              })
            } catch (error) {
              console.error('[bio-plugin-sunlight] 推送云图结果失败', error)
            }
          }
          emit()
          resolve(record)
        },
        (error) => {
          active = null
          reject(
            createSunlightSessionError(
              SUNLIGHT_SESSION_ERRORS.runFailed,
              error instanceof Error ? error.message : String(error),
            ),
          )
        },
      )
    })

    active = {
      mode: handle.mode,
      fallbackReason: handle.fallbackReason ?? null,
      cancel() {
        try {
          handle.cancel()
        } catch {
          // 取消失败不该阻塞调用方；runner 的 terminate 已经是幂等的。
        }
      },
    }

    return {
      mode: handle.mode,
      fallbackReason: handle.fallbackReason ?? null,
      promise,
      cancel: () => active?.cancel(),
    }
  }

  return {
    /** 当前是否在跑。 */
    get running() {
      return active !== null
    },
    /** 当前运行用的模式（没有运行时 null）。 */
    get mode() {
      return active === null ? null : active.mode
    },
    /** 最近一次成功的运行记录（面板摘要/报告/AI 工具的唯一数据源）。 */
    getLastRun() {
      return lastRun
    },
    /**
     * 订阅"最近结果变化"（分析完成 / clear / dispose）。
     *
     * 面板与 AI 工具共享同一个会话：AI 触发的分析完成后，已打开的面板要能
     * 立刻显示同一份结果，而不是等用户重新挂载面板。返回幂等退订函数。
     */
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {}
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    /** 取消进行中的分析（没有在跑时是 no-op）。 */
    cancel() {
      if (active !== null) active.cancel()
    },
    /** 丢弃上一次结果（不取消当前任务）。 */
    clear() {
      lastRun = null
      if (heatmap !== null && typeof heatmap.clear === 'function') {
        try {
          heatmap.clear()
        } catch (error) {
          console.error('[bio-plugin-sunlight] 清空云图失败', error)
        }
      }
      emit()
    },
    run,
    dispose() {
      if (disposed) return
      if (active !== null) active.cancel()
      active = null
      lastRun = null
      disposed = true
      listeners.clear()
      if (ownsRunner && typeof runner.dispose === 'function') {
        try {
          runner.dispose()
        } catch {
          // dispose 失败不影响卸载流程。
        }
      }
    },
  }
}
