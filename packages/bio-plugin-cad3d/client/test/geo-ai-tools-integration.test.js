/**
 * P281 集成测试：**AI 工具表 → 真实网格/SDF 会话 → 文档写入**的整条链路。
 *
 * 与 `geo-ai-client-tools.test.js` 的分工：
 *  - 单测用假会话钉“工具把什么交给会话”；
 *  - 这里用**真实的** `createGeoMeshSession` / `createGeoSdfSession` + mock fetch，
 *    钉住工具参数的校验、会话的请求序列、结果折回模型摘要，以及“只写一次文档
 *    = 一条 undo”的口径。任何一层把 base64/大数组漏进工具返回值都会被断言抓住。
 *
 * 不加载 three/DOM，可在 Node 里直接跑。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createCadClientTools } from '../geo-ai-client-tools.js'
import { createGeoMeshSession } from '../geo-mesh-session.js'
import { createGeoSdfSession } from '../geo-sdf-session.js'
import { encodeMeshGeometry } from '../geo-model.js'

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

function cubeEncoded() {
  return encodeMeshGeometry(
    Float32Array.from(CUBE_POSITIONS),
    Uint32Array.from(CUBE_INDICES),
  )
}

function makeDocument() {
  return {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: 0, surface: 0, mesh: 1, layer: 1 },
    objects: [
      { kind: 'mesh', id: 'ms-1', layerId: 'ly-1', ...cubeEncoded() },
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
    ],
  }
}

/** 假几何文档会话：记录写文档调用（update/script/create），不实现网络。 */
function makeGeoSession(document) {
  const calls = []
  let selected = null
  return {
    calls,
    getState: () => ({
      loaded: true,
      document,
      selectedIds: selected === null ? [] : [selected],
      selectedId: selected,
      history: { canUndo: true, canRedo: false, depth: 1 },
    }),
    async update(id, patch) {
      calls.push({ method: 'update', id, patch })
      return { ok: true, id }
    },
    async script(actions) {
      calls.push({ method: 'script', actions })
      return { ok: true, ids: ['ms-10', 'ms-11'], results: [] }
    },
    async create(payload) {
      calls.push({ method: 'create', payload })
      return { ok: true, id: 'ms-9' }
    },
    select(id) {
      selected = id
      return id
    },
  }
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body
    },
    // SDF 会话走 `response.text()` + JSON.parse（网格会话走 `json()`），两种都要支持。
    async text() {
      return JSON.stringify(body)
    },
  }
}

/** mock 内核路由：记录 path/payload，未声明的端点返回 404。 */
function makeFetch(routes) {
  const calls = []
  return {
    calls,
    fetchImpl: async (path, init) => {
      const payload = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
      calls.push({ path, payload })
      const handler = routes[path]
      if (handler === undefined) {
        return jsonResponse(404, {
          ok: false,
          error: { code: 'not-found', message: `未声明端点 ${path}` },
        })
      }
      return handler(payload)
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
    ...extra,
  }
}

function table(options) {
  const tools = createCadClientTools(options)
  return new Map(tools.map((tool) => [tool.name, tool]))
}

async function call(byName, name, args) {
  const tool = byName.get(name)
  assert.ok(tool, `工具 ${name} 应存在`)
  return tool.handler(args ?? {})
}

test('集成：cad.mesh_weld 走真实会话的 建内核→weld→read→写文档，一条 undo', async () => {
  const document = makeDocument()
  const geoSession = makeGeoSession(document)
  const { fetchImpl, calls: kernelCalls } = makeFetch({
    '/api/mesh': () => jsonResponse(200, { ok: true, info: infoOf('mesh-1') }),
    '/api/mesh/weld': () =>
      jsonResponse(200, {
        ok: true,
        info: infoOf('mesh-2'),
        stats: {
          weldedVertices: 4,
          removedVertices: 2,
          removedTriangles: 2,
          flippedTriangles: 0,
          boundaryEdges: 0,
          nonManifoldEdges: 0,
          manifold: true,
        },
      }),
    '/api/mesh/read': () =>
      jsonResponse(200, {
        ok: true,
        mesh: { positions: CUBE_POSITIONS, indices: CUBE_INDICES },
      }),
    '/api/mesh/dispose': () => jsonResponse(200, { ok: true }),
  })
  const meshSession = createGeoMeshSession({ fetchImpl, geoSession })
  await meshSession.sync(document)
  const byName = table({ session: geoSession, meshSession })

  const result = await call(byName, 'cad.mesh_weld', {
    objectId: 'ms-1',
    tolerance: 0.001,
    angleDeg: 30,
  })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.value.objectId, 'ms-1')
  assert.equal(result.value.op, 'weld')
  assert.equal(result.value.weldedVertices, 4)
  assert.equal(result.value.removedTriangles, 2)
  assert.equal(result.value.manifold, true)
  assert.equal(result.value.beforeTriangleCount, 12)
  assert.equal(Object.hasOwn(result.value, 'positionsBase64'), false)

  // 请求序列：建内核 → weld → read → dispose；没有重复建同一个网格。
  assert.deepEqual(
    kernelCalls.map((entry) => entry.path),
    ['/api/mesh', '/api/mesh/weld', '/api/mesh/read', '/api/mesh/dispose'],
  )
  assert.deepEqual(kernelCalls[1].payload, {
    meshId: 'mesh-1',
    tolerance: 0.001,
    angleDeg: 30,
  })

  // 写文档只有一次 update = 一条 undo；payload 是文档几何字段，不是内核 id。
  assert.equal(geoSession.calls.length, 1)
  assert.equal(geoSession.calls[0].method, 'update')
  assert.equal(geoSession.calls[0].id, 'ms-1')
  assert.equal(typeof geoSession.calls[0].patch.positionsBase64, 'string')
  assert.equal(typeof geoSession.calls[0].patch.indicesBase64, 'string')
})

