/**
 * "当前有没有可用的求解结果"的唯一判定。
 *
 * 三个调用点必须读同一份判定，否则"有没有结果"会各说各话：
 *  - 工作台 store 的自动锁（求解成功 → 锁）；
 *  - 解锁命令（有结果才弹确认框）；
 *  - 解锁确认框正文（列出即将删除的结果）。
 *
 * ## 为什么不能只看 `run.result.cases`
 *
 * 模态 / 屈曲是**整体特征值分析，没有工况**：结果在 `result.modal` /
 * `result.buckling` 里，`cases` 是空对象是正常状态（见 `struct-snapshot.ts`
 * 的 `SerializedAnalysisRun`）。只数 cases 会把"刚算完的模态"当成"没有结果"，
 * 于是解锁时不弹确认就删掉——正是这个任务要消灭的行为。
 *
 * 时程结果按工况名索引在 `result.timeHistories`；组合在 `result.combinations`。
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
  if (countEntries(result.timeHistories) > 0) return true
  // 模态 / 屈曲只要有对象就说明这次求解产出了整体结果；空对象不认。
  if (isNonEmptyObject(result.modal)) return true
  if (isNonEmptyObject(result.buckling)) return true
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

function isNonEmptyObject(value) {
  return isRecord(value) && Object.keys(value).length > 0
}
