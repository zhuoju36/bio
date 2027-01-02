/**
 * 对象捕捉（M7/P197）：**纯函数层** + 一个很小的捕捉开关/单次状态机。
 *
 * 分工：
 *  - 候选生成（{@link snapCandidates}）：从文档里算出 Rhino 式全类型候选
 *    （端点/交点/点/顶点/节点/象限/中心/中点/垂足/切点/最近点）；传了投影与
 *    指针时只对**屏幕包围盒在捕捉半径内**的对象算候选，避免全文档 O(n²)；
 *  - 最近命中（{@link pickSnapCandidate}）：候选投影到屏幕，先按类型优先级、
 *    再按屏幕距离取一个（Rhino 的 osnap 优先级；端点最不可替代）；
 *  - 网格吸附（{@link snapPointToGrid}）：把光标在构造平面上的落点按 0.1/1 m
 *    网格取整（真正的平面求交在视口里做，这里只做取整）；
 *  - 开关状态（{@link createSnapSettings}）：类型开关、半径 5–30 px、单次捕捉。
 *
 * 类型语义（与 Rhino 的 osnap 对齐，但受文档模型约束）：
 *  - `endpoint` 曲线端点：线/多段线/弧/样条的端点（坐标来自采样，点对象引用
 *    只用来提供可拾取的 objectId）；
 *  - `point` **独立点对象**：没有被任何可见曲线引用的点；被曲线引用的点由曲线
 *    给出更具体的类型（端点/顶点/节点），避免同一位置出现两个标记；
 *  - `vertex` 多段线/网格顶点；`knot` 样条拟合点；`quadrant` 圆/弧/椭圆
 *    0/90/180/270° 象限点；`center` 圆心/椭圆中心/弧心/网格包围盒中心；
 *  - `midpoint` 线段/多段线段/闭合回边中点；
 *  - `intersection` 附近可见曲线的交点：线/多段线用精确线段，圆/弧/椭圆/样条
 *    用采样折线（见 {@link segmentIntersections} 的屏幕口径说明）；
 *  - `perpendicular` 从参考点（命令起点/上一次拾取）到曲线的垂足：线/多段线按
 *    线段投影，圆/弧沿圆心连线径向；
 *  - `tangent` 从参考点到圆/弧/椭圆的切点（0/1/2 个，椭圆在单位圆空间求再仿射
 *    映射回椭圆，切线性是仿射不变量）；
 *  - `nearest` 曲线上离指针最近点（按屏幕距离取最近折线段，再把参数映射回
 *    世界坐标——与 Rhino 的 perp/nearest 一样以屏幕为准）。
 *
 * 估算与近似（刻意保留，验收记录为偏差）：`intersection`/`nearest` 用屏幕折线
 * 求交/投影，世界坐标由两条折线各自的参数插值后取平均，圆/弧/椭圆会被 64 段
 * 采样折线近似（最大弦高误差约 r·(1−cos(π/64)) ≈ 0.0012·r）。
 */

import {
  decodeMeshGeometry,
  findObject,
  isArchDocument,
  isObjectLocked,
  isObjectVisible,
  meshBoundsOf,
  planeBasis,
  projectPointToScreen,
  sampleCurveObject,
} from './geo-model.js'
import { curvePrimitive as curvePrimitiveOf } from './geo-curve-primitive.js'
import { t } from './i18n.js'

/** 捕捉类型 → 中文名（标记文字、验收脚本共用）。 */
export const SNAP_TYPE_LABELS = Object.freeze({
  get endpoint() { return t('cad3d.model.endpoint') },
  get intersection() { return t('cad3d.model.intersection') },
  get point() { return t('cad3d.command.geo.point.title') },
  get vertex() { return t('cad3d.panel.vertex') },
  get knot() { return t('cad3d.panel.knots') },
  get quadrant() { return t('cad3d.model.quadrant') },
  get center() { return t('cad3d.panel.center-2') },
  get midpoint() { return t('cad3d.model.midpoint') },
  get perpendicular() { return t('cad3d.model.perpendicular') },
  get tangent() { return t('cad3d.model.tangent') },
  get nearest() { return t('cad3d.model.nearest') },
  get grid() { return t('cad3d.ribbon.tab.mesh') },
})

/** 几何捕捉类型（不含网格；顺序即设置对话框的展示顺序）。 */
export const SNAP_TYPES = Object.freeze([
  'endpoint',
  'intersection',
  'point',
  'vertex',
  'knot',
  'quadrant',
  'center',
  'midpoint',
  'perpendicular',
  'tangent',
  'nearest',
])

/** 设置对话框/状态需要的完整类型表（含网格吸附）。 */
export const SNAP_TYPES_WITH_GRID = Object.freeze([...SNAP_TYPES, 'grid'])

/**
 * 类型优先级：数字小的先赢。顺序按需求固定，改动必须同步测试：
 * 端点 > 交点 > 点 > 顶点 > 节点 > 象限 > 中心 > 中点 > 垂足 > 切点 >
 * 最近点 > 网格。
 */
export const SNAP_TYPE_PRIORITY = Object.freeze({
  endpoint: 0,
  intersection: 1,
  point: 2,
  vertex: 3,
  knot: 4,
  quadrant: 5,
  center: 6,
  midpoint: 7,
  perpendicular: 8,
  tangent: 9,
  nearest: 10,
  grid: 11,
})

/** 兼容旧名（外部脚本可能按 TYPE_PRIORITY 读取）。 */
export const TYPE_PRIORITY = SNAP_TYPE_PRIORITY

/** 网格吸附可选的间距（米）；建筑几何 0.1 m 与 1 m 两档够用。 */
export const SNAP_GRID_SIZES = Object.freeze([0.1, 1])

/** 捕捉半径（屏幕像素）：Rhino 默认约 10 px，允许 5–30。 */
export const SNAP_RADIUS_MIN = 5
export const SNAP_RADIUS_MAX = 30
export const SNAP_RADIUS_DEFAULT = 10

/** 旧常量（默认半径）；保留给既有调用方。 */
export const SNAP_THRESHOLD_PX = SNAP_RADIUS_DEFAULT

/** 命中比较的“同距带”：距离差 ≤ 0.5 px 视为同距，交给类型优先级裁决。 */
const PICK_DISTANCE_BAND_PX = 0.5

/** 交点成对计算的段数上限：附近对象已经按半径收窄，这里再做一层兜底。 */
const MAX_INTERSECTION_SEGMENT_PAIRS = 6000

/** 网格顶点参与捕捉的上限：超大网格只取前 N 个去重顶点，避免候选爆炸。 */
const MAX_MESH_VERTICES = 2048

/**
 * 曲线捕捉条目统一用 `curve`：初等种类在 `entry.primitive` 里，没有提示的
 * 自由 NURBS/trimmed/offset 只按采样折线参与。
 */
const CURVE_SNAP_KINDS = Object.freeze(['curve'])

/** 线段是精确几何的初等提示（交点世界坐标可用 3D 最近点求，不靠屏幕近似）。 */
const SEGMENT_PRIMITIVE_KINDS = Object.freeze(['line', 'polyline'])

const TWO_PI = Math.PI * 2
const EPSILON = 1e-9

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isVec3(value) {
  return (
    Array.isArray(value) &&
    value.length >= 3 &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    Number.isFinite(value[2])
  )
}

function isFiniteArray(value) {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
  )
}

function roundCoordinate(value) {
  const rounded = Number(value.toFixed(9))
  return rounded === 0 ? 0 : rounded
}

