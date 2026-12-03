/**
 * **当前"正在看"的文档**——`/api/state` 与 `/api/solve` 的唯一数据来源。
 *
 * ## 为什么需要它
 *
 * 演示里原本有两条数据路径：
 *
 * ```
 * /api/state?workspace=   ← 演示夹具（portal-frame / plate …），视口几何从这里来
 * /api/struct/state       ← 结构工作台（真实文档），面板/树/底栏表格从这里来
 * ```
 *
 * 轴网生成之后只有工作台知道新文档，`/api/state` 仍返回夹具，于是出现
 * "左树 105 构件 / 画布还是 4 根门式刚架"这种最刺眼的不一致。本模块把
 * "以工作台当前文档为准"落成一个函数：工作台打开了文档就用它，否则才退回夹具。
 *
 * ## 为什么还要 `DocumentSession`
 *
 * 只有"工作台有没有文档"还不够，因为**切换工作区**也走
 * `POST /api/struct/open`：如果把"工作台有文档"直接当成"看的就是它"，
 * 那么从生成后的模型切到 `plate` 时，宿主读 `/api/state?workspace=plate`
 * 会拿回那份生成文档、再原样打开一遍——工作区永远切不过去。
 *
 * 所以服务端在打开/替换文档时记一小份**归属信息**：
 *
 * | 问题 | 记录位置 |
 * |---|---|
 * | 这份文档属于哪个工作区？ | {@link DocumentSession.noteOpened}（夹具文档按 guid 反查） |
 * | 它是夹具还是生成结果？ | 同上：命中夹具 guid 表 → `'fixture'`，否则 `'workbench'` |
 *
 * `/api/state` 据此判断"请求的工作区正是工作台当前文档的工作区"才用工作台文档，
 * 否则退回该工作区的夹具。于是：
 *
 *  - 生成 105 构件后 → 归属没变、来源变成 `workbench` → 视口/求解都读新文档；
 *  - 切到 `plate` → 归属不匹配 → 返回 plate 夹具（`origin: 'fixture'`），
 *    宿主随后把它交给工作台打开，归属更新为 plate；
 *  - 重新打开同一份文档（宿主复用"已打开"快捷路径）→ 归属不变。
 *
 * ## 撤销点也记在这里
 *
 * 生成走的是"新建文档 → `POST /api/struct/open`"，这会让工作台的命令栈从零开始
 * （对话框却承诺了 Ctrl+Z）。在当前所有权下不修改工作台命令栈，改用**文档级
 * 单步撤销**：打开新文档前把旧文档记成撤销点，`POST /api/struct/undo` 再通过
 * `open()` 恢复。撤销点的作用域、限制与理由见 `struct-undo.ts`。
 */

import { migrateV6ToV7 } from '@building-in-one/bio-struct-analysis'
import type { ProjectDocument, ProjectDocumentV7 } from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'
import type { DerivationResult } from '@building-in-one/bio-struct-model'

import { normalizeOpenDocument } from './document.ts'
import { defaultDerivationResultCache } from './derivation-cache.ts'
import type { DerivationCacheKey } from './derivation-cache.ts'
import { buildWorkspace, listWorkspaces } from './model.ts'
import type { WorkspaceInfo } from './model.ts'
import {
  DEFAULT_HISTORY_BYTES,
  DEFAULT_HISTORY_STEPS,
  documentBytes,
  sameDocument,
} from './struct-history.ts'
import type {
  HistoryDocument,
  HistoryEntry,
  HistoryScope,
  HistoryState,
} from './struct-history.ts'
import { WorkspaceProjectError } from './workspace-projects.ts'
import {
  WorkspaceRootError,
  isWorkspaceProjectId,
  projectAccessOf,
} from './workspace-roots.ts'
import type { WorkspaceProjectResolver } from './workspace-roots.ts'

/** 文档来源：工作台里的文档（生成/编辑而来）、演示夹具，或磁盘项目。 */
export type DocumentOrigin = 'workbench' | 'fixture' | 'workspace'

/**
 * 工作台当前文档的**只读出口**（`ctx.structAnalysis` 的结构子集）。
 *
 * `document()` 是深副本（见工作台 `document()` 的说明），调用方可以安全序列化。
 * 这里只要这个子集，测试替身不必实现整个编排服务面。
 */
export interface WorkbenchDocumentService {
  /**
   * 当前文档（深副本）。产品工作台返回 **v7**；旧插件可能仍返回 v6，
   * 读取路径按 `migrateV6ToV7` 做一次数据迁移（不是 `toV6View` 显示投影）。
   */
  readonly document?: () => ProjectDocument | ProjectDocumentV7
  /**
   * {@link document} 的历史别名（v7，深副本）。
   *
   * 可选：新装配一律用 `document()`；保留它只为兼容只实现 v7 别名出口的旧宿主。
   */
  readonly documentV7?: () => ProjectDocument | ProjectDocumentV7
  /**
   * 当前文档的单调修订号（`StructModelStore.revision`）；未打开文档时
   * `undefined`。读路径的派生缓存以 `(工作区, revision)` 为键（见
   * `derivation-cache.ts`），没有它时退回"每次现算"。
   */
  readonly revision?: () => number | undefined
  /**
   * 完整派生结果（工作台按 revision 缓存，与 `derivedModel()` 共用同一次派生）。
   *
   * 有了它，`/api/state` 与 `/api/struct/state` 就不必各自用新仓库重算一次：
   * 10 万构件一次全量派生 1.84 s，重复 3–4 次正是首屏慢的主因。
   */
  readonly derivation?: () => DerivationResult
}

/** `ctx` 的结构子集：只关心"能不能读到当前文档"。 */
export interface WorkbenchDocumentContext {
  readonly structAnalysis?: WorkbenchDocumentService
}

/** 一份"正在看"的文档与它的来源。 */
export interface CurrentDocumentSnapshot {
  readonly document: ProjectDocumentV7
  readonly origin: DocumentOrigin
}

/** 工作台尚未打开文档、又没有可退回的夹具时抛它（调用方转 404）。 */
export class DocumentUnavailableError extends Error {
  override readonly name = 'DocumentUnavailableError'

  constructor(message: string) {
    super(message)
  }
}

/** 工作区 id 不认识时抛它（调用方转 400）。 */
export class UnknownWorkspaceError extends Error {
  override readonly name = 'UnknownWorkspaceError'

