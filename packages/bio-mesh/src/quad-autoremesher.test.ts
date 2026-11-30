import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import {
  AUTOREMESHER_WASM_BACKEND,
  DEFAULT_QUAD_REMESH_LIMITS,
  QUAD_REMESH_QUALITY_REFERENCE,
  createAutoRemesherQuadBackend,
  createQuadRemeshQualityReport,
  estimateQuadRemeshCost,
  isMeshKernelError,
  quadRemeshQualityWarnings,
} from './index.ts'
import type { AutoRemesherWasmModule, MeshData, QuadMeshData } from './index.ts'
import { weldedCube } from './test-support.ts'

/** 真四边单位立方体（8 顶点 / 6 四边形，外向）。 */
function quadCube(): QuadMeshData {
  const positions = Float32Array.from([
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
    0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
  ])
  const faceVertices = Uint32Array.from([
    0, 3, 2, 1,
    4, 5, 6, 7,
    0, 1, 5, 4,
    1, 2, 6, 5,
    2, 3, 7, 6,
    3, 0, 4, 7,
  ])
  return {
    positions,
    faceOffsets: Uint32Array.from([0, 4, 8, 12, 16, 20, 24]),
    faceVertices,
  }
}

/** 2×2 平面（两个三角）作为开放输入。 */
function openPlane(): MeshData {
  return {
    positions: Float32Array.from([0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0]),
    indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
    normals: new Float32Array(12),
    faceOfTriangle: new Uint32Array(2),
    edges: [],
  }
}

/** 2×2 平面四边网格（4 四边形 / 8 条边界边）。 */
function quadPlane(): QuadMeshData {
  const positions: number[] = []
  for (let row = 0; row <= 2; row += 1) {
    for (let column = 0; column <= 2; column += 1) positions.push(column, row, 0)
  }
  const faces = [0, 1, 4, 3, 1, 2, 5, 4, 3, 4, 7, 6, 4, 5, 8, 7]
  return {
    positions: Float32Array.from(positions),
    faceOffsets: Uint32Array.from([0, 4, 8, 12, 16]),
    faceVertices: Uint32Array.from(faces),
  }
}

/** 返回固定结果的假 wasm 模块；`calls` 用于断言“闸门拒绝时没有调 wasm”。 */
function fakeModule(output: unknown) {
  const calls: unknown[][] = []
  const module: AutoRemesherWasmModule = {
    remesh(...args: unknown[]) {
      calls.push(args)
      return output
    },
  }
  return { module, calls }
}

const cubeOutput = () => ({
  ...quadCube(),
  faceCount: 6,
  nonQuadFaceCount: 0,
  backend: AUTOREMESHER_WASM_BACKEND,
})

