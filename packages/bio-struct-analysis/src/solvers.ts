import { createDisposable } from '@building-in-one/bio-core'
import type { Disposable } from '@building-in-one/bio-core'

import type { AnalysisType } from './document.ts'
import { collectRequiredTypes } from './element-types.ts'
import { caseAnalysisType, supportingModalCaseNames } from './model.ts'
import type { AnalysisModel } from './model.ts'
import type { StructSolverService } from './solver.ts'

/**
 * 求解器注册表。
 *
 * **生命周期与 cordis 无关**：本包不含 `ctx`、不导出插件，
 * 注册表由调用方（未来的 workbench）持有并负责装配。
 * 这样结构域契约可以脱离 cordis 被 CLI、浏览器与测试直接引用；
 * 将来把注册表挂到 `ctx.structSolvers` 的那层适配属于装配代码，不属于本包。
 *
 * 用注册表而不是单槽位，是为了 [ADR-0017 §十](../../../../docs/adr/0017-struct-core-and-specializations.md)
 * 里的**对拍**：同一模型用 femrs 与另一个实现各算一遍、比较差异。
 * 单槽位做不到这件事，而且"可替换"会退化成注释里的口号。
 */
export interface StructSolverRegistry {
  /**
   * 登记一个求解器。
   *
   * @throws 当同一 `solverId` 已登记时抛出——两个实现用同一个 id，
   *         结果会被其中之一静默接管，对拍与溯源都失去意义。
   *         要用新实现替换旧实现，必须先注销旧的。
   */
  register(solver: StructSolverService): Disposable

  /**
   * 全部已登记求解器，**按登记顺序**。
   *
   * 顺序稳定是刻意的：日志、界面列表与对拍报告都按同一顺序展示，
   * 读者不用来回找；但 {@link pick} **不**用这个顺序做决策（见下）。
   */
  list(): readonly StructSolverService[]

  /** 按 `solverId` 查询当前登记的实现。 */
  get(solverId: string): StructSolverService | undefined

  /**
   * 选一个能算这个模型的求解器。
   *
   * **绝不静默挑一个。** 判定顺序：
   *
   *  1. 取模型用到的单元类型（去重，来自 {@link collectRequiredTypes}）
   *     与**分析类型**（`model.analysisType ?? 'linear'`）；
   *  2. 若给了 `options.preferredId`：只认它——
   *     - id 未登记 → `unknown-preferred`（插件没装 / id 拼错）；
   *     - 登记了但缺类型、或不支持该分析类型 → `preferred-unsupported`；
   *     - 全部支持 → 直接返回它。
   *  3. 否则算候选：**支持全部所需类型、且声明支持该分析类型**的求解器
   *     （部分支持不算；没声明 `supportedAnalysisTypes` 的一律只算 linear）；
   *  4. 候选 0 个 → `no-solver`；
   *  5. 候选恰好 1 个 → 返回它；
   *  6. 候选多个 → `ambiguous`，**不按登记顺序取第一个**。
   *     多候选意味着对拍场景，基准必须由调用方明确指定。
   *
   * 分析类型必须参与筛选：只支持 linear 的静力求解器若被挑去算模态，
   * 它只能返回静力结果或抛一个难懂的错——前者就是静默降级。
   *
   * 失败结果都带**可操作**的 message：缺哪些类型、分析类型是什么、
   * 每个已登记求解器支持哪些，该装插件还是该换求解器/改分析类型，读消息就能判断。
   */
  pick(model: AnalysisModel, options?: PickOptions): PickResult
}

/** `pick` 的选项。 */
export interface PickOptions {
  /**
   * 首选求解器 id（例如对拍时的基准实现）。
   *
   * 给了就只认它：它不支持这个模型时**显式失败**，而不是退回其他候选。
   * 否则调用方以为结果来自 A、实际却由 B 算出——这是最危险的一类静默错误，
   * 溯源信息也救不回来（provenance 只能证明"是 B 算的"，不能证明"调用方知情"）。
   */
  readonly preferredId?: string
}

