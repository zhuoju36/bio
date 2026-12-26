/**
 * Headless 异步长任务管理器（ADR-0078 M3：`POST /api/jobs`、`GET /api/jobs/:id`、`POST /api/jobs/:id/cancel`）。
 *
 * 解决大型有限元模型同步求解或长耗时工具调用容易触发外部 Agent / HTTP 客户端超时断开的问题：
 *  - 提交即返回 `202 Accepted` + 初始任务快照；
 *  - 状态机严格收敛：`queued | running -> succeeded | failed | cancelled`（终态不可逆）；
 *  - 支持真实取消回调（透传到 `SolveBackendJob.cancel()` 终止后台 worker/sidecar 子进程）；
 *  - 按上限裁剪历史终态记录（绝不淘汰在途任务），进程退出时统一 `cancelAll`。
 */

import { randomBytes } from 'node:crypto'

export type HeadlessJobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
export type HeadlessJobKind = 'solve' | 'tool'

export interface HeadlessJobError {
  readonly code: string
  readonly message: string
  readonly issues?: readonly string[]
}

export interface HeadlessJobSnapshot {
  readonly id: string
  readonly kind: HeadlessJobKind
  readonly status: HeadlessJobStatus
  readonly sessionId: string
  readonly label: string
  readonly createdAt: string
  readonly startedAt?: string
  readonly finishedAt?: string
  readonly elapsedMs?: number
  readonly result?: unknown
  readonly error?: HeadlessJobError
}

export interface HeadlessJobRunContext {
  readonly jobId: string
  readonly signal: AbortSignal
  /** 注册真实取消钩子（如终止求解 worker/sidecar 子进程）。 */
  readonly onCancel: (handler: (reason: string) => Promise<void> | void) => void
}

export interface SubmitHeadlessJobInput {
  readonly kind: HeadlessJobKind
  readonly sessionId: string
  readonly label: string
  readonly run: (ctx: HeadlessJobRunContext) => Promise<unknown>
}

export type CancelHeadlessJobResult =
  | { readonly ok: true; readonly job: HeadlessJobSnapshot }
  | {
      readonly ok: false
      readonly status: 404 | 409
      readonly code: 'job-not-found' | 'job-already-finished'
      readonly message: string
      readonly job?: HeadlessJobSnapshot
    }

interface MutableJobEntry {
  readonly id: string
  readonly kind: HeadlessJobKind
  status: HeadlessJobStatus
  readonly sessionId: string
  readonly label: string
  readonly createdAt: string
  readonly createdAtMs: number
  startedAt?: string
  startedAtMs?: number
  finishedAt?: string
  elapsedMs?: number
  result?: unknown
  error?: HeadlessJobError
  readonly abortController: AbortController
  cancelHandler?: (reason: string) => Promise<void> | void
}

function isTerminal(status: HeadlessJobStatus): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled'
}

function toJobError(err: unknown): HeadlessJobError {
  if (err !== null && typeof err === 'object') {
    const rec = err as { code?: unknown; message?: unknown; issues?: unknown }
    const message =
      typeof rec.message === 'string' && rec.message.trim() !== ''
        ? rec.message
        : err instanceof Error
          ? err.message
          : String(err)
    const code = typeof rec.code === 'string' && rec.code.trim() !== '' ? rec.code : 'job-failed'
    const issues = Array.isArray(rec.issues)
      ? rec.issues.map((item) => String(item))
      : undefined
    return { code, message, ...(issues !== undefined ? { issues } : {}) }
  }
  return { code: 'job-failed', message: String(err) }
}

export class HeadlessJobManager {
  readonly #jobs = new Map<string, MutableJobEntry>()
  readonly #maxRetained: number
  #seq = 0

  constructor(options: { readonly maxRetained?: number } = {}) {
    this.#maxRetained = Math.max(4, options.maxRetained ?? 64)
  }

