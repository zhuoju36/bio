/**
 * 3dm `NurbsCurve` ↔ 文档 `nurbs-curve` 的**精确**转换（曲线统一 Stage 2）。
 *
 * wasm 路径导入时不再把 NURBS 曲线降级成拟合点样条：这里把 rhino3dm 的
 * 极点/权/节点原样读出来，再按 `bio-geo` 的节点重数口径（OCCT 同口径）落成
 * `GeoNurbsCurveShape`；导出时反向写回 rhino3dm，几何不经过拟合。
 *
 * 两个关键约定：
 *
 * 1. **rhino3dm/OpenNURBS 的节点表比标准 B 样条短 2 个**：`ON_NurbsCurve`
 *    的 `KnotCount() = order + cv_count - 2`，标准完整节点向量长度是
 *    `cv_count + order`。OpenNURBS 用 `ON_SuperfluousKnot` 在两端各补一个
 *    “多余节点”，本文件按同一公式还原完整向量，再分组得到
 *    `knots + multiplicities`。clamped 曲线（线/弧/样条/9 极点圆）还原后正好
 *    是首尾各 `degree+1` 重的标准 clamped 节点。
 *
 * 2. **周期曲线有两种来源**：OpenNURBS 的周期表示（首部 `degree` 个极点与
 *    尾部重复、节点带周期窗口）以及文档里 `periodic: true` 的周期口径
 *    （`sum(mults) - mults[0] = poles`，首尾重数相等）。前者按“窗口”转成后者
 *    （要求窗口首尾重数都为 1，OpenNURBS 的周期曲线满足）；后者导出时先
 *    `unperiodize` 成非周期曲线，再在两端插节点到满重数（`clampShape`），
 *    直接写回 OpenNURBS（不做 clamped 化）；重新导入时“首尾极点重合 +
 *    端点满重数”会被还原成周期表示。
 *
 * 任何一步无法精确表示（非周期非 clamped 且插节点失败、极点重复等）返回
 * `undefined`，由调用方决定告警/采样兜底，绝不静默改变几何。
 */

import type { GeoNurbsCurveShape, Vec3 } from '@building-in-one/bio-geo'
import type { NurbsCurve } from 'rhino3dm'

import { lengthOf, subtractVec } from './basis.ts'
import type { EmbindDisposer } from './dispose.ts'
import type { RhinoModule } from './rhino.ts'

/** 单个区间的容差：比较节点/极点是否重合时用（米）。 */
const EPSILON = 1e-9

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function copyVec(point: Vec3): Vec3 {
  return [point[0], point[1], point[2]]
}

/** 完整节点向量（flat）：按重数展开 `knots`。 */
function flattenKnots(shape: GeoNurbsCurveShape): number[] | undefined {
  const knots = shape.knots
  const multiplicities = shape.multiplicities
  if (knots.length !== multiplicities.length || knots.length < 2) return undefined
  const flat: number[] = []
  for (let index = 0; index < knots.length; index += 1) {
    const knot = knots[index]
    const multiplicity = multiplicities[index]
    if (knot === undefined || multiplicity === undefined) return undefined
    if (!isFiniteNumber(knot) || !Number.isInteger(multiplicity) || multiplicity < 1) {
      return undefined
    }
    for (let repeat = 0; repeat < multiplicity; repeat += 1) flat.push(knot)
  }
  return flat
}

/** 把完整节点向量按“相等即同值”分组回 `knots + multiplicities`。 */
function groupKnots(flat: readonly number[]): { knots: number[]; multiplicities: number[] } | undefined {
  if (flat.length < 2) return undefined
  const knots: number[] = []
  const multiplicities: number[] = []
  for (const knot of flat) {
    if (!isFiniteNumber(knot)) return undefined
    const previous = knots[knots.length - 1]
    if (previous !== undefined && knot === previous) {
      multiplicities[multiplicities.length - 1] = (multiplicities[multiplicities.length - 1] ?? 0) + 1
      continue
    }
    knots.push(knot)
    multiplicities.push(1)
  }
  return { knots, multiplicities }
}

/**
 * 周期 → 非周期展开（与 `bio-geo` `curve-access.ts` 的 `unperiodize` 同构）。
 *
 * 只在导出/夹紧时用：展开后的曲线在 `[knots[0], knots[last]]` 上与周期曲线
 * 完全一致，且不引入重复极点。
 */
