/**
 * 梁 / 杆几何的**唯一实现**（[ADR-0021](../../../docs/adr/0021-sign-conventions.md) §5.4）。
 *
 * ## 为什么集中在这里
 *
 * 局部轴构造与惯性矩投影原先在三个包里各有一份复制：
 *
 * | 复制 | 原来在哪 |
 * |---|---|
 * | 局部轴 | `bio-struct-solver-femrs/src/solver.ts`、`bio-struct-analysis/src/stress.ts` |
 * | 主惯性矩投影 | `bio-struct-model/src/section.ts`、`stress.ts`（内联） |
 * | 剪切面积投影 | `solver.ts`、`stress.ts` |
 *
 * 三份代码数值一致只是**当时的巧合**：改一处时另外两处没有任何测试会失败。
 * 项目至今三次符号类缺陷都出在"复制一份、各自演化"的接缝上，所以这里把
 * 几何与阈值收成一份，由 `geometry.test.ts` 直接钉住。
 *
 * 放在 `bio-struct-analysis` 是因为依赖方向最低：`stress.ts` 本来就在本包，
 * `bio-struct-model` 已经依赖本包，`bio-struct-solver-femrs` 也依赖本包。
 * 本模块**只做纯数学**，不 import 任何其它模块，避免给契约包引入新的依赖环。
 *
 * ## 与内核的关系
 *
 * {@link frameAxes} 是 femrs `crates/fem-core/src/element/frame3d.rs` 的
 * `transform` 的 TypeScript 复刻。它与内核**同式、逐位一致**，因此
 * `solver.test.ts` 里"局部轴"测试的期望值可以直接拿来核对。
 * 注意：ADR §二 的"参考向量"写法（`e2 = normalize(Z × e1)`）在水平杆上
 * 会得到与内核相差 90° 的轴系（ADR §5.1）；**不要**按那段字面实现。
 */

/** 三维向量（长度 3 的只读数组）。 */
export type Vector3 = readonly [number, number, number]

/** 杆件 / 梁的局部轴：`e1` 沿杆轴，`e2` 在全局 XY 面内，`e3 = e1 × e2`。 */
export interface FrameAxes {
  /** 杆轴（i → j）的单位向量。 */
  readonly e1: Vector3
  /** femrs 的局部 y：杆轴在全局 XY 平面内的垂线（竖直杆退化为全局 X）。 */
  readonly e2: Vector3
  /** femrs 的局部 z：`e1 × e2`。 */
  readonly e3: Vector3
}

/**
 * 杆轴"是否竖直"的判据：`hypot(dx, dy) > 1e-12`（**绝对长度，米**）。
 *
 * 与 femrs 内核 `frame3d.rs` 的 `h > 1e-12` 同口径，且用的是**未归一化**的
 * 差向量分量。不能用方向余弦（`derive.ts` 改前用过的 `hypot(ex_x, ex_y) > 1e-9`），
 * 也不能用"与 Z 的夹角 < 某个角度"——三者对近竖直杆的判定不同，
 * 会让同一根杆在不同层落到不同的轴系（ADR §5.1b）。
 */
export const FRAME_AXIS_VERTICAL_TOLERANCE = 1e-12

/**
 * 截面轴（`u/v`）单位性、正交性与"垂直于杆轴"的统一容差。
 *
 * 1e-9 远大于单次浮点运算的舍入（~1e-16），又远小于工程上有意义的几何偏差；
 * 用它挡住真正坏掉的基（例如 ADR §5.3 里斜杆的旧 `hDir = (0,0,1)`，`|v·e1| = 0.8`），
 * 同时不误伤正常水平 / 竖直 / 斜杆（它们的点积是 0 或 ~1e-16）。
 */
export const ORTHOGONALITY_TOLERANCE = 1e-9

/**
 * 主轴转角 `principalAngle` / `sectionAngle` 的**放行容差**（弧度）。
 *
 * 低于它就按 0 处理：派生层对对称截面写的是精确 0，但外部 IR 可能带浮点噪声
 * （例如 `atan2` 半角算出的 1e-17）。1e-9 rad ≈ 5.7e-8°，对惯性矩的影响是
 * 平方量级（约 1e-18 相对量），远低于换算本身能分辨的刚度差异。
 *
 * 两个消费方的语义**相同**——"低于阈值视为 0，高于阈值拒绝"：
 * `stress.ts` 把超限转成逐单元 `skipped`，`solver.ts` 直接显式失败。
 * 原先两处各写一份 `1e-9`（注释写"同值"却没有测试），现在只有这一个来源。
 */
export const PRINCIPAL_ANGLE_TOLERANCE = 1e-9

