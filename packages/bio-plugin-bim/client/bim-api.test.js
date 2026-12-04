/**
 * `/api/ifc/*` 客户端单测：几何请求的 v2 参数与 BIFC1/BIFC2 自动分流。
 *
 * 用假 fetch 返回手工构造的字节流，不需要起 HTTP 服务；这样"客户端先于
 * 服务端落地"的兼容承诺（旧服务端仍工作）可以在 CI 里被钉住。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createIfcClient } from './bim-api.js'
import {
  GEOMETRY_HEADER_BYTES,
  GEOMETRY_MAGIC,
  GEOMETRY_MAGIC_V2,
} from './geometry-codec.js'

function container(magic, meta, parts) {
  const metaBytes = Buffer.from(JSON.stringify(meta), 'utf8')
  const header = Buffer.alloc(GEOMETRY_HEADER_BYTES)
  header.write(magic, 0, 'latin1')
  const payload = Buffer.concat(parts)
  const padding = (4 - ((GEOMETRY_HEADER_BYTES + metaBytes.length) % 4)) % 4
  header.writeUInt32LE(metaBytes.length, 6)
  header.writeUInt32LE(payload.length, 10)
  return Buffer.concat([header, metaBytes, Buffer.alloc(padding), payload])
}

function bytesOf(view) {
  return Buffer.from(view.buffer, view.byteOffset, view.byteLength)
}

function v1Body() {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
  const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1])
  const indices = new Uint32Array([0, 1, 2])
  return container(
    GEOMETRY_MAGIC,
    {
      offset: 0,
      limit: 512,
      total: 1,
      elapsedMs: 1,
      generated: true,
      chunks: [{ elementId: '40', positionCount: 9, normalCount: 9, indexCount: 3 }],
      diagnostics: [],
    },
    [bytesOf(positions), bytesOf(normals), bytesOf(indices)],
  )
}

function v2Body() {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
  const indices = new Uint32Array([0, 1, 2])
  return container(
    GEOMETRY_MAGIC_V2,
    {
      format: 'BIFC2',
      offset: 0,
      limit: 512,
      total: 1,
      pending: false,
      hasNormals: false,
      chunks: [{ elementId: '40', vertexStart: 0, vertexCount: 3, indexStart: 0, indexCount: 3 }],
      diagnostics: [],
    },
    [bytesOf(positions), bytesOf(indices)],
  )
}

function fakeFetch(body, calls) {
  return async (url) => {
    calls.push(url)
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
    }
  }
}

test('geometry：默认请求带 merge=1&normals=0，响应按魔数识别为 BIFC2', async () => {
  const calls = []
  const client = createIfcClient({ fetchImpl: fakeFetch(v2Body(), calls) })
  const page = await client.geometry(512, 512)
  assert.equal(calls.length, 1)
  assert.match(calls[0], /offset=512/)
  assert.match(calls[0], /limit=512/)
  assert.match(calls[0], /merge=1/)
  assert.match(calls[0], /normals=0/)
  assert.equal(page.format, 'BIFC2')
  assert.equal(page.chunks[0].elementId, '40')
})

test('geometry：旧服务端忽略 merge 参数返回 BIFC1，客户端仍走旧路径', async () => {
  const calls = []
  const client = createIfcClient({ fetchImpl: fakeFetch(v1Body(), calls) })
  const page = await client.geometry(0, 512)
  assert.equal(page.format, 'BIFC1')
  assert.equal(page.chunks.length, 1)
  assert.equal(page.chunks[0].positions.length, 9)
})

test('geometry：显式关掉 merge / 打开 normals 时参数同步变化', async () => {
  const calls = []
  const client = createIfcClient({ fetchImpl: fakeFetch(v1Body(), calls) })
  await client.geometry(0, 64, { merge: false, normals: true })
  assert.doesNotMatch(calls[0], /merge=1/)
  assert.doesNotMatch(calls[0], /normals=0/)
})
