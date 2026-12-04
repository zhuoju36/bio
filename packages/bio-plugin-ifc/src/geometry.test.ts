/**
 * 几何容器编码单测。
 *
 * 这里用手工构造的 chunk 验证格式（魔数/长度/对齐/payload 顺序），
 * 与 `http.test.ts` 的"真实 fixture 解码"互补：一个锁格式，一个锁链路。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { IfcMeshChunk } from '@building-in-one/bio-ifc'

import {
  IFC_GEOMETRY_HEADER_BYTES,
  IFC_GEOMETRY_MAGIC,
  encodeGeometryPage,
} from './geometry.ts'
import type { IfcGeometryPage } from './service.ts'

function chunk(elementId: string, withNormals: boolean): IfcMeshChunk {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
  const indices = new Uint32Array([0, 1, 2])
  if (!withNormals) return { elementId, positions, indices }
  return { elementId, positions, normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices }
}

function page(): IfcGeometryPage {
  return {
    offset: 0,
    limit: 4,
    total: 2,
    elapsedMs: 12.5,
    generated: true,
    chunks: [chunk('40', true), chunk('41', false)],
    stats: {
      elapsedMs: 12.5,
      chunkCount: 2,
      vertexCount: 6,
      triangleCount: 2,
      heapUsedDelta: 1024,
      rssBefore: 100,
      rssAfter: 200,
    },
    diagnostics: [],
  }
}

test('容器头：魔数 / metaLength / payloadLength / payload 4 字节对齐', () => {
  const encoded = encodeGeometryPage(page())
  const body = encoded.body
  assert.equal(body.byteOffset, 0, 'body 必须独立于 Node Buffer pool，保证视图对齐')
  assert.equal(Buffer.from(body.buffer, 0, 6).toString('latin1'), IFC_GEOMETRY_MAGIC)
  const view = new DataView(body.buffer)
  const metaLength = view.getUint32(6, true)
  const payloadLength = view.getUint32(10, true)
  const payloadStart = IFC_GEOMETRY_HEADER_BYTES + metaLength +
    ((4 - ((IFC_GEOMETRY_HEADER_BYTES + metaLength) % 4)) % 4)
  assert.equal(payloadStart % 4, 0)
  assert.equal(body.byteLength - payloadStart, payloadLength)
  // 两个 chunk：positions 9+9，normals 9+0，indices 3+3（Float32/Uint32 各 4 字节）。
  const expected = (9 + 9 + 3) * 4 + (9 + 0 + 3) * 4
  assert.equal(payloadLength, expected)
  assert.equal(encoded.headers['x-bio-ifc-total'], '2')
  assert.equal(encoded.headers['x-bio-ifc-generated'], 'true')
  assert.equal(encoded.headers['x-bio-ifc-geometry-format'], 'BIFC1')
})

test('元数据：chunk 顺序、颜色与统计原样进入 JSON 前缀', () => {
  const encoded = encodeGeometryPage(page())
  const view = new DataView(encoded.body.buffer)
  const metaLength = view.getUint32(6, true)
  const meta = JSON.parse(
    Buffer.from(encoded.body.buffer, IFC_GEOMETRY_HEADER_BYTES, metaLength).toString('utf8'),
  ) as Record<string, any>
  assert.equal(meta['offset'], 0)
  assert.equal(meta['limit'], 4)
  assert.equal(meta['total'], 2)
  assert.equal(meta['generated'], true)
  assert.equal(meta['stats'].chunkCount, 2)
  assert.deepEqual(
    meta['chunks'].map((item: Record<string, any>) => item.elementId),
    ['40', '41'],
  )
  assert.equal(meta['chunks'][0].positionCount, 9)
  assert.equal(meta['chunks'][0].normalCount, 9)
  assert.equal(meta['chunks'][1].normalCount, 0)
  assert.equal(meta['chunks'][0].indexCount, 3)
})

test('空页（offset 越界）也产出合法容器，客户端不会拿到空 body', () => {
  const empty: IfcGeometryPage = {
    ...page(),
    offset: 10,
    chunks: [],
  }
  const encoded = encodeGeometryPage(empty)
  const view = new DataView(encoded.body.buffer)
  const metaLength = view.getUint32(6, true)
  const payloadLength = view.getUint32(10, true)
  assert.equal(payloadLength, 0)
  const meta = JSON.parse(
    Buffer.from(encoded.body.buffer, IFC_GEOMETRY_HEADER_BYTES, metaLength).toString('utf8'),
  ) as Record<string, any>
  assert.deepEqual(meta['chunks'], [])
  assert.equal(encoded.headers['x-bio-ifc-chunk-count'], '0')
})
