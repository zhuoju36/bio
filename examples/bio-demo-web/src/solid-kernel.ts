/**
 * 主线程一侧的 OCCT wasm 内核封装（`SolidKernel` 的 wasm 实现）。
 *
 * ## 懒启动 + 能力缺失
 *
 * 演示服务不能因为"没装 66 MB 的 wasm"就起不来。内核在**第一次请求**时才
 * 启动 worker；启动失败（缺包 / 缺 wasm / 加载出错）被缓存成
 * `solid-kernel-unavailable`，由 HTTP 层回 503 + 安装指引，其余 demo 功能照常。
 *
 * ## 崩溃自动重启
 *
 * worker 与主线程共享的只有消息，所以 wasm trap / OOM 退出不会拖垮服务：
 * 退出时把所有在途请求以 `solid-kernel-crashed` 拒绝、清空 worker；
 * 下一条请求自动 spawn 新 worker（body 表也随之清空——这是真实语义，
 * 不能假装旧 body 还在）。`restart()` 供验收/运维显式触发同一条路径。
 *
 * ## 串行与超时
 *
 * 一个内核会话只有一个 worker（ADR-0054：wasm 单线程、禁用 TBB）。所有调用
 * 经一条 Promise 队列串行发送，HTTP 层不需要再加锁。
 *
 * 单操作超时只能由主线程**终止 worker** 实现：OCCT 调用是同步的，worker
 * 事件循环在计算期间不会响应取消消息。超时因此等价于"这次操作没有结果"，
 * 由调用方重试（body 表已随 worker 一起丢失）。
 */

import { Worker } from 'node:worker_threads'

import { resolveSiblingScript } from './runtime-paths.ts'

import {
  SOLID_DEFAULT_TIMEOUT_MS,
  SOLID_MAX_BODIES,
  SOLID_MAX_HEAP_BYTES,
  errorFromUnknown,
  isSolidKernelError,
  solidError,
  wasmKernelCapabilities,
} from '@building-in-one/bio-solid'
import type {
  BodyId,
  BooleanOp,
  BooleanResult,
  CreateBodyResult,
  CreateBodySpec,
  ExportResult,
  GeoBrepChainStep,
  GeoBrepKernel,
  GeoBrepOp,
  GeoBrepResult,
  GeoBrepSnapshot,
  GeoCurveControlPoints,
  GeoCurveId,
  GeoCurveDivideRequest,
  GeoCurveDivision,
  GeoCurveInfo,
  GeoCurveIntersection,
  GeoCurveKernel,
  GeoCurveKnotEditResult,
  GeoCurvePoleEdit,
  GeoCurveProjection,
  GeoCurveSegment,
  GeoCurveSpec,
  GeoCurveTessellation,
  GeoCurveTessellationOptions,
  GeoCurveWeightEdit,
  GeoNurbsCurveSpec,
  GeoShapeId,
  GeoShapeInfo,
  GeoShapeKernel,
  GeoShapeRayHit,
  GeoShapeSpec,
  GeoShapeTessellation,
  GeoSurfaceId,
  GeoSurfaceInfo,
  GeoSurfaceKernel,
  GeoSurfaceSpec,
  GeoSurfaceTessellation,
  GeoTrimCurveCutter,
  GeoTrimCurveKeep,
  GeoTrimPlane,
  ImportFormat,
  ImportResult,
  IoFormat,
  KernelCapabilities,
  SolidKernel,
  SolidKernelError,
  SolidKernelFactory,
  SolidKernelStatus,
  SolidQuery,
  SolidQueryResult,
  SolidRay,
  TessellationOptions,
  TessellationResult,
  TransformResult,
  TransformSpec,
  Vec3,
} from '@building-in-one/bio-solid'

import { OCCT_INSTALL_HINT } from './solid-loader.ts'
import type {
  SolidWorkerInitData,
  SolidWorkerMessage,
  SolidWorkerOp,
  SolidWorkerReply,
  SolidWorkerRequest,
} from './solid-worker-protocol.ts'

