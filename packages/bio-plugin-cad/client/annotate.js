/**
 * 标注几何（纯逻辑）：把"用户点的几个点"变成**真实图元**。
 *
 * 为什么是 LINE / ARC / TEXT 的组合，而不是一个 `dimension` 图元：
 * draft-rs 的读写契约里没有 DXF DIMENSION（读入落在 `other`，写出会明确
 * 报"类型不支持"）。把标注做不成 DXF DIMENSION 时，两条路只有一条是诚实的：
 *
 *  - 伪造一个 `dimension` kind，保存时静默丢掉或偷偷写 LINE——两条都在骗人；
 *  - **现在这条**：标注就是它显示出来的那些线段、箭头、弧与文字。它们是
 *    真实的 LINE / ARC / TEXT，DXF 原样可读可写，编辑/删除/夹点全都按普通
 *    图元工作。
 *
 * 代价也写清楚：标注**不关联**被标注对象（AutoCAD 的 DIMASSOC=0 口径）——
 * 改几何不会自动更新尺寸值，需要删掉重标。这一点比"假装关联"诚实。
 *
 * 文字位置按被测量长度给偏移，避免压住尺寸线；渲染器的文字是屏幕固定
 * 字号（不随缩放变），所以这里只控制**世界坐标位置**，不控制字高。
 */
import { distance, normalizeAngle } from './geometry.js'

/** 标注默认图层：与演示图纸的「标注」层一致；没有这个层时由视口补建。 */
export const ANNOTATION_LAYER = '标注'

/** 箭头长度：按测量长度的 4% 取，夹在 [20, 120]（图纸单位）。 */
function arrowSize(length) {
  return Math.min(Math.max(length * 0.04, 20), 120)
}

/** 文字离尺寸线的偏移（图纸单位）：随长度略增，避免压线。 */
function textOffset(length) {
  return Math.min(Math.max(length * 0.06, 60), 240)
}

/** 数值 → 标注文字：整数不带小数点，否则最多两位。 */
export function formatMeasurement(value) {
  if (!Number.isFinite(value)) return '—'
  const rounded = Math.round(value * 100) / 100
  return Number.isInteger(rounded) ? String(rounded) : String(rounded)
}

/** 单位向量；退化时返回 null（构不成方向）。 */
function unit(x, y) {
  const length = Math.hypot(x, y)
  if (!(length > 1e-9)) return null
  return [x / length, y / length]
}

/** 一条线段输入。 */
function line(x1, y1, x2, y2, layer) {
  return { kind: 'line', layer, points: [x1, y1, x2, y2] }
}

/**
 * 尺寸线端点箭头：两条线组成 V，尖端在 (x, y)，方向 dir 指向线外。
 *
 * 把"从尖端往回 size"的向量绕尖端转 ±30° 得到两条边；旋转用显式 cos/sin，
 * 不引入新依赖。
 */
function arrowHead(x, y, dir, size, layer) {
  const backX = -dir[0] * size
  const backY = -dir[1] * size
  const spread = Math.PI / 6
  const cos = Math.cos(spread)
  const sin = Math.sin(spread)
  const left = [x + backX * cos - backY * sin, y + backX * sin + backY * cos]
  const right = [x + backX * cos + backY * sin, y - backX * sin + backY * cos]
  return [line(x, y, left[0], left[1], layer), line(x, y, right[0], right[1], layer)]
}

/**
 * 线性 / 对齐标注。
 *
 * @param {object} options
 * @param {[number, number]} options.p1 第一条尺寸界线原点
 * @param {[number, number]} options.p2 第二条尺寸界线原点
 * @param {[number, number]} options.linePoint 尺寸线经过的点（决定方向/位置）
 * @param {boolean} options.aligned true = 对齐（平行于两点连线），false = 线性（水平/垂直）
 * @param {string} options.layer
 * @param {string} [options.text] 文字替代（缺省用测量值）
 * @returns {object[]} 新图元
 */
