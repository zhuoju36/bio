/**
 * 偏心受压构件弯矩作用平面内的 P-δ 二阶效应
 * （GB 50010-2010 6.2.3 / 6.2.4，2015 年版）。
 *
 * ## 6.2.3 可忽略二阶效应的条件
 *
 * 对同一主轴方向，同时满足：
 *
 * ```text
 * μ  = N / (fc·A) ≤ 0.9
 * M1 / M2 ≤ 0.9                     （单曲率为正、双曲率为负）
 * lc / i ≤ 34 − 12·(M1 / M2)        i = 截面偏心方向边长 / √12
 * ```
 *
 * 三条件缺一不可；任一不满足即按 6.2.4 计算。注意 `M1/M2 ≤ 0.9` 是独立条件，
 * 不能只看长细比限值。`M1` 为绝对值较小端弯矩，`M2` 为绝对值较大端弯矩。
 *
 * ## 6.2.4 Cm-ηns
 *
 * ```text
 * M  = Cm·ηns·M2
 * Cm = 0.7 + 0.3·(M1/M2)，小于 0.7 时取 0.7
 * ηns = 1 + [1 / (1300·((M2/N + ea) / h0))] · (lc/h)² · ζc
 * ζc = 0.5·fc·A / N，大于 1 时取 1
 * Cm·ηns < 1 时取 1
 * ea = max(20 mm, 偏心方向截面最大尺寸 / 30)
 * ```
 *
 * 强轴、弱轴分别计算：强轴用截面高度 `h`（及 `h0`）与绕强轴端弯矩；
 * 弱轴用截面宽度 `b`（及弱轴有效高度）与绕弱轴端弯矩。N 为压力（正）。
 *
 * ## 适用边界
 *
 * - N ≤ 0（受拉/零）或 M2 = 0 时不放大，系数取 1，原因写进结果；
 * - 包络组合的 M1/M2 不唯一：由 `design.ts` 按最不利单曲率 `M1/M2=+1`
 *   调用，并注明 `basis: 'envelope-conservative'`；
 * - 体系侧移二阶效应（P-Δ，附录 B）不在这里处理。
 *
 * 只做确定性计算，不抛异常；输入非有限/几何非法时以 `{ok:false}` 返回，
 * 由调用方显式跳过并给出原因，不静默按 1 处理。
 */

/** 二阶放大所依据的组合来源。 */
export type SecondOrderBasis = 'static' | 'envelope-conservative'

/** 单个主轴方向的 6.2.3/6.2.4 输入。 */
export interface SecondOrderAxisInput {
  /** 轴向压力设计值（N，压为正）。 */
  readonly N: number
  /** 一端弯矩（N·m，带符号）。函数内部按绝对值区分 M1/M2。 */
  readonly M1: number
  /** 另一端弯矩（N·m，带符号）。 */
  readonly M2: number
  /** 构件计算长度 lc（m）。 */
  readonly lc: number
  /** 偏心方向截面边长（m）：强轴为 h，弱轴为 b。 */
  readonly dimension: number
  /** 偏心方向有效高度 h0（m）。 */
  readonly h0: number
  /** 混凝土抗压强度设计值（Pa）。 */
  readonly fc: number
  /** 截面面积（m²）。 */
  readonly A: number
  /** 是否存在跨间横向荷载；为 true 时按 Cm=1.0 与跨内最大弯矩计算（ADR-0079 A-24）。 */
  readonly hasSpanLoad?: boolean
  /** 跨内最大弯矩绝对值（N·m，仅在有跨间横向荷载或两端弯矩小于跨中时使用）。 */
  readonly maxSpanMoment?: number
}

/** 单个主轴方向的二阶效应结果。 */
export interface SecondOrderAxisResult {
  /** 弯矩放大系数（≥1）。 */
  readonly factor: number
  /** 是否满足 6.2.3 全部三条件（或无需放大）。 */
  readonly exempt: boolean
  /** 归一化后的较小端弯矩（带符号）。 */
  readonly M1: number
  /** 归一化后的较大端弯矩（带符号，绝对值较大）。 */
  readonly M2: number
  /** M1/M2；M2=0 时为 null。 */
  readonly ratio: number | null
  readonly Cm: number | null
  readonly etaNs: number | null
  readonly zetaC: number | null
  /** e0 = |M2|/N（m）；N≤0 时为 null。 */
  readonly e0: number | null
  /** 附加偏心距 ea（m）。 */
  readonly ea: number
  /** ei = e0 + ea（m）；N≤0 时为 null。 */
  readonly ei: number | null
  /** 长细比 lc/i。 */
  readonly lambda: number | null
  /** 6.2.3-1 的限值 34−12(M1/M2)；无法计算时为 null。 */
  readonly slendernessLimit: number | null
  /** 轴压比 μ=N/(fc·A)；N≤0 时为 null。 */
  readonly mu: number | null
  /** 判定/放大依据说明。 */
  readonly note: string
}

