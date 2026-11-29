import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import {
  DEFAULT_QUAD_REMESH_MAX_QUADS,
  QUAD_MESH_ISSUE_CODES,
  computeArea,
  computeVolume,
  isMeshKernelError,
  planQuadRemesh,
  quadMeshStats,
  triangulateQuadMesh,
  validateQuadMesh,
  validateQuadRemeshOptions,
} from './index.ts'
import type { MeshData, QuadMeshData } from './index.ts'
import { weldedCube } from './test-support.ts'

/**
 * 单位立方体的**真四边**网格（8 顶点 / 6 四边形）。
 *
 * 绕序全部外向，用来验证“四边 → 三角”不会翻面、体积仍为 1、每条边恰好 2 面。
 */
function quadCube(): QuadMeshData {
  const positions = Float32Array.from([
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
    0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
  ])
  const faceVertices = Uint32Array.from([
    0, 3, 2, 1, // 底（-Z）
    4, 5, 6, 7, // 顶（+Z）
    0, 1, 5, 4, // 前（-Y）
    3, 7, 6, 2, // 后（+Y）
    0, 4, 7, 3, // 左（-X）
    1, 2, 6, 5, // 右（+X）
  ])
  return {
    positions,
    faceOffsets: Uint32Array.from([0, 4, 8, 12, 16, 20, 24]),
    faceVertices,
  }
}

/** 2×2 的平面四边网格（9 顶点 / 4 四边形，8 条边界边）。 */
function quadGrid(): QuadMeshData {
  const positions: number[] = []
  for (let row = 0; row <= 2; row += 1) {
    for (let column = 0; column <= 2; column += 1) {
      positions.push(column, row, 0)
    }
  }
  return {
    positions: Float32Array.from(positions),
    faceOffsets: Uint32Array.from([0, 4, 8, 12, 16]),
    faceVertices: Uint32Array.from([
      0, 1, 4, 3,
      1, 2, 5, 4,
      3, 4, 7, 6,
      4, 5, 8, 7,
    ]),
  }
}

/** 一个平面五边形（1 个 n-gon；面积 3）。 */
function quadPentagon(): QuadMeshData {
  return {
    positions: Float32Array.from([0, 0, 0, 2, 0, 0, 2, 1, 0, 1, 2, 0, 0, 1, 0]),
    faceOffsets: Uint32Array.from([0, 5]),
    faceVertices: Uint32Array.from([0, 1, 2, 3, 4]),
  }
}

function issueCodes(mesh: unknown): readonly string[] {
  return validateQuadMesh(mesh).map((issue) => issue.code)
}

function expectMeshError(run: () => unknown): void {
  try {
    run()
  } catch (error) {
    assert.ok(isMeshKernelError(error), `期望 MeshKernelError，实际 ${String(error)}`)
    assert.equal(error.code, 'mesh-invalid-parameter')
    return
  }
  assert.fail('期望抛 mesh-invalid-parameter，实际成功')
}

