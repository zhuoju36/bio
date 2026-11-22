import {
  hashAnalysisModel,
  materialFromLibrary,
  runChecks as evaluateChecks,
  sameMaterialPhysics,
  sameSectionDefinition,
  sectionFromLibrary,
  validateAnalysisModel,
  validateCombinationGeneration,
  validateProjectDocument,
} from '@zhuoju36/bio-struct-analysis'
import type {
  AnalysisModel,
  AnalysisType,
  CheckContext,
  CheckRegistry,
  CheckResult,
  CheckSpec,
  CombinationGeneration,
  CombinationGeneratorRegistry,
  CombinationGeneratorSpec,
  DefinitionOrigin,
  DocumentIssue,
  DocumentMember,
  DocumentPlasticHinge,
  DocumentLoadCombination,
  DocumentValidationReport,
  LibraryKind,
  LibraryRegistry,
  LibrarySpec,
  LoadCombination,
  MetricRegistry,
  MetricResult,
  ProjectDocument,
  SolveResult,
  StructSolverRegistry,
  StructSpecializationRegistry,
} from '@zhuoju36/bio-struct-analysis'
import { StructModelStore, deriveAnalysisModel } from '@zhuoju36/bio-struct-model'
import type { DerivationResult } from '@zhuoju36/bio-struct-model'

import type {
  AnalysisRun,
  CombinationGenerationResult,
  CombinationSkip,
  FillPlasticHingesOptions,
  FillPlasticHingesResult,
  OpenDocumentOptions,
  PlasticHingeCapacityProposal,
  PlasticHingeCapacityProvider,
  PlasticHingeCapacityRegistry,
  PlasticHingeCapacityReport,
  PlasticHingeFillSkip,
  PlasticHingeProposalResult,
  PlasticHingeProposalsOptions,
  RunChecksOptions,
  RunOptions,
  SkippedCombination,
  StructAnalysisService,
  StructDocumentChangedPayload,
} from './services.ts'

/**
 * 编排服务的依赖。
 *
 * 求解器集合与事件通道都从**外面**注入，不在这里 `new` 或用全局：
 * 这样编排逻辑能脱离 cordis 被 CLI、工具表与单元测试直接驱动，
 * 而 cordis 那一半只剩"把 `ctx` 接到这三个回调上"。
 */
export interface WorkbenchDeps {
  /** 求解器注册表（workbench 装配根创建，求解器插件往里登记）。 */
  readonly solvers: StructSolverRegistry
  /** 发 `struct/document-changed`。 */
  readonly emitDocumentChanged: (payload: StructDocumentChangedPayload) => void
  /** 发 `struct/result-changed`。 */
  readonly emitResultChanged: (run: AnalysisRun) => void
  /**
   * 文档校验用的特化注册表。
   *
   * 由装配根创建并注入——是**活的表**，不是快照：特化插件后装载、后登记，
   * 下一次 `check()` 立刻看得到（ADR-0017 §五 的降级只在真的没装时发生）。
   * 测试与 CLI 可直接传一个 `StructSpecializationRegistry`。
   */
  readonly specializations: StructSpecializationRegistry
  /**
   * 验算规格注册表（规范插件往里登记）。
   *
   * 同样是**活的表**：`checkSpecs()` / `runChecks()` 每次现查，
   * 后装载的规范插件立刻参与验算，不会因为编排服务先构造而看不到。
   */
  readonly checks: CheckRegistry
  /**
   * 体系指标注册表：验算按**指标 id** 从这里取值（ADR-0018 §四）。
   *
   * 编排层只按 id 转发 `compute()`，不认识具体指标；缺失时交空数组给 spec，
   * 由 spec 写成 `skipped`（见 `StructAnalysisService.runChecks`）。
   */
  readonly metrics: MetricRegistry
  /**
   * 材料/截面库注册表（库插件往里登记，ADR-0019）。
   *
   * 同样是**活的表**：库插件后装载、后登记，下一次 `importMaterial()` /
   * `importSection()` 立刻看得到；库注销后导入立刻显式失败。
   *
   * 导入只按 id 现查、**不缓存条目**：缓存一份就等于造了第二个来源，
   * 库升级后"选择器里的数"与"从库取到的数"会悄悄分叉。
   */
  readonly libraries: LibraryRegistry
  /**
   * 自动组合生成器注册表（规范插件往里登记）。
   *
   * 同样是**活的表**：后装载的规范插件登记生成器之后，下一次
   * `combinationGenerators()` / `generateCombinations()` 立刻看得到。
   *
   * 可选：只有需要"自动组合"的装配才提供它。直接构造本类的测试/CLI
   * （例如只关心求解的 `bio-plugin-struct-tools`）可以省略，此时
   * `combinationGenerators()` 返回空表、`generateCombinations()` 显式失败并说明
   * "本次装配没有提供生成器注册表"。**不是静默降级**：调用方拿到的是一句
   * 指向装配缺失的可操作错误，而不是"0 个生成器"这种看起来正常的空结果。
   */
  readonly combinationGenerators?: CombinationGeneratorRegistry
  /**
   * 塑性铰容量提案注册表（规范插件往这里登记）。
   *
   * 与 `combinationGenerators` 同一分层：规范怎么算 `M_pl` 是插件的事，
   * 编排层只按 id 取用、把提案写成一次可撤销编辑。
   *
   * 可选：只关心求解 / 组合的装配（以及直接构造本类的测试）可以省略，
   * 此时 `plasticHingeCapacityProviders()` 返回空表、
   * `plasticHingeProposals()` 给出"没有装配提供者"的 note、
   * `fillPlasticHinges()` 显式失败——**不是静默的空成功**。
   */
  readonly plasticHingeCapacities?: PlasticHingeCapacityRegistry
  /**
   * 时钟（毫秒）。测试注入它来固定 `elapsedMs` 与 `ranAt`；
   * 生产缺省用 `Date.now`。
   */
  readonly now?: () => number
}

/**
 * 交给求解器的输入。
 *
 * 与派生出的完整 IR 有两处区别，两处都会把"少算了什么"带出来，
 * 供 `AnalysisRun.skippedCombinations` 如实记录：
 *
 *  - 只解某个工况时，无关的工况与引用它们的组合会被滤掉；
 *  - **不可按组合叠加的分析类型**（{@link NON_STACKING_ANALYSIS_TYPES}）：
 *    组合一律不交给求解器——不管有没有给 `caseName`。
 */
interface SolverInput {
  readonly model: AnalysisModel
  /** 被跳过的组合（完整求解且可按组合叠加时为空数组）。 */
  readonly skippedCombinations: readonly SkippedCombination[]
}

/**
 * **不按荷载组合叠加**的分析类型。
 *
 * 线性静力由求解器逐工况求解后按系数叠加；其余几类不是"工况的线性组合"：
 *  - `modal`：整体特征值问题，质量来自材料密度，与荷载工况无关；
 *  - `buckling`：用**一条参考工况**作参考荷载（临界荷载 ÷ 该工况荷载）；
 *  - `time-history`：一次只跑**一条**工况的时间序列；
 *  - `nonlinear-static`：一次只跑**一条**参考荷载工况，非线性不可叠加；
 *  - `arc-length`：一次只跑**一条**参考荷载工况。它跟踪的是"该参考荷载从 0 开始的
 *    整条平衡路径"，载荷因子 λ 本身是未知量，不存在"把两条工况的结果按系数叠加"
 *    这回事；
 *  - `p-delta`：一次只跑**一条**参考荷载工况。它是线性二阶、但每轮几何刚度
 *    都依赖该工况的轴力，按组合系数叠加会破坏"几何刚度 ↔ 轴力"的对应关系
 *    （叠加出来的轴力不对应任何一次迭代的构形），所以与非线性同样处理。
 *  - `response-spectrum`：**没有工况**。谱代表地面运动，不是荷载工况；结果是
 *    模态响应的组合，与"哪些工况乘系数"无关。组合与工况都不交给求解器。
 *
 * 这些类型下组合不会被计算。组合是文档里的正常内容，**不能要求用户先删组合**，
 * 所以编排层把组合从求解输入里摘掉并逐条写进 `skippedCombinations`——
 * 宁可报告"跳过了什么"，也不让结果里少了几条组合却看起来完整。
 */
const NON_STACKING_ANALYSIS_TYPES: readonly AnalysisType[] = [
  'modal',
  'buckling',
  'time-history',
  'nonlinear-static',
  'arc-length',
  'p-delta',
  'response-spectrum',
]

/** 组合因为"分析类型不叠加"被跳过时的统一原因（记录给界面 / 工具表）。 */
const NON_STACKING_COMBINATION_REASON =
  '该分析类型不按荷载组合叠加（模态/屈曲用参考工况、时程用单条工况、' +
  '非线性/弧长法/P-Δ 用参考荷载或整条路径、反应谱按地面运动组合模态响应，' +
  '不能按组合系数叠加）'

/**
 * 编排实现。
 *
 * 三件事按 ADR-0017 §十 的顺序串起来：**检查 → 派生 → 校验 IR → 选求解器 →
 * 求解 → 缓存 → 通知**。这里没有 UI、没有自动重算、也不持有第二份文档：
 * 文档真相始终在 `StructModelStore` 里。
 *
 * ## 为什么用普通类而不是 cordis `Service`
 *
 * 编排逻辑本身与 cordis 无关（CLI 也要用）。`index.ts` 里的 Service 只是薄壳，
 * 把 `ctx.emit` 与 `ctx.structSolvers` 接进来。顺带避开 cordis 的可追踪代理：
 * 服务方法经代理调用时 `this` 是代理，JS 原生私有字段（`#x`）会直接抛错；
 * 本类的方法永远在真实实例上被调用，所以这里可以放心用 `#` 字段。
 */
export class StructWorkbench implements StructAnalysisService {
  readonly #deps: WorkbenchDeps
  /**
   * 文档校验用的特化注册表（装配根提供的活表）。
   *
   * 这里只保存引用、不复制内容：特化插件可能在编排服务构造之后才装载，
   * 复制/快照会让"后装的插件"永远不被 `check()` 看见。
   */
  readonly #specializations: StructSpecializationRegistry

