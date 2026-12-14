/**
 * M8/P189 + P194 + P202 + P203 + P281：三维 CAD **客户端 AI 工具表**的契约测试
 * （Node，无 DOM / 无 three）。
 *
 * 重点钉住：
 *  - 工具表 113 条（P5 新增 1 条曲线自交检测）（52 + 阶段 4 的 25 条网格/SDF + 阶段 5 的 20 条曲面/多重曲面/块 + P294 的 2 条 DXF + P305 的 2 条混接 + P306 的 1 条曲面匹配 + P307 的面级反修剪 + 阶段 6 的 1 条对象属性 patch + 文档级元数据 1 条 + 阶段 3 的对象可见性 3 条 + 阶段 5 收尾的 1 条三维标注）、
 *    全部 `cad.*`、impact 分类与必填参数形状；
 *  - 创建类工具走哪个会话 API、请求体长什么样、返回值是不是只有摘要；
 *  - 删除与 `cad.import_3dm` 的 `impact` 必须是 `irreversible`（确认由注册表/
 *    AI agent 负责），图层删除/网格编辑/导出则是可 undo 或只读的 `reversible`；
 *  - 参数/语义错误返回 `{ ok:false, error }`，不抛异常、不伪造 id；
 *  - 阶段 1 的曲线编辑/变换/图层/选择：命令层纯函数收到什么参数、曲线内核会话
 *    被怎么调用（求交/投影）、失败原文是否透传；
 *  - 阶段 3 的网格/3dm：传的文档对象 id（不是 bodyId）、参数枚举/减面比例/
 *    base64 大小上限、下载函数收到什么、导出结果**不**把 base64 回给模型；
 *  - `cad.run_script` 的 actions 原样交给 `session.script()`（即 `/api/geo/script`
 *    的 `{actions}` 请求体）；
 *  - 纯逻辑：在 Node 里没有 `window`/`document` 也能导入并执行。
 */

import { normalizeLegacyObjects } from './curve-fixtures.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createCadClientTools } from '../geo-ai-client-tools.js'
import { encodeMeshGeometry, encodeMeshPolyGeometry } from '../geo-model.js'

const HISTORY = { canUndo: true, canRedo: false, depth: 1, undoLabel: '创建几何对象' }

/** 最小可用的 v2 几何文档。 */
function makeDocument(objects = [], counters = {}) {
  return {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: {
      point: 0,
      curve: 0,
      surface: 0,
      mesh: 0,
      layer: 1,
      ...counters,
    },
    objects: normalizeLegacyObjects(objects),
  }
}

/**
 * 假会话：记录调用参数，按“成功”返回最小结果。
 *
 * 刻意不实现 `geo-session` 的完整状态机——这里测的是工具表“调了什么”，
 * 服务端语义由 `geo-session.test.js` / 真机验收覆盖。阶段 1（P194）补上
 * updateBatch / 图层写入口 / selectMany / undo，并允许每个用例指定
 * createBatch 返回的 id（复制要对账预测 id，分割要拿到 N+1 段）。
 */
function createMockSession({
  document = makeDocument(),
  loaded = true,
  createBatchIds = ['pt-1', 'pt-2', 'cv-1'],
  createId = 'cv-1',
  updateBatchIds,
  deleteLayerResult,
  export3dmResult,
  import3dmResult,
  exportDxfResult,
  importDxfResult,
} = {}) {
  const calls = []
  let state = {
    document,
    loaded,
    selectedIds: [],
    selectedId: null,
    history: { ...HISTORY },
  }
  const session = {
    calls,
    getState: () => state,
    setSelection(ids) {
      state = { ...state, selectedIds: [...ids], selectedId: ids[0] ?? null }
    },
    async createBatch(payloads) {
      calls.push({ method: 'createBatch', payloads })
      return {
        ok: true,
        ids: [...createBatchIds],
        document,
        history: { ...HISTORY },
      }
    },
    async create(payload) {
      calls.push({ method: 'create', payload })
      return { ok: true, id: createId, document, history: { ...HISTORY } }
    },
    async update(id, patch) {
      calls.push({ method: 'update', id, patch })
      return { ok: true, id, document, history: { ...HISTORY } }
    },
    async updateBatch(patches) {
      calls.push({ method: 'updateBatch', patches })
      return {
        ok: true,
        ids: updateBatchIds ?? patches.map((entry) => entry.id),
        document,
        history: { ...HISTORY },
      }
    },
    async script(actions) {
      calls.push({ method: 'script', actions })
      const deleteAction = actions.find((action) => action.op === 'delete')
      return {
        ok: true,
        ids: actions.some((action) => action.op === 'create') ? ['cv-9'] : [],
        results: actions.map((action) => ({
          op: action.op,
          ids: action.op === 'delete' ? [...(deleteAction?.ids ?? [])] : [],
        })),
        document,
        history: { ...HISTORY },
      }
    },
    async createLayer(input) {
      calls.push({ method: 'createLayer', input })
      return { ok: true, id: 'ly-2', document, history: { ...HISTORY } }
    },
    async updateLayer(id, patch) {
      calls.push({ method: 'updateLayer', id, patch })
      return { ok: true, document, history: { ...HISTORY } }
    },
    async deleteLayer(id, options) {
      calls.push({ method: 'deleteLayer', id, options })
      if (deleteLayerResult !== undefined) return deleteLayerResult
      return {
        ok: true,
        deleted: id,
        moved: [],
        document,
        history: { ...HISTORY },
      }
    },
    async setCurrentLayer(id) {
      calls.push({ method: 'setCurrentLayer', id })
      return { ok: true, document, history: { ...HISTORY } }
    },
    async assignLayer(ids, layerId) {
      calls.push({ method: 'assignLayer', ids, layerId })
      return { ok: true, ids: [...ids], document, history: { ...HISTORY } }
    },
    selectMany(ids) {
      calls.push({ method: 'selectMany', ids: [...ids] })
      state = { ...state, selectedIds: [...ids], selectedId: ids[0] ?? null }
      return state.selectedId
    },
    async undo() {
      calls.push({ method: 'undo' })
      return { ok: true, document, history: { ...HISTORY } }
    },
    /**
     * 3dm 交换（阶段 3）：与 `geo-session` 同形的成功响应；结果可用
     * `export3dmResult` / `import3dmResult` 覆盖成失败响应，验证原文透传。
     */
    async export3dm() {
      calls.push({ method: 'export3dm' })
      return (
        export3dmResult ?? {
          ok: true,
          filename: 'model.3dm',
          bytesBase64: Buffer.from('3dm-file-bytes').toString('base64'),
          warnings: [],
          document,
          history: { ...HISTORY },
        }
      )
    },
    async import3dm(bytesBase64) {
      calls.push({ method: 'import3dm', bytesBase64 })
      return (
        import3dmResult ?? {
          ok: true,
          warnings: [],
          document: makeDocument(
            [{ kind: 'mesh', id: 'ms-3', layerId: 'ly-1', vertexCount: 8, triangleCount: 12 }],
            { mesh: 1 },
          ),
          history: { canUndo: false, canRedo: false, depth: 0 },
        }
      )
    },
    /** DXF 交换（P294）：与 geo-session 同形的成功响应；失败可覆盖。 */
    async exportDxf() {
      calls.push({ method: 'exportDxf' })
      return (
        exportDxfResult ?? {
          ok: true,
          filename: 'model.dxf',
          bytesBase64: Buffer.from('dxf-file-bytes').toString('base64'),
          bytes: Buffer.from('dxf-file-bytes').length,
          skipped: [{ kind: 'point', reason: '点对象不导出' }],
          notes: ['spline 按折线近似'],
          document,
          history: { ...HISTORY },
        }
      )
    },
    async importDxf(bytesBase64) {
      calls.push({ method: 'importDxf', bytesBase64 })
      return (
        importDxfResult ?? {
          ok: true,
          ids: ['cv-1', 'cv-2'],
          count: 2,
          skipped: [{ rawType: 'MTEXT', reason: 'MTEXT 未支持' }],
          notes: ['DXF 图层未映射'],
          layers: ['WALL'],
          insunits: 6,
          html: '',
          document,
          history: { canUndo: true, canRedo: false, depth: 1 },
        }
      )
    },
  }
  return session
}

/** 一份带两个网格 + 一个点的文档（阶段 3 工具的目标校验用）。 */
function makeMeshDocument() {
  return makeDocument(
    [
      { kind: 'mesh', id: 'ms-1', layerId: 'ly-1', vertexCount: 8, triangleCount: 12 },
      { kind: 'mesh', id: 'ms-2', layerId: 'ly-1', vertexCount: 8, triangleCount: 12 },
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
    ],
    { point: 1, mesh: 2 },
  )
}

/**
 * 假网格内核会话：只记录调用、按用例返回内核风格的响应。
 *
 * 与 `geo-mesh-session.test.js` 的分工：那边用 mock fetch 钉 HTTP 契约，这里钉
 * 工具表“把什么参数交给会话、怎么把会话结果折成模型摘要”。每个方法都允许
 * 用同名选项覆盖成失败响应（错误原文透传的用例）。
 */
function createMockMeshSession(overrides = {}) {
  const calls = []
  return {
    calls,
    async measureObject(objectId) {
      calls.push({ method: 'measureObject', objectId })
      return (
        overrides.measure ?? {
          ok: true,
          meshId: `mesh-${objectId}`,
          measure: {
            volume: 1,
            area: 6,
            triangleCount: 12,
            manifold: true,
            bounds: { min: [0, 0, 0], max: [1, 1, 1] },
          },
        }
      )
    },
    async booleanToDocument(idA, idB, op) {
      calls.push({ method: 'booleanToDocument', idA, idB, op })
      return (
        overrides.boolean ?? {
          ok: true,
          id: 'ms-9',
          info: { meshId: 'mesh-ms-9', vertexCount: 8, triangleCount: 20, volume: 1.5, area: 7, manifold: true },
          measure: { volume: 1.5, area: 7, triangleCount: 20, manifold: true },
          op,
          sources: [idA, idB],
        }
      )
    },
    async simplifyToDocument(objectId, ratio) {
      calls.push({ method: 'simplifyToDocument', objectId, ratio })
      return (
        overrides.simplify ?? {
          ok: true,
          id: objectId,
          info: { meshId: 'mesh-x', triangleCount: 6, volume: 1, area: 6, manifold: true },
          measure: { volume: 1, area: 6, triangleCount: 6, manifold: true },
          beforeTriangleCount: 12,
          triangleCount: 6,
        }
      )
    },
    async repairToDocument(objectId) {
      calls.push({ method: 'repairToDocument', objectId })
      return (
        overrides.repair ?? {
          ok: true,
          changed: true,
          id: objectId,
          result: {
            weldedVertices: 28,
            removedTriangles: 0,
            flippedTriangles: 0,
            boundaryEdges: 0,
            nonManifoldEdges: 0,
            manifold: true,
          },
          info: { meshId: 'mesh-x', triangleCount: 12, volume: 1, area: 6, manifold: true },
          measure: { volume: 1, area: 6, triangleCount: 12, manifold: true },
        }
      )
    },
    async remeshObject(objectId, options) {
      calls.push({ method: 'remeshObject', objectId, options })
      return (
        overrides.remesh ?? {
          ok: true,
          id: objectId,
          info: { meshId: 'mesh-x', triangleCount: 240, volume: 0.998, area: 6.01, manifold: true },
          measure: null,
          warnings: ['目标边长偏大', '', 42],
          beforeTriangleCount: 12,
          triangleCount: 240,
          targetEdgeLength: 0.25,
        }
      )
    },
    async exportObject(objectId, format) {
      calls.push({ method: 'exportObject', objectId, format })
      return (
        overrides.export ?? {
          ok: true,
          filename: `${objectId}.${format}`,
          bytesBase64: Buffer.from('solid cube').toString('base64'),
          format,
        }
      )
    },
    async importFileToDocument(file) {
      calls.push({ method: 'importFileToDocument', file })
      return (
        overrides.import ?? {
          ok: true,
          id: 'ms-8',
          format: 'obj',
          name: file.name,
          info: { meshId: 'mesh-x', vertexCount: 8, triangleCount: 12, volume: 1, area: 6, manifold: true },
          measure: { volume: 1, area: 6, triangleCount: 12, manifold: true },
        }
      )
    },
    /* ── P281：网格编辑 / 切割 / 合并 / 边线 / 分析 ── */
    async editObject(objectId, op, options) {
      calls.push({ method: 'editObject', objectId, op, options: { ...options } })
      return (
        overrides.edit ?? {
          ok: true,
          id: objectId,
          op,
          info: { meshId: 'mesh-x', vertexCount: 8, triangleCount: 10, volume: 1, area: 6, manifold: true },
          stats: {
            weldedVertices: 4,
            removedTriangles: 2,
            flippedTriangles: 0,
            filledHoles: 1,
            boundaryEdges: 0,
            manifold: true,
            method: 'laplacian',
            warnings: ['边界已固定', '', 7],
          },
          beforeVertexCount: 12,
          beforeTriangleCount: 12,
          vertexCount: 8,
          triangleCount: 10,
        }
      )
    },
    async previewSplit(objectId, options) {
      calls.push({ method: 'previewSplit', objectId, options: { ...options } })
      return (
        overrides.split ?? {
          ok: true,
          preview: true,
          objectId,
          op: 'split',
          info: { meshId: 'mesh-pos', vertexCount: 8, triangleCount: 8 },
          stats: { cutEdges: 4, cutVertices: 8, cappedLoops: 1 },
          parts: [
            { info: { vertexCount: 8, triangleCount: 8 } },
            { info: { vertexCount: 8, triangleCount: 8 } },
          ],
        }
      )
    },
    async previewTrim(objectId, options) {
      calls.push({ method: 'previewTrim', objectId, options: { ...options } })
      return (
        overrides.trim ?? {
          ok: true,
          preview: true,
          objectId,
          op: 'trim',
          info: { meshId: 'mesh-trim', vertexCount: 6, triangleCount: 8 },
          stats: { cutEdges: 2, cutVertices: 4 },
          parts: [{ info: { vertexCount: 6, triangleCount: 8 } }],
        }
      )
    },
    async previewJoin(objectIds, options) {
      calls.push({ method: 'previewJoin', objectIds: [...objectIds], options: { ...options } })
      return (
        overrides.join ?? {
          ok: true,
          preview: true,
          objectId: objectIds[0],
          op: 'join',
          info: { meshId: 'mesh-join', vertexCount: 16, triangleCount: 24 },
          stats: { inputMeshes: objectIds.length, weldedVertices: 8 },
          parts: [{ info: { vertexCount: 16, triangleCount: 24 } }],
        }
      )
    },
    async applyEdit(objectId) {
      calls.push({ method: 'applyEdit', objectId })
      return (
        overrides.apply ?? {
          ok: true,
          applied: true,
          id: 'ms-9',
          ids: ['ms-9', 'ms-10'],
          op: 'split',
          info: { meshId: 'mesh-9', vertexCount: 8, triangleCount: 8, volume: 1, area: 6, manifold: true },
          stats: { cutEdges: 4, cappedLoops: 1 },
          beforeVertexCount: 12,
          beforeTriangleCount: 12,
          vertexCount: 16,
          triangleCount: 16,
        }
      )
    },
    async clearEdit() {
      calls.push({ method: 'clearEdit' })
      return { ok: true, cleared: true }
    },
    async extractEdgesToDocument(objectId, options) {
      calls.push({ method: 'extractEdgesToDocument', objectId, options: { ...options } })
      return (
        overrides.extract ?? {
          ok: true,
          objectId,
          ids: ['cv-20', 'cv-21'],
          created: 2,
          closed: 1,
          boundaryEdges: 8,
          featureEdges: 0,
        }
      )
    },
    async boundaryObject(objectId) {
      calls.push({ method: 'boundaryObject', objectId })
      return (
        overrides.boundary ?? {
          ok: true,
          objectId,
          boundary: {
            boundaryEdges: 14,
            edges: Array.from({ length: 14 }, (_, index) => [index, index + 1]),
            loops: [
              [0, 1, 2, 3],
              [4, 5, 6, 7],
            ],
          },
        }
      )
    },
    async analyzeObject(objectId, request) {
      calls.push({ method: 'analyzeObject', objectId, request: { ...request } })
      if (overrides.analyze !== undefined) return overrides.analyze
      if (request?.kind === 'curvature') {
        return {
          ok: true,
          objectId,
          analysis: {
            kind: 'curvature',
            curvature: request.curvature ?? 'gaussian',
            values: [0.1, 0.2, 0.3],
            vertexCount: 3,
            min: -1.5,
            max: 2.5,
            mean: 0.5,
            boundaryVertices: 1,
            interiorVertices: 2,
            totalAngleDefect: 6.28,
          },
        }
      }
      if (request?.kind === 'draft') {
        return {
          ok: true,
          objectId,
          analysis: {
            kind: 'draft',
            values: [90, 45, 0],
            direction: request.direction,
            faceCount: 3,
            min: 0,
            max: 90,
            mean: 45,
            undercutFaces: 0,
            verticalFaces: 1,
            horizontalFaces: 1,
            degenerateFaces: 0,
            toleranceDeg: 1,
          },
        }
      }
      if (request?.kind === 'statistics') {
        return {
          ok: true,
          objectId,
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
              watertight: true,
              inertia: { xx: 1, yy: 1, zz: 1, xy: 0, xz: 0, yz: 0 },
            },
            warnings: ['密度按 1 计算'],
          },
        }
      }
      return {
        ok: true,
        objectId,
        analysis: {
          kind: 'edges',
          boundaryEdges: 8,
          nonManifoldEdges: 2,
          boundarySegments: [0, 1, 2, 3],
          nonManifoldSegments: [4, 5],
        },
      }
    },
  }
}

/** 假 SDF 会话：记录调用；状态可在用例里通过 overrides.state 预置。 */
function createMockSdfSession(overrides = {}) {
  const calls = []
  let state = {
    objects: normalizeLegacyObjects([]),
    selectedId: null,
    resolution: 64,
    bounds: { min: [-5, -5, -5], max: [5, 5, 5] },
    preview: null,
    previewBusy: false,
    previewError: null,
    converting: false,
    lastMesh: null,
    ...(overrides.state ?? {}),
  }
  let counter = state.objects.length
  const summaryOf = (kind, id) => ({
    id,
    name: `${kind} ${id}`,
    summary: `${kind} 摘要`,
    stats: { nodes: 1, depth: 0, ops: [kind] },
  })
  return {
    calls,
    getState: () => ({
      ...state,
      objects: state.objects.map((object) => ({ ...object })),
    }),
    addPrimitive(kind, params) {
      calls.push({ method: 'addPrimitive', kind, params: { ...params } })
      if (overrides.addPrimitive !== undefined) return overrides.addPrimitive
      counter += 1
      const object = summaryOf(kind, `sdf-${counter}`)
      state = { ...state, objects: normalizeLegacyObjects([...state.objects, object]), selectedId: object.id }
      return { ok: true, id: object.id, object }
    },
    addCombine(op, firstId, secondId, params) {
      calls.push({ method: 'addCombine', op, firstId, secondId, params: { ...params } })
      if (overrides.addCombine !== undefined) return overrides.addCombine
      counter += 1
      const object = summaryOf(op, `sdf-${counter}`)
      state = { ...state, objects: normalizeLegacyObjects([...state.objects, object]), selectedId: object.id }
      return { ok: true, id: object.id, object }
    },
    applyTransform(op, id, params) {
      calls.push({ method: 'applyTransform', op, id, params: { ...params } })
      if (overrides.applyTransform !== undefined) return overrides.applyTransform
      return { ok: true, id, object: summaryOf(op, id) }
    },
    setResolution(value) {
      calls.push({ method: 'setResolution', value })
      if (overrides.setResolution !== undefined) return overrides.setResolution
      state = { ...state, resolution: value, preview: null }
      return { ok: true, resolution: value }
    },
    setBounds(bounds) {
      calls.push({ method: 'setBounds', bounds: { ...bounds } })
      if (overrides.setBounds !== undefined) return overrides.setBounds
      state = { ...state, bounds: { ...bounds }, preview: null }
      return { ok: true, bounds: { ...bounds } }
    },
    select(id) {
      calls.push({ method: 'select', id })
      if (overrides.select !== undefined) return overrides.select
      state = { ...state, selectedId: id }
      return { ok: true, selectedId: id }
    },
    remove(id) {
      calls.push({ method: 'remove', id })
      if (overrides.remove !== undefined) return overrides.remove
      state = {
        ...state,
        objects: state.objects.filter((object) => object.id !== id),
        selectedId: state.selectedId === id ? null : state.selectedId,
      }
      return { ok: true, id }
    },
    async preview() {
      calls.push({ method: 'preview' })
      if (overrides.preview !== undefined) return overrides.preview
      const preview = {
        objectId: state.selectedId,
        info: { vertexCount: 120, triangleCount: 236, cells: 9000, meshMs: 12, cached: false },
        resolution: state.resolution,
        bounds: state.bounds,
      }
      state = { ...state, preview }
      return { ok: true, objectId: state.selectedId, preview }
    },
    async toMesh() {
      calls.push({ method: 'toMesh' })
      if (overrides.toMesh !== undefined) return overrides.toMesh
      return {
        ok: true,
        id: 'ms-9',
        objectId: state.selectedId,
        vertexCount: 120,
        triangleCount: 236,
        resolution: state.resolution,
      }
    },
  }
}

/** 假下载出口：记录每次调用收到的文件对象。 */
function createMockDownload() {
  const calls = []
  return {
    calls,
    download: (file) => {
      calls.push(file)
    },
  }
}

