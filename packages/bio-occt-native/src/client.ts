/**
 * `NativeOcctSidecar`：原生 OCCT sidecar 的 Node 客户端（K2）。
 *
 * ## 生命周期
 *
 * ```text
 * start() ──spawn──▶ 子进程 ──handshake──▶ 握手结果
 *   │
 *   ├─ createSession / tessellateBox / readSurfaceControlNet / …
 *   └─ close() ──shutdown──▶ stdin EOF ──（宽限）──▶ SIGKILL
 * ```
 *
 * ## 为什么所有调用串行
 *
 * OCCT 的 B-Rep 操作不是线程安全的，sidecar 自己也是单线程事件循环。客户端
 * 用一条 Promise 队列串行发送，与 wasm 客户端的语义一致；并发调用者不会因为
 * 队列顺序不同而拿到交错的结果。
 *
 * ## 超时 = 杀进程
 *
 * OCCT 调用是同步的，进程在计算期间不会响应取消消息（与 wasm worker 同理）。
 * 单次调用超时后没有"部分结果"可言，只能终止 sidecar；下一次调用自动 spawn
 * 新进程。**旧 session / 句柄随进程一起失效**，这是真实语义，客户端不假装
 * 它们还在。
 *
 * ## 崩溃自动重启
 *
 * 进程退出时把所有在途请求以 `sidecar-crashed` 拒绝、清空握手状态；下一条
 * 调用重新 spawn + handshake。`restart()` 供测试/运维显式触发同一条路径。
 *
 * ## 安全边界
 *
 * 只通过 stdin/stdout 通信，不监听端口、不解析命令行里的用户输入；spawn 不
 * 经过 shell（`shell: false`）。sidecar 路径来自 `BIO_OCCT_NATIVE_BIN`，由
 * 部署方控制。
 */

import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { accessSync, constants, existsSync } from 'node:fs'

import {
  BOOLEAN_OPS,
  IMPORT_FORMATS,
  IO_FORMATS,
  PRIMITIVE_KINDS,
  messageOf,
} from '@building-in-one/bio-solid'
import type {
  BooleanOp,
  CreateBodySpec,
  ImportFormat,
  IoFormat,
  SolidQuery,
  TransformSpec,
  Vec3,
} from '@building-in-one/bio-solid'

import { NativeOcctSidecarError, isNativeSidecarErrorCode } from './errors.ts'
import {
  checkNativeSidecarVersions,
  resolveNativeSidecarBinary,
} from './discovery.ts'
import {
  NATIVE_BODY_IMPORT_MAX_BYTES,
  NATIVE_SIDECAR_DEFAULT_STARTUP_TIMEOUT_MS,
  NATIVE_SIDECAR_DEFAULT_TIMEOUT_MS,
  NATIVE_SIDECAR_MAX_LINE_CHARS,
  NATIVE_SIDECAR_MAX_MESH_TO_BREP_TRIANGLES,
  NATIVE_SIDECAR_MAX_NETWORK_CURVE_POINTS,
  NATIVE_SIDECAR_MAX_STL_EXPORT_TRIANGLES,
  encodeRequestLine,
  parseBodyInfoResult,
  parseBodyQueryResult,
  parseBodyTessellationResult,
  parseBrepImportResult,
  parseBrepBlendEdgeResult,
  parseBrepBlendSurfaceResult,
  parseBrepFilletResult,
  parseBrepUntrimResult,
  parseControlNet,
  parseDisposedResult,
  parseExportResult,
  parseFaceResult,
  parseHandshakeResult,
  parseMeshBrepResult,
  parseMatchSurfaceResult,
  parseNetworkSurfaceResult,
  parseResponseLine,
  parseSessionResult,
  parseStatusResult,
  parseSurfaceResult,
  parseTessellationResult,
} from './protocol.ts'
import type {
  NativeBodyInfo,
  NativeBodyQueryResult,
  NativeBodyTessellation,
  NativeBrepImportOptions,
  NativeBrepImportResult,
  NativeBrepImportSpec,
  NativeBrepBlendEdgeResult,
  NativeBrepBlendSurfaceResult,
  NativeBrepFilletResult,
  NativeBrepUntrimResult,
  NativeControlNet,
  NativeExportResult,
  NativeFaceResult,
  NativeMeshBrepResult,
  NativeMatchSurfaceResult,
  NativeMatchSurfaceSide,
  NativeMatchSurfaceContinuity,
  NativeNetworkSurfaceResult,
  NativeSidecarCapabilities,
  NativeSidecarHandshake,
  NativeSidecarMethod,
  NativeSidecarStatus,
  NativeSurfaceResult,
  NativeTessellation,
} from './protocol.ts'

/** 构造参数。 */
export interface NativeOcctSidecarOptions {
  /**
   * sidecar 可执行文件路径；缺省时按 {@link resolveNativeSidecarBinary} 的
   * 顺序发现（`BIO_OCCT_NATIVE_BIN` → 随包相对路径）。
   *
   * 显式传入空字符串仍按"路径为空"报错：调用方写 `process.env.X ?? ''` 时，
   * 误配应当立刻可见，而不是悄悄回退到别的 binary。
   */
  readonly binPath?: string
  /**
   * 期望的 OCCT 版本（K4 版本闸门）：`7.9` 接受 7.9.x，`7.9.1` 要求补丁位
   * 完全相等。握手的 `occtVersion` 不满足时以 `sidecar-version-mismatch` 拒绝。
   */
  readonly expectedOcctVersion?: string
  /** 追加参数；缺省不传（协议只走 stdio）。 */
  readonly args?: readonly string[]
  /** 子进程工作目录；缺省继承当前进程。 */
  readonly cwd?: string
  /** 追加/覆盖环境变量；缺省完整继承。 */
  readonly env?: Readonly<Record<string, string | undefined>>
  /** 单次调用超时（毫秒）。 */
  readonly timeoutMs?: number
  /** 启动 + 握手超时（毫秒）。 */
  readonly startupTimeoutMs?: number
  /** close 时 SIGTERM 后的宽限期（毫秒），到点 SIGKILL。 */
  readonly closeGraceMs?: number
  /** 单行上限；缺省 {@link NATIVE_SIDECAR_MAX_LINE_CHARS}。 */
  readonly maxLineChars?: number
}

/** `tessellateBox` 参数。 */
export interface TessellateBoxSpec {
  readonly size: Vec3
  readonly origin?: Vec3
  readonly deflection?: number
}

/** `tessellateSphere` 参数。 */
export interface TessellateSphereSpec {
  readonly radius: number
  readonly center?: Vec3
  readonly deflection?: number
}

/** `filletBox` 参数（对 12 条棱统一倒圆角）。 */
export interface FilletBoxSpec {
  readonly size: Vec3
  readonly radius: number
  readonly origin?: Vec3
  readonly deflection?: number
}

/** body 网格化参数（K3）：`chord` 是弦高、`angle` 是角度偏差（弧度）。 */
export interface NativeBodyTessellationOptions {
  readonly chord?: number
  readonly angle?: number
}

/** `createBsplineSurface` 参数（clamped 均匀节点由 sidecar 生成）。 */
export interface CreateBsplineSurfaceSpec {
  /** `poles[u][v]`，u 行 / v 列，至少 2×2。 */
  readonly poles: readonly (readonly Vec3[])[]
  /** 可选权值，形状与 poles 一致；给出即按有理曲面构造。 */
  readonly weights?: readonly (readonly number[])[]
  /** 可选阶数；缺省取 min(3, 行数-1) / min(3, 列数-1)。 */
  readonly degreeU?: number
  readonly degreeV?: number
}

/**
 * `meshToBrep` 参数（P262）：三角网格 → 多面 B-Rep（MeshToNURBS 最小路径）。
 *
 * `positions` 是 flat xyz（米），`indices` 是 flat 三角顶点下标（0 基）。
 * 顶点/三角形上限由 {@link NATIVE_SIDECAR_MAX_MESH_TO_BREP_TRIANGLES} 与
 * sidecar 双侧判定；逐三角建面的 BRep 体积会随三角数线性增长。
 */
export interface NativeMeshBrepSpec {
  readonly positions: Float32Array | readonly number[]
  readonly indices: Uint32Array | readonly number[]
  /** 是否把同一平面上的相邻三角并成一张面（缺省 true，sidecar 默认）。 */
  readonly mergeCoplanar?: boolean
  /** 缝合容差（米，缺省 1e-6）：顶点必须落在这个距离内才会共享边。 */
  readonly tolerance?: number
  /** 结果 B-Rep 三角化的弦高（米，缺省 sidecar 的 0.01）。 */
  readonly deflection?: number
}

/**
 * `filletBrepEdges` 参数（P269）：任意 B-Rep 的**选定边**倒圆角。
 *
 * `bytes` 是 OCCT BREP 文本字节（例如 `polysurface.brep.dataBase64` 解码后、或
 * `exportBody('brep')` 的结果）。`edgeIndices` 是 0 基边号，顺序与
 * `topology.edges` / `TopExp::MapShapes(TopAbs_EDGE)` 一致；`selectAll: true`
 * 表示全部唯一边（用于盒体 12 棱统一切）。二者必须**恰好给一个**。
 *
 * 只支持单一半径；变半径/混接（BlendEdge）不在本方法范围，调用方应换能力。
 */
export interface NativeEdgeSelector {
  /**
   * 至少 2 个世界坐标点（首/尾；建议再带一个中点）。
   *
   * 用于跨内核选择同一条几何边：文档 `topology.edges` 可能按面重复导出
   * （一条边出现两次），直接传边号会在 sidecar 的唯一边表里错位。
   */
  readonly points: readonly Vec3[]
  /** 匹配容差（米，缺省 1e-3，范围 (0,1]）。 */
  readonly tolerance?: number
}

export interface NativeBrepFilletSpec {
  readonly bytes: Uint8Array | readonly number[]
  /** 圆角半径（米，> 0）。 */
  readonly radius: number
  /** 0 基边号（调用方与 sidecar 的唯一边表一致时用）。 */
  readonly edgeIndices?: readonly number[]
  /** 几何边选择器（跨内核稳定；与 edgeIndices 互斥）。 */
  readonly edgeSelectors?: readonly NativeEdgeSelector[]
  /** 全部唯一边；与前两者互斥。 */
  readonly selectAll?: boolean
  /** 结果 B-Rep 三角化的弦高（米，缺省 sidecar 的 0.01）。 */
  readonly deflection?: number
}

/** 边混接的半径规律（P305 BlendEdge）：常量 / 两端不同 / 沿边变半径。 */
export type NativeBlendRadiusLaw =
  | { readonly type: 'two-radii'; readonly startRadius: number; readonly endRadius: number }
  | {
      readonly type: 'variable'
      readonly points: readonly { readonly t: number; readonly radius: number }[]
    }

/**
 * `blendBrepEdges` 参数（P305，BlendEdge）：真正的变半径/G1·G2 边混接。
 *
 * 与 `filletBrepEdges` 的区别是能力本身：`continuity` 映射到
 * `BRepFilletAPI_MakeFillet::SetContinuity`（G1→C1、G2→C2，**G2 是 fillet
 * 曲面内部 C2，不承诺到支撑面的曲率连续**）；半径可以给常量 `radius`，或
 * 给 `radiusLaw`（两端不同 / 沿边多点变半径）。两者恰好给一个。
 */
export interface NativeBrepBlendEdgeSpec {
  readonly bytes: Uint8Array | readonly number[]
  readonly edgeIndices?: readonly number[]
  readonly edgeSelectors?: readonly NativeEdgeSelector[]
  readonly selectAll?: boolean
  /** 内部连续性：G1（缺省）/ G2。C0/G3/CN 由 sidecar 明确拒绝。 */
  readonly continuity: 'G1' | 'G2'
  /** 常量半径（米，> 0）；与 `radiusLaw` 恰好给一个。 */
  readonly radius?: number
  /** 两端不同 / 沿边变半径；与 `radius` 恰好给一个。 */
  readonly radiusLaw?: NativeBlendRadiusLaw
  /** G1 相切判定角容差（rad，缺省 0.01）。 */
  readonly angularTolerance?: number
  /** 结果 B-Rep 三角化弦高（米，缺省 0.01）。 */
  readonly deflection?: number
}

/**
 * `blendBrepSurfaces` 参数（P305，Surface Blend）：两条开放边界边的 G0/G1
 * 过渡面。
 *
 * 输入 B-Rep 必须是一个含自由边界环的壳；两条边必须是同一个自由边界环上
 * 的**开放边界边**（相邻面恰好 1 张）。G1 时把各自支撑面的相切约束交给
 * `BRepOffsetAPI_MakeFilling`，`g1Error` 超过阈值时 sidecar 如实失败，不会
 * 把"接近"说成"相切"。G2 明确拒绝。
 */
export interface NativeBrepBlendSurfaceSpec {
  readonly bytes: Uint8Array | readonly number[]
  readonly edgeIndices?: readonly number[]
  readonly edgeSelectors?: readonly NativeEdgeSelector[]
  /** G0 / G1（G2 明确拒绝）。 */
  readonly continuity: 'G0' | 'G1'
  /** `shell`（缺省，与输入缝合）或 `face`（只返回混接面）。 */
  readonly output?: 'face' | 'shell'
  /** 边界/缝合容差（米，缺省 1e-4，(0,1]）。 */
  readonly tolerance?: number
  /** 结果 B-Rep 三角化弦高（米，缺省 0.01）。 */
  readonly deflection?: number
}

