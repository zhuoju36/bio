import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  aggregateChatStream,
  httpStreamError,
  requestChatCompletionStream,
  sseDataLines,
} from './stream.ts'
import type { StreamFetchLike, StreamResponse } from './stream.ts'

/**
 * 流式聚合的测试。
 *
 * 钉的是分片规则本身：`arguments` 跨卡拼接、`index` 乱序、只有第一片带
 * `name`、`[DONE]` 终止、SSE 的 CRLF / 多 data 行、以及中止后不再聚合。
 * 这些不是覆盖行的用例——每一条都对应一次真机上很难复现的协议错位。
 */

/** 数组 → 异步迭代器（模拟网络分块）。 */
async function* chunksOf(...chunks: string[]): AsyncGenerator<string> {
  for (const chunk of chunks) yield chunk
}

/** 把 data 负载包成 SSE 块（默认双换行结尾）。 */
const sse = (payload: unknown): string =>
  `data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`

/** 聚合层吃的是 data 负载本身（不是带前缀的 SSE 行）。 */
const payload = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value)

/** 一步 delta 的最简 payload。 */
const delta = (content: string, finish: string | null = null) => ({
  choices: [{ delta: { content }, finish_reason: finish }],
})

test('流式聚合：正文增量按顺序回调，结束后 message 是完整文本', async () => {
  const seen: string[] = []
  const reply = await aggregateChatStream(
    chunksOf(payload(delta('你')), payload(delta('好')), payload(delta('', 'stop')), payload('[DONE]')),
    (text) => seen.push(text),
  )
  assert.deepEqual(seen, ['你', '好'])
  assert.equal(reply.message.content, '你好')
  assert.equal(reply.finishReason, 'stop')
  assert.equal(reply.message.tool_calls, undefined)
})

test('流式聚合：tool_calls 分片按 index 拼接（name 只在第一片、arguments 跨多片）', async () => {
  const payloads = chunksOf(
    payload({
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, id: 'call_a', type: 'function', function: { name: 'struct_get', arguments: '' } },
            ],
          },
        },
      ],
    }),
    payload({
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 1, id: 'call_b', type: 'function', function: { name: 'struct_update', arguments: '{"id":' } },
            ],
          },
        },
      ],
    }),
    payload({
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, function: { arguments: '{"id": 2' } },
              { index: 1, function: { arguments: ' 3}' } },
            ],
          },
        },
      ],
    }),
    payload({
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, function: { arguments: '}' } }],
          },
          finish_reason: 'tool_calls',
        },
      ],
    }),
    payload('[DONE]'),
  )
  const reply = await aggregateChatStream(payloads)
  assert.equal(reply.finishReason, 'tool_calls')
  assert.equal(reply.message.content, null)
  assert.equal(reply.message.tool_calls?.length, 2)
  assert.deepEqual(
    reply.message.tool_calls?.map((call) => ({ id: call.id, name: call.function.name, arguments: call.function.arguments })),
    [
      { id: 'call_a', name: 'struct_get', arguments: '{"id": 2}' },
      { id: 'call_b', name: 'struct_update', arguments: '{"id": 3}' },
    ],
  )
})

test('流式聚合：缺 id 的 tool_call 补确定占位，缺 arguments 补 {}（配对不能断）', async () => {
  const reply = await aggregateChatStream(
    chunksOf(
      payload({
        choices: [{ delta: { tool_calls: [{ function: { name: 'struct_run' } }] } }],
      }),
      payload('[DONE]'),
    ),
  )
  const call = reply.message.tool_calls?.[0]
  assert.equal(call?.id, 'call_0')
  assert.equal(call?.function.name, 'struct_run')
  assert.equal(call?.function.arguments, '{}')
})

test('流式聚合：畸形片段报可操作错误，而不是静默丢掉一个 step', async () => {
  await assert.rejects(
    () => aggregateChatStream(chunksOf('{不是 JSON}')),
    /模型流返回了不是 JSON 的片段/,
  )
})

