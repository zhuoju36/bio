/**
 * `bio-plugin-ifc` 主线程 ↔ 几何 Worker 的消息协议（**只有类型，没有运行时代码**）。
 *
 * 为什么单独一个文件：`service.ts`（HTTP 线程）与 `geometry-worker.ts`（Worker）
 * 必须对同一组消息形状达成一致，而 Worker 不能 import 主线程模块（会把 Worker
 * 代码再打一份）。纯类型文件在编译后会被完全擦除（`import type`），所以它在
 * 源码（`node --test` 下 Worker 直接跑 `.ts`）与 `dist` 里都不产生运行时依赖。
 *
 * 设计约束：
 *  - **请求带 id、响应带同一个 id**：Worker 内多条请求可以并发（例如几何流没
 *    结束时的 properties），主线程用 id 路由。
 *  - **chunk 用 TypedArray 传**：structured clone 会复制（不转移），因为 Worker
 *    缓存必须保留，不能把缓存里的 buffer transfer 掉。**例外是 M3-L 的分区
 *    通道**：辅助 Worker 的 chunk 用 transfer 传（主线程只是转发，缓存的唯一
 *    所有者是主 Worker），避免 81 MiB 的无谓复制。
 *  - **错误用稳定 code + 建议状态码**：与 `IfcApiError` 一一对应，HTTP 层不用再猜。
 *  - **epoch（M3-L）**：每次 open 一个新的 epoch。分区消息（chunk/done/fallback）
 *    都带 epoch，主 Worker 收到不匹配的 epoch 一律丢弃——否则"上一次打开的辅助
 *    Worker 迟到的一条消息"会混进新会话的合并缓存。
 */

import type {
  IfcDiagnostic,
  IfcElement,
  IfcGeometryStatus,
  IfcPropertySet,
  IfcSpatialNode,
  IfcSummary,
} from '@building-in-one/bio-ifc'

import type { PartitionReport } from './merged-geometry.ts'
import type { IfcGeometryStats } from './service.ts'

/** 跨线程传递的几何 chunk：形状与 `IfcMeshChunk` 相同（TypedArray 可结构化克隆）。 */
export interface SerializedChunk {
  readonly elementId: string
  readonly positions: Float32Array
  readonly indices: Uint32Array
  readonly normals?: Float32Array
  readonly color?: readonly [number, number, number]
}

/**
 * 带**稳定排序键**的 chunk（M3-L 分区通道）。
 *
 * `order` = 该构件在 `geometryProductIDs()` 里的下标（全局产品序号）；
 * `chunkIndex` = 它是该构件的第几个 chunk。合并方按（order, chunkIndex）做 k 路
 * 归并与回退去重，详见 `merged-geometry.ts` 的文件头。
 */
export interface PartitionChunk extends SerializedChunk {
  readonly order: number
  readonly chunkIndex: number
}

/** 文件身份（M3-P 磁盘缓存 key）：内容 sha256 + 字节数。 */
export interface WorkerCacheKey {
  readonly sha256: string
  readonly size: number
}

/** `open` 成功后一次性回传的只读模型镜像（主线程后续 summary/tree/elements 走本地缓存）。 */
export interface WorkerOpenResult {
  readonly summary: IfcSummary
  readonly tree: IfcSpatialNode
  readonly elements: readonly IfcElement[]
  readonly diagnostics: readonly IfcDiagnostic[]
  /** 文件字节数（Worker 实际读到的）。 */
  readonly sourceBytes: number
  /** Worker 内解析耗时（毫秒），用于和主线程总耗时区分。 */
  readonly parseMs: number
  /** 本次打开是否命中磁盘几何缓存（命中时 Worker 没有启动 web-ifc）。 */
  readonly cacheHit: boolean
  /** 文件身份；缓存目录关闭时可能没有（例如禁用配置）。 */
  readonly cacheKey?: WorkerCacheKey
  /** Worker 内计算 sha256 的耗时（毫秒，仅日志/诊断用）。 */
  readonly hashMs?: number
  /**
   * 实际参与三角化的 Worker 数（M3-L）。1 = 单 Worker（与 M2 行为完全一致）；
   * >1 = 主 Worker + (N-1) 个辅助 Worker。命中缓存时恒为 0（没有三角化）。
   */
  readonly geometryWorkers: number
  /** 分区作业是否真的启用了（枚举失败等极端文件会退回单 Worker 兜底）。 */
  readonly partitioned: boolean
}