function roundPoint(point) {
  return [roundCoordinate(point[0]), roundCoordinate(point[1]), roundCoordinate(point[2])]
}

function coordinateKey(point) {
  return point.map(roundCoordinate).join(',')
}

function subtract(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function scale(vector, factor) {
  return [vector[0] * factor, vector[1] * factor, vector[2] * factor]
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function lengthOf(vector) {
  return Math.hypot(vector[0], vector[1], vector[2])
}

function normalize(vector) {
  const vectorLength = lengthOf(vector)
  if (!(vectorLength > 0)) return undefined
  return [vector[0] / vectorLength, vector[1] / vectorLength, vector[2] / vectorLength]
}

function distance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

function averagePoint(a, b) {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
}

function samePoint(a, b) {
  return (
    isVec3(a) &&
    isVec3(b) &&
    Math.abs(a[0] - b[0]) <= EPSILON &&
    Math.abs(a[1] - b[1]) <= EPSILON &&
    Math.abs(a[2] - b[2]) <= EPSILON
  )
}

function normalizeAngle(angle) {
  const wrapped = angle % TWO_PI
  return wrapped < 0 ? wrapped + TWO_PI : wrapped
}

/** 逆时针扫角 (0, 2π]：与 `bio-geo` 的 `positiveSweep` 同口径。 */
function positiveSweep(startAngle, endAngle) {
  const sweep = (endAngle - startAngle) % TWO_PI
  return sweep <= 0 ? sweep + TWO_PI : sweep
}

/** 椭圆参数角 → 世界点（与 geo-model 的采样实现逐行一致）。 */
function pointOnEllipse(center, basis, majorRadius, minorRadius, rotation, angle) {
  const cosRotation = Math.cos(rotation)
  const sinRotation = Math.sin(rotation)
  const majorAxis = add(scale(basis.u, cosRotation), scale(basis.v, sinRotation))
  const minorAxis = cross(cross(basis.u, basis.v), majorAxis)
  return add(
    center,
    add(
      scale(majorAxis, majorRadius * Math.cos(angle)),
      scale(minorAxis, minorRadius * Math.sin(angle)),
    ),
  )
}

/* ── 纯几何函数 ─────────────────────────────────────────── */

/**
 * 折线上离 `point` 最近的点的参数位置（维度无关：屏幕 2D 与世界 3D 都能用）。
 *
 * @param {number[]} point 目标点（与 segments 中的点同维度）
 * @param {Array<[number[], number[]]>} segments 线段列表
 * @returns {{point:number[], distance:number, segmentIndex:number, t:number}|null}
 */
export function nearestPointOnSegments(point, segments) {
  if (!isFiniteArray(point) || !Array.isArray(segments) || segments.length === 0) return null
  let best = null
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]
    if (!Array.isArray(segment) || segment.length < 2) continue
    const [start, end] = segment
    if (!isFiniteArray(start) || !isFiniteArray(end)) continue
    if (start.length !== point.length || end.length !== point.length) continue
    let denominator = 0
    for (let axis = 0; axis < point.length; axis += 1) {
      const delta = end[axis] - start[axis]
      denominator += delta * delta
    }
    let t = 0
    if (denominator > 0) {
      let numerator = 0
      for (let axis = 0; axis < point.length; axis += 1) {
        numerator += (point[axis] - start[axis]) * (end[axis] - start[axis])
      }
      t = numerator / denominator
      if (t < 0) t = 0
      else if (t > 1) t = 1
    }
    const nearest = []
    let squared = 0
    for (let axis = 0; axis < point.length; axis += 1) {
      const value = start[axis] + (end[axis] - start[axis]) * t
      nearest.push(value)
      const delta = point[axis] - value
      squared += delta * delta
    }
    const distance = Math.sqrt(squared)
    if (best === null || distance < best.distance - EPSILON) {
      best = { point: nearest, distance, segmentIndex: index, t }
    }
  }
  return best
}

/**
 * 参考点到线段的垂足（3D）。`t` **不夹紧**，调用方用它判断垂足是否落在线段上。
 *
 * @param {readonly number[]} reference
 * @param {readonly number[]} start
 * @param {readonly number[]} end
 * @returns {{point:number[], t:number, distance:number}|null}
 */
export function perpendicularFoot(reference, start, end) {
  if (!isVec3(reference) || !isVec3(start) || !isVec3(end)) return null
  const direction = subtract(end, start)
  const denominator = dot(direction, direction)
  if (!(denominator > 0)) return null
  const t = dot(subtract(reference, start), direction) / denominator
  const point = add(start, scale(direction, t))
  return { point, t, distance: distance(reference, point) }
}

function toPoint2(value) {
  if (Array.isArray(value) && value.length >= 2) {
    const [x, y] = value
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
  }
  if (isRecord(value) && Number.isFinite(value.x) && Number.isFinite(value.y)) {
    return { x: value.x, y: value.y }
  }
  return null
}

/** 两条 3D 线段最近点（用于“线/多段线精确线段”求交；异面时 distance > 0）。 */
function closestPointsOnSegments3D(firstStart, firstEnd, secondStart, secondEnd) {
  const firstDirection = subtract(firstEnd, firstStart)
  const secondDirection = subtract(secondEnd, secondStart)
  const offset = subtract(firstStart, secondStart)
  const firstLengthSq = dot(firstDirection, firstDirection)
  const secondLengthSq = dot(secondDirection, secondDirection)
  if (!(firstLengthSq > 0) || !(secondLengthSq > 0)) return null
  const crossTerm = dot(firstDirection, secondDirection)
  const firstOffset = dot(firstDirection, offset)
  const secondOffset = dot(secondDirection, offset)
  const denominator = firstLengthSq * secondLengthSq - crossTerm * crossTerm
  let firstParameter
  let secondParameter
  if (Math.abs(denominator) < 1e-12) {
    // 平行：固定第一段起点，取第二段上最近点。
    firstParameter = 0
    secondParameter = Math.min(1, Math.max(0, secondOffset / secondLengthSq))
  } else {
    firstParameter = Math.min(
      1,
      Math.max(0, (crossTerm * secondOffset - firstOffset * secondLengthSq) / denominator),
    )
    secondParameter = (crossTerm * firstParameter + secondOffset) / secondLengthSq
    if (secondParameter < 0) {
      secondParameter = 0
      firstParameter = Math.min(1, Math.max(0, -firstOffset / firstLengthSq))
    } else if (secondParameter > 1) {
      secondParameter = 1
      firstParameter = Math.min(
        1,
        Math.max(0, (crossTerm - firstOffset) / firstLengthSq),
      )
    }
  }
  const first = add(firstStart, scale(firstDirection, firstParameter))
  const second = add(secondStart, scale(secondDirection, secondParameter))
  return { first, second, distance: distance(first, second) }
}

/**
 * 两条 2D 线段的交点（屏幕口径；用于“附近可见曲线的交点”）。
 *
 * 只处理一般位置：平行/共线/退化的线段返回空数组。返回 `point` 是 2D 数组，
 * `t`/`u` 分别是交点在两条线段上的参数；调用方用参数把交点映射回两条曲线的
 * 世界坐标再取平均（圆/弧/椭圆/样条是采样折线近似，见文件头说明）。
 *
 * @param {number[]|{x:number,y:number}} a1
 * @param {number[]|{x:number,y:number}} a2
 * @param {number[]|{x:number,y:number}} b1
 * @param {number[]|{x:number,y:number}} b2
 * @returns {Array<{point:[number,number], t:number, u:number}>}
 */
