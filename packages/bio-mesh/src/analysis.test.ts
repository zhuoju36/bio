/**
 * 网格只读分析纯函数测试（M5/P253）。
 *
 * 覆盖**能真的失败**的决策点，而不是只数行：
 *  - 高斯曲率的角亏总和在闭合可定向网格上恒为 4π（与三角化无关的不变量）；
 *  - 球面平均曲率≈1/R（外向），边界顶点不参与统计、值记 0；
 *  - 拔模角符号：+Z 拉拔下竖直面 0°、顶面 +90°、底面 −90°（倒扣 2 面）；
 *  - 单位立方体：体积 1、面积 6、质心 (0.5,0.5,0.5)、绕质心惯性矩 1/6；
 *    平移后惯性矩不变、质心跟着走（平行轴定理真的生效）；
 *  - 朝内立方体：有向体积 −1 且带 warning，惯性矩仍为正 1/6；
 *  - 开口平面：体积 0、边界边 8、warning 明说"不是实体"；
 *  - 非流形扇：边界边 6、非流形边 1，线段端点与坐标一致；
 *  - 坏参数（未知曲率种类、零拉拔方向、超范围容差）→ `mesh-invalid-parameter`
 *    且 field 精确。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import {
  analyzeMeshCurvature,
  analyzeMeshDraft,
  analyzeMeshEdges,
  buildMeshData,
  computeMeshStatistics,
} from './index.ts'
import type { MeshData } from './index.ts'
import { expectMeshError, gridPlane, inwardCube, nonManifoldFan, weldedCube } from './test-support.ts'

/** UV 球（半径 1；外向绕向：体积/平均曲率为正）。 */
function uvSphere(segments = 16, rings = 8, radius = 1): MeshData {
  const positions: number[] = [0, 0, radius]
  for (let ring = 1; ring < rings; ring += 1) {
    const phi = (ring / rings) * Math.PI
    const z = radius * Math.cos(phi)
    const r = radius * Math.sin(phi)
    for (let segment = 0; segment < segments; segment += 1) {
      const theta = (segment / segments) * Math.PI * 2
      positions.push(r * Math.cos(theta), r * Math.sin(theta), z)
    }
  }
  const bottom = positions.length / 3
  positions.push(0, 0, -radius)
  const indices: number[] = []
  // 顶盖：从极点看逆时针（外向）。
  for (let segment = 0; segment < segments; segment += 1) {
    const a = 1 + segment
    const b = 1 + ((segment + 1) % segments)
    indices.push(0, a, b)
  }
  for (let ring = 0; ring < rings - 2; ring += 1) {
    const base = 1 + ring * segments
    const next = base + segments
    for (let segment = 0; segment < segments; segment += 1) {
      const a = base + segment
      const b = base + ((segment + 1) % segments)
      const c = next + ((segment + 1) % segments)
      const d = next + segment
      indices.push(a, d, c, a, c, b)
    }
  }
  const base = 1 + (rings - 2) * segments
  for (let segment = 0; segment < segments; segment += 1) {
    const a = base + segment
    const b = base + ((segment + 1) % segments)
    indices.push(a, bottom, b)
  }
  return buildMeshData(positions, indices)
}

function close(actual: number, expected: number, tolerance = 1e-9, label = ''): void {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
    `${label} 期望 ${expected}（容差 ${tolerance}），实际 ${actual}`,
  )
}

