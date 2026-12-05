/**
 * 增量文档协议（P1）的客户端契约测试。
 *
 * 重点不在 HTTP mock，而在 `applyDelta` 的落地语义：
 *  - revision 过期丢弃、相同忽略、比当前新才 patch；
 *  - 插入/更新/删除/批量（undo 形态）按 index 升序 splice，结果与 full 文档一致；
 *  - selection / lastMutation / blockEdit / history 与 full 路径同一份归一化；
 *  - index 非法/缺对象 → 显式 `geo-invalid-delta` 并回退拉取 `/api/geo/state`；
 *  - 旧服务端回 full 响应时，写入口照常走 applyDocument（兼容）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createGeoSession, GEO_ENDPOINTS } from '../geo-session.js'

const HISTORY = { canUndo: true, canRedo: false, depth: 1, undoLabel: '创建点' }

function emptyDocument(revision = 0) {
  return {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 0, curve: 0, surface: 0 },
    objects: [],
    revision,
  }
}

function point(id, coordinates) {
  return { kind: 'point', id, layerId: 'ly-1', point: coordinates }
}

function pointDocument(ids = ['pt-1'], revision = 10) {
  return {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: ids.length, curve: 0, surface: 0 },
    objects: ids.map((id, index) => point(id, [index, 0, 0])),
  }
}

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
    return handler({ path, method: init.method ?? 'GET', body, calls })
  }
  return { fetchImpl, calls }
}

/** 每个用例先 load 一份 revision=10 的文档。 */
async function loadedSession(routes) {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, {
        ok: true,
        document: pointDocument(['pt-1'], 10),
        history: { canUndo: false, canRedo: false, depth: 0 },
        revision: 10,
      }),
    ...routes,
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  return { session, calls }
}

test('applyDelta：插入按 index 升序 splice，revision/selection/history 落地', async () => {
  const { session, calls } = await loadedSession({
    [GEO_ENDPOINTS.objects]: () =>
      response(200, {
        ok: true,
        revision: 11,
        id: 'pt-2',
        changed: [
          { id: 'pt-2', index: 1, object: point('pt-2', [5, 0, 0]) },
          { id: 'pt-3', index: 2, object: point('pt-3', [6, 0, 0]) },
        ],
        deleted: [],
        history: HISTORY,
      }),
  })
  let emissions = 0
  session.subscribe(() => {
    emissions += 1
  })
  const result = await session.create({
    kind: 'point',
    point: [5, 0, 0],
  })
  // mock 的 create 响应没有 id；改成断言差集逻辑：两个新对象 → 不猜选择。
  assert.equal(result.ok, true)
  assert.equal(calls[1].headers['x-bio-delta'], '1')
  const state = session.getState()
  assert.deepEqual(
    state.document.objects.map((object) => object.id),
    ['pt-1', 'pt-2', 'pt-3'],
  )
  assert.equal(state.revision, 11)
  assert.equal(state.selectedId, 'pt-2')
  assert.deepEqual(state.history, HISTORY)
  assert.ok(emissions >= 1)
})

test('applyDelta：更新原位替换 + 保留选择', async () => {
  const { session } = await loadedSession({
    [GEO_ENDPOINTS.update]: () =>
      response(200, {
        ok: true,
        revision: 11,
        changed: [{ id: 'pt-1', index: 0, object: point('pt-1', [9, 9, 9]) }],
        deleted: [],
        history: HISTORY,
      }),
  })
  session.selectMany(['pt-1'])
  const result = await session.update('pt-1', { point: [9, 9, 9] })
  assert.equal(result.ok, true)
  assert.deepEqual(session.getState().document.objects[0].point, [9, 9, 9])
  assert.equal(session.getState().selectedId, 'pt-1')
  assert.deepEqual(session.getState().lastMutation, null)
})

