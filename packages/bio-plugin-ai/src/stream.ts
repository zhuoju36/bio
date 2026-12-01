import { assertAiRequestBaseUrl } from './base-url.ts'
import type { LookupLike } from './base-url.ts'
import { normalizeProviderUsage } from './index.ts'
import type { ChatMessage, ChatReply, ProviderUsage, ToolCall } from './index.ts'

/**
 * OpenAI 兼容接口的**流式**归一化（`stream: true` + SSE）。
 *
 * 为什么单独成文件：流式最容易错的不是网络，而是**分片**——
 * `tool_calls[].function.arguments` 会被供应商切成几段甚至几十段，
 * 名字也可能只在第一片出现。把这些规则钉在纯函数里（输入字符串块、
 * 输出归一化事件），就能在 Node 里用假块测完，不必真的调模型。
 *
 * 这里只做三件事：解析 SSE 行、按 index 聚合 tool_calls、把 delta 变成
 * 可转发的文本。HTTP 帧、NDJSON 转发、会话事件都在应用层（demo 服务端），
 * 插件包不依赖任何 HTTP 框架。
 */

/** 流式请求的超时：与一次性请求同口径。 */
const STREAM_TIMEOUT_MS = 120_000

/**
 * 流式响应体。
 *
 * `body` 是真正的增量来源；`text` / `json` 只用于错误响应（供应商拒绝时
 * 仍然返回普通 JSON）。声明成可选，假 fetch 可以只给文本。
 */
export interface StreamResponse {
  readonly ok: boolean
  readonly status: number
  text(): Promise<string>
  json(): Promise<unknown>
  readonly body?: ReadableStream<Uint8Array> | null
}

/** 流式 fetch 的最小表面（结构上兼容全局 `fetch`）。 */
export type StreamFetchLike = (
  url: string,
  init: {
    method: string
    headers: Record<string, string>
    body?: string
    signal?: AbortSignal
    /** 安全边界：真实 `fetch` 必须 `'manual'`，3xx 直接拒绝、不跟随。 */
    redirect?: 'manual' | 'follow' | 'error'
  },
) => Promise<StreamResponse>

/** 供应商流里的一条 `data:` 负载（已经是字符串，尚未解析）。 */
export async function* sseDataLines(
  chunks: AsyncIterable<string>,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  let buffer = ''
  for await (const chunk of chunks) {
    throwIfAborted(signal)
    buffer += chunk
    // 兼容 CRLF：先统一成 \n，SSE 的字段分隔只认空行
    buffer = buffer.replace(/\r\n/g, '\n')
    let boundary = buffer.indexOf('\n\n')
    while (boundary >= 0) {
      const block = buffer.slice(0, boundary)
      buffer = buffer.slice(boundary + 2)
      const data = parseSseBlock(block)
      if (data !== undefined) yield data
      boundary = buffer.indexOf('\n\n')
    }
  }
  // 连接正常结束但最后一个块没有空行收尾（部分代理会这样）：仍然要处理，
  // 否则最后一段 delta / finish_reason 会被静默丢掉。
  const tail = parseSseBlock(buffer)
  if (tail !== undefined) yield tail
}

/**
 * 一个 SSE 块 → 拼接后的 `data:` 文本。
 *
 * 注释行（`: keep-alive`）、`event:`、`id:` 一律忽略；多个 `data:` 行按
 * SSE 规范用 `\n` 拼接。没有 data 的块返回 `undefined`（不是错误）。
 */
function parseSseBlock(block: string): string | undefined {
  if (block.trim() === '') return undefined
  const parts: string[] = []
  for (const rawLine of block.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (line === '' || line.startsWith(':')) continue
    if (!line.startsWith('data:')) continue
    // 规范允许 `data:` 后有一个可选空格
    const value = line.slice(5)
    parts.push(value.startsWith(' ') ? value.slice(1) : value)
  }
  return parts.length === 0 ? undefined : parts.join('\n')
}

/** tool_calls 的分片累加器：按 index 建槽，逐片拼接 arguments。 */
interface ToolCallSlot {
  id: string
  name: string
  arguments: string
}

/** 供应商流的一个 choice / delta 的最小形状。 */
interface StreamPayload {
  readonly choices?: readonly {
    readonly delta?: {
      readonly content?: string | null
      readonly tool_calls?: readonly {
        readonly index?: number
        readonly id?: string
        readonly type?: string
        readonly function?: { readonly name?: string; readonly arguments?: string }
      }[]
    }
    readonly finish_reason?: string | null
  }[]
  readonly usage?: {
    readonly prompt_tokens?: number
    readonly completion_tokens?: number
    readonly prompt_cache_hit_tokens?: number
    readonly prompt_cache_miss_tokens?: number
    readonly prompt_tokens_details?: { readonly cached_tokens?: number }
  }
}

