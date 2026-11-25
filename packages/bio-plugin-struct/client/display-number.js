/**
 * 显示层「小数量级归零」的判定（视口 HUD / 画布提示 / 平衡校核共用）。
 *
 * 用户裁决：`2.9e-11` 这类求解器残差在前端显示成 0 即可。
 * 阈值 **1e-9 以 SI（N / N·m / m / rad）计**——换算到 kN/mm 后阈值会变
 * （1e-9 N = 1e-12 kN），拿显示值比较会让同一条规则在不同量纲下不一致。
 *
 * ## 为什么不 import 工作台的那个 displayNumber()
 *
 * 完整格式化（有效数字 / NaN 标注 / epsilon 可覆盖）在
 * `bio-plugin-struct-workbench/client/units.js` 的 `displayNumber()`：工作台
 * 是面板/表格的显示层。视口（`bio-plugin-struct`）与工作台是两个独立的客户端
 * 插件（换 profile 可能只装一个，见 ADR-0012），仓库里**没有**客户端插件互相
 * import 生产代码的先例。所以这里只保留视口真正需要的两条：阈值判定与
 * `0.000` 文案；阈值是同一个产品裁决，两个包各用测试钉住，改动必须一起改。
 *
 * 只影响显示：store / 求解结果 / CSV 导出仍用原始数值。
 */

/** 「可视为 0」阈值（SI）。与工作台 units.js 的 DISPLAY_EPSILON 同值。 */
export const DISPLAY_EPSILON = 1e-9

/**
 * 数值是否小到应显示为 0。
 *
 * 非有限值（NaN/Infinity）**不算**"小"：归零会把"数据坏了"伪装成"没有力"。
 *
 * @param {unknown} value
 * @param {number} [epsilon]
 * @returns {boolean}
 */
export function isNegligible(value, epsilon = DISPLAY_EPSILON) {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    Math.abs(value) < (Number.isFinite(epsilon) && epsilon > 0 ? epsilon : DISPLAY_EPSILON)
  )
}

/** 归零后的统一显示文案（与工作台 displayNumber(0) 一致）。 */
export function zeroText() {
  return '0.000'
}

/**
 * `0.00` 这类固定小数位读数的显示封装：小于阈值写 `0.000`，否则按原精度。
 *
 * @param {unknown} value 显示单位下的数值
 * @param {{ digits?: number, epsilon?: number }} [options] epsilon 是**该显示
 *   单位**下的阈值；SI 量（m/N/N·m）的调用方要先用 isNegligible(SI 值) 判定。
 * @returns {string}
 */
export function formatReadout(value, { digits = 3, epsilon = DISPLAY_EPSILON } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  const places = Number.isInteger(digits) && digits >= 0 ? digits : 3
  if (isNegligible(value, epsilon)) return zeroText()
  return value.toFixed(places)
}

/** 坐标读数的固定小数位（mm）。1 位 = 0.1 mm，够表达吸附前的连续值。 */
export const COORDINATE_DECIMALS = 1
/** 坐标读数改用科学计数法的量级阈值（mm）：10 m。 */
export const COORDINATE_SCIENTIFIC_THRESHOLD = 1e4
/** 科学计数法的固定小数位（尾数）。2 位让 `1.00e+4` 与 `-2.35e+5` 长度可控。 */
export const COORDINATE_SCIENTIFIC_DECIMALS = 2

/**
 * 左下角 X/Y/Z 坐标读数的**定宽**格式化（单位 mm）。
 *
 * 视口读数每帧刷新，若显示长度随数值变化，浮层宽度会跟着跳（用户报的
 * "框会抖"）。因此这里把输出限制在几种可预期的长度：
 *
 *  - 非有限值（NaN / Infinity / 非数字）→ `—`：数据坏了要显式说明，
 *    不能伪装成 0；`—` 也占同一固定宽度（样式层 min-width）。
 *  - `|v| < 1e4`（< 10 m）→ **固定 1 位小数**，如 `12.3`、`9999.9`；
 *    四舍五入到 0 的负数（`-0.0`）写成 `0.0`，小于阈值的残差同理。
 *  - `|v| ≥ 1e4` → **科学计数法固定 2 位小数**，如 `1.00e+4`、`-2.35e+5`：
 *    坐标超过 10 m 后位数会继续增长，固定尾数位数才能让长度可控。
 *
 * 定宽的上限：1e4–1e6 量级时，正数科学计数法 7 字符（`1.00e+4`）、
 * 负数 8 字符（`-2.35e+5`），负号与 `e` 比数字窄，8 字符仍落在
 * 9ch 内（实测 11px 字体下 7ch 只有 48.98 px，`-2.35e+5` 要 51.45 px）；
 * 指数到 2 位起会更长（`1.00e+12` 8 字符、`-1.00e+12` 9 字符），
 * 样式层按 9ch 预留，可覆盖 |v| < 1e10 mm；再大的极端量级仍可能略宽——
 * 这是刻意的取舍（不为几乎不会出现的 1e12 mm 坐标牺牲常见读数的紧凑）。
 *
 * @param {unknown} value 毫米值
 * @returns {string}
 */
export function formatCoordinate(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  if (isNegligible(value)) return '0.0'
  if (Math.abs(value) >= COORDINATE_SCIENTIFIC_THRESHOLD) {
    return value.toExponential(COORDINATE_SCIENTIFIC_DECIMALS)
  }
  const rounded = Number(value.toFixed(COORDINATE_DECIMALS))
  // `Number.isFinite` 已排除 NaN；四舍五入可能把负数变成 -0（例如 -0.04）。
  return rounded === 0 ? '0.0' : rounded.toFixed(COORDINATE_DECIMALS)
}