/**
 * 惯性积的相对量级阈值：`|Iyz| ≤ 1e-12·√(Iy·Iz)` 视为 0。
 *
 * `beta = 90°` 在数学上无耦合，但 `cos(π/2) = 6.1e-17` 会让 `Iyz` 带 ~1e-20 的
 * 浮点残差；若因此切到耦合公式，结果数值上几乎相同却**不再逐位一致**。
 * 1e-12 的相对量级远低于本层能分辨的差异，也远高于单次三角运算的舍入。
 *
 * 两个消费方的语义**相同**——"低于阈值视为 0"：`stress.ts` 把 `Iyz` 归零后
 * 走解耦公式，`solver.ts` 返回 `undefined` 让内核走解耦旧路径。原先两处
 * 各写一份 `1e-12`（注释写"同值、同式"却没有测试）。
 */
export const IYZ_ZERO_TOLERANCE = 1e-12

/**
 * 矩形截面剪切修正系数 κ = 5/6。
 *
 * 与派生层兜底、femrs 内核 `SHEAR_FACTOR_RECT` 同值；props 没给 `Asu/Asv` 时用它。
 * 收进本模块是为了让"同值"只有一个来源，而不是三处各写一个 `5 / 6`。
 */
export const RECT_SHEAR_FACTOR = 5 / 6

