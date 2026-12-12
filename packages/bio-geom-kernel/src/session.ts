/**
 * `geom-sidecar --model` 的常驻会话（NDJSON，一行一请求 / 一行一响应）。
 *
 * ## 为什么单独一层
 *
 * 与 `bio-occt-native` 的 `NativeOcctSidecar` 同一定位：**传输层**只负责
 * 进程生命周期、超时、串行化与协议错误，不把 geom-rs 的 JSON 字段翻成
 * `bio-solid` 的契约对象（那是 `kernel.ts` 的职责）。这样协议测试（替身
 * sidecar）可以只锁"进程边界"，真机测试锁几何数值。
 *
 * ## 串行
 *
 * sidecar 自己就是单线程事件循环，B-Rep 会话表不是并发安全的；客户端用一条
 * Promise 队列串行发送，与 wasm / native 的语义一致。响应没有请求 id，只能
 * 靠"同一时刻只有一个在途请求"来对位——所以**不允许**绕过队列直接写 stdin。
 *
 * ## 超时 = 杀进程
 *
 * geom-rs 的建模 op 是同步计算的，计算期间不读 stdin；单次超时没有"部分
 * 结果"可言，只能终止进程。进程一死，`id → Brep` 表随之丢失（真实语义），
 * 下一条调用自动 spawn 新会话；旧 body id 会得到 `solid-body-not-found`。
 *
 * ## 二进制发现
 *
 * 复用 `@building-in-one/bio-geom/node` 的 `resolveGeomSidecarBin`（同一套
 * `GEOM_SIDECAR_BIN` / 仓库构建产物 / 随包 `bin/` / cwd / PATH 顺序）：
 * 不硬编码本机 `../geom-rs/target/debug/geom-sidecar`，也不重复实现候选逻辑。
 *
 * ## 错误映射
 *
 * sidecar 的稳定错误码（`body-not-found` / `curve-not-found` /
 * `surface-not-found` / `shape-not-found` / `brep-not-found` /
 * `unsupported-codec` / `invalid-payload` / `invalid-parameter` /
 * `operation-failed` / `unsupported-kind`）在这里翻成 `bio-solid` 契约错误码，
 * 进程级故障映射成 503 类错误；**进程存活**是协议承诺的一部分：一条坏请求
 * 只得到一条错误响应，不会杀会话。
 *
 * 五类 not-found 都映射到契约的 `solid-body-not-found`（`bio-solid` 为所有
 * 内核对象只定义了这一个"不存在"码），靠 `field` 区分对象种类：`bodyId` /
 * `curveId` / `surfaceId` / `shapeId` / `brepId`。调用方据此把错误指到请求里
 * 的具体字段。快照 codec/payload 错误映射 `solid-import-failed`（422），与
 * `bio-solid` 的 `brepCodecError` 同族。
 */

import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { resolve } from 'node:path'

import {
  GEOM_SIDECAR_BIN_ENV,
  resolveGeomSidecarBin,
} from '@building-in-one/bio-geom/node'
import type { GeomSidecarCandidateSpec, GeomSidecarResolution } from '@building-in-one/bio-geom/node'
import { SOLID_DEFAULT_TIMEOUT_MS, messageOf, solidError } from '@building-in-one/bio-solid'
import type { SolidErrorCode, SolidKernelError } from '@building-in-one/bio-solid'

import { FrameStreamDecoder, encodeRequestFrame } from './frame.ts'

/** 缺省单请求超时（毫秒）：与 wasm 客户端同一建议值。 */
const DEFAULT_STARTUP_TIMEOUT_MS = 15_000

/** 输出单行上限（字符）：超过说明网格/查询结果异常大，按内存问题拒绝。 */
const DEFAULT_MAX_LINE_CHARS = 64 * 1024 * 1024

/** stderr 只用于错误文案，最多留 64 KiB。 */
const MAX_STDERR_BYTES = 64 * 1024