describe('曲率（高斯/平均，离散近似）', () => {
  test('闭合球面总角亏恒为 4π，高斯曲率均值≈1/R²', () => {
    const sphere = uvSphere()
    const gaussian = analyzeMeshCurvature(sphere, 'gaussian')
    assert.equal(gaussian.vertexCount, 114)
    assert.equal(gaussian.triangleCount, 224)
    assert.equal(gaussian.boundaryVertices, 0)
    assert.equal(gaussian.interiorVertices, 114)
    close(gaussian.totalAngleDefect, Math.PI * 4, 1e-9, '总角亏')
    // 16×8 球面是粗网格：只要求均值落在 1/R² 的 ±20% 内。
    assert.ok(
      gaussian.mean > 0.8 && gaussian.mean < 1.2,
      `球面高斯曲率均值应≈1，实际 ${gaussian.mean}`,
    )
    assert.ok(gaussian.min > 0, '凸球面每个顶点的高斯曲率都为正')
  })

  test('立方体总角亏也是 4π（与三角化无关）', () => {
    const cube = weldedCube()
    const gaussian = analyzeMeshCurvature(cube, 'gaussian')
    close(gaussian.totalAngleDefect, Math.PI * 4, 1e-9, '立方体总角亏')
    assert.equal(gaussian.boundaryVertices, 0)
    for (const value of gaussian.values) assert.ok(Number.isFinite(value))
  })

  test('平均曲率：外向球面≈+1/R，边界顶点值记 0 且不计入统计', () => {
    const sphere = uvSphere()
    const mean = analyzeMeshCurvature(sphere, 'mean')
    assert.ok(
      mean.mean > 0.8 && mean.mean < 1.2,
      `球面平均曲率均值应≈1/R，实际 ${mean.mean}`,
    )
    assert.ok(mean.min > 0, `外向球面平均曲率为正，实际最小 ${mean.min}`)
    assert.equal(mean.totalAngleDefect, 0)

    const plane = gridPlane(2, 2)
    const planeMean = analyzeMeshCurvature(plane, 'mean')
    // 4×4? 2×2 方格：9 顶点里 8 个在边界上。
    assert.equal(planeMean.boundaryVertices, 8)
    assert.equal(planeMean.interiorVertices, 1)
    for (const value of planeMean.values) assert.ok(Number.isFinite(value))
  })

  test('未知曲率种类 → mesh-invalid-parameter + field=curvature', () => {
    const error = expectMeshError('mesh-invalid-parameter', () =>
      analyzeMeshCurvature(weldedCube(), 'both' as never),
    )
    assert.equal(error.field, 'curvature')
  })
})

describe('拔模角', () => {
  test('+Z 拉拔的立方体：竖直 8、水平 4、倒扣 2，范围 −90..90', () => {
    const draft = analyzeMeshDraft(weldedCube(), [0, 0, 1])
    assert.equal(draft.faceCount, 12)
    assert.equal(draft.values.length, 12)
    assert.equal(draft.verticalFaces, 8)
    assert.equal(draft.horizontalFaces, 4)
    assert.equal(draft.undercutFaces, 2)
    close(draft.min, -90, 1e-9, '最小拔模角')
    close(draft.max, 90, 1e-9, '最大拔模角')
    assert.deepEqual(draft.direction, [0, 0, 1])
  })

  test('拉拔方向自动单位化；换方向后倒扣面跟着换', () => {
    const cube = weldedCube()
    const vertical = analyzeMeshDraft(cube, [0, 0, 2])
    close(vertical.direction[2], 1)
    assert.equal(vertical.undercutFaces, 2)
    const sideways = analyzeMeshDraft(cube, [1, 0, 0])
    assert.equal(sideways.undercutFaces, 2)
    assert.equal(sideways.verticalFaces, 8)
    assert.equal(sideways.horizontalFaces, 4)
  })

  test('零拉拔方向与越界容差 → mesh-invalid-parameter + 精确 field', () => {
    const zero = expectMeshError('mesh-invalid-parameter', () =>
      analyzeMeshDraft(weldedCube(), [0, 0, 0]),
    )
    assert.equal(zero.field, 'direction')
    const tolerance = expectMeshError('mesh-invalid-parameter', () =>
      analyzeMeshDraft(weldedCube(), [0, 0, 1], 91),
    )
    assert.equal(tolerance.field, 'toleranceDeg')
  })
})