describe('四边网格结构校验 validateQuadMesh', () => {
  test('合法立方体没有问题', () => {
    assert.deepEqual(validateQuadMesh(quadCube()), [])
    assert.deepEqual(validateQuadMesh(quadGrid()), [])
    assert.deepEqual(validateQuadMesh(quadPentagon()), [])
  })

  test('0 个面也是合法布局：faceOffsets=[0] 且 faceVertices 为空', () => {
    const empty: QuadMeshData = {
      positions: new Float32Array(0),
      faceOffsets: Uint32Array.from([0]),
      faceVertices: new Uint32Array(0),
    }
    assert.deepEqual(validateQuadMesh(empty), [])
  })

  test('null / 数组 / 缺字段不抛异常，报可读问题', () => {
    assert.deepEqual(issueCodes(null), ['quad-mesh-not-object'])
    assert.deepEqual(issueCodes([]), ['quad-mesh-not-object'])
    const missing = issueCodes({})
    assert.ok(missing.includes('quad-positions-type'))
    assert.ok(missing.includes('quad-face-offsets-type'))
    assert.ok(missing.includes('quad-face-vertices-type'))
  })

  test('faceOffsets 不单调 / 末端不符 / 首项不是 0', () => {
    const base = quadCube()
    const nonMonotonic = {
      ...base,
      faceOffsets: Uint32Array.from([0, 4, 3, 12, 16, 20, 24]),
    }
    assert.ok(issueCodes(nonMonotonic).includes('quad-face-offsets-monotonic'))

    const wrongEnd = {
      ...base,
      faceOffsets: Uint32Array.from([0, 4, 8, 12, 16, 20, 23]),
    }
    assert.ok(issueCodes(wrongEnd).includes('quad-face-offsets-end'))

    const wrongStart = {
      ...base,
      faceOffsets: Uint32Array.from([1, 4, 8, 12, 16, 20, 24]),
    }
    assert.ok(issueCodes(wrongStart).includes('quad-face-offsets-start'))
  })

  test('面大小越界（2 边 / 7 边）报 quad-face-size', () => {
    const base = quadCube()
    const bad = {
      ...base,
      faceOffsets: Uint32Array.from([0, 2, 8, 12, 16, 20, 24]),
      faceVertices: base.faceVertices,
    }
    assert.ok(issueCodes(bad).includes('quad-face-size'))
  })

  test('索引越界与面内重复顶点分别报问题', () => {
    const base = quadCube()
    const outOfRange = {
      ...base,
      faceVertices: Uint32Array.from([
        0, 3, 2, 1,
        4, 5, 6, 99,
        0, 1, 5, 4,
        3, 7, 6, 2,
        0, 4, 7, 3,
        1, 2, 6, 5,
      ]),
    }
    assert.ok(issueCodes(outOfRange).includes('quad-face-vertices-range'))

    const duplicate = {
      ...base,
      faceVertices: Uint32Array.from([
        0, 3, 2, 3,
        4, 5, 6, 7,
        0, 1, 5, 4,
        3, 7, 6, 2,
        0, 4, 7, 3,
        1, 2, 6, 5,
      ]),
    }
    assert.ok(issueCodes(duplicate).includes('quad-face-degenerate'))
  })

  test('非有限坐标报 quad-positions-non-finite，且不继续抛', () => {
    const base = quadCube()
    const positions = new Float32Array(base.positions)
    positions[4] = Number.NaN
    const bad = { ...base, positions }
    const codes = issueCodes(bad)
    assert.ok(codes.includes('quad-positions-non-finite'))
  })

  test('非 TypedArray 布局报类型码（畸形输入不崩）', () => {
    const codes = issueCodes({
      positions: [0, 0, 0],
      faceOffsets: [0],
      faceVertices: [0, 1, 2],
    })
    assert.deepEqual([...codes].sort(), [
      'quad-face-offsets-type',
      'quad-face-vertices-type',
      'quad-positions-type',
    ])
  })

  test('问题码表稳定（防止下游按码分支时漂移）', () => {
    assert.ok(QUAD_MESH_ISSUE_CODES.includes('quad-face-offsets-monotonic'))
    assert.ok(QUAD_MESH_ISSUE_CODES.includes('quad-face-size'))
    assert.equal(new Set(QUAD_MESH_ISSUE_CODES).size, QUAD_MESH_ISSUE_CODES.length)
  })
})

