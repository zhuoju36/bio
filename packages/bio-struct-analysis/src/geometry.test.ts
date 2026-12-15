import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  IVW_ZERO_TOLERANCE,
  ORTHOGONALITY_TOLERANCE,
  PRINCIPAL_ANGLE_TOLERANCE,
  RECT_SHEAR_FACTOR,
  SAP_VERTICAL_RATIO_TOLERANCE,
  areaAxes,
  frameAxes,
  projectPrincipalMoments,
  projectShearAreas,
  sectionAxesProblem,
  transformInertiaTensor,
} from './geometry.ts'
import type { Vector3 } from './geometry.ts'

function assertCloseVec(actual: Vector3, expected: Vector3, tol: number, label: string): void {
  for (let i = 0; i < 3; i += 1) {
    assert.ok(
      Math.abs(actual[i]! - expected[i]!) <= tol,
      `${label}[${i}]: 实际 ${actual[i]} vs 期望 ${expected[i]}`,
    )
  }
}

/* ─────────────────────────── frameAxes ─────────────────────────── */

test('frameAxes：SAP2000 (u, v, w) 典型方向符合右手定则', () => {
  const bx = frameAxes([0, 0, 0], [5, 0, 0])
  assertCloseVec(bx.u, [1, 0, 0], 1e-15, '水平+X u')
  assertCloseVec(bx.v, [0, 0, 1], 1e-15, '水平+X v (+Z)')
  assertCloseVec(bx.w, [0, -1, 0], 1e-15, '水平+X w (-Y)')

  const by = frameAxes([0, 0, 0], [0, 5, 0])
  assertCloseVec(by.u, [0, 1, 0], 1e-15, '水平+Y u')
  assertCloseVec(by.v, [0, 0, 1], 1e-15, '水平+Y v (+Z)')
  assertCloseVec(by.w, [1, 0, 0], 1e-15, '水平+Y w (+X)')

  const colUp = frameAxes([0, 0, 0], [0, 0, 4])
  assertCloseVec(colUp.u, [0, 0, 1], 1e-15, '竖柱+Z u')
  assertCloseVec(colUp.v, [1, 0, 0], 1e-15, '竖柱+Z v (+X)')
  assertCloseVec(colUp.w, [0, 1, 0], 1e-15, '竖柱+Z w (+Y)')

  const colDown = frameAxes([0, 0, 4], [0, 0, 0])
  assertCloseVec(colDown.u, [0, 0, -1], 1e-15, '竖柱-Z u')
  assertCloseVec(colDown.v, [1, 0, 0], 1e-15, '竖柱-Z v (+X)')
  assertCloseVec(colDown.w, [0, -1, 0], 1e-15, '竖柱-Z w (-Y)')

  const inclined = frameAxes([0, 0, 0], [3, 0, 4])
  assertCloseVec(inclined.u, [0.6, 0, 0.8], 1e-15, '斜杆 u')
  assertCloseVec(inclined.v, [-0.8, 0, 0.6], 1e-15, '斜杆 v')
  assertCloseVec(inclined.w, [0, -1, 0], 1e-15, '斜杆 w')
})

test('frameAxes：SAP_VERTICAL_RATIO_TOLERANCE 两侧与 beta 旋转', () => {
  const above = frameAxes([0, 0, 0], [1e-9, 0, 10])
  assert.ok(Math.abs(above.w[1] + 1) < 1e-9, '非竖直分支 w 近似 -Y')

  const below = frameAxes([0, 0, 0], [1e-13, 0, 10])
  assertCloseVec(below.v, [1, 0, 0], 1e-12, '竖直分支 v = +X')

  const rot90 = frameAxes([0, 0, 0], [5, 0, 0], Math.PI / 2)
  assertCloseVec(rot90.v, [0, -1, 0], 1e-15, '+X 梁绕 +u 转 90° 后 v = -Y')
  assertCloseVec(rot90.w, [0, 0, -1], 1e-15, '+X 梁绕 +u 转 90° 后 w = -Z')
})

test('frameAxes：零长 / 非有限坐标抛错', () => {
  assert.throws(() => frameAxes([1, 2, 3], [1, 2, 3]), /非零长且坐标有限/)
  assert.throws(() => frameAxes([0, 0, 0], [Number.NaN, 0, 1]), /非零长且坐标有限/)
  assert.throws(() => frameAxes([0, 0, 0], [Number.POSITIVE_INFINITY, 0, 1]), /非零长且坐标有限/)
})

