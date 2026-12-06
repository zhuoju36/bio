/**
 * 曲线编辑的纯几何（P298）：文档曲线 → 等分点 / 交点参数 / 分段 / 延伸。
 *
 * 定位：**不 import three、不碰 DOM、不发请求**。内核能精确做的（圆/弧/椭圆/
 * 样条/NURBS/trimmed/offset 的等分、求交、投影）一律走 `geo-curve-session.js`；
 * 本文件只补内核没有精确直线/折线曲线的部分：
 *
 *  - line/polyline 的等分（按弧长，解析计算，结果精确到浮点）；
 *  - line/polyline 之间的线段求交（3D 最近点 + 容差，共面线段精确）；
 *  - line/polyline 的打分段（直接生成 line/polyline 字面坐标，不再引用源曲线）；
 *  - 延伸用的直线/圆弧与边界（直线/折线/圆/弧）求交。
 *
 * 失败一律是 `{ok:false, message}`，不抛异常：坏文档只让这一条命令失败，不能
 * 让整片视口空白。
 */

import { GEO_KERNEL_CURVE_KINDS, findObject, sampleCurveObject } from './geo-model.js'
import { curveCreateSpec, curvePrimitive } from './geo-curve-primitive.js'
import {
  curveShapeEndpoints,
  curveShapeIsClosed,
  curveShapeOf,
  curveShapeSubRange,
  joinCurveShapes,
  splitCurveShape,
  typedCurveCreateSpec,
} from './geo-typed-curve.js'

/** 文档容差兜底（米）；与 bio-geo 的默认容差同量级。 */
const FALLBACK_TOLERANCE = 1e-6
const TWO_PI = Math.PI * 2

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteVec3(value) {
  return (
    Array.isArray(value) &&
    value.length >= 3 &&
    value.slice(0, 3).every((entry) => Number.isFinite(entry))
  )
}

function vec3(value) {
  return [value[0], value[1], value[2]]
}

