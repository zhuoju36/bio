/**
 * 本地 **Node sidecar** 求解入口（P164 阶段 A）。
 *
 * ```
 * stdin 一行 solve.request
 *   → createSolveService(femrsModule)  // 与 worker 完全同一份装配
 *   → open(document)
 *   → run({ onLog })                   // 每条日志立刻写一行 log
 *   → result | error
 * ```
 *
 * ## 为什么是子进程而不是线程
 *
 * 阶段 A 的目标不是"比 worker 快"，而是把求解的执行位置做成**可替换的后端**：
 * 子进程的 stdout 只走 NDJSON 协议，原生 Rust sidecar / 远程服务将来可以复用同一套
 * 消息语义（`docs/roadmap-solve-backends.md`）。本文件只负责 Node 版。
 *
 * ## 绝不污染 stdout
 *
 * stdout 是协议通道。任何依赖里的 `console.log` 都会插进 NDJSON 中间，主进程只能
 * 判成协议错误。所以本文件把 `console.log/info/debug` 重定向到 stderr，并在
 * stderr 只写"未预期异常"这类真正的致命信息。
 *
 * ## 一次一个请求、没有部分结果
 *
 * 一个子进程只处理一次求解。取消 = 主进程 SIGTERM / SIGKILL，这与 worker 的
 * `terminate()` 同一语义：WASM 求解在同步段内没有协作式中断点，因此取消后
 * **没有部分结果**（详见 `docs/solve-sidecar.md`）。
 *
 * ## 退出前必须冲刷 stdout
 *
 * result 可能接近 10 MB。`process.exit()` 会截断尚未刷出的管道数据，所以每个
 * 终止路径都先 `await writeMessage()`（写回调 = 数据已交给内核），再退出。
 */

import type { AnalysisRun } from '@building-in-one/bio-plugin-struct-workbench'

import {
  SOLVE_SIDECAR_MAX_LINE_CHARS,
  SOLVE_SIDECAR_PROTOCOL_INVALID,
  encodeSolveMessage,
  messageOf,
  parseSolveSidecarRequestLine,
} from './solve-sidecar-protocol.ts'
import type { SolveSidecarMessage, SolveSidecarRequest } from './solve-sidecar-protocol.ts'
import { assertSolveSpecializations, createSolveService } from './solve-service.ts'
import type { SolveService } from './solve-service.ts'
import {
  SOLVE_WORKER_DOCUMENT_INVALID,
  SOLVE_WORKER_SOLVE_FAILED,
  SOLVE_WORKER_WASM_MISSING,
} from './solve-worker-protocol.ts'

/** 取消标记：SIGTERM/SIGINT 到达后不再写任何协议行（包括 result）。 */
let cancelled = false
/** 当前求解服务（含原生 femrs 子进程）；信号 / 退出路径必须关闭它，避免孤儿。 */
let activeService: SolveService | undefined
/** 最近一次上报给主进程的 native 状态快照（避免重复的 native-status 消息）。 */
let lastNativeStatusJson = ''

/**
 * 保护协议通道。
 *
 * 只重定向 stdout 上的常规日志；`console.error/warn` 本来就写 stderr，保持原样。
 * 另外吞掉 stdout 的 EPIPE：主进程取消后会先关管道，那不是本进程的错误。
 */
function installProtocolGuards(): void {
  const toStderr = (...args: unknown[]): void => {
    console.error(...args)
  }
  console.log = toStderr
  console.info = toStderr
  console.debug = toStderr
  process.stdout.on('error', () => {
    // 主进程已经走了：没有对端可写，静默退出即可（下面会因 EPIPE / 信号结束）。
  })
  process.stdin.on('error', () => {
    // stdin 被对端关闭同样不影响已经拿到的请求；读取函数自己会报错。
  })
}

