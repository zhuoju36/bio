import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { AiVerifyResult } from '@building-in-one/bio-plugin-ai'

import { createAiCatalogCache } from './ai-catalog.ts'
import type { AiCatalogSource } from './ai-catalog.ts'

function fakeSource(
  results: Array<AiVerifyResult | Error>,
  options: {
    readonly provider?: AiCatalogSource['provider']
    readonly providerLabel?: string
    readonly model?: string
    readonly configured?: boolean
    readonly baseUrlError?: string
  } = {},
) {
  let calls = 0
  const source: AiCatalogSource = {
    provider: options.provider ?? 'deepseek',
    providerLabel: options.providerLabel ?? 'DeepSeek',
    model: options.model ?? 'deepseek-flash',
    configured: options.configured ?? true,
    ...(options.baseUrlError === undefined ? {} : { baseUrlError: options.baseUrlError }),
    async verify(): Promise<AiVerifyResult> {
      const next = results[Math.min(calls, results.length - 1)]
      calls += 1
      if (next === undefined) throw new Error('测试夹具没有提供结果')
      if (next instanceof Error) throw next
      return next
    },
  }
  return { source, calls: () => calls }
}

test('目录缓存：正常读取只打一次 /models；刷新与失效后重新读取', async () => {
  const { source, calls } = fakeSource([
    {
      ok: true,
      latencyMs: 7,
      modelOptions: [
        {
          id: 'deepseek-flash',
          name: 'DeepSeek Flash',
          contextWindow: 1000000,
          reasoningEfforts: ['high', 'max'],
          defaultReasoningEffort: 'high',
        },
      ],
      models: ['deepseek-flash'],
      modelFound: true,
    },
  ])
  const cache = createAiCatalogCache()
  const first = await cache.load(source)
  assert.equal(first.ok, true)
  if (first.ok) {
    assert.equal(first.catalog.provider, 'deepseek')
    assert.equal(first.catalog.defaultModel, 'deepseek-flash')
    assert.equal(first.catalog.models[0]?.name, 'DeepSeek Flash')
    assert.equal(first.catalog.models[0]?.reasoningEfforts?.[1], 'max')
  }
  const again = await cache.load(source)
  assert.equal(again.ok, true)
  assert.equal(calls(), 1, '目录命中缓存时不应再次请求')

  await cache.load(source, { refresh: true })
  assert.equal(calls(), 2, 'refresh 必须绕过缓存')
  cache.invalidate()
  await cache.load(source)
  assert.equal(calls(), 3, 'invalidate 之后下一次读取重新请求')
})

test('目录缓存：只有模型 id 的旧响应也能渲染；并发读取共用同一个请求', async () => {
  let calls = 0
  const source: AiCatalogSource = {
    provider: 'kimi',
    providerLabel: 'Kimi',
    model: 'kimi-k3.1-pro',
    configured: true,
    async verify() {
      calls += 1
      await new Promise((resolve) => setTimeout(resolve, 0))
      return { ok: true, latencyMs: 3, models: ['kimi-k3.1-pro'] }
    },
  }
  const cache = createAiCatalogCache()
  const left = cache.load(source)
  const right = cache.load(source)
  assert.equal(calls, 1, '同一个 ai 实例的并发 load 应合并')
  const [a, b] = await Promise.all([left, right])
  assert.equal(a.ok, true)
  assert.equal(b.ok, true)
  if (a.ok) {
    assert.equal(a.catalog.models[0]?.id, 'kimi-k3.1-pro')
    assert.equal(a.catalog.models[0]?.name, 'Kimi K3.1 Pro', '只有 id 的远端响应应由内置清单补齐')
    assert.deepEqual(a.catalog.models[0]?.reasoningEfforts, ['low', 'high', 'max'])
  }
})

test('目录缓存：失败不缓存，重试能拿到新结果；verify 抛错折成可读错误', async () => {
  const first = fakeSource([
    { ok: false, latencyMs: 4, error: '网络暂时不可用' },
    { ok: true, latencyMs: 2, models: ['deepseek-flash'] },
  ], { provider: 'custom', providerLabel: '自定义', model: '' })
  const cache = createAiCatalogCache()
  const failed = await cache.load(first.source)
  assert.equal(failed.ok, false)
  if (!failed.ok) {
    assert.equal(failed.status, 502)
    assert.match(failed.error, /网络暂时不可用/u)
  }
  const retried = await cache.load(first.source)
  assert.equal(retried.ok, true)
  assert.equal(first.calls(), 2)

  const broken = fakeSource([new Error('实现崩了')], {
    provider: 'custom',
    providerLabel: '自定义',
    model: '',
  })
  const crashed = await cache.load(broken.source)
  assert.equal(crashed.ok, false)
  if (!crashed.ok) assert.match(crashed.error, /实现崩了/u)
})

