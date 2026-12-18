import { gzipSync } from 'node:zlib'

import { firstOutcomeOfKind, staticResultOf } from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  CaseResult,
  ElementCatenaryForce,
  ElementCatenaryShape,
  ElementTensionMembraneForce,
  ProjectDocumentV8,
  Provenance,
  SolveResult,
} from '@building-in-one/bio-struct-analysis'
// 编排服务面的类型住在 workbench（`ctx.structAnalysis` 就是它）；`import type` 运行时被擦除，
// 所以这里只表达"我要的是编排服务"，不引入对工作台实现的运行时依赖。
import type {
  AnalysisRun,
  SolveLogEntry,
  SolveLogSink,
  StructAnalysisService,
} from '@building-in-one/bio-plugin-struct-workbench'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import type { DocumentOrigin, DocumentSession } from './current-document.ts'
import { resolveCurrentDocument } from './current-document.ts'
import { normalizeOpenDocument } from './document.ts'
import type { WorkspaceProjectResolver } from './workspace-roots.ts'
import { endDisplacementsOf } from './end-displacements.ts'
import type { SolvedElementEndDisplacements } from './end-displacements.ts'
import { endForcesOf } from './end-forces.ts'
import type { SolvedLocalEndForces } from './end-forces.ts'
import { solidStressSkipsOf, solidStressesOf } from './solid-stress.ts'
import type { SolvedSolidStress } from './solid-stress.ts'
import { bucklingResultOf, modalResultOf } from './modal-results.ts'
import type { SerializedBuckling, SerializedModal } from './modal-results.ts'
import { serializeTimeHistories } from './time-history.ts'
import type { SerializedTimeHistories } from './time-history.ts'

/**
 * 演示的求解请求/响应：**服务端逻辑**，与 HTTP 分开，便于直接测试。
 *
 * 求解入口是工作台（`ctx.structAnalysis`），不是某个插件的方法：
 *
 * ```
 * open(document)         ← 文档（不是 IR）
 * run()                  ← 检查 → 派生 → 选求解器 → 求解 → 缓存
 * run.result             ← SolveResult
 * ```
 *
 * 这里**不缓存任何结果**：过期判定归工作台（按 `inputHash` 重新派生比对）。
 * 服务端每次请求都重新 `open`，所以"这份结果对应哪份输入"永远由工作台回答，
 * 而不是由本文件记一个"上次算过"的布尔值（ADR-0017 §一）。
 */

/**
 * 文档声明的屈曲参考工况（v4：`buckling` 工况的 `spec.referenceCase`）。
 *
 * 只接受非空字符串；坏文档按"没有声明"处理（参考工况只是结果面板的一行说明，
 * 缺了它会显示"未登记"，比丢掉整份结果好）。
 */
function bucklingReferenceCaseOf(document: ProjectDocumentV8): string | undefined {
  const loadCase = document.loadCases.find((candidate) => candidate.type === 'buckling')
  return loadCase !== undefined && loadCase.type === 'buckling'
    ? loadCase.spec.referenceCase
    : undefined
}

/** 一次求解请求。 */
export interface SolveRequest {
  /** 工作区 id；省略时用演示默认（`portal-frame`）。 */
  readonly workspace?: string
  /** 截面覆写：构件 id → 毫米记号（界面习惯，装配时换算）。 */
  readonly sections?: Readonly<Record<string, string>>
  /**
   * 直接提交的原始文档（JSON 值），用于打开**外部/旧版**文档。
   *
   * 给了它就忽略 `workspace`/`sections`：文档自己描述几何与荷载，
   * 再叠工作区的截面覆写只会产生一份"谁也没配置过"的混合输入。
   *
   * 版本归一在 {@link normalizeOpenDocument} 里（只接受 v8；v4 / v5 / v6 文件
   * 显式拒绝），不在 HTTP 层重复实现。
   */
  readonly document?: unknown
  /**
   * 打开模式。**求解入口只按 `strict` 打开**，无论这里写什么。
   *
   * 这个字段存在只是为了接住调用方显式传来的 `'editable'`：求解是"这份文档
   * 能不能算"的最终判定，宽松打开坏文档再求解只会把错误推迟成一次更难解释的
   * 求解失败。传 `'editable'` 会被忽略，并在响应的 {@link SolveResponse.notes}
   * 里记一条说明，避免调用方以为"求解会宽容"。
   */
  readonly mode?: 'strict' | 'editable'
  /**
   * 只解这一条工况（SAP 的 "Run This Case"）；省略 = 跑全部工况。
   *
   * 编排层会把它选择的前置工况一起纳入（ADR-0024 §2 执行规则 2），所以这里
   * **不要**在客户端/端点里自己收集前置——依赖图只有服务端有。
   */
  readonly caseName?: string
}

