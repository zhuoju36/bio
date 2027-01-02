import { t } from './i18n.js'
/**
 * 标注样式 / 文字样式的客户端模型（纯逻辑）。
 *
 * 数据事实来自 `@building-in-one/bio-draft` 的 `DraftDimStyle` /
 * `DraftTextStyle`：open 时随图纸下发，save 时随载荷写回 DXF 的
 * DIMSTYLE / STYLE 表。这里只做三件事：
 *
 *  1. **缺省与降级**：旧图没有样式表 → 内置 `Standard`；坏字段单回退；
 *  2. **管理器用的小工具**：重名判断、复制当前、参数摘要、字体/颜色换算；
 *  3. **渲染参数换算**：DXF 的值（图纸单位/弧度/索引色）→ Canvas 可用的值。
 *
 * 不碰 DOM、不发请求：manager 对话框与视口 API 共用同一份规则。
 */

/** 内置标注样式（与 bio-draft / DXF 的 Standard 同一组值）。 */
export const STANDARD_DIM_STYLE = Object.freeze({
  name: 'Standard',
  textHeight: 2.5,
  arrowSize: 2.5,
  extensionOffset: 0.625,
  extensionExtend: 1.25,
  dimLineGap: 0.625,
  precision: 2,
  scale: 1,
  textStyle: 'Standard',
})

/** 内置文字样式（字体族 `txt`，高度可变）。 */
export const STANDARD_TEXT_STYLE = Object.freeze({
  name: 'Standard',
  fontFamily: 'txt',
  height: 0,
  widthFactor: 1,
  oblique: 0,
})

/** 新建单行文字的缺省高度（图纸单位）：与历史写出值 300 一致。 */
export const DEFAULT_TEXT_HEIGHT = 300

/** 管理器里可选的字体（系统缺字体时按 fallback 渲染，不阻塞打开）。 */
export const FONT_CHOICES = Object.freeze([
  { value: 'txt', label: t("cad.styles.txt-autocad-shx-equal-width-approximation") },
  { value: 'simsun.ttf', label: t("cad.styles.song-dynasty-simsun-ttf") },
  { value: 'simhei.ttf', label: t("cad.styles.black-body-simhei-ttf") },
  { value: 'simfang.ttf', label: t("cad.styles.imitation-song-simfang-ttf") },
  { value: 'simkai.ttf', label: t("cad.styles.regular-script-simkai-ttf") },
  { value: 'Arial.ttf', label: 'Arial' },
  { value: 'Times New Roman.ttf', label: 'Times New Roman' },
  { value: 'Courier New.ttf', label: 'Courier New' },
])

/** 标注样式参数的显示标签（管理器与摘要共用一份顺序）。 */
export const DIM_STYLE_FIELDS = Object.freeze([
  { key: 'textHeight', label: t("cad.styles.text-height"), step: 0.5, min: 0 },
  { key: 'arrowSize', label: t("cad.styles.arrow-size"), step: 0.5, min: 0 },
  { key: 'extensionOffset', label: t("cad.styles.extension-line-offset"), step: 0.5, min: 0 },
  { key: 'extensionExtend', label: t("cad.styles.extension-line-beyond-dimension-line"), step: 0.5, min: 0 },
  { key: 'dimLineGap', label: t("cad.styles.dimension-line-spacing"), step: 0.5, min: 0 },
  { key: 'precision', label: t("cad.styles.precision-decimals"), step: 1, min: 0, max: 6, integer: true },
  { key: 'scale', label: t("cad.styles.overall-scale"), step: 0.1, min: 0.01 },
])

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

