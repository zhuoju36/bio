import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import {
  buildBoundaryCutter,
  checkWatertight,
  computeBounds,
  computeVolume,
  isManifold,
  isMeshKernelError,
  splitMeshByPlane,
  trimMeshByPlane,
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
  return {
    ...cube,
    positions,
    normals: new Float32Array(cube.normals),
  }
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

/** 平面四边形（z=0，两点 → 两三角），用于开放面片切割。 */
function quad(): MeshData {
  return {
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
    normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
    faceOfTriangle: new Uint32Array(2),
    edges: [],
  }
}

describe('平面切割 splitMeshByPlane', () => {
  test('立方体 z=0.5 切成两半：两侧都有切口、默认不封口、水密检查如实报告', () => {
    const cube = weldedCube()
    const result = splitMeshByPlane(cube, {
      origin: [0, 0, 0.5],
      normal: [0, 0, 1],
    })
    assert.equal(result.stats.inputTriangles, 12)
    assert.ok(result.stats.positiveTriangles > 0)
    assert.ok(result.stats.negativeTriangles > 0)
    // 切割后三角形只会变多（被切的面被拆开）；两侧合计必然大于输入。
    assert.ok(
      result.stats.positiveTriangles + result.stats.negativeTriangles >
        result.stats.inputTriangles,
    )
    // 立方体每个侧面由 2 个三角形组成，切割线在每个三角形上各有一段；
    // 因此切口共 8 段（4 个面 × 2），不是 4——这是三角化后的真实拓扑。
    assert.equal(result.stats.cutEdges, 8)
    assert.equal(result.stats.cutVertices, 8)
    assert.equal(result.stats.cappedLoops, 0)
    assert.equal(result.stats.positive.watertight, false)
    assert.equal(result.stats.negative.watertight, false)
    assert.equal(result.stats.positive.boundaryEdges, 8)
    assert.equal(result.stats.negative.boundaryEdges, 8)
    // 两侧都没有越过切平面。
    const positiveBounds = computeBounds(result.positive)
    const negativeBounds = computeBounds(result.negative)
    assert.ok(positiveBounds !== null && negativeBounds !== null)
    close(positiveBounds.min[2] ?? Number.NaN, 0.5)
    close(negativeBounds.max[2] ?? Number.NaN, 0.5)
    // 输入不被修改。
    assert.equal(cube.indices.length / 3, 12)
    close(computeVolume(cube), 1)
  })

  test('cap:true 只封切口：两侧都变成水密实体，体积各 0.5', () => {
    const result = splitMeshByPlane(
      weldedCube(),
      { origin: [0, 0, 0.5], normal: [0, 0, 1] },
      { cap: true },
    )
    assert.equal(result.stats.positive.watertight, true)
    assert.equal(result.stats.negative.watertight, true)
    assert.equal(result.stats.positive.boundaryEdges, 0)
    assert.equal(result.stats.negative.boundaryEdges, 0)
    assert.equal(result.stats.cappedLoops, 2, '两侧各封 1 个切口环')
    close(computeVolume(result.positive), 0.5)
    close(computeVolume(result.negative), 0.5)
    assert.equal(isManifold(result.positive), true)
    assert.equal(isManifold(result.negative), true)
  })

  test('切割不要求闭合：开放四边形也能切，切后两侧都带切口', () => {
    const result = splitMeshByPlane(quad(), {
      origin: [0.5, 0, 0],
      normal: [1, 0, 0],
    })
    assert.ok(result.stats.positiveTriangles > 0)
    assert.ok(result.stats.negativeTriangles > 0)
    assert.equal(result.stats.cutEdges, 2, '四边形两个三角形各贡献 1 条切口边')
    assert.equal(result.positive.indices.length % 3, 0)
    assert.equal(result.negative.indices.length % 3, 0)
  })

  test('平面完全在一侧：另一侧为空网格而不是报错', () => {
    const result = splitMeshByPlane(weldedCube(), {
      origin: [0, 0, 2],
      normal: [0, 0, 1],
    })
    assert.equal(result.stats.positiveTriangles, 0)
    assert.equal(result.stats.negativeTriangles, 12)
    assert.equal(result.stats.cutEdges, 0)
    assert.equal(computeBounds(result.positive), null)
    assert.equal(computeBounds(result.negative)?.min[2], 0)
  })

  test('平面穿过已有顶点：不产生 NaN、不重复面', () => {
    const result = splitMeshByPlane(
      weldedCube(),
      { origin: [0, 0, 0], normal: [0, 0, 1] },
      { cap: true },
    )
    // 底面与平面重合：整块立方体归正侧，负侧为空（不复制双份底面）。
    assert.equal(result.stats.negativeTriangles, 0)
    assert.equal(result.stats.positiveTriangles, 12)
    assert.equal(checkWatertight(result.positive).watertight, true)
    for (const value of result.positive.positions) assert.ok(Number.isFinite(value))
  })

  test('畸形平面/容差显式拒绝（mesh-invalid-parameter）', () => {
    expectMeshError('mesh-invalid-parameter', () =>
      splitMeshByPlane(weldedCube(), { origin: [0, 0, 0], normal: [0, 0, 0] }),
    )
    expectMeshError('mesh-invalid-parameter', () =>
      splitMeshByPlane(weldedCube(), { origin: [0, 0, Number.NaN], normal: [0, 0, 1] }),
    )
    expectMeshError('mesh-invalid-parameter', () =>
      splitMeshByPlane(weldedCube(), { origin: [0, 0, 0.5], normal: [0, 0, 1] }, {
        tolerance: -1,
      }),
    )
  })
})

describe('平面修剪 trimMeshByPlane', () => {
  test('保留正侧：只留 z≥0.5，被丢的一侧三角形数如实统计', () => {
    const result = trimMeshByPlane(weldedCube(), {
      origin: [0, 0, 0.5],
      normal: [0, 0, 1],
    })
    assert.equal(result.stats.mode, 'plane')
    assert.equal(result.stats.keepSide, 'positive')
    assert.equal(result.stats.beforeTriangles, 12)
    assert.equal(result.stats.removedTriangles, 2, '底面的 2 个三角形完全被丢弃')
    assert.equal(result.stats.cutEdges, 8)
    assert.equal(result.stats.watertight.watertight, false)
    const bounds = computeBounds(result.mesh)
    assert.ok(bounds !== null)
    close(bounds.min[2] ?? Number.NaN, 0.5)
    close(bounds.max[2] ?? Number.NaN, 1)
  })

  test('保留负侧 + 封口：水密实体，体积 0.5，封 1 个切口环', () => {
    const result = trimMeshByPlane(
      weldedCube(),
      { origin: [0, 0, 0.5], normal: [0, 0, 1] },
      { keepSide: 'negative', cap: true },
    )
    assert.equal(result.stats.keepSide, 'negative')
    assert.equal(result.stats.cappedLoops, 1)
    assert.equal(result.stats.watertight.watertight, true)
    assert.equal(result.stats.watertight.boundaryEdges, 0)
    close(computeVolume(result.mesh), 0.5)
    const bounds = computeBounds(result.mesh)
    assert.ok(bounds !== null)
    close(bounds.max[2] ?? Number.NaN, 0.5)
  })

  test('输入开放面片也能修剪；结果仍是开放面片', () => {
    const result = trimMeshByPlane(quad(), {
      origin: [0.5, 0, 0],
      normal: [1, 0, 0],
    })
    assert.ok(result.mesh.indices.length > 0)
    assert.equal(result.stats.watertight.watertight, false)
    const bounds = computeBounds(result.mesh)
    assert.ok(bounds !== null)
    close(bounds.min[0] ?? Number.NaN, 0.5)
  })

  test('keepSide 白名单与容差校验', () => {
    expectMeshError('mesh-invalid-parameter', () =>
      trimMeshByPlane(
        weldedCube(),
        { origin: [0, 0, 0.5], normal: [0, 0, 1] },
        { keepSide: 'both' as never },
      ),
    )
    expectMeshError('mesh-invalid-parameter', () =>
      trimMeshByPlane(
        weldedCube(),
        { origin: [0, 0, 0.5], normal: [0, 0, 1] },
        { tolerance: Number.POSITIVE_INFINITY },
      ),
    )
  })
})

describe('按边界修剪的切割体 buildBoundaryCutter', () => {
  test('矩形边界拉伸成闭合棱柱：流形、包围盒覆盖矩形、贯穿网格', () => {
    const cube = translatedCube([0, 0, 0])
    const result = buildBoundaryCutter(
      {
        closed: true,
        points: [
          [0, 0, 0],
          [0.5, 0, 0],
          [0.5, 1, 0],
          [0, 1, 0],
        ],
      },
      cube,
    )
    assert.equal(isManifold(result.cutter), true)
    assert.equal(result.planarityError, 0)
    const bounds = computeBounds(result.cutter)
    assert.ok(bounds !== null)
    close(bounds.min[0], 0)
    close(bounds.max[0], 0.5)
    close(bounds.min[1], 0)
    close(bounds.max[1], 1)
    // 拉伸高度 = 网格对角线 × 4（±2×对角线），必须盖住 z=0..1。
    assert.ok(bounds.min[2] <= -1)
    assert.ok(bounds.max[2] >= 2)
    assert.ok(computeVolume(result.cutter) > 0)
  })

  test('非闭合/共线/自交边界显式拒绝', () => {
    expectMeshError('mesh-invalid-parameter', () =>
      buildBoundaryCutter(
        { closed: false, points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]] },
        weldedCube(),
      ),
    )
    expectMeshError('mesh-invalid-parameter', () =>
      buildBoundaryCutter(
        { closed: true, points: [[0, 0, 0], [0.5, 0, 0], [1, 0, 0]] },
        weldedCube(),
      ),
    )
    expectMeshError('mesh-invalid-parameter', () =>
      buildBoundaryCutter(
        {
          closed: true,
          points: [
            [0, 0, 0],
            [1, 1, 0],
            [1, 0, 0],
            [0, 1, 0],
          ],
        },
        weldedCube(),
      ),
    )
  })

  test('非平面边界投影到最佳拟合平面并回报偏离', () => {
    const result = buildBoundaryCutter(
      {
        closed: true,
        points: [
          [0, 0, 0],
          [0.5, 0, 0.1],
          [0.5, 1, 0],
          [0, 1, 0],
        ],
      },
      weldedCube(),
    )
    assert.ok(result.planarityError > 0.001)
    assert.equal(isManifold(result.cutter), true)
  })
})
