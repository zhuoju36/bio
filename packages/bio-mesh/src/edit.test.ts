/**
 * M1/P246 网格编辑纯函数测试：按角度焊接、按角度/选中边拆分、清理、法向、
 * 补洞与边界环提取。
 *
 * 全部使用纯 JS 夹具（`test-support.ts`），不装载 wasm：这些函数是内核与 HTTP
 * 的共同底座，必须在没有 manifold 的环境里也能被钉住。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import {
  buildMeshData,
  cleanupMesh,
  computeArea,
  computeVolume,
  editMeshNormals,
  extractBoundary,
  fillMeshHoles,
  flipMeshNormals,
  unifyMeshNormals,
  unweldMeshByAngle,
  unweldMeshEdges,
  weldMeshByAngle,
} from './index.ts'
import {
  expandedCube,
  expectMeshError,
  inwardCube,
  openCube,
  weldedCube,
} from './test-support.ts'
import type { MeshData } from './types.ts'

function vertexCount(mesh: MeshData): number {
  return mesh.positions.length / 3
}

function triangleCount(mesh: MeshData): number {
  return mesh.indices.length / 3
}

function close(actual: number, expected: number, tolerance = 1e-6): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${expected}，实际 ${actual}（容差 ${tolerance}）`,
  )
}

/** 立方体顶面（z=1）四条环边；用于“按选中边拆分”。 */
const CUBE_TOP_RING: readonly (readonly [number, number])[] = [
  [4, 5],
  [5, 6],
  [6, 7],
  [4, 7],
]

describe('M1 焊接：按角度合并重合顶点', () => {
  test('angle 180 把按面展开的立方体焊回 8 顶点，体积仍是 1', () => {
    const result = weldMeshByAngle(expandedCube(), { angleDeg: 180 })
    assert.equal(vertexCount(result.mesh), 8)
    assert.equal(triangleCount(result.mesh), 12)
    assert.equal(result.stats.weldedVertices, 28)
    assert.equal(result.stats.manifold, true)
    assert.equal(result.stats.boundaryEdges, 0)
    close(computeVolume(result.mesh), 1)
    close(computeArea(result.mesh), 6)
  })

  test('angle 30 保住立方体硬边：每个角按三个面留 3 份，得到 24 顶点', () => {
    const result = weldMeshByAngle(expandedCube(), { angleDeg: 30 })
    assert.equal(vertexCount(result.mesh), 24)
    assert.equal(result.stats.weldedVertices, 12)
    // 硬边处仍是边界（面与面之间没有共享顶点），不是流形实体。
    assert.ok(result.stats.boundaryEdges > 0)
  })

  test('缺省角度是 180（经典 Weld）；已焊接网格不重复合并', () => {
    const first = weldMeshByAngle(expandedCube())
    assert.equal(vertexCount(first.mesh), 8)
    const second = weldMeshByAngle(first.mesh)
    assert.equal(vertexCount(second.mesh), 8)
    assert.equal(second.stats.weldedVertices, 0)
  })

  test('非法容差/角度显式拒绝（mesh-invalid-parameter + field）', () => {
    const cube = weldedCube()
    const negativeTolerance = expectMeshError('mesh-invalid-parameter', () =>
      weldMeshByAngle(cube, { tolerance: -1 }),
    )
    assert.equal(negativeTolerance.field, 'tolerance')
    const zeroAngle = expectMeshError('mesh-invalid-parameter', () =>
      weldMeshByAngle(cube, { angleDeg: 0 }),
    )
    assert.equal(zeroAngle.field, 'angleDeg')
    const hugeAngle = expectMeshError('mesh-invalid-parameter', () =>
      weldMeshByAngle(cube, { angleDeg: 181 }),
    )
    assert.equal(hugeAngle.field, 'angleDeg')
  })
})

