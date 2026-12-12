/**
 * `slice.js` 的解析对照测试（ADR-0066 M0）。
 *
 * 每个用例的期望面积都在注释里写出几何推导；然后与内核结果对照。
 * 单位：输入 mm，面积 mm²；`areaM2 = area / 1e6`。
 *
 * 口径约定（失败/空结果）：
 * - 空网格、平面与网格无交集 → `{ ok:true, area:0 }`（合法空结果）；
 * - 开链 → `{ ok:false, reason:'切片未形成闭合环', openChainCount }`（不猜）；
 * - 非法坐标/索引 → `{ ok:false, reason }`。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  OPEN_CHAIN_REASON,
  meshSliceRange,
  sliceMeshAtZ,
} from '../semantics/slice.js'
import {
  boxMesh,
  frameMesh,
  pyramidMesh,
  rotateMeshZ,
  steppedMesh,
  wedgeMesh,
} from './mesh-fixtures.js'

/** 相对误差断言（默认 1e-9；楔形/旋转按题目口径放宽到 1e-6）。 */
function assertClose(actual, expected, relative = 1e-9, label = '') {
  const tolerance = Math.abs(expected) * relative
  const difference = Math.abs(actual - expected)
  assert.ok(
    difference <= tolerance,
    `${label} 实测 ${actual}，理论 ${expected}，差 ${difference} > 容差 ${tolerance}`,
  )
}

test('立方体 10000×10000×6000 在 z=3000：截面 10000² = 1e8 mm² = 100 m²', () => {
  const mesh = boxMesh()
  const result = sliceMeshAtZ(mesh, 3000)
  assert.equal(result.ok, true)
  // 每个侧面被剖分成 2 个三角形，各产出一条线段 → 4 面 × 2 = 8 条；
  // 侧面对角线在切片平面上的交点成为轮廓上的共线点（仍是一个闭环）。
  assert.equal(result.segments, 8)
  assert.equal(result.loops.length, 1)
  assert.equal(result.outerLoopCount, 1)
  assert.equal(result.holeCount, 0)
  assert.equal(result.loops[0].length, 8)
  assertClose(result.area, 1e8)
  assertClose(result.areaM2, 100)
  assert.equal(result.warnings, undefined)
})

test('阶梯体：z=1500 → 100 m²，z=4500 → 25 m²', () => {
  const mesh = steppedMesh()

  // 下部 10000×10000，z=1500 落在 [0,3000)：10000 × 10000 = 1e8 mm²。
  const lower = sliceMeshAtZ(mesh, 1500)
  assert.equal(lower.ok, true)
  assertClose(lower.area, 1e8, 1e-9, 'z=1500')

  // 上部 5000×5000，z=4500 落在 [3000,6000)：5000 × 5000 = 2.5e7 mm²。
  const upper = sliceMeshAtZ(mesh, 4500)
  assert.equal(upper.ok, true)
  assertClose(upper.area, 2.5e7, 1e-9, 'z=4500')
  assertClose(upper.areaM2, 25, 1e-9, 'z=4500 areaM2')
})

test('斜切顶楔形：x_max(z)=10000−z，面积 = (10000−z)×10000', () => {
  const mesh = wedgeMesh()

  // z=1500 → (10000−1500) × 10000 = 8.5e7 mm² = 85 m²。
  const at1500 = sliceMeshAtZ(mesh, 1500)
  assert.equal(at1500.ok, true)
  assert.equal(at1500.loops.length, 1)
  assertClose(at1500.area, 8.5e7, 1e-6, 'z=1500')

  // z=3000 → 7000 × 10000 = 7e7 mm² = 70 m²。
  const at3000 = sliceMeshAtZ(mesh, 3000)
  assert.equal(at3000.ok, true)
  assertClose(at3000.area, 7e7, 1e-6, 'z=3000')
  assertClose(at3000.areaM2, 70, 1e-6, 'z=3000 areaM2')
})

test('绕 Z 旋转 45° 的立方体：截面面积与未旋转一致（100 m²）', () => {
  const rotated = rotateMeshZ(boxMesh(), Math.PI / 4)
  const result = sliceMeshAtZ(rotated, 3000)
  assert.equal(result.ok, true)
  assert.equal(result.loops.length, 1)
  // 刚体旋转不改变面积：仍是 1e8 mm²；只有 double 舍入误差。
  assertClose(result.area, 1e8, 1e-9, '旋转 45°')
  assertClose(result.areaM2, 100, 1e-9)
})

test('带洞方筒：外环 1e8 − 洞 1.6e7 = 8.4e7 mm² = 84 m²', () => {
  const mesh = frameMesh()
  const result = sliceMeshAtZ(mesh, 3000)
  assert.equal(result.ok, true)
  // 4 面外墙 × 2 + 4 面内墙 × 2 = 16 条线段；两个闭环。
  assert.equal(result.segments, 16)
  assert.equal(result.loops.length, 2)
  assert.equal(result.outerLoopCount, 1)
  assert.equal(result.holeCount, 1)
  // 洞 = 4000 × 4000 = 1.6e7 mm²。
  assertClose(result.area, 1e8 - 1.6e7)
  assertClose(result.areaM2, 84)

  // 环方向：外环 CCW（有符号面积 > 0），洞 CW（< 0）。
  const loopAreas = result.loops.map((loop) => {
    let twice = 0
    for (let i = 0; i < loop.length; i += 1) {
      const current = loop[i]
      const next = loop[(i + 1) % loop.length]
      twice += current[0] * next[1] - next[0] * current[1]
    }
    return twice / 2
  })
  assertClose(loopAreas[0], 1e8)
  assertClose(loopAreas[1], -1.6e7)
})