export function segmentIntersections(a1, a2, b1, b2) {
  const firstStart = toPoint2(a1)
  const firstEnd = toPoint2(a2)
  const secondStart = toPoint2(b1)
  const secondEnd = toPoint2(b2)
  if (firstStart === null || firstEnd === null || secondStart === null || secondEnd === null) {
    return []
  }
  const firstDirection = {
    x: firstEnd.x - firstStart.x,
    y: firstEnd.y - firstStart.y,
  }
  const secondDirection = {
    x: secondEnd.x - secondStart.x,
    y: secondEnd.y - secondStart.y,
  }
  const denominator =
    firstDirection.x * secondDirection.y - firstDirection.y * secondDirection.x
  if (!Number.isFinite(denominator) || Math.abs(denominator) < 1e-12) return []
  const offset = { x: secondStart.x - firstStart.x, y: secondStart.y - firstStart.y }
  const t = (offset.x * secondDirection.y - offset.y * secondDirection.x) / denominator
  const u = (offset.x * firstDirection.y - offset.y * firstDirection.x) / denominator
  if (t < -EPSILON || t > 1 + EPSILON || u < -EPSILON || u > 1 + EPSILON) return []
  return [
    {
      point: [firstStart.x + t * firstDirection.x, firstStart.y + t * firstDirection.y],
      t,
      u,
    },
  ]
}

/**
 * 从参考点到圆/弧/椭圆的切点（0/1/2 个）。
 *
 * 椭圆先按半轴缩放到单位圆（仿射变换保持切线性），在单位圆里求切点，再映射回
 * 椭圆；圆是 `majorRadius === minorRadius` 的特例。切点在曲线所在平面内。
 *
 * @param {readonly number[]} reference 参考点（世界坐标）
 * @param {readonly number[]} center 圆心/椭圆中心
 * @param {readonly number[]} normal 法向
 * @param {number} majorRadius 长半轴（圆=半径）
 * @param {number} [minorRadius] 短半轴（圆省略）
 * @param {number} [rotation] 椭圆绕法向的旋转角（弧度）
 * @returns {number[][]}
 */
export function tangentPointsFromPoint(
  reference,
  center,
  normal,
  majorRadius,
  minorRadius = majorRadius,
  rotation = 0,
) {
  if (!isVec3(reference) || !isVec3(center) || !isVec3(normal)) return []
  if (!(majorRadius > 0) || !(minorRadius > 0) || !Number.isFinite(rotation)) return []
  const unitNormal = normalize(normal)
  if (unitNormal === undefined) return []
  const basis = planeBasis(unitNormal)
  const cosRotation = Math.cos(rotation)
  const sinRotation = Math.sin(rotation)
  const majorAxis = normalize(add(scale(basis.u, cosRotation), scale(basis.v, sinRotation)))
  if (majorAxis === undefined) return []
  const minorAxis = cross(unitNormal, majorAxis)
  const delta = subtract(reference, center)
  // 单位圆空间坐标：把椭圆仿射成单位圆后，参考点落在哪里。
  const x = dot(delta, majorAxis) / majorRadius
  const y = dot(delta, minorAxis) / minorRadius
  const squared = x * x + y * y
  if (!(squared > 0)) return []
  const toWorld = (unitX, unitY) =>
    add(
      center,
      add(scale(majorAxis, majorRadius * unitX), scale(minorAxis, minorRadius * unitY)),
    )
  // 参考点正好在曲线上：切点就是它自己。
  if (Math.abs(squared - 1) <= EPSILON) return [toWorld(x, y)]
  if (squared < 1) return []
  const root = Math.sqrt(Math.max(0, squared - 1))
  const baseX = x / squared
  const baseY = y / squared
  const offsetX = (-y * root) / squared
  const offsetY = (x * root) / squared
  return [
    toWorld(baseX + offsetX, baseY + offsetY),
    toWorld(baseX - offsetX, baseY - offsetY),
  ]
}

/**
 * 圆/弧/椭圆的 0/90/180/270° 象限点（椭圆按参数角，即长/短轴端点）。
 *
 * @param {readonly number[]} center
 * @param {readonly number[]} normal
 * @param {number} majorRadius
 * @param {number} [minorRadius]
 * @param {number} [rotation]
 * @returns {number[][]}
 */
export function quadrantPoints(
  center,
  normal,
  majorRadius,
  minorRadius = majorRadius,
  rotation = 0,
) {
  if (!isVec3(center) || !isVec3(normal)) return []
  if (!(majorRadius > 0) || !(minorRadius > 0) || !Number.isFinite(rotation)) return []
  const unitNormal = normalize(normal)
  if (unitNormal === undefined) return []
  const basis = planeBasis(unitNormal)
  return [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2].map((angle) =>
    pointOnEllipse(center, basis, majorRadius, minorRadius, rotation, angle),
  )
}

/**
 * 类型开关过滤：`types[type] === false` 的候选被丢弃；未知类型保持可用。
 *
 * @param {Array<{type:string}>} candidates
 * @param {Record<string, boolean>|null|undefined} types
 * @returns {Array<{type:string}>}
 */
export function filterSnapTypes(candidates, types) {
  if (!Array.isArray(candidates)) return []
  if (!isRecord(types)) return candidates.slice()
  return candidates.filter((candidate) => {
    if (!isRecord(candidate)) return false
    return types[candidate.type] !== false
  })
}

/**
 * 捕捉半径归一化：5–30 px，非法值回到默认 10 px。
 *
 * @param {number|{radiusPx?:number}|null|undefined} value
 * @returns {number}
 */
export function snapRadius(value) {
  const source = isRecord(value) ? value.radiusPx : value
  if (source === undefined || source === null || source === '') return SNAP_RADIUS_DEFAULT
  const numeric = Number(source)
  if (!Number.isFinite(numeric)) return SNAP_RADIUS_DEFAULT
  return Math.min(SNAP_RADIUS_MAX, Math.max(SNAP_RADIUS_MIN, Math.round(numeric)))
}

/* ── 状态机 ─────────────────────────────────────────────── */

function createDefaultSnapTypes() {
  const types = {}
  for (const type of SNAP_TYPES_WITH_GRID) {
    // 默认不做“格点捕捉”：用户要的是对象上的端点/中点/交点等；网格吸附
    // 容易把自由取点吸到整数格，必须显式开启。
    types[type] = type !== 'grid'
  }
  return types
}

function applyTypeOverrides(types, overrides) {
  if (!isRecord(overrides)) return
  for (const type of SNAP_TYPES_WITH_GRID) {
    if (!(type in overrides)) continue
    types[type] = overrides[type] !== false
  }
}

/**
 * 捕捉开关状态（状态栏/命令/视口共用）。
 *
 * 为什么不做成会话：捕捉是纯客户端偏好，没有服务端契约；一个订阅者集合就够，
 * 不需要进 `/api/geo/*` 的快照。
 *
 * @param {object} [initial]
 * @param {boolean} [initial.enabled] 全局开关（默认开）
 * @param {number} [initial.gridSize] 网格间距（0.1/1 m）
 * @param {number} [initial.radiusPx] 捕捉半径（5–30 px）
 * @param {Record<string, boolean>} [initial.types] 逐类型开关
 * @param {boolean} [initial.oneShot] 单次捕捉
 */