/** 客户端构造参数。 */
export interface SolidKernelClientOptions {
  /** worker 脚本；测试可指向编译后的 `.js`。缺省同目录 `solid-worker.ts`。 */
  readonly workerScript?: URL
  /** 单操作超时（毫秒）。 */
  readonly timeoutMs?: number
  /** 启动（含 wasm 编译）超时（毫秒）。 */
  readonly startupTimeoutMs?: number
  readonly maxHeapBytes?: number
  readonly maxBodies?: number
  /** 自定义 opencascade.js dist 目录（验收隔离 / 自定义构建）。 */
  readonly occtDir?: string
  /** 显式禁用（`BIO_SOLID_DISABLE=1`）：所有请求 503，不 spawn worker。 */
  readonly disabled?: boolean
}

/** 解析后的构造参数（缺省值已填）。 */
interface ResolvedSolidKernelClientOptions {
  readonly workerScript: URL
  readonly timeoutMs: number
  readonly startupTimeoutMs: number
  readonly maxHeapBytes: number
  readonly maxBodies: number
  readonly disabled: boolean
  readonly occtDir?: string
}

/** 启动失败后缓存的错误（直到 `restart()`）。 */
type Pending = {
  readonly resolve: (value: unknown) => void
  readonly reject: (error: SolidKernelError) => void
  readonly timer: NodeJS.Timeout
}

/** 一次启动尝试。 */
type Startup = {
  readonly worker: Worker
  readonly promise: Promise<void>
}

/**
 * wasm 内核客户端。
 *
 * 实现 `SolidKernel`、`GeoShapeKernel`、`GeoSurfaceKernel` 与 `GeoCurveKernel`：
 * body / shape / surface / 曲线共用同一个 worker 的串行通道（四者 id 命名空间
 * 独立）。`SolidKernelClientFactory` 才实现 `SolidKernelFactory`。
 */
