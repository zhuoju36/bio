/**
 * 工况**编排层**（ADR-0024 §2）——按依赖图执行，不做任何数值计算。
 *
 * ## 为什么单独一个包
 *
 * 编排关心的是"哪些工况能跑、按什么顺序、谁因为前置没完成而启动不了、
 * 一条失败之后哪些下游跟着失效"——这些是**纯逻辑**，与求解器、与 Cordis、
 * 与界面都无关。放在 workbench（插件 + 服务装配）里会让 CLI 与工具表
 * 为了拿到这套逻辑而依赖一个插件；放在 `bio-struct-analysis` 又会让
 * "契约包"承担执行职责。所以单独一个包：
 *
 * ```text
 * bio-struct-analysis     契约：IR / 结果 / 依赖图 / 状态机 / 组合合成
 * bio-struct-orchestrator 执行：按图逐工况调用求解器、组合、状态表
 * bio-struct-solver-femrs 数值：单工况分派（solveCase）
 * bio-plugin-*            装配 / 界面 / 工具（只调编排层）
 * ```
 *
 * 依赖方向是单向的：orchestrator → analysis。求解器适配层依赖 orchestrator
 * （它的 `solve()` 就是"跑全部工况"的便捷入口），不会形成环。
 */

import {
  buildCaseGraphFrom,
  combineCaseResults,
  hashAnalysisModel,
  invalidateDependents,
  isCaseType,
  isNotImplementedCaseType,
  planRun,
  staticResultOf,
} from '@zhuoju36/bio-struct-analysis'
import type {
  AnalysisModel,
  CaseOutcome,
  CaseProblem,
  CaseResult,
  CaseStatus,
  CaseStatusTable,
  SolveOptions,
  SolveResult,
  StructSolverService,
} from '@zhuoju36/bio-struct-analysis'

/** 编排一次运行的选项。 */
export interface RunAnalysisOptions extends SolveOptions {
  /**
   * 显式请求的工况名（SAP 的 "Set Load Cases to Run"）。
   *
   * 缺省 = 跑模型里的**全部**工况。请求的工况会按 `case-graph` 自动纳入
   * 全部前置（ADR-0024 §2 执行规则 2）。
   */
  readonly cases?: readonly string[]
}

/** 续算链被拒绝时使用的固定文案（测试与界面都按它识别）。 */
export const CONTINUATION_REQUIRES_P4_MESSAGE =
  '续算链需要内核工况步（P4），当前不支持：本工况声明了 continuesFrom，' +
  '必须从该前置工况的末态（位移 / 应力 / 内力 / 非线性历史）继续加载；' +
  'P2 没有内核工况步，**不会**退化成从零计算——那会把"继承末态"偷换成"独立加载"，' +
  '结果看起来完整却答非所问。请改用不续算的工况，或等 P4 的内核工况步落地。'

/** 把一条错误变成人读消息（错误原文保留，不统一改写成"求解失败"）。 */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 模型里全部工况名 → 工况。 */
function casesByName(
  model: AnalysisModel,
): ReadonlyMap<string, NonNullable<AnalysisModel['cases']>[number]> {
  const map = new Map<string, NonNullable<AnalysisModel['cases']>[number]>()
  for (const loadCase of model.cases ?? []) {
    if (typeof loadCase?.name !== 'string') continue
    if (!map.has(loadCase.name)) map.set(loadCase.name, loadCase)
  }
  return map
}

/**
 * 从模型推导"直接依赖"：每个工况名 → 它必须等哪些工况 `finished`。
 *
 * 组合节点不是执行单元（ADR-0024 §2），所以组合边不进入这个表；
 * 依赖来源与 `buildCaseGraphFrom` 同源（`continuesFrom` / `modalCase` /
 * `referenceCase` / `fromCase`），不另写一份字段清单。
 */
