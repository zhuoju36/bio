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

import { resolveGeometryWorkers } from './geometry-workers.ts'
import type { GeometryWorkerPlan } from './geometry-workers.ts'
import type { PartitionReport } from './merged-geometry.ts'
import type {
  AuxWorkerData,
  AuxWorkerResponse,
  PartitionChunk,
  WorkerGeometryPage,
  WorkerOpenResult,
  WorkerOpenSource,
  WorkerPropertyCatalogEntry,
  WorkerPropertyCatalogResult,
  WorkerPropertiesResult,
  WorkerPropertyValueEntry,
  WorkerPropertyValuesResult,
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
  /**
   * 实际参与三角化的几何 Worker 数（M3-L）。0 = 命中缓存（没有三角化）；
   * 1 = 单 Worker（与 M2 行为一致）；>1 = 主 Worker + 辅助 Worker。
   */
  readonly geometryWorkers: number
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

/** `GET /api/ifc/property-catalog` 的属性目录条目（不含逐构件属性）。 */
export interface IfcPropertyCatalogPayload {
  readonly entries: readonly WorkerPropertyCatalogEntry[]
  readonly totalElements: number
  readonly elapsedMs: number
  readonly indexReady: boolean
}

/** `GET /api/ifc/property-values` 的一页（单属性逐构件原始值）。 */
export interface IfcPropertyValuesPayload {
  readonly total: number
  readonly offset: number
  readonly limit: number
  readonly entries: readonly WorkerPropertyValueEntry[]
  readonly elapsedMs: number
  readonly indexReady: boolean
}

/**
 * 按属性着色读取属性值的分页默认/上限。
 *
 * 上限同时是 Worker 的硬钳制；客户端每次只取一页，按属性扫描大模型时不会
 * 把整模型属性一次性拉进浏览器，也不会产生上万次逐构件请求。
 */
export const IFC_PROPERTY_VALUES_DEFAULT_LIMIT = 500
export const IFC_PROPERTY_VALUES_MAX_LIMIT = 1_000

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
  /** 按楼层过滤时的规范化值：省略 = 全量，`''` = 无楼层，其它 = storeyId。 */
  readonly storey?: string
  /** 最终 chunk 总数（v1 语义：请求会等后台三角化完成）。 */
  readonly total: number
  readonly elapsedMs: number
  /** 本次请求是否等了后台三角化（旧字段含义："是否首次生成"）。 */
  readonly generated: boolean
  readonly chunks: readonly IfcMeshChunk[]
  readonly stats?: IfcGeometryStats
  readonly diagnostics: readonly IfcDiagnostic[]
  /** 分区进度/耗时快照（M3-L；单 Worker 时省略）。 */
  readonly partitions?: PartitionReport
}

/** BIFC2 分页（M2 新契约：不等完成，有多少给多少）。 */
export interface IfcGeometryV2Page {
  readonly offset: number
  readonly limit: number
  /** 按楼层过滤时的规范化值：省略 = 全量，`''` = 无楼层，其它 = storeyId。 */
  readonly storey?: string
  /** 回复时已缓存的 chunk 总数；`pending` 时这是下界。 */
  readonly total: number
  readonly pending: boolean
  readonly chunks: readonly IfcMeshChunk[]
  readonly stats?: IfcGeometryStats
  readonly elapsedMs: number
  /** 分区进度/耗时快照（M3-L；单 Worker 时省略）。 */
  readonly partitions?: PartitionReport
}

