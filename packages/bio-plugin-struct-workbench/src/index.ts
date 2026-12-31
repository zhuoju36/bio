import { Service } from '@building-in-one/bio-sdk'
import type { Context, Disposable } from '@building-in-one/bio-sdk'
import {
  CheckRegistry,
  CombinationGeneratorRegistryImpl,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSolverRegistryImpl,
  StructSpecializationRegistry,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  CaseResult,
  CheckResult,
  CheckSpec,
  CombinationGeneratorRegistry,
  CombinationGeneratorSpec,
  CombinationResultField,
  DocumentIssue,
  DocumentValidationReport,
  EnvelopeCaseResult,
  LibraryRegistry,
  PickOptions,
  PickResult,
  ProjectDocument,
  ProjectDocumentV8,
  StructSolverRegistry,
  StructSolverService,
} from '@building-in-one/bio-struct-analysis'
import type { DerivationResult, StructModelStore } from '@building-in-one/bio-struct-model'

import { STRUCT_EVENTS } from './services.ts'
import type {
  AnalysisRun,
  CombinationGenerationResult,
  CombinationRecomputeResult,
  FrameGenerationOptions,
  FrameGenerationReport,
  FillPlasticHingesOptions,
  FillPlasticHingesResult,
  OpenDocumentOptions,
  PlasticHingeCapacityProvider,
  PlasticHingeCapacityRegistry,
  PlasticHingeProposalResult,
  PlasticHingeProposalsOptions,
  RunChecksOptions,
  RunOptions,
  RunStagedOptions,
  RunSummary,
  StagedAnalysisRun,
  StructAnalysisService,
  StructChecksService,
  StructCombinationGeneratorsService,
  StructEvents,
  StructLibrariesService,
  StructLoadsRequestApi,
  StructMetricsService,
  StructPlasticHingeCapacitiesService,
  StructSolversService,
  StructSpecializationsService,
  ValidationCacheStats,
} from './services.ts'
import { PlasticHingeCapacityRegistryImpl } from './services.ts'
import { createLoadsRequestApi } from './loads.ts'
import { StructWorkbench } from './workbench.ts'

export * from './services.ts'
// 荷载 / 模板样式编辑端点（HTTP 无关的纯函数，见 src/loads.ts）。
export * from './loads.ts'
// U2F 导荷转换规划（实现见 bio-struct-analysis）与 HTTP 无关的转换写入端点（ADR-0098）。
export * from './u2f-convert.ts'
export * from './u2f-convert-api.ts'
// 结果合并与完整性口径（B-03 / B-07）：内存 `adoptRun` 与磁盘结果缓存共用。
export * from './result-merge.ts'
export * from './result-combinations.ts'
export * from './run-summary.ts'
export { StructWorkbench } from './workbench.ts'
export type { WorkbenchDeps } from './workbench.ts'

/**
 * `ctx.structSolvers`——求解器注册表服务。
 *
 * 由 workbench 装配根创建（见文件末尾的默认导出），求解器插件
 * `inject: ['structSolvers']` 之后往它里面 `register()`。
 *
 * ## 为什么委托给 `private readonly registry` 而不是 `#registry`
 *
 * cordis 的服务是**按访问生成的可追踪代理**：`ctx.structSolvers.pick()` 里
 * `this` 是代理（更准确地说，是代理上再套一层 shadow），不是实例本身。
 * JS 原生私有字段在代理下会抛
 * "Cannot read private member from an object whose class did not declare it"；
 * TypeScript 的 `private` 只是编译期检查，运行时是普通属性，代理能正常读到。
 *
 * 注册表本体（`StructSolverRegistryImpl`）用的是原生私有字段，但它是通过
 * 普通属性拿到的**真实对象**，所以不受影响。
 */
export class StructSolversPlugin extends Service implements StructSolversService {
  private readonly registry = new StructSolverRegistryImpl()

  constructor(ctx: Context) {
    super(ctx, 'structSolvers')
  }

  register(solver: StructSolverService): Disposable {
    return this.registry.register(solver)
  }

