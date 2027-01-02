import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  jsonModeForRole,
  requestChatCompletion,
  resolveChatSelection,
  verifyAiConnection,
} from './index.ts'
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
  method: string
  headers: Record<string, string>
  body: Record<string, unknown> | undefined
}

function fakeFetch(response: {
  ok?: boolean
  status?: number
  text?: string
  json?: unknown
}): { fetchImpl: FetchLike; calls: Recorded[] } {
  const calls: Recorded[] = []
  const fetchImpl: FetchLike = (url, init) => {
    calls.push({
      url,
      method: init.method,
      headers: init.headers,
      body: init.body === undefined ? undefined : (JSON.parse(init.body) as Record<string, unknown>),
    })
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

test('JSON 模式只给结构化输出的角色：planner / reviewer 开，modeler 与队长不开', () => {
  assert.equal(jsonModeForRole('planner'), true)
  assert.equal(jsonModeForRole('reviewer'), true)
  assert.equal(jsonModeForRole('modeler'), false)
  assert.equal(jsonModeForRole(undefined), false)
})

test('会话选择覆盖全局模型与强度：空强度明确表示模型默认，不回落到全局', () => {
  const fallback = { model: 'deepseek-flash', reasoningEffort: 'high' }
  assert.deepEqual(resolveChatSelection(fallback, undefined), fallback)
  assert.deepEqual(
    resolveChatSelection(fallback, { model: 'deepseek-v4-pro', reasoningEffort: '' }),
    { model: 'deepseek-v4-pro', reasoningEffort: '' },
  )
  assert.deepEqual(
    resolveChatSelection(fallback, { model: '  deepseek-v4-pro  ', reasoningEffort: 'max' }),
    { model: 'deepseek-v4-pro', reasoningEffort: 'max' },
  )
  assert.deepEqual(
    resolveChatSelection(fallback, { model: '   ', reasoningEffort: 'max' }),
    { model: 'deepseek-flash', reasoningEffort: 'max' },
  )
})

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
  assert.equal(calls[0]?.body?.['model'], 'demo-model')
  assert.deepEqual(calls[0]?.body?.['tools'], tools)
  assert.equal(calls[0]?.body?.['tool_choice'], 'auto')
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
  assert.equal(calls[0]?.body?.['tools'], undefined)
  assert.equal(calls[0]?.body?.['tool_choice'], undefined)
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

test('多模态消息：image_url content parts 原样发给供应商', async () => {
  const imageMessages = [
    {
      role: 'user' as const,
      content: [
        { type: 'text' as const, text: '看图' },
        { type: 'image_url' as const, image_url: { url: 'data:image/png;base64,AA==' } },
      ],
    },
  ]
  const { fetchImpl, calls } = fakeFetch({
    json: { choices: [{ message: { role: 'assistant', content: '看到了' } }] },
  })
  const reply = await requestChatCompletion({
    baseUrl: 'https://example.com/v1',
    apiKey: 'sk-test',
    model: 'deepseek-flash',
    request: { messages: imageMessages },
    fetchImpl,
  })
  assert.deepEqual(calls[0]?.body?.['messages'], imageMessages)
  assert.equal(reply.message.content, '看到了')
})

test('图片被拒：含图片的 400 图片/多模态错误映射成可操作提示', async () => {
  const imageMessages = [
    {
      role: 'user' as const,
      content: [{ type: 'image_url' as const, image_url: { url: 'data:image/png;base64,AA==' } }],
    },
  ]
  const { fetchImpl } = fakeFetch({
    ok: false,
    status: 400,
    text: '{"error":{"message":"image_url is not supported for this model"}}',
  })
  await assert.rejects(
    requestChatCompletion({
      baseUrl: 'https://example.com',
      apiKey: 'sk-test',
      model: 'text-only',
      request: { messages: imageMessages },
      fetchImpl,
    }),
    /当前模型\/接口拒绝了图片输入（HTTP 400）.*支持视觉.*关闭「图片输入」.*image_url is not supported/u,
  )

  // 纯文本请求的同一个 400 保留原有错误格式，不误报成图片问题。
  const plain = fakeFetch({ ok: false, status: 400, text: 'image_url is not supported' })
  await assert.rejects(
    requestChatCompletion({
      baseUrl: 'https://example.com',
      apiKey: 'sk-test',
      model: 'text-only',
      request: { messages },
      fetchImpl: plain.fetchImpl,
    }),
    /模型接口返回 400：image_url is not supported/u,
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
    /设置 → AI 助手/,
  )
  assert.equal(calls.length, 0)
})

/* ─────────────────────────── 测试连接：GET /models ─────────────────────────── */

const verifyBase = {
  baseUrl: 'https://api.deepseek.com///',
  apiKey: 'sk-test',
  model: 'deepseek-flash',
}

test('verify：成功后带回耗时、模型列表与 modelFound，且不调用 /chat', async () => {
  const { fetchImpl, calls } = fakeFetch({
    json: {
      object: 'list',
      data: [{ id: 'deepseek-flash' }, { id: 'deepseek-v4-pro' }],
    },
  })

  const result = await verifyAiConnection({ ...verifyBase, fetchImpl })

  assert.equal(result.ok, true)
  assert.ok(result.latencyMs >= 0)
  assert.deepEqual(result.models, ['deepseek-flash', 'deepseek-v4-pro'])
  assert.equal(result.modelFound, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.url, 'https://api.deepseek.com/models', '去掉尾部斜杠、走 /models')
  assert.equal(calls[0]!.method, 'GET')
  assert.equal(calls[0]!.headers['authorization'], 'Bearer sk-test')
  assert.equal(calls[0]!.body, undefined, '列表接口不能带对话请求体')
})

test('verify：透传 /models 的上下文档位与思考强度元数据', async () => {
  const { fetchImpl } = fakeFetch({
    json: {
      data: [
        {
          id: 'deepseek-flash',
          name: 'DeepSeek Flash',
          context_window: 1000000,
          max_output_tokens: 65536,
          effort: { supported_levels: ['high', 'max'], default_level: 'high' },
        },
        { id: 'kimi-k3.1-pro', context_length: 1000000, supports_reasoning: true },
      ],
    },
  })
  const result = await verifyAiConnection({ ...verifyBase, provider: 'deepseek', fetchImpl })
  assert.equal(result.modelFound, true)
  assert.deepEqual(result.modelOptions?.[0], {
    id: 'deepseek-flash',
    name: 'DeepSeek Flash',
    contextWindow: 1000000,
    maxOutputTokens: 65536,
    reasoningEfforts: ['high', 'max'],
    defaultReasoningEffort: 'high',
    supportsReasoning: true,
  })
  const kimi = await verifyAiConnection({ ...verifyBase, model: 'kimi-k3.1-pro', provider: 'kimi', fetchImpl })
  assert.deepEqual(kimi.modelOptions?.[1]?.reasoningEfforts, ['low', 'high', 'max'])
  assert.equal(kimi.modelOptions?.[1]?.contextWindow, 1000000)
})

test('requestChatCompletion：配置了思考强度才发送顶层 reasoning_effort', async () => {
  const withEffort = fakeFetch({
    json: { choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] },
  })
  await requestChatCompletion({
    baseUrl: 'https://example.com/v1',
    apiKey: 'sk-test',
    model: 'demo',
    reasoningEffort: 'high',
    request: { messages },
    fetchImpl: withEffort.fetchImpl,
  })
  assert.equal(withEffort.calls[0]?.body?.['reasoning_effort'], 'high')

  const withoutEffort = fakeFetch({
    json: { choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] },
  })
  await requestChatCompletion({
    baseUrl: 'https://example.com/v1',
    apiKey: 'sk-test',
    model: 'demo',
    request: { messages },
    fetchImpl: withoutEffort.fetchImpl,
  })
  assert.equal('reasoning_effort' in (withoutEffort.calls[0]?.body ?? {}), false)
})

