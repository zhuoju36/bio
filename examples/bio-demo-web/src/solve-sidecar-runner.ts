/**
 * 本地 **Node sidecar** 后端（P164 阶段 A）：启动子进程、转发日志、取消、超时。
 *
 * 与 `SolveWorkerRegistry` 的分工完全相同，只是把 worker 线程换成子进程：
 *
 *  - **每请求一个子进程**：一次求解一个进程，不监听新任务、不复用；
 *  - **取消**：SIGTERM → 宽限期 → SIGKILL，与 worker 的 `terminate()` 同语义；
 *  - **无泄漏**：结果 / 错误 / 取消 / 超时 / 崩溃都走同一个 `#shutdown`，在
 *    Promise 结算**之前**等子进程真的退出，所以 `activeCount` 归零即可断言无残留；
 *  - **可诊断**：stderr 只保留末尾一段环形缓冲，崩溃 / 协议错误时拼进错误消息。
 *
 * ## 为什么不用 shell
 *
 * `spawn(process.execPath, [scriptPath])` 直接执行 Node，`shell: false`。请求里
 * 没有任何用户可控的路径进入命令行；`FEMRS_MODULE` 是作为**协议字段**传给子进程
 * 的（由子进程自己校验路径存在），不拼进 shell 字符串。
 *
 * ## 为什么 stdout 要自己拆行
 *
 * 管道数据按块到达，一条 8 MB 的 result 行可能被拆成几十块；也可能一次读到
 * 多行。这里维护缓冲区、按 `\n` 增量解析，并在缓冲超过上限时立刻判协议错误，
 * 避免对端 bug 把主进程内存吃满。
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { AnalysisRun } from '@building-in-one/bio-plugin-struct-workbench'

import {
  SolveBackendError,
  killNativeProcessBestEffort,
  nextSolveJobId,
  readProcessIdentity,
} from './solve-backend.ts'
import type { SolveBackendHooks, SolveBackendJob } from './solve-backend.ts'
import { resolvePackageRoot, resolveSiblingScript } from './runtime-paths.ts'
import {
  SOLVE_SIDECAR_CRASHED,
  SOLVE_SIDECAR_MAX_LINE_CHARS,
  SOLVE_SIDECAR_MISSING,
  SOLVE_SIDECAR_PROTOCOL_INVALID,
  SOLVE_SIDECAR_START_FAILED,
  encodeSolveSidecarRequest,
  messageOf,
  parseSolveSidecarLine,
} from './solve-sidecar-protocol.ts'
import type { SolveSidecarMessage } from './solve-sidecar-protocol.ts'
import { SOLVE_CANCELLED, SOLVE_TIMEOUT, SOLVE_WORKER_TIMEOUT_MS } from './solve-worker-protocol.ts'
import type { SolveWorkerInput } from './solve-worker-protocol.ts'

/** SIGTERM 后等多久再 SIGKILL。2 秒足够让空闲子进程退出。 */
const DEFAULT_KILL_GRACE_MS = 2_000

/** stderr 环形缓冲：最多保留多少行 / 多少字符（拼进错误消息用）。 */
const STDERR_MAX_LINES = 20
const STDERR_MAX_CHARS = 8_192

/** 构造 sidecar 后端；测试可注入脚本路径、超时与宽限期。 */
export interface SolveSidecarOptions {
  /** 入口脚本（默认本目录的 `solve-sidecar.ts`）。测试传假脚本。 */
  readonly sidecarScript?: URL | string
  /** 单次求解超时（默认与 worker 相同的 10 分钟）。 */
  readonly timeoutMs?: number
  /** SIGTERM 后等待退出的宽限期（默认 2 秒），到点 SIGKILL。 */
  readonly killGraceMs?: number
  /** 子进程工作目录（默认 `examples/bio-demo-web`）。 */
  readonly cwd?: string
  /** 追加 / 覆盖子进程环境变量（测试用；默认完整继承）。 */
  readonly env?: Readonly<Record<string, string | undefined>>
}