/**
 * `untrimBrepFace` 参数（P307）：B-Rep 单张面的反修剪。
 *
 * `bytes` 是 OCCT BREP 文本字节（`polysurface.brep.dataBase64` 解码后）。`faceId`
 * 是 0 基面号，顺序与 `topology.faces` / `TopExp_Explorer` 的面号一致。
 * sidecar 取该面底层 `Geom_BSplineSurface`，按自然参数域重建并用
 * `BRepTools_ReShape` 替换单面；非 B 样条面（平面/圆柱/球面…）会被明确拒绝。
 *
 * `tolerance` 是缝合容差（米，缺省 1e-4）；自然域超出原修剪边界时无法缝合的
 * 边会成为自由边，结果 `closed=false`——这是几何事实，不是失败。
 */
export interface NativeBrepUntrimSpec {
  readonly bytes: Uint8Array | readonly number[]
  /** 0 基面号（目标面）。 */
  readonly faceId: number
  /** 缝合容差（米，缺省 sidecar 的 1e-4，范围 (0,1]）。 */
  readonly tolerance?: number
  /** 结果 B-Rep 三角化的弦高（米，缺省 sidecar 的 0.01）。 */
  readonly deflection?: number
}

/**
 * `networkSurface` 参数（P274 NetworkSrf）：2–4 条折线，U/V 两组。
 *
 * `curves` 是折线数组（每条 >= 2 个点，世界坐标/米）。`uCount` 是 U 方向曲线
 * 数：4 条时给 2 表示 2×2 曲线网（两条 U + 两条 V）；3 条时给 1 或 2；2 条时
 * 省略或给 2（两张截面放样）。3/4 条曲线必须能首尾相接成单闭环，端点容差用
 * `tolerance`（米，缺省 1e-3）。闭合曲线会被拒绝（用「平面面」/「按曲线修剪」）。
 */
export interface NativeNetworkSurfaceSpec {
  readonly curves: readonly (readonly Vec3[])[]
  /** U 方向曲线数（决定 2×2 曲线网分组；见类注释）。 */
  readonly uCount?: number
  /** 端点闭合容差（米，缺省 1e-3，(0,1]）。 */
  readonly tolerance?: number
  /** 结果面三角化的弦高（米，缺省 sidecar 的 0.01）。 */
  readonly deflection?: number
}

/** 匹配用的非有理控制网（P306）：无 weights，与 sidecar 精确匹配口径一致。 */
export interface NativeMatchSurfaceNet {
  /** `poles[u][v]`，u 行 / v 列；次数必须与极点数目自洽。 */
  readonly poles: readonly (readonly Vec3[])[]
  readonly degreeU: number
  readonly degreeV: number
}

/**
 * `matchSurface` 参数（P306 MatchSrf）：两张非有理 B 样条面的边界匹配。
 *
 * `source` 是**被修改**的面，`target` 保持不动；`sourceSide`/`targetSide` 是
 * 四条自然边界等参曲线之一（u0/u1/v0/v1）。`continuity` 取 G0/G1/G2；G1/G2
 * 需要两侧跨边界方向同规格，否则 sidecar 明确拒绝（不做近似）。
 */
export interface NativeMatchSurfaceSpec {
  readonly source: NativeMatchSurfaceNet
  readonly target: NativeMatchSurfaceNet
  readonly sourceSide: NativeMatchSurfaceSide
  readonly targetSide: NativeMatchSurfaceSide
  readonly continuity: NativeMatchSurfaceContinuity
  /** 匹配边实测采样数（5–201，缺省 33）。 */
  readonly samples?: number
  /** 结果面三角化的弦高（米，缺省 sidecar 的 0.01）。 */
  readonly deflection?: number
}

/** 探测结果（失败是值，不抛）。 */
export interface NativeSidecarProbeResult {
  readonly ok: boolean
  /** 失败原因（中文）；`ok=true` 时省略。 */
  readonly reason?: string
  readonly occtVersion?: string
  readonly protocolVersion?: number
  readonly capabilities?: NativeSidecarCapabilities
}

type ResolvedOptions = {
  readonly binPath: string | undefined
  readonly expectedOcctVersion: string | undefined
  readonly args: readonly string[]
  readonly cwd: string | undefined
  readonly env: Readonly<Record<string, string | undefined>> | undefined
  readonly timeoutMs: number
  readonly startupTimeoutMs: number
  readonly closeGraceMs: number
  readonly maxLineChars: number
}

type Pending = {
  readonly resolve: (value: unknown) => void
  readonly reject: (error: NativeOcctSidecarError) => void
  readonly timer: NodeJS.Timeout
}

function positiveOption(value: number | undefined, fallback: number, what: string): number {
  if (value === undefined) return fallback
  if (!Number.isFinite(value) || value <= 0) {
    throw new NativeOcctSidecarError(
      'sidecar-invalid-parameter',
      `${what} 必须是正有限数（收到 ${String(value)}）。`,
    )
  }
  return value
}

/** 把任意异常收敛成客户端错误；已经是本类错误时原样返回。 */
function asSidecarError(
  error: unknown,
  fallbackCode: 'sidecar-start-failed' | 'sidecar-operation-failed',
  fallbackMessage: string,
): NativeOcctSidecarError {
  if (error instanceof NativeOcctSidecarError) return error
  return new NativeOcctSidecarError(fallbackCode, `${fallbackMessage}：${messageOf(error)}`)
}

/**
 * 客户端生命周期状态（P322）。
 *
 * `start` / `restart` / `close` 会并发到达（例如服务关停与自动重启同时发生）。
 * 纯靠 `#closed` + `#starting` 无法覆盖"握手途中 close"与"restart 与 close
 * 交错"：前者会留下刚 spawn 的孤儿进程，后者可能在上一个进程的 exit 事件上
 * 等错 Promise。显式状态机把可接受的状态迁移写死，异常路径只允许回到
 * `idle` / `closed`，不会再从 `closed` 回到 `running`。
 */
export type NativeOcctSidecarState = 'idle' | 'starting' | 'running' | 'closing' | 'closed'

/**
 * 长驻 sidecar 客户端。
 *
 * 构造不 spawn；第一次 `start()` / 几何调用才启动子进程。
 */
export class NativeOcctSidecar {
  readonly #options: ResolvedOptions
  readonly #pending = new Map<number, Pending>()
  #child: ChildProcessWithoutNullStreams | null = null
  #exitPromise: Promise<void> | null = null
  /** `#exitPromise` 绑定的进程；restart/close 必须等**自己那个** child 退出。 */
  #exitChild: ChildProcessWithoutNullStreams | null = null
  #handshake: NativeSidecarHandshake | null = null
  #starting: Promise<NativeSidecarHandshake> | null = null
  #buffer = ''
  #stderrLines: string[] = []
  #stderrChars = 0
  #sequence = 0
  #generation = 0
  #closed = false
  #queue: Promise<unknown> = Promise.resolve()
  /** restart/close 的串行锁：两者不能交错改写 child。 */
  #lifecycle: Promise<unknown> = Promise.resolve()
  #closePromise: Promise<void> | null = null
  #state: NativeOcctSidecarState = 'idle'