test('applyDelta：删除 + undo 形态的批量 changed/deleted 与 full 文档一致', async () => {
  const { session } = await loadedSession({
    [GEO_ENDPOINTS.undo]: () =>
      response(200, {
        ok: true,
        revision: 11,
        // undo 后新数组 = [pt-2, pt-3, pt-4]；pt-1 被删，pt-2/pt-3 插回。
        changed: [
          { id: 'pt-2', index: 0, object: point('pt-2', [2, 0, 0]) },
          { id: 'pt-3', index: 1, object: point('pt-3', [3, 0, 0]) },
        ],
        deleted: ['pt-1'],
        history: { canUndo: false, canRedo: true, depth: 0, redoLabel: '删除几何对象' },
      }),
  })
  // 把初始文档换成 [pt-1, pt-4]，模拟“删了 pt-2/pt-3 再 undo”的前态。
  session.applyDocument({
    ok: true,
    document: pointDocument(['pt-1', 'pt-4'], 10),
    history: { canUndo: true, canRedo: false, depth: 1 },
    revision: 10,
  })
  const result = await session.undo()
  assert.equal(result.ok, true)
  assert.deepEqual(
    session.getState().document.objects.map((object) => object.id),
    ['pt-2', 'pt-3', 'pt-4'],
  )
  assert.equal(session.getState().revision, 11)
})

test('applyDelta：revision 过期/相同/缺字段的处理', async () => {
  const { session } = await loadedSession({})
  let emissions = 0
  session.subscribe(() => {
    emissions += 1
  })

  // 过期：丢弃并报 geo-stale-revision，不 emit。
  const stale = session.applyDelta({
    revision: 9,
    changed: [{ id: 'pt-1', index: 0, object: point('pt-1', [1, 1, 1]) }],
    deleted: [],
    history: HISTORY,
  })
  assert.equal(stale.ok, false)
  assert.equal(stale.code, 'geo-stale-revision')
  assert.deepEqual(session.getState().document.objects[0].point, [0, 0, 0])
  assert.equal(emissions, 0)

  // 相同：幂等忽略，不 emit。
  const same = session.applyDelta({ revision: 10, changed: [], deleted: [], history: HISTORY })
  assert.equal(same.ok, true)
  assert.equal(same.ignored, true)
  assert.equal(emissions, 0)

  // 缺 revision：显式 geo-invalid-delta。
  const missing = session.applyDelta({ changed: [], deleted: [] })
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'geo-invalid-delta')
})

test('applyDelta：index 非法/缺对象 → geo-invalid-delta，不 emit', async () => {
  const { session } = await loadedSession({})
  let emissions = 0
  session.subscribe(() => {
    emissions += 1
  })
  const cases = [
    { revision: 11, changed: [{ id: 'pt-2', index: 99, object: point('pt-2', [1, 0, 0]) }], deleted: [] },
    { revision: 11, changed: [{ id: 'pt-1', index: 0, object: point('pt-1', [1, 0, 0]) }], deleted: ['pt-404'] },
    { revision: 11, changed: [{ id: 'pt-1', index: 0, object: point('pt-2', [1, 0, 0]) }], deleted: [] },
  ]
  for (const payload of cases) {
    const result = session.applyDelta({ ...payload, history: HISTORY })
    assert.equal(result.ok, false)
    assert.equal(result.code, 'geo-invalid-delta')
  }
  assert.equal(emissions, 0)
  assert.deepEqual(session.getState().document.objects.map((object) => object.id), ['pt-1'])
})