  #snapshot(entry: MutableJobEntry): HeadlessJobSnapshot {
    return {
      id: entry.id,
      kind: entry.kind,
      status: entry.status,
      sessionId: entry.sessionId,
      label: entry.label,
      createdAt: entry.createdAt,
      ...(entry.startedAt !== undefined ? { startedAt: entry.startedAt } : {}),
      ...(entry.finishedAt !== undefined ? { finishedAt: entry.finishedAt } : {}),
      ...(entry.elapsedMs !== undefined ? { elapsedMs: entry.elapsedMs } : {}),
      ...(entry.result !== undefined ? { result: entry.result } : {}),
      ...(entry.error !== undefined ? { error: entry.error } : {}),
    }
  }

  #pruneTerminalJobs(): void {
    if (this.#jobs.size <= this.#maxRetained) return
    for (const [id, entry] of this.#jobs.entries()) {
      if (this.#jobs.size <= this.#maxRetained) break
      if (isTerminal(entry.status)) {
        this.#jobs.delete(id)
      }
    }
  }

  submit(input: SubmitHeadlessJobInput): HeadlessJobSnapshot {
    const now = Date.now()
    const id = `job-${++this.#seq}-${randomBytes(4).toString('hex')}`
    const entry: MutableJobEntry = {
      id,
      kind: input.kind,
      status: 'queued',
      sessionId: input.sessionId,
      label: input.label,
      createdAt: new Date(now).toISOString(),
      createdAtMs: now,
      abortController: new AbortController(),
    }
    this.#jobs.set(id, entry)
    this.#pruneTerminalJobs()

    // 异步启动，保证 POST /api/jobs 立刻回 202，不被同步异常打断响应流。
    queueMicrotask(() => {
      if (entry.status !== 'queued') return
      const startMs = Date.now()
      entry.status = 'running'
      entry.startedAt = new Date(startMs).toISOString()
      entry.startedAtMs = startMs

      const ctx: HeadlessJobRunContext = {
        jobId: id,
        signal: entry.abortController.signal,
        onCancel: (handler) => {
          entry.cancelHandler = handler
          if (entry.status === 'cancelled') {
            void Promise.resolve(handler('任务已被取消。')).catch(() => {})
          }
        },
      }

      Promise.resolve()
        .then(() => input.run(ctx))
        .then((value) => {
          if (isTerminal(entry.status)) return
          const endMs = Date.now()
          entry.status = 'succeeded'
          entry.finishedAt = new Date(endMs).toISOString()
          entry.elapsedMs = Math.max(0, endMs - (entry.startedAtMs ?? entry.createdAtMs))
          entry.result = value
          this.#pruneTerminalJobs()
        })
        .catch((error) => {
          if (isTerminal(entry.status)) return
          const endMs = Date.now()
          entry.status = 'failed'
          entry.finishedAt = new Date(endMs).toISOString()
          entry.elapsedMs = Math.max(0, endMs - (entry.startedAtMs ?? entry.createdAtMs))
          entry.error = toJobError(error)
          this.#pruneTerminalJobs()
        })
    })

    return this.#snapshot(entry)
  }

  get(id: string): HeadlessJobSnapshot | undefined {
    const entry = this.#jobs.get(id)
    return entry ? this.#snapshot(entry) : undefined
  }

  list(filter: {
    readonly status?: HeadlessJobStatus | undefined
    readonly sessionId?: string | undefined
  } = {}): readonly HeadlessJobSnapshot[] {
    const items: HeadlessJobSnapshot[] = []
    for (const entry of this.#jobs.values()) {
      if (filter.status !== undefined && entry.status !== filter.status) continue
      if (filter.sessionId !== undefined && entry.sessionId !== filter.sessionId) continue
      items.push(this.#snapshot(entry))
    }
    return items.reverse()
  }

  hasActiveJob(sessionId?: string): boolean {
    for (const entry of this.#jobs.values()) {
      if (isTerminal(entry.status)) continue
      if (sessionId !== undefined && entry.sessionId !== sessionId) continue
      return true
    }
    return false
  }

  async cancel(id: string, reason = '任务已由客户端取消。'): Promise<CancelHeadlessJobResult> {
    const entry = this.#jobs.get(id)
    if (entry === undefined) {
      return {
        ok: false,
        status: 404,
        code: 'job-not-found',
        message: `任务不存在：${id}。`,
      }
    }
    if (isTerminal(entry.status)) {
      return {
        ok: false,
        status: 409,
        code: 'job-already-finished',
        message: `任务 ${id} 已处于终态（${entry.status}），无法取消。`,
        job: this.#snapshot(entry),
      }
    }
    const endMs = Date.now()
    entry.status = 'cancelled'
    entry.finishedAt = new Date(endMs).toISOString()
    entry.elapsedMs = Math.max(0, endMs - (entry.startedAtMs ?? entry.createdAtMs))
    entry.error = { code: 'job-cancelled', message: reason }
    entry.abortController.abort(reason)
    if (entry.cancelHandler !== undefined) {
      try {
        await entry.cancelHandler(reason)
      } catch {
        // 取消底层子进程失败不逆转已取消状态
      }
    }
    this.#pruneTerminalJobs()
    return { ok: true, job: this.#snapshot(entry) }
  }

  async cancelAll(reason = '服务正在关闭，终止在途异步任务。'): Promise<void> {
    const activeIds: string[] = []
    for (const entry of this.#jobs.values()) {
      if (!isTerminal(entry.status)) activeIds.push(entry.id)
    }
    await Promise.all(activeIds.map((id) => this.cancel(id, reason)))
  }
}
