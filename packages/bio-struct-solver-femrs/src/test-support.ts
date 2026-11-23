/**
 * **测试专用**：把旧式（模型级分析类型 + `loadCases`）IR 适配成 v4 的
 * "每工况自带类型 / 参数" IR，并把新的判别联合结果读成旧的单分析视图。
 *
 * ## 为什么需要它
 *
 * `bio-struct-solver-femrs` 的数值回归测试（solver.test / femrs.integration …）
 * 是用**手写 IR**钉住内核数值的：端力 12 元组、组合叠加、模态频率、积分步长……
 * 这些断言与被测数值一一对应，重写它们会同时改变"钉住什么"。
 *
 * ADR-0024 P2 改变的是**IR 形状**（分析类型从模型级移到每工况），不改变数值。
 * 所以这里做一层**显式的、仅在测试里使用的**投影：
 *  - {@link toAnalysisModel}：`loadCases` + `analysisType/analysisOptions`
 *    → `cases: AnalysisCase[]`（每条工况带上对应的 `type` / `spec`）；
 *  - {@link toLegacyResult}：`SolveResult`（按 kind 判别）→ 旧的
 *    `cases: Record<string, CaseResult>` + 顶层 `modal/buckling/…`。
 *
 * ⚠️ **它不是生产代码**：
 *  - 不进 `dist`（`tsconfig.json` 显式 exclude 它）；
 *  - 不放宽任何数值断言，也不替代新形状的测试（编排 / 分派 / 对拍另有用例）；
 *  - 生产入口（`solve` / `solveCase` / 编排层）**不读取**任何旧字段。
 */
import type {
  AnalysisCase,
  AnalysisModel,
  AnalysisOptions,
  AnalysisType,
  CaseOutcome,
  CaseResult,
  DocumentLoadCombination,
  LoadCase,
  ModalOutcome,
  BucklingOutcome,
  NonlinearOutcome,
  PDeltaOutcome,
  ArcLengthOutcome,
  SolveOptions,
  SolveResult,
  SpectrumOutcome,
  StagedSolveInput,
  StagedSolveResult,
  StructSolverService,
  TimeHistoryOutcome,
} from '@zhuoju36/bio-struct-analysis'
import { combineCaseResults, firstOutcomeOfKind, hashAnalysisModel, staticResultOf } from '@zhuoju36/bio-struct-analysis'

/** 旧式手写 IR（测试夹具）。 */
export interface LegacyAnalysisModel extends Omit<AnalysisModel, 'cases' | 'combinations'> {
  readonly loadCases?: readonly LoadCase[]
  readonly analysisType?: AnalysisType
  readonly analysisOptions?: AnalysisOptions
  readonly combinations?: readonly { readonly name: string; readonly factors: Readonly<Record<string, number>> }[]
}

/** 旧式结果视图（测试断言按它读）。 */
export interface LegacySolveResult {
  readonly cases: Readonly<Record<string, CaseResult>>
  readonly modal?: ModalOutcome
  readonly buckling?: BucklingOutcome
  readonly timeHistory?: TimeHistoryOutcome
  readonly responseSpectrum?: SpectrumOutcome
  readonly nonlinear?: NonlinearOutcome
  readonly pDelta?: PDeltaOutcome
  readonly arcLength?: ArcLengthOutcome
  readonly provenance: SolveResult['provenance']
}

/** 旧式 `analysisOptions` 的缺省值（与 IR 契约的 `DEFAULT_*` 同口径）。 */
const DEFAULT_NONLINEAR = { loadSteps: 10, maxIter: 50, tolerance: 1e-8 } as const
const DEFAULT_PDELTA = { maxIter: 20, tolerance: 1e-6 } as const
const DEFAULT_ARCLENGTH = { maxSteps: 100, maxIter: 50, tolerance: 1e-8, psi: 0.1 } as const

