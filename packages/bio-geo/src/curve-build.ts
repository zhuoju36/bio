/**
 * 曲线构造器：**类型化曲线**（v6）与它们的**精确有理 NURBS** 表示（内核/交换格式）。
 *
 * v6 起文档曲线是类型化 union（`line/arc/ellipse/polyline/polycurve/nurbs-curve`），
 * `kind` 就是几何类型本身。本模块同时提供两层能力：
 * 1. **类型化构造器**（`lineCurveShape` / `arcCurveShape` / `ellipseCurveShape` /
 *    `polylineCurveShape` / `polyCurveShape`）：只做参数与退化检查，不转 NURBS；
 *    保存/撤销/命中测试/属性面板都直接用它们。
 * 2. **精确 NURBS 转换**（`lineToNurbs` / `arcToNurbs` / …、`curveShapeToNurbs`）：
 *    按数学定义把类型化曲线写成极点 + 权 + 节点，供**尚未类型化的内核**
 *    （R3 才接 geom-rs typed 曲线）与 3dm/glTF 等交换格式使用，不是采样拟合。
 *
 * 为什么闭曲线用**周期**表示而不是"首尾极点重合"的 clamped 表示：
 * `bio-geo` 的 `nurbs-curve` 校验明确禁止重复极点。圆/椭圆/闭合折线的周期形式
 * 是 OCCT 自身口径（`sum(mults) - mults[0] = poles`），与 clamped 表示同一个几何。
 *
 * 所有 shape 构造器返回**不含 id/layerId** 的纯几何；id 与图层由调用方补。
 * 退化输入（半径非正、法向为零、点数不足、相邻点重合等）返回 `undefined`，
 * 不抛异常。
 */
import type {
  GeoArcCurveShape,
  GeoCurveShape,
  GeoEllipseCurveShape,
  GeoLineCurveShape,
  GeoNurbsCurveShape,
  GeoPolyCurveShape,
  GeoPolylineCurveShape,
  Vec3,
} from './types.ts'

export type { GeoNurbsCurveShape } from './types.ts'

/** 2π；与 `query.ts` 同值。 */
export const TWO_PI = Math.PI * 2

/** π/2：圆的单段有理二次表示固定切 4 段，每段 90°。 */
export const HALF_PI = Math.PI / 2

/**
 * 有理二次圆/椭圆的中间极点权：cos45° = √2/2。
 *
 * 90° 圆弧的二次有理 Bézier 是 (P0, w, P2)，P1 取两条切线交点、w = cos(半角)，
 * 半角 45° 时正好是 √2/2；这也与 OpenNURBS/OCCT 导出的圆/椭圆控制点一致。
 */
export const CONIC_WEIGHT = Math.SQRT1_2

/**
 * 构造器自用的退化阈值（m）。文档级校验用文档容差（默认 1e-6 m）；这里只拦
 * "数学上直接除零/极点重复"的输入。构造器拿不到文档容差（签名不带 document），
 * 所以用 1e-9：比默认容差更严，宁可先返回 undefined，也不产出必然校验失败的曲线。
 */
const DEGENERATE_EPSILON = 1e-9

/**
 * 长短轴相对差 ≤ 此值按圆处理（构造器与分类器共用，避免"构造说是椭圆、
 * 分类说是圆"的边界抖动）。
 *
 * 为什么不用文档容差：容差是长度量（默认 1e-6 m），拿它判长短轴会随半径缩放，
 * 同一份数据在不同容差下分类不同；这里要的是"几何上是不是圆"的稳定判据，
 * 用相对量 1e-9（提取误差约 1e-15，留 6 个数量级余量）。
 */
export const CONIC_CIRCULAR_EPSILON = 1e-9

/**
 * 扫角与整圈（2π）的判定阈值（弧度）。构造器与分类器共用：扫角落在 2π 的
 * 1e-12 内就按整圆处理，避免"构造是弧、分类是圆"的口径漂移。取 1e-12 而不是
 * 文档容差：容差是长度量，扫角是参数/角度量，不能混用；精确构造的浮点误差
 * 约 1e-15，留 3 个数量级余量。
 */
export const FULL_TURN_EPSILON = 1e-12

/* ─────────────── 向量工具（与 query.ts / bio-3dm basis.ts 同口径） ─────────────── */

