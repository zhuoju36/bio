/**
 * P2 场景增量的会话侧契约：`commitDocument` 必须把每次 delta 的
 * `{revision, changedIds, deletedIds, addedIds, structural, structuralReason}`
 * 记到 `state.lastDelta`，视口据此决定“只更新变化对象”还是“回退全量重建”。
 *
 * 这里钉的是**判断口径**（哪些变化必须回退），而不是渲染细节；渲染一致性由
 * `geo-viewport-incremental.test.js`（真 three + sceneDigest）覆盖。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createGeoSession, GEO_ENDPOINTS } from '../geo-session.js'

const HISTORY = { canUndo: true, canRedo: false, depth: 1, undoLabel: '更新点' }

function point(id, x = 0, layerId = 'ly-1') {
  return { kind: 'point', id, layerId, point: [x, 0, 0] }
}

function documentWith(objects, { revision = 10, layerName = '默认图层' } = {}) {
  return {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: layerName, visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: { point: objects.length, curve: 0, surface: 0, mesh: 0, block: 0, layer: 1 },
    objects,
    revision,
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

function mockFetch(routes) {
  return async (path, init = {}) => {
    const handler = routes[path]
    if (handler === undefined) {
      return response(404, { ok: false, error: { code: 'geo-not-found', message: path } })
    }
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    return handler({ path, method: init.method ?? 'GET', body })
  }
}

/** 先 load 一份 revision=10 的文档，之后 update 返回给定 delta。 */
async function sessionWith(delta, objects = ['pt-1', 'pt-2']) {
  const initial = documentWith(objects.map((id, index) => point(id, index)))
  const fetchImpl = mockFetch({
    [GEO_ENDPOINTS.state]: () => response(200, { ok: true, document: initial, history: HISTORY, revision: 10 }),
    [GEO_ENDPOINTS.update]: () => response(200, { ok: true, ...delta, history: HISTORY }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  const result = await session.update('pt-1', { point: [9, 9, 9] })
  assert.equal(result.ok, true)
  return session.getState()
}

test('lastDelta：单点更新记录 changedIds，非 structural', async () => {
  const state = await sessionWith({
    revision: 11,
    changed: [{ id: 'pt-1', index: 0, object: point('pt-1', 9) }],
    deleted: [],
  })
  assert.deepEqual(state.lastDelta, {
    revision: 11,
    changedIds: ['pt-1'],
    deletedIds: [],
    addedIds: [],
    structural: false,
    structuralReason: null,
  })
})

test('lastDelta：删除只记录 deletedIds；新增对象进 addedIds', async () => {
  const deleted = await sessionWith(
    { revision: 11, changed: [], deleted: ['pt-2'] },
    ['pt-1', 'pt-2'],
  )
  assert.deepEqual(deleted.lastDelta.deletedIds, ['pt-2'])
  assert.deepEqual(deleted.lastDelta.addedIds, [])
  assert.equal(deleted.lastDelta.structural, false)

  const added = await sessionWith(
    { revision: 11, changed: [{ id: 'pt-3', index: 2, object: point('pt-3', 3) }], deleted: [] },
    ['pt-1', 'pt-2'],
  )
  assert.deepEqual(added.lastDelta.addedIds, ['pt-3'])
  assert.equal(added.lastDelta.structural, false)
})

test('lastDelta：图层数组变化 → structural layers', async () => {
  const state = await sessionWith({
    revision: 11,
    changed: [{ id: 'pt-1', index: 0, object: point('pt-1', 9) }],
    deleted: [],
    layers: [{ id: 'ly-1', name: '重命名', visible: true, locked: false, order: 0 }],
  })
  assert.equal(state.lastDelta.structural, true)
  assert.match(state.lastDelta.structuralReason, /layers/)
})

test('lastDelta：当前层变化 → structural current-layer', async () => {
  const state = await sessionWith({
    revision: 11,
    changed: [{ id: 'pt-1', index: 0, object: point('pt-1', 9) }],
    deleted: [],
    currentLayerId: 'ly-1',
  })
  assert.equal(state.lastDelta.structural, true)
  assert.match(state.lastDelta.structuralReason, /current-layer/)
})

test('lastDelta：块编辑会话变化 → structural block-edit', async () => {
  const state = await sessionWith({
    revision: 11,
    changed: [{ id: 'pt-1', index: 0, object: point('pt-1', 9) }],
    deleted: [],
    blockEdit: { definitionId: 'blk-1', name: '块', layerId: 'ly-1', objectCount: 2 },
  })
  assert.equal(state.lastDelta.structural, true)
  assert.match(state.lastDelta.structuralReason, /block-edit/)
})

test('lastDelta：一次改超过 1/4 对象 → structural bulk', async () => {
  // 100 个点 = bulkLimit 64；一次 changed 80 个。
  const objects = Array.from({ length: 100 }, (_, index) => `pt-${index + 1}`)
  const changed = objects.slice(0, 80).map((id, index) => ({ id, index, object: point(id, 5) }))
  const state = await sessionWith({ revision: 11, changed, deleted: [] }, objects)
  assert.equal(state.lastDelta.structural, true)
  assert.match(state.lastDelta.structuralReason, /bulk/)
})

test('lastDelta：full 响应（open/load/import）清空增量标记', async () => {
  const state = await sessionWith({
    revision: 11,
    changed: [{ id: 'pt-1', index: 0, object: point('pt-1', 9) }],
    deleted: [],
  })
  assert.notEqual(state.lastDelta, null)
  // 再走一次 load（full 响应）→ lastDelta 归 null，视口不会拿旧增量再画一遍。
  const fetchImpl = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, {
        ok: true,
        document: documentWith([point('pt-1'), point('pt-2')], { revision: 12 }),
        history: HISTORY,
        revision: 12,
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  assert.equal(session.getState().lastDelta, null)
})
