/**
 * 温度 / 应变荷载“未参与本次派生”的警告码与读取规则。
 *
 * 两类警告进入同一个设计门禁：
 *  - 用户显式勾选 `ignored: true` → 文档校验产出 `temperature-load-ignored` /
 *    `strain-load-ignored`；
 *  - 目标能力不匹配被派生自动跳过 → 派生 warning 产出
 *    `temperature-load-auto-ignored` / `strain-load-auto-ignored`。
 *
 * 两类都会让结果少算荷载，但用户显式忽略或目标能力本来就不支持时，是否采用
 * 剩余荷载结果属于设计判断；warning 仍在校验问题 / 模型检查中保留，设计页签
 * 不再因这些 warning 禁用。
 * 自动忽略的 warning 只存在派生结果里、不写文档；文档校验里的能力 warning
 * 仍然保留在 `documentIssues` 中，便于用户看到原始原因，但不作为额外门禁
 * （仅用于展示与追踪，不作为设计页签门禁）。
 */

/** 文档校验中代表“用户显式忽略”的温度 / 应变荷载 warning code。 */
export const MANUAL_IGNORED_LOAD_WARNING_CODES = Object.freeze([
  'temperature-load-ignored',
  'strain-load-ignored',
])

/** 派生 warning 中代表“目标能力不匹配、自动跳过”的 warning code。 */
export const AUTO_IGNORED_LOAD_WARNING_CODES = Object.freeze([
  'temperature-load-auto-ignored',
  'strain-load-auto-ignored',
])

/** 所有“这条荷载未参与本次派生”的 warning code。 */
export const IGNORED_LOAD_WARNING_CODES = Object.freeze([
  ...MANUAL_IGNORED_LOAD_WARNING_CODES,
  ...AUTO_IGNORED_LOAD_WARNING_CODES,
])

function listOf(value) {
  return Array.isArray(value) ? value : []
}

function hasAnyIssueCode(list, codes) {
  return listOf(list).some(
    (item) =>
      item !== null &&
      typeof item === 'object' &&
      typeof item.code === 'string' &&
      codes.includes(item.code),
  )
}

/**
 * 快照里是否存在“荷载未参与派生”的警告。
 *
 * 显式忽略来自 `documentIssues`；自动忽略来自派生 `warnings`。两个字段都可能
 * 不存在（旧宿主 / 尚未打开文档），缺字段时不能当成“没有问题”，但这里只回答
 * “有没有证据”，由调用方用 `hasDocument` 等其它字段兜底。
 */
export function hasIgnoredLoadWarnings(state) {
  if (state === null || typeof state !== 'object') return false
  return (
    hasAnyIssueCode(state.documentIssues, IGNORED_LOAD_WARNING_CODES) ||
    hasAnyIssueCode(state.warnings, IGNORED_LOAD_WARNING_CODES)
  )
}

/** 从派生 warning 中筛出自动忽略荷载的条目（保持服务端顺序）。 */
export function autoIgnoredLoadWarnings(state) {
  if (state === null || typeof state !== 'object') return []
  return listOf(state.warnings).filter(
    (warning) =>
      warning !== null &&
      typeof warning === 'object' &&
      typeof warning.code === 'string' &&
      AUTO_IGNORED_LOAD_WARNING_CODES.includes(warning.code),
  )
}

/**
 * 把自动忽略的派生 warning 映射成「校验问题」表可读的 issue 行。
 *
 * `member` 是派生 warning 的定位字段；表的“对象”列和点击跳转使用 `subject`，
 * 所以在这里统一成文档校验问题的形状。不会修改原始 warning。
 */
export function autoIgnoredLoadIssues(state) {
  return autoIgnoredLoadWarnings(state).map((warning) => ({
    code: warning.code,
    severity: 'warning',
    message: warning.message,
    subject: warning.member,
  }))
}

/**
 * “校验问题”表的数据源：文档校验问题 + 自动忽略的派生 warning。
 *
 * `documentIssues` 缺失时返回 `undefined`（保持“读不到”不是“没有问题”的
 * 既有口径）；有文档校验问题但没有自动忽略时返回原数组引用，便于上层缓存。
 */
export function checkIssueList(state) {
  if (state === null || typeof state !== 'object' || !Array.isArray(state.documentIssues)) {
    return undefined
  }
  const auto = autoIgnoredLoadIssues(state)
  return auto.length === 0 ? state.documentIssues : [...state.documentIssues, ...auto]
}