  list(): readonly StructSolverService[] {
    return this.registry.list()
  }

  get(solverId: string): StructSolverService | undefined {
    return this.registry.get(solverId)
  }

  pick(model: AnalysisModel, options?: PickOptions): PickResult {
    return this.registry.pick(model, options)
  }
}

/**
 * 在 `ctx` 上 provide 一个特化注册表。
 *
 * 为什么是 `ctx.provide` 而不是再包一层转发的 `Service`：
 * `StructSpecializationRegistry` 是**带私有字段的类**，文档校验器要的就是这个类的
 * 实例（结构化的"长得一样"满足不了它）；转发壳自己也声明不成那个类型。
 * provide 实例本身既满足校验器，也让注册表的方法在真实对象上执行，
 * 绕开 cordis 代理对原生私有字段的限制。
 *
 * 单独做成一个组件（而不是在装配根 apply 里直接 provide）：
 * `ctx.provide` 的清理挂在当前 fiber 上，独立 fiber 在 `await` 后进入 ACTIVE，
 * 后面的 `inject` 才解析得到它——同一个 fiber 在 apply 期间还没 ACTIVE。
 */
export function provideStructSpecializations(ctx: Context): void {
  ctx.provide('structSpecializations', new StructSpecializationRegistry())
}

/** 在 `ctx` 上 provide 一个体系指标注册表（理由同 {@link provideStructSpecializations}）。 */
export function provideStructMetrics(ctx: Context): void {
  ctx.provide('structMetrics', new MetricRegistry())
}

/**
 * 在 `ctx` 上 provide 一个验算规格注册表（理由同 {@link provideStructSpecializations}）。
 *
 * 规范插件（`bio-plugin-norm-*`）`inject: ['structChecks']` 之后往里 `register()`；
 * 同样**只**需要这个槽位——指标是运行时按 id 取的，规范插件不必注入指标注册表，
 * 也就不可能反向依赖某个特化插件（ADR-0018 §四）。
 */
export function provideStructChecks(ctx: Context): void {
  ctx.provide('structChecks', new CheckRegistry())
}

/**
 * 在 `ctx` 上 provide 一个材料/截面库注册表（理由同 {@link provideStructSpecializations}）。
 *
 * 库插件（`bio-plugin-library-*`）`inject: ['structLibraries']` 之后往里
 * `register()` 自己的 `LibrarySpec`。库只提供数据、不写文档：
 * "从库导入"是编排层的一次可撤销编辑（ADR-0019 §三）。
 */
export function provideStructLibraries(ctx: Context): void {
  ctx.provide('structLibraries', new LibraryRegistryImpl())
}

/**
 * 在 `ctx` 上 provide 一个自动组合生成器注册表（理由同 {@link provideStructSpecializations}）。
 *
 * 规范插件（`bio-plugin-norm-*`）`inject: ['structCombinationGenerators']` 之后往里
 * `register()` 自己的 `CombinationGeneratorSpec`。生成器是**纯函数**：
 * 只吃 `ProjectDocument`、只回答"该有哪些组合"；写入文档由编排层的一次
 * 可撤销编辑完成（见 `StructAnalysisService.generateCombinations`）。
 */
export function provideStructCombinationGenerators(ctx: Context): void {
  ctx.provide('structCombinationGenerators', new CombinationGeneratorRegistryImpl())
}

/**
 * 在 `ctx` 上 provide 一个**塑性铰容量提案注册表**（理由同上）。
 *
 * 规范插件（`bio-plugin-norm-*`）`inject` 后往这里 `register()` 自己的
 * `PlasticHingeCapacityProvider`：一个**纯函数** `propose(doc, options)` 回答
 * "这些梁/柱的 `M_pl` 该填多少"。编排层只按 id 取用、把提案写成一次可撤销编辑
 * （见 `StructAnalysisService.fillPlasticHinges`），不认识任何规范。
 *
 * 与验算 / 组合生成器同一分层：**规范公式住在插件里**，workbench 只提供机制。
 */