/** 向量点积。 */
export function dot(a: Vector3, b: Vector3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/** 向量叉积。 */
export function cross(a: Vector3, b: Vector3): Vector3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

/** 向量模长。 */
export function lengthOf(vector: Vector3): number {
  return Math.hypot(vector[0], vector[1], vector[2])
}

/**
 * 由两端点构造 femrs 的局部轴，**逐位复刻** `frame3d.rs` 的 `transform`：
 *
 * ```text
 * e1 = (p2 − p1) / |p2 − p1|
 * h  = hypot(dx, dy)                       // 绝对长度，未归一化
 * e2 = h > 1e-12 ? (−dy/h, dx/h, 0) : (1, 0, 0)
 * e3 = e1 × e2
 * ```
 *
 * 退化（两端重合或坐标非有限）时**显式抛错**：内核同样返回 `DegenerateElement`，
 * 而任意挑一组轴会让端力 / 应力在错误的坐标系里"看起来正常"。
 *
 * @throws 杆长为零、非有限，或坐标含 NaN / Infinity 时抛出。
 */
export function frameAxes(p1: Vector3, p2: Vector3): FrameAxes {
  const dx = p2[0] - p1[0]
  const dy = p2[1] - p1[1]
  const dz = p2[2] - p1[2]
  const length = Math.hypot(dx, dy, dz)
  if (!Number.isFinite(length) || length <= 0) {
    throw new Error(
      `杆件长度 ${String(length)} 非法：必须是正的有限数（两端重合或坐标含 NaN / Infinity 时` +
        '定不出局部轴）。',
    )
  }
  const e1: Vector3 = [dx / length, dy / length, dz / length]

  // `h` 必须用未归一化的 dx / dy：内核的阈值是长度（米），不是方向余弦。
  const h = Math.hypot(dx, dy)
  const e2: Vector3 = h > FRAME_AXIS_VERTICAL_TOLERANCE ? [-dy / h, dx / h, 0] : [1, 0, 0]
  const e3: Vector3 = [
    e1[1] * e2[2] - e1[2] * e2[1],
    e1[2] * e2[0] - e1[0] * e2[2],
    e1[0] * e2[1] - e1[1] * e2[0],
  ]
  return { e1, e2, e3 }
}

/**
 * 检查截面轴 `u/v` 是否构成"垂直于杆轴的单位正交基"。
 *
 * 返回**问题描述**或 `undefined`（无问题）。调用方决定怎么处理：
 * 结果层（`stress.ts`）把它转成逐单元的 `skipped`（结果层不抛异常），
 * 求解适配层（`solver.ts`）在投影前直接显式失败——见 ADR §5.3 / §5.4。
 *
 * 为什么要这道检查：投影公式 `I(n) = Iu·(n·u)² + Iv·(n·v)²` 假设
 * `{u, v}` 是截面平面内的单位正交基。ADR §5.3 修复前斜杆的 `hDir = (0,0,1)`
 * 满足不了前提（`v·e1 = e1_z ≠ 0`），却仍被静默投影：刚度被乘上 `e1_z²`，
 * 数值看起来正常、实际偏软。应力层早就挡住了；求解侧过去没有挡。
 */
export function sectionAxesProblem(
  u: Vector3,
  v: Vector3,
  e1: Vector3,
): string | undefined {
  for (const [label, direction] of [
    ['bDir（u）', u],
    ['hDir（v）', v],
  ] as const) {
    const length = lengthOf(direction)
    if (!Number.isFinite(length) || length === 0) {
      return (
        `截面轴 ${label} 是零向量或含非有限分量（模长 ${String(length)}）：` +
        '截面轴必须是单位向量。'
      )
    }
    if (Math.abs(length - 1) > ORTHOGONALITY_TOLERANCE) {
      return (
        `截面轴 ${label} 不是单位向量（模长 ${String(length)}）：` +
        '惯性矩 / 剪切面积的投影与纤维距离都按单位方向定义，非单位向量会让它们整体缩放。'
      )
    }
    const axial = dot(direction, e1)
    if (Math.abs(axial) > ORTHOGONALITY_TOLERANCE) {
      return (
        `截面轴 ${label} 与杆轴不垂直（与 e1 的点积 ${String(axial)}）：` +
        '截面轴必须落在垂直于杆轴的平面内，否则投影权重之和不等于 1，弯曲刚度会被静默缩放。'
      )
    }
  }
  const orthogonality = dot(u, v)
  if (Math.abs(orthogonality) > ORTHOGONALITY_TOLERANCE) {
    return (
      `截面轴 bDir/hDir 不互相垂直（点积 ${String(orthogonality)}）：` +
      '两者必须张成截面平面的单位正交基。'
    )
  }
  return undefined
}

/** 把主惯性矩投影到**单根**正交轴 `target` 上。 */
export function projectMomentOnAxis(
  moments: { readonly Iu: number; readonly Iv: number },
  from: { readonly u: Vector3; readonly v: Vector3 },
  target: Vector3,
): number {
  const cu = dot(target, from.u)
  const cv = dot(target, from.v)
  return moments.Iu * cu * cu + moments.Iv * cv * cv
}

/**
 * 把主惯性矩投影到目标正交基 `(e2, e3)`：
 *
 * ```text
 * I2 = Iu·(e2·u)² + Iv·(e2·v)²
 * I3 = Iu·(e3·u)² + Iv·(e3·v)²
 * ```
 *
 * 校验：`e2 = u`、`e3 = v` 时 `I2 = Iu`、`I3 = Iv`；两轴平方权重之和为 1
 * （垂直轴定理）。逆变换用同一公式：以 `(e2, e3)` 为"主方向"、`(u, v)` 为目标，
 * 可恢复 `Iu/Iv`——`geometry.test.ts` 的投影往返用例钉住这一点（ADR §三.3）。
 */
export function projectPrincipalMoments(
  moments: { readonly Iu: number; readonly Iv: number },
  from: { readonly u: Vector3; readonly v: Vector3 },
  to: { readonly e2: Vector3; readonly e3: Vector3 },
): { readonly I2: number; readonly I3: number } {
  return {
    I2: projectMomentOnAxis(moments, from, to.e2),
    I3: projectMomentOnAxis(moments, from, to.e3),
  }
}

/** 把主方向剪切面积投影到**单根**正交轴 `target` 上。 */
export function projectShearAreaOnAxis(
  areas: { readonly Asu: number; readonly Asv: number },
  from: { readonly u: Vector3; readonly v: Vector3 },
  target: Vector3,
): number {
  const cu = dot(target, from.u)
  const cv = dot(target, from.v)
  // `Infinity`（忽略该方向剪切的开关）不能直接参与乘法：`Infinity × 0 = NaN`。
  // 权重为 0 的项直接跳过；两项权重都是 0 时返回 0，由调用方判为非法。
  const fromU = cu === 0 ? 0 : areas.Asu * cu * cu
  const fromV = cv === 0 ? 0 : areas.Asv * cv * cv
  return fromU + fromV
}

/**
 * 把主方向剪切面积投影到目标正交基 `(e2, e3)`。
 *
 * 形式与 {@link projectPrincipalMoments} 相同：`As(n) = Asu·(n·u)² + Asv·(n·v)²`。
 * 剪切面积是"剪力沿 n 时的有效面积"：n 转到 u 时取 Asu、转到 v 时取 Asv。
 */
export function projectShearAreas(
  areas: { readonly Asu: number; readonly Asv: number },
  from: { readonly u: Vector3; readonly v: Vector3 },
  to: { readonly e2: Vector3; readonly e3: Vector3 },
): { readonly As2: number; readonly As3: number } {
  return {
    As2: projectShearAreaOnAxis(areas, from, to.e2),
    As3: projectShearAreaOnAxis(areas, from, to.e3),
  }
}
