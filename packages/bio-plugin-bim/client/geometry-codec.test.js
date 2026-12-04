/**
 * 几何容器客户端解码单测。
 *
 * 容器格式由 `bio-plugin-ifc/src/geometry.ts` 固定；这里**独立**手工构造
 * 字节（不复用服务端编码器），确保两边不是"一起错"。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  GEOMETRY_HEADER_BYTES,
  GEOMETRY_MAGIC,
  GeometryDecodeError,
  decodeGeometryPage,
} from './geometry-codec.js'

function encode(meta, chunks) {
  const chunkMetas = chunks.map((chunk) => ({
    elementId: chunk.elementId,
    positionCount: chunk.positions.length,
    normalCount: chunk.normals === undefined ? 0 : chunk.normals.length,
    indexCount: chunk.indices.length,
    ...(chunk.color === undefined ? {} : { color: chunk.color }),
  }))
  const metaBytes = Buffer.from(JSON.stringify({ ...meta, chunks: chunkMetas }), 'utf8')
  const padding = (4 - ((GEOMETRY_HEADER_BYTES + metaBytes.length) % 4)) % 4
  const header = Buffer.alloc(GEOMETRY_HEADER_BYTES)
  header.write(GEOMETRY_MAGIC, 0, 'latin1')
  const parts = []
  let payloadLength = 0
  for (const chunk of chunks) {
    const positions = Buffer.from(chunk.positions.buffer, chunk.positions.byteOffset, chunk.positions.byteLength)
    const normals = chunk.normals === undefined
      ? null
      : Buffer.from(chunk.normals.buffer, chunk.normals.byteOffset, chunk.normals.byteLength)
    const indices = Buffer.from(chunk.indices.buffer, chunk.indices.byteOffset, chunk.indices.byteLength)
    parts.push(positions)
    payloadLength += positions.length
    if (normals !== null) {
      parts.push(normals)
      payloadLength += normals.length
    }
    parts.push(indices)
    payloadLength += indices.length
  }
  header.writeUInt32LE(metaBytes.length, 6)
  header.writeUInt32LE(payloadLength, 10)
  return Buffer.concat([
    header,
    metaBytes,
    ...(padding === 0 ? [] : [Buffer.alloc(padding)]),
    ...parts,
  ])
}

function page(total = 0) {
  return {
    offset: 0,
    limit: 64,
    total,
    elapsedMs: 7.25,
    generated: true,
    stats: { elapsedMs: 7.25, chunkCount: total, vertexCount: 6, triangleCount: 2 },
    diagnostics: [],
  }
}

test('解码：positions / normals / indices / 颜色 / 元数据', () => {
  const buffer = encode(page(2), [
    {
      elementId: '40',
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
      color: [0.2, 0.4, 0.6],
    },
    {
      elementId: '41',
      positions: new Float32Array([2, 0, 0, 3, 0, 0, 2, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
    },
  ])
  const decoded = decodeGeometryPage(buffer)
  assert.equal(decoded.meta.offset, 0)
  assert.equal(decoded.meta.total, 2)
  assert.equal(decoded.meta.elapsedMs, 7.25)
  assert.equal(decoded.meta.generated, true)
  assert.equal(decoded.chunks.length, 2)
  assert.equal(decoded.chunks[0].elementId, '40')
  assert.deepEqual(Array.from(decoded.chunks[0].positions), [0, 0, 0, 1, 0, 0, 0, 1, 0])
  assert.deepEqual(Array.from(decoded.chunks[0].indices), [0, 1, 2])
  assert.equal(decoded.chunks[0].normals.length, 9)
  assert.deepEqual(decoded.chunks[0].color, [0.2, 0.4, 0.6])
  assert.equal(decoded.chunks[1].normals, null)
})

test('解码：Uint8Array 的 byteOffset 不是 4 的倍数时自动复制对齐', () => {
  const buffer = encode(page(1), [
    {
      elementId: '40',
      positions: new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9]),
      indices: new Uint32Array([0, 1, 2]),
    },
  ])
  const shifted = new Uint8Array(buffer.length + 1)
  shifted.set(buffer, 1)
  const unaligned = shifted.subarray(1)
  assert.equal(unaligned.byteOffset, 1)
  const decoded = decodeGeometryPage(unaligned)
  assert.deepEqual(Array.from(decoded.chunks[0].positions), [1, 2, 3, 4, 5, 6, 7, 8, 9])
})

test('解码失败：魔数 / 长度 / payload 不一致都抛 GeometryDecodeError', () => {
  const buffer = encode(page(1), [
    {
      elementId: '40',
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
    },
  ])

  const wrongMagic = Buffer.from(buffer)
  wrongMagic.write('XXXXX\n', 0, 'latin1')
  assert.throws(() => decodeGeometryPage(wrongMagic), (error) => error instanceof GeometryDecodeError)

  assert.throws(
    () => decodeGeometryPage(buffer.subarray(0, 10)),
    (error) => error instanceof GeometryDecodeError && /太短/.test(error.message),
  )

  const badLength = Buffer.from(buffer)
  badLength.writeUInt32LE(999999, 10)
  assert.throws(
    () => decodeGeometryPage(badLength),
    (error) => error instanceof GeometryDecodeError && /长度不一致/.test(error.message),
  )
})

test('空页：payloadLength 为 0 也可解码，chunks 为空', () => {
  const buffer = encode(
    { offset: 5, limit: 64, total: 5, elapsedMs: 0.1, generated: false, diagnostics: [] },
    [],
  )
  const decoded = decodeGeometryPage(buffer)
  assert.deepEqual(decoded.chunks, [])
  assert.equal(decoded.meta.offset, 5)
  assert.equal(decoded.meta.generated, false)
})