export type SecondOrderAxisOutcome =
  | { readonly ok: true; readonly result: SecondOrderAxisResult }
  | { readonly ok: false; readonly reason: string }

/** 一根矩形柱的双向输入。 */
export interface SecondOrderColumnInput {
  readonly N: number
  /** 强轴端弯矩（绕截面宽度轴 w；设计 Mx）。 */
  readonly strong: {
    readonly M1: number
    readonly M2: number
    readonly hasSpanLoad?: boolean
    readonly maxSpanMoment?: number
  }
  /** 弱轴端弯矩（绕截面高度轴 v；设计 My）。 */
  readonly weak: {
    readonly M1: number
    readonly M2: number
    readonly hasSpanLoad?: boolean
    readonly maxSpanMoment?: number
  }
  /** 截面宽度 b（m）。 */
  readonly b: number
  /** 截面高度 h（m）。 */
  readonly h: number
  /** 钢筋合力点至边缘距离 as（m）。 */
  readonly as: number
  /** 构件计算长度 lc（m）。 */
  readonly lc: number
  /** 混凝土抗压强度设计值（Pa）。 */
  readonly fc: number
  readonly basis: SecondOrderBasis
}

/** 一根柱两个主轴方向的二阶放大结果。 */
export interface SecondOrderApplication {
  readonly basis: SecondOrderBasis
  /** 求系数采用的轴向压力（N，压为正）。 */
  readonly N: number
  readonly M1x: number
  readonly M2x: number
  readonly M1y: number
  readonly M2y: number
  readonly strong: SecondOrderAxisResult
  readonly weak: SecondOrderAxisResult
  readonly note: string
}

export type SecondOrderColumnOutcome =
  | { readonly ok: true; readonly application: SecondOrderApplication }
  | { readonly ok: false; readonly reason: string }

const EXEMPT_TOLERANCE = 1e-9

function normalizeEndMoments(M1: number, M2: number): { readonly M1: number; readonly M2: number } {
  // 规范定义 M2 为绝对值较大端；调用方可能按杆端顺序传入，这里统一归一化。
  if (Math.abs(M1) > Math.abs(M2)) return { M1: M2, M2: M1 }
  return { M1, M2 }
}

/**
 * 一个主轴方向的 6.2.3 判定与 6.2.4 放大系数。
 *
 * M1/M2 符号：两端同号（单曲率）为正，异号（双曲率）为负。
 */
