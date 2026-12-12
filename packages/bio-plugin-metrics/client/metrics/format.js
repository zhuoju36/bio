/**
 * 指标显示格式化（ADR-0067 M0 §2/§3）。
 *
 * 只做**展示层**的位数与占位符约定，不参与核算：
 *
 * - 面积 1 位小数 + ` m²`；容积率 2 位；百分比 1 位 + `%`；高度 1 位 + ` m`；
 * - `null` / `undefined` / 非有限数一律 `—`（em dash），**不写 0**：
 *   "未绑定用地红线"与"容积率真的是 0"是两件事，报表必须能区分。
 *
 * 百分比函数的输入是**比值**（`0.6` → `60.0%`），与引擎里 `density`/`share`
 * 的口径一致。
 */

/** 缺失/不可用值的统一占位符（em dash，不是连字符）。 */
export const MISSING_TEXT = '—'

/**
 * 面积：`12345.6 m²`。
 *
 * @param {number | null | undefined} squareMeters
 */
export function formatArea(squareMeters) {
  if (!isUsable(squareMeters)) return MISSING_TEXT
  return `${fixed(squareMeters, 1)} m²`
}

/**
 * 容积率：`2.60`（无单位、无前缀）。
 *
 * @param {number | null | undefined} value
 */
export function formatFar(value) {
  if (!isUsable(value)) return MISSING_TEXT
  return fixed(value, 2)
}

/**
 * 百分比：输入比值 `0.6` → `60.0%`；`null` → `—`。
 *
 * @param {number | null | undefined} ratio
 */
export function formatPercent(ratio) {
  if (!isUsable(ratio)) return MISSING_TEXT
  return `${fixed(ratio * 100, 1)}%`
}

/**
 * 高度：输入**米**，`54` → `54.0 m`。
 *
 * @param {number | null | undefined} meters
 */
export function formatHeight(meters) {
  if (!isUsable(meters)) return MISSING_TEXT
  return `${fixed(meters, 1)} m`
}

/** 可展示的数：有限数（含 0；0 是真实值，不是缺失）。 */
function isUsable(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 定点小数，并把 `-0.0` 归一成 `0.0`。 */
function fixed(value, digits) {
  const text = value.toFixed(digits)
  if (Number(text) === 0 && text.startsWith('-')) return text.slice(1)
  return text
}
