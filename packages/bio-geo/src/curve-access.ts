/**
 * 类型化曲线的求值、分类（迁移/导入用）与查询门面（v6，ADR-0061）。
 *
 * 文档曲线已经是类型化 union（`GeoCurveShape`），本模块提供三类能力：
 * 1. **参数求值** —— `evaluateCurveShape(shape, t)`：逐类型解析求值（线/折线/
 *    弧/椭圆/复合曲线），NURBS 走 de Boor；`sampleCurveShape` 是显示/包围盒用的
 *    折线采样，`curveShapeLength` 是解析或 Gauss 积分长度。
 * 2. **NURBS → 类型识别** —— `classifyNurbsCurve`：只认**结构 + 容差**能证明的
 *    规范形（line/polyline/arc/ellipse），失败返回 undefined。它只服务于
 *    **迁移与导入**（v5 迁移、3dm/DXF 导入、自由 NURBS 的显示类型），**不再**是
 *    文档加载期的一致性校验，也不存在"primitive 提示"。
 * 3. **查询门面** —— `curveKindOf` / `curveEndpoints` / `curveClosestPoint`，
 *    以及 `curveShapeEquivalent`（迁移诊断/导入校验用）。
 *
 * 分类口径（为什么这样能"精确反推"）：
 * - 构造器（`curve-build.ts`）产出的都是**规范形**：一次曲线的极点就是顶点；
 *   圆/椭圆是周期二次、内部节点重数 2（每段独立 90° 有理二次弧）；圆弧是
 *   等分 clamped 二次（节点重数 [3,2,...,3]）。
 * - 圆锥曲线段用**仿射像**解析：有理二次段 (P0,w0,P1,w1,P2,w2)（w0=w2=1、
 *   w1=cosα）是单位圆 θ∈[0,2α] 在某个仿射 A 下的像；由
 *   `P1−P0 = tanα·A(0,1)`、`P2 = C + cos2α·A(1,0) + sin2α·A(0,1)` 解出圆心/中心
 *   C 和 A(1,0)/A(0,1)，再对 A 做 2×2 SVD 得到长短轴与方向。全程只用极点/权，
 *   不采样拟合；采样只用来**校验**反推结果。
 * - 求值用 OCCT 同口径：周期曲线先按 `BSplCLib::Unperiodize` 展成非周期
 *   （两端各补 `degree+1-mults[0]` 个节点与极点），再走 de Boor。
 */
import type {
  GeoArcCurveShape,
  GeoCurveShape,
  GeoEllipseCurveShape,
  GeoLineCurveShape,
  GeoNurbsCurveShape,
  GeoPolylineCurveShape,
  GeoCurveKind,
  Vec3,
} from './types.ts'
import {
  CONIC_CIRCULAR_EPSILON,
  FULL_TURN_EPSILON,
  addVec,
  crossVec,
  distanceOf,
  dotVec,
  lengthOf,
  normalizeAngle,
  normalizeVec,
  planeBasis,
  positiveSweep,
  scaleVec,
  subtractVec,
  TWO_PI,
} from './curve-build.ts'

/**
 * 分类/比对的默认长度容差（m）。
 *
 * 文档校验会传文档容差（默认 1e-6）；这里给 1e-9，用于"没有文档上下文"的
 * 调用——比默认文档容差更严，宁可返回 undefined 也不给出一个与几何差到
 * 容差量级的类型。
 */
export const CURVE_TYPE_TOLERANCE = 1e-9

/** @deprecated 旧名保留一版兼容；新代码用 {@link CURVE_TYPE_TOLERANCE}。 */
export const NURBS_PRIMITIVE_TOLERANCE = CURVE_TYPE_TOLERANCE

/** 最近点查询结果（`parameter` 是归一化参数 t∈[0,1]）。 */
export interface GeoCurveClosestPoint {
  point: Vec3
  parameter: number
  distance: number
}

/* ─────────────── 精确求值（OCCT 同口径） ─────────────── */

/** 展平节点：按重数把每个不同节点重复 `multiplicities[i]` 次。 */
function flattenKnots(curve: GeoNurbsCurveShape): number[] | undefined {
  const knots = curve.knots
  const multiplicities = curve.multiplicities
  if (knots.length !== multiplicities.length || knots.length < 2) return undefined
  const flat: number[] = []
  for (let index = 0; index < knots.length; index += 1) {
    const knot = knots[index]
    const multiplicity = multiplicities[index]
    if (knot === undefined || multiplicity === undefined) return undefined
    if (!Number.isFinite(knot) || !Number.isInteger(multiplicity) || multiplicity < 1) {
      return undefined
    }
    for (let repeat = 0; repeat < multiplicity; repeat += 1) flat.push(knot)
  }
  return flat
}

/**
 * 周期 → 非周期展开（与 OCCT `BSplCLib::Unperiodize` 同构）。
 *
 * 周期曲线有 `sum(mults) - mults[0] = poles`；两端补
 * `k = degree + 1 - mults[0]` 个「前一个周期 / 后一个周期」的节点（各重数 1）
 * 和 `k` 个首部极点，得到的非周期曲线在 `[knots[0], knots[last]]` 上与周期曲线
 * 完全一致，且没有首尾极点重复的问题（不引入重复极点）。
 *
 * 这一步只在求值时使用，不写回文档——文档真值仍然是周期形式。
 */