export function secondOrderAxisFactor(input: SecondOrderAxisInput): SecondOrderAxisOutcome {
  const { N, M1, M2, lc, dimension, h0, fc, A, hasSpanLoad = false, maxSpanMoment } = input
  if (![N, M1, M2, lc, dimension, h0, fc, A].every((value) => Number.isFinite(value))) {
    return { ok: false, reason: '二阶效应输入含非有限数，无法计算 Cm-ηns' }
  }
  if (maxSpanMoment !== undefined && !Number.isFinite(maxSpanMoment)) {
    return { ok: false, reason: '二阶效应跨内最大弯矩非有限数，无法计算 Cm-ηns' }
  }
  if (!(dimension > 0) || !(h0 > 0) || !(lc > 0) || !(fc > 0) || !(A > 0)) {
    return { ok: false, reason: '二阶效应输入必须满足 lc/h0/fc/A>0' }
  }
  const moments = normalizeEndMoments(M1, M2)
  const spanAbs = maxSpanMoment !== undefined ? Math.abs(maxSpanMoment) : 0
  const m2Abs = hasSpanLoad ? Math.max(Math.abs(moments.M2), spanAbs) : Math.abs(moments.M2)
  const ratio = hasSpanLoad ? (m2Abs > 0 ? 1 : null) : m2Abs > 0 ? moments.M1 / moments.M2 : null
  const ea = Math.max(0.02, dimension / 30)
  const lambda = lc / (dimension / Math.sqrt(12))
  if (!Number.isFinite(lambda)) {
    return { ok: false, reason: '长细比 lc/i 非有限数' }
  }
  if (!(N > 0)) {
    return {
      ok: true,
      result: {
        factor: 1,
        exempt: true,
        M1: moments.M1,
        M2: moments.M2,
        ratio,
        Cm: null,
        etaNs: null,
        zetaC: null,
        e0: null,
        ea,
        ei: null,
        lambda,
        slendernessLimit: ratio === null ? null : 34 - 12 * ratio,
        mu: null,
        note: 'N≤0（受拉/零），不产生 P-δ 附加弯矩，系数取 1。',
      },
    }
  }
  const mu = N / (fc * A)
  if (!Number.isFinite(mu)) {
    return { ok: false, reason: '轴压比 μ=N/(fc·A) 非有限数' }
  }
  if (m2Abs === 0 || ratio === null) {
    // 纯轴压短柱（满足 μ≤0.9 且 lc/i≤34）按 6.2.3 豁免；细长或高轴压纯压柱
    // 不得静默豁免，改按附加偏心距 ea 与 Cm=1.0 计算 ηns（ADR-0079 A-24）。
    const pureSlendernessLimit = 34
    const pureExempt =
      mu <= 0.9 + EXEMPT_TOLERANCE && lambda <= pureSlendernessLimit + EXEMPT_TOLERANCE
    if (pureExempt) {
      return {
        ok: true,
        result: {
          factor: 1,
          exempt: true,
          M1: moments.M1,
          M2: moments.M2,
          ratio: null,
          Cm: null,
          etaNs: null,
          zetaC: null,
          e0: 0,
          ea,
          ei: ea,
          lambda,
          slendernessLimit: null,
          mu,
          note: 'M2=0（无弯矩），且满足 μ≤0.9、lc/i≤34，按 6.2.3 不放大（系数 1）。',
        },
      }
    }
    const zetaC = Math.min(1, (0.5 * fc * A) / N)
    const eccentricityDenominator = 1300 * (ea / h0)
    if (
      !(eccentricityDenominator > 0) ||
      !Number.isFinite(eccentricityDenominator) ||
      !Number.isFinite(zetaC)
    ) {
      return { ok: false, reason: '6.2.4 的 ηns 分母非正/非有限数，无法计算' }
    }
    const etaNs = 1 + (1 / eccentricityDenominator) * (lc / dimension) ** 2 * zetaC
    return {
      ok: true,
      result: {
        factor: 1,
        exempt: false,
        M1: moments.M1,
        M2: moments.M2,
        ratio: null,
        Cm: 1,
        etaNs,
        zetaC,
        e0: 0,
        ea,
        ei: ea,
        lambda,
        slendernessLimit: pureSlendernessLimit,
        mu,
        note: `M2=0 但细长/高轴压（μ=${mu.toFixed(3)}, lc/i=${lambda.toFixed(1)}），按附加偏心距 ea 算得 ηns=${etaNs.toFixed(6)}；因一阶弯矩为 0，弯矩放大系数保持 1（纯轴压细长柱另须按 GB 50010 6.2.15 稳定系数 φ 或附加偏心弯矩 N·ea·ηns 复核）。`,
      },
    }
  }
  const slendernessLimit = 34 - 12 * ratio
  const exempt =
    !hasSpanLoad &&
    mu <= 0.9 + EXEMPT_TOLERANCE &&
    ratio <= 0.9 + EXEMPT_TOLERANCE &&
    lambda <= slendernessLimit + EXEMPT_TOLERANCE
  const Cm = hasSpanLoad ? 1 : Math.max(0.7, 0.7 + 0.3 * ratio)
  const e0 = m2Abs / N
  const ei = e0 + ea
  const zetaC = Math.min(1, (0.5 * fc * A) / N)
  const eccentricityDenominator = 1300 * (ei / h0)
  if (!(eccentricityDenominator > 0) || !Number.isFinite(eccentricityDenominator) || !Number.isFinite(zetaC)) {
    return { ok: false, reason: '6.2.4 的 ηns 分母非正/非有限数，无法计算' }
  }
  const etaNs = 1 + (1 / eccentricityDenominator) * (lc / dimension) ** 2 * zetaC
  if (!Number.isFinite(etaNs)) {
    return { ok: false, reason: '6.2.4 的 ηns 非有限数' }
  }
  const rawFactor = Cm * etaNs
  if (!Number.isFinite(rawFactor)) {
    return { ok: false, reason: 'Cm·ηns 非有限数' }
  }
  const factor = exempt ? 1 : Math.max(1, rawFactor)
  const condition = hasSpanLoad
    ? '存在跨间横向荷载，按 Cm=1.0 与跨内最大弯矩计算 6.2.4'
    : exempt
      ? '满足 μ≤0.9、M1/M2≤0.9 且 lc/i≤34−12(M1/M2)，按 6.2.3 不考虑 P-δ'
      : mu > 0.9 + EXEMPT_TOLERANCE
        ? 'μ>0.9，不满足 6.2.3'
        : ratio > 0.9 + EXEMPT_TOLERANCE
          ? 'M1/M2>0.9，不满足 6.2.3'
          : 'lc/i 超过 34−12(M1/M2)，不满足 6.2.3'
  return {
    ok: true,
    result: {
      factor,
      exempt,
      M1: moments.M1,
      M2: moments.M2,
      ratio,
      Cm,
      etaNs,
      zetaC,
      e0,
      ea,
      ei,
      lambda,
      slendernessLimit,
      mu,
      note: exempt
        ? `${condition}；不放大（系数 1）。`
        : `${condition}；按 6.2.4 对 M2 放大 ${factor.toFixed(6)} 倍。`,
    },
  }
}