export function addVec(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

export function subtractVec(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

export function scaleVec(vector: Vec3, factor: number): Vec3 {
  return [vector[0] * factor, vector[1] * factor, vector[2] * factor]
}

export function dotVec(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

export function crossVec(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

export function lengthOf(vector: Vec3): number {
  return Math.hypot(vector[0], vector[1], vector[2])
}

export function distanceOf(a: Vec3, b: Vec3): number {
  return lengthOf(subtractVec(a, b))
}

/** 归一化；零长（或非有限）返回 undefined，调用方按退化输入处理。 */
export function normalizeVec(vector: Vec3): Vec3 | undefined {
  const length = lengthOf(vector)
  if (!Number.isFinite(length) || !(length > 0)) return undefined
  return [vector[0] / length, vector[1] / length, vector[2] / length]
}

/**
 * 由法向构造平面内一组正交单位基 (u, v)，其中 `u × v = normal`。
 *
 * 与 `query.ts` 的 `planeBasis` 完全同口径（参考轴选 y 轴、太接近时改 x 轴）：
 * 圆/弧/椭圆的"起止角/转角"都相对这套基解释，两边必须一致，否则同一份数据在
 * 采样与分类里会差 90°。
 */
export function planeBasis(normal: Vec3): { u: Vec3; v: Vec3 } {
  const n = normalizeVec(normal)
  if (n === undefined) return { u: [1, 0, 0], v: [0, 1, 0] }
  const reference: Vec3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]
  const u = normalizeVec(crossVec(reference, n)) ?? [1, 0, 0]
  const v = crossVec(n, u)
  return { u, v }
}

/** 把任意角归一到 [0, 2π)。 */
export function normalizeAngle(angle: number): number {
  const wrapped = angle % TWO_PI
  return wrapped < 0 ? wrapped + TWO_PI : wrapped
}

/**
 * 逆时针扫角 (0, 2π]：`end - start` 为 0（或整圈）时按整圆 2π 处理。
 *
 * 弧的方向口径是"绕 normal 逆时针从 startAngle 到 endAngle"，因此
 * 350° → 10° 是 20° 小弧（跨 0/2π），10° → 350° 是 340° 大弧（>180°）。
 */
export function positiveSweep(startAngle: number, endAngle: number): number {
  const raw = endAngle - startAngle
  // 整圈用 startAngle + 2π 表示；浮点下差值可能比 2π 多出 1e-15，取模会变成
  // 一个接近 0 的正数，必须按“整圈”处理，否则圆会被误判成一段极短弧。
  if (raw >= TWO_PI - 1e-9) return TWO_PI
  const sweep = raw % TWO_PI
  return sweep <= 0 ? sweep + TWO_PI : sweep
}

/* ─────────────── 内部小工具 ─────────────── */

function isFiniteVec(point: Vec3): boolean {
  return (
    Number.isFinite(point[0]) && Number.isFinite(point[1]) && Number.isFinite(point[2])
  )
}

function copyVec(point: Vec3): Vec3 {
  return [point[0], point[1], point[2]]
}

/**
 * 两个构造器都需要的一段：在 (u, v) 基上按角度取圆/椭圆上的点。
 * `radius` 为标量时是圆；椭圆用两条半轴分别缩放。
 */
function pointOnConic(
  center: Vec3,
  u: Vec3,
  v: Vec3,
  majorRadius: number,
  minorRadius: number,
  angle: number,
): Vec3 {
  return addVec(
    center,
    addVec(
      scaleVec(u, majorRadius * Math.cos(angle)),
      scaleVec(v, minorRadius * Math.sin(angle)),
    ),
  )
}

/**
 * 整圆/整椭圆的有理二次表示：4 段 90°、每段 3 个控制点、相邻段共享角点，所以
 * 极点 8 个（周期形式）；权的模式是 1, √2/2, 1, √2/2, ...
 *
 * 常见的 clamped 写法是 9 个极点（首尾是同一个圆上点），但校验禁止重复极点，
 * 所以这里必须用周期形式；两者是同一个几何、同一组权。
 *
 * 节点取 `[0, π/2, π, 3π/2, 2π]`、重数全 2：**段边界处的参数值就是平面基上的
 * 角度**，分类器读节点跨度即可拿到扫角、读首尾极点即可拿到起止角；段内部是有理
 * 二次参数（与角度不是线性关系，但几何精确——t=0.5 的段中点正好是半角点）。
 * 周期重数 2 = degree 让每段都是独立的二次 Bézier（G¹ 拼接的圆）。
 */
function conicNurbs(
  center: Vec3,
  u: Vec3,
  v: Vec3,
  majorRadius: number,
  minorRadius: number,
): GeoNurbsCurveShape {
  // 半个 90° 段的控制多边形：端点 + 两条切线交点；交点在 (u, v) 上按 1/cos45°
  // 外扩，权取 cos45°，这是"精确圆弧"的定义而不是近似。
  const cornerScale = 1 / CONIC_WEIGHT
  const controlPoints: Vec3[] = []
  const weights: number[] = []
  for (let segment = 0; segment < 4; segment += 1) {
    const start = segment * HALF_PI
    const middle = start + HALF_PI / 2
    controlPoints.push(pointOnConic(center, u, v, majorRadius, minorRadius, start))
    weights.push(1)
    controlPoints.push(
      addVec(
        center,
        addVec(
          scaleVec(u, majorRadius * cornerScale * Math.cos(middle)),
          scaleVec(v, minorRadius * cornerScale * Math.sin(middle)),
        ),
      ),
    )
    weights.push(CONIC_WEIGHT)
  }
  const knots = [0, HALF_PI, Math.PI, 3 * HALF_PI, TWO_PI]
  return {
    kind: 'nurbs-curve',
    degree: 2,
    controlPoints,
    weights,
    knots,
    multiplicities: [2, 2, 2, 2, 2],
    periodic: true,
  }
}

/* ─────────────── 直线 / 折线 ─────────────── */

/**
 * 直线 → 一次（degree 1）NURBS：2 极点、knots [0,1]、重数 [2,2]（两端 clamped）。
 * 非有理（`weights` 缺省），因为线性 B 样条的权只改参数化、不改几何。
 */
export function lineToNurbs(start: Vec3, end: Vec3): GeoNurbsCurveShape | undefined {
  if (!isFiniteVec(start) || !isFiniteVec(end)) return undefined
  if (!(distanceOf(start, end) > DEGENERATE_EPSILON)) return undefined
  return {
    kind: 'nurbs-curve',
    degree: 1,
    controlPoints: [copyVec(start), copyVec(end)],
    knots: [0, 1],
    multiplicities: [2, 2],
    periodic: false,
  }
}

/**
 * 类型化直线段。两端点必须有限且不重合（重合线段的长度/方向没有定义，
 * 与 `lineToNurbs` 同口径返回 undefined）。
 */
export function lineCurveShape(start: Vec3, end: Vec3): GeoLineCurveShape | undefined {
  if (!isFiniteVec(start) || !isFiniteVec(end)) return undefined
  if (!(distanceOf(start, end) > DEGENERATE_EPSILON)) return undefined
  return { kind: 'line', start: copyVec(start), end: copyVec(end) }
}

/**
 * 折线 → 一次 NURBS。
 *
 * - 开放折线：极点 = 顶点、knots = [0..n-1]、重数 [2,1,...,1,2]，每段独立线性段；
 * - 闭合折线：**周期**一次曲线，极点 = 顶点、knots = [0..n]、重数全 1
 *   （`sum - mults[0] = n` 通过周期口径校验），每段从顶点 i 到 i+1 mod n。
 *
 * 2 个顶点的开放折线与直线几何完全相同，按直线给出提示（分类器把 2 极点的
 * degree-1 曲线一律识别为 line，提示必须与分类口径一致，否则校验会报 mismatch）。
 */
export function polylineToNurbs(
  vertices: readonly Vec3[],
  closed: boolean,
): GeoNurbsCurveShape | undefined {
  if (vertices.length < 2) return undefined
  if (closed && vertices.length < 3) return undefined
  for (const vertex of vertices) {
    if (!isFiniteVec(vertex)) return undefined
  }
  // 相邻顶点重合会让分段退化（极点重复也会被校验拒绝）；这里先拦，避免构造出
  // 必然校验失败的曲线。非相邻重复由文档校验器按容差统一报告。
  for (let index = 1; index < vertices.length; index += 1) {
    const previous = vertices[index - 1]
    const current = vertices[index]
    if (previous === undefined || current === undefined) return undefined
    if (!(distanceOf(previous, current) > DEGENERATE_EPSILON)) return undefined
  }
  const first = vertices[0]
  const last = vertices[vertices.length - 1]
  if (first === undefined || last === undefined) return undefined
  if (closed && !(distanceOf(first, last) > DEGENERATE_EPSILON)) return undefined

  if (!closed && vertices.length === 2) {
    // 几何上就是直线：走直线的规范 NURBS（分类口径一致）。
    return lineToNurbs(first, last)
  }

  const controlPoints = vertices.map(copyVec)
  if (!closed) {
    const multiplicities: number[] = [2]
    for (let index = 1; index < vertices.length - 1; index += 1) multiplicities.push(1)
    multiplicities.push(2)
    const knots: number[] = vertices.map((_, index) => index)
    return {
      kind: 'nurbs-curve',
      degree: 1,
      controlPoints,
      knots,
      multiplicities,
      periodic: false,
    }
  }

  const knots: number[] = []
  for (let index = 0; index <= vertices.length; index += 1) knots.push(index)
  return {
    kind: 'nurbs-curve',
    degree: 1,
    controlPoints,
    knots,
    multiplicities: new Array<number>(knots.length).fill(1),
    periodic: true,
  }
}

/**
 * 类型化折线。
 *
 * 与 `polylineToNurbs` 同一套清洗口径：至少 2 点，闭合至少 3 点；相邻顶点
 * 不允许重合（零长段会让显示/长度/导出都不稳定）。**2 点开放折线按直线返回**
 * ——几何上就是直线，保留 polyline 只会让类型与几何不一致。
 */
export function polylineCurveShape(
  vertices: readonly Vec3[],
  closed: boolean,
): GeoLineCurveShape | GeoPolylineCurveShape | undefined {
  if (vertices.length < 2) return undefined
  if (closed && vertices.length < 3) return undefined
  for (const vertex of vertices) {
    if (!isFiniteVec(vertex)) return undefined
  }
  for (let index = 1; index < vertices.length; index += 1) {
    const previous = vertices[index - 1]
    const current = vertices[index]
    if (previous === undefined || current === undefined) return undefined
    if (!(distanceOf(previous, current) > DEGENERATE_EPSILON)) return undefined
  }
  const first = vertices[0]
  const last = vertices[vertices.length - 1]
  if (first === undefined || last === undefined) return undefined
  if (closed && !(distanceOf(first, last) > DEGENERATE_EPSILON)) return undefined
  if (!closed && vertices.length === 2) return lineCurveShape(first, last)
  return {
    kind: 'polyline',
    vertices: vertices.map(copyVec),
    closed,
  }
}

/* ─────────────── 圆 / 弧 / 椭圆 ─────────────── */

/**
 * 整圆 → 周期有理二次 NURBS：4 段 90°、8 极点（圆上 4 个 + 切线交点 4 个）、
 * 权交替 1/√2/2、节点 [0, π/2, π, 3π/2, 2π] 重数全 2。
 *
 * 与"9 极点 clamped"表示的区别：那是把首尾极点写两遍的闭合形式，会被本仓库
 * "极点不得重复"的校验拒绝；周期形式是同一个几何、同一个权，OCCT 精确重建。
 * 节点值也是平面基上的角度（段边界 u=θ），分类器能直接从极点位置与节点跨度反推
 * 起止角/扫角；段内部参数与角度非线性，但几何是精确圆。
 */
export function circleToNurbs(
  center: Vec3,
  normal: Vec3,
  radius: number,
): GeoNurbsCurveShape | undefined {
  if (!isFiniteVec(center)) return undefined
  if (!Number.isFinite(radius) || !(radius > DEGENERATE_EPSILON)) return undefined
  const unitNormal = normalizeVec(normal)
  if (unitNormal === undefined) return undefined
  const { u, v } = planeBasis(unitNormal)
  return conicNurbs(center, u, v, radius, radius)
}

/**
 * 圆锥弧（圆/椭圆共用）→ clamped 有理二次 NURBS，按 ≤90° 等分拼接
 * （每段 3 极点、共享端点）。
 *
 * `u`/`v` 是平面内一对正交单位向量，分别对应两条半轴 `majorRadius`/`minorRadius`
 * 的方向——椭圆是单位圆的仿射像，单位圆上的有理二次段做仿射变换仍是精确的
 * 椭圆段，所以同一套控制点公式对圆/椭圆都成立。
 *
 * 为什么等分而不是"整 90° 段 + 余段"：等分保证每段半角 ≤45°，权 = cos(半角)
 * 严格小于 1（有理曲线可构造），且起止角就是首尾极点的角度——**精确**，
 * 不依赖采样。跨 0/2π（350°→10°）与 >180°（0°→270°）都靠 `positiveSweep`
 * 归一到 (0, 2π] 后统一处理。
 *
 * `sweep == 2π` 的弧就是整圆/整椭圆：返回**周期**表示（4 段 90°、8 极点），
 * 与 `circleToNurbs`/`ellipseToNurbs` 的整圈口径一致。
 */
function conicArcNurbs(
  center: Vec3,
  u: Vec3,
  v: Vec3,
  majorRadius: number,
  minorRadius: number,
  startAngle: number,
  endAngle: number,
): GeoNurbsCurveShape | undefined {
  if (!isFiniteVec(center)) return undefined
  if (!Number.isFinite(majorRadius) || !(majorRadius > DEGENERATE_EPSILON)) return undefined
  if (!Number.isFinite(minorRadius) || !(minorRadius > DEGENERATE_EPSILON)) return undefined
  if (!Number.isFinite(startAngle) || !Number.isFinite(endAngle)) return undefined
  const sweep = positiveSweep(startAngle, endAngle)
  if (sweep >= TWO_PI - FULL_TURN_EPSILON) {
    return conicNurbs(center, u, v, majorRadius, minorRadius)
  }
  const segments = Math.max(1, Math.ceil(sweep / HALF_PI))
  const delta = sweep / segments
  const half = delta / 2
  const cornerScale = 1 / Math.cos(half)

  const controlPoints: Vec3[] = []
  const weights: number[] = []
  for (let segment = 0; segment < segments; segment += 1) {
    const from = startAngle + segment * delta
    const middle = from + half
    controlPoints.push(pointOnConic(center, u, v, majorRadius, minorRadius, from))
    weights.push(1)
    controlPoints.push(
      addVec(
        center,
        addVec(
          scaleVec(u, majorRadius * cornerScale * Math.cos(middle)),
          scaleVec(v, minorRadius * cornerScale * Math.sin(middle)),
        ),
      ),
    )
    weights.push(Math.cos(half))
  }
  controlPoints.push(
    pointOnConic(center, u, v, majorRadius, minorRadius, startAngle + sweep),
  )
  weights.push(1)

  const knots: number[] = []
  for (let index = 0; index <= segments; index += 1) knots.push(index * delta)
  // 最后一个节点用 sweep 而不是 segments*delta：避免乘法的 1ulp 误差让
  // "参数跨度 == 扫角"这条不变量在浮点下不成立。
  knots[knots.length - 1] = sweep
  const multiplicities: number[] = [3]
  for (let index = 1; index < segments; index += 1) multiplicities.push(2)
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
 * 圆弧 → 精确有理二次 NURBS（整圆委托 `circleToNurbs` 的周期表示）。
 *
 * 角度按 `planeBasis(normal)` 解释；类型化 `arc.xAxis` 的参考轴换算由
 * `curveShapeToNurbs` 负责（这里保持"平面基角度"的单一入口）。
 */
export function arcToNurbs(
  center: Vec3,
  normal: Vec3,
  radius: number,
  startAngle: number,
  endAngle: number,
): GeoNurbsCurveShape | undefined {
  if (!isFiniteVec(center)) return undefined
  if (!Number.isFinite(radius) || !(radius > DEGENERATE_EPSILON)) return undefined
  if (!Number.isFinite(startAngle) || !Number.isFinite(endAngle)) return undefined
  const unitNormal = normalizeVec(normal)
  if (unitNormal === undefined) return undefined
  const { u, v } = planeBasis(unitNormal)
  return conicArcNurbs(center, u, v, radius, radius, startAngle, endAngle)
}

/**
 * 类型化圆弧（含整圆：扫角 2π）。
 *
 * `xAxis` 是角度 0 的参考轴（平面内单位向量）；缺省按 `planeBasis(normal).u`。
 * 半径必须大于 0，法向/参考轴必须非零有限；角度必须有限。
 */
export function arcCurveShape(
  center: Vec3,
  normal: Vec3,
  radius: number,
  startAngle: number,
  endAngle: number,
  xAxis?: Vec3,
): GeoArcCurveShape | undefined {
  if (!isFiniteVec(center)) return undefined
  if (!Number.isFinite(radius) || !(radius > DEGENERATE_EPSILON)) return undefined
  if (!Number.isFinite(startAngle) || !Number.isFinite(endAngle)) return undefined
  const unitNormal = normalizeVec(normal)
  if (unitNormal === undefined) return undefined
  const base: GeoArcCurveShape = {
    kind: 'arc',
    center: copyVec(center),
    normal: unitNormal,
    radius,
    startAngle,
    endAngle,
  }
  if (xAxis === undefined) return base
  const unitXAxis = normalizeVec(xAxis)
  if (unitXAxis === undefined) return undefined
  return { ...base, xAxis: unitXAxis }
}

/**
 * 椭圆 → 周期有理二次 NURBS：**整圆 NURBS 的仿射像**（极点做仿射、权不变）。
 *
 * 这不是逼近：有理 Bézier 曲线对控制点做仿射变换、保持权不变，得到的正是原
 * 曲线在该仿射变换下的像；圆到椭圆的映射（长短轴各缩放 a/b、绕法向转 rotation）
 * 就是仿射变换，所以 8 极点表示精确。
 *
 * 约束 `majorRadius ≥ minorRadius` 与旧 `ellipse` kind 的文档校验同口径；
 * 写反了返回 undefined，让调用方显式交换（而不是悄悄交换半径、改变 rotation
 * 的语义）。
 */
export function ellipseToNurbs(
  center: Vec3,
  normal: Vec3,
  majorRadius: number,
  minorRadius: number,
  rotation: number,
): GeoNurbsCurveShape | undefined {
  if (!isFiniteVec(center)) return undefined
  if (!Number.isFinite(majorRadius) || !(majorRadius > DEGENERATE_EPSILON)) return undefined
  if (!Number.isFinite(minorRadius) || !(minorRadius > DEGENERATE_EPSILON)) return undefined
  if (majorRadius < minorRadius) return undefined
  if (!Number.isFinite(rotation)) return undefined
  const unitNormal = normalizeVec(normal)
  if (unitNormal === undefined) return undefined
  // 长短轴在相对 1e-9 内相等时它就是圆（旋转角对圆没有几何意义）：返回 circle
  // 提示而不是 ellipse，保证构造器提示与分类器识别口径一致。
  if (majorRadius - minorRadius <= majorRadius * CONIC_CIRCULAR_EPSILON) {
    return circleToNurbs(center, unitNormal, majorRadius)
  }
  const { u, v } = planeBasis(unitNormal)
  // 与 query.ts 的 pointOnEllipse 同口径：长轴 = cos(rotation)·u + sin(rotation)·v。
  const majorAxis = normalizeVec(
    addVec(scaleVec(u, Math.cos(rotation)), scaleVec(v, Math.sin(rotation))),
  )
  if (majorAxis === undefined) return undefined
  const minorAxis = normalizeVec(crossVec(unitNormal, majorAxis))
  if (minorAxis === undefined) return undefined
  return conicNurbs(center, majorAxis, minorAxis, majorRadius, minorRadius)
}

/**
 * 椭圆（含椭圆弧）→ 精确有理二次 NURBS。`xAxis` 是长轴方向，角度从它量起。
 *
 * 整椭圆（扫角 2π）返回周期表示；椭圆弧按 ≤90° 等分，同样是**精确**的仿射像，
 * 不是拟合。`majorRadius >= minorRadius`；长短轴在 1e-9 相对误差内相等时按圆
 * 处理（与旧 `ellipse` 语义、分类器口径一致）。
 */
export function ellipseArcToNurbs(
  center: Vec3,
  normal: Vec3,
  xAxis: Vec3,
  majorRadius: number,
  minorRadius: number,
  startAngle: number,
  endAngle: number,
): GeoNurbsCurveShape | undefined {
  if (!isFiniteVec(center)) return undefined
  if (!Number.isFinite(majorRadius) || !(majorRadius > DEGENERATE_EPSILON)) return undefined
  if (!Number.isFinite(minorRadius) || !(minorRadius > DEGENERATE_EPSILON)) return undefined
  if (majorRadius < minorRadius) return undefined
  if (!Number.isFinite(startAngle) || !Number.isFinite(endAngle)) return undefined
  const unitNormal = normalizeVec(normal)
  if (unitNormal === undefined) return undefined
  // 长轴投影到平面并归一（调用方偶尔会带一点法向分量；投影后仍是同一平面）。
  const projected: Vec3 = [
    xAxis[0] - unitNormal[0] * dotVec(unitNormal, xAxis),
    xAxis[1] - unitNormal[1] * dotVec(unitNormal, xAxis),
    xAxis[2] - unitNormal[2] * dotVec(unitNormal, xAxis),
  ]
  const majorAxis = normalizeVec(projected)
  if (majorAxis === undefined) return undefined
  if (majorRadius - minorRadius <= majorRadius * CONIC_CIRCULAR_EPSILON) {
    return conicArcNurbs(center, majorAxis, crossVec(unitNormal, majorAxis), majorRadius, minorRadius, startAngle, endAngle)
  }
  const minorAxis = normalizeVec(crossVec(unitNormal, majorAxis))
  if (minorAxis === undefined) return undefined
  return conicArcNurbs(center, majorAxis, minorAxis, majorRadius, minorRadius, startAngle, endAngle)
}

/**
 * 类型化椭圆/椭圆弧。
 *
 * `xAxis` 是长轴方向（平面内单位向量）；`majorRadius >= minorRadius > 0`。
 * 长短轴相等时仍返回 `ellipse`（类型由调用方声明），但 3dm 导出会按圆处理。
 */
export function ellipseCurveShape(
  center: Vec3,
  normal: Vec3,
  xAxis: Vec3,
  majorRadius: number,
  minorRadius: number,
  startAngle: number,
  endAngle: number,
): GeoEllipseCurveShape | undefined {
  if (!isFiniteVec(center)) return undefined
  if (!Number.isFinite(majorRadius) || !(majorRadius > DEGENERATE_EPSILON)) return undefined
  if (!Number.isFinite(minorRadius) || !(minorRadius > DEGENERATE_EPSILON)) return undefined
  if (majorRadius < minorRadius) return undefined
  if (!Number.isFinite(startAngle) || !Number.isFinite(endAngle)) return undefined
  const unitNormal = normalizeVec(normal)
  if (unitNormal === undefined) return undefined
  const unitXAxis = normalizeVec(xAxis)
  if (unitXAxis === undefined) return undefined
  return {
    kind: 'ellipse',
    center: copyVec(center),
    normal: unitNormal,
    xAxis: unitXAxis,
    majorRadius,
    minorRadius,
    startAngle,
    endAngle,
  }
}

/* ─────────────── 样条 ─────────────── */

/**
 * 过拟合点的样条 → 三次 NURBS。
 *
 * 插值口径与 `query.ts` 的 `sampleSpline` **完全一致**：向心（centripetal）
 * Catmull-Rom，参数间隔取弦长平方根，开放样条首末段用镜像虚拟点。仓库里没有
 * 独立的"插值 → NURBS"实现（`sampleSpline` 是采样函数，不是精确曲线），所以
 * 这里把 Catmull-Rom 的 Barry–Goldman 求值展成三次 Hermite 再转三次 Bézier。
 *
 * 段 [p1, p2]、局部参数 t∈[0,1]、`time = t1 + d12·t`（d01 = √|p0p1|，
 * d12 = √|p1p2|，d23 = √|p2p3|，t0=0, t1=d01, t2=t1+d12, t3=t2+d23）。
 * Barry–Goldman 求值对局部 t 的导数（不是"均匀 Catmull-Rom"的 (p2−p0)/2）是：
 *   m1 = [(d12/d01)(p1−p0) + (d01/d12)(p2−p1)] · d12/t2
 *   m2 = [(d23/d12)(p2−p1) + (d12/d23)(p3−p2)] · d12/(t3−t1)
 * 于是 B0 = p1，B1 = p1 + m1/3，B2 = p2 − m2/3，B3 = p2。
 * 这个式子与 `sampleSpline` 在 8 等分点上的差 ≤ 1e-15（测试锁定）。
 *
 * 每段独立三次 Bézier 拼成 B 样条：内部节点重数 3（degree），开放端 4。拼接处
 * 只有 C⁰ 参数连续，但控制点按 Catmull-Rom 摆放，几何上仍是 G¹/C¹——这就是
 * "精确表示同一个 Catmull-Rom 曲线"的最小 NURBS，不需要解连续方程。
 *
 * 闭合样条用**周期**三次表示（每段 3 极点、节点重数 3、`sum - mults[0] = poles`），
 * 避免首尾极点重复；拟合点 = 每段 Bézier 的端点。
 *
 * 相邻拟合点重合时 Catmull-Rom 会 0/0（`sampleSpline` 对此退回均匀参数化兜底），
 * 但重复极点会被文档校验拒绝，因此构造器直接返回 undefined。非相邻重复由
 * 文档校验器按容差报告。
 */
export function splineToNurbs(
  fitPoints: readonly Vec3[],
  closed: boolean,
): GeoNurbsCurveShape | undefined {
  if (fitPoints.length < 2) return undefined
  if (closed && fitPoints.length < 3) return undefined
  for (const point of fitPoints) {
    if (!isFiniteVec(point)) return undefined
  }
  const count = fitPoints.length
  const spans = closed ? count : count - 1
  for (let index = 0; index < spans; index += 1) {
    const from = fitPoints[index]
    const to = fitPoints[(index + 1) % count]
    if (from === undefined || to === undefined) return undefined
    if (!(distanceOf(from, to) > DEGENERATE_EPSILON)) return undefined
  }

  const reflect = (pivot: Vec3, other: Vec3): Vec3 => [
    2 * pivot[0] - other[0],
    2 * pivot[1] - other[1],
    2 * pivot[2] - other[2],
  ]

  const controlPoints: Vec3[] = []
  const pushSpan = (p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3): void => {
    const d01 = Math.sqrt(distanceOf(p0, p1))
    const d12 = Math.sqrt(distanceOf(p1, p2))
    const d23 = Math.sqrt(distanceOf(p2, p3))
    // 相邻拟合点已保证不重合，所以 d01/d12/d23 > 0；这里仍显式判一次，
    // 避免浮点下除零得到 NaN 极点（NaN 会一路污染校验）。
    if (!(d01 > 0) || !(d12 > 0) || !(d23 > 0)) return
    // t0=0, t1=d01, t2=d01+d12, t3=d01+d12+d23；导数按注释里的 Barry–Goldman 展开。
    const m1 = scaleVec(
      addVec(
        scaleVec(subtractVec(p1, p0), d12 / d01),
        scaleVec(subtractVec(p2, p1), d01 / d12),
      ),
      d12 / (d01 + d12),
    )
    const m2 = scaleVec(
      addVec(
        scaleVec(subtractVec(p2, p1), d23 / d12),
        scaleVec(subtractVec(p3, p2), d12 / d23),
      ),
      d12 / (d12 + d23),
    )
    controlPoints.push(copyVec(p1))
    controlPoints.push(addVec(p1, scaleVec(m1, 1 / 3)))
    controlPoints.push(subtractVec(p2, scaleVec(m2, 1 / 3)))
  }

  for (let index = 0; index < spans; index += 1) {
    const p1 = fitPoints[index]
    const p2 = fitPoints[(index + 1) % count]
    if (p1 === undefined || p2 === undefined) return undefined
    let p0: Vec3
    let p3: Vec3
    if (closed) {
      p0 = fitPoints[(index - 1 + count) % count] ?? p1
      p3 = fitPoints[(index + 2) % count] ?? p2
    } else {
      p0 = index === 0 ? reflect(p1, p2) : (fitPoints[index - 1] ?? p1)
      p3 = index + 2 < count ? (fitPoints[index + 2] ?? p2) : reflect(p2, p1)
    }
    pushSpan(p0, p1, p2, p3)
  }
  // pushSpan 遇到退化只跳过、不报错；若极点数没达到结构要求（3*spans），说明
  // 输入在浮点下退化了，按 undefined 处理而不是返回一条断链的曲线。
  if (controlPoints.length !== 3 * spans) return undefined
  if (!closed) {
    const tail = fitPoints[count - 1]
    if (tail === undefined) return undefined
    controlPoints.push(copyVec(tail))
  }

  const knots: number[] = []
  for (let index = 0; index <= spans; index += 1) knots.push(index)
  const multiplicities: number[] = []
  if (closed) {
    for (let index = 0; index < knots.length; index += 1) multiplicities.push(3)
  } else {
    multiplicities.push(4)
    for (let index = 1; index < spans; index += 1) multiplicities.push(3)
    multiplicities.push(4)
  }

  return {
    kind: 'nurbs-curve',
    degree: 3,
    controlPoints,
    knots,
    multiplicities,
    periodic: closed,
  }
}

/**
 * 复合曲线：把按顺序相接的段收成 `polycurve`。
 *
 * 约束（与校验器同口径）：
 * - 至少 1 段；段不能是 `polycurve`（先摊平，避免嵌套类型）；
 * - 相邻段在文档语义上是"首尾相接"（G0）；这里不重算接点容差，接点连续性
 *   由调用方通过 `continuity` 声明（`g1` 表示所有接点切向连续）；
 * - `closed` 表示首尾相接；`segmentDomains` 若给出必须与段数等长。
 */
export function polyCurveShape(
  segments: readonly GeoCurveShape[],
  continuity: 'g0' | 'g1' = 'g0',
  closed = false,
  segmentDomains?: readonly (readonly [number, number])[],
): GeoPolyCurveShape | undefined {
  if (segments.length === 0) return undefined
  for (const segment of segments) {
    if (segment.kind === 'polycurve') return undefined
  }
  if (segmentDomains !== undefined) {
    if (segmentDomains.length !== segments.length) return undefined
    let previousEnd = -Infinity
    for (const domain of segmentDomains) {
      const [from, to] = domain
      if (!Number.isFinite(from) || !Number.isFinite(to) || !(to > from)) return undefined
      if (!(from >= previousEnd)) return undefined
      previousEnd = to
    }
  }
  const base: GeoPolyCurveShape = { kind: 'polycurve', segments, continuity, closed }
  return segmentDomains === undefined ? base : { ...base, segmentDomains }
}

/**
 * 类型化曲线 → 精确 NURBS（供尚未类型化的内核与 3dm/glTF 导出使用）。
 *
 * - line/polyline/arc/ellipse/nurbs-curve：逐类型精确转换；
 * - polycurve：不做"升次 + 拼接"的精确单曲线化，返回 `undefined`——调用方应走
 *   **逐段**路径（`resolveCurveChain` 的 `base-polycurve` 步骤给出每段的精确
 *   NURBS spec）。静默采样成折线会伪造几何类型，明确拒绝。
 *
 * 这是 R2 的过渡层：R3 把内核与编辑算子接到 geom-rs 的类型化曲线后，这里的
 * 转换只保留给导出/兼容层使用。
 */
export function curveShapeToNurbs(shape: GeoCurveShape): GeoNurbsCurveShape | undefined {
  switch (shape.kind) {
    case 'nurbs-curve':
      return {
        kind: 'nurbs-curve',
        degree: shape.degree,
        controlPoints: shape.controlPoints.map(copyVec),
        knots: [...shape.knots],
        multiplicities: [...shape.multiplicities],
        periodic: shape.periodic,
        ...(shape.weights === undefined ? {} : { weights: [...shape.weights] }),
      }
    case 'line':
      return lineToNurbs(shape.start, shape.end)
    case 'polyline':
      return polylineToNurbs(shape.vertices, shape.closed)
    case 'arc': {
      const normal = normalizeVec(shape.normal)
      if (normal === undefined) return undefined
      const basis = planeBasis(normal)
      let offset = 0
      if (shape.xAxis !== undefined) {
        const xAxis = normalizeVec(shape.xAxis)
        if (xAxis === undefined) return undefined
        offset = Math.atan2(dotVec(xAxis, basis.v), dotVec(xAxis, basis.u))
      }
      return arcToNurbs(
        shape.center,
        normal,
        shape.radius,
        shape.startAngle + offset,
        shape.endAngle + offset,
      )
    }
    case 'ellipse':
      return ellipseArcToNurbs(
        shape.center,
        shape.normal,
        shape.xAxis,
        shape.majorRadius,
        shape.minorRadius,
        shape.startAngle,
        shape.endAngle,
      )
    case 'polycurve':
      return undefined
  }
}

/* ─────────────── 旧「初等曲线提示」输入兼容层（仅创建入参，不落盘） ─────────────── */

/**
 * **仅创建入参**的初等曲线描述（旧 v5 `primitive` 的词表）。
 *
 * v6 文档不再保存 `primitive`；但 HTTP/AI/客户端仍可用这套参数“一步建曲线”。
 * 服务端用 {@link curveShapeFromPrimitiveInput} 把它转成类型化几何后落盘。
 * 把它当成**输入 DTO**，不要写进文档、不要与 `GeoCurveShape` 混用。
 */
export type GeoCurvePrimitiveInput =
  | { kind: 'line'; start: Vec3; end: Vec3 }
  | { kind: 'polyline'; vertices: readonly Vec3[]; closed: boolean }
  | { kind: 'circle'; center: Vec3; normal: Vec3; radius: number }
  | {
      kind: 'arc'
      center: Vec3
      normal: Vec3
      radius: number
      startAngle: number
      endAngle: number
    }
  | {
      kind: 'ellipse'
      center: Vec3
      normal: Vec3
      majorRadius: number
      minorRadius: number
      rotation: number
    }
  | { kind: 'spline'; fitPoints: readonly Vec3[]; closed: boolean }

/**
 * 创建入参的初等曲线 → 类型化几何。`spline` 没有类型化对应物（自由 NURBS 就是
 * `nurbs-curve`），返回 undefined，由调用方走 NURBS 构造路径。
 */
export function curveShapeFromPrimitiveInput(
  input: GeoCurvePrimitiveInput,
): GeoCurveShape | undefined {
  switch (input.kind) {
    case 'line':
      return lineCurveShape(input.start, input.end)
    case 'polyline':
      return polylineCurveShape(input.vertices, input.closed)
    case 'circle':
      // 整圆 = 扫角 2π 的 arc（v6 没有独立 circle kind）。
      return arcCurveShape(input.center, input.normal, input.radius, 0, TWO_PI)
    case 'arc':
      return arcCurveShape(
        input.center,
        input.normal,
        input.radius,
        input.startAngle,
        input.endAngle,
      )
    case 'ellipse': {
      const unitNormal = normalizeVec(input.normal)
      if (unitNormal === undefined) return undefined
      const { u, v } = planeBasis(unitNormal)
      const xAxis = normalizeVec(addVec(
        scaleVec(u, Math.cos(input.rotation)),
        scaleVec(v, Math.sin(input.rotation)),
      ))
      if (xAxis === undefined) return undefined
      return ellipseCurveShape(
        input.center,
        unitNormal,
        xAxis,
        input.majorRadius,
        input.minorRadius,
        0,
        TWO_PI,
      )
    }
    case 'spline':
      return undefined
  }
}

/**
 * 创建入参的初等曲线 → 精确 NURBS（旧兼容路径；`spline` 用 Catmull-Rom 重建）。
 * 退化输入返回 undefined。
 */
export function nurbsShapeFromPrimitiveInput(
  input: GeoCurvePrimitiveInput,
): GeoNurbsCurveShape | undefined {
  if (input.kind === 'spline') return splineToNurbs(input.fitPoints, input.closed)
  const shape = curveShapeFromPrimitiveInput(input)
  return shape === undefined ? undefined : curveShapeToNurbs(shape)
}
