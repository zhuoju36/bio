import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFAULT_MAX_BODY_BYTES,
  InvalidJsonBodyError,
  RequestBodyTooLargeError,
  bodyLimitFromEnv,
  readJsonBody,
  readRequestBody,
} from './body-limit.ts'

/**
 * 请求体上限：流式累计、不信任 Content-Length。
 *
 * 这些用例用最小假 IncomingMessage（headers + iterator）覆盖：
 *  - 正常小于上限；
 *  - Content-Length 声明超限 → 不读 body 直接 413；
 *  - chunked（没有 Content-Length）逐块累计超限 → 413；
 *  - 超限退出不 destroy socket（交给上层写 413）；
 *  - JSON 入口：空 body = {}，坏 JSON = 400 类错误。
 */

/** 假请求：`chunks` 是流式到达的字节块。 */
function fakeRequest(
  chunks: Buffer[],
  headers: Record<string, string>,
): {
  request: Parameters<typeof readRequestBody>[0]
  consumed: () => number
  returned: () => boolean
} {
  let index = 0
  let returned = false
  const iterator = {
    async next() {
      if (index >= chunks.length) return { done: true as const, value: undefined }
      const value = chunks[index++]!
      return { done: false as const, value }
    },
    async return() {
      returned = true
      return { done: true as const, value: undefined }
    },
  }
  const request = {
    headers,
    iterator: () => iterator,
  } as unknown as Parameters<typeof readRequestBody>[0]
  return { request, consumed: () => index, returned: () => returned }
}

test('bodyLimitFromEnv：合法正整数生效，非法值回退默认', () => {
  assert.equal(bodyLimitFromEnv(undefined), DEFAULT_MAX_BODY_BYTES)
  assert.equal(bodyLimitFromEnv(''), DEFAULT_MAX_BODY_BYTES)
  assert.equal(bodyLimitFromEnv('65536'), 65536)
  assert.equal(bodyLimitFromEnv('abc'), DEFAULT_MAX_BODY_BYTES)
  assert.equal(bodyLimitFromEnv('0'), DEFAULT_MAX_BODY_BYTES)
  assert.equal(bodyLimitFromEnv('-1'), DEFAULT_MAX_BODY_BYTES)
  assert.equal(bodyLimitFromEnv('1.5'), DEFAULT_MAX_BODY_BYTES)
})

test('小于上限：完整读取并拼接', async () => {
  const { request } = fakeRequest([Buffer.from('abc'), Buffer.from('def')], {
    'content-length': '6',
  })
  const body = await readRequestBody(request, { limit: 16 })
  assert.equal(body.toString('utf8'), 'abcdef')
})

test('Content-Length 声明超限：不读 body，直接抛 413 类错误', async () => {
  const { request, consumed } = fakeRequest([Buffer.alloc(1024)], {
    'content-length': String(10 * 1024 * 1024),
  })
  await assert.rejects(
    readRequestBody(request, { limit: 1024 }),
    (error: unknown) =>
      error instanceof RequestBodyTooLargeError && error.status === 413 && error.code === 'request-body-too-large',
  )
  assert.equal(consumed(), 0, '声明已超限，不应再读第一块')
})

test('chunked：没有 Content-Length 也按实际字节截断（不靠声明）', async () => {
  const chunks = Array.from({ length: 8 }, () => Buffer.alloc(1024, 1))
  const { request, returned } = fakeRequest(chunks, { 'transfer-encoding': 'chunked' })
  await assert.rejects(
    readRequestBody(request, { limit: 4096 }),
    (error: unknown) => error instanceof RequestBodyTooLargeError,
  )
  assert.equal(returned(), true, '超限后应调用 iterator.return 停止继续读取')
})

test('readJsonBody：空 body = {}，合法 JSON 解析，坏 JSON 抛可映射 400 的错误', async () => {
  const empty = fakeRequest([], { 'content-length': '0' })
  assert.deepEqual(await readJsonBody(empty.request, { limit: 1024 }), {})

  const good = fakeRequest([Buffer.from('{"a":1}')], { 'content-length': '7' })
  assert.deepEqual(await readJsonBody(good.request, { limit: 1024 }), { a: 1 })

  const bad = fakeRequest([Buffer.from('{oops')], { 'content-length': '5' })
  await assert.rejects(
    readJsonBody(bad.request, { limit: 1024 }),
    (error: unknown) =>
      error instanceof InvalidJsonBodyError && error.status === 400 && error.code === 'invalid-json',
  )
})