/** 造工具表 + 按名字查。 */
function table(options) {
  const tools = createCadClientTools(options)
  const byName = new Map(tools.map((tool) => [tool.name, tool]))
  return { tools, byName }
}

/** 调一条工具（handler 收 args 对象）。 */
async function call(byName, name, args) {
  const tool = byName.get(name)
  assert.ok(tool, `工具 ${name} 应存在`)
  return tool.handler(args ?? {})
}

/* ───────────────────────── 工具表形状 ───────────────────────── */

test('工具表：120 条、全部 cad.*、字段形状符合 ClientToolDescriptor', () => {
  const { tools } = table({ session: createMockSession() })
  assert.equal(
    tools.length,
    120,
    `工具数应为 120（113 + ADR-0069 M4 的 7 条多边形网格工具），实际 ${tools.length}`,
  )
  for (const tool of tools) {
    assert.equal(typeof tool.name, 'string')
    assert.ok(tool.name.startsWith('cad.'), `${tool.name} 应以 cad. 开头`)
    assert.equal(tool.namespace, 'cad')
    assert.equal(typeof tool.title, 'string')
    assert.ok(tool.title.length > 0, `${tool.name} 需要 title`)
    assert.equal(typeof tool.description, 'string')
    assert.ok(tool.description.length > 0, `${tool.name} 需要 description`)
    assert.equal(typeof tool.parameters, 'object')
    assert.ok(
      tool.impact === 'read' || tool.impact === 'reversible' || tool.impact === 'irreversible',
      `${tool.name} 的 impact 不合法：${tool.impact}`,
    )
    assert.equal(typeof tool.handler, 'function')
  }
})

test('工具表：名称清单稳定，impact 按“可恢复性”分类', () => {
  const { tools, byName } = table({ session: createMockSession() })
  assert.deepEqual(
    tools.map((tool) => tool.name),
    [
      'cad.get_state',
      'cad.list_objects',
      'cad.create_point',
      'cad.create_line',
      'cad.create_circle',
      'cad.create_spline',
      // 阶段 5 收尾：三维标注（4 种 kind 共用一条工具）。
      'cad.create_annotation',
      'cad.create_extrude_surface',
      'cad.delete_objects',
      'cad.run_script',
      'cad.get_selection',
      // 阶段 1（P194）：曲线编辑
      'cad.create_arc',
      'cad.create_ellipse',
      'cad.offset_curve',
      'cad.trim_curve',
      'cad.split_curve',
      'cad.join_curves',
      'cad.project_point',
      'cad.intersect_curves',
      // P5：曲线自交检测（只读诊断，不写文档）。
      'cad.self_intersect_curve',
      // 阶段 1：变换
      'cad.move_objects',
      'cad.rotate_objects',
      'cad.scale_objects',
      'cad.copy_objects',
      // 阶段 6：通用对象属性 patch（R5 元数据 + 样式覆盖），一次调用一条 undo。
      'cad.update_objects',
      // 阶段 3：对象可见性便捷包装（持久化 style.visible，一批一条 undo）。
      'cad.hide_objects',
      'cad.isolate_objects',
      'cad.show_all',
      // 阶段 2：文档级元数据（userStrings/userData），一次调用一条 undo。
      'cad.update_document',
      // 阶段 1：图层 / 选择
      'cad.list_layers',
      'cad.create_layer',
      'cad.update_layer',
      'cad.set_current_layer',
      'cad.assign_layer',
      'cad.delete_layer',
      'cad.select_objects',
      // 阶段 2（P202）：曲面创建
      'cad.create_planar_surface',
      'cad.create_revolve_surface',
      'cad.create_loft_surface',
      'cad.create_sweep_surface',
      'cad.create_patch_surface',
      // P293：文档级 NURBS 曲面（可保存/撤销）
      'cad.create_nurbs_surface',
      'cad.edit_surface_poles',
      // 阶段 2：曲面编辑
      'cad.sew_surfaces',
      'cad.trim_surface',
      // 阶段 4（P280）：曲面历史编辑
      'cad.join_surfaces',
      'cad.trim_surface_by_curve',
      'cad.untrim_surface',
      'cad.offset_surface',
      'cad.shell_surface',
      'cad.network_surface',
      'cad.match_surface',
      'cad.fillet_polysurface_edges',
      'cad.blend_polysurface_edges',
      'cad.blend_polysurface_surfaces',
      // P307：面级反修剪（Untrim 面，native）
      'cad.untrim_surface_face',
      // 阶段 2：B-rep 编辑 / 实体列表
      'cad.fillet_body',
      'cad.chamfer_body',
      'cad.shell_body',
      'cad.offset_body',
      'cad.thicken_body',
      'cad.section_bodies',
      'cad.list_bodies',
      // 阶段 4（P280）：多重曲面
      'cad.get_polysurface',
      'cad.capture_polysurface',
      'cad.extract_polysurface_faces',
      'cad.explode_polysurface',
      'cad.split_polysurface',
      'cad.rebuild_polysurface',
      // 阶段 4（P280）：块
      'cad.list_blocks',
      'cad.create_block',
      'cad.insert_block',
      'cad.explode_block',
      'cad.open_block_definition',
      'cad.save_block_edit',
      'cad.cancel_block_edit',
      // 阶段 3（P203）：网格 + 3dm 交换
      'cad.mesh_measure',
      'cad.mesh_boolean',
      'cad.mesh_simplify',
      'cad.mesh_repair',
      'cad.mesh_remesh',
      'cad.mesh_quadremesh',
      'cad.mesh_export',
      'cad.mesh_import',
      // 阶段 4（P281）：网格编辑 / 切割 / 分析
      'cad.mesh_weld',
      'cad.mesh_unweld',
      'cad.mesh_cleanup',
      'cad.mesh_normals',
      'cad.mesh_fill_holes',
      'cad.mesh_smooth',
      'cad.mesh_split',
      'cad.mesh_trim',
      'cad.mesh_join',
      'cad.mesh_extract_edges',
      'cad.mesh_boundary',
      'cad.mesh_curvature',
      'cad.mesh_draft',
      'cad.mesh_stats',
      'cad.mesh_analysis',
      // ADR-0069 M4：原生多边形读取与编辑
      'cad.mesh_poly_info',
      'cad.mesh_extrude_face',
      'cad.mesh_merge_faces',
      'cad.mesh_explode',
      'cad.mesh_split_face',
      'cad.mesh_loop_cut',
      'cad.mesh_collapse_edge',
      // 阶段 3：3dm 交换
      'cad.export_3dm',
      'cad.import_3dm',
      // 阶段 6（P294）：DXF 曲线交换
      'cad.export_dxf',
      'cad.import_dxf',
      // 阶段 4：SDF 客户端树
      'cad.sdf_get_state',
      'cad.sdf_create_primitive',
      'cad.sdf_combine',
      'cad.sdf_transform',
      'cad.sdf_set_resolution',
      'cad.sdf_set_bounds',
      'cad.sdf_select',
      'cad.sdf_delete',
      'cad.sdf_preview',
      'cad.sdf_to_mesh',
    ],
  )
  for (const name of [
    'cad.get_state',
    'cad.list_objects',
    'cad.get_selection',
    'cad.list_layers',
    'cad.list_bodies',
    'cad.mesh_measure',
    'cad.mesh_boundary',
    'cad.mesh_curvature',
    'cad.mesh_draft',
    'cad.mesh_stats',
    'cad.mesh_analysis',
    'cad.mesh_poly_info',
    'cad.sdf_get_state',
    'cad.sdf_preview',
    // 阶段 5（P280）：多重曲面拓扑 / 块清单只读。
    'cad.get_polysurface',
    'cad.list_blocks',
    // P5：曲线自交检测只读（不写文档、不建点）。
    'cad.self_intersect_curve',
  ]) {
    assert.equal(byName.get(name).impact, 'read', `${name} 应为 read`)
  }
  assert.equal(byName.get('cad.delete_objects').impact, 'irreversible')
  // 3dm 导入整份替换文档（旧文档与历史都没了），是阶段 3 唯一的不可恢复工具。
  assert.equal(byName.get('cad.import_3dm').impact, 'irreversible')
  // SDF 树没有撤销栈：删除一个会话对象只能重建（转出的文档网格不受影响）。
  assert.equal(byName.get('cad.sdf_delete').impact, 'irreversible')
  for (const name of [
    'cad.create_point',
    'cad.create_line',
    'cad.create_circle',
    'cad.create_spline',
    // 阶段 5 收尾：三维标注写文档（坐标端点同批建点），一条 undo。
    'cad.create_annotation',
    'cad.create_extrude_surface',
    'cad.run_script',
    'cad.create_arc',
    'cad.create_ellipse',
    'cad.offset_curve',
    'cad.trim_curve',
    'cad.split_curve',
    'cad.join_curves',
    'cad.project_point',
    'cad.intersect_curves',
    'cad.move_objects',
    'cad.rotate_objects',
    'cad.scale_objects',
    'cad.copy_objects',
    'cad.update_objects',
    // 阶段 3：对象可见性写的是持久化 style.visible，一批一条 undo。
    'cad.hide_objects',
    'cad.isolate_objects',
    'cad.show_all',
    'cad.create_layer',
    'cad.update_layer',
    'cad.set_current_layer',
    'cad.assign_layer',
    'cad.delete_layer',
    'cad.select_objects',
    // 阶段 2：曲面创建的 5 条是一条 undo；曲面编辑/B-rep 结果是 brep 会话
    // 对象（不写文档），可通过 dispose/clearAll 释放，因此也是 reversible。
    'cad.create_planar_surface',
    'cad.create_revolve_surface',
    'cad.create_loft_surface',
    'cad.create_sweep_surface',
    'cad.create_patch_surface',
    'cad.sew_surfaces',
    'cad.trim_surface',
    // 阶段 4：曲面历史编辑写文档对象（一条 undo）；多重曲面提取/炸开/分割
    // 走脚本事务（一条 undo），块创建/插入/炸开与定义保存也都是可撤销写。
    'cad.join_surfaces',
    'cad.trim_surface_by_curve',
    'cad.untrim_surface',
    'cad.offset_surface',
    'cad.shell_surface',
    'cad.network_surface',
    'cad.match_surface',
    'cad.fillet_polysurface_edges',
    'cad.blend_polysurface_edges',
    'cad.blend_polysurface_surfaces',
    'cad.fillet_body',
    'cad.chamfer_body',
    'cad.shell_body',
    'cad.offset_body',
    'cad.thicken_body',
    'cad.section_bodies',
    'cad.capture_polysurface',
    'cad.extract_polysurface_faces',
    'cad.explode_polysurface',
    'cad.split_polysurface',
    'cad.rebuild_polysurface',
    'cad.create_block',
    'cad.insert_block',
    'cad.explode_block',
    'cad.open_block_definition',
    'cad.save_block_edit',
    'cad.cancel_block_edit',
    // 阶段 3：网格编辑写文档走一条 undo（布尔源保留）；导出只读文档。
    'cad.mesh_boolean',
    'cad.mesh_simplify',
    'cad.mesh_repair',
    'cad.mesh_remesh',
    'cad.mesh_quadremesh',
    'cad.mesh_export',
    'cad.mesh_import',
    'cad.export_3dm',
    // 阶段 4：网格编辑/切割/合并/边线都是一条 undo；SDF 树只改页面会话，
    // 转网格（sdf_to_mesh）才写一条 undo。
    'cad.mesh_weld',
    'cad.mesh_unweld',
    'cad.mesh_cleanup',
    'cad.mesh_normals',
    'cad.mesh_fill_holes',
    'cad.mesh_smooth',
    'cad.mesh_split',
    'cad.mesh_trim',
    'cad.mesh_join',
    'cad.mesh_extract_edges',
    'cad.mesh_extrude_face',
    'cad.mesh_merge_faces',
    'cad.mesh_explode',
    'cad.mesh_split_face',
    'cad.mesh_loop_cut',
    'cad.mesh_collapse_edge',
    'cad.sdf_create_primitive',
    'cad.sdf_combine',
    'cad.sdf_transform',
    'cad.sdf_set_resolution',
    'cad.sdf_set_bounds',
    'cad.sdf_select',
    'cad.sdf_to_mesh',
  ]) {
    assert.equal(byName.get(name).impact, 'reversible', `${name} 应为 reversible`)
  }
  // B-rep 结果不是文档对象：没有“删除文档对象”的不可恢复性。
  assert.equal(byName.get('cad.sew_surfaces').impact, 'reversible')
  assert.equal(byName.get('cad.fillet_body').impact, 'reversible')
})

test('参数表：必填项按工具语义声明（ParamShape 的 required）', () => {
  const { byName } = table({ session: createMockSession() })
  const requiredOf = (name) =>
    Object.entries(byName.get(name).parameters)
      .filter(([, spec]) => spec.required === true)
      .map(([key]) => key)
      .sort()
  assert.deepEqual(requiredOf('cad.get_state'), [])
  assert.deepEqual(requiredOf('cad.get_selection'), [])
  assert.deepEqual(requiredOf('cad.list_objects'), [])
  assert.deepEqual(requiredOf('cad.create_point'), ['point'])
  assert.deepEqual(requiredOf('cad.create_line'), ['end', 'start'])
  assert.deepEqual(requiredOf('cad.create_circle'), ['center', 'radius'])
  assert.deepEqual(requiredOf('cad.create_spline'), ['fitPoints'])
  assert.deepEqual(requiredOf('cad.create_extrude_surface'), ['profile', 'vector'])
  assert.deepEqual(requiredOf('cad.delete_objects'), ['ids'])
  assert.deepEqual(requiredOf('cad.run_script'), ['actions'])
  // 阶段 1（P194）。
  assert.deepEqual(requiredOf('cad.list_layers'), [])
  assert.deepEqual(requiredOf('cad.create_arc'), ['end', 'start', 'through'])
  assert.deepEqual(requiredOf('cad.create_ellipse'), ['center', 'majorRadius', 'minorRadius'])
  assert.deepEqual(requiredOf('cad.offset_curve'), ['distance', 'id'])
  assert.deepEqual(requiredOf('cad.trim_curve'), ['end', 'id', 'start'])
  assert.deepEqual(requiredOf('cad.split_curve'), ['id', 'parameters'])
  assert.deepEqual(requiredOf('cad.join_curves'), ['ids'])
  assert.deepEqual(requiredOf('cad.project_point'), ['curveId', 'pointId'])
  assert.deepEqual(requiredOf('cad.intersect_curves'), ['idA', 'idB'])
  // P5：自交检测只要求曲线 id；tolerance 可选。
  assert.deepEqual(requiredOf('cad.self_intersect_curve'), ['id'])
  assert.deepEqual(requiredOf('cad.move_objects'), ['delta', 'ids'])
  assert.deepEqual(requiredOf('cad.rotate_objects'), ['angle', 'ids'])
  assert.deepEqual(requiredOf('cad.scale_objects'), ['ids', 'scale'])
  assert.deepEqual(requiredOf('cad.copy_objects'), ['delta', 'ids'])
  assert.deepEqual(requiredOf('cad.create_layer'), ['name'])
  assert.deepEqual(requiredOf('cad.update_layer'), ['id', 'patch'])
  assert.deepEqual(requiredOf('cad.set_current_layer'), ['id'])
  assert.deepEqual(requiredOf('cad.assign_layer'), ['ids', 'layerId'])
  assert.deepEqual(requiredOf('cad.delete_layer'), ['id'])
  assert.deepEqual(requiredOf('cad.select_objects'), ['ids'])
  // 阶段 2（P202）：曲面 + B-rep。
  // v4：boundaries 或旧 origin/u/v 任一路径即可，参数表不再强制三点。
  assert.deepEqual(requiredOf('cad.create_planar_surface'), [])
  assert.deepEqual(requiredOf('cad.create_revolve_surface'), [
    'angleDeg',
    'axisDirection',
    'axisOrigin',
    'profile',
  ])
  assert.deepEqual(requiredOf('cad.create_loft_surface'), ['sections'])
  // v4：path 与 rail 同义、可省略其一，只强制 profile。
  assert.deepEqual(requiredOf('cad.create_sweep_surface'), ['profile'])
  assert.deepEqual(requiredOf('cad.create_patch_surface'), ['boundaries'])
  assert.deepEqual(requiredOf('cad.sew_surfaces'), ['objectIds'])
  assert.deepEqual(requiredOf('cad.trim_surface'), ['keepSide', 'objectId', 'offset'])
  // 阶段 4（P280）：曲面历史编辑。
  assert.deepEqual(requiredOf('cad.join_surfaces'), ['objectIds'])
  assert.deepEqual(requiredOf('cad.trim_surface_by_curve'), ['cutterIds', 'keep', 'objectId'])
  assert.deepEqual(requiredOf('cad.untrim_surface'), ['objectId'])
  assert.deepEqual(requiredOf('cad.offset_surface'), ['distance', 'objectId'])
  assert.deepEqual(requiredOf('cad.shell_surface'), ['objectId', 'thickness'])
  assert.deepEqual(requiredOf('cad.network_surface'), ['curveIds'])
  assert.deepEqual(requiredOf('cad.match_surface'), [
    'continuity',
    'sourceId',
    'sourceSide',
    'targetId',
    'targetSide',
  ])
  assert.deepEqual(requiredOf('cad.fillet_polysurface_edges'), ['edgeIndices', 'objectId', 'radius'])
  // 阶段 4：多重曲面。
  assert.deepEqual(requiredOf('cad.get_polysurface'), ['objectId'])
  assert.deepEqual(requiredOf('cad.capture_polysurface'), ['objectIds'])
  assert.deepEqual(requiredOf('cad.extract_polysurface_faces'), ['faceIndices', 'objectId'])
  assert.deepEqual(requiredOf('cad.explode_polysurface'), ['objectIds'])
  // faceIndices / edgeIndices 二选一，参数表两者都不强制（handler 校验恰好一个）。
  assert.deepEqual(requiredOf('cad.split_polysurface'), ['objectId'])
  assert.deepEqual(requiredOf('cad.rebuild_polysurface'), ['objectId'])
  // 阶段 4：块。
  assert.deepEqual(requiredOf('cad.list_blocks'), [])
  assert.deepEqual(requiredOf('cad.create_block'), ['name', 'objectIds'])
  assert.deepEqual(requiredOf('cad.insert_block'), ['definitionId', 'insert'])
  assert.deepEqual(requiredOf('cad.explode_block'), ['objectId'])
  assert.deepEqual(requiredOf('cad.open_block_definition'), ['definitionId'])
  assert.deepEqual(requiredOf('cad.save_block_edit'), [])
  assert.deepEqual(requiredOf('cad.cancel_block_edit'), [])
  assert.deepEqual(requiredOf('cad.fillet_body'), ['bodyId', 'radius'])
  assert.deepEqual(requiredOf('cad.chamfer_body'), ['bodyId', 'distance'])
  assert.deepEqual(requiredOf('cad.shell_body'), ['bodyId', 'thickness'])
  assert.deepEqual(requiredOf('cad.offset_body'), ['bodyId', 'distance'])
  assert.deepEqual(requiredOf('cad.thicken_body'), ['bodyId', 'thickness'])
  assert.deepEqual(requiredOf('cad.section_bodies'), ['bodyId', 'otherBodyId'])
  assert.deepEqual(requiredOf('cad.list_bodies'), [])
  // 阶段 3（P203）：网格 + 3dm。
  assert.deepEqual(requiredOf('cad.mesh_measure'), ['objectId'])
  assert.deepEqual(requiredOf('cad.mesh_boolean'), ['idA', 'idB', 'op'])
  assert.deepEqual(requiredOf('cad.mesh_simplify'), ['objectId', 'ratio'])
  assert.deepEqual(requiredOf('cad.mesh_repair'), ['objectId'])
  assert.deepEqual(requiredOf('cad.mesh_remesh'), ['objectId'])
  assert.deepEqual(requiredOf('cad.mesh_quadremesh'), ['objectId', 'targetEdgeLength'])
  assert.deepEqual(requiredOf('cad.mesh_export'), ['format', 'objectId'])
  assert.deepEqual(requiredOf('cad.mesh_import'), ['bytesBase64', 'format'])
  assert.deepEqual(requiredOf('cad.export_3dm'), [])
  assert.deepEqual(requiredOf('cad.import_3dm'), ['bytesBase64'])
  // 阶段 4（P281）：网格编辑 / 切割 / 分析。
  for (const name of [
    'cad.mesh_weld',
    'cad.mesh_unweld',
    'cad.mesh_cleanup',
    'cad.mesh_normals',
    'cad.mesh_fill_holes',
    'cad.mesh_smooth',
    'cad.mesh_extract_edges',
    'cad.mesh_boundary',
    'cad.mesh_curvature',
    'cad.mesh_draft',
    'cad.mesh_stats',
    'cad.mesh_analysis',
    'cad.mesh_poly_info',
  ]) {
    assert.deepEqual(requiredOf(name), ['objectId'], `${name} 只强制 objectId`)
  }
  assert.deepEqual(requiredOf('cad.mesh_split'), ['objectId', 'plane'])
  // trim 的 plane/boundary 取决于 mode，参数表无法表达互斥，handler 再判。
  assert.deepEqual(requiredOf('cad.mesh_trim'), ['objectId'])
  assert.deepEqual(requiredOf('cad.mesh_join'), ['objectIds'])
  assert.deepEqual(requiredOf('cad.mesh_join').length, 1)
  // ADR-0069 M4：原生多边形编辑必填项
  assert.deepEqual(requiredOf('cad.mesh_poly_info'), ['objectId'])
  assert.deepEqual(requiredOf('cad.mesh_extrude_face'), ['faceIndices', 'objectId'])
  assert.deepEqual(requiredOf('cad.mesh_merge_faces'), ['faceIndices', 'objectId'])
  assert.deepEqual(requiredOf('cad.mesh_explode'), ['objectId'])
  assert.deepEqual(requiredOf('cad.mesh_split_face'), ['faceIndex', 'objectId'])
  assert.deepEqual(requiredOf('cad.mesh_loop_cut'), ['edge', 'objectId'])
  assert.deepEqual(requiredOf('cad.mesh_collapse_edge'), ['edge', 'objectId'])
  // 阶段 4：SDF 客户端树。
  assert.deepEqual(requiredOf('cad.sdf_get_state'), [])
  assert.deepEqual(requiredOf('cad.sdf_create_primitive'), ['kind'])
  assert.deepEqual(requiredOf('cad.sdf_combine'), ['idA', 'idB', 'op'])
  assert.deepEqual(requiredOf('cad.sdf_transform'), ['id', 'op'])
  assert.deepEqual(requiredOf('cad.sdf_set_resolution'), ['resolution'])
  assert.deepEqual(requiredOf('cad.sdf_set_bounds'), ['max', 'min'])
  assert.deepEqual(requiredOf('cad.sdf_select'), ['id'])
  assert.deepEqual(requiredOf('cad.sdf_delete'), ['id'])
  assert.deepEqual(requiredOf('cad.sdf_preview'), [])
  assert.deepEqual(requiredOf('cad.sdf_to_mesh'), [])
  // 平面参数是嵌套对象：origin/normal 都必须 required（空平面不得生成提案）。
  const splitPlane = byName.get('cad.mesh_split').parameters.plane
  assert.equal(splitPlane.type, 'object')
  assert.equal(splitPlane.properties.origin.required, true)
  assert.equal(splitPlane.properties.normal.required, true)
  assert.deepEqual(splitPlane.properties.origin.items, { type: 'number' })
  // 形状：坐标是 number 数组，不是手写 JSON Schema 的 minItems/maxItems。
  const point = byName.get('cad.create_point').parameters.point
  assert.equal(point.type, 'array')
  assert.deepEqual(point.items, { type: 'number' })
  // 阶段 1 的坐标参数沿用同一套 vec3 形状；点/坐标二选一靠 acceptsId（union 不支持）。
  assert.deepEqual(byName.get('cad.create_arc').parameters.start.items, { type: 'number' })
  assert.equal(byName.get('cad.create_arc').parameters.start.acceptsId, true)
  assert.equal(byName.get('cad.create_ellipse').parameters.center.acceptsId, true)
  assert.deepEqual(byName.get('cad.move_objects').parameters.delta.items, { type: 'number' })
  const patch = byName.get('cad.update_layer').parameters.patch
  assert.equal(patch.type, 'object')
  assert.deepEqual(Object.keys(patch.properties).sort(), ['color', 'locked', 'name', 'visible'])
  // 阶段 2：嵌套点引用（sections/boundaries）用数组套数组声明；bodyId 允许数字
  // （ParamShape 没有 union，校验器用 acceptsNumber 放行内核的数字 body id）。
  // v4：sections/boundaries 的每一项可以是曲线 id（acceptsId）或旧点 id 数组。
  assert.deepEqual(byName.get('cad.create_loft_surface').parameters.sections.items, {
    type: 'array',
    items: { type: 'string' },
    acceptsId: true,
  })
  assert.deepEqual(byName.get('cad.create_patch_surface').parameters.boundaries.items, {
    type: 'array',
    items: { type: 'string' },
    acceptsId: true,
  })
  assert.equal(byName.get('cad.fillet_body').parameters.bodyId.acceptsNumber, true)
  assert.equal(byName.get('cad.section_bodies').parameters.otherBodyId.acceptsNumber, true)
})