test('SSE 解析：CRLF、注释行、多 data 行、跨块的行都能还原', async () => {
  const data = []
  for await (const payload of sseDataLines(
    chunksOf(
      ': keep-alive\r\n\r\n',
      'event: message\r\ndata: {"a":\r\n',
      'data: 1}\r\n\r\n',
      'data: [DONE]\r\n\r\n',
      // 最后一块没有空行收尾
      'data: {"tail":true}',
    ),
  )) {
    data.push(payload)
  }
  assert.deepEqual(data, ['{"a":\n1}', '[DONE]', '{"tail":true}'])
})

test('requestChatCompletionStream：真的发 stream:true，并把字节流聚合回来', async () => {
  const seen: string[] = []
  let body: Record<string, unknown> | undefined
  const fetchImpl: StreamFetchLike = async (_url, init) => {
    body = JSON.parse(init.body ?? '{}') as Record<string, unknown>
    const encoder = new TextEncoder()
    const bytes = encoder.encode(
      sse(delta('流式')) + sse(delta('成功')) + sse(delta('', 'stop')) + sse('[DONE]'),
    )
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        // 故意按 7 字节切块：验证 TextDecoder 的跨块多字节处理
        for (let offset = 0; offset < bytes.length; offset += 7) {
          controller.enqueue(bytes.slice(offset, offset + 7))
        }
        controller.close()
      },
    })
    return { ok: true, status: 200, text: async () => '', json: async () => ({}), body: stream }
  }
  const reply = await requestChatCompletionStream({
    baseUrl: 'https://example.test/v1',
    apiKey: 'secret',
    model: 'fake-model',
    reasoningEffort: 'high',
    request: { messages: [{ role: 'user', content: '你好' }] },
    onDelta: (text) => seen.push(text),
    fetchImpl,
  })
  assert.equal(body?.['stream'], true)
  assert.equal(body?.['model'], 'fake-model')
  assert.equal(body?.['reasoning_effort'], 'high')
  assert.deepEqual(seen, ['流式', '成功'])
  assert.equal(reply.message.content, '流式成功')
})

test('requestChatCompletionStream：planner / reviewer 的 JSON 模式真的发 response_format（真实模型不守围栏时靠它兜底）', async () => {
  let body: Record<string, unknown> | undefined
  const fetchImpl: StreamFetchLike = async (_url, init) => {
    body = JSON.parse(init.body ?? '{}') as Record<string, unknown>
    const bytes = new TextEncoder().encode(sse(delta('{"verdict":"pass","findings":[]}', 'stop')) + sse('[DONE]'))
    return {
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => ({}),
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes)
          controller.close()
        },
      }),
    }
  }
  const reply = await requestChatCompletionStream({
    baseUrl: 'https://example.test/v1',
    apiKey: 'secret',
    model: 'fake-model',
    request: { messages: [{ role: 'user', content: '复核' }] },
    jsonMode: true,
    fetchImpl,
  })
  assert.deepEqual(body?.['response_format'], { type: 'json_object' })
  assert.equal(reply.message.content, '{"verdict":"pass","findings":[]}')

  // 不传 jsonMode（普通对话 / modeler）时不能带 response_format：
  // 那会把"自然语言回复"也强行变成 JSON。
  await requestChatCompletionStream({
    baseUrl: 'https://example.test/v1',
    apiKey: 'secret',
    model: 'fake-model',
    request: { messages: [{ role: 'user', content: '你好' }] },
    fetchImpl,
  })
  assert.equal(body?.['response_format'], undefined)

  // 同时传 tools 时不带 response_format，避免部分 OpenAI 兼容/本地端点报 400。
  await requestChatCompletionStream({
    baseUrl: 'https://example.test/v1',
    apiKey: 'secret',
    model: 'fake-model',
    request: {
      messages: [{ role: 'user', content: '复核' }],
      tools: [{ type: 'function', function: { name: 'struct_get', parameters: {} } }],
    },
    jsonMode: true,
    fetchImpl,
  })
  assert.equal(body?.['response_format'], undefined)
  assert.ok(Array.isArray(body?.['tools']))

  // 空 tools 数组视为没有工具，仍发送 response_format。
  await requestChatCompletionStream({
    baseUrl: 'https://example.test/v1',
    apiKey: 'secret',
    model: 'fake-model',
    request: { messages: [{ role: 'user', content: '复核' }], tools: [] },
    jsonMode: true,
    fetchImpl,
  })
  assert.deepEqual(body?.['response_format'], { type: 'json_object' })
})

