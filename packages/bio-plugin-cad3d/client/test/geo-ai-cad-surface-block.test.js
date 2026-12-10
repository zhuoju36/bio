/**
 * P280：CAD **曲面 / 多重曲面 / 块** AI 工具（阶段 4）的契约测试。
 *
 * 覆盖两层：
 *  1. **工具表 → 会话**（Node，假会话）：按 id 点名时参数校验、选择语义、
 *     调了哪个会话方法、请求体、失败原文是否透传、是否只有一条 undo；
 *  2. **工具表 → HTTP**（真 `createGeoSession` / `createGeoSurfaceSession` /
 *     `createGeoBrepSession` + mock fetch）：钉住 Join / 捕获多重曲面 / 块 / 恢复
 *     修剪实际发出的路径、method 与 body，避免“单测绿、HTTP 契约漂”。
 *
 * 刻意不加载 three/DOM：与 `geo-ai-client-tools.test.js` 同一约定，纯逻辑可单测。
 */

import { normalizeLegacyObjects } from './curve-fixtures.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { GEO_BREP_ENDPOINTS, createGeoBrepSession } from '../geo-brep-session.js'
import { GEO_ENDPOINTS, createGeoSession } from '../geo-session.js'
import { GEO_SURFACE_ENDPOINTS, createGeoSurfaceSession } from '../geo-surface-session.js'
import { createCadClientTools } from '../geo-ai-client-tools.js'

const HISTORY = { canUndo: true, canRedo: false, depth: 1, undoLabel: '创建几何对象' }
const READY_KERNEL = { kernel: { ready: true, busy: false, message: '' }, busy: false }

/** 最小 v2 几何文档。 */
function makeDocument(objects = [], counters = {}) {
  return {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: {
      point: 4,
      curve: 2,
      surface: 4,
      mesh: 0,
      block: 1,
      layer: 1,
      ...counters,
    },
    objects: normalizeLegacyObjects(objects),
  }
}

function point(id, coords) {
  return { kind: 'point', id, layerId: 'ly-1', point: coords }
}

function planarSurface(id, refs = ['pt-1', 'pt-2', 'pt-3']) {
  return { kind: 'planar-surface', id, layerId: 'ly-1', origin: refs[0], u: refs[1], v: refs[2] }
}

function trimmedSurface(id, source, cutters) {
  return { kind: 'trimmed-surface', id, layerId: 'ly-1', source, cutters, keep: 'inside' }
}

function polysurface(id, { faces = 2, area = 4, name = '' } = {}) {
  return {
    kind: 'polysurface',
    id,
    layerId: 'ly-1',
    sources: ['sf-1'],
    brep: { codec: 'occt-brep@1', dataBase64: `BREP-${id}` },
    topology: {
      solid: true,
      faces: Array.from({ length: faces }, () => ({ area: area / faces })),
      edges: [
        { points: [[0, 0, 0], [1, 0, 0]], faceIndices: [0, 1] },
        { points: [[1, 0, 0], [1, 1, 0]], faceIndices: [0, 1] },
      ],
    },
    mesh: {
      positionsBase64: 'AAAA',
      indicesBase64: 'AAAA',
      triangleCount: 2,
      vertexCount: 4,
    },
    area,
    bounds: { min: [0, 0, 0], max: [1, 1, 0] },
    valid: true,
    ...(name === '' ? {} : { name }),
  }
}

function blockDefinition(id, name, objects) {
  return { kind: 'block-definition', id, layerId: 'ly-1', name, objects }
}

function blockInstance(id, definitionId, insert) {
  return { kind: 'block-instance', id, layerId: 'ly-1', definitionId, insert }
}

function snapshotPayload(tag = 'S') {
  return {
    ok: true,
    brep: { codec: 'occt-brep@1', dataBase64: `BREP-${tag}` },
    topology: {
      solid: false,
      faces: [{ area: 2 }, { area: 2 }],
      edges: [{ points: [[0, 0, 0], [1, 0, 0]], faceIndices: [0, 1] }],
    },
    mesh: {
      positionsBase64: 'AAAA',
      indicesBase64: 'AAAA',
      triangleCount: 2,
      vertexCount: 4,
    },
    area: 4,
    bounds: { min: [0, 0, 0], max: [1, 1, 0] },
    valid: true,
  }
}

/** 假几何会话：记录调用，按配置返回成功/失败响应。 */
function createMockSession({
  document = makeDocument(),
  loaded = true,
  createId = 'sf-9',
  createBatchIds = ['sf-11', 'sf-12'],
  scriptIds,
  removeResult,
  blockEdit = null,
  explodeResult,
  openResult,
  saveResult,
  cancelResult,
  recaptureResult,
  undoResult,
} = {}) {
  const calls = []
  let state = {
    document,
    loaded,
    selectedIds: [],
    selectedId: null,
    history: { ...HISTORY },
    blockEdit,
  }
  const session = {
    calls,
    getState: () => state,
    setState(patch) {
      state = { ...state, ...patch }
    },
    setSelection(ids) {
      state = { ...state, selectedIds: [...ids], selectedId: ids[0] ?? null }
    },
    async create(payload) {
      calls.push({ method: 'create', payload })
      return { ok: true, id: createId, document, history: { ...HISTORY } }
    },
    async createBatch(payloads) {
      calls.push({ method: 'createBatch', payloads })
      return { ok: true, ids: [...createBatchIds], document, history: { ...HISTORY } }
    },
    async script(actions) {
      calls.push({ method: 'script', actions })
      const ids =
        scriptIds ??
        actions.flatMap((action) =>
          action.op === 'create'
            ? action.objects.map((object, index) => object.id ?? `sf-${20 + index}`)
            : [],
        )
      return {
        ok: true,
        ids,
        results: actions.map((action) => ({
          op: action.op,
          ids: action.op === 'delete' ? [...(action.ids ?? [])] : [],
        })),
        document,
        history: { ...HISTORY },
      }
    },
    async remove(id) {
      calls.push({ method: 'remove', id })
      return removeResult ?? { ok: true, deleted: id, document, history: { ...HISTORY } }
    },
    async undo() {
      calls.push({ method: 'undo' })
      return undoResult ?? { ok: true, document, history: { ...HISTORY } }
    },
    select(id) {
      calls.push({ method: 'select', id })
      state = { ...state, selectedIds: [id], selectedId: id }
      return id
    },
    async explodeBlock(id) {
      calls.push({ method: 'explodeBlock', id })
      return (
        explodeResult ?? {
          ok: true,
          created: ['cv-7', 'cv-8'],
          deleted: id,
          warnings: [],
          document,
          history: { ...HISTORY },
        }
      )
    },
    async openBlockDefinition(id) {
      calls.push({ method: 'openBlockDefinition', id })
      return (
        openResult ?? {
          ok: true,
          blockEdit: { definitionId: id, name: '块1', objectCount: 1 },
          document,
          history: { ...HISTORY },
        }
      )
    },
    async saveBlockEdit(name) {
      calls.push({ method: 'saveBlockEdit', name })
      return (
        saveResult ?? {
          ok: true,
          definitionId: 'blk-1',
          name: name ?? '块1',
          objectCount: 2,
          document,
          history: { ...HISTORY },
        }
      )
    },
    async cancelBlockEdit() {
      calls.push({ method: 'cancelBlockEdit' })
      return (
        cancelResult ?? { ok: true, document, history: { ...HISTORY } }
      )
    },
    async recapturePolySurface(id, snapshot) {
      calls.push({ method: 'recapturePolySurface', id, snapshot })
      return (
        recaptureResult ?? { ok: true, document, history: { ...HISTORY } }
      )
    },
  }
  return session
}