export function createSnapSettings(initial = {}) {
  let enabled = initial.enabled !== false
  const initialGrid = SNAP_GRID_SIZES.includes(initial.gridSize) ? initial.gridSize : 1
  let gridSize = initialGrid
  let radiusPx = snapRadius(initial.radiusPx)
  let oneShot = initial.oneShot === true && enabled
  const types = createDefaultSnapTypes()
  applyTypeOverrides(types, initial.types)
  const listeners = new Set()

  const snapshot = () => {
    const activeLabels = SNAP_TYPES.filter((type) => types[type] !== false).map(
      (type) => SNAP_TYPE_LABELS[type] ?? type,
    )
    const gridEnabled = types.grid !== false
    return {
      enabled,
      gridSize,
      radiusPx,
      oneShot,
      types: { ...types },
      /** 状态栏字样：开/关/单次 + 当前半径。 */
      text: enabled
        ? oneShot
          ? t('cad3d.model.snap-on-one-shot-radius-p0-px', { p0: radiusPx })
          : t('cad3d.model.snap-on-radius-p0-px', { p0: radiusPx })
        : t('cad3d.model.snap-off'),
      /** 命令提示里的完整说明：类型 + 网格间距 + 半径。 */
      detail: enabled
        ? t('cad3d.model.snap-on-p0-p1-radius-p2-px-p3', { p0: activeLabels.join('/'), p1: gridEnabled ? t('cad3d.model.grid-p0-m', { p0: gridSize }) : '', p2: radiusPx, p3: oneShot ? t('cad3d.model.one-shot') : '' })
        : t('cad3d.model.snap-off'),
    }
  }

  function emit() {
    const value = snapshot()
    for (const listener of listeners) {
      try {
        listener(value)
      } catch (error) {
        console.warn('[bio-plugin-cad3d] 捕捉状态订阅者失败', error)
      }
    }
  }

  return {
    get: snapshot,
    /** 切换全局开关；关闭时同时退出单次捕捉。 */
    toggle() {
      enabled = !enabled
      if (!enabled) oneShot = false
      emit()
      return snapshot()
    },
    setEnabled(value) {
      const next = value === true
      if (next === enabled) return snapshot()
      enabled = next
      if (!enabled) oneShot = false
      emit()
      return snapshot()
    },
    /** 单次捕捉：开启并强制全局开关为开，下一次拾取后自动关闭。 */
    armOneShot() {
      enabled = true
      oneShot = true
      emit()
      return snapshot()
    },
    /** 消费单次捕捉（无论命中与否）：返回消费后的状态。 */
    consumeOneShot() {
      if (!oneShot) return snapshot()
      oneShot = false
      enabled = false
      emit()
      return snapshot()
    },
    setRadiusPx(value) {
      const next = snapRadius(value)
      if (next === radiusPx) return snapshot()
      radiusPx = next
      emit()
      return snapshot()
    },
    /** 单个类型开关（含 grid）。 */
    setType(type, on) {
      if (!SNAP_TYPES_WITH_GRID.includes(type)) return snapshot()
      const next = on === true
      if (types[type] === next) return snapshot()
      types[type] = next
      emit()
      return snapshot()
    },
    /** 批量类型开关（只处理传入的键）。 */
    setTypes(overrides) {
      if (!isRecord(overrides)) return snapshot()
      let changed = false
      for (const type of SNAP_TYPES_WITH_GRID) {
        if (!(type in overrides)) continue
        const next = overrides[type] !== false
        if (types[type] !== next) {
          types[type] = next
          changed = true
        }
      }
      if (changed) emit()
      return snapshot()
    },
    /** 网格间距循环：1 m → 0.1 m → 1 m。 */
    cycleGridSize() {
      const index = SNAP_GRID_SIZES.indexOf(gridSize)
      gridSize = SNAP_GRID_SIZES[(index + 1) % SNAP_GRID_SIZES.length]
      emit()
      return snapshot()
    },
    setGridSize(value) {
      if (!SNAP_GRID_SIZES.includes(value)) return snapshot()
      gridSize = value
      emit()
      return snapshot()
    },
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {}
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    release() {
      listeners.clear()
    },
  }
}

/* ── 候选生成 ───────────────────────────────────────────── */

/** 弧提示 → 捕捉用几何（中心/法向/半径/起角/扫角）；退化返回 undefined。 */
function arcEntryFromPrimitive(primitive) {
  const center = isVec3(primitive.center) ? primitive.center : undefined
  const normal = normalize(primitive.normal)
  if (center === undefined || normal === undefined) return undefined
  if (!(primitive.radius > 0)) return undefined
  const sweep = positiveSweep(primitive.startAngle, primitive.endAngle)
  return {
    center,
    normal,
    radius: primitive.radius,
    startAngle: primitive.startAngle,
    endAngle: primitive.startAngle + sweep,
    sweep,
  }
}

function pointOnArc(geometry, angle) {
  return pointOnEllipse(
    geometry.center,
    planeBasis(geometry.normal),
    geometry.radius,
    geometry.radius,
    0,
    angle,
  )
}

/** 网格顶点去重 + 上限（超大网格不把候选列表撑爆）。 */
function uniqueMeshVertices(object) {
  const geometry = decodeMeshGeometry(object)
  if (geometry === null) return []
  const seen = new Set()
  const points = []
  for (let index = 0; index + 2 < geometry.positions.length; index += 3) {
    const point = [
      geometry.positions[index],
      geometry.positions[index + 1],
      geometry.positions[index + 2],
    ]
    if (!isVec3(point)) continue
    const key = coordinateKey(point)
    if (seen.has(key)) continue
    seen.add(key)
    points.push(point)
    if (points.length >= MAX_MESH_VERTICES) break
  }
  return points
}

/**
 * 单个对象 → 捕捉条目（可见对象；坏数据返回 null，不抛异常）。
 *
 * 曲线统一后 `nurbs-curve` 的初等参数来自 `primitive`；没有提示的自由 NURBS /
 * trimmed / offset 只提供采样折线（端点/中点/最近点/交点），不伪造圆心/半径。
 */
function buildSnapEntry(document, object, locked) {
  switch (object.kind) {
    case 'point': {
      if (!isVec3(object.point)) return null
      return { object, id: object.id, kind: 'point', locked, points: [object.point], closed: false }
    }
    case 'nurbs-curve':
    case 'trimmed-curve':
    case 'offset-curve': {
      const sampled = sampleCurveObject(document, object)
      if (sampled.points.length === 0) return null
      const primitive = object.kind === 'nurbs-curve' ? curvePrimitiveOf(object) : undefined
      const entry = {
        object,
        id: object.id,
        kind: 'curve',
        locked,
        points: sampled.points,
        closed: sampled.closed === true,
        primitive,
      }
      if (primitive !== undefined) {
        if (primitive.kind === 'line') {
          entry.start = isVec3(primitive.start) ? primitive.start : undefined
          entry.end = isVec3(primitive.end) ? primitive.end : undefined
        } else if (primitive.kind === 'polyline') {
          entry.vertices = primitive.vertices
          entry.start = primitive.vertices[0]
          entry.end = primitive.vertices[primitive.vertices.length - 1]
        } else if (primitive.kind === 'circle') {
          entry.center = isVec3(primitive.center) ? primitive.center : undefined
          entry.normal = normalize(primitive.normal)
          entry.radius = primitive.radius > 0 ? primitive.radius : undefined
        } else if (primitive.kind === 'ellipse') {
          entry.center = isVec3(primitive.center) ? primitive.center : undefined
          entry.normal = normalize(primitive.normal)
          entry.majorRadius = primitive.majorRadius
          entry.minorRadius = primitive.minorRadius
          entry.rotation = primitive.rotation
        } else if (primitive.kind === 'arc') {
          const arc = arcEntryFromPrimitive(primitive)
          if (arc !== undefined) {
            entry.arc = arc
            entry.start = pointOnArc(arc, arc.startAngle)
            entry.end = pointOnArc(arc, arc.endAngle)
          }
        } else if (primitive.kind === 'spline') {
          entry.fitPoints = primitive.fitPoints
          entry.start = primitive.fitPoints[0]
          entry.end = primitive.fitPoints[primitive.fitPoints.length - 1]
        }
      } else if (sampled.points.length >= 2) {
        entry.start = sampled.points[0]
        entry.end = sampled.points[sampled.points.length - 1]
      }
      return entry
    }
    case 'mesh': {
      const points = uniqueMeshVertices(object)
      const bounds = meshBoundsOf(object)
      return {
        object,
        id: object.id,
        kind: 'mesh',
        locked,
        points,
        closed: false,
        center:
          bounds === undefined
            ? undefined
            : [
                (bounds.min[0] + bounds.max[0]) / 2,
                (bounds.min[1] + bounds.max[1]) / 2,
                (bounds.min[2] + bounds.max[2]) / 2,
              ],
      }
    }
    default:
      return null
  }
}

