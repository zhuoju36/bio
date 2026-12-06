/**
 * 类型化曲线（R4）的**纯几何层**：把 R2 文档 v6 的六种曲线
 * （line / arc / ellipse / polyline / polycurve / nurbs-curve）统一成
 *
 *  - 采样折线（显示/拾取/包围盒）；
 *  - 解析长度（线/弧/椭圆数值积分/折线/复合曲线）、闭合判定；
 *  - 仿射变换（移动/旋转/等比缩放/镜像保持类型；非等比缩放 arc/ellipse
 *    显式降级为 NURBS 并给出 warning，与块炸开同一口径）；
 *  - 参数编辑 / 拆分 / 修剪 / 连接 / 反转 / 偏移；
 *  - 类型化创建 payload（客户端只发几何，id/图层/计数器由服务端分配）。
 *
 * 设计口径（与 `bio-geo` 的 `curve-access.ts` / ADR-0061 对齐）：
 *  - 角度是弧度、绕 `normal` 逆时针为正；整圆/整椭圆是 `[0, 2π]`；
 *  - `arc.xAxis` 缺省 = `planeBasis(normal).u`；`ellipse.xAxis` 是长轴方向；
 *  - 这里是**独立 JS 实现**，不 import TS 包：cad3d 客户端在浏览器里直接跑，
 *    不能依赖 Node 的类型剥离；数值口径与 `bio-geo` 逐函数对齐，单测对拍。
 *  - 坏数据一律返回 `undefined` / `null` / `{ok:false, message}`，不抛异常：
 *    一份坏文档只让一条曲线回退，不能让整片视口空白。
 */

/** 文档 v6 的六种曲线 kind（R2 契约，本文件只消费）。 */
export const TYPED_CURVE_KINDS = Object.freeze([
  'line',
  'arc',
  'ellipse',
  'polyline',
  'polycurve',
  'nurbs-curve',
])

/** 可做“保型”判断的初等/复合曲线（NURBS 自成一类）。 */
export const SHAPE_CURVE_KINDS = Object.freeze([
  'line',
  'arc',
  'ellipse',
  'polyline',
  'polycurve',
])

export const TWO_PI = Math.PI * 2
const HALF_PI = Math.PI / 2
/** 整圆/整椭圆判定：与 bio-geo `FULL_TURN_EPSILON` 同量级。 */
const FULL_TURN_EPSILON = 1e-9
const FALLBACK_TOLERANCE = 1e-6
const DEFAULT_SEGMENTS = 64
const MIN_ARC_SEGMENTS = 8

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function isVec3(value) {
  return (
    Array.isArray(value) &&
    value.length >= 3 &&
    isFiniteNumber(value[0]) &&
    isFiniteNumber(value[1]) &&
    isFiniteNumber(value[2])
  )
}

function copyVec(value) {
  return [value[0], value[1], value[2]]
}

