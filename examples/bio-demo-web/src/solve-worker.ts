/**
 * 求解 worker 的**入口**（P9）：把一次求解从主线程搬进线程。
 *
 * ```
 * workerData: { document, workspaceId, caseName? / caseNames?, femrsModule, specializationIds }
 *   → 构造最小求解环境（solve-service.ts）
 *   → service.open(document)
 *   → service.run({ onLog })            // 每条日志立刻 postMessage 出去
 *   → { type:'result', run } | { type:'error', code, message }
 * ```
 *
 * ## 为什么这里不吞异常
 *
 * worker 里抛出去的异常只会变成主线程的 `exit` 事件（`code !== 0` 时主线程只能
 * 说"worker 崩了"），用户看不到"缺哪个产物、文档哪里坏了"。所以每一步都包在
 * `try/catch` 里，把**可操作原文**作为 `error` 消息发回去：
 *
 *  - 环境/内核问题 → `wasm-missing`（说清路径与怎么构建）；
 *  - `workerData` 形状错 → `worker-input-invalid`（主线程与本文件版本不一致）；
 *  - 特化对不上 → `worker-specialization-missing`（等价性无法保证）；
 *  - `open()` 拒绝 → `document-invalid`；
 *  - `run()` 失败 → `solve-failed`。
 *
 * ## 一次一个 worker
 *
 * 本文件只处理一次求解，不监听新任务、不复用。取消 = 主线程 `terminate()`，
 * 所以这里**不需要**处理"中断"消息：WASM 求解是同步的，线程被杀就是唯一的
 * 中途停止方式（见 ADR-0034）。
 */

import { parentPort, workerData } from 'node:worker_threads'

import type { AnalysisRun, SolveLogEntry } from '@building-in-one/bio-plugin-struct-workbench'

import { assertSolveSpecializations, createSolveService } from './solve-service.ts'
import type { SolveService } from './solve-service.ts'
import {
  SOLVE_WORKER_DOCUMENT_INVALID,
  SOLVE_WORKER_INPUT_INVALID,
  SOLVE_WORKER_SOLVE_FAILED,
  SOLVE_WORKER_WASM_MISSING,
  parseSolveWorkerInput,
} from './solve-worker-protocol.ts'
import type { SolveWorkerMessage } from './solve-worker-protocol.ts'

/** 任意异常 → 一行可读文本（`String` 对畸形对象可能抛，这里不冒险）。 */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

/** worker 里没有 `parentPort` 说明它被当成普通模块 import 了：立刻说清。 */
const parent = parentPort
if (parent === null) {
  throw new Error(
    'solve-worker.ts 只能作为 worker_threads 的入口运行：' +
      '请用 new Worker(new URL("./solve-worker.ts", import.meta.url)) 启动，不要直接 import。',
  )
}
/** 收窄后的通道（上面已挡掉 null；闭包要的是非空类型）。 */
const port = parent

function post(message: SolveWorkerMessage): void {
  port.postMessage(message)
}

/** 发一条求解日志；日志是观测层，postMessage 失败不该改变求解结论。 */
function postLog(entry: SolveLogEntry): void {
  try {
    post({ type: 'log', entry })
  } catch {
    // 见上：观测失败不改变求解。
  }
}

async function main(): Promise<void> {
  const startedAt = performance.now()
  let input
  try {
    input = parseSolveWorkerInput(workerData)
  } catch (error) {
    post({ type: 'error', code: SOLVE_WORKER_INPUT_INVALID, message: messageOf(error) })
    return
  }

  let service: SolveService | undefined
  try {
    service = await createSolveService({
      ...(input.femrsModule === undefined ? {} : { modulePath: input.femrsModule }),
      ...(input.femrsSidecarBin === undefined
        ? {}
        : { sidecarBinaryPath: input.femrsSidecarBin }),
      ...(input.specializations === undefined
        ? {}
        : { specializations: input.specializations }),
    })
    assertSolveSpecializations(service, input.specializationIds)
  } catch (error) {
    if (service !== undefined) {
      await service.close().catch(() => {})
    }
    const code =
      typeof (error as { code?: unknown }).code === 'string'
        ? String((error as { code: string }).code)
        : SOLVE_WORKER_WASM_MISSING
    post({ type: 'error', code, message: messageOf(error) })
    return
  }
  const initialNative = service.nativeStatus
  let lastNativeStatusJson = JSON.stringify(initialNative)
  /**
   * 原生 sidecar 超时后会在下一次请求时自动重启；PID / session 随之变化。
   * 每次状态变化都回传主线程，避免 `record.nativePid` 永远停留在首次 ready
   * 的旧进程上（超时强杀时会杀错 / 杀不到当前 sidecar）。
   */
  const postNativeStatusIfChanged = (): void => {
    try {
      const native = service.nativeStatus
      const snapshot = JSON.stringify(native)
      if (snapshot === lastNativeStatusJson) return
      lastNativeStatusJson = snapshot
      post({ type: 'native-status', native })
    } catch {
      // 状态回传是观测 / 清理辅助，失败不影响求解结论。
    }
  }
  // 主线程取消 / 结束时先请 worker 关闭原生子进程（在 worker 内 kill + reap），
  // 避免直接 terminate 线程把 ChildProcess 句柄拆掉后留下僵尸 / 孤儿。
  let shuttingDown = false
  port.on('message', (message: unknown) => {
    if (
      typeof message === 'object' &&
      message !== null &&
      (message as { type?: unknown }).type === 'shutdown'
    ) {
      shuttingDown = true
      postNativeStatusIfChanged()
      void service
        .close()
        .catch(() => {})
        .finally(() => {
          try {
            post({ type: 'shutdown-ack' })
          } catch {
            // 主线程已离开：ack 只是协作信号。
          }
        })
    }
  })
  try {
    post({ type: 'ready', loadMs: performance.now() - startedAt, native: initialNative })

    // `open()` 拒绝 = 文档层面算不了（版本门已在主线程过；这里再挡一次不自洽）。
    try {
      service.service.open(input.document)
    } catch (error) {
      if (shuttingDown) return
      post({ type: 'error', code: SOLVE_WORKER_DOCUMENT_INVALID, message: messageOf(error) })
      return
    }

    let run: AnalysisRun
    try {
      run = await service.service.run({
        ...(input.caseName === undefined ? {} : { caseName: input.caseName }),
        ...(input.caseNames === undefined ? {} : { caseNames: input.caseNames }),
        onLog: (entry) => {
          postLog(entry)
          postNativeStatusIfChanged()
        },
      })
    } catch (error) {
      if (shuttingDown) return
      postNativeStatusIfChanged()
      post({ type: 'error', code: SOLVE_WORKER_SOLVE_FAILED, message: messageOf(error) })
      return
    }

    if (shuttingDown) return
    postNativeStatusIfChanged()
    post({ type: 'result', run })
  } finally {
    // 正常结束 / 失败都先关闭原生子进程；强制 terminate 由主线程按 ready.native.pid 兜底。
    await service.close().catch(() => {})
  }
}

await main()
