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

import type { ProjectDocument } from '@zhuoju36/bio-struct-analysis'
import { StructModelStore } from '@zhuoju36/bio-struct-model'
import type { DerivationResult } from '@zhuoju36/bio-struct-model'

import { loadProjectDocument } from './document.ts'
import { buildWorkspace, listWorkspaces } from './model.ts'
import type { WorkspaceInfo } from './model.ts'
import {
  WorkspaceProjectError,
  isProjectWorkspaceId,
  readProjectWorkspace,
} from './workspace-projects.ts'

/** 文档来源：工作台里的文档（生成/编辑而来）、演示夹具，或磁盘项目。 */
export type DocumentOrigin = 'workbench' | 'fixture' | 'workspace'

/**
 * 工作台当前文档的**只读出口**（`ctx.structAnalysis` 的结构子集）。
 *
 * `document()` 是深副本（见工作台 `document()` 的说明），调用方可以安全序列化。
 * 这里只要这个子集，测试替身不必实现整个编排服务面。
 */
export interface WorkbenchDocumentService {
  readonly document?: () => ProjectDocument
}

/** `ctx` 的结构子集：只关心"能不能读到当前文档"。 */
export interface WorkbenchDocumentContext {
  readonly structAnalysis?: WorkbenchDocumentService
}

