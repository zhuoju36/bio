/**
 * 标注几何（纯逻辑）。
 *
 * ## 线性 / 对齐：一个真实的 DIMENSION 图元
 *
 * P317 起 draft-rs 的 DXF schema 支持线性/对齐 DIMENSION，因此
 * `buildLinearDimension` 返回**一个** `kind: 'dimension'` 图元（三个定义点 +
 * 子类型 + 文字/实测值），保存进 DXF 的是 DIMENSION 本身。显示几何由
 * `dimensions.js` 现算，不进图元、不进文件。
 *
 * ## 半径 / 直径 / 角度：仍是真实 LINE/ARC/TEXT 组合
 *
 * DIMENSION 的其它子类型（radius / diameter / angular…）P317 的 schema
 * **还没有**支持（读入归 `other`，写出报错）。这两类标注因此保持 P314 的
 * 做法：落成它显示出来的那些线段、箭头、弧与文字——不伪造一个保存会丢的
 * `dimension` 子类型。
 *
 * 所有标注都**不关联**被标注对象（AutoCAD 的 DIMASSOC=0 口径）：改几何不会
 * 自动更新尺寸值，需要删掉重标。这一点比"假装关联"诚实。
 *
 * 文字位置按被测量长度给偏移，避免压住尺寸线；渲染器的文字是屏幕固定
 * 字号（不随缩放变），所以这里只控制**世界坐标位置**，不控制字高。
 */
import { distance, normalizeAngle } from './geometry.js'
import { arrowHead, arrowSize, formatMeasurement, line, textOffset, unit } from './dimensions.js'
import { t } from './i18n.js'

export { formatMeasurement }

/**
 * 标注默认图层：与演示图纸的「标注」层一致；没有这个层时由视口补建。
 *
 * 这是写进文档的数据值，不是界面标签——不能跟着 locale 变成 "Dimension"，
 * 否则英文界面会给新标注换一个图层名，并与已有「标注」层对不上。
 */
export const ANNOTATION_LAYER = '标注'

/**
 * 造一个文字图元并带上文字样式/高度。
 *
 * 标注组合（半径/直径/角度/引线）里的文字也要跟当前文字样式走，否则"改了
 * 文字样式却没生效"——它们不是真实 DIMENSION，样式名只能挂在各自的 TEXT 上。
 */
function textPiece({ point, text, layer, style, textHeight, rotation }) {
  return {
    kind: 'text',
    layer,
    points: point,
    text,
    ...(typeof style === 'string' && style !== '' ? { style } : {}),
    ...(Number.isFinite(textHeight) && textHeight > 0 ? { textHeight } : {}),
    // 与 TEXT 图元既有的排版字段一致（弧度；0 不写，渲染按缺省 0 处理）。
    ...(Number.isFinite(rotation) && rotation !== 0 ? { rotation } : {}),
  }
}

/**
 * 线性 / 对齐标注：返回**一个真实的 DIMENSION 图元**。
 *
 * DXF 里 `first_point` / `second_point` 是两条尺寸界线的原点，
 * `definition_point` 是尺寸线经过的点（决定方向与偏移）。三者都进
 * `points3d`；`dimType` 区分 linear / aligned。
 *
 * @param {object} options
 * @param {[number, number]} options.p1 第一条尺寸界线原点
 * @param {[number, number]} options.p2 第二条尺寸界线原点
 * @param {[number, number]} options.linePoint 尺寸线经过的点（决定方向/位置）
 * @param {boolean} options.aligned true = 对齐（平行于两点连线），false = 线性（水平/垂直）
 * @param {string} options.layer
 * @param {string} [options.text] 文字替代（缺省用测量值）
 * @param {string} [options.style] 标注样式名（缺省 Standard；新建时用当前样式）
 * @returns {object[]} 新图元（0 或 1 个 `dimension`）
 */
export function buildLinearDimension({
  p1,
  p2,
  linePoint,
  aligned = false,
  layer = ANNOTATION_LAYER,
  text,
  style = 'Standard',
}) {
  const [x1, y1] = p1
  const [x2, y2] = p2
  const dx = x2 - x1
  const dy = y2 - y1
  // 退化输入（两点重合 / 构不成方向）不产生图元。
  if (!(Math.hypot(dx, dy) > 1e-9)) return []
  if (aligned) {
    if (unit(dx, dy) === null) return []
  } else if (unit(dx, 0) === null && unit(0, dy) === null) {
    return []
  }
  const measured = aligned
    ? distance(x1, y1, x2, y2)
    : Math.abs(Math.abs(dx) >= Math.abs(dy) ? dx : dy)
  if (!(measured > 1e-9)) return []
  return [
    {
      kind: 'dimension',
      layer,
      dimType: aligned ? 'aligned' : 'linear',
      points3d: [x1, y1, 0, x2, y2, 0, linePoint[0], linePoint[1], 0],
      // 只有用户显式给了文字替代才写 `text`（DXF 组码 1）。留空时由标注样式
      // 的精度（DIMDEC）现算——否则"改精度"永远被这段覆盖文字顶掉。
      ...(text !== undefined ? { text } : {}),
      measurement: measured,
      style,
      attachment: 5,
    },
  ]
}