function subtract(a, b) {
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

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function lengthOf(a) {
  return Math.hypot(a[0], a[1], a[2])
}

function distance(a, b) {
  return lengthOf(subtract(a, b))
}

function normalize(a) {
  const total = lengthOf(a)
  if (!(total > 1e-12)) return undefined
  return scale(a, 1 / total)
}

/** 坐标按 1e-6 取整（与交点/点对象同一口径），并去掉 -0。 */
function roundPoint(point) {
  return point.map((value) => {
    const rounded = Math.round(value * 1e6) / 1e6
    return rounded === 0 ? 0 : rounded
  })
}

/** 曲线是否由内核精确表示（曲线统一后所有 nurbs/trimmed/offset 都是）。 */
export function isKernelCurveObject(object) {
  return isRecord(object) && GEO_KERNEL_CURVE_KINDS.includes(object.kind)
}

/** 曲线是否开放（有端点、可以打断/延伸）：闭合对象直接拒绝。 */
export function isClosedCurveObject(object) {
  const typedShape = curveShapeOf(object)
  if (typedShape !== undefined && typedShape.kind !== 'nurbs-curve') {
    return curveShapeIsClosed(typedShape)
  }
  if (!isRecord(object) || object.kind !== 'nurbs-curve') return false
  if (object.periodic === true) return true
  const primitive = curvePrimitive(object)
  if (primitive === undefined) return false
  if (primitive.kind === 'circle' || primitive.kind === 'ellipse') return true
  if (primitive.kind === 'polyline' || primitive.kind === 'spline') return primitive.closed === true
  return false
}

/** 曲线是否可用“解析线段”路径处理：提示为 line/polyline。 */
export function isAnalyticCurveObject(object) {
  const typedShape = curveShapeOf(object)
  if (typedShape !== undefined && typedShape.kind !== 'nurbs-curve') {
    return typedShape.kind === 'line' || typedShape.kind === 'polyline'
  }
  const primitive = curvePrimitive(object)
  return primitive !== undefined && (primitive.kind === 'line' || primitive.kind === 'polyline')
}

/**
 * line/polyline 提示的折线顶点（闭合回边由 `closed` 表达）。
 *
 * @returns {{ok:true, points:number[][], closed:boolean} | {ok:false, message:string}}
 */
export function flatPolylineOf(document, object) {
  const typedShape = curveShapeOf(object)
  if (typedShape !== undefined && typedShape.kind !== 'nurbs-curve') {
    if (typedShape.kind === 'line') {
      return { ok: true, points: [typedShape.start, typedShape.end], closed: false }
    }
    if (typedShape.kind === 'polyline') {
      return {
        ok: true,
        points: typedShape.vertices.map((point) => [...point]),
        closed: typedShape.closed === true,
      }
    }
    return { ok: false, message: `曲线 ${object?.id ?? '?'} 不是直线/折线。` }
  }
  if (!isAnalyticCurveObject(object)) {
    return { ok: false, message: `曲线 ${object?.id ?? '?'} 不是直线/折线。` }
  }
  const sampled = sampleCurveObject(document, object)
  const points = Array.isArray(sampled?.points) ? sampled.points : []
  const vertices = points.filter((point) => isFiniteVec3(point)).map(vec3)
  if (vertices.length < 2) {
    return { ok: false, message: `曲线 ${object.id} 的坐标不完整，无法计算。` }
  }
  const primitive = curvePrimitive(object)
  if (primitive.kind === 'line' && vertices.length !== 2) {
    return { ok: false, message: `直线 ${object.id} 的端点数异常（${vertices.length}）。` }
  }
  return { ok: true, points: vertices, closed: primitive.kind === 'polyline' && primitive.closed === true }
}

/**
 * 圆/圆弧的参数区间 → 字面三点弧 payload。
 *
 * 圆与弧都能用「三个点」精确表示子区间，因此修剪/打断时不必生成引用源曲线的
 * `trimmed-curve`（那样同一条事务里删不掉源）。`intervals` 的 from/to 是
 * **整条曲线**的归一化参数（弧按 sweep 线性归一，圆按整圈归一）。
 *
 * @returns {{ok:true, payloads:object[]} | {ok:false, message:string}}
 */
export function arcPiecesForIntervals(document, object, intervals) {
  const primitive = curvePrimitive(object)
  if (primitive === undefined || (primitive.kind !== 'arc' && primitive.kind !== 'circle')) {
    return { ok: false, message: `曲线 ${object.id} 不是圆/圆弧。` }
  }
  const startAngle0 = primitive.kind === 'arc' ? primitive.startAngle : 0
  const fullSweep = primitive.kind === 'arc'
    ? positiveSweep(primitive.startAngle, primitive.endAngle)
    : TWO_PI
  if (!(primitive.radius > 0) || primitive.normal.length < 3) {
    return { ok: false, message: `曲线 ${object.id} 的圆/弧几何无效，不能生成弧段。` }
  }
  const payloads = []
  for (const interval of Array.isArray(intervals) ? intervals : []) {
    if (!Array.isArray(interval)) continue
    const from = Number(interval[0])
    const to = Number(interval[1])
    if (!Number.isFinite(from) || !Number.isFinite(to) || !(to > from + 1e-12)) continue
    const sweep = (to - from) * fullSweep
    if (!(sweep > 1e-12)) continue
    if (sweep >= TWO_PI - 1e-9) {
      return { ok: false, message: '一个区间接完整圈：请改用整条圆/弧，不要用弧段。' }
    }
    const payload = curveCreateSpec({
      kind: 'arc',
      center: vec3(primitive.center),
      normal: vec3(primitive.normal),
      radius: primitive.radius,
      startAngle: startAngle0 + from * fullSweep,
      endAngle: startAngle0 + from * fullSweep + sweep,
    })
    if (payload === undefined) return { ok: false, message: '弧段提示构造失败。' }
    payloads.push(payload)
  }
  if (payloads.length === 0) return { ok: false, message: '没有可写入的弧段。' }
  return { ok: true, payloads }
}

/** 折线总长与累计弧长（`cumulative[0] = 0`，长度 = points.length）。 */
export function polylineArcLengths(points, closed) {
  const cumulative = [0]
  for (let index = 1; index < points.length; index += 1) {
    cumulative.push(cumulative[index - 1] + distance(points[index - 1], points[index]))
  }
  if (closed === true && points.length >= 3) {
    cumulative.push(cumulative[points.length - 1] + distance(points[points.length - 1], points[0]))
  }
  return cumulative
}

/** 折线上按弧长取点；`s` 超出范围时夹到两端。 */
export function pointAtArcLength(points, cumulative, distanceAlong) {
  const total = cumulative[cumulative.length - 1]
  if (!(total > 0)) return points[0] === undefined ? undefined : [...points[0]]
  const target = Math.min(total, Math.max(0, distanceAlong))
  const closed = cumulative.length === points.length + 1
  const segments = points.length - 1 + (closed ? 1 : 0)
  for (let index = 0; index < segments; index += 1) {
    const start = points[index]
    const end = points[(index + 1) % points.length]
    const from = cumulative[index]
    const to = cumulative[index + 1]
    if (target > to + 1e-12 && index < segments - 1) continue
    const span = to - from
    if (!(span > 0)) return [...start]
    const t = Math.min(1, Math.max(0, (target - from) / span))
    return add(start, scale(subtract(end, start), t))
  }
  return [...points[points.length - 1]]
}

/**
 * line/polyline 的解析等分（内核没有精确直线/折线曲线）。
 *
 * 参数归一化口径与内核一致：按弧长 `s / total`，所以等分点参数就是
 * `i/N` / `k*d/total`。闭合折线的接缝只出现一次，不重复建点。
 *
 * @returns {{ok:true, division:object} | {ok:false, message:string}}
 */
export function analyticDivision(document, object, request) {
  const flat = flatPolylineOf(document, object)
  if (flat.ok !== true) return flat
  if (request === null || typeof request !== 'object') {
    return { ok: false, message: '等分需要 {segments} 或 {distance} 之一。' }
  }
  const hasSegments = request.segments !== undefined
  const hasDistance = request.distance !== undefined
  if (hasSegments === hasDistance) {
    return { ok: false, message: 'segments 与 distance 必须且只能给一个。' }
  }
  const { points, closed } = flat
  const cumulative = polylineArcLengths(points, closed)
  const total = cumulative[cumulative.length - 1]
  if (!(total > 0)) {
    return { ok: false, message: `曲线 ${object.id} 长度为 0，不能等分。` }
  }
  const divisionPoints = []
  const pushAtArc = (value) => {
    if (!(value > 1e-9 && value < total - 1e-9)) return
    const point = pointAtArcLength(points, cumulative, value)
    if (point === undefined) return
    const parameter = Math.min(1, Math.max(0, value / total))
    const key = parameter.toPrecision(12)
    if (divisionPoints.some((entry) => entry.key === key)) return
    divisionPoints.push({ key, point: roundPoint(point), parameter })
  }
  let segments
  let remainder = 0
  if (hasSegments) {
    segments = request.segments
    if (!Number.isInteger(segments) || segments < 2) {
      return { ok: false, message: 'segments 必须是 ≥2 的整数。' }
    }
    if (closed === true) {
      // 闭合折线：N 段 → N 个等分点（接缝算一个，不重复首点）。
      for (let index = 0; index < segments; index += 1) {
        const point = pointAtArcLength(points, cumulative, (total * index) / segments)
        if (point === undefined) continue
        divisionPoints.push({
          key: String(index),
          point: roundPoint(point),
          parameter: index / segments,
        })
      }
    } else {
      for (let index = 1; index < segments; index += 1) {
        const point = pointAtArcLength(points, cumulative, (total * index) / segments)
        if (point === undefined) continue
        divisionPoints.push({
          key: String(index),
          point: roundPoint(point),
          parameter: index / segments,
        })
      }
    }
  } else {
    const spacing = request.distance
    if (!(Number.isFinite(spacing) && spacing > 0)) {
      return { ok: false, message: 'distance 必须是 >0 的有限数（米）。' }
    }
    const full = Math.floor(total / spacing + 1e-9)
    for (let index = 1; index <= full; index += 1) {
      pushAtArc(index * spacing)
    }
    remainder = total - full * spacing
    if (remainder < spacing * 1e-9 || remainder > spacing * (1 - 1e-9)) remainder = 0
    segments = full
  }
  divisionPoints.sort((left, right) => left.parameter - right.parameter)
  return {
    ok: true,
    division: {
      points: divisionPoints.map((entry) => ({ point: entry.point, parameter: entry.parameter })),
      segments,
      length: total,
      remainder: Math.max(0, remainder),
      closed,
    },
  }
}

/** 等分点 → 批量 point 创建 spec（同位置去重，坐标为 1e-6 取整）。 */
export function divisionPointPayloads(division) {
  const points = Array.isArray(division?.points) ? division.points : []
  const payloads = []
  const seen = new Set()
  for (const entry of points) {
    if (!isFiniteVec3(entry?.point)) continue
    const point = roundPoint(vec3(entry.point))
    const key = point.join(',')
    if (seen.has(key)) continue
    seen.add(key)
    payloads.push({ kind: 'point', point })
  }
  return payloads
}

/**
 * 点 → line/polyline 上的最近点与归一化参数。
 *
 * 直线用投影夹到 [0,1]；折线逐段投影取最近段（闭合折线含回边）。参数按累计
 * 弧长归一，与内核 projection 的口径一致。
 *
 * @returns {{ok:true, point:number[], parameter:number, distance:number} |
 *   {ok:false, message:string}}
 */
export function nearestOnAnalyticCurve(document, object, target) {
  if (!isFiniteVec3(target)) return { ok: false, message: '需要一个三维坐标 [x,y,z]。' }
  const flat = flatPolylineOf(document, object)
  if (flat.ok !== true) return flat
  const { points, closed } = flat
  const cumulative = polylineArcLengths(points, closed)
  const total = cumulative[cumulative.length - 1]
  const segments = points.length - 1 + (closed ? 1 : 0)
  let best = null
  for (let index = 0; index < segments; index += 1) {
    const start = points[index]
    const end = points[(index + 1) % points.length]
    const direction = subtract(end, start)
    const segmentLengthSq = dot(direction, direction)
    const t =
      segmentLengthSq > 0
        ? Math.min(1, Math.max(0, dot(subtract(target, start), direction) / segmentLengthSq))
        : 0
    const point = add(start, scale(direction, t))
    const gap = distance(target, point)
    if (best === null || gap < best.distance) {
      const along = cumulative[index] + t * (cumulative[index + 1] - cumulative[index])
      best = {
        point,
        distance: gap,
        parameter: total > 0 ? Math.min(1, Math.max(0, along / total)) : 0,
      }
    }
  }
  if (best === null) return { ok: false, message: `曲线 ${object.id} 没有可投影的线段。` }
  return { ok: true, ...best }
}

/* ─────────────────────────── 求交（解析） ─────────────────────────── */

/**
 * 两条线段的最近点对（3D）。
 *
 * 共面线段用参数方程解 s/t；平行时没有唯一交点，返回 `parallel:true` 让调用方
 * 报“重合/平行，交集不是有限点集”。距离超过容差视为不相交。
 *
 * @returns {{point:number[], s:number, t:number, distance:number, parallel:boolean}}
 */
export function segmentSegmentClosest(startA, endA, startB, endB) {
  const u = subtract(endA, startA)
  const v = subtract(endB, startB)
  const w = subtract(startA, startB)
  const a = dot(u, u)
  const b = dot(u, v)
  const c = dot(v, v)
  const d = dot(u, w)
  const e = dot(v, w)
  const denominator = a * c - b * b
  if (!(a > 1e-18) || !(c > 1e-18)) {
    return { point: [...startA], s: 0, t: 0, distance: distance(startA, startB), parallel: true }
  }
  let s
  let t
  if (Math.abs(denominator) <= 1e-12 * a * c) {
    // 平行：取 A 起点在 B 上的投影，仅用于报距离。
    s = 0
    t = Math.min(1, Math.max(0, e / c))
  } else {
    s = (b * e - c * d) / denominator
    t = (a * e - b * d) / denominator
  }
  s = Math.min(1, Math.max(0, s))
  t = Math.min(1, Math.max(0, t))
  const pointA = add(startA, scale(u, s))
  const pointB = add(startB, scale(v, t))
  return {
    point: scale(add(pointA, pointB), 0.5),
    s,
    t,
    distance: distance(pointA, pointB),
    parallel: Math.abs(denominator) <= 1e-12 * a * c,
  }
}

function segmentsOfFlat(flat) {
  const { points, closed } = flat
  const cumulative = polylineArcLengths(points, closed)
  const total = cumulative[cumulative.length - 1]
  const segments = points.length - 1 + (closed ? 1 : 0)
  const rows = []
  for (let index = 0; index < segments; index += 1) {
    rows.push({
      start: points[index],
      end: points[(index + 1) % points.length],
      startParameter: total > 0 ? cumulative[index] / total : 0,
      endParameter: total > 0 ? cumulative[index + 1] / total : 0,
    })
  }
  return rows
}

/**
 * 解析曲线 → 内核可建的“直线段”列表（2 点样条，OCCT 上是精确直线）。
 *
 * 参数是**整条曲线**的归一化弧长参数：`startParameter`/`endParameter` 与
 * `nearestOnAnalyticCurve` 的 `parameter` 同口径，混合求交时用它映射回目标曲线。
 *
 * 闭合折线包含回边（最后一段的 `endParameter` 回到 1）。
 *
 * @returns {{ok:true, segments:object[]} | {ok:false, message:string}}
 */
export function analyticSegmentsOf(document, object) {
  if (!isAnalyticCurveObject(object)) {
    return { ok: false, message: `曲线 ${object?.id ?? '?'} 不是直线/折线。` }
  }
  const flat = flatPolylineOf(document, object)
  if (flat.ok !== true) return flat
  const cumulative = polylineArcLengths(flat.points, flat.closed)
  const total = cumulative[cumulative.length - 1]
  if (!(total > 0)) return { ok: false, message: `曲线 ${object.id} 长度为 0。` }
  const segments = []
  const count = flat.points.length - 1 + (flat.closed ? 1 : 0)
  for (let index = 0; index < count; index += 1) {
    const start = flat.points[index]
    const end = flat.points[(index + 1) % flat.points.length]
    segments.push({
      spec: curveCreateSpec({ kind: 'line', start: [...start], end: [...end] }),
      startParameter: cumulative[index] / total,
      endParameter: cumulative[index + 1] / total,
    })
  }
  return { ok: true, segments }
}

/**
 * 按“要保留的区间集合”直接生成段 payload（修剪用）。
 *
 * 与 `splitCurvePayloads` 的区别：这里只产出 kept 区间，不先切全部再过滤，
 * 因此闭合曲线（圆/椭圆）也能修剪成一段不跨接缝的区间；跨接缝的保留集合
 * 会拆成 [0,b] 与 [a,1] 两段写入（几何正确，接缝处多一个分段对象）。
 *
 * - 内核曲线：`trimmed-curve` 区间；
 * - line/polyline（开放）：line/polyline 字面坐标；
 * - 闭合折线：明确拒绝（跨接缝无法用单个 polyline 表示，不做近似）。
 *
 * @returns {{ok:true, payloads:object[]} | {ok:false, message:string}}
 */
export function piecesForIntervals(document, object, intervals) {
  if (!isRecord(object)) return { ok: false, message: '缺少目标曲线。' }
  const list = Array.isArray(intervals)
    ? intervals.filter(
        (interval) =>
          Array.isArray(interval) &&
          Number.isFinite(interval[0]) &&
          Number.isFinite(interval[1]) &&
          interval[1] > interval[0] + 1e-12,
      )
    : []
  if (list.length === 0) return { ok: false, message: '修剪后没有保留段。' }
  if (list.some((interval) => interval[0] <= 1e-9 && interval[1] >= 1 - 1e-9)) {
    return { ok: false, message: '修剪后保留整条曲线（没有可移除的段）。' }
  }
  // R4：类型化曲线直接按子区间产出同类型 shape（弧仍是弧、椭圆仍是椭圆）。
  const typedShape = curveShapeOf(object)
  if (typedShape !== undefined && typedShape.kind !== 'nurbs-curve') {
    const payloads = []
    for (const [from, to] of list) {
      const piece = curveShapeSubRange(typedShape, from, to)
      if (piece === undefined) {
        return { ok: false, message: '修剪区间超出曲线范围。' }
      }
      const spec = typedCurveCreateSpec(piece)
      if (spec === undefined) return { ok: false, message: '修剪段构造失败。' }
      payloads.push(spec)
    }
    if (payloads.length === 0) return { ok: false, message: '修剪后没有可写入的段。' }
    return { ok: true, payloads }
  }
  if (isAnalyticCurveObject(object)) {
    const flat = flatPolylineOf(document, object)
    if (flat.ok !== true) return flat
    if (flat.closed === true) {
      return {
        ok: false,
        message: '闭合折线不能按区间修剪（会跨接缝）；请改用直线段或开放折线。',
      }
    }
    const cumulative = polylineArcLengths(flat.points, false)
    const total = cumulative[cumulative.length - 1]
    const payloads = []
    for (const [from, to] of list) {
      const startPoint = pointAtArcLength(flat.points, cumulative, total * from)
      const endPoint = pointAtArcLength(flat.points, cumulative, total * to)
      if (startPoint === undefined || endPoint === undefined) {
        return { ok: false, message: '区间端点落在曲线之外。' }
      }
      if (curvePrimitive(object)?.kind === 'line') {
        payloads.push(
          curveCreateSpec({ kind: 'line', start: roundPoint(startPoint), end: roundPoint(endPoint) }),
        )
        continue
      }
      const vertices = [roundPoint(startPoint)]
      for (let vertex = 1; vertex < flat.points.length - 1; vertex += 1) {
        const parameter = total > 0 ? cumulative[vertex] / total : 0
        if (parameter > from + 1e-12 && parameter < to - 1e-12) {
          vertices.push(roundPoint(flat.points[vertex]))
        }
      }
      vertices.push(roundPoint(endPoint))
      const ordered = vertices.filter(
        (point, position) => position === 0 || distance(point, vertices[position - 1]) > 1e-9,
      )
      if (ordered.length < 2) continue
      payloads.push(curveCreateSpec({ kind: 'polyline', vertices: ordered, closed: false }))
    }
    if (payloads.length === 0) return { ok: false, message: '修剪后没有可写入的段。' }
    return { ok: true, payloads }
  }
  if (curvePrimitive(object)?.kind === 'circle' || curvePrimitive(object)?.kind === 'arc') {
    return arcPiecesForIntervals(document, object, list)
  }
  if (!isKernelCurveObject(object)) {
    return { ok: false, message: `曲线 ${object.id} 是 ${object.kind}，不能修剪。` }
  }
  const payloads = list.map(([from, to]) => ({
    kind: 'trimmed-curve',
    source: object.id,
    start: from,
    end: to,
  }))
  return { ok: true, payloads }
}

/**
 * line/polyline 之间的精确（线段级）求交。
 *
 * 交点按 A 的参数升序；同位置按 1e-6 去重。参数换算成**整条曲线**的归一化
 * 弧长参数（不是“第几段”）。
 *
 * @returns {{ok:true, intersections:object[]} | {ok:false, message:string}}
 */
export function analyticIntersections(document, objectA, objectB) {
  if (!isAnalyticCurveObject(objectA) || !isAnalyticCurveObject(objectB)) {
    return { ok: false, message: '解析求交只处理直线/折线；内核曲线请走曲线会话。' }
  }
  if (objectA.id === objectB.id) {
    return { ok: false, message: '不能对同一条曲线求交。' }
  }
  const flatA = flatPolylineOf(document, objectA)
  if (flatA.ok !== true) return flatA
  const flatB = flatPolylineOf(document, objectB)
  if (flatB.ok !== true) return flatB
  const tolerance = Number.isFinite(document?.tolerance) ? document.tolerance : FALLBACK_TOLERANCE
  const rows = []
  const seen = new Set()
  for (const segmentA of segmentsOfFlat(flatA)) {
    for (const segmentB of segmentsOfFlat(flatB)) {
      const closest = segmentSegmentClosest(
        segmentA.start,
        segmentA.end,
        segmentB.start,
        segmentB.end,
      )
      if (closest.parallel || closest.distance > tolerance) continue
      const parameterA =
        segmentA.startParameter +
        closest.s * (segmentA.endParameter - segmentA.startParameter)
      const parameterB =
        segmentB.startParameter +
        closest.t * (segmentB.endParameter - segmentB.startParameter)
      const key = roundPoint(closest.point).join(',')
      if (seen.has(key)) continue
      seen.add(key)
      rows.push({
        point: roundPoint(closest.point),
        parameterA: Math.min(1, Math.max(0, parameterA)),
        parameterB: Math.min(1, Math.max(0, parameterB)),
        separation: closest.distance,
      })
    }
  }
  rows.sort((left, right) => left.parameterA - right.parameterA)
  return { ok: true, intersections: rows }
}

/* ─────────────────────────── 打断 / 修剪分段 ─────────────────────────── */

/**
 * 按归一化参数把曲线切成若干段要写入文档的 payload。
 *
 * - 内核曲线：生成 `trimmed-curve` 区间（源曲线保留）；
 * - line/polyline：生成新的 line/polyline 字面坐标（源曲线由调用方删除）。
 *
 * `boundaries` 必须严格升序、落在 (0,1)；函数自动补 0/1。开放曲线才有意义：
 * 闭合曲线跨接缝的段用 trimmed-curve 表示不了，调用方应先拒绝。
 *
 * @returns {{ok:true, payloads:object[], intervals:number[][]} |
 *   {ok:false, message:string}}
 */
export function splitCurvePayloads(document, object, boundaries) {
  if (!isRecord(object)) return { ok: false, message: '缺少要打断的曲线。' }
  const values = Array.isArray(boundaries)
    ? boundaries.filter((value) => Number.isFinite(value) && value > 0 && value < 1)
    : []
  const unique = [...new Set(values)].sort((left, right) => left - right)
  const stops = [0, ...unique, 1]
  if (unique.length === 0) {
    return { ok: false, message: '至少需要 1 个内部分割点（切 2 段）。' }
  }
  // R4：类型化曲线按参数拆分后保持每段类型（整圆切成两条弧，椭圆弧仍是椭圆）。
  const typedShape = curveShapeOf(object)
  if (typedShape !== undefined && typedShape.kind !== 'nurbs-curve') {
    const split = splitCurveShape(typedShape, unique)
    if (split.ok !== true) return { ok: false, message: split.message }
    const payloads = []
    for (const shape of split.shapes) {
      const spec = typedCurveCreateSpec(shape)
      if (spec === undefined) return { ok: false, message: '拆分后的段构造失败。' }
      payloads.push(spec)
    }
    const intervals = stops.slice(0, -1).map((from, index) => [from, stops[index + 1]])
    return { ok: true, payloads, intervals }
  }
  if (isAnalyticCurveObject(object)) {
    const flat = flatPolylineOf(document, object)
    if (flat.ok !== true) return flat
    if (flat.closed === true) {
      return {
        ok: false,
        message: '闭合折线不能按点打断（会跨接缝）；请改用修剪并点选要保留的段。',
      }
    }
    const cumulative = polylineArcLengths(flat.points, false)
    const total = cumulative[cumulative.length - 1]
    const payloads = []
    const intervals = []
    for (let index = 0; index < stops.length - 1; index += 1) {
      const from = stops[index]
      const to = stops[index + 1]
      if (!(to > from + 1e-12)) continue
      const startPoint = pointAtArcLength(flat.points, cumulative, total * from)
      const endPoint = pointAtArcLength(flat.points, cumulative, total * to)
      if (startPoint === undefined || endPoint === undefined) {
        return { ok: false, message: '分割点落在曲线之外，无法生成段。' }
      }
      if (curvePrimitive(object)?.kind === 'line') {
        payloads.push(
          curveCreateSpec({ kind: 'line', start: roundPoint(startPoint), end: roundPoint(endPoint) }),
        )
      } else {
        const vertices = [roundPoint(startPoint)]
        for (let vertex = 1; vertex < flat.points.length - 1; vertex += 1) {
          const parameter = total > 0 ? cumulative[vertex] / total : 0
          if (parameter > from + 1e-12 && parameter < to - 1e-12) {
            vertices.push(roundPoint(flat.points[vertex]))
          }
        }
        vertices.push(roundPoint(endPoint))
        const ordered = vertices.filter(
          (point, position) => position === 0 || distance(point, vertices[position - 1]) > 1e-9,
        )
        if (ordered.length < 2) continue
        payloads.push(curveCreateSpec({ kind: 'polyline', vertices: ordered, closed: false }))
      }
      intervals.push([from, to])
    }
    return { ok: true, payloads, intervals }
  }
  if (curvePrimitive(object)?.kind === 'arc') {
    const built = arcPiecesForIntervals(
      document,
      object,
      stops.slice(0, -1).map((from, index) => [from, stops[index + 1]]),
    )
    if (built.ok !== true) return built
    return {
      ok: true,
      payloads: built.payloads,
      intervals: stops.slice(0, -1).map((from, index) => [from, stops[index + 1]]),
    }
  }
  if (!isKernelCurveObject(object)) {
    return { ok: false, message: `曲线 ${object.id} 是 ${object.kind}，不能打断。` }
  }
  if (isClosedCurveObject(object)) {
    return {
      ok: false,
      message: '闭合曲线不能按点打断（会跨接缝）；请改用修剪并点选要保留的段。',
    }
  }
  const payloads = []
  const intervals = []
  for (let index = 0; index < stops.length - 1; index += 1) {
    const from = stops[index]
    const to = stops[index + 1]
    if (!(to > from + 1e-12)) continue
    payloads.push({ kind: 'trimmed-curve', source: object.id, start: from, end: to })
    intervals.push([from, to])
  }
  return { ok: true, payloads, intervals }
}

/**
 * 修剪区间规划：给定切点参数与点击参数，返回要移除的区间与保留区间。
 *
 * 目标曲线按 `[0,1]` 被切点分成若干区间；点击点落在哪个区间就移除哪个区间，
 * 其余区间原样保留（“保留未点选段”）。允许多次点击（多段移除）。
 *
 * @param {number[]} cuts 切点参数（升序，去重，落在 (0,1)）
 * @param {number[]} picks 点击点参数
 * @returns {{ok:true, removed:number[][], kept:number[][]} |
 *   {ok:false, message:string}}
 */
export function trimIntervals(cuts, picks) {
  const cutList = Array.isArray(cuts)
    ? [...new Set(cuts.filter((value) => Number.isFinite(value) && value > 1e-9 && value < 1 - 1e-9))].sort(
        (left, right) => left - right,
      )
    : []
  if (cutList.length === 0) {
    return { ok: false, message: '目标曲线与切割边没有交点，无法修剪。' }
  }
  const pickList = Array.isArray(picks)
    ? picks.filter((value) => Number.isFinite(value) && value >= 0 && value <= 1)
    : []
  if (pickList.length === 0) {
    return { ok: false, message: '先点选要移除的目标段。' }
  }
  const stops = [0, ...cutList, 1]
  const removed = []
  for (const pick of pickList) {
    for (let index = 0; index < stops.length - 1; index += 1) {
      const from = stops[index]
      const to = stops[index + 1]
      if (pick > from - 1e-12 && pick < to + 1e-12) {
        const already = removed.some((entry) => entry[0] === from && entry[1] === to)
        if (!already) removed.push([from, to])
        break
      }
    }
  }
  if (removed.length === 0) {
    return { ok: false, message: '点击位置不在目标曲线的可用区间内。' }
  }
  const kept = []
  for (let index = 0; index < stops.length - 1; index += 1) {
    const from = stops[index]
    const to = stops[index + 1]
    if (removed.some((entry) => entry[0] === from && entry[1] === to)) continue
    kept.push([from, to])
  }
  return { ok: true, removed, kept }
}

/* ─────────────────────────── 延伸（解析） ─────────────────────────── */

/** 无限直线与线段求交：返回交点与沿直线的 `t`（起点 0、方向 1）。 */
export function infiniteLineSegmentIntersection(start, direction, segStart, segEnd) {
  const segDirection = subtract(segEnd, segStart)
  const w = subtract(start, segStart)
  const a = dot(direction, direction)
  const b = dot(direction, segDirection)
  const c = dot(segDirection, segDirection)
  const d = dot(direction, w)
  const e = dot(segDirection, w)
  const denominator = a * c - b * b
  if (Math.abs(denominator) <= 1e-12 * a * c) return null
  const t = (b * e - c * d) / denominator
  const u = (a * e - b * d) / denominator
  if (u < -1e-9 || u > 1 + 1e-9) return null
  return { point: add(start, scale(direction, t)), t }
}

/** 直线与圆（3D，圆在 `normal` 平面上）求交；返回有理参数 t 的交点。 */
export function infiniteLineCircleIntersections(start, direction, center, normal, radius) {
  const unitNormal = normalize(normal)
  const unitDirection = normalize(direction)
  if (unitNormal === undefined || unitDirection === undefined) return []
  // 把直线投影到圆平面（延伸曲线与边界都在同一平面时，方向本身已在平面内）。
  const planeDirection = normalize(
    subtract(unitDirection, scale(unitNormal, dot(unitDirection, unitNormal))),
  )
  if (planeDirection === undefined) return []
  // 圆心到直线的最近点 = start + planeDirection · dot(center − start, planeDirection)。
  const toCenter = subtract(center, start)
  const along = dot(toCenter, planeDirection)
  const base = add(start, scale(planeDirection, along))
  const perpendicular = subtract(center, base)
  const discriminant = radius * radius - dot(perpendicular, perpendicular)
  if (discriminant < -1e-9) return []
  const root = Math.sqrt(Math.max(0, discriminant))
  const rows = []
  for (const sign of [-1, 1]) {
    const point = add(base, scale(planeDirection, sign * root))
    // 沿**原直线方向**的有符号距离：调用方据此筛“向外延伸”。
    const t = dot(subtract(point, start), unitDirection)
    rows.push({ point, t })
  }
  return rows
}

/** 两圆（同一平面）求交：返回 0–2 个交点。 */
export function circleCircleIntersections(centerA, normalA, radiusA, centerB, normalB, radiusB) {
  const normal = normalize(normalA)
  const otherNormal = normalize(normalB)
  if (normal === undefined || otherNormal === undefined) return []
  if (Math.abs(Math.abs(dot(normal, otherNormal)) - 1) > 1e-6) {
    // 不共面：交集不是有限点集（或只在一点相切，交给内核/不猜）。
    return []
  }
  const delta = subtract(centerB, centerA)
  const centerDistance = lengthOf(delta)
  if (!(centerDistance > 1e-12)) return []
  if (centerDistance > radiusA + radiusB + 1e-9) return []
  if (centerDistance < Math.abs(radiusA - radiusB) - 1e-9) return []
  const a = (radiusA * radiusA - radiusB * radiusB + centerDistance * centerDistance) /
    (2 * centerDistance)
  const heightSq = radiusA * radiusA - a * a
  if (heightSq < -1e-9) return []
  const direction = scale(delta, 1 / centerDistance)
  const base = add(centerA, scale(direction, a))
  const height = Math.sqrt(Math.max(0, heightSq))
  const perpendicular = normalize(cross(normal, direction))
  if (perpendicular === undefined) return []
  if (height <= 1e-9) return [{ point: base }]
  return [
    { point: add(base, scale(perpendicular, height)) },
    { point: add(base, scale(perpendicular, -height)) },
  ]
}

/**
 * 延伸规划：目标 open line/polyline/arc 的某一端延伸到与边界曲线的最近交点。
 *
 * 口径：
 *  - 直线：把端点沿该直线向外无限延伸，取**沿延伸方向 t > 端点**的最近交点；
 *  - 折线：只延伸首/末段所在直线，交点落在该直线上后把端点替换成交点；
 *  - 圆弧：沿同一圆向外（角度增量最小）延伸，生成新的三点弧（起点/经过点/终点）；
 *  - 边界支持 line/polyline/arc/circle（解析求交），样条/NURBS/椭圆边界显式拒绝。
 *
 * `end` 是 `'start' | 'end'`；返回 `{ok:true, payload, extension}`，payload 是
 * 更新目标曲线的字面坐标字段（不含 id/layer），由调用方走 update。
 *
 * @returns {{ok:true, fields:object, point:number[], extension:number} |
 *   {ok:false, message:string}}
 */
export function extendPlan(document, object, end, boundaries) {
  if (!isRecord(object)) return { ok: false, message: '缺少要延伸的曲线。' }
  const primitive = curvePrimitive(object)
  if (primitive === undefined || (primitive.kind !== 'line' && primitive.kind !== 'polyline')) {
    const name =
      primitive === undefined
        ? object.kind
        : primitive.kind === 'arc'
          ? '圆弧'
          : primitive.kind === 'circle' || primitive.kind === 'ellipse'
            ? '闭合曲线'
            : '样条/NURBS 曲线'
    return {
      ok: false,
      message: `${name}不支持延伸：客户端不构造 NURBS，本期只支持直线/折线的精确延伸（弧延伸会改变极点排布，需内核重建）。`,
    }
  }
  if (primitive.kind === 'polyline' && primitive.closed === true) {
    return { ok: false, message: '闭合折线没有端点，不能延伸。' }
  }
  const boundaryList = Array.isArray(boundaries) ? boundaries.filter(isRecord) : []
  if (boundaryList.length === 0) {
    return { ok: false, message: '先选择至少 1 条边界曲线。' }
  }
  for (const boundary of boundaryList) {
    const boundaryPrimitive = curvePrimitive(boundary)
    if (
      boundaryPrimitive === undefined ||
      !['line', 'polyline', 'arc', 'circle'].includes(boundaryPrimitive.kind)
    ) {
      return {
        ok: false,
        message:
          `边界 ${boundary.id} 的提示不是直线/折线/圆/弧：延伸只支持这四种边界；` +
          '样条/椭圆/自由 NURBS 没有精确解析交点，不做近似。',
      }
    }
  }

  const flat = flatPolylineOf(document, object)
  if (flat.ok !== true) return flat
  const points = flat.points.map((point) => [...point])
  if (points.length < 2) return { ok: false, message: `曲线 ${object.id} 的坐标不完整。` }
  // 延伸端点：开放线取首/末；折线同样取首/末。更新的是 NURBS 极点（degree 1
  // 时极点就是顶点），HTTP update 的白名单接受 controlPoints。
  const controlPoints = points.map(roundPoint)
  if (end === 'start') {
    const direction = normalize(subtract(controlPoints[0], controlPoints[1]))
    if (direction === undefined) return { ok: false, message: '曲线首段长度为 0，不能延伸。' }
    const hit = nearestForwardHit(controlPoints[0], direction, boundaryList, document)
    if (hit === null) return { ok: false, message: `曲线 ${object.id} 起点方向与边界没有交点。` }
    controlPoints[0] = roundPoint(hit.point)
    return {
      ok: true,
      fields: { controlPoints },
      point: roundPoint(hit.point),
      extension: hit.along,
    }
  }
  const direction = normalize(
    subtract(controlPoints[controlPoints.length - 1], controlPoints[controlPoints.length - 2]),
  )
  if (direction === undefined) return { ok: false, message: '曲线末段长度为 0，不能延伸。' }
  const hit = nearestForwardHit(
    controlPoints[controlPoints.length - 1],
    direction,
    boundaryList,
    document,
  )
  if (hit === null) return { ok: false, message: `曲线 ${object.id} 终点方向与边界没有交点。` }
  controlPoints[controlPoints.length - 1] = roundPoint(hit.point)
  return {
    ok: true,
    fields: { controlPoints },
    point: roundPoint(hit.point),
    extension: hit.along,
  }
}

/** 沿 `origin + t*forward`（t > 0）与边界求交，取最近命中。 */
function nearestForwardHit(origin, forward, boundaries, document) {
  let best = null
  for (const boundary of boundaries) {
    for (const hit of forwardHitsAgainstBoundary(document, boundary, origin, forward)) {
      if (!(hit.t > 1e-9)) continue
      if (best === null || hit.t < best.along) {
        best = { point: hit.point, along: hit.t }
      }
    }
  }
  return best
}

function forwardHitsAgainstBoundary(document, boundary, origin, forward) {
  const rows = []
  const primitive = curvePrimitive(boundary)
  if (primitive === undefined) return rows
  if (primitive.kind === 'line' || primitive.kind === 'polyline') {
    const flat = flatPolylineOf(document, boundary)
    if (flat.ok !== true) return rows
    const segments = flat.points.length - 1 + (flat.closed ? 1 : 0)
    for (let index = 0; index < segments; index += 1) {
      const start = flat.points[index]
      const end = flat.points[(index + 1) % flat.points.length]
      const hit = infiniteLineSegmentIntersection(origin, forward, start, end)
      if (hit !== null) rows.push(hit)
    }
    return rows
  }
  if (primitive.kind === 'circle' || primitive.kind === 'arc') {
    const center = pointField(primitive.center)
    const normal = normalField(primitive.normal)
    if (center === undefined || normal === undefined || !(primitive.radius > 0)) return rows
    for (const hit of infiniteLineCircleIntersections(
      origin,
      forward,
      center,
      normal,
      primitive.radius,
    )) {
      if (primitive.kind === 'arc') {
        const geometry = arcGeometrySafe(document, boundary)
        if (geometry === undefined) continue
        const basis = planeBasisOf(geometry.normal)
        const vector = subtract(hit.point, geometry.center)
        const angle = Math.atan2(dot(vector, basis.v), dot(vector, basis.u))
        const offset = normalizeAngle(angle - geometry.startAngle)
        if (offset > geometry.sweep + 1e-9) continue
      }
      rows.push({ point: hit.point, t: hit.t })
    }
    return rows
  }
  return rows
}

/** arcGeometry 的薄封装：未导入成功/坏数据返回 undefined，不抛。 */
function arcGeometrySafe(document, object) {
  const primitive = curvePrimitive(object)
  if (primitive === undefined || primitive.kind !== 'arc') return undefined
  const center = pointField(primitive.center)
  const normal = normalField(primitive.normal)
  if (center === undefined || normal === undefined || !(primitive.radius > 0)) return undefined
  const sweep = positiveSweep(primitive.startAngle, primitive.endAngle)
  return {
    center,
    radius: primitive.radius,
    normal,
    startAngle: primitive.startAngle,
    sweep,
  }
}

/** 与 geo-model `arcGeometry` 同一算法（复制成纯 3D 版本，避免依赖文档解析细节）。 */
function arcGeometryFromPoints(start, through, end) {
  const ab = subtract(through, start)
  const ac = subtract(end, start)
  const rawNormal = cross(ab, ac)
  const rawLength = lengthOf(rawNormal)
  if (!(rawLength > 1e-12)) return undefined
  const abLengthSq = dot(ab, ab)
  const acLengthSq = dot(ac, ac)
  const denominator = 2 * rawLength * rawLength
  const offset = scale(
    add(scale(cross(rawNormal, ab), acLengthSq), scale(cross(ac, rawNormal), abLengthSq)),
    1 / denominator,
  )
  const center = add(start, offset)
  const radius = lengthOf(offset)
  if (!(radius > 1e-12)) return undefined
  const unitNormal = scale(rawNormal, 1 / rawLength)
  const startVector = subtract(start, center)
  const throughVector = subtract(through, center)
  const endVector = subtract(end, center)
  for (const candidate of [unitNormal, scale(unitNormal, -1)]) {
    const basis = planeBasisOf(candidate)
    const startAngle = Math.atan2(dot(startVector, basis.v), dot(startVector, basis.u))
    const throughAngle = Math.atan2(dot(throughVector, basis.v), dot(throughVector, basis.u))
    const endAngle = Math.atan2(dot(endVector, basis.v), dot(endVector, basis.u))
    const sweep = normalizeAngle(endAngle - startAngle)
    const throughOffset = normalizeAngle(throughAngle - startAngle)
    if (sweep > 0 && throughOffset > 0 && throughOffset < sweep) {
      return { center, radius, normal: candidate, startAngle, sweep }
    }
  }
  return undefined
}

/** 与 geo-model `planeBasis` 同一口径。 */
function planeBasisOf(normal) {
  const n = normalize(normal)
  if (n === undefined) return { u: [1, 0, 0], v: [0, 1, 0] }
  const reference = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]
  const u = normalize(cross(reference, n)) ?? [1, 0, 0]
  const v = cross(n, u)
  return { u, v }
}