  /**
   * `message` 可选：磁盘工作区有更具体的原因（目录不存在 / 缺 project.json /
   * 路径非法），直接透出比统一改写成「未知工作区」更可操作；状态码仍是 400
   * （请求里的 id 不对），所以错误类型保持一致。
   */
  constructor(workspace: string, message?: string) {
    super(message ?? `未知工作区：${workspace}`)
  }
}

/** 任意异常 → 一行可读文本（`String` 对畸形对象可能抛，这里不冒险）。 */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

/**
 * 读工作台当前文档（**v7**）；**未打开文档是正常状态**，返回 `undefined` 而不是抛。
 *
 * 只有工作台自己的 `document()` 会抛"还没有打开文档"——对"要不要退回夹具"
 * 这个判断来说，它和"根本没装工作台"是同一件事。
 *
 * 运行时防御：进程内插件版本错配时，服务面可能返回 `null` / 非对象，也可能还是
 * 旧版 v6 形状（旧工作台）。前者不算"有文档"；后者按 `migrateV6ToV7` 做一次
 * 数据迁移（不是 `toV6View` 显示投影），让读路径不至于因插件没升级而空白。
 */
export function readWorkbenchDocument(
  ctx: WorkbenchDocumentContext | undefined,
): ProjectDocumentV7 | undefined {
  const service = ctx?.structAnalysis
  if (service === undefined || typeof service.document !== 'function') return undefined
  try {
    const document: unknown = service.document()
    if (document === null || typeof document !== 'object') return undefined
    return asDocumentV7(document)
  } catch {
    return undefined
  }
}

/**
 * 读工作台当前文档的 **v7 文档**（显示路径的入口）。
 *
 * 优先走服务面的 `documentV7()` / `document()`（工作台内部就是 v7，深副本已由
 * 服务面给出）；旧插件的 v6 出口退回 `migrateV6ToV7` 换算一次——那是**数据
 * 迁移**，不是 `toV6View` 那种显示投影（显示路径不得再调用 `toV6View`）。
 *
 * 读不到（没工作台 / 没打开 / 形状坏）返回 `undefined`，与
 * {@link readWorkbenchDocument} 同一约定：这是正常装配状态，不是异常。
 */
export function readWorkbenchDocumentV7(
  ctx: WorkbenchDocumentContext | undefined,
): ProjectDocumentV7 | undefined {
  const service = ctx?.structAnalysis
  if (service === undefined) return undefined
  try {
    if (typeof service.documentV7 === 'function') {
      const document: unknown = service.documentV7()
      if (document === null || typeof document !== 'object') return undefined
      return asDocumentV7(document)
    }
    return readWorkbenchDocument(ctx)
  } catch {
    return undefined
  }
}

/** 任意文档值 → v7：已经是 v7 就原样返回，否则按 `migrateV6ToV7` 数据迁移。 */
function asDocumentV7(document: unknown): ProjectDocumentV7 | undefined {
  if (document === null || typeof document !== 'object') return undefined
  if ((document as { readonly formatVersion?: unknown }).formatVersion === 7) {
    return document as ProjectDocumentV7
  }
  return migrateV6ToV7(document as ProjectDocument).document
}

/**
 * 读工作台当前文档的修订号；没有工作台 / 没打开文档 / 出口版本太旧都返回
 * `undefined`（调用方退回"每次现算"）。
 *
 * 运行时要防御：`ctx.structAnalysis` 来自进程内插件，版本错配时方法可能不存在，
 * 也可能返回 `null` / 非整数。**读不到修订号不是错误**，只意味着不能安全地
 * 用 `(工作区, revision)` 做缓存键。
 */
export function readWorkbenchRevision(
  ctx: WorkbenchDocumentContext | undefined,
): number | undefined {
  const service = ctx?.structAnalysis
  if (service === undefined || typeof service.revision !== 'function') return undefined
  try {
    const revision: unknown = service.revision()
    // revision 是正整数计数器（`StructModelStore`）；其余形状一律当作"读不到"，
    // 不能让 NaN / 字符串变成缓存键的一部分。
    return typeof revision === 'number' && Number.isInteger(revision) && revision > 0
      ? revision
      : undefined
  } catch {
    return undefined
  }
}

/**
 * 工作台的完整派生出口（若可用）。调用方在缓存未命中时用它派生一次，
 * 让 `/api/state` 与工作台 `derivedModel()` 共用同一份 IR。
 */
function readWorkbenchDerivation(
  ctx: WorkbenchDocumentContext | undefined,
): (() => DerivationResult) | undefined {
  const service = ctx?.structAnalysis
  if (service === undefined || typeof service.derivation !== 'function') return undefined
  // 断言说明：上一行的 `typeof` 已经确认它是函数；这里保留方法调用形式
  // （`service.derivation()`），不在外面先解构——编排服务的实现依赖 `this`。
  return () => service.derivation!()
}

/**
 * 当前"正在看"的文档。
 *
 * 语义（任务契约）：
 *
 *  - 工作台有文档 → 返回它，`origin: 'workbench'`；
 *  - 否则按 `workspace` 取夹具，`origin: 'fixture'`；
 *  - 两者都没有 → 抛明确错误（`DocumentUnavailableError` / `UnknownWorkspaceError`）。
 *
 * **注意**：这只是"有没有工作台文档"的判断。端点还要知道"这份文档属于哪个
 * 工作区"，所以要经过 {@link resolveCurrentDocument}；本函数保留成纯函数，
 * 供测试与"只要能读文档"的调用方使用。
 *
 * @throws 工作台没有文档且没有可用工作区时抛 {@link DocumentUnavailableError}；
 *         工作区 id 未知时抛 {@link UnknownWorkspaceError}。
 */
