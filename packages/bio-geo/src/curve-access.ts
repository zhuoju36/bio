/**
 * NURBS 曲线的分类器与查询门面（曲线统一 Stage 1）。
 *
 * 曲线统一后文档只存 `nurbs-curve`；本模块回答三个问题：
 * 1. **这条 NURBS 是哪种初等曲线？** —— `classifyNurbsCurve`：按
 *    line → polyline → circle → arc → ellipse → spline 的顺序反推 `primitive`；
 *    认不出（自由 NURBS）返回 undefined。
 * 2. **它带的提示可信吗？** —— `curvePrimitive`：有 `primitive` 时用分类结果
 *    在容差内比对，一致才返回提示；不一致/无提示返回分类结果。**不抛错**。
 * 3. **统一的查询入口** —— `curveKindOf` / `curveEndpoints` / `curveClosestPoint`，
 *    以及底层精确求值 `evaluateNurbsCurve`。
 *
 * 分类口径（为什么这样能"精确反推"）：
 * - 构造器（`curve-build.ts`）产出的都是**规范形**：一次曲线的极点就是顶点；
 *   圆/椭圆是周期二次、内部节点重数 2（每段独立 90° 有理二次弧）；圆弧是
 *   等分 clamped 二次（节点重数 [3,2,...,3]）；样条是三次、内部重数 3。
 *   这些结构让"段 ↔ 极点 + 权"一一对应，反推不需要拟合/迭代。
 * - 圆锥曲线段用**仿射像**解析：有理二次段 (P0,w0,P1,w1,P2,w2)（w0=w2=1、
 *   w1=cosα）是单位圆 θ∈[0,2α] 在某个仿射 A 下的像；由
 *   `P1−P0 = tanα·A(0,1)`、`P2 = C + cos2α·A(1,0) + sin2α·A(0,1)` 解出圆心/中心
 *   C 和 A(1,0)/A(0,1)，再对 A 做 2×2 SVD 得到长短轴与转角。全程只用极点/权，
 *   不采样拟合；采样只用来**校验**反推结果（整条曲线是否真落在该圆锥上）。
 * - 求值用 OCCT 同口径：周期曲线先按 `BSplCLib::Unperiodize` 展成非周期
 *   （两端各补 `degree+1-mults[0]` 个节点与极点），再走 de Boor。该展开与 OCCT
 *   `Geom_BSplineCurve` 的求值在开发期逐点比对过（误差 ≤1e-15）。
 */
import type {
  GeoCurvePrimitive,
  GeoCurvePrimitiveKind,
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
  scaleVec,
  splineToNurbs,
  subtractVec,
  TWO_PI,
  type GeoNurbsCurveShape,
} from './curve-build.ts'

/**
 * 分类/比对的默认长度容差（m）。
 *
 * 文档校验会传文档容差（默认 1e-6）；这里给 1e-9，用于 `curvePrimitive` 这种
 * "没有文档上下文"的调用——比默认文档容差更严，宁可返回 undefined 也不给出
 * 一个和 NURBS 差到容差量级的提示。
 */
export const NURBS_PRIMITIVE_TOLERANCE = 1e-9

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

/** 方向（单位向量）夹角：`|atan2(sinΔ, cosΔ)|` ∈ [0, π]。 */
function angleDistance(a: number, b: number): number {
  return Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)))
}

function directionCross(normalA: Vec3, normalB: Vec3): number | undefined {
  const a = normalizeVec(normalA)
  const b = normalizeVec(normalB)
  if (a === undefined || b === undefined) return undefined
  return lengthOf(crossVec(a, b))
}

function sameDirection(normalA: Vec3, normalB: Vec3, tolerance: number): boolean {
  const cross = directionCross(normalA, normalB)
  if (cross === undefined) return false
  const a = normalizeVec(normalA)
  const b = normalizeVec(normalB)
  if (a === undefined || b === undefined) return false
  return cross <= tolerance && dotVec(a, b) > 0
}