describe('四边网格质量统计 quadMeshStats', () => {
  test('闭合立方体：6 个四边面、12 条边、水密、8 个价 3 奇异点', () => {
    const stats = quadMeshStats(quadCube())
    assert.equal(stats.vertexCount, 8)
    assert.equal(stats.faceCount, 6)
    assert.equal(stats.quadCount, 6)
    assert.equal(stats.triangleCount, 0)
    assert.equal(stats.nGonCount, 0)
    assert.equal(stats.quadRatio, 1)
    assert.equal(stats.boundaryEdges, 0)
    assert.equal(stats.nonManifoldEdges, 0)
    assert.equal(stats.inconsistentEdges, 0)
    assert.equal(stats.isolatedVertices, 0)
    assert.equal(stats.boundaryVertexCount, 0)
    assert.equal(stats.interiorVertexCount, 8)
    assert.equal(stats.irregularInteriorVertices, 8)
    assert.equal(stats.irregularBoundaryVertices, 0)
    assert.equal(stats.watertight, true)
    assert.equal(stats.eulerCharacteristic, 2)
    assert.deepEqual(stats.valenceHistogram, [{ valence: 3, count: 8 }])
  })

  test('2×2 平面：8 条边界边、1 个内部价 4 顶点、边界顶点价 2/3 都规则', () => {
    const stats = quadMeshStats(quadGrid())
    assert.equal(stats.vertexCount, 9)
    assert.equal(stats.faceCount, 4)
    assert.equal(stats.quadCount, 4)
    assert.equal(stats.boundaryEdges, 8)
    assert.equal(stats.boundaryVertexCount, 8)
    assert.equal(stats.interiorVertexCount, 1)
    assert.equal(stats.irregularInteriorVertices, 0)
    assert.equal(stats.irregularBoundaryVertices, 0)
    assert.equal(stats.watertight, false)
    assert.equal(stats.manifold, true)
    assert.equal(stats.eulerCharacteristic, 1)
    assert.deepEqual(stats.valenceHistogram, [
      { valence: 2, count: 4 },
      { valence: 3, count: 4 },
      { valence: 4, count: 1 },
    ])
  })

  test('n-gon 计入 nGonCount，quadRatio 为 0（不是 NaN）', () => {
    const stats = quadMeshStats(quadPentagon())
    assert.equal(stats.faceCount, 1)
    assert.equal(stats.quadCount, 0)
    assert.equal(stats.triangleCount, 0)
    assert.equal(stats.nGonCount, 1)
    assert.equal(stats.quadRatio, 0)
    assert.equal(stats.boundaryEdges, 5)
    assert.equal(stats.boundaryVertexCount, 5)
    assert.equal(stats.irregularBoundaryVertices, 0)
    assert.equal(stats.eulerCharacteristic, 1)
  })

  test('孤立顶点不计入曲面 Euler 特征，但计入 isolatedVertices', () => {
    const cube = quadCube()
    const positions = new Float32Array(cube.positions.length + 3)
    positions.set(cube.positions)
    positions[cube.positions.length] = 9
    const stats = quadMeshStats({ ...cube, positions })
    assert.equal(stats.vertexCount, 9)
    assert.equal(stats.isolatedVertices, 1)
    assert.equal(stats.eulerCharacteristic, 2)
  })

  test('空网格：全部计数为 0，quadRatio 不为 NaN', () => {
    const stats = quadMeshStats({
      positions: new Float32Array(0),
      faceOffsets: Uint32Array.from([0]),
      faceVertices: new Uint32Array(0),
    })
    assert.equal(stats.faceCount, 0)
    assert.equal(stats.quadCount, 0)
    assert.equal(stats.quadRatio, 0)
    assert.equal(stats.boundaryEdges, 0)
    assert.equal(stats.eulerCharacteristic, 0)
    assert.equal(stats.watertight, true)
    assert.deepEqual(stats.valenceHistogram, [])
  })

  test('绕序不一致会被计入 inconsistentEdges，而不是非流形', () => {
    const base = quadCube()
    const faceVertices = Uint32Array.from(base.faceVertices)
    // 只翻转顶面的绕序：拓扑仍是 2 面一条边，但方向变成同向。
    faceVertices[4] = 7
    faceVertices[7] = 4
    const stats = quadMeshStats({ ...base, faceVertices })
    assert.equal(stats.nonManifoldEdges, 0)
    assert.ok(stats.inconsistentEdges > 0)
    assert.equal(stats.manifold, false)
    assert.equal(stats.watertight, false)
  })

  test('结构不合法时抛 mesh-invalid-parameter（统计不是校验器）', () => {
    expectMeshError(() => quadMeshStats({ ...quadCube(), faceOffsets: Uint32Array.from([0]) }))
  })
})