  #store: StructModelStore | undefined
  /**
   * 最近一次成功结果。**不随编辑删除**：是否还有效由 inputHash 判定
   * （见 `result()`），删掉它就分不清"从没算过"和"算过但已过期"。
   */
  #lastRun: AnalysisRun | undefined
  /** 正在进行的求解；非空时禁止编辑与并发 run。 */
  #pending: Promise<AnalysisRun> | undefined
  /** 本次求解的开始时刻（毫秒），用于报"已 X ms"。 */
  #runningSince = 0
  /** 派生的惰性缓存：编辑后置脏，`run`/`result`/`stale` 需要时再算。 */
  #derived: DerivationResult | undefined
  #derivedDirty = true
  /**
   * 最近一次 `open` / `edit` 之后的文档问题。
   *
   * 与事件载荷里那份**是同一个值**：`documentIssues()` 要回答的正是
   * "我刚收到的事件说的是不是当前文档"，另算一遍迟早会出现两套结论。
   */
  #documentIssues: readonly DocumentIssue[] = []
  /**
   * **打开那一刻**的问题清单（`StructModelStore.open` 的 `issues`，空特化注册表口径）。
   *
   * 与 {@link #documentIssues} 是两个口径，不能互相替代：
   *  - 这份决定 `analysisBlocked` 与"为什么不能分析"的 error 清单（决策）；
   *  - `#documentIssues` 用注入的特化注册表现算，供事件与 `documentIssues()` 展示。
   *
   * 保存打开时的快照，而不是每次重新校验：重新校验会得出"编辑后是否已经修好"的
   * 第二个结论，与"要不要恢复分析"变成两套真相（见 `StructModelStore.open`）。
   */
  #openIssues: readonly DocumentIssue[] = []
  /**
   * 是否"只能编辑、不能分析"（`editable` 打开且打开时存在内容层 error）。
   *
   * **只在 `open()` 时赋值**：`edit()` 即使把 error 全部修好也不会清除它。
   * 恢复分析必须重新 `open()`——判据只能有一个时刻、一个口径。
   */
  #analysisBlocked = false

  constructor(deps: WorkbenchDeps) {
    this.#deps = deps
    this.#specializations = deps.specializations
  }

