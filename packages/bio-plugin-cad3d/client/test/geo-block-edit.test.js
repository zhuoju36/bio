/**
 * 块定义编辑（P251/B3）的客户端纯逻辑测试。
 *
 * 覆盖决策点：
 *  - 命令启用判据：块编辑中创建/插入/炸开/变换都被同一条原因挡住；
 *  - 会话 open/save/cancel 的 URL/body/状态替换；
 *  - blockEdit 会话态只信服务端响应，保存失败不丢编辑态。
 */

import { normalizeLegacyObjects } from './curve-fixtures.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  blockCancelEditReason,
  blockCreateReason,
  blockEditDefinitionReason,
  blockExplodeReason,
  blockInsertReason,
  blockSaveEditReason,
  BLOCK_COMMAND_IDS,
} from '../geo-block-commands.js'
import { createGeoSession, GEO_ENDPOINTS } from '../geo-session.js'

const LAYER = { id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }

function blockDocument() {
  return {
    format: 'bio-arch',
    version: 4,
    units: 'm',
    tolerance: 1e-6,
    layers: [LAYER],
    currentLayerId: LAYER.id,
    counters: { point: 0, curve: 1, surface: 0, mesh: 0, annotation: 0, block: 1, layer: 1 },
    objects: normalizeLegacyObjects([
      {
        kind: 'block-definition',
        id: 'blk-1',
        layerId: LAYER.id,
        name: '窗',
        objects: [{ kind: 'line', id: 'cv-1', layerId: LAYER.id, start: [0, 0, 0], end: [2, 0, 0] }],
      },
    ]),
  }
}

function editDocument() {
  return {
    ...blockDocument(),
    objects: normalizeLegacyObjects([{ kind: 'line', id: 'cv-1', layerId: LAYER.id, start: [0, 0, 0], end: [3, 0, 0] }]),
    counters: { point: 0, curve: 1, surface: 0, mesh: 0, annotation: 0, block: 0, layer: 1 },
  }
}

const HISTORY = { canUndo: false, canRedo: false, depth: 0 }

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body
    },
  }
}

function mockFetch(routes) {
  const calls = []
  const fetchImpl = async (path, init = {}) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ path, method: init.method ?? 'GET', body })
    const handler = routes[path]
    if (handler === undefined) {
      return response(404, { ok: false, error: { code: 'geo-unknown-route', message: path } })
    }
    return handler({ path, method: init.method ?? 'GET', body })
  }
  return { fetchImpl, calls }
}

function stateFor(overrides = {}) {
  return {
    loaded: true,
    busy: false,
    blockEdit: null,
    document: blockDocument(),
    ...overrides,
  }
}

test('命令判据：块编辑中创建/插入/炸开/变换都被同一条原因挡住', () => {
  const editing = stateFor({ blockEdit: { definitionId: 'blk-1', name: '窗', layerId: 'ly-1', objectCount: 1 } })
  for (const reason of [blockCreateReason, blockInsertReason, blockExplodeReason]) {
    assert.match(String(reason(editing)), /正在编辑块定义「窗」/)
  }
  assert.match(String(blockEditDefinitionReason(editing)), /正在编辑块定义/)
  assert.equal(blockSaveEditReason(editing), null)
  assert.equal(blockCancelEditReason(editing), null)
})

test('命令判据：未编辑时打开定义要求有定义；保存/取消要求正在编辑', () => {
  const empty = { ...stateFor(), document: { ...blockDocument(), objects: normalizeLegacyObjects([]) } }
  assert.match(String(blockEditDefinitionReason(empty)), /还没有块定义/)
  assert.equal(blockEditDefinitionReason(stateFor()), null)
  assert.match(String(blockSaveEditReason(stateFor())), /不在块编辑模式/)
  assert.match(String(blockCancelEditReason(stateFor())), /不在块编辑模式/)
  assert.equal(BLOCK_COMMAND_IDS.editDefinition, 'cad3d.block.editDefinition')
  assert.equal(BLOCK_COMMAND_IDS.saveEdit, 'cad3d.block.saveEdit')
  assert.equal(BLOCK_COMMAND_IDS.cancelEdit, 'cad3d.block.cancelEdit')
})