/** SIGTERM/SIGINT：直接退出，绝不在取消之后再写 result。 */
function installSignalHandlers(): void {
  const exitNow = (): void => {
    // 取消前先上报当前 native 状态（含可能刚重启的 PID）；父进程随后按
    // SIGTERM 清理，需要最后一个非 null PID 兜底。
    postNativeStatusIfChanged()
    cancelled = true
    // 先关闭原生 femrs 子进程（可能正在阻塞求解，shutdown 会超时后强杀），
    // 再退出；父进程另有宽限期后 SIGKILL 的兜底（并在收到 ready.native.pid 时
    // 按其兜底清理）。
    void (activeService?.close() ?? Promise.resolve()).finally(() => process.exit(0))
  }
  process.on('SIGTERM', exitNow)
  process.on('SIGINT', exitNow)
}

/**
 * 读 stdin 里的**恰好一个**请求。
 *
 * 支持两种写法（与协议文档一致）：以换行结尾的一行 JSON，或直接给一整段 JSON。
 * 读到第一个非空行就返回；若先等到 EOF，则把缓冲内容当作整段 JSON。
 */
function readRequestText(): Promise<string> {
  return new Promise<string>((resolveRequest, rejectRequest) => {
    let buffer = ''
    let settled = false
    let cleanup = (): void => {}

    const finish = (text: string): void => {
      if (settled) return
      settled = true
      cleanup()
      resolveRequest(text)
    }
    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      cleanup()
      rejectRequest(error)
    }
    const scanLines = (): void => {
      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '')
        buffer = buffer.slice(newline + 1)
        if (line.trim() !== '') {
          finish(line)
          return
        }
        newline = buffer.indexOf('\n')
      }
      if (buffer.length > SOLVE_SIDECAR_MAX_LINE_CHARS) {
        fail(
          new Error(
            `solve-sidecar 收到的请求超过 ${SOLVE_SIDECAR_MAX_LINE_CHARS} 字符上限：` +
              '拒绝读取（避免一方 bug 把内存吃满）。请缩小文档或先改用 worker 后端。',
          ),
        )
      }
    }
    const onData = (chunk: Buffer | string): void => {
      buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      scanLines()
    }
    const onEnd = (): void => {
      const text = buffer.trim()
      if (text !== '') {
        finish(text)
        return
      }
      fail(
        new Error(
          'solve-sidecar 没有收到求解请求：stdin 为空。' +
            '主进程必须写一行 {type:"solve.request", …} 的 JSON；协议见 docs/solve-sidecar.md。',
        ),
      )
    }
    const onError = (error: Error): void => {
      fail(new Error(`solve-sidecar 读取 stdin 失败：${error.message}`))
    }

    cleanup = (): void => {
      process.stdin.off('data', onData)
      process.stdin.off('end', onEnd)
      process.stdin.off('error', onError)
      process.stdin.pause()
      // 一行请求之后不再需要 stdin；把它关掉，避免这个句柄把进程钉住。
      try {
        process.stdin.destroy()
      } catch {
        // 已经结束。
      }
    }

    process.stdin.setEncoding('utf8')
    process.stdin.on('data', onData)
    process.stdin.on('end', onEnd)
    process.stdin.on('error', onError)
  })
}

/** 写一条协议消息并等待它真正进入管道（成功后由调用方退出）。 */
function writeMessage(message: SolveSidecarMessage): Promise<void> {
  const line = encodeSolveMessage(message)
  return new Promise<void>((resolveWrite, rejectWrite) => {
    process.stdout.write(line, (error?: Error | null) => {
      if (error !== null && error !== undefined) rejectWrite(error)
      else resolveWrite()
    })
  })
}

/** 写一条日志：观测层失败（EPIPE 等）不改变求解结论，也不该拖垮进程。 */
function writeLog(message: SolveSidecarMessage): void {
  if (cancelled) return
  try {
    process.stdout.write(encodeSolveMessage(message))
  } catch {
    // 对端已关闭：让求解自然结束，主进程会按取消 / 崩溃处理。
  }
}

/** 原生 sidecar 自动重启后 PID / session 变化时，把当前状态回传主进程。 */
function postNativeStatusIfChanged(): void {
  const service = activeService
  if (service === undefined) return
  try {
    const native = service.nativeStatus
    const snapshot = JSON.stringify(native)
    if (snapshot === lastNativeStatusJson) return
    lastNativeStatusJson = snapshot
    writeLog({ type: 'native-status', native })
  } catch {
    // 状态回传是观测 / 清理辅助，失败不影响求解结论。
  }
}