/* ───────────────────────── 读工具 ───────────────────────── */

test('get_state：返回 version/units/图层/计数/选中 id/历史', async () => {
  const document = makeDocument(
    [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', end: 'pt-1' },
    ],
    { point: 1, curve: 1 },
  )
  const session = createMockSession({ document })
  session.setSelection(['pt-1'])
  const { byName } = table({ session })

  const result = await call(byName, 'cad.get_state')
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.layers, [
    { id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 },
  ])
  assert.equal(result.value.version, 2)
  assert.equal(result.value.units, 'm')
  assert.equal(result.value.objectCount, 2)
  assert.deepEqual(result.value.byKind, { point: 1, 'nurbs-curve': 1 })
  assert.equal(result.value.currentLayerId, 'ly-1')
  assert.deepEqual(result.value.selectedIds, ['pt-1'])
  assert.equal(result.value.selectedId, 'pt-1')
  assert.equal(result.value.history.depth, 1)
})

test('list_objects：按 kind 过滤；未知 kind 给出可用类型', async () => {
  const document = makeDocument([
    { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
    { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [1, 0, 0] },
    { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', end: 'pt-2' },
  ])
  const { byName } = table({ session: createMockSession({ document }) })

  const all = await call(byName, 'cad.list_objects')
  assert.equal(all.ok, true)
  assert.equal(all.value.count, 3)
  assert.deepEqual(all.value.objects[0], { id: 'pt-1', kind: 'point', layerId: 'ly-1' })

  const points = await call(byName, 'cad.list_objects', { kind: 'point' })
  assert.equal(points.value.count, 2)
  assert.deepEqual(
    points.value.objects.map((object) => object.id),
    ['pt-1', 'pt-2'],
  )

  const bad = await call(byName, 'cad.list_objects', { kind: 'nope' })
  assert.equal(bad.ok, false)
  assert.match(bad.error, /不是已知对象类型/)
  assert.match(bad.error, /point/)
})

test('list_objects：空文档按已知 kind 过滤返回 count=0（不报“类型不存在”）', async () => {
  const { byName } = table({ session: createMockSession({ document: makeDocument() }) })
  const result = await call(byName, 'cad.list_objects', { kind: 'point' })
  assert.equal(result.ok, true)
  assert.equal(result.value.count, 0)
  assert.deepEqual(result.value.objects, [])
})

test('get_selection：优先用注入的 getSelection，其次读会话快照', async () => {
  const document = makeDocument([
    { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
    { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [1, 0, 0] },
  ])
  const session = createMockSession({ document })
  session.setSelection(['pt-2'])

  const injected = table({ session, getSelection: () => ['pt-1'] }).byName
  const injectedResult = await call(injected, 'cad.get_selection')
  assert.deepEqual(injectedResult.value.ids, ['pt-1'])
  assert.deepEqual(injectedResult.value.objects.map((object) => object.id), ['pt-1'])

  const fallback = table({ session }).byName
  const fallbackResult = await call(fallback, 'cad.get_selection')
  assert.deepEqual(fallbackResult.value.ids, ['pt-2'])
  assert.equal(fallbackResult.value.count, 1)
})

test('未加载文档：读工具给可操作错误，不伪造空文档', async () => {
  const session = createMockSession({ loaded: false })
  const { byName } = table({ session })
  const state = await call(byName, 'cad.get_state')
  assert.equal(state.ok, false)
  assert.match(state.error, /几何文档尚未加载/)
  const created = await call(byName, 'cad.create_point', { point: [0, 0, 0] })
  assert.equal(created.ok, false)
  assert.match(created.error, /几何文档尚未加载/)
})

/* ───────────────────────── 创建工具 ───────────────────────── */

test('create_point：一次 createBatch，返回新 id 摘要（不带整份文档）', async () => {
  const session = createMockSession()
  const { byName } = table({ session })
  const result = await call(byName, 'cad.create_point', { point: [1, 2, 3] })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls, [
    { method: 'createBatch', payloads: [{ kind: 'point', point: [1, 2, 3] }] },
  ])
  assert.deepEqual(result.value.ids, ['pt-1', 'pt-2', 'cv-1'])
  assert.equal(result.value.created, 3)
  assert.equal(result.value.history.depth, 1)
  assert.equal(Object.hasOwn(result.value, 'document'), false)
})

test('create_line（坐标）：直接以坐标建线，不创建端点 point', async () => {
  const session = createMockSession({ document: makeDocument() })
  const { byName } = table({ session })
  const result = await call(byName, 'cad.create_line', {
    start: [0, 0, 0],
    end: [3, 4, 0],
  })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls, [
    {
      method: 'create',
      payload: {
        kind: 'nurbs-curve',
        primitive: { kind: 'line', start: [0, 0, 0], end: [3, 4, 0] },
      },
    },
  ])
  assert.deepEqual(result.value.ids, ['cv-1'])
  assert.equal(result.value.created, 1)
})

test('create_line（点 id）：客户端把点 id 解析成坐标后只建线', async () => {
  const document = makeDocument(
    [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [1, 0, 0] },
    ],
    { point: 2 },
  )
  const session = createMockSession({ document })
  const { byName } = table({ session })
  const result = await call(byName, 'cad.create_line', { start: 'pt-1', end: 'pt-2' })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls, [
    {
      method: 'create',
      payload: {
        kind: 'nurbs-curve',
        primitive: { kind: 'line', start: [0, 0, 0], end: [1, 0, 0] },
      },
    },
  ])
  assert.deepEqual(result.value.ids, ['cv-1'])
})

test('create_circle：圆心坐标直接写进圆，normal 缺省 [0,0,1]', async () => {
  const session = createMockSession()
  const { byName } = table({ session })
  const result = await call(byName, 'cad.create_circle', {
    center: [10, 0, 0],
    radius: 2,
  })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls, [
    {
      method: 'create',
      payload: {
        kind: 'nurbs-curve',
        primitive: { kind: 'circle', center: [10, 0, 0], normal: [0, 0, 1], radius: 2 },
      },
    },
  ])
  assert.deepEqual(result.value.ids, ['cv-1'])
})

test('create_spline：拟合点坐标直接写进样条，不创建控制点', async () => {
  const session = createMockSession()
  const { byName } = table({ session })
  const result = await call(byName, 'cad.create_spline', {
    fitPoints: [
      [0, 0, 0],
      [1, 1, 0],
      [2, 0, 0],
    ],
    closed: true,
  })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls, [
    {
      method: 'create',
      payload: {
        kind: 'nurbs-curve',
        primitive: {
          kind: 'spline',
          fitPoints: [
            [0, 0, 0],
            [1, 1, 0],
            [2, 0, 0],
          ],
          closed: true,
        },
      },
    },
  ])
})

test('create_extrude_surface：校验轮廓点引用后只建面', async () => {
  const document = makeDocument(
    [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [1, 0, 0] },
      { kind: 'point', id: 'pt-3', layerId: 'ly-1', point: [1, 1, 0] },
    ],
    { point: 3 },
  )
  const session = createMockSession({ document })
  const { byName } = table({ session })
  const result = await call(byName, 'cad.create_extrude_surface', {
    profile: ['pt-1', 'pt-2', 'pt-3'],
    vector: [0, 0, 4],
  })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls, [
    {
      method: 'create',
      payload: { kind: 'extrude-surface', profile: ['pt-1', 'pt-2', 'pt-3'], vector: [0, 0, 4] },
    },
  ])
  assert.deepEqual(result.value.ids, ['cv-1'])
})

/* ───────────────────────── 删除 / 脚本 ───────────────────────── */

test('delete_objects：impact=irreversible，一条 script 事务删除并通知', async () => {
  const document = makeDocument(
    [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [1, 0, 0] },
    ],
    { point: 2 },
  )
  const session = createMockSession({ document })
  const notifications = []
  const { byName } = table({
    session,
    notify: (message, kind) => notifications.push({ message, kind }),
  })
  assert.equal(byName.get('cad.delete_objects').impact, 'irreversible')
  const result = await call(byName, 'cad.delete_objects', { ids: ['pt-1', 'pt-2'] })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls, [
    { method: 'script', actions: [{ op: 'delete', ids: ['pt-1', 'pt-2'] }] },
  ])
  assert.deepEqual(result.value.deleted, ['pt-1', 'pt-2'])
  assert.equal(result.value.count, 2)
  assert.equal(notifications.length, 1)
  assert.match(notifications[0].message, /已删除 2 个几何对象/)
})

test('run_script：actions 原样交给 session.script（即 {actions} 请求体）', async () => {
  const session = createMockSession()
  const { byName } = table({ session })
  const actions = [
    { op: 'create', objects: normalizeLegacyObjects([{ kind: 'point', point: [5, 0, 0] }]) },
    { op: 'delete', ids: ['pt-1'] },
  ]
  const result = await call(byName, 'cad.run_script', { actions })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls, [{ method: 'script', actions }])
  assert.equal(result.value.results.length, 2)
  assert.equal(result.value.results[0].op, 'create')
  assert.equal(result.value.results[1].op, 'delete')
})

test('run_script：空 actions / 缺 op 在客户端就拒绝（零请求）', async () => {
  const session = createMockSession()
  const { byName } = table({ session })
  const empty = await call(byName, 'cad.run_script', { actions: [] })
  assert.equal(empty.ok, false)
  assert.match(empty.error, /至少需要/)
  const missing = await call(byName, 'cad.run_script', { actions: [{}] })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /actions\[0\]/)
  assert.equal(session.calls.length, 0)
})

/* ───────────────────────── 错误路径 ───────────────────────── */

test('参数错误：非法坐标 / 缺必填 → { ok:false, issues }', async () => {
  const session = createMockSession()
  const { byName } = table({ session })

  const missing = await call(byName, 'cad.create_point', {})
  assert.equal(missing.ok, false)
  assert.match(missing.error, /point/)
  assert.ok(Array.isArray(missing.issues))

  const badVec = await call(byName, 'cad.create_point', { point: [0, 0] })
  assert.equal(badVec.ok, false)
  assert.match(badVec.error, /三个数字/)

  const nan = await call(byName, 'cad.create_point', { point: [0, Number.NaN, 0] })
  assert.equal(nan.ok, false)
  assert.match(nan.error, /有限数字/)

  const badKind = await call(byName, 'cad.list_objects', { kind: 42 })
  assert.equal(badKind.ok, false)
  assert.equal(session.calls.length, 0)
})

test('语义错误：未知点 id / 非点引用 / 轮廓重复 / 零半径 → 可操作中文', async () => {
  const document = makeDocument(
    [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [1, 0, 0] },
      { kind: 'point', id: 'pt-3', layerId: 'ly-1', point: [1, 1, 0] },
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', end: 'pt-1' },
    ],
    { point: 3, curve: 1 },
  )
  const session = createMockSession({ document })
  const { byName } = table({ session })

  const unknown = await call(byName, 'cad.create_line', { start: 'pt-1', end: 'pt-99' })
  assert.equal(unknown.ok, false)
  assert.match(unknown.error, /pt-99/)
  assert.match(unknown.error, /不存在/)

  const notPoint = await call(byName, 'cad.create_line', { start: 'cv-1', end: 'pt-1' })
  assert.equal(notPoint.ok, false)
  assert.match(notPoint.error, /不是点对象/)

  const mixed = await call(byName, 'cad.create_line', { start: [0, 0, 0], end: 'pt-1' })
  assert.equal(mixed.ok, false)
  assert.match(mixed.error, /不能一端坐标一端 id/)

  const duplicate = await call(byName, 'cad.create_extrude_surface', {
    profile: ['pt-1', 'pt-1', 'pt-2'],
    vector: [0, 0, 1],
  })
  assert.equal(duplicate.ok, false)
  assert.match(duplicate.error, /重复/)

  const missingRef = await call(byName, 'cad.create_extrude_surface', {
    profile: ['pt-1', 'pt-2', 'pt-99'],
    vector: [0, 0, 1],
  })
  assert.equal(missingRef.ok, false)
  assert.match(missingRef.error, /不存在/)

  const zeroRadius = await call(byName, 'cad.create_circle', {
    center: [0, 0, 0],
    radius: 0,
  })
  assert.equal(zeroRadius.ok, false)
  assert.match(zeroRadius.error, /大于 0/)

  const zeroVector = await call(byName, 'cad.create_extrude_surface', {
    profile: ['pt-1', 'pt-2', 'pt-3'],
    vector: [0, 0, 0],
  })
  assert.equal(zeroVector.ok, false)
  assert.match(zeroVector.error, /零向量/)

  assert.equal(session.calls.length, 0)
})

test('layerId：只能点名当前图层；不存在/非当前层给可操作错误', async () => {
  const document = makeDocument()
  document.layers.push({ id: 'ly-2', name: '辅助层', visible: true, locked: false, order: 1 })
  const session = createMockSession({ document })
  const { byName } = table({ session })

  const current = await call(byName, 'cad.create_point', {
    point: [0, 0, 0],
    layerId: 'ly-1',
  })
  assert.equal(current.ok, true)

  const missing = await call(byName, 'cad.create_point', {
    point: [0, 0, 0],
    layerId: 'ly-9',
  })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /不存在/)
  assert.match(missing.error, /ly-1/)

  const other = await call(byName, 'cad.create_point', {
    point: [0, 0, 0],
    layerId: 'ly-2',
  })
  assert.equal(other.ok, false)
  assert.match(other.error, /当前图层（ly-1）/)
})

test('服务端失败：原文透传（不包装成“操作失败”）', async () => {
  const session = createMockSession()
  session.create = async (payload) => {
    session.calls.push({ method: 'create', payload })
    return { ok: false, code: 'geo-invalid-document', message: '线端点重合，不能创建直线。' }
  }
  const { byName } = table({ session })
  const result = await call(byName, 'cad.create_line', { start: [1, 1, 1], end: [1, 1, 1] })
  assert.equal(result.ok, false)
  assert.equal(result.error, '线端点重合，不能创建直线。')
})

/* ─────────────────── 阶段 1：曲线编辑 / 变换 / 图层（P194） ─────────────────── */

/** 点位对象（测试底稿）。 */
function pt(id, point, layerId = 'ly-1') {
  return { kind: 'point', id, layerId, point }
}

/** 圆（引用圆心点）；内核可建曲线，用于偏移/修剪/求交测试。 */
function circle(id, center, radius = 2, layerId = 'ly-1') {
  return { kind: 'circle', id, layerId, center, normal: [0, 0, 1], radius }
}

/** 假曲线内核会话：记录调用，按用例返回投影/交点。 */
function createMockCurveSession({
  projection,
  intersections,
  selfIntersections,
  selfWarnings = [],
  failWith,
} = {}) {
  const calls = []
  return {
    calls,
    async projectPointToCurve(curveId, point) {
      calls.push({ method: 'projectPointToCurve', curveId, point })
      if (failWith !== undefined) return failWith
      return { ok: true, projection }
    },
    async intersectObjects(idA, idB) {
      calls.push({ method: 'intersectObjects', idA, idB })
      if (failWith !== undefined) return failWith
      return { ok: true, intersections: intersections ?? [] }
    },
    async selfIntersectObject(curveId, tolerance) {
      calls.push({ method: 'selfIntersectObject', curveId, tolerance })
      if (failWith !== undefined) return failWith
      return {
        ok: true,
        curveId,
        points: selfIntersections ?? [],
        warnings: selfWarnings,
      }
    },
  }
}

test('create_arc（坐标）：三点坐标直接写进弧，不创建点', async () => {
  const session = createMockSession({
    createBatchIds: ['pt-1', 'pt-2', 'pt-3', 'cv-1'],
  })
  const { byName } = table({ session })
  const result = await call(byName, 'cad.create_arc', {
    start: [0, 0, 0],
    through: [1, 1, 0],
    end: [2, 0, 0],
  })
  assert.equal(result.ok, true)
  assert.equal(session.calls.length, 1)
  assert.equal(session.calls[0].method, 'create')
  const arcPayload = session.calls[0].payload
  assert.equal(arcPayload.kind, 'nurbs-curve')
  assert.equal(arcPayload.primitive.kind, 'arc')
  assert.equal(arcPayload.primitive.radius, 1)
  assert.deepEqual(arcPayload.primitive.center, [1, 0, 0])
  assert.deepEqual(result.value.ids, ['cv-1'])
})

test('create_arc（点 id）：只建弧；混合坐标/id 直接拒绝', async () => {
  const document = makeDocument(
    [pt('pt-1', [0, 0, 0]), pt('pt-2', [1, 1, 0]), pt('pt-3', [2, 0, 0])],
    { point: 3 },
  )
  const session = createMockSession({ document, createId: 'cv-1' })
  const { byName } = table({ session })
  const result = await call(byName, 'cad.create_arc', {
    start: 'pt-1',
    through: 'pt-2',
    end: 'pt-3',
  })
  assert.equal(result.ok, true)
  assert.equal(session.calls.length, 1)
  const arcPayload = session.calls[0].payload
  assert.equal(arcPayload.kind, 'nurbs-curve')
  assert.equal(arcPayload.primitive.kind, 'arc')
  assert.deepEqual(arcPayload.primitive.center, [1, 0, 0])

  const mixed = await call(byName, 'cad.create_arc', {
    start: [0, 0, 0],
    through: 'pt-2',
    end: 'pt-3',
  })
  assert.equal(mixed.ok, false)
  assert.match(mixed.error, /不能混用/)

  const missing = await call(byName, 'cad.create_arc', {
    start: 'pt-1',
    through: 'pt-2',
    end: 'pt-9',
  })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /pt-9/)
})