/** 一次请求的超时 / 参数。 */
export interface GeomModelRequestOptions {
  /** 单请求超时（毫秒）；缺省会话配置。 */
  readonly timeoutMs?: number
}

/** 会话构造参数。 */
export interface GeomModelSessionOptions {
  /** 显式二进制路径；省略时走 `resolveGeomSidecarBin` 的发现顺序。 */
  readonly binPath?: string
  /**
   * 传给 sidecar 的参数；缺省 `['--model']`。
   *
   * 测试用 `process.execPath` + 脚本路径起替身时需要显式覆盖（否则会把
   * `--model` 传给 Node 解释器）。
   */
  readonly args?: readonly string[]
  /** 传输编码：缺省 `'ndjson'`；`'frame'` 启用 `--frame` 二进制长度前缀传输。 */
  readonly framing?: 'ndjson' | 'frame'
  /** 单请求超时（毫秒）；缺省 {@link SOLID_DEFAULT_TIMEOUT_MS}。 */
  readonly timeoutMs?: number
  /** 启动（spawn）超时（毫秒）。 */
  readonly startupTimeoutMs?: number
  /** stdout 单行上限（字符）。 */
  readonly maxLineChars?: number
  /** 发现参数（测试注入 env / 路径）；缺省读 `process.env`。 */
  readonly discovery?: GeomSidecarCandidateSpec
  /** 环境变量视图（决定 `GEOM_SIDECAR_BIN`）；缺省读 `process.env`。 */
  readonly env?: Readonly<Record<string, string | undefined>>
  /**
   * 进程退出/被杀时的通知（内核用它清空 body 表）。
   *
   * 回调在 socket 关闭后调用，不应抛异常；会话本身不因回调失败而改变状态。
   */
  readonly onExit?: (error: SolidKernelError) => void
}

/** sidecar 响应（已确认是 JSON 对象；字段仍按行各自解析）。 */
export type GeomModelResponse = Record<string, unknown>

interface PendingRequest {
  readonly resolve: (value: GeomModelResponse) => void
  readonly reject: (error: SolidKernelError) => void
  readonly timer: NodeJS.Timeout
  /** 该在途请求的 op：错误码翻译需要区分 `brep.*` 的 `unsupported-kind`。 */
  readonly op: unknown
}

/**
 * sidecar 错误码 → 契约错误码。
 *
 * `unsupported-kind` 对普通的 create 类 op 映射到 `solid-invalid-parameter`
 * （"这个 kind 不能建"就是参数被拒），但 `brep.*` 的 `unsupported-kind` 是
 * "后端不实现这个语义"（例如 `brep.apply` 的 `section`：bio 要"两实体交线"，
 * geom 只有"实体 × 平面 → 截面面片"）——那是能力缺失，按
 * `solid-kernel-unavailable`（503）透出，不伪装成参数错误。报文里保留 sidecar
 * 的解释（见 `#handleLine` 的 `geom-sidecar:` 前缀）。
 *
 * 快照还原的两个错误码（`unsupported-codec` / `invalid-payload`）都映射
 * `solid-import-failed`（422），与 `bio-solid` 的 `brepCodecError` 同族。
 */
