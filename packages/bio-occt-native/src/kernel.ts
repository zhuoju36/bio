/**
 * 最小 `SolidKernel` 适配（K3）：把原生 sidecar 的控制网 / 未修剪面能力接到
 * `bio-solid` 契约上。
 *
 * ## 为什么是"最小"而不是"完整"
 *
 * K2 的 sidecar 只绑了箱/球网格化、B 样条控制网与未修剪面；曲线、曲面构造、
 * 布尔、变换、IO 都没有。K3 不在客户端伪造这些方法的成功——`create` /
 * `boolean` / `transform` / `tessellate` / `query` / `import` / `export` /
 * `dispose` 全部以 `solid-kernel-unavailable` 明确拒绝，并指向真正可用的
 * 控制网/未修剪面方法。
 *
 * `status` / `capabilities` / `close` 是真实绑定：
 * - `capabilities` 从握手逐项推导（`surfaceControlNet` / `untrim`），不写死；
 * - `status` 读 sidecar 的 session/shape 计数，body 数恒为 0（没有 body 方法）；
 * - `close` 先 dispose session 再关进程，幂等。
 *
 * ## 控制网 / 未修剪面
 *
 * 这两个功能不在 `SolidKernel` 里，而在 {@link GeoSurfaceControlNetKernel}
 * 扩展接口里；`NativeOcctKernelFactory.create()` 返回本类，调用方先查
 * `capabilities.surfaceControlNet` / `capabilities.untrim` 再使用对应方法。
 */

import { readFileSync } from 'node:fs'

import {
  errorFromUnknown,
  isSolidKernelError,
  nativeKernelCapabilities,
  resolveTessellationOptions,
  solidError,
} from '@zhuoju36/bio-solid'
import type {
  BooleanOp,
  BodyId,
  CreateBodyResult,
  CreateBodySpec,
  ExportResult,
  GeoBsplineSurfaceSpec,
  GeoSurfaceControlNet,
  GeoSurfaceControlNetKernel,
  GeoSurfaceId,
  GeoSurfacePoleEdit,
  GeoUntrimOptions,
  GeoUntrimmedFace,
  ImportFormat,
  ImportResult,
  IoFormat,
  KernelCapabilities,
  SolidKernel,
  SolidKernelError,
  SolidKernelStatus,
  SolidQuery,
  SolidQueryResult,
  TessellationOptions,
  TessellationResult,
  TransformResult,
  TransformSpec,
  Vec3,
} from '@zhuoju36/bio-solid'

import { isNativeOcctSidecarError } from './errors.ts'
import type { CreateBsplineSurfaceSpec, NativeMeshBrepSpec } from './client.ts'
import type {
  NativeControlNet,
  NativeFaceResult,
  NativeMeshBrepResult,
  NativeSidecarCapabilities,
  NativeSidecarHandshake,
  NativeSidecarStatus,
  NativeSurfaceResult,
} from './protocol.ts'

/**
 * 内核实际使用的 sidecar 传输面。
 *
 * 单独抽成接口只为**可注入测试**：真机用 `NativeOcctSidecar`（结构完全匹配），
 * 单测用内存替身，不需要 spawn 进程。它不是新协议——签名与客户端方法一一对应。
 */
export interface NativeOcctKernelTransport {
  start(): Promise<NativeSidecarHandshake>
  createSession(): Promise<string>
  disposeSession(sessionId: string): Promise<boolean>
  status(sessionId?: string): Promise<NativeSidecarStatus>
  createBsplineSurface(
    sessionId: string,
    spec: CreateBsplineSurfaceSpec,
  ): Promise<NativeSurfaceResult>
  readSurfaceControlNet(sessionId: string, surfaceId: string): Promise<NativeControlNet>
  setSurfacePole(
    sessionId: string,
    surfaceId: string,
    u: number,
    v: number,
    point: Vec3,
  ): Promise<NativeControlNet>
  rebuildFace(
    sessionId: string,
    surfaceId: string,
    tolerance?: number,
    deflection?: number,
  ): Promise<NativeFaceResult>
  /**
   * 三角网格 → 多面 B-Rep（P262）。可选：旧传输替身没有它时，内核按能力
   * 缺失明确拒绝，而不是把未知方法发出去。
   */
  meshToBrep?(sessionId: string, spec: NativeMeshBrepSpec): Promise<NativeMeshBrepResult>
  close(): Promise<void>
  readonly pid?: number | undefined
}

