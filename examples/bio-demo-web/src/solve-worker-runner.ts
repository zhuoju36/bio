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

import type { AnalysisRun, SolveLogEntry } from '@zhuoju36/bio-plugin-struct-workbench'

import {
  SOLVE_CANCELLED,
  SOLVE_TIMEOUT,
  SOLVE_WORKER_CRASHED,
  SOLVE_WORKER_START_FAILED,
  SOLVE_WORKER_TIMEOUT_MS,
} from './solve-worker-protocol.ts'
import type { SolveWorkerInput, SolveWorkerMessage } from './solve-worker-protocol.ts'

/** 带稳定 `code` 的 worker 失败；HTTP 层据此映射状态码与错误行。 */
export class SolveWorkerError extends Error {
  override readonly name = 'SolveWorkerError'
  /** 稳定英文错误码（`solve-cancelled` / `solve-timeout` / `wasm-missing` …）。 */
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/** worker 侧观测回调：日志逐条转发；`ready` 只用于启动开销测量。 */
export interface SolveWorkerHooks {
  readonly onLog?: (entry: SolveLogEntry) => void
  /** 环境就绪（内核已加载）。`loadMs` = 从 spawn 到 ready 的墙钟毫秒。 */
  readonly onReady?: (info: { readonly loadMs: number }) => void
}

/** 一次在途求解。 */
export interface SolveWorkerJob {
  readonly solveId: string
  /** 结果或失败；`code` 为 `solve-cancelled` 时表示被主动取消。 */
  readonly promise: Promise<AnalysisRun>
  /**
   * 终止 worker 并以 `solve-cancelled` 结束本次请求。
   *
   * 返回的 Promise 在 worker 真的退出后 resolve；重复调用是幂等的。
   * 已结束的请求返回 `false`（调用方据此回 404/409，而不是假装取消成功）。
   */
  cancel(reason?: string): Promise<boolean>
  /** 是否仍在途（worker 未退出）。 */
  readonly active: boolean
}

/** 一次求解的登记条目（内部用：把退出 Promise、计时器与状态收在一起）。 */
interface JobRecord {
  readonly solveId: string
  readonly worker: Worker
  readonly exited: Promise<number>
  settled: boolean
  cancelled: boolean
  timedOut: boolean
  cleanup: (() => void) | undefined
  /** 由 `start()` 在挂完监听后填入（Promise 执行器里引用 record 需要先有这个壳）。 */
  job: SolveWorkerJob
  readonly settle: (outcome: { run: AnalysisRun } | { error: SolveWorkerError }) => Promise<void>
}

/** `solveId`：稳定、可放进 URL、不暴露内部计数器起点。 */
function nextSolveId(sequence: number): string {
  return `solve-${Date.now().toString(36)}-${sequence.toString(36)}`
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
    this.#workerScript = options.workerScript ?? new URL('./solve-worker.ts', import.meta.url)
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
  get(solveId: string): SolveWorkerJob | undefined {
    return this.#jobs.get(solveId)?.job
  }

  /**
   * 启动一个 worker 并求解一份文档。
   *
   * 不在这里做"是否已有在途求解"的判断：那是 HTTP 层的并发语义（409 错误体
   * 只在 `solve-in-progress.ts` 里写一份），登记表只负责如实报告 `isRunning()`。
   */
  start(input: SolveWorkerInput, hooks: SolveWorkerHooks = {}): SolveWorkerJob {
    const solveId = nextSolveId(++this.#sequence)
    const worker = new Worker(this.#workerScript, { workerData: input })
    // 先挂 exit 监听：`terminate()` 之后再挂可能错过（exit 只发一次）。
    const exited = new Promise<number>((resolveExit) => {
      worker.once('exit', (code) => resolveExit(code))
    })
    const spawnedAt = performance.now()

    let settleRecord: ((outcome: { run: AnalysisRun } | { error: SolveWorkerError }) => void)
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
      cleanup: undefined,
      job: undefined as unknown as SolveWorkerJob,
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
        error: new SolveWorkerError(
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
      if (record.settled) return
      switch (message.type) {
        case 'ready':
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
          void record.settle({ error: new SolveWorkerError(message.code, message.message) })
          return
      }
    })

    worker.on('error', (error) => {
      if (record.settled) return
      void record.settle({
        error: new SolveWorkerError(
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
          error: new SolveWorkerError(SOLVE_CANCELLED, '求解已取消：后台 worker 已终止。'),
        })
        return
      }
      void record.settle({
        error: new SolveWorkerError(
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
      error: new SolveWorkerError(SOLVE_CANCELLED, reason),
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
    try {
      await record.worker.terminate()
    } catch (error) {
      // 已经退出 / 从未启动成功：不影响清理，只留诊断。
      console.warn('[bio-demo] 终止求解 worker 时出错（可能已经退出）', messageOf(error))
    }
    try {
      await record.exited
    } catch {
      // exit 监听自身不会 reject；留一个兜底分支，避免清理被异常打断。
    }
    record.cleanup?.()
    record.cleanup = undefined
  }
}