  constructor(options: NativeOcctSidecarOptions) {
    const requestedBinPath = options.binPath?.trim()
    if (options.binPath !== undefined && requestedBinPath === '') {
      throw new NativeOcctSidecarError(
        'sidecar-missing',
        'sidecar 路径为空：请把 BIO_OCCT_NATIVE_BIN 指向可执行文件；' +
          '不传 binPath 时客户端会按发现顺序查找。',
      )
    }
    const expectedOcctVersion = options.expectedOcctVersion?.trim()
    if (options.expectedOcctVersion !== undefined && expectedOcctVersion === '') {
      throw new NativeOcctSidecarError(
        'sidecar-invalid-parameter',
        'expectedOcctVersion 给出时不能是空字符串（删掉该选项即不做 OCCT 版本校验）。',
      )
    }
    this.#options = {
      binPath: requestedBinPath === '' ? undefined : requestedBinPath,
      expectedOcctVersion: expectedOcctVersion === '' ? undefined : expectedOcctVersion,
      args: options.args ?? [],
      cwd: options.cwd,
      env: options.env,
      timeoutMs: positiveOption(
        options.timeoutMs,
        NATIVE_SIDECAR_DEFAULT_TIMEOUT_MS,
        'timeoutMs',
      ),
      startupTimeoutMs: positiveOption(
        options.startupTimeoutMs,
        NATIVE_SIDECAR_DEFAULT_STARTUP_TIMEOUT_MS,
        'startupTimeoutMs',
      ),
      closeGraceMs: positiveOption(options.closeGraceMs, 2_000, 'closeGraceMs'),
      maxLineChars: positiveOption(
        options.maxLineChars,
        NATIVE_SIDECAR_MAX_LINE_CHARS,
        'maxLineChars',
      ),
    }
  }

  /**
   * 显式配置的 sidecar 路径（未配置时为 `undefined`：启动时才做发现）。
   *
   * 发现结果本身不缓存：文件在两次启动之间被删除/替换是真实运维场景，
   * 缓存会让"重试"永远失败。
   */
  get configuredBinPath(): string | undefined {
    return this.#options.binPath
  }

  /** 当前 sidecar 进程 pid（未启动为 `undefined`）。 */
  get pid(): number | undefined {
    return this.#child?.pid
  }

  /** 握手结果（未握手为 `null`）。 */
  get handshakeResult(): NativeSidecarHandshake | null {
    return this.#handshake
  }

  /** 已启动的进程代数：每次 spawn 递增；旧 session 在重启后失效。 */
  get generation(): number {
    return this.#generation
  }

  /** 是否已握手完成。 */
  get started(): boolean {
    return this.#child !== null && this.#handshake !== null
  }

  /** 生命周期状态；`closed` 是终态（不会再 spawn）。 */
  get state(): NativeOcctSidecarState {
    return this.#state
  }

  /* ─────────────────────────── 生命周期 ─────────────────────────── */

  /**
   * 启动并握手（幂等）。
   *
   * 已经握手时直接返回；上次失败不会缓存（与 wasm 客户端不同：sidecar 的
   * 启动失败通常是环境问题，运维修好后应能重试）。
   */
  async start(): Promise<NativeSidecarHandshake> {
    if (this.#closed) {
      throw new NativeOcctSidecarError(
        'sidecar-start-failed',
        'sidecar 客户端已关闭；请创建新的 NativeOcctSidecar。',
      )
    }
    if (this.#child !== null && this.#handshake !== null) {
      this.#state = 'running'
      return this.#handshake
    }
    if (this.#starting !== null) return this.#starting
    this.#state = 'starting'
    const starting = this.#spawnAndHandshake()
    this.#starting = starting
    try {
      const handshake = await starting
      if (this.#closed) {
        // close() 在握手期间到达：丢弃刚 spawn 的进程，绝不让它成为孤儿。
        this.#discardProcess(
          new NativeOcctSidecarError(
            'sidecar-start-failed',
            '客户端在启动握手期间被关闭；sidecar 已终止。',
          ),
        )
        throw new NativeOcctSidecarError(
          'sidecar-start-failed',
          '客户端在启动握手期间被关闭；sidecar 已终止。',
        )
      }
      this.#state = 'running'
      return handshake
    } catch (error) {
      if (!this.#closed && this.#state === 'starting') this.#state = 'idle'
      throw error
    } finally {
      if (this.#starting === starting) this.#starting = null
    }
  }

  /**
   * 显式重启：终止当前进程（在途请求以 `sidecar-crashed` 拒绝），再启动新进程。
   *
   * 与 `close()` 串行：并发调用不会出现"close 已置 closed、restart 又 spawn"的
   * 僵尸进程；若 restart 排队到 close 之后，会以 `sidecar-start-failed` 拒绝。
   */
  async restart(): Promise<NativeSidecarHandshake> {
    if (this.#closed) {
      throw new NativeOcctSidecarError(
        'sidecar-start-failed',
        'sidecar 客户端已关闭，不能重启；请创建新的 NativeOcctSidecar。',
      )
    }
    return this.#serialized(async () => {
      if (this.#closed) {
        throw new NativeOcctSidecarError(
          'sidecar-start-failed',
          'sidecar 客户端已关闭，不能重启；请创建新的 NativeOcctSidecar。',
        )
      }
      const inflightStart = this.#starting
      const child = this.#child
      if (inflightStart !== null) {
        // 握手还没结束：取消它，否则 restart 会和 start 各起一个进程。
        this.#discardProcess(
          new NativeOcctSidecarError('sidecar-crashed', 'sidecar 被显式重启；启动握手已取消。'),
        )
        await inflightStart.then(
          () => undefined,
          () => undefined,
        )
      }
      const current = child ?? this.#child
      this.#discardProcess(
        new NativeOcctSidecarError('sidecar-crashed', 'sidecar 被显式重启；在途请求已取消。'),
      )
      if (current !== null) {
        await this.#waitExit(current)
        if (current.exitCode === null && current.signalCode === null) {
          current.kill('SIGKILL')
          await this.#waitExit(current)
        }
      }
      return this.start()
    })
  }

  /**
   * 关闭客户端（幂等）。先 `shutdown`，再 stdin EOF，宽限期后 SIGKILL。
   *
   * `#closed` 在**同步入口**就置位：任何排队的 start/restart 都不会再 spawn。
   * 握手途中 close 时先杀掉刚启动的进程，避免"close 返回后机器上还留一个
   * sidecar"的泄漏（测试用 `process.kill(pid, 0)` 钉住）。
   */
  async close(): Promise<void> {
    if (this.#closePromise !== null) return this.#closePromise
    this.#closed = true
    this.#state = 'closing'
    this.#closePromise = this.#serialized(() => this.#closeInternal())
    return this.#closePromise
  }

  async #closeInternal(): Promise<void> {
    // 取消在途启动：握手最长可到 startupTimeoutMs（默认 10 s），不能等它。
    const starting = this.#starting
    if (starting !== null) {
      this.#discardProcess(
        new NativeOcctSidecarError(
          'sidecar-start-failed',
          'sidecar 在启动握手期间被关闭；进程已终止。',
        ),
      )
      await starting.then(
        () => undefined,
        () => undefined,
      )
    }
    const child = this.#child
    if (child !== null) {
      try {
        await this.#send('shutdown', {}, 1_000)
      } catch {
        // shutdown 只是礼貌：sidecar 可能已经退出/卡住，下面 EOF + SIGKILL 兜底。
      }
      try {
        child.stdin.end()
      } catch {
        // 管道已关闭。
      }
      const exited = await Promise.race([
        this.#waitExit(child).then(() => true),
        new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(false), this.#options.closeGraceMs)
          timer.unref?.()
        }),
      ])
      if (!exited) {
        child.kill('SIGKILL')
        await this.#waitExit(child)
      }
      this.#discardProcess(
        new NativeOcctSidecarError('sidecar-crashed', 'sidecar 已关闭；在途请求已取消。'),
      )
    }
    this.#state = 'closed'
  }

  /**
   * restart/close 的串行锁（P322）：上一个任务无论成功失败都不会卡住下一个。
   * start 不进锁——它必须能在 close/restart 期间被取消，否则关停要等满握手超时。
   */
  #serialized<T>(task: () => Promise<T>): Promise<T> {
    const result = this.#lifecycle.then(task, task)
    this.#lifecycle = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  async #spawnAndHandshake(): Promise<NativeSidecarHandshake> {
    const binPath = this.#resolveBinPath()
    if (!existsSync(binPath)) {
      throw new NativeOcctSidecarError(
        'sidecar-missing',
        `找不到 sidecar 可执行文件：${binPath}。` +
          '请检查 BIO_OCCT_NATIVE_BIN 是否指向已构建的 bio-occt-sidecar。',
      )
    }
    try {
      accessSync(binPath, constants.X_OK)
    } catch {
      throw new NativeOcctSidecarError(
        'sidecar-missing',
        `sidecar 文件不可执行：${binPath}。请 chmod +x 或重新链接。`,
      )
    }

    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn(binPath, [...this.#options.args], {
        cwd: this.#options.cwd,
        env:
          this.#options.env === undefined
            ? process.env
            : { ...process.env, ...this.#options.env },
        stdio: ['pipe', 'pipe', 'pipe'],
        // 不经过 shell：路径与参数都是部署方提供的字面量，没有命令注入面。
        shell: false,
        windowsHide: true,
      })
    } catch (error) {
      throw new NativeOcctSidecarError(
        'sidecar-start-failed',
        `无法启动 sidecar：${messageOf(error)}`,
      )
    }

    this.#child = child
    this.#handshake = null
    this.#buffer = ''
    this.#stderrLines = []
    this.#stderrChars = 0
    this.#generation += 1
    this.#exitChild = child
    this.#exitPromise = new Promise<void>((resolveExit) => {
      child.once('close', () => resolveExit())
    })

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      this.#onStdout(chunk)
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      this.#onStderr(chunk)
    })
    // 进程被 SIGKILL 后，向 stdin 写入会异步触发 EPIPE；没有这个监听会变成
    // 未处理的 'error' 事件（Node 直接终止宿主进程）。在途请求按 crashed
    // 拒绝，下一条调用仍由 start()/exit 事件走自动重启。
    child.stdin.on('error', (error: Error) => {
      if (this.#child !== child) return
      // 必须丢弃进程（child/handshake 一起清空）：只拒绝在途请求的话，下一条
      // 调用会看到"child 还在"而把请求又写到已死的 stdin 上，陷入连续 EPIPE。
      // 清空后下一条调用由 start() 自动 spawn + 重新握手。
      this.#discardProcess(
        new NativeOcctSidecarError(
          'sidecar-crashed',
          `向 sidecar stdin 写入失败：${messageOf(error)}`,
          this.#stderrTail(),
        ),
      )
    })
    child.on('error', (error: Error) => {
      if (this.#child !== child) return
      this.#failPending(
        new NativeOcctSidecarError(
          'sidecar-start-failed',
          `sidecar 进程错误：${messageOf(error)}`,
          this.#stderrTail(),
        ),
      )
      this.#child = null
      this.#handshake = null
    })
    child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      if (this.#child !== child) return
      const reason =
        code === null ? `signal=${String(signal)}` : `code=${String(code)}`
      this.#child = null
      this.#handshake = null
      this.#buffer = ''
      if (!this.#closed && this.#state === 'running') this.#state = 'idle'
      this.#failPending(
        new NativeOcctSidecarError(
          'sidecar-crashed',
          `sidecar 进程已退出（${reason}）；在途请求没有结果，请重试。`,
          this.#stderrTail(),
        ),
      )
    })

    try {
      const result = await this.#send('handshake', {}, this.#options.startupTimeoutMs)
      const handshake = parseHandshakeResult(result)
      this.#assertVersions(handshake)
      this.#handshake = handshake
      return handshake
    } catch (error) {
      const failure = asSidecarError(
        error,
        'sidecar-start-failed',
        'sidecar 启动/握手失败',
      )
      // 版本闸门是"配置/构建不匹配"，不是"进程起不来"：保留它自己的错误码，
      // 让调用方能区分"运维修路径"与"换了 OCCT 版本"。
      const code: 'sidecar-version-mismatch' | 'sidecar-start-failed' =
        failure.code === 'sidecar-version-mismatch'
          ? 'sidecar-version-mismatch'
          : 'sidecar-start-failed'
      const message =
        code === 'sidecar-version-mismatch'
          ? failure.message
          : `sidecar 启动/握手失败：${failure.message}`
      // 只在本次 spawn 的进程仍是"当前进程"时丢弃：close/restart 可能已经
      // 替换/清理了 #child，晚到的启动失败不能误杀掉新一轮的进程。
      if (this.#child === child) {
        this.#discardProcess(
          new NativeOcctSidecarError(code, message, failure.detail ?? this.#stderrTail()),
        )
      }
      throw new NativeOcctSidecarError(
        code,
        message,
        failure.detail ?? this.#stderrTail(),
      )
    }
  }

  /**
   * 解析实际要 spawn 的可执行文件：显式配置优先，否则按发现顺序。
   *
   * 发现是**启动时**行为而不是构造时：构造只做参数校验（便宜、可测），
   * 文件探测放到 `start()`，这样运维修好路径后同一次重试即可成功。
   */
  #resolveBinPath(): string {
    const configured = this.#options.binPath
    if (configured !== undefined) return configured
    const resolution = resolveNativeSidecarBinary()
    if (!resolution.ok || resolution.binPath === undefined) {
      throw new NativeOcctSidecarError(
        'sidecar-missing',
        resolution.reason ??
          '找不到可用的原生 OCCT sidecar 可执行文件；请设置 BIO_OCCT_NATIVE_BIN。',
      )
    }
    return resolution.binPath
  }

  /** 版本闸门：协议必须相等；给了 `expectedOcctVersion` 时 OCCT 版本也要匹配。 */
  #assertVersions(handshake: NativeSidecarHandshake): void {
    const expectedOcctVersion = this.#options.expectedOcctVersion
    const check = checkNativeSidecarVersions({
      handshakeProtocolVersion: handshake.protocolVersion,
      ...(expectedOcctVersion === undefined ? {} : { expectedOcctVersion }),
      actualOcctVersion: handshake.occtVersion,
    })
    if (check.ok) return
    throw new NativeOcctSidecarError(
      'sidecar-version-mismatch',
      'sidecar 版本/协议不满足期望：' +
        check.problems.map((problem) => problem.message).join('；'),
    )
  }

  /** 丢弃当前进程：清状态、拒绝在途请求、SIGKILL。调用方负责结算自己的 Promise。 */
  #discardProcess(error: NativeOcctSidecarError): void {
    const child = this.#child
    this.#child = null
    this.#handshake = null
    this.#buffer = ''
    if (!this.#closed && this.#state === 'running') this.#state = 'idle'
    this.#failPending(error)
    if (child !== null) {
      try {
        child.kill('SIGKILL')
      } catch {
        // 已经退出。
      }
    }
  }

  #failPending(error: NativeOcctSidecarError): void {
    for (const [id, pending] of this.#pending) {
      this.#pending.delete(id)
      clearTimeout(pending.timer)
      pending.reject(error)
    }
  }

  #waitExit(child: ChildProcessWithoutNullStreams): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
    // P322：只复用**这个 child 自己的** exit promise。旧实现无条件复用
    // `#exitPromise`：若 restart 等待旧进程时另一条 start() 又 spawn 了新进程，
    // `#exitPromise` 已被覆盖，restart 会一直等新进程退出（看起来像卡死）。
    if (this.#exitChild === child && this.#exitPromise !== null) return this.#exitPromise
    return new Promise<void>((resolveExit) => {
      child.once('close', () => resolveExit())
    })
  }

  /* ─────────────────────────── 进程 I/O ─────────────────────────── */

  #onStdout(chunk: string): void {
    this.#buffer += chunk
    let newline = this.#buffer.indexOf('\n')
    while (newline >= 0) {
      const line = this.#buffer.slice(0, newline)
      this.#buffer = this.#buffer.slice(newline + 1)
      this.#onLine(line)
      newline = this.#buffer.indexOf('\n')
    }
    if (this.#buffer.length > this.#options.maxLineChars) {
      this.#discardProcess(
        new NativeOcctSidecarError(
          'sidecar-protocol-invalid',
          `sidecar 单行超过 ${this.#options.maxLineChars} 字符上限；进程已终止。`,
          this.#stderrTail(),
        ),
      )
    }
  }

  #onLine(line: string): void {
    let response
    try {
      response = parseResponseLine(line, this.#options.maxLineChars)
    } catch (error) {
      this.#discardProcess(
        new NativeOcctSidecarError(
          'sidecar-protocol-invalid',
          `sidecar 输出协议错误：${messageOf(error)}`,
          this.#stderrTail(),
        ),
      )
      return
    }
    const pending = this.#pending.get(response.id)
    if (pending === undefined) return
    this.#pending.delete(response.id)
    clearTimeout(pending.timer)
    if (response.ok) {
      pending.resolve(response.result)
      return
    }
    pending.reject(sidecarResponseError(response.error.code, response.error.message))
  }

  #onStderr(chunk: string): void {
    this.#stderrChars += chunk.length
    for (const line of chunk.split(/\r?\n/)) {
      if (line.trim() === '') continue
      this.#stderrLines.push(line)
    }
    while (this.#stderrLines.length > 20 || this.#stderrChars > 8_192) {
      const removed = this.#stderrLines.shift()
      if (removed === undefined) break
      this.#stderrChars -= removed.length
    }
  }

  #stderrTail(): string | undefined {
    if (this.#stderrLines.length === 0) return undefined
    return this.#stderrLines.join('\n')
  }

  #send(method: NativeSidecarMethod, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    const child = this.#child
    if (child === null) {
      return Promise.reject(
        new NativeOcctSidecarError(
          'sidecar-start-failed',
          'sidecar 进程不存在（尚未启动或已退出）。',
        ),
      )
    }
    this.#sequence += 1
    const id = this.#sequence
    const promise = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.#pending.has(id)) return
        this.#pending.delete(id)
        reject(
          new NativeOcctSidecarError(
            'sidecar-timeout',
            `sidecar 调用 ${method} 超过 ${timeoutMs} ms；进程已终止（session/句柄随之失效），请重试。`,
            this.#stderrTail(),
          ),
        )
        this.#discardProcess(
          new NativeOcctSidecarError(
            'sidecar-timeout',
            `sidecar 调用 ${method} 超时 ${timeoutMs} ms；进程已终止。`,
            this.#stderrTail(),
          ),
        )
      }, timeoutMs)
      timer.unref?.()
      this.#pending.set(id, { resolve, reject, timer })
      try {
        child.stdin.write(encodeRequestLine(id, method, params))
      } catch (error) {
        this.#pending.delete(id)
        clearTimeout(timer)
        reject(
          new NativeOcctSidecarError(
            'sidecar-crashed',
            `向 sidecar 写入请求失败：${messageOf(error)}`,
          ),
        )
      }
    })
    return promise
  }

  /** 串行执行一次调用（自动启动/重启）。 */
  #enqueue<T>(run: () => Promise<T>): Promise<T> {
    const start = async (): Promise<T> => {
      await this.start()
      return run()
    }
    const result = this.#queue.then(start, start)
    this.#queue = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  #maxTriangles(): number {
    return this.#handshake?.limits.maxTriangles ?? 5_000_000
  }

  /* ─────────────────────────── 操作 ─────────────────────────── */

  /** 建 session，返回进程内句柄 id。 */
  async createSession(): Promise<string> {
    return this.#enqueue(async () => {
      const result = await this.#send('createSession', {}, this.#options.timeoutMs)
      return parseSessionResult(result)
    })
  }

  /** 释放 session（幂等：不存在返回 false）。 */
  async disposeSession(sessionId: string): Promise<boolean> {
    assertId(sessionId, 'sessionId')
    return this.#enqueue(async () => {
      const result = await this.#send(
        'disposeSession',
        { sessionId },
        this.#options.timeoutMs,
      )
      return parseDisposedResult(result, 'disposeSession')
    })
  }

  /**
   * 释放一个曲面句柄（幂等：不存在返回 false）。
   *
   * P322：旧 sidecar 没有该方法，会以 `sidecar-invalid-parameter` 拒绝——调用方
   * 应把 dispose 当成可选 housekeeping，不应因失败中断编辑。
   */
  async disposeSurface(sessionId: string, surfaceId: string): Promise<boolean> {
    assertId(sessionId, 'sessionId')
    assertId(surfaceId, 'surfaceId')
    return this.#enqueue(async () => {
      const result = await this.#send(
        'disposeSurface',
        { sessionId, surfaceId },
        this.#options.timeoutMs,
      )
      return parseDisposedResult(result, 'disposeSurface')
    })
  }

  /** 释放一个 shape 句柄（如 `rebuildFace` 产出的 `face-N`；幂等）。 */
  async disposeShape(sessionId: string, shapeId: string): Promise<boolean> {
    assertId(sessionId, 'sessionId')
    assertId(shapeId, 'shapeId')
    return this.#enqueue(async () => {
      const result = await this.#send(
        'disposeShape',
        { sessionId, shapeId },
        this.#options.timeoutMs,
      )
      return parseDisposedResult(result, 'disposeShape')
    })
  }

  /** 运行状态（可以不传 sessionId，全局状态）。 */
  async status(sessionId?: string): Promise<NativeSidecarStatus> {
    const params = sessionId === undefined ? {} : { sessionId: assertId(sessionId, 'sessionId') }
    return this.#enqueue(async () => {
      const result = await this.#send('status', params, this.#options.timeoutMs)
      return parseStatusResult(result)
    })
  }

  /** 建长方体并网格化；返回网格、精确面积、包围盒与体积。 */
  async tessellateBox(sessionId: string, spec: TessellateBoxSpec): Promise<NativeTessellation> {
    assertVec3(spec.size, 'size')
    if (spec.size.some((value) => !(value > 0))) {
      throwInvalid('size 的三个分量都必须 > 0。')
    }
    const params: Record<string, unknown> = {
      sessionId: assertId(sessionId, 'sessionId'),
      size: [...spec.size],
    }
    if (spec.origin !== undefined) params['origin'] = [...assertVec3(spec.origin, 'origin')]
    if (spec.deflection !== undefined) params['deflection'] = assertDeflection(spec.deflection)
    return this.#enqueue(async () => {
      const result = await this.#send('tessellateBox', params, this.#options.timeoutMs)
      return parseTessellationResult(result, this.#maxTriangles())
    })
  }

  /** 建球并网格化。 */
  async tessellateSphere(
    sessionId: string,
    spec: TessellateSphereSpec,
  ): Promise<NativeTessellation> {
    if (!Number.isFinite(spec.radius) || spec.radius <= 0) {
      throwInvalid(`radius 必须是正有限数（收到 ${String(spec.radius)}）。`)
    }
    const params: Record<string, unknown> = {
      sessionId: assertId(sessionId, 'sessionId'),
      radius: spec.radius,
    }
    if (spec.center !== undefined) params['center'] = [...assertVec3(spec.center, 'center')]
    if (spec.deflection !== undefined) params['deflection'] = assertDeflection(spec.deflection)
    return this.#enqueue(async () => {
      const result = await this.#send('tessellateSphere', params, this.#options.timeoutMs)
      return parseTessellationResult(result, this.#maxTriangles())
    })
  }

  /** 建长方体并对所有棱倒圆角，再网格化。 */
  async filletBox(sessionId: string, spec: FilletBoxSpec): Promise<NativeTessellation> {
    assertVec3(spec.size, 'size')
    if (spec.size.some((value) => !(value > 0))) {
      throwInvalid('size 的三个分量都必须 > 0。')
    }
    if (!Number.isFinite(spec.radius) || spec.radius <= 0) {
      throwInvalid(`radius 必须是正有限数（收到 ${String(spec.radius)}）。`)
    }
    const params: Record<string, unknown> = {
      sessionId: assertId(sessionId, 'sessionId'),
      size: [...spec.size],
      radius: spec.radius,
    }
    if (spec.origin !== undefined) params['origin'] = [...assertVec3(spec.origin, 'origin')]
    if (spec.deflection !== undefined) params['deflection'] = assertDeflection(spec.deflection)
    return this.#enqueue(async () => {
      const result = await this.#send('filletBox', params, this.#options.timeoutMs)
      return parseTessellationResult(result, this.#maxTriangles())
    })
  }

  /** 用极点网格建 clamped B 样条曲面（K2 的控制网读写入口）。 */
  async createBsplineSurface(
    sessionId: string,
    spec: CreateBsplineSurfaceSpec,
  ): Promise<NativeSurfaceResult> {
    const rows = spec.poles.length
    const columns = spec.poles[0]?.length ?? 0
    if (rows < 2 || columns < 2) {
      throwInvalid(`poles 至少 2 行 × 2 列（收到 ${rows} × ${columns}）。`)
    }
    if (rows > 64 || columns > 64) {
      throwInvalid(`poles 行列数不能超过 64（收到 ${rows} × ${columns}）。`)
    }
    const poles = spec.poles.map((row, u) => {
      if (row.length !== columns) {
        throwInvalid(`poles 第 ${u} 行列数不一致（应为 ${columns}）。`)
      }
      return row.map((point, v) => [...assertVec3(point, `poles[${u}][${v}]`)])
    })
    const params: Record<string, unknown> = {
      sessionId: assertId(sessionId, 'sessionId'),
      poles,
    }
    if (spec.weights !== undefined) {
      if (spec.weights.length !== rows) {
        throwInvalid('weights 行数必须等于 poles 行数。')
      }
      params['weights'] = spec.weights.map((row, u) => {
        if (row.length !== columns) {
          throwInvalid(`weights 第 ${u} 行列数不一致（应为 ${columns}）。`)
        }
        return row.map((weight, v) => {
          if (!Number.isFinite(weight) || weight <= 0) {
            throwInvalid(`weights[${u}][${v}] 必须是正有限数（收到 ${String(weight)}）。`)
          }
          return weight
        })
      })
    }
    if (spec.degreeU !== undefined) params['degreeU'] = assertDegree(spec.degreeU, rows, 'degreeU')
    if (spec.degreeV !== undefined) {
      params['degreeV'] = assertDegree(spec.degreeV, columns, 'degreeV')
    }
    return this.#enqueue(async () => {
      const result = await this.#send('createBsplineSurface', params, this.#options.timeoutMs)
      return parseSurfaceResult(result)
    })
  }

  /** 读控制网（poles/weights/degrees/knots）。 */
  async readSurfaceControlNet(sessionId: string, surfaceId: string): Promise<NativeControlNet> {
    const params = {
      sessionId: assertId(sessionId, 'sessionId'),
      surfaceId: assertId(surfaceId, 'surfaceId'),
    }
    return this.#enqueue(async () => {
      const result = await this.#send(
        'readSurfaceControlNet',
        params,
        this.#options.timeoutMs,
      )
      return parseControlNet(result)
    })
  }

  /** 改一个极点并返回重建后的控制网（同一 surfaceId）。 */
  async setSurfacePole(
    sessionId: string,
    surfaceId: string,
    u: number,
    v: number,
    point: Vec3,
  ): Promise<NativeControlNet> {
    const params = {
      sessionId: assertId(sessionId, 'sessionId'),
      surfaceId: assertId(surfaceId, 'surfaceId'),
      u: assertIndex(u, 'u'),
      v: assertIndex(v, 'v'),
      point: [...assertVec3(point, 'point')],
    }
    return this.#enqueue(async () => {
      const result = await this.#send('setSurfacePole', params, this.#options.timeoutMs)
      return parseControlNet(result)
    })
  }

  /**
   * 从未修剪的 B 样条曲面重建面并网格化。
   *
   * `deflection` 是网格化弦高（米）；不给时由 sidecar 取默认值。它只影响
   * 三角形密度，不影响面的 B-Rep 几何（面积来自 GProp 积分）。
   */
  async rebuildFace(
    sessionId: string,
    surfaceId: string,
    tolerance?: number,
    deflection?: number,
  ): Promise<NativeFaceResult> {
    const params: Record<string, unknown> = {
      sessionId: assertId(sessionId, 'sessionId'),
      surfaceId: assertId(surfaceId, 'surfaceId'),
    }
    if (tolerance !== undefined) {
      if (!Number.isFinite(tolerance) || tolerance <= 0) {
        throwInvalid(`tolerance 必须是正有限数（收到 ${String(tolerance)}）。`)
      }
      params['tolerance'] = tolerance
    }
    if (deflection !== undefined) {
      params['deflection'] = assertDeflection(deflection)
    }
    return this.#enqueue(async () => {
      const result = await this.#send('rebuildFace', params, this.#options.timeoutMs)
      return parseFaceResult(result, this.#maxTriangles())
    })
  }

  /**
   * 三角网格 → 多面 B-Rep（P262，MeshToNURBS 最小路径）。
   *
   * 每个三角形建一张平面面，按 `tolerance` 缝合；`mergeCoplanar` 缺省 true，
   * 把同一平面上的相邻三角并成一张面。结果是可持久化的 OCCT BREP 字节快照
   * （P259 `restoreGeoBrep` 可直接读回）＋拓扑/计数/显示网格。
   *
   * 旧 sidecar（握手 `capabilities.meshToBrep` 缺失/false）不会收到这个方法：
   * 这里先报 `sidecar-capability-missing`，避免把未知方法发过去。
   */
  async meshToBrep(
    sessionId: string,
    spec: NativeMeshBrepSpec,
  ): Promise<NativeMeshBrepResult> {
    const mesh = assertMeshBrepSpec(spec)
    const params: Record<string, unknown> = {
      sessionId: assertId(sessionId, 'sessionId'),
      mesh,
    }
    if (spec.mergeCoplanar !== undefined) params['mergeCoplanar'] = spec.mergeCoplanar
    if (spec.tolerance !== undefined) {
      if (!Number.isFinite(spec.tolerance) || spec.tolerance <= 0 || spec.tolerance > 1) {
        throwInvalid(
          `tolerance 必须是 (0, 1] 米的正有限数（收到 ${String(spec.tolerance)}）。`,
        )
      }
      params['tolerance'] = spec.tolerance
    }
    if (spec.deflection !== undefined) params['deflection'] = assertDeflection(spec.deflection)
    return this.#enqueue(async () => {
      const handshake = this.#handshake
      if (handshake?.capabilities.meshToBrep !== true) {
        throw new NativeOcctSidecarError(
          'sidecar-capability-missing',
          '该 sidecar 构建未声明 meshToBrep 能力（旧 binary）；' +
            '请按 native/occt-sidecar/README.md 重新构建 sidecar。',
        )
      }
      const result = await this.#send('meshToBrep', params, this.#options.timeoutMs)
      return parseMeshBrepResult(result, this.#maxTriangles())
    })
  }

  /**
   * 3dm Brep 描述 → 精确 B-Rep 快照（P362，`importBrepJson`）。
   *
   * 与 `importBody`（BRep 文本字节）不同：输入是 3dm sidecar 从 `ON_Brep`
   * 抽出的曲面/NURBS 控制网 + trim（2D pcurve/3D 边），由 OCCT 真正重建
   * TopoDS_Shape，再缝合、尽量提升为 solid、三角化。
   *
   * 语义是**逐面诚实**：不能表达的面由 sidecar 记进 `warnings` 并跳过，成功
   * 的面照样返回；只有全部失败才报错。结果可直接写进文档 `polysurface`
   * （`bytes` → `brep.dataBase64`，`topology`/`mesh`/`area`/`bounds` 同名字段）。
   *
   * 调用不建 session/句柄：快照由调用方持久化，sidecar 不保留副本。
   */
  async importBrepJson(
    spec: NativeBrepImportSpec,
    options: NativeBrepImportOptions = {},
  ): Promise<NativeBrepImportResult> {
    const params = assertBrepImportSpec(spec)
    if (options.deflection !== undefined) {
      params['deflection'] = assertDeflection(options.deflection)
    }
    if (options.angle !== undefined) params['angle'] = assertAngle(options.angle)
    if (options.maxTriangles !== undefined) {
      const maxTriangles = options.maxTriangles
      if (!Number.isInteger(maxTriangles) || maxTriangles < 1) {
        throwInvalid('maxTriangles 必须是 >= 1 的整数。')
      }
      const limit = this.#maxTriangles()
      if (maxTriangles > limit) {
        throwInvalid(`maxTriangles ${maxTriangles} 超过 sidecar 上限 ${limit}。`)
      }
      params['maxTriangles'] = maxTriangles
    }
    const timeoutMs = options.timeoutMs ?? this.#options.timeoutMs
    return this.#enqueue(async () => {
      const handshake = this.#handshake
      if (handshake?.capabilities.importBrepJson !== true) {
        throw new NativeOcctSidecarError(
          'sidecar-capability-missing',
          '该 sidecar 构建未声明 importBrepJson 能力（旧 binary）；' +
            '请按 native/occt-sidecar/README.md 重新构建 sidecar。',
        )
      }
      const result = await this.#send('importBrepJson', params, timeoutMs)
      return parseBrepImportResult(result, this.#maxTriangles())
    })
  }

  /**
   * 任意 B-Rep 的选定边倒圆角（P269，FilletEdge）。
   *
   * 真正调用 sidecar 的 `BRepFilletAPI_MakeFillet`，返回**新** BRep 的完整
   * 快照（字节/拓扑/显示网格/面积/体积/valid），可直接当 `polysurface` 的
   * 几何部分写回（一条 undo）。失败（半径过大/边无 2 相邻面/结果无效）以
   * `NativeOcctSidecarError` 抛出，message 是 sidecar 的可操作原文。
   *
   * 旧 sidecar（握手 `capabilities.filletBrepEdges` 缺失/false）不会收到本
   * 方法：这里先报 `sidecar-capability-missing`。
   */
  async filletBrepEdges(
    sessionId: string,
    spec: NativeBrepFilletSpec,
  ): Promise<NativeBrepFilletResult> {
    const params = assertBrepFilletSpec(spec)
    params['sessionId'] = assertId(sessionId, 'sessionId')
    return this.#enqueue(async () => {
      const handshake = this.#handshake
      if (handshake?.capabilities.filletBrepEdges !== true) {
        throw new NativeOcctSidecarError(
          'sidecar-capability-missing',
          '该 sidecar 构建未声明 filletBrepEdges 能力（旧 binary）；' +
            '请按 native/occt-sidecar/README.md 重新构建 sidecar。',
        )
      }
      const result = await this.#send('filletBrepEdges', params, this.#options.timeoutMs)
      return parseBrepFilletResult(result, this.#maxTriangles())
    })
  }

  /**
   * B-Rep 单张面的反修剪（P307，Untrim 面）。
   *
   * 取第 `faceId` 张面的底层 B 样条曲面，按自然参数域重建未修剪面，用
   * `BRepTools_ReShape` 替换单面并尽量缝合，返回**新** BRep 的完整快照
   * （字节/拓扑/显示网格/面积/valid），可直接当 `polysurface` 的几何部分
   * 写回（一条 undo）。其它面保持原 TShape 不变，面序不变。
   *
   * 明确拒绝（sidecar 原文）：非 B 样条面（解析面自然域无界）、面号越界、
   * 该面已经是自然参数域（空操作）、结果未通过 BRepCheck。旧 sidecar（握手
   * `untrimBrepFace` 缺失/false）在发请求前就报 `sidecar-capability-missing`。
   */
  async untrimBrepFace(
    sessionId: string,
    spec: NativeBrepUntrimSpec,
  ): Promise<NativeBrepUntrimResult> {
    const params = assertBrepUntrimSpec(spec)
    params['sessionId'] = assertId(sessionId, 'sessionId')
    return this.#enqueue(async () => {
      const handshake = this.#handshake
      if (handshake?.capabilities.untrimBrepFace !== true) {
        throw new NativeOcctSidecarError(
          'sidecar-capability-missing',
          '该 sidecar 构建未声明 untrimBrepFace 能力（旧 binary）；' +
            '请按 native/occt-sidecar/README.md 重新构建 sidecar。',
        )
      }
      const result = await this.#send('untrimBrepFace', params, this.#options.timeoutMs)
      return parseBrepUntrimResult(result, this.#maxTriangles())
    })
  }

  /**
   * 边混接（P305，BlendEdge）：变半径/两端不同/G1·G2 的真实边圆角。
   *
   * 与 `filletBrepEdges` 走同一个 OCCT 算法，但调用 `SetContinuity` 与变半径
   * 重载。失败（闭合边给两端半径、G2 不可行、半径过大）以 sidecar 可操作
   * 原文抛出；结果快照可直接写回 `polysurface`（一条 undo）。
   */
  async blendBrepEdges(
    sessionId: string,
    spec: NativeBrepBlendEdgeSpec,
  ): Promise<NativeBrepBlendEdgeResult> {
    const params = assertBrepBlendEdgeSpec(spec)
    params['sessionId'] = assertId(sessionId, 'sessionId')
    return this.#enqueue(async () => {
      const handshake = this.#handshake
      if (handshake?.capabilities.blendBrepEdges !== true) {
        throw new NativeOcctSidecarError(
          'sidecar-capability-missing',
          '该 sidecar 构建未声明 blendBrepEdges 能力（旧 binary）；' +
            '请按 native/occt-sidecar/README.md 重新构建 sidecar。',
        )
      }
      const result = await this.#send('blendBrepEdges', params, this.#options.timeoutMs)
      return parseBrepBlendEdgeResult(result, this.#maxTriangles())
    })
  }

  /**
   * 面混接（P305，Surface Blend）：两条开放边界边之间的 G0/G1 过渡面。
   *
   * 真正调用 `BRepOffsetAPI_MakeFilling`；`output="shell"` 时与输入形状缝合，
   * 闭合则提升为 solid。G1 相切超阈值时抛 sidecar 原文（含实测法向角误差），
   * 不会返回"名义 G1"的面。
   */
  async blendBrepSurfaces(
    sessionId: string,
    spec: NativeBrepBlendSurfaceSpec,
  ): Promise<NativeBrepBlendSurfaceResult> {
    const params = assertBrepBlendSurfaceSpec(spec)
    params['sessionId'] = assertId(sessionId, 'sessionId')
    return this.#enqueue(async () => {
      const handshake = this.#handshake
      if (handshake?.capabilities.blendBrepSurfaces !== true) {
        throw new NativeOcctSidecarError(
          'sidecar-capability-missing',
          '该 sidecar 构建未声明 blendBrepSurfaces 能力（旧 binary）；' +
            '请按 native/occt-sidecar/README.md 重新构建 sidecar。',
        )
      }
      const result = await this.#send('blendBrepSurfaces', params, this.#options.timeoutMs)
      return parseBrepBlendSurfaceResult(result, this.#maxTriangles())
    })
  }



  /**
   * 曲线网建面（P274 NetworkSrf）：2–4 条曲线 → 一张 B 样条面。
   *
   * 3/4 条曲线首先在 sidecar 里按端点接成**单闭环**（容差 `tolerance`），再用
   * `GeomFill_ConstrainedFilling`（Coons 填充）建面；2 条曲线用
   * `GeomFill_NSections`（两张截面放样）。返回完整 BRep 快照，可直接写成
   * `polysurface` 文档对象。端点不接/分叉/结果无效由 sidecar 判 422，客户端
   * 原生能力未声明时先报 `sidecar-capability-missing`。
   */
  async networkSurface(
    sessionId: string,
    spec: NativeNetworkSurfaceSpec,
  ): Promise<NativeNetworkSurfaceResult> {
    const params = assertNetworkSurfaceSpec(spec)
    params['sessionId'] = assertId(sessionId, 'sessionId')
    return this.#enqueue(async () => {
      const handshake = this.#handshake
      if (handshake?.capabilities.networkSurface !== true) {
        throw new NativeOcctSidecarError(
          'sidecar-capability-missing',
          '该 sidecar 构建未声明 networkSurface 能力（旧 binary）；' +
            '请按 native/occt-sidecar/README.md 重新构建 sidecar。',
        )
      }
      const result = await this.#send('networkSurface', params, this.#options.timeoutMs)
      return parseNetworkSurfaceResult(result, this.#maxTriangles())
    })
  }

  /**
   * 曲面匹配（P306 MatchSrf）：把 source 的一条自然边界匹配到 target 的边界。
   *
   * 只做**可精确匹配**的范围：两侧沿边次数/极点数目相同（G0），G1/G2 还要求
   * 跨边界方向同规格。超出范围由 sidecar 返回可操作的 422 原文，客户端不
   * 做最小二乘近似。结果 `poles` 是匹配后的源控制网（行列/次数不变）。
   */
  async matchSurface(
    sessionId: string,
    spec: NativeMatchSurfaceSpec,
  ): Promise<NativeMatchSurfaceResult> {
    const params = assertMatchSurfaceSpec(spec)
    params['sessionId'] = assertId(sessionId, 'sessionId')
    return this.#enqueue(async () => {
      const handshake = this.#handshake
      if (handshake?.capabilities.matchSurface !== true) {
        throw new NativeOcctSidecarError(
          'sidecar-capability-missing',
          '该 sidecar 构建未声明 matchSurface 能力（旧 binary）；' +
            '请按 native/occt-sidecar/README.md 重新构建 sidecar。',
        )
      }
      const result = await this.#send('matchSurface', params, this.#options.timeoutMs)
      return parseMatchSurfaceResult(result, this.#maxTriangles())
    })
  }

  /* ─────────────────── body（K3 完整 SolidKernel 核心） ─────────────────── */

  /** 建基本体 body；返回 bodyId、质量属性与面数。 */
  async createBody(sessionId: string, spec: CreateBodySpec): Promise<NativeBodyInfo> {
    const params: Record<string, unknown> = {
      sessionId: assertId(sessionId, 'sessionId'),
      kind: spec.kind,
      size: assertBodySize(spec.kind, spec.size),
    }
    if (spec.position !== undefined) {
      params['position'] = [...assertVec3(spec.position, 'position')]
    }
    return this.#enqueue(async () => {
      this.#requireCapability('bodyCreate', 'createBody')
      const result = await this.#send('createBody', params, this.#options.timeoutMs)
      return parseBodyInfoResult(result, 'createBody')
    })
  }

  /** 布尔运算；返回**新** body（输入保留，调用方自己 dispose）。 */
  async booleanBody(
    sessionId: string,
    op: BooleanOp,
    a: string,
    b: string,
  ): Promise<NativeBodyInfo> {
    if (!(BOOLEAN_OPS as readonly string[]).includes(op)) {
      throwInvalid(`未知布尔运算：${String(op)}（可选 union / cut / common）。`)
    }
    const left = assertId(a, 'a')
    const right = assertId(b, 'b')
    if (left === right) throwInvalid('布尔运算的两个 body 不能相同（b）。')
    const params = {
      sessionId: assertId(sessionId, 'sessionId'),
      op,
      a: left,
      b: right,
    }
    return this.#enqueue(async () => {
      this.#requireCapability('bodyBoolean', 'booleanBody')
      const result = await this.#send('booleanBody', params, this.#options.timeoutMs)
      return parseBodyInfoResult(result, 'booleanBody')
    })
  }

  /** 就地变换 body（bodyId 不变）；顺序固定为缩放 → 旋转 → 平移。 */
  async transformBody(sessionId: string, spec: TransformSpec): Promise<NativeBodyInfo> {
    const params = assertTransformSpec(spec)
    params['sessionId'] = assertId(sessionId, 'sessionId')
    return this.#enqueue(async () => {
      this.#requireCapability('bodyTransform', 'transformBody')
      const result = await this.#send('transformBody', params, this.#options.timeoutMs)
      return parseBodyInfoResult(result, 'transformBody')
    })
  }

  /** 网格化 body；`chord`/`angle` 缺省由 sidecar 决定（1 cm / 0.5 rad）。 */
  async tessellateBody(
    sessionId: string,
    bodyId: string,
    options: NativeBodyTessellationOptions = {},
  ): Promise<NativeBodyTessellation> {
    const params: Record<string, unknown> = {
      sessionId: assertId(sessionId, 'sessionId'),
      bodyId: assertId(bodyId, 'bodyId'),
    }
    if (options.chord !== undefined) params['deflection'] = assertDeflection(options.chord)
    if (options.angle !== undefined) params['angle'] = assertAngle(options.angle)
    return this.#enqueue(async () => {
      this.#requireCapability('bodyTessellate', 'tessellateBody')
      const result = await this.#send('tessellateBody', params, this.#options.timeoutMs)
      return parseBodyTessellationResult(result, this.#maxTriangles())
    })
  }

  /**
   * body 查询（mass/bbox/valid/ray）。
   *
   * ray 的 direction 在客户端归一化：sidecar 的 `distance` 是沿单位方向的米数，
   * 不归一化会让它变成"方向向量长度倍"。
   */
  async queryBody(
    sessionId: string,
    bodyId: string,
    query: SolidQuery,
  ): Promise<NativeBodyQueryResult> {
    const params = {
      sessionId: assertId(sessionId, 'sessionId'),
      bodyId: assertId(bodyId, 'bodyId'),
      query: assertQuery(query),
    }
    return this.#enqueue(async () => {
      this.#requireCapability('bodyQuery', 'queryBody')
      const result = await this.#send('queryBody', params, this.#options.timeoutMs)
      return parseBodyQueryResult(result)
    })
  }

  /** 从 BREP 文本导入 body（STEP/IGES 在最小构建里明确报 unsupported-format）。 */
  async importBody(
    sessionId: string,
    format: ImportFormat,
    bytes: Uint8Array,
  ): Promise<NativeBodyInfo> {
    if (!(IMPORT_FORMATS as readonly string[]).includes(format)) {
      throwInvalid(`不支持的导入格式：${String(format)}（本期 step / iges / brep；STL 只导出）。`)
    }
    if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
      throwInvalid('导入字节不能为空（Uint8Array）。')
    }
    if (bytes.length > NATIVE_BODY_IMPORT_MAX_BYTES) {
      throw new NativeOcctSidecarError(
        'sidecar-limit-exceeded',
        `导入字节 ${bytes.length} 超过上限 ${NATIVE_BODY_IMPORT_MAX_BYTES}；` +
          '请先精简文件或拆分导入。',
      )
    }
    const params = {
      sessionId: assertId(sessionId, 'sessionId'),
      format,
      bytesBase64: Buffer.from(bytes).toString('base64'),
    }
    return this.#enqueue(async () => {
      this.#requireImportCapability(format)
      const result = await this.#send('importBody', params, this.#options.timeoutMs)
      return parseBodyInfoResult(result, 'importBody')
    })
  }

  /** 导出 body（brep / stl 可用；step / iges 在最小构建里明确拒绝）。 */
  async exportBody(
    sessionId: string,
    bodyId: string,
    format: IoFormat,
    maxTriangles?: number,
  ): Promise<NativeExportResult> {
    if (!(IO_FORMATS as readonly string[]).includes(format)) {
      throwInvalid(`不支持的导出格式：${String(format)}（本期 step / iges / stl / brep）。`)
    }
    const params: Record<string, unknown> = {
      sessionId: assertId(sessionId, 'sessionId'),
      bodyId: assertId(bodyId, 'bodyId'),
      format,
    }
    if (maxTriangles !== undefined) {
      if (
        !Number.isInteger(maxTriangles) ||
        maxTriangles < 1 ||
        maxTriangles > NATIVE_SIDECAR_MAX_STL_EXPORT_TRIANGLES
      ) {
        throwInvalid(
          `maxTriangles 必须是 1..${NATIVE_SIDECAR_MAX_STL_EXPORT_TRIANGLES} 的整数` +
            `（收到 ${String(maxTriangles)}）。`,
        )
      }
      params['maxTriangles'] = maxTriangles
    }
    return this.#enqueue(async () => {
      this.#requireExportCapability(format)
      const result = await this.#send('exportBody', params, this.#options.timeoutMs)
      return parseExportResult(result)
    })
  }

  /** 释放 body；不存在返回 false（幂等）。 */
  async disposeBody(sessionId: string, bodyId: string): Promise<boolean> {
    const params = {
      sessionId: assertId(sessionId, 'sessionId'),
      bodyId: assertId(bodyId, 'bodyId'),
    }
    return this.#enqueue(async () => {
      this.#requireCapability('bodyDispose', 'disposeBody')
      const result = await this.#send('disposeBody', params, this.#options.timeoutMs)
      return parseDisposedResult(result, 'disposeBody')
    })
  }

  #requireCapability(capability: keyof NativeSidecarCapabilities, method: string): void {
    const caps = this.#handshake?.capabilities
    if (caps === undefined || caps[capability] !== true) {
      throw new NativeOcctSidecarError(
        'sidecar-capability-missing',
        `该 sidecar 构建未声明 ${capability} 能力（${method}）；` +
          '请按 native/occt-sidecar/README.md 重新构建 sidecar。',
      )
    }
  }

  #requireImportCapability(format: ImportFormat): void {
    if (format === 'step' || format === 'iges') {
      const caps = this.#handshake?.capabilities
      const available =
        format === 'step' ? caps?.stepImport === true : caps?.igesImport === true
      if (!available) {
        throw new NativeOcctSidecarError(
          'sidecar-unsupported-format',
          `该 sidecar 构建未编译 DataExchange，不支持 ${format} 导入；` +
            '只支持 brep（BRepTools 文本）。',
        )
      }
      return
    }
    this.#requireCapability('brepImport', 'importBody')
  }

  #requireExportCapability(format: IoFormat): void {
    if (format === 'step' || format === 'iges') {
      const caps = this.#handshake?.capabilities
      const available =
        format === 'step' ? caps?.stepExport === true : caps?.igesExport === true
      if (!available) {
        throw new NativeOcctSidecarError(
          'sidecar-unsupported-format',
          `该 sidecar 构建未编译 DataExchange，不支持 ${format} 导出；` +
            '只支持 brep / stl。',
        )
      }
      return
    }
    this.#requireCapability(format === 'brep' ? 'brepExport' : 'stlExport', 'exportBody')
  }
}