function mapSidecarErrorCode(
  code: unknown,
  op: unknown,
): { readonly code: SolidErrorCode; readonly field?: string } {
  const brepOp = typeof op === 'string' && op.startsWith('brep.')
  switch (code) {
    case 'body-not-found':
      return { code: 'solid-body-not-found', field: 'bodyId' }
    // 曲线/曲面/形状与 body 共用契约的 `solid-body-not-found`（bio-solid 没有
    // 为扩展对象另立错误码），由 field 指明调用方该检查哪个 id 字段。
    case 'curve-not-found':
      return { code: 'solid-body-not-found', field: 'curveId' }
    case 'surface-not-found':
      return { code: 'solid-body-not-found', field: 'surfaceId' }
    case 'shape-not-found':
      return { code: 'solid-body-not-found', field: 'shapeId' }
    case 'brep-not-found':
      return { code: 'solid-body-not-found', field: 'brepId' }
    case 'unsupported-codec':
      return { code: 'solid-import-failed', field: 'codec' }
    case 'invalid-payload':
      return { code: 'solid-import-failed', field: 'data' }
    case 'invalid-parameter':
      return { code: 'solid-invalid-parameter' }
    case 'operation-failed':
      return { code: 'solid-operation-failed' }
    case 'unsupported-kind':
      return brepOp
        ? { code: 'solid-kernel-unavailable' }
        : { code: 'solid-invalid-parameter', field: 'kind' }
    default:
      return { code: 'solid-operation-failed' }
  }
}

function asRecord(value: unknown): GeomModelResponse | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  return value as GeomModelResponse
}

/**
 * `geom-sidecar --model` 常驻会话。
 *
 * 构造不 spawn；第一次 `request` 才启动（与 wasm/native 的懒启动一致）。
 */
export class GeomModelSession {
  readonly #options: GeomModelSessionOptions
  readonly #timeoutMs: number
  readonly #startupTimeoutMs: number
  readonly #maxLineChars: number
  readonly #useFrame: boolean
  readonly #frameDecoder = new FrameStreamDecoder()
  #child: ChildProcessWithoutNullStreams | null = null
  #pending: PendingRequest | null = null
  #tail: Promise<void> = Promise.resolve()
  #buffer = ''
  #stderr = ''
  #closed = false
  #closing = false
  #bin: GeomSidecarResolution | null = null
  #lastExitCode: number | null = null
  #loadMs = 0
  #spawnFailure: SolidKernelError | null = null
  #version: string | null = null

  constructor(options: GeomModelSessionOptions = {}) {
    this.#options = options
    this.#timeoutMs =
      typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
        ? options.timeoutMs
        : SOLID_DEFAULT_TIMEOUT_MS
    this.#startupTimeoutMs =
      typeof options.startupTimeoutMs === 'number' &&
      Number.isFinite(options.startupTimeoutMs) &&
      options.startupTimeoutMs > 0
        ? options.startupTimeoutMs
        : DEFAULT_STARTUP_TIMEOUT_MS
    this.#maxLineChars =
      typeof options.maxLineChars === 'number' &&
      Number.isFinite(options.maxLineChars) &&
      options.maxLineChars > 0
        ? options.maxLineChars
        : DEFAULT_MAX_LINE_CHARS
    this.#useFrame =
      options.framing === 'frame' ||
      (Array.isArray(options.args) && options.args.includes('--frame'))
  }

  /** 当前会话进程 pid（未启动时 undefined）。 */
  get pid(): number | undefined {
    return this.#child?.pid
  }

  /** 是否已有存活进程（不含"已关闭但进程尚未退出"的窗口）。 */
  get started(): boolean {
    return this.#child !== null
  }

  /** 是否已 close（终态，之后所有 request 都报不可用）。 */
  get closed(): boolean {
    return this.#closed
  }

  /** 最近一次 sidecar 进程的退出码（未退出/未启动为 null）。 */
  get lastExitCode(): number | null {
    return this.#lastExitCode
  }

  /** 最近一次 spawn 的耗时（毫秒）。 */
  get loadMs(): number {
    return this.#loadMs
  }

  /** 最近一次 `status` 报的 sidecar 版本（未 status 前 null）。 */
  get version(): string | null {
    return this.#version
  }

  /** 实际使用的二进制路径（未发现前 undefined）。 */
  get binPath(): string | undefined {
    return this.#bin?.binPath
  }

  /** 发现来源（`env` / `repo-build` / …；未发现前 undefined）。 */
  get binSource(): GeomSidecarResolution['source'] {
    return this.#bin?.source
  }

