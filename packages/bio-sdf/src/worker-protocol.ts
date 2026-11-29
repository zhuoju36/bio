/**
 * `bio-sdf` Node worker 的请求/响应协议。
 *
 * 设计原则：请求/响应都是**普通对象 + TypedArray**（`worker_threads` 的结构化
 * 克隆原生支持），不传 `Error`、不传 wasm 句柄对象。失败统一用
 * `SdfErrorPayload`，与主线程的 `SdfKernelError` 同形，调用方按 `code`/`field`
 * 分支——错误码不会在跨线程时退化成字符串。
 *
 * 串行：worker 一次只处理一条请求（wasm 实例非线程安全）；主线程侧还有一条
 * Promise 队列，保证 `postMessage` 的顺序与调用顺序一致。
 */

import type { SdfBounds, SdfErrorPayload, SdfNode } from './types.ts'

/** 启动 worker 时通过 `workerData` 传入的配置。 */
export interface SdfWorkerInit {
  /** 覆盖 vendor 内 wasm 路径（自定义构建 / 验收隔离用）。 */
  readonly wasmPath?: string
  /** 直接给 wasm 二进制；给了就不再读磁盘。 */
  readonly wasmBinary?: Uint8Array
  /** 内核内 LRU 容量（0 = 关闭）。 */
  readonly cacheSize?: number
}

/** 一条请求（`id` 由主线程分配，用于匹配响应）。 */
export type SdfWorkerRequest =
  | { readonly id: number; readonly op: 'create-tree'; readonly node: SdfNode }
  | {
      readonly id: number
      readonly op: 'mesh'
      readonly node: SdfNode
      readonly bounds: SdfBounds
      readonly resolution: number
      readonly padding?: number
    }
  | { readonly id: number; readonly op: 'dispose'; readonly handle: number }
  | { readonly id: number; readonly op: 'heap-bytes' }

/** 不带 `id` 的请求（客户端内部构造用）。 */
type OmitId<T> = T extends unknown ? Omit<T, 'id'> : never
export type SdfWorkerCommand = OmitId<SdfWorkerRequest>

/** 请求的响应。 */
export type SdfWorkerReply =
  | { readonly id: number; readonly ok: true; readonly result: unknown }
  | { readonly id: number; readonly ok: false; readonly error: SdfErrorPayload }

/** worker → 主线程的启动消息。 */
export type SdfWorkerStartup =
  | { readonly type: 'ready'; readonly version: string }
  | { readonly type: 'init-error'; readonly error: SdfErrorPayload }

/** 全部消息。 */
export type SdfWorkerMessage = SdfWorkerStartup | SdfWorkerReply

/** 区分启动消息与请求响应。 */
export function isSdfWorkerStartup(message: SdfWorkerMessage): message is SdfWorkerStartup {
  return 'type' in message
}