/** 一次求解的内部登记条目。 */
interface SidecarRecord {
  readonly solveId: string
  readonly child: ChildProcessWithoutNullStreams
  /** `close`（不是 `exit`）：等 stdio 真正关闭后再结算，错误摘要才完整。 */
  readonly closed: Promise<void>
  readonly stderrLines: string[]
  stderrChars: number
  /** 是否已经收到 `ready`（区分"启动失败"与"运行中崩溃"）。 */
  readySeen: boolean
  /** 原生 femrs 子进程 PID（`ready.native` 报告；强制终止时兜底清理）。 */
  nativePid: number | null
  /** 登记 `nativePid` 时的进程启动身份指纹，防 PID 复用误杀（ADR-0079 A-14）。 */
  nativeIdentity: string | null
  settled: boolean
  cleanup: (() => void) | undefined
  job: SolveBackendJob
  readonly settle: (outcome: { run: AnalysisRun } | { error: SolveBackendError }) => Promise<void>
}

/** 非 unref 的短延时：取消路径必须真的等宽限期走完，不能被进程退出提前打断。 */
function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => {
    setTimeout(resolveDelay, ms)
  })
}

/** 把 stderr 环形缓冲拼成错误消息的一段（没有内容时返回空串）。 */
function stderrSuffix(record: SidecarRecord): string {
  if (record.stderrLines.length === 0) return ''
  return `\nsidecar stderr（最后 ${record.stderrLines.length} 行）：\n${record.stderrLines.join('\n')}`
}

function protocolError(record: SidecarRecord, error: unknown): SolveBackendError {
  return new SolveBackendError(
    SOLVE_SIDECAR_PROTOCOL_INVALID,
    `sidecar 输出协议错误：${messageOf(error)}${stderrSuffix(record)}`,
  )
}

/**
 * 在途 sidecar 求解登记表。
 *
 * 一个实例对应一个宿主进程；`server.ts` 只建一个。结构与
 * `SolveWorkerRegistry` 一致，二者都满足 `SolveBackend`。
 */
export class SolveSidecarBackend {
  readonly #jobs = new Map<string, SidecarRecord>()
  readonly #scriptPath: string
  readonly #cwd: string
  readonly #env: Readonly<Record<string, string | undefined>>
  readonly #timeoutMs: number
  readonly #killGraceMs: number
  #sequence = 0

