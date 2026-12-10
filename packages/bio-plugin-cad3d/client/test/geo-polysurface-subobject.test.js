/**
 * 多重曲面子对象（P261）纯函数测试：逐面三角形区间、面/边属性、框选、
 * 逐面颜色表与提取 payload。
 *
 * 没有 three/DOM：这些函数是视口、面板、命令层共用的同一份口径，先在 Node
 * 里断言边界（旧文档缺 triangleCount、越界、坏颜色、空来源）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  applyFaceColors,
  buildExtractedPolySurfacePayload,
  collectPolySurfaceSelectionTarget,
  faceColorOf,
  polyEdgeLength,
  polyEdgeMidpoint,
  polyFaceCentroid,
  polyFaceFromTriangle,
  polyFaceTriangleRange,
  polySurfaceFaceRanges,
  polySurfaceSubObjectProperties,
} from '../geo-polysurface-subobject.js'
import {
  POLY_EDGE_SUB_SELECTION,
  POLY_FACE_SUB_SELECTION,
  collectMeshEditTarget,
  normalizeSubSelection,
  subSelectionKey,
} from '../geo-subobject.js'

/** 两张面：面 0 两个三角（0/1），面 1 一个三角（2）。 */
const TOPOLOGY = {
  solid: false,
  faces: [
    { area: 2, triangleCount: 2 },
    { area: 1, triangleCount: 1 },
  ],
  edges: [
    { points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]], faceIndices: [0] },
    { points: [[0, 0, 0], [0, 1, 0]], faceIndices: [0, 1] },
  ],
}

const POSITIONS = new Float32Array([
  0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 2, 0, 0, 3, 0, 0, 3, 1, 0,
])
const INDICES = new Uint32Array([0, 1, 2, 0, 2, 3, 4, 5, 6])

const POLYSURFACE = {
  kind: 'polysurface',
  id: 'sf-1',
  topology: TOPOLOGY,
  faceColors: { 1: '#FF0000' },
}

test('polySurfaceFaceRanges：逐面 triangleCount 前缀和；旧对象不可映射', () => {
  const ranges = polySurfaceFaceRanges(TOPOLOGY)
  assert.equal(ranges.ok, true)
  assert.deepEqual(ranges.ranges, [
    { start: 0, end: 2 },
    { start: 2, end: 3 },
  ])
  assert.equal(ranges.triangleCount, 3)
  // P259 旧对象：任何一张面没有 triangleCount 就整体不可映射，不伪造。
  const legacy = polySurfaceFaceRanges({
    faces: [{ area: 2 }, { area: 1 }],
    edges: [],
  })
  assert.equal(legacy.ok, false)
  assert.match(legacy.reason, /P259/)
  assert.deepEqual(legacy.ranges, [])
  // 畸形输入不抛。
  assert.equal(polySurfaceFaceRanges(null).ok, false)
  assert.equal(polySurfaceFaceRanges({ faces: [{ area: 1, triangleCount: -2 }] }).ok, false)
})

test('polyFaceFromTriangle：区间边界与越界回落', () => {
  assert.deepEqual(polyFaceFromTriangle(TOPOLOGY, 0), { faceIndex: 0, mapped: true })
  assert.deepEqual(polyFaceFromTriangle(TOPOLOGY, 1), { faceIndex: 0, mapped: true })
  assert.deepEqual(polyFaceFromTriangle(TOPOLOGY, 2), { faceIndex: 1, mapped: true })
  // 越界/旧对象回落到三角形序号（mapped:false），与网格面口径一致。
  assert.deepEqual(polyFaceFromTriangle(TOPOLOGY, 3), { faceIndex: 3, mapped: false })
  assert.deepEqual(polyFaceFromTriangle({ faces: [{ area: 1 }] }, 0), {
    faceIndex: 0,
    mapped: false,
  })
  assert.equal(polyFaceFromTriangle(TOPOLOGY, -1), null)
  assert.deepEqual(polyFaceTriangleRange(TOPOLOGY, 1), { start: 2, end: 3 })
  assert.equal(polyFaceTriangleRange(TOPOLOGY, 9), null)
})