/**
 * `pick` 失败的原因。
 *
 * `unknown-preferred` 与另外三个刻意分开，因为处置方式不同：
 *
 *  - `no-solver`：没有任何已登记求解器同时支持模型所需的单元类型**与**分析类型
 *    → 装求解器插件，或调整模型的单元类型 / 文档的分析类型；
 *  - `ambiguous`：多个求解器都能算，需要调用方指定基准
 *    → 传 `preferredId`；
 *  - `preferred-unsupported`：指定的求解器存在，但缺模型用到的类型、
 *    或不支持该分析类型（例如只声明 linear 却被要求算 modal）
 *    → 换一个求解器，或调整模型 / 分析类型；
 *  - `unknown-preferred`：`preferredId` 指向一个**未登记**的 id
 *    （插件没装、id 拼错、拼写用了旧名）→ 检查插件装配，而不是改模型。
 *
 * 把"未登记"塞进 `no-solver` 或 `preferred-unsupported`，
 * 会让调用方把"装插件"误当成"模型算不了"，反之亦然。
 */
export type PickFailureReason =
  | 'no-solver'
  | 'ambiguous'
  | 'preferred-unsupported'
  | 'unknown-preferred'

/**
 * `pick` 的结果。
 *
 * 失败时**不**返回求解器——调用方必须显式处理失败，
 * 不能拿到一个"大概能算"的实现继续求解。
 */
export type PickResult =
  | { readonly ok: true; readonly solver: StructSolverService }
  | {
      readonly ok: false
      readonly reason: PickFailureReason
      readonly message: string
      /**
       * 与本次失败相关的求解器 id，按登记顺序，供界面/日志直接展示。
       *
       * | reason | candidates 的内容 |
       * | --- | --- |
       * | `ambiguous` | 全部候选（都支持模型所需类型） |
       * | `preferred-unsupported` | 其他仍能算这个模型的求解器；没有其他候选时字段缺省 |
       * | `unknown-preferred` | 当前全部已登记 id，**不保证能算本模型**；注册表为空时字段缺省 |
       * | `no-solver` | 没有可推荐对象，字段缺省 |
       *
       * `unknown-preferred` 列全部已登记 id 是刻意的：这一支的失败原因是
       * "id 不对 / 插件没装"，此时还没到判断"谁能算"的阶段，
       * 列出的 id 只是换选的可选值——读方不要把它当成能力候选集。
       */
      readonly candidates?: readonly string[]
    }

/** 求解器注册表的纯内存实现。 */
export class StructSolverRegistryImpl implements StructSolverRegistry {
  readonly #solvers = new Map<string, StructSolverService>()