function unperiodizeShape(shape: GeoNurbsCurveShape): GeoNurbsCurveShape | undefined {
  const degree = shape.degree
  const poles = shape.controlPoints
  const knots = shape.knots
  const multiplicities = shape.multiplicities
  if (knots.length !== multiplicities.length || knots.length < 2) return undefined
  const firstMultiplicity = multiplicities[0]
  const lastMultiplicity = multiplicities[multiplicities.length - 1]
  if (firstMultiplicity === undefined || lastMultiplicity === undefined) return undefined
  if (firstMultiplicity !== lastMultiplicity) return undefined
  if (!(firstMultiplicity >= 1 && firstMultiplicity <= degree)) return undefined
  let total = 0
  for (const multiplicity of multiplicities) total += multiplicity
  if (total - firstMultiplicity !== poles.length) return undefined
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

  const nextPoles: Vec3[] = poles.map(copyVec)
  const weights = shape.weights
  const nextWeights: number[] | undefined = weights === undefined ? undefined : [...weights]
  for (let index = 0; index < extra; index += 1) {
    const pole = poles[index]
    if (pole === undefined) return undefined
    nextPoles.push(copyVec(pole))
    if (nextWeights !== undefined) {
      const weight = weights?.[index]
      if (weight === undefined) return undefined
      nextWeights.push(weight)
    }
  }
  const base = {
    kind: 'nurbs-curve' as const,
    degree,
    controlPoints: nextPoles,
    knots: nextKnots,
    multiplicities: nextMultiplicities,
    periodic: false,
  }
  return nextWeights === undefined ? base : { ...base, weights: nextWeights }
}

/**
 * OpenNURBS 的“多余节点”（`ON_SuperfluousKnot` 同口径）：节点表只存完整向量
 * 去掉首尾各一个，还原时用区间间距外推两端。
 */
function superfluousKnot(
  order: number,
  cvCount: number,
  stored: readonly number[],
  end: boolean,
): number {
  const knotCount = order + cvCount - 2
  const raw = stored[end ? knotCount - 1 : 0]
  if (raw === undefined) return Number.NaN
  let knot = raw
  if (order > 2 && cvCount >= 2 * order - 2 && cvCount >= 6) {
    if (end) {
      if ((stored[cvCount - 1] ?? Number.NaN) < (stored[knotCount - 1] ?? Number.NaN)) {
        knot += (stored[order + 1] ?? 0) - (stored[order] ?? 0)
      }
    } else if ((stored[0] ?? Number.NaN) < (stored[order - 2] ?? Number.NaN)) {
      knot -= (stored[cvCount - order + 1] ?? 0) - (stored[cvCount - order] ?? 0)
    }
  }
  return knot
}

/** 读取 OpenNURBS 的节点表并按完整向量分组；节点表口径不认识时返回 undefined。 */
function readFullKnots(
  curve: NurbsCurve,
  order: number,
  cvCount: number,
  disposer: EmbindDisposer,
): { knots: number[]; multiplicities: number[] } | undefined {
  const list = disposer.track(curve.knots())
  const expected = order + cvCount - 2
  if (list.count !== expected) return undefined
  const stored: number[] = []
  for (let index = 0; index < list.count; index += 1) {
    const knot = list.get(index)
    if (!isFiniteNumber(knot)) return undefined
    stored.push(knot)
  }
  const full = [
    superfluousKnot(order, cvCount, stored, false),
    ...stored,
    superfluousKnot(order, cvCount, stored, true),
  ]
  return groupKnots(full)
}

/** 读取控制点/权；`rational` 为 false 时权统一按 1。 */
function readControlPoints(
  curve: NurbsCurve,
  metersPerUnit: number,
  disposer: EmbindDisposer,
): { poles: Vec3[]; weights: number[] | undefined } | undefined {
  const points = disposer.track(curve.points())
  const poles: Vec3[] = []
  const rawWeights: number[] = []
  for (let index = 0; index < points.count; index += 1) {
    const point = points.get(index)
    const x = point[0]
    const y = point[1]
    const z = point[2]
    if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) return undefined
    poles.push([x * metersPerUnit, y * metersPerUnit, z * metersPerUnit])
    const weight = point[3]
    rawWeights.push(isFiniteNumber(weight) ? weight : 1)
  }
  if (curve.isRational !== true) return { poles, weights: undefined }
  // 全 1 权等价于非有理曲线：省掉 weights，让分类器/内核走非有理路径。
  const uniform = rawWeights.every((weight) => Math.abs(weight - 1) <= EPSILON)
  return uniform ? { poles, weights: undefined } : { poles, weights: rawWeights }
}

