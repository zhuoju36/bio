/**
 * 原生 `femrs --sidecar` **协议 v2** 客户端（与 v1 `sidecar-client.ts` 分开）。
 *
 * 会话流程：
 *  - 启动子进程，**客户端先发 `hello`**，等 `ready`（协议版本必须为 2，带能力声明）；
 *  - 模型：`model.begin` → 多个 `model.extend` → `model.commit`；
 *  - 求解：`solve` → `result.open`；结果列用 `result.read` 分块拉取并解码；
 *  - 释放：`result.release` / `model.release`；关闭：`shutdown` → `bye`。
 *
 * 服务端按收到顺序串行处理命令；本客户端不做并发多路复用。请求带 `id` 仅用于
 * 日志与错误关联。
 */

import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { Interface } from 'node:readline'

import { FemrsBackendError } from './backend.ts'
import {
  FEMRS_SIDECAR_V2_CLIENT_NAME,
  FEMRS_SIDECAR_V2_PROTOCOL_VERSION,
  FemrsSidecarV2ProtocolError,
  decodeFemrsV2ColumnData,
  parseFemrsV2Data,
  parseFemrsV2Error,
  parseFemrsV2Ready,
  parseFemrsV2ResultOpen,
} from './sidecar-v2-protocol.ts'
import type {
  FemrsV2Column,
  FemrsV2Ready,
  FemrsV2ResultOpen,
  FemrsV2WireOp,
} from './sidecar-v2-protocol.ts'

type JsonRecord = Record<string, unknown>

export interface FemrsSidecarV2ClientOptions {
  readonly binaryPath: string
  /**
   * 传给可执行文件的启动参数；默认 `['--sidecar-v2']`（严格 v2，不依赖
   * `--sidecar` 的 500ms 双协议探测窗口；单测可覆盖为 `['-e', script]`）。
   */
  readonly args?: readonly string[]
  readonly clientId?: string
  readonly handshakeTimeoutMs?: number
  readonly requestTimeoutMs?: number
  /** 单条 `model.extend` 最多带多少个 op（缺省用握手 `limits.maxOpsPerChunk`）。 */
  readonly maxOpsPerChunk?: number
  /** 单次 `result.read` 最多取多少个值（缺省用握手 `limits.maxResultValuesPerRead`）。 */
  readonly maxResultValuesPerRead?: number
}

