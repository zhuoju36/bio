/**
 * Node `worker_threads` 版 SDF 内核客户端。
 *
 * ## 为什么默认走 worker
 *
 * libfive 单线程 192 分辨率约 3 s、128 约 0.7 s。放主线程会卡住 HTTP/UI 的
 * 事件循环；放 worker 后主线程只等消息，而且**超时只能靠 terminate worker
 * 实现**（wasm 计算期间不响应取消消息）。
 *
 * ## 串行
 *
 * 一个内核会话 = 一个 worker = 一份 wasm 线性内存。所有请求经一条 Promise
 * 队列串行发送；并发 `Promise.all` 会被排队，不会有两个 wasm 调用交叠。
 *
 * ## 崩溃/超时重启
 *
 * 超时或 worker 崩溃会拒绝在途请求并丢弃 worker；下一条请求自动 spawn 新的
 * worker 并重新装载 wasm。旧句柄全部失效——这是真实语义，不假装还能用。
 * 正常参数错误**不会**杀 worker（错误作为响应传回）。
 */

import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'

import {
  SdfKernelException,
  sdfError,
  sdfErrorFromUnknown,
  type SdfBounds,
  type SdfKernel,
  type SdfMesh,
  type SdfNode,
} from './types.ts'
import type {
  SdfWorkerCommand,
  SdfWorkerInit,
  SdfWorkerMessage,
  SdfWorkerReply,
  SdfWorkerRequest,
} from './worker-protocol.ts'
import { isSdfWorkerStartup } from './worker-protocol.ts'

/** 启动（含 wasm 编译）超时：15 s。 */
const DEFAULT_STARTUP_TIMEOUT_MS = 15_000
/** 单次 mesh 超时：60 s（192 分辨率约 3 s，留足冷启动/CI 余量）。 */
const DEFAULT_MESH_TIMEOUT_MS = 60_000
/**
 * 非 mesh 操作（createTree/dispose/heapBytes）的超时：10 s。
 *
 * 这些操作本身是毫秒级，但 worker 刚重启时第一条消息的往返在并行全量测试/
 * 高负载下可能被拖慢；它们不该跟 mesh 的 60 s（或被测试调小的 meshTimeoutMs）
 * 共用同一个预算，否则“超时后探活”会把重启探针自己误判成内核异常。
 */
const DEFAULT_OPERATION_TIMEOUT_MS = 10_000

/** worker 客户端构造参数。 */
export interface SdfWorkerKernelOptions {
  /** worker 入口；缺省按当前模块是 src/*.ts 还是 dist/*.js 自动选择。 */
  readonly workerUrl?: URL | string
  /** 覆盖 vendor 内 wasm 路径。 */
  readonly wasmPath?: string
  /** 直接给 wasm 二进制（自定义构建）。 */
  readonly wasmBinary?: Uint8Array
  /** 内核 LRU 容量（0 = 关闭，缺省 8，上限 8）。 */
  readonly cacheSize?: number
  /** 启动超时，毫秒。 */
  readonly startupTimeoutMs?: number
  /** 单次 mesh 超时，毫秒。 */
  readonly meshTimeoutMs?: number
  /** 非 mesh 操作（createTree/dispose/heapBytes）超时，毫秒。 */
  readonly operationTimeoutMs?: number
}

interface ResolvedOptions {
  readonly workerUrl: URL
  readonly wasmPath: string | undefined
  readonly wasmBinary: Uint8Array | undefined
  readonly cacheSize: number | undefined
  readonly startupTimeoutMs: number
  readonly meshTimeoutMs: number
  readonly operationTimeoutMs: number
}

interface Pending {
  readonly resolve: (value: unknown) => void
  readonly reject: (error: SdfKernelException) => void
  readonly timer: NodeJS.Timeout
}

interface Startup {
  readonly worker: Worker
  readonly promise: Promise<void>
}