function unperiodize(curve: GeoNurbsCurveShape): GeoNurbsCurveShape | undefined {
  const degree = curve.degree
  const poles = curve.controlPoints
  const knots = curve.knots
  const multiplicities = curve.multiplicities
  const weights = curve.weights
  if (knots.length !== multiplicities.length || knots.length < 2) return undefined
  const firstMultiplicity = multiplicities[0]
  const lastMultiplicity = multiplicities[multiplicities.length - 1]
  if (firstMultiplicity === undefined || lastMultiplicity === undefined) return undefined
  if (firstMultiplicity !== lastMultiplicity) return undefined
  if (!(firstMultiplicity >= 1 && firstMultiplicity <= degree)) return undefined
  let total = 0
  for (const multiplicity of multiplicities) total += multiplicity
  if (total - firstMultiplicity !== poles.length) return undefined
  if (weights !== undefined && weights.length !== poles.length) return undefined
  const firstKnot = knots[0]
  const lastKnot = knots[knots.length - 1]
  if (firstKnot === undefined || lastKnot === undefined) return undefined
  const period = lastKnot - firstKnot
  if (!(period > 0)) return undefined

  const extra = degree + 1 - firstMultiplicity
  if (extra < 1 || extra > knots.length - 1) return undefined

  const nextKnots: number[] = []
  for (let index = 0; index < extra; index += 1) {
    const knot = knots[knots.length - 1 - extra + index]
    if (knot === undefined) return undefined
    nextKnots.push(knot - period)
  }
  for (const knot of knots) nextKnots.push(knot)
  for (let index = 0; index < extra; index += 1) {
    const knot = knots[1 + index]
    if (knot === undefined) return undefined
    nextKnots.push(knot + period)
  }
  const nextMultiplicities: number[] = []
  for (let index = 0; index < extra; index += 1) nextMultiplicities.push(1)
  for (const multiplicity of multiplicities) nextMultiplicities.push(multiplicity)
  for (let index = 0; index < extra; index += 1) nextMultiplicities.push(1)

  const nextPoles: Vec3[] = poles.map((pole) => [pole[0], pole[1], pole[2]])
  const nextWeights: number[] | undefined =
    weights === undefined ? undefined : [...weights]
  for (let index = 0; index < extra; index += 1) {
    const pole = poles[index]
    if (pole === undefined) return undefined
    nextPoles.push([pole[0], pole[1], pole[2]])
    if (nextWeights !== undefined) {
      const weight = weights?.[index]
      if (weight === undefined) return undefined
      nextWeights.push(weight)
    }
  }

  return nextWeights === undefined
    ? {
        kind: 'nurbs-curve',
        degree,
        controlPoints: nextPoles,
        knots: nextKnots,
        multiplicities: nextMultiplicities,
        periodic: false,
      }
    : {
        kind: 'nurbs-curve',
        degree,
        controlPoints: nextPoles,
        weights: nextWeights,
        knots: nextKnots,
        multiplicities: nextMultiplicities,
        periodic: false,
      }
}

/** 非周期 de Boor（齐次坐标：先乘权再插值，最后除权）。u 为节点域参数。 */
function evaluateNonPeriodic(
  curve: GeoNurbsCurveShape,
  parameter: number,
): Vec3 | undefined {
  const degree = curve.degree
  const poles = curve.controlPoints
  const weights = curve.weights
  if (!Number.isInteger(degree) || degree < 1) return undefined
  if (poles.length < degree + 1) return undefined
  if (weights !== undefined && weights.length !== poles.length) return undefined
  const flat = flattenKnots(curve)
  if (flat === undefined) return undefined
  const poleCount = poles.length
  if (flat.length !== poleCount + degree + 1) return undefined
  const low = flat[degree]
  const high = flat[poleCount]
  if (low === undefined || high === undefined || !(high > low)) return undefined
  let u = Math.min(Math.max(parameter, low), high)

  // 找 span：flat[k] <= u < flat[k+1]（k ∈ [degree, poleCount-1]）；末端取最后一段。
  let span = poleCount - 1
  if (u < high) {
    for (let index = degree; index < poleCount; index += 1) {
      const current = flat[index]
      const next = flat[index + 1]
      if (current === undefined || next === undefined) return undefined
      if (current <= u && u < next) {
        span = index
        break
      }
    }
  }
  if (u >= high) u = high

  // 齐次 de Boor：d[i] = (w·x, w·y, w·z, w)。
  const d: number[][] = []
  for (let index = 0; index <= degree; index += 1) {
    const poleIndex = span - degree + index
    const pole = poles[poleIndex]
    if (pole === undefined) return undefined
    const weight = weights === undefined ? 1 : (weights[poleIndex] ?? 0)
    if (!(weight > 0) || !Number.isFinite(weight)) return undefined
    d.push([pole[0] * weight, pole[1] * weight, pole[2] * weight, weight])
  }
  const knotAt = (index: number): number => flat[index] ?? 0
  for (let round = 1; round <= degree; round += 1) {
    for (let index = degree; index >= round; index -= 1) {
      const base = index + span - degree
      const denominator = knotAt(base + degree + 1 - round) - knotAt(base)
      const alpha = denominator === 0 ? 0 : (u - knotAt(base)) / denominator
      const previous = d[index - 1]
      const current = d[index]
      if (previous === undefined || current === undefined) return undefined
      for (let coordinate = 0; coordinate < 4; coordinate += 1) {
        current[coordinate] =
          (1 - alpha) * (previous[coordinate] ?? 0) + alpha * (current[coordinate] ?? 0)
      }
    }
  }
  const homogeneous = d[degree]
  if (homogeneous === undefined) return undefined
  const weight = homogeneous[3] ?? 0
  if (!(Math.abs(weight) > 0)) return undefined
  return [
    (homogeneous[0] ?? 0) / weight,
    (homogeneous[1] ?? 0) / weight,
    (homogeneous[2] ?? 0) / weight,
  ]
}

/**
 * 在归一化参数 t∈[0,1] 处精确求值（t=0/1 对应曲线节点域首尾）。
 *
 * "归一化"而不是直接暴露节点域：周期曲线与非周期曲线的节点域尺度完全不同
 * （圆可能是 [0,2π] 也可能是 [0,4]），上层只关心"从起点到终点"的分数位置。
 */
