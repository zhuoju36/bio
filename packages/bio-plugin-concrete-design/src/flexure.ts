/**
 * 正截面承载力公式 —— 矩形梁抗弯（GB 50010-2010 6.2.10）与矩形柱对称配筋
 * 偏心受压（6.2.17）。
 *
 * 公式按规范原文实现，不做"经验系数"：
 *
 * ## 矩形梁（6.2.10）
 *
 * ```text
 * α1·fc·b·x = fy·As                (6.2.10-1，单筋)
 * M ≤ α1·fc·b·x·(h0 − x/2)        (6.2.10-2)
 * x ≤ ξb·h0                        (6.2.10-3)
 * ```
 *
 * 令 `αs = M/(α1·fc·b·h0²)`，则 `ξ = x/h0 = 1 − √(1−2αs)`，
 * `As = α1·fc·b·h0·ξ/fy`。`αs > ξb(1−0.5ξb)` 表示按单筋截面已超筋，
 * 显式失败（不静默按 ξb 配筋后报"通过"）。
 *
 * ## 矩形柱对称配筋（6.2.17）
 *
 * ```text
 * N ≤ α1·fc·b·x + fy'·As' − σs·As          (6.2.17-1)
 * N·e ≤ α1·fc·b·x·(h0 − x/2) + fy'·As'·(h0 − as')  (6.2.17-2)
 * e = ei + h/2 − as                        (6.2.17-3)
 * ei = e0 + ea                             (6.2.17-4)
 * ```
 *
 * - **大偏心** `x ≤ ξb·h0`：σs = fy，且对称配筋 As'=As 使 6.2.17-1 退化为
 *   `N = α1·fc·b·x`，故 `x = N/(α1·fc·b)`，再由 6.2.17-2 解 As；
 *   若 `x < 2as'`，受压钢筋不屈服，按 6.2.14 取 `As = N·e's/(fy·(h0−as'))`，
 *   其中 `e's = ei − h/2 + as'`。
 * - **小偏心** `x > ξb·h0`：σs 按 6.2.8-3 线性近似，规范给出对称配筋
 *   近似式 **6.2.17-8**（求 ξ）与 **6.2.17-7**（求 As）：
 *
 * ```text
 * ξ = (N − ξb·α1·fc·b·h0) / [ (N·e − 0.43·α1·fc·b·h0²)
 *       / ((β1 − ξb)(h0 − as')) + α1·fc·b·h0 ] + ξb        (6.2.17-8)
 * As = [N·e − ξ(1 − 0.5ξ)·α1·fc·b·h0²] / [fy'·(h0 − as')]  (6.2.17-7)
 * ```
 *
 * `ξ > β1` 时取 `ξ = β1`（规范 6.2.19-3/-4 对腹部钢筋的同类处理；
 * 这里显式记录 `xiCapped`，报告里说明）。As 算出负值表示混凝土本身已够，
 * 按 0 返回，由最小配筋率控制。
 *
 * 首版**不做**：二阶效应（6.2.3/6.2.4 的 Cm-ηns）、双向偏心（6.2.21）、
 * T/I 形（6.2.11/6.2.18）、腹部均匀配筋（6.2.19）、偏心受拉（6.2.23）。
 */

/** 梁抗弯设计结果。 */
export interface BeamFlexureDesign {
  readonly ok: true
  /** 所需受拉钢筋面积（m²）。 */
  readonly asRequired: number
  /** 相对受压区高度 ξ = x/h0。 */
  readonly xi: number
  /** 受压区高度 x（m）。 */
  readonly x: number
  /** αs = M/(α1·fc·b·h0²)。 */
  readonly alphaS: number
  /** 界限破坏时的 αs 上限。 */
  readonly alphaSMax: number
  /** 内力臂系数 γs。 */
  readonly gammaS: number
}

/** 梁抗弯失败（超筋/截面不足）。 */
export interface BeamFlexureFailure {
  readonly ok: false
  readonly reason: string
  /** 界限破坏对应的最大单筋面积（m²），用于结果表/报告。 */
  readonly asMax: number
  readonly alphaS: number
  readonly alphaSMax: number
  readonly xiB: number
}

export type BeamFlexureOutcome = BeamFlexureDesign | BeamFlexureFailure

/** 梁抗弯设计输入。 */
export interface BeamFlexureInput {
  /** 弯矩设计值（N·m，取绝对值）。 */
  readonly M: number
  readonly b: number
  readonly h0: number
  readonly fc: number
  readonly fy: number
  readonly alpha1: number
  readonly xiB: number
}

/**
 * 单筋矩形梁抗弯配筋（GB 50010-2010 6.2.10）。
 *
 * @returns `{ok:false}` 只在**超筋/截面不足**时；这不是异常，是设计结果。
 */