test('create_ellipse（坐标）：中心坐标直接写进椭圆；rotation 度 → 弧度', async () => {
  const session = createMockSession({ createBatchIds: ['pt-1', 'cv-1'] })
  const { byName } = table({ session })
  const result = await call(byName, 'cad.create_ellipse', {
    center: [5, 0, 0],
    majorRadius: 3,
    minorRadius: 1,
    rotation: 90,
  })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls, [
    {
      method: 'create',
      payload: {
        kind: 'nurbs-curve',
        primitive: {
          kind: 'ellipse',
          center: [5, 0, 0],
          normal: [0, 0, 1],
          majorRadius: 3,
          minorRadius: 1,
          rotation: Math.PI / 2,
        },
      },
    },
  ])
})

test('create_ellipse（点 id）：只建椭圆；长短轴写反/零法向/负半径先拒绝', async () => {
  const document = makeDocument([pt('pt-9', [0, 0, 0])], { point: 1 })
  const session = createMockSession({ document, createId: 'cv-1' })
  const { byName } = table({ session })
  const result = await call(byName, 'cad.create_ellipse', {
    center: 'pt-9',
    normal: [0, 0, 1],
    majorRadius: 2,
    minorRadius: 2,
  })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls, [
    {
      method: 'create',
      payload: {
        kind: 'nurbs-curve',
        primitive: {
          kind: 'ellipse',
          center: [0, 0, 0],
          normal: [0, 0, 1],
          majorRadius: 2,
          minorRadius: 2,
          rotation: 0,
        },
      },
    },
  ])

  const swapped = await call(byName, 'cad.create_ellipse', {
    center: 'pt-9',
    majorRadius: 1,
    minorRadius: 2,
  })
  assert.equal(swapped.ok, false)
  assert.match(swapped.error, /长短轴写反/)

  const zeroNormal = await call(byName, 'cad.create_ellipse', {
    center: 'pt-9',
    normal: [0, 0, 0],
    majorRadius: 2,
    minorRadius: 1,
  })
  assert.equal(zeroNormal.ok, false)
  assert.match(zeroNormal.error, /零向量/)

  const badRadius = await call(byName, 'cad.create_ellipse', {
    center: 'pt-9',
    majorRadius: 0,
    minorRadius: 1,
  })
  assert.equal(badRadius.ok, false)
  assert.match(badRadius.error, /大于 0/)
  assert.equal(session.calls.length, 1)
})

test('offset_curve：圆 → 一条 offset-curve；零距离/样条拒绝（零请求）', async () => {
  const document = makeDocument([pt('pt-c', [0, 0, 0]), circle('cv-1', 'pt-c')], {
    point: 1,
    curve: 1,
  })
  const session = createMockSession({ document, createId: 'cv-2' })
  const { byName } = table({ session })
  const result = await call(byName, 'cad.offset_curve', { id: 'cv-1', distance: 0.5 })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls, [
    {
      method: 'create',
      payload: { kind: 'offset-curve', source: 'cv-1', distance: 0.5 },
    },
  ])
  assert.deepEqual(result.value.ids, ['cv-2'])

  const zero = await call(byName, 'cad.offset_curve', { id: 'cv-1', distance: 0 })
  assert.equal(zero.ok, false)
  assert.match(zero.error, /非零/)

  const splineDocument = makeDocument(
    [
      pt('pt-a', [0, 0, 0]),
      pt('pt-b', [1, 0, 0]),
      { kind: 'spline', id: 'cv-2', layerId: 'ly-1', fitPoints: ['pt-a', 'pt-b'], closed: false },
    ],
    { point: 2, curve: 1 },
  )
  const splineSession = createMockSession({ document: splineDocument })
  const splineTools = table({ session: splineSession }).byName
  const spline = await call(splineTools, 'cad.offset_curve', { id: 'cv-2', distance: 0.5 })
  assert.equal(spline.ok, false)
  assert.match(spline.error, /spline|样条/)
  assert.equal(splineSession.calls.length, 0)
})

test('trim_curve：归一化区间建 trimmed-curve；区间非法先拒绝', async () => {
  const document = makeDocument([pt('pt-c', [0, 0, 0]), circle('cv-1', 'pt-c')], {
    point: 1,
    curve: 1,
  })
  const session = createMockSession({ document, createId: 'cv-2' })
  const { byName } = table({ session })
  const result = await call(byName, 'cad.trim_curve', { id: 'cv-1', start: 0.25, end: 0.75 })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls, [
    {
      method: 'create',
      payload: { kind: 'trimmed-curve', source: 'cv-1', start: 0.25, end: 0.75 },
    },
  ])
  assert.deepEqual(result.value.interval, [0.25, 0.75])

  const reversed = await call(byName, 'cad.trim_curve', { id: 'cv-1', start: 0.8, end: 0.2 })
  assert.equal(reversed.ok, false)
  assert.match(reversed.error, /end 必须大于 start/)

  const outOfRange = await call(byName, 'cad.trim_curve', { id: 'cv-1', start: 0, end: 1.2 })
  assert.equal(outOfRange.ok, false)
  assert.match(outOfRange.error, /0\.\.1/)
  assert.equal(session.calls.length, 1)
})

test('split_curve：乱序分割点 → 升序 3 段，一条批量 undo', async () => {
  const document = makeDocument([pt('pt-c', [0, 0, 0]), circle('cv-1', 'pt-c')], {
    point: 1,
    curve: 1,
  })
  const session = createMockSession({
    document,
    createBatchIds: ['cv-2', 'cv-3', 'cv-4'],
  })
  const { byName } = table({ session })
  const result = await call(byName, 'cad.split_curve', {
    id: 'cv-1',
    parameters: [0.5, 0.25],
  })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls, [
    {
      method: 'createBatch',
      payloads: [
        { kind: 'trimmed-curve', source: 'cv-1', start: 0, end: 0.25 },
        { kind: 'trimmed-curve', source: 'cv-1', start: 0.25, end: 0.5 },
        { kind: 'trimmed-curve', source: 'cv-1', start: 0.5, end: 1 },
      ],
    },
  ])
  assert.deepEqual(result.value.ids, ['cv-2', 'cv-3', 'cv-4'])
  assert.equal(result.value.segments, 3)

  const invalid = await call(byName, 'cad.split_curve', { id: 'cv-1', parameters: [0] })
  assert.equal(invalid.ok, false)
  assert.match(invalid.error, /\(0,1\)/)

  const empty = await call(byName, 'cad.split_curve', { id: 'cv-1', parameters: [] })
  assert.equal(empty.ok, false)
  assert.match(empty.error, /至少需要 1 个内部分割点/)

  const tooFew = await call(byName, 'cad.split_curve', { id: 'cv-1', parameters: '0.5' })
  assert.equal(tooFew.ok, false)
  assert.match(tooFew.error, /应为数组/)
  assert.equal(session.calls.length, 1)
})

test('join_curves：先建 polyline 再删源线，同一脚本事务（一条 undo）', async () => {
  const document = makeDocument(
    [
      pt('pt-1', [0, 0, 0]),
      pt('pt-2', [1, 0, 0]),
      pt('pt-3', [2, 0, 0]),
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', end: 'pt-2' },
      { kind: 'line', id: 'cv-2', layerId: 'ly-1', start: 'pt-2', end: 'pt-3' },
    ],
    { point: 3, curve: 2 },
  )
  const session = createMockSession({ document })
  const { byName } = table({ session })
  const result = await call(byName, 'cad.join_curves', { ids: ['cv-1', 'cv-2'] })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls, [
    {
      method: 'script',
      actions: [
        {
          op: 'create',
          objects: [
            {
              kind: 'nurbs-curve',
              primitive: {
                kind: 'polyline',
                vertices: [
                  [0, 0, 0],
                  [1, 0, 0],
                  [2, 0, 0],
                ],
                closed: false,
              },
            },
          ],
        },
        { op: 'delete', ids: ['cv-1', 'cv-2'] },
      ],
    },
  ])
  assert.equal(result.value.id, 'cv-9')
  assert.deepEqual(result.value.ids, ['cv-9'])
  assert.deepEqual(result.value.sourceIds, ['cv-1', 'cv-2'])
  assert.equal(result.value.closed, false)

  const tooFew = await call(byName, 'cad.join_curves', { ids: ['cv-1'] })
  assert.equal(tooFew.ok, false)
  assert.match(tooFew.error, /至少需要 2 条/)

  const circleDocument = makeDocument(
    [pt('pt-c', [0, 0, 0]), circle('cv-1', 'pt-c'), circle('cv-2', 'pt-c')],
    { point: 1, curve: 2 },
  )
  const circleSession = createMockSession({ document: circleDocument })
  const circleTools = table({ session: circleSession }).byName
  const circleResult = await call(circleTools, 'cad.join_curves', {
    ids: ['cv-1', 'cv-2'],
  })
  assert.equal(circleResult.ok, false)
  assert.match(circleResult.error, /连接只支持直线\/多段线/)
  assert.equal(circleSession.calls.length, 0)
})

test('join_curves：v4 坐标直线直接连接（不要求点引用）', async () => {
  // P231/v4 起 line/polyline 自带坐标；join 必须走同一套坐标排链，
  // 否则 UI「连接」在真实文档上会报“缺少起点/终点引用”而拒绝。
  const coordinateDocument = {
    ...makeDocument(
      [
        { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 0], end: [5, 0, 0] },
        { kind: 'line', id: 'cv-2', layerId: 'ly-1', start: [5, 0, 0], end: [5, 5, 0] },
      ],
      { curve: 2 },
    ),
    version: 4,
  }
  const session = createMockSession({ document: coordinateDocument })
  const { byName } = table({ session })
  const result = await call(byName, 'cad.join_curves', { ids: ['cv-1', 'cv-2'] })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls, [
    {
      method: 'script',
      actions: [
        {
          op: 'create',
          objects: [
            {
              kind: 'nurbs-curve',
              primitive: {
                kind: 'polyline',
                vertices: [
                  [0, 0, 0],
                  [5, 0, 0],
                  [5, 5, 0],
                ],
                closed: false,
              },
            },
          ],
        },
        { op: 'delete', ids: ['cv-1', 'cv-2'] },
      ],
    },
  ])
  assert.equal(result.value.pointCount, 3)
  assert.equal(result.value.closed, false)
  assert.equal(result.value.id, 'cv-9')
})

test('project_point：内核最近点 → 新建点；与已有点重合不新增', async () => {
  const document = makeDocument(
    [pt('pt-1', [23, 0, 0]), pt('pt-c', [20, 0, 0]), circle('cv-1', 'pt-c')],
    { point: 2, curve: 1 },
  )
  const curveSession = createMockCurveSession({
    projection: { point: [22, 0, 0], distance: 1, parameter: 0.5 },
  })
  const session = createMockSession({ document, createId: 'pt-9' })
  const { byName } = table({ session, curveSession })
  const result = await call(byName, 'cad.project_point', {
    pointId: 'pt-1',
    curveId: 'cv-1',
  })
  assert.equal(result.ok, true)
  assert.deepEqual(curveSession.calls, [
    { method: 'projectPointToCurve', curveId: 'cv-1', point: [23, 0, 0] },
  ])
  assert.deepEqual(session.calls, [
    { method: 'create', payload: { kind: 'point', point: [22, 0, 0] } },
  ])
  assert.equal(result.value.id, 'pt-9')
  assert.equal(result.value.reused, false)
  assert.equal(result.value.distance, 1)
  assert.equal(result.value.parameter, 0.5)

  // 已有一个点就在投影位置上：不新增（<1e-6 判重），返回已有点 id。
  const withExisting = makeDocument(
    [
      pt('pt-1', [23, 0, 0]),
      pt('pt-c', [20, 0, 0]),
      pt('pt-9', [22, 0, 0]),
      circle('cv-1', 'pt-c'),
    ],
    { point: 3, curve: 1 },
  )
  const existingSession = createMockSession({ document: withExisting })
  const existingTools = table({ session: existingSession, curveSession }).byName
  const reused = await call(existingTools, 'cad.project_point', {
    pointId: 'pt-1',
    curveId: 'cv-1',
  })
  assert.equal(reused.ok, true)
  assert.equal(reused.value.id, 'pt-9')
  assert.equal(reused.value.reused, true)
  assert.equal(existingSession.calls.length, 0)
})

test('project_point：内核会话缺失/点类型错/内核失败都如返回错误', async () => {
  const document = makeDocument(
    [pt('pt-1', [23, 0, 0]), pt('pt-c', [20, 0, 0]), circle('cv-1', 'pt-c')],
    { point: 2, curve: 1 },
  )
  const noKernel = table({ session: createMockSession({ document }) }).byName
  const missing = await call(noKernel, 'cad.project_point', {
    pointId: 'pt-1',
    curveId: 'cv-1',
  })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /曲线内核会话尚未就绪/)

  const failing = createMockCurveSession({
    failWith: { ok: false, code: 'solid-kernel-unavailable', message: '内核暂时不可用（503）。' },
  })
  const failingTools = table({ session: createMockSession({ document }), curveSession: failing })
    .byName
  const failure = await call(failingTools, 'cad.project_point', {
    pointId: 'pt-1',
    curveId: 'cv-1',
  })
  assert.equal(failure.ok, false)
  assert.equal(failure.error, '内核暂时不可用（503）。')

  const wrongPoint = await call(failingTools, 'cad.project_point', {
    pointId: 'cv-1',
    curveId: 'cv-1',
  })
  assert.equal(wrongPoint.ok, false)

  const same = await call(failingTools, 'cad.project_point', {
    pointId: 'pt-1',
    curveId: 'pt-1',
  })
  assert.equal(same.ok, false)
  assert.match(same.error, /不能是同一个对象/)
})

test('intersect_curves：交点批量建点并按 1e-6 去重；无交点不写文档', async () => {
  const document = makeDocument(
    [
      pt('pt-a', [0, 0, 0]),
      pt('pt-b', [1, 0, 0]),
      circle('cv-1', 'pt-a'),
      circle('cv-2', 'pt-b'),
    ],
    { point: 2, curve: 2 },
  )
  const curveSession = createMockCurveSession({
    intersections: [
      { point: [1, 0, 0] },
      { point: [0.9999999, 0, 0] },
      { point: [3, 0, 0] },
    ],
  })
  const session = createMockSession({
    document,
    createBatchIds: ['pt-10', 'pt-11'],
  })
  const { byName } = table({ session, curveSession })
  const result = await call(byName, 'cad.intersect_curves', {
    idA: 'cv-1',
    idB: 'cv-2',
  })
  assert.equal(result.ok, true)
  assert.deepEqual(curveSession.calls, [
    { method: 'intersectObjects', idA: 'cv-1', idB: 'cv-2' },
  ])
  assert.deepEqual(session.calls, [
    {
      method: 'createBatch',
      payloads: [
        { kind: 'point', point: [1, 0, 0] },
        { kind: 'point', point: [3, 0, 0] },
      ],
    },
  ])
  assert.deepEqual(result.value.ids, ['pt-10', 'pt-11'])

  const noIntersection = createMockCurveSession({ intersections: [] })
  const noSession = createMockSession({ document, createBatchIds: [] })
  const noTools = table({ session: noSession, curveSession: noIntersection }).byName
  const empty = await call(noTools, 'cad.intersect_curves', { idA: 'cv-1', idB: 'cv-2' })
  assert.equal(empty.ok, true)
  assert.equal(empty.value.count, 0)
  assert.equal(empty.value.created, 0)
  assert.equal(noSession.calls.length, 0)

  const same = await call(noTools, 'cad.intersect_curves', { idA: 'cv-1', idB: 'cv-1' })
  assert.equal(same.ok, false)
  assert.match(same.error, /不能对同一条曲线求交/)
})

test('self_intersect_curve：只读检测，返回 points/warnings，不写文档', async () => {
  const document = makeDocument(
    [pt('pt-1', [0, 0, 0]), circle('cv-1', 'pt-1')],
    { point: 1, curve: 1 },
  )
  const curveSession = createMockCurveSession({
    selfIntersections: [
      { point: [1, 1, 0], parameterA: 0.25, parameterB: 0.75, transverse: true },
    ],
    selfWarnings: ['相切自触：替身告警原文'],
  })
  const session = createMockSession({ document })
  const { byName } = table({ session, curveSession })
  const result = await call(byName, 'cad.self_intersect_curve', {
    id: 'cv-1',
    tolerance: 1e-9,
  })
  assert.equal(result.ok, true)
  assert.equal(result.value.count, 1)
  assert.deepEqual(result.value.points, [
    { point: [1, 1, 0], parameterA: 0.25, parameterB: 0.75, transverse: true },
  ])
  assert.deepEqual(result.value.warnings, ['相切自触：替身告警原文'])
  assert.deepEqual(curveSession.calls, [
    { method: 'selfIntersectObject', curveId: 'cv-1', tolerance: 1e-9 },
  ])
  // 只读：没有任何文档写调用。
  assert.equal(session.calls.length, 0)

  // 内核会话缺失 → 可操作错误；内核失败原样透传。
  const noKernel = table({ session }).byName
  const missing = await call(noKernel, 'cad.self_intersect_curve', { id: 'cv-1' })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /内核会话尚未就绪/)

  const failing = createMockCurveSession({ failWith: { ok: false, message: 'geom-sidecar: 自交检测失败' } })
  const failingTools = table({ session, curveSession: failing }).byName
  const failed = await call(failingTools, 'cad.self_intersect_curve', { id: 'cv-1' })
  assert.equal(failed.ok, false)
  assert.equal(failed.error, 'geom-sidecar: 自交检测失败')

  // 非曲线对象（点）在客户端先拒绝（零内核调用）。
  const pointDocument = makeDocument([pt('cv-1', [0, 0, 0])], { point: 1 })
  const rejected = await call(
    table({ session: createMockSession({ document: pointDocument }), curveSession }).byName,
    'cad.self_intersect_curve',
    { id: 'cv-1' },
  )
  assert.equal(rejected.ok, false)
  assert.match(rejected.error, /不能做自交检测/)
  assert.equal(curveSession.calls.length, 1)
})

test('move_objects：点引用一起移动，一条批量 update', async () => {
  const document = makeDocument(
    [
      pt('pt-1', [0, 0, 0]),
      pt('pt-2', [2, 0, 0]),
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', end: 'pt-2' },
    ],
    { point: 2, curve: 1 },
  )
  const session = createMockSession({ document })
  const { byName } = table({ session })
  const result = await call(byName, 'cad.move_objects', {
    ids: ['cv-1'],
    delta: [0, 1, 0],
  })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls, [
    {
      method: 'updateBatch',
      patches: [
        {
          id: 'cv-1',
          patch: {
            controlPoints: [
              [0, 1, 0],
              [2, 1, 0],
            ],
          },
        },
      ],
    },
  ])
  assert.equal(result.value.count, 1)
  assert.deepEqual(result.value.pointIds, [])

  const badDelta = await call(byName, 'cad.move_objects', { ids: ['cv-1'], delta: [0, 1] })
  assert.equal(badDelta.ok, false)
  assert.match(badDelta.error, /三个数字/)
  assert.equal(session.calls.length, 1)
})

test('rotate_objects：绕世界 Z 轴（度），center 缺省包围盒中心', async () => {
  const document = makeDocument(
    [
      pt('pt-1', [0, 0, 0]),
      pt('pt-2', [2, 0, 0]),
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', end: 'pt-2' },
    ],
    { point: 2, curve: 1 },
  )
  const session = createMockSession({ document })
  const { byName } = table({ session })
  const result = await call(byName, 'cad.rotate_objects', {
    ids: ['cv-1'],
    angle: 90,
    center: [0, 0, 0],
  })
  assert.equal(result.ok, true)
  // 旋转的正弦/余弦会把 0 算成 -0：序列化后按 0 比较（与文档落盘口径一致）。
  const plain = (value) => JSON.parse(JSON.stringify(value))
  assert.deepEqual(plain(session.calls[0].patches), [
    {
      id: 'cv-1',
      patch: {
        controlPoints: [
          [0, 0, 0],
          [0, 2, 0],
        ],
      },
    },
  ])

  // 不传 center：以包围盒中心 (1,0,0) 旋转 180°，两端点互换。
  const auto = await call(byName, 'cad.rotate_objects', { ids: ['cv-1'], angle: 180 })
  assert.equal(auto.ok, true)
  assert.deepEqual(plain(session.calls[1].patches), [
    {
      id: 'cv-1',
      patch: {
        controlPoints: [
          [2, 0, 0],
          [0, 0, 0],
        ],
      },
    },
  ])
})

test('scale_objects：以包围盒中心或显式 center 等比缩放', async () => {
  const document = makeDocument(
    [pt('pt-1', [0, 0, 0]), pt('pt-2', [2, 0, 0])],
    { point: 2 },
  )
  const session = createMockSession({ document })
  const { byName } = table({ session })
  const result = await call(byName, 'cad.scale_objects', {
    ids: ['pt-2'],
    scale: 2,
    center: [0, 0, 0],
  })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls[0].patches, [
    { id: 'pt-2', patch: { point: [4, 0, 0] } },
  ])

  const auto = await call(byName, 'cad.scale_objects', { ids: ['pt-1', 'pt-2'], scale: 0.5 })
  assert.equal(auto.ok, true)
  // 包围盒中心 (1,0,0)：两点各向中心收一半。
  assert.deepEqual(session.calls[1].patches, [
    { id: 'pt-1', patch: { point: [0.5, 0, 0] } },
    { id: 'pt-2', patch: { point: [1.5, 0, 0] } },
  ])

  const badScale = await call(byName, 'cad.scale_objects', { ids: ['pt-1'], scale: 0 })
  assert.equal(badScale.ok, false)
  assert.match(badScale.error, /大于 0/)
})