/** 流式聚合结果：与一次性请求的 {@link ChatReply} 同形，调用方不必分叉。 */
export interface StreamAggregate {
  readonly reply: ChatReply
  /** 本步收到的正文（可能为空串）。 */
  readonly text: string
  /** 本步是否被中止（调用方据此决定"不再发起新 step"）。 */
  readonly aborted: boolean
}

/**
 * 解析一轮 SSE 数据流并聚合。
 *
 * @param payloads `data:` 负载序列（`[DONE]` 是终止符）
 * @param onDelta 每收到一段正文就回调（界面逐字显示、会话日志都靠它）
 */
export async function aggregateChatStream(
  payloads: AsyncIterable<string>,
  onDelta?: (text: string) => void,
): Promise<ChatReply> {
  let content = ''
  let finishReason = ''
  let usage: ProviderUsage | undefined
  const slots = new Map<number, ToolCallSlot>()

  for await (const payload of payloads) {
    if (payload === '[DONE]') break
    let parsed: StreamPayload
    try {
      parsed = JSON.parse(payload) as StreamPayload
    } catch {
      throw new Error(`模型流返回了不是 JSON 的片段：${payload.slice(0, 200)}`)
    }
    if (parsed.usage !== undefined) {
      usage = normalizeProviderUsage(parsed.usage)
    }
    const choice = parsed.choices?.[0]
    if (choice === undefined) continue
    if (typeof choice.finish_reason === 'string' && choice.finish_reason !== '') {
      finishReason = choice.finish_reason
    }
    const delta = choice.delta
    if (delta === undefined) continue
    if (typeof delta.content === 'string' && delta.content !== '') {
      content += delta.content
      onDelta?.(delta.content)
    }
    const pieces = delta.tool_calls
    if (!Array.isArray(pieces)) continue
    for (const piece of pieces) {
      // 供应商不保证 index 一定存在：缺失时按"追加到最后一个槽"处理，
      // 这是唯一不会把两个并行调用合成一个的经验规则。
      const index =
        typeof piece.index === 'number' && piece.index >= 0
          ? piece.index
          : slots.size === 0
            ? 0
            : Math.max(...slots.keys())
      const slot = slots.get(index) ?? { id: '', name: '', arguments: '' }
      if (typeof piece.id === 'string' && piece.id !== '') slot.id = piece.id
      const fn = piece.function
      if (fn !== undefined) {
        if (typeof fn.name === 'string' && fn.name !== '') slot.name = fn.name
        if (typeof fn.arguments === 'string') slot.arguments += fn.arguments
      }
      slots.set(index, slot)
    }
  }

  const toolCalls: ToolCall[] = [...slots.entries()]
    .sort(([left], [right]) => left - right)
    .map(([index, slot]) => ({
      // 供应商没给 id 时补一个**确定的**占位：tool 消息必须与 tool_calls 逐条
      // 配对，缺 id 会让下一轮请求直接被判非法。
      id: slot.id === '' ? `call_${index}` : slot.id,
      type: 'function' as const,
      function: {
        name: slot.name,
        arguments: slot.arguments === '' ? '{}' : slot.arguments,
      },
    }))

  return {
    message: {
      role: 'assistant',
      content: content === '' ? null : content,
      ...(toolCalls.length === 0 ? {} : { tool_calls: toolCalls }),
    },
    finishReason: finishReason === '' ? (toolCalls.length > 0 ? 'tool_calls' : 'stop') : finishReason,
    ...(usage === undefined ? {} : { usage }),
  }
}

/** 中止错误：与 fetch 的 AbortError 同名，调用方按同一个判据处理。 */
export function abortError(message = '请求已停止'): Error {
  const error = new Error(message)
  error.name = 'AbortError'
  return error
}

/** 显式检查信号（不必等 fetch 自己抛）。 */
export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted === true) throw abortError()
}

