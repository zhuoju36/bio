/**
 * IFC 查看会话服务（host 侧，M2：线程隔离 + 后台流式三角化）。
 *
 * ## 为什么整个会话住在 Worker 里
 *
 * M1 的实测（148.5 MiB IFC2X3 / 24803 构件）：第一次 `geometry()` 会在主线程
 * 同步跑 19.9 s 的 WASM 三角化，期间**所有** HTTP 请求排队。M2 把
 * `IfcSession`（解析、空间树、属性索引、几何缓存）整体搬进
 * `geometry-worker.ts` 的 `worker_threads` Worker；本文件只做两件事：
 *
 *  1. **消息转发**：`open / summary / tree / elements / properties / geometry / close`
 *     变成带 id 的请求，主线程永远不 import web-ifc；
 *  2. **二进制编码**：几何页的 chunk 在 Worker 里已是 TypedArray，主线程拿到后
 *     直接编码成 BIFC1/BIFC2（`geometry.ts`），不把渲染负担留在 Worker。
 *
 * ## 内存单例、显式会话
 *
 * 同一时刻只保留一个模型（M1 的语义不变）。打开新文件时**先解析成功再替换**：
 * 解析失败不会把用户正在看的模型弄没（Worker 端同样如此）。
 *
 * ## open 之后会发生什么
 *
 * Worker 回完 open 结果就 `setImmediate` 启动流式三角化；HTTP 层立刻可以回答
 * `/summary`、`/tree`、`/elements`，`/geometry` 会拿到"当前已缓存的那一页"
 * 并在响应里带 `pending:true`，客户端从 `offset + chunks.length` 继续拉。
 *
 * ## 错误约定
 *
 * 业务错误一律用 {@link IfcApiError}（稳定 code + 建议状态码）；
 * Worker 里的 `IfcParseError` 会以同样的 code/status 回传，`http.ts` 不需要
 * 知道错误来自哪个线程。
 */

import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'

import { IfcParseError } from '@building-in-one/bio-ifc'
import type {
  IfcDiagnostic,
  IfcElement,
  IfcGeometryStatus,
  IfcMeshChunk,
  IfcPropertySet,
  IfcSpatialNode,
  IfcSummary,
} from '@building-in-one/bio-ifc'
import { defaultIfcCacheDir } from '@building-in-one/bio-ifc-webifc/cache'

import type {
  WorkerGeometryPage,
  WorkerOpenResult,
  WorkerPropertiesResult,
  WorkerRequest,
  WorkerResponse,
  WorkerStatusResult,
} from './worker-protocol.ts'

/** 业务错误：`status` 是 HTTP 层的建议状态码，`code` 是稳定机器码。 */
export class IfcApiError extends Error {
  readonly code: string
  readonly status: number

  constructor(message: string, code: string, status: number) {
    super(message)
    this.name = 'IfcApiError'
    this.code = code
    this.status = status
  }
}

/** 打开来源（会话里保留，供摘要/诊断显示"这份模型是从哪来的"）。 */
export interface IfcOpenSource {
  readonly kind: 'path' | 'bytes'
  /** 文件路径（仅 `kind` 为 `path` 时存在）。 */
  readonly path?: string
  /** 显示名：路径打开取 basename；字节打开取调用方给的名字。 */
  readonly name?: string
  /** 输入字节数。 */
  readonly bytes: number
}

/** `POST /api/ifc/open` 的响应体（`http.ts` 再包一层 `ok`）。 */
export interface IfcOpenResult {
  readonly sessionId: string
  readonly summary: IfcSummary
  readonly diagnostics: readonly IfcDiagnostic[]
  readonly elapsedMs: number
  readonly source: IfcOpenSource
  /** 本次打开是否命中磁盘几何缓存（命中 = 没有跑 web-ifc）。 */
  readonly cacheHit: boolean
  /** 文件身份（sha256 + 大小）；缓存关闭时不返回。 */
  readonly cacheKey?: { readonly sha256: string; readonly size: number }
}

/** 摘要响应。几何/属性在后台跑，诊断会继续变多，所以每次现取快照。 */
export interface IfcSummaryPayload {
  readonly sessionId: string
  readonly summary: IfcSummary
  readonly diagnostics: readonly IfcDiagnostic[]
}