export function evaluateNurbsCurve(
  curve: GeoNurbsCurveShape,
  parameter: number,
): Vec3 | undefined {
  if (!Number.isFinite(parameter)) return undefined
  const t = Math.min(Math.max(parameter, 0), 1)
  const target = curve.periodic ? unperiodize(curve) : curve
  if (target === undefined) return undefined
  const flat = flattenKnots(target)
  if (flat === undefined) return undefined
  const degree = target.degree
  const poleCount = target.controlPoints.length
  if (flat.length !== poleCount + degree + 1) return undefined
  const low = flat[degree]
  const high = flat[poleCount]
  if (low === undefined || high === undefined || !(high > low)) return undefined
  return evaluateNonPeriodic(target, low + (high - low) * t)
}

/* ─────────────── 类型化曲线求值 ─────────────── */

/** 圆弧/椭圆的平面参考轴：`xAxis`（缺省 `planeBasis(normal).u`）与第二轴。 */
function conicFrame(
  normal: Vec3,
  xAxis: Vec3 | undefined,
): { u: Vec3; v: Vec3 } | undefined {
  const unitNormal = normalizeVec(normal)
  if (unitNormal === undefined) return undefined
  if (xAxis === undefined) return planeBasis(unitNormal)
  const u = normalizeVec(xAxis)
  if (u === undefined) return undefined
  const v = normalizeVec(crossVec(unitNormal, u))
  if (v === undefined) return undefined
  return { u, v }
}

/** 椭圆参数角 θ 处的点：`center + cosθ·a·u + sinθ·b·v`。 */
function pointOnEllipse(
  center: Vec3,
  frame: { u: Vec3; v: Vec3 },
  majorRadius: number,
  minorRadius: number,
  angle: number,
): Vec3 {
  return addVec(
    center,
    addVec(
      scaleVec(frame.u, majorRadius * Math.cos(angle)),
      scaleVec(frame.v, minorRadius * Math.sin(angle)),
    ),
  )
}

/**
 * 在归一化参数 t∈[0,1] 处求值（类型化曲线）。
 *
 * - line/polyline：参数按**段数**均分（折线的 t 不是弧长参数，但采样/长度另有
 *   精确实现，这里只要求连续、端点正确）；
 * - arc/ellipse：t 线性映射到角度区间（逆时针，`positiveSweep` 口径）；
 * - polycurve：优先按 `segmentDomains` 归一化定位，缺省按段数均分；
 * - nurbs：走 `evaluateNurbsCurve`（OCCT 同口径）。
 */
export function evaluateCurveShape(
  shape: GeoCurveShape,
  parameter: number,
): Vec3 | undefined {
  if (!Number.isFinite(parameter)) return undefined
  const t = Math.min(Math.max(parameter, 0), 1)
  switch (shape.kind) {
    case 'line':
      return addVec(shape.start, scaleVec(subtractVec(shape.end, shape.start), t))
    case 'polyline': {
      const vertices = shape.vertices
      if (vertices.length < 2) return undefined
      const spans = shape.closed ? vertices.length : vertices.length - 1
      if (spans < 1) return undefined
      const scaled = t * spans
      const index = Math.min(Math.floor(scaled), spans - 1)
      const local = scaled - index
      const from = vertices[index]
      const to = vertices[(index + 1) % vertices.length]
      if (from === undefined || to === undefined) return undefined
      return addVec(from, scaleVec(subtractVec(to, from), local))
    }
    case 'arc': {
      const frame = conicFrame(shape.normal, shape.xAxis)
      if (frame === undefined) return undefined
      const sweep = positiveSweep(shape.startAngle, shape.endAngle)
      return pointOnEllipse(shape.center, frame, shape.radius, shape.radius, shape.startAngle + sweep * t)
    }
    case 'ellipse': {
      const frame = conicFrame(shape.normal, shape.xAxis)
      if (frame === undefined) return undefined
      const sweep = positiveSweep(shape.startAngle, shape.endAngle)
      return pointOnEllipse(
        shape.center,
        frame,
        shape.majorRadius,
        shape.minorRadius,
        shape.startAngle + sweep * t,
      )
    }
    case 'polycurve': {
      const domains = shape.segmentDomains
      const total = domains === undefined ? shape.segments.length : (domains[domains.length - 1]?.[1] ?? 0)
      if (!(total > 0)) return undefined
      const scaled = t * total
      for (let index = 0; index < shape.segments.length; index += 1) {
        const segment = shape.segments[index]
        if (segment === undefined) return undefined
        const from = domains?.[index]?.[0] ?? index
        const to = domains?.[index]?.[1] ?? index + 1
        if (!(to > from)) continue
        if (scaled <= to || index === shape.segments.length - 1) {
          const local = (scaled - from) / (to - from)
          return evaluateCurveShape(segment, Math.min(Math.max(local, 0), 1))
        }
      }
      return undefined
    }
    case 'nurbs-curve':
      return evaluateNurbsCurve(shape, t)
  }
}