/**
 * 一个工况/组合的结果，已转成 JSON 友好的普通数组（`Float64Array` 不能直接序列化）。
 *
 * `localEndForces` **只在求解器给出端力时出现**：缺省 = "没算"，不是"内力为零"。
 * 补一张空表会把"没算"伪装成"内力为零"，下游内力图/应力云图就会画出一片零，
 * 这正是本项目一路坚持的"缺字段 ≠ 零"。
 *
 * `springForces` 同理**只在求解器给出弹簧反力时出现**：缺省 = "求解器没导出 /
 * 模型里没有弹簧反力这项"，不是"弹簧反力为零"。它与 `/api/struct/state` 的快照
 * 用同一口径（`struct-snapshot.ts` 的 `SerializedCaseResult.springForces`），
 * 客户端两处都按"键不存在 = 没有这项数据"处理。
 *
 * `elementEndDisplacements` 是**按需下发**的第三类可选表：适配层只在模型确实有
 * 端部释放、且走线性静力路径时填充它（无释放时节点位移就是端位移，不必多传
 * 12×单元数的数据）。它和端力表同构（`values/offsets/elementIds/bases/types`），
 * 但 `frame3d` 段是被释放分量回代后的**真实端位移**，画变形图必须用它。
 */
export interface SolvedCase {
  readonly name: string
  readonly displacements: readonly number[]
  readonly reactions: readonly number[]
  /** 弹簧支座反力（`k·u`，结构→地面，与固定支座 `reactions` 反号）；缺省 = 没导出。 */
  readonly springForces?: readonly number[]
  readonly localEndForces?: SolvedLocalEndForces
  /** 非线性参考工况的逐单元端力（与 `localEndForces` 同形，但口径见 `bases/types`）。 */
  readonly globalEndForces?: SolvedLocalEndForces
  /** 张拉膜结果（只有非线性静力的张拉膜会输出）；缺省 = 没有，不是零。 */
  readonly tensionMembraneForces?: readonly ElementTensionMembraneForce[]
  /** 悬链线索结果（只有非线性静力的 cable 会输出）；缺省 = 模型没有索 / 后处理未给。 */
  readonly catenaryForces?: readonly ElementCatenaryForce[]
  /** 悬链线索真实索形采样点（全局、未放大）；缺省 = 后端没提供，不能当作直线。 */
  readonly catenaryShapes?: readonly ElementCatenaryShape[]
  /** 端部位移（只有有释放的线性静力模型才有）；缺省 = 没有，不是零。 */
  readonly elementEndDisplacements?: SolvedElementEndDisplacements
  /**
   * **实体单元应力**（P5.1：只在单工况线性静力结果里出现）。
   *
   * 缺省 = 求解器没有导出该字段（组合结果不叠加应力 / 非静力路径 / 模型无实体），
   * 不是"应力为零"。界面据此决定是否显示「实体应力」结果视图。
   */
  readonly solidStresses?: readonly SolvedSolidStress[]
  /**
   * **零刚度自动约束的全局自由度编号**（P4.1 纯板 / 纯膜）。
   *
   * 缺省 = 没有自动约束（或求解器没有导出），不是"数组为空"。界面据此提示
   * "自动约束 N 个自由度"，不能静默——用户必须知道某片纯板的面内 / 横向
   * 自由度被隐式固定了。编号 `d = nodeIndex * dofs + comp`（`nodeIndex` 从 0 起）。
   */
  readonly autoConstrained?: readonly number[]
  /**
   * **倾斜纯板 / 纯膜的自动节点局部基**（P4.2；与 `autoConstrained` 同一位置/语义）。
   *
   * 每个节点 `{ node, axes }`，`axes` 是行主序 9 个数（`u/v/w` 在全局中的方向）。
   * 只有倾斜纯板 / 纯膜会生成；轴对齐模型**缺省**（不出现该键，旧结果逐位不变）。
   * 与 `autoConstrained` 配套：倾斜节点的约束分量要按这里的局部基解释。
   */
  readonly autoLocalAxes?: readonly SolvedAutoLocalAxis[]
}