/** 假曲面会话：chainSteps / ensure。 */
function createMockSurfaceSession({ steps, ensureResult, failChainFor = {} } = {}) {
  const calls = []
  return {
    calls,
    async ensure(objectId, document) {
      calls.push({ method: 'ensure', objectId, document })
      return (
        ensureResult ?? {
          ok: true,
          objectId,
          kernelKind: 'surface',
          kernelId: `surface-${objectId}`,
          surfaceId: `surface-${objectId}`,
          brepId: null,
        }
      )
    },
    async chainSteps(objectId) {
      calls.push({ method: 'chainSteps', objectId })
      if (failChainFor[objectId] !== undefined) return failChainFor[objectId]
      return {
        ok: true,
        objectId,
        steps: steps ?? [{ type: 'surface', spec: { kind: 'planar' } }],
      }
    },
  }
}

/** 假 B-rep 会话：预览/捕获/提取/分割/重建/边圆角。 */
function createMockBrepSession(overrides = {}) {
  const calls = []
  return {
    calls,
    async previewChain(steps) {
      calls.push({ method: 'previewChain', steps })
      return (
        overrides.preview ?? {
          ok: true,
          result: { brepId: 'brep-9', kind: 'sew', area: 8, faceCount: 2, valid: true },
        }
      )
    },
    async buildChain(steps) {
      calls.push({ method: 'buildChain', steps })
      return (
        overrides.buildChain ?? {
          ok: true,
          brepId: 'brep-9',
          result: { brepId: 'brep-9', kind: 'sew', area: 8, faceCount: 2, valid: true },
        }
      )
    },
    async snapshot(body) {
      calls.push({ method: 'snapshot', body })
      return overrides.snapshot ?? snapshotPayload()
    },
    async extractFace(brep, faceIndex) {
      calls.push({ method: 'extractFace', brep, faceIndex })
      return (
        overrides.extractFace ?? {
          ...snapshotPayload(`F${faceIndex}`),
          topology: { solid: false, faces: [{ area: 1 }], edges: [] },
          area: 1,
        }
      )
    },
    async splitFaces(brep, faceGroups) {
      calls.push({ method: 'splitFaces', brep, faceGroups })
      return (
        overrides.splitFaces ?? {
          ok: true,
          parts: faceGroups.map((faceIds, index) => ({
            faceIds,
            ...snapshotPayload(`P${index}`),
            topology: { solid: false, faces: faceIds.map(() => ({ area: 1 })), edges: [] },
            area: faceIds.length,
          })),
        }
      )
    },
    async recaptureSnapshot(brep) {
      calls.push({ method: 'recaptureSnapshot', brep })
      return (
        overrides.recapture ?? {
          ok: true,
          snapshot: {
            ...snapshotPayload('R'),
            topology: { solid: true, faces: [{ area: 2 }], edges: [] },
            area: 2,
          },
        }
      )
    },
    async filletEdges(brep, request) {
      calls.push({ method: 'filletEdges', brep, request })
      return (
        overrides.fillet ?? {
          ok: true,
          snapshot: {
            ...snapshotPayload('FT'),
            topology: { solid: true, faces: [{ area: 2 }], edges: [] },
            area: 2,
            volume: 0.25,
          },
        }
      )
    },
    async dispose(brepId) {
      calls.push({ method: 'dispose', brepId })
      return { ok: true, brepId }
    },
    state() {
      return overrides.state ?? { nativeStatus: { available: true, brepFillet: true } }
    },
  }
}

/** 假原生曲线网会话。 */
function createMockNativeSurfaceSession({ result } = {}) {
  const calls = []
  return {
    calls,
    async networkSurface(spec) {
      calls.push({ method: 'networkSurface', spec })
      return (
        result ?? {
          ok: true,
          snapshot: {
            ...snapshotPayload('N'),
            topology: { solid: false, faces: [{ area: 4 }], edges: [] },
            area: 4,
            mode: 'coons',
            uCurveCount: 2,
            vCurveCount: 2,
          },
        }
      )
    },
  }
}

function table(options) {
  const tools = createCadClientTools(options)
  return {
    tools,
    byName: new Map(tools.map((tool) => [tool.name, tool])),
  }
}

async function call(byName, name, args) {
  const tool = byName.get(name)
  assert.ok(tool, `工具 ${name} 应存在`)
  return tool.handler(args ?? {})
}

/** 一个“全绿”的工具表：两条曲面 + 闭合圆边界 + 多重曲面 + 块定义/实例。 */
function defaultDocument() {
  return makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [4, 0, 0]),
      point('pt-3', [0, 4, 0]),
      point('pt-c', [2, 2, 0]),
      planarSurface('sf-1'),
      planarSurface('sf-2'),
      planarSurface('sf-3'),
      { kind: 'circle', id: 'cv-c', layerId: 'ly-1', center: 'pt-c', normal: [0, 0, 1], radius: 1 },
      { kind: 'line', id: 'cv-a', layerId: 'ly-1', start: 'pt-1', end: 'pt-2' },
      { kind: 'line', id: 'cv-b', layerId: 'ly-1', start: 'pt-3', end: 'pt-2' },
      trimmedSurface('sf-4', 'sf-1', ['cv-c']),
      polysurface('sf-5'),
      blockDefinition('blk-1', '块1', ['sf-1', 'sf-2']),
      blockInstance('bin-1', 'blk-1', [0, 0, 0]),
    ],
  )
}

