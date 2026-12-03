/**
 * 客户端流式协议测试：NDJSON 解析、增量事件、停止、HTTP 错误。
 *
 * 这一层是"停止"的前半段：abort 后必须立刻结束读取，不能等下一行；
 * 服务端发的 error(aborted) 要变成 AbortError，编排层据此不再发起新 step。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  classifyChatError,
  consumeChatStream,
  createNdjsonDecoder,
  describeChatError,
  postChatStream,
} from '../stream.js'

/** 数组 → ReadableStream（模拟网络分块）。 */
function streamOf(chunks) {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
}

const responseOf = (chunks, status = 200) => ({
  ok: status < 400,
  status,
  body: streamOf(chunks),
  json: async () => ({}),
  text: async () => '',
})

const eventLine = (event) => `${JSON.stringify(event)}\n`

test('NDJSON 解析：跨块的行、空行、最后一行没有换行符都能处理', () => {
  const decoder = createNdjsonDecoder()
  assert.deepEqual(decoder.push('{"type":"del'), [])
  assert.deepEqual(decoder.push('ta","text":"你"}\n\n{"type":"delta",'), [
    { type: 'delta', text: '你' },
  ])
  assert.deepEqual(decoder.push('"text":"好"}\n'), [{ type: 'delta', text: '好' }])
  assert.deepEqual(decoder.push('{"type":"done"}'), [])
  assert.deepEqual(decoder.finish(), [{ type: 'done' }])
})

test('NDJSON 解析：坏行直接报错，不静默少一个工具调用', () => {
  const decoder = createNdjsonDecoder()
  assert.throws(() => decoder.push('{不是 JSON}\n'), /不是 JSON 的一行/)
})

test('消费流：delta 回调、tool_call 聚合、done 返回与非流式同形的 reply', async () => {
  const seen = []
  const reply = await consumeChatStream(
    responseOf([
      eventLine({ type: 'start', model: 'fake' }),
      eventLine({ type: 'delta', text: '你' }),
      eventLine({ type: 'delta', text: '好' }),
      eventLine({
        type: 'tool_call',
        index: 0,
        id: 'call_1',
        name: 'struct_get_document',
        arguments: '{}',
      }),
      eventLine({ type: 'step_end', finishReason: 'tool_calls' }),
      eventLine({
        type: 'done',
        message: {
          role: 'assistant',
          content: '你好',
          tool_calls: [
            { id: 'call_1', type: 'function', function: { name: 'struct_get_document', arguments: '{}' } },
          ],
        },
        finishReason: 'tool_calls',
      }),
    ]),
    { onEvent: (event) => seen.push(event.type) },
  )
  assert.deepEqual(seen, ['start', 'delta', 'delta', 'tool_call', 'step_end', 'done'])
  assert.equal(reply.finishReason, 'tool_calls')
  assert.equal(reply.message.content, '你好')
  assert.equal(reply.message.tool_calls[0].function.name, 'struct_get_document')
})

test('消费流：error(aborted) → AbortError；停止后不再读', async () => {
  await assert.rejects(
    () =>
      consumeChatStream(
        responseOf([
          eventLine({ type: 'start' }),
          eventLine({ type: 'delta', text: '一半' }),
          eventLine({ type: 'error', error: '已停止', aborted: true }),
          eventLine({ type: 'delta', text: '不该到这里' }),
        ]),
      ),
    (error) => error.name === 'AbortError',
  )
})

test('消费流：没有 done 就结束 → 明确报错（不把半截当完成）', async () => {
  await assert.rejects(
    () => consumeChatStream(responseOf([eventLine({ type: 'delta', text: '半截' })])),
    /没有 done 事件/,
  )
})

test('消费流：响应体缺失 → 提示服务端未升级', async () => {
  await assert.rejects(
    () => consumeChatStream({ ok: true, status: 200, body: null }),
    /没有返回流式响应体/,
  )
})

test('postChatStream：发 stream 端点；HTTP 错误带服务端原文', async () => {
  let captured = null
  const fetchImpl = async (url, init) => {
    captured = { url, body: JSON.parse(init.body) }
    return {
      ok: false,
      status: 502,
      body: null,
      json: async () => ({ error: '模型接口返回 500' }),
      text: async () => '',
    }
  }
  await assert.rejects(
    () =>
      postChatStream(
        { messages: [{ role: 'user', content: 'x' }] },
        { fetch: fetchImpl },
      ),
    /模型接口返回 500/,
  )
  assert.equal(captured.url, '/api/ai/chat/stream')
  assert.deepEqual(captured.body.messages, [{ role: 'user', content: 'x' }])
})

test('postChatStream：流中途 abort → AbortError，不再等待后续块', async () => {
  const controller = new AbortController()
  const encoder = new TextEncoder()
  let reads = 0
  const body = {
    getReader() {
      return {
        async read() {
          reads += 1
          if (reads === 1) {
            return {
              done: false,
              value: encoder.encode(
                eventLine({ type: 'start' }) + eventLine({ type: 'delta', text: '一' }),
              ),
            }
          }
          return new Promise(() => {})
        },
        async cancel() {},
      }
    },
  }
  const fetchImpl = async () => ({ ok: true, status: 200, body, json: async () => ({}), text: async () => '' })
  await assert.rejects(
    () =>
      postChatStream(
        { messages: [{ role: 'user', content: 'x' }] },
        {
          fetch: fetchImpl,
          signal: controller.signal,
          onEvent: (event) => {
            if (event.type === 'delta') controller.abort()
          },
        },
      ),
    (error) => error.name === 'AbortError',
  )
  assert.equal(reads, 1, 'abort 之后不能再读下一块')
})

