/**
 * 几何会话测试（Node + mock fetch，不加载 three / DOM）。
 *
 * 重点钉住：
 *  - URL/method/body 与 docs/p169-geo-foundation.md §4 完全一致；
 *  - 成功后用响应里的 document/history 整体替换；
 *  - 409 `geo-in-use` 带 referrers，消息里能读到引用者 id；
 *  - 网络错误 / 非法响应都给可读原文，不抛异常；
 *  - 未加载时不发写请求。
 */

import { normalizeLegacyObjects } from './curve-fixtures.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createGeoSession, fileSourcePayloadOf, formatReferrers, GEO_ENDPOINTS } from '../geo-session.js'

const EMPTY_DOCUMENT = {
  format: 'bio-arch',
  version: 1,
  units: 'm',
  tolerance: 1e-6,
  counters: { point: 0, curve: 0, surface: 0 },
  objects: normalizeLegacyObjects([]),
}

function pointDocument() {
  return {
    ...EMPTY_DOCUMENT,
    counters: { point: 1, curve: 0, surface: 0 },
    objects: normalizeLegacyObjects([{ kind: 'point', id: 'pt-1', point: [3, 4, 0] }]),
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

const HISTORY = { canUndo: true, canRedo: false, depth: 1, undoLabel: '创建点' }

test('load：GET /api/geo/state，文档/历史/对象数进入快照', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, { ok: true, document: pointDocument(), history: HISTORY }),
  })
  const session = createGeoSession({ fetchImpl })
  let emissions = 0
  const unsubscribe = session.subscribe(() => {
    emissions += 1
  })

  assert.equal(session.getState().loaded, false)
  const result = await session.load()
  assert.equal(result.ok, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].path, '/api/geo/state')
  assert.equal(calls[0].method, 'GET')
  assert.ok(emissions >= 2, '加载开始/完成/忙闲切换都会通知订阅者')

  const state = session.getState()
  assert.equal(state.loaded, true)
  assert.equal(state.objectCount, 1)
  assert.equal(state.document.objects[0].id, 'pt-1')
  assert.deepEqual(state.history, HISTORY)
  assert.equal(state.selectedId, null)
  unsubscribe()
})

test('create：POST /objects 的 body 原样，成功后选中新 id', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, { ok: true, document: EMPTY_DOCUMENT, history: { canUndo: false, canRedo: false, depth: 0 } }),
    [GEO_ENDPOINTS.objects]: () =>
      response(200, {
        ok: true,
        id: 'pt-1',
        document: pointDocument(),
        history: { canUndo: true, canRedo: false, depth: 1, undoLabel: '创建点' },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()

  const result = await session.create({ kind: 'point', point: [3, 4, 0] })
  assert.equal(result.ok, true)
  assert.equal(result.id, 'pt-1')
  assert.deepEqual(calls[1].body, { kind: 'point', point: [3, 4, 0] })
  assert.equal(session.getState().selectedId, 'pt-1')
  assert.equal(session.getState().history.canUndo, true)
  assert.equal(session.getState().objectCount, 1)
})

test('update：POST /update 带 {id, patch}，选择保持', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, { ok: true, document: pointDocument(), history: { canUndo: false, canRedo: false, depth: 0 } }),
    [GEO_ENDPOINTS.update]: () =>
      response(200, {
        ok: true,
        document: {
          ...pointDocument(),
          objects: normalizeLegacyObjects([{ kind: 'point', id: 'pt-1', point: [0, 0, 0] }]),
        },
        history: { canUndo: true, canRedo: false, depth: 1 },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  session.select('pt-1')

  const result = await session.update('pt-1', { point: [0, 0, 0] })
  assert.equal(result.ok, true)
  assert.deepEqual(calls[1].body, { id: 'pt-1', patch: { point: [0, 0, 0] } })
  assert.deepEqual(session.getState().document.objects[0].point, [0, 0, 0])
  assert.equal(session.getState().selectedId, 'pt-1')
})

test('delete 409：保留 referrers，消息里能读到引用者 id 与类型', async () => {
  const { fetchImpl } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, { ok: true, document: pointDocument(), history: { canUndo: false, canRedo: false, depth: 0 } }),
    [GEO_ENDPOINTS.delete]: () =>
      response(409, {
        ok: false,
        error: {
          code: 'geo-in-use',
          message: '对象被引用，不能删除',
          referrers: [{ id: 'cv-1', kind: 'nurbs-curve' }, { id: 'sf-1', kind: 'planar-surface', name: '楼板' }],
        },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()

  const result = await session.remove('pt-1')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'geo-in-use')
  assert.equal(result.referrers.length, 2)
  assert.match(result.message, /对象被引用/)
  assert.match(result.message, /cv-1 NURBS 曲线/)
  assert.match(result.message, /sf-1（楼板）/)
  assert.equal(session.getState().document.objects.length, 1, '失败不改变文档')
})

test('delete 成功：deleted 返回，选中对象消失后选择清空', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, { ok: true, document: pointDocument(), history: { canUndo: false, canRedo: false, depth: 0 } }),
    [GEO_ENDPOINTS.delete]: () =>
      response(200, {
        ok: true,
        deleted: 'pt-1',
        document: EMPTY_DOCUMENT,
        history: { canUndo: true, canRedo: false, depth: 1 },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  session.select('pt-1')

  const result = await session.remove('pt-1')
  assert.equal(result.ok, true)
  assert.equal(result.deleted, 'pt-1')
  assert.deepEqual(calls[1].body, { id: 'pt-1' })
  assert.equal(session.getState().selectedId, null)
  assert.equal(session.getState().objectCount, 0)
})

test('undo / redo：各自端点，撤销后不存在的选择被清空', async () => {
  const undoneDocument = EMPTY_DOCUMENT
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, { ok: true, document: pointDocument(), history: { canUndo: false, canRedo: false, depth: 0 } }),
    [GEO_ENDPOINTS.undo]: () =>
      response(200, {
        ok: true,
        document: undoneDocument,
        history: { canUndo: false, canRedo: true, depth: 0 },
      }),
    [GEO_ENDPOINTS.redo]: () =>
      response(200, {
        ok: true,
        document: pointDocument(),
        history: { canUndo: true, canRedo: false, depth: 1 },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  session.select('pt-1')

  const undone = await session.undo()
  assert.equal(undone.ok, true)
  assert.equal(calls[1].path, '/api/geo/undo')
  assert.equal(calls[1].method, 'POST')
  assert.equal(calls[1].body, undefined)
  assert.equal(session.getState().selectedId, null)
  assert.equal(session.getState().history.canRedo, true)

  const redone = await session.redo()
  assert.equal(redone.ok, true)
  assert.equal(calls[2].path, '/api/geo/redo')
  assert.equal(session.getState().objectCount, 1)
  assert.equal(session.getState().history.canUndo, true)
})

test('save：POST /save 返回 path/savedAt，不改文档与选择', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, { ok: true, document: pointDocument(), history: { canUndo: false, canRedo: false, depth: 0 } }),
    [GEO_ENDPOINTS.save]: () =>
      response(200, { ok: true, path: '/tmp/p169/arch-geo.json', savedAt: '2026-11-28T12:00:00.000Z' }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  session.select('pt-1')

  const result = await session.save()
  assert.equal(result.ok, true)
  assert.equal(result.path, '/tmp/p169/arch-geo.json')
  assert.equal(result.savedAt, '2026-11-28T12:00:00.000Z')
  assert.equal(calls[1].path, '/api/geo/save')
  assert.equal(session.getState().objectCount, 1)
  assert.equal(session.getState().selectedId, 'pt-1')
})

