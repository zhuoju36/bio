/**
 * `struct.axis_*` 客户端 AI 工具（ADR-0070 M3）的语义测试。
 *
 * 用**假 fetch / 假 store** 跑生产工具实现，钉住：
 *
 *  - 四个工具名 / namespace / impact / 参数表；
 *  - URL、method、body 与服务端契约一致（GET / POST / PATCH / DELETE）；
 *  - 成功返回 `count / nextAxisId / createdIds / summary / removedId / remaining`；
 *  - `includeCurve:false` 时不带控制点，只给 kind / 摘要；
 *  - 参数错误、服务端 issues、网络失败都是 `{ ok:false, message, issues }`，不抛；
 *  - 写成功后调用 `store.refreshDocument()`，读工具不调用；
 *  - 未打开文档 / 没有 fetch 时给可读错误，且**不发请求**。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { AXES_AI_TOOL_NAMES, createAxesAiTools } from './axes-ai-tools.js'

/** JSON 响应替身。 */
function jsonResponse(body, ok = true, status = ok ? 200 : 422) {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  }
}

/** 假 fetch：记录 URL / method / body，按 handler 返回。 */
function createFetch(handler) {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const call = {
      url: String(url),
      method: init.method ?? 'GET',
      body: typeof init.body === 'string' ? JSON.parse(init.body) : null,
      headers: init.headers ?? {},
    }
    calls.push(call)
    return handler(call)
  }
  return { fetchImpl, calls }
}

/** 假 store：`open:false` 时 workspaceId 与 document 都为空。 */
function createStore({ open = true } = {}) {
  return {
    workspaceId: open ? 'ws-1' : null,
    document: open ? { name: '门式刚架' } : null,
    refreshCount: 0,
    async refreshDocument() {
      this.refreshCount += 1
    },
  }
}

function toolsOf({ store = createStore(), fetchImpl } = {}) {
  const tools = createAxesAiTools({
    store,
    ...(fetchImpl === undefined ? {} : { fetchImpl }),
  })
  return { tools, byName: new Map(tools.map((tool) => [tool.name, tool])), store }
}

async function call(byName, name, args) {
  const tool = byName.get(name)
  assert.ok(tool !== undefined, `没有注册工具 ${name}`)
  return tool.handler(args ?? {})
}

const LINE = { kind: 'line', start: [0, 0, 3.5], end: [6, 0, 3.5] }
const POLYLINE = {
  kind: 'polyline',
  points: [
    [0, 0, 0],
    [6, 0, 0],
    [6, 5, 0],
  ],
}

/* ─────────────────────────── 注册面 ─────────────────────────── */

test('注册面：四个工具名 / namespace / impact / 参数表', () => {
  const { tools } = toolsOf({ fetchImpl: async () => jsonResponse({ ok: true, axes: [] }) })
  assert.deepEqual(
    tools.map((tool) => tool.name).sort(),
    [
      'struct.axis_create',
      'struct.axis_delete',
      'struct.axis_list',
      'struct.axis_update',
    ],
  )
  assert.deepEqual(AXES_AI_TOOL_NAMES, {
    list: 'struct.axis_list',
    create: 'struct.axis_create',
    update: 'struct.axis_update',
    delete: 'struct.axis_delete',
  })
  for (const tool of tools) {
    assert.equal(tool.namespace, 'struct')
    assert.equal(typeof tool.title, 'string')
    assert.equal(typeof tool.description, 'string')
    assert.equal(typeof tool.handler, 'function')
  }
  const byName = new Map(tools.map((tool) => [tool.name, tool]))
  assert.equal(byName.get('struct.axis_list').impact, 'read')
  for (const name of ['struct.axis_create', 'struct.axis_update', 'struct.axis_delete']) {
    assert.equal(byName.get(name).impact, 'reversible')
  }
  assert.equal(byName.get('struct.axis_list').parameters.includeCurve.type, 'boolean')
  assert.equal(byName.get('struct.axis_create').parameters.axes.type, 'array')
  assert.equal(byName.get('struct.axis_create').parameters.axes.required, true)
  assert.equal(byName.get('struct.axis_update').parameters.id.required, true)
  assert.equal(byName.get('struct.axis_update').parameters.patch.type, 'object')
  assert.equal(byName.get('struct.axis_delete').parameters.id.integer, true)
})

/* ─────────────────────────── list ─────────────────────────── */