/**
 * 半径标注：点 `point` 落在圆/弧上时，从圆心到圆周画引线 + 箭头 + `R…` 文字。
 *
 * @param {object} options
 * @param {[number, number]} options.center
 * @param {number} options.radius
 * @param {[number, number]} options.point 圆周上（或附近）的点，决定引线方向
 * @param {string} options.layer
 * @returns {object[]}
 */
export function buildRadiusDimension({
  center,
  radius,
  point,
  layer = ANNOTATION_LAYER,
  text,
  textStyle,
  textHeight,
}) {
  const [cx, cy] = center
  const direction = unit(point[0] - cx, point[1] - cy) ?? [1, 0]
  const onCircle = [cx + direction[0] * radius, cy + direction[1] * radius]
  const size = arrowSize(radius)
  const label = text ?? `R${formatMeasurement(radius)}`
  const textAt = [
    cx + direction[0] * radius * 0.55,
    cy + direction[1] * radius * 0.55,
  ]
  return [
    line(cx, cy, onCircle[0], onCircle[1], layer),
    ...arrowHead(onCircle[0], onCircle[1], direction, size, layer),
    textPiece({ point: textAt, text: label, layer, style: textStyle, textHeight }),
  ]
}

/** 直径标注：过圆心的整条引线，两端箭头 + `Ø…` 文字。 */
export function buildDiameterDimension({
  center,
  radius,
  point,
  layer = ANNOTATION_LAYER,
  text,
  textStyle,
  textHeight,
}) {
  const [cx, cy] = center
  const direction = unit(point[0] - cx, point[1] - cy) ?? [1, 0]
  const a = [cx - direction[0] * radius, cy - direction[1] * radius]
  const b = [cx + direction[0] * radius, cy + direction[1] * radius]
  const size = arrowSize(radius * 2)
  return [
    line(a[0], a[1], b[0], b[1], layer),
    ...arrowHead(a[0], a[1], [-direction[0], -direction[1]], size, layer),
    ...arrowHead(b[0], b[1], direction, size, layer),
    textPiece({
      point: [cx + direction[0] * radius * 0.5, cy + direction[1] * radius * 0.5],
      text: text ?? `Ø${formatMeasurement(radius * 2)}`,
      layer,
      style: textStyle,
      textHeight,
    }),
  ]
}

/**
 * 角度标注：顶点 + 两条边上的点，画弧 + 两条尺寸界线 + 角度文字。
 *
 * 弧半径取"到两条边约束点距离的较小值的一半"，保证弧落在角内。
 */
export function buildAngularDimension({
  vertex,
  legA,
  legB,
  layer = ANNOTATION_LAYER,
  text,
  textStyle,
  textHeight,
}) {
  const [vx, vy] = vertex
  const a = unit(legA[0] - vx, legA[1] - vy)
  const b = unit(legB[0] - vx, legB[1] - vy)
  if (a === null || b === null) return []
  const radiusA = distance(vx, vy, legA[0], legA[1])
  const radiusB = distance(vx, vy, legB[0], legB[1])
  const radius = Math.max(Math.min(radiusA, radiusB) * 0.6, 10)
  const start = Math.atan2(a[1], a[0])
  const end = Math.atan2(b[1], b[0])
  const span = normalizeAngle(end - start)
  const sweep = span <= Math.PI ? span : span - Math.PI * 2
  const arcEnd = start + sweep
  const arcStartPoint = [vx + Math.cos(start) * radius, vy + Math.sin(start) * radius]
  const arcEndPoint = [vx + Math.cos(arcEnd) * radius, vy + Math.sin(arcEnd) * radius]
  const angleDegrees = Math.abs((sweep * 180) / Math.PI)
  const midAngle = start + sweep / 2
  const size = arrowSize(radius)
  // 弧上的箭头沿弧的切线指向另一端（AutoCAD 角度标注的两箭头相对）。
  const sign = Math.sign(sweep) >= 0 ? 1 : -1
  const startTangent = unit(-Math.sin(start) * sign, Math.cos(start) * sign) ?? [0, 1]
  const endTangent = unit(Math.sin(arcEnd) * sign, -Math.cos(arcEnd) * sign) ?? [0, -1]
  return [
    // 尺寸界线从顶点沿两条边伸到弧（用 leg 方向，不用用户点，避免线太长）
    line(vx, vy, arcStartPoint[0], arcStartPoint[1], layer),
    line(vx, vy, arcEndPoint[0], arcEndPoint[1], layer),
    {
      kind: 'arc',
      layer,
      // 弧度方向与 sweep 一致：sweep 为负时交换起止角，保持 ARC 的逆时针约定。
      points:
        sweep >= 0
          ? [vx, vy, radius, start, arcEnd]
          : [vx, vy, radius, arcEnd, start],
    },
    ...arrowHead(arcStartPoint[0], arcStartPoint[1], startTangent, size, layer),
    ...arrowHead(arcEndPoint[0], arcEndPoint[1], endTangent, size, layer),
    textPiece({
      point: [
        vx + Math.cos(midAngle) * (radius + textOffset(radius) * 0.4),
        vy + Math.sin(midAngle) * (radius + textOffset(radius) * 0.4),
      ],
      text: text ?? `${formatMeasurement(angleDegrees)}°`,
      layer,
      style: textStyle,
      textHeight,
    }),
  ]
}

