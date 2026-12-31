import {
  buildCaseGraphFrom,
  caseAnalysisType,
  hashAnalysisModel,
  hashCaseAnalysisModel,
  invalidateDependents,
  hashStagedAnalysis,
  firstOutcomeOfKind,
  primaryAnalysisTypeOf,
  staticResultOf,
  runChecks as evaluateChecks,
  validateAnalysisModel,
  validateCombinationGeneration,
  validateDocumentForOpen,
  validateForAnalysis,
  materialFromLibrary,
  sectionFromLibrary,
  sameMaterialPhysics,
  sameSectionDefinition,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisCase,
  AnalysisModel,
  AnalysisType,
  CheckContext,
  CheckRegistry,
  CheckResult,
  CheckSpec,
  CombinationGeneration,
  CombinationGeneratorRegistry,
  CombinationGeneratorSpec,
  CombinationResultField,
  DefinitionOrigin,
  DocumentIssue,
  DocumentMemberV8,
  DocumentPlasticHinge,
  DocumentLoadCombination,
  DocumentValidationReport,
  ElementEndForceBasis,
  ElementLocalEndForces,
  LibraryKind,
  LibraryRegistry,
  LibrarySpec,
  MetricRegistry,
  MetricResult,
  CaseOutcome,
  CaseResult,
  EnvelopeCaseResult,
  ProjectDocument,
  ProjectDocumentV8,
  SolveResult,
  StructSolverRegistry,
  StructSolverService,
  StructSpecializationRegistry,
  ValidationIssue,
} from '@building-in-one/bio-struct-analysis'
import { StructModelStore, generateFrame } from '@building-in-one/bio-struct-model'
import type {
  DerivationResult,
  DerivedStage,
  FrameGenerationOptions,
  FrameGenerationReport,
  MemberV8Patch,
} from '@building-in-one/bio-struct-model'

import { createLoadsRequestApi } from './loads.ts'
import { combinationsExpectedOf, recomputeRunCombinations } from './result-combinations.ts'
import { mergeRunsDetailed } from './result-merge.ts'
import { annotateRun, summarizeRun } from './run-summary.ts'
import type {
  AnalysisRun,
  StructLoadsRequestApi,
  CombinationGenerationResult,
  CombinationSkip,
  CombinationRecomputeResult,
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
  RunSummary,
  RunStagedOptions,
  SkippedCombination,
  SolveLogEntry,
  SolveLogSink,
  StagedAnalysisRun,
  StagedStageQuantities,
  StagedStageResult,
  StructAnalysisService,
  StructDocumentChangedPayload,
  ValidationCacheStats,
  ValidationCacheTierStats,
} from './services.ts'
import { VALIDATION_CACHE_ENTRIES } from './services.ts'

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
 * 与派生出的完整 IR 有两处区别：
 *
 *  - 只解某个工况时，引用未求解工况的组合会从求解输入里滤掉（避免求解器报
 *    "组合引用了未求解的工况"）；按需模式下这些跳过不写进 `AnalysisRun`；
 *  - **不可按组合叠加的分析类型**（{@link NON_STACKING_ANALYSIS_TYPES}）：
 *    组合一律不交给求解器——不管有没有给 `caseName`，并写进
 *    `AnalysisRun.skippedCombinations` 如实记录。
 *
 * 可按组合叠加的静力类型通过 `includeCombinations: false` 只产工况；组合由
 * 查看/验算入口按需合成。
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
 *  - `response-spectrum`：**没有荷载工况**。谱代表地面运动，不是荷载工况；但
 *    ADR-0075 起允许 RSA 参与 `linear-add` 组合（由静态 S 与 RSA 幅值 R 形成
 *    逐分量 min/max 包络），所以它**不**在这里被摘掉组合；被引用时交给编排层
 *    按 kind 处理（其它 kind 由编排层显式拒绝）。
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
]

/** 组合因为"分析类型不叠加"被跳过时的统一原因（记录给界面 / 工具表）。 */
const NON_STACKING_COMBINATION_REASON =
  '该分析类型不按荷载组合叠加（模态/屈曲用参考工况、时程用单条工况、' +
  '非线性/弧长法/P-Δ 用参考荷载或整条路径，不能按组合系数叠加）'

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
/** 分析类型的中文名（只用于求解日志的 message；scope 仍是稳定英文 id）。 */
function analysisTypeLabel(type: AnalysisType | undefined): string {
  switch (type) {
    case 'modal':
      return '模态'
    case 'buckling':
      return '屈曲'
    case 'time-history':
      return '时程'
    case 'nonlinear-static':
      return '非线性静力'
    case 'p-delta':
      return 'P-Δ'
    case 'arc-length':
      return '弧长法'
    case 'response-spectrum':
      return '反应谱'
    case 'linear':
      return '线性静力'
    default:
      return '未知类型'
  }
}

/**
 * 让主结果槽保持"只含工况"：组合按需派生，不随结果缓存/状态快照携带。
 *
 * 旧结果（显式 `recomputeCombinations()`、历史 eager 文件、外部 worker）可能
 * 已经带整批组合；合并进主结果前按当前模型裁剪掉，同时清掉它们对应的
 * `combination-skipped` 诊断与 `skippedCombinations`。可按组合叠加的静力结果
 * 标 `combinationsDeferred = true`；模态 / 屈曲 / 时程 / 非线性 / P-Δ / 弧长法
 * 保持原来的 skippedCombinations 语义，不标按需。
 */
function deferCombinationsForLazy(run: AnalysisRun, model: AnalysisModel): AnalysisRun {
  const analysisType = run.analysisType ?? primaryAnalysisTypeOf(model)
  if (analysisType !== undefined && NON_STACKING_ANALYSIS_TYPES.includes(analysisType)) {
    return run
  }
  const stripped = recomputeRunCombinations(run, { ...model, combinations: [] }).run
  if (stripped.combinationsDeferred === true) return stripped
  return { ...stripped, combinationsDeferred: true }
}

/**
 * 校验并归一 `RunOptions` 的工况范围（参数形状；名字是否存在要等派生后）。
 *
 * 单工况 `caseName` 与批量 `caseNames` 互斥。批量允许多个工况，但要求非空、
 * 每项都是非空字符串且不重复；顺序按调用方给定（UI 使用文档顺序）。空数组
 * 必须显式报错，不能被当成"全部"或"一个都不算"。
 */
function normalizeRunCaseSelection(options: RunOptions): {
  readonly caseName?: string
  readonly caseNames?: readonly string[]
  readonly selected: readonly string[] | undefined
} {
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
    const names = [...options.caseNames]
    return { caseNames: names, selected: names }
  }
  if (options.caseName !== undefined) {
    return { caseName: options.caseName, selected: [options.caseName] }
  }
  return { selected: undefined }
}

/**
 * 工况 → 求解能力类型；畸形 spec 返回 `undefined`（IR 校验会报，这里不抛）。
 */
function caseAnalysisTypeOfCase(loadCase: AnalysisCase): AnalysisType | undefined {
  try {
    return caseAnalysisType(loadCase)
  } catch {
    return undefined
  }
}

/**
 * 安全地写一条求解日志。
 *
 * 观测回调**不得影响求解**：回调抛错（例如流式端点的 socket 已断）在这里被
 * 吞掉。为什么不把错误冒泡给调用方——一次已经算出结果的求解，不应该因为
 * "日志转发失败"变成失败（那会诱导用户重算）。
 */
function emitSolveLog(
  sink: SolveLogSink | undefined,
  now: () => number,
  level: SolveLogEntry['level'],
  scope: string,
  message: string,
): void {
  if (sink === undefined) return
  try {
    sink({ at: new Date(now()).toISOString(), level, scope, message })
  } catch {
    // 观测层失败不影响求解结论（见本函数 JSDoc）。
  }
}

/**
 * 文档校验缓存条目。
 *
 * 键是 **revision + 特化注册表指纹**，不是单纯 revision：
 * `validateProjectDocument` 的结果依赖"装了哪些特化"，而注册表是**活表**——
 * 后装载 / 注销一个特化插件不会改变 revision，但结论会变。只按 revision
 * 缓存会让 `check()` 看不见后装的特化，破坏"表是活的，不是快照"的既有契约
 * （见 `plugin.test.ts` 的后装载用例）。指纹只拼接 id 与分组 kind，
 * 与校验器实际读取的注册表信息同口径，代价是每次按几十个字符串比较。
 */
interface DocumentValidationEntry {
  readonly revision: number
  /** {@link StructWorkbench.#specializationSignature} 的输出。 */
  readonly specializations: string
  /** `true` = 编辑快速校验（跳过导荷几何预检）；`false` = 完整校验（ADR-0097）。 */
  readonly deferLoadTransferGeometry: boolean
  readonly report: DocumentValidationReport
}

/**
 * IR 校验缓存条目。
 *
 * 只按 revision 做键：派生是纯函数 `(doc) => IR`，同一 revision 的 IR 与
 * 特化注册表无关（特化不参与派生，ADR-0017），所以不需要第二个维度。
 */
interface AnalysisValidationEntry {
  readonly revision: number
  readonly issues: readonly ValidationIssue[]
}

/**
 * 顶层文档字段里**只影响荷载 / 求解、不影响 3D 几何**的部分。
 *
 * `document-changed` 的 `geometryChanged` 用“除这些字段外的顶层引用是否变化”
 * 来判断。这样不用为每个几何字段列白名单：将来新增的文档字段默认保守地
 * 当作几何输入，只有明确归入荷载域的字段才允许跳过 `/api/state` 重拉。
 */
const NON_GEOMETRY_DOCUMENT_FIELDS = new Set([
  // 荷载域数据。
  'patterns',
  'loadCases',
  'loadCombinations',
  // 编号水位线：加荷载样式 / 工况时可能前进，但不改变已经画出来的几何。
  'nextId',
  'nextJointId',
  'nextAxisId',
])

/**
 * 两份文档的**几何输入是否可能相同**。
 *
 * 依赖 store 的不可变写入约定：未改动的顶层集合保持引用不变，改动过的集合
 * 换新引用。只比较非荷载字段的引用/标量，O(顶层字段数)，不序列化文档。
 * 这是给“批量写数千条荷载”这类操作减少无效几何重拉用的；任何无法判定
 * 的变化都返回 false（保守地重拉几何）。
 */
function sameGeometryDocument(before: ProjectDocumentV8, after: ProjectDocumentV8): boolean {
  if (before === after) return true
  const left = before as unknown as Record<string, unknown>
  const right = after as unknown as Record<string, unknown>
  for (const key of Object.keys(left)) {
    if (NON_GEOMETRY_DOCUMENT_FIELDS.has(key)) continue
    if (!Object.is(left[key], right[key])) return false
  }
  for (const key of Object.keys(right)) {
    if (NON_GEOMETRY_DOCUMENT_FIELDS.has(key)) continue
    if (!(key in left)) return false
  }
  return true
}

export class StructWorkbench implements StructAnalysisService {
  readonly loadsApi: StructLoadsRequestApi = createLoadsRequestApi(this)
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
  /**
   * 最近一次求解用的**完整派生 IR**。
   *
   * 只给"删除结果"用：级联失效需要依赖图，而依赖图由 IR 的 cases / combinations
   * 决定。`result()` 已经保证当前文档的 inputHash 与它一致，所以这份 IR 就是
   * 结果对应的输入；重新派生一份也行，但那会让"删结果"在坏文档上意外失败。
   * 打开新文档 / 重新求解时一并更新。
   */
  #lastRunModel: AnalysisModel | undefined
  /**
   * 最近一次成功的**阶段化**结果（与 {@link #lastRun} 是**两个缓存槽**）。
   *
   * 不随编辑删除：是否有效由 {@link #currentStagedInputHash} 判定（见 {@link stagedResult}）。
   */
  #lastStagedRun: StagedAnalysisRun | undefined
  /** 正在进行的求解；非空时禁止编辑与并发 run / runStaged。 */
  #pending: Promise<unknown> | undefined
  /** 本次求解的开始时刻（毫秒），用于报"已 X ms"。 */
  #runningSince = 0
  /**
   * 派生的惰性缓存：编辑后置脏，`run`/`result`/`stale` 需要时再算。
   *
   * 打开时 store 的构造函数已经派生过一次；`open()` 会把那份结果接到这里，
   * 首次 `derivation()` / `result()` / `stale` 不再为同一 revision 重算。
   */
  #derived: DerivationResult | undefined
  #derivedDirty = true
  /**
   * {@link resultWithCombinations} 的派生缓存：按当前 run / 模型对象身份命中。
   *
   * 组合定义不进工况 inputHash，所以不能只按哈希缓存：用户只改组合时
   * `result()` 仍是同一个 run，但派生模型已经是新对象，这里按模型身份失效。
   * WeakMap 的键是 run：run 被替换或清空后旧视图不阻断 GC，也不需要手动清理。
   */
  readonly #combinationViews = new WeakMap<
    AnalysisRun,
    { readonly model: AnalysisModel; readonly materialized: AnalysisRun }
  >()
  /**
   * {@link #derived} 对应的文档修订号（`store.revision`）。
   *
   * 只靠 `#derivedDirty` 还不够：另一个入口（只读派生出口）可能在同一份文档上
   * 算过 IR。用 revision 把"这份缓存属于哪一版文档"钉死，任何编辑 / 撤销 /
   * 换文档都会让号变化，就不会把旧 IR 当成当前文档的答案。
   */
  #derivedRevision: number | undefined
  /**
   * **只读派生出口**的完整 IR 缓存（`derivation()` / `derivedModel()` 共用）。
   *
   * 与 {@link #derived} 分开：`#derived` 由 `store.derive()` 填充（会刷新 store 的
   * 派生缓存与依赖图），而只读出口刻意不写 store 状态。两条路都按 revision
   * 校验，谁先算都只算一次。
   */
  #readDerived: DerivationResult | undefined
  #readDerivedRevision: number | undefined
  /**
   * 当前文档的 inputHash 缓存（一次性结果 / 过期判定的唯一依据）。
   *
   * 哈希要把整份 IR 规范化成字符串（8 万构件约 32 MB、2 秒级），而
   * `result()`、`stale`、`runChecks()` 与结果持久化会反复问同一个问题。
   * 同一 revision 的 IR 是纯函数结果，哈希也必然相同；按 revision 缓存，
   * 编辑 / 撤销 / 换文档换号后自动失效。
   */
  #inputHash: string | undefined
  #inputHashRevision: number | undefined
  /** 阶段化结果的 inputHash；与一次性结果分槽，避免两种运行互相顶替。 */
  #stagedInputHash: string | undefined
  #stagedInputHashRevision: number | undefined
  /**
   * 文档校验（`validateProjectDocument`）结论的 LRU 缓存。
   *
   * 10 万构件上一次约 984 ms，同一 revision 下结果不变；`open()` / `edit()`
   * 的事件校验也已经算过同一份结论，`check()` 与 `derivedModel()` 直接命中，
   * 一次编辑只校验一次。条目最多 {@link VALIDATION_CACHE_ENTRIES} 条。
   */
  #documentValidations: DocumentValidationEntry[] = []
  #documentValidationHits = 0
  #documentValidationMisses = 0
  #documentValidationRuns = 0
  /**
   * IR 校验（`validateAnalysisModel`）结论的 LRU 缓存。
   *
   * 10 万构件上一次约 284 ms；与 IR 缓存一样按 revision 失效——派生是纯函数，
   * 同一 revision 下 IR 与它的校验结论都不会变。条目最多 2 条。
   */
  #analysisValidations: AnalysisValidationEntry[] = []
  #analysisValidationHits = 0
  #analysisValidationMisses = 0
  #analysisValidationRuns = 0
  /**
   * 最近一次 `open` / `edit` 之后的文档问题。
   *
   * 与事件载荷里那份**是同一个值**：`documentIssues()` 要回答的正是
   * "我刚收到的事件说的是不是当前文档"，另算一遍迟早会出现两套结论。
   */
  #documentIssues: readonly DocumentIssue[] = []
  /**
   * 当前 `#documentIssues` 是否可能是旧的（只发生在通知批次内部：中间编辑
   * 跳过了逐次校验）。`documentIssues()` 会按需补算一次，保证批次内的工具
   * 若读取问题清单，不会拿到批次开始时的旧结论。
   */
  #documentIssuesDirty = false
  /**
   * **打开那一刻**的问题清单（`StructModelStore.open` 的 `issues`，打开时刻
   * 注入的特化注册表口径）。
   *
   * 与 {@link #documentIssues} 是两个口径，不能互相替代：
   *  - 这份决定 `analysisBlocked` 与"为什么不能分析"的 error 清单（打开时快照）；
   *  - `#documentIssues` 用**当前**注入的特化注册表现算，供事件与
   *    `documentIssues()` 展示。打开后特化插件后装/卸载时两者会不同。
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

  /**
   * 通知批次嵌套深度（{@link runEditBatch}）。
   *
   * 大于 0 时，内部每一次 `edit()` 仍写 store / 让派生缓存失效，但**不**逐次
   * 校验、也不逐次发 `document-changed`；最外层批次结束时统一校验并只发一次。
   * 这样 AI 一次批量脚本写 200 个实体只产生一个界面刷新。
   */
  #editBatchDepth = 0
  /** 最外层通知批次的起点；用于在批次结束时判断几何输入是否变化。 */
  #editBatchStart: { readonly store: StructModelStore; readonly document: ProjectDocumentV8 } | undefined

  constructor(deps: WorkbenchDeps) {
    this.#deps = deps
    this.#specializations = deps.specializations
  }

