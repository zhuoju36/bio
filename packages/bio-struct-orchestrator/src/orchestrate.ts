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
  combineCaseResultsWithResponseSpectrum,
  continuationChainClassOf,
  continuationChainsFrom,
  hashAnalysisModel,
  hashCaseAnalysisModel,
  invalidateDependents,
  isCaseType,
  isNotImplementedCaseType,
  planRun,
  staticResultOf,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  CaseOutcome,
  CaseProblem,
  CaseResult,
  CaseStatus,
  CaseStatusTable,
  ChainSolveResult,
  EnvelopeCaseResult,
  SpectrumOutcome,
  SolveOptions,
  SolveResult,
  StructSolverService,
} from '@building-in-one/bio-struct-analysis'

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

/**
 * 求解器没有 `solveChain` 时的固定文案（测试与界面都按它识别）。
 *
 * 它与"这条链的类型内核不支持"共用同一个原因码 `continuation-unsupported`，
 * 因为对用户来说要做的判断只有一件：**这条链现在能不能算**。
 * 无论哪种情况都**不会**退化成从零计算——那会把"继承末态"偷换成"独立加载"，
 * 结果看起来完整却答非所问（ADR-0024 §5 被否方案最后一行）。
 */
export const CONTINUATION_UNSUPPORTED_MESSAGE =
  '续算链当前无法执行：本工况声明了 continuesFrom，必须从该前置工况的末态' +
  '（位移 / 应力 / 内力 / 非线性历史）继续加载。' +
  '当前求解器没有实现 `solveChain`（ADR-0024 §5 的内核工况步入口），' +
  '**不会**退化成从零计算——那会把"继承末态"偷换成"独立加载"，结果看起来完整却答非所问。' +
  '请换用实现了续算链的求解器，或把该工况改成不续算的独立工况。'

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
 *  4. 带 `continuesFrom` 的工况按**整条续算链**执行（P4，`solver.solveChain`）：
 *     链结构与类别在调用前判定，不支持的链 `could-not-start` + `continuation-unsupported`；
 *     链上某步失败 → 该步 `not-finished`、其后各步 `could-not-start` +
 *     `predecessor-not-finished`。**任何情况下都不从零算**；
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
  if (options.caseName !== undefined && options.caseNames !== undefined) {
    throw new Error('不能同时指定 caseName 和 caseNames：请只选择一种工况范围。')
  }
  if (options.caseNames !== undefined) {
    if (!Array.isArray(options.caseNames) || options.caseNames.length === 0) {
      throw new Error('caseNames 不能为空：至少选择一条要分析的工况。')
    }
    const seen = new Set<string>()
    for (const name of options.caseNames) {
      if (typeof name !== 'string' || name === '') {
        throw new Error('caseNames 的每一项都必须是工况名（非空字符串）。')
      }
      if (seen.has(name)) {
        throw new Error(`caseNames 里有重复工况：${JSON.stringify(name)}。`)
      }
      seen.add(name)
    }
  }
  const requested =
    options.caseNames ??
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
  const inputHash =
    options.includeCombinations === false
      ? hashCaseAnalysisModel(model)
      : hashAnalysisModel(model)

  const graph = buildCaseGraphFrom(cases, model.combinations)
  const statuses = statusTableOf(model)
  const problems: Record<string, CaseProblem> = Object.create(null) as Record<string, CaseProblem>
  const outcomes: Record<string, CaseOutcome> = Object.create(null) as Record<string, CaseOutcome>
  const combinations: Record<string, CaseResult | EnvelopeCaseResult> = Object.create(null) as Record<
    string,
    CaseResult | EnvelopeCaseResult
  >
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

  // ── 续算链（P4）：把链从"逐工况"里摘出来，整条链只执行一次 ─────────
  //
  // 为什么必须批量执行：状态只存在于链的推进过程里。先 `solveCase(A)` 再
  // `solveCase(B)` 拿不到 A 的末态，B 只能"从零算"——那正是 ADR-0024 §5 明令
  // 禁止的偷换。链的执行单位因此是"整条链"，由 `solver.solveChain` 一次算完。
  //
  // 链的前缀 = 链上**落在本次计划里**的连续前段。计划只包含"被请求的工况 + 其全部
  // 前置"，而链上每一条的前置就是前一条，所以落在计划里的成员天然是链的前缀。
  // 只有前缀长度 ≥ 2 才算"有状态要传"：长度 1 说明下游没被请求，链头本身是普通
  // 单工况（仍走 `solveCase`，结果与"没有下游"时逐位相同）。
  const runOrderSet = new Set(plan.runOrder)
  /**
   * 链头名 → 本次要执行的若干条链前缀（每条长度 ≥ 2）。
   *
   * 一个链头可以有多条链（`A→B` 与 `A→C` 是分叉）：内核只有"上一阶段末"一份状态，
   * 没有状态分叉，所以只能**逐条**推进——`A` 会在每条分支里各算一次（代价，
   * 不是错误；结果确定性一致）。把 `[A, B, C]` 当成一条链会让 C 继承 B 的末态。
   */
  const chainPrefixesByHead = new Map<string, (readonly string[])[]>()
  /** 由链执行覆盖的工况名（这些工况不再单独走 solveCase）。 */
  const chainMembers = new Set<string>()
  for (const chain of continuationChainsFrom(cases)) {
    const prefix: string[] = []
    for (const name of chain) {
      if (!runOrderSet.has(name)) break
      prefix.push(name)
    }
    const headName = prefix[0]
    if (headName === undefined || prefix.length < 2) continue
    const prefixes = chainPrefixesByHead.get(headName)
    if (prefixes === undefined) chainPrefixesByHead.set(headName, [prefix])
    else prefixes.push(prefix)
    for (const name of prefix) chainMembers.add(name)
  }

  /**
   * 执行一条续算链（整条一次），把结果写进状态表 / 结果表。
   *
   * 状态语义（ADR-0024 §2）：
   *  - 链上每步 `finished` 且有该步的结果；
   *  - 第一个失败的步 `not-finished` + 错误原文；它**之后**的步 `could-not-start`
   *    + `predecessor-not-finished`（前置未完成 → 不执行，更不从零算）；
   *  - 求解器没有 `solveChain`、或链的类别内核不支持 → 全链 `could-not-start` +
   *    `continuation-unsupported`（在**调用前**就判定，不拿错误消息猜原因）。
   */
  const runChain = async (prefix: readonly string[]): Promise<void> => {
    const label = prefix.map((name) => JSON.stringify(name)).join(' → ')
    const markAll = (
      status: CaseStatus,
      code: CaseProblem['code'],
      message: string,
    ): void => {
      for (const member of prefix) {
        statuses[member] = status
        problems[member] = problemOf(status, code, message)
      }
    }

    const solveChain = solver.solveChain
    if (solveChain === undefined) {
      markAll(
        'could-not-start',
        'continuation-unsupported',
        `续算链 ${label} 无法执行：求解器 ${solver.solverId} 没有实现 solveChain。` +
          CONTINUATION_UNSUPPORTED_MESSAGE,
      )
      return
    }

    // 链类别：只有静力增量续算（linear-static / nonlinear-static）内核能算。
    // 在**调用前**判定，而不是等求解器抛错——那样分不清"能力不支持"与"求解失败"。
    const classes = prefix.map((member) => continuationChainClassOf(byName.get(member)))
    const firstClass = classes[0]
    /** 第一个"本身不能做续算端点"的成员（时程 / p-Δ / 模态 …）。 */
    const unsupportedAt = classes.findIndex((chainClass) => chainClass === undefined)
    /** 第一个"能做端点但与链头不同类"的成员（线性 ↔ 非线性混链）。 */
    const mixedAt = classes.findIndex(
      (chainClass, index) => index > 0 && chainClass !== undefined && chainClass !== firstClass,
    )
    if (firstClass === undefined || unsupportedAt !== -1) {
      const offendingAt = unsupportedAt === -1 ? 0 : unsupportedAt
      const offending = prefix[offendingAt]
      const offendingCase = offending === undefined ? undefined : byName.get(offending)
      markAll(
        'could-not-start',
        'continuation-unsupported',
        `续算链 ${label} 的类别内核不支持续算：` +
          `${JSON.stringify(offending ?? '')}（${String(offendingCase?.type)}）` +
          '没有"从某工况末态继续加载"的内核入口。' +
          '本程序只实现静力增量续算：`linear-static`（荷载累加）与 `nonlinear-static`（standard 解，' +
          '内核 staged 路径传材料状态）。线性时程从零开始；时程 / p-Δ / 弧长 / 模态 / 屈曲 / ' +
          '反应谱 / 施工阶段没有该语义（ADR-0024 §3）。**不会**退化成从零计算。',
      )
      return
    }
    if (mixedAt !== -1) {
      const offending = prefix[mixedAt]
      const offendingCase = offending === undefined ? undefined : byName.get(offending)
      markAll(
        'could-not-start',
        'continuation-unsupported',
        `续算链 ${label} 混了不同类别：链头 ${JSON.stringify(prefix[0] ?? '')} 是 ${String(firstClass)}，` +
          `而 ${JSON.stringify(offending ?? '')}（${String(offendingCase?.type)}）不是。` +
          '线性 ↔ 非线性**不是**续算：线性分析没有可继承的材料状态，非线性末态的切线刚度 / ' +
          '内力向量也没有线性续算入口（ADR-0024 §3 的兼容表）。请把链拆成同类的两段。',
      )
      return
    }

    for (const member of prefix) statuses[member] = 'running'
    let result: ChainSolveResult
    try {
      // 与其他入口同一口径：不能把方法解构后裸调（类方法依赖 `this` 的私有字段）。
      result = await solver.solveChain!({ model, caseNames: prefix }, {})
    } catch (error) {
      // 整条链起不来（内核缺失 / 单元类型不支持 / 链结构不合法 …）：一个结果都没有。
      // 不猜是哪一步失败——错误原文已经给出可操作原因。
      markAll('not-finished', 'solve-failed', `续算链 ${label} 求解失败：${describeError(error)}`)
      return
    }

    const failure = result.failure
    if (failure === undefined) {
      for (const member of prefix) {
        const outcome = result.cases[member]
        if (outcome !== undefined) {
          setOwnEntry(outcomes, member, outcome)
          statuses[member] = 'finished'
          continue
        }
        // 求解器说"链完成了"却没有这一步的结果：契约违约，如实报，不编结果。
        statuses[member] = 'not-finished'
        problems[member] = problemOf(
          'not-finished',
          'solve-failed',
          `续算链 ${label} 报告已完成，但结果里没有工况 ${JSON.stringify(member)}：` +
            '求解器没有为链上的每一步返回结果，本程序不会用别的步的结果顶替它。',
        )
      }
      return
    }

    if (failure.caseName === undefined) {
      // 整条链一起失败（非线性链由内核一次推进，错误不带"第几步"）。
      markAll('not-finished', 'solve-failed', failure.message)
      return
    }
    const failedAt = prefix.indexOf(failure.caseName)
    if (failedAt === -1) {
      markAll(
        'not-finished',
        'solve-failed',
        `续算链 ${label} 的求解器报告工况 ${JSON.stringify(failure.caseName)} 失败，` +
          '但它不在本次请求的链上：无法把失败定位到链上的某一步。',
      )
      return
    }
    for (const member of prefix) {
      const outcome = result.cases[member]
      if (outcome === undefined) continue
      setOwnEntry(outcomes, member, outcome)
      statuses[member] = 'finished'
    }
    statuses[failure.caseName] = 'not-finished'
    problems[failure.caseName] = problemOf('not-finished', 'solve-failed', failure.message)
    for (const member of prefix.slice(failedAt + 1)) {
      statuses[member] = 'could-not-start'
      problems[member] = problemOf(
        'could-not-start',
        'predecessor-not-finished',
        `工况 ${JSON.stringify(member)} 的前置 ${JSON.stringify(failure.caseName)} 当前状态是 not-finished（未 finished）：` +
          '按 ADR-0024 §2，前置未完成时本工况**不执行**；续算链的后续步也不会从零偷算。' +
          '请先让前置工况成功完成。',
      )
    }
  }

  // 需要走**单工况**入口的只有"不属于任何链执行前缀"的工况。链头之外的链成员
  // 由 `runChain` 覆盖，不在这里重复求解（一条链只解一次）。
  const singleCaseNames = plan.runOrder.filter((name) => !chainMembers.has(name))
  const solveCase = solver.solveCase
  if (solveCase === undefined && singleCaseNames.length > 0) {
    throw new Error(
      `求解器 ${solver.solverId} 没有实现 solveCase：编排层按单工况入口执行（ADR-0024 §2），` +
        '不会用 solve() 的结果复制给多条工况——那会把不同工况的结果混成一份。' +
        '请升级求解器适配层，或只选用实现了 solveCase 的求解器。',
    )
  }

  for (const name of plan.runOrder) {
    // ── 续算链：整条一次执行，链上成员不再逐工况求解 ────────────────
    const chainPrefixes = chainPrefixesByHead.get(name)
    if (chainPrefixes !== undefined) {
      for (const prefix of chainPrefixes) await runChain(prefix)
      continue
    }
    if (chainMembers.has(name)) continue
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
    // ── 续算工况走到这里 = 它没组成一条可执行的链（自指 / 悬空 / 成环 /
    //    前置不在本次计划里）：仍然拒绝，绝不从零算 ────────────────────
    if (loadCase.continuesFrom !== undefined) {
      statuses[name] = 'could-not-start'
      // 悬空引用用 case-missing（用户要补的是"那条工况"），其余用
      // continuation-unsupported（用户要补的是"这条链"）——两种修法不同。
      const predecessorExists = byName.has(loadCase.continuesFrom)
      problems[name] = problemOf(
        'could-not-start',
        predecessorExists ? 'continuation-unsupported' : 'case-missing',
        predecessorExists
          ? `工况 ${JSON.stringify(name)} 声明了 continuesFrom=${JSON.stringify(loadCase.continuesFrom)}，` +
            '但它没有组成一条可执行的续算链（自指 / 成环 / 前置不在本次计划里）。' +
            '续算必须继承一条**真实前置工况**的末态，绝不从零计算；请修正 continuesFrom 或删除该字段。'
          : `工况 ${JSON.stringify(name)} 的 continuesFrom 指向不存在的工况 ` +
            `${JSON.stringify(loadCase.continuesFrom)}：续算必须继承一条**真实存在**的工况末态，` +
            '否则初始条件无从确定。请补上该工况，或删除 continuesFrom（从零开始）。',
      )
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
  // `includeCombinations === false` 时整段跳过：组合是派生结果，由调用方在
  // 查看/验算时按需合成；求解路径只负责工况。
  const combinationsToCombine =
    options.includeCombinations === false ? [] : (model.combinations ?? [])
  for (const combination of combinationsToCombine) {
    const name = combination.name
    if (combination.kind === 'srss') {
      problems[name] = problemOf(
        'not-run',
        'combination-skipped',
        `组合 ${JSON.stringify(name)} 的 kind=srss：SRSS 只对模态结果有意义，` +
          '不能按 `CaseResult`（时域 / 静力量）合成；反应谱当前只允许参与 linear-add ' +
          '（ADR-0075），srss 引用 RSA 的语义尚未定义。请改用 linear-add / absolute-add / envelope。',
      )
      continue
    }
    const staticSources: Record<string, CaseResult> = Object.create(null) as Record<string, CaseResult>
    const spectrumSources: Record<string, SpectrumOutcome> = Object.create(null) as Record<
      string,
      SpectrumOutcome
    >
    const notFinished: string[] = []
    const noSupportedResult: string[] = []
    const nonlinearSources: { readonly name: string; readonly kind: string }[] = []
    for (const caseName of Object.keys(combination.factors)) {
      const outcome = outcomes[caseName]
      if (statuses[caseName] !== 'finished' || outcome === undefined) {
        notFinished.push(caseName)
        continue
      }
      if (outcome.kind === 'response-spectrum') {
        setOwnEntry(spectrumSources, caseName, outcome.responseSpectrum)
        continue
      }
      // ADR-0076 F-18：非线性 / P-Δ / 弧长结果是带路径或二阶效应的状态，
      // 不能当成一条线性静力结果按系数叠加。envelope / absolute-add 仍可
      // 对这些结果取包络；这里只拒绝 linear-add。
      if (
        combination.kind === 'linear-add' &&
        (outcome.kind === 'nonlinear' || outcome.kind === 'p-delta' || outcome.kind === 'arc-length')
      ) {
        nonlinearSources.push({ name: caseName, kind: outcome.kind })
        continue
      }
      const result = staticResultOf(outcome)
      if (result === undefined) noSupportedResult.push(caseName)
      else setOwnEntry(staticSources, caseName, result)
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
    if (nonlinearSources.length > 0) {
      const kindLabel = (kind: string): string =>
        kind === 'p-delta' ? 'P-Δ' : kind === 'arc-length' ? '弧长法' : '非线性静力'
      problems[name] = problemOf(
        'not-run',
        'combination-skipped',
        `组合 ${JSON.stringify(name)} 是 linear-add（线性叠加），但引用了` +
          `${nonlinearSources.map((source) => `${kindLabel(source.kind)}工况 ${JSON.stringify(source.name)}`).join('、')}。` +
          '非线性 / P-Δ / 弧长结果不是单一线性状态，不能按系数叠加；' +
          '请改用 envelope / absolute-add（对结果取包络），或把结果分开保留。',
      )
      continue
    }
    if (Object.keys(spectrumSources).length > 0 && combination.kind !== 'linear-add') {
      problems[name] = problemOf(
        'not-run',
        'combination-skipped',
        `组合 ${JSON.stringify(name)} 被跳过：kind=${combination.kind} 引用了反应谱工况 ` +
          `${Object.keys(spectrumSources).map((caseName) => JSON.stringify(caseName)).join('、')}。` +
          'ADR-0075 当前只允许反应谱参与 linear-add 组合（min = S − R、max = S + R）；' +
          'absolute-add / envelope / srss 引用 RSA 的语义尚未定义，显式拒绝。',
      )
      continue
    }
    if (noSupportedResult.length > 0) {
      problems[name] = problemOf(
        'not-run',
        'combination-skipped',
        `组合 ${JSON.stringify(name)} 被跳过：工况 ` +
          `${noSupportedResult.map((caseName) => JSON.stringify(caseName)).join('、')} ` +
          '没有静力类结果（模态 / 屈曲 / 时程 / 阶段结果不能按位移叠加；' +
          '反应谱只能以 linear-add 的幅值包络参与，不能当静力结果）。',
      )
      continue
    }
    try {
      if (Object.keys(spectrumSources).length > 0) {
        setOwnEntry(
          combinations,
          name,
          combineCaseResultsWithResponseSpectrum(combination, {
            staticResults: staticSources,
            spectra: spectrumSources,
          }),
        )
      } else {
        setOwnEntry(combinations, name, combineCaseResults(combination, staticSources))
      }
    } catch (error) {
      problems[name] = problemOf('not-run', 'combination-skipped', describeError(error))
    }
  }

  // 状态表里已完成的工况不应留下问题记录（plan.blocked 可能先写了一条，
  // 后来真的跑成了：以最终状态为准）。
  for (const [name, status] of Object.entries(statuses)) {
    // ADR-0076 F-18：同名组合的诊断不能被“已完成工况”的清理误删。
    // 组合被跳过/失败统一使用 combination-skipped；只有它以外的问题
    //（plan.blocked 留给该工况的记录）才跟着 finished 状态清掉。
    if (status === 'finished' && problems[name]?.code !== 'combination-skipped') delete problems[name]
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
