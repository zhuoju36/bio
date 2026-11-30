import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import {
  QUAD_PROBE_FIXTURE_IDS,
  QUAD_PROBE_GATE_THRESHOLDS,
  computeArea,
  computeVolume,
  countBoundaryEdges,
  countNonManifoldEdges,
  createQuadProbeFixture,
  createQuadProbeFixtures,
  evaluateQuadProbeGate,
  measureQuadProbe,
  sameQuadMesh,
  validateMeshData,
  writePolygonObj,
} from './index.ts'
import type { MeshData, QuadMeshData } from './index.ts'
import { weldedCube } from './test-support.ts'

/** 单位立方体的真四边网格（8 顶点 / 6 四边形，外向）。 */
function quadCube(): QuadMeshData {
  return {
    positions: Float32Array.from([
      0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
      0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
    ]),
    faceVertices: Uint32Array.from([
      0, 3, 2, 1,
      4, 5, 6, 7,
      0, 1, 5, 4,
      3, 7, 6, 2,
      0, 4, 7, 3,
      1, 2, 6, 5,
    ]),
    faceOffsets: Uint32Array.from([0, 4, 8, 12, 16, 20, 24]),
  }
}

/** 2×2 m 的四边网格（9 顶点 / 4 四边形，面积 4、周长 8）。 */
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

function closedGateChecks(metrics: ReturnType<typeof measureQuadProbe>): Map<string, boolean> {
  return new Map(
    evaluateQuadProbeGate(metrics, 'closed').checks.map((item) => [item.id, item.pass] as const),
  )
}

describe('建筑构件夹具（纯 TS，不依赖 wasm）', () => {
  test('夹具 id 顺序稳定，五个夹具都能生成合法三角网格', () => {
    assert.deepEqual(
      createQuadProbeFixtures().map((fixture) => fixture.id),
      [...QUAD_PROBE_FIXTURE_IDS],
    )
    for (const fixture of createQuadProbeFixtures()) {
      assert.deepEqual(validateMeshData(fixture.mesh), [], `${fixture.id} 结构不合法`)
      assert.equal(
        countBoundaryEdges(fixture.mesh),
        fixture.kind === 'closed' ? 0 : 4,
        `${fixture.id} 边界边数不符`,
      )
      assert.equal(countNonManifoldEdges(fixture.mesh), 0, `${fixture.id} 不应有非流形边`)
    }
  })

  test('带窗洞墙板：体积 1.952 m³、面积 23.52 m²（洞口被扣掉）', () => {
    const fixture = createQuadProbeFixture('wall-with-opening')
    assert.equal(fixture.kind, 'closed')
    assert.ok(Math.abs(computeVolume(fixture.mesh) - 1.952) < 1e-5)
    assert.ok(Math.abs(computeArea(fixture.mesh) - 23.52) < 1e-4)
  })

  test('L 形墙：体积 4.68 m³、面积 51.12 m²（凹角不是两个盒子叠加）', () => {
    const fixture = createQuadProbeFixture('l-wall')
    assert.ok(Math.abs(computeVolume(fixture.mesh) - 4.68) < 1e-5)
    assert.ok(Math.abs(computeArea(fixture.mesh) - 51.12) < 1e-4)
  })

  test('薄壁箱体：体积 0.271 m³、面积 10.86 m²（内腔面是材料反面）', () => {
    const fixture = createQuadProbeFixture('thin-wall-box')
    const volume = computeVolume(fixture.mesh)
    // 若内腔面没有翻回，有向体积会变成 1 + 0.729 = 1.729，这条断言就是防它。
    assert.ok(Math.abs(volume - 0.271) < 1e-5, `体积 = ${volume}`)
    assert.ok(Math.abs(computeArea(fixture.mesh) - 10.86) < 1e-4)
  })

  test('开口平面：面积 4 m²、4 条边界边（用于量边界改写）', () => {
    const fixture = createQuadProbeFixture('open-plane')
    assert.equal(fixture.kind, 'open')
    assert.ok(Math.abs(computeArea(fixture.mesh) - 4) < 1e-6)
    assert.equal(countBoundaryEdges(fixture.mesh), 4)
  })

  test('单位立方体回归：体积 1 m³、面积 6 m²', () => {
    const fixture = createQuadProbeFixture('unit-cube')
    assert.ok(Math.abs(computeVolume(fixture.mesh) - 1) < 1e-6)
    assert.ok(Math.abs(computeArea(fixture.mesh) - 6) < 1e-6)
  })
})

