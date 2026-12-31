import type {
  AnalysisModel,
  AnalysisType,
  CaseResult,
  CheckRegistry,
  CheckResult,
  CheckSpec,
  CombinationGeneratorRegistry,
  CombinationGeneratorSpec,
  CombinationResultField,
  DocumentIssue,
  DocumentRegistries,
  DocumentValidationReport,
  ElementLocalEndForces,
  EnvelopeCaseResult,
  LibraryRegistry,
  MetricRegistry,
  ProjectDocument,
  ProjectDocumentV8,
  SolveResult,
  StructSolverRegistry,
  StructSpecializationRegistry,
} from '@building-in-one/bio-struct-analysis'
import type { StructModelStore } from '@building-in-one/bio-struct-model'
import type {
  DerivationResult,
  FrameGenerationOptions,
  FrameGenerationReport,
} from '@building-in-one/bio-struct-model'
import { createDisposable } from '@building-in-one/bio-sdk'
import type { Disposable } from '@building-in-one/bio-sdk'

/**
 * 生成器的选项与报告类型**转出**服务面。
 *
 * 界面 / CLI / 工具表只依赖 workbench 的服务类型时，不必再单独 import
 * `bio-struct-model` 才能构造参数——工具层（ADR-0016）很难搞清包边界，
 * 少一个 import 就少一处版本漂移。
 */
export type {
  FrameGenerationOptions,
  FrameGenerationPreview,
  FrameGenerationReport,
} from '@building-in-one/bio-struct-model'

/**
 * `ctx.structSolvers` 的服务面。
 *
 * 就是**装配根持有的那张注册表**：求解器插件 `inject: ['structSolvers']` 之后
 * 往它里面 `register()` 自己，编排服务再从这里 `pick()`。
 *
 * 为什么单独成一个服务、而不让 workbench 私下持有一张表：
 * 求解器插件不该反向依赖 workbench——依赖方向必须是
 * `求解器 → 注册表 ← 编排`。否则装一个求解器就要装整个工作台。
 *
 * 类型上它是 `StructSolverRegistry` 的空扩展：契约住在
 * `bio-struct-analysis`（那里的注册表与 cordis 无关，CLI / 浏览器 / 测试都能直接用），
 * 这里只是给 `ctx.structSolvers` 一个**有名字的服务面**，
 * 让"这个槽位提供什么"能在插件清单与界面里被引用。
 */
export interface StructSolversService extends StructSolverRegistry {}

/**
 * `ctx.structSpecializations` 的服务面：**特化注册表本身**。
 *
 * **由 workbench 装配根创建并持有**，特化插件 `inject` 后往里 `register()` 自己。
 * 这与 `ctx.structSolvers` 是同一个模式：注册表归装配根，能力插件只登记能力。
 *
 * 为什么不让特化插件自己创建、workbench 去"消费一个可选槽位"：
 * 那会让装载顺序变成隐式契约——特化晚装时 workbench 拿不到它，
 * 表现为"明明装了却报 `specialization-missing`"这种 quietly 说错话的状态。
 * 三个注册表都由装配根创建之后，顺序由 cordis 的 `inject` 解决，
 * 后注册的条目对已经持表的编排层**立即可见**（表是活的，不是快照）。
 *
 * 用类型别名而不是空接口：注册表是**带私有字段的类**，接口 `extends` 一个类
 * 会把私有成员也要求出来，转发的服务实现不了；而校验器要的就是这个类的实例。
 */
export type StructSpecializationsService = StructSpecializationRegistry

/**
 * `ctx.structMetrics` 的服务面：**体系指标注册表本身**。
 *
 * 特化插件登记指标提供者（层间位移角、跨中挠度…），规范验算插件按**指标 id**
 * 声明需求（ADR-0018 §四）；workbench 在验算时按 id 从这里取指标值。
 */
export type StructMetricsService = MetricRegistry

/**
 * `ctx.structChecks` 的服务面：**验算规格注册表本身**。
 *
 * 规范插件（`bio-plugin-norm-*`）把 `CheckSpec` 登记进来；workbench 在
 * `runChecks()` 时按注册顺序调用它们。与 `ctx.structMetrics` 同一个模式：
 * 注册表归装配根，规范插件只 `inject` + `register`，后登记的规格对已经持表的
 * 编排层**立即可见**（表是活的，不是快照）。
 */
export type StructChecksService = CheckRegistry

/**
 * `ctx.structLibraries` 的服务面：**材料/截面库注册表本身**（ADR-0019）。
 *
 * 库插件（`bio-plugin-library-*`）把 `LibrarySpec` 登记进来；workbench 在
 * `importMaterial()` / `importSection()` 时按 id 查库、按 entryId 查条目，
 * 把条目**复制**成文档实体并写 `origin`。库只提供数据，不写文档——
 * "导入"是一次经过撤销栈的编辑，归编排层（ADR-0019 §三）。
 *
 * 与其余注册表同一模式：表归装配根，库插件只 `inject` + `register`，
 * 后登记的库对已经持表的编排层**立即可见**（表是活的，不是快照）。
 */
export type StructLibrariesService = LibraryRegistry

/**
 * `ctx.structCombinationGenerators` 的服务面：**自动组合生成器注册表本身**。
 *
 * 规范插件（`bio-plugin-norm-*`）把 `CombinationGeneratorSpec` 登记进来；
 * workbench 在 `generateCombinations()` 时按 id 取生成器、调用它的**纯函数**
 * `generate(doc)`，再把结果整理成一次可撤销编辑。与其余注册表同一模式：
 * 表归装配根，能力插件只 `inject` + `register`，后登记的生成器对已经持表的
 * 编排层**立即可见**（表是活的，不是快照）。
 *
 * 为什么生成器不能自己写文档：写文档必须经过撤销栈与失效标记（ADR-0017 §一），
 * 那两件事归编排层；生成器只回答"该有哪些组合"（见 `bio-struct-analysis/combinations.ts`）。
 */
export type StructCombinationGeneratorsService = CombinationGeneratorRegistry

/** 跑验算的选项。 */
export interface RunChecksOptions {
  /**
   * 只跑指定的验算 id（缺省跑全部已登记的）。
   *
   * 顺序**不随本参数变化**：结果始终按注册顺序（即计算书章节顺序）排列，
   * 否则同一个项目每次导出的条目顺序都不同，diff 与审查都没法做。
   *
   * 给了清单就必须全部是已登记的 id：拼错的 id 若被静默忽略，调用方会看到
   * "0 项判据"却以为过滤生效了。给空数组表示**显式地一条都不跑**。
   */
  readonly checkIds?: readonly string[]
}

/**
 * `open()` 的选项。
 *
 * 模式只改**打开**这一道闸门，不改校验规则：
 *  - `strict`（缺省）：存在 error 级问题就拒绝，与旧行为逐字一致；
 *  - `editable`：允许打开有**内容层** error 的文档以修复，但禁止分析
 *    （`analysisBlocked = true`）；文件层 error 仍拒绝。
 *
 * 与 `StructModelStore.OpenOptions` 结构相同。这里重新声明而不是直接引用
 * store 的类型：服务面契约应当自己说清"接受什么"，store 的选项是实现细节；
 * 两者结构相同，传下去不需要断言。
 */
export interface OpenDocumentOptions {
  /** 打开策略；缺省 `{ mode: 'strict' }`。 */
  readonly mode?: 'strict' | 'editable'
  /**
   * 撤销 / 重做恢复旧文档时**保留最近一次结果缓存**，让它继续由 `inputHash`
   * 判定是否仍然对应这份文档（缺省 `false`：换文档即丢掉结果）。
   *
   * 为什么需要它：撤销/重做是"把文档换回去"，若沿用 `open()` 的默认行为清掉
   * 结果缓存，界面只能显示"尚未求解"；而结果是否真的过期，`inputHash` 本来
   * 就答得出来（ADR-0017 §一）。保留缓存后：
   *
   *  - 撤销回**求解时的文档** → 哈希一致，旧结果重新可用（不必重算）；
   *  - 撤销回**别的状态** → `stale` 为 true，界面显示「结果已过期」，
   *    绝不显示旧数字。
   *
   * 只给撤销/重做用。默认 `false` 保守：普通打开一份新文档时，上一份文档的
   * 结果不应留在界面上——那会让人以为新文档已经算过。
   */
  readonly preserveResults?: boolean
}

/**
 * 求解日志条目（P93：实时日志 / 模态进度）。
 *
 * **纯数据、可序列化**：服务端把它交给 `RunOptions.onLog`，流式端点原样
 * 写进 NDJSON；客户端只按 `level` 上色、按 `scope` 分组。日志是**观测性**
 * 的：它不参与求解结论，也不会因为回调抛错改变求解行为。
 *
 * `scope` 是稳定字符串（不翻译）：`run` / `model` / `case:<工况名>` /
 * `combination:<组合名>` / `stage:<阶段名>`。界面按它分组；文案在 `message` 里。
 */
export interface SolveLogEntry {
  /** 产生时刻（ISO-8601，与服务端 `now()` 同源）。 */
  readonly at: string
  readonly level: 'info' | 'warn' | 'error'
  /** 稳定范围标识（`run` / `model` / `case:恒载` …），不翻译。 */
  readonly scope: string
  /** 可读消息（中文，含数量与原因）。 */
  readonly message: string
}

/** 求解日志回调：调用方只应追加/转发，不应抛错（抛错也不会影响求解）。 */
export type SolveLogSink = (entry: SolveLogEntry) => void

/** 一次求解的选项。 */
export interface RunOptions {
  /**
   * 显式指定求解器（对拍时用作基准）。
   *
   * 给了就**只认它**：它不支持这个模型时显式失败，而不是退回别的候选——
   * 否则调用方以为结果来自 A、实际由 B 算出（见 `StructSolverRegistry.pick`）。
   */
  readonly solverId?: string
  /**
   * 只解某个工况（调试 / 快捷入口用；缺省解全部工况）。
   *
   * 给了 `caseName` 时：
   *  - 工况名必须存在，否则**显式失败**并列出可用工况；
   *  - 求解阶段只产工况，组合按需派生；可在当前模型合成的组合不会在求解阶段计算。
   *    可按组合叠加的结果不写 `skippedCombinations`，非叠加分析不适用的组合仍如实记录。
   *
   * 对非静力分析：
   *  - `modal` **不接受** `caseName`（质量来自材料密度，与荷载工况无关）→ 显式失败；
   *  - `buckling` **接受** `caseName`，含义是"用哪个工况作参考荷载"
   *    （屈曲因子 = 临界荷载 ÷ 该工况荷载）。不给时模型必须恰好有一个工况。
   *
   * 无论是否给 `caseName`，`modal` / `buckling` / `time-history` /
   * `nonlinear-static` / `arc-length` / `p-delta` 都**不按组合叠加**：模型里的
   * 组合一律记进 {@link AnalysisRun.skippedCombinations}（原因写明分析类型不叠加），
   * 不会出现"组合没算、结果里也没有提示"。
   */
  readonly caseName?: string
  /**
   * 批量选择要解的工况；与 {@link caseName} 二选一，不能同时给出。
   *
   * 每一项都必须是当前模型中存在的工况；空数组 / 重复项 / 非字符串会被拒绝。
   * 被选工况的前置工况由编排层按依赖图自动纳入（ADR-0024 §2），因此调用方
   * 不需要自己补前置。
   */
  readonly caseNames?: readonly string[]
  /**
   * 可选进度回调：在**开始 / 模型检查与派生 / 每工况开始与结束 / 组合 /
   * 阶段 / 结束**等时点收到一条结构化日志。
   *
   * 不给时行为与返回**完全不变**（纯观测）。给了之后：
   *  - 回调在求解线程上同步调用，调用方应尽快返回（流式端点只做一次 write）；
   *  - 回调抛错会被编排层吞掉，绝不改变求解结果；
   *  - 条目里的 `at` 取编排层的 `now()`，与 `elapsedMs` 同一时钟。
   */
  readonly onLog?: SolveLogSink
}