describe('网格统计（体积/面积/质心/惯性矩）', () => {
  test('单位立方体：体积 1、面积 6、质心 0.5、绕质心惯性矩 1/6', () => {
    const stats = computeMeshStatistics(weldedCube(), { includeInertia: true })
    assert.equal(stats.vertexCount, 8)
    assert.equal(stats.triangleCount, 12)
    assert.equal(stats.edgeCount, 18)
    assert.equal(stats.boundaryEdges, 0)
    assert.equal(stats.nonManifoldEdges, 0)
    close(stats.volume, 1, 1e-9, '有向体积')
    close(stats.absVolume, 1, 1e-9, '绝对体积')
    close(stats.area, 6, 1e-9, '表面积')
    assert.deepEqual(stats.bounds, { min: [0, 0, 0], max: [1, 1, 1] })
    assert.deepEqual(stats.areaCentroid, [0.5, 0.5, 0.5])
    assert.equal(stats.massProperties.watertight, true)
    close(stats.massProperties.mass, 1, 1e-9, '质量')
    assert.deepEqual(stats.massProperties.centroid, [0.5, 0.5, 0.5])
    const inertia = stats.massProperties.inertia
    assert.ok(inertia !== null)
    close(inertia.xx, 1 / 6, 1e-9, 'Ixx')
    close(inertia.yy, 1 / 6, 1e-9, 'Iyy')
    close(inertia.zz, 1 / 6, 1e-9, 'Izz')
    close(inertia.xy, 0, 1e-9, 'Ixy')
    close(inertia.xz, 0, 1e-9, 'Ixz')
    close(inertia.yz, 0, 1e-9, 'Iyz')
    assert.deepEqual(stats.warnings, [])
  })

  test('平移后的立方体：质心跟着走、绕质心惯性矩不变（平行轴定理）', () => {
    const cube = weldedCube()
    const shifted = buildMeshData(
      Float32Array.from(cube.positions, (value, index) =>
        value + (index % 3 === 0 ? 10 : index % 3 === 1 ? 20 : 30),
      ),
      cube.indices,
    )
    const stats = computeMeshStatistics(shifted, { includeInertia: true })
    assert.deepEqual(stats.massProperties.centroid, [10.5, 20.5, 30.5])
    assert.ok(stats.massProperties.inertia !== null)
    close(stats.massProperties.inertia.xx, 1 / 6, 1e-9, '平移后 Ixx')
    close(stats.massProperties.inertia.yy, 1 / 6, 1e-9, '平移后 Iyy')
    close(stats.massProperties.inertia.zz, 1 / 6, 1e-9, '平移后 Izz')
  })

  test('朝内立方体：有向体积 −1、带 warning，惯性矩仍为正 1/6', () => {
    const stats = computeMeshStatistics(inwardCube(), { includeInertia: true })
    close(stats.volume, -1, 1e-9, '朝内有向体积')
    close(stats.absVolume, 1, 1e-9, '朝内绝对体积')
    assert.ok(
      stats.warnings.some((warning) => warning.includes('有向体积为负')),
      '朝内网格必须明确提示方向',
    )
    assert.ok(stats.massProperties.inertia !== null)
    close(stats.massProperties.inertia.xx, 1 / 6, 1e-9, '朝内 Ixx')
  })

  test('开口平面：体积 0、边界边 8、warning 明说不是实体', () => {
    const stats = computeMeshStatistics(gridPlane(2, 2), { includeInertia: true })
    close(stats.volume, 0, 1e-12, '开口平面有向体积')
    close(stats.area, 4, 1e-9, '开口平面面积')
    assert.equal(stats.boundaryEdges, 8)
    assert.equal(stats.massProperties.centroid, null)
    assert.equal(stats.massProperties.inertia, null)
    assert.ok(stats.warnings.length >= 1)
    assert.ok(stats.warnings[0]?.includes('非闭合') === true)
    // 面积质心仍然有定义。
    assert.deepEqual(stats.areaCentroid, [1, 1, 0])
  })
})

describe('边界 / 非流形边（只读）', () => {
  test('开口平面：8 条边界边、0 条非流形边，线段端点与坐标一致', () => {
    const plane = gridPlane(2, 2)
    const analysis = analyzeMeshEdges(plane, { includeSegments: true })
    assert.equal(analysis.boundaryEdges, 8)
    assert.equal(analysis.nonManifoldEdges, 0)
    assert.equal(analysis.boundarySegments?.length, 8 * 6)
    assert.equal(analysis.nonManifoldSegments?.length, 0)
    for (const value of analysis.boundarySegments ?? []) {
      assert.ok(Number.isFinite(value))
    }
    // 边界边只在 z=0 平面上：每段两端 z 都是 0。
    const segments = analysis.boundarySegments ?? new Float32Array(0)
    for (let offset = 0; offset < segments.length; offset += 6) {
      close(segments[offset + 2] ?? Number.NaN, 0)
      close(segments[offset + 5] ?? Number.NaN, 0)
    }
  })

  test('非流形扇：6 条边界边 + 1 条非流形边，未请求线段时为 null', () => {
    const fan = nonManifoldFan()
    const analysis = analyzeMeshEdges(fan)
    assert.equal(analysis.boundaryEdges, 6)
    assert.equal(analysis.nonManifoldEdges, 1)
    assert.equal(analysis.boundarySegments, null)
    assert.equal(analysis.nonManifoldSegments, null)
    const withSegments = analyzeMeshEdges(fan, { includeSegments: true })
    assert.equal(withSegments.nonManifoldSegments?.length, 6)
  })

  test('闭合立方体没有边界/非流形边', () => {
    const analysis = analyzeMeshEdges(weldedCube(), { includeSegments: true })
    assert.equal(analysis.boundaryEdges, 0)
    assert.equal(analysis.nonManifoldEdges, 0)
  })
})
