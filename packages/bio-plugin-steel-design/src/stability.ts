/**
 * 稳定系数与等效弯矩系数 —— **GB 50017-2017 附录 D / 附录 C / 8.2.1**。
 *
 * 每条公式都写清条文号与适用范围；数值必须能逐条手算复核（见
 * `stability.test.ts` 与 `docs/p296-steel-design.md` 的手算例题）。
 *
 * ## 一、轴心受压稳定系数 φ（附录 D.0.5）
 *
 * ```text
 * λn = (λ/π)·√(fy/E)
 * λn ≤ 0.215 : φ = 1 − α1·λn²
 * λn > 0.215 : φ = 1/(2λn²)·[(α2 + α3·λn + λn²) − √((α2 + α3·λn + λn²)² − 4λn²)]
 * ```
 *
 * 系数（表 D.0.5）：
 *
 * | 类别 | α1 | α2 | α3 |
 * |---|---|---|---|
 * | a | 0.41 | 0.986 | 0.152 |
 * | b | 0.65 | 0.965 | 0.300 |
 * | c（λn ≤ 1.05） | 0.73 | 0.906 | 0.595 |
 * | c（λn > 1.05） | 0.73 | 1.216 | 0.302 |
 * | d（λn ≤ 1.05） | 1.35 | 0.868 | 0.915 |
 * | d（λn > 1.05） | 1.35 | 1.375 | 0.432 |
 *
 * c/d 类 λn>1.05 行**只换 α2/α3，α1 不变**：表 D.0.5 里 1.216/1.375 是 α2、
 * 0.302/0.432 是 α3（α1 列与上一行合并单元格）。这一点由附录 D 的 φ 表反算
 * 钉住：λn=1.29（表行 120）时 c 类 φ≈0.379、d 类 φ≈0.328。
 *
 * ## 二、受弯构件整体稳定系数 φb（附录 C）
 *
 *  - 闭口截面（箱形/圆管）：φb = 1.0（8.2.1 条文）；
 *  - H 型钢、均匀弯曲且 λy·εk ≤ 120：C.0.5-1
 *    `φb = 1.07 − λy²/(44000·εk²)`；
 *  - 否则按 C.0.1-1（双轴对称、βb = 1.0）：
 *    `φb = (4320/λy²)·(A·h/Wx)·√(1+(λy·t1/(4.4h))²)·εk²`，
 *    算得 > 0.6 时按 C.0.1-7 `φb = 1.07 − 0.282/φb`。
 *
 * C.0.5 的适用条件是「均匀弯曲」；本插件把用户给的 `Cb` 作为**附加**
 * 等效弯矩系数乘在 φb 上（默认 1.0），并在结果 inputs 里记录，避免与
 * GB 的 βb 混淆。
 *
 * ## 三、等效弯矩系数 β（8.2.1）
 *
 * - βmx（无侧移框架柱/两端支承构件，无横向荷载）：`0.6 + 0.4·M2/M1`；
 * - βtx（平面外）：`0.65 + 0.35·M2/M1`；
 * - 无端弯矩但有横向荷载：βmx 按 8.2.1-7 `1 − 0.18·N/Ncr`（全跨均布）
 *   或 8.2.1-6 `1 − 0.36·N/Ncr`（跨中集中）。本插件只识别线荷载，
 *   因此按均布公式，并把「跨间线荷载」写进 inputs。
 * - M1/M2 的符号：构件无反弯点取同号，有反弯点取异号，|M1| ≥ |M2|。
 *
 * ## 四、欧拉参数（8.2.1-2 / 8.2.5-3）
 *
 * ```text
 * N'Ex = π²·E·A/(1.1·λx²)
 * N'Ey = π²·E·A/(1.1·λy²)
 * ```
 */

import type { DesignSectionShape, StabilityCurve } from './types.ts'

/** 附录 D.0.5 的系数表。 */
interface CurveCoefficients {
  readonly alpha1: number
  readonly alpha2: number
  readonly alpha3: number
}

