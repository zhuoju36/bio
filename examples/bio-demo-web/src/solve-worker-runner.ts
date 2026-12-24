/**
 * 主线程一侧的**求解 worker 管理**（P9）：启动、转发、取消、超时、清理。
 *
 * ## 为什么是一个登记表而不是函数
 *
 * 三件事都要求"主线程手里有一份在途求解的清单"：
 *
 *  1. **取消**：`POST /api/solve/cancel { solveId }` 只能按 id 找到那个 worker；
 *  2. **并发拒绝**：登记表非空 = 正在求解 → 新请求 409（旧实现读工作台的
 *     `solving`，但求解搬进 worker 后主线程不再有 pending，那个信号恒为 false，
 *     409 永远触发不了）；
 *  3. **无泄漏**：每次请求结束（结果 / 错误 / 取消 / 超时 / 客户端断开）都从
 *     表里删掉，`activeCount` 归零就是"没有残留 worker"的可观测证据。
 *
 * ## 关闭 worker 的唯一方式：terminate + await exit
 *
 * `worker.terminate()` 返回的 Promise 只保证"请求已发出"；不 `await exit`
 * 就删表、就回响应，进程里还会短暂留着线程与 WASM 内存。本模块把
 * terminate → exit 收成一个 `#shutdownWorker`，所有路径（含超时）都走它。
 *
 * ## 取消语义
 *
 * 取消 = 杀死线程，因此求解**没有部分结果**：在途请求的 Promise 以
 * {@link SOLVE_CANCELLED} 拒绝，主线程不缓存任何结果（工作台的 `#lastRun`
 * 保持不变），界面得到一行 `{type:'cancelled'}`。这不是"算完了一部分"，
 * 也不能被误读成成功。
 */

import { Worker } from 'node:worker_threads'

import type { AnalysisRun } from '@building-in-one/bio-plugin-struct-workbench'

import {
  SOLVE_CANCELLED,
  SOLVE_TIMEOUT,
  SOLVE_WORKER_CRASHED,
  SOLVE_WORKER_START_FAILED,
  SOLVE_WORKER_TIMEOUT_MS,
} from './solve-worker-protocol.ts'
import type { SolveWorkerInput, SolveWorkerMessage } from './solve-worker-protocol.ts'

import {
  SolveBackendError,
  killNativeProcessBestEffort,
  nextSolveJobId,
  readProcessIdentity,
} from './solve-backend.ts'
import type { SolveBackendHooks, SolveBackendJob } from './solve-backend.ts'
import { resolveSiblingScript } from './runtime-paths.ts'

/**
 * 兼容别名：P164 把错误 / job / hooks 的公共形状搬到了 `solve-backend.ts`，
 * 本文件继续导出旧名字，已有引用与测试不需要改。
 */
export { SolveBackendError as SolveWorkerError }
export type { SolveBackendHooks as SolveWorkerHooks, SolveBackendJob as SolveWorkerJob }

/** 一次求解的登记条目（内部用：把退出 Promise、计时器与状态收在一起）。 */
interface JobRecord {
  readonly solveId: string
  readonly worker: Worker
  readonly exited: Promise<number>
  settled: boolean
  cancelled: boolean
  timedOut: boolean
  /** 原生 femrs 子进程 PID（`ready.native` 报告；仅异常强杀时兜底清理）。 */
  nativePid: number | null
  /** 登记 `nativePid` 时的进程启动身份指纹，防 PID 复用误杀（ADR-0079 A-14）。 */
  nativeIdentity: string | null
  /** 是否配置了原生后端；决定清理时是否需要向 worker 发 shutdown 握手。 */
  nativeConfigured: boolean
  /** worker 已确认干净关闭原生后端（`shutdown-ack` 或正常 exit=0）：跳过按 PID 强杀防误杀复用进程。 */
  nativeCleanlyClosed: boolean
  /** 等待 worker 关闭原生子进程后的 `shutdown-ack`（取消 / 结束握手）。 */
  shutdownAck: (() => void) | undefined
  cleanup: (() => void) | undefined
  /** 由 `start()` 在挂完监听后填入（Promise 执行器里引用 record 需要先有这个壳）。 */
  job: SolveBackendJob
  readonly settle: (outcome: { run: AnalysisRun } | { error: SolveBackendError }) => Promise<void>
}

/** 任意异常 → 一行可读文本（`String` 对畸形对象可能抛，这里不冒险）。 */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

/**
 * 在途求解登记表。
 *
 * 一个实例对应一个宿主进程；`server.ts` 只建一个。测试可直接 `new` 一个并用
 * 真实 worker（不走假替身），这样才能验证"取消后线程真的退出"。
 */
