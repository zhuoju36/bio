/**
 * 原生 `SolidKernel` 适配（K3）：body 核心契约 + 控制网 / 未修剪面扩展。
 *
 * ## 绑定范围
 *
 * K3 的 sidecar 已绑 `SolidKernel` 的**核心方法**：`create`（箱/球/柱/锥）、
 * `boolean`（union/cut/common）、`transform`、`tessellate`、`query`
 * （mass/bbox/valid/ray）、`import`/`export`（BREP、STL；STEP/IGES 因
 * sidecar 未编 DataExchange 明确报 `solid-unsupported-format`）与 `dispose`。
 *
 * 能力表仍按**实际绑定**推导：
 * - `status` / `capabilities` / `close` + body 方法是一组；
 * - `surfaceControlNet` / `untrim` 来自握手；
 * - `curve` / `surface` / `brep` 等原生扩展仍未绑定，保持 false，不在客户端
 *   伪造成功（旧 sidecar 没报 `solidKernel` 时，body 方法仍以
 *   `solid-kernel-unavailable` 明确拒绝）。
 *
 * ## 控制网 / 未修剪面
 *
 * 这两个功能不在 `SolidKernel` 里，而在 {@link GeoSurfaceControlNetKernel}
 * 扩展接口里；`NativeOcctKernelFactory.create()` 返回本类，调用方先查
 * `capabilities.surfaceControlNet` / `capabilities.untrim` 再使用对应方法。
 */

import { readFileSync } from 'node:fs'

import {
  BOOLEAN_OPS,
  IMPORT_FORMATS,
  IO_FORMATS,
  PRIMITIVE_KINDS,
  errorFromUnknown,
  isSolidKernelError,
  nativeKernelCapabilities,
  resolveTessellationOptions,
  solidError,
} from '@building-in-one/bio-solid'
import type {
  BooleanOp,
  BooleanResult,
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
} from '@building-in-one/bio-solid'

