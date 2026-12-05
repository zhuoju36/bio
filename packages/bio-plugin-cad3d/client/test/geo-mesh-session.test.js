/**
 * 网格内核会话测试（Node + mock fetch，不加载 three / DOM）。
 *
 * 钉住 P176/M5b 的客户端契约：
 *  - 文档网格 → POST /api/mesh（按几何签名缓存，重复操作零请求）；
 *  - 布尔：两个文档网格建内核对象 → /api/mesh/boolean → read → 写文档；
 *  - 减面：simplify → read → /api/geo/update 替换原对象；
 *  - 修复：只有焊缝/去退化/翻面才更新文档；边界边只是统计；
 *  - 测量/导出原样返回内核数字/文件名；503/400/422 的 message 原文进结果；
 *  - 删除对象/换文档 dispose 内核网格；所有操作串行执行。
 */

import assert from 'node:assert/strict'
import { normalizeLegacyObjects } from './curve-fixtures.js'
import { test } from 'node:test'

import { encodeMeshGeometry, meshAverageEdgeLength } from '../geo-model.js'
import {
  GEO_MESH_ENDPOINTS,
  MESH_EDIT_OPS,
  createGeoMeshSession,
  meshFormatFromFilename,
} from '../geo-mesh-session.js'

const CUBE_POSITIONS = [
  0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
  0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
]
const CUBE_INDICES = [
  0, 2, 1, 0, 3, 2,
  4, 5, 6, 4, 6, 7,
  0, 1, 5, 0, 5, 4,
  3, 7, 6, 3, 6, 2,
  0, 4, 7, 0, 7, 3,
  1, 2, 6, 1, 6, 5,
]

function cubeEncoded(offsetX = 0) {
  const positions = Float32Array.from(CUBE_POSITIONS)
  if (offsetX !== 0) {
    for (let index = 0; index < positions.length; index += 3) positions[index] += offsetX
  }
  return encodeMeshGeometry(positions, Uint32Array.from(CUBE_INDICES))
}

/** Uint32 数组 → 文档同口径的小端 base64（四边拓扑用）。 */
function encodeUint32Base64(values) {
  const bytes = Buffer.alloc(values.length * 4)
  values.forEach((value, index) => bytes.writeUInt32LE(value, index * 4))
  return bytes.toString('base64')
}

const QUAD_CUBE = {
  faceOffsets: [0, 4, 8, 12, 16, 20, 24],
  faceVertices: [0, 3, 2, 1, 4, 5, 6, 7, 0, 1, 5, 4, 1, 2, 6, 5, 2, 3, 7, 6, 3, 0, 4, 7],
}

function quadPayload() {
  return {
    faceOffsetsBase64: encodeUint32Base64(QUAD_CUBE.faceOffsets),
    faceVerticesBase64: encodeUint32Base64(QUAD_CUBE.faceVertices),
    faceCount: 6,
    quadCount: 6,
  }
}

function quadQuality() {
  return {
    backend: 'autoremesher-wasm@4a49f82',
    elapsedMs: 21,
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
    irregularInteriorVertices: 8,
    irregularInteriorRatio: 1,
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
    checks: [{ id: 'quad-coverage', label: '四边覆盖率', pass: true, actual: 1, limit: 0.9, unit: 'ratio' }],
    warnings: [],
  }
}

function cubeMesh(id, offsetX = 0) {
  return { kind: 'mesh', id, layerId: 'ly-1', ...cubeEncoded(offsetX), style: { name: id } }
}

function makeDocument(objects) {
  return {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: 0, surface: 0, mesh: objects.length, layer: 1 },
    objects: normalizeLegacyObjects(objects),
  }
}

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body
    },
  }
}

function infoOf(meshId, extra = {}) {
  return {
    meshId,
    vertexCount: 8,
    triangleCount: 12,
    volume: 1,
    area: 6,
    manifold: true,
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    ...extra,
  }
}

/** M1 编辑统计的默认形态（测试按需覆盖单项）。 */
function editStats(extra = {}) {
  return {
    weldedVertices: 0,
    unweldedVertices: 0,
    removedVertices: 0,
    removedTriangles: 0,
    duplicateTriangles: 0,
    flippedTriangles: 0,
    filledHoles: 0,
    skippedHoles: 0,
    addedTriangles: 0,
    boundaryEdges: 0,
    nonManifoldEdges: 0,
    manifold: true,
    ...extra,
  }
}

/** 把内核网格的 base64 payload 还原成 `/api/mesh/read` 返回的数组形态。 */
function readPayload(payload) {
  const positions = Buffer.from(payload.positionsBase64, 'base64')
  const indices = Buffer.from(payload.indicesBase64, 'base64')
  const positionValues = []
  for (let index = 0; index + 3 < positions.length; index += 4) {
    positionValues.push(positions.readFloatLE(index))
  }
  const indexValues = []
  for (let index = 0; index + 3 < indices.length; index += 4) {
    indexValues.push(indices.readUInt32LE(index))
  }
  const normalValues = []
  if (typeof payload.normalsBase64 === 'string') {
    const normalBytes = Buffer.from(payload.normalsBase64, 'base64')
    for (let index = 0; index + 3 < normalBytes.length; index += 4) {
      normalValues.push(normalBytes.readFloatLE(index))
    }
  }
  const mesh = {
    positions: positionValues,
    indices: indexValues,
    faceOfTriangle: [],
    edges: [],
  }
  if (normalValues.length > 0) mesh.normals = normalValues
  return mesh
}

function makeFakeGeoSession() {
  const calls = []
  let selected = null
  let counter = 0
  return {
    calls,
    get selected() {
      return selected
    },
    async create(payload) {
      calls.push({ method: 'create', payload })
      counter += 1
      const id = `ms-${9 + counter}`
      selected = id
      return { ok: true, id }
    },
    async update(id, patch) {
      calls.push({ method: 'update', id, patch })
      return { ok: true, id }
    },
    async script(actions) {
      calls.push({ method: 'script', actions })
      const ids = []
      for (const action of actions) {
        if (action.op !== 'create') continue
        for (const spec of action.objects) {
          counter += 1
          ids.push(`ms-${9 + counter}`)
        }
      }
      if (ids.length > 0) selected = ids[0]
      return { ok: true, ids, results: [] }
    },
    async createBatch(specs) {
      calls.push({ method: 'createBatch', specs })
      const ids = specs.map(() => {
        counter += 1
        return `ms-${9 + counter}`
      })
      if (ids.length > 0) selected = ids[0]
      return { ok: true, ids }
    },
    select(id) {
      selected = id
      return id
    },
  }
}

/**
 * mock 内核：默认是一条完整可用的内核；`overrides[path]` 覆盖单个端点。
 * 返回的 `calls` 记录每个请求的 path/payload，断言请求序列与请求体。
 */