test('requestChatCompletionStream：HTTP 失败把服务商原文带出来', async () => {
  const fetchImpl: StreamFetchLike = async () =>
    ({
      ok: false,
      status: 401,
      text: async () => '{"error":"invalid key"}',
      json: async () => ({}),
    }) satisfies StreamResponse
  await assert.rejects(
    () =>
      requestChatCompletionStream({
        baseUrl: 'https://example.test',
        apiKey: 'secret',
        model: 'fake-model',
        request: { messages: [] },
        fetchImpl,
      }),
    /模型接口返回 401.*invalid key/,
  )
})

test('requestChatCompletionStream：含图片的 415 图片错误映射为可操作提示', async () => {
  const fetchImpl: StreamFetchLike = async () =>
    ({
      ok: false,
      status: 415,
      text: async () => 'multimodal input is not supported by this model',
      json: async () => ({}),
    }) satisfies StreamResponse
  await assert.rejects(
    () =>
      requestChatCompletionStream({
        baseUrl: 'https://example.test',
        apiKey: 'secret',
        model: 'text-only',
        request: {
          messages: [
            {
              role: 'user',
              content: [
                { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } },
              ],
            },
          ],
        },
        fetchImpl,
      }),
    /当前模型\/接口拒绝了图片输入（HTTP 415）.*支持视觉.*关闭「图片输入」/u,
  )
})

test('requestChatCompletionStream：已中止的信号不会再发请求', async () => {
  let called = false
  const controller = new AbortController()
  controller.abort()
  const fetchImpl: StreamFetchLike = async () => {
    called = true
    throw new Error('不该到这里')
  }
  await assert.rejects(
    () =>
      requestChatCompletionStream({
        baseUrl: 'https://example.test',
        apiKey: 'secret',
        model: 'fake-model',
        request: { messages: [] },
        signal: controller.signal,
        fetchImpl,
      }),
    (error: unknown) => (error as Error).name === 'AbortError',
  )
  assert.equal(called, false)
})

/* ─────────────────── P354：超时 / 重试 / 尾字节 ─────────────────── */

/** 成功 SSE 响应（默认一个 delta + finish + [DONE]）。 */
function okStream(content = '成功', finish = 'stop'): StreamResponse {
  const bytes = new TextEncoder().encode(
    sse(delta(content, finish)) + sse('[DONE]'),
  )
  return {
    ok: true,
    status: 200,
    text: async () => '',
    json: async () => ({}),
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes)
        controller.close()
      },
    }),
  }
}

/** 错误响应（可带 Retry-After）。 */
function errorResponse(status: number, detail: string, retryAfter?: string): StreamResponse {
  return {
    ok: false,
    status,
    text: async () => detail,
    json: async () => ({}),
    ...(retryAfter === undefined
      ? {}
      : { headers: { get: (name: string) => (name.toLowerCase() === 'retry-after' ? retryAfter : null) } }),
  }
}

test('重试：429 + Retry-After 等待后重试成功，错误原文只在最终失败时抛出', async () => {
  const delays: number[] = []
  let calls = 0
  const fetchImpl: StreamFetchLike = async () => {
    calls += 1
    if (calls === 1) return errorResponse(429, 'rate limited', '2')
    return okStream('好后')
  }
  const reply = await requestChatCompletionStream({
    baseUrl: 'https://example.test',
    apiKey: 'secret',
    model: 'fake-model',
    request: { messages: [] },
    fetchImpl,
    retry: {
      maxAttempts: 3,
      baseDelayMs: 1,
      maxDelayMs: 10,
      sleep: async (ms) => {
        delays.push(ms)
      },
    },
  })
  assert.equal(calls, 2)
  assert.deepEqual(delays, [2000], 'Retry-After: 2 应等待 2000ms，而不是指数退避的 1ms')
  assert.equal(reply.message.content, '好后')
})