export class SolidKernelClient
  implements SolidKernel, GeoShapeKernel, GeoSurfaceKernel, GeoCurveKernel, GeoBrepKernel
{
  readonly #options: ResolvedSolidKernelClientOptions
  readonly #pending = new Map<number, Pending>()
  #worker: Worker | null = null
  #startup: Startup | null = null
  #initFailure: SolidKernelError | null = null
  #ready = false
  #closed = false
  #sequence = 0
  #queue: Promise<unknown> = Promise.resolve()
  #version: string | null = null

  constructor(options: SolidKernelClientOptions = {}) {
    this.#options = {
      workerScript: options.workerScript ?? resolveSiblingScript(import.meta.url, 'solid-worker'),
      timeoutMs: options.timeoutMs ?? SOLID_DEFAULT_TIMEOUT_MS,
      startupTimeoutMs: options.startupTimeoutMs ?? 120_000,
      maxHeapBytes: options.maxHeapBytes ?? SOLID_MAX_HEAP_BYTES,
      maxBodies: options.maxBodies ?? SOLID_MAX_BODIES,
      disabled: options.disabled ?? false,
      ...(options.occtDir === undefined ? {} : { occtDir: options.occtDir }),
    }
  }

  /** 当前是否已有可用的 worker（诊断用；不要用它判断能力，直接调 `status()`）。 */
  get started(): boolean {
    return this.#ready && this.#worker !== null
  }

  /** 尚未加载时的启动错误（`null` = 未曾失败）。 */
  get startFailure(): SolidKernelError | null {
    return this.#initFailure
  }

  get version(): string {
    return this.#version ?? 'opencascade.js@unknown'
  }

  /**
   * 能力表（同步可读，不触发 worker 启动）。
   *
   * 未启动时 `occtVersion` 是 `opencascade.js@unknown`；`status()` 成功一次后
   * 自动变成真实版本——能力表因此永远是"当前会话"的快照，而不是构造时缓存。
   */
  get capabilities(): KernelCapabilities {
    return wasmKernelCapabilities(this.version)
  }

  /* ─────────────────────────── 生命周期 ─────────────────────────── */

  #unavailable(message: string): SolidKernelError {
    return solidError('solid-kernel-unavailable', message)
  }

  async #ensureWorker(): Promise<Worker> {
    if (this.#closed) {
      throw this.#unavailable('内核已关闭；请创建新的 SolidKernelClient。')
    }
    if (this.#options.disabled) {
      throw this.#unavailable(
        '三维内核被显式禁用（BIO_SOLID_DISABLE=1）。' + OCCT_INSTALL_HINT,
      )
    }
    if (this.#initFailure !== null) throw this.#initFailure
    if (this.#worker !== null && this.#ready) return this.#worker
    if (this.#startup !== null) {
      await this.#startup.promise
      if (this.#worker === null) throw this.#initFailure ?? this.#unavailable('内核启动失败')
      return this.#worker
    }
    const startup = this.#spawn()
    this.#startup = startup
    try {
      await startup.promise
    } finally {
      if (this.#startup === startup) this.#startup = null
    }
    if (this.#worker === null) throw this.#initFailure ?? this.#unavailable('内核启动失败')
    return this.#worker
  }

  #spawn(): Startup {
    const initData: SolidWorkerInitData = {
      maxHeapBytes: this.#options.maxHeapBytes,
      maxBodies: this.#options.maxBodies,
      ...(this.#options.occtDir === undefined ? {} : { occtDir: this.#options.occtDir }),
    }
    let worker: Worker
    try {
      worker = new Worker(this.#options.workerScript, { workerData: initData })
    } catch (error) {
      const failure = errorFromUnknown(
        error,
        'solid-kernel-unavailable',
        `无法启动 OCCT worker。${OCCT_INSTALL_HINT}`,
      )
      this.#initFailure = failure
      throw failure
    }
    this.#worker = worker
    this.#ready = false
    this.#version = null

    let settleStartup: {
      resolve: () => void
      reject: (error: SolidKernelError) => void
    } | null = null
    const promise = new Promise<void>((resolve, reject) => {
      settleStartup = { resolve, reject }
    })
    const startupTimer = setTimeout(() => {
      const failure = solidError(
        'solid-kernel-unavailable',
        `OCCT worker ${this.#options.startupTimeoutMs} ms 内没有就绪（wasm 66 MB，首次可能较慢；可增大 BIO_SOLID_STARTUP_TIMEOUT_MS）。`,
      )
      this.#initFailure = failure
      settleStartup?.reject(failure)
      this.#discardWorker(worker, failure)
    }, this.#options.startupTimeoutMs)

    const onReady = (): void => {
      clearTimeout(startupTimer)
      this.#ready = true
      this.#initFailure = null
      settleStartup?.resolve()
    }
    const failStartup = (failure: SolidKernelError): void => {
      clearTimeout(startupTimer)
      if (this.#initFailure === null) this.#initFailure = failure
      settleStartup?.reject(failure)
    }

    worker.on('message', (message: SolidWorkerMessage) => {
      if (message.type === 'ready') {
        this.#version = message.version
        onReady()
        return
      }
      if (message.type === 'init-error') {
        failStartup(message.error)
        this.#discardWorker(worker, message.error)
        return
      }
      this.#settleReply(message)
    })

    // 旧 worker（restart / 超时丢弃）的 error/exit 必须被忽略：
    // 否则它会拒绝已经发往新 worker 的请求（实测重启后第一条 status 被旧 exit 打掉）。
    worker.on('error', (error: unknown) => {
      if (this.#worker !== worker) return
      const failure = errorFromUnknown(
        error,
        'solid-kernel-crashed',
        'OCCT worker 崩溃（wasm trap / OOM）',
      )
      if (this.#ready) {
        this.#worker = null
        this.#ready = false
        this.#rejectAll(failure)
      } else {
        this.#initFailure = failure
        failStartup(failure)
        this.#worker = null
        this.#ready = false
      }
    })

    worker.on('exit', (code: number) => {
      if (this.#worker !== worker) return
      clearTimeout(startupTimer)
      const failure =
        this.#initFailure ??
        solidError(
          'solid-kernel-crashed',
          `OCCT worker 已退出（code=${code}）；在途请求没有结果，请重试。`,
        )
      this.#worker = null
      this.#ready = false
      if (this.#initFailure === null && this.#ready === false) {
        // 就绪前退出：启动失败要缓存，避免每次请求都重试一个坏构建。
        this.#initFailure = failure
        failStartup(failure)
      }
      this.#rejectAll(failure)
      // 就绪后的崩溃不缓存：下一条请求自动 spawn 新 worker（body 表随之清空）。
      if (this.#initFailure !== null && this.#initFailure.code === 'solid-kernel-crashed') {
        this.#initFailure = null
      }
    })

    return { worker, promise }
  }

  #discardWorker(worker: Worker, reason: SolidKernelError): void {
    if (this.#worker === worker) {
      this.#worker = null
      this.#ready = false
    }
    this.#rejectAll(reason)
    void worker.terminate().catch(() => {
      // 终止失败没有补救手段；下一次请求会新建 worker。
    })
  }

  #settleReply(message: SolidWorkerReply): void {
    const pending = this.#pending.get(message.id)
    if (pending === undefined) return
    this.#pending.delete(message.id)
    clearTimeout(pending.timer)
    if (message.ok) {
      pending.resolve(message.result)
    } else {
      pending.reject(
        message.error ?? solidError('solid-operation-failed', 'worker 返回了失败但没有错误详情'),
      )
    }
  }

  #rejectAll(error: SolidKernelError): void {
    for (const [id, pending] of this.#pending) {
      this.#pending.delete(id)
      clearTimeout(pending.timer)
      pending.reject(error)
    }
  }

  /** 显式重启（验收用）：终止当前 worker、清空启动失败缓存。 */
  async restart(): Promise<void> {
    const worker = this.#worker
    this.#worker = null
    this.#ready = false
    this.#initFailure = null
    this.#version = null
    this.#rejectAll(solidError('solid-kernel-crashed', '内核被显式重启；在途请求已取消。'))
    if (worker !== null) {
      try {
        await worker.terminate()
      } catch {
        // 已经退出也算重启成功。
      }
    }
  }

  /** 关闭内核（进程退出 / 测试收尾）。 */
  async close(): Promise<void> {
    this.#closed = true
    const worker = this.#worker
    this.#worker = null
    this.#ready = false
    this.#rejectAll(solidError('solid-kernel-unavailable', '内核已关闭'))
    if (worker !== null) {
      try {
        await worker.terminate()
      } catch {
        // 忽略：进程即将退出或已经退出。
      }
    }
  }

  /* ─────────────────────────── 请求通道 ─────────────────────────── */

  #enqueue<T>(op: SolidWorkerOp, payload: unknown, transfer: readonly ArrayBuffer[] = []): Promise<T> {
    const run = async (): Promise<T> => {
      const worker = await this.#ensureWorker()
      return this.#send<T>(worker, op, payload, transfer)
    }
    const result = this.#queue.then(run, run)
    // 队列只关心"上一条结束"，不把失败向后传播（每条请求各自结算）。
    this.#queue = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  #send<T>(
    worker: Worker,
    op: SolidWorkerOp,
    payload: unknown,
    transfer: readonly ArrayBuffer[],
  ): Promise<T> {
    this.#sequence += 1
    const id = this.#sequence
    const request: SolidWorkerRequest = { id, op, payload }
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.#pending.has(id)) return
        const failure = solidError(
          'solid-timeout',
          `内核操作 ${op} 超过 ${this.#options.timeoutMs} ms；worker 已终止（body 表已清空），请重试。`,
        )
        this.#pending.delete(id)
        reject(failure)
        this.#discardWorker(worker, failure)
      }, this.#options.timeoutMs)
      this.#pending.set(id, {
        resolve: (value) => {
          resolve(value as T)
        },
        reject,
        timer,
      })
      try {
        worker.postMessage(request, [...transfer])
      } catch (error) {
        this.#pending.delete(id)
        clearTimeout(timer)
        reject(errorFromUnknown(error, 'solid-kernel-crashed', '向 worker 发送请求失败'))
      }
    })
  }

  /* ─────────────────────────── SolidKernel ─────────────────────────── */

  async status(): Promise<SolidKernelStatus> {
    return this.#enqueue<SolidKernelStatus>('status', {})
  }

  async createBody(spec: CreateBodySpec): Promise<CreateBodyResult> {
    return this.#enqueue<CreateBodyResult>('create', spec)
  }

  async boolean(op: BooleanOp, a: BodyId, b: BodyId): Promise<BooleanResult> {
    return this.#enqueue<BooleanResult>('boolean', { op, a, b })
  }

  async transform(spec: TransformSpec): Promise<TransformResult> {
    return this.#enqueue<TransformResult>('transform', spec)
  }

  async tessellate(bodyId: BodyId, options?: TessellationOptions): Promise<TessellationResult> {
    return this.#enqueue<TessellationResult>(
      'tessellate',
      options === undefined ? { bodyId } : { bodyId, options },
    )
  }

  async query(bodyId: BodyId, query: SolidQuery): Promise<SolidQueryResult> {
    return this.#enqueue<SolidQueryResult>('query', { bodyId, ...query })
  }

  async import(format: ImportFormat, bytes: Uint8Array): Promise<ImportResult> {
    // Transferable 要求 buffer 与视图完全重合；子视图先复制，避免悄悄发送整个底层 buffer。
    const payload =
      bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice()
    // SharedArrayBuffer 不能放进 Transferable；复制成普通 ArrayBuffer。
    const buffer = payload.buffer instanceof ArrayBuffer ? payload.buffer : payload.slice().buffer
    return this.#enqueue<ImportResult>('import', { format, bytes: payload }, [buffer])
  }

  async export(bodyId: BodyId, format: IoFormat): Promise<ExportResult> {
    return this.#enqueue<ExportResult>('export', { bodyId, format })
  }

  async dispose(bodyId: BodyId): Promise<boolean> {
    const result = await this.#enqueue<{ disposed: boolean }>('dispose', { bodyId })
    return result.disposed
  }

  async create(spec: CreateBodySpec): Promise<CreateBodyResult> {
    return this.createBody(spec)
  }

  /* ─────────────────── GeoShapeKernel（P169/M1b） ─────────────────── */

  async createGeoShape(spec: GeoShapeSpec): Promise<GeoShapeInfo> {
    return this.#enqueue<GeoShapeInfo>('geo-create', { spec })
  }

  async updateGeoShape(shapeId: GeoShapeId, spec: GeoShapeSpec): Promise<GeoShapeInfo> {
    return this.#enqueue<GeoShapeInfo>('geo-update', { shapeId, spec })
  }

  async tessellateGeoShape(
    shapeId: GeoShapeId,
    options?: TessellationOptions,
  ): Promise<GeoShapeTessellation> {
    return this.#enqueue<GeoShapeTessellation>(
      'geo-tessellate',
      options === undefined ? { shapeId } : { shapeId, options },
    )
  }

  async raycastGeoShape(shapeId: GeoShapeId, ray: SolidRay): Promise<GeoShapeRayHit | null> {
    return this.#enqueue<GeoShapeRayHit | null>('geo-raycast', { shapeId, ray })
  }

  async disposeGeoShape(shapeId: GeoShapeId): Promise<boolean> {
    const result = await this.#enqueue<{ disposed: boolean }>('geo-dispose', { shapeId })
    return result.disposed
  }

  /* ─────────────────── GeoSurfaceKernel（M3） ─────────────────── */

  async createGeoSurface(spec: GeoSurfaceSpec): Promise<GeoSurfaceInfo> {
    return this.#enqueue<GeoSurfaceInfo>('surface-create', { spec })
  }

  async tessellateGeoSurface(
    surfaceId: GeoSurfaceId,
    options?: TessellationOptions,
  ): Promise<GeoSurfaceTessellation> {
    return this.#enqueue<GeoSurfaceTessellation>(
      'surface-tessellate',
      options === undefined ? { surfaceId } : { surfaceId, options },
    )
  }

  async disposeGeoSurface(surfaceId: GeoSurfaceId): Promise<boolean> {
    const result = await this.#enqueue<{ disposed: boolean }>('surface-dispose', { surfaceId })
    return result.disposed
  }

  /* ─────────────────── GeoCurveKernel（P170/M2b） ─────────────────── */

  async createGeoCurve(spec: GeoCurveSpec): Promise<GeoCurveInfo> {
    return this.#enqueue<GeoCurveInfo>('geo-curve-create', { spec })
  }

  async createGeoNurbsCurve(spec: GeoNurbsCurveSpec): Promise<GeoCurveInfo> {
    return this.#enqueue<GeoCurveInfo>('geo-curve-nurbs-create', { spec })
  }

  async readGeoCurveControlPoints(
    curveId: GeoCurveId,
  ): Promise<GeoCurveControlPoints | null> {
    // null 是合法结果（圆/弧/椭圆/段），不能当成错误。
    return this.#enqueue<GeoCurveControlPoints | null>('geo-curve-control-points', {
      curveId,
    })
  }

  async setGeoCurvePoles(
    curveId: GeoCurveId,
    edits: readonly GeoCurvePoleEdit[],
  ): Promise<GeoCurveInfo> {
    return this.#enqueue<GeoCurveInfo>('geo-curve-set-poles', { curveId, edits })
  }

  async setGeoCurveWeights(
    curveId: GeoCurveId,
    edits: readonly GeoCurveWeightEdit[],
  ): Promise<GeoCurveInfo> {
    return this.#enqueue<GeoCurveInfo>('geo-curve-set-weights', { curveId, edits })
  }

  async insertGeoCurveKnot(
    curveId: GeoCurveId,
    u: number,
    times?: number,
  ): Promise<GeoCurveKnotEditResult> {
    // 不把 times=undefined 塞进 payload：worker 的解析器按缺省 1 处理，
    // 显式传 undefined 会让 JSON 序列化后多一个无意义字段。
    return this.#enqueue<GeoCurveKnotEditResult>(
      'geo-curve-insert-knot',
      times === undefined ? { curveId, u } : { curveId, u, times },
    )
  }

  async removeGeoCurveKnot(
    curveId: GeoCurveId,
    index: number,
    times?: number,
  ): Promise<GeoCurveKnotEditResult> {
    return this.#enqueue<GeoCurveKnotEditResult>(
      'geo-curve-remove-knot',
      times === undefined ? { curveId, index } : { curveId, index, times },
    )
  }

  async tessellateGeoCurve(
    curveId: GeoCurveId,
    options?: GeoCurveTessellationOptions,
  ): Promise<GeoCurveTessellation> {
    return this.#enqueue<GeoCurveTessellation>(
      'geo-curve-tessellate',
      options === undefined ? { curveId } : { curveId, options },
    )
  }

  async projectPointToGeoCurve(
    curveId: GeoCurveId,
    point: Vec3,
  ): Promise<GeoCurveProjection | null> {
    return this.#enqueue<GeoCurveProjection | null>('geo-curve-project', {
      curveId,
      point,
    })
  }

  async disposeGeoCurve(curveId: GeoCurveId): Promise<boolean> {
    const result = await this.#enqueue<{ disposed: boolean }>('geo-curve-dispose', {
      curveId,
    })
    return result.disposed
  }

  async intersectGeoCurves(
    a: GeoCurveId,
    b: GeoCurveId,
  ): Promise<GeoCurveIntersection[]> {
    return this.#enqueue<GeoCurveIntersection[]>('geo-curve-intersect', { a, b })
  }

  async divideGeoCurve(
    curveId: GeoCurveId,
    request: GeoCurveDivideRequest,
  ): Promise<GeoCurveDivision> {
    return this.#enqueue<GeoCurveDivision>('geo-curve-divide', { curveId, request })
  }

  async splitGeoCurve(
    curveId: GeoCurveId,
    parameters: readonly number[],
  ): Promise<GeoCurveSegment[]> {
    return this.#enqueue<GeoCurveSegment[]>('geo-curve-split', { curveId, parameters })
  }

  async trimGeoCurve(
    curveId: GeoCurveId,
    start: number,
    end: number,
  ): Promise<GeoCurveSegment> {
    return this.#enqueue<GeoCurveSegment>('geo-curve-trim', { curveId, start, end })
  }

  async offsetGeoCurve(curveId: GeoCurveId, distance: number): Promise<GeoCurveInfo> {
    return this.#enqueue<GeoCurveInfo>('geo-curve-offset', { curveId, distance })
  }

  /* ─────────────────── GeoBrepKernel（M4） ─────────────────── */

  async applyGeoBrep(op: GeoBrepOp): Promise<GeoBrepResult> {
    return this.#enqueue<GeoBrepResult>('brep-apply', { op })
  }

  async sewGeoSurfaces(
    surfaceIds: readonly GeoSurfaceId[],
    tolerance?: number,
  ): Promise<GeoBrepResult> {
    return this.#enqueue<GeoBrepResult>(
      'brep-sew',
      tolerance === undefined ? { surfaceIds } : { surfaceIds, tolerance },
    )
  }

  async trimGeoSurface(
    surfaceId: GeoSurfaceId,
    plane: GeoTrimPlane,
  ): Promise<GeoBrepResult> {
    return this.#enqueue<GeoBrepResult>('brep-trim', { surfaceId, plane })
  }

  async trimGeoSurfaceByCurves(
    surfaceId: GeoSurfaceId,
    cutters: readonly GeoTrimCurveCutter[],
    keep: GeoTrimCurveKeep,
  ): Promise<GeoBrepResult> {
    return this.#enqueue<GeoBrepResult>('brep-trim-curves', { surfaceId, cutters, keep })
  }

  async buildGeoSurfaceChain(steps: readonly GeoBrepChainStep[]): Promise<GeoBrepResult> {
    return this.#enqueue<GeoBrepResult>('brep-chain', { steps })
  }

  async captureGeoBrep(brepId: string): Promise<GeoBrepSnapshot> {
    return this.#enqueue<GeoBrepSnapshot>('brep-capture', { brepId })
  }

  async captureGeoSurface(surfaceId: GeoSurfaceId): Promise<GeoBrepSnapshot> {
    return this.#enqueue<GeoBrepSnapshot>('surface-capture', { surfaceId })
  }

  async captureGeoBrepFace(brepId: string, faceId: number): Promise<GeoBrepSnapshot> {
    return this.#enqueue<GeoBrepSnapshot>('brep-capture-face', { brepId, faceId })
  }

  async captureGeoBrepFaces(
    brepId: string,
    faceIds: readonly number[],
  ): Promise<GeoBrepSnapshot> {
    // 面号数组跨线程是结构化克隆的副本：显式转成普通数组，避免调用方后续
    // 复用同一个可变数组导致请求体与快照口径不一致。
    return this.#enqueue<GeoBrepSnapshot>('brep-capture-faces', {
      brepId,
      faceIds: [...faceIds],
    })
  }

  async restoreGeoBrep(snapshot: GeoBrepSnapshot): Promise<GeoBrepResult> {
    // 只把 codec/data 送进 worker：拓扑/网格是文档显示用的，还原不需要，也避免
    // 把大块 Float32Array 结构克隆过线程。codec 校验在 worker 侧统一做（同一套
    // 错误文案），主线程不重复判。
    return this.#enqueue<GeoBrepResult>('brep-restore', {
      codec: snapshot.codec,
      data: snapshot.data,
    })
  }

  async tessellateGeoBrep(
    brepId: string,
    options?: TessellationOptions,
  ): Promise<GeoSurfaceTessellation> {
    return this.#enqueue<GeoSurfaceTessellation>(
      'brep-tessellate',
      options === undefined ? { brepId } : { brepId, options },
    )
  }

  async disposeGeoBrep(brepId: string): Promise<boolean> {
    const result = await this.#enqueue<{ disposed: boolean }>('brep-dispose', { brepId })
    return result.disposed
  }
}