test('frameAxes：100 个随机方向仍是单位正交右手基（w = u × v，det = +1）', () => {
  let state = 0x2f6e2b1
  const random = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
  for (let sample = 0; sample < 100; sample += 1) {
    let dx = random() * 2 - 1
    let dy = random() * 2 - 1
    let dz = random() * 2 - 1
    const norm = Math.hypot(dx, dy, dz)
    if (norm < 0.1) {
      dx = 1
      dy = 0
      dz = 0
    }
    const scale = norm < 0.1 ? 1 : 5 / norm
    const { u, v, w } = frameAxes([0, 0, 0], [dx * scale, dy * scale, dz * scale])
    const unit = (vector: Vector3): number => Math.hypot(vector[0], vector[1], vector[2])
    assert.ok(Math.abs(unit(u) - 1) < 1e-12, `样本 ${sample}：|u| = 1`)
    assert.ok(Math.abs(unit(v) - 1) < 1e-12, `样本 ${sample}：|v| = 1`)
    assert.ok(Math.abs(unit(w) - 1) < 1e-12, `样本 ${sample}：|w| = 1`)
    assert.ok(Math.abs(u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) < 1e-12)
    assert.ok(Math.abs(u[0] * w[0] + u[1] * w[1] + u[2] * w[2]) < 1e-12)
    assert.ok(Math.abs(v[0] * w[0] + v[1] * w[1] + v[2] * w[2]) < 1e-12)
    const crossUV: Vector3 = [
      u[1] * v[2] - u[2] * v[1],
      u[2] * v[0] - u[0] * v[2],
      u[0] * v[1] - u[1] * v[0],
    ]
    assertCloseVec(w, crossUV, 1e-12, `样本 ${sample} w = u × v`)
    const det =
      u[0] * (v[1] * w[2] - v[2] * w[1]) -
      u[1] * (v[0] * w[2] - v[2] * w[0]) +
      u[2] * (v[0] * w[1] - v[1] * w[0])
    assert.ok(Math.abs(det - 1) < 1e-12, `样本 ${sample}：det = +1`)
  }
})

/* ─────────────────────────── areaAxes ─────────────────────────── */

test('areaAxes：水平板与竖墙对齐 SAP2000 面局部轴', () => {
  const slab = areaAxes([0, 0, 1])
  assertCloseVec(slab.u, [1, 0, 0], 1e-15, '水平板 u = +X')
  assertCloseVec(slab.v, [0, 1, 0], 1e-15, '水平板 v = +Y')
  assertCloseVec(slab.w, [0, 0, 1], 1e-15, '水平板 w = +Z')

  const wall = areaAxes([0, -1, 0])
  assertCloseVec(wall.u, [1, 0, 0], 1e-15, 'XZ 墙 u = +X')
  assertCloseVec(wall.v, [0, 0, 1], 1e-15, 'XZ 墙 v = +Z')
  assertCloseVec(wall.w, [0, -1, 0], 1e-15, 'XZ 墙 w = -Y')

  const rotated = areaAxes([0, 0, 1], Math.PI / 2)
  assertCloseVec(rotated.u, [0, 1, 0], 1e-15, '面内转 90° 后 u = +Y')
  assertCloseVec(rotated.v, [-1, 0, 0], 1e-15, '面内转 90° 后 v = -X')
})

/* ─────────────────────── sectionAxesProblem ─────────────────────── */

test('sectionAxesProblem：水平 / 竖直 / 3-4-5 斜杆 / beta 旋转后的斜杆都放行', () => {
  assert.equal(sectionAxesProblem([0, -1, 0], [0, 0, 1], [1, 0, 0]), undefined, '水平梁')
  assert.equal(sectionAxesProblem([0, 1, 0], [1, 0, 0], [0, 0, 1]), undefined, '竖直柱')
  assert.equal(sectionAxesProblem([0, -1, 0], [-0.8, 0, 0.6], [0.6, 0, 0.8]), undefined, '斜杆')

  const beta = (30 * Math.PI) / 180
  const cos = Math.cos(beta)
  const sin = Math.sin(beta)
  const uAxis: Vector3 = [0.6, 0, 0.8]
  const v0: Vector3 = [-0.8, 0, 0.6]
  const w0: Vector3 = [0, -1, 0]
  const vRot: Vector3 = [
    cos * v0[0] + sin * w0[0],
    cos * v0[1] + sin * w0[1],
    cos * v0[2] + sin * w0[2],
  ]
  const wRot: Vector3 = [
    -sin * v0[0] + cos * w0[0],
    -sin * v0[1] + cos * w0[1],
    -sin * v0[2] + cos * w0[2],
  ]
  assert.equal(sectionAxesProblem(wRot, vRot, uAxis), undefined, '带 beta 的斜杆')
})

test('sectionAxesProblem：截面轴与杆轴不垂直 / 非单位 / 不正交 / 零向量校验', () => {
  const problem = sectionAxesProblem([0, -1, 0], [0, 0, 1], [0.6, 0, 0.8])
  assert.ok(problem !== undefined)
  assert.match(problem, /hDir（v）[\s\S]*不垂直/)
  assert.match(problem, /0\.8/)

  const badNorm = sectionAxesProblem([0, -2, 0], [0, 0, 1], [1, 0, 0])
  assert.match(String(badNorm), /bDir（w）[\s\S]*单位向量/)

  const badOrtho = sectionAxesProblem([0, -1, 0], [0, 0.6, 0.8], [1, 0, 0])
  assert.match(String(badOrtho), /不互相垂直/)

  assert.match(String(sectionAxesProblem([0, 0, 0], [0, 0, 1], [1, 0, 0])), /零向量或含非有限分量/)
  assert.match(
    String(sectionAxesProblem([Number.NaN, -1, 0], [0, 0, 1], [1, 0, 0])),
    /零向量或含非有限分量/,
  )
})

