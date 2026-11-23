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