describe('AutoRemesher wasm 后端（P288）', () => {
  test('按目标边长重网格：保留四边拓扑、质量报告与后端标识', async () => {
    const fake = fakeModule(cubeOutput())
    const backend = createAutoRemesherQuadBackend({ module: fake.module })
    const result = await backend.remesh(weldedCube(), { targetEdgeLength: 1 })
    assert.equal(result.backend, AUTOREMESHER_WASM_BACKEND)
    assert.equal(result.quadMesh.faceOffsets.length - 1, 6)
    assert.equal(result.stats.quadCount, 6)
    assert.equal(result.stats.watertight, true)
    assert.equal(result.targetEdgeLength, 1)
    assert.equal(result.targetQuadCount, 6)
    assert.equal(result.quality.quadRatio, 1)
    assert.equal(result.quality.inputWatertight, true)
    assert.ok(result.quality.volumeError < 1e-6)
    assert.ok(result.quality.elapsedMs >= 0)
    assert.ok(result.quality.checks.length >= 4)
    // 目标三角数按上游口径 = 2 × 目标四边；模型类型 hard-surface = 1。
    assert.equal(fake.calls.length, 1)
    assert.equal(fake.calls[0]?.[2], 12)
    assert.equal(fake.calls[0]?.[4], 1)
  })

  test('超大输入在调 wasm 之前拒绝（零调用）', async () => {
    const fake = fakeModule(cubeOutput())
    const backend = createAutoRemesherQuadBackend({
      module: fake.module,
      limits: { maxInputTriangles: 10 },
    })
    await assert.rejects(
      () => backend.remesh(weldedCube(), { targetEdgeLength: 1 }),
      (error: unknown) => {
        assert.ok(isMeshKernelError(error))
        assert.equal(error.code, 'mesh-operation-failed')
        assert.match(error.message, /超过上限/)
        return true
      },
    )
    assert.equal(fake.calls.length, 0)
  })

  test('超目标面数预算拒绝；实际耗时超预算也拒绝结果', async () => {
    const fake = fakeModule(cubeOutput())
    const backend = createAutoRemesherQuadBackend({
      module: fake.module,
      limits: { maxTargetQuads: 2 },
    })
    await assert.rejects(
      () => backend.remesh(weldedCube(), { targetEdgeLength: 1 }),
      (error: unknown) => {
        assert.ok(isMeshKernelError(error))
        assert.match(error.message, /超过预算/)
        return true
      },
    )
    assert.equal(fake.calls.length, 0)

    const ticks = [100, 100 + 50_000]
    let index = 0
    const timed = createAutoRemesherQuadBackend({
      module: fakeModule(cubeOutput()).module,
      limits: { maxDurationMs: 20_000 },
      now: () => ticks[index++] ?? 0,
    })
    // 预估耗时（6 × 2.12 ms）不会先触发闸门，只有实测超时。
    await assert.rejects(
      () => timed.remesh(weldedCube(), { targetEdgeLength: 1 }),
      (error: unknown) => {
        assert.ok(isMeshKernelError(error))
        assert.match(error.message, /超过预算 20000 ms/)
        return true
      },
    )
  })

  test('后端空结果 / 结构不合法：报 mesh-operation-failed', async () => {
    const nullBackend = createAutoRemesherQuadBackend({
      module: fakeModule(null).module,
    })
    await assert.rejects(
      () => nullBackend.remesh(weldedCube(), { targetEdgeLength: 1 }),
      (error: unknown) => isMeshKernelError(error) && /返回空结果/.test(error.message),
    )

    const bad = quadCube()
    const badFaces = Uint32Array.from([0, 3, 2, 1, 4, 5, 6, 7])
    const badOutput = {
      positions: bad.positions,
      faceOffsets: Uint32Array.from([0, 8]),
      faceVertices: badFaces,
      faceCount: 1,
      nonQuadFaceCount: 1,
    }
    const badBackend = createAutoRemesherQuadBackend({
      module: fakeModule(badOutput).module,
    })
    await assert.rejects(
      () => badBackend.remesh(weldedCube(), { targetEdgeLength: 1 }),
      (error: unknown) => {
        assert.ok(isMeshKernelError(error))
        assert.match(error.message, /结构不合法/)
        return true
      },
    )
  })

  test('参数不合法（没给目标）由 planQuadRemesh 先拒绝', async () => {
    const fake = fakeModule(cubeOutput())
    const backend = createAutoRemesherQuadBackend({ module: fake.module })
    await assert.rejects(
      () => backend.remesh(weldedCube(), {}),
      (error: unknown) => {
        assert.ok(isMeshKernelError(error))
        assert.equal(error.code, 'mesh-invalid-parameter')
        return true
      },
    )
    assert.equal(fake.calls.length, 0)
  })

  test('成本预估：常量与 P260 实测同量级', () => {
    const plan = {
      targetQuadCount: 1000,
      targetEdgeLength: 0.1,
      surfaceArea: 10,
      bounds: null,
      maxQuads: 2_000_000,
      warnings: [],
    }
    const estimate = estimateQuadRemeshCost(weldedCube(), plan)
    assert.equal(estimate.inputTriangles, 12)
    assert.ok(Math.abs(estimate.estimatedMs - 2120) < 1e-6)
    assert.deepEqual(estimate.failures, [])
    assert.equal(DEFAULT_QUAD_REMESH_LIMITS.maxInputTriangles, 200_000)
  })
})