import { isNativeOcctSidecarError } from './errors.ts'
import type {
  CreateBsplineSurfaceSpec,
  NativeBodyTessellationOptions,
  NativeBrepBlendEdgeSpec,
  NativeBrepBlendSurfaceSpec,
  NativeBrepFilletSpec,
  NativeBrepUntrimSpec,
  NativeMatchSurfaceSpec,
  NativeMeshBrepSpec,
  NativeNetworkSurfaceSpec,
} from './client.ts'
import type {
  NativeBodyInfo,
  NativeBodyQueryResult,
  NativeBodyTessellation,
  NativeBrepBlendEdgeResult,
  NativeBrepBlendSurfaceResult,
  NativeBrepFilletResult,
  NativeBrepUntrimResult,
  NativeControlNet,
  NativeExportResult,
  NativeFaceResult,
  NativeMatchSurfaceResult,
  NativeMeshBrepResult,
  NativeNetworkSurfaceResult,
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
  /**
   * 任意 B-Rep 的选定边倒圆角（P269）。可选：旧传输替身没有它时，内核按能力
   * 缺失明确拒绝，而不是把未知方法发出去。
   */
  filletBrepEdges?(
    sessionId: string,
    spec: NativeBrepFilletSpec,
  ): Promise<NativeBrepFilletResult>
  /**
   * B-Rep 单张面的反修剪（P307 Untrim 面）。可选：旧传输替身没有它时，内核
   * 按能力缺失明确拒绝，而不是把未知方法发出去。
   */
  untrimBrepFace?(
    sessionId: string,
    spec: NativeBrepUntrimSpec,
  ): Promise<NativeBrepUntrimResult>
  /**
   * 边混接（P305 BlendEdge）。可选：旧传输替身按能力缺失明确拒绝。
   */
  blendBrepEdges?(
    sessionId: string,
    spec: NativeBrepBlendEdgeSpec,
  ): Promise<NativeBrepBlendEdgeResult>
  /**
   * 面混接（P305 Surface Blend）。可选：旧传输替身按能力缺失明确拒绝。
   */
  blendBrepSurfaces?(
    sessionId: string,
    spec: NativeBrepBlendSurfaceSpec,
  ): Promise<NativeBrepBlendSurfaceResult>
  /**
   * 曲线网建面（P274 NetworkSrf）。可选：旧传输替身没有它时，内核按能力
   * 缺失明确拒绝，而不是把未知方法发出去。
   */
  networkSurface?(
    sessionId: string,
    spec: NativeNetworkSurfaceSpec,
  ): Promise<NativeNetworkSurfaceResult>
  /**
   * 曲面匹配（P306 MatchSrf）。可选：旧传输替身没有它时，内核按能力缺失
   * 明确拒绝，而不是把未知方法发出去。
   */
  matchSurface?(
    sessionId: string,
    spec: NativeMatchSurfaceSpec,
  ): Promise<NativeMatchSurfaceResult>
  /* K3 body 方法：可选是为了让旧内存替身继续编译；能力缺失时内核明确拒绝。 */
  createBody?(sessionId: string, spec: CreateBodySpec): Promise<NativeBodyInfo>
  booleanBody?(
    sessionId: string,
    op: BooleanOp,
    a: BodyId,
    b: BodyId,
  ): Promise<NativeBodyInfo>
  transformBody?(sessionId: string, spec: TransformSpec): Promise<NativeBodyInfo>
  tessellateBody?(
    sessionId: string,
    bodyId: BodyId,
    options?: NativeBodyTessellationOptions,
  ): Promise<NativeBodyTessellation>
  queryBody?(
    sessionId: string,
    bodyId: BodyId,
    query: SolidQuery,
  ): Promise<NativeBodyQueryResult>
  importBody?(
    sessionId: string,
    format: ImportFormat,
    bytes: Uint8Array,
  ): Promise<NativeBodyInfo>
  exportBody?(sessionId: string, bodyId: BodyId, format: IoFormat): Promise<NativeExportResult>
  disposeBody?(sessionId: string, bodyId: BodyId): Promise<boolean>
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
 * 原生 OCCT 内核（K3）。
 *
 * 只实现 sidecar 已绑定的方法；未绑定的能力明确拒绝。实例通过
 * {@link NativeOcctKernel.open} 创建（启动、握手、建 session 是同一个原子步骤，
 * 避免调用方拿到一个 session 还没建的半成品）。
 */
export class NativeOcctKernel implements SolidKernel, GeoSurfaceControlNetKernel {
  readonly #transport: NativeOcctKernelTransport
  readonly #sessionId: string
  readonly #version: string
  readonly #capabilities: KernelCapabilities
  /** 握手自报的 sidecar 能力（含 `KernelCapabilities` 之外的 P262/K3 扩展项）。 */
  readonly #nativeCapabilities: NativeSidecarCapabilities
  readonly #loadMs: number
  readonly #surfaces = new Set<string>()
  readonly #faces = new Set<string>()
  /**
   * 本内核创建的 body id。
   *
   * 只用于 `status().bodies/bodyIds` 与 dispose 后的计数；body 句柄本体在
   * sidecar 的 session 里。这样旧 sidecar（没有 body 方法）仍报 0。
   */
  readonly #bodies = new Set<string>()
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
        bodies: this.#bodies.size,
        bodyIds: [...this.#bodies],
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
    this.#bodies.clear()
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

  /**
   * 任意 B-Rep 的选定边倒圆角（P269，native-only 扩展）。
   *
   * 与 `meshToBrep` 同属"传输层扩展"：调用方先查 `capabilities.brepFillet`
   * （本类从握手 `filletBrepEdges` 推导）。旧 sidecar 或缺传输替身时以
   * `solid-kernel-unavailable` 明确拒绝，不返回空 BRep。
   */
  async filletBrepEdges(spec: NativeBrepFilletSpec): Promise<NativeBrepFilletResult> {
    return this.#call(async () => {
      const transport = this.#transport
      if (transport.filletBrepEdges === undefined || !this.#nativeCapabilities.filletBrepEdges) {
        throw solidError(
          'solid-kernel-unavailable',
          '该 sidecar 构建未绑定边圆角（filletBrepEdges / brepFillet）；' +
            '请按 native/occt-sidecar/README.md 重新构建 sidecar。',
          'brepFillet',
        )
      }
      return transport.filletBrepEdges(this.#sessionId, spec)
    })
  }

  /**
   * B-Rep 单张面的反修剪（P307，native-only 扩展）。
   *
   * 与 `filletBrepEdges` 同属"传输层扩展"：调用方先查
   * `capabilities.brepUntrim`（本类从握手 `untrimBrepFace` 推导）。旧 sidecar
   * 或缺传输替身时以 `solid-kernel-unavailable` 明确拒绝，不返回未改动的
   * BRep（不伪造"已恢复"）。
   */
  async untrimBrepFace(spec: NativeBrepUntrimSpec): Promise<NativeBrepUntrimResult> {
    return this.#call(async () => {
      const transport = this.#transport
      if (transport.untrimBrepFace === undefined || !this.#nativeCapabilities.untrimBrepFace) {
        throw solidError(
          'solid-kernel-unavailable',
          '该 sidecar 构建未绑定面级反修剪（untrimBrepFace / brepUntrim）；' +
            '请按 native/occt-sidecar/README.md 重新构建 sidecar。',
          'brepUntrim',
        )
      }
      return transport.untrimBrepFace(this.#sessionId, spec)
    })
  }

  /**
   * 边混接（P305 BlendEdge，native-only 扩展）。
   *
   * 调用方先查 `capabilities.brepBlend`（本类从握手 `blendBrepEdges` 推导）。
   * 旧 sidecar 或缺传输替身时以 `solid-kernel-unavailable` 明确拒绝。
   */
  async blendBrepEdges(spec: NativeBrepBlendEdgeSpec): Promise<NativeBrepBlendEdgeResult> {
    return this.#call(async () => {
      const transport = this.#transport
      if (transport.blendBrepEdges === undefined || !this.#nativeCapabilities.blendBrepEdges) {
        throw solidError(
          'solid-kernel-unavailable',
          '该 sidecar 构建未绑定边混接（blendBrepEdges / brepBlend）；' +
            '请按 native/occt-sidecar/README.md 重新构建 sidecar。',
          'brepBlend',
        )
      }
      return transport.blendBrepEdges(this.#sessionId, spec)
    })
  }

  /**
   * 面混接（P305 Surface Blend，native-only 扩展）。
   *
   * 调用方先查 `capabilities.surfaceBlend`（本类从握手 `blendBrepSurfaces`
   * 推导）。G2 由 sidecar 明确拒绝；G1 未达相切阈值时同样失败，不返回
   * "名义 G1"的面。
   */
  async blendBrepSurfaces(
    spec: NativeBrepBlendSurfaceSpec,
  ): Promise<NativeBrepBlendSurfaceResult> {
    return this.#call(async () => {
      const transport = this.#transport
      if (
        transport.blendBrepSurfaces === undefined ||
        !this.#nativeCapabilities.blendBrepSurfaces
      ) {
        throw solidError(
          'solid-kernel-unavailable',
          '该 sidecar 构建未绑定面混接（blendBrepSurfaces / surfaceBlend）；' +
            '请按 native/occt-sidecar/README.md 重新构建 sidecar。',
          'surfaceBlend',
        )
      }
      return transport.blendBrepSurfaces(this.#sessionId, spec)
    })
  }



  /**
   * 曲线网建面（P274 NetworkSrf，native-only 扩展）。
   *
   * 与 `filletBrepEdges` 同属"传输层扩展"：调用方先查 `capabilities.surfaceNetwork`
   * （本类从握手 `networkSurface` 推导）。旧 sidecar 或缺传输替身时以
   * `solid-kernel-unavailable` 明确拒绝，不返回空面。
   */
  async buildNetworkSurface(spec: NativeNetworkSurfaceSpec): Promise<NativeNetworkSurfaceResult> {
    return this.#call(async () => {
      const transport = this.#transport
      if (transport.networkSurface === undefined || !this.#nativeCapabilities.networkSurface) {
        throw solidError(
          'solid-kernel-unavailable',
          '该 sidecar 构建未绑定曲线网建面（networkSurface / surfaceNetwork）；' +
            '请按 native/occt-sidecar/README.md 重新构建 sidecar。',
          'surfaceNetwork',
        )
      }
      return transport.networkSurface(this.#sessionId, spec)
    })
  }

  /**
   * 曲面匹配（P306 MatchSrf，native-only 扩展）。
   *
   * 与 `buildNetworkSurface` 同属"传输层扩展"：调用方先查
   * `capabilities.surfaceMatch`（本类从握手 `matchSurface` 推导）。结果只改
   * 源曲面极点，行列/次数不变，因此可直接写回文档级 NURBS 曲面（一条 undo）。
   */
  async matchSurface(spec: NativeMatchSurfaceSpec): Promise<NativeMatchSurfaceResult> {
    return this.#call(async () => {
      const transport = this.#transport
      if (transport.matchSurface === undefined || !this.#nativeCapabilities.matchSurface) {
        throw solidError(
          'solid-kernel-unavailable',
          '该 sidecar 构建未绑定曲面匹配（matchSurface / surfaceMatch）；' +
            '请按 native/occt-sidecar/README.md 重新构建 sidecar。',
          'surfaceMatch',
        )
      }
      return transport.matchSurface(this.#sessionId, spec)
    })
  }

  /* ─────────────── `SolidKernel` 核心 body 方法（K3） ─────────────── */

  async create(spec: CreateBodySpec): Promise<CreateBodyResult> {
    return this.#call(async () => {
      assertCreateSpec(spec)
      this.#requireBodyCapability('create', 'bodyCreate')
      const transport = this.#transport
      if (transport.createBody === undefined) {
        throw this.#unavailable('create', '传输层没有 createBody')
      }
      const result = await transport.createBody(this.#sessionId, spec)
      this.#bodies.add(result.bodyId)
      return { bodyId: result.bodyId, mass: result.mass, faceCount: result.faceCount }
    })
  }

  async boolean(op: BooleanOp, a: BodyId, b: BodyId): Promise<BooleanResult> {
    return this.#call(async () => {
      assertBooleanSpec(op, a, b)
      this.#requireBodyCapability('boolean', 'bodyBoolean')
      const transport = this.#transport
      if (transport.booleanBody === undefined) {
        throw this.#unavailable('boolean', '传输层没有 booleanBody')
      }
      const result = await transport.booleanBody(this.#sessionId, op, a, b)
      this.#bodies.add(result.bodyId)
      return { bodyId: result.bodyId, mass: result.mass, faceCount: result.faceCount }
    })
  }

  async transform(spec: TransformSpec): Promise<TransformResult> {
    return this.#call(async () => {
      assertTransformSpec(spec)
      this.#requireBodyCapability('transform', 'bodyTransform')
      const transport = this.#transport
      if (transport.transformBody === undefined) {
        throw this.#unavailable('transform', '传输层没有 transformBody')
      }
      const result = await transport.transformBody(this.#sessionId, spec)
      return { bodyId: result.bodyId, mass: result.mass, faceCount: result.faceCount }
    })
  }

  async tessellate(
    bodyId: BodyId,
    options?: TessellationOptions,
  ): Promise<TessellationResult> {
    return this.#call(async () => {
      assertNonEmpty(bodyId, 'bodyId')
      // 与 wasm 同一条口径：显式 chord/angle 优先于 lod；非法 LOD/数值在这里
      // 拒绝，不把 `NaN` 发到 sidecar 再变成 OCCT 异常。
      const resolved = resolveTessellationOptions(options)
      if (!resolved.ok) throw resolved.error
      this.#requireBodyCapability('tessellate', 'bodyTessellate')
      const transport = this.#transport
      if (transport.tessellateBody === undefined) {
        throw this.#unavailable('tessellate', '传输层没有 tessellateBody')
      }
      const result = await transport.tessellateBody(this.#sessionId, bodyId, {
        chord: resolved.value.chord,
        angle: resolved.value.angle,
      })
      return {
        mesh: result.mesh,
        faceCount: result.faceCount,
        triangleCount: result.triangleCount,
      }
    })
  }

  async query(bodyId: BodyId, query: SolidQuery): Promise<SolidQueryResult> {
    return this.#call(async () => {
      assertNonEmpty(bodyId, 'bodyId')
      assertQuerySpec(query)
      this.#requireBodyCapability('query', 'bodyQuery')
      const transport = this.#transport
      if (transport.queryBody === undefined) {
        throw this.#unavailable('query', '传输层没有 queryBody')
      }
      return transport.queryBody(this.#sessionId, bodyId, query)
    })
  }

  async import(format: ImportFormat, bytes: Uint8Array): Promise<ImportResult> {
    return this.#call(async () => {
      if (!(IMPORT_FORMATS as readonly string[]).includes(format)) {
        throw solidError(
          'solid-unsupported-format',
          `不支持的导入格式：${String(format)}（本期 step / iges / brep；STL 只导出）。`,
          'format',
        )
      }
      if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
        throw solidError('solid-invalid-parameter', '导入字节不能为空（Uint8Array）。', 'bytes')
      }
      this.#requireSolidKernel('import')
      this.#requireImportFormat(format)
      const transport = this.#transport
      if (transport.importBody === undefined) {
        throw this.#unavailable('import', '传输层没有 importBody')
      }
      const result = await transport.importBody(this.#sessionId, format, bytes)
      this.#bodies.add(result.bodyId)
      return { bodyId: result.bodyId, mass: result.mass, faceCount: result.faceCount }
    })
  }

  async export(bodyId: BodyId, format: IoFormat): Promise<ExportResult> {
    return this.#call(async () => {
      assertNonEmpty(bodyId, 'bodyId')
      if (!(IO_FORMATS as readonly string[]).includes(format)) {
        throw solidError(
          'solid-unsupported-format',
          `不支持的导出格式：${String(format)}（本期 step / iges / stl / brep）。`,
          'format',
        )
      }
      this.#requireSolidKernel('export')
      this.#requireExportFormat(format)
      const transport = this.#transport
      if (transport.exportBody === undefined) {
        throw this.#unavailable('export', '传输层没有 exportBody')
      }
      const result = await transport.exportBody(this.#sessionId, bodyId, format)
      return { bytes: result.bytes, filename: result.filename }
    })
  }

  async dispose(bodyId: BodyId): Promise<boolean> {
    return this.#call(async () => {
      assertNonEmpty(bodyId, 'bodyId')
      this.#requireBodyCapability('dispose', 'bodyDispose')
      const transport = this.#transport
      if (transport.disposeBody === undefined) {
        throw this.#unavailable('dispose', '传输层没有 disposeBody')
      }
      const disposed = await transport.disposeBody(this.#sessionId, bodyId)
      if (disposed) this.#bodies.delete(bodyId)
      return disposed
    })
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

  #requireSolidKernel(method: string): void {
    if (this.#nativeCapabilities.solidKernel !== true) {
      throw this.#unavailable(
        method,
        '该 sidecar 构建未声明 solidKernel（K3 之前的旧 binary）',
      )
    }
  }

  #requireBodyCapability(
    method: string,
    capability: keyof NativeSidecarCapabilities,
  ): void {
    this.#requireSolidKernel(method)
    if (this.#nativeCapabilities[capability] !== true) {
      throw this.#unavailable(method, `握手未声明 ${capability} 能力`)
    }
  }

  #requireImportFormat(format: ImportFormat): void {
    if (format === 'step' || format === 'iges') {
      const available =
        format === 'step'
          ? this.#nativeCapabilities.stepImport
          : this.#nativeCapabilities.igesImport
      if (!available) {
        // 这是**格式**不可用，不是内核不可用：HTTP 400 比 503 更能指向
        // "换格式"而不是"换部署"。
        throw solidError(
          'solid-unsupported-format',
          `该 sidecar 构建未编译 DataExchange，不支持 ${format} 导入；` +
            '只支持 brep（BRepTools 文本）。',
          'format',
        )
      }
      return
    }
    if (this.#nativeCapabilities.brepImport !== true) {
      throw this.#unavailable('import', '握手未声明 brepImport 能力')
    }
  }

  #requireExportFormat(format: IoFormat): void {
    if (format === 'step' || format === 'iges') {
      const available =
        format === 'step'
          ? this.#nativeCapabilities.stepExport
          : this.#nativeCapabilities.igesExport
      if (!available) {
        throw solidError(
          'solid-unsupported-format',
          `该 sidecar 构建未编译 DataExchange，不支持 ${format} 导出；` +
            '只支持 brep / stl。',
          'format',
        )
      }
      return
    }
    const capability = format === 'brep' ? 'brepExport' : 'stlExport'
    if (this.#nativeCapabilities[capability] !== true) {
      throw this.#unavailable('export', `握手未声明 ${capability} 能力`)
    }
  }

  #unavailable(method: string, detail: string): SolidKernelError {
    return solidError(
      'solid-kernel-unavailable',
      `原生 OCCT 内核未绑定 ${method}（${detail}）。` +
        '请确认 sidecar 构建已声明该能力（native/occt-sidecar/README.md）；' +
        '曲线、曲面构造等未绑定的扩展能力请用 wasm 后端。',
      method,
    )
  }
}