/** 单条曲线在参数域上的折线采样（显示/包围盒/近似长度）。 */
export function sampleCurveShape(shape: GeoCurveShape, maxSegments?: number): Vec3[] {
  const requested =
    maxSegments !== undefined && Number.isFinite(maxSegments)
      ? Math.min(Math.max(Math.floor(maxSegments), 2), 4096)
      : 64
  const sample = (from: number, to: number, count: number): Vec3[] => {
    const points: Vec3[] = []
    for (let index = 0; index <= count; index += 1) {
      const point = evaluateCurveShape(shape, from + ((to - from) * index) / count)
      if (point === undefined) return []
      points.push(point)
    }
    return points
  }
  switch (shape.kind) {
    case 'line':
      return [copyVec(shape.start), copyVec(shape.end)]
    case 'polyline': {
      const points = shape.vertices.map(copyVec)
      if (shape.closed) {
        const first = points[0]
        if (first !== undefined) points.push(copyVec(first))
      }
      return points
    }
    case 'polycurve': {
      const points: Vec3[] = []
      for (let index = 0; index < shape.segments.length; index += 1) {
        const segment = shape.segments[index]
        if (segment === undefined) return []
        const part = sampleCurveShape(segment, Math.max(2, Math.ceil(requested / shape.segments.length)))
        for (const point of part) {
          const previous = points[points.length - 1]
          if (previous !== undefined && distanceOf(previous, point) <= 1e-12) continue
          points.push(point)
        }
      }
      if (shape.closed) {
        const first = points[0]
        const last = points[points.length - 1]
        if (first !== undefined && last !== undefined && distanceOf(first, last) > 1e-12) {
          points.push(copyVec(first))
        }
      }
      return points
    }
    case 'arc':
    case 'ellipse':
    case 'nurbs-curve':
      // `maxSegments` 是“整条曲线的采样段数”：圆弧也要按它采样（不按扫角比例
      // 缩减），否则 32 段的半圆会变成 16 段，与导出端的段数契约不一致。
      return sample(0, 1, requested)
  }
}

/** 单条曲线长度（m）：线/折线/弧解析；椭圆 16 点 Gauss 积分；NURBS 交给查询层。 */
export function curveShapeLength(shape: GeoCurveShape): number | undefined {
  switch (shape.kind) {
    case 'line':
      return distanceOf(shape.start, shape.end)
    case 'polyline': {
      const vertices = shape.vertices
      if (vertices.length < 2) return undefined
      let total = 0
      const spans = shape.closed ? vertices.length : vertices.length - 1
      for (let index = 0; index < spans; index += 1) {
        const from = vertices[index]
        const to = vertices[(index + 1) % vertices.length]
        if (from === undefined || to === undefined) return undefined
        total += distanceOf(from, to)
      }
      return total
    }
    case 'arc':
      return shape.radius * positiveSweep(shape.startAngle, shape.endAngle)
    case 'ellipse': {
      const sweep = positiveSweep(shape.startAngle, shape.endAngle)
      const a = shape.majorRadius
      const b = shape.minorRadius
      // 16 点 Gauss-Legendre × 16 段：椭圆积分的相对误差 < 1e-12（圆退化为 2πr）。
      const nodes = [
        -0.9894009349916499, -0.9445750230732326, -0.8656312023878318,
        -0.755404408355003, -0.6178762444026438, -0.4580167776572274,
        -0.2816035507792589, -0.09501250983763744, 0.09501250983763744,
        0.2816035507792589, 0.4580167776572274, 0.6178762444026438,
        0.755404408355003, 0.8656312023878318, 0.9445750230732326,
        0.9894009349916499,
      ]
      const weights = [
        0.027152459411754096, 0.06225352393864789, 0.09515851168249278,
        0.12462897125553387, 0.14959598881657673, 0.16915651939500254,
        0.1826034150449236, 0.1894506104550685, 0.1894506104550685,
        0.1826034150449236, 0.16915651939500254, 0.14959598881657673,
        0.12462897125553387, 0.09515851168249278, 0.06225352393864789,
        0.027152459411754096,
      ]
      const segments = 16
      const half = sweep / segments / 2
      let total = 0
      for (let segment = 0; segment < segments; segment += 1) {
        const middle = shape.startAngle + (segment + 0.5) * (sweep / segments)
        for (let index = 0; index < nodes.length; index += 1) {
          const node = nodes[index]
          const weight = weights[index]
          if (node === undefined || weight === undefined) continue
          const angle = middle + half * node
          const speed = Math.hypot(a * Math.sin(angle), b * Math.cos(angle))
          total += half * weight * speed
        }
      }
      return total
    }
    case 'polycurve': {
      let total = 0
      for (const segment of shape.segments) {
        const length = curveShapeLength(segment)
        if (length === undefined) return undefined
        total += length
      }
      return total
    }
    case 'nurbs-curve':
      return undefined
  }
}

/** 曲线是否闭合（几何判据：首尾点在容差内重合，或类型本身声明闭合）。 */
export function curveShapeIsClosed(shape: GeoCurveShape, tolerance: number): boolean {
  switch (shape.kind) {
    case 'polyline':
      return shape.closed
    case 'polycurve':
      return shape.closed
    case 'arc':
    case 'ellipse':
      return positiveSweep(shape.startAngle, shape.endAngle) >= TWO_PI - FULL_TURN_EPSILON
    case 'line':
      return false
    case 'nurbs-curve': {
      if (shape.periodic) return true
      const start = evaluateNurbsCurve(shape, 0)
      const end = evaluateNurbsCurve(shape, 1)
      return (
        start !== undefined &&
        end !== undefined &&
        distanceOf(start, end) <= tolerance
      )
    }
  }
}

/* ─────────────── 分类器 ─────────────── */

function copyVec(point: Vec3): Vec3 {
  return [point[0], point[1], point[2]]
}

function isFiniteVec(point: Vec3): boolean {
  return (
    Number.isFinite(point[0]) && Number.isFinite(point[1]) && Number.isFinite(point[2])
  )
}

/** 长度比较的容差：容差是米制长度，坐标量级大时给相对余量（浮点消去误差）。 */
function linearTolerance(tolerance: number, scale: number): number {
  return Math.max(tolerance, 1e-12 * Math.abs(scale))
}

function classifyLine(curve: GeoNurbsCurveShape): GeoLineCurveShape | undefined {
  if (curve.degree !== 1 || curve.periodic) return undefined
  const poles = curve.controlPoints
  if (poles.length !== 2) return undefined
  const multiplicities = curve.multiplicities
  if (multiplicities.length !== 2) return undefined
  if (multiplicities[0] !== 2 || multiplicities[1] !== 2) return undefined
  const start = poles[0]
  const end = poles[1]
  if (start === undefined || end === undefined) return undefined
  return { kind: 'line', start: copyVec(start), end: copyVec(end) }
}

