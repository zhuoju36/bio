/**
 * 几何容器编码单测（BIFC1 保持 + BIFC2 新契约）。
 *
 * 这里用手工构造的 chunk 验证格式（魔数/长度/对齐/payload 布局/索引重定基），
 * 与 `http.test.ts` 的"真实 fixture 解码"互补：一个锁格式，一个锁链路。
 * 两处都**不 import 服务端编码器**去解码，避免"两边一起错"。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { IfcMeshChunk } from '@building-in-one/bio-ifc'

import {
  IFC_GEOMETRY_HEADER_BYTES,
  IFC_GEOMETRY_MAGIC,
  IFC_GEOMETRY_MAGIC_V2,
  encodeGeometryPage,
  encodeGeometryPageV2,
} from './geometry.ts'
import type { IfcGeometryPage, IfcGeometryStats } from './service.ts'

function chunk(elementId: string, withNormals: boolean): IfcMeshChunk {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
  const indices = new Uint32Array([0, 1, 2])
  if (!withNormals) return { elementId, positions, indices }
  return { elementId, positions, normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices }
}

function stats(): IfcGeometryStats {
  return {
    elapsedMs: 12.5,
    chunkCount: 2,
    vertexCount: 6,
    triangleCount: 2,
    heapUsedDelta: 1024,
    rssBefore: 100,
    rssAfter: 200,
    complete: true,
  }
}

function page(): IfcGeometryPage {
  return {
    offset: 0,
    limit: 4,
    total: 2,
    elapsedMs: 12.5,
    generated: true,
    chunks: [chunk('40', true), chunk('41', false)],
    stats: stats(),
    diagnostics: [],
  }
}

/** 读 BIFC1/BIFC2 的公共头，返回 meta 与 payload 起点（相对 body.byteOffset）。 */
function readHeader(body: Uint8Array, magic: string): {
  meta: Record<string, any>
  metaLength: number
  payloadLength: number
  payloadStart: number
} {
  assert.equal(body.byteOffset, 0, 'body 必须独立于 Node Buffer pool，保证视图对齐')
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength)
  assert.equal(Buffer.from(body.buffer, 0, 6).toString('latin1'), magic)
  const metaLength = view.getUint32(6, true)
  const payloadLength = view.getUint32(10, true)
  const payloadStart = IFC_GEOMETRY_HEADER_BYTES + metaLength +
    ((4 - ((IFC_GEOMETRY_HEADER_BYTES + metaLength) % 4)) % 4)
  assert.equal(payloadStart % 4, 0)
  const meta = JSON.parse(
    Buffer.from(body.buffer, IFC_GEOMETRY_HEADER_BYTES, metaLength).toString('utf8'),
  ) as Record<string, any>
  assert.equal(body.byteLength - payloadStart, payloadLength)
  return { meta, metaLength, payloadLength, payloadStart }
}

