/**
 * 几何/会话 Worker（M2；M3-L 起兼任**分区协调器**）。
 *
 * ## 为什么必须隔离到 worker_threads
 *
 * M1 的实测（148.5 MiB IFC2X3 / 24803 构件）：`StreamAllMeshes` 一次同步
 * `LoadAllGeometry` 要 **19.9 s**，期间 Node 事件循环完全停摆——HTTP 层所有
 * 请求（不只是 IFC 的）一起排队。web-ifc 是 WASM，三角化在 WASM 里同步执行，
 * 没有"分片回调"可用；唯一可靠的隔离方式就是把它挪进独立线程。本文件就是
 * 那个线程：整个 `IfcSession`（解析 + 几何 + 属性索引）都住在这里，主线程只
 * 做消息转发与二进制编码。
 *
 * ## M3-L：1 个主 Worker + N-1 个辅助 Worker
 *
 * 单线程三角化 17.6 s 是首次打开的瓶颈。实测把产品按下标取模切成 4 份、4 个
 * 进程各自解析同一份文件并只 `StreamMeshes` 自己的分区，墙钟降到 9.65 s。
 * 于是：
 *
 *  - **本 Worker（主）**：metadata（summary/tree/elements/properties）+ 第 0 分区
 *    + **合并** N 个分区的 chunk 成一份有序缓存 + 写磁盘缓存；
 *  - **辅助 Worker**（`partition-worker.ts`，由主线程起）：只做各自分区，
 *    chunk 用 transfer 交给主线程再转发进来；
 *  - 主线程负责起/停辅助 Worker、看门狗、以及"辅助 Worker 崩溃/超时 → 通知本
 *    Worker 补做"（见 `partition-fallback`）。
 *
 * 为什么合并放在本 Worker 而不是主线程：合并结果必须同时服务三件事——几何分页、
 * `geometryStatus()`、以及写磁盘缓存（`writeIfcCache` 要在同一个会话上展开
 * 110 万个属性并 `JSON.stringify` 60 MB manifest）。这三件事今天都在本 Worker
 * 里；把合并搬到主线程要么多留一份 81 MiB 几何，要么把 60 MB 的 JSON 序列化压
 * 到 HTTP 线程上。合并本身只是 k 路归并（CPU 可忽略），放在这里没有额外代价。
 *
 * ## 启动顺序（为什么 open 之后才开流）
 *
 * 1. 收到 `open` → 算缓存 key → 命中则直接装缓存会话（**不起任何辅助 Worker**，
 *    命中路径完全不碰 web-ifc）；未命中则先回一条 `open-stage: cache-miss`
 *    让主线程起辅助 Worker（它们的解析与本 Worker 的解析并行，这是墙钟能压到
 *    ~10 s 的关键），再解析 → 回 `open` 结果（主线程这才拿到 summary/tree/elements）；
 * 2. `setImmediate` 启动流式三角化（分区模式下是第 0 分区），chunk 边产出边进
 *    合并缓存；
 * 3. **首个几何页真正发出之后**才排属性索引（`primeProperties()`）：
 *    索引要同步 1.4 s，排在首包之后才不会把"<2 s 返回第一批"的目标拖垮；
 *    用户第一次点构件时索引通常已建好，未建好时请求会自然排在索引之后（同线程）。
 *
 * ## 让出与背压
 *
 * `streamGeometry()` 在 `yield` 处暂停，消费循环每 64 个 chunk `await
 * setImmediate` 一次，轮询/消息/定时器得以运行。消费慢时生成器不往下跑，
 * 缓存不会无限增长。
 */

import { readFile, stat } from 'node:fs/promises'
import { parentPort, workerData } from 'node:worker_threads'
import type { MessagePort } from 'node:worker_threads'

import { IfcParseError } from '@building-in-one/bio-ifc'
import type {
  IfcElement,
  IfcGeometryStatus,
  IfcMeshChunk,
  IfcParser,
  IfcProperty,
  IfcSession,
} from '@building-in-one/bio-ifc'
import { partitionWeights, productOrdinalMap } from '@building-in-one/bio-ifc-webifc'
import {
  defaultIfcCacheDir,
  hashBytes,
  hashFile,
  openIfcCache,
  writeIfcCache,
} from '@building-in-one/bio-ifc-webifc/cache'
import type { IfcCacheKey } from '@building-in-one/bio-ifc-webifc/cache'

import { MergedGeometrySession } from './merged-geometry.ts'
import type { PartitionDoneInfo, PartitionReport } from './merged-geometry.ts'
import type {
  SerializedChunk,
  WorkerErrorPayload,
  WorkerGeometryPage,
  WorkerOpenResult,
  WorkerPropertyCatalogEntry,
  WorkerPropertyCatalogResult,
  WorkerPropertiesResult,
  WorkerPropertyValueEntry,
  WorkerPropertyValuesResult,
  WorkerRequest,
  WorkerResponse,
  WorkerStatusResult,
} from './worker-protocol.ts'

/** 单页请求最多等多久（毫秒）：没有新 chunk 就回空页 + pending，客户端重试。 */
const GEOMETRY_PAGE_WAIT_MS = 2_500
/** BIFC1 旧语义"等全量完成"的上限；超过就回当前缓存并标 pending。 */
const GEOMETRY_COMPLETE_WAIT_MS = 240_000
/** 流式每消费多少个 chunk 让出一次事件循环。 */
const YIELD_EVERY_CHUNKS = 64
/** 后台属性索引的排队条件：首个几何页已发出，或开流后超过这么久。 */
const PROPERTIES_AFTER_MS = 2_000
/** 属性值单页硬上限（HTTP 层还有一层更严格的校验；这里是 Worker 的防线）。 */
const PROPERTY_VALUES_MAX_LIMIT = 1_000
/**
 * 属性目录扫描的构件数硬上限。
 *
 * 目录要扫一遍全模型属性集；超过这个量级先拒绝（客户端 `bio-plugin-bim` 的
 * 按属性着色上限也是 100k），避免为了填充选择器把整模型属性展开进内存。
 */
const PROPERTY_CATALOG_MAX_ELEMENTS = 100_000

if (parentPort === null) {
  // 直接 `node geometry-worker.ts` 是误用；明确失败比静默挂住好。
  throw new Error('geometry-worker 只能作为 node:worker_threads Worker 启动。')
}
/** 收窄一次，后续闭包里就不用再判 null。 */
const port: MessagePort = parentPort

/**
 * 磁盘缓存目录；`undefined` = 调用方显式关闭缓存（测试/受限部署）。
 *
 * 目录由主线程通过 `workerData.cacheDir` 传进来：Worker 不能读插件的
 * `IfcViewerServiceOptions`，但缓存写入发生在这里。缺省回退
 * `${BIO_DATA_DIR:-<tmp>}/ifc-cache`，与主线程同一规则。
 */
const CACHE_DIR: string | undefined = readCacheDir()

function readCacheDir(): string | undefined {
  const raw =
    typeof workerData === 'object' && workerData !== null
      ? (workerData as { cacheDir?: unknown }).cacheDir
      : undefined
  if (raw === false) return undefined
  if (typeof raw === 'string' && raw.trim() !== '') return raw
  return defaultIfcCacheDir()
}