function greenTable(overrides = {}) {
  const session =
    overrides.session ??
    createMockSession({ document: overrides.document ?? defaultDocument() })
  const surfaceSession = overrides.surfaceSession ?? createMockSurfaceSession()
  const brepSession = overrides.brepSession ?? createMockBrepSession()
  const nativeSurfaceSession = overrides.nativeSurfaceSession ?? createMockNativeSurfaceSession()
  const { tools, byName } = table({
    session,
    surfaceSession,
    brepSession,
    nativeSurfaceSession,
    getKernelState: () => READY_KERNEL,
    getNativeSurfaceState: () => ({ status: { available: true, surfaceNetwork: true } }),
    ...overrides.options,
  })
  return { session, surfaceSession, brepSession, nativeSurfaceSession, tools, byName }
}

/* ───────────────────────── 工具表形状 ───────────────────────── */

test('阶段 4：20 条新工具全部在册且 impact 正确', () => {
  const { byName, tools } = greenTable()
  const names = [
    'cad.join_surfaces',
    'cad.trim_surface_by_curve',
    'cad.untrim_surface',
    'cad.offset_surface',
    'cad.shell_surface',
    'cad.network_surface',
    'cad.fillet_polysurface_edges',
    'cad.get_polysurface',
    'cad.capture_polysurface',
    'cad.extract_polysurface_faces',
    'cad.explode_polysurface',
    'cad.split_polysurface',
    'cad.rebuild_polysurface',
    'cad.list_blocks',
    'cad.create_block',
    'cad.insert_block',
    'cad.explode_block',
    'cad.open_block_definition',
    'cad.save_block_edit',
    'cad.cancel_block_edit',
  ]
  for (const name of names) assert.ok(byName.has(name), `${name} 应注册`)
  assert.equal(byName.get('cad.get_polysurface').impact, 'read')
  assert.equal(byName.get('cad.list_blocks').impact, 'read')
  for (const name of names.filter(
    (entry) => entry !== 'cad.get_polysurface' && entry !== 'cad.list_blocks',
  )) {
    assert.equal(byName.get(name).impact, 'reversible', `${name} 应为 reversible`)
  }
  assert.equal(new Set(tools.map((tool) => tool.name)).size, tools.length)
})

test('参数校验：缺必填零请求拒绝', async () => {
  const { session, byName } = greenTable()
  const missing = await call(byName, 'cad.join_surfaces', {})
  assert.equal(missing.ok, false)
  assert.match(missing.error, /objectIds/)
  assert.deepEqual(session.calls, [])

  const badIndex = await call(byName, 'cad.extract_polysurface_faces', {
    objectId: 'sf-5',
    faceIndices: [0, -1],
  })
  assert.equal(badIndex.ok, false)
  assert.match(badIndex.error, /非负整数/)
  assert.deepEqual(session.calls, [])
})

/* ───────────────────────── 曲面历史编辑 ───────────────────────── */

test('join_surfaces：按 id 拼选择 → 链步骤 + sew 预览 → 一条 create', async () => {
  const { session, surfaceSession, brepSession, byName } = greenTable()
  const result = await call(byName, 'cad.join_surfaces', { objectIds: ['sf-1', 'sf-2'] })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.value.id, 'sf-9')
  assert.equal(result.value.kind, 'joined-surface')
  assert.deepEqual(result.value.sources, ['sf-1', 'sf-2'])
  assert.equal(result.value.area, 8)
  assert.equal(result.value.faceCount, 2)
  assert.deepEqual(
    session.calls.map((entry) => entry.method),
    ['create'],
  )
  assert.deepEqual(session.calls[0].payload, { kind: 'joined-surface', sources: ['sf-1', 'sf-2'] })
  assert.deepEqual(
    surfaceSession.calls.map((entry) => entry.objectId),
    ['sf-1', 'sf-2'],
  )
  const steps = brepSession.calls[0].steps
  assert.equal(steps.at(-1).type, 'sew')
  assert.equal(steps.at(-1).sourceCount, 2)
})

test('join_surfaces：只选 1 个/选到曲线时用命令层同一句话拒绝，零内核请求', async () => {
  const { session, surfaceSession, byName } = greenTable()
  const single = await call(byName, 'cad.join_surfaces', { objectIds: ['sf-1'] })
  assert.equal(single.ok, false)
  assert.match(single.error, /至少需要 2 个曲面/)
  assert.equal(surfaceSession.calls.length, 0)

  const withCurve = await call(byName, 'cad.join_surfaces', { objectIds: ['sf-1', 'cv-a'] })
  assert.equal(withCurve.ok, false)
  assert.match(withCurve.error, /只接受曲面/)
  assert.equal(session.calls.length, 0)
})

test('join_surfaces：内核预览失败原文透传，零写入', async () => {
  const brepSession = createMockBrepSession({
    preview: { ok: false, message: 'sew：两张面在 1e-6 m 容差内不相接' },
  })
  const { session, byName } = greenTable({ brepSession })
  const result = await call(byName, 'cad.join_surfaces', { objectIds: ['sf-1', 'sf-2'] })
  assert.equal(result.ok, false)
  assert.match(result.error, /连接曲面预览失败：sew：两张面/)
  assert.deepEqual(session.calls, [])
})