test('polyEdgeLength / polyEdgeMidpoint：折线长度与弧长中点', () => {
  assert.equal(polyEdgeLength([[0, 0, 0], [3, 4, 0]]), 5)
  assert.equal(polyEdgeLength([[0, 0, 0], [2, 0, 0], [2, 2, 0]]), 4)
  assert.equal(polyEdgeLength([[0, 0, 0]]), null)
  assert.equal(polyEdgeLength(null), null)
  assert.deepEqual(polyEdgeMidpoint([[0, 0, 0], [2, 0, 0]]), [1, 0, 0])
  // 两段等长：中点在转折点。
  assert.deepEqual(polyEdgeMidpoint([[0, 0, 0], [2, 0, 0], [2, 2, 0]]), [2, 0, 0])
  assert.deepEqual(polyEdgeMidpoint([[0, 0, 0], [0, 0, 0]]), [0, 0, 0])
})

test('polyFaceCentroid：该面三角形顶点平均；越界返回 null', () => {
  const range = polyFaceTriangleRange(TOPOLOGY, 0)
  assert.deepEqual(polyFaceCentroid(POSITIONS, INDICES, range), [0.5, 0.5, 0])
  assert.equal(polyFaceCentroid(POSITIONS, INDICES, null), null)
  assert.equal(polyFaceCentroid(POSITIONS, INDICES, { start: 9, end: 12 }), null)
})

test('polySurfaceSubObjectProperties：面面积/三角/相邻边/颜色；边长度/相邻面', () => {
  const face = polySurfaceSubObjectProperties(POLYSURFACE, 'face', 1)
  assert.deepEqual(face, {
    kind: 'face',
    index: 1,
    area: 1,
    triangleCount: 1,
    adjacentEdges: 1,
    color: '#FF0000',
  })
  const edge = polySurfaceSubObjectProperties(POLYSURFACE, 'edge', 1)
  assert.equal(edge.kind, 'edge')
  assert.equal(edge.index, 1)
  assert.equal(edge.length, 1)
  assert.deepEqual(edge.faceIndices, [0, 1])
  assert.equal(polySurfaceSubObjectProperties(POLYSURFACE, 'face', 9), null)
  assert.equal(polySurfaceSubObjectProperties({ kind: 'mesh' }, 'face', 0), null)
  assert.equal(faceColorOf(POLYSURFACE, 0), null)
  assert.equal(faceColorOf(POLYSURFACE, 1), '#FF0000')
})

test('子选择 kind：poly-face/poly-edge 与网格面边互不串键', () => {
  const face = normalizeSubSelection({ objectId: 'sf-1', kind: POLY_FACE_SUB_SELECTION, faceIndex: 2 })
  assert.deepEqual(face, { objectId: 'sf-1', faceIndex: 2, kind: 'poly-face' })
  assert.match(subSelectionKey(face), /\|polyface\|2$/)
  const meshFace = normalizeSubSelection({ objectId: 'ms-1', kind: 'mesh-face', faceIndex: 2 })
  assert.notEqual(subSelectionKey(face), subSelectionKey(meshFace))
  const edge = normalizeSubSelection({
    objectId: 'sf-1',
    kind: POLY_EDGE_SUB_SELECTION,
    edgeIndex: 3,
  })
  assert.deepEqual(edge, { objectId: 'sf-1', edgeIndex: 3, kind: 'poly-edge' })
  assert.match(subSelectionKey(edge), /\|polyedge\|3$/)
  // 缺面号/边号不合法。
  assert.equal(normalizeSubSelection({ objectId: 'sf-1', kind: 'poly-face' }), null)
  assert.equal(normalizeSubSelection({ objectId: 'sf-1', kind: 'poly-edge' }), null)
  // 多重曲面子对象不是网格编辑输入：collectMeshEditTarget 不把它当三角面。
  const target = collectMeshEditTarget([
    { objectId: 'sf-1', kind: 'poly-face', faceIndex: 2 },
    { objectId: 'sf-1', kind: 'poly-edge', edgeIndex: 3 },
  ])
  assert.equal(target.count, 2)
  assert.deepEqual(target.faces, [])
  assert.deepEqual(target.edges, [])
  assert.deepEqual(target.byObject, [
    { objectId: 'sf-1', vertexIndices: [], edgeIndices: [], triangleIndices: [] },
  ])
})