function directDependencies(model: AnalysisModel): ReadonlyMap<string, readonly string[]> {
  const graph = buildCaseGraphFrom(model.cases, model.combinations)
  const dependencies = new Map<string, Set<string>>()
  for (const node of graph.nodes) {
    if (node.kind !== 'case') continue
    const set = dependencies.get(node.name) ?? new Set<string>()
    for (const target of node.dependsOn) {
      // 组合节点作为依赖来源时（不应出现——组合不是工况）跳过。
      if (node.reason === 'combination') continue
      set.add(target)
    }
    dependencies.set(node.name, set)
  }
  const frozen = new Map<string, readonly string[]>()
  for (const [name, set] of dependencies) frozen.set(name, [...set].sort())
  return frozen
}

/** 初始状态表：模型里的每条工况都是 `not-run`（没有结果 = 没跑过）。 */
export function statusTableOf(model: AnalysisModel): Record<string, CaseStatus> {
  // 空原型：工况名来自文档（用户可写），`__proto__` 这类键用普通赋值会改原型，
  // 表现为"结果表里少了这条工况"。P2c 迁移时实测踩到（原用例被旧适配层绕过）。
  const statuses: Record<string, CaseStatus> = Object.create(null) as Record<string, CaseStatus>
  for (const loadCase of model.cases ?? []) {
    if (typeof loadCase?.name === 'string') setOwnEntry(statuses, loadCase.name, 'not-run')
  }
  return statuses
}

/**
 * **级联失效**：模型变更 / 删结果 → `changed` 及其全部下游 `not-run`。
 *
 * 对外暴露为编排层方法（ADR-0024 §2 执行规则 4）：界面删掉一条工况的结果后，
 * 依赖它的结果必须一起失效，否则会继续显示"用旧前置算出来的新结果"。
 * 纯函数，返回新表，不改入参。
 */
export function invalidateCaseResults(
  model: AnalysisModel,
  statuses: CaseStatusTable,
  changed: readonly string[],
): Record<string, CaseStatus> {
  const graph = buildCaseGraphFrom(model.cases, model.combinations)
  return invalidateDependents(graph, statuses, changed)
}

/** 状态说明：未完成 / 未启动时给出机器可读原因与人读消息。 */
function problemOf(
  status: CaseStatus,
  code: CaseProblem['code'],
  message: string,
): CaseProblem {
  return { status, code, message }
}

/**
 * 执行一次分析：依赖图 → 逐工况 `solveCase` → 组合 → 状态表。
 *
 * 行为与 SAP2000 对齐（ADR-0024 §2）：
 *  1. 请求工况的**前置自动纳入**，按拓扑序执行；
 *  2. 前置未 `finished` → 本工况 `could-not-start`，**不执行**（不从零偷算）；
 *  3. 未实现类型 → `could-not-start` + `not-implemented`；
 *  4. 带 `continuesFrom` → `could-not-start` + `continuation-requires-p4`
 *     （P4 之前绝不退化成从零算）；
 *  5. **失败不中断整批**：一条失败只把状态置 `not-finished`，其余无依赖工况继续跑；
 *     依赖它的下游变 `could-not-start`；
 *  6. 组合只引用**已完成**的工况，且只对 `linear-add` / `absolute-add` /
 *     `envelope` 合成（`srss` 需要频域结果，`CaseResult` 放不下）。
 *
 * @throws 模型无法哈希、请求了不存在的工况名、或求解器未实现 `solveCase` 时
 *         （这些是调用方的配置错误，不是"某条工况失败"）。
 */
/**
 * 把结果写进"按名字索引"的表，**不触发原型链 setter**。
 *
 * `record[name] = value` 遇到 `name === '__proto__'` 时改的是原型而不是自有键：
 * 结果看起来"少了这条工况"，更糟的是让整张结果表的原型被替换。工况 / 组合名
 * 来自文档（用户可写），必须按数据对待。与派生层组合用的 Object.fromEntries 同口径。
 */
function setOwnEntry<T>(record: Record<string, T>, name: string, value: T): void {
  Object.defineProperty(record, name, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  })
}