/** 两个极点是否在容差内重合（文档校验禁止重复极点）。 */
function hasDuplicatePoles(poles: readonly Vec3[], tolerance: number): boolean {
  for (let left = 0; left < poles.length; left += 1) {
    const a = poles[left]
    if (a === undefined) return true
    for (let right = left + 1; right < poles.length; right += 1) {
      const b = poles[right]
      if (b === undefined) return true
      if (lengthOf(subtractVec(a, b)) <= tolerance) return true
    }
  }
  return false
}

/**
 * 非周期 clamped 曲线 → 周期表示：要求首尾极点重合、首尾节点重数都是
 * `degree+1`。去掉重复末极点、把首尾重数各减 1，就得到
 * `sum(mults) - mults[0] = poles` 的周期口径（几何不变：闭合曲线只是把
 * 起终点认成同一个）。
 */
function closedShapeAsPeriodic(shape: GeoNurbsCurveShape, tolerance: number): GeoNurbsCurveShape | undefined {
  const degree = shape.degree
  const poles = shape.controlPoints
  const knots = shape.knots
  const multiplicities = shape.multiplicities
  const first = poles[0]
  const last = poles[poles.length - 1]
  if (first === undefined || last === undefined) return undefined
  if (lengthOf(subtractVec(first, last)) > tolerance) return undefined
  if (multiplicities[0] !== degree + 1 || multiplicities[multiplicities.length - 1] !== degree + 1) {
    return undefined
  }
  const nextPoles = poles.slice(0, -1).map(copyVec)
  const nextMultiplicities = [...multiplicities]
  nextMultiplicities[0] = (nextMultiplicities[0] ?? 0) - 1
  nextMultiplicities[nextMultiplicities.length - 1] =
    (nextMultiplicities[nextMultiplicities.length - 1] ?? 0) - 1
  if (nextMultiplicities[0] !== nextMultiplicities[nextMultiplicities.length - 1]) return undefined
  if (nextMultiplicities[0] !== degree) return undefined
  let total = 0
  for (const multiplicity of nextMultiplicities) total += multiplicity
  if (total - (nextMultiplicities[0] ?? 0) !== nextPoles.length) return undefined
  if (hasDuplicatePoles(nextPoles, tolerance)) return undefined
  const weights = shape.weights
  const base = {
    kind: 'nurbs-curve' as const,
    degree,
    controlPoints: nextPoles,
    knots: [...knots],
    multiplicities: nextMultiplicities,
    periodic: true,
  }
  return weights === undefined ? base : { ...base, weights: [...weights].slice(0, -1) }
}

/**
 * 读取 3dm NURBS 曲线为文档形状（米）。
 *
 * 返回 undefined 表示“这条曲线无法在文档口径里精确表示”，调用方应告警并
 * 用采样兜底（不能静默丢掉几何）。`tolerance` 是文档容差，用于闭合/重复极点
 * 判定。
 */