function pointOnCircle(center, basis, radius, angle) {
  return add(
    center,
    add(scale(basis.u, radius * Math.cos(angle)), scale(basis.v, radius * Math.sin(angle))),
  )
}

function projectBoundaryHitsOntoCircle(document, boundary, geometry) {
  const rows = []
  const primitive = curvePrimitive(boundary)
  if (primitive === undefined) return rows
  if (primitive.kind === 'line' || primitive.kind === 'polyline') {
    const flat = flatPolylineOf(document, boundary)
    if (flat.ok !== true) return rows
    const segments = flat.points.length - 1 + (flat.closed ? 1 : 0)
    for (let index = 0; index < segments; index += 1) {
      const start = flat.points[index]
      const end = flat.points[(index + 1) % flat.points.length]
      const segmentDirection = subtract(end, start)
      for (const circleHit of infiniteLineCircleIntersections(
        start,
        segmentDirection,
        geometry.center,
        geometry.normal,
        geometry.radius,
      )) {
        const segmentLengthSq = dot(segmentDirection, segmentDirection)
        if (!(segmentLengthSq > 0)) continue
        const t = dot(subtract(circleHit.point, start), segmentDirection) / segmentLengthSq
        if (t < -1e-9 || t > 1 + 1e-9) continue
        rows.push({ point: circleHit.point, angle: angleOnCircle(geometry, circleHit.point) })
      }
    }
    return rows
  }
  if (primitive.kind === 'circle' || primitive.kind === 'arc') {
    const center = pointField(primitive.center)
    const normal = normalField(primitive.normal)
    if (center === undefined || normal === undefined || !(primitive.radius > 0)) return rows
    for (const hit of circleCircleIntersections(
      geometry.center,
      geometry.normal,
      geometry.radius,
      center,
      normal,
      primitive.radius,
    )) {
      if (primitive.kind === 'arc') {
        const other = arcGeometrySafe(document, boundary)
        if (other === undefined) continue
        const basis = planeBasisOf(other.normal)
        const vector = subtract(hit.point, other.center)
        const angle = Math.atan2(dot(vector, basis.v), dot(vector, basis.u))
        const offset = normalizeAngle(angle - other.startAngle)
        if (offset > other.sweep + 1e-9) continue
      }
      rows.push({ point: hit.point, angle: angleOnCircle(geometry, hit.point) })
    }
    return rows
  }
  return rows
}

