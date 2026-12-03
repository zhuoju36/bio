/**
 * 圆/椭圆的精确 NURBS 表示（双向）。
 *
 * **为什么不用 rhino3dm 的 `Ellipse`/`Circle` 类**：当前钉住的 8.35.0 里
 * `Ellipse` 的构造器没有暴露（`new Ellipse(...)` 抛 “no accessible
 * constructor”），`Circle` 也只能构造平行于世界 XY 平面的圆。直接用
 * 有理二次 NURBS 写圆/椭圆是 OpenNURBS 自己的精确表示（9 个控制点、
 * 权重交替 1/√2、节点 0..2π），不依赖那两个残缺的绑定；导入时按同一
 * 结构反向识别，往返不丢几何。
 *
 * 该方法对**外部 Rhino 生成的圆/椭圆**同样适用：OpenNURBS 的
 * `ON_Ellipse::GetNurbForm` 产出的就是这套 9 点形式，所以导入不是只认
 * 自己写出的文件（识别失败仍会退化为样条/折线并告警，不会静默丢对象）。
 */

import type { NurbsCurve } from 'rhino3dm'

import type { Vec3 } from '@building-in-one/bio-geo'
import {
  addVec,
  crossVec,
  dotVec,
  lengthOf,
  normalizeAngle,
  normalizeVec,
  planeBasis,
  scaleVec,
  subtractVec,
  toVec3,
} from './basis.ts'
import type { EmbindDisposer } from './dispose.ts'
import type { RhinoModule } from './rhino.ts'

/** 整椭圆由 9 个控制点（首尾重合）表示。 */
export const CONIC_CONTROL_POINT_COUNT = 9

/** 有理二次圆/椭圆的中间权重：cos45° = √2/2。 */
const CONIC_WEIGHT = Math.SQRT1_2

const HALF_PI = Math.PI / 2

/** 节点向量与 OpenNURBS 的整圆/整椭圆一致：每段跨 90°，端点满重。 */
const CONIC_KNOTS: readonly number[] = [
  0,
  0,
  HALF_PI,
  HALF_PI,
  2 * HALF_PI,
  2 * HALF_PI,
  3 * HALF_PI,
  3 * HALF_PI,
  4 * HALF_PI,
  4 * HALF_PI,
]

/** 从 3dm 曲线反解出来的圆/椭圆参数（中心与法向均为米/单位向量）。 */
export interface ConicGeometry {
  readonly center: Vec3
  /** 单位法向。 */
  readonly normal: Vec3
  readonly majorRadius: number
  readonly minorRadius: number
  /** 长轴相对 `planeBasis(normal)` 的转角（弧度，`[0, 2π)`）。 */
  readonly rotation: number
  /** 长短轴在浮点误差内相等：按圆处理（圆的 `rotation` 无意义）。 */
  readonly isCircle: boolean
}

interface ControlPoint {
  readonly position: Vec3
  readonly weight: number
}

/**
 * 生成整圆/整椭圆的 9 个有理控制点。
 *
 * `u`/`v` 必须是平面内一对正交单位向量（v = normal × u，右手系）；
 * `u` 是**长轴**方向。
 */
function conicControlPoints(
  center: Vec3,
  u: Vec3,
  v: Vec3,
  majorRadius: number,
  minorRadius: number,
): ControlPoint[] {
  const major = scaleVec(u, majorRadius)
  const minor = scaleVec(v, minorRadius)
  const corners = [
    addVec(addVec(center, major), minor),
    addVec(addVec(center, scaleVec(major, -1)), minor),
    addVec(addVec(center, scaleVec(major, -1)), scaleVec(minor, -1)),
    addVec(addVec(center, major), scaleVec(minor, -1)),
  ]
  const points: ControlPoint[] = [
    { position: addVec(center, major), weight: 1 },
    { position: corners[0] ?? center, weight: CONIC_WEIGHT },
    { position: addVec(center, minor), weight: 1 },
    { position: corners[1] ?? center, weight: CONIC_WEIGHT },
    { position: addVec(center, scaleVec(major, -1)), weight: 1 },
    { position: corners[2] ?? center, weight: CONIC_WEIGHT },
    { position: addVec(center, scaleVec(minor, -1)), weight: 1 },
    { position: corners[3] ?? center, weight: CONIC_WEIGHT },
    { position: addVec(center, major), weight: 1 },
  ]
  return points
}

/**
 * 构造整圆/整椭圆的 NURBS 曲线。
 *
 * 参数非法（法向为零、半径非正）时返回 undefined，由调用方记 warning；
 * 这里不抛异常，因为“文档里有一个几何退化对象”属于可报告的数据问题。
 */
