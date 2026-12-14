/**
 * 多边形网格 M2 编辑算子测试（ADR-0069 M2）：
 * 验证 transform / extrude / delete / merge / join / explode / weld / unweld
 * 的拓扑不变量与 `bio-geo` schema v2 文档写闸门校验一致性。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { validateArchDocument } from '../../../bio-geo/dist/validation.js'
import { encodeMeshGeometry, encodeMeshPolyGeometry } from '../geo-model.js'
import { decodeMeshPolyTopology, expandPolyRenderBuffers, polyTopologyFromMesh } from '../geo-mesh-poly.js'
import {
  polyMeshDeletePatch,
  polyMeshExplodePlan,
  polyMeshExtrudePatch,
  polyMeshJoinPlan,
  polyMeshMergeFacesPatch,
  polyMeshSubObjectCentroid,
  polyMeshTransformPatch,
  polyMeshUnweldPatch,
  polyMeshWeldPatch,
} from '../geo-mesh-poly-edit.js'
import { meshDeletionPatchForObject } from '../geo-mesh-subobject-edit.js'

function makeUnitQuadCube(id = 'ms-1', dx = 0) {
  const positions = new Float32Array([
    dx + 0, 0, 0,
    dx + 1, 0, 0,
    dx + 1, 1, 0,
    dx + 0, 1, 0,
    dx + 0, 0, 1,
    dx + 1, 0, 1,
    dx + 1, 1, 1,
    dx + 0, 1, 1,
  ])
  const indices = new Uint32Array([
    3, 2, 1, 3, 1, 0,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    1, 2, 6, 1, 6, 5,
    2, 3, 7, 2, 7, 6,
    3, 0, 4, 3, 4, 7,
  ])
  const faceOffsets = new Uint32Array([0, 4, 8, 12, 16, 20, 24])
  const faceVertices = new Uint32Array([
    3, 2, 1, 0,
    4, 5, 6, 7,
    0, 1, 5, 4,
    1, 2, 6, 5,
    2, 3, 7, 6,
    3, 0, 4, 7,
  ])
  return {
    id,
    kind: 'mesh',
    layerId: 'ly-1',
    ...encodeMeshGeometry(positions, indices),
    poly: encodeMeshPolyGeometry(faceOffsets, faceVertices, indices),
  }
}

function wrapDoc(objects) {
  return {
    format: 'bio-arch',
    version: 6,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '0', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: 0, surface: 0, mesh: 10, layer: 1, annotation: 0, block: 0 },
    objects,
  }
}

function applyPatchLikeServer(object, res) {
  return {
    ...object,
    ...res.patch,
    vertexCount: res.stats?.vertexCount ?? res.afterVertexCount ?? object.vertexCount,
    triangleCount: res.stats?.triangleCount ?? res.afterTriangleCount ?? object.triangleCount,
  }
}

function assertValidGeoDoc(objects) {
  const doc = wrapDoc(objects)
  const issues = validateArchDocument(doc)
  assert.deepEqual(issues, [], JSON.stringify(issues))
  return doc
}

test('M2：extrude_face 挤出四边体顶面保持流形闭合 Euler=2 且通过 schema v2 校验', () => {
  const cube = makeUnitQuadCube()
  const res = polyMeshExtrudePatch(
    cube,
    [{ objectId: cube.id, kind: 'mesh-face', faceIndex: 1, triangleIndex: 2 }],
    { distance: 1.0 },
  )
  assert.equal(res.ok, true)
  assert.equal(res.stats.faceCount, 10)
  assert.equal(res.stats.quadCount, 10)
  assert.equal(res.stats.topology.boundaryEdges, 0)
  assert.equal(res.stats.topology.nonManifoldEdges, 0)
  assert.equal(res.stats.topology.eulerCharacteristic, 2)

  assertValidGeoDoc([applyPatchLikeServer(cube, res)])
})

test('M2：delete_face 经 meshDeletionPatchForObject 删去整张四边面并更新 poly 与 triCacheHash', () => {
  const cube = makeUnitQuadCube()
  const deleted = meshDeletionPatchForObject(cube, [
    { objectId: cube.id, kind: 'mesh-face', faceIndex: 0, triangleIndex: 0 },
  ])
  assert.equal(deleted.ok, true)
  assert.equal(deleted.removedTriangles, 2)
  assert.equal(deleted.patch.poly.faceCount, 5)
  assert.equal(deleted.patch.poly.quadCount, 5)
  assert.match(deleted.patch.poly.triCacheHash, /^[0-9a-f]{16}$/)

  assertValidGeoDoc([applyPatchLikeServer(cube, deleted)])
  const standalone = polyMeshDeletePatch(cube, [
    { objectId: cube.id, kind: 'mesh-face', faceIndex: 0, triangleIndex: 0 },
  ])
  assert.equal(standalone.ok, true)
})

test('M2：merge_faces 合并两张相邻四边面成 1 个六边形，并明确拒绝不连通面', () => {
  const positions = new Float32Array([
    0, 0, 0,
    1, 0, 0,
    2, 0, 0,
    2, 1, 0,
    1, 1, 0,
    0, 1, 0,
  ])
  const indices = new Uint32Array([0, 1, 4, 0, 4, 5, 1, 2, 3, 1, 3, 4])
  const obj = {
    id: 'ms-2',
    kind: 'mesh',
    layerId: 'ly-1',
    ...encodeMeshGeometry(positions, indices),
    poly: encodeMeshPolyGeometry(
      new Uint32Array([0, 4, 8]),
      new Uint32Array([0, 1, 4, 5, 1, 2, 3, 4]),
      indices,
    ),
  }

  const merged = polyMeshMergeFacesPatch(obj, [
    { objectId: 'ms-2', kind: 'mesh-face', faceIndex: 0, triangleIndex: 0 },
    { objectId: 'ms-2', kind: 'mesh-face', faceIndex: 1, triangleIndex: 2 },
  ])
  assert.equal(merged.ok, true)
  assert.equal(merged.stats.faceCount, 1)
  assert.equal(merged.stats.nGonCount, 1)
  assertValidGeoDoc([applyPatchLikeServer(obj, merged)])

  const cube = makeUnitQuadCube()
  const bad = polyMeshMergeFacesPatch(cube, [
    { objectId: cube.id, kind: 'mesh-face', faceIndex: 0, triangleIndex: 0 },
    { objectId: cube.id, kind: 'mesh-face', faceIndex: 1, triangleIndex: 2 },
  ])
  assert.equal(bad.ok, false)
})

test('M2：Gumball 子对象质心与 transform（点/边/面）保持四边拓扑与闭壳', () => {
  const cube = makeUnitQuadCube()
  const doc = wrapDoc([cube])
  const sel = [{ objectId: cube.id, kind: 'mesh-face', faceIndex: 1, triangleIndex: 2 }]

  const centroid = polyMeshSubObjectCentroid(doc, sel)
  assert.equal(centroid.ok, true)
  assert.deepEqual(centroid.center, [0.5, 0.5, 1.0])

  const moved = polyMeshTransformPatch(cube, sel, { kind: 'move', delta: [0, 0, 2] })
  assert.equal(moved.ok, true)
  assert.equal(moved.stats.vertexCount, 8)
  assert.equal(moved.stats.quadCount, 6)
  assert.equal(moved.stats.topology.eulerCharacteristic, 2)
  assertValidGeoDoc([applyPatchLikeServer(cube, moved)])
})

test('M2：Unweld 写 cornerNormalsBase64 不撕裂半边拓扑，Weld 重新平滑合并，且支持渲染折痕展开', () => {
  const cube = makeUnitQuadCube()
  const unwelded = polyMeshUnweldPatch(cube, { angleDeg: 30 })
  assert.equal(unwelded.ok, true)
  assert.equal(unwelded.stats.vertexCount, 8)
  assert.equal(unwelded.stats.hasCornerNormals, true)
  assert.equal(unwelded.stats.topology.closed, true)
  assert.equal(unwelded.stats.topology.eulerCharacteristic, 2)

  const unweldedObj = applyPatchLikeServer(cube, unwelded)
  assertValidGeoDoc([unweldedObj])

  // 渲染展开支持按面角拆分出 36 个角顶点用于硬边着色的同时保持 poly 拓扑仅 8 顶点。
  const poly = decodeMeshPolyTopology(unweldedObj)
  assert.ok(poly?.cornerNormals instanceof Float32Array)
  const polyInfo = polyTopologyFromMesh(
    unweldedObj,
    new Float32Array(24),
    new Uint32Array([
      3, 2, 1, 3, 1, 0, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
      1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
    ]),
  )
  const expanded = expandPolyRenderBuffers(
    new Float32Array(24),
    new Uint32Array([
      3, 2, 1, 3, 1, 0, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
      1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
    ]),
    poly,
    polyInfo.polyData,
  )
  assert.equal(expanded.positions.length, 36 * 3)

  const rewelded = polyMeshWeldPatch(unweldedObj, { angleDeg: 120 })
  assert.equal(rewelded.ok, true)
  assert.equal(rewelded.stats.hasCornerNormals, false)
  assertValidGeoDoc([applyPatchLikeServer(cube, rewelded)])
})

test('M2：join 与 explode 往返独立网格并校验单壳拒绝保护', () => {
  const boxA = makeUnitQuadCube('ms-1', 0)
  const boxB = makeUnitQuadCube('ms-2', 4)
  const doc = wrapDoc([boxA, boxB])

  const joined = polyMeshJoinPlan(doc, ['ms-1', 'ms-2'])
  assert.equal(joined.ok, true)
  assert.equal(joined.stats.quadCount, 12)
  assert.deepEqual(joined.deleteIds, ['ms-1', 'ms-2'])

  const joinedObj = { id: 'ms-3', ...joined.createPayload }
  assertValidGeoDoc([joinedObj])

  const exploded = polyMeshExplodePlan(joinedObj)
  assert.equal(exploded.ok, true)
  assert.equal(exploded.count, 2)
  assert.equal(exploded.deleteId, 'ms-3')
  for (let i = 0; i < exploded.createPayloads.length; i += 1) {
    assertValidGeoDoc([{ id: `ms-${4 + i}`, ...exploded.createPayloads[i] }])
  }

  // 单一焊接盒体不能无条件炸开，除非显式传 byFaces=true。
  const singleBlocked = polyMeshExplodePlan(boxA)
  assert.equal(singleBlocked.ok, false)
  const byFaces = polyMeshExplodePlan(boxA, { byFaces: true })
  assert.equal(byFaces.ok, true)
  assert.equal(byFaces.count, 6)
})