/** 分页响应（elements）。 */
export interface IfcElementsPage {
  readonly total: number
  readonly offset: number
  readonly limit: number
  readonly elements: readonly IfcElement[]
}

/**
 * 三角化统计（后台流式：`elapsedMs` 是开流到"现在/完成"的墙钟时间）。
 *
 * 保留 M1 的 `heapUsedDelta/rssBefore/rssAfter` 字段：它们是 M2 优化前后做
 * 基线对比的抓手，v1 元数据里也一直有。
 */
export interface IfcGeometryStats {
  readonly elapsedMs: number
  readonly chunkCount: number
  readonly vertexCount: number
  readonly triangleCount: number
  readonly heapUsedDelta: number
  readonly rssBefore: number
  readonly rssAfter: number
  /** 后台流是否已结束（BIFC2 的 `pending` 取反）。 */
  readonly complete: boolean
}

/** BIFC1 分页（chunk 粒度；旧客户端仍走这条）。 */
export interface IfcGeometryPage {
  readonly offset: number
  readonly limit: number
  /** 最终 chunk 总数（v1 语义：请求会等后台三角化完成）。 */
  readonly total: number
  readonly elapsedMs: number
  /** 本次请求是否等了后台三角化（旧字段含义："是否首次生成"）。 */
  readonly generated: boolean
  readonly chunks: readonly IfcMeshChunk[]
  readonly stats?: IfcGeometryStats
  readonly diagnostics: readonly IfcDiagnostic[]
}

/** BIFC2 分页（M2 新契约：不等完成，有多少给多少）。 */
export interface IfcGeometryV2Page {
  readonly offset: number
  readonly limit: number
  /** 回复时已缓存的 chunk 总数；`pending` 时这是下界。 */
  readonly total: number
  readonly pending: boolean
  readonly chunks: readonly IfcMeshChunk[]
  readonly stats?: IfcGeometryStats
  readonly elapsedMs: number
}

/** `GET /api/ifc/geometry/status` 的响应体。 */
export interface IfcGeometryStatusPayload extends IfcGeometryStatus {
  /** `!complete` 的同义字段，便于客户端直接当轮询条件。 */
  readonly pending: boolean
  /** 后台流是否正在跑。 */
  readonly streaming: boolean
}

/** 构造选项。测试/嵌入可控制日志、时钟、Worker 入口与文件上限。 */
export interface IfcViewerServiceOptions {
  /** 日志出口，缺省 `console.log`；测试里可静默或捕获。 */
  readonly log?: (message: string) => void
  /** 时钟，缺省 `performance.now`；测试可固定 elapsed。 */
  readonly now?: () => number
  /** 单文件字节上限，缺省 512 MiB；超过时直接 400，不去分配内存。 */
  readonly maxFileBytes?: number
  /**
   * 覆盖几何 Worker 的入口 URL。
   *
   * 只给测试/非常规部署用：默认按 `import.meta.url` 找同目录的
   * `geometry-worker.js`（dist）或 `geometry-worker.ts`（源码直跑）。
   */
  readonly workerUrl?: URL
  /**
   * Worker 是否把自己的时间线日志打到 stdout（缺省 true）。
   *
   * Worker 的 stdout 默认会被转发到父进程，单测里会淹没有效输出；
   * 测试传 false 即可静音（服务本身的 `log` 只影响主线程日志）。
   */
  readonly workerLog?: boolean
  /**
   * 磁盘几何缓存目录（M3-P）。
   *
   * - 省略：`${BIO_DATA_DIR:-<tmp>}/ifc-cache`；
   * - 字符串：显式目录（绝对路径，测试常用临时目录）；
   * - `false`：关闭缓存（测试/只读部署）。
   *
   * 缓存是纯优化：目录不可写、manifest 损坏、.bin 截断都只会回退冷路径。
   */
  readonly cacheDir?: string | false
}

interface MemorySnapshot {
  readonly heapUsed: number
  readonly rss: number
}

/** Worker 内会话的只读镜像（主线程本地缓存，summary/tree/elements 零 RPC）。 */
interface HostSession {
  readonly summary: IfcSummary
  readonly tree: IfcSpatialNode
  readonly elements: readonly IfcElement[]
  readonly elementByExpress: ReadonlyMap<string, IfcElement>
  readonly elementByGuid: ReadonlyMap<string, IfcElement>
  readonly diagnostics: readonly IfcDiagnostic[]
}

