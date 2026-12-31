/**
 * 原生 `femrs --sidecar` **协议 v2** 客户端（与 v1 `sidecar-client.ts` 分开）。
 *
 * 会话流程：
 *  - 启动子进程，**客户端先发 `hello`**，等 `ready`（协议版本必须为 2，带能力声明）；
 *  - 模型：`model.begin` → 多个 `model.extend` → `model.commit`；
 *  - 求解：`solve` → `result.open`；结果列用 `result.read` 分块拉取并解码；
 *  - 释放：`result.release` / `model.release`；关闭：`shutdown` → `bye`。
 *  - 单请求超时意味着整条串行通道已不可信：废弃整个会话（杀子进程、拒绝所有
 *    在途请求），下一次请求自动拉起全新的 sidecar；旧帧不会进入新会话。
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
  parseFemrsV2BatchOpen,
  parseFemrsV2Ready,
  parseFemrsV2ResultOpen,
} from './sidecar-v2-protocol.ts'
import type {
  FemrsV2BatchOpen,
  FemrsV2Column,
  FemrsV2Ready,
  FemrsV2ResultOpen,
  FemrsV2WireOp,
} from './sidecar-v2-protocol.ts'

type JsonRecord = Record<string, unknown>

/** sidecar 单请求超时的环境变量入口（毫秒）。 */
export const FEMRS_SIDECAR_TIMEOUT_ENV = 'BIO_FEMRS_SIDECAR_TIMEOUT_MS'
/** 未配置 / 配置非法时的单请求超时（120s）。 */
const FEMRS_SIDECAR_DEFAULT_TIMEOUT_MS = 120_000
/** Node `setTimeout` 可接受的最大延迟；更大的值会被当成 1ms，等于立刻超时。 */
const MAX_TIMER_DELAY_MS = 2_147_483_647

/**
 * 解析 sidecar 单请求超时（毫秒）。
 *
 * 缺省 / 空串 / 非有限数 / 小于 1 一律回退默认值；超过 Node 计时器上限时钳到
 * 上限。必须显式处理非法值：`Number('abc')` 是 NaN，传给 `setTimeout` 会按 0ms
 * 处理，等于每个请求立刻超时，必须避免。
 */
export function parseFemrsSidecarTimeoutMs(
  raw: string | undefined,
  fallbackMs = FEMRS_SIDECAR_DEFAULT_TIMEOUT_MS,
): number {
  if (raw === undefined) return fallbackMs
  const trimmed = raw.trim()
  if (trimmed === '') return fallbackMs
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed) || parsed < 1) return fallbackMs
  return Math.min(Math.floor(parsed), MAX_TIMER_DELAY_MS)
}

function childHasExited(child: ChildProcessWithoutNullStreams): boolean {
  return child.pid === undefined || child.exitCode !== null || child.signalCode !== null
}

export interface FemrsSidecarV2ClientOptions {
  readonly binaryPath: string
  /**
   * 传给可执行文件的启动参数；默认 `['--sidecar-v2']`（严格 v2，不依赖
   * `--sidecar` 的 500ms 双协议探测窗口；单测可覆盖为 `['-e', script]`）。
   */
  readonly args?: readonly string[]
  readonly clientId?: string
  readonly handshakeTimeoutMs?: number
  /** 单请求超时（毫秒）；缺省读 `BIO_FEMRS_SIDECAR_TIMEOUT_MS`，未设 / 非法为 120s。 */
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
  /** 最近一次被废弃子进程的退出 Promise；供 `shutdown` 等待回收。 */
  #termination: Promise<void> | null = null
  readonly #pending = new Map<string, PendingCall>()

