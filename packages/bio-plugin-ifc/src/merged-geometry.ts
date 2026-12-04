/**
 * 分区几何的**合并会话**（M3-L）。
 *
 * ## 为什么需要它
 *
 * N 个进程各自只三角化一份产品（默认均分；生产用 `[1,2,…]` 权重让主进程少拿，
 * 见 `bio-ifc-webifc` 的 `partition.ts`），
 * 但对外只有一份几何缓存：`geometry(offset, limit)` 的分页语义、`geometryStatus()`
 * 的 `cached/complete`、以及写磁盘缓存的 `writeIfcCache()` 全都要求"一个会话、
 * 一份有序 chunk 列表"。本类就是把 N 条分区流归并成那一份列表的会话实现：
 * 元数据/属性/诊断全部委托给主 Worker 的 web-ifc 会话，几何读接口走合并结果。
 *
 * ## 合并顺序（稳定排序键）
 *
 * 键 = （全局产品序号 `order`，构件内 chunk 序号 `chunkIndex`）：
 *
 *  - `order` 是产品在 `geometryProductIDs()` 里的下标，也就是**单进程流会按什么
 *    顺序吐出这个构件**。每个分区流内部已经按 `order` 升序（分区是按下标均分
 *    或加权轮询切的，两种都保持下标顺序），所以合并就是一个 k 路归并；
 *  - `chunkIndex` 只在"同一个构件的多个 chunk"之间起作用，并且只用于回退重做
 *    时的去重（见下）。
 *
 * 结果：合并后的 chunk 序列与单进程冷跑**逐块相同**（同样的 elementId、同样的
 * positions/indices 字节），因此
 *  - 磁盘缓存条目不会因为"这次用了几个 Worker"而重建；
 *  - 客户端翻页看到的顺序与 M2 一致。
 *
 * 为什么不用"先到先服务"：那样顺序取决于哪个 Worker 快，缓存条目会在两次冷跑
 * 之间不必要地重建，客户端"按楼层惰性拉取"的假设也会失效。
 *
 * ## 回退重做的去重
 *
 * 辅助 Worker 崩溃/超时后，主 Worker 会**从头**重做那个分区（`restart(index)`）。
 * 崩溃前已经交付的 chunk 可能已经合并出去并被客户端读走，不能撤回；因此合并
 * 器记住每个分区"已合并到的键"，重做流里键 ≤ 它的 chunk 一律丢弃。这样
 * "交付了一半再重做"与"一次做完"的结果完全一致。
 */

import { IfcParseError } from '@building-in-one/bio-ifc'
import type {
  IfcDiagnostic,
  IfcElement,
  IfcGeometryStatus,
  IfcMeshChunk,
  IfcPropertySet,
  IfcSession,
  IfcSpatialNode,
  IfcSummary,
} from '@building-in-one/bio-ifc'

/** 分区状态：`pending` = 还没开始，`streaming` = 正在产出，`done` = 已交付完。 */
export type PartitionState = 'pending' | 'streaming' | 'done'

/** 一个分区的来源：主 Worker 自己 / 辅助 Worker / 主 Worker 回退补做。 */
export type PartitionSource = 'main' | 'aux' | 'fallback'

/** 单个分区的进度与耗时（HTTP 头/日志/验收表都读它）。 */
export interface PartitionProgress {
  readonly index: number
  readonly state: PartitionState
  readonly source: PartitionSource | undefined
  /** 本分区已合并出去的 chunk 数（不含还在排队的）。 */
  readonly chunks: number
  readonly vertices: number
  readonly triangles: number
  /** 打开+解析耗时（毫秒）；辅助 Worker 才有，主 Worker 的解析与元数据共用。 */
  readonly openMs: number | undefined
  /** 三角化耗时（毫秒）。 */
  readonly triangulateMs: number | undefined
  /** 该进程峰值 RSS（字节）。 */
  readonly peakRssBytes: number | undefined
}

/** 整个分区作业的报告。 */
export interface PartitionReport {
  /** 分区总数（= 实际参与三角化的进程数）。 */
  readonly total: number
  /** 是否全部分区都已完成并合并完。 */
  readonly complete: boolean
  /** 已合并的 chunk 总数。 */
  readonly mergedChunks: number
  /** 从第一个分区开始到"现在/完成"的墙钟毫秒。 */
  readonly elapsedMs: number
  readonly partitions: readonly PartitionProgress[]
}

/** `markDone()` 带上来的收尾信息。 */
export interface PartitionDoneInfo {
  readonly openMs?: number
  readonly triangulateMs?: number
  readonly peakRssBytes?: number
  /** 该分区产出的诊断（辅助 Worker 的诊断要并进来，否则客户端看不到）。 */
  readonly diagnostics?: readonly IfcDiagnostic[]
}

