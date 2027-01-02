/**
 * 客户端侧的事件流：`POST /api/ai/chat/stream` → NDJSON。
 *
 * 服务端一行一个 JSON 事件（见 demo 的 `src/ai-chat-stream.ts`）；这里只做
 * 三件事：解析行、把 `delta` 回调给界面、把 `tool_call` / `done` 聚合成与
 * 非流式接口**同形**的 reply——`agent.js` 的工具循环因此不需要知道"流"。
 *
 * 停止：调用方 abort 后立刻 reject（AbortError），不再等下一行。是否"不再
 * 发起新 step"由编排层判断（agent 的 signal 检查），这里只保证当前请求断开。
 */

import { t } from './i18n.js'

/** 异常 → 一行可显示的文本。 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 中止错误（与 fetch 同名，编排层按同一判据处理）。 */
export function abortError(message = t('ai.stream.aborted')) {
  const error = new Error(message)
  error.name = 'AbortError'
  return error
}

/**
 * 错误分类的稳定结果。`kind` 是给程序分支用的，`hint` 是给人看的一句话；
 * `message` 始终保留**服务端/供应商原文**，提示只是附加。
 */
const ERROR_HINTS = {
  aborted: 'ai.stream.error.aborted',
  timeout: 'ai.stream.error.timeout',
  'rate-limit': 'ai.stream.error.rate-limit',
  server: 'ai.stream.error.server',
  auth: 'ai.stream.error.auth',
  network: 'ai.stream.error.network',
  http: 'ai.stream.error.http',
  unknown: '',
}

/** 把一个 status/错误消息归到稳定类别；不匹配返回 `unknown`。 */
function kindOf(status, message, name) {
  if (name === 'AbortError') return 'aborted'
  if (name === 'TimeoutError' || /超时/u.test(message) || /timeout/iu.test(message)) return 'timeout'
  if (status === 429) return 'rate-limit'
  if (status === 401 || status === 403) return 'auth'
  if (status >= 500 && status <= 599) return 'server'
  if (status >= 400) return 'http'
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|network/iu.test(message)) return 'network'
  return 'unknown'
}

/**
 * 错误分类：HTTP 状态优先于文案，`AbortError` / `TimeoutError` 优先于状态。
 *
 * 客户端不自己重试（重试在服务端 429/5xx 已做）；这里只把“能不能重试、
 * 该提示什么”告诉界面。取消（AbortError）永远 `retryable: false`。
 */
export function classifyChatError(error) {
  const message = messageOf(error)
  const status =
    error !== null && typeof error === 'object' && typeof error.status === 'number'
      ? error.status
      : Number(/模型接口返回\s*(\d{3})/u.exec(message)?.[1] ?? Number.NaN)
  const name = error !== null && typeof error === 'object' ? error.name : undefined
  const code =
    error !== null && typeof error === 'object' && typeof error.code === 'string'
      ? error.code
      : undefined
  const kind =
    code !== undefined && Object.hasOwn(ERROR_HINTS, code)
      ? code
      : kindOf(Number.isFinite(status) ? status : 0, message, name)
  const retryable =
    error !== null && typeof error === 'object' && typeof error.retryable === 'boolean'
      ? error.retryable
      : kind === 'timeout' || kind === 'rate-limit' || kind === 'server' || kind === 'network'
  return {
    kind,
    message,
    hint: (ERROR_HINTS[kind] ?? '') === '' ? '' : t(ERROR_HINTS[kind]),
    retryable,
    status: Number.isFinite(status) ? status : undefined,
  }
}

/** 给界面的一行提示：保留原文，只在后面补一句可操作建议。 */
export function describeChatError(error) {
  const { message, hint } = classifyChatError(error)
  return hint === '' || message.includes(hint) ? message : `${message}（${hint}）`
}

/** 把一个 HTTP 失败响应变成带分类的 Error；message 仍是服务端原文。 */
async function httpErrorFromResponse(response) {
  const detail = await errorResponseText(response)
  const error = new Error(detail)
  const { kind, retryable } = classifyChatError({ message: detail, status: response.status })
  error.status = response.status
  error.code = kind
  error.retryable = retryable
  return error
}


/**
 * 增量 NDJSON 解析器。
 *
 * 按行切分，保留未完成的尾巴；`finish()` 处理最后一行没有换行符的情况
 * （部分代理/测试流会这样收尾）。坏行**抛错**而不是静默跳过：流协议错位时
 * 静默会让 step 少一条工具调用，问题只会更晚出现。
 */
export function createNdjsonDecoder() {
  let buffer = ''
  const parseLine = (line) => {
    const text = line.trim()
    if (text === '') return null
    try {
      const parsed = JSON.parse(text)
      return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
    } catch {
      throw new Error(t('ai.stream.bad-line', { text: text.slice(0, 200) }))
    }
  }
  return {
    /** 喂一段文本，返回本轮解析出的事件数组。 */
    push(text) {
      buffer += typeof text === 'string' ? text : ''
      const events = []
      let boundary = buffer.indexOf('\n')
      while (boundary >= 0) {
        const line = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 1)
        const event = parseLine(line)
        if (event !== null) events.push(event)
        boundary = buffer.indexOf('\n')
      }
      return events
    },
    /** 流结束：处理最后一行（没有换行符时）。 */
    finish() {
      const event = parseLine(buffer)
      buffer = ''
      return event === null ? [] : [event]
    },
  }
}

