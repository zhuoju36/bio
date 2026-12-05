/**
 * M8/P185：脚本事务与 AI 工具调用的客户端契约测试（Node + mock fetch，不加载 three/DOM）。
 *
 * 重点钉住：
 *  - `/api/geo/script` / `/api/geo/ai/tools` / `/api/geo/ai/call` 的路径/method/body；
 *  - 脚本成功后用响应文档整体替换，失败保留当前文档（零写入语义）；
 *  - destructive 的 confirm 原样提交，服务端 409 `geo-confirm-required` 原文透出；
 *  - 对话框的纯函数（脚本 JSON / 参数 JSON / 结果摘要）可单测且能失败。
 */

import { normalizeLegacyObjects } from './curve-fixtures.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  formatAiCallSummary,
  parseAiArgsText,
  parseScriptText,
} from '../geo-dialogs.js'
import { createGeoSession, GEO_ENDPOINTS } from '../geo-session.js'

function documentWith(objects) {
  return {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: { point: objects.filter((object) => object.kind === 'point').length, curve: 0, surface: 0, mesh: 0, layer: 1 },
    objects,
  }
}

const EMPTY_DOCUMENT = documentWith([])
const POINT_DOCUMENT = documentWith([{ kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [3, 4, 0] }])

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
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ path, method: init.method ?? 'GET', body, headers: init.headers })
    const handler = routes[path]
    if (handler === undefined) {
      return response(404, { ok: false, error: { code: 'geo-not-found', message: `没有 ${path}` } })
    }
    return handler({ path, method: init.method ?? 'GET', body })
  }
  return { fetchImpl, calls }
}

const HISTORY = { canUndo: true, canRedo: false, depth: 1, undoLabel: '运行几何脚本' }

async function loadedSession(routes) {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, { ok: true, document: POINT_DOCUMENT, history: { canUndo: false, canRedo: false, depth: 0 } }),
    ...routes,
  })
  const session = createGeoSession({ fetchImpl })
  const loaded = await session.load()
  assert.equal(loaded.ok, true)
  return { session, calls }
}

test('端点：脚本与 AI 工具的路由常量与服务端契约一致', () => {
  assert.equal(GEO_ENDPOINTS.script, '/api/geo/script')
  assert.equal(GEO_ENDPOINTS.aiTools, '/api/geo/ai/tools')
  assert.equal(GEO_ENDPOINTS.aiCall, '/api/geo/ai/call')
})

test('script：POST {actions}，成功用响应文档替换并返回 ids/results', async () => {
  const { session, calls } = await loadedSession({
    [GEO_ENDPOINTS.script]: () =>
      response(200, {
        ok: true,
        document: documentWith([
          { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [3, 4, 0] },
          { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [5, 0, 0] },
        ]),
        history: HISTORY,
        ids: ['pt-2'],
        results: [{ op: 'create', ids: ['pt-2'] }],
      }),
  })

  const actions = [{ op: 'create', objects: normalizeLegacyObjects([{ kind: 'point', point: [5, 0, 0] }]) }]
  const result = await session.script(actions)
  assert.equal(result.ok, true)
  assert.deepEqual(result.ids, ['pt-2'])
  assert.deepEqual(result.results, [{ op: 'create', ids: ['pt-2'] }])
  assert.equal(calls[1].path, '/api/geo/script')
  assert.equal(calls[1].method, 'POST')
  assert.deepEqual(calls[1].body, { actions })
  assert.equal(session.getState().history.undoLabel, '运行几何脚本')
  assert.equal(session.getState().objectCount, 2)
})

test('script：服务端 422 原文透出，当前文档与历史零变化', async () => {
  const { session } = await loadedSession({
    [GEO_ENDPOINTS.script]: () =>
      response(422, {
        ok: false,
        error: { code: 'geo-invalid-document', message: '线端点重合，不能创建直线。' },
      }),
  })

  const result = await session.script([
    { op: 'create', objects: normalizeLegacyObjects([{ kind: 'line', start: 'pt-1', end: 'pt-1' }]) },
  ])
  assert.equal(result.ok, false)
  assert.equal(result.code, 'geo-invalid-document')
  assert.equal(result.message, '线端点重合，不能创建直线。')
  assert.equal(session.getState().objectCount, 1)
  assert.deepEqual(session.getState().history, { canUndo: false, canRedo: false, depth: 0 })
})