function classifyPolyline(curve: GeoNurbsCurveShape): GeoPolylineCurveShape | undefined {
  if (curve.degree !== 1) return undefined
  const poles = curve.controlPoints
  const multiplicities = curve.multiplicities
  if (multiplicities.length !== curve.knots.length || multiplicities.length < 2) {
    return undefined
  }
  if (curve.periodic) {
    // 周期一次：所有重数必须为 1（每段都是两个极点之间的独立线性段）。
    if (poles.length < 3) return undefined
    if (multiplicities.some((multiplicity) => multiplicity !== 1)) return undefined
    return { kind: 'polyline', vertices: poles.map(copyVec), closed: true }
  }
  if (poles.length < 3) return undefined
  if (multiplicities[0] !== 2 || multiplicities[multiplicities.length - 1] !== 2) {
    return undefined
  }
  for (let index = 1; index < multiplicities.length - 1; index += 1) {
    if (multiplicities[index] !== 1) return undefined
  }
  return { kind: 'polyline', vertices: poles.map(copyVec), closed: false }
}

/** 一段独立的有理二次段（三个极点 + 三个权）。 */
interface QuadraticSpan {
  p0: Vec3
  p1: Vec3
  p2: Vec3
  w0: number
  w1: number
  w2: number
}

/**
 * 把 NURBS 拆成独立的有理二次段；结构不是「每段都是二次 Bézier」时返回
 * undefined（那是普通二次 B 样条，不一定是圆锥曲线，本阶段不认）。
 */
function quadraticSpans(curve: GeoNurbsCurveShape): QuadraticSpan[] | undefined {
  if (curve.degree !== 2) return undefined
  const weights = curve.weights
  if (weights === undefined) return undefined
  const poles = curve.controlPoints
  const knots = curve.knots
  const multiplicities = curve.multiplicities
  if (knots.length !== multiplicities.length || knots.length < 2) return undefined
  if (weights.length !== poles.length) return undefined
  let rational = false
  const firstWeight = weights[0]
  if (firstWeight === undefined || !(firstWeight > 0)) return undefined
  for (const weight of weights) {
    if (!(weight > 0) || !Number.isFinite(weight)) return undefined
    if (Math.abs(weight - firstWeight) > 1e-12 * Math.max(1, Math.abs(weight))) rational = true
  }
  // 全等权的二次 B 样条是抛物线族（非有理），没有 circle/arc/ellipse 提示可给。
  if (!rational) return undefined

  const spans: QuadraticSpan[] = []
  const poleAt = (index: number): Vec3 | undefined => poles[index]
  const weightAt = (index: number): number | undefined => weights[index]
  const spanCount = knots.length - 1
  if (curve.periodic) {
    if (multiplicities.some((multiplicity) => multiplicity !== 2)) return undefined
    if (poles.length !== 2 * spanCount) return undefined
    for (let span = 0; span < spanCount; span += 1) {
      const p0 = poleAt(2 * span)
      const p1 = poleAt(2 * span + 1)
      const p2 = poleAt((2 * span + 2) % poles.length)
      const w0 = weightAt(2 * span)
      const w1 = weightAt(2 * span + 1)
      const w2 = weightAt((2 * span + 2) % poles.length)
      if (
        p0 === undefined || p1 === undefined || p2 === undefined ||
        w0 === undefined || w1 === undefined || w2 === undefined
      ) {
        return undefined
      }
      spans.push({ p0, p1, p2, w0, w1, w2 })
    }
    return spans
  }
  if (multiplicities[0] !== 3 || multiplicities[multiplicities.length - 1] !== 3) {
    return undefined
  }
  for (let index = 1; index < multiplicities.length - 1; index += 1) {
    if (multiplicities[index] !== 2) return undefined
  }
  if (poles.length !== 2 * spanCount + 1) return undefined
  for (let span = 0; span < spanCount; span += 1) {
    const p0 = poleAt(2 * span)
    const p1 = poleAt(2 * span + 1)
    const p2 = poleAt(2 * span + 2)
    const w0 = weightAt(2 * span)
    const w1 = weightAt(2 * span + 1)
    const w2 = weightAt(2 * span + 2)
    if (
      p0 === undefined || p1 === undefined || p2 === undefined ||
      w0 === undefined || w1 === undefined || w2 === undefined
    ) {
      return undefined
    }
    spans.push({ p0, p1, p2, w0, w1, w2 })
  }
  return spans
}

/** 有理二次段的局部求值（t∈[0,1]）。 */
function quadraticSpanPoint(span: QuadraticSpan, t: number): Vec3 {
  const oneMinus = 1 - t
  const b0 = oneMinus * oneMinus * span.w0
  const b1 = 2 * t * oneMinus * span.w1
  const b2 = t * t * span.w2
  const denominator = b0 + b1 + b2
  return scaleVec(
    addVec(
      addVec(scaleVec(span.p0, b0), scaleVec(span.p1, b1)),
      scaleVec(span.p2, b2),
    ),
    1 / denominator,
  )
}

/**
 * 由一段有理二次弧反推仿射像 A（单位圆 θ∈[0,2α] → 该段）：
 * `A(1,0) = P0 − C`、`A(0,1) = (P1 − P0)/tanα`，其中 α 由中间权 `w1/w0 = cosα`
 * 得到。闭式推导见 `curve-build.ts` 的圆/椭圆构造。
 */