describe('M1 拆分：按角度/选中边', () => {
  test('angle 30 把立方体拆成 6 个面（24 顶点、24 条边界边）', () => {
    const result = unweldMeshByAngle(weldedCube(), 30)
    assert.equal(vertexCount(result.mesh), 24)
    assert.equal(triangleCount(result.mesh), 12)
    assert.equal(result.stats.unweldedVertices, 16)
    assert.equal(result.stats.boundaryEdges, 24)
    assert.equal(result.stats.manifold, false)
  })

  test('angle 180 不产生切割（共面判定全部小于等于阈值）', () => {
    const result = unweldMeshByAngle(weldedCube(), 180)
    assert.equal(vertexCount(result.mesh), 8)
    assert.equal(result.stats.unweldedVertices, 0)
    assert.equal(result.stats.boundaryEdges, 0)
  })

  test('按选中边拆分：拆开顶面四条环边 → 12 顶点、8 条边界边', () => {
    const result = unweldMeshEdges(weldedCube(), CUBE_TOP_RING)
    assert.equal(vertexCount(result.mesh), 12)
    assert.equal(triangleCount(result.mesh), 12)
    assert.equal(result.stats.unweldedVertices, 4)
    assert.equal(result.stats.boundaryEdges, 8)
    assert.equal(computeArea(result.mesh), 6, '拆分不改变面积')
  })

  test('只拆一条内部边不会凭空产生裂缝（不伪造非流形）', () => {
    const result = unweldMeshEdges(weldedCube(), [[0, 1]])
    assert.equal(result.stats.unweldedVertices, 0)
    assert.equal(result.stats.boundaryEdges, 0)
    assert.equal(result.stats.manifold, true)
  })

  test('边模式缺边/越界显式拒绝', () => {
    const empty = expectMeshError('mesh-invalid-parameter', () =>
      unweldMeshEdges(weldedCube(), []),
    )
    assert.equal(empty.field, 'edges')
    const outOfRange = expectMeshError('mesh-invalid-parameter', () =>
      unweldMeshEdges(weldedCube(), [[0, 99]]),
    )
    assert.equal(outOfRange.field, 'edges[0]')
    const badMode = expectMeshError('mesh-invalid-parameter', () =>
      unweldMeshByAngle(weldedCube(), 0),
    )
    assert.equal(badMode.field, 'angleDeg')
  })
})

describe('M1 清理：删除退化/重复面与孤立顶点', () => {
  function dirtyCube(): MeshData {
    const cube = weldedCube()
    const indices = Array.from(cube.indices)
    // 重复面：和第一个三角形顶点集合相同（绕序不同）。
    indices.push(
      cube.indices[2] ?? 2,
      cube.indices[1] ?? 1,
      cube.indices[0] ?? 0,
    )
    // 退化面：三个角重复下标。
    indices.push(0, 0, 1)
    // 孤立顶点：不被任何三角形引用。
    const positions = [...cube.positions, 9, 9, 9]
    return buildMeshData(positions, indices)
  }

  test('删 1 个重复面 + 1 个退化面 + 1 个孤立顶点', () => {
    const result = cleanupMesh(dirtyCube())
    assert.equal(result.inputTriangles, 14)
    assert.equal(result.outputTriangles, 12)
    assert.equal(result.stats.removedTriangles, 2)
    assert.equal(result.stats.duplicateTriangles, 1)
    assert.equal(result.stats.removedVertices, 1)
    assert.equal(vertexCount(result.mesh), 8)
    assert.equal(result.stats.manifold, true)
    close(computeVolume(result.mesh), 1)
  })

  test('干净立方体清理后不变（无变化不伪造数字）', () => {
    const result = cleanupMesh(weldedCube())
    assert.equal(result.outputTriangles, 12)
    assert.equal(result.stats.removedTriangles, 0)
    assert.equal(result.stats.duplicateTriangles, 0)
    assert.equal(result.stats.removedVertices, 0)
  })
})

