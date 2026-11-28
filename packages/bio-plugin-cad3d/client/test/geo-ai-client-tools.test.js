/**
 * M8/P189：三维 CAD **客户端 AI 工具表**的契约测试（Node，无 DOM / 无 three）。
 *
 * 重点钉住：
 *  - 工具表 ≥10、全部 `cad.*`、impact 分类与必填参数形状；
 *  - 创建类工具走哪个会话 API、请求体长什么样、返回值是不是只有摘要；
 *  - 删除的 `impact` 必须是 `irreversible`（确认由注册表/AI agent 负责）；
 *  - 参数/语义错误返回 `{ ok:false, error }`，不抛异常、不伪造 id；
 *  - `cad.run_script` 的 actions 原样交给 `session.script()`（即 `/api/geo/script`
 *    的 `{actions}` 请求体）；
 *  - 纯逻辑：在 Node 里没有 `window`/`document` 也能导入并执行。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createCadClientTools } from '../geo-ai-client-tools.js'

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
    objects,
  }
}

/**
 * 假会话：记录调用参数，按“成功”返回最小结果。
 *
 * 刻意不实现 `geo-session` 的完整状态机——这里测的是工具表“调了什么”，
 * 服务端语义由 `geo-session.test.js` / 真机验收覆盖。
 */
function createMockSession({ document = makeDocument(), loaded = true } = {}) {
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
        ids: ['pt-1', 'pt-2', 'cv-1'],
        document,
        history: { ...HISTORY },
      }
    },
    async create(payload) {
      calls.push({ method: 'create', payload })
      return { ok: true, id: 'cv-1', document, history: { ...HISTORY } }
    },
    async script(actions) {
      calls.push({ method: 'script', actions })
      const deleteAction = actions.find((action) => action.op === 'delete')
      return {
        ok: true,
        ids: [],
        results: actions.map((action) => ({
          op: action.op,
          ids: action.op === 'delete' ? [...(deleteAction?.ids ?? [])] : [],
        })),
        document,
        history: { ...HISTORY },
      }
    },
  }
  return session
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

test('工具表：≥10 条、全部 cad.*、字段形状符合 ClientToolDescriptor', () => {
  const { tools } = table({ session: createMockSession() })
  assert.ok(tools.length >= 10, `工具数应 ≥10，实际 ${tools.length}`)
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
      'cad.create_extrude_surface',
      'cad.delete_objects',
      'cad.run_script',
      'cad.get_selection',
    ],
  )
  for (const name of ['cad.get_state', 'cad.list_objects', 'cad.get_selection']) {
    assert.equal(byName.get(name).impact, 'read', `${name} 应为 read`)
  }
  assert.equal(byName.get('cad.delete_objects').impact, 'irreversible')
  for (const name of [
    'cad.create_point',
    'cad.create_line',
    'cad.create_circle',
    'cad.create_spline',
    'cad.create_extrude_surface',
    'cad.run_script',
  ]) {
    assert.equal(byName.get(name).impact, 'reversible', `${name} 应为 reversible`)
  }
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
  // 形状：坐标是 number 数组，不是手写 JSON Schema 的 minItems/maxItems。
  const point = byName.get('cad.create_point').parameters.point
  assert.equal(point.type, 'array')
  assert.deepEqual(point.items, { type: 'number' })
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
  assert.deepEqual(result.value.byKind, { point: 1, line: 1 })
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

test('create_line（坐标）：一条批量建两个端点 + 线，线引用试算的端点 id', async () => {
  const session = createMockSession({ document: makeDocument() })
  const { byName } = table({ session })
  const result = await call(byName, 'cad.create_line', {
    start: [0, 0, 0],
    end: [3, 4, 0],
  })
  assert.equal(result.ok, true)
  assert.equal(session.calls.length, 1)
  const batch = session.calls[0]
  assert.equal(batch.method, 'createBatch')
  assert.deepEqual(batch.payloads, [
    { kind: 'point', point: [0, 0, 0] },
    { kind: 'point', point: [3, 4, 0] },
    { kind: 'line', start: 'pt-1', end: 'pt-2' },
  ])
  assert.deepEqual(result.value.ids, ['pt-1', 'pt-2', 'cv-1'])
})

test('create_line（点 id）：只建线，引用已有点', async () => {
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
    { method: 'create', payload: { kind: 'line', start: 'pt-1', end: 'pt-2' } },
  ])
  assert.deepEqual(result.value.ids, ['cv-1'])
})

test('create_circle：自动建圆心点 + 圆，normal 缺省 [0,0,1]', async () => {
  const session = createMockSession()
  const { byName } = table({ session })
  const result = await call(byName, 'cad.create_circle', {
    center: [10, 0, 0],
    radius: 2,
  })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls[0].payloads, [
    { kind: 'point', point: [10, 0, 0] },
    { kind: 'circle', center: 'pt-1', normal: [0, 0, 1], radius: 2 },
  ])
  assert.deepEqual(result.value.ids, ['pt-1', 'pt-2', 'cv-1'])
})

test('create_spline：拟合点坐标全部变成点，再引用它们建样条', async () => {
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
  assert.deepEqual(session.calls[0].payloads, [
    { kind: 'point', point: [0, 0, 0] },
    { kind: 'point', point: [1, 1, 0] },
    { kind: 'point', point: [2, 0, 0] },
    { kind: 'spline', fitPoints: ['pt-1', 'pt-2', 'pt-3'], closed: true },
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
    { op: 'create', objects: [{ kind: 'point', point: [5, 0, 0] }] },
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
  session.createBatch = async (payloads) => {
    session.calls.push({ method: 'createBatch', payloads })
    return { ok: false, code: 'geo-invalid-document', message: '线端点重合，不能创建直线。' }
  }
  const { byName } = table({ session })
  const result = await call(byName, 'cad.create_line', { start: [1, 1, 1], end: [1, 1, 1] })
  assert.equal(result.ok, false)
  assert.equal(result.error, '线端点重合，不能创建直线。')
})

/* ───────────────────────── 纯度 ───────────────────────── */

test('纯度：无 window/document 也能导入并执行（不访问 DOM）', async () => {
  // Node 默认没有 window/document；如果在模块顶层或 handler 里读了它们，这里会抛。
  assert.equal(typeof globalThis.document, 'undefined')
  const session = createMockSession()
  const { tools, byName } = table({ session })
  assert.equal(tools.length >= 10, true)
  const result = await call(byName, 'cad.get_state')
  assert.equal(result.ok, true)
  assert.equal(result.value.units, 'm')
})
