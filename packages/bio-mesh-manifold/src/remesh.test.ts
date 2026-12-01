import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'

import { countBoundaryEdges, isMeshKernelError } from '@building-in-one/bio-mesh'
import type { MeshErrorCode, MeshKernel, MeshKernelError } from '@building-in-one/bio-mesh'

import { createManifoldMeshKernel } from './index.ts'
import {
  cylinderMesh,
  expandedCube,
  nonManifoldFan,
  openCube,
  unitCube,
} from './test-support.ts'

const kernel = await createManifoldMeshKernel()

after(async () => {
  await kernel.close()
})

async function expectKernelError(
  code: MeshErrorCode,
  run: () => Promise<unknown>,
): Promise<MeshKernelError> {
  try {
    await run()
  } catch (error) {
    assert.ok(isMeshKernelError(error), `期望 MeshKernelError，实际 ${String(error)}`)
    assert.equal(error.code, code)
    return error
  }
  assert.fail(`期望拒绝 ${code}，实际成功`)
}

function assertClose(actual: number, expected: number, tolerance: number, label: string): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}：期望 ${expected}，实际 ${actual}（容差 ${tolerance}）`,
  )
}

describe('manifold-3d 内核：重网格', () => {
  test('立方体 target 0.25：新 id、加密、体积 1±1%、源网格保留', async () => {
    const source = await kernel.createMesh(unitCube())
    assert.equal(source.triangleCount, 12)
    const remeshed = await kernel.remesh(source.meshId, { targetEdgeLength: 0.25 })
    assert.notEqual(remeshed.info.meshId, source.meshId)
    assert.ok(remeshed.info.triangleCount > 100, `应加密，实际 ${remeshed.info.triangleCount}`)
    assert.equal(remeshed.info.manifold, true)
    assertClose(remeshed.info.volume, 1, 0.01, '重网格立方体体积')
    assert.deepEqual(remeshed.info.bounds, { min: [0, 0, 0], max: [1, 1, 1] })

    // 源网格保留，且仍能独立测量/读取。
    const sourceMeasure = await kernel.measure(source.meshId)
    assert.equal(sourceMeasure.triangleCount, 12)
    assertClose(sourceMeasure.volume, 1, 1e-9, '源立方体体积')

    const mesh = await kernel.readMesh(remeshed.info.meshId)
    assert.equal(mesh.indices.length / 3, remeshed.info.triangleCount)
    assert.equal(mesh.positions.length / 3, remeshed.info.vertexCount)
  })

  test('按面展开的立方体（非流形）先修复再重网格', async () => {
    const expanded = await kernel.createMesh(expandedCube())
    assert.equal(expanded.vertexCount, 36)
    assert.equal(expanded.manifold, false)
    const remeshed = await kernel.remesh(expanded.meshId, { targetEdgeLength: 0.25 })
    assert.equal(remeshed.info.manifold, true)
    assert.ok(remeshed.info.triangleCount > 100)
    assertClose(remeshed.info.volume, 1, 0.01, '修复后重网格体积')
    // 源网格仍是 36 顶点（未被就地修复）。
    assert.equal((await kernel.measure(expanded.meshId)).triangleCount, 12)
    assert.equal((await kernel.readMesh(expanded.meshId)).positions.length / 3, 36)
  })

  test('圆柱：增面（0.12）与减面（0.22）各一例，流形且源保留', async () => {
    const source = await kernel.createMesh(cylinderMesh(64))
    assert.equal(source.triangleCount, 256)
    const sourceVolume = source.volume

    const increased = await kernel.remesh(source.meshId, { targetEdgeLength: 0.12 })
    assert.ok(increased.info.triangleCount > 256, `应增面，实际 ${increased.info.triangleCount}`)
    assert.equal(increased.info.manifold, true)
    const increaseError = Math.abs(increased.info.volume - sourceVolume) / sourceVolume
    assert.ok(increaseError < 0.01, `增面体积相对误差 ${increaseError} 应 <1%`)

    const decreased = await kernel.remesh(source.meshId, { targetEdgeLength: 0.22 })
    assert.ok(decreased.info.triangleCount < 256, `应减面，实际 ${decreased.info.triangleCount}`)
    assert.equal(decreased.info.manifold, true)
    assert.ok(decreased.info.area > 0)
    // 目标 0.22 相对 64 边形圆周偏粗，体积必然略小（离散折面内接），限制在 5%。
    const decreaseError = Math.abs(decreased.info.volume - sourceVolume) / sourceVolume
    assert.ok(decreaseError < 0.05, `减面体积相对误差 ${decreaseError} 应 <5%`)

    assert.equal((await kernel.measure(source.meshId)).triangleCount, 256)
  })

  test('开口网格（缺一个面）允许重网格，但仍是开口、无新增非流形边', async () => {
    const open = await kernel.createMesh(openCube())
    assert.equal(open.manifold, false)
    const remeshed = await kernel.remesh(open.meshId, { targetEdgeLength: 0.25 })
    assert.equal(remeshed.info.manifold, false)
    assert.ok(remeshed.info.triangleCount > 11)
    const mesh = await kernel.readMesh(remeshed.info.meshId)
    assert.ok(countBoundaryEdges(mesh) > 0)
  })

  test('非法参数 / 安全上限 / 非流形 / 不存在 id 全部显式拒绝', async () => {
    const cube = await kernel.createMesh(unitCube())
    for (const targetEdgeLength of [0, -1, Number.NaN]) {
      const error = await expectKernelError('mesh-invalid-parameter', () =>
        kernel.remesh(cube.meshId, { targetEdgeLength }),
      )
      assert.equal(error.field, 'targetEdgeLength')
    }
    await expectKernelError('mesh-invalid-parameter', () =>
      kernel.remesh(cube.meshId, { iterations: 0 }),
    )
    await expectKernelError('mesh-invalid-parameter', () =>
      kernel.remesh(cube.meshId, { maxTriangles: 0 }),
    )
    await expectKernelError('mesh-operation-failed', () =>
      kernel.remesh(cube.meshId, { maxTriangles: 5 }),
    )
    await expectKernelError('mesh-operation-failed', () =>
      kernel.remesh(cube.meshId, { targetEdgeLength: 0.25, maxTriangles: 20 }),
    )
    await expectKernelError('mesh-not-found', () =>
      kernel.remesh('mesh-999999', { targetEdgeLength: 0.25 }),
    )

    const fan = await kernel.createMesh(nonManifoldFan())
    await expectKernelError('mesh-not-manifold', () =>
      kernel.remesh(fan.meshId, { targetEdgeLength: 0.25 }),
    )
  })

  test('空网格：可读的 mesh-invalid-parameter', async () => {
    const empty = await kernel.createMesh({
      positions: new Float32Array(),
      normals: new Float32Array(),
      indices: new Uint32Array(),
      faceOfTriangle: new Uint32Array(),
      edges: [],
    })
    assert.equal(empty.triangleCount, 0)
    await expectKernelError('mesh-invalid-parameter', () =>
      kernel.remesh(empty.meshId, { targetEdgeLength: 0.25 }),
    )
  })

  test('M2 目标面数：targetTriangleCount 96 → 统计回显目标/换算边长/实际面数', async () => {
    const source = await kernel.createMesh(unitCube())
    const rebuilt = await kernel.remesh(source.meshId, { targetTriangleCount: 96 })
    assert.equal(rebuilt.stats.beforeTriangles, 12)
    assert.equal(rebuilt.stats.targetTriangleCount, 96)
    assert.ok(
      Math.abs(rebuilt.stats.targetEdgeLength - Math.sqrt(24 / (Math.sqrt(3) * 96))) < 1e-6,
      `换算边长 ${rebuilt.stats.targetEdgeLength}`,
    )
    assert.ok(
      Math.abs(rebuilt.stats.afterTriangles - 96) / 96 < 0.25,
      `实际面数 ${rebuilt.stats.afterTriangles} 应接近 96`,
    )
    assert.equal(rebuilt.stats.afterTriangles, rebuilt.info.triangleCount)
    assert.equal(rebuilt.info.manifold, true)
    assert.ok(Array.isArray(rebuilt.stats.warnings))
    assert.ok(rebuilt.info.triangleCount > 12)
    // 源网格保留。
    assert.equal((await kernel.measure(source.meshId)).triangleCount, 12)
  })

  test('close 之后 remesh 报 mesh-operation-failed', async () => {
    const isolated: MeshKernel = await createManifoldMeshKernel()
    const cube = await isolated.createMesh(unitCube())
    const remeshed = await isolated.remesh(cube.meshId, { targetEdgeLength: 0.25 })
    assert.ok(remeshed.info.triangleCount > 100)
    await isolated.close()
    await expectKernelError('mesh-operation-failed', () =>
      isolated.remesh(cube.meshId, { targetEdgeLength: 0.25 }),
    )
  })
})