function coefficientsOf(curve: StabilityCurve, lambdaN: number): CurveCoefficients {
  switch (curve) {
    case 'a':
      return { alpha1: 0.41, alpha2: 0.986, alpha3: 0.152 }
    case 'b':
      return { alpha1: 0.65, alpha2: 0.965, alpha3: 0.3 }
    case 'c':
      // 表 D.0.5：λn>1.05 只换 α2/α3，α1 仍是 0.73（不是把 1.216 当 α1）。
      return lambdaN <= 1.05
        ? { alpha1: 0.73, alpha2: 0.906, alpha3: 0.595 }
        : { alpha1: 0.73, alpha2: 1.216, alpha3: 0.302 }
    case 'd':
      return lambdaN <= 1.05
        ? { alpha1: 1.35, alpha2: 0.868, alpha3: 0.915 }
        : { alpha1: 1.35, alpha2: 1.375, alpha3: 0.432 }
  }
}

/** 轴心受压稳定系数结果（含中间量，便于计算书复算）。 */
export interface StabilityCoefficient {
  readonly phi: number
  readonly lambda: number
  readonly lambdaN: number
  readonly curve: StabilityCurve
  readonly alpha1: number
  readonly alpha2: number
  readonly alpha3: number
  /** `low` = λn ≤ 0.215 分支；`high` = 另一分支。 */
  readonly branch: 'low' | 'high'
}

/**
 * 轴心受压稳定系数 φ。
 *
 * @throws λ/fy/E 非法、或公式判别式为负（数值上不可能，出现即输入坏了）。
 */
export function stabilityCoefficient(
  lambda: number,
  fyPa: number,
  ePa: number,
  curve: StabilityCurve,
): StabilityCoefficient {
  if (!Number.isFinite(lambda) || lambda < 0) {
    throw new Error(`长细比 λ 必须是有限的非负数，实际 ${String(lambda)}`)
  }
  if (!Number.isFinite(fyPa) || fyPa <= 0) {
    throw new Error(`屈服强度 fy 必须是正有限数，实际 ${String(fyPa)}`)
  }
  if (!Number.isFinite(ePa) || ePa <= 0) {
    throw new Error(`弹性模量 E 必须是正有限数，实际 ${String(ePa)}`)
  }
  const lambdaN = (lambda / Math.PI) * Math.sqrt(fyPa / ePa)
  if (!Number.isFinite(lambdaN)) {
    throw new Error(`正则化长细比 λn 不是有限数（λ=${lambda}，fy=${fyPa}，E=${ePa}）`)
  }
  const coefficients = coefficientsOf(curve, lambdaN)
  if (lambdaN <= 0.215) {
    const phi = 1 - coefficients.alpha1 * lambdaN * lambdaN
    return {
      phi: clampPhi(phi),
      lambda,
      lambdaN,
      curve,
      ...coefficients,
      branch: 'low',
    }
  }
  const lambdaSquared = lambdaN * lambdaN
  const sum = coefficients.alpha2 + coefficients.alpha3 * lambdaN + lambdaSquared
  const discriminant = sum * sum - 4 * lambdaSquared
  if (discriminant < 0) {
    throw new Error(
      `稳定系数 φ 的判别式为负（λn=${lambdaN.toFixed(6)}，` +
        `α2=${coefficients.alpha2}，α3=${coefficients.alpha3}）：` +
        '数值上不可能出现，说明输入或系数表被破坏。',
    )
  }
  const phi = (sum - Math.sqrt(discriminant)) / (2 * lambdaSquared)
  return {
    phi: clampPhi(phi),
    lambda,
    lambdaN,
    curve,
    ...coefficients,
    branch: 'high',
  }
}

function clampPhi(phi: number): number {
  if (!Number.isFinite(phi)) {
    throw new Error(`稳定系数 φ 不是有限数（${String(phi)}）`)
  }
  // 公式在 λ→0 时给出 1；浮点噪声偶尔略大于 1，物理上 φ ≤ 1。
  return Math.min(1, Math.max(0, phi))
}

/** 正则化长细比 λn。 */
export function normalizedSlenderness(lambda: number, fyPa: number, ePa: number): number {
  return (lambda / Math.PI) * Math.sqrt(fyPa / ePa)
}

/** 欧拉参数 N'Ex（N）。λ=0 时无意义，返回 Infinity 由调用方拒绝。 */
export function eulerParameter(lambda: number, ePa: number, area: number): number {
  if (!Number.isFinite(lambda) || lambda <= 0) return Number.POSITIVE_INFINITY
  if (!Number.isFinite(ePa) || ePa <= 0 || !Number.isFinite(area) || area <= 0) {
    throw new Error(`欧拉参数需要正的 E 与 A（E=${String(ePa)}，A=${String(area)}）`)
  }
  return (Math.PI * Math.PI * ePa * area) / (1.1 * lambda * lambda)
}