/**
 * web-ifc 解析器懒加载。
 *
 * 为什么用动态 import：命中磁盘缓存时**完全不需要** web-ifc。静态 import 会
 * 在 Worker 启动时就加载 web-ifc 的 JS/Node 绑定；动态 import 让"二次打开"
 * 的模块解析也省掉，严格做到"命中缓存不启动 web-ifc"。
 */
let parserPromise: Promise<IfcParser> | undefined

function getParser(): Promise<IfcParser> {
  if (parserPromise === undefined) {
    parserPromise = (async () => {
      const { createWebIfcParser } = await import('@building-in-one/bio-ifc-webifc')
      return createWebIfcParser()
    })().catch((error: unknown) => {
      // 初始化失败不能把失败 promise 永久缓存，否则一次环境问题会让 Worker 不可用。
      parserPromise = undefined
      throw error
    })
  }
  return parserPromise
}

/** 当前会话；一次只保留一个（与宿主"单模型"语义一致）。 */
let session: IfcSession | undefined
/**
 * 读接口用的会话：单 Worker 时就是 `session`；分区模式下是合并会话
 * （`MergedGeometrySession`），它把元数据/属性委托给 `session`、几何走合并缓存。
 */
let view: IfcSession | undefined
/** 分区模式下的合并会话；单 Worker 时为 undefined。 */
let merged: MergedGeometrySession | undefined
/** 本次打开的 epoch；分区消息必须带同一个 epoch 才会被接受。 */
let epoch = 0
/** 全局产品序号表（分区流的排序键来源）。 */
let ordinals: ReadonlyMap<number, number> | undefined
/** 主 Worker 自己的第 0 分区是否已交付完。 */
let ownPartitionDone = false
/** 等待补做的分区（辅助 Worker 崩溃/超时后由主线程通知）。 */
const pendingFallbacks: number[] = []
/** 补做是否正在跑（补做是串行的：主 Worker 只有一个线程）。 */
let fallbackRunning = false
/** 每 open 一次 +1：迟到的流/等待者据此判断自己是不是"上一代"。 */
let generation = 0
/** 后台属性索引是否已建好。 */
let propertiesReady = false
/** 是否已排过属性索引（避免每个 chunk 都排一次定时器）。 */
let propertiesScheduled = false
/**
 * 当前会话的构件列表（顺序即 `/elements` 顺序）。
 *
 * 属性目录/属性值分页都按这张表切片；在 open 时缓存一次，避免每次请求都
 * 重新从解析器枚举全模型。换会话时替换，close 时清空。
 */
let allElements: readonly IfcElement[] = []
/**
 * 属性目录缓存（属性集/属性名 → 覆盖构件数）。
 *
 * 目录要对全模型扫一遍属性集才能得到；同一次会话内重复打开着色对话框不该
 * 重复扫。换会话/关闭时清空。`undefined` 表示尚未计算。
 */
let propertyCatalogEntries: readonly WorkerPropertyCatalogEntry[] | undefined
/** 几何流状态（与会话的 stream 分开记，用于日志/首包判断）。 */
let streaming = false
let streamComplete = false
/**
 * elementId → storeyId（`''` = 无楼层）。按楼层过滤（M2 惰性拉取）首次用到时
 * 从会话的只读元素表懒加载；open/close 时清空，避免跨会话串台。
 */
let storeyByElement: Map<string, string> | undefined
/** 开流时刻（Date.now）；0 表示还没开始。 */
let streamStartedAt = 0
let firstChunkAt = 0
let firstPageAt = 0
/** 三角化开始时的内存基线，用于统计差值与日志。 */
let streamRssBefore = 0
let streamHeapBefore = 0
/** 本 Worker 的峰值 RSS（分区报告里要给"主进程 + 各 worker"的峰值）。 */
let peakRss = 0

interface ProgressWaiter {
  readonly generation: number
  readonly resolve: () => void
}

const waiters: ProgressWaiter[] = []

/** Worker 日志开关（测试里关掉，避免淹没 node --test 输出）。 */
const LOG_ENABLED =
  typeof workerData === 'object' && workerData !== null && (workerData as { log?: unknown }).log === false
    ? false
    : true

function log(message: string): void {
  if (!LOG_ENABLED) return
  // Worker 默认把 stdout 转发到父进程，宿主日志里能和 [bio-plugin-ifc] 对上时间线。
  const usage = process.memoryUsage()
  if (usage.rss > peakRss) peakRss = usage.rss
  console.log(
    `[bio-ifc-worker] ${message}；RSS=${formatBytes(usage.rss)}，heap=${formatBytes(usage.heapUsed)}`,
  )
}

/** 采样一次 RSS 并返回历史峰值（分区报告要的是"峰值"而不是"当前值"）。 */
function samplePeakRss(): number {
  const rss = process.memoryUsage().rss
  if (rss > peakRss) peakRss = rss
  return peakRss
}

function notifyProgress(forGeneration: number): void {
  for (let index = waiters.length - 1; index >= 0; index -= 1) {
    const waiter = waiters[index]
    if (waiter === undefined) continue
    if (forGeneration !== 0 && waiter.generation !== forGeneration) continue
    waiters.splice(index, 1)
    waiter.resolve()
  }
}

/** 等下一次进度（新 chunk / 流结束 / 超时），不会占用事件循环。 */
function waitForProgress(forGeneration: number, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const waiter: ProgressWaiter = { generation: forGeneration, resolve }
    const timer = setTimeout(() => {
      const index = waiters.indexOf(waiter)
      if (index >= 0) waiters.splice(index, 1)
      resolve()
    }, timeoutMs)
    waiters.push({
      generation: forGeneration,
      resolve: () => {
        clearTimeout(timer)
        resolve()
      },
    })
  })
}

/** 等到 `offset` 之前有数据，或流结束，或超时。 */
async function waitUntilCached(offset: number, forGeneration: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (true) {
    const active = view
    if (active === undefined) return
    if (generation !== forGeneration) return
    const status = active.geometryStatus()
    if (offset < status.cached || status.complete) return
    const remaining = deadline - Date.now()
    if (remaining <= 0) return
    await waitForProgress(forGeneration, Math.min(remaining, 500))
  }
}

/**
 * 一个会话里某楼层的分页（过滤后保持原有稳定顺序）。
 *
 * 优先用会话自带的可选实现（磁盘缓存会话按 manifest 里的 storeyId 只读命中
 * 楼层的数据）；内存会话则用元素表过滤已缓存 chunk，不额外复制几何。
 */
interface StoreyGeometryReader {
  geometryByStorey?(
    storey: string,
    offset?: number,
    limit?: number,
  ): { readonly chunks: readonly IfcMeshChunk[]; readonly cached: number }
}