test('open / new：清空历史与选择，端点方法一致', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, { ok: true, document: pointDocument(), history: HISTORY }),
    [GEO_ENDPOINTS.open]: () =>
      response(200, {
        ok: true,
        document: pointDocument(),
        history: { canUndo: false, canRedo: false, depth: 0 },
      }),
    [GEO_ENDPOINTS.new]: () =>
      response(200, {
        ok: true,
        document: EMPTY_DOCUMENT,
        history: { canUndo: false, canRedo: false, depth: 0 },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  session.select('pt-1')

  const opened = await session.open()
  assert.equal(opened.ok, true)
  assert.equal(calls[1].path, '/api/geo/open')
  assert.equal(session.getState().selectedId, null)
  assert.equal(session.getState().history.canUndo, false)

  session.select('pt-1')
  const created = await session.newDocument()
  assert.equal(created.ok, true)
  assert.equal(calls[2].path, '/api/geo/new')
  assert.equal(session.getState().objectCount, 0)
  assert.equal(session.getState().selectedId, null)
  // `new` 也暴露，便于命令/脚本按契约名调用。
  assert.equal(typeof session.new, 'function')
})

test('网络错误：不抛异常，消息可读', async () => {
  const session = createGeoSession({
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED')
    },
  })
  const result = await session.load()
  assert.equal(result.ok, false)
  assert.equal(result.code, 'geo-network-error')
  assert.match(result.message, /几何服务请求失败/)
  assert.match(result.message, /ECONNREFUSED/)
  assert.equal(session.getState().loaded, false)
})

test('服务端错误：原文透出（非法参数 / 503），不是泛化文案', async () => {
  const { fetchImpl } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, { ok: true, document: EMPTY_DOCUMENT, history: { canUndo: false, canRedo: false, depth: 0 } }),
    [GEO_ENDPOINTS.objects]: () =>
      response(400, {
        ok: false,
        error: { code: 'geo-invalid-parameter', message: '点坐标必须是有限数' },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  const created = await session.create({ kind: 'point', point: [1, 2, 3] })
  assert.equal(created.ok, false)
  assert.equal(created.code, 'geo-invalid-parameter')
  assert.equal(created.message, '点坐标必须是有限数')

  const disabled = createGeoSession({
    fetchImpl: async () =>
      response(503, { ok: false, error: { code: 'geo-disabled', message: '几何能力未启用' } }),
  })
  const state = await disabled.load()
  assert.equal(state.code, 'geo-disabled')
  assert.equal(state.message, '几何能力未启用')
})

test('未加载：写操作直接拒绝且不发请求', async () => {
  const { fetchImpl, calls } = mockFetch({})
  const session = createGeoSession({ fetchImpl })
  const result = await session.create({ kind: 'point', point: [0, 0, 0] })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'geo-not-loaded')
  assert.match(result.message, /尚未加载/)
  assert.equal(calls.length, 0)
  const removed = await session.remove('pt-1')
  assert.equal(removed.code, 'geo-not-loaded')
})

test('非法响应：没有 document 时拒绝并给可读原因', async () => {
  const { fetchImpl } = mockFetch({
    [GEO_ENDPOINTS.state]: () => response(200, { ok: true, history: {} }),
  })
  const session = createGeoSession({ fetchImpl })
  const result = await session.load()
  assert.equal(result.ok, false)
  assert.equal(result.code, 'geo-invalid-response')
  assert.match(result.message, /无法识别/)
  assert.equal(session.getState().loaded, false)
})

test('formatReferrers：名称优先，否则 id + 中文类型', () => {
  assert.equal(
    formatReferrers([
      { id: 'cv-1', kind: 'nurbs-curve' },
      { id: 'sf-2', kind: 'planar-surface', name: '屋面' },
      { id: '', kind: 'point' },
    ]),
    'cv-1 NURBS 曲线、sf-2（屋面）',
  )
  assert.equal(formatReferrers(null), '')
  // 曲线统一后引用者的 kind 都是 nurbs-curve，中文名统一为 NURBS 曲线。
  assert.equal(
    formatReferrers([
      { id: 'cv-3', kind: 'nurbs-curve' },
      { id: 'cv-4', kind: 'nurbs-curve' },
    ]),
    'cv-3 NURBS 曲线、cv-4 NURBS 曲线',
  )
})

/**
 * 曲线族文档：7 个点 + 圆/弧/椭圆/样条各一条。
 * 坐标与 `bio-geo` 的 curveDocument 一致，便于和查询层数字对齐。
 */
function curveDocument() {
  return {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 7, curve: 4, surface: 0 },
    objects: normalizeLegacyObjects([
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [1, 0, 0] },
      { kind: 'point', id: 'pt-3', point: [0, 1, 0] },
      { kind: 'point', id: 'pt-4', point: [-1, 0, 0] },
      { kind: 'point', id: 'pt-5', point: [2, 1, 0] },
      { kind: 'point', id: 'pt-6', point: [3, 1, 0] },
      { kind: 'point', id: 'pt-7', point: [4, 1, 0] },
      { kind: 'circle', id: 'cv-1', center: 'pt-1', normal: [0, 0, 2], radius: 2 },
      { kind: 'arc', id: 'cv-2', start: 'pt-2', through: 'pt-3', end: 'pt-4' },
      {
        kind: 'ellipse',
        id: 'cv-3',
        center: 'pt-1',
        normal: [0, 0, 1],
        majorRadius: 4,
        minorRadius: 2,
        rotation: 0,
      },
      { kind: 'spline', id: 'cv-4', fitPoints: ['pt-5', 'pt-6', 'pt-7'], closed: false },
    ]),
  }
}

test('create：圆/弧/椭圆的请求体与契约字段一致，成功后选中新 id', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, {
        ok: true,
        // 点对象必须先在文档里存在，客户端才能把旧点 id 归一化成坐标。
        document: curveDocument(),
        history: { canUndo: false, canRedo: false, depth: 0 },
      }),
    [GEO_ENDPOINTS.objects]: () =>
      response(200, {
        ok: true,
        id: 'cv-1',
        document: curveDocument(),
        history: { canUndo: true, canRedo: false, depth: 1 },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()

  const circle = await session.create({
    kind: 'nurbs-curve',
    primitive: { kind: 'circle', center: 'pt-1', normal: [0, 0, 1], radius: 2 },
  })
  assert.equal(circle.ok, true)
  assert.equal(circle.id, 'cv-1')
  // P231：旧点 id 入参在客户端归一化成坐标后再提交。
  assert.deepEqual(calls[1].body, {
    kind: 'nurbs-curve',
    primitive: {
      kind: 'circle',
      center: [0, 0, 0],
      normal: [0, 0, 1],
      radius: 2,
    },
  })
  assert.equal(session.getState().selectedId, 'cv-1')
  assert.equal(session.getState().document.objects.length, 11)

  // 弧提示必须由命令层算好圆心/角度；会话只负责把 center 的点 id 解析成坐标。
  const arc = await session.create({
    kind: 'nurbs-curve',
    primitive: {
      kind: 'arc',
      center: 'pt-1',
      normal: [0, 0, 1],
      radius: 1,
      startAngle: 0,
      endAngle: Math.PI,
    },
  })
  assert.equal(arc.ok, true)
  assert.deepEqual(calls[2].body, {
    kind: 'nurbs-curve',
    primitive: {
      kind: 'arc',
      center: [0, 0, 0],
      normal: [0, 0, 1],
      radius: 1,
      startAngle: 0,
      endAngle: Math.PI,
    },
  })

  const ellipse = await session.create({
    kind: 'nurbs-curve',
    primitive: {
      kind: 'ellipse',
      center: 'pt-1',
      normal: [0, 0, 1],
      majorRadius: 4,
      minorRadius: 2,
      rotation: Math.PI / 6,
    },
  })
  assert.equal(ellipse.ok, true)
  assert.deepEqual(calls[3].body, {
    kind: 'nurbs-curve',
    primitive: {
      kind: 'ellipse',
      center: [0, 0, 0],
      normal: [0, 0, 1],
      majorRadius: 4,
      minorRadius: 2,
      rotation: Math.PI / 6,
    },
  })
})