/* ─────────────────────────── 参数校验（契约边界） ─────────────────────────── */

function assertNonEmpty(value: string, field: string): void {
  if (typeof value !== 'string' || value.trim() === '') {
    throw solidError('solid-invalid-parameter', `${field} 必须是非空字符串。`, field)
  }
}

function assertVec3Value(value: readonly number[] | undefined, field: string): void {
  if (
    value === undefined ||
    value.length !== 3 ||
    !Number.isFinite(value[0]) ||
    !Number.isFinite(value[1]) ||
    !Number.isFinite(value[2])
  ) {
    throw solidError('solid-invalid-parameter', `${field} 必须是 3 个有限数值。`, field)
  }
}

function assertCreateSpec(spec: CreateBodySpec): void {
  if (!(PRIMITIVE_KINDS as readonly string[]).includes(spec.kind)) {
    throw solidError(
      'solid-invalid-parameter',
      `未知基本体 kind：${String(spec.kind)}（可选 box / cylinder / cone / sphere）。`,
      'kind',
    )
  }
  if (!Array.isArray(spec.size)) {
    throw solidError('solid-invalid-parameter', 'size 必须是数值数组。', 'size')
  }
  const needed =
    spec.kind === 'box' ? 3 : spec.kind === 'cylinder' ? 2 : spec.kind === 'cone' ? 3 : 1
  if (spec.size.length < needed) {
    throw solidError(
      'solid-invalid-parameter',
      `kind=${spec.kind} 需要至少 ${needed} 个 size 分量（收到 ${spec.size.length}）。`,
      'size',
    )
  }
  for (let index = 0; index < needed; index += 1) {
    const value = spec.size[index]
    if (value === undefined || !Number.isFinite(value)) {
      throw solidError(
        'solid-invalid-parameter',
        `size[${index}] 必须是有限数值（收到 ${String(value)}）。`,
        `size[${index}]`,
      )
    }
    const allowZero = spec.kind === 'cone' && index === 1
    if (allowZero ? value < 0 : value <= 0) {
      throw solidError(
        'solid-invalid-parameter',
        `size[${index}] 必须${allowZero ? '非负' : '大于 0'}（收到 ${value}）。`,
        `size[${index}]`,
      )
    }
  }
  if (spec.position !== undefined) assertVec3Value(spec.position, 'position')
}

