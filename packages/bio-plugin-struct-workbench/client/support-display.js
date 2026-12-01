/**
 * 支座六自由度的**显示**纯函数（模型树与属性面板共用）。
 *
 * 浏览器插件是服务端原样下发的 ESM，import 不到 `@building-in-one/bio-struct-analysis`，
 * 所以预设 → 掩码在这里有一份只读镜像；`properties-axes.test.js` 与服务端
 * `SUPPORT_PRESET_FIXED` 对拍，漂移先红。
 *
 * 显示口径：
 *  - `fixed` 给出时以它为准；否则按预设解析（与派生同一条映射）；
 *  - `custom` 没有默认掩码，缺 `fixed` 时按 0 显示（校验器会报缺掩码）；
 *  - 自由度名用 UX/UY/UZ/RX/RY/RZ（工程短名，不翻译）。
 */

/** 六个自由度的短名（顺序 = 位序）。 */
export const SUPPORT_DOF_NAMES = Object.freeze(['UX', 'UY', 'UZ', 'RX', 'RY', 'RZ'])

/** 预设 → 默认固定掩码；不含 `custom`（它必须显式给 fixed）。 */
export const SUPPORT_PRESET_MASKS = Object.freeze({
  fixed: 0b111111,
  pinned: 0b111,
  roller: 0b100,
  'one-way': 0b100,
  spring: 0,
})

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 文档支座的**有效**固定掩码：显式 fixed 优先，否则按预设解析。 */
export function supportFixedMaskOf(support) {
  const fixed = finiteNumber(support?.fixed)
  if (fixed !== undefined && Number.isInteger(fixed) && fixed >= 0 && fixed <= 0b111111) {
    return fixed
  }
  const preset = typeof support?.preset === 'string' ? support.preset : undefined
  return preset !== undefined && Object.hasOwn(SUPPORT_PRESET_MASKS, preset)
    ? SUPPORT_PRESET_MASKS[preset]
    : 0
}

/** 掩码 → 被固定的自由度名。 */
export function supportDofNamesOfMask(mask) {
  const value = Number.isInteger(mask) && mask >= 0 && mask <= 0b111111 ? mask : 0
  return SUPPORT_DOF_NAMES.filter((_name, index) => ((value >> index) & 1) === 1)
}

/** 有正弹簧刚度的自由度名（`springs` 缺省 / 全 0 → 空数组）。 */
export function supportSpringDofNamesOf(support) {
  const springs = Array.isArray(support?.springs) ? support.springs : []
  return SUPPORT_DOF_NAMES.filter((_name, index) => (finiteNumber(springs[index]) ?? 0) > 0)
}

/**
 * 支座的一句话自由度摘要：`固定 UX UZ RX · 弹簧 UZ`。
 *
 * @param {{preset?:string, fixed?:number, springs?:readonly number[]}} support
 * @param {(key:string, params?:object) => string} translate 词条函数（测试可传桩）
 */
export function supportDofSummary(support, translate) {
  const fixedNames = supportDofNamesOfMask(supportFixedMaskOf(support))
  const springNames = supportSpringDofNamesOf(support)
  const t = typeof translate === 'function' ? translate : (key) => key
  // 无固定位时用属性面板已有的"无（弹簧支座）"文案；不同入口不必各造一套措辞。
  const fixedText =
    fixedNames.length === 0
      ? t('workbench.properties.support.no-dofs')
      : fixedNames.join(' ')
  const parts = [t('workbench.tree.support-dofs', { dofs: fixedText })]
  if (springNames.length > 0) {
    parts.push(t('workbench.tree.support-spring-dofs', { dofs: springNames.join(' ') }))
  }
  return parts.join(' · ')
}