test('script：未加载/空 actions 客户端直接拒绝且零请求', async () => {
  const { session, calls } = await loadedSession({})
  const empty = await session.script([])
  assert.equal(empty.ok, false)
  assert.equal(empty.code, 'geo-invalid-parameter')
  assert.equal(calls.length, 1, '空 actions 不额外发请求')

  const { fetchImpl, calls: coldCalls } = mockFetch({})
  const cold = createGeoSession({ fetchImpl })
  const rejected = await cold.script([{ op: 'delete', ids: ['pt-1'] }])
  assert.equal(rejected.ok, false)
  assert.equal(rejected.code, 'geo-not-loaded')
  assert.equal(coldCalls.length, 0)
})

test('aiTools：GET /api/geo/ai/tools，过滤掉名字/impact/inputSchema 不全的项', async () => {
  const { session, calls } = await loadedSession({
    [GEO_ENDPOINTS.aiTools]: () =>
      response(200, {
        ok: true,
        tools: [
          {
            name: 'cad.get_state',
            description: '读取状态',
            impact: 'read',
            inputSchema: { type: 'object', properties: {}, required: [] },
          },
          {
            name: 'cad.delete_objects',
            description: '删除',
            impact: 'destructive',
            inputSchema: { type: 'object', properties: { ids: { type: 'array' } }, required: ['ids'] },
          },
          { name: 'broken' },
        ],
      }),
  })

  const result = await session.aiTools()
  assert.equal(result.ok, true)
  assert.deepEqual(result.tools.map((tool) => tool.name), ['cad.get_state', 'cad.delete_objects'])
  assert.equal(calls[1].path, '/api/geo/ai/tools')
  assert.equal(calls[1].method, 'GET')
})

test('aiCall：read 工具不带 document 时不改文档，body 带 confirm:false', async () => {
  const { session, calls } = await loadedSession({
    [GEO_ENDPOINTS.aiCall]: () =>
      response(200, {
        ok: true,
        tool: 'cad.get_state',
        summary: { objectCount: 1, byKind: { point: 1 } },
        history: { canUndo: false, canRedo: false, depth: 0 },
      }),
  })

  const result = await session.aiCall('cad.get_state', {}, false)
  assert.equal(result.ok, true)
  assert.equal(result.summary.objectCount, 1)
  assert.deepEqual(calls[1].body, { tool: 'cad.get_state', args: {}, confirm: false })
  assert.equal(session.getState().objectCount, 1)
})

test('aiCall：create 工具成功后用响应文档替换并返回 ids', async () => {
  const { session, calls } = await loadedSession({
    [GEO_ENDPOINTS.aiCall]: () =>
      response(200, {
        ok: true,
        tool: 'cad.create_point',
        ids: ['pt-2'],
        document: documentWith([
          { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [3, 4, 0] },
          { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [0, 0, 0] },
        ]),
        history: { canUndo: true, canRedo: false, depth: 1, undoLabel: '批量创建几何对象' },
      }),
  })

  const result = await session.aiCall('cad.create_point', { point: [0, 0, 0] }, true)
  assert.equal(result.ok, true)
  assert.deepEqual(result.ids, ['pt-2'])
  assert.deepEqual(calls[1].body, {
    tool: 'cad.create_point',
    args: { point: [0, 0, 0] },
    confirm: true,
  })
  assert.equal(session.getState().objectCount, 2)
})

