import type {
  AiChatSelection,
  AiRole,
  AiService,
  ChatMessage,
  ChatReply,
  ChatRequest,
  ToolSchema,
} from '@building-in-one/bio-plugin-ai'

import { parseImageAttachments } from './ai-images.ts'
import { isValidSessionId } from './ai-sessions.ts'

/**
 * `POST /api/ai/chat/stream` 的协议层：请求体校验 + NDJSON 转发 + 生命周期。
 *
 * 事件（一行一个 JSON）：
 *
 * ```
 * start       { sessionId?, role?, model, at }
 * delta       { text }                       ← 逐段正文
 * tool_call   { index, id, name, arguments } ← 本步聚合完成的工具调用
 * step_end    { finishReason, usage? }
 * done        { message, finishReason, usage? }
 * error       { error, aborted? }
 * ```
 *
 * 为什么服务端不执行工具：工具分处浏览器（选择集 / 画布）与 Node（文档 / 求解），
 * 唯一能同时看到两边的是浏览器里的 AI 面板。服务端只负责"模型 ↔ 浏览器"的
 * 流式转发与密钥隔离；工具循环、停止、队列、计划都在客户端编排（ADR-0039）。
 */

/** 允许的角色（普通对话不带角色 = 队长）。 */
const ROLES: readonly AiRole[] = ['planner', 'modeler', 'reviewer']

/** 解析结果。 */
export type ParsedChatStreamBody =
  | {
      readonly ok: true
      /**
       * **逻辑消息**：attachments 还是引用。调用方在播给供应商前必须经
       * `materializeChatMessages` 转成 `ChatRequest`（content parts）。
       */
      readonly request: ChatMessagesRequest
      readonly sessionId: string | undefined
      readonly projectId: string | undefined
      readonly role: AiRole | undefined
      readonly turnId: string | undefined
    }
  | { readonly ok: false; readonly error: string }

/** 客户端可提交的对话请求（图片只带 id 引用，不带 base64/content parts）。 */
export interface ChatMessagesRequest {
  readonly messages: readonly ChatMessage[]
  readonly tools?: readonly ToolSchema[]
}

/** 是否是普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 校验请求体。
 *
 * 与旧 `/api/ai/chat` 同一口径（messages 必须是非空数组），额外接受
 * `sessionId` / `projectId` / `role` / `turnId`——它们只用于会话/图片定位、
 * 会话事件与假 provider 的脚本匹配，**不会**透传给真实供应商。
 */
export function parseChatStreamBody(raw: string): ParsedChatStreamBody {
  let parsed: unknown
  try {
    parsed = raw === '' ? {} : JSON.parse(raw)
  } catch {
    return { ok: false, error: '请求体不是合法 JSON' }
  }
  if (!isRecord(parsed)) return { ok: false, error: '请求体必须是 JSON 对象' }
  const messages = parsed['messages']
  if (!Array.isArray(messages) || messages.length === 0) {
    return { ok: false, error: 'messages 必须是非空数组' }
  }
  const normalized: ChatMessage[] = []
  for (const item of messages) {
    if (!isRecord(item)) return { ok: false, error: 'messages 的每一项都必须是对象' }
    const role = item['role']
    if (role !== 'system' && role !== 'user' && role !== 'assistant' && role !== 'tool') {
      return { ok: false, error: `messages 里有未知 role：${String(role)}` }
    }
    // 客户端只能传逻辑消息：图片走 attachments 引用，content 数组（image_url /
    // base64）由服务端在最后一跳生成，避免浏览器把 base64 塞进会话与每轮请求。
    const rawContent = item['content']
    if (rawContent !== undefined && rawContent !== null && typeof rawContent !== 'string') {
      return { ok: false, error: 'messages.content 必须是字符串或 null；图片请用 attachments 引用' }
    }
    const content = typeof rawContent === 'string' ? rawContent : null
    const parsedAttachments = parseImageAttachments(item['attachments'])
    if (!parsedAttachments.ok) return { ok: false, error: parsedAttachments.message }
    if (parsedAttachments.attachments.length > 0 && role !== 'user') {
      return { ok: false, error: '只有 user 消息可以附带图片' }
    }
    const toolCalls = Array.isArray(item['tool_calls']) ? item['tool_calls'] : undefined
    const toolCallId = typeof item['tool_call_id'] === 'string' ? item['tool_call_id'] : undefined
    normalized.push({
      role,
      content,
      ...(parsedAttachments.attachments.length === 0
        ? {}
        : { attachments: parsedAttachments.attachments }),
      ...(toolCalls === undefined ? {} : { tool_calls: toolCalls as never }),
      ...(toolCallId === undefined ? {} : { tool_call_id: toolCallId }),
    })
  }

  const tools = parsed['tools']
  if (tools !== undefined && !Array.isArray(tools)) {
    return { ok: false, error: 'tools 必须是数组（省略表示纯对话）' }
  }

  const rawSessionId = parsed['sessionId']
  if (rawSessionId !== undefined && !isValidSessionId(rawSessionId)) {
    return { ok: false, error: 'sessionId 形状不合法' }
  }
  const rawProjectId = parsed['projectId']
  if (rawProjectId !== undefined && rawProjectId !== null && typeof rawProjectId !== 'string') {
    return { ok: false, error: 'projectId 必须是字符串' }
  }
  const rawRole = parsed['role']
  if (rawRole !== undefined && !(ROLES as readonly string[]).includes(String(rawRole))) {
    return { ok: false, error: 'role 只能是 planner / modeler / reviewer' }
  }
  const rawTurnId = parsed['turnId']
  if (rawTurnId !== undefined && typeof rawTurnId !== 'string') {
    return { ok: false, error: 'turnId 必须是字符串' }
  }

  return {
    ok: true,
    request: {
      messages: normalized,
      ...(tools === undefined || tools.length === 0
        ? {}
        : { tools: tools as readonly ToolSchema[] }),
    },
    sessionId: rawSessionId as string | undefined,
    projectId:
      typeof rawProjectId === 'string' && rawProjectId !== '' ? rawProjectId : undefined,
    role: rawRole as AiRole | undefined,
    turnId: rawTurnId as string | undefined,
  }
}

