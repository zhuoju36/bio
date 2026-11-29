/**
 * 网格平滑纯函数测试（M2/P248）。
 *
 * 覆盖决策点而不只是行数：
 *  - Laplacian 让扰动平面的起伏下降，且**边界顶点一个不动**（保边界）；
 *  - 关掉 `preserveBoundary` 后边界会被拉走（证明开关真的生效）；
 *  - 立方体开 `preserveFeatures` 时棱/角钉住、体积不变；关掉后体积明显收缩；
 *  - Taubin（λ/μ）比同样轮数的 Laplacian 收缩更小（抗收缩的核心承诺）；
 *  - 拓扑不变（顶点/三角形/索引数量），法向重算；
 *  - 畸形参数全部 `mesh-invalid-parameter` + 精确 field。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import {
  buildMeshData,
  computeVolume,
  countBoundaryEdges,
  smoothMesh,
} from './index.ts'
import type { MeshData } from './index.ts'
import { expectMeshError, gridPlane, weldedCube } from './test-support.ts'

/** 4×4 网格平面，内部 9 个顶点按棋盘 +0.08/−0.08 m 起伏（起伏角 < 30°，不算特征）；边界仍 z=0。 */
function noisyPlane(columns = 4, rows = 4): MeshData {
  const plane = gridPlane(columns, rows)
  const positions = Float32Array.from(plane.positions)
  const stride = columns + 1
  for (let row = 1; row < rows; row += 1) {
    for (let column = 1; column < columns; column += 1) {
      const vertex = row * stride + column
      positions[vertex * 3 + 2] = (row + column) % 2 === 0 ? 0.08 : -0.08
    }
  }
  return buildMeshData(positions, plane.indices)
}

/** 顶点 z 绝对值之和（平面起伏的粗糙度代理）。 */
function roughness(mesh: MeshData): number {
  let total = 0
  for (let index = 2; index < mesh.positions.length; index += 3) {
    total += Math.abs(mesh.positions[index] ?? 0)
  }
  return total
}

/** 4×4 平面的周边顶点下标（16 个）。 */
function boundaryVertices(columns = 4, rows = 4): number[] {
  const stride = columns + 1
  const result: number[] = []
  for (let row = 0; row <= rows; row += 1) {
    for (let column = 0; column <= columns; column += 1) {
      if (row === 0 || row === rows || column === 0 || column === columns) {
        result.push(row * stride + column)
      }
    }
  }
  return result
}

function maxAbs(value: number): number {
  return Math.abs(value)
}

describe('平滑：Laplacian', () => {
  test('扰动平面：内部顶点光滑、边界钉住、拓扑不变', () => {
    const plane = noisyPlane()
    assert.equal(plane.positions.length / 3, 25)
    assert.equal(plane.indices.length / 3, 32)
    const before = roughness(plane)
    const outcome = smoothMesh(plane, { iterations: 8 })
    const after = roughness(outcome.mesh)

    assert.equal(outcome.stats.method, 'laplacian')
    assert.equal(outcome.stats.iterations, 8)
    assert.equal(outcome.stats.movedVertices, 9, '只允许 9 个内部顶点移动')
    assert.equal(outcome.stats.pinnedBoundaryVertices, 16, '16 个边界顶点钉住')
    assert.equal(outcome.stats.pinnedFeatureVertices, 0, '缓起伏不算特征')
    assert.ok(after < before * 0.5, `起伏应明显下降：${before} → ${after}`)
    assert.ok(outcome.stats.maxDisplacement > 0)
    assert.ok(maxAbs(outcome.stats.maxDisplacement) <= 0.4, '最大位移不超过扰动量级')

    for (const vertex of boundaryVertices()) {
      assert.equal(outcome.mesh.positions[vertex * 3 + 2], 0, `边界顶点 ${vertex} 必须留在 z=0`)
    }
    assert.equal(outcome.mesh.indices.length / 3, 32, '三角形数不变')
    assert.equal(outcome.mesh.positions.length / 3, 25, '顶点数不变')
    assert.deepEqual(Array.from(outcome.mesh.indices), Array.from(plane.indices), '索引不变')
    assert.equal(outcome.mesh.normals.length, outcome.mesh.positions.length, '法向按新位置重算')
    assert.equal(outcome.stats.boundaryEdges, countBoundaryEdges(plane))
    assert.equal(outcome.stats.manifold, false, '开口平面仍是非流形/开口')
    assert.equal(outcome.stats.volumeBefore, 0)
    assert.equal(outcome.stats.volumeAfter, 0)
  })

  test('preserveBoundary=false：边界会被拉走（开关真的生效）', () => {
    const plane = noisyPlane()
    const outcome = smoothMesh(plane, { iterations: 8, preserveBoundary: false })
    assert.equal(outcome.stats.pinnedBoundaryVertices, 0)
    assert.ok(outcome.stats.movedVertices > 9, '边界顶点也参与移动')
    const movedBoundary = boundaryVertices().some(
      (vertex) => Math.abs(outcome.mesh.positions[vertex * 3 + 2] ?? 0) > 1e-9,
    )
    assert.equal(movedBoundary, true, '边界应离开 z=0')
  })

  test('立方体保特征：8 个棱/角顶点全钉住、体积不变', () => {
    const cube = weldedCube()
    const before = Math.abs(computeVolume(cube))
    const outcome = smoothMesh(cube, { iterations: 20 })
    assert.equal(outcome.stats.pinnedFeatureVertices, 8, '立方体 8 个顶点都在折痕上')
    assert.equal(outcome.stats.movedVertices, 0)
    assert.equal(outcome.stats.maxDisplacement, 0)
    assert.equal(outcome.stats.volumeBefore, before)
    assert.ok(Math.abs(outcome.stats.volumeAfter - before) < 1e-9, '体积必须不变')
    assert.equal(outcome.stats.manifold, true)
  })

  test('立方体关掉保特征：体积收缩（Laplacian 的已知代价）', () => {
    const cube = weldedCube()
    const outcome = smoothMesh(cube, { iterations: 10, preserveFeatures: false })
    assert.equal(outcome.stats.pinnedFeatureVertices, 0)
    assert.equal(outcome.stats.movedVertices, 8)
    assert.ok(outcome.stats.maxDisplacement > 0)
    assert.ok(
      outcome.stats.volumeAfter < outcome.stats.volumeBefore * 0.95,
      `Laplacian 应明显收缩：${outcome.stats.volumeBefore} → ${outcome.stats.volumeAfter}`,
    )
    assert.equal(outcome.stats.manifold, true, '收缩不改变拓扑')
  })
})