/** 方向忽略正负（平面的法向对闭合圆/椭圆只是朝向，不是行进方向）。 */
function parallelDirection(normalA: Vec3, normalB: Vec3, tolerance: number): boolean {
  const cross = directionCross(normalA, normalB)
  if (cross === undefined) return false
  return cross <= tolerance
}

function classifyLine(curve: GeoNurbsCurveShape): GeoCurvePrimitive | undefined {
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

function classifyPolyline(curve: GeoNurbsCurveShape): GeoCurvePrimitive | undefined {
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
): GeoCurvePrimitive | undefined {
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

  if (closed) {
    if (circular) {
      const radius = (axes.major + axes.minor) / 2
      return { kind: 'circle', center: copyVec(center), normal, radius }
    }
    const rotation = ellipseRotation(normal, axes.direction)
    return {
      kind: 'ellipse',
      center: copyVec(center),
      normal,
      majorRadius: axes.major,
      minorRadius: axes.minor,
      rotation,
    }
  }

  // 开放的椭圆弧没有对应的 primitive（ellipse 提示表示**整**椭圆），退回 undefined。
  if (!circular) return undefined
  const radius = (axes.major + axes.minor) / 2
  // 校验扫角与端点一致：起止点都应在「起点角 + 累计扫角」上。
  const { u, v } = planeBasis(normal)
  const startAngle = normalizeAngle(
    Math.atan2(dotVec(subtractVec(startPoint, center), v), dotVec(subtractVec(startPoint, center), u)),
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

/** 长轴方向 → 相对 `planeBasis(normal)` 的 rotation（弧度，[0,2π)）。 */
function ellipseRotation(normal: Vec3, majorDirection: Vec3): number {
  const { u, v } = planeBasis(normal)
  return normalizeAngle(Math.atan2(dotVec(majorDirection, v), dotVec(majorDirection, u)))
}

/**
 * 样条反推：要求三次、非有理（或全等权）、内部节点重数 3（开放端 4），
 * 且**重建结果与输入一致**——只有真的按 Catmull-Rom 摆出来的曲线才认。
 *
 * 只按"结构像三次分片"就返回 spline 会制造一个可疑的提示：任意三次 NURBS
 * 都能被误读成某个拟合点序列的插值，重建后却是另一条曲线。用重建比对把
 * "恰好是 Catmull-Rom 插值"和"只是同为三次"分开。
 */
function classifySpline(
  curve: GeoNurbsCurveShape,
  tolerance: number,
): GeoCurvePrimitive | undefined {
  if (curve.degree !== 3) return undefined
  const poles = curve.controlPoints
  const knots = curve.knots
  const multiplicities = curve.multiplicities
  const weights = curve.weights
  if (knots.length !== multiplicities.length || knots.length < 2) return undefined
  if (weights !== undefined) {
    if (weights.length !== poles.length) return undefined
    for (const weight of weights) {
      if (!(Math.abs(weight - 1) <= 1e-12)) return undefined
    }
  }
  const spans = knots.length - 1
  let closed = false
  let fitPoints: Vec3[]
  if (curve.periodic) {
    if (multiplicities.some((multiplicity) => multiplicity !== 3)) return undefined
    if (poles.length !== 3 * spans) return undefined
    closed = true
    fitPoints = []
    for (let span = 0; span < spans; span += 1) {
      const point = poles[3 * span]
      if (point === undefined) return undefined
      fitPoints.push(point)
    }
  } else {
    if (multiplicities[0] !== 4 || multiplicities[multiplicities.length - 1] !== 4) {
      return undefined
    }
    for (let index = 1; index < multiplicities.length - 1; index += 1) {
      if (multiplicities[index] !== 3) return undefined
    }
    if (poles.length !== 3 * spans + 1) return undefined
    fitPoints = []
    for (let span = 0; span <= spans; span += 1) {
      const point = poles[3 * span]
      if (point === undefined) return undefined
      fitPoints.push(point)
    }
  }
  const rebuilt = splineToNurbs(fitPoints, closed)
  if (rebuilt === undefined) return undefined
  if (!sameNurbsShape(rebuilt, curve, tolerance)) return undefined
  return {
    kind: 'spline',
    fitPoints: fitPoints.map(copyVec),
    closed,
  }
}

/** 两条 NURBS 的"同一控制网"比对（分类重建校验用）。 */
function sameNurbsShape(
  rebuilt: GeoNurbsCurveShape,
  curve: GeoNurbsCurveShape,
  tolerance: number,
): boolean {
  if (rebuilt.degree !== curve.degree) return false
  if (rebuilt.periodic !== curve.periodic) return false
  const rebuiltPoles = rebuilt.controlPoints
  const poles = curve.controlPoints
  if (rebuiltPoles.length !== poles.length) return false
  if (rebuilt.knots.length !== curve.knots.length) return false
  if (rebuilt.multiplicities.length !== curve.multiplicities.length) return false
  let scale = 1
  for (const pole of poles) scale = Math.max(scale, lengthOf(pole))
  const tol = linearTolerance(tolerance, scale)
  for (let index = 0; index < poles.length; index += 1) {
    const expected = rebuiltPoles[index]
    const actual = poles[index]
    if (expected === undefined || actual === undefined) return false
    if (!(distanceOf(expected, actual) <= tol)) return false
  }
  for (let index = 0; index < curve.knots.length; index += 1) {
    const expected = rebuilt.knots[index]
    const actual = curve.knots[index]
    if (expected === undefined || actual === undefined) return false
    if (Math.abs(expected - actual) > 1e-12 * Math.max(1, Math.abs(expected))) return false
  }
  for (let index = 0; index < curve.multiplicities.length; index += 1) {
    if (rebuilt.multiplicities[index] !== curve.multiplicities[index]) return false
  }
  const rebuiltWeights = rebuilt.weights
  const weights = curve.weights
  if (rebuiltWeights !== undefined || weights !== undefined) {
    const count = Math.max(rebuiltWeights?.length ?? 0, weights?.length ?? 0)
    for (let index = 0; index < count; index += 1) {
      const expected = rebuiltWeights?.[index] ?? 1
      const actual = weights?.[index] ?? 1
      if (Math.abs(expected - actual) > 1e-12 * Math.max(1, Math.abs(expected))) return false
    }
  }
  return true
}

/**
 * 从 NURBS 反推初等曲线提示；认不出返回 undefined。
 *
 * 顺序 line → polyline → circle → arc → ellipse → spline；`tolerance` 是长度容差
 * （m），缺省 1e-9。分类只读极点/权/节点，不做采样拟合；采样只用于校验反推
 * 结果，因此"恰好落在圆锥上"的曲线才可能拿到 circle/arc/ellipse 提示。
 */
export function classifyNurbsCurve(
  curve: GeoNurbsCurveShape,
  tolerance: number = NURBS_PRIMITIVE_TOLERANCE,
): GeoCurvePrimitive | undefined {
  if (!Number.isFinite(tolerance) || tolerance < 0) return undefined
  const line = classifyLine(curve)
  if (line !== undefined) return line
  const polyline = classifyPolyline(curve)
  if (polyline !== undefined) return polyline
  const conic = classifyConic(curve, tolerance)
  if (conic !== undefined) return conic
  return classifySpline(curve, tolerance)
}

/**
 * 曲线提示门面：有 `primitive` 且与分类结果在容差内一致时返回提示，否则返回
 * 分类结果（可能 undefined）。**不抛错**——坏提示不能阻断读取几何。
 *
 * 为什么以分类结果为准：提示是派生数据，可能与 NURBS 不同步（旧数据、手改、
 * 编辑后忘记重算）。直接信任提示会让捕捉/offset 用到错误参数。
 */
export function curvePrimitive(
  curve: GeoNurbsCurveShape,
  tolerance: number = NURBS_PRIMITIVE_TOLERANCE,
): GeoCurvePrimitive | undefined {
  const classified = classifyNurbsCurve(curve, tolerance)
  const stored = curve.primitive
  if (stored !== undefined && classified !== undefined) {
    if (curvePrimitiveEquivalent(stored, classified, tolerance)) return stored
  }
  return classified
}

/** 曲线种类：有提示/能分类时返回初等种类，自由 NURBS 返回 `'nurbs'`。 */
export function curveKindOf(
  curve: GeoNurbsCurveShape,
  tolerance: number = NURBS_PRIMITIVE_TOLERANCE,
): GeoCurvePrimitiveKind | 'nurbs' {
  return curvePrimitive(curve, tolerance)?.kind ?? 'nurbs'
}

/** 曲线首尾点（闭合曲线首尾同点）。坏数据返回 undefined，不抛错。 */
export function curveEndpoints(
  curve: GeoNurbsCurveShape,
): { start: Vec3; end: Vec3 } | undefined {
  const start = evaluateNurbsCurve(curve, 0)
  const end = evaluateNurbsCurve(curve, 1)
  if (start === undefined || end === undefined) return undefined
  return { start: copyVec(start), end: copyVec(end) }
}

/**
 * 曲线上的最近点：先均匀采样定位候选区间，再在区间上做黄金分割细化。
 *
 * 为什么不用解析投影：曲线可能是任意 NURBS（自由曲线），解析投影需要解高次
 * 方程；捕捉只需要"足够准 + 稳定"，采样 + 一维极小化没有收敛失败的分支。
 * 返回的 `parameter` 是归一化参数 t∈[0,1]。
 */
export function curveClosestPoint(
  curve: GeoNurbsCurveShape,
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
    const point = evaluateNurbsCurve(curve, t)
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
    const leftPoint = evaluateNurbsCurve(curve, left)
    const rightPoint = evaluateNurbsCurve(curve, right)
    if (leftPoint === undefined || rightPoint === undefined) break
    if (distanceOf(leftPoint, target) <= distanceOf(rightPoint, target)) {
      high = right
    } else {
      low = left
    }
  }
  const refinedT = (low + high) / 2
  const refinedPoint = evaluateNurbsCurve(curve, refinedT) ?? bestPoint
  return {
    point: copyVec(refinedPoint),
    parameter: refinedT,
    distance: distanceOf(refinedPoint, target),
  }
}

/* ─────────────── 提示等价（校验器用） ─────────────── */

function primitiveScale(primitive: GeoCurvePrimitive): number {
  switch (primitive.kind) {
    case 'line':
      return Math.max(1, lengthOf(primitive.start), lengthOf(primitive.end))
    case 'polyline': {
      let scale = 1
      for (const vertex of primitive.vertices) scale = Math.max(scale, lengthOf(vertex))
      return scale
    }
    case 'circle':
      return Math.max(1, lengthOf(primitive.center), primitive.radius)
    case 'arc':
      return Math.max(1, lengthOf(primitive.center), primitive.radius)
    case 'ellipse':
      return Math.max(1, lengthOf(primitive.center), primitive.majorRadius)
    case 'spline': {
      let scale = 1
      for (const point of primitive.fitPoints) scale = Math.max(scale, lengthOf(point))
      return scale
    }
  }
}

function pointVector(primitive: GeoCurvePrimitive): number[] {
  switch (primitive.kind) {
    case 'line':
      return [...primitive.start, ...primitive.end]
    case 'polyline':
      return primitive.vertices.flat()
    case 'circle':
    case 'arc':
      return [...primitive.center, ...primitive.normal]
    case 'ellipse':
      return [...primitive.center, ...primitive.normal, primitive.majorRadius, primitive.minorRadius]
    case 'spline':
      return primitive.fitPoints.flat()
  }
}

function shapeIsFinite(primitive: GeoCurvePrimitive): boolean {
  const values = pointVector(primitive)
  return values.every((value) => Number.isFinite(value))
}

/**
 * 两条提示是否描述同一几何（容差内）。用于校验"primitive 与分类结果一致"。
 *
 * 闭合圆/椭圆的法向只是平面朝向，允许整体反号；弧的法向决定行进方向，必须同向。
 * 角度按模 2π 比较，弧的扫角按 `normalizePositive(end−start)` 比较（350°→370°
 * 与 350°→10° 是同一段弧）。
 */
export function curvePrimitiveEquivalent(
  a: GeoCurvePrimitive,
  b: GeoCurvePrimitive,
  tolerance: number = NURBS_PRIMITIVE_TOLERANCE,
): boolean {
  if (a.kind !== b.kind) return false
  if (!shapeIsFinite(a) || !shapeIsFinite(b)) return false
  const scale = Math.max(primitiveScale(a), primitiveScale(b))
  const tol = linearTolerance(tolerance, scale)
  const directionTolerance = Math.max(1e-12, Math.min(1e-3, tol))
  switch (a.kind) {
    case 'line': {
      if (b.kind !== 'line') return false
      return distanceOf(a.start, b.start) <= tol && distanceOf(a.end, b.end) <= tol
    }
    case 'polyline': {
      if (b.kind !== 'polyline') return false
      if (a.closed !== b.closed) return false
      if (a.vertices.length !== b.vertices.length) return false
      for (let index = 0; index < a.vertices.length; index += 1) {
        const expected = a.vertices[index]
        const actual = b.vertices[index]
        if (expected === undefined || actual === undefined) return false
        if (distanceOf(expected, actual) > tol) return false
      }
      return true
    }
    case 'circle': {
      if (b.kind !== 'circle') return false
      return (
        distanceOf(a.center, b.center) <= tol &&
        Math.abs(a.radius - b.radius) <= tol &&
        parallelDirection(a.normal, b.normal, directionTolerance)
      )
    }
    case 'arc': {
      if (b.kind !== 'arc') return false
      if (distanceOf(a.center, b.center) > tol) return false
      if (Math.abs(a.radius - b.radius) > tol) return false
      if (!sameDirection(a.normal, b.normal, directionTolerance)) return false
      const startError = angleDistance(a.startAngle, b.startAngle) * a.radius
      const sweepA = normalizeSweep(a.startAngle, a.endAngle)
      const sweepB = normalizeSweep(b.startAngle, b.endAngle)
      const sweepError = angleDistance(sweepA, sweepB) * a.radius
      return startError <= tol && sweepError <= tol
    }
    case 'ellipse': {
      if (b.kind !== 'ellipse') return false
      if (distanceOf(a.center, b.center) > tol) return false
      if (Math.abs(a.majorRadius - b.majorRadius) > tol) return false
      if (Math.abs(a.minorRadius - b.minorRadius) > tol) return false
      // 长轴是无向直线：rotation 差 π 表示同一椭圆（长短轴定义唯一，major≥minor）。
      const axisA = ellipseMajorAxisDirection(a.normal, a.rotation)
      const axisB = ellipseMajorAxisDirection(b.normal, b.rotation)
      if (axisA === undefined || axisB === undefined) return false
      const cross = lengthOf(crossVec(axisA, axisB))
      return cross <= directionTolerance
    }
    case 'spline': {
      if (b.kind !== 'spline') return false
      if (a.closed !== b.closed) return false
      if (a.fitPoints.length !== b.fitPoints.length) return false
      for (let index = 0; index < a.fitPoints.length; index += 1) {
        const expected = a.fitPoints[index]
        const actual = b.fitPoints[index]
        if (expected === undefined || actual === undefined) return false
        if (distanceOf(expected, actual) > tol) return false
      }
      return true
    }
  }
}

function normalizeSweep(startAngle: number, endAngle: number): number {
  const sweep = (endAngle - startAngle) % TWO_PI
  return sweep <= 0 ? sweep + TWO_PI : sweep
}

function ellipseMajorAxisDirection(
  normal: Vec3,
  rotation: number,
): Vec3 | undefined {
  const unitNormal = normalizeVec(normal)
  if (unitNormal === undefined) return undefined
  const { u, v } = planeBasis(unitNormal)
  return normalizeVec(
    addVec(scaleVec(u, Math.cos(rotation)), scaleVec(v, Math.sin(rotation))),
  )
}