interface PendingRequest {
  readonly type: WorkerRequest['type']
  readonly resolve: (message: WorkerResponse) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

const DEFAULT_MAX_FILE_BYTES = 512 * 1024 * 1024
/** Worker 启动握手超时；Node + web-ifc 加载在慢机器上也要几秒。 */
const WORKER_START_TIMEOUT_MS = 30_000
/** open（含 148 MiB 文件解析）上限；实测 ~4 s，给足余量。 */
const OPEN_TIMEOUT_MS = 240_000
const PROPERTIES_TIMEOUT_MS = 120_000
const STATUS_TIMEOUT_MS = 10_000
/** BIFC2 单页：最多等 Worker 2.5 s 的"新 chunk"，再加编码时间。 */
const GEOMETRY_PAGE_TIMEOUT_MS = 30_000
/** BIFC1：旧语义要等整模型三角化完成（实测 ~20 s，给到 5 分钟）。 */
const GEOMETRY_V1_TIMEOUT_MS = 300_000

/** 去掉 id 的请求类型（泛型分发后再补 id）。 */
type RequestPayload<K extends WorkerRequest['type']> = Omit<
  Extract<WorkerRequest, { type: K }>,
  'id' | 'type'
>
type ResultOf<K extends WorkerRequest['type']> = Extract<
  WorkerResponse,
  { type: K; ok: true }
>['result']

/**
 * 一次进程内的 IFC 查看会话。
 *
 * 所有读取方法在"没有会话"时抛 `IfcApiError('no-session', 409)`，
 * 而不是返回空数组——空数组会让界面显示"0 个构件"，与"没打开文件"混淆。
 */
export class IfcViewerService {
  readonly #log: (message: string) => void
  readonly #now: () => number
  readonly #maxFileBytes: number
  readonly #workerUrl: URL | undefined
  readonly #workerLog: boolean
  /** 磁盘缓存目录；`undefined` = 关闭（见 `IfcViewerServiceOptions.cacheDir`）。 */
  readonly #cacheDir: string | undefined

  /** Worker 就在第一次 open 时才启动：没打开过 IFC 的进程不该多一个线程。 */
  #worker: Worker | undefined
  #workerReady: Promise<Worker> | undefined
  #pending = new Map<number, PendingRequest>()
  #nextRequestId = 1

  #host: HostSession | undefined
  #sessionId: string | undefined
  #source: IfcOpenSource | undefined
  /** 单调递增的打开序号：迟到完成的旧打开不能覆盖新会话。 */
  #openToken = 0
  /**
   * 打开串行队列。
   *
   * 为什么必须串行：Worker 里一次只有一个会话，两个 open 并发时后一个会在
   * 前一个的三角化中途替换会话，主线程还可能收到"先发起、后完成"的错序结果；
   * 串行化后"最后一次 open 赢"这条语义才是确定的。
   */
  #openQueue: Promise<void> = Promise.resolve()
  /** 第一次 BIFC1 全量三角化的日志只打一次。 */
  #geometryLogged = false

  constructor(options: IfcViewerServiceOptions = {}) {
    this.#log = options.log ?? ((message) => console.log(message))
    this.#now = options.now ?? (() => performance.now())
    this.#maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES
    this.#workerUrl = options.workerUrl
    this.#workerLog = options.workerLog ?? true
    this.#cacheDir =
      options.cacheDir === false
        ? undefined
        : options.cacheDir ?? defaultIfcCacheDir()
  }

  /** 当前会话 id；没有打开文件时为 undefined。 */
  get sessionId(): string | undefined {
    return this.#sessionId
  }

  /** 当前会话来源；没有打开文件时为 undefined。 */
  get source(): IfcOpenSource | undefined {
    return this.#source
  }

