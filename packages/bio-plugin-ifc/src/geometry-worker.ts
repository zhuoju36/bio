/**
 * 几何/会话 Worker（M2）。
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
 * ## 启动顺序（为什么 open 之后才开流）
 *
 * 1. 收到 `open` → 解析 → 回 `open` 结果（主线程这才拿到 summary/tree/elements）；
 * 2. `setImmediate` 启动 `streamGeometry()`，chunk 边产出边进会话缓存；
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

import { readFile } from 'node:fs/promises'
import { parentPort, workerData } from 'node:worker_threads'
import type { MessagePort } from 'node:worker_threads'

import { IfcParseError } from '@building-in-one/bio-ifc'
import type {
  IfcGeometryStatus,
  IfcMeshChunk,
  IfcParser,
  IfcSession,
} from '@building-in-one/bio-ifc'
import {
  defaultIfcCacheDir,
  hashBytes,
  hashFile,
  openIfcCache,
  writeIfcCache,
} from '@building-in-one/bio-ifc-webifc/cache'
import type { IfcCacheKey } from '@building-in-one/bio-ifc-webifc/cache'

import type {
  SerializedChunk,
  WorkerErrorPayload,
  WorkerGeometryPage,
  WorkerOpenResult,
  WorkerPropertiesResult,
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
/** 每 open 一次 +1：迟到的流/等待者据此判断自己是不是"上一代"。 */
let generation = 0
/** 后台属性索引是否已建好。 */
let propertiesReady = false
/** 是否已排过属性索引（避免每个 chunk 都排一次定时器）。 */
let propertiesScheduled = false
/** 几何流状态（与会话的 stream 分开记，用于日志/首包判断）。 */
let streaming = false
let streamComplete = false
/** 开流时刻（Date.now）；0 表示还没开始。 */
let streamStartedAt = 0
let firstChunkAt = 0
let firstPageAt = 0
/** 三角化开始时的内存基线，用于统计差值与日志。 */
let streamRssBefore = 0
let streamHeapBefore = 0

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
  console.log(
    `[bio-ifc-worker] ${message}；RSS=${formatBytes(usage.rss)}，heap=${formatBytes(usage.heapUsed)}`,
  )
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
    const active = session
    if (active === undefined) return
    if (generation !== forGeneration) return
    const status = active.geometryStatus()
    if (offset < status.cached || status.complete) return
    const remaining = deadline - Date.now()
    if (remaining <= 0) return
    await waitForProgress(forGeneration, Math.min(remaining, 500))
  }
}