test('trim_surface_by_curve：闭合边界校验 + keep 枚举 + 预览步骤 → 一条 create', async () => {
  const { session, surfaceSession, brepSession, byName } = greenTable()
  const result = await call(byName, 'cad.trim_surface_by_curve', {
    objectId: 'sf-1',
    cutterIds: ['cv-c'],
    keep: 'inside',
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.value.id, 'sf-9')
  assert.equal(result.value.kind, 'trimmed-surface')
  assert.equal(result.value.source, 'sf-1')
  assert.deepEqual(result.value.cutters, ['cv-c'])
  assert.deepEqual(session.calls[0].payload, {
    kind: 'trimmed-surface',
    source: 'sf-1',
    cutters: ['cv-c'],
    keep: 'inside',
  })
  const steps = brepSession.calls[0].steps
  assert.equal(steps.at(-1).type, 'trim')
  assert.equal(steps.at(-1).keep, 'inside')
  assert.ok(Array.isArray(steps.at(-1).cutters[0].points))
  assert.ok(steps.at(-1).cutters[0].points.length >= 3)

  const badKeep = await call(byName, 'cad.trim_surface_by_curve', {
    objectId: 'sf-1',
    cutterIds: ['cv-c'],
    keep: 'middle',
  })
  assert.equal(badKeep.ok, false)
  assert.match(badKeep.error, /keep 必须是 inside/)

  const openCutter = await call(byName, 'cad.trim_surface_by_curve', {
    objectId: 'sf-1',
    cutterIds: ['cv-a'],
    keep: 'inside',
  })
  assert.equal(openCutter.ok, false)
  assert.match(openCutter.error, /闭合/)
  assert.equal(surfaceSession.calls.filter((entry) => entry.method === 'chainSteps').length, 1)
  assert.equal(session.calls.length, 1)
})

test('untrim_surface：只删修剪面、保留 source，一条 remove', async () => {
  const { session, byName } = greenTable()
  const result = await call(byName, 'cad.untrim_surface', { objectId: 'sf-4' })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(session.calls, [{ method: 'remove', id: 'sf-4' }])
  assert.equal(result.value.deleted, 'sf-4')
  assert.equal(result.value.source, 'sf-1')
  assert.equal(result.value.created, 0)

  const notTrimmed = await call(byName, 'cad.untrim_surface', { objectId: 'sf-1' })
  assert.equal(notTrimmed.ok, false)
  assert.match(notTrimmed.error, /只接受修剪面/)
  assert.equal(session.calls.length, 1)
})

test('offset_surface：距离校验 + offset 链尾 + 一条 create', async () => {
  const { session, brepSession, byName } = greenTable()
  const result = await call(byName, 'cad.offset_surface', { objectId: 'sf-1', distance: 0.5 })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(session.calls[0].payload, {
    kind: 'offset-surface',
    source: 'sf-1',
    distance: 0.5,
  })
  assert.deepEqual(brepSession.calls[0].steps.at(-1), { type: 'offset', distance: 0.5 })
  assert.equal(result.value.kind, 'offset-surface')

  const zero = await call(byName, 'cad.offset_surface', { objectId: 'sf-1', distance: 0 })
  assert.equal(zero.ok, false)
  assert.match(zero.error, /非零有限数/)
  assert.equal(session.calls.length, 1)
})

test('shell_surface：正壁厚 + shell 链尾 + 体积只在有限时返回', async () => {
  const brepSession = createMockBrepSession({
    preview: {
      ok: true,
      result: { brepId: 'brep-9', kind: 'shell', area: 17.2, volume: 0.8, faceCount: 6, valid: true },
    },
  })
  const { session, byName } = greenTable({ brepSession })
  const result = await call(byName, 'cad.shell_surface', { objectId: 'sf-1', thickness: 0.1 })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(session.calls[0].payload, {
    kind: 'shell-surface',
    source: 'sf-1',
    thickness: 0.1,
  })
  assert.equal(result.value.area, 17.2)
  assert.equal(result.value.volume, 0.8)

  const zero = await call(byName, 'cad.shell_surface', { objectId: 'sf-1', thickness: 0 })
  assert.equal(zero.ok, false)
  assert.match(zero.error, /大于 0/)
})

test('network_surface：2 条开放曲线 → 原生会话 → polysurface 一条 create', async () => {
  const { session, nativeSurfaceSession, byName } = greenTable()
  const result = await call(byName, 'cad.network_surface', { curveIds: ['cv-a', 'cv-b'] })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.value.kind, 'polysurface')
  assert.equal(result.value.curveCount, 2)
  assert.equal(nativeSurfaceSession.calls.length, 1)
  const spec = nativeSurfaceSession.calls[0].spec
  assert.equal(spec.curves.length, 2)
  assert.ok(spec.curves[0].length >= 2)
  assert.equal(session.calls[0].payload.kind, 'polysurface')
  assert.equal(session.calls[0].payload.sources.length, 0)
  assert.equal(session.calls[0].payload.valid, true)

  const closed = await call(byName, 'cad.network_surface', { curveIds: ['cv-c', 'cv-a'] })
  assert.equal(closed.ok, false)
  assert.match(closed.error, /闭合|开放/)
  assert.equal(nativeSurfaceSession.calls.length, 1)
})

test('network_surface：能力未握手时返回原文原因，不发原生请求', async () => {
  const { nativeSurfaceSession, byName } = greenTable({
    options: {
      getNativeSurfaceState: () => ({
        status: { available: false, surfaceNetwork: false, reason: '没有 BIO_OCCT_NATIVE_BIN' },
      }),
    },
  })
  const result = await call(byName, 'cad.network_surface', { curveIds: ['cv-a', 'cv-b'] })
  assert.equal(result.ok, false)
  assert.match(result.error, /surfaceNetwork/)
  assert.match(result.error, /BIO_OCCT_NATIVE_BIN/)
  assert.equal(nativeSurfaceSession.calls.length, 0)
})

test('fillet_polysurface_edges：原生能力未声明时如实拒绝，零内核请求', async () => {
  const brepSession = createMockBrepSession({
    state: {
      nativeStatus: { available: false, brepFillet: false, reason: 'sidecar 未声明 filletBrepEdges' },
    },
  })
  const { byName } = greenTable({ brepSession })
  const result = await call(byName, 'cad.fillet_polysurface_edges', {
    objectId: 'sf-5',
    edgeIndices: [0],
    radius: 0.1,
  })
  assert.equal(result.ok, false)
  assert.match(result.error, /brepFillet/)
  assert.match(result.error, /filletBrepEdges/)
  assert.equal(brepSession.calls.length, 0)
})