function specFor(
  type: AnalysisType,
  options: AnalysisOptions | undefined,
  firstCaseName: string | undefined,
): AnalysisCase['spec'] {
  switch (type) {
    case 'linear':
      return { type: 'linear-static' }
    case 'modal':
      return {
        type: 'modal',
        numModes: options?.numModes ?? 10,
        massSource: 'dead',
        method: 'eigen',
      }
    case 'buckling':
      return {
        type: 'buckling',
        numModes: options?.numModes ?? 10,
        referenceCase: firstCaseName ?? '',
      }
    case 'time-history': {
      const timeHistory = options?.timeHistory
      return {
        type: 'time-history',
        linearity: 'linear',
        method: 'direct',
        dt: timeHistory?.dt ?? 0.01,
        steps: timeHistory?.steps ?? 1,
        ...(timeHistory?.rayleighMass === undefined && timeHistory?.rayleighStiffness === undefined
          ? {}
          : {
              rayleigh: [
                timeHistory?.rayleighMass ?? 0,
                timeHistory?.rayleighStiffness ?? 0,
              ] as const,
            }),
      }
    }
    case 'response-spectrum': {
      const spectrum = options?.responseSpectrum
      return {
        type: 'response-spectrum',
        // 反应谱的 `modalCase` 是文档层的依赖边；手写 IR 里没有模态工况时给一个
        // 同名字（求解器只读谱数据，不读这个字段）。编排层的依赖图会把它当依赖，
        // 所以测试里传的是**第一条**工况（通常就是这条反应谱工况自身会成环——
        // 调用方应避免用 runAnalysis 跑旧式夹具，本适配器只服务 solve/solveCase）。
        modalCase: firstCaseName ?? '',
        spectrum: {
          kind: 'inline',
          points: spectrum?.directions?.[0]?.spectrum?.points ?? [],
          valueKind: spectrum?.directions?.[0]?.spectrum?.kind ?? 'acceleration',
          ...(spectrum?.directions?.[0]?.spectrum?.interpolation === undefined
            ? {}
            : { interpolation: spectrum.directions[0].spectrum.interpolation }),
        },
        combination:
          spectrum?.method === 'CQC' ? 'cqc' : spectrum?.method === 'ABS' ? 'abs' : 'srss',
        damping: spectrum?.dampingRatio ?? 0.05,
        ...(spectrum?.directions === undefined
          ? {}
          : { directions: spectrum.directions }),
        ...(spectrum?.maxModes === undefined ? {} : { maxModes: spectrum.maxModes }),
        ...(spectrum?.targetMassRatio === undefined
          ? {}
          : { targetMassRatio: spectrum.targetMassRatio }),
      }
    }
    case 'nonlinear-static':
    case 'p-delta':
    case 'arc-length':
    case 'pushover': {
      const nonlinear = options?.nonlinear
      const pDelta = options?.pDelta
      const arcLength = options?.arcLength
      return {
        type: 'nonlinear-static',
        numSteps: nonlinear?.loadSteps ?? DEFAULT_NONLINEAR.loadSteps,
        tolerance:
          nonlinear?.tolerance ??
          pDelta?.tolerance ??
          arcLength?.tolerance ??
          DEFAULT_NONLINEAR.tolerance,
        maxIterations:
          nonlinear?.maxIter ??
          pDelta?.maxIter ??
          arcLength?.maxIter ??
          DEFAULT_NONLINEAR.maxIter,
        loadApplication: 'full',
        ...(type === 'p-delta'
          ? {
              solution: 'p-delta' as const,
              pDelta: {
                maxIterations: pDelta?.maxIter ?? DEFAULT_PDELTA.maxIter,
                tolerance: pDelta?.tolerance ?? DEFAULT_PDELTA.tolerance,
              },
            }
          : type === 'arc-length'
            ? {
                solution: 'arc-length' as const,
                arcLength: {
                  steps: arcLength?.maxSteps ?? DEFAULT_ARCLENGTH.maxSteps,
                  maxIterations: arcLength?.maxIter ?? DEFAULT_ARCLENGTH.maxIter,
                  tolerance: arcLength?.tolerance ?? DEFAULT_ARCLENGTH.tolerance,
                  firstLambda: arcLength?.psi ?? DEFAULT_ARCLENGTH.psi,
                },
              }
            : {}),
      }
    }
  }
}

/**
 * 旧式 IR → v4 IR。
 *
 * 判定"已是 v4"要看 `cases` **非空**：v4 的派生结果在文档没有工况时也会写
 * `cases: []`，而旧式夹具是"展开派生结果 + 补 loadCases"。只看 `Array.isArray`
 * 会把这类夹具误判成 v4，`loadCases` 被静默忽略、求解器收到"没有工况"。
 */
