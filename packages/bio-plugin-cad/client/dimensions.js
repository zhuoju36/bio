/**
 * 真实 DIMENSION 图元的显示几何（纯逻辑）。
 *
 * ## 为什么标注现在是"一个 dimension 图元"
 *
 * P314 时 draft-rs 读写没有 DXF DIMENSION，标注只能落成 LINE/ARC/TEXT 的
 * 组合——那是当时唯一诚实的做法。P317 起 schema 支持线性/对齐 DIMENSION，
 * 标注因此恢复成**一个真实图元**：保存进 DXF 的是 DIMENSION 本身，而不是
 * 一堆散线。
 *
 * 显示几何不存进图元（否则又会"把显示当数据"），而是由本模块从
 * `points3d`（第一/第二/尺寸线定义点）+ `dimType` 现算：
 *
 *  - 位置/方向只由这三个点和 `dimType` 决定，与 file 里的 DIMENSION 一致；
 *  - 箭头大小、文字偏移沿用 P314 的比例（长 4% 夹在 [20,120] 等），
 *    所以视觉与旧标注**完全一致**；
 *  - 修改 `points3d` 或 `dimType` 后重新绘制即可，不需要缓存。
 *
 * 渲染（paint.js）、命中（geometry/primitives.js）、框选（selection.js）
 * 共用本模块，避免三处各写一套展开。
 */

import { findDimStyle, findTextStyle } from './styles.js'

/**
 * 标注样式解析上下文：`{ dimStyles, textStyles }`（视口每次绘制传入）。
 *
 * 为 `null` 时按内置 Standard 渲染——命中测试、框选与旧调用方不需要样式表。
 */
export function dimensionStyleContext(entity, styles, options = {}) {
  const dimStyle = findDimStyle(styles?.dimStyles ?? [], entity?.style)
  const textStyle = findTextStyle(styles?.textStyles ?? [], dimStyle.textStyle)
  const dimScale = dimStyle.scale > 0 ? dimStyle.scale : 1
  const viewScale = Number.isFinite(options.scale) && options.scale > 0 ? options.scale : 0
  // 屏幕可读下限：参数是图纸单位，缩得很小时按 8px 文字 / 4px 箭头兜底，
  // 否则 Standard 的 DIMTXT=2.5 在大图上会缩成一个点（AutoCAD 里也一样，
  // 但演示场景需要"建完就看得见"）。参数够大时以参数为准。
  const textHeightWorld = Math.max(
    dimStyle.textHeight * dimScale,
    viewScale > 0 ? 8 / viewScale : 0,
  )
  const arrowWorld = Math.max(
    dimStyle.arrowSize * dimScale,
    viewScale > 0 ? 4 / viewScale : 0,
  )
  return { dimStyle, textStyle, dimScale, textHeightWorld, arrowWorld }
}

/** 箭头长度：按测量长度的 4% 取，夹在 [20, 120]（图纸单位）。 */
export function arrowSize(length) {
  return Math.min(Math.max(length * 0.04, 20), 120)
}

/** 文字离尺寸线的偏移（图纸单位）：随长度略增，避免压线。 */
export function textOffset(length) {
  return Math.min(Math.max(length * 0.06, 60), 240)
}

/**
 * 数值 → 标注文字。
 *
 * `precision` 来自标注样式（DIMDEC，0–6）：固定小数位的 CAD 口径。缺省 2 位，
 * 且**整数不带小数点**（旧行为只有这一种；样式精度是新增能力）。
 */
export function formatMeasurement(value, precision = null) {
  if (!Number.isFinite(value)) return '—'
  // 无样式（AI/旧图元/单测）沿用旧的去尾零；有标注样式时按 DIMDEC 固定小数位。
  if (!Number.isInteger(precision)) {
    if (!Number.isFinite(value)) return '—'
    return String(Math.round(value * 100) / 100)
  }
  const places = Math.min(6, Math.max(0, precision))
  if (places === 0) return String(Math.round(value))
  return value.toFixed(places)
}

/** 单位向量；退化时返回 null（构不成方向）。 */
export function unit(x, y) {
  const length = Math.hypot(x, y)
  if (!(length > 1e-9)) return null
  return [x / length, y / length]
}