function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function subtract(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function scaleVec(vector, factor) {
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

function distanceOf(a, b) {
  return lengthOf(subtract(a, b))
}

function normalizeVec(vector) {
  const total = lengthOf(vector)
  if (!(total > 1e-12)) return undefined
  return scaleVec(vector, 1 / total)
}

/** 与 `geo-model.planeBasis` / `bio-geo.planeBasis` 完全一致。 */
export function planeBasisOf(normal) {
  const n = normalizeVec(isVec3(normal) ? normal : [0, 0, 1])
  if (n === undefined) return { u: [1, 0, 0], v: [0, 1, 0] }
  const reference = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]
  const u = normalizeVec(cross(reference, n)) ?? [1, 0, 0]
  return { u, v: cross(n, u) }
}

/** 正扫角 (0, 2π]：与 `bio-geo.positiveSweep` 同口径。 */
export function positiveSweep(startAngle, endAngle) {
  const raw = endAngle - startAngle
  // 与 bio-geo 同口径：整圈差值的浮点噪声不能把圆判成极短弧。
  if (raw >= TWO_PI - 1e-9) return TWO_PI
  const sweep = raw % TWO_PI
  return sweep <= 0 ? sweep + TWO_PI : sweep
}

/** 把角度归一到 [0, 2π)。 */
export function normalizeAngle(angle) {
  const wrapped = angle % TWO_PI
  return wrapped < 0 ? wrapped + TWO_PI : wrapped
}

/** 是否整圆/整椭圆。 */
export function isFullTurnSweep(startAngle, endAngle) {
  return Math.abs(positiveSweep(startAngle, endAngle) - TWO_PI) <= FULL_TURN_EPSILON
}

/* ─────────────────────────── 形状读取 / 校验 ─────────────────────────── */

/** 是否是本模块认识的曲线 kind。 */
export function isTypedCurveKind(kind) {
  return TYPED_CURVE_KINDS.includes(kind)
}

/**
 * 文档对象 → 纯几何 shape（去掉 id/layerId/style）。只读、深拷贝。
 *
 * 文档对象本身就是 `identity & shape`，因此这里只按 kind 校验并挑字段；
 * 非法返回 undefined，调用方回退到采样为空而不是抛异常。
 */
export function curveShapeOf(object) {
  if (!isRecord(object)) return undefined
  switch (object.kind) {
    case 'line':
      if (!isVec3(object.start) || !isVec3(object.end)) return undefined
      if (distanceOf(object.start, object.end) <= 1e-12) return undefined
      return { kind: 'line', start: copyVec(object.start), end: copyVec(object.end) }
    case 'arc': {
      if (!isVec3(object.center) || !isVec3(object.normal)) return undefined
      if (!isFiniteNumber(object.radius) || !(object.radius > 0)) return undefined
      if (!isFiniteNumber(object.startAngle) || !isFiniteNumber(object.endAngle)) return undefined
      const shape = {
        kind: 'arc',
        center: copyVec(object.center),
        normal: copyVec(object.normal),
        radius: object.radius,
        startAngle: object.startAngle,
        endAngle: object.endAngle,
      }
      if (isVec3(object.xAxis)) shape.xAxis = copyVec(object.xAxis)
      return shape
    }
    case 'ellipse':
      if (!isVec3(object.center) || !isVec3(object.normal) || !isVec3(object.xAxis)) {
        return undefined
      }
      if (!isFiniteNumber(object.majorRadius) || !isFiniteNumber(object.minorRadius)) {
        return undefined
      }
      if (!(object.majorRadius > 0) || !(object.minorRadius > 0)) return undefined
      if (!isFiniteNumber(object.startAngle) || !isFiniteNumber(object.endAngle)) return undefined
      return {
        kind: 'ellipse',
        center: copyVec(object.center),
        normal: copyVec(object.normal),
        xAxis: copyVec(object.xAxis),
        majorRadius: object.majorRadius,
        minorRadius: object.minorRadius,
        startAngle: object.startAngle,
        endAngle: object.endAngle,
      }
    case 'polyline':
      if (!Array.isArray(object.vertices) || !object.vertices.every(isVec3)) return undefined
      if (object.vertices.length < 2) return undefined
      return {
        kind: 'polyline',
        vertices: object.vertices.map(copyVec),
        closed: object.closed === true,
      }
    case 'polycurve': {
      if (!Array.isArray(object.segments) || object.segments.length === 0) return undefined
      const segments = []
      for (const segment of object.segments) {
        const shape = curveShapeOf(segment)
        if (shape === undefined || shape.kind === 'polycurve') return undefined
        segments.push(shape)
      }
      const shape = {
        kind: 'polycurve',
        segments,
        continuity: object.continuity === 'g1' ? 'g1' : 'g0',
        closed: object.closed === true,
      }
      if (Array.isArray(object.segmentDomains)) {
        shape.segmentDomains = object.segmentDomains
          .filter((entry) => Array.isArray(entry) && isFiniteNumber(entry[0]) && isFiniteNumber(entry[1]))
          .map((entry) => [entry[0], entry[1]])
      }
      return shape
    }
    case 'nurbs-curve': {
      if (!isFiniteNumber(object.degree) || object.degree < 1) return undefined
      if (!Array.isArray(object.controlPoints) || !object.controlPoints.every(isVec3)) {
        return undefined
      }
      if (object.controlPoints.length < 2) return undefined
      if (!Array.isArray(object.knots) || !Array.isArray(object.multiplicities)) return undefined
      if (!object.knots.every(isFiniteNumber) || !object.multiplicities.every(isFiniteNumber)) {
        return undefined
      }
      const shape = {
        kind: 'nurbs-curve',
        degree: object.degree,
        controlPoints: object.controlPoints.map(copyVec),
        knots: object.knots.map((value) => value),
        multiplicities: object.multiplicities.map((value) => value),
        periodic: object.periodic === true,
      }
      if (Array.isArray(object.weights)) {
        if (!object.weights.every((value) => isFiniteNumber(value) && value > 0)) return undefined
        shape.weights = object.weights.map((value) => value)
      }
      return shape
    }
    default:
      return undefined
  }
}

/** 文档对象是否是类型化曲线（六种之一且几何可读）。 */
export function isTypedCurveObject(object) {
  return curveShapeOf(object) !== undefined
}

/* ─────────────────────────── 采样 / 长度 ─────────────────────────── */

function segmentCount(maxSegments, fallback) {
  if (!isFiniteNumber(maxSegments)) return fallback
  return Math.max(3, Math.floor(maxSegments))
}

/** 椭圆/圆弧上的点：中心 + a·cos t·x + b·sin t·y（x/y 是长短轴方向）。 */
function pointOnConic(center, xAxis, yAxis, majorRadius, minorRadius, angle) {
  return add(
    center,
    add(
      scaleVec(xAxis, majorRadius * Math.cos(angle)),
      scaleVec(yAxis, minorRadius * Math.sin(angle)),
    ),
  )
}

/** 圆弧/椭圆的平面基：xAxis 显式优先，缺省用 planeBasis(normal).u。 */
function conicBasis(shape) {
  const normal = normalizeVec(shape.normal)
  if (normal === undefined) return undefined
  const basis = planeBasisOf(normal)
  let xAxis
  let yAxis
  if (isVec3(shape.xAxis)) {
    xAxis = normalizeVec(shape.xAxis)
    if (xAxis === undefined) return undefined
    // 去掉 xAxis 在法向上的分量，保证与 normal 正交（文档校验也会拒绝非正交）。
    const projected = subtract(xAxis, scaleVec(normal, dot(xAxis, normal)))
    xAxis = normalizeVec(projected) ?? xAxis
    yAxis = cross(normal, xAxis)
  } else {
    xAxis = basis.u
    yAxis = basis.v
  }
  return { normal, xAxis, yAxis }
}

/** 圆弧采样：整圆闭合、含首尾点（与旧 circle 采样一致）。 */
function sampleArcShape(shape, maxSegments) {
  const empty = { points: [], closed: false }
  const basis = conicBasis(shape)
  if (basis === undefined || !(shape.radius > 0)) return empty
  const sweep = positiveSweep(shape.startAngle, shape.endAngle)
  const full = isFullTurnSweep(shape.startAngle, shape.endAngle)
  const defaultSegments = full
    ? DEFAULT_SEGMENTS
    : Math.max(MIN_ARC_SEGMENTS, Math.ceil((sweep / TWO_PI) * DEFAULT_SEGMENTS))
  const segments = segmentCount(maxSegments, defaultSegments)
  const points = []
  // 整圆采样含重复首点（画闭合环直接首尾相连）；单段弧按 sweep 分配段数。
  const count = full ? segments : Math.max(1, segments)
  for (let index = 0; index <= count; index += 1) {
    const t = index / count
    const angle = full ? TWO_PI * t : shape.startAngle + sweep * t
    points.push(
      pointOnConic(shape.center, basis.xAxis, basis.yAxis, shape.radius, shape.radius, angle),
    )
  }
  return { points, closed: full }
}

/** 椭圆/椭圆弧采样。 */
function sampleEllipseShape(shape, maxSegments) {
  const empty = { points: [], closed: false }
  const basis = conicBasis(shape)
  if (basis === undefined) return empty
  if (!(shape.majorRadius > 0) || !(shape.minorRadius > 0)) return empty
  const sweep = positiveSweep(shape.startAngle, shape.endAngle)
  const full = isFullTurnSweep(shape.startAngle, shape.endAngle)
  const count = segmentCount(maxSegments, DEFAULT_SEGMENTS)
  const points = []
  for (let index = 0; index <= count; index += 1) {
    const t = index / count
    const angle = full ? TWO_PI * t : shape.startAngle + sweep * t
    points.push(
      pointOnConic(
        shape.center,
        basis.xAxis,
        basis.yAxis,
        shape.majorRadius,
        shape.minorRadius,
        angle,
      ),
    )
  }
  return { points, closed: full }
}

/** 折线采样：顶点即折线；闭合标记单独返回（不重复首点）。 */
function samplePolylineShape(shape) {
  return {
    points: shape.vertices.map(copyVec),
    closed: shape.closed === true,
  }
}

/** 复合曲线采样：逐段采样、去掉接点重复点，闭合由 `closed` 表达。 */
function samplePolycurveShape(shape, maxSegments) {
  const points = []
  for (const segment of shape.segments) {
    const sampled = sampleCurveShape(segment, maxSegments)
    if (sampled.points.length === 0) return { points: [], closed: false }
    for (const point of sampled.points) {
      const last = points[points.length - 1]
      if (last !== undefined && distanceOf(last, point) <= 1e-9) continue
      points.push(copyVec(point))
    }
  }
  if (shape.closed === true && points.length > 1) {
    const first = points[0]
    const last = points[points.length - 1]
    if (distanceOf(first, last) <= 1e-9) points.pop()
  }
  return { points, closed: shape.closed === true }
}

/** 自由 NURBS 采样（de Boor）；与 `geo-nurbs.js` 同口径的最小实现。 */
function sampleNurbsShape(shape, maxSegments) {
  const { degree, controlPoints, knots, multiplicities, periodic } = shape
  if (!Array.isArray(controlPoints) || controlPoints.length < 2) {
    return { points: [], closed: false }
  }
  const count = segmentCount(maxSegments, DEFAULT_SEGMENTS)
  const points = []
  const periodicFlag = periodic === true
  if (periodicFlag) {
    // 周期曲线：用钳制化后的开放曲线近似（与客户端既有显示口径一致）。
    const open = unperiodize(shape)
    if (open === undefined) return { points: [], closed: false }
    const sampled = sampleNurbsShape(open, maxSegments)
    return { points: sampled.points, closed: true }
  }
  const domainStart = knots[0]
  const domainEnd = knots[knots.length - 1]
  if (!isFiniteNumber(domainStart) || !isFiniteNumber(domainEnd) || !(domainEnd > domainStart)) {
    return { points: [], closed: false }
  }
  const weights = Array.isArray(shape.weights) ? shape.weights : undefined
  for (let index = 0; index <= count; index += 1) {
    const u = domainStart + ((domainEnd - domainStart) * index) / count
    const point = evaluateNurbsAt(degree, controlPoints, weights, knots, multiplicities, u)
    if (point === undefined) return { points: [], closed: false }
    points.push(point)
  }
  return { points, closed: false }
}

/**
 * 周期 NURBS → 钳制开放形式（Piegl & Tiller A5.1 的节点/极点扩展）。
 *
 * 复制首 `extra` 个极点、前后各补 `extra` 个周期节点；仅用于采样，不写回文档。
 */
function unperiodize(shape) {
  const { degree, controlPoints, knots, multiplicities } = shape
  if (knots.length !== multiplicities.length || knots.length < 2) return undefined
  const firstMultiplicity = multiplicities[0]
  const lastMultiplicity = multiplicities[multiplicities.length - 1]
  if (firstMultiplicity !== lastMultiplicity) return undefined
  if (!(firstMultiplicity >= 1 && firstMultiplicity <= degree)) return undefined
  let total = 0
  for (const multiplicity of multiplicities) total += multiplicity
  if (total - firstMultiplicity !== controlPoints.length) return undefined
  const firstKnot = knots[0]
  const lastKnot = knots[knots.length - 1]
  const period = lastKnot - firstKnot
  if (!(period > 0)) return undefined
  const extra = degree + 1 - firstMultiplicity
  if (extra < 1 || extra > knots.length - 1) return undefined

  const nextKnots = []
  for (let index = 0; index < extra; index += 1) {
    nextKnots.push(knots[knots.length - 1 - extra + index] - period)
  }
  nextKnots.push(...knots)
  for (let index = 0; index < extra; index += 1) nextKnots.push(knots[1 + index] + period)

  const nextMultiplicities = []
  for (let index = 0; index < extra; index += 1) nextMultiplicities.push(1)
  nextMultiplicities.push(...multiplicities)
  for (let index = 0; index < extra; index += 1) nextMultiplicities.push(1)

  const nextPoles = controlPoints.map(copyVec)
  const sourceWeights = Array.isArray(shape.weights) ? shape.weights : undefined
  const nextWeights = sourceWeights === undefined ? undefined : [...sourceWeights]
  for (let index = 0; index < extra; index += 1) {
    nextPoles.push(copyVec(controlPoints[index]))
    if (nextWeights !== undefined) nextWeights.push(sourceWeights[index])
  }
  return {
    kind: 'nurbs-curve',
    degree,
    controlPoints: nextPoles,
    ...(nextWeights === undefined ? {} : { weights: nextWeights }),
    knots: nextKnots,
    multiplicities: nextMultiplicities,
    periodic: false,
  }
}

/** 展开重数为“逐节点重复”的完整节点向量。 */
function fullKnotVector(knots, multiplicities) {
  const result = []
  for (let index = 0; index < knots.length; index += 1) {
    const count = Math.round(multiplicities[index])
    for (let repeat = 0; repeat < count; repeat += 1) result.push(knots[index])
  }
  return result
}

/** de Boor 求值（只支持钳制/周期展开后的开放形式）。 */
function evaluateNurbsAt(degree, controlPoints, weights, knots, multiplicities, u) {
  const vector = fullKnotVector(knots, multiplicities)
  const poleCount = controlPoints.length
  if (vector.length !== poleCount + degree + 1) return undefined
  const clamped = Math.min(vector[vector.length - 1], Math.max(vector[0], u))
  let span = poleCount - 1
  for (let index = degree; index < poleCount; index += 1) {
    if (clamped < vector[index + 1] || index === poleCount - 1) {
      span = index
      break
    }
  }
  const d = []
  for (let j = 0; j <= degree; j += 1) {
    const index = span - degree + j
    const point = controlPoints[index]
    const weight = weights === undefined ? 1 : weights[index]
    d.push([point[0] * weight, point[1] * weight, point[2] * weight, weight])
  }
  for (let r = 1; r <= degree; r += 1) {
    for (let j = degree; j >= r; j -= 1) {
      const index = span - degree + j
      const denominator = vector[index + degree + 1 - r] - vector[index]
      const alpha = denominator === 0 ? 0 : (clamped - vector[index]) / denominator
      for (let c = 0; c < 4; c += 1) {
        d[j][c] = (1 - alpha) * d[j - 1][c] + alpha * d[j][c]
      }
    }
  }
  const weight = d[degree][3]
  if (!(Math.abs(weight) > 1e-12)) return undefined
  return [d[degree][0] / weight, d[degree][1] / weight, d[degree][2] / weight]
}

/**
 * 曲线采样：返回折线与闭合标记。
 *
 * - line：两端点；polyline：顶点；
 * - arc/ellipse：按 sweep 分配段数，整圆/整椭圆 `closed:true` 且含重复首点；
 * - polycurve：逐段采样后拼接；
 * - nurbs-curve：de Boor 采样；periodic 用开放化近似并标记闭合。
 *
 * @param {object} shape
 * @param {number} [maxSegments]
 * @returns {{points:number[][], closed:boolean}}
 */
export function sampleCurveShape(shape, maxSegments) {
  if (!isRecord(shape)) return { points: [], closed: false }
  switch (shape.kind) {
    case 'line':
      if (!isVec3(shape.start) || !isVec3(shape.end)) return { points: [], closed: false }
      return { points: [copyVec(shape.start), copyVec(shape.end)], closed: false }
    case 'arc':
      return sampleArcShape(shape, maxSegments)
    case 'ellipse':
      return sampleEllipseShape(shape, maxSegments)
    case 'polyline':
      return samplePolylineShape(shape)
    case 'polycurve':
      return samplePolycurveShape(shape, maxSegments)
    case 'nurbs-curve':
      return sampleNurbsShape(shape, maxSegments)
    default:
      return { points: [], closed: false }
  }
}

/** 折线长度（可闭合）。 */
export function polylineLengthOf(points, closed = false) {
  let total = 0
  for (let index = 1; index < points.length; index += 1) {
    total += distanceOf(points[index - 1], points[index])
  }
  if (closed === true && points.length >= 3) {
    total += distanceOf(points[points.length - 1], points[0])
  }
  return total
}

/**
 * 椭圆周长（第二类完全椭圆积分的**数值积分**，复合 Simpson）。
 *
 * C = ∫₀^{2π} √(a²sin²t + b²cos²t) dt，取 1024 个等分区间；圆退化时走解析
 * 2πr。相对误差 < 1e-10（a/b ≤ 100），面板 3 位小数绰绰有余。
 */
export function ellipseCircumference(majorRadius, minorRadius) {
  const a = Math.abs(majorRadius)
  const b = Math.abs(minorRadius)
  if (!(a > 0) || !(b > 0)) return undefined
  if (Math.abs(a - b) <= 1e-12) return TWO_PI * a
  const intervals = 1024
  const step = TWO_PI / intervals
  let sum = 0
  for (let index = 0; index <= intervals; index += 1) {
    const t = step * index
    const value = Math.hypot(a * Math.sin(t), b * Math.cos(t))
    const weight = index === 0 || index === intervals ? 1 : index % 2 === 1 ? 4 : 2
    sum += weight * value
  }
  return (sum * step) / 3
}

/**
 * 曲线长度（m）。
 *
 * - line：两点距离；polyline：分段和（含闭合回边）；
 * - arc：半径 × 扫角；ellipse：椭圆积分；
 * - polycurve：各段长度和；
 * - nurbs-curve：采样折线近似（文档层没有精确弧长，同既有口径）。
 */
export function curveShapeLength(shape) {
  if (!isRecord(shape)) return undefined
  switch (shape.kind) {
    case 'line':
      return distanceOf(shape.start, shape.end)
    case 'arc':
      return shape.radius * positiveSweep(shape.startAngle, shape.endAngle)
    case 'ellipse': {
      const sweep = positiveSweep(shape.startAngle, shape.endAngle)
      const full = ellipseCircumference(shape.majorRadius, shape.minorRadius)
      if (full === undefined) return undefined
      return full * ((sweep / TWO_PI) % 1 === 0 ? 1 : sweep / TWO_PI)
    }
    case 'polyline':
      return polylineLengthOf(shape.vertices, shape.closed)
    case 'polycurve': {
      let total = 0
      for (const segment of shape.segments) {
        const value = curveShapeLength(segment)
        if (value === undefined) return undefined
        total += value
      }
      return total
    }
    case 'nurbs-curve': {
      const sampled = sampleCurveShape(shape)
      if (sampled.points.length < 2) return undefined
      return polylineLengthOf(sampled.points, false)
    }
    default:
      return undefined
  }
}

/** 曲线是否闭合（整圆/整椭圆/闭合折线/闭合复合曲线/首尾重合）。 */
export function curveShapeIsClosed(shape, tolerance = FALLBACK_TOLERANCE) {
  if (!isRecord(shape)) return false
  switch (shape.kind) {
    case 'line':
      return false
    case 'arc':
    case 'ellipse':
      return isFullTurnSweep(shape.startAngle, shape.endAngle)
    case 'polyline':
      return shape.closed === true
    case 'polycurve':
      return shape.closed === true
    case 'nurbs-curve': {
      if (shape.periodic === true) return true
      const sampled = sampleCurveShape(shape)
      if (sampled.points.length < 2) return false
      return distanceOf(sampled.points[0], sampled.points[sampled.points.length - 1]) <= tolerance
    }
    default:
      return false
  }
}

/** 包围盒（采样折线）；空采样返回 null。 */
export function curveShapeBounds(shape) {
  const sampled = sampleCurveShape(shape)
  if (sampled.points.length === 0) return null
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (const point of sampled.points) {
    if (point[0] < minX) minX = point[0]
    if (point[1] < minY) minY = point[1]
    if (point[2] < minZ) minZ = point[2]
    if (point[0] > maxX) maxX = point[0]
    if (point[1] > maxY) maxY = point[1]
    if (point[2] > maxZ) maxZ = point[2]
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
}

/* ─────────────────────────── 端点 / 反向 ─────────────────────────── */

/** 端点（开放曲线给 start/end；闭合曲线 `closed:true` 且两端相同）。 */
export function curveShapeEndpoints(shape) {
  if (!isRecord(shape)) return undefined
  if (shape.kind === 'line') return { start: copyVec(shape.start), end: copyVec(shape.end) }
  if (shape.kind === 'polyline') {
    const first = shape.vertices[0]
    const last = shape.vertices[shape.vertices.length - 1]
    if (first === undefined || last === undefined) return undefined
    return { start: copyVec(first), end: copyVec(last) }
  }
  if (shape.kind === 'polycurve') {
    const first = shape.segments[0]
    const last = shape.segments[shape.segments.length - 1]
    if (first === undefined || last === undefined) return undefined
    const head = curveShapeEndpoints(first)
    const tail = curveShapeEndpoints(last)
    if (head === undefined || tail === undefined) return undefined
    return { start: head.start, end: tail.end }
  }
  if (shape.kind === 'nurbs-curve') {
    const sampled = sampleCurveShape(shape)
    if (sampled.points.length < 2) return undefined
    return {
      start: copyVec(sampled.points[0]),
      end: copyVec(sampled.points[sampled.points.length - 1]),
    }
  }
  const basis = conicBasis(shape)
  if (basis === undefined) return undefined
  const major = shape.kind === 'arc' ? shape.radius : shape.majorRadius
  const minor = shape.kind === 'arc' ? shape.radius : shape.minorRadius
  return {
    start: pointOnConic(shape.center, basis.xAxis, basis.yAxis, major, minor, shape.startAngle),
    end: pointOnConic(shape.center, basis.xAxis, basis.yAxis, major, minor, shape.endAngle),
  }
}

/** 反向（保持类型）：线交换端点、折线倒序、弧/椭圆角度取负、复合曲线段倒序并逐段反向。 */
export function reverseCurveShape(shape) {
  if (!isRecord(shape)) return undefined
  switch (shape.kind) {
    case 'line':
      return { kind: 'line', start: copyVec(shape.end), end: copyVec(shape.start) }
    case 'polyline':
      return {
        kind: 'polyline',
        vertices: [...shape.vertices].reverse().map(copyVec),
        closed: shape.closed === true,
      }
    case 'arc': {
      // 翻法向后 planeBasis 会换成另一组基，必须显式保存原参考轴，
      // 否则“角度取负”的推导不成立（会画出镜像的另一条弧）。
      const xAxis = isVec3(shape.xAxis) ? copyVec(shape.xAxis) : planeBasisOf(shape.normal).u
      return {
        kind: 'arc',
        center: copyVec(shape.center),
        normal: scaleVec(shape.normal, -1),
        xAxis,
        radius: shape.radius,
        startAngle: -shape.endAngle,
        endAngle: -shape.startAngle,
      }
    }
    case 'ellipse': {
      return {
        kind: 'ellipse',
        center: copyVec(shape.center),
        normal: scaleVec(shape.normal, -1),
        xAxis: copyVec(shape.xAxis),
        majorRadius: shape.majorRadius,
        minorRadius: shape.minorRadius,
        startAngle: -shape.endAngle,
        endAngle: -shape.startAngle,
      }
    }
    case 'polycurve': {
      const segments = [...shape.segments].reverse().map((segment) => reverseCurveShape(segment))
      if (segments.some((segment) => segment === undefined)) return undefined
      return {
        kind: 'polycurve',
        segments,
        continuity: shape.continuity,
        closed: shape.closed === true,
      }
    }
    case 'nurbs-curve': {
      const k0 = shape.knots[0]
      const k1 = shape.knots[shape.knots.length - 1]
      const knots = shape.knots
        .slice()
        .reverse()
        .map((value) => k0 + k1 - value)
      const multiplicities = shape.multiplicities.slice().reverse()
      const reversed = {
        kind: 'nurbs-curve',
        degree: shape.degree,
        controlPoints: [...shape.controlPoints].reverse().map(copyVec),
        knots,
        multiplicities,
        periodic: shape.periodic === true,
      }
      if (Array.isArray(shape.weights)) reversed.weights = [...shape.weights].reverse()
      return reversed
    }
    default:
      return undefined
  }
}

/* ─────────────────────────── 仿射变换 / 降级 ─────────────────────────── */

/**
 * 构造变换描述。`mapPoint` 变换坐标、`mapVector` 变换方向（不平移），
 * `uniform` 表示缩放是否等比（move/rotate/mirror 恒为 true）。
 *
 * @returns {{point:Function, vector:Function, uniform:boolean, scale:number, warning?:string}}
 */
export function curveTransform(mapper) {
  return {
    point: typeof mapper?.mapPoint === 'function' ? mapper.mapPoint : (point) => copyVec(point),
    vector: typeof mapper?.mapVector === 'function' ? mapper.mapVector : (vector) => copyVec(vector),
    uniform: mapper?.uniform !== false,
    // 镜像（det<0）时法向取反向、角度不变：与 bio-geo 的镜像口径一致。
    reversed: mapper?.reversed === true,
    scale: isFiniteNumber(mapper?.scale) ? mapper.scale : 1,
  }
}

/**
 * 变换一条曲线 shape。
 *
 * 保型规则（与任务书一致）：
 *  - line / polyline / polycurve：任何仿射都保型（polycurve 逐段变换；
 *    段内 arc/ellipse 非等比时降级为 NURBS 段，整体仍是 polycurve）；
 *  - arc / ellipse：移动/旋转/镜像/等比缩放保型；
 *    非等比缩放**显式降级为 NURBS** 并给出 warning（与块炸开同一口径）；
 *  - nurbs-curve：始终 NURBS。
 *
 * @returns {{ok:true, shape:object, downgraded:boolean, warnings:string[]} |
 *   {ok:false, message:string}}
 */
export function transformCurveShape(shape, transform) {
  if (!isRecord(shape)) return { ok: false, message: '曲线形状无效，无法变换。' }
  const mapper = curveTransform(transform)
  const mapPoint = (point) => {
    const mapped = mapper.point(point)
    return isVec3(mapped) ? copyVec(mapped) : undefined
  }
  const mapVector = (vector) => {
    const mapped = mapper.vector(vector)
    return isVec3(mapped) ? mapped : undefined
  }
  switch (shape.kind) {
    case 'line': {
      const start = mapPoint(shape.start)
      const end = mapPoint(shape.end)
      if (start === undefined || end === undefined) {
        return { ok: false, message: '直线的端点无法变换。' }
      }
      return { ok: true, shape: { kind: 'line', start, end }, downgraded: false, warnings: [] }
    }
    case 'polyline': {
      const vertices = []
      for (const vertex of shape.vertices) {
        const mapped = mapPoint(vertex)
        if (mapped === undefined) return { ok: false, message: '折线顶点无法变换。' }
        vertices.push(mapped)
      }
      return {
        ok: true,
        shape: { kind: 'polyline', vertices, closed: shape.closed === true },
        downgraded: false,
        warnings: [],
      }
    }
    case 'arc':
    case 'ellipse': {
      if (!mapper.uniform) {
        const downgraded = curveShapeToNurbsShape(shape)
        if (downgraded === undefined) {
          return { ok: false, message: '非等比缩放时无法把圆弧/椭圆降级为 NURBS。' }
        }
        const nurbs = transformCurveShape(downgraded, transform)
        if (nurbs.ok !== true) return nurbs
        return {
          ok: true,
          shape: nurbs.shape,
          downgraded: true,
          warnings: [
            `${shape.kind === 'arc' ? '圆弧' : '椭圆'}在非等比缩放下不能保持类型，` +
              '已显式降级为 NURBS 曲线（原始 NURBS 极点精确变换）。',
          ],
        }
      }
      const center = mapPoint(shape.center)
      const normal = mapVector(shape.normal)
      const xAxisIn = isVec3(shape.xAxis) ? shape.xAxis : planeBasisOf(shape.normal).u
      const xAxis = mapVector(xAxisIn)
      if (center === undefined || normal === undefined || xAxis === undefined) {
        return { ok: false, message: '圆弧/椭圆的中心或轴向无法变换。' }
      }
      let unitNormal = normalizeVec(normal)
      const unitXAxis = normalizeVec(xAxis)
      if (unitNormal === undefined || unitXAxis === undefined) {
        return { ok: false, message: '圆弧/椭圆的法向或参考轴退化为零向量。' }
      }
      if (mapper.reversed) unitNormal = scaleVec(unitNormal, -1)
      const factor = Math.abs(mapper.scale)
      if (!(factor > 0)) return { ok: false, message: '缩放系数必须大于 0。' }
      if (shape.kind === 'arc') {
        return {
          ok: true,
          shape: {
            kind: 'arc',
            center,
            normal: unitNormal,
            xAxis: unitXAxis,
            radius: shape.radius * factor,
            startAngle: shape.startAngle,
            endAngle: shape.endAngle,
          },
          downgraded: false,
          warnings: [],
        }
      }
      const next = {
        kind: 'ellipse',
        center,
        normal: unitNormal,
        xAxis: unitXAxis,
        majorRadius: shape.majorRadius * factor,
        minorRadius: shape.minorRadius * factor,
        startAngle: shape.startAngle,
        endAngle: shape.endAngle,
      }
      // 等比缩放后长短轴关系不变；极端浮点误差下防止写反（校验器会拒绝）。
      if (next.minorRadius > next.majorRadius) {
        const swap = next.majorRadius
        next.majorRadius = next.minorRadius
        next.minorRadius = swap
        next.startAngle += HALF_PI
        next.endAngle += HALF_PI
      }
      return { ok: true, shape: next, downgraded: false, warnings: [] }
    }
    case 'polycurve': {
      const segments = []
      const warnings = []
      let downgraded = false
      for (const segment of shape.segments) {
        const result = transformCurveShape(segment, transform)
        if (result.ok !== true) return result
        segments.push(result.shape)
        if (result.downgraded) downgraded = true
        warnings.push(...result.warnings)
      }
      return {
        ok: true,
        shape: {
          kind: 'polycurve',
          segments,
          continuity: shape.continuity,
          closed: shape.closed === true,
        },
        downgraded,
        warnings,
      }
    }
    case 'nurbs-curve': {
      const controlPoints = []
      for (const pole of shape.controlPoints) {
        const mapped = mapPoint(pole)
        if (mapped === undefined) return { ok: false, message: 'NURBS 极点无法变换。' }
        controlPoints.push(mapped)
      }
      const next = {
        kind: 'nurbs-curve',
        degree: shape.degree,
        controlPoints,
        knots: shape.knots.map((value) => value),
        multiplicities: shape.multiplicities.map((value) => value),
        periodic: shape.periodic === true,
      }
      if (Array.isArray(shape.weights)) next.weights = shape.weights.map((value) => value)
      return { ok: true, shape: next, downgraded: false, warnings: [] }
    }
    default:
      return { ok: false, message: `未知曲线类型 ${String(shape.kind)}，无法变换。` }
  }
}

/* ─────────────────────────── 降级：类型化曲线 → NURBS ─────────────────────────── */

/** 线的 NURBS：1 次、2 极点、节点 [0,1]、重数 [2,2]。 */
function lineToNurbsShape(shape) {
  return {
    kind: 'nurbs-curve',
    degree: 1,
    controlPoints: [copyVec(shape.start), copyVec(shape.end)],
    knots: [0, 1],
    multiplicities: [2, 2],
    periodic: false,
  }
}

/** 折线的 NURBS：1 次、内部节点重数 2、clamped 端重数 2。 */
function polylineToNurbsShape(shape) {
  const vertices = shape.vertices.map(copyVec)
  if (shape.closed === true && vertices.length >= 3) vertices.push(copyVec(vertices[0]))
  const interior = []
  const multiplicities = [2]
  for (let index = 1; index < vertices.length; index += 1) {
    interior.push(index)
    multiplicities.push(2)
  }
  multiplicities.push(2)
  return {
    kind: 'nurbs-curve',
    degree: 1,
    controlPoints: vertices,
    knots: [0, ...interior, vertices.length - 1],
    multiplicities,
    periodic: false,
  }
}

/**
 * 圆弧/椭圆 → 有理二次 NURBS（精确）。
 *
 * 每段 ≤ 90°：P0/P2 是端点、P1 是两端切线的交点、权 [1, cos(half), 1]。
 * 椭圆是圆的仿射像，逐轴缩放后仍精确成立（同一组权）。
 */
function conicToNurbsShape(shape) {
  const basis = conicBasis(shape)
  if (basis === undefined) return undefined
  const major = shape.kind === 'arc' ? shape.radius : shape.majorRadius
  const minor = shape.kind === 'arc' ? shape.radius : shape.minorRadius
  const sweep = positiveSweep(shape.startAngle, shape.endAngle)
  if (!(major > 0) || !(minor > 0) || !(sweep > 0)) return undefined
  // 整圈/整椭圆：周期表示（4 段 90°、8 极点）。钳制表示会复制首尾极点，
  // 文档校验器明确拒绝重复极点；周期表示同一几何、同一权，且周期标志可导出。
  if (sweep >= TWO_PI - FULL_TURN_EPSILON) {
    const cornerScale = 1 / Math.cos(HALF_PI / 2)
    const controlPoints = []
    const weights = []
    for (let segment = 0; segment < 4; segment += 1) {
      const start = segment * HALF_PI
      const middle = start + HALF_PI / 2
      controlPoints.push(
        pointOnConic(shape.center, basis.xAxis, basis.yAxis, major, minor, start),
      )
      weights.push(1)
      controlPoints.push(
        add(
          shape.center,
          add(
            scaleVec(basis.xAxis, major * cornerScale * Math.cos(middle)),
            scaleVec(basis.yAxis, minor * cornerScale * Math.sin(middle)),
          ),
        ),
      )
      weights.push(Math.cos(HALF_PI / 2))
    }
    return {
      kind: 'nurbs-curve',
      degree: 2,
      controlPoints,
      weights,
      knots: [0, HALF_PI, Math.PI, 3 * HALF_PI, TWO_PI],
      multiplicities: [2, 2, 2, 2, 2],
      periodic: true,
    }
  }
  const parts = Math.max(1, Math.ceil(sweep / HALF_PI - 1e-12))
  const step = sweep / parts
  const half = step / 2
  const weight = Math.cos(half)
  const controlPoints = []
  const weights = []
  const knots = []
  const multiplicities = []
  for (let index = 0; index < parts; index += 1) {
    const from = shape.startAngle + step * index
    const to = from + step
    const middle = (from + to) / 2
    const start = pointOnConic(shape.center, basis.xAxis, basis.yAxis, major, minor, from)
    const end = pointOnConic(shape.center, basis.xAxis, basis.yAxis, major, minor, to)
    // 切线交点：中心 + (a/cos h)·cos m·x + (b/cos h)·sin m·y
    const control = add(
      shape.center,
      add(
        scaleVec(basis.xAxis, (major / Math.cos(half)) * Math.cos(middle)),
        scaleVec(basis.yAxis, (minor / Math.cos(half)) * Math.sin(middle)),
      ),
    )
    if (index === 0) {
      controlPoints.push(start)
      weights.push(1)
      knots.push(0)
      multiplicities.push(3)
    }
    controlPoints.push(control)
    weights.push(weight)
    controlPoints.push(end)
    weights.push(1)
    if (index > 0) {
      knots.push(index)
      multiplicities.push(2)
    }
  }
  knots.push(parts)
  multiplicities.push(3)
  return {
    kind: 'nurbs-curve',
    degree: 2,
    controlPoints,
    weights,
    knots,
    multiplicities,
    periodic: false,
  }
}

/**
 * 任意类型化曲线 → 精确 NURBS shape（用于显式降级）。
 *
 * polycurve 逐段降级后用节点区间拼接：每段升到 3 次（不足则升次）在 R4
 * 不做，改为**按段采样重构 1 次 NURBS**会破坏精度，因此 polycurve 整体
 * 降级返回 undefined（调用方保留 polycurve，只降级内部 arc/ellipse 段）。
 */
export function curveShapeToNurbsShape(shape) {
  if (!isRecord(shape)) return undefined
  switch (shape.kind) {
    case 'line':
      return lineToNurbsShape(shape)
    case 'polyline':
      return polylineToNurbsShape(shape)
    case 'arc':
    case 'ellipse':
      return conicToNurbsShape(shape)
    case 'nurbs-curve': {
      const copy = {
        kind: 'nurbs-curve',
        degree: shape.degree,
        controlPoints: shape.controlPoints.map(copyVec),
        knots: shape.knots.map((value) => value),
        multiplicities: shape.multiplicities.map((value) => value),
        periodic: shape.periodic === true,
      }
      if (Array.isArray(shape.weights)) copy.weights = shape.weights.map((value) => value)
      return copy
    }
    default:
      return undefined
  }
}

/* ─────────────────────────── 参数编辑 ─────────────────────────── */

/**
 * 按参数补丁编辑曲线（line 端点 / arc 圆心半径角度 / ellipse 轴角度 /
 * polyline 顶点增删 / 控制点权重）。
 *
 * 只接受该类型有意义的字段；不想改的字段不要传。返回新 shape，不修改入参。
 *
 * @returns {{ok:true, shape:object} | {ok:false, message:string}}
 */
export function editCurveShape(shape, patch) {
  if (!isRecord(shape)) return { ok: false, message: '曲线形状无效。' }
  if (!isRecord(patch)) return { ok: false, message: '参数补丁必须是对象。' }
  const pickVec = (value) => (isVec3(value) ? copyVec(value) : undefined)
  switch (shape.kind) {
    case 'line': {
      const next = {
        kind: 'line',
        start: pickVec(patch.start) ?? shape.start,
        end: pickVec(patch.end) ?? shape.end,
      }
      if (distanceOf(next.start, next.end) <= 1e-12) {
        return { ok: false, message: '直线起点与终点重合。' }
      }
      return { ok: true, shape: next }
    }
    case 'arc': {
      const next = {
        kind: 'arc',
        center: pickVec(patch.center) ?? shape.center,
        normal: pickVec(patch.normal) ?? shape.normal,
        radius: isFiniteNumber(patch.radius) ? patch.radius : shape.radius,
        startAngle: isFiniteNumber(patch.startAngle) ? patch.startAngle : shape.startAngle,
        endAngle: isFiniteNumber(patch.endAngle) ? patch.endAngle : shape.endAngle,
      }
      const xAxis = pickVec(patch.xAxis)
      if (xAxis !== undefined) next.xAxis = xAxis
      else if (isVec3(shape.xAxis)) next.xAxis = shape.xAxis
      if (!(next.radius > 0)) return { ok: false, message: '圆弧半径必须大于 0。' }
      if (!(positiveSweep(next.startAngle, next.endAngle) > 0)) {
        return { ok: false, message: '圆弧扫角必须大于 0。' }
      }
      return { ok: true, shape: next }
    }
    case 'ellipse': {
      const next = {
        kind: 'ellipse',
        center: pickVec(patch.center) ?? shape.center,
        normal: pickVec(patch.normal) ?? shape.normal,
        xAxis: pickVec(patch.xAxis) ?? shape.xAxis,
        majorRadius: isFiniteNumber(patch.majorRadius) ? patch.majorRadius : shape.majorRadius,
        minorRadius: isFiniteNumber(patch.minorRadius) ? patch.minorRadius : shape.minorRadius,
        startAngle: isFiniteNumber(patch.startAngle) ? patch.startAngle : shape.startAngle,
        endAngle: isFiniteNumber(patch.endAngle) ? patch.endAngle : shape.endAngle,
      }
      if (!(next.majorRadius >= next.minorRadius) || !(next.minorRadius > 0)) {
        return { ok: false, message: '椭圆要求长半轴 ≥ 短半轴 > 0。' }
      }
      if (!(positiveSweep(next.startAngle, next.endAngle) > 0)) {
        return { ok: false, message: '椭圆扫角必须大于 0。' }
      }
      return { ok: true, shape: next }
    }
    case 'polyline': {
      let vertices = shape.vertices.map(copyVec)
      if (patch.vertices !== undefined) {
        if (!Array.isArray(patch.vertices) || !patch.vertices.every(isVec3)) {
          return { ok: false, message: '折线顶点必须是坐标数组。' }
        }
        vertices = patch.vertices.map(copyVec)
      }
      if (isFiniteNumber(patch.addVertexAfter)) {
        const index = Math.min(vertices.length, Math.max(0, Math.floor(patch.addVertexAfter)))
        const point = pickVec(patch.vertex)
        if (point === undefined) return { ok: false, message: '新增顶点需要坐标。' }
        vertices.splice(index, 0, point)
      }
      if (isFiniteNumber(patch.removeVertex)) {
        const index = Math.floor(patch.removeVertex)
        if (index < 0 || index >= vertices.length) {
          return { ok: false, message: '要删除的顶点序号越界。' }
        }
        vertices.splice(index, 1)
      }
      const closed = patch.closed === undefined ? shape.closed === true : patch.closed === true
      if (vertices.length < 2 || (closed && vertices.length < 3)) {
        return { ok: false, message: '折线至少 2 点（闭合至少 3 点）。' }
      }
      for (let index = 1; index < vertices.length; index += 1) {
        if (distanceOf(vertices[index - 1], vertices[index]) <= 1e-12) {
          return { ok: false, message: '折线相邻顶点重合。' }
        }
      }
      return { ok: true, shape: { kind: 'polyline', vertices, closed } }
    }
    case 'polycurve': {
      if (patch.segments !== undefined) {
        if (!Array.isArray(patch.segments) || patch.segments.length === 0) {
          return { ok: false, message: '复合曲线至少需要 1 段。' }
        }
        const segments = []
        for (const segment of patch.segments) {
          const parsed = curveShapeOf({ ...segment, id: 'x', layerId: 'x' })
          if (parsed === undefined || parsed.kind === 'polycurve') {
            return { ok: false, message: '复合曲线的段必须是曲线形状。' }
          }
          segments.push(parsed)
        }
        return {
          ok: true,
          shape: {
            kind: 'polycurve',
            segments,
            continuity: patch.continuity === 'g1' ? 'g1' : shape.continuity,
            closed: patch.closed === undefined ? shape.closed === true : patch.closed === true,
          },
        }
      }
      return { ok: true, shape: { ...shape } }
    }
    case 'nurbs-curve': {
      const controlPoints = Array.isArray(patch.controlPoints)
        ? patch.controlPoints.map((point) => {
            if (!isVec3(point)) return undefined
            return copyVec(point)
          })
        : shape.controlPoints.map(copyVec)
      if (controlPoints.some((point) => point === undefined)) {
        return { ok: false, message: 'NURBS 控制点必须是坐标数组。' }
      }
      const next = {
        kind: 'nurbs-curve',
        degree: isFiniteNumber(patch.degree) ? patch.degree : shape.degree,
        controlPoints,
        knots: Array.isArray(patch.knots) ? patch.knots.map(Number) : shape.knots.map(Number),
        multiplicities: Array.isArray(patch.multiplicities)
          ? patch.multiplicities.map(Number)
          : shape.multiplicities.map(Number),
        periodic: patch.periodic === undefined ? shape.periodic === true : patch.periodic === true,
      }
      if (Array.isArray(patch.weights)) {
        if (!patch.weights.every((value) => isFiniteNumber(value) && value > 0)) {
          return { ok: false, message: 'NURBS 权重必须是正有限数。' }
        }
        next.weights = patch.weights.map(Number)
      } else if (Array.isArray(shape.weights)) {
        next.weights = shape.weights.map(Number)
      }
      if (next.controlPoints.length !== next.weights?.length && Array.isArray(next.weights)) {
        return { ok: false, message: 'NURBS 权重数量必须等于极点数。' }
      }
      return { ok: true, shape: next }
    }
    default:
      return { ok: false, message: `未知曲线类型 ${String(shape.kind)}。` }
  }
}

/* ─────────────────────────── 拆分 / 修剪 ─────────────────────────── */

function clampUnit(value) {
  return Math.min(1, Math.max(0, value))
}

/** 折线上按归一化弧长取点与所在段序号。 */
function pointAtParameter(vertices, closed, parameter) {
  const cumulative = [0]
  for (let index = 1; index < vertices.length; index += 1) {
    cumulative.push(cumulative[index - 1] + distanceOf(vertices[index - 1], vertices[index]))
  }
  if (closed === true && vertices.length >= 3) {
    cumulative.push(cumulative[vertices.length - 1] + distanceOf(vertices[vertices.length - 1], vertices[0]))
  }
  const total = cumulative[cumulative.length - 1]
  if (!(total > 0)) return undefined
  const target = clampUnit(parameter) * total
  const segments = vertices.length - 1 + (closed === true && vertices.length >= 3 ? 1 : 0)
  for (let index = 0; index < segments; index += 1) {
    const from = vertices[index]
    const to = vertices[(index + 1) % vertices.length]
    const start = cumulative[index]
    const end = cumulative[index + 1]
    if (target <= end + 1e-12) {
      const ratio = end > start ? clampUnit((target - start) / (end - start)) : 0
      return {
        point: add(from, scaleVec(subtract(to, from), ratio)),
        segment: index,
        ratio,
      }
    }
  }
  return { point: copyVec(vertices[vertices.length - 1]), segment: segments - 1, ratio: 1 }
}

/** 把**开放**折线在参数处切开：返回左右两条开放折线（段内插值插入切点）。 */
function splitPolylineShape(shape, parameter) {
  if (shape.closed === true) {
    // 闭合折线在切点处切开仍是一条开放环；UI 的 split 对闭合折线沿用
    // “请改用修剪”的既有口径，这里不伪造两段。
    return undefined
  }
  if (!(parameter > 0 && parameter < 1)) return undefined
  const vertices = shape.vertices.map(copyVec)
  const found = pointAtParameter(vertices, false, parameter)
  if (found === undefined) return undefined
  const { point, segment, ratio } = found
  const cut = add(
    vertices[segment],
    scaleVec(subtract(vertices[(segment + 1) % vertices.length], vertices[segment]), ratio),
  )
  const left = [...vertices.slice(0, segment + 1).map(copyVec), copyVec(cut)]
  const right = [copyVec(cut), ...vertices.slice(segment + 1).map(copyVec)]
  const first = dedupeVertices(left)
  const second = dedupeVertices(right)
  if (first.length < 2 || second.length < 2) return undefined
  return [
    { kind: 'polyline', vertices: first, closed: false },
    { kind: 'polyline', vertices: second, closed: false },
  ]
}

function dedupeVertices(vertices) {
  const result = []
  for (const point of vertices) {
    const last = result[result.length - 1]
    if (last !== undefined && distanceOf(last, point) <= 1e-9) continue
    result.push(point)
  }
  return result
}

/**
 * 按归一化参数拆分一条曲线（保持类型）。
 *
 * 支持 line / arc / ellipse / polyline / polycurve；nurbs-curve 返回
 * `{ok:false, code:'kernel'}`，调用方走 trimmed-curve（内核历史包装）。
 *
 * @returns {{ok:true, shapes:object[]} | {ok:false, message:string, code?:string}}
 */
export function splitCurveShape(shape, boundaries) {
  if (!isRecord(shape)) return { ok: false, message: '曲线形状无效。' }
  const values = Array.isArray(boundaries)
    ? [...new Set(
        boundaries.filter((value) => isFiniteNumber(value) && value > 1e-9 && value < 1 - 1e-9),
      )].sort((left, right) => left - right)
    : []
  if (values.length === 0) return { ok: false, message: '至少需要 1 个内部分割点。' }
  if (shape.kind === 'nurbs-curve') {
    return { ok: false, code: 'kernel', message: 'NURBS 曲线按参数拆分由内核 trimmed-curve 表达。' }
  }
  const shapes = []
  let current = shape
  let consumed = 0
  for (const cut of values) {
    const local = (cut - consumed) / (1 - consumed)
    const [left, right] = splitShapeAt(current, clampUnit(local))
    if (left === undefined) return { ok: false, message: '拆分失败：曲线参数区间无效。' }
    shapes.push(left)
    if (right === undefined) return { ok: false, message: '拆分失败：右段为空。' }
    current = right
    consumed = cut
  }
  shapes.push(current)
  return { ok: true, shapes }
}

/** 在局部参数 t∈(0,1) 处切一条曲线，返回左右两段。 */
function splitShapeAt(shape, t) {
  if (!(t > 0 && t < 1)) {
    if (t <= 0) return [undefined, shape]
    return [shape, undefined]
  }
  switch (shape.kind) {
    case 'line': {
      const split = add(shape.start, scaleVec(subtract(shape.end, shape.start), t))
      return [
        { kind: 'line', start: copyVec(shape.start), end: copyVec(split) },
        { kind: 'line', start: copyVec(split), end: copyVec(shape.end) },
      ]
    }
    case 'arc':
    case 'ellipse': {
      const sweep = positiveSweep(shape.startAngle, shape.endAngle)
      const angle = shape.startAngle + sweep * t
      const first = { ...shape, startAngle: shape.startAngle, endAngle: angle }
      const second = { ...shape, startAngle: angle, endAngle: shape.startAngle + sweep }
      return [first, second]
    }
    case 'polyline': {
      const parts = splitPolylineShape(shape, t)
      return parts === undefined ? [undefined, undefined] : [parts[0], parts[1]]
    }
    case 'polycurve': {
      const total = curveShapeLength(shape)
      if (total === undefined || !(total > 0)) return [undefined, undefined]
      const target = total * t
      let accumulated = 0
      const leftSegments = []
      const rightSegments = []
      for (let index = 0; index < shape.segments.length; index += 1) {
        const segment = shape.segments[index]
        const length = curveShapeLength(segment)
        if (length === undefined) return [undefined, undefined]
        if (accumulated + length < target - 1e-12) {
          leftSegments.push(segment)
          accumulated += length
          continue
        }
        const local = length > 0 ? (target - accumulated) / length : 0
        const [left, right] = splitShapeAt(segment, clampUnit(local))
        if (left !== undefined) leftSegments.push(left)
        if (right !== undefined) rightSegments.push(right)
        accumulated += length
        for (let rest = index + 1; rest < shape.segments.length; rest += 1) {
          rightSegments.push(shape.segments[rest])
        }
        break
      }
      if (leftSegments.length === 0 || rightSegments.length === 0) return [undefined, undefined]
      return [
        { kind: 'polycurve', segments: leftSegments, continuity: shape.continuity, closed: false },
        { kind: 'polycurve', segments: rightSegments, continuity: shape.continuity, closed: false },
      ]
    }
    default:
      return [undefined, undefined]
  }
}

/**
 * 修剪：按保留区间（归一化参数）产出若干段。
 *
 * 单区间时返回一条曲线（保持类型）；多区间返回多条。与 split 共用切分实现。
 */
export function trimCurveShape(shape, intervals) {
  const list = Array.isArray(intervals)
    ? intervals.filter(
        (entry) =>
          Array.isArray(entry) &&
          isFiniteNumber(entry[0]) &&
          isFiniteNumber(entry[1]) &&
          entry[1] > entry[0] + 1e-12,
      )
    : []
  if (list.length === 0) return { ok: false, message: '修剪后没有保留区间。' }
  if (shape.kind === 'nurbs-curve') {
    return { ok: false, code: 'kernel', message: 'NURBS 曲线修剪由内核 trimmed-curve 表达。' }
  }
  const pieces = []
  for (const [from, to] of list) {
    const expanded = curveShapeSubRange(shape, from, to)
    if (expanded === undefined) return { ok: false, message: '修剪区间超出曲线范围。' }
    pieces.push(expanded)
  }
  return { ok: true, shapes: pieces }
}

/** 取曲线 [from,to] 子区间的 shape（保持类型）。 */
export function curveShapeSubRange(shape, from, to) {
  const start = clampUnit(from)
  const end = clampUnit(to)
  if (!(end > start + 1e-12)) return undefined
  if (start <= 1e-12 && end >= 1 - 1e-12) return cloneCurveShape(shape)
  switch (shape.kind) {
    case 'line': {
      const a = add(shape.start, scaleVec(subtract(shape.end, shape.start), start))
      const b = add(shape.start, scaleVec(subtract(shape.end, shape.start), end))
      return { kind: 'line', start: a, end: b }
    }
    case 'arc':
    case 'ellipse': {
      const sweep = positiveSweep(shape.startAngle, shape.endAngle)
      return {
        ...shape,
        startAngle: shape.startAngle + sweep * start,
        endAngle: shape.startAngle + sweep * end,
      }
    }
    case 'polyline': {
      const tailSplit = splitPolylineShape(shape, end)
      if (tailSplit === undefined) return undefined
      const left = tailSplit[0]
      if (left === undefined) return undefined
      // 先切尾再切头（第二刀参数按剩余长度换算），保留「第二刀右段」。
      const tail = clampUnit(start / end)
      const headSplit = splitPolylineShape(left, tail)
      if (headSplit === undefined) return undefined
      const head = headSplit[1]
      return head === undefined ? undefined : { ...head, closed: false }
    }
    case 'polycurve': {
      const [left, right] = splitShapeAt(shape, end)
      if (left === undefined || right === undefined) return undefined
      const ratio = start / end
      const [head] = splitShapeAt(left, clampUnit(ratio))
      return head
    }
    default:
      return undefined
  }
}

/** 深拷贝 shape（避免调用方共享可变数组）。 */
export function cloneCurveShape(shape) {
  if (!isRecord(shape)) return undefined
  switch (shape.kind) {
    case 'line':
      return { kind: 'line', start: copyVec(shape.start), end: copyVec(shape.end) }
    case 'arc': {
      const copy = {
        kind: 'arc',
        center: copyVec(shape.center),
        normal: copyVec(shape.normal),
        radius: shape.radius,
        startAngle: shape.startAngle,
        endAngle: shape.endAngle,
      }
      if (isVec3(shape.xAxis)) copy.xAxis = copyVec(shape.xAxis)
      return copy
    }
    case 'ellipse':
      return {
        kind: 'ellipse',
        center: copyVec(shape.center),
        normal: copyVec(shape.normal),
        xAxis: copyVec(shape.xAxis),
        majorRadius: shape.majorRadius,
        minorRadius: shape.minorRadius,
        startAngle: shape.startAngle,
        endAngle: shape.endAngle,
      }
    case 'polyline':
      return {
        kind: 'polyline',
        vertices: shape.vertices.map(copyVec),
        closed: shape.closed === true,
      }
    case 'polycurve': {
      const copy = {
        kind: 'polycurve',
        segments: shape.segments.map((segment) => cloneCurveShape(segment)),
        continuity: shape.continuity === 'g1' ? 'g1' : 'g0',
        closed: shape.closed === true,
      }
      if (Array.isArray(shape.segmentDomains)) {
        copy.segmentDomains = shape.segmentDomains.map((entry) => [entry[0], entry[1]])
      }
      return copy
    }
    case 'nurbs-curve': {
      const copy = {
        kind: 'nurbs-curve',
        degree: shape.degree,
        controlPoints: shape.controlPoints.map(copyVec),
        knots: shape.knots.map((value) => value),
        multiplicities: shape.multiplicities.map((value) => value),
        periodic: shape.periodic === true,
      }
      if (Array.isArray(shape.weights)) copy.weights = shape.weights.map((value) => value)
      return copy
    }
    default:
      return undefined
  }
}

/* ─────────────────────────── 连接 ─────────────────────────── */

/**
 * 连接多条开放曲线（同端点，容差内）→ 一条 polycurve（保持每段类型）。
 *
 * 自动排序与方向翻转；闭合链返回 `closed:true`。
 * 失败给可操作原因（端点不连续 / 分叉 / 闭合对象 / 单段）。
 *
 * @returns {{ok:true, shape:object, order:number[], reversed:boolean[]} |
 *   {ok:false, message:string}}
 */
export function joinCurveShapes(shapes, tolerance = FALLBACK_TOLERANCE) {
  if (!Array.isArray(shapes) || shapes.length < 2) {
    return { ok: false, message: '连接至少需要 2 条曲线。' }
  }
  const endpoints = []
  for (let index = 0; index < shapes.length; index += 1) {
    const shape = shapes[index]
    if (curveShapeIsClosed(shape)) {
      return { ok: false, message: `第 ${index + 1} 条曲线是闭合的，没有自由端点，不能连接。` }
    }
    const ends = curveShapeEndpoints(shape)
    if (ends === undefined) {
      return { ok: false, message: `第 ${index + 1} 条曲线的端点无法计算。` }
    }
    endpoints.push(ends)
  }
  const toleranceValue = isFiniteNumber(tolerance) && tolerance > 0 ? tolerance : FALLBACK_TOLERANCE
  const used = new Array(shapes.length).fill(false)
  const order = []
  const reversed = []
  const degrees = new Map()
  const keyOf = (point) =>
    `${Math.round(point[0] / toleranceValue)},${Math.round(point[1] / toleranceValue)},` +
    `${Math.round(point[2] / toleranceValue)}`
  for (const ends of endpoints) {
    for (const point of [ends.start, ends.end]) {
      const key = keyOf(point)
      degrees.set(key, (degrees.get(key) ?? 0) + 1)
    }
  }
  // 开放链优先从“只出现一次的端点”出发；闭环任选第一条的起点。
  let current
  let chainStart
  for (const ends of endpoints) {
    if ((degrees.get(keyOf(ends.start)) ?? 0) === 1) {
      current = ends.start
      break
    }
    if ((degrees.get(keyOf(ends.end)) ?? 0) === 1) {
      current = ends.end
      break
    }
  }
  if (current === undefined) current = endpoints[0].start
  chainStart = copyVec(current)
  for (let step = 0; step < shapes.length; step += 1) {
    let chosen = -1
    let flip = false
    for (let index = 0; index < shapes.length; index += 1) {
      if (used[index]) continue
      if (distanceOf(endpoints[index].start, current) <= toleranceValue) {
        chosen = index
        flip = false
        break
      }
      if (distanceOf(endpoints[index].end, current) <= toleranceValue) {
        chosen = index
        flip = true
        break
      }
    }
    if (chosen < 0) break
    used[chosen] = true
    order.push(chosen)
    reversed.push(flip)
    current = flip ? endpoints[chosen].start : endpoints[chosen].end
  }
  if (order.length !== shapes.length) {
    return { ok: false, message: '选中的曲线没有连成一条链（端点不连续或存在分叉）。' }
  }
  const chainClosed = distanceOf(current, chainStart) <= toleranceValue
  const segments = order.map((index, position) =>
    reversed[position] ? reverseCurveShape(shapes[index]) : cloneCurveShape(shapes[index]),
  )
  if (segments.some((segment) => segment === undefined)) {
    return { ok: false, message: '连接时曲线反向失败。' }
  }
  const shape = {
    kind: 'polycurve',
    segments,
    continuity: 'g0',
    closed: chainClosed,
  }
  return { ok: true, shape, order, reversed }
}

/* ─────────────────────────── 偏移 ─────────────────────────── */

/**
 * 平面曲线偏移（解析保型优先）。
 *
 * - arc/整圆：半径 ± 距离，**保持 arc**；
 * - ellipse：非圆椭圆的精确偏移不是椭圆，返回 `{ok:false, approximate:true}`，
 *   调用方写入 `offset-curve`（内核历史包装）并显式 warning；
 * - line/polyline/polycurve：没有统一的平面法向，明确拒绝（与 R2 白名单一致）。
 *
 * @returns {{ok:true, shape:object, warning?:string} |
 *   {ok:false, message:string, code?:string, approximate?:boolean}}
 */
export function offsetCurveShape(shape, distance) {
  if (!isRecord(shape) || !isFiniteNumber(distance) || distance === 0) {
    return { ok: false, message: '偏移距离必须是有限非零数。' }
  }
  if (shape.kind === 'arc') {
    const radius = shape.radius + distance
    if (!(radius > 1e-9)) {
      return { ok: false, message: '向内偏移后半径 ≤ 0，不能生成圆弧。' }
    }
    return {
      ok: true,
      shape: { ...cloneCurveShape(shape), radius },
      ...(isFullTurnSweep(shape.startAngle, shape.endAngle) ? {} : {}),
    }
  }
  if (shape.kind === 'ellipse') {
    if (Math.abs(shape.majorRadius - shape.minorRadius) <= 1e-9) {
      // 圆（退化椭圆）：半径偏移仍是圆，可用椭圆形状保持近似类型。
      return {
        ok: true,
        shape: {
          ...cloneCurveShape(shape),
          majorRadius: shape.majorRadius + distance,
          minorRadius: shape.minorRadius + distance,
        },
        warning: '退化椭圆按圆处理，偏移后仍是同类型椭圆。',
      }
    }
    return {
      ok: false,
      approximate: true,
      message: '非圆椭圆的精确偏移不是椭圆，需要内核近似（offset-curve）并显式告警。',
    }
  }
  return {
    ok: false,
    message: `${shape.kind} 没有统一的平面法向，偏移只支持圆弧/椭圆（R2 白名单）。`,
    code: 'offset-kind',
  }
}

/* ─────────────────────────── 统计 / 创建 ─────────────────────────── */

/** 曲线形状的类型直方图（line/arc/ellipse/polyline/polycurve/nurbs-curve）。 */
export function curveShapeHistogram(shapes) {
  const histogram = {
    line: 0,
    arc: 0,
    ellipse: 0,
    polyline: 0,
    polycurve: 0,
    'nurbs-curve': 0,
  }
  for (const shape of Array.isArray(shapes) ? shapes : []) {
    if (isRecord(shape) && histogram[shape.kind] !== undefined) histogram[shape.kind] += 1
  }
  return histogram
}

/** 文档对象数组 → 类型直方图（只统计曲线族）。 */
export function curveHistogramOfObjects(objects) {
  return curveShapeHistogram(
    (Array.isArray(objects) ? objects : [])
      .filter((object) => isRecord(object) && isTypedCurveKind(object.kind))
      .map((object) => curveShapeOf(object)),
  )
}

/**
 * 类型化曲线 → 创建请求体。客户端只发几何，id/图层由服务端分配。
 *
 * polycurve 的段必须自带类型（不能嵌套 polycurve）；调用方负责先摊平。
 */
export function typedCurveCreateSpec(shape, style) {
  const cloned = cloneCurveShape(shape)
  if (cloned === undefined) return undefined
  return style === undefined ? cloned : { ...cloned, style }
}

/** 曲线形状指纹（采样缓存键）；坐标按 12 位有效数字。 */
export function curveShapeSignature(shape) {
  const n = (value) => (isFiniteNumber(value) ? value.toPrecision(12) : String(value))
  const p = (point) => (isVec3(point) ? `${n(point[0])},${n(point[1])},${n(point[2])}` : 'x')
  if (!isRecord(shape)) return 'x'
  switch (shape.kind) {
    case 'line':
      return `line|${p(shape.start)}|${p(shape.end)}`
    case 'arc':
      return `arc|${p(shape.center)}|${p(shape.normal)}|${p(shape.xAxis ?? shape.normal)}|${n(shape.radius)}|${n(shape.startAngle)}|${n(shape.endAngle)}`
    case 'ellipse':
      return `ellipse|${p(shape.center)}|${p(shape.normal)}|${p(shape.xAxis)}|${n(shape.majorRadius)}|${n(shape.minorRadius)}|${n(shape.startAngle)}|${n(shape.endAngle)}`
    case 'polyline':
      return `polyline|${shape.closed === true}|${shape.vertices.map(p).join(';')}`
    case 'polycurve':
      return `polycurve|${shape.continuity}|${shape.closed === true}|${shape.segments.map(curveShapeSignature).join('|')}`
    case 'nurbs-curve':
      return `nurbs|${n(shape.degree)}|${shape.controlPoints.map(p).join(';')}|${shape.knots.map(n).join(',')}|${shape.multiplicities.map(n).join(',')}|${(shape.weights ?? []).map(n).join(',')}|${shape.periodic === true}`
    default:
      return 'x'
  }
}