export function provideStructPlasticHingeCapacities(ctx: Context): void {
  ctx.provide('structPlasticHingeCapacities', new PlasticHingeCapacityRegistryImpl())
}

/* ─────────────────────────── 槽位形状守卫 ─────────────────────────── */

/**
 * 列出缺失的方法。
 *
 * 单独列出来是为了错误消息能说清"缺哪个"，而不是笼统的"形状不对"。
 * 函数也按对象处理：cordis 的 callable service 是函数，方法挂在它上面。
 */
function missingMethods(candidate: unknown, methods: readonly string[]): readonly string[] {
  const isMethodHolder =
    (typeof candidate === 'object' && candidate !== null) || typeof candidate === 'function'
  const present: Record<string, unknown> = isMethodHolder
    ? (candidate as Record<string, unknown>)
    : {}
  return methods.filter((key) => typeof present[key] !== 'function')
}

/** 拼一条"槽位已提供但形状不对"的可操作错误。 */
function slotShapeError(
  slot: string,
  contract: string,
  methods: readonly string[],
  candidate: unknown,
  consequence: string,
): Error {
  const missing = missingMethods(candidate, methods)
  return new Error(
    `${slot} 已提供，但不符合 ${contract} 形状：缺少 ${missing.join(' / ')} 方法。` +
      consequence +
      '请检查提供该槽位的装配代码，或不要预先 provide 该槽位、让 workbench 自己创建注册表。',
  )
}

const SOLVER_REGISTRY_METHODS = ['pick', 'register', 'list', 'get'] as const
const SPECIALIZATION_REGISTRY_METHODS = [
  'register',
  'has',
  'list',
  'findGroupKind',
  'groupKinds',
] as const
const METRIC_REGISTRY_METHODS = ['register', 'get', 'has', 'list'] as const
const CHECK_REGISTRY_METHODS = ['register', 'get', 'has', 'list'] as const
const LIBRARY_REGISTRY_METHODS = ['register', 'get', 'has', 'list'] as const
const COMBINATION_GENERATOR_REGISTRY_METHODS = ['register', 'get', 'has', 'list'] as const

function isSolverRegistry(value: unknown): value is StructSolverRegistry {
  return missingMethods(value, SOLVER_REGISTRY_METHODS).length === 0
}

function requireSolverRegistry(candidate: unknown): StructSolverRegistry {
  if (isSolverRegistry(candidate)) return candidate
  throw slotShapeError(
    'ctx.structSolvers',
    'StructSolverRegistry',
    SOLVER_REGISTRY_METHODS,
    candidate,
    '它负责选求解器，形状不对会让 run() 在求解阶段才崩溃（solvers.pick is not a function）；',
  )
}

function isSpecializationRegistry(value: unknown): value is StructSpecializationRegistry {
  return missingMethods(value, SPECIALIZATION_REGISTRY_METHODS).length === 0
}

function requireSpecializationRegistry(candidate: unknown): StructSpecializationRegistry {
  if (isSpecializationRegistry(candidate)) return candidate
  throw slotShapeError(
    'ctx.structSpecializations',
    'StructSpecializationRegistry',
    SPECIALIZATION_REGISTRY_METHODS,
    candidate,
    '它参与文档校验，形状不对会把"装配错了"伪装成"插件没装"（specialization-missing warning）；',
  )
}

function isMetricRegistry(value: unknown): value is MetricRegistry {
  return missingMethods(value, METRIC_REGISTRY_METHODS).length === 0
}

function requireMetricRegistry(candidate: unknown): MetricRegistry {
  if (isMetricRegistry(candidate)) return candidate
  throw slotShapeError(
    'ctx.structMetrics',
    'MetricRegistry',
    METRIC_REGISTRY_METHODS,
    candidate,
    '验算按指标 id 声明需求，形状不对会让缺失指标检测失真（该 skipped 的被当成通过）；',
  )
}

function isCheckRegistry(value: unknown): value is CheckRegistry {
  return missingMethods(value, CHECK_REGISTRY_METHODS).length === 0
}