  /**
   * 按文件路径打开。
   *
   * 路径按进程 cwd 解析（宿主是本地应用，没有"项目根"概念）；
   * 文件不存在/不是文件/超过上限都给可操作的 400，而不是 500。
   * **文件字节由 Worker 自己读**：148 MiB 的文件不需要在主线程读一遍再拷过去。
   */
  async openPath(path: string): Promise<IfcOpenResult> {
    const text = typeof path === 'string' ? path.trim() : ''
    if (text === '') {
      throw new IfcApiError('打开 IFC 需要非空的文件路径（body.path）。', 'ifc-open-path-invalid', 400)
    }
    const absolute = resolve(text)
    let info
    try {
      info = await stat(absolute)
    } catch (error) {
      throw new IfcApiError(
        `读不到 IFC 文件「${absolute}」：${describeError(error)}。请检查路径是否存在、是否有读取权限。`,
        'file-read-failed',
        400,
      )
    }
    if (!info.isFile()) {
      throw new IfcApiError(`「${absolute}」不是文件。`, 'file-read-failed', 400)
    }
    if (info.size > this.#maxFileBytes) {
      throw new IfcApiError(
        `IFC 文件 ${formatBytes(info.size)} 超过单文件上限 ${formatBytes(this.#maxFileBytes)}；` +
          '请先在外部工具里裁剪模型，或调大插件的 maxFileBytes 配置。',
        'file-too-large',
        400,
      )
    }
    return this.#open(
      { kind: 'path', path: absolute },
      basename(absolute),
      { kind: 'path', path: absolute },
    )
  }