function angleOnCircle(geometry, point) {
  const basis = planeBasisOf(geometry.normal)
  const vector = subtract(point, geometry.center)
  return Math.atan2(dot(vector, basis.v), dot(vector, basis.u))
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

/** 把角度差规约到 (0, 2π)：用于“向外”延伸的最小正向增量。 */
function normalizeAngleSmall(angle) {
  const wrapped = angle % TWO_PI
  return wrapped < 0 ? wrapped + TWO_PI : wrapped
}

function pointField(value) {
  if (isFiniteVec3(value)) return vec3(value)
  return undefined
}

function normalField(value) {
  if (isFiniteVec3(value) && lengthOf(value) > 1e-12) return vec3(value)
  return undefined
}

/**
 * 三点弧采样（预览用）：返回 `segments + 1` 个有序点。
 *
 * 与 geo-model 的弧采样同一算法；坏三点（共线）返回空数组，调用方跳过预览。
 */
export function arcSamplePoints(start, through, end, segments = 48) {
  const geometry = arcGeometryFromPoints(start, through, end)
  if (geometry === undefined) return []
  const count = Number.isInteger(segments) && segments >= 2 ? segments : 48
  const basis = planeBasisOf(geometry.normal)
  const points = []
  for (let index = 0; index <= count; index += 1) {
    const angle = geometry.startAngle + (geometry.sweep * index) / count
    points.push(pointOnCircle(geometry.center, basis, geometry.radius, angle))
  }
  return points
}

/**
 * 判断一条曲线的“端部”拾取：点更靠近哪个端点（line/polyline/arc）。
 *
 * @returns {'start'|'end'|null}
 */
export function nearestCurveEnd(document, object, point) {
  if (!isFiniteVec3(point)) return null
  const primitive = curvePrimitive(object)
  if (primitive === undefined) return null
  let ends
  if (primitive.kind === 'line') {
    ends = [primitive.start, primitive.end]
  } else if (primitive.kind === 'polyline') {
    if (primitive.closed === true) return null
    ends = [primitive.vertices[0], primitive.vertices[primitive.vertices.length - 1]]
  } else if (primitive.kind === 'arc') {
    const geometry = arcGeometrySafe(document, object)
    if (geometry === undefined) return null
    const basis = planeBasisOf(geometry.normal)
    ends = [
      pointOnCircle(geometry.center, basis, geometry.radius, geometry.startAngle),
      pointOnCircle(geometry.center, basis, geometry.radius, geometry.startAngle + geometry.sweep),
    ]
  } else {
    return null
  }
  const first = distance(point, ends[0])
  const second = distance(point, ends[1])
  return first <= second ? 'start' : 'end'
}

/** 查找文档对象；找不到时返回 undefined（与 geo-model 同口径）。 */
export function findCurveObject(document, id) {
  return findObject(document, id)
}


/* ─────────────────── 类型化曲线连接（R4） ─────────────────── */

/**
 * 类型化曲线连接（同端点、容差 1e-6）→ 一条 `polycurve`，每段保留自己的类型。
 *
 * 与 `joinPolylines`（只产一条 `polyline`、要求全部是直线/折线）不同：这里
 * 允许直线/折线/圆弧/椭圆弧混合，自动排序与翻转方向；闭合链返回 closed。
 *
 * @returns {{ok:true, shape:object, order:number[], reversed:boolean[]} |
 *   {ok:false, message:string}}
 */
export function joinTypedCurves(document, objects) {
  if (!Array.isArray(objects) || objects.length < 2) {
    return { ok: false, message: '连接至少需要 2 条曲线。' }
  }
  const shapes = []
  for (const object of objects) {
    const shape = curveShapeOf(object)
    if (shape === undefined || shape.kind === 'nurbs-curve') {
      return {
        ok: false,
        message: `对象 ${object?.id ?? '?'} 不是类型化初等/复合曲线；NURBS 连接请用极点方式。`,
      }
    }
    shapes.push(shape)
  }
  const tolerance = Number.isFinite(document?.tolerance) ? document.tolerance : FALLBACK_TOLERANCE
  return joinCurveShapes(shapes, tolerance)
}

/**
 * 连接 → 脚本事务：先 create 一条 polycurve，再 delete 源对象（一条 undo）。
 *
 * 与 `buildJoinScriptActions` 同一顺序：失败时整段回滚，不会出现“源删了、
 * 结果没建”的半成品。
 */
export function buildTypedJoinScriptActions(joined, sourceIds) {
  if (!isRecord(joined) || joined.ok !== true || !isRecord(joined.shape)) {
    return { ok: false, message: '连接结果无效；未写入文档。' }
  }
  const spec = typedCurveCreateSpec(joined.shape)
  if (spec === undefined) return { ok: false, message: '连接结果无法转成创建请求；未写入文档。' }
  if (!Array.isArray(sourceIds) || sourceIds.length < 2) {
    return { ok: false, message: '连接至少需要 2 条源对象；未写入文档。' }
  }
  const ids = []
  for (const id of sourceIds) {
    if (typeof id !== 'string' || id === '') {
      return { ok: false, message: '连接源对象 id 不合法；未写入文档。' }
    }
    if (!ids.includes(id)) ids.push(id)
  }
  if (ids.length < 2) {
    return { ok: false, message: '连接至少需要 2 条不同的源对象；未写入文档。' }
  }
  return {
    ok: true,
    actions: [{ op: 'create', objects: [spec] }, { op: 'delete', ids }],
  }
}
