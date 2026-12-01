/**
 * 会话层测试（Node + mock fetch，不加载 three / DOM）。
 *
 * 重点不是覆盖率，而是四条**不能出错的行为**：
 *  - 内核 503 时创建直接拒绝、原文透出、不产生假 body；
 *  - 创建走 create → tessellate 两步，网格进会话、mass 保留；
 *  - 非法参数显示服务端原文（不是"操作失败"）；
 *  - 清空会逐个 dispose，并清掉本地画布数据。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createSolidSession } from '../session.js'
import { SOLID_ENDPOINTS } from '../solid-api.js'

const MESH = {
  positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
  normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
  indices: [0, 1, 2],
  edges: [0, 0, 0, 1, 0, 0],
}

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      if (body === undefined) throw new Error('no json')
      return body
    },
    async text() {
      return typeof body === 'string' ? body : JSON.stringify(body)
    },
  }
}

/** 按 URL 路由的 mock；记录每次调用，便于断言顺序/次数。 */
function mockFetch(routes) {
  const calls = []
  const fetchImpl = async (path, init = {}) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ path, method: init.method ?? 'GET', body })
    const handler = routes[path]
    if (handler === undefined) return response(404, { error: { code: 'not-found', message: `没有 ${path}` } })
    return handler({ path, method: init.method ?? 'GET', body, calls })
  }
  return { fetchImpl, calls }
}

test('内核 503：状态显示原文，创建被拒绝且不产生假 body', async () => {
  const { fetchImpl, calls } = mockFetch({
    [SOLID_ENDPOINTS.status]: () =>
      response(503, {
        ok: false,
        error: { code: 'kernel-not-ready', message: 'OCCT wasm 尚未加载完成' },
      }),
  })
  const session = createSolidSession({ fetchImpl })
  const status = await session.refreshStatus()
  assert.equal(status.ok, false)
  assert.equal(status.message, 'OCCT wasm 尚未加载完成')
  const state = session.getState()
  assert.equal(state.kernel.ready, false)
  assert.equal(state.kernel.message, 'OCCT wasm 尚未加载完成')

  const created = await session.create('box')
  assert.equal(created.ok, false)
  assert.equal(created.message, 'OCCT wasm 尚未加载完成')
  assert.equal(session.getState().bodies.length, 0)
  assert.deepEqual(
    calls.map((call) => call.path),
    [SOLID_ENDPOINTS.status],
    '未就绪时不应再发 create',
  )
})

test('创建成功：create → tessellate，mass / 网格进入会话', async () => {
  const { fetchImpl, calls } = mockFetch({
    [SOLID_ENDPOINTS.status]: () => response(200, { ok: true, bodies: [{ bodyId: 7 }], version: 'occt' }),
    [SOLID_ENDPOINTS.create]: () => response(200, { ok: true, bodyId: 7, mass: 1000 }),
    [SOLID_ENDPOINTS.tessellate]: () => response(200, { ok: true, mesh: MESH, faceCount: 1, triangleCount: 1 }),
  })
  const session = createSolidSession({ fetchImpl })
  assert.equal((await session.refreshStatus()).ok, true)

  const created = await session.create('box')
  assert.deepEqual(created, { ok: true, bodyId: 7 })
  const state = session.getState()
  assert.equal(state.bodies.length, 1)
  assert.equal(state.bodies[0].bodyId, 7)
  assert.equal(state.bodies[0].mass, 1000)
  assert.equal(state.bodies[0].mesh.positions.length, 9)
  assert.equal(state.bodies[0].triangleCount, 1)
  const createCall = calls.find((call) => call.path === SOLID_ENDPOINTS.create)
  assert.deepEqual(createCall.body, {
    kind: 'box',
    size: [1, 1, 1],
    position: [0, 0, 0],
  })
  const tessellateCall = calls.find((call) => call.path === SOLID_ENDPOINTS.tessellate)
  assert.deepEqual(tessellateCall.body, { bodyId: 7 })
})

