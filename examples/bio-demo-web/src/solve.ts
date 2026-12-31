import { gzipSync } from 'node:zlib'

import type {
  AnalysisModel,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
// 编排服务面的类型住在 workbench（`ctx.structAnalysis` 就是它）；`import type` 运行时被擦除，
// 所以这里只表达"我要的是编排服务"，不引入对工作台实现的运行时依赖。
import type {
  AnalysisRun,
  RunSummary,
  SkippedCombination,
  SolveLogEntry,
  SolveLogSink,
  StructAnalysisService,
} from '@building-in-one/bio-plugin-struct-workbench'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import type { DocumentOrigin, DocumentSession } from './current-document.ts'
import { resolveCurrentDocument } from './current-document.ts'
import { normalizeOpenDocument } from './document.ts'
import type { WorkspaceProjectResolver } from './workspace-roots.ts'
import { serializeSolveResult } from './serialized-result.ts'
import type { SerializedSolveResult } from './serialized-result.ts'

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
   * 版本归一在 {@link normalizeOpenDocument} 里（接受当前 v10，v9 经唯一迁移；
   * v8 及更早文件显式拒绝），不在 HTTP 层重复实现。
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
  /**
   * 批量选择要解的工况（SAP 的 "Set Load Cases to Run"）；省略 = 全部。
   *
   * 与 `caseName` 二选一。非空、每项为唯一工况名；前置工况仍由服务端依赖图
   * 自动纳入。`caseName` 保留给“只跑这一条”的快捷入口。
   */
  readonly caseNames?: readonly string[]
}

/** 响应里关于"算的是哪份文档"的信息。 */
export interface SolvedDocument {
  readonly formatVersion: number
  readonly guid: string
  readonly name: string
}