test('collectPolySurfaceSelectionTarget：按对象分组面/边', () => {
  const target = collectPolySurfaceSelectionTarget([
    { objectId: 'sf-1', kind: 'poly-face', faceIndex: 0 },
    { objectId: 'sf-1', kind: 'poly-face', faceIndex: 2 },
    { objectId: 'sf-1', kind: 'poly-edge', edgeIndex: 1 },
    { objectId: 'sf-2', kind: 'poly-face', faceIndex: 1 },
    { objectId: 'ms-1', kind: 'mesh-face', faceIndex: 0 },
  ])
  assert.deepEqual(target.faces, [
    { objectId: 'sf-1', faceIndex: 0 },
    { objectId: 'sf-1', faceIndex: 2 },
    { objectId: 'sf-2', faceIndex: 1 },
  ])
  assert.deepEqual(target.edges, [{ objectId: 'sf-1', edgeIndex: 1 }])
  assert.deepEqual(target.byObject, [
    { objectId: 'sf-1', faceIndices: [0, 2], edgeIndices: [1] },
    { objectId: 'sf-2', faceIndices: [1], edgeIndices: [] },
  ])
  assert.deepEqual(collectPolySurfaceSelectionTarget(null), { faces: [], edges: [], byObject: [] })
})

test('applyFaceColors：设置/清除/整表替换；坏颜色/坏面号零变化', () => {
  const set = applyFaceColors({ 0: '#00FF00' }, [1, 2], '#ff0000')
  assert.equal(set.ok, true)
  assert.deepEqual(set.faceColors, { 0: '#00FF00', 1: '#FF0000', 2: '#FF0000' })
  const cleared = applyFaceColors(set.faceColors, [1], null)
  assert.deepEqual(cleared.faceColors, { 0: '#00FF00', 2: '#FF0000' })
  const badColor = applyFaceColors({}, [0], 'red')
  assert.equal(badColor.ok, false)
  const badIndex = applyFaceColors({}, [-1], '#FFFFFF')
  assert.equal(badIndex.ok, false)
  const empty = applyFaceColors({}, [], '#FFFFFF')
  assert.equal(empty.ok, false)
})

test('buildExtractedPolySurfacePayload：来源可选；缺快照字段给可操作原因', () => {
  const snapshot = {
    brep: { codec: 'occt-brep@1', dataBase64: 'AAAA' },
    topology: TOPOLOGY,
    mesh: { positionsBase64: 'AA==', indicesBase64: 'AA==' },
    area: 3,
    bounds: { min: [0, 0, 0], max: [1, 1, 0] },
    valid: true,
  }
  const kept = buildExtractedPolySurfacePayload('sf-1', snapshot)
  assert.equal(kept.ok, true)
  assert.deepEqual(kept.payload.sources, ['sf-1'])
  assert.equal(kept.payload.kind, 'polysurface')
  assert.equal(kept.payload.valid, true)
  // Explode：来源空串 → sources 为空（同事务删除原对象不被引用保护拦住）。
  const detached = buildExtractedPolySurfacePayload('', snapshot)
  assert.equal(detached.ok, true)
  assert.deepEqual(detached.payload.sources, [])
  assert.equal(buildExtractedPolySurfacePayload('sf-1', null).ok, false)
  assert.match(buildExtractedPolySurfacePayload('sf-1', { ...snapshot, brep: { codec: 'occt-brep@1', dataBase64: '' } }).message, /brep/)
  assert.equal(buildExtractedPolySurfacePayload('sf-1', { ...snapshot, mesh: {} }).ok, false)
  assert.equal(buildExtractedPolySurfacePayload('sf-1', { ...snapshot, area: Number.NaN }).ok, false)
})