export function designRectBeamFlexure(input: BeamFlexureInput): BeamFlexureOutcome {
  const { M, b, h0, fc, fy, alpha1, xiB } = input
  const alphaSMax = xiB * (1 - 0.5 * xiB)
  if (![M, b, h0, fc, fy, alpha1, xiB].every((value) => Number.isFinite(value))) {
    return {
      ok: false,
      reason: '抗弯设计输入含非有限数，无法计算',
      asMax: Number.NaN,
      alphaS: Number.NaN,
      alphaSMax: Number.NaN,
      xiB,
    }
  }
  if (M < 0) {
    return {
      ok: false,
      reason: `弯矩必须取绝对值（实际 ${M}）`,
      asMax: Number.NaN,
      alphaS: Number.NaN,
      alphaSMax,
      xiB,
    }
  }
  if (!(b > 0) || !(h0 > 0) || !(fc > 0) || !(fy > 0) || !(alpha1 > 0) || !(xiB > 0)) {
    return {
      ok: false,
      reason: '抗弯设计输入必须为正（b/h0/fc/fy/α1/ξb）',
      asMax: Number.NaN,
      alphaS: Number.NaN,
      alphaSMax,
      xiB,
    }
  }
  const alphaS = M / (alpha1 * fc * b * h0 * h0)
  const asMax = (alpha1 * fc * b * xiB * h0) / fy
  if (alphaS > alphaSMax) {
    return {
      ok: false,
      reason:
        `按单筋矩形截面已超筋：αs=${alphaS.toFixed(6)} > αs,max=ξb(1−0.5ξb)=${alphaSMax.toFixed(6)}` +
        `（ξb=${xiB.toFixed(4)}）。GB 50010-2010 6.2.10-3 要求 x≤ξb·h0；` +
        `单筋最大面积 ${(asMax * 1e6).toFixed(0)} mm²。请配置受压钢筋或加大截面——` +
        '首版不自动按双筋截面设计。',
      asMax,
      alphaS,
      alphaSMax,
      xiB,
    }
  }
  const discriminant = 1 - 2 * alphaS
  if (!(discriminant >= 0)) {
    return {
      ok: false,
      reason: `1−2αs = ${discriminant} 为负：弯矩超过单筋矩形截面的极限，截面不足`,
      asMax,
      alphaS,
      alphaSMax,
      xiB,
    }
  }
  const xi = 1 - Math.sqrt(discriminant)
  const gammaS = 0.5 * (1 + Math.sqrt(discriminant))
  const asRequired = (alpha1 * fc * b * h0 * xi) / fy
  return { ok: true, asRequired, xi, x: xi * h0, alphaS, alphaSMax, gammaS }
}

/** 已有配筋的梁抗弯承载力（用于"实际配筋能否承担"的复核）。 */
export function beamFlexureCapacity(input: {
  readonly as: number
  readonly b: number
  readonly h0: number
  readonly fc: number
  readonly fy: number
  readonly alpha1: number
  readonly xiB: number
}): { readonly ok: true; readonly mu: number; readonly x: number; readonly xi: number } | { readonly ok: false; readonly reason: string } {
  const { as, b, h0, fc, fy, alpha1, xiB } = input
  if (![as, b, h0, fc, fy, alpha1, xiB].every((value) => Number.isFinite(value))) {
    return { ok: false, reason: '承载力复核输入含非有限数' }
  }
  if (as <= 0 || b <= 0 || h0 <= 0 || fc <= 0 || fy <= 0) {
    return { ok: false, reason: '承载力复核输入必须为正' }
  }
  const x = (fy * as) / (alpha1 * fc * b)
  const xi = x / h0
  if (xi > xiB) {
    return { ok: false, reason: `配筋对应 x/h0=${xi.toFixed(4)} > ξb=${xiB.toFixed(4)}，已超筋` }
  }
  return { ok: true, mu: alpha1 * fc * b * x * (h0 - x / 2), x, xi }
}

/* ───────────────────────────── 矩形柱对称配筋 ───────────────────────────── */

/** 柱偏心受压设计结果。 */
export interface ColumnDesign {
  readonly ok: true
  /** 对称单侧所需钢筋面积（m²，As=As'）。 */
  readonly asEach: number
  /** 全部纵筋面积（m²，2×单侧）。 */
  readonly asTotal: number
  readonly mode: 'large' | 'small'
  /** 受压区高度（m）。 */
  readonly x: number
  /** 相对受压区高度 ξ = x/h0。 */
  readonly xi: number
  /** 轴向压力偏心距 e0=M/N（m）。 */
  readonly e0: number
  /** 附加偏心距 ea（m）。 */
  readonly ea: number
  /** 初始偏心距 ei=e0+ea（m）。 */
  readonly ei: number
  /** 轴向压力作用点至受拉钢筋合力点距离 e（m）。 */
  readonly e: number
  /** 小偏心近似式是否把 ξ 截到 β1。 */
  readonly xiCapped: boolean
  /** 原始算出的 As（可能为负；负值表示混凝土本身已够）。 */
  readonly asRaw: number
}

