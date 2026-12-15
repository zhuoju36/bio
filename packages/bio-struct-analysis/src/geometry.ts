/**
 * 杆件与面单元的共享三维几何计算（SAP2000 `(u, v, w)` 右手正交局部轴，ADR-0021）。
 *
 * 这里定义结构域统一的局部坐标系与截面惯性张量投影，避免派生层（`derive.ts`）、
 * 求解器适配层（`femrs/solver.ts`）与应力恢复层（`stress.ts`）各自实现而出现
 * 阈值或投影方向分叉。
 *
 * `frameAxes` 与 femrs 内核 `crates/fem-core/src/element/local_axes.rs::sap_frame_axes`
 * 同式；`areaAxes` 与 `sap_area_axes_with_normal` 同式。
 *
 * 约定（SAP2000 1-2-3 ↔ u-v-w）：
 *  - 框架 `u`（1 轴）：沿杆轴 `i → j`；
 *  - 框架 `v`（2 轴）：非竖直杆在 `{u, +Z}` 平面内指向上（`normalize(Z − (Z·u)u)`），
 *    竖直杆取 `+X`（对应截面高度 `hDir`，抗弯惯性矩 `Iv` = SAP `I22`）；
 *  - 框架 `w`（3 轴）：`u × v`（对应截面宽度 `bDir`，强轴抗弯惯性矩 `Iw` = SAP `I33`）。
 */

/** 三维向量（不绑定坐标点/方向，只表示三元组）。 */
export type Vector3 = readonly [number, number, number]

/** 杆单元 SAP2000 局部坐标基：`u` 沿杆轴、`v` 为第 2 轴（高/弱轴）、`w = u × v` 为第 3 轴（宽/强轴）。 */
export interface FrameAxes {
  readonly u: Vector3
  readonly v: Vector3
  readonly w: Vector3
}

/** 面单元 SAP2000 局部坐标基：`w` 为外法向、`v` 指向上/`+Y`、`u = v × w`。 */
export interface AreaAxes {
  readonly u: Vector3
  readonly v: Vector3
  readonly w: Vector3
}

/**
 * 判定杆件/面法向接近全局 Z 轴的阈值（米 / 无量纲比，SAP2000 与 fem-core 共用）。
 *
 * 与 `fem-core/src/element/local_axes.rs::SAP_VERTICAL_TOLERANCE` 同值（`1e-12`）。
 */
export const SAP_VERTICAL_RATIO_TOLERANCE = 1e-12

/**
 * 截面基相对杆轴与相互之间的正交/单位判定容差（无量纲）。
 */
export const ORTHOGONALITY_TOLERANCE = 1e-9

/**
 * 矩形截面无显式剪切面积时的 Timoshenko 剪切修正系数（5/6）。
 */
export const RECT_SHEAR_FACTOR = 5 / 6

/**
 * 截面主轴转角归零容差（rad）。
 */
export const PRINCIPAL_ANGLE_TOLERANCE = 1e-9

/**
 * 惯性积 `Ivw` 相对主轴尺度的归零容差：`|Ivw| ≤ tol·√(Iv·Iw)` 视为解耦。
 */
export const IVW_ZERO_TOLERANCE = 1e-12

