/**
 * **P2 删除**：v4 文档 → v3 派生/求解视图的临时投影（ADR-0024 实施分期的 P1 桥）。
 *
 * 为什么需要它：ADR-0024 的 P1 只做 schema / 校验 / 依赖图 / 夹具，**不重写求解器
 * 适配层与派生分派**（那是 P2）。但 P1 之后所有夹具与示例都已经是 v4 文档，
 * 而派生层（`derive.ts`，7000 行）与求解器仍按 v3 的 IR 形状工作：
 *
 *  - 工况按 `id` + `patterns[{patternId}]` 引用样式；
 *  - 组合是 `factors[{caseId, factor}]`；
 *  - 分析类型是**模型级**的 `analysisConfig.type`。
 *
 * 本模块在派生入口把 v4 文档**投影**回这一个形状，让 P1 的夹具能继续跑通既有
 * 链路（"单一 `linear-static` 时等价"）；多种分析类型共存、续算链、施工阶段的
 * v4 语义要等 P2 才能真正表达——投影在这些地方**显式失败**，不猜、不近似。
 *
 * 全文件的生命周期：**P2 删除**。P2 把 `derive.ts` 改成按工况分派之后，
 * 这里连同 `deriveAnalysisModel` 的入口投影一起删掉。
 *
 * 投影的原则（与 ADR 一致）：
 *
 *  1. **不静默丢数据**：表达不了的东西（FNA 续算、谱函数引用、阶段拆除）
 *     显式抛 `case-projection-not-implemented`，而不是丢掉后算出一个
 *     "看起来正常"的结果；
 *  2. **分析类型单一化**：v4 允许一个模型里多种工况类型，v3 的 IR 只有
 *     `analysisType` 一个字段。取"分析主体"（施工阶段 / 时程 / 反应谱 / 屈曲 /
 *     模态 / 非线性）唯一存在的那一种；其余工况只能是它的**依赖**（反应谱的
 *     模态工况、屈曲的参考工况）或普通线性工况。出现两个互不相干的分析主体
 *     → 显式 NOT_IMPLEMENTED；
 *  3. **名字换 id**：v4 按名字引用，v3 按 id。投影按数组顺序发 1..n 的合成 id，
 *     只为让旧链路跑起来；这些 id **不会**写回文档、不参与结果绑定。
 */

import type {
  AnalysisType,
  CaseType,
  DocumentLoadCase,
  DocumentLoadCombination,
  DocumentTimeSeriesLoad,
  LoadPattern,
  LoadPatternRef,
  ResponseSpectrumSpec,
  SpectrumCombineOptions,
} from './document.ts'

/* ─────────────────────── v3 形状（仅本投影使用） ─────────────────────── */

/** v3 的工况：`id` + 样式 id 引用。 */
export interface LegacyLoadCase {
  readonly id: number
  readonly name: string
  readonly patterns: readonly LoadPatternRef[]
  readonly timeSeries?: readonly DocumentTimeSeriesLoad[]
}

/** v3 的组合分项。 */
export interface LegacyLoadFactor {
  readonly caseId: number
  readonly factor: number
}

/** v3 的组合（`kind` 是**规范**分类，与 v4 的数学种类不是一回事）。 */
export interface LegacyLoadCombination {
  readonly id: number
  readonly name: string
  readonly kind: 'fundamental' | 'characteristic' | 'quasi-permanent' | 'accidental'
  readonly factors: readonly LegacyLoadFactor[]
}

/** v3 的施工阶段（`documentStages`）。 */
export interface LegacyDocumentStage {
  readonly id: number
  readonly name: string
  readonly activates: readonly number[]
  readonly loads: readonly LoadPatternRef[]
}

/**
 * v3 的分析设置——**只在本投影里存在**。
 *
 * 与 v4 的 `AnalysisConfig`（只剩离散化 / 假设）不是同一回事：这里带着 v3 遗留在
 * 模型级的分析参数，供派生层读取。
 */