function makeHarness({ document, geoSession, overrides = {} } = {}) {
  const calls = []
  const meshes = new Map()
  let meshCounter = 0
  let repairStats = { weldedVertices: 2, removedTriangles: 1, flippedTriangles: 0, boundaryEdges: 0, nonManifoldEdges: 0 }

  function nextMesh(payload) {
    meshCounter += 1
    const meshId = `mesh-${meshCounter}`
    meshes.set(meshId, payload ?? cubeEncoded())
    return meshId
  }

  const handlers = {
    [GEO_MESH_ENDPOINTS.create]: ({ payload }) => {
      const meshId = nextMesh({
        positionsBase64: payload.positionsBase64,
        indicesBase64: payload.indicesBase64,
        ...(payload.normalsBase64 === undefined ? {} : { normalsBase64: payload.normalsBase64 }),
      })
      return { status: 200, body: { ok: true, info: infoOf(meshId) } }
    },
    [GEO_MESH_ENDPOINTS.boolean]: ({ payload }) => {
      const meshId = nextMesh({
        positionsBase64: meshes.get(payload.a).positionsBase64,
        indicesBase64: meshes.get(payload.a).indicesBase64,
      })
      return {
        status: 200,
        body: {
          ok: true,
          info: infoOf(meshId, { volume: 1.5, area: 8 }),
          stats: {
            op: payload.op,
            beforeTriangles: [12, 12],
            afterTriangles: 12,
            watertight: {
              manifold: true,
              boundaryEdges: 0,
              nonManifoldEdges: 0,
              watertight: true,
            },
          },
        },
      }
    },
    [GEO_MESH_ENDPOINTS.split]: ({ payload }) => {
      const source = meshes.get(payload.meshId)
      const positiveId = nextMesh({
        positionsBase64: source.positionsBase64,
        indicesBase64: source.indicesBase64,
      })
      const negativeId = nextMesh({
        positionsBase64: source.positionsBase64,
        indicesBase64: source.indicesBase64,
      })
      return {
        status: 200,
        body: {
          ok: true,
          positive: infoOf(positiveId, {
            triangleCount: 8,
            volume: 0.5,
            bounds: { min: [0, 0, 0.5], max: [1, 1, 1] },
          }),
          negative: infoOf(negativeId, {
            triangleCount: 7,
            volume: 0.5,
            bounds: { min: [0, 0, 0], max: [1, 1, 0.5] },
          }),
          stats: {
            inputTriangles: 12,
            positiveTriangles: 8,
            negativeTriangles: 7,
            positiveSourceTriangles: 10,
            negativeSourceTriangles: 9,
            cutEdges: 8,
            cutVertices: 8,
            cappedLoops: payload.cap === true ? 2 : 0,
            positive: { manifold: false, boundaryEdges: 8, nonManifoldEdges: 0, watertight: false },
            negative: { manifold: false, boundaryEdges: 8, nonManifoldEdges: 0, watertight: false },
          },
        },
      }
    },
    [GEO_MESH_ENDPOINTS.trim]: ({ payload }) => {
      const source = meshes.get(payload.meshId)
      const meshId = nextMesh({
        positionsBase64: source.positionsBase64,
        indicesBase64: source.indicesBase64,
      })
      return {
        status: 200,
        body: {
          ok: true,
          info: infoOf(meshId, {
            triangleCount: 8,
            volume: 0.5,
            bounds: { min: [0, 0, 0.5], max: [1, 1, 1] },
          }),
          stats: {
            mode: payload.mode ?? 'plane',
            keepSide: payload.mode === 'boundary'
              ? payload.keepInside === false
                ? 'outside'
                : 'inside'
              : payload.keepSide ?? 'positive',
            beforeTriangles: 12,
            afterTriangles: 8,
            removedTriangles: 2,
            cutEdges: 8,
            cappedLoops: payload.cap === true ? 1 : 0,
            watertight: {
              manifold: payload.cap === true || payload.mode === 'boundary',
              boundaryEdges: payload.cap === true || payload.mode === 'boundary' ? 0 : 8,
              nonManifoldEdges: 0,
              watertight: payload.cap === true || payload.mode === 'boundary',
            },
          },
        },
      }
    },
    [GEO_MESH_ENDPOINTS.join]: ({ payload }) => {
      const source = meshes.get(payload.meshIds[0])
      const meshId = nextMesh({
        positionsBase64: source.positionsBase64,
        indicesBase64: source.indicesBase64,
      })
      return {
        status: 200,
        body: {
          ok: true,
          info: infoOf(meshId, { vertexCount: 16, triangleCount: 24, volume: 2 }),
          stats: {
            inputMeshes: payload.meshIds.length,
            inputVertices: 16,
            inputTriangles: 24,
            outputVertices: 16,
            outputTriangles: 24,
            weldedVertices: 0,
            watertight: { manifold: true, boundaryEdges: 0, nonManifoldEdges: 0, watertight: true },
          },
        },
      }
    },
    [GEO_MESH_ENDPOINTS.extractEdges]: () => ({
      status: 200,
      body: {
        ok: true,
        edges: {
          boundaryEdges: 8,
          featureEdges: 12,
          lines: [
            {
              kind: 'boundary',
              closed: true,
              points: [
                [0, 0, 0],
                [1, 0, 0],
                [1, 1, 0],
                [0, 1, 0],
              ],
            },
            {
              kind: 'feature',
              closed: false,
              points: [
                [0, 0, 0],
                [0, 0, 1],
              ],
            },
          ],
        },
      },
    }),
    [GEO_MESH_ENDPOINTS.simplify]: ({ payload }) => {
      const meshId = nextMesh({
        positionsBase64: meshes.get(payload.meshId).positionsBase64,
        indicesBase64: meshes.get(payload.meshId).indicesBase64,
      })
      return {
        status: 200,
        body: {
          ok: true,
          info: infoOf(meshId, { triangleCount: 6 }),
          stats: {
            beforeTriangles: 12,
            afterTriangles: 6,
            targetTriangles: payload.targetTriangleCount ?? 6,
            resultError: 0.0123,
          },
        },
      }
    },
    [GEO_MESH_ENDPOINTS.smooth]: ({ payload }) => {
      const meshId = nextMesh({
        positionsBase64: meshes.get(payload.meshId).positionsBase64,
        indicesBase64: meshes.get(payload.meshId).indicesBase64,
      })
      return {
        status: 200,
        body: {
          ok: true,
          info: infoOf(meshId),
          stats: {
            method: payload.method ?? 'laplacian',
            iterations: payload.iterations ?? 10,
            factor: payload.factor ?? 0.5,
            movedVertices: 9,
            pinnedBoundaryVertices: payload.preserveBoundary === false ? 0 : 12,
            pinnedFeatureVertices: 0,
            maxDisplacement: 0.0123,
            volumeBefore: 0,
            volumeAfter: 0,
            boundaryEdges: 12,
            nonManifoldEdges: 0,
            manifold: false,
          },
        },
      }
    },
    [GEO_MESH_ENDPOINTS.remesh]: ({ payload }) => {
      const meshId = nextMesh({
        positionsBase64: meshes.get(payload.meshId).positionsBase64,
        indicesBase64: meshes.get(payload.meshId).indicesBase64,
      })
      return {
        status: 200,
        body: {
          ok: true,
          info: infoOf(meshId, { triangleCount: 240, volume: 0.998413 }),
          warnings: ['闭合实体体积相对误差 3.17% 超过 1%'],
          stats: {
            beforeTriangles: 12,
            afterTriangles: 240,
            targetEdgeLength: 0.25,
            targetTriangleCount: payload.targetTriangleCount ?? null,
            iterations: 5,
            warnings: ['闭合实体体积相对误差 3.17% 超过 1%'],
          },
        },
      }
    },
    [GEO_MESH_ENDPOINTS.quadremesh]: ({ payload }) => {
      const source = meshes.get(payload.meshId)
      const meshId = nextMesh({
        positionsBase64: source.positionsBase64,
        indicesBase64: source.indicesBase64,
      })
      return {
        status: 200,
        body: {
          ok: true,
          info: infoOf(meshId, { vertexCount: 8, triangleCount: 12 }),
          quad: quadPayload(),
          quality: quadQuality(),
          stats: {
            targetEdgeLength: payload.targetEdgeLength,
            targetQuadCount: 6,
            inputTriangles: 12,
            quadCount: 6,
            quadRatio: 1,
            boundaryEdges: 0,
            nonManifoldEdges: 0,
            watertight: true,
            elapsedMs: 21,
            warnings: ['内部奇异点占比 100.00%'],
          },
        },
      }
    },
    [GEO_MESH_ENDPOINTS.repair]: () => {
      const meshId = nextMesh(cubeEncoded())
      return {
        status: 200,
        body: {
          ok: true,
          result: { meshId, info: infoOf(meshId), ...repairStats },
        },
      }
    },
    [GEO_MESH_ENDPOINTS.weld]: ({ payload }) => {
      const source = meshes.get(payload.meshId)
      const meshId = nextMesh({
        positionsBase64: source.positionsBase64,
        indicesBase64: source.indicesBase64,
      })
      return {
        status: 200,
        body: {
          ok: true,
          info: infoOf(meshId, { vertexCount: 8 }),
          stats: editStats({ weldedVertices: 28 }),
        },
      }
    },
    [GEO_MESH_ENDPOINTS.unweld]: ({ payload }) => {
      const source = meshes.get(payload.meshId)
      const meshId = nextMesh({
        positionsBase64: source.positionsBase64,
        indicesBase64: source.indicesBase64,
      })
      return {
        status: 200,
        body: {
          ok: true,
          info: infoOf(meshId, { vertexCount: 24, manifold: false }),
          stats: editStats({ unweldedVertices: 16, boundaryEdges: 24, manifold: false }),
        },
      }
    },
    [GEO_MESH_ENDPOINTS.cleanup]: ({ payload }) => {
      const source = meshes.get(payload.meshId)
      const meshId = nextMesh({
        positionsBase64: source.positionsBase64,
        indicesBase64: source.indicesBase64,
      })
      return {
        status: 200,
        body: {
          ok: true,
          info: infoOf(meshId, { triangleCount: 12 }),
          stats: editStats({ removedTriangles: 2, duplicateTriangles: 1 }),
        },
      }
    },
    [GEO_MESH_ENDPOINTS.normals]: ({ payload }) => {
      const source = meshes.get(payload.meshId)
      const meshId = nextMesh({
        positionsBase64: source.positionsBase64,
        indicesBase64: source.indicesBase64,
      })
      return {
        status: 200,
        body: {
          ok: true,
          info: infoOf(meshId),
          stats: editStats({ flippedTriangles: 12 }),
        },
      }
    },
    [GEO_MESH_ENDPOINTS.fillHoles]: ({ payload }) => {
      const source = meshes.get(payload.meshId)
      const meshId = nextMesh({
        positionsBase64: source.positionsBase64,
        indicesBase64: source.indicesBase64,
      })
      return {
        status: 200,
        body: {
          ok: true,
          info: infoOf(meshId, { triangleCount: 14 }),
          stats: editStats({ filledHoles: 1, addedTriangles: 3, boundaryEdges: 0 }),
        },
      }
    },
    [GEO_MESH_ENDPOINTS.boundary]: () => ({
      status: 200,
      body: {
        ok: true,
        boundary: {
          boundaryEdges: 3,
          edges: [
            [0, 1],
            [1, 2],
            [2, 0],
          ],
          loops: [[0, 1, 2]],
        },
      },
    }),
    [GEO_MESH_ENDPOINTS.measure]: ({ payload }) => ({
      status: 200,
      body: {
        ok: true,
        measure: {
          volume: payload.meshId === 'mesh-2' ? 2.5 : 1,
          area: 6,
          triangleCount: 12,
          manifold: true,
          bounds: { min: [0, 0, 0], max: [1, 1, 1] },
        },
      },
    }),
    [GEO_MESH_ENDPOINTS.analyze]: ({ payload }) => {
      if (payload.kind === 'curvature') {
        return {
          status: 200,
          body: {
            ok: true,
            analysis: {
              kind: 'curvature',
              curvature: payload.curvature ?? 'gaussian',
              vertexCount: 8,
              triangleCount: 12,
              values: [1, 1, 1, 1, 1, 1, 1, 1],
              min: 0.8,
              max: 1.2,
              mean: 1,
              boundaryVertices: 0,
              interiorVertices: 8,
              totalAngleDefect: Math.PI * 4,
            },
          },
        }
      }
      if (payload.kind === 'draft') {
        return {
          status: 200,
          body: {
            ok: true,
            analysis: {
              kind: 'draft',
              direction: payload.direction ?? [0, 0, 1],
              faceCount: 12,
              values: Array.from({ length: 12 }, (_, index) => (index < 2 ? -90 : index < 4 ? 90 : 0)),
              min: -90,
              max: 90,
              mean: 0,
              undercutFaces: 2,
              verticalFaces: 8,
              horizontalFaces: 4,
              degenerateFaces: 0,
              toleranceDeg: payload.toleranceDeg ?? 0.5,
            },
          },
        }
      }
      if (payload.kind === 'statistics') {
        return {
          status: 200,
          body: {
            ok: true,
            analysis: {
              kind: 'statistics',
              vertexCount: 8,
              triangleCount: 12,
              edgeCount: 18,
              boundaryEdges: 0,
              nonManifoldEdges: 0,
              area: 6,
              volume: 1,
              absVolume: 1,
              bounds: { min: [0, 0, 0], max: [1, 1, 1] },
              areaCentroid: [0.5, 0.5, 0.5],
              massProperties: {
                mass: 1,
                centroid: [0.5, 0.5, 0.5],
                inertia: { xx: 1 / 6, yy: 1 / 6, zz: 1 / 6, xy: 0, xz: 0, yz: 0 },
                watertight: true,
              },
              warnings: [],
            },
          },
        }
      }
      return {
        status: 200,
        body: {
          ok: true,
          analysis: {
            kind: 'edges',
            boundaryEdges: 3,
            nonManifoldEdges: 1,
            boundarySegments: payload.includeSegments === true ? [0, 0, 0, 1, 0, 0] : null,
            nonManifoldSegments: payload.includeSegments === true ? [0, 0, 0, 0, 1, 0] : null,
          },
        },
      }
    },
    [GEO_MESH_ENDPOINTS.export]: ({ payload }) => ({
      status: 200,
      body: {
        ok: true,
        filename: `${payload.meshId}.${payload.format}`,
        bytesBase64: 'T0JKOg==',
      },
    }),
    [GEO_MESH_ENDPOINTS.import]: () => {
      const meshId = nextMesh(cubeEncoded())
      return { status: 200, body: { ok: true, info: infoOf(meshId) } }
    },
    [GEO_MESH_ENDPOINTS.read]: ({ payload }) => ({
      status: 200,
      body: { ok: true, mesh: readPayload(meshes.get(payload.meshId)) },
    }),
    [GEO_MESH_ENDPOINTS.dispose]: ({ payload }) => {
      meshes.delete(payload.meshId)
      return { status: 200, body: { ok: true, disposed: true } }
    },
  }

  const fetchImpl = async (path, init) => {
    const payload = init?.body === undefined ? undefined : JSON.parse(init.body)
    calls.push({ path, payload })
    const handler = overrides[path] ?? handlers[path]
    if (typeof handler !== 'function') throw new Error(`unexpected fetch ${path}`)
    const result = await handler({ path, payload })
    return response(result.status, result.body)
  }

  const session = createGeoMeshSession({ fetchImpl, geoSession })
  return {
    session,
    calls,
    meshes,
    setRepairStats: (next) => {
      repairStats = { ...repairStats, ...next }
    },
    callsTo: (path) => calls.filter((call) => call.path === path),
  }
}