test('fillet_polysurface_edges：边选择器 + 半径 → 预览成功才写回同一个对象', async () => {
  const { session, brepSession, byName } = greenTable()
  const result = await call(byName, 'cad.fillet_polysurface_edges', {
    objectId: 'sf-5',
    edgeIndices: [0],
    radius: 0.2,
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  const filletCall = brepSession.calls.find((entry) => entry.method === 'filletEdges')
  assert.ok(filletCall, '应调用 filletEdges')
  assert.equal(filletCall.request.radius, 0.2)
  assert.equal(filletCall.request.edgeSelectors.length, 1)
  assert.ok(filletCall.request.edgeSelectors[0].points.length >= 2)
  assert.deepEqual(
    session.calls.map((entry) => entry.method),
    ['recapturePolySurface'],
  )
  assert.equal(session.calls[0].id, 'sf-5')
  assert.equal(result.value.objectId, 'sf-5')
  assert.equal(result.value.edgeCount, 1)

  const badEdge = await call(byName, 'cad.fillet_polysurface_edges', {
    objectId: 'sf-5',
    edgeIndices: [99],
    radius: 0.2,
  })
  assert.equal(badEdge.ok, false)
  assert.match(badEdge.error, /越界/)
})

/* ───────────────────────── 多重曲面 ───────────────────────── */

test('get_polysurface：只读面/边拓扑摘要，不回 B-Rep 字节', async () => {
  const { session, byName } = greenTable()
  const result = await call(byName, 'cad.get_polysurface', { objectId: 'sf-5' })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.value.faceCount, 2)
  assert.equal(result.value.edgeCount, 2)
  assert.equal(result.value.solid, true)
  assert.deepEqual(result.value.edges[0].faceIndices, [0, 1])
  assert.equal(Object.hasOwn(result.value, 'brep'), false)
  assert.deepEqual(session.calls, [])

  const notPoly = await call(byName, 'cad.get_polysurface', { objectId: 'sf-1' })
  assert.equal(notPoly.ok, false)
  assert.match(notPoly.error, /不是多重曲面/)
})

test('capture_polysurface（单张）：ensure 后 snapshot → 一条 create', async () => {
  const surfaceSession = createMockSurfaceSession({
    ensureResult: {
      ok: true,
      objectId: 'sf-1',
      kernelKind: 'surface',
      kernelId: 'surface-1',
      surfaceId: 'surface-1',
      brepId: null,
    },
  })
  const { session, brepSession, byName } = greenTable({ surfaceSession })
  const result = await call(byName, 'cad.capture_polysurface', { objectIds: ['sf-1'] })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.value.kind, 'polysurface')
  assert.deepEqual(brepSession.calls[0], { method: 'snapshot', body: { surfaceId: 'surface-1' } })
  assert.equal(session.calls[0].payload.kind, 'polysurface')
  assert.equal(session.calls[0].payload.sources[0], 'sf-1')
  assert.equal(result.value.faceCount, 2)
})

test('capture_polysurface（多张）：Join 同链 + 临时 brep 捕获后 dispose', async () => {
  const { session, surfaceSession, brepSession, byName } = greenTable()
  const result = await call(byName, 'cad.capture_polysurface', { objectIds: ['sf-1', 'sf-2'] })
  assert.equal(result.ok, true, JSON.stringify(result))
  const chainCall = brepSession.calls.find((entry) => entry.method === 'buildChain')
  assert.ok(chainCall, '应调用 buildChain')
  assert.equal(chainCall.steps.at(-1).type, 'sew')
  assert.deepEqual(brepSession.calls.find((entry) => entry.method === 'snapshot'), {
    method: 'snapshot',
    body: { brepId: 'brep-9' },
  })
  assert.deepEqual(brepSession.calls.at(-1), { method: 'dispose', brepId: 'brep-9' })
  assert.equal(session.calls[0].payload.sources.length, 2)

  const already = await call(byName, 'cad.capture_polysurface', { objectIds: ['sf-5'] })
  assert.equal(already.ok, false)
  assert.match(already.error, /已经是多重曲面/)
})

