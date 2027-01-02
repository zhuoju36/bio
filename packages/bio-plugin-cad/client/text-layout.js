/**
 * 文字排版：TEXT 的对齐 / 旋转 / 宽高比 / 倾斜，MTEXT 的多行 / 自动换行 / 附着。
 *
 * 纯逻辑：不碰 DOM、不读 canvas。测量函数由调用方注入——画布传
 * `measureText`，包围盒与命中测试传等宽近似。**同一份排版规则**同时服务
 * 绘制、包围盒、拾取，两套算法不会漂移。
 *
 * 坐标约定：
 *  - **布局坐标**：x 沿文字基线向右，y **向下**（与 Canvas 一致）；
 *    每个字形在自己的字号下画在 `(line.x, line.y)`。
 *  - **世界坐标**：y 向上。布局的 +y 对应世界 −法线；换算集中在
 *    {@link textEntityCorners} / {@link textEntityBounds} 里，别在别处重复。
 *  - 旋转角是世界角（弧度，逆时针为正），画到 Canvas 时取负。
 *
 * 字体：浏览器缺字体时由 `fontStackOf` 的通用族兜底；本模块不伪造 SHX 字形。
 */
import { DEFAULT_TEXT_HEIGHT, findTextStyle } from './styles.js'
import { t } from './i18n.js'

/** TEXT 的水平对齐（DXF 组码 72）。 */
export const TEXT_HALIGN = Object.freeze(['left', 'center', 'right', 'aligned', 'middle', 'fit'])

/** TEXT 的垂直对齐（DXF 组码 73）。 */
export const TEXT_VALIGN = Object.freeze(['baseline', 'bottom', 'middle', 'top'])

/**
 * MTEXT 附着点（DXF 组码 71）：1 左上 … 9 右下。
 *
 * 只用于文档/属性面板显示；真正定位由 `attachment = (row, col)` 直接算。
 */
export const MTEXT_ATTACHMENT_LABELS = Object.freeze([
  t("cad.properties.upper-left"),
  t("cad.properties.upper-middle"),
  t("cad.properties.upper-right"),
  t("cad.properties.middle-left"),
  t("cad.properties.middle-3"),
  t("cad.properties.middle-right"),
  t("cad.properties.lower-left"),
  t("cad.properties.middle-to-lower"),
  t("cad.properties.lower-right"),
])

function finite(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function clampInt(value, min, max, fallback) {
  const number = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : NaN
  return Number.isFinite(number) && number >= min && number <= max ? number : fallback
}

function pointOf(value, x = 0, y = 0) {
  return Array.isArray(value) && value.length >= 2 &&
    Number.isFinite(value[0]) && Number.isFinite(value[1])
    ? [value[0], value[1]]
    : [x, y]
}

/** 图元是否带可用的逐图元字高（没有时几何侧退回插入点，不猜 300）。 */
export function hasKnownTextHeight(entity) {
  return (
    typeof entity?.textHeight === 'number' &&
    Number.isFinite(entity.textHeight) &&
    entity.textHeight > 0
  )
}

/** 文字高度（图纸单位）：图元自己的优先，其次样式的固定高，最后内置缺省。 */
export function resolveTextHeight(entity, style = null) {
  const own = finite(entity?.textHeight, NaN)
  if (Number.isFinite(own) && own > 0) return own
  const fromStyle = finite(style?.height, NaN)
  if (Number.isFinite(fromStyle) && fromStyle > 0) return fromStyle
  return DEFAULT_TEXT_HEIGHT
}

/** 按样式名取文字样式；`styles` 可以是一张表，也可以是 null。 */
export function textStyleOf(entity, styles = null) {
  if (!Array.isArray(styles) || styles.length === 0) return null
  return findTextStyle(styles, entity?.style)
}

/** 图元自己的宽高比 / 倾斜角；缺省回落到样式。 */
export function resolveTextShape(entity, style = null) {
  const widthFactor = finite(entity?.widthFactor, NaN)
  const oblique = finite(entity?.oblique, NaN)
  return {
    widthFactor:
      Number.isFinite(widthFactor) && widthFactor > 0
        ? widthFactor
        : Number.isFinite(style?.widthFactor) && style.widthFactor > 0
          ? style.widthFactor
          : 1,
    oblique: Number.isFinite(oblique)
      ? oblique
      : Number.isFinite(style?.oblique)
        ? style.oblique
        : 0,
  }
}

/**
 * MTEXT 正文 → 行数组。
 *
 * 段落标记 `\P`（draft-rs 读入时通常已转成换行，这里再兼容一次直接来自
 * 文件/旧数据的 `\P`）与 `\n` / `\r\n` 都算换行；空行保留。
 */
export function splitMTextLines(text) {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split(/\n|\\P/)
}

/** 是否 CJK（按字符断行）：与 draft-rs 的字符宽度估算同一段区间。 */
export function isCjkChar(ch) {
  const code = ch.codePointAt(0) ?? 0
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6)
  )
}

