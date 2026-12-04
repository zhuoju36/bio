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
 *    缓存必须保留，不能把缓存里的 buffer transfer 掉。
 *  - **错误用稳定 code + 建议状态码**：与 `IfcApiError` 一一对应，HTTP 层不用再猜。
 */

import type {
  IfcDiagnostic,
  IfcElement,
  IfcGeometryStatus,
  IfcPropertySet,
  IfcSpatialNode,
  IfcSummary,
} from '@building-in-one/bio-ifc'

import type { IfcGeometryStats } from './service.ts'

/** 跨线程传递的几何 chunk：形状与 `IfcMeshChunk` 相同（TypedArray 可结构化克隆）。 */
export interface SerializedChunk {
  readonly elementId: string
  readonly positions: Float32Array
  readonly indices: Uint32Array
  readonly normals?: Float32Array
  readonly color?: readonly [number, number, number]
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
}

export interface WorkerPropertiesResult {
  readonly element: IfcElement
  readonly propertySets: readonly IfcPropertySet[]
  /** 从请求进 Worker 到取到属性的耗时（毫秒，含等待后台索引）。 */
  readonly elapsedMs: number
  /** 回复时属性索引是否已经建好（true 时下一次点击基本 0 ms）。 */
  readonly indexReady: boolean
}

export interface WorkerStatusResult {
  readonly status: IfcGeometryStatus
  /** 后台流是否已结束（= `status.complete`，单独给出便于日志/网关判断）。 */
  readonly pending: boolean
  readonly diagnostics: readonly IfcDiagnostic[]
  /** 流是否已启动（open 之后自动启动）。 */
  readonly streaming: boolean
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

export type WorkerRequest =
  | { readonly id: number; readonly type: 'open'; readonly source: WorkerOpenSource }
  | { readonly id: number; readonly type: 'close' }
  | { readonly id: number; readonly type: 'properties'; readonly elementId: string }
  | {
      readonly id: number
      readonly type: 'geometry'
      readonly offset: number
      readonly limit: number
      /** true 时回传 normals（v1 需要；v2 默认 false）。 */
      readonly normals: boolean
      /** true = 等后台流全部完成再回页（BIFC1 的旧语义）。 */
      readonly waitComplete: boolean
    }
  | { readonly id: number; readonly type: 'status' }

/**
 * Worker → 主线程。
 *
 * `ready` 用 `id: 0`：主线程发第一个请求之前必须先收到它，否则 `open` 消息
 * 可能在 Worker 的 `message` 监听器挂上之前到达而丢失（Node 的 MessagePort
 * 在没有监听器时不会为后来的监听器排队——实测会一直挂住）。
 */
export type WorkerResponse =
  | { readonly id: 0; readonly type: 'ready' }
  | { readonly id: number; readonly type: 'open'; readonly ok: true; readonly result: WorkerOpenResult }
  | {
      readonly id: number
      readonly type: 'properties'
      readonly ok: true
      readonly result: WorkerPropertiesResult
    }
  | { readonly id: number; readonly type: 'geometry'; readonly ok: true; readonly result: WorkerGeometryPage }
  | { readonly id: number; readonly type: 'status'; readonly ok: true; readonly result: WorkerStatusResult }
  | { readonly id: number; readonly type: 'close'; readonly ok: true; readonly result: WorkerCloseResult }
  | {
      readonly id: number
      readonly type: 'open' | 'properties' | 'geometry' | 'status' | 'close'
      readonly ok: false
      readonly error: WorkerErrorPayload
    }
