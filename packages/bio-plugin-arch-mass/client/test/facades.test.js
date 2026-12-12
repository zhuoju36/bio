/**
 * 立面面积（`semantics/facades.js`，ADR-0066 M2）的解析测试。
 *
 * 口径钉死：**法向与朝向夹角 < 45° 的三角形面积之和**，按立面高度区间
 * `[from, to]`（mm，闭区间）裁剪；无匹配 → 面积 0 + warning，不猜。
 *
 * 用 12 m × 8 m × 6 m 的长方体区分朝向：
 *  - 南/北（±Y 法向）：12 × 6 = **72 m²**
 *  - 东/西（±X 法向）：8 × 6 = **48 m²**
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { computeFacadeAreas } from '../semantics/facades.js'
import { boxMesh } from './mesh-fixtures.js'

/** 12 m × 8 m × 6 m 长方体（底面 z=0，mm）。 */
function box12x8x6() {
  return boxMesh({ x0: 0, y0: 0, z0: 0, x1: 12000, y1: 8000, z1: 6000 })
}

test('立方体南/北立面：按法向分类 12×6=72 m²，wwr 0.4 → 窗面积 28.8 m²', () => {
  const mesh = box12x8x6()
  const result = computeFacadeAreas(mesh, [
    { orientation: 'S', from: 0, to: 6000, wwr: 0.4 },
    { orientation: 'N', from: 0, to: 6000, wwr: 0.4 },
  ])
  assert.equal(result.ok, true)
  assert.equal(result.facades.length, 2)
  for (const facade of result.facades) {
    assert.equal(facade.source, 'mesh')
    assert.equal(facade.matchedTriangles, 2, '每个立面 2 个三角形')
    assert.ok(Math.abs(facade.areaM2 - 72) < 1e-9, `${facade.orientation} 面积应为 72`)
    assert.ok(Math.abs(facade.windowAreaM2 - 28.8) < 1e-9)
  }
  assert.ok(Math.abs(result.totalAreaM2 - 144) < 1e-9)
  assert.ok(Math.abs(result.totalWindowAreaM2 - 57.6) < 1e-9)
})

test('10×10×6 立方体南/北立面：每面 10×6=60 m²，wwr 0.4 → 窗面积 24 m²', () => {
  const result = computeFacadeAreas(boxMesh(), [
    { orientation: 'S', from: 0, to: 6000, wwr: 0.4 },
    { orientation: 'N', from: 0, to: 6000, wwr: 0.4 },
  ])
  assert.equal(result.ok, true)
  for (const facade of result.facades) {
    assert.ok(Math.abs(facade.areaM2 - 60) < 1e-9, `${facade.orientation} 面积应为 60`)
    assert.ok(Math.abs(facade.windowAreaM2 - 24) < 1e-9)
  }
  assert.ok(Math.abs(result.totalWindowAreaM2 - 48) < 1e-9)
})

test('东/西立面按法向分类是 8×6=48 m²，不与南/北混同', () => {
  const result = computeFacadeAreas(box12x8x6(), [
    { orientation: 'E', from: 0, to: 6000, wwr: 0.5 },
    { orientation: 'W', from: 0, to: 6000, wwr: 0.5 },
  ])
  assert.equal(result.ok, true)
  for (const facade of result.facades) {
    assert.ok(Math.abs(facade.areaM2 - 48) < 1e-9, `${facade.orientation} 面积应为 48`)
    assert.ok(Math.abs(facade.windowAreaM2 - 24) < 1e-9)
  }
})