/** 一个节点的自动局部基（P4.2；`axes` 行主序 9 个数）。 */
export interface SolvedAutoLocalAxis {
  readonly node: number
  readonly axes: readonly number[]
}

/** 响应里关于"算的是哪份文档"的信息。 */
export interface SolvedDocument {
  readonly formatVersion: number
  readonly guid: string
  readonly name: string
}

/** 一次求解的完整响应。 */
export interface SolveResponse {
  readonly workspaceId: string
  /**
   * 这次求解用的文档**从哪来**：
   *  - `'workbench'`：结构工作台当前文档（生成/编辑后的模型）或请求显式提交的文档；
   *  - `'fixture'`：演示夹具（工作台没有打开当前工作区的文档）。
   *
   * 与 `/api/state` 同名字段同口径：两边不一致就意味着"画布与结果不是同一份模型"。
   */
  readonly origin: DocumentOrigin
  /** 实际打开的文档描述；界面据此显示文档名与版本。 */
  readonly document: SolvedDocument
  readonly dofs: number
  readonly nodes: AnalysisModel['nodes']
  /** 派生规则指纹（规则变了但 IR 未变时，仍能看出结果来自哪套规则）。 */
  readonly derivationFingerprint: string
  /** 编排层的耗时（检查/派生/校验/求解，毫秒）。 */
  readonly elapsedMs: number
  readonly solverId: string
  /** 与 `provenance.inputHash` 同源，但这里是**完整**派生 IR 的哈希。 */
  readonly inputHash: string
  readonly cases: readonly SolvedCase[]
  /**
   * 工况状态表（ADR-0024 §2）；键是工况名。
   *
   * `/api/struct/state` 的快照里有同一个字段：两条通道读同一份 `SolveResult`，
   * 字段名与含义必须一致，否则"求解后树变了、刷新后又变回来"。
   */
  readonly statuses: Readonly<Record<string, string>>
  /** 未完成 / 未启动的工况原因；界面显示成状态徽标的 tooltip。 */
  readonly problems: Readonly<Record<string, { readonly status: string; readonly code: string; readonly message: string }>>
  /**
   * 模态结果；缺省 = 这次不是模态分析（或求解器没有给出）。
   *
   * 模态是**整体特征值分析**，不按工况叠加：此时 `cases` 是空数组是正常状态，
   * 视口与结果面板按本字段切换分支。振型向量可能有几十万个数，超过序列化上限时
   * 整个 `modes` 不传、改给 `modesOmitted: true` + 原因（见 `modal-results.ts`）。
   */
  readonly modal?: SerializedModal
  /** 屈曲结果；缺省 = 这次不是屈曲分析。`cases` 同样为空数组。 */
  readonly buckling?: SerializedBuckling
  /**
   * 时程结果，**按工况名索引**；缺省 = 这次求解没有时程结果（不是"时程位移全为零"）。
   *
   * 形状见 `time-history.ts`：键 = 工况名，`peak` 是界面唯一依赖的摘要，整条
   * 位移历史在 `(steps+1) × 总自由度` 超过 2e6 时不下发（`truncated: true` + 原因）。
   * 与 `/api/struct/state` 快照里的同名字段共用同一份序列化器。
   *
   * 旧客户端只认单条 `timeHistory`：兼容读取在客户端（`results.js`）做，
   * 本响应**不再写** `timeHistory`——两份数据一旦同时存在就会漂移。
   */
  readonly timeHistories?: SerializedTimeHistories
  readonly provenance: Provenance
  /**
   * 本次结果默认展示的工况名。
   *
   * 施工阶段结果的展示投影用最后一个阶段名作为默认；一次性求解缺省（由界面按
   * 文档工况顺序挑默认）。这里只影响展示选择，不改变结果数组的口径。
   */
  readonly caseName?: string
  /**
   * 施工阶段结果投影的阶段名（按施工顺序）；缺省 = 本次是一次性求解。
   *
   * 结果 `cases` 里每个阶段各有一条**阶段末累计**结果。该字段仅用于区域识别/
   * 阶段选择，不让阶段结果冒充一次性荷载工况。
   */
  readonly stages?: readonly string[]
  /**
   * 这次请求里被忽略/需要注意的事项。没有时是空数组，界面不必判 undefined。
   *
   * 目前只有一种：调用方显式传了 `mode: 'editable'`——求解永远严格打开。
   * 放进响应而不是 console，是因为"被忽略"必须让调用方看得见，否则一次
   * 静默降级正好会被误读成"宽容打开生效了"。
   */
  readonly notes: readonly string[]
}