test('重试：5xx 指数退避且最多 3 次；最终错误保留 status/retryable 与供应商原文', async () => {
  const delays: number[] = []
  let calls = 0
  const fetchImpl: StreamFetchLike = async () => {
    calls += 1
    return errorResponse(500, 'upstream down')
  }
  await assert.rejects(
    () =>
      requestChatCompletionStream({
        baseUrl: 'https://example.test',
        apiKey: 'secret',
        model: 'fake-model',
        request: { messages: [] },
        fetchImpl,
        retry: {
          maxAttempts: 3,
          baseDelayMs: 5,
          maxDelayMs: 10,
          sleep: async (ms) => {
            delays.push(ms)
          },
        },
      }),
    (error: unknown) => {
      const streamError = error as { message: string; status?: number; retryable?: boolean; code?: string }
      assert.match(streamError.message, /模型接口返回 500：upstream down/u)
      assert.equal(streamError.status, 500)
      assert.equal(streamError.retryable, true)
      assert.equal(streamError.code, 'server')
      return true
    },
  )
  assert.equal(calls, 3, '首次 + 2 次重试')
  assert.deepEqual(delays, [5, 10], '指数退避 5ms → 10ms（上限 10ms）')
})

test('重试：401 不重试（避免重复送坏 Key）', async () => {
  let calls = 0
  const fetchImpl: StreamFetchLike = async () => {
    calls += 1
    return errorResponse(401, 'invalid key')
  }
  await assert.rejects(
    () =>
      requestChatCompletionStream({
        baseUrl: 'https://example.test',
        apiKey: 'secret',
        model: 'fake-model',
        request: { messages: [] },
        fetchImpl,
        retry: { maxAttempts: 3, sleep: async () => {} },
      }),
    /模型接口返回 401：invalid key/u,
  )
  assert.equal(calls, 1)
})

test('重试：等待期间用户停止 → AbortError，且不再发下一次请求', async () => {
  const controller = new AbortController()
  let calls = 0
  const fetchImpl: StreamFetchLike = async () => {
    calls += 1
    return errorResponse(429, 'slow down')
  }
  await assert.rejects(
    () =>
      requestChatCompletionStream({
        baseUrl: 'https://example.test',
        apiKey: 'secret',
        model: 'fake-model',
        request: { messages: [] },
        signal: controller.signal,
        fetchImpl,
        retry: {
          maxAttempts: 3,
          sleep: async () => {
            controller.abort()
            const error = new Error('已停止')
            error.name = 'AbortError'
            throw error
          },
        },
      }),
    (error: unknown) => (error as Error).name === 'AbortError',
  )
  assert.equal(calls, 1, '停止后不能再发重试请求')
})

test('超时：fetch 卡住 → TimeoutError（不是用户停止的 AbortError）', async () => {
  const fetchImpl: StreamFetchLike = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal?.addEventListener(
        'abort',
        () => reject(init.signal?.reason ?? new Error('aborted')),
        { once: true },
      )
    })
  await assert.rejects(
    () =>
      requestChatCompletionStream({
        baseUrl: 'https://example.test',
        apiKey: 'secret',
        model: 'fake-model',
        request: { messages: [] },
        fetchImpl,
        timeoutMs: 20,
      }),
    (error: unknown) => {
      const value = error as { name: string; code?: string; message: string }
      assert.equal(value.name, 'TimeoutError')
      assert.equal(value.code, 'timeout')
      assert.match(value.message, /超时/u)
      assert.doesNotMatch(value.message, /请求已停止/u)
      return true
    },
  )
})