test('集成：cad.mesh_stats 只读分析，请求体与摘要都不含逐顶点大数组', async () => {
  const document = makeDocument()
  const geoSession = makeGeoSession(document)
  const { fetchImpl, calls: kernelCalls } = makeFetch({
    '/api/mesh': () => jsonResponse(200, { ok: true, info: infoOf('mesh-1') }),
    '/api/mesh/analyze': () =>
      jsonResponse(200, {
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
          areaCentroid: [0.5, 0.5, 0.5],
          massProperties: {
            mass: 1,
            centroid: [0.5, 0.5, 0.5],
            watertight: true,
            inertia: { xx: 1, yy: 1, zz: 1, xy: 0, xz: 0, yz: 0 },
          },
          warnings: ['密度按 1 计算'],
        },
      }),
  })
  const meshSession = createGeoMeshSession({ fetchImpl, geoSession })
  await meshSession.sync(document)
  const byName = table({ session: geoSession, meshSession })

  const result = await call(byName, 'cad.mesh_stats', { objectId: 'ms-1' })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.value.kind, 'statistics')
  assert.equal(result.value.volume, 1)
  assert.equal(result.value.massProperties.watertight, true)
  assert.deepEqual(result.value.warnings, ['密度按 1 计算'])
  assert.deepEqual(kernelCalls[1].payload, {
    meshId: 'mesh-1',
    kind: 'statistics',
    includeInertia: true,
  })
  // 只读分析不写文档。
  assert.equal(geoSession.calls.length, 0)
})

