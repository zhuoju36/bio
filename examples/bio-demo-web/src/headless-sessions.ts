/**
 * Headless 多会话隔离容器（ADR-0078 M3：`X-Bio-Session-Id` + `/api/sessions`）。
 *
 * 将原本挂在进程全局的文档会话（`DocumentSession`）、结构文档快照、缓存求解结果与最近
 * 求解口径收拢到按 `sessionId` 索引的独立槽位中：
 *  - 未传 `X-Bio-Session-Id` 时始终使用 `'default'` 会话，保持既有单会话与 UI 100% 兼容；
 *  - 多个外部 Agent 各自通过 `POST /api/sessions` 申请会话并在请求头携带 `X-Bio-Session-Id`，
 *    请求进入路由前原子保存旧会话、恢复目标会话的文档、撤销栈与结果缓存，互不串文档；
 *  - 若当前有求解任务在途（`isBusy()`），跨会话切换显式返回 `409 session-solve-busy`，
 *    避免在求解过程中替换底层工作台文档造成结果错配。
 */

import { randomBytes } from 'node:crypto'

import type { AnalysisRun } from '@building-in-one/bio-plugin-struct-workbench'
import type { ProjectDocumentV8, SolveResult } from '@building-in-one/bio-struct-analysis'

import { DocumentSession } from './current-document.ts'

export const DEFAULT_SESSION_ID = 'default'
export const SESSION_ID_HEADER = 'x-bio-session-id'
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

export interface HeadlessSessionStateSnapshot {
  readonly documentSession: DocumentSession
  readonly structDocument?: ProjectDocumentV8 | undefined
  readonly structAnalysisRun?: AnalysisRun | undefined
  readonly structOpenMode?: 'strict' | 'editable' | undefined
  readonly lastSolvedProvenance?: SolveResult['provenance'] | undefined
}

export interface HeadlessSessionSummary {
  readonly id: string
  readonly label?: string
  readonly active: boolean
  readonly createdAt: string
  readonly lastAccessedAt: string
  readonly hasDocument: boolean
  readonly documentGuid?: string
}

interface MutableSessionRecord {
  readonly id: string
  readonly label?: string
  readonly createdAt: string
  lastAccessedAt: string
  state: HeadlessSessionStateSnapshot
}

export interface SessionSwapHooks {
  /** 当前是否有不可中断的求解在途（有则返回 true，拒绝跨会话切换）。 */
  readonly isBusy: () => boolean
  /** 读取当前激活会话的实时内存状态，供切走前保存。 */
  readonly captureCurrent: () => HeadlessSessionStateSnapshot
  /** 将目标会话的快照恢复到宿主当前上下文。 */
  readonly restoreTarget: (snapshot: HeadlessSessionStateSnapshot) => void
}

export type SessionActionError = {
  readonly ok: false
  readonly status: 400 | 404 | 409
  readonly code: string
  readonly message: string
}

export type ResolveSessionIdResult =
  | { readonly ok: true; readonly sessionId: string }
  | SessionActionError

export type CreateSessionResult =
  | { readonly ok: true; readonly session: HeadlessSessionSummary }
  | SessionActionError

export type ActivateSessionResult =
  | { readonly ok: true; readonly sessionId: string; readonly switched: boolean }
  | SessionActionError

export type DeleteSessionResult =
  | { readonly ok: true; readonly deletedId: string; readonly activeSessionId: string }
  | SessionActionError

/** 从请求头提取并校验 `X-Bio-Session-Id`；缺失时默认返回 `'default'`。 */
export function resolveRequestSessionId(
  headers: Readonly<Record<string, string | readonly string[] | undefined>>,
): ResolveSessionIdResult {
  const raw = headers[SESSION_ID_HEADER] ?? headers['X-Bio-Session-Id']
  const value = Array.isArray(raw) ? raw[0] : raw
  if (value === undefined || value.trim() === '') {
    return { ok: true, sessionId: DEFAULT_SESSION_ID }
  }
  const trimmed = value.trim()
  if (!SESSION_ID_PATTERN.test(trimmed)) {
    return {
      ok: false,
      status: 400,
      code: 'invalid-session-id',
      message: `非法的 X-Bio-Session-Id：${JSON.stringify(value)}（仅允许 1–64 位字母、数字、_ 或 -）。`,
    }
  }
  return { ok: true, sessionId: trimmed }
}

export class HeadlessSessionManager {
  readonly #sessions = new Map<string, MutableSessionRecord>()
  readonly #maxSessions: number
  #activeId: string = DEFAULT_SESSION_ID

