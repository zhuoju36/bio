/**
 * 曲线统一（Stage 3c）后的**客户端提示层**：`nurbs-curve + primitive`。
 *
 * 文档里唯一的曲线 kind 是 `nurbs-curve`；线/折线/圆/弧/椭圆/样条用派生提示
 * `primitive` 表达。本文件只做形状校验与深拷贝，不碰 DOM/three、不发请求，
 * 所有函数对坏数据返回 `undefined` 而不是抛异常——一份坏文档只让一条曲线
 * 回退到 NURBS 采样，不能让整片视口空白。
 *
 * 写入方向同样只走提示：客户端**不构造极点**，创建请求一律发
 * `{kind:'nurbs-curve', primitive}`，由服务端用 `lineToNurbs` 等构造器生成
 * 精确 NURBS（浏览器复刻不了“8 极点有理二次圆”）。
 */

/** 提示种类（与 `bio-geo` 的 `GeoCurvePrimitiveKind` 同词表）。 */
export const CURVE_PRIMITIVE_KINDS = Object.freeze([
  'line',
  'polyline',
  'circle',
  'arc',
  'ellipse',
  'spline',
])

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** Vec3（允许长度 ≥3 且前三项有限：与文档读取侧的宽松口径一致）。 */
function isVec3(value) {
  return (
    Array.isArray(value) &&
    value.length >= 3 &&
    isFiniteNumber(value[0]) &&
    isFiniteNumber(value[1]) &&
    isFiniteNumber(value[2])
  )
}

function isVec3List(value) {
  return Array.isArray(value) && value.every(isVec3)
}

function copyVec(point) {
  return [point[0], point[1], point[2]]
}

/**
 * 提示形状是否可用（**只校验形状**，不比对几何；几何一致性由服务端写闸门
 * 用分类器判定）。形状不合法时返回 false，读取端回退到 NURBS 采样。
 */
export function isCurvePrimitive(value) {
  if (!isRecord(value) || typeof value['kind'] !== 'string') return false
  switch (value['kind']) {
    case 'line':
      return isVec3(value['start']) && isVec3(value['end'])
    case 'polyline':
      return (
        isVec3List(value['vertices']) &&
        value['vertices'].length >= 2 &&
        typeof value['closed'] === 'boolean'
      )
    case 'circle':
      return (
        isVec3(value['center']) &&
        isVec3(value['normal']) &&
        isFiniteNumber(value['radius']) &&
        value['radius'] > 0
      )
    case 'arc':
      return (
        isVec3(value['center']) &&
        isVec3(value['normal']) &&
        isFiniteNumber(value['radius']) &&
        value['radius'] > 0 &&
        isFiniteNumber(value['startAngle']) &&
        isFiniteNumber(value['endAngle'])
      )
    case 'ellipse':
      return (
        isVec3(value['center']) &&
        isVec3(value['normal']) &&
        isFiniteNumber(value['majorRadius']) &&
        value['majorRadius'] > 0 &&
        isFiniteNumber(value['minorRadius']) &&
        value['minorRadius'] > 0 &&
        isFiniteNumber(value['rotation'])
      )
    case 'spline':
      return (
        isVec3List(value['fitPoints']) &&
        value['fitPoints'].length >= 2 &&
        typeof value['closed'] === 'boolean'
      )
    default:
      return false
  }
}

/**
 * 文档对象的初等提示：只有 `nurbs-curve` 且提示形状可用时返回，否则
 * `undefined`（自由 NURBS / trimmed / offset / 坏提示）。
 *
 * 不在这里做“提示与 NURBS 是否一致”的几何比对：那需要完整分类器，客户端
 * 的职责是显示与编辑；服务端加载期已经报 `geo-nurbs-primitive-mismatch`。
 */
export function curvePrimitive(object) {
  if (!isRecord(object) || object['kind'] !== 'nurbs-curve') return undefined
  const primitive = object['primitive']
  return isCurvePrimitive(primitive) ? primitive : undefined
}

/** 初等提示的种类；没有可用提示时 `undefined`（自由 NURBS 不猜）。 */
export function curvePrimitiveKind(object) {
  return curvePrimitive(object)?.kind
}