describe('平滑：Taubin（λ/μ）', () => {
  test('同样轮数下比 Laplacian 收缩更小（抗收缩承诺）', () => {
    const cube = weldedCube()
    const laplacian = smoothMesh(cube, { iterations: 10, preserveFeatures: false })
    const taubin = smoothMesh(cube, {
      method: 'taubin',
      iterations: 10,
      preserveFeatures: false,
    })
    assert.equal(taubin.stats.method, 'taubin')
    assert.equal(taubin.stats.movedVertices, 8)
    assert.ok(
      taubin.stats.volumeAfter > laplacian.stats.volumeAfter,
      `Taubin 体积 ${taubin.stats.volumeAfter} 应大于 Laplacian ${laplacian.stats.volumeAfter}`,
    )
    assert.ok(
      Math.abs(taubin.stats.volumeAfter - cubeVolume(cube)) <
        Math.abs(laplacian.stats.volumeAfter - cubeVolume(cube)),
      'Taubin 应更接近输入体积',
    )
  })

  test('factor 越大迭代越强；factor 由统计回显', () => {
    const cube = weldedCube()
    const gentle = smoothMesh(cube, { iterations: 5, factor: 0.2, preserveFeatures: false })
    const strong = smoothMesh(cube, { iterations: 5, factor: 0.8, preserveFeatures: false })
    assert.equal(gentle.stats.factor, 0.2)
    assert.equal(strong.stats.factor, 0.8)
    assert.ok(
      strong.stats.maxDisplacement > gentle.stats.maxDisplacement,
      `大步长位移应更大：${gentle.stats.maxDisplacement} vs ${strong.stats.maxDisplacement}`,
    )
  })
})

function cubeVolume(mesh: MeshData): number {
  return Math.abs(computeVolume(mesh))
}

describe('平滑：边界与畸形输入', () => {
  test('空网格：零统计、不抛异常', () => {
    const empty = buildMeshData([], [])
    const outcome = smoothMesh(empty, { iterations: 3 })
    assert.equal(outcome.mesh.indices.length, 0)
    assert.equal(outcome.stats.movedVertices, 0)
    assert.equal(outcome.stats.maxDisplacement, 0)
    assert.equal(outcome.stats.boundaryEdges, 0)
  })

  test('非法参数：mesh-invalid-parameter + 精确 field', () => {
    const cube = weldedCube()
    const cases: readonly { options: Parameters<typeof smoothMesh>[1]; field: string }[] = [
      { options: { method: 'bilateral' as never }, field: 'method' },
      { options: { iterations: 0 }, field: 'iterations' },
      { options: { iterations: 101 }, field: 'iterations' },
      { options: { iterations: 2.5 }, field: 'iterations' },
      { options: { factor: 0 }, field: 'factor' },
      { options: { factor: 1.5 }, field: 'factor' },
      { options: { factor: Number.NaN }, field: 'factor' },
      { options: { preserveBoundary: 1 as never }, field: 'preserveBoundary' },
      { options: { preserveFeatures: 'on' as never }, field: 'preserveFeatures' },
      { options: { featureAngleDeg: 0 }, field: 'featureAngleDeg' },
      { options: { featureAngleDeg: 181 }, field: 'featureAngleDeg' },
    ]
    for (const entry of cases) {
      const error = expectMeshError('mesh-invalid-parameter', () => smoothMesh(cube, entry.options))
      assert.equal(error.field, entry.field, JSON.stringify(entry.options))
    }
  })
})