function collectSnapScene(document) {
  const entries = []
  // 曲线统一后曲线不再引用点对象，独立点全部可以作为 `point` 候选；
  // 保留这个集合给“注释锚点/未来引用”留接口（当前恒为空）。
  const referencedPointIds = new Set()
  for (const object of document.objects) {
    if (!isRecord(object) || typeof object.id !== 'string') continue
    if (!isObjectVisible(document, object)) continue
    const entry = buildSnapEntry(document, object, isObjectLocked(document, object))
    if (entry !== null) entries.push(entry)
  }
  return { entries, referencedPointIds }
}

/**
 * 屏幕包围盒过滤：只有包围盒距指针 ≤ 半径的对象才产出候选。
 *
 * 同时把每个采样点的屏幕坐标缓存到条目上，最近点/交点/垂足复用同一份投影。
 */
function filterNearEntries(entries, matrix, width, height, pointer, radius) {
  const nearby = []
  for (const entry of entries) {
    if (entry.points.length === 0) continue
    const screenPoints = []
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const point of entry.points) {
      const screen = projectPointToScreen(point, matrix, width, height)
      if (screen === null) {
        screenPoints.push(null)
        continue
      }
      screenPoints.push([screen.x, screen.y])
      if (screen.x < minX) minX = screen.x
      if (screen.y < minY) minY = screen.y
      if (screen.x > maxX) maxX = screen.x
      if (screen.y > maxY) maxY = screen.y
    }
    entry.screenPoints = screenPoints
    if (!Number.isFinite(minX)) continue
    const dx = pointer.x < minX ? minX - pointer.x : pointer.x > maxX ? pointer.x - maxX : 0
    const dy = pointer.y < minY ? minY - pointer.y : pointer.y > maxY ? pointer.y - maxY : 0
    if (Math.hypot(dx, dy) <= radius) nearby.push(entry)
  }
  return nearby
}

/**
 * 采样折线的“屏幕段 + 世界段”对；闭合曲线补回边（已含重复首点时不再补）。
 */
function entrySegments(entry) {
  const { points, screenPoints } = entry
  if (!Array.isArray(screenPoints) || points.length < 2) return []
  const count = points.length
  const pairs = []
  for (let index = 0; index + 1 < count; index += 1) pairs.push([index, index + 1])
  const repeated = samePoint(points[0], points[count - 1])
  if (entry.closed === true && count > 2 && !repeated) pairs.push([count - 1, 0])
  const segments = []
  for (const [startIndex, endIndex] of pairs) {
    const screenStart = screenPoints[startIndex]
    const screenEnd = screenPoints[endIndex]
    if (screenStart === null || screenEnd === null) continue
    segments.push({
      screen: [screenStart, screenEnd],
      world: [points[startIndex], points[endIndex]],
    })
  }
  return segments
}

function pushCandidate(list, type, point, objectId) {
  if (!isVec3(point)) return
  const candidate = { type, point: roundPoint(point) }
  if (typeof objectId === 'string' && objectId !== '') candidate.objectId = objectId
  list.push(candidate)
}

function midpointOf(a, b) {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
}

function pushMidpointCandidates(candidates, entry) {
  const points = entry.points
  if (points.length < 2) return
  const count = points.length
  for (let index = 0; index + 1 < count; index += 1) {
    pushCandidate(candidates, 'midpoint', midpointOf(points[index], points[index + 1]))
  }
  if (entry.closed === true && count > 2 && !samePoint(points[0], points[count - 1])) {
    pushCandidate(candidates, 'midpoint', midpointOf(points[count - 1], points[0]))
  }
}

/** 弧上的角度是否落在扫掠范围内（用于象限点/切点/垂足的过滤）。 */
function arcContainsPoint(geometry, point) {
  const basis = planeBasis(geometry.normal)
  const vector = subtract(point, geometry.center)
  const angle = Math.atan2(dot(vector, basis.v), dot(vector, basis.u))
  const offset = normalizeAngle(angle - geometry.startAngle)
  return offset <= geometry.sweep + 1e-6 || Math.abs(offset - TWO_PI) <= 1e-6
}

function pushCircleQuadrants(candidates, center, normal, majorRadius, minorRadius, rotation) {
  if (!isVec3(center) || !isVec3(normal)) return
  for (const point of quadrantPoints(center, normal, majorRadius, minorRadius, rotation)) {
    pushCandidate(candidates, 'quadrant', point)
  }
}

function pushArcQuadrants(candidates, geometry) {
  const basis = planeBasis(geometry.normal)
  for (const angle of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) {
    const offset = normalizeAngle(angle - geometry.startAngle)
    if (offset > geometry.sweep + 1e-6) continue
    pushCandidate(
      candidates,
      'quadrant',
      pointOnEllipse(geometry.center, basis, geometry.radius, geometry.radius, 0, angle),
    )
  }
}