/** sidecar 错误响应 → 客户端错误；未知 code 归到 `sidecar-operation-failed`。 */
function sidecarResponseError(code: string, message: string): NativeOcctSidecarError {
  if (isNativeSidecarErrorCode(code)) {
    return new NativeOcctSidecarError(code, message)
  }
  return new NativeOcctSidecarError(
    'sidecar-operation-failed',
    `${message}（sidecar code=${code}）`,
  )
}

function throwInvalid(message: string): never {
  throw new NativeOcctSidecarError('sidecar-invalid-parameter', message)
}

function assertId(value: string, what: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throwInvalid(`${what} 必须是非空字符串。`)
  }
  return value
}

function assertVec3(value: Readonly<Vec3>, what: string): Vec3 {
  if (
    value.length !== 3 ||
    !Number.isFinite(value[0]) ||
    !Number.isFinite(value[1]) ||
    !Number.isFinite(value[2])
  ) {
    throwInvalid(`${what} 必须是 3 个有限数值。`)
  }
  return value
}

function assertDeflection(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    throwInvalid(`deflection 必须是正有限数（收到 ${String(value)}）。`)
  }
  return value
}

/** 角度偏差与契约同口径：`(0, π)` 内。 */
function assertAngle(value: number): number {
  if (!Number.isFinite(value) || value <= 0 || value >= Math.PI) {
    throwInvalid(`angle 必须在 (0, π) 内（弧度，收到 ${String(value)}）。`)
  }
  return value
}

