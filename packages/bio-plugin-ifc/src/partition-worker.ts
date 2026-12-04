/**
 * 辅助几何 Worker（M3-L）：**只做自己那个分区的三角化**。
 *
 * ## 为什么需要它
 *
 * 148.5 MiB 的模型，单进程三角化 17.6 s；web-ifc 是 WASM，单个 `StreamMeshes`
 * 调用是同步的，没有"分片回调"可以让出线程——所以并行只能靠多进程/多线程。
 * 实测 N=4 个进程各自解析同一份文件、只 `StreamMeshes` 自己的分区，墙钟
 * 9.65 s（比 N=6 的 10.8 s 更快，见 `geometry-workers.ts` 的表）。
 *
 * ## 它做什么、不做什么
 *
 *  - 做：读文件 → `OpenModel`（**metadata:false**，跳过空间树/构件列表/属性
 *    索引构建）→ `streamGeometry({ partition })` → 把 chunk **transfer** 给
 *    主线程（主线程再转发给主 Worker 合并）；
 *  - 不做：summary/tree/elements/properties、磁盘缓存、分页——那些都在主 Worker
 *    （`geometry-worker.ts`），辅助 Worker 只需要"算得快 + 交付得准"；
 *  - 一个辅助 Worker 只服务一个分区、一次 open：分区交付完就被主线程 terminate，
 *    WASM 堆随之还给系统（这是"关闭/重开释放内存"的关键）。
 *
 * ## 为什么 chunk 用 transfer 而不是结构化克隆
 *
 * 32031 个 chunk / 81 MiB 顶点索引数据。transfer 只是把 ArrayBuffer 的所有权
 * 挪过去（零拷贝），克隆则要再复制一份并在两边各留一份。辅助 Worker 交付完
 * 就退出，缓存的唯一所有者必须是主 Worker。
 */

import { readFile } from 'node:fs/promises'
import { parentPort, workerData } from 'node:worker_threads'
import type { MessagePort } from 'node:worker_threads'

import type { IfcDiagnostic, IfcMeshChunk, IfcParser, IfcSession } from '@building-in-one/bio-ifc'

// 注意：这里刻意从 `./partition` 子路径导入，而不是包根入口。
// 包根会连带加载 parser → web-ifc（实测 ~470 ms 模块解析）；那会推迟辅助 Worker
// 处理 `start` 消息的时刻，而这段时间正落在冷打开的关键路径上（M3-L2）。
// 只做纯函数划分/序号计算，不需要 web-ifc。
import {
  partitionWeights,
  productOrdinalMap,
  selectPartitionIds,
} from '@building-in-one/bio-ifc-webifc/partition'

import type {
  AuxWorkerData,
  AuxWorkerRequest,
  AuxWorkerResponse,
  PartitionChunk,
  WorkerOpenSource,
} from './worker-protocol.ts'

if (parentPort === null) {
  throw new Error('partition-worker 只能作为 node:worker_threads Worker 启动。')
}
const port: MessagePort = parentPort

const data = workerData as AuxWorkerData
const INDEX = data.index
const TOTAL = data.total
const LOG_ENABLED = data.log !== false
const CRASH_AFTER_CHUNKS = data.crashAfterChunks

/** 一批最多攒多少个 chunk / 多少字节：太大则首包延迟高，太小则消息开销大。 */
const BATCH_CHUNKS = 64
const BATCH_BYTES = 4 * 1024 * 1024

function log(message: string): void {
  if (!LOG_ENABLED) return
  const usage = process.memoryUsage()
  console.log(
    `[bio-ifc-aux#${INDEX}] ${message}；RSS=${formatBytes(usage.rss)}，heap=${formatBytes(usage.heapUsed)}`,
  )
}

function reply(message: AuxWorkerResponse, transfer: readonly ArrayBuffer[] = []): void {
  port.postMessage(message, [...transfer])
}

/** web-ifc 解析器懒加载：辅助 Worker 起来后要等主线程的 `start` 才真正干活。 */
let parserPromise: Promise<IfcParser> | undefined

function getParser(): Promise<IfcParser> {
  if (parserPromise === undefined) {
    parserPromise = (async () => {
      const { createWebIfcParser } = await import('@building-in-one/bio-ifc-webifc')
      return createWebIfcParser()
    })().catch((error: unknown) => {
      parserPromise = undefined
      throw error
    })
  }
  return parserPromise
}

let peakRss = process.memoryUsage().rss

function sampleRss(): void {
  const rss = process.memoryUsage().rss
  if (rss > peakRss) peakRss = rss
}

async function readSource(source: WorkerOpenSource): Promise<Uint8Array> {
  if (source.kind === 'bytes') return new Uint8Array(source.bytes)
  return new Uint8Array(await readFile(source.path))
}

interface Batch {
  chunks: PartitionChunk[]
  bytes: number
}

function flush(batch: Batch): void {
  if (batch.chunks.length === 0) return
  // 同一个 buffer 只 transfer 一次（重复 transfer 会抛 DataCloneError）。
  const buffers = new Set<ArrayBuffer>()
  for (const chunk of batch.chunks) {
    buffers.add(chunk.positions.buffer as ArrayBuffer)
    buffers.add(chunk.indices.buffer as ArrayBuffer)
    if (chunk.normals !== undefined) buffers.add(chunk.normals.buffer as ArrayBuffer)
  }
  reply({ type: 'aux-chunks', index: INDEX, chunks: batch.chunks }, [...buffers])
  batch.chunks = []
  batch.bytes = 0
  sampleRss()
}