function cross(a: Vector3, b: Vector3): Vector3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function dot(a: Vector3, b: Vector3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function normalize(a: Vector3, label: string): Vector3 {
  const n = Math.hypot(a[0], a[1], a[2])
  if (!Number.isFinite(n) || n <= 1e-300) {
    throw new Error(`${label} 的长度为 ${String(n)}，无法归一化为单位向量。`)
  }
  return [a[0] / n, a[1] / n, a[2] / n]
}

/**
 * 由杆件两端点坐标（及可选绕 `+u` 右手转角 `beta`，弧度）计算 SAP2000 局部轴 `(u, v, w)`。
 *
 * 与 `fem-core/src/element/local_axes.rs::sap_frame_axes` 逐位同式。
 */
export function frameAxes(p1: Vector3, p2: Vector3, beta = 0): FrameAxes {
  const dx = p2[0] - p1[0]
  const dy = p2[1] - p1[1]
  const dz = p2[2] - p1[2]
  const length = Math.hypot(dx, dy, dz)
  if (!Number.isFinite(length) || length <= 0) {
    throw new Error(
      `frameAxes 需要非零长且坐标有限的杆件（长度 = ${String(length)}，` +
        `p1 = [${p1.join(', ')}]，p2 = [${p2.join(', ')}]）。`,
    )
  }
  const u: Vector3 = [dx / length, dy / length, dz / length]
  const h = Math.hypot(dx, dy)
  let v0Raw: Vector3
  if (h > SAP_VERTICAL_RATIO_TOLERANCE) {
    const xy2 = u[0] * u[0] + u[1] * u[1]
    const s = Math.sqrt(xy2)
    v0Raw = s > 0 ? [(-u[0] * u[2]) / s, (-u[1] * u[2]) / s, s] : [1, 0, 0]
  } else {
    v0Raw = [1, 0, 0]
  }
  const w0 = normalize(cross(u, v0Raw), 'frameAxes(w0)')
  const v0 = cross(w0, u)
  if (beta === 0) {
    return { u, v: v0, w: w0 }
  }
  const c = Math.cos(beta)
  const s = Math.sin(beta)
  return {
    u,
    v: [c * v0[0] + s * w0[0], c * v0[1] + s * w0[1], c * v0[2] + s * w0[2]],
    w: [-s * v0[0] + c * w0[0], -s * v0[1] + c * w0[1], -s * v0[2] + c * w0[2]],
  }
}

/**
 * 由面外法向（及可选绕 `+w` 右手面内转角 `alpha`，弧度）计算 SAP2000 面局部轴 `(u, v, w)`。
 *
 * 与 `fem-core/src/element/local_axes.rs::sap_area_axes_with_normal` 逐位同式。
 */
export function areaAxes(normal: Vector3, alpha = 0): AreaAxes {
  const w = normalize(normal, 'areaAxes(normal)')
  const hw = Math.hypot(w[0], w[1])
  let v0Raw: Vector3
  if (hw > SAP_VERTICAL_RATIO_TOLERANCE) {
    const xy2 = w[0] * w[0] + w[1] * w[1]
    const s = Math.sqrt(xy2)
    v0Raw = s > 0 ? [(-w[0] * w[2]) / s, (-w[1] * w[2]) / s, s] : [0, 1, 0]
  } else {
    v0Raw = [0, 1, 0]
  }
  const u0 = normalize(cross(v0Raw, w), 'areaAxes(u0)')
  const v0 = cross(w, u0)
  if (alpha === 0) {
    return { u: u0, v: v0, w }
  }
  const c = Math.cos(alpha)
  const s = Math.sin(alpha)
  return {
    u: [c * u0[0] + s * v0[0], c * u0[1] + s * v0[1], c * u0[2] + s * v0[2]],
    v: [-s * u0[0] + c * v0[0], -s * u0[1] + c * v0[1], -s * u0[2] + c * v0[2]],
    w,
  }
}

/**
 * 检查截面局部方向 `bDir（w）`、`hDir（v）` 是否构成垂直于杆轴 `uAxis` 的单位正交基。
 *
 * 返回 `undefined` 表示合法；否则返回包含数值误差的可读问题描述。
 */
export function sectionAxesProblem(
  bDir: Vector3,
  hDir: Vector3,
  uAxis: Vector3,
): string | undefined {
  for (const [label, vec] of [
    ['bDir（w）', bDir],
    ['hDir（v）', hDir],
  ] as const) {
    const norm = Math.hypot(vec[0], vec[1], vec[2])
    if (!Number.isFinite(norm) || norm === 0) {
      return `${label} = [${vec.join(', ')}] 是零向量或含非有限分量，定不出截面方向。`
    }
    if (Math.abs(norm - 1) > ORTHOGONALITY_TOLERANCE) {
      return (
        `${label} = [${vec.join(', ')}] 不是单位向量（长度 ${norm.toPrecision(6)}，` +
        `容差 ±${ORTHOGONALITY_TOLERANCE}）。`
      )
    }
    const alongU = Math.abs(dot(vec, uAxis))
    if (!Number.isFinite(alongU) || alongU > ORTHOGONALITY_TOLERANCE) {
      return (
        `${label} = [${vec.join(', ')}] 与杆轴 u 不垂直（|dir·u| = ${alongU.toPrecision(6)}，` +
        `容差 ${ORTHOGONALITY_TOLERANCE}）。`
      )
    }
  }
  const dotVW = Math.abs(dot(bDir, hDir))
  if (!Number.isFinite(dotVW) || dotVW > ORTHOGONALITY_TOLERANCE) {
    return (
      `截面方向 bDir（w）与 hDir（v）不互相垂直（|bDir·hDir| = ${dotVW.toPrecision(6)}，` +
      `容差 ${ORTHOGONALITY_TOLERANCE}）。`
    )
  }
  return undefined
}

/** 截面平面 `(v, w)` 内的二阶惯性张量：绕 `v` 惯性矩 `Iv`、绕 `w` 惯性矩 `Iw` 及惯性积 `Ivw = ∫ v·w dA`。 */
export interface InertiaTensor2D {
  readonly Iv: number
  readonly Iw: number
  readonly Ivw?: number
}

/**
 * 2×2 截面惯性张量合同变换 `Q · M · Qᵀ`（从正交基 `from = (v, w)` 变到目标正交基 `to = (v, w)`）。
 *
 * 设 `M_from = [[Iw, Ivw], [Ivw, Iv]]`（分别对应 `∫v² dA`、`∫v·w dA`、`∫w² dA`），
 * `Q = [[v_to·v_from, v_to·w_from], [w_to·v_from, w_to·w_from]]`，
 * 返回目标基下的完整 `(Iv, Iw, Ivw)`，保证任意转角下往返可逆且不丢耦合项。
 */
export function transformInertiaTensor(
  tensor: InertiaTensor2D,
  from: { readonly v: Vector3; readonly w: Vector3 },
  to: { readonly v: Vector3; readonly w: Vector3 },
): { readonly Iv: number; readonly Iw: number; readonly Ivw: number } {
  const q00 = dot(to.v, from.v)
  const q01 = dot(to.v, from.w)
  const q10 = dot(to.w, from.v)
  const q11 = dot(to.w, from.w)
  const iwFrom = tensor.Iw
  const ivFrom = tensor.Iv
  const ivwFrom = tensor.Ivw ?? 0

  if (ivwFrom === 0) {
    return {
      Iw: iwFrom * q00 * q00 + ivFrom * q01 * q01,
      Iv: iwFrom * q10 * q10 + ivFrom * q11 * q11,
      Ivw: iwFrom * q00 * q10 + ivFrom * q01 * q11,
    }
  }

  const t00 = iwFrom * q00 + ivwFrom * q01
  const t01 = ivwFrom * q00 + ivFrom * q01
  const t10 = iwFrom * q10 + ivwFrom * q11
  const t11 = ivwFrom * q10 + ivFrom * q11
  return {
    Iw: q00 * t00 + q01 * t01,
    Iv: q10 * t10 + q11 * t11,
    Ivw: q00 * t10 + q01 * t11,
  }
}

/**
 * 把截面主惯性矩 `(Iv, Iw)` 从方向 `(v, w)` 合同投影到目标局部轴 `to = (v, w)`。
 */
export function projectPrincipalMoments(
  moments: { readonly Iv: number; readonly Iw: number },
  from: { readonly v: Vector3; readonly w: Vector3 },
  to: { readonly v: Vector3; readonly w: Vector3 },
): { readonly Iv: number; readonly Iw: number; readonly Ivw: number } {
  return transformInertiaTensor(moments, from, to)
}

function projectShearAreaOnAxis(
  areas: { readonly Asv: number; readonly Asw: number },
  from: { readonly v: Vector3; readonly w: Vector3 },
  axis: Vector3,
): number {
  const cv = dot(axis, from.v)
  const cw = dot(axis, from.w)
  // 权重为 0 的项直接跳过，避免 `Infinity * 0 -> NaN`。
  const fromV = cv === 0 ? 0 : areas.Asv * cv * cv
  const fromW = cw === 0 ? 0 : areas.Asw * cw * cw
  return fromV + fromW
}

/**
 * 把截面主方向剪切面积 `(Asv, Asw)` 从 `(v, w)` 投影到目标正交基 `to = (v, w)`。
 */
export function projectShearAreas(
  areas: { readonly Asv: number; readonly Asw: number },
  from: { readonly v: Vector3; readonly w: Vector3 },
  to: { readonly v: Vector3; readonly w: Vector3 },
): { readonly Asv: number; readonly Asw: number } {
  return {
    Asv: projectShearAreaOnAxis(areas, from, to.v),
    Asw: projectShearAreaOnAxis(areas, from, to.w),
  }
}
