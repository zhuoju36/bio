/**
 * 沿杆长的截面内力采样 —— 从**分析结果端力** + **组合的跨间线荷载**还原。
 *
 * ## 为什么不能只线性插值两端弯矩
 *
 * 跨间有横向线荷载时弯矩是二次/三次曲线，端弯矩之间的直线插值会漏掉跨中
 * 极值（简支梁均布荷载下跨中弯矩是端部 0 的两倍以上）。首版要出「站」，
 * 就必须按平衡方程采样，而不是把两个端点连成直线。
 *
 * 公式与 `bio-plugin-struct/client/loads.js`（SAP2000 `(u, v, w)` 右手系，
 * `u × v = w`）同一口径（局部 `u` 从 i 端起算）：
 *
 * ```text
 * Qv(x) = qv1·x + (qv2−qv1)·x²/(2L)      Vv(x) = Vv_i + Qv(x)
 * Qw(x) = qw1·x + (qw2−qw1)·x²/(2L)      Vw(x) = Vw_i + Qw(x)
 * Mw(x) = Mw_i + Vv_i·x + qv1·x²/2 + (qv2−qv1)·x³/(6L)
 * Mv(x) = Mv_i − (Vw_i·x + qw1·x²/2 + (qw2−qw1)·x³/(6L))
 * N(x)  = N_i + (N_j − N_i)·x/L
 * ```
 *
 * `N` 用线性插值：首版只处理线荷载（不含轴向分布荷载，派生层对 `local-u`
 * 也显式拒绝）；自重等竖向轴力在 FE 里以等效端力施加，端力之间的 N 本身
 * 就是线性/常量，线性插值精确。
 *
 * ## 未知均布分量（自重）的残余推断
 *
 * 客户端画内力图时用「端力差 − 显式线荷载积分」反推自重均布分量
 * （`bio-plugin-struct/client/loads.js`）。本模块沿用同一做法：它不需要
 * 密度/面积，也不会为了采样重新求解。反推之后必须过**闭包校验**：
 * `x=L` 处六个分量都要回到 j 端；不闭合就说明有未知的非均布荷载或方向投影
 * 错，**显式失败**（跳过该构件/组合并给原因），而不是画一条看起来正常的假曲线。
 *
 * ## 符号
 *
 * 端力 → 截面内力的换算与 `bio-struct-analysis/src/stress.ts` 一致：
 * 轴力 `N = −local[0] = +local[6]`（拉为正）；截面弯矩
 * i 端 `Mv = −local[4]`、`Mw = −local[5]`，j 端 `Mv = +local[10]`、`Mw = +local[11]`。
 * 设计用的 `Mx`（强轴）取截面 `Mw`（绕宽轴 w，SAP 3），`My`（弱轴）取截面 `Mv`
 * （绕高轴 v，SAP 2）；对应剪力 `Vz = Vv`（沿高轴 v 平面）、`Vy = Vw`（沿宽轴 w）。
 * （默认 `beta = 0`，截面宽度轴 w 与单元局部 w 重合；`β ≠ 0` 的构件在入口显式拒绝）。
 */