test('非法参数：服务端 message 原样返回（不改成"操作失败"）', async () => {
  const { fetchImpl } = mockFetch({
    [SOLID_ENDPOINTS.status]: () => response(200, { ok: true, bodies: [] }),
    [SOLID_ENDPOINTS.create]: () =>
      response(400, {
        ok: false,
        error: { code: 'invalid-parameter', message: 'size.x 必须为正数（收到 0）', field: 'size.x' },
      }),
  })
  const session = createSolidSession({ fetchImpl })
  await session.refreshStatus()
  const created = await session.create('box')
  assert.equal(created.ok, false)
  assert.equal(created.message, 'size.x 必须为正数（收到 0）')
  assert.equal(session.getState().bodies.length, 0)
})

test('清空：本地网格 ∪ status 里的体都 dispose；失败原因透出', async () => {
  let disposed = 0
  const { fetchImpl } = mockFetch({
    // status 里还有一个"别处建出来、本地没网格"的体 99：清空也要把它算上。
    [SOLID_ENDPOINTS.status]: () => response(200, { ok: true, bodies: [{ bodyId: 99 }] }),
    [SOLID_ENDPOINTS.create]: ({ calls }) =>
      response(200, { ok: true, bodyId: calls.filter((call) => call.path === SOLID_ENDPOINTS.create).length }),
    [SOLID_ENDPOINTS.tessellate]: () => response(200, { ok: true, mesh: MESH }),
    [SOLID_ENDPOINTS.dispose]: () => {
      disposed += 1
      return disposed === 2
        ? response(409, { ok: false, error: { code: 'body-in-use', message: 'body 2 正被布尔操作引用' } })
        : response(200, { ok: true })
    },
  })
  const session = createSolidSession({ fetchImpl })
  await session.refreshStatus()
  await session.create('box')
  await session.create('cylinder')
  assert.equal(session.getState().bodies.length, 2)

  const result = await session.deleteAll()
  assert.equal(result.ok, false)
  assert.equal(result.message, 'body 2 正被布尔操作引用')
  assert.equal(session.getState().bodies.length, 0, '本地画布仍清空，残留交给下一次 status 如实显示')
  assert.equal(disposed, 3, '两个本地体 + status 里的体 99')
})

test('刷新已有 body：syncExistingBodies 拉网格，单个失败不影响其它', async () => {
  const { fetchImpl } = mockFetch({
    [SOLID_ENDPOINTS.status]: () =>
      response(200, { ok: true, bodies: [{ bodyId: 1 }, { bodyId: 2 }] }),
    [SOLID_ENDPOINTS.tessellate]: ({ body }) =>
      body.bodyId === 2
        ? response(500, { ok: false, error: { code: 'tessellate-failed', message: 'body 2 已失效' } })
        : response(200, { ok: true, mesh: MESH }),
  })
  const session = createSolidSession({ fetchImpl })
  await session.refreshStatus()
  const result = await session.syncExistingBodies()
  assert.equal(result.ok, false)
  assert.equal(result.message, 'body 2 已失效')
  assert.equal(session.getState().bodies.length, 1)
  assert.equal(session.getState().bodies[0].bodyId, 1)
})

test('导出 STEP：JSON base64 / 纯文本都接受，错误透出原文', async () => {
  const stepText = 'ISO-10303-21;\nEND-ISO-10303-21;\n'
  const routes = {
    [SOLID_ENDPOINTS.status]: () => response(200, { ok: true, bodies: 1, bodyIds: [7] }),
    [SOLID_ENDPOINTS.exportStep]: () => response(200, { ok: true, fileName: 'a.step', dataBase64: 'QUJD' }),
  }
  const { fetchImpl, calls } = mockFetch(routes)
  const session = createSolidSession({ fetchImpl })
  await session.refreshStatus()
  const exported = await session.exportStep()
  assert.deepEqual(exported, { ok: true, fileName: 'a.step', dataBase64: 'QUJD' })
  assert.deepEqual(calls.find((call) => call.path === SOLID_ENDPOINTS.exportStep).body, { bodyId: '7', format: 'step' })

  routes[SOLID_ENDPOINTS.exportStep] = () => response(200, stepText)
  const raw = await session.exportStep()
  assert.equal(raw.ok, true)
  assert.equal(raw.fileName, 'model.step')
  assert.match(raw.text, /ISO-10303-21/)

  routes[SOLID_ENDPOINTS.exportStep] = () =>
    response(500, { ok: false, error: { code: 'step-failed', message: '内核导出 STEP 失败：形状无效' } })
  const failed = await session.exportStep()
  assert.equal(failed.ok, false)
  assert.equal(failed.message, '内核导出 STEP 失败：形状无效')
})