  /**
   * 按内存字节打开（浏览器拖拽走 `bytesBase64`，解码后到这里）。
   *
   * 字节会**复制一份**再转移给 Worker：调用方的 `Uint8Array` 不能被 detach
   * （它可能还指向 HTTP 请求的缓冲区，别处还要用）。
   */
  async openBytes(
    bytes: Uint8Array,
    name?: string,
    source?: { readonly kind: 'path' | 'bytes'; readonly path?: string },
  ): Promise<IfcOpenResult> {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
      throw new IfcApiError('IFC 输入为空：没有可解析的字节。', 'ifc-open-empty', 400)
    }
    if (bytes.byteLength > this.#maxFileBytes) {
      throw new IfcApiError(
        `IFC 输入 ${formatBytes(bytes.byteLength)} 超过单文件上限 ${formatBytes(this.#maxFileBytes)}。`,
        'file-too-large',
        400,
      )
    }
    // 复制到独立 ArrayBuffer：既不改调用方的视图，又能把它 transfer 给 Worker。
    const copy = new Uint8Array(bytes)
    return this.#open(
      { kind: 'bytes', bytes: copy.buffer, ...(name === undefined ? {} : { name }) },
      name,
      { kind: source?.kind ?? 'bytes', ...(source?.path === undefined ? {} : { path: source.path }) },
      [copy.buffer],
    )
  }

  /** 摘要 + 当前诊断快照。几何/属性诊断在 Worker 里追加，这里可能略滞后。 */
  summary(): IfcSummaryPayload {
    const host = this.requireHost()
    const sessionId = this.requireSessionId()
    return { sessionId, summary: host.summary, diagnostics: host.diagnostics }
  }

  /** 空间树（project → site → building → storey → element）。 */
  tree(): IfcSpatialNode {
    return this.requireHost().tree
  }

  /** 分页构件。 */
  elements(offset: number, limit: number): IfcElementsPage {
    const host = this.requireHost()
    return {
      total: host.elements.length,
      offset,
      limit,
      elements: slicePage(host.elements, offset, limit),
    }
  }

  /** 按 expressID 或 GUID 查构件；查不到 404。 */
  element(id: string): IfcElement {
    const host = this.requireHost()
    const key = typeof id === 'string' ? id.trim() : ''
    if (key === '') {
      throw new IfcApiError('构件 id 不能为空（expressID 或 GUID）。', 'ifc-element-id-invalid', 400)
    }
    const element = host.elementByExpress.get(key) ?? host.elementByGuid.get(key)
    if (element === undefined) {
      throw new IfcApiError(
        `找不到构件「${key}」：可以用 expressID（如 40）或 22 字符 GUID 查询。`,
        'ifc-element-not-found',
        404,
      )
    }
    return element
  }

  /**
   * 构件属性集：查不到构件 404；存在但没有属性返回空数组。
   *
   * M2 起走 Worker：属性索引在后台预建，第一次点击通常在几毫秒内返回；
   * 若索引还没建好，这个请求会等到索引完成（HTTP 线程仍然空闲）。
   * 返回值带 `elapsedMs`（本次请求在 Worker 内的耗时）与 `indexReady`。
   */
  async properties(id: string): Promise<{
    readonly element: IfcElement
    readonly propertySets: readonly IfcPropertySet[]
    readonly elapsedMs: number
    readonly indexReady: boolean
  }> {
    const element = this.element(id)
    this.requireSessionId()
    // 耗时按**主线程视角**算：包含 RPC 往返与"等后台索引"，这才是用户感知的延迟。
    const started = this.#now()
    const result: WorkerPropertiesResult = await this.#send(
      'properties',
      { elementId: element.id },
      PROPERTIES_TIMEOUT_MS,
    )
    return {
      element,
      propertySets: result.propertySets,
      elapsedMs: roundMs(this.#now() - started),
      indexReady: result.indexReady,
    }
  }

  /**
   * BIFC1 分页（旧客户端）。语义保持 M1：这次请求会**等后台三角化完成**再切片，
   * 所以 `total` 是最终总数、`generated` 表示"这次确实等了首次生成"。
   *
   * 注意：等待发生在 Worker 里（await 进度事件），HTTP 线程不阻塞。
   */
  async geometryPage(offset: number, limit: number): Promise<IfcGeometryPage> {
    this.requireSessionId()
    // 旧客户端用这个耗时判断"这次是不是等了首次三角化"，必须是主线程视角。
    const started = this.#now()
    const page: WorkerGeometryPage = await this.#send(
      'geometry',
      { offset, limit, normals: true, waitComplete: true },
      GEOMETRY_V1_TIMEOUT_MS,
    )
    if (!this.#geometryLogged && page.complete) {
      this.#geometryLogged = true
      const stats = page.stats
      this.#log(
        `[bio-plugin-ifc] 后台三角化完成（BIFC1 请求触发读取）：chunk=${page.cached}，` +
          (stats === undefined
            ? '统计不可用'
            : `顶点=${stats.vertexCount}，三角形=${stats.triangleCount}，耗时=${stats.elapsedMs}ms，` +
              `堆增量=${formatDelta(stats.heapUsedDelta)}，RSS=${formatBytes(stats.rssBefore)}→${formatBytes(stats.rssAfter)}`),
      )
    }
    return {
      offset,
      limit,
      total: page.cached,
      elapsedMs: roundMs(this.#now() - started),
      generated: page.waited,
      chunks: page.chunks,
      ...(page.stats === undefined ? {} : { stats: page.stats }),
      diagnostics: page.diagnostics,
    }
  }

  /**
   * BIFC2 分页（M2 新契约）：不等完成，当前缓存有多少给多少。
   *
   * Worker 端最多等 2.5 s 的"新 chunk"（`GEOMETRY_PAGE_WAIT_MS`），因此第一页
   * 在后台开流后很快返回，后续页按客户端节奏翻。
   */
  async geometryPageV2(
    offset: number,
    limit: number,
    options: { readonly normals: boolean },
  ): Promise<IfcGeometryV2Page> {
    this.requireSessionId()
    // 响应头 x-bio-ifc-elapsed-ms 用**主线程视角**：客户端关心的是一次 HTTP 请求
    // 实际等了多久，而不是 Worker 内部处理了多久。
    const started = this.#now()
    const page: WorkerGeometryPage = await this.#send(
      'geometry',
      { offset, limit, normals: options.normals, waitComplete: false },
      GEOMETRY_PAGE_TIMEOUT_MS,
    )
    return {
      offset,
      limit,
      total: page.cached,
      pending: !page.complete,
      chunks: page.chunks,
      ...(page.stats === undefined ? {} : { stats: page.stats }),
      elapsedMs: roundMs(this.#now() - started),
    }
  }

  /** 几何缓存进度（不会触发三角化）。 */
  async geometryStatus(): Promise<IfcGeometryStatusPayload> {
    this.requireSessionId()
    const result: WorkerStatusResult = await this.#send('status', {}, STATUS_TIMEOUT_MS)
    // Worker 的 diagnostics 比主线程镜像新：顺手更新，/summary 能看到几何诊断。
    if (this.#host !== undefined && result.diagnostics !== this.#host.diagnostics) {
      this.#host = { ...this.#host, diagnostics: result.diagnostics }
    }
    return {
      ready: result.status.ready,
      cached: result.status.cached,
      complete: result.status.complete,
      ...(result.status.stats === undefined ? {} : { stats: result.status.stats }),
      pending: result.pending,
      streaming: result.streaming,
    }
  }

  /**
   * 关闭当前会话；重复调用无副作用。
   *
   * 直接终止 Worker：WASM 模型与几何缓存在线程内存里，terminate 是唯一能
   * 立刻把它们还给系统的办法（下一次 open 会重新起线程，约 300 ms）。
   * 同时让在途的打开请求失效：用户已经关掉了，迟到的解析结果不能重新装上。
   */
  close(): { readonly closed: boolean } {
    const had = this.#host !== undefined
    this.#openToken += 1
    this.#host = undefined
    this.#sessionId = undefined
    this.#source = undefined
    this.#geometryLogged = false
    const worker = this.#worker
    this.#worker = undefined
    this.#workerReady = undefined
    if (worker !== undefined) {
      this.#failAll(new IfcApiError('IFC 会话已关闭。', 'session-closed', 409))
      // terminate 是异步的，关闭语义"尽力而为"：不让调用方等线程退出。
      void worker.terminate().catch(() => {})
    }
    if (had) this.#log('[bio-plugin-ifc] 关闭 IFC 会话（Worker 终止）。')
    return { closed: had }
  }

  /** 插件卸载时释放 Worker；与 `close()` 同义。 */
  dispose(): void {
    this.close()
  }

  // ── 打开流程 ──────────────────────────────────────────────────────

  /** 打开请求排队入口：取号（token）+ 串行执行。 */
  async #open(
    source: Extract<WorkerRequest, { type: 'open' }>['source'],
    name: string | undefined,
    openSource: { readonly kind: 'path' | 'bytes'; readonly path?: string },
    transfer?: readonly ArrayBuffer[],
  ): Promise<IfcOpenResult> {
    // token 在**调用时刻**取，而不是真正开始的时刻：排队期间用户点了关闭，
    // 排队的打开也应该作废，而不是关闭之后又悄悄装上一个模型。
    const token = ++this.#openToken
    const waitFor = this.#openQueue
    let release: () => void = () => {}
    this.#openQueue = new Promise<void>((resolve) => {
      release = resolve
    })
    try {
      await waitFor
      return await this.#openNow(token, source, name, openSource, transfer)
    } finally {
      release()
    }
  }

  async #openNow(
    token: number,
    source: Extract<WorkerRequest, { type: 'open' }>['source'],
    name: string | undefined,
    openSource: { readonly kind: 'path' | 'bytes'; readonly path?: string },
    transfer?: readonly ArrayBuffer[],
  ): Promise<IfcOpenResult> {
    const started = this.#now()
    let result: WorkerOpenResult
    try {
      result = await this.#send('open', { source }, OPEN_TIMEOUT_MS, transfer)
    } catch (error) {
      // 解析失败：保留旧会话（用户可能正看着上一份模型）。
      throw toPublicError(error)
    }

    // 等待期间用户点了关闭 / 又发起了一次更新、但已排到队首的打开：这份结果不能装上。
    // 注意这里**不要**给 Worker 发 close：串行队列保证 Worker 的会话随下一次
    // open 被替换，而关闭流程已经直接 terminate 了线程。
    if (token !== this.#openToken) {
      throw new IfcApiError('这次打开已被更新的打开/关闭请求取代。', 'open-superseded', 409)
    }

    const elapsedMs = roundMs(this.#now() - started)
    const sessionId = `ifc-${randomUUID()}`
    const trimmedName = name?.trim()
    const nextSource: IfcOpenSource = {
      kind: openSource.kind,
      ...(openSource.path === undefined ? {} : { path: openSource.path }),
      ...(trimmedName === undefined || trimmedName === '' ? {} : { name: trimmedName }),
      bytes: result.sourceBytes,
    }

    const byExpress = new Map<string, IfcElement>()
    const byGuid = new Map<string, IfcElement>()
    for (const element of result.elements) {
      byExpress.set(element.id, element)
      if (element.guid !== undefined) byGuid.set(element.guid, element)
    }
    this.#host = {
      summary: result.summary,
      tree: result.tree,
      elements: result.elements,
      elementByExpress: byExpress,
      elementByGuid: byGuid,
      diagnostics: result.diagnostics,
    }
    this.#sessionId = sessionId
    this.#source = nextSource
    this.#geometryLogged = false

    this.#log(
      `[bio-plugin-ifc] 打开 IFC：${describeSource(nextSource)}，` +
        `schema=${result.summary.schema}，楼层=${result.summary.storeys.length}，构件=${result.summary.elementCount}，` +
        `主线程总耗时=${elapsedMs}ms（Worker 内准备=${result.parseMs}ms，` +
        `${result.cacheHit ? '磁盘缓存命中' : '缓存未命中'}），` +
        `RSS=${formatBytes(this.memory().rss)}`,
    )
    return {
      sessionId,
      summary: result.summary,
      diagnostics: result.diagnostics,
      elapsedMs,
      source: nextSource,
      cacheHit: result.cacheHit,
      ...(result.cacheKey === undefined ? {} : { cacheKey: result.cacheKey }),
    }
  }

  // ── Worker 生命周期 ───────────────────────────────────────────────

  /** 主线程 RSS（Worker 的内存不在这个数字里，日志里分开报）。 */
  private memory(): MemorySnapshot {
    const usage = process.memoryUsage()
    return { heapUsed: usage.heapUsed, rss: usage.rss }
  }

  /** 默认入口：dist 里是 `.js`，`node --test` 直接跑源码时是 `.ts`。 */
  #resolveWorkerUrl(): URL {
    if (this.#workerUrl !== undefined) return this.#workerUrl
    for (const candidate of ['geometry-worker.js', 'geometry-worker.ts']) {
      const url = new URL(candidate, import.meta.url)
      if (existsSync(fileURLToPath(url))) return url
    }
    throw new IfcApiError(
      '找不到几何 Worker 入口（geometry-worker.js/.ts）；构建产物不完整。',
      'ifc-worker-missing',
      500,
    )
  }

  /** 懒启动 Worker，并等它的 `ready` 握手（避免首条消息在监听器挂上之前丢失）。 */
  #ensureWorker(): Promise<Worker> {
    if (this.#worker !== undefined) return Promise.resolve(this.#worker)
    if (this.#workerReady !== undefined) return this.#workerReady

    this.#workerReady = new Promise<Worker>((resolveReady, rejectReady) => {
      let worker: Worker
      try {
        worker = new Worker(this.#resolveWorkerUrl(), {
          name: 'bio-ifc-geometry',
          // Worker 自己的日志开关与缓存目录走 workerData：主线程的 log 回调看不到
          // Worker 的 stdout/文件系统配置，缓存读写又必须发生在 Worker 里。
          workerData: { log: this.#workerLog, cacheDir: this.#cacheDir ?? false },
        })
      } catch (error) {
        rejectReady(
          new IfcApiError(
            `IFC Worker 启动失败：${describeError(error)}`,
            'ifc-worker-start-failed',
            500,
          ),
        )
        return
      }

      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        this.#worker = undefined
        this.#workerReady = undefined
        void worker.terminate().catch(() => {})
        rejectReady(
          new IfcApiError(
            `IFC Worker 在 ${WORKER_START_TIMEOUT_MS} ms 内没有完成初始化。`,
            'ifc-worker-timeout',
            504,
          ),
        )
      }, WORKER_START_TIMEOUT_MS)

      const failStart = (error: IfcApiError): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.#worker = undefined
        this.#workerReady = undefined
        rejectReady(error)
      }

      worker.on('message', (message: WorkerResponse) => {
        if (message.type === 'ready') {
          if (settled) return
          settled = true
          clearTimeout(timer)
          this.#worker = worker
          resolveReady(worker)
          return
        }
        this.#onResponse(message)
      })
      worker.on('error', (error) => {
        // Worker 崩了：在途请求全部失败，会话镜像也失效（线程里的模型随线程消失）。
        failStart(
          new IfcApiError(`IFC Worker 异常：${describeError(error)}`, 'ifc-worker-crashed', 500),
        )
        if (this.#worker === worker) {
          this.#worker = undefined
          this.#workerReady = undefined
          this.#failAll(
            new IfcApiError(`IFC Worker 异常：${describeError(error)}`, 'ifc-worker-crashed', 500),
          )
          this.#forgetSession()
        }
      })
      worker.on('exit', (code) => {
        failStart(
          new IfcApiError(
            `IFC Worker 在初始化前退出（exit code ${code}）。`,
            'ifc-worker-crashed',
            500,
          ),
        )
        if (this.#worker !== worker) return
        this.#worker = undefined
        this.#workerReady = undefined
        this.#failAll(
          new IfcApiError(
            `IFC Worker 意外退出（exit code ${code}），会话已丢失；请重新打开文件。`,
            'ifc-worker-crashed',
            500,
          ),
        )
        this.#forgetSession()
      })
    })
    return this.#workerReady
  }

  /** 会话随线程消失：主线程镜像必须一起清掉，否则读接口会返回"幽灵模型"。 */
  #forgetSession(): void {
    this.#openToken += 1
    this.#host = undefined
    this.#sessionId = undefined
    this.#source = undefined
    this.#geometryLogged = false
  }

  #failAll(error: IfcApiError): void {
    for (const pending of [...this.#pending.values()]) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.#pending.clear()
  }

  #onResponse(message: WorkerResponse): void {
    if (message.type === 'ready') return
    const pending = this.#pending.get(message.id)
    if (pending === undefined) return
    this.#pending.delete(message.id)
    clearTimeout(pending.timer)
    if (pending.type !== message.type) {
      pending.reject(
        new IfcApiError(
          `IFC Worker 响应类型不匹配：请求 ${pending.type}，响应 ${message.type}。`,
          'ifc-worker-protocol',
          500,
        ),
      )
      return
    }
    pending.resolve(message)
  }

  /** 发一条请求并等对应 id 的响应；超时按 `ifc-worker-timeout` 504 处理。 */
  async #send<K extends WorkerRequest['type']>(
    type: K,
    payload: RequestPayload<K>,
    timeoutMs: number,
    transfer?: readonly ArrayBuffer[],
  ): Promise<ResultOf<K>> {
    const worker = await this.#ensureWorker()
    const id = this.#nextRequestId++
    const message = { id, type, ...payload } as unknown as Extract<WorkerRequest, { type: K }>
    const response = await new Promise<WorkerResponse>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        rejectPromise(
          new IfcApiError(
            `IFC Worker 在 ${timeoutMs} ms 内没有回应（${type}）。`,
            'ifc-worker-timeout',
            504,
          ),
        )
      }, timeoutMs)
      this.#pending.set(id, { type, resolve: resolvePromise, reject: rejectPromise, timer })
      worker.postMessage(message, transfer === undefined ? [] : [...transfer])
    })
    if (response.type === 'ready') {
      // 握手消息不应该路由到请求：协议实现有 bug，明确报出来而不是静默挂起。
      throw new IfcApiError(
        'IFC Worker 的握手消息出现在请求上下文里。',
        'ifc-worker-protocol',
        500,
      )
    }
    if (response.ok !== true) {
      throw new IfcApiError(response.error.message, response.error.code, response.error.status)
    }
    return response.result as ResultOf<K>
  }

  private requireHost(): HostSession {
    if (this.#host === undefined) {
      throw new IfcApiError(
        '当前没有打开的 IFC 文件；请先 POST /api/ifc/open（body.path 或 body.bytesBase64）。',
        'no-session',
        409,
      )
    }
    return this.#host
  }

  private requireSessionId(): string {
    if (this.#sessionId === undefined) {
      throw new IfcApiError('当前没有打开的 IFC 文件。', 'no-session', 409)
    }
    return this.#sessionId
  }
}