/**
 * worker 支撑的 `SdfKernel` 实现。
 *
 * 用 `createSdfKernel()` 获取实例；直接 `new` 不会启动 worker，需再调
 * `create()`（构造函数保持私有语义：只做选项归一化）。
 */
export class SdfWorkerKernel implements SdfKernel {
  readonly #options: ResolvedOptions
  readonly #pending = new Map<number, Pending>()
  readonly #queue: { current: Promise<unknown> } = { current: Promise.resolve() }
  #worker: Worker | null = null
  #startup: Startup | null = null
  #ready = false
  #closed = false
  #sequence = 0
  #version = ''

  private constructor(options: SdfWorkerKernelOptions) {
    this.#options = {
      workerUrl: resolveWorkerUrl(options.workerUrl),
      wasmPath: options.wasmPath,
      wasmBinary: options.wasmBinary,
      cacheSize: options.cacheSize,
      startupTimeoutMs: options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS,
      meshTimeoutMs: options.meshTimeoutMs ?? DEFAULT_MESH_TIMEOUT_MS,
      operationTimeoutMs: options.operationTimeoutMs ?? DEFAULT_OPERATION_TIMEOUT_MS,
    }
  }

  /** 启动 worker 并等到 wasm 就绪。 */
  static async create(options: SdfWorkerKernelOptions = {}): Promise<SdfWorkerKernel> {
    const kernel = new SdfWorkerKernel(options)
    await kernel.#ensureWorker()
    return kernel
  }

  get version(): string {
    return this.#version === '' ? 'libfive@unknown' : this.#version
  }

  async createTree(node: SdfNode): Promise<number> {
    const result = await this.#enqueue<unknown>(
      { op: 'create-tree', node },
      this.#options.operationTimeoutMs,
      'create-tree',
    )
    if (typeof result !== 'number' || !Number.isInteger(result) || result <= 0) {
      throw sdfError('sdf-kernel-error', 'worker 返回了非法句柄', 'worker')
    }
    return result
  }

  async mesh(
    node: SdfNode,
    bounds: SdfBounds,
    resolution: number,
    padding?: number,
  ): Promise<SdfMesh> {
    const command: SdfWorkerCommand = {
      op: 'mesh',
      node,
      bounds,
      resolution,
      ...(padding === undefined ? {} : { padding }),
    }
    const result = await this.#enqueue<unknown>(
      command,
      this.#options.meshTimeoutMs,
      'mesh',
    )
    // 断言安全：响应来自本包的 worker.ts，形状由 SdfMesh 契约保证；worker
    // 崩溃/协议损坏会先被 pending 的 reject 路径截住。
    if (typeof result !== 'object' || result === null || !('mesh' in result)) {
      throw sdfError('sdf-kernel-error', 'worker 返回了不符合契约的 mesh 结果', 'mesh')
    }
    return result as SdfMesh
  }

  async dispose(handle: number): Promise<void> {
    await this.#enqueue<unknown>(
      { op: 'dispose', handle },
      this.#options.operationTimeoutMs,
      'dispose',
    )
  }

  async heapBytes(): Promise<number> {
    const result = await this.#enqueue<unknown>(
      { op: 'heap-bytes' },
      this.#options.operationTimeoutMs,
      'heap-bytes',
    )
    if (typeof result !== 'number' || !Number.isFinite(result)) {
      throw sdfError('sdf-kernel-error', 'worker 返回了非法 heapBytes', 'worker')
    }
    return result
  }

  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    this.#rejectAll(sdfError('sdf-kernel-error', 'SDF 内核已关闭', 'kernel'))
    const worker = this.#worker
    this.#worker = null
    this.#ready = false
    if (worker !== null) {
      try {
        await worker.terminate()
      } catch {
        // 已经退出也算关闭成功。
      }
    }
  }

  /* ─────────────────────────── worker 生命周期 ─────────────────────────── */

  async #ensureWorker(): Promise<Worker> {
    if (this.#closed) {
      throw sdfError('sdf-kernel-error', 'SDF 内核已关闭；请创建新的内核实例', 'kernel')
    }
    if (this.#worker !== null && this.#ready) return this.#worker
    if (this.#startup !== null) {
      await this.#startup.promise
      if (this.#worker !== null && this.#ready) return this.#worker
      throw sdfError('sdf-kernel-error', 'SDF worker 启动失败', 'worker')
    }
    const startup = this.#spawn()
    this.#startup = startup
    try {
      await startup.promise
    } finally {
      if (this.#startup === startup) this.#startup = null
    }
    if (this.#worker !== null && this.#ready) return this.#worker
    throw sdfError('sdf-kernel-error', 'SDF worker 启动失败', 'worker')
  }

  #spawn(): Startup {
    let worker: Worker
    try {
      worker = new Worker(this.#options.workerUrl, { workerData: this.#initData() })
    } catch (error) {
      throw sdfErrorFromUnknown(error, 'sdf-kernel-error', '无法启动 SDF worker', 'worker')
    }
    this.#worker = worker
    this.#ready = false
    this.#version = ''

    let settleStartup: {
      resolve: () => void
      reject: (error: SdfKernelException) => void
    } | null = null
    let settled = false
    const promise = new Promise<void>((resolve, reject) => {
      settleStartup = { resolve, reject }
    })
    const startupTimer = setTimeout(() => {
      const failure = sdfError(
        'sdf-kernel-error',
        `SDF worker ${this.#options.startupTimeoutMs} ms 内没有就绪（检查 vendor wasm 是否随包分发）`,
        'worker',
      )
      settled = true
      settleStartup?.reject(failure)
      this.#discardWorker(worker, failure)
    }, this.#options.startupTimeoutMs)

    const onReady = (): void => {
      if (settled) return
      settled = true
      clearTimeout(startupTimer)
      this.#ready = true
      settleStartup?.resolve()
    }

    worker.on('message', (message: SdfWorkerMessage) => {
      if (isSdfWorkerStartup(message)) {
        if (message.type === 'ready') {
          this.#version = message.version
          onReady()
          return
        }
        if (!settled) {
          settled = true
          clearTimeout(startupTimer)
          const failure = new SdfKernelException(
            message.error.code,
            message.error.message,
            message.error.field,
          )
          settleStartup?.reject(failure)
        }
        this.#discardWorker(
          worker,
          new SdfKernelException(message.error.code, message.error.message, message.error.field),
        )
        return
      }
      this.#settleReply(message)
    })

    worker.on('error', (error: unknown) => {
      if (this.#worker !== worker) return
      const failure = sdfErrorFromUnknown(
        error,
        'sdf-kernel-error',
        'SDF worker 崩溃（wasm trap / OOM）',
        'worker',
      )
      if (!settled) {
        settled = true
        clearTimeout(startupTimer)
        settleStartup?.reject(failure)
      }
      this.#worker = null
      this.#ready = false
      this.#rejectAll(failure)
    })

    worker.on('exit', (code: number) => {
      if (this.#worker !== worker) return
      clearTimeout(startupTimer)
      const failure = sdfError(
        'sdf-kernel-error',
        `SDF worker 已退出（code=${code}）；在途请求没有结果，请重试。`,
        'worker',
      )
      if (!settled) {
        settled = true
        settleStartup?.reject(failure)
      }
      this.#worker = null
      this.#ready = false
      this.#rejectAll(failure)
    })

    return { worker, promise }
  }

  #initData(): SdfWorkerInit {
    return {
      ...(this.#options.wasmPath === undefined ? {} : { wasmPath: this.#options.wasmPath }),
      ...(this.#options.wasmBinary === undefined
        ? {}
        : { wasmBinary: this.#options.wasmBinary }),
      ...(this.#options.cacheSize === undefined ? {} : { cacheSize: this.#options.cacheSize }),
    }
  }

  /** 丢弃当前 worker：拒绝在途请求并终止，下一次请求会重新 spawn。 */
  #discardWorker(worker: Worker, reason: SdfKernelException): void {
    if (this.#worker === worker) {
      this.#worker = null
      this.#ready = false
    }
    this.#rejectAll(reason)
    void worker.terminate().catch(() => {
      // 终止失败没有补救手段；下一次请求会新建 worker。
    })
  }

  #settleReply(message: SdfWorkerReply): void {
    const pending = this.#pending.get(message.id)
    if (pending === undefined) return
    this.#pending.delete(message.id)
    clearTimeout(pending.timer)
    if (message.ok) {
      pending.resolve(message.result)
      return
    }
    pending.reject(
      new SdfKernelException(message.error.code, message.error.message, message.error.field),
    )
  }

  #rejectAll(error: SdfKernelException): void {
    for (const [id, pending] of this.#pending) {
      this.#pending.delete(id)
      clearTimeout(pending.timer)
      pending.reject(error)
    }
  }

  /* ─────────────────────────── 请求队列 ─────────────────────────── */

  /**
   * 排队后发送。队列只关心"上一条是否结束"，失败不向后传播；每个请求各自
   * 的 Promise 结算。
   */
  #enqueue<T>(
    command: SdfWorkerCommand,
    timeoutMs: number,
    op: SdfWorkerRequest['op'],
  ): Promise<T> {
    const run = async (): Promise<T> => {
      const worker = await this.#ensureWorker()
      return this.#send<T>(worker, command, timeoutMs, op)
    }
    const result = this.#queue.current.then(run, run)
    this.#queue.current = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  #send<T>(
    worker: Worker,
    command: SdfWorkerCommand,
    timeoutMs: number,
    op: SdfWorkerRequest['op'],
  ): Promise<T> {
    this.#sequence += 1
    const id = this.#sequence
    // 断言安全：command 是去 id 的请求联合，补回 id 即完整请求。
    const request = { ...command, id } as SdfWorkerRequest
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.#pending.has(id)) return
        this.#pending.delete(id)
        // 契约里只有 mesh 有专门的超时码；createTree/dispose/heap 的超时
        // 属于内核异常，不能伪装成 sdf-mesh-timeout。
        const failure =
          op === 'mesh'
            ? sdfError(
                'sdf-mesh-timeout',
                `SDF mesh 超过 ${timeoutMs} ms；worker 已终止，句柄失效，请重试。`,
                'mesh',
              )
            : sdfError(
                'sdf-kernel-error',
                `SDF 操作 ${op} 超过 ${timeoutMs} ms；worker 已终止。`,
                'worker',
              )
        reject(failure)
        this.#discardWorker(worker, failure)
      }, timeoutMs)
      this.#pending.set(id, {
        resolve: (value) => {
          resolve(value as T)
        },
        reject,
        timer,
      })
      try {
        worker.postMessage(request)
      } catch (error) {
        this.#pending.delete(id)
        clearTimeout(timer)
        reject(sdfErrorFromUnknown(error, 'sdf-kernel-error', '向 SDF worker 发送请求失败', 'worker'))
      }
    })
  }
}

/**
 * 默认 worker 入口：源码测试跑 `src/worker.ts`，构建产物跑 `dist/worker.js`。
 *
 * tsc 不会改写字符串里的 `.ts`（`rewriteRelativeImportExtensions` 只作用于
 * import 语句），所以这里用文件存在性决定；比写死其中一个能同时服务
 * `node --test src/*.test.ts` 与 `tsc -b` 后的 dist。
 */
function resolveWorkerUrl(override: URL | string | undefined): URL {
  if (override !== undefined) return new URL(String(override), import.meta.url)
  const sourceUrl = new URL('./worker.ts', import.meta.url)
  if (sourceUrl.protocol === 'file:' && existsSync(fileURLToPath(sourceUrl))) {
    return sourceUrl
  }
  return new URL('./worker.js', import.meta.url)
}