import type {
  DocumentLoadCombination,
  FrameAxes,
  LineLoad,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'

/** 端力 12 元组换成的截面内力（N / N·m，SAP2000 `(u, v, w)` 局部轴）。 */
export interface SectionEndForces {
  /** 轴力，拉为正。 */
  readonly N: number
  readonly Vv: number
  readonly Vw: number
  readonly T: number
  /** 绕局部 v（高轴/弱轴）的弯矩。 */
  readonly Mv: number
  /** 绕局部 w（宽轴/强轴）的弯矩。 */
  readonly Mw: number
}

/** 端力元组 → 截面内力。i/j 端的符号按 `stress.ts` 的口径。 */
export function sectionForcesFromTuple(
  tuple: ArrayLike<number>,
  end: 'i' | 'j',
): SectionEndForces {
  if (tuple.length < 12) {
    throw new Error(`端力元组至少 12 个分量，实际 ${tuple.length}`)
  }
  const value = (index: number): number => tuple[index] ?? Number.NaN
  if (end === 'i') {
    return {
      N: -value(0),
      Vv: value(1),
      Vw: value(2),
      T: -value(3),
      Mv: -value(4),
      Mw: -value(5),
    }
  }
  return {
    N: value(6),
    Vv: -value(7),
    Vw: -value(8),
    T: value(9),
    Mv: value(10),
    Mw: value(11),
  }
}

/**
 * ADR-0076 §1：含反应谱的包络组合在**原始 12 元组**上拆成
 * `S = (min + max) / 2` 与 `R = (max - min) / 2`（`R ≥ 0`）。
 *
 * 只有静力均值 `S` 是平衡的静力状态，可以送进跨内平衡采样/闭合检查；
 * `min` / `max` 因为 `i` / `j` 端取反号，逐分量取极值后既不闭合也不代表
 * 任何真实受力时刻，不能直接当作静力状态验算。
 */
export interface EnvelopeEndForceSplit {
  /** 逐分量的静力均值 S。 */
  readonly mean: Float64Array
  /** 逐分量的非负地震幅值半径 R。 */
  readonly radius: Float64Array
}

export type EnvelopeEndForceSplitOutcome =
  | { readonly ok: true; readonly split: EnvelopeEndForceSplit }
  | { readonly ok: false; readonly reason: string }

export function splitEnvelopeEndForceTuple(
  min: ArrayLike<number>,
  max: ArrayLike<number>,
): EnvelopeEndForceSplitOutcome {
  if (min.length !== max.length) {
    return {
      ok: false,
      reason: `min 支端力元组长度 ${min.length} 与 max 支 ${max.length} 不一致，无法逐分量拆分 S/R。`,
    }
  }
  if (min.length < 12) {
    return { ok: false, reason: `端力元组至少 12 个分量，实际 ${min.length}，无法拆分 S/R。` }
  }
  const count = min.length
  const mean = new Float64Array(count)
  const radius = new Float64Array(count)
  for (let index = 0; index < count; index++) {
    const low = min[index]
    const high = max[index]
    if (
      low === undefined ||
      high === undefined ||
      !Number.isFinite(low) ||
      !Number.isFinite(high)
    ) {
      return {
        ok: false,
        reason: `端力元组第 ${index} 个分量不是有限数（min=${String(low)}，max=${String(high)}），无法拆分 S/R。`,
      }
    }
    if (high < low) {
      return {
        ok: false,
        reason:
          `端力元组第 ${index} 个分量 max=${high} < min=${low}：` +
          '这不是 combineCaseResultsWithResponseSpectrum 生成的 S±R 包络（min 必须逐分量 ≤ max），无法拆分 R ≥ 0。',
      }
    }
    mean[index] = (low + high) / 2
    radius[index] = (high - low) / 2
  }
  return { ok: true, split: { mean, radius } }
}

/** 一个站的截面内力（设计口径）。 */
export interface StationForces {
  /** 距 i 端（m）。 */
  readonly station: number
  /** 0–1。 */
  readonly ratio: number
  /** 轴力（N，拉为正）。 */
  readonly N: number
  /** 强轴弯矩（N·m，取截面 Mw，绕宽轴 w）。 */
  readonly Mx: number
  /** 弱轴弯矩（N·m，取截面 Mv，绕高轴 v）。 */
  readonly My: number
  /** 弱轴方向/宽轴方向剪力 Vw（N）。 */
  readonly Vy: number
  /** 强轴/高轴方向剪力 Vv（N）。 */
  readonly Vz: number
  /** 扭矩（N·m；首版无分布扭矩，按两端线性插值）。 */
  readonly T: number
}

/** 一个端部、按设计口径（与 {@link StationForces} 同轴）的非负地震幅值。 */
export interface SectionForceAmplitude {
  readonly N: number
  readonly Mx: number
  readonly My: number
  readonly Vy: number
  readonly Vz: number
  readonly T: number
}

/** 地震幅值在单元两端的值（由 radius 元组换算）。 */
export interface EnvelopeAmplitudeEnds {
  readonly i: SectionForceAmplitude
  readonly j: SectionForceAmplitude
}

function amplitudeOf(forces: SectionEndForces): SectionForceAmplitude {
  return {
    N: Math.abs(forces.N),
    Mx: Math.abs(forces.Mw),
    My: Math.abs(forces.Mv),
    Vy: Math.abs(forces.Vw),
    Vz: Math.abs(forces.Vv),
    T: Math.abs(forces.T),
  }
}

/** 一个单元的 `R` 元组 → 两端各分量的非负幅值（与设计内力同轴）。 */
export function envelopeAmplitudeEnds(radiusTuple: ArrayLike<number>): EnvelopeAmplitudeEnds {
  return {
    i: amplitudeOf(sectionForcesFromTuple(radiusTuple, 'i')),
    j: amplitudeOf(sectionForcesFromTuple(radiusTuple, 'j')),
  }
}

/**
 * 某个站点上的地震幅值 R(x)。
 *
 * 包络结果只给出单元两端端力幅值，无法从中恢复幅值沿杆长的真实分布；
 * 这里在**端点**使用该端幅值（与 min/max 元组的逐端 S±R 精确一致），
 * 在**跨内**取两端幅值的较大者作为保守上界，不把线性插值得到的
 * 较小值当成跨内幅值。若日后内核提供逐模内力，应替换为按模态组合的
 * 精确幅值分布。
 */
export function envelopeAmplitudeAt(
  ends: EnvelopeAmplitudeEnds,
  ratio: number,
): SectionForceAmplitude {
  if (ratio <= 0) return ends.i
  if (ratio >= 1) return ends.j
  return {
    N: Math.max(ends.i.N, ends.j.N),
    Mx: Math.max(ends.i.Mx, ends.j.Mx),
    My: Math.max(ends.i.My, ends.j.My),
    Vy: Math.max(ends.i.Vy, ends.j.Vy),
    Vz: Math.max(ends.i.Vz, ends.j.Vz),
    T: Math.max(ends.i.T, ends.j.T),
  }
}

/**
 * 由静力均值 S 与地震幅值 R 生成一个控制角点。
 *
 * 双轴对称/矩形截面的承载力只依赖 `N` 的符号与 `|Mx| / |My| / |V|`：
 *  - `N` 取 `S_N - R_N`（min 角点）或 `S_N + R_N`（max 角点）；
 *  - 弯矩/剪力/扭矩取 `|S| + R`（保留 S 的符号），即该分量最不利的幅值。
 *
 * 这样两个角点覆盖了 `N` 的两个极端，同时每个角点的弯矩都已取包络极大值，
 * 不会漏掉 `N + Mx + My` 的最不利角点组合。非对称/RC 截面的相关符号角点
 * 若需要越出这个包围盒，应在各自插件里显式补充（见 ADR-0076 §1.2）。
 */
export function envelopeCornerStationForces(options: {
  readonly mean: StationForces
  readonly amplitude: SectionForceAmplitude
  readonly branch: 'min' | 'max'
}): StationForces {
  const { mean, amplitude, branch } = options
  const withAmplitude = (value: number, radius: number): number => {
    const magnitude = Math.abs(value) + radius
    return value < 0 ? -magnitude : magnitude
  }
  return {
    station: mean.station,
    ratio: mean.ratio,
    N: branch === 'min' ? mean.N - amplitude.N : mean.N + amplitude.N,
    Mx: withAmplitude(mean.Mx, amplitude.Mx),
    My: withAmplitude(mean.My, amplitude.My),
    Vy: withAmplitude(mean.Vy, amplitude.Vy),
    Vz: withAmplitude(mean.Vz, amplitude.Vz),
    T: withAmplitude(mean.T, amplitude.T),
  }
}

/** 组合下作用在某构件上的分布线荷载（已乘组合系数，N/m，SAP2000 `(u, v, w)` 局部轴）。 */
export interface DistributedLineLoad {
  readonly qu1: number
  readonly qu2: number
  readonly qv1: number
  readonly qv2: number
  readonly qw1: number
  readonly qw2: number
  /** 是否存在显式线荷载（不含自重残余推断）。 */
  readonly explicit: boolean
}

/** 空分布荷载。 */
export function emptyDistributedLoad(): DistributedLineLoad {
  return { qu1: 0, qu2: 0, qv1: 0, qv2: 0, qw1: 0, qw2: 0, explicit: false }
}

/** 组合线荷载求和的结果。 */
export interface CombinationLoadResult {
  readonly load: DistributedLineLoad
  readonly warnings: readonly string[]
  /**
   * 该组合的语义不支持"沿杆长还原线荷载"时的可操作原因。
   *
   * 只有 `linear-add` 能这么做：端力按组合系数线性叠加时，跨间分布荷载也按
   * 同一组系数线性叠加，两者才同属一个平衡状态。`envelope` / `absolute-add`
   * 是**逐分量**对结果取绝对值/包络（且 envelope 在 CaseResult 里只有单支），
   * 不存在与这份端力自洽的单一荷载场。给 `failure` 让设计站显式跳过该组合，
   * 而不是把线荷载也线性累加出一条"看起来闭合"的假曲线。
   */
  readonly failure?: string
}

/**
 * 求某组合作用在某构件上的**局部**分布线荷载。
 *
 * 只接受派生层支持的三种方向：`local-x/y/z` 与 `gravity`（`global-*` 在
 * `bio-struct-model` 派生期就被拒绝，这里再挡一次并给原因）。
 *
 * **只对 `linear-add` 组合求和**：`envelope` / `absolute-add` / `srss` 的
 * 组合语义是逐分量绝对值 / 包络 / 平方和，线荷载若直接线性累加，会与求解器
 * 给出的端力不属于同一个平衡状态。这类组合返回 {@link CombinationLoadResult.failure}，
 * 由设计站显式跳过该组合（不近似、不静默降级）。
 *
 * @param axes 该单元的 `frameAxes`（i→j）；`gravity` 需要它做三维投影。
 */
export function combinationLineLoads(
  document: Pick<ProjectDocumentV8, 'loadCombinations' | 'loadCases' | 'patterns'>,
  memberId: number,
  combinationName: string,
  axes: FrameAxes,
): CombinationLoadResult {
  const warnings: string[] = []
  const combination: DocumentLoadCombination | undefined = document.loadCombinations.find(
    (candidate) => candidate.name === combinationName,
  )
  if (combination === undefined) {
    return {
      load: emptyDistributedLoad(),
      warnings: [`组合 ${JSON.stringify(combinationName)} 不在文档 loadCombinations 里；按无线荷载处理`],
    }
  }
  const kind = combination.kind ?? 'linear-add'
  if (kind !== 'linear-add') {
    const reason =
      kind === 'envelope'
        ? 'envelope 组合在分析结果里按分量取绝对值最大的单支（不是完整 ± 包络），' +
          '端力的每个分量可能来自不同工况，不存在与这份端力自洽的单一跨间线荷载场'
        : kind === 'absolute-add'
          ? 'absolute-add 组合逐分量把各工况结果取绝对值后相加，线荷载按系数直接相加' +
            '不再等于端力所对应的荷载状态'
          : kind === 'srss'
            ? 'srss 组合是 √ΣR² 的频域组合，不能落到静力端力/线荷载上'
            : `组合种类 ${kind} 没有可用的线荷载还原语义`
    return {
      load: emptyDistributedLoad(),
      warnings,
      failure:
        `组合 ${JSON.stringify(combinationName)} 的种类是 ${kind}：${reason}。` +
        '钢结构设计站要沿杆长按平衡方程积分内力，不能把非线性的组合结果当线性组合' +
        '直接累加线荷载。请改用 linear-add 组合，或对每个分项组合分别设计。',
    }
  }
  let qu1 = 0
  let qu2 = 0
  let qv1 = 0
  let qv2 = 0
  let qw1 = 0
  let qw2 = 0
  let explicit = false
  for (const [caseName, combinationFactor] of Object.entries(combination.factors)) {
    if (!Number.isFinite(combinationFactor)) {
      warnings.push(`组合 ${combinationName} 的工况 ${caseName} 系数不是有限数，已跳过`)
      continue
    }
    const loadCase = document.loadCases.find((candidate) => candidate.name === caseName)
    if (loadCase === undefined) {
      warnings.push(`组合 ${combinationName} 引用的工况 ${caseName} 不在文档里，已跳过`)
      continue
    }
    const references = loadCase.loads ?? []
    for (const reference of references) {
      const pattern = document.patterns.find((candidate) => candidate.name === reference.pattern)
      if (pattern === undefined) {
        warnings.push(`工况 ${caseName} 引用的荷载样式 ${JSON.stringify(reference.pattern)} 不在文档里，已跳过`)
        continue
      }
      const referenceFactor = reference.factor ?? 1
      for (const load of pattern.loads) {
        if (load.kind !== 'line' || load.member !== memberId) continue
        const scale = combinationFactor * referenceFactor
        const contribution = lineLoadComponents(load, axes, scale, warnings, caseName)
        if (contribution === undefined) continue
        qu1 += contribution.qu1
        qu2 += contribution.qu2
        qv1 += contribution.qv1
        qv2 += contribution.qv2
        qw1 += contribution.qw1
        qw2 += contribution.qw2
        explicit = true
      }
    }
  }
  return { load: { qu1, qu2, qv1, qv2, qw1, qw2, explicit }, warnings }
}

function lineLoadComponents(
  load: LineLoad,
  axes: FrameAxes,
  scale: number,
  warnings: string[],
  caseName: string,
): DistributedLineLoad | undefined {
  const q1 = load.q
  const q2 = load.q2 ?? load.q
  if (!Number.isFinite(q1) || !Number.isFinite(q2)) {
    warnings.push(`工况 ${caseName} 构件 ${load.member} 的线荷载集度不是有限数，已跳过`)
    return undefined
  }
  const s1 = q1 * scale
  const s2 = q2 * scale
  if (!Number.isFinite(s1) || !Number.isFinite(s2)) {
    warnings.push(`工况 ${caseName} 构件 ${load.member} 的线荷载乘系数后溢出，已跳过`)
    return undefined
  }
  const zero = (): DistributedLineLoad => ({
    qu1: 0,
    qu2: 0,
    qv1: 0,
    qv2: 0,
    qw1: 0,
    qw2: 0,
    explicit: true,
  })
  switch (load.direction) {
    case 'local-u': {
      const result = zero()
      return { ...result, qu1: s1, qu2: s2 }
    }
    case 'local-v': {
      const result = zero()
      return { ...result, qv1: s1, qv2: s2 }
    }
    case 'local-w': {
      const result = zero()
      return { ...result, qw1: s1, qw2: s2 }
    }
    case 'gravity': {
      // 力向量 = q·(0,0,−1)，投影到单元局部轴（与派生层同式）。
      const dot = (axis: readonly [number, number, number]): number => -axis[2]
      const result = zero()
      return {
        ...result,
        qu1: s1 * dot(axes.u),
        qu2: s2 * dot(axes.u),
        qv1: s1 * dot(axes.v),
        qv2: s2 * dot(axes.v),
        qw1: s1 * dot(axes.w),
        qw2: s2 * dot(axes.w),
      }
    }
    default:
      warnings.push(
        `工况 ${caseName} 构件 ${load.member} 的线荷载方向 ${JSON.stringify(load.direction)} ` +
          '不是首版支持的 local-u/v/w 或 gravity（global-* 在派生层也不支持），已跳过该条',
      )
      return undefined
  }
}

/** 采样失败：可操作原因。 */
export interface SamplingFailure {
  readonly ok: false
  readonly reason: string
}

/** 采样成功。 */
export interface SamplingSuccess {
  readonly ok: true
  readonly stations: readonly StationForces[]
  readonly inferredLoad: DistributedLineLoad
  /** 跨间是否有任何横向分布荷载（用于 βmx 的 8.2.1-7 分支）。 */
  readonly hasSpanLoad: boolean
  readonly warnings: readonly string[]
}

export type SamplingOutcome = SamplingSuccess | SamplingFailure

/** 采样选项。 */
export interface SampleOptions {
  readonly length: number;
  readonly endForces: { readonly i: SectionEndForces; readonly j: SectionEndForces }
  /** 组合线荷载（显式部分；自重残余由端力差推断）。 */
  readonly load: DistributedLineLoad
  /** 端部 + 5 个内点 = 7 站。 */
  readonly interiorStations?: number
  readonly warnings?: readonly string[]
}

/**
 * 沿杆长采样 7 站（端部 + 5 内点）。
 *
 * @throws 不抛异常；失败以 `{ok:false, reason}` 返回（设计站对畸形结果要报原因）。
 */
export function sampleStationForces(options: SampleOptions): SamplingOutcome {
  const { length, endForces, load } = options
  if (!Number.isFinite(length) || length <= 0) {
    return { ok: false, reason: `构件长度必须是正的有限数，实际 ${String(length)}` }
  }
  const interior = options.interiorStations ?? 5
  if (!Number.isInteger(interior) || interior < 0 || interior > 20) {
    return { ok: false, reason: `内点站数必须是 0–20 的整数，实际 ${String(interior)}` }
  }
  const stations = interior + 2
  const { i, j } = endForces
  for (const [label, value] of [
    ['i 端 N', i.N],
    ['i 端 Vv', i.Vv],
    ['i 端 Vw', i.Vw],
    ['i 端 Mv', i.Mv],
    ['i 端 Mw', i.Mw],
    ['j 端 N', j.N],
    ['j 端 Vv', j.Vv],
    ['j 端 Vw', j.Vw],
    ['j 端 Mv', j.Mv],
    ['j 端 Mw', j.Mw],
  ] as const) {
    if (!Number.isFinite(value)) {
      return { ok: false, reason: `${label} 不是有限数（${String(value)}）` }
    }
  }
  const warnings = [...(options.warnings ?? [])]
  // 显式线荷载已由组合系数缩放；自重/未知均布部分用端力差反推。
  const explicitQv = ((load.qv1 + load.qv2) / 2) * length
  const explicitQw = ((load.qw1 + load.qw2) / 2) * length
  const residualQv = j.Vv - i.Vv - explicitQv
  const residualQw = j.Vw - i.Vw - explicitQw
  const qvSelf = residualQv / length
  const qwSelf = residualQw / length
  if (!Number.isFinite(qvSelf) || !Number.isFinite(qwSelf)) {
    return { ok: false, reason: '自重残余推断得到非有限集度，端力数据不可信' }
  }
  const inferredLoad: DistributedLineLoad = {
    qu1: load.qu1,
    qu2: load.qu2,
    qv1: load.qv1 + qvSelf,
    qv2: load.qv2 + qvSelf,
    qw1: load.qw1 + qwSelf,
    qw2: load.qw2 + qwSelf,
    explicit: load.explicit || Math.abs(qvSelf) > 1e-12 || Math.abs(qwSelf) > 1e-12,
  }
  const qv1 = inferredLoad.qv1
  const qv2 = inferredLoad.qv2
  const qw1 = inferredLoad.qw1
  const qw2 = inferredLoad.qw2
  const hasSpanLoad =
    Math.abs(qv1) > 1e-9 ||
    Math.abs(qv2) > 1e-9 ||
    Math.abs(qw1) > 1e-9 ||
    Math.abs(qw2) > 1e-9
  const values: StationForces[] = []
  for (let index = 0; index < stations; index++) {
    const ratio = index / (stations - 1)
    const x = ratio * length
    const qvIntegral = qv1 * x + ((qv2 - qv1) * x * x) / (2 * length)
    const qwIntegral = qw1 * x + ((qw2 - qw1) * x * x) / (2 * length)
    const N = i.N + (j.N - i.N) * ratio
    const Vv = i.Vv + qvIntegral
    const Vw = i.Vw + qwIntegral
    const Mw = i.Mw + i.Vv * x + (qv1 * x * x) / 2 + ((qv2 - qv1) * x ** 3) / (6 * length)
    const Mv = i.Mv - (i.Vw * x + (qw1 * x * x) / 2 + ((qw2 - qw1) * x ** 3) / (6 * length))
    // 首版没有分布扭矩输入；两端扭矩应相等，按线性插值只为对账闭合。
    const T = i.T + (j.T - i.T) * ratio
    values.push({
      station: x,
      ratio,
      N,
      // 设计 Mx（强轴）取截面 Mw；My（弱轴）取截面 Mv。默认 beta=0。
      Mx: Mw,
      My: Mv,
      Vy: Vw,
      Vz: Vv,
      T,
    })
  }
  // 闭包：x=L 的六个分量必须回到 j 端；不闭合就显式失败。
  const last = values[values.length - 1]
  if (last === undefined) {
    return { ok: false, reason: '采样点为空（内部错误）' }
  }
  const tolerance = (a: number, b: number): number => Math.max(1e-6, 1e-6 * Math.max(Math.abs(a), Math.abs(b)))
  const closure: readonly (readonly [string, number, number])[] = [
    ['N', last.N, j.N],
    ['Vv', last.Vz, j.Vv],
    ['Vw', last.Vy, j.Vw],
    ['Mw', last.Mx, j.Mw],
    ['Mv', last.My, j.Mv],
  ]
  for (const [label, analytic, end] of closure) {
    if (Math.abs(analytic - end) > tolerance(analytic, end)) {
      return {
        ok: false,
        reason:
          `端力与分布荷载不自洽（可能是非均布/未知跨间荷载）：${label} 在 x=L 处 ` +
          `解析值 ${analytic.toExponential(6)} ≠ j 端 ${end.toExponential(6)}。` +
          '不画/不验算这条曲线，避免漏掉跨中极值。',
      }
    }
  }
  return { ok: true, stations: values, inferredLoad, hasSpanLoad, warnings }
}