/** 一页几何（版本无关：v1 与 v2 共用，差别在"是否等完成"与编码）。 */
export interface WorkerGeometryPage {
  readonly chunks: readonly SerializedChunk[]
  /** 回复时已缓存的 chunk 总数。 */
  readonly cached: number
  readonly complete: boolean
  /** 本次请求在 Worker 内等待+读取的耗时（毫秒）。 */
  readonly elapsedMs: number
  /** 是否因为"缓存还不够"而等待过（客户端据此显示"生成中"）。 */
  readonly waited: boolean
  readonly stats?: IfcGeometryStats
  readonly diagnostics: readonly IfcDiagnostic[]
  /** 是否为 v1 的"等全量完成"请求。 */
  readonly waitedForComplete: boolean
  /** 分区进度/耗时快照（M3-L；单 Worker 时省略）。 */
  readonly partitions?: PartitionReport
}

export interface WorkerPropertiesResult {
  readonly element: IfcElement
  readonly propertySets: readonly IfcPropertySet[]
  /** 从请求进 Worker 到取到属性的耗时（毫秒，含等待后台索引）。 */
  readonly elapsedMs: number
  /** 回复时属性索引是否已经建好（true 时下一次点击基本 0 ms）。 */
  readonly indexReady: boolean
}

/** 属性目录条目：某属性集/属性名在当前模型里的覆盖构件数。 */
export interface WorkerPropertyCatalogEntry {
  readonly propertySet: string
  readonly propertyName: string
  /** 至少含该属性名的构件数（含空值；用于告诉用户这条属性覆盖多广）。 */
  readonly elementCount: number
}

/**
 * 属性目录结果（按属性着色选属性用）。
 *
 * 只返回**不同的**属性集/属性名及覆盖计数，不回传每个构件的完整属性集；
 * 这样打开对话框时不会把整模型属性塞进浏览器。
 */
export interface WorkerPropertyCatalogResult {
  readonly entries: readonly WorkerPropertyCatalogEntry[]
  readonly totalElements: number
  readonly elapsedMs: number
  readonly indexReady: boolean
}

/**
 * 一页属性值：每个构件带该 `(属性集, 属性名)` 的所有原始值。
 *
 * 值是 worker 已按既有属性面板口径格式化过的字符串（可选带单位）；一个
 * 构件出现多个值时原样返回数组，客户端据此应用"值不唯一"策略。缺失属性也
 * 会有条目（`values: []`），客户端不需要再猜哪些构件没返回。
 */
export interface WorkerPropertyValueEntry {
  readonly elementId: string
  readonly values: readonly string[]
}

export interface WorkerPropertyValuesResult {
  readonly total: number
  readonly offset: number
  readonly limit: number
  readonly entries: readonly WorkerPropertyValueEntry[]
  readonly elapsedMs: number
  readonly indexReady: boolean
}

export interface WorkerStatusResult {
  readonly status: IfcGeometryStatus
  /** 后台流是否已结束（= `status.complete`，单独给出便于日志/网关判断）。 */
  readonly pending: boolean
  readonly diagnostics: readonly IfcDiagnostic[]
  /** 流是否已启动（open 之后自动启动）。 */
  readonly streaming: boolean
  /** 分区进度/耗时快照（M3-L；单 Worker 时省略）。 */
  readonly partitions?: PartitionReport
}

