/**
 * 测试夹具：把旧曲线 kind 的文档片段**在构造测试文档时**转成
 * `nurbs-curve + primitive`（曲线统一 Stage 3c）。
 *
 * 只服务测试：产品代码不再认识旧 kind；这些测试历史上用 line/circle/... 字面量
 * 描述几何，现在统一经这里用 `bio-geo` 的精确构造器生成 NURBS（与 HTTP 服务端
 * 创建路径同一份算法）。点 id 引用会按同一数组里的 point 对象解析成坐标。
 */

import {
  arcToNurbs,
  circleToNurbs,
  ellipseToNurbs,
  lineToNurbs,
  planeBasis,
  polylineToNurbs,
  splineToNurbs,
} from '../../../bio-geo/src/curve-build.ts'
import { classifyNurbsCurve } from '../../../bio-geo/src/curve-access.ts'

const LEGACY_CURVE_KINDS = new Set([
  'line',
  'polyline',
  'circle',
  'arc',
  'ellipse',
  'spline',
])

function isVec3(value) {
  return (
    Array.isArray(value) &&
    value.length >= 3 &&
    value.slice(0, 3).every((entry) => typeof entry === 'number' && Number.isFinite(entry))
  )
}

function vec3(value) {
  if (!isVec3(value)) return undefined
  return [value[0], value[1], value[2]]
}

function pointOf(value, points) {
  if (Array.isArray(value)) return vec3(value)
  if (typeof value === 'string' && value !== '') return points.get(value)
  return undefined
}

