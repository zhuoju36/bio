/**
 * 隔离 Worker 管理器与沙箱执行器。
 *
 * 负责：
 * - 输入校验（源码长度、白名单包、超时范围）；
 * - 懒启动独立 Node `worker_threads.Worker`（带 `resourceLimits` 内存上限）；
 * - 串行队列防并发串台；
 * - 硬超时强杀 `worker.terminate()` 与异常/OOM 后自动重建干净 Worker；
 * - 宿主侧二次输出字节截断（纵深防御）。
 */

import { Worker } from 'node:worker_threads'

import { BIO_PYTHON_BOOTSTRAP } from './bridge-python.ts'
import { inspectPyodideRuntime } from './runtime.ts'
import {
  ALLOWED_PACKAGES,
  DEFAULT_CONTEXT_SCOPES,
  SANDBOX_LIMITS,
} from './types.ts'
import type {
  PyodideRuntimeStatus,
  PythonAllowedPackage,
  PythonContextProvider,
  PythonContextScope,
  PythonContextSnapshot,
  PythonRunAnalysisInput,
  PythonRunAnalysisOutput,
  PythonSandboxErrorCode,
} from './types.ts'
import { PYODIDE_WORKER_SOURCE } from './worker-source.ts'

export interface PythonSandboxRunnerOptions {
  readonly runtimeDir?: string
  readonly version?: string
  readonly defaultTimeoutMs?: number
  readonly enableNumpy?: boolean
  readonly maxOldGenerationSizeMb?: number
  readonly maxYoungGenerationSizeMb?: number
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly allowPackageFallback?: boolean
  readonly contextProvider?: PythonContextProvider
  /** 仅用于单元测试注入自定义 Worker 脚本（验证超时强杀、崩溃恢复、内存上限等）。 */
  readonly workerScript?: string
}

interface WorkerPayload {
  readonly ok?: boolean
  readonly stdout?: string
  readonly stderr?: string
  readonly result?: unknown
  readonly truncated?: boolean
  readonly error?: {
    readonly code?: PythonSandboxErrorCode
    readonly message?: string
    readonly traceback?: string
  }
}

interface PendingJob {
  readonly id: number
  readonly resolve: (payload: WorkerPayload) => void
}

function truncateUtf8(text: string, maxBytes: number): { value: string; truncated: boolean } {
  const buf = Buffer.from(text, 'utf8')
  if (buf.byteLength <= maxBytes) return { value: text, truncated: false }
  return {
    value: buf.subarray(0, maxBytes).toString('utf8').replace(/\uFFFD+$/, ''),
    truncated: true,
  }
}

function clampTimeoutMs(requested: number | undefined, fallback: number): number {
  const raw = requested ?? fallback
  if (!Number.isFinite(raw)) return fallback
  return Math.min(SANDBOX_LIMITS.maxTimeoutMs, Math.max(SANDBOX_LIMITS.minTimeoutMs, Math.trunc(raw)))
}

function isOutOfMemoryError(err: unknown): boolean {
  if (err && typeof err === 'object' && 'code' in err) {
    if ((err as { code?: unknown }).code === 'ERR_WORKER_OUT_OF_MEMORY') return true
  }
  const msg = err instanceof Error ? err.message : String(err)
  return /ERR_WORKER_OUT_OF_MEMORY|out of memory|heap limit/i.test(msg)
}

export class PythonSandboxRunner {
  private readonly options: PythonSandboxRunnerOptions
  private contextProvider: PythonContextProvider | undefined
  private worker: Worker | null = null
  private pending: PendingJob | null = null
  private nextJobId = 1
  private queue: Promise<void> = Promise.resolve()
  private disposed = false

  constructor(options: PythonSandboxRunnerOptions = {}) {
    this.options = options
    this.contextProvider = options.contextProvider
  }

  /** 更新或注入只读上下文快照提供方。 */
  setContextProvider(provider: PythonContextProvider | undefined): void {
    this.contextProvider = provider
  }