test('布尔：两个文档网格建内核对象 → boolean → read → 写文档，结果网格被释放', async () => {
  const document = makeDocument([cubeMesh('ms-1'), cubeMesh('ms-2', 0.5)])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  const session = harness.session
  await session.sync(document)

  const result = await session.booleanToDocument('ms-1', 'ms-2', 'union')
  assert.equal(result.ok, true)
  assert.equal(result.id, 'ms-10')
  assert.equal(result.op, 'union')
  assert.deepEqual(result.sources, ['ms-1', 'ms-2'])
  assert.equal(harness.callsTo(GEO_MESH_ENDPOINTS.create).length, 2, '两个输入各建一次内核网格')
  const booleanCall = harness.callsTo(GEO_MESH_ENDPOINTS.boolean)[0]
  assert.deepEqual(booleanCall.payload, { op: 'union', a: 'mesh-1', b: 'mesh-2' })
  assert.equal(harness.callsTo(GEO_MESH_ENDPOINTS.read).length, 1)
  assert.equal(harness.callsTo(GEO_MESH_ENDPOINTS.dispose)[0].payload.meshId, 'mesh-3')
  assert.equal(harness.meshes.has('mesh-3'), false, '结果网格读完后释放')
  assert.equal(harness.meshes.has('mesh-1'), true, '输入内核网格保留（文档对象还在）')
  assert.equal(geo.calls.filter((call) => call.method === 'create').length, 1)
  assert.equal(geo.calls[0].payload.kind, 'mesh')
  assert.equal(typeof geo.calls[0].payload.positionsBase64, 'string')
  assert.equal(geo.selected, 'ms-10', '成功后选中新对象')
  // 输入对象仍在同一份文档里：布尔不删输入。
  assert.equal(document.objects.filter((object) => object.kind === 'mesh').length, 2)
})

test('缓存：同一网格重复测量只建一次内核网格；measure 数字进 state', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  const session = harness.session
  await session.sync(document)

  const first = await session.measureObject('ms-1')
  assert.equal(first.ok, true)
  assert.equal(first.measure.volume, 1)
  const second = await session.measureObject('ms-1')
  assert.equal(second.ok, true)
  assert.equal(harness.callsTo(GEO_MESH_ENDPOINTS.create).length, 1, '第二次命中定义缓存')
  assert.equal(harness.callsTo(GEO_MESH_ENDPOINTS.measure).length, 2)
  const state = session.state().find((record) => record.objectId === 'ms-1')
  assert.equal(state.meshId, 'mesh-1')
  assert.equal(state.loading, false)
  assert.equal(state.error, null)
  assert.equal(state.measure.volume, 1)
  assert.equal(state.hasMesh, true)
  assert.equal(session.getMeasure('ms-1').area, 6)
})

test('减面：simplify → read → /api/geo/update 替换原对象，并选中原 id', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  const session = harness.session
  await session.sync(document)

  const result = await session.simplifyToDocument('ms-1', 0.5)
  assert.equal(result.ok, true)
  assert.equal(result.id, 'ms-1')
  assert.equal(result.triangleCount, 6)
  assert.equal(result.beforeTriangleCount, 12)
  const simplifyCall = harness.callsTo(GEO_MESH_ENDPOINTS.simplify)[0]
  assert.deepEqual(simplifyCall.payload, { meshId: 'mesh-1', targetRatio: 0.5 })
  assert.equal(harness.callsTo(GEO_MESH_ENDPOINTS.dispose)[0].payload.meshId, 'mesh-2')
  const update = geo.calls.find((call) => call.method === 'update')
  assert.equal(update.id, 'ms-1')
  assert.equal(typeof update.patch.positionsBase64, 'string')
  assert.equal(typeof update.patch.indicesBase64, 'string')
  assert.equal(geo.selected, 'ms-1', '减面后仍选中原对象')
  // 越界比例在客户端先拒绝，零请求。
  const callsBefore = harness.calls.length
  const rejected = await session.simplifyToDocument('ms-1', 1.5)
  assert.equal(rejected.ok, false)
  assert.match(rejected.message, /\(0,1\]/)
  assert.equal(harness.calls.length, callsBefore)
})

test('修复：焊缝/去退化/翻面才更新文档；无变化只报告数字', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const changedHarness = makeHarness({ document, geoSession: geo })
  await changedHarness.session.sync(document)
  const changed = await changedHarness.session.repairToDocument('ms-1')
  assert.equal(changed.ok, true)
  assert.equal(changed.changed, true)
  assert.equal(changed.result.weldedVertices, 2)
  assert.equal(changed.result.removedTriangles, 1)
  assert.equal(geo.calls.filter((call) => call.method === 'update').length, 1)
  assert.equal(changedHarness.callsTo(GEO_MESH_ENDPOINTS.dispose)[0].payload.meshId, 'mesh-2')

  const unchangedGeo = makeFakeGeoSession()
  const unchangedHarness = makeHarness({
    document: makeDocument([cubeMesh('ms-1')]),
    geoSession: unchangedGeo,
  })
  unchangedHarness.setRepairStats({
    weldedVertices: 0,
    removedTriangles: 0,
    flippedTriangles: 0,
    boundaryEdges: 3,
    nonManifoldEdges: 2,
  })
  await unchangedHarness.session.sync(makeDocument([cubeMesh('ms-1')]))
  const unchanged = await unchangedHarness.session.repairToDocument('ms-1')
  assert.equal(unchanged.ok, true)
  assert.equal(unchanged.changed, false)
  assert.equal(unchanged.result.boundaryEdges, 3)
  assert.equal(unchanged.result.nonManifoldEdges, 2)
  assert.equal(unchangedGeo.calls.filter((call) => call.method === 'update').length, 0)
  assert.equal(unchangedHarness.callsTo(GEO_MESH_ENDPOINTS.dispose).length, 1, '结果网格仍要释放')
})