test('extract_polysurface_faces：逐面捕获 → 一条 createBatch', async () => {
  const { session, brepSession, byName } = greenTable()
  const result = await call(byName, 'cad.extract_polysurface_faces', {
    objectId: 'sf-5',
    faceIndices: [0, 1],
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(
    brepSession.calls.map((entry) => entry.faceIndex),
    [0, 1],
  )
  assert.equal(session.calls.length, 1)
  assert.equal(session.calls[0].method, 'createBatch')
  assert.equal(session.calls[0].payloads.length, 2)
  assert.equal(session.calls[0].payloads[0].sources[0], 'sf-5')
  assert.equal(session.calls[0].payloads[0].editHistory[0].op, 'extract')
  assert.deepEqual(result.value.ids, ['sf-11', 'sf-12'])
})

test('explode_polysurface：逐面捕获 + 同事务删原对象', async () => {
  const { session, byName } = greenTable()
  const result = await call(byName, 'cad.explode_polysurface', { objectIds: ['sf-5'] })
  assert.equal(result.ok, true, JSON.stringify(result))
  const scriptCall = session.calls.find((entry) => entry.method === 'script')
  assert.ok(scriptCall, '应走脚本事务')
  assert.equal(scriptCall.actions[0].op, 'create')
  assert.equal(scriptCall.actions[0].objects.length, 2)
  assert.equal(scriptCall.actions[0].objects[0].sources.length, 0)
  assert.equal(scriptCall.actions[0].objects[0].editHistory[0].op, 'explode')
  assert.deepEqual(scriptCall.actions[1], { op: 'delete', ids: ['sf-5'] })
  assert.equal(result.value.count, 2)
  assert.deepEqual(result.value.sources, ['sf-5'])
})

test('split_polysurface：按面两块 + 全部面拒绝 + 两种输入二选一', async () => {
  const { session, brepSession, byName } = greenTable()
  const result = await call(byName, 'cad.split_polysurface', {
    objectId: 'sf-5',
    faceIndices: [0],
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(brepSession.calls[0].faceGroups, [[0], [1]])
  const scriptCall = session.calls.find((entry) => entry.method === 'script')
  assert.equal(scriptCall.actions[0].objects.length, 2)
  assert.deepEqual(scriptCall.actions[1], { op: 'delete', ids: ['sf-5'] })
  assert.equal(result.value.count, 2)

  const allFaces = await call(byName, 'cad.split_polysurface', {
    objectId: 'sf-5',
    faceIndices: [0, 1],
  })
  assert.equal(allFaces.ok, false)
  assert.match(allFaces.error, /全部 2 张面/)

  const both = await call(byName, 'cad.split_polysurface', {
    objectId: 'sf-5',
    faceIndices: [0],
    edgeIndices: [0],
  })
  assert.equal(both.ok, false)
  assert.match(both.error, /恰好给一种/)

  const neither = await call(byName, 'cad.split_polysurface', { objectId: 'sf-5' })
  assert.equal(neither.ok, false)
  assert.match(neither.error, /恰好给一种/)
})

test('split_polysurface：按边剪开连通分量（两条边在同一对面之间 → 分不开）', async () => {
  const document = makeDocument([
    polysurface('sf-5', { faces: 2 }),
  ])
  // 自造一个“两块面 + 一条共享边”的拓扑：剪这条边应分成两组。
  document.objects[0].topology = {
    solid: true,
    faces: [{ area: 1 }, { area: 1 }],
    edges: [{ points: [[0, 0, 0], [1, 0, 0]], faceIndices: [0, 1] }],
  }
  const { brepSession, byName } = greenTable({ document })
  const result = await call(byName, 'cad.split_polysurface', {
    objectId: 'sf-5',
    edgeIndices: [0],
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(brepSession.calls[0].faceGroups, [[0], [1]])
})

test('rebuild_polysurface：recapture → 写回同一个对象（一条 recapture）', async () => {
  const { session, brepSession, byName } = greenTable()
  const result = await call(byName, 'cad.rebuild_polysurface', { objectId: 'sf-5' })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(brepSession.calls[0], {
    method: 'recaptureSnapshot',
    brep: { codec: 'occt-brep@1', dataBase64: 'BREP-sf-5' },
  })
  assert.deepEqual(
    session.calls.map((entry) => entry.method),
    ['recapturePolySurface'],
  )
  assert.equal(session.calls[0].id, 'sf-5')
  assert.equal(result.value.faceCount, 1)
  assert.equal(result.value.previousFaceCount, 2)
  assert.equal(result.value.faceCountChanged, true)
})

/* ───────────────────────── 块 ───────────────────────── */

test('list_blocks：定义名称/对象数/实例数 + 实例 insert', async () => {
  const { byName } = greenTable()
  const result = await call(byName, 'cad.list_blocks', {})
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.value.definitionCount, 1)
  assert.equal(result.value.instanceCount, 1)
  assert.deepEqual(result.value.definitions[0], {
    id: 'blk-1',
    layerId: 'ly-1',
    name: '块1',
    objectCount: 2,
    instanceCount: 1,
  })
  assert.deepEqual(result.value.instances[0].insert, [0, 0, 0])
  assert.equal(result.value.instances[0].definitionId, 'blk-1')
})

test('create_block（保留）：只建定义，原对象不删', async () => {
  const session = createMockSession({ document: defaultDocument(), createId: 'blk-9' })
  const { byName } = greenTable({ session })
  const result = await call(byName, 'cad.create_block', {
    name: '  新块  ',
    objectIds: ['sf-1', 'sf-2'],
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(session.calls, [
    {
      method: 'create',
      payload: { kind: 'block-definition', name: '新块', objects: normalizeLegacyObjects(['sf-1', 'sf-2']) },
    },
  ])
  assert.equal(result.value.definitionId, 'blk-9')
  assert.equal(result.value.instanceId, null)
  assert.equal(result.value.replaced, false)

  const badName = await call(byName, 'cad.create_block', { name: '   ', objectIds: ['sf-1'] })
  assert.equal(badName.ok, false)
  assert.match(badName.error, /name/)
})

test('create_block（替换）：同一事务建定义+实例并删原对象，id 对账', async () => {
  const session = createMockSession({
    document: defaultDocument(),
    scriptIds: ['blk-2', 'bin-3', 'sf-1', 'sf-2'],
  })
  const { byName } = greenTable({ session })
  const result = await call(byName, 'cad.create_block', {
    name: '块2',
    objectIds: ['sf-1', 'sf-2'],
    replace: true,
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  const scriptCall = session.calls.find((entry) => entry.method === 'script')
  assert.ok(scriptCall, '替换应走脚本事务')
  assert.deepEqual(scriptCall.actions[0].objects[0], {
    kind: 'block-definition',
    name: '块2',
    objects: normalizeLegacyObjects(['sf-1', 'sf-2']),
  })
  assert.deepEqual(scriptCall.actions[0].objects[1], {
    kind: 'block-instance',
    definitionId: 'blk-2',
    insert: [0, 0, 0],
  })
  assert.deepEqual(scriptCall.actions[1], { op: 'delete', ids: ['sf-1', 'sf-2'] })
  assert.equal(result.value.definitionId, 'blk-2')
  assert.equal(result.value.instanceId, 'bin-3')
  assert.equal(result.value.replaced, true)

  const blockInBlock = await call(byName, 'cad.create_block', {
    name: '块3',
    objectIds: ['sf-1', 'blk-1'],
  })
  assert.equal(blockInBlock.ok, false)
  assert.match(blockInBlock.error, /块定义/)
})

test('create_block（替换）：预测 id 与实际不一致时 undo 并报错', async () => {
  // 服务端分配的 id 与 counters.block 预测不一致（并发写入）：工具必须撤销并报错，
  // 不能留下一条引用错定义的实例。
  const session = createMockSession({ document: defaultDocument(), scriptIds: ['sf-77'] })
  const { byName } = greenTable({ session })
  const result = await call(byName, 'cad.create_block', {
    name: '块X',
    objectIds: ['sf-1'],
    replace: true,
  })
  assert.equal(result.ok, false)
  assert.match(result.error, /已撤销/)
  assert.deepEqual(
    session.calls.map((entry) => entry.method),
    ['script', 'undo'],
  )
})

test('insert_block：定义不存在/坏坐标零请求；成功走一条 create', async () => {
  const { session, byName } = greenTable()
  const missing = await call(byName, 'cad.insert_block', {
    definitionId: 'blk-404',
    insert: [1, 2, 3],
  })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /blk-404 不存在/)
  assert.equal(session.calls.length, 0)

  const badPoint = await call(byName, 'cad.insert_block', {
    definitionId: 'blk-1',
    insert: [1, 2],
  })
  assert.equal(badPoint.ok, false)
  assert.match(badPoint.error, /\[x, y, z\]/)
  assert.equal(session.calls.length, 0)

  const result = await call(byName, 'cad.insert_block', {
    definitionId: 'blk-1',
    insert: [1, 2, 3],
    rotation: 90,
    scale: [2, 1, 1],
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(session.calls[0].payload, {
    kind: 'block-instance',
    definitionId: 'blk-1',
    insert: [1, 2, 3],
    rotation: 90,
    scale: [2, 1, 1],
  })
})

test('explode_block：只接受块实例，成功返回 created/deleted/warnings', async () => {
  const { session, byName } = greenTable()
  const notBlock = await call(byName, 'cad.explode_block', { objectId: 'sf-1' })
  assert.equal(notBlock.ok, false)
  assert.match(notBlock.error, /块实例/)
  assert.equal(session.calls.length, 0)

  const result = await call(byName, 'cad.explode_block', { objectId: 'bin-1' })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(session.calls, [{ method: 'explodeBlock', id: 'bin-1' }])
  assert.deepEqual(result.value.ids, ['cv-7', 'cv-8'])
  assert.equal(result.value.deleted, 'bin-1')
  assert.deepEqual(result.value.warnings, [])
})

test('块定义编辑：open → save（改名）/ cancel 的进入与退出', async () => {
  const session = createMockSession({ document: defaultDocument() })
  const { byName } = table({
    session,
    surfaceSession: createMockSurfaceSession(),
    brepSession: createMockBrepSession(),
    getKernelState: () => READY_KERNEL,
  })

  const opened = await call(byName, 'cad.open_block_definition', { definitionId: 'blk-1' })
  assert.equal(opened.ok, true, JSON.stringify(opened))
  assert.equal(opened.value.definitionId, 'blk-1')
  assert.equal(opened.value.blockEdit.definitionId, 'blk-1')
  assert.deepEqual(session.calls.at(-1), { method: 'openBlockDefinition', id: 'blk-1' })

  // 不在块编辑模式时保存/取消都拒绝，且不发请求。
  const noEdit = await call(byName, 'cad.save_block_edit', {})
  assert.equal(noEdit.ok, false)
  assert.match(noEdit.error, /不在块编辑模式/)
  const noCancel = await call(byName, 'cad.cancel_block_edit', {})
  assert.equal(noCancel.ok, false)
  assert.match(noCancel.error, /不在块编辑模式/)

  // 进入编辑态后保存可改名。
  session.setState({ blockEdit: { definitionId: 'blk-1', name: '块1', objectCount: 1 } })
  const saved = await call(byName, 'cad.save_block_edit', { name: ' 新块名 ' })
  assert.equal(saved.ok, true, JSON.stringify(saved))
  assert.deepEqual(session.calls.at(-1), { method: 'saveBlockEdit', name: '新块名' })
  assert.equal(saved.value.name, '新块名')

  session.setState({ blockEdit: { definitionId: 'blk-1', name: '块1', objectCount: 2 } })
  const cancelled = await call(byName, 'cad.cancel_block_edit', {})
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled))
  assert.deepEqual(session.calls.at(-1), { method: 'cancelBlockEdit' })
  assert.equal(cancelled.value.cancelled, true)
})

test('块编辑进行中：块库级写工具拒绝，几何读/定义保存不受影响', async () => {
  const session = createMockSession({
    document: defaultDocument(),
    blockEdit: { definitionId: 'blk-1', name: '块1', objectCount: 1 },
  })
  const { byName } = greenTable({ session })
  const attempts = [
    ['cad.create_block', { name: '嵌套', objectIds: ['sf-1'] }],
    ['cad.insert_block', { definitionId: 'blk-1', insert: [0, 0, 0] }],
    ['cad.explode_block', { objectId: 'bin-1' }],
    ['cad.open_block_definition', { definitionId: 'blk-1' }],
  ]
  for (const [name, args] of attempts) {
    const result = await call(byName, name, args)
    assert.equal(result.ok, false, `${name} 在块编辑中应拒绝`)
    assert.match(result.error, /正在编辑块定义「块1」/)
  }
  assert.deepEqual(session.calls, [])

  // 读工具仍可用，并如实报告正在编辑哪个定义。
  const listed = await call(byName, 'cad.list_blocks', {})
  assert.equal(listed.ok, true)
  assert.equal(listed.value.editing.definitionId, 'blk-1')
})

test('保存块编辑：会话失败原文透传，不伪造成功', async () => {
  const saveResult = {
    ok: false,
    code: 'geo-invalid-document',
    message: '块定义里有 1 个对象引用不存在（sf-9）。',
  }
  const session = createMockSession({ document: defaultDocument(), saveResult })
  session.setState({ blockEdit: { definitionId: 'blk-1', name: '块1', objectCount: 1 } })
  const { byName } = table({ session })
  const result = await call(byName, 'cad.save_block_edit', {})
  assert.equal(result.ok, false)
  assert.equal(result.error, '块定义里有 1 个对象引用不存在（sf-9）。')
})

/* ───────────────────────── HTTP 集成（真会话 + mock fetch） ───────────────────────── */

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      if (body === undefined) throw new Error('no json')
      return body
    },
  }
}

function mockFetch(routes) {
  const calls = []
  const fetchImpl = async (path, init = {}) => {
    let body
    if (typeof init.body === 'string' && init.body !== '') {
      try {
        body = JSON.parse(init.body)
      } catch {
        body = init.body
      }
    }
    calls.push({ path, method: init.method ?? 'GET', body })
    const handler = routes[path]
    if (handler === undefined) {
      return response(404, { ok: false, error: { code: 'geo-not-found', message: `没有 ${path}` } })
    }
    return handler({ path, method: init.method ?? 'GET', body })
  }
  return { fetchImpl, calls }
}

const HTTP_DOCUMENT = makeDocument(
  [
    point('pt-1', [0, 0, 0]),
    point('pt-2', [4, 0, 0]),
    point('pt-3', [0, 4, 0]),
    planarSurface('sf-1'),
    planarSurface('sf-2'),
    trimmedSurface('sf-4', 'sf-1', ['cv-c']),
    blockDefinition('blk-1', '块1', ['sf-1', 'sf-2']),
  ],
  4,
)

const CHAIN_RESULT = {
  brepId: 'brep-1',
  kind: 'sew',
  area: 32,
  faceCount: 2,
  valid: true,
  bounds: { min: [0, 0, 0], max: [4, 4, 0] },
}

async function httpSessions(routes) {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, {
        ok: true,
        document: HTTP_DOCUMENT,
        history: { canUndo: false, canRedo: false, depth: 0 },
      }),
    ...routes,
  })
  const session = createGeoSession({ fetchImpl })
  const loaded = await session.load()
  assert.equal(loaded.ok, true)
  const surfaceSession = createGeoSurfaceSession({ fetchImpl })
  const brepSession = createGeoBrepSession({ fetchImpl })
  return { session, surfaceSession, brepSession, calls }
}

test('HTTP 集成：join_surfaces 发出 surface-spec ×2 → chain → dispose → objects', async () => {
  const { session, surfaceSession, brepSession, calls } = await httpSessions({
    '/api/geo/surface-spec?objectId=sf-1': () =>
      response(200, { ok: true, spec: { kind: 'planar', origin: [0, 0, 0] } }),
    '/api/geo/surface-spec?objectId=sf-2': () =>
      response(200, { ok: true, spec: { kind: 'planar', origin: [4, 0, 0] } }),
    [GEO_BREP_ENDPOINTS.chain]: () => response(200, { ok: true, result: CHAIN_RESULT }),
    [GEO_BREP_ENDPOINTS.dispose]: () => response(200, { ok: true, disposed: true }),
    [GEO_ENDPOINTS.objects]: ({ body }) =>
      response(200, {
        ok: true,
        id: 'sf-9',
        document: {
          ...HTTP_DOCUMENT,
          objects: normalizeLegacyObjects([
            ...HTTP_DOCUMENT.objects,
            { kind: 'joined-surface', id: 'sf-9', layerId: 'ly-1', sources: body.sources },
          ]),
        },
        history: { ...HISTORY },
      }),
  })
  const { byName } = table({
    session,
    surfaceSession,
    brepSession,
    getKernelState: () => READY_KERNEL,
  })
  const result = await call(byName, 'cad.join_surfaces', { objectIds: ['sf-1', 'sf-2'] })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.value.id, 'sf-9')

  const specCalls = calls.filter((entry) => entry.path.startsWith('/api/geo/surface-spec'))
  assert.equal(specCalls.length, 2)
  const chainCall = calls.find((entry) => entry.path === GEO_BREP_ENDPOINTS.chain)
  assert.ok(chainCall)
  assert.equal(chainCall.method, 'POST')
  assert.equal(chainCall.body.steps.at(-1).type, 'sew')
  assert.equal(chainCall.body.steps.at(-1).sourceCount, 2)
  const disposeCall = calls.find((entry) => entry.path === GEO_BREP_ENDPOINTS.dispose)
  assert.deepEqual(disposeCall.body, { brepId: 'brep-1' })
  const createCall = calls.find((entry) => entry.path === GEO_ENDPOINTS.objects)
  assert.equal(createCall.method, 'POST')
  assert.deepEqual(createCall.body, { kind: 'joined-surface', sources: ['sf-1', 'sf-2'] })
})

test('HTTP 集成：capture_polysurface 多张 → chain + snapshot + dispose + objects', async () => {
  const { session, surfaceSession, brepSession, calls } = await httpSessions({
    '/api/geo/surface-spec?objectId=sf-1': () =>
      response(200, { ok: true, spec: { kind: 'planar', origin: [0, 0, 0] } }),
    '/api/geo/surface-spec?objectId=sf-2': () =>
      response(200, { ok: true, spec: { kind: 'planar', origin: [4, 0, 0] } }),
    [GEO_BREP_ENDPOINTS.chain]: () => response(200, { ok: true, result: CHAIN_RESULT }),
    [GEO_BREP_ENDPOINTS.snapshot]: ({ body }) =>
      response(200, {
        ok: true,
        ...snapshotPayload(),
        ...(body.brepId === 'brep-1' ? { brep: { codec: 'occt-brep@1', dataBase64: 'CAPTURED' } } : {}),
      }),
    [GEO_BREP_ENDPOINTS.dispose]: () => response(200, { ok: true, disposed: true }),
    [GEO_ENDPOINTS.objects]: ({ body }) =>
      response(200, {
        ok: true,
        id: 'sf-10',
        document: {
          ...HTTP_DOCUMENT,
          objects: normalizeLegacyObjects([...HTTP_DOCUMENT.objects, { kind: 'polysurface', id: 'sf-10', layerId: 'ly-1', sources: body.sources }]),
        },
        history: { ...HISTORY },
      }),
  })
  const { byName } = table({
    session,
    surfaceSession,
    brepSession,
    getKernelState: () => READY_KERNEL,
  })
  const result = await call(byName, 'cad.capture_polysurface', { objectIds: ['sf-1', 'sf-2'] })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.value.id, 'sf-10')
  const snapshotCall = calls.find((entry) => entry.path === GEO_BREP_ENDPOINTS.snapshot)
  assert.deepEqual(snapshotCall.body, { brepId: 'brep-1' })
  const createCall = calls.find((entry) => entry.path === GEO_ENDPOINTS.objects)
  assert.equal(createCall.body.kind, 'polysurface')
  assert.equal(createCall.body.brep.dataBase64, 'CAPTURED')
  assert.equal(createCall.body.valid, true)
  assert.equal(createCall.body.area, 4)
  assert.deepEqual(createCall.body.sources, ['sf-1', 'sf-2'])
})