describe('measureQuadProbe 指标口径', () => {
  test('单位立方体 → 四边立方体：面数/边长/体积/结构全部可复核', () => {
    const input: MeshData = weldedCube()
    const metrics = measureQuadProbe({
      input,
      output: quadCube(),
      backend: 'test-quad-cube',
      requestedQuadCount: 6,
      targetTriangleCount: 12,
      targetEdgeLength: 1,
      elapsedMs: 1,
      rawFaceCount: 6,
      rawNonQuadFaceCount: 0,
    })
    assert.deepEqual(metrics.validationIssues, [])
    assert.equal(metrics.stats?.faceCount, 6)
    assert.equal(metrics.quadRatio, 1)
    assert.equal(metrics.faceLoss, 0)
    assert.equal(metrics.targetDeviation, 0)
    assert.ok(Math.abs(metrics.meanEdgeLength - 1) < 1e-6)
    assert.ok(Math.abs(metrics.edgeLengthDeviation) < 1e-6)
    assert.ok(Math.abs(metrics.volume - 1) < 1e-6)
    assert.ok(Math.abs(metrics.volumeError) < 1e-6)
    assert.equal(metrics.irregularInteriorRatio, 1)
    assert.deepEqual(metrics.faceSizeHistogram, [{ size: 4, count: 6 }])
  })

  test('边界总长与包围盒对角线偏差：输出与输入一致时为 0', () => {
    const input = createQuadProbeFixture('open-plane').mesh
    const metrics = measureQuadProbe({
      input,
      output: quadGrid(),
      backend: 'test-grid',
      requestedQuadCount: 4,
      targetTriangleCount: 8,
      targetEdgeLength: 1,
      elapsedMs: 1,
      rawFaceCount: 4,
      rawNonQuadFaceCount: 0,
    })
    assert.ok(Math.abs(metrics.boundaryEdgeLength - 8) < 1e-6)
    assert.ok(Math.abs(metrics.inputBoundaryEdgeLength - 8) < 1e-6)
    assert.equal(metrics.boundaryDeviation, 0)
    assert.ok(Math.abs(metrics.areaError) < 1e-6)
  })

  test('结构不合法时 stats=null，但仍如实报面大小分布与问题码', () => {
    const input: MeshData = weldedCube()
    const metrics = measureQuadProbe({
      input,
      output: {
        positions: Float32Array.from([
          0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0.5, 1.5, 0, -0.5, 1.5, 0, 0.5, 2, 0,
        ]),
        faceOffsets: Uint32Array.from([0, 7]),
        faceVertices: Uint32Array.from([0, 1, 2, 3, 4, 5, 6]),
      },
      backend: 'test-bad',
      requestedQuadCount: 1,
      targetTriangleCount: 2,
      targetEdgeLength: 1,
      elapsedMs: 1,
      rawFaceCount: 1,
      rawNonQuadFaceCount: 1,
    })
    assert.equal(metrics.stats, null)
    assert.ok(metrics.validationIssues.some((issue) => issue.code === 'quad-face-size'))
    assert.deepEqual(metrics.faceSizeHistogram, [{ size: 7, count: 1 }])
    const gate = evaluateQuadProbeGate(metrics, 'closed')
    assert.equal(gate.pass, false)
    const checks = new Map(gate.checks.map((item) => [item.id, item.pass] as const))
    assert.equal(checks.get('structure'), false)
    assert.equal(checks.get('face-size'), false)
    assert.equal(checks.get('watertight'), false)
    assert.equal(checks.get('quad-ratio'), false)
  })

  test('后端丢面会被 faceLoss 抓到，不让“缺面”通过门槛', () => {
    const metrics = measureQuadProbe({
      input: weldedCube(),
      output: quadCube(),
      backend: 'test-drop',
      requestedQuadCount: 6,
      targetTriangleCount: 12,
      targetEdgeLength: 1,
      elapsedMs: 1,
      rawFaceCount: 7,
      rawNonQuadFaceCount: 0,
    })
    assert.equal(metrics.faceLoss, -1)
    assert.equal(closedGateChecks(metrics).get('no-face-loss'), false)
  })

  test('非四边面计数与后端一致才算保留（三角面不被悄悄丢掉）', () => {
    const cube = quadCube()
    const faceVertices = Uint32Array.from([...cube.faceVertices, 0, 1, 2])
    const faceOffsets = Uint32Array.from([...cube.faceOffsets, 27])
    const output: QuadMeshData = { ...cube, faceVertices, faceOffsets }
    const base = {
      input: weldedCube(),
      output,
      backend: 'test-tri',
      requestedQuadCount: 6,
      targetTriangleCount: 12,
      targetEdgeLength: 1,
      elapsedMs: 1,
    } as const
    const preserved = evaluateQuadProbeGate(
      measureQuadProbe({ ...base, rawFaceCount: 7, rawNonQuadFaceCount: 1 }),
      'closed',
    )
    assert.equal(
      preserved.checks.find((item) => item.id === 'keep-non-quads')?.pass,
      true,
    )
    const dropped = evaluateQuadProbeGate(
      measureQuadProbe({ ...base, rawFaceCount: 7, rawNonQuadFaceCount: 0 }),
      'closed',
    )
    assert.equal(
      dropped.checks.find((item) => item.id === 'keep-non-quads')?.pass,
      false,
    )
  })
})