/**
 * 按 kind 校验 `size` 并只保留该 kind 需要的分量。
 *
 * 契约允许调用方多传（例如柱的第三项被忽略）；这里保留多余分量会让 sidecar
 * 的"按索引取"依赖数组长度，不如在边界就裁到 need。
 */
function assertBodySize(kind: CreateBodySpec['kind'], size: readonly number[]): number[] {
  if (!(PRIMITIVE_KINDS as readonly string[]).includes(kind)) {
    throwInvalid(`未知基本体 kind：${String(kind)}（可选 box / cylinder / cone / sphere）。`)
  }
  if (!Array.isArray(size)) throwInvalid('size 必须是数值数组。')
  const needed = kind === 'box' ? 3 : kind === 'cylinder' ? 2 : kind === 'cone' ? 3 : 1
  if (size.length < needed) {
    throwInvalid(`kind=${kind} 需要至少 ${needed} 个 size 分量（收到 ${size.length}）。`)
  }
  const values: number[] = []
  for (let index = 0; index < needed; index += 1) {
    const value = size[index]
    if (value === undefined || !Number.isFinite(value)) {
      throwInvalid(`size[${index}] 必须是有限数值（收到 ${String(value)}）。`)
    }
    // 锥的 radius2 允许 0（尖锥）；其余分量必须 > 0。
    const allowZero = kind === 'cone' && index === 1
    if (allowZero ? value < 0 : value <= 0) {
      throwInvalid(`size[${index}] 必须${allowZero ? '非负' : '大于 0'}（收到 ${value}）。`)
    }
    values.push(value)
  }
  return values
}