function toPartitionChunk(
  chunk: IfcMeshChunk,
  order: number,
  chunkIndex: number,
): PartitionChunk {
  return {
    elementId: chunk.elementId,
    positions: chunk.positions,
    indices: chunk.indices,
    ...(chunk.normals === undefined ? {} : { normals: chunk.normals }),
    ...(chunk.color === undefined ? {} : { color: chunk.color }),
    order,
    chunkIndex,
  }
}

async function run(source: WorkerOpenSource): Promise<void> {
  const openStarted = Date.now()
  // 读文件与 web-ifc 模块加载并行：模块加载 ~0.47 s、读 149 MiB ~0.35 s，串行
  // 就是白等，并行后 `parser.open` 可以提前 ~0.3 s 开始（M3-L2 实测）。
  const parserPromise = getParser()
  const bytes = await readSource(source)
  const parser = await parserPromise
  // metadata:false（M3-L2）：辅助 Worker 从不对外提供 summary/tree/elements，
  // 跳过元数据构建可省掉一次"逐产品读行"（本机 148.5 MiB 模型约 0.9 s），
  // 几何流（含分区）完全不受影响。
  const session: IfcSession = await parser.open(bytes, { metadata: false })
  const openMs = Date.now() - openStarted
  sampleRss()

  let productCount = 0
  let partitionCount = 0
  let chunks = 0
  let vertices = 0
  let triangles = 0
  let diagnostics: readonly IfcDiagnostic[] = []
  const triangulateStarted = Date.now()
  try {
    if (session.geometryProductIDs === undefined) {
      throw new Error('解析器不提供 geometryProductIDs()，无法分区。')
    }
    const allIds = session.geometryProductIDs()
    productCount = allIds.length
    const ordinals = productOrdinalMap(allIds)
    // 划分规则必须与主 Worker 完全一致（均分或加权轮询都走 selectPartitionIds），
    // 否则"本分区产品数"只是日志里的错数字，真正的流还用错权重切分。
    const weights = partitionWeights(TOTAL)
    partitionCount = selectPartitionIds(allIds, { index: INDEX, total: TOTAL, weights }).length
    reply({ type: 'aux-open', index: INDEX, openMs, productCount, partitionCount })
    log(
      `分区就绪：产品=${productCount}，本分区=${partitionCount}，解析=${openMs}ms`,
    )

    const batch: Batch = { chunks: [], bytes: 0 }
    let lastElement = ''
    let chunkIndex = -1
    for await (const chunk of session.streamGeometry({
      partition: { index: INDEX, total: TOTAL, weights },
    })) {
      const order = ordinals.get(Number(chunk.elementId))
      if (order === undefined) {
        // 正常情况下不可能发生（chunk 的 elementId 一定来自产品表）；真发生了
        // 必须报错而不是"随便给个序号"，否则合并顺序会悄悄错掉。
        throw new Error(`构件 #${chunk.elementId} 不在产品表里，无法计算合并排序键。`)
      }
      if (chunk.elementId !== lastElement) {
        lastElement = chunk.elementId
        chunkIndex = 0
      } else {
        chunkIndex += 1
      }
      batch.chunks.push(toPartitionChunk(chunk, order, chunkIndex))
      batch.bytes +=
        chunk.positions.byteLength +
        chunk.indices.byteLength +
        (chunk.normals === undefined ? 0 : chunk.normals.byteLength)
      chunks += 1
      vertices += chunk.positions.length / 3
      triangles += chunk.indices.length / 3
      if (batch.chunks.length >= BATCH_CHUNKS || batch.bytes >= BATCH_BYTES) flush(batch)
      // 故障注入（仅测试）：模拟辅助 Worker 中途崩溃。
      if (CRASH_AFTER_CHUNKS !== undefined && chunks >= CRASH_AFTER_CHUNKS) {
        flush(batch)
        log(`故障注入：交付 ${chunks} 个 chunk 后崩溃`)
        process.exit(7)
      }
    }
    flush(batch)
    diagnostics = session.diagnostics()
  } finally {
    // 交付完就释放 WASM 模型：辅助 Worker 马上会被 terminate，提前还内存更干净。
    try {
      session.close()
    } catch {
      // 关闭失败无补救手段。
    }
  }
  const triangulateMs = Date.now() - triangulateStarted
  sampleRss()
  reply({
    type: 'aux-done',
    index: INDEX,
    chunks,
    vertices,
    triangles,
    openMs,
    triangulateMs,
    peakRssBytes: peakRss,
    diagnostics,
  })
  log(`分区完成：chunk=${chunks}，顶点=${vertices}，三角形=${triangles}，三角化=${triangulateMs}ms`)
}

port.on('message', (message: AuxWorkerRequest) => {
  if (message.type === 'abort') {
    process.exit(0)
  }
  if (message.type === 'start') {
    void run(message.source).catch((error: unknown) => {
      const text = error instanceof Error ? error.message : String(error)
      log(`分区失败：${text}`)
      reply({ type: 'aux-failed', index: INDEX, message: text })
    })
  }
})

// 主线程/主 Worker 被 terminate 时 port 会关闭：辅助 Worker 不能变成孤儿线程
// （它还占着 ~600 MB 的 WASM 堆）。
port.on('close', () => {
  process.exit(0)
})

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0 B'
  if (value < 1024) return `${Math.round(value)} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}