function readStoreyPage(
  active: IfcSession,
  storey: string,
  offset: number,
  limit: number,
): { readonly chunks: readonly IfcMeshChunk[]; readonly cached: number } {
  const reader = active as IfcSession & StoreyGeometryReader
  if (typeof reader.geometryByStorey === 'function') {
    return reader.geometryByStorey(storey, offset, limit)
  }
  if (storeyByElement === undefined) {
    const map = new Map<string, string>()
    for (const element of active.elements()) {
      map.set(element.id, element.storeyId ?? '')
    }
    storeyByElement = map
  }
  const map = storeyByElement
  const all = active.geometry().filter((chunk) => (map.get(chunk.elementId) ?? '') === storey)
  return { chunks: all.slice(offset, offset + limit), cached: all.length }
}

/** 等到后台流结束（BIFC1 旧语义）；会话换代/关闭/超时都提前返回。 */
async function waitUntilComplete(forGeneration: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (true) {
    const active = view
    if (active === undefined) return
    if (generation !== forGeneration) return
    if (active.geometryStatus().complete) return
    const remaining = deadline - Date.now()
    if (remaining <= 0) return
    await waitForProgress(forGeneration, Math.min(remaining, 1_000))
  }
}

function serializeChunk(chunk: IfcMeshChunk, withNormals: boolean): SerializedChunk {
  return {
    elementId: chunk.elementId,
    positions: chunk.positions,
    indices: chunk.indices,
    // v2 默认 normals=0：不在消息里复制 52 MB 级法线数据。
    ...(withNormals && chunk.normals !== undefined ? { normals: chunk.normals } : {}),
    ...(chunk.color === undefined ? {} : { color: chunk.color }),
  }
}

/** 分区报告（单 Worker 时没有合并会话，返回 undefined）。 */
function partitionReport(): PartitionReport | undefined {
  return merged?.report()
}

/** 会话缓存里的一页 + 进度；两个版本（v1/v2）共用。 */
function readGeometryPage(
  active: IfcSession,
  offset: number,
  limit: number,
  withNormals: boolean,
  startedAt: number,
  waited: boolean,
  waitedForComplete: boolean,
  storey?: string,
): WorkerGeometryPage {
  const status = active.geometryStatus()
  const filtered = storey === undefined
    ? undefined
    : readStoreyPage(active, storey, offset, limit)
  const chunks = filtered === undefined ? active.geometry(offset, limit) : filtered.chunks
  if (chunks.length > 0 && firstPageAt === 0) {
    firstPageAt = Date.now()
    log(
      `首个几何页已返回：offset=${offset}，chunks=${chunks.length}，` +
        `开流后 ${streamStartedAt === 0 ? 0 : firstPageAt - streamStartedAt}ms，cached=${status.cached}`,
    )
    maybeScheduleProperties()
  }
  const stats = statsFor(status)
  const report = partitionReport()
  return {
    chunks: chunks.map((chunk) => serializeChunk(chunk, withNormals)),
    // 过滤时分页与 `total` 都按这一层的 chunk 数算；全局状态仍由 `complete`
    // 与 stats 表达，客户端据此继续/停止刷新。
    cached: filtered === undefined ? status.cached : filtered.cached,
    complete: status.complete,
    elapsedMs: Date.now() - startedAt,
    waited,
    ...(stats === undefined ? {} : { stats }),
    diagnostics: active.diagnostics(),
    waitedForComplete,
    ...(report === undefined ? {} : { partitions: report }),
  }
}

function statsFor(status: IfcGeometryStatus) {
  if (status.stats === undefined) return undefined
  const usage = process.memoryUsage()
  return {
    elapsedMs: status.stats.elapsedMs,
    chunkCount: status.stats.chunkCount,
    vertexCount: status.stats.vertexCount,
    triangleCount: status.stats.triangleCount,
    heapUsedDelta: usage.heapUsed - streamHeapBefore,
    rssBefore: streamRssBefore,
    rssAfter: usage.rss,
    complete: status.stats.complete,
  }
}

function requireSession(): IfcSession {
  if (session === undefined) {
    throw new IfcParseError(
      '当前没有打开的 IFC 文件；请先 POST /api/ifc/open（body.path 或 body.bytesBase64）。',
      'no-session',
    )
  }
  return session
}

function requireView(): IfcSession {
  const active = view
  if (active === undefined) {
    throw new IfcParseError(
      '当前没有打开的 IFC 文件；请先 POST /api/ifc/open（body.path 或 body.bytesBase64）。',
      'no-session',
    )
  }
  return active
}

function toErrorPayload(error: unknown): WorkerErrorPayload {
  if (error instanceof IfcParseError) {
    // 与 http.ts 的映射保持同一口径：会话已关闭是"状态变了"（409），其余是输入问题（400）。
    const status = error.code === 'session-closed' || error.code === 'no-session' ? 409 : 400
    return { code: error.code, status, message: error.message }
  }
  const message = error instanceof Error ? error.message : String(error)
  return { code: 'ifc-worker-failed', status: 500, message: `IFC Worker 处理失败：${message}` }
}

/** 主动推送（不 resolve 任何在途请求）。 */
function push(message: WorkerResponse): void {
  port.postMessage(message)
}

/**
 * 打开文件（M3-P：先算缓存 key，命中则完全不启动 web-ifc）。
 *
 * 为什么哈希在 Worker 里算：148.5 MiB 文件流式 sha256 约 0.2–0.4 s，放在主线程
 * 会让 HTTP 事件循环停顿；放在这里，`POST /api/ifc/open` 仍然是一个普通
 * `await`，其它请求不受影响。
 *
 * 路径打开分两段 I/O：先流式哈希（命中时到此为止，不分配 149 MiB），未命中
 * 才整文件读入交给 web-ifc。文件在两步之间被替换的概率极低；真发生时会用
 * 实际读到的字节重算 key，避免把 A 的解析结果写成 B 的缓存。
 *
 * M3-L2：这个"二次校验"不再对 149 MiB 字节重算一遍 sha256，而是比较哈希前后
 * 的**文件身份**（dev/ino/size/mtime）。原因不只是省 0.6 s：实测在主 Worker
 * 里同步 sha256 149 MiB 会与辅助 Worker 的 `OpenModel` 抢内存带宽，把三个辅助
 * 分区的解析从 ~3.0 s 拖到 ~5.5 s（全量几何 +2 s）。身份不变 ⇒ 两次读到的是
 * 同一份内容 ⇒ 首遍哈希就是字节哈希，key 仍然"等于字节内容"；只有身份变化
 * （替换/追加/改写）才回退到重算，冷路径不会再走上这条兜底。
 */