describe('四边重网格质量报告（P288）', () => {
  test('闭合立方体：覆盖/水密/体积通过，角点奇异点如实报告', () => {
    const output = quadCube()
    const plan = {
      targetQuadCount: 6,
      targetEdgeLength: 1,
      surfaceArea: 6,
      bounds: null,
      maxQuads: 2_000_000,
      warnings: [],
    }
    const report = createQuadRemeshQualityReport({
      input: weldedCube(),
      output,
      plan,
      backend: AUTOREMESHER_WASM_BACKEND,
      elapsedMs: 12,
      rawFaceCount: 6,
      rawNonQuadFaceCount: 0,
    })
    assert.equal(report.inputWatertight, true)
    assert.equal(report.quadRatio, 1)
    assert.equal(report.faceLoss, 0)
    assert.ok(report.checks.some((check) => check.id === 'volume' && check.pass))
    assert.ok(report.checks.some((check) => check.id === 'watertight' && check.pass))
    // 立方体 8 个角都是 3 价顶点：四边立方体在角点必然有奇异点（数学事实），
    // 报告必须如实标出，而不是把“全是四边面”说成“没有奇异点”。
    const irregular = report.checks.find((check) => check.id === 'irregular-interior')
    assert.equal(irregular?.pass, false)
    assert.ok(
      quadRemeshQualityWarnings(report).some((warning) => warning.includes('内部奇异点')),
    )
  })

  test('开放平面：用边界/面积检查，不拿体积做判据', () => {
    const report = createQuadRemeshQualityReport({
      input: openPlane(),
      output: quadPlane(),
      plan: {
        targetQuadCount: 4,
        targetEdgeLength: 1,
        surfaceArea: 4,
        bounds: null,
        maxQuads: 2_000_000,
        warnings: [],
      },
      backend: AUTOREMESHER_WASM_BACKEND,
      elapsedMs: 5,
    })
    assert.equal(report.inputWatertight, false)
    assert.equal(report.checks.some((check) => check.id === 'volume'), false)
    assert.equal(report.checks.some((check) => check.id === 'boundary'), true)
    assert.equal(report.boundaryEdges, 8)
    assert.ok(report.inputBoundaryEdgeLength > 0)
    // 2×2 平面：输入 4 m²、输出 4 m²，面积偏差应为 0。
    assert.ok(report.areaError < 1e-6)
    assert.ok(QUAD_REMESH_QUALITY_REFERENCE.maxBoundaryDeviation > 0)
  })

  test('质量超线只给警告，不抛异常', () => {
    // 3 个四边 + 6 个三角覆盖同一立方体：四边覆盖率 1/3，故意低于参考线。
    const positions = quadCube().positions
    const faceVertices = Uint32Array.from([
      0, 3, 2, 1,
      4, 5, 6, 7,
      0, 1, 5, 4,
      1, 2, 6,
      1, 6, 5,
      2, 3, 7,
      2, 7, 6,
      3, 0, 4,
      3, 4, 7,
    ])
    const mixed: QuadMeshData = {
      positions,
      faceOffsets: Uint32Array.from([0, 4, 8, 12, 15, 18, 21, 24, 27, 30]),
      faceVertices,
    }
    const report = createQuadRemeshQualityReport({
      input: weldedCube(),
      output: mixed,
      plan: {
        targetQuadCount: 6,
        targetEdgeLength: 1,
        surfaceArea: 6,
        bounds: null,
        maxQuads: 2_000_000,
        warnings: [],
      },
      backend: AUTOREMESHER_WASM_BACKEND,
      elapsedMs: 1,
      rawFaceCount: 5,
      rawNonQuadFaceCount: 1,
    })
    const warnings = quadRemeshQualityWarnings(report)
    assert.ok(warnings.some((warning) => warning.includes('四边覆盖率')))
    assert.ok(warnings.some((warning) => warning.includes('丢面')))
    // 报告不抛异常：质量超线只变成警告文字。
    assert.equal(report.quadRatio, 1 / 3)
    assert.equal(report.faceLoss, 4)
  })
})