/** 求解端点的会话上下文（服务端注入；测试可省略）。 */
export interface SolveContext {
  /**
   * 文档归属登记：让 `/api/solve` 与 `/api/state` 对"当前文档属于哪个工作区"
   * 达成一致。省略时按"工作台有文档就用它"的简单规则（测试/单进程调用）。
   */
  readonly session?: DocumentSession
  /**
   * 磁盘项目访问面：旧调用可以是 default 根路径（只认 `fs:`），服务端传的是
   * 认识全部根的解析器。夹具/显式文档不需要。
   */
  readonly workspaceRoot?: string | WorkspaceProjectResolver
  /**
   * 可选求解日志出口（P93：`POST /api/solve/stream` 用它边算边写 NDJSON）。
   *
   * 旧端点不传：行为与响应完全不变。回调由 `service.run()` 在求解过程中调用；
   * 本函数只额外写一条**请求级**条目（工作区 / 文档 / 工况范围），其余条目
   * 由编排层给出（开始 / 派生 / 每工况 / 组合 / 结束）。
   */
  readonly onLog?: SolveLogSink
}

/** 安全写一条日志：观测失败（客户端断开）不影响求解。 */
function logSafely(sink: SolveLogSink | undefined, entry: SolveLogEntry): void {
  if (sink === undefined) return
  try {
    sink(entry)
  } catch {
    // 见 `RunOptions.onLog` 的契约：观测层抛错不改变求解。
  }
}


/**
 * 求解前的输入：文档 + 供界面显示的 IR + 本次请求的说明。
 *
 * P9 起"解析输入"与"执行求解"分开：服务端在主线程解析（文档 + IR 是界面要的
 * 小数据），把文档交给 worker 去 `open()`+`run()`；worker 回传 `AnalysisRun`
 * 后，主线程用 {@link solveResponseOf} 拼响应。两边**共用**本类型与同一个
 * 响应构造器，所以 worker 与主线程不会各自拼一份形状不同的响应。
 */
export interface PreparedSolveRequest {
  readonly workspaceId: string
  /**
   * 归一后的 **v8 文档**（joints 一等实体）。
   *
   * 显式提交的文档在 {@link normalizeOpenDocument} 里归一（只接受 v8；旧格式
   * 显式拒绝）。工作台 / worker 只认 v7，求解链路因此不再需要调用方先
   * `toV6View` 投影。
   */
  readonly document: ProjectDocumentV8
  readonly analysis: AnalysisModel
  /** 这份输入是怎么来的（决定响应里的 `origin`）。 */
  readonly origin: DocumentOrigin
  /**
   * 是否从工作区解析而来（决定要不要回写会话归属）。
   *
   * 显式提交 `document` 的请求不改会话：那份文档可能与任何工作区都无关，
   * 把它记成"当前工作区文档"会让 `/api/state` 认错归属。
   */
  readonly fromWorkspace: boolean
  /** 本次只解这一条工况；缺省 = 全部（worker 启动时需要它）。 */
  readonly caseName?: string
  /**
   * 响应里的 `notes`（目前只有"忽略 mode=editable"一条）。
   *
   * 在解析阶段定下来：worker 与主线程两条路径不再各判一次请求字段，
   * 否则同一个请求在两条路径上可能给出不同的说明。
   */
  readonly notes: readonly string[]
}

