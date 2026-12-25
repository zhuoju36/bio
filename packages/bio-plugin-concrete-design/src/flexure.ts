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
 * 二阶效应（6.2.3/6.2.4 的 Cm-ηns）在 `secondOrder.ts` 计算；双向偏压按
 * 6.2.21 的 Nikitin 近似式在本文件做**承载力复核**（见
 * `verifyRectColumnBiaxial`）。
 *
 * 首版**不做**：T/I 形（6.2.11/6.2.18）、腹部均匀配筋（6.2.19）、
 * 偏心受拉（6.2.23）。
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

  // 小偏心（N > ξb·α1·fc·b·h0）：优先按 GB 50010-2010 6.2.17-8 / 6.2.17-7 计算；
  // 但当 6.2.17-8 分母穿零/变号（Ne < 0.43·α1·fc·b·h0²）或 ξ 越界时，禁止误回退大偏心，
  // 改用 6.2.17-1 / 6.2.17-2 精确联立平衡方程并施加全截面轴力平衡下限（ADR-0079 A-23）。
  const xiMax = h / h0
  const solveSmallExact = (): { readonly xi: number; readonly asEach: number } => {
    const sigmaS = (xiVal: number): number => {
      const linear = fy * ((xiVal - beta1) / (xiB - beta1))
      return Math.max(-fy, Math.min(fy, linear))
    }
    const asFromAxial = (xiVal: number): number => {
      const denom = fy - sigmaS(xiVal)
      if (!(denom > 1e-9)) return Number.POSITIVE_INFINITY
      return (N - alpha1 * fc * b * xiVal * h0) / denom
    }
    const momentResidual = (xiVal: number): number => {
      const asVal = Math.max(0, asFromAxial(xiVal))
      return (
        alpha1 * fc * b * xiVal * (1 - 0.5 * xiVal) * h0 * h0 +
        fy * asVal * (h0 - as) -
        N * e
      )
    }
    const xiZeroSteel = N / (alpha1 * fc * b * h0)
    const upperXi = Math.min(xiMax, Math.max(xiB + 1e-9, xiZeroSteel))
    if (momentResidual(upperXi) >= 0) {
      // 轴力或纯混凝土已满足弯矩要求：取 upperXi 处满足轴力与弯矩双平衡的最小配筋。
      const asAxial = Math.max(0, asFromAxial(upperXi))
      const asMoment = Math.max(
        0,
        (N * e - upperXi * (1 - 0.5 * upperXi) * alpha1 * fc * b * h0 * h0) / (fy * (h0 - as)),
      )
      return { xi: upperXi, asEach: Math.max(asAxial, asMoment) }
    }
    let lo = xiB + 1e-12
    let hi = upperXi
    for (let iter = 0; iter < 64; iter += 1) {
      const mid = (lo + hi) / 2
      if (momentResidual(mid) > 0) lo = mid
      else hi = mid
    }
    const xiSolved = (lo + hi) / 2
    const asAxial = Math.max(0, asFromAxial(xiSolved))
    const asMoment = Math.max(
      0,
      (N * e - xiSolved * (1 - 0.5 * xiSolved) * alpha1 * fc * b * h0 * h0) / (fy * (h0 - as)),
    )
    return { xi: xiSolved, asEach: Math.max(asAxial, asMoment) }
  }

  // 全截面受压轴力平衡下限（x = h, σs = -fy）：N ≤ α1·fc·b·h + 2·fy·As。
  const asFullSectionAxialMin = Math.max(0, (N - alpha1 * fc * b * h) / (2 * fy))
  const numeratorXi = N - xiB * alpha1 * fc * b * h0
  const denominatorXi =
    (N * e - 0.43 * alpha1 * fc * b * h0 * h0) / ((beta1 - xiB) * (h0 - as)) +
    alpha1 * fc * b * h0

  let xi: number
  let xiCapped = false
  let asRaw: number
  if (!Number.isFinite(denominatorXi) || denominatorXi <= 0) {
    const exact = solveSmallExact()
    xi = exact.xi
    xiCapped = xi >= xiMax - 1e-12
    asRaw = Math.max(exact.asEach, asFullSectionAxialMin)
  } else {
    xi = numeratorXi / denominatorXi + xiB
    if (!Number.isFinite(xi) || xi < xiB) {
      // 6.2.17-8 近似式在边界处失真时绝不回退大偏心，改走 6.2.17-1/-2 精确联立解。
      const exact = solveSmallExact()
      xi = exact.xi
      xiCapped = xi >= xiMax - 1e-12
      asRaw = Math.max(exact.asEach, asFullSectionAxialMin)
    } else if (xi > beta1) {
      xi = beta1
      xiCapped = true
      const asByMoment =
        (N * e - xi * (1 - 0.5 * xi) * alpha1 * fc * b * h0 * h0) / (fy * (h0 - as))
      const exact = solveSmallExact()
      asRaw = Math.max(asByMoment, exact.asEach, asFullSectionAxialMin)
    } else {
      asRaw = Math.max(
        (N * e - xi * (1 - 0.5 * xi) * alpha1 * fc * b * h0 * h0) / (fy * (h0 - as)),
        asFullSectionAxialMin,
      )
    }
  }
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


