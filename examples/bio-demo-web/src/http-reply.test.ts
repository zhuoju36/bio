import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { gunzipSync, gzipSync } from 'node:zlib'

import {
  JSON_GZIP_THRESHOLD_BYTES,
  acceptsGzip,
  finishResponseQuietly,
  writeJsonResponse,
} from './http-reply.ts'

/**
 * 响应收尾：headersSent 之后绝不再写状态行。
 *
 * 流式接口（SSE / NDJSON）在 200 之后抛错时，全局 catch 若再 writeHead(500)
 * 会抛 ERR_HTTP_HEADERS_SENT；这里钉住三种状态：
 *  - 头未发：正常 JSON；
 *  - 头已发但未结束：只 end，不再 writeHead；
 *  - 已结束：什么都不做。
 *
 * 另附大 JSON 响应的 gzip：/api/state 在 10 万构件上要传几 MB，压缩的是同一串
 * JSON 字节，客户端解压后内容必须逐字段不变。
 */

/** 最小假 ServerResponse。 */
function fakeResponse(options: { headersSent: boolean; writableEnded?: boolean }) {
  const calls = {
    heads: [] as number[],
    headers: [] as Record<string, string>[],
    bodies: [] as (string | Uint8Array)[],
    ended: 0,
  }
  return {
    headersSent: options.headersSent,
    writableEnded: options.writableEnded === true,
    writeHead(status: number, headers: Record<string, string>) {
      calls.heads.push(status)
      calls.headers.push(headers)
      return this
    },
    end(chunk?: string | Uint8Array) {
      if (chunk !== undefined) calls.bodies.push(chunk)
      calls.ended += 1
      return this
    },
    calls,
  }
}

/** 大于 gzip 阈值的 JSON 载荷（约 1.1 MB 文本）。 */
function largePayload(): { readonly data: string } {
  return { data: 'x'.repeat(JSON_GZIP_THRESHOLD_BYTES + 64 * 1024) }
}

test('头未发送：写 200 + JSON，返回 true', () => {
  const response = fakeResponse({ headersSent: false })
  assert.equal(writeJsonResponse(response, 200, { ok: true }), true)
  assert.deepEqual(response.calls.heads, [200])
  assert.deepEqual(response.calls.bodies, ['{"ok":true}'])
  assert.equal(response.calls.ended, 1)
  assert.equal(response.calls.headers[0]?.['content-encoding'], undefined, '小响应不压缩')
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

/* ───────────────────────── 大 JSON 响应 gzip ───────────────────────── */

test('acceptsGzip：标准写法与 q=0 / 通配符', () => {
  assert.equal(acceptsGzip('gzip'), true)
  assert.equal(acceptsGzip('deflate, gzip;q=0.5, br'), true)
  assert.equal(acceptsGzip('GZIP'), true, 'token 大小写不敏感')
  assert.equal(acceptsGzip('gzip;q=0'), false, 'q=0 是明确拒绝')
  assert.equal(acceptsGzip('gzip;q=0.0'), false)
  assert.equal(acceptsGzip('br'), false)
  assert.equal(acceptsGzip(undefined), false)
  assert.equal(acceptsGzip(''), false)
  assert.equal(acceptsGzip('*'), true, '通配符接受（没有点名 gzip 时按标准也接受）')
  assert.equal(acceptsGzip('*;q=0'), false)
  assert.equal(acceptsGzip('gzip;q=abc'), true, '畸形 q 按默认 1 处理，不因坏参数少压')
})

test('gzip：超过 1 MB 且客户端接受时压缩，解压后与 JSON 文本逐字节相同', () => {
  const response = fakeResponse({ headersSent: false })
  const payload = largePayload()
  writeJsonResponse(response, 200, payload, { acceptEncoding: 'deflate, gzip, br' })

  const headers = response.calls.headers[0]
  assert.equal(headers?.['content-encoding'], 'gzip')
  assert.equal(headers?.['vary'], 'accept-encoding', '缓存必须按 Accept-Encoding 分键')
  assert.equal(headers?.['content-type'], 'application/json; charset=utf-8', '内容类型不变')

  const body = response.calls.bodies[0]
  assert.ok(body instanceof Uint8Array, '压缩后写的是字节')
  assert.equal(gunzipSync(body).toString('utf8'), JSON.stringify(payload))
})

test('gzip：同一响应对象的序列化与压缩结果只做一次（重复请求复用字节）', () => {
  const payload = largePayload()
  const first = fakeResponse({ headersSent: false })
  writeJsonResponse(first, 200, payload, { acceptEncoding: 'gzip' })
  const second = fakeResponse({ headersSent: false })
  writeJsonResponse(second, 200, payload, { acceptEncoding: 'gzip' })
  assert.equal(
    second.calls.bodies[0],
    first.calls.bodies[0],
    '同一响应对象第二次发送复用同一份 gzip 字节（不重新 stringify / 压缩）',
  )
  assert.deepEqual(
    gunzipSync(second.calls.bodies[0] as Uint8Array).toString('utf8'),
    JSON.stringify(payload),
  )
})

test('gzip：客户端不接受 / 小响应时保持原样（不改变既有行为）', () => {
  const notAccepted = fakeResponse({ headersSent: false })
  const payload = largePayload()
  writeJsonResponse(notAccepted, 200, payload, { acceptEncoding: 'br' })
  assert.equal(notAccepted.calls.headers[0]?.['content-encoding'], undefined)
  assert.equal(notAccepted.calls.bodies[0], JSON.stringify(payload))

  const tiny = fakeResponse({ headersSent: false })
  writeJsonResponse(tiny, 200, { ok: true }, { acceptEncoding: 'gzip' })
  assert.equal(tiny.calls.headers[0]?.['content-encoding'], undefined, '1 MB 以下不压缩')
})

test('gzip：真实 HTTP + fetch 解压后内容不变（传输字节显著变小）', async () => {
  const payload = largePayload()
  const plainBytes = Buffer.byteLength(JSON.stringify(payload), 'utf8')
  assert.ok(plainBytes > JSON_GZIP_THRESHOLD_BYTES)

  const server = createServer((request, response) => {
    writeJsonResponse(response, 200, payload, {
      acceptEncoding: request.headers['accept-encoding'],
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  assert.ok(port > 0, '测试服务器必须拿到端口')

  try {
    const compressed = await fetch(`http://127.0.0.1:${port}/`, {
      headers: { 'accept-encoding': 'gzip' },
    })
    assert.equal(compressed.status, 200)
    assert.equal(compressed.headers.get('content-encoding'), 'gzip')
    assert.deepEqual(await compressed.json(), payload, 'fetch 自动解压后内容必须与原始 JSON 一致')

    const plain = await fetch(`http://127.0.0.1:${port}/`, {
      headers: { 'accept-encoding': 'identity' },
    })
    assert.equal(plain.headers.get('content-encoding'), null, '不接受 gzip 时不压缩')
    assert.deepEqual(await plain.json(), payload)

    // 压缩收益：这段高度可压缩的文本应远小于原文（不是"压了但没变小"）。
    const gzippedSize = gzipSync(Buffer.from(JSON.stringify(payload))).byteLength
    assert.ok(gzippedSize < plainBytes / 10, `gzip 应显著小于原文（${gzippedSize} vs ${plainBytes}）`)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