  /** 查询当前本地 Pyodide 运行时可用状态。 */
  getRuntimeStatus(): PyodideRuntimeStatus {
    return inspectPyodideRuntime({
      ...(this.options.version === undefined ? {} : { version: this.options.version }),
      ...(this.options.runtimeDir === undefined ? {} : { configRuntimeDir: this.options.runtimeDir }),
      ...(this.options.env === undefined ? {} : { env: this.options.env }),
      ...(this.options.allowPackageFallback === undefined
        ? {}
        : { allowPackageFallback: this.options.allowPackageFallback }),
    })
  }

  /** 执行只读 Python 分析脚本（`python.run_analysis` 核心入口）。 */
  async runAnalysis(input: PythonRunAnalysisInput): Promise<PythonRunAnalysisOutput> {
    const startedAt = Date.now()
    if (this.disposed) {
      return {
        ok: false,
        source: 'python-sandbox',
        durationMs: 0,
        stdout: '',
        stderr: '',
        error: {
          code: 'runtime-unavailable',
          message: 'Python 沙箱已释放，无法继续执行。',
        },
      }
    }

    // 1. 输入校验
    if (typeof input.code !== 'string' || input.code.trim().length === 0) {
      return {
        ok: false,
        source: 'python-sandbox',
        durationMs: 0,
        stdout: '',
        stderr: '',
        error: {
          code: 'invalid-input',
          message: 'code 必须是非空 Python 源码字符串。',
        },
      }
    }
    const codeBytes = Buffer.byteLength(input.code, 'utf8')
    if (codeBytes > SANDBOX_LIMITS.maxCodeBytes) {
      return {
        ok: false,
        source: 'python-sandbox',
        durationMs: 0,
        stdout: '',
        stderr: '',
        error: {
          code: 'invalid-input',
          message: `Python 源码超过长度上限（${codeBytes} > ${SANDBOX_LIMITS.maxCodeBytes} 字节）。`,
        },
      }
    }

    const packages: PythonAllowedPackage[] = []
    if (input.packages !== undefined) {
      for (const pkg of input.packages) {
        if (!ALLOWED_PACKAGES.includes(pkg)) {
          return {
            ok: false,
            source: 'python-sandbox',
            durationMs: 0,
            stdout: '',
            stderr: '',
            error: {
              code: 'invalid-input',
              message: `不允许加载非白名单包 "${String(pkg)}"；当前仅允许：${ALLOWED_PACKAGES.join(', ')}。`,
            },
          }
        }
        if (pkg === 'numpy' && this.options.enableNumpy === false) {
          return {
            ok: false,
            source: 'python-sandbox',
            durationMs: 0,
            stdout: '',
            stderr: '',
            error: {
              code: 'invalid-input',
              message: '当前配置已禁用 numpy；请在「设置 → Python 沙箱」开启 enableNumpy。',
            },
          }
        }
        if (!packages.includes(pkg)) packages.push(pkg)
      }
    }

    const defaultTimeout = clampTimeoutMs(
      this.options.defaultTimeoutMs,
      SANDBOX_LIMITS.defaultTimeoutMs,
    )
    const timeoutMs = clampTimeoutMs(input.timeoutMs, defaultTimeout)

    // 2. 运行时可用性检查（未注入测试 Worker 时必须真实存在本地 Pyodide）
    let runtimeDir = ''
    if (this.options.workerScript === undefined) {
      const status = this.getRuntimeStatus()
      if (!status.ready) {
        return {
          ok: false,
          source: 'python-sandbox',
          durationMs: Date.now() - startedAt,
          stdout: '',
          stderr: '',
          error: {
            code: 'runtime-unavailable',
            message:
              status.actionableHint ??
              'Pyodide 运行时未就绪，请在「设置 → Python 沙箱」下载或配置 BIO_PYODIDE_DIR。',
          },
        }
      }
      runtimeDir = status.runtimeDir
    }

    // 3. 构造只读上下文快照
    const scopes: readonly PythonContextScope[] =
      input.context && input.context.length > 0 ? input.context : DEFAULT_CONTEXT_SCOPES
    let snapshot: PythonContextSnapshot = {}
    if (this.contextProvider !== undefined) {
      try {
        snapshot = await this.contextProvider(scopes)
      } catch (err) {
        return {
          ok: false,
          source: 'python-sandbox',
          durationMs: Date.now() - startedAt,
          stdout: '',
          stderr: '',
          error: {
            code: 'runtime-error',
            message: `获取只读上下文快照失败：${err instanceof Error ? err.message : String(err)}`,
          },
        }
      }
    }

    let contextJson = '{}'
    try {
      contextJson = JSON.stringify(snapshot ?? {})
    } catch (err) {
      return {
        ok: false,
        source: 'python-sandbox',
        durationMs: Date.now() - startedAt,
        stdout: '',
        stderr: '',
        error: {
          code: 'runtime-error',
          message: `上下文快照无法序列化为 JSON：${err instanceof Error ? err.message : String(err)}`,
        },
      }
    }

    // 4. 串行排队进入隔离 Worker 执行
    return this.enqueue(async () => {
      const execStart = Date.now()
      const payload = await this.executeInWorker({
        runtimeDir,
        code: input.code,
        contextJson,
        packages,
        mode: 'analysis',
        timeoutMs,
      })
      return this.normalizeOutput(payload, Date.now() - execStart)
    })
  }