  open(document: ProjectDocument, options: OpenDocumentOptions = {}): void {
    this.#assertNotRunning('打开新文档')
    // 打开决策交给 store：strict（缺省）等价于旧的 `from`，错误消息逐字不变；
    // editable 允许内容层 error，但分析禁令随结果一起返回。
    // 文件层 error（malformed / format-version / units）在 editable 下仍由 store 拒绝。
    const result = StructModelStore.open(document, options)

    // 展示口径：在**新** store 上用注入的特化注册表再算一次。
    // 必须在整体替换状态之前算：事件里的 issues 与 `documentIssues()` 必须描述
    // 同一份文档，不能一份是新的、一份还没算。
    // 注意不能拿 `result.issues` 冒充它：那份用空注册表校验，"缺特化插件"等
    // 与当前 profile 有关的 warning / 诊断只有装了插件才算得准。
    const issues = this.#collectIssues(result.store)

    this.#store = result.store
    this.#lastRun = undefined
    this.#invalidateDerived()
    this.#documentIssues = issues
    this.#openIssues = result.issues
    this.#analysisBlocked = result.analysisBlocked

    // 换文档是**整体替换**：上一份文档的结果已无归属，所以 invalidated 不是
    // 新文档的失效面，而是空集——旧文档的 `member:12` 对新文档没有意义。
    // `analysisBlocked` 取 store 的打开判定（不是从 `issues` 数 error）：
    // 展示清单可能因为特化插件而多出 error，那些不影响"打开时是否已坏"。
    this.#deps.emitDocumentChanged({
      invalidated: [],
      issues,
      analysisBlocked: result.analysisBlocked,
    })
  }

  /**
   * 当前文档是否只能编辑、不能分析。
   *
   * 未打开文档时返回 `false`：没有文档就没有"可分析/被禁止分析"之分；
   * 需要区分两者的调用方请用 `document()`（未打开会抛可操作错误）。
   */
  analysisBlocked(): boolean {
    return this.#analysisBlocked
  }

  documentIssues(): readonly DocumentIssue[] {
    // 没有文档时返回空数组等于谎称"文档没问题"；与 check()/document() 一样显式失败。
    this.#requireStore()
    return this.#documentIssues
  }

  document(): ProjectDocument {
    // **深副本**，不是浅拷贝：`snapshot()` 的嵌套数组/实体仍与仓库共享，
    // 调用方改一下 `document().sections[0].params` 就会绕过 `#derivedDirty`，
    // 让过期结果冒充有效结果——ADR-0017 §一 明令禁止的静默错误。
    // 用 `structuredClone` 而不是深冻结：仓库靠结构共享做"替换实体"，
    // 冻结嵌套值会和内部替换冲突。
    return structuredClone(this.#requireStore().snapshot())
  }

  /**
   * 当前文档的派生结果（只读出口）。
   *
   * **不缓存**：每次都用 `deriveAnalysisModel(snapshot(), rules)` 现算。
   * 派生是纯函数，重算的结果与缓存命中完全一致，但少一份"缓存何时失效"的状态
   * ——这条出口本来就是为了让只读调用方不必关心失效标记。
   *
   * **不写 store 状态**：刻意不调 `store.derive()`——那条路会刷新 store 的
   * `derived` 缓存与依赖图。这里直接调纯派生函数，store 的文档、命令栈、
   * 派生缓存、依赖图都不变，也不发事件。
   *
   * **校验口径与 `run()` 一致**：文档有 error 级问题、派生失败、或派生出的 IR
   * 不自洽时都返回 `undefined`（`run()` 在这三处都会拒绝求解，没通过校验的
   * 派生结果不该从只读出口"看起来可用"）。校验本身是纯函数，只读快照。
   *
   * 失败时不抛：未打开文档或上述任一关卡不通过都返回 `undefined`。
   * 只读查询不该因为"当前文档坏到派生不了"而把调用方炸掉，
   * 与 `result()` / `stale` 对坏文档的处理同一口径。
   */
  derivedModel(): { readonly model: AnalysisModel; readonly fingerprint: string } | undefined {
    const store = this.#store
    if (store === undefined) return undefined
    // 宽松打开的坏文档没有"可分析的模型"：只读出口只表现为 undefined，
    // 不把分析禁令当异常抛给查询调用方（与 result() / stale 同一口径）。
    if (this.#analysisBlocked) return undefined
    try {
      if (this.check().issues.some((issue) => issue.severity === 'error')) return undefined
      // 纯派生：不经过 `store.derive()`（它会写派生缓存并重建依赖图）。
      const derived = deriveAnalysisModel(store.snapshot(), store.rules)
      if (
        validateAnalysisModel(derived.model).issues.some(
          (issue) => issue.severity !== 'warning',
        )
      ) {
        return undefined
      }
      return { model: derived.model, fingerprint: derived.fingerprint }
    } catch {
      return undefined
    }
  }

  check(): DocumentValidationReport {
    const store = this.#requireStore()
    // 校验 current 文档而不是打开时的那份：`open` 之后的所有编辑都走命令栈，
    // 而命令栈只保证"引用不悬空"，不保证"物理量合法"（例如把 E 改成负数）。
    return validateProjectDocument(store.snapshot(), {
      specializations: this.#specializations,
    })
  }

  async run(options: RunOptions = {}): Promise<AnalysisRun> {
    if (this.#pending !== undefined) {
      throw new Error(
        `已有一次计算在进行（已 ${this.#runningElapsed()} ms）：本服务同一时刻只跑一次求解，` +
          '并发 run 会让"结果对应哪次请求"不可判定。请等它结束后再调用；' +
          '需要同时算两份模型，请各自 open 一份文档并使用各自的实例。',
      )
    }

    const store = this.#requireStore()
    const startedAt = this.#now()
    this.#runningSince = startedAt

    // `#execute` 是 async：调用瞬间同步跑到第一个 await，随后 `#pending` 才赋值，
    // 两者之间没有会让外部观察到的间隙（单线程、且期间不会调用外部代码）。
    const pending = this.#execute(store, options, startedAt)
    this.#pending = pending
    try {
      return await pending
    } finally {
      this.#pending = undefined
    }
  }

  result(): AnalysisRun | undefined {
    // 分析被禁止时没有"仍在有效期内的结果"可证明：打开坏文档会清空上一份结果，
    // 而且没有可派生的模型就算不出 inputHash。查询语义是"没有"，不是抛异常。
    if (this.#analysisBlocked) return undefined
    const run = this.#lastRun
    if (run === undefined) return undefined
    // 不返回过期结果（ADR-0017 §一）：哈希对不上就当作没有结果，
    // 而不是返回一个"看起来有效"的旧值。
    return this.#currentInputHash() === run.inputHash ? run : undefined
  }

  get stale(): boolean {
    // 打开就禁止分析时，不存在"过期的旧结果"这回事（`result()` 返回 undefined
    // 已经表达了"没有"）。与"当前文档坏到派生不了"不同：那种情况才判过期。
    if (this.#analysisBlocked) return false
    const run = this.#lastRun
    // 从未求解过：没有"旧结果"，谈不上过期（`result()` 返回 undefined 已经表达了"没有"）。
    if (run === undefined) return false
    // 当前文档派生失败时 `#currentInputHash()` 是 undefined，同样判为过期：
    // 证明不了那份结果还对应当前模型，就必须当作过期。
    return this.#currentInputHash() !== run.inputHash
  }

  /* ─────────────────────────── 规范验算 ─────────────────────────── */

  checkSpecs(): readonly CheckSpec[] {
    // 每次现查注册表：规范插件可能在编排服务构造之后才装载。
    return this.#deps.checks.list()
  }

  /**
   * 对最近一次成功结果跑验算。
   *
   * 只读：不派生新 IR、不求解、不发事件。`document/model` 都取**当前**状态，
   * 但前提是 `result()` 已经证明当前 inputHash 与结果一致——否则下面的
   * 过期检查会先拒绝，不会出现"拿新模型的 IR 配旧结果的位移"这种错配
   * （层间位移角的结点下标就依赖 IR 的结点顺序）。
   */
  runChecks(options: RunChecksOptions = {}): readonly CheckResult[] {
    const store = this.#requireStore()
    // 先于"还没有成功求解过"：宽松打开的坏文档连可分析的模型都没有，
    // 让用户去 run() 是错误指引——正确答案是"先修好并重新打开"。
    if (this.#analysisBlocked) throw this.#analysisBlockedError()
    const run = this.#lastRun
    if (run === undefined) {
      // 首次求解正在进行时也要说清楚：它马上会有结果，与"从未调用 run()"不同。
      const inFlight =
        this.#pending === undefined ? '' : `（首次求解正在进行，已 ${this.#runningElapsed()} ms，请等它结束）`
      throw new Error(
        '还没有成功求解过，无法验算：请先调用 run() 完成一次求解，再执行 runChecks()。' +
          '判据是按某一次求解的位移/内力算出来的，没有结果就没有可验算的对象。' +
          inFlight,
      )
    }
    if (this.result() === undefined) {
      throw new Error(
        '最近一次求解结果已过期（当前文档派生出的 inputHash 与它不一致），拒绝验算：' +
          '请先重新 run()，或把文档改回与结果一致的状态。' +
          '用过期结果算出的判据会和眼前的模型对不上，而"通过"二字恰恰最容易被当真。',
      )
    }

    const document = store.snapshot()
    // `result()` 刚刚确认过 inputHash 与当前派生一致，所以这份 model 就是
    // 结果对应的输入；下面把它连同结果一起交给 spec。
    const model = this.#currentDerived().model
    const specs = this.#selectCheckSpecs(options.checkIds)

    // 同一 id 在一次验算里只算一遍：多条条文常常依赖同一个指标（层间位移角），
    // 重复算会让验算耗时随条文数线性增长。缓存只活在本方法内，不会跨结果留存。
    const metrics = new Map<string, readonly MetricResult[]>()
    const ctx: CheckContext = {
      document,
      model,
      result: run.result,
      metric: (id) => {
        const cached = metrics.get(id)
        if (cached !== undefined) return cached
        const metricSpec = this.#deps.metrics.get(id)
        // 未登记 → 空数组（不是异常）：spec 自己决定怎么写 skipped，见契约。
        const computed = metricSpec === undefined
          ? []
          : metricSpec.compute(document, model, run.result)
        metrics.set(id, computed)
        return computed
      },
    }

    return evaluateChecks(specs, ctx).map((result) => ({
      ...result,
      // 判据与**这一次**求解绑定：结果不入文档，模型一变这条结论即失效
      // （ADR-0018 §六 要求每条结论可追溯到具体输入）。
      inputs: { ...result.inputs, inputHash: run.inputHash },
    }))
  }

  /**
   * 按 `checkIds` 过滤规格；不改变注册顺序（计算书章节顺序）。
   *
   * 给了清单就要求全部已登记：拼错的 id 若被静默忽略，调用方会看到"0 项判据"
   * 却以为过滤生效了。空数组是合法的"一条都不跑"，不解释成"跑全部"。
   */
  #selectCheckSpecs(checkIds: readonly string[] | undefined): readonly CheckSpec[] {
    const all = this.#deps.checks.list()
    if (checkIds === undefined) return all

    const wanted = new Set(checkIds)
    const registered = all.map((spec) => spec.id)
    const unknown = [...wanted].filter((id) => !registered.includes(id))
    if (unknown.length > 0) {
      const available =
        registered.length === 0
          ? '当前 profile 没有登记任何验算规格；请装配规范插件（如 @zhuoju36/bio-plugin-norm-cn）。'
          : `已登记的验算：${registered.join('、')}；请检查拼写，或装配提供该条文的规范插件。`
      throw new Error(
        `checkIds 里有未登记的验算 id：${unknown.map((id) => JSON.stringify(id)).join('、')}。` +
          available,
      )
    }
    return all.filter((spec) => wanted.has(spec.id))
  }

  /* ─────────────────────── 从库导入（ADR-0019） ─────────────────────── */

  /**
   * 从材料库导入一个材料定义，返回文档内实体 id。
   *
   * 语义见 `StructAnalysisService.importMaterial` 的契约注释：
   * 物理量完整复制、`origin` 溯源；同来源且物理量相同则复用，否则新建。
   *
   * 这里刻意**不**缓存库条目：每次导入现查注册表，库升级（版本与数值都变）
   * 之后再次导入会得到一条**新**定义，而文档里旧的定义原封不动——
   * 这正是"库升级不得静默改变历史计算"的落地方式。
   */
  importMaterial(libraryId: string, entryId: string): number {
    this.#assertNotRunning('从材料库导入')
    const library = this.#requireLibrary(libraryId, 'material')
    const entry = library.get(entryId)
    if (entry === undefined) throw unknownEntryError('材料', library, entryId)

    // 转换即校验：条目不合法（E 非正、带 fck…）时在这里失败，
    // 而不是把一个坏定义写进文档，等 check()/派生时才报——那时已进了撤销栈，
    // 用户还得先撤销再改库。
    const definition = materialFromLibrary(library, entry)
    const store = this.#requireStore()

    // 去重只看"同来源 + 物理量相同"：**不比较 libraryVersion**。
    // 库升级但数值没变时，再导入复用已有实体即可，不必因为版本号变多一条；
    // 数值变了则物理量对不上，走下面的新建，旧定义保留。
    const existing = store
      .materials()
      .find(
        (material) =>
          isFromLibraryEntry(material.origin, libraryId, entryId) &&
          sameMaterialPhysics(material, definition),
      )
    if (existing !== undefined) return existing.id

    let createdId = 0
    this.edit((editable) => {
      createdId = editable.addMaterial(definition)
    })
    return createdId
  }

  /**
   * 从截面库导入一个截面定义，返回文档内实体 id。
   *
   * 与 {@link importMaterial} 同构：`shape/params/properties` 复制 + `origin`；
   * 去重口径是"形状/参数/特性完全相同且同来源"。
   */
  importSection(libraryId: string, entryId: string): number {
    this.#assertNotRunning('从截面库导入')
    const library = this.#requireLibrary(libraryId, 'section')
    const entry = library.get(entryId)
    if (entry === undefined) throw unknownEntryError('截面', library, entryId)

    const definition = sectionFromLibrary(library, entry)
    const store = this.#requireStore()

    const existing = store
      .sections()
      .find(
        (section) =>
          isFromLibraryEntry(section.origin, libraryId, entryId) &&
          sameSectionDefinition(section, definition),
      )
    if (existing !== undefined) return existing.id

    let createdId = 0
    this.edit((editable) => {
      createdId = editable.addSection(definition)
    })
    return createdId
  }

  /* ─────────────────────── 自动组合生成（ADR-0020） ─────────────────────── */

  /**
   * 已登记的自动组合生成器（**活表**）。
   *
   * 每次现查注册表：规范插件可能在编排服务构造之后才装载。
   */
  combinationGenerators(): readonly CombinationGeneratorSpec[] {
    return this.#deps.combinationGenerators?.list() ?? []
  }

  /**
   * 用指定生成器生成组合并写入文档（一次可撤销编辑）。
   *
   * 契约见 `StructAnalysisService.generateCombinations`；这里的实现顺序是刻意的：
   *
   *  1. 先取**深副本**交给生成器——生成器承诺不改文档，但它是插件代码；
   *     传仓库内部快照（浅拷贝、数组共享）等于把"一个 bug 直接改坏命令栈里的文档"
   *     这条路径留着；
   *  2. 生成器返回值当运行时不可信输入校验（`validateCombinationGeneration`）；
   *  3. `problems` 非空 → 抛出，**一条都不写**；
   *  4. 重名过滤（已有 + 批内）→ `skipped`，不覆盖；
   *  5. 通过之后才在**一次** `edit()` 里写入，命令栈只 +1。
   */
  generateCombinations(generatorId: string): CombinationGenerationResult {
    this.#assertNotRunning('生成荷载组合')
    const spec = this.#requireCombinationGenerator(generatorId)
    const store = this.#requireStore()

    // 深副本：生成器拿到的是普通 `ProjectDocument`，改它碰不到仓库。
    const document = structuredClone(store.snapshot())

    let generation: CombinationGeneration
    try {
      generation = spec.generate(document)
    } catch (error) {
      throw new Error(
        `组合生成器 ${JSON.stringify(spec.id)}（${spec.label}）在 generate 中抛错：${describeError(error)}。` +
          '生成器的契约是**纯函数、不抛业务异常**：没有恒载/缺工况/系数无法确定时' +
          '应写进 problems / notes 并照常返回。一条生成器的实现问题不该表现为一次莫名其妙的失败。',
        { cause: error },
      )
    }

    // 生成器是插件代码：它的返回值在边界上就是运行时不可信输入。
    const contractProblems = validateCombinationGeneration(generation, document)
    if (contractProblems.length > 0) {
      throw new Error(
        `组合生成器 ${JSON.stringify(spec.id)}（${spec.label}）返回的结果不符合契约` +
          `（${contractProblems.length} 项，未写入任何组合）：\n` +
          contractProblems.map((problem) => `- ${problem}`).join('\n') +
          '\n这是规范插件实现的错误（不是数据问题），请修正该生成器的返回值。',
      )
    }

    if (generation.problems.length > 0) {
      throw new Error(
        `组合生成器 ${JSON.stringify(spec.id)}（${spec.label}）无法生成组合` +
          `（${generation.problems.length} 项问题，未写入任何组合）：\n` +
          generation.problems.map((problem) => `- ${problem}`).join('\n'),
      )
    }

    // 重名：组合在结果里按名字索引，同名会静默覆盖。跳过的是"这一条"，不是整批。
    const existingNames = new Map<string, number>()
    for (const combination of document.loadCombinations) {
      existingNames.set(combination.name, combination.id)
    }
    const skipped: CombinationSkip[] = []
    const accepted: Omit<DocumentLoadCombination, 'id'>[] = []
    const batchNames = new Set<string>()
    for (const combination of generation.combinations) {
      const existingId = existingNames.get(combination.name)
      if (existingId !== undefined) {
        skipped.push({
          name: combination.name,
          reason:
            `文档已有同名组合（id ${existingId}）：结果按组合名索引，` +
            '同名会互相覆盖。要重建请先删除或改名已有组合。',
        })
        continue
      }
      if (batchNames.has(combination.name)) {
        skipped.push({
          name: combination.name,
          reason: '生成器在本次结果里给出了两条同名组合；只保留第一条，其余跳过。',
        })
        continue
      }
      batchNames.add(combination.name)
      accepted.push(combination)
    }

    if (accepted.length === 0) {
      // 没有可写的东西就不占用撤销步，也不发编辑事件（文档确实没变）。
      return { added: [], skipped, notes: generation.notes }
    }

    let added: readonly number[] = []
    this.edit((editable) => {
      added = editable.addCombinations(accepted)
    })
    return { added, skipped, notes: generation.notes }
  }

  /* ─────────────── 塑性铰容量提案 / 回填（规范插件提供） ─────────────── */

  /**
   * 已登记的塑性铰容量提案提供者（**活表**）。
   *
   * 每次现查注册表：规范插件可能在编排服务构造之后才装载。
   */
  plasticHingeCapacityProviders(): readonly PlasticHingeCapacityProvider[] {
    return this.#deps.plasticHingeCapacities?.list() ?? []
  }

  /**
   * **只读**：取当前文档的塑性铰容量提案（不写文档、不占撤销步）。
   *
   * 没有装配任何提供者时返回空提案 + 可读 `notes`，**不抛错**：只读查询应当
   * 能在"没装规范插件"的 profile 里如实回答"缺什么"，是否算错误交给调用方
   * （工具层会把它呈现为可操作的失败）。指定了未登记的 id、或登记多个却没
   * 指定，则显式失败——那种情况下"用哪套规范"无法确定，不能随便挑一个。
   */
  plasticHingeProposals(options: PlasticHingeProposalsOptions = {}): PlasticHingeProposalResult {
    this.#assertNotRunning('取塑性铰容量提案')
    const store = this.#requireStore()
    const notes: string[] = []
    const provider = this.#providerForRead(options.providerId, notes)
    if (provider === undefined) return { proposals: [], notes, problems: [] }

    const document = structuredClone(store.snapshot())
    const report = this.#proposeWith(provider, document, options)
    return {
      proposals: report.proposals,
      notes: [...notes, ...report.notes],
      problems: report.problems,
      provider: {
        id: provider.id,
        label: provider.label,
        code: provider.code,
        codeVersion: provider.codeVersion,
      },
    }
  }

  /**
   * 用规范插件给出的提案回填 `DocumentMember.plasticHinge`（**一次可撤销编辑**）。
   *
   * 契约见 `StructAnalysisService.fillPlasticHinges`。顺序是刻意的：
   *
   *  1. 取**深副本**交给提供者——`propose` 承诺不改文档，但它是插件代码；
   *     传仓库内部快照（浅拷贝、数组共享）等于把"一个 bug 直接改坏命令栈里的文档"
   *     这条路径留着；
   *  2. `problems` 非空 → 抛出，**一条都不写**；
   *  3. 只处理 `unset` / `differs`；`consistent` 记进 `skipped`，不占用撤销步；
   *  4. 全部更新在**一次** `edit()` 里经 `store.updateMembers` 写入，命令栈只 +1。
   */
  fillPlasticHinges(
    providerId?: string,
    options?: FillPlasticHingesOptions,
  ): FillPlasticHingesResult {
    this.#assertNotRunning('回填塑性铰容量')
    const provider = this.#requireCapacityProvider(providerId)
    const store = this.#requireStore()

    // 深副本交给提供者：它是插件代码，改这份副本碰不到仓库。
    const document = structuredClone(store.snapshot())
    const report = this.#proposeWith(provider, document, options)
    // 回填所依据的构件定义仍取仓库快照（只读）：即使提供者违约改了自己的参数，
    // 也不会把改动带进写入内容。
    const current = store.snapshot()

    if (report.problems.length > 0) {
      throw new Error(
        `塑性铰容量提案不可用（${report.problems.length} 项问题，未写入任何容量）：\n` +
          report.problems.map((problem) => `- ${problem}`).join('\n') +
          '\n在坏数据上回填会把"文档里已有非法容量"这件事掩盖掉；请先修正上述问题。',
      )
    }

    const notes: string[] = [...report.notes]
    const skipped: PlasticHingeFillSkip[] = []
    const updates: { id: number; definition: Omit<DocumentMember, 'id'> }[] = []
    for (const proposal of report.proposals) {
      if (proposal.status === 'consistent') {
        skipped.push({
          memberId: proposal.memberId,
          reason:
            '两端容量已与规范值一致，不重复写入（避免产生一个"改了又没改"的撤销步）',
        })
        continue
      }
      const member = current.members.find((candidate) => candidate.id === proposal.memberId)
      if (member === undefined) {
        // 提案来自同一份快照，理论上不可达；真出现说明提供者返回了别处的 memberId。
        skipped.push({
          memberId: proposal.memberId,
          reason: '提案给出的 memberId 在当前文档里找不到对应构件，无法写入',
        })
        continue
      }
      if (proposal.status === 'differs' && proposal.existing !== undefined) {
        notes.push(describeCapacityOverwrite(proposal))
      }
      const { id: _id, ...definition } = member
      updates.push({
        id: member.id,
        definition: { ...definition, plasticHinge: hingeFromProposal(proposal, member) },
      })
    }

    if (updates.length === 0) {
      // 没有要写的东西就不占用撤销步，也不发编辑事件（文档确实没变）。
      return { filled: [], skipped, notes }
    }

    this.edit((editable) => {
      editable.updateMembers(updates)
    })
    return { filled: updates.map((update) => update.id), skipped, notes }
  }

  /**
   * 取提供者（只读路径）：没有登记 → note + undefined；指定未登记 → 抛出；
   * 登记多个却没指定 → note + undefined（不替用户挑规范）。
   */
  #providerForRead(
    providerId: string | undefined,
    notes: string[],
  ): PlasticHingeCapacityProvider | undefined {
    const registry = this.#deps.plasticHingeCapacities
    const providers = registry?.list() ?? []
    if (providers.length === 0) {
      notes.push(
        '没有装配任何塑性铰容量提供者（ctx.structPlasticHingeCapacities）：' +
          '因此给不出 M_pl 提案。请装配提供它的规范插件（如 @zhuoju36/bio-plugin-norm-cn）。',
      )
      return undefined
    }
    if (providerId !== undefined) return this.#requireCapacityProvider(providerId)
    if (providers.length === 1) return providers[0]
    notes.push(
      `登记了 ${providers.length} 个塑性铰容量提供者（${providers
        .map((provider) => JSON.stringify(provider.id))
        .join('、')}）：请用 providerId 指定用哪套规范；不会替你挑一个。`,
    )
    return undefined
  }

  /** 取提供者（写入路径）：任何取不到的情况都显式失败并列出可用 id。 */
  #requireCapacityProvider(providerId: string | undefined): PlasticHingeCapacityProvider {
    const registry = this.#deps.plasticHingeCapacities
    if (registry === undefined) {
      throw new Error(
        '本次装配没有提供塑性铰容量注册表（ctx.structPlasticHingeCapacities）：' +
          'fillPlasticHinges() 无处取提案。请通过 workbench 装配根装载，并装配一个' +
          '提供容量提案的规范插件（如 @zhuoju36/bio-plugin-norm-cn）。',
      )
    }
    const providers = registry.list()
    if (providerId !== undefined) {
      const found = registry.get(providerId)
      if (found !== undefined) return found
      const available =
        providers.length === 0
          ? '当前 profile 没有登记任何塑性铰容量提供者。'
          : `已登记的提供者：${providers.map(describeCapacityProvider).join('、')}。`
      throw new Error(
        `塑性铰容量提供者 ${JSON.stringify(providerId)} 未登记。${available}` +
          '请检查 id 是否拼错；若确实需要该提供者，请装配提供它的规范插件（如 @zhuoju36/bio-plugin-norm-cn）。',
      )
    }
    if (providers.length === 0) {
      throw new Error(
        '没有装配任何塑性铰容量提供者（ctx.structPlasticHingeCapacities）：' +
          'fillPlasticHinges() 没有可用的规范提案可写。请装配提供它的规范插件' +
          '（如 @zhuoju36/bio-plugin-norm-cn）；不会凭空写一个"看起来算过"的容量。',
      )
    }
    if (providers.length === 1) {
      const only = providers[0]
      if (only === undefined) {
        // providers.length === 1 时不可能；保留显式分支让"取不到"绝不静默。
        throw new Error('塑性铰容量注册表列出了 1 个提供者却取不到它：注册表实现异常。')
      }
      return only
    }
    throw new Error(
      `登记了 ${providers.length} 个塑性铰容量提供者（${providers
        .map((provider) => JSON.stringify(provider.id))
        .join('、')}）：请用 providerId 指定用哪套规范；不会替你挑一个。`,
    )
  }

  /**
   * 调提供者的 `propose`，把实现错误变成可诊断的异常。
   *
   * 提供者承诺纯函数、不抛业务异常；它真抛了只说明插件实现有 bug，不能把
   * 一个栈信息直接甩给用户，也不该让文档停在"改了一半"的状态（此时还没写）。
   */
  #proposeWith(
    provider: PlasticHingeCapacityProvider,
    document: ProjectDocument,
    options: { readonly gradeByMaterial?: Readonly<Record<number, string>> } | undefined,
  ): PlasticHingeCapacityReport {
    try {
      return provider.propose(document, {
        ...(options?.gradeByMaterial === undefined
          ? {}
          : { gradeByMaterial: options.gradeByMaterial }),
      })
    } catch (error) {
      throw new Error(
        `塑性铰容量提供者 ${JSON.stringify(provider.id)}（${provider.label}）在 propose 中抛错：` +
          `${describeError(error)}。提供者的契约是**纯函数、不抛业务异常**：` +
          '缺牌号 / 非钢 / 变截面都应写进 notes / problems 并照常返回。',
        { cause: error },
      )
    }
  }

  /**
   * 按 id 取生成器；未登记时给出可操作的错误。
   *
   * 与 `#requireLibrary` 同一口径：消息里列出已登记的 id 与"该装哪个插件"，
   * 而不是让调用方从"undefined 上没有 generate"去猜。
   */
  #requireCombinationGenerator(generatorId: string): CombinationGeneratorSpec {
    const registry = this.#deps.combinationGenerators
    if (registry === undefined) {
      throw new Error(
        '本次装配没有提供自动组合生成器注册表（ctx.structCombinationGenerators）：' +
          'generateCombinations() 无处取生成器。请通过 workbench 装配根装载，并装配一个' +
          '规范插件（如 @zhuoju36/bio-plugin-norm-cn）来登记生成器。',
      )
    }
    const spec = registry.get(generatorId)
    if (spec !== undefined) return spec

    const available = registry.list()
    const availableText =
      available.length === 0
        ? '当前 profile 没有登记任何组合生成器。'
        : `已登记的生成器：${available.map(describeGenerator).join('、')}。`
    throw new Error(
      `组合生成器 ${JSON.stringify(generatorId)} 未登记。${availableText}` +
        '请检查 id 是否拼错；若确实需要该生成器，请装配提供它的规范插件' +
        '（如 @zhuoju36/bio-plugin-norm-cn）。',
    )
  }

  /**
   * 按 id + 命名空间取库；不存在时给出可操作的错误。
   *
   * 错误里列出"已登记的同类库"与"该 id 属于另一个命名空间"两种线索：
   * 把 `importMaterial('gb-cn', …)` 里的库名拼错、或该 id 其实是截面库，
   * 是调用方最常撞的两类错误，消息应当直接指向修法。
   */
  #requireLibrary<K extends LibraryKind>(libraryId: string, kind: K): LibrarySpec<K> {
    const kindLabel = kind === 'material' ? '材料' : '截面'
    const library = this.#deps.libraries.get(libraryId, kind)
    if (library !== undefined) {
      // 断言说明：`get(id, kind)` 已按命名空间过滤，返回的库 kind 必为 K；
      // 但契约接口的 `get` 返回 `LibrarySpec`（条件类型对联合 K 会放宽），
      // 这里把运行时已经确定的事实还给类型系统，避免调用处再断言两次。
      return library as LibrarySpec<K>
    }

    const available = this.#deps.libraries.list(kind)
    const availableText =
      available.length === 0
        ? `当前 profile 没有登记任何${kindLabel}库；请装配提供该库的插件` +
          '（如 @zhuoju36/bio-plugin-library-cn）'
        : `已登记的${kindLabel}库：${available.map(describeLibrary).join('、')}`
    const otherKind: LibraryKind = kind === 'material' ? 'section' : 'material'
    const kindHint = this.#deps.libraries.has(libraryId, otherKind)
      ? `注意：${JSON.stringify(libraryId)} 是${otherKind === 'material' ? '材料' : '截面'}库，` +
        `请改用 ${otherKind === 'material' ? 'importMaterial' : 'importSection'}。`
      : ''

    throw new Error(
      `${kindLabel}库 ${JSON.stringify(libraryId)} 未登记。${kindHint}${availableText}。` +
        '请检查 libraryId 是否拼错，或装配提供该库的插件。',
    )
  }

  edit(mutate: (store: StructModelStore) => void): void {
    if (this.#pending !== undefined) {
      throw new Error(this.#runningMessage())
    }
    const store = this.#requireStore()

    try {
      mutate(store)
    } finally {
      // 即使 mutate 中途抛错，文档也可能已经改了一半：派生缓存必须作废，
      // 订阅方也必须收到通知，否则界面会继续显示基于旧文档的结果。
      this.#invalidateDerived()
      // 编辑生效后跑一次文档校验，把"改成了什么状态"随事件带出去。
      // 校验失败**不回滚**：编辑已经写进命令栈，回滚会让"编辑"不可预测，
      // 也可能与用户刚看到的中间状态对不上；撤销仍是一条命令的事。
      const issues = this.#collectIssues(store)
      this.#documentIssues = issues
      // 失效面直接取 store 的依赖图命名（member:12 / element:3 / result），
      // 不另造一套：撤销、增量重算与界面定位用的是同一批名字。
      //
      // `analysisBlocked` 原样带出打开时的判定：**编辑不会解除分析禁令**。
      // 消费方收到 false 的 error 已清空的 issues 时，仍必须看这个字段决定
      // 能不能求解——修好后要重新 open() 才恢复分析。
      this.#deps.emitDocumentChanged({
        invalidated: store.affected(),
        issues,
        analysisBlocked: this.#analysisBlocked,
      })
    }
  }

  /* ─────────────────────────── 编排管线 ─────────────────────────── */

  /**
   * 一次完整求解。
   *
   * 顺序是刻意的：**检查在派生之前、哈希在求解之前**。
   * 前者让"文档都不自洽"在进入昂贵计算前失败并一次列全；
   * 后者让 IR 无法规范化（如混入 `Map`）在真正开算前暴露——
   * 而不是算完拼 provenance 时才发现。
   */
  async #execute(
    store: StructModelStore,
    options: RunOptions,
    startedAt: number,
  ): Promise<AnalysisRun> {
    // ── 0. 分析禁令（editable 打开时有内容层 error） ────────────
    // 必须早于 `check()` 与 `store.derive()`：store 的 derive 会抛它自己的
    // "analysis-blocked"，但编排层知道**打开时**的完整 error 清单，能给出
    // "怎么修、修好后怎么恢复"的可操作消息；也避免"先跑到检查才失败"的部分状态。
    if (this.#analysisBlocked) throw this.#analysisBlockedError()

    // ── 1. 模型检查 ────────────────────────────────────────────
    // 只拦 error；warning（缺特化插件、旧约定版本）不阻断求解：
    // 那些是"可能不是你理解的那份"，不是"算不出来"。
    const documentReport = this.check()
    const documentErrors = documentReport.issues.filter(
      (issue) => issue.severity === 'error',
    )
    if (documentErrors.length > 0) {
      throw new Error(
        `文档存在问题，已停止求解（${documentErrors.length} 项 error）：\n` +
          documentErrors.map(formatIssue).join('\n') +
          '\n请先修正上述问题（可调用 check() 查看完整清单），再重新运行。',
      )
    }

    // ── 2. 派生 ────────────────────────────────────────────────
    let derived: DerivationResult
    try {
      derived = store.derive()
    } catch (error) {
      throw new Error(
        `派生失败，无法求解：${describeError(error)}`,
        { cause: error },
      )
    }
    this.#derived = derived
    this.#derivedDirty = false

    // ── 3. 校验 IR ─────────────────────────────────────────────
    // 不传单元类型注册表：类型能力由求解器自己声明（`supportedTypes` +
    // 适配层的 `checkTypeSupport`），编排层没有、也不该有第二份声明。
    // 这里管的是与类型无关的自洽性：悬空引用、重复 id、自由度越界、组合引用坏工况。
    const model = derived.model
    const modelReport = validateAnalysisModel(model)
    // warning 不阻断求解（例如"给线性模型配了模态数"这类无意义配置），
    // 只把 error 当作"模型算不了"。校验报告本身仍保留 warning 供 check() 展示。
    const modelErrors = modelReport.issues.filter((issue) => issue.severity !== 'warning')
    if (modelErrors.length > 0) {
      throw new Error(
        `派生出的分析模型不自洽（${modelErrors.length} 项），拒绝求解：\n` +
          modelErrors.map(formatIssue).join('\n'),
      )
    }

    // ── 3b. 分析类型 ───────────────────────────────────────────
    // 缺省 linear（旧 IR）。分派与"不要按工况叠加"由求解器执行；编排层只做
    // 一件求解器不该替它决定的事：模态 / 反应谱与 caseName 的语义冲突。
    // 模态不是"某工况的模态"、反应谱也不是"某工况的谱"（谱代表地面运动），
    // 静默忽略 caseName 会让调用方以为它生效了。
    const analysisType: AnalysisType = model.analysisType ?? 'linear'
    if (analysisType === 'modal' && options.caseName !== undefined) {
      throw new Error(
        `模态分析不按荷载工况求解，不能传 caseName=${JSON.stringify(options.caseName)}：` +
          '模态的质量来自材料密度，与施加了哪些荷载无关。请省略 caseName 后重新调用。',
      )
    }
    if (analysisType === 'response-spectrum' && options.caseName !== undefined) {
      throw new Error(
        `反应谱分析不按荷载工况求解，不能传 caseName=${JSON.stringify(options.caseName)}：` +
          '谱代表地面运动，与施加了哪些荷载 / 哪条工况无关。请省略 caseName 后重新调用。',
      )
    }

    // ── 4. 只解部分工况时的输入子集 ─────────────────────────────
    // 文档里带荷载组合是正常状态。只解某个工况时，把引用了未求解工况的组合
    // 交给求解器只会换来"组合引用了未求解的工况"的报错，等于逼用户先删组合；
    // 所以这里过滤掉它们，并**如实记进 AnalysisRun.skippedCombinations**（不静默丢）。
    //
    // 模态 / 屈曲 / 时程 / 几何非线性静力 / 弧长法 / P-Δ 根本**不按组合叠加**（见
    // NON_STACKING_ANALYSIS_TYPES）：它们的 `cases` 里不会出现组合，所以无论
    // 有没有 `caseName`，模型里的每条组合都必须记进 skippedCombinations。
    // 只在这一句里报告是不够的——漏报会让"组合少算了"表现成"结果完整"。
    //
    // 屈曲的 caseName 含义是"参考荷载工况"，时程 / 非线性 / 弧长法 / P-Δ 的 caseName
    // 含义是"选这一条工况"（非线性、弧长法与 P-Δ 的参考荷载只允许一个工况），
    // 过滤后正好只把它交给求解器。
    const solverInput = this.#solverInput(model, options.caseName, analysisType)

    // ── 5. 输入哈希 ────────────────────────────────────────────
    // 放在求解之前：算不出哈希就没有"结果绑定输入"的依据，
    // 那种情况下缓存结果等于制造一个无法判定的旧值。
    // 注意哈希的是**完整**派生 IR（结果相对文档的过期判定），不是下面过滤后的子集。
    let inputHash: string
    try {
      inputHash = hashAnalysisModel(model)
    } catch (error) {
      throw new Error(
        `分析模型无法计算 inputHash，拒绝求解：${describeError(error)}` +
          '（结果按 inputHash 绑定输入，算不出哈希就无法判断结果是否过期）',
        { cause: error },
      )
    }

    // ── 6. 选求解器 ────────────────────────────────────────────
    const pick = options.solverId === undefined
      ? this.#deps.solvers.pick(solverInput.model)
      : this.#deps.solvers.pick(solverInput.model, { preferredId: options.solverId })
    if (!pick.ok) {
      // 不静默换一个能算的：那会让"结果是谁算的"与调用方意图不一致。
      throw new Error(
        `无法选定求解器（${pick.reason}）：${pick.message}`,
      )
    }
    const solver = pick.solver

    // ── 7. 求解 ────────────────────────────────────────────────
    let result: SolveResult
    try {
      result = await solver.solve(
        solverInput.model,
        options.caseName === undefined ? undefined : { caseName: options.caseName },
      )
    } catch (error) {
      throw new Error(
        `求解失败（求解器 ${solver.solverId}）：${describeError(error)}`,
        { cause: error },
      )
    }

    // ── 7b. 非线性静力：稳定性诊断分三级处理 ────────────────────
    // 求解器按契约返回 `converged=false` 的结果（残差与迭代数有诊断价值），
    // 但编排层不能把它当成"算完了"缓存下来：载荷因子停在 0.6 的位移
    // 一旦被当成完整荷载下的解，比直接报错危险得多。
    //
    // 收敛之后还有第二种"能算但算错"：载荷控制下越过极限点，Newton 可能
    // 收敛到**跳跃后**的另一条平衡分支并返回 `converged=true`。这种位移/内力
    // 看起来完整，却不是该荷载下的静力解——必须与"未收敛"一样当作失败。
    // 只有"路径连续、但已过极限点"的峰后段可以返回，并带上 warnings。
    //
    // 组合叠加**不需要在这里判定**：非线性不是线性叠加问题，求解器只返回
    // 一条参考工况（同 modal / 时程），`cases` 里不会出现组合。
    const analysisWarnings: string[] = []
    if (analysisType === 'nonlinear-static') {
      const nonlinear = result.nonlinear
      if (nonlinear === undefined) {
        throw new Error(
          `分析类型是 nonlinear-static，但求解器 ${solver.solverId} 没有返回 nonlinear 字段：` +
            '求解器没有按契约返回增量 / 收敛信息，结果无法判定是否收敛，因此不缓存。',
        )
      }
      if (!nonlinear.converged) {
        // 取末步残差序列的最后一个值：几何非线性不收敛时，它最接近"卡在哪个量级"。
        const lastSeries = nonlinear.residualHistory.at(-1) ?? []
        const lastResidual = lastSeries.at(-1)
        throw new Error(
          '几何非线性静力未收敛，结果不可用：' +
            `载荷因子 ${nonlinear.loadFactor}（应达到 1），` +
            `Newton 迭代 ${nonlinear.iterations} 次、${nonlinear.loadSteps} 个载荷增量步，` +
            `末步残差 ${lastResidual === undefined ? '未知' : lastResidual.toExponential(3)}。` +
            '可能原因：载荷步数太少（增大 analysisOptions.nonlinear.loadSteps）、' +
            '容差过严、或结构在加载路径上发生失稳/机构化。' +
            '请调整参数或检查模型后重算——不会把未收敛的位移当成完整荷载下的解缓存。',
        )
      }
      if (nonlinear.snapThroughSuspected === true) {
        // 这是本任务要堵的最后一环：`converged=true` 不等于"结果可用"。
        // 与 `converged=false` 走同一条失败路径（抛错 → 不缓存 → 不发事件）。
        const kernelNote =
          nonlinear.instabilityWarning === undefined
            ? ''
            : `内核说明：${nonlinear.instabilityWarning} `
        throw new Error(
          '几何非线性静力的结果疑似落在跳跃后的分支，不是该荷载下的静力解：' +
            `内核检测到加载过程中切线刚度负主元增加（snapThroughSuspected=true），` +
            `载荷因子 ${nonlinear.loadFactor}、${nonlinear.loadSteps} 个载荷增量步。` +
            '载荷控制下给定荷载超过结构极限荷载时，主平衡路径上不存在解，' +
            'Newton 收敛到的可能是另一条平衡分支；此时的位移/内力/应力都不是该荷载下的' +
            '静力设计结果，不得用于云图、配筋或计算书。' +
            '可操作建议：① 改用位移控制（指定位移 / 支座沉降）跟踪完整加载路径；' +
            '② 先做线性特征值屈曲分析确认临界荷载，核对当前荷载是否超限；' +
            '③ 减小荷载到极限荷载以下后重算。' +
            kernelNote +
            '本次结果不会缓存，也不会发 result-changed。',
        )
      }
      if (nonlinear.snapThroughSuspected === undefined) {
        // 旧内核没有稳定性诊断。缺省 = 未知：不能静默当成安全，也不能猜 false。
        analysisWarnings.push(
          '当前内核不提供稳定性诊断，无法确认结果是否落在跳跃后分支：' +
            '求解器没有返回 snapThroughSuspected（旧内核产物）。' +
            '不能把这份结果当作"已确认稳定"；请升级内核，或改用位移控制 / 屈曲分析复核。',
        )
      } else if (nonlinear.instabilityDetected === undefined) {
        // **部分未知**：`snapThroughSuspected === false` 只说明"加载中没换支"，
        // 要判断"是否越过极限点"还得看 `instabilityDetected`（切线刚度是否出现
        // 负主元）。缺这一项 = 未知，不能因为前一项是 false 就静默当成"没越过
        // 极限点"——那正好把峰后段当成弹性段交出去。
        analysisWarnings.push(
          '内核只提供了部分稳定性诊断，无法确认是否越过极限点：' +
            '求解器返回了 snapThroughSuspected=false（加载路径未换支），' +
            '但没有返回 instabilityDetected（切线刚度是否出现负主元）。' +
            '不能把这份结果当作"未越过极限点 / 仍在线性段"；' +
            '请升级内核，或改用位移控制 / 屈曲分析复核承载力与稳定性。',
        )
      } else if (nonlinear.instabilityDetected === true) {
        // 路径连续、没有换支（位移控制越过极限点后的峰后段）：结果可以返回，
        // 但必须告诉用户"这已经是峰后（软化/不稳定）构形"。
        analysisWarnings.push(
          '已越过极限点，当前为峰后段：加载路径连续、未换支' +
            '（snapThroughSuspected=false），但切线刚度在加载过程中出现负主元，' +
            '位移/内力对应峰后（软化/不稳定）构形；用于设计前应复核承载力与稳定性，' +
            '必要时改用位移控制确认完整路径。',
        )
      }
      if (nonlinear.instabilityWarning !== undefined) {
        analysisWarnings.push(nonlinear.instabilityWarning)
      }
    }

    // ── 7c. P-Δ：不收敛当作失败，近临界返回结果 + 警告 ──────────
    // 与非线性同一立场：`converged=false` 的位移只是"最后一轮值"，不是平衡解。
    // 一旦被缓存成"这份荷载下的二阶解"，用户看到的就是一份完整却错误的结果。
    //
    // `nearCritical=true` 与不收敛不同：结果仍然收敛，但位移放大已逼近
    // `1/(1−P/Pcr)` 的渐近段（内核在 `P/Pcr ≳ 0.6`、负主元或放大突然增大时置位），
    // 精度不足以做设计。此时**返回结果并带警告**，让用户能查看放大后的位移、
    // 同时被明确要求做屈曲分析确认临界荷载。
    if (analysisType === 'p-delta') {
      const pDelta = result.pDelta
      if (pDelta === undefined) {
        throw new Error(
          `分析类型是 p-delta，但求解器 ${solver.solverId} 没有返回 pDelta 字段：` +
            '求解器没有按契约返回迭代 / 收敛信息，结果无法判定是否收敛，因此不缓存。',
        )
      }
      if (!pDelta.converged) {
        // 末轮相对位移变化是"卡在哪一轮"的直接证据；缺失时如实写"未知"。
        const lastChange = pDelta.iterationHistory?.at(-1)
        throw new Error(
          'P-Δ（二阶）分析未收敛，结果不可用：' +
            `几何刚度回代 ${pDelta.iterations} 轮，` +
            `末轮相对位移变化 ${lastChange === undefined ? '未知' : lastChange.toExponential(3)}，` +
            `nearCritical=${String(pDelta.nearCritical)}。` +
            '可能原因：① 迭代上限太小（增大 analysisOptions.pDelta.maxIter）；' +
            '② 容差过严（检查 analysisOptions.pDelta.tolerance）；' +
            '③ 结构接近或越过临界荷载（P/Pcr → 1），切线刚度不再正定。' +
            '建议先做线性特征值屈曲分析确认临界荷载；若已接近临界，' +
            '降低轴压或增大截面后重算，或改用 nonlinear-static 做大位移分析。' +
            '不会把未收敛的位移当成该荷载下的二阶解缓存。',
        )
      }
      if (pDelta.nearCritical) {
        analysisWarnings.push(
          '位移放大接近临界，结果精度不足，建议做屈曲分析确认临界荷载。' +
            `（P-Δ 迭代 ${pDelta.iterations} 轮收敛，但内核判定 nearCritical=true；` +
            '此结果不得直接用于设计，应降低轴压或增大截面后重算，' +
            '必要时改用 nonlinear-static 做大位移分析。）',
        )
      }
    }

    // ── 7d. 弧长法：不完整路径当失败，越过极限点返回 + 警告 ─────
    // 与非线性/P-Δ 同一立场，但判定对象是**路径**而不是终态：
    //  - `converged=false`：某步折半重试仍不收敛，路径在极限点附近断了。已收敛的
    //    路径点有诊断价值，但末态不是"完整路径的终点"，缓存它会让用户以为
    //    已经走完了请求的步数；
    //  - `limitPointDetected=true`：路径越过载荷极限点，末态落在峰后/远分支上，
    //    **不是设计荷载下的静力解**。它不能抛错——越过极限点恰恰是弧长法要回答的
    //    问题（极限荷载、后屈曲路径）；但必须 warning，否则用户会把峰后构形
    //    当成正常静力结果。
    if (analysisType === 'arc-length') {
      const arcLength = result.arcLength
      if (arcLength === undefined) {
        throw new Error(
          `分析类型是 arc-length，但求解器 ${solver.solverId} 没有返回 arcLength 字段：` +
            '求解器没有按契约返回路径 / 收敛信息，结果无法判定是否走完请求的步数，因此不缓存。',
        )
      }
      const finalLoadFactor = arcLength.path.at(-1)?.loadFactor
      if (!arcLength.converged) {
        throw new Error(
          '弧长法分析未走完请求的增量步数，末态不完整、结果不可用：' +
            `已完成 ${arcLength.steps} 步，末态载荷因子 ` +
            `${finalLoadFactor === undefined ? '未知' : String(finalLoadFactor)}。` +
            '可能原因：① 最大步数太小（增大 analysisOptions.arcLength.maxSteps）；' +
            '② 每步迭代上限太小 / 容差过严（检查 maxIter / tolerance）；' +
            '③ 首步载荷因子或弧长半径不合适（调整 psi，经验值 0.05–0.2）；' +
            '④ 结构在加载路径上机构化或切线刚度奇异。' +
            '已收敛的路径点仍有诊断价值，但不会把半条路径的末态当成完整结果缓存。',
        )
      }
      if (arcLength.limitPointDetected === true) {
        const limit = arcLength.limitPoint
        analysisWarnings.push(
          '路径越过极限点，末态不是设计荷载下的静力解：' +
            (limit === undefined
              ? ''
              : `首个载荷极限点 λ=${String(limit.loadFactor)}、位移范数 ${String(limit.displacementNorm)}；`) +
            `末态载荷因子 ${finalLoadFactor === undefined ? '未知' : String(finalLoadFactor)}。` +
            '极限荷载 = 极限点 λ × 参考工况荷载；末态落在峰后/远分支上，' +
            '只能用于观察后屈曲路径，**不得**作为设计荷载下的位移/内力/应力依据。' +
            '要得到设计荷载下的静力解，请在极限荷载以下用 linear / nonlinear-static 复核。',
        )
      }
    }

    // ── 7e. 反应谱：缺结果当失败，截断不足只 warning ──────────────
    // 与 modal 同一立场：求解器必须按契约返回 responseSpectrum，否则结果无法解释
    // （`cases` 为空，调用方会看到"算完了但什么都没有"）。
    //
    // 累计质量参与比不足目标**不抛错**："阶数不够"是精度问题，不是求解失败；
    // 但必须把求解器给的 warning 带到编排层结果（`AnalysisRun.warnings`），
    // 否则界面/工具只看到一组位移，不知道它没覆盖到 90% 的模态质量。
    if (analysisType === 'response-spectrum') {
      const spectrum = result.responseSpectrum
      if (spectrum === undefined) {
        throw new Error(
          `分析类型是 response-spectrum，但求解器 ${solver.solverId} 没有返回 responseSpectrum 字段：` +
            '求解器没有按契约返回谱组合结果，因此不缓存。',
        )
      }
      for (const warning of spectrum.warnings) analysisWarnings.push(warning)
      // 编排层**自己也核对一遍**"阶数够不够"，不把这条判定完全托付给求解器：
      // 第三方求解器可能只返回结果、不返回 warning，而"用了多少阶 / 目标多少"
      // 在结果里已经有了。求解器已给出参与比相关警告时不重复（避免同一件事报两遍）。
      const belowTarget = spectrum.byDirection.filter(
        (direction) => !(direction.massRatio >= spectrum.targetMassRatio),
      )
      const solverAlreadyWarned = spectrum.warnings.some((warning) =>
        warning.includes('参与比'),
      )
      if (belowTarget.length > 0 && !solverAlreadyWarned) {
        const detail = belowTarget
          .map(
            (direction) =>
              `${['X', 'Y', 'Z'][direction.dir] ?? String(direction.dir)} 向 ${direction.massRatio}`,
          )
          .join('、')
        analysisWarnings.push(
          `累计质量参与比未达目标 ${spectrum.targetMassRatio}（${detail}）：` +
            '模态阶数不够会让响应偏小，结果仍返回但只能作为参考。' +
            '请增大 analysisOptions.numModes / responseSpectrum.maxModes 后重算。',
        )
      }
    }

    // ── 8. 缓存 + 通知 ─────────────────────────────────────────
    const finishedAt = this.#now()
    const run: AnalysisRun = {
      solverId: solver.solverId,
      inputHash,
      // 与结果同源：结果数组是按自由度扁平排列的，没有 dofs 就无法把分量
      // 归成平动/转动（m/rad、N/N·m 是不同量纲，不能混着报）。
      dofs: model.dofs,
      // 分析类型与 dofs 同源：工具表据此决定摘要形状（频率 / 屈曲因子 / 位移）。
      analysisType,
      derivedFingerprint: derived.fingerprint,
      result,
      elapsedMs: finishedAt - startedAt,
      // 与 elapsedMs 用同一时刻，避免两个时间相差一毫秒而让"算完了"与"耗时"对不上。
      ranAt: new Date(finishedAt).toISOString(),
      // 记录了 caseName 才分得清"完整求解"与"只解了某个工况但没有组合可跳过"——
      // 后者的字段集合否则与完整求解完全一致，界面无法如实标注。
      ...(options.caseName === undefined ? {} : { caseName: options.caseName }),
      // 完整求解时字段**缺省**（不是空数组）：'没有跳过任何东西'与
      // '跳过了但列表为空'是两件事。
      ...(solverInput.skippedCombinations.length > 0
        ? { skippedCombinations: solverInput.skippedCombinations }
        : {}),
      // 结果可用但力学前提被突破时如实带出（缺省 = 没有警告，不是空数组）。
      ...(analysisWarnings.length > 0 ? { warnings: analysisWarnings } : {}),
    }

    // 本次求解已经覆盖到当前文档，纵向失效标记可以清了；
    // 下一次编辑的 `document-changed` 才能只报本轮的新影响面。
    store.clearInvalidation()
    this.#lastRun = run
    // 先缓存再通知：订阅方在事件里调用 result() 时不应看到 undefined。
    this.#deps.emitResultChanged(run)
    return run
  }

  /* ─────────────────────────── 内部工具 ─────────────────────────── */

  #requireStore(): StructModelStore {
    if (this.#store === undefined) {
      throw new Error(
        '还没有打开文档：请先调用 open(document) 打开一份 ProjectDocument，再执行检查 / 编辑 / 求解。',
      )
    }
    return this.#store
  }

  /**
   * 一次文档校验，只取问题清单。
   *
   * `open` / `edit` 用它给事件与 `documentIssues()` 提供**同一份**结果；
   * `check()` 仍走完整报告，因为那里还要 `ok`。校验器契约上不抛异常，
   * 但这条路径在 `edit()` 的 `finally` 里，真抛了会盖掉 mutate 的原始错误——
   * 所以这里兜住并把"校验器自己坏了"折叠成一条可操作的问题，而不是让编辑看起来失败。
   */
  #collectIssues(store: StructModelStore): readonly DocumentIssue[] {
    try {
      return validateProjectDocument(store.snapshot(), {
        specializations: this.#specializations,
      }).issues
    } catch (error) {
      // 走到这里说明 validateProjectDocument 违反了自己的"不抛异常"契约。
      // 不静默当成"文档没问题"：那会让损坏的校验器伪装成自洽文档。
      return [
        {
          code: 'document-validation-failed',
          message:
            `文档校验器自身抛错，本次无法判断文档是否自洽：${describeError(error)}；` +
            '这是程序缺陷（校验器承诺不抛异常），请记录并报告。',
          severity: 'error',
        },
      ]
    }
  }

  /** 当前文档派生的结果；缓存有效时直接返回。 */
  #currentDerived(): DerivationResult {
    const store = this.#requireStore()
    // 防御性守卫：正常路径已在 `#execute` / `runChecks` 提前拒绝；
    // 走到这里说明有新的调用方绕过了那两处，给出与它们同一条可操作消息，
    // 而不是把 store 的 "analysis-blocked:" 更底层的文案漏出去。
    if (this.#analysisBlocked) throw this.#analysisBlockedError()
    if (!this.#derivedDirty && this.#derived !== undefined) return this.#derived
    const derived = store.derive()
    this.#derived = derived
    this.#derivedDirty = false
    return derived
  }

  /**
   * 当前文档对应的输入哈希；算不出来时返回 `undefined`。
   *
   * `result()` / `stale` 是**查询**，不能因为"当前文档坏到派生不了"就抛异常：
   * 界面上它只该表现为"结果过期、不显示"。
   */
  #currentInputHash(): string | undefined {
    if (this.#store === undefined) return undefined
    // 分析禁令下没有"能证明仍有效"的输入哈希；`result()` / `stale` 的语义是
    // "没有结果 / 没有过期"，不是异常。
    if (this.#analysisBlocked) return undefined
    try {
      return hashAnalysisModel(this.#currentDerived().model)
    } catch {
      return undefined
    }
  }

  /**
   * `analysisBlocked` 时分析入口的拒绝消息。
   *
   * 与通用"文档存在问题"的区别：这里明确说清 ①这是**打开时**就有的问题、
   * ②完整清单（code + message）③修好后要**重新打开**才恢复分析。
   * 错误清单取打开时那份（`#openIssues`），不重新校验——否则消息里会出现
   * "编辑后已经修好"的第二套结论，而分析禁令并没有因此解除。
   */
  #analysisBlockedError(): Error {
    const errors = this.#openIssues.filter((issue) => issue.severity === 'error')
    return new Error(
      `这份文档目前只能编辑（打开时有 ${errors.length} 项 error），修好后再分析：\n` +
        errors.map(formatIssue).join('\n') +
        '\n修好后请重新 open(document, { mode: \'editable\' }) 重新校验；' +
        '编辑本身不会解除分析禁令（分析能力只在打开那一刻判定）。',
    )
  }

  /**
   * 构造交给求解器的输入。
   *
   * 规则按分析类型分两类（**判定只在这里做一次**，别处不要重复推断）：
   *
   *  - **按组合叠加的类型**（线性静力）：
   *    - 未给 `caseName`：原样返回完整 IR，不做任何复制（完整求解行为不变）；
   *    - 给了 `caseName`：只保留该工况，并**滤掉**引用了其他工况的组合——
   *      它们交出去只会让求解器报"组合引用了未求解的工况"，等于逼用户先删组合。
   *      滤掉的组合连原因一起返回，由调用方写进 `AnalysisRun.skippedCombinations`。
   *  - **不按组合叠加的类型**（{@link NON_STACKING_ANALYSIS_TYPES}，含 arc-length / p-delta）：
   *    组合一律不交给求解器，**无论是否给 `caseName`**；模型里的每条组合都带
   *    {@link NON_STACKING_COMBINATION_REASON} 记进 `skippedCombinations`。
   *    这类分析的结果里本来就不会出现组合，不报告就等于"组合静默消失"。
   *
   * `inputHash` 仍然按**完整 IR** 算（见 `#execute`），所以这里的过滤不会影响
   * "结果相对文档是否过期"的判定。
   *
   * @param analysisType 本次求解的分析类型（调用方已归一化：缺省即 linear）。
   * @throws `caseName` 不存在时抛出，消息列出可用工况——比等内核报"找不到工况"更早、更可操作。
   */
  #solverInput(
    model: AnalysisModel,
    caseName: string | undefined,
    analysisType: AnalysisType,
  ): SolverInput {
    const combinations = model.combinations ?? []
    const nonStacking = NON_STACKING_ANALYSIS_TYPES.includes(analysisType)
    // 不叠加的组合：先全部记成"分析类型不叠加"，再按 caseName 分支补充工况过滤。
    const skippedCombinations: SkippedCombination[] = nonStacking
      ? combinations.map((combination) => ({
          name: combination.name,
          reason: NON_STACKING_COMBINATION_REASON,
        }))
      : []

    if (caseName === undefined) {
      if (!nonStacking) return { model, skippedCombinations }
      // 组合对这些分析类型没有作用，摘掉它们再交给求解器：
      // 保留在输入里只会让"实际算了什么"更难核对（求解器反正会忽略）。
      return {
        model: {
          ...model,
          ...(model.combinations === undefined ? {} : { combinations: [] }),
        },
        skippedCombinations,
      }
    }

    const loadCases = model.loadCases ?? []
    const requested = loadCases.find((loadCase) => loadCase.name === caseName)
    if (requested === undefined) {
      const available = loadCases.map((loadCase) => JSON.stringify(loadCase.name))
      const detail =
        available.length === 0
          ? '当前模型没有任何荷载工况；请先添加工况，或省略 caseName 解全部工况。'
          : `当前模型有 ${available.length} 个工况：${available.join('、')}；` +
            '请检查工况名是否拼错，或省略 caseName 解全部工况。'
      throw new Error(`工况 ${JSON.stringify(caseName)} 不存在，无法只解该工况。${detail}`)
    }

    const keptCombinations: LoadCombination[] = []
    if (!nonStacking) {
      for (const combination of combinations) {
        const unsolved = Object.keys(combination.factors).filter((name) => name !== caseName)
        if (unsolved.length === 0) {
          keptCombinations.push(combination)
          continue
        }
        skippedCombinations.push({
          name: combination.name,
          reason: `引用了未求解的工况：${unsolved.join('、')}`,
        })
      }
    }

    return {
      model: {
        ...model,
        // 只把要解的工况交给求解器：其余工况与本次输入无关，
        // 带着它们会让"实际算了什么"变得难以核对。
        loadCases: [requested],
        ...(model.combinations === undefined ? {} : { combinations: keptCombinations }),
      },
      skippedCombinations,
    }
  }

  #invalidateDerived(): void {
    this.#derived = undefined
    this.#derivedDirty = true
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now()
  }

  #runningElapsed(): number {
    return Math.max(0, this.#now() - this.#runningSince)
  }

  /**
   * 运行中所有写入口的拒绝文案。
   *
   * 只承诺**现在真的能做的事**："等它结束"。当前没有 `cancel()`——
   * 求解期间是同步的 WASM 调用，无法中途中断，一句指向不存在操作的提示
   * 比不提示更糟。
   *
   * 解除条件：求解改由可中断的 Worker 承载（或内核提供中断 API）后，
   * 再补 `cancel()`、把文案改成"或取消"，并把被取消的结果标记为未缓存。
   */
  #runningMessage(): string {
    return `正在计算（已 ${this.#runningElapsed()} ms），请等它结束`
  }

  #assertNotRunning(action: string): void {
    if (this.#pending === undefined) return
    throw new Error(
      `${action}被拒绝：${this.#runningMessage()}。` +
        '运行期间文档必须保持不变，否则本次结果对应的是哪一版输入就不可判定。',
    )
  }
}