/** 归一化方向向量；零向量明确拒绝（不能让 sidecar 收到 NaN）。 */
function assertDirection(value: Readonly<Vec3>, what: string): Vec3 {
  const vector = assertVec3(value, what)
  const length = Math.hypot(vector[0], vector[1], vector[2])
  if (!Number.isFinite(length) || length <= 0) {
    throwInvalid(`${what} 不能是零向量（收到 ${JSON.stringify(vector)}）。`)
  }
  return [vector[0] / length, vector[1] / length, vector[2] / length]
}

/** 变换参数 → 协议对象；顺序由 sidecar 固定为缩放 → 旋转 → 平移。 */
function assertTransformSpec(spec: TransformSpec): Record<string, unknown> {
  const params: Record<string, unknown> = { bodyId: assertId(spec.bodyId, 'bodyId') }
  let hasTransform = false
  if (spec.translate !== undefined) {
    params['translate'] = [...assertVec3(spec.translate, 'translate')]
    hasTransform = true
  }
  if (spec.rotate !== undefined) {
    const axis = assertDirection(spec.rotate.axis, 'rotate.axis')
    if (!Number.isFinite(spec.rotate.angle)) {
      throwInvalid(`rotate.angle 必须是有限数（收到 ${String(spec.rotate.angle)}）。`)
    }
    const rotate: Record<string, unknown> = {
      axis: [...axis],
      angle: spec.rotate.angle,
    }
    if (spec.rotate.center !== undefined) {
      rotate['center'] = [...assertVec3(spec.rotate.center, 'rotate.center')]
    }
    params['rotate'] = rotate
    hasTransform = true
  }
  if (spec.scale !== undefined) {
    if (!Number.isFinite(spec.scale) || spec.scale <= 0) {
      throwInvalid(`scale 必须是有限正数（收到 ${String(spec.scale)}）。`)
    }
    params['scale'] = spec.scale
    hasTransform = true
  }
  if (!hasTransform) {
    throwInvalid('transform 至少需要 translate / rotate / scale 之一。')
  }
  return params
}

/** 查询参数按 kind 校验；ray 的 direction 归一化后发送。 */
function assertQuery(query: SolidQuery): SolidQuery {
  switch (query.kind) {
    case 'mass': {
      if (query.withInertia !== undefined && typeof query.withInertia !== 'boolean') {
        throwInvalid('query.withInertia 给出时必须是布尔值。')
      }
      return query
    }
    case 'bbox':
    case 'valid':
      return query
    case 'ray':
      return {
        kind: 'ray',
        ray: {
          origin: assertVec3(query.ray.origin, 'query.ray.origin'),
          direction: assertDirection(query.ray.direction, 'query.ray.direction'),
        },
      }
    default: {
      // `SolidQuery` 是判别联合，正常不会到这里；协议边界仍要如实报出未知值。
      const unknownQuery: { kind?: unknown } = query
      throwInvalid(`未知查询 kind：${String(unknownQuery.kind)}。`)
    }
  }
}

function assertDegree(value: number, poles: number, what: string): number {
  if (!Number.isInteger(value) || value < 1 || value > 25) {
    throwInvalid(`${what} 必须是 1..25 的整数（收到 ${String(value)}）。`)
  }
  if (poles < value + 1) {
    throwInvalid(`${what}=${value} 需要至少 ${value + 1} 个极点（收到 ${poles}）。`)
  }
  return value
}

function assertIndex(value: number, what: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throwInvalid(`${what} 必须是 >= 0 的整数（收到 ${String(value)}）。`)
  }
  return value
}

/**
 * 校验 `importBrepJson` 顶层输入。
 *
 * 逐面几何的完整校验在 sidecar（它才是几何权威）；客户端只保证：faces 是
 * 非空数组、unitScale/tolerance/sewTolerance 是正有限数、结构能被 JSON 编码。
 * 深层字段名写错时 sidecar 会给出带面号的可读错误。
 */
function assertBrepImportSpec(spec: NativeBrepImportSpec): Record<string, unknown> {
  if (spec === null || typeof spec !== 'object' || !Array.isArray(spec.faces)) {
    throwInvalid('importBrepJson 需要 {faces:[...]}（faces 必须是非空数组）。')
  }
  if (spec.faces.length === 0) {
    throwInvalid('importBrepJson.faces 不能为空。')
  }
  const params: Record<string, unknown> = { spec }
  if (spec.unitScale !== undefined) {
    if (!Number.isFinite(spec.unitScale) || spec.unitScale <= 0) {
      throwInvalid('importBrepJson.unitScale 必须是正有限数。')
    }
  }
  if (spec.tolerance !== undefined) {
    if (!Number.isFinite(spec.tolerance) || spec.tolerance <= 0) {
      throwInvalid('importBrepJson.tolerance 必须是正有限数。')
    }
  }
  if (spec.sewTolerance !== undefined) {
    if (!Number.isFinite(spec.sewTolerance) || spec.sewTolerance <= 0) {
      throwInvalid('importBrepJson.sewTolerance 必须是正有限数。')
    }
  }
  return params
}