/**
 * 等效弯矩系数（8.2.1-5 / 8.2.1-12）。
 *
 * @param m1 较大端弯矩（N·m，截面内力口径；可正可负）
 * @param m2 较小端弯矩（同口径）
 * @param kind `mx` = 0.6+0.4·M2/M1；`tx` = 0.65+0.35·M2/M1
 */
export function equivalentMomentFactor(m1: number, m2: number, kind: 'mx' | 'tx'): number {
  if (!Number.isFinite(m1) || !Number.isFinite(m2)) {
    throw new Error(`端弯矩必须是有限数（M1=${String(m1)}，M2=${String(m2)}）`)
  }
  if (Math.abs(m1) <= 1e-12) return 1
  const ratio = Math.max(-1, Math.min(1, m2 / m1))
  const beta = kind === 'mx' ? 0.6 + 0.4 * ratio : 0.65 + 0.35 * ratio
  // 8.2.1-5 的比值区间是 [-1,1]，β 落在 [0.2,1]；浮点噪声夹一下。
  return Math.max(0.2, Math.min(1, beta))
}

/**
 * 无端弯矩但有横向荷载时的 βmx（8.2.1-6 / 8.2.1-7）。
 *
 * @param nRatio N/Ncr；Ncr 为弹性临界力 π²EI/(μl)²，本插件用 N'Ex/1.1
 *        的关系算（见 8.2.1 条文说明：N/N'Ex 与 N/Ncr 只差 1.1 的系数）。
 * @param loadKind 线荷载按均布公式；集中荷载本插件不识别（首版只做线荷载）。
 */
export function spanLoadMomentFactor(
  nRatio: number,
  loadKind: 'uniform' | 'point',
): number {
  const ratio = Number.isFinite(nRatio) ? Math.max(0, nRatio) : 0
  const beta = loadKind === 'uniform' ? 1 - 0.18 * ratio : 1 - 0.36 * ratio
  return Math.max(0.2, Math.min(1, beta))
}

/** φb 计算输入。 */
export interface PhiBInput {
  /**
   * 设计截面形状。附录 C 的 φb 公式只对 H 形（开口）与箱形 / 圆管（闭口，
   * φb = 1）实现；T / 槽 / 角 / Z 的稳定系数公式不在首版范围，传入时显式抛错。
   */
  readonly shape: DesignSectionShape
  /** 侧向支承点间长细比 λy（对弱轴）。 */
  readonly lambdaY: number
  /** 钢号修正系数 εk。 */
  readonly epsilonK: number
  readonly area: number
  /** 截面全高（m）。 */
  readonly height: number
  /** 强轴毛截面模量（m³）。 */
  readonly wx: number
  /** 受压翼缘厚（m）。 */
  readonly flangeThickness: number
  /** 用户给的 Cb（乘在 φb 上；默认 1）。 */
  readonly cb?: number
}

/** φb 结果（含公式分支，写进计算书）。 */
export interface PhiBResult {
  readonly phiB: number
  readonly phiB0: number
  readonly formula: 'closed' | 'C.0.5-1' | 'C.0.1-1'
  readonly correction: boolean
  readonly lambdaY: number
  readonly epsilonK: number
}

/**
 * 均匀弯曲受弯构件的整体稳定系数 φb（附录 C）。
 *
 * @throws 参数非法、或 λy=0（无侧向支承概念时由调用方处理）。
 */
