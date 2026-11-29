import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { extractEdgeLines, isMeshKernelError } from './index.ts'
import type { MeshData, MeshErrorCode } from './index.ts'
import { weldedCube } from './test-support.ts'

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

/** 2×2 平面方块（4 个四边形 → 8 三角，16 条边里 8 条边界边）。 */
function grid(): MeshData {
  const positions: number[] = []
  for (let row = 0; row <= 2; row += 1) {
    for (let column = 0; column <= 2; column += 1) {
      positions.push(column, row, 0)
    }
  }
  const indices: number[] = []
  const stride = 3
  for (let row = 0; row < 2; row += 1) {
    for (let column = 0; column < 2; column += 1) {
      const a = row * stride + column
      const b = a + 1
      const d = a + stride
      const c = d + 1
      indices.push(a, b, c, a, c, d)
    }
  }
  return {
    positions: Float32Array.from(positions),
    normals: new Float32Array(positions.length),
    indices: Uint32Array.from(indices),
    faceOfTriangle: new Uint32Array(indices.length / 3),
    edges: [],
  }
}

describe('边线提取 extractEdgeLines', () => {
  test('平面方块：8 条边界边串成 1 个闭合环，没有特征边', () => {
    const result = extractEdgeLines(grid())
    assert.equal(result.boundaryEdges, 8)
    assert.equal(result.featureEdges, 0)
    assert.equal(result.lines.length, 1)
    const line = result.lines[0]
    assert.ok(line !== undefined)
    assert.equal(line.kind, 'boundary')
    assert.equal(line.closed, true)
    assert.equal(line.points.length, 8)
    // 首尾不重复（闭合由 closed 表达），且都在 z=0 平面。
    assert.deepEqual(line.points[0], [0, 0, 0])
    for (const point of line.points) assert.equal(point[2], 0)
  })

  test('立方体：0 条边界边、12 条特征边；折痕在岔路处断开', () => {
    const result = extractEdgeLines(weldedCube())
    assert.equal(result.boundaryEdges, 0)
    assert.equal(result.featureEdges, 12)
    assert.ok(result.lines.length > 0)
    for (const line of result.lines) {
      assert.equal(line.kind, 'feature')
      assert.equal(line.closed, false)
      assert.ok(line.points.length >= 2)
    }
    // 所有特征线共 12 条边：开放链的点数 = 边数 + 链数。
    const pointTotal = result.lines.reduce((total, line) => total + line.points.length, 0)
    assert.equal(pointTotal, 12 + result.lines.length)
  })

  test('开关参数：只提边界 / 只提特征', () => {
    const onlyBoundary = extractEdgeLines(grid(), { feature: false })
    assert.equal(onlyBoundary.lines.length, 1)
    assert.equal(onlyBoundary.featureEdges, 0)
    const onlyFeature = extractEdgeLines(weldedCube(), { boundary: false })
    assert.equal(onlyFeature.boundaryEdges, 0)
    assert.equal(onlyFeature.featureEdges, 12)
  })

  test('特征角阈值：180° 时立方体的 90° 折痕不算特征', () => {
    const result = extractEdgeLines(weldedCube(), {
      boundary: false,
      feature: true,
      angleDeg: 180,
    })
    assert.equal(result.featureEdges, 0)
    assert.equal(result.lines.length, 0)
  })

  test('参数校验与畸形输入（不抛 TypeError）', () => {
    expectMeshError('mesh-invalid-parameter', () =>
      extractEdgeLines(grid(), { boundary: false, feature: false }),
    )
    expectMeshError('mesh-invalid-parameter', () =>
      extractEdgeLines(grid(), { angleDeg: 0 }),
    )
    expectMeshError('mesh-invalid-parameter', () =>
      extractEdgeLines(grid(), { angleDeg: 181 }),
    )
    expectMeshError('mesh-invalid-parameter', () =>
      extractEdgeLines(grid(), { boundary: 'yes' as never }),
    )
  })
})