describe('四边网格转三角网格 triangulateQuadMesh', () => {
  test('立方体：6 四边形 → 12 三角，面积 6、体积 1、水密、法向单位化', () => {
    const mesh = triangulateQuadMesh(quadCube())
    assert.equal(mesh.indices.length / 3, 12)
    assert.equal(mesh.positions.length, 24)
    assert.equal(mesh.faceOfTriangle.length, 12)
    assert.ok(Math.abs(computeArea(mesh) - 6) < 1e-6)
    assert.ok(Math.abs(computeVolume(mesh) - 1) < 1e-6)
    for (let triangle = 0; triangle < 12; triangle += 1) {
      assert.equal(mesh.faceOfTriangle[triangle], 0)
    }
    for (let vertex = 0; vertex < 8; vertex += 1) {
      const x = mesh.normals[vertex * 3] ?? 0
      const y = mesh.normals[vertex * 3 + 1] ?? 0
      const z = mesh.normals[vertex * 3 + 2] ?? 0
      assert.ok(Math.abs(Math.hypot(x, y, z) - 1) < 1e-6)
    }
  })

  test('2×2 平面：保留 +Z 绕序与 8 条边界边', () => {
    const mesh = triangulateQuadMesh(quadGrid())
    assert.equal(mesh.indices.length / 3, 8)
    assert.ok(Math.abs(computeArea(mesh) - 4) < 1e-6)
    for (let vertex = 0; vertex < 9; vertex += 1) {
      assert.ok((mesh.normals[vertex * 3 + 2] ?? 0) > 0.999)
    }
    const edgeUse = new Map<string, number>()
    for (let triangle = 0; triangle < 8; triangle += 1) {
      const a = mesh.indices[triangle * 3] ?? 0
      const b = mesh.indices[triangle * 3 + 1] ?? 0
      const c = mesh.indices[triangle * 3 + 2] ?? 0
      for (const [x, y] of [[a, b], [b, c], [c, a]] as const) {
        const key = x < y ? `${x},${y}` : `${y},${x}`
        edgeUse.set(key, (edgeUse.get(key) ?? 0) + 1)
      }
    }
    let boundary = 0
    for (const count of edgeUse.values()) if (count === 1) boundary += 1
    assert.equal(boundary, 8)
  })

  test('五边形 → 3 个三角，面积与多边形面积一致', () => {
    const mesh = triangulateQuadMesh(quadPentagon())
    assert.equal(mesh.indices.length / 3, 3)
    assert.ok(Math.abs(computeArea(mesh) - 3) < 1e-6)
  })

  test('空网格 → 空三角网格', () => {
    const mesh = triangulateQuadMesh({
      positions: new Float32Array(0),
      faceOffsets: Uint32Array.from([0]),
      faceVertices: new Uint32Array(0),
    })
    assert.equal(mesh.positions.length, 0)
    assert.equal(mesh.indices.length, 0)
    assert.equal(mesh.normals.length, 0)
    assert.equal(mesh.faceOfTriangle.length, 0)
  })

  test('不修改输入，也不与输入共享 positions 缓冲', () => {
    const quad = quadCube()
    const before = Array.from(quad.positions)
    const mesh = triangulateQuadMesh(quad)
    assert.deepEqual(Array.from(quad.positions), before)
    assert.notEqual(mesh.positions, quad.positions)
    mesh.positions[0] = 42
    assert.equal(quad.positions[0], 0)
  })

  test('结构不合法时抛 mesh-invalid-parameter', () => {
    const bad = { ...quadCube(), faceOffsets: Uint32Array.from([0, 4]) }
    expectMeshError(() => triangulateQuadMesh(bad))
  })
})

describe('四边重网格参数校验 validateQuadRemeshOptions', () => {
  test('合法参数没有问题：给面数或给边长', () => {
    const byCount = validateQuadRemeshOptions({ targetQuadCount: 100 })
    assert.deepEqual(byCount, [])
    const byEdge = validateQuadRemeshOptions({
      targetEdgeLength: 0.5,
      adaptiveSize: 30,
      detectHardEdges: true,
      symmetryAxes: ['x', 'z'],
      preserveBoundaries: true,
      maxQuads: 1000,
      seed: 7,
    })
    assert.deepEqual(byEdge, [])
  })

  test('两个目标都不给 / 同时给都报问题', () => {
    const codes = (options: unknown): readonly string[] =>
      validateQuadRemeshOptions(options).map((issue) => issue.code)
    assert.deepEqual(codes({}), ['quad-remesh-target-missing'])
    assert.ok(codes({ targetQuadCount: 100, targetEdgeLength: 0.5 }).includes('quad-remesh-target-conflict'))
  })

  test('NaN / Infinity / 0 / 越界 / 错误类型都被报出，不抛异常', () => {
    const codes = (options: unknown): readonly string[] =>
      validateQuadRemeshOptions(options).map((issue) => issue.code)
    assert.ok(codes({ targetQuadCount: 0 }).includes('quad-remesh-target-quad-count'))
    assert.ok(codes({ targetQuadCount: 1.5 }).includes('quad-remesh-target-quad-count'))
    assert.ok(codes({ targetQuadCount: Number.NaN }).includes('quad-remesh-target-quad-count'))
    assert.ok(codes({ targetEdgeLength: 0 }).includes('quad-remesh-target-edge-length'))
    assert.ok(codes({ targetEdgeLength: Infinity }).includes('quad-remesh-target-edge-length'))
    assert.ok(codes({ targetQuadCount: 10, adaptiveSize: 101 }).includes('quad-remesh-adaptive-size'))
    assert.ok(codes({ targetQuadCount: 10, detectHardEdges: 'yes' }).includes('quad-remesh-hard-edges'))
    assert.ok(codes({ targetQuadCount: 10, preserveBoundaries: 1 }).includes('quad-remesh-preserve-boundaries'))
    assert.ok(codes({ targetQuadCount: 10, symmetryAxes: ['x', 'x', 'w'] }).includes('quad-remesh-symmetry-axes'))
    assert.ok(codes({ targetQuadCount: 10, maxQuads: 0 }).includes('quad-remesh-max-quads'))
    assert.ok(codes({ targetQuadCount: 10, seed: -1 }).includes('quad-remesh-seed'))
  })

  test('null / 数组参数报 not-object，而不是 TypeError', () => {
    assert.deepEqual(validateQuadRemeshOptions(null).map((issue) => issue.code), [
      'quad-remesh-options-not-object',
    ])
    assert.deepEqual(validateQuadRemeshOptions([]).map((issue) => issue.code), [
      'quad-remesh-options-not-object',
    ])
  })
})