export function currentDocument(
  ctx: WorkbenchDocumentContext | undefined,
  workspace: string | undefined,
  workspaceRoot?: string | WorkspaceProjectResolver,
): CurrentDocumentSnapshot {
  const document = readWorkbenchDocument(ctx)
  if (document !== undefined) return { document, origin: 'workbench' }

  if (workspace === undefined || workspace === '') {
    throw new DocumentUnavailableError(
      '没有可用的文档：结构工作台尚未打开文档，且未指定工作区；' +
        '请先打开一个工作区，或在请求里带上 workspace=<工作区 id>。',
    )
  }

  // `workspaceRoot` 两种形态：字符串是旧调用方式（只有 default 根路径，
  // 只认 `fs:` id）；解析器形态认识 `<根 id>:<相对路径>` 与旧 `fs:` id。
  const access = projectAccessOf(workspaceRoot)
  if (access !== undefined && access.isProjectId(workspace)) {
    return { document: readDiskProjectDocument(workspace, access), origin: 'workspace' }
  }
  if (isWorkspaceProjectId(workspace)) {
    throw new UnknownWorkspaceError(
      workspace,
      '磁盘工作区需要工作区根目录（BIO_WORKSPACE_DIR）；当前调用没有提供根目录。',
    )
  }

  // 夹具路径的"未知工作区"由 `buildWorkspace` 给出（消息与既有接口一致）。
  if (!listWorkspaces().some((item) => item.id === workspace)) {
    throw new UnknownWorkspaceError(workspace)
  }
  const fixture = buildWorkspace(workspace)
  return { document: fixture.document, origin: 'fixture' }
}

/**
 * 读磁盘项目并过版本门。
 *
 * 把 `WorkspaceProjectError` / `WorkspaceRootError` 翻成 `UnknownWorkspaceError`：
 * 从端点角度这是"请求里的 id 在当前配置下不可解析"，应转 400 而不是 500，
 * 消息原样透给界面（未知根会列出可用根）。
 */
function readDiskProjectDocument(
  workspace: string,
  access: WorkspaceProjectResolver,
): ProjectDocumentV7 {
  try {
    const loaded = access.read(workspace)
    // 磁盘写 v7；v4 / v5 / v6 旧文件在这里一次性迁移成 v7。
    return normalizeOpenDocument(loaded.raw).document
  } catch (error) {
    if (error instanceof WorkspaceProjectError || error instanceof WorkspaceRootError) {
      throw new UnknownWorkspaceError(workspace, error.message)
    }
    throw error
  }
}

/* ─────────────────────────── 工作区归属 ─────────────────────────── */

/** 一次文档归属：这份文档属于哪个工作区、从哪来。 */
export interface DocumentSource {
  /** 未知时为 `undefined`（例如外部直接 POST 打开了一份文档）。 */
  readonly workspaceId: string | undefined
  readonly origin: DocumentOrigin
}

/**
 * 一个撤销点：被替换掉 / 编辑前的文档 + 它当时的工作区归属。
 *
 * 与服务端历史栈里的条目同形（见 `struct-history.ts`）；保留这个别名是为了
 * 不破坏 `struct-undo.ts` 与既有测试对"撤销点"的称呼。
 */
export type DocumentUndoEntry = HistoryEntry

/** {@link DocumentSession} 的历史上限（可覆盖，测试用小的上限验淘汰）。 */
export interface DocumentSessionOptions {
  /** 每栈最多保留多少步；缺省 {@link DEFAULT_HISTORY_STEPS}。 */
  readonly maxSteps?: number
  /** 两栈快照合计的内存上限（字节）；缺省 {@link DEFAULT_HISTORY_BYTES}。 */
  readonly maxBytes?: number
}

/**
 * 服务端**会话级**的"工作台里现在是哪份文档"。
 *
 * 只记元数据，不缓存文档本身（历史栈除外，那必须留着旧文档才能恢复）。
 * 每个演示进程一个实例（`server.ts` 里创建），测试可以自己造一个。
 *
 * 为什么用 guid 认夹具：`/api/state` 每次按夹具生成一份**新**文档（新 guid），
 * 宿主拿到的正文会原样 POST 回 `/api/struct/open`。服务端记下"发出去的夹具
 * guid → 工作区"，打开时就能认出"这是工作区 X 的夹具"，而不是把它当成一份
 * 来路不明的文档。
 *
 * ## 撤销 / 重做历史
 *
 * 服务端权威、**快照式**：每一步记的是**操作前**的完整文档（深副本）与用户
 * 看得懂的操作名。为什么不用工作台命令栈：服务面没有暴露 `undo()/redo()`，
 * 且 `edit()` 不做事务分组（生成器自带事务，`transaction()` 不允许嵌套），
 * 拆不动。快照式的代价是内存，由 `struct-history.ts` 的步数 / 字节上限兜住。
 *
 * 两栈语义与任何编辑器一致：
 *
 *  - 新编辑压撤销栈、**清空重做栈**；
 *  - 撤销把当前文档移到重做栈；重做反向移动；
 *  - 撤销 / 重做本身**不产生新的历史步**（只在对侧栈之间搬）；
 *  - 打开文档 / 切工作区清空两栈（见 {@link recordOpen}）。
 */
export class DocumentSession {
  /**
   * 夹具 guid 表的上限。
   *
   * 夹具每次请求都新建文档，条目会累积；留一小段历史足够覆盖"宿主读一次、
   * 稍后打开一次"的时序，又不至于让一个长跑进程无限增长。
   */
  static readonly MAX_REMEMBERED_FIXTURES = 64

  /** 夹具文档 guid → 工作区 id（插入序 = 旧 → 新，超限丢最旧）。 */
  readonly #fixtureGuids = new Map<string, string>()

  /** 工作台当前文档的归属；`undefined` = 还不知道（尚未打开过任何文档）。 */
  #active: DocumentSource | undefined

  /** 撤销栈（栈底最旧、栈顶 = 下一次 Ctrl+Z 撤掉的那一步）。 */
  readonly #undoStack: HistoryEntry[] = []

  /** 重做栈（栈顶 = 下一次 Ctrl+Y 恢复的那一步）。 */
  readonly #redoStack: HistoryEntry[] = []

  /** 历史条目的全局递增序号（诊断用）。 */
  #historySeq = 0

  /** 因步数 / 内存上限被淘汰的步数（只给诊断，界面不报错）。 */
  #dropped = 0

  /** 批量事务嵌套深度；> 0 时抑制单步 `recordStep`，由最外层事务统一记一步。 */
  #batchDepth = 0

  readonly #maxSteps: number
  readonly #maxBytes: number