async function handleOpen(
  message: Extract<WorkerRequest, { type: 'open' }>,
): Promise<WorkerOpenResult> {
  const started = Date.now()
  const cacheEnabled = CACHE_DIR !== undefined
  const requestedPartitions = normalizePartitions(message.partitions)
  epoch = message.epoch ?? epoch + 1
  const openEpoch = epoch
  let bytes: Uint8Array | undefined
  let key: IfcCacheKey | undefined
  let hashMs: number | undefined
  /** 哈希那一遍看到的文件身份；用于判断两次 I/O 之间文件有没有变化。 */
  let keySourceIdentity: string | undefined

  if (message.source.kind === 'path') {
    if (cacheEnabled) {
      const hashStarted = Date.now()
      try {
        // 先记身份再哈希：若文件在哈希前已被替换，身份会停留在旧值，与读入后
        // 的身份不一致，从而走后面那条"重算哈希"的兜底。
        keySourceIdentity = fileIdentity(await stat(message.source.path))
        key = await hashFile(message.source.path)
      } catch (error) {
        // 路径错误在这里才暴露（主线程只 stat 过）：保留主线程的 400 语义。
        const reason = error instanceof Error ? error.message : String(error)
        throw new IfcParseError(`读取 IFC 文件失败：${reason}。`, 'file-read-failed')
      }
      hashMs = Date.now() - hashStarted
    }
  } else {
    bytes = new Uint8Array(message.source.bytes)
    if (cacheEnabled) {
      const hashStarted = Date.now()
      key = { sha256: hashBytes(bytes), size: bytes.byteLength }
      hashMs = Date.now() - hashStarted
    }
  }

  if (cacheEnabled && CACHE_DIR !== undefined && key !== undefined) {
    const cached = await openIfcCache({ dir: CACHE_DIR, key, log: cacheLog })
    if (cached !== undefined) {
      // 命中：主线程一个辅助 Worker 都不起，命中路径与 M3-P 完全一致。
      push({ id: message.id, type: 'open-stage', stage: 'cache-hit', epoch: openEpoch })
      return installCachedSession(message, cached.session, key, hashMs, started)
    }
  }
  // 未命中：立刻告诉主线程起辅助 Worker。它们的读文件 + OpenModel 与本 Worker
  // 接下来的读文件 + 解析并行，否则墙钟会多出整整一次解析（~3.6 s）。
  if (requestedPartitions > 1) {
    push({ id: message.id, type: 'open-stage', stage: 'cache-miss', epoch: openEpoch })
  }

  if (bytes === undefined) {
    try {
      // 只有 path 分支会走到这里；类型收窄后仍显式判断，避免以后改分支时静默出错。
      if (message.source.kind !== 'path') throw new Error('打开来源缺少字节')
      bytes = new Uint8Array(await readFile(message.source.path))
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new IfcParseError(`读取 IFC 文件失败：${reason}。`, 'file-read-failed')
    }
  }
  if (cacheEnabled && key !== undefined && message.source.kind === 'path') {
    // 路径打开时 key 来自"哈希那一遍"的文件，真正交给 web-ifc 的字节是第二遍
    // 读到的。两次 I/O 之间文件被替换/改写的概率极低；用身份比较来证明"没变"，
    // 变了才用实际字节重算（见文件头 M3-L2 说明）。
    const identity = await stat(message.source.path).then(
      (info) => fileIdentity(info),
      () => undefined,
    )
    if (keySourceIdentity === undefined || identity !== keySourceIdentity) {
      key = { sha256: hashBytes(bytes), size: bytes.byteLength }
    }
  } else if (cacheEnabled && key !== undefined && key.size !== bytes.byteLength) {
    // 字节来源理论上不会走到这里；保留兜底，避免 size 与 key 不一致。
    key = { sha256: hashBytes(bytes), size: bytes.byteLength }
    hashMs = 0
  }

  const parser = await getParser()
  const sourceBytes = bytes.byteLength
  const next = await parser.open(bytes)
  // OpenModel 已把数据拷进 WASM 堆；释放 JS 侧的大 buffer，避免 RAM 双份驻留。
  bytes = new Uint8Array(0)
  const parseMs = Date.now() - started

  const previous = session
  const previousView = view
  session = next
  view = next
  merged = undefined
  storeyByElement = undefined
  ordinals = undefined
  ownPartitionDone = false
  pendingFallbacks.length = 0
  fallbackRunning = false
  generation += 1
  propertiesReady = false
  propertiesScheduled = false
  allElements = next.elements()
  propertyCatalogEntries = undefined
  streaming = false
  streamComplete = false
  streamStartedAt = 0
  firstChunkAt = 0
  firstPageAt = 0
  streamRssBefore = 0
  streamHeapBefore = 0
  const currentGeneration = generation
  previousView?.close()
  if (previousView !== previous) previous?.close()

  // 分区是否可行：枚举不到产品（极端文件）时分区没有意义，改用单进程全量兜底。
  let partitioned = false
  if (requestedPartitions > 1) {
    const ids = next.geometryProductIDs?.() ?? []
    if (ids.length === 0) {
      push({
        id: message.id,
        type: 'partition-reset',
        epoch: openEpoch,
        reason: '枚举不到可三角化的产品，分区无意义；改用单进程全量兜底。',
      })
      log('分区放弃：枚举不到可三角化的产品，改用单进程全量兜底')
    } else {
      ordinals = productOrdinalMap(ids)
      merged = new MergedGeometrySession(next, requestedPartitions)
      view = merged
      partitioned = true
    }
  }

  // 先回复 open：主线程要拿 summary/tree/elements 才能画第一帧；三角化随后台任务跑。
  const result: WorkerOpenResult = {
    summary: next.summary(),
    tree: next.tree(),
    elements: allElements,
    diagnostics: next.diagnostics(),
    sourceBytes,
    parseMs,
    cacheHit: false,
    ...(key === undefined ? {} : { cacheKey: key }),
    ...(hashMs === undefined ? {} : { hashMs }),
    geometryWorkers: partitioned ? requestedPartitions : 1,
    partitioned,
  }
  const usage = process.memoryUsage()
  log(
    `打开 ${message.source.kind === 'path' ? message.source.path : (message.source.name ?? '内联字节')}：` +
      `${formatBytes(result.sourceBytes)}，${result.summary.schema}，构件=${result.summary.elementCount}，` +
      `解析=${parseMs}ms${hashMs === undefined ? '' : `（含哈希 ${hashMs}ms）`}，` +
      `缓存=未命中，几何 Worker=${result.geometryWorkers}，堆增量=${formatBytes(usage.heapUsed)}`,
  )

  // 后台开始流式三角化（不 await，open 的返回不被它拖住）。
  setImmediate(() => {
    void startStreaming(next, currentGeneration, key)
  })
  return result
}

/** `partitions` 归一：非整数/≤1 都当单 Worker；不设上限（上限由主线程的决策负责）。 */
function normalizePartitions(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 1
  const wanted = Math.trunc(value)
  return wanted <= 1 ? 1 : wanted
}

/**
 * 缓存命中的安装流程。
 *
 * 与冷路径的关键差别：`propertiesReady = true`（属性随 manifest 落盘）、
 * `streamComplete = true`（几何已完整），且**不排任何后台任务**——命中路径
 * 没有任何 WASM 工作，也没有任何辅助 Worker。
 */
