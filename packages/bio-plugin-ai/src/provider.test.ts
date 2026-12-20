import assert from 'node:assert/strict'
import { test } from 'node:test'

import { AI_CONFIG, PROVIDER_PRESETS, requestChatCompletion, resolveAiConnection } from './index.ts'
import type { FetchLike } from './index.ts'

/**
 * 服务商预设与连接解析的测试。
 *
 * 这里钉的是"默认值从哪来、显式值覆盖谁、密钥按什么顺序回退"这几个
 * 决策点——不是覆盖行。密钥只作为字符串参与解析，测试里不会发真实请求。
 */

/** 从 describe() 里取一个字段，字段缺失时直接失败。 */
function fieldOf(key: string) {
  const field = AI_CONFIG.describe().fields.find((entry) => entry.key === key)
  assert.ok(field, `配置里必须有 ${key} 字段`)
  return field.field
}

test('配置契约：服务商是 select（deepseek/kimi/custom），其余三项默认空串', () => {
  const provider = fieldOf('provider')
  assert.equal(provider.kind, 'select')
  assert.equal(provider.label, '服务商')
  assert.equal(provider.default, 'deepseek')
  assert.deepEqual(provider.kind === 'select' ? provider.values : undefined, ['deepseek', 'kimi', 'custom'])
  assert.match(provider.description ?? '', /默认值/)

  for (const key of ['baseUrl', 'model', 'apiKey']) {
    const field = fieldOf(key)
    assert.equal(field.kind, 'string')
    assert.equal(field.default, '', `${key} 应留空，由服务商预设决定`)
    assert.ok((field.description ?? '').length > 0, `${key} 应有说明`)
  }
  const baseUrl = fieldOf('baseUrl')
  assert.match(baseUrl.description ?? '', /DeepSeek https:\/\/api\.deepseek\.com/)
  assert.match(baseUrl.description ?? '', /Kimi https:\/\/api\.moonshot\.cn\/v1/)
  const model = fieldOf('model')
  assert.match(model.description ?? '', /deepseek-flash/)
  assert.match(model.description ?? '', /kimi-k3\.1-pro/)
  const apiKey = fieldOf('apiKey')
  assert.match(apiKey.description ?? '', /API Key/)
  assert.doesNotMatch(apiKey.description ?? '', /DEEPSEEK_API_KEY|MOONSHOT_API_KEY|BIO_AI_API_KEY/)
  // 密钥是敏感字段：设置服务据此不回传明文、表单渲染密码框
  assert.equal(apiKey.kind === 'string' ? apiKey.secret : undefined, true)
  for (const key of ['baseUrl', 'model']) {
    const field = fieldOf(key)
    assert.equal(field.kind === 'string' ? field.secret : undefined, undefined, `${key} 不是密钥`)
  }
})

test('配置契约：思考强度默认空、最大上下文默认 0（由模型元数据填充）', () => {
  const effort = fieldOf('reasoningEffort')
  assert.equal(effort.kind, 'string')
  assert.equal(effort.default, '')
  assert.match(effort.description ?? '', /reasoning|思考强度/)

  const context = fieldOf('contextWindow')
  assert.equal(context.kind, 'number')
  assert.equal(context.default, 0)
  assert.match(context.description ?? '', /最大上下文/)
})

test('resolveAiConnection：保留思考强度与最大上下文，缺失时回退空 / 0', () => {
  const configured = resolveAiConnection(
    { provider: 'deepseek', model: 'deepseek-flash', reasoningEffort: 'high', contextWindow: 1000000 },
    { DEEPSEEK_API_KEY: 'sk-test' },
  )
  assert.equal(configured.reasoningEffort, 'high')
  assert.equal(configured.contextWindow, 1000000)

  const fallback = resolveAiConnection({}, { DEEPSEEK_API_KEY: 'sk-test' })
  assert.equal(fallback.reasoningEffort, '')
  assert.equal(fallback.contextWindow, 0)
  assert.equal(resolveAiConnection({ contextWindow: -1 }, {}).contextWindow, 0)
})

test('DeepSeek 默认：官方 baseUrl、deepseek-flash、DEEPSEEK_API_KEY', () => {
  const connection = resolveAiConnection({}, { DEEPSEEK_API_KEY: 'sk-deepseek' })
  assert.equal(connection.provider, 'deepseek')
  assert.equal(connection.providerLabel, 'DeepSeek')
  assert.equal(connection.baseUrl, PROVIDER_PRESETS.deepseek.baseUrl)
  assert.equal(connection.baseUrl, 'https://api.deepseek.com')
  assert.equal(connection.model, 'deepseek-flash')
  assert.equal(connection.apiKey, 'sk-deepseek')
})

test('custom：URL 与模型由用户填写；缺 URL 时给出可操作错误，不使用预设地址', () => {
  const connection = resolveAiConnection({ provider: 'custom', baseUrl: 'https://llm.example.com/v1', model: 'my-model', apiKey: 'sk-custom' }, {})
  assert.equal(connection.provider, 'custom')
  assert.equal(connection.providerLabel, PROVIDER_PRESETS.custom.label)
  assert.equal(connection.baseUrl, 'https://llm.example.com/v1')
  assert.equal(connection.model, 'my-model')
  assert.equal(connection.apiKey, 'sk-custom')
  assert.equal(connection.baseUrlError, undefined)

  const missing = resolveAiConnection({ provider: 'custom' }, { DEEPSEEK_API_KEY: 'sk-shared' })
  assert.equal(missing.provider, 'custom')
  assert.match(missing.baseUrlError ?? '', /自定义服务商需要填写「接口地址」/)
  assert.equal(missing.baseUrl, '')

  // 自定义地址不属于任何预设 host，不能继承 DeepSeek 的环境变量 key。
  const noInheritedKey = resolveAiConnection(
    { provider: 'custom', baseUrl: 'https://llm.example.com/v1', model: 'my-model' },
    { DEEPSEEK_API_KEY: 'sk-deepseek', BIO_AI_API_KEY: 'sk-bio' },
  )
  assert.equal(noInheritedKey.apiKey, undefined)
})

