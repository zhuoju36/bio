/**
 * 稳定系数与等效弯矩系数 —— **GB 50429-2007 附录 B / 附录 C / 8.2.1**。
 *
 * ## 轴心受压稳定系数 φ（附录 B）
 *
 * ```text
 * λ̄ = (λ/π)·√(f0.2/E)
 * η = α(λ̄ − λ0)
 * φ = [(1+η+λ̄²) − √((1+η+λ̄²)² − 4λ̄²)] / (2λ̄²)
 * ```
 *
 * 弱硬化（T6）：α=0.20、λ0=0.15；强硬化：α=0.35、λ0=0.10（附录 B）。
 *
 * ## 梁整体稳定系数 φb（附录 C）
 *
 * ```text
 * φb = [(1+η+λ̄²) − √((1+η+λ̄²)² − 4λ̄²)] / (2λ̄²)，η = α(λ̄ − λ0)
 * λ̄ = √(Wex·f / Mcr)
 * Mcr = β1·π²E Iy/ly² · √[(Iω/Iy)(1 + G It lω²/(π²E Iω))]
 * ```
 *
 * 弱硬化：α=0.20、λ0=0.36；强硬化：α=0.25、λ0=0.30。双轴对称闭合截面
 * （箱形/圆管）按 8.2.1-4 取 φb=1.0。Mcr 取荷载作用于剪心、βy=0、ea=0、
 * β1 默认 1.0（均匀弯曲，保守）；不模拟跨间侧向支承与扭转约束。
 */

import type { HardeningClass } from './types.ts'

export interface PerryCoefficient {
  readonly alpha: number
  readonly lambda0: number
}

/** 轴心受压（附录 B）的 α、λ0。 */
export function columnCurve(hardening: HardeningClass): PerryCoefficient {
  return hardening === 'weak' ? { alpha: 0.2, lambda0: 0.15 } : { alpha: 0.35, lambda0: 0.1 }
}

/** 受弯整体稳定（附录 C）的 α、λ0。 */
export function beamCurve(hardening: HardeningClass): PerryCoefficient {
  return hardening === 'weak' ? { alpha: 0.2, lambda0: 0.36 } : { alpha: 0.25, lambda0: 0.3 }
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value))
}

/** Perry 曲线：φ = [(1+η+λ̄²) − √(...)]/(2λ̄²)。 */
export function perryFactor(lambdaBar: number, curve: PerryCoefficient): number {
  if (!Number.isFinite(lambdaBar) || lambdaBar < 0) {
    throw new Error(`相对长细比 λ̄ 必须是有限非负数，实际 ${String(lambdaBar)}`)
  }
  if (lambdaBar === 0) return 1
  const eta = curve.alpha * (lambdaBar - curve.lambda0)
  const a = 1 + eta + lambdaBar * lambdaBar
  const discriminant = a * a - 4 * lambdaBar * lambdaBar
  if (discriminant < 0) {
    throw new Error(
      `稳定系数判别式为负（λ̄=${lambdaBar.toFixed(6)}，α=${curve.alpha}，λ0=${curve.lambda0}）：输入或系数异常。`,
    )
  }
  const phi = (a - Math.sqrt(discriminant)) / (2 * lambdaBar * lambdaBar)
  return clamp01(phi)
}

export interface ColumnStability {
  readonly phi: number
  readonly lambda: number
  readonly lambdaBar: number
  readonly alpha: number
  readonly lambda0: number
  readonly hardening: HardeningClass
}

/** 轴心受压稳定系数（附录 B）。 */
export function columnStabilityCoefficient(
  lambda: number,
  f02Pa: number,
  ePa: number,
  hardening: HardeningClass,
): ColumnStability {
  if (!Number.isFinite(lambda) || lambda < 0) throw new Error(`长细比 λ 必须是有限非负数，实际 ${String(lambda)}`)
  if (!Number.isFinite(f02Pa) || f02Pa <= 0) throw new Error(`f0.2 必须是正有限数，实际 ${String(f02Pa)}`)
  if (!Number.isFinite(ePa) || ePa <= 0) throw new Error(`弹性模量 E 必须是正有限数，实际 ${String(ePa)}`)
  const lambdaBar = (lambda / Math.PI) * Math.sqrt(f02Pa / ePa)
  const curve = columnCurve(hardening)
  const phi = perryFactor(lambdaBar, curve)
  return { phi, lambda, lambdaBar, ...curve, hardening }
}

/** 欧拉参数 N'Ex = NEx/1.2 = π²EA/(1.2λ²)（8.2.1 条文说明）。 */
export function eulerParameter(lambda: number, ePa: number, area: number): number {
  if (!Number.isFinite(lambda) || lambda <= 0) return Number.POSITIVE_INFINITY
  if (!Number.isFinite(ePa) || ePa <= 0 || !Number.isFinite(area) || area <= 0) {
    throw new Error(`欧拉参数需要正的 E 与 A（E=${String(ePa)}，A=${String(area)}）`)
  }
  return (Math.PI * Math.PI * ePa * area) / (1.2 * lambda * lambda)
}