/**
 * 把 `SolveResult.cases` 的索引结构转成有序数组。
 *
 * 位移/反力缺省时给空数组（历史行为，界面按"空数组 = 没有这个量"处理）；
 * 弹簧反力与端力表**不同**：缺省时整个键都不出现。原因见
 * {@link SolvedCase.springForces} / {@link SolvedCase.localEndForces}——
 * "没算"与"结果为零"必须可区分。端力的序列化规则在 `end-forces.ts` 里只写一份，
 * 与 `/api/struct/state` 的快照共用；弹簧反力同样逐项 `Array.from`，两条通道
 * 字段对称（快照有、`/api/solve` 也有），客户端两处读同一形状。
 */
function casesOf(result: SolveResult): readonly SolvedCase[] {
  // v4：逐工况结果是按 kind 判别的 CaseOutcome，组合在 `combinations`。
  // HTTP 契约仍是"按名字索引的静力结果"（旧行为），这里合并成同一张表。
  const staticCases: Record<string, CaseResult> = {}
  for (const [name, outcome] of Object.entries(result.cases)) {
    const staticResult = staticResultOf(outcome)
    if (staticResult !== undefined) staticCases[name] = staticResult
  }
  for (const [name, combination] of Object.entries(result.combinations)) {
    staticCases[name] = combination
  }
  return Object.entries(staticCases).map(([name, value]) => {
    const localEndForces = endForcesOf(value.localEndForces)
    const globalEndForces = endForcesOf(value.globalEndForces)
    const tensionMembraneForces = value.tensionMembraneForces
    const catenaryForces = value.catenaryForces
    const catenaryShapes = value.catenaryShapes
    // 端位移表由适配层按"模型有释放"决定是否填充（无释放时字段根本不出现），
    // 这里只负责序列化；缺省 → 键不出现，不补空表。
    const elementEndDisplacements = endDisplacementsOf(value.elementEndDisplacements)
    const solidStresses = solidStressesOf(value.solidStresses)
    const solidStressesSkipped = solidStressSkipsOf(value.solidStressesSkipped)
    const springForces = value.springForces
    const autoConstrained = value.autoConstrained
    const autoLocalAxes = value.autoLocalAxes
    return {
      name,
      displacements: value.displacements ? Array.from(value.displacements) : [],
      reactions: value.reactions ? Array.from(value.reactions) : [],
      // 缺省 → 键不出现；`Array.from` 把 `Float64Array` 收在传输边界上。
      ...(springForces === undefined ? {} : { springForces: Array.from(springForces) }),
      ...(localEndForces === undefined ? {} : { localEndForces }),
      ...(globalEndForces === undefined ? {} : { globalEndForces }),
      ...(tensionMembraneForces === undefined ? {} : { tensionMembraneForces }),
      ...(catenaryForces === undefined ? {} : { catenaryForces }),
      ...(catenaryShapes === undefined ? {} : { catenaryShapes }),
      ...(elementEndDisplacements === undefined ? {} : { elementEndDisplacements }),
      // 实体应力：缺省 → 键不出现（组合结果没有该字段，不是"应力为零"）。
      ...(solidStresses === undefined ? {} : { solidStresses }),
      // P5.2：hex8-tl 没有应力恢复 → 显式 skipped（含原因），不是应力 0。
      ...(solidStressesSkipped === undefined ? {} : { solidStressesSkipped }),
      // 自动约束：非空 → 普通数组；缺省 = 没有，不补空数组（见 SolvedCase）。
      ...(autoConstrained === undefined || autoConstrained.length === 0
        ? {}
        : { autoConstrained: Array.from(autoConstrained) }),
      // 倾斜面自动局部基：缺省 → 键不出现（轴对齐模型 / 旧求解器），
      // 不补空数组（那会让旧结果序列化改变）。
      ...(autoLocalAxes === undefined || autoLocalAxes.length === 0
        ? {}
        : {
            autoLocalAxes: autoLocalAxes.map((entry) => ({
              node: entry.node,
              axes: Array.from(entry.axes),
            })),
          }),
    }
  })
}

/**
 * 把请求解析成一份可打开的 **v7** 文档。
 *
 * 两条入口共用同一道归一：工作区解析（`resolveCurrentDocument`）直接给 v7；
 * 显式提交的原始文档走 {@link normalizeOpenDocument}（只接受 v8；旧格式显式拒绝）。
 * 求解链路只消费 v7，调用方不必再 `toV6View` 投影。
 *
 * **工作区入口不再直接读夹具**：它走 `/api/state` 同一条解析（工作台文档优先），
 * 所以"生成之后求解还是旧模型"不会再发生。
 */
