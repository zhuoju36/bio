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
  GEOMETRY_MAGIC_V2,
  GeometryDecodeError,
  decodeGeometryPage,
} from './geometry-codec.js'
import { buildMergedPage, elementIdAtFace } from './geometry-page.js'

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


/**
 * 手工构造 BIFC2 页（不依赖服务端编码器）。
 *
 * payload 布局按契约：positions(f32) + indices(u32)（无 normals）；
 * hasNormals=true 时中间再插一段 normals，验证客户端按同一布局解码。
 */
function encodeV2(chunks, positions, indices, options = {}) {
  const hasNormals = options.hasNormals === true
  const meta = {
    format: options.format ?? 'BIFC2',
    offset: options.offset ?? 0,
    limit: options.limit ?? 512,
    total: options.total ?? chunks.length,
    pending: options.pending === true,
    hasNormals,
    chunks,
    ...(options.stats === undefined ? {} : { stats: options.stats }),
    diagnostics: [],
  }
  const metaBytes = Buffer.from(JSON.stringify(meta), 'utf8')
  const padding = (4 - ((GEOMETRY_HEADER_BYTES + metaBytes.length) % 4)) % 4
  const header = Buffer.alloc(GEOMETRY_HEADER_BYTES)
  header.write(GEOMETRY_MAGIC_V2, 0, 'latin1')
  const positionBytes = Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength)
  const normalBytes = hasNormals
    ? Buffer.from(options.normals.buffer, options.normals.byteOffset, options.normals.byteLength)
    : Buffer.alloc(0)
  const indexBytes = Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength)
  const payloadLength = positionBytes.length + normalBytes.length + indexBytes.length
  header.writeUInt32LE(metaBytes.length, 6)
  header.writeUInt32LE(payloadLength, 10)
  return Buffer.concat([
    header,
    metaBytes,
    ...(padding === 0 ? [] : [Buffer.alloc(padding)]),
    positionBytes,
    normalBytes,
    indexBytes,
  ])
}

function sampleV2Page(options = {}) {
  // 两个 chunk、各一个三角形：顶点 0-2 属于 40，3-5 属于 41。
  const positions = new Float32Array([
    0, 0, 0, 1, 0, 0, 0, 1, 0,
    2, 0, 0, 3, 0, 0, 2, 1, 0,
  ])
  const indices = new Uint32Array([0, 1, 2, 3, 4, 5])
  const chunks = [
    { elementId: '40', vertexStart: 0, vertexCount: 3, indexStart: 0, indexCount: 3 },
    { elementId: '41', vertexStart: 3, vertexCount: 3, indexStart: 3, indexCount: 3 },
  ]
  return { positions, indices, chunks, ...options }
}

test('v2 解码：整页 positions/indices + chunk 区间 + pending', () => {
  const { positions, indices, chunks } = sampleV2Page()
  const buffer = encodeV2(chunks, positions, indices, {
    offset: 256,
    limit: 512,
    total: 768,
    pending: true,
    stats: { elapsedMs: 12.5, chunkCount: 32031, triangleCount: 9000 },
  })
  const decoded = decodeGeometryPage(buffer)
  assert.equal(decoded.format, 'BIFC2')
  assert.equal(decoded.meta.offset, 256)
  assert.equal(decoded.meta.limit, 512)
  assert.equal(decoded.meta.total, 768)
  assert.equal(decoded.meta.pending, true)
  assert.equal(decoded.meta.hasNormals, false)
  assert.equal(decoded.vertexCount, 6)
  assert.equal(decoded.indexCount, 6)
  assert.deepEqual(Array.from(decoded.positions), Array.from(positions))
  assert.deepEqual(Array.from(decoded.indices), Array.from(indices))
  assert.equal(decoded.chunks.length, 2)
  assert.equal(decoded.chunks[0].elementId, '40')
  assert.deepEqual(decoded.chunks[0], {
    elementId: '40',
    vertexStart: 0,
    vertexCount: 3,
    indexStart: 0,
    indexCount: 3,
    color: null,
  })
  // 解码结果可以直接喂给合并页构建（面号映射在 geometry-page.test.js 单测）。
  assert.equal(decoded.chunks[1].indexStart, 3)
})

test('v2 解码：hasNormals=true 时按 positions → normals → indices 读', () => {
  const { positions, indices, chunks } = sampleV2Page()
  const normals = new Float32Array(positions.length).fill(0.5)
  const buffer = encodeV2(chunks, positions, indices, { hasNormals: true, normals })
  const decoded = decodeGeometryPage(buffer)
  assert.equal(decoded.format, 'BIFC2')
  assert.notEqual(decoded.normals, null)
  assert.equal(decoded.normals.length, positions.length)
  assert.equal(decoded.normals[0], 0.5)
  assert.deepEqual(Array.from(decoded.indices), Array.from(indices))
})

test('v2 解码失败：format 不符 / 长度不符 / 索引越界', () => {
  const { positions, indices, chunks } = sampleV2Page()

  // 魔数是 BIFC2，但 meta.format 声称 BIFC1：版本错位，必须拒绝。
  assert.throws(
    () => decodeGeometryPage(encodeV2(chunks, positions, indices, { format: 'BIFC1' })),
    (error) => error instanceof GeometryDecodeError && /format/.test(error.message),
  )
  // 直接改 payloadLength 触发长度校验。
  const badLength = Buffer.from(encodeV2(chunks, positions, indices))
  badLength.writeUInt32LE(1, 10)
  assert.throws(
    () => decodeGeometryPage(badLength),
    (error) => error instanceof GeometryDecodeError && /长度对不上/.test(error.message),
  )
  // 索引指向页外顶点。
  const badIndices = new Uint32Array([0, 1, 99, 3, 4, 5])
  assert.throws(
    () => decodeGeometryPage(encodeV2(chunks, positions, badIndices)),
    (error) => error instanceof GeometryDecodeError && /索引越界/.test(error.message),
  )
})

test('v2 空页：pending=false、chunks 为空也可解码', () => {
  const buffer = encodeV2([], new Float32Array(0), new Uint32Array(0), {
    offset: 0,
    total: 0,
    pending: false,
  })
  const decoded = decodeGeometryPage(buffer)
  assert.equal(decoded.format, 'BIFC2')
  assert.equal(decoded.vertexCount, 0)
  assert.equal(decoded.indexCount, 0)
  assert.deepEqual(decoded.chunks, [])
})


test('v2 解码结果可直接构建合并页：面号 → 构件映射端到端', () => {
  const { positions, indices, chunks } = sampleV2Page()
  const decoded = decodeGeometryPage(encodeV2(chunks, positions, indices, { total: 2 }))
  const merged = buildMergedPage(decoded)
  assert.deepEqual(merged.elementIds, ['40', '41'])
  assert.deepEqual(Array.from(merged.faceElement), [0, 1])
  assert.equal(elementIdAtFace(merged, 0), '40')
  assert.equal(elementIdAtFace(merged, 1), '41')
  assert.equal(merged.indices, decoded.indices, '合并页复用同一份 buffer，不复制')
})