/** 解析器/Worker 错误原样透传；其它错误包成 500 可诊断错误。 */
function toPublicError(error: unknown): unknown {
  if (error instanceof IfcParseError || error instanceof IfcApiError) return error
  return new IfcApiError(`IFC 解析/读取失败：${describeError(error)}`, 'ifc-internal', 500)
}

function describeSource(source: IfcOpenSource | undefined): string {
  if (source === undefined) return '未知来源'
  const label = source.name ?? source.path ?? '内联字节'
  return `${source.kind === 'path' ? 'path' : 'bytes'}=${label}（${formatBytes(source.bytes)}）`
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function roundMs(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0
  return Math.round(value * 100) / 100
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0 B'
  if (value < 1024) return `${Math.round(value)} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}

function formatDelta(value: number): string {
  const sign = value >= 0 ? '+' : '-'
  return `${sign}${formatBytes(Math.abs(value))}`
}

/** 与契约的 paginate 同语义（越界返回空数组，不抛）。 */
function slicePage<T>(items: readonly T[], offset: number, limit: number): readonly T[] {
  const start = Number.isFinite(offset) ? Math.max(0, Math.trunc(offset)) : 0
  if (!Number.isFinite(limit)) return items.slice(start)
  return items.slice(start, start + Math.max(0, Math.trunc(limit)))
}