test('verify：模型不在列表里时 ok=true 但 modelFound=false（成功≠模型可用）', async () => {
  const { fetchImpl } = fakeFetch({ json: { data: [{ id: 'some-other-model' }] } })
  const result = await verifyAiConnection({ ...verifyBase, fetchImpl })

  assert.equal(result.ok, true)
  assert.equal(result.modelFound, false)
  assert.deepEqual(result.models, ['some-other-model'])
})

test('verify：返回体形状不认识时 ok=true，modelFound/models 留空（不猜）', async () => {
  const { fetchImpl } = fakeFetch({ json: { choices: [] } })
  const result = await verifyAiConnection({ ...verifyBase, fetchImpl })

  assert.equal(result.ok, true)
  assert.equal(result.models, undefined)
  assert.equal(result.modelFound, undefined)
})

test('verify：401 → 可操作地指出「API Key 无效」', async () => {
  const { fetchImpl } = fakeFetch({
    ok: false,
    status: 401,
    text: '{"error":{"message":"Authentication Fails"}}',
  })
  const result = await verifyAiConnection({ ...verifyBase, fetchImpl })

  assert.equal(result.ok, false)
  assert.ok(result.latencyMs >= 0)
  assert.match(result.error ?? '', /API Key 无效/)
  assert.match(result.error ?? '', /401/)
  assert.match(result.error ?? '', /Authentication Fails/, '带上服务端原文便于定位')
})

test('verify：403 同样按 key 无权限处理', async () => {
  const { fetchImpl } = fakeFetch({ ok: false, status: 403, text: '' })
  const result = await verifyAiConnection({ ...verifyBase, fetchImpl })
  assert.equal(result.ok, false)
  assert.match(result.error ?? '', /没有权限/)
})