test('集成：cad.mesh_split 预览→应用只写一次脚本事务（2 个新对象 + 删源）', async () => {
  const document = makeDocument()
  const geoSession = makeGeoSession(document)
  const { fetchImpl, calls: kernelCalls } = makeFetch({
    '/api/mesh': () => jsonResponse(200, { ok: true, info: infoOf('mesh-1') }),
    '/api/mesh/split': () =>
      jsonResponse(200, {
        ok: true,
        positive: infoOf('mesh-2', { triangleCount: 8, volume: 0.5 }),
        negative: infoOf('mesh-3', { triangleCount: 7, volume: 0.5 }),
        stats: {
          cutEdges: 4,
          cutVertices: 4,
          cappedLoops: 1,
          positive: { manifold: true, boundaryEdges: 0, nonManifoldEdges: 0, watertight: true },
          negative: { manifold: true, boundaryEdges: 0, nonManifoldEdges: 0, watertight: true },
        },
      }),
    '/api/mesh/read': () =>
      jsonResponse(200, {
        ok: true,
        mesh: { positions: CUBE_POSITIONS, indices: CUBE_INDICES },
      }),
    '/api/mesh/dispose': () => jsonResponse(200, { ok: true }),
  })
  const meshSession = createGeoMeshSession({ fetchImpl, geoSession })
  await meshSession.sync(document)
  const byName = table({ session: geoSession, meshSession })

  const result = await call(byName, 'cad.mesh_split', {
    objectId: 'ms-1',
    plane: { origin: [0, 0, 0.5], normal: [0, 0, 1] },
    cap: true,
  })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.value.op, 'split')
  assert.deepEqual(result.value.ids, ['ms-10', 'ms-11'])
  assert.equal(result.value.parts.length, 2)
  assert.equal(result.value.cutEdges, 4)
  assert.equal(Object.hasOwn(result.value, 'positionsBase64'), false)

  // 预览阶段两次 read + dispose；没有写文档。
  assert.deepEqual(
    kernelCalls.map((entry) => entry.path),
    [
      '/api/mesh',
      '/api/mesh/split',
      '/api/mesh/read',
      '/api/mesh/dispose',
      '/api/mesh/read',
      '/api/mesh/dispose',
    ],
  )
  // 应用阶段只写一次脚本事务：create 2 个 + delete 原对象。
  assert.equal(geoSession.calls.length, 1)
  const actions = geoSession.calls[0].actions
  assert.equal(actions.length, 2)
  assert.equal(actions[0].op, 'create')
  assert.equal(actions[0].objects.length, 2)
  assert.deepEqual(actions[1], { op: 'delete', ids: ['ms-1'] })
})

test('集成：SDF 建体→分辨率→预览→转网格，只有 toMesh 写文档（一条 undo）', async () => {
  const document = makeDocument()
  const geoSession = makeGeoSession(document)
  const { fetchImpl, calls: sdfCalls } = makeFetch({
    '/api/sdf/mesh': () =>
      jsonResponse(200, {
        ok: true,
        mesh: { positions: CUBE_POSITIONS, indices: CUBE_INDICES },
        cells: 4096,
        meshMs: 7,
        resolution: 96,
        bounds: { min: [-1, -1, -1], max: [1, 1, 1] },
      }),
  })
  const sdfSession = createGeoSdfSession({ fetchImpl, geoSession })
  const byName = table({ session: geoSession, sdfSession })

  const sphere = await call(byName, 'cad.sdf_create_primitive', { kind: 'sphere', r: 1 })
  assert.equal(sphere.ok, true, sphere.error)
  const sphereId = sphere.value.objectId
  assert.equal(typeof sphereId, 'string')

  const resolution = await call(byName, 'cad.sdf_set_resolution', { resolution: 96 })
  assert.equal(resolution.ok, true)
  assert.equal(resolution.value.resolution, 96)

  const preview = await call(byName, 'cad.sdf_preview', { id: sphereId })
  assert.equal(preview.ok, true, preview.error)
  assert.equal(preview.value.triangleCount, CUBE_INDICES.length / 3)
  assert.equal(preview.value.resolution, 96)
  assert.equal(sdfCalls.length, 1)
  assert.deepEqual(sdfCalls[0].path, '/api/sdf/mesh')
  assert.equal(sdfCalls[0].payload.resolution, 96)
  // 预览不写文档。
  assert.equal(geoSession.calls.length, 0)

  const mesh = await call(byName, 'cad.sdf_to_mesh', { id: sphereId })
  assert.equal(mesh.ok, true, mesh.error)
  assert.equal(mesh.value.documentBacked, true)
  assert.equal(mesh.value.undoable, true)
  assert.equal(mesh.value.id, 'ms-9')
  // 转网格只 create 一次 = 一条 undo；SDF 树仍在会话里，不进文档。
  assert.equal(geoSession.calls.length, 1)
  assert.equal(geoSession.calls[0].method, 'create')
  assert.equal(geoSession.calls[0].payload.kind, 'mesh')
  assert.equal(typeof geoSession.calls[0].payload.positionsBase64, 'string')
  const state = sdfSession.getState()
  assert.equal(state.objects.length, 1)
  assert.equal(state.lastMesh.id, 'ms-9')
  assert.equal(Object.hasOwn(document, 'sdf'), false)
})