interface PartitionQueue {
  /** 排队等待合并的 chunk（键与 chunk 一一对应，先进先出）。 */
  readonly orders: number[]
  readonly chunkIndexes: number[]
  readonly chunks: IfcMeshChunk[]
  /** 下一个待合并元素在队列里的下标（用游标而不是 `shift()`，避免 O(n²)）。 */
  cursor: number
  state: PartitionState
  source: PartitionSource | undefined
  /** 已合并到的键：重做流里 ≤ 它的 chunk 会被丢弃。 */
  emittedOrder: number
  emittedChunkIndex: number
  /** 本分区已合并出去的 chunk 数（不含还在排队的）。 */
  emittedChunks: number
  vertices: number
  triangles: number
  openMs: number | undefined
  triangulateMs: number | undefined
  peakRssBytes: number | undefined
}

/** 一个分区的"开始"信息（`markStarted`）。 */
export interface PartitionStartInfo {
  readonly source: PartitionSource
  readonly openMs?: number
  readonly peakRssBytes?: number
}

export class MergedGeometrySession implements IfcSession {
  readonly #base: IfcSession
  readonly #total: number
  readonly #now: () => number
  readonly #queues: PartitionQueue[] = []
  /** 合并后的唯一有序缓存；`geometry()` 直接切片。 */
  readonly #merged: IfcMeshChunk[] = []
  #vertexCount = 0
  #triangleCount = 0
  #startedAt: number | undefined
  #finishedAt: number | undefined
  #streamStarted = false
  #closed = false
  /** 辅助 Worker/回退带来的诊断；与主会话诊断按 code+message 去重。 */
  readonly #extraDiagnostics: IfcDiagnostic[] = []
  readonly #diagnosticKeys = new Set<string>()