/** 与指针/半径无关的静态候选（端点/中点/中心/顶点/节点/象限/点）。 */
function pushStaticCandidates(candidates, document, entry, referencedPointIds) {
  const object = entry.object
  switch (entry.kind) {
    case 'point': {
      // 被曲线引用的点由曲线给出更具体类型；曲线统一后曲线不再引用点，
      // 独立点对象一律是 `point`（保留集合判断给注释锚点等未来引用）。
      if (referencedPointIds.has(object.id)) return
      pushCandidate(candidates, 'point', object.point, entry.locked ? undefined : object.id)
      return
    }
    case 'curve': {
      const primitive = entry.primitive
      if (primitive === undefined) {
        // 自由 NURBS / trimmed / offset：只给采样折线的端点与中点。
        const points = entry.points
        const count = points.length
        if (count >= 2) {
          pushCandidate(candidates, 'endpoint', points[0])
          pushCandidate(candidates, 'endpoint', points[count - 1])
        }
        pushMidpointCandidates(candidates, entry)
        return
      }
      switch (primitive.kind) {
        case 'line': {
          const start = entry.start
          const end = entry.end
          if (isVec3(start)) pushCandidate(candidates, 'endpoint', start)
          if (isVec3(end)) pushCandidate(candidates, 'endpoint', end)
          if (isVec3(start) && isVec3(end)) {
            pushCandidate(candidates, 'midpoint', midpointOf(start, end))
          }
          return
        }
        case 'polyline': {
          const points = primitive.vertices
          if (points.length >= 2) {
            pushCandidate(candidates, 'endpoint', points[0])
            pushCandidate(candidates, 'endpoint', points[points.length - 1])
          }
          for (const point of points) {
            pushCandidate(candidates, 'vertex', point)
          }
          pushMidpointCandidates(candidates, entry)
          return
        }
        case 'circle': {
          if (isVec3(entry.center)) pushCandidate(candidates, 'center', entry.center)
          if (
            entry.center !== undefined &&
            entry.normal !== undefined &&
            entry.radius !== undefined
          ) {
            pushCircleQuadrants(
              candidates,
              entry.center,
              entry.normal,
              entry.radius,
              entry.radius,
              0,
            )
          }
          return
        }
        case 'ellipse': {
          if (isVec3(entry.center)) pushCandidate(candidates, 'center', entry.center)
          if (
            entry.center !== undefined &&
            entry.normal !== undefined &&
            entry.majorRadius > 0 &&
            entry.minorRadius > 0
          ) {
            pushCircleQuadrants(
              candidates,
              entry.center,
              entry.normal,
              entry.majorRadius,
              entry.minorRadius,
              Number.isFinite(entry.rotation) ? entry.rotation : 0,
            )
          }
          return
        }
        case 'arc': {
          const geometry = entry.arc
          if (geometry === undefined) return
          if (isVec3(entry.start)) pushCandidate(candidates, 'endpoint', entry.start)
          if (isVec3(entry.end)) pushCandidate(candidates, 'endpoint', entry.end)
          pushCandidate(candidates, 'center', geometry.center)
          pushArcQuadrants(candidates, geometry)
          return
        }
        case 'spline': {
          const fitPoints = entry.fitPoints ?? []
          for (const point of fitPoints) {
            pushCandidate(candidates, 'knot', point)
          }
          if (entry.closed !== true && fitPoints.length >= 2) {
            pushCandidate(candidates, 'endpoint', fitPoints[0])
            pushCandidate(candidates, 'endpoint', fitPoints[fitPoints.length - 1])
          }
          return
        }
        default:
          return
      }
    }
    case 'mesh': {
      for (const point of entry.points) pushCandidate(candidates, 'vertex', point)
      if (isVec3(entry.center)) pushCandidate(candidates, 'center', entry.center)
      return
    }
    default:
  }
}

/** `nearest`：折线段上离**指针射线**最近的世界点（透视下也准确）。 */
function pushNearestCandidate(candidates, entry, ray) {
  if (ray === null) return
  let best = null
  for (const segment of entrySegments(entry)) {
    const nearest = closestPointOnSegmentToRay(
      segment.world[0],
      segment.world[1],
      ray.origin,
      ray.direction,
    )
    if (nearest === null) continue
    if (best === null || nearest.distance < best.distance - 1e-12) best = nearest
  }
  if (best !== null) pushCandidate(candidates, 'nearest', best.point)
}

/** 这条曲线是否由精确线段组成（线/多段线提示）。 */
function entryIsSegment(entry) {
  return (
    entry.kind === 'curve' &&
    (entry.primitive?.kind === 'line' || entry.primitive?.kind === 'polyline')
  )
}

/** `perpendicular`：线段投影 / 圆与弧沿圆心连线径向。 */
function pushPerpendicularCandidates(candidates, entry, reference) {
  if (entryIsSegment(entry)) {
    for (const segment of entrySegments(entry)) {
      const foot = perpendicularFoot(reference, segment.world[0], segment.world[1])
      if (foot === null) continue
      if (foot.t < -EPSILON || foot.t > 1 + EPSILON) continue
      pushCandidate(candidates, 'perpendicular', foot.point)
    }
    return
  }
  const primitive = entry.primitive
  if (
    primitive !== undefined &&
    (primitive.kind === 'circle' || primitive.kind === 'arc')
  ) {
    const center = primitive.kind === 'arc' ? entry.arc?.center : entry.center
    const radius = primitive.kind === 'arc' ? entry.arc?.radius : entry.radius
    if (!isVec3(center) || !(radius > 0)) return
    const direction = subtract(reference, center)
    const directionLength = lengthOf(direction)
    if (!(directionLength > EPSILON)) return
    const foot = add(center, scale(direction, radius / directionLength))
    if (primitive.kind === 'arc') {
      if (entry.arc === undefined || !arcContainsPoint(entry.arc, foot)) return
    }
    pushCandidate(candidates, 'perpendicular', foot)
  }
}

/** `tangent`：圆/弧/椭圆的两点切线。 */
function pushTangentCandidates(candidates, entry, reference) {
  const primitive = entry.primitive
  if (primitive === undefined) return
  let points = []
  if (primitive.kind === 'circle') {
    if (!isVec3(entry.center) || entry.normal === undefined || !(entry.radius > 0)) return
    points = tangentPointsFromPoint(
      reference,
      entry.center,
      entry.normal,
      entry.radius,
      entry.radius,
      0,
    )
  } else if (primitive.kind === 'ellipse') {
    if (
      !isVec3(entry.center) ||
      entry.normal === undefined ||
      !(entry.majorRadius > 0) ||
      !(entry.minorRadius > 0)
    ) {
      return
    }
    points = tangentPointsFromPoint(
      reference,
      entry.center,
      entry.normal,
      entry.majorRadius,
      entry.minorRadius,
      Number.isFinite(entry.rotation) ? entry.rotation : 0,
    )
  } else if (primitive.kind === 'arc') {
    if (entry.arc === undefined) return
    points = tangentPointsFromPoint(
      reference,
      entry.arc.center,
      entry.arc.normal,
      entry.arc.radius,
      entry.arc.radius,
      0,
    ).filter((point) => arcContainsPoint(entry.arc, point))
  } else {
    return
  }
  for (const point of points) pushCandidate(candidates, 'tangent', point)
}

/**
 * `intersection`：只对附近可见曲线成对计算；两条曲线的采样段两两求交。
 *
 * 屏幕交点保证“在指针附近/屏幕可见”，世界坐标取两条曲线各自参数插值后的
 * 平均——圆/弧/椭圆/样条是采样折线，因此交点是近似值。
 */
function pushIntersectionCandidates(candidates, entries, pointer, radius) {
  const curves = entries.filter(
    (entry) => CURVE_SNAP_KINDS.includes(entry.kind) && entry.points.length >= 2,
  )
  if (curves.length < 2) return
  const segmentsList = curves.map((entry) => entrySegments(entry))
  let pairs = 0
  for (let firstIndex = 0; firstIndex < curves.length; firstIndex += 1) {
    for (let secondIndex = firstIndex + 1; secondIndex < curves.length; secondIndex += 1) {
      const firstSegments = segmentsList[firstIndex]
      const secondSegments = segmentsList[secondIndex]
      if (firstSegments.length === 0 || secondSegments.length === 0) continue
      // 线/多段线的线段是精确几何：世界坐标用 3D 最近点，屏幕求交只负责定位与
      // 判断“指针附近”（透视投影下屏幕参数不能线性映射回世界）。
      const exactSegments =
        entryIsSegment(curves[firstIndex]) && entryIsSegment(curves[secondIndex])
      for (const first of firstSegments) {
        for (const second of secondSegments) {
          pairs += 1
          if (pairs > MAX_INTERSECTION_SEGMENT_PAIRS) return
          for (const hit of segmentIntersections(
            first.screen[0],
            first.screen[1],
            second.screen[0],
            second.screen[1],
          )) {
            if (Math.hypot(pointer.x - hit.point[0], pointer.y - hit.point[1]) > radius) continue
            // 世界交点用两条**世界线段**的最近点：线/多段线是精确线段（要求真正
            // 相交）；圆/弧/椭圆/样条是采样折线，容差放宽到弦高误差量级。
            const closest = closestPointsOnSegments3D(
              first.world[0],
              first.world[1],
              second.world[0],
              second.world[1],
            )
            if (closest === null) continue
            const tolerance = exactSegments ? 1e-6 : 0.01
            if (closest.distance > tolerance) continue
            pushCandidate(
              candidates,
              'intersection',
              averagePoint(closest.first, closest.second),
            )
          }
        }
      }
    }
  }
}