export function buildConicNurbs(
  rhino: RhinoModule,
  center: Vec3,
  normal: Vec3,
  majorRadius: number,
  minorRadius: number,
  rotation: number,
  disposer?: EmbindDisposer,
): NurbsCurve | undefined {
  if (!(majorRadius > 0) || !(minorRadius > 0)) return undefined
  const n = normalizeVec(normal)
  if (n === undefined) return undefined
  const basis = planeBasis(n)
  const cos = Math.cos(rotation)
  const sin = Math.sin(rotation)
  // 与 bio-geo 的 pointOnEllipse 同口径：长轴 = cosθ·u + sinθ·v。
  const majorAxis = normalizeVec(addVec(scaleVec(basis.u, cos), scaleVec(basis.v, sin)))
  if (majorAxis === undefined) return undefined
  const minorAxis = normalizeVec(crossVec(n, majorAxis))
  if (minorAxis === undefined) return undefined
  const controlPoints = conicControlPoints(center, majorAxis, minorAxis, majorRadius, minorRadius)

  const curve =
    disposer === undefined
      ? new rhino.NurbsCurve(3, true, 3, CONIC_CONTROL_POINT_COUNT)
      : disposer.track(new rhino.NurbsCurve(3, true, 3, CONIC_CONTROL_POINT_COUNT))
  const points = disposer === undefined ? curve.points() : disposer.track(curve.points())
  controlPoints.forEach((controlPoint, index) => {
    points.set(index, [
      controlPoint.position[0],
      controlPoint.position[1],
      controlPoint.position[2],
      controlPoint.weight,
    ])
  })
  const knots = disposer === undefined ? curve.knots() : disposer.track(curve.knots())
  CONIC_KNOTS.forEach((knot, index) => {
    knots.set(index, knot)
  })
  return curve
}

function midpoint(a: Vec3, b: Vec3): Vec3 {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
}

/**
 * 从 NURBS 曲线反解圆/椭圆参数。
 *
 * 只接受**整圆/整椭圆**（9 点、有理、首尾重合）；半椭圆、椭圆弧一律返回
 * undefined，交给调用方按样条处理并告警——把椭圆弧硬说成 ellipse 会让
 * 文档对象丢失“只是弧”的事实。
 *
 * 校验四个角控制点，避免把“恰好 9 个控制点的其它有理曲线”误判为椭圆。
 */
export function readConicNurbs(
  curve: NurbsCurve,
  disposer?: EmbindDisposer,
): ConicGeometry | undefined {
  if (curve.order !== 3 || !curve.isRational) return undefined
  const points = disposer === undefined ? curve.points() : disposer.track(curve.points())
  if (points.count !== CONIC_CONTROL_POINT_COUNT) return undefined

  const control: Vec3[] = []
  const weights: number[] = []
  for (let index = 0; index < CONIC_CONTROL_POINT_COUNT; index += 1) {
    const raw = points.get(index)
    const position = toVec3(raw)
    const weight = raw[3]
    if (position === undefined || weight === undefined || !Number.isFinite(weight)) return undefined
    control.push(position)
    weights.push(weight)
  }
  const first = control[0]
  const middle = control[4]
  const last = control[8]
  const p1 = control[1]
  const p2 = control[2]
  const p3 = control[3]
  const p5 = control[5]
  const p6 = control[6]
  const p7 = control[7]
  if (
    first === undefined ||
    middle === undefined ||
    last === undefined ||
    p1 === undefined ||
    p2 === undefined ||
    p3 === undefined ||
    p5 === undefined ||
    p6 === undefined ||
    p7 === undefined
  ) {
    return undefined
  }
  const tolerance = lengthOf(subtractVec(first, middle)) * 1e-9 + 1e-9
  if (lengthOf(subtractVec(first, last)) > tolerance) return undefined
  const expectedWeights = [1, CONIC_WEIGHT, 1, CONIC_WEIGHT, 1, CONIC_WEIGHT, 1, CONIC_WEIGHT, 1]
  for (let index = 0; index < expectedWeights.length; index += 1) {
    const expected = expectedWeights[index]
    const actual = weights[index]
    if (expected === undefined || actual === undefined) return undefined
    if (Math.abs(actual - expected) > 1e-9) return undefined
  }

  const center = midpoint(first, middle)
  const majorVector = subtractVec(first, center)
  const minorVector = subtractVec(p2, center)
  const radiusA = lengthOf(majorVector)
  const radiusB = lengthOf(minorVector)
  if (!(radiusA > 0) || !(radiusB > 0)) return undefined

  // 四个角点必须落在“中心 ± 长轴 ± 短轴”，否则只是普通有理曲线。
  const cornerTolerance = Math.max(radiusA, radiusB) * 1e-6 + 1e-9
  const expectedCorners = [
    addVec(addVec(center, majorVector), minorVector),
    addVec(addVec(center, scaleVec(majorVector, -1)), minorVector),
    addVec(addVec(center, scaleVec(majorVector, -1)), scaleVec(minorVector, -1)),
    addVec(addVec(center, majorVector), scaleVec(minorVector, -1)),
  ]
  const actualCorners = [p1, p3, p5, p7]
  for (let index = 0; index < expectedCorners.length; index += 1) {
    const expected = expectedCorners[index]
    const actual = actualCorners[index]
    if (expected === undefined || actual === undefined) return undefined
    if (lengthOf(subtractVec(expected, actual)) > cornerTolerance) return undefined
  }

  const normal = normalizeVec(crossVec(majorVector, minorVector))
  if (normal === undefined) return undefined
  const majorRadius = Math.max(radiusA, radiusB)
  const minorRadius = Math.min(radiusA, radiusB)
  const majorDirection = normalizeVec(radiusA >= radiusB ? majorVector : minorVector)
  if (majorDirection === undefined) return undefined
  const basis = planeBasis(normal)
  const rotation = normalizeAngle(
    Math.atan2(dotVec(majorDirection, basis.v), dotVec(majorDirection, basis.u)),
  )
  return {
    center,
    normal,
    majorRadius,
    minorRadius,
    rotation,
    isCircle: Math.abs(radiusA - radiusB) <= Math.max(radiusA, radiusB) * 1e-9,
  }
}