test('选中体/面：单选清面、Ctrl 加选、面 toggle、越界面号拒绝', async () => {
  let created = 0
  const tessellation = {
    ok: true,
    mesh: { ...MESH, faceOfTriangle: [0] },
    faceCount: 6,
    triangleCount: 1,
  }
  const { fetchImpl } = mockFetch({
    [SOLID_ENDPOINTS.status]: () => response(200, { ok: true, bodies: [] }),
    [SOLID_ENDPOINTS.create]: () => {
      created += 1
      return response(200, { ok: true, bodyId: `body-${created}` })
    },
    [SOLID_ENDPOINTS.tessellate]: () => response(200, tessellation),
  })
  const session = createSolidSession({ fetchImpl })
  await session.refreshStatus()
  await session.create('box')
  await session.create('box')
  assert.equal(session.getState().bodies.length, 2)

  assert.equal(session.selectBody('body-1').ok, true)
  assert.equal(session.getState().selectedBodyId, 'body-1')
  assert.deepEqual(session.getState().selectedFaceIds, [])

  assert.equal(session.selectFace(0).ok, true)
  assert.deepEqual(session.getState().selectedFaceIds, [0])
  session.selectFace(0)
  assert.deepEqual(session.getState().selectedFaceIds, [], '再点同一个面取消')
  session.selectFace(2)
  session.selectFace(0)
  assert.deepEqual(session.getState().selectedFaceIds, [0, 2], '面号升序')
  const tooLarge = session.selectFace(6)
  assert.equal(tooLarge.ok, false)
  assert.match(tooLarge.message, /超出实体/)

  // 重新选中同一个体也清面：面选择不跨"选择动作"残留。
  session.selectBody('body-1')
  assert.deepEqual(session.getState().selectedFaceIds, [])

  assert.deepEqual(session.toggleBodySelection('body-1').selectedBodyIds, [])
  assert.deepEqual(session.toggleBodySelection('body-1').selectedBodyIds, ['body-1'])
  assert.deepEqual(session.toggleBodySelection('body-2').selectedBodyIds, ['body-1', 'body-2'])
  assert.equal(session.getState().selectedBodyId, 'body-2')

  const missing = session.selectBodies(['body-1', 'body-404'])
  assert.equal(missing.ok, false)
  assert.deepEqual(session.getState().selectedBodyIds, ['body-1', 'body-2'], '整批失败不改选择')
  session.selectBodies(null)
  assert.deepEqual(session.getState().selectedBodyIds, [])
  assert.equal(session.getState().selectedBodyId, null)
})

test('导入 STEP：把响应里的 bodyId/bodyIds/bodies 收集并网格化', async () => {
  const { fetchImpl, calls } = mockFetch({
    [SOLID_ENDPOINTS.status]: () => response(200, { ok: true, bodies: [] }),
    [SOLID_ENDPOINTS.importStep]: () => response(200, { ok: true, bodyIds: [3, 'b'] }),
    [SOLID_ENDPOINTS.tessellate]: () => response(200, { ok: true, mesh: MESH }),
  })
  const session = createSolidSession({ fetchImpl })
  await session.refreshStatus()
  const imported = await session.importStep({ name: 'a.step', dataBase64: 'QUJD' })
  assert.equal(imported.ok, true)
  assert.deepEqual(imported.bodyIds, [3, 'b'])
  assert.equal(session.getState().bodies.length, 2)
  const importCall = calls.find((call) => call.path === SOLID_ENDPOINTS.importStep)
  assert.deepEqual(importCall.body, { format: 'step', dataBase64: 'QUJD' })
})