test('copy_objects：点 + 副本一条批量创建；id 对不上时撤销并报错', async () => {
  const document = makeDocument(
    [
      pt('pt-1', [0, 0, 0]),
      pt('pt-2', [1, 0, 0]),
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', end: 'pt-2' },
    ],
    { point: 2, curve: 1 },
  )
  const session = createMockSession({
    document,
    createBatchIds: ['cv-2'],
  })
  const { byName } = table({ session })
  const result = await call(byName, 'cad.copy_objects', { ids: ['cv-1'], delta: [0, 1, 0] })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls[0].payloads, [
    {
      kind: 'nurbs-curve',
      degree: 1,
      controlPoints: [
        [0, 1, 0],
        [1, 1, 0],
      ],
      knots: [0, 1],
      multiplicities: [2, 2],
      periodic: false,
    },
  ])
  assert.deepEqual(result.value.ids, ['cv-2'])
  assert.equal(result.value.payloadCount, 1)

  const mismatchSession = createMockSession({
    document,
    createBatchIds: ['cv-9'],
  })
  const mismatchTools = table({ session: mismatchSession }).byName
  const mismatch = await call(mismatchTools, 'cad.copy_objects', {
    ids: ['cv-1'],
    delta: [0, 1, 0],
  })
  assert.equal(mismatch.ok, false)
  assert.match(mismatch.error, /已撤销本次复制/)
  assert.deepEqual(mismatchSession.calls.at(-1), { method: 'undo' })
})

test('list_layers：图层行带对象数/当前层标记', async () => {
  const document = makeDocument(
    [pt('pt-1', [0, 0, 0]), pt('pt-2', [1, 0, 0], 'ly-2')],
    { point: 2 },
  )
  document.layers.push({
    id: 'ly-2',
    name: '辅助层',
    visible: false,
    locked: true,
    order: 1,
  })
  const { byName } = table({ session: createMockSession({ document }) })
  const result = await call(byName, 'cad.list_layers')
  assert.equal(result.ok, true)
  assert.equal(result.value.count, 2)
  assert.equal(result.value.currentLayerId, 'ly-1')
  assert.deepEqual(result.value.layers[0], {
    id: 'ly-1',
    name: '默认图层',
    visible: true,
    locked: false,
    order: 0,
    count: 1,
    current: true,
  })
  assert.deepEqual(result.value.layers[1], {
    id: 'ly-2',
    name: '辅助层',
    visible: false,
    locked: true,
    order: 1,
    count: 1,
    current: false,
  })
})

test('create_layer / update_layer / set_current_layer：参数原样交给会话', async () => {
  const session = createMockSession()
  const { byName } = table({ session })

  const created = await call(byName, 'cad.create_layer', {
    name: '辅助层',
    color: '#ff8800',
    visible: false,
    locked: true,
  })
  assert.equal(created.ok, true)
  assert.deepEqual(session.calls[0], {
    method: 'createLayer',
    input: { name: '辅助层', color: '#ff8800', visible: false, locked: true },
  })
  assert.equal(created.value.id, 'ly-2')

  const updated = await call(byName, 'cad.update_layer', {
    id: 'ly-1',
    patch: { name: '结构层', visible: true },
  })
  assert.equal(updated.ok, true)
  assert.deepEqual(session.calls[1], {
    method: 'updateLayer',
    id: 'ly-1',
    patch: { name: '结构层', visible: true },
  })

  const current = await call(byName, 'cad.set_current_layer', { id: 'ly-2' })
  assert.equal(current.ok, true)
  assert.deepEqual(session.calls[2], { method: 'setCurrentLayer', id: 'ly-2' })
})

test('update_layer：空 patch / 未知字段客户端先拒绝（零请求）', async () => {
  const session = createMockSession()
  const { byName } = table({ session })
  const empty = await call(byName, 'cad.update_layer', { id: 'ly-1', patch: {} })
  assert.equal(empty.ok, false)
  assert.match(empty.error, /至少要改一个字段/)

  const unknown = await call(byName, 'cad.update_layer', {
    id: 'ly-1',
    patch: { order: 2 },
  })
  assert.equal(unknown.ok, false)
  assert.match(unknown.error, /不接受字段 order/)

  const shape = await call(byName, 'cad.update_layer', { id: 'ly-1', patch: 'nope' })
  assert.equal(shape.ok, false)
  assert.equal(session.calls.length, 0)
})

test('assign_layer：批量改归属一次提交；空 ids 拒绝', async () => {
  const session = createMockSession()
  const { byName } = table({ session })
  const result = await call(byName, 'cad.assign_layer', {
    ids: ['pt-1', 'pt-2'],
    layerId: 'ly-2',
  })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls, [
    { method: 'assignLayer', ids: ['pt-1', 'pt-2'], layerId: 'ly-2' },
  ])
  assert.deepEqual(result.value.ids, ['pt-1', 'pt-2'])
  assert.equal(result.value.count, 2)

  const empty = await call(byName, 'cad.assign_layer', { ids: [], layerId: 'ly-2' })
  assert.equal(empty.ok, false)
  assert.match(empty.error, /非空/)
})

test('delete_layer：可撤销；当前层/最后层/在用层错误原文透传', async () => {
  const session = createMockSession()
  const { byName } = table({ session })
  const result = await call(byName, 'cad.delete_layer', { id: 'ly-2', moveTo: 'ly-1' })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls, [
    { method: 'deleteLayer', id: 'ly-2', options: { moveTo: 'ly-1' } },
  ])
  assert.equal(result.value.deleted, 'ly-2')

  const inUse = createMockSession({
    deleteLayerResult: {
      ok: false,
      code: 'geo-layer-in-use',
      message: '图层 ly-2 上还有 2 个对象，不能删除；请先指定迁移目标图层。',
    },
  })
  const inUseTools = table({ session: inUse }).byName
  const rejected = await call(inUseTools, 'cad.delete_layer', { id: 'ly-2' })
  assert.equal(rejected.ok, false)
  assert.equal(
    rejected.error,
    '图层 ly-2 上还有 2 个对象，不能删除；请先指定迁移目标图层。',
  )

  const emptyLayer = await call(byName, 'cad.delete_layer', { id: 'ly-2' })
  assert.equal(emptyLayer.ok, true)
  assert.deepEqual(session.calls.at(-1), {
    method: 'deleteLayer',
    id: 'ly-2',
    options: {},
  })
})

test('select_objects：只改选择；隐藏/锁定/不存在的 id 列入 ignored', async () => {
  const document = makeDocument([pt('pt-1', [0, 0, 0]), pt('pt-2', [1, 0, 0], 'ly-2'), pt('pt-3', [2, 0, 0], 'ly-3')], {
    point: 3,
  })
  document.layers.push(
    { id: 'ly-2', name: '隐藏层', visible: false, locked: false, order: 1 },
    { id: 'ly-3', name: '锁定层', visible: true, locked: true, order: 2 },
  )
  const session = createMockSession({ document })
  const { byName } = table({ session })
  const result = await call(byName, 'cad.select_objects', {
    ids: ['pt-1', 'pt-2', 'pt-3', 'pt-9'],
  })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls, [{ method: 'selectMany', ids: ['pt-1'] }])
  assert.deepEqual(result.value.ids, ['pt-1'])
  assert.equal(result.value.selectedId, 'pt-1')
  assert.deepEqual(result.value.ignored, [
    { id: 'pt-2', reason: '对象已隐藏' },
    { id: 'pt-3', reason: '对象在锁定图层上' },
    { id: 'pt-9', reason: '对象不存在' },
  ])

  const none = await call(byName, 'cad.select_objects', { ids: ['pt-9'] })
  assert.equal(none.ok, false)
  assert.match(none.error, /没有可被选中的对象/)
  assert.match(none.error, /pt-9/)
  assert.equal(session.calls.length, 1)
})

/* ───────────────────── 阶段 2：曲面 / B-rep（P202） ───────────────────── */

/** 假曲面会话：记录 ensure 调用，按 surfaceId 映射模拟内核 id。 */
function createMockSurfaceSession({ failFor = {} } = {}) {
  const calls = []
  return {
    calls,
    async ensure(objectId, document) {
      calls.push({ method: 'ensure', objectId, document })
      if (failFor[objectId] !== undefined) return failFor[objectId]
      const surfaceId = `surface-${objectId.replace(/^sf-/, '')}`
      return { ok: true, objectId, surfaceId, area: null, faceCount: null, hasMesh: true }
    },
  }
}

/** 假 B-rep 会话：记录 apply/sew/trim/tessellate，按 kind 返回最小结果。 */
function createMockBrepSession({
  applyResults = {},
  failApply = {},
  sewResult,
  trimResult,
  tessellateFailure,
} = {}) {
  const calls = []
  let counter = 0
  const next = (kind) => {
    counter += 1
    const brepId = `brep-${counter}`
    return {
      ok: true,
      brepId,
      result: {
        brepId,
        kind,
        area: 6,
        volume: 0.975587,
        bounds: { min: [0, 0, 0], max: [1, 1, 1] },
        faceCount: 26,
        valid: true,
        ...(applyResults[kind] ?? {}),
      },
      record: {},
    }
  }
  return {
    calls,
    async apply(op) {
      calls.push({ method: 'apply', op })
      if (failApply[op.kind] !== undefined) return failApply[op.kind]
      return next(op.kind)
    },
    async sew(surfaceIds, tolerance) {
      calls.push({ method: 'sew', surfaceIds, tolerance })
      return sewResult ?? next('sew')
    },
    async trim(surfaceId, plane) {
      calls.push({ method: 'trim', surfaceId, plane })
      return trimResult ?? next('trim')
    },
    async tessellate(brepId) {
      calls.push({ method: 'tessellate', brepId })
      if (tessellateFailure !== undefined) return tessellateFailure
      return { ok: true, brepId, mesh: {}, triangleCount: 12, edgeCount: 0 }
    },
  }
}

/** 就绪的实体会话快照（B-rep 工具注入的 getBodies 返回值）。 */
function readySolidState(overrides = {}) {
  return {
    kernel: {
      ready: true,
      message: '',
      code: '',
      version: 'occt',
      heapBytes: null,
      bodyCount: 2,
      bodyIds: ['body-1', 'body-2'],
      bodies: [],
    },
    bodies: [
      { bodyId: 'body-1', mass: 1000, faceCount: 6, triangleCount: 12 },
      { bodyId: 'body-2', mass: 1000, faceCount: 6, triangleCount: 12 },
    ],
    busy: false,
    lastError: null,
    selectedBodyIds: [],
    selectedBodyId: null,
    selectedFaceIds: [],
    ...overrides,
  }
}

test('create_planar_surface：一条批量建 3 点 + 面；退化三点零请求拒绝', async () => {
  const session = createMockSession({
    createBatchIds: ['pt-1', 'pt-2', 'pt-3', 'sf-1'],
  })
  const { byName } = table({ session })
  const result = await call(byName, 'cad.create_planar_surface', {
    origin: [0, 0, 0],
    u: [2, 0, 0],
    v: [0, 3, 0],
  })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls, [
    {
      method: 'createBatch',
      payloads: [
        { kind: 'point', point: [0, 0, 0] },
        { kind: 'point', point: [2, 0, 0] },
        { kind: 'point', point: [0, 3, 0] },
        { kind: 'planar-surface', origin: 'pt-1', u: 'pt-2', v: 'pt-3' },
      ],
    },
  ])
  assert.equal(result.value.surfaceId, 'sf-1')
  assert.equal(result.value.created, 4)
  assert.equal(result.value.createdPoints, 3)

  const degenerate = await call(byName, 'cad.create_planar_surface', {
    origin: [0, 0, 0],
    u: [1, 0, 0],
    v: [2, 0, 0],
  })
  assert.equal(degenerate.ok, false)
  assert.match(degenerate.error, /共线|长度不足/)
  assert.equal(session.calls.length, 1)
})

test('create_revolve_surface：轮廓/轴/角度校验；度转弧度后只建面', async () => {
  const document = makeDocument(
    [pt('pt-1', [0, 0, 0]), pt('pt-2', [4, 0, 0]), pt('pt-3', [4, 2, 0])],
    { point: 3 },
  )
  const session = createMockSession({ document, createId: 'sf-1' })
  const { byName } = table({ session })
  const result = await call(byName, 'cad.create_revolve_surface', {
    profile: ['pt-1', 'pt-2', 'pt-3'],
    axisOrigin: [0, 0, 0],
    axisDirection: [0, 0, 1],
    angleDeg: 180,
  })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls, [
    {
      method: 'create',
      payload: {
        kind: 'revolve-surface',
        profile: ['pt-1', 'pt-2', 'pt-3'],
        axisOrigin: [0, 0, 0],
        axisDirection: [0, 0, 1],
        angle: Math.PI,
      },
    },
  ])
  assert.equal(result.value.surfaceId, 'sf-1')

  const zeroAxis = await call(byName, 'cad.create_revolve_surface', {
    profile: ['pt-1', 'pt-2', 'pt-3'],
    axisOrigin: [0, 0, 0],
    axisDirection: [0, 0, 0],
    angleDeg: 180,
  })
  assert.equal(zeroAxis.ok, false)
  assert.match(zeroAxis.error, /零向量/)
  const badAngle = await call(byName, 'cad.create_revolve_surface', {
    profile: ['pt-1', 'pt-2', 'pt-3'],
    axisOrigin: [0, 0, 0],
    axisDirection: [0, 0, 1],
    angleDeg: 361,
  })
  assert.equal(badAngle.ok, false)
  assert.match(badAngle.error, /\(0, 360\]/)
  const missing = await call(byName, 'cad.create_revolve_surface', {
    profile: ['pt-1', 'pt-2', 'pt-9'],
    axisOrigin: [0, 0, 0],
    axisDirection: [0, 0, 1],
    angleDeg: 90,
  })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /pt-9 不存在/)
  assert.equal(session.calls.length, 1)
})

test('create_loft_surface：两截面复用 buildLoftPayload；多截面等点数/不复用点', async () => {
  const points = []
  for (let index = 1; index <= 12; index += 1) {
    points.push(pt(`pt-${index}`, [index, 0, 0]))
  }
  const document = makeDocument(points, { point: 12 })
  const session = createMockSession({ document, createId: 'sf-5' })
  const { byName } = table({ session })

  const two = await call(byName, 'cad.create_loft_surface', {
    sections: [
      ['pt-1', 'pt-2', 'pt-3', 'pt-4'],
      ['pt-5', 'pt-6', 'pt-7', 'pt-8'],
    ],
  })
  assert.equal(two.ok, true)
  assert.deepEqual(session.calls[0], {
    method: 'create',
    payload: {
      kind: 'loft-surface',
      sections: [
        ['pt-1', 'pt-2', 'pt-3', 'pt-4'],
        ['pt-5', 'pt-6', 'pt-7', 'pt-8'],
      ],
    },
  })

  const three = await call(byName, 'cad.create_loft_surface', {
    sections: [
      ['pt-1', 'pt-2', 'pt-3'],
      ['pt-4', 'pt-5', 'pt-6'],
      ['pt-7', 'pt-8', 'pt-9'],
    ],
  })
  assert.equal(three.ok, true)
  assert.deepEqual(session.calls[1].payload.sections.length, 3)

  const mismatch = await call(byName, 'cad.create_loft_surface', {
    sections: [
      ['pt-1', 'pt-2', 'pt-3'],
      ['pt-4', 'pt-5', 'pt-6'],
      ['pt-7', 'pt-8'],
    ],
  })
  assert.equal(mismatch.ok, false)
  assert.match(mismatch.error, /点数必须一致|至少需要 3 个点/)

  const reused = await call(byName, 'cad.create_loft_surface', {
    sections: [
      ['pt-1', 'pt-2', 'pt-3'],
      ['pt-3', 'pt-4', 'pt-5'],
    ],
  })
  assert.equal(reused.ok, false)
  assert.match(reused.error, /复用|重复/)
  assert.equal(session.calls.length, 2)
})

test('create_sweep_surface / create_patch_surface：复用命令层 builder 的请求体', async () => {
  const points = []
  for (let index = 1; index <= 15; index += 1) {
    points.push(pt(`pt-${index}`, [index, 0, 0]))
  }
  const document = makeDocument(points, { point: 15 })
  const session = createMockSession({ document, createId: 'sf-6' })
  const { byName } = table({ session })

  const sweep = await call(byName, 'cad.create_sweep_surface', {
    profile: ['pt-1', 'pt-2', 'pt-3'],
    path: ['pt-1', 'pt-4'],
  })
  assert.equal(sweep.ok, true)
  assert.deepEqual(session.calls[0], {
    method: 'create',
    payload: {
      kind: 'sweep-surface',
      profile: ['pt-1', 'pt-2', 'pt-3'],
      path: ['pt-1', 'pt-4'],
    },
  })
  // 轮廓可以同时是路径点（两条独立序列），但路径至少 2 点。
  const badPath = await call(byName, 'cad.create_sweep_surface', {
    profile: ['pt-1', 'pt-2', 'pt-3'],
    path: ['pt-1'],
  })
  assert.equal(badPath.ok, false)
  assert.match(badPath.error, /路径|至少需要 2 个点/)

  const patch = await call(byName, 'cad.create_patch_surface', {
    boundaries: [
      ['pt-5', 'pt-6'],
      ['pt-7', 'pt-8'],
      ['pt-9', 'pt-10'],
      ['pt-11', 'pt-12'],
    ],
  })
  assert.equal(patch.ok, true)
  assert.deepEqual(session.calls[1], {
    method: 'create',
    payload: {
      kind: 'patch-surface',
      boundaries: [
        ['pt-5', 'pt-6'],
        ['pt-7', 'pt-8'],
        ['pt-9', 'pt-10'],
        ['pt-11', 'pt-12'],
      ],
    },
  })
  const threeBoundaries = await call(byName, 'cad.create_patch_surface', {
    boundaries: [
      ['pt-5', 'pt-6'],
      ['pt-7', 'pt-8'],
      ['pt-9', 'pt-10'],
    ],
  })
  assert.equal(threeBoundaries.ok, false)
  assert.match(threeBoundaries.error, /恰好 4 条边界/)
  assert.equal(session.calls.length, 2)
})

test('sew_surfaces：ensure 内核曲面 → brep.sew → 展示；错误/失败原文透传', async () => {
  const document = makeDocument(
    [
      pt('pt-1', [0, 0, 0]),
      { kind: 'planar-surface', id: 'sf-1', layerId: 'ly-1', origin: 'pt-1', u: 'pt-1', v: 'pt-1' },
      { kind: 'planar-surface', id: 'sf-2', layerId: 'ly-1', origin: 'pt-1', u: 'pt-1', v: 'pt-1' },
    ],
    { point: 1, surface: 2 },
  )
  const session = createMockSession({ document })
  const surfaceSession = createMockSurfaceSession()
  const brepSession = createMockBrepSession()
  const { byName } = table({ session, surfaceSession, brepSession })

  const result = await call(byName, 'cad.sew_surfaces', { objectIds: ['sf-1', 'sf-2'] })
  assert.equal(result.ok, true)
  assert.deepEqual(
    surfaceSession.calls.map((entry) => entry.objectId),
    ['sf-1', 'sf-2'],
  )
  assert.deepEqual(brepSession.calls, [
    { method: 'sew', surfaceIds: ['surface-1', 'surface-2'], tolerance: undefined },
    { method: 'tessellate', brepId: 'brep-1' },
  ])
  assert.equal(result.value.brepId, 'brep-1')
  assert.equal(result.value.area, 6)
  assert.equal(result.value.faceCount, 26)
  assert.equal(result.value.valid, true)

  const tooFew = await call(byName, 'cad.sew_surfaces', { objectIds: ['sf-1'] })
  assert.equal(tooFew.ok, false)
  assert.match(tooFew.error, /至少需要 2 个曲面/)
  const notSurface = await call(byName, 'cad.sew_surfaces', { objectIds: ['sf-1', 'pt-1'] })
  assert.equal(notSurface.ok, false)
  assert.match(notSurface.error, /不是曲面/)

  const failingSurface = createMockSurfaceSession({
    failFor: { 'sf-1': { ok: false, code: 'surface-ensure-failed', message: '曲面内核暂时不可用（HTTP 503）。' } },
  })
  const failingTools = table({ session, surfaceSession: failingSurface, brepSession }).byName
  const ensureFailure = await call(failingTools, 'cad.sew_surfaces', { objectIds: ['sf-1', 'sf-2'] })
  assert.equal(ensureFailure.ok, false)
  assert.equal(ensureFailure.error, '曲面内核暂时不可用（HTTP 503）。')

  const sewFailure = createMockBrepSession({
    sewResult: { ok: false, code: 'solid-brep-sew-failed', message: '缝合失败：边不重合。' },
  })
  const sewTools = table({ session, surfaceSession, brepSession: sewFailure }).byName
  const failed = await call(sewTools, 'cad.sew_surfaces', { objectIds: ['sf-1', 'sf-2'] })
  assert.equal(failed.ok, false)
  assert.equal(failed.error, '缝合失败：边不重合。')
})