/** 原生内核的运行状态（在通用 `SolidKernelStatus` 上补 sidecar 计数）。 */
export interface NativeOcctKernelStatus extends SolidKernelStatus {
  /** sidecar 进程启动至今（毫秒）。 */
  readonly uptimeMs: number
  /** sidecar 当前 session 数（本内核持有 1 个）。 */
  readonly sessions: number
  /** sidecar 当前 shape 数（含重建面；不是 body 数）。 */
  readonly shapes: number
  /** 本内核见过/创建过的曲面数。 */
  readonly surfaces: number
  /** 本内核重建过的未修剪面数。 */
  readonly faces: number
}

/**
 * 最小原生 OCCT 内核。
 *
 * 只实现 sidecar 已绑定的方法；其余 `SolidKernel` 方法明确拒绝。实例通过
 * {@link NativeOcctKernel.open} 创建（启动、握手、建 session 是同一个原子步骤，
 * 避免调用方拿到一个 session 还没建的半成品）。
 */
export class NativeOcctKernel implements SolidKernel, GeoSurfaceControlNetKernel {
  readonly #transport: NativeOcctKernelTransport
  readonly #sessionId: string
  readonly #version: string
  readonly #capabilities: KernelCapabilities
  /** 握手自报的 sidecar 能力（含 `KernelCapabilities` 之外的 P262 扩展项）。 */
  readonly #nativeCapabilities: NativeSidecarCapabilities
  readonly #loadMs: number
  readonly #surfaces = new Set<string>()
  readonly #faces = new Set<string>()
  #closed = false
  #closePromise: Promise<void> | null = null

  private constructor(
    transport: NativeOcctKernelTransport,
    handshake: NativeSidecarHandshake,
    sessionId: string,
    loadMs: number,
  ) {
    this.#transport = transport
    this.#sessionId = sessionId
    this.#loadMs = loadMs
    this.#version = `occt@${handshake.occtVersion}`
    this.#capabilities = capabilitiesFromHandshake(handshake)
    this.#nativeCapabilities = handshake.capabilities
  }

  /**
   * 启动 sidecar、握手并建 session。
   *
   * 失败时先尝试关闭传输（避免留下孤儿进程），再以
   * `geometry-native-unavailable` 拒绝——这是工厂选择 native 后的"后端不可用"
   * 语义，不是几何参数错误。
   */
  static async open(transport: NativeOcctKernelTransport): Promise<NativeOcctKernel> {
    const startedAt = Date.now()
    let handshake: NativeSidecarHandshake
    try {
      handshake = await transport.start()
    } catch (error) {
      await transport.close().catch(() => {
        // 关闭失败不改变"启动失败"的结论；进程会随父进程退出。
      })
      throw errorFromUnknown(
        error,
        'geometry-native-unavailable',
        '原生 OCCT sidecar 启动/握手失败',
      )
    }
    let sessionId: string
    try {
      sessionId = await transport.createSession()
    } catch (error) {
      await transport.close().catch(() => {
        // 同上：收尾失败不覆盖原始错误。
      })
      throw solidError(
        'geometry-native-unavailable',
        `原生 OCCT sidecar 已握手，但创建 session 失败：${messageOfKernel(error)}`,
      )
    }
    return new NativeOcctKernel(transport, handshake, sessionId, Date.now() - startedAt)
  }

  get version(): string {
    return this.#version
  }

  get capabilities(): KernelCapabilities {
    return this.#capabilities
  }

  /** sidecar session 句柄（诊断用；不要当 body/surface id 传给别的内核）。 */
  get sessionId(): string {
    return this.#sessionId
  }

  /* ─────────────────────────── 生命周期 ─────────────────────────── */