test('axis_list：GET /api/struct/axes，返回 count / nextAxisId / 曲线或摘要', async () => {
  const { fetchImpl, calls } = createFetch(() =>
    jsonResponse({
      ok: true,
      nextAxisId: 4,
      axes: [
        { id: 1, name: 'A1', visible: true, curve: LINE },
        { id: 2, visible: false, curve: POLYLINE },
      ],
    }),
  )
  const { byName, store } = toolsOf({ fetchImpl })

  const full = await call(byName, 'struct.axis_list', {})
  assert.equal(full.ok, true)
  assert.equal(full.count, 2)
  assert.equal(full.nextAxisId, 4)
  assert.equal(full.axes[0].kind, 'line')
  assert.deepEqual(full.axes[0].curve, LINE)
  assert.equal(full.axes[1].visible, false)
  // 读工具不刷新文档快照。
  assert.equal(store.refreshCount, 0)

  const summary = await call(byName, 'struct.axis_list', { includeCurve: false })
  assert.equal(summary.count, 2)
  assert.equal('curve' in summary.axes[0], false, 'includeCurve=false 不返回完整曲线')
  assert.deepEqual(summary.axes[0].curveSummary, { kind: 'line', pointCount: 2 })
  assert.equal('start' in summary.axes[1].curveSummary, false)
  assert.equal(summary.axes[1].curveSummary.pointCount, 3)

  assert.equal(calls.length, 2)
  for (const request of calls) {
    assert.equal(request.url, '/api/struct/axes')
    assert.equal(request.method, 'GET')
    assert.equal(request.headers.accept, 'application/json')
  }
})

test('axis_list：服务端失败透传 issues 原文', async () => {
  const issues = [
    { code: 'document-missing', message: '还没有打开项目文档。', field: 'document', severity: 'error' },
  ]
  const { fetchImpl } = createFetch(() => jsonResponse({ ok: false, issues }, false, 400))
  const { byName } = toolsOf({ fetchImpl })
  const result = await call(byName, 'struct.axis_list', {})
  assert.equal(result.ok, false)
  assert.match(result.message, /还没有打开项目文档/)
  assert.deepEqual(result.issues, issues)
  assert.equal(result.status, 400)
})

/* ─────────────────────────── create ─────────────────────────── */

test('axis_create：POST 批量追加，转发 name/curve/visible，成功后刷新', async () => {
  const { fetchImpl, calls } = createFetch(() =>
    jsonResponse({
      ok: true,
      createdIds: [7, 8],
      nextAxisId: 9,
      axes: [
        { id: 7, name: 'A7', visible: true, curve: LINE },
        { id: 8, name: 'A8', visible: false, curve: POLYLINE },
      ],
    }),
  )
  const { byName, store } = toolsOf({ fetchImpl })
  const result = await call(byName, 'struct.axis_create', {
    axes: [
      { name: 'A7', curve: LINE },
      { name: 'A8', curve: POLYLINE, visible: false },
    ],
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.createdIds, [7, 8])
  assert.equal(result.nextAxisId, 9)
  assert.equal(result.summary.count, 2)
  assert.equal(result.summary.axes[1].kind, 'polyline')
  assert.equal(store.refreshCount, 1, '写成功后必须重读文档快照')

  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/api/struct/axes')
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].headers['content-type'], 'application/json')
  assert.deepEqual(calls[0].body, {
    axes: [
      { name: 'A7', curve: LINE },
      { name: 'A8', curve: POLYLINE, visible: false },
    ],
  })
})

test('axis_create：服务端 422 issues 原文返回，不伪造成功、不刷新', async () => {
  const issues = [
    {
      code: 'axis-curve-invalid',
      message: 'axes[0].curve 不合法：直线端点重合。',
      field: 'axes[0].curve',
      severity: 'error',
    },
  ]
  const { fetchImpl } = createFetch(() => jsonResponse({ ok: false, issues }, false, 422))
  const { byName, store } = toolsOf({ fetchImpl })
  const result = await call(byName, 'struct.axis_create', {
    axes: [{ curve: { kind: 'line', start: [0, 0, 0], end: [0, 0, 0] } }],
  })
  assert.equal(result.ok, false)
  assert.match(result.message, /直线端点重合/)
  assert.deepEqual(result.issues, issues)
  assert.equal(store.refreshCount, 0)
})

test('axis_create：空数组 / 曲线不是对象在本地拒绝，不发请求', async () => {
  const { fetchImpl, calls } = createFetch(() => jsonResponse({ ok: true, createdIds: [] }))
  const { byName, store } = toolsOf({ fetchImpl })

  const empty = await call(byName, 'struct.axis_create', { axes: [] })
  assert.equal(empty.ok, false)
  assert.match(empty.message, /至少需要 1 条轴线/)

  const badCurve = await call(byName, 'struct.axis_create', { axes: [{ curve: 'line' }] })
  assert.equal(badCurve.ok, false)
  assert.match(badCurve.message, /axes\[0\]\.curve/)

  assert.equal(calls.length, 0, '参数问题不能打服务端')
  assert.equal(store.refreshCount, 0)
})