/** 柱设计失败。 */
export interface ColumnFailure {
  readonly ok: false
  readonly reason: string
}

export type ColumnOutcome = ColumnDesign | ColumnFailure

/** 柱设计输入。 */
export interface ColumnDesignInput {
  /** 轴向压力设计值（N，**压为正**；调用方保证 > 0）。 */
  readonly N: number
  /** 弯矩设计值（N·m，取绝对值）。 */
  readonly M: number
  readonly b: number
  readonly h: number
  /** as = as'（mm）。 */
  readonly asMm: number
  readonly fc: number
  readonly fy: number
  readonly alpha1: number
  readonly beta1: number
  readonly xiB: number
}

/**
 * 矩形截面对称配筋偏心受压（GB 50010-2010 6.2.17）。
 *
 * 只接受 **N > 0（受压）**；轴心/偏心受拉由调用方显式拒绝。
 */
export function designRectColumnSym(input: ColumnDesignInput): ColumnOutcome {
  const { N, M, b, h, asMm, fc, fy, alpha1, beta1, xiB } = input
  if (![N, M, b, h, asMm, fc, fy, alpha1, beta1, xiB].every((value) => Number.isFinite(value))) {
    return { ok: false, reason: '偏心受压设计输入含非有限数' }
  }
  if (!(N > 0)) {
    return { ok: false, reason: `轴向压力必须为正（压为正），实际 ${N}；偏心受拉首版不做` }
  }
  if (!(M >= 0) || !(b > 0) || !(h > 0) || !(asMm > 0)) {
    return { ok: false, reason: '偏心受压设计输入必须满足 M≥0、b/h/as>0' }
  }
  const as = asMm / 1000
  const h0 = h - as
  if (!(h0 > 0)) return { ok: false, reason: `有效高度 h0 = h − as = ${h0.toFixed(3)} m 非正` }
  if (h0 <= as) {
    return { ok: false, reason: `h0=${h0.toFixed(3)} ≤ as'=${as.toFixed(3)}：as 过大，无法形成内力臂` }
  }
  const e0 = M / N
  const ea = Math.max(0.02, h / 30)
  const ei = e0 + ea
  const e = ei + h / 2 - as
  if (e <= 0) return { ok: false, reason: `偏心距 e=${e.toFixed(3)} m 非正` }

  const large = (): ColumnDesign => {
    // 大偏心：σs = fy，对称配筋时 6.2.17-1 → N = α1·fc·b·x。
    const x = N / (alpha1 * fc * b)
    let asRaw: number
    if (x >= 2 * as) {
      asRaw = (N * e - alpha1 * fc * b * x * (h0 - x / 2)) / (fy * (h0 - as))
    } else {
      // x < 2as'：受压钢筋不屈服，按 6.2.14 取 As = N·e's/(fy·(h0−as'))。
      const ePrime = ei - h / 2 + as
      asRaw = (N * Math.max(0, ePrime)) / (fy * (h0 - as))
    }
    return {
      ok: true,
      asEach: Math.max(0, asRaw),
      asTotal: Math.max(0, asRaw) * 2,
      mode: 'large',
      x,
      xi: x / h0,
      e0,
      ea,
      ei,
      e,
      xiCapped: false,
      asRaw,
    }
  }

  const xLarge = N / (alpha1 * fc * b)
  const xiBLimit = xiB * h0
  if (xLarge <= xiBLimit) {
    return large()
  }

  // 小偏心：6.2.17-8 求 ξ，6.2.17-7 求 As。
  const numeratorXi = N - xiB * alpha1 * fc * b * h0
  const denominatorXi =
    (N * e - 0.43 * alpha1 * fc * b * h0 * h0) / ((beta1 - xiB) * (h0 - as)) +
    alpha1 * fc * b * h0
  if (!Number.isFinite(denominatorXi) || denominatorXi === 0) {
    return { ok: false, reason: '6.2.17-8 的 ξ 分母为 0/非有限数，无法求解' }
  }
  let xi = numeratorXi / denominatorXi + xiB
  let xiCapped = false
  if (!Number.isFinite(xi)) {
    return { ok: false, reason: '6.2.17-8 解出的 ξ 非有限数' }
  }
  if (xi > beta1) {
    xi = beta1
    xiCapped = true
  }
  if (xi < xiB) {
    // 数值上落回大偏心范围：用大偏心式重算，避免小偏心公式在边界外给出虚假结果。
    return large()
  }
  const asRaw =
    (N * e - xi * (1 - 0.5 * xi) * alpha1 * fc * b * h0 * h0) / (fy * (h0 - as))
  return {
    ok: true,
    asEach: Math.max(0, asRaw),
    asTotal: Math.max(0, asRaw) * 2,
    mode: 'small',
    x: xi * h0,
    xi,
    e0,
    ea,
    ei,
    e,
    xiCapped,
    asRaw,
  }
}
