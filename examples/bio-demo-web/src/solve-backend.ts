/**
 * 求解后端的**统一接口**（P164 阶段 A）。
 *
 * ## 为什么现在就要一层接口
 *
 * 求解的执行位置要变三次（见 `docs/roadmap-solve-backends.md`）：
 *
 *  1. 现在：Node `worker_threads` + femrs wasm；
 *  2. P164 阶段 A：本地 **Node 子进程**（sidecar，NDJSON 走 stdin/stdout）；
 *  3. 之后：**原生 Rust sidecar**，再之后是远程求解服务。
 *
 * 如果 `server.ts` 直接依赖 `SolveWorkerRegistry`，每次换执行位置都要改一遍 HTTP
 * 层。这层接口把"主线程手里有哪些在途求解、怎么取消、怎么取数量"收敛成一组
 * 方法，换后端只换实现，HTTP 契约（`/api/solve*`、409 / 504 / 取消行）不变。
 *
 * ## 这一层**不做**路由
 *
 * 当前由环境变量显式选择（`server.ts`）；将来"按模型规模 / 内存估算自动选后端"
 * 属于路由层，不在本接口里。接口只描述一个后端能做什么，不描述"该选谁"。
 *
 * ## 为什么 `start()` 返回的 job 形状与 worker 完全一致
 *
 * 取消、并发 409、无泄漏断言都建立在同一个 job 形状上（`solveId` / `promise` /
 * `cancel` / `active`）。sidecar 只是把"线程"换成"子进程"；如果它换一套 job
 * 形状，`/api/solve/cancel` 与流式端点就要写两份。
 */

import { readFileSync } from 'node:fs'
import type { AnalysisRun, SolveLogEntry } from '@building-in-one/bio-plugin-struct-workbench'

import type { SolveNativeStatus, SolveWorkerInput } from './solve-worker-protocol.ts'

/**
 * 求解后端失败；`code` 是稳定英文标识，HTTP 层据此映射状态码。
 *
 * 名字带 `Backend` 而不带 `Worker`：同一个类同时服务 worker 与 sidecar，
 * `sidecar-crashed` / `worker-crashed` 都是它的实例。旧名 `SolveWorkerError`
 * 在 `solve-worker-runner.ts` 里保留为别名（不破坏已有引用与测试）。
 */
export class SolveBackendError extends Error {
  override readonly name = 'SolveBackendError'
  /** 稳定英文错误码（`solve-cancelled` / `solve-timeout` / `wasm-missing` …）。 */
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/** 后端侧观测回调：日志逐条转发；`ready` 只用于启动开销测量。 */
export interface SolveBackendHooks {
  readonly onLog?: (entry: SolveLogEntry) => void
  /**
   * 环境就绪（内核已加载）。
   *
   * 口径：**该后端自己报告的**就绪耗时。worker 是主线程从 spawn 到收到 ready
   * 的墙钟；sidecar 是子进程从入口开始到写完 ready 的墙钟（不含 Node 启动，
   * 那部分由子进程外的测量补）。两者都只用于观测，不参与求解语义。
   */
  readonly onReady?: (info: { readonly loadMs: number }) => void
  /**
   * 求解宿主的原生 femrs 后端状态（`ready.native`；含 PID / 协议版本 / 能力 /
   * 握手失败原因）。只用于诊断展示与强制终止时兜底清理子进程。
   */
  readonly onNative?: (status: SolveNativeStatus) => void
}

/** 一次在途求解。与 worker 的 job 同形，HTTP 层不需要知道后端类型。 */
export interface SolveBackendJob {
  readonly solveId: string
  /** 结果或失败；`code` 为 `solve-cancelled` 时表示被主动取消。 */
  readonly promise: Promise<AnalysisRun>
  /**
   * 终止本次求解并以 `solve-cancelled` 结束。
   *
   * 返回的 Promise 在后端真的释放后 resolve；重复调用幂等。
   * 已结束的请求返回 `false`（调用方据此回 404，而不是假装取消成功）。
   */
  cancel(reason?: string): Promise<boolean>
  /** 是否仍在途（后端进程 / 线程尚未释放）。 */
  readonly active: boolean
}

/**
 * 一个求解后端。
 *
 * `SolveWorkerRegistry` 与 `SolveSidecarBackend` 都在结构上满足它；`server.ts`
 * 只持有这个类型。方法语义见各自的实现与 `SolveBackendJob`。
 */
export interface SolveBackend {
  /**
   * 启动一次求解。
   *
   * 不在实现里判断"是否已有在途求解"：那是 HTTP 层的并发语义（409 错误体只在
   * `solve-in-progress.ts` 写一份）。后端只如实报告 `isRunning()`。
   */
  start(input: SolveWorkerInput, hooks?: SolveBackendHooks): SolveBackendJob
  /** 取消一次在途求解；未知 / 已结束返回 `false`。 */
  cancel(solveId: string, reason?: string): Promise<boolean>
  /** 是否正在求解（并发 409 的判据）。 */
  isRunning(): boolean
  /** 在途求解数（无泄漏断言：每次请求结束后必须归零）。 */
  readonly activeCount: number
  /** 在途求解的 id（诊断 / 测试用）。 */
  solveIds(): readonly string[]
  /** 按 id 找在途请求；未知 / 已结束返回 `undefined`。 */
  get(solveId: string): SolveBackendJob | undefined
}

/** 求解运行时：`worker`（默认，worker_threads）或 `sidecar`（本地 Node 子进程）。 */
export type SolveRuntime = 'worker' | 'sidecar'

/** 主环境变量名。 */
export const SOLVE_RUNTIME_ENV = 'SOLVE_RUNTIME'
/**
 * 别名：与既有 `BIO_*` 环境变量（`BIO_DATA_DIR` / `BIO_PROFILE` …）保持同一前缀，
 * 方便部署配置。`SOLVE_RUNTIME` 优先，别名只在主变量缺省时生效。
 */
export const SOLVE_RUNTIME_ENV_ALIAS = 'BIO_SOLVE_RUNTIME'

/**
 * 解析运行时选择。
 *
 * - 都不设 / 空串 → `worker`（默认，保持既有行为）；
 * - 非法值 → **抛可操作错误**，不静默退回 worker：部署方写了 `sidecar` 却拼错，
 *   如果悄悄按 worker 算，用户会以为"sidecar 已经生效"。
 */
export function resolveSolveRuntime(
  env: Readonly<Record<string, string | undefined>> = process.env,
): SolveRuntime {
  const raw = env[SOLVE_RUNTIME_ENV] ?? env[SOLVE_RUNTIME_ENV_ALIAS]
  if (raw === undefined || raw.trim() === '') return 'worker'
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'worker' || normalized === 'sidecar') return normalized
  throw new Error(
    `求解后端环境变量 ${SOLVE_RUNTIME_ENV}（或别名 ${SOLVE_RUNTIME_ENV_ALIAS}）的值` +
      `「${raw}」无效：只接受 worker 或 sidecar。` +
      '不指定时默认 worker（worker_threads）；显式选择 sidecar 时不会静默回退到 worker。' +
      '详见 docs/solve-sidecar.md。',
  )
}