export function toAnalysisModel(model: LegacyAnalysisModel | AnalysisModel): AnalysisModel {
  const existingCases = (model as AnalysisModel).cases
  if (Array.isArray(existingCases) && existingCases.length > 0) {
    const legacy = model as LegacyAnalysisModel
    if (legacy.loadCases === undefined) return model as AnalysisModel
    // 夹具常见写法：`{...derived.model, loadCases: [...]}`——派生结果已带 v4 的
    // 工况（类型 / spec），这里只把 loadCases 当作**荷载覆盖**：同名工况沿用它的
    // 类型与 spec、只换荷载字段；新名字沿用第一条工况的类型 / spec。
    // 这是"荷载替换"的显式语义，不是猜类型。
    const template = existingCases[0]!
    const cases: AnalysisCase[] = legacy.loadCases.map((loadCase) => {
      const matched = existingCases.find((candidate) => candidate.name === loadCase.name)
      const root = matched ?? template
      return { ...root, ...loadCase, type: root.type, spec: root.spec } as AnalysisCase
    })
    const {
      loadCases: _loadCases,
      analysisType: _analysisType,
      analysisOptions: _analysisOptions,
      combinations: legacyCombinations,
      ...base
    } = legacy
    void _loadCases
    void _analysisType
    void _analysisOptions
    return {
      ...base,
      cases,
      ...(legacyCombinations === undefined
        ? {}
        : {
            combinations: legacyCombinations.map((combination) => ({
              name: combination.name,
              kind: 'linear-add' as const,
              factors: combination.factors,
            })),
          }),
    }
  }
  const legacy = model as LegacyAnalysisModel
  const analysisType = legacy.analysisType ?? 'linear'
  const firstCaseName = legacy.loadCases?.[0]?.name
  const cases: AnalysisCase[] = (legacy.loadCases ?? []).map((loadCase) => ({
    ...loadCase,
    type:
      analysisType === 'linear'
        ? 'linear-static'
        : analysisType === 'modal'
          ? 'modal'
          : analysisType === 'buckling'
            ? 'buckling'
            : analysisType === 'time-history'
              ? 'time-history'
              : analysisType === 'response-spectrum'
                ? 'response-spectrum'
                : 'nonlinear-static',
    spec: specFor(analysisType, legacy.analysisOptions, firstCaseName),
  })) as AnalysisCase[]
  // 旧式"只有阶段、没有使用阶段工况"的模型：分析类型仍要能表达出来，
  // 否则 `solveStaged` 找不到 nonlinear-static 工况（v4 的类型在工况上）。
  if (cases.length === 0 && analysisType !== 'linear') {
    cases.push({
      name: '__analysis__',
      type:
        analysisType === 'modal'
          ? 'modal'
          : analysisType === 'buckling'
            ? 'buckling'
            : analysisType === 'time-history'
              ? 'time-history'
              : analysisType === 'response-spectrum'
                ? 'response-spectrum'
                : 'nonlinear-static',
      spec: specFor(analysisType, legacy.analysisOptions, undefined),
    } as AnalysisCase)
  }
  const combinations: DocumentLoadCombination[] = (legacy.combinations ?? []).map(
    (combination) => ({
      name: combination.name,
      kind: 'linear-add',
      factors: combination.factors,
    }),
  )
  const {
    loadCases: _loadCases,
    analysisType: _analysisType,
    analysisOptions: _analysisOptions,
    combinations: _legacyCombinations,
    ...base
  } = legacy
  void _loadCases
  void _analysisType
  void _analysisOptions
  void _legacyCombinations
  return {
    ...base,
    cases,
    ...(legacy.combinations === undefined ? {} : { combinations }),
  }
}