/* ─────────────────── 双向偏压承载力（GB 50010-2010 6.2.21） ─────────────────── */

/** 双向偏压承载力复核输入（压力与弯矩均取设计值，压为正）。 */
export interface BiaxialColumnInput {
  /** 轴向压力设计值（N，压为正）。 */
  readonly N: number
  /** 强轴弯矩设计值（N·m，取绝对值）。 */
  readonly Mx: number
  /** 弱轴弯矩设计值（N·m，取绝对值）。 */
  readonly My: number
  /** 假定实配全部纵筋面积（m²，对称配筋）。 */
  readonly asProvided: number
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

/** 双向偏压承载力复核结果。 */
export interface BiaxialColumnCapacity {
  readonly ok: true
  /** 双向偏压承载力 Nu=1/(1/Nux+1/Nuy−1/Nu0)（N）。 */
  readonly Nu: number
  /** 轴心受压承载力 Nu0=fc·A+fy·As,total（N；6.2.15 取等号，不计 φ 与 0.9）。 */
  readonly Nu0: number
  /** 绕强轴的单向偏心受压承载力（N），e0x=Mx/N。 */
  readonly Nux: number
  /** 绕弱轴的单向偏心受压承载力（N），e0y=My/N。 */
  readonly Nuy: number
  /** 强轴偏心距 e0x=Mx/N（m）。 */
  readonly e0x: number
  /** 弱轴偏心距 e0y=My/N（m）。 */
  readonly e0y: number
  /** 强轴附加偏心距 ea=max(20mm, h/30)（m）。 */
  readonly eax: number
  /** 弱轴附加偏心距 ea=max(20mm, b/30)（m）。 */
  readonly eay: number
  /** 强轴初始偏心距 eix=e0x+eax（m）。 */
  readonly eix: number
  /** 弱轴初始偏心距 eiy=e0y+eay（m）。 */
  readonly eiy: number
  readonly asProvided: number
}

/** 双向偏压复核失败（输入无效/反算不出承载力）。 */
export interface BiaxialColumnFailure {
  readonly ok: false
  readonly reason: string
}

export type BiaxialColumnOutcome = BiaxialColumnCapacity | BiaxialColumnFailure

/**
 * 固定偏心距 e0 下，按 6.2.17 反算给定 As 能承担的最大轴向压力。
 *
 * 对固定 e0，随 N 增大 6.2.17 所需 As 单调增大；在 [0, upper] 上二分。
 * 返回 `{ok:false}` 而不是 0/NaN，让调用方显式跳过。
 */
function columnCapacityAtFixedEccentricity(input: {
  readonly e0: number
  readonly width: number
  readonly depth: number
  readonly asMm: number
  readonly asProvided: number
  readonly upper: number
  readonly fc: number
  readonly fy: number
  readonly alpha1: number
  readonly beta1: number
  readonly xiB: number
}): { readonly ok: true; readonly N: number } | { readonly ok: false; readonly reason: string } {
  const { e0, width, depth, asMm, asProvided, upper, fc, fy, alpha1, beta1, xiB } = input
  if (!(upper > 0) || !Number.isFinite(upper)) {
    return { ok: false, reason: '二分上限 Nu0 必须为正的有限数' }
  }
  const feasible = (Ntrial: number): boolean => {
    const trial = designRectColumnSym({
      N: Ntrial,
      M: e0 * Ntrial,
      b: width,
      h: depth,
      asMm,
      fc,
      fy,
      alpha1,
      beta1,
      xiB,
    })
    if (!trial.ok) return false
    return trial.asTotal <= asProvided * (1 + 1e-9)
  }
  if (feasible(upper)) return { ok: true, N: upper }
  let low = 0
  // 极小轴压（大偏心距 e0）时先按纯弯极限承载力上界收缩初始区间，避免 40 次线性二分精度丢失或归零（ADR-0079 A-23）。
  const h0Eff = depth - asMm / 1000
  const pureFlexureUpper = fy * asProvided * h0Eff + 0.5 * alpha1 * fc * width * h0Eff * h0Eff
  let high = e0 > 0 ? Math.min(upper, (pureFlexureUpper * 2) / e0) : upper
  if (!(high > 0) || !Number.isFinite(high)) high = upper
  // 若上界估得过紧（feasible(high) 仍为 true），倍增回到可行/不可行跨界区间。
  while (high < upper && feasible(high)) {
    low = high
    high = Math.min(upper, high * 2)
  }
  const maxIterations = 80
  for (let index = 0; index < maxIterations; index++) {
    const mid = (low + high) / 2
    if (!(mid > 0) || mid === low || mid === high) break
    if (feasible(mid)) low = mid
    else high = mid
    if (low > 0 && high - low <= 1e-11 * high) break
  }
  if (!(low > 0) || !Number.isFinite(low)) {
    return { ok: false, reason: '在 [0, Nu0] 内找不到满足假定配筋的单轴受压承载力' }
  }
  return { ok: true, N: low }
}

/**
 * 矩形对称配筋柱双向偏压承载力复核（GB 50010-2010 6.2.21）。
 *
 * ```text
 * Nu  = 1/(1/Nux + 1/Nuy − 1/Nu0)
 * Nu0 = fc·A + fy·As,total                       （6.2.15 取等号）
 * Nux = 绕强轴、e0x=Mx/N 时按 6.2.17 反算的承载力 （截面深度 h）
 * Nuy = 绕弱轴、e0y=My/N 时按 6.2.17 反算的承载力 （截面深度 b）
 * ```
 *
 * `Nux/Nuy` 通过固定 e0、在 [0,Nu0] 上二分 `designRectColumnSym.asTotal ≤ asProvided`
 * 求得；6.2.17 内部会加 ea=max(20mm, 偏心方向边长/30)，与 6.2.21 的
 * `eix=e0x+ea` 口径一致。本函数只给承载力，不反算所需 As。
 */
export function verifyRectColumnBiaxial(input: BiaxialColumnInput): BiaxialColumnOutcome {
  const { N, Mx, My, asProvided, b, h, asMm, fc, fy, alpha1, beta1, xiB } = input
  if (
    ![N, Mx, My, asProvided, b, h, asMm, fc, fy, alpha1, beta1, xiB].every((value) =>
      Number.isFinite(value),
    )
  ) {
    return { ok: false, reason: '双向偏压复核输入含非有限数，无法计算' }
  }
  if (!(N > 0)) {
    return { ok: false, reason: `双向偏压承载力复核要求 N>0（压为正），实际 ${N}` }
  }
  if (
    !(asProvided > 0) ||
    !(b > 0) ||
    !(h > 0) ||
    !(asMm > 0) ||
    !(fc > 0) ||
    !(fy > 0) ||
    !(alpha1 > 0) ||
    !(beta1 > 0) ||
    !(xiB > 0)
  ) {
    return { ok: false, reason: '双向偏压复核输入必须满足 As/b/h/as/fc/fy/α1/β1/ξb>0' }
  }
  if (!(beta1 > xiB)) {
    return { ok: false, reason: `β1=${beta1} 必须大于 ξb=${xiB}，否则 6.2.17 小偏心式无法求解` }
  }
  const as = asMm / 1000
  if (!(h - as > as) || !(b - as > as)) {
    return {
      ok: false,
      reason: `有效高度不足：强轴 h0=${(h - as).toFixed(3)} m、弱轴 h0=${(b - as).toFixed(3)} m（须大于 as=${as.toFixed(3)} m）`,
    }
  }
  const A = b * h
  const Nu0 = fc * A + fy * asProvided
  if (!(Nu0 > 0) || !Number.isFinite(Nu0)) {
    return { ok: false, reason: '轴心受压承载力 Nu0 非正/非有限数' }
  }
  const e0x = Math.abs(Mx) / N
  const e0y = Math.abs(My) / N
  const eax = Math.max(0.02, h / 30)
  const eay = Math.max(0.02, b / 30)
  const strong = columnCapacityAtFixedEccentricity({
    e0: e0x,
    width: b,
    depth: h,
    asMm,
    asProvided,
    upper: Nu0,
    fc,
    fy,
    alpha1,
    beta1,
    xiB,
  })
  if (!strong.ok) return { ok: false, reason: `强轴单向承载力：${strong.reason}` }
  const weak = columnCapacityAtFixedEccentricity({
    e0: e0y,
    width: h,
    depth: b,
    asMm,
    asProvided,
    upper: Nu0,
    fc,
    fy,
    alpha1,
    beta1,
    xiB,
  })
  if (!weak.ok) return { ok: false, reason: `弱轴单向承载力：${weak.reason}` }
  const Nux = Math.min(strong.N, Nu0)
  const Nuy = Math.min(weak.N, Nu0)
  if (!(Nux > 0) || !(Nuy > 0) || !Number.isFinite(Nux) || !Number.isFinite(Nuy)) {
    return { ok: false, reason: '单向承载力 Nux/Nuy 非正/非有限数，无法代入 6.2.21' }
  }
  const inverse = 1 / Nux + 1 / Nuy - 1 / Nu0
  if (!(inverse > 0) || !Number.isFinite(inverse)) {
    return { ok: false, reason: '6.2.21 的 1/Nu 非正/非有限数，无法得到 Nu' }
  }
  const Nu = 1 / inverse
  if (!(Nu > 0) || !Number.isFinite(Nu)) {
    return { ok: false, reason: '6.2.21 的 Nu 非正/非有限数' }
  }
  return {
    ok: true,
    Nu,
    Nu0,
    Nux,
    Nuy,
    e0x,
    e0y,
    eax,
    eay,
    eix: e0x + eax,
    eiy: e0y + eay,
    asProvided,
  }
}
