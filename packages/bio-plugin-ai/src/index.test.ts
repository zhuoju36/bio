import assert from 'node:assert/strict'
import { test } from 'node:test'

import { requestChatCompletion } from './index.ts'
import type { FetchLike } from './index.ts'

/**
 * 归一化层的测试。
 *
 * 这一层最容易错的不是网络，而是供应商返回体的形状：
 * "content 为 null 但有 tool_calls"、"choices 为空"、"错误体是纯文本"……
 * 用假 fetch 把这些都钉住，就不必真的花钱调一次。
 */

interface Recorded {
  url: string
  headers: Record<string, string>
  body: Record<string, unknown>
}

function fakeFetch(response: {
  ok?: boolean
  status?: number
  text?: string
  json?: unknown
}): { fetchImpl: FetchLike; calls: Recorded[] } {
  const calls: Recorded[] = []
  const fetchImpl: FetchLike = (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) })
    return Promise.resolve({
      ok: response.ok ?? true,
      status: response.status ?? 200,
      text: () => Promise.resolve(response.text ?? ''),
      json: () => Promise.resolve(response.json ?? {}),
    })
  }
  return { fetchImpl, calls }
}

const messages = [{ role: 'user' as const, content: '把柱往右移 3000' }]

test('纯文本回复：归一化成 assistant 消息', async () => {
  const { fetchImpl } = fakeFetch({
    json: {
      choices: [{ message: { role: 'assistant', content: '好的' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 12, completion_tokens: 3 },
    },
  })

  const reply = await requestChatCompletion({
    baseUrl: 'https://example.com/v1',
    apiKey: 'sk-test',
    model: 'demo',
    request: { messages },
    fetchImpl,
  })

  assert.deepEqual(reply.message, { role: 'assistant', content: '好的' })
  assert.equal(reply.finishReason, 'stop')
  assert.deepEqual(reply.usage, { promptTokens: 12, completionTokens: 3 })
})

test('content 为 null 但有 tool_calls 时保留工具调用', async () => {
  const calls = [{ id: 'c1', type: 'function', function: { name: 'cad.move', arguments: '{}' } }]
  const { fetchImpl } = fakeFetch({
    json: { choices: [{ message: { role: 'assistant', content: null, tool_calls: calls } }] },
  })

  const reply = await requestChatCompletion({
    baseUrl: 'https://example.com/v1',
    apiKey: 'sk-test',
    model: 'demo',
    request: { messages },
    fetchImpl,
  })

  assert.equal(reply.message.content, null)
  assert.deepEqual(reply.message.tool_calls, calls)
  assert.equal(reply.finishReason, 'stop')
  assert.equal(reply.usage, undefined)
})

test('请求形状：路径、鉴权头、工具声明一并带上', async () => {
  const { fetchImpl, calls } = fakeFetch({ json: { choices: [{ message: { content: 'x' } }] } })
  const tools = [
    { type: 'function' as const, function: { name: 'cad.move', description: 'd', parameters: {} } },
  ]

  await requestChatCompletion({
    baseUrl: 'https://example.com/v1///',
    apiKey: 'sk-test',
    model: 'demo-model',
    request: { messages, tools },
    fetchImpl,
  })

  assert.equal(calls[0]?.url, 'https://example.com/v1/chat/completions')
  assert.equal(calls[0]?.headers['authorization'], 'Bearer sk-test')
  assert.equal(calls[0]?.body['model'], 'demo-model')
  assert.deepEqual(calls[0]?.body['tools'], tools)
  assert.equal(calls[0]?.body['tool_choice'], 'auto')
})

test('没有工具时不发 tools / tool_choice', async () => {
  const { fetchImpl, calls } = fakeFetch({ json: { choices: [{ message: { content: 'x' } }] } })
  await requestChatCompletion({
    baseUrl: 'https://example.com',
    apiKey: 'sk-test',
    model: 'demo',
    request: { messages },
    fetchImpl,
  })
  assert.equal(calls[0]?.body['tools'], undefined)
  assert.equal(calls[0]?.body['tool_choice'], undefined)
})

test('接口报错时带上状态码与错误体，便于定位', async () => {
  const { fetchImpl } = fakeFetch({ ok: false, status: 401, text: '{"error":"bad key"}' })
  await assert.rejects(
    requestChatCompletion({
      baseUrl: 'https://example.com',
      apiKey: 'sk-test',
      model: 'demo',
      request: { messages },
      fetchImpl,
    }),
    /模型接口返回 401：\{"error":"bad key"\}/,
  )
})

test('choices 为空时显式失败，而不是返回空回复', async () => {
  const { fetchImpl } = fakeFetch({ json: { choices: [] } })
  await assert.rejects(
    requestChatCompletion({
      baseUrl: 'https://example.com',
      apiKey: 'sk-test',
      model: 'demo',
      request: { messages },
      fetchImpl,
    }),
    /没有返回任何候选/,
  )
})

test('没有 API Key 时不发请求，直接给出可操作的错误', async () => {
  const { fetchImpl, calls } = fakeFetch({ json: {} })
  await assert.rejects(
    requestChatCompletion({
      baseUrl: 'https://example.com',
      apiKey: undefined,
      model: 'demo',
      request: { messages },
      fetchImpl,
    }),
    /BIO_AI_API_KEY/,
  )
  assert.equal(calls.length, 0)
})