test('aiCall：destructive 未确认 409 geo-confirm-required 原文透出，文档不变', async () => {
  const { session, calls } = await loadedSession({
    [GEO_ENDPOINTS.aiCall]: () =>
      response(409, {
        ok: false,
        error: {
          code: 'geo-confirm-required',
          message: '删除 1 个对象需要确认：pt-1。请在调用参数里传 confirm: true 后重试。',
        },
      }),
  })

  const result = await session.aiCall('cad.delete_objects', { ids: ['pt-1'] }, false)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'geo-confirm-required')
  assert.equal(result.status, 409)
  assert.match(result.message, /pt-1/)
  assert.deepEqual(calls[1].body, {
    tool: 'cad.delete_objects',
    args: { ids: ['pt-1'] },
    confirm: false,
  })
  assert.equal(session.getState().objectCount, 1, '未确认时对象仍在')
})

test('aiCall：参数形状错误客户端直接拒绝且零请求；confirm 非布尔由服务端判', async () => {
  const { session, calls } = await loadedSession({})
  const badTool = await session.aiCall('', {})
  assert.equal(badTool.ok, false)
  const badArgs = await session.aiCall('cad.get_state', [])
  assert.equal(badArgs.ok, false)
  assert.equal(calls.length, 1, '两次非法调用都不发请求')
})

test('parseScriptText：接受 {"actions":[...]} 与裸数组，返回动作数组', () => {
  const wrapped = parseScriptText(
    JSON.stringify({ actions: [{ op: 'create', objects: normalizeLegacyObjects([{ kind: 'point', point: [0, 0, 0] }]) }] }),
  )
  assert.equal(wrapped.ok, true)
  assert.equal(wrapped.actions.length, 1)
  assert.equal(wrapped.actions[0].op, 'create')

  const bare = parseScriptText(JSON.stringify([{ op: 'delete', ids: ['pt-1'] }]))
  assert.equal(bare.ok, true)
  assert.deepEqual(bare.actions, [{ op: 'delete', ids: ['pt-1'] }])
})

test('parseScriptText：空文本/坏 JSON/缺 actions/空 actions/未知 op 都报错', () => {
  assert.match(parseScriptText('').message, /不能为空/)
  assert.match(parseScriptText('{').message, /不是合法 JSON/)
  assert.match(parseScriptText('{}').message, /actions 数组/)
  assert.match(parseScriptText('{"actions":[]}').message, /至少需要一个动作/)
  assert.match(parseScriptText('{"actions":[{"op":"drop"}]}').message, /create\/update\/delete/)
  assert.match(parseScriptText('{"actions":[null]}').message, /必须是对象/)
})

test('parseAiArgsText：空文本按 {}；数组/null/坏 JSON 报错', () => {
  assert.deepEqual(parseAiArgsText(''), { ok: true, args: {} })
  assert.deepEqual(parseAiArgsText('  '), { ok: true, args: {} })
  assert.deepEqual(parseAiArgsText('{"point":[0,0,0]}'), {
    ok: true,
    args: { point: [0, 0, 0] },
  })
  assert.match(parseAiArgsText('[1,2]').message, /不能是数组/)
  assert.match(parseAiArgsText('null').message, /不能是数组/)
  assert.match(parseAiArgsText('{').message, /不是合法 JSON/)
})

test('formatAiCallSummary：按 ids > count > objects > summary > results 给出可读结果', () => {
  assert.equal(
    formatAiCallSummary('cad.create_line', { ids: ['pt-1', 'pt-2', 'cv-1'] }),
    'cad.create_line 完成：3 个对象（pt-1、pt-2、cv-1）。',
  )
  assert.equal(
    formatAiCallSummary('cad.list_objects', { count: 2 }),
    'cad.list_objects 完成：2 个对象。',
  )
  assert.equal(
    formatAiCallSummary('cad.list_objects', { objects: normalizeLegacyObjects([{ id: 'pt-1' }, { id: 'pt-2' }]) }),
    'cad.list_objects 完成：2 个对象。',
  )
  assert.equal(
    formatAiCallSummary('cad.get_state', { summary: { objectCount: 5 } }),
    'cad.get_state 完成：文档共 5 个对象。',
  )
  assert.equal(
    formatAiCallSummary('cad.run_script', { results: [{ ids: ['pt-1'] }, { ids: [] }] }),
    'cad.run_script 完成：2 个动作、1 个对象。',
  )
  assert.equal(formatAiCallSummary('cad.get_state', {}), 'cad.get_state 完成。')
})