/**
 * 矩形柱强轴/弱轴分别计算 Cm-ηns。
 *
 * 强轴：偏心方向边长 h、有效高度 h−as；弱轴：偏心方向边长 b、有效高度 b−as。
 */
export function secondOrderForColumn(input: SecondOrderColumnInput): SecondOrderColumnOutcome {
  const { N, strong, weak, b, h, as, lc, fc, basis } = input
  if (
    ![N, strong.M1, strong.M2, weak.M1, weak.M2, b, h, as, lc, fc].every((value) =>
      Number.isFinite(value),
    )
  ) {
    return { ok: false, reason: '柱二阶效应输入含非有限数，无法计算 Cm-ηns' }
  }
  if (!(b > 0) || !(h > 0) || !(lc > 0) || !(fc > 0)) {
    return { ok: false, reason: '柱二阶效应输入必须满足 b/h/lc/fc>0' }
  }
  if (!(as >= 0) || !(as < b) || !(as < h)) {
    return { ok: false, reason: `as=${as} m 不在 (0, min(b,h)) 范围内` }
  }
  const h0Strong = h - as
  const h0Weak = b - as
  if (!(h0Strong > as) || !(h0Weak > as)) {
    return {
      ok: false,
      reason: `有效高度不足：强轴 h0=${h0Strong.toFixed(3)} m、弱轴 h0=${h0Weak.toFixed(3)} m（须大于 as=${as.toFixed(3)} m）`,
    }
  }
  const A = b * h
  const strongOutcome = secondOrderAxisFactor({
    N,
    M1: strong.M1,
    M2: strong.M2,
    lc,
    dimension: h,
    h0: h0Strong,
    fc,
    A,
    ...(strong.hasSpanLoad === undefined ? {} : { hasSpanLoad: strong.hasSpanLoad }),
    ...(strong.maxSpanMoment === undefined ? {} : { maxSpanMoment: strong.maxSpanMoment }),
  })
  if (!strongOutcome.ok) return { ok: false, reason: `强轴：${strongOutcome.reason}` }
  const weakOutcome = secondOrderAxisFactor({
    N,
    M1: weak.M1,
    M2: weak.M2,
    lc,
    dimension: b,
    h0: h0Weak,
    fc,
    A,
    ...(weak.hasSpanLoad === undefined ? {} : { hasSpanLoad: weak.hasSpanLoad }),
    ...(weak.maxSpanMoment === undefined ? {} : { maxSpanMoment: weak.maxSpanMoment }),
  })
  if (!weakOutcome.ok) return { ok: false, reason: `弱轴：${weakOutcome.reason}` }
  const strongResult = strongOutcome.result
  const weakResult = weakOutcome.result
  return {
    ok: true,
    application: {
      basis,
      N,
      M1x: strongResult.M1,
      M2x: strongResult.M2,
      M1y: weakResult.M1,
      M2y: weakResult.M2,
      strong: strongResult,
      weak: weakResult,
      note:
        `强轴 M 放大 ${strongResult.factor.toFixed(6)} 倍（${strongResult.exempt ? '6.2.3 豁免' : '6.2.4'}），` +
        `弱轴 M 放大 ${weakResult.factor.toFixed(6)} 倍（${weakResult.exempt ? '6.2.3 豁免' : '6.2.4'}）；` +
        `计算长度 lc=${lc.toFixed(3)} m（默认按 μl=1.0 几何长度取，有侧移/悬臂柱请核对 lc）` +
        (basis === 'envelope-conservative' ? '；包络组合按 M1/M2=+1 保守取。' : '。'),
    },
  }
}