/** 一次求解中被跳过的荷载组合。 */
export interface SkippedCombination {
  /** 组合名。 */
  readonly name: string
  /**
   * 为什么跳过。
   *
   * 两类原因：引用了未求解的工况（只解部分工况时），或该分析类型不按组合叠加
   * （modal / buckling / time-history / nonlinear-static / arc-length / p-delta）。
   */
  readonly reason: string
}

/** 自动组合生成时被跳过的一条组合。 */
export interface CombinationSkip {
  /** 生成器建议的组合名（原样保留，便于用户核对"少的是哪一条"）。 */
  readonly name: string
  /** 跳过原因：与已有组合重名、同一批里重名…… */
  readonly reason: string
}

/**
 * 一次自动组合生成的结果。
 *
 * 三个字段回答三个不同的问题，**不能互相代替**：
 *
 * | 字段 | 回答 |
 * |---|---|
 * | `added` | 实际写进文档的是哪几条（组合名，按写入顺序） |
 * | `skipped` | 生成器建议了、但**没有写**的是哪几条、为什么 |
 * | `notes` | 生成器整体上少生成了什么（缺单样式工况、某类系数本期没有） |
 *
 * `added` 为空不一定是错误：生成器可能因为"没有与样式一一对应的工况"而
 * 一条都没生成，这时 `notes` 会说明原因（见 `generateCombinations` 的契约）。
 */
export interface CombinationGenerationResult {
  /** 新写入文档的组合名，**按写入顺序**（= 生成器返回的组合顺序）。 */
  readonly added: readonly string[]
  /** 被跳过（没有写入）的组合及原因。 */
  readonly skipped: readonly CombinationSkip[]
  /** 生成器返回的说明（缺少什么、用了哪组系数）；原样转述，不改写。 */
  readonly notes: readonly string[]
  /**
   * 本次只是预览（`dryRun: true`）：`added` 是**将要写入**的组合名，文档没有变化。
   * 非 dryRun 时缺省，避免把"真的写入了"与"可以写入"混成同一份记录。
   */
  readonly dryRun?: boolean
}

/**
 * 求解结果相对**当前模型声明**的完整性汇总（B-07）。
 *
 * `stale` 回答"结果还对不对应当前输入"，本结构回答"这次到底算完了多少"。
 * 两者必须分开看：部分失败的运行同样可以 `stale:false`。
 */
export interface RunSummary {
  /** 模型声明的工况总数。 */
  readonly totalCases: number
  /** 状态为 `finished` 的工况数。 */
  readonly solvedCases: number
  /** 状态为 `not-finished` / `could-not-start` 等失败态的工况数。 */
  readonly failedCases: number
  /** 本轮没有跑的工况数（局部求解的其余工况）。 */
  readonly notRunCases: number
  /** 按组合叠加的分析类型下，模型声明了但结果里缺失的组合数。 */
  readonly skippedCombinations: number
  /**
   * 是否完整：没有失败 / 未运行的工况，且（按组合叠加时）没有缺失的组合。
   * 不含"结果是否过期"——那是 `stale` 的职责。
   */
  readonly complete: boolean
}

/** 一次补算荷载组合的结果（B-03）。 */
export interface CombinationRecomputeResult {
  /** 补算后的结果（含合并的旧工况与新增组合）。 */
  readonly run: AnalysisRun
  /** 本次新算出的组合名（按模型顺序）。 */
  readonly added: readonly string[]
  /** 仍未算出的组合及原因（`combination-skipped` 等）。 */
  readonly skipped: readonly SkippedCombination[]
  /** 结果是否有实际变化（用于决定是否发事件 / 落盘）。 */
  readonly changed: boolean
}

/* ─────────────────── 塑性铰容量提案（规范插件提供） ─────────────────── */

/**
 * 规范算出的塑性铰**两端**容量（N·m）。
 *
 * 这是**结果量**，不是材料 / 截面属性（见 `DocumentPlasticHinge`）：`Wpl` 依赖
 * 截面形状、`fy` 依赖规范与板厚分组。编排层只负责把它写进文档，
 * 不实现任何规范公式（ADR-0018）。
 */
export interface PlasticHingeCapacity {
  readonly myI: number
  readonly mzI: number
  readonly myJ: number
  readonly mzJ: number
}

/**
 * 文档里**已有**的容量；只包含实际声明了的端。
 *
 * 每端可选：`DocumentPlasticHinge.i/j` 都是可选的，用户可能只设一端。
 * 四字段全必填就只能对没设的端填 `NaN` 或重复另一端，两种都是撒谎。
 */
export interface PlasticHingeExistingCapacity {
  readonly myI?: number
  readonly mzI?: number
  readonly myJ?: number
  readonly mzJ?: number
}

/** 一根构件的容量提案（结构上与 `bio-plugin-norm-cn` 的 `PlasticHingeProposal` 相容）。 */
export interface PlasticHingeCapacityProposal {
  readonly memberId: number
  readonly memberName: string
  readonly sectionName: string
  readonly grade: string
  readonly capacity: PlasticHingeCapacity
  /**
   * 与文档已有容量的关系：
   *  - `unset`：两端都没有容量 → 应回填；
   *  - `differs`：至少一端不同，或只设了一端（半套容量不是一致陈述）→ 应回填；
   *  - `consistent`：两端都设且都在容差内 → 不重复写入。
   */
  readonly status: 'consistent' | 'differs' | 'unset'
  readonly existing?: PlasticHingeExistingCapacity
}

/** 一次容量提案的完整结果。 */
export interface PlasticHingeCapacityReport {
  readonly proposals: readonly PlasticHingeCapacityProposal[]
  /** 单根构件拿不到提案的原因（材料非钢、无牌号、变截面……）。 */
  readonly notes: readonly string[]
  /** 让整份提案不可信的数据问题；非空时调用方**不应写入任何容量**。 */
  readonly problems: readonly string[]
}

/** 牌号注入。 */
export interface PlasticHingeProposalOptions {
  /**
   * 材料 id → 钢牌号（如 `{ 2: 'Q355' }`）。
   *
   * ⚠️ 临时入口：牌号是**规范体系**里的身份（同一个 `E` 在 GB 是 Q355、
   * 在 ASTM 是 A992），目前只能由调用方显式给出。将来由"规范标注层"
   * （`codeAssignments`：材料/构件 → 标准+版本+牌号，不进派生 / IR /
   * `inputHash`）承载，届时本参数应改为从文档读取并废弃。
   * **禁止从 `material.name` 解析牌号**——改文案不应改变承载力。
   */
  readonly gradeByMaterial?: Readonly<Record<number, string>>
}

/**
 * 规范插件登记的"塑性铰容量提案提供者"。
 *
 * 与 `CombinationGeneratorSpec` 同一分层：规范怎么算 `M_pl` 是插件的事，
 * 编排层只按 id 取用。注册表归 workbench 装配根
 * （`ctx.structPlasticHingeCapacities`），规范插件 `register` 进来。
 *
 * ## `propose` 必须是纯函数
 *
 *  - **不改文档**：它拿到的是文档快照；写入必须经过撤销栈（编排层的事）；
 *  - **不读全局状态**：同一次装配在 CLI / 工具表 / 界面里必须给同样的结果；
 *  - **不抛业务异常**：缺牌号、非钢、变截面都进 `notes` / `problems` 并照常返回。
 */
export interface PlasticHingeCapacityProvider {
  /** 全局唯一 id，如 `gb50017-2017.plastic-hinge-capacity`。 */
  readonly id: string
  /** 界面与计算书里显示的名字。 */
  readonly label: string
  /** 规范标识，如 `GB 50017-2017`。 */
  readonly code: string
  /** 版本 / 修订号，写进结果溯源。 */
  readonly codeVersion: string
  /** 纯函数：文档 + 显式牌号 → 提案。 */
  propose(
    doc: ProjectDocumentV8,
    options?: PlasticHingeProposalOptions,
  ): PlasticHingeCapacityReport
}

/** 塑性铰容量提案提供者注册表（与其余注册表同构）。 */
export interface PlasticHingeCapacityRegistry {
  /**
   * 登记一个提供者。
   *
   * @throws 同一 `id` 已登记时抛出——两个实现共用一个 id，按 id 取用会静默
   *         落到其中之一，提案来源与用户选择的规范对不上。
   */
  register(provider: PlasticHingeCapacityProvider): Disposable
  /** 全部已登记提供者，按登记顺序。 */
  list(): readonly PlasticHingeCapacityProvider[]
  /** 按 id 查询。 */
  get(id: string): PlasticHingeCapacityProvider | undefined
  /** 该 id 是否已登记。 */
  has(id: string): boolean
}

/** `ctx.structPlasticHingeCapacities` 的服务面：就是这张注册表。 */
export type StructPlasticHingeCapacitiesService = PlasticHingeCapacityRegistry

/** 注册表的默认实现（与 `CombinationGeneratorRegistryImpl` 同构）。 */
export class PlasticHingeCapacityRegistryImpl implements PlasticHingeCapacityRegistry {
  readonly #providers = new Map<string, PlasticHingeCapacityProvider>()