test('导入：扩展名决定格式；未知扩展名零请求；成功后写文档并选中', async () => {
  assert.equal(meshFormatFromFilename('cube.obj'), 'obj')
  assert.equal(meshFormatFromFilename('CUBE.STL'), 'stl')
  assert.equal(meshFormatFromFilename('a.b.ply'), 'ply')
  assert.equal(meshFormatFromFilename('cube.step'), undefined)
  assert.equal(meshFormatFromFilename('cube'), undefined)

  const document = makeDocument([])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  const session = harness.session
  await session.sync(document)

  const result = await session.importFileToDocument({
    name: 'cube.obj',
    dataBase64: 'T0JKOg==',
  })
  assert.equal(result.ok, true)
  assert.equal(result.format, 'obj')
  assert.equal(result.id, 'ms-10')
  const importCall = harness.callsTo(GEO_MESH_ENDPOINTS.import)[0]
  assert.deepEqual(importCall.payload, { format: 'obj', bytesBase64: 'T0JKOg==' })
  assert.equal(geo.selected, 'ms-10')

  const callsBefore = harness.calls.length
  const rejected = await session.importFileToDocument({
    name: 'cube.step',
    dataBase64: 'T0JKOg==',
  })
  assert.equal(rejected.ok, false)
  assert.match(rejected.message, /只支持 \.obj \/ \.stl \/ \.ply/)
  assert.equal(harness.calls.length, callsBefore, '未知扩展名不发请求')
  const empty = await session.importFileToDocument({ name: 'cube.obj', dataBase64: '' })
  assert.equal(empty.ok, false)
})

test('导出：返回内核文件名与 base64 字节；格式白名单与 422 原文', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  const session = harness.session
  await session.sync(document)

  const result = await session.exportObject('ms-1', 'obj')
  assert.equal(result.ok, true)
  assert.equal(result.filename, 'mesh-1.obj')
  assert.equal(result.bytesBase64, 'T0JKOg==')
  const exportCall = harness.callsTo(GEO_MESH_ENDPOINTS.export)[0]
  assert.deepEqual(exportCall.payload, { meshId: 'mesh-1', format: 'obj' })

  const callsBefore = harness.calls.length
  const invalid = await session.exportObject('ms-1', 'step')
  assert.equal(invalid.ok, false)
  assert.match(invalid.message, /不支持的网格格式/)
  assert.equal(harness.calls.length, callsBefore, '非法格式零请求')

  const failingDocument = makeDocument([cubeMesh('ms-1')])
  const failing = makeHarness({
    document: failingDocument,
    geoSession: makeFakeGeoSession(),
    overrides: {
      [GEO_MESH_ENDPOINTS.export]: () => ({
        status: 422,
        body: {
          ok: false,
          error: { code: 'mesh-operation-failed', message: '导出失败：网格为空' },
        },
      }),
    },
  })
  await failing.session.sync(failingDocument)
  const failed = await failing.session.exportObject('ms-1', 'obj')
  assert.equal(failed.ok, false)
  assert.equal(failed.code, 'mesh-operation-failed')
  assert.equal(failed.message, '导出失败：网格为空', '服务端 message 原样透出')
  assert.equal(failed.status, 422)
})

test('内核错误：503 与 400 的 message 原样进结果/状态，不伪造网格', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const harness = makeHarness({
    document,
    geoSession: makeFakeGeoSession(),
    overrides: {
      [GEO_MESH_ENDPOINTS.create]: () => ({
        status: 503,
        body: {
          ok: false,
          error: { code: 'mesh-unavailable', message: '网格内核不可用：wasm 装载失败' },
        },
      }),
    },
  })
  const session = harness.session
  await session.sync(document)
  const result = await session.measureObject('ms-1')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'mesh-unavailable')
  assert.equal(result.message, '网格内核不可用：wasm 装载失败')
  const record = session.state().find((state) => state.objectId === 'ms-1')
  assert.equal(record.meshId, null)
  assert.equal(record.error, '网格内核不可用：wasm 装载失败')
  assert.equal(record.hasMesh, false)

  const badDocument = makeDocument([cubeMesh('ms-1')])
  const bad = makeHarness({
    document: badDocument,
    geoSession: makeFakeGeoSession(),
    overrides: {
      [GEO_MESH_ENDPOINTS.create]: () => ({
        status: 400,
        body: {
          ok: false,
          error: {
            code: 'mesh-invalid-parameter',
            message: 'positionsBase64 不是合法 base64',
            field: 'positionsBase64',
          },
        },
      }),
    },
  })
  await bad.session.sync(badDocument)
  const rejected = await bad.session.measureObject('ms-1')
  assert.equal(rejected.ok, false)
  assert.equal(rejected.field, 'positionsBase64')
  assert.equal(rejected.message, 'positionsBase64 不是合法 base64')
})

test('对账：删除对象后 dispose 内核网格；两次操作按到达顺序串行', async () => {
  const document = makeDocument([cubeMesh('ms-1'), cubeMesh('ms-2', 0.5)])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  const session = harness.session
  await session.sync(document)

  const [first, second] = await Promise.all([
    session.measureObject('ms-1'),
    session.measureObject('ms-2'),
  ])
  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
  assert.deepEqual(
    harness.calls.map((call) => call.path),
    [
      GEO_MESH_ENDPOINTS.create,
      GEO_MESH_ENDPOINTS.measure,
      GEO_MESH_ENDPOINTS.create,
      GEO_MESH_ENDPOINTS.measure,
    ],
    '第二个操作等第一个完成后才开始',
  )
  assert.equal(session.state().length, 2)

  const nextDocument = makeDocument([cubeMesh('ms-2', 0.5)])
  await session.sync(nextDocument)
  assert.equal(session.state().some((record) => record.objectId === 'ms-1'), false)
  const disposed = harness.callsTo(GEO_MESH_ENDPOINTS.dispose).map((call) => call.payload.meshId)
  assert.ok(disposed.includes('mesh-1'), '删除对象的内核网格被释放')
  assert.equal(session.state().some((record) => record.objectId === 'ms-2'), true)
})

test('重网格：remesh → read → update 替换原对象；参数原样提交、结果网格释放', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  await harness.session.sync(document)

  // 对话框默认目标边长取当前网格平均边长：立方体 12 三角 = 12 条棱 + 6 条面对角线。
  const averageEdge = meshAverageEdgeLength(document.objects[0])
  assert.ok(Math.abs(averageEdge - (12 + 6 * Math.SQRT2) / 18) < 1e-6, `平均边长 ${averageEdge}`)

  const result = await harness.session.remeshObject('ms-1', {
    targetEdgeLength: 0.25,
    iterations: 7,
    preserveBoundary: false,
    projectToSurface: true,
  })
  assert.equal(result.ok, true)
  assert.equal(result.id, 'ms-1')
  assert.equal(result.beforeTriangleCount, 12)
  assert.equal(result.triangleCount, 240)
  assert.equal(result.targetEdgeLength, 0.25)
  assert.equal(result.info.volume, 0.998413)
  assert.ok(result.mesh.positions instanceof Float32Array, '返回 read 的 positions')
  assert.ok(result.mesh.indices instanceof Uint32Array, '返回 read 的 indices')
  assert.deepEqual(result.warnings, ['闭合实体体积相对误差 3.17% 超过 1%'])

  const remeshCall = harness.callsTo(GEO_MESH_ENDPOINTS.remesh)[0]
  assert.deepEqual(remeshCall.payload, {
    meshId: 'mesh-1',
    targetEdgeLength: 0.25,
    iterations: 7,
    preserveBoundary: false,
    projectToSurface: true,
  })
  assert.deepEqual(
    harness.calls.map((call) => call.path),
    [
      GEO_MESH_ENDPOINTS.create,
      GEO_MESH_ENDPOINTS.remesh,
      GEO_MESH_ENDPOINTS.read,
      GEO_MESH_ENDPOINTS.dispose,
    ],
    '建输入网格 → remesh → read → dispose 结果',
  )
  assert.equal(harness.callsTo(GEO_MESH_ENDPOINTS.dispose)[0].payload.meshId, 'mesh-2')
  assert.equal(harness.meshes.has('mesh-2'), false, '结果网格读完后释放')
  assert.equal(harness.meshes.has('mesh-1'), true, '输入内核网格保留')

  const update = geo.calls.find((call) => call.method === 'update')
  assert.equal(update.id, 'ms-1')
  assert.equal(typeof update.patch.positionsBase64, 'string')
  assert.equal(typeof update.patch.indicesBase64, 'string')
  assert.equal(geo.calls.filter((call) => call.method === 'update').length, 1, '一条 update = 一条 undo')
  assert.equal(geo.selected, 'ms-1', '重网格后选中原对象')

  // 目标边长 0 = 自动：请求体里不带 targetEdgeLength（交给内核取平均边长）。
  const callsBeforeAuto = harness.calls.length
  const auto = await harness.session.remeshObject('ms-1', {
    targetEdgeLength: 0,
    iterations: 5,
    preserveBoundary: true,
    projectToSurface: true,
  })
  assert.equal(auto.ok, true)
  // M2：实际目标边长以服务端 stats 回显为准（自动模式下也能看到内核取的平均边长）。
  assert.equal(auto.targetEdgeLength, 0.25)
  const autoCall = harness.callsTo(GEO_MESH_ENDPOINTS.remesh)[1]
  assert.deepEqual(autoCall.payload, {
    meshId: 'mesh-1',
    iterations: 5,
    preserveBoundary: true,
    projectToSurface: true,
  })
  assert.equal(
    harness.callsTo(GEO_MESH_ENDPOINTS.create).length,
    1,
    '同一份文档几何命中内核缓存，自动重网格不再建网格',
  )
  assert.ok(harness.calls.length > callsBeforeAuto)

  // 非法参数在客户端先拒绝，零请求。
  const beforeInvalid = harness.calls.length
  const negative = await harness.session.remeshObject('ms-1', { targetEdgeLength: -0.25 })
  assert.equal(negative.ok, false)
  assert.match(negative.message, /有限正数/)
  const badIterations = await harness.session.remeshObject('ms-1', { iterations: 0 })
  assert.equal(badIterations.ok, false)
  assert.match(badIterations.message, /1–100/)
  const badBoolean = await harness.session.remeshObject('ms-1', { preserveBoundary: 'yes' })
  assert.equal(badBoolean.ok, false)
  assert.match(badBoolean.message, /布尔值/)
  assert.equal(harness.calls.length, beforeInvalid, '非法参数零请求')
})