  /**
   * 最近一次 `/api/struct/generate` 产出的文档 guid。
   *
   * 生成是"服务端算出文档、客户端再 POST /open 交给工作台"两步；真正替换
   * 文档的是 open。记下这个 guid，open 时才能把标签写成「轴网生成」，而不是
   * 笼统的「替换模型」。open 后即消费（下一次 open 不再命中）。
   */
  #lastGeneratedGuid: string | undefined

  /**
   * **服务端**的模型锁定态（v1 没有会话身份，只在本进程内有效）。
   *
   * P104 起这是界面锁的**唯一权威**：workbench 的锁定/解锁先 `POST
   * /api/struct/lock`（写这里），成功后才改本地；求解后自动锁走同一端点。
   * AI 工具经网关在服务端直接改文档，编辑路由与工具都读这份状态兜底，所以
   * 锁定态下脚本/AI 也改不了模型。
   *
   * 边界：**进程级**，同一进程的所有连接共享一把锁（不是多用户鉴权）；
   * 不随文档保存。打开/替换文档时由路由调用 {@link setLocked}(false) 释放
   * （锁属于旧模型），换 profile 时服务端换新 `DocumentSession`，自然复位。
   */
  #locked = false

  constructor(options: DocumentSessionOptions = {}) {
    this.#maxSteps =
      typeof options.maxSteps === 'number' && Number.isInteger(options.maxSteps) && options.maxSteps > 0
        ? options.maxSteps
        : DEFAULT_HISTORY_STEPS
    this.#maxBytes =
      typeof options.maxBytes === 'number' && Number.isFinite(options.maxBytes) && options.maxBytes > 0
        ? options.maxBytes
        : DEFAULT_HISTORY_BYTES
  }

  /**
   * 服务端是否认为模型已锁定。
   *
   * 只由 {@link setLocked} 改变（HTTP 层统一经 `setServerModelLock()` 写并推送
   * `struct/lock-changed`）。读取方：编辑路由、AI 工具、`/api/struct/state`。
   */
  get locked(): boolean {
    return this.#locked
  }

