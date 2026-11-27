import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  aggregateChatStream,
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
    request: { messages: [{ role: 'user', content: '你好' }] },
    onDelta: (text) => seen.push(text),
    fetchImpl,
  })
  assert.equal(body?.['stream'], true)
  assert.equal(body?.['model'], 'fake-model')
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