test('重网格错误：400 field / 404 / 422 / 503 原文进结果，零写入', async () => {
  const cases = [
    {
      status: 400,
      code: 'mesh-invalid-parameter',
      message: 'targetEdgeLength 必须是有限正数（实际是 -1）',
      field: 'targetEdgeLength',
    },
    { status: 404, code: 'mesh-not-found', message: '网格 mesh-1 不存在或已 dispose' },
    { status: 422, code: 'mesh-not-manifold', message: '输入网格有 3 条非流形边' },
    { status: 503, code: 'mesh-unavailable', message: '网格内核不可用：wasm 装载失败' },
  ]
  for (const spec of cases) {
    const document = makeDocument([cubeMesh('ms-1')])
    const geo = makeFakeGeoSession()
    const error = {
      code: spec.code,
      message: spec.message,
    }
    if (spec.field !== undefined) error.field = spec.field
    const harness = makeHarness({
      document,
      geoSession: geo,
      overrides: {
        [GEO_MESH_ENDPOINTS.remesh]: () => ({
          status: spec.status,
          body: { ok: false, error },
        }),
      },
    })
    await harness.session.sync(document)
    const result = await harness.session.remeshObject('ms-1', { targetEdgeLength: 0.25 })
    assert.equal(result.ok, false, `${spec.status} 失败`)
    assert.equal(result.status, spec.status)
    assert.equal(result.code, spec.code)
    assert.equal(result.message, spec.message, `${spec.status} message 原样`)
    if (spec.field !== undefined) assert.equal(result.field, spec.field)
    assert.equal(
      geo.calls.filter((call) => call.method === 'update').length,
      0,
      `${spec.status} 不写文档`,
    )
    assert.equal(harness.callsTo(GEO_MESH_ENDPOINTS.read).length, 0, `${spec.status} 不读几何`)
  }

  // 成功响应缺少 info.meshId：当坏响应处理，不写文档。
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const bad = makeHarness({
    document,
    geoSession: geo,
    overrides: {
      [GEO_MESH_ENDPOINTS.remesh]: () => ({
        status: 200,
        body: { ok: true, info: {} },
      }),
    },
  })
  await bad.session.sync(document)
  const rejected = await bad.session.remeshObject('ms-1', { targetEdgeLength: 0.25 })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.code, 'mesh-invalid-response')
  assert.equal(geo.calls.filter((call) => call.method === 'update').length, 0)
})

/* ─────────────────── M1/P246：焊接/拆分/清理/法向/补洞/边界 ─────────────────── */

test('编辑端点映射：M1 六种 + M2 减面/平滑/重建都有独立端点', () => {
  assert.deepEqual([...MESH_EDIT_OPS], [
    'weld',
    'unweld',
    'cleanup',
    'normals',
    'fillHoles',
    'simplify',
    'smooth',
    'remesh',
    'quadremesh',
    'boundary',
  ])
  assert.equal(GEO_MESH_ENDPOINTS.weld, '/api/mesh/weld')
  assert.equal(GEO_MESH_ENDPOINTS.unweld, '/api/mesh/unweld')
  assert.equal(GEO_MESH_ENDPOINTS.cleanup, '/api/mesh/cleanup')
  assert.equal(GEO_MESH_ENDPOINTS.normals, '/api/mesh/normals')
  assert.equal(GEO_MESH_ENDPOINTS.fillHoles, '/api/mesh/fill-holes')
  assert.equal(GEO_MESH_ENDPOINTS.simplify, '/api/mesh/simplify')
  assert.equal(GEO_MESH_ENDPOINTS.smooth, '/api/mesh/smooth')
  assert.equal(GEO_MESH_ENDPOINTS.remesh, '/api/mesh/remesh')
  assert.equal(GEO_MESH_ENDPOINTS.quadremesh, '/api/mesh/quadremesh')
  assert.equal(GEO_MESH_ENDPOINTS.boundary, '/api/mesh/boundary')
})

/* ─────────────────── M2/P248：减面 / 平滑 / 重建（预览 → 应用） ─────────────────── */

test('M2 减面预览：无参数默认 0.5；目标面数透传；统计进 pending', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  await harness.session.sync(document)

  const preview = await harness.session.previewEdit('ms-1', 'simplify', {})
  assert.equal(preview.ok, true)
  assert.equal(preview.preview, true)
  assert.equal(preview.stats.targetTriangles, 6)
  assert.equal(preview.beforeTriangleCount, 12)
  assert.equal(preview.triangleCount, 6)
  const payload = harness.callsTo(GEO_MESH_ENDPOINTS.simplify)[0].payload
  assert.deepEqual(payload, { meshId: 'mesh-1', targetRatio: 0.5 })
  const pending = harness.session.pendingEdit()
  assert.equal(pending.op, 'simplify')
  assert.equal(pending.stats.targetTriangles, 6)
  assert.equal(geo.calls.filter((call) => call.method === 'update').length, 0, '预览不写文档')

  // 应用：只写一次，一条 undo；结果网格被释放。
  const applied = await harness.session.applyEdit('ms-1')
  assert.equal(applied.ok, true)
  assert.equal(applied.op, 'simplify')
  assert.equal(geo.calls.filter((call) => call.method === 'update').length, 1)
  assert.equal(harness.meshes.has('mesh-2'), false)
  assert.equal(harness.session.pendingEdit(), null)

  const byFaces = await harness.session.previewEdit('ms-1', 'simplify', {
    targetTriangleCount: 8,
  })
  assert.equal(byFaces.ok, true)
  assert.equal(byFaces.stats.targetTriangles, 8)
  assert.equal(
    harness.callsTo(GEO_MESH_ENDPOINTS.simplify).at(-1).payload.targetTriangleCount,
    8,
  )
})

test('M2 减面参数：比例与面数互斥、越界/非整数在客户端拒绝（零请求）', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  await harness.session.sync(document)
  const before = harness.calls.length
  for (const options of [
    { targetRatio: 0.5, targetTriangleCount: 6 },
    { targetRatio: 0 },
    { targetRatio: 1.5 },
    { targetTriangleCount: 0 },
    { targetTriangleCount: 2.5 },
    { targetRatio: 0.5, targetError: -1 },
  ]) {
    const rejected = await harness.session.previewEdit('ms-1', 'simplify', options)
    assert.equal(rejected.ok, false, JSON.stringify(options))
    assert.equal(rejected.code, 'mesh-invalid-parameter')
  }
  assert.equal(harness.calls.length, before, '非法参数不发请求')
})

test('M2 平滑预览：方法/轮数/开关透传，统计与警告归一化', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  await harness.session.sync(document)

  const preview = await harness.session.previewEdit('ms-1', 'smooth', {
    method: 'taubin',
    iterations: 20,
    factor: 0.4,
    preserveBoundary: false,
    preserveFeatures: false,
  })
  assert.equal(preview.ok, true)
  assert.equal(preview.stats.method, 'taubin')
  assert.equal(preview.stats.iterations, 20)
  assert.equal(preview.stats.pinnedBoundaryVertices, 0)
  const payload = harness.callsTo(GEO_MESH_ENDPOINTS.smooth)[0].payload
  assert.deepEqual(payload, {
    meshId: 'mesh-1',
    method: 'taubin',
    iterations: 20,
    factor: 0.4,
    preserveBoundary: false,
    preserveFeatures: false,
  })
  assert.equal(harness.session.pendingEdit().op, 'smooth')

  // 非法方法/轮数/步长/开关在客户端拒绝，零请求。
  const callsBefore = harness.calls.length
  for (const options of [
    { method: 'bilateral' },
    { iterations: 0 },
    { iterations: 101 },
    { factor: 2 },
    { preserveBoundary: 'on' },
  ]) {
    const rejected = await harness.session.previewEdit('ms-1', 'smooth', options)
    assert.equal(rejected.ok, false, JSON.stringify(options))
  }
  assert.equal(harness.calls.length, callsBefore)
})

test('M2 重建预览：目标面数/边长互斥、警告进 pending、应用一条 undo', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  await harness.session.sync(document)

  const preview = await harness.session.previewEdit('ms-1', 'remesh', {
    targetTriangleCount: 96,
  })
  assert.equal(preview.ok, true)
  assert.equal(preview.stats.afterTriangles, 240)
  assert.equal(preview.stats.warnings.length, 1)
  assert.equal(preview.beforeTriangleCount, 12)
  assert.equal(
    harness.callsTo(GEO_MESH_ENDPOINTS.remesh)[0].payload.targetTriangleCount,
    96,
  )

  const both = await harness.session.previewEdit('ms-1', 'remesh', {
    targetEdgeLength: 0.25,
    targetTriangleCount: 96,
  })
  assert.equal(both.ok, false)
  assert.equal(both.code, 'mesh-invalid-parameter')

  const applied = await harness.session.applyEdit('ms-1')
  assert.equal(applied.ok, true)
  assert.equal(applied.op, 'remesh')
  assert.equal(geo.calls.filter((call) => call.method === 'update').length, 1)
})