describe('evaluateQuadProbeGate 门槛', () => {
  test('阈值与 p252 §11 一致（防止脚本/报告漂移）', () => {
    assert.equal(QUAD_PROBE_GATE_THRESHOLDS.minQuadRatio, 0.9)
    assert.equal(QUAD_PROBE_GATE_THRESHOLDS.maxIrregularInteriorRatio, 0.05)
    assert.equal(QUAD_PROBE_GATE_THRESHOLDS.maxTargetDeviation, 0.25)
    assert.equal(QUAD_PROBE_GATE_THRESHOLDS.maxEdgeLengthDeviation, 0.2)
    assert.equal(QUAD_PROBE_GATE_THRESHOLDS.maxClosedVolumeError, 0.02)
    assert.equal(QUAD_PROBE_GATE_THRESHOLDS.maxOpenAreaError, 0.02)
    assert.equal(QUAD_PROBE_GATE_THRESHOLDS.maxOpenBoundaryDeviation, 0.01)
    assert.equal(QUAD_PROBE_GATE_THRESHOLDS.maxPer100kQuadsMs, 20_000)
  })

  test('几何质量合格的开放平面通过全部门槛', () => {
    const input = createQuadProbeFixture('open-plane').mesh
    const gate = evaluateQuadProbeGate(
      measureQuadProbe({
        input,
        output: quadGrid(),
        backend: 'test-grid',
        requestedQuadCount: 4,
        targetTriangleCount: 8,
        targetEdgeLength: 1,
        elapsedMs: 1,
        rawFaceCount: 4,
        rawNonQuadFaceCount: 0,
      }),
      'open',
    )
    assert.deepEqual(
      gate.checks.filter((item) => !item.pass).map((item) => item.id),
      [],
    )
    assert.equal(gate.pass, true)
  })

  test('立方体的价 3 奇异点（8/8）不能通过奇异点门槛', () => {
    const gate = evaluateQuadProbeGate(
      measureQuadProbe({
        input: weldedCube(),
        output: quadCube(),
        backend: 'test-quad-cube',
        requestedQuadCount: 6,
        targetTriangleCount: 12,
        targetEdgeLength: 1,
        elapsedMs: 1,
        rawFaceCount: 6,
        rawNonQuadFaceCount: 0,
      }),
      'closed',
    )
    assert.equal(gate.pass, false)
    const singular = gate.checks.find((item) => item.id === 'singularities')
    assert.equal(singular?.pass, false)
    // 其余闭合相关检查仍应通过：失败必须来自奇异点，而不是结构/水密。
    for (const id of ['structure', 'no-face-loss', 'watertight', 'quad-ratio', 'volume']) {
      assert.equal(gate.checks.find((item) => item.id === id)?.pass, true, `${id} 不应失败`)
    }
  })

  test('目标面数、目标边长偏差超限时对应检查失败', () => {
    const metrics = measureQuadProbe({
      input: weldedCube(),
      output: quadCube(),
      backend: 'test-deviation',
      requestedQuadCount: 20, // 实际 6 → 偏差 70%
      targetTriangleCount: 40,
      targetEdgeLength: 0.5, // 实际边长 1 → 偏差 100%
      elapsedMs: 1,
      rawFaceCount: 6,
      rawNonQuadFaceCount: 0,
    })
    const checks = closedGateChecks(metrics)
    assert.equal(checks.get('target-count'), false)
    assert.equal(checks.get('edge-length'), false)
  })
})

describe('确定性比较与 OBJ 目视输出', () => {
  test('sameQuadMesh 对逐位一致返回 true，对坐标/索引/面偏移差异返回 false', () => {
    const base = quadCube()
    assert.equal(sameQuadMesh(base, quadCube()), true)
    const movedPositions = new Float32Array(base.positions)
    movedPositions[0] = (movedPositions[0] ?? 0) + 1e-6
    assert.equal(sameQuadMesh(base, { ...base, positions: movedPositions }), false)
    const changedFace = Uint32Array.from(base.faceVertices)
    changedFace[0] = 7
    assert.equal(sameQuadMesh(base, { ...base, faceVertices: changedFace }), false)
    const changedOffsets = Uint32Array.from(base.faceOffsets)
    changedOffsets[1] = 3
    assert.equal(sameQuadMesh(base, { ...base, faceOffsets: changedOffsets }), false)
  })

  test('writePolygonObj 保留 n-gon（一个面一行 f，不扇形化）', () => {
    const pentagon: QuadMeshData = {
      positions: Float32Array.from([0, 0, 0, 2, 0, 0, 2, 1, 0, 1, 2, 0, 0, 1, 0]),
      faceOffsets: Uint32Array.from([0, 5]),
      faceVertices: Uint32Array.from([0, 1, 2, 3, 4]),
    }
    const text = writePolygonObj(pentagon)
    const faceLines = text
      .split('\n')
      .filter((line) => line.startsWith('f '))
    assert.equal(faceLines.length, 1)
    assert.equal(faceLines[0], 'f 1 2 3 4 5')
    assert.equal(text.split('\n').filter((line) => line.startsWith('v ')).length, 5)
  })
})