export function phiBOf(input: PhiBInput): PhiBResult {
  const { shape, lambdaY, epsilonK, area, height, wx, flangeThickness } = input
  if (shape !== 'h' && shape !== 'box' && shape !== 'ring') {
    throw new Error(
      `截面形状 ${JSON.stringify(shape)} 的整体稳定系数 φb 未实现：` +
        'GB 50017-2017 附录 C 首版只实现 H 形与闭口截面（箱形 / 圆管）；' +
        'T / 槽 / 角 / Z 形不套 H 形公式。',
    )
  }
  if (shape === 'box' || shape === 'ring') {
    return {
      phiB: 1,
      phiB0: 1,
      formula: 'closed',
      correction: false,
      lambdaY,
      epsilonK,
    }
  }
  if (!Number.isFinite(lambdaY) || lambdaY <= 0) {
    throw new Error(`H 型钢的 φb 需要正的 λy（实际 ${String(lambdaY)}）`)
  }
  if (!Number.isFinite(epsilonK) || epsilonK <= 0) {
    throw new Error(`φb 需要正的 εk（实际 ${String(epsilonK)}）`)
  }
  if (!Number.isFinite(area) || area <= 0 || !Number.isFinite(height) || height <= 0) {
    throw new Error('φb 需要正的 A 与 h')
  }
  if (!Number.isFinite(wx) || wx <= 0) {
    throw new Error('φb 需要正的强轴截面模量 Wx')
  }
  if (!Number.isFinite(flangeThickness) || flangeThickness <= 0) {
    throw new Error('φb 需要正的受压翼缘厚 t1')
  }
  let phiB0: number
  let formula: PhiBResult['formula']
  if (lambdaY * epsilonK <= 120) {
    formula = 'C.0.5-1'
    phiB0 = 1.07 - (lambdaY * lambdaY) / (44000 * epsilonK * epsilonK)
  } else {
    formula = 'C.0.1-1'
    phiB0 =
      (4320 / (lambdaY * lambdaY)) *
      ((area * height) / wx) *
      Math.sqrt(1 + ((lambdaY * flangeThickness) / (4.4 * height)) ** 2) *
      epsilonK *
      epsilonK
  }
  let correction = false
  // C.0.1-7 的「φb > 0.6 时用相关公式代替」只针对 C.0.1-1 的解析式；
  // C.0.5 的近似公式本身已经给出 φb，规范只要求算得 > 1.0 时取 1.0，
  // 不能再套一次 C.0.1-7（那会把 0.98 降到 0.78，偏不安全）。
  if (formula === 'C.0.1-1' && phiB0 > 0.6) {
    phiB0 = 1.07 - 0.282 / phiB0
    correction = true
  }
  const cb = input.cb ?? 1
  if (!Number.isFinite(cb) || cb <= 0) {
    throw new Error(`Cb 必须是正的有限数，实际 ${String(cb)}`)
  }
  const phiB = Math.min(1, Math.max(0, phiB0 * cb))
  return { phiB, phiB0, formula, correction, lambdaY, epsilonK }
}

/* ─────────────────────────── 抗震调整系数 ─────────────────────────── */

/**
 * 承载力抗震调整系数 γRE。
 *
 * 依据：
 *  - GB 50011-2010（2024 年版）表 5.4.2：钢 柱、梁 强度 0.75；
 *    柱、支撑 **稳定 0.80**；
 *  - GB 55002-2021 表 4.0.7：钢柱 0.75、支撑 0.80（表未分强度/稳定）。
 *
 * 两者在「稳定」上不一致时取**更严**的 0.80（D/C = γRE·S/R，γRE 大则
 * 承载力折减更多）。这是本插件唯一一处「两本规范取严」的显式选择，
 * 结果 inputs 里会写明 `gammaREBasis`。
 */
export const GAMMA_RE_STRENGTH = 0.75
export const GAMMA_RE_STABILITY = 0.8

/** 取 γRE；不考虑抗震或组合不含地震时返回 1。 */
export function gammaREFor(
  kind: 'strength' | 'stability',
  considerSeismic: boolean,
  combinationHasSeismic: boolean,
): { readonly gammaRE: number; readonly basis: string } {
  if (!considerSeismic || !combinationHasSeismic) {
    return {
      gammaRE: 1,
      basis: considerSeismic
        ? '组合不含地震作用，不乘 γRE'
        : '首选项关闭「考虑抗震调整」，不乘 γRE',
    }
  }
  return kind === 'strength'
    ? {
        gammaRE: GAMMA_RE_STRENGTH,
        basis: 'GB 50011-2010 表 5.4.2 / GB 55002-2021 表 4.0.7：钢柱、梁 强度 0.75',
      }
    : {
        gammaRE: GAMMA_RE_STABILITY,
        basis:
          'GB 50011-2010 表 5.4.2：柱、支撑 稳定 0.80；GB 55002-2021 表 4.0.7 未分强度/稳定，取更严者 0.80',
      }
}