export class SolveWorkerRegistry {
  readonly #jobs = new Map<string, JobRecord>()
  readonly #workerScript: URL
  readonly #timeoutMs: number
  #sequence = 0

  constructor(options: { readonly workerScript?: URL; readonly timeoutMs?: number } = {}) {
    this.#workerScript = options.workerScript ?? resolveSiblingScript(import.meta.url, 'solve-worker')
    this.#timeoutMs = options.timeoutMs ?? SOLVE_WORKER_TIMEOUT_MS
  }

  /** 在途 worker 数（无泄漏断言：每次请求结束后必须归零）。 */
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

  /**
   * 启动一个 worker 并求解一份文档。
   *
   * 不在这里做"是否已有在途求解"的判断：那是 HTTP 层的并发语义（409 错误体
   * 只在 `solve-in-progress.ts` 里写一份），登记表只负责如实报告 `isRunning()`。
   */
  start(input: SolveWorkerInput, hooks: SolveBackendHooks = {}): SolveBackendJob {
    const solveId = nextSolveJobId(++this.#sequence)
    const worker = new Worker(this.#workerScript, { workerData: input })
    // 先挂 exit 监听：`terminate()` 之后再挂可能错过（exit 只发一次）。
    const exited = new Promise<number>((resolveExit) => {
      worker.once('exit', (code) => resolveExit(code))
    })
    const spawnedAt = performance.now()

    let settleRecord: ((outcome: { run: AnalysisRun } | { error: SolveBackendError }) => void)
      | undefined
    const promise = new Promise<AnalysisRun>((resolve, reject) => {
      settleRecord = (outcome) => {
        if ('run' in outcome) resolve(outcome.run)
        else reject(outcome.error)
      }
    })

    const record: JobRecord = {
      solveId,
      worker,
      exited,
      settled: false,
      cancelled: false,
      timedOut: false,
      nativePid: null,
      nativeIdentity: null,
      nativeConfigured: false,
      nativeCleanlyClosed: false,
      shutdownAck: undefined,
      cleanup: undefined,
      job: undefined as unknown as SolveBackendJob,
      settle: async (outcome) => {
        if (record.settled) return
        record.settled = true
        // **先**关 worker 再结算：`await job.promise` 返回时线程必须已经退出，
        // 否则"无泄漏"只能靠调用方自己再等一次，迟早漏。
        await this.#shutdownWorker(record)
        settleRecord?.(outcome)
      },
    }

    // 超时：不改变数值语义，只给"卡住"一个有出口。
    const timer = setTimeout(() => {
      if (record.settled) return
      record.timedOut = true
      void record.settle({
        error: new SolveBackendError(
          SOLVE_TIMEOUT,
          `求解超过 ${Math.round(this.#timeoutMs / 1000)} 秒仍未结束，已终止后台求解：` +
            '请求已释放，可以重新发起。若反复超时，请缩小模型规模或检查是否存在病态 / 极端的模型输入' +
            '（例如接近机构的约束）。',
        ),
      })
    }, this.#timeoutMs)
    // 计时器不能把进程钉住：请求结束后它会被 clear，进程退出也不该等它。
    timer.unref?.()

    record.cleanup = () => {
      clearTimeout(timer)
      this.#jobs.delete(solveId)
    }

    worker.on('message', (message: SolveWorkerMessage) => {
      if (message.type === 'shutdown-ack') {
        record.nativeCleanlyClosed = true
        record.shutdownAck?.()
        return
      }
      // 原生 sidecar 自动重启后的 PID / session 更新：即使本次求解已经进入
      // 清理流程也要接住，否则强杀时用的还是旧 pid。
      if (message.type === 'native-status') {
        if (message.native.configured) record.nativeConfigured = true
        if (message.native.pid !== null) {
          record.nativePid = message.native.pid
          record.nativeIdentity = readProcessIdentity(message.native.pid)
          record.nativeCleanlyClosed = false
        }
        try {
          hooks.onNative?.(message.native)
        } catch (error) {
          console.warn('[bio-demo] 求解 worker 原生后端状态更新回调失败（不影响求解）', error)
        }
        return
      }
      if (record.settled) return
      switch (message.type) {
        case 'ready':
          if (message.native !== undefined) {
            if (message.native.configured) record.nativeConfigured = true
            if (message.native.pid !== null) {
              record.nativePid = message.native.pid
              record.nativeIdentity = readProcessIdentity(message.native.pid)
            }
            try {
              hooks.onNative?.(message.native)
            } catch (error) {
              console.warn('[bio-demo] 求解 worker 原生后端状态回调失败（不影响求解）', error)
            }
          }
          try {
            hooks.onReady?.({ loadMs: Math.max(0, performance.now() - spawnedAt) })
          } catch (error) {
            console.warn('[bio-demo] 求解 worker 就绪回调失败（不影响求解）', error)
          }
          return
        case 'log':
          if (hooks.onLog === undefined) return
          try {
            hooks.onLog(message.entry)
          } catch (error) {
            // 观测层抛错不改变求解（与 `run({onLog})` 的契约一致）。
            console.warn('[bio-demo] 求解日志转发失败（不影响求解）', error)
          }
          return
        case 'result':
          void record.settle({ run: message.run })
          return
        case 'error':
          void record.settle({ error: new SolveBackendError(message.code, message.message) })
          return
      }
    })

    worker.on('error', (error) => {
      if (record.settled) return
      void record.settle({
        error: new SolveBackendError(
          SOLVE_WORKER_START_FAILED,
          `求解 worker 启动/运行失败：${messageOf(error)}。` +
            '常见原因：worker 脚本无法加载（TypeScript 需要 Node ≥22.6 的类型剥离），' +
            '或 examples/bio-demo-web/src 下的 worker 依赖没有构建。请先用 `pnpm run build`。',
        ),
      })
    })

    worker.on('exit', (code) => {
      if (record.settled) return
      // result/error 都在 settle 里先关线程，正常不会走到这里；能走到说明 worker
      // 自己退出了（崩溃 / OOM / 被外部杀掉）。
      if (record.cancelled) {
        void record.settle({
          error: new SolveBackendError(SOLVE_CANCELLED, '求解已取消：后台 worker 已终止。'),
        })
        return
      }
      void record.settle({
        error: new SolveBackendError(
          record.timedOut ? SOLVE_TIMEOUT : SOLVE_WORKER_CRASHED,
          record.timedOut
            ? '求解超时：worker 已被终止。'
            : `求解 worker 意外退出（exit code ${code}）：本次求解没有拿到结果。` +
              '请重试；若反复出现，查看服务端日志里的 worker 错误。',
        ),
      })
    })

    record.job = {
      solveId,
      promise,
      cancel: (reason?: string) => this.cancel(solveId, reason),
      get active() {
        return !record.settled
      },
    }

    this.#jobs.set(solveId, record)
    return record.job
  }

  /**
   * 取消一次在途求解。已结束 / 未知 id 返回 `false`（HTTP 层据此回可操作错误）。
   */
  async cancel(solveId: string, reason = '用户取消了本次求解。'): Promise<boolean> {
    const record = this.#jobs.get(solveId)
    if (record === undefined || record.settled) return false
    record.cancelled = true
    await record.settle({
      error: new SolveBackendError(SOLVE_CANCELLED, reason),
    })
    return true
  }

  /**
   * 终止并等待线程退出。
   *
   * 幂等：`terminate()` 可能抛（已退出），`exited` 已经 resolve 时直接返回。
   * 表项在等待退出**之后**才删——否则 `activeCount` 会在进程还活着时就归零。
   */
  async #shutdownWorker(record: JobRecord): Promise<void> {
    // 原生子进程由 worker 线程 spawn：直接 terminate 会把 ChildProcess 句柄一起
    // 拆掉，主进程收不到 exit（子进程可能变成僵尸）。所以当 worker 报告过
    // native PID 时，先请它 `close()` 原生后端（在 worker 内 kill + reap），
    // 等 `shutdown-ack`（或 worker 自行退出），再 terminate。
    if (record.nativeConfigured && record.worker.threadId !== -1) {
      await new Promise<void>((resolveShutdown) => {
        let done = false
        const finish = (): void => {
          if (done) return
          done = true
          clearTimeout(timer)
          record.shutdownAck = undefined
          resolveShutdown()
        }
        const timer = setTimeout(finish, 2_000)
        record.shutdownAck = finish
        record.exited.then(finish, finish)
        try {
          record.worker.postMessage({ type: 'shutdown' })
        } catch {
          finish()
        }
      })
    }
    try {
      await record.worker.terminate()
    } catch (error) {
      // 已经退出 / 从未启动成功：不影响清理，只留诊断。
      console.warn('[bio-demo] 终止求解 worker 时出错（可能已经退出）', messageOf(error))
    }
    try {
      const exitCode = await record.exited
      if (exitCode === 0 && !record.cancelled && !record.timedOut) {
        record.nativeCleanlyClosed = true
      }
    } catch {
      // exit 监听自身不会 reject；留一个兜底分支，避免清理被异常打断。
    }
    // 正常退出且收到 shutdown-ack 时已自行 close/reap 原生后端；其余路径按进程身份指纹兜底清理，杜绝 PID 复用误杀。
    if (!record.nativeCleanlyClosed) {
      await killNativeProcessBestEffort(record.nativePid, undefined, record.nativeIdentity)
    }
    record.cleanup?.()
    record.cleanup = undefined
  }
}
