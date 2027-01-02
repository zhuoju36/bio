import { hostnameOf, resolveAiRequestBaseUrl } from './base-url.ts'
import type { LookupLike } from './base-url.ts'
import { describeImageProviderError, messagesHaveImageParts } from './image-errors.ts'
import { normalizeProviderUsage } from './index.ts'
import type { ChatReply, ProviderChatMessage, ProviderUsage, ToolCall } from './index.ts'
import { createPinnedFetch } from './pinned-fetch.ts'
import type { PinnedFetchHandle } from './pinned-fetch.ts'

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

/** 流式请求的超时：与一次性请求同口径（覆盖**全部重试**，不是每次重试各 120s）。 */
const STREAM_TIMEOUT_MS = 120_000

/** 最多尝试次数（首次 + 2 次重试）。 */
const STREAM_MAX_ATTEMPTS = 3

/** 指数退避基数 / 单次等待上限（毫秒）。 */
const STREAM_RETRY_BASE_MS = 500
const STREAM_RETRY_MAX_MS = 8_000

/** `Retry-After` 的等待上限：再长就不如让用户自己稍后重试。 */
const STREAM_RETRY_AFTER_MAX_MS = 30_000

/**
 * 流式响应体。
 *
 * `body` 是真正的增量来源；`text` / `json` 只用于错误响应（供应商拒绝时
 * 仍然返回普通 JSON）。声明成可选，假 fetch 可以只给文本。
 * `headers` 也只用于错误响应：读 `Retry-After` 决定 429/5xx 的等待时间。
 */
export interface StreamResponse {
  readonly ok: boolean
  readonly status: number
  text(): Promise<string>
  json(): Promise<unknown>
  readonly body?: ReadableStream<Uint8Array> | null
  readonly headers?: { get(name: string): string | null }
}

/** 重试配置（单测注入，避免真的等 500ms/1s）。 */
export interface StreamRetryOptions {
  /** 最多尝试次数（含首次），默认 3。 */
  readonly maxAttempts?: number
  /** 指数退避基数（毫秒），默认 500。 */
  readonly baseDelayMs?: number
  /** 单次退避上限（毫秒），默认 8000。 */
  readonly maxDelayMs?: number
  /** 等待实现（测试注入，避免真实计时）。 */
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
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

/** 流式错误分类：调用方（客户端/服务端）按 `code` 决定提示，不匹配 message。 */
export type StreamErrorCode =
  | 'aborted'
  | 'timeout'
  | 'rate-limit'
  | 'server'
  | 'auth'
  | 'image-input-unsupported'
  | 'http'

/** 带分类元数据的错误：message 通常是供应商原文；图片被拒时是可操作提示。 */
export interface StreamError extends Error {
  code?: StreamErrorCode
  status?: number
  retryable?: boolean
}

/** 中止错误：与 fetch 的 AbortError 同名，调用方按同一个判据处理。 */
export function abortError(message = '请求已停止'): Error {
  const error = new Error(message)
  error.name = 'AbortError'
  return error
}

/**
 * 超时错误：**不是**用户点了停止。
 *
 * 与 `AbortError` 分开是必须的：编排层看到 `AbortError` 会认为"用户要停，
 * 别再发起新 step"，而 120s 超时应当作为可重试的失败提示给用户。
 */
export function timeoutError(timeoutMs = STREAM_TIMEOUT_MS): StreamError {
  const error = new Error(
    `模型流式请求在 ${Math.round(timeoutMs / 1000)} 秒内没有完成：这是连接/供应商超时，` +
      '不是你点了停止。稍后可重试；若反复超时，请检查网络、代理或接口地址。',
  ) as StreamError
  error.name = 'TimeoutError'
  error.code = 'timeout'
  error.retryable = true
  return error
}

/** 显式检查信号（不必等 fetch 自己抛）。 */
export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted === true) throw abortError()
}

/** 用函数读取 `aborted`：避免 TS 把一次 false 判断当成后续不可变的类型收窄。 */
function abortedNow(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

/** 用户停止优先于超时：两者同时置位时用户意图更强。 */
function throwStopOr(error: unknown, signal: AbortSignal | undefined, combined: AbortSignal): never {
  if (signal?.aborted === true) throw abortError()
  if (combined.aborted === true) throw timeoutError()
  throw error
}

/** 429 / 5xx 是唯一值得重试的 HTTP 状态；其余 4xx 重试只会重复犯错。 */
function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599)
}

function errorCodeForStatus(status: number): StreamErrorCode {
  if (status === 429) return 'rate-limit'
  if (status === 401 || status === 403) return 'auth'
  if (status >= 500 && status <= 599) return 'server'
  return 'http'
}

/**
 * HTTP 失败错误：message 保持既有格式（`模型接口返回 <status>：<供应商原文>`），
 * 另挂 `status/code/retryable` 供客户端分类提示。带图片的请求收到
 * 400/422/415 且供应商明确拒绝图片/多模态时，message 换成可操作提示
 * （见 `image-errors.ts`），其它错误保持原文不裁剪/不替换。
 */
