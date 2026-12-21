/**
 * "当前有没有可用的求解结果"的唯一判定。
 *
 * 三个调用点必须读同一份判定，否则"有没有结果"会各说各话：
 *  - 工作台 store 的自动锁（求解成功 → 锁）；
 *  - 解锁命令（有结果才弹确认框）；
 *  - 解锁确认框正文（列出即将删除的结果）。
 *
 * ## 结果表
 *
 * ADR-0074 的结果契约：`run.result.cases` 是每工况判别联合（静力、非线性、
 * 模态、屈曲、时程都在这里），`combinations` 独立。二者任一非空即"有结果"；
 * 不再有顶层 `modal` / `buckling` / `timeHistories` 兼容通道。
 *
 * ## 过期结果不算"可用结果"
 *
 * `stale === true` 时快照里 `run` 必为 `undefined`（契约见 struct-snapshot），
 * 这里再守一道：过期的数字不能触发"有结果"的分支。
 */

/**
 * `run` 里是否有**任何**可展示的结果（工况 / 组合 / 模态 / 屈曲 / 时程）。
 *
 * 畸形输入一律返回 false（跨包边界不信任形状）：`null`、非对象、`result`
 * 缺失都按"没有结果"处理——但反过来说，这里**不会**因为读不到就擅自删东西：
 * 调用方把 false 解释为"直接解锁、不删结果"。
 *
 * @param {unknown} run `AnalysisRun` / 快照里的 run
 * @returns {boolean}
 */
export function hasResultEntries(run) {
  if (run === null || typeof run !== 'object') return false
  const result = run.result
  if (result === null || typeof result !== 'object') return false
  if (countEntries(result.cases) > 0) return true
  if (countEntries(result.combinations) > 0) return true
  return false
}

/**
 * 工作台 store 快照 → 是否有可用结果（同时看 `stale`）。
 *
 * @param {{run?: unknown, stale?: unknown}|null|undefined} view
 * @returns {boolean}
 */
export function viewHasResults(view) {
  if (view === null || typeof view !== 'object') return false
  if (view.stale === true) return false
  return hasResultEntries(view.run)
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function countEntries(value) {
  if (value === null || value === undefined) return 0
  if (Array.isArray(value)) return value.length
  if (typeof value !== 'object') return 0
  return Object.keys(value).length
}