test('分段 from/to 裁剪：上下相邻两段面积之和 = 整面（不重复、不遗漏）', () => {
  const mesh = box12x8x6()
  const lower = computeFacadeAreas(mesh, [{ orientation: 'S', from: 0, to: 3000, wwr: 0.4 }])
  const upper = computeFacadeAreas(mesh, [{ orientation: 'S', from: 3000, to: 6000, wwr: 0.4 }])
  assert.equal(lower.ok, true)
  assert.equal(upper.ok, true)
  assert.ok(Math.abs(lower.facades[0].areaM2 - 36) < 1e-9, '下半段 12×3=36')
  assert.ok(Math.abs(upper.facades[0].areaM2 - 36) < 1e-9, '上半段 12×3=36')
  assert.ok(
    Math.abs(lower.facades[0].areaM2 + upper.facades[0].areaM2 - 72) < 1e-9,
    '两段之和等于整面',
  )

  // 只取中间 2 m：12 × 2 = 24 m²（两侧都被裁掉）。
  const middle = computeFacadeAreas(mesh, [{ orientation: 'S', from: 2000, to: 4000, wwr: 0.5 }])
  assert.equal(middle.ok, true)
  assert.ok(Math.abs(middle.facades[0].areaM2 - 24) < 1e-9)
  assert.ok(Math.abs(middle.facades[0].windowAreaM2 - 12) < 1e-9)
})

test('无匹配三角形：面积 0 + warning，不拿包围盒补值', () => {
  const mesh = box12x8x6()
  // 高度区间完全在体块之上：没有三角形通过 z 区间。
  const above = computeFacadeAreas(mesh, [{ orientation: 'S', from: 7000, to: 9000, wwr: 0.4 }])
  assert.equal(above.ok, true)
  assert.equal(above.facades[0].areaM2, 0)
  assert.equal(above.facades[0].windowAreaM2, 0)
  assert.equal(above.facades[0].matchedTriangles, 0)
  assert.ok(above.warnings.some((warning) => /没有匹配的三角形/.test(warning)))

  // 只有一堵朝 −Y（南）的墙：朝北立面没有匹配。
  const oneWall = {
    positions: new Float64Array([0, 0, 0, 10000, 0, 0, 10000, 0, 6000, 0, 0, 6000]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  }
  const noNorth = computeFacadeAreas(oneWall, [{ orientation: 'N', from: 0, to: 6000, wwr: 0.4 }])
  assert.equal(noNorth.ok, true)
  assert.equal(noNorth.facades[0].areaM2, 0)
  assert.ok(noNorth.warnings.some((warning) => /没有匹配的三角形/.test(warning)))
})

test('人工面积 area（m²）优先于网格计算，并标 source: manual', () => {
  const result = computeFacadeAreas(box12x8x6(), [
    { orientation: 'S', from: 0, to: 6000, wwr: 0.4, area: 80 },
  ])
  assert.equal(result.ok, true)
  assert.equal(result.facades[0].source, 'manual')
  assert.equal(result.facades[0].areaM2, 80)
  assert.ok(Math.abs(result.facades[0].windowAreaM2 - 32) < 1e-9)
})

test('空分段是合法空结果；坏输入给 {ok:false,reason} 且不抛', () => {
  const empty = computeFacadeAreas(box12x8x6(), [])
  assert.equal(empty.ok, true)
  assert.deepEqual(empty.facades, [])
  assert.equal(empty.totalAreaM2, 0)

  assert.equal(computeFacadeAreas(box12x8x6(), 'nope').ok, false)
  assert.equal(
    computeFacadeAreas(box12x8x6(), [{ orientation: 'X', from: 0, to: 6000, wwr: 0.4 }]).ok,
    false,
  )
  assert.equal(
    computeFacadeAreas(box12x8x6(), [{ orientation: 'S', from: 3000, to: 3000, wwr: 0.4 }]).ok,
    false,
  )
  assert.equal(
    computeFacadeAreas(box12x8x6(), [{ orientation: 'S', from: 0, to: 6000, wwr: 2 }]).ok,
    false,
  )
  // 索引越界：语义层统一拒绝（readMeshData），不是"面积 0"。
  const badMesh = computeFacadeAreas(
    { positions: new Float64Array([0, 0, 0]), indices: new Uint32Array([0, 1, 2]) },
    [{ orientation: 'S', from: 0, to: 3000, wwr: 0.4 }],
  )
  assert.equal(badMesh.ok, false)
})