/** 候选去重：同一坐标只留优先级最高的一条（同类型优先带 objectId 的）。 */
function dedupe(candidates) {
  const seen = new Map()
  for (const candidate of candidates) {
    const key = coordinateKey(candidate.point)
    const previous = seen.get(key)
    if (previous === undefined) {
      seen.set(key, candidate)
      continue
    }
    const current = SNAP_TYPE_PRIORITY[candidate.type] ?? 99
    const before = SNAP_TYPE_PRIORITY[previous.type] ?? 99
    if (
      current < before ||
      (current === before && previous.objectId === undefined && candidate.objectId !== undefined)
    ) {
      seen.set(key, candidate)
    }
  }
  return [...seen.values()]
}

function projectionElements(viewProjection) {
  const elements = Array.isArray(viewProjection)
    ? viewProjection
    : isRecord(viewProjection)
      ? viewProjection.elements
      : undefined
  return Array.isArray(elements) && elements.length >= 16 ? elements : null
}

/** 4×4 列主序逆矩阵（用于“指针 → 世界射线”；算法与 three.js Matrix4.invert 一致）。 */
function invertMatrix4(matrix) {
  const [
    n11, n21, n31, n41,
    n12, n22, n32, n42,
    n13, n23, n33, n43,
    n14, n24, n34, n44,
  ] = matrix
  const t11 = n23 * n34 * n42 - n24 * n33 * n42 + n24 * n32 * n43 - n22 * n34 * n43 - n23 * n32 * n44 + n22 * n33 * n44
  const t12 = n14 * n33 * n42 - n13 * n34 * n42 - n14 * n32 * n43 + n12 * n34 * n43 + n13 * n32 * n44 - n12 * n33 * n44
  const t13 = n13 * n24 * n42 - n14 * n23 * n42 + n14 * n22 * n43 - n12 * n24 * n43 - n13 * n22 * n44 + n12 * n23 * n44
  const t14 = n14 * n23 * n32 - n13 * n24 * n32 - n14 * n22 * n33 + n12 * n24 * n33 + n13 * n22 * n34 - n12 * n23 * n34
  const determinant = n11 * t11 + n21 * t12 + n31 * t13 + n41 * t14
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-15) return null
  const inverseDeterminant = 1 / determinant
  return [
    t11 * inverseDeterminant,
    (n24 * n33 * n41 - n23 * n34 * n41 - n24 * n31 * n43 + n21 * n34 * n43 + n23 * n31 * n44 - n21 * n33 * n44) * inverseDeterminant,
    (n22 * n34 * n41 - n24 * n32 * n41 + n24 * n31 * n42 - n21 * n34 * n42 - n22 * n31 * n44 + n21 * n32 * n44) * inverseDeterminant,
    (n23 * n32 * n41 - n22 * n33 * n41 - n23 * n31 * n42 + n21 * n33 * n42 + n22 * n31 * n43 - n21 * n32 * n43) * inverseDeterminant,
    t12 * inverseDeterminant,
    (n13 * n34 * n41 - n14 * n33 * n41 + n14 * n31 * n43 - n11 * n34 * n43 - n13 * n31 * n44 + n11 * n33 * n44) * inverseDeterminant,
    (n14 * n32 * n41 - n12 * n34 * n41 - n14 * n31 * n42 + n11 * n34 * n42 + n12 * n31 * n44 - n11 * n32 * n44) * inverseDeterminant,
    (n12 * n33 * n41 - n13 * n32 * n41 + n13 * n31 * n42 - n11 * n33 * n42 - n12 * n31 * n43 + n11 * n32 * n43) * inverseDeterminant,
    t13 * inverseDeterminant,
    (n14 * n23 * n41 - n13 * n24 * n41 - n14 * n21 * n43 + n11 * n24 * n43 + n13 * n21 * n44 - n11 * n23 * n44) * inverseDeterminant,
    (n12 * n24 * n41 - n14 * n22 * n41 + n14 * n21 * n42 - n11 * n24 * n42 - n12 * n21 * n44 + n11 * n22 * n44) * inverseDeterminant,
    (n13 * n22 * n41 - n12 * n23 * n41 - n13 * n21 * n42 + n11 * n23 * n42 + n12 * n21 * n43 - n11 * n22 * n43) * inverseDeterminant,
    t14 * inverseDeterminant,
    (n13 * n24 * n31 - n14 * n23 * n31 + n14 * n21 * n33 - n11 * n24 * n33 - n13 * n21 * n34 + n11 * n23 * n34) * inverseDeterminant,
    (n14 * n22 * n31 - n12 * n24 * n31 - n14 * n21 * n32 + n11 * n24 * n32 + n12 * n21 * n34 - n11 * n22 * n34) * inverseDeterminant,
    (n12 * n23 * n31 - n13 * n22 * n31 + n13 * n21 * n32 - n11 * n23 * n32 - n12 * n21 * n33 + n11 * n22 * n33) * inverseDeterminant,
  ]
}

function unprojectPoint(inverse, x, y, z) {
  const w = inverse[3] * x + inverse[7] * y + inverse[11] * z + inverse[15]
  if (!Number.isFinite(w) || Math.abs(w) < 1e-12) return null
  const point = [
    (inverse[0] * x + inverse[4] * y + inverse[8] * z + inverse[12]) / w,
    (inverse[1] * x + inverse[5] * y + inverse[9] * z + inverse[13]) / w,
    (inverse[2] * x + inverse[6] * y + inverse[10] * z + inverse[14]) / w,
  ]
  return isVec3(point) ? point : null
}

/**
 * 指针 → 世界射线（近裁剪面 → 远裁剪面）。`nearest` 用“线段到射线的最近点”
 * 求世界坐标，避免透视投影下用屏幕参数线性插值世界点产生偏移。
 */
function pointerRay(viewProjection, width, height, pointer) {
  const matrix = projectionElements(viewProjection)
  if (matrix === null) return null
  const inverse = invertMatrix4(matrix)
  if (inverse === null) return null
  const ndcX = (pointer.x / width) * 2 - 1
  const ndcY = 1 - (pointer.y / height) * 2
  const near = unprojectPoint(inverse, ndcX, ndcY, -1)
  const far = unprojectPoint(inverse, ndcX, ndcY, 1)
  if (near === null || far === null) return null
  const direction = normalize(subtract(far, near))
  if (direction === undefined) return null
  return { origin: near, direction }
}