  register(provider: PlasticHingeCapacityProvider): Disposable {
    if (this.#providers.has(provider.id)) {
      throw new Error(
        `塑性铰容量提供者 id ${JSON.stringify(provider.id)} 已被登记：` +
          '两个提供者共用一个 id 时，按 id 取用会静默落到其中之一，' +
          '提案来源将无法与用户选择的规范对应。要替换实现请先注销旧的。',
      )
    }
    this.#providers.set(provider.id, provider)
    return createDisposable(() => {
      // 只在仍是自己时删除：注销旧登记不得把同 id 的新登记一起删掉。
      if (this.#providers.get(provider.id) === provider) this.#providers.delete(provider.id)
    })
  }

  list(): readonly PlasticHingeCapacityProvider[] {
    return [...this.#providers.values()]
  }

  get(id: string): PlasticHingeCapacityProvider | undefined {
    return this.#providers.get(id)
  }

  has(id: string): boolean {
    return this.#providers.has(id)
  }
}

/**
 * `plasticHingeProposals()` 的结果：提案 + 实际使用的提供者。
 *
 * `provider` 省略表示**没有装配任何提供者**（或登记了多个但没指定 id）：
 * 此时 `notes` 说明原因，而不是抛错——只读查询要能在缺插件的 profile 里
 * 给出可读事实（"没装规范插件"），工具层再决定把它呈现为错误。
 */
export interface PlasticHingeProposalResult extends PlasticHingeCapacityReport {
  readonly provider?: {
    readonly id: string
    readonly label: string
    readonly code: string
    readonly codeVersion: string
  }
}

/** `plasticHingeProposals()` 的选项。 */
export interface PlasticHingeProposalsOptions extends PlasticHingeProposalOptions {
  /** 指定提供者 id；登记了多个时必须给，否则无法确定用哪套规范。 */
  readonly providerId?: string
}

/** 回填时被跳过的一根构件。 */
export interface PlasticHingeFillSkip {
  readonly memberId: number
  /** 跳过原因（已一致 / 文档里找不到构件……）。 */
  readonly reason: string
}

/** 一次 `fillPlasticHinges()` 的结果。 */
export interface FillPlasticHingesResult {
  /** 实际写入的构件 id（文档顺序）。 */
  readonly filled: readonly number[]
  /** 没有写入的构件及原因（典型：`consistent` 不重复写）。 */
  readonly skipped: readonly PlasticHingeFillSkip[]
  /** 提供者的 `notes` + 每条覆盖的"旧值 → 新值"（计算书 / 界面直接可读）。 */
  readonly notes: readonly string[]
}

/**
 * `fillPlasticHinges()` 的选项。
 *
 * ⚠️ 临时入口：牌号目前只能由调用方显式给出（`gradeByMaterial`）。
 * 将来由"规范标注层"（`codeAssignments`）承载，届时本参数应改为从文档读取并废弃。
 * **禁止从 `material.name` 解析牌号**——改文案不应改变承载力。
 */
export interface FillPlasticHingesOptions extends PlasticHingeProposalOptions {}

/**
 * 一次成功求解的完整记录。
 *
 * 它是**结果层的值对象**，不进入文档（ADR-0017 §一）：
 * 结果一旦写进文档，就会跟着撤销栈"恢复旧结果"，而旧结果看起来永远有效。
 */
export interface AnalysisRun {
  /** 实际使用的求解器 id（不是调用方请求的那个：`pick` 可能替你选了唯一的候选）。 */
  readonly solverId: string
  /**
   * 派生出的**工况输入**的 `hashCaseAnalysisModel`（不含 `combinations`）。
   *
   * 这是结果与输入的**唯一绑定**：当前文档重新派生出的哈希与它不一致，
   * 这份结果就必须视为过期。不绑定的话，改了模型之后旧结果会继续显示——
   * 工程软件里被误信的旧结果比报错危险得多（ADR-0017 §一）。
   *
   * 组合是求解后的按需派生结果：生成 / 编辑 / 删除组合不会改变这个哈希，
   * 也不会让已经算好的工况结果过期；改工况、荷载、约束或单元仍会。
   *
   * `result.provenance.inputHash` 在按需模式下与这里同值（求解器收到的也是
   * 工况输入）；如果某条求解器路径直接调用完整 IR，则 provenance 仍按那份
   * 输入的完整哈希记录，两者用途不同。
   */
  readonly inputHash: string
  /**
   * 派生出的 IR 的**每结点自由度数**（2 = 二维桁架、3 = 三维桁架、6 = 三维刚架）。
   *
   * 结果数组按自由度**扁平排列**（`displacements[i * dofs + k]` 是第 i 个结点的
   * 第 k 个分量），要判断某个分量是平动（m / N）还是转动（rad / N·m）就必须知道
   * 每结点有几个自由度。这个值来自**同一次派生**的 IR，不是从文档猜的：
   * 结果与分量解释用同一份输入，才不会出现"按 6 自由度解释一个 3 自由度结果"的错位。
   *
   * 工具表与界面据此把最大值拆成平动/转动两类（ADR-0016：摘要必须自带量纲，
   * 不能把 m 与 rad 混成一个数交给调用方解释）。
   */
  readonly dofs: number
  /**
   * 本次求解的**分析类型**。
   *
   * 缺省视为 `linear`：本字段引入之前的记录（以及测试替身）没有它。
   * 工具表据此决定摘要形状——模态给频率、屈曲给屈曲因子、时程给 dt/steps/峰值、
   * 几何非线性静力给载荷因子/收敛/迭代数、P-Δ 给迭代数/收敛/近临界、弧长法给
   * 步骤数/极限点/末态载荷因子、反应谱给**用了多少阶 / 三向累计参与比 / 合成后
   * 最大位移**，几者都**不吐**振型数组、整条位移历史、完整残差序列、完整路径或
   * 逐自由度响应数组；静力路径的输出形状完全不变。
   */
  readonly analysisType?: AnalysisType
  /** 派生规则指纹（规则变了但 IR 未变时，仍能看出结果来自哪套规则）。 */
  readonly derivedFingerprint: string
  /** 求解器的原始结果（含 provenance）。 */
  readonly result: SolveResult
  /** 本步骤耗时（毫秒，含检查/派生/校验/求解；不含调用方排队时间）。 */
  readonly elapsedMs: number
  /** 求解完成的时刻（ISO-8601）。 */
  readonly ranAt: string
  /**
   * 本次只解了这个工况（`RunOptions.caseName` 原样记录）。
   *
   * 完整求解时**缺省**。不能省：单工况求解且没有组合被跳过时，其余字段
   * 与完整求解完全一致，界面就无法如实标注"这次只解了恒载"。
   */
  readonly caseName?: string
  /**
   * 本次求解中被跳过的荷载组合。
   *
   * 出现即代表"这次结果不包含这些组合"，两种来源：
   *  - 只解部分工况（给了 {@link RunOptions.caseName}）时，引用了未求解工况的组合；
   *  - **不可按组合叠加的分析类型**（modal / buckling / time-history /
   *    nonlinear-static / arc-length / p-delta）：模型里的组合本来就不会被计算，
   *    与是否给 `caseName` 无关。
   *
   * 界面上要显示"基本组合已跳过：<原因>"，而不是让用户以为这只是一次完整结果的
   * 排序差异。完整求解**且**分析类型按组合叠加时字段缺省，不是空数组——
   * "没有跳过任何东西"与"跳过了但列表为空"是两件事。
   */
  readonly skippedCombinations?: readonly SkippedCombination[]
  /**
   * `true` = 本次结果按"只解工况、组合按需派生"生成。
   *
   * 此时 `result.combinations` 缺省不完整是**有意如此**，不是漏算：
   * `summarizeRun()` 不把组合计为 skipped，`complete` 只看工况。旧结果 /
   * 直接调用求解器的 eager 结果不带此字段（缺省按原口径计算组合完整性）。
   */
  readonly combinationsDeferred?: boolean
  /**
   * 本次求解的**非致命**警告：结果仍然返回，但存在用户必须知道的力学前提。
   *
   * 当前来源（几何非线性静力 / P-Δ / 弧长法的诊断）：
   *  - **已越过极限点但未跳支**（`instabilityDetected === true` 且
   *    `snapThroughSuspected !== true`，典型是位移控制下的峰后段）：路径连续，
   *    但构形已在峰后（软化/不稳定）段，不能按线弹性/稳定构形直接用于设计；
   *  - **内核不提供稳定性诊断**（旧内核缺 `snapThroughSuspected`）：无法确认
   *    结果是否落在跳跃后分支，必须显式报告为"未知"，不得静默当成安全；
   *  - **P-Δ 近临界**（`pDelta.nearCritical === true`）：迭代已收敛，但位移放大
   *    接近 `1/(1−P/Pcr)` 的渐近段，精度不足以做设计，必须提示做屈曲分析；
   *  - **弧长法越过极限点**（`arcLength.limitPointDetected === true`）：路径连续、
   *    能跟踪后屈曲段，但末态落在峰后/远分支上，**不是设计荷载下的静力解**。
   *
   * 与"抛错"的分工：`snapThroughSuspected === true` 时结果**不是**该荷载下的
   * 静力解，`run()` 直接抛错、不缓存；只有"结果可用但前提被突破"才写进这里。
   *
   * **缺省 = 没有警告**（不是空数组）：与 `skippedCombinations` 同一条约定，
   * "没有需要提示的东西"和"提示列表为空"是两件事。
   */
  readonly warnings?: readonly string[]
  /**
   * 这次结果是否**完整**（B-07）：模型声明的工况全部完成，且按组合叠加的分析
   * 类型没有缺失组合。与 {@link stale} 正交——部分失败的结果可以既完整标记为
   * `false`、又因为模型没变而 `stale:false`。
   *
   * 可选：旧结果文件 / 测试替身可能没有；读取方应退回 `runSummary.complete`，
   * 再退回旧的 `skippedCombinations` 判据，而不是把缺失当成 `true`。
   */
  readonly complete?: boolean
  /**
   * 完整性汇总（`solvedCases` / `failedCases` / `skippedCombinations` / `complete`）。
   *
   * 写在此处的取值来自**合并后**的结果，保证 `/api/struct/state` 与导出读到的
   * 是同一份口径，而不是某一次局部求解的瞬时结论。
   */
  readonly runSummary?: RunSummary
}

/** 施工阶段的一次求解选项（ADR-0022 §五 / §七，T2）。 */
export interface RunStagedOptions {
  /**
   * 显式指定求解器（对拍时用作基准）。
   *
   * 与 {@link RunOptions.solverId} 同一语义：给了就**只认它**，它算不了阶段子模型
   * 时显式失败，不会退回别的候选。**整次阶段运行共用一个求解器**——
   * 逐阶段换求解器会让"第 k 阶段的增量在谁的刚度上解出来的"不可判定。
   */
  readonly solverId?: string
  /** 可选进度回调；语义同 {@link RunOptions.onLog}（逐阶段时 scope 为 `stage:<名>`）。 */
  readonly onLog?: SolveLogSink
}

/**
 * 一个阶段的**某类量**（累计 / 增量共用一个形状）。
 *
 * 数组都按**完整模型的扁平自由度布局**给出（`displacements[nodeIndex * dofs + k]`），
 * 尚未激活的结点分量为 0——这样"同一根柱在第 1/2/3 阶段的位移"可以按 id
 * 直接比较，不必维护逐阶段的重编号映射（ADR-0022 §二③）。
 *
 * **缺省 ≠ 零**：求解器没有导出该量时字段缺省，而不是补一组 0。
 */
export interface StagedStageQuantities {
  /**
   * 位移（m / rad，随自由度）。
   *
   * `cumulative` 是阶段末的**总量**（含前序阶段、含新结点的安装位移）。
   *
   * `incremental` 的**口径随分析类型**（唯一的差别，新结点才有）：
   *  - **线性阶段**（T2）：编排层自己算安装位移场，所以新结点的增量是"安装之后
   *    的变形"、**不含**刚体延伸；
   *  - **非线性阶段**（T3）：内核只给累计量、不导出各单元的 `u_act`，所以
   *    `incremental = 本阶段累计 − 上一阶段累计`，新结点的增量里**含**安装位移。
   *
   * 两者的 `cumulative` 完全一致，"阶段末构形"不受影响；需要"安装后的变形"时
   * 必须用非线性结果时请用 `cumulative` 减去安装前的构形（或直接读端力）。
   */
  readonly displacements: Float64Array
  /** 支座反力（N / N·m）；求解器没导出时缺省。 */
  readonly reactions?: Float64Array
  /**
   * 逐单元端力表（`bases` 逐单元口径，与 `CaseResult.localEndForces` 同形状）。
   *
   * `incremental` 就是本阶段子模型求解给出的端力（它天然等于 `K_e·Δu − f_eq`）；
   * `cumulative` 是按单元 id 把各阶段增量**累加**后的总量。新单元只有本阶段起
   * 才有端力（前序阶段对它是 0）。
   *
   * 求解器没导出端力、或端力表没覆盖本阶段全部活动单元时缺省——
   * "没算"不能写成"内力为零"。
   */
  readonly endForces?: ElementLocalEndForces
}

/**
 * 一个施工阶段的求解结果（ADR-0022 §五 / §七，T2）。
 *
 * ## 物理语义（ADR-0022 §三）
 *
 * 第 k 阶段的增量方程是 `K(E_k)·Δu_k = ΔF_k`（`E_k` = 累计活动集），
 * 本阶段子模型**独立求解**得到的就是 `Δu_k` 与增量端力；编排层负责：
 *
 *  - 把子模型位移按全局结点 id 散射到完整模型布局；
 *  - 给新激活结点补上**刚体延伸**（安装构形），得到 `cumulative.displacements`；
 *  - 把增量端力、反力按 id 累加到前序阶段。
 *
 * 因此"新构件出生无应力"由构造保证：新单元在子模型里从参考构形（无初始应力）
 * 开始，而它的安装位移 `u_act` 恰好是刚体延伸（对单元而言是刚体运动、不产生应变）。
 */
export interface StagedStageResult {
  /** 文档层阶段 id（只做身份，不进阶段哈希）。 */
  readonly stageId: number
  /** 阶段名（= 阶段子 IR 的增量工况名，进阶段哈希）。 */
  readonly name: string
  /** 该阶段**子 IR** 的 `hashAnalysisModel`——结果溯源用。 */
  readonly inputHash: string
  /** 本阶段新增激活的构件 id（文档 id）。 */
  readonly members: readonly number[]
  /** 本阶段新增激活的单元 id（与完整模型同一套编号）。 */
  readonly elements: readonly number[]
  /**
   * 本阶段末的**累计活动单元** id（含前序阶段；与完整模型同一套编号）。
   *
   * `elements` 只是本阶段**新增**的单元；要按"阶段末还剩哪些构件在参与刚度"
   * 做查询 / 出图，请用本字段（阶段只增不减，所以它就是前 k 个阶段 `elements` 的并集）。
   */
  readonly activeElements: readonly number[]
  /**
   * 本阶段的求解结果（`cases` 以阶段名为键）。
   *
   * - **线性阶段**（T2）：本阶段子模型的**原始**求解结果。⚠️ **纯激活阶段**
   *   （本阶段没有任何荷载）的增量恒为零；为了让端力/反力有正确的逐单元元组长度，
   *   编排层用一条**空增量工况**求解该阶段子模型，此时
   *   `result.provenance.inputHash` 是那条空工况模型的哈希，而 {@link inputHash}
   *   仍是不含空工况的阶段子 IR 哈希（零荷载，两者语义等价）。
   * - **非线性阶段**（T3）：**编排层合成**的结果——非线性没有"单阶段独立求解"
   *   这回事（一次推进整条序列）。`cases[阶段名]` 给的是本阶段**增量**
   *   （累计相减，与线性路径同名的量同口径），`provenance` 指向**整条阶段序列**
   *   （`inputHash = hashStagedAnalysis(阶段序列)`）。
   */
  readonly result: SolveResult
  /** 累计量（阶段末，含前序阶段）。 */
  readonly cumulative: StagedStageQuantities
  /** 本阶段增量（不含前序）。 */
  readonly incremental: StagedStageQuantities
  /** 本阶段的非致命提示（例如求解器没导出端力/反力）。 */
  readonly warnings: readonly string[]
  /**
   * 本阶段的 **Newton 迭代总次数**（含自动折半重试）。
   *
   * **只对非线性阶段（T3）给出**：线性阶段是"解一次方程"，没有迭代这回事，
   * 缺省就是缺省（不是 0 次）——0 次迭代在非线性里是一个有意义的结论
   * （本阶段外荷载为零、上一阶段已平衡，见 ADR-0022 §八 算例 C）。
   */
  readonly iterations?: number
}

/**
 * 一次**阶段化**求解的完整记录（ADR-0022 §五"结果缓存"）。
 *
 * 与 {@link AnalysisRun} 是**两个缓存槽**：
 *
 *  - `AnalysisRun` 绑定 `hashCaseAnalysisModel(模型)`（一次性分析，只含工况输入）；
 *  - `StagedAnalysisRun` 绑定 `hashStagedAnalysis(阶段子模型序列)`（逐阶段分析）。
 *
 * 两种运行模式**不能互相顶替**：同一份文档先算一次性、再算阶段化，各自的结果
 * 必须留在自己的槽里；否则"我明明算了阶段"会拿到一次性结果（反之亦然），
 * 那是数字对但题不对的最危险情形。
 */
export interface StagedAnalysisRun {
  /** 实际使用的求解器 id（整次运行共用一个）。 */
  readonly solverId: string
  /**
   * `hashStagedAnalysis(阶段子模型)`：阶段结果的输入哈希。
   *
   * 它覆盖**有序**阶段序列（阶段顺序 / 激活集合 / 阶段荷载 / 阶段名），
   * 不覆盖阶段 id。与 `hashAnalysisModel(完整模型)` 不同槽。
   */
  readonly inputHash: string
  /** 完整模型的每结点自由度数（结果数组按它归到平动/转动）。 */
  readonly dofs: number
  /** 派生规则指纹（规则变了但 IR 未变时，仍能看出结果来自哪套规则）。 */
  readonly derivedFingerprint: string
  /** 按施工顺序排列的阶段结果。 */
  readonly stages: readonly StagedStageResult[]
  /** 本次运行耗时（毫秒；含检查/派生/校验/逐阶段求解/累加）。 */
  readonly elapsedMs: number
  /** 求解完成的时刻（ISO-8601）。 */
  readonly ranAt: string
  /** 所有阶段的非致命提示的汇总（缺省 = 没有提示，不是空数组）。 */
  readonly warnings?: readonly string[]
}

/**
 * 单级校验缓存（文档校验或 IR 校验之一）的命中统计。
 *
 * 两级分开报，是因为"重复校验"可能只发生在其中一级（例如编辑事件已经校验过
 * 文档，只读出口只剩 IR 校验要跑）；只给一个合计无法判断该修哪条路径。
 */
export interface ValidationCacheTierStats {
  /** 命中次数（同一 `revision` + 同一特化注册表下复用已有结论）。 */
  readonly hits: number
  /** 未命中次数（每未命中一次就要真的跑一次校验器）。 */
  readonly misses: number
  /** 真正执行校验器的次数（成功与失败都计；失败结论不入缓存，下次仍会重跑）。 */
  readonly validations: number
  /** 当前保留的缓存条目数（每级最多 {@link VALIDATION_CACHE_ENTRIES} 条 LRU）。 */
  readonly entries: number
}

/**
 * 校验缓存统计（`StructAnalysisService.validationCacheStats()` 的返回形状）。
 *
 * 顶层 `hits` / `misses` / `validations` / `entries` 是两级之和；`document` /
 * `analysis` 给出各自的明细。`validations` 是"校验器真的跑了几次"，
 * 不区分成功 / 失败——失败也要跑，计数才有意义。
 */
export interface ValidationCacheStats extends ValidationCacheTierStats {
  /** `validateProjectDocument` 缓存的明细。 */
  readonly document: ValidationCacheTierStats
  /** `validateAnalysisModel` 缓存的明细。 */
  readonly analysis: ValidationCacheTierStats
}

/**
 * 每级校验缓存最多保留几条（LRU）。
 *
 * 2 覆盖"当前 revision + 上一版"：撤销 / 重做回到上一版时可以直接命中它的
 * 旧结论；再多只是和派生缓存一起白占内存（校验结论是小对象，条目数只是
 * 防止无限增长，不是性能旋钮）。
 */
export const VALIDATION_CACHE_ENTRIES = 2

/**
 * `ctx.structAnalysis` 的服务面——**编排，不含 UI**。
 *
 * 界面、CLI 与工具表（ADR-0016）三处复用同一段逻辑，靠的就是这一层里
 * 没有按钮、没有对话框、没有"当前选中构件"这类界面状态。
 *
 * ## 状态机（两档打开模式）
 *
 * ```
 * 未打开 ──open(合法文档)──▶ 空闲（可分析） ◀──────── 一次 run 成功 ──────────┐
 *    ▲                         │  ▲                                          │
 *    │                         │  └──────── run 失败（保持上次结果） ─────────┘
 *    │                         │
 *    │                 open(有内容层 error 的文档, { mode: 'editable' })
 *    │                         ▼
 *    └── open(修好的文档) ── 只能编辑（analysisBlocked = true）
 *                              │  edit() 照常可用；run()/runChecks() 拒绝；
 *                              │  derivedModel()/result() 返回 undefined
 *                              └─ 修好后**重新 open** 才恢复分析
 * ```
 *
 * - `open` 两档：
 *   - `strict`（缺省）：文档存在 `error` 级问题就拒绝，错误消息与旧行为逐字一致；
 *   - `editable`：允许打开有**内容层** error 的文档（否则"文档坏了 → 打不开 →
 *     永远修不了"），但 `analysisBlocked = true`：`run()` / `runChecks()` 显式拒绝，
 *     `derivedModel()` / `result()` 返回 `undefined`、`stale` 为 `false`。
 *     文件层 error（`document-malformed` / `format-version-unsupported` /
 *     `units-unsupported`）仍拒绝——那不是"内容写错了"，编辑器也改不了；
 * - **`analysisBlocked` 只在打开时判定，编辑修好也不会自动解除**。要恢复分析必须
 *   重新 `open(document, { mode: 'editable' })`（或 `document()` 后重新打开）。
 *   刻意不做原地重校验：两套"当前能不能分析"的判定迟早会给出不同答案；
 * - `run` 期间 `edit()` 与第二次 `run()` 一律**显式拒绝**（见各方法说明）；
 * - 编辑**绝不**自动重算：一次求解可能几百毫秒到几十秒，
 *   自动触发会卡界面、也说不清"我刚改的算没算"（ADR-0017 §一）。
 */
export interface StructAnalysisService {
  /**
   * 打开一份文档；可选**宽松打开**（`editable`）用于修复坏文档。
   *
   * ## 两档模式
   *
   * - `strict`（缺省）：存在 `error` 级问题就拒绝。错误消息与 `StructModelStore.from`
   *   逐字一致（列出全部 error 的 code 与修法），旧调用方行为不变；
   * - `editable`：允许打开内容层有 `error` 的文档，此时 `analysisBlocked()` 为 `true`，
   *   **分析入口全部被拦**（`run()` / `runChecks()` 抛出可操作消息并列出全部 error，
   *   `derivedModel()` / `result()` 返回 `undefined`，`stale` 为 `false`），
   *   但 `edit()` / `check()` / `document()` / 从库导入等编辑与只读能力照常可用。
   *
   * 文件层不可解释的三种 error（`document-malformed` / `format-version-unsupported` /
   * `units-unsupported`）在 `editable` 下**仍拒绝**：那是"数据根本不是本程序能解释的
   * 文档"，进编辑器也改不了。
   *
   * ## 打开决策是打开时刻的快照
   *
   * `analysisBlocked` 由 store 用**打开时注入的宿主特化注册表**校验决定
   * （内容层是否 error）；打开/编辑后的校验（`#collectIssues`，也就是事件载荷与
   * `documentIssues()` 的结论）使用**当时**注入的特化注册表。`check()` 总是用
   * 当前表；插件后装而文档未变时，事件与 `documentIssues()` 仍保留上次结论。
   * 打开后特化插件后装/卸载、或编辑之后，两者可能不同；不得互相替代：
   *  - 用当前展示口径反推打开判定，会把"打开后才装的插件"特有的 error 误算成
   *    打开时就禁止分析；
   *  - 用打开快照做展示，会吞掉打开后才安装的插件能解释的属性问题。
   *
   * ## 恢复分析只能靠重新打开
   *
   * `editable` 打开后，即使 `edit()` 把 error 全部修好，`analysisBlocked()` **仍为 true**：
   * 判定只在打开那一刻做一次。要恢复分析请修好后重新
   * `open(document, { mode: 'editable' })`（`document()` 返回的是可重开的深副本）。
   * "编辑后自动解除"会让"当前是否可分析"出现第二个判定口径，而两套判定迟早分叉。
   *
   * @throws 文档不可开（版本/单位/结构不对）、文件层 error、或 `strict` 下存在任何
   *         `error` 级问题时抛出，消息列出全部 error 的 code 与修法。
   *         `warning` 不阻止打开（缺特化插件、旧约定版本仍应能只读查看，ADR-0017 §五）。
   *
   * 打开成功后发 `struct/document-changed`：`invalidated` 为空集
   * （换文档是整体替换，旧文档的失效名对新文档没有意义），`issues` 是**打开后**的
   * 展示校验结果，`analysisBlocked` 是打开时的分析禁令——订阅方用后者决定
   * 是否禁用"求解 / 验算"，不必自己数 error。
   */
  open(document: ProjectDocument | ProjectDocumentV8, options?: OpenDocumentOptions): void

  /** 当前宿主装配的文档校验注册表（含已注册特化）；供编辑 / 导入 / 另存为与打开保持同口径（ADR-0079 A-18）。 */
  validationRegistries?(): DocumentRegistries

  /**
   * 当前文档是否**只能编辑、不能分析**。
   *
   * `true` 只可能来自 `open(document, { mode: 'editable' })` 且打开时存在内容层
   * `error`。此时：
   *  - `run()` / `runChecks()` 拒绝（消息列出打开时的全部 error）；
   *  - `derivedModel()` / `result()` 返回 `undefined`，`stale` 为 `false`；
   *  - `edit()` / `check()` / `document()` 照常可用。
   *
   * ⚠️ **编辑修好 error 不会自动把它变回 `false`**：分析禁令在打开时一次性判定，
   * 恢复分析必须重新 `open(...)`。这不是遗漏，而是拒绝让"能不能分析"有两个判定口径
   * （见 `open` 的说明）。消费方若想"修好后立刻恢复分析"，应该重新打开文档。
   *
   * 未打开文档时返回 `false`：没有文档就谈不上"被禁止分析"；需要区分
   * "没打开"与"能分析"的调用方请用 `document()`（未打开会抛可操作错误）。
   */
  analysisBlocked(): boolean

  /**
   * 当前文档的问题（**最近一次 `open` / `edit` 后的校验结果**）。
   *
   * `check()` 是**现算**的诊断入口；本方法回答的是另一个问题：订阅方刚收到的
   * `struct/document-changed` 里那份 `issues` 是不是当前文档的最新结论。
   * 两者平时一致，但特化插件在 `open` 之后才装载时，`check()` 可能立刻不一样
   * （注册表是活表），而本方法仍返回上次事件对应的那一次结果。
   *
   * 返回的是只读数组：调用方**不得修改**（与 `checkSpecs()` 一样是内部状态）。
   *
   * ⚠️ 这是**展示口径**（最近一次校验时注入的特化注册表），不要用它推断能否分析：
   * 打开决策与 `analysisBlocked` 用的是打开时刻注入的特化注册表那一次校验。
   * 两者在打开时一致；若之后特化插件后装/卸载，`check()` 立刻按新表，而已有
   * 事件结论要等下一次校验才会更新。
   *
   * @throws 从未 `open` 过时抛出——没有文档时"没有问题"是错误答案。
   */
  documentIssues(): readonly DocumentIssue[]

  /**
   * 最近一次成功 `open()` 的**打开决策口径**问题清单（打开时刻注入的特化注册表）。
   *
   * 与 {@link documentIssues} 的展示口径不同：这份就是 `StructModelStore.open`
   * 判定"能不能打开 / 能否分析"时用的清单。打开请求的 `issues` 字段可以直接
   * 复用它，不必把同一份文档再用同一张注册表校验一遍。大文档上一次文档校验
   * 约 1 秒级，而打开路径原本已经在校验这件事。
   *
   * 可选：不提供的服务实现，打开响应仍按自己的校验口径计算。实现方必须保证
   * 返回值是**当前已打开文档**对应的打开决策清单；未打开时抛出可操作错误。
   */
  openIssues?(): readonly DocumentIssue[]

  /**
   * 当前文档的 **v7 文档**（joints 一等实体，**深副本**）。
   *
   * 返回 `structuredClone` 的完整副本：调用方怎么改都碰不到仓库状态。
   * 这一点是硬要求，不是风格——浅拷贝的后门能让调用方改掉嵌套实体却绕过
   * 编辑入口的失效标记，于是 `stale` 仍为 false、`result()` 继续返回
   * 基于旧输入的结果，正是 ADR-0017 §一 禁止的"过期结果冒充有效"。
   *
   * ADR-0056 D2：v6 编辑视图已删除，本方法是**唯一**的文档出口；仍在按 v6
   * 形状读几何的消费者（设计验算 / 文档校验，见 D4）由编排层内部投影，
   * 不再从服务面暴露 v6 形状。
   *
   * @throws 从未 `open` 过时抛出。
   */
  document(): ProjectDocumentV8

  /**
   * 当前文档的单调修订号（`StructModelStore.revision`），未打开文档时 `undefined`。
   *
   * 读路径的派生缓存以 `(工作区, revision)` 为键：同一个 revision 下文档不会变，
   * 缓存命中就不可能"把 A 文档的 IR 配给 B 文档"。命令 / 撤销 / 重做 / 换文档
   * 都会让号变化，因此缓存失效不需要任何额外的显式清理。
   *
   * 可选：只实现 `document()` 的测试替身可以不给；读路径在缺号时退回"每次现算"。
   */
  revision?(): number | undefined

  /**
   * 当前文档的**完整派生结果**（只读出口，按 `store.revision` 缓存）。
   *
   * 与 {@link derivedModel} 共用同一份 IR：`/api/state`、`/api/solve`、
   * `/api/struct/state` 与编辑响应都从这里取，**一次编辑只派生一次**。
   * 不写 store 的派生缓存 / 依赖图，也不发事件（与 `derivedModel` 同一保证）。
   *
   * @throws 未打开文档、`analysisBlocked()` 为 `true` 或派生失败时抛出可操作
   *   错误——读路径会把它折成 `derivationError`，查询 `derivedModel()` 折成
   *   `undefined`。
   *
   * 可选：只实现 `document()` 的测试替身可以不提供；读路径会退回自行派生。
   */
  derivation?(): DerivationResult

  /**
   * 当前文档的派生结果（**只读出口**）。
   *
   * 派生是纯函数 `(doc) => IR`（ADR-0017）：结果按 `store.revision` 缓存，
   * 同一版文档只派生一次，但**不写 store 状态**、不发事件、不碰命令栈，
   * 也不会让 `result()` / `stale` 变化。它给真机测试与诊断一个正经的读入口，
   * 不必再借 `edit()` 的回调去 `store.derive()`——那条路会让"读"看起来像"写"，
   * 而且一旦回调里失手改了 store 就绕过了所有只读保证。
   *
   * 与 {@link document} 的区别：`document()` 返回文档层（深副本），
   * 本方法返回派生后的分析模型 IR 与规则指纹。需要结果绑定的输入哈希请用
   * `run()` / `result()`，因为哈希只在求解管线里与结果一起产生。
   *
   * @returns 未打开文档、`analysisBlocked()` 为 `true`、文档存在 `error` 级问题、
   *          派生失败、或派生出的 IR 不自洽时返回 `undefined`（与 `run()` 的几道校验
   *          同口径），**不抛异常**。宽松打开后没有可分析的模型时，这里只表现为
   *          "没有派生结果"，不是异常控制流。
   */
  derivedModel():
    | {
        readonly model: AnalysisModel
        readonly fingerprint: string
        /**
         * 构件 id → 它派生出的单元 id 列表（**按沿杆长顺序**）。
         *
         * 与 `DerivationResult.memberToElements` 是同一份映射：结果层要把逐单元
         * 应力**聚合回构件**（i 端取第一个单元、j 端取最后一个单元），没有它
         * 只能按结点/几何猜，变截面构件一猜就错。
         */
        readonly memberToElements: ReadonlyMap<number, readonly number[]>
      }
    | undefined

  /**
   * 模型检查：返回问题清单，**不抛异常**。
   *
   * 与 `open` 用的是同一条校验边界（`validateDocumentForOpen`：v7 校验器 +
   * 投影后补齐的内容层规则），但用的是**当前**注入的特化注册表（展示口径）；
   * `run` 之前再查一次，是为了挡住**打开之后编辑出来的**问题。`editable` 打开
   * 的坏文档在这里仍会列出 error——那正是用户需要看到的清单，它**不**表示分析
   * 禁令可以解除。
   *
   * @throws 从未 `open` 过时抛出（"没有文档可查"是可操作错误，不是空报告）。
   */
  check(): DocumentValidationReport

  /**
   * 校验缓存的命中统计（诊断用，P6 Phase 0b）。
   *
   * `check()` 的 `validateDocumentForOpen` 与 `derivedModel()` 的
   * `validateAnalysisModel` 都按 `(revision, 特化注册表)` 缓存：同一版文档的重复
   * 读只校验一次。这里把 hits / misses / validations 以及两级缓存各自的口径
   * 一起暴露出来——只报一个合计会让"到底哪个校验器在重算"无法判断。
   *
   * 不变式（测试据此断言"没有重复校验"）：
   *  - 同一 revision、同一特化注册表下，`check()` / `derivedModel()` 重复调用
   *    **不增加** `validations`；
   *  - 编辑 / 撤销 / 重做 / 换文档会换 revision，`validations` 必定增加；
   *  - 后装载 / 注销特化插件会改变注册表指纹，文档校验随之重算（`check()` 的
   *    "表是活的，不是快照"契约不变）。
   *
   * 可选：只实现 `document()` 的测试替身可以不提供；`/api/health` 缺失时按
   * 零统计返回，形状不变。
   */
  validationCacheStats?(): ValidationCacheStats

  /**
   * 跑一遍：检查 → 派生 → 校验 IR → pick 求解器 → 求解 → 缓存 → 通知。
   *
   * 任何一步失败都**不做降级**：`analysisBlocked()`、文档有 error、派生失败、
   * IR 不自洽、选不出求解器、求解器抛错，都会以可操作错误拒绝，且**不覆盖上一次
   * 成功结果**（旧结果仍由 `result()` 按 inputHash 判定是否可用）。
   *
   * `editable` 打开后 `analysisBlocked()` 为 `true` 时，在调用 `store.derive()`
   * **之前**就以可操作消息拒绝（列出打开时的全部 error code+message），
   * 不会产生部分结果，也不会发 `struct/result-changed`。
   *
   * 给了 `options.caseName` 时只解该工况：引用了其他工况的组合会被编排层
   * **过滤掉并记录在 {@link AnalysisRun.skippedCombinations}**，而不是交给
   * 求解器去报错（文档里带组合是正常状态，不该逼用户先删组合）。
   *
   * 分析类型本身不按组合叠加时（modal / buckling / time-history /
   * nonlinear-static / p-delta），模型里的组合**无论有没有 `caseName`** 都会被记录在
   * `skippedCombinations` 里；这类分析的结果里不会出现组合，不记录就等于
   * "组合静默消失"。
   *
   * **并发策略：显式拒绝。** 本服务同一时刻只允许一次求解：正在计算时再调用
   * `run()` 会立刻以错误拒绝，而不是返回同一个 Promise。理由是对拍场景下
   * 两次调用的 `RunOptions` 可能不同（`solverId` / `caseName`），
   * 把 B 的请求接到 A 的 Promise 上，会让"这份结果是谁算的"变得不可判定——
   * 那正是本层要消灭的静默错误。需要并行对拍时，各自 `open` 一份文档、各用一个实例。
   *
   * @throws 未打开文档、已有一次计算在跑、`caseName` 不存在、或任一编排步骤失败。
   */
  run(options?: RunOptions): Promise<AnalysisRun>

  /**
   * 最近一次**成功**的结果；与当前文档不匹配时返回 `undefined`。
   *
   * 判定不靠"版本号变了没有"，而是**重新派生并与 `inputHash` 比对**：
   * 改了再撤销回去，输入哈希与原来一致，结果重新可用（撤销后还要用户再算一遍
   * 是没必要的）；反过来，哈希不一致时**绝不返回旧结果**。
   *
   * `analysisBlocked()` 为 `true` 时提前返回 `undefined`：没有可分析模型就
   * 证不出任何结果仍对应当前文档。这是查询，不抛异常。
   */
  result(): AnalysisRun | undefined

  /**
   * 当前文档的结果缓存绑定：`{ guid, inputHash }`，供结果持久化使用。
   *
   * `inputHash` 与 {@link result} / `stale` 完全同源（`hashCaseAnalysisModel(工况输入)`），
   * 只是把"读文档 + 派生 + 哈希"收进服务工作台自己的 revision 缓存：打开文档后
   * `restoreForOpen` 先算一次，随后 `adoptRun` 校验同一份结果时直接命中，不必
   * 再把整份 IR 规范化成字符串。8 万构件规模上一次完整哈希约 2 秒级。
   *
   * 文档不可分析 / 派生失败 / guid 缺失时返回 `undefined`（读取结果缓存是增强，
   * 不应因此让打开失败）。可选：不提供时调用方退回"document() + derivedModel() +
   * hashCaseAnalysisModel"的旧路径，语义相同。
   */
  resultCacheBinding?(): { readonly guid: string; readonly inputHash: string } | undefined

  /**
   * 登记一份**在别处算出来的**结果（P9：求解在 worker 线程里执行）。
   *
   * 求解搬进 worker 后，主线程的工作台不再调用 `run()`，但 `/api/state`、结果
   * 面板、导出读的都是工作台的结果缓存与当前文档。若主线程不登记，会出现
   * "求解成功、界面却看不到结果"——比阻塞更糟。本方法就是那条登记通道：
   *
   *  1. 结果必须绑定**当前文档**：重新派生并与 `run.inputHash` 比对，不一致就
   *     拒绝（错误消息带上两边的哈希，可操作）。这条规则与 `result()` 的过期
   *     判定同源，不新增第二套"结果是否有效"的真相；
   *  2. 与 `run()` 一致：`analysisBlocked()` 时拒绝；登记成功后发
   *     `struct/result-changed`（订阅方在事件里 `result()` 必须已经能看到）；
   *  3. **不做** `run()` 里的检查 / 派生 / IR 校验 / 求解器调用——那些已经在
   *     算它的进程里做过了；本方法只回答"把它登记为当前结果"。
   *
   * @throws 从未 `open` 过、`analysisBlocked()`、当前文档派生失败、或
   *         `run.inputHash` 与当前输入不一致（结果属于另一份模型）时抛出。
   */
  adoptRun(run: AnalysisRun): AnalysisRun

  /**
   * 当前结果的完整性汇总（B-07）；没有可用结果时返回 `undefined`。
   *
   * `stale` 回答"结果还对不对应当前输入"，本方法回答"这次算完了多少"。
   * 口径与写进 {@link AnalysisRun.runSummary} 的完全一致，按当前模型声明计数。
   * 可选：只提供最小查询面的测试替身可以不实现；调用方应退回
   * `run.runSummary` / `run.complete`。
   */
  runSummary?(): RunSummary | undefined

  /**
   * 用**已有工况结果**补算所有依赖已满足的荷载组合（B-03）。
   *
   * 只做纯代数叠加，不调用求解器；组合规则与求解管线同一套（`srss`、
   * 非线性来源、反应谱包络等仍按原口径跳过并写 `combination-skipped`）。
   * 结果写回结果缓存并发 `struct/result-changed`；不修改文档、不进撤销栈。
   *
   * 典型用途：分批 `caseName` 求解后，把跨批次的组合补齐；服务端在
   * `adoptRun` 合并后已自动调用同一实现，本方法是显式重算入口。
   *
   * @throws 没有结果 / 结果已过期 / 正在求解时抛出可操作错误。
   */
  recomputeCombinations?(): CombinationRecomputeResult

  /**
   * **按需**用当前已完成的工况结果合成一条荷载组合（不调用求解器）。
   *
   * 与 {@link recomputeCombinations} 的区别：本方法只计算请求的那一条，
   * 不把结果写回主结果缓存、不发事件、不污染状态快照。查看单条组合时
   * 使用它；验算等需要全量组合的入口使用
   * {@link resultWithCombinations}。
   *
   * @param fields 只合成这些字段；省略 = 全部字段。用于按视图裁剪按需响应，
   *   不写回主结果。给定空数组或未知字段显式失败。
   * @throws 没有有效结果 / 组合不存在 / 组合不可合成（`combination-skipped`）时
   *         抛出可操作错误。
   */
  combinationResult?(
    name: string,
    fields?: readonly CombinationResultField[],
  ): CaseResult | EnvelopeCaseResult

  /**
   * 返回一个**临时物化**了当前全部荷载组合的结果视图。
   *
   * 组合用当前工况结果 + 当前组合定义合成；不写回 `#lastRun`、不发事件、
   * 不进入持久化/状态快照。验算和设计插件在运行时使用；找不到有效结果 /
   * 结果过期时抛出与 {@link result} 同口径的错误。
   */
  resultWithCombinations?(): AnalysisRun

  /**
   * 删除若干工况的结果，并**级联**把依赖它们的下游置 `not-run`
   * （ADR-0024 §2 执行规则 4）。
   *
   * 为什么是服务端职责：级联方向由**依赖图**决定（`continuesFrom` /
   * `modalCase` / `referenceCase` / `fromCase` / 组合分项），而依赖图只有服务端
   * 能从派生 IR 推导。客户端自己删结果表里的几项，会留下"B 还显示用旧 A 算出的
   * 数"——看起来正常、实际错误。
   *
   * 只有 `finished` 的工况有结果可删：删一条未运行 / 无法启动的工况会明确报错
   * （给当前状态），不静默成功。文档不变，所以 `inputHash` 不变；删掉的只是结果项。
   *
   * @throws 没有结果 / 结果已过期 / 工况不存在 / 该工况没有结果时抛出可操作错误。
   */
  deleteCaseResults(caseNames: readonly string[]): AnalysisRun

  /**
   * 清空**全部**求解结果缓存（「解锁模型」经用户确认后调用）。
   *
   * 与 {@link deleteCaseResults} 的分工：后者按工况名删一部分、保留 run 槽
   * （下一条工况还能接着算），本方法回答"把结果全部丢掉"。三件事一起做：
   *
   *  1. 把当前 run 里**有结果的工况**交给 `deleteCaseResults()`，让依赖图级联
   *     （与单条删除同一条路径，不在这里重写一遍依赖规则）；
   *  2. 丢掉一次性结果 / 阶段结果两个缓存槽——模态、屈曲只有"整体分析"结果，
   *     没有工况名可以交给 `deleteCaseResults`；阶段结果又是另一个槽。只删工况
   *     会留下"面板说尚未求解、快照里还有模态表"的半截状态；
   *  3. 不碰文档、不进撤销栈、不发 `struct/document-changed`：结果不是文档内容
   *     （ADR-0017 §一），清结果也不该让用户"撤销回旧结果"。
   *
   * 幂等：没有结果（含从未求解 / 结果已过期）时返回 0，不报错。
   *
   * @returns 实际删除的**已完成工况结果**条数。模态 / 屈曲 / 时程 / 阶段结果
   *   一并清空但不计入（它们不是工况结果，没有工况名可数）。
   * @throws 从未打开文档、或正在计算时抛出可操作错误。
   */
  clearResults(): number

  /**
   * 关闭当前已打开文档并清空文档级缓存与结果槽（多会话隔离切到空白会话用，ADR-0078 M3）。
   * 正在求解时拒绝；未打开文档时幂等返回。
   */
  closeDocument?(): void

  /**
   * 是否正在求解（有 pending 的 `run` / `runStaged`）。
   *
   * 只读观测位，给宿主在写路由上做**前置 409** 用：服务自己的写入口已经会
   * 拒绝，但让 HTTP 层在解析请求体之前就说清"求解进行中"比等 `edit()` 抛错
   * 再映射更直接。不影响任何既有语义。
   */
  readonly solving?: boolean

  /**
   * 文档是否已变更导致结果过期。
   *
   * - 从未成功求解过：`false`（没有"旧结果"这回事）；
   * - `analysisBlocked()` 为 `true`：`false`（打开就禁止分析，没有可过期的结果；
   *   `result()` 已返回 `undefined` 表达了"没有可用结果"）；
   * - 成功求解过、且当前派生出的 IR 哈希与结果绑定的不一致：`true`；
   * - 当前派生失败（例如截面被清空）：视为过期 `true`——算不出输入哈希，
   *   就无法证明那份结果还对应当前模型。
   */
  readonly stale: boolean

  /**
   * **逐阶段**求解（ADR-0022 §三 / §五，T2）：线性施工阶段的增量重解。
   *
   * 与 {@link run} **并列**，且不改变 `run()` 的任何语义：
   *
   *  - `run()` 解的是完整模型（使用阶段、一次性加载）；
   *  - `runStaged()` 解派生出的**阶段子模型序列**（`DerivationResult.stages`），
   *    每阶段一次线性解，再在编排层把增量累加成阶段末的总量。
   *
   * ## 算法（为什么这样能保证"新构件出生无应力"）
   *
   * 第 k 阶段子模型包含**全部已激活单元**（刚度必须全量），其增量工况只施加
   * 本阶段的新增荷载（含本阶段新增构件的自重 `gravityElements`）。因此求解
   * `K(E_k)·v_k = ΔF_k` 得到的 `v_k` 就是**增量位移 `Δu_k`**：
   *
   *  - 对已建结点：`u_k = u_{k-1} + v_k`（安装前已有位移保留）；
   *  - 对新结点：`u_k = a_k + v_k`，其中 `a_k` 是上一阶段末构形经**刚体延伸**
   *    得到的安装位移（接点平动 + 接点转角 × 杆件偏移），所以新单元在安装时刻
   *    无应变——子模型从参考构形开始解，而 `a_k` 对它恰好是刚体运动；
   *  - 新单元端力 = `K_e·v_k`（`f_eq` 已由子模型自己扣掉），即 `Δf_{e,k}`；
   *    旧单元端力累加：`f_{e,k} = f_{e,k-1} + Δf_{e,k}`。
   *
   * 静定结构下最终结果必须与一次性完全一致（算例 A），超静定下必须**不同**
   * 且等于逐阶段增量解（算例 B）——这正是 ADR §八 的判据。
   *
   * ## 不支持的东西一律显式失败
   *
   *  - 非线性 / P-Δ / 弧长 / 模态 / 时程 / 反应谱 / 屈曲 + 阶段：派生期就拒绝
   *    （v1 只做线性阶段化，ADR-0022 §六）；`runStaged()` 不降级成线性静力；
   *  - 板/墙（壳）必须第 1 阶段激活、支座必须在第 1 阶段生效、不许拆除 / 体系转换 /
   *    龄期：全部由 T1 的校验与派生显式拒绝（文档层 error），本方法不另作判断；
   *  - 文档没有 `documentStages`：显式失败（"没有阶段的阶段化运行"没有语义）。
   *
   * 文档的**使用阶段工况与荷载组合不参与**阶段化运行（它们属于一次性 / 使用阶段
   * 分析）；阶段子模型本身也不含组合（ADR-0022 §五：阶段分属不同刚度状态，
   * 按系数加权没有物理意义）。要算使用阶段工况与组合请调用 {@link run}。
   *
   * ## 结果缓存：与一次性结果**分开**
   *
   * `inputHash` 是 `hashStagedAnalysis(stages)`；结果只写阶段槽
   * （{@link stagedResult}），不碰 {@link result}。两种运行模式互相不能顶替。
   *
   * `runChecks()` 对阶段结果一律 `skipped` + 原因（施工阶段内力不喂使用阶段验算，
   * ADR-0022 §五）：要验算请先 `run()` 做一次性分析。
   *
   * @throws 未打开文档、已有一次计算在跑、文档有 error、派生失败、IR 不自洽、
   *         没有施工阶段、阶段子模型不可解、或求解器返回缺字段。
   */
  runStaged?(options?: RunStagedOptions): Promise<StagedAnalysisRun>

  /**
   * 最近一次**成功的阶段化**结果；与当前文档的阶段哈希不一致时返回 `undefined`。
   *
   * 与 {@link result} 同一立场：不返回过期结果；`analysisBlocked()` 或文档没有
   * 施工阶段时返回 `undefined`（查询不抛异常）。
   */
  stagedResult?(): StagedAnalysisRun | undefined

  /**
   * 阶段化结果是否已过期（与 {@link AnalysisRun} 的 `stale` 同义，但用阶段哈希判定）。
   *
   * 从未做过阶段化运行 / 文档没有阶段 / `analysisBlocked()` 时为 `false`
   * （没有"旧阶段结果"这回事，`stagedResult()` 已返回 `undefined` 表达"没有"）。
   */
  readonly stagedStale?: boolean

  /**
   * 已登记的验算规格（按注册顺序，即计算书章节顺序）。
   *
   * 与 `stale` / `result()` 一样是**活表**：规范插件后装载、后登记，
   * 这里下次调用就能看见；注销后也会消失。返回的是注册表本身的引用（不复制），
   * 调用方只应读取。
   */
  checkSpecs(): readonly CheckSpec[]

  /**
   * 对**最近一次成功结果**跑验算，产出三态判据。
   *
   * 与 `run()` 的关系：验算是**判断**，不是求解（ADR-0018 §七）。
   * 本方法不派生、不求解、不发事件，只读当前文档与前一次结果。
   *
   * ## 没有结果时显式失败，而不是返回空数组
   *
   * - `analysisBlocked()` 为 `true`：先拒绝并列出打开时的全部 error——此时连
   *   可分析的模型都没有，"还没 run()"不是根本原因；
   * - 求解过但结果已过期（`result()` 为 `undefined`，即 inputHash 不再匹配）：
   *   拒绝，消息指明"请重新 run()"。
   *
   * 为什么不用旧结果凑合：判据是拿"某个模型"的位移/内力算出来的，
   * 模型变了之后用旧结果算出的"通过"会与用户眼前的模型对不上——这正是
   * ADR-0017 §一 禁止的"过期结果冒充有效"。也不返回空数组：空数组会被界面
   * 显示成"没有需要验算的内容"，而真相是"还没算"。
   *
   * ## 指标只给已登记的
   *
   * 交给 spec 的 `ctx.metric(id)` 只在本 profile 已登记该指标时才返回结果，
   * 否则返回空数组；**编排层不按 `requiresMetrics` 预先造 skipped**：
   * 缺指标如何表述（提示装哪个特化插件、还是模型里没有楼层）属于条文实现的措辞，
   * 核心替它短路会让 `skipReason` 失去可操作性。
   *
   * 返回的每条结果 `inputs` 里都会补上本次求解的 `inputHash`：
   * 判据与"哪一次求解"绑定，模型一变即失效（ADR-0018 §六）。
   *
   * @throws 未打开文档、无成功结果、结果过期、`checkIds` 里有未登记的 id，
   *         或某个 `CheckSpec` 违反契约（见 `runChecks` 的执行边界）。
   */
  runChecks(options?: RunChecksOptions): readonly CheckResult[]

  /**
   * 从材料库导入一个材料定义，返回文档内的**新实体 id**。
   *
   * 导入即快照（ADR-0019 §二）：v8 材料对象的 `kind / grade / elastic /
   * design / constitutive` 与 `origin` 完整写进 `StructMaterial`，文档里不存
   * "指向库条目"的引用；库之后升级/卸载都影响不到已经导入的这份数据
   * （缺库插件时项目照常打开、照常计算）。单位按 v8：`E` kPa、`density` kN/m³。
   *
   * ## 去重规则（ADR-0019 §三，本方法的实现口径）
   *
   * 文档里已有**物理量完全相同**（kind / grade / elastic / design /
   * constitutive）**且** `origin.libraryId` / `origin.entryId` 相同的材料 →
   * 直接复用它的 id，不产生重复条目、不改动已有定义（也不写文档，因此计算
   * 期间也可以安全调用）。
   *
   * 其余情况**一律新建一条，不覆盖、不合并**：
   *
   *  - 物理量相同但来源不同（另一个库/另一条条目）→ 新建；
   *  - 来源相同但物理量不同（用户手工改过这条材料）→ 新建。
   *    旧条目保留原样：静默覆盖用户手改的 `E` 比多一条重复更危险。
   *
   * 新建时若名字已被另一条定义占用，会加后缀（如 `C30（2）`），保证文档里
   * 不出现两条同名材料；正常导入的实体名仍与库 `entryId` 一致。
   *
   * 导入走 `StructModelStore.addMaterial`，因此**可撤销**，并会发
   * `struct/document-changed`（新定义尚未被构件引用，失效面通常为空）。
   *
   * @throws 未打开文档、正在计算、`libraryId` 未登记、该库不是材料库、
   *         `entryId` 不存在、或库条目本身不合法（缺字段/单位不是 v8/带 v6
   *         顶层强度字段）。
   */
  importMaterial(libraryId: string, entryId: string): string

  /**
   * 从截面库导入一个截面定义，返回文档内的**新实体 id**。
   *
   * 语义与 {@link importMaterial} 完全同构，但 v8 截面是 `parts[]`：
   *
   *  - 库条目的 part 用**材料名**引用材料（如 `Q355`），这里按文档里已有材料
   *    的 `name` 解析成 `materialId`；名字缺失 / 同名冲突 / `role` 与材料
   *    `kind` 不匹配都显式失败（不自动新建材料、不丢 part）；
   *  - `parts` / `composite` 完整复制（不与库共享对象），`origin` 写入库 id /
   *    版本 / 条目；
   *  - 去重：`kind / parts / composite` 完全相同 **且** `origin` 的
   *    `libraryId`/`entryId` 相同 → 复用 id；内容不同或来源不同 → **新建一条**，
   *    不覆盖不合并（名字冲突时加后缀）；
   *  - 走 `StructModelStore.addFrameSection`，可撤销。
   *
   * 库条目几何非法（壁厚交叠 / 缺尺寸）或使用 `polygon`（v8 不支持）时显式
   * 失败，而不是导入一个算不出来或形状被静默替换的截面。
   *
   * @throws 未打开文档、正在计算、`libraryId` 未登记、该库不是截面库、
   *         `entryId` 不存在、材料名缺失/冲突、或库条目本身不合法。
   */
  importSection(libraryId: string, entryId: string): string

  /**
   * 已登记的自动组合生成器（按注册顺序，即界面列出的顺序）。
   *
   * 与 `checkSpecs()` 一样是**活表**：规范插件后装载、后登记，这里下次调用
   * 就能看见；注销后也会消失。返回注册表内部的引用（不复制），调用方只应读取。
   */
  combinationGenerators(): readonly CombinationGeneratorSpec[]

  /**
   * 用指定生成器生成荷载组合并写入文档（**一次可撤销编辑**）。
   *
   * ## 原子性：要么整套，要么一条都没有
   *
   * 生成器返回的 `problems` 非空（例如"一条恒载样式都没有"）时**拒绝写入**并抛出，
   * 消息列出全部原因——不允许写进去半套组合让用户去判断"哪几条是刚才生成的"。
   * 生成器返回值本身不合契约（名字空、`kind` 未知、工况悬空、系数 `NaN`/`0`/重复）
   * 同样整体拒绝：那是插件实现的错误，宁可一条不写也不能污染文档。
   *
   * 通过校验的组合在**一次** `edit()` 里写入：命令栈只 +1，一次撤销全撤。
   *
   * ## 重名跳过，而不是覆盖
   *
   * 组合在结果里按**名字**索引，同名会互相覆盖却看不出来。所以：
   *
   *  - 与文档已有组合同名 → 跳过并记进 `skipped`（附已有组合 id）；
   *  - 同一批里两条同名 → 保留第一条，后续跳过并记进 `skipped`。
   *
   * 跳过的是"这一条"，不是整批：已经能确定答案的组合照常写入，
   * 少掉的那几条连同原因如实返回——这正是 `skipped` 与 `problems` 的分工。
   *
   * ## 生成器是纯函数
   *
   * 本方法把**当前文档**交给 `spec.generate(doc)`，不把 store、`ctx` 或注册表
   * 递给它；生成器也承诺不改文档。因此同一次生成在 CLI / 工具表 / 界面里
   * 结果一致，且可以脱离运行时单独测试。
   *
   * 写入走 `StructModelStore.addCombinations`（一次校验、一条命令、失败整体回滚），
   * 并与其他编辑一样：不自动重算，只发 `struct/document-changed`。
   *
   * @throws 未打开文档、正在计算、`generatorId` 未登记、`problems` 非空、
   *         或生成器返回值违反契约。`problems` 非空时文档**没有任何变化**。
   */
  generateCombinations(
    generatorId: string,
    options?: { readonly dryRun?: boolean },
  ): CombinationGenerationResult

  /**
   * 按**轴网 + 层高**生成规则框架（**一次可撤销编辑**）。
   *
   * 这是给多高层用户的主入口：90% 的模型是规则框架，"输入轴网与层高生成整个
   * 模型"比在 3D 里逐根点画快两个数量级。生成器只组合既有能力——构件、支座、
   * 荷载样式、材料/截面定义——不引入新的几何算法（见
   * `bio-struct-model` 的 `generate-frame.ts`）。
   *
   * ⚠️ 在接口上是**可选能力**（与容量提案同一理由）：真实装配根（
   * `StructAnalysisPlugin` / `StructWorkbench`）**总是**提供它；可选是为了让
   * 只实现"求解 / 验算 / 组合"服务面的测试替身与嵌入式装配不必为了用不到的
   * 能力跟着改。调用方应先判断 `generateFrame !== undefined`，缺失时显式报
   * "本次装配没有生成能力"，而不是把"没有方法"当成生成失败。
   *
   * ## 走 `edit()`，因此可撤销、失败不留半成品
   *
   * 整个生成（材料 / 截面 / 构件 / 支座 / 荷载样式）在**一个事务**里完成，
   * 命令栈只 +1：撤销一次回到生成前。任一步失败（输入非法、定义不存在、
   * 仓库守卫拒绝）都会回滚这次生成的所有写入，并抛出可操作错误
   * （例如"第 2 层高必须为正，当前 0（单位：米）"）。
   *
   * ## 生成后**不自动求解**
   *
   * 与既有"编辑不自动重算"的约定一致（ADR-0017 §一）：本方法只写文档并发
   * `struct/document-changed`，`result()` 不会凭空出现新结果。需要结果时
   * 显式 `run()`；在那之前 `stale` 会如实为 `true`。
   *
   * 批量写入时**不立即派生**：十万级模型一次派生要数秒，生成器只负责写文档，
   * 下一次 `derive()` / `run()` 会把依赖图与 IR 重建回来。这不影响
   * `check()`——它直接校验文档本身。
   *
   * ## 重复生成的语义
   *
   * 生成器**追加**而不是覆盖：同一轴网生成两次 = 构件叠加两份（id 不冲突）。
   * 首层柱脚上已有支座时跳过这些支座（同一物理结点不允许两个支座），
   * 并在返回的 `notes` 里说明跳过了几个。
   *
   * @returns 本次生成的统计（结点坐标数 / 构件 / 支座 / 板 / 层数）与
   *          说明性告警；`notes` 不阻断，但应当展示给用户。
   * @throws 未打开文档、正在计算、输入非法、自定义定义不存在，或写入时违反
   *         仓库守卫。失败时文档与撤销栈都没有变化。
   */
  generateFrame?(options: FrameGenerationOptions): FrameGenerationReport

  /**
   * 已登记的塑性铰容量提案提供者（**活表**，按登记顺序）。
   *
   * 每次现查注册表：规范插件可能在编排服务构造之后才装载。
   *
   * ⚠️ 本方法（以及下面两个容量提案方法）在接口上是**可选能力**：
   * 提供它的实现必须三个一起提供（工作台就是如此）。之所以可选，是因为
   * 早期只实现"求解 / 验算 / 组合"服务面的测试替身与嵌入式装配不必为了
   * 用不到的能力跟着改；工具层遇到缺失的方法会显式报"本次装配没有容量
   * 提案能力"，而不是静默返回空提案。
   */
  plasticHingeCapacityProviders?(): readonly PlasticHingeCapacityProvider[]

  /**
   * **只读**：用规范插件给出的提案回答"这些梁/柱的 `M_pl` 该填多少"。
   *
   * 不写文档、不占撤销步、不需要先求解。`problems` 非空表示文档数据让提案
   * 整体不可信（例如已有 `plasticHinge` 是 `NaN`），调用方不应据此回填。
   *
   * 没有装配任何提供者时**不抛错**：返回空提案 + `notes` 说明缺什么
   * （只读查询应能在缺插件的 profile 里给出可读事实）；工具层再把它呈现为
   * 可操作的错误。指定了未登记的 `providerId`、或登记多个却没指定，
   * 则显式失败并列出可用 id。
   */
  plasticHingeProposals?(options?: PlasticHingeProposalsOptions): PlasticHingeProposalResult

  /**
   * 用规范插件给出的提案回填 `DocumentMember.plasticHinge`（**一次可撤销编辑**）。
   *
   * 只写 `status` 为 `unset` / `differs` 的构件：`consistent` 跳过，避免产生
   * 一个"改了又没改"的撤销步。已有容量被覆盖时 `notes` 记录"旧值 → 新值"；
   * 保留原有的 `alpha`（回填的是容量，不是硬化比）。
   *
   * `problems` 非空时**一条都不写**并抛出（消息列出全部问题）：在坏数据上回填
   * 会把"文档里有一个非法容量"这件事掩盖掉。
   *
   * ⚠️ 临时入口：牌号目前只能由调用方显式给出（`options.gradeByMaterial`）。
   * 将来由"规范标注层"（`codeAssignments`）承载，届时该参数应改为从文档读取并废弃。
   * **禁止从 `material.name` 解析牌号**——改文案不应改变承载力。
   *
   * @throws 未打开文档、正在计算、没有装配提供者、`providerId` 未登记、
   *         或提案 `problems` 非空。失败时文档与撤销栈都没有变化。
   */
  fillPlasticHinges?(
    providerId?: string,
    options?: FillPlasticHingesOptions,
  ): FillPlasticHingesResult

  /**
   * 触发编辑的**唯一入口**：所有改动都从这里进 `StructModelStore` 的命令栈。
   *
   * - 改动自动可撤销（命令栈在 store 里）；
   * - 编辑后不自动重算，只发 `struct/document-changed`；
   * - **运行中拒绝编辑**：`正在计算（已 X ms），请等它结束`。
   *
   * ## 编辑后跑一次文档校验，但**不回滚**
   *
   * 命令栈只保证"引用不悬空"，不保证"物理量合法"或"拓扑仍自洽"：
   * `updateMember` 把构件端点挪到与另一端点重合，可能造出零长度构件（派生报
   * `member-degenerate`），也可能让一份物性字段越界（如 `material-E-invalid`）——
   * 而用户看到的顺序会是"编辑成功 → 计算失败 → 文档存不下来"，中间的因果完全隐形。
   *
   * 所以编辑生效后立刻校验一次，把 `issues`（error + warning）随
   * `struct/document-changed` 发出去（见 {@link StructDocumentChangedPayload.issues}）。
   *
   * **不因 error 回滚**：回滚会让"编辑"变得不可预测（用户改了一半才发现整步被吞掉），
   * 也会把命令栈与文档状态割裂。文档已经变了就如实告知，撤销仍是一条命令的事。
   *
   * ## 编辑不会解除 `editable` 打开时的分析禁令
   *
   * `analysisBlocked()` 只在 `open()` 时判定一次。即使这一步编辑把 error 全部修好，
   * 它**仍然为 `true`**，`run()` / `runChecks()` 也仍然拒绝——要恢复分析必须重新
   * `open(document, { mode: 'editable' })`。原因见 `open`：两个"能不能分析"的
   * 判定口径迟早会分叉（例如特化插件在打开之后才装载）。
   */
  edit(mutate: (store: StructModelStore) => void): void

  /**
   * 在**一次通知批次**中执行多次编辑：批次内部的 `edit()` 只写文档、不等价于
   * 逐次界面刷新；最外层结束时统一校验，并**只发一个** `struct/document-changed`。
   *
   * 面向“一个用户动作 = 多次底层写入”的批量脚本（如 AI 的
   * `python.run_batch_ops`）。它**不改变撤销语义**：一步撤销仍由调用方
   * （`DocumentSession.runBatchTransaction`）负责；本方法只负责校验与事件合并。
   *
   * 如果批次最终只有荷载 / 工况 / 组合变化，事件会带 `geometryChanged: false`，
   * 宿主据此跳过 `/api/state` 的全量几何重拉；其它变化保守地不发该字段。
   * 只实现单条 `edit()` 的测试替身可以不提供本方法，调用方会退回原路径。
   */
  runEditBatch?<T>(fn: () => T | Promise<T>): Promise<T>

  /**
   * 荷载 / 样式 / 工况 / 组合 / 施工阶段请求端点适配器（ADR-0071 M2）：
   * 让服务端与工具层经 `ctx.structAnalysis` 即可调用，无需顶部静态 import 本包。
   */
  readonly loadsApi?: StructLoadsRequestApi
}

export interface StructLoadsRequestApi {
  loadsSnapshot(): unknown
  loadsRequest(payload: unknown): { readonly ok: boolean; readonly error?: unknown }
  patternRequest(payload: unknown): { readonly ok: boolean; readonly error?: unknown }
  caseRequest(payload: unknown): { readonly ok: boolean; readonly error?: unknown }
  combinationRequest(payload: unknown): { readonly ok: boolean; readonly error?: unknown }
  stageRequest(payload: unknown): { readonly ok: boolean; readonly error?: unknown }
  stageLockedError(): unknown
  /** SAP U2F 面导荷转换（ADR-0098）：默认 dryRun 只读预演，dryRun=false 走一次可撤销事务写入。 */
  u2fConvertRequest(payload: unknown): {
    readonly ok: boolean
    readonly status: number
    readonly body: Record<string, unknown>
  }
}

/** `struct/document-changed` 的载荷。 */
export interface StructDocumentChangedPayload {
  /**
   * 失效结点，命名直接来自 `StructModelStore` 的依赖图：
   * `member:12` / `element:3` / `result`。
   *
   * 不自造命名是刻意的：这些名字同时被撤销、增量重算与界面定位使用，
   * 两套命名一旦漂移，"界面标红的那根梁"和"实际重算的那根梁"就会不是同一根。
   *
   * 集合是**自上次成功求解（或打开文档）以来累积**的失效面，
   * 一次编辑的事件可能包含之前几次编辑的影响——它们都还没被重算消除。
   */
  readonly invalidated: readonly string[]
  /**
   * 这次编辑（或打开）**之后**的文档问题，error 与 warning 都在里面；
   * 空数组表示文档仍自洽。
   *
   * 它与 `invalidated` 回答两个不同的问题：`invalidated` 是"哪些结果过期了"，
   * 这里是"文档本身有没有被改坏"。没有 `issues`，用户只能等到下一次
   * `run()` 失败（或文档存不下来）才知道刚才那步编辑制造了什么，
   * 因果链在界面上完全断掉。
   *
   * `edit()` 的语义**不因这里的 error 而改变**：编辑已经生效，本字段只是告知。
   * 编辑器不替用户回滚——回滚会让"编辑"变得不可预测，撤销才是可预期的动作。
   *
   * 注意它与下面的 `analysisBlocked` 不是同一时刻的口径：本字段用当前 profile 的
   * 特化注册表现算（展示用），`analysisBlocked` 是打开时刻的分析禁令快照（决策用）。
   * 不能用"本字段有没有 error"推断能不能分析。
   */
  readonly issues: readonly DocumentIssue[]
  /**
   * 这条事件之后，当前文档是否**只能编辑、不能分析**。
   *
   * 打开事件里它是 `open(document, { mode })` 的判定结果；编辑事件里它是
   * **打开时判定值原样带出**——即使这次编辑已经把 error 修好，它也仍为 `true`。
   *
   * 这是给消费方的决策字段：`true` 时应当禁用"求解 / 验算"入口，并提示
   * "修好后重新打开文档才会恢复分析"。不要自己数 `issues` 里的 error 来推断：
   * 展示口径（最近一次校验时的特化注册表）与打开时刻的快照可能因后装/卸载特化而不同。
   */
  readonly analysisBlocked: boolean
  /**
   * 这次事件是否**确定没有改变 3D 几何输入**。
   *
   * 只在服务端能确定“仅荷载 / 工况 / 组合等非几何字段变了”时发 `false`；
   * 几何可能有变化、换文档、或旧宿主不认识该字段时**省略**（不是 `true`）。
   * 消费方必须保守处理：`false` 才跳过 `/api/state` 重拉；缺省 / 其它值按
   * “需要刷新几何”执行。这样旧服务端不会让新前端漏画构件。
   */
  readonly geometryChanged?: boolean
}

/** `struct/result-changed` 的载荷。 */
export interface StructResultChangedPayload {
  readonly run: AnalysisRun
}

/**
 * 结构编排事件表。
 *
 * 纯类型契约；由 `bio-plugin-struct-workbench` 的 `index.ts` 合并进 cordis 的
 * `Events`（与 `bio-host/src/events.ts` 合并 `PlatformEvents` 是同一个做法）。
 */
export interface StructEvents {
  'struct/document-changed': (payload: StructDocumentChangedPayload) => void
  'struct/result-changed': (payload: StructResultChangedPayload) => void
}

/** 事件名常量，避免散落的字面量拼写错误。 */
export const STRUCT_EVENTS = {
  documentChanged: 'struct/document-changed',
  resultChanged: 'struct/result-changed',
} as const satisfies Record<string, keyof StructEvents>