  /**
   * 发一条 NDJSON 请求并等它对位的那一行响应。
   *
   * 串行：并发调用按提交顺序排队；单条超时会杀掉进程并以 `solid-timeout`
   * 拒绝，队列里的后续请求会重新 spawn（body 表已随进程丢失）。
   */
  async request(fields: Record<string, unknown>): Promise<GeomModelResponse> {
    if (this.#closed || this.#closing) {
      throw solidError('solid-kernel-unavailable', 'geom 内核已关闭；请创建新的内核实例。')
    }
    if (this.#spawnFailure !== null) throw this.#spawnFailure
    const run = this.#tail.then(() => this.#send(fields))
    this.#tail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /** 关闭会话：发 `close`（best-effort）→ stdin EOF → 宽限 → SIGKILL。 */
  async close(): Promise<void> {
    if (this.#closed || this.#closing) return
    this.#closing = true
    // 等在途/排队的请求落定（排队中的请求会看到 closing 并立即失败，在途请求按原超时结束）。
    await this.#tail.catch(() => undefined)
    this.#closed = true
    const child = this.#child
    this.#child = null
    if (child === null) return
    try {
      child.stdin.write(
        this.#useFrame
          ? encodeRequestFrame({ op: 'close' })
          : `${JSON.stringify({ op: 'close' })}\n`,
      )
      child.stdin.end()
    } catch {
      // 进程已经退出：按已关闭处理。
    }
    await this.#waitForExit(child, 1_000)
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGKILL')
      } catch {
        // 已退出。
      }
      await this.#waitForExit(child, 1_000)
    }
    this.#lastExitCode = child.exitCode
  }

  /* ─────────────────────────── 内部 ─────────────────────────── */

  async #send(fields: Record<string, unknown>): Promise<GeomModelResponse> {
    if (this.#closed || this.#closing) {
      throw solidError('solid-kernel-unavailable', 'geom 内核已关闭；请创建新的内核实例。')
    }
    const child = await this.#ensureChild()
    return new Promise<GeomModelResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.#pending === null) return
        this.#pending = null
        this.#abandon(child, 'solid-timeout', `geom-sidecar 请求超时（>${this.#timeoutMs} ms）。`)
        reject(
          solidError(
            'solid-timeout',
            `geom-sidecar 请求超时（>${this.#timeoutMs} ms）；进程已终止，body 表随之丢失，请重试。`,
          ),
        )
      }, this.#timeoutMs)
      this.#pending = { resolve, reject, timer, op: fields['op'] }
      try {
        child.stdin.write(
          this.#useFrame
            ? encodeRequestFrame(fields)
            : `${JSON.stringify(fields)}\n`,
        )
      } catch (error) {
        this.#clearPending()
        reject(
          solidError(
            'solid-kernel-crashed',
            `写入 geom-sidecar 失败：${messageOf(error)}`,
          ),
        )
      }
    })
  }

  async #ensureChild(): Promise<ChildProcessWithoutNullStreams> {
    if (this.#closed) {
      throw solidError('solid-kernel-unavailable', 'geom 内核已关闭；请创建新的内核实例。')
    }
    if (this.#child !== null) {
      if (this.#child.exitCode === null && this.#child.signalCode === null) return this.#child
      this.#child = null
    }
    const bin = this.#resolveBin()
    if (bin.binPath === undefined) {
      throw solidError(
        'solid-kernel-unavailable',
        bin.reason ?? '找不到可用的 geom-sidecar（GEOM_SIDECAR_BIN 或构建产物）',
      )
    }
    const startedAt = Date.now()
    const args = [
      ...(this.#options.args ?? (this.#useFrame ? ['--model', '--frame'] : ['--model'])),
    ]
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn(bin.binPath, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (error) {
      throw solidError(
        'solid-kernel-unavailable',
        `无法启动 geom-sidecar（${bin.binPath}）：${messageOf(error)}`,
      )
    }
    this.#attach(child)
    try {
      await this.#waitForSpawn(child)
    } catch (error) {
      if (this.#child === child) this.#child = null
      try {
        child.kill('SIGKILL')
      } catch {
        // 已退出。
      }
      throw error
    }
    this.#child = child
    this.#loadMs = Date.now() - startedAt
    // spawn 事件之后、赋值之前进程可能已经退出（旧构建/坏参数）：此时不能再
    // 把请求写进死进程（只会得到一个静默 EPIPE + 等满超时）。
    if (child.exitCode !== null || child.signalCode !== null) {
      this.#child = null
      throw solidError(
        'solid-kernel-crashed',
        `geom-sidecar 启动后立即退出（退出码 ${String(child.exitCode)}）` +
          (this.#stderr.trim() === '' ? '' : `：${this.#stderr.trim().slice(0, 400)}`),
      )
    }
    return child
  }

  #resolveBin(): GeomSidecarResolution {
    if (this.#bin !== null) return this.#bin
    const explicit = this.#options.binPath?.trim() ?? ''
    if (explicit !== '') {
      // 显式路径不做存在性回退：调用方指定了哪个二进制就跑哪个（与
      // `GEOM_SIDECAR_BIN` 的"显式配置不静默回退"同一口径）。
      this.#bin = { ok: true, binPath: resolve(explicit), source: 'env', attempts: [] }
      return this.#bin
    }
    const discovery = this.#options.discovery ?? {}
    const envValue =
      this.#options.env === undefined
        ? discovery.envValue
        : (this.#options.env[GEOM_SIDECAR_BIN_ENV] ?? '')
    const spec: GeomSidecarCandidateSpec = {
      ...discovery,
      ...(envValue === undefined ? {} : { envValue }),
    }
    this.#bin = resolveGeomSidecarBin(spec)
    return this.#bin
  }

  #attach(child: ChildProcessWithoutNullStreams): void {
    this.#frameDecoder.reset()
    this.#buffer = ''
    if (this.#useFrame) {
      child.stdout.on('data', (chunk: Buffer) => {
        if (this.#child !== child) return
        let frames
        try {
          frames = this.#frameDecoder.push(chunk)
        } catch (error) {
          this.#protocolFailure(child, 'solid-kernel-crashed', messageOf(error))
          return
        }
        for (const frame of frames) {
          this.#handleResponse(child, frame.meta)
          if (this.#child !== child) return
        }
      })
    } else {
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        if (this.#child !== child) return
        this.#buffer += chunk
        if (this.#buffer.length > this.#maxLineChars && !this.#buffer.includes('\n')) {
          this.#protocolFailure(
            child,
            'solid-memory-limit',
            `geom-sidecar 输出单行超过 ${this.#maxLineChars} 字符上限。`,
          )
          return
        }
        let newline = this.#buffer.indexOf('\n')
        while (newline >= 0) {
          const line = this.#buffer.slice(0, newline).trim()
          this.#buffer = this.#buffer.slice(newline + 1)
          if (line !== '') this.#handleLine(child, line)
          if (this.#child !== child) return
          newline = this.#buffer.indexOf('\n')
        }
      })
    }
    // sidecar 先退出时写 stdin 会 EPIPE；交给 exit 事件统一收尾，这里只吸收错误。
    child.stdin.on('error', () => undefined)
    child.stderr.on('data', (chunk: string) => {
      if (this.#stderr.length < MAX_STDERR_BYTES) this.#stderr += chunk
    })
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (this.#child !== child) return
      this.#child = null
      const failure =
        error.code === 'ENOENT'
          ? solidError(
              'solid-kernel-unavailable',
              `找不到 geom-sidecar：${this.#bin?.binPath ?? '未知路径'}（GEOM_SIDECAR_BIN 或构建产物）`,
            )
          : solidError(
              'solid-kernel-crashed',
              `geom-sidecar 进程错误：${error.message}`,
            )
      this.#failPending(failure)
      this.#notifyExit(failure)
    })
    // 用 `close` 而不是 `exit`：`exit` 可能先于 stdio 刷新触发，旧构建的
    // "未知参数：--model" 会还没读到就按普通崩溃处理。
    child.on('close', (code) => {
      this.#lastExitCode = code
      if (this.#child !== child) return
      this.#child = null
      this.#buffer = ''
      const detail = this.#stderr.trim()
      // 旧构建不认识 --model：这是"装的二进制不对"（503），不是计算崩溃。
      // `--frame`（BIOF 帧传输，ADR-0063 阶段二）是**独立能力**：二进制可能
      // 支持 --model 但不支持 --frame（例如 geom-rs main 当前就没有实现）。
      // 两种情况都给 503，但诊断必须分开——否则用户会去重建一个"新"二进制，
      // 重建完仍然不支持 --frame。
      const frameMissing = detail.includes('--frame')
      const incompatible = !frameMissing && detail.includes('--model')
      const failure = frameMissing
        ? solidError(
            'solid-kernel-unavailable',
            `geom-sidecar ${this.#bin?.binPath ?? ''} 不支持 --frame（BIOF 帧传输）：` +
              '改用 framing: \'ndjson\'，或升级到实现了 --frame 的 geom-sidecar。',
          )
        : incompatible
        ? solidError(
            'solid-kernel-unavailable',
            `geom-sidecar ${this.#bin?.binPath ?? ''} 不支持 --model（旧构建）：` +
              '请重建 geom-sidecar（cargo build -p geom-sidecar），' +
              '或用 GEOM_SIDECAR_BIN 指向已构建的新二进制。',
          )
        : solidError(
            'solid-kernel-crashed',
            `geom-sidecar 意外退出（退出码 ${String(code)}）${detail === '' ? '' : `：${detail.slice(0, 400)}`}`,
          )
      this.#failPending(failure)
      this.#notifyExit(failure)
    })
  }

  #handleLine(child: ChildProcessWithoutNullStreams, line: string): void {
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      this.#protocolFailure(child, 'solid-kernel-crashed', 'geom-sidecar 输出不是合法 JSON。')
      return
    }
    const response = asRecord(value)
    if (response === undefined) {
      this.#protocolFailure(child, 'solid-kernel-crashed', 'geom-sidecar 输出不是 JSON 对象。')
      return
    }
    this.#handleResponse(child, response)
  }

  #handleResponse(child: ChildProcessWithoutNullStreams, response: GeomModelResponse): void {
    if (response['ok'] === true) {
      if (typeof response['version'] === 'string' && response['op'] === 'status') {
        this.#version = response['version']
      }
      this.#resolvePending(response)
      return
    }
    if (response['ok'] === false) {
      const mapped = mapSidecarErrorCode(response['code'], this.#pending?.op)
      const text = typeof response['message'] === 'string' ? response['message'] : 'geom-sidecar 操作失败'
      this.#rejectPending(
        solidError(
          mapped.code,
          `geom-sidecar: ${text}`,
          ...(mapped.field === undefined ? [] : ([mapped.field] as const)),
        ),
      )
      return
    }
    // 没有布尔 ok：协议不可信，杀进程（否则无法判断这条响应属于谁）。
    this.#protocolFailure(child, 'solid-kernel-crashed', 'geom-sidecar 响应缺少布尔字段 ok。')
  }

  #resolvePending(response: GeomModelResponse): void {
    const pending = this.#pending
    if (pending === null) {
      // 没有在途请求却收到成功响应：说明协议对位已乱，按协议错误处理。
      const child = this.#child
      if (child !== null) {
        this.#protocolFailure(child, 'solid-kernel-crashed', 'geom-sidecar 收到没有对应请求的响应。')
      }
      return
    }
    this.#pending = null
    clearTimeout(pending.timer)
    pending.resolve(response)
  }

  #rejectPending(error: SolidKernelError): void {
    const pending = this.#pending
    if (pending === null) return
    this.#pending = null
    clearTimeout(pending.timer)
    pending.reject(error)
  }

  #clearPending(): void {
    const pending = this.#pending
    if (pending === null) return
    this.#pending = null
    clearTimeout(pending.timer)
  }

  #failPending(error: SolidKernelError): void {
    const pending = this.#pending
    if (pending === null) return
    this.#pending = null
    clearTimeout(pending.timer)
    pending.reject(error)
  }

  #protocolFailure(
    child: ChildProcessWithoutNullStreams,
    code: SolidErrorCode,
    message: string,
  ): void {
    const error = solidError(code, message)
    this.#failPending(error)
    this.#abandon(child, code, message)
  }

  /** 丢弃当前进程（杀掉并从会话解绑），不再等待它的响应。 */
  #abandon(child: ChildProcessWithoutNullStreams, code: SolidErrorCode, message: string): void {
    if (this.#child === child) this.#child = null
    this.#clearPending()
    try {
      child.kill('SIGKILL')
    } catch {
      // 已退出。
    }
    this.#notifyExit(solidError(code, message))
  }

  #notifyExit(error: SolidKernelError): void {
    try {
      this.#options.onExit?.(error)
    } catch {
      // 回调不是内核状态的一部分：它的异常不能把会话再弄坏一次。
    }
  }

  #waitForSpawn(child: ChildProcessWithoutNullStreams): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false
      const cleanup = (): void => {
        child.removeListener('spawn', onSpawn)
        child.removeListener('error', onError)
        child.removeListener('close', onExit)
        clearTimeout(timer)
      }
      const onSpawn = (): void => {
        if (settled) return
        settled = true
        cleanup()
        resolve()
      }
      const onError = (error: NodeJS.ErrnoException): void => {
        if (settled) return
        settled = true
        cleanup()
        reject(
          error.code === 'ENOENT'
            ? solidError(
                'solid-kernel-unavailable',
                `找不到 geom-sidecar：${this.#bin?.binPath ?? '未知路径'}（GEOM_SIDECAR_BIN 或构建产物）`,
              )
            : solidError('solid-kernel-crashed', `geom-sidecar 启动失败：${error.message}`),
        )
      }
      const onExit = (code: number | null): void => {
        if (settled) return
        settled = true
        cleanup()
        const stderr = this.#stderr.trim()
        // 旧构建没有 --model：这是"装的二进制不对"，不是计算崩溃——报 503 并
        // 直接给出重建/改路径的指引，避免部署方按"内核坏了"排查。
        if (stderr.includes('--model')) {
          reject(
            solidError(
              'solid-kernel-unavailable',
              `geom-sidecar ${this.#bin?.binPath ?? ''} 不支持 --model（旧构建）：` +
                '请重建 geom-sidecar（cargo build -p geom-sidecar），' +
                '或用 GEOM_SIDECAR_BIN 指向已构建的新二进制。',
            ),
          )
          return
        }
        reject(
          solidError(
            'solid-kernel-crashed',
            `geom-sidecar 启动后立即退出（退出码 ${String(code)}）${stderr === '' ? '' : `：${stderr.slice(0, 400)}`}`,
          ),
        )
      }
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        cleanup()
        reject(
          solidError(
            'solid-timeout',
            `geom-sidecar 启动超时（>${this.#startupTimeoutMs} ms）。`,
          ),
        )
      }, this.#startupTimeoutMs)
      child.once('spawn', onSpawn)
      child.once('error', onError)
      child.once('close', onExit)
    })
  }

  #waitForExit(child: ChildProcessWithoutNullStreams, timeoutMs: number): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
    return new Promise<void>((resolve) => {
      let settled = false
      const done = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        child.removeListener('exit', done)
        resolve()
      }
      const timer = setTimeout(done, timeoutMs)
      child.once('exit', done)
    })
  }
}