function conicFromFirstSpan(span: QuadraticSpan):
  | { center: Vec3; axis1: Vec3; axis2: Vec3; halfAngle: number }
  | undefined {
  if (!(span.w0 > 0 && span.w1 > 0 && span.w2 > 0)) return undefined
  if (Math.abs(span.w0 - span.w2) > 1e-9 * Math.max(span.w0, span.w2)) return undefined
  const ratio = span.w1 / span.w0
  if (!(ratio > 0 && ratio < 1)) return undefined
  const halfAngle = Math.acos(ratio)
  if (!(halfAngle > 0 && halfAngle < Math.PI / 2)) return undefined
  const tan = Math.tan(halfAngle)
  if (!(tan > 0)) return undefined
  const axis2 = scaleVec(subtractVec(span.p1, span.p0), 1 / tan)
  const cos2 = Math.cos(2 * halfAngle)
  const sin2 = Math.sin(2 * halfAngle)
  const denominator = 1 - cos2
  if (!(denominator > 1e-12)) return undefined
  const center = scaleVec(
    subtractVec(span.p2, addVec(scaleVec(span.p0, cos2), scaleVec(axis2, sin2))),
    1 / denominator,
  )
  const axis1 = subtractVec(span.p0, center)
  if (!isFiniteVec(center) || !isFiniteVec(axis1) || !isFiniteVec(axis2)) return undefined
  return { center, axis1, axis2, halfAngle }
}

/**
 * 点相对圆锥（`C + cosθ·axis1 + sinθ·axis2`）的归一化坐标。
 * 返回 `[s, t]`，曲线上的点满足 `s² + t² = 1`。
 */
function conicCoordinates(
  center: Vec3,
  axis1: Vec3,
  axis2: Vec3,
  normal: Vec3,
  point: Vec3,
): [number, number] | undefined {
  const { u, v } = planeBasis(normal)
  const delta = subtractVec(point, center)
  const x1 = dotVec(axis1, u)
  const y1 = dotVec(axis1, v)
  const x2 = dotVec(axis2, u)
  const y2 = dotVec(axis2, v)
  const determinant = x1 * y2 - x2 * y1
  if (!(Math.abs(determinant) > 1e-15 * Math.max(1, Math.abs(x1), Math.abs(y1)))) {
    return undefined
  }
  const du = dotVec(delta, u)
  const dv = dotVec(delta, v)
  return [(du * y2 - x2 * dv) / determinant, (x1 * dv - du * y1) / determinant]
}

/** 单位圆仿射像的 2×2 SVD：返回长短半轴与长轴方向（在 (u,v) 基内）。 */
function affineAxes(
  axis1: Vec3,
  axis2: Vec3,
  normal: Vec3,
): { major: number; minor: number; direction: Vec3 } | undefined {
  const { u, v } = planeBasis(normal)
  const x1 = dotVec(axis1, u)
  const y1 = dotVec(axis1, v)
  const x2 = dotVec(axis2, u)
  const y2 = dotVec(axis2, v)
  // M = [[x1, x2], [y1, y2]]；M 的奇异向量（M·Mᵀ 的特征向量）给出椭圆轴方向。
  const p = x1 * x1 + x2 * x2
  const q = x1 * y1 + x2 * y2
  const r = y1 * y1 + y2 * y2
  const mean = (p + r) / 2
  const spread = Math.hypot((p - r) / 2, q)
  const major = Math.sqrt(Math.max(0, mean + spread))
  const minor = Math.sqrt(Math.max(0, mean - spread))
  if (!(major > 0)) return undefined
  const lambda = mean + spread
  let mx = 0
  let my = 0
  if (Math.abs(q) > 1e-15 * Math.max(1, Math.abs(p), Math.abs(r))) {
    mx = q
    my = lambda - p
  } else if (p >= r) {
    mx = 1
  } else {
    my = 1
  }
  const length = Math.hypot(mx, my)
  if (!(length > 0)) return undefined
  mx /= length
  my /= length
  return {
    major,
    minor,
    direction: addVec(scaleVec(u, mx), scaleVec(v, my)),
  }
}