/** 错误转一行文本：`String(error)` 对 `{ toString: () => '' }` 之类的值会给出空串。 */
function describeError(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法格式化的错误>'
  }
}

/**
 * 定义来源是否就是这条库条目。
 *
 * 只比 `libraryId` / `entryId`，**不比 `libraryVersion`**：库升级但物理量没变时
 * 再次导入应当复用已有实体，而不是因为版本号变了就多造一条重复定义。
 * 版本号仍留在已有实体的 `origin` 里，回答"它当年从哪一版库来"。
 */
function isFromLibraryEntry(
  origin: DefinitionOrigin | undefined,
  libraryId: string,
  entryId: string,
): boolean {
  return (
    origin !== undefined &&
    origin.kind === 'library' &&
    origin.libraryId === libraryId &&
    origin.entryId === entryId
  )
}

/** 库的可读描述：`"gb-cn"（GB 常用材料 2024-11）`。 */
function describeLibrary(library: LibrarySpec): string {
  return `${JSON.stringify(library.id)}（${library.label} ${library.version}）`
}

/** 生成器的可读描述：`"gb50068-auto"（GB 50068 自动组合，GB 50068-2018）`。 */
function describeGenerator(spec: CombinationGeneratorSpec): string {
  return `${JSON.stringify(spec.id)}（${spec.label}，${spec.code}）`
}

