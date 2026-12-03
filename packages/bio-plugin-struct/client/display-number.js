/**
 * 显示层数值格式化的**唯一实现**（视口色标 / HUD / 工作台面板 / 状态栏 / toast）。
 *
 * 两件事：
 *
 *  1. **小数量级归零**（`isNegligible` / `zeroText`）：用户裁决 `2.9e-11` 这类
 *     求解器残差在前端显示成 0 即可。阈值 **1e-9 以 SI（N / N·m / m / rad）计**
 *     ——换算到 kN/mm 后阈值会变（1e-9 N = 1e-12 kN），拿显示值比较会让同一条
 *     规则在不同量纲下不一致。
 *  2. **全局数字位数控制**（`formatDisplayNumber`）：默认最多 6 位有效数字，
 *     `|v| ≥ 1e6` 或 `|v| < 1e-4` 时改用科学计数法，避免长数字撑破表格/色标。
 *
 * ## 为什么实现住在结构插件而不是工作台
 *
 * 视口（`bio-plugin-struct`）与工作台是两个客户端插件（换 profile 可能只装一个，
 * 见 ADR-0012），但工作台已经单向依赖结构插件的 `units.js`（单位换算只允许
 * 一份实现）。数值格式化和单位一样是**跨面板的显示口径**，所以实现放在结构
 * 插件、工作台 `client/display-number.js` 只 re-export；反向依赖会让只装视口的
 * profile 也拖上工作台。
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

/** 默认最大有效位数：6 位足够工程读数，又能把表格列宽限制在可预期范围内。 */
export const DISPLAY_SIGNIFICANT_DIGITS = 6

/** 改用科学计数法的上界（含）：`|v| ≥ 1e6`。 */
export const DISPLAY_SCIENTIFIC_HIGH = 1e6

/** 改用科学计数法的下界（不含）：`0 < |v| < 1e-4`。 */
export const DISPLAY_SCIENTIFIC_LOW = 1e-4

/**
 * 科学计数法去掉尾零，但保留指数的正负号（`1.00000e+6` → `1e+6`）。
 *
 * 与 `units.js` 旧 `trimExponential` 的差别：旧实现把 `e+6` 改写成 `e6`；
 * 这里保留 `+`，因为这是面向用户的统一显示口径（与 `toExponential()` 一致，
 * 也便于用户一眼区分 1e+6 与 1e-6）。
 */
function trimScientificZeros(text) {
  const [mantissa = '', exponent = ''] = text.split('e')
  const trimmed = mantissa.includes('.')
    ? mantissa.replace(/0+$/, '').replace(/\.$/, '')
    : mantissa
  return `${trimmed === '' || trimmed === '-' ? '0' : trimmed}e${exponent}`
}

/**
 * **唯一**的显示层数字格式化函数。
 *
 * 规则（顺序即契约）：
 *
 *  1. `typeof value !== 'number'` / `NaN` / `±Infinity` → `"—"`：数据坏了要显式
 *     说明，不能伪装成 0，也不能把 `Infinity` 撑进表格。
 *  2. `-0` 按 `0` 显示（负零不是有效读数）。
 *  3. `0 < |value| < epsilon` → `"0"`（可选；默认不启用，调用方按 SI 阈值传入）。
 *  4. `0` → `"0"`。
 *  5. `|value| ≥ 1e6` 或 `|value| < 1e-4` → 科学计数法（`1.23457e+7`）。
 *  6. 其余按十进制显示，最多 `significantDigits` 位有效数字，去掉无意义尾零。
 *  7. `unit` 非空时拼成 `"<数值> <单位>"`（单位只做拼接，本函数不做换算）。
 *
 * @param {unknown} value 已经换算到显示单位后的数值（本函数不做单位换算）
 * @param {object} [options]
 * @param {number} [options.significantDigits=6] 最大有效位数（≥ 1 的整数）
 * @param {string} [options.unit=''] 单位符号；非空时拼在数值后面
 * @param {number} [options.epsilon=0] 小于该绝对值时按 0 显示（SI 口径传入）
 * @returns {string}
 */
export function formatDisplayNumber(value, options = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'

  const {
    significantDigits = DISPLAY_SIGNIFICANT_DIGITS,
    unit = '',
    epsilon = 0,
  } = options ?? {}
  const digits =
    Number.isInteger(significantDigits) && significantDigits >= 1 && significantDigits <= 21
      ? significantDigits
      : DISPLAY_SIGNIFICANT_DIGITS
  const threshold = typeof epsilon === 'number' && Number.isFinite(epsilon) && epsilon > 0 ? epsilon : 0
  const suffix = typeof unit === 'string' && unit !== '' ? ` ${unit}` : ''
  const normalised = Object.is(value, -0) ? 0 : value

  // `-0` 与显式 0 走同一条路径；可选 epsilon 只影响"小到看不见"的非零值。
  if (normalised === 0 || Math.abs(normalised) < threshold) return `0${suffix}`

  const abs = Math.abs(normalised)
  const text =
    abs >= DISPLAY_SCIENTIFIC_HIGH || abs < DISPLAY_SCIENTIFIC_LOW
      ? trimScientificZeros(normalised.toExponential(digits - 1))
      : String(Number(normalised.toPrecision(digits)))
  return `${text}${suffix}`
}