/**
 * 等效弯矩系数 βmx/βmy（8.2.1-2 1) a）：βm = 0.65 + 0.35 M2/M1。
 * M1、M2 为绝对值较大/较小端弯矩；同号（同向曲率）取正、异号取负。
 */
export function equivalentMomentFactor(m1: number, m2: number): number {
  if (!Number.isFinite(m1) || !Number.isFinite(m2)) {
    throw new Error(`端弯矩必须是有限数（M1=${String(m1)}，M2=${String(m2)}）`)
  }
  if (Math.abs(m1) <= 1e-12) return 1
  const ratio = clamp(m2 / m1, -1, 1)
  return clamp(0.65 + 0.35 * ratio, 0.3, 1)
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** 无端弯矩但有横向荷载时 βm=1.0（8.2.1-2 1) c）。 */
export function spanLoadMomentFactor(): number {
  return 1
}

/** 8.2.1-2 1) b：有端弯矩和横向荷载同时作用。 */
export function combinedLoadMomentFactor(sameCurvature: boolean): number {
  return sameCurvature ? 1.0 : 0.85
}

/** 压弯公式修正系数 η1：弱硬化 0.75、强硬化 0.9。 */
export function eta1Of(hardening: HardeningClass): number {
  return hardening === 'weak' ? 0.75 : 0.9
}

/** 截面影响系数 η（8.2.1-4）：闭口 0.7、开口 1.0。 */
export function sectionInfluenceEta(closed: boolean): number {
  return closed ? 0.7 : 1
}

/** 表 6.1.1 截面塑性发展系数 γx、γy（适用于 H / 箱形 / 圆管，双轴对称）。 */
export function plasticDevelopmentFactors(
  shape: 'h' | 'box' | 'ring',
  hardening: HardeningClass,
): { readonly gammaX: number; readonly gammaY: number } {
  if (shape === 'h' && hardening === 'weak') return { gammaX: 1.0, gammaY: 1.05 }
  return { gammaX: 1.0, gammaY: 1.0 }
}

export interface BeamStabilityInput {
  readonly closed: boolean
  readonly hardening: HardeningClass
  /** 强轴毛截面模量（m³）。 */
  readonly wx: number
  /** 强轴抗弯强度设计值（Pa）。 */
  readonly f: number
  /** 弱轴惯性矩（m⁴）。 */
  readonly iy: number
  readonly warpingConstant: number
  readonly torsionConstant: number
  /** 侧向计算长度 ly（m）。 */
  readonly lateralLength: number
  /** 扭转屈曲计算长度 lω（m）。 */
  readonly torsionLength: number
  readonly elasticModulus: number
  readonly shearModulus: number
  /** β1（表 C-2）；缺省 1.0。 */
  readonly beta1: number
}

export interface BeamStability {
  readonly phiB: number
  readonly lambdaBar: number
  readonly mcr: number
  readonly beta1: number
  readonly formula: 'closed' | 'C-1'
  readonly alpha: number
  readonly lambda0: number
}

/** 受弯构件整体稳定系数 φb（附录 C；闭合截面取 1.0）。 */
export function beamStabilityFactor(input: BeamStabilityInput): BeamStability {
  const { closed, hardening } = input
  const curve = beamCurve(hardening)
  if (closed) {
    return {
      phiB: 1,
      lambdaBar: 0,
      mcr: Number.POSITIVE_INFINITY,
      beta1: input.beta1,
      formula: 'closed',
      ...curve,
    }
  }
  for (const [label, value] of [
    ['Wx', input.wx],
    ['f', input.f],
    ['Iy', input.iy],
    ['Iω', input.warpingConstant],
    ['It', input.torsionConstant],
    ['ly', input.lateralLength],
    ['lω', input.torsionLength],
    ['E', input.elasticModulus],
    ['G', input.shearModulus],
  ] as const) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new Error(`φb 计算需要正的${label}（实际 ${String(value)}）`)
    }
  }
  if (!Number.isFinite(input.beta1) || input.beta1 <= 0) {
    throw new Error(`β1 必须是正的有限数，实际 ${String(input.beta1)}`)
  }
  const { elasticModulus: E, shearModulus: G, iy: Iy, warpingConstant: Iw, torsionConstant: It } = input
  const ly = input.lateralLength
  const lw = input.torsionLength
  const root = Math.sqrt(
    (Iw / Iy) * (1 + (G * It * lw * lw) / (Math.PI * Math.PI * E * Iw)),
  )
  const mcr = input.beta1 * ((Math.PI * Math.PI * E * Iy) / (ly * ly)) * root
  if (!Number.isFinite(mcr) || mcr <= 0) {
    throw new Error(`弯扭临界弯矩 Mcr 不是有限正数（${String(mcr)}）；无法求 φb`)
  }
  const lambdaBar = Math.sqrt((input.wx * input.f) / mcr)
  const phiB = perryFactor(lambdaBar, curve)
  return { phiB, lambdaBar, mcr, beta1: input.beta1, formula: 'C-1', ...curve }
}