export async function runAnalysis(
  solver: StructSolverService,
  model: AnalysisModel,
  options: RunAnalysisOptions = {},
): Promise<SolveResult> {
  const cases = model.cases ?? []
  const byName = casesByName(model)
  const requested =
    options.cases ??
    (options.caseName === undefined ? cases.map((loadCase) => loadCase.name) : [options.caseName])

  // 请求了一条不存在的工况是调用方错误（不是"这条工况失败"）：显式抛出，
  // 否则会得到一个"什么都没跑"的静默空结果。
  const unknown = requested.filter((name) => !byName.has(name))
  if (unknown.length > 0) {
    const available = [...byName.keys()].map((name) => JSON.stringify(name)).join('、')
    throw new Error(
      `请求的工况不存在：${unknown.map((name) => JSON.stringify(name)).join('、')}；` +
        `模型里的工况：${available || '（空）'}。请检查工况名是否拼错。`,
    )
  }

  // 早失败：算不出哈希就没有结果绑定的依据（与求解器同一口径）。
  const inputHash = hashAnalysisModel(model)

  const graph = buildCaseGraphFrom(cases, model.combinations)
  const statuses = statusTableOf(model)
  const problems: Record<string, CaseProblem> = Object.create(null) as Record<string, CaseProblem>
  const outcomes: Record<string, CaseOutcome> = Object.create(null) as Record<string, CaseOutcome>
  const combinations: Record<string, CaseResult> = Object.create(null) as Record<string, CaseResult>
  const dependencies = directDependencies(model)

  const plan = planRun(graph, statuses, requested)

  // 计划阶段就起不来的工况：悬空引用（状态表里没有）/ 环。
  for (const blocked of plan.blocked) {
    const missingInModel = !Object.hasOwn(statuses, blocked.missing)
    problems[blocked.name] = problemOf(
      'could-not-start',
      missingInModel ? 'case-missing' : 'cycle',
      missingInModel
        ? `工况 ${JSON.stringify(blocked.name)} 依赖的 ${JSON.stringify(blocked.missing)} 在模型里不存在；` +
          '请补上该工况，或修正依赖关系。'
        : `工况 ${JSON.stringify(blocked.name)} 与 ${JSON.stringify(blocked.missing)} 落在依赖环上，` +
          '无法确定执行顺序（ADR-0024 §2：有环 → 显式失败，不猜顺序）。',
    )
    if (Object.hasOwn(statuses, blocked.name)) statuses[blocked.name] = 'could-not-start'
  }

  const solveCase = solver.solveCase
  if (solveCase === undefined && plan.runOrder.length > 0) {
    throw new Error(
      `求解器 ${solver.solverId} 没有实现 solveCase：编排层按单工况入口执行（ADR-0024 §2），` +
        '不会用 solve() 的结果复制给多条工况——那会把不同工况的结果混成一份。' +
        '请升级求解器适配层，或只选用实现了 solveCase 的求解器。',
    )
  }

  for (const name of plan.runOrder) {
    const loadCase = byName.get(name)
    if (loadCase === undefined) {
      statuses[name] = 'could-not-start'
      problems[name] = problemOf('could-not-start', 'case-missing', `模型里没有工况 ${JSON.stringify(name)}。`)
      continue
    }
    if (!isCaseType(loadCase.type)) {
      statuses[name] = 'could-not-start'
      problems[name] = problemOf(
        'could-not-start',
        'not-implemented',
        `工况 ${JSON.stringify(name)} 的类型 ${String(loadCase.type)} 不被本程序识别。`,
      )
      continue
    }
    // ── 未实现类型：不执行，原因显式 ──────────────────────────────
    if (isNotImplementedCaseType(loadCase.type)) {
      statuses[name] = 'could-not-start'
      problems[name] = problemOf(
        'could-not-start',
        'not-implemented',
        `工况 ${JSON.stringify(name)} 的类型 ${loadCase.type} 已声明但**尚未实现**（NOT_IMPLEMENTED）：` +
          '本程序不会按线性静力凑合算，也不会静默跳过。' +
          '请删除该工况，或等对应求解能力落地。',
      )
      continue
    }
    // ── 续算：P4 之前显式拒绝，绝不从零算 ────────────────────────
    if (loadCase.continuesFrom !== undefined) {
      statuses[name] = 'could-not-start'
      problems[name] = problemOf('could-not-start', 'continuation-requires-p4', CONTINUATION_REQUIRES_P4_MESSAGE)
      continue
    }
    // ── 前置未 finished：不执行（ADR-0024 §2 执行规则 2）──────────
    const blockedBy = (dependencies.get(name) ?? []).find(
      (dependency) => statuses[dependency] !== 'finished',
    )
    if (blockedBy !== undefined) {
      const dependencyStatus = statuses[blockedBy] ?? 'not-run'
      statuses[name] = 'could-not-start'
      problems[name] = problemOf(
        'could-not-start',
        'predecessor-not-finished',
        `工况 ${JSON.stringify(name)} 的前置 ${JSON.stringify(blockedBy)} 当前状态是 ${dependencyStatus}（未 finished）：` +
          '按 ADR-0024 §2，前置未完成时本工况**不执行**，不会从零偷算一个看起来完整的结果。' +
          '请先让前置工况成功完成。',
      )
      continue
    }

    statuses[name] = 'running'
    try {
      // 不能用解构出来的函数引用调用：类方法依赖 `this`（私有字段），
      // 脱开接收者会把 `this` 变成 undefined，错误会被当成"这条工况求解失败"。
      // 断言说明：上面已确认 `solver.solveCase !== undefined`（plan.runOrder 非空时）。
      const outcome = await solver.solveCase!(model, name, {})
      setOwnEntry(outcomes, name, outcome)
      statuses[name] = 'finished'
    } catch (error) {
      // 失败不中断整批：记录原文，其余无依赖工况继续跑。
      statuses[name] = 'not-finished'
      problems[name] = problemOf('not-finished', 'solve-failed', describeError(error))
    }
  }

  // ── 组合：只引用已完成工况，且只有可叠加的 kind ──────────────────
  for (const combination of model.combinations ?? []) {
    const name = combination.name
    if (combination.kind === 'srss') {
      problems[name] = problemOf(
        'not-run',
        'combination-skipped',
        `组合 ${JSON.stringify(name)} 的 kind=srss：SRSS 只对模态 / 反应谱结果有意义，` +
          '不能按 `CaseResult`（时域 / 静力量）合成；请改用 linear-add / absolute-add / envelope。',
      )
      continue
    }
    const sources: Record<string, CaseResult> = {}
    const notFinished: string[] = []
    const noStaticResult: string[] = []
    for (const caseName of Object.keys(combination.factors)) {
      const outcome = outcomes[caseName]
      if (statuses[caseName] !== 'finished' || outcome === undefined) {
        notFinished.push(caseName)
        continue
      }
      const result = staticResultOf(outcome)
      if (result === undefined) noStaticResult.push(caseName)
      else sources[caseName] = result
    }
    if (notFinished.length > 0) {
      problems[name] = problemOf(
        'not-run',
        'combination-skipped',
        `组合 ${JSON.stringify(name)} 被跳过：它引用的工况 ` +
          `${notFinished.map((caseName) => JSON.stringify(caseName)).join('、')} 没有完成。` +
          '组合只允许引用已完成的工况；缺一项就无法给出组合结果。',
      )
      continue
    }
    if (noStaticResult.length > 0) {
      problems[name] = problemOf(
        'not-run',
        'combination-skipped',
        `组合 ${JSON.stringify(name)} 被跳过：工况 ` +
          `${noStaticResult.map((caseName) => JSON.stringify(caseName)).join('、')} ` +
          '没有静力类结果（模态 / 屈曲 / 时程 / 反应谱 / 阶段结果不能按位移叠加）。',
      )
      continue
    }
    try {
      setOwnEntry(combinations, name, combineCaseResults(combination, sources))
    } catch (error) {
      problems[name] = problemOf('not-run', 'combination-skipped', describeError(error))
    }
  }

  // 状态表里已完成的工况不应留下问题记录（plan.blocked 可能先写了一条，
  // 后来真的跑成了：以最终状态为准）。
  for (const [name, status] of Object.entries(statuses)) {
    if (status === 'finished') delete problems[name]
  }

  const elementTypes = [...new Set(model.elements.map((element) => element.type))].sort()
  return {
    cases: outcomes,
    combinations,
    statuses,
    problems,
    provenance: {
      solverId: solver.solverId,
      solverVersion: solver.solverVersion,
      kernelVersion: solver.solverVersion,
      inputHash,
      elementTypes,
      timestamp: new Date().toISOString(),
    },
  }
}