function requireCheckRegistry(candidate: unknown): CheckRegistry {
  if (isCheckRegistry(candidate)) return candidate
  throw slotShapeError(
    'ctx.structChecks',
    'CheckRegistry',
    CHECK_REGISTRY_METHODS,
    candidate,
    '它承载规范条文，形状不对会在验算时表现为"一条判据都没有"（静默通过），' +
      '而不是报"装配错了"；',
  )
}

function isLibraryRegistry(value: unknown): value is LibraryRegistry {
  return missingMethods(value, LIBRARY_REGISTRY_METHODS).length === 0
}

function requireLibraryRegistry(candidate: unknown): LibraryRegistry {
  if (isLibraryRegistry(candidate)) return candidate
  throw slotShapeError(
    'ctx.structLibraries',
    'LibraryRegistry',
    LIBRARY_REGISTRY_METHODS,
    candidate,
    '它承载材料/截面库，"从库导入"只认它；形状不对会把"装配错了"伪装成' +
      '"这个 profile 没装库"（未登记），用户会照着提示去装一个其实已经装了的插件；',
  )
}

function isCombinationGeneratorRegistry(
  value: unknown,
): value is CombinationGeneratorRegistry {
  return missingMethods(value, COMBINATION_GENERATOR_REGISTRY_METHODS).length === 0
}

function requireCombinationGeneratorRegistry(
  candidate: unknown,
): CombinationGeneratorRegistry {
  if (isCombinationGeneratorRegistry(candidate)) return candidate
  throw slotShapeError(
    'ctx.structCombinationGenerators',
    'CombinationGeneratorRegistry',
    COMBINATION_GENERATOR_REGISTRY_METHODS,
    candidate,
    '它承载自动组合生成器，"按规范生成组合"只认它；形状不对会让 generateCombinations() ' +
      '在取生成器时才崩溃（registry.get is not a function），而不是在装配期报"槽位坏了"；',
  )
}

const PLASTIC_HINGE_CAPACITY_REGISTRY_METHODS = ['register', 'get', 'has', 'list'] as const

function isPlasticHingeCapacityRegistry(
  value: unknown,
): value is PlasticHingeCapacityRegistry {
  return missingMethods(value, PLASTIC_HINGE_CAPACITY_REGISTRY_METHODS).length === 0
}

function requirePlasticHingeCapacityRegistry(
  candidate: unknown,
): PlasticHingeCapacityRegistry {
  if (isPlasticHingeCapacityRegistry(candidate)) return candidate
  throw slotShapeError(
    'ctx.structPlasticHingeCapacities',
    'PlasticHingeCapacityRegistry',
    PLASTIC_HINGE_CAPACITY_REGISTRY_METHODS,
    candidate,
    '它承载塑性铰容量提案，"按规范回填 M_pl"只认它；形状不对会让 fillPlasticHinges() ' +
      '在取提供者时才崩溃（registry.get is not a function），而不是在装配期报"槽位坏了"；',
  )
}

/**
 * `ctx.structAnalysis`——编排服务（检查 → 派生 → 校验 IR → 选求解器 →
 * 求解 → 缓存 → 通知）。
 *
 * 只是 `StructWorkbench` 的薄壳：把注册表与 `ctx.emit` 接进去，
 * 让编排逻辑本身可以脱离 cordis 被 CLI / 工具表 / 测试直接驱动
 * （ADR-0016 要求同一段逻辑三处复用）。
 *
 * 同样用 `private impl` 而不是 `#impl`，理由见 `StructSolversPlugin`。
 */
export class StructAnalysisPlugin extends Service implements StructAnalysisService {
  static inject = [
    'structSolvers',
    'structSpecializations',
    'structMetrics',
    'structChecks',
    'structLibraries',
    'structCombinationGenerators',
  ]

  private readonly impl: StructWorkbench
  readonly loadsApi: StructLoadsRequestApi