test('create：样条 fitPoints + closed 原样提交，closed 样条不被客户端改写', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, {
        ok: true,
        document: curveDocument(),
        history: { canUndo: false, canRedo: false, depth: 0 },
      }),
    [GEO_ENDPOINTS.objects]: () =>
      response(200, {
        ok: true,
        id: 'cv-5',
        document: {
          ...curveDocument(),
          counters: { point: 7, curve: 5, surface: 0 },
          objects: normalizeLegacyObjects([
            ...curveDocument().objects,
            { kind: 'spline', id: 'cv-5', fitPoints: ['pt-5', 'pt-6', 'pt-7'], closed: false },
          ]),
        },
        history: { canUndo: true, canRedo: false, depth: 1 },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()

  const open = await session.create({
    kind: 'nurbs-curve',
    primitive: { kind: 'spline', fitPoints: ['pt-5', 'pt-6', 'pt-7'], closed: false },
  })
  assert.equal(open.ok, true)
  assert.deepEqual(calls[1].body, {
    kind: 'nurbs-curve',
    primitive: {
      kind: 'spline',
      fitPoints: [
        [2, 1, 0],
        [3, 1, 0],
        [4, 1, 0],
      ],
      closed: false,
    },
  })
  assert.equal(session.getState().selectedId, 'cv-5')
  assert.equal(session.getState().objectCount, 12)
})

test('update：曲线 patch 只送改动字段（圆半径 / 弧经过点 / 椭圆半轴 / 样条拟合点）', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, {
        ok: true,
        document: curveDocument(),
        history: { canUndo: false, canRedo: false, depth: 0 },
      }),
    [GEO_ENDPOINTS.update]: () =>
      response(200, {
        ok: true,
        document: curveDocument(),
        history: { canUndo: true, canRedo: false, depth: 1 },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  session.select('cv-1')

  const radius = await session.update('cv-1', { radius: 3 })
  assert.equal(radius.ok, true)
  assert.deepEqual(calls[1].body, { id: 'cv-1', patch: { radius: 3 } })

  const through = await session.update('cv-2', { through: 'pt-3' })
  assert.equal(through.ok, true)
  assert.deepEqual(calls[2].body, { id: 'cv-2', patch: { through: 'pt-3' } })

  const ellipse = await session.update('cv-3', {
    majorRadius: 5,
    minorRadius: 2.5,
    rotation: Math.PI / 4,
  })
  assert.equal(ellipse.ok, true)
  assert.deepEqual(calls[3].body, {
    id: 'cv-3',
    patch: { majorRadius: 5, minorRadius: 2.5, rotation: Math.PI / 4 },
  })

  const spline = await session.update('cv-4', { fitPoints: ['pt-5', 'pt-7'], closed: false })
  assert.equal(spline.ok, true)
  assert.deepEqual(calls[4].body, {
    id: 'cv-4',
    patch: { fitPoints: ['pt-5', 'pt-7'], closed: false },
  })
  assert.equal(session.getState().selectedId, 'cv-1', 'update 后选择保持')
})