/** 线段到射线（射线起点 + 单位方向）的最近点；返回世界坐标与到射线的距离。 */
function closestPointOnSegmentToRay(start, end, rayOrigin, rayDirection) {
  const segmentDirection = subtract(end, start)
  const segmentLengthSq = dot(segmentDirection, segmentDirection)
  if (!(segmentLengthSq > 0)) return null
  const offset = subtract(start, rayOrigin)
  const rayLengthSq = dot(rayDirection, rayDirection)
  const crossTerm = dot(segmentDirection, rayDirection)
  const segmentOffset = dot(segmentDirection, offset)
  const rayOffset = dot(rayDirection, offset)
  const denominator = segmentLengthSq * rayLengthSq - crossTerm * crossTerm
  let segmentParameter = 0
  if (Math.abs(denominator) > 1e-12) {
    segmentParameter =
      (crossTerm * rayOffset - segmentOffset * rayLengthSq) / denominator
    if (segmentParameter < 0) segmentParameter = 0
    else if (segmentParameter > 1) segmentParameter = 1
  }
  const point = add(start, scale(segmentDirection, segmentParameter))
  const rayParameter =
    (crossTerm * segmentParameter + rayOffset) / Math.max(rayLengthSq, 1e-12)
  const rayPoint = add(rayOrigin, scale(rayDirection, rayParameter))
  return { point, distance: distance(point, rayPoint), t: rayParameter }
}

function validPointer(pointer) {
  return (
    isRecord(pointer) &&
    typeof pointer.x === 'number' &&
    Number.isFinite(pointer.x) &&
    typeof pointer.y === 'number' &&
    Number.isFinite(pointer.y)
  )
}

/**
 * 从文档生成捕捉候选。
 *
 * 两种用法：
 *  - `snapCandidates(document)`：只给静态候选（端点/中点/中心/顶点/节点/象限/点），
 *    供调试与旧调用方使用，不做屏幕过滤；
 *  - `snapCandidates(document, viewProjection, width, height, pointer, options)`：
 *    加上屏幕包围盒过滤（只算半径内对象）与动态候选（交点/最近点/垂足/切点）。
 *
 * @param {object} document 几何文档
 * @param {readonly number[]|{elements:number[]}} [viewProjection] 列主序 4×4
 * @param {number} [width] 画布 CSS 宽
 * @param {number} [height] 画布 CSS 高
 * @param {{x:number,y:number}} [pointer] 画布内 CSS 坐标
 * @param {{
 *   radiusPx?: number,
 *   types?: Record<string, boolean>,
 *   reference?: readonly number[]|null,
 * }} [options] reference = 垂足/切点参考点（命令起点/上一次拾取）
 * @returns {Array<{type:string, point:number[], objectId?:string}>}
 */
export function snapCandidates(
  document,
  viewProjection,
  width,
  height,
  pointer,
  options = {},
) {
  if (!isArchDocument(document)) return []
  const settings = isRecord(options) ? options : {}
  const matrix = projectionElements(viewProjection)
  const projected =
    matrix !== null &&
    typeof width === 'number' &&
    Number.isFinite(width) &&
    width > 0 &&
    typeof height === 'number' &&
    Number.isFinite(height) &&
    height > 0 &&
    validPointer(pointer)
  const radius = snapRadius(settings.radiusPx)
  const reference = isVec3(settings.reference) ? settings.reference : null
  const scene = collectSnapScene(document)
  const entries = projected
    ? filterNearEntries(scene.entries, matrix, width, height, pointer, radius)
    : scene.entries
  const candidates = []
  for (const entry of entries) {
    pushStaticCandidates(candidates, document, entry, scene.referencedPointIds)
  }
  if (projected) {
    const ray = pointerRay(matrix, width, height, pointer)
    for (const entry of entries) {
      if (!CURVE_SNAP_KINDS.includes(entry.kind)) continue
      pushNearestCandidate(candidates, entry, ray)
      if (reference !== null) {
        pushPerpendicularCandidates(candidates, entry, reference)
        pushTangentCandidates(candidates, entry, reference)
      }
    }
    pushIntersectionCandidates(candidates, entries, pointer, radius)
  }
  return dedupe(filterSnapTypes(candidates, settings.types))
}

/**
 * 屏幕最近命中：先按屏幕距离取最近，**距离相差 ≤ 0.5 px 时**按类型优先级。
 *
 * 优先级口径与 Rhino 的 osnap 一致——端点比“最近点”更不可替代；但只有距离
 * 相近时优先级才参与（否则一个 8 px 外的交点会把光标正下方的中点抢走，用户
 * 会明显感到“吸附到了旁边”）。半径默认 10 px，可由
 * `createSnapSettings().radiusPx` 调。
 *
 * @param {Array<{type:string, point:number[], objectId?:string}>} candidates
 * @param {readonly number[]|{elements:number[]}} viewProjection 列主序 4×4
 * @param {number} width 画布 CSS 宽
 * @param {number} height 画布 CSS 高
 * @param {{x:number, y:number}} pointer 画布内 CSS 坐标
 * @param {number} [thresholdPx]
 * @returns {{type:string, point:number[], objectId?:string, screen:{x:number,y:number}, distance:number}|null}
 */
export function pickSnapCandidate(
  candidates,
  viewProjection,
  width,
  height,
  pointer,
  thresholdPx = SNAP_THRESHOLD_PX,
) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null
  if (!isRecord(pointer) || !Number.isFinite(pointer.x) || !Number.isFinite(pointer.y)) return null
  const threshold =
    Number.isFinite(thresholdPx) && thresholdPx > 0 ? thresholdPx : SNAP_THRESHOLD_PX
  let best = null
  for (const candidate of candidates) {
    if (!isRecord(candidate) || !isVec3(candidate.point)) continue
    const screen = projectPointToScreen(candidate.point, viewProjection, width, height)
    if (screen === null) continue
    const distance = Math.hypot(pointer.x - screen.x, pointer.y - screen.y)
    if (distance > threshold) continue
    const priority = SNAP_TYPE_PRIORITY[candidate.type] ?? 99
    if (
      best === null ||
      distance < best.distance - PICK_DISTANCE_BAND_PX ||
      (Math.abs(distance - best.distance) <= PICK_DISTANCE_BAND_PX && priority < best.priority)
    ) {
      best = {
        type: candidate.type,
        point: [...candidate.point],
        ...(candidate.objectId === undefined ? {} : { objectId: candidate.objectId }),
        screen: { x: screen.x, y: screen.y },
        distance,
        priority,
      }
    }
  }
  if (best === null) return null
  const { priority, ...hit } = best
  return hit
}

/**
 * 网格吸附：把点按间距取整（只动 X/Y，Z 保持——构造平面由调用方给）。
 *
 * @param {readonly number[]} point
 * @param {number} spacing 0.1 / 1（米）
 * @returns {number[]|null}
 */
export function snapPointToGrid(point, spacing) {
  if (!isVec3(point)) return null
  if (!Number.isFinite(spacing) || !(spacing > 0)) return null
  return [
    roundCoordinate(Math.round(point[0] / spacing) * spacing),
    roundCoordinate(Math.round(point[1] / spacing) * spacing),
    roundCoordinate(point[2]),
  ]
}

/** Shift 约束：屏幕位移取主导方向（水平/垂直），用于 Gumball 中心方块拖拽。 */
export function constrainScreenDelta(deltaX, deltaY, enabled = true) {
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return [0, 0]
  if (enabled !== true) return [deltaX, deltaY]
  return Math.abs(deltaX) >= Math.abs(deltaY) ? [deltaX, 0] : [0, deltaY]
}

/** 给定候选类型，给“建构造点”提示用的标记文字。 */
export function snapLabel(type) {
  return SNAP_TYPE_LABELS[type] ?? String(type)
}
