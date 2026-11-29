/**
 * 网格子对象拓扑测试（P240）：边去重、边界边/非流形边、最近顶点/最近边与
 * 顶点/边中心/面重心。纯函数，不加载 three/DOM。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  buildMeshTopology,
  closestPointOnSegment,
  meshEdgeMidpoint,
  meshEdgePositions,
  meshSubKindLabel,
  meshTriangleCentroid,
  meshTrianglePositions,
  meshVertexPosition,
  nearestMeshEdge,
  nearestMeshVertex,
} from '../geo-mesh-topology.js'

/** 单位立方体：8 顶点 / 12 三角 / 18 条边，闭合无边界、无非流形。 */
const CUBE_POSITIONS = Float32Array.from([
  0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
  0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
])
const CUBE_INDICES = Uint32Array.from([
  0, 2, 1, 0, 3, 2,
  4, 5, 6, 4, 6, 7,
  0, 1, 5, 0, 5, 4,
  1, 2, 6, 1, 6, 5,
  2, 3, 7, 2, 7, 6,
  3, 0, 4, 3, 4, 7,
])

/** 开口四边形：4 顶点 / 2 三角 / 5 边，其中 4 条边界边。 */
const QUAD_POSITIONS = Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0])
const QUAD_INDICES = Uint32Array.from([0, 1, 2, 0, 2, 3])

/** 三个三角形共享边 0-1：该边被 3 个三角形使用，是唯一非流形边。 */
const NON_MANIFOLD_POSITIONS = Float32Array.from([
  0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, -1, 0,
])
const NON_MANIFOLD_INDICES = Uint32Array.from([0, 1, 2, 0, 1, 3, 0, 1, 4])

test('立方体：8 顶点 / 12 三角 / 18 边，没有边界边与非流形边', () => {
  const topology = buildMeshTopology(CUBE_POSITIONS, CUBE_INDICES)
  assert.equal(topology.vertexCount, 8)
  assert.equal(topology.triangleCount, 12)
  assert.equal(topology.edgeCount, 18)
  assert.equal(topology.boundaryEdgeCount, 0)
  assert.equal(topology.boundaryLoopCount, 0)
  assert.equal(topology.nonManifoldEdgeCount, 0)
  assert.equal(topology.manifold, true)
  assert.equal(topology.watertight, true, 'M3：闭合立方体水密')
  // 每条边恰好被 2 个三角形使用（闭合）。
  assert.ok(topology.edges.every((edge) => edge.count === 2))
  // 边索引是稳定的首次出现顺序。
  assert.deepEqual(
    topology.edges.slice(0, 3).map((edge) => [edge.a, edge.b]),
    [
      [0, 2],
      [1, 2],
      [0, 1],
    ],
  )
})

test('开口四边形：4 条边界边 + 1 条内部边；非流形网格统计正确', () => {
  const quad = buildMeshTopology(QUAD_POSITIONS, QUAD_INDICES)
  assert.equal(quad.edgeCount, 5)
  assert.equal(quad.boundaryEdgeCount, 4)
  assert.equal(quad.boundaryLoopCount, 1, '四边形边界首尾相连成 1 个环')
  assert.equal(quad.nonManifoldEdgeCount, 0)
  assert.equal(quad.watertight, false, 'M3：开口四边形不水密')
  // 0-2 被两个三角形共享，不是边界边。
  const diagonal = quad.edges.find((edge) => edge.a === 0 && edge.b === 2)
  assert.equal(diagonal?.count, 2)

  const nonManifold = buildMeshTopology(
    NON_MANIFOLD_POSITIONS,
    NON_MANIFOLD_INDICES,
  )
  assert.equal(nonManifold.edgeCount, 7)
  assert.equal(nonManifold.boundaryEdgeCount, 6)
  // 一个顶点有 3 条出边：串不回起点的开链不计入环数。
  assert.equal(nonManifold.boundaryLoopCount, 0)
  assert.equal(nonManifold.nonManifoldEdgeCount, 1)
  const shared = nonManifold.edges.find((edge) => edge.a === 0 && edge.b === 1)
  assert.equal(shared?.count, 3)
})