function classifyConic(
  curve: GeoNurbsCurveShape,
  tolerance: number,
): GeoArcCurveShape | GeoEllipseCurveShape | undefined {
  const spans = quadraticSpans(curve)
  if (spans === undefined || spans.length === 0) return undefined
  const first = spans[0]
  if (first === undefined) return undefined
  const extraction = conicFromFirstSpan(first)
  if (extraction === undefined) return undefined
  const { center, axis1, axis2 } = extraction
  const normal = normalizeVec(crossVec(axis1, axis2))
  if (normal === undefined) return undefined
  const scale = Math.max(
    lengthOf(center),
    lengthOf(axis1),
    lengthOf(axis2),
    lengthOf(first.p0),
    lengthOf(first.p2),
  )
  const tol = linearTolerance(tolerance, scale)

  // 逐段校验：每段都在同一个圆锥上（含拼接端点连续），并累计扫角。
  let sweep = 0
  let previousEnd = first.p0
  for (let index = 0; index < spans.length; index += 1) {
    const span = spans[index]
    if (span === undefined) return undefined
    if (distanceOf(previousEnd, span.p0) > tol) return undefined
    // 每段都要求两端权相等（w0 = w2）：这是"圆锥弧"的参数化前提，否则
    // w1/w0 = cosα 的扫角反推不成立。
    if (
      !(span.w0 > 0 && span.w2 > 0) ||
      Math.abs(span.w0 - span.w2) > 1e-9 * Math.max(span.w0, span.w2)
    ) {
      return undefined
    }
    const ratio = span.w1 / span.w0
    const spanAlpha = ratio > 0 && ratio < 1 ? Math.acos(ratio) : NaN
    if (!(spanAlpha > 0)) return undefined
    sweep += 2 * spanAlpha
    // 采样三个局部参数点，确认整段真的落在该圆锥上（权/切线交点写错会立刻暴露）。
    for (const t of [0.25, 0.5, 0.75]) {
      const point = quadraticSpanPoint(span, t)
      const coordinates = conicCoordinates(center, axis1, axis2, normal, point)
      if (coordinates === undefined) return undefined
      const radius = Math.hypot(coordinates[0], coordinates[1])
      const residual = Math.abs(radius - 1) * Math.max(lengthOf(axis1), lengthOf(axis2))
      if (!(residual <= tol)) return undefined
    }
    previousEnd = span.p2
  }
  // 周期曲线闭合段也要首尾相接。
  if (curve.periodic && distanceOf(previousEnd, first.p0) > tol) return undefined

  const startPoint = first.p0
  const endPoint = previousEnd
  // 闭合判定用"结构性"口径：周期曲线按定义闭合；非周期曲线要求累计扫角回到
  // 整圈（clamped 9 极点圆就是这种）。不用文档长度容差判闭合——否则"差 1e-6
  // 的整圈弧"会在容差内被判成圆，与弧提示冲突。
  const closed =
    curve.periodic || Math.abs(sweep - TWO_PI) <= FULL_TURN_EPSILON
  // 闭合还要求首尾点真接上（防"权被改坏但扫角凑巧为整圈"的坏数据冒充圆）。
  if (closed && distanceOf(startPoint, endPoint) > tol) return undefined

  const axes = affineAxes(axis1, axis2, normal)
  if (axes === undefined) return undefined
  const circular =
    axes.major - axes.minor <= axes.major * CONIC_CIRCULAR_EPSILON

  // 闭合曲线（整圆/整椭圆）按 [0, 2π) 的规范角度区间表示：整圈几何与参数
  // 起点无关，固定 0 起点让 3dm/DXF 导出与 UI 显示有稳定口径。
  if (closed) {
    if (circular) {
      const radius = (axes.major + axes.minor) / 2
      return { kind: 'arc', center: copyVec(center), normal, radius, startAngle: 0, endAngle: TWO_PI }
    }
    return {
      kind: 'ellipse',
      center: copyVec(center),
      normal,
      xAxis: axes.direction,
      majorRadius: axes.major,
      minorRadius: axes.minor,
      startAngle: 0,
      endAngle: TWO_PI,
    }
  }

  const { u, v } = planeBasis(normal)
  if (circular) {
    const radius = (axes.major + axes.minor) / 2
    const startAngle = normalizeAngle(
      Math.atan2(
        dotVec(subtractVec(startPoint, center), v),
        dotVec(subtractVec(startPoint, center), u),
      ),
    )
    const endAngle = startAngle + sweep
    const expectedEnd = addVec(
      center,
      addVec(
        scaleVec(u, radius * Math.cos(endAngle)),
        scaleVec(v, radius * Math.sin(endAngle)),
      ),
    )
    if (distanceOf(expectedEnd, endPoint) > tol) return undefined
    return {
      kind: 'arc',
      center: copyVec(center),
      normal,
      radius,
      startAngle,
      endAngle,
    }
  }

  // 开放椭圆弧：椭圆是单位圆的仿射像，扫角与参数角同值，因此可以直接从
  // 长轴/短轴反推起止角（与圆共用同一套 `sweep`）。
  const majorAxis = axes.direction
  const minorAxis = normalizeVec(crossVec(normal, majorAxis))
  if (minorAxis === undefined) return undefined
  const startOffset = subtractVec(startPoint, center)
  const startAngle = normalizeAngle(
    Math.atan2(dotVec(startOffset, minorAxis), dotVec(startOffset, majorAxis)),
  )
  const endAngle = startAngle + sweep
  const expectedEnd = addVec(
    center,
    addVec(
      scaleVec(majorAxis, axes.major * Math.cos(endAngle)),
      scaleVec(minorAxis, axes.minor * Math.sin(endAngle)),
    ),
  )
  if (distanceOf(expectedEnd, endPoint) > tol) return undefined
  return {
    kind: 'ellipse',
    center: copyVec(center),
    normal,
    xAxis: majorAxis,
    majorRadius: axes.major,
    minorRadius: axes.minor,
    startAngle,
    endAngle,
  }
}

/**
 * 从 NURBS 反推**类型化曲线**（迁移/导入用）；认不出返回 undefined。
 *
 * 顺序 line → polyline → conic（arc/ellipse）；只认**结构 + 容差**能证明的
 * 规范形，不做任何拟合。自由 NURBS 返回 undefined，调用方保留 `nurbs-curve`
 * ——这正是不伪造类型的约束。
 *
 * `tolerance` 是长度容差（m），缺省 1e-9；文档校验/迁移会传文档容差。
 */
export function classifyNurbsCurve(
  curve: GeoNurbsCurveShape,
  tolerance: number = CURVE_TYPE_TOLERANCE,
): GeoCurveShape | undefined {
  if (!Number.isFinite(tolerance) || tolerance < 0) return undefined
  const line = classifyLine(curve)
  if (line !== undefined) return line
  const polyline = classifyPolyline(curve)
  if (polyline !== undefined) return polyline
  return classifyConic(curve, tolerance)
}

/**
 * 曲线种类（UI/属性面板用）：类型化曲线直接返回 `kind`；`nurbs-curve` 在
 * 容差内能识别成类型化曲线时返回识别结果，否则返回 `'nurbs'`。
 */
export function curveKindOf(
  curve: GeoCurveShape,
  tolerance: number = CURVE_TYPE_TOLERANCE,
): GeoCurveKind | 'nurbs' {
  if (curve.kind !== 'nurbs-curve') return curve.kind
  return classifyNurbsCurve(curve, tolerance)?.kind ?? 'nurbs'
}

/** 曲线首尾点（闭合曲线首尾同点）。坏数据返回 undefined，不抛错。 */
export function curveEndpoints(
  curve: GeoCurveShape,
): { start: Vec3; end: Vec3 } | undefined {
  const start = evaluateCurveShape(curve, 0)
  const end = evaluateCurveShape(curve, 1)
  if (start === undefined || end === undefined) return undefined
  return { start: copyVec(start), end: copyVec(end) }
}

