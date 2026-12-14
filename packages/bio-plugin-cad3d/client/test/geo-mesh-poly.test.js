/**
 * 多边形网格（ADR-0069 M1）：CSR 解码、无对角线边界线框、面号映射与子对象框选测试。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildDrawData,
  decodeMeshPolyGeometry,
  encodeMeshGeometry,
  encodeMeshQuadGeometry,
} from '../geo-model.js'
import {
  buildPolyMeshData,
  decodeMeshPolyTopology,
  polyEdgeByVertices,
  polyEdgePositionsArray,
  polyFaceHighlightBuffers,
  polyTopologyFromMesh,
} from '../geo-mesh-poly.js'
import { selectMeshSubObjectsInRect } from '../geo-select.js'
import {
  collectMeshEditTarget,
  createSubSelection,
  sameSubSelection,
} from '../geo-subobject.js'

function encodeU32Base64(values) {
  const bytes = new Uint8Array(values.length * 4)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < values.length; i += 1) {
    view.setUint32(i * 4, values[i], true)
  }
  return Buffer.from(bytes).toString('base64')
}

function makeQuadPlusHexMeshObject(id = 'ms-poly-1', visible = true) {
  // 0..3: 单位正方形四边形 (0,0)-(1,0)-(1,1)-(0,1) -> face 0 (2 tris)
  // 4..7: 右侧六边形 [1,0], [2,0], [2.6,0.5], [2.4,1.1], [1.6,1.2], [1,1] (共享边 1-2) -> face 1 (4 tris)
  const positions = new Float32Array([
    0, 0, 0,
    1, 0, 0,
    1, 1, 0,
    0, 1, 0,
    2, 0, 0,
    2.6, 0.5, 0,
    2.4, 1.1, 0,
    1.6, 1.2, 0,
  ])
  const indices = new Uint32Array([
    // face 0 (quad) -> tris 0, 1
    0, 1, 2,
    0, 2, 3,
    // face 1 (hexagon: 1,4,5,6,7,2) -> tris 2, 3, 4, 5
    1, 4, 5,
    1, 5, 6,
    1, 6, 7,
    1, 7, 2,
  ])
  const encoded = encodeMeshGeometry(positions, indices)
  const faceOffsets = new Uint32Array([0, 4, 10])
  const faceVertices = new Uint32Array([
    0, 1, 2, 3,
    1, 4, 5, 6, 7, 2,
  ])
  return {
    id,
    kind: 'mesh',
    visible,
    style: { visible },
    layerId: 'layer-0',
    ...encoded,
    poly: {
      faceOffsetsBase64: encodeU32Base64(faceOffsets),
      faceVerticesBase64: encodeU32Base64(faceVertices),
      faceCount: 2,
      quadCount: 1,
      nGonCount: 1,
    },
  }
}

test('ADR-0069 M1：四边与六边形 CSR 解析、无对角线边界提取与面高亮', () => {
  const object = makeQuadPlusHexMeshObject()
  const positions = new Float32Array([
    0, 0, 0,
    1, 0, 0,
    1, 1, 0,
    0, 1, 0,
    2, 0, 0,
    2.6, 0.5, 0,
    2.4, 1.1, 0,
    1.6, 1.2, 0,
  ])
  const indices = new Uint32Array([
    0, 1, 2,
    0, 2, 3,
    1, 4, 5,
    1, 5, 6,
    1, 6, 7,
    1, 7, 2,
  ])

  const poly = decodeMeshPolyTopology(object)
  assert.ok(poly !== null)
  assert.equal(poly.faceCount, 2)
  assert.equal(poly.quadCount, 1)
  assert.equal(poly.nGonCount, 1)

  const polyData = buildPolyMeshData(positions, indices, poly)
  assert.ok(polyData !== null)
  assert.deepEqual([...polyData.faceOfTriangle], [0, 0, 1, 1, 1, 1])

  // 四边形 4 条边 + 六边形 6 条边 - 1 条共享边 (1-2) = 9 条唯一多边形轮廓边。
  // 内部对角线 (0-2, 1-5, 1-6, 1-7) 绝不能出现在 polyEdges 里！
  assert.equal(polyData.polyEdges.length, 9)
  assert.ok(polyEdgeByVertices(polyData, 0, 1) !== null)
  assert.ok(polyEdgeByVertices(polyData, 1, 2) !== null)
  assert.equal(polyEdgeByVertices(polyData, 0, 2), null)
  assert.equal(polyEdgeByVertices(polyData, 1, 5), null)
  assert.equal(polyEdgeByVertices(polyData, 1, 6), null)
  assert.equal(polyEdgeByVertices(polyData, 1, 7), null)

  const wirePositions = polyEdgePositionsArray(positions, polyData.polyEdges)
  assert.equal(wirePositions.length, 9 * 6)

  // 高亮四边形（faceIndex = 0）：2 片三角形 = 18 floats；4 条外轮廓线 = 24 floats（无 0-2 对角线）。
  const quadHighlight = polyFaceHighlightBuffers(positions, indices, polyData, 0)
  assert.ok(quadHighlight !== null)
  assert.deepEqual(quadHighlight.triangleIndices, [0, 1])
  assert.equal(quadHighlight.positions.length, 2 * 9)
  assert.equal(quadHighlight.boundary.length, 4 * 6)

  // 高亮六边形（faceIndex = 1）：4 片三角形 = 36 floats；6 条外轮廓线 = 36 floats。
  const hexHighlight = polyFaceHighlightBuffers(positions, indices, polyData, 1)
  assert.ok(hexHighlight !== null)
  assert.deepEqual(hexHighlight.triangleIndices, [2, 3, 4, 5])
  assert.equal(hexHighlight.positions.length, 4 * 9)
  assert.equal(hexHighlight.boundary.length, 6 * 6)
})

test('ADR-0069 M1：buildDrawData 透传 poly 且兼容历史 quad；隐藏层/对象仍过滤', () => {
  const visiblePoly = makeQuadPlusHexMeshObject('ms-vis', true)
  const hiddenPoly = makeQuadPlusHexMeshObject('ms-hid', false)

  const quadOnly = encodeMeshGeometry(
    new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
    new Uint32Array([0, 1, 2, 0, 2, 3]),
  )
  const legacyQuadMesh = {
    id: 'ms-legacy-quad',
    kind: 'mesh',
    visible: true,
    layerId: 'layer-0',
    ...quadOnly,
    quad: encodeMeshQuadGeometry(new Uint32Array([0, 4]), new Uint32Array([0, 1, 2, 3])),
  }

  const doc = {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    layers: [{ id: 'layer-0', name: '0', visible: true, locked: false, color: '#ffffff', order: 0 }],
    currentLayerId: 'layer-0',
    objects: [visiblePoly, hiddenPoly, legacyQuadMesh],
  }

  assert.ok(decodeMeshPolyGeometry(visiblePoly) !== null)
  assert.ok(decodeMeshPolyGeometry(legacyQuadMesh) !== null)

  const sceneData = buildDrawData(doc)
  const byId = new Map(sceneData.meshes.map((m) => [m.id, m]))
  assert.ok(byId.get('ms-vis').poly !== undefined)
  assert.equal(byId.get('ms-vis').poly.faceCount, 2)
  assert.equal(byId.get('ms-vis').visible, true)
  assert.equal(byId.get('ms-hid').visible, false)
  assert.equal(byId.get('ms-legacy-quad').poly.quadCount, 1)
})

test('ADR-0069 M1：框选四边/六边网格按多边形面去重且边框选跳过对角线', () => {
  const object = makeQuadPlusHexMeshObject('ms-poly-pick', true)
  const doc = {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    layers: [{ id: 'layer-0', name: '0', visible: true, locked: false, color: '#ffffff', order: 0 }],
    currentLayerId: 'layer-0',
    objects: [object],
  }
  // 恒等投影矩阵（[-1,1] NDC 放大到 [0..800]x[0..600]，世界坐标 (0..3, 0..1.5) 映射到屏幕内）。
  const scaleToNdc = [
    0.2, 0, 0, 0,
    0, 0.2, 0, 0,
    0, 0, 0.2, 0,
    0, 0, 0, 1,
  ]
  const dragAll = { start: { x: 0, y: 0 }, end: { x: 800, y: 600 } }

  const facePick = selectMeshSubObjectsInRect(doc, scaleToNdc, 800, 600, dragAll, 'face')
  assert.equal(facePick.selections.length, 2)
  assert.deepEqual(
    facePick.selections.map((s) => s.faceIndex),
    [0, 1],
  )

  const edgePick = selectMeshSubObjectsInRect(doc, scaleToNdc, 800, 600, dragAll, 'edge')
  assert.equal(edgePick.selections.length, 9)
  // 确认内部对角线没有被选出。
  for (const sel of edgePick.selections) {
    const low = Math.min(sel.vertexA, sel.vertexB)
    const high = Math.max(sel.vertexA, sel.vertexB)
    assert.notEqual(`${low}:${high}`, '0:2')
    assert.notEqual(`${low}:${high}`, '1:5')
    assert.notEqual(`${low}:${high}`, '1:6')
    assert.notEqual(`${low}:${high}`, '1:7')
  }
})

test('ADR-0069 M1：同一多边形面不同三角形命中等效，命令上下文拿到准确 faceIndices', () => {
  assert.equal(
    sameSubSelection(
      { objectId: 'ms-1', kind: 'mesh-face', faceIndex: 1, triangleIndex: 2 },
      { objectId: 'ms-1', kind: 'mesh-face', faceIndex: 1, triangleIndex: 5 },
    ),
    true,
  )

  const state = createSubSelection({ mode: true, subMode: 'face' })
  state.applyFace({ objectId: 'ms-1', faceIndex: 1, triangleIndex: 2 })
  // Shift 点同一六边形面的另一片三角形，应去重为 1 个多边形面。
  state.applySubSelection(
    { objectId: 'ms-1', kind: 'mesh-face', faceIndex: 1, triangleIndex: 4 },
    { append: true },
  )
  assert.equal(state.snapshot().selections.length, 1)

  const editTarget = collectMeshEditTarget(state.snapshot().selections)
  assert.deepEqual(
    editTarget.faces.map((f) => f.faceIndex),
    [1],
  )
  assert.equal(editTarget.faces[0].faceIndex, 1)
})
