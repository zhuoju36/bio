import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import {
  buildMeshData,
  collectEdgeUses,
  computeBounds,
  computeVolume,
  countBoundaryEdges,
  countNonManifoldEdges,
  isManifold,
  remeshMesh,
  validateMeshData,
} from './index.ts'
import type { MeshData } from './index.ts'
import {
  cylinderMesh,
  expectMeshError,
  expandedCube,
  gridPlane,
  nonManifoldFan,
  weldedCube,
} from './test-support.ts'

/** 边长统计（唯一无向边）。 */
function edgeStats(mesh: MeshData): { count: number; mean: number; min: number; max: number } {
  const lengths: number[] = []
  for (const [key] of collectEdgeUses(mesh)) {
    if (key.startsWith('self:')) continue
    const separator = key.indexOf(':')
    const a = Number.parseInt(key.slice(0, separator), 10)
    const b = Number.parseInt(key.slice(separator + 1), 10)
    lengths.push(
      Math.hypot(
        (mesh.positions[a * 3] ?? 0) - (mesh.positions[b * 3] ?? 0),
        (mesh.positions[a * 3 + 1] ?? 0) - (mesh.positions[b * 3 + 1] ?? 0),
        (mesh.positions[a * 3 + 2] ?? 0) - (mesh.positions[b * 3 + 2] ?? 0),
      ),
    )
  }
  assert.ok(lengths.length > 0, '网格没有边')
  let total = 0
  for (const length of lengths) total += length
  return {
    count: lengths.length,
    mean: total / lengths.length,
    min: Math.min(...lengths),
    max: Math.max(...lengths),
  }
}

/** 边界边两端点的 z 坐标集合（开口网格用）。 */
function boundaryZValues(mesh: MeshData): number[] {
  const values = new Set<number>()
  for (const [key, use] of collectEdgeUses(mesh)) {
    if (key.startsWith('self:') || use.count !== 1) continue
    const separator = key.indexOf(':')
    const a = Number.parseInt(key.slice(0, separator), 10)
    const b = Number.parseInt(key.slice(separator + 1), 10)
    values.add(mesh.positions[a * 3 + 2] ?? Number.NaN)
    values.add(mesh.positions[b * 3 + 2] ?? Number.NaN)
  }
  return [...values]
}