/* ─────────────────────────── update ─────────────────────────── */

test('axis_update：PATCH /api/struct/axes/:id，返回更新后摘要并刷新', async () => {
  const { fetchImpl, calls } = createFetch(() =>
    jsonResponse({
      ok: true,
      axis: { id: 3, name: 'B3', visible: false, curve: LINE },
      nextAxisId: 4,
    }),
  )
  const { byName, store } = toolsOf({ fetchImpl })
  const result = await call(byName, 'struct.axis_update', {
    id: 3,
    patch: { name: 'B3', visible: false },
  })
  assert.equal(result.ok, true)
  assert.equal(result.axis.id, 3)
  assert.equal(result.axis.name, 'B3')
  assert.equal(result.axis.visible, false)
  assert.equal(store.refreshCount, 1)

  assert.equal(calls[0].url, '/api/struct/axes/3')
  assert.equal(calls[0].method, 'PATCH')
  assert.deepEqual(calls[0].body, { name: 'B3', visible: false })
})

test('axis_update：空 patch / 非正整数 id / 不在文档里的 id 都是领域失败', async () => {
  const { fetchImpl, calls } = createFetch(() =>
    jsonResponse({ ok: false, issues: [{ code: 'axis-not-found', message: '轴线 id 9 不在当前文档中。', field: 'id', severity: 'error' }] }, false, 404),
  )
  const { byName } = toolsOf({ fetchImpl })

  const empty = await call(byName, 'struct.axis_update', { id: 1, patch: {} })
  assert.equal(empty.ok, false)
  assert.match(empty.message, /patch 不能为空/)

  const badId = await call(byName, 'struct.axis_update', { id: '1', patch: { name: 'x' } })
  assert.equal(badId.ok, false)
  assert.match(badId.message, /id/)

  assert.equal(calls.length, 0)
  const missing = await call(byName, 'struct.axis_update', { id: 9, patch: { name: 'x' } })
  assert.equal(missing.ok, false)
  assert.deepEqual(missing.issues, [
    { code: 'axis-not-found', message: '轴线 id 9 不在当前文档中。', field: 'id', severity: 'error' },
  ])
  assert.equal(calls.length, 1)
})

/* ─────────────────────────── delete ─────────────────────────── */

test('axis_delete：DELETE /api/struct/axes/:id，返回 removedId / remaining 并刷新', async () => {
  const { fetchImpl, calls } = createFetch(() =>
    jsonResponse({
      ok: true,
      removedId: 3,
      nextAxisId: 4,
      axes: [{ id: 1, curve: LINE }],
    }),
  )
  const { byName, store } = toolsOf({ fetchImpl })
  const result = await call(byName, 'struct.axis_delete', { id: 3 })
  assert.equal(result.ok, true)
  assert.equal(result.removedId, 3)
  assert.equal(result.remaining, 1)
  assert.deepEqual(result.remainingIds, [1])
  assert.equal(store.refreshCount, 1)

  assert.equal(calls[0].url, '/api/struct/axes/3')
  assert.equal(calls[0].method, 'DELETE')
  assert.equal(calls[0].body, null)
})

/* ─────────────────────────── 降级 / 错误 ─────────────────────────── */

test('未打开文档：四条工具都返回可读错误，且不发请求', async () => {
  const { fetchImpl, calls } = createFetch(() => jsonResponse({ ok: true, axes: [] }))
  const { byName } = toolsOf({ store: createStore({ open: false }), fetchImpl })
  for (const [name, args] of [
    ['struct.axis_list', {}],
    ['struct.axis_create', { axes: [{ curve: LINE }] }],
    ['struct.axis_update', { id: 1, patch: { name: 'x' } }],
    ['struct.axis_delete', { id: 1 }],
  ]) {
    const result = await call(byName, name, args)
    assert.equal(result.ok, false, `${name} 应失败`)
    assert.match(result.message, /尚未打开文档/, `${name} 应给可读原因`)
  }
  assert.equal(calls.length, 0)
})

test('没有 fetch：返回可读错误，不抛', async () => {
  const { byName } = toolsOf({ fetchImpl: null })
  const result = await call(byName, 'struct.axis_list', {})
  assert.equal(result.ok, false)
  assert.match(result.message, /没有 fetch/)
})

test('网络失败：返回 { ok:false, message }，不抛', async () => {
  const fetchImpl = async () => {
    throw new Error('ECONNREFUSED')
  }
  const { byName } = toolsOf({ fetchImpl })
  const result = await call(byName, 'struct.axis_list', {})
  assert.equal(result.ok, false)
  assert.match(result.message, /ECONNREFUSED|读取轴线失败/)
  assert.deepEqual(result.issues, [])
})
