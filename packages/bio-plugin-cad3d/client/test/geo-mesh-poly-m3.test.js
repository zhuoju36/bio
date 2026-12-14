/**
 * 多边形网格 M3 拓扑编辑与「布尔后可选 QuadRemesh」测试（ADR-0069 M3）。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { validateArchDocument } from '../../../bio-geo/dist/validation.js'
import { encodeMeshGeometry, encodeMeshPolyGeometry } from '../geo-model.js'
import {
  polyMeshCollapseEdgePatch,
  polyMeshKnifeCutPatch,
  polyMeshLoopCutPatch,
  polyMeshSplitFacePatch,
} from '../geo-mesh-poly-m3.js'
import { GEO_MESH_ENDPOINTS, createGeoMeshSession } from '../geo-mesh-session.js'

function makeUnitQuadCube(id = 'ms-1', dx = 0) {
  const positions = new Float32Array([
    dx + 0, 0, 0, dx + 1, 0, 0, dx + 1, 1, 0, dx + 0, 1, 0,
    dx + 0, 0, 1, dx + 1, 0, 1, dx + 1, 1, 1, dx + 0, 1, 1,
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

function makeQuadStrip(id = 'ms-2') {
  const positions = new Float32Array([
    0, 0, 0, 1, 0, 0, 2, 0, 0,
    2, 1, 0, 1, 1, 0, 0, 1, 0,
  ])
  const indices = new Uint32Array([0, 1, 4, 0, 4, 5, 1, 2, 3, 1, 3, 4])
  return {
    id,
    kind: 'mesh',
    layerId: 'ly-1',
    ...encodeMeshGeometry(positions, indices),
    poly: encodeMeshPolyGeometry(
      new Uint32Array([0, 4, 8]),
      new Uint32Array([0, 1, 4, 5, 1, 2, 3, 4]),
      indices,
    ),
  }
}

function assertValidPatchDoc(object, res) {
  const doc = {
    format: 'bio-arch',
    version: 6,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '0', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: 0, surface: 0, mesh: 10, layer: 1, annotation: 0, block: 0 },
    objects: [
      {
        ...object,
        ...res.patch,
        vertexCount: res.stats.vertexCount,
        triangleCount: res.stats.triangleCount,
      },
    ],
  }
  const issues = validateArchDocument(doc)
  assert.deepEqual(issues, [], JSON.stringify(issues))
}

test('M3：split_face 按顶点对与切割平面剖分四边面，无 T-junction 与非流形边', () => {
  const cube = makeUnitQuadCube()
  const byVerts = polyMeshSplitFacePatch(cube, { faceIndex: 1, vertices: [4, 6] })
  assert.equal(byVerts.ok, true)
  assert.equal(byVerts.stats.faceCount, 7)
  assert.equal(byVerts.stats.topology.nonManifoldEdges, 0)
  assert.equal(byVerts.stats.topology.eulerCharacteristic, 2)
  assertValidPatchDoc(cube, byVerts)

  const byPlane = polyMeshSplitFacePatch(cube, {
    faceIndex: 1,
    planeOrigin: [0.5, 0, 0],
    planeNormal: [1, 0, 0],
  })
  assert.equal(byPlane.ok, true)
  assert.equal(byPlane.stats.faceCount, 7)
  assert.equal(byPlane.stats.topology.boundaryEdges, 0)
  assert.equal(byPlane.stats.topology.nonManifoldEdges, 0)
  assert.equal(byPlane.stats.topology.eulerCharacteristic, 2)
  assertValidPatchDoc(cube, byPlane)
})

test('M3：knife_cut 与 loop_cut 切穿四边体保持 10 张四边面与闭合流形 Euler=2', () => {
  const cube = makeUnitQuadCube()
  const knife = polyMeshKnifeCutPatch(cube, {
    planeOrigin: [0.5, 0, 0],
    planeNormal: [1, 0, 0],
  })
  assert.equal(knife.ok, true)
  assert.equal(knife.stats.faceCount, 10)
  assert.equal(knife.stats.quadCount, 10)
  assert.equal(knife.stats.topology.closed, true)
  assertValidPatchDoc(cube, knife)

  const loop = polyMeshLoopCutPatch(cube, { edge: [0, 4], factor: 0.5 })
  assert.equal(loop.ok, true)
  assert.equal(loop.stats.faceCount, 10)
  assert.equal(loop.stats.quadCount, 10)
  assert.equal(loop.stats.topology.closed, true)
  assert.equal(loop.stats.topology.eulerCharacteristic, 2)
  assertValidPatchDoc(cube, loop)
})

test('M3：collapse_edge 缩减四边条带为 1 四边 + 1 三边，并拒绝四面体塌陷', () => {
  const strip = makeQuadStrip()
  const collapsed = polyMeshCollapseEdgePatch(strip, { edge: [2, 3], keepFactor: 0.5 })
  assert.equal(collapsed.ok, true)
  assert.equal(collapsed.stats.faceCount, 2)
  assert.equal(collapsed.stats.quadCount, 1)
  assert.equal(collapsed.stats.topology.nonManifoldEdges, 0)
  assertValidPatchDoc(strip, collapsed)

  // 四面体坍缩必须被拓扑守卫拒绝
  const tetPos = new Float32Array([0, 0, 0, 1, 0, 0, 0.5, 1, 0, 0.5, 0.5, 1])
  const tetIdx = new Uint32Array([0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3])
  const tet = {
    id: 'ms-3',
    kind: 'mesh',
    layerId: 'ly-1',
    ...encodeMeshGeometry(tetPos, tetIdx),
    poly: encodeMeshPolyGeometry(new Uint32Array([0, 3, 6, 9, 12]), tetIdx, tetIdx),
  }
  const rejected = polyMeshCollapseEdgePatch(tet, { edge: [0, 1], keepFactor: 0.5 })
  assert.equal(rejected.ok, false)
})

test('M3：布尔默认不偷偷重网格；显式传 quadRemesh 时接续四边重网格并写入 schema v2 poly', async () => {
  const boxA = makeUnitQuadCube('ms-1', 0)
  const boxB = makeUnitQuadCube('ms-2', 0.5)
  const doc = {
    format: 'bio-arch',
    version: 6,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '0', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: 0, surface: 0, mesh: 2, layer: 1, annotation: 0, block: 0 },
    objects: [boxA, boxB],
  }

  let nextMeshId = 1
  const calls = []
  const writes = []
  const cubeMeshData = {
    positions: Array.from([
      0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
      0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
    ]),
    indices: Array.from([
      3, 2, 1, 3, 1, 0, 4, 5, 6, 4, 6, 7,
      0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5,
      2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
    ]),
  }
  const infoOf = (meshId) => ({
    meshId,
    vertexCount: 8,
    triangleCount: 12,
    volume: 1,
    area: 6,
    manifold: true,
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
  })
  const fakeFetch = async (url, init) => {
    calls.push(url)
    const body = JSON.parse(init?.body ?? '{}')
    if (url === GEO_MESH_ENDPOINTS.create || url === GEO_MESH_ENDPOINTS.boolean) {
      const id = `km-${nextMeshId++}`
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, info: infoOf(id) }),
        text: async () => JSON.stringify({ ok: true, info: infoOf(id) }),
      }
    }
    if (url === GEO_MESH_ENDPOINTS.quadremesh) {
      const id = `km-${nextMeshId++}`
      const payload = {
        ok: true,
        info: infoOf(id),
        quad: {
          faceOffsetsBase64: boxA.poly.faceOffsetsBase64,
          faceVerticesBase64: boxA.poly.faceVerticesBase64,
          faceCount: 6,
          quadCount: 6,
        },
        quality: {
          backend: 'autoremesher-wasm@test',
          elapsedMs: 12,
          targetEdgeLength: 0.25,
          targetQuadCount: 6,
          inputWatertight: true,
          vertexCount: 8,
          faceCount: 6,
          quadCount: 6,
          triangleCount: 0,
          nGonCount: 0,
          quadRatio: 1,
          faceSizeHistogram: [{ size: 4, count: 6 }],
          interiorVertexCount: 8,
          irregularInteriorVertices: 0,
          irregularInteriorRatio: 0,
          boundaryEdges: 0,
          boundaryEdgeLength: 0,
          inputBoundaryEdgeLength: 0,
          nonManifoldEdges: 0,
          manifold: true,
          watertight: true,
          meanEdgeLength: 1,
          edgeLengthDeviation: 0,
          targetDeviation: 0,
          area: 6,
          inputArea: 6,
          areaError: 0,
          volume: 1,
          inputVolume: 1,
          volumeError: 0,
          faceLoss: 0,
          checks: [{ id: 'quad-coverage', label: '覆盖率', pass: true, actual: 1, limit: 0.9, unit: 'ratio' }],
          warnings: [],
        },
      }
      return {
        ok: true,
        status: 200,
        json: async () => payload,
        text: async () => JSON.stringify(payload),
      }
    }
    if (url === GEO_MESH_ENDPOINTS.read) {
      const payload = { ok: true, mesh: cubeMeshData }
      return {
        ok: true,
        status: 200,
        json: async () => payload,
        text: async () => JSON.stringify(payload),
      }
    }
    if (url === GEO_MESH_ENDPOINTS.dispose) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true }),
        text: async () => JSON.stringify({ ok: true }),
      }
    }
    throw new Error(`unexpected fetch ${url} ${JSON.stringify(body)}`)
  }

  const session = createGeoMeshSession({
    fetchImpl: fakeFetch,
    geoSession: {
      getState: () => ({ loaded: true, document: doc, selectedId: 'ms-1', selectedIds: ['ms-1'] }),
      subscribe: () => () => {},
      select: () => {},
      create: async (payload) => {
        writes.push(payload)
        return { ok: true, id: 'ms-new' }
      },
      update: async () => ({ ok: true }),
      script: async () => ({ ok: true, ids: ['ms-new'] }),
    },
  })

  await session.sync(doc)

  // 1) 默认布尔：不得调用 /api/mesh/quadremesh，写出不含 quad/poly 的精确布尔三角网。
  const plainBool = await session.booleanToDocument('ms-1', 'ms-2', 'union')
  assert.equal(plainBool.ok, true, JSON.stringify(plainBool))
  assert.equal(calls.includes(GEO_MESH_ENDPOINTS.quadremesh), false)
  assert.equal(writes[0].poly, undefined)
  assert.equal(writes[0].quad, undefined)

  // 2) 显式 quadRemesh：才执行 QuadRemesh 并写入 schema v2 poly + triCacheHash。
  const remeshedBool = await session.booleanToDocument('ms-1', 'ms-2', 'union', {
    quadRemesh: { targetEdgeLength: 0.25 },
  })
  assert.equal(remeshedBool.ok, true, JSON.stringify(remeshedBool))
  assert.equal(remeshedBool.remeshed, true)
  assert.equal(calls.includes(GEO_MESH_ENDPOINTS.quadremesh), true)
  assert.equal(writes[1].poly.faceCount, 6)
  assert.equal(writes[1].poly.quadCount, 6)
  assert.equal(writes[1].poly.nGonCount, 0)
  assert.match(writes[1].poly.triCacheHash, /^[0-9a-f]{16}$/)
})