/**
 * 引线标注：折线引线 + 末端横线 + 文字。
 *
 * @param {object} options
 * @param {[number, number][]} options.points 引线点（≥2；第一个是箭头端）
 * @param {string} options.label
 * @param {string} options.layer
 */
export function buildLeader({
  points,
  label,
  layer = ANNOTATION_LAYER,
  textStyle,
  textHeight,
  rotation,
}) {
  if (!Array.isArray(points) || points.length < 2) return []
  const flat = points.flat()
  const last = points[points.length - 1]
  const previous = points[points.length - 2]
  const direction = unit(last[0] - previous[0], last[1] - previous[1]) ?? [1, 0]
  const normal = unit(-direction[1], direction[0]) ?? [0, 1]
  const landing = 180
  const end = [last[0] + direction[0] * landing, last[1] + direction[1] * landing]
  const size = arrowSize(distance(points[0][0], points[0][1], last[0], last[1]))
  // 箭头在引线起点，方向指向"离开引线"（尖朝外）。
  const towardStart = [-direction[0], -direction[1]]
  const midLanding = [(last[0] + end[0]) / 2, (last[1] + end[1]) / 2]
  return [
    { kind: 'polyline', layer, points: flat },
    line(last[0], last[1], end[0], end[1], layer),
    ...arrowHead(points[0][0], points[0][1], towardStart, size, layer),
    textPiece({
      point: [midLanding[0] + normal[0] * 120, midLanding[1] + normal[1] * 120],
      text: typeof label === 'string' && label !== '' ? label : ' ',
      layer,
      style: textStyle,
      textHeight,
      rotation,
    }),
  ]
}

/**
 * 单行文字图元。
 *
 * `style` / `textHeight` 来自当前文字样式：新文字写成"自己的高度 + 样式名"，
 * 与 AutoCAD 的 TEXT（组码 40 + 7）一致；旧图没有这两个字段时渲染方按
 * Standard / 300 处理。
 */
export function buildText({
  point,
  text,
  layer = ANNOTATION_LAYER,
  style,
  textHeight,
  rotation,
}) {
  const value = typeof text === 'string' ? text : ''
  if (value.trim() === '') return []
  return [textPiece({ point: [point[0], point[1]], text: value, layer, style, textHeight, rotation })]
}

/**
 * 标注命令的步骤提示（命令栏逐步输入用；与 tools.js 的点序一一对应）。
 *
 * 放这里而不是 commands.js：步骤文案跟着点序走，两处分开必然漂移。
 */
export const ANNOTATION_STEPS = Object.freeze({
  get text() { return Object.freeze([t("cad.annotate.specify-text-insertion-point"), t("cad.annotate.enter-text-content-and-press-enter-to-confirm")]) },
  get dimLinear() { return Object.freeze([t("cad.annotate.specifies-the-origin-of-the-first-extension-line"), t("cad.annotate.specify-the-origin-of-the-second-extension-line"), t("cad.annotate.specify-dimension-line-location")]) },
  get dimAligned() { return Object.freeze([t("cad.annotate.specifies-the-origin-of-the-first-extension-line"), t("cad.annotate.specify-the-origin-of-the-second-extension-line"), t("cad.annotate.specify-dimension-line-location")]) },
  get dimRadius() { return Object.freeze([t("cad.annotate.click-on-the-circle-or-arc-you-want-to-label")]) },
  get dimDiameter() { return Object.freeze([t("cad.annotate.click-on-the-circle-or-arc-you-want-to-label")]) },
  get dimAngular() { return Object.freeze([t("cad.annotate.specify-angle-vertex"), t("cad.annotate.specify-the-direction-point-of-the-first-edge"), t("cad.annotate.specify-the-direction-point-of-the-second-edge")]) },
  get leader() { return Object.freeze([t("cad.annotate.specify-leader-start-point"), t("cad.annotate.specify-leader-bend-point"), t("cad.annotate.specify-text-position"), t("cad.annotate.enter-text-content-and-press-enter-to-confirm")]) },
})
