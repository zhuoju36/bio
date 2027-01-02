/**
 * 铝合金结构 Ribbon 命令的**可用性状态缓存**（P331）。
 *
 * 「运行验算」只读最近一次成功求解，不求解；「D/C 云图」要有未过期的验算结果
 * 才有东西可画。两者都应当**在点击前**就是禁用态并给出可操作原因，而不是让
 * 用户点了再收到一条错误 toast。
 *
 * 服务端 `GET /api/aluminum/state` 已经给出权威判定：
 *  - `analysisReady`：`analysis.result()` 存在（未过期）——运行验算的前置条件；
 *  - `result` / `resultStale`：有没有未过期的验算结果——D/C 云图的前置条件。
 *
 * 本模块负责缓存这份状态，并在**求解完成 / 文档替换 / 验算完成 / 设计参数
 * 变化**时重拉、通知调用方 `ribbon.refresh()`，让禁用态实时更新。
 *
 * 纯判定函数单独导出，`node --test` 可以直接钉住文案；缓存本身不碰 DOM。
 */

import { t } from './i18n.js'
/** 状态还没读到时两个入口都禁用：不能让用户在未知状态上点击。 */
export function stateLoadingReason() {
  return t('aluminum.ui.loading-design-status')
}

/** 运行验算：没有未过期的结构求解结果。 */
export function runNeedsAnalysisReason() {
  return t('aluminum.ui.complete-the-structural-analysis-first')
}

/** D/C 云图：还没有验算结果。 */
export function cloudNeedsRunReason() {
  return t('aluminum.ui.run-the-design-check-first')
}

/** D/C 云图：有验算结果但已过期（文档/求解/参数变了）。 */
export function cloudStaleReason() {
  return t('aluminum.ui.the-check-result-is-stale-run-the-design-check-again')
}

/**
 * 「运行验算」的禁用原因；`null` = 可以点。
 *
 * @param {{analysisReady?: boolean}|null|undefined} state
 * @returns {string|null}
 */
export function runDisabledReasonOf(state) {
  if (state === null || state === undefined || typeof state !== 'object') {
    return stateLoadingReason()
  }
  return state.analysisReady === true ? null : runNeedsAnalysisReason()
}

/**
 * 「D/C 云图」的禁用原因；`null` = 可以点。
 *
 * @param {{result?: object|null, resultStale?: boolean}|null|undefined} state
 * @returns {string|null}
 */
export function cloudDisabledReasonOf(state) {
  if (state === null || state === undefined || typeof state !== 'object') {
    return stateLoadingReason()
  }
  if (state.result !== null && state.result !== undefined && state.resultStale !== true) {
    return null
  }
  if (state.resultStale === true) return cloudStaleReason()
  return cloudNeedsRunReason()
}

/**
 * 建一份随事件刷新的设计状态缓存。
 *
 * @param {{
 *   load: () => Promise<object>,
 *   targetWindow?: EventTarget|null,
 *   events?: readonly string[],
 *   onChange?: (state: object|null) => void,
 * }} options
 * @returns {{ get: () => object|null, refresh: () => Promise<void>, dispose: () => void }}
 */
export function createDesignStateCache({
  load,
  targetWindow = null,
  events = [],
  onChange = () => {},
} = {}) {
  let state = null
  let disposed = false
  /** 在飞请求去重：同一轮多个事件只拉一次。 */
  let inFlight = null

  const emit = () => {
    if (disposed) return
    try {
      onChange(state)
    } catch (error) {
      console.warn('[bio-plugin-aluminum-design] 设计状态刷新回调失败', error)
    }
  }

  const refresh = () => {
    if (disposed) return Promise.resolve()
    if (inFlight !== null) return inFlight
    inFlight = Promise.resolve()
      .then(() => load())
      .then((next) => {
        if (disposed) return
        state = next !== null && typeof next === 'object' ? next : null
        emit()
      })
      .catch(() => {
        if (disposed) return
        // 读失败 = 状态未知：退回禁用态，而不是拿旧状态放行。
        state = null
        emit()
      })
      .finally(() => {
        inFlight = null
      })
    return inFlight
  }

  const onEvent = () => {
    void refresh()
  }
  const target = targetWindow
  const canListen =
    target !== null &&
    target !== undefined &&
    typeof target.addEventListener === 'function' &&
    typeof target.removeEventListener === 'function'
  if (canListen) {
    for (const name of events) target.addEventListener(name, onEvent)
  }

  return {
    get: () => state,
    refresh,
    dispose() {
      if (disposed) return
      disposed = true
      if (canListen) {
        for (const name of events) target.removeEventListener(name, onEvent)
      }
      state = null
    },
  }
}