  constructor(ctx: Context) {
    super(ctx, 'structAnalysis')

    // 本类也被单独导出了：直接 ctx.plugin(StructAnalysisPlugin) 时也要在装配期挡住坏槽位。
    // 指标与验算两个注册表在验算时都要用（按 id 取指标、按注册顺序跑条文），
    // 所以这里一并注入并校验形状。
    this.impl = new StructWorkbench({
      solvers: requireSolverRegistry(ctx.structSolvers),
      specializations: requireSpecializationRegistry(ctx.structSpecializations),
      metrics: requireMetricRegistry(ctx.structMetrics),
      checks: requireCheckRegistry(ctx.structChecks),
      libraries: requireLibraryRegistry(ctx.structLibraries),
      combinationGenerators: requireCombinationGeneratorRegistry(ctx.structCombinationGenerators),
      // 容量提案注册表：槽位**不**进 `inject`。它在默认装配里由
      // `provideStructPlasticHingeCapacities` 提供；若部署方单独装配、没有这个槽位，
      // workbench 仍要能工作（提案为空 + 可读说明，回填显式失败），
      // 而不是整个编排服务装不起来。
      plasticHingeCapacities:
        ctx.get('structPlasticHingeCapacities') === undefined
          ? new PlasticHingeCapacityRegistryImpl()
          : requirePlasticHingeCapacityRegistry(ctx.get('structPlasticHingeCapacities')),
      emitDocumentChanged: (payload) => {
        ctx.emit(STRUCT_EVENTS.documentChanged, payload)
      },
      emitResultChanged: (run) => {
        ctx.emit(STRUCT_EVENTS.resultChanged, { run })
      },
    })
    this.loadsApi = createLoadsRequestApi(this.impl)
  }

  open(document: ProjectDocument | ProjectDocumentV8, options?: OpenDocumentOptions): void {
    this.impl.open(document, options)
  }

  analysisBlocked(): boolean {
    return this.impl.analysisBlocked()
  }

  documentIssues(): readonly DocumentIssue[] {
    return this.impl.documentIssues()
  }

  openIssues(): readonly DocumentIssue[] {
    return this.impl.openIssues()
  }

  document(): ProjectDocumentV8 {
    return this.impl.document()
  }

  revision(): number | undefined {
    return this.impl.revision()
  }

  derivation(): DerivationResult {
    return this.impl.derivation()
  }

  derivedModel():
    | {
        readonly model: AnalysisModel
        readonly fingerprint: string
        readonly memberToElements: ReadonlyMap<number, readonly number[]>
      }
    | undefined {
    return this.impl.derivedModel()
  }

  check(): DocumentValidationReport {
    return this.impl.check()
  }

  validationCacheStats(): ValidationCacheStats {
    return this.impl.validationCacheStats()
  }

  run(options?: RunOptions): Promise<AnalysisRun> {
    return this.impl.run(options)
  }

  runStaged(options?: RunStagedOptions): Promise<StagedAnalysisRun> {
    return this.impl.runStaged(options)
  }

  result(): AnalysisRun | undefined {
    return this.impl.result()
  }

  resultCacheBinding(): { readonly guid: string; readonly inputHash: string } | undefined {
    return this.impl.resultCacheBinding()
  }

  adoptRun(run: AnalysisRun): AnalysisRun {
    return this.impl.adoptRun(run)
  }

  runSummary(): RunSummary | undefined {
    return this.impl.runSummary()
  }

  recomputeCombinations(): CombinationRecomputeResult {
    return this.impl.recomputeCombinations()
  }

  combinationResult(
    name: string,
    fields?: readonly CombinationResultField[],
  ): CaseResult | EnvelopeCaseResult {
    return this.impl.combinationResult(name, fields)
  }

  resultWithCombinations(): AnalysisRun {
    return this.impl.resultWithCombinations()
  }

  deleteCaseResults(caseNames: readonly string[]): AnalysisRun {
    return this.impl.deleteCaseResults(caseNames)
  }

  clearResults(): number {
    return this.impl.clearResults()
  }

  closeDocument(): void {
    this.impl.closeDocument()
  }