  register(solver: StructSolverService): Disposable {
    if (this.#solvers.has(solver.solverId)) {
      throw new Error(`求解器已登记: ${solver.solverId}`)
    }
    this.#solvers.set(solver.solverId, solver)
    // 防御性检查：当前公开 API 下不可达——`createDisposable` 只执行一次 release，
    // 且 `register` 拒绝重名，release 真正执行时槽位里必然是本次登记的实例。
    // 保留它，以防将来释放器语义变化（例如改成"登记即替换"）时误删新实现。
    return createDisposable(() => {
      if (this.#solvers.get(solver.solverId) === solver) this.#solvers.delete(solver.solverId)
    })
  }

  list(): readonly StructSolverService[] {
    return [...this.#solvers.values()]
  }

  get(solverId: string): StructSolverService | undefined {
    return this.#solvers.get(solverId)
  }

  pick(model: AnalysisModel, options?: PickOptions): PickResult {
    const required = collectRequiredTypes(model)
    const requiredText = formatRequiredTypes(required)
    // ADR-0024：分析类型是**每条工况**的属性。求解器必须能算**全部**请求工况的
    // 类型（一个模型里可以同时有 modal 与 linear-static，但都要落在同一求解器上）。
    const analysisTypes = analysisTypesOf(model)
    const analysisTypeLabel = formatAnalysisTypeList(analysisTypes)
    const analysisHint = analysisTypes.map(analysisTypeHint).join('')
    const preferredId = options?.preferredId

    // 首选优先：给了就必须用它，失败也绝不退回候选——否则"用的哪个求解器"
    // 会与调用方的意图不一致，且没有任何信号说明发生了替换。
    if (preferredId !== undefined) {
      const preferred = this.#solvers.get(preferredId)
      if (preferred === undefined) {
        const registered = this.list().map((solver) => solver.solverId)
        const registeredText =
          registered.length === 0
            ? '当前没有注册任何求解器'
            : `当前已注册的求解器：${registered.join('、')}`
        return {
          ok: false,
          reason: 'unknown-preferred',
          message:
            `preferredId 指向未登记的求解器：${JSON.stringify(preferredId)}（${registeredText}）。` +
            `请确认对应插件已安装并登记，或改用已登记的求解器 id。`,
          ...(registered.length > 0 ? { candidates: registered } : {}),
        }
      }

      const missing = missingTypes(preferred, required)
      const supportsAnalysis = analysisTypes.every((type) => supportsAnalysisType(preferred, type))
      if (missing.length > 0 || !supportsAnalysis) {
        const alternatives = this.#capableIds(required, analysisTypes).filter(
          (solverId) => solverId !== preferred.solverId,
        )
        const alternativesText =
          alternatives.length > 0
            ? `能算这个模型的其他求解器：${alternatives.join('、')}。`
            : '当前没有其他求解器能算这个模型。'
        const problems: string[] = []
        if (missing.length > 0) {
          problems.push(`不支持模型用到的类型：${formatTypes(missing)}`)
        }
        if (!supportsAnalysis) {
          problems.push(
            `不支持分析类型 ${analysisTypeLabel}（它声明支持 ${formatAnalysisTypes(preferred)}）`,
          )
        }
        return {
          ok: false,
          reason: 'preferred-unsupported',
          message:
            `preferredId 指定的求解器 ${preferred.solverId} 不能算这个模型：${problems.join('；')}。` +
            `模型分析类型 ${analysisTypeLabel}，需要单元类型 ${requiredText}；` +
            `${describeSupport(preferred)}。` +
            alternativesText +
            `请改用能算的求解器，或调整模型的单元类型 / 文档的分析类型。`,
          ...(alternatives.length > 0 ? { candidates: alternatives } : {}),
        }
      }

      return { ok: true, solver: preferred }
    }

    const capable = this.#capableSolvers(required, analysisTypes)
    if (capable.length === 0) {
      const message =
        this.#solvers.size === 0
          ? `没有求解器能算这个模型：分析类型 ${analysisTypeLabel}${analysisHint}，` +
            `模型需要单元类型 ${requiredText}；当前没有注册任何求解器，请先安装并登记求解器插件。`
          : `没有求解器能算这个模型：分析类型 ${analysisTypeLabel}${analysisHint}，` +
            `模型需要单元类型 ${requiredText}；` +
            `已登记求解器的支持情况：${this.list().map(describeSupport).join('；')}。` +
            `请安装支持缺失类型 / 分析类型的求解器，或调整模型的单元类型与文档的分析类型。`
      return { ok: false, reason: 'no-solver', message }
    }

    if (capable.length === 1) {
      const solver = capable[0]
      if (solver !== undefined) return { ok: true, solver }
    }

    const candidateIds = capable.map((solver) => solver.solverId)
    return {
      ok: false,
      reason: 'ambiguous',
      message:
        `有 ${candidateIds.length} 个求解器都能算这个模型：${candidateIds.join('、')}。` +
        `请用 options.preferredId 指定一个——注册表不按登记顺序替你选（对拍需要明确基准）。`,
      candidates: candidateIds,
    }
  }

  /** 支持全部所需类型、且支持该分析类型的求解器，按登记顺序。 */
  #capableSolvers(
    required: readonly string[],
    analysisTypes: readonly AnalysisType[],
  ): readonly StructSolverService[] {
    return this.list().filter(
      (solver) =>
        missingTypes(solver, required).length === 0 &&
        analysisTypes.every((type) => supportsAnalysisType(solver, type)),
    )
  }

  #capableIds(
    required: readonly string[],
    analysisTypes: readonly AnalysisType[],
  ): readonly string[] {
    return this.#capableSolvers(required, analysisTypes).map((solver) => solver.solverId)
  }
}

