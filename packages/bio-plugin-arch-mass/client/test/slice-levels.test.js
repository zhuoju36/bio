/**
 * `sliceMeshLevels` 的测试（ADR-0066 M0）。
 *
 * 钉住口径：
 *  - 层表 3 层 → 3 个逐层结果，按层序；
 *  - 采样标高 = `elevation + height × sampleRatio`，默认 0.5（层中）；
 *  - `sampleRatio` 0 = 层底、1 = 层顶（夹在 [0,1]）；
 *  - `enableLevels:false`（选项或 building 对象）→ 该建筑跳过，返回 []；
 *  - 层表非法 → []（调用方先用 `normalizeLevelTable` 校验）；
 *  - 单层切片失败 → 该项 `ok:false` 且带 reason，不丢层。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { sliceMeshLevels } from '../semantics/slice.js'
import { tieredMesh, wedgeMesh } from './mesh-fixtures.js'

/** 三级退台 3 层，层高 3000，层底 0 / 3000 / 6000。 */
function threeLevels() {
  return {
    version: 1,
    levels: [
      { id: 'L1', name: '1F', elevation: 0, height: 3000 },
      { id: 'L2', name: '2F', elevation: 3000, height: 3000 },
      { id: 'L3', name: '3F', elevation: 6000, height: 3000 },
    ],
  }
}

test('3 层 → 3 个面积：100 / 49 / 16 m²（默认层中采样）', () => {
  const mesh = tieredMesh()
  const levels = threeLevels()
  const result = sliceMeshLevels(mesh, levels)

  assert.equal(Array.isArray(result), true)
  assert.equal(result.length, 3)
  assert.deepEqual(
    result.map((item) => item.levelId),
    ['L1', 'L2', 'L3'],
  )
  assert.deepEqual(
    result.map((item) => item.sampleZ),
    [1500, 4500, 7500],
  )
  assert.deepEqual(
    result.map((item) => item.ok),
    [true, true, true],
  )

  // z=1500 → 10000² = 1e8 mm² = 100 m²
  assert.ok(Math.abs(result[0].area - 1e8) <= 1e-9 * 1e8)
  // z=4500 → 7000² = 4.9e7 mm² = 49 m²
  assert.ok(Math.abs(result[1].area - 4.9e7) <= 1e-9 * 4.9e7)
  // z=7500 → 4000² = 1.6e7 mm² = 16 m²
  assert.ok(Math.abs(result[2].area - 1.6e7) <= 1e-9 * 1.6e7)
  assert.deepEqual(
    result.map((item) => item.areaM2),
    [100, 49, 16],
  )
})

test('sampleRatio=0 取层底、sampleRatio=1 取层顶（楔形解析对照）', () => {
  const mesh = wedgeMesh()
  // 单层：层底 0、层高 6000；x_max(z) = 10000 − z。
  const levels = {
    version: 1,
    levels: [{ id: 'L1', name: '1F', elevation: 0, height: 6000 }],
  }

  const atBottom = sliceMeshLevels(mesh, levels, { sampleRatio: 0 })
  assert.equal(atBottom.length, 1)
  assert.equal(atBottom[0].sampleZ, 0)
  // z=0 → 10000 × 10000 = 1e8 mm² = 100 m²。
  assert.ok(Math.abs(atBottom[0].area - 1e8) <= 1e-6 * 1e8)
  assert.ok(Math.abs(atBottom[0].areaM2 - 100) <= 1e-6 * 100)

  const atTop = sliceMeshLevels(mesh, levels, { sampleRatio: 1 })
  assert.equal(atTop.length, 1)
  assert.equal(atTop[0].sampleZ, 6000)
  // z=6000 → 4000 × 10000 = 4e7 mm² = 40 m²。
  assert.ok(Math.abs(atTop[0].area - 4e7) <= 1e-6 * 4e7)
  assert.ok(Math.abs(atTop[0].areaM2 - 40) <= 1e-6 * 40)
})

test('sampleRatio 越界夹到 [0,1]，非法值回退 0.5', () => {
  const levels = {
    version: 1,
    levels: [{ id: 'L1', name: '1F', elevation: 0, height: 6000 }],
  }
  const below = sliceMeshLevels(wedgeMesh(), levels, { sampleRatio: -1 })
  assert.equal(below[0].sampleZ, 0)

  const above = sliceMeshLevels(wedgeMesh(), levels, { sampleRatio: 2 })
  assert.equal(above[0].sampleZ, 6000)

  const invalid = sliceMeshLevels(wedgeMesh(), levels, { sampleRatio: Number.NaN })
  assert.equal(invalid[0].sampleZ, 3000)
})

test('enableLevels:false（选项或 building）→ 跳过，返回 []', () => {
  const mesh = tieredMesh()
  const levels = threeLevels()
  assert.deepEqual(sliceMeshLevels(mesh, levels, { enableLevels: false }), [])
  assert.deepEqual(sliceMeshLevels(mesh, levels, { building: { enableLevels: false } }), [])
  // enableLevels:true 不跳过。
  assert.equal(sliceMeshLevels(mesh, levels, { enableLevels: true }).length, 3)
})

test('层表非法 → []（不抛异常；调用方先 normalizeLevelTable 提示用户）', () => {
  assert.deepEqual(sliceMeshLevels(tieredMesh(), { version: 1, levels: [] }), [])
  assert.deepEqual(sliceMeshLevels(tieredMesh(), null), [])
  assert.deepEqual(
    sliceMeshLevels(tieredMesh(), {
      version: 1,
      levels: [{ id: 'L1', name: '1F', elevation: 0, height: 0 }],
    }),
    [],
  )
})

test('层在网格上方 → 该项 area 0 且 ok:true（合法空结果）', () => {
  const levels = {
    version: 1,
    levels: [
      { id: 'L1', name: '1F', elevation: 0, height: 3000 },
      { id: 'L2', name: '10F', elevation: 20000, height: 3000 },
    ],
  }
  const result = sliceMeshLevels(wedgeMesh(), levels)
  assert.equal(result.length, 2)
  assert.equal(result[0].ok, true)
  assert.equal(result[1].ok, true)
  assert.equal(result[1].area, 0)
  assert.equal(result[1].areaM2, 0)
})

test('单层切片失败 → 该项 ok:false + reason，层不丢', () => {
  const brokenMesh = {
    positions: new Float64Array([0, 0, 0, 1, 1, Number.NaN]),
    indices: new Uint32Array(0),
  }
  const result = sliceMeshLevels(brokenMesh, threeLevels())
  assert.equal(result.length, 3)
  for (const item of result) {
    assert.equal(item.ok, false)
    assert.equal(item.area, 0)
    assert.match(item.reason, /有限数/)
  }
})