test('trim_surface：当前 CPlane 法向/原点 + offset 构造修剪平面', async () => {
  const document = makeDocument(
    [
      pt('pt-1', [0, 0, 0]),
      { kind: 'planar-surface', id: 'sf-1', layerId: 'ly-1', origin: 'pt-1', u: 'pt-1', v: 'pt-1' },
    ],
    { point: 1, surface: 1 },
  )
  const session = createMockSession({ document })
  const surfaceSession = createMockSurfaceSession()
  const brepSession = createMockBrepSession()
  const cplane = { origin: [2, 0, 0], xAxis: [0, 1, 0], yAxis: [0, 0, 1] }
  const { byName } = table({ session, surfaceSession, brepSession, getCPlane: () => cplane })

  const result = await call(byName, 'cad.trim_surface', {
    objectId: 'sf-1',
    offset: 0.5,
    keepSide: 'negative',
  })
  assert.equal(result.ok, true)
  assert.deepEqual(brepSession.calls, [
    {
      method: 'trim',
      surfaceId: 'surface-1',
      plane: { origin: [2.5, 0, 0], normal: [1, 0, 0], keepSide: 'negative' },
    },
    { method: 'tessellate', brepId: 'brep-1' },
  ])

  const badSide = await call(byName, 'cad.trim_surface', {
    objectId: 'sf-1',
    offset: 0,
    keepSide: 'middle',
  })
  assert.equal(badSide.ok, false)
  assert.match(badSide.error, /保留侧/)
  const badOffset = await call(byName, 'cad.trim_surface', {
    objectId: 'sf-1',
    offset: 51,
    keepSide: 'positive',
  })
  assert.equal(badOffset.ok, false)
  assert.match(badOffset.error, /±50/)
  assert.equal(brepSession.calls.length, 2)

  const noPlane = table({ session, surfaceSession, brepSession }).byName
  const missing = await call(noPlane, 'cad.trim_surface', {
    objectId: 'sf-1',
    offset: 0,
    keepSide: 'positive',
  })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /工作平面不可用/)
})

test('B-rep 编辑：apply 参数/返回值；圆角/倒角/抽壳/偏移', async () => {
  const brepSession = createMockBrepSession()
  const { byName } = table({ brepSession, getBodies: () => readySolidState() })

  const fillet = await call(byName, 'cad.fillet_body', { bodyId: 'body-1', radius: 0.1 })
  assert.equal(fillet.ok, true)
  assert.deepEqual(brepSession.calls[0], {
    method: 'apply',
    op: { kind: 'fillet', bodyId: 'body-1', radius: 0.1 },
  })
  assert.deepEqual(brepSession.calls[1], { method: 'tessellate', brepId: 'brep-1' })
  assert.deepEqual(fillet.value, {
    brepId: 'brep-1',
    area: 6,
    volume: 0.975587,
    faceCount: 26,
    valid: true,
  })

  const chamfer = await call(byName, 'cad.chamfer_body', { bodyId: 'body-1', distance: 0.1 })
  assert.equal(chamfer.ok, true)
  assert.deepEqual(brepSession.calls[2].op, { kind: 'chamfer', bodyId: 'body-1', distance: 0.1 })

  const shell = await call(byName, 'cad.shell_body', {
    bodyId: 'body-1',
    thickness: 0.05,
    faceIds: [3, 1, 3],
  })
  assert.equal(shell.ok, true)
  assert.deepEqual(brepSession.calls[4].op, {
    kind: 'shell',
    bodyId: 'body-1',
    thickness: 0.05,
    faceIds: [1, 3],
  })
  const closedShell = await call(byName, 'cad.shell_body', {
    bodyId: 'body-1',
    thickness: 0.05,
    faceIds: [],
  })
  assert.equal(closedShell.ok, true)
  assert.deepEqual(brepSession.calls[6].op, {
    kind: 'shell',
    bodyId: 'body-1',
    thickness: 0.05,
  })

  const offset = await call(byName, 'cad.offset_body', { bodyId: 'body-1', distance: -0.1 })
  assert.equal(offset.ok, true)
  assert.deepEqual(brepSession.calls[8].op, {
    kind: 'offset',
    bodyId: 'body-1',
    distance: -0.1,
  })

  const badRadius = await call(byName, 'cad.fillet_body', { bodyId: 'body-1', radius: 0 })
  assert.equal(badRadius.ok, false)
  assert.match(badRadius.error, /大于 0/)
  const zeroOffset = await call(byName, 'cad.offset_body', { bodyId: 'body-1', distance: 0 })
  assert.equal(zeroOffset.ok, false)
  assert.match(zeroOffset.error, /非零/)
})

test('B-rep 编辑：截面、thicken 422 原文、数字 bodyId 与目标校验', async () => {
  const sectionResults = { section: { volume: null, faceCount: 0, area: 0 } }
  const brepSession = createMockBrepSession({ applyResults: sectionResults })
  const { byName } = table({ brepSession, getBodies: () => readySolidState() })

  const section = await call(byName, 'cad.section_bodies', {
    bodyId: 'body-1',
    otherBodyId: 'body-2',
  })
  assert.equal(section.ok, true)
  assert.deepEqual(brepSession.calls[0].op, {
    kind: 'section',
    bodyId: 'body-1',
    otherBodyId: 'body-2',
  })
  // 截面没有体积：不补 0（字段干脆不出现）。
  assert.deepEqual(section.value, {
    brepId: 'brep-1',
    area: 0,
    faceCount: 0,
    valid: true,
  })
  assert.equal(Object.hasOwn(section.value, 'volume'), false)

  const same = await call(byName, 'cad.section_bodies', {
    bodyId: 'body-1',
    otherBodyId: 'body-1',
  })
  assert.equal(same.ok, false)
  assert.match(same.error, /不能是同一个/)

  // thicken 对实体：内核 422 原文透传，且不 tessellate（结果根本没生成）。
  const thickenFailure = createMockBrepSession({
    failApply: {
      thicken: {
        ok: false,
        code: 'solid-brep-op-failed',
        message: 'thicken 需要面/壳体；当前输入是实体。',
      },
    },
  })
  const thickenTools = table({ brepSession: thickenFailure, getBodies: () => readySolidState() })
    .byName
  const thicken = await call(thickenTools, 'cad.thicken_body', {
    bodyId: 'body-1',
    thickness: 0.1,
  })
  assert.equal(thicken.ok, false)
  assert.equal(thicken.error, 'thicken 需要面/壳体；当前输入是实体。')
  assert.equal(
    thickenFailure.calls.some((entry) => entry.method === 'tessellate'),
    false,
  )

  // 数字 bodyId（ParamShape 无 union，校验器用 acceptsNumber 放行）。
  const numericState = readySolidState({
    kernel: { ...readySolidState().kernel, bodyIds: [7], bodyCount: 1 },
    bodies: [{ bodyId: 7, mass: 1000, faceCount: 6, triangleCount: 12 }],
  })
  const numericBrep = createMockBrepSession()
  const numericTools = table({ brepSession: numericBrep, getBodies: () => numericState }).byName
  const numeric = await call(numericTools, 'cad.fillet_body', { bodyId: 7, radius: 0.1 })
  assert.equal(numeric.ok, true)
  assert.deepEqual(numericBrep.calls[0].op, { kind: 'fillet', bodyId: 7, radius: 0.1 })

  const missingBody = await call(byName, 'cad.fillet_body', { bodyId: 'body-9', radius: 0.1 })
  assert.equal(missingBody.ok, false)
  assert.match(missingBody.error, /不存在/)
  const notReady = table({
    brepSession: createMockBrepSession(),
    getBodies: () =>
      readySolidState({
        kernel: { ...readySolidState().kernel, ready: false, message: '三维内核加载失败（wasm 缺失）。' },
      }),
  }).byName
  const kernelFailure = await call(notReady, 'cad.fillet_body', { bodyId: 'body-1', radius: 0.1 })
  assert.equal(kernelFailure.ok, false)
  assert.equal(kernelFailure.error, '三维内核加载失败（wasm 缺失）。')
})

test('B-rep 会话缺失/网格化失败：可操作错误，不伪造结果', async () => {
  const noBrep = table({ getBodies: () => readySolidState() }).byName
  const missing = await call(noBrep, 'cad.fillet_body', { bodyId: 'body-1', radius: 0.1 })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /B-rep 会话尚未就绪/)

  const noBodies = table({ brepSession: createMockBrepSession() }).byName
  const noSolid = await call(noBodies, 'cad.fillet_body', { bodyId: 'body-1', radius: 0.1 })
  assert.equal(noSolid.ok, false)
  assert.match(noSolid.error, /实体会话尚未就绪/)

  const failingMesh = createMockBrepSession({
    tessellateFailure: { ok: false, code: 'brep-invalid-response', message: 'B-rep 网格响应缺少 mesh。' },
  })
  const meshTools = table({
    brepSession: failingMesh,
    getBodies: () => readySolidState(),
  }).byName
  const meshFailure = await call(meshTools, 'cad.fillet_body', { bodyId: 'body-1', radius: 0.1 })
  assert.equal(meshFailure.ok, false)
  assert.match(meshFailure.error, /网格化失败/)
  assert.match(meshFailure.error, /brep-1/)
  assert.equal(Object.hasOwn(meshFailure, 'value'), false)
})

test('list_bodies：列出实体会话的 bodyId/体积/面数（read，不入文档）', async () => {
  const state = readySolidState({
    kernel: {
      ...readySolidState().kernel,
      bodies: [
        { bodyId: 'body-1', volume: 1, mass: 1000 },
        { bodyId: 'body-2', volume: 2, mass: 2000 },
      ],
    },
    selectedBodyIds: ['body-2'],
  })
  const { byName } = table({ getBodies: () => state })
  const result = await call(byName, 'cad.list_bodies')
  assert.equal(result.ok, true)
  assert.equal(result.value.count, 2)
  assert.deepEqual(result.value.selectedBodyIds, ['body-2'])
  assert.deepEqual(result.value.bodies[0], {
    bodyId: 'body-1',
    volume: 1,
    mass: 1000,
    faceCount: 6,
    triangleCount: 12,
  })
  assert.deepEqual(result.value.kernel, { ready: true, version: 'occt' })

  const missing = await call(table({}).byName, 'cad.list_bodies')
  assert.equal(missing.ok, false)
  assert.match(missing.error, /实体会话尚未就绪/)
})

/* ──────────────── 阶段 3（P203）：网格 + 3dm 交换 ──────────────── */

test('mesh_measure：read；只回内核测量字段，目标必须是文档网格', async () => {
  const session = createMockSession({ document: makeMeshDocument() })
  const meshSession = createMockMeshSession()
  const { byName } = table({ session, meshSession })

  const result = await call(byName, 'cad.mesh_measure', { objectId: 'ms-1' })
  assert.equal(result.ok, true)
  assert.equal(result.value.objectId, 'ms-1')
  assert.equal(result.value.volume, 1)
  assert.equal(result.value.area, 6)
  assert.equal(result.value.triangleCount, 12)
  assert.equal(result.value.manifold, true)
  assert.deepEqual(result.value.bounds, { min: [0, 0, 0], max: [1, 1, 1] })
  assert.deepEqual(meshSession.calls, [{ method: 'measureObject', objectId: 'ms-1' }])

  // 点不是网格 / 不存在的 id：本地拒绝，零额外内核请求。
  const point = await call(byName, 'cad.mesh_measure', { objectId: 'pt-1' })
  assert.equal(point.ok, false)
  assert.match(point.error, /不是网格/)
  const missing = await call(byName, 'cad.mesh_measure', { objectId: 'ms-9' })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /不存在/)
  assert.equal(meshSession.calls.length, 1)

  // 没有网格会话：可操作错误，不伪造数字。
  const noSession = await call(
    table({ session }).byName,
    'cad.mesh_measure',
    { objectId: 'ms-1' },
  )
  assert.equal(noSession.ok, false)
  assert.match(noSession.error, /网格内核会话尚未就绪/)
})

test('mesh_boolean：调用 booleanToDocument(idA,idB,op)，回新对象 id/三角数/体积', async () => {
  const session = createMockSession({ document: makeMeshDocument() })
  const meshSession = createMockMeshSession()
  const { byName } = table({ session, meshSession })

  const result = await call(byName, 'cad.mesh_boolean', {
    idA: 'ms-1',
    idB: 'ms-2',
    op: 'union',
  })
  assert.equal(result.ok, true)
  assert.equal(result.value.objectId, 'ms-9')
  assert.equal(result.value.op, 'union')
  assert.deepEqual(result.value.sources, ['ms-1', 'ms-2'])
  assert.equal(result.value.triangleCount, 20)
  assert.equal(result.value.volume, 1.5)
  assert.deepEqual(meshSession.calls, [
    { method: 'booleanToDocument', idA: 'ms-1', idB: 'ms-2', op: 'union' },
  ])

  // 非法 op / 同一个对象 / 非网格：本地拒绝，零内核请求。
  const badOp = await call(byName, 'cad.mesh_boolean', {
    idA: 'ms-1',
    idB: 'ms-2',
    op: 'xor',
  })
  assert.equal(badOp.ok, false)
  assert.match(badOp.error, /op 必须是 union/)
  const same = await call(byName, 'cad.mesh_boolean', {
    idA: 'ms-1',
    idB: 'ms-1',
    op: 'union',
  })
  assert.match(same.error, /不能是同一个网格/)
  const notMesh = await call(byName, 'cad.mesh_boolean', {
    idA: 'ms-1',
    idB: 'pt-1',
    op: 'difference',
  })
  assert.match(notMesh.error, /不是网格/)
  assert.equal(meshSession.calls.length, 1)
})

test('mesh_simplify：ratio 限 0.05–0.95；原对象更新并回减面前后的三角数', async () => {
  const session = createMockSession({ document: makeMeshDocument() })
  const meshSession = createMockMeshSession()
  const { byName } = table({ session, meshSession })

  const result = await call(byName, 'cad.mesh_simplify', { objectId: 'ms-1', ratio: 0.5 })
  assert.equal(result.ok, true)
  assert.equal(result.value.objectId, 'ms-1')
  assert.equal(result.value.ratio, 0.5)
  assert.equal(result.value.beforeTriangleCount, 12)
  assert.equal(result.value.triangleCount, 6)
  assert.deepEqual(meshSession.calls, [
    { method: 'simplifyToDocument', objectId: 'ms-1', ratio: 0.5 },
  ])

  // 边界值内可接受；越界在客户端拒绝（零内核请求）。
  for (const ratio of [0.05, 0.95]) {
    const boundary = await call(byName, 'cad.mesh_simplify', { objectId: 'ms-1', ratio })
    assert.equal(boundary.ok, true)
  }
  for (const ratio of [0.01, 0.96, -0.5]) {
    const bad = await call(byName, 'cad.mesh_simplify', { objectId: 'ms-1', ratio })
    assert.equal(bad.ok, false)
    assert.match(bad.error, /ratio 必须在 0\.05–0\.95/)
  }
  // 非有限数在参数形状那一层就拦下（不会走到比例判定）。
  const notFinite = await call(byName, 'cad.mesh_simplify', {
    objectId: 'ms-1',
    ratio: Number.NaN,
  })
  assert.equal(notFinite.ok, false)
  assert.match(notFinite.error, /ratio：应为有限数字/)
  assert.equal(meshSession.calls.length, 3)
})

test('mesh_repair：changed=true 回统计；changed=false 不声称写了文档', async () => {
  const session = createMockSession({ document: makeMeshDocument() })
  const repaired = createMockMeshSession()
  const { byName } = table({ session, meshSession: repaired })

  const result = await call(byName, 'cad.mesh_repair', { objectId: 'ms-1' })
  assert.equal(result.ok, true)
  assert.equal(result.value.objectId, 'ms-1')
  assert.equal(result.value.changed, true)
  assert.equal(result.value.weldedVertices, 28)
  assert.equal(result.value.removedTriangles, 0)
  assert.equal(result.value.manifold, true)
  assert.deepEqual(repaired.calls, [{ method: 'repairToDocument', objectId: 'ms-1' }])

  const clean = createMockMeshSession({
    repair: {
      ok: true,
      changed: false,
      result: {
        weldedVertices: 0,
        removedTriangles: 0,
        flippedTriangles: 0,
        boundaryEdges: 0,
        nonManifoldEdges: 0,
        manifold: true,
      },
      info: null,
      measure: { volume: 1, area: 6, triangleCount: 12, manifold: true },
    },
  })
  const unchanged = await call(
    table({ session, meshSession: clean }).byName,
    'cad.mesh_repair',
    { objectId: 'ms-2' },
  )
  assert.equal(unchanged.ok, true)
  assert.equal(unchanged.value.changed, false)
  assert.equal(Object.hasOwn(unchanged.value, 'weldedVertices'), true)
})

test('mesh_remesh：可选参数只下发真给了的字段；内核失败原文透传', async () => {
  const session = createMockSession({ document: makeMeshDocument() })
  const meshSession = createMockMeshSession()
  const { byName } = table({ session, meshSession })

  const result = await call(byName, 'cad.mesh_remesh', {
    objectId: 'ms-1',
    targetEdgeLength: 0.25,
    iterations: 5,
    preserveBoundary: true,
    projectToSurface: false,
  })
  assert.equal(result.ok, true)
  assert.equal(result.value.objectId, 'ms-1')
  assert.equal(result.value.beforeTriangleCount, 12)
  assert.equal(result.value.triangleCount, 240)
  assert.equal(result.value.targetEdgeLength, 0.25)
  assert.deepEqual(result.value.warnings, ['目标边长偏大'])
  assert.deepEqual(meshSession.calls[0], {
    method: 'remeshObject',
    objectId: 'ms-1',
    options: {
      targetEdgeLength: 0.25,
      iterations: 5,
      preserveBoundary: true,
      projectToSurface: false,
    },
  })

  await call(byName, 'cad.mesh_remesh', { objectId: 'ms-1' })
  assert.deepEqual(meshSession.calls[1], { method: 'remeshObject', objectId: 'ms-1', options: {} })

  const failing = createMockMeshSession({
    remesh: { ok: false, code: 'mesh-invalid-parameter', message: '迭代次数必须是 1–100 的整数' },
  })
  const failure = await call(
    table({ session, meshSession: failing }).byName,
    'cad.mesh_remesh',
    { objectId: 'ms-1', iterations: 500 },
  )
  assert.equal(failure.ok, false)
  assert.equal(failure.error, '迭代次数必须是 1–100 的整数')
})

test('mesh_quadremesh：目标边长必填、提示面数只下发、quality 只回标量', async () => {
  const session = createMockSession({ document: makeMeshDocument() })
  const quality = {
    backend: 'autoremesher-wasm@4a49f82',
    elapsedMs: 320,
    targetEdgeLength: 0.25,
    targetQuadCount: 96,
    faceCount: 96,
    quadCount: 94,
    triangleCount: 2,
    nGonCount: 0,
    quadRatio: 94 / 96,
    boundaryEdges: 0,
    nonManifoldEdges: 0,
    volumeError: 0.01,
    areaError: 0.02,
    checks: [{ id: 'quad-coverage', label: '四边覆盖率', pass: true, actual: 94 / 96, limit: 0.9, unit: 'ratio' }],
  }
  const meshSession = createMockMeshSession({
    edit: {
      ok: true,
      id: 'ms-1',
      op: 'quadremesh',
      info: { meshId: 'mesh-x', vertexCount: 100, triangleCount: 96, volume: 1, area: 6, manifold: true },
      quality,
      quad: { faceOffsetsBase64: 'AA==', faceVerticesBase64: 'AA==' },
      beforeTriangleCount: 12,
      triangleCount: 96,
      warnings: ['立方体角点存在奇异点', '', 5],
    },
  })
  const { byName } = table({ session, meshSession })
  const result = await call(byName, 'cad.mesh_quadremesh', {
    objectId: 'ms-1',
    targetEdgeLength: 0.25,
    targetQuadCount: 1000,
  })
  assert.equal(result.ok, true)
  assert.equal(result.value.quadCount, 94)
  assert.equal(result.value.faceCount, 96)
  assert.equal(result.value.quadRatio, 94 / 96)
  assert.equal(result.value.targetEdgeLength, 0.25)
  assert.equal(result.value.elapsedMs, 320)
  assert.equal(result.value.beforeTriangleCount, 12)
  assert.equal(result.value.triangleCount, 96)
  assert.deepEqual(result.value.warnings, ['立方体角点存在奇异点'])
  assert.ok(Math.abs(result.value.hintDeviation - (1000 - 94) / 1000) < 1e-12)
  // 大数组/未知字段不进上下文：quality.checks 不回。
  assert.equal(Object.hasOwn(result.value, 'checks'), false)
  assert.deepEqual(meshSession.calls[0], {
    method: 'editObject',
    objectId: 'ms-1',
    op: 'quadremesh',
    options: { targetEdgeLength: 0.25, targetQuadCount: 1000 },
  })

  // 没有目标边长：零请求。
  const missing = await call(byName, 'cad.mesh_quadremesh', { objectId: 'ms-1' })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /targetEdgeLength/)
  assert.equal(meshSession.calls.length, 1)

  // 提示面数非法：零请求。
  const badHint = await call(byName, 'cad.mesh_quadremesh', {
    objectId: 'ms-1',
    targetEdgeLength: 0.25,
    targetQuadCount: 0,
  })
  assert.equal(badHint.ok, false)
  assert.equal(meshSession.calls.length, 1)

  // wasm 未部署：会话失败原文透传（503 由宿主映射，不在工具层改写）。
  const disabled = createMockMeshSession({
    edit: { ok: false, code: 'mesh-unavailable', message: '未找到 AutoRemesher wasm（BIO_QUADREMESH_WASM）' },
  })
  const unavailable = await call(
    table({ session, meshSession: disabled }).byName,
    'cad.mesh_quadremesh',
    { objectId: 'ms-1', targetEdgeLength: 0.25 },
  )
  assert.equal(unavailable.ok, false)
  assert.match(unavailable.error, /AutoRemesher wasm/)
})

