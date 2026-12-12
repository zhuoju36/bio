/**
 * 体形系数（`semantics/shape.js`，ADR-0066 M2）的解析测试。
 *
 * 口径：`体形系数 = 外表面积 / 体积（1/m）`；外表面积 = Σ 三角形面积；
 * 体积用散度定理，**先做半边拓扑闭合检查**（只靠"体积 > 0"不够：漏掉 z=0
 * 底面的开盒体积公式仍给出正确体积）。
 *
 * 解析值：
 *  - 10×10×6 长方体：外表面积 2(ab+bc+ca) = 2(100+60+60) = **440 m²**，
 *    体积 600 m³ → 系数 440/600 = **0.7333…**
 *  - 10×10×3 板：外表面积 2(100+30+30) = **320 m²**，体积 300 m³ →
 *    系数 320/300 = **1.0666…**
 *
 * （任务书里"10×10×6 立方体表面 600 m²"是笔误：600 是 10³ 立方体的表面积，
 * 10×10×6 的长方体是 440 m²。）
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  meshSurfaceArea,
  meshVolume,
  shapeCoefficient,
} from '../semantics/shape.js'
import { boxMesh } from './mesh-fixtures.js'

/** 去掉最后 2 个三角形（一个面），得到开网格。 */
function openBox() {
  const box = boxMesh({ x0: 0, y0: 0, z0: 0, x1: 10000, y1: 10000, z1: 6000 })
  return {
    positions: box.positions,
    indices: box.indices.subarray(0, box.indices.length - 6),
  }
}

/** 反向绕序（闭合但体积为负）。 */
function reversedBox() {
  const box = boxMesh({ x0: 0, y0: 0, z0: 0, x1: 10000, y1: 10000, z1: 6000 })
  const indices = new Uint32Array(box.indices.length)
  for (let index = 0; index < box.indices.length; index += 3) {
    indices[index] = box.indices[index]
    indices[index + 1] = box.indices[index + 2]
    indices[index + 2] = box.indices[index + 1]
  }
  return { positions: box.positions, indices }
}

test('10×10×6 长方体：外表面积 440 m²、体积 600 m³、系数 440/600', () => {
  const mesh = boxMesh({ x0: 0, y0: 0, z0: 0, x1: 10000, y1: 10000, z1: 6000 })
  const surface = meshSurfaceArea(mesh)
  assert.equal(surface.ok, true)
  assert.ok(Math.abs(surface.areaM2 - 440) < 1e-9)

  const volume = meshVolume(mesh)
  assert.equal(volume.ok, true)
  assert.equal(volume.closed, true)
  assert.ok(Math.abs(volume.volumeM3 - 600) < 1e-9)

  const shape = shapeCoefficient(mesh)
  assert.equal(shape.ok, true)
  assert.ok(Math.abs(shape.surfaceAreaM2 - 440) < 1e-9)
  assert.ok(Math.abs(shape.volumeM3 - 600) < 1e-9)
  assert.ok(Math.abs(shape.coefficient - 440 / 600) < 1e-9)
  assert.deepEqual(shape.units, { surfaceArea: 'm2', volume: 'm3', coefficient: '1/m' })
})

test('10×10×3 板：外表面积 320 m²、体积 300 m³、系数 320/300 = 1.0667', () => {
  const mesh = boxMesh({ x0: 0, y0: 0, z0: 0, x1: 10000, y1: 10000, z1: 3000 })
  const shape = shapeCoefficient(mesh)
  assert.equal(shape.ok, true)
  assert.ok(Math.abs(shape.surfaceAreaM2 - 320) < 1e-9)
  assert.ok(Math.abs(shape.volumeM3 - 300) < 1e-9)
  assert.ok(Math.abs(shape.coefficient - 320 / 300) < 1e-9)
})

test('开网格（漏一个面）：体形系数明确失败；外表面积仍可算', () => {
  const mesh = openBox()
  const surface = meshSurfaceArea(mesh)
  assert.equal(surface.ok, true)
  assert.ok(surface.areaM2 > 0)

  const volume = meshVolume(mesh)
  assert.equal(volume.ok, false)
  assert.equal(volume.closed, false)
  assert.match(volume.reason, /未闭合/)
  assert.ok(volume.openEdgeCount > 0, `应报开放边；实际 ${JSON.stringify(volume)}`)

  const shape = shapeCoefficient(mesh)
  assert.equal(shape.ok, false)
  assert.match(shape.reason, /未闭合/)
})

test('闭合但绕序整体反向：体积为负 → 失败，不返回负数', () => {
  const mesh = reversedBox()
  const volume = meshVolume(mesh)
  assert.equal(volume.ok, false)
  assert.match(volume.reason, /体积/)
  const shape = shapeCoefficient(mesh)
  assert.equal(shape.ok, false)
  assert.equal(shape.coefficient, undefined, '失败时不返回系数')
})

test('非有限坐标 / 索引越界 / 三角形不足 → 可读失败，不抛', () => {
  const nan = {
    positions: new Float64Array([0, 0, 0, Number.NaN, 0, 0, 1000, 1000, 0]),
    indices: new Uint32Array([0, 1, 2]),
  }
  assert.equal(meshSurfaceArea(nan).ok, false)
  assert.equal(shapeCoefficient(nan).ok, false)

  const outOfRange = {
    positions: new Float64Array([0, 0, 0, 1000, 0, 0, 1000, 1000, 0]),
    indices: new Uint32Array([0, 1, 9]),
  }
  assert.equal(meshVolume(outOfRange).ok, false)

  const tooFew = {
    positions: new Float64Array([0, 0, 0, 1000, 0, 0, 1000, 1000, 0]),
    indices: new Uint32Array([0, 1, 2]),
  }
  assert.equal(meshVolume(tooFew).ok, false)
  assert.match(meshVolume(tooFew).reason, /不构成闭合体块/)
})

test('顶点重复但坐标相同（未焊接）：按坐标焊接后仍判闭合', () => {
  // 把立方体的每个面拆成独立顶点（24 个顶点）——坐标焊接后应识别为闭合。
  const box = boxMesh({ x0: 0, y0: 0, z0: 0, x1: 10000, y1: 10000, z1: 6000 })
  const positions = []
  const indices = []
  for (let triangle = 0; triangle < box.indices.length; triangle += 3) {
    const base = positions.length / 3
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = box.indices[triangle + corner] * 3
      positions.push(box.positions[vertex], box.positions[vertex + 1], box.positions[vertex + 2])
    }
    indices.push(base, base + 1, base + 2)
  }
  const split = {
    positions: new Float64Array(positions),
    indices: new Uint32Array(indices),
  }
  const shape = shapeCoefficient(split)
  assert.equal(shape.ok, true)
  assert.ok(Math.abs(shape.coefficient - 440 / 600) < 1e-9)
})