/**
 * 工厂：每个会话一个独立 worker（`bio-solid` 的 `SolidKernelFactory` SPI）。
 *
 * 与 {@link SolidKernelClient} 分开是因为 `SolidKernelFactory.create()` 与
 * `SolidKernel.create(spec)` 同名不同签名——一个类不能同时实现两者。
 */
export class SolidKernelClientFactory implements SolidKernelFactory {
  readonly name = 'occt-wasm'
  readonly #options: SolidKernelClientOptions

  constructor(options: SolidKernelClientOptions = {}) {
    this.#options = options
  }

  /**
   * 返回具体类型而不是契约的 `SolidKernel`：demo 的 geo 服务需要
   * `GeoShapeKernel` 等同一实例上的扩展接口（协变返回，仍满足 SPI）。
   */
  async create(): Promise<SolidKernelClient> {
    return new SolidKernelClient(this.#options)
  }
}

/**
 * 从环境变量解析 wasm 客户端选项（服务端与运行时选择共用）。
 *
 * 抽出来是为了让 `BIO_SOLID_*` 只有一处解析：工厂选择（`solid-runtime.ts`）
 * 与直接构造客户端不能对同一组变量有不同理解。
 *
 * - `BIO_SOLID_DISABLE=1`：503 能力缺失；
 * - `BIO_SOLID_OCCT_DIR`：自定义 dist；
 * - `BIO_SOLID_TIMEOUT_MS` / `BIO_SOLID_STARTUP_TIMEOUT_MS`；
 * - `BIO_SOLID_MAX_HEAP_BYTES` / `BIO_SOLID_MAX_BODIES`。
 */
export function solidKernelClientOptionsFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): SolidKernelClientOptions {
  const numberFromEnv = (name: string): number | undefined => {
    const raw = env[name]
    if (raw === undefined || raw.length === 0) return undefined
    const value = Number(raw)
    return Number.isFinite(value) && value > 0 ? value : undefined
  }
  const timeoutMs = numberFromEnv('BIO_SOLID_TIMEOUT_MS')
  const startupTimeoutMs = numberFromEnv('BIO_SOLID_STARTUP_TIMEOUT_MS')
  const maxHeapBytes = numberFromEnv('BIO_SOLID_MAX_HEAP_BYTES')
  const maxBodies = numberFromEnv('BIO_SOLID_MAX_BODIES')
  const occtDir = env['BIO_SOLID_OCCT_DIR']
  return {
    disabled: env['BIO_SOLID_DISABLE'] === '1',
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(startupTimeoutMs === undefined ? {} : { startupTimeoutMs }),
    ...(maxHeapBytes === undefined ? {} : { maxHeapBytes }),
    ...(maxBodies === undefined ? {} : { maxBodies }),
    ...(occtDir === undefined || occtDir.length === 0 ? {} : { occtDir }),
  }
}

/** 从环境变量构造客户端（单测/工具直接使用；服务端走运行时选择）。 */
export function createSolidKernelClientFromEnv(): SolidKernelClient {
  return new SolidKernelClient(solidKernelClientOptionsFromEnv())
}

/** 把任意异常收敛成契约错误（HTTP 层用）。 */
export function asSolidError(error: unknown): SolidKernelError {
  return isSolidKernelError(error)
    ? error
    : errorFromUnknown(error, 'solid-operation-failed', '内核操作失败')
}