test('M1 weldObject：调 weld → read → update 替换原对象，一条 undo、源 id 不变', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  await harness.session.sync(document)

  const result = await harness.session.weldObject('ms-1', { angleDeg: 180 })
  assert.equal(result.ok, true)
  assert.equal(result.id, 'ms-1')
  assert.equal(result.op, 'weld')
  assert.equal(result.stats.weldedVertices, 28)
  assert.equal(result.beforeVertexCount, 8)
  assert.equal(result.vertexCount, 8)
  const weldCall = harness.callsTo(GEO_MESH_ENDPOINTS.weld)[0]
  assert.deepEqual(weldCall.payload, { meshId: 'mesh-1', angleDeg: 180 })
  assert.equal(harness.callsTo(GEO_MESH_ENDPOINTS.dispose)[0].payload.meshId, 'mesh-2')
  const update = geo.calls.find((call) => call.method === 'update')
  assert.equal(update.id, 'ms-1')
  assert.equal(typeof update.patch.positionsBase64, 'string')
  assert.equal(geo.selected, 'ms-1')
  assert.equal(harness.session.pendingEdit(), null, '直接执行不留下待应用预览')
})

test('M1 预览/应用：预览不写文档，applyEdit 只写一次；重复应用报 mesh-no-preview', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  await harness.session.sync(document)

  const preview = await harness.session.previewEdit('ms-1', 'fillHoles', { maxBoundaryEdges: 8 })
  assert.equal(preview.ok, true)
  assert.equal(preview.preview, true)
  assert.equal(preview.stats.filledHoles, 1)
  assert.equal(geo.calls.filter((call) => call.method === 'update').length, 0, '预览零写入')
  const pending = harness.session.pendingEdit()
  assert.equal(pending.op, 'fillHoles')
  assert.equal(pending.objectId, 'ms-1')
  assert.equal(pending.options.maxBoundaryEdges, 8)
  assert.ok(harness.session.getPreviewMesh() !== null, '预览几何可给视口画半透明结果')

  const applied = await harness.session.applyEdit('ms-1')
  assert.equal(applied.ok, true)
  assert.equal(applied.applied, true)
  assert.equal(applied.op, 'fillHoles')
  assert.equal(geo.calls.filter((call) => call.method === 'update').length, 1, '应用只有一次 update')
  assert.equal(harness.session.pendingEdit(), null)
  assert.equal(geo.selected, 'ms-1')

  const again = await harness.session.applyEdit('ms-1')
  assert.equal(again.ok, false)
  assert.equal(again.code, 'mesh-no-preview')
})

test('M1 预览失败：不写文档、不留 pending（失败保留原对象）', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({
    document,
    geoSession: geo,
    overrides: {
      [GEO_MESH_ENDPOINTS.weld]: () => ({
        status: 422,
        body: {
          ok: false,
          error: { code: 'mesh-not-manifold', message: '内核拒绝：网格非流形' },
        },
      }),
    },
  })
  await harness.session.sync(document)
  const result = await harness.session.previewEdit('ms-1', 'weld', { angleDeg: 30 })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'mesh-not-manifold')
  assert.equal(result.message, '内核拒绝：网格非流形')
  assert.equal(geo.calls.filter((call) => call.method === 'update').length, 0)
  assert.equal(harness.session.pendingEdit(), null)
})

test('M1 预览后几何变化：sync 清掉 pending，应用被拒绝（不覆盖新几何）', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  await harness.session.sync(document)
  const preview = await harness.session.previewEdit('ms-1', 'cleanup', {})
  assert.equal(preview.ok, true)
  assert.ok(harness.session.pendingEdit() !== null)

  // 模拟别处改了同一对象的几何：新文档签名不同 → 对账时清 pending。
  const changed = makeDocument([cubeMesh('ms-1', 0.25)])
  await harness.session.sync(changed)
  assert.equal(harness.session.pendingEdit(), null)
  const applied = await harness.session.applyEdit('ms-1')
  assert.equal(applied.ok, false)
  assert.equal(applied.code, 'mesh-no-preview')
})

test('M1 参数错误零请求：角度越界/空边集/未知法向模式/补洞上限', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  await harness.session.sync(document)
  await harness.session.measureObject('ms-1')
  const callsBefore = harness.calls.length

  const cases = [
    () => harness.session.weldObject('ms-1', { angleDeg: 0 }),
    () => harness.session.weldObject('ms-1', { tolerance: -1 }),
    () => harness.session.unweldObject('ms-1', { mode: 'edges', edges: [] }),
    () => harness.session.unweldObject('ms-1', { mode: 'faces' }),
    () => harness.session.normalsObject('ms-1', 'twist'),
    () => harness.session.fillHolesObject('ms-1', { maxBoundaryEdges: 2 }),
  ]
  for (const run of cases) {
    const result = await run()
    assert.equal(result.ok, false)
    assert.equal(result.code, 'mesh-invalid-parameter')
  }
  assert.equal(harness.calls.length, callsBefore, '非法参数不发任何请求')
  assert.equal(geo.calls.filter((call) => call.method === 'update').length, 0)
})

test('M1 boundaryObject：只读提取边界环，不产生新网格/不写文档', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  await harness.session.sync(document)

  const result = await harness.session.boundaryObject('ms-1')
  assert.equal(result.ok, true)
  assert.equal(result.objectId, 'ms-1')
  assert.equal(result.boundary.boundaryEdges, 3)
  assert.deepEqual(result.boundary.edges, [
    [0, 1],
    [1, 2],
    [2, 0],
  ])
  assert.deepEqual(result.boundary.loops, [[0, 1, 2]])
  assert.equal(harness.callsTo(GEO_MESH_ENDPOINTS.boundary).length, 1)
  assert.equal(geo.calls.filter((call) => call.method === 'update').length, 0)
  assert.equal(harness.session.pendingEdit(), null)
})

test('M1 unweld/normals/cleanup 请求体：模式与边集原样透传', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  await harness.session.sync(document)

  await harness.session.unweldObject('ms-1', {
    mode: 'edges',
    edges: [
      [4, 5],
      [5, 6],
    ],
  })
  assert.deepEqual(harness.callsTo(GEO_MESH_ENDPOINTS.unweld)[0].payload, {
    meshId: 'mesh-1',
    mode: 'edges',
    edges: [
      [4, 5],
      [5, 6],
    ],
  })
  await harness.session.normalsObject('ms-1', 'flip')
  assert.deepEqual(harness.callsTo(GEO_MESH_ENDPOINTS.normals)[0].payload, {
    meshId: 'mesh-1',
    mode: 'flip',
  })
  const cleaned = await harness.session.cleanupObject('ms-1')
  assert.equal(cleaned.ok, true)
  assert.deepEqual(harness.callsTo(GEO_MESH_ENDPOINTS.cleanup)[0].payload, { meshId: 'mesh-1' })
})

/* ─────────────────────── M3/P250：切割 / 修剪 / 合并 / 边线 ─────────────────────── */

test('M3 端点映射：split / trim / join / extract-edges 各有独立端点', () => {
  assert.equal(GEO_MESH_ENDPOINTS.split, '/api/mesh/split')
  assert.equal(GEO_MESH_ENDPOINTS.trim, '/api/mesh/trim')
  assert.equal(GEO_MESH_ENDPOINTS.join, '/api/mesh/join')
  assert.equal(GEO_MESH_ENDPOINTS.extractEdges, '/api/mesh/extract-edges')
})

test('M3 切割预览：两半都读回 pending.parts，不写文档；apply 一条脚本事务', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  await harness.session.sync(document)

  const preview = await harness.session.previewSplit('ms-1', {
    plane: { origin: [0, 0, 0.5], normal: [0, 0, 1] },
    cap: true,
  })
  assert.equal(preview.ok, true)
  assert.equal(preview.preview, true)
  assert.equal(preview.parts.length, 2)
  const pending = harness.session.pendingEdit()
  assert.equal(pending.op, 'split')
  assert.equal(pending.partCount, 2)
  assert.equal(pending.parts[0].triangleCount, 8)
  assert.equal(pending.parts[1].triangleCount, 7)
  assert.equal(pending.stats.cappedLoops, 2)
  assert.equal(harness.session.getPreviewMeshes().length, 2)
  const request = harness.callsTo(GEO_MESH_ENDPOINTS.split)[0].payload
  assert.deepEqual(request, {
    meshId: 'mesh-1',
    plane: { origin: [0, 0, 0.5], normal: [0, 0, 1] },
    cap: true,
  })
  assert.equal(geo.calls.filter((call) => call.method === 'update').length, 0, '预览不写文档')

  const applied = await harness.session.applyEdit('ms-1')
  assert.equal(applied.ok, true)
  assert.equal(applied.op, 'split')
  assert.equal(applied.ids.length, 2)
  const script = geo.calls.filter((call) => call.method === 'script')
  assert.equal(script.length, 1, '一条脚本事务 = 一条 undo')
  assert.deepEqual(
    script[0].actions.map((action) => action.op),
    ['create', 'delete'],
  )
  assert.deepEqual(script[0].actions[1].ids, ['ms-1'])
  assert.equal(harness.session.pendingEdit(), null)
  // 两个结果内核网格已释放，不留在 wasm 会话里。
  assert.equal(harness.meshes.size, 1)
})