/**
 * 曲线上的最近点：先均匀采样定位候选区间，再在区间上做黄金分割细化。
 *
 * 为什么不用解析投影：曲线可能是自由 NURBS/复合曲线，解析投影需要解高次方程；
 * 捕捉只需要"足够准 + 稳定"，采样 + 一维极小化没有收敛失败的分支。
 * 返回的 `parameter` 是归一化参数 t∈[0,1]。
 */
export function curveClosestPoint(
  curve: GeoCurveShape,
  target: Vec3,
  samples = 64,
): GeoCurveClosestPoint | undefined {
  if (!isFiniteVec(target)) return undefined
  const count = Math.min(Math.max(Math.floor(samples), 8), 1024)
  let bestT = 0
  let bestPoint: Vec3 | undefined
  let bestDistance = Infinity
  for (let index = 0; index <= count; index += 1) {
    const t = index / count
    const point = evaluateCurveShape(curve, t)
    if (point === undefined) return undefined
    const dist = distanceOf(point, target)
    if (dist < bestDistance) {
      bestDistance = dist
      bestT = t
      bestPoint = point
    }
  }
  if (bestPoint === undefined) return undefined
  // 区间包含相邻采样点；闭合曲线在 t=0/1 处两侧同点，区间仍然有效。
  let low = Math.max(0, bestT - 1 / count)
  let high = Math.min(1, bestT + 1 / count)
  const ratio = (Math.sqrt(5) - 1) / 2
  for (let iteration = 0; iteration < 64; iteration += 1) {
    const left = high - ratio * (high - low)
    const right = low + ratio * (high - low)
    const leftPoint = evaluateCurveShape(curve, left)
    const rightPoint = evaluateCurveShape(curve, right)
    if (leftPoint === undefined || rightPoint === undefined) break
    if (distanceOf(leftPoint, target) <= distanceOf(rightPoint, target)) {
      high = right
    } else {
      low = left
    }
  }
  const refinedT = (low + high) / 2
  const refinedPoint = evaluateCurveShape(curve, refinedT) ?? bestPoint
  return {
    point: copyVec(refinedPoint),
    parameter: refinedT,
    distance: distanceOf(refinedPoint, target),
  }
}

/* ─────────────── 迁移/导入的几何一致性（NURBS 比对） ─────────────── */

const NURBS_COMPARE_KNOT_EPSILON = 1e-12

/**
 * 两条 NURBS 是否表示同一控制网（同次数/周期/节点/重数/极点/权，容差内）。
 *
 * 这是迁移的**快速路径**：v5 的 `primitive` 由同一批构造器生成，按提示重建成
 * 类型化曲线后再转回 NURBS 应当逐字段一致；不一致时调用方再走采样偏差。
 */
export function nurbsShapesEquivalent(
  a: GeoNurbsCurveShape,
  b: GeoNurbsCurveShape,
  tolerance: number = CURVE_TYPE_TOLERANCE,
): boolean {
  if (a.degree !== b.degree) return false
  if (a.periodic !== b.periodic) return false
  if (a.controlPoints.length !== b.controlPoints.length) return false
  if (a.knots.length !== b.knots.length) return false
  if (a.multiplicities.length !== b.multiplicities.length) return false
  let scale = 1
  for (const pole of a.controlPoints) scale = Math.max(scale, lengthOf(pole))
  for (const pole of b.controlPoints) scale = Math.max(scale, lengthOf(pole))
  const tol = linearTolerance(tolerance, scale)
  for (let index = 0; index < a.controlPoints.length; index += 1) {
    const left = a.controlPoints[index]
    const right = b.controlPoints[index]
    if (left === undefined || right === undefined) return false
    if (!(distanceOf(left, right) <= tol)) return false
  }
  for (let index = 0; index < a.knots.length; index += 1) {
    const left = a.knots[index]
    const right = b.knots[index]
    if (left === undefined || right === undefined) return false
    if (Math.abs(left - right) > NURBS_COMPARE_KNOT_EPSILON * Math.max(1, Math.abs(left))) {
      return false
    }
  }
  for (let index = 0; index < a.multiplicities.length; index += 1) {
    if (a.multiplicities[index] !== b.multiplicities[index]) return false
  }
  if (a.weights !== undefined || b.weights !== undefined) {
    const count = Math.max(a.weights?.length ?? 0, b.weights?.length ?? 0)
    if ((a.weights?.length ?? 0) !== (b.weights?.length ?? 0)) return false
    for (let index = 0; index < count; index += 1) {
      const left = a.weights?.[index] ?? 1
      const right = b.weights?.[index] ?? 1
      if (Math.abs(left - right) > NURBS_COMPARE_KNOT_EPSILON * Math.max(1, Math.abs(left))) {
        return false
      }
    }
  }
  return true
}

/**
 * 逐点采样偏差：在归一化参数 t 上同时求值两条 NURBS，返回最大点距（m）。
 *
 * 两条曲线必须由同一套构造口径生成（参数化一致），这正是 v5 迁移的场景：
 * 旧 NURBS 与新类型化曲线的 NURBS 表示同源，采样比对能发现"提示被改坏"
 * 的几何偏差。参数化不同的曲线不做这种逐点比较（无意义），迁移里也不会出现。
 */
export function nurbsShapeMaxDeviation(
  candidate: GeoNurbsCurveShape,
  reference: GeoNurbsCurveShape,
  samples = 64,
): number | undefined {
  const count = Math.min(Math.max(Math.floor(samples), 8), 2048)
  let maximum = 0
  for (let index = 0; index <= count; index += 1) {
    const t = index / count
    const left = evaluateNurbsCurve(candidate, t)
    const right = evaluateNurbsCurve(reference, t)
    if (left === undefined || right === undefined) return undefined
    maximum = Math.max(maximum, distanceOf(left, right))
  }
  return maximum
}