export interface WorkerCloseResult {
  readonly closed: boolean
}

export interface WorkerErrorPayload {
  readonly code: string
  /** 建议 HTTP 状态码（400/404/409/500/504）。 */
  readonly status: number
  readonly message: string
}

export type WorkerOpenSource =
  | { readonly kind: 'path'; readonly path: string }
  | { readonly kind: 'bytes'; readonly bytes: ArrayBuffer; readonly name?: string }

/** 分区收尾信息（主线程从辅助 Worker 收到后原样转发给主 Worker 记账）。 */
export interface PartitionDoneInfo {
  readonly openMs?: number
  readonly triangulateMs?: number
  readonly peakRssBytes?: number
  readonly diagnostics?: readonly IfcDiagnostic[]
}

export type WorkerRequest =
  | {
      readonly id: number
      readonly type: 'open'
      readonly source: WorkerOpenSource
      /**
       * 主线程算好的几何 Worker 数（M3-L）；省略或 ≤1 = 单 Worker。
       * 主 Worker 自己负责第 0 分区，其余分区由辅助 Worker 交付。
       */
      readonly partitions?: number
      /** 本次打开的 epoch；分区消息必须带同一个 epoch 才会被接受。 */
      readonly epoch?: number
    }
  | { readonly id: number; readonly type: 'close' }
  | { readonly id: number; readonly type: 'properties'; readonly elementId: string }
  | { readonly id: number; readonly type: 'property-catalog' }
  | {
      readonly id: number
      readonly type: 'property-values'
      readonly propertySet: string
      readonly propertyName: string
      readonly offset: number
      readonly limit: number
    }
  | {
      readonly id: number
      readonly type: 'geometry'
      readonly offset: number
      readonly limit: number
      /** true 时回传 normals（v1 需要；v2 默认 false）。 */
      readonly normals: boolean
      /** true = 等后台流全部完成再回页（BIFC1 的旧语义）。 */
      readonly waitComplete: boolean
      /**
       * 按楼层过滤（M2 惰性拉取）：省略 = 全量；`''` = 只返回没有
       * `storeyId` 的构件（客户端用 `storey=none`）；其它字符串 = 精确匹配
       * `IfcElement.storeyId`。分页窗口落在**过滤后**的 chunk 序列上，`cached`
       * 也按过滤后的数量算；`complete` 仍表示整个后台几何流是否结束。
       */
      readonly storey?: string
    }
  | { readonly id: number; readonly type: 'status' }
  /** 辅助 Worker 交付的一批 chunk（主线程转发，buffer 已 transfer）。 */
  | {
      readonly id: number
      readonly type: 'partition-chunks'
      readonly epoch: number
      readonly index: number
      readonly chunks: readonly PartitionChunk[]
    }
  /** 辅助 Worker 交付完毕（带耗时/峰值内存/诊断）。 */
  | {
      readonly id: number
      readonly type: 'partition-done'
      readonly epoch: number
      readonly index: number
      readonly info: PartitionDoneInfo
    }
  /**
   * 辅助 Worker 崩溃/超时：主线程要求主 Worker **单独补做**这个分区。
   * 主 Worker 会把这条请求排在"自己的第 0 分区"之后，保证最终完整。
   */
  | {
      readonly id: number
      readonly type: 'partition-fallback'
      readonly epoch: number
      readonly index: number
      readonly reason: string
    }

/**
 * Worker → 主线程。
 *
 * `ready` 用 `id: 0`：主线程发第一个请求之前必须先收到它，否则 `open` 消息
 * 可能在 Worker 的 `message` 监听器挂上之前到达而丢失（Node 的 MessagePort
 * 在没有监听器时不会为后来的监听器排队——实测会一直挂住）。
 */