test('mesh_export：枚举校验 + 注入下载；返回值不含 base64 字节', async () => {
  const session = createMockSession({ document: makeMeshDocument() })
  const meshSession = createMockMeshSession()
  const { calls, download } = createMockDownload()
  const { byName } = table({ session, meshSession, download })

  const result = await call(byName, 'cad.mesh_export', {
    objectId: 'ms-1',
    format: 'stl',
  })
  assert.equal(result.ok, true)
  assert.equal(result.value.filename, 'ms-1.stl')
  assert.equal(result.value.format, 'stl')
  assert.equal(result.value.bytes, 10)
  assert.equal(Object.hasOwn(result.value, 'bytesBase64'), false)
  assert.deepEqual(meshSession.calls, [{ method: 'exportObject', objectId: 'ms-1', format: 'stl' }])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].filename, 'ms-1.stl')
  assert.equal(calls[0].format, 'stl')
  assert.equal(calls[0].bytes, 10)
  assert.equal(calls[0].mime, 'application/octet-stream')
  assert.equal(calls[0].bytesBase64, Buffer.from('solid cube').toString('base64'))

  // 不支持的格式：零内核请求、零下载。
  const badFormat = await call(byName, 'cad.mesh_export', {
    objectId: 'ms-1',
    format: 'step',
  })
  assert.equal(badFormat.ok, false)
  assert.match(badFormat.error, /format 必须是 obj \/ stl \/ ply/)
  assert.equal(meshSession.calls.length, 1)
  assert.equal(calls.length, 1)

  // 没有下载函数 / 下载抛错：可操作中文，不假装导出成功。
  const noDownload = await call(
    table({ session, meshSession }).byName,
    'cad.mesh_export',
    { objectId: 'ms-1', format: 'obj' },
  )
  assert.equal(noDownload.ok, false)
  assert.match(noDownload.error, /没有下载能力/)
  const throwing = await call(
    table({
      session,
      meshSession,
      download: () => {
        throw new Error('用户取消了下载')
      },
    }).byName,
    'cad.mesh_export',
    { objectId: 'ms-1', format: 'ply' },
  )
  assert.equal(throwing.ok, false)
  assert.match(throwing.error, /下载 ms-1\.ply 失败：用户取消了下载/)
})

test('mesh_import：按 format 构造文件名、透传 base64，回新网格摘要', async () => {
  const session = createMockSession({ document: makeMeshDocument() })
  const meshSession = createMockMeshSession()
  const { byName } = table({ session, meshSession })
  const payload = Buffer.from('v 0 0 0\n').toString('base64')

  const result = await call(byName, 'cad.mesh_import', { format: 'obj', bytesBase64: payload })
  assert.equal(result.ok, true)
  assert.equal(result.value.objectId, 'ms-8')
  assert.equal(result.value.format, 'obj')
  assert.equal(result.value.triangleCount, 12)
  assert.equal(result.value.volume, 1)
  assert.equal(result.value.bytes, 8)
  assert.deepEqual(meshSession.calls, [
    { method: 'importFileToDocument', file: { name: 'import.obj', dataBase64: payload } },
  ])

  // 非法格式 / 非法 base64 / 超过 8 MB：本地拒绝，零会话调用。
  const badFormat = await call(byName, 'cad.mesh_import', {
    format: 'gltf',
    bytesBase64: payload,
  })
  assert.match(badFormat.error, /format 必须是 obj \/ stl \/ ply/)
  const badBase64 = await call(byName, 'cad.mesh_import', {
    format: 'stl',
    bytesBase64: 'not base64!!',
  })
  assert.match(badBase64.error, /标准 base64/)
  const tooLarge = await call(byName, 'cad.mesh_import', {
    format: 'ply',
    bytesBase64: 'A'.repeat(11_184_812),
  })
  assert.equal(tooLarge.ok, false)
  assert.match(tooLarge.error, /超过 8388608 字节（8 MB）上限/)
  assert.equal(meshSession.calls.length, 1)
})

test('export_3dm：只读文档、触发 model.3dm 下载，回 bytes 与 warnings', async () => {
  const session = createMockSession()
  const { calls, download } = createMockDownload()
  const { byName } = table({ session, download })

  const result = await call(byName, 'cad.export_3dm')
  assert.equal(result.ok, true)
  assert.equal(result.value.filename, 'model.3dm')
  assert.equal(result.value.bytes, Buffer.from('3dm-file-bytes').length)
  assert.deepEqual(result.value.warnings, [])
  assert.deepEqual(session.calls, [{ method: 'export3dm' }])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].filename, 'model.3dm')
  assert.equal(calls[0].format, '3dm')
  assert.equal(calls[0].mime, 'application/octet-stream')

  // 会话失败原文透传。
  const failing = createMockSession({
    export3dmResult: {
      ok: false,
      code: 'geo-3dm-export-failed',
      message: '导出 3dm 失败：文档里有无法编码的对象',
    },
  })
  const failure = await call(table({ session: failing, download }).byName, 'cad.export_3dm')
  assert.equal(failure.ok, false)
  assert.equal(failure.error, '导出 3dm 失败：文档里有无法编码的对象')
})

test('import_3dm：不可撤销；替换后回对象/图层/单位/warnings，失败原文透传', async () => {
  const session = createMockSession()
  const { byName } = table({ session })
  const bytesBase64 = Buffer.from('dummy-3dm').toString('base64')

  const result = await call(byName, 'cad.import_3dm', { bytesBase64 })
  assert.equal(result.ok, true)
  assert.equal(result.value.objectCount, 1)
  assert.equal(result.value.layerCount, 1)
  assert.equal(result.value.units, 'm')
  assert.deepEqual(result.value.warnings, [])
  assert.equal(result.value.history.depth, 0)
  assert.deepEqual(session.calls, [{ method: 'import3dm', bytesBase64 }])

  // 空/坏/超大 base64：本地拒绝，零导入请求。
  const before = session.calls.length
  const empty = await call(byName, 'cad.import_3dm', { bytesBase64: '' })
  assert.match(empty.error, /bytesBase64/)
  const bad = await call(byName, 'cad.import_3dm', { bytesBase64: '====' })
  assert.match(bad.error, /标准 base64/)
  const tooLarge = await call(byName, 'cad.import_3dm', {
    bytesBase64: 'A'.repeat(11_184_812),
  })
  assert.match(tooLarge.error, /8 MB/)
  assert.equal(session.calls.length, before)

  // 服务端拒绝（不是合法 3dm）：原文透传，不改写成“导入失败”。
  const failing = createMockSession({
    import3dmResult: {
      ok: false,
      code: 'geo-3dm-invalid',
      message: '不是合法的 3dm 文件：文件头校验失败',
    },
  })
  const failure = await call(
    table({ session: failing }).byName,
    'cad.import_3dm',
    { bytesBase64 },
  )
  assert.equal(failure.ok, false)
  assert.equal(failure.error, '不是合法的 3dm 文件：文件头校验失败')
})

test('export_dxf：read；触发 model.dxf 下载，回 bytes/skipped/notes', async () => {
  const session = createMockSession()
  const { calls, download } = createMockDownload()
  const { byName } = table({ session, download })

  const result = await call(byName, 'cad.export_dxf')
  assert.equal(result.ok, true)
  assert.equal(result.value.filename, 'model.dxf')
  assert.equal(result.value.bytes, Buffer.from('dxf-file-bytes').length)
  assert.deepEqual(result.value.skipped, [{ kind: 'point', reason: '点对象不导出' }])
  assert.deepEqual(result.value.notes, ['spline 按折线近似'])
  assert.deepEqual(session.calls, [{ method: 'exportDxf' }])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].format, 'dxf')
  assert.equal(calls[0].mime, 'application/dxf')

  // 无下载能力：拒绝且不发导出请求。
  const noDownload = await call(table({ session }).byName, 'cad.export_dxf')
  assert.equal(noDownload.ok, false)
  assert.match(noDownload.error, /没有下载能力/)
  assert.equal(session.calls.length, 1)

  const failing = createMockSession({
    exportDxfResult: {
      ok: false,
      code: 'geo-dxf-write-failed',
      message: 'draft_io 产物不支持写出（缺少 write_dxf）',
    },
  })
  const failure = await call(table({ session: failing, download }).byName, 'cad.export_dxf')
  assert.equal(failure.ok, false)
  assert.equal(failure.error, 'draft_io 产物不支持写出（缺少 write_dxf）')
})

test('import_dxf：reversible；追加后回 count/ids/skipped/notes，坏 base64 本地拒绝', async () => {
  const session = createMockSession()
  const { byName } = table({ session })
  const bytesBase64 = Buffer.from('dummy-dxf').toString('base64')

  const result = await call(byName, 'cad.import_dxf', { bytesBase64 })
  assert.equal(result.ok, true)
  assert.equal(result.value.count, 2)
  assert.deepEqual(result.value.ids, ['cv-1', 'cv-2'])
  assert.deepEqual(result.value.notes, ['DXF 图层未映射'])
  assert.deepEqual(result.value.skipped, [{ rawType: 'MTEXT', reason: 'MTEXT 未支持' }])
  assert.equal(result.value.insunits, 6)
  assert.equal(result.value.history.depth, 1)
  assert.deepEqual(session.calls, [{ method: 'importDxf', bytesBase64 }])

  const before = session.calls.length
  const empty = await call(byName, 'cad.import_dxf', { bytesBase64: '' })
  assert.match(empty.error, /bytesBase64/)
  const bad = await call(byName, 'cad.import_dxf', { bytesBase64: '====' })
  assert.match(bad.error, /标准 base64/)
  assert.equal(session.calls.length, before)

  // 服务端拒绝（坏文件/无可导入曲线）：原文透传。
  const failing = createMockSession({
    importDxfResult: {
      ok: false,
      code: 'geo-dxf-parse-failed',
      message: 'DXF 解析失败：DXF 读取器初始化失败',
    },
  })
  const failure = await call(table({ session: failing }).byName, 'cad.import_dxf', {
    bytesBase64,
  })
  assert.equal(failure.ok, false)
  assert.equal(failure.error, 'DXF 解析失败：DXF 读取器初始化失败')
})

/* ─────────────── P281：网格编辑 / 切割 / 分析工具 ─────────────── */

test('mesh_weld/unweld/cleanup/normals/fill_holes/smooth：都走 editObject，参数白名单原样下发', async () => {
  const session = createMockSession({ document: makeMeshDocument() })
  const meshSession = createMockMeshSession()
  const { byName } = table({ session, meshSession })

  const weld = await call(byName, 'cad.mesh_weld', {
    objectId: 'ms-1',
    tolerance: 0.001,
    angleDeg: 30,
  })
  assert.equal(weld.ok, true)
  assert.equal(weld.value.objectId, 'ms-1')
  assert.equal(weld.value.weldedVertices, 4)
  assert.equal(weld.value.removedTriangles, 2)
  assert.deepEqual(weld.value.warnings, ['边界已固定'])
  assert.deepEqual(meshSession.calls[0], {
    method: 'editObject',
    objectId: 'ms-1',
    op: 'weld',
    options: { tolerance: 0.001, angleDeg: 30 },
  })

  await call(byName, 'cad.mesh_unweld', { objectId: 'ms-1', mode: 'edges', edges: [[0, 1]] })
  assert.deepEqual(meshSession.calls[1].options, { mode: 'edges', edges: [[0, 1]] })
  await call(byName, 'cad.mesh_cleanup', { objectId: 'ms-1' })
  assert.deepEqual(meshSession.calls[2].options, {})
  // 法向缺省 unify（与命令层同一缺省），不传 mode 不等于无操作。
  await call(byName, 'cad.mesh_normals', { objectId: 'ms-1' })
  assert.deepEqual(meshSession.calls[3].options, { mode: 'unify' })
  await call(byName, 'cad.mesh_fill_holes', { objectId: 'ms-1', maxBoundaryEdges: 64 })
  assert.deepEqual(meshSession.calls[4].options, { maxBoundaryEdges: 64 })
  await call(byName, 'cad.mesh_smooth', { objectId: 'ms-1', method: 'taubin', iterations: 5 })
  assert.deepEqual(meshSession.calls[5].options, { method: 'taubin', iterations: 5 })

  // 非网格目标 / 内核失败：零内核请求或原文透传，不伪造统计。
  const badTarget = await call(byName, 'cad.mesh_weld', { objectId: 'pt-1' })
  assert.equal(badTarget.ok, false)
  assert.match(badTarget.error, /不是网格/)
  assert.equal(meshSession.calls.length, 6)
  const failing = createMockMeshSession({
    edit: { ok: false, code: 'mesh-not-manifold', message: '网格不是流形，无法焊接。' },
  })
  const failure = await call(
    table({ session, meshSession: failing }).byName,
    'cad.mesh_cleanup',
    { objectId: 'ms-1' },
  )
  assert.equal(failure.ok, false)
  assert.equal(failure.error, '网格不是流形，无法焊接。')
})

test('mesh_split：预览 → 应用两段式，只 apply 一次；坏平面零内核请求', async () => {
  const session = createMockSession({ document: makeMeshDocument() })
  const meshSession = createMockMeshSession()
  const { byName } = table({ session, meshSession })

  const result = await call(byName, 'cad.mesh_split', {
    objectId: 'ms-1',
    plane: { origin: [0, 0, 0], normal: [0, 0, 1] },
    cap: true,
  })
  assert.equal(result.ok, true)
  assert.deepEqual(
    meshSession.calls.map((entry) => entry.method),
    ['previewSplit', 'applyEdit'],
  )
  assert.deepEqual(meshSession.calls[0].options, {
    plane: { origin: [0, 0, 0], normal: [0, 0, 1] },
    cap: true,
  })
  assert.deepEqual(result.value.ids, ['ms-9', 'ms-10'])
  assert.equal(result.value.parts.length, 2)
  assert.equal(result.value.applied, true)

  // 坏平面：长度/有限性在工具侧先拒，零内核请求。
  const before = meshSession.calls.length
  const badPlane = await call(byName, 'cad.mesh_split', {
    objectId: 'ms-1',
    plane: { origin: [0, 0], normal: [0, 0, 1] },
  })
  assert.equal(badPlane.ok, false)
  assert.match(badPlane.error, /平面 origin/)
  assert.equal(meshSession.calls.length, before)

  // 预览失败：不 apply、不清预览（本来就没登记）。
  const previewFail = createMockMeshSession({
    split: { ok: false, code: 'mesh-operation-failed', message: '切割平面没有穿过网格。' },
  })
  const failed = await call(
    table({ session, meshSession: previewFail }).byName,
    'cad.mesh_split',
    { objectId: 'ms-1', plane: { origin: [0, 0, 0], normal: [0, 0, 1] } },
  )
  assert.equal(failed.ok, false)
  assert.equal(failed.error, '切割平面没有穿过网格。')
  assert.deepEqual(previewFail.calls.map((entry) => entry.method), ['previewSplit'])

  // 应用失败：清掉刚登记的预览，避免过期 pending 占住后续 applyEdit。
  const applyFail = createMockMeshSession({
    apply: { ok: false, code: 'mesh-preview-stale', message: '网格几何在预览后已变化，请重新预览。' },
  })
  const stale = await call(
    table({ session, meshSession: applyFail }).byName,
    'cad.mesh_split',
    { objectId: 'ms-1', plane: { origin: [0, 0, 0], normal: [0, 0, 1] } },
  )
  assert.equal(stale.ok, false)
  assert.deepEqual(
    applyFail.calls.map((entry) => entry.method),
    ['previewSplit', 'applyEdit', 'clearEdit'],
  )
})

test('mesh_trim：plane/boundary 两种模式互斥的请求体；非法模式零请求', async () => {
  const session = createMockSession({ document: makeMeshDocument() })
  const meshSession = createMockMeshSession()
  const { byName } = table({ session, meshSession })

  const plane = await call(byName, 'cad.mesh_trim', {
    objectId: 'ms-1',
    keepSide: 'negative',
    cap: true,
    plane: { origin: [0, 0, 0.5], normal: [0, 0, 1] },
  })
  assert.equal(plane.ok, true)
  assert.deepEqual(meshSession.calls[0], {
    method: 'previewTrim',
    objectId: 'ms-1',
    options: {
      mode: 'plane',
      plane: { origin: [0, 0, 0.5], normal: [0, 0, 1] },
      keepSide: 'negative',
      cap: true,
    },
  })
  assert.equal(meshSession.calls[1].method, 'applyEdit')

  const boundary = await call(byName, 'cad.mesh_trim', {
    objectId: 'ms-1',
    mode: 'boundary',
    boundary: { points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]], closed: true },
    keepInside: false,
  })
  assert.equal(boundary.ok, true)
  assert.deepEqual(meshSession.calls[2].options, {
    mode: 'boundary',
    boundary: { points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]], closed: true },
    keepInside: false,
  })

  const before = meshSession.calls.length
  const badMode = await call(byName, 'cad.mesh_trim', { objectId: 'ms-1', mode: 'surface' })
  assert.equal(badMode.ok, false)
  assert.match(badMode.error, /修剪模式必须是 plane \/ boundary/)
  assert.equal(meshSession.calls.length, before)
})

test('mesh_join：≥2 个网格、预览后按第一个 id 应用；非网格/单对象先拒', async () => {
  const session = createMockSession({ document: makeMeshDocument() })
  const meshSession = createMockMeshSession()
  const { byName } = table({ session, meshSession })

  const joined = await call(byName, 'cad.mesh_join', {
    objectIds: ['ms-1', 'ms-2'],
    tolerance: 0.01,
  })
  assert.equal(joined.ok, true)
  assert.deepEqual(meshSession.calls[0], {
    method: 'previewJoin',
    objectIds: ['ms-1', 'ms-2'],
    options: { tolerance: 0.01 },
  })
  assert.deepEqual(meshSession.calls[1], { method: 'applyEdit', objectId: 'ms-1' })
  assert.deepEqual(joined.value.sources, ['ms-1', 'ms-2'])

  const one = await call(byName, 'cad.mesh_join', { objectIds: ['ms-1'] })
  assert.equal(one.ok, false)
  assert.match(one.error, /至少需要 2 个/)
  const notMesh = await call(byName, 'cad.mesh_join', { objectIds: ['ms-1', 'pt-1'] })
  assert.equal(notMesh.ok, false)
  assert.match(notMesh.error, /不是网格/)
  assert.equal(meshSession.calls.length, 2)
})

test('mesh_extract_edges / mesh_boundary：边线一条 undo；边界只回计数与前 12 条边', async () => {
  const session = createMockSession({ document: makeMeshDocument() })
  const meshSession = createMockMeshSession()
  const { byName } = table({ session, meshSession })

  const extracted = await call(byName, 'cad.mesh_extract_edges', {
    objectId: 'ms-1',
    boundary: true,
    feature: true,
    angleDeg: 30,
  })
  assert.equal(extracted.ok, true)
  assert.deepEqual(meshSession.calls[0], {
    method: 'extractEdgesToDocument',
    objectId: 'ms-1',
    options: { boundary: true, feature: true, angleDeg: 30 },
  })
  assert.deepEqual(extracted.value.ids, ['cv-20', 'cv-21'])
  assert.equal(extracted.value.created, 2)
  assert.equal(extracted.value.closed, 1)
  assert.equal(extracted.value.boundaryEdges, 8)

  const boundary = await call(byName, 'cad.mesh_boundary', { objectId: 'ms-1' })
  assert.equal(boundary.ok, true)
  assert.equal(boundary.value.boundaryEdges, 14)
  assert.equal(boundary.value.loopCount, 2)
  assert.deepEqual(boundary.value.loopVertexCounts, [4, 4])
  assert.equal(boundary.value.edges.length, 12)
  assert.equal(boundary.value.edgesTruncated, true)
  assert.equal(Object.hasOwn(boundary.value, 'loops'), false)
})

test('网格只读分析：曲率/拔模/统计/边都去掉大数组，只回数字与计数', async () => {
  const session = createMockSession({ document: makeMeshDocument() })
  const meshSession = createMockMeshSession()
  const { byName } = table({ session, meshSession })

  const curvature = await call(byName, 'cad.mesh_curvature', {
    objectId: 'ms-1',
    curvature: 'mean',
  })
  assert.equal(curvature.ok, true)
  assert.deepEqual(meshSession.calls[0].request, { kind: 'curvature', curvature: 'mean' })
  assert.equal(curvature.value.curvature, 'mean')
  assert.equal(curvature.value.min, -1.5)
  assert.equal(curvature.value.mean, 0.5)
  assert.equal(Object.hasOwn(curvature.value, 'values'), false)

  const draft = await call(byName, 'cad.mesh_draft', {
    objectId: 'ms-1',
    direction: '-x',
    toleranceDeg: 2,
  })
  assert.deepEqual(meshSession.calls[1].request, {
    kind: 'draft',
    direction: [-1, 0, 0],
    toleranceDeg: 2,
  })
  assert.equal(draft.value.undercutFaces, 0)
  assert.equal(Object.hasOwn(draft.value, 'values'), false)
  // 方向 token 不合法时工具先拒（ParamShape 的 enum 不参与本地校验）。
  const badDraft = await call(byName, 'cad.mesh_draft', {
    objectId: 'ms-1',
    direction: 'up',
  })
  assert.equal(badDraft.ok, false)
  assert.match(badDraft.error, /拉拔方向必须是/)

  const stats = await call(byName, 'cad.mesh_stats', { objectId: 'ms-1' })
  assert.deepEqual(meshSession.calls[2].request, { kind: 'statistics', includeInertia: true })
  assert.equal(stats.value.vertexCount, 8)
  assert.equal(stats.value.massProperties.watertight, true)
  assert.equal(stats.value.massProperties.inertia.xx, 1)
  assert.deepEqual(stats.value.warnings, ['密度按 1 计算'])

  // 不包含惯性矩：只改请求参数，不伪造统计。
  await call(byName, 'cad.mesh_stats', { objectId: 'ms-1', includeInertia: false })
  assert.deepEqual(meshSession.calls[3].request, { kind: 'statistics', includeInertia: false })

  const edges = await call(byName, 'cad.mesh_analysis', { objectId: 'ms-1' })
  assert.deepEqual(meshSession.calls[4].request, { kind: 'edges' })
  assert.equal(edges.value.boundaryEdges, 8)
  assert.equal(edges.value.nonManifoldEdges, 2)
  assert.equal(edges.value.boundarySegmentCount, 2)
  assert.equal(edges.value.nonManifoldSegmentCount, 1)
  assert.equal(Object.hasOwn(edges.value, 'boundarySegments'), false)

  // 分析失败原文透传，不返回半份结果。
  const failing = createMockMeshSession({
    analyze: { ok: false, code: 'mesh-invalid-parameter', message: '方向必须是非零向量。' },
  })
  const failure = await call(
    table({ session, meshSession: failing }).byName,
    'cad.mesh_curvature',
    { objectId: 'ms-1' },
  )
  assert.equal(failure.ok, false)
  assert.equal(failure.error, '方向必须是非零向量。')
})

