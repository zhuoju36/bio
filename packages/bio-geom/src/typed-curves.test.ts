/**
 * R3：中性 B-Rep 的类型化曲线 IO（3dm sidecar 行 ↔ BioGeomBrep）。
 *
 * 覆盖：
 *  - sidecar `kind:"bspline"` + `curveType`/`typedCurve` + `edges[].typedDomain`
 *    → 中性层存 `line`/`arc`/`ellipse`，edge.domain 换成类型参数域；
 *  - 回写（`brepToThreeDmRecord`）写出 typed 形态，再导入时类型/参数域不变；
 *  - 没有 typed 字段时保持 NURBS（R2 行为）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { brepFromThreeDmRecord, brepToThreeDmRecord } from './index.ts'
import type { BioGeomBrep } from './index.ts'

function brepValue(topology: Record<string, unknown>): Record<string, unknown> {
  return {
    type: 'object',
    kind: 'brep',
    id: '11111111-1111-1111-1111-111111111111',
    topology,
    warnings: [],
  }
}

function lineCurve(
  start: readonly [number, number, number],
  end: readonly [number, number, number],
  typed: boolean,
): Record<string, unknown> {
  return {
    kind: 'bspline',
    degree: 1,
    poles: [start, end],
    knots: [0, 1],
    multiplicities: [2, 2],
    domain: [0, 1],
    reversed: false,
    ...(typed ? { curveType: 'line', typedCurve: { start, end } } : {}),
  }
}

function lineCurve2d(
  start: readonly [number, number],
  end: readonly [number, number],
): Record<string, unknown> {
  return {
    kind: 'bspline',
    degree: 1,
    poles: [start, end],
    knots: [0, 1],
    multiplicities: [2, 2],
    domain: [0, 1],
    reversed: false,
  }
}

function squareBrep(typed: boolean): Record<string, unknown> {
  const corners = [
    [0, 0, 0],
    [10, 0, 0],
    [10, 10, 0],
    [0, 10, 0],
  ] as const
  const uv = [
    [0, 0],
    [5, 0],
    [5, 5],
    [0, 5],
  ] as const
  return brepValue({
    surfaces: [{ kind: 'plane', origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }],
    curves: corners.map((corner, index) =>
      lineCurve(corner, corners[(index + 1) % 4] as readonly [number, number, number], typed),
    ),
    vertices: corners.map((point) => ({ point, tolerance: 1e-6 })),
    edges: corners.map((_, index) => ({
      curve: index,
      vertexStart: index,
      vertexEnd: (index + 1) % 4,
      tolerance: 1e-6,
      domain: [0, 1],
      ...(typed ? { typedDomain: [0, 1] } : {}),
    })),
    trims: corners.map((_, index) => ({
      curve2d: lineCurve2d(uv[index] as readonly [number, number], uv[(index + 1) % 4] as readonly [number, number]),
      curve3d: index,
      edge: index,
      reversed: false,
      tolerance: 1e-6,
    })),
    loops: [{ kind: 'outer', trims: [0, 1, 2, 3] }],
    faces: [{ surface: 0, loops: [0], orientation: 'forward' }],
    shells: [{ faces: [0], closed: false }],
    flags: { closed: false, solid: false, periodicU: false, periodicV: false },
  })
}

function importBrep(value: Record<string, unknown>): BioGeomBrep {
  const result = brepFromThreeDmRecord(value)
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) throw new Error('unreachable')
  return result.brep
}

test('导入：typed 曲线 + typedDomain → line 曲线与类型参数域', () => {
  const brep = importBrep(squareBrep(true))
  assert.equal(brep.curves.length, 8) // 4 条 3D + 4 条 2D trim
  for (const curve of brep.curves.slice(0, 4)) {
    assert.equal(curve.kind, 'line')
  }
  for (const edge of brep.edges) {
    assert.deepEqual(edge.domain, [0, 1])
  }

  const exported = brepToThreeDmRecord(brep)
  assert.equal(exported.ok, true, exported.ok ? '' : JSON.stringify(exported.issues))
  if (!exported.ok) return
  const topology = exported.value['topology'] as Record<string, unknown>
  const curves = topology['curves'] as readonly Record<string, unknown>[]
  for (const curve of curves) assert.equal(curve['kind'], 'line')
  // 回写的 edge.domain 已经是类型参数域，重新导入后一致。
  const reimported = importBrep(exported.value)
  for (let index = 0; index < brep.edges.length; index += 1) {
    assert.deepEqual(reimported.edges[index]?.domain, brep.edges[index]?.domain)
  }
})

test('导入：没有 typed 字段时保持 NURBS（R2 兼容）', () => {
  const brep = importBrep(squareBrep(false))
  for (const curve of brep.curves.slice(0, 4)) {
    assert.equal(curve.kind, 'nurbs')
  }
})

test('导入：type 化椭圆 ↔ 回写 ↔ 再读，参数一致', () => {
  const major = 3
  const minor = 2
  const weight = Math.SQRT1_2
  const quadrant = Math.PI / 2
  const poles: number[][] = []
  const weights: number[] = []
  for (let span = 0; span < 4; span += 1) {
    const a0 = span * quadrant
    const a1 = a0 + quadrant
    const mid = (a0 + a1) / 2
    if (span === 0) {
      poles.push([major * Math.cos(a0), minor * Math.sin(a0), 0])
      weights.push(1)
    }
    poles.push([(major * Math.cos(mid)) / weight, (minor * Math.sin(mid)) / weight, 0])
    weights.push(weight)
    poles.push([major * Math.cos(a1), minor * Math.sin(a1), 0])
    weights.push(1)
  }
  const record = brepValue({
    surfaces: [{ kind: 'plane', origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }],
    curves: [
      {
        kind: 'bspline',
        degree: 2,
        poles,
        weights,
        knots: [0, 1, 2, 3, 4],
        multiplicities: [3, 2, 2, 2, 3],
        domain: [0, 4],
        reversed: false,
        curveType: 'ellipse',
        typedCurve: {
          center: [0, 0, 0],
          normal: [0, 0, 1],
          xAxis: [1, 0, 0],
          majorRadius: major,
          minorRadius: minor,
          startAngle: 0,
          endAngle: Math.PI * 2,
        },
      },
    ],
    vertices: [{ point: [major, 0, 0], tolerance: 1e-6 }],
    edges: [
      {
        curve: 0,
        vertexStart: 0,
        vertexEnd: 0,
        tolerance: 1e-6,
        domain: [0, 4],
        typedDomain: [0, Math.PI * 2],
      },
    ],
    trims: [
      {
        curve2d: lineCurve2d([major, 0], [-major, 0]),
        curve3d: 0,
        edge: 0,
        reversed: false,
        tolerance: 1e-6,
      },
    ],
    loops: [{ kind: 'outer', trims: [0] }],
    faces: [{ surface: 0, loops: [0], orientation: 'forward' }],
    shells: [{ faces: [0], closed: false }],
    flags: { closed: false, solid: false, periodicU: false, periodicV: false },
  })
  const brep = importBrep(record)
  const ellipse = brep.curves[0]
  assert.equal(ellipse?.kind, 'ellipse')
  if (ellipse?.kind !== 'ellipse') return
  assert.equal(ellipse.majorRadius, major)
  assert.equal(ellipse.minorRadius, minor)
  assert.deepEqual(brep.edges[0]?.domain, [0, Math.PI * 2])

  const exported = brepToThreeDmRecord(brep)
  assert.equal(exported.ok, true, exported.ok ? '' : JSON.stringify(exported.issues))
  if (!exported.ok) return
  const topology = exported.value['topology'] as Record<string, unknown>
  const curves = topology['curves'] as readonly Record<string, unknown>[]
  assert.equal(curves[0]?.['kind'], 'ellipse')
  const reimported = importBrep(exported.value)
  const after = reimported.curves[0]
  assert.equal(after?.kind, 'ellipse')
  if (after?.kind !== 'ellipse') return
  assert.equal(after.majorRadius, ellipse.majorRadius)
  assert.equal(after.minorRadius, ellipse.minorRadius)
  assert.deepEqual(reimported.edges[0]?.domain, brep.edges[0]?.domain)
})