/** `GET /api/ifc/geometry/status` 的响应体。 */
export interface IfcGeometryStatusPayload extends IfcGeometryStatus {
  /** `!complete` 的同义字段，便于客户端直接当轮询条件。 */
  readonly pending: boolean
  /** 后台流是否正在跑。 */
  readonly streaming: boolean
  /** 实际参与三角化的几何 Worker 数（M3-L；命中缓存为 0）。 */
  readonly geometryWorkers: number
  /** 分区进度/耗时快照（M3-L；单 Worker 时省略）。 */
  readonly partitions?: PartitionReport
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
   * 覆盖"可用内存"探测（字节），缺省读 `/proc/meminfo` 后回退 `os.freemem()`。
   *
   * 存在意义有两个：① 测试要能确定性地验证 `memory-cap` 分支，不受 runner
   * 内存影响（macOS 的 freemem 会把 4 个 worker 降到 1）；② 容器里读不到
   * `/proc/meminfo` 时由部署方显式声明预算。
   */
  readonly availableMemoryBytes?: number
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
  /**
   * 几何 Worker 数（M3-L）；缺省自适应（见 `geometry-workers.ts`）。
   *
   * - 省略：按文件大小 + 核数 + 可用内存自适应（50 MiB 以下恒为 1，上限 4）；
   * - `0` / `1`：强制单 Worker（与 M2 行为完全一致，不起任何辅助 Worker）；
   * - `n > 1`：`min(n, 4)`（实测 N=6 比 N=4 更慢），内存不足时仍会自动降级。
   */
  readonly geometryWorkers?: number
  /**
   * 覆盖辅助 Worker 的入口 URL（只给测试/非常规部署用）。
   *
   * 默认按 `import.meta.url` 找同目录的 `partition-worker.js`（dist）或
   * `partition-worker.ts`（源码直跑）。
   */
  readonly auxWorkerUrl?: URL
  /**
   * 辅助 Worker 多久没有任何消息就算"卡死"（毫秒，缺省 120 s）。
   *
   * 卡死/崩溃的分区会由主 Worker 单独补做（保证最终完整），不会让整次打开失败。
   * 单测把它调到几百毫秒来验证补做路径。
   */
  readonly partitionStallTimeoutMs?: number
  /**
   * 仅测试用：让辅助 Worker 交付 N 个 chunk 后崩溃，用来验证回退补做。
   * 生产路径不要设置。
   */
  readonly auxFaultInjection?: { readonly crashAfterChunks?: number }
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

/** 一个辅助 Worker 的句柄（一个分区一个）。 */
interface AuxHandle {
  readonly index: number
  readonly epoch: number
  readonly worker: Worker
  /** `running` = 还在交付；`done` = 已收到 done；`abandoned` = 已判定崩溃/超时。 */
  state: 'running' | 'done' | 'abandoned'
  stallTimer: ReturnType<typeof setTimeout> | undefined
  /** 已转发给主 Worker 的 chunk 数（日志/诊断用）。 */
  forwarded: number
}

/** 分区通道上待转发给主 Worker 的消息（open 结果回来之前先攒着）。 */
interface QueuedPartitionMessage {
  readonly message:
    | Extract<WorkerRequest, { type: 'partition-chunks' }>
    | Extract<WorkerRequest, { type: 'partition-done' }>
  readonly transfer: readonly ArrayBuffer[]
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
/**
 * 辅助 Worker 的默认"卡死"阈值。
 *
 * 为什么是 120 s：解析阶段（3.6 s）辅助 Worker 是一条消息都不发的；三角化阶段
 * 每 ≤64 个 chunk 就发一批。单个病态构件（巨大的布尔运算）可能让某一批卡十几
 * 秒，但 120 s 足够宽——它的代价只是"真的卡死时晚 2 分钟才开始补做"。
 */
const PARTITION_STALL_TIMEOUT_MS = 120_000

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
  /** 几何 Worker 数配置；`undefined` = 自适应。 */
  readonly #geometryWorkers: number | undefined
  readonly #availableMemoryBytes: number | undefined
  readonly #auxWorkerUrl: URL | undefined
  readonly #partitionStallTimeoutMs: number
  readonly #auxFaultInjection: { readonly crashAfterChunks?: number } | undefined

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

  // ── M3-L：分区辅助 Worker ──────────────────────────────────────────
  /** 本次打开的 epoch（分区消息靠它对齐；每次 open +1）。 */
  #openEpoch = 0
  /** 当前打开的分区计划；没有分区时为 undefined。 */
  #auxPlan:
    | { readonly epoch: number; readonly total: number; readonly source: WorkerOpenSource }
    | undefined
  /** 辅助 Worker 句柄（key = 分区序号）。 */
  readonly #aux = new Map<number, AuxHandle>()
  /** open 结果回来之前收到的分区消息；结果确认 `partitioned` 后按序转发。 */
  #auxQueue: QueuedPartitionMessage[] = []
  /** 分区通道是否已经可以转发（open 结果已确认分区模式）。 */
  #auxForwarding = false
  /** open 结果回来之前就要补做的分区；结果确认后按序发出。 */
  #auxFallbackQueue: { readonly index: number; readonly epoch: number; readonly reason: string }[] = []
  /** 最近一次打开实际用的几何 Worker 数（0 = 命中缓存）。 */
  #geometryWorkersUsed = 0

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
    this.#geometryWorkers = options.geometryWorkers
    this.#availableMemoryBytes = options.availableMemoryBytes
    this.#auxWorkerUrl = options.auxWorkerUrl
    this.#partitionStallTimeoutMs = options.partitionStallTimeoutMs ?? PARTITION_STALL_TIMEOUT_MS
    this.#auxFaultInjection = options.auxFaultInjection
  }