  /**
   * 设置服务端锁定态。
   *
   * @returns 状态是否真的改变（同值重复调用幂等，便于路由直接返回 `changed`）。
   */
  setLocked(locked: boolean): boolean {
    if (typeof locked !== 'boolean' || this.#locked === locked) return false
    this.#locked = locked
    return true
  }

  /** 登记一份**按工作区夹具生成**的文档。 */
  rememberFixture(workspaceId: string, document: HistoryDocument): void {
    const guid = document.guid
    if (typeof guid !== 'string' || guid === '') return
    this.#fixtureGuids.set(guid, workspaceId)
    while (this.#fixtureGuids.size > DocumentSession.MAX_REMEMBERED_FIXTURES) {
      const oldest = this.#fixtureGuids.keys().next().value
      if (oldest === undefined) break
      this.#fixtureGuids.delete(oldest)
    }
  }

  /** 这份文档是不是某个工作区的夹具正文（按 guid 认）。 */
  isFixtureDocument(document: HistoryDocument): boolean {
    const guid = document.guid
    return typeof guid === 'string' && guid !== '' && this.#fixtureGuids.has(guid)
  }

  /** 这份夹具正文属于哪个工作区；不认识时 `undefined`。 */
  fixtureWorkspaceOf(document: HistoryDocument): string | undefined {
    const guid = document.guid
    return typeof guid === 'string' ? this.#fixtureGuids.get(guid) : undefined
  }

  /**
   * 工作台当前文档对 `workspaceId` 的**来源**。
   *
   * 返回 `undefined` = "工作台里的文档不是这个工作区的"（或还不知道），
   * 调用方应退回该工作区的夹具。
   */
  originFor(workspaceId: string): DocumentOrigin | undefined {
    if (this.#active === undefined) return undefined
    return this.#active.workspaceId === workspaceId ? this.#active.origin : undefined
  }

  /** 当前归属（诊断/测试用；不要在业务代码里凭它绕过 {@link originFor}）。 */
  get active(): DocumentSource | undefined {
    return this.#active
  }

  /**
   * 这次 open 是不是**同一工作区的重新打开**（刷新 / 首屏重载）。
   *
   * 必须在 {@link recordOpen} **之前**调用——`recordOpen` 会把归属改成新工作区，
   * 之后就分不清"刷新重开同一工作区"与"真的切了工作区"。服务端用它决定要不要
   * 在打开文档时释放模型锁（P104：刷新不能解锁，切工作区必须复位）。
   *
   * 缺 `workspaceId`（生成替换 / 文件页打开）一律按"不是同一工作区"：调用方
   * 没有表达归属，不能替它猜。
   *
   * @param workspaceId 这次 open 声明的目标工作区
   */
  isSameWorkspaceOpen(workspaceId?: string): boolean {
    if (workspaceId === undefined || this.#active === undefined) return false
    return this.#active.workspaceId === workspaceId
  }

  /**
   * 工作台打开了一份文档之后登记归属。
   *
   * @param workspaceId 调用方**知道**的工作区（求解路径能给出）；缺省时：
   *   夹具文档按 guid 反查，否则沿用上一次归属（生成替换走这条）。
   */
  noteOpened(document: HistoryDocument, workspaceId?: string): void {
    const fixtureWorkspace = this.fixtureWorkspaceOf(document)
    if (fixtureWorkspace !== undefined) {
      this.#active = { workspaceId: fixtureWorkspace, origin: 'fixture' }
      return
    }
    const resolvedWorkspaceId = workspaceId ?? this.#active?.workspaceId
    this.#active = {
      workspaceId: resolvedWorkspaceId,
      // 磁盘项目是新的来源值：它既不是演示夹具，也不是"不知道属于哪个工作区的
      // 工作台文档"。会话里记对，撤销恢复后才能继续被 /api/state 认成同一项目。
      origin: isWorkspaceProjectId(resolvedWorkspaceId) ? 'workspace' : 'workbench',
    }
  }

  /**
   * 登记一次 `/api/struct/generate` 产出的文档 guid（只用于 open 时的标签）。
   *
   * 生成端点是**纯函数**（不写工作台状态）：真正替换文档的是随后的
   * `POST /api/struct/open`。这里只留一个"这份文档是刚生成出来的"标记，
   * open 时据此把标签写成「轴网生成」，而不是笼统的「替换模型」。
   */
  noteGenerated(document: ProjectDocument | ProjectDocumentV7): void {
    const guid = document.guid
    this.#lastGeneratedGuid = typeof guid === 'string' && guid !== '' ? guid : undefined
  }

  /**
   * 记录一次"宿主打开文档"的完整影响。
   *
   * 判定顺序（先命中先决定）：
   *
   *  1. 打开的是**夹具** → 切工作区：清空两栈（旧文档的编辑不能"撤"到新工作区）；
   *  2. `options.clear === true`（文件页"打开"）→ 清空两栈：用户明确换了一份
   *     文档，历史属于旧文档。这条与任务默认值一致：**打开文档不产生撤销步**；
   *  3. 打开了**别的工作区**的文档（磁盘项目切换）→ 清空两栈：不跨工作区撤销；
   *  4. 打开了**另一份非夹具文档**（轴网生成把模型整份替换）→ 记**一步**
   *     替换历史，标签「轴网生成」/「替换模型」——生成对话框承诺的 Ctrl+Z
   *     靠这一步兑现，旧 `/api/struct/undo` 语义不得退化；
   *  5. **同一份文档**被重新打开 → 不动历史：重开不该吃掉上一次真正的撤销。
   *
   * 为什么"打开"与"生成替换"要区别对待：两者在 HTTP 上是同一个端点
   * （`POST /api/struct/open`），但用户意图不同。打开文件是**换工程**，把
   * 旧工程留在撤销栈里会让 Ctrl+Z 把人"撤回"另一份文档；生成替换是**同一次
   * 建模动作的后半段**，生成对话框明确承诺可撤销。
   */
  recordOpen(
    previous: HistoryDocument | undefined,
    opened: HistoryDocument,
    workspaceId?: string,
    options: { readonly clear?: boolean; readonly label?: string } = {},
  ): void {
    if (this.isFixtureDocument(opened)) {
      this.clearHistory()
    } else if (options.clear === true) {
      this.clearHistory()
    } else if (
      workspaceId !== undefined &&
      this.#active !== undefined &&
      this.#active.workspaceId !== undefined &&
      this.#active.workspaceId !== workspaceId
    ) {
      // 换到另一个工作区的文档（磁盘项目）：两栈都清，不跨工作区撤销。
      this.clearHistory()
    } else if (
      previous !== undefined &&
      typeof previous.guid === 'string' &&
      previous.guid !== opened.guid
    ) {
      const label =
        options.label ?? (this.#lastGeneratedGuid === opened.guid ? '轴网生成' : '替换模型')
      this.recordStep(label, previous, { scope: 'replacement' })
    }
    // 标记只对紧随其后的 open 有效：open 失败时也该丢弃，否则以后某次打开
    // 一份同 guid 的文档会被误标成"轴网生成"。
    this.#lastGeneratedGuid = undefined
    this.noteOpened(opened, workspaceId)
  }

  /** 把 `previous` 记为一步替换历史（生成替换前调用）。 */
  captureUndo(previous: HistoryDocument): void {
    this.recordStep('替换模型', previous, { scope: 'replacement' })
  }

  /**
   * 记一步历史。`previous` 必须是**操作前**的文档深副本。
   *
   * 规则：
   *
   *  - `group` 与撤销栈顶相同 → 这是同一次用户动作的后续请求（批量），
   *    **不再压新快照**（撤销一次回到动作之前）；给了 `coalesceLabel` 时把
   *    标签换成更准确的批量文案；
   *  - 其余情况压栈并**清空重做栈**（任何新编辑都让重做失效）；
   *  - 压完按步数 / 内存上限淘汰最旧（见 `struct-history.ts`）。
   */
  recordStep(
    label: string,
    previous: HistoryDocument,
    options: { readonly scope?: HistoryScope; readonly group?: string; readonly coalesceLabel?: string } = {},
  ): void {
    if (this.#batchDepth > 0) return
    const group = options.group
    if (group !== undefined) {
      const top = this.#undoStack[this.#undoStack.length - 1]
      if (top !== undefined && top.group === group) {
        if (options.coalesceLabel !== undefined && options.coalesceLabel !== top.label) {
          this.#undoStack[this.#undoStack.length - 1] = { ...top, label: options.coalesceLabel }
        }
        return
      }
    }
    this.#historySeq += 1
    this.#undoStack.push({
      label,
      document: previous,
      workspaceId: this.#active?.workspaceId ?? this.fixtureWorkspaceOf(previous),
      origin: this.#active?.origin ?? (this.isFixtureDocument(previous) ? 'fixture' : 'workbench'),
      scope: options.scope ?? 'edit',
      bytes: documentBytes(previous),
      group,
      seq: this.#historySeq,
    })
    // 新编辑让重做失效：重做栈里是"被新动作覆盖掉"的未来，留着会重放出
    // 与当前文档无关的状态。
    this.#redoStack.length = 0
    this.#trimHistory()
  }

  /**
   * 编辑**之前**留一份文档快照（点画端点 / 路由层记账用）。
   *
   * 保留这个方法名是因为既有测试与调用点都在用它；语义与
   * `recordStep(label, previous, { scope: 'edit' })` 完全相同。
   */
  captureEdit(previous: HistoryDocument, label = '编辑模型'): void {
    this.recordStep(label, previous, { scope: 'edit' })
  }

  /**
   * 在原子批量事务中执行多条文档写操作，最终在最外层合并为**恰好 1 步**撤销记录。
   *
   * - 执行期间抑制内部各条编辑的 `recordStep`（`#batchDepth > 0`）；
   * - 若 `fn()` 返回 `false` 或抛错，使用 `analysis.open(beforeDoc, { mode: 'editable', preserveResults: true })`
   *   回滚到事务前文档，不触碰 `#undoStack` / `#redoStack`；
   * - 若 `fn()` 成功且文档发生语义变化，压入 1 步 `{ scope: 'edit' }` 并清空重做栈；
   *   若文档无变化，两栈均保持原样。
   */
  async runBatchTransaction(
    analysis: {
      document(): ProjectDocumentV7
      open(
        doc: ProjectDocumentV7,
        options?: { readonly mode?: 'strict' | 'editable'; readonly preserveResults?: boolean },
      ): void
    },
    label: string,
    fn: () => Promise<boolean | void>,
  ): Promise<{ readonly changed: boolean; readonly recorded: boolean; readonly canUndo: boolean }> {
    const beforeDoc = analysis.document()
    let succeeded = false
    this.#batchDepth += 1
    try {
      const result = await fn()
      succeeded = result !== false
    } catch (error) {
      try {
        analysis.open(beforeDoc, { mode: 'editable', preserveResults: true })
      } catch {
        // 保留原始异常，不让回滚二次异常掩盖根因
      }
      throw error
    } finally {
      this.#batchDepth = Math.max(0, this.#batchDepth - 1)
    }

    if (!succeeded) {
      analysis.open(beforeDoc, { mode: 'editable', preserveResults: true })
      return {
        changed: false,
        recorded: false,
        canUndo: this.undoAvailable,
      }
    }

    let afterDoc: ProjectDocumentV7 | undefined
    try {
      afterDoc = analysis.document()
    } catch {
      afterDoc = undefined
    }

    const changed = afterDoc === undefined || !sameDocument(beforeDoc, afterDoc)
    if (!changed) {
      return {
        changed: false,
        recorded: false,
        canUndo: this.undoAvailable,
      }
    }

    const seqBefore = this.#historySeq
    const resolvedLabel = label.trim() === '' ? '批量编辑' : label.trim()
    this.recordStep(resolvedLabel, beforeDoc, { scope: 'edit' })
    const recorded = this.#historySeq > seqBefore
    return {
      changed: true,
      recorded,
      canUndo: this.undoAvailable,
    }
  }

  /** 是否有可撤销的一步。 */
  get undoAvailable(): boolean {
    return this.#undoStack.length > 0
  }

  /** 是否有可重做的一步。 */
  get redoAvailable(): boolean {
    return this.#redoStack.length > 0
  }

  /** 是否有可撤销的编辑（兼容旧名；现在与 {@link undoAvailable} 同义）。 */
  get editUndoAvailable(): boolean {
    return this.#undoStack.length > 0
  }

  /** 取出撤销栈顶（取出即消费；失败时用 {@link pushUndo} 放回）。 */
  takeUndo(): HistoryEntry | undefined {
    return this.#undoStack.pop()
  }

  /** 撤销失败时把撤销点放回：一次失败不该让用户失去这次撤销机会。 */
  pushUndo(entry: HistoryEntry): void {
    this.#undoStack.push(entry)
    this.#trimHistory()
  }

  /** 取出重做栈顶（取出即消费；失败时用 {@link pushRedo} 放回）。 */
  takeRedo(): HistoryEntry | undefined {
    return this.#redoStack.pop()
  }

  /** 重做失败时把重做点放回。 */
  pushRedo(entry: HistoryEntry): void {
    this.#redoStack.push(entry)
    this.#trimHistory()
  }

  /**
   * 撤销成功后：把"撤销前的那份文档"记进重做栈。
   *
   * 标签沿用被撤销那一步的标签——重做恢复的就是那一步之后的状态，
   * 用户看到的「已重做：删除构件 #5」才对得上。
   */
  commitUndo(step: HistoryEntry, current: HistoryDocument): void {
    this.#historySeq += 1
    this.#redoStack.push({
      label: step.label,
      document: current,
      workspaceId: this.#active?.workspaceId,
      origin: this.#active?.origin ?? 'workbench',
      scope: step.scope,
      bytes: documentBytes(current),
      group: undefined,
      seq: this.#historySeq,
    })
    this.#trimHistory()
  }