export function httpStreamError(
  status: number,
  detail: string,
  hasImages = false,
): StreamError {
  const imageHint = hasImages ? describeImageProviderError(status, detail) : undefined
  const error = new Error(
    imageHint ??
      (detail === '' ? `模型接口返回 ${status}` : `模型接口返回 ${status}：${detail}`),
  ) as StreamError
  error.name = 'StreamHttpError'
  error.status = status
  error.code =
    imageHint !== undefined && status !== 413
      ? 'image-input-unsupported'
      : errorCodeForStatus(status)
  error.retryable = isRetryableStatus(status)
  return error
}

/** 解析 `Retry-After`（秒数或 HTTP 日期）；无效/过旧返回 `undefined`。 */
export function parseRetryAfterMs(value: string | null | undefined): number | undefined {
  if (value === null || value === undefined) return undefined
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  if (/^\d+$/.test(trimmed)) {
    return Math.min(Number(trimmed) * 1000, STREAM_RETRY_AFTER_MAX_MS)
  }
  const at = Date.parse(trimmed)
  if (!Number.isFinite(at)) return undefined
  return Math.min(Math.max(0, at - Date.now()), STREAM_RETRY_AFTER_MAX_MS)
}

/** 默认可中止等待：超时/停止时立刻退出，不把退避时间白等完。 */
function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(abortError())
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(abortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** 发一轮**流式**请求并聚合；`onDelta` 在正文到达时同步回调。 */
export interface StreamCompletionOptions {
  readonly baseUrl: string
  readonly apiKey: string | undefined
  readonly model: string
  readonly provider?: string
  /** 可选：顶层 `reasoning_effort`（思考强度）；缺省 = 不发送，由服务商默认。 */
  readonly reasoningEffort?: string
  readonly request: { readonly messages: readonly ProviderChatMessage[]; readonly tools?: readonly unknown[] }
  readonly signal?: AbortSignal
  readonly onDelta?: (text: string) => void
  /**
   * 要求供应商返回合法 JSON 对象（OpenAI 兼容的 `response_format: json_object`）。
   *
   * 只给 planner / reviewer 用：它们的整个输出就是计划 / verdict JSON，真实模型
   * 偶尔会漏掉围栏、在 JSON 前后写解释段，甚至输出非法 JSON。JSON 模式把
   * "结构正确"从提示词约束升级为协议约束；当请求同时携带 `tools` 时不发送
   * `response_format`，避免部分 OpenAI 兼容 / 本地端点返回 HTTP 400。
   */
  readonly jsonMode?: boolean
  readonly fetchImpl?: StreamFetchLike
  /** 本地开发显式放行回环 http；默认 `false`。 */
  readonly allowLocalInsecure?: boolean
  /** 允许私网 / 回环地址（设置页确认后）。 */
  readonly allowPrivateNetwork?: boolean
  /** 发请求前的 DNS 解析；注入式 transport（单测）可省略。 */
  readonly lookup?: LookupLike
  /** 整个流式请求（含重试）的超时，默认 120s；测试注入短超时。 */
  readonly timeoutMs?: number
  /** 429/5xx 重试策略；默认 3 次尝试、500ms 起指数退避、单次上限 8s。 */
  readonly retry?: StreamRetryOptions
}

export async function requestChatCompletionStream(
  options: StreamCompletionOptions,
): Promise<ChatReply> {
  const { apiKey, model, signal, onDelta } = options
  if (apiKey === undefined) {
    throw new Error(
      '缺少模型 API Key：请在 设置 → AI 助手 中填写「API Key」。',
    )
  }
  throwIfAborted(signal)
  const baseUrl = options.baseUrl.replace(/\/+$/, '')

  const body: Record<string, unknown> = {
    model,
    messages: options.request.messages,
    stream: true,
  }
  if (options.reasoningEffort !== undefined && options.reasoningEffort !== '') {
    body['reasoning_effort'] = options.reasoningEffort
  }
  const hasTools = options.request.tools !== undefined && options.request.tools.length > 0
  if (hasTools) {
    body['tools'] = options.request.tools
    body['tool_choice'] = 'auto'
  }
  if (options.jsonMode === true && !hasTools) {
    body['response_format'] = { type: 'json_object' }
  }

  // 两个中止源取"或"：调用方主动停止（面板 / 关闭页面）与超时。
  // 超时信号覆盖**全部重试**：不能每重试一次就重新获得 120s。
  // 注意：不用 `AbortSignal.timeout(timeoutMs)`——Node 中它是 unref 定时器，
  // 在无真实 socket（如单测 mock fetch）时事件循环会提前退出导致挂起报错；
  // 改用显式 AbortController + setTimeout 并在 finally 清理，既不泄漏又确定性触发。
  const timeoutMs =
    options.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : STREAM_TIMEOUT_MS
  const timeoutController = new AbortController()
  const timeoutTimer = setTimeout(() => {
    timeoutController.abort(timeoutError(timeoutMs))
  }, timeoutMs)
  const timeout = timeoutController.signal
  const combined =
    signal === undefined
      ? timeout
      : AbortSignal.any !== undefined
        ? AbortSignal.any([signal, timeout])
        : signal

  let activePinned: PinnedFetchHandle | undefined
  try {
    const retry = options.retry ?? {}
    const maxAttempts = Math.max(1, Math.floor(retry.maxAttempts ?? STREAM_MAX_ATTEMPTS))
    const baseDelay = Math.max(0, retry.baseDelayMs ?? STREAM_RETRY_BASE_MS)
    const maxDelay = Math.max(0, retry.maxDelayMs ?? STREAM_RETRY_MAX_MS)
    const sleep = retry.sleep ?? defaultSleep
    const url = `${baseUrl}/chat/completions`
    const init = {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal: combined,
      // 不跟随 3xx：重定向目标不会经过下一跳校验，必须直接拒绝。
      redirect: 'manual' as const,
    }

    let response: StreamResponse | undefined
    for (let attempt = 1; ; attempt += 1) {
      throwIfAborted(signal)
      if (abortedNow(combined)) throw timeoutError(timeoutMs)

      // 每次尝试（含 429/5xx 重试）前重新做安全校验与 DNS 锁定，
      // 避免重试退避窗口（500ms–30s）内发生 DNS rebinding 到内网或云元数据。
      const validated = await resolveAiRequestBaseUrl(baseUrl, {
        resolveDns: options.fetchImpl === undefined,
        ...(options.allowLocalInsecure === undefined
          ? {}
          : { allowLocalInsecure: options.allowLocalInsecure }),
        ...(options.allowPrivateNetwork === undefined
          ? {}
          : { allowPrivateNetwork: options.allowPrivateNetwork }),
        ...(options.lookup === undefined ? {} : { lookup: options.lookup }),
      })

      throwIfAborted(signal)
      if (abortedNow(combined)) throw timeoutError(timeoutMs)

      let attemptPinned: PinnedFetchHandle | undefined
      if (options.fetchImpl === undefined && validated.resolvedAddresses !== undefined) {
        attemptPinned = createPinnedFetch(hostnameOf(validated.url), validated.resolvedAddresses)
      }
      const attemptFetch: StreamFetchLike =
        options.fetchImpl ?? attemptPinned?.fetch ?? (fetch as unknown as StreamFetchLike)

      try {
        response = await attemptFetch(url, init)
      } catch (error) {
        attemptPinned?.close()
        throwStopOr(error, signal, combined)
      }
      // 429 / 5xx 才重试；用户停止或超时在下一轮开头/等待里立刻退出。
      if (!isRetryableStatus(response.status) || attempt >= maxAttempts) {
        activePinned = attemptPinned
        break
      }
      // 丢弃错误响应体，避免重试时连接一直占着；原文只用于最后一次报错。
      try {
        await response.text().catch(() => '')
      } catch (error) {
        attemptPinned?.close()
        throwStopOr(error, signal, combined)
      }
      attemptPinned?.close()
      const retryAfter = parseRetryAfterMs(response.headers?.get('retry-after'))
      const backoff = Math.min(baseDelay * 2 ** (attempt - 1), maxDelay)
      try {
        // 有 Retry-After 时尊重它（上限 30s），否则指数退避。
        await sleep(retryAfter ?? backoff, combined)
      } catch (error) {
        throwStopOr(error, signal, combined)
      }
    }

    if (response === undefined) {
      throw new Error('模型流式请求没有拿到响应：这不应发生，请报告为缺陷。')
    }
    // 响应头已经回来，但用户停止/超时可能在读 body 前刚发生：先按停止语义退出。
    if (abortedNow(signal)) throw abortError()
    if (abortedNow(combined)) throw timeoutError(timeoutMs)
    if (response.status >= 300 && response.status < 400) {
      throw new Error(
        `模型接口返回重定向（HTTP ${response.status}）；为避免绕过接口地址安全校验，不会跟随重定向。` +
          '请把「接口地址」填成最终可访问的地址。',
      )
    }
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 400)
      // 读错误正文时超时/停止：返回超时/停止，而不是把空正文当服务商错误。
      if (abortedNow(signal)) throw abortError()
      if (abortedNow(combined)) throw timeoutError(timeoutMs)
      throw httpStreamError(
        response.status,
        detail,
        messagesHaveImageParts(options.request.messages),
      )
    }
    if (response.body === undefined || response.body === null) {
      throw new Error('模型接口没有返回流式响应体：请确认该服务商支持 stream:true（OpenAI 兼容 SSE）。')
    }

    const chunks = decodeStream(response.body, combined)
    try {
      return await aggregateChatStream(sseDataLines(chunks, combined), onDelta)
    } catch (error) {
      return throwStopOr(error, signal, combined)
    }
  } finally {
    activePinned?.close()
    clearTimeout(timeoutTimer)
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