  /** 终止当前 Worker 并释放资源。 */
  async dispose(): Promise<void> {
    this.disposed = true
    await this.terminateWorker('Python 沙箱已关闭。')
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task)
    this.queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  private spawnWorker(runtimeDir: string): Worker {
    const script = this.options.workerScript ?? PYODIDE_WORKER_SOURCE
    const maxOld = this.options.maxOldGenerationSizeMb ?? SANDBOX_LIMITS.defaultMaxOldGenMb
    const maxYoung = this.options.maxYoungGenerationSizeMb ?? SANDBOX_LIMITS.defaultMaxYoungGenMb

    const worker = new Worker(script, {
      eval: true,
      workerData: {
        runtimeDir,
        bootstrapPython: BIO_PYTHON_BOOTSTRAP,
        limits: {
          maxStdoutBytes: SANDBOX_LIMITS.maxStdoutBytes,
          maxStderrBytes: SANDBOX_LIMITS.maxStderrBytes,
          maxResultJsonBytes: SANDBOX_LIMITS.maxResultJsonBytes,
          maxBatchOps: SANDBOX_LIMITS.maxBatchOps,
        },
      },
      resourceLimits: {
        maxOldGenerationSizeMb: maxOld,
        maxYoungGenerationSizeMb: maxYoung,
      },
    })

    worker.on('message', (msg: { id?: number; payload?: WorkerPayload }) => {
      if (this.pending !== null && msg && msg.id === this.pending.id) {
        const job = this.pending
        this.pending = null
        job.resolve(msg.payload ?? { ok: false, error: { code: 'runtime-error', message: 'Empty worker response' } })
      }
    })

    worker.on('error', (err) => {
      if (this.worker !== worker) return
      const code: PythonSandboxErrorCode = isOutOfMemoryError(err) ? 'memory-limit' : 'runtime-error'
      const message = isOutOfMemoryError(err)
        ? 'Python 沙箱内存超限（Worker 已终止并将在下次调用时重建）。'
        : `Python 沙箱 Worker 异常终止：${err instanceof Error ? err.message : String(err)}`
      this.worker = null
      if (this.pending !== null) {
        const job = this.pending
        this.pending = null
        job.resolve({ ok: false, stdout: '', stderr: '', error: { code, message } })
      }
    })

    worker.on('exit', (exitCode) => {
      if (this.worker !== worker) return
      this.worker = null
      if (this.pending !== null) {
        const job = this.pending
        this.pending = null
        job.resolve({
          ok: false,
          stdout: '',
          stderr: '',
          error: {
            code: 'runtime-error',
            message: `Python 沙箱 Worker 意外退出（exitCode=${exitCode}）。`,
          },
        })
      }
    })

    this.worker = worker
    return worker
  }