test('BIFC1 容器头：魔数 / metaLength / payloadLength / payload 4 字节对齐', () => {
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

test('BIFC1 元数据：chunk 顺序、颜色与统计原样进入 JSON 前缀', () => {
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
  assert.equal(meta['stats'].complete, true)
  assert.deepEqual(
    meta['chunks'].map((item: Record<string, any>) => item.elementId),
    ['40', '41'],
  )
  assert.equal(meta['chunks'][0].positionCount, 9)
  assert.equal(meta['chunks'][0].normalCount, 9)
  assert.equal(meta['chunks'][1].normalCount, 0)
  assert.equal(meta['chunks'][0].indexCount, 3)
})

test('BIFC1 空页（offset 越界）也产出合法容器，客户端不会拿到空 body', () => {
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

// ── BIFC2 ────────────────────────────────────────────────────────────

test('BIFC2（merge=1，normals=0）：positions 段 + indices 段，索引按 vertexStart 重定基', () => {
  const encoded = encodeGeometryPageV2(
    { offset: 0, limit: 64, total: 2, pending: false, chunks: [chunk('40', true), chunk('41', true)], stats: stats(), elapsedMs: 5 },
    { normals: false, merge: true },
  )
  const { meta, payloadLength, payloadStart } = readHeader(encoded.body, IFC_GEOMETRY_MAGIC_V2)
  assert.equal(meta['format'], 'BIFC2')
  assert.equal(meta['hasNormals'], false)
  assert.equal(meta['merged'], true)
  assert.equal(meta['pending'], false)
  assert.equal(meta['total'], 2)
  // 6 个顶点 → positions 6*3 个 f32；6 个索引 → u32；没有 normals 段。
  assert.equal(payloadLength, 6 * 3 * 4 + 6 * 4, '只有 positions + indices，没有 normals')

  const positions = new Float32Array(encoded.body.buffer, payloadStart, 6 * 3)
  assert.deepEqual(Array.from(positions), [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0])
  const indices = new Uint32Array(encoded.body.buffer, payloadStart + 6 * 3 * 4, 6)
  // 第二个 chunk 的局部索引 0,1,2 必须变成 3,4,5（全局顶点号）。
  assert.deepEqual(Array.from(indices), [0, 1, 2, 3, 4, 5])

  assert.deepEqual(
    meta['chunks'].map((item: Record<string, any>) => ({
      elementId: item.elementId,
      vertexStart: item.vertexStart,
      vertexCount: item.vertexCount,
      indexStart: item.indexStart,
      indexCount: item.indexCount,
    })),
    [
      { elementId: '40', vertexStart: 0, vertexCount: 3, indexStart: 0, indexCount: 3 },
      { elementId: '41', vertexStart: 3, vertexCount: 3, indexStart: 3, indexCount: 3 },
    ],
  )
  assert.equal(encoded.headers['x-bio-ifc-geometry-format'], 'BIFC2')
  assert.equal(encoded.headers['x-bio-ifc-pending'], 'false')
  assert.equal(encoded.headers['x-bio-ifc-cached'], '2')
  assert.equal(encoded.headers['x-bio-ifc-normals'], '0')
  assert.equal(encoded.headers['x-bio-ifc-elapsed-ms'], '5')
})

test('BIFC2（normals=1）：positions + normals + indices 三段，缺法线的 chunk 补零', () => {
  const encoded = encodeGeometryPageV2(
    { offset: 0, limit: 64, total: 2, pending: true, chunks: [chunk('40', true), chunk('41', false)] },
    { normals: true, merge: true },
  )
  const { meta, payloadLength, payloadStart } = readHeader(encoded.body, IFC_GEOMETRY_MAGIC_V2)
  assert.equal(meta['hasNormals'], true)
  assert.equal(meta['pending'], true)
  // 6 顶点：positions 6*3 f32 + normals 6*3 f32 + indices 6 u32。
  assert.equal(payloadLength, 6 * 3 * 4 + 6 * 3 * 4 + 6 * 4)
  const normals = new Float32Array(encoded.body.buffer, payloadStart + 6 * 3 * 4, 6 * 3)
  assert.deepEqual(
    Array.from(normals),
    [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    '第一块原样、第二块没有法线就补零',
  )
  assert.equal(encoded.headers['x-bio-ifc-normals'], '1')
  assert.equal(encoded.headers['x-bio-ifc-pending'], 'true')
})

test('BIFC2（merge=0）：payload 按 chunk 逐块排列，索引是块内局部索引', () => {
  const encoded = encodeGeometryPageV2(
    { offset: 0, limit: 64, total: 2, pending: false, chunks: [chunk('40', false), chunk('41', false)] },
    { normals: false, merge: false },
  )
  const { meta, payloadLength, payloadStart } = readHeader(encoded.body, IFC_GEOMETRY_MAGIC_V2)
  assert.equal(meta['merged'], false)
  // 两块各 3 顶点：每块 positions 3*3 f32 + indices 3 u32。
  assert.equal(payloadLength, 2 * (3 * 3 * 4 + 3 * 4))
  // 块 1：positions 9 个 f32 + indices 3 个 u32；块 2 紧随其后。
  const block1Indices = new Uint32Array(encoded.body.buffer, payloadStart + 9 * 4, 3)
  assert.deepEqual(Array.from(block1Indices), [0, 1, 2])
  const block2Start = payloadStart + (9 + 3) * 4
  const block2Positions = new Float32Array(encoded.body.buffer, block2Start, 9)
  assert.deepEqual(Array.from(block2Positions), [0, 0, 0, 1, 0, 0, 0, 1, 0])
  const block2Indices = new Uint32Array(encoded.body.buffer, block2Start + 9 * 4, 3)
  assert.deepEqual(Array.from(block2Indices), [0, 1, 2], '逐块布局不重定基')
  assert.equal(encoded.headers['x-bio-ifc-merged'], '0')
})

test('BIFC2 空页：合法容器、payloadLength 0、meta.chunks 为空', () => {
  const encoded = encodeGeometryPageV2(
    { offset: 500, limit: 64, total: 0, pending: true, chunks: [] },
    { normals: false, merge: true },
  )
  const { meta, payloadLength } = readHeader(encoded.body, IFC_GEOMETRY_MAGIC_V2)
  assert.equal(payloadLength, 0)
  assert.deepEqual(meta['chunks'], [])
  assert.equal(meta['pending'], true)
  assert.equal(meta['hasNormals'], false)
  assert.equal(encoded.headers['x-bio-ifc-chunk-count'], '0')
})