test('sectionAxesProblem：−0 与 ORTHOGONALITY_TOLERANCE 边界', () => {
  assert.equal(sectionAxesProblem([-0, -1, 0], [-0.8, -0, 0.6], [0.6, 0, 0.8]), undefined)

  const uAxis: Vector3 = [1, 0, 0]
  assert.equal(sectionAxesProblem([0, -1 - 0.999e-9, 0], [0, 0, 1], uAxis), undefined)
  assert.match(String(sectionAxesProblem([0, -1 - 1.001e-9, 0], [0, 0, 1], uAxis)), /单位向量/)

  assert.equal(sectionAxesProblem([0, -1, 0], [0, 0, 1], [1, 0.999e-9, 0]), undefined)
  assert.match(String(sectionAxesProblem([0, -1, 0], [0, 0, 1], [1, 1.001e-9, 0])), /不垂直/)

  const near = (delta: number): Vector3 => [delta, Math.sqrt(1 - delta * delta), 0]
  assert.equal(sectionAxesProblem([1, 0, 0], near(0.999e-9), [0, 0, 1]), undefined)
  assert.match(String(sectionAxesProblem([1, 0, 0], near(1.001e-9), [0, 0, 1])), /不互相垂直/)
})

/* ─────────────────── 2×2 惯性张量合同变换、往返、剪切 ─────────────────── */

test('transformInertiaTensor / projectPrincipalMoments：37° 旋转与往返完全可逆（含 Ivw 耦合项）', () => {
  const ivStar = 1.35e-3
  const iwStar = 5.4e-3
  const from = { v: [0, 0, 1] as Vector3, w: [0, -1, 0] as Vector3 }
  const beta = (37 * Math.PI) / 180
  const cos = Math.cos(beta)
  const sin = Math.sin(beta)
  const vRot: Vector3 = [0, -sin, cos]
  const wRot: Vector3 = [0, -cos, -sin]

  const rotated = projectPrincipalMoments({ Iv: ivStar, Iw: iwStar }, from, { v: vRot, w: wRot })
  assert.ok(Math.abs(rotated.Ivw) > 1e-4, '旋转后必须产生非零惯性积 Ivw')
  assert.ok(Math.abs(rotated.Iv + rotated.Iw - (ivStar + iwStar)) < 1e-12, '迹不变')
  assert.ok(
    Math.abs(rotated.Iv * rotated.Iw - rotated.Ivw * rotated.Ivw - ivStar * iwStar) < 1e-14,
    '行列式不变',
  )

  const back = transformInertiaTensor(rotated, { v: vRot, w: wRot }, from)
  assert.ok(Math.abs(back.Iv - ivStar) / ivStar <= 1e-12, `Iv 往返：${back.Iv}`)
  assert.ok(Math.abs(back.Iw - iwStar) / iwStar <= 1e-12, `Iw 往返：${back.Iw}`)
  assert.ok(Math.abs(back.Ivw) <= 1e-15, `Ivw 往返归零：${back.Ivw}`)
})

test('projectShearAreas：含 3-4-5 斜杆投影与 Infinity 不产生 NaN', () => {
  const { v, w } = frameAxes([0, 0, 0], [3, 0, 4])
  const finite = projectShearAreas({ Asv: 0.2, Asw: 0.12 }, { v, w }, { v, w })
  assert.ok(Math.abs(finite.Asv - 0.2) < 1e-15)
  assert.ok(Math.abs(finite.Asw - 0.12) < 1e-15)

  const infinite = projectShearAreas(
    { Asv: Number.POSITIVE_INFINITY, Asw: 0.12 },
    { v, w },
    { v, w },
  )
  assert.equal(infinite.Asv, Number.POSITIVE_INFINITY)
  assert.ok(Math.abs(infinite.Asw - 0.12) < 1e-15)
  assert.ok(!Number.isNaN(infinite.Asw), 'Infinity × 0 项必须跳过')
})

/* ─────────────────────────── 阈值常量 ─────────────────────────── */

test('阈值常量：与 ADR-0021 与 fem-core 同值', () => {
  assert.equal(SAP_VERTICAL_RATIO_TOLERANCE, 1e-12)
  assert.equal(ORTHOGONALITY_TOLERANCE, 1e-9)
  assert.equal(RECT_SHEAR_FACTOR, 5 / 6)
  assert.equal(PRINCIPAL_ANGLE_TOLERANCE, 1e-9)
  assert.equal(IVW_ZERO_TOLERANCE, 1e-12)
})
