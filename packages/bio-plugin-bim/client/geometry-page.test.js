/**
 * BIFC2 合并页纯数据变换单测：面 → 构件映射、chunk 包围盒、楼层过滤索引。
 *
 * 直接构造 typed array（不依赖服务端/three），这样"点选会不会串构件"可以在
 * Node 里被钉住；provider 只负责把这里的结果塞进 three。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { GeometryDecodeError } from './geometry-codec.js'
import {
  UNKNOWN_ELEMENT_INDEX,
  buildMergedPage,
  buildVisibleFaceMap,
  buildVisibleIndex,
  chunkBounds,
  elementIdAtFace,
  selectVisibleChunks,
} from './geometry-page.js'

function page(overrides = {}) {
  const positions = new Float32Array([
    0, 0, 0, 1, 0, 0, 0, 1, 0,
    2, 0, 0, 3, 0, 0, 2, 1, 0,
    4, 0, 0, 5, 0, 0, 4, 1, 0,
  ])
  const indices = new Uint32Array([0, 1, 2, 3, 4, 5, 6, 7, 8])
  const chunks = [
    { elementId: '40', vertexStart: 0, vertexCount: 3, indexStart: 0, indexCount: 3, color: null },
    { elementId: '41', vertexStart: 3, vertexCount: 3, indexStart: 3, indexCount: 3, color: null },
    { elementId: '40', vertexStart: 6, vertexCount: 3, indexStart: 6, indexCount: 3, color: null },
  ]
  return { format: 'BIFC2', positions, indices, chunks, ...overrides }
}

test('buildMergedPage：三角形序号 → 构件（一个构件可跨多个 chunk）', () => {
  const merged = buildMergedPage(page())
  assert.deepEqual(merged.elementIds, ['40', '41'])
  assert.deepEqual(Array.from(merged.faceElement), [0, 1, 0])
  assert.equal(elementIdAtFace(merged, 0), '40')
  assert.equal(elementIdAtFace(merged, 1), '41')
  assert.equal(elementIdAtFace(merged, 2), '40', '同一构件的第二段应映射回 40')
  assert.equal(elementIdAtFace(merged, 3), null, '越界面号返回 null')
  assert.equal(elementIdAtFace(merged, -1), null)
  assert.equal(elementIdAtFace(merged, 1.5), null)
})

test('buildMergedPage：没有被 chunk 覆盖的面标为未知', () => {
  const onlyFirst = page({
    chunks: [{ elementId: '40', vertexStart: 0, vertexCount: 3, indexStart: 0, indexCount: 3 }],
  })
  const merged = buildMergedPage(onlyFirst)
  assert.equal(merged.faceElement[0], 0)
  assert.equal(merged.faceElement[1], UNKNOWN_ELEMENT_INDEX)
  assert.equal(elementIdAtFace(merged, 1), null)
})

test('buildMergedPage：索引区间不在三角形边界 / 长度不是 3 的倍数都拒绝', () => {
  assert.throws(
    () => buildMergedPage(page({
      chunks: [{ elementId: '40', vertexStart: 0, vertexCount: 3, indexStart: 1, indexCount: 3 }],
    })),
    (error) => error instanceof GeometryDecodeError && /三角形边界/.test(error.message),
  )
  assert.throws(
    () => buildMergedPage(page({ indices: new Uint32Array([0, 1, 2, 3]) })),
    (error) => error instanceof GeometryDecodeError && /3 的倍数/.test(error.message),
  )
  assert.throws(
    () => buildMergedPage({ format: 'BIFC1', positions: new Float32Array(3), indices: new Uint32Array(3), chunks: [] }),
    (error) => error instanceof GeometryDecodeError && /BIFC2/.test(error.message),
  )
})

test('chunkBounds：只算该 chunk 的顶点区间（高亮/缩放到全部用）', () => {
  const merged = buildMergedPage(page())
  assert.deepEqual(chunkBounds(merged.positions, 0, 3), {
    min: [0, 0, 0],
    max: [1, 1, 0],
  })
  assert.deepEqual(chunkBounds(merged.positions, 3, 3), {
    min: [2, 0, 0],
    max: [3, 1, 0],
  })
  assert.equal(chunkBounds(merged.positions, 99, 3), null)
})

test('楼层过滤：可见 chunk 选择 + 索引/面号同步收缩', () => {
  const merged = buildMergedPage(page())
  // 只显示 41 所在楼层：第 2 段（face 1）可见，40 的两段隐藏。
  const visible = selectVisibleChunks(merged.ranges, (elementId) => elementId === '41')
  assert.equal(visible.any, true)
  assert.equal(visible.all, false)
  assert.equal(visible.visible.length, 1)

  const filteredIndex = buildVisibleIndex(merged.indices, visible.visible)
  assert.deepEqual(Array.from(filteredIndex), [3, 4, 5])
  const filteredFaces = buildVisibleFaceMap(merged.faceElement, visible.visible)
  assert.deepEqual(Array.from(filteredFaces), [1])
  assert.equal(elementIdAtFace({ faceElement: filteredFaces, elementIds: merged.elementIds }, 0), '41')

  // 全部可见时不拷索引（provider 直接复用原始 index）。
  const all = selectVisibleChunks(merged.ranges, () => true)
  assert.equal(all.all, true)
  assert.equal(all.any, true)
  // 全部隐藏。
  const none = selectVisibleChunks(merged.ranges, () => false)
  assert.equal(none.none, true)
  assert.equal(none.any, false)
})