/** 新结果 → 旧式结果视图（测试断言按旧字段读）。 */
export function toLegacyResult(result: SolveResult): LegacySolveResult {
  const cases: Record<string, CaseResult> = {}
  // 用 defineProperty 写自有键：工况名可能恰好是 `__proto__`（用户可写），
  // `cases[name] = ...` 会改原型而不是加键，结果表看起来"少了这条工况"。
  const setOwn = (name: string, value: CaseResult): void => {
    Object.defineProperty(cases, name, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  for (const [name, outcome] of Object.entries(result.cases)) {
    const staticResult = staticResultOf(outcome)
    if (staticResult !== undefined) setOwn(name, staticResult)
  }
  // v4 把组合结果拆到 `combinations`；旧式视图（以及这些数值回归测试）按
  // "工况名可索引的 CaseResult"读，合并回来才是等价投影。
  for (const [name, combination] of Object.entries(result.combinations)) {
    setOwn(name, combination)
  }
  return {
    cases,
    ...(firstOutcomeOfKind(result, 'modal') === undefined
      ? {}
      : { modal: firstOutcomeOfKind(result, 'modal')!.modal }),
    ...(firstOutcomeOfKind(result, 'buckling') === undefined
      ? {}
      : { buckling: firstOutcomeOfKind(result, 'buckling')!.buckling }),
    ...(firstOutcomeOfKind(result, 'time-history') === undefined
      ? {}
      : { timeHistory: firstOutcomeOfKind(result, 'time-history')!.timeHistory }),
    ...(firstOutcomeOfKind(result, 'response-spectrum') === undefined
      ? {}
      : { responseSpectrum: firstOutcomeOfKind(result, 'response-spectrum')!.responseSpectrum }),
    ...(firstOutcomeOfKind(result, 'nonlinear') === undefined
      ? {}
      : { nonlinear: firstOutcomeOfKind(result, 'nonlinear')!.nonlinear }),
    ...(firstOutcomeOfKind(result, 'p-delta') === undefined
      ? {}
      : { pDelta: firstOutcomeOfKind(result, 'p-delta')!.pDelta }),
    ...(firstOutcomeOfKind(result, 'arc-length') === undefined
      ? {}
      : { arcLength: firstOutcomeOfKind(result, 'arc-length')!.arcLength }),
    provenance: result.provenance,
  }
}

/**
 * 测试入口：旧式 IR → **逐工况** `solveCase`（不走编排层的依赖图）→ 旧式视图。
 *
 * 为什么逐工况而不是 `solver.solve()`：这些用例钉的是**数值**（端力 / 频率 /
 * 积分），不是"依赖图与状态机"——后者由编排层自己的用例覆盖。逐工况调用
 * 也让"旧式 fixture 没有真实 `referenceCase` / `modalCase` case 可指"不会
 * 被编排层当成悬空依赖拒绝。
 *
 * 组合仍按旧行为合成（全部按 `linear-add`；旧式 fixture 的 `factors` 就是这个
 * 语义），失败时抛第一条错误（与旧 `solve()` 对单工况夹具的行为一致）。
 */
export async function solveLegacy(
  solver: StructSolverService,
  model: LegacyAnalysisModel | AnalysisModel,
  options?: SolveOptions,
): Promise<LegacySolveResult> {
  const normalized = toAnalysisModel(model)
  if (solver.solveCase === undefined) {
    return toLegacyResult(await solver.solve(normalized, options))
  }
  const requested =
    options?.caseName === undefined
      ? (normalized.cases ?? []).map((loadCase) => loadCase.name)
      : [options.caseName]
  const outcomes: Record<string, CaseOutcome> = {}
  for (const caseName of requested) {
    const outcome = await solver.solveCase(normalized, caseName, {})
    // 工况名可能是 `__proto__`（用户可写）：赋值会改原型而不是加自有键。
    Object.defineProperty(outcomes, caseName, {
      value: outcome,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  const staticResults: Record<string, CaseResult> = {}
  for (const [caseName, outcome] of Object.entries(outcomes)) {
    const staticResult = staticResultOf(outcome)
    if (staticResult !== undefined) staticResults[caseName] = staticResult
  }
  const combinations: Record<string, CaseResult> = {}
  for (const combination of normalized.combinations ?? []) {
    if (combination.kind === 'srss') continue
    const referenced = Object.keys(combination.factors)
    if (!referenced.every((name) => staticResults[name] !== undefined)) continue
    const sources: Record<string, CaseResult> = {}
    for (const name of referenced) {
      Object.defineProperty(sources, name, {
        value: staticResults[name]!,
        enumerable: true,
        writable: true,
        configurable: true,
      })
    }
    // 组合名同样可能恰好是 `__proto__`：赋值会改原型而不是加键。
    Object.defineProperty(combinations, combination.name, {
      value: combineCaseResults(combination, sources),
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  return toLegacyResult({
    cases: outcomes,
    combinations,
    statuses: Object.fromEntries(requested.map((name) => [name, 'finished' as const])),
    problems: {},
    provenance: {
      solverId: solver.solverId,
      solverVersion: solver.solverVersion,
      kernelVersion: solver.solverVersion,
      inputHash: hashAnalysisModel(normalized),
      elementTypes: [...new Set(normalized.elements.map((element) => element.type))].sort(),
      timestamp: new Date().toISOString(),
    },
  })
}

/** 测试入口：旧式阶段序列 → `solveStaged`。 */
export async function solveStagedLegacy(
  solver: StructSolverService,
  input: { readonly model: LegacyAnalysisModel | AnalysisModel; readonly stages: readonly { readonly name: string; readonly model: LegacyAnalysisModel | AnalysisModel }[] },
  options?: SolveOptions,
): Promise<StagedSolveResult> {
  if (solver.solveStaged === undefined) {
    throw new Error(`求解器 ${solver.solverId} 没有 solveStaged`)
  }
  const normalized: StagedSolveInput = {
    model: toAnalysisModel(input.model),
    stages: input.stages.map((stage) => ({ name: stage.name, model: toAnalysisModel(stage.model) })),
  }
  return solver.solveStaged(normalized, options)
}

/** 新结果里某条工况的 static 结果（供少量直接读 `result.cases` 的测试用）。 */
export function legacyCaseOutcome(outcome: CaseOutcome | undefined): CaseResult | undefined {
  return staticResultOf(outcome)
}