  constructor(base: IfcSession, total: number, now: () => number = () => Date.now()) {
    if (!Number.isInteger(total) || total < 1) {
      throw new IfcParseError(
        `分区总数必须是 ≥1 的整数（实际 ${String(total)}）。`,
        'geometry-partition-invalid',
      )
    }
    this.#base = base
    this.#total = total
    this.#now = now
    for (let index = 0; index < total; index += 1) {
      this.#queues.push({
        orders: [],
        chunkIndexes: [],
        chunks: [],
        cursor: 0,
        state: 'pending',
        source: undefined,
        emittedOrder: -1,
        emittedChunkIndex: -1,
        emittedChunks: 0,
        vertices: 0,
        triangles: 0,
        openMs: undefined,
        triangulateMs: undefined,
        peakRssBytes: undefined,
      })
    }
  }

  /** 分区总数。 */
  get total(): number {
    return this.#total
  }

  /** 是否全部分区都已交付且合并完。 */
  get complete(): boolean {
    for (const queue of this.#queues) {
      if (queue.state !== 'done') return false
      if (queue.cursor < queue.chunks.length) return false
    }
    return true
  }

  /** 已合并的 chunk 数。 */
  get mergedCount(): number {
    return this.#merged.length
  }

  /** 标记分区开始（记录来源，便于日志/HTTP 头区分主/辅/回退）。 */
  markStarted(index: number, info: PartitionStartInfo): void {
    const queue = this.#queue(index)
    if (queue.state === 'done') return
    queue.state = 'streaming'
    queue.source = info.source
    if (info.openMs !== undefined) queue.openMs = info.openMs
    if (info.peakRssBytes !== undefined) queue.peakRssBytes = info.peakRssBytes
    if (this.#startedAt === undefined) this.#startedAt = this.#now()
  }

  /**
   * 交付一个 chunk。返回这次调用之后**新合并出去**的 chunk 数（调用方据此决定
   * 要不要唤醒等待中的几何页请求）。
   *
   * `order`/`chunkIndex` 由发送方按 `geometryProductIDs()` 算出；同分区内必须
   * 按 `order` 升序交付（分区流天然满足）。
   */
  push(index: number, order: number, chunkIndex: number, chunk: IfcMeshChunk): number {
    this.#assertOpen()
    const queue = this.#queue(index)
    if (this.#startedAt === undefined) this.#startedAt = this.#now()
    if (queue.state === 'pending') {
      queue.state = 'streaming'
      queue.source = queue.source ?? 'aux'
    }
    if (queue.state === 'done') {
      // 完成的分区不该再有数据：辅助 Worker 在"已放弃"之后迟到的一条消息。
      // 丢弃而不是报错，否则一条迟到消息会把整次打开打成失败。
      return 0
    }
    // 去重：键 ≤ 已合并到的键，说明这是回退重做流里重复交付的部分。
    if (
      order < queue.emittedOrder ||
      (order === queue.emittedOrder && chunkIndex <= queue.emittedChunkIndex)
    ) {
      return 0
    }
    queue.orders.push(order)
    queue.chunkIndexes.push(chunkIndex)
    queue.chunks.push(chunk)
    return this.#drain()
  }

  /**
   * 分区回退重做：清掉这个分区还在排队的 chunk，并把它标回 `streaming`。
   *
   * 为什么可以放心清：重做流会从头产出同样的 chunk，排队中的那些会被重新交付；
   * 而"已经合并出去"的那部分由键去重挡住，不会重复。
   */
  restart(index: number, source: PartitionSource = 'fallback'): void {
    const queue = this.#queue(index)
    queue.orders.length = 0
    queue.chunkIndexes.length = 0
    queue.chunks.length = 0
    queue.cursor = 0
    if (queue.state !== 'done') {
      queue.state = 'streaming'
      queue.source = source
    }
  }

  /** 标记分区交付完毕（可带耗时/峰值内存/诊断）。 */
  markDone(index: number, info: PartitionDoneInfo = {}): number {
    const queue = this.#queue(index)
    if (info.openMs !== undefined) queue.openMs = info.openMs
    if (info.triangulateMs !== undefined) queue.triangulateMs = info.triangulateMs
    if (info.peakRssBytes !== undefined) queue.peakRssBytes = info.peakRssBytes
    if (info.diagnostics !== undefined) this.addDiagnostics(info.diagnostics)
    queue.state = 'done'
    const emitted = this.#drain()
    if (this.complete && this.#finishedAt === undefined) this.#finishedAt = this.#now()
    return emitted
  }

  /** 并入诊断（辅助 Worker / 回退）；按 code+message 去重。 */
  addDiagnostics(diagnostics: readonly IfcDiagnostic[]): void {
    for (const diagnostic of diagnostics) {
      const key = `${diagnostic.code}\u0000${diagnostic.message}`
      if (this.#diagnosticKeys.has(key)) continue
      this.#diagnosticKeys.add(key)
      this.#extraDiagnostics.push(diagnostic)
    }
  }

  /** 分区报告（进度/耗时/峰值内存）。 */
  report(): PartitionReport {
    const partitions: PartitionProgress[] = this.#queues.map((queue, index) => ({
      index,
      state: queue.state,
      source: queue.source,
      chunks: queue.emittedChunks,
      vertices: queue.vertices,
      triangles: queue.triangles,
      openMs: queue.openMs,
      triangulateMs: queue.triangulateMs,
      peakRssBytes: queue.peakRssBytes,
    }))
    const elapsedMs =
      this.#startedAt === undefined
        ? 0
        : (this.#finishedAt ?? this.#now()) - this.#startedAt
    return {
      total: this.#total,
      complete: this.complete,
      mergedChunks: this.#merged.length,
      elapsedMs,
      partitions,
    }
  }

  // ── IfcSession：几何走合并缓存，其余委托给主会话 ──────────────────

  summary(): IfcSummary {
    return this.#base.summary()
  }

  tree(): IfcSpatialNode {
    return this.#base.tree()
  }

  elements(offset?: number, limit?: number): readonly IfcElement[] {
    return this.#base.elements(offset, limit)
  }

  element(id: string): IfcElement | undefined {
    return this.#base.element(id)
  }

  properties(id: string): readonly IfcPropertySet[] {
    return this.#base.properties(id)
  }

  primeProperties(): void {
    this.#base.primeProperties()
  }

  geometryProductIDs(): readonly number[] {
    const base = this.#base
    if (base.geometryProductIDs === undefined) {
      throw new IfcParseError(
        '底层会话不提供 geometryProductIDs()，无法为分区产物计算排序键。',
        'geometry-partition-unsupported',
      )
    }
    return base.geometryProductIDs()
  }

  geometry(offset?: number, limit?: number): readonly IfcMeshChunk[] {
    this.#assertOpen()
    return paginate(this.#merged, offset, limit)
  }

  geometryStatus(): IfcGeometryStatus {
    this.#assertOpen()
    const complete = this.complete
    const elapsedMs =
      this.#startedAt === undefined
        ? 0
        : (this.#finishedAt ?? this.#now()) - this.#startedAt
    return {
      ready: this.#merged.length > 0,
      cached: this.#merged.length,
      complete,
      ...(this.#startedAt === undefined
        ? {}
        : {
            stats: {
              chunkCount: this.#merged.length,
              vertexCount: this.#vertexCount,
              triangleCount: this.#triangleCount,
              elapsedMs,
              complete,
            },
          }),
    }
  }

  /**
   * 合并完成之后可以按顺序把缓存整份流出去（写缓存/导出用）。
   *
   * 分区模式下几何由协调器合并，**没有**"单消费者流"这回事，所以这里只支持
   * "合并完成后读一遍"；未完成时调用直接抛错，而不是给出一条会半途中断的流。
   */
  async *streamGeometry(): AsyncIterable<IfcMeshChunk> {
    this.#assertOpen()
    if (this.#streamStarted) {
      throw new IfcParseError(
        '这个会话的几何流已经启动过；流只能由一个消费者启动一次，后续请用 geometry() 读缓存、geometryStatus() 看进度。',
        'geometry-already-streaming',
      )
    }
    this.#streamStarted = true
    if (!this.complete) {
      throw new IfcParseError(
        '分区几何尚未全部合并完成，不能启动 streamGeometry；请用 geometry()/geometryStatus() 读合并缓存。',
        'geometry-not-complete',
      )
    }
    for (const chunk of this.#merged) yield chunk
  }

  diagnostics(): readonly IfcDiagnostic[] {
    const base = this.#base.diagnostics()
    if (this.#extraDiagnostics.length === 0) return base
    const seen = new Set<string>()
    const merged: IfcDiagnostic[] = []
    for (const diagnostic of [...base, ...this.#extraDiagnostics]) {
      const key = `${diagnostic.code}\u0000${diagnostic.message}`
      if (seen.has(key)) continue
      seen.add(key)
      merged.push(diagnostic)
    }
    return merged
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#base.close()
  }

  // ── 内部 ──────────────────────────────────────────────────────────

  /**
   * k 路归并：只要"每个未完成分区都有排队数据"，就把键最小的那个合并出去。
   *
   * 为什么"有分区排队为空"就必须停：那个分区随时可能交付一个键更小的 chunk，
   * 先把别的合并出去就乱序了。分区 `done` 之后不再阻塞（它不会再有数据）。
   */
  #drain(): number {
    let emitted = 0
    while (true) {
      let best: PartitionQueue | undefined
      for (const queue of this.#queues) {
        const available = queue.cursor < queue.chunks.length
        if (!available) {
          if (queue.state !== 'done') return emitted
          continue
        }
        if (best === undefined) {
          best = queue
          continue
        }
        const bestOrder = best.orders[best.cursor] ?? Number.MAX_SAFE_INTEGER
        const order = queue.orders[queue.cursor] ?? Number.MAX_SAFE_INTEGER
        if (order < bestOrder) best = queue
      }
      if (best === undefined) return emitted
      const position = best.cursor
      const chunk = best.chunks[position]
      const order = best.orders[position] ?? 0
      const chunkIndex = best.chunkIndexes[position] ?? 0
      best.cursor = position + 1
      if (chunk === undefined) continue
      best.emittedOrder = order
      best.emittedChunkIndex = chunkIndex
      best.emittedChunks += 1
      best.vertices += chunk.positions.length / 3
      best.triangles += chunk.indices.length / 3
      this.#merged.push(chunk)
      this.#vertexCount += chunk.positions.length / 3
      this.#triangleCount += chunk.indices.length / 3
      emitted += 1
      // 队列已经排空就把数组缩回去，避免长跑时数组只增不减。
      if (best.cursor === best.chunks.length) {
        best.orders.length = 0
        best.chunkIndexes.length = 0
        best.chunks.length = 0
        best.cursor = 0
      }
    }
  }

  #queue(index: number): PartitionQueue {
    const queue = this.#queues[index]
    if (queue === undefined) {
      throw new IfcParseError(
        `分区序号 ${String(index)} 超出范围（总分区的 ${this.#total}）。`,
        'geometry-partition-invalid',
      )
    }
    return queue
  }

  #assertOpen(): void {
    if (this.#closed) {
      throw new IfcParseError('IFC 会话已关闭，不能再读取数据。', 'session-closed')
    }
  }
}

/** 与契约的 `paginate` 同语义（越界返回空数组，不抛）。 */
function paginate<T>(items: readonly T[], offset?: number, limit?: number): readonly T[] {
  const start =
    offset === undefined || !Number.isFinite(offset) ? 0 : Math.max(0, Math.trunc(offset))
  if (limit === undefined || !Number.isFinite(limit)) return items.slice(start)
  return items.slice(start, start + Math.max(0, Math.trunc(limit)))
}
