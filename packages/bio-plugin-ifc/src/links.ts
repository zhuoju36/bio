/**
 * 多 IFC **链接注册表**（M1 宿主侧）。
 *
 * 一个链接 = 磁盘上的一份 IFC 文件（绝对路径 + 显示名 + 专业）。真实项目
 * 常按专业拆成多个 IFC（建筑 / 结构 / 机电 / 场地），用户希望在一个 BIM
 * 会话里同时看它们，但**不能启动时全部打开**：一个 148 MiB 的 IFC 会话峰值
 * RSS 约 2.4 GB（`service.ts` 的实测数字），多开几个就会把整机拖进交换区。
 *
 * 因此注册表把"链接记录"和"IFC 会话"分成两层：
 *
 *  - **记录**：`add()` 时 stat 一次 + 打开一次探测（schema / 楼层 / 构件数），
 *    之后即使会话被回收也保留（路径、大小、mtime、sha256、summary）；
 *  - **会话**：按 `linkId` 持有 `IfcViewerService`，**懒打开**。`session(id)`
 *    发现会话不在（LRU 回收 / 打开失败 / 主 Worker 崩溃）时按记录重新打开。
 *
 * ## 为什么 LRU 上限是 3
 *
 * 一个会话 2.4 GB，3 个已经接近 8 GB；默认值取 3 是"建筑+结构+机电"这一
 * 常见组合的上界。超出时关闭最久未用的会话（`close()` 直接 terminate
 * Worker，WASM 堆立刻还给系统），但**记录保留**——用户切回去时重新打开，
 * 只花一次解析时间，不会丢链接。
 *
 * ## 错误码（稳定，供 HTTP 层直接映射）
 *
 *  - `ifc-link-not-found`：链接 id 不存在（404）；
 *  - `ifc-link-duplicate`：同一路径已经导入，但这次给的显示名/专业与记录冲突
 *    （409）。完全相同的重复导入是**幂等**的，直接返回已有记录；
 *  - `ifc-link-open-failed`：文件读不到 / 不是 IFC / 解析失败（带原始原因）。
 *
 * ## sha256 从哪来
 *
 * 不在这里重算：打开时 Worker 会为了磁盘几何缓存（M3-P）流式哈希一遍文件，
 * 结果通过 `IfcOpenResult.cacheKey` 回传；注册表直接回填。缓存关闭时拿不到
 * 哈希，记录里的 `sha256` 就保持缺失（探测只需要 size/mtime）。
 */