export function buildLinearDimension({ p1, p2, linePoint, aligned = false, layer = ANNOTATION_LAYER, text }) {
  const [x1, y1] = p1
  const [x2, y2] = p2
  const dx = x2 - x1
  const dy = y2 - y1
  let dir
  if (aligned) {
    dir = unit(dx, dy)
    if (dir === null) return []
  } else {
    // 线性标注：沿两点之间**较长的那条轴**量（水平的边量 X、竖直的边量 Y），
    // 与 AutoCAD DIMLINEAR 的默认阅读习惯一致；尺寸线位置只决定偏移方向。
    dir = Math.abs(dx) >= Math.abs(dy) ? unit(dx, 0) : unit(0, dy)
    if (dir === null) return []
  }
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
  const size = arrowSize(length)
  const offset = textOffset(length)
  const mid = [(d1[0] + d2[0]) / 2, (d1[1] + d2[1]) / 2]
  // 尺寸界线：从原点到尺寸线，再向外延伸 2 倍箭头长度（AutoCAD 习惯）。
  // 延伸方向 = 原点到尺寸线的方向；原点到尺寸线重合时退回尺寸线法向。
  const extension = (from, to) =>
    unit(to[0] - from[0], to[1] - from[1]) ?? normal
  const ext1 = extension([x1, y1], d1)
  const ext2 = extension([x2, y2], d2)
  const entities = [
    line(x1, y1, d1[0] + ext1[0] * size * 2, d1[1] + ext1[1] * size * 2, layer),
    line(x2, y2, d2[0] + ext2[0] * size * 2, d2[1] + ext2[1] * size * 2, layer),
    // 尺寸线
    line(d1[0], d1[1], d2[0], d2[1], layer),
  ]
  entities.push(
    ...arrowHead(d1[0], d1[1], [-dir[0], -dir[1]], size, layer),
    ...arrowHead(d2[0], d2[1], dir, size, layer),
  )
  const measured = aligned ? distance(x1, y1, x2, y2) : Math.abs(
    (x2 - x1) * dir[0] + (y2 - y1) * dir[1],
  )
  const label = text ?? formatMeasurement(measured)
  entities.push({
    kind: 'text',
    layer,
    points: [mid[0] + normal[0] * offset, mid[1] + normal[1] * offset],
    text: label,
  })
  return entities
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
export function buildRadiusDimension({ center, radius, point, layer = ANNOTATION_LAYER, text }) {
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
    { kind: 'text', layer, points: textAt, text: label },
  ]
}

/** 直径标注：过圆心的整条引线，两端箭头 + `Ø…` 文字。 */
export function buildDiameterDimension({ center, radius, point, layer = ANNOTATION_LAYER, text }) {
  const [cx, cy] = center
  const direction = unit(point[0] - cx, point[1] - cy) ?? [1, 0]
  const a = [cx - direction[0] * radius, cy - direction[1] * radius]
  const b = [cx + direction[0] * radius, cy + direction[1] * radius]
  const size = arrowSize(radius * 2)
  return [
    line(a[0], a[1], b[0], b[1], layer),
    ...arrowHead(a[0], a[1], [-direction[0], -direction[1]], size, layer),
    ...arrowHead(b[0], b[1], direction, size, layer),
    {
      kind: 'text',
      layer,
      points: [cx + direction[0] * radius * 0.5, cy + direction[1] * radius * 0.5],
      text: text ?? `Ø${formatMeasurement(radius * 2)}`,
    },
  ]
}

/**
 * 角度标注：顶点 + 两条边上的点，画弧 + 两条尺寸界线 + 角度文字。
 *
 * 弧半径取"到两条边约束点距离的较小值的一半"，保证弧落在角内。
 */
export function buildAngularDimension({ vertex, legA, legB, layer = ANNOTATION_LAYER, text }) {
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
    {
      kind: 'text',
      layer,
      points: [
        vx + Math.cos(midAngle) * (radius + textOffset(radius) * 0.4),
        vy + Math.sin(midAngle) * (radius + textOffset(radius) * 0.4),
      ],
      text: text ?? `${formatMeasurement(angleDegrees)}°`,
    },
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
export function buildLeader({ points, label, layer = ANNOTATION_LAYER }) {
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
    {
      kind: 'text',
      layer,
      points: [midLanding[0] + normal[0] * 120, midLanding[1] + normal[1] * 120],
      text: typeof label === 'string' && label !== '' ? label : ' ',
    },
  ]
}

/** 单行文字图元。 */
export function buildText({ point, text, layer = ANNOTATION_LAYER }) {
  const value = typeof text === 'string' ? text : ''
  if (value.trim() === '') return []
  return [{ kind: 'text', layer, points: [point[0], point[1]], text: value }]
}

/**
 * 标注命令的步骤提示（命令栏逐步输入用；与 tools.js 的点序一一对应）。
 *
 * 放这里而不是 commands.js：步骤文案跟着点序走，两处分开必然漂移。
 */
export const ANNOTATION_STEPS = Object.freeze({
  text: Object.freeze(['指定文字插入点', '输入文字内容，回车确认']),
  dimLinear: Object.freeze(['指定第一条尺寸界线原点', '指定第二条尺寸界线原点', '指定尺寸线位置']),
  dimAligned: Object.freeze(['指定第一条尺寸界线原点', '指定第二条尺寸界线原点', '指定尺寸线位置']),
  dimRadius: Object.freeze(['点击要标注的圆或圆弧']),
  dimDiameter: Object.freeze(['点击要标注的圆或圆弧']),
  dimAngular: Object.freeze(['指定角的顶点', '指定第一条边的方向点', '指定第二条边的方向点']),
  leader: Object.freeze(['指定引线起点', '指定引线转折点', '指定文字位置', '输入文字内容，回车确认']),
})