/**
 * 校验 `filletBrepEdges` 输入并压成协议参数。
 *
 * BRep 字节按 base64 传输（与 importBody/exportBody 同口径）。边号/半径先在
 * 客户端判一次，能在进 OCCT 之前给出更早、更具体的错误；sidecar 仍会再判
 * （它才是资源上限与几何可行性的权威）。
 */
function assertBrepFilletSpec(spec: NativeBrepFilletSpec): Record<string, unknown> {
  const bytes = spec.bytes instanceof Uint8Array ? spec.bytes : Uint8Array.from(spec.bytes)
  if (bytes.length === 0) {
    throwInvalid('filletBrepEdges 需要非空 BRep 字节（OCCT BREP 文本）。')
  }
  if (bytes.length > NATIVE_BODY_IMPORT_MAX_BYTES) {
    throw new NativeOcctSidecarError(
      'sidecar-limit-exceeded',
      `BRep 字节 ${bytes.length} B 超过导入上限 ${NATIVE_BODY_IMPORT_MAX_BYTES} B；` +
        '请先简化/分割形状。',
    )
  }
  const radius = spec.radius
  if (typeof radius !== 'number' || !Number.isFinite(radius) || radius <= 0) {
    throwInvalid(`radius 必须是正有限数（收到 ${String(radius)}）。`)
  }
  if (radius > 1.0e3) {
    throwInvalid(`radius 过大（${String(radius)} m > 1000 m）；请检查单位。`)
  }
  const hasEdges = spec.edgeIndices !== undefined && spec.edgeIndices.length > 0
  const hasSelectors = spec.edgeSelectors !== undefined && spec.edgeSelectors.length > 0
  const selectAll = spec.selectAll === true
  if ((hasEdges ? 1 : 0) + (hasSelectors ? 1 : 0) + (selectAll ? 1 : 0) !== 1) {
    throwInvalid(
      'filletBrepEdges 需要 edgeIndices（非空）、edgeSelectors（非空）或 selectAll=true，' +
        '三者恰好给一个。',
    )
  }
  const params: Record<string, unknown> = {
    bytesBase64: Buffer.from(bytes).toString('base64'),
    radius,
  }
  if (hasEdges) {
    const edgeIndices = spec.edgeIndices ?? []
    const seen = new Set<number>()
    for (let index = 0; index < edgeIndices.length; index += 1) {
      const value = edgeIndices[index]
      if (value === undefined || !Number.isInteger(value) || value < 0) {
        throwInvalid(`edgeIndices[${index}] 必须是 >= 0 的整数（收到 ${String(value)}）。`)
      }
      if (seen.has(value)) {
        throwInvalid(`edgeIndices[${index}]=${value} 重复；同一条边只能选一次。`)
      }
      seen.add(value)
    }
    params['edgeIndices'] = [...edgeIndices]
  } else if (hasSelectors) {
    const selectors = spec.edgeSelectors ?? []
    const serialized: { points: number[][]; tolerance?: number }[] = []
    for (let index = 0; index < selectors.length; index += 1) {
      const selector = selectors[index]
      if (selector === undefined || !Array.isArray(selector.points) || selector.points.length < 2) {
        throwInvalid(`edgeSelectors[${index}].points 至少需要 2 个 Vec3。`)
      }
      const points: number[][] = []
      for (let pointIndex = 0; pointIndex < selector.points.length; pointIndex += 1) {
        const point = selector.points[pointIndex]
        if (
          point === undefined ||
          point.length !== 3 ||
          !point.every((value: number) => typeof value === 'number' && Number.isFinite(value))
        ) {
          throwInvalid(`edgeSelectors[${index}].points[${pointIndex}] 必须是 3 个有限数。`)
        }
        points.push([point[0], point[1], point[2]])
      }
      if (selector.tolerance !== undefined) {
        if (
          typeof selector.tolerance !== 'number' ||
          !Number.isFinite(selector.tolerance) ||
          selector.tolerance <= 0 ||
          selector.tolerance > 1
        ) {
          throwInvalid(`edgeSelectors[${index}].tolerance 必须在 (0, 1] 米内。`)
        }
        serialized.push({ points, tolerance: selector.tolerance })
      } else {
        serialized.push({ points })
      }
    }
    params['edgeSelectors'] = serialized
  } else {
    params['selectAll'] = true
  }
  if (spec.deflection !== undefined) params['deflection'] = assertDeflection(spec.deflection)
  return params
}

/**
 * 校验 `untrimBrepFace` 输入并压成协议参数（P307）。
 *
 * BRep 字节按 base64 传输（与 filletBrepEdges 同口径）。面号/容差先在客户端
 * 判一次，能在进 OCCT 之前给出更早、更具体的错误；sidecar 仍会再判（它才是
 * 几何可行性的权威）。
 */
function assertBrepUntrimSpec(spec: NativeBrepUntrimSpec): Record<string, unknown> {
  const bytes = spec.bytes instanceof Uint8Array ? spec.bytes : Uint8Array.from(spec.bytes)
  if (bytes.length === 0) {
    throwInvalid('untrimBrepFace 需要非空 BRep 字节（OCCT BREP 文本）。')
  }
  if (bytes.length > NATIVE_BODY_IMPORT_MAX_BYTES) {
    throw new NativeOcctSidecarError(
      'sidecar-limit-exceeded',
      `BRep 字节 ${bytes.length} B 超过导入上限 ${NATIVE_BODY_IMPORT_MAX_BYTES} B；` +
        '请先简化/分割形状。',
    )
  }
  if (!Number.isInteger(spec.faceId) || spec.faceId < 0) {
    throwInvalid(`faceId 必须是 >= 0 的整数（收到 ${String(spec.faceId)}）。`)
  }
  const params: Record<string, unknown> = {
    bytesBase64: Buffer.from(bytes).toString('base64'),
    faceId: spec.faceId,
  }
  if (spec.tolerance !== undefined) {
    if (!Number.isFinite(spec.tolerance) || spec.tolerance <= 0 || spec.tolerance > 1) {
      throwInvalid(
        `tolerance 必须是 (0, 1] 米的正有限数（收到 ${String(spec.tolerance)}）。`,
      )
    }
    params['tolerance'] = spec.tolerance
  }
  if (spec.deflection !== undefined) params['deflection'] = assertDeflection(spec.deflection)
  return params
}

/**
 * 校验 `blendBrepEdges` 输入并压成协议参数（P305）。
 *
 * 复用 FilletEdge 的字节/选择器规则；半径规律在客户端只判"形状/范围"，
 * 闭合边不能用两端不同半径、G2 是否可行由 sidecar 的 OCCT 判定。
 */
function assertBrepBlendEdgeSpec(spec: NativeBrepBlendEdgeSpec): Record<string, unknown> {
  const bytes = spec.bytes instanceof Uint8Array ? spec.bytes : Uint8Array.from(spec.bytes)
  if (bytes.length === 0) {
    throwInvalid('blendBrepEdges 需要非空 BRep 字节（OCCT BREP 文本）。')
  }
  if (bytes.length > NATIVE_BODY_IMPORT_MAX_BYTES) {
    throw new NativeOcctSidecarError(
      'sidecar-limit-exceeded',
      `BRep 字节 ${bytes.length} B 超过导入上限 ${NATIVE_BODY_IMPORT_MAX_BYTES} B；` +
        '请先简化/分割形状。',
    )
  }
  const continuity = spec.continuity
  if (continuity !== 'G1' && continuity !== 'G2') {
    throwInvalid(`continuity 必须是 G1/G2（收到 ${String(continuity)}）。`)
  }
  const hasRadius = spec.radius !== undefined
  const hasLaw = spec.radiusLaw !== undefined
  if (hasRadius === hasLaw) {
    throwInvalid('blendBrepEdges 的 radius（常量）与 radiusLaw（两端不同/变半径）必须恰好给一个。')
  }
  const params: Record<string, unknown> = {
    bytesBase64: Buffer.from(bytes).toString('base64'),
    continuity,
  }
  if (hasRadius) {
    const radius = spec.radius
    if (typeof radius !== 'number' || !Number.isFinite(radius) || radius <= 0) {
      throwInvalid(`radius 必须是正有限数（收到 ${String(radius)}）。`)
    }
    if (radius > 1.0e3) throwInvalid(`radius 过大（${String(radius)} m > 1000 m）；请检查单位。`)
    params['radius'] = radius
  } else {
    const law = spec.radiusLaw
    if (law?.type === 'two-radii') {
      if (
        typeof law.startRadius !== 'number' ||
        !Number.isFinite(law.startRadius) ||
        law.startRadius <= 0 ||
        typeof law.endRadius !== 'number' ||
        !Number.isFinite(law.endRadius) ||
        law.endRadius <= 0
      ) {
        throwInvalid('radiusLaw 的 startRadius/endRadius 必须是正有限数（米）。')
      }
      params['radiusLaw'] = {
        type: 'two-radii',
        startRadius: law.startRadius,
        endRadius: law.endRadius,
      }
    } else if (law?.type === 'variable') {
      if (!Array.isArray(law.points) || law.points.length < 2) {
        throwInvalid('radiusLaw.points 至少需要 2 个 {t, radius}。')
      }
      const points: { t: number; radius: number }[] = []
      for (let index = 0; index < law.points.length; index += 1) {
        const point = law.points[index]
        if (
          point === undefined ||
          typeof point.t !== 'number' ||
          !Number.isFinite(point.t) ||
          point.t < 0 ||
          point.t > 1 ||
          typeof point.radius !== 'number' ||
          !Number.isFinite(point.radius) ||
          point.radius <= 0
        ) {
          throwInvalid(`radiusLaw.points[${index}] 必须是 {t∈[0,1], radius>0}。`)
        }
        points.push({ t: point.t, radius: point.radius })
      }
      params['radiusLaw'] = { type: 'variable', points }
    } else {
      throwInvalid('radiusLaw.type 只支持 two-radii / variable。')
    }
  }
  appendEdgeSelection(params, spec, 'blendBrepEdges')
  if (spec.angularTolerance !== undefined) {
    const tolerance = spec.angularTolerance
    if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance <= 0 || tolerance > 1) {
      throwInvalid('angularTolerance 必须在 (0, 1] rad 内。')
    }
    params['angularTolerance'] = tolerance
  }
  if (spec.deflection !== undefined) params['deflection'] = assertDeflection(spec.deflection)
  return params
}

/** 校验 `blendBrepSurfaces` 输入并压成协议参数（P305）。 */
function assertBrepBlendSurfaceSpec(spec: NativeBrepBlendSurfaceSpec): Record<string, unknown> {
  const bytes = spec.bytes instanceof Uint8Array ? spec.bytes : Uint8Array.from(spec.bytes)
  if (bytes.length === 0) {
    throwInvalid('blendBrepSurfaces 需要非空 BRep 字节（OCCT BREP 文本）。')
  }
  if (bytes.length > NATIVE_BODY_IMPORT_MAX_BYTES) {
    throw new NativeOcctSidecarError(
      'sidecar-limit-exceeded',
      `BRep 字节 ${bytes.length} B 超过导入上限 ${NATIVE_BODY_IMPORT_MAX_BYTES} B；` +
        '请先简化/分割形状。',
    )
  }
  if (spec.continuity !== 'G0' && spec.continuity !== 'G1') {
    throwInvalid(`continuity 必须是 G0/G1（收到 ${String(spec.continuity)}）；G2 明确不支持。`)
  }
  const output = spec.output ?? 'shell'
  if (output !== 'face' && output !== 'shell') {
    throwInvalid(`output 必须是 face/shell（收到 ${String(output)}）。`)
  }
  const params: Record<string, unknown> = {
    bytesBase64: Buffer.from(bytes).toString('base64'),
    continuity: spec.continuity,
    output,
  }
  appendEdgeSelection(params, spec, 'blendBrepSurfaces')
  if (spec.tolerance !== undefined) {
    const tolerance = spec.tolerance
    if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance <= 0 || tolerance > 1) {
      throwInvalid('tolerance 必须在 (0, 1] 米内。')
    }
    params['tolerance'] = tolerance
  }
  if (spec.deflection !== undefined) params['deflection'] = assertDeflection(spec.deflection)
  return params
}

/**
 * 把 edgeIndices / edgeSelectors / selectAll 压进协议参数（恰好一个），
 * 并做客户端能判的重复/范围/坐标校验。
 */