function assertBooleanSpec(op: BooleanOp, a: BodyId, b: BodyId): void {
  if (!(BOOLEAN_OPS as readonly string[]).includes(op)) {
    throw solidError(
      'solid-invalid-parameter',
      `未知布尔运算：${String(op)}（可选 union / cut / common）。`,
      'op',
    )
  }
  assertNonEmpty(a, 'a')
  assertNonEmpty(b, 'b')
  if (a === b) {
    throw solidError('solid-invalid-parameter', '布尔运算的两个 body 不能相同（b）。', 'b')
  }
}

function assertTransformSpec(spec: TransformSpec): void {
  assertNonEmpty(spec.bodyId, 'bodyId')
  let hasTransform = false
  if (spec.translate !== undefined) {
    assertVec3Value(spec.translate, 'translate')
    hasTransform = true
  }
  if (spec.rotate !== undefined) {
    assertVec3Value(spec.rotate.axis, 'rotate.axis')
    if (!Number.isFinite(spec.rotate.angle)) {
      throw solidError(
        'solid-invalid-parameter',
        `rotate.angle 必须是有限数（收到 ${String(spec.rotate.angle)}）。`,
        'rotate.angle',
      )
    }
    const axis = spec.rotate.axis
    if (Math.hypot(axis[0], axis[1], axis[2]) <= 0) {
      throw solidError('solid-invalid-parameter', 'rotate.axis 不能是零向量。', 'rotate.axis')
    }
    if (spec.rotate.center !== undefined) assertVec3Value(spec.rotate.center, 'rotate.center')
    hasTransform = true
  }
  if (spec.scale !== undefined) {
    if (!Number.isFinite(spec.scale) || spec.scale <= 0) {
      throw solidError(
        'solid-invalid-parameter',
        `scale 必须是有限正数（收到 ${String(spec.scale)}）。`,
        'scale',
      )
    }
    hasTransform = true
  }
  if (!hasTransform) {
    throw solidError(
      'solid-invalid-parameter',
      'transform 至少需要 translate / rotate / scale 之一。',
      'translate',
    )
  }
}