function resolveInput(
  service: StructAnalysisService,
  request: SolveRequest,
  session: DocumentSession | undefined,
  workspaceRoot: string | WorkspaceProjectResolver | undefined,
): Omit<PreparedSolveRequest, 'notes'> {
  if (request.document !== undefined) {
    // 版本门只接受 v8；v4 / v5 / v6 文件显式拒绝（`format-version-unsupported`）。
    const document = normalizeOpenDocument(request.document)
    // 严格打开 + 派生一次：这份 IR 只用于响应里的节点表与自由度，
    // 真正的求解输入由工作台自己从同一份文档派生。
    const derived = StructModelStore.from(document).derive()
    return {
      workspaceId: request.workspace ?? document.name,
      document,
      analysis: derived.model,
      // 调用方显式提交的文档就是"工作台要用的那份文档"：来源按工作台记。
      origin: 'workbench',
      fromWorkspace: false,
    }
  }

  const workspace = request.workspace ?? 'portal-frame'
  const resolved = resolveCurrentDocument(
    { structAnalysis: service },
    workspace,
    request.sections ?? {},
    session,
    workspaceRoot,
  )
  if (resolved.derived === undefined) {
    // 求解路径不允许降级：读路径（`/api/state`）可以返回"文档 + 派生错误"让
    // 用户去修，但求解必须显式失败，不能拿空 IR 去算。
    throw new Error(
      resolved.derivationError ?? '文档无法派生，无法求解：请先修正文档问题。',
    )
  }
  return {
    workspaceId: resolved.info.id,
    document: resolved.document,
    // 派生已经由解析器做了（夹具路径复用 `buildWorkspace` 那一份），
    // 这里只取 IR 用于响应的节点表与自由度。
    analysis: resolved.derived.model,
    origin: resolved.origin,
    fromWorkspace: true,
  }
}

/**
 * 解析一次求解请求：文档、显示用 IR、响应说明与**请求级日志**。
 *
 * 只读工作台，不打开文档、不求解——所以可以放心在主线程先跑一次，再把
 * {@link PreparedSolveRequest.document} 交给 worker。
 *
 * 不吞任何失败：未知工作区、文档不自洽、版本不受支持都会抛出可操作错误，
 * 由 HTTP 层转成响应里的 `error`。
 */
export function prepareSolveRequest(
  service: StructAnalysisService,
  request: SolveRequest = {},
  context: SolveContext = {},
): PreparedSolveRequest {
  const resolved = resolveInput(service, request, context.session, context.workspaceRoot)

  logSafely(context.onLog, {
    at: new Date().toISOString(),
    level: 'info',
    scope: 'request',
    message:
      `收到求解请求：工作区「${resolved.workspaceId}」、文档「${resolved.document.name}」、` +
      (request.caseName === undefined
        ? `全部 ${resolved.document.loadCases.length} 个工况。`
        : `仅工况「${request.caseName}」。`),
  })

  // 求解入口**不**支持宽松打开：坏文档在这里就该被拒绝，不能"先打开再算"。
  // 但调用方可能显式传了 `mode: 'editable'`（例如复用了编辑端的请求体）；
  // 静默忽略会让它以为求解也宽容，所以记一条 note 随响应返回。
  const notes: string[] = []
  if (request.mode === 'editable') {
    notes.push(
      '求解入口始终严格打开文档：已忽略请求里的 mode="editable"。' +
        '宽松打开只用于编辑修复坏文档，且此时工作台禁止分析（analysisBlocked=true）。',
    )
  }

  return {
    ...resolved,
    notes,
    ...(request.caseName === undefined ? {} : { caseName: request.caseName }),
  }
}

/**
 * 在主线程的工作台上**登记**这次请求要算的文档。
 *
 * 为什么 worker 求解时主线程仍要 `open()`：
 *
 *  - `/api/state`、结果面板、导出都读工作台的当前文档与结果缓存，它们必须与
 *    "刚才算的那份文档"一致（尤其是 `POST /api/solve {document}` 这种显式提交）；
 *  - 工作区入口要回写会话归属，下一次 `/api/state` 才会认这份文档是当前工作区的。
 *
 * 这一步不求解，只做严格打开与检查，耗时可忽略。
 */