/** 两点距离。 */
function distance(x1, y1, x2, y2) {
  return Math.hypot(x2 - x1, y2 - y1)
}

/** 一条线段 piece。 */
export function line(x1, y1, x2, y2, layer) {
  return { kind: 'line', layer, points: [x1, y1, x2, y2] }
}

/**
 * 尺寸线端点箭头：两条线组成 V，尖端在 (x, y)，方向 dir 指向线外。
 *
 * 把"从尖端往回 size"的向量绕尖端转 ±30° 得到两条边。
 */
export function arrowHead(x, y, dir, size, layer) {
  const backX = -dir[0] * size
  const backY = -dir[1] * size
  const spread = Math.PI / 6
  const cos = Math.cos(spread)
  const sin = Math.sin(spread)
  const left = [x + backX * cos - backY * sin, y + backX * sin + backY * cos]
  const right = [x + backX * cos + backY * sin, y - backX * sin + backY * cos]
  return [line(x, y, left[0], left[1], layer), line(x, y, right[0], right[1], layer)]
}

/** DIMENSION 的三个定义点：`[第一点, 第二点, 尺寸线定义点]`。 */
export function dimensionPoints(entity) {
  const p = entity.points3d ?? []
  if (p.length < 9) return null
  return [
    [p[0], p[1]],
    [p[3], p[4]],
    [p[6], p[7]],
  ]
}

/**
 * 标注文字：优先图元自己的 `text`（DXF 组码 1 的文字覆盖），
 * 否则按 `measurement` / 两点几何算，再退回直角符号。
 */
export function dimensionLabel(entity, precision = null) {
  if (typeof entity.text === 'string' && entity.text !== '') return entity.text
  const points = dimensionPoints(entity)
  if (points === null) return '—'
  const [[x1, y1], [x2, y2]] = points
  if (typeof entity.measurement === 'number' && Number.isFinite(entity.measurement)) {
    return formatMeasurement(entity.measurement, precision)
  }
  const measured =
    entity.dimType === 'aligned'
      ? distance(x1, y1, x2, y2)
      : Math.abs(
          // 线性标注沿较长轴量（与 DIMLINEAR 的阅读习惯一致）
          Math.abs(x2 - x1) >= Math.abs(y2 - y1) ? x2 - x1 : y2 - y1,
        )
  return formatMeasurement(measured, precision)
}

/**
 * 把一个 `dimension` 图元展开成显示用的线段/文字。
 *
 * 返回 `[]` 表示几何退化（两点重合 / 没有三个定义点），调用方应跳过绘制，
 * 而不是画一条零长度线。
 */