test('目录缓存：内置供应商的 /models 不可用时使用自带清单，而不是空目录', async () => {
  const { source } = fakeSource(
    [{ ok: false, latencyMs: 0, error: '未配置 API Key' }],
    { provider: 'anthropic', providerLabel: 'Anthropic', model: 'claude-opus-5-6' },
  )
  const cache = createAiCatalogCache()
  const result = await cache.load(source)
  assert.equal(result.ok, true)
  if (result.ok) {
    assert.equal(result.catalog.provider, 'anthropic')
    assert.equal(result.catalog.defaultModel, 'claude-opus-5-6')
    assert.ok(result.catalog.models.some((model) => model.id === 'claude-opus-5-6'))
    assert.ok(
      result.catalog.models.every((model) => model.reasoningEfforts === undefined),
      '兼容层忽略 reasoning_effort，目录不能伪造强度档位',
    )
  }
})

test('目录缓存：远端模型 id 合并内置清单的名称、上下文窗口与强度元数据', async () => {
  const { source } = fakeSource(
    [{ ok: true, latencyMs: 5, modelOptions: [{ id: 'gpt-5.4' }] }],
    { provider: 'openai', providerLabel: 'OpenAI', model: 'gpt-5.4' },
  )
  const cache = createAiCatalogCache()
  const result = await cache.load(source)
  assert.equal(result.ok, true)
  if (result.ok) {
    assert.equal(result.catalog.models.length, 1)
    const model = result.catalog.models[0]
    assert.equal(model?.name, 'GPT-5.4')
    assert.equal(model?.contextWindow, 272000)
    assert.deepEqual(model?.reasoningEfforts, ['none', 'low', 'medium', 'high', 'xhigh'])
    assert.equal(model?.defaultReasoningEffort, 'none')
  }
})

test('目录缓存：refresh 期间的旧请求晚到，不能覆盖新请求的缓存', async () => {
  let calls = 0
  const gate: { release?: () => void } = {}
  const source: AiCatalogSource = {
    provider: 'deepseek',
    providerLabel: 'DeepSeek',
    model: 'mock-fast',
    configured: true,
    async verify() {
      calls += 1
      if (calls === 1) {
        await new Promise<void>((resolve) => {
          gate.release = resolve
        })
        return { ok: true, latencyMs: 1, models: ['old-model'] }
      }
      return { ok: true, latencyMs: 1, models: ['new-model'] }
    },
  }
  const cache = createAiCatalogCache()
  const first = cache.load(source)
  const refreshed = await cache.load(source, { refresh: true })
  assert.equal(refreshed.ok, true)
  if (gate.release === undefined) throw new Error('旧请求没有进入等待点')
  gate.release()
  await first

  const settled = await cache.load(source)
  assert.equal(settled.ok, true)
  if (settled.ok) assert.deepEqual(settled.catalog.models, [{ id: 'new-model' }])
  assert.equal(calls, 2, '晚到的旧请求不应强制再次读取或写回缓存')
})

test('目录缓存：baseUrlError 存在时直接返回失败，不回退到内置清单也不发请求', async () => {
  const { source, calls } = fakeSource(
    [{ ok: true, latencyMs: 1, models: ['deepseek-flash'] }],
    {
      provider: 'deepseek',
      providerLabel: 'DeepSeek',
      model: 'deepseek-flash',
      baseUrlError: '默认拒绝回环地址（127.0.0.1）',
    },
  )
  const cache = createAiCatalogCache()
  const result = await cache.load(source)
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.equal(result.status, 400)
    assert.match(result.error, /接口地址不可用.*回环/u)
  }
  assert.equal(calls(), 0, '坏地址不能触发 verify 请求')
})

test('目录缓存：内置供应商的临时失败兜底不写回缓存，恢复后能拉到远端清单', async () => {
  const { source, calls } = fakeSource(
    [
      { ok: false, latencyMs: 5, error: '上游 503' },
      { ok: true, latencyMs: 3, modelOptions: [{ id: 'deepseek-remote-new', name: 'Remote New' }] },
    ],
    { provider: 'deepseek', providerLabel: 'DeepSeek', model: 'deepseek-flash' },
  )
  const cache = createAiCatalogCache()
  const fallbackResult = await cache.load(source)
  assert.equal(fallbackResult.ok, true)
  if (fallbackResult.ok) {
    assert.ok(
      fallbackResult.catalog.models.some((model) => model.id === 'deepseek-flash'),
      '首次失败应回退到内置清单',
    )
  }
  assert.equal(calls(), 1)

  const recovered = await cache.load(source)
  assert.equal(recovered.ok, true)
  assert.equal(calls(), 2, '兜底清单不得写回缓存，下次读取必须重试 /models')
  if (recovered.ok) {
    assert.deepEqual(recovered.catalog.models, [
      { id: 'deepseek-remote-new', name: 'Remote New' },
    ])
  }

  const cached = await cache.load(source)
  assert.equal(cached.ok, true)
  assert.equal(calls(), 2, '真正成功后的远端清单才应命中缓存')
})