test('会话 openBlockDefinition：POST 带 {id}，成功后文档换成局部几何且 blockEdit 非空', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, { ok: true, document: blockDocument(), history: { ...HISTORY, depth: 2 } }),
    [GEO_ENDPOINTS.blockEditOpen]: ({ body }) => {
      assert.deepEqual(body, { id: 'blk-1' })
      return response(200, {
        ok: true,
        document: editDocument(),
        history: HISTORY,
        blockEdit: { definitionId: 'blk-1', name: '窗', layerId: 'ly-1', objectCount: 1 },
      })
    },
  })
  const session = createGeoSession({ fetchImpl })
  assert.equal((await session.load()).ok, true)
  const result = await session.openBlockDefinition('blk-1')
  assert.equal(result.ok, true)
  assert.equal(result.blockEdit?.definitionId, 'blk-1')
  assert.equal(session.getState().blockEdit?.objectCount, 1)
  assert.equal(session.getState().document.objects.length, 1)
  assert.equal(session.getState().document.objects[0].controlPoints[1][0], 3)
  assert.deepEqual(
    calls.map((call) => call.path),
    ['/api/geo/state', '/api/geo/block/edit/open'],
  )
})

test('会话 saveBlockEdit：带 {name}；成功后回到真实文档并清空 blockEdit', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, { ok: true, document: blockDocument(), history: { ...HISTORY, depth: 1 } }),
    [GEO_ENDPOINTS.blockEditOpen]: () =>
      response(200, {
        ok: true,
        document: editDocument(),
        history: HISTORY,
        blockEdit: { definitionId: 'blk-1', name: '窗', layerId: 'ly-1', objectCount: 1 },
      }),
    [GEO_ENDPOINTS.blockEditSave]: ({ body }) => {
      assert.deepEqual(body, { name: '门' })
      return response(200, {
        ok: true,
        document: blockDocument(),
        history: { canUndo: true, canRedo: false, depth: 2, undoLabel: '编辑块定义' },
        blockEdit: null,
        definitionId: 'blk-1',
        name: '门',
        objectCount: 1,
      })
    },
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  await session.openBlockDefinition('blk-1')
  const result = await session.saveBlockEdit('门')
  assert.equal(result.ok, true)
  assert.equal(result.name, '门')
  assert.equal(session.getState().blockEdit, null)
  assert.equal(session.getState().history.undoLabel, '编辑块定义')
  assert.deepEqual(calls.at(-1).body, { name: '门' })
  assert.equal(calls.at(-1).path, '/api/geo/block/edit/save')
})

test('保存失败响应：保持编辑态与编辑中文档，原文透出', async () => {
  const { fetchImpl } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, { ok: true, document: blockDocument(), history: { ...HISTORY, depth: 1 } }),
    [GEO_ENDPOINTS.blockEditOpen]: () =>
      response(200, {
        ok: true,
        document: editDocument(),
        history: HISTORY,
        blockEdit: { definitionId: 'blk-1', name: '窗', layerId: 'ly-1', objectCount: 1 },
      }),
    [GEO_ENDPOINTS.blockEditSave]: () =>
      response(422, {
        ok: false,
        error: { code: 'geo-invalid-document', message: '块名校验未通过' },
        document: editDocument(),
        history: HISTORY,
        blockEdit: { definitionId: 'blk-1', name: '窗', layerId: 'ly-1', objectCount: 1 },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  await session.openBlockDefinition('blk-1')
  const result = await session.saveBlockEdit('重复名')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'geo-invalid-document')
  assert.match(result.message, /块名/)
  // 失败没有 applyDocument：状态仍停在编辑中的文档与编辑会话。
  assert.equal(session.getState().blockEdit?.definitionId, 'blk-1')
  assert.equal(session.getState().document.objects[0].controlPoints[1][0], 3)
})

test('取消块编辑：POST /block/edit/cancel，回到真实文档、不产生 undo', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, { ok: true, document: blockDocument(), history: { ...HISTORY, depth: 1 } }),
    [GEO_ENDPOINTS.blockEditOpen]: () =>
      response(200, {
        ok: true,
        document: editDocument(),
        history: HISTORY,
        blockEdit: { definitionId: 'blk-1', name: '窗', layerId: 'ly-1', objectCount: 1 },
      }),
    [GEO_ENDPOINTS.blockEditCancel]: () =>
      response(200, {
        ok: true,
        document: blockDocument(),
        history: { ...HISTORY, depth: 1 },
        blockEdit: null,
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  await session.openBlockDefinition('blk-1')
  const result = await session.cancelBlockEdit()
  assert.equal(result.ok, true)
  assert.equal(session.getState().blockEdit, null)
  assert.equal(session.getState().history.depth, 1)
  assert.equal(calls.at(-1).path, '/api/geo/block/edit/cancel')
})

test('未进入块编辑时 save/cancel 不发请求', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () => response(200, { ok: true, document: blockDocument(), history: HISTORY }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  const before = calls.length
  const saved = await session.saveBlockEdit()
  const cancelled = await session.cancelBlockEdit()
  assert.equal(saved.ok, false)
  assert.equal(cancelled.ok, false)
  assert.equal(calls.length, before)
})