/** 发一轮**流式**请求并聚合；`onDelta` 在正文到达时同步回调。 */
export interface StreamCompletionOptions {
  readonly baseUrl: string
  readonly apiKey: string | undefined
  readonly model: string
  readonly provider?: string
  readonly request: { readonly messages: readonly ChatMessage[]; readonly tools?: readonly unknown[] }
  readonly signal?: AbortSignal
  readonly onDelta?: (text: string) => void
  /**
   * 要求供应商返回合法 JSON 对象（OpenAI 兼容的 `response_format: json_object`）。
   *
   * 只给 planner / reviewer 用：它们的整个输出就是计划 / verdict JSON，真实模型
   * 偶尔会漏掉围栏、在 JSON 前后写解释段，甚至输出非法 JSON。JSON 模式把
   * "结构正确"从提示词约束升级为协议约束；工具调用仍可同时使用（已实测）。
   */
  readonly jsonMode?: boolean
  readonly fetchImpl?: StreamFetchLike
  /** 本地开发显式放行回环 http；默认 `false`。 */
  readonly allowLocalInsecure?: boolean
  /** 发请求前的 DNS 解析；注入式 transport（单测）可省略。 */
  readonly lookup?: LookupLike
}

export async function requestChatCompletionStream(
  options: StreamCompletionOptions,
): Promise<ChatReply> {
  const { apiKey, model, signal, onDelta } = options
  if (apiKey === undefined) {
    throw new Error(
      '缺少模型 API Key：请在设置里填「API Key」，或设置 DEEPSEEK_API_KEY / MOONSHOT_API_KEY 环境变量（最后回退 BIO_AI_API_KEY）。',
    )
  }
  throwIfAborted(signal)
  const fetchImpl = options.fetchImpl ?? (fetch as unknown as StreamFetchLike)
  const baseUrl = options.baseUrl.replace(/\/+$/, '')

  // baseUrl 安全校验：与一次性请求同一口径（https / 拒私网 / 发请求前 DNS）。
  // 校验失败抛 AiBaseUrlError，调用方在发请求前就能看到可操作原因。
  await assertAiRequestBaseUrl(baseUrl, {
    resolveDns: options.fetchImpl === undefined,
    ...(options.allowLocalInsecure === undefined
      ? {}
      : { allowLocalInsecure: options.allowLocalInsecure }),
    ...(options.lookup === undefined ? {} : { lookup: options.lookup }),
  })

  const body: Record<string, unknown> = {
    model,
    messages: options.request.messages,
    stream: true,
  }
  if (options.request.tools !== undefined && options.request.tools.length > 0) {
    body['tools'] = options.request.tools
    body['tool_choice'] = 'auto'
  }
  if (options.jsonMode === true) {
    body['response_format'] = { type: 'json_object' }
  }

  // 两个中止源取"或"：调用方主动停止（面板 / 关闭页面）与超时。
  const timeout = AbortSignal.timeout(STREAM_TIMEOUT_MS)
  const combined =
    signal === undefined
      ? timeout
      : AbortSignal.any !== undefined
        ? AbortSignal.any([signal, timeout])
        : signal

  let response: StreamResponse
  try {
    response = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal: combined,
      // 不跟随 3xx：重定向目标不会经过下一跳校验，必须直接拒绝。
      redirect: 'manual',
    })
  } catch (error) {
    if (signal?.aborted === true) throw abortError()
    throw error
  }

  if (response.status >= 300 && response.status < 400) {
    throw new Error(
      `模型接口返回重定向（HTTP ${response.status}）；为避免绕过接口地址安全校验，不会跟随重定向。` +
        '请把「接口地址」填成最终可访问的地址。',
    )
  }
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 400)
    throw new Error(`模型接口返回 ${response.status}：${detail}`)
  }
  if (response.body === undefined || response.body === null) {
    throw new Error('模型接口没有返回流式响应体：请确认该服务商支持 stream:true（OpenAI 兼容 SSE）。')
  }

  const chunks = decodeStream(response.body, combined)
  try {
    return await aggregateChatStream(sseDataLines(chunks, combined), onDelta)
  } catch (error) {
    if (signal?.aborted === true) throw abortError()
    throw error
  }
}

/** 把字节流解成文本块（跨块的多字节字符交给 TextDecoder 处理）。 */
async function* decodeStream(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  try {
    for (;;) {
      throwIfAborted(signal)
      const { done, value } = await reader.read()
      if (done) break
      if (value !== undefined) yield decoder.decode(value, { stream: true })
    }
    const tail = decoder.decode()
    if (tail !== '') yield tail
  } finally {
    // 中止时主动取消底层读取，否则连接会挂到服务端超时
    await reader.cancel().catch(() => {})
  }
}
