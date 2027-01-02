/**
 * 采样点选取（`client/analysis/sampling.js`）的语义测试（M2）。
 *
 * 钉住四件事：
 *  1. 同一 body 内**坐标重复**的顶点只留一个（three 的硬边拆分/法线拆分
 *     会造成大量重复；不去重会让"2 万采样点"里一半是同一个点）；
 *  2. 超过 `maxSamples` 时按**均匀跨步**降采样，结果确定、可复现；
 *  3. 法线只在**所有**参与采样的 body 都带且长度一致时保留，否则为 null；
 *  4. 水平网格模式（M3 预留）按高度/范围/间距生成点阵，并拒绝超上限。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFAULT_MAX_SAMPLES,
  MAX_GRID_SAMPLES,
  horizontalGridSamples,
  vertexSamples,
} from '@building-in-one/bio-solar'

/** 一个正方形 body：4 个唯一顶点，但 positions 里重复了一次（8 个条目）。 */
function duplicatedQuad(bodyId = 'quad') {
  return {
    bodyId,
    positions: new Float32Array([
      0, 0, 0,
      1, 0, 0,
      1, 1, 0,
      0, 1, 0,
      0, 0, 0,
      1, 1, 0,
    ]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  }
}

test('顶点去重：同一 body 内重复坐标只留一个，顺序稳定', () => {
  const samples = vertexSamples([duplicatedQuad()])
  assert.equal(samples.source, 'vertex')
  assert.equal(samples.uniqueVertexCount, 4)
  assert.equal(samples.count, 4)
  assert.deepEqual(Array.from(samples.positions), [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0])
  assert.equal(samples.stride, 1)
  assert.equal(samples.truncated, false)
  assert.deepEqual(samples.bodyIds, ['quad'])
  assert.deepEqual(Array.from(samples.bodyOfSample), [0, 0, 0, 0])
})

test('超过 maxSamples 按均匀跨步降采样（确定、可复现、≤ 上限）', () => {
  const positions = new Float32Array(30)
  for (let index = 0; index < 10; index += 1) {
    positions[index * 3] = index
    positions[index * 3 + 1] = 0
    positions[index * 3 + 2] = 0
  }
  const mesh = { bodyId: 'line', positions, indices: new Uint32Array() }
  const samples = vertexSamples([mesh], { maxSamples: 3 })
  assert.equal(samples.uniqueVertexCount, 10)
  assert.equal(samples.stride, 4) // ceil(10 / 3) = 4
  assert.equal(samples.count, 3)
  assert.equal(samples.truncated, true)
  // 取扁平序列 0, 4, 8 → x = 0, 4, 8。
  assert.deepEqual(Array.from(samples.positions).filter((_, i) => i % 3 === 0), [0, 4, 8])
  // 同一份输入永远同一组点（报告可复现）。
  const again = vertexSamples([mesh], { maxSamples: 3 })
  assert.deepEqual(Array.from(samples.positions), Array.from(again.positions))
  // 不超上限时不降采样。
  const full = vertexSamples([mesh], { maxSamples: 10 })
  assert.equal(full.count, 10)
  assert.equal(full.truncated, false)
  assert.equal(DEFAULT_MAX_SAMPLES, 20000)
})

test('法线：全量可用才保留；任一 body 缺法线 → null', () => {
  const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1])
  const withNormals = { ...duplicatedQuad('a'), normals }
  const withoutNormals = duplicatedQuad('b')
  const all = vertexSamples([withNormals])
  assert.ok(all.normals instanceof Float32Array)
  assert.equal(all.normals.length, 12)
  assert.deepEqual(Array.from(all.normals.slice(0, 3)), [0, 0, 1])

  const mixed = vertexSamples([withNormals, withoutNormals])
  assert.equal(mixed.normals, null)
  assert.equal(mixed.count, 8)
})

test('坐标非有限跳过；空快照 → 0 采样点（不抛错）', () => {
  const bad = {
    bodyId: 'bad',
    positions: new Float32Array([0, 0, 0, Number.NaN, 1, 2, 3, 3, 3]),
    indices: new Uint32Array(),
  }
  const samples = vertexSamples([bad])
  assert.equal(samples.count, 2)
  assert.deepEqual(Array.from(samples.positions), [0, 0, 0, 3, 3, 3])

  const empty = vertexSamples([])
  assert.equal(empty.count, 0)
  assert.equal(empty.positions.length, 0)
  assert.equal(empty.normals, null)
  assert.deepEqual(empty.bodyIds, [])

  const missing = vertexSamples([{ bodyId: 'no-positions' }])
  assert.equal(missing.count, 0)
})

test('maxSamples 非法抛 RangeError', () => {
  assert.throws(() => vertexSamples([duplicatedQuad()], { maxSamples: 0 }), /maxSamples/)
  assert.throws(() => vertexSamples([duplicatedQuad()], { maxSamples: 1.5 }), /maxSamples/)
})

test('水平网格模式：含两端、法线朝上、间距均匀', () => {
  const grid = horizontalGridSamples({
    height: 12.5,
    minX: -1,
    maxX: 1,
    minY: 0,
    maxY: 2,
    spacing: 1,
  })
  assert.equal(grid.source, 'grid')
  assert.equal(grid.count, 3 * 3)
  assert.equal(grid.positions.length, 9 * 3)
  assert.deepEqual(grid.bodyIds, ['grid'])
  // 第一行第一个点与最后一个点。
  assert.deepEqual(Array.from(grid.positions.slice(0, 3)), [-1, 0, 12.5])
  assert.deepEqual(Array.from(grid.positions.slice(-3)), [1, 2, 12.5])
  // 全部法线朝上。
  for (let index = 0; index < grid.count; index += 1) {
    assert.deepEqual(Array.from(grid.normals.slice(index * 3, index * 3 + 3)), [0, 0, 1])
  }
  assert.equal(grid.stride, 1)
  assert.equal(grid.truncated, false)
})

test('水平网格模式：非法范围/间距/超上限都抛可读错误', () => {
  assert.throws(
    () => horizontalGridSamples({ height: 0, minX: 0, maxX: 1, minY: 0, maxY: 1, spacing: 0 }),
    /spacing/,
  )
  assert.throws(
    () => horizontalGridSamples({ height: 0, minX: 2, maxX: 1, minY: 0, maxY: 1, spacing: 1 }),
    /maxX/,
  )
  assert.throws(
    () =>
      horizontalGridSamples({
        height: 0,
        minX: 0,
        maxX: 1_000_000,
        minY: 0,
        maxY: 1_000_000,
        spacing: 1,
      }),
    /上限/,
  )
  assert.ok(MAX_GRID_SAMPLES >= 1000)
})