/* ─────────────── P281：SDF 客户端树工具 ─────────────── */

test('sdf_get_state / create_primitive：只回摘要不回 node 树；失败原文透传', async () => {
  const sdfSession = createMockSdfSession({
    state: {
      objects: normalizeLegacyObjects([
        {
          id: 'sdf-1',
          name: '球 sdf-1',
          summary: '球 r=1',
          stats: { nodes: 1, depth: 0, ops: ['sphere'] },
        },
      ]),
      selectedId: 'sdf-1',
    },
  })
  const { byName } = table({ session: createMockSession(), sdfSession })

  const state = await call(byName, 'cad.sdf_get_state')
  assert.equal(state.ok, true)
  assert.equal(state.value.documentBacked, false)
  assert.equal(state.value.objectCount, 1)
  assert.equal(state.value.objects[0].summary, '球 r=1')
  assert.equal(Object.hasOwn(state.value.objects[0], 'node'), false)

  const sphere = await call(byName, 'cad.sdf_create_primitive', { kind: 'sphere', r: 1.5 })
  assert.equal(sphere.ok, true)
  assert.deepEqual(sdfSession.calls[0], {
    method: 'addPrimitive',
    kind: 'sphere',
    params: { r: 1.5 },
  })
  assert.equal(sphere.value.objectId, 'sdf-2')
  assert.equal(sphere.value.documentBacked, false)
  assert.equal(Object.hasOwn(sphere.value, 'node'), false)

  const box = await call(byName, 'cad.sdf_create_primitive', {
    kind: 'box',
    size: [1, 2, 3],
  })
  assert.deepEqual(sdfSession.calls[1].params, { size: [1, 2, 3] })

  const callsBefore = sdfSession.calls.length
  const badSize = await call(byName, 'cad.sdf_create_primitive', {
    kind: 'box',
    size: [1, 2],
  })
  assert.equal(badSize.ok, false)
  assert.match(badSize.error, /盒的全尺寸/)
  assert.equal(sdfSession.calls.length, callsBefore)

  // 会话（真实 SDF 校验器）的原文透传。
  const rejecting = createMockSdfSession({
    addPrimitive: { ok: false, message: '球半径 r 必须是大于 0 的有限数字（米）。' },
  })
  const rejected = await call(
    table({ session: createMockSession(), sdfSession: rejecting }).byName,
    'cad.sdf_create_primitive',
    { kind: 'sphere', r: -1 },
  )
  assert.equal(rejected.ok, false)
  assert.equal(rejected.error, '球半径 r 必须是大于 0 的有限数字（米）。')
})

test('sdf_combine / transform：k 只在给了才下发；旋转角由度转弧度；替换根节点', async () => {
  const sdfSession = createMockSdfSession()
  const { byName } = table({ session: createMockSession(), sdfSession })

  const smooth = await call(byName, 'cad.sdf_combine', {
    op: 'smoothUnion',
    idA: 'sdf-1',
    idB: 'sdf-2',
    k: 0.1,
  })
  assert.equal(smooth.ok, true)
  assert.deepEqual(sdfSession.calls[0], {
    method: 'addCombine',
    op: 'smoothUnion',
    firstId: 'sdf-1',
    secondId: 'sdf-2',
    params: { k: 0.1 },
  })
  assert.deepEqual(smooth.value.sources, ['sdf-1', 'sdf-2'])

  await call(byName, 'cad.sdf_combine', { op: 'union', idA: 'sdf-1', idB: 'sdf-2' })
  assert.deepEqual(sdfSession.calls[1].params, {})

  await call(byName, 'cad.sdf_transform', {
    op: 'rotate',
    id: 'sdf-3',
    eulerDeg: [0, 0, 90],
  })
  assert.deepEqual(sdfSession.calls[2], {
    method: 'applyTransform',
    op: 'rotate',
    id: 'sdf-3',
    params: { euler: [0, 0, Math.PI / 2] },
  })
  await call(byName, 'cad.sdf_transform', { op: 'translate', id: 'sdf-3', by: [1, 2, 3] })
  assert.deepEqual(sdfSession.calls[3].params, { by: [1, 2, 3] })
  await call(byName, 'cad.sdf_transform', { op: 'scale', id: 'sdf-3', scale: 2 })
  assert.deepEqual(sdfSession.calls[4].params, { by: 2 })
  await call(byName, 'cad.sdf_transform', { op: 'offset', id: 'sdf-3', amount: -0.1 })
  assert.deepEqual(sdfSession.calls[5].params, { amount: -0.1 })

  // 缺参数/非法缩放：工具明确拒绝，零会话调用。
  const before = sdfSession.calls.length
  const missing = await call(byName, 'cad.sdf_transform', { op: 'translate', id: 'sdf-3' })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /平移量/)
  const badSize = await call(byName, 'cad.sdf_transform', {
    op: 'scale',
    id: 'sdf-3',
    by: [1, 0, 1],
  })
  assert.equal(badSize.ok, false)
  assert.match(badSize.error, /非均匀缩放/)
  assert.equal(sdfSession.calls.length, before)
})

test('sdf_set_resolution / set_bounds / select / delete：会话调用；删除不可撤销', async () => {
  const sdfSession = createMockSdfSession()
  const { byName } = table({ session: createMockSession(), sdfSession })

  const resolution = await call(byName, 'cad.sdf_set_resolution', { resolution: 96 })
  assert.equal(resolution.ok, true)
  assert.deepEqual(sdfSession.calls[0], { method: 'setResolution', value: 96 })
  assert.equal(resolution.value.resolution, 96)

  const bounds = await call(byName, 'cad.sdf_set_bounds', {
    min: [-2, -2, -2],
    max: [2, 2, 2],
  })
  assert.equal(bounds.ok, true)
  assert.deepEqual(sdfSession.calls[1].bounds, { min: [-2, -2, -2], max: [2, 2, 2] })

  const selected = await call(byName, 'cad.sdf_select', { id: 'sdf-1' })
  assert.equal(selected.ok, true)
  assert.deepEqual(sdfSession.calls[2], { method: 'select', id: 'sdf-1' })

  const removed = await call(byName, 'cad.sdf_delete', { id: 'sdf-1' })
  assert.equal(removed.ok, true)
  assert.deepEqual(sdfSession.calls[3], { method: 'remove', id: 'sdf-1' })

  const badBounds = await call(byName, 'cad.sdf_set_bounds', { min: [0, 0], max: [1, 1, 1] })
  assert.equal(badBounds.ok, false)
  assert.match(badBounds.error, /包围盒 min/)
  assert.equal(sdfSession.calls.length, 4)
})

test('sdf_preview / to_mesh：预览只回统计，转网格才写文档（一条 undo）', async () => {
  const sdfSession = createMockSdfSession({
    state: {
      objects: normalizeLegacyObjects([
        {
          id: 'sdf-1',
          name: '球 sdf-1',
          summary: '球 r=1',
          stats: { nodes: 1, depth: 0, ops: ['sphere'] },
        },
      ]),
      selectedId: 'sdf-1',
    },
  })
  const { byName } = table({ session: createMockSession(), sdfSession })

  const preview = await call(byName, 'cad.sdf_preview')
  assert.equal(preview.ok, true)
  assert.equal(preview.value.objectId, 'sdf-1')
  assert.equal(preview.value.vertexCount, 120)
  assert.equal(preview.value.triangleCount, 236)
  assert.equal(preview.value.cells, 9000)
  assert.equal(Object.hasOwn(preview.value, 'mesh'), false)
  assert.deepEqual(sdfSession.calls[0], { method: 'preview' })

  const mesh = await call(byName, 'cad.sdf_to_mesh', { id: 'sdf-1' })
  assert.equal(mesh.ok, true)
  assert.deepEqual(sdfSession.calls[1], { method: 'select', id: 'sdf-1' })
  assert.deepEqual(sdfSession.calls[2], { method: 'toMesh' })
  assert.equal(mesh.value.id, 'ms-9')
  assert.equal(mesh.value.documentBacked, true)
  assert.equal(mesh.value.undoable, true)
  assert.equal(mesh.value.triangleCount, 236)

  // 内核失败：原文透传，不声称写出文档。
  const failing = createMockSdfSession({
    preview: { ok: false, message: 'SDF 网格为空：请调大求解范围或换一个基元。' },
  })
  const failure = await call(
    table({ session: createMockSession(), sdfSession: failing }).byName,
    'cad.sdf_preview',
  )
  assert.equal(failure.ok, false)
  assert.equal(failure.error, 'SDF 网格为空：请调大求解范围或换一个基元。')
})

test('SDF 会话缺失：10 条工具都给可操作错误，不伪造结果', async () => {
  const { byName } = table({ session: createMockSession() })
  for (const name of [
    'cad.sdf_get_state',
    'cad.sdf_create_primitive',
    'cad.sdf_combine',
    'cad.sdf_transform',
    'cad.sdf_set_resolution',
    'cad.sdf_set_bounds',
    'cad.sdf_select',
    'cad.sdf_delete',
    'cad.sdf_preview',
    'cad.sdf_to_mesh',
  ]) {
    const result = await call(byName, name, {
      kind: 'sphere',
      r: 1,
      op: 'union',
      idA: 'a',
      idB: 'b',
      id: 'a',
      resolution: 64,
      min: [0, 0, 0],
      max: [1, 1, 1],
    })
    assert.equal(result.ok, false, `${name} 应失败`)
    assert.match(result.error, /SDF 会话尚未就绪/, `${name}：${result.error}`)
  }
})

/* ───────────────────────── 纯度 ───────────────────────── */

test('纯度：无 window/document 也能导入并执行（不访问 DOM）', async () => {
  // Node 默认没有 window/document；如果在模块顶层或 handler 里读了它们，这里会抛。
  assert.equal(typeof globalThis.document, 'undefined')
  const session = createMockSession({ document: makeMeshDocument() })
  const { tools, byName } = table({ session, meshSession: createMockMeshSession() })
  assert.equal(tools.length, 120)
  const result = await call(byName, 'cad.get_state')
  assert.equal(result.ok, true)
  assert.equal(result.value.units, 'm')
  const measured = await call(byName, 'cad.mesh_measure', { objectId: 'ms-1' })
  assert.equal(measured.ok, true)
})

test('v4 曲面工具：接受曲线 id（extrude/planar），开放曲线给可操作错误', async () => {
  const document = makeDocument(
    [
      {
        kind: 'polyline',
        id: 'cv-1',
        layerId: 'ly-1',
        points: [[0, 0, 0], [4, 0, 0], [4, 2, 0], [0, 2, 0]],
        closed: true,
      },
      {
        kind: 'polyline',
        id: 'cv-2',
        layerId: 'ly-1',
        points: [[0, 0, 0], [4, 0, 0]],
        closed: false,
      },
    ],
    { curve: 2 },
  )
  const session = createMockSession({ document })
  const { byName } = table({ session })

  const extrude = await call(byName, 'cad.create_extrude_surface', {
    profile: 'cv-1',
    vector: [0, 0, 2],
  })
  assert.equal(extrude.ok, true)
  assert.deepEqual(session.calls.at(-1), {
    method: 'create',
    payload: { kind: 'extrude-surface', profile: 'cv-1', vector: [0, 0, 2] },
  })

  const planar = await call(byName, 'cad.create_planar_surface', { boundaries: ['cv-1'] })
  assert.equal(planar.ok, true)
  assert.deepEqual(session.calls.at(-1), {
    method: 'create',
    payload: { kind: 'planar-surface', boundaries: ['cv-1'] },
  })

  // 开放曲线不能当闭合轮廓：客户端先拦，不发请求。
  const callsBefore = session.calls.length
  const openProfile = await call(byName, 'cad.create_extrude_surface', {
    profile: 'cv-2',
    vector: [0, 0, 2],
  })
  assert.equal(openProfile.ok, false)
  assert.match(openProfile.error, /开放曲线|closed/)
  assert.equal(session.calls.length, callsBefore)
})

// ─────────────────────── 文档级 NURBS 曲面（P293） ───────────────────────

const NURBS_POLES = [
  [[0, 0, 0], [0, 1, 0], [0, 2, 0]],
  [[1, 0, 0], [1, 1, 0], [1, 2, 0]],
  [[2, 0, 0], [2, 1, 0], [2, 2, 0]],
]

function nurbsSurfaceObject() {
  return {
    kind: 'nurbs-surface',
    id: 'sf-1',
    layerId: 'ly-1',
    degreeU: 2,
    degreeV: 2,
    poles: NURBS_POLES.map((row) => row.map((point) => [...point])),
    knotsU: [0, 1],
    multiplicitiesU: [3, 3],
    knotsV: [0, 1],
    multiplicitiesV: [3, 3],
    closedU: false,
    closedV: false,
  }
}

test('P293 cad.create_nurbs_surface：clamped 节点由极点/次数生成，一条 undo', async () => {
  const session = createMockSession({ createId: 'sf-1' })
  const { byName } = table({ session })
  const result = await call(byName, 'cad.create_nurbs_surface', {
    poles: NURBS_POLES,
    degreeU: 2,
    degreeV: 2,
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.value.surfaceId, 'sf-1')
  const create = session.calls.find((entry) => entry.method === 'create')
  assert.ok(create !== undefined)
  assert.equal(create.payload.kind, 'nurbs-surface')
  assert.deepEqual(create.payload.poles, NURBS_POLES)
  assert.deepEqual(create.payload.knotsU, [0, 1])
  assert.deepEqual(create.payload.multiplicitiesU, [3, 3])
  assert.deepEqual(create.payload.knotsV, [0, 1])
  assert.deepEqual(create.payload.multiplicitiesV, [3, 3])
  assert.equal(create.payload.closedU, false)
  // 不手填节点：参数里没有 knots 字段透传。
  assert.equal('knots' in create.payload, false)

  // 缺省次数 2（3×3 极点）
  const defaults = await call(byName, 'cad.create_nurbs_surface', { poles: NURBS_POLES })
  assert.equal(defaults.ok, true)
  // 极点少于 2×2 / 次数超过极点数 → 语义错误，不发请求
  const before = session.calls.length
  const bad = await call(byName, 'cad.create_nurbs_surface', { poles: [[[0, 0, 0]]] })
  assert.equal(bad.ok, false)
  assert.equal(session.calls.length, before, '非法参数不应发 create 请求')
})

test('P293 cad.edit_surface_poles：整批写极点、一条 undo，越界/不存在明确报错', async () => {
  const session = createMockSession({
    document: makeDocument([nurbsSurfaceObject()], { surface: 1 }),
  })
  const { byName } = table({ session })
  const result = await call(byName, 'cad.edit_surface_poles', {
    objectId: 'sf-1',
    moves: [
      { u: 1, v: 1, point: [1, 1, 5] },
      { u: 2, v: 2, point: [2, 2, 5] },
    ],
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.value.objectId, 'sf-1')
  assert.equal(result.value.moved, 2)
  const update = session.calls.find((entry) => entry.method === 'update')
  assert.ok(update !== undefined)
  assert.equal(update.id, 'sf-1')
  assert.deepEqual(update.patch.poles[1][1], [1, 1, 5])
  assert.deepEqual(update.patch.poles[2][2], [2, 2, 5])
  // 未动的极点保持不变（整体替换但只改给定下标）
  assert.deepEqual(update.patch.poles[0][0], [0, 0, 0])

  // 下标越界：整批拒绝，不发 update
  const before = session.calls.length
  const outOfRange = await call(byName, 'cad.edit_surface_poles', {
    objectId: 'sf-1',
    moves: [{ u: 9, v: 9, point: [0, 0, 0] }],
  })
  assert.equal(outOfRange.ok, false)
  assert.equal(session.calls.length, before)
  // 不存在的对象 / 非 NURBS 对象
  const missing = await call(byName, 'cad.edit_surface_poles', {
    objectId: 'sf-9',
    moves: [{ u: 0, v: 0, point: [0, 0, 0] }],
  })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /不存在/)
  // 空 moves
  const empty = await call(byName, 'cad.edit_surface_poles', { objectId: 'sf-1', moves: [] })
  assert.equal(empty.ok, false)
})

function makeTwoQuadDoc() {
  // 2 个共享边 [1,2] 的相邻四边面：[0,1,2,3] 与 [1,4,5,2]
  const positions = Float32Array.from([
    0, 0, 0,
    1, 0, 0,
    1, 1, 0,
    0, 1, 0,
    2, 0, 0,
    2, 1, 0,
  ])
  const indices = Uint32Array.from([0, 1, 2, 0, 2, 3, 1, 4, 5, 1, 5, 2])
  const faceOffsets = Uint32Array.from([0, 4, 8])
  const faceVertices = Uint32Array.from([0, 1, 2, 3, 1, 4, 5, 2])
  const encoded = encodeMeshGeometry(positions, indices)
  const poly = encodeMeshPolyGeometry(faceOffsets, faceVertices, indices)
  return makeDocument(
    [
      {
        kind: 'mesh',
        id: 'ms-poly-1',
        layerId: 'ly-1',
        vertexCount: 6,
        triangleCount: 4,
        ...encoded,
        poly,
      },
      {
        kind: 'mesh',
        id: 'ms-poly-2',
        layerId: 'ly-1',
        vertexCount: 6,
        triangleCount: 4,
        ...encoded,
        poly,
      },
    ],
    { mesh: 2 },
  )
}

test('ADR-0069 M4 多边形网格 AI 工具：面表摘要、挤出/合并/劈面/环切/坍缩/炸开及布尔可选 quadRemesh', async () => {
  const doc = makeTwoQuadDoc()
  const session = createMockSession({ document: doc })
  const meshSession = createMockMeshSession()
  const { byName } = table({ session, meshSession })

  const info = await call(byName, 'cad.mesh_poly_info', {
    objectId: 'ms-poly-1',
    includeFaces: true,
  })
  assert.equal(info.ok, true)
  assert.equal(info.value.hasPoly, true)
  assert.equal(info.value.poly.faceCount, 2)
  assert.equal(info.value.poly.quadCount, 2)
  assert.equal(info.value.poly.polyEdgeCount, 7)
  assert.equal(info.value.faces.length, 2)
  assert.match(info.value.capabilitySummary, /多边形网格能力/)

  const extrude = await call(byName, 'cad.mesh_extrude_face', {
    objectId: 'ms-poly-1',
    faceIndices: [0],
    distance: 0.5,
  })
  assert.equal(extrude.ok, true, JSON.stringify(extrude))
  assert.equal(extrude.value.op, 'extrude_face')
  assert.equal(extrude.value.quadCount, 6)

  const merge = await call(byName, 'cad.mesh_merge_faces', {
    objectId: 'ms-poly-1',
    faceIndices: [0, 1],
  })
  assert.equal(merge.ok, true, JSON.stringify(merge))
  assert.equal(merge.value.op, 'merge_faces')
  assert.equal(merge.value.faceCount, 1)
  assert.equal(merge.value.nGonCount, 1)

  const split = await call(byName, 'cad.mesh_split_face', {
    objectId: 'ms-poly-1',
    faceIndex: 0,
    vertices: [0, 2],
  })
  assert.equal(split.ok, true, JSON.stringify(split))
  assert.equal(split.value.faceCount, 3)

  const loop = await call(byName, 'cad.mesh_loop_cut', {
    objectId: 'ms-poly-1',
    edge: [0, 3],
    factor: 0.5,
  })
  assert.equal(loop.ok, true, JSON.stringify(loop))
  assert.equal(loop.value.quadCount, 4)

  const collapse = await call(byName, 'cad.mesh_collapse_edge', {
    objectId: 'ms-poly-1',
    edge: [0, 3],
  })
  assert.equal(collapse.ok, true, JSON.stringify(collapse))
  assert.equal(collapse.value.op, 'collapse_edge')

  const explode = await call(byName, 'cad.mesh_explode', {
    objectId: 'ms-poly-1',
    byFaces: true,
  })
  assert.equal(explode.ok, true, JSON.stringify(explode))
  assert.equal(explode.value.count, 2)

  // 布尔传 quadRemesh=true 时透传选项；不传保持 3 参数
  await call(byName, 'cad.mesh_boolean', {
    idA: 'ms-poly-1',
    idB: 'ms-poly-2',
    op: 'union',
    quadRemesh: true,
  })
  const boolCall = meshSession.calls.find((c) => c.method === 'booleanToDocument')
  assert.ok(boolCall !== undefined)
})