test('超时：响应体读取卡住也报 TimeoutError，不被折叠成 AbortError', async () => {
  const fetchImpl: StreamFetchLike = async (_url, init) => ({
    ok: true,
    status: 200,
    text: async () => '',
    json: async () => ({}),
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        init.signal?.addEventListener(
          'abort',
          () => controller.error(init.signal?.reason ?? new Error('aborted')),
          { once: true },
        )
      },
    }),
  })
  await assert.rejects(
    () =>
      requestChatCompletionStream({
        baseUrl: 'https://example.test',
        apiKey: 'secret',
        model: 'fake-model',
        request: { messages: [] },
        fetchImpl,
        timeoutMs: 20,
      }),
    (error: unknown) => (error as Error).name === 'TimeoutError',
  )
})

test('尾字节：最后一块没有 SSE 空行、且多字节字符跨块时也不丢字', async () => {
  const frame = `data: ${JSON.stringify(delta('你好', 'stop'))}` // 故意没有 \n\n 收尾
  const bytes = new TextEncoder().encode(frame)
  // 切在“好”字中间：decoder 必须把尾字节 flush 出来，聚合层才能看见完整字符。
  const cut = frame.indexOf('好') + 1
  const fetchImpl: StreamFetchLike = async () => ({
    ok: true,
    status: 200,
    text: async () => '',
    json: async () => ({}),
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, cut))
        controller.enqueue(bytes.slice(cut))
        controller.close()
      },
    }),
  })
  const reply = await requestChatCompletionStream({
    baseUrl: 'https://example.test',
    apiKey: 'secret',
    model: 'fake-model',
    request: { messages: [] },
    fetchImpl,
  })
  assert.equal(reply.message.content, '你好')
  assert.equal(reply.finishReason, 'stop')
})

test('超时：读取错误响应体卡住也报 TimeoutError，不把空正文冒充服务商错误', async () => {
  const fetchImpl: StreamFetchLike = async (_url, init) => ({
    ok: false,
    status: 500,
    json: async () => ({}),
    text: () =>
      new Promise<string>((_resolve, reject) => {
        init.signal?.addEventListener(
          'abort',
          () => reject(init.signal?.reason ?? new Error('aborted')),
          { once: true },
        )
      }),
  })
  await assert.rejects(
    () =>
      requestChatCompletionStream({
        baseUrl: 'https://example.test',
        apiKey: 'secret',
        model: 'fake-model',
        request: { messages: [] },
        fetchImpl,
        timeoutMs: 20,
      }),
    (error: unknown) => (error as Error).name === 'TimeoutError',
  )
})

test('ADR-0083 P2-8：httpStreamError 避免 revision/上下文溢出误判，覆盖 DeepSeek/中文/413 并透传 code', () => {
  // 词边界保护：revision / division 不应被误判为不支持视觉
  const revErr = httpStreamError(400, 'invalid model revision id', true)
  assert.equal(revErr.code, 'http')
  assert.doesNotMatch(revErr.message, /拒绝了图片输入/u)

  // 上下文溢出即使提到 image tokens 也不应被改写为不支持视觉
  const ctxErr = httpStreamError(400, 'maximum context length exceeded: 120000 image tokens', true)
  assert.equal(ctxErr.code, 'http')
  assert.doesNotMatch(ctxErr.message, /拒绝了图片输入/u)

  // DeepSeek 非视觉报错 + 中文拒收报错：命中并设置 code = image-input-unsupported
  const dsErr = httpStreamError(
    400,
    'Failed to deserialize: data did not match any variant of untagged enum ChatCompletionRequestContent',
    true,
  )
  assert.equal(dsErr.code, 'image-input-unsupported')
  assert.match(dsErr.message, /拒绝了图片输入/u)

  const zhErr = httpStreamError(422, '当前模型不支持多模态输入', true)
  assert.equal(zhErr.code, 'image-input-unsupported')
  assert.match(zhErr.message, /拒绝了图片输入/u)

  // HTTP 413 给出缩图/减图/压缩历史指引
  const payloadErr = httpStreamError(413, 'Request Entity Too Large', true)
  assert.equal(payloadErr.status, 413)
  assert.match(payloadErr.message, /HTTP 413/u)
  assert.match(payloadErr.message, /\/compact/u)
})