  constructor(
    initialDocumentSession: DocumentSession,
    options: { readonly maxSessions?: number } = {},
  ) {
    this.#maxSessions = Math.max(2, options.maxSessions ?? 32)
    const now = new Date().toISOString()
    this.#sessions.set(DEFAULT_SESSION_ID, {
      id: DEFAULT_SESSION_ID,
      label: '默认会话',
      createdAt: now,
      lastAccessedAt: now,
      state: { documentSession: initialDocumentSession },
    })
  }

  get activeSessionId(): string {
    return this.#activeId
  }

  #summarize(record: MutableSessionRecord, liveCapture?: HeadlessSessionStateSnapshot): HeadlessSessionSummary {
    const state = record.id === this.#activeId && liveCapture ? liveCapture : record.state
    const guid = state.structDocument?.guid
    return {
      id: record.id,
      ...(record.label !== undefined ? { label: record.label } : {}),
      active: record.id === this.#activeId,
      createdAt: record.createdAt,
      lastAccessedAt: record.lastAccessedAt,
      hasDocument: state.structDocument !== undefined || state.documentSession.active !== undefined,
      ...(typeof guid === 'string' && guid !== '' ? { documentGuid: guid } : {}),
    }
  }

  create(options: { readonly id?: string; readonly label?: string } = {}): CreateSessionResult {
    if (this.#sessions.size >= this.#maxSessions) {
      return {
        ok: false,
        status: 409,
        code: 'session-limit-reached',
        message: `会话数已达上限（${this.#maxSessions}），请先 DELETE /api/sessions/:id 清理闲置会话。`,
      }
    }
    let id: string
    if (options.id !== undefined) {
      const trimmed = options.id.trim()
      if (!SESSION_ID_PATTERN.test(trimmed)) {
        return {
          ok: false,
          status: 400,
          code: 'invalid-session-id',
          message: `非法的会话 id：${JSON.stringify(options.id)}（仅允许 1–64 位字母、数字、_ 或 -）。`,
        }
      }
      if (this.#sessions.has(trimmed)) {
        return {
          ok: false,
          status: 409,
          code: 'session-already-exists',
          message: `会话 ${trimmed} 已存在。`,
        }
      }
      id = trimmed
    } else {
      id = `sess-${randomBytes(6).toString('hex')}`
    }

    const now = new Date().toISOString()
    const record: MutableSessionRecord = {
      id,
      ...(options.label !== undefined && options.label.trim() !== ''
        ? { label: options.label.trim() }
        : {}),
      createdAt: now,
      lastAccessedAt: now,
      state: { documentSession: new DocumentSession() },
    }
    this.#sessions.set(id, record)
    return { ok: true, session: this.#summarize(record) }
  }

  list(liveCapture?: HeadlessSessionStateSnapshot): readonly HeadlessSessionSummary[] {
    return [...this.#sessions.values()].map((record) => this.#summarize(record, liveCapture))
  }

  get(id: string, liveCapture?: HeadlessSessionStateSnapshot): HeadlessSessionSummary | undefined {
    const record = this.#sessions.get(id)
    return record ? this.#summarize(record, liveCapture) : undefined
  }

  /** 将宿主上下文切换到目标会话（同一会话直接返回，不触发无谓重开）。 */
  activate(targetId: string, hooks: SessionSwapHooks): ActivateSessionResult {
    const target = this.#sessions.get(targetId)
    if (target === undefined) {
      return {
        ok: false,
        status: 404,
        code: 'session-not-found',
        message: `会话不存在：${targetId}（请先 POST /api/sessions 创建会话）。`,
      }
    }
    const now = new Date().toISOString()
    if (targetId === this.#activeId) {
      target.lastAccessedAt = now
      return { ok: true, sessionId: targetId, switched: false }
    }
    if (hooks.isBusy()) {
      return {
        ok: false,
        status: 409,
        code: 'session-solve-busy',
        message: `会话 ${this.#activeId} 正在求解中，暂不允许切换到会话 ${targetId}；请等待当前求解完成或取消后再试。`,
      }
    }
    const current = this.#sessions.get(this.#activeId)
    if (current !== undefined) {
      current.state = hooks.captureCurrent()
    }
    this.#activeId = targetId
    target.lastAccessedAt = now
    hooks.restoreTarget(target.state)
    return { ok: true, sessionId: targetId, switched: true }
  }

  /** Profile 切换重置工作台时，同步清空全部会话的结构文档快照与历史，避免跨 profile 残留。 */
  resetAllForProfileSwitch(freshDefaultDocumentSession: DocumentSession): void {
    for (const record of this.#sessions.values()) {
      record.state = {
        documentSession:
          record.id === this.#activeId ? freshDefaultDocumentSession : new DocumentSession(),
      }
    }
  }

  delete(targetId: string, hooks: SessionSwapHooks): DeleteSessionResult {
    if (targetId === DEFAULT_SESSION_ID) {
      return {
        ok: false,
        status: 400,
        code: 'session-default-protected',
        message: `默认会话 "${DEFAULT_SESSION_ID}" 不可删除。`,
      }
    }
    if (!this.#sessions.has(targetId)) {
      return {
        ok: false,
        status: 404,
        code: 'session-not-found',
        message: `会话不存在：${targetId}。`,
      }
    }
    if (targetId === this.#activeId) {
      const switchedBack = this.activate(DEFAULT_SESSION_ID, hooks)
      if (!switchedBack.ok) return switchedBack
    }
    this.#sessions.delete(targetId)
    return { ok: true, deletedId: targetId, activeSessionId: this.#activeId }
  }
}