test('M3 切割参数：零法线/缺平面在客户端拒绝（零请求）', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  await harness.session.sync(document)
  const before = harness.calls.length
  const zero = await harness.session.previewSplit('ms-1', {
    plane: { origin: [0, 0, 0], normal: [0, 0, 0] },
  })
  assert.equal(zero.ok, false)
  assert.equal(zero.code, 'mesh-invalid-parameter')
  assert.equal(zero.field, 'plane.normal')
  const missing = await harness.session.previewSplit('ms-1', {})
  assert.equal(missing.ok, false)
  assert.equal(missing.field, 'plane')
  assert.equal(harness.calls.length, before, '非法参数不发请求')
})

test('M3 平面修剪：请求带 keepSide；apply 只写一次 update 替换原对象', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  await harness.session.sync(document)

  const preview = await harness.session.previewTrim('ms-1', {
    plane: { origin: [0, 0, 0.5], normal: [0, 0, 1] },
    keepSide: 'negative',
    cap: true,
  })
  assert.equal(preview.ok, true)
  assert.equal(preview.stats.mode, 'plane')
  assert.equal(preview.stats.keepSide, 'negative')
  assert.equal(preview.stats.watertight.watertight, true)
  const request = harness.callsTo(GEO_MESH_ENDPOINTS.trim)[0].payload
  assert.equal(request.keepSide, 'negative')
  assert.equal(request.cap, true)

  const applied = await harness.session.applyEdit('ms-1')
  assert.equal(applied.ok, true)
  assert.equal(applied.op, 'trim')
  assert.equal(applied.id, 'ms-1')
  assert.equal(geo.calls.filter((call) => call.method === 'update').length, 1)
  assert.equal(harness.session.pendingEdit(), null)
})

test('M3 边界修剪：闭合折线原样进请求；未闭合折线客户端拒绝', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  await harness.session.sync(document)

  const boundary = {
    points: [
      [0, 0, 0],
      [0.5, 0, 0],
      [0.5, 1, 0],
      [0, 1, 0],
    ],
    closed: true,
  }
  const preview = await harness.session.previewTrim('ms-1', {
    mode: 'boundary',
    boundary,
    keepInside: false,
  })
  assert.equal(preview.ok, true)
  assert.equal(preview.stats.mode, 'boundary')
  assert.equal(preview.stats.keepSide, 'outside')
  const request = harness.callsTo(GEO_MESH_ENDPOINTS.trim)[0].payload
  assert.deepEqual(request.boundary, boundary)
  assert.equal(request.keepInside, false)

  const before = harness.calls.length
  const rejected = await harness.session.previewTrim('ms-1', {
    mode: 'boundary',
    boundary: { points: boundary.points, closed: false },
  })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.code, 'mesh-invalid-parameter')
  assert.equal(rejected.field, 'boundary.closed')
  assert.equal(harness.calls.length, before)
})

test('M3 合并预览：多个 meshId 透传；apply 创建 1 个新对象并删除全部输入', async () => {
  const document = makeDocument([cubeMesh('ms-1'), cubeMesh('ms-2', 2)])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  await harness.session.sync(document)

  const preview = await harness.session.previewJoin(['ms-1', 'ms-2'], { tolerance: 0.01 })
  assert.equal(preview.ok, true)
  assert.equal(preview.parts.length, 1)
  assert.equal(preview.beforeTriangleCount, 24)
  assert.equal(preview.stats.inputMeshes, 2)
  assert.equal(preview.stats.weldedVertices, 0)
  const request = harness.callsTo(GEO_MESH_ENDPOINTS.join)[0].payload
  assert.deepEqual(request.meshIds, ['mesh-1', 'mesh-2'])
  assert.equal(request.tolerance, 0.01)
  assert.equal(harness.session.pendingEdit().objectIds.length, 2)

  const applied = await harness.session.applyEdit('ms-1')
  assert.equal(applied.ok, true)
  assert.equal(applied.op, 'join')
  const script = geo.calls.filter((call) => call.method === 'script')
  assert.equal(script.length, 1)
  assert.deepEqual(script[0].actions[1].ids, ['ms-1', 'ms-2'])
  assert.equal(harness.session.pendingEdit(), null)
})

test('M3 合并参数：少于 2 个/重复 id 在客户端拒绝（零请求）', async () => {
  const document = makeDocument([cubeMesh('ms-1'), cubeMesh('ms-2', 2)])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  await harness.session.sync(document)
  const before = harness.calls.length
  const few = await harness.session.previewJoin(['ms-1'])
  assert.equal(few.ok, false)
  assert.equal(few.code, 'mesh-invalid-parameter')
  const duplicate = await harness.session.previewJoin(['ms-1', 'ms-1'])
  assert.equal(duplicate.ok, false)
  assert.equal(duplicate.code, 'mesh-invalid-parameter')
  assert.equal(harness.calls.length, before)
})

test('M3 预览后输入几何变化：sync 清 pending，apply 被拒绝（不覆盖新几何）', async () => {
  const document = makeDocument([cubeMesh('ms-1'), cubeMesh('ms-2', 2)])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  await harness.session.sync(document)
  const preview = await harness.session.previewJoin(['ms-1', 'ms-2'])
  assert.equal(preview.ok, true)
  const changed = makeDocument([
    { ...cubeMesh('ms-1'), ...cubeEncoded(5) },
    cubeMesh('ms-2', 2),
  ])
  await harness.session.sync(changed)
  assert.equal(harness.session.pendingEdit(), null, '输入变化清空 pending')
  const applied = await harness.session.applyEdit('ms-1')
  assert.equal(applied.ok, false)
  assert.equal(applied.code, 'mesh-no-preview')
  assert.equal(geo.calls.filter((call) => call.method === 'script').length, 0)
})

test('M3 提取边线：创建多段线（闭合/开放）一条 undo；无边界时零写入', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  await harness.session.sync(document)

  const result = await harness.session.extractEdgesToDocument('ms-1', {})
  assert.equal(result.ok, true)
  assert.equal(result.boundaryEdges, 8)
  assert.equal(result.featureEdges, 12)
  assert.equal(result.created, 2)
  assert.equal(result.closed, 1)
  const batch = geo.calls.filter((call) => call.method === 'createBatch')
  assert.equal(batch.length, 1, '一次 createBatch = 一条 undo')
  assert.equal(batch[0].specs[0].kind, 'nurbs-curve')
  assert.equal(batch[0].specs[0].primitive.kind, 'polyline')
  assert.equal(batch[0].specs[0].primitive.closed, true)
  assert.deepEqual(batch[0].specs[0].primitive.vertices[0], [0, 0, 0])
  assert.equal(batch[0].specs[1].primitive.closed, false)

  const before = harness.calls.length
  const rejected = await harness.session.extractEdgesToDocument('ms-1', {
    boundary: false,
    feature: false,
  })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.code, 'mesh-invalid-parameter')
  assert.equal(harness.calls.length, before)
})

test('M3 提取边线：内核没有边界/特征边时零写入并报 mesh-no-edges', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({
    document,
    geoSession: geo,
    overrides: {
      [GEO_MESH_ENDPOINTS.extractEdges]: () => ({
        status: 200,
        body: {
          ok: true,
          edges: { boundaryEdges: 0, featureEdges: 0, lines: [] },
        },
      }),
    },
  })
  await harness.session.sync(document)
  const result = await harness.session.extractEdgesToDocument('ms-1', {})
  assert.equal(result.ok, false)
  assert.equal(result.code, 'mesh-no-edges')
  assert.equal(geo.calls.filter((call) => call.method === 'createBatch').length, 0)
})

test('M3 布尔预览：输入保留；apply 只创建结果（没有 delete 动作）', async () => {
  const document = makeDocument([cubeMesh('ms-1'), cubeMesh('ms-2', 0.5)])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  await harness.session.sync(document)

  const preview = await harness.session.previewBoolean('ms-1', 'ms-2', 'union')
  assert.equal(preview.ok, true)
  assert.equal(preview.op, 'boolean')
  assert.equal(preview.stats.op, 'union')
  assert.deepEqual(preview.stats.beforeTriangles, [12, 12])
  const pending = harness.session.pendingEdit()
  assert.deepEqual(pending.objectIds, ['ms-1', 'ms-2'])
  assert.equal(pending.partCount, 1)
  assert.equal(geo.calls.filter((call) => call.method === 'script').length, 0, '预览不写文档')

  const applied = await harness.session.applyEdit('ms-1')
  assert.equal(applied.ok, true)
  assert.equal(applied.op, 'boolean')
  const script = geo.calls.filter((call) => call.method === 'script')
  assert.equal(script.length, 1)
  assert.deepEqual(script[0].actions.map((action) => action.op), ['create'])
  assert.equal(harness.session.pendingEdit(), null)
})

test('M3 布尔参数：同 id / 未知 op 在客户端拒绝（零请求）', async () => {
  const document = makeDocument([cubeMesh('ms-1'), cubeMesh('ms-2', 0.5)])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  await harness.session.sync(document)
  const before = harness.calls.length
  const same = await harness.session.previewBoolean('ms-1', 'ms-1', 'union')
  assert.equal(same.ok, false)
  const unknown = await harness.session.previewBoolean('ms-1', 'ms-2', 'xor')
  assert.equal(unknown.ok, false)
  assert.equal(unknown.code, 'mesh-invalid-parameter')
  assert.equal(harness.calls.length, before)
})