test('move point：POST /update 的 patch.point 是三元素坐标，引用对象随文档整体替换', async () => {
  const moved = curveDocument()
  moved.objects[0] = { kind: 'point', id: 'pt-1', point: [2, 2, 0] }
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, {
        ok: true,
        document: curveDocument(),
        history: { canUndo: false, canRedo: false, depth: 0 },
      }),
    [GEO_ENDPOINTS.update]: () =>
      response(200, {
        ok: true,
        document: moved,
        history: { canUndo: true, canRedo: false, depth: 1, undoLabel: '移动点' },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  session.select('pt-1')

  const result = await session.update('pt-1', { point: [2, 2, 0] })
  assert.equal(result.ok, true)
  assert.deepEqual(calls[1].body, { id: 'pt-1', patch: { point: [2, 2, 0] } })
  assert.deepEqual(session.getState().document.objects[0].point, [2, 2, 0])
  assert.equal(session.getState().selectedId, 'pt-1')
  assert.equal(session.getState().history.canUndo, true)
})

test('delete 409：曲线引用者（圆/弧/椭圆/样条）都显示中文类型', async () => {
  const { fetchImpl } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, {
        ok: true,
        document: curveDocument(),
        history: { canUndo: false, canRedo: false, depth: 0 },
      }),
    [GEO_ENDPOINTS.delete]: () =>
      response(409, {
        ok: false,
        error: {
          code: 'geo-in-use',
          message: '对象被引用，不能删除',
          referrers: [
            { id: 'cv-1', kind: 'nurbs-curve' },
            { id: 'cv-2', kind: 'nurbs-curve' },
            { id: 'cv-3', kind: 'nurbs-curve' },
            { id: 'cv-4', kind: 'nurbs-curve', name: '道路中心线' },
          ],
        },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()

  const result = await session.remove('pt-1')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'geo-in-use')
  assert.equal(result.referrers.length, 4)
  assert.match(result.message, /cv-1 NURBS 曲线/)
  assert.match(result.message, /cv-2 NURBS 曲线/)
  assert.match(result.message, /cv-3 NURBS 曲线/)
  assert.match(result.message, /cv-4（道路中心线）/)
  assert.equal(session.getState().document.objects.length, 11, '失败不改变文档')
})


/* ─────────────────────── P171 图层（会话） ─────────────────────── */

/** v2 文档：两个可见图层 + 两个点，用于当前层/改归属/多选。 */
function layerDocument(overrides = {}) {
  return {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: [
      { id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 },
      { id: 'ly-2', name: '墙体', color: '#FF8800', visible: true, locked: false, order: 1 },
    ],
    currentLayerId: 'ly-1',
    counters: { point: 2, curve: 0, surface: 0, layer: 2 },
    objects: normalizeLegacyObjects([
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [1, 2, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-2', point: [3, 4, 0] },
    ]),
    ...overrides,
  }
}

function layerState() {
  return { ok: true, document: layerDocument(), history: { canUndo: false, canRedo: false, depth: 0 } }
}

const LAYER_HISTORY = { canUndo: true, canRedo: false, depth: 1, undoLabel: '创建图层' }

test('createLayer：POST /api/geo/layers，成功选中新层并替换文档', async () => {
  const created = layerDocument()
  created.layers = [...created.layers, { id: 'ly-3', name: '门窗', visible: true, locked: false, order: 2 }]
  created.counters = { ...created.counters, layer: 3 }
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () => response(200, layerState()),
    [GEO_ENDPOINTS.layers]: () =>
      response(200, { ok: true, id: 'ly-3', document: created, history: LAYER_HISTORY }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()

  const result = await session.createLayer({ name: '门窗', color: '#00AAFF' })
  assert.equal(result.ok, true)
  assert.equal(result.id, 'ly-3')
  assert.equal(calls[1].path, '/api/geo/layers')
  assert.equal(calls[1].method, 'POST')
  assert.deepEqual(calls[1].body, { name: '门窗', color: '#00AAFF' })
  assert.equal(session.getState().document.layers.length, 3)
  assert.equal(session.getState().selectedLayerId, 'ly-3')
  assert.equal(session.getState().history.canUndo, true)
})

test('updateLayer：POST /api/geo/layers/update {id, patch}', async () => {
  const hidden = layerDocument()
  hidden.layers = hidden.layers.map((layer) =>
    layer.id === 'ly-2' ? { ...layer, visible: false } : layer,
  )
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () => response(200, layerState()),
    [GEO_ENDPOINTS.layerUpdate]: () =>
      response(200, { ok: true, document: hidden, history: LAYER_HISTORY }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  const result = await session.updateLayer('ly-2', { visible: false })
  assert.equal(result.ok, true)
  assert.equal(calls[1].path, '/api/geo/layers/update')
  assert.deepEqual(calls[1].body, { id: 'ly-2', patch: { visible: false } })
  assert.equal(session.getState().document.layers[1].visible, false)
})

test('deleteLayer：moveTo 原样进 body，成功返回 deleted/moved', async () => {
  const remaining = layerDocument()
  remaining.layers = remaining.layers.filter((layer) => layer.id !== 'ly-2')
  remaining.counters = { ...remaining.counters, layer: 2 }
  remaining.objects = remaining.objects.map((object) => ({ ...object, layerId: 'ly-1' }))
  remaining.currentLayerId = 'ly-1'
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () => response(200, layerState()),
    [GEO_ENDPOINTS.layerDelete]: () =>
      response(200, {
        ok: true,
        deleted: 'ly-2',
        moved: ['pt-2'],
        document: remaining,
        history: LAYER_HISTORY,
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  const result = await session.deleteLayer('ly-2', { moveTo: 'ly-1' })
  assert.equal(result.ok, true)
  assert.equal(result.deleted, 'ly-2')
  assert.deepEqual(result.moved, ['pt-2'])
  assert.equal(calls[1].path, '/api/geo/layers/delete')
  assert.deepEqual(calls[1].body, { id: 'ly-2', moveTo: 'ly-1' })
  assert.equal(session.getState().document.layers.length, 1)
})

test('deleteLayer 409 geo-layer-current：原文与 layerId 保留，文档不变', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () => response(200, layerState()),
    [GEO_ENDPOINTS.layerDelete]: () =>
      response(409, {
        ok: false,
        error: {
          code: 'geo-layer-current',
          layerId: 'ly-1',
          message: '图层 ly-1 是当前图层，不能删除；请先切换到其它图层',
        },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  const result = await session.deleteLayer('ly-1')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'geo-layer-current')
  assert.equal(result.layerId, 'ly-1')
  assert.match(result.message, /是当前图层/)
  assert.equal(calls.length, 2)
  assert.equal(session.getState().document.layers.length, 2, '失败零写入')
})

test('deleteLayer 409 geo-layer-in-use：objectIds 透传并补全原文', async () => {
  const { fetchImpl } = mockFetch({
    [GEO_ENDPOINTS.state]: () => response(200, layerState()),
    [GEO_ENDPOINTS.layerDelete]: () =>
      response(409, {
        ok: false,
        error: {
          code: 'geo-layer-in-use',
          layerId: 'ly-2',
          objectIds: ['pt-2'],
          message: '图层 ly-2 上还有 1 个对象，不能删除',
        },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  const result = await session.deleteLayer('ly-2')
  assert.equal(result.ok, false)
  assert.deepEqual(result.objectIds, ['pt-2'])
  assert.match(result.message, /图层 ly-2 上还有 1 个对象/, '服务端原文保留')
  assert.match(result.message, /pt-2/, 'objectIds 列进原文')
  assert.equal(session.getState().document.layers.length, 2)
})

test('setCurrentLayer：POST /api/geo/layers/current，当前层更新', async () => {
  const switched = layerDocument({ currentLayerId: 'ly-2' })
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () => response(200, layerState()),
    [GEO_ENDPOINTS.layerCurrent]: () =>
      response(200, { ok: true, document: switched, history: LAYER_HISTORY }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  const result = await session.setCurrentLayer('ly-2')
  assert.equal(result.ok, true)
  assert.equal(calls[1].path, '/api/geo/layers/current')
  assert.deepEqual(calls[1].body, { id: 'ly-2' })
  assert.equal(session.getState().document.currentLayerId, 'ly-2')
})

test('assignLayer：POST /api/geo/layers/assign {ids, layerId}，归属更新且选择保持', async () => {
  const moved = layerDocument()
  moved.objects = moved.objects.map((object) =>
    object.id === 'pt-1' ? { ...object, layerId: 'ly-2' } : object,
  )
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () => response(200, layerState()),
    [GEO_ENDPOINTS.layerAssign]: () =>
      response(200, { ok: true, ids: ['pt-1'], document: moved, history: LAYER_HISTORY }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  session.select('pt-1')
  const result = await session.assignLayer(['pt-1'], 'ly-2')
  assert.equal(result.ok, true)
  assert.deepEqual(result.ids, ['pt-1'])
  assert.equal(calls[1].path, '/api/geo/layers/assign')
  assert.deepEqual(calls[1].body, { ids: ['pt-1'], layerId: 'ly-2' })
  assert.equal(session.getState().document.objects[0].layerId, 'ly-2')
  assert.equal(session.getState().selectedId, 'pt-1')
  // 空 ids 零请求。
  const empty = await session.assignLayer([], 'ly-2')
  assert.equal(empty.ok, false)
  assert.equal(calls.length, 2)
})

test('图层写操作：未加载直接拒绝且零请求', async () => {
  const { fetchImpl, calls } = mockFetch({})
  const session = createGeoSession({ fetchImpl })
  for (const result of [
    await session.createLayer({ name: '墙体' }),
    await session.updateLayer('ly-1', { name: 'x' }),
    await session.deleteLayer('ly-1'),
    await session.setCurrentLayer('ly-1'),
    await session.assignLayer(['pt-1'], 'ly-1'),
  ]) {
    assert.equal(result.ok, false)
    assert.equal(result.code, 'geo-not-loaded')
  }
  assert.equal(calls.length, 0)
})

test('隐藏/锁定后清掉选择：图层改为隐藏时 selectedId 归零', async () => {
  const hidden = layerDocument()
  hidden.layers = hidden.layers.map((layer) =>
    layer.id === 'ly-1' ? { ...layer, visible: false } : layer,
  )
  const { fetchImpl } = mockFetch({
    [GEO_ENDPOINTS.state]: () => response(200, layerState()),
    [GEO_ENDPOINTS.layerUpdate]: () =>
      response(200, { ok: true, document: hidden, history: LAYER_HISTORY }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  session.select('pt-1')
  assert.equal(session.getState().selectedId, 'pt-1')
  const result = await session.updateLayer('ly-1', { visible: false })
  assert.equal(result.ok, true)
  assert.equal(session.getState().selectedId, null)
  assert.deepEqual(session.getState().selectedIds, [])
  // 锁定同理。
  session.select('pt-1')
  assert.equal(session.getState().selectedId, null, '隐藏状态下不可选中')
})

test('多选：selectMany/toggleSelect 维护主选择与 selectedIds', async () => {
  const { fetchImpl } = mockFetch({
    [GEO_ENDPOINTS.state]: () => response(200, layerState()),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  session.selectMany(['pt-1', 'pt-2'])
  assert.deepEqual(session.getState().selectedIds, ['pt-1', 'pt-2'])
  assert.equal(session.getState().selectedId, 'pt-1')
  session.toggleSelect('pt-1')
  assert.deepEqual(session.getState().selectedIds, ['pt-2'])
  assert.equal(session.getState().selectedId, 'pt-2')
  session.toggleSelect('pt-1')
  assert.deepEqual(session.getState().selectedIds, ['pt-2', 'pt-1'])
  session.select('pt-1')
  assert.deepEqual(session.getState().selectedIds, ['pt-1'])
  // 不存在的 id 不会进入选择。
  session.selectMany(['pt-1', 'pt-9'])
  assert.deepEqual(session.getState().selectedIds, ['pt-1'])
})

test('selectLayer：选中图层供 rename/color/delete 使用，无效 id 清空', async () => {
  const { fetchImpl } = mockFetch({
    [GEO_ENDPOINTS.state]: () => response(200, layerState()),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  assert.equal(session.getState().selectedLayerId, null)
  session.selectLayer('ly-2')
  assert.equal(session.getState().selectedLayerId, 'ly-2')
  session.selectLayer('ly-9')
  assert.equal(session.getState().selectedLayerId, null)
})

test('createBatch：POST /objects/batch 原样提交，成功后选中第一个新对象', async () => {
  const twoPoints = {
    ...EMPTY_DOCUMENT,
    counters: { point: 2, curve: 0, surface: 0 },
    objects: normalizeLegacyObjects([
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [1, 0, 0] },
    ]),
  }
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, { ok: true, document: pointDocument(), history: { canUndo: false, canRedo: false, depth: 0 } }),
    [GEO_ENDPOINTS.objectsBatch]: () =>
      response(200, {
        ok: true,
        ids: ['pt-1', 'pt-2'],
        document: twoPoints,
        history: { canUndo: true, canRedo: false, depth: 1, undoLabel: '批量创建几何对象' },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  assert.equal((await session.load()).ok, true)

  const payloads = [
    { kind: 'point', point: [0, 0, 0] },
    { kind: 'point', point: [1, 0, 0] },
  ]
  const result = await session.createBatch(payloads)
  assert.equal(result.ok, true)
  assert.deepEqual(result.ids, ['pt-1', 'pt-2'])
  const batchCall = calls.find((call) => call.path === GEO_ENDPOINTS.objectsBatch)
  assert.ok(batchCall !== undefined)
  assert.equal(batchCall.method, 'POST')
  assert.deepEqual(batchCall.body, { objects: payloads })
  const state = session.getState()
  assert.equal(state.objectCount, 2)
  assert.deepEqual(state.history, {
    canUndo: true,
    canRedo: false,
    depth: 1,
    undoLabel: '批量创建几何对象',
  })
  // 默认主选择是第一段；求交需要多选时命令层再 selectMany。
  assert.equal(state.selectedId, 'pt-1')
  session.selectMany(result.ids)
  assert.deepEqual(session.getSelectedIds(), ['pt-1', 'pt-2'])

  // 空数组/缺 kind 在客户端先拒绝，不发注定 400 的请求。
  const before = calls.filter((call) => call.path === GEO_ENDPOINTS.objectsBatch).length
  const empty = await session.createBatch([])
  assert.equal(empty.ok, false)
  assert.equal(empty.code, 'geo-invalid-parameter')
  const noKind = await session.createBatch([{ point: [0, 0, 0] }])
  assert.equal(noKind.ok, false)
  assert.equal(noKind.code, 'geo-invalid-parameter')
  assert.equal(
    calls.filter((call) => call.path === GEO_ENDPOINTS.objectsBatch).length,
    before,
  )
})

test('createBatch：服务端 422 原文透出，文档与选择保持原状', async () => {
  const { fetchImpl } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, { ok: true, document: pointDocument(), history: { canUndo: false, canRedo: false, depth: 0 } }),
    [GEO_ENDPOINTS.objectsBatch]: () =>
      response(422, {
        ok: false,
        error: { code: 'geo-invalid-document', message: '批量创建几何对象后文档校验未通过：geo-ref-missing' },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  const before = session.getState()
  const result = await session.createBatch([
    { kind: 'point', point: [0, 0, 0] },
    { kind: 'line', start: 'pt-1', end: 'pt-99' },
  ])
  assert.equal(result.ok, false)
  assert.equal(result.code, 'geo-invalid-document')
  assert.match(result.message, /geo-ref-missing/)
  assert.equal(session.getState().objectCount, before.objectCount)
  assert.equal(session.getState().history.depth, 0)
})

/* ───────────────────── 3dm 交换（M6/P183） ───────────────────── */

function twoLayerDocument() {
  return {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: [
      { id: 'ly-1', name: '结构', visible: true, locked: false, order: 0 },
      { id: 'ly-2', name: '梁', visible: true, locked: false, order: 1, parentId: 'ly-1' },
    ],
    currentLayerId: 'ly-1',
    counters: { point: 1, curve: 1, surface: 0, mesh: 0, layer: 2 },
    objects: normalizeLegacyObjects([
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'circle', id: 'cv-1', layerId: 'ly-2', center: 'pt-1', normal: [0, 0, 1], radius: 1 },
    ]),
  }
}

test('import3dm：POST /import-3dm 带 {bytesBase64}，成功后替换文档、清选择与历史', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, { ok: true, document: pointDocument(), history: { canUndo: false, canRedo: false, depth: 0 } }),
    [GEO_ENDPOINTS.import3dm]: () =>
      response(200, {
        ok: true,
        document: twoLayerDocument(),
        history: { canUndo: false, canRedo: false, depth: 0 },
        warnings: ['样条 1 以控制点写入 3dm', '', 42],
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  session.select('pt-1')
  assert.equal(session.getState().selectedId, 'pt-1')

  const result = await session.import3dm('AAECAwQ=')
  assert.equal(result.ok, true)
  assert.equal(calls[1].path, '/api/geo/import-3dm')
  assert.equal(calls[1].method, 'POST')
  assert.deepEqual(calls[1].body, { bytesBase64: 'AAECAwQ=' })
  assert.deepEqual(result.warnings, ['样条 1 以控制点写入 3dm'], '只保留可读字符串')
  assert.equal(session.getState().document.layers.length, 2)
  assert.equal(session.getState().objectCount, 2)
  assert.equal(session.getState().selectedId, null, '换文档后旧选择必须清空')
  assert.equal(session.getState().history.depth, 0)
})

test('import3dm：未加载也能导入；坏文件 400 原文透出且保留当前文档', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.import3dm]: () =>
      response(400, {
        ok: false,
        error: { code: 'geo-3dm-invalid', message: '不是有效的 3dm 文件', field: 'bytesBase64' },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  assert.equal(session.getState().loaded, false)

  const result = await session.import3dm('!!!')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'geo-3dm-invalid')
  assert.match(result.message, /不是有效的 3dm/)
  assert.equal(session.getState().loaded, false)
  assert.equal(session.getState().document, null)
  assert.equal(calls.length, 1)

  // 空 base64 在客户端先拒绝，不发注定 400 的请求。
  const empty = await session.import3dm('')
  assert.equal(empty.ok, false)
  assert.equal(empty.code, 'geo-invalid-parameter')
  assert.equal(calls.length, 1)
})

test('export3dm：POST /export-3dm 返回文件名/字节/warnings；未加载不发请求', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, { ok: true, document: twoLayerDocument(), history: { canUndo: false, canRedo: false, depth: 0 } }),
    [GEO_ENDPOINTS.export3dm]: () =>
      response(200, {
        ok: true,
        filename: 'model.3dm',
        bytesBase64: 'AAECAwQ=',
        warnings: ['样条 1 以控制点写入 3dm'],
      }),
  })
  const unloaded = createGeoSession({ fetchImpl })
  const blocked = await unloaded.export3dm()
  assert.equal(blocked.ok, false)
  assert.equal(blocked.code, 'geo-not-loaded')
  assert.equal(calls.length, 0, '未加载时零请求')

  const session = createGeoSession({ fetchImpl })
  await session.load()
  const result = await session.export3dm()
  assert.equal(result.ok, true)
  assert.equal(result.filename, 'model.3dm')
  assert.equal(result.bytesBase64, 'AAECAwQ=')
  assert.deepEqual(result.warnings, ['样条 1 以控制点写入 3dm'])
  assert.equal(session.getState().objectCount, 2, '导出不改文档')
  assert.equal(calls[1].path, '/api/geo/export-3dm')
  assert.equal(calls[1].method, 'POST')
  assert.equal(calls[1].body, undefined)

  // 响应缺字节按非法响应处理，不下载 0 字节文件。
  const emptySession = createGeoSession({
    fetchImpl: mockFetch({
      [GEO_ENDPOINTS.state]: () =>
        response(200, { ok: true, document: pointDocument(), history: { canUndo: false, canRedo: false, depth: 0 } }),
      [GEO_ENDPOINTS.export3dm]: () => response(200, { ok: true, filename: 'model.3dm' }),
    }).fetchImpl,
  })
  await emptySession.load()
  const missingBytes = await emptySession.export3dm()
  assert.equal(missingBytes.ok, false)
  assert.equal(missingBytes.code, 'geo-invalid-response')
})

test('updateBatch：POST /api/geo/update/batch 原样提交 patches，选择保持', async () => {
  const moved = {
    ...pointDocument(),
    objects: normalizeLegacyObjects([{ kind: 'point', id: 'pt-1', point: [3, 5, 0] }]),
  }
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, { ok: true, document: pointDocument(), history: { canUndo: true, canRedo: false, depth: 1 } }),
    [GEO_ENDPOINTS.updateBatch]: () =>
      response(200, {
        ok: true,
        ids: ['pt-1'],
        document: moved,
        history: { canUndo: true, canRedo: false, depth: 2, undoLabel: '批量更新几何对象' },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  session.select('pt-1')

  const result = await session.updateBatch([{ id: 'pt-1', patch: { point: [3, 5, 0] } }])
  assert.equal(result.ok, true)
  assert.deepEqual(result.ids, ['pt-1'])
  assert.equal(calls[1].path, '/api/geo/update/batch')
  assert.equal(calls[1].method, 'POST')
  assert.deepEqual(calls[1].body, { patches: [{ id: 'pt-1', patch: { point: [3, 5, 0] } }] })
  // 批量更新是原地改字段：id 不变，选择保留（可以继续拖下一次）。
  assert.deepEqual(session.getState().selectedIds, ['pt-1'])
  assert.deepEqual(session.getState().document.objects[0].point, [3, 5, 0])
  assert.equal(session.getState().history.depth, 2)
  assert.equal(session.getState().history.undoLabel, '批量更新几何对象')

  // 空数组 / 形状不对在客户端就拦下（零请求）。
  const before = calls.length
  const empty = await session.updateBatch([])
  assert.equal(empty.ok, false)
  assert.equal(empty.code, 'geo-invalid-parameter')
  const malformed = await session.updateBatch([{ id: 'pt-1' }])
  assert.equal(malformed.ok, false)
  assert.equal(calls.length, before, '非法批量零请求')
})

test('updateBatch：服务端 422 原文透出，文档与选择保持原状', async () => {
  const { fetchImpl } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, { ok: true, document: pointDocument(), history: { canUndo: true, canRedo: false, depth: 1 } }),
    [GEO_ENDPOINTS.updateBatch]: () =>
      response(422, {
        ok: false,
        error: { code: 'geo-invalid-document', message: '批量更新几何对象后文档校验未通过（1 项错误）：直线退化' },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  session.select('pt-1')
  const result = await session.updateBatch([{ id: 'pt-1', patch: { point: [9, 9, 9] } }])
  assert.equal(result.ok, false)
  assert.equal(result.code, 'geo-invalid-document')
  assert.ok(result.message.includes('直线退化'))
  assert.deepEqual(session.getState().selectedIds, ['pt-1'])
  assert.deepEqual(session.getState().document.objects[0].point, [3, 4, 0], '失败不改文档')
})

test('appendSelect：Shift 追加不取消；重复 id 与非法 id 不改变选择', async () => {
  const document = {
    ...pointDocument(),
    counters: { point: 2, curve: 0, surface: 0 },
    objects: normalizeLegacyObjects([
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [1, 0, 0] },
    ]),
  }
  const { fetchImpl } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, { ok: true, document, history: { canUndo: false, canRedo: false, depth: 0 } }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  session.select('pt-1')
  session.appendSelect('pt-2')
  assert.deepEqual(session.getState().selectedIds, ['pt-1', 'pt-2'])
  // 已选中再 Shift 点击：保持不动（不是切换）。
  session.appendSelect('pt-1')
  assert.deepEqual(session.getState().selectedIds, ['pt-1', 'pt-2'])
  session.appendSelect('pt-99')
  assert.deepEqual(session.getState().selectedIds, ['pt-1', 'pt-2'])
})

test('createBatch：曲线点 id 入参同样归一化为坐标后提交（P231 兼容）', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, {
        ok: true,
        document: curveDocument(),
        history: { canUndo: false, canRedo: false, depth: 0 },
      }),
    [GEO_ENDPOINTS.objectsBatch]: () =>
      response(200, {
        ok: true,
        ids: ['cv-5'],
        document: curveDocument(),
        history: { canUndo: true, canRedo: false, depth: 1 },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  const created = await session.createBatch([
    {
      kind: 'nurbs-curve',
      primitive: { kind: 'line', start: 'pt-2', end: 'pt-4' },
    },
    {
      kind: 'nurbs-curve',
      primitive: { kind: 'spline', fitPoints: ['pt-5', 'pt-6'], closed: false },
    },
  ])
  assert.equal(created.ok, true)
  assert.deepEqual(calls[1].body, {
    objects: [
      {
        kind: 'nurbs-curve',
        primitive: { kind: 'line', start: [1, 0, 0], end: [-1, 0, 0] },
      },
      {
        kind: 'nurbs-curve',
        primitive: {
          kind: 'spline',
          fitPoints: [
            [2, 1, 0],
            [3, 1, 0],
          ],
          closed: false,
        },
      },
    ],
  })
})

/* ───────────── P292：控制点多选集合 ───────────── */

function multiCurveDocument() {
  return {
    ...EMPTY_DOCUMENT,
    counters: { point: 0, curve: 4, surface: 0 },
    objects: normalizeLegacyObjects([
      {
        kind: 'polyline',
        id: 'cv-1',
        layerId: 'ly-1',
        points: [
          [0, 0, 0],
          [1, 0, 0],
          [2, 0, 0],
        ],
        closed: false,
      },
      {
        kind: 'polyline',
        id: 'cv-2',
        layerId: 'ly-1',
        points: [
          [0, 1, 0],
          [1, 1, 0],
        ],
        closed: false,
      },
    ]),
  }
}

test('selectControlPoints：跨曲线 append/remove/toggle，对象选择取锚点曲线', async () => {
  const { fetchImpl } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, {
        ok: true,
        document: multiCurveDocument(),
        history: { canUndo: false, canRedo: false, depth: 0 },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  const first = session.selectControlPoints([{ curveId: 'cv-1', groupIndex: 0, pointIndex: 0 }], {
    mode: 'replace',
  })
  assert.deepEqual(first, [{ curveId: 'cv-1', groupIndex: 0, pointIndex: 0 }])
  assert.deepEqual(session.getState().selectedIds, ['cv-1'])
  assert.deepEqual(session.getState().controlPointSelection, {
    curveId: 'cv-1',
    groupIndex: 0,
    pointIndex: 0,
  })

  const apppended = session.selectControlPoints(
    [{ curveId: 'cv-2', groupIndex: 0, pointIndex: 1 }],
    { mode: 'append' },
  )
  assert.equal(apppended.length, 2)
  assert.deepEqual(session.getState().selectedIds, ['cv-1', 'cv-2'])
  assert.equal(session.getState().controlPointSelectionSet.length, 2)

  // Ctrl 切换：已选 → 减选；焦点回落到仍在集合里的最后一项。
  const removed = session.selectControlPoints(
    [{ curveId: 'cv-1', groupIndex: 0, pointIndex: 0 }],
    { mode: 'toggle' },
  )
  assert.deepEqual(removed, [{ curveId: 'cv-2', groupIndex: 0, pointIndex: 1 }])
  // 虚拟控制点选择不破坏对象选择：两条曲线仍选中。
  assert.deepEqual(session.getState().selectedIds, ['cv-1', 'cv-2'])
  assert.deepEqual(session.getState().controlPointSelection, {
    curveId: 'cv-2',
    groupIndex: 0,
    pointIndex: 1,
  })

  // 减光：对象选择保持不动。
  session.selectControlPoints([{ curveId: 'cv-2', groupIndex: 0, pointIndex: 1 }], {
    mode: 'remove',
  })
  assert.equal(session.getState().controlPointSelectionSet.length, 0)
  assert.equal(session.getState().controlPointSelection, null)
  assert.deepEqual(session.getState().selectedIds, ['cv-1', 'cv-2'])
})

test('对象选择变化：同一曲线保留控制点集合，换对象清空', async () => {
  const { fetchImpl } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, {
        ok: true,
        document: multiCurveDocument(),
        history: { canUndo: false, canRedo: false, depth: 0 },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  session.selectControlPoints([{ curveId: 'cv-1', groupIndex: 0, pointIndex: 1 }], {
    mode: 'replace',
  })
  session.select('cv-1')
  assert.equal(session.getState().controlPointSelectionSet.length, 1)
  session.select('cv-2')
  assert.equal(session.getState().controlPointSelectionSet.length, 0)
  assert.equal(session.getState().controlPointSelection, null)
})

test('applyDocument：控制点被删/曲线变短后集合自动归一化', async () => {
  const shorter = {
    ...multiCurveDocument(),
    objects: normalizeLegacyObjects([
      {
        kind: 'polyline',
        id: 'cv-1',
        layerId: 'ly-1',
        points: [
          [0, 0, 0],
          [1, 0, 0],
        ],
        closed: false,
      },
      multiCurveDocument().objects[1],
    ]),
  }
  const { fetchImpl } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, {
        ok: true,
        document: multiCurveDocument(),
        history: { canUndo: false, canRedo: false, depth: 0 },
      }),
    [GEO_ENDPOINTS.update]: () =>
      response(200, {
        ok: true,
        document: shorter,
        history: { canUndo: true, canRedo: false, depth: 1 },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  session.selectControlPoints(
    [
      { curveId: 'cv-1', groupIndex: 0, pointIndex: 2 },
      { curveId: 'cv-2', groupIndex: 0, pointIndex: 0 },
    ],
    { mode: 'replace' },
  )
  assert.equal(session.getState().controlPointSelectionSet.length, 2)
  const result = await session.update('cv-1', { points: [[0, 0, 0], [1, 0, 0]] })
  assert.equal(result.ok, true)
  assert.deepEqual(session.getState().controlPointSelectionSet, [
    { curveId: 'cv-2', groupIndex: 0, pointIndex: 0 },
  ])
  assert.deepEqual(session.getState().controlPointSelection, {
    curveId: 'cv-2',
    groupIndex: 0,
    pointIndex: 0,
  })
})

test('DXF：旧服务端 404 换成可执行的“重启服务端”说明，不显示“接口不存在”', async () => {
  const { fetchImpl } = mockFetch({
    [GEO_ENDPOINTS.importDxf]: () =>
      response(404, {
        ok: false,
        error: { code: 'geo-unknown-route', message: '接口不存在：/api/geo/import-dxf' },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  const result = await session.importDxf('AAAA')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'geo-unknown-route')
  // 原文“接口不存在”被替换成可操作说明（旧版本/未装配 → 重启）。
  assert.doesNotMatch(result.message, /^接口不存在/)
  assert.match(result.message, /旧版本/)
  assert.match(result.message, /重启演示服务/)
  assert.match(result.message, /\/api\/geo\/import-dxf/)
})

test('DXF：draft wasm 不可用的 503 原文照常透出（含怎么配）', async () => {
  const { fetchImpl } = mockFetch({
    [GEO_ENDPOINTS.importDxf]: () =>
      response(503, {
        ok: false,
        error: {
          code: 'dxf-module-missing',
          message: '未配置 DXF 内核：请设置 DXF_MODULE 指向 draft-rs 的 WASM 产物。',
          field: 'dxf',
        },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  const result = await session.importDxf('AAAA')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'dxf-module-missing')
  assert.match(result.message, /DXF_MODULE/)
  assert.doesNotMatch(result.message, /接口不存在/)
})

test('删除的 lastMutation 提示：remove 给 delete，后续其它写入/加载清空', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.delete]: () =>
      response(200, {
        ok: true,
        deleted: 'pt-1',
        document: { ...EMPTY_DOCUMENT },
        history: { canUndo: true, canRedo: false, depth: 1 },
      }),
    [GEO_ENDPOINTS.state]: () =>
      response(200, {
        ok: true,
        document: { ...EMPTY_DOCUMENT },
        history: { canUndo: false, canRedo: false, depth: 0 },
      }),
  })
  const session = createGeoSession({ fetchImpl })
  assert.equal(session.getState().lastMutation, null)
  await session.load()
  const removed = await session.remove('pt-1')
  assert.equal(removed.ok, true)
  // 视口据此只脏更新受影响分块（P301）；ids 必须是字符串。
  assert.deepEqual(session.getState().lastMutation, {
    kind: 'delete',
    ids: ['pt-1'],
  })
  assert.deepEqual(calls[1], {
    path: '/api/geo/delete',
    method: 'POST',
    body: { id: 'pt-1' },
    headers: { accept: 'application/json', 'content-type': 'application/json', 'x-bio-delta': '1' },
  })
  // 再 load 一次（清空提示），证明其它路径不会让视口继续按删除增量更新。
  await session.load()
  assert.equal(session.getState().lastMutation, null)
})


/* ─────────────── M0：统一文件 IO 的导入来源 ─────────────── */

test('fileSourcePayloadOf：旧 base64 字符串 / {bytesBase64} 原样保留', () => {
  assert.deepEqual(fileSourcePayloadOf('QUJD'), { ok: true, payload: { bytesBase64: 'QUJD' } })
  assert.deepEqual(fileSourcePayloadOf({ bytesBase64: 'QUJD' }), {
    ok: true,
    payload: { bytesBase64: 'QUJD' },
  })
  assert.equal(fileSourcePayloadOf('').ok, false)
  assert.equal(fileSourcePayloadOf(null).ok, false)
  assert.equal(fileSourcePayloadOf({}).ok, false)
})

test('fileSourcePayloadOf：path 来源 → {source:{kind:path}}（name 可选）', () => {
  assert.deepEqual(fileSourcePayloadOf({ kind: 'path', path: ' /allowed/a.3dm ' }), {
    ok: true,
    payload: { source: { kind: 'path', path: '/allowed/a.3dm' } },
  })
  assert.deepEqual(fileSourcePayloadOf({ kind: 'path', path: '/allowed/a.3dm', name: ' a.3dm ' }), {
    ok: true,
    payload: { source: { kind: 'path', path: '/allowed/a.3dm', name: 'a.3dm' } },
  })
  assert.equal(fileSourcePayloadOf({ kind: 'path', path: '   ' }).ok, false)
})

test('fileSourcePayloadOf：upload 来源 → {source:{kind:upload}}（bytes 分块编码 / 预编码复用）', () => {
  const bytes = new TextEncoder().encode('3dm-bytes')
  const expected = Buffer.from(bytes).toString('base64')
  assert.deepEqual(fileSourcePayloadOf({ kind: 'upload', name: 'a.3dm', bytes }), {
    ok: true,
    payload: { source: { kind: 'upload', name: 'a.3dm', bytesBase64: expected } },
  })
  assert.deepEqual(
    fileSourcePayloadOf({ kind: 'upload', name: 'a.dxf', bytesBase64: expected }),
    { ok: true, payload: { source: { kind: 'upload', name: 'a.dxf', bytesBase64: expected } } },
  )
  assert.equal(fileSourcePayloadOf({ kind: 'upload', name: 'x' }).ok, false)
})

test('import3dm：路径来源发 {source} 且整份替换文档', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.import3dm]: ({ body }) =>
      response(200, {
        ok: true,
        document: pointDocument(),
        history: HISTORY,
        warnings: [],
        echo: body,
      }),
  })
  const session = createGeoSession({ fetchImpl })
  const result = await session.import3dm({ kind: 'path', path: '/allowed/a.3dm' })
  assert.equal(result.ok, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].path, '/api/geo/import-3dm')
  assert.equal(calls[0].method, 'POST')
  assert.deepEqual(calls[0].body, { source: { kind: 'path', path: '/allowed/a.3dm' } })
})

test('importDxf：upload 来源发 {source:{kind:upload}} 且保留 delta 头', async () => {
  const bytes = new TextEncoder().encode('dxf')
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.importDxf]: () =>
      response(200, {
        ok: true,
        ids: ['c-1'],
        count: 1,
        document: pointDocument(),
        history: HISTORY,
      }),
  })
  const session = createGeoSession({ fetchImpl })
  const result = await session.importDxf({ kind: 'upload', name: 'a.dxf', bytes })
  assert.equal(result.ok, true)
  assert.equal(calls[0].path, '/api/geo/import-dxf')
  assert.deepEqual(calls[0].body, {
    source: {
      kind: 'upload',
      name: 'a.dxf',
      bytesBase64: Buffer.from(bytes).toString('base64'),
    },
  })
  assert.equal(calls[0].headers['x-geo-delta'], undefined)
})

/* ─────────────────────────── M1：导出目标（sink） ─────────────────────────── */

test('export3dm(sink)：请求体带 {sink}，服务端写盘后回 savedPath（没有可下载字节）', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, { ok: true, document: pointDocument(), history: { canUndo: false, canRedo: false, depth: 0 } }),
    [GEO_ENDPOINTS.export3dm]: () =>
      response(200, {
        ok: true,
        filename: 'model.3dm',
        savedPath: '/tmp/roots/out/model.3dm',
        bytes: 128,
        warnings: [],
      }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  const result = await session.export3dm({ kind: 'path', path: '/tmp/roots/out/model.3dm' })
  assert.equal(result.ok, true)
  assert.equal(result.saved, true)
  assert.equal(result.savedPath, '/tmp/roots/out/model.3dm')
  assert.equal(result.filename, 'model.3dm')
  assert.equal(result.bytesBase64, undefined, '路径态没有可下载字节')
  assert.deepEqual(calls[1].body, { sink: { kind: 'path', path: '/tmp/roots/out/model.3dm' } })
  assert.equal(session.getState().objectCount, 1, '导出不改文档')
})

test('exportDxf(sink)：请求体带 {sink}，服务端写盘后回 savedPath；下载态仍是空体 {}', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_ENDPOINTS.state]: () =>
      response(200, { ok: true, document: twoLayerDocument(), history: { canUndo: false, canRedo: false, depth: 0 } }),
    [GEO_ENDPOINTS.exportDxf]: ({ body }) =>
      body?.sink?.kind === 'path'
        ? response(200, {
            ok: true,
            format: 'dxf',
            filename: 'model.dxf',
            savedPath: '/tmp/roots/out/model.dxf',
            bytes: 64,
            stats: { entities: 2 },
            skipped: [],
            notes: [],
            layers: [],
          })
        : response(200, {
            ok: true,
            format: 'dxf',
            filename: 'model.dxf',
            bytesBase64: 'RFhG',
            bytes: 64,
            stats: { entities: 2 },
            skipped: [],
            notes: [],
            layers: [],
          }),
  })
  const session = createGeoSession({ fetchImpl })
  await session.load()
  const result = await session.exportDxf({ kind: 'path', path: '/tmp/roots/out/model.dxf' })
  assert.equal(result.ok, true)
  assert.equal(result.saved, true)
  assert.equal(result.savedPath, '/tmp/roots/out/model.dxf')
  assert.deepEqual(calls[1].body, { sink: { kind: 'path', path: '/tmp/roots/out/model.dxf' } })

  // 下载态：没有 sink 时保持既有空请求体（服务端两个版本都认识）。
  const plain = await session.exportDxf()
  assert.equal(plain.ok, true)
  assert.equal(plain.saved, undefined)
  assert.deepEqual(calls[2].body, {})
})