export function readNurbsShape(
  curve: NurbsCurve,
  metersPerUnit: number,
  tolerance: number,
  disposer: EmbindDisposer,
): GeoNurbsCurveShape | undefined {
  const order = curve.order
  const degree = order - 1
  if (!Number.isInteger(degree) || degree < 1) return undefined
  const read = readControlPoints(curve, metersPerUnit, disposer)
  if (read === undefined) return undefined
  const cvCount = read.poles.length
  if (cvCount < order) return undefined
  const grouped = readFullKnots(curve, order, cvCount, disposer)
  if (grouped === undefined) return undefined
  // 节点必须严格升序（文档口径；坏文件的非单调节点不能静默落文档）。
  for (let index = 1; index < grouped.knots.length; index += 1) {
    if (!((grouped.knots[index] ?? 0) > (grouped.knots[index - 1] ?? 0))) return undefined
  }

  if (curve.isPeriodic === true) {
    // OpenNURBS 周期表示：尾部 degree 个极点重复首部；节点窗口
    // [U[order-1], U[cv]] 正好是一个周期的不同节点。要求窗口首尾重数为 1
    // （OpenNURBS 的周期曲线满足；不满足的留给调用方采样兜底）。
    const unique = cvCount - degree
    if (unique < 1) return undefined
    const flat = flattenKnots({
      kind: 'nurbs-curve',
      degree,
      controlPoints: read.poles,
      knots: grouped.knots,
      multiplicities: grouped.multiplicities,
      periodic: false,
    })
    if (flat === undefined) return undefined
    const window = flat.slice(order - 1, cvCount + 1)
    if (window.length !== unique + 1) return undefined
    if (window[0] === window[1]) return undefined
    if (window[window.length - 1] === window[window.length - 2]) return undefined
    const windowGrouped = groupKnots(window)
    if (windowGrouped === undefined) return undefined
    if (windowGrouped.multiplicities[0] !== 1) return undefined
    if (windowGrouped.multiplicities[windowGrouped.multiplicities.length - 1] !== 1) return undefined
    if (hasDuplicatePoles(read.poles.slice(0, unique), tolerance)) return undefined
    const weights = read.weights === undefined ? undefined : read.weights.slice(0, unique)
    const base = {
      kind: 'nurbs-curve' as const,
      degree,
      controlPoints: read.poles.slice(0, unique).map(copyVec),
      knots: windowGrouped.knots,
      multiplicities: windowGrouped.multiplicities,
      periodic: true,
    }
    return weights === undefined ? base : { ...base, weights }
  }

  const lastIndex = grouped.multiplicities.length - 1
  if (grouped.multiplicities[0] !== degree + 1) return undefined
  if (grouped.multiplicities[lastIndex] !== degree + 1) return undefined
  const shape: GeoNurbsCurveShape = {
    kind: 'nurbs-curve',
    degree,
    controlPoints: read.poles.map(copyVec),
    knots: grouped.knots,
    multiplicities: grouped.multiplicities,
    periodic: false,
    ...(read.weights === undefined ? {} : { weights: read.weights }),
  }
  if (shape.knots.length !== shape.multiplicities.length) return undefined

  // 闭合曲线（首尾极点重合）→ 周期口径；这是导出闭合样条/任意闭合 NURBS 的
  // 重新导入路径，避免“重复极点”被文档校验拒绝。
  const periodic = closedShapeAsPeriodic(shape, tolerance)
  if (periodic !== undefined) return periodic

  if (hasDuplicatePoles(shape.controlPoints, tolerance)) return undefined
  return shape
}

/** 把文档形状写成 rhino3dm `NurbsCurve`；畸形/节点不自洽时返回 undefined。 */
export function writeNurbsShape(
  rhino: RhinoModule,
  shape: GeoNurbsCurveShape,
  disposer: EmbindDisposer,
): NurbsCurve | undefined {
  /*
   * 周期曲线先展开成一个周期的非周期曲线。**不做 clamped 化**：展开后的曲线
   * 首尾各带一个域外节点，OpenNURBS 会把“节点表去掉首尾各一个”的写法正确
   * 解释成 clamp 过的周期/闭合曲线（`isClampedStart/End` 由存储节点表判断），
   * 求值与重新导入都对得上；手动插节点反而会破坏周期性。
   */
  const target = shape.periodic ? unperiodizeShape(shape) : shape
  if (target === undefined) return undefined
  if (target.knots.length !== target.multiplicities.length) return undefined
  const flat = flattenKnots(target)
  if (flat === undefined) return undefined
  const poleCount = target.controlPoints.length
  const degree = target.degree
  if (flat.length !== poleCount + degree + 1) return undefined
  // OpenNURBS 节点表 = 完整向量去掉首尾各一个（见文件头约定 1）。
  const stored = flat.slice(1, flat.length - 1)
  const order = degree + 1
  const rational = target.weights !== undefined
  const curve = disposer.track(new rhino.NurbsCurve(3, rational, order, poleCount))
  if (curve === null || curve === undefined) return undefined
  const points = disposer.track(curve.points())
  for (let index = 0; index < poleCount; index += 1) {
    const pole = target.controlPoints[index]
    if (pole === undefined) return undefined
    const weight = rational ? target.weights?.[index] : 1
    if (weight === undefined || !isFiniteNumber(weight)) return undefined
    points.set(index, [pole[0], pole[1], pole[2], weight])
  }
  const knotList = disposer.track(curve.knots())
  for (let index = 0; index < stored.length; index += 1) {
    const knot = stored[index]
    if (knot === undefined) return undefined
    knotList.set(index, knot)
  }
  return curve
}
