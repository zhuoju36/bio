import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import {
  checkWatertight,
  computeBounds,
  computeVolume,
  isManifold,
  isMeshKernelError,
  joinMeshes,
} from './index.ts'
import type { MeshData, MeshErrorCode } from './index.ts'
import { weldedCube } from './test-support.ts'

function translatedCube(offset: readonly [number, number, number]): MeshData {
  const cube = weldedCube()
  const positions = new Float32Array(cube.positions)
  for (let vertex = 0; vertex < positions.length / 3; vertex += 1) {
    positions[vertex * 3] = (positions[vertex * 3] ?? 0) + offset[0]
    positions[vertex * 3 + 1] = (positions[vertex * 3 + 1] ?? 0) + offset[1]
    positions[vertex * 3 + 2] = (positions[vertex * 3 + 2] ?? 0) + offset[2]
  }
  return { ...cube, positions, normals: new Float32Array(cube.normals) }
}

function expectMeshError(code: MeshErrorCode, run: () => unknown): void {
  try {
    run()
  } catch (error) {
    assert.ok(isMeshKernelError(error), `期望 MeshKernelError，实际 ${String(error)}`)
    assert.equal(error.code, code)
    return
  }
  assert.fail(`期望拒绝 ${code}，实际成功`)
}

function close(actual: number, expected: number, tolerance = 1e-6): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${expected}，实际 ${actual}（容差 ${tolerance}）`,
  )
}

describe('多网格合并 joinMeshes', () => {
  test('两个分离立方体：拼接成 16 顶点 / 24 三角，水密、体积相加', () => {
    const result = joinMeshes([weldedCube(), translatedCube([2, 0, 0])])
    assert.equal(result.stats.inputMeshes, 2)
    assert.equal(result.stats.inputVertices, 16)
    assert.equal(result.stats.inputTriangles, 24)
    assert.equal(result.stats.outputVertices, 16)
    assert.equal(result.stats.outputTriangles, 24)
    assert.equal(result.stats.weldedVertices, 0)
    assert.equal(result.stats.watertight.watertight, true)
    assert.equal(isManifold(result.mesh), true)
    close(computeVolume(result.mesh), 2)
    const bounds = computeBounds(result.mesh)
    assert.ok(bounds !== null)
    close(bounds.min[0], 0)
    close(bounds.max[0], 3)
  })

  test('共享一个面的两个立方体：焊掉 4 个重合顶点，共享面暴露为非流形', () => {
    const result = joinMeshes([weldedCube(), translatedCube([1, 0, 0])])
    assert.equal(result.stats.weldedVertices, 4)
    assert.equal(result.stats.outputVertices, 12)
    assert.equal(result.stats.outputTriangles, 24)
    // 共享面上的边被 4 个三角形使用；join 不做 union，不假装水密。
    assert.equal(result.stats.watertight.watertight, false)
    assert.ok(result.stats.watertight.nonManifoldEdges >= 4)
  })

  test('容差合并邻近顶点；容差小于间距时不合并', () => {
    const near = joinMeshes([weldedCube(), translatedCube([1.001, 0, 0])], {
      tolerance: 0.01,
    })
    assert.ok(near.stats.weldedVertices >= 4, `实际焊接 ${near.stats.weldedVertices}`)
    const exact = joinMeshes([weldedCube(), translatedCube([1.001, 0, 0])])
    assert.equal(exact.stats.weldedVertices, 0)
  })

  test('空数组 / 坏容差 / 坏下标显式拒绝（mesh-invalid-parameter）', () => {
    expectMeshError('mesh-invalid-parameter', () => joinMeshes([]))
    expectMeshError('mesh-invalid-parameter', () =>
      joinMeshes([weldedCube()], { tolerance: -1 }),
    )
    const broken = weldedCube()
    broken.indices[0] = 999
    expectMeshError('mesh-invalid-parameter', () => joinMeshes([weldedCube(), broken]))
  })

  test('单网格 join 等价于重算法向（不丢面）', () => {
    const result = joinMeshes([weldedCube()])
    assert.equal(result.stats.outputTriangles, 12)
    assert.equal(result.stats.weldedVertices, 0)
    assert.equal(checkWatertight(result.mesh).watertight, true)
  })
})