/** 求解器声明的分析类型；**未声明 = 只支持 linear**（字段引入前只有静力契约）。 */
function supportedAnalysisTypesOf(solver: StructSolverService): readonly AnalysisType[] {
  return solver.supportedAnalysisTypes ?? ['linear']
}

/** 求解器是否声明支持某分析类型。 */
function supportsAnalysisType(solver: StructSolverService, type: AnalysisType): boolean {
  return supportedAnalysisTypesOf(solver).includes(type)
}

/** 求解器不支持的那部分所需类型（保持模型里首次出现的顺序）。 */
function missingTypes(
  solver: StructSolverService,
  required: readonly string[],
): readonly string[] {
  const supported = new Set(solver.supportedTypes)
  return required.filter((type) => !supported.has(type))
}

/** 列表为空时给出明确文本，避免消息里出现 `[]` 这种读不出含义的空列表。 */
function formatTypes(types: readonly string[]): string {
  return types.length === 0 ? '（无）' : types.join('、')
}

/** 模型所需类型的展示文本；没有单元时写成"（无单元）"，而不是空方括号。 */
function formatRequiredTypes(types: readonly string[]): string {
  return types.length === 0 ? '（无单元）' : `[${types.join('、')}]`
}

/** 拼"某求解器支持哪些类型与哪些分析类型"，用于可操作的失败消息。 */
function describeSupport(solver: StructSolverService): string {
  // 保留"`${id} 支持 ${类型列表}`"前缀：类型部分的读法与引入分析类型之前一致，
  // 只在其后追加分析类型，现有日志/断言不用重写。
  return (
    `${solver.solverId} 支持 ${formatSupport(solver)}，` +
    `分析类型 ${formatAnalysisTypes(solver)}`
  )
}

/** 支持类型列表的展示文本；空列表写成"（无）"而不是空方括号。 */
function formatSupport(solver: StructSolverService): string {
  return solver.supportedTypes.length === 0
    ? '（无）'
    : `[${solver.supportedTypes.join('、')}]`
}

/** 求解器声明的分析类型列表的展示文本。 */
function formatAnalysisTypes(solver: StructSolverService): string {
  const types = supportedAnalysisTypesOf(solver)
  return types.length === 0 ? '（无）' : `[${types.join('、')}]`
}

/** 非 linear 时给分析类型补一句"需要什么求解器"，让失败消息直接告诉调用方怎么修。 */
function analysisTypeHint(type: AnalysisType): string {
  return type === 'linear' ? '' : `（需要支持 ${type} 的求解器）`
}

/**
 * 模型里**实际会执行**的分析能力类型（去重、排序）。
 *
 * 一条模型可以有多条不同类型的工况（ADR-0024 §1）；`pick` 必须确认求解器
 * 能算**全部**类型，而不是按"模型级分析类型"选一个。没有工况时按 `linear`
 * （空模型仍可解线性静力，行为与引入工况类型之前一致）。
 *
 * 畸形工况（手改 IR）跳过，不在这里抛异常：IR 校验会给出点名错误，
 * 求解器选择不该先把会话打断。
 */
export function analysisTypesOf(model: AnalysisModel): readonly AnalysisType[] {
  const cases = model.cases ?? []
  // 被反应谱 / 模态法时程引用的模态工况由求解器内部执行（振型来源），
  // 不要求求解器额外声明 modal 能力——否则"支持 response-spectrum"的求解器
  // 会在一份合法的反应谱文档上被判成 no-solver。
  const supportingModalCases = supportingModalCaseNames(cases)
  const types = new Set<AnalysisType>()
  for (const loadCase of cases) {
    try {
      const type = caseAnalysisType(loadCase)
      if (type === 'modal' && supportingModalCases.has(loadCase.name)) continue
      types.add(type)
    } catch {
      // 畸形 spec：IR 校验会报，不在这里抛。
    }
  }
  if (types.size === 0) types.add('linear')
  return [...types].sort()
}

/** 分析类型列表的展示文本。 */
function formatAnalysisTypeList(types: readonly AnalysisType[]): string {
  return types.length === 0 ? 'linear' : types.join(' / ')
}