export type WorkerResponse =
  | { readonly id: 0; readonly type: 'ready' }
  /**
   * open 过程中的阶段通知（M3-L）：主线程据此决定**要不要**起辅助 Worker。
   *  - `cache-hit`：命中磁盘缓存，辅助 Worker 一个都不起（命中路径完全不碰 web-ifc）；
   *  - `cache-miss`：确定要走冷路径，主线程此刻起 N-1 个辅助 Worker，让它们的
   *    解析与主 Worker 的解析**并行**（实测这是把墙钟压到 ~10 s 的关键）。
   *
   * 这是**主动推送**，不 resolve 任何在途请求（`id` 只是为了让主线程对上号）。
   */
  | {
      readonly id: number
      readonly type: 'open-stage'
      readonly stage: 'cache-hit' | 'cache-miss'
      readonly epoch: number
    }
  /**
   * 主 Worker 放弃分区（M3-L）：例如枚举 IfcProduct 失败或一个产品都没有，
   * 分区没有意义。它改用单进程全量兜底流，主线程应终止辅助 Worker。
   */
  | {
      readonly id: number
      readonly type: 'partition-reset'
      readonly epoch: number
      readonly reason: string
    }
  | { readonly id: number; readonly type: 'open'; readonly ok: true; readonly result: WorkerOpenResult }
  | {
      readonly id: number
      readonly type: 'properties'
      readonly ok: true
      readonly result: WorkerPropertiesResult
    }
  | {
      readonly id: number
      readonly type: 'property-catalog'
      readonly ok: true
      readonly result: WorkerPropertyCatalogResult
    }
  | {
      readonly id: number
      readonly type: 'property-values'
      readonly ok: true
      readonly result: WorkerPropertyValuesResult
    }
  | { readonly id: number; readonly type: 'geometry'; readonly ok: true; readonly result: WorkerGeometryPage }
  | { readonly id: number; readonly type: 'status'; readonly ok: true; readonly result: WorkerStatusResult }
  | { readonly id: number; readonly type: 'close'; readonly ok: true; readonly result: WorkerCloseResult }
  | {
      readonly id: number
      readonly type:
        | 'open'
        | 'properties'
        | 'property-catalog'
        | 'property-values'
        | 'geometry'
        | 'status'
        | 'close'
      readonly ok: false
      readonly error: WorkerErrorPayload
    }
  /** 分区通道的确认（`partition-chunks` / `partition-done` / `partition-fallback`）。 */
  | {
      readonly id: number
      readonly type: 'partition-ack'
      readonly ok: true
      readonly result: { readonly accepted: boolean }
    }

// ── 主线程 ↔ 辅助 Worker（只做各自分区的三角化）──────────────────────

/** 辅助 Worker 的 workerData（每个 open 起 N-1 个，一个分区一个）。 */
export interface AuxWorkerData {
  readonly log: boolean
  readonly index: number
  readonly total: number
  /**
   * 仅测试用的故障注入：收到第 N 个 chunk 后立刻 `process.exit(1)`，
   * 用来验证"辅助 Worker 崩溃 → 主 Worker 补做"。生产路径恒为 undefined。
   */
  readonly crashAfterChunks?: number
}

export type AuxWorkerRequest =
  | { readonly type: 'start'; readonly source: WorkerOpenSource }
  | { readonly type: 'abort' }

export type AuxWorkerResponse =
  | {
      readonly type: 'aux-open'
      readonly index: number
      readonly openMs: number
      /** 全量产品数与本分区产品数（日志/验收用）。 */
      readonly productCount: number
      readonly partitionCount: number
    }
  | { readonly type: 'aux-chunks'; readonly index: number; readonly chunks: readonly PartitionChunk[] }
  | {
      readonly type: 'aux-done'
      readonly index: number
      readonly chunks: number
      readonly vertices: number
      readonly triangles: number
      readonly openMs: number
      readonly triangulateMs: number
      readonly peakRssBytes: number
      readonly diagnostics: readonly IfcDiagnostic[]
    }
  | { readonly type: 'aux-failed'; readonly index: number; readonly message: string }