test('HTTP 集成：块定义/插入与恢复修剪的实际请求体', async () => {
  const objectResponses = []
  const { session, calls } = await httpSessions({
    [GEO_ENDPOINTS.objects]: ({ body }) => {
      objectResponses.push(body)
      return response(200, {
        ok: true,
        id: body.kind === 'block-definition' ? 'blk-2' : 'bin-2',
        document: HTTP_DOCUMENT,
        history: { ...HISTORY },
      })
    },
    [GEO_ENDPOINTS.delete]: () =>
      response(200, {
        ok: true,
        deleted: 'sf-4',
        document: HTTP_DOCUMENT,
        history: { ...HISTORY },
      }),
  })
  const { byName } = table({ session, getKernelState: () => READY_KERNEL })

  const created = await call(byName, 'cad.create_block', {
    name: '块2',
    objectIds: ['sf-1', 'sf-2'],
  })
  assert.equal(created.ok, true, JSON.stringify(created))
  const inserted = await call(byName, 'cad.insert_block', {
    definitionId: 'blk-1',
    insert: [1, 2, 3],
    rotation: 45,
  })
  assert.equal(inserted.ok, true, JSON.stringify(inserted))
  const untrimmed = await call(byName, 'cad.untrim_surface', { objectId: 'sf-4' })
  assert.equal(untrimmed.ok, true, JSON.stringify(untrimmed))
  assert.equal(untrimmed.value.source, 'sf-1')

  assert.deepEqual(objectResponses[0], {
    kind: 'block-definition',
    name: '块2',
    objects: normalizeLegacyObjects(['sf-1', 'sf-2']),
  })
  assert.deepEqual(objectResponses[1], {
    kind: 'block-instance',
    definitionId: 'blk-1',
    insert: [1, 2, 3],
    rotation: 45,
  })
  const deleteCall = calls.find((entry) => entry.path === GEO_ENDPOINTS.delete)
  assert.deepEqual(deleteCall.body, { id: 'sf-4' })
})

test('HTTP 集成：会话失败原文透传（不折成“操作失败”）', async () => {
  const { session, surfaceSession, brepSession } = await httpSessions({
    '/api/geo/surface-spec?objectId=sf-1': () =>
      response(200, { ok: true, spec: { kind: 'planar', origin: [0, 0, 0] } }),
    '/api/geo/surface-spec?objectId=sf-2': () =>
      response(200, { ok: true, spec: { kind: 'planar', origin: [4, 0, 0] } }),
    [GEO_BREP_ENDPOINTS.chain]: () =>
      response(422, {
        ok: false,
        error: { code: 'brep-sew-failed', message: 'sew：曲面在容差内没有共享边' },
      }),
  })
  const { byName } = table({
    session,
    surfaceSession,
    brepSession,
    getKernelState: () => READY_KERNEL,
  })
  const result = await call(byName, 'cad.join_surfaces', { objectIds: ['sf-1', 'sf-2'] })
  assert.equal(result.ok, false)
  assert.match(result.error, /sew：曲面在容差内没有共享边/)
})