/** 启动日志里的完整描述（说清执行位置与传输方式）。 */
export function solveRuntimeLabel(runtime: SolveRuntime): string {
  return runtime === 'sidecar'
    ? 'sidecar（本地 Node 子进程，NDJSON / stdin-stdout）'
    : 'worker（worker_threads，femrs wasm）'
}

/** 取消 / 断开消息里的简短称呼（"后台求解（…）已终止"）。 */
export function solveRuntimeProcessLabel(runtime: SolveRuntime): string {
  return runtime === 'sidecar' ? 'sidecar 子进程' : 'worker 线程'
}

/**
 * `solveId`：稳定、可放进 URL、不暴露内部计数器起点。
 *
 * 两种后端共用同一格式：客户端只看"这个 id 属于哪次求解"，不需要知道后端。
 */
export function nextSolveJobId(sequence: number): string {
  return `solve-${Date.now().toString(36)}-${sequence.toString(36)}`
}

/**
 * 兜底清理宿主里的原生 femrs 子进程（worker / 求解 sidecar 被强制终止时）。
 *
 * 宿主正常退出会先 `close()` 原生后端；这里处理的只是"宿主来不及清理"的
 * 路径（terminate / SIGKILL / 超时）。进程已退出（ESRCH）不是错误。
 */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolveWait) => {
    setTimeout(resolveWait, ms)
  })
}

/**
 * 读取进程启动身份指纹（Linux `/proc/<pid>/stat` 第 22 字段 `starttime`）。
 *
 * 用于强杀原生子进程前核验目标进程仍是当初登记的那一个，防止原进程早已退出、
 * OS 将同一整型 PID 复用给无关进程后遭到误杀（ADR-0079 A-14）。
 * 非 Linux 平台或进程已退出时返回 `null`。
 */
export function readProcessIdentity(pid: number | null): string | null {
  if (pid === null || !Number.isInteger(pid) || pid <= 0) return null
  if (process.platform !== 'linux') return null
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    // 进程名 comm 可能包含空格和括号，因此从最后一个 ')' 之后切字段。
    const closeParen = stat.lastIndexOf(')')
    if (closeParen < 0) return null
    const fields = stat.slice(closeParen + 2).trim().split(/\s+/)
    // ')' 后第 1 项为 field #3 (state)，第 20 项（下标 19）为 field #22 (starttime)。
    const startTime = fields[19]
    return typeof startTime === 'string' && startTime.length > 0 ? startTime : null
  } catch {
    return null
  }
}

export async function killNativeProcessBestEffort(
  pid: number | null,
  subject = '原生 femrs 子进程',
  expectedIdentity: string | null = null,
): Promise<void> {
  if (pid === null || !Number.isInteger(pid) || pid <= 0) return
  if (expectedIdentity !== null) {
    const currentIdentity = readProcessIdentity(pid)
    if (currentIdentity === null || currentIdentity !== expectedIdentity) return
  }
  try {
    process.kill(pid, 'SIGTERM')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ESRCH') return
    console.warn(`[bio-demo] 终止${subject}（pid=${pid}）失败（可能已经退出）`, error)
    return
  }
  // 等它真的退出（最多 1 秒），再 SIGKILL 兜底；父进程结算前不能只"发过信号"。
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (!processAlive(pid)) return
    if (expectedIdentity !== null && readProcessIdentity(pid) !== expectedIdentity) return
    await wait(20)
  }
  if (expectedIdentity !== null && readProcessIdentity(pid) !== expectedIdentity) return
  try {
    process.kill(pid, 'SIGKILL')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ESRCH') {
      console.warn(`[bio-demo] 强制终止${subject}（pid=${pid}）失败（可能已经退出）`, error)
    }
  }
}
