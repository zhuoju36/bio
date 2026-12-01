import assert from 'node:assert/strict'
import { test } from 'node:test'

import { finishResponseQuietly, writeJsonResponse } from './http-reply.ts'

/**
 * 响应收尾：headersSent 之后绝不再写状态行。
 *
 * 流式接口（SSE / NDJSON）在 200 之后抛错时，全局 catch 若再 writeHead(500)
 * 会抛 ERR_HTTP_HEADERS_SENT；这里钉住三种状态：
 *  - 头未发：正常 JSON；
 *  - 头已发但未结束：只 end，不再 writeHead；
 *  - 已结束：什么都不做。
 */

/** 最小假 ServerResponse。 */
function fakeResponse(options: { headersSent: boolean; writableEnded?: boolean }) {
  const calls = { heads: [] as number[], bodies: [] as string[], ended: 0 }
  return {
    headersSent: options.headersSent,
    writableEnded: options.writableEnded === true,
    writeHead(status: number) {
      calls.heads.push(status)
      return this
    },
    end(chunk?: string) {
      if (chunk !== undefined) calls.bodies.push(chunk)
      calls.ended += 1
      return this
    },
    calls,
  }
}

test('头未发送：写 200 + JSON，返回 true', () => {
  const response = fakeResponse({ headersSent: false })
  assert.equal(writeJsonResponse(response, 200, { ok: true }), true)
  assert.deepEqual(response.calls.heads, [200])
  assert.deepEqual(response.calls.bodies, ['{"ok":true}'])
  assert.equal(response.calls.ended, 1)
})

test('头已发送：不写第二个状态行，只 end，返回 false', () => {
  const response = fakeResponse({ headersSent: true })
  assert.equal(writeJsonResponse(response, 500, { error: 'boom' }), false)
  assert.deepEqual(response.calls.heads, [], '绝不能再次 writeHead（会抛 ERR_HTTP_HEADERS_SENT）')
  assert.deepEqual(response.calls.bodies, [], '不能把 JSON 追加进已经开始的流')
  assert.equal(response.calls.ended, 1)
})

test('已结束：不重复 end', () => {
  const response = fakeResponse({ headersSent: true, writableEnded: true })
  assert.equal(writeJsonResponse(response, 500, {}), false)
  assert.equal(response.calls.ended, 0)
})

test('finishResponseQuietly：头已发只收尾；头未发回 500 文本', () => {
  const sent = fakeResponse({ headersSent: true })
  finishResponseQuietly(sent as never)
  assert.deepEqual(sent.calls.heads, [])
  assert.equal(sent.calls.ended, 1)

  const notSent = fakeResponse({ headersSent: false })
  finishResponseQuietly(notSent as never)
  assert.deepEqual(notSent.calls.heads, [500])
  assert.deepEqual(notSent.calls.bodies, ['internal error'])
})
