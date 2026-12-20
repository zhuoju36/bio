import assert from 'node:assert/strict'
import { test } from 'node:test'

import { withForcedKeyReentry } from './ai-settings.ts'

test('AI 改 baseUrl 且未同时提交 apiKey：强制清空旧 key（重输）', () => {
  assert.deepEqual(withForcedKeyReentry('bio-plugin-ai', { baseUrl: 'https://x.example/v1' }), {
    baseUrl: 'https://x.example/v1',
    apiKey: '',
  })
})

test('同一次保存同时提交 apiKey：尊重用户重新输入的值', () => {
  assert.deepEqual(
    withForcedKeyReentry('bio-plugin-ai', { baseUrl: 'https://x.example/v1', apiKey: 'sk-new' }),
    { baseUrl: 'https://x.example/v1', apiKey: 'sk-new' },
  )
})

test('AI 切换服务商且未同时提交 apiKey：清空旧 key（不把旧 key 带给新端点）', () => {
  assert.deepEqual(withForcedKeyReentry('bio-plugin-ai', { provider: 'custom' }), {
    provider: 'custom',
    apiKey: '',
  })
})

test('切换服务商时同时提交新 apiKey：保留新值', () => {
  assert.deepEqual(
    withForcedKeyReentry('bio-plugin-ai', { provider: 'custom', apiKey: 'sk-new' }),
    { provider: 'custom', apiKey: 'sk-new' },
  )
})

test('只改其它字段 / 其它命名空间：不动 patch', () => {
  assert.deepEqual(withForcedKeyReentry('bio-plugin-ai', { model: 'deepseek-v4-pro' }), {
    model: 'deepseek-v4-pro',
  })
  assert.deepEqual(withForcedKeyReentry('bio-plugin-struct', { baseUrl: 'x' }), { baseUrl: 'x' })
  assert.deepEqual(withForcedKeyReentry('bio-plugin-ai', null), {})
})