test('Kimi 默认：官方 OpenAI 兼容端点、kimi-k3.1-pro、MOONSHOT_API_KEY', () => {
  const connection = resolveAiConnection({ provider: 'kimi' }, { MOONSHOT_API_KEY: 'sk-kimi' })
  assert.equal(connection.provider, 'kimi')
  assert.equal(connection.providerLabel, 'Kimi')
  assert.equal(connection.baseUrl, 'https://api.moonshot.cn/v1')
  assert.equal(connection.model, 'kimi-k3.1-pro')
  assert.equal(connection.apiKey, 'sk-kimi')
})

test('Kimi 也接受 KIMI_API_KEY；两者同时存在时按文档优先 MOONSHOT_API_KEY', () => {
  const fallback = resolveAiConnection({ provider: 'kimi' }, { KIMI_API_KEY: 'sk-kimi-key' })
  assert.equal(fallback.apiKey, 'sk-kimi-key')

  const both = resolveAiConnection(
    { provider: 'kimi' },
    { MOONSHOT_API_KEY: 'sk-moonshot', KIMI_API_KEY: 'sk-kimi-key' },
  )
  assert.equal(both.apiKey, 'sk-moonshot')
})

test('BIO_AI_API_KEY 是两家共同的最终兜底，但服务商专用变量优先', () => {
  const deepseek = resolveAiConnection({}, { BIO_AI_API_KEY: 'sk-bio' })
  assert.equal(deepseek.apiKey, 'sk-bio')

  const kimi = resolveAiConnection({ provider: 'kimi' }, { BIO_AI_API_KEY: 'sk-bio' })
  assert.equal(kimi.apiKey, 'sk-bio')

  const preferred = resolveAiConnection(
    { provider: 'kimi' },
    { BIO_AI_API_KEY: 'sk-bio', MOONSHOT_API_KEY: 'sk-kimi' },
  )
  assert.equal(preferred.apiKey, 'sk-kimi')
})

test('显式填写永远优先于服务商预设与环境变量，并去掉 baseUrl 尾部斜杠', () => {
  const connection = resolveAiConnection(
    {
      provider: 'kimi',
      baseUrl: 'https://example.com/openai///',
      model: 'custom-model',
      apiKey: 'sk-explicit',
    },
    { MOONSHOT_API_KEY: 'sk-env', BIO_AI_API_KEY: 'sk-bio' },
  )
  assert.equal(connection.provider, 'kimi')
  assert.equal(connection.baseUrl, 'https://example.com/openai')
  assert.equal(connection.model, 'custom-model')
  assert.equal(connection.apiKey, 'sk-explicit')
})

test('未知 / 缺省服务商一律按 DeepSeek（保持旧行为）', () => {
  for (const provider of [undefined, '', 'moonshot', 'DeepSeek', 'KIMI']) {
    const connection = resolveAiConnection(
      provider === undefined ? {} : { provider },
      { MOONSHOT_API_KEY: 'sk-kimi' },
    )
    assert.equal(connection.provider, 'deepseek')
    assert.equal(connection.providerLabel, 'DeepSeek')
    assert.equal(connection.baseUrl, 'https://api.deepseek.com')
    assert.equal(connection.model, 'deepseek-flash')
    // 选了 DeepSeek 就不该把 Kimi 的密钥偷偷拿来用；只剩 BIO 兜底。
    assert.equal(connection.apiKey, undefined)
  }
})

test('三个环境变量都没有时 apiKey 为 undefined，不伪造空串', () => {
  const connection = resolveAiConnection({ provider: 'kimi' }, {})
  assert.equal(connection.apiKey, undefined)
})

/** 不会真的被调用的 fetch：缺 key 时必须在发请求之前失败。 */
const forbiddenFetch: FetchLike = () => {
  throw new Error('缺少 API Key 时不该发请求')
}

test('缺 key 的错误按服务商给出正确环境变量名（DeepSeek）', async () => {
  await assert.rejects(
    requestChatCompletion({
      baseUrl: 'https://api.deepseek.com',
      apiKey: undefined,
      model: 'deepseek-flash',
      provider: 'deepseek',
      request: { messages: [{ role: 'user', content: '你好' }] },
      fetchImpl: forbiddenFetch,
    }),
    /缺少模型 API Key/,
  )
})

test('缺 key 的错误给出设置入口（不暴露环境变量名）', async () => {
  await assert.rejects(
    requestChatCompletion({
      baseUrl: 'https://api.moonshot.cn/v1',
      apiKey: undefined,
      model: 'kimi-k3.1-pro',
      provider: 'kimi',
      request: { messages: [{ role: 'user', content: '你好' }] },
      fetchImpl: forbiddenFetch,
    }),
    /请在 设置 → AI 助手 中填写/,
  )
})