function assertQuerySpec(query: SolidQuery): void {
  switch (query.kind) {
    case 'mass':
      if (query.withInertia !== undefined && typeof query.withInertia !== 'boolean') {
        throw solidError(
          'solid-invalid-parameter',
          'query.withInertia 给出时必须是布尔值。',
          'query.withInertia',
        )
      }
      return
    case 'bbox':
    case 'valid':
      return
    case 'ray': {
      assertVec3Value(query.ray.origin, 'query.ray.origin')
      assertVec3Value(query.ray.direction, 'query.ray.direction')
      const direction = query.ray.direction
      if (Math.hypot(direction[0], direction[1], direction[2]) <= 0) {
        throw solidError(
          'solid-invalid-parameter',
          'query.ray.direction 不能是零向量。',
          'query.ray.direction',
        )
      }
      return
    }
    default: {
      const unknownQuery: { kind?: unknown } = query
      throw solidError(
        'solid-invalid-parameter',
        `未知查询 kind：${String(unknownQuery.kind)}（可选 mass / bbox / valid / ray）。`,
        'query.kind',
      )
    }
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
    // P269：边圆角（brepFillet）只在 sidecar 真的声明 filletBrepEdges 时绑定。
    brepFillet: caps.filletBrepEdges === true,
    // P274：曲线网建面（surfaceNetwork）只在 sidecar 真的声明 networkSurface 时绑定。
    surfaceNetwork: caps.networkSurface === true,
    // P307：面级反修剪（brepUntrim）只在 sidecar 真的声明 untrimBrepFace 时绑定。
    brepUntrim: caps.untrimBrepFace === true,
    // P305：边混接/面混接只在 sidecar 真的声明方法时绑定。
    brepBlend: caps.blendBrepEdges === true,
    surfaceBlend: caps.blendBrepSurfaces === true,
    // P306：曲面匹配（surfaceMatch）只在 sidecar 真的声明 matchSurface 时绑定。
    surfaceMatch: caps.matchSurface === true,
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
      case 'sidecar-import-failed':
        return solidError('solid-import-failed', error.message)
      case 'sidecar-export-failed':
        return solidError('solid-export-failed', error.message)
      case 'sidecar-unsupported-format':
        return solidError('solid-unsupported-format', error.message)
      case 'sidecar-missing':
      case 'sidecar-start-failed':
      case 'sidecar-version-mismatch':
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