  /** 当前会话 id；没有打开文件时为 undefined。 */
  get sessionId(): string | undefined {
    return this.#sessionId
  }

  /** 最近一次打开实际参与三角化的几何 Worker 数（0 = 命中缓存 / 还没打开）。 */
  get geometryWorkers(): number {
    return this.#geometryWorkersUsed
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
    // 取号必须在**任何 await 之前**：见 #beginOpen 的注释。`stat` 是异步的，
    // 若把取号推迟到它之后，两个并发 openPath 的先后就由 stat 的完成顺序决定。
    const token = this.#beginOpen()
    try {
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
      // 只返回 #open 的 promise，**不 await**：打开本身失败（解析错误等）属于
      // "已经入队"的失败，由调用方收到，不能在这里被当成校验失败去还号。
      return this.#open(
        token,
        { kind: 'path', path: absolute },
        basename(absolute),
        { kind: 'path', path: absolute },
        undefined,
        this.#plan(info.size),
      )
    } catch (error) {
      this.#abandonOpen(token)
      throw error
    }
  }

  /**
   * 按内存字节打开（浏览器拖拽走 `bytesBase64`，解码后到这里）。
   *
   * 字节会**复制一份**再转移给 Worker：调用方的 `Uint8Array` 不能被 detach
   * （它可能还指向 HTTP 请求的缓冲区，别处还要用）。
   *
   * M3-L：分区时辅助 Worker 也要拿到字节，而转移给主 Worker 的那份会被
   * detach，所以这里给主 Worker 的是**再复制一份**，原始副本留给辅助 Worker
   * 各自 `slice`（只在缓存未命中时才会真的复制）。
   */
  async openBytes(
    bytes: Uint8Array,
    name?: string,
    source?: { readonly kind: 'path' | 'bytes'; readonly path?: string },
  ): Promise<IfcOpenResult> {
    // 同 openPath：取号在调用时刻，先于任何校验/复制。
    const token = this.#beginOpen()
    try {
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
      const plan = this.#plan(copy.byteLength)
      const partitioned = plan.workers > 1
      const workerBuffer = partitioned ? copy.buffer.slice(0) : copy.buffer
      // 同 openPath：只返回 promise，不 await（打开失败不属于"校验失败"）。
      return this.#open(
        token,
        { kind: 'bytes', bytes: workerBuffer, ...(name === undefined ? {} : { name }) },
        name,
        { kind: source?.kind ?? 'bytes', ...(source?.path === undefined ? {} : { path: source.path }) },
        [workerBuffer],
        plan,
        partitioned ? { kind: 'bytes', bytes: copy.buffer, ...(name === undefined ? {} : { name }) } : undefined,
      )
    } catch (error) {
      this.#abandonOpen(token)
      throw error
    }
  }

  /** 按文件大小/核数/可用内存决定几何 Worker 数（见 `geometry-workers.ts`）。 */
  #plan(bytes: number): GeometryWorkerPlan {
    return resolveGeometryWorkers({
      bytes,
      configured: this.#geometryWorkers,
      ...(this.#availableMemoryBytes === undefined
        ? {}
        : { availableBytes: this.#availableMemoryBytes }),
    })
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
   * 属性目录：全模型不同的 `(属性集, 属性名)` 及覆盖构件数。
   *
   * 只返回聚合目录（不含逐构件属性值），供"按属性着色"的属性选择器使用；
   * 扫描与聚合都在 Worker 内完成，不占 HTTP/浏览器主线程。
   */
  async propertyCatalog(): Promise<IfcPropertyCatalogPayload> {
    this.requireSessionId()
    const started = this.#now()
    const result: WorkerPropertyCatalogResult = await this.#send(
      'property-catalog',
      {},
      PROPERTIES_TIMEOUT_MS,
    )
    return {
      entries: result.entries,
      totalElements: result.totalElements,
      elapsedMs: roundMs(this.#now() - started),
      indexReady: result.indexReady,
    }
  }

  /**
   * 属性值分页：每个构件在该 `(属性集, 属性名)` 下的所有原始值。
   *
   * 上限 `IFC_PROPERTY_VALUES_MAX_LIMIT` 是硬约束（Worker 也会再钳一次），
   * 客户端按页顺序读取即可（见 `bio-plugin-bim` 的按属性着色）。
   */
  async propertyValues(options: {
    readonly propertySet: string
    readonly propertyName: string
    readonly offset: number
    readonly limit: number
  }): Promise<IfcPropertyValuesPayload> {
    this.requireSessionId()
    const propertySet = typeof options?.propertySet === 'string' ? options.propertySet : ''
    const propertyName = typeof options?.propertyName === 'string' ? options.propertyName : ''
    if (propertySet.trim() === '' || propertyName.trim() === '') {
      throw new IfcApiError(
        '按属性读取需要非空的 propertySet 与 propertyName。',
        'ifc-query-invalid',
        400,
      )
    }
    const offset = options.offset
    const limit = options.limit
    if (!Number.isInteger(offset) || offset < 0) {
      throw new IfcApiError(
        `property-values offset 必须是非负整数，实际 ${JSON.stringify(offset)}。`,
        'ifc-query-invalid',
        400,
      )
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > IFC_PROPERTY_VALUES_MAX_LIMIT) {
      throw new IfcApiError(
        `property-values limit 必须是 1..${IFC_PROPERTY_VALUES_MAX_LIMIT} 的整数，实际 ${JSON.stringify(limit)}。`,
        'ifc-query-invalid',
        400,
      )
    }
    const started = this.#now()
    const result: WorkerPropertyValuesResult = await this.#send(
      'property-values',
      { propertySet, propertyName, offset, limit },
      PROPERTIES_TIMEOUT_MS,
    )
    return {
      total: result.total,
      offset: result.offset,
      limit: result.limit,
      entries: result.entries,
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
  async geometryPage(
    offset: number,
    limit: number,
    options: { readonly storey?: string } = {},
  ): Promise<IfcGeometryPage> {
    this.requireSessionId()
    // 旧客户端用这个耗时判断"这次是不是等了首次三角化"，必须是主线程视角。
    const started = this.#now()
    const page: WorkerGeometryPage = await this.#send(
      'geometry',
      {
        offset,
        limit,
        normals: true,
        waitComplete: true,
        ...(options.storey === undefined ? {} : { storey: options.storey }),
      },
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
      ...(options.storey === undefined ? {} : { storey: options.storey }),
      total: page.cached,
      elapsedMs: roundMs(this.#now() - started),
      generated: page.waited,
      chunks: page.chunks,
      ...(page.stats === undefined ? {} : { stats: page.stats }),
      diagnostics: page.diagnostics,
      ...(page.partitions === undefined ? {} : { partitions: page.partitions }),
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
    options: { readonly normals: boolean; readonly storey?: string },
  ): Promise<IfcGeometryV2Page> {
    this.requireSessionId()
    // 响应头 x-bio-ifc-elapsed-ms 用**主线程视角**：客户端关心的是一次 HTTP 请求
    // 实际等了多久，而不是 Worker 内部处理了多久。
    const started = this.#now()
    const page: WorkerGeometryPage = await this.#send(
      'geometry',
      {
        offset,
        limit,
        normals: options.normals,
        waitComplete: false,
        ...(options.storey === undefined ? {} : { storey: options.storey }),
      },
      GEOMETRY_PAGE_TIMEOUT_MS,
    )
    return {
      offset,
      limit,
      ...(options.storey === undefined ? {} : { storey: options.storey }),
      total: page.cached,
      pending: !page.complete,
      chunks: page.chunks,
      ...(page.stats === undefined ? {} : { stats: page.stats }),
      elapsedMs: roundMs(this.#now() - started),
      ...(page.partitions === undefined ? {} : { partitions: page.partitions }),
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
      geometryWorkers: this.#geometryWorkersUsed,
      ...(result.partitions === undefined ? {} : { partitions: result.partitions }),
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
    this.#geometryWorkersUsed = 0
    // 辅助 Worker 也必须停：它们各自持有一份 WASM 堆（~600 MB）。
    this.#terminateAux('关闭会话')
    this.#auxPlan = undefined
    this.#auxQueue = []
    this.#auxFallbackQueue = []
    this.#auxForwarding = false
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

  /**
   * 取一个打开序号（token）：**同步**，在公开入口的最开头调用。
   *
   * 为什么不能在 `#open` 里取（旧实现）：`openPath` 要先 `await stat()` 做校验，
   * 取号被推到 I/O 回来之后，于是两个并发 openPath 的先后由 **stat 完成顺序**
   * 决定而不是调用顺序；高负载下会随机反转，先发起的那个反而拿到更大的号，
   * "最后一次 open 赢"失效（worker.test.ts 的并发 open 曾因此偶发失败）。
   * 取号与调用同步后，序号顺序 == 调用顺序，与 I/O / 线程调度无关。
   */
  #beginOpen(): number {
    return ++this.#openToken
  }

  /**
   * 释放一个已取但**从未入队**的序号（校验失败）。
   *
   * 只有当前序号仍是我们取到的那个时才回退：期间若有更新的 open / close 取过号，
   * 说明取代关系已经由它们建立，不能把它们的号改掉。回退保持了旧语义——
   * 一个无效请求不会把并发进行中的有效打开判成"被取代"。
   */
  #abandonOpen(token: number): void {
    if (this.#openToken === token) this.#openToken = token - 1
  }

  /** 打开请求排队入口：token 已由公开入口在调用时刻取好，这里只负责串行执行。 */
  async #open(
    token: number,
    source: Extract<WorkerRequest, { type: 'open' }>['source'],
    name: string | undefined,
    openSource: { readonly kind: 'path' | 'bytes'; readonly path?: string },
    transfer?: readonly ArrayBuffer[],
    plan?: GeometryWorkerPlan,
    auxSource?: WorkerOpenSource,
  ): Promise<IfcOpenResult> {
    const waitFor = this.#openQueue
    let release: () => void = () => {}
    this.#openQueue = new Promise<void>((resolve) => {
      release = resolve
    })
    try {
      await waitFor
      return await this.#openNow(token, source, name, openSource, transfer, plan, auxSource)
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
    plan?: GeometryWorkerPlan,
    auxSource?: WorkerOpenSource,
  ): Promise<IfcOpenResult> {
    // 排队期间已被更新的 open / close 取代：结果反正装不上，不必再起 Worker
    // 解析一份马上就要丢掉的文件。最后一道检查在 open 响应回来之后（见下）。
    if (token !== this.#openToken) {
      throw new IfcApiError('这次打开已被更新的打开/关闭请求取代。', 'open-superseded', 409)
    }
    const started = this.#now()
    // 上一次打开的辅助 Worker 必须先停：它们的 chunk 带旧 epoch，主 Worker 会
    // 丢弃，但让它们继续跑只会白占 CPU 和 ~600 MB 内存。
    this.#terminateAux('新的打开')
    const epoch = ++this.#openEpoch
    const workers = plan?.workers ?? 1
    this.#auxPlan =
      workers > 1 ? { epoch, total: workers, source: auxSource ?? source } : undefined
    this.#auxForwarding = false
    this.#auxQueue = []
    this.#auxFallbackQueue = []
    this.#geometryWorkersUsed = 0

    let result: WorkerOpenResult
    try {
      result = await this.#send(
        'open',
        { source, partitions: workers, epoch },
        OPEN_TIMEOUT_MS,
        transfer,
      )
    } catch (error) {
      // 解析失败：保留旧会话（用户可能正看着上一份模型），并停掉这次起的辅助 Worker。
      this.#terminateAux('打开失败')
      this.#auxPlan = undefined
      this.#auxQueue = []
      this.#auxFallbackQueue = []
      throw toPublicError(error)
    }

    // 等待期间用户点了关闭 / 又发起了一次更新、但已排到队首的打开：这份结果不能装上。
    // 注意这里**不要**给 Worker 发 close：串行队列保证 Worker 的会话随下一次
    // open 被替换，而关闭流程已经直接 terminate 了线程。
    if (token !== this.#openToken) {
      this.#terminateAux('打开被取代')
      this.#auxPlan = undefined
      this.#auxQueue = []
      this.#auxFallbackQueue = []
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
    this.#geometryWorkersUsed = result.geometryWorkers

    // 分区通道现在可以放行了：主 Worker 已经装好合并会话（`partitioned`），
    // 或者它放弃了分区（辅助 Worker 白跑，停掉）。
    if (result.partitioned && this.#auxPlan?.epoch === epoch) {
      this.#auxForwarding = true
      this.#flushAuxQueue()
      this.#flushAuxFallbacks()
    } else {
      this.#terminateAux('主 Worker 未启用分区')
      this.#auxPlan = undefined
      this.#auxQueue = []
      this.#auxFallbackQueue = []
    }

    this.#log(
      `[bio-plugin-ifc] 打开 IFC：${describeSource(nextSource)}，` +
        `schema=${result.summary.schema}，楼层=${result.summary.storeys.length}，构件=${result.summary.elementCount}，` +
        `主线程总耗时=${elapsedMs}ms（Worker 内准备=${result.parseMs}ms，` +
        `${result.cacheHit ? '磁盘缓存命中' : '缓存未命中'}），` +
        `几何 Worker=${result.geometryWorkers}${describePlan(plan)}，` +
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
      geometryWorkers: result.geometryWorkers,
    }
  }

  // ── 辅助 Worker（M3-L）──────────────────────────────────────────────

  /**
   * 主 Worker 报告"确定走冷路径"：起 N-1 个辅助 Worker。
   *
   * 为什么在这个时机起：辅助 Worker 要各自读文件 + `OpenModel`（3.6 s），只有
   * 与主 Worker 的解析**重叠**，墙钟才是 9.65 s 而不是 13 s。而"要不要冷跑"
   * 只有主 Worker 算完哈希才知道——命中缓存时一个辅助 Worker 都不起，命中路径
   * 与 M3-P 完全一致。
   */
  #spawnAuxWorkers(epoch: number): void {
    const plan = this.#auxPlan
    if (plan === undefined || plan.epoch !== epoch) return
    for (let index = 1; index < plan.total; index += 1) {
      if (this.#aux.has(index)) continue
      const handle = this.#startAuxWorker(index, plan)
      if (handle !== undefined) this.#aux.set(index, handle)
    }
  }

  #startAuxWorker(
    index: number,
    plan: { readonly epoch: number; readonly total: number; readonly source: WorkerOpenSource },
  ): AuxHandle | undefined {
    let worker: Worker
    try {
      const workerData: AuxWorkerData = {
        log: this.#workerLog,
        index,
        total: plan.total,
        ...(this.#auxFaultInjection?.crashAfterChunks === undefined
          ? {}
          : { crashAfterChunks: this.#auxFaultInjection.crashAfterChunks }),
      }
      worker = new Worker(this.#resolveAuxWorkerUrl(), { name: `bio-ifc-aux-${index}`, workerData })
    } catch (error) {
      this.#log(
        `[bio-plugin-ifc] 辅助 Worker #${index} 启动失败：${describeError(error)}；该分区将由主 Worker 补做。`,
      )
      this.#requestFallback(index, plan.epoch, `启动失败：${describeError(error)}`)
      return undefined
    }
    const handle: AuxHandle = {
      index,
      epoch: plan.epoch,
      worker,
      state: 'running',
      stallTimer: undefined,
      forwarded: 0,
    }
    this.#armStallTimer(handle)
    worker.on('message', (message: AuxWorkerResponse) => {
      this.#onAuxMessage(handle, message)
    })
    worker.on('error', (error) => {
      this.#abandonAux(handle, `Worker 异常：${describeError(error)}`)
    })
    worker.on('exit', (code) => {
      if (handle.state !== 'running') return
      this.#abandonAux(handle, `Worker 意外退出（exit code ${code}）`)
    })

    // 字节来源：每个辅助 Worker 拿一份独立副本（structured clone 会复制；
    // 用 slice 显式分配，便于在日志里看清内存去向）。
    const source = plan.source
    if (source.kind === 'bytes') {
      const copy = source.bytes.slice(0)
      worker.postMessage({ type: 'start', source: { kind: 'bytes', bytes: copy, ...(source.name === undefined ? {} : { name: source.name }) } }, [copy])
    } else {
      worker.postMessage({ type: 'start', source })
    }
    return handle
  }

  /** 看门狗：太久没有任何消息就判定卡死（与崩溃同样处理：主 Worker 补做）。 */
  #armStallTimer(handle: AuxHandle): void {
    if (handle.stallTimer !== undefined) clearTimeout(handle.stallTimer)
    handle.stallTimer = setTimeout(() => {
      handle.stallTimer = undefined
      if (handle.state !== 'running') return
      this.#abandonAux(handle, `超过 ${this.#partitionStallTimeoutMs} ms 没有任何消息`)
    }, this.#partitionStallTimeoutMs)
    // 不让看门狗拖住进程退出（测试/关闭时线程已经要走了）。
    handle.stallTimer.unref?.()
  }

  #onAuxMessage(handle: AuxHandle, message: AuxWorkerResponse): void {
    if (handle.state !== 'running') return
    this.#armStallTimer(handle)
    if (message.type === 'aux-open') {
      this.#log(
        `[bio-plugin-ifc] 辅助 Worker #${handle.index} 就绪：产品=${message.productCount}，` +
          `本分区=${message.partitionCount}，解析=${message.openMs}ms`,
      )
      return
    }
    if (message.type === 'aux-chunks') {
      const chunks: readonly PartitionChunk[] = message.chunks
      handle.forwarded += chunks.length
      this.#forwardPartition(
        {
          id: this.#nextRequestId++,
          type: 'partition-chunks',
          epoch: handle.epoch,
          index: handle.index,
          chunks,
        },
        transferListOf(chunks),
      )
      return
    }
    if (message.type === 'aux-done') {
      handle.state = 'done'
      if (handle.stallTimer !== undefined) clearTimeout(handle.stallTimer)
      handle.stallTimer = undefined
      this.#forwardPartition(
        {
          id: this.#nextRequestId++,
          type: 'partition-done',
          epoch: handle.epoch,
          index: handle.index,
          info: {
            openMs: message.openMs,
            triangulateMs: message.triangulateMs,
            peakRssBytes: message.peakRssBytes,
            diagnostics: message.diagnostics,
          },
        },
        [],
      )
      this.#log(
        `[bio-plugin-ifc] 辅助 Worker #${handle.index} 完成：chunk=${message.chunks}，` +
          `解析=${message.openMs}ms，三角化=${message.triangulateMs}ms，` +
          `峰值 RSS=${formatBytes(message.peakRssBytes)}`,
      )
      // 分区交付完就 terminate：WASM 堆（~600 MB）立刻还给系统。
      void handle.worker.terminate().catch(() => {})
      this.#aux.delete(handle.index)
      return
    }
    // aux-failed
    this.#abandonAux(handle, `辅助 Worker 报告失败：${message.message}`)
  }

  /** 把分区消息转发给主 Worker；open 结果回来之前先排队（主 Worker 还没有合并会话）。 */
  #forwardPartition(
    message: QueuedPartitionMessage['message'],
    transfer: readonly ArrayBuffer[],
  ): void {
    if (!this.#auxForwarding) {
      this.#auxQueue.push({ message, transfer })
      return
    }
    const worker = this.#worker
    if (worker === undefined) return
    worker.postMessage(message, [...transfer])
  }

  #flushAuxQueue(): void {
    const queue = this.#auxQueue
    this.#auxQueue = []
    const worker = this.#worker
    if (worker === undefined) return
    for (const item of queue) worker.postMessage(item.message, [...item.transfer])
  }

  /** 判定辅助 Worker 不可用：停线程 + 通知主 Worker 补做这个分区。 */
  #abandonAux(handle: AuxHandle, reason: string): void {
    if (handle.state !== 'running') return
    handle.state = 'abandoned'
    if (handle.stallTimer !== undefined) clearTimeout(handle.stallTimer)
    handle.stallTimer = undefined
    this.#aux.delete(handle.index)
    void handle.worker.terminate().catch(() => {})
    this.#log(
      `[bio-plugin-ifc] 辅助 Worker #${handle.index} 不可用（${reason}）；` +
        '该分区改由主 Worker 单独补做。',
    )
    this.#requestFallback(handle.index, handle.epoch, reason)
  }

  /** 请主 Worker 补做分区（合并器按键去重，已交付的 chunk 不会重复）。 */
  #requestFallback(index: number, epoch: number, reason: string): void {
    if (this.#auxPlan?.epoch !== epoch) return
    if (!this.#auxForwarding) {
      // 主 Worker 还没装好合并会话（open 结果未回）：先排队，结果回来后一起发。
      // 直接发会被主 Worker 以"没有合并会话"拒绝，补做就丢了。
      this.#auxFallbackQueue.push({ index, epoch, reason })
      return
    }
    const worker = this.#worker
    if (worker === undefined) return
    worker.postMessage({
      id: this.#nextRequestId++,
      type: 'partition-fallback',
      epoch,
      index,
      reason,
    })
  }

  #flushAuxFallbacks(): void {
    const queue = this.#auxFallbackQueue
    this.#auxFallbackQueue = []
    for (const item of queue) this.#requestFallback(item.index, item.epoch, item.reason)
  }

  /** 终止全部辅助 Worker（关闭/重开/主 Worker 崩溃）。 */
  #terminateAux(reason: string): void {
    if (this.#aux.size === 0) return
    for (const handle of this.#aux.values()) {
      handle.state = 'abandoned'
      if (handle.stallTimer !== undefined) clearTimeout(handle.stallTimer)
      handle.stallTimer = undefined
      void handle.worker.terminate().catch(() => {})
    }
    this.#log(`[bio-plugin-ifc] 终止 ${this.#aux.size} 个辅助 Worker（${reason}）。`)
    this.#aux.clear()
  }

  /** 默认入口：dist 里是 `.js`，`node --test` 直接跑源码时是 `.ts`。 */
  #resolveAuxWorkerUrl(): URL {
    if (this.#auxWorkerUrl !== undefined) return this.#auxWorkerUrl
    for (const candidate of ['partition-worker.js', 'partition-worker.ts']) {
      const url = new URL(candidate, import.meta.url)
      if (existsSync(fileURLToPath(url))) return url
    }
    throw new IfcApiError(
      '找不到辅助 Worker 入口（partition-worker.js/.ts）；构建产物不完整。',
      'ifc-worker-missing',
      500,
    )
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
    this.#geometryWorkersUsed = 0
    this.#terminateAux('主 Worker 崩溃')
    this.#auxPlan = undefined
    this.#auxQueue = []
    this.#auxFallbackQueue = []
    this.#auxForwarding = false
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
    if (message.type === 'open-stage') {
      // 主 Worker 的阶段通知：不 resolve 任何请求，只决定要不要起辅助 Worker。
      if (message.stage === 'cache-miss') this.#spawnAuxWorkers(message.epoch)
      return
    }
    if (message.type === 'partition-reset') {
      // 主 Worker 放弃分区（枚举不到产品等）：辅助 Worker 白跑了，停掉。
      this.#log(`[bio-plugin-ifc] 主 Worker 放弃分区：${message.reason}`)
      this.#terminateAux('主 Worker 放弃分区')
      this.#auxPlan = undefined
      this.#auxQueue = []
      this.#auxFallbackQueue = []
      this.#auxForwarding = false
      return
    }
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
    if (
      response.type === 'ready' ||
      response.type === 'open-stage' ||
      response.type === 'partition-reset'
    ) {
      // 握手/阶段通知不应该路由到请求：协议实现有 bug，明确报出来而不是静默挂起。
      throw new IfcApiError(
        `IFC Worker 的 ${response.type} 消息出现在请求上下文里。`,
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

/** 分区计划的日志后缀：说明"为什么是这个 Worker 数"。 */
function describePlan(plan: GeometryWorkerPlan | undefined): string {
  if (plan === undefined) return ''
  const reason =
    plan.reason === 'configured'
      ? '配置指定'
      : plan.reason === 'small-file'
        ? '小文件'
        : plan.reason === 'memory-cap'
          ? `可用内存不足，已从 ${plan.workers + plan.reducedByMemory} 降级`
          : '自适应'
  return `（${reason}）`
}

/** 一批分区 chunk 的 transfer 列表（去重：同一个 buffer 只能 transfer 一次）。 */
function transferListOf(chunks: readonly PartitionChunk[]): readonly ArrayBuffer[] {
  const buffers = new Set<ArrayBuffer>()
  for (const chunk of chunks) {
    buffers.add(chunk.positions.buffer as ArrayBuffer)
    buffers.add(chunk.indices.buffer as ArrayBuffer)
    if (chunk.normals !== undefined) buffers.add(chunk.normals.buffer as ArrayBuffer)
  }
  return [...buffers]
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