/** 容量提供者的可读描述：`"gb50017-2017.plastic-hinge-capacity"（…，GB 50017-2017）`。 */
function describeCapacityProvider(provider: PlasticHingeCapacityProvider): string {
  return `${JSON.stringify(provider.id)}（${provider.label}，${provider.code}）`
}

/**
 * 由提案构造文档层铰：**保留原有的 `alpha`**。
 *
 * 回填的是容量，不是硬化比：用户调过的 `alpha`（屈服后刚度比）是一个独立的设计
 * 选择，覆盖掉了会让"回填容量"顺手改掉材料非线性行为。`alpha` 不是有限数时
 * 不复制——那种值本来就该由校验器报错，而不是被回填悄悄"修好"。
 */
function hingeFromProposal(
  proposal: PlasticHingeCapacityProposal,
  member: DocumentMember,
): DocumentPlasticHinge {
  const alpha = member.plasticHinge?.alpha
  return {
    i: { my: proposal.capacity.myI, mz: proposal.capacity.mzI },
    j: { my: proposal.capacity.myJ, mz: proposal.capacity.mzJ },
    ...(typeof alpha === 'number' && Number.isFinite(alpha) ? { alpha } : {}),
  }
}

/** 已有容量被覆盖的"旧值 → 新值"说明（写进 `notes`，界面/计算书直接可读）。 */
function describeCapacityOverwrite(proposal: PlasticHingeCapacityProposal): string {
  const existing = proposal.existing
  const capacity = proposal.capacity
  const parts: string[] = []
  if (existing?.myI !== undefined && existing.mzI !== undefined) {
    parts.push(
      `i 端 my ${formatNewtonMeters(existing.myI)} → ${formatNewtonMeters(capacity.myI)}、` +
        `mz ${formatNewtonMeters(existing.mzI)} → ${formatNewtonMeters(capacity.mzI)}`,
    )
  }
  if (existing?.myJ !== undefined && existing.mzJ !== undefined) {
    parts.push(
      `j 端 my ${formatNewtonMeters(existing.myJ)} → ${formatNewtonMeters(capacity.myJ)}、` +
        `mz ${formatNewtonMeters(existing.mzJ)} → ${formatNewtonMeters(capacity.mzJ)}`,
    )
  }
  return (
    `构件 ${proposal.memberId}（${proposal.memberName || '未命名'}）已有容量被覆盖：` +
    `${parts.join('；')}（N·m；规范 ${proposal.grade}）`
  )
}

