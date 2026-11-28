import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import {
  buildMeshData,
  collectEdgeUses,
  compactMesh,
  computeArea,
  computeBounds,
  computeCenter,
  computeTriangleArea,
  computeVertexNormals,
  computeVolume,
  countBoundaryEdges,
  countNonManifoldEdges,
  isManifold,
  orientTriangles,
  removeDegenerateTriangles,
  repairMesh,
  validateMeshData,
  weldVertices,
} from './index.ts'
import type { MeshData } from './index.ts'
import { expandedCube, inwardCube, openCube, weldedCube } from './test-support.ts'

function close(actual: number, expected: number, tolerance = 1e-12): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${expected}，实际 ${actual}（容差 ${tolerance}）`,
  )
}

describe('几何纯函数', () => {
  test('立方体包围盒 / 面积 / 有向体积', () => {
    const cube = weldedCube()
    assert.deepEqual(computeBounds(cube), { min: [0, 0, 0], max: [1, 1, 1] })
    close(computeArea(cube), 6)
    close(computeVolume(cube), 1)
    // 朝向反过来，有向体积应变负。
    close(computeVolume(inwardCube()), -1)
    assert.deepEqual(computeCenter(cube), [0.5, 0.5, 0.5])
    // 12 个三角形，每条边 2 个面：Euler 8 - 18 + 12 = 2。
    assert.equal(collectEdgeUses(cube).size, 18)
  })

  test('空网格 / 非有限坐标：返回 null 而不是 NaN', () => {
    assert.equal(computeBounds({ positions: new Float32Array() }), null)
    assert.equal(computeBounds({ positions: new Float32Array([0, 0]) }), null)
    assert.equal(computeBounds({ positions: new Float32Array([0, 0, 0, Number.NaN, 0, 0]) }), null)
    assert.equal(computeCenter({ positions: new Float32Array() }), null)
    close(computeVolume({ positions: new Float32Array(), indices: new Uint32Array() }), 0)
    close(computeArea({ positions: new Float32Array(), indices: new Uint32Array() }), 0)
  })

  test('三角形面积与退化三角形', () => {
    const positions = new Float32Array([0, 0, 0, 2, 0, 0, 0, 3, 0])
    close(computeTriangleArea(positions, 0, 1, 2), 3)
    // 共线 → 0，不产生 NaN。
    close(computeTriangleArea(new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0]), 0, 1, 2), 0)
    close(computeTriangleArea(positions, 0, 1, 99), 0)
  })

  test('顶点法线单位化，孤立顶点退回 +Z', () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 5, 5, 5])
    const normals = computeVertexNormals(positions, new Uint32Array([0, 1, 2]))
    for (let vertex = 0; vertex < 3; vertex += 1) {
      const length = Math.hypot(
        normals[vertex * 3] ?? 0,
        normals[vertex * 3 + 1] ?? 0,
        normals[vertex * 3 + 2] ?? 0,
      )
      close(length, 1, 1e-6)
      close(normals[vertex * 3 + 2] ?? 0, 1, 1e-6)
    }
    // 未被引用的顶点：零向量会毁掉着色器，退回 +Z。
    close(normals[9] ?? 0, 0)
    close(normals[11] ?? 0, 1)
  })
})

describe('validateMeshData（报问题不抛）', () => {
  test('自洽立方体无问题', () => {
    assert.deepEqual(validateMeshData(weldedCube()), [])
  })

  test('缺字段 / null / 非 TypedArray / 越界 / NaN 全部报问题并继续', () => {
    const issues = validateMeshData({
      positions: [0, 0, 0],
      normals: null,
      indices: 'x',
      faceOfTriangle: {},
      edges: 'nope',
    })
    const codes = new Set(issues.map((issue) => issue.code))
    assert.ok(codes.has('positions-type'))
    assert.ok(codes.has('normals-type'))
    assert.ok(codes.has('indices-type'))
    assert.ok(codes.has('face-of-triangle-type'))
    assert.ok(codes.has('edge-type'))
    assert.deepEqual(validateMeshData(null), [
      { code: 'mesh-not-object', field: 'mesh', message: '网格不是对象' },
    ])
    assert.deepEqual(validateMeshData(undefined), [
      { code: 'mesh-not-object', field: 'mesh', message: '网格不是对象' },
    ])

    const badIndex = weldedCube()
    badIndex.indices[0] = 99
    assert.ok(validateMeshData(badIndex).some((issue) => issue.code === 'indices-range'))

    const nan = weldedCube()
    nan.positions[0] = Number.NaN
    assert.ok(validateMeshData(nan).some((issue) => issue.code === 'non-finite'))

    const short: MeshData = { ...weldedCube(), normals: new Float32Array(3) }
    assert.ok(validateMeshData(short).some((issue) => issue.code === 'normals-length'))

    const halfTriangle: MeshData = { ...weldedCube(), indices: new Uint32Array([0, 1, 2, 0]) }
    assert.ok(validateMeshData(halfTriangle).some((issue) => issue.code === 'indices-length'))
  })
})

describe('流形判定', () => {
  test('闭合立方体是流形；开边界 / 重复面不是', () => {
    assert.equal(isManifold(weldedCube()), true)
    assert.equal(isManifold(openCube()), false)

    const duplicated = weldedCube()
    const indices = new Uint32Array([...duplicated.indices, 0, 2, 1])
    const mesh: MeshData = { ...duplicated, indices }
    assert.equal(isManifold(mesh), false)
    assert.ok(countNonManifoldEdges(mesh) > 0)

    // 退化自环边（0,0）必须判非流形，不能靠"计数"混过去。
    const selfLoop = buildMeshData(
      [0, 0, 0, 1, 0, 0, 0, 1, 0],
      [0, 0, 1, 0, 2, 1],
    )
    assert.equal(isManifold(selfLoop), false)
  })

  test('边界边与非流形边分开计数', () => {
    assert.equal(countBoundaryEdges(weldedCube()), 0)
    // 去掉一个三角形产生 3 条边界边。
    assert.equal(countBoundaryEdges(openCube()), 3)
    assert.equal(countNonManifoldEdges(openCube()), 0)
    assert.equal(countNonManifoldEdges(weldedCube()), 0)
  })
})

describe('焊接 / 去退化 / 朝向 / 修复', () => {
  test('按面展开的立方体焊接回 8 个顶点', () => {
    const expanded = expandedCube()
    assert.equal(expanded.positions.length / 3, 36)
    const welded = weldVertices(expanded)
    assert.equal(welded.mergedVertices, 28)
    assert.equal(welded.mesh.positions.length / 3, 8)
    assert.equal(isManifold(welded.mesh), true)
    close(computeVolume(welded.mesh), 1)
  })

  test('焊接容差能把量化到同一格的近邻点合并', () => {
    const mesh = buildMeshData(
      [0, 0, 0, 0.000_000_1, 0, 0, 1, 0, 0, 0, 1, 0],
      [0, 2, 3, 1, 2, 3],
    )
    const exact = weldVertices(mesh)
    assert.equal(exact.mergedVertices, 0)
    const tolerant = weldVertices(mesh, 1e-3)
    assert.equal(tolerant.mergedVertices, 1)
    assert.equal(tolerant.mesh.positions.length / 3, 3)
  })

  test('删除重复索引与零面积三角形', () => {
    const cube = weldedCube()
    const indices = new Uint32Array([...cube.indices, 0, 0, 1])
    const faceOfTriangle = new Uint32Array(13)
    const withDegenerate: MeshData = { ...cube, indices, faceOfTriangle }
    const cleaned = removeDegenerateTriangles(withDegenerate)
    assert.equal(cleaned.removedTriangles, 1)
    assert.equal(cleaned.mesh.indices.length / 3, 12)
    assert.equal(cleaned.mesh.faceOfTriangle.length, 12)

    const collinear = buildMeshData([0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 1, 0], [0, 1, 2, 0, 3, 1])
    assert.equal(removeDegenerateTriangles(collinear).removedTriangles, 1)
  })

  test('朝内立方体统一朝向后体积为正', () => {
    const inward = inwardCube()
    close(computeVolume(inward), -1)
    const oriented = orientTriangles(inward)
    assert.equal(oriented.consistent, true)
    assert.equal(oriented.flippedTriangles, 12)
    close(computeVolume(oriented.mesh), 1)
    assert.equal(isManifold(oriented.mesh), true)
  })

  test('repairMesh：焊接 + 定向后闭合流形，源网格不变', () => {
    const expanded = expandedCube()
    const repaired = repairMesh(expanded)
    assert.equal(repaired.stats.weldedVertices, 28)
    assert.equal(repaired.stats.removedTriangles, 0)
    assert.equal(repaired.stats.flippedTriangles, 0)
    assert.equal(repaired.stats.boundaryEdges, 0)
    assert.equal(repaired.stats.nonManifoldEdges, 0)
    assert.equal(repaired.stats.manifold, true)
    assert.equal(repaired.mesh.positions.length / 3, 8)
    close(computeVolume(repaired.mesh), 1)
    // 源网格没被改：仍是 36 个顶点。
    assert.equal(expanded.positions.length / 3, 36)
  })

  test('repairMesh：开网格只报边界边，不伪造补洞', () => {
    const repaired = repairMesh(openCube())
    assert.equal(repaired.stats.boundaryEdges, 3)
    assert.equal(repaired.stats.manifold, false)
    assert.equal(repaired.mesh.indices.length, openCube().indices.length)
  })

  test('compactMesh 删除未引用顶点', () => {
    const mesh = buildMeshData(
      [0, 0, 0, 1, 0, 0, 0, 1, 0, 9, 9, 9, 8, 8, 8],
      [0, 1, 2],
    )
    assert.equal(mesh.positions.length / 3, 5)
    const compacted = compactMesh(mesh)
    assert.equal(compacted.positions.length / 3, 3)
    assert.equal(compacted.indices.length, 3)
    assert.deepEqual(compacted.normals.length, compacted.positions.length)
  })
})