  constructor(options: SolveSidecarOptions = {}) {
    const script = options.sidecarScript ?? resolveSiblingScript(import.meta.url, 'solve-sidecar')
    // 默认 cwd = 应用包根目录：与 `node server.ts` / `node dist/server.js` 的
    // 包根目录一致，相对路径（例如某些依赖的 fixture）不会因 spawn 而漂移。
    this.#cwd = options.cwd ?? resolvePackageRoot(import.meta.url)
    this.#scriptPath =
      typeof script === 'string'
        ? isAbsolute(script)
          ? script
          : resolve(this.#cwd, script)
        : fileURLToPath(script)
    this.#env = options.env ?? {}
    this.#timeoutMs = options.timeoutMs ?? SOLVE_WORKER_TIMEOUT_MS
    this.#killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS
  }

  /** 在途子进程数（无泄漏断言：每次请求结束后必须归零）。 */
  get activeCount(): number {
    return this.#jobs.size
  }

  /** 是否正在求解（并发 409 的判据）。 */
  isRunning(): boolean {
    return this.#jobs.size > 0
  }

  /** 在途求解的 id（诊断 / 测试用）。 */
  solveIds(): readonly string[] {
    return [...this.#jobs.keys()]
  }

  /** 按 id 找在途请求；未知 / 已结束返回 `undefined`。 */
  get(solveId: string): SolveBackendJob | undefined {
    return this.#jobs.get(solveId)?.job
  }

  /** 启动一个 sidecar 子进程并求解一份文档。 */
  start(input: SolveWorkerInput, hooks: SolveBackendHooks = {}): SolveBackendJob {
    const solveId = nextSolveJobId(++this.#sequence)
    // 先看脚本在不在：`spawn(node, [missing])` 的 ENOENT 来自 Node 自己找不到
    // 模块（退出码非 0），不是 spawn 的 ENOENT，无法区分"脚本没装"与"脚本崩溃"。
    // 前置检查让这类部署错误稳定映射到 sidecar-missing（503）。
    if (!existsSync(this.#scriptPath)) {
      return this.#failedJob(
        solveId,
        new SolveBackendError(
          SOLVE_SIDECAR_MISSING,
          `找不到 sidecar 入口脚本：${this.#scriptPath}。` +
            '请确认 examples/bio-demo-web/src/solve-sidecar.ts 存在、Node ≥22.6 可直接运行 .ts；' +
            '若为测试注入的 sidecarScript，检查该路径。详见 docs/solve-sidecar.md。',
        ),
      )
    }
    const child = spawn(process.execPath, [this.#scriptPath], {
      cwd: this.#cwd,
      // 继承宿主环境（PATH / FEMRS_MODULE …），测试的显式变量覆盖继承值。
      env: { ...process.env, ...this.#env },
      stdio: ['pipe', 'pipe', 'pipe'],
      // 不经过 shell：脚本路径与参数都是本进程生成的字面量，没有命令注入面。
      shell: false,
    })

    let resolveClosed: () => void = () => {}
    const closed = new Promise<void>((resolvePromise) => {
      resolveClosed = resolvePromise
    })

    let settleRecord:
      | ((outcome: { run: AnalysisRun } | { error: SolveBackendError }) => void)
      | undefined
    const promise = new Promise<AnalysisRun>((resolve, reject) => {
      settleRecord = (outcome) => {
        if ('run' in outcome) resolve(outcome.run)
        else reject(outcome.error)
      }
    })

    const record: SidecarRecord = {
      solveId,
      child,
      closed,
      stderrLines: [],
      stderrChars: 0,
      readySeen: false,
      nativePid: null,
      nativeIdentity: null,
      settled: false,
      cleanup: undefined,
      job: undefined as unknown as SolveBackendJob,
      settle: async (outcome) => {
        if (record.settled) return
        record.settled = true
        // **先**等子进程退出再结算：`await job.promise` 返回时进程必须已经没了，
        // 否则"无泄漏"只能靠调用方再等一次。
        await this.#shutdown(record)
        settleRecord?.(outcome)
      },
    }

    this.#jobs.set(solveId, record)

    // 超时：只给"卡住"一个出口，不改变任何数值语义。
    const timer = setTimeout(() => {
      if (record.settled) return
      void record.settle({
        error: new SolveBackendError(
          SOLVE_TIMEOUT,
          `求解超过 ${Math.round(this.#timeoutMs / 1000)} 秒仍未结束，已终止后台求解进程（sidecar）：` +
            '请求已释放，可以重新发起。若反复超时，请缩小模型规模或检查是否存在病态 / 极端的模型输入' +
            '（例如接近机构的约束）。',
        ),
      })
    }, this.#timeoutMs)
    timer.unref?.()

    record.cleanup = () => {
      clearTimeout(timer)
      this.#jobs.delete(solveId)
    }

    const fail = (error: SolveBackendError): void => {
      void record.settle({ error })
    }

    const handleLine = (line: string): void => {
      let message: SolveSidecarMessage
      try {
        message = parseSolveSidecarLine(line)
      } catch (error) {
        if (record.settled) return
        fail(protocolError(record, error))
        return
      }
      // 原生 sidecar 重启后的 PID / session 更新：即使本次求解已经进入清理
      // 流程也接住，强杀时才能拿到最新 PID；pid=null 只表示当前会话暂无活动
      // 进程，不能用它覆盖最后一次已知 PID。
      if (message.type === 'native-status') {
        if (message.native.pid !== null) {
          record.nativePid = message.native.pid
          record.nativeIdentity = readProcessIdentity(message.native.pid)
        }
        try {
          hooks.onNative?.(message.native)
        } catch (error) {
          console.warn('[bio-demo] sidecar 原生后端状态更新回调失败（不影响求解）', messageOf(error))
        }
        return
      }
      if (record.settled) return
      switch (message.type) {
        case 'ready':
          record.readySeen = true
          if (message.native !== undefined) {
            if (message.native.pid !== null) {
              record.nativePid = message.native.pid
              record.nativeIdentity = readProcessIdentity(message.native.pid)
            }
            try {
              hooks.onNative?.(message.native)
            } catch (error) {
              console.warn('[bio-demo] sidecar 原生后端状态回调失败（不影响求解）', messageOf(error))
            }
          }
          try {
            hooks.onReady?.({ loadMs: message.loadMs })
          } catch (error) {
            // 观测层抛错不改变求解（与 `onLog` / worker 的契约一致）。
            console.warn('[bio-demo] sidecar 就绪回调失败（不影响求解）', messageOf(error))
          }
          return
        case 'log':
          if (hooks.onLog === undefined) return
          try {
            hooks.onLog(message.entry)
          } catch (error) {
            console.warn('[bio-demo] sidecar 日志转发失败（不影响求解）', messageOf(error))
          }
          return
        case 'result':
          void record.settle({ run: message.run })
          return
        case 'error':
          fail(new SolveBackendError(message.code, message.message))
          return
      }
    }

    let stdoutBuffer = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdoutBuffer += chunk
      if (stdoutBuffer.length > SOLVE_SIDECAR_MAX_LINE_CHARS) {
        stdoutBuffer = ''
        fail(
          new SolveBackendError(
            SOLVE_SIDECAR_PROTOCOL_INVALID,
            `sidecar 输出单行超过 ${SOLVE_SIDECAR_MAX_LINE_CHARS} 字符上限：本次求解没有拿到结果。` +
              '若模型确实很大，请暂时改用 SOLVE_RUNTIME=worker 或拆分模型。' +
              stderrSuffix(record),
          ),
        )
        return
      }
      let newline = stdoutBuffer.indexOf('\n')
      while (newline >= 0) {
        const line = stdoutBuffer.slice(0, newline)
        stdoutBuffer = stdoutBuffer.slice(newline + 1)
        if (line.trim() !== '') handleLine(line)
        newline = stdoutBuffer.indexOf('\n')
      }
    })

    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      for (const raw of chunk.split('\n')) {
        const line = raw.trim()
        if (line === '') continue
        record.stderrLines.push(line)
        record.stderrChars += line.length
        while (
          record.stderrLines.length > STDERR_MAX_LINES ||
          (record.stderrChars > STDERR_MAX_CHARS && record.stderrLines.length > 1)
        ) {
          const removed = record.stderrLines.shift()
          if (removed === undefined) break
          record.stderrChars -= removed.length
        }
      }
    })

    child.on('error', (error) => {
      if (record.settled) return
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') {
        fail(
          new SolveBackendError(
            SOLVE_SIDECAR_MISSING,
            `找不到 sidecar 入口脚本或 Node 可执行文件：${this.#scriptPath}。` +
              '请确认 examples/bio-demo-web/src/solve-sidecar.ts 存在、Node ≥22.6 可直接运行 .ts；' +
              '若为测试注入的 sidecarScript，检查该路径。详见 docs/solve-sidecar.md。',
          ),
        )
        return
      }
      fail(
        new SolveBackendError(
          SOLVE_SIDECAR_START_FAILED,
          `sidecar 进程启动失败：${messageOf(error)}。` +
            '常见原因：入口脚本无法加载、Node 版本过低（需 ≥22.6 的类型剥离）' +
            '或 examples/bio-demo-web 的依赖未构建。请先 `pnpm run build`；' +
            '详见 docs/solve-sidecar.md。',
        ),
      )
    })

    child.once('close', (code, signal) => {
      resolveClosed()
      if (record.settled) return
      const exitText =
        signal === null
          ? `exit code ${code === null ? 'null' : String(code)}`
          : `signal ${signal}`
      if (!record.readySeen) {
        fail(
          new SolveBackendError(
            SOLVE_SIDECAR_START_FAILED,
            `sidecar 进程启动后立即退出（${exitText}），没有收到 ready。` +
              '常见原因：solve-sidecar.ts 依赖的 TypeScript 未被 Node 剥离（需 ≥22.6）、' +
              'examples/bio-demo-web 的依赖没有构建（先 `pnpm run build`），或求解内核配置无效。' +
              `详见 docs/solve-sidecar.md。${stderrSuffix(record)}`,
          ),
        )
        return
      }
      fail(
        new SolveBackendError(
          SOLVE_SIDECAR_CRASHED,
          `sidecar 进程意外退出（${exitText}）：本次求解没有拿到结果。` +
            '请重试；若反复出现，查看服务端日志，或先切换 SOLVE_RUNTIME=worker 对比。' +
            `${stderrSuffix(record)}`,
        ),
      )
    })

    // stdin 的 EPIPE 不代表求解失败：子进程可能已经写完结果先退出了，真正的
    // 结论以 stdout / close 为准。这里只吞掉错误，避免未处理的 'error' 事件。
    child.stdin.on('error', () => {})
    try {
      child.stdin.end(`${encodeSolveSidecarRequest(input, solveId)}\n`, 'utf8')
    } catch (error) {
      fail(
        new SolveBackendError(
          SOLVE_SIDECAR_START_FAILED,
          `把求解请求写给 sidecar 失败：${messageOf(error)}。` +
            '子进程可能在启动阶段就退出了；详见 docs/solve-sidecar.md。',
        ),
      )
    }

    record.job = {
      solveId,
      promise,
      cancel: (reason?: string) => this.cancel(solveId, reason),
      get active() {
        return !record.settled
      },
    }

    return record.job
  }