/* ─────────────────── P354：尾字节 / 错误分类 / 元数据 ─────────────────── */

/** 字节数组 → ReadableStream（可以精确切在多字节字符中间）。 */
function streamOfBytes(chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  })
}

test('尾字节：decoder.decode() 先于 ndjson.finish()，多字节字符跨最后一块也不丢 done', async () => {
  const done = JSON.stringify({
    type: 'done',
    message: { role: 'assistant', content: '好' },
    finishReason: 'stop',
  })
  const encoder = new TextEncoder()
  const bytes = encoder.encode(done) // 故意没有换行符
  const charIndex = done.indexOf('好')
  const cut = charIndex + 1 // 切在“好”的 UTF-8 字节中间
  const reply = await consumeChatStream({
    ok: true,
    status: 200,
    body: streamOfBytes([bytes.slice(0, cut), bytes.slice(cut)]),
    json: async () => ({}),
    text: async () => '',
  })
  assert.equal(reply.message.content, '好')
  assert.equal(reply.finishReason, 'stop')
})

test('错误分类：取消不重试；超时/429/5xx/401 各有可操作提示，原文保留', () => {
  const aborted = Object.assign(new Error('请求已停止'), { name: 'AbortError' })
  const abortedInfo = classifyChatError(aborted)
  assert.equal(abortedInfo.kind, 'aborted')
  assert.equal(abortedInfo.retryable, false)

  const timeout = Object.assign(new Error('模型流式请求在 120 秒内没有完成'), {
    name: 'TimeoutError',
  })
  const timeoutInfo = classifyChatError(timeout)
  assert.equal(timeoutInfo.kind, 'timeout')
  assert.equal(timeoutInfo.retryable, true)
  assert.match(timeoutInfo.hint, /不是你点了停止/u)

  const limited = classifyChatError(new Error('模型接口返回 429：rate limited'))
  assert.equal(limited.kind, 'rate-limit')
  assert.equal(limited.retryable, true)
  assert.equal(limited.status, 429)

  const server = classifyChatError(new Error('模型接口返回 503：upstream down'))
  assert.equal(server.kind, 'server')
  assert.equal(server.retryable, true)
  assert.match(server.message, /upstream down/u)

  const auth = classifyChatError(new Error('模型接口返回 401：invalid key'))
  assert.equal(auth.kind, 'auth')
  assert.equal(auth.retryable, false)
  assert.match(auth.hint, /API Key/u)

  // describeChatError 只追加提示，不替换原文。
  const described = describeChatError(new Error('模型接口返回 500：boom'))
  assert.match(described, /^模型接口返回 500：boom/u)
  assert.match(described, /服务商暂时不可用/u)
})

test('消费流：error 事件带 status/code/retryable 时原样挂到 Error 上（旧服务端仍按文案分类）', async () => {
  await assert.rejects(
    () =>
      consumeChatStream(
        responseOf([
          eventLine({ type: 'start' }),
          eventLine({
            type: 'error',
            error: '模型接口返回 429：rate limited',
            status: 429,
            code: 'rate-limit',
            retryable: true,
          }),
        ]),
      ),
    (error) => {
      assert.equal(error.status, 429)
      assert.equal(error.code, 'rate-limit')
      assert.equal(error.retryable, true)
      assert.match(error.message, /rate limited/u)
      return true
    },
  )

  // 超时事件（不是 aborted）：必须是 TimeoutError，不能混成用户停止。
  await assert.rejects(
    () =>
      consumeChatStream(
        responseOf([
          eventLine({
            type: 'error',
            error: '模型流式请求在 120 秒内没有完成',
            timeout: true,
          }),
        ]),
      ),
    (error) => error.name === 'TimeoutError' && error.code === 'timeout',
  )
})

test('postChatStream：429 / 5xx 的 HTTP 错误带 status/retryable，取消不重试', async () => {
  const limited = async () => ({
    ok: false,
    status: 429,
    body: null,
    json: async () => ({ error: 'rate limited' }),
    text: async () => '',
  })
  await assert.rejects(
    () => postChatStream({ messages: [{ role: 'user', content: 'x' }] }, { fetch: limited }),
    (error) => {
      assert.equal(error.status, 429)
      assert.equal(error.code, 'rate-limit')
      assert.equal(error.retryable, true)
      assert.match(error.message, /rate limited/u)
      return true
    },
  )

  const controller = new AbortController()
  controller.abort()
  let calls = 0
  const abortedFetch = async () => {
    calls += 1
    throw Object.assign(new Error('请求已停止'), { name: 'AbortError' })
  }
  await assert.rejects(
    () =>
      postChatStream(
        { messages: [{ role: 'user', content: 'x' }] },
        { fetch: abortedFetch, signal: controller.signal },
      ),
    (error) => error.name === 'AbortError' && error.code !== 'rate-limit',
  )
  assert.equal(calls, 1, '取消后只调用一次 fetch，不自动重试')
})