test('写入口遇到非法 delta：显式报错并回退 /api/geo/state 全量', async () => {
  const full = pointDocument(['pt-1'], 12)
  full.objects[0] = point('pt-1', [7, 7, 7])
  let stateCalls = 0
  const oldState = {
    ok: true,
    document: pointDocument(['pt-1'], 10),
    history: { canUndo: false, canRedo: false, depth: 0 },
    revision: 10,
  }
  const newState = { ok: true, document: full, history: HISTORY, revision: 12 }
  const { session, calls } = await loadedSession({
    [GEO_ENDPOINTS.update]: () =>
      response(200, {
        ok: true,
        revision: 12,
        // 非法：把 pt-1 更新到 index 99。
        changed: [{ id: 'pt-1', index: 99, object: point('pt-1', [7, 7, 7]) }],
        deleted: [],
        history: HISTORY,
      }),
    [GEO_ENDPOINTS.state]: () => {
      stateCalls += 1
      return response(200, stateCalls === 1 ? oldState : newState)
    },
  })
  const result = await session.update('pt-1', { point: [7, 7, 7] })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'geo-invalid-delta')
  assert.equal(result.recovered, true)
  assert.deepEqual(session.getState().document, full)
  assert.equal(session.getState().revision, 12)
  assert.equal(session.getState().lastError, result.message)
  // update + 兜底 state 两次请求。
  assert.equal(calls.filter((call) => call.path === GEO_ENDPOINTS.state).length, 2)
})

test('兼容：旧服务端忽略 delta 头回 full，写入口仍走 applyDocument', async () => {
  const { session } = await loadedSession({
    [GEO_ENDPOINTS.objects]: () =>
      response(200, {
        ok: true,
        id: 'pt-2',
        document: pointDocument(['pt-1', 'pt-2'], 11),
        history: HISTORY,
        revision: 11,
      }),
  })
  const result = await session.create({ kind: 'point', point: [1, 0, 0] })
  assert.equal(result.ok, true)
  assert.equal(session.getState().selectedId, 'pt-2')
  assert.deepEqual(
    session.getState().document.objects.map((object) => object.id),
    ['pt-1', 'pt-2'],
  )
  assert.equal(session.getState().revision, 11)
})

test('删除 delta：lastMutation 逐项 id，选中对象消失后清空', async () => {
  const { session } = await loadedSession({
    [GEO_ENDPOINTS.delete]: () =>
      response(200, {
        ok: true,
        revision: 11,
        changed: [],
        deleted: ['pt-1'],
        history: { canUndo: true, canRedo: false, depth: 1 },
      }),
  })
  session.selectMany(['pt-1'])
  const result = await session.remove('pt-1')
  assert.equal(result.ok, true)
  assert.equal(result.deleted, 'pt-1')
  assert.equal(session.getState().selectedId, null)
  assert.deepEqual(session.getState().lastMutation, { kind: 'delete', ids: ['pt-1'] })
})


test('applyDelta：layers / currentLayerId / counters 变化时一并 patch', () => {
  const version5 = {
    format: 'bio-arch',
    version: 5,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 1, curve: 0, surface: 0, mesh: 0, annotation: 0, block: 0, layer: 1 },
    layers: [{ id: 'ly-1', name: '默认', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    objects: [point('pt-1', [0, 0, 0])],
  }
  const { fetchImpl } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, {
        ok: true,
        document: version5,
        history: { canUndo: false, canRedo: false, depth: 0 },
        revision: 10,
      }),
  })
  const session = createGeoSession({ fetchImpl })
  return session.load().then(() => {
    const result = session.applyDelta({
      revision: 11,
      changed: [],
      deleted: [],
      layers: [
        { id: 'ly-1', name: '默认', visible: true, locked: false, order: 0 },
        { id: 'ly-2', name: '新层', visible: true, locked: false, order: 1 },
      ],
      currentLayerId: 'ly-2',
      counters: { point: 1, curve: 0, surface: 0, mesh: 0, annotation: 0, block: 0, layer: 2 },
      history: { canUndo: true, canRedo: false, depth: 1 },
    })
    assert.equal(result.ok, true)
    const state = session.getState()
    assert.equal(state.document.layers.length, 2)
    assert.equal(state.document.currentLayerId, 'ly-2')
    assert.equal(state.document.counters.layer, 2)
    assert.equal(state.revision, 11)
  })
})

test('revision 未提供（旧 full 响应）时保留当前 revision', async () => {
  const { session } = await loadedSession({})
  session.applyDocument({
    ok: true,
    document: pointDocument(['pt-1'], 10),
    history: HISTORY,
  })
  assert.equal(session.getState().revision, 10)
})