/** 把一行切成"可断行单元"：CJK 单字、连续的空白、连续的西文单词。 */
function tokenizeLine(line) {
  const tokens = []
  let word = ''
  const flushWord = () => {
    if (word !== '') {
      tokens.push(word)
      word = ''
    }
  }
  for (const ch of line) {
    if (isCjkChar(ch)) {
      flushWord()
      tokens.push(ch)
    } else if (/\s/.test(ch)) {
      flushWord()
      if (tokens.length > 0 && /^\s+$/.test(tokens[tokens.length - 1])) {
        tokens[tokens.length - 1] += ch
      } else {
        tokens.push(ch)
      }
    } else {
      word += ch
    }
  }
  flushWord()
  return tokens
}

/**
 * 简单贪心换行：中文按字符、英文按词；超长单词按字符硬切。
 *
 * `measure(text)` 返回该段文字在当前字号下的宽度（单位与 `maxWidth` 一致）。
 * 空串返回 `['']`（保留空行）。
 */
export function wrapMTextLine(line, maxWidth, measure, size = 1) {
  if (!(maxWidth > 0)) return [line]
  const widthOf = (text) => {
    const measured = measure(text, size)
    return typeof measured === 'number' ? measured : finite(measured?.width, 0)
  }
  const tokens = tokenizeLine(line)
  if (tokens.length === 0) return ['']
  const lines = []
  let current = []
  let currentWidth = 0
  const flush = () => {
    lines.push(current.join(''))
    current = []
    currentWidth = 0
  }
  const pushToken = (token) => {
    const tokenWidth = widthOf(token)
    if (current.length > 0 && currentWidth + tokenWidth > maxWidth) flush()
    if (tokenWidth > maxWidth) {
      // 单个词比整行还宽：按字符硬切，保证不会无限溢出。
      let chunk = ''
      let chunkWidth = 0
      for (const ch of token) {
        const chWidth = widthOf(ch)
        if (chunk !== '' && chunkWidth + chWidth > maxWidth) {
          lines.push(chunk)
          chunk = ''
          chunkWidth = 0
        }
        chunk += ch
        chunkWidth += chWidth
      }
      if (chunk !== '') {
        current = [chunk]
        currentWidth = chunkWidth
      }
      return
    }
    current.push(token)
    currentWidth += tokenWidth
  }
  for (const token of tokens) pushToken(token)
  if (current.length > 0) flush()
  return lines.length === 0 ? [''] : lines
}

/**
 * 等宽近似测量（包围盒 / 命中测试用；不是真实字体度量）。
 *
 * 宽度与 draft-rs 的 `estimated_width_in_heights` 同口径：CJK ≈ 1 个字高，
 * 其余 ≈ 0.6 个字高。它只用来估"文字大概占多大"，不用于绘制。
 */
export function nominalMeasure(text, size) {
  let width = 0
  for (const ch of String(text ?? '')) width += isCjkChar(ch) ? size : size * 0.6
  return { width, ascent: size * 0.8, descent: size * 0.2 }
}

/** 测量结果统一成 `{ width, ascent, descent }`；调用方可以只返回数字。 */
function metricsOf(measured, size) {
  if (typeof measured === 'number') {
    return {
      width: Number.isFinite(measured) ? measured : 0,
      ascent: size * 0.8,
      descent: size * 0.2,
    }
  }
  return {
    width: finite(measured?.width, 0),
    ascent: finite(measured?.ascent, size * 0.8),
    descent: finite(measured?.descent, size * 0.2),
  }
}

/**
 * 排一个文字图元。
 *
 * @param entity TEXT / MTEXT 图元
 * @param options
 *  - `style`：文字样式（可空）
 *  - `size`：字号（与 measure 同一单位；缺省按图元/样式高度）
 *  - `measure(text, size)`：返回宽度或 `{width,ascent,descent}`
 *  - `pixelsPerUnit`：当 size 是**画布像素**时，世界单位→像素的比例
 *    （`width` 与 aligned/fit 的两点距离用它换算；纯世界单位调用传 1）
 * @returns `{ kind, anchor, rotation, widthFactor, oblique, size, lines,
 *   extent, block, halign, valign, attachment }`
 */