test('verify：404 → 提示该服务商可能没有 OpenAI 兼容的 /models', async () => {
  const { fetchImpl } = fakeFetch({ ok: false, status: 404, text: 'Not Found' })
  const result = await verifyAiConnection({ ...verifyBase, fetchImpl })

  assert.equal(result.ok, false)
  assert.match(result.error ?? '', /接口不支持模型列表/)
  assert.match(result.error ?? '', /\/models/)
})

test('verify：超时 → 说清 8 秒与下一步（网络/代理/接口地址）', async () => {
  const fetchImpl: FetchLike = () => {
    const error = new Error('The operation was aborted due to timeout')
    error.name = 'TimeoutError'
    return Promise.reject(error)
  }
  const result = await verifyAiConnection({ ...verifyBase, fetchImpl })

  assert.equal(result.ok, false)
  assert.match(result.error ?? '', /连接超时（8 秒）/)
  assert.match(result.error ?? '', /网络、代理或「接口地址」/)
})

test('verify：网络错误 → 带上底层原因，而不是空泛的「失败了」', async () => {
  const fetchImpl: FetchLike = () => Promise.reject(new Error('getaddrinfo ENOTFOUND'))
  const result = await verifyAiConnection({ ...verifyBase, fetchImpl })

  assert.equal(result.ok, false)
  assert.match(result.error ?? '', /无法连接/)
  assert.match(result.error ?? '', /getaddrinfo ENOTFOUND/)
})

test('verify：没有 API Key 时不发请求，返回可操作的错误', async () => {
  const { fetchImpl, calls } = fakeFetch({ json: {} })
  const result = await verifyAiConnection({ ...verifyBase, apiKey: undefined, fetchImpl })

  assert.equal(result.ok, false)
  assert.equal(result.latencyMs, 0)
  assert.match(result.error ?? '', /设置 → AI 助手/)
  assert.equal(calls.length, 0)
})

test('verify：Anthropic 使用 x-api-key + anthropic-version 校验 /v1/models（支持按 provider 或主机名识别）', async () => {
  const byProvider = fakeFetch({
    json: {
      data: [
        { id: 'claude-opus-5-6', display_name: 'Claude Opus 5.6', type: 'model' },
        { id: 'claude-sonnet-5-6', display_name: 'Claude Sonnet 5.6', type: 'model' },
      ],
    },
  })
  const first = await verifyAiConnection({
    baseUrl: 'https://api.anthropic.com/v1///',
    apiKey: 'sk-ant-test',
    model: 'claude-opus-5-6',
    provider: 'anthropic',
    fetchImpl: byProvider.fetchImpl,
  })
  assert.equal(first.ok, true)
  assert.equal(first.modelFound, true)
  assert.deepEqual(first.models, ['claude-opus-5-6', 'claude-sonnet-5-6'])
  assert.equal(first.modelOptions?.[0]?.name, 'Claude Opus 5.6')
  assert.equal(byProvider.calls[0]?.url, 'https://api.anthropic.com/v1/models')
  assert.equal(byProvider.calls[0]?.headers['x-api-key'], 'sk-ant-test')
  assert.equal(byProvider.calls[0]?.headers['anthropic-version'], '2023-06-01')
  assert.equal(byProvider.calls[0]?.headers['authorization'], undefined)

  // 未传 provider（或 custom）但目标主机是 api.anthropic.com 时同样切到 Anthropic 鉴权头。
  const byHost = fakeFetch({
    json: { data: [{ id: 'claude-opus-5-6' }] },
  })
  const second = await verifyAiConnection({
    baseUrl: 'https://API.ANTHROPIC.COM/v1',
    apiKey: 'sk-ant-host',
    model: 'claude-opus-5-6',
    fetchImpl: byHost.fetchImpl,
  })
  assert.equal(second.ok, true)
  assert.equal(byHost.calls[0]?.headers['x-api-key'], 'sk-ant-host')
  assert.equal(byHost.calls[0]?.headers['anthropic-version'], '2023-06-01')
  assert.equal(byHost.calls[0]?.headers['authorization'], undefined)
})

test('usage：归一化 DeepSeek KV-Cache 命中与未命中统计', async () => {
  const { fetchImpl } = fakeFetch({
    json: {
      choices: [{ message: { role: 'assistant', content: '已核查' }, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: 1200,
        completion_tokens: 45,
        prompt_cache_hit_tokens: 960,
        prompt_cache_miss_tokens: 240,
      },
    },
  })
  const reply = await requestChatCompletion({
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'sk-test',
    model: 'deepseek-chat',
    request: { messages },
    fetchImpl,
  })
  assert.deepEqual(reply.usage, {
    promptTokens: 1200,
    completionTokens: 45,
    cacheHitTokens: 960,
    cacheMissTokens: 240,
  })
})