  /** 重做成功后：把"重做前的那份文档"记回撤销栈。 */
  commitRedo(step: HistoryEntry, current: HistoryDocument): void {
    this.#historySeq += 1
    this.#undoStack.push({
      label: step.label,
      document: current,
      workspaceId: this.#active?.workspaceId,
      origin: this.#active?.origin ?? 'workbench',
      scope: step.scope,
      bytes: documentBytes(current),
      group: undefined,
      seq: this.#historySeq,
    })
    this.#trimHistory()
  }

  /** 取消编辑撤销（兼容旧名；现在两栈一起清）。 */
  clearUndo(): void {
    this.clearHistory()
  }

  /** 只清重做栈（撤销时读不到当前文档：这一步无法再重做）。 */
  clearRedo(): void {
    this.#redoStack.length = 0
  }

  /** 清空两栈（切工作区 / 打开新文档）。 */
  clearHistory(): void {
    this.#undoStack.length = 0
    this.#redoStack.length = 0
    this.#lastGeneratedGuid = undefined
  }

  /** 当前历史状态（快照 / 撤销响应 / 按钮 enabled 的唯一来源）。 */
  historyState(): HistoryState {
    const undoTop = this.#undoStack[this.#undoStack.length - 1]
    const redoTop = this.#redoStack[this.#redoStack.length - 1]
    return {
      canUndo: undoTop !== undefined,
      canRedo: redoTop !== undefined,
      ...(undoTop === undefined ? {} : { undoLabel: undoTop.label }),
      ...(redoTop === undefined ? {} : { redoLabel: redoTop.label }),
      undoSteps: this.#undoStack.length,
      redoSteps: this.#redoStack.length,
      bytes: this.#totalBytes(),
      stepsLimit: this.#maxSteps,
      bytesLimit: this.#maxBytes,
      dropped: this.#dropped,
    }
  }

  #totalBytes(): number {
    let total = 0
    for (const entry of this.#undoStack) total += entry.bytes
    for (const entry of this.#redoStack) total += entry.bytes
    return total
  }

  /**
   * 按步数 / 内存上限淘汰最旧。
   *
   * 步数上限每栈独立（撤销 30 步、重做 30 步）；内存上限是**两栈合计**，
   * 优先淘汰撤销栈最旧（用户的"最近历史"在撤销栈顶，最旧的那端最不值得留），
   * 撤销栈只剩一步时再淘汰重做栈最旧。最后至少保留刚压入的那一步——单份
   * 快照就超上限时也保留它，否则一次编辑后连自己都不能撤。
   */
  #trimHistory(): void {
    while (this.#undoStack.length > this.#maxSteps) {
      this.#undoStack.shift()
      this.#dropped += 1
    }
    while (this.#redoStack.length > this.#maxSteps) {
      this.#redoStack.shift()
      this.#dropped += 1
    }
    while (this.#totalBytes() > this.#maxBytes) {
      if (this.#undoStack.length > 1) {
        this.#undoStack.shift()
        this.#dropped += 1
        continue
      }
      if (this.#redoStack.length > 0) {
        this.#redoStack.shift()
        this.#dropped += 1
        continue
      }
      break
    }
  }

  /**
   * 一步撤销 / 重做恢复到哪个归属。
   *
   * 撤销：调用方在 `open()` 成功后用撤销点的归属覆盖当前归属；
   * 重做：同理用重做点记录的那份。
   */
  restore(entry: HistoryEntry): void {
    if (entry.workspaceId === undefined) return
    this.#active = { workspaceId: entry.workspaceId, origin: entry.origin }
  }
}