function installCachedSession(
  message: Extract<WorkerRequest, { type: 'open' }>,
  cached: IfcSession,
  key: IfcCacheKey,
  hashMs: number | undefined,
  started: number,
): WorkerOpenResult {
  const previous = session
  const previousView = view
  session = cached
  view = cached
  merged = undefined
  storeyByElement = undefined
  ordinals = undefined
  ownPartitionDone = false
  pendingFallbacks.length = 0
  fallbackRunning = false
  generation += 1
  propertiesReady = true
  propertiesScheduled = false
  allElements = cached.elements()
  propertyCatalogEntries = undefined
  streaming = false
  streamComplete = true
  streamStartedAt = 0
  firstChunkAt = 0
  firstPageAt = 0
  // 让 stats 的堆增量从"命中时"起算，而不是从 0 起算。
  streamRssBefore = process.memoryUsage().rss
  streamHeapBefore = process.memoryUsage().heapUsed

  const parseMs = Date.now() - started
  const result: WorkerOpenResult = {
    summary: cached.summary(),
    tree: cached.tree(),
    elements: allElements,
    diagnostics: cached.diagnostics(),
    sourceBytes: key.size,
    parseMs,
    cacheHit: true,
    cacheKey: key,
    ...(hashMs === undefined ? {} : { hashMs }),
    geometryWorkers: 0,
    partitioned: false,
  }
  log(
    `打开（缓存命中）${message.source.kind === 'path' ? message.source.path : (message.source.name ?? '内联字节')}：` +
      `${formatBytes(key.size)}，${result.summary.schema}，构件=${result.summary.elementCount}，` +
      `准备=${parseMs}ms${hashMs === undefined ? '' : `（含哈希 ${hashMs}ms）`}，` +
      `RSS=${formatBytes(process.memoryUsage().rss)}`,
  )
  previousView?.close()
  if (previousView !== previous) previous?.close()
  return result
}

/** Worker 侧缓存日志（与主线程日志不同前缀，便于从时间线区分线程）。 */
function cacheLog(message: string): void {
  log(message)
}

/**
 * 后台流式三角化：消费会话的 `streamGeometry()`。
 *
 * 单 Worker：消费动作只是"数数 + 定期让出"，chunk 由解析器直接推进会话缓存
 * （`geometry()` 读的就是它），因此不存在第二份缓存。
 *
 * 分区模式：只消费第 0 分区，把 chunk 按排序键推进合并会话；辅助 Worker 的
 * chunk 从消息通道进来；全部完成（或补做完成）后才置 `streamComplete` 并写缓存。
 */
async function startStreaming(
  active: IfcSession,
  forGeneration: number,
  cacheKey: IfcCacheKey | undefined,
): Promise<void> {
  if (streaming || streamComplete) return
  streaming = true
  streamStartedAt = Date.now()
  streamRssBefore = process.memoryUsage().rss
  streamHeapBefore = process.memoryUsage().heapUsed
  const startedAt = streamStartedAt
  try {
    if (merged !== undefined) {
      await streamPartition(active, merged, 0, 'main', forGeneration)
      ownPartitionDone = true
      // 辅助 Worker 在第 0 分区跑的时候崩了：现在补做（串行，主 Worker 只有一个线程）。
      await runPendingFallbacks(active, forGeneration)
      // 主分区（以及补做）完成后才排属性索引：索引是同步 1.4 s，跑在主分区的
      // 三角化中途会把主 Worker 变成关键路径（实测主分区 8.1 s vs 辅助 5.6 s）。
      // 此时辅助 Worker 还在跑，1.4 s 的索引与它们的三角化并行，不再拖总时长。
      maybeScheduleProperties()
    } else {
      let chunks = 0
      for await (const _chunk of active.streamGeometry()) {
        chunks += 1
        if (chunks === 1) {
          firstChunkAt = Date.now()
          log(
            `首次三角化产出：chunks=1，开流后 ${firstChunkAt - startedAt}ms，` +
              `cached=${active.geometryStatus().cached}`,
          )
        }
        if (chunks % 1000 === 0) {
          log(
            `三角化进度：cached=${active.geometryStatus().cached}，` +
              `已耗时 ${Date.now() - startedAt}ms`,
          )
        }
        notifyProgress(forGeneration)
        // 让出事件循环：消息（几何页/属性/状态）与定时器在这里得到处理。
        if (chunks % YIELD_EVERY_CHUNKS === 0) {
          await new Promise<void>((resolve) => setImmediate(resolve))
        }
        maybeScheduleProperties()
      }
    }
  } catch (error) {
    log(`三角化异常中断：${error instanceof Error ? error.message : String(error)}`)
  } finally {
    await finishStreaming(active, forGeneration, cacheKey, startedAt)
  }
}

/** 流结束收尾：置完成、唤醒等待者、写缓存。分区模式下只有全部分区完成才算结束。 */
async function finishStreaming(
  active: IfcSession,
  forGeneration: number,
  cacheKey: IfcCacheKey | undefined,
  startedAt: number,
): Promise<void> {
  // 分区模式：第 0 分区做完后可能还有辅助分区没交付；此时不能收尾。
  // `merged.complete` 由 `markDone`/`push` 维护，这里等到它真的完成或会话换代。
  if (merged !== undefined) {
    const deadline = Date.now() + GEOMETRY_COMPLETE_WAIT_MS
    while (session === active && generation === forGeneration && !merged.complete) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      await waitForProgress(forGeneration, Math.min(remaining, 1_000))
    }
    if (session !== active || generation !== forGeneration) return
  }
  streaming = false
  streamComplete = true
  const elapsedMs = Date.now() - startedAt
  const status = active.geometryStatus()
  const report = partitionReport()
  log(
    `三角化完成：chunk=${status.cached}，顶点=${status.stats?.vertexCount ?? 0}，` +
      `三角形=${status.stats?.triangleCount ?? 0}，耗时=${elapsedMs}ms，` +
      `RSS ${formatBytes(streamRssBefore)}→${formatBytes(process.memoryUsage().rss)}` +
      (report === undefined ? '' : `；分区=${formatPartitionReport(report)}`),
  )
  if (!propertiesScheduled) scheduleProperties(active, forGeneration)
  notifyProgress(forGeneration)
  if (cacheKey !== undefined) scheduleCacheWrite(active, forGeneration, cacheKey)
}

/** 人类可读的分区报告（日志/验收用）。 */
function formatPartitionReport(report: PartitionReport): string {
  return report.partitions
    .map(
      (partition) =>
        `#${partition.index}/${partition.source ?? '?'}:${partition.state}` +
        `(chunk=${partition.chunks},三角化=${partition.triangulateMs ?? 0}ms` +
        `${partition.peakRssBytes === undefined ? '' : `,峰值RSS=${formatBytes(partition.peakRssBytes)}`})`,
    )
    .join(' ')
}

/**
 * 把一个分区的流推进合并会话。
 *
 * `source`：主 Worker 自己的第 0 分区是 `main`；补做是 `fallback`。
 * 补做前必须 `restart(index)`：清掉那个分区还在排队的 chunk（重做流会重新
 * 交付），已经合并出去的部分由合并器的键去重挡住。
 */