export function openSolveDocument(
  service: StructAnalysisService,
  input: PreparedSolveRequest,
  session: DocumentSession | undefined,
): void {
  // 打开的是**文档**：工作台自己派生 IR、算 inputHash、选求解器。
  // 调用方手里的 `input.analysis` 只用于界面显示（节点表 / 自由度），不参与求解。
  service.open(input.document)
  // 工作区入口打开的文档要回写会话归属：下一次 `/api/state` 才能把工作台里
  // 这份文档认成"当前工作区的那一份"（否则会退回夹具，画布与结果又分叉）。
  if (input.fromWorkspace) session?.noteOpened(input.document, input.workspaceId)
}

/**
 * 一次成功的 `AnalysisRun` → HTTP 响应体。
 *
 * 与求解在哪个线程里跑无关：主线程直接 `run()` 与 worker 回传的 run 走**同一个**
 * 构造器，字段形状、可选键的取舍、模态/屈曲/时程的序列化只有一份实现。
 */
export function solveResponseOf(
  input: PreparedSolveRequest,
  run: AnalysisRun,
): SolveResponse {
  // 模态 / 屈曲是整体特征值分析，`cases` 为空是正常状态；结果放在这两个键里。
  // 缺省时条件展开让键整个消失（旧产物兼容），绝不补空对象。
  // 屈曲的参考工况：本次求解登记的 `caseName` 优先；否则取文档里
  // `buckling` 工况的 `spec.referenceCase`（派生层就是按它过滤 IR 的）。
  // 内核结果本身不携带工况名，不能凭"模型里只有一个工况"去猜。
  const declaredReferenceCase = bucklingReferenceCaseOf(input.document)
  const modal = modalResultOf(firstOutcomeOfKind(run.result, 'modal')?.modal)
  const buckling = bucklingResultOf(
    firstOutcomeOfKind(run.result, 'buckling')?.buckling,
    run.caseName ?? declaredReferenceCase,
  )
  // 时程结果：由求解器结果里**全部** `kind === 'time-history'` 的工况取出，
  // 按工况名索引（多条时程工况时不能只发第一条）。
  // 序列化可能因结果形状坏掉而抛错——那正是"拒绝给界面一份错位的历史"，
  // 由本函数的调用方（HTTP 层）转成 422，错误原文可操作。
  const timeHistories = serializeTimeHistories(run.result)

  return {
    workspaceId: input.workspaceId,
    origin: input.origin,
    document: {
      formatVersion: input.document.formatVersion,
      guid: input.document.guid,
      name: input.document.name,
    },
    dofs: input.analysis.dofs,
    nodes: input.analysis.nodes,
    derivationFingerprint: run.derivedFingerprint,
    elapsedMs: run.elapsedMs,
    solverId: run.solverId,
    inputHash: run.inputHash,
    cases: casesOf(run.result),
    statuses: Object.fromEntries(
      Object.entries(run.result.statuses ?? {}).map(([name, status]) => [name, String(status)]),
    ),
    problems: Object.fromEntries(
      Object.entries(run.result.problems ?? {}).map(([name, problem]) => [
        name,
        {
          status: String(problem.status),
          code: String(problem.code),
          message: String(problem.message),
        },
      ]),
    ),
    ...(modal === undefined ? {} : { modal }),
    ...(buckling === undefined ? {} : { buckling }),
    ...(timeHistories === undefined ? {} : { timeHistories }),
    provenance: run.result.provenance,
    notes: input.notes,
  }
}

/**
 * 装配/加载文档 → 打开 → 求解（**主线程路径**）。
 *
 * P9 之后 `/api/solve` 走 worker（`solve-worker-runner.ts`）；本函数仍是主线程
 * 求解的唯一实现，服务于基准端点与"不启线程也能测编排"的用例。两条路径共用
 * {@link prepareSolveRequest} / {@link openSolveDocument} / {@link solveResponseOf}。
 *
 * 不吞任何失败：未知工作区、文档不自洽、版本不受支持、选不出求解器、
 * 求解器报错都会抛出可操作错误，由 HTTP 层转成响应里的 `error`。
 */