/* ─────────────────────── 端点用的解析（含归属） ─────────────────────── */

/** {@link resolveCurrentDocument} 的完整结果：文档 + 来源 + 派生 + 工作区描述。 */
export interface ResolvedDocument {
  /** **v7 文档**（joints 一等实体）：编辑 / 求解 / 会话撤销 / 显示共用这一份。 */
  readonly document: ProjectDocumentV7
  /**
   * {@link document} 的别名，保留给既有调用点（`/api/state.projectDocument`）。
   *
   * @deprecated 用 `document`；两者是同一份 v7 文档。
   */
  readonly documentV7: ProjectDocumentV7
  readonly origin: DocumentOrigin
  readonly info: WorkspaceInfo
  /**
   * 显示用 IR（从 `document` 派生；与 `buildWorkspace` 同一条路径）。
   *
   * `undefined` = 派生失败（文档有内容层 error，例如温度荷载缺 alpha 而材料
   * 也没有 alphaT）。**读路径必须能降级**：`/api/state` 仍返回文档与错误原因，
   * 让用户能打开工作台、修正文档；否则"文档坏了 → 打不开 → 永远改不了"。
   * 求解路径（`solve.ts`）见到 `undefined` 必须显式失败，不能拿空 IR 去算。
   */
  readonly derived: DerivationResult | undefined
  /** 派生失败的原始原因；`undefined` = 派生成功。 */
  readonly derivationError?: string
  /**
   * 这次结果对应的文档修订号（工作台文档路径才有）。
   *
   * 调用方（`/api/state` 的响应缓存）用它与 `workspace.id` 组成缓存键：
   * 只有同一版文档的响应才允许复用。
   */
  readonly revision?: number
  /**
   * 来源版本（**v4 起恒为 undefined**）：v3 → v4 不做迁移（ADR-0024）。
   * 保留为响应形状的兼容位，P3 重做入口时删除。
   */
  readonly migratedFrom?: 4 | 5
}

/**
 * 读路径的派生：失败**不抛**，把原因放进结果。
 *
 * 为什么读路径要降级：文档里的内容层 error（例如温度荷载缺 alpha 且材料没有
 * alphaT）必须能在工作台里被修正，而修正的前提是界面能拿到文档。若 `/api/state`
 * 直接 500，画布/树/表格全都没有，用户就被锁死在"文档坏了 → 打不开 → 改不了"。
 * 降级后前端仍拿到 `projectDocument` 与 `derivationError`：几何为空、分析禁用，
 * 但编辑入口（荷载/材料/属性面板）可用。
 *
 * ## 缓存与"文档—IR 同源"
 *
 * 给了 `key`（`(工作区, revision)`）时走进程级派生缓存：命中直接返回缓存里的
 * **文档与 IR 一对**；未命中才派生一次并成对写入。命中时**不能**把"刚刚读到的
 * 文档"配"缓存里的 IR"——那正是把 A 文档的 IR 配给 B 文档的错法，所以这里
 * 返回的 `document` 是缓存条目里的那一份（同一份文档状态、同一个 revision）。
 *
 * **求解路径不得使用本函数**：`solve.ts` 必须见到 `derived === undefined` 时
 * 显式失败，不能拿空 IR 去算。
 */
function deriveForRead(
  document: ProjectDocumentV7,
  key?: DerivationCacheKey,
  derive?: () => DerivationResult,
): Pick<ResolvedDocument, 'document' | 'derived' | 'derivationError'> {
  if (key !== undefined) {
    try {
      const entry = defaultDerivationResultCache.getOrDerive(
        key,
        document,
        derive ?? (() => StructModelStore.from(document).derive()),
      )
      return { document: entry.document, derived: entry.derived }
    } catch (error) {
      return { document, derived: undefined, derivationError: readDerivationError(error) }
    }
  }
  try {
    const derived = derive === undefined ? StructModelStore.from(document).derive() : derive()
    return { document, derived }
  } catch (error) {
    return { document, derived: undefined, derivationError: readDerivationError(error) }
  }
}

/** 读路径派生失败的统一文案（服务端原文，不改写）。 */
function readDerivationError(error: unknown): string {
  return `结构工作台当前文档无法派生，视口几何/求解不可用：${messageOf(error)}`
}

/**
 * 工作台路径的 v7 文档：优先服务面 `documentV7()`，否则把给定 v6 文档换算一次。
 *
 * 缓存命中时手上只有缓存里的 v6 文档，但显示路径仍要 v7；服务面能直接给
 * （工作台内部就是 v7）时不重复换算。
 */
function workbenchDocumentV7Of(
  ctx: WorkbenchDocumentContext | undefined,
  fallback: ProjectDocumentV7 | undefined,
): ProjectDocumentV7 {
  const direct = readWorkbenchDocumentV7(ctx)
  if (direct !== undefined) return direct
  if (fallback !== undefined) return fallback
  throw new DocumentUnavailableError(
    '工作台文档没有可用的 v7 出口：请确认插件已打开文档。',
  )
}

/**
 * 端点级的"当前文档"解析。
 *
 * 与 {@link currentDocument} 的唯一区别是**工作区归属**：当工作台里的文档
 * 属于别的工作区时，退回请求工作区的夹具——否则切换工作区永远切不过去
 * （宿主会从 `/api/state` 拿回上一份生成文档再原样打开）。
 *
 * 派生优先走进程级缓存（键 = 工作区 + 工作台修订号），未命中时通过工作台的
 * `derivation()` 派生一次——这样 `/api/state`、`/api/solve`、`/api/struct/state`
 * 与工作台 `derivedModel()` 共用同一次全量派生。夹具路径直接复用
 * `buildWorkspace` 已经派生好的那一份，不在同一个请求里派生两次。
 *
 * @throws {@link UnknownWorkspaceError} 工作区 id 不认识（调用方转 400）；
 *         工作台文档无法派生时抛带原因的错误（调用方转 500/422）。
 */