/** 一条 NDJSON 事件（JSON 可序列化）。 */
export type NdjsonEvent = Record<string, unknown>

/** NDJSON 写出端：只依赖 `write` / `end` / `writableEnded`，便于单测替身。 */
export interface NdjsonResponseLike {
  write(chunk: string): boolean
  end?(): void
  readonly writableEnded?: boolean
}

/** 包一层"只写 JSON 行、结束后不再写"的写入器。 */
export function createNdjsonWriter(response: NdjsonResponseLike): {
  emit: (event: NdjsonEvent) => void
  end: () => void
} {
  let closed = false
  return {
    emit(event) {
      if (closed || response.writableEnded === true) return
      response.write(`${JSON.stringify(event)}\n`)
    },
    end() {
      if (closed) return
      closed = true
      if (response.writableEnded !== true) response.end?.()
    },
  }
}

/** 流生命周期回调：服务端据此写会话事件（`step_started` / `assistant_delta` / `step_finished`）。 */
export interface ChatStreamLifecycle {
  begin: () => void
  delta: (text: string) => void
  finish: (detail: { readonly finishReason?: string; readonly aborted?: boolean }) => void
}

/** 一次流式转发的输入。 */
export interface ChatStreamOptions {
  readonly ai: Pick<AiService, 'chatStream' | 'model'>
  readonly request: ChatRequest
  readonly role?: AiRole
  /** 本次调用实际使用的模型；缺省用服务默认模型（只用于 start 事件/日志）。 */
  readonly model?: string
  /** 会话级模型/强度覆盖；缺省跟随设置页。 */
  readonly selection?: AiChatSelection
  readonly sessionId?: string
  readonly signal?: AbortSignal
  readonly emit: (event: NdjsonEvent) => void
  /** 会话事件；不传表示无会话（兼容旧调用）。 */
  readonly lifecycle?: ChatStreamLifecycle
  readonly now?: () => Date
}

/** 转发结果（路由据此决定是否 500；流已经开始时只能写 error 事件）。 */
export interface ChatStreamOutcome {
  readonly status: 'done' | 'aborted' | 'error'
  readonly reply?: ChatReply
  readonly error?: string
}

/** 异常 → 一行可显示文本。 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 调 provider 并把增量转成 NDJSON。
 *
 * 中止语义：调用方 abort 后**只写一条 `error`（aborted:true）并结束**，
 * 不再发起任何新请求；已发出的 delta 保留（前端据此显示"停在哪个字"）。
 */
export async function runChatStream(options: ChatStreamOptions): Promise<ChatStreamOutcome> {
  const { ai, request, role, emit, lifecycle, signal, selection } = options
  const now = options.now ?? (() => new Date())
  let text = ''
  lifecycle?.begin()
  emit({
    type: 'start',
    ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
    ...(role === undefined ? {} : { role }),
    model: options.model ?? selection?.model ?? ai.model,
    at: now().toISOString(),
  })

  try {
    const reply = await ai.chatStream(request, {
      ...(role === undefined ? {} : { role }),
      ...(selection === undefined ? {} : { selection }),
      ...(signal === undefined ? {} : { signal }),
      onDelta: (delta) => {
        text += delta
        emit({ type: 'delta', text: delta })
      },
    })
    const calls = reply.message.tool_calls ?? []
    calls.forEach((call, index) => {
      emit({
        type: 'tool_call',
        index,
        id: call.id,
        name: call.function.name,
        arguments: call.function.arguments,
      })
    })
    emit({
      type: 'step_end',
      finishReason: reply.finishReason,
      ...(reply.usage === undefined ? {} : { usage: reply.usage }),
    })
    emit({
      type: 'done',
      message: reply.message,
      finishReason: reply.finishReason,
      ...(reply.usage === undefined ? {} : { usage: reply.usage }),
    })
    if (text !== '') lifecycle?.delta(text)
    lifecycle?.finish({ finishReason: reply.finishReason })
    return { status: 'done', reply }
  } catch (error) {
    const aborted = signal?.aborted === true || (error instanceof Error && error.name === 'AbortError')
    if (text !== '') lifecycle?.delta(text)
    lifecycle?.finish({ aborted })
    // 把错误分类原样带给客户端：客户端只按 `code/status/retryable` 提示，
    // `error` 字段仍是供应商/传输层原文（不在这里改写文案）。
    const meta =
      error !== null && typeof error === 'object'
        ? (error as { status?: unknown; code?: unknown; retryable?: unknown; name?: unknown })
        : {}
    emit({
      type: 'error',
      error: messageOf(error),
      ...(aborted ? { aborted: true } : {}),
      ...(typeof meta.status === 'number' ? { status: meta.status } : {}),
      ...(typeof meta.code === 'string' ? { code: meta.code } : {}),
      ...(typeof meta.retryable === 'boolean' ? { retryable: meta.retryable } : {}),
      ...(meta.name === 'TimeoutError' ? { timeout: true } : {}),
    })
    return { status: aborted ? 'aborted' : 'error', error: messageOf(error) }
  }
}