export function layoutTextEntity(entity, options = {}) {
  const style = options.style ?? null
  const size = finite(options.size, NaN)
  const layoutSize = Number.isFinite(size) && size > 0 ? size : resolveTextHeight(entity, style)
  const measure = typeof options.measure === 'function' ? options.measure : nominalMeasure
  const pixelsPerUnit = finite(options.pixelsPerUnit, 1) || 1
  const shape = resolveTextShape(entity, style)
  let { widthFactor, oblique } = shape
  const rotationValue = finite(entity?.rotation, 0)

  if (entity?.kind === 'mtext') {
    return layoutMText(entity, {
      style,
      size: layoutSize,
      measure,
      pixelsPerUnit,
      widthFactor,
      oblique,
      rotation: rotationValue,
    })
  }
  return layoutText(entity, {
    style,
    size: layoutSize,
    measure,
    pixelsPerUnit,
    widthFactor,
    oblique,
    rotation: rotationValue,
  })
}

function layoutText(entity, context) {
  const { size, measure, pixelsPerUnit } = context
  let { widthFactor, oblique, rotation } = context
  const text = String(entity?.text ?? '')
  const halign = clampInt(entity?.halign, 0, 5, 0)
  const valign = clampInt(entity?.valign, 0, 3, 0)
  const insertion = pointOf(entity?.points)
  const alignment =
    Array.isArray(entity?.alignmentPoint) && entity.alignmentPoint.length >= 2 &&
    Number.isFinite(entity.alignmentPoint[0]) && Number.isFinite(entity.alignmentPoint[1])
      ? [entity.alignmentPoint[0], entity.alignmentPoint[1]]
      : insertion
  let anchor = alignment
  let effectiveH = halign
  let effectiveV = valign
  let effectiveSize = size

  if (halign === 3 || halign === 5) {
    // 对齐 / 适应：两个点定义基线，插入点是起点、对齐点是终点。
    anchor = insertion
    const dx = alignment[0] - insertion[0]
    const dy = alignment[1] - insertion[1]
    const distance = Math.hypot(dx, dy)
    if (distance > 1e-9) rotation = Math.atan2(dy, dx)
    const metrics = metricsOf(measure(text, effectiveSize), effectiveSize)
    const target = distance * pixelsPerUnit
    if (metrics.width > 1e-9 && target > 1e-9) {
      if (halign === 3) {
        // 对齐：改字高让文字正好跨过两点（最终宽度由下面的二次测量确定）。
        effectiveSize = Math.max((effectiveSize * target) / metrics.width, 1e-6)
      } else {
        // 适应：字高不变，改宽高比让文字正好跨过两点。
        widthFactor = target / metrics.width
      }
    }
    effectiveH = 0
    effectiveV = 0
  } else if (halign === 4) {
    // DXF 的 72=4 是"正中"：水平居中且垂直居中（覆盖 73）。
    effectiveH = 4
    effectiveV = 2
  }

  const measured = metricsOf(measure(text, effectiveSize), effectiveSize)
  const hOffset =
    effectiveH === 1 || effectiveH === 4
      ? -measured.width / 2
      : effectiveH === 2
        ? -measured.width
        : 0
  const vOffset =
    effectiveV === 0
      ? 0
      : effectiveV === 1
        ? -measured.descent
        : effectiveV === 2
          ? (measured.ascent - measured.descent) / 2
          : measured.ascent

  const extent = {
    left: hOffset * widthFactor,
    right: (hOffset + measured.width) * widthFactor,
    top: vOffset - measured.ascent,
    bottom: vOffset + measured.descent,
  }
  return {
    kind: 'text',
    anchor,
    rotation,
    widthFactor,
    oblique,
    size: effectiveSize,
    lines: [{ text, x: hOffset, y: vOffset, baseline: 'alphabetic' }],
    extent,
    block: { width: measured.width * widthFactor, height: measured.ascent + measured.descent },
    halign: effectiveH,
    valign: effectiveV,
    attachment: null,
  }
}