import { realpath, stat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'

import { IfcParseError } from '@building-in-one/bio-ifc'
import type { IfcSummary } from '@building-in-one/bio-ifc'

import { IfcApiError, IfcViewerService } from './service.ts'
import type { IfcViewerServiceOptions } from './service.ts'

/** 专业分类。与项目文档（`project.ts`）共用这一份枚举，避免两处漂移。 */
export const IFC_LINK_DISCIPLINES = ['arch', 'struct', 'mep', 'site', 'other'] as const

export type IfcLinkDiscipline = (typeof IFC_LINK_DISCIPLINES)[number]

/** 导入时没写专业就用 `other`，不猜。 */
export const IFC_LINK_DEFAULT_DISCIPLINE: IfcLinkDiscipline = 'other'

/** 默认最多同时保持多少个活跃 IFC 会话（见文件头的内存估算）。 */
export const IFC_LINK_DEFAULT_MAX_ACTIVE = 3

/** 类型守卫；HTTP 层与项目文档校验共用。 */
export function isIfcLinkDiscipline(value: unknown): value is IfcLinkDiscipline {
  return typeof value === 'string' && (IFC_LINK_DISCIPLINES as readonly string[]).includes(value)
}

/** 一条链接的**只读**快照（HTTP `GET /api/ifc/links` 直接返回它）。 */
export interface IfcLinkRecord {
  /** `lnk-N`：会话内稳定、不复用（移除后 id 也不会再分配给别人）。 */
  readonly id: string
  /** 绝对路径（`resolve` 过，不是 realpath）。 */
  readonly path: string
  readonly displayName: string
  readonly discipline: IfcLinkDiscipline
  /** 导入时 stat 到的字节数；会话重开后会跟着磁盘刷新。 */
  readonly size: number
  /** 导入时 stat 到的 mtime（毫秒）；会话重开后会跟着磁盘刷新。 */
  readonly mtimeMs: number
  /** 打开成功后回填的内容哈希；磁盘缓存关闭时为 undefined。 */
  readonly sha256?: string
  /** 打开成功后回填的模型摘要（不随会话回收丢失）。 */
  readonly summary?: IfcSummary
}

/** `add()` 的可选元数据。 */
export interface IfcLinkAddOptions {
  readonly discipline?: IfcLinkDiscipline
  readonly displayName?: string
  /**
   * 同路径已存在时直接返回已有记录，不校验显示名/专业冲突。
   *
   * 给"上传来源"用：Web 端没有本机路径可选，宿主把上传字节内容寻址落盘后
   * 才得到路径；客户端没法像路径流程那样"先按路径查列表再决定"。重复上传
   * 同内容应表现为幂等复用，而不是 409。
   */
  readonly reuseExisting?: boolean
}

/** 构造选项。 */
export interface IfcLinkRegistryOptions {
  /**
   * 同时保持活跃的 IFC 会话上限；缺省 3。
   *
   * `1` = 只保留最近用到的会话（其余按记录懒重开）；必须 ≥1。
   */
  readonly maxActiveSessions?: number
  /** 创建每个链接会话时的选项（缓存目录、Worker 数、文件上限等）。 */
  readonly serviceOptions?: IfcViewerServiceOptions
  /** 日志出口；缺省不打日志（会话服务自己会打）。 */
  readonly log?: (message: string) => void
}

/** 内部可变记录：对外只暴露 {@link IfcLinkRecord} 快照。 */
interface LinkEntry {
  readonly id: string
  readonly path: string
  displayName: string
  discipline: IfcLinkDiscipline
  size: number
  mtimeMs: number
  sha256: string | undefined
  summary: IfcSummary | undefined
  /** 当前持有的会话；LRU 回收 / 手动移除后为 undefined。 */
  service: IfcViewerService | undefined
  /** LRU 时钟（越小越久没用）。 */
  lastUsed: number
  /** 懒重开的在途 promise，避免并发读同一个链接起两个 Worker。 */
  opening: Promise<IfcViewerService> | undefined
  /** `remove` / `closeAll` 之后置位：迟到的打开结果必须自行释放。 */
  removed: boolean
}

/**
 * 多 IFC 链接注册表。
 *
 * 线程模型：每个活跃链接一个 `IfcViewerService`（各自一个 Worker），
 * 注册表只在主线程维护书签与 LRU；解析/三角化仍然全部发生在各自 Worker 里。
 */
export class IfcLinkRegistry {
  readonly #maxActiveSessions: number
  readonly #serviceOptions: IfcViewerServiceOptions
  readonly #log: (message: string) => void

  readonly #byId = new Map<string, LinkEntry>()
  readonly #byPath = new Map<string, LinkEntry>()
  /** 同一个路径的并发 add 共享一次打开（去重的并发版本）。 */
  readonly #openingAdds = new Map<string, Promise<IfcLinkRecord>>()

  #nextId = 1
  #clock = 0
  /** `closeAll()` 的代号：迟到的 add/reopen 结果靠它判断"注册表已经换代"。 */
  #generation = 0

  constructor(options: IfcLinkRegistryOptions = {}) {
    const max = options.maxActiveSessions ?? IFC_LINK_DEFAULT_MAX_ACTIVE
    if (!Number.isInteger(max) || max < 1) {
      throw new RangeError(
        `maxActiveSessions 必须是 ≥1 的整数（实际 ${String(options.maxActiveSessions)}）。`,
      )
    }
    this.#maxActiveSessions = max
    this.#serviceOptions = options.serviceOptions ?? {}
    this.#log = options.log ?? (() => {})
  }

  /** 当前活跃会话数（诊断 / 测试用；不触发打开）。 */
  get activeSessionCount(): number {
    let count = 0
    for (const entry of this.#byId.values()) {
      if (entry.service !== undefined) count += 1
    }
    return count
  }

  /** 链接记录快照，按导入顺序。 */
  list(): readonly IfcLinkRecord[] {
    return [...this.#byId.values()].map((entry) => this.#recordOf(entry))
  }

  /** 按 id 取记录；不存在返回 undefined（不打开会话）。 */
  get(id: string): IfcLinkRecord | undefined {
    const entry = this.#byId.get(id.trim())
    return entry === undefined ? undefined : this.#recordOf(entry)
  }

  /**
   * 导入一条链接：静态探测（size/mtime）+ 立即打开会话确认可解析。
   *
   * 同一绝对路径重复导入是幂等的：直接返回已有记录，不新建、不重开。
   * 但若这次显式给了不同的专业/显示名，会回 `ifc-link-duplicate`（409）——
   * 静默改掉已有链接的元数据会让"同一路径为什么显示成两个名字"无从追查；
   * 要改就显式移除后重导。
   *
   * 打开失败不落地记录：文件改好后可以直接重试，不会留下一个永远打不开的
   * 僵尸链接。
   */
  async add(path: string, options: IfcLinkAddOptions = {}): Promise<IfcLinkRecord> {
    const text = typeof path === 'string' ? path.trim() : ''
    if (text === '') {
      throw new IfcApiError(
        '导入 IFC 链接需要非空的文件路径（body.path）。',
        'ifc-link-open-failed',
        400,
      )
    }
    const resolvedInput = resolve(text)
    // 按 realpath 归一化，避免符号链接指向同一 IFC 时绕过去重、拉起双 Worker 会话（ADR-0083 P2-5）。
    let absolute: string
    try {
      absolute = await realpath(resolvedInput)
    } catch {
      absolute = resolvedInput
    }
    const existing = this.#byPath.get(absolute)
    if (existing !== undefined) {
      if (options.reuseExisting === true) return this.#recordOf(existing)
      return this.#dedupe(existing, options)
    }

    const inFlight = this.#openingAdds.get(absolute)
    if (inFlight !== undefined) return inFlight

    const opening = this.#create(absolute, options)
    this.#openingAdds.set(absolute, opening)
    try {
      return await opening
    } finally {
      this.#openingAdds.delete(absolute)
    }
  }

  /**
   * 取某个链接的会话；没有活跃会话时按记录懒打开。
   *
   * 这里也是"LRU 关闭后重开"的唯一入口：`session()` 发现 `service` 为空就
   * 重新解析文件，并把 size/mtime/sha256/summary 刷新成磁盘当前值。
   */
  async session(id: string): Promise<IfcViewerService> {
    const entry = this.#require(id)
    if (entry.service !== undefined && entry.service.sessionId !== undefined) {
      this.#touch(entry)
      return entry.service
    }
    if (entry.opening !== undefined) return entry.opening
    const opening = this.#reopen(entry)
    entry.opening = opening
    try {
      return await opening
    } finally {
      if (entry.opening === opening) entry.opening = undefined
    }
  }

  /**
   * 移除链接：关闭会话（Worker 终止，WASM 堆立即释放）并删除记录。
   *
   * 磁盘上的几何缓存**不删**：缓存按内容哈希寻址，别的链接 / 以后的导入
   * 仍然能命中；删它属于缓存清理策略，不是链接移除的职责。
   *
   * @returns 被移除记录的 id（便于 HTTP 层确认）
   * @throws {IfcApiError} `ifc-link-not-found`（404）
   */
  remove(id: string): string {
    const key = id.trim()
    const entry = this.#byId.get(key)
    if (entry === undefined) throw this.#notFound(key)
    entry.removed = true
    entry.service?.dispose()
    entry.service = undefined
    this.#byId.delete(key)
    this.#byPath.delete(entry.path)
    this.#log(`[bio-plugin-ifc] 移除 IFC 链接 ${entry.id}（${entry.displayName}），会话已关闭。`)
    return entry.id
  }

  /**
   * 关闭全部会话并清空注册表；重复调用无副作用。
   *
   * 插件卸载 / profile 切换时调用（否则多链接会把多个 WASM 堆留在进程里）。
   * 迟到的懒打开结果会看到 `removed` 标记并自行释放，不会把模型挂到已卸载的
   * 注册表上。
   */
  closeAll(): void {
    this.#generation += 1
    const entries = [...this.#byId.values()]
    this.#byId.clear()
    this.#byPath.clear()
    for (const entry of entries) {
      entry.removed = true
      entry.service?.dispose()
      entry.service = undefined
    }
    if (entries.length > 0) {
      this.#log(`[bio-plugin-ifc] 关闭全部 ${entries.length} 个 IFC 链接会话。`)
    }
  }

  // ── 导入 / 懒重开 ──────────────────────────────────────────────────

  /** 首次导入：stat → 打开探测 → 落地记录。 */
  async #create(absolute: string, options: IfcLinkAddOptions): Promise<IfcLinkRecord> {
    const generation = this.#generation
    const opened = await this.#openService(absolute)
    // 打开期间插件卸载 / profile 切换：不能把会话挂回已经清空的注册表。
    if (generation !== this.#generation) {
      opened.service.dispose()
      throw new IfcApiError(
        `IFC 链接「${absolute}」导入过程中注册表已被关闭；请重试。`,
        'ifc-link-open-failed',
        503,
      )
    }
    const displayName = normalizeDisplayName(options.displayName, absolute)
    const entry: LinkEntry = {
      id: `lnk-${this.#nextId}`,
      path: absolute,
      displayName,
      discipline: options.discipline ?? IFC_LINK_DEFAULT_DISCIPLINE,
      size: opened.size,
      mtimeMs: opened.mtimeMs,
      sha256: opened.result.cacheKey?.sha256,
      summary: opened.result.summary,
      service: opened.service,
      lastUsed: ++this.#clock,
      opening: undefined,
      removed: false,
    }
    this.#nextId += 1
    this.#byId.set(entry.id, entry)
    this.#byPath.set(entry.path, entry)
    this.#enforceLimit(entry.id)
    this.#log(
      `[bio-plugin-ifc] 导入 IFC 链接 ${entry.id}：${entry.displayName}` +
        `（${entry.path}，${formatBytes(entry.size)}），活跃会话 ${this.activeSessionCount}/${this.#maxActiveSessions}。`,
    )
    return this.#recordOf(entry)
  }

  /** 懒重开：记录已在，会话不在（LRU / 崩溃 / 首次失败后重试）。 */
  async #reopen(entry: LinkEntry): Promise<IfcViewerService> {
    const opened = await this.#openService(entry.path)
    // 打开期间被 remove/closeAll：这份结果不能装回注册表，直接把 Worker 关掉。
    if (entry.removed) {
      opened.service.dispose()
      throw new IfcApiError(
        `IFC 链接 ${entry.id} 在打开过程中被移除。`,
        'ifc-link-not-found',
        404,
      )
    }
    // 旧会话可能已经崩溃（只剩一个没有 sessionId 的空壳）：先释放再装新的。
    entry.service?.dispose()
    entry.service = opened.service
    entry.size = opened.size
    entry.mtimeMs = opened.mtimeMs
    // 缓存关闭时 cacheKey 为 undefined：不保留旧哈希（文件可能已经变了）。
    entry.sha256 = opened.result.cacheKey?.sha256
    entry.summary = opened.result.summary
    this.#touch(entry)
    this.#enforceLimit(entry.id)
    this.#log(
      `[bio-plugin-ifc] 重新打开 IFC 链接 ${entry.id}：${entry.displayName}` +
        `（${entry.path}，${formatBytes(entry.size)}），活跃会话 ${this.activeSessionCount}/${this.#maxActiveSessions}。`,
    )
    return entry.service
  }

  /**
   * stat + 打开一个文件。打开失败时先关掉刚建的会话（可能已经起了 Worker），
   * 再把错误包成稳定 code，避免把 `file-read-failed` / `not-step-ifc` 等
   * 旧 code 泄漏到链接路由的契约里。
   */
  async #openService(absolute: string): Promise<{
    readonly service: IfcViewerService
    readonly result: Awaited<ReturnType<IfcViewerService['openPath']>>
    readonly size: number
    readonly mtimeMs: number
  }> {
    let info
    try {
      info = await stat(absolute)
    } catch (error) {
      throw new IfcApiError(
        `导入 IFC 链接失败：读不到文件「${absolute}」：${describeError(error)}。` +
          '请检查路径是否存在、是否有读取权限。',
        'ifc-link-open-failed',
        422,
      )
    }
    if (!info.isFile()) {
      throw new IfcApiError(
        `导入 IFC 链接失败：「${absolute}」不是文件。`,
        'ifc-link-open-failed',
        422,
      )
    }
    const service = new IfcViewerService(this.#serviceOptions)
    try {
      const result = await service.openPath(absolute)
      return { service, result, size: info.size, mtimeMs: info.mtimeMs }
    } catch (error) {
      service.dispose()
      throw wrapOpenFailure(absolute, error)
    }
  }

  // ── 去重 / LRU / 查找 ──────────────────────────────────────────────

  /** 同路径重复导入：元数据一致就幂等返回；显式冲突回 409。 */
  #dedupe(entry: LinkEntry, options: IfcLinkAddOptions): IfcLinkRecord {
    const discipline = options.discipline
    if (discipline !== undefined && discipline !== entry.discipline) {
      throw this.#duplicate(entry, `专业 ${entry.discipline}`, `专业 ${discipline}`)
    }
    const displayName = options.displayName?.trim()
    if (displayName !== undefined && displayName !== '' && displayName !== entry.displayName) {
      throw this.#duplicate(entry, `显示名「${entry.displayName}」`, `显示名「${displayName}」`)
    }
    return this.#recordOf(entry)
  }

  #duplicate(entry: LinkEntry, current: string, requested: string): IfcApiError {
    return new IfcApiError(
      `同一路径已经作为链接 ${entry.id} 导入（当前${current}），这次要求${requested}；` +
        `不新建。如确需修改，请先 DELETE /api/ifc/links/${entry.id} 再导入。`,
      'ifc-link-duplicate',
      409,
    )
  }

  /**
   * 活跃会话超过上限时按 LRU 关掉最久未用的。
   *
   * @param keepId 刚打开的链接不参与本轮回收（否则打开即被自己踢掉）。
   */
  #enforceLimit(keepId: string): void {
    while (this.activeSessionCount > this.#maxActiveSessions) {
      let victim: LinkEntry | undefined
      for (const entry of this.#byId.values()) {
        if (entry.id === keepId || entry.service === undefined) continue
        if (victim === undefined || entry.lastUsed < victim.lastUsed) victim = entry
      }
      if (victim === undefined) return
      victim.service?.dispose()
      victim.service = undefined
      this.#log(
        `[bio-plugin-ifc] 活跃 IFC 会话超过上限 ${this.#maxActiveSessions}，` +
          `LRU 关闭 ${victim.id}（${victim.displayName}）；记录保留，下次读取时重开。`,
      )
    }
  }

  #touch(entry: LinkEntry): void {
    entry.lastUsed = ++this.#clock
  }

  #require(id: string): LinkEntry {
    const key = id.trim()
    const entry = this.#byId.get(key)
    if (entry === undefined) throw this.#notFound(key)
    return entry
  }

  #notFound(id: string): IfcApiError {
    const available = [...this.#byId.values()]
      .map((entry) => `${entry.id}（${entry.displayName}）`)
      .join('、')
    return new IfcApiError(
      `找不到 IFC 链接「${id}」；当前已导入的链接：${available === '' ? '（无）' : available}。`,
      'ifc-link-not-found',
      404,
    )
  }

  #recordOf(entry: LinkEntry): IfcLinkRecord {
    return {
      id: entry.id,
      path: entry.path,
      displayName: entry.displayName,
      discipline: entry.discipline,
      size: entry.size,
      mtimeMs: entry.mtimeMs,
      ...(entry.sha256 === undefined ? {} : { sha256: entry.sha256 }),
      ...(entry.summary === undefined ? {} : { summary: entry.summary }),
    }
  }
}

function normalizeDisplayName(raw: string | undefined, absolute: string): string {
  const text = typeof raw === 'string' ? raw.trim() : ''
  return text === '' ? basename(absolute) : text
}

/** 打开失败 → 稳定的 `ifc-link-open-failed`；保留"文件/内容问题"与"服务内部问题"的档位。 */
function wrapOpenFailure(absolute: string, error: unknown): IfcApiError {
  const detail = error instanceof Error ? error.message : String(error)
  let status = 500
  if (error instanceof IfcParseError) {
    status = 422
  } else if (error instanceof IfcApiError) {
    status = error.status >= 500 ? 500 : 422
  }
  return new IfcApiError(
    `导入 IFC 链接失败「${absolute}」：${detail}`,
    'ifc-link-open-failed',
    status,
  )
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0 B'
  if (value < 1024) return `${Math.round(value)} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}