  /**
   * 启动前就失败的 job：形状与正常 job 一致，但立即以给定错误拒绝。
   *
   * 用微任务拒绝而不是同步 `Promise.reject`：调用方在同一个同步段里就能挂上
   * handler（`await` / `.then`），不会触发未处理拒绝告警。
   */
  #failedJob(solveId: string, error: SolveBackendError): SolveBackendJob {
    let rejectJob: (reason: unknown) => void = () => {}
    const promise = new Promise<AnalysisRun>((_resolve, reject) => {
      rejectJob = reject
    })
    queueMicrotask(() => {
      rejectJob(error)
    })
    return {
      solveId,
      promise,
      cancel: async () => false,
      active: false,
    }
  }

  /**
   * 取消一次在途求解。已结束 / 未知 id 返回 `false`（HTTP 层据此回 404）。
   */
  async cancel(solveId: string, reason = '用户取消了本次求解。'): Promise<boolean> {
    const record = this.#jobs.get(solveId)
    if (record === undefined || record.settled) return false
    await record.settle({
      error: new SolveBackendError(SOLVE_CANCELLED, reason),
    })
    return true
  }

  /**
   * 终止并等待子进程退出。
   *
   * SIGTERM → `killGraceMs` → SIGKILL。无论子进程是否响应信号，清理都发生；
   * 表项在退出之后才删，`activeCount` 不会在进程还活着时提前归零。
   */
  async #shutdown(record: SidecarRecord): Promise<void> {
    const exited = record.child.exitCode !== null || record.child.signalCode !== null
    if (!exited) {
      try {
        record.child.kill('SIGTERM')
      } catch (error) {
        console.warn('[bio-demo] 终止 sidecar 时发送 SIGTERM 失败（可能已经退出）', messageOf(error))
      }
      const closedInTime = await Promise.race([
        record.closed.then(() => true),
        delay(this.#killGraceMs).then(() => false),
      ])
      if (!closedInTime) {
        try {
          record.child.kill('SIGKILL')
        } catch (error) {
          console.warn('[bio-demo] 终止 sidecar 时发送 SIGKILL 失败（可能已经退出）', messageOf(error))
        }
        // 再等一小段让 exit 事件落地；即使仍未关闭也继续清理（进程已经不在
        // 可管理的状态时，继续等只会让请求永远挂住）。
        await Promise.race([record.closed, delay(this.#killGraceMs)])
      }
    }
    // 按登记时的进程启动身份指纹兜底清理：若原进程仍残留则精准杀掉；若原进程已退出且 PID 被 OS 复用则绝不误杀（ADR-0079 A-14）。
    await killNativeProcessBestEffort(record.nativePid, undefined, record.nativeIdentity)
    record.cleanup?.()
    record.cleanup = undefined
  }
}

/**
 * 兼容别名：任务书里的名字是 `SolveSidecarRegistry`，实现类本身叫
 * `SolveSidecarBackend`（它实现的是 `SolveBackend`，不是 worker 那种登记表）。
 */
export { SolveSidecarBackend as SolveSidecarRegistry }