export function dimensionPieces(entity, styles = null, options = {}) {
  if (entity?.kind !== 'dimension') return []
  const points = dimensionPoints(entity)
  if (points === null) return []
  const { dimStyle, textStyle, dimScale, textHeightWorld, arrowWorld } =
    dimensionStyleContext(entity, styles, options)
  const styled = (piece) => ({
    ...piece,
    ...(typeof dimStyle.color === 'string' ? { color: dimStyle.color } : {}),
  })
  const [[x1, y1], [x2, y2], linePoint] = points
  const dx = x2 - x1
  const dy = y2 - y1
  const aligned = entity.dimType === 'aligned'
  let dir
  if (aligned) {
    dir = unit(dx, dy)
    if (dir === null) return []
  } else {
    // 线性标注：沿两点之间较长的那条轴量（水平的边量 X、竖直的边量 Y），
    // 尺寸线位置只决定偏移方向。
    dir = Math.abs(dx) >= Math.abs(dy) ? unit(dx, 0) : unit(0, dy)
    if (dir === null) return []
  }
  // 尺寸线上的投影点：把两个原点投到"过 linePoint、方向 dir"的直线上。
  const project = (x, y) => {
    const t = (x - linePoint[0]) * dir[0] + (y - linePoint[1]) * dir[1]
    return [linePoint[0] + dir[0] * t, linePoint[1] + dir[1] * t]
  }
  const d1 = project(x1, y1)
  const d2 = project(x2, y2)
  const length = distance(d1[0], d1[1], d2[0], d2[1])
  if (!(length > 1e-9)) return []
  const normal = unit(-dir[1], dir[0])
  if (normal === null) return []
  // 样式参数优先；`arrowSize=0`（样式里显式关掉箭头）才退回旧的比例口径。
  const size = arrowWorld > 0 ? arrowWorld : arrowSize(length)
  // 尺寸界线：起点离原点 `extensionOffset`，终点超出尺寸线 `extensionExtend`。
  const offsetStart = Math.max(0, dimStyle.extensionOffset * dimScale)
  const extendBeyond = Math.max(0, dimStyle.extensionExtend * dimScale)
  // 文字与尺寸线的间隙：DIMGAP + 半个字高（文字按中心定位）。
  const gap = Math.max(0, dimStyle.dimLineGap * dimScale)
  const offset = textHeightWorld > 0 ? gap + textHeightWorld / 2 : textOffset(length)
  const mid = [(d1[0] + d2[0]) / 2, (d1[1] + d2[1]) / 2]
  const layer = entity.layer ?? '0'
  const extension = (from, to) => unit(to[0] - from[0], to[1] - from[1]) ?? normal
  const ext1 = extension([x1, y1], d1)
  const ext2 = extension([x2, y2], d2)

  const pieces = [
    // 尺寸界线：从"偏移后的原点"到尺寸线 + 超出段（AutoCAD 的 DIMEXO / DIMEXE）。
    styled(
      line(
        x1 + ext1[0] * offsetStart,
        y1 + ext1[1] * offsetStart,
        d1[0] + ext1[0] * extendBeyond,
        d1[1] + ext1[1] * extendBeyond,
        layer,
      ),
    ),
    styled(
      line(
        x2 + ext2[0] * offsetStart,
        y2 + ext2[1] * offsetStart,
        d2[0] + ext2[0] * extendBeyond,
        d2[1] + ext2[1] * extendBeyond,
        layer,
      ),
    ),
    // 尺寸线
    styled(line(d1[0], d1[1], d2[0], d2[1], layer)),
  ]
  pieces.push(
    ...arrowHead(d1[0], d1[1], [-dir[0], -dir[1]], size, layer).map(styled),
    ...arrowHead(d2[0], d2[1], dir, size, layer).map(styled),
  )
  pieces.push({
    kind: 'text',
    layer,
    ...(typeof dimStyle.color === 'string' ? { color: dimStyle.color } : {}),
    points: [mid[0] + normal[0] * offset, mid[1] + normal[1] * offset],
    text: dimensionLabel(entity, dimStyle.precision),
    // 渲染用：文字按标注样式的字高与文字样式（字体/宽高比/倾斜）。
    textHeight: textHeightWorld,
    ...(textStyle.widthFactor !== 1 ? { widthFactor: textStyle.widthFactor } : {}),
    ...(textStyle.oblique !== 0 ? { oblique: textStyle.oblique } : {}),
    ...(textStyle.fontFamily !== 'txt' ? { fontFamily: textStyle.fontFamily } : {}),
  })
  return pieces
}

/** 标注的二维包围盒（由展开后的线段/文字得出）。 */
export function dimensionBounds(entity) {
  const pieces = dimensionPieces(entity)
  if (pieces.length === 0) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const piece of pieces) {
    const points = piece.points ?? []
    for (let index = 0; index + 1 < points.length; index += 2) {
      const x = points[index]
      const y = points[index + 1]
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null
}

/** 点到标注最近显示线段的距离（命中测试用）；退化时返回 Infinity。 */
export function dimensionDistance(entity, x, y) {
  const pieces = dimensionPieces(entity)
  let best = Infinity
  for (const piece of pieces) {
    const points = piece.points ?? []
    if (piece.kind === 'text') {
      if (points.length >= 2) best = Math.min(best, distance(x, y, points[0], points[1]))
      continue
    }
    for (let index = 0; index + 3 < points.length; index += 2) {
      best = Math.min(
        best,
        pointToSegment(x, y, points[index], points[index + 1], points[index + 2], points[index + 3]),
      )
    }
  }
  return best
}

/** 点到线段距离（与 geometry/primitives 同一口径；本模块刻意不依赖它）。 */
function pointToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1
  const dy = y2 - y1
  const lengthSquared = dx * dx + dy * dy
  if (!(lengthSquared > 1e-18)) return distance(px, py, x1, y1)
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lengthSquared))
  return distance(px, py, x1 + t * dx, y1 + t * dy)
}