  async status(): Promise<NativeOcctKernelStatus> {
    return this.#call(async () => {
      const status = await this.#transport.status(this.#sessionId)
      return {
        version: this.#version,
        // native 没有 wasm 模块；字段是契约的必填项，用 0 明示而不是伪造体积。
        wasmBytes: 0,
        memory: {
          // 原生内核不跑 JS 堆；sidecar RSS 来自 /proc（非 Linux 平台为 0）。
          heapBytes: 0,
          rssBytes: readRssBytes(this.#transport.pid),
        },
        bodies: 0,
        bodyIds: [],
        loadMs: this.#loadMs,
        uptimeMs: status.uptimeMs,
        sessions: status.sessions,
        shapes: status.shapes,
        surfaces: this.#surfaces.size,
        faces: this.#faces.size,
      }
    })
  }

  /**
   * 关闭 session 与 sidecar 进程（幂等）。
   *
   * 收尾错误一律吞掉：契约承诺"之后所有操作为 `solid-kernel-unavailable`"，
   * 关闭时再抛错只会让调用方的清理路径变成异常源。
   */
  close(): Promise<void> {
    if (this.#closePromise !== null) return this.#closePromise
    this.#closed = true
    this.#closePromise = (async () => {
      try {
        await this.#transport.disposeSession(this.#sessionId)
      } catch {
        // session 已随进程失效；继续关进程。
      }
      try {
        await this.#transport.close()
      } catch {
        // 进程不在了就是成功关闭。
      }
    })()
    return this.#closePromise
  }

  /* ─────────────────── 曲面控制网 / 未修剪面（K3） ─────────────────── */

  async createGeoBsplineSurface(
    spec: GeoBsplineSurfaceSpec,
  ): Promise<GeoSurfaceControlNet> {
    return this.#call(async () => {
      const result = await this.#transport.createBsplineSurface(this.#sessionId, spec)
      this.#surfaces.add(result.surfaceId)
      return result.controlNet
    })
  }

  async readGeoSurfaceControlNet(surfaceId: GeoSurfaceId): Promise<GeoSurfaceControlNet> {
    return this.#call(async () => {
      const net = await this.#transport.readSurfaceControlNet(this.#sessionId, surfaceId)
      this.#surfaces.add(net.surfaceId)
      return net
    })
  }

  async setGeoSurfacePole(
    surfaceId: GeoSurfaceId,
    edit: GeoSurfacePoleEdit,
  ): Promise<GeoSurfaceControlNet> {
    return this.#call(async () => {
      const net = await this.#transport.setSurfacePole(
        this.#sessionId,
        surfaceId,
        edit.u,
        edit.v,
        edit.point,
      )
      this.#surfaces.add(net.surfaceId)
      return net
    })
  }

  async untrimGeoSurface(
    surfaceId: GeoSurfaceId,
    options?: GeoUntrimOptions,
  ): Promise<GeoUntrimmedFace> {
    return this.#call(async () => {
      const tolerance = options?.tolerance
      if (
        tolerance !== undefined &&
        (!Number.isFinite(tolerance) || tolerance <= 0)
      ) {
        throw solidError(
          'solid-invalid-parameter',
          `tolerance 必须是正有限数（收到 ${String(tolerance)}）。`,
          'tolerance',
        )
      }
      // sidecar 只有 deflection（弦高），没有角度参数；只把 chord 映射过去，
      // 角度由 OCCT 的固定 0.5 rad 兜底。调用方传 angle 不会改变网格。
      const tessellation = options?.tessellation
      let deflection: number | undefined
      if (tessellation !== undefined) {
        const resolved = resolveTessellationOptions(tessellation)
        if (!resolved.ok) throw resolved.error
        deflection = resolved.value.chord
      }
      const result = await this.#transport.rebuildFace(
        this.#sessionId,
        surfaceId,
        tolerance,
        deflection,
      )
      this.#faces.add(result.faceId)
      return {
        surfaceId,
        faceId: result.faceId,
        faceCount: result.faceCount,
        triangleCount: result.triangleCount,
        area: result.area,
        bounds: result.bounds,
        mesh: result.mesh,
      }
    })
  }

  /**
   * 三角网格 → 多面 B-Rep（P262，native-only 扩展，不在 `SolidKernel` 契约里）。
   *
   * 与 `untrimGeoSurface` 同理：调用方先查 `capabilities` / 本方法是否存在，
   * 不要在只认完整 `SolidKernel` 的装配代码里直接调用。旧 sidecar 或缺传输
   * 替身时以 `solid-kernel-unavailable` 明确拒绝，不返回空快照。
   */
  async meshToBrep(spec: NativeMeshBrepSpec): Promise<NativeMeshBrepResult> {
    return this.#call(async () => {
      const transport = this.#transport
      if (transport.meshToBrep === undefined || !this.#nativeCapabilities.meshToBrep) {
        throw solidError(
          'solid-kernel-unavailable',
          '该 sidecar 构建未绑定 MeshToNURBS（meshToBrep）；' +
            '请按 native/occt-sidecar/README.md 重新构建 sidecar。',
          'meshToBrep',
        )
      }
      return transport.meshToBrep(this.#sessionId, spec)
    })
  }

  /* ─────────────── 未绑定的 SolidKernel 方法（明确拒绝） ─────────────── */

  async create(_spec: CreateBodySpec): Promise<CreateBodyResult> {
    throw this.#unavailable('create', 'body 构造（箱/球/柱/锥）')
  }

  async boolean(_op: BooleanOp, _a: BodyId, _b: BodyId): Promise<never> {
    throw this.#unavailable('boolean', 'B-Rep 布尔')
  }

  async transform(_spec: TransformSpec): Promise<TransformResult> {
    throw this.#unavailable('transform', '变换')
  }

  async tessellate(
    _bodyId: BodyId,
    _options?: TessellationOptions,
  ): Promise<TessellationResult> {
    throw this.#unavailable('tessellate', 'body 网格化')
  }

  async query(_bodyId: BodyId, _query: SolidQuery): Promise<SolidQueryResult> {
    throw this.#unavailable('query', 'body 查询/射线')
  }

  async import(_format: ImportFormat, _bytes: Uint8Array): Promise<ImportResult> {
    throw this.#unavailable('import', 'STEP/IGES/BREP 导入')
  }

  async export(_bodyId: BodyId, _format: IoFormat): Promise<ExportResult> {
    throw this.#unavailable('export', 'STEP/IGES/STL/BREP 导出')
  }

  async dispose(_bodyId: BodyId): Promise<boolean> {
    throw this.#unavailable('dispose', 'body 释放（本内核没有 body）')
  }

  /* ─────────────────────────── 内部 ─────────────────────────── */

  #ensureOpen(): void {
    if (this.#closed) {
      throw solidError(
        'solid-kernel-unavailable',
        '原生 OCCT 内核已关闭；请重新创建 NativeOcctKernel。',
      )
    }
  }

  async #call<T>(run: () => Promise<T>): Promise<T> {
    this.#ensureOpen()
    try {
      return await run()
    } catch (error) {
      throw toKernelError(error)
    }
  }

  #unavailable(method: string, detail: string): SolidKernelError {
    return solidError(
      'solid-kernel-unavailable',
      `原生 OCCT 最小内核未绑定 ${method}（${detail}）。` +
        'sidecar 当前提供 status / 控制网读改 / 未修剪面重建 / MeshToNURBS 转换；' +
        '曲线、曲面构造、B-rep、布尔与 IO 请用 wasm 后端。',
      method,
    )
  }
}