describe('四边重网格目标规划 planQuadRemesh', () => {
  test('单位立方体按边长 0.5 m → 24 个四边形，换算一致', () => {
    const plan = planQuadRemesh(weldedCube(), { targetEdgeLength: 0.5 })
    assert.equal(plan.targetQuadCount, 24)
    assert.equal(plan.targetEdgeLength, 0.5)
    assert.ok(Math.abs(plan.surfaceArea - 6) < 1e-6)
    assert.deepEqual(plan.bounds?.min, [0, 0, 0])
    assert.deepEqual(plan.bounds?.max, [1, 1, 1])
    assert.equal(plan.maxQuads, DEFAULT_QUAD_REMESH_MAX_QUADS)
    assert.deepEqual(plan.warnings, [])
  })

  test('单位立方体按面数 24 → 边长 0.5 m（与上一条互逆）', () => {
    const plan = planQuadRemesh(weldedCube(), { targetQuadCount: 24 })
    assert.equal(plan.targetQuadCount, 24)
    assert.ok(Math.abs(plan.targetEdgeLength - 0.5) < 1e-9)
  })

  test('两个目标同时给 / 都不给 → mesh-invalid-parameter', () => {
    expectMeshError(() => planQuadRemesh(weldedCube(), { targetQuadCount: 24, targetEdgeLength: 0.5 }))
    expectMeshError(() => planQuadRemesh(weldedCube(), {}))
  })

  test('目标面数超预算时给 warning，不静默截断', () => {
    const plan = planQuadRemesh(weldedCube(), { targetQuadCount: 100, maxQuads: 10 })
    assert.equal(plan.targetQuadCount, 100)
    assert.equal(plan.warnings.length, 1)
    assert.ok(plan.warnings[0]?.includes('超过预算 10'))
  })

  test('目标边长过大时按 1 个面规划并提示，不产出 0 面', () => {
    const plan = planQuadRemesh(weldedCube(), { targetEdgeLength: 100 })
    assert.equal(plan.targetQuadCount, 1)
    assert.ok(plan.warnings.some((warning) => warning.includes('不足 1')))
    assert.ok(plan.warnings.some((warning) => warning.includes('包围盒对角线')))
  })

  test('表面积 ≤ 0 的退化网格被拒绝', () => {
    const degenerate: MeshData = {
      positions: Float32Array.from([0, 0, 0, 0, 0, 0, 0, 0, 0]),
      normals: new Float32Array(9),
      indices: Uint32Array.from([0, 1, 2]),
      faceOfTriangle: new Uint32Array(1),
      edges: [],
    }
    expectMeshError(() => planQuadRemesh(degenerate, { targetQuadCount: 10 }))
  })

  test('网格结构不合法时拒绝（不把坏索引带进后端）', () => {
    // 故意用缺字段对象模拟坏文档；断言的是 plan 先校验再运算，而不是 TypeError。
    expectMeshError(() => planQuadRemesh({} as unknown as MeshData, { targetQuadCount: 10 }))
  })
})