test('顶点正好在切片平面：立方体 z=0 / z=6000 都给 100 m²', () => {
  const mesh = boxMesh()

  // z=0：底面 2 个共面三角形被跳过，截面的 4 条边由 4 个侧面在平面内的底边闭合。
  const atBottom = sliceMeshAtZ(mesh, 0)
  assert.equal(atBottom.ok, true)
  assertClose(atBottom.area, 1e8, 1e-9, 'z=0')
  assert.ok(atBottom.warnings.some((warning) => warning.includes('共面')))

  // z=6000：同理，顶面共面跳过，由侧面顶边闭合。
  const atTop = sliceMeshAtZ(mesh, 6000)
  assert.equal(atTop.ok, true)
  assertClose(atTop.area, 1e8, 1e-9, 'z=6000')
})

test('顶点正好在切片平面（单点相切）：四棱锥顶点 z=6000 → 面积 0', () => {
  const mesh = pyramidMesh()

  // z=3000：底面 10000² 到顶点 6000 线性收分，边长 = 10000 × (6000−3000)/6000 = 5000；
  // 方形面积 5000² = 2.5e7 mm² = 25 m²。
  const mid = sliceMeshAtZ(mesh, 3000)
  assert.equal(mid.ok, true)
  assertClose(mid.area, 2.5e7, 1e-9, 'z=3000')

  // z=6000：平面只碰到顶点，没有线段 → 合法空结果。
  const apex = sliceMeshAtZ(mesh, 6000)
  assert.equal(apex.ok, true)
  assert.equal(apex.area, 0)
  assert.equal(apex.segments, 0)
  assert.deepEqual(apex.loops, [])
})

test('空网格 / 无交集：ok:true 且 area 0（明确选择"合法空结果"）', () => {
  const emptyTyped = sliceMeshAtZ({ positions: new Float64Array(0), indices: new Uint32Array(0) }, 1000)
  assert.equal(emptyTyped.ok, true)
  assert.equal(emptyTyped.area, 0)
  assert.equal(emptyTyped.areaM2, 0)
  assert.deepEqual(emptyTyped.loops, [])

  const emptyArray = sliceMeshAtZ({ positions: [], indices: [] }, 1000)
  assert.equal(emptyArray.ok, true)
  assert.equal(emptyArray.area, 0)

  // 立方体顶面之上 z=10000：平面与网格无交集。
  const above = sliceMeshAtZ(boxMesh(), 10000)
  assert.equal(above.ok, true)
  assert.equal(above.area, 0)
  assert.equal(above.segments, 0)
})

test('开链不猜：单个三角形被切开 → ok:false + openChainCount', () => {
  const triangle = {
    positions: new Float64Array([0, 0, 0, 10000, 0, 6000, 0, 10000, 6000]),
    indices: new Uint32Array([0, 1, 2]),
  }
  // z=3000 与两条边相交：线段 (5000,0)–(0,5000)，不闭合。
  const result = sliceMeshAtZ(triangle, 3000)
  assert.equal(result.ok, false)
  assert.equal(result.reason, OPEN_CHAIN_REASON)
  assert.equal(result.openChainCount, 1)
  assert.equal(result.segments, 1)
})

test('退化三角形跳过并记 warning，不崩溃', () => {
  // 后两个顶点重合 → 法向为 0，面积 ≈ 0。
  const mesh = {
    positions: new Float64Array([0, 0, 0, 10000, 0, 6000, 10000, 0, 6000]),
    indices: new Uint32Array([0, 1, 2]),
  }
  const result = sliceMeshAtZ(mesh, 3000)
  assert.equal(result.ok, true)
  assert.equal(result.area, 0)
  assert.ok(result.warnings.some((warning) => warning.includes('退化')))
})

test('非法输入：坏 mesh / 坏 z / 索引越界 → ok:false + reason', () => {
  assert.equal(sliceMeshAtZ(null, 0).ok, false)
  assert.equal(sliceMeshAtZ({}, 0).ok, false)
  assert.equal(sliceMeshAtZ({ positions: [0, 0, 0, 1], indices: [] }, 0).ok, false)
  assert.equal(
    sliceMeshAtZ({ positions: [0, 0, 0, 1, 1, Number.NaN], indices: [] }, 0).ok,
    false,
  )
  assert.equal(
    sliceMeshAtZ(
      { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 3] },
      0,
    ).ok,
    false,
  )
  assert.equal(sliceMeshAtZ(boxMesh(), Number.NaN).ok, false)
})

test('网格 Z 范围：有效给 {minZ,maxZ}，空/非法给 null', () => {
  assert.deepEqual(meshSliceRange(boxMesh()), { minZ: 0, maxZ: 6000 })
  assert.deepEqual(meshSliceRange(steppedMesh()), { minZ: 0, maxZ: 6000 })
  assert.equal(meshSliceRange({ positions: new Float64Array(0), indices: new Uint32Array(0) }), null)
  assert.equal(meshSliceRange(null), null)
  assert.equal(meshSliceRange({ positions: [0, 0] }), null)
  assert.equal(
    meshSliceRange({ positions: [0, 0, Number.NaN], indices: [] }),
    null,
  )
})

test('Float32Array 输入与自定义容差同样可用', () => {
  const double = boxMesh()
  const mesh = {
    positions: new Float32Array(double.positions),
    indices: new Uint32Array(double.indices),
  }
  const result = sliceMeshAtZ(mesh, 3000, { tolerance: 1 })
  assert.equal(result.ok, true)
  assertClose(result.area, 1e8, 1e-9, 'Float32 + tolerance=1')
})