export interface LegacyAnalysisConfig {
  readonly type: AnalysisType
  readonly discretization: { readonly segmentsPerMember: number; readonly shellTargetSize?: number }
  readonly assumptions: {
    readonly rigidDiaphragm: boolean
    readonly planeSection: boolean
    readonly slabInplaneStiffness: boolean
  }
  readonly massSource?: 'dead' | 'dead+live'
  readonly damping?: { readonly ratio: number; readonly rayleigh?: readonly [number, number] }
  readonly convergence?: { readonly maxIterations: number; readonly tolerance: number }
  readonly timeHistory?: {
    readonly dt: number
    readonly steps: number
    readonly rayleighMass?: number
    readonly rayleighStiffness?: number
  }
  readonly pDelta?: { readonly maxIter?: number; readonly tolerance?: number }
  readonly arcLength?: {
    readonly maxSteps?: number
    readonly maxIter?: number
    readonly tolerance?: number
    readonly psi?: number
  }
  readonly responseSpectrum?: SpectrumCombineOptions
  readonly modal?: { readonly numModes: number }
  readonly buckling?: { readonly numModes: number; readonly referenceCase?: string }
}

/** 投影结果：覆盖文档里 v4 的工况 / 组合 / 分析设置三个字段。 */
export interface LegacyProjection {
  readonly loadCases: readonly LegacyLoadCase[]
  readonly loadCombinations: readonly LegacyLoadCombination[]
  readonly analysisConfig: LegacyAnalysisConfig
  /** 只有文档里有 `staged-construction` 工况时才出现。 */
  readonly documentStages?: readonly LegacyDocumentStage[]
}

/**
 * 投影输入：结构上满足即可，不需要完整 `ProjectDocument`（派生入口是部分模型）。
 *
 * 除四个 v4 字段外，这里列出"发合成阶段 id 时需要看的 id 空间"：
 * 投影不改变它们，只读 `id` 找高水位。
 */
export interface LegacyProjectionInput {
  readonly patterns?: readonly LoadPattern[]
  readonly loadCases?: readonly DocumentLoadCase[]
  readonly loadCombinations?: readonly DocumentLoadCombination[]
  /** v4 的分析设置（只剩离散化 / 假设）；最小模型可省略，按缺省投影。 */
  readonly analysisConfig?: {
    readonly discretization: unknown
    readonly assumptions: unknown
  }
  readonly members?: readonly { readonly id: number }[]
  readonly sections?: readonly { readonly id: number }[]
  readonly materials?: readonly { readonly id: number }[]
  readonly supports?: readonly { readonly id: number }[]
  readonly groups?: readonly { readonly id: number }[]
  readonly links?: readonly { readonly id: number }[]
}

/** 投影无法表达 v4 语义时抛的错误（错误码前缀固定，便于调用方断言）。 */
export function projectionNotImplemented(message: string): Error {
  return new Error(`case-projection-not-implemented: ${message}`)
}

/** 只作为**分析参数**存在、没有可施加荷载的工况类型（不进 v3 的荷载工况表）。 */
const ANALYSIS_ONLY_TYPES: ReadonlySet<CaseType> = new Set<CaseType>([
  'modal',
  'response-spectrum',
  'buckling',
  'staged-construction',
])

const NOT_IMPLEMENTED: ReadonlySet<CaseType> = new Set<CaseType>([
  'moving-load',
  'steady-state',
  'psd',
  'hyperstatic',
])

/** v4 工况类型 → v3 的 `analysisType`（分析主体）。 */
const ANALYSIS_TYPE_OF: Readonly<Record<CaseType, AnalysisType>> = {
  'linear-static': 'linear',
  'nonlinear-static': 'nonlinear-static',
  'staged-construction': 'linear',
  modal: 'modal',
  'response-spectrum': 'response-spectrum',
  buckling: 'buckling',
  'time-history': 'time-history',
  // 未实现的类型在投影里会被 NOT_IMPLEMENTED 拦下；这里给一个值只为类型完整。
  'moving-load': 'linear',
  'steady-state': 'linear',
  psd: 'linear',
  hyperstatic: 'linear',
}

const LEGACY_COMBINATION_KIND: Readonly<
  Record<DocumentLoadCombination['kind'], LegacyLoadCombination['kind']>
> = {
  // v3 的 `kind` 是**规范**分类（基本 / 标准 / 准永久 / 偶然），v4 是**数学**种类；
  // 派生与求解都不读这个字段（IR 的 `LoadCombination` 只有 name + factors），
  // 所以这里只给一个合法值让旧校验器放行。**P2 删除**。
  'linear-add': 'fundamental',
  'absolute-add': 'characteristic',
  envelope: 'accidental',
  srss: 'quasi-permanent',
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function describe(value: unknown): string {
  if (value === undefined) return 'undefined'
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用：退回类型名。
  }
  return `<${typeof value}>`
}