/** 从握手推导能力表：只打开 sidecar 真的声明支持的方法。 */
function capabilitiesFromHandshake(handshake: NativeSidecarHandshake): KernelCapabilities {
  const caps = handshake.capabilities
  return nativeKernelCapabilities(`occt@${handshake.occtVersion}`, {
    surfaceControlNet:
      caps.createBsplineSurface && caps.readSurfaceControlNet && caps.setSurfacePole,
    // K3 的 untrim 是"从曲面重建自然参数域面"，依赖 sidecar 的 rebuildFace。
    untrim: caps.rebuildFace,
  })
}

/** 客户端错误 → 契约错误；已经是契约错误时原样返回（保留 code/field）。 */
function toKernelError(error: unknown): SolidKernelError {
  if (isSolidKernelError(error)) return error
  if (isNativeOcctSidecarError(error)) {
    switch (error.code) {
      case 'sidecar-invalid-parameter':
        return solidError('solid-invalid-parameter', error.message)
      case 'sidecar-shape-not-found':
        return solidError('solid-body-not-found', error.message)
      case 'sidecar-session-not-found':
      case 'sidecar-handshake-required':
      case 'sidecar-capability-missing':
        return solidError('solid-kernel-unavailable', error.message)
      case 'sidecar-crashed':
        return solidError('solid-kernel-crashed', error.message)
      case 'sidecar-timeout':
        return solidError('solid-timeout', error.message)
      case 'sidecar-limit-exceeded':
        // 上限有三角形数（近似"太大"）也有 session/形状数（内核状态），
        // 统一报 operation-failed 比猜一个具体码更诚实。
        return solidError('solid-operation-failed', error.message)
      case 'sidecar-operation-failed':
      case 'sidecar-internal-error':
      case 'sidecar-protocol-invalid':
        return solidError('solid-operation-failed', error.message)
      case 'sidecar-missing':
      case 'sidecar-start-failed':
        return solidError('geometry-native-unavailable', error.message)
    }
  }
  return errorFromUnknown(error, 'solid-operation-failed', '原生 OCCT 内核操作失败')
}

function messageOfKernel(value: unknown): string {
  return errorFromUnknown(value).message
}

/**
 * 读 sidecar 进程 RSS（Linux `/proc/<pid>/status`）。
 *
 * 读不到就返回 0，不在状态接口里抛错：RSS 是诊断值，不是契约判定依据。
 * 非 Linux 平台没有 `/proc`，同样返回 0（不假装有值）。
 */
function readRssBytes(pid: number | undefined): number {
  if (pid === undefined) return 0
  try {
    const status = readFileSync(`/proc/${pid}/status`, 'utf8')
    const match = /^VmRSS:\s+(\d+)\s+kB$/m.exec(status)
    const kilobytes = match?.[1] === undefined ? undefined : Number(match[1])
    return kilobytes === undefined || !Number.isFinite(kilobytes) ? 0 : kilobytes * 1024
  } catch {
    return 0
  }
}