describe('M1 法向：翻转与统一', () => {
  test('flip 反转全部 12 个三角形，有向体积变负、面积不变', () => {
    const result = flipMeshNormals(weldedCube())
    assert.equal(result.stats.flippedTriangles, 12)
    close(computeVolume(weldedCube()), 1)
    close(computeVolume(result.mesh), -1)
    close(computeArea(result.mesh), 6)
  })

  test('unify 把朝内立方体翻到朝外（12 个三角形）', () => {
    const result = unifyMeshNormals(inwardCube())
    assert.equal(result.stats.flippedTriangles, 12)
    close(computeVolume(result.mesh), 1)
    assert.equal(result.stats.manifold, true)
  })

  test('未知法向模式显式拒绝', () => {
    const error = expectMeshError('mesh-invalid-parameter', () =>
      editMeshNormals(weldedCube(), 'twist' as never),
    )
    assert.equal(error.field, 'mode')
  })
})

describe('M1 边界：边界边与边界环', () => {
  test('闭合立方体没有边界边/环', () => {
    const boundary = extractBoundary(weldedCube())
    assert.equal(boundary.boundaryEdges, 0)
    assert.equal(boundary.edges.length, 0)
    assert.equal(boundary.loops.length, 0)
  })

  test('缺一个三角形的立方体：3 条边界边组成 1 个 3 顶点环', () => {
    const boundary = extractBoundary(openCube())
    assert.equal(boundary.boundaryEdges, 3)
    assert.equal(boundary.loops.length, 1)
    assert.equal(boundary.loops[0]?.length, 3)
    // 环顺序闭合：每条边都指向下一顶点。
    const loop = boundary.loops[0] ?? []
    assert.equal(new Set(loop).size, loop.length)
    // 夹具去掉的是右面（x=1）上的三角形 (1,6,5)，边界环是 1 → 5 → 6。
    assert.deepEqual([...boundary.edges].sort(), [
      [1, 5],
      [1, 6],
      [5, 6],
    ].sort())
  })
})

describe('M1 补洞：边界环中心扇形', () => {
  test('缺一个三角形 → 补 1 个洞（3 个三角形），重新闭合且体积为 1', () => {
    const result = fillMeshHoles(openCube())
    assert.equal(result.stats.filledHoles, 1)
    assert.equal(result.stats.addedTriangles, 3)
    assert.equal(result.stats.boundaryEdges, 0)
    assert.equal(result.stats.manifold, true)
    assert.equal(triangleCount(result.mesh), 14)
    close(computeVolume(result.mesh), 1)
    assert.equal(result.holes.length, 1)
    assert.equal(result.holes[0]?.filled, true)
  })

  test('闭合立方体没有可补的洞（不改网格）', () => {
    const cube = weldedCube()
    const result = fillMeshHoles(cube)
    assert.equal(result.stats.filledHoles, 0)
    assert.equal(result.stats.addedTriangles, 0)
    assert.equal(result.mesh, cube, '没有洞时原样返回，不产生新几何')
  })

  test('边界环超过上限时跳过并计数（不是静默忽略）', () => {
    // 缺两个三角形 → 4 条边界边组成的环；上限 3 不补。
    const cube = weldedCube()
    const open = buildMeshData(cube.positions, cube.indices.slice(0, cube.indices.length - 6))
    const result = fillMeshHoles(open, { maxBoundaryEdges: 3 })
    assert.equal(result.stats.filledHoles, 0)
    assert.equal(result.stats.skippedHoles, 1)
    assert.equal(result.stats.boundaryEdges, 4)
    assert.equal(result.mesh, open)
  })

  test('maxBoundaryEdges 越界显式拒绝', () => {
    const tooSmall = expectMeshError('mesh-invalid-parameter', () =>
      fillMeshHoles(openCube(), { maxBoundaryEdges: 2 }),
    )
    assert.equal(tooSmall.field, 'maxBoundaryEdges')
    const notInteger = expectMeshError('mesh-invalid-parameter', () =>
      fillMeshHoles(openCube(), { maxBoundaryEdges: 3.5 }),
    )
    assert.equal(notInteger.field, 'maxBoundaryEdges')
  })
})