function layoutMText(entity, context) {
  const { size, measure, pixelsPerUnit } = context
  const { widthFactor, oblique, rotation } = context
  const text = String(entity?.text ?? '')
  const width = finite(entity?.width, 0)
  const maxWidth = width > 0 ? width * pixelsPerUnit : 0
  const lineSpacing = finite(entity?.lineSpacing, 1)
  const spacing = lineSpacing > 0 ? lineSpacing : 1
  const paragraphs = splitMTextLines(text)
  const lines = []
  for (const paragraph of paragraphs) {
    if (maxWidth > 0) lines.push(...wrapMTextLine(paragraph, maxWidth, measure, size))
    else lines.push(paragraph)
  }
  if (lines.length === 0) lines.push('')
  const measured = lines.map((line) => metricsOf(measure(line, size), size))
  const blockWidth = Math.max(0, ...measured.map((line) => line.width))
  const lineHeight = size * spacing
  const blockHeight = lines.length * lineHeight
  const attachment = clampInt(entity?.attachment, 1, 9, 1)
  const row = Math.floor((attachment - 1) / 3)
  const column = (attachment - 1) % 3
  const hOffset = column === 0 ? 0 : column === 1 ? -blockWidth / 2 : -blockWidth
  const topOffset = row === 0 ? 0 : row === 1 ? -blockHeight / 2 : -blockHeight
  const extent = {
    left: hOffset * widthFactor,
    right: (hOffset + blockWidth) * widthFactor,
    top: topOffset,
    bottom: topOffset + blockHeight,
  }
  return {
    kind: 'mtext',
    anchor: pointOf(entity?.points),
    rotation,
    widthFactor,
    oblique,
    size,
    lines: lines.map((line, index) => ({
      text: line,
      x: hOffset,
      y: topOffset + index * lineHeight,
      baseline: 'top',
    })),
    extent,
    block: { width: blockWidth * widthFactor, height: blockHeight },
    halign: column === 0 ? 0 : column === 1 ? 1 : 2,
    valign: row === 0 ? 3 : row === 1 ? 2 : 1,
    attachment,
  }
}

/** 布局局部坐标 → 世界坐标（y 轴翻转 + 旋转）。 */
export function layoutPointToWorld(layout, x, y) {
  const cos = Math.cos(layout.rotation)
  const sin = Math.sin(layout.rotation)
  return [
    layout.anchor[0] + x * cos + y * sin,
    layout.anchor[1] + x * sin - y * cos,
  ]
}

/** 世界坐标 → 布局局部坐标。 */
export function worldPointToLayout(layout, x, y) {
  const cos = Math.cos(layout.rotation)
  const sin = Math.sin(layout.rotation)
  const dx = x - layout.anchor[0]
  const dy = y - layout.anchor[1]
  return [dx * cos + dy * sin, dx * sin - dy * cos]
}

/** 文字块四角（世界坐标），顺序：左上、右上、右下、左下。 */
export function textEntityCorners(entity, styles = null) {
  const layout = textEntityLayout(entity, styles)
  const { extent } = layout
  return [
    layoutPointToWorld(layout, extent.left, extent.top),
    layoutPointToWorld(layout, extent.right, extent.top),
    layoutPointToWorld(layout, extent.right, extent.bottom),
    layoutPointToWorld(layout, extent.left, extent.bottom),
  ]
}

/** 文字图元的真实包围盒（对齐点 / 多行 / 旋转都算进去）；无坐标时为 null。 */
export function textEntityBounds(entity, styles = null) {
  if (!Array.isArray(entity?.points) || entity.points.length < 2) return null
  const corners = textEntityCorners(entity, styles)
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [x, y] of corners) {
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  return { minX, minY, maxX, maxY }
}

/** 点到文字块的距离（块内为 0）；用于命中测试。 */
export function distanceToTextEntity(entity, x, y, styles = null) {
  const layout = textEntityLayout(entity, styles)
  const [localX, localY] = worldPointToLayout(layout, x, y)
  const dx = Math.max(layout.extent.left - localX, 0, localX - layout.extent.right)
  const dy = Math.max(layout.extent.top - localY, 0, localY - layout.extent.bottom)
  return Math.hypot(dx, dy)
}

/**
 * 世界单位下的排版结果（包围盒/命中测试入口）。
 *
 * `size` 用图元的真实字高，`measure` 用等宽近似——**不读 canvas**，
 * 所以 Node 测试与几何模块可以直接调用。
 */
export function textEntityLayout(entity, styles = null) {
  const style = textStyleOf(entity, styles)
  return layoutTextEntity(entity, {
    style,
    size: resolveTextHeight(entity, style),
    measure: nominalMeasure,
    pixelsPerUnit: 1,
  })
}