export async function solveRequest(
  service: StructAnalysisService,
  request: SolveRequest = {},
  context: SolveContext = {},
): Promise<SolveResponse> {
  const input = prepareSolveRequest(service, request, context)
  openSolveDocument(service, input, context.session)
  const run = await service.run({
    ...(request.caseName === undefined ? {} : { caseName: request.caseName }),
    ...(context.onLog === undefined ? {} : { onLog: context.onLog }),
  })
  return solveResponseOf(input, run)
}

/**
 * `/api/solve` 响应的传输编码：**只压缩传输，不动响应内容**。
 *
 * 大跨度网架的求解响应是 8.8 MB 的 JSON（每工况 9800 根构件的端力表），
 * 其中绝大多数是十进制数字文本——gzip 对这类正文的压缩比通常 3–4 倍。
 * 浏览器请求自带 `Accept-Encoding: gzip` 并**透明解压**，前端拿到的仍是
 * 同一份 JSON 字符串（`JSON.parse` 后逐字段一致）；服务端只是少搬几 MB。
 *
 * 为什么不做"改契约的瘦身"（端力只发视图需要的分量 / 极值）：那会改变数值
 * 语义与下游（内力图、按分量结果表、导出）的输入，属于另一类改动；本函数只
 * 压缩字节，不增删字段。
 *
 * 为什么阈值：小响应（错误体、单工况小模型）gzip 后可能更大，且压缩本身
 * 要花 CPU；64 KiB 是"肯定有收益"的量级。
 */
export const SOLVE_GZIP_THRESHOLD_BYTES = 64 * 1024

/** 客户端是否接受 gzip（处理 `gzip;q=0` 与 `*`，大小写不敏感）。 */
function acceptsGzip(acceptEncoding: string | undefined): boolean {
  if (typeof acceptEncoding !== 'string' || acceptEncoding === '') return false
  for (const part of acceptEncoding.split(',')) {
    const [rawToken, ...params] = part.trim().split(';')
    const token = rawToken?.trim().toLowerCase()
    if (token !== 'gzip' && token !== '*') continue
    const q = params
      .map((param) => param.trim())
      .find((param) => param.toLowerCase().startsWith('q='))
    if (q === undefined) return true
    const value = Number(q.slice(2))
    return Number.isFinite(value) ? value > 0 : true
  }
  return false
}

/** `encodeSolveResponse` 的结果：正文 + 响应头 + 可审计的字节数。 */
export interface EncodedSolveResponse {
  /** 要写进 HTTP 响应的正文字节（压缩后）或 JSON 字符串（未压缩）。 */
  readonly body: Buffer | string
  /** 供 `response.writeHead` 用的响应头（与 `json()` 同口径 + 压缩相关头）。 */
  readonly headers: Readonly<Record<string, string>>
  /** 是否真的压缩了。 */
  readonly compressed: boolean
  /** `JSON.stringify` 后的原始字节数（UTF-8，未压缩）。 */
  readonly jsonBytes: number
  /** 实际要传输的字节数。 */
  readonly wireBytes: number
}

/**
 * 序列化求解响应，并按客户端能力决定是否 gzip。
 *
 * 只在 `Accept-Encoding` 接受 gzip **且**正文超过阈值时压缩；其余情况原样
 * 返回 JSON 字符串。解压后的字节与未压缩响应**逐字节相同**（同一份
 * `JSON.stringify` 结果），调用方可据此验证内容一致。
 */
export function encodeSolveResponse(
  payload: unknown,
  acceptEncoding: string | undefined,
): EncodedSolveResponse {
  const json = JSON.stringify(payload)
  const jsonBytes = Buffer.byteLength(json, 'utf8')
  const baseHeaders: Record<string, string> = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    vary: 'Accept-Encoding',
  }
  if (jsonBytes < SOLVE_GZIP_THRESHOLD_BYTES || !acceptsGzip(acceptEncoding)) {
    return {
      body: json,
      headers: { ...baseHeaders, 'content-length': String(jsonBytes) },
      compressed: false,
      jsonBytes,
      wireBytes: jsonBytes,
    }
  }
  const compressed = gzipSync(Buffer.from(json, 'utf8'))
  return {
    body: compressed,
    headers: {
      ...baseHeaders,
      'content-encoding': 'gzip',
      'content-length': String(compressed.length),
    },
    compressed: true,
    jsonBytes,
    wireBytes: compressed.length,
  }
}