  stagedResult(): StagedAnalysisRun | undefined {
    return this.impl.stagedResult()
  }

  get stagedStale(): boolean {
    return this.impl.stagedStale
  }

  get stale(): boolean {
    return this.impl.stale
  }

  checkSpecs(): readonly CheckSpec[] {
    return this.impl.checkSpecs()
  }

  runChecks(options?: RunChecksOptions): readonly CheckResult[] {
    return this.impl.runChecks(options)
  }

  importMaterial(libraryId: string, entryId: string): string {
    return this.impl.importMaterial(libraryId, entryId)
  }

  importSection(libraryId: string, entryId: string): string {
    return this.impl.importSection(libraryId, entryId)
  }

  combinationGenerators(): readonly CombinationGeneratorSpec[] {
    return this.impl.combinationGenerators()
  }

  generateCombinations(
    generatorId: string,
    options?: { readonly dryRun?: boolean },
  ): CombinationGenerationResult {
    return this.impl.generateCombinations(generatorId, options)
  }

  generateFrame(options: FrameGenerationOptions): FrameGenerationReport {
    return this.impl.generateFrame(options)
  }

  plasticHingeCapacityProviders(): readonly PlasticHingeCapacityProvider[] {
    return this.impl.plasticHingeCapacityProviders()
  }

  plasticHingeProposals(options?: PlasticHingeProposalsOptions): PlasticHingeProposalResult {
    return this.impl.plasticHingeProposals(options)
  }

  fillPlasticHinges(
    providerId?: string,
    options?: FillPlasticHingesOptions,
  ): FillPlasticHingesResult {
    return this.impl.fillPlasticHinges(providerId, options)
  }

  edit(mutate: (store: StructModelStore) => void): void {
    this.impl.edit(mutate)
  }

  runEditBatch<T>(fn: () => T | Promise<T>): Promise<T> {
    return this.impl.runEditBatch(fn)
  }
}

/**
 * workbench 插件本体：**装配根**。
 *
 * 一次加载提供八个槽位：
 *
 *  - `ctx.structSolvers`：求解器注册表；
 *  - `ctx.structSpecializations`：特化注册表（T7 起往这里登记）；
 *  - `ctx.structMetrics`：体系指标注册表（T7/T9 起往这里登记）；
 *  - `ctx.structChecks`：验算规格注册表（规范插件往这里登记，ADR-0018）；
 *  - `ctx.structLibraries`：材料/截面库注册表（库插件往这里登记，ADR-0019）；
 *  - `ctx.structCombinationGenerators`：自动组合生成器注册表（规范插件往这里登记，ADR-0020）；
 *  - `ctx.structPlasticHingeCapacities`：塑性铰容量提案注册表（规范插件往这里登记）；
 *  - `ctx.structAnalysis`：编排。
 *
 * **七个注册表都由装配根创建**，能力插件只 `inject` + `register`。
 * 这是刻意的：若让特化插件自己创建、workbench 去"消费一个可选槽位"，
 * 装载顺序就会变成隐式契约——特化晚装时 workbench 拿不到它，
 * 表现为"明明装了却报 specialization-missing"这种 quietly 说错话的状态。
 * 注册表归装配根之后，后登记的条目对已经持表的编排层**立即可见**。
 *
 * cordis 一个 `Service` 只占一个槽位，所以默认导出用**函数组件**把六个注册表
 * 与一个编排 `Service` 组装起来：装一个包就得到完整的装配根。
 * 若部署方已经单独装过某个注册表插件（例如测试里只想要一张表），
 * 这里**不重复装载**（重复提供同一服务在 cordis 里是硬错误）。
 *
 * ## 为什么是 async 且 `await` 子插件
 *
 * cordis 的子插件失败**不会**抛回给装载它的 apply，只会记在子 fiber 上并打日志。
 * 那样"编排服务没起来"会表现为本插件装配成功、只是少了一个服务——
 * 调用方直到第一次 `run()` 才发现 `ctx.structAnalysis is undefined`，
 * 而日志早被刷掉了。`await` 子 fiber 把失败并回本 fiber，
 * 由 loader 如实报"插件已装载但构造失败"（与 AGENTS §7 不静默降级一致）。
 */