/** 从 HTTP 错误响应里取可读错误（优先服务端 `error` 字段）。 */
async function errorResponseText(response) {
  try {
    const payload = await response.json()
    if (payload !== null && typeof payload === 'object') {
      const error = payload.error
      if (typeof error === 'string' && error !== '') return error
      if (error !== null && typeof error === 'object' && typeof error.message === 'string') {
        const code = typeof error.code === 'string' ? `${error.code}: ` : ''
        return `${code}${error.message}`
      }
    }
  } catch {
    // 不是 JSON：退回 text
  }
  try {
    const text = await response.text()
    if (text !== '') return text.slice(0, 400)
  } catch {
    // 读不出正文：用状态码
  }
  return t('ai.stream.http-fallback', { status: response.status })
}

/**
 * 消费一条流式响应。
 *
 * @param response fetch 的 Response（需要 `body.getReader`）
 * @param options.onEvent 每个 NDJSON 事件回调（面板据此显示 delta / 工具行）
 * @param options.signal 中止信号
 * @returns 与非流式接口同形的 `{ message, finishReason }`
 */
export async function consumeChatStream(response, options = {}) {
  const { onEvent, signal } = options
  if (response.body === null || response.body === undefined || typeof response.body.getReader !== 'function') {
    throw new Error(t('ai.stream.no-body'))
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const ndjson = createNdjsonDecoder()
  /** @type {any} */
  let reply = null
  let failure = null
  let toolCalls = []
  let finishReason = ''
  let usage
  const handle = (event) => {
    if (onEvent !== undefined) {
      try {
        onEvent(event)
      } catch {
        // 界面回调抛错不能中断读取（否则停止按钮也没了）
      }
    }
    switch (event.type) {
      case 'delta':
        break
      case 'tool_call':
        toolCalls.push({
          id: typeof event.id === 'string' ? event.id : `call_${toolCalls.length}`,
          type: 'function',
          function: {
            name: typeof event.name === 'string' ? event.name : '',
            arguments: typeof event.arguments === 'string' ? event.arguments : '{}',
          },
        })
        break
      case 'step_end':
        if (typeof event.finishReason === 'string') finishReason = event.finishReason
        if (event.usage !== null && typeof event.usage === 'object') usage = event.usage
        break
      case 'done': {
        const message = event.message
        if (event.usage !== null && typeof event.usage === 'object') usage = event.usage
        reply = {
          message:
            message !== null && typeof message === 'object'
              ? message
              : { role: 'assistant', content: null, tool_calls: toolCalls },
          finishReason:
            typeof event.finishReason === 'string' && event.finishReason !== ''
              ? event.finishReason
              : finishReason || 'stop',
          ...(usage === undefined ? {} : { usage }),
        }
        break
      }
      case 'error': {
        const error = new Error(
          typeof event.error === 'string' ? event.error : t('ai.stream.event-error'),
        )
        if (event.aborted === true) {
          error.name = 'AbortError'
          error.code = 'aborted'
          error.retryable = false
        } else {
          // 服务端（P354 起）会带 status/code/timeout 元数据；旧服务端只有 message，
          // 这里仍按消息内容分类，保证提示不退化。
          const classified = classifyChatError({
            ...(typeof event.status === 'number' ? { status: event.status } : {}),
            ...(typeof event.code === 'string' ? { code: event.code } : {}),
            ...(event.timeout === true ? { name: 'TimeoutError' } : {}),
            message: error.message,
          })
          if (classified.kind === 'timeout') error.name = 'TimeoutError'
          if (classified.kind !== 'unknown') error.code = classified.kind
          if (typeof event.status === 'number') error.status = event.status
          if (typeof event.retryable === 'boolean') error.retryable = event.retryable
          else if (classified.retryable) error.retryable = true
        }
        failure = error
        break
      }
      default:
        break
    }
  }
  try {
    for (;;) {
      if (signal?.aborted === true) throw abortError()
      const { done, value } = await reader.read()
      if (done) break
      if (value === undefined) continue
      for (const event of ndjson.push(decoder.decode(value, { stream: true }))) handle(event)
      if (failure !== null) throw failure
    }
    // 先 flush TextDecoder 的尾字节，再让 NDJSON 解析器收尾：多字节字符可能正好
    // 跨在最后一个网络块上，顺序反了会把最后一行（常见是 done）当成坏 JSON 或丢掉。
    const tail = decoder.decode()
    if (tail !== '') {
      for (const event of ndjson.push(tail)) handle(event)
    }
    for (const event of ndjson.finish()) handle(event)
    if (failure !== null) throw failure
    if (reply === null) throw new Error(t('ai.stream.no-done'))
    return reply
  } finally {
    try {
      await reader.cancel()
    } catch {
      // 已结束 / 已断开：取消失败不影响结果
    }
  }
}

/**
 * 发一轮流式对话。
 *
 * @param options.fetch fetch 实现（默认全局 fetch；测试注入）
 * @param options.url 端点（默认 `/api/ai/chat/stream`）
 * @param options.signal AbortSignal
 * @param options.onEvent 事件回调
 */
export async function postChatStream(body, options = {}) {
  const fetchImpl =
    typeof options.fetch === 'function'
      ? options.fetch
      : typeof globalThis.fetch === 'function'
        ? globalThis.fetch.bind(globalThis)
        : undefined
  if (fetchImpl === undefined) throw new Error(t('ai.stream.no-fetch'))
  const url = typeof options.url === 'string' ? options.url : '/api/ai/chat/stream'
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
    body: JSON.stringify(body),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })
  if (response.ok !== true) throw await httpErrorFromResponse(response)
  try {
    return await consumeChatStream(response, {
      ...(options.onEvent === undefined ? {} : { onEvent: options.onEvent }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
  } catch (error) {
    // 取消不重试、也不改写成服务端错误：编排层只认 AbortError。
    if (options.signal?.aborted === true && error?.name !== 'AbortError') {
      throw abortError(messageOf(error))
    }
    throw error
  }
}