function avg(a, b) {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function scale(a, factor) {
  return [a[0] * factor, a[1] * factor, a[2] * factor]
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function length(a) {
  return Math.hypot(a[0], a[1], a[2])
}

function normalize(a) {
  const total = length(a)
  return total > 0 ? scale(a, 1 / total) : undefined
}

/** 三点 → 圆心/法向/起止角（与 bio-geo 的弧构造同口径）。 */
function arcParameters(start, through, end) {
  const ab = sub(through, start)
  const ac = sub(end, start)
  const rawNormal = cross(ab, ac)
  const rawLength = length(rawNormal)
  if (!(rawLength > 1e-12)) return undefined
  const abLengthSq = dot(ab, ab)
  const acLengthSq = dot(ac, ac)
  const denominator = 2 * rawLength * rawLength
  const offset = scale(
    add(scale(cross(rawNormal, ab), acLengthSq), scale(cross(ac, rawNormal), abLengthSq)),
    1 / denominator,
  )
  const center = add(start, offset)
  const radius = length(offset)
  if (!(radius > 1e-12)) return undefined
  const unitNormal = scale(rawNormal, 1 / rawLength)
  const startVector = sub(start, center)
  const throughVector = sub(through, center)
  const endVector = sub(end, center)
  const basis = (normal) => {
    const n = normalize(normal) ?? [0, 0, 1]
    const reference = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]
    const u = normalize(cross(reference, n)) ?? [1, 0, 0]
    const v = cross(n, u)
    return { u, v }
  }
  const normalizeAngle = (angle) => {
    const wrapped = angle % (Math.PI * 2)
    return wrapped < 0 ? wrapped + Math.PI * 2 : wrapped
  }
  for (const candidate of [unitNormal, scale(unitNormal, -1)]) {
    const { u, v } = basis(candidate)
    const startAngle = Math.atan2(dot(startVector, v), dot(startVector, u))
    const throughAngle = Math.atan2(dot(throughVector, v), dot(throughVector, u))
    const endAngle = Math.atan2(dot(endVector, v), dot(endVector, u))
    const sweep = normalizeAngle(endAngle - startAngle)
    const throughOffset = normalizeAngle(throughAngle - startAngle)
    if (sweep > 0 && throughOffset > 0 && throughOffset < sweep) {
      return { center, normal: candidate, radius, startAngle, endAngle: startAngle + sweep }
    }
  }
  return undefined
}

/** 把规范 NURBS 还原成旧 v5 的 `primitive` DTO（客户端测试仍按旧口径读）。 */
function legacyPrimitiveOf(shape, legacyKind) {
  const typed = classifyNurbsCurve(shape)
  if (typed === undefined) {
    if (legacyKind === 'spline' && shape.degree === 3) {
      return {
        kind: 'spline',
        fitPoints: shape.controlPoints.filter((_, index) => index % 3 === 0),
        closed: shape.periodic,
      }
    }
    return undefined
  }
  switch (typed.kind) {
    case 'line':
      return { kind: 'line', start: typed.start, end: typed.end }
    case 'polyline':
      return { kind: 'polyline', vertices: typed.vertices, closed: typed.closed }
    case 'arc': {
      const sweep = typed.endAngle - typed.startAngle
      if (sweep >= Math.PI * 2 - 1e-9) {
        return { kind: 'circle', center: typed.center, normal: typed.normal, radius: typed.radius }
      }
      return {
        kind: 'arc',
        center: typed.center,
        normal: typed.normal,
        radius: typed.radius,
        startAngle: typed.startAngle,
        endAngle: typed.endAngle,
      }
    }
    case 'ellipse': {
      const basis = planeBasis(typed.normal)
      const rotation = Math.atan2(
        typed.xAxis[0] * basis.v[0] + typed.xAxis[1] * basis.v[1] + typed.xAxis[2] * basis.v[2],
        typed.xAxis[0] * basis.u[0] + typed.xAxis[1] * basis.u[1] + typed.xAxis[2] * basis.u[2],
      )
      return {
        kind: 'ellipse',
        center: typed.center,
        normal: typed.normal,
        majorRadius: typed.majorRadius,
        minorRadius: typed.minorRadius,
        rotation,
      }
    }
    default:
      return undefined
  }
}

function applyShape(object, shape) {
  const result = {
    kind: 'nurbs-curve',
    id: object.id,
    layerId: object.layerId ?? 'ly-1',
    degree: shape.degree,
    controlPoints: shape.controlPoints.map((point) => [point[0], point[1], point[2]]),
    knots: [...shape.knots],
    multiplicities: [...shape.multiplicities],
    periodic: shape.periodic,
    primitive: legacyPrimitiveOf(shape, object.kind),
  }
  if (shape.weights !== undefined) result.weights = [...shape.weights]
  if (object.style !== undefined) result.style = object.style
  return result
}

function convertLegacyCurve(object, points) {
  let shape
  switch (object.kind) {
    case 'line': {
      const start = pointOf(object.start, points)
      const end = pointOf(object.end, points)
      if (start !== undefined && end !== undefined) shape = lineToNurbs(start, end)
      break
    }
    case 'polyline': {
      const vertices = (Array.isArray(object.points) ? object.points : []).map((value) =>
        pointOf(value, points),
      )
      if (vertices.every((point) => point !== undefined)) {
        shape = polylineToNurbs(vertices, object.closed === true)
      }
      break
    }
    case 'circle': {
      const center = pointOf(object.center, points)
      if (center !== undefined && isVec3(object.normal)) {
        shape = circleToNurbs(center, object.normal, object.radius)
      }
      break
    }
    case 'arc': {
      const start = pointOf(object.start, points)
      const through = pointOf(object.through, points)
      const end = pointOf(object.end, points)
      if (start !== undefined && through !== undefined && end !== undefined) {
        const parameters = arcParameters(start, through, end)
        if (parameters !== undefined) {
          shape = arcToNurbs(
            parameters.center,
            parameters.normal,
            parameters.radius,
            parameters.startAngle,
            parameters.endAngle,
          )
        }
      }
      break
    }
    case 'ellipse': {
      const center = pointOf(object.center, points)
      if (center !== undefined && isVec3(object.normal)) {
        shape = ellipseToNurbs(
          center,
          object.normal,
          object.majorRadius,
          object.minorRadius,
          Number.isFinite(object.rotation) ? object.rotation : 0,
        )
      }
      break
    }
    case 'spline': {
      const fitPoints = (Array.isArray(object.fitPoints) ? object.fitPoints : []).map((value) =>
        pointOf(value, points),
      )
      if (fitPoints.every((point) => point !== undefined)) {
        shape = splineToNurbs(fitPoints, object.closed === true)
      }
      break
    }
    default:
      return object
  }
  if (shape === undefined) {
    // 退化夹具：保留一条空的 nurbs-curve，让被测函数走“坏文档”分支。
    return {
      kind: 'nurbs-curve',
      id: object.id,
      layerId: object.layerId ?? 'ly-1',
      degree: 1,
      controlPoints: [],
      knots: [],
      multiplicities: [],
      periodic: false,
      ...(object.style === undefined ? {} : { style: object.style }),
    }
  }
  return applyShape(object, shape)
}

/** 把一组对象里的旧曲线 kind 转成 nurbs-curve（幂等；字符串/其它对象原样）。 */
export function normalizeLegacyObjects(objects) {
  if (!Array.isArray(objects)) return objects
  const points = new Map()
  for (const object of objects) {
    if (object?.kind === 'point' && isVec3(object.point) && typeof object.id === 'string') {
      points.set(object.id, vec3(object.point))
    }
  }
  return objects.map((object) => {
    if (object === null || typeof object !== 'object') return object
    if (LEGACY_CURVE_KINDS.has(object.kind)) return convertLegacyCurve(object, points)
    // 块定义内嵌几何：测试里是对象数组，递归转换。
    if (object.kind === 'block-definition' && Array.isArray(object.objects)) {
      return { ...object, objects: normalizeLegacyObjects(object.objects) }
    }
    return object
  })
}

/** 整份文档：只转 `objects`，其它字段原样。 */
export function normalizeLegacyDocument(document) {
  if (document === null || typeof document !== 'object' || !Array.isArray(document.objects)) {
    return document
  }
  return { ...document, objects: normalizeLegacyObjects(document.objects) }
}