interface PendingCall {
  readonly resolve: (value: JsonRecord) => void
  readonly reject: (reason: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

interface HandshakeWaiter {
  readonly resolve: (value: FemrsV2Ready) => void
  readonly reject: (reason: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asError(error: unknown): Error {
  if (error instanceof Error) return error
  return new FemrsSidecarV2ProtocolError('sidecar-protocol-invalid', messageOf(error))
}

export class FemrsSidecarV2Client {
  readonly #options: FemrsSidecarV2ClientOptions
  readonly #binaryPath: string
  readonly #args: readonly string[]
  readonly #handshakeTimeoutMs: number
  readonly #requestTimeoutMs: number

  #child: ChildProcessWithoutNullStreams | null = null
  #reader: Interface | null = null
  #ready: FemrsV2Ready | null = null
  #startPromise: Promise<FemrsV2Ready> | null = null
  #shutdownPromise: Promise<void> | null = null
  #handshakeWaiter: HandshakeWaiter | null = null
  #stderrTail = ''
  #nextId = 1
  #disposed = false
  readonly #pending = new Map<string, PendingCall>()

  constructor(options: FemrsSidecarV2ClientOptions) {
    this.#options = options
    this.#binaryPath = options.binaryPath
    this.#args = options.args ?? ['--sidecar-v2']
    this.#handshakeTimeoutMs = options.handshakeTimeoutMs ?? 5_000
    this.#requestTimeoutMs = options.requestTimeoutMs ?? 120_000
  }

  get isRunning(): boolean {
    return this.#child !== null && this.#child.exitCode === null && !this.#child.killed
  }

  get lastHandshake(): FemrsV2Ready | null {
    return this.#ready
  }

  get maxOpsPerChunk(): number {
    return (
      this.#options.maxOpsPerChunk ??
      this.#ready?.capabilities.limits?.maxOpsPerChunk ??
      10_000
    )
  }

  get maxResultValuesPerRead(): number {
    return (
      this.#options.maxResultValuesPerRead ??
      this.#ready?.capabilities.limits?.maxResultValuesPerRead ??
      1_048_576
    )
  }

  /** 启动进程并完成 v2 握手（幂等；失败会结束子进程并允许下次重试）。 */
  async ensureStarted(): Promise<FemrsV2Ready> {
    if (this.#disposed) {
      throw new FemrsBackendError('sidecar-crashed', 'femrs sidecar 客户端已关闭。')
    }
    if (this.#ready !== null && this.isRunning) return this.#ready
    if (this.#startPromise !== null) return this.#startPromise
    this.#startPromise = this.#start()
    try {
      return await this.#startPromise
    } finally {
      this.#startPromise = null
    }
  }

  async #start(): Promise<FemrsV2Ready> {
    const child = spawn(this.#binaryPath, [...this.#args], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.#child = child
    this.#ready = null
    this.#stderrTail = ''

    child.stderr.on('data', (chunk: Buffer) => {
      this.#stderrTail = (this.#stderrTail + chunk.toString('utf8')).slice(-2048)
    })

    child.on('error', (error) => {
      this.#fail(new FemrsBackendError('sidecar-start-failed', `femrs sidecar 启动失败：${messageOf(error)}`))
    })

    child.on('exit', (code, signal) => {
      const tail = this.#stderrTail.trim()
      this.#fail(
        new FemrsBackendError(
          'sidecar-crashed',
          `femrs sidecar 意外退出（code=${String(code)}, signal=${String(signal)}）` +
            (tail ? `: ${tail}` : ''),
        ),
      )
    })

    this.#reader = createInterface({ input: child.stdout })
    this.#reader.on('line', (line) => {
      const trimmed = line.trim()
      if (trimmed !== '') this.#handleLine(trimmed)
    })

    const handshake = new Promise<FemrsV2Ready>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#handshakeWaiter = null
        reject(
          new FemrsBackendError(
            'sidecar-start-failed',
            `femrs sidecar v2 握手超时（${this.#handshakeTimeoutMs} ms）：客户端先发 hello 后等待 ready。` +
              '旧 v1 服务端不会按 v2 握手响应；v2 协议要求客户端与服务端一起升级。',
          ),
        )
      }, this.#handshakeTimeoutMs)
      this.#handshakeWaiter = { resolve, reject, timer }
    })

    // 客户端先行：先发 hello，服务端再回 ready。
    child.stdin.write(
      `${JSON.stringify({
        type: 'hello',
        protocolVersion: FEMRS_SIDECAR_V2_PROTOCOL_VERSION,
        client: this.#options.clientId ?? FEMRS_SIDECAR_V2_CLIENT_NAME,
      })}\n`,
      'utf8',
    )

    try {
      const ready = await handshake
      this.#ready = ready
      return ready
    } catch (error) {
      await this.#terminate()
      throw error
    }
  }