test('顶点/边/面几何中心：越界与坏索引返回 null', () => {
  assert.deepEqual(meshVertexPosition(CUBE_POSITIONS, 6), [1, 1, 1])
  assert.equal(meshVertexPosition(CUBE_POSITIONS, 99), null)
  assert.equal(meshVertexPosition(null, 0), null)

  const topology = buildMeshTopology(CUBE_POSITIONS, CUBE_INDICES)
  const edge = topology.edges[0]
  assert.deepEqual(meshEdgePositions(CUBE_POSITIONS, edge), {
    a: [0, 0, 0],
    b: [1, 1, 0],
  })
  assert.deepEqual(meshEdgeMidpoint(CUBE_POSITIONS, edge), [0.5, 0.5, 0])
  assert.equal(meshEdgeMidpoint(CUBE_POSITIONS, { a: 0, b: 99 }), null)

  // 三角形 0 = 顶点 0(0,0,0)、2(1,1,0)、1(1,0,0)。
  assert.deepEqual(meshTrianglePositions(CUBE_POSITIONS, CUBE_INDICES, 0), [
    [0, 0, 0],
    [1, 1, 0],
    [1, 0, 0],
  ])
  assert.deepEqual(meshTriangleCentroid(CUBE_POSITIONS, CUBE_INDICES, 0), [
    2 / 3,
    1 / 3,
    0,
  ])
  assert.equal(meshTriangleCentroid(CUBE_POSITIONS, CUBE_INDICES, 99), null)
})

test('最近顶点 / 最近边 / 点到线段最近点', () => {
  const nearest = nearestMeshVertex(CUBE_POSITIONS, [1.1, 1.2, 0.9])
  assert.equal(nearest?.vertexIndex, 6)
  assert.deepEqual(nearest?.point, [1, 1, 1])
  assert.ok(Math.abs(nearest.distance - Math.hypot(0.1, 0.2, 0.1)) < 1e-12)
  assert.equal(nearestMeshVertex(CUBE_POSITIONS, [Number.NaN, 0, 0]), null)

  const topology = buildMeshTopology(CUBE_POSITIONS, CUBE_INDICES)
  // 点靠近 0-2 边（x=y 的底边），应命中这条边。
  const nearestEdge = nearestMeshEdge(CUBE_POSITIONS, topology, [0.8, 0.8, 0])
  assert.equal(nearestEdge?.edge.a, 0)
  assert.equal(nearestEdge?.edge.b, 2)
  assert.deepEqual(nearestEdge?.point, [0.8, 0.8, 0])

  assert.deepEqual(closestPointOnSegment([0.5, -1, 0], [0, 0, 0], [1, 0, 0]), [
    0.5, 0, 0,
  ])
  assert.deepEqual(closestPointOnSegment([2, 0, 0], [0, 0, 0], [1, 0, 0]), [
    1, 0, 0,
  ])
  assert.equal(closestPointOnSegment(null, [0, 0, 0], [1, 0, 0]), null)
  assert.equal(nearestMeshEdge(CUBE_POSITIONS, null, [0, 0, 0]), null)
})

test('坏输入：缺字段/坏索引/非三倍数长度不抛异常', () => {
  assert.equal(buildMeshTopology(null, null), null)
  assert.equal(buildMeshTopology([0, 0], [0, 1, 2]), null)
  assert.equal(buildMeshTopology([0, 0, 0], [0, 1, 2, 0]), null)
  // 越界三角形整条跳过，剩余合法三角形仍统计。
  const topology = buildMeshTopology(
    CUBE_POSITIONS,
    Uint32Array.from([0, 1, 99, 0, 1, 2]),
  )
  assert.equal(topology.triangleCount, 1)
  assert.equal(topology.edgeCount, 3)
  assert.equal(topology.boundaryEdgeCount, 3)
  // 退化边（a === b）不产生自环边。
  const degenerate = buildMeshTopology(
    Float32Array.from([0, 0, 0, 1, 0, 0]),
    Uint32Array.from([0, 0, 1]),
  )
  assert.equal(degenerate.edgeCount, 1)
  // 退化三角形 [0,0,1] 的两条边 0-1 / 1-0 是同一无向边，被两个方向各算一次。
  assert.equal(degenerate.boundaryEdgeCount, 0)
  assert.equal(meshSubKindLabel('vertex'), '顶点')
  assert.equal(meshSubKindLabel('unknown'), '')
})
