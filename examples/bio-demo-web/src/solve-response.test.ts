/**
 * `/api/solve` 的传输压缩：**只压字节，不改内容**。
 *
 * 决策点：
 *  1. 大响应 + 客户端接受 gzip → 压缩；解压后是**同一份** JSON（逐字段一致）；
 *  2. 小响应不压（压缩后可能更大，且白花 CPU）；
 *  3. 客户端不支持 / 显式 `gzip;q=0` → 不压；
 *  4. 响应头同时带 `content-encoding` 与正确的 `content-length`，未压缩时不带
 *     `content-encoding`（浏览器不会被误导去解压一份明文）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gunzipSync } from 'node:zlib'

import { SOLVE_GZIP_THRESHOLD_BYTES, encodeSolveResponse } from './solve.ts'

/** 与网架响应同量级的大载荷：大量数字 + 中文工况名。 */
function largePayload() {
  const cases: Record<string, unknown> = {}
  for (const name of ['恒载', '活载', '基本组合']) {
    const values = new Array(9800 * 12)
    for (let index = 0; index < values.length; index += 1) {
      values[index] = Math.sin(index) * 12345.678
    }
    cases[name] = {
      name,
      displacements: values.slice(0, 15126),
      localEndForces: { values, offsets: [0, values.length], elementIds: [7] },
    }
  }
  return { workspaceId: 'space-truss', cases }
}

test('encodeSolveResponse：大响应 gzip 解压后与原文逐字段一致', () => {
  const payload = largePayload()
  const encoded = encodeSolveResponse(payload, 'gzip, deflate, br')
  assert.equal(encoded.compressed, true)
  assert.equal(encoded.headers['content-encoding'], 'gzip')
  assert.equal(encoded.headers['content-type'], 'application/json; charset=utf-8')
  assert.equal(encoded.headers['cache-control'], 'no-store')
  assert.equal(encoded.headers.vary, 'Accept-Encoding')
  assert.ok(encoded.body instanceof Buffer)
  assert.equal(encoded.wireBytes, encoded.body.length)
  assert.equal(encoded.headers['content-length'], String(encoded.wireBytes))
  assert.ok(encoded.jsonBytes > SOLVE_GZIP_THRESHOLD_BYTES)
  assert.ok(encoded.wireBytes < encoded.jsonBytes, '压缩必须真的变小')

  const decompressed = gunzipSync(encoded.body).toString('utf8')
  assert.equal(decompressed, JSON.stringify(payload), '解压后的字节必须与未压缩响应完全相同')
  assert.deepEqual(JSON.parse(decompressed), payload, '解析后逐字段一致')
})

test('encodeSolveResponse：小响应不压，正文仍是 JSON 文本', () => {
  const payload = { cases: {}, note: '小模型' }
  const encoded = encodeSolveResponse(payload, 'gzip')
  assert.equal(encoded.compressed, false)
  assert.equal(encoded.headers['content-encoding'], undefined)
  assert.equal(typeof encoded.body, 'string')
  assert.equal(encoded.body, JSON.stringify(payload))
  assert.equal(encoded.wireBytes, encoded.jsonBytes)
  assert.equal(encoded.headers['content-length'], String(encoded.jsonBytes))
})

test('encodeSolveResponse：不支持 gzip / q=0 时不压大响应', () => {
  const payload = largePayload()
  for (const header of [undefined, '', 'identity', 'gzip;q=0', 'deflate, br', '*;q=0']) {
    const encoded = encodeSolveResponse(payload, header)
    assert.equal(encoded.compressed, false, `${String(header)} 不应触发压缩`)
    assert.equal(encoded.headers['content-encoding'], undefined)
    assert.equal(typeof encoded.body, 'string')
  }
})

test('encodeSolveResponse：Accept-Encoding 大小写/通配符/权重按 q 判定', () => {
  const payload = largePayload()
  assert.equal(encodeSolveResponse(payload, 'GZIP').compressed, true)
  assert.equal(encodeSolveResponse(payload, '*').compressed, true)
  assert.equal(encodeSolveResponse(payload, 'br, gzip;q=0.5').compressed, true)
  assert.equal(encodeSolveResponse(payload, 'gzip;q=0.000').compressed, false)
})