/**
 * 把 v4 文档的工况 / 组合 / 分析设置投影成 v3 形状。
 *
 * @throws 投影无法表达 v4 语义时抛 `case-projection-not-implemented:` 开头的错误。
 */
export function projectDocumentToLegacy(input: LegacyProjectionInput): LegacyProjection {
  const patterns = input.patterns ?? []
  const loadCases = input.loadCases ?? []
  const loadCombinations = input.loadCombinations ?? []

  // ── 1. 样式名 → id（v4 按名引用，v3 按 id） ─────────────────────
  const patternIdByName = new Map<string, number>()
  for (const [index, pattern] of patterns.entries()) {
    if (!isRecord(pattern)) {
      throw projectionNotImplemented(`patterns[${index}] 不是对象（实际 ${describe(pattern)}）。`)
    }
    const name: unknown = pattern['name']
    const id: unknown = pattern['id']
    if (typeof name !== 'string' || name.length === 0) {
      throw projectionNotImplemented(`patterns[${index}].name 必须是非空字符串。`)
    }
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
      throw projectionNotImplemented(`patterns[${index}].id 必须是正整数。`)
    }
    if (patternIdByName.has(name)) {
      throw projectionNotImplemented(
        `荷载样式名 ${JSON.stringify(name)} 重复；v4 按名字引用样式，重名让引用无法解析。` +
          '请先改成唯一的样式名。',
      )
    }
    patternIdByName.set(name, id)
  }

  const resolveRefs = (
    refs: readonly { readonly pattern: string; readonly factor?: number }[] | undefined,
    label: string,
  ): readonly LoadPatternRef[] => {
    if (refs === undefined) return []
    const resolved: LoadPatternRef[] = []
    for (const [index, ref] of refs.entries()) {
      const patternId = patternIdByName.get(ref.pattern)
      if (patternId === undefined) {
        throw projectionNotImplemented(
          `${label}[${index}] 引用了不存在的荷载样式 ${JSON.stringify(ref.pattern)}；` +
            `现有样式：${
              [...patternIdByName.keys()].map((name) => JSON.stringify(name)).join('、') || '（空）'
            }。`,
        )
      }
      resolved.push(
        ref.factor === undefined ? { patternId } : { patternId, factor: ref.factor },
      )
    }
    return resolved
  }

  // ── 2. 先读依赖，再分拣分析主体 ─────────────────────────────────
  /** 被反应谱 / 模态时程当作 `modalCase` 引用的模态工况：只做依赖，不算主体。 */
  const referencedModalCases = new Set<string>()
  for (const loadCase of loadCases) {
    if (!isRecord(loadCase)) {
      throw projectionNotImplemented(`loadCases 里出现非对象条目（实际 ${describe(loadCase)}）。`)
    }
    if (loadCase.type !== 'response-spectrum' && loadCase.type !== 'time-history') continue
    const modalCase = loadCase.spec.modalCase
    if (typeof modalCase === 'string' && modalCase.length > 0) referencedModalCases.add(modalCase)
  }

  const subjects: DocumentLoadCase[] = []
  for (const loadCase of loadCases) {
    if (!isRecord(loadCase)) {
      throw projectionNotImplemented(`loadCases 里出现非对象条目（实际 ${describe(loadCase)}）。`)
    }
    const type = loadCase.type
    if (NOT_IMPLEMENTED.has(type)) {
      throw projectionNotImplemented(
        `荷载工况 ${JSON.stringify(loadCase.name)} 的类型 ${JSON.stringify(type)} 尚未实现` +
          '（NOT_IMPLEMENTED）；请删掉该工况，或等对应求解能力落地。',
      )
    }
    if (!(type in ANALYSIS_TYPE_OF)) {
      throw projectionNotImplemented(
        `荷载工况 ${JSON.stringify(loadCase.name)} 的类型 ${describe(type)} 不被本程序识别。`,
      )
    }
    if (loadCase.name.length === 0) {
      throw projectionNotImplemented('荷载工况的 name 必须是非空字符串。')
    }
    if (referencedModalCases.has(loadCase.name)) {
      // 只被当作振型来源的模态工况：是依赖，不是第二个分析主体。
      continue
    }
    // 线性静力是 v3 的**基线**：它可以和任意一种分析主体共存（老夹具就是
    // "modal 分析 + 两条线性荷载工况"），不算"第二种分析"。真正的冲突是
    // 两个互不相干的主体（例如 modal + nonlinear-static）。
    if (type !== 'linear-static') subjects.push(loadCase)
  }

  const distinctSubjects = new Set(subjects.map((loadCase) => loadCase.type))
  if (distinctSubjects.size > 1) {
    const listed = [...distinctSubjects].map((type) => JSON.stringify(type)).join('、')
    throw projectionNotImplemented(
      `文档里有多种分析主体（${listed}）；v4 允许一个模型共存多种工况类型，` +
        '但本期派生层（P2 之前）只能投影成**单一**分析类型。' +
        '请分开文档计算，或等 P2 的按工况分派落地（ADR-0024 §实施分期）。',
    )
  }

  const primaryType: CaseType = [...distinctSubjects][0] ?? 'linear-static'
  const primaryCase = subjects.find((loadCase) => loadCase.type === primaryType)
  /**
   * v3 的 `analysisType`。非线性静力的**求解策略**要映射回 v3 的独立分析类型
   * （p-delta / arc-length / pushover），因为 P2 之前的派生与求解器按它分派。
   * 映射：
   *  - standard → nonlinear-static
   *  - p-delta → p-delta
   *  - arc-length → arc-length
   *  - displacement-control → pushover
   */
  let analysisType = ANALYSIS_TYPE_OF[primaryType]
  if (primaryType === 'nonlinear-static' && primaryCase !== undefined && primaryCase.type === 'nonlinear-static') {
    const solution = primaryCase.spec.solution ?? 'standard'
    analysisType =
      solution === 'p-delta'
        ? 'p-delta'
        : solution === 'arc-length'
          ? 'arc-length'
          : solution === 'displacement-control'
            ? 'pushover'
            : solution === 'standard'
              ? 'nonlinear-static'
              : (() => {
                  throw projectionNotImplemented(
                    `非线性静力工况 ${JSON.stringify(primaryCase.name)} 的 spec.solution=` +
                      `${describe(solution)} 不被本程序识别。`,
                  )
                })()
  }

  // ── 3. 分析设置（模型级只剩离散化 / 假设） ──────────────────────
  // 最小模型可以没有 analysisConfig（派生入口一直容忍它）：缺省 = 每构件 1 段、
  // 不做任何特殊假定，与 v3 的 `deriveAnalysisModel` 缺省口径一致。
  const rawConfig = input.analysisConfig
  const discretization =
    isRecord(rawConfig) && isRecord(rawConfig['discretization']) ? rawConfig['discretization'] : {}
  const assumptions =
    isRecord(rawConfig) && isRecord(rawConfig['assumptions']) ? rawConfig['assumptions'] : {}
  const segmentsPerMember = discretization['segmentsPerMember']
  const shellTargetSize = discretization['shellTargetSize']

  const baseConfig = {
    type: analysisType,
    discretization: {
      segmentsPerMember: typeof segmentsPerMember === 'number' ? segmentsPerMember : 1,
      ...(typeof shellTargetSize === 'number' ? { shellTargetSize } : {}),
    },
    assumptions: {
      rigidDiaphragm: assumptions['rigidDiaphragm'] === true,
      planeSection: assumptions['planeSection'] !== false,
      slabInplaneStiffness: assumptions['slabInplaneStiffness'] === true,
    },
  } as const
  /** 从分析主体工况读出来的 v3 分析参数（按类型最多填一组）。 */
  const analysisParams: {
    modal?: LegacyAnalysisConfig['modal']
    massSource?: LegacyAnalysisConfig['massSource']
    buckling?: LegacyAnalysisConfig['buckling']
    convergence?: LegacyAnalysisConfig['convergence']
    timeHistory?: LegacyAnalysisConfig['timeHistory']
    responseSpectrum?: LegacyAnalysisConfig['responseSpectrum']
    pDelta?: LegacyAnalysisConfig['pDelta']
    arcLength?: LegacyAnalysisConfig['arcLength']
  } = {}

  if (primaryCase !== undefined) {
    // 用 `primaryCase.type` 收窄（而不是从 `Record` 里按字符串读）：
    // 判别联合在这里保证 spec 的字段真的存在，不需要 `as` 断言。
    const narrowed: DocumentLoadCase = primaryCase
    switch (narrowed.type) {
      case 'modal': {
        analysisParams.modal = { numModes: narrowed.spec.numModes }
        analysisParams.massSource = narrowed.spec.massSource
        // `method: 'eigen' | 'ritz'` 在 v3 的 IR 里没有对应字段（P2 才写
        // `analysisOptions`），不透传：透传会造出一个旧链路不认识的字段。
        break
      }
      case 'buckling': {
        analysisParams.buckling = {
          numModes: narrowed.spec.numModes,
          referenceCase: narrowed.spec.referenceCase,
        }
        break
      }
      case 'nonlinear-static': {
        analysisParams.convergence = {
          maxIterations: narrowed.spec.maxIterations,
          tolerance: narrowed.spec.tolerance,
        }
        // 策略参数：v3 的字段名与 v4 不同，逐个映射（P2 删除）。
        if (narrowed.spec.pDelta !== undefined) {
          analysisParams.pDelta = {
            maxIter: narrowed.spec.pDelta.maxIterations,
            tolerance: narrowed.spec.pDelta.tolerance,
          }
        }
        if (narrowed.spec.arcLength !== undefined) {
          analysisParams.arcLength = {
            maxSteps: narrowed.spec.arcLength.steps,
            maxIter: narrowed.spec.arcLength.maxIterations,
            tolerance: narrowed.spec.arcLength.tolerance,
            psi: narrowed.spec.arcLength.firstLambda,
          }
        }
        // `displacement-control`（pushover）在 v3 的 AnalysisConfig 里没有参数块：
        // 旧夹具只声明 analysisType='pushover'，目标位移由编排层给定。
        break
      }
      case 'time-history': {
        const [rayleighMass, rayleighStiffness] = narrowed.spec.rayleigh ?? []
        analysisParams.timeHistory = {
          dt: narrowed.spec.dt,
          steps: narrowed.spec.steps,
          ...(rayleighMass === undefined ? {} : { rayleighMass }),
          ...(rayleighStiffness === undefined ? {} : { rayleighStiffness }),
        }
        break
      }
      case 'response-spectrum': {
        const modalDefinition = loadCases.find(
          (loadCase) => loadCase.name === narrowed.spec.modalCase,
        )
        if (modalDefinition === undefined || modalDefinition.type !== 'modal') {
          throw projectionNotImplemented(
            `反应谱工况 ${JSON.stringify(narrowed.name)} 引用的模态工况 ` +
              `${JSON.stringify(narrowed.spec.modalCase)} 不存在或不是 modal 类型。`,
          )
        }
        const spectrum = narrowed.spec.spectrum
        if (spectrum.kind === 'reference') {
          throw projectionNotImplemented(
            `反应谱引用了具名谱函数 ${JSON.stringify(spectrum.name)}；谱函数注册表属于 P2，` +
              '本期派生层拿不到它。请先内联谱点列（spectrum.kind = "inline"）。',
          )
        }
        const inline: ResponseSpectrumSpec = {
          points: spectrum.points,
          kind: spectrum.valueKind,
          ...(spectrum.interpolation === undefined
            ? {}
            : { interpolation: spectrum.interpolation }),
        }
        const combination =
          narrowed.spec.combination === 'cqc'
            ? 'CQC'
            : narrowed.spec.combination === 'abs'
              ? 'ABS'
              : 'SRSS'
        analysisParams.responseSpectrum = {
          method: combination,
          dampingRatio: narrowed.spec.damping,
          directions:
            narrowed.spec.directions === undefined
              ? [{ dir: 0, spectrum: inline }]
              : narrowed.spec.directions,
        }
        break
      }
      case 'staged-construction':
      case 'linear-static':
      case 'moving-load':
      case 'steady-state':
      case 'psd':
      case 'hyperstatic':
        // 未实现类型已在上面拦下；这里只剩"投影不需要额外参数"的两类。
        break
    }
  }

  const legacyConfig: LegacyAnalysisConfig = {
    ...baseConfig,
    ...(analysisParams.modal === undefined ? {} : { modal: analysisParams.modal }),
    ...(analysisParams.massSource === undefined ? {} : { massSource: analysisParams.massSource }),
    ...(analysisParams.buckling === undefined ? {} : { buckling: analysisParams.buckling }),
    ...(analysisParams.convergence === undefined
      ? {}
      : { convergence: analysisParams.convergence }),
    ...(analysisParams.timeHistory === undefined
      ? {}
      : { timeHistory: analysisParams.timeHistory }),
    ...(analysisParams.responseSpectrum === undefined
      ? {}
      : { responseSpectrum: analysisParams.responseSpectrum }),
    ...(analysisParams.pDelta === undefined ? {} : { pDelta: analysisParams.pDelta }),
    ...(analysisParams.arcLength === undefined ? {} : { arcLength: analysisParams.arcLength }),
  }

  // ── 4. 荷载工况（v3 形状）：分析参数类工况不进 IR 的荷载工况表 ───
  const legacyCases: LegacyLoadCase[] = []
  const legacyIdByName = new Map<string, number>()
  for (const loadCase of loadCases) {
    if (ANALYSIS_ONLY_TYPES.has(loadCase.type)) continue
    const id = legacyCases.length + 1
    legacyIdByName.set(loadCase.name, id)
    const timeSeries =
      loadCase.type === 'time-history' ? loadCase.spec.loads : undefined
    legacyCases.push({
      id,
      name: loadCase.name,
      patterns: resolveRefs(loadCase.loads, `荷载工况 ${JSON.stringify(loadCase.name)} 的 loads`),
      ...(timeSeries === undefined ? {} : { timeSeries }),
    })
  }

  // ── 5. 组合 ────────────────────────────────────────────────────
  const legacyCombinations: LegacyLoadCombination[] = []
  for (const [index, combination] of loadCombinations.entries()) {
    const pairs: LegacyLoadFactor[] = []
    for (const [caseName, factor] of Object.entries(combination.factors)) {
      const caseId = legacyIdByName.get(caseName)
      if (caseId === undefined) {
        throw projectionNotImplemented(
          `荷载组合 ${JSON.stringify(combination.name)} 引用了不存在的荷载工况 ` +
            `${JSON.stringify(caseName)}（或该工况只是分析参数、不参与组合）。`,
        )
      }
      pairs.push({ caseId, factor })
    }
    legacyCombinations.push({
      id: index + 1,
      name: combination.name,
      kind: LEGACY_COMBINATION_KIND[combination.kind] ?? 'fundamental',
      factors: pairs,
    })
  }

  // ── 6. 施工阶段：v4 的 `staged-construction` 工况 → v3 的 documentStages ──
  const stagedCase = loadCases.find((loadCase) => loadCase.type === 'staged-construction')
  let documentStages: readonly LegacyDocumentStage[] | undefined
  if (stagedCase !== undefined && stagedCase.type === 'staged-construction') {
    if (stagedCase.spec.stages.length === 0) {
      throw projectionNotImplemented(
        `施工阶段工况 ${JSON.stringify(stagedCase.name)} 的 spec.stages 必须是非空数组。`,
      )
    }
    // 阶段 id 与其它实体共用 nextId 空间（v3 的校验口径）；投影按"现有最大 id + 1"
    // 起算，避免与既有实体撞号——这些 id 只活在这一份投影里，不写回文档。
    let nextStageId = maxEntityIdOf(input) + 1
    documentStages = stagedCase.spec.stages.map((stage) => {
      if (stage.deactivates !== undefined && stage.deactivates.length > 0) {
        throw projectionNotImplemented(
          `施工阶段 ${JSON.stringify(stage.name)} 声明了 deactivates；` +
            'v3 的阶段没有"拆除/钝化"语义，内核也还没有单元移除的状态传递。' +
            '这是 v4 新增能力，等 P2/P4 落地后再投影。',
        )
      }
      const id = nextStageId
      nextStageId += 1
      return {
        id,
        name: stage.name,
        activates: stage.activates ?? [],
        loads: resolveRefs(stage.loads, `施工阶段 ${JSON.stringify(stage.name)} 的 loads`),
      }
    })
  }

  return {
    loadCases: legacyCases,
    loadCombinations: legacyCombinations,
    analysisConfig: legacyConfig,
    ...(documentStages === undefined ? {} : { documentStages }),
  }
}

/** 文档里现有实体的最大 id（只用于给投影出来的阶段发不撞号的合成 id）。 */
function maxEntityIdOf(input: LegacyProjectionInput): number {
  let max = 0
  const collections: readonly (readonly { readonly id: number }[] | undefined)[] = [
    input.patterns,
    input.members,
    input.sections,
    input.materials,
    input.supports,
    input.groups,
    input.links,
  ]
  for (const collection of collections) {
    for (const entity of collection ?? []) {
      const id: unknown = entity.id
      if (typeof id === 'number' && Number.isInteger(id) && id > max) max = id
    }
  }
  return max
}