/** 发一条可操作错误，冲刷后正常退出（错误本身已通过协议送达）。 */
async function failWith(code: string, error: unknown): Promise<void> {
  postNativeStatusIfChanged()
  try {
    await writeMessage({ type: 'error', code, message: messageOf(error) })
  } catch (writeError) {
    console.error(`[solve-sidecar] 写错误消息失败：${messageOf(writeError)}`)
  }
  await activeService?.close().catch(() => {})
  process.exit(0)
}

async function main(): Promise<void> {
  installSignalHandlers()

  const startedAt = performance.now()
  let request: SolveSidecarRequest
  try {
    request = parseSolveSidecarRequestLine(await readRequestText())
  } catch (error) {
    // 请求畸形是协议错误：主进程必须收到一条带原因的 error，而不是无解释退出。
    await failWith(SOLVE_SIDECAR_PROTOCOL_INVALID, error)
    return
  }

  let service: SolveService
  try {
    service = await createSolveService({
      ...(request.femrsModule === undefined ? {} : { modulePath: request.femrsModule }),
      ...(request.femrsSidecarBin === undefined
        ? {}
        : { sidecarBinaryPath: request.femrsSidecarBin }),
      ...(request.specializations === undefined
        ? {}
        : { specializations: request.specializations }),
    })
    // 立即登记为 activeService，避免 assertSolveSpecializations 失败时泄漏已启动的原生子进程。
    activeService = service
    assertSolveSpecializations(service, request.specializationIds, '求解 sidecar')
  } catch (error) {
    const code =
      typeof (error as { code?: unknown }).code === 'string'
        ? String((error as { code: string }).code)
        : SOLVE_WORKER_WASM_MISSING
    await failWith(code, error)
    return
  }
  const initialNative = service.nativeStatus
  lastNativeStatusJson = JSON.stringify(initialNative)

  // ready 之后才 open：主进程用 loadMs 区分"内核没装好"与"文档算不了"。
  try {
    await writeMessage({
      type: 'ready',
      loadMs: performance.now() - startedAt,
      native: initialNative,
    })
  } catch (error) {
    // 父进程已经关闭管道：没有接收方，直接退出。
    console.error(`[solve-sidecar] 写 ready 失败：${messageOf(error)}`)
    await activeService?.close().catch(() => {})
    process.exit(0)
  }

  try {
    service.service.open(request.document)
  } catch (error) {
    await failWith(SOLVE_WORKER_DOCUMENT_INVALID, error)
    return
  }

  let run: AnalysisRun
  try {
    run = await service.service.run({
      ...(request.caseName === undefined ? {} : { caseName: request.caseName }),
      ...(request.caseNames === undefined ? {} : { caseNames: request.caseNames }),
      onLog: (entry) => {
        writeLog({ type: 'log', entry })
        postNativeStatusIfChanged()
      },
    })
  } catch (error) {
    await failWith(SOLVE_WORKER_SOLVE_FAILED, error)
    return
  }

  // 取消后不再写 result：主进程已按 solve-cancelled 结束本次请求，迟到的结果
  // 只会制造"取消成功了却又有结果"的歧义。
  if (cancelled) {
    await activeService?.close().catch(() => {})
    process.exit(0)
  }

  try {
    postNativeStatusIfChanged()
    await writeMessage({ type: 'result', run })
  } catch (error) {
    console.error(`[solve-sidecar] 写结果失败：${messageOf(error)}`)
    await activeService?.close().catch(() => {})
    process.exit(1)
  }
  await activeService?.close().catch(() => {})
  process.exit(0)
}

installProtocolGuards()
try {
  await main()
} catch (error) {
  // 走到这里说明是未预期异常（已覆盖各阶段的错误分支）；stderr 留完整原因，
  // stdout 不再写协议，退出码非 0 供主进程判成崩溃。
  console.error(`[solve-sidecar] 未预期异常：${messageOf(error)}`)
  process.exit(1)
}