/** 一次求解的完整响应。 */
export interface SolveResponse extends SerializedSolveResult {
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
  /** 求解完成时刻（ISO-8601），与工作台缓存里的 `AnalysisRun.ranAt` 同源。 */
  readonly ranAt: string
  readonly solverId: string
  /** 与工作台 `AnalysisRun.inputHash` 同源：**工况输入**的哈希（不含组合定义）。 */
  readonly inputHash: string
  /** `true` = 本次只产工况；组合待查看 / 验算时按当前定义按需合成。 */
  readonly combinationsDeferred?: boolean
  /**
   * 当前结果的完整性（B-07）：与 `AnalysisRun.complete` 同值，按当前模型声明
   * 计数。响应里的是**合并口径**（adoptRun 合并同一 inputHash 的旧批次后的
   * 当前结果），与 `/api/struct/state` 的 `runSummary` 一致；局部 `caseName`
   * 求解后如果别的批次还没算，这里仍可能是 false。
   */
  readonly complete?: boolean
  /** 当前结果的完整性汇总（solvedCases / failedCases / skippedCombinations / complete），合并口径。 */
  readonly runSummary?: RunSummary
  /**
   * 不参与组合叠加的分析类型下，被显式跳过的组合。
   *
   * 与 `AnalysisRun.skippedCombinations` 同形；线性静力的组合按需派生，
   * 不在这里出现。客户端把求解响应直接登记进结果快照时需要它保持与
   * `/api/struct/state` 的 run 一致。
   */
  readonly skippedCombinations?: readonly SkippedCombination[]
  /**
   * 本次结果默认展示的工况名。
   *
   * 单工况求解时来自 `run.caseName`；施工阶段结果的展示投影用最后一个阶段名
   * 作为默认；全量一次性求解缺省（由界面按文档工况顺序挑默认）。它同时让
   * 浏览器把求解响应直接登记为工作台 run，不必为了拿到 `run.caseName` 再读整份
   * 状态快照。这里只影响展示选择，不改变结果数组的口径。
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
 * 校验并归一请求里的工况范围。
 *
 * `caseName`（SAP 的 Run This Case）与 `caseNames`（Set Load Cases to Run）互斥；
 * 批量必须是非空、唯一、存在的工作况名数组。返回原请求中选中的那一种形式，
 * 让 worker / sidecar / 主线程都拿到同一份已校验的选择。
 */
function resolveCaseSelection(
  request: SolveRequest,
  availableCases: readonly string[],
): { readonly caseName?: string; readonly caseNames?: readonly string[] } {
  if (request.caseName !== undefined && request.caseNames !== undefined) {
    throw new Error('不能同时指定 caseName 和 caseNames：请只选择一种工况范围。')
  }
  const available = (): string =>
    availableCases.length === 0
      ? '（空）'
      : availableCases.map((name) => JSON.stringify(name)).join('、')
  const missingError = (names: readonly string[]): Error => {
    const unknown = names.filter((name) => !availableCases.includes(name))
    if (unknown.length === 0) {
      return new Error('工况选择包含不存在的工况。')
    }
    return new Error(
      `工况 ${unknown.map((name) => JSON.stringify(name)).join('、')} ` +
        `不存在，无法只解该工况。当前模型有 ${availableCases.length} 个工况：${available()}。`,
    )
  }
  if (request.caseNames !== undefined) {
    if (!Array.isArray(request.caseNames) || request.caseNames.length === 0) {
      throw new Error('caseNames 不能为空：至少选择一条要分析的工况。')
    }
    const seen = new Set<string>()
    for (const name of request.caseNames) {
      if (typeof name !== 'string' || name === '') {
        throw new Error('caseNames 的每一项都必须是工况名（非空字符串）。')
      }
      if (seen.has(name)) {
        throw new Error(`caseNames 里有重复工况：${JSON.stringify(name)}。`)
      }
      seen.add(name)
    }
    if (request.caseNames.some((name) => !availableCases.includes(name))) {
      throw missingError(request.caseNames)
    }
    return { caseNames: request.caseNames }
  }
  if (request.caseName !== undefined && !availableCases.includes(request.caseName)) {
    throw missingError([request.caseName])
  }
  return request.caseName === undefined ? {} : { caseName: request.caseName }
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
   * 显式提交的文档在 {@link normalizeOpenDocument} 里归一（接受当前 v10，v9
   * 经唯一迁移；v8 及更早显式拒绝）。工作台 / worker 只认当前格式，求解链路
   * 因此不再需要调用方先 `toV6View` 投影。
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
  /** 本次只解这一条工况；缺省 = 全部 / 由 `caseNames` 指定（worker 启动时需要它）。 */
  readonly caseName?: string
  /** 本次批量选择的工况；与 `caseName` 二选一。 */
  readonly caseNames?: readonly string[]
  /**
   * 响应里的 `notes`（目前只有"忽略 mode=editable"一条）。
   *
   * 在解析阶段定下来：worker 与主线程两条路径不再各判一次请求字段，
   * 否则同一个请求在两条路径上可能给出不同的说明。
   */
  readonly notes: readonly string[]
}

/**
 * 把请求解析成一份可打开的 **v7** 文档。
 *
 * 两条入口共用同一道归一：工作区解析（`resolveCurrentDocument`）直接给 v7；
 * 显式提交的原始文档走 {@link normalizeOpenDocument}（接受当前 v10 与可迁移的 v9；
 * v8 及更早显式拒绝）。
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
    // 版本门接受当前 v10 与可迁移的 v9；v8 及更早显式拒绝（`format-version-unsupported`）。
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

  // B-12②：工况引用是**纯参数校验**，在流式端点写 200 头之前就要失败。
  // 放在 prepare 里让 `/api/solve` 与 `/api/solve/stream` 共用同一判据与同一
  // 错误消息（`solveFailureCode` 会把它归为 `case-not-found`）。
  const availableCases = (resolved.analysis.cases ?? []).map((loadCase) => loadCase.name)
  const selection = resolveCaseSelection(request, availableCases)

  logSafely(context.onLog, {
    at: new Date().toISOString(),
    level: 'info',
    scope: 'request',
    message:
      `收到求解请求：工作区「${resolved.workspaceId}」、文档「${resolved.document.name}」、` +
      (selection.caseName !== undefined
        ? `仅工况「${selection.caseName}」。`
        : selection.caseNames !== undefined
          ? `所选 ${selection.caseNames.length} 个工况：` +
            selection.caseNames.map((name) => `「${name}」`).join('、') +
            '。'
          : `全部 ${resolved.document.loadCases.length} 个工况。`),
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
    ...(selection.caseName === undefined ? {} : { caseName: selection.caseName }),
    ...(selection.caseNames === undefined ? {} : { caseNames: selection.caseNames }),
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
  //
  // B-03：求解前打开同一份输入时必须保留已有结果槽——否则 `open()` 会先清空
  // `#lastRun`，随后 `adoptRun` 就没有旧结果可合并，局部 `caseName` 求解的分批
  // 结果在内存里永远只剩最后一批。是否有效仍由 `inputHash` 判定：文档变了就
  // 自然过期，不会把旧模型的结果贴到新模型上。
  service.open(input.document, { preserveResults: true })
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
  // 结果契约只有一份：每工况判别联合；模态/屈曲/时程/非线性都是 cases[name] 的
  // 变体，组合独立。序列化可能因结果形状坏掉而抛错——那正是"拒绝给界面一份错位
  // 的结果"，由本函数的调用方（HTTP 层）转成 422，错误原文可操作。
  const result = serializeSolveResult(run.result, input.document, run.caseName)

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
    ranAt: run.ranAt,
    solverId: run.solverId,
    inputHash: run.inputHash,
    ...(run.caseName === undefined ? {} : { caseName: run.caseName }),
    ...(run.combinationsDeferred === true ? { combinationsDeferred: true } : {}),
    ...(run.skippedCombinations === undefined
      ? {}
      : {
          skippedCombinations: run.skippedCombinations.map((skipped) => ({
            name: skipped.name,
            reason: skipped.reason,
          })),
        }),
    ...(run.complete === undefined ? {} : { complete: run.complete }),
    ...(run.runSummary === undefined ? {} : { runSummary: run.runSummary }),
    ...result,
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
    ...(input.caseName === undefined ? {} : { caseName: input.caseName }),
    ...(input.caseNames === undefined ? {} : { caseNames: input.caseNames }),
    ...(context.onLog === undefined ? {} : { onLog: context.onLog }),
  })
  // 响应统一报**当前合并结果**（与 server 的 adopted 同口径）：局部求解后
  // result() 已含旧批次；拿不到就退回本次 run。
  return solveResponseOf(input, service.result() ?? run)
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