function finite(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function positive(value, fallback) {
  const number = finite(value, fallback)
  return number > 0 ? number : fallback
}

function nameOf(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

/** 单个标注样式的降级（坏字段回缺省，不丢样式）。 */
export function normalizeDimStyle(raw) {
  if (raw === null || typeof raw !== 'object') return null
  const name = nameOf(raw.name)
  if (name === null) return null
  const precision = Math.round(finite(raw.precision, STANDARD_DIM_STYLE.precision))
  const color = typeof raw.color === 'string' && HEX_COLOR.test(raw.color)
    ? raw.color.toLowerCase()
    : undefined
  return {
    name,
    textHeight: Math.max(0, finite(raw.textHeight, STANDARD_DIM_STYLE.textHeight)),
    arrowSize: Math.max(0, finite(raw.arrowSize, STANDARD_DIM_STYLE.arrowSize)),
    extensionOffset: Math.max(0, finite(raw.extensionOffset, STANDARD_DIM_STYLE.extensionOffset)),
    extensionExtend: Math.max(0, finite(raw.extensionExtend, STANDARD_DIM_STYLE.extensionExtend)),
    dimLineGap: Math.max(0, finite(raw.dimLineGap, STANDARD_DIM_STYLE.dimLineGap)),
    precision: Math.min(6, Math.max(0, precision)),
    scale: positive(raw.scale, STANDARD_DIM_STYLE.scale),
    textStyle: nameOf(raw.textStyle) ?? STANDARD_DIM_STYLE.textStyle,
    ...(color === undefined ? {} : { color }),
  }
}

/** 单个文字样式的降级。 */
export function normalizeTextStyle(raw) {
  if (raw === null || typeof raw !== 'object') return null
  const name = nameOf(raw.name)
  if (name === null) return null
  const bigFont = nameOf(raw.bigFont)
  return {
    name,
    fontFamily: nameOf(raw.fontFamily) ?? STANDARD_TEXT_STYLE.fontFamily,
    ...(bigFont === null ? {} : { bigFont }),
    height: Math.max(0, finite(raw.height, 0)),
    widthFactor: positive(raw.widthFactor, 1),
    oblique: finite(raw.oblique, 0),
  }
}

/** 去重 + 保证 Standard 在最前（表名不区分大小写）。 */
function normalizeList(value, normalize, standard) {
  const styles = []
  const seen = new Set()
  if (Array.isArray(value)) {
    for (const entry of value) {
      const style = normalize(entry)
      if (style === null) continue
      const key = style.name.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      styles.push(style)
    }
  }
  if (!seen.has('standard')) styles.unshift({ ...standard })
  return styles
}

/** DXF 的 DIMSTYLE 表 → 客户端样式表（保证 Standard 存在且在最前）。 */
export function normalizeDimStyles(value) {
  return normalizeList(value, normalizeDimStyle, STANDARD_DIM_STYLE)
}

/** DXF 的 STYLE 表 → 客户端样式表。 */
export function normalizeTextStyles(value) {
  return normalizeList(value, normalizeTextStyle, STANDARD_TEXT_STYLE)
}

/** 当前样式名：在表里就用表里的原名，否则 Standard。 */
export function resolveStyleName(declared, styles) {
  const name = nameOf(declared)
  if (name !== null) {
    const match = styles.find((style) => style.name.toLowerCase() === name.toLowerCase())
    if (match !== undefined) return match.name
  }
  return styles.find((style) => style.name.toLowerCase() === 'standard')?.name ?? 'Standard'
}

/** 按名字（不区分大小写）取样式；缺失回退 Standard。 */
export function findDimStyle(styles, name) {
  const key = typeof name === 'string' ? name.trim().toLowerCase() : ''
  return (
    (key === '' ? undefined : styles.find((style) => style.name.toLowerCase() === key)) ??
    styles.find((style) => style.name.toLowerCase() === 'standard') ??
    STANDARD_DIM_STYLE
  )
}

/** 按名字取文字样式；缺失回退 Standard。 */
export function findTextStyle(styles, name) {
  const key = typeof name === 'string' ? name.trim().toLowerCase() : ''
  return (
    (key === '' ? undefined : styles.find((style) => style.name.toLowerCase() === key)) ??
    styles.find((style) => style.name.toLowerCase() === 'standard') ??
    STANDARD_TEXT_STYLE
  )
}

/** 名字是否合法（非空、不含 DXF 表名禁用字符、不与别的样式重名）。 */
export function validateStyleName(name, styles, { allowName = null } = {}) {
  const trimmed = typeof name === 'string' ? name.trim() : ''
  if (trimmed === '') return { ok: false, message: t("cad.styles.style-name-cannot-be-empty") }
  if (trimmed.length > 255) return { ok: false, message: t("cad.styles.style-name-too-long-maximum-255-characters") }
  if (/[<>/\\":;?*|,=`]/.test(trimmed)) {
    return { ok: false, message: t("cad.styles.the-style-name-cannot-contain-characters-such-as") }
  }
  const key = trimmed.toLowerCase()
  if (key !== (allowName ?? '').trim().toLowerCase()) {
    if (styles.some((style) => style.name.toLowerCase() === key)) {
      return { ok: false, message: t("cad.styles.style-p0-already-exists", { p0: String(trimmed) }) }
    }
  }
  return { ok: true, name: trimmed }
}

/** 生成一个不重名的副本名（`Standard 副本`、`Standard 副本 2`…）。 */
export function copyStyleName(styles, baseName = 'Standard') {
  const base = t("cad.styles.p0-copy", { p0: String(baseName) })
  if (!styles.some((style) => style.name.toLowerCase() === base.toLowerCase())) return base
  for (let index = 2; index < 1000; index++) {
    const candidate = `${base} ${index}`
    if (!styles.some((style) => style.name.toLowerCase() === candidate.toLowerCase())) {
      return candidate
    }
  }
  return `${base} ${Date.now()}`
}

/** 复制一个标注样式（参数全拷贝，名字换新）。 */
export function copyDimStyle(styles, baseName, name) {
  const base = findDimStyle(styles, baseName ?? 'Standard')
  const target = typeof name === 'string' && name.trim() !== '' ? name.trim() : copyStyleName(styles, base.name)
  return { ...base, name: target }
}

/** 复制一个文字样式。 */
export function copyTextStyle(styles, baseName, name) {
  const base = findTextStyle(styles, baseName ?? 'Standard')
  const target = typeof name === 'string' && name.trim() !== '' ? name.trim() : copyStyleName(styles, base.name)
  return { ...base, name: target }
}

/** 数值参数是否合法（管理器表单用；返回规整后的值或错误）。 */
export function clampStyleParam(style, key, value) {
  const field = key === 'precision' ? { integer: true, min: 0, max: 6 } : null
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return { ok: false, message: t("cad.styles.p0-must-be-a-number", { p0: String(key) }) }
  if (field?.integer === true) {
    const rounded = Math.round(number)
    return { ok: true, value: Math.min(field.max, Math.max(field.min, rounded)) }
  }
  if (key === 'scale') {
    if (!(number > 0)) return { ok: false, message: t("cad.styles.total-proportion-must-be-greater-than-0") }
    return { ok: true, value: number }
  }
  if (!(number >= 0)) return { ok: false, message: t("cad.styles.p0-cannot-be-negative", { p0: String(key) }) }
  return { ok: true, value: number }
}

/** 标注样式的一行摘要（管理器列表用）。 */
export function dimStyleSummary(style) {
  const parts = [
    t("cad.styles.text-height-p0", { p0: String(formatNumber(style.textHeight)) }),
    t("cad.styles.arrow-p0", { p0: String(formatNumber(style.arrowSize)) }),
    t("cad.styles.precision-p0", { p0: String(style.precision) }),
  ]
  if (style.scale !== 1) parts.push(t("cad.dialogs.proportion-p0", { p0: String(formatNumber(style.scale)) }))
  if (typeof style.color === 'string') parts.push(style.color)
  parts.push(t("cad.styles.text-p0", { p0: String(style.textStyle) }))
  return parts.join(' · ')
}

/** 文字样式的一行摘要。 */
export function textStyleSummary(style) {
  const parts = [style.fontFamily]
  if (style.bigFont !== undefined) parts.push(t("cad.styles.big-font-p0", { p0: String(style.bigFont) }))
  parts.push(style.height > 0 ? t("cad.styles.fixed-height-p0", { p0: String(formatNumber(style.height)) }) : t("cad.styles.variable-height"))
  if (style.widthFactor !== 1) parts.push(t("cad.styles.width-factor-p0", { p0: String(formatNumber(style.widthFactor)) }))
  if (style.oblique !== 0) parts.push(t("cad.styles.tilt-p0", { p0: String(formatNumber(degrees(style.oblique))) }))
  return parts.join(' · ')
}

/** 数值显示：最多两位小数（与属性面板同一口径）。 */
export function formatNumber(value) {
  if (!Number.isFinite(value)) return '—'
  const rounded = Math.round(value * 100) / 100
  return Number.isInteger(rounded) ? String(rounded) : String(rounded)
}

/** 弧度 → 度（管理器表单用）。 */
export function degrees(radians) {
  return (radians * 180) / Math.PI
}

/** 度 → 弧度。 */
export function radians(degreesValue) {
  return (degreesValue * Math.PI) / 180
}

/**
 * 字体族 → Canvas `font-family` 串。
 *
 * DXF 存的是**文件名**（`simsun.ttf` / `txt`）。这里按常见文件名映射到系统
 * 字体族；认不出的直接去掉扩展名当族名试一次——仍然缺失就由浏览器的
 * 通用字体族兜底（不阻塞打开，也不伪造"字体已加载"）。
 */
export function fontStackOf(fontFamily) {
  const value = typeof fontFamily === 'string' ? fontFamily.trim() : ''
  const lower = value.toLowerCase()
  const known = [
    [/^simsun(\.ttf)?$/i, 'SimSun'],
    [/^宋体$/, 'SimSun'],
    [/^simhei(\.ttf)?$/i, 'SimHei'],
    [/^黑体$/, 'SimHei'],
    [/^simfang(\.ttf)?$/i, 'FangSong'],
    [/^simkai(\.ttf)?$/i, 'KaiTi'],
    [/^arial(\.ttf)?$/i, 'Arial'],
    [/^times new roman(\.ttf)?$/i, '"Times New Roman"'],
    [/^courier new(\.ttf)?$/i, '"Courier New"'],
  ]
  for (const [pattern, family] of known) {
    if (pattern.test(lower)) return `${family}, system-ui, sans-serif`
  }
  if (lower === '' || lower === 'txt' || lower.endsWith('.shx')) {
    // SHX 字体浏览器无法加载：用等宽近似（AutoCAD 的 txt.shx 本身是等宽线框字）。
    return 'ui-monospace, "Courier New", monospace'
  }
  const family = value.replace(/\.(ttf|otf)$/i, '')
  return `"${family.replace(/"/g, '')}", system-ui, sans-serif`
}

/**
 * `$DIMSTYLE` / STYLE 表名在管理器里的排序：Standard 永远第一，其余按名字。
 */
export function sortStyles(styles) {
  return [...styles].sort((left, right) => {
    const leftStandard = left.name.toLowerCase() === 'standard'
    const rightStandard = right.name.toLowerCase() === 'standard'
    if (leftStandard !== rightStandard) return leftStandard ? -1 : 1
    return left.name.localeCompare(right.name, 'zh-CN')
  })
}

/** 样式是否被图元引用（`style` 缺省按 Standard 计）。 */
export function styleUsageOf(entities, kind, name) {
  if (!Array.isArray(entities)) return 0
  const key = typeof name === 'string' ? name.toLowerCase() : ''
  let count = 0
  for (const entity of entities) {
    if (entity?.kind !== kind) continue
    const style = typeof entity.style === 'string' && entity.style.trim() !== ''
      ? entity.style.toLowerCase()
      : 'standard'
    if (style === key) count += 1
  }
  return count
}

/** 标注样式颜色选择器的缺省色：读主题文字色，避免裸颜色。 */
export function defaultDimColor() {
  try {
    const value = globalThis.getComputedStyle?.(globalThis.document?.documentElement)
      ?.getPropertyValue('--bio-text')
      ?.trim()
    if (value) return value
  } catch {
    // 无 DOM（单测）时退回命名色；input[type=color] 在真实界面由 token 覆盖。
  }
  return 'white'
}