export default async function structWorkbenchPlugin(ctx: Context): Promise<void> {
  if (ctx.get('structSolvers') === undefined) {
    await ctx.plugin(StructSolversPlugin)
  }
  // 特化 / 指标注册表是**带私有字段的类**（校验器要的就是这两个类的实例），
  // 所以直接 provide 实例本身，而不是再包一层转发的 Service：
  // 转发壳不是 `StructSpecializationRegistry` 类型，`check()` 的校验器无法接受；
  // 而且注册表的方法都在真实实例上执行，绕开了 cordis 代理对原生私有字段的限制。
  if (ctx.get('structSpecializations') === undefined) {
    await ctx.plugin(provideStructSpecializations)
  }
  if (ctx.get('structMetrics') === undefined) {
    await ctx.plugin(provideStructMetrics)
  }
  if (ctx.get('structChecks') === undefined) {
    await ctx.plugin(provideStructChecks)
  }
  // 库注册表同样由装配根创建：库插件只 inject 名字，
  // 装没装库不该影响 workbench 能不能起来（ADR-0019 §五：缺库不影响可算性）。
  if (ctx.get('structLibraries') === undefined) {
    await ctx.plugin(provideStructLibraries)
  }
  // 组合生成器注册表同理：装没装规范插件不该影响 workbench 起来，
  // 只影响"有没有可用的生成器"（可用性在 generateCombinations 时显式报）。
  if (ctx.get('structCombinationGenerators') === undefined) {
    await ctx.plugin(provideStructCombinationGenerators)
  }

  // 塑性铰容量提案注册表：装不装规范插件不影响 workbench 起来，
  // 只影响"有没有可用的提案提供者"（可用性在 fillPlasticHinges() 时显式报）。
  if (ctx.get('structPlasticHingeCapacities') === undefined) {
    await ctx.plugin(provideStructPlasticHingeCapacities)
  }

  // 外部预先 provide 的槽位也要在**装配期**校验形状：七个都查，不留不对称的洞。
  // 这里用 `ctx.get` 而不是 `ctx.structXxx`：组件自己没有 inject 这些服务，
  // 直接取属性会被 cordis 以 "cannot get property ... without inject" 拒绝。
  requireSolverRegistry(ctx.get('structSolvers'))
  requireSpecializationRegistry(ctx.get('structSpecializations'))
  requireMetricRegistry(ctx.get('structMetrics'))
  requireCheckRegistry(ctx.get('structChecks'))
  requireLibraryRegistry(ctx.get('structLibraries'))
  requireCombinationGeneratorRegistry(ctx.get('structCombinationGenerators'))
  requirePlasticHingeCapacityRegistry(ctx.get('structPlasticHingeCapacities'))

  await ctx.plugin(StructAnalysisPlugin)
}

declare module 'cordis' {
  interface Context {
    /** 求解器注册表（由 workbench 装配根提供）。 */
    structSolvers: StructSolversService
    /** 特化注册表（由 workbench 装配根提供）。 */
    structSpecializations: StructSpecializationsService
    /** 体系指标注册表（由 workbench 装配根提供）。 */
    structMetrics: StructMetricsService
    /** 验算规格注册表（由 workbench 装配根提供）。 */
    structChecks: StructChecksService
    /** 材料/截面库注册表（由 workbench 装配根提供）。 */
    structLibraries: StructLibrariesService
    /** 自动组合生成器注册表（由 workbench 装配根提供）。 */
    structCombinationGenerators: StructCombinationGeneratorsService
    /** 塑性铰容量提案注册表（由 workbench 装配根提供；规范插件往这里登记）。 */
    structPlasticHingeCapacities: StructPlasticHingeCapacitiesService
    /** 结构编排（由 workbench 装配根提供）。 */
    structAnalysis: StructAnalysisService
  }

  interface Events extends StructEvents {}
}