/** 一份"正在看"的文档与它的来源。 */
export interface CurrentDocumentSnapshot {
  readonly document: ProjectDocument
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
 * 读工作台当前文档；**未打开文档是正常状态**，返回 `undefined` 而不是抛。
 *
 * 只有工作台自己的 `document()` 会抛"还没有打开文档"——对"要不要退回夹具"
 * 这个判断来说，它和"根本没装工作台"是同一件事。
 */
export function readWorkbenchDocument(
  ctx: WorkbenchDocumentContext | undefined,
): ProjectDocument | undefined {
  const service = ctx?.structAnalysis
  if (service === undefined || typeof service.document !== 'function') return undefined
  try {
    const document: unknown = service.document()
    // 运行时防御：插件版本错配时可能拿到 `null` / 非对象，那不算"有文档"。
    if (document === null || typeof document !== 'object') return undefined
    return document as ProjectDocument
  } catch {
    return undefined
  }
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
  workspaceRoot?: string,
): CurrentDocumentSnapshot {
  const document = readWorkbenchDocument(ctx)
  if (document !== undefined) return { document, origin: 'workbench' }

  if (workspace === undefined || workspace === '') {
    throw new DocumentUnavailableError(
      '没有可用的文档：结构工作台尚未打开文档，且未指定工作区；' +
        '请先打开一个工作区，或在请求里带上 workspace=<工作区 id>。',
    )
  }

  if (isProjectWorkspaceId(workspace)) {
    return { document: readDiskProjectDocument(workspace, workspaceRoot), origin: 'workspace' }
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
 * 根目录缺失时把 `WorkspaceProjectError` 翻成 `UnknownWorkspaceError`：从端点
 * 角度这是"请求里的 id 在当前配置下不可解析"，应转 400 而不是 500。
 */
function readDiskProjectDocument(
  workspace: string,
  workspaceRoot: string | undefined,
): ProjectDocument {
  if (workspaceRoot === undefined) {
    throw new UnknownWorkspaceError(
      workspace,
      '磁盘工作区需要工作区根目录（BIO_WORKSPACE_DIR）；当前调用没有提供根目录。',
    )
  }
  try {
    const loaded = readProjectWorkspace(workspaceRoot, workspace)
    return loadProjectDocument(loaded.raw).document
  } catch (error) {
    if (error instanceof WorkspaceProjectError) {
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

/** 一个撤销点：被替换掉的文档 + 它当时的归属。 */
export interface DocumentUndoEntry {
  readonly document: ProjectDocument
  readonly workspaceId: string | undefined
  readonly origin: DocumentOrigin
}

/**
 * 服务端**会话级**的"工作台里现在是哪份文档"。
 *
 * 只记元数据，不缓存文档本身（撤销点除外，那必须留着旧文档才能恢复）。
 * 每个演示进程一个实例（`server.ts` 里创建），测试可以自己造一个。
 *
 * 为什么用 guid 认夹具：`/api/state` 每次按夹具生成一份**新**文档（新 guid），
 * 宿主拿到的正文会原样 POST 回 `/api/struct/open`。服务端记下"发出去的夹具
 * guid → 工作区"，打开时就能认出"这是工作区 X 的夹具"，而不是把它当成一份
 * 来路不明的文档。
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

  /** 最近一次"用别的文档替换当前模型"留下的撤销点。 */
  #undo: DocumentUndoEntry | undefined

  /**
   * **逐次编辑**的撤销点（点画端点用），LIFO。
   *
   * 为什么需要单独一栈：工作台服务面（`StructAnalysisService`）没有暴露命令栈的
   * `undo()`，而 `POST /api/struct/undo` 原本只撤销"整份替换文档"。点画是第一条
   * **在视口里发生的编辑**，用户按 Ctrl+Z 期望"刚画的构件消失"。
   *
   * 取舍：这里是**文档级快照**撤销，不是命令栈撤销——撤销后工作台的命令栈会被
   * 重建（`open()` 换 store）。它只覆盖点画三个端点（构件/节点/支座）；定义、
   * 荷载编辑仍走各自的界面且不在这里留撤销点。这个边界写在 `struct-undo.ts`，
   * 不在界面上假装"任何编辑都能 Ctrl+Z"。
   */
  readonly #editUndo: DocumentUndoEntry[] = []

  /** 编辑撤销栈上限：文档可能几 MB，留一段历史足够，不无限增长。 */
  static readonly MAX_EDIT_UNDO = 32

  /** 登记一份**按工作区夹具生成**的文档。 */
  rememberFixture(workspaceId: string, document: ProjectDocument): void {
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
  isFixtureDocument(document: ProjectDocument): boolean {
    const guid = document.guid
    return typeof guid === 'string' && guid !== '' && this.#fixtureGuids.has(guid)
  }

  /** 这份夹具正文属于哪个工作区；不认识时 `undefined`。 */
  fixtureWorkspaceOf(document: ProjectDocument): string | undefined {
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
   * 工作台打开了一份文档之后登记归属。
   *
   * @param workspaceId 调用方**知道**的工作区（求解路径能给出）；缺省时：
   *   夹具文档按 guid 反查，否则沿用上一次归属（生成替换走这条）。
   */
  noteOpened(document: ProjectDocument, workspaceId?: string): void {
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
      origin: isProjectWorkspaceId(resolvedWorkspaceId) ? 'workspace' : 'workbench',
    }
  }

  /**
   * 记录一次"宿主打开文档"的完整影响。
   *
   * - 打开的是**夹具** → 这是切工作区，不是替换模型：清掉撤销点，
   *   避免 Ctrl+Z 把用户从新工作区"撤"回旧工作区；
   * - 打开的是**另一份文档** → 把旧文档记成撤销点（生成后 Ctrl+Z 用）；
   * - **同一份文档**被重新打开 → 不动撤销点：重开不该吃掉上一次真正的撤销。
   */
  recordOpen(
    previous: ProjectDocument | undefined,
    opened: ProjectDocument,
    workspaceId?: string,
  ): void {
    if (this.isFixtureDocument(opened)) {
      // 切工作区 = 换场景：两栈都清（旧文档的编辑不能"撤"到新工作区里）。
      this.clearUndo()
    } else if (
      previous !== undefined &&
      typeof previous.guid === 'string' &&
      previous.guid !== opened.guid
    ) {
      // 整份替换：替换前的编辑历史属于上一份文档，不能跨文档撤销。
      this.#editUndo.length = 0
      this.captureUndo(previous)
    }
    this.noteOpened(opened, workspaceId)
  }

  /** 把 `previous` 记为撤销点（生成替换前调用）。 */
  captureUndo(previous: ProjectDocument): void {
    const origin =
      this.#active?.origin ??
      (this.isFixtureDocument(previous) ? 'fixture' : 'workbench')
    this.#undo = {
      document: previous,
      workspaceId: this.#active?.workspaceId ?? this.fixtureWorkspaceOf(previous),
      origin,
    }
  }

  /** 是否有可撤销的替换。 */
  get undoAvailable(): boolean {
    return this.#undo !== undefined
  }

  /** 取出撤销点（取出即消费；失败时用 {@link pushUndo} 放回）。 */
  takeUndo(): DocumentUndoEntry | undefined {
    const entry = this.#undo
    this.#undo = undefined
    return entry
  }

  /** 撤销失败时把撤销点放回：一次失败不该让用户失去这次撤销机会。 */
  pushUndo(entry: DocumentUndoEntry): void {
    this.#undo = entry
  }

  /**
   * 编辑**之前**留一份文档快照（点画端点用）。
   *
   * `previous` 必须来自 `service.document()`（深副本）；调用方在 `edit()` 之前
   * 读取。同一份文档的连续编辑按 LIFO 撤销，最多 `MAX_EDIT_UNDO` 步。
   */
  captureEdit(previous: ProjectDocument): void {
    const origin =
      this.#active?.origin ?? (this.isFixtureDocument(previous) ? 'fixture' : 'workbench')
    this.#editUndo.push({
      document: previous,
      workspaceId: this.#active?.workspaceId ?? this.fixtureWorkspaceOf(previous),
      origin,
    })
    while (this.#editUndo.length > DocumentSession.MAX_EDIT_UNDO) this.#editUndo.shift()
  }

  /** 是否有可撤销的编辑。 */
  get editUndoAvailable(): boolean {
    return this.#editUndo.length > 0
  }

  /** 取出最近一次编辑的撤销点（取出即消费；失败时用 {@link pushEditUndo} 放回）。 */
  takeEditUndo(): DocumentUndoEntry | undefined {
    return this.#editUndo.pop()
  }

  /** 编辑撤销失败时把撤销点放回。 */
  pushEditUndo(entry: DocumentUndoEntry): void {
    this.#editUndo.push(entry)
  }

  clearUndo(): void {
    this.#undo = undefined
    this.#editUndo.length = 0
  }

  /** 撤销成功：当前归属回到撤销点记录的那一份。 */
  restore(entry: DocumentUndoEntry): void {
    if (entry.workspaceId === undefined) return
    this.#active = { workspaceId: entry.workspaceId, origin: entry.origin }
  }
}

/* ─────────────────────── 端点用的解析（含归属） ─────────────────────── */

/** {@link resolveCurrentDocument} 的完整结果：文档 + 来源 + 派生 + 工作区描述。 */
export interface ResolvedDocument {
  readonly document: ProjectDocument
  readonly origin: DocumentOrigin
  readonly info: WorkspaceInfo
  /** 显示用 IR（从 `document` 派生；与 `buildWorkspace` 同一条路径）。 */
  readonly derived: DerivationResult
  /**
   * 来源版本（**v4 起恒为 undefined**）：v3 → v4 不做迁移（ADR-0024）。
   * 保留为响应形状的兼容位，P3 重做入口时删除。
   */
  readonly migratedFrom?: 1
}

/**
 * 端点级的"当前文档"解析。
 *
 * 与 {@link currentDocument} 的唯一区别是**工作区归属**：当工作台里的文档
 * 属于别的工作区时，退回请求工作区的夹具——否则切换工作区永远切不过去
 * （宿主会从 `/api/state` 拿回上一份生成文档再原样打开）。
 *
 * 派生统一走 `StructModelStore.from(document).derive()`；夹具路径直接复用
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
  workspaceRoot?: string,
): ResolvedDocument {
  // 磁盘项目走单独一条：列表信息来自目录名（发现口径），正文来自 project.json。
  // 必须放在夹具查表之前——`fs:` 永远不可能出现在夹具列表里。
  if (isProjectWorkspaceId(workspace)) {
    return resolveDiskProjectDocument(ctx, workspace, session, workspaceRoot)
  }

  const info = listWorkspaces().find((item) => item.id === workspace)
  if (info === undefined) throw new UnknownWorkspaceError(workspace)

  const document = readWorkbenchDocument(ctx)
  if (document !== undefined && (session === undefined || session.originFor(workspace) !== undefined)) {
    let derived: DerivationResult
    try {
      derived = StructModelStore.from(document).derive()
    } catch (error) {
      throw new Error(
        `结构工作台当前文档无法派生，视口几何/求解不可用：${messageOf(error)}`,
        { cause: error },
      )
    }
    return {
      document,
      // 会话知道来源（夹具 / 生成）就照实说；没有会话（测试/单进程调用）时
      // 工作台文档就是"工作台里的那份"。
      origin: session?.originFor(workspace) ?? 'workbench',
      info,
      derived,
    }
  }

  const fixture = buildWorkspace(workspace, sections)
  session?.rememberFixture(workspace, fixture.document)
  return {
    document: fixture.document,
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
  workspaceRoot: string | undefined,
): ResolvedDocument {
  if (workspaceRoot === undefined) {
    throw new UnknownWorkspaceError(
      workspace,
      '磁盘工作区需要工作区根目录（BIO_WORKSPACE_DIR）；当前调用没有提供根目录。',
    )
  }

  let loaded
  try {
    loaded = readProjectWorkspace(workspaceRoot, workspace)
  } catch (error) {
    if (error instanceof WorkspaceProjectError) {
      throw new UnknownWorkspaceError(workspace, error.message)
    }
    throw error
  }
  const info: WorkspaceInfo = loaded.info

  const document = readWorkbenchDocument(ctx)
  if (document !== undefined && (session === undefined || session.originFor(workspace) !== undefined)) {
    let derived: DerivationResult
    try {
      derived = StructModelStore.from(document).derive()
    } catch (error) {
      throw new Error(
        `结构工作台当前文档无法派生，视口几何/求解不可用：${messageOf(error)}`,
        { cause: error },
      )
    }
    return {
      document,
      // 磁盘项目恒报 'workspace'：哪怕正文取自工作台内存，它仍是这个磁盘项目的
      // 当前状态，不应该被界面当成"来路不明的工作台文档"。
      origin: 'workspace',
      info,
      derived,
    }
  }

  const gate = loadProjectDocument(loaded.raw)
  const derived = StructModelStore.from(gate.document).derive()
  return {
    document: gate.document,
    origin: 'workspace',
    info,
    derived,
    ...(gate.migratedFrom === undefined ? {} : { migratedFrom: gate.migratedFrom }),
  }
}