  #handleLine(line: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      this.#fail(
        new FemrsSidecarV2ProtocolError(
          'sidecar-protocol-invalid',
          `femrs sidecar 输出不是合法 JSON：${line.slice(0, 200)}`,
        ),
      )
      return
    }
    if (!isRecord(parsed)) {
      this.#fail(
        new FemrsSidecarV2ProtocolError('sidecar-protocol-invalid', 'femrs sidecar 帧必须是 JSON 对象。'),
      )
      return
    }

    if (this.#handshakeWaiter !== null) {
      const waiter = this.#handshakeWaiter
      if (parsed['type'] === 'ready') {
        this.#handshakeWaiter = null
        clearTimeout(waiter.timer)
        try {
          waiter.resolve(parseFemrsV2Ready(parsed))
        } catch (error) {
          waiter.reject(asError(error))
        }
        return
      }
      if (parsed['type'] === 'error') {
        this.#handshakeWaiter = null
        clearTimeout(waiter.timer)
        try {
          waiter.reject(parseFemrsV2Error(parsed))
        } catch (error) {
          waiter.reject(asError(error))
        }
        return
      }
      this.#handshakeWaiter = null
      clearTimeout(waiter.timer)
      waiter.reject(
        new FemrsSidecarV2ProtocolError(
          'sidecar-protocol-invalid',
          `等待 ready 时收到未知帧 type=${String(parsed['type'])}。`,
        ),
      )
      return
    }

    const id = parsed['id']
    if (typeof id === 'string' && this.#pending.has(id)) {
      const call = this.#pending.get(id)!
      this.#pending.delete(id)
      clearTimeout(call.timer)
      if (parsed['type'] === 'error') {
        try {
          call.reject(parseFemrsV2Error(parsed))
        } catch (error) {
          call.reject(asError(error))
        }
      } else {
        call.resolve(parsed)
      }
      return
    }

    if (parsed['type'] === 'error') {
      // 无 id（或 id 不匹配）的错误帧：服务端已无法把错误关联到请求。
      // 按协议错误处理并结束会话，避免半截状态被继续使用。
      let remote: Error
      try {
        remote = parseFemrsV2Error(parsed)
      } catch (error) {
        remote = error instanceof Error ? error : new Error(String(error))
      }
      this.#fail(remote)
      return
    }
    if (parsed['type'] === 'bye') return
    // 未知的异步帧：协议不允许推送式流，视为协议错误。
    this.#fail(
      new FemrsSidecarV2ProtocolError(
        'sidecar-protocol-invalid',
        `收到无法关联的帧 type=${String(parsed['type'])}。`,
      ),
    )
  }

  /** 结束当前会话并拒绝所有在途请求。 */
  #fail(error: Error): void {
    const handshake = this.#handshakeWaiter
    if (handshake !== null) {
      this.#handshakeWaiter = null
      clearTimeout(handshake.timer)
      handshake.reject(error)
    }
    for (const [id, call] of this.#pending) {
      this.#pending.delete(id)
      clearTimeout(call.timer)
      call.reject(error)
    }
    this.#ready = null
    this.#reader?.close()
    this.#reader = null
    const child = this.#child
    this.#child = null
    if (child !== null) {
      try {
        child.stdin.end()
      } catch {
        // ignore
      }
      if (!child.killed) {
        try {
          child.kill()
        } catch {
          // ignore
        }
      }
    }
  }

  async #terminate(): Promise<void> {
    const child = this.#child
    this.#fail(new FemrsBackendError('sidecar-crashed', 'femrs sidecar 会话已结束。'))
    if (child === null || child.exitCode !== null) return
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          // ignore
        }
        resolve()
      }, 1_000)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }

  async #request(payload: JsonRecord, timeoutMs = this.#requestTimeoutMs): Promise<JsonRecord> {
    await this.ensureStarted()
    const child = this.#child
    if (child === null || child.exitCode !== null || child.killed) {
      throw new FemrsBackendError('sidecar-crashed', 'femrs sidecar 进程未运行。')
    }
    const id = `req-${this.#nextId++}`
    const line = `${JSON.stringify({ ...payload, id })}\n`
    return new Promise<JsonRecord>((resolveCall, rejectCall) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        rejectCall(
          new FemrsBackendError('sidecar-timeout', `femrs sidecar 请求超时（${timeoutMs} ms，id=${id}）。`),
        )
      }, timeoutMs)
      this.#pending.set(id, { resolve: resolveCall, reject: rejectCall, timer })
      child.stdin.write(line, 'utf8', (error) => {
        if (error) {
          this.#pending.delete(id)
          clearTimeout(timer)
          rejectCall(error)
        }
      })
    })
  }

  #expect(frame: JsonRecord, type: string): JsonRecord {
    if (frame['type'] !== type) {
      throw new FemrsSidecarV2ProtocolError(
        'sidecar-protocol-invalid',
        `期望 ${type} 帧，实际 type=${String(frame['type'])}。`,
      )
    }
    return frame
  }

  /**
   * 申请一个构建中的模型（`model.begin`），返回 `modelId`。
   *
   * `program:"staged"` 用于施工阶段 / 非线性续算链；缺省 `"model"`。
   */
  async beginModel(
    ndf: number,
    options: { readonly program?: 'model' | 'staged' } = {},
  ): Promise<string> {
    const frame = this.#expect(
      await this.#request({
        type: 'model.begin',
        ndf,
        ...(options.program === undefined ? {} : { program: options.program }),
      }),
      'model',
    )
    const modelId = frame['modelId']
    if (typeof modelId !== 'string' || modelId.length === 0) {
      throw new FemrsSidecarV2ProtocolError('sidecar-protocol-invalid', 'model.begin 没有返回 modelId。')
    }
    return modelId
  }

  /** 追加一段模型操作（`model.extend`）；`index` 从 0 严格递增。 */
  async extendModel(
    modelId: string,
    index: number,
    ops: readonly FemrsV2WireOp[],
  ): Promise<number> {
    const frame = this.#expect(
      await this.#request({
        type: 'model.extend',
        modelId,
        index,
        ops,
      }),
      'model.ack',
    )
    if (frame['modelId'] !== modelId || frame['index'] !== index) {
      throw new FemrsSidecarV2ProtocolError(
        'sidecar-protocol-invalid',
        `model.extend 应答与请求不一致（modelId=${String(frame['modelId'])}, index=${String(frame['index'])}）。`,
      )
    }
    const applied = frame['applied']
    return typeof applied === 'number' && Number.isFinite(applied) ? applied : ops.length
  }

  async commitModel(modelId: string): Promise<void> {
    const frame = this.#expect(
      await this.#request({ type: 'model.commit', modelId }),
      'model.committed',
    )
    if (frame['modelId'] !== modelId) {
      throw new FemrsSidecarV2ProtocolError(
        'sidecar-protocol-invalid',
        `model.commit 应答的 modelId=${String(frame['modelId'])} 与请求不符。`,
      )
    }
  }

  async releaseModel(modelId: string): Promise<void> {
    const frame = this.#expect(
      await this.#request({ type: 'model.release', modelId }),
      'model.released',
    )
    if (frame['modelId'] !== modelId) {
      throw new FemrsSidecarV2ProtocolError(
        'sidecar-protocol-invalid',
        `model.release 应答的 modelId=${String(frame['modelId'])} 与请求不符。`,
      )
    }
  }

  /** 求解并返回结果句柄 / 列清单。 */
  async solve(request: {
    readonly modelId: string
    readonly analysis: string
    readonly options: Readonly<Record<string, unknown>>
  }): Promise<FemrsV2ResultOpen> {
    const frame = await this.#request({
      type: 'solve',
      modelId: request.modelId,
      analysis: request.analysis,
      options: request.options,
    })
    return parseFemrsV2ResultOpen(frame)
  }

  /** 派生查询（`query`），返回同形的 `result.open`。 */
  async query(request: {
    readonly modelId: string
    readonly fromResultId: string
    readonly kind: 'solid-stresses' | 'tension-membrane' | 'catenary' | 'catenary-shape'
    readonly args?: Readonly<Record<string, unknown>>
  }): Promise<FemrsV2ResultOpen> {
    const frame = await this.#request({
      type: 'query',
      modelId: request.modelId,
      fromResultId: request.fromResultId,
      kind: request.kind,
      ...(request.args === undefined ? {} : { args: request.args }),
    })
    return parseFemrsV2ResultOpen(frame)
  }

  /** 拉取并重组一列（按 `maxResultValuesPerRead` 分块）。 */
  async readColumn(resultId: string, column: FemrsV2Column): Promise<Float64Array | Uint32Array> {
    const total = column.length
    if (column.dtype === 'f64') {
      const output = new Float64Array(total)
      let offset = 0
      while (offset < total) {
        const count = Math.min(this.maxResultValuesPerRead, total - offset)
        const values = await this.#readChunk(resultId, column, offset, count)
        output.set(values as Float64Array, offset)
        offset += count
      }
      return output
    }
    const output = new Uint32Array(total)
    let offset = 0
    while (offset < total) {
      const count = Math.min(this.maxResultValuesPerRead, total - offset)
      const values = await this.#readChunk(resultId, column, offset, count)
      output.set(values as Uint32Array, offset)
      offset += count
    }
    return output
  }

  async #readChunk(
    resultId: string,
    column: FemrsV2Column,
    offset: number,
    count: number,
  ): Promise<Float64Array | Uint32Array> {
    const frame = parseFemrsV2Data(
      await this.#request({
        type: 'result.read',
        resultId,
        column: column.name,
        offset,
        count,
      }),
    )
    if (
      frame.resultId !== resultId ||
      frame.column !== column.name ||
      frame.offset !== offset ||
      frame.count !== count
    ) {
      throw new FemrsSidecarV2ProtocolError(
        'sidecar-protocol-invalid',
        `result.read 应答与请求不一致（resultId=${frame.resultId}, column=${frame.column}, ` +
          `offset=${frame.offset}, count=${frame.count}）。`,
      )
    }
    return decodeFemrsV2ColumnData(frame, column.dtype)
  }

  async releaseResult(resultId: string): Promise<void> {
    const frame = this.#expect(
      await this.#request({ type: 'result.release', resultId }),
      'result.released',
    )
    if (frame['resultId'] !== resultId) {
      throw new FemrsSidecarV2ProtocolError(
        'sidecar-protocol-invalid',
        `result.release 应答的 resultId=${String(frame['resultId'])} 与请求不符。`,
      )
    }
  }

  /** 优雅关闭：先发 `shutdown`，等 `bye`（超时则终止进程）。 */
  async shutdown(): Promise<void> {
    if (this.#shutdownPromise !== null) return this.#shutdownPromise
    this.#shutdownPromise = (async () => {
      const child = this.#child
      if (child === null || child.exitCode !== null) {
        this.#disposed = true
        this.#fail(new FemrsBackendError('sidecar-crashed', 'femrs sidecar 已关闭。'))
        return
      }
      try {
        await this.#request({ type: 'shutdown' }, 1_000)
      } catch {
        // shutdown 失败（例如对端已崩溃）时仍然强制清理。
      }
      this.#disposed = true
      await this.#terminate()
    })()
    return this.#shutdownPromise
  }

  /** 与 `shutdown` 同义（后端接口的 `close`）。 */
  async close(): Promise<void> {
    await this.shutdown()
  }
}
