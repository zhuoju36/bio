/**
 * `POST /api/ai/verify` 的测试。
 *
 * 钉住的决策点：
 *
 *  1. 没配置 key → **400**（配置问题），错误文案点名环境变量，可直接照着做；
 *  2. 已配置但 key 无效/网络失败 → **200 + ok:false**（这是"测试结论"，
 *     不是服务端故障，客户端要能显示服务端给的真实原因）；
 *  3. verify 自身抛异常 → 502，而不是假装测过；
 *  4. 成功时原样带回 latencyMs / models / modelFound。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { aiVerifyResponse } from './ai-verify.ts'
import type { AiVerifyResult } from '@building-in-one/bio-plugin-ai'

function fakeService(
  result: AiVerifyResult | Error,
  options: { configured?: boolean; baseUrlError?: string } = {},
) {
  let calls = 0
  return {
    configured: options.configured ?? true,
    ...(options.baseUrlError === undefined ? {} : { baseUrlError: options.baseUrlError }),
    calls: () => calls,
    async verify(): Promise<AiVerifyResult> {
      calls += 1
      if (result instanceof Error) throw result
      return result
    },
  }
}

test('测试连接：未配置 key → 400，并给出可操作的环境变量指引', async () => {
  const service = fakeService({ ok: true, latencyMs: 1 }, { configured: false })
  const response = await aiVerifyResponse(service)

  assert.equal(response.status, 400)
  assert.equal(response.body.ok, false)
  assert.match(response.body.error ?? '', /未配置 API Key/)
  assert.match(response.body.error ?? '', /DEEPSEEK_API_KEY/)
  assert.match(response.body.error ?? '', /MOONSHOT_API_KEY/)
  assert.equal(service.calls(), 0, '没 key 时不该发网络请求')
})

test('测试连接：坏 baseUrl 优先报地址问题，不发请求、不误报“未配置 key”', async () => {
  const service = fakeService(
    { ok: true, latencyMs: 1 },
    { baseUrlError: '默认拒绝回环地址（127.0.0.1）' },
  )
  const response = await aiVerifyResponse(service)

  assert.equal(response.status, 400)
  assert.equal(response.body.ok, false)
  assert.match(response.body.error ?? '', /接口地址不可用/)
  assert.match(response.body.error ?? '', /回环/)
  assert.equal(service.calls(), 0, '坏地址不该发网络请求')
})

test('测试连接：成功 → 200，带回耗时、模型列表与 modelFound', async () => {
  const service = fakeService({
    ok: true,
    latencyMs: 320,
    models: ['deepseek-flash', 'deepseek-v4-pro'],
    modelFound: true,
  })
  const response = await aiVerifyResponse(service)

  assert.equal(response.status, 200)
  assert.equal(response.body.ok, true)
  assert.equal(response.body.latencyMs, 320)
  assert.deepEqual(response.body.models, ['deepseek-flash', 'deepseek-v4-pro'])
  assert.equal(response.body.modelFound, true)
})

test('测试连接：key 无效/网络失败 → 200 + ok:false（不是 5xx）', async () => {
  const service = fakeService({
    ok: false,
    latencyMs: 388,
    error: 'API Key 无效或没有权限（HTTP 401）：…',
  })
  const response = await aiVerifyResponse(service)

  assert.equal(response.status, 200)
  assert.equal(response.body.ok, false)
  assert.match(response.body.error ?? '', /HTTP 401/)
  assert.equal(response.body.latencyMs, 388)
})

test('测试连接：verify 抛异常 → 502，不伪装成"测过且失败"', async () => {
  const service = fakeService(new Error('boom'))
  const response = await aiVerifyResponse(service)

  assert.equal(response.status, 502)
  assert.equal(response.body.ok, false)
  assert.match(response.body.error ?? '', /服务端异常/)
  assert.match(response.body.error ?? '', /boom/)
})