test('P312：树里的眼睛只改显示状态（隐藏体不删、仍上报真实体数）', async () => {
  const { fetchImpl } = mockFetch({
    [SOLID_ENDPOINTS.status]: () => response(200, { ok: true, bodies: [{ bodyId: 'b-1' }] }),
    [SOLID_ENDPOINTS.create]: () => response(200, { ok: true, bodyId: 'b-1', mass: 1 }),
    [SOLID_ENDPOINTS.tessellate]: () => response(200, { ok: true, mesh: MESH }),
  })
  const session = createSolidSession({ fetchImpl })
  await session.refreshStatus()
  await session.create('box')
  assert.equal(session.getState().bodies[0].visible, true)

  const hidden = session.setBodyVisible('b-1', false)
  assert.deepEqual(hidden, { ok: true, bodyId: 'b-1', visible: false })
  assert.equal(session.getState().bodies[0].visible, false)
  assert.equal(session.getState().bodies.length, 1, '隐藏不是删除')
  assert.equal(session.setBodyVisible('missing', false).ok, false)

  session.setBodyVisible('b-1', true)
  assert.equal(session.getState().bodies[0].visible, true)
})

test('P312：删除单个实体走 dispose，只移除该体且保留其它选择', async () => {
  const { fetchImpl, calls } = mockFetch({
    [SOLID_ENDPOINTS.status]: () => response(200, { ok: true, bodies: [] }),
    [SOLID_ENDPOINTS.create]: () => response(200, { ok: true, bodyId: 1, mass: 1 }),
    [SOLID_ENDPOINTS.tessellate]: () => response(200, { ok: true, mesh: MESH }),
    [SOLID_ENDPOINTS.dispose]: () => response(200, { ok: true }),
  })
  const session = createSolidSession({ fetchImpl })
  await session.refreshStatus()
  await session.create('box')
  session.selectBody(1)
  const disposed = await session.disposeBody(1)
  assert.equal(disposed.ok, true)
  assert.equal(session.getState().bodies.length, 0)
  assert.deepEqual(session.getState().selectedBodyIds, [], '删掉主选中体后选择清空')
  assert.equal(calls.filter((call) => call.path === SOLID_ENDPOINTS.dispose).length, 1)
  assert.equal((await session.disposeBody(404)).ok, false)
})

test('P312：实体变换后重新 tessellate，网格引用换新（视口不会画旧网格）', async () => {
  let tessellateCount = 0
  const transformedMesh = {
    ...MESH,
    positions: [10, 0, 0, 11, 0, 0, 10, 1, 0],
  }
  const { fetchImpl, calls } = mockFetch({
    [SOLID_ENDPOINTS.status]: () => response(200, { ok: true, bodies: [] }),
    [SOLID_ENDPOINTS.create]: () => response(200, { ok: true, bodyId: 9, mass: 1 }),
    [SOLID_ENDPOINTS.transform]: () => response(200, { ok: true, bodyId: 9, mass: 1 }),
    [SOLID_ENDPOINTS.tessellate]: () => {
      tessellateCount += 1
      return response(200, {
        ok: true,
        mesh: tessellateCount === 1 ? MESH : transformedMesh,
        triangleCount: 1,
      })
    },
  })
  const session = createSolidSession({ fetchImpl })
  await session.refreshStatus()
  await session.create('box')
  const before = session.getState().bodies[0].mesh
  const result = await session.transformBody(9, { translate: [10, 0, 0] })
  assert.equal(result.ok, true)
  const after = session.getState().bodies[0].mesh
  assert.notEqual(after, before, '变换必须换一份网格引用')
  assert.equal(after.positions[0], 10)
  const transformCall = calls.find((call) => call.path === SOLID_ENDPOINTS.transform)
  assert.deepEqual(transformCall.body, { bodyId: 9, translate: [10, 0, 0] })
  assert.equal(await session.transformBody(9, {}).then((value) => value.ok), false, '空变换被拒绝')
})