/** 等到后台流结束（BIFC1 旧语义）；会话换代/关闭/超时都提前返回。 */
async function waitUntilComplete(forGeneration: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (true) {
    const active = session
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

/** 会话缓存里的一页 + 进度；两个版本（v1/v2）共用。 */
function readGeometryPage(
  active: IfcSession,
  offset: number,
  limit: number,
  withNormals: boolean,
  startedAt: number,
  waited: boolean,
  waitedForComplete: boolean,
): WorkerGeometryPage {
  const status = active.geometryStatus()
  const chunks = active.geometry(offset, limit)
  if (chunks.length > 0 && firstPageAt === 0) {
    firstPageAt = Date.now()
    log(
      `首个几何页已返回：offset=${offset}，chunks=${chunks.length}，` +
        `开流后 ${streamStartedAt === 0 ? 0 : firstPageAt - streamStartedAt}ms，cached=${status.cached}`,
    )
    maybeScheduleProperties()
  }
  const stats = statsFor(status)
  return {
    chunks: chunks.map((chunk) => serializeChunk(chunk, withNormals)),
    cached: status.cached,
    complete: status.complete,
    elapsedMs: Date.now() - startedAt,
    waited,
    ...(stats === undefined ? {} : { stats }),
    diagnostics: active.diagnostics(),
    waitedForComplete,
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

function toErrorPayload(error: unknown): WorkerErrorPayload {
  if (error instanceof IfcParseError) {
    // 与 http.ts 的映射保持同一口径：会话已关闭是"状态变了"（409），其余是输入问题（400）。
    const status = error.code === 'session-closed' || error.code === 'no-session' ? 409 : 400
    return { code: error.code, status, message: error.message }
  }
  const message = error instanceof Error ? error.message : String(error)
  return { code: 'ifc-worker-failed', status: 500, message: `IFC Worker 处理失败：${message}` }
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
 */
async function handleOpen(
  message: Extract<WorkerRequest, { type: 'open' }>,
): Promise<WorkerOpenResult> {
  const started = Date.now()
  const cacheEnabled = CACHE_DIR !== undefined
  let bytes: Uint8Array | undefined
  let key: IfcCacheKey | undefined
  let hashMs: number | undefined

  if (message.source.kind === 'path') {
    if (cacheEnabled) {
      const hashStarted = Date.now()
      try {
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
      return installCachedSession(message, cached.session, key, hashMs, started)
    }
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
    // 读到的。两次读之间文件被替换/改写的概率极低，但一旦发生，按旧 key 写缓存
    // 会把 A 的内容存成 B 的名字。用实际字节重算一次（冷路径多 ~0.6 s），
    // 保证"缓存 key 永远等于字节内容"。
    key = { sha256: hashBytes(bytes), size: bytes.byteLength }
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
  session = next
  generation += 1
  propertiesReady = false
  propertiesScheduled = false
  streaming = false
  streamComplete = false
  streamStartedAt = 0
  firstChunkAt = 0
  firstPageAt = 0
  streamRssBefore = 0
  streamHeapBefore = 0
  const currentGeneration = generation

  // 先回复 open：主线程要拿 summary/tree/elements 才能画第一帧；三角化随后台任务跑。
  const result: WorkerOpenResult = {
    summary: next.summary(),
    tree: next.tree(),
    elements: next.elements(),
    diagnostics: next.diagnostics(),
    sourceBytes,
    parseMs,
    cacheHit: false,
    ...(key === undefined ? {} : { cacheKey: key }),
    ...(hashMs === undefined ? {} : { hashMs }),
  }
  const usage = process.memoryUsage()
  log(
    `打开 ${message.source.kind === 'path' ? message.source.path : (message.source.name ?? '内联字节')}：` +
      `${formatBytes(result.sourceBytes)}，${result.summary.schema}，构件=${result.summary.elementCount}，` +
      `解析=${parseMs}ms${hashMs === undefined ? '' : `（含哈希 ${hashMs}ms）`}，` +
      `缓存=未命中，堆增量=${formatBytes(usage.heapUsed)}`,
  )
  previous?.close()
  // 后台开始流式三角化（不 await，open 的返回不被它拖住）。
  setImmediate(() => {
    void startStreaming(next, currentGeneration, key)
  })
  return result
}

/** 兜底：缓存关闭时没有 key，sourceBytes 仍由实际读到的字节数提供（见 handleOpen）。 */

/**
 * 缓存命中的安装流程。
 *
 * 与冷路径的关键差别：`propertiesReady = true`（属性随 manifest 落盘）、
 * `streamComplete = true`（几何已完整），且**不排任何后台任务**——命中路径
 * 没有任何 WASM 工作。
 */
function installCachedSession(
  message: Extract<WorkerRequest, { type: 'open' }>,
  cached: IfcSession,
  key: IfcCacheKey,
  hashMs: number | undefined,
  started: number,
): WorkerOpenResult {
  const previous = session
  session = cached
  generation += 1
  propertiesReady = true
  propertiesScheduled = false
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
    elements: cached.elements(),
    diagnostics: cached.diagnostics(),
    sourceBytes: key.size,
    parseMs,
    cacheHit: true,
    cacheKey: key,
    ...(hashMs === undefined ? {} : { hashMs }),
  }
  log(
    `打开（缓存命中）${message.source.kind === 'path' ? message.source.path : (message.source.name ?? '内联字节')}：` +
      `${formatBytes(key.size)}，${result.summary.schema}，构件=${result.summary.elementCount}，` +
      `准备=${parseMs}ms${hashMs === undefined ? '' : `（含哈希 ${hashMs}ms）`}，` +
      `RSS=${formatBytes(process.memoryUsage().rss)}`,
  )
  previous?.close()
  return result
}

/** Worker 侧缓存日志（与主线程日志不同前缀，便于从时间线区分线程）。 */
function cacheLog(message: string): void {
  log(message)
}

/**
 * 后台流式三角化：消费会话的 `streamGeometry()`。
 *
 * 消费动作只是"数数 + 定期让出"，chunk 由解析器直接推进会话缓存
 * （`geometry()` 读的就是它），因此不存在第二份缓存。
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
  let chunks = 0
  try {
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
  } catch (error) {
    log(`三角化异常中断：${error instanceof Error ? error.message : String(error)}`)
  } finally {
    streaming = false
    streamComplete = true
    const elapsedMs = Date.now() - startedAt
    const status = active.geometryStatus()
    log(
      `三角化完成：chunk=${status.cached}，顶点=${status.stats?.vertexCount ?? 0}，` +
        `三角形=${status.stats?.triangleCount ?? 0}，耗时=${elapsedMs}ms，` +
        `RSS ${formatBytes(streamRssBefore)}→${formatBytes(process.memoryUsage().rss)}`,
    )
    if (!propertiesScheduled) scheduleProperties(active, forGeneration)
    notifyProgress(forGeneration)
    if (cacheKey !== undefined) scheduleCacheWrite(active, forGeneration, cacheKey)
  }
}

/**
 * 三角化完成后异步写磁盘缓存。
 *
 * 为什么用 `setImmediate` 而不是直接 await：写 81 MiB + 序列化属性需要数秒，
 * 放进后台任务，`open`/几何页请求不会被它拖慢；写失败只告警。
 */
function scheduleCacheWrite(
  active: IfcSession,
  forGeneration: number,
  key: IfcCacheKey,
): void {
  if (CACHE_DIR === undefined) return
  setImmediate(() => {
    if (generation !== forGeneration || session !== active) return
    const started = Date.now()
    void writeIfcCache({
      dir: CACHE_DIR,
      key,
      session: active,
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
  // 首个几何页优先；没有页面请求时最多等 PROPERTIES_AFTER_MS 就把索引排上，
  // 免得用户一直没点几何、第一次点属性时还在等索引。
  const due =
    firstPageAt > 0 ||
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
  const active = requireSession()
  let waited = false
  if (message.waitComplete) {
    // BIFC1 旧语义：整模型三角化完再分页（老客户端就是这么用的）。
    if (!active.geometryStatus().complete) waited = true
    await waitUntilComplete(forGeneration, GEOMETRY_COMPLETE_WAIT_MS)
  } else {
    const status = active.geometryStatus()
    if (message.offset >= status.cached && !status.complete) {
      waited = true
      await waitUntilCached(message.offset, forGeneration, GEOMETRY_PAGE_WAIT_MS)
    }
  }
  // 等待期间可能换了会话：以回复时刻的会话为准。
  const current = requireSession()
  return readGeometryPage(
    current,
    message.offset,
    message.limit,
    message.normals,
    started,
    waited,
    message.waitComplete,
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
  if (!propertiesReady) {
    const indexStarted = Date.now()
    active.primeProperties()
    propertiesReady = true
    log(`属性索引（首次点击触发）：耗时=${Date.now() - indexStarted}ms`)
  }
  const propertySets = active.properties(element.id)
  return {
    element,
    propertySets,
    elapsedMs: Date.now() - started,
    indexReady: propertiesReady,
  }
}

function handleStatus(): WorkerStatusResult {
  const active = requireSession()
  const status = active.geometryStatus()
  return {
    status,
    pending: !status.complete,
    diagnostics: active.diagnostics(),
    streaming,
  }
}

function handleClose(): { closed: boolean } {
  const had = session !== undefined
  generation += 1
  streamStartedAt = 0
  const previous = session
  session = undefined
  propertiesReady = false
  propertiesScheduled = false
  streaming = false
  streamComplete = false
  previous?.close()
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
    if (message.type === 'geometry') {
      reply({ id: message.id, type: 'geometry', ok: true, result: await handleGeometry(message) })
      return
    }
    reply({ id: message.id, type: 'status', ok: true, result: handleStatus() })
  } catch (error) {
    reply({ id: message.id, type: message.type, ok: false, error: toErrorPayload(error) })
  }
}

port.on('message', (message: WorkerRequest) => {
  void dispatch(message)
})

/** 握手：主线程收到 ready 之后才发第一条请求（见 worker-protocol.ts 的注释）。 */
reply({ id: 0, type: 'ready' })

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0 B'
  if (value < 1024) return `${Math.round(value)} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}