export function resolveCurrentDocument(
  ctx: WorkbenchDocumentContext | undefined,
  workspace: string,
  sections: Readonly<Record<string, string>> = {},
  session?: DocumentSession,
  workspaceRoot?: string | WorkspaceProjectResolver,
): ResolvedDocument {
  // 磁盘项目走单独一条：列表信息来自目录名（发现口径），正文来自 project.json。
  // 必须放在夹具查表之前——`fs:` / `<根 id>:` 永远不可能出现在夹具列表里。
  const access = projectAccessOf(workspaceRoot)
  if (access !== undefined && access.isProjectId(workspace)) {
    return resolveDiskProjectDocument(ctx, workspace, session, access)
  }

  const info = listWorkspaces().find((item) => item.id === workspace)
  if (info === undefined) throw new UnknownWorkspaceError(workspace)

  // 先判归属再读文档：归属只依赖会话，不需要深副本；命中缓存时连文档都不用克隆。
  const attributed = session === undefined ? 'workbench' : session.originFor(workspace)
  if (session === undefined || attributed !== undefined) {
    const revision = readWorkbenchRevision(ctx)
    if (revision !== undefined) {
      const key: DerivationCacheKey = { workspaceId: workspace, revision }
      const cached = defaultDerivationResultCache.get(key)
      if (cached !== undefined) {
        return {
          document: cached.document,
          documentV7: workbenchDocumentV7Of(ctx, cached.document),
          origin: attributed ?? 'workbench',
          info,
          derived: cached.derived,
          revision,
        }
      }
      const document = readWorkbenchDocument(ctx)
      if (document !== undefined) {
        const outcome = deriveForRead(document, key, readWorkbenchDerivation(ctx))
        return {
          ...outcome,
          documentV7: workbenchDocumentV7Of(ctx, outcome.document),
          // 会话知道来源（夹具 / 生成）就照实说；没有会话（测试/单进程调用）时
          // 工作台文档就是"工作台里的那份"。
          origin: attributed ?? 'workbench',
          info,
          revision,
        }
      }
    } else {
      // 出口没有修订号（测试替身 / 旧插件）：退回旧行为，每次现算，不做缓存。
      const document = readWorkbenchDocument(ctx)
      if (document !== undefined) {
        const outcome = deriveForRead(document)
        return {
          ...outcome,
          documentV7: workbenchDocumentV7Of(ctx, outcome.document),
          origin: attributed ?? 'workbench',
          info,
        }
      }
    }
  }

  const fixture = buildWorkspace(workspace, sections)
  session?.rememberFixture(workspace, fixture.document)
  return {
    document: fixture.document,
    documentV7: fixture.document,
    origin: 'fixture',
    info,
    derived: fixture.derived,
  }
}

/**
 * 磁盘项目的"当前文档"：与夹具同一条优先级（工作台当前文档优先，其次磁盘
 * 文件），但**列表信息**始终来自目录（`name` = 目录名，`description` = 相对
 * 路径），不从 project.json 的 `name` 猜——否则改文档名会悄悄改左栏文字。
 *
 * 工作台里已有这份项目文档时不再读盘：用户在界面上编辑后，画布/面板读的必须
 * 是内存里的工作台文档，否则每次 `/api/state` 都会把未保存的修改"变回"磁盘
 * 版本。归属由 `DocumentSession` 判定，规则与夹具完全一致。
 */
function resolveDiskProjectDocument(
  ctx: WorkbenchDocumentContext | undefined,
  workspace: string,
  session: DocumentSession | undefined,
  access: WorkspaceProjectResolver,
): ResolvedDocument {
  let loaded
  try {
    loaded = access.read(workspace)
  } catch (error) {
    if (error instanceof WorkspaceProjectError || error instanceof WorkspaceRootError) {
      throw new UnknownWorkspaceError(workspace, error.message)
    }
    throw error
  }
  // 列表信息里的 id 已经是规范化的 `<根 id>:<相对路径>`（旧 `fs:` 输入会被
  // 翻译成 default 根），因此响应里的 workspace.id 恒为新命名空间。
  const info: WorkspaceInfo = loaded.info

  const attributed = session === undefined ? 'workspace' : session.originFor(workspace)
  if (session === undefined || attributed !== undefined) {
    const revision = readWorkbenchRevision(ctx)
    if (revision !== undefined) {
      const key: DerivationCacheKey = { workspaceId: workspace, revision }
      // 先查缓存再读文档：命中时省掉整份文档的深副本。
      const cached = defaultDerivationResultCache.get(key)
      if (cached !== undefined) {
        return {
          document: cached.document,
          documentV7: workbenchDocumentV7Of(ctx, cached.document),
          // 磁盘项目恒报 'workspace'：哪怕正文取自工作台内存，它仍是这个磁盘项目的
          // 当前状态，不应该被界面当成"来路不明的工作台文档"。
          origin: 'workspace',
          info,
          derived: cached.derived,
          revision,
        }
      }
      const fresh = readWorkbenchDocument(ctx)
      if (fresh !== undefined) {
        const outcome = deriveForRead(fresh, key, readWorkbenchDerivation(ctx))
        return {
          ...outcome,
          documentV7: workbenchDocumentV7Of(ctx, outcome.document),
          origin: 'workspace',
          info,
          revision,
        }
      }
    } else {
      const document = readWorkbenchDocument(ctx)
      if (document !== undefined) {
        const outcome = deriveForRead(document)
        return {
          ...outcome,
          documentV7: workbenchDocumentV7Of(ctx, outcome.document),
          origin: 'workspace',
          info,
        }
      }
    }
  }

  // 磁盘写 v7；旧 v4 / v5 / v6 文件在这里一次性迁移成 v7（不做 v6 投影）。
  const gate = normalizeOpenDocument(loaded.raw)
  const store = StructModelStore.from(gate.document)
  const derived = store.derive()
  return {
    document: gate.document,
    documentV7: gate.document,
    origin: 'workspace',
    info,
    derived,
    ...(gate.migratedFrom === undefined ? {} : { migratedFrom: gate.migratedFrom }),
  }
}