  constructor(options: FemrsSidecarV2ClientOptions) {
    this.#options = options
    this.#binaryPath = options.binaryPath
    this.#args = options.args ?? ['--sidecar-v2']
    this.#handshakeTimeoutMs = options.handshakeTimeoutMs ?? 5_000
    this.#requestTimeoutMs =
      options.requestTimeoutMs ??
      parseFemrsSidecarTimeoutMs(process.env[FEMRS_SIDECAR_TIMEOUT_ENV])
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

  get maxResults(): number {
    return this.#ready?.capabilities.limits?.maxResults ?? 16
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
      // 旧会话被废弃后它仍可能吐几帧 stderr；不能污染新会话的排障尾巴。
      if (this.#child !== child) return
      this.#stderrTail = (this.#stderrTail + chunk.toString('utf8')).slice(-2048)
    })

    child.stdin.on('error', (error) => {
      // 子进程在写入瞬间退出/OOM 会产生 EPIPE；未挂 error 监听会变成未捕获异常崩溃进程。
      if (this.#child !== child) return
      this.#fail(
        new FemrsBackendError(
          'sidecar-crashed',
          `femrs sidecar stdin 写入失败：${messageOf(error)}`,
        ),
      )
    })

    child.on('error', (error) => {
      // 已废弃的旧子进程事件不能结束当前（可能已经是新的）会话。
      if (this.#child !== child) return
      this.#fail(new FemrsBackendError('sidecar-start-failed', `femrs sidecar 启动失败：${messageOf(error)}`))
    })

    child.on('exit', (code, signal) => {
      // 超时 / 协议错误已经主动废弃了它：这次退出是预期回收，不得再 `#fail`
      // 一次去误伤之后拉起的新会话。
      if (this.#child !== child) return
      const tail = this.#stderrTail.trim()
      this.#fail(
        new FemrsBackendError(
          'sidecar-crashed',
          `femrs sidecar 意外退出（code=${String(code)}, signal=${String(signal)}）` +
            (tail ? `: ${tail}` : ''),
        ),
      )
    })

    const reader = createInterface({ input: child.stdout })
    this.#reader = reader
    reader.on('line', (line) => {
      // 旧 reader 已关闭但事件可能已排队；旧会话的迟到帧绝不能进入新会话。
      if (this.#reader !== reader) return
      const trimmed = line.trim()
      if (trimmed !== '') this.#handleLine(trimmed)
    })

    const handshake = new Promise<FemrsV2Ready>((resolve, reject) => {
      let waiter: HandshakeWaiter | undefined
      const timer = setTimeout(() => {
        // 只有仍属于本次握手的计时器才能结算；被 `#fail` / 新会话替换后忽略。
        if (this.#handshakeWaiter !== waiter) return
        this.#handshakeWaiter = null
        reject(
          new FemrsBackendError(
            'sidecar-start-failed',
            `femrs sidecar v2 握手超时（${this.#handshakeTimeoutMs} ms）：客户端先发 hello 后等待 ready。` +
              '旧 v1 服务端不会按 v2 握手响应；v2 协议要求客户端与服务端一起升级。',
          ),
        )
      }, this.#handshakeTimeoutMs)
      waiter = { resolve, reject, timer }
      this.#handshakeWaiter = waiter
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
    this.#handshakeWaiter = null
    const calls = [...this.#pending.values()]
    this.#pending.clear()
    this.#ready = null
    const reader = this.#reader
    this.#reader = null
    reader?.close()
    const child = this.#child
    this.#child = null
    if (child !== null) this.#discardChild(child)
    // 先摘掉状态再 reject：调用方在 catch 里重新发起请求时，`ensureStarted`
    // 必须看到的是"没有旧会话"，而不是仍在收尾的半截状态。
    if (handshake !== null) {
      clearTimeout(handshake.timer)
      handshake.reject(error)
    }
    for (const call of calls) {
      clearTimeout(call.timer)
      call.reject(error)
    }
  }

  /**
   * 废弃一个已从缓存摘除的子进程：先 SIGTERM，1s 后仍在则 SIGKILL。
   *
   * 不在这里等待退出：超时路径必须立刻把 `sidecar-timeout` 交给调用方，且下一次
   * `ensureStarted` 应能马上拉起新进程。需要等待回收的调用（例如 `shutdown`）
   * 通过 `#termination` 拿到退出 Promise。
   */
  #discardChild(child: ChildProcessWithoutNullStreams): void {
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
    if (childHasExited(child)) return
    const termination = new Promise<void>((resolve) => {
      let finished = false
      let forceTimer: ReturnType<typeof setTimeout> | undefined
      let giveUpTimer: ReturnType<typeof setTimeout> | undefined
      const finish = (): void => {
        if (finished) return
        finished = true
        if (forceTimer !== undefined) clearTimeout(forceTimer)
        if (giveUpTimer !== undefined) clearTimeout(giveUpTimer)
        resolve()
      }
      forceTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          // ignore
        }
        // SIGKILL 之后等不到 exit（例如事件已错过）也不能把 `close()` 永久挂住。
        giveUpTimer = setTimeout(finish, 1_000)
        giveUpTimer.unref?.()
      }, 1_000)
      forceTimer.unref?.()
      child.once('exit', finish)
    })
    // 串起来：连续重建会话时，`shutdown` 必须等到**每一个**被废弃的子进程都
    // 回收完，而不是只等到最近一个。前一个仍是未决 Promise 时不能丢。
    const previous = this.#termination
    this.#termination =
      previous === null ? termination : Promise.all([previous, termination]).then(() => undefined)
  }

  async #terminate(): Promise<void> {
    this.#fail(new FemrsBackendError('sidecar-crashed', 'femrs sidecar 会话已结束。'))
    const termination = this.#termination
    if (termination !== null) await termination
    if (this.#termination === termination) this.#termination = null
  }

  #sendOnLiveChild(
    child: ChildProcessWithoutNullStreams,
    payload: JsonRecord,
    timeoutMs: number,
  ): Promise<JsonRecord> {
    if (childHasExited(child) || child.killed) {
      return Promise.reject(new FemrsBackendError('sidecar-crashed', 'femrs sidecar 进程未运行。'))
    }
    const id = `req-${this.#nextId++}`
    const line = `${JSON.stringify({ ...payload, id })}\n`
    return new Promise<JsonRecord>((resolveCall, rejectCall) => {
      const timer = setTimeout(() => {
        // 响应或别的失败已先结算了它：计时器只是迟到，不能误杀当前会话。
        if (!this.#pending.has(id)) return
        const error = new FemrsBackendError(
          'sidecar-timeout',
          `femrs sidecar 请求超时（${timeoutMs} ms，id=${id}）。`,
        )
        // 超时只 reject 一个 Promise 是不够的：同一条 stdin/stdout 通道上还排着
        // 后续请求，旧内核仍在同步计算并会继续吐帧。整个会话在这里判死，下一次
        // `ensureStarted` 自动拉起全新子进程，旧帧不会再进入新会话。
        this.#fail(error)
      }, timeoutMs)
      this.#pending.set(id, { resolve: resolveCall, reject: rejectCall, timer })
      child.stdin.write(line, 'utf8', (error) => {
        if (error) {
          // 写失败时请求可能已被超时 / 会话终止的 `#fail` 拒绝；只在仍挂在
          // `#pending` 时结算，避免用较弱的写错误覆盖 `sidecar-timeout` 根因。
          if (!this.#pending.has(id)) return
          this.#pending.delete(id)
          clearTimeout(timer)
          rejectCall(error)
        }
      })
    })
  }

  async #request(
    payload: JsonRecord,
    timeoutMs = this.#requestTimeoutMs,
    expectedSession?: FemrsV2Ready | null,
  ): Promise<JsonRecord> {
    if (expectedSession !== undefined) {
      if (
        expectedSession === null ||
        this.#ready !== expectedSession ||
        this.#child === null ||
        childHasExited(this.#child) ||
        this.#child.killed
      ) {
        throw new FemrsBackendError(
          'sidecar-crashed',
          'femrs sidecar 会话已变更或已退出，不能向新进程发送旧会话句柄。',
        )
      }
      return this.#sendOnLiveChild(this.#child, payload, timeoutMs)
    }
    await this.ensureStarted()
    const child = this.#child
    if (child === null || childHasExited(child) || child.killed) {
      throw new FemrsBackendError('sidecar-crashed', 'femrs sidecar 进程未运行。')
    }
    return this.#sendOnLiveChild(child, payload, timeoutMs)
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
    expectedSession?: FemrsV2Ready | null,
  ): Promise<number> {
    const frame = this.#expect(
      await this.#request(
        {
          type: 'model.extend',
          modelId,
          index,
          ops,
        },
        this.#requestTimeoutMs,
        expectedSession,
      ),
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

  async commitModel(modelId: string, expectedSession?: FemrsV2Ready | null): Promise<void> {
    const frame = this.#expect(
      await this.#request({ type: 'model.commit', modelId }, this.#requestTimeoutMs, expectedSession),
      'model.committed',
    )
    if (frame['modelId'] !== modelId) {
      throw new FemrsSidecarV2ProtocolError(
        'sidecar-protocol-invalid',
        `model.commit 应答的 modelId=${String(frame['modelId'])} 与请求不符。`,
      )
    }
  }

  async releaseModel(modelId: string, expectedSession?: FemrsV2Ready | null): Promise<void> {
    const frame = this.#expect(
      await this.#request({ type: 'model.release', modelId }, this.#requestTimeoutMs, expectedSession),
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
  async solve(
    request: {
      readonly modelId: string
      readonly analysis: string
      readonly options: Readonly<Record<string, unknown>>
    },
    expectedSession?: FemrsV2Ready | null,
  ): Promise<FemrsV2ResultOpen> {
    const frame = await this.#request(
      {
        type: 'solve',
        modelId: request.modelId,
        analysis: request.analysis,
        options: request.options,
      },
      this.#requestTimeoutMs,
      expectedSession,
    )
    return parseFemrsV2ResultOpen(frame)
  }

  /**
   * 线性静力批量：一个基模型 + 逐工况荷载 op，返回每工况的 `result.open`。
   *
   * 服务端先 `clearLoads` 再重放该工况的 ops；`ops` 只含荷载操作，结构在
   * `modelId` 上。调用方负责在读取完各工况结果后释放每一个 `resultId` 以及
   * 基模型（`model.release`）。
   */
  async solveBatch(
    request: {
      readonly modelId: string
      readonly analysis: string
      readonly options: Readonly<Record<string, unknown>>
      readonly cases: readonly {
        readonly caseId: string
        readonly gravity?: number
        readonly gravityElements?: readonly number[]
        readonly ops: readonly FemrsV2WireOp[]
      }[]
    },
    expectedSession?: FemrsV2Ready | null,
  ): Promise<FemrsV2BatchOpen> {
    const cases = request.cases.map((batchCase) => ({
      caseId: batchCase.caseId,
      ops: batchCase.ops,
      ...(batchCase.gravity === undefined ? {} : { gravity: batchCase.gravity }),
      ...(batchCase.gravityElements === undefined
        ? {}
        : { gravityElements: [...batchCase.gravityElements] }),
    }))
    const frame = await this.#request(
      {
        type: 'solve.batch',
        modelId: request.modelId,
        analysis: request.analysis,
        options: request.options,
        cases,
      },
      this.#requestTimeoutMs,
      expectedSession,
    )
    return parseFemrsV2BatchOpen(frame)
  }

  /** 派生查询（`query`），返回同形的 `result.open`。 */
  async query(
    request: {
      readonly modelId: string
      readonly fromResultId: string
      readonly kind: 'solid-stresses' | 'tension-membrane' | 'catenary' | 'catenary-shape'
      readonly args?: Readonly<Record<string, unknown>>
    },
    expectedSession?: FemrsV2Ready | null,
  ): Promise<FemrsV2ResultOpen> {
    const frame = await this.#request(
      {
        type: 'query',
        modelId: request.modelId,
        fromResultId: request.fromResultId,
        kind: request.kind,
        ...(request.args === undefined ? {} : { args: request.args }),
      },
      this.#requestTimeoutMs,
      expectedSession,
    )
    return parseFemrsV2ResultOpen(frame)
  }

  /** 拉取并重组一列（按 `maxResultValuesPerRead` 分块）。 */
  async readColumn(
    resultId: string,
    column: FemrsV2Column,
    expectedSession?: FemrsV2Ready | null,
  ): Promise<Float64Array | Uint32Array> {
    const total = column.length
    if (column.dtype === 'f64') {
      const output = new Float64Array(total)
      let offset = 0
      while (offset < total) {
        const count = Math.min(this.maxResultValuesPerRead, total - offset)
        const values = await this.#readChunk(resultId, column, offset, count, expectedSession)
        output.set(values as Float64Array, offset)
        offset += count
      }
      return output
    }
    const output = new Uint32Array(total)
    let offset = 0
    while (offset < total) {
      const count = Math.min(this.maxResultValuesPerRead, total - offset)
      const values = await this.#readChunk(resultId, column, offset, count, expectedSession)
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
    expectedSession?: FemrsV2Ready | null,
  ): Promise<Float64Array | Uint32Array> {
    const frame = parseFemrsV2Data(
      await this.#request(
        {
          type: 'result.read',
          resultId,
          column: column.name,
          offset,
          count,
        },
        this.#requestTimeoutMs,
        expectedSession,
      ),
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

  async releaseResult(resultId: string, expectedSession?: FemrsV2Ready | null): Promise<void> {
    const frame = this.#expect(
      await this.#request({ type: 'result.release', resultId }, this.#requestTimeoutMs, expectedSession),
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
    // 入口立即标记 disposed，防止关闭窗口内被并发请求或内部路径反向拉起新进程。
    this.#disposed = true
    this.#shutdownPromise = (async () => {
      const child = this.#child
      if (child !== null && !childHasExited(child) && !child.killed && this.#ready !== null) {
        try {
          await this.#sendOnLiveChild(child, { type: 'shutdown' }, 1_000)
        } catch {
          // shutdown 失败（例如对端已崩溃）时仍然强制清理。
        }
      }
      // 即使当前没有活动 child，也可能有一个刚因超时被废弃、正在等 SIGKILL
      // 的旧进程：shutdown 必须等它真正退出后才 resolve。
      await this.#terminate()
    })()
    return this.#shutdownPromise
  }

  /** 与 `shutdown` 同义（后端接口的 `close`）。 */
  async close(): Promise<void> {
    await this.shutdown()
  }
}