function assertClose(actual: number, expected: number, tolerance: number, label: string): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}：期望 ${expected}，实际 ${actual}（容差 ${tolerance}）`,
  )
}

describe('重网格：单位立方体（12 三角形）', () => {
  test('target 0.25：明显加密、体积 1±1%、流形、平均边长接近 0.25', () => {
    const input = weldedCube()
    const result = remeshMesh(input, { targetEdgeLength: 0.25 })
    assert.equal(result.inputTriangles, 12)
    assert.equal(result.targetEdgeLength, 0.25)
    assert.equal(result.iterations, 5)
    assert.ok(
      result.outputTriangles > 100,
      `加密后应有 >100 个三角形，实际 ${result.outputTriangles}`,
    )
    assert.equal(result.outputTriangles, result.mesh.indices.length / 3)
    assert.equal(isManifold(result.mesh), true)
    assert.deepEqual(validateMeshData(result.mesh), [])
    assertClose(Math.abs(computeVolume(result.mesh)), 1, 0.01, '立方体体积')
    const stats = edgeStats(result.mesh)
    assert.ok(
      stats.mean >= 0.25 * 0.75 && stats.mean <= 0.25 * 1.25,
      `平均边长 ${stats.mean} 应接近 0.25（±25%）`,
    )
    // 特征保持：包围盒必须仍是单位立方体（棱/角不能被切掉）。
    assert.deepEqual(computeBounds(result.mesh), { min: [0, 0, 0], max: [1, 1, 1] })
    assert.deepEqual(result.warnings, [])
    // 纯函数：源网格不被改动。
    assert.equal(input.positions.length / 3, 8)
    assert.equal(input.indices.length / 3, 12)
  })

  test('缺省参数：target 取输入平均边长、iterations=5', () => {
    const input = weldedCube()
    const result = remeshMesh(input)
    const expectedAverage = edgeStats(input).mean
    assertClose(result.targetEdgeLength, expectedAverage, 1e-12, '缺省目标边长')
    assert.equal(result.iterations, 5)
    // 目标 = 平均边长时，12 个三角形已经落在 [0.8, 1.333]×target 区间，不需要细分。
    assert.equal(result.outputTriangles, 12)
    assert.equal(isManifold(result.mesh), true)
    assertClose(Math.abs(computeVolume(result.mesh)), 1, 0.01, '立方体体积')
  })

  test('确定性：同输入两次输出逐字节一致', () => {
    const first = remeshMesh(weldedCube(), { targetEdgeLength: 0.25 })
    const second = remeshMesh(weldedCube(), { targetEdgeLength: 0.25 })
    assert.equal(first.outputTriangles, second.outputTriangles)
    assert.deepEqual(first.mesh.positions, second.mesh.positions)
    assert.deepEqual(first.mesh.indices, second.mesh.indices)
    assert.deepEqual(first.warnings, second.warnings)
  })

  test('自动修复：按面展开的立方体（36 顶点）先焊接再重网格', () => {
    const result = remeshMesh(expandedCube(), { targetEdgeLength: 0.25 })
    assert.equal(result.inputTriangles, 12)
    assert.equal(result.warnings.length, 1)
    assert.ok(result.warnings[0]?.includes('修复'), `应有自动修复提示：${result.warnings[0]}`)
    assert.equal(isManifold(result.mesh), true)
    assertClose(Math.abs(computeVolume(result.mesh)), 1, 0.01, '焊接后立方体体积')
  })
})

describe('重网格：圆柱（256 三角形）', () => {
  test('增面：target 0.12 → 三角数增加、体积误差 <1%、流形', () => {
    const input = cylinderMesh(64)
    const inputVolume = Math.abs(computeVolume(input))
    const result = remeshMesh(input, { targetEdgeLength: 0.12 })
    assert.equal(result.inputTriangles, 256)
    assert.ok(
      result.outputTriangles > result.inputTriangles,
      `应加密：${result.inputTriangles} → ${result.outputTriangles}`,
    )
    assert.equal(isManifold(result.mesh), true)
    assert.equal(countNonManifoldEdges(result.mesh), 0)
    const relativeError = Math.abs(
      Math.abs(computeVolume(result.mesh)) - inputVolume,
    ) / inputVolume
    assert.ok(relativeError < 0.01, `体积相对误差 ${relativeError} 应 <1%`)
    const stats = edgeStats(result.mesh)
    assert.ok(
      stats.mean >= 0.12 * 0.75 && stats.mean <= 0.12 * 1.25,
      `平均边长 ${stats.mean} 应接近 0.12（±25%）`,
    )
    // 源网格保留（纯函数）。
    assert.equal(input.indices.length / 3, 256)
  })

  test('减面：target 0.22 → 三角数减少、流形；体积误差随曲率粗化增大（显式告警）', () => {
    const input = cylinderMesh(64)
    const inputVolume = Math.abs(computeVolume(input))
    const result = remeshMesh(input, { targetEdgeLength: 0.22 })
    assert.ok(
      result.outputTriangles < result.inputTriangles,
      `应减面：${result.inputTriangles} → ${result.outputTriangles}`,
    )
    assert.equal(isManifold(result.mesh), true)
    const relativeError = Math.abs(
      Math.abs(computeVolume(result.mesh)) - inputVolume,
    ) / inputVolume
    // 目标 0.22 只能把 64 边形圆周压到 ~14 边形，折面内接必然偏小（各向同性重网格
    // 的固有误差，不是实现缺陷）；这里断言它被限制在 5% 内并**显式告警**。
    assert.ok(relativeError < 0.05, `体积相对误差 ${relativeError} 应 <5%`)
    assert.ok(
      result.warnings.some((warning) => warning.includes('体积')),
      `体积误差超 1% 时必须告警，实际 ${JSON.stringify(result.warnings)}`,
    )
  })

  test('projectToSurface=false：形状漂移更大（选项确实生效）', () => {
    const input = cylinderMesh(64)
    const projected = remeshMesh(input, { targetEdgeLength: 0.12 })
    const drifted = remeshMesh(input, {
      targetEdgeLength: 0.12,
      projectToSurface: false,
    })
    assert.equal(isManifold(drifted.mesh), true)
    assert.notDeepEqual(drifted.mesh.positions, projected.mesh.positions)
    const projectedVolume = Math.abs(computeVolume(projected.mesh))
    const driftedVolume = Math.abs(computeVolume(drifted.mesh))
    assert.ok(
      driftedVolume < projectedVolume,
      `不投影应漂移更明显：${driftedVolume} 应 < ${projectedVolume}`,
    )
  })
})

describe('重网格：4×2 开口平面（preserveBoundary）', () => {
  test('边界保留：边界仍在 z=0、包围盒不收缩、无新增非流形边', () => {
    const input = gridPlane(4, 2)
    const result = remeshMesh(input, { targetEdgeLength: 0.5 })
    assert.equal(result.inputTriangles, 16)
    assert.ok(result.outputTriangles > result.inputTriangles)
    // 开口网格仍然开口，但边界不能被"补洞"或被非流形边污染。
    assert.equal(isManifold(result.mesh), false)
    assert.equal(countNonManifoldEdges(result.mesh), 0)
    const boundaryEdges = countBoundaryEdges(result.mesh)
    assert.ok(boundaryEdges > 0, '开口平面应保留边界')
    assert.deepEqual(boundaryZValues(result.mesh), [0])
    assert.deepEqual(computeBounds(result.mesh), { min: [0, 0, 0], max: [4, 2, 0] })
  })

  test('preserveBoundary=false：边界可以移动（与保留模式结果不同）', () => {
    const input = gridPlane(4, 2)
    const preserved = remeshMesh(input, { targetEdgeLength: 0.5 })
    const loose = remeshMesh(input, {
      targetEdgeLength: 0.5,
      preserveBoundary: false,
    })
    assert.equal(countNonManifoldEdges(loose.mesh), 0)
    assert.ok(countBoundaryEdges(loose.mesh) > 0)
    assert.notDeepEqual(computeBounds(loose.mesh), computeBounds(preserved.mesh))
  })
})

describe('重网格：错误与安全上限（不静默）', () => {
  test('畸形/空/全退化输入：可读的 mesh-invalid-parameter', () => {
    const malformed = expectMeshError('mesh-invalid-parameter', () =>
      remeshMesh(null as never),
    )
    assert.equal(malformed.field, 'mesh')

    const badIndices = expectMeshError('mesh-invalid-parameter', () =>
      remeshMesh({ ...weldedCube(), indices: 'not indices' } as never),
    )
    assert.equal(badIndices.field, 'mesh.indices')

    expectMeshError('mesh-invalid-parameter', () =>
      remeshMesh(buildMeshData([], [])),
    )
    expectMeshError('mesh-invalid-parameter', () =>
      remeshMesh(buildMeshData([0, 0, 0, 1, 0, 0], [])),
    )
    const onlyDegenerate = expectMeshError('mesh-invalid-parameter', () =>
      remeshMesh(buildMeshData([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 0, 1])),
    )
    assert.ok(onlyDegenerate.message.includes('有效三角形'))
  })

  test('targetEdgeLength：非有限 / 非正数显式拒绝', () => {
    for (const target of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const error = expectMeshError('mesh-invalid-parameter', () =>
        remeshMesh(weldedCube(), { targetEdgeLength: target }),
      )
      assert.equal(error.field, 'targetEdgeLength')
    }
    expectMeshError('mesh-invalid-parameter', () =>
      remeshMesh(weldedCube(), { targetEdgeLength: '0.25' as never }),
    )
  })

  test('iterations：必须是 1..100 的整数', () => {
    for (const iterations of [0, 1.5, 101]) {
      const error = expectMeshError('mesh-invalid-parameter', () =>
        remeshMesh(weldedCube(), { iterations }),
      )
      assert.equal(error.field, 'iterations')
    }
  })

  test('maxTriangles：参数校验 + 输入超限 + 细分超限都报 mesh-operation-failed', () => {
    for (const maxTriangles of [0, -1, 1.5]) {
      const error = expectMeshError('mesh-invalid-parameter', () =>
        remeshMesh(weldedCube(), { maxTriangles }),
      )
      assert.equal(error.field, 'maxTriangles')
    }
    const inputTooLarge = expectMeshError('mesh-operation-failed', () =>
      remeshMesh(weldedCube(), { maxTriangles: 10 }),
    )
    assert.ok(inputTooLarge.message.includes('已超过 maxTriangles'))
    const splitTooLarge = expectMeshError('mesh-operation-failed', () =>
      remeshMesh(weldedCube(), { targetEdgeLength: 0.25, maxTriangles: 20 }),
    )
    assert.ok(splitTooLarge.message.includes('maxTriangles'))
  })

  test('非流形输入（一条边 3 个面）拒绝为 mesh-not-manifold', () => {
    const error = expectMeshError('mesh-not-manifold', () =>
      remeshMesh(nonManifoldFan()),
    )
    assert.equal(error.field, 'mesh')
    assert.ok(error.message.includes('非流形边'))
  })
})

describe('重网格：目标面数（M2/P248）', () => {
  test('立方体按面数 96：换算目标边长、实际面数接近目标、源网格不被就地修改', () => {
    const input = weldedCube()
    const result = remeshMesh(input, { targetTriangleCount: 96 })
    assert.equal(result.targetTriangleCount, 96)
    // 面积 6、目标 96 → L = √(24/(√3·96)) ≈ 0.3799。
    assertClose(result.targetEdgeLength, Math.sqrt(24 / (Math.sqrt(3) * 96)), 1e-9, '换算边长')
    assert.ok(
      Math.abs(result.outputTriangles - 96) / 96 < 0.25,
      `实际面数 ${result.outputTriangles} 应接近 96`,
    )
    assert.ok(result.outputTriangles !== input.indices.length / 3, '面数应变化')
    assert.equal(isManifold(result.mesh), true)
    assert.deepEqual(validateMeshData(result.mesh), [])
    // 输入没被改：仍是 12 三角。
    assert.equal(input.indices.length / 3, 12)
    assert.equal(result.inputTriangles, 12)
  })

  test('平面按面数 64：正好落在目标上；边界仍在 z=0', () => {
    const result = remeshMesh(gridPlane(4, 2), { targetTriangleCount: 64 })
    assert.equal(result.targetTriangleCount, 64)
    assert.ok(
      Math.abs(result.outputTriangles - 64) / 64 < 0.25,
      `实际面数 ${result.outputTriangles} 应接近 64`,
    )
    assert.deepEqual(computeBounds(result.mesh), { min: [0, 0, 0], max: [4, 2, 0] })
    assert.ok(result.warnings.length === 0)
  })

  test('目标面数与目标边长互斥；面数必须是正整数', () => {
    const both = expectMeshError('mesh-invalid-parameter', () =>
      remeshMesh(weldedCube(), { targetTriangleCount: 100, targetEdgeLength: 0.25 }),
    )
    assert.equal(both.field, 'targetTriangleCount')
    for (const targetTriangleCount of [0, -1, 1.5, Number.NaN]) {
      const error = expectMeshError('mesh-invalid-parameter', () =>
        remeshMesh(weldedCube(), { targetTriangleCount }),
      )
      assert.equal(error.field, 'targetTriangleCount')
    }
  })
})

describe('重网格：性能（≤5000 三角形输入）', () => {
  test('50×50 平面（5000 三角形）在合理时间内完成并记录 ms', () => {
    const input = gridPlane(50, 50)
    assert.equal(input.indices.length / 3, 5000)
    const started = performance.now()
    const result = remeshMesh(input, { targetEdgeLength: 0.8 })
    const elapsed = performance.now() - started
    // 记录实测耗时（验收报告直接引用这行输出）。
    console.log(`[remesh] 5000 三角形 → ${result.outputTriangles}，耗时 ${elapsed.toFixed(1)} ms`)
    assert.ok(result.outputTriangles > 5000)
    assert.equal(countNonManifoldEdges(result.mesh), 0)
    assert.deepEqual(computeBounds(result.mesh), { min: [0, 0, 0], max: [50, 50, 0] })
    assert.ok(elapsed < 15_000, `5000 三角形重网格耗时 ${elapsed.toFixed(1)} ms，超过 15s 上限`)
  })
})
