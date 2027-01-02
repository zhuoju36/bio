import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { AiModelOption } from '@building-in-one/bio-plugin-ai'

import { chatSelectionFor, validateModelSelection } from './ai-model-selection.ts'

const models: readonly AiModelOption[] = [
  {
    id: 'deepseek-flash',
    contextWindow: 1000000,
    reasoningEfforts: ['high', 'max'],
    defaultReasoningEffort: 'high',
    supportsReasoning: true,
  },
  { id: 'plain-model' },
]

test('选择校验：完整选择 / 省略强度 / 模型默认都能归一化', () => {
  const withEffort = validateModelSelection('deepseek', models, {
    provider: 'deepseek',
    model: 'deepseek-flash',
    reasoningEffort: 'max',
  })
  assert.deepEqual(withEffort, {
    ok: true,
    selection: { provider: 'deepseek', model: 'deepseek-flash', reasoningEffort: 'max' },
  })

  const withoutEffort = validateModelSelection('deepseek', models, {
    provider: 'deepseek',
    model: 'plain-model',
  })
  assert.deepEqual(withoutEffort, {
    ok: true,
    selection: { provider: 'deepseek', model: 'plain-model' },
  })

  const emptyEffort = validateModelSelection('deepseek', models, {
    provider: 'deepseek',
    model: 'deepseek-flash',
    reasoningEffort: '  ',
  })
  assert.deepEqual(emptyEffort, {
    ok: true,
    selection: { provider: 'deepseek', model: 'deepseek-flash' },
  })
})

test('选择校验：provider 不能由请求自己切换；模型和强度必须来自目录', () => {
  const wrongProvider = validateModelSelection('deepseek', models, {
    provider: 'kimi',
    model: 'deepseek-flash',
  })
  assert.equal(wrongProvider.ok, false)
  assert.match(wrongProvider.error, /当前服务商是 deepseek/u)

  const unknownModel = validateModelSelection('deepseek', models, {
    provider: 'deepseek',
    model: 'not-in-catalog',
  })
  assert.equal(unknownModel.ok, false)
  assert.match(unknownModel.error, /不在当前服务商 deepseek 的可用模型目录/u)

  const unsupportedEffort = validateModelSelection('deepseek', models, {
    provider: 'deepseek',
    model: 'deepseek-flash',
    reasoningEffort: 'off',
  })
  assert.equal(unsupportedEffort.ok, false)
  assert.match(unsupportedEffort.error, /不支持思考强度 off/u)

  const noReasoning = validateModelSelection('deepseek', models, {
    provider: 'deepseek',
    model: 'plain-model',
    reasoningEffort: 'high',
  })
  assert.equal(noReasoning.ok, false)
  assert.match(noReasoning.error, /不支持思考强度 high/u)
})

test('选择校验：畸形输入返回可读错误而不是抛异常', () => {
  for (const bad of [null, undefined, 'x', 3, [], {}, { provider: 'deepseek' }, { model: 'x' }]) {
    const result = validateModelSelection('deepseek', models, bad)
    assert.equal(result.ok, false, String(bad))
    assert.equal(typeof result.error, 'string')
    assert.notEqual(result.error, '')
  }
  const numericEffort = validateModelSelection('deepseek', models, {
    provider: 'deepseek',
    model: 'deepseek-flash',
    reasoningEffort: 3,
  })
  assert.equal(numericEffort.ok, false)
  assert.match(numericEffort.error, /思考强度必须是字符串/u)
})

test('chatSelectionFor：provider 不匹配就回退设置；空串表示模型默认而不是全局强度', () => {
  assert.equal(
    chatSelectionFor('deepseek', {
      provider: 'kimi',
      model: 'kimi-k3.1-pro',
      reasoningEffort: 'max',
    }),
    undefined,
  )
  assert.equal(chatSelectionFor('deepseek', null), undefined)
  assert.deepEqual(
    chatSelectionFor('deepseek', { provider: 'deepseek', model: 'deepseek-flash' }),
    { model: 'deepseek-flash', reasoningEffort: '' },
  )
  assert.deepEqual(
    chatSelectionFor('deepseek', {
      provider: 'deepseek',
      model: 'deepseek-flash',
      reasoningEffort: 'max',
    }),
    { model: 'deepseek-flash', reasoningEffort: 'max' },
  )
})