/** 提示深拷贝：创建/复制/变换时不能与文档对象共享可变数组。 */
export function cloneCurvePrimitive(primitive) {
  if (!isCurvePrimitive(primitive)) return undefined
  switch (primitive.kind) {
    case 'line':
      return { kind: 'line', start: copyVec(primitive.start), end: copyVec(primitive.end) }
    case 'polyline':
      return {
        kind: 'polyline',
        vertices: primitive.vertices.map(copyVec),
        closed: primitive.closed,
      }
    case 'circle':
      return {
        kind: 'circle',
        center: copyVec(primitive.center),
        normal: copyVec(primitive.normal),
        radius: primitive.radius,
      }
    case 'arc':
      return {
        kind: 'arc',
        center: copyVec(primitive.center),
        normal: copyVec(primitive.normal),
        radius: primitive.radius,
        startAngle: primitive.startAngle,
        endAngle: primitive.endAngle,
      }
    case 'ellipse':
      return {
        kind: 'ellipse',
        center: copyVec(primitive.center),
        normal: copyVec(primitive.normal),
        majorRadius: primitive.majorRadius,
        minorRadius: primitive.minorRadius,
        rotation: primitive.rotation,
      }
    case 'spline':
      return {
        kind: 'spline',
        fitPoints: primitive.fitPoints.map(copyVec),
        closed: primitive.closed,
      }
    default:
      return undefined
  }
}

/** 创建请求体：客户端只发 primitive，几何由服务端构造（阶段 3c 的硬约束）。 */
export function curveCreateSpec(primitive, style) {
  const cloned = cloneCurvePrimitive(primitive)
  if (cloned === undefined) return undefined
  return style === undefined
    ? { kind: 'nurbs-curve', primitive: cloned }
    : { kind: 'nurbs-curve', primitive: cloned, style }
}

/**
 * 提示的稳定指纹（采样缓存用）：只含决定几何的字段，坐标按 12 位有效数字。
 * 提示没变、NURBS 也没变时，采样结果一定相同。
 */
export function curvePrimitiveSignature(primitive) {
  if (!isCurvePrimitive(primitive)) return 'x'
  const n = (value) => (Number.isFinite(value) ? value.toPrecision(12) : String(value))
  const p = (point) => `${n(point[0])},${n(point[1])},${n(point[2])}`
  switch (primitive.kind) {
    case 'line':
      return `line|${p(primitive.start)}|${p(primitive.end)}`
    case 'polyline':
      return `polyline|${primitive.closed === true}|${primitive.vertices.map(p).join(';')}`
    case 'circle':
      return `circle|${p(primitive.center)}|${p(primitive.normal)}|${n(primitive.radius)}`
    case 'arc':
      return `arc|${p(primitive.center)}|${p(primitive.normal)}|${n(primitive.radius)}|${n(primitive.startAngle)}|${n(primitive.endAngle)}`
    case 'ellipse':
      return `ellipse|${p(primitive.center)}|${p(primitive.normal)}|${n(primitive.majorRadius)}|${n(primitive.minorRadius)}|${n(primitive.rotation)}`
    case 'spline':
      return `spline|${primitive.closed === true}|${primitive.fitPoints.map(p).join(';')}`
    default:
      return 'x'
  }
}

/** 闭合语义：圆/椭圆天然闭合；折线/样条看 `closed`；线/弧开放。 */
export function primitiveClosed(primitive) {
  if (!isCurvePrimitive(primitive)) return false
  if (primitive.kind === 'circle' || primitive.kind === 'ellipse') return true
  if (primitive.kind === 'polyline' || primitive.kind === 'spline') return primitive.closed === true
  return false
}

/**
 * 提示的点数组（折线顶点/样条拟合点）；其他种类没有“定义点”概念，返回
 * `undefined`。只返回拷贝，调用方不能改到文档。
 */
export function primitivePoints(primitive) {
  if (!isCurvePrimitive(primitive)) return undefined
  if (primitive.kind === 'polyline') return primitive.vertices.map(copyVec)
  if (primitive.kind === 'spline') return primitive.fitPoints.map(copyVec)
  return undefined
}