async function streamPartition(
  base: IfcSession,
  target: MergedGeometrySession,
  index: number,
  source: 'main' | 'fallback',
  forGeneration: number,
): Promise<void> {
  const map = ordinals
  if (map === undefined) throw new Error('分区流缺少全局产品序号表')
  const started = Date.now()
  target.restart(index, source)
  target.markStarted(index, { source })
  let lastElement = ''
  let chunkIndex = -1
  let delivered = 0
  let pending = 0
  // 权重必须与辅助 Worker 用同一套（`partitionWeights`），否则主/辅拿到的是
  // 互相重叠或漏掉的子集，合并结果会缺块/重块。
  const weights = partitionWeights(target.total)
  for await (const chunk of base.streamGeometry({
    partition: { index, total: target.total, weights },
  })) {
    const order = map.get(Number(chunk.elementId))
    if (order === undefined) {
      // 正常不可能发生；真发生必须留下诊断而不是悄悄乱序。
      target.addDiagnostics([
        {
          code: 'geometry.partition-order-missing',
          message: `构件 #${chunk.elementId} 不在产品表里，无法计算合并排序键；该 chunk 已跳过。`,
          severity: 'error',
        },
      ])
      continue
    }
    if (chunk.elementId !== lastElement) {
      lastElement = chunk.elementId
      chunkIndex = 0
    } else {
      chunkIndex += 1
    }
    pending += target.push(index, order, chunkIndex, chunk)
    delivered += 1
    if (delivered === 1) {
      firstChunkAt = Date.now()
      log(
        `首次三角化产出：分区 #${index}，开流后 ${firstChunkAt - streamStartedAt}ms，` +
          `已合并=${target.mergedCount}`,
      )
    }
    if (pending > 0) {
      pending = 0
      notifyProgress(forGeneration)
      maybeScheduleProperties()
    }
    if (delivered % YIELD_EVERY_CHUNKS === 0) {
      // 让出事件循环：辅助 Worker 的 chunk 批次、几何页/属性/状态请求在这里进来。
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
  }
  const emitted = target.markDone(index, {
    triangulateMs: Date.now() - started,
    peakRssBytes: samplePeakRss(),
  })
  log(
    `分区 #${index}（${source}）交付完成：chunk=${delivered}，三角化=${Date.now() - started}ms，` +
      `本次合并出=${emitted}，累计合并=${target.mergedCount}`,
  )
  notifyProgress(forGeneration)
}

/** 串行补做主线程通知的分区。 */
async function runPendingFallbacks(active: IfcSession, forGeneration: number): Promise<void> {
  if (fallbackRunning) return
  fallbackRunning = true
  try {
    while (pendingFallbacks.length > 0) {
      const index = pendingFallbacks.shift()
      if (index === undefined) continue
      if (session !== active || generation !== forGeneration) return
      if (merged === undefined) return
      if (index < 0 || index >= merged.total) continue
      log(`开始补做分区 #${index}（辅助 Worker 崩溃/超时）`)
      try {
        await streamPartition(active, merged, index, 'fallback', forGeneration)
      } catch (error) {
        log(`补做分区 #${index} 失败：${error instanceof Error ? error.message : String(error)}`)
        // 补做也失败：仍然标记完成，避免整次打开永远 pending；缺的 chunk 已经有诊断。
        merged.markDone(index, { diagnostics: active.diagnostics() })
      }
    }
  } finally {
    fallbackRunning = false
  }
}

/**
 * 辅助 Worker 交付的一批 chunk（主线程转发）。
 *
 * chunk 的 `positions/indices/normals` 底层 ArrayBuffer 已经由辅助 Worker
 * **transfer** 给主线程、再由主线程 transfer 进来（见 `partition-worker.ts`
 * 的 `flush()` 与 `service.ts` 的 `transferListOf()`），这里收到的就是唯一
 * 所有权，直接进合并缓存——**不要再复制**，否则 81 MiB 的顶点/索引会被无谓
 * 复制一遍，转移也就失去意义。
 */
function handlePartitionChunks(
  message: Extract<WorkerRequest, { type: 'partition-chunks' }>,
): { readonly accepted: boolean } {
  if (merged === undefined || message.epoch !== epoch) return { accepted: false }
  let emitted = 0
  for (const chunk of message.chunks) {
    emitted += merged.push(message.index, chunk.order, chunk.chunkIndex, chunk)
  }
  samplePeakRss()
  if (emitted > 0) {
    notifyProgress(generation)
    maybeScheduleProperties()
  }
  return { accepted: true }
}

/** 辅助 Worker 交付完毕。 */
function handlePartitionDone(
  message: Extract<WorkerRequest, { type: 'partition-done' }>,
): { readonly accepted: boolean } {
  if (merged === undefined || message.epoch !== epoch) return { accepted: false }
  const info: PartitionDoneInfo = message.info
  merged.markDone(message.index, info)
  log(
    `分区 #${message.index}（aux）完成：已合并=${merged.mergedCount}，` +
      `解析=${info.openMs ?? 0}ms，三角化=${info.triangulateMs ?? 0}ms` +
      `${info.peakRssBytes === undefined ? '' : `，峰值RSS=${formatBytes(info.peakRssBytes)}`}`,
  )
  notifyProgress(generation)
  return { accepted: true }
}

/** 主线程要求补做某个分区（辅助 Worker 崩溃/超时）。 */
function handlePartitionFallback(
  message: Extract<WorkerRequest, { type: 'partition-fallback' }>,
): { readonly accepted: boolean } {
  if (merged === undefined || message.epoch !== epoch) return { accepted: false }
  const base = session
  if (base === undefined) return { accepted: false }
  // 第 0 分区是主 Worker 自己的，不存在"辅助 Worker 崩了"这回事。
  if (message.index <= 0 || message.index >= merged.total) return { accepted: false }
  if (merged.report().partitions[message.index]?.state === 'done') {
    // 已经交付完（例如辅助 Worker 只是在发 done 之后才被判定超时）：不需要补做。
    return { accepted: false }
  }
  merged.addDiagnostics([
    {
      code: 'geometry.partition-fallback',
      message: `分区 #${message.index} 的辅助 Worker 异常（${message.reason}），已由主 Worker 单独补做。`,
      severity: 'warning',
    },
  ])
  if (!pendingFallbacks.includes(message.index)) pendingFallbacks.push(message.index)
  if (ownPartitionDone) {
    void runPendingFallbacks(base, generation)
  }
  return { accepted: true }
}

/**
 * 三角化完成后异步写磁盘缓存。
 *
 * 为什么用 `setImmediate` 而不是直接 await：写 81 MiB + 序列化属性需要数秒，
 * 放进后台任务，`open`/几何页请求不会被它拖慢；写失败只告警。
 *
 * 分区模式下写的是**合并后**的会话（`view`），格式与单 Worker 完全一致：
 * chunk 顺序相同 → 同一条目在"分区冷跑"与"单 Worker 冷跑"之间可以互换。
 */
function scheduleCacheWrite(
  active: IfcSession,
  forGeneration: number,
  key: IfcCacheKey,
): void {
  if (CACHE_DIR === undefined) return
  const source = view ?? active
  setImmediate(() => {
    if (generation !== forGeneration || session !== active) return
    const started = Date.now()
    void writeIfcCache({
      dir: CACHE_DIR,
      key,
      session: source,
      log: cacheLog,
    }).then((result) => {
      if (generation !== forGeneration || session !== active) return
      if (result.written) {
        log(
          `磁盘缓存已写入：${formatBytes(result.jsonBytes ?? 0)}（manifest）+ ` +
            `${formatBytes(result.binBytes ?? 0)}（几何），chunk=${result.chunkCount ?? 0}，` +
            `总耗时=${Date.now() - started}ms（属性/元数据=${result.buildMs ?? 0}ms，` +
            `.bin=${result.binMs ?? 0}ms，JSON=${result.jsonMs ?? 0}ms）`,
        )
      } else {
        log(`磁盘缓存未写入（${result.reason ?? '未知原因'}）`)
      }
    })
  })
}

/**
 * 排队建属性索引。
 *
 * 触发条件：首个几何页已经发出（或等待超时），保证 <2 s 首包不被 1.4 s 的索引
 * 挡在后面。索引是同步的，排进定时器后事件循环会先处理完当前批次。
 */
function maybeScheduleProperties(): void {
  if (propertiesScheduled || propertiesReady || session === undefined) return
  // 分区模式：必须等主 Worker 自己的分区跑完（见 startStreaming 里的说明）；
  // 单 Worker 模式：沿用"首个几何页之后"（没有别的分区在等，早建索引对首包
  // 的影响只发生在页面已返回之后）。
  const due =
    merged !== undefined
      ? ownPartitionDone
      : firstPageAt > 0 ||
        (streamStartedAt > 0 && Date.now() - streamStartedAt >= PROPERTIES_AFTER_MS)
  if (!due) return
  scheduleProperties(session, generation)
}

function scheduleProperties(active: IfcSession, forGeneration: number): void {
  if (propertiesScheduled) return
  propertiesScheduled = true
  setTimeout(() => {
    if (session !== active || generation !== forGeneration) return
    // properties 请求可能已经就地建好了索引；别重复跑一遍再打一条"完成"。
    if (propertiesReady) return
    const started = Date.now()
    try {
      active.primeProperties()
      propertiesReady = true
      log(`属性索引完成：耗时=${Date.now() - started}ms`)
    } catch (error) {
      log(`属性索引失败：${error instanceof Error ? error.message : String(error)}`)
    }
    notifyProgress(forGeneration)
  }, 0)
}

async function handleGeometry(
  message: Extract<WorkerRequest, { type: 'geometry' }>,
): Promise<WorkerGeometryPage> {
  const started = Date.now()
  const forGeneration = generation
  const active = requireView()
  let waited = false
  if (message.waitComplete) {
    // BIFC1 旧语义：整模型三角化完再分页（老客户端就是这么用的）。
    if (!active.geometryStatus().complete) waited = true
    await waitUntilComplete(forGeneration, GEOMETRY_COMPLETE_WAIT_MS)
  } else {
    const status = active.geometryStatus()
    if (message.storey === undefined) {
      if (message.offset >= status.cached && !status.complete) {
        waited = true
        await waitUntilCached(message.offset, forGeneration, GEOMETRY_PAGE_WAIT_MS)
      }
    }
    // 按楼层过滤的请求**不等待**新 chunk：一层可能先于全局流结束而没有新
    // 数据，在这里等 2.5 s 会把客户端的多层轮询串行化。客户端按自己的节奏
    // 重试（拿到 `pending:true` 的空页后稍后再问），服务端立即返回当前结果。
  }
  // 等待期间可能换了会话：以回复时刻的会话为准。
  const current = requireView()
  return readGeometryPage(
    current,
    message.offset,
    message.limit,
    message.normals,
    started,
    waited,
    message.waitComplete,
    message.storey,
  )
}

async function handleProperties(
  message: Extract<WorkerRequest, { type: 'properties' }>,
): Promise<WorkerPropertiesResult> {
  const started = Date.now()
  const active = requireSession()
  const element = active.element(message.elementId)
  if (element === undefined) {
    throw new IfcParseError(
      `找不到构件「${message.elementId}」：可以用 expressID（如 40）或 22 字符 GUID 查询。`,
      'ifc-element-not-found',
    )
  }
  // 索引没建好时就地建（同步 1.4 s 级）：这条请求自然变成"等索引完成"，
  // 而 HTTP 线程仍在等 Worker 消息，不会被堵。
  ensurePropertiesReady(active)
  const propertySets = active.properties(element.id)
  return {
    element,
    propertySets,
    elapsedMs: Date.now() - started,
    indexReady: propertiesReady,
  }
}

/** 属性索引懒构建（幂等）；第一次按属性读取时触发，日志只打一次。 */
function ensurePropertiesReady(active: IfcSession): void {
  if (propertiesReady) return
  const indexStarted = Date.now()
  active.primeProperties()
  propertiesReady = true
  log(`属性索引（首次按属性读取触发）：耗时=${Date.now() - indexStarted}ms`)
}

/** 属性值与属性面板同一个显示口径：有单位时追加 ` 单位`。 */
function propertyValueText(property: IfcProperty): string {
  const value = typeof property.value === 'string' ? property.value : ''
  // 空值连同单位一起视为空：不能把 `" m"`（空值 + 单位）当成一个真实取值参与着色。
  if (value.trim() === '') return ''
  const unit = typeof property.unit === 'string' && property.unit !== '' ? ` ${property.unit}` : ''
  return `${value}${unit}`
}

/**
 * 属性目录：全模型不同的 (属性集, 属性名) 及其覆盖构件数。
 *
 * 只把聚合后的键返回给客户端，不回传每个构件的属性集。扫描在 Worker 内
 * 进行（不挡 HTTP / 浏览器主线程），每 1024 个构件让出一次事件循环，几何
 * 分页/其它请求仍能穿插处理；结果按会话缓存，重复打开着色对话框不再重扫。
 */
async function handlePropertyCatalog(): Promise<WorkerPropertyCatalogResult> {
  const started = Date.now()
  const active = requireSession()
  ensurePropertiesReady(active)
  if (allElements.length > PROPERTY_CATALOG_MAX_ELEMENTS) {
    throw new IfcParseError(
      `模型有 ${allElements.length} 个构件，超过属性目录扫描上限 ${PROPERTY_CATALOG_MAX_ELEMENTS} 个；` +
        '请先裁剪/过滤模型，或改用按类型着色。',
      'property-catalog-too-many-elements',
    )
  }
  if (propertyCatalogEntries !== undefined) {
    return {
      entries: propertyCatalogEntries,
      totalElements: allElements.length,
      elapsedMs: Date.now() - started,
      indexReady: propertiesReady,
    }
  }
  const counts = new Map<string, number>()
  const names = new Map<string, { propertySet: string; propertyName: string }>()
  for (let index = 0; index < allElements.length; index += 1) {
    if (index > 0 && index % 1024 === 0) {
      await yieldToEventLoop()
      if (session !== active) {
        throw new IfcParseError('按属性读取期间 IFC 会话已切换。', 'session-closed')
      }
    }
    const element = allElements[index]
    if (element === undefined) continue
    const seen = new Set<string>()
    for (const set of active.properties(element.id)) {
      const propertySet = typeof set.name === 'string' ? set.name : ''
      if (propertySet === '') continue
      for (const property of set.properties) {
        const propertyName = typeof property.name === 'string' ? property.name : ''
        if (propertyName === '') continue
        const key = `${propertySet}\u0000${propertyName}`
        if (seen.has(key)) continue
        seen.add(key)
        counts.set(key, (counts.get(key) ?? 0) + 1)
        if (!names.has(key)) names.set(key, { propertySet, propertyName })
      }
    }
  }
  if (session !== active) {
    throw new IfcParseError('按属性读取期间 IFC 会话已切换。', 'session-closed')
  }
  const entries: WorkerPropertyCatalogEntry[] = []
  for (const [key, elementCount] of counts) {
    const name = names.get(key)
    if (name === undefined) continue
    entries.push({ propertySet: name.propertySet, propertyName: name.propertyName, elementCount })
  }
  entries.sort((left, right) => {
    if (left.propertySet !== right.propertySet) {
      return left.propertySet < right.propertySet ? -1 : 1
    }
    if (left.propertyName !== right.propertyName) {
      return left.propertyName < right.propertyName ? -1 : 1
    }
    return 0
  })
  propertyCatalogEntries = entries
  return {
    entries,
    totalElements: allElements.length,
    elapsedMs: Date.now() - started,
    indexReady: propertiesReady,
  }
}

/**
 * 一页属性值：把每个构件在该 (属性集, 属性名) 下的原始值列出来。
 *
 * 缺失属性的构件也返回条目（`values: []`），客户端不用猜"没返回的是缺失还是
 * 没翻到页"。每页上限由 Worker 硬钳到 1000，响应大小只与页大小 × 该属性
 * 重复次数相关，不随模型总属性量增长。
 */
function handlePropertyValues(
  message: Extract<WorkerRequest, { type: 'property-values' }>,
): WorkerPropertyValuesResult {
  const started = Date.now()
  const active = requireSession()
  ensurePropertiesReady(active)
  const total = allElements.length
  const rawOffset = Number.isFinite(message.offset) ? Math.trunc(message.offset) : 0
  const offset = Math.max(0, Math.min(total, rawOffset))
  const rawLimit = Number.isFinite(message.limit) ? Math.trunc(message.limit) : 0
  const limit = Math.max(0, Math.min(PROPERTY_VALUES_MAX_LIMIT, rawLimit))
  const end = Math.min(total, offset + limit)
  const entries: WorkerPropertyValueEntry[] = []
  for (let index = offset; index < end; index += 1) {
    const element = allElements[index]
    if (element === undefined) continue
    const values: string[] = []
    for (const set of active.properties(element.id)) {
      if (set.name !== message.propertySet) continue
      for (const property of set.properties) {
        if (property.name === message.propertyName) values.push(propertyValueText(property))
      }
    }
    entries.push({ elementId: element.id, values })
  }
  return {
    total,
    offset,
    limit,
    entries,
    elapsedMs: Date.now() - started,
    indexReady: propertiesReady,
  }
}

/** 让出 Worker 事件循环一轮（属性目录扫描期间允许几何分页等请求插入）。 */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

function handleStatus(): WorkerStatusResult {
  const active = requireView()
  const status = active.geometryStatus()
  const report = partitionReport()
  return {
    status,
    pending: !status.complete,
    diagnostics: active.diagnostics(),
    streaming,
    ...(report === undefined ? {} : { partitions: report }),
  }
}

function handleClose(): { closed: boolean } {
  const had = session !== undefined
  generation += 1
  epoch += 1
  streamStartedAt = 0
  const previous = session
  const previousView = view
  session = undefined
  view = undefined
  merged = undefined
  storeyByElement = undefined
  ordinals = undefined
  ownPartitionDone = false
  pendingFallbacks.length = 0
  fallbackRunning = false
  propertiesReady = false
  propertiesScheduled = false
  allElements = []
  propertyCatalogEntries = undefined
  streaming = false
  streamComplete = false
  previousView?.close()
  if (previousView !== previous) previous?.close()
  // 唤醒所有等待者：它们会在下一轮看到 session===undefined 后收尾。
  notifyProgress(0)
  return { closed: had }
}

/** 回复一条成功响应。 */
function reply(message: WorkerResponse): void {
  port.postMessage(message)
}

async function dispatch(message: WorkerRequest): Promise<void> {
  try {
    if (message.type === 'open') {
      const result = await handleOpen(message)
      reply({ id: message.id, type: 'open', ok: true, result })
      return
    }
    if (message.type === 'close') {
      reply({ id: message.id, type: 'close', ok: true, result: handleClose() })
      return
    }
    if (message.type === 'properties') {
      reply({ id: message.id, type: 'properties', ok: true, result: await handleProperties(message) })
      return
    }
    if (message.type === 'property-catalog') {
      reply({
        id: message.id,
        type: 'property-catalog',
        ok: true,
        result: await handlePropertyCatalog(),
      })
      return
    }
    if (message.type === 'property-values') {
      reply({
        id: message.id,
        type: 'property-values',
        ok: true,
        result: handlePropertyValues(message),
      })
      return
    }
    if (message.type === 'geometry') {
      reply({ id: message.id, type: 'geometry', ok: true, result: await handleGeometry(message) })
      return
    }
    if (message.type === 'partition-chunks') {
      reply({ id: message.id, type: 'partition-ack', ok: true, result: handlePartitionChunks(message) })
      return
    }
    if (message.type === 'partition-done') {
      reply({ id: message.id, type: 'partition-ack', ok: true, result: handlePartitionDone(message) })
      return
    }
    if (message.type === 'partition-fallback') {
      reply({ id: message.id, type: 'partition-ack', ok: true, result: handlePartitionFallback(message) })
      return
    }
    reply({ id: message.id, type: 'status', ok: true, result: handleStatus() })
  } catch (error) {
    // 分区通道的失败不能冒充 open/geometry 的失败：它只是"这条分区消息没处理"，
    // 协调器会按超时/崩溃走补做。错误类型统一报成 status，由主线程记日志。
    const type =
      message.type === 'partition-chunks' ||
      message.type === 'partition-done' ||
      message.type === 'partition-fallback'
        ? 'status'
        : message.type
    reply({ id: message.id, type, ok: false, error: toErrorPayload(error) })
  }
}

port.on('message', (message: WorkerRequest) => {
  void dispatch(message)
})

/** 握手：主线程收到 ready 之后才发第一条请求（见 worker-protocol.ts 的注释）。 */
reply({ id: 0, type: 'ready' })

/** 文件身份：dev+ino+size+mtime。任一项变化都说明两次 I/O 之间文件变了。 */
function fileIdentity(info: {
  readonly dev: number | bigint
  readonly ino: number | bigint
  readonly size: number
  readonly mtimeMs: number
}): string {
  return `${String(info.dev)}:${String(info.ino)}:${info.size}:${info.mtimeMs}`
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0 B'
  if (value < 1024) return `${Math.round(value)} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}