  open(document: ProjectDocument | ProjectDocumentV8, options: OpenDocumentOptions = {}): void {
    this.#assertNotRunning('打开新文档')
    // 打开决策交给 store：strict（缺省）等价于旧的 `from`，错误消息逐字不变；
    // editable 允许内容层 error，但分析禁令随结果一起返回。
    // 文件层 error（malformed / format-version / units）在 editable 下仍由 store 拒绝。
    const result = StructModelStore.open(document, {
      ...(options.mode === undefined ? {} : { mode: options.mode }),
      // 打开判定必须和展示口径使用同一张活的特化注册表：否则装好了
      // multistory 也仍会报 specialization-missing / group-kind-unknown。
      registries: { specializations: this.#specializations },
    })

    // 展示口径：在**新** store 上用当前注入的特化注册表再算一次。
    // 必须在整体替换状态之前算：事件里的 issues 与 `documentIssues()` 必须描述
    // 同一份文档，不能一份是新的、一份还没算。
    // 这里仍走 `#collectIssues`（而不是直接复用 `result.issues`）：它同时维护
    // 文档校验缓存，并把校验器自身抛错折成 `document-validation-failed`；两处
    // 使用同一张宿主注册表，不是两套口径。
    const issues = this.#collectIssues(result.store)

    this.#store = result.store
    // 撤销 / 重做要"把文档换回去"，但**结果是否过期由 inputHash 回答**，不是
    // 由 open 清空缓存来回答。`preserveResults` 让最近一次结果留在缓存里：
    // 换回的文档哈希与它一致 → 结果重新可用；不一致 → `stale` 为 true，
    // 界面显示「结果已过期」（见 services.ts 的 OpenDocumentOptions 说明）。
    // 默认 false：普通打开一份新文档时旧结果不能留在界面上。
    if (options.preserveResults !== true) {
      this.#lastRun = undefined
      this.#lastRunModel = undefined
      this.#lastStagedRun = undefined
    } else {
      // 阶段结果有独立的哈希判定，但缓存描述的是**旧 store** 的输入；保留它
      // 只会让 `stagedResult()` 用同一个 inputHash 误判有效，所以一并清掉。
      // 静态结果的 inputHash 判定本来就覆盖全部求解输入，保留它是安全的。
      this.#lastStagedRun = undefined
    }
    this.#invalidateDerived()
    this.#documentIssues = issues
    this.#documentIssuesDirty = false
    this.#openIssues = result.issues
    this.#analysisBlocked = result.analysisBlocked
    // `StructModelStore.open` 的构造函数已经完成过一次完整派生（依赖图需要它）。
    // 那份 IR 与当前 revision 一一对应，这里直接接到本服务的派生缓存上；
    // 否则随后的 `derivation()` / `derivedModel()` 会把同一份文档再派生一遍。
    // 分析禁令下 store 的派生缓存为空，保持未缓存并继续按原口径拒绝分析。
    const openedDerived = result.store.derived
    if (openedDerived !== undefined) {
      this.#derived = openedDerived
      this.#derivedDirty = false
      this.#derivedRevision = result.store.revision
    }

    // 换文档是**整体替换**：上一份文档的结果已无归属，所以 invalidated 不是
    // 新文档的失效面，而是空集——旧文档的 `member:12` 对新文档没有意义。
    // `analysisBlocked` 取 store 的打开判定（不是从 `issues` 数 error）：
    // 展示清单可能在此后因为特化插件后装/卸载而多出或丢掉 error，那些不影响
    // 打开时刻已冻结的判定。
    // 批次内的 open 只可能是事务回滚（或壳层批量替换）；事件统一由最外层
    // runEditBatch() 在结束处发一次，避免回滚本身又触发一轮全量刷新。
    if (this.#editBatchDepth === 0) {
      this.#deps.emitDocumentChanged({
        invalidated: [],
        issues,
        analysisBlocked: result.analysisBlocked,
      })
    }
  }

  validationRegistries(): { readonly specializations: StructSpecializationRegistry } {
    return { specializations: this.#specializations }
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

  /**
   * 是否正在求解（{@link StructAnalysisService.solving}）。
   *
   * 只读观测位；不改变任何写入口的行为（写入口本来就会拒绝）。
   */
  get solving(): boolean {
    return this.#pending !== undefined
  }

  documentIssues(): readonly DocumentIssue[] {
    // 没有文档时返回空数组等于谎称"文档没问题"；与 check()/document() 一样显式失败。
    const store = this.#requireStore()
    if (this.#documentIssuesDirty) {
      this.#documentIssues = this.#collectIssues(store)
      this.#documentIssuesDirty = false
    }
    return this.#documentIssues
  }

  openIssues(): readonly DocumentIssue[] {
    // 打开决策口径：与 documentIssues() 的展示口径分开，见服务接口说明。
    this.#requireStore()
    return this.#openIssues
  }

  document(): ProjectDocumentV8 {
    // 深副本：调用方怎么改都碰不到仓库状态。ADR-0056 D2 之后 v7 是唯一出口；
    // 设计 / 规范插件与工作台的内部校验都直接消费 v7（ADR-0056 D4），
    // 不再把 v6 形状从服务面漏出去。
    return structuredClone(this.#requireStore().documentV8())
  }

  /**
   * 当前文档的派生结果（只读出口）。
   *
   * **按 `store.revision` 缓存**（与 {@link derivation} 共用同一份 IR）：同一版
   * 文档连续调用只派生一次；编辑 / 撤销 / 换文档后 revision 变化，下一次调用
   * 重新派生。早先的实现每次都现算——语义没错，但一次编辑后 `/api/state`、
   * `/api/struct/state` 与这里各算一次，10 万构件上就是 5–7 s。
   *
   * **不写 store 状态**：刻意不调 `store.derive()`——那条路会刷新 store 的
   * `derived` 缓存与依赖图。只读出口走 `store.deriveReadOnly()`（直接消费仓库
   * 内部的 v7 文档，不做 v6 投影），store 的文档、命令栈、派生缓存、依赖图都
   * 不变，也不发事件。
   *
   * **校验口径与 `run()` 一致**：文档有 error 级问题、派生失败、或派生出的 IR
   * 不自洽时都返回 `undefined`（`run()` 在这三处都会拒绝求解，没通过校验的
   * 派生结果不该从只读出口"看起来可用"）。校验本身是纯函数，只读快照。
   *
   * **校验结论按 revision 缓存**（10 万构件上一次文档校验 984 ms、IR 校验
   * 284 ms）：`check()` 的 `validateProjectDocument` 与这里的
   * `validateAnalysisModel` 都只在该 revision 第一次读时真的跑。失败结论同样
   * 缓存（坏文档每次调用都花近 1 s 重算没有任何诊断价值），但**语义不变**：
   * 文档 error → `undefined`；IR 有非 warning 问题 → `undefined`。
   *
   * 失败时不抛：未打开文档或上述任一关卡不通过都返回 `undefined`。
   * 只读查询不该因为"当前文档坏到派生不了"而把调用方炸掉，
   * 与 `result()` / `stale` 对坏文档的处理同一口径。
   */
  derivedModel():
    | {
        readonly model: AnalysisModel
        readonly fingerprint: string
        /** 构件 id → 按沿杆长顺序的单元 id 列表（见 `DerivationResult.memberToElements`）。 */
        readonly memberToElements: ReadonlyMap<number, readonly number[]>
      }
    | undefined {
    const store = this.#store
    if (store === undefined) return undefined
    // 宽松打开的坏文档没有"可分析的模型"：只读出口只表现为 undefined，
    // 不把分析禁令当异常抛给查询调用方（与 result() / stale 同一口径）。
    if (this.#analysisBlocked) return undefined
    try {
      if (this.#documentValidation(store).issues.some((issue) => issue.severity === 'error')) {
        return undefined
      }
      // 缓存版纯派生：同一 revision 只算一次，且绝不返回上一版文档的 IR。
      const derived = this.derivation()
      if (this.#analysisValidation(store.revision, derived).some((issue) => issue.severity !== 'warning')) {
        return undefined
      }
      return {
        model: derived.model,
        fingerprint: derived.fingerprint,
        // 结果层要把逐单元应力聚合回构件：i 端取第一个单元、j 端取最后一个。
        // 只转出 model/fingerprint 会让调用方按结点猜构件，变截面构件必然错。
        memberToElements: derived.memberToElements,
      }
    } catch {
      return undefined
    }
  }

  check(): DocumentValidationReport {
    const store = this.#requireStore()
    // 校验 current 文档而不是打开时的那份：`open` 之后的所有编辑都走命令栈，
    // 而命令栈只保证"引用不悬空"，不保证"物理量合法"（例如把 E 改成负数）。
    return this.#documentValidation(store)
  }

  /**
   * 校验缓存的命中统计（见 {@link StructAnalysisService.validationCacheStats}）。
   *
   * 顶层是两级之和；`document` / `analysis` 是明细。测试用"两次调用之间
   * `validations` 是否增加"来证明没有重复校验，而不是数时间或猜实现。
   */
  validationCacheStats(): ValidationCacheStats {
    const document: ValidationCacheTierStats = {
      hits: this.#documentValidationHits,
      misses: this.#documentValidationMisses,
      validations: this.#documentValidationRuns,
      entries: this.#documentValidations.length,
    }
    const analysis: ValidationCacheTierStats = {
      hits: this.#analysisValidationHits,
      misses: this.#analysisValidationMisses,
      validations: this.#analysisValidationRuns,
      entries: this.#analysisValidations.length,
    }
    return {
      hits: document.hits + analysis.hits,
      misses: document.misses + analysis.misses,
      validations: document.validations + analysis.validations,
      entries: document.entries + analysis.entries,
      document,
      analysis,
    }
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
    } catch (error) {
      // 失败也要在日志里留一条**完整原文**：模态的失败摘要不能只剩一句
      // "求解失败"，否则用户失去"构件 #7 截面不存在"这类可操作信息。
      emitSolveLog(
        options.onLog,
        () => this.#now(),
        'error',
        'run',
        describeError(error),
      )
      throw error
    } finally {
      this.#pending = undefined
    }
  }

  /**
   * **逐阶段**求解（ADR-0022 §三 / §五，T2）：线性施工阶段的增量重解。
   *
   * 与 {@link run} 并列、互不影响；语义与拒绝条件见
   * {@link StructAnalysisService.runStaged} 的契约注释。实现要点：
   *
   *  1. 检查 → 派生（复用同一条派生链，阶段子模型由 T1 产出）→ 每阶段 IR 校验；
   *  2. 选**一个**求解器（用完整模型选，整次运行共用）；
   *  3. 逐阶段求解子模型（纯激活阶段用一条空增量工况求零增量，见
   *     {@link #executeStaged}），把增量散射到完整布局并累加；
   *  4. 写**阶段槽**（不碰一次性结果槽），不改变 `run()` 的任何行为。
   *
   * 阶段化结果**不发 `struct/result-changed`**：该事件的载荷是
   * {@link AnalysisRun}（一次性结果的形状），拿一个阶段结果去冒充它会让订阅方
   * 把两种运行模式混在一起。需要订阅阶段结果的调用方使用 {@link stagedResult}
   * （结果层事件留给后续阶段界面任务一并扩展）。
   */
  async runStaged(options: RunStagedOptions = {}): Promise<StagedAnalysisRun> {
    if (this.#pending !== undefined) {
      throw new Error(
        `已有一次计算在进行（已 ${this.#runningElapsed()} ms）：本服务同一时刻只跑一次求解，` +
          '并发 run / runStaged 会让"结果对应哪次请求"不可判定。请等它结束后再调用；' +
          '需要同时算两份模型，请各自 open 一份文档并使用各自的实例。',
      )
    }

    const store = this.#requireStore()
    const startedAt = this.#now()
    this.#runningSince = startedAt

    const pending = this.#executeStaged(store, options, startedAt)
    this.#pending = pending
    try {
      return await pending
    } catch (error) {
      emitSolveLog(options.onLog, () => this.#now(), 'error', 'run', describeError(error))
      throw error
    } finally {
      this.#pending = undefined
    }
  }

  /**
   * 最近一次**成功的阶段化**结果；与当前文档的阶段哈希不一致时返回 `undefined`。
   *
   * 与 {@link result} 同一立场：不返回过期结果。`analysisBlocked()`、文档没有
   * 施工阶段、或当前文档派生失败时返回 `undefined`（查询不抛异常）。
   */
  stagedResult(): StagedAnalysisRun | undefined {
    if (this.#analysisBlocked) return undefined
    const run = this.#lastStagedRun
    if (run === undefined) return undefined
    return this.#currentStagedInputHash() === run.inputHash ? run : undefined
  }

  /**
   * 阶段化结果是否已过期（阶段哈希口径，与 {@link stale} 的一次性哈希口径分开）。
   *
   * - 从未做过阶段化运行 / `analysisBlocked()`：`false`（没有旧阶段结果可判过期）；
   * - 做过、但当前文档的阶段哈希算不出来（没有阶段 / 派生失败）：`true`
   *   ——证不出那份结果还对应当前文档，就必须当作过期。
   */
  get stagedStale(): boolean {
    if (this.#analysisBlocked) return false
    const run = this.#lastStagedRun
    if (run === undefined) return false
    return this.#currentStagedInputHash() !== run.inputHash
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

  resultCacheBinding(): { readonly guid: string; readonly inputHash: string } | undefined {
    if (this.#store === undefined) return undefined
    // 与结果持久化过去的路径保持同一口径：文档/IR 必须通过校验，才谈得上
    // "当前结果对应哪份输入"。这里直接复用同一份派生与校验缓存。
    if (this.derivedModel() === undefined) return undefined
    const inputHash = this.#currentInputHash()
    if (inputHash === undefined) return undefined
    const guid = this.#store.documentV8().guid
    return typeof guid === 'string' && guid !== '' ? { guid, inputHash } : undefined
  }

  /**
   * 登记一份在别处（worker 线程）算出来的结果。
   *
   * 为什么需要：P9 把求解搬进 worker 后，主线程的工作台不再 `run()`，但
   * `/api/state`、结果面板、导出读的都是这里的缓存。没有这条登记通道，
   * 结果是"求解成功、界面看不到"。
   *
   * 为什么先比 inputHash：结果的有效性在本项目只有一个判据——`inputHash`
   * 与当前派生输入一致（ADR-0017 §一）。登记时比一次，`result()` 之后还会
   * 再比一次；两处用同一个哈希，不存在第二套"结果是否有效"的真相。
   * 对不上说明 worker 算的是另一份模型（例如客户端断开后文档被改过），
   * 必须拒绝登记，而不是让界面把旧模型的结果贴到新模型上。
   */
  adoptRun(run: AnalysisRun): AnalysisRun {
    this.#assertNotRunning('登记外部计算结果')
    this.#requireStore()
    if (this.#analysisBlocked) throw this.#analysisBlockedError()
    if (
      run === null ||
      typeof run !== 'object' ||
      typeof run.inputHash !== 'string' ||
      run.inputHash === '' ||
      run.result === undefined ||
      run.result === null
    ) {
      throw new Error(
        '拒绝登记外部计算结果：缺少结果标识或结果数据（不是一次完整的求解结果）。' +
          '请检查 worker 回传的消息；这份数据不会被当作当前结果。',
      )
    }
    const currentHash = this.#currentInputHash()
    if (currentHash === undefined) {
      throw new Error(
        '拒绝登记外部计算结果：当前文档无法完成校验（模型无法派生或存在未修复的文档错误），' +
          '没有任何依据能证明这份结果对应当前模型。请先修正文档并重新求解。',
      )
    }
    if (currentHash !== run.inputHash) {
      throw new Error(
        '拒绝登记外部计算结果：结果绑定的是另一份输入（通常是求解期间文档被改过）；' +
          '请基于当前文档重新求解。',
      )
    }
    // 与磁盘结果缓存同一套合并规则（B-03）：局部求解的结果只带本次算出的
    // 工况，直接覆盖会让先前算好的工况在内存里掉回 `not-run`，而磁盘上它们
    // 还在。组合按需派生，这里不自动补算——状态快照不携带整批完整组合结果。
    const model = this.#currentDerived().model
    const merge =
      this.#lastRun === undefined
        ? { run, changedCases: [] as readonly string[] }
        : mergeRunsDetailed(this.#lastRun, run, {
            keepUnchangedCombinationsOnFailure: true,
          })
    // 主结果槽只保留工况；外部/历史结果可能带整批组合，登记时按当前模型裁剪。
    const annotated = annotateRun(deferCombinationsForLazy(merge.run, model), model)
    this.#lastRun = annotated
    // 这里的模型就是当前文档的派生结果（inputHash 已校验一致），
    // 交给 `deleteCaseResults()` 不会误用上一份工程的过期模型。
    this.#lastRunModel = model
    this.#requireStore().clearInvalidation()
    // 先缓存再通知：订阅方在事件里调用 `result()` 时不应看到 undefined。
    this.#deps.emitResultChanged(annotated)
    return annotated
  }

  runSummary(): RunSummary | undefined {
    if (this.#analysisBlocked) return undefined
    const run = this.result()
    if (run === undefined) return undefined
    const derived = this.derivedModel()
    if (derived === undefined) return undefined
    return summarizeRun(run, derived.model)
  }

  /**
   * 用已有工况结果**显式全量**补算组合（B-03）。
   *
   * 正常求解/查看/验算都不需要调用它：主结果只含工况，单条查看走
   * {@link combinationResult}、验算走 {@link resultWithCombinations}。这里保留
   * 显式重算入口（REST `POST /api/struct/combinations/recompute`），会写回并
   * 落盘组合；下一次 `run()` / `adoptRun()` 仍会按按需架构裁剪回工况视图。
   */
  recomputeCombinations(): CombinationRecomputeResult {
    this.#assertNotRunning('补算荷载组合')
    this.#requireStore()
    if (this.#analysisBlocked) throw this.#analysisBlockedError()
    const run = this.result()
    if (run === undefined) {
      throw new Error(
        this.stale
          ? '结果已过期（当前文档已变更），不能补算组合：请先重新 run()，或把文档改回与结果一致的状态。'
          : '还没有成功求解过，没有工况结果可补算组合：请先调用 run() 完成至少一条工况。',
      )
    }
    // 组合定义来自**当前**文档；不能沿用求解当时的 #lastRunModel（改组合后
    // 工况哈希不变，旧模型里的组合定义会过期）。
    const model = this.#currentDerived().model
    const outcome = recomputeRunCombinations(run, model)
    const annotated = annotateRun(outcome.run, model)
    const changed = outcome.changed
    if (changed) {
      this.#lastRun = annotated
      this.#lastRunModel = model
      this.#requireStore().clearInvalidation()
      this.#deps.emitResultChanged(annotated)
    }
    return { run: annotated, added: outcome.added, skipped: outcome.skipped, changed }
  }

  /**
   * 按需合成一条荷载组合，不写回结果缓存。
   *
   * 只计算请求的一条：把模型裁成"只有这条组合"再复用组合补算器，避免为了
   * 看一个组合把 55 条全部算出来。返回的仍是与原先一致的 `CaseResult` /
   * `EnvelopeCaseResult`；跳过（`srss`、引用未完成工况、非线性源等）时把
   * 原因作为错误抛给调用方，不伪造空结果。
   *
   * @param fields 只合成这些字段（用于按视图裁剪响应）；省略 = 全部字段。
   *   这是临时视图参数，结果不写回，因此不会把裁剪后的组合留作完整结果。
   */
  combinationResult(
    name: string,
    fields?: readonly CombinationResultField[],
  ): CaseResult | EnvelopeCaseResult {
    this.#assertNotRunning('计算荷载组合')
    this.#requireStore()
    if (this.#analysisBlocked) throw this.#analysisBlockedError()
    const run = this.result()
    if (run === undefined) {
      throw new Error(
        this.stale
          ? '结果已过期（当前文档已变更），不能计算组合：请先重新 run()。'
          : '还没有成功求解过，没有工况结果可合成荷载组合：请先完成至少一条工况求解。',
      )
    }
    if (!combinationsExpectedOf(run)) {
      throw new Error('当前分析类型不是按荷载组合叠加的静力结果，不能按组合取用。')
    }
    const model = this.#currentDerived().model
    const combination = (model.combinations ?? []).find((item) => item.name === name)
    if (combination === undefined) {
      const available = (model.combinations ?? []).map((item) => JSON.stringify(item.name)).join('、')
      throw new Error(
        `荷载组合 ${JSON.stringify(name)} 不存在。当前模型的组合：${available || '（空）'}。`,
      )
    }
    const one = recomputeRunCombinations(
      run,
      { ...model, combinations: [combination] },
      fields === undefined ? {} : { fields },
    )
    const result = one.run.result.combinations?.[name]
    if (result !== undefined) return result
    const problem = one.run.result.problems?.[name]
    throw new Error(
      problem?.message ??
        `组合 ${JSON.stringify(name)} 无法合成：引用的工况尚未完成或结果不包含所需分量。`,
    )
  }

  /**
   * 返回一份**临时物化**了当前全部组合的结果视图（用于验算/设计插件）。
   *
   * 不写回 `#lastRun`、不落盘、不发事件：它只是按当前工况结果 + 当前组合
   * 定义算出来给调用方使用的一次性视图。调用方仍需通过 {@link result}
   * 的有效性检查（哈希不一致会抛错）。
   *
   * 同一 run + 同一派生模型重复调用会复用上一次物化结果（WeakMap 按对象身份
   * 缓存）。模型或 run 一换就自动失效；缓存视图本身仍不写回主结果。
   */
  resultWithCombinations(): AnalysisRun {
    this.#assertNotRunning('计算荷载组合')
    this.#requireStore()
    if (this.#analysisBlocked) throw this.#analysisBlockedError()
    const run = this.result()
    if (run === undefined) {
      throw new Error(
        this.stale
          ? '结果已过期（当前文档已变更），不能计算组合：请先重新 run()。'
          : '还没有成功求解过，没有工况结果可合成荷载组合：请先完成至少一条工况求解。',
      )
    }
    if (!combinationsExpectedOf(run)) return run
    const model = this.#currentDerived().model
    const cached = this.#combinationViews.get(run)
    if (cached !== undefined && cached.model === model) return cached.materialized
    const materialized = recomputeRunCombinations(run, model).run
    this.#combinationViews.set(run, { model, materialized })
    return materialized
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

  /**
   * 删除若干工况的结果，并**级联**失效依赖它们的下游（ADR-0024 §2 执行规则 4）。
   *
   * 为什么要服务端做而不是客户端把结果表里那几项删掉：依赖图只有服务端有
   * （`buildCaseGraphFrom` 吃的是 IR 的 cases / combinations）。客户端自己算
   * 下游迟早与编排层不一致，届时的表现是"删了 A，B 还显示用旧 A 算出来的数"——
   * 看起来正常、实际错误，正是 ADR-0024 要消灭的一类。
   *
   * 行为：
   *  - 只有 `finished` 的工况有结果可删；删一条本来就没有结果的工况是调用错误
   *    （明确报出当前状态），不是静默成功；
   *  - `changed` 及其全部下游置 `not-run`，对应结果从 `cases` 移除；
   *  - 引用了被删工况的**组合**结果一并移除（组合只对完整分项有意义）；
   *  - `inputHash` 不变：文档没有改，这份结果的"输入"仍然是同一份文档；删掉的
   *    只是结果项。下次 `run()` 会重新算回来。
   *
   * @throws 结果不存在 / 已过期 / 工况不存在 / 该工况没有结果时抛出可操作错误。
   */
  deleteCaseResults(caseNames: readonly string[]): AnalysisRun {
    this.#assertNotRunning('删除工况结果')
    this.#requireStore()
    const run = this.result()
    if (run === undefined) {
      throw new Error(
        this.stale
          ? '结果已过期（当前文档已变更），不能删除单条工况结果：' +
              '请先重新 run()，或把文档改回与结果一致的状态。'
          : '还没有成功求解过，没有结果可删除：请先调用 run() 完成一次求解。',
      )
    }
    const names = [
      ...new Set(
        caseNames.filter((name): name is string => typeof name === 'string' && name !== ''),
      ),
    ]
    if (names.length === 0) {
      throw new Error('deleteCaseResults 需要至少一个工况名；没有要删的东西就不该占用一次操作。')
    }
    const unknown = names.filter((name) => !Object.hasOwn(run.result.statuses, name))
    if (unknown.length > 0) {
      throw new Error(
        `工况不存在：${unknown.map((name) => JSON.stringify(name)).join('、')}；` +
          '请检查工况名是否拼错，或先刷新面板。',
      )
    }
    const withoutResult = names.filter((name) => !Object.hasOwn(run.result.cases, name))
    if (withoutResult.length > 0) {
      const details = withoutResult
        .map((name) => `${JSON.stringify(name)}（状态 ${run.result.statuses[name] ?? '未知'}）`)
        .join('、')
      throw new Error(
        `工况 ${details} 当前没有结果可删除：只有已完成的工况才有结果。` +
          '未运行 / 无法启动的工况本来就没有结果。',
      )
    }

    const model = this.#lastRunModel ?? this.#currentDerived().model
    const graph = buildCaseGraphFrom(model.cases, model.combinations)
    const nextStatuses = invalidateDependents(graph, run.result.statuses, names)

    // 受影响 = 本次调用后从"不是 not-run"变成 `not-run` 的工况（= changed + 下游）。
    const affected = new Set<string>()
    for (const [name, status] of Object.entries(nextStatuses)) {
      if (status !== 'not-run') continue
      if (run.result.statuses[name] === 'not-run') continue
      affected.add(name)
    }

    const nextCases = Object.create(null) as Record<string, CaseOutcome>
    for (const [name, outcome] of Object.entries(run.result.cases)) {
      if (affected.has(name)) continue
      nextCases[name] = outcome
    }
    const nextCombinations = Object.create(null) as Record<
      string,
      CaseResult | EnvelopeCaseResult
    >
    for (const [name, combination] of Object.entries(run.result.combinations)) {
      const referenced = model.combinations?.find((item) => item.name === name)
      const referencedNames =
        referenced === undefined ? [] : Object.keys(referenced.factors ?? {})
      if (referencedNames.some((caseName) => affected.has(caseName))) continue
      nextCombinations[name] = combination
    }
    const nextProblems = Object.create(null) as Record<string, (typeof run.result.problems)[string]>
    for (const [name, problem] of Object.entries(run.result.problems)) {
      if (affected.has(name)) continue
      nextProblems[name] = problem
    }

    const nextRun = annotateRun(
      {
        ...run,
        result: {
          ...run.result,
          cases: nextCases,
          combinations: nextCombinations,
          statuses: nextStatuses,
          problems: nextProblems,
        },
        // 单工况求解的标记只描述"上一轮请求"，删结果不改变它；保留原值。
      },
      model,
    )
    this.#lastRun = nextRun
    this.#deps.emitResultChanged(nextRun)
    return nextRun
  }

  /**
   * 清空全部结果缓存（「解锁模型」确认后调用）。详见
   * {@link StructAnalysisService.clearResults}。
   *
   * 为什么要先 `deleteCaseResults()` 再丢槽：级联规则（`continuesFrom` /
   * `modalCase` / 组合分项）只在那边实现了一份。这里如果手动清 `cases`，就会
   * 出现"删了结果、状态表还写着 finished"的第二套口径。
   */
  /** 关闭当前已打开文档并清空文档级缓存与结果槽（ADR-0078 M3 多会话隔离用）。 */
  closeDocument(): void {
    this.#assertNotRunning('关闭当前文档')
    this.#store = undefined
    this.#lastRun = undefined
    this.#lastRunModel = undefined
    this.#lastStagedRun = undefined
    this.#derived = undefined
    this.#derivedDirty = true
    this.#derivedRevision = undefined
    this.#readDerived = undefined
    this.#readDerivedRevision = undefined
    this.#inputHash = undefined
    this.#inputHashRevision = undefined
    this.#stagedInputHash = undefined
    this.#stagedInputHashRevision = undefined
    this.#documentValidations = []
    this.#analysisValidations = []
    this.#documentIssues = []
    this.#openIssues = []
    this.#analysisBlocked = false
  }

  clearResults(): number {
    this.#assertNotRunning('清空求解结果')
    this.#requireStore()
    const run = this.#lastRun
    let cleared = 0
    // 过期结果（`result()` 为 undefined）没有可删的"可用结果"，但仍要丢掉缓存槽：
    // 否则解锁后界面会继续显示"结果已过期"，而用户刚刚才确认过"删除结果"。
    if (run !== undefined && this.result() !== undefined) {
      // 只把**已完成**（`finished`）的工况交给单条删除：状态表才是"哪些工况
      // 真的算完了"的唯一口径（cases 里可能有模态/屈曲等整体结果条目，它们的
      // 状态名与结果键不一定同名）。状态表缺失/不一致时不硬删——反正下面整个
      // 结果槽都要丢掉，没必要为一份即将作废的中间状态伪造一次删除。
      const names = Object.keys(run.result.cases).filter(
        (name) => run.result.statuses[name] === 'finished',
      )
      if (names.length > 0) {
        this.deleteCaseResults(names)
        cleared = names.length
      }
    }
    this.#lastRun = undefined
    this.#lastRunModel = undefined
    this.#lastStagedRun = undefined
    return cleared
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
      // 只有阶段化结果时**不跑验算**：施工阶段内力不喂使用阶段验算（ADR-0022 §五）。
      // 三态契约要求"没算"必须显式可见，所以返回每个 spec 一条 skipped + 原因，
      // 而不是空数组（会被界面读成"没有要验算的内容"）或"通过"。
      const staged = this.stagedResult()
      if (staged !== undefined) {
        return this.#stagedCheckSkips(this.#selectCheckSpecs(options.checkIds), staged)
      }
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
        '最近一次求解结果已过期（当前文档已变更），拒绝验算：' +
          '请先重新 run()，或把文档改回与结果一致的状态。' +
          '用过期结果算出的判据会和眼前的模型对不上，而"通过"二字恰恰最容易被当真。',
      )
    }

    // 先选取规格：没有登记任何验算（或 checkIds 过滤后为空）时，结果就是空清单。
    // 这一步必须在深拷贝文档 / 取派生模型之前完成——大模型上 `structuredClone`
    // 单次就约半秒，空清单却要付这份成本。checkIds 里有未登记 id 时仍在这里抛错。
    const specs = this.#selectCheckSpecs(options.checkIds)
    if (specs.length === 0) return []

    // 深副本：验算规格是插件代码，`CheckContext` 契约要求只读，但不能把
    // 仓库内部文档对象直接交出去——一个 bug 就能改坏命令栈里的文档。
    const document = structuredClone(store.documentV8())
    // `result()` 刚刚确认过 inputHash 与当前派生一致，所以这份派生结果就是
    // 结果对应的输入；下面把 model 连同结果一起交给 spec。
    //
    // `memberElements` 也必须来自**同一份**派生：多段构件（taper / segments /
    // 虚面折点切分）的内力包络需要"哪些单元属于同一根构件、沿 i→j 的顺序"，
    // 这只能由派生给出（见 `CheckContext.memberElements`）。模型若变化，上面的
    // inputHash 校验会先拒绝，不会出现"新映射配旧端力"。
    const derived = this.#currentDerived()
    const model = derived.model
    // 验算/设计需要组合结果：只在进入验算时一次性合成当前模型声明的组合。
    // 这是临时视图，不写回主结果、不进状态快照，也不发事件。
    const checkedResult = this.resultWithCombinations().result

    // 同一 id 在一次验算里只算一遍：多条条文常常依赖同一个指标（层间位移角），
    // 重复算会让验算耗时随条文数线性增长。缓存只活在本方法内，不会跨结果留存。
    const metrics = new Map<string, readonly MetricResult[]>()
    const ctx: CheckContext = {
      document,
      model,
      result: checkedResult,
      memberElements: derived.memberToElements,
      metric: (id) => {
        const cached = metrics.get(id)
        if (cached !== undefined) return cached
        const metricSpec = this.#deps.metrics.get(id)
        // 未登记 → 空数组（不是异常）：spec 自己决定怎么写 skipped，见契约。
        const computed = metricSpec === undefined
          ? []
          : metricSpec.compute(document, model, checkedResult)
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
   * 阶段化结果的验算投影：每条规格一条 `skipped` + 可操作原因。
   *
   * 为什么不调用 `spec.evaluate`：使用阶段验算的荷载系数 / 允许应力 / 材料强度
   * 都对应**成龄期 / 使用状态**；拿施工阶段（不同刚度状态、不同龄期）的内力去套
   * 这些条文，可能偏危险也可能偏保守——两个方向都不能接受（ADR-0022 §五）。
   * 所以不静默算、也不静默跳过，而是按 ADR-0018 的三态显式写成 `skipped`。
   *
   * 施工阶段验算需要龄期与施工允许应力，是**后续的独立 check 类型**，不是把
   * 使用阶段条文换个系数重跑。
   */
  #stagedCheckSkips(
    specs: readonly CheckSpec[],
    staged: StagedAnalysisRun,
  ): readonly CheckResult[] {
    const reason =
      '施工阶段结果不喂使用阶段验算（ADR-0022 §五）：使用阶段验算的荷载系数 / ' +
      '允许应力 / 材料强度都对应成龄期与使用状态，拿施工阶段内力套使用阶段条文' +
      '可能偏危险也可能偏保守。请先用 run() 做一次性（使用阶段）分析再验算；' +
      '施工阶段验算需要龄期与施工允许应力，属于后续的独立 check 类型。'
    return specs.map((spec) => ({
      checkId: spec.id,
      verdict: 'skipped' as const,
      criterion: spec.label,
      skipReason: reason,
      // 判据与"这一次阶段化运行"绑定：阶段哈希一变，这条结论即失效。
      inputs: { inputHash: staged.inputHash },
      codeVersion: spec.codeVersion,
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
          ? '当前 profile 没有登记任何验算规格；请装配规范插件（如 @building-in-one/bio-plugin-norm-cn）。'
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
  importMaterial(libraryId: string, entryId: string): string {
    this.#assertNotRunning('从材料库导入')
    const library = this.#requireLibrary(libraryId, 'material')
    const entry = library.get(entryId)
    if (entry === undefined) throw unknownEntryError('材料', library, entryId)

    // 转换即校验：条目缺字段 / 单位不是 v8（E kPa、density kN/m³）/ 带 v6 顶层
    // 强度字段时在这里失败，而不是把一个坏定义写进文档再等派生报错。
    const definition = materialFromLibrary(library, entry)
    const store = this.#requireStore()

    // 去重只看"同来源 + 物理量相同"：**不比较 libraryVersion**（库升级但数值
    // 没变时复用已有实体即可；数值变了物理量对不上，走新建，旧定义保留）。
    const existing = store
      .materials()
      .find(
        (material) =>
          isFromLibraryEntry(material.origin, libraryId, entryId) &&
          sameMaterialPhysics(material, definition),
      )
    if (existing !== undefined) return existing.id

    // 名称冲突：同名的另一条材料（来源不同或数值被改过）不能静默覆盖，
    // 也不能制造两条同名定义（界面 / 计算书按名字列项会分不清）。
    const name = uniqueDefinitionName(
      definition.name,
      store.materials().map((material) => material.name),
    )
    let createdId = ''
    this.edit((editable) => {
      createdId = editable.addMaterial({ ...definition, name })
    })
    return createdId
  }

  /**
   * 从截面库导入一个截面定义，返回文档内的新实体 id。
   *
   * v8 截面是 `parts[]`；库条目的 part 用材料**名**引用材料，这里按文档里
   * 已有的材料解析成 `materialId`（详见 `sectionFromLibrary`）：材料名缺失 /
   * 同名冲突 / role 与材料 kind 不匹配都显式失败，绝不自动新建材料或丢弃 part。
   * 去重口径是"同来源 + 构成完全相同"；名称冲突同样加后缀而不是覆盖。
   */
  importSection(libraryId: string, entryId: string): string {
    this.#assertNotRunning('从截面库导入')
    const library = this.#requireLibrary(libraryId, 'section')
    const entry = library.get(entryId)
    if (entry === undefined) throw unknownEntryError('截面', library, entryId)

    const store = this.#requireStore()
    const definition = sectionFromLibrary(library, entry, store.materials())
    const existing = store
      .frameSections()
      .find(
        (section) =>
          isFromLibraryEntry(section.origin, libraryId, entryId) &&
          sameSectionDefinition(section, definition),
      )
    if (existing !== undefined) return existing.id

    const name = uniqueDefinitionName(
      definition.name,
      store.frameSections().map((section) => section.name),
    )
    let createdId = ''
    this.edit((editable) => {
      createdId = editable.addFrameSection({ ...definition, name })
    })
    return createdId
  }

  /* ─────────────────────── 规则框架参数化生成 ─────────────────────── */

  /**
   * 按轴网 + 层高生成规则框架（一次可撤销编辑）。
   *
   * 契约见 `StructAnalysisService.generateFrame`；这里只做三件事：
   *
   *  1. `#assertNotRunning`：批量写入不该与一次求解交错（生成期间文档在变，
   *     求解拿到的模型会与最终文档不一致）；
   *  2. 整个生成放进 `edit()`：撤销栈只 +1、事件与校验走同一条既有路径
   *     （失败时 `edit()` 的 `finally` 仍会发一次 document-changed，这是既有语义）；
   *  3. 返回生成器的统计——**不缓存、不自动求解**。
   *
   * 生成器内部已经用了 `store.transaction(...)`，因此即使以后有人绕过
   * `edit()` 直接调用 `generateFrame(store, options)`，也仍然是"一条命令、
   * 失败全回滚"。
   */
  generateFrame(options: FrameGenerationOptions): FrameGenerationReport {
    this.#assertNotRunning('生成规则框架')
    this.#requireStore()

    let report: FrameGenerationReport | undefined
    this.edit((store) => {
      report = generateFrame(store, options)
    })
    if (report === undefined) {
      // edit() 的契约是"同步执行 mutate"；走到这里说明实现被改坏了。
      // 不返回一个假报告（全 0 会被误读成"生成成功但没内容"）。
      throw new Error(
        '生成规则框架没有返回报告：这是编排层的内部错误（edit 的 mutate 没有被执行）。' +
          '文档可能已经变化，请检查堆栈并报告。',
      )
    }
    return report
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
  generateCombinations(
    generatorId: string,
    options: { readonly dryRun?: boolean } = {},
  ): CombinationGenerationResult {
    this.#assertNotRunning('生成荷载组合')
    const spec = this.#requireCombinationGenerator(generatorId)
    const store = this.#requireStore()

    // 深副本：生成器拿到的是普通 `ProjectDocumentV8`，改它碰不到仓库。
    const document = structuredClone(store.documentV8())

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
    const existingNames = new Set(
      document.loadCombinations.map((combination) => combination.name),
    )
    const skipped: CombinationSkip[] = []
    const accepted: DocumentLoadCombination[] = []
    const batchNames = new Set<string>()
    for (const combination of generation.combinations) {
      if (existingNames.has(combination.name)) {
        skipped.push({
          name: combination.name,
          reason:
            '文档已有同名组合：结果按组合名索引，同名会互相覆盖。' +
            '要重建请先删除或改名已有组合。',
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

    if (options.dryRun === true) {
      // 预览：生成器、契约校验、重名过滤全部照做，但不写文档、不占撤销步、
      // 不发 document-changed。`added` 是"将要写入"的名字，供调用方确认后再 apply。
      return { added: accepted.map((combination) => combination.name), skipped, notes: generation.notes, dryRun: true }
    }

    if (accepted.length === 0) {
      // 没有可写的东西就不占用撤销步，也不发编辑事件（文档确实没变）。
      return { added: [], skipped, notes: generation.notes }
    }

    let added: readonly string[] = []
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

    const document = structuredClone(store.documentV8())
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
    const document = structuredClone(store.documentV8())
    const report = this.#proposeWith(provider, document, options)
    // 回填所依据的构件定义仍取仓库快照（只读）：即使提供者违约改了自己的参数，
    // 也不会把改动带进写入内容。
    const current = store.documentV8()

    if (report.problems.length > 0) {
      throw new Error(
        `塑性铰容量提案不可用（${report.problems.length} 项问题，未写入任何容量）：\n` +
          report.problems.map((problem) => `- ${problem}`).join('\n') +
          '\n在坏数据上回填会把"文档里已有非法容量"这件事掩盖掉；请先修正上述问题。',
      )
    }

    const notes: string[] = [...report.notes]
    const skipped: PlasticHingeFillSkip[] = []
    const updates: { id: number; patch: MemberV8Patch }[] = []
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
      // 容量本身与几何表示无关：从只读 v6 投影算出规范值，再按 v7 补丁写回。
      updates.push({
        id: member.id,
        patch: { plasticHinge: hingeFromProposal(proposal, member) },
      })
    }

    if (updates.length === 0) {
      // 没有要写的东西就不占用撤销步，也不发编辑事件（文档确实没变）。
      return { filled: [], skipped, notes }
    }

    this.edit((editable) => {
      editable.updateMemberPatchesV8(updates)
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
          '因此给不出 M_pl 提案。请装配提供它的规范插件（如 @building-in-one/bio-plugin-norm-cn）。',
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
          '提供容量提案的规范插件（如 @building-in-one/bio-plugin-norm-cn）。',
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
          '请检查 id 是否拼错；若确实需要该提供者，请装配提供它的规范插件（如 @building-in-one/bio-plugin-norm-cn）。',
      )
    }
    if (providers.length === 0) {
      throw new Error(
        '没有装配任何塑性铰容量提供者（ctx.structPlasticHingeCapacities）：' +
          'fillPlasticHinges() 没有可用的规范提案可写。请装配提供它的规范插件' +
          '（如 @building-in-one/bio-plugin-norm-cn）；不会凭空写一个"看起来算过"的容量。',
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
    document: ProjectDocumentV8,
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
          '规范插件（如 @building-in-one/bio-plugin-norm-cn）来登记生成器。',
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
        '（如 @building-in-one/bio-plugin-norm-cn）。',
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
          '（如 @building-in-one/bio-plugin-library-cn）'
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
    const before = store.documentV8()

    try {
      mutate(store)
    } finally {
      // 即使 mutate 中途抛错，文档也可能已经改了一半：派生缓存必须作废，
      // 订阅方也必须收到通知，否则界面会继续显示基于旧文档的结果。
      this.#invalidateDerived()
      // 大批量写入时不在这里逐条校验/发事件；最外层 runEditBatch() 结束时
      // 一次校验、一个事件。store 与派生缓存已经按每条命令更新过。
      if (this.#editBatchDepth === 0) {
        // 编辑生效后跑一次文档校验，把"改成了什么状态"随事件带出去。
        // 校验失败**不回滚**：编辑已经写进命令栈，回滚会让"编辑"不可预测，
        // 也可能与用户刚看到的中间状态对不上；撤销仍是一条命令的事。
        const issues = this.#collectIssues(store)
        this.#documentIssues = issues
        this.#documentIssuesDirty = false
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
          // 只有明确判定“除荷载域外没有任何变化”时才发 false；缺省由消费方按
          // 几何可能变了处理（兼容旧宿主）。
          ...(sameGeometryDocument(before, store.documentV8()) ? { geometryChanged: false } : {}),
        })
      } else {
        // 批次内先按旧结论供读；真有工具读取 documentIssues() 时按需补算。
        this.#documentIssuesDirty = true
      }
    }
  }

  /**
   * 在一个通知批次中执行多次编辑，只发一次 `document-changed`。
   *
   * 为什么需要它：AI 的 `python.run_batch_ops` 把一批工具调用收进同一个撤销
   * 事务，但内部每条工具仍会调 `edit()`；若不合并，74 根构件 / 148 条荷载
   * 就会产生 222 次事件，每次又让视口重拉 `/api/state`、重建整场景。
   *
   * 契约：
   *  - **不改变撤销语义**：一步撤销仍由调用方（`DocumentSession.runBatchTransaction`）
   *    负责，本方法只管通知/校验的合并；
   *  - 批次内 `edit()` 不逐次校验、不发事件；批次结束（成功或抛错）时按最终
   *    文档校验一次并最多发一个事件；
   *  - 若最终文档只剩荷载 / 工况 / 组合变化，事件带 `geometryChanged: false`，
   *    宿主据此跳过 `/api/state` 的全量几何重拉；其他变化保守地不加该字段；
   *  - 只读 `open()` 的事件在批次内同样被抑制，最外层结束时统一发出；
   *  - 嵌套调用只由最外层发一次事件；并发调用按到达顺序共用批次，当前
   *    工作台本身以串行写为主。
   */
  async runEditBatch<T>(fn: () => T | Promise<T>): Promise<T> {
    if (this.#pending !== undefined) {
      throw new Error(this.#runningMessage())
    }
    const store = this.#requireStore()
    const isOuter = this.#editBatchDepth === 0
    if (isOuter) {
      this.#editBatchStart = { store, document: store.documentV8() }
    }
    this.#editBatchDepth += 1
    try {
      return await fn()
    } finally {
      this.#editBatchDepth -= 1
      if (this.#editBatchDepth === 0) {
        const start = this.#editBatchStart
        this.#editBatchStart = undefined
        if (start !== undefined && this.#store !== undefined) {
          const currentStore = this.#store
          const after = currentStore.documentV8()
          // 没改文档（或外层没有发生任何写入）就不制造事件。回滚会经 open()
          // 换一份 store/文档，这里会如实发一次“已回到某状态”的通知。
          if (start.store !== currentStore || after !== start.document) {
            const issues = this.#collectIssues(currentStore)
            this.#documentIssues = issues
            this.#documentIssuesDirty = false
            this.#deps.emitDocumentChanged({
              invalidated: currentStore.affected(),
              issues,
              analysisBlocked: this.#analysisBlocked,
              ...(sameGeometryDocument(start.document, after) ? { geometryChanged: false } : {}),
            })
          }
        }
      }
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

    const selection = normalizeRunCaseSelection(options)

    /** 本次求解的日志出口：只做观测，回调抛错被 `emitSolveLog` 吞掉。 */
    const log = (level: SolveLogEntry['level'], scope: string, message: string): void => {
      emitSolveLog(options.onLog, () => this.#now(), level, scope, message)
    }
    const snapshot = store.documentV8()
    const requestedText =
      selection.caseName !== undefined
        ? `仅工况「${selection.caseName}」`
        : selection.caseNames !== undefined
          ? `所选 ${selection.caseNames.length} 个工况：` +
            selection.caseNames.map((name) => `「${name}」`).join('、')
          : `全部 ${(snapshot.loadCases ?? []).length} 个工况`
    log('info', 'run', `开始求解：文档「${snapshot.name}」，本次目标 ${requestedText}。`)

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
      derived = this.#deriveViaStore(store)
    } catch (error) {
      throw new Error(
        `派生失败，无法求解：${describeError(error)}`,
        { cause: error },
      )
    }

    // ── 3. 校验 IR ─────────────────────────────────────────────
    // 不传单元类型注册表：类型能力由求解器自己声明（`supportedTypes` +
    // 适配层的 `checkTypeSupport`），编排层没有、也不该有第二份声明。
    // 这里管的是与类型无关的自洽性：悬空引用、重复 id、自由度越界、组合引用坏工况。
    const model = derived.model
    // 与 `derivedModel()` 共用同一份 IR 校验缓存：同一 revision 下派生是纯函数，
    // 校验结论不会变；先跑 `run()` 时算出的结论，随后的只读查询直接命中。
    const modelIssues = this.#analysisValidation(store.revision, derived)
    // warning 不阻断求解（例如"给线性模型配了模态数"这类无意义配置），
    // 只把 error 当作"模型算不了"。校验报告本身仍保留 warning 供 check() 展示。
    const modelErrors = modelIssues.filter((issue) => issue.severity !== 'warning')
    if (modelErrors.length > 0) {
      throw new Error(
        `派生出的分析模型不自洽（${modelErrors.length} 项），拒绝求解：\n` +
          modelErrors.map(formatIssue).join('\n'),
      )
    }
    const documentWarnings = documentReport.issues.filter(
      (issue) => issue.severity === 'warning',
    ).length
    const modelWarnings = modelIssues.filter(
      (issue) => issue.severity === 'warning',
    ).length
    log(
      documentWarnings + modelWarnings > 0 ? 'warn' : 'info',
      'model',
      `模型检查与派生完成：${model.nodes.length} 个节点、` +
        `${(model.elements ?? []).length} 个单元、${(model.cases ?? []).length} 个工况；` +
        `文档 warning ${documentWarnings}、派生 warning ${modelWarnings}；` +
        `耗时 ${Math.max(0, this.#now() - startedAt)} ms。`,
    )

    // ── 3b. 分析类型 ───────────────────────────────────────────
    // 缺省 linear（旧 IR）。分派与"不要按工况叠加"由求解器执行；编排层只做
    // 一件求解器不该替它决定的事：模态 / 反应谱与 caseName 的语义冲突。
    // 模态不是"某工况的模态"、反应谱也不是"某工况的谱"（谱代表地面运动），
    // 静默忽略 caseName 会让调用方以为它生效了。
    // ADR-0024：分析类型在**工况**上。`AnalysisRun.analysisType` 是面向摘要的
    // "主导类型"（全线性 → linear；一种非线性 → 它；多种非线性共存 → 缺省）。
    const analysisType: AnalysisType | undefined = primaryAnalysisTypeOf(model)
    const nonStacking =
      analysisType !== undefined && NON_STACKING_ANALYSIS_TYPES.includes(analysisType)
    // ADR-0024 之后**分析类型在工况上**，所以"运行某一条模态工况"是合法请求：
    // 编排层按依赖图只跑这一条（模态不读荷载，但它本来就是一条独立工况）。
    // 旧模型级语义下这两条 guard 拦的是"给模态模型传荷载工况"——那种情况现在
    // 由编排层的"工况不存在"消息直接报出，不需要在这里猜。
    // 保留的判断只有一条：指定的工况名必须真的是一条**工况**（组合不算）。
    // 不再用"主导分析类型"去限制请求：模型里可以同时有线性/模态/屈曲工况，
    // 运行其中任意一条都是合法请求（它的类型由该工况自己决定）。
    const knownCaseNames = new Set((model.cases ?? []).map((item) => item.name))
    const unknownCases = (selection.selected ?? []).filter((name) => !knownCaseNames.has(name))
    if (unknownCases.length > 0) {
      const available = (model.cases ?? []).map((item) => JSON.stringify(item.name)).join('、')
      throw new Error(
        `工况 ${unknownCases.map((name) => JSON.stringify(name)).join('、')} ` +
          `不存在，无法只解该工况。当前模型有 ${(model.cases ?? []).length} 个工况：` +
          `${available || '（空）'}。`,
      )
    }

    // ── 4. 只解部分工况时的输入子集 ─────────────────────────────
    // 文档里带荷载组合是正常状态。只解某个工况时，把引用了未求解工况的组合
    // 交给求解器只会换来"组合引用了未求解的工况"的报错，等于逼用户先删组合；
    // 所以这里过滤掉它们。可按组合叠加的类型走按需派生（求解结果不带组合），
    // 过滤原因不再写进 AnalysisRun；非叠加类型才把跳过原因写进结果。
    //
    // 模态 / 屈曲 / 时程 / 几何非线性静力 / 弧长法 / P-Δ 根本**不按组合叠加**（见
    // NON_STACKING_ANALYSIS_TYPES）：它们的 `cases` 里不会出现组合，所以无论
    // 有没有 `caseName`，模型里的每条组合都必须记进 skippedCombinations。
    // 只在这一句里报告是不够的——漏报会让"组合少算了"表现成"结果完整"。
    //
    // 屈曲的 caseName 含义是"参考荷载工况"，时程 / 非线性 / 弧长法 / P-Δ 的 caseName
    // 含义是"选这一条工况"（非线性、弧长法与 P-Δ 的参考荷载只允许一个工况），
    // 过滤后正好只把它交给求解器。
    const solverInput = this.#solverInput(model, selection.selected, analysisType)

    // ── 5. 输入哈希 ────────────────────────────────────────────
    // 放在求解之前：算不出哈希就没有"结果绑定输入"的依据，
    // 那种情况下缓存结果等于制造一个无法判定的旧值。
    // 注意哈希的是**完整工况输入**（不含组合定义），不是下面过滤后的子集。
    // 组合按需派生，改组合不应让工况结果过期；完整 IR 哈希在 provenance 里。
    let inputHash: string
    try {
      inputHash = hashCaseAnalysisModel(model)
    } catch (error) {
      throw new Error(
        `分析模型无法校验输入，拒绝求解：${describeError(error)}` +
          '（结果必须绑定当前输入；无法校验时不能继续）',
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
    // 在**交给求解器之前**逐条记开始：内核一次调用解整批工况，编排层没有
    // 更细的逐工况时刻（日志是观测性，不去改求解器）。因此"开始"是真实的
    // 入队时刻，"结束"是内核返回后按结果状态表逐条判定的结论。
    const casesToLog =
      selection.selected === undefined
        ? (solverInput.model.cases ?? [])
        : (solverInput.model.cases ?? []).filter((loadCase) =>
            selection.selected?.includes(loadCase.name) === true,
          )
    for (const loadCase of casesToLog) {
      log(
        'info',
        `case:${loadCase.name}`,
        `工况「${loadCase.name}」（${analysisTypeLabel(caseAnalysisTypeOfCase(loadCase))}）开始。`,
      )
    }
    const requestedCaseCount =
      selection.selected === undefined
        ? (solverInput.model.cases ?? []).length
        : selection.selected.length
    log(
      'info',
      'solve',
      `交给求解器 ${solver.solverId}：` +
        `本次请求 ${requestedCaseCount} 个工况` +
        `${selection.selected === undefined ? '' : '（前置工况由编排层自动纳入）'}` +
        (nonStacking && (model.combinations ?? []).length > 0
          ? `；${(model.combinations ?? []).length} 个组合不适用于该分析类型。`
          : '。'),
    )
    let result: SolveResult
    try {
      result = await solver.solve(
        solverInput.model,
        {
          ...(selection.caseName === undefined ? {} : { caseName: selection.caseName }),
          ...(selection.caseNames === undefined ? {} : { caseNames: selection.caseNames }),
          // 工作台路径只解工况；组合在查看/验算时按需合成。
          includeCombinations: false,
        },
      )
    } catch (error) {
      throw new Error(
        `求解失败（求解器 ${solver.solverId}）：${describeError(error)}`,
        { cause: error },
      )
    }

    // 逐工况 / 逐组合的**结束**条目：状态表是唯一口径（求解器没返回状态表时
    // 只能说"求解器未返回状态表"，不能编造成完成）。
    const statuses: Readonly<Record<string, string>> = result.statuses ?? {}
    const problems: Readonly<Record<string, { readonly message?: unknown }>> =
      result.problems ?? {}
    // 只报告本次请求相关的工况：选中项 + 实际拿到状态/结果的前置工况。
    // 未选中的其它工况不在这里刷“没有返回结果”的警告——它们本来就不在本次
    // 请求范围内，否则选择少量工况时结束日志会被无关警告淹没。
    // 注意：求解器给**全部**声明工况都写了初始状态 `not-run`（未选的也是），
    // 所以部分求解时不能把所有 statuses 键都当成本次已处理的工况。
    const reportedNames = new Set<string>(selection.selected ?? [])
    if (selection.selected === undefined) {
      for (const name of Object.keys(statuses)) reportedNames.add(name)
    } else {
      for (const [name, status] of Object.entries(statuses)) {
        if (status !== 'not-run') reportedNames.add(name)
      }
      // 前置工况可能仍停在 `not-run` 但在 `problems` 里记录了失败/阻断原因，
      // 或者被选中工况通过 continuesFrom / modalCase / referenceCase / fromCase 间接依赖；
      // 补齐依赖闭包与 problems 键，避免前置未运行原因被静默隐藏。
      for (const name of Object.keys(problems)) reportedNames.add(name)
      const caseByName = new Map(
        (solverInput.model.cases ?? []).map((loadCase) => [loadCase.name, loadCase] as const),
      )
      const queue = [...reportedNames]
      while (queue.length > 0) {
        const current = queue.pop()!
        const loadCase = caseByName.get(current)
        if (loadCase === undefined) continue
        const deps: string[] = []
        if (typeof loadCase.continuesFrom === 'string' && loadCase.continuesFrom.length > 0) {
          deps.push(loadCase.continuesFrom)
        }
        const spec = loadCase.spec as unknown as Record<string, unknown> | undefined
        if (spec !== undefined && typeof spec === 'object' && spec !== null) {
          for (const key of ['modalCase', 'referenceCase', 'fromCase'] as const) {
            const target = spec[key]
            if (typeof target === 'string' && target.length > 0) deps.push(target)
          }
        }
        for (const dep of deps) {
          if (!reportedNames.has(dep)) {
            reportedNames.add(dep)
            queue.push(dep)
          }
        }
      }
    }
    for (const name of Object.keys(result.cases ?? {})) reportedNames.add(name)
    const casesToReport =
      selection.selected === undefined
        ? (solverInput.model.cases ?? [])
        : (solverInput.model.cases ?? []).filter((loadCase) =>
            reportedNames.has(loadCase.name),
          )
    let notRunCases = 0
    let failedCases = 0
    for (const loadCase of casesToReport) {
      const status = statuses[loadCase.name]
      const problemText =
        typeof problems[loadCase.name]?.message === 'string'
          ? String(problems[loadCase.name]?.message)
          : undefined
      if (status === 'finished') {
        log('info', `case:${loadCase.name}`, `工况「${loadCase.name}」完成。`)
      } else if (status === undefined) {
        // 旧求解器/测试替身可能不返回状态表：用结果里**有没有**该工况来判定，
        // 不能把"没有结果"说成"已完成"。
        if (Object.hasOwn(result.cases ?? {}, loadCase.name)) {
          log(
            'info',
            `case:${loadCase.name}`,
            `工况「${loadCase.name}」返回结果（求解器未返回状态表）。`,
          )
        } else {
          log(
            'warn',
            `case:${loadCase.name}`,
            `工况「${loadCase.name}」没有返回结果（求解器未返回状态表）。`,
          )
        }
      } else if (status === 'not-run') {
        notRunCases += 1
        log(
          'warn',
          `case:${loadCase.name}`,
          `工况「${loadCase.name}」未运行：${problemText ?? '求解器未给出原因'}。`,
        )
      } else {
        failedCases += 1
        log(
          'error',
          `case:${loadCase.name}`,
          `工况「${loadCase.name}」未完成（状态 ${status}）：${problemText ?? '求解器未给出原因'}。`,
        )
      }
    }
    // ── 7a. 结果契约：本次分析类型必须返回对应的判别结果 ─────────
    // v4 的结果是逐工况的判别联合（ADR-0024 §1）。求解器没返回对应 kind 时，
    // 编排层读到的是"没有诊断信息"——把它当成功缓存，等于用一份缺结果的模型
    // 冒充"算完了"。这里显式失败，错误里点名缺的是哪个字段（可操作）。
    const expectedOutcome: readonly [AnalysisType, CaseOutcome['kind'], string] | undefined =
      analysisType === 'nonlinear-static'
        ? ['nonlinear-static', 'nonlinear', 'nonlinear']
        : analysisType === 'p-delta'
          ? ['p-delta', 'p-delta', 'pDelta']
          : analysisType === 'arc-length'
            ? ['arc-length', 'arc-length', 'arcLength']
            : analysisType === 'response-spectrum'
              ? ['response-spectrum', 'response-spectrum', 'responseSpectrum']
              : undefined
    if (expectedOutcome !== undefined) {
      const [declared, kind, field] = expectedOutcome
      // 只在该类型的工况**至少有一条 finished** 时要求对应判别结果：
      // 该类型的工况全部失败时，失败原因已经在 statuses / problems 里，
      // 不是"求解器漏返回结果"；这时再报契约错误会掩盖真正的失败。
      const typeByCaseName = new Map((model.cases ?? []).map((item) => [item.name, item]))
      const hasCaseOfType = [...typeByCaseName.values()].some(
        (loadCase) => caseAnalysisTypeOfCase(loadCase) === declared,
      )
      let anyFinishedOfType = false
      for (const [caseName, status] of Object.entries(result.statuses)) {
        if (status !== 'finished') continue
        const loadCase = typeByCaseName.get(caseName)
        if (loadCase !== undefined && caseAnalysisTypeOfCase(loadCase) === declared) {
          anyFinishedOfType = true
          break
        }
      }
      // 状态表为空 = 这个求解器没有走编排层（直接返回结果），此时只能按模型
      // 声明的工况类型要求结果；状态表非空时以"该类型确实有 finished 工况"为准。
      const requireOutcome =
        hasCaseOfType && (anyFinishedOfType || Object.keys(result.statuses).length === 0)
      if (requireOutcome && firstOutcomeOfKind(result, kind) === undefined) {
        throw new Error(
          `求解器没有返回 ${field} 字段：分析类型是 ${declared}，` +
            '但结果里没有该分析类型的判别结果（ADR-0024 §1 的判别联合）。' +
            '编排层不会把它当成"算完了"缓存（那会用一份缺诊断的结果冒充成功）；' +
            '请检查求解器实现，或换一个声明支持该分析类型的求解器。',
        )
      }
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
    // 派生期已判定的"未实现假定"（rigidDiaphragm）也要进本次求解的警告：
    // 派生 warning 清单不一定出现在求解摘要里，只看结果会以为楼板按刚性隔板算过。
    for (const warning of derived.warnings) {
      if (warning.code === 'rigid-diaphragm-unimplemented') analysisWarnings.push(warning.message)
    }
    const nonlinear = firstOutcomeOfKind(result, 'nonlinear')?.nonlinear
    if (nonlinear !== undefined) {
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
    const pDelta = firstOutcomeOfKind(result, 'p-delta')?.pDelta
    if (pDelta !== undefined) {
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
    const arcLength = firstOutcomeOfKind(result, 'arc-length')?.arcLength
    if (arcLength !== undefined) {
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
    const spectrum = firstOutcomeOfKind(result, 'response-spectrum')?.responseSpectrum
    if (spectrum !== undefined) {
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
            '请增大反应谱所引用模态工况的 numModes，或在该反应谱工况上显式给出更大的 maxModes 后重算。',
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
      ...(analysisType === undefined ? {} : { analysisType }),
      derivedFingerprint: derived.fingerprint,
      result,
      elapsedMs: finishedAt - startedAt,
      // 与 elapsedMs 用同一时刻，避免两个时间相差一毫秒而让"算完了"与"耗时"对不上。
      ranAt: new Date(finishedAt).toISOString(),
      // 记录了 caseName 才分得清"完整求解"与"只解了某个工况但没有组合可跳过"——
      // 后者的字段集合否则与完整求解完全一致，界面无法如实标注。
      ...(selection.caseName === undefined ? {} : { caseName: selection.caseName }),
      // 组合是派生结果：线性静力等"可按组合叠加"的类型按需合成；模态/屈曲/
      // 时程/非线性/P-Δ/弧长法下组合本来就不适用，继续把原因写进
      // skippedCombinations（旧的 UI/工具口径不变）。
      ...(nonStacking ? {} : { combinationsDeferred: true }),
      ...(nonStacking && solverInput.skippedCombinations.length > 0
        ? { skippedCombinations: solverInput.skippedCombinations }
        : {}),
      // 结果可用但力学前提被突破时如实带出（缺省 = 没有警告，不是空数组）。
      ...(analysisWarnings.length > 0 ? { warnings: analysisWarnings } : {}),
    }

    // 本次求解已经覆盖到当前文档，纵向失效标记可以清了；
    // 下一次编辑的 `document-changed` 才能只报本轮的新影响面。
    log(
      failedCases > 0
        ? 'error'
        : notRunCases + analysisWarnings.length + documentWarnings > 0
          ? 'warn'
          : 'info',
      'run',
      `求解完成：总耗时 ${run.elapsedMs} ms；` +
        `工况完成 ${Object.keys(result.cases ?? {}).length} 项、未运行 ${notRunCases}、失败 ${failedCases}；` +
        `文档 warning ${documentWarnings}、分析 warning ${analysisWarnings.length}` +
        (nonStacking && solverInput.skippedCombinations.length > 0
          ? `；组合不适用（跳过 ${solverInput.skippedCombinations.length} 条）。`
          : '。'),
    )

    store.clearInvalidation()
    // B-03：返回值仍是**本次求解**（单工况 `caseName` 只含本批次，调用方靠它
    // 区分批次）；但结果缓存必须与磁盘同口径合并同一 inputHash 的旧结果，
    // 否则 `run({caseName})` 会把先前算好的工况从内存里抹掉。
    // 求解只产工况；第三方求解器若仍返回组合，在进入缓存/合并前先裁剪。
    const batch = deferCombinationsForLazy(run, model)
    const merge =
      this.#lastRun === undefined
        ? { run: batch, changedCases: [] as readonly string[] }
        : mergeRunsDetailed(this.#lastRun, batch, {
            keepUnchangedCombinationsOnFailure: true,
          })
    // 与旧结果合并后也可能带回旧组合；缓存槽同样裁剪为工况视图。
    const merged = deferCombinationsForLazy(merge.run, model)
    let cached: AnalysisRun
    let returned: AnalysisRun
    if (merged === batch) {
      // 完整求解且没有旧批次可合并：结果槽就是本批次。
      // 缓存与返回值用同一个对象，保持 `result() === run` 的对象身份契约。
      cached = annotateRun(batch, model)
      returned = cached
    } else {
      cached = annotateRun(merged, model)
      // 返回值只含本批次（完整性仍按当前模型声明标注，部分求解 complete=false）。
      returned = annotateRun(batch, model)
    }
    this.#lastRun = cached
    this.#lastRunModel = model
    // 先缓存再通知：订阅方在事件里调用 result() 时不应看到 undefined。
    this.#deps.emitResultChanged(cached)
    return returned
  }

  /* ───────────────────── 施工阶段：逐阶段求解 ───────────────────── */

  /**
   * 阶段化求解管线（与 {@link #execute} 并列，不改它）。
   *
   * 顺序与一次性求解一致：**检查 → 派生 → 校验 → 哈希 → 选求解器 → 逐阶段求解 → 累加**。
   *
   * ## 每阶段为什么是"独立解子模型"而不是"暖启动内核"
   *
   * 阶段子模型就是普通 IR（T1 已保证全局 id、全活动集、一个增量工况），任何线性
   * 求解器都能独立解。线性下 `K(E_k)·v_k = ΔF_k` 的 `v_k` 恰好是增量位移
   * （子模型没有初始应力，`f_eq` 由它自己扣），所以**不需要**内核懂阶段；
   * 刚体延伸与端力累加全在编排层（ADR-0022 §六：v1 线性阶段化不需要内核改动）。
   *
   * ## 纯激活阶段
   *
   * 没有荷载的阶段，增量恒为零。为了让端力/反力有**正确的逐单元元组长度**
   * （frame3d 12、shell4 24、link 12 由单元类型决定，编排层不重复这份表），
   * 这里用一个**空增量工况** `{ name: 阶段名 }` 求解该阶段子模型：数学上
   * `K·0 = 0`，不改变结果，却能让求解器按它自己的类型知识导出零端力。
   * 该空工况只用于取零增量；阶段的 `inputHash` 仍是不含空工况的子 IR 哈希。
   */
  async #executeStaged(
    store: StructModelStore,
    options: RunStagedOptions,
    startedAt: number,
  ): Promise<StagedAnalysisRun> {
    if (this.#analysisBlocked) throw this.#analysisBlockedError()

    const log = (level: SolveLogEntry['level'], scope: string, message: string): void => {
      emitSolveLog(options.onLog, () => this.#now(), level, scope, message)
    }
    const snapshot = store.documentV8()
    log('info', 'run', `开始逐阶段求解：文档「${snapshot.name}」。`)

    // ── 1. 模型检查（文档级 + 分析入口级，只拦 error） ────────────
    //
    // 为什么用 `validateForAnalysis` 而不是 `check()`：施工阶段有**分析入口级**
    // 门禁（例如 `deactivateGroups`/`deactivates`——内核 staged 只支持活动集
    // 单调增长），它们只在"要算"时才有意义，不属于文档能否存盘。P7.2 曾把它
    // 写在 `validateForAnalysis` 里但没有任何生产调用方，结果真机求解"成功"而
    // 拆除被静默忽略（inputHash 与无拆除相同）。这里把它接进阶段化求解入口，
    // 与派生层同一份校验实现，不另写一套条件。
    const analysisReport = validateForAnalysis(snapshot, {
      specializations: this.#specializations,
    })
    const analysisErrors = analysisReport.issues.filter(
      (issue) => issue.severity === 'error',
    )
    if (analysisErrors.length > 0) {
      throw new Error(
        `文档存在问题，已停止阶段化求解（${analysisErrors.length} 项 error）：\n` +
          analysisErrors.map(formatIssue).join('\n') +
          '\n施工阶段依赖文档的构件 / 荷载 / 支座定义；请先修正上述问题（可调用 check() 查看完整清单）。',
      )
    }

    // ── 2. 派生（同一条派生链；阶段子模型由 T1 产出） ─────────────
    let derived: DerivationResult
    try {
      derived = this.#deriveViaStore(store)
    } catch (error) {
      throw new Error(`派生失败，无法进行阶段化求解：${describeError(error)}`, { cause: error })
    }

    const fullModel = derived.model
    const stages = derived.stages
    if (stages === undefined) {
      throw new Error(
        'documentStages-missing: 文档没有施工阶段（documentStages 缺失或为空数组），' +
          '不存在"阶段化求解"。请先在文档里补上施工阶段，或改用 run() 做一次性分析——' +
          '把"没有阶段"当成"0 个阶段的阶段化运行"会让结果归属不可判定。',
      )
    }

    // ── 3. 分析类型：linear（逐阶段解）或 nonlinear-static（内核阶段求解） ──
    // 派生层已经对"没有阶段语义的类型 + 阶段"显式失败；这里再兜一层，因为文档的
    // analysisType 可能在 open 之后被编辑（派生期检查必然也拦）。
    const analysisType: AnalysisType = primaryAnalysisTypeOf(fullModel) ?? 'linear'
    if (analysisType !== 'linear' && analysisType !== 'nonlinear-static') {
      throw new Error(
        `stage-analysis-type-unsupported: 文档有施工阶段，但分析类型是 ${analysisType}；` +
          '阶段化只支持 linear（逐阶段线性增量）与 nonlinear-static' +
          '（内核 solve_staged_nonlinear：增量续算 + 单元出生 + 状态跨阶段）。' +
          '不会静默退回线性或一次性。',
      )
    }
    const stagedNonlinear = analysisType === 'nonlinear-static'

    // ── 4. 逐阶段 IR 校验（与 run() 对完整模型同一口径） ──────────
    // 非线性阶段子模型的工况带 gravity 是**合法**的（适配层翻成 `beginStage(gravity)`），
    // 所以逐阶段校验要显式声明 `staged`——一次性非线性仍必须拒绝它（见 validate.ts）。
    for (const stage of stages) {
      const report = stagedNonlinear
        ? validateAnalysisModel(stage.model, undefined, { staged: true })
        : validateAnalysisModel(stage.model)
      const errors = report.issues.filter((issue) => issue.severity !== 'warning')
      if (errors.length > 0) {
        throw new Error(
          `施工阶段「${stage.name}」的派生 IR 不自洽（${errors.length} 项），拒绝阶段化求解：\n` +
            errors.map(formatIssue).join('\n'),
        )
      }
    }
    log(
      'info',
      'model',
      `模型检查与派生完成：${stages.length} 个施工阶段、${fullModel.nodes.length} 个节点、` +
        `${(fullModel.elements ?? []).length} 个单元；耗时 ${Math.max(0, this.#now() - startedAt)} ms。`,
    )

    // ── 5. 阶段输入哈希（放在求解之前：算不出哈希就没有结果绑定的依据） ──
    let inputHash: string
    try {
      inputHash = hashStagedAnalysis(stages)
    } catch (error) {
      throw new Error(
        `阶段子模型无法计算阶段哈希，拒绝阶段化求解：${describeError(error)}` +
          '（阶段结果按 hashStagedAnalysis 绑定输入，算不出哈希就无法判断结果是否过期）',
        { cause: error },
      )
    }

    // ── 6. 选求解器：整次运行共用一个 ────────────────────────────
    // 用**完整模型**选：阶段子模型是它的子集，能算完整模型的求解器必然能算各阶段；
    // 反之若只用第 1 阶段选，可能选中一个算不了后期壳单元的求解器。
    const pick = options.solverId === undefined
      ? this.#deps.solvers.pick(fullModel)
      : this.#deps.solvers.pick(fullModel, { preferredId: options.solverId })
    if (!pick.ok) {
      throw new Error(`无法选定求解器（${pick.reason}）：${pick.message}`)
    }
    const solver = pick.solver

    // ── 7. 非线性阶段：整条序列交给内核（不做逐阶段 solve + 累加） ──
    if (stagedNonlinear) {
      return await this.#executeStagedNonlinear({
        derived,
        fullModel,
        stages,
        solver,
        inputHash,
        startedAt,
        store,
      })
    }

    // ── 7'. 线性阶段：逐阶段求解 + 累加（T2，行为不变） ─────────────
    let accumulator = emptyStagedAccumulator(fullModel)
    const stageResults: StagedStageResult[] = []
    for (const stage of stages) {
      log(
        'info',
        `stage:${stage.name}`,
        `阶段「${stage.name}」（第 ${stageResults.length + 1}/${stages.length} 个）开始：` +
          `新增 ${stage.elements.length} 个单元、${stage.members.length} 个构件。`,
      )
      const hasLoadCase = (stage.model.cases ?? []).length > 0
      // 纯激活阶段：用空增量工况求零增量（见本方法 JSDoc 的"纯激活阶段"）。
      const solveModel: AnalysisModel = hasLoadCase
        ? stage.model
        : {
            ...stage.model,
            cases: [
              {
                name: stage.name,
                type: 'linear-static',
                spec: { type: 'linear-static' },
              },
            ],
          }

      let stageResult: SolveResult
      try {
        stageResult = await solver.solve(solveModel)
      } catch (error) {
        throw new Error(
          `施工阶段「${stage.name}」（第 ${stageResults.length + 1} 个）求解失败` +
            `（求解器 ${solver.solverId}）：${describeError(error)}`,
          { cause: error },
        )
      }

      const step = accumulateStagedStage({
        fullModel,
        stage,
        stageResult,
        previous: accumulator,
      })
      stageResults.push(step.result)
      accumulator = step.next
      log(
        step.result.warnings.length > 0 ? 'warn' : 'info',
        `stage:${stage.name}`,
        `阶段「${stage.name}」完成（${step.result.warnings.length} 条提示）。`,
      )
    }

    const finishedAt = this.#now()
    const warnings = stageResults.flatMap((stage) => stage.warnings)
    log(
      warnings.length > 0 ? 'warn' : 'info',
      'run',
      `逐阶段求解完成：总耗时 ${finishedAt - startedAt} ms；` +
        `${stageResults.length} 个阶段、${warnings.length} 条提示。`,
    )
    const run: StagedAnalysisRun = {
      solverId: solver.solverId,
      inputHash,
      dofs: fullModel.dofs,
      derivedFingerprint: derived.fingerprint,
      stages: stageResults,
      elapsedMs: finishedAt - startedAt,
      // 与 elapsedMs 用同一时刻，避免"算完了"与耗时对不上。
      ranAt: new Date(finishedAt).toISOString(),
      ...(warnings.length > 0 ? { warnings } : {}),
    }

    // 本次阶段化运行已经覆盖到当前文档，纵向失效标记可以清了
    // （与 #execute 同一语义：编辑之后的下一次 document-changed 才报新影响面）。
    store.clearInvalidation()
    this.#lastStagedRun = run
    return run
  }

  /**
   * **非线性阶段**求解（ADR-0022 §六，T3）：把整条阶段序列交给求解器的
   * `solveStaged`，一次算完，再把内核的**累计量**翻译成 `StagedAnalysisRun`。
   *
   * ## 为什么不能复用 T2 的"逐阶段 solve + 累加"
   *
   * T2 的线性路径成立的前提是叠加原理：`K(E_k)·Δu_k = ΔF_k`，各阶段相互独立。
   * 非线性下两个前提都没了：
   *  - 新单元的**安装构形** `u_act` 是"阶段起点位移在该单元自由度上的采样"，
   *    只有内核知道（它要在每阶段起点做刚体延伸）；
   *  - 塑性铰的 `θp` 要跨阶段累积。
   * 逐阶段 `solve` 会让新单元"一出生就带着前期变形"（ADR-0022 §八 算例 C 的
   * 100/100 而不是 150/50），而且每个阶段从零屈服。所以这里必须调
   * `solveStaged`；求解器没有这个能力时**显式失败**，不退回逐阶段解。
   *
   * ## 累计 / 增量
   *
   * 内核逐阶段给的是**阶段末累计**（同一套全局自由度上的位移/反力）。本方法：
   *  - `cumulative` 直接用内核值；
   *  - `incremental` = 本阶段累计 − 上一阶段累计。⚠️ 与线性路径的
   *    `incremental` 有一处**口径差别**：线性路径的新结点增量"不含刚体延伸"
   *    （编排层自己算了安装位移场），而内核不导出 `u_act`，所以非线性路径的
   *    新结点增量里**含**安装位移。差别只影响新结点，且 `cumulative` 两者一致；
   *    详见 `services.ts` 中 `StagedStageQuantities.displacements` 的说明。
   *
   * ## 端力
   *
   * 内核 Rust 侧有 `StagedNonlinearStageResult.element_forces`，但当前 wasm
   * 绑定还没导出（见 `FemrsStagedResult.elementForces`）。这里**缺省 + 警告**，
   * 不补 0、也不在外部按位移复算（共旋端力取决于 `u_act` 与塑性状态）。
   */
  async #executeStagedNonlinear(args: {
    readonly derived: DerivationResult
    readonly fullModel: AnalysisModel
    readonly stages: readonly DerivedStage[]
    readonly solver: StructSolverService
    readonly inputHash: string
    readonly startedAt: number
    readonly store: StructModelStore
  }): Promise<StagedAnalysisRun> {
    const { fullModel, stages, solver } = args
    const solveStaged = solver.solveStaged
    if (solveStaged === undefined) {
      throw new Error(
        `stage-solver-capability-missing: 求解器 ${solver.solverId} 没有 solveStaged 能力，` +
          '无法做「施工阶段 + nonlinear-static」。非线性阶段化必须由求解器**一次**推进' +
          '整条路径（单元出生 + 安装构形 + 状态跨阶段）；逐阶段调用 solve 会丢掉 u_act 与' +
          '塑性铰状态，得到"新构件一出生就带着前期变形"的假结果。' +
          '请换一个声明 solveStaged 的求解器（femrs 适配层已提供）。',
      )
    }

    let staged
    try {
      staged = await solveStaged.call(solver, {
        model: fullModel,
        stages: stages.map((stage) => ({ name: stage.name, model: stage.model })),
      })
    } catch (error) {
      throw new Error(
        `施工阶段非线性求解失败（求解器 ${solver.solverId}）：${describeError(error)}`,
        { cause: error },
      )
    }
    if (staged.stages.length !== stages.length) {
      throw new Error(
        `求解器返回 ${staged.stages.length} 个阶段结果，输入是 ${stages.length} 个阶段：` +
          '阶段结果无法按顺序对应，拒绝按错位的数据拼阶段结果。',
      )
    }

    const dofs = fullModel.dofs
    const total = fullModel.nodes.length * dofs
    // 显式标注宽类型：内核结果数组是 `Float64Array<ArrayBufferLike>`，
    // 而 `new Float64Array(n)` 在 TS 5.7 的 lib 里是 `Float64Array<ArrayBuffer>`。
    let previousDisplacements: Float64Array = new Float64Array(total)
    /** 上一阶段的累计反力；某阶段求解器没给反力后保持 `undefined`（缺省 ≠ 0）。 */
    let previousReactions: Float64Array | undefined = new Float64Array(total)
    const stageResults: StagedStageResult[] = []

    for (const [index, stage] of stages.entries()) {
      const outcome = staged.stages[index]
      if (outcome === undefined) {
        throw new Error(
          `求解器没有返回第 ${index + 1} 个施工阶段「${stage.name}」的结果（内部缺陷：阶段数已核对）。`,
        )
      }
      if (outcome.displacements.length !== total) {
        throw new Error(
          `施工阶段「${stage.name}」的位移数组长度 ${outcome.displacements.length} 与完整模型` +
            `（${fullModel.nodes.length} 个结点 × ${dofs} 自由度 = ${total}）不一致：` +
            '不能按错位的数据出阶段结果。',
        )
      }
      const warnings: string[] = []
      if (outcome.endForces === undefined) {
        warnings.push(
          `施工阶段「${stage.name}」：求解器没有提供阶段端力（可能使用了旧 femrs 产物，` +
            '或本模型含 u_act 单元；这类多阶段序列的端力暂不映射）。累计端力不可用' +
            '（缺省 ≠ 端力为 0）。',
        )
      }

      // ── 位移：内核给累计，增量由相邻阶段相减 ──────────────────
      const cumulativeDisplacements = outcome.displacements
      const incrementalDisplacements = new Float64Array(total)
      for (let position = 0; position < total; position++) {
        incrementalDisplacements[position] =
          (cumulativeDisplacements[position] ?? 0) - (previousDisplacements[position] ?? 0)
      }

      // ── 反力：内核同样给累计；增量需要上一阶段的反力 ───────────
      let cumulativeReactions: Float64Array | undefined
      let incrementalReactions: Float64Array | undefined
      const rawReactions = outcome.reactions
      if (rawReactions === undefined) {
        warnings.push(
          `施工阶段「${stage.name}」：求解器没有导出反力（reactions），` +
            '本阶段累计反力与增量反力不可用（缺省 ≠ 反力为 0）。',
        )
      } else if (rawReactions.length !== total) {
        throw new Error(
          `施工阶段「${stage.name}」的反力数组长度 ${rawReactions.length} 与完整模型` +
            `（${total} 自由度）不一致。`,
        )
      } else {
        cumulativeReactions = rawReactions
        if (previousReactions === undefined) {
          warnings.push(
            `施工阶段「${stage.name}」：前序阶段缺反力，本阶段增量反力不完整，因此不给出（缺省 ≠ 0）。`,
          )
        } else {
          const diff = new Float64Array(total)
          for (let position = 0; position < total; position++) {
            diff[position] = (rawReactions[position] ?? 0) - (previousReactions[position] ?? 0)
          }
          incrementalReactions = diff
        }
      }

      // ── 端力：产物导出后按累计口径给出（当前产物没有；见方法 JSDoc） ──
      const cumulativeEndForces = outcome.endForces

      // 阶段结果：`cases` 放**本阶段增量**（与线性路径同口径），
      // provenance 指向整条阶段序列（非线性没有"单阶段独立求解"这回事）。
      const cases: Record<string, CaseOutcome> = Object.create(null) as Record<string, CaseOutcome>
      cases[stage.name] = {
        kind: 'static',
        result: {
          displacements: incrementalDisplacements,
          ...(incrementalReactions === undefined ? {} : { reactions: incrementalReactions }),
        },
      }
      const stageResult: SolveResult = {
        cases,
        combinations: {},
        provenance: staged.provenance,
        statuses: { [stage.name]: 'finished' },
        problems: {},
      }

      const cumulative: StagedStageQuantities = {
        displacements: cumulativeDisplacements,
        ...(cumulativeReactions === undefined ? {} : { reactions: cumulativeReactions }),
        ...(cumulativeEndForces === undefined ? {} : { endForces: cumulativeEndForces }),
      }
      const incremental: StagedStageQuantities = {
        displacements: incrementalDisplacements,
        ...(incrementalReactions === undefined ? {} : { reactions: incrementalReactions }),
      }

      stageResults.push({
        stageId: stage.stage.id,
        name: stage.name,
        inputHash: hashAnalysisModel(stage.model),
        members: stage.members,
        elements: stage.elements,
        activeElements: stage.model.elements.map((element) => element.id),
        result: stageResult,
        cumulative,
        incremental,
        iterations: outcome.iterations,
        warnings,
      })
      previousDisplacements = cumulativeDisplacements
      previousReactions = cumulativeReactions
    }

    const finishedAt = this.#now()
    const warnings = stageResults.flatMap((stage) => stage.warnings)
    const run: StagedAnalysisRun = {
      solverId: solver.solverId,
      inputHash: args.inputHash,
      dofs: fullModel.dofs,
      derivedFingerprint: args.derived.fingerprint,
      stages: stageResults,
      elapsedMs: finishedAt - args.startedAt,
      ranAt: new Date(finishedAt).toISOString(),
      ...(warnings.length > 0 ? { warnings } : {}),
    }
    args.store.clearInvalidation()
    this.#lastStagedRun = run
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
   * 一次文档校验，只取问题清单（供 `open` / `edit` 事件与 `documentIssues()` 使用）。
   *
   * ADR-0097：编辑事件走 `deferLoadTransferGeometry: true` 的快速校验槽（不跑导荷切分
   * 几何预检），与 `check()` / `run()` 的完整校验缓存**物理分开**，绝不把跳过导荷预检
   * 的缓存当成完整校验报告复用。校验器违约抛错时不缓存并折叠成可操作 issue。
   */
  #collectIssues(store: StructModelStore): readonly DocumentIssue[] {
    try {
      return this.#documentValidation(store, true).issues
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

  /**
   * 当前文档的校验报告；同一 `(revision, 特化注册表)` 只真的跑一次校验器。
   *
   * 缓存键必须带注册表指纹（见 {@link DocumentValidationEntry}）：只按 revision
   * 会让后装载的特化插件在同一个 revision 里被"看不见"，破坏活表契约。
   *
   * 失败（校验器抛错）不写缓存、但**计入 miss / validations**：那条路径每次都要
   * 重新尝试，统计必须如实反映"校验器真的被调用了"。
   */
  #documentValidation(
    store: StructModelStore,
    deferLoadTransferGeometry = false,
  ): DocumentValidationReport {
    const revision = store.revision
    const specializations = this.#specializationSignature()
    const index = this.#documentValidations.findIndex(
      (entry) =>
        entry.revision === revision &&
        entry.specializations === specializations &&
        entry.deferLoadTransferGeometry === deferLoadTransferGeometry,
    )
    const cached = index === -1 ? undefined : this.#documentValidations[index]
    if (cached !== undefined) {
      // 命中移到末尾：LRU 淘汰的是"最久没被读过"的那一版。
      this.#documentValidations.splice(index, 1)
      this.#documentValidations.push(cached)
      this.#documentValidationHits += 1
      return cached.report
    }

    this.#documentValidationMisses += 1
    this.#documentValidationRuns += 1
    // v7 文档的**打开 / 校验边界**：v7 校验器 + 投影后补齐的内容层规则，
    // 与 `StructModelStore.open` 同一条路径（不再从这里投影 v6 给 v6 校验器）。
    const issues = validateDocumentForOpen(
      store.documentV8(),
      { specializations: this.#specializations },
      { deferLoadTransferGeometry },
    )
    const report: DocumentValidationReport = {
      ok: !issues.some((issue) => issue.severity === 'error'),
      issues,
    }
    this.#documentValidations.push({ revision, specializations, deferLoadTransferGeometry, report })
    while (this.#documentValidations.length > VALIDATION_CACHE_ENTRIES) {
      this.#documentValidations.shift()
    }
    return report
  }

  /**
   * IR 校验结论；同一 revision 只真的跑一次 `validateAnalysisModel`。
   *
   * 与 IR 缓存同键（revision）是安全的：派生是纯函数，同一 revision 下
   * 派生出的 model 与它的校验结论都不会变。失败结论（有 error）同样缓存——
   * 坏文档的结论在修好之前不会变，每次重算 284 ms 没有诊断价值。
   */
  #analysisValidation(
    revision: number,
    derived: DerivationResult,
  ): readonly ValidationIssue[] {
    const index = this.#analysisValidations.findIndex((entry) => entry.revision === revision)
    const cached = index === -1 ? undefined : this.#analysisValidations[index]
    if (cached !== undefined) {
      this.#analysisValidations.splice(index, 1)
      this.#analysisValidations.push(cached)
      this.#analysisValidationHits += 1
      return cached.issues
    }

    this.#analysisValidationMisses += 1
    this.#analysisValidationRuns += 1
    const issues = validateAnalysisModel(derived.model).issues
    this.#analysisValidations.push({ revision, issues })
    while (this.#analysisValidations.length > VALIDATION_CACHE_ENTRIES) {
      this.#analysisValidations.shift()
    }
    return issues
  }

  /**
   * 特化注册表的指纹（文档校验缓存的第二个键）。
   *
   * 只拼接校验器真正读取的信息：登记了哪些特化 id、每个特化声明了哪些分组
   * kind。校验器用 `has(id)` / `findGroupKind(kind)` / `groupKinds()` 判断
   * "缺插件"与"能不能解释 attributes"，这些都由指纹覆盖。
   * 注册表通常只有个位数条目，计算代价远小于 984 ms 的文档校验。
   */
  #specializationSignature(): string {
    const parts: string[] = []
    for (const specialization of this.#specializations.list()) {
      parts.push(specialization.id)
      for (const groupKind of specialization.groupKinds ?? []) {
        parts.push(`${specialization.id}/${groupKind.kind}`)
      }
    }
    return parts.join('\u0000')
  }

  /** 当前文档派生的结果；缓存有效时直接返回。 */
  #currentDerived(): DerivationResult {
    const store = this.#requireStore()
    // 防御性守卫：正常路径已在 `#execute` / `runChecks` 提前拒绝；
    // 走到这里说明有新的调用方绕过了那两处，给出与它们同一条可操作消息，
    // 而不是把 store 的 "analysis-blocked:" 更底层的文案漏出去。
    if (this.#analysisBlocked) throw this.#analysisBlockedError()
    if (
      !this.#derivedDirty &&
      this.#derived !== undefined &&
      this.#derivedRevision === store.revision
    ) {
      return this.#derived
    }
    return this.#deriveViaStore(store)
  }

  /**
   * 用 store 派生一次并**记录它属于哪一版文档**（三个写缓存的入口共用）。
   *
   * 单独成函数是为了让"缓存属于哪个 revision"只有一个赋值点：
   * 漏记一处，`#currentDerived` 就会在编辑后继续返回上一版 IR。
   */
  #deriveViaStore(store: StructModelStore): DerivationResult {
    const derived = store.derive()
    this.#derived = derived
    this.#derivedDirty = false
    this.#derivedRevision = store.revision
    return derived
  }

  /**
   * 当前文档的**完整派生结果**（只读出口，按 `store.revision` 缓存）。
   *
   * 与 {@link derivedModel} 共用同一份缓存：框架应力、设计插件、结果持久化
   * 与 `/api/state` / `/api/struct/state` 的读路径都从这里取 IR，一次编辑只
   * 派生一次（10 万构件全量派生 1.84 s，重复派生是首屏与刷新慢的主因）。
   *
   * **不写 store 状态**：刻意不调 `store.derive()`（那会刷新 store 的派生缓存
   * 并重建依赖图）；这里走 `store.deriveReadOnly()`——它直接用仓库内部的 v7
   * 文档调用 `deriveAnalysisModelV7`，store 的文档、命令栈、派生缓存、依赖图
   * 都不变，也不发事件。
   *
   * 早先这里先把整份文档投影成 v6（10 万构件实测约 0.35 s）、再按坐标容差
   * 重新给分析结点发号。Phase 3 起仓库内部是 v7，读路径直接消费 v7 文档，
   * 不再经过 `snapshot()` / v6 投影（`derivedModel()` / `/api/state` /
   * `/api/struct/state` / 框架应力都经由本方法）。
   *
   * 打开文档时 store 的构造函数已经派生过一次（依赖图需要它），`open()` 会把
   * 这份结果接到 `#derived`；所以紧随其后的首次读路径直接命中，不会在同一
   * revision 上再跑一遍全量派生。编辑后 `#derived` 与 `store.derived` 都换版，
   * 首次读才走 `store.deriveReadOnly()`。
   *
   * ## 失效口径
   *
   * 只有 `store.revision` 相同才复用缓存：命令 / 撤销 / 重做 / 换文档都会让
   * revision 变化，旧 IR 不可能被当成当前文档的答案。不依赖调用方记得调用
   * `#invalidateDerived()`。
   *
   * @throws 未打开文档 / `analysisBlocked` / 派生失败时抛出可操作错误。
   *   读路径（`/api/state` 等）自己降级成 `derivationError`；`derivedModel()`
   *   则把失败折成 `undefined`（查询不抛）。
   */
  derivation(): DerivationResult {
    const store = this.#requireStore()
    if (this.#analysisBlocked) throw this.#analysisBlockedError()
    // 求解管线刚算过、或打开时 store 构造函数已经算过、且是同一版文档：
    // 直接复用，省一次全量派生。
    if (
      !this.#derivedDirty &&
      this.#derived !== undefined &&
      this.#derivedRevision === store.revision
    ) {
      return this.#derived
    }
    if (this.#readDerived !== undefined && this.#readDerivedRevision === store.revision) {
      return this.#readDerived
    }
    // Phase 4：只读派生直接消费 store 内部的 v7 文档（`deriveReadOnly`），
    // 不再把整份文档投影成 v6 再派生。IR 形状不变（`DerivationResult`），
    // 读路径因此只派生一次、snapshot 0 次（10 万构件上省掉一次整份 v6 投影）。
    const derived = store.deriveReadOnly(store.rules)
    this.#readDerived = derived
    this.#readDerivedRevision = store.revision
    return derived
  }

  /** 当前文档的单调修订号；未打开文档时 `undefined`（见 `StructModelStore.revision`）。 */
  revision(): number | undefined {
    return this.#store?.revision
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
    const revision = this.#store.revision
    if (this.#inputHashRevision === revision && this.#inputHash !== undefined) {
      return this.#inputHash
    }
    try {
      // 结果槽只绑定工况输入：组合是按需派生的，改组合不应让已经算好的工况过期。
      // 完整 IR（含组合）的哈希仍由求解 provenance 记录。
      const hash = hashCaseAnalysisModel(this.#currentDerived().model)
      this.#inputHash = hash
      this.#inputHashRevision = revision
      return hash
    } catch {
      return undefined
    }
  }

  /**
   * 当前文档的阶段输入哈希；算不出来（没有阶段 / 派生失败）时返回 `undefined`。
   *
   * 与 {@link #currentInputHash} 是**两套哈希**：一次性用 `hashCaseAnalysisModel(工况输入)`，
   * 阶段化用 `hashStagedAnalysis(有序阶段子模型)`。两者刻意不能互相顶替。
   */
  #currentStagedInputHash(): string | undefined {
    if (this.#store === undefined) return undefined
    if (this.#analysisBlocked) return undefined
    const revision = this.#store.revision
    if (
      this.#stagedInputHashRevision === revision &&
      this.#stagedInputHash !== undefined
    ) {
      return this.#stagedInputHash
    }
    try {
      const stages = this.#currentDerived().stages
      if (stages === undefined) return undefined
      const hash = hashStagedAnalysis(stages)
      this.#stagedInputHash = hash
      this.#stagedInputHashRevision = revision
      return hash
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
   *    - 未选择工况：原样返回完整 IR，不做任何复制（完整求解行为不变）；
   *    - 选择了工况（单条 `caseName` 或批量 `caseNames`）：**滤掉**引用了
   *      未选工况的组合——它们交出去只会让求解器报"组合引用了未求解的工况"，
   *      等于逼用户先删组合。
   *      滤掉的组合连原因一起返回；按需模式下调用方不把求解阶段的组合跳过写入
   *      `AnalysisRun`（组合改由查看/验算时判定），因此 `combinationsDeferred`
   *      结果里 `skippedCombinations` 缺省。
   *  - **不按组合叠加的类型**（{@link NON_STACKING_ANALYSIS_TYPES}，含 arc-length / p-delta）：
   *    组合一律不交给求解器，**无论是否给 `caseName`**；模型里的每条组合都带
   *    {@link NON_STACKING_COMBINATION_REASON} 记进 `skippedCombinations`。
   *    这类分析的结果里本来就不会出现组合，不报告就等于"组合静默消失"。
   *
   * `inputHash` 仍按**工况输入**算（见 `#execute`），所以这里的过滤不会影响
   * "结果相对文档是否过期"的判定。
   *
   * **不裁剪 `cases`**：请求工况的前置（屈曲的 referenceCase、反应谱的 modalCase、
   * 续算链等）必须随模型一起交给编排层，由它按依赖图自动纳入。
   *
   * @param selectedCaseNames `undefined` = 全部工况；否则为已校验存在性的选中工况。
   * @param analysisType 本次求解的分析类型（调用方已归一化：缺省即 linear）。
   */
  #solverInput(
    model: AnalysisModel,
    selectedCaseNames: readonly string[] | undefined,
    analysisType: AnalysisType | undefined,
  ): SolverInput {
    const combinations = model.combinations ?? []
    const nonStacking = analysisType !== undefined && NON_STACKING_ANALYSIS_TYPES.includes(analysisType)
    // 不叠加的组合：先全部记成"分析类型不叠加"，再按选择分支补充工况过滤。
    const skippedCombinations: SkippedCombination[] = nonStacking
      ? combinations.map((combination) => ({
          name: combination.name,
          reason: NON_STACKING_COMBINATION_REASON,
        }))
      : []

    if (selectedCaseNames === undefined) {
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

    // 只保留"分项全部在本次选择内"的组合：其余组合引用了这次不跑的工况，
    // 编排层不会合成它们，这里先把原因记进 skippedCombinations（结果缺项必须有解释）。
    const selected = new Set(selectedCaseNames)
    const keptCombinations: DocumentLoadCombination[] = []
    if (!nonStacking) {
      for (const combination of combinations) {
        const unsolved = Object.keys(combination.factors).filter((name) => !selected.has(name))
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
        ...(model.combinations === undefined ? {} : { combinations: keptCombinations }),
      },
      skippedCombinations,
    }
  }

  #invalidateDerived(): void {
    this.#derived = undefined
    this.#derivedDirty = true
    this.#derivedRevision = undefined
    // 只读出口的缓存也属于旧 revision：虽然它自带 revision 校验，这里一并清掉
    // 可以保证"文档换了 → 不再持有旧 IR 的任何引用"。
    this.#readDerived = undefined
    this.#readDerivedRevision = undefined
    // 哈希跟 IR 属于同一版文档：IR 缓存失效时一并清掉，避免持有旧哈希。
    this.#inputHash = undefined
    this.#inputHashRevision = undefined
    this.#stagedInputHash = undefined
    this.#stagedInputHashRevision = undefined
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

/* ───────────────── 施工阶段：增量累加（ADR-0022 §三） ───────────────── */

/**
 * 端力表的"逐单元段"（累加用）。
 *
 * `values` 是该单元的端力元组（frame3d 12 个、shell4 全局 24 个……），长度由
 * 单元类型决定；`basis` / `type` 原样取自求解器的端力表，编排层**不解释数值**，
 * 只按分量累加。
 */
interface StagedEndForceSegment {
  readonly values: readonly number[]
  readonly type: string
  readonly basis: ElementEndForceBasis
}

/** 阶段之间的累计状态。 */
interface StagedAccumulator {
  /** 阶段末的累计位移（完整模型布局）。 */
  readonly totalDisplacements: Float64Array
  /** 已激活结点 id（上一阶段末的活动集）。 */
  readonly activeNodeIds: ReadonlySet<number>
  /** 累计反力；某阶段求解器没导出反力后**保持 `undefined`**（缺省 ≠ 0）。 */
  readonly cumulativeReactions: Float64Array | undefined
  /** 累计端力（按单元 id）；某阶段端力不可用后保持 `undefined`。 */
  readonly cumulativeEndForces: ReadonlyMap<number, StagedEndForceSegment> | undefined
}

/** 第 1 阶段之前的空累计状态（没有任何已建结构）。 */
function emptyStagedAccumulator(fullModel: AnalysisModel): StagedAccumulator {
  return {
    totalDisplacements: new Float64Array(fullModel.nodes.length * fullModel.dofs),
    activeNodeIds: new Set(),
    cumulativeReactions: new Float64Array(fullModel.nodes.length * fullModel.dofs),
    cumulativeEndForces: new Map(),
  }
}

/**
 * 把第 k 阶段子模型的求解结果累加成 {@link StagedStageResult}。
 *
 * ## 公式（ADR-0022 §三）
 *
 * ```text
 * v_k = 子模型解（K(E_k)·v_k = ΔF_k）        → Δu_k
 * a_k = 安装位移场（已建结点 u_{k-1}；新结点 = 刚体延伸）
 * u_k = a_k + Δu_k
 * Δf_{e,k} = 子模型端力（= K_e·Δu_k − f_eq,e,k）
 * f_{e,k} = f_{e,k-1} + Δf_{e,k}            （新单元 f_{e,k-1} = 0）
 * ```
 *
 * `incremental.displacements` 就是散射后的 `Δu_k`：对新结点而言它是**相对安装
 * 构形**的变形，不含刚体延伸（刚体延伸在 `cumulative` 里）。
 *
 * ## 显式失败（不静默）
 *
 * - 活动集不单调（后一阶段少了已建结点/单元）：派生出错，拒绝继续；
 * - 位移数组长度与阶段子模型对不上：求解器违反契约，拒绝按错位累加；
 * - 新结点既不在已建结构里、也接不到已建结构：无应力安装构形无定义（派生本应
 *   用 `stage-island` 拦下，这里再兜一层）。
 */
function accumulateStagedStage(args: {
  readonly fullModel: AnalysisModel
  readonly stage: DerivedStage
  readonly stageResult: SolveResult
  readonly previous: StagedAccumulator
}): { readonly result: StagedStageResult; readonly next: StagedAccumulator } {
  const { fullModel, stage, stageResult, previous } = args
  const dofs = fullModel.dofs
  const stageModel = stage.model
  const total = fullModel.nodes.length * dofs
  const warnings: string[] = []

  const fullIndex = new Map<number, number>()
  fullModel.nodes.forEach((node, index) => fullIndex.set(node.id, index))
  const coords = new Map<number, readonly [number, number, number]>()
  for (const node of fullModel.nodes) coords.set(node.id, node.coords)

  // ── 活动集单调性：拆除 / 钝化不在 v1，后一阶段不能少掉已建构件 ──
  const stageNodeIds = new Set(stageModel.nodes.map((node) => node.id))
  for (const nodeId of previous.activeNodeIds) {
    if (!stageNodeIds.has(nodeId)) {
      throw new Error(
        `施工阶段「${stage.name}」的活动结点集不是前一阶段的超集（缺少结点 ${nodeId}）；` +
          'v1 不支持拆除 / 钝化，阶段子模型只能"只增不减"。请报告派生缺陷或检查 documentStages。',
      )
    }
  }
  const stageElementIds = new Set(stageModel.elements.map((element) => element.id))
  if (previous.cumulativeEndForces !== undefined) {
    for (const elementId of previous.cumulativeEndForces.keys()) {
      if (!stageElementIds.has(elementId)) {
        throw new Error(
          `施工阶段「${stage.name}」的活动单元集不是前一阶段的超集（缺少单元 ${elementId}）；` +
            'v1 不支持拆除 / 钝化，端力无法按单元 id 累加。',
        )
      }
    }
  }

  // ── 本阶段增量工况 ─────────────────────────────────────────────
  const stageOutcome = stageResult.cases[stage.name]
  if (stageOutcome === undefined) {
    const available = Object.keys(stageResult.cases)
    throw new Error(
      `求解器没有返回施工阶段「${stage.name}」的增量工况结果` +
        (available.length === 0
          ? '（结果里没有任何工况）'
          : `（结果里有：${available.map((name) => JSON.stringify(name)).join('、')}）`) +
        '；阶段结果按阶段名取增量，名字对不上就无法把增量归到正确的阶段。',
    )
  }
  // 阶段增量必须是**静力类**结果（位移 / 反力 / 端力）；模态 / 时程结果的
  // 位移不是"加载到本阶段末的增量"，不能拿来累加。
  const stageCase = staticResultOf(stageOutcome)
  if (stageCase === undefined) {
    throw new Error(
      `施工阶段「${stage.name}」的结果是 ${stageOutcome.kind}（不是静力类）：` +
        '阶段增量只能是静力解；模态 / 屈曲 / 时程 / 反应谱 / 嵌套阶段的结果没有' +
        '"加载到本阶段末的位移增量"这个含义，不能用来累加。',
    )
  }
  const stageDisplacements = stageCase.displacements
  if (stageDisplacements === undefined) {
    throw new Error(
      `求解器没有返回施工阶段「${stage.name}」的位移（displacements）：` +
        '没有增量位移就无法累加阶段位移，也不会用 0 顶替。',
    )
  }
  if (stageDisplacements.length !== stageModel.nodes.length * dofs) {
    throw new Error(
      `施工阶段「${stage.name}」的位移数组长度 ${stageDisplacements.length} 与阶段子模型` +
        `（${stageModel.nodes.length} 个结点 × ${dofs} 自由度）不一致：不能按错位的数据累加结果。`,
    )
  }

  // ── 位移：增量散射 + 安装位移场 ────────────────────────────────
  const incrementalDisplacements = scatterStageVector(
    fullModel,
    fullIndex,
    stageModel,
    stageDisplacements,
    dofs,
  )
  const activation = installationDisplacements({
    fullModel,
    fullIndex,
    coords,
    stageModel,
    stage,
    previous,
  })
  const cumulativeDisplacements = new Float64Array(total)
  for (let index = 0; index < total; index++) {
    cumulativeDisplacements[index] = (activation[index] ?? 0) + (incrementalDisplacements[index] ?? 0)
  }

  // ── 反力：增量散射后累加 ──────────────────────────────────────
  let incrementalReactions: Float64Array | undefined
  let cumulativeReactions: Float64Array | undefined
  const rawReactions = stageCase.reactions
  if (rawReactions === undefined) {
    warnings.push(
      `施工阶段「${stage.name}」：求解器没有导出反力（reactions），` +
        '本阶段增量反力与累计反力不可用（缺省 ≠ 反力为 0）。',
    )
  } else {
    if (rawReactions.length !== stageModel.nodes.length * dofs) {
      throw new Error(
        `施工阶段「${stage.name}」的反力数组长度 ${rawReactions.length} 与阶段子模型` +
          `（${stageModel.nodes.length} 个结点 × ${dofs} 自由度）不一致。`,
      )
    }
    incrementalReactions = scatterStageVector(
      fullModel,
      fullIndex,
      stageModel,
      rawReactions,
      dofs,
    )
    if (previous.cumulativeReactions === undefined) {
      warnings.push(
        `施工阶段「${stage.name}」：前序阶段缺反力，累计反力不完整，因此不给出（缺省 ≠ 0）。`,
      )
    } else {
      const summed = new Float64Array(total)
      for (let index = 0; index < total; index++) {
        summed[index] =
          (previous.cumulativeReactions[index] ?? 0) + (incrementalReactions[index] ?? 0)
      }
      cumulativeReactions = summed
    }
  }

  // ── 端力：增量表 + 按单元 id 累加 ─────────────────────────────
  let incrementalEndForces: ElementLocalEndForces | undefined
  let cumulativeEndForces: ElementLocalEndForces | undefined
  let nextCumulativeEndForces: ReadonlyMap<number, StagedEndForceSegment> | undefined
  const table = stageCase.localEndForces
  if (table === undefined) {
    warnings.push(
      `施工阶段「${stage.name}」：求解器没有导出端力（localEndForces），` +
        '本阶段增量端力与累计端力不可用（缺省 ≠ 端力为 0）。',
    )
    nextCumulativeEndForces = undefined
  } else {
    const segments = new Map<number, StagedEndForceSegment>()
    for (let index = 0; index < table.elementIds.length; index++) {
      const elementId = table.elementIds[index]
      if (elementId === undefined) continue
      const start = table.offsets[index]
      const end = table.offsets[index + 1]
      const type = table.types[index]
      const basis = table.bases[index]
      if (start === undefined || end === undefined || type === undefined || basis === undefined) {
        throw new Error(
          `施工阶段「${stage.name}」的端力表结构不自洽（单元 ${elementId} 缺 offsets/types/bases）：` +
            '不能按不完整的分段解释端力。',
        )
      }
      segments.set(elementId, {
        values: Array.from(table.values.subarray(start, end)),
        type,
        basis,
      })
    }
    const missing = stageModel.elements.filter((element) => !segments.has(element.id))
    if (missing.length > 0) {
      warnings.push(
        `施工阶段「${stage.name}」：端力表没有覆盖本阶段全部活动单元（缺 ` +
          `${missing.map((element) => element.id).join('、')}），` +
          '累计端力不可用（缺省 ≠ 端力为 0）。',
      )
      nextCumulativeEndForces = undefined
    } else if (previous.cumulativeEndForces === undefined) {
      // 前序阶段已经缺端力：累计端力不可重建（不能只从本阶段开始累加）。
      warnings.push(
        `施工阶段「${stage.name}」：前序阶段缺端力，累计端力不完整，因此不给出（缺省 ≠ 0）。`,
      )
      nextCumulativeEndForces = undefined
    } else {
      const nextMap = new Map<number, StagedEndForceSegment>()
      const values: number[] = []
      const offsets: number[] = [0]
      const elementIds: number[] = []
      const bases: ElementEndForceBasis[] = []
      const types: string[] = []
      for (const element of stageModel.elements) {
        const incremental = segments.get(element.id)
        if (incremental === undefined) {
          throw new Error(
            `施工阶段「${stage.name}」的内部缺陷：单元 ${element.id} 的端力段缺失（覆盖检查已通过）。`,
          )
        }
        const previousSegment = previous.cumulativeEndForces.get(element.id)
        if (
          previousSegment !== undefined &&
          previousSegment.values.length !== incremental.values.length
        ) {
          throw new Error(
            `施工阶段「${stage.name}」：单元 ${element.id} 的端力元组长度从 ` +
              `${previousSegment.values.length} 变成 ${incremental.values.length}；` +
              '同一单元在不同阶段必须是同一类型（元组长度不同意味着阶段之间换了单元类型），不能累加。',
          )
        }
        const accumulated = incremental.values.map(
          (value, component) => (previousSegment?.values[component] ?? 0) + value,
        )
        nextMap.set(element.id, {
          values: accumulated,
          type: incremental.type,
          basis: incremental.basis,
        })
        for (const value of accumulated) values.push(value)
        offsets.push(values.length)
        elementIds.push(element.id)
        bases.push(incremental.basis)
        types.push(incremental.type)
      }
      incrementalEndForces = table
      cumulativeEndForces = {
        values: Float64Array.from(values),
        offsets: Uint32Array.from(offsets),
        elementIds: Uint32Array.from(elementIds),
        bases,
        types,
      }
      nextCumulativeEndForces = nextMap
    }
  }

  const incremental: StagedStageQuantities = {
    displacements: incrementalDisplacements,
    ...(incrementalReactions === undefined ? {} : { reactions: incrementalReactions }),
    ...(incrementalEndForces === undefined ? {} : { endForces: incrementalEndForces }),
  }
  const cumulative: StagedStageQuantities = {
    displacements: cumulativeDisplacements,
    ...(cumulativeReactions === undefined ? {} : { reactions: cumulativeReactions }),
    ...(cumulativeEndForces === undefined ? {} : { endForces: cumulativeEndForces }),
  }

  return {
    result: {
      stageId: stage.stage.id,
      name: stage.name,
      inputHash: hashAnalysisModel(stage.model),
      members: stage.members,
      elements: stage.elements,
      activeElements: stageModel.elements.map((element) => element.id),
      result: stageResult,
      cumulative,
      incremental,
      warnings,
    },
    next: {
      totalDisplacements: cumulativeDisplacements,
      activeNodeIds: stageNodeIds,
      cumulativeReactions,
      cumulativeEndForces: nextCumulativeEndForces,
    },
  }
}

/** 把阶段子模型的向量按结点 id 散射到完整模型布局；未激活结点为 0。 */
function scatterStageVector(
  fullModel: AnalysisModel,
  fullIndex: ReadonlyMap<number, number>,
  stageModel: AnalysisModel,
  values: Float64Array,
  dofs: number,
): Float64Array {
  const out = new Float64Array(fullModel.nodes.length * dofs)
  stageModel.nodes.forEach((node, index) => {
    const fullPosition = fullIndex.get(node.id)
    if (fullPosition === undefined) {
      throw new Error(
        `阶段子模型引用了完整模型里不存在的结点 ${node.id}：阶段子模型必须用完整模型的那套 id，` +
          '否则位移无法按 id 散射。',
      )
    }
    for (let component = 0; component < dofs; component++) {
      out[fullPosition * dofs + component] = values[index * dofs + component] ?? 0
    }
  })
  return out
}

/**
 * 安装位移场 `a_k`（ADR-0022 §三）：已建结点取上一阶段末总位移，
 * 本阶段新出现的结点取上一阶段末位移场的**刚体延伸**。
 *
 * 刚体延伸：`u_new = u_anchor + θ_anchor × r`，`θ_new = θ_anchor`
 * （`r` = 新结点相对接点的偏移）。对只有平动自由度的模型（`dofs < 6`）没有转角，
 * 刚体延伸退化为纯平动 `u_new = u_anchor`——那是该自由度体系里唯一可能的刚体运动。
 *
 * 新结点可能通过一串新增单元接到已建结构（例如分段的梁段），所以按"新增单元
 * 的边"做 BFS 传播，而不是只查"直接接在旧结点上的新结点"。
 *
 * **多锚点冲突**：一个新结点若同时能由两个不同的已建结点刚体延伸得到，
 * 两个候选值必须一致；不一致说明新构件无法无应力安装（强制装配 / 制造长度偏差），
 * v1 不支持这种"强制装配"，显式失败而不是挑一个候选。
 */
function installationDisplacements(args: {
  readonly fullModel: AnalysisModel
  readonly fullIndex: ReadonlyMap<number, number>
  readonly coords: ReadonlyMap<number, readonly [number, number, number]>
  readonly stageModel: AnalysisModel
  readonly stage: DerivedStage
  readonly previous: StagedAccumulator
}): Float64Array {
  const { fullModel, fullIndex, coords, stageModel, stage, previous } = args
  const dofs = fullModel.dofs
  const total = fullModel.nodes.length * dofs
  const activation = new Float64Array(total)

  // 第 1 阶段没有"已建结构"：安装构形就是参考构形（a = 0）。
  if (previous.activeNodeIds.size === 0) return activation

  for (const nodeId of previous.activeNodeIds) {
    const position = fullIndex.get(nodeId)
    if (position === undefined) continue
    for (let component = 0; component < dofs; component++) {
      activation[position * dofs + component] =
        previous.totalDisplacements[position * dofs + component] ?? 0
    }
  }

  const assigned = new Set(previous.activeNodeIds)
  const newElementIds = new Set(stage.elements)
  const newElements = stageModel.elements.filter((element) => newElementIds.has(element.id))

  const extend = (from: number, to: number): readonly number[] => {
    const fromPosition = fullIndex.get(from)
    const toPosition = fullIndex.get(to)
    const fromCoords = coords.get(from)
    const toCoords = coords.get(to)
    if (fromPosition === undefined || toPosition === undefined || fromCoords === undefined || toCoords === undefined) {
      throw new Error(
        `施工阶段「${stage.name}」刚体延伸：结点 ${from} → ${to} 在完整模型里找不到（内部缺陷）。`,
      )
    }
    const candidate: number[] = []
    for (let component = 0; component < dofs; component++) {
      candidate.push(previous.totalDisplacements[fromPosition * dofs + component] ?? 0)
    }
    if (dofs >= 6) {
      const theta: [number, number, number] = [
        previous.totalDisplacements[fromPosition * dofs + 3] ?? 0,
        previous.totalDisplacements[fromPosition * dofs + 4] ?? 0,
        previous.totalDisplacements[fromPosition * dofs + 5] ?? 0,
      ]
      const r: [number, number, number] = [
        (toCoords[0] ?? 0) - (fromCoords[0] ?? 0),
        (toCoords[1] ?? 0) - (fromCoords[1] ?? 0),
        (toCoords[2] ?? 0) - (fromCoords[2] ?? 0),
      ]
      // 刚体运动：平动 = 接点平动 + θ × r；转动分量与接点相同。
      candidate[0] = (candidate[0] ?? 0) + (theta[1] * r[2] - theta[2] * r[1])
      candidate[1] = (candidate[1] ?? 0) + (theta[2] * r[0] - theta[0] * r[2])
      candidate[2] = (candidate[2] ?? 0) + (theta[0] * r[1] - theta[1] * r[0])
      candidate[3] = theta[0]
      candidate[4] = theta[1]
      candidate[5] = theta[2]
    }
    return candidate
  }

  const write = (nodeId: number, values: readonly number[]): void => {
    const position = fullIndex.get(nodeId)
    if (position === undefined) return
    for (let component = 0; component < dofs; component++) {
      activation[position * dofs + component] = values[component] ?? 0
    }
  }

  // 按**跳数**（新增单元的边数）从已建结构向外传播刚体延伸。
  //
  // 为什么按最短跳数而不是"先遍历到谁就用谁"：新结点由**直接建到它**的那个新构件
  // 定位（例如上柱从已建柱顶接出来、上梁再连到柱顶），而不是由绕远路的构件
  // （上梁也能从另一端推出同一个柱顶，但那是"从梁反推柱顶"，顺序错了）。
  // 按跳数分层是确定性的，不依赖单元在 IR 里的排列顺序。
  //
  // 同一层内若一个结点能由**多个**已建结点刚体延伸得到且值不一致，说明安装位置
  // 本身欠定义（例如新梁的两个端点各在一个已建柱顶、再在梁中新增中间结点）——
  // 那是"多锚点安装 / 强制装配"，v1 没有定义该选哪个，显式失败而不是挑一个。
  let frontier = new Set<number>(previous.activeNodeIds)
  while (frontier.size > 0) {
    const candidates = new Map<number, { readonly values: readonly number[]; readonly from: number }[]>()
    for (const element of newElements) {
      const ends = element.nodes
      for (const [fromIndex, toIndex] of [[0, 1], [1, 0]] as const) {
        const from = ends[fromIndex]
        const to = ends[toIndex]
        if (from === undefined || to === undefined) continue
        if (!frontier.has(from) || assigned.has(to)) continue
        const list = candidates.get(to) ?? []
        list.push({ values: extend(from, to), from })
        candidates.set(to, list)
      }
    }
    if (candidates.size === 0) break
    for (const [nodeId, list] of candidates) {
      const first = list[0]
      if (first === undefined) continue
      for (const candidate of list.slice(1)) {
        for (let component = 0; component < dofs; component++) {
          const a = first.values[component] ?? 0
          const b = candidate.values[component] ?? 0
          const tolerance = 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))
          if (Math.abs(a - b) > tolerance) {
            throw new Error(
              `stage-installation-conflict: 施工阶段「${stage.name}」的新结点 ${nodeId} 到已建结构` +
                `有同样短的 ${list.length} 条安装路径（经结点 ${list.map((item) => item.from).join('、')}），` +
                `刚体延伸给出互相矛盾的值（分量 ${component}：${a} vs ${b}）。` +
                'v1 只定义"新结点由一条从已建结构接出来的新构件定位"；多锚点安装 / 强制装配' +
                '没有定义该取哪个安装位置，因此显式失败，而不是替调用方挑一个。' +
                '请把相关构件拆成有先后顺序的阶段，或改用一次性分析。',
            )
          }
        }
      }
      write(nodeId, first.values)
      assigned.add(nodeId)
    }
    frontier = new Set(assigned)
  }

  const unreachable = stageModel.nodes.filter(
    (node) => !assigned.has(node.id) && !previous.activeNodeIds.has(node.id),
  )
  if (unreachable.length > 0) {
    throw new Error(
      `stage-installation-unreachable: 施工阶段「${stage.name}」的新结点 ` +
        `${unreachable.map((node) => node.id).join('、')} 接不到已建结构，` +
        '定义不出无应力安装构形（派生本应报 stage-island）；请检查阶段安排。',
    )
  }

  return activation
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
  member: DocumentMemberV8,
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

/** 定义是否来自指定库条目的快照（`origin` 只用于溯源与去重）。 */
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

/**
 * 给导入的定义取一个文档内唯一的名字。
 *
 * 库条目的文档实体名取 `entryId`（稳定标识）；同名但内容不同的定义不能覆盖
 * 已有实体，也不能制造两条同名定义（界面 / 计算书按名字列项会分不清）。
 * 冲突时依次尝试 `名字（库 id 版本）`、`名字（2）`、`名字（3）`……
 * 只在确实冲突时才改名，正常导入的名字保持与库条目一致。
 */
function uniqueDefinitionName(desired: string, existing: readonly string[]): string {
  if (!existing.includes(desired)) return desired
  const taken = new Set(existing)
  let index = 2
  let candidate = `${desired}（${index}）`
  while (taken.has(candidate)) {
    index += 1
    candidate = `${desired}（${index}）`
  }
  return candidate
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