test('M3 切割一侧为空：明确拒绝、释放结果网格、不留 pending', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({
    document,
    geoSession: geo,
    overrides: {
      [GEO_MESH_ENDPOINTS.split]: () => {
        return {
          status: 200,
          body: {
            ok: true,
            positive: infoOf('mesh-90', {
              triangleCount: 0,
              vertexCount: 0,
              manifold: false,
              bounds: null,
            }),
            negative: infoOf('mesh-91', {
              triangleCount: 12,
              vertexCount: 8,
              volume: 1,
            }),
            stats: {
              inputTriangles: 12,
              positiveTriangles: 0,
              negativeTriangles: 12,
              cutEdges: 0,
              cutVertices: 0,
              cappedLoops: 0,
              positive: { manifold: false, boundaryEdges: 0, nonManifoldEdges: 0, watertight: false },
              negative: { manifold: true, boundaryEdges: 0, nonManifoldEdges: 0, watertight: true },
            },
          },
        }
      },
    },
  })
  await harness.session.sync(document)
  const result = await harness.session.previewSplit('ms-1', {
    plane: { origin: [0, 0, 1], normal: [0, 0, 1] },
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'mesh-operation-failed')
  assert.match(result.message, /没有穿过网格/)
  assert.equal(harness.session.pendingEdit(), null)
  assert.equal(harness.callsTo(GEO_MESH_ENDPOINTS.read).length, 0, '一侧为空不读几何')
})

/* ───────────────────── M5/P253：只读分析（曲率/拔模/统计/边） ───────────────────── */

test('analyzeObject 曲率：调 /api/mesh/analyze，缓存进 getInfo().analysis，不写文档', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  const session = harness.session
  await session.sync(document)

  const result = await session.analyzeObject('ms-1', { kind: 'curvature', curvature: 'mean' })
  assert.equal(result.ok, true)
  assert.equal(result.analysis.kind, 'curvature')
  assert.equal(result.analysis.curvature, 'mean')
  assert.equal(result.analysis.values.length, 8)
  assert.equal(result.analysis.mean, 1)
  const call = harness.callsTo(GEO_MESH_ENDPOINTS.analyze)[0]
  assert.equal(call.payload.meshId, 'mesh-1')
  assert.equal(call.payload.kind, 'curvature')
  assert.equal(call.payload.curvature, 'mean')
  // 只读：不写文档、不产生新网格、不占 undo。
  assert.equal(geo.calls.length, 0, '分析不能调用文档写接口')
  assert.equal(harness.callsTo(GEO_MESH_ENDPOINTS.read).length, 0)

  // 结果缓存在会话记录里，面板通过 getInfo().analysis 读到。
  const info = session.getInfo('ms-1')
  assert.equal(info.analysis.kind, 'curvature')
  assert.equal(info.analysis.curvature, 'mean')

  // 第二次分析命中同一个内核网格（零 create），仍发一次 analyze。
  await session.analyzeObject('ms-1', { kind: 'curvature' })
  assert.equal(harness.callsTo(GEO_MESH_ENDPOINTS.create).length, 1)
  assert.equal(harness.callsTo(GEO_MESH_ENDPOINTS.analyze).length, 2)
})

test('analyzeObject 统计：体积/面积/质心/惯性矩透传；拔模与边请求体正确', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  const session = harness.session
  await session.sync(document)

  const stats = await session.analyzeObject('ms-1', { kind: 'statistics' })
  assert.equal(stats.ok, true)
  assert.equal(stats.analysis.volume, 1)
  assert.equal(stats.analysis.area, 6)
  assert.deepEqual(stats.analysis.massProperties.centroid, [0.5, 0.5, 0.5])
  assert.equal(
    harness.callsTo(GEO_MESH_ENDPOINTS.analyze)[0].payload.includeInertia,
    true,
    '统计默认带惯性矩',
  )

  const draft = await session.analyzeObject('ms-1', {
    kind: 'draft',
    direction: [0, 1, 0],
    toleranceDeg: 1,
  })
  assert.equal(draft.ok, true)
  assert.deepEqual(draft.analysis.direction, [0, 1, 0])
  assert.equal(draft.analysis.undercutFaces, 2)
  const draftCall = harness.callsTo(GEO_MESH_ENDPOINTS.analyze)[1]
  assert.deepEqual(draftCall.payload.direction, [0, 1, 0])
  assert.equal(draftCall.payload.toleranceDeg, 1)

  const edges = await session.analyzeObject('ms-1', { kind: 'edges', includeSegments: true })
  assert.equal(edges.ok, true)
  assert.equal(edges.analysis.boundaryEdges, 3)
  assert.equal(edges.analysis.nonManifoldEdges, 1)
  assert.equal(edges.analysis.boundarySegments.length, 6)
})

test('analyzeObject 参数错误零请求：未知种类/曲率/零方向/容差/布尔开关', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  const session = harness.session
  await session.sync(document)

  const cases = [
    {},
    { kind: 'both' },
    { kind: 'curvature', curvature: 'both' },
    { kind: 'draft', direction: [0, 0, 0] },
    { kind: 'draft', direction: [0, 0] },
    { kind: 'draft', toleranceDeg: 91 },
    { kind: 'statistics', includeInertia: 'yes' },
    { kind: 'edges', includeSegments: 1 },
  ]
  for (const request of cases) {
    const result = await session.analyzeObject('ms-1', request)
    assert.equal(result.ok, false, `${JSON.stringify(request)} 应被客户端拒绝`)
    assert.equal(result.code, 'mesh-invalid-parameter')
  }
  assert.equal(harness.callsTo(GEO_MESH_ENDPOINTS.analyze).length, 0, '坏参数不能打内核')
  // 非网格对象同样拒绝：分析入口与编辑入口共用 meshObjectOf 的报错。
  const notMesh = await session.analyzeObject('pt-1', { kind: 'edges' })
  assert.equal(notMesh.ok, false)
})

test('analyzeObject 坏响应：analysis 不是对象时报 mesh-invalid-response（不缓存）', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({
    document,
    geoSession: geo,
    overrides: {
      [GEO_MESH_ENDPOINTS.analyze]: () => ({
        status: 200,
        body: { ok: true, analysis: null },
      }),
    },
  })
  const session = harness.session
  await session.sync(document)
  const result = await session.analyzeObject('ms-1', { kind: 'edges' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'mesh-invalid-response')
  assert.equal(session.getInfo('ms-1').analysis, null)
})

/* ─────────────────── P288：四边重网格（预览 → 应用、质量报告、quad 元数据） ─────────────────── */

test('quadremesh：预览不写文档；应用把 quad 拓扑一起写进 patch（一条 undo）', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  const session = harness.session
  await session.sync(document)

  const preview = await session.previewEdit('ms-1', 'quadremesh', {
    targetEdgeLength: 0.25,
    targetQuadCount: 100,
  })
  assert.equal(preview.ok, true)
  assert.equal(preview.preview, true)
  assert.equal(preview.quality.quadRatio, 1)
  assert.equal(preview.quad.faceCount, 6)
  const request = harness.callsTo(GEO_MESH_ENDPOINTS.quadremesh)[0]
  assert.deepEqual(request.payload, {
    meshId: 'mesh-1',
    targetEdgeLength: 0.25,
    targetQuadCount: 100,
  })
  assert.equal(geo.calls.filter((call) => call.method === 'update').length, 0, '预览不写文档')
  const pending = session.pendingEdit()
  assert.equal(pending.op, 'quadremesh')
  assert.equal(pending.quality.quadCount, 6)
  assert.equal(pending.quad, undefined, 'pending 快照不暴露大 base64')

  const applied = await session.applyEdit('ms-1')
  assert.equal(applied.ok, true)
  assert.equal(applied.op, 'quadremesh')
  assert.equal(applied.quad.faceCount, 6)
  const update = geo.calls.filter((call) => call.method === 'update')
  assert.equal(update.length, 1, '应用只写一次文档')
  assert.equal(update[0].patch.quad.faceCount, 6)
  assert.equal(update[0].patch.quad.quadCount, 6)
  assert.equal(update[0].patch.quad.faceOffsetsBase64, quadPayload().faceOffsetsBase64)
  // 显示网格仍是三角：positions/indices 都写，四边只作附属元数据。
  assert.equal(typeof update[0].patch.positionsBase64, 'string')
  assert.equal(typeof update[0].patch.indicesBase64, 'string')
  assert.equal(session.pendingEdit(), null)
})

test('quadremesh：缺目标边长零请求；服务端缺 quad 拓扑按 mesh-invalid-response 处理', async () => {
  const document = makeDocument([cubeMesh('ms-1')])
  const geo = makeFakeGeoSession()
  const harness = makeHarness({ document, geoSession: geo })
  const session = harness.session
  await session.sync(document)

  const missing = await session.previewEdit('ms-1', 'quadremesh', {})
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'mesh-invalid-parameter')
  assert.equal(harness.callsTo(GEO_MESH_ENDPOINTS.quadremesh).length, 0)

  const bad = makeHarness({
    document,
    geoSession: geo,
    overrides: {
      [GEO_MESH_ENDPOINTS.quadremesh]: ({ payload }) => ({
        status: 200,
        body: {
          ok: true,
          info: infoOf('mesh-2', { vertexCount: 8, triangleCount: 12 }),
          quality: quadQuality(),
          stats: { targetEdgeLength: payload.targetEdgeLength },
        },
      }),
    },
  })
  await bad.session.sync(document)
  const result = await bad.session.previewEdit('ms-1', 'quadremesh', { targetEdgeLength: 0.25 })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'mesh-invalid-response')
  assert.equal(geo.calls.filter((call) => call.method === 'update').length, 0)
})