  private async terminateWorker(reason: string): Promise<void> {
    const worker = this.worker
    this.worker = null
    const pending = this.pending
    this.pending = null
    if (worker !== null) {
      try {
        await worker.terminate()
      } catch {
        // 忽略已退出的 Worker
      }
    }
    if (pending !== null) {
      pending.resolve({
        ok: false,
        stdout: '',
        stderr: '',
        error: { code: 'runtime-error', message: reason },
      })
    }
  }

  private executeInWorker(req: {
    readonly runtimeDir: string
    readonly code: string
    readonly contextJson: string
    readonly packages: readonly PythonAllowedPackage[]
    readonly mode: 'analysis' | 'batch'
    readonly timeoutMs: number
  }): Promise<WorkerPayload> {
    const worker = this.worker ?? this.spawnWorker(req.runtimeDir)
    const id = this.nextJobId++

    return new Promise<WorkerPayload>((resolve) => {
      let settled = false
      const finish = (payload: WorkerPayload): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(payload)
      }

      const timer = setTimeout(() => {
        if (settled) return
        // 硬超时：强制终止死循环 Worker，下次调用惰性重建干净实例
        const dying = this.worker
        this.worker = null
        this.pending = null
        void dying?.terminate().catch(() => undefined)
        finish({
          ok: false,
          stdout: '',
          stderr: '',
          error: {
            code: 'timeout',
            message: `Python 脚本执行超时（超过 ${req.timeoutMs} ms），已强制终止沙箱 Worker 并在下次调用时自动重建。`,
          },
        })
      }, req.timeoutMs)

      this.pending = { id, resolve: finish }
      worker.postMessage({
        type: 'exec',
        id,
        code: req.code,
        contextJson: req.contextJson,
        packages: req.packages,
        mode: req.mode,
      })
    })
  }

  private normalizeOutput(payload: WorkerPayload, durationMs: number): PythonRunAnalysisOutput {
    const stdoutCap = truncateUtf8(typeof payload.stdout === 'string' ? payload.stdout : '', SANDBOX_LIMITS.maxStdoutBytes)
    const stderrCap = truncateUtf8(typeof payload.stderr === 'string' ? payload.stderr : '', SANDBOX_LIMITS.maxStderrBytes)
    const truncated = Boolean(payload.truncated) || stdoutCap.truncated || stderrCap.truncated

    // 宿主侧二次校验 result JSON 体积上限
    if (payload.ok === true && payload.result !== undefined) {
      let serialized = ''
      try {
        serialized = JSON.stringify(payload.result)
      } catch {
        return {
          ok: false,
          source: 'python-sandbox',
          durationMs,
          stdout: stdoutCap.value,
          stderr: stderrCap.value,
          ...(truncated ? { truncated: true } : {}),
          error: {
            code: 'runtime-error',
            message: '脚本返回的 RESULT 无法序列化为 JSON。',
          },
        }
      }
      if (Buffer.byteLength(serialized, 'utf8') > SANDBOX_LIMITS.maxResultJsonBytes) {
        return {
          ok: false,
          source: 'python-sandbox',
          durationMs,
          stdout: stdoutCap.value,
          stderr: stderrCap.value,
          ...(truncated ? { truncated: true } : {}),
          error: {
            code: 'output-too-large',
            message: `结构化 result 超过大小上限（${SANDBOX_LIMITS.maxResultJsonBytes} 字节）。`,
          },
        }
      }
    }

    const ok = payload.ok === true
    if (ok) {
      return {
        ok: true,
        source: 'python-sandbox',
        durationMs,
        stdout: stdoutCap.value,
        stderr: stderrCap.value,
        ...(payload.result === undefined ? {} : { result: payload.result }),
        ...(truncated ? { truncated: true } : {}),
      }
    }

    const errCode: PythonSandboxErrorCode = payload.error?.code ?? 'runtime-error'
    const errMsg = payload.error?.message ?? 'Python 沙箱执行失败。'
    const tb = payload.error?.traceback
    return {
      ok: false,
      source: 'python-sandbox',
      durationMs,
      stdout: stdoutCap.value,
      stderr: stderrCap.value,
      ...(truncated ? { truncated: true } : {}),
      error: {
        code: errCode,
        message: errMsg,
        ...(tb === undefined ? {} : { traceback: tb }),
      },
    }
  }
}
