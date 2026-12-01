/**
 * 斜截面受剪承载力与箍筋需求（GB 50010-2010 6.3）。
 *
 * ## 矩形梁（6.3.4-2，一般受弯构件）
 *
 * ```text
 * V ≤ αcv·ft·b·h0 + fyv·(Asv/s)·h0      αcv = 0.7（一般受弯构件）
 * ```
 *
 * 集中荷载作用下的独立梁规范允许取 `αcv = 1.75/(λ+1)`（λ 为剪跨比，
 * 1.5≤λ≤3）。首版不识别"独立梁/集中荷载占 75% 以上"的条件，统一取
 * **0.7**：对 λ=1.5 恰好相等，对 λ>1.5 偏安全（1.75/(λ+1) < 0.7）；
 * 这是明确的保守口径，报告限制里写明。
 *
 * ## 矩形柱（6.3.12）
 *
 * ```text
 * V ≤ 1.75/(λ+1)·ft·b·h0 + fyv·(Asv/s)·h0 + 0.07N
 * λ = M/(V·h0)，1≤λ≤3；N > 0.3·fc·A 时取 0.3·fc·A
 * ```
 *
 * 首版柱只做偏心受压（N 压为正）；偏心受拉 6.3.14 不做。
 *
 * ## 受剪截面限制（6.3.1）
 *
 * ```text
 * hw/b ≤ 4 : V ≤ 0.25·βc·fc·b·h0
 * hw/b ≥ 6 : V ≤ 0.20·βc·fc·b·h0
 * 4 < hw/b < 6 : 线性内插
 * ```
 *
 * 矩形截面 `hw = h0`。超过限制表示截面尺寸不足，**不是**"多配箍筋就能过"。
 */

import { shearSectionLimit } from './codes.ts'

/** 受剪设计结果。 */
export interface ShearDesign {
  readonly ok: true
  /** 所需箍筋 Asv/s（m²/m；报告里乘以 1e6 显示为 mm²/m）。 */
  readonly asvPerS: number
  /** 混凝土项（含柱轴压力有利项）承担的剪力（N）。 */
  readonly vc: number
  /** 箍筋项需承担的剪力（N）；≤0 表示混凝土已够。 */
  readonly vs: number
  /** 柱的剪跨比 λ；梁为 null。 */
  readonly lambda: number | null
  /** 受剪截面限制 Vmax（N）。 */
  readonly vMax: number
  /** 限制系数（0.25 / 0.20 / 内插）。 */
  readonly coefficient: number
  /** hw/b。 */
  readonly hwRatio: number
  /** 截面限制是否已超过（V > Vmax）。 */
  readonly sectionInsufficient: boolean
}

/** 受剪设计失败（输入非法）。 */
export interface ShearFailure {
  readonly ok: false
  readonly reason: string
}

export type ShearOutcome = ShearDesign | ShearFailure

/** 受剪设计输入。 */
export interface ShearInput {
  readonly role: 'beam' | 'column'
  /** 剪力设计值（N，取绝对值，已乘 γRE）。 */
  readonly V: number
  /** 弯矩设计值（N·m，取绝对值；柱的 λ 用）。 */
  readonly M: number
  /** 轴向压力（N，压为正；柱用）。 */
  readonly N: number
  readonly b: number
  readonly h0: number
  readonly A: number
  readonly fc: number
  readonly ft: number
  readonly fyv: number
  readonly betaC: number
}

/** 计算受剪承载力与所需 Asv/s。 */
export function designShear(input: ShearInput): ShearOutcome {
  const { role, V, M, N, b, h0, A, fc, ft, fyv, betaC } = input
  if (![V, M, N, b, h0, A, fc, ft, fyv, betaC].every((value) => Number.isFinite(value))) {
    return { ok: false, reason: '受剪设计输入含非有限数' }
  }
  if (V < 0) return { ok: false, reason: `剪力必须取绝对值（实际 ${V}）` }
  if (!(b > 0) || !(h0 > 0) || !(A > 0) || !(fc > 0) || !(ft > 0) || !(fyv > 0) || !(betaC > 0)) {
    return { ok: false, reason: '受剪设计输入 b/h0/A/fc/ft/fyv/βc 必须为正' }
  }
  const limit = shearSectionLimit({ betaC, fc, b, h0 })
  const vMax = limit.vMax
  let vc: number
  let lambda: number | null = null
  if (role === 'beam') {
    vc = 0.7 * ft * b * h0
  } else {
    // 6.3.12：λ = M/(V·h0)，1≤λ≤3；V=0 时取上限 3（偏安全）。
    lambda = V > 1e-12 ? M / (V * h0) : 3
    if (!Number.isFinite(lambda)) lambda = 3
    lambda = Math.min(3, Math.max(1, lambda))
    const nCap = Math.min(N, 0.3 * fc * A)
    vc = (1.75 / (lambda + 1)) * ft * b * h0 + 0.07 * Math.max(0, nCap)
  }
  const vs = V - vc
  const asvPerS = vs > 0 ? vs / (fyv * h0) : 0
  if (!Number.isFinite(asvPerS)) {
    return { ok: false, reason: 'Asv/s 计算结果非有限数' }
  }
  return {
    ok: true,
    asvPerS,
    vc,
    vs,
    lambda,
    vMax,
    coefficient: limit.coefficient,
    hwRatio: limit.hwRatio,
    sectionInsufficient: V > vMax,
  }
}