function appendEdgeSelection(
  params: Record<string, unknown>,
  spec: {
    readonly edgeIndices?: readonly number[]
    readonly edgeSelectors?: readonly NativeEdgeSelector[]
    readonly selectAll?: boolean
  },
  label: string,
): void {
  const hasEdges = spec.edgeIndices !== undefined && spec.edgeIndices.length > 0
  const hasSelectors = spec.edgeSelectors !== undefined && spec.edgeSelectors.length > 0
  const selectAll = spec.selectAll === true
  if ((hasEdges ? 1 : 0) + (hasSelectors ? 1 : 0) + (selectAll ? 1 : 0) !== 1) {
    throwInvalid(
      `${label} 需要 edgeIndices（非空）、edgeSelectors（非空）或 selectAll=true，三者恰好给一个。`,
    )
  }
  if (hasEdges) {
    const edgeIndices = spec.edgeIndices ?? []
    const seen = new Set<number>()
    for (let index = 0; index < edgeIndices.length; index += 1) {
      const value = edgeIndices[index]
      if (value === undefined || !Number.isInteger(value) || value < 0) {
        throwInvalid(`edgeIndices[${index}] 必须是 >= 0 的整数（收到 ${String(value)}）。`)
      }
      if (seen.has(value)) {
        throwInvalid(`edgeIndices[${index}]=${value} 重复；同一条边只能选一次。`)
      }
      seen.add(value)
    }
    params['edgeIndices'] = [...edgeIndices]
  } else if (hasSelectors) {
    const selectors = spec.edgeSelectors ?? []
    const serialized: { points: number[][]; tolerance?: number }[] = []
    for (let index = 0; index < selectors.length; index += 1) {
      const selector = selectors[index]
      if (selector === undefined || !Array.isArray(selector.points) || selector.points.length < 2) {
        throwInvalid(`edgeSelectors[${index}].points 至少需要 2 个 Vec3。`)
      }
      const points: number[][] = []
      for (let pointIndex = 0; pointIndex < selector.points.length; pointIndex += 1) {
        const point = selector.points[pointIndex]
        if (
          point === undefined ||
          point.length !== 3 ||
          !point.every((value: number) => typeof value === 'number' && Number.isFinite(value))
        ) {
          throwInvalid(`edgeSelectors[${index}].points[${pointIndex}] 必须是 3 个有限数。`)
        }
        points.push([point[0], point[1], point[2]])
      }
      if (selector.tolerance !== undefined) {
        if (
          typeof selector.tolerance !== 'number' ||
          !Number.isFinite(selector.tolerance) ||
          selector.tolerance <= 0 ||
          selector.tolerance > 1
        ) {
          throwInvalid(`edgeSelectors[${index}].tolerance 必须在 (0, 1] 米内。`)
        }
        serialized.push({ points, tolerance: selector.tolerance })
      } else {
        serialized.push({ points })
      }
    }
    params['edgeSelectors'] = serialized
  } else {
    params['selectAll'] = true
  }
}

/**
 * 校验 `networkSurface` 输入并序列化成 JSON。
 *
 * 只做**客户端能判**的形状约束（2–4 条、每条 >=2 点、有限坐标、分组计数）；
 * "端点接不接/是否单闭环/面是否有效"是几何事实，由 sidecar 的 OCCT 判定并返回
 * 422 —— 客户端不复制一份闭环算法，避免两套判断漂移。
 */
function assertNetworkSurfaceSpec(spec: NativeNetworkSurfaceSpec): Record<string, unknown> {
  if (!Array.isArray(spec.curves)) {
    throwInvalid('networkSurface 需要 curves 数组（2–4 条折线）。')
  }
  const count = spec.curves.length
  if (count < 2 || count > 4) {
    throwInvalid(`networkSurface 需要 2–4 条曲线（收到 ${count} 条）。`)
  }
  const curves: number[][][] = []
  for (let index = 0; index < count; index += 1) {
    const curve = spec.curves[index]
    if (!Array.isArray(curve) || curve.length < 2) {
      throwInvalid(`curves[${index}] 至少需要 2 个点（收到 ${curve?.length ?? 0} 个）。`)
    }
    if (curve.length > NATIVE_SIDECAR_MAX_NETWORK_CURVE_POINTS) {
      throw new NativeOcctSidecarError(
        'sidecar-limit-exceeded',
        `curves[${index}] 有 ${curve.length} 个点，超过单条曲线上限 ${NATIVE_SIDECAR_MAX_NETWORK_CURVE_POINTS}；` +
          '请先抽稀。',
      )
    }
    const points: number[][] = []
    for (let pointIndex = 0; pointIndex < curve.length; pointIndex += 1) {
      const point = curve[pointIndex]
      if (point === undefined || point.length !== 3) {
        throwInvalid(`curves[${index}][${pointIndex}] 必须是 [x, y, z]。`)
      }
      const [x, y, z] = point
      if (
        typeof x !== 'number' ||
        typeof y !== 'number' ||
        typeof z !== 'number' ||
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        !Number.isFinite(z)
      ) {
        throwInvalid(`curves[${index}][${pointIndex}] 必须是 3 个有限数值。`)
      }
      points.push([x, y, z])
    }
    curves.push(points)
  }

  const params: Record<string, unknown> = { curves }
  if (spec.uCount !== undefined) {
    const uCount = spec.uCount
    if (!Number.isInteger(uCount)) {
      throwInvalid(`uCount 必须是整数（收到 ${String(uCount)}）。`)
    }
    let min = 1
    let max = count - 1
    if (count === 2) {
      min = 2
      max = 2
    }
    if (uCount < min || uCount > max) {
      throwInvalid(
        `uCount 对 ${count} 条曲线必须是 ${min}..${max}（收到 ${uCount}）；` +
          (count === 4 ? '4 条时给 2 表示 2×2 曲线网（两条 U + 两条 V）。' : ''),
      )
    }
    params['uCount'] = uCount
  }
  if (spec.tolerance !== undefined) {
    const tolerance = spec.tolerance
    if (!Number.isFinite(tolerance) || tolerance <= 0 || tolerance > 1) {
      throwInvalid(`tolerance 必须在 (0, 1] 米内（收到 ${String(tolerance)}）。`)
    }
    params['tolerance'] = tolerance
  }
  if (spec.deflection !== undefined) params['deflection'] = assertDeflection(spec.deflection)
  return params
}

/**
 * 校验 `matchSurface` 输入并序列化成 JSON。
 *
 * 只判客户端能判的形状（极点矩形/有限、次数与极点数目自洽、side/continuity
 * 枚举、采样数范围）；“两侧规格是否相同、能不能精确匹配”是几何事实，由
 * sidecar 判定并返回可操作 422（客户端不复制一份规格判断，避免两处漂移）。
 */
function assertMatchSurfaceSpec(spec: NativeMatchSurfaceSpec): Record<string, unknown> {
  const serializeNet = (net: unknown, what: string): Record<string, unknown> => {
    if (net === null || typeof net !== 'object') {
      throwInvalid(`${what} 必须是 {poles, degreeU, degreeV} 控制网。`)
    }
    const record = net as NativeMatchSurfaceNet
    if (!Array.isArray(record.poles) || record.poles.length < 2) {
      throwInvalid(`${what}.poles 必须是至少 2 行的二维 Vec3 数组。`)
    }
    const rows = record.poles.length
    let columns = -1
    const poles: number[][][] = []
    for (let u = 0; u < rows; u += 1) {
      const row = record.poles[u]
      if (!Array.isArray(row) || row.length < 2) {
        throwInvalid(`${what}.poles[${u}] 必须是至少 2 列的 Vec3 数组。`)
      }
      if (columns === -1) columns = row.length
      else if (row.length !== columns) {
        throwInvalid(`${what}.poles 不是矩形网格（第 ${u} 行 ${row.length} 列，期望 ${columns} 列）。`)
      }
      const parsedRow: number[][] = []
      for (let v = 0; v < row.length; v += 1) {
        const point = row[v]
        if (point === undefined || point.length !== 3) {
          throwInvalid(`${what}.poles[${u}][${v}] 必须是 [x, y, z]。`)
        }
        const [x, y, z] = point
        if (
          typeof x !== 'number' ||
          typeof y !== 'number' ||
          typeof z !== 'number' ||
          !Number.isFinite(x) ||
          !Number.isFinite(y) ||
          !Number.isFinite(z)
        ) {
          throwInvalid(`${what}.poles[${u}][${v}] 必须是 3 个有限数值。`)
        }
        parsedRow.push([x, y, z])
      }
      poles.push(parsedRow)
    }
    const degreeU = record.degreeU
    const degreeV = record.degreeV
    if (!Number.isInteger(degreeU) || degreeU < 1 || degreeU > 25 || rows < degreeU + 1) {
      throwInvalid(`${what}.degreeU 必须是 1..25 且小于极点行数（收到 ${String(degreeU)}）。`)
    }
    if (!Number.isInteger(degreeV) || degreeV < 1 || degreeV > 25 || columns < degreeV + 1) {
      throwInvalid(`${what}.degreeV 必须是 1..25 且小于极点列数（收到 ${String(degreeV)}）。`)
    }
    return { poles, degreeU, degreeV }
  }
  const source = serializeNet(spec.source, 'source')
  const target = serializeNet(spec.target, 'target')
  for (const [key, side] of [
    ['sourceSide', spec.sourceSide],
    ['targetSide', spec.targetSide],
  ] as const) {
    if (side !== 'u0' && side !== 'u1' && side !== 'v0' && side !== 'v1') {
      throwInvalid(`${key} 必须是 u0/u1/v0/v1（收到 ${String(side)}）。`)
    }
  }
  if (spec.continuity !== 'G0' && spec.continuity !== 'G1' && spec.continuity !== 'G2') {
    throwInvalid(`continuity 必须是 G0/G1/G2（收到 ${String(spec.continuity)}）。`)
  }
  const params: Record<string, unknown> = {
    source,
    target,
    sourceSide: spec.sourceSide,
    targetSide: spec.targetSide,
    continuity: spec.continuity,
  }
  if (spec.samples !== undefined) {
    const samples = spec.samples
    if (!Number.isInteger(samples) || samples < 5 || samples > 201) {
      throwInvalid(`samples 必须是 5..201 的整数（收到 ${String(samples)}）。`)
    }
    params['samples'] = samples
  }
  if (spec.deflection !== undefined) params['deflection'] = assertDeflection(spec.deflection)
  return params
}

/**
 * 校验 `meshToBrep` 输入并摊平成 JSON 数组。
 *
 * TypedArray 直接 `JSON.stringify` 会变成 `{"0":…}` 对象，所以必须 `Array.from`。
 * 上限检查放在发请求前：10,000 三角是 sidecar 的硬上限，先拒绝比让 sidecar
 * 建完一半再报 limit-exceeded 更快，也避免 30 s 超时把进程杀掉。
 */
function assertMeshBrepSpec(spec: NativeMeshBrepSpec): {
  positions: number[]
  indices: number[]
} {
  const positions = Array.from(spec.positions)
  const indices = Array.from(spec.indices)
  if (positions.length % 3 !== 0 || positions.length < 9) {
    throwInvalid(
      `mesh.positions 必须是 3 的倍数且至少 3 个顶点（收到长度 ${positions.length}）。`,
    )
  }
  for (let index = 0; index < positions.length; index += 1) {
    const value = positions[index]
    if (value === undefined || !Number.isFinite(value)) {
      throwInvalid(`mesh.positions[${index}] 必须是有限数值（收到 ${String(value)}）。`)
    }
  }
  if (indices.length % 3 !== 0 || indices.length < 3) {
    throwInvalid(`mesh.indices 必须是 3 的倍数且至少 1 个三角形（收到长度 ${indices.length}）。`)
  }
  const vertexCount = positions.length / 3
  for (let index = 0; index < indices.length; index += 1) {
    const value = indices[index]
    if (value === undefined || !Number.isInteger(value) || value < 0) {
      throwInvalid(`mesh.indices[${index}] 必须是 >= 0 的整数（收到 ${String(value)}）。`)
    }
    if (value >= vertexCount) {
      throwInvalid(
        `mesh.indices[${index}]=${value} 越界（顶点数 ${vertexCount}）。`,
      )
    }
  }
  const triangleCount = indices.length / 3
  if (triangleCount > NATIVE_SIDECAR_MAX_MESH_TO_BREP_TRIANGLES) {
    throw new NativeOcctSidecarError(
      'sidecar-limit-exceeded',
      `输入三角形数 ${triangleCount} 超过 MeshToNURBS 上限 ${NATIVE_SIDECAR_MAX_MESH_TO_BREP_TRIANGLES}；` +
        '请先合并共面/抽稀或分块（逐三角建面会让 BRep 体积线性增长）。',
    )
  }
  if (vertexCount > triangleCount * 3) {
    throwInvalid(
      `顶点数 ${vertexCount} 超过三角形数的 3 倍（${triangleCount * 3}）：网格含大量未被引用的孤立点。`,
    )
  }
  return { positions, indices }
}

/**
 * 探测 sidecar 是否可用（不抛异常）。
 *
 * 与 `solid-native.ts` 的 K1 探测接口同形：失败是值，调用方决定"提示换后端"
 * 还是"记录原因后用 wasm"。探测会真正 spawn + handshake，而不是只看文件存在。
 */
export async function probeNativeSidecar(
  binPath: string,
  options: Omit<NativeOcctSidecarOptions, 'binPath'> = {},
): Promise<NativeSidecarProbeResult> {
  try {
    const client = new NativeOcctSidecar({ binPath, ...options })
    try {
      const handshake = await client.start()
      return {
        ok: true,
        occtVersion: handshake.occtVersion,
        protocolVersion: handshake.protocolVersion,
        capabilities: handshake.capabilities,
      }
    } finally {
      await client.close()
    }
  } catch (error) {
    return { ok: false, reason: messageOf(error) }
  }
}
