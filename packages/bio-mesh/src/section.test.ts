import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { isMeshKernelError, sectionMeshByPlane } from './index.ts'
import type { MeshData } from './index.ts'
import { cylinderMesh, expectMeshError, weldedCube } from './test-support.ts'

function close(actual: number, expected: number, tolerance = 1e-6): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${expected}，实际 ${actual}（容差 ${tolerance}）`,
  )
}

/** 单个三角形：跨过 z=0 平面。 */
function crossingTriangle(): MeshData {
  return {
    positions: Float32Array.from([0, 0, -1, 1, 0, 1, 0, 1, 1]),
    normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: Uint32Array.from([0, 1, 2]),
    faceOfTriangle: new Uint32Array(1),
    edges: [],
  }
}

describe('sectionMeshByPlane', () => {
  test('单个三角形被切：1 段，长度 = 0.7071，开放链', () => {
    const section = sectionMeshByPlane(crossingTriangle(), { origin: [0, 0, 0], normal: [0, 0, 1] })
    assert.equal(section.segmentCount, 1)
    assert.equal(section.pointCount, 2)
    close(section.totalLength, Math.SQRT1_2)
    assert.equal(section.closedLoopCount, 0)
    assert.equal(section.openChainCount, 1)
    assert.equal(section.coplanarTriangles, 0)
    assert.ok(section.bounds !== null)
    close(section.bounds?.min[2] ?? Number.NaN, 0)
    close(section.bounds?.max[2] ?? Number.NaN, 0)
  })

  test('立方体 z=0.5：8 段（每侧 2 段）、周长 4、1 个闭合环', () => {
    const section = sectionMeshByPlane(weldedCube(), { origin: [0, 0, 0.5], normal: [0, 0, 1] })
    // 每个侧面被对角线分成两个三角形，各贡献半条水平线段 → 8 段、8 个端点。
    assert.equal(section.segmentCount, 8)
    assert.equal(section.pointCount, 8)
    close(section.totalLength, 4)
    assert.equal(section.closedLoopCount, 1)
    assert.equal(section.openChainCount, 0)
    assert.equal(section.coplanarTriangles, 0)
  })

  test('立方体 x=0.5：与 z=0.5 同值（法向换轴不影响口径）', () => {
    const section = sectionMeshByPlane(weldedCube(), { origin: [0.5, 0, 0], normal: [1, 0, 0] })
    assert.equal(section.segmentCount, 8)
    close(section.totalLength, 4)
    assert.equal(section.closedLoopCount, 1)
  })

  test('平面与底面共面：共面三角形只计数，轮廓 = 底边周长', () => {
    const section = sectionMeshByPlane(weldedCube(), { origin: [0, 0, 0], normal: [0, 0, 1] })
    // 底面 2 个三角形共面；4 个侧面各贡献 1 段（底边）。
    assert.equal(section.coplanarTriangles, 2)
    assert.equal(section.segmentCount, 4)
    close(section.totalLength, 4)
    assert.equal(section.closedLoopCount, 1)
  })

  test('圆柱 z=0.5：1 个闭合环，周长 ≈ π（离散多边形略短）', () => {
    const section = sectionMeshByPlane(cylinderMesh(64), { origin: [0, 0, 0.5], normal: [0, 0, 1] })
    assert.equal(section.closedLoopCount, 1)
    assert.equal(section.openChainCount, 0)
    // 侧面是 64 个四边形（每个 2 个三角形），水平切口总长 = 内接 64 边形周长
    // = 64 · sin(π/64) ≈ 3.14033；它比 π 略短，正是"离散网格近似"的口径。
    close(section.totalLength, 64 * Math.sin(Math.PI / 64), 1e-6)
    assert.equal(section.segmentCount, 128)
  })

  test('平面不穿过网格：0 段、包围盒 null', () => {
    const section = sectionMeshByPlane(weldedCube(), { origin: [0, 0, 2], normal: [0, 0, 1] })
    assert.equal(section.segmentCount, 0)
    assert.equal(section.pointCount, 0)
    assert.equal(section.totalLength, 0)
    assert.equal(section.bounds, null)
    assert.equal(section.closedLoopCount, 0)
    assert.equal(section.openChainCount, 0)
  })

  test('空网格：0 段，不抛', () => {
    const section = sectionMeshByPlane(
      {
        positions: Float32Array.from([]),
        indices: Uint32Array.from([]),
      },
      { origin: [0, 0, 0], normal: [0, 0, 1] },
    )
    assert.equal(section.segmentCount, 0)
    assert.equal(section.pointCount, 0)
    assert.equal(section.bounds, null)
  })

  test('平面法向不必归一：结果与单位法向一致', () => {
    const unit = sectionMeshByPlane(weldedCube(), { origin: [0, 0, 0.5], normal: [0, 0, 1] })
    const scaled = sectionMeshByPlane(weldedCube(), { origin: [0, 0, 0.5], normal: [0, 0, 7] })
    assert.equal(scaled.segmentCount, unit.segmentCount)
    close(scaled.totalLength, unit.totalLength)
    assert.equal(scaled.plane.normal[2], 1)
  })

  test('畸形平面：mesh-invalid-parameter（零法向/缺字段/NaN）', () => {
    expectMeshError('mesh-invalid-parameter', () =>
      sectionMeshByPlane(weldedCube(), { origin: [0, 0, 0], normal: [0, 0, 0] }),
    )
    expectMeshError('mesh-invalid-parameter', () =>
      sectionMeshByPlane(weldedCube(), { origin: [0, 0, 0] }),
    )
    expectMeshError('mesh-invalid-parameter', () =>
      sectionMeshByPlane(weldedCube(), { origin: [0, 0, Number.NaN], normal: [0, 0, 1] }),
    )
    expectMeshError('mesh-invalid-parameter', () => sectionMeshByPlane(weldedCube(), null))
  })

  test('越界索引/畸形坐标只跳过该三角形，不抛', () => {
    const mesh: MeshData = {
      positions: Float32Array.from([0, 0, -1, 1, 0, 1, 0, 1, 1]),
      normals: new Float32Array(9),
      indices: Uint32Array.from([0, 1, 9]),
      faceOfTriangle: new Uint32Array(1),
      edges: [],
    }
    const section = sectionMeshByPlane(mesh, { origin: [0, 0, 0], normal: [0, 0, 1] })
    assert.equal(section.segmentCount, 0)
    assert.ok(isMeshKernelError(expectMeshError('mesh-invalid-parameter', () => sectionMeshByPlane(mesh, 'x'))))
  })
})