/** 容量显示：去掉浮点尾巴，与计算书对得上（不做 toPrecision(6) 那种截断）。 */
function formatNewtonMeters(value: number): string {
  return String(Number(value.toPrecision(10)))
}

/** 条目不存在的错误；把可用条目列出来，调用方不用翻库源码猜 id。 */
function unknownEntryError(
  kindLabel: '材料' | '截面',
  library: LibrarySpec,
  entryId: string,
): Error {
  const ids = library.list().map((entry) => entry.entryId)
  // 型钢表动辄几百条，错误消息不能把整个表倒出来；截断并说明总数。
  const MAX_SHOWN = 20
  const shown = ids.slice(0, MAX_SHOWN).join('、')
  const listText =
    ids.length === 0
      ? '（该库没有任何条目）'
      : ids.length > MAX_SHOWN
        ? `${shown} 等 ${ids.length} 个`
        : `${shown}（共 ${ids.length} 个）`

  return new Error(
    `${kindLabel}库 ${describeLibrary(library)} 没有条目 ${JSON.stringify(entryId)}；` +
      `可用条目：${listText}。请检查 entryId 是否拼错。`,
  )
}

/**
 * 一条问题一行：稳定错误码 + subject（构件/截面 id）+ 可操作文案。
 *
 * 文档问题与 IR 问题的形状在 `code/message/subject` 上是一致的，合并成一个函数，
 * 免得两份实现慢慢长出不同的排版（错误消息也是给人读的界面）。
 */
function formatIssue(issue: {
  readonly code: string
  readonly message: string
  readonly subject?: string | number
}): string {
  const subject = issue.subject === undefined ? '' : `（${String(issue.subject)}）`
  return `- [${issue.code}]${subject} ${issue.message}`
}
