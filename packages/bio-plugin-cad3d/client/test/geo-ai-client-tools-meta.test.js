/**
 * R5 对象级元数据：三维客户端 AI 工具表的契约测试。
 *
 * 覆盖两件事：
 *  - 读：列表默认只给 `hasUserData`，`includeUserData:true` / 单对象详情给全量；
 *  - 写：`cad.update_objects` 的补丁校验矩阵（全部零请求）与“一批 = 一次
 *    `session.updateBatch`”（即服务端一条 undo）。
 *
 * 服务端语义由 `geo-user-meta-api.test.ts` 与 store 测试覆盖；这里只钉客户端
 * 发出去的请求体、错误码与返回值形状。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createCadClientTools } from '../geo-ai-client-tools.js'

const HISTORY = { canUndo: true, canRedo: false, depth: 1, undoLabel: '批量更新几何对象' }

function makeDocument(objects = []) {
  return {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: { point: 3, curve: 0, surface: 0, mesh: 0, layer: 1 },
    objects,
  }
}

const USER_STRINGS = { 构件编号: 'KZ-1', note: 'AI 写入' }
const USER_DATA = [
  {
    pluginId: '8f4e4f4e-0000-4000-8000-000000000001',
    classId: '11111111-2222-4333-8444-555555555555',
    className: 'TestUserData',
    dataBase64: 'AAECAw==',
    archiveVersion: 5,
  },
]

function pointObject(id, point, extra = {}) {
  return { kind: 'point', id, layerId: 'ly-1', point, ...extra }
}

/** 假会话：只实现本组工具用到的 getState / updateBatch。 */
function createMockSession({
  document = makeDocument(),
  updateBatchResult,
  updateDocumentResult,
} = {}) {
  const calls = []
  const state = {
    document,
    loaded: true,
    selectedIds: [],
    selectedId: null,
    history: { ...HISTORY },
  }
  return {
    calls,
    state,
    getState: () => state,
    async updateBatch(patches) {
      calls.push({ method: 'updateBatch', patches })
      return (
        updateBatchResult ?? {
          ok: true,
          ids: patches.map((entry) => entry.id),
          document,
          history: { ...HISTORY },
        }
      )
    },
    async updateDocument(patch) {
      calls.push({ method: 'updateDocument', patch })
      return updateDocumentResult ?? { ok: true, document, history: { ...HISTORY } }
    },
  }
}

function table(session) {
  const tools = createCadClientTools({ session })
  return { tools, byName: new Map(tools.map((tool) => [tool.name, tool])) }
}

async function call(byName, name, args) {
  const tool = byName.get(name)
  assert.ok(tool, `工具 ${name} 应存在`)
  return tool.handler(args ?? {})
}

test('cad.update_objects：存在、impact=reversible、ids/patch 必填', () => {
  const { byName } = table(createMockSession())
  const tool = byName.get('cad.update_objects')
  assert.ok(tool)
  assert.equal(tool.namespace, 'cad')
  assert.equal(tool.impact, 'reversible')
  assert.equal(tool.parameters.ids.required, true)
  assert.equal(tool.parameters.patch.required, true)
  assert.equal(tool.parameters.patch.type, 'object')
})

test('写：一批对象只发一次 updateBatch，patch 原样带上', async () => {
  const document = makeDocument([
    pointObject('pt-1', [0, 0, 0]),
    pointObject('pt-2', [1, 0, 0]),
    pointObject('pt-3', [2, 0, 0]),
  ])
  const session = createMockSession({ document })
  const { byName } = table(session)
  const patch = {
    name: '节点 A',
    style: { color: '#A1B2C3', visible: false, locked: true },
    userStrings: { ...USER_STRINGS },
    userData: USER_DATA.map((entry) => ({ ...entry })),
  }

  const result = await call(byName, 'cad.update_objects', {
    ids: ['pt-1', 'pt-2', 'pt-3'],
    patch,
  })
  assert.equal(result.ok, true)
  assert.equal(result.value.count, 3)
  assert.deepEqual(result.value.ids, ['pt-1', 'pt-2', 'pt-3'])
  assert.deepEqual(result.value.changedFields.sort(), ['style', 'userData', 'userStrings'])
  assert.equal(result.value.history.depth, 1)

  assert.equal(session.calls.length, 1)
  assert.equal(session.calls[0].method, 'updateBatch')
  assert.equal(session.calls[0].patches.length, 3)
  // 三个对象共用同一份补丁；name 进入 style.name（不是块定义的顶层 name）。
  const expectedStorePatch = {
    style: { color: '#A1B2C3', visible: false, locked: true, name: '节点 A' },
    userStrings: USER_STRINGS,
    userData: USER_DATA,
  }
  for (const entry of session.calls[0].patches) {
    assert.deepEqual(entry.patch, expectedStorePatch)
  }
})

test('写：只给 userStrings/userData 时补丁里不出现 style', async () => {
  const document = makeDocument([pointObject('pt-1', [0, 0, 0])])
  const session = createMockSession({ document })
  const { byName } = table(session)

  const result = await call(byName, 'cad.update_objects', {
    ids: ['pt-1'],
    patch: { userStrings: { a: '1' } },
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.changedFields, ['userStrings'])
  assert.deepEqual(session.calls[0].patches[0].patch, { userStrings: { a: '1' } })
})

test('校验矩阵：ids 空/重复/不存在、非法字段全部零请求', async () => {
  const document = makeDocument([
    pointObject('pt-1', [0, 0, 0]),
    pointObject('pt-2', [1, 0, 0]),
  ])
  const session = createMockSession({ document })
  const { byName } = table(session)

  const cases = [
    [
      '空 ids',
      { ids: [], patch: { userStrings: { a: '1' } } },
      /cad-invalid-ids/,
    ],
    [
      '重复 ids',
      { ids: ['pt-1', 'pt-1'], patch: { userStrings: { a: '1' } } },
      /cad-duplicate-ids/,
    ],
    [
      '不存在 id',
      { ids: ['pt-9'], patch: { userStrings: { a: '1' } } },
      /cad-object-not-found/,
    ],
    [
      'userStrings 值非字符串',
      { ids: ['pt-1'], patch: { userStrings: { bad: 42 } } },
      /cad-invalid-user-strings/,
    ],
    [
      'userStrings 不是对象',
      { ids: ['pt-1'], patch: { userStrings: ['a'] } },
      /patch\.userStrings：应为对象/,
    ],
    [
      '非法 base64',
      { ids: ['pt-1'], patch: { userData: [{ pluginId: 'p', dataBase64: 'not-base64!' }] } },
      /cad-invalid-user-data/,
    ],
    [
      'userData 缺 pluginId',
      { ids: ['pt-1'], patch: { userData: [{ classId: 'c' }] } },
      /patch\.userData\[0\]\.pluginId/,
    ],
    [
      '非法颜色',
      { ids: ['pt-1'], patch: { style: { color: 'red' } } },
      /cad-invalid-color/,
    ],
    [
      '未知 patch 字段',
      { ids: ['pt-1'], patch: { foo: 1 } },
      /patch-field-unsupported/,
    ],
    [
      '未知 style 字段',
      { ids: ['pt-1'], patch: { style: { width: 1 } } },
      /style-field-unsupported/,
    ],
    ['空补丁', { ids: ['pt-1'], patch: {} }, /cad-empty-patch/],
  ]

  for (const [label, args, pattern] of cases) {
    const result = await call(byName, 'cad.update_objects', args)
    assert.equal(result.ok, false, `${label} 应失败`)
    assert.match(result.error, pattern, `${label}：${result.error}`)
  }
  // 全部在客户端拦下：一个请求都没发。
  assert.equal(session.calls.length, 0)
})

test('读：列表只给 hasUserData，includeUserData 才给全量', async () => {
  const document = makeDocument([
    pointObject('pt-1', [0, 0, 0], {
      userStrings: { ...USER_STRINGS },
      userData: USER_DATA.map((entry) => ({ ...entry })),
    }),
    pointObject('pt-2', [1, 0, 0]),
  ])
  const session = createMockSession({ document })
  session.state.selectedIds = ['pt-1']
  session.state.selectedId = 'pt-1'
  const { byName } = table(session)

  const list = await call(byName, 'cad.list_objects')
  assert.equal(list.ok, true)
  const hinted = list.value.objects.find((object) => object.id === 'pt-1')
  assert.equal(hinted.hasUserData, true)
  assert.equal(hinted.userStrings, undefined, '默认列表不应带全量 userStrings')
  assert.equal(hinted.userData, undefined, '默认列表不应带全量 userData')
  assert.equal(list.value.objects.find((object) => object.id === 'pt-2').hasUserData, undefined)

  const full = await call(byName, 'cad.list_objects', { includeUserData: true })
  const detailed = full.value.objects.find((object) => object.id === 'pt-1')
  assert.deepEqual(detailed.userStrings, USER_STRINGS)
  assert.deepEqual(detailed.userData, USER_DATA)

  const selection = await call(byName, 'cad.get_selection')
  assert.equal(selection.value.objects[0].hasUserData, true)
  assert.equal(selection.value.objects[0].userStrings, undefined)
  const selectionFull = await call(byName, 'cad.get_selection', { includeUserData: true })
  assert.deepEqual(selectionFull.value.objects[0].userStrings, USER_STRINGS)

  const state = await call(byName, 'cad.get_state')
  assert.equal(state.value.objectsWithUserData, 1)
})

test('读：单对象详情（get_polysurface）默认带全量元数据', async () => {
  const document = makeDocument([
    {
      kind: 'polysurface',
      id: 'polysurface-1',
      layerId: 'ly-1',
      topology: { solid: false, faces: [], edges: [] },
      userStrings: { ...USER_STRINGS },
      userData: USER_DATA.map((entry) => ({ ...entry })),
    },
  ])
  const session = createMockSession({ document })
  const { byName } = table(session)

  const result = await call(byName, 'cad.get_polysurface', { objectId: 'polysurface-1' })
  assert.equal(result.ok, true)
  assert.equal(result.value.hasUserData, true)
  assert.deepEqual(result.value.userStrings, USER_STRINGS)
  assert.deepEqual(result.value.userData, USER_DATA)
})


/* ───────────────── 文档级元数据（阶段 2） ───────────────── */

test('cad.update_document：存在、impact=reversible、patch 必填', () => {
  const { byName } = table(createMockSession())
  const tool = byName.get('cad.update_document')
  assert.ok(tool)
  assert.equal(tool.namespace, 'cad')
  assert.equal(tool.impact, 'reversible')
  assert.equal(tool.parameters.patch.required, true)
  assert.equal(tool.parameters.patch.type, 'object')
})

test('cad.update_document：一次调用一次 session.updateDocument（服务端一条 undo），补丁逐字段透传', async () => {
  const session = createMockSession()
  const { byName } = table(session)
  const result = await call(byName, 'cad.update_document', {
    patch: {
      userStrings: { 项目编号: 'P-2026-001' },
      userData: USER_DATA.map((entry) => ({ ...entry })),
    },
  })
  assert.equal(result.ok, true)
  assert.equal(session.calls.length, 1)
  assert.equal(session.calls[0].method, 'updateDocument')
  assert.deepEqual(session.calls[0].patch, {
    userStrings: { 项目编号: 'P-2026-001' },
    userData: USER_DATA,
  })
  assert.deepEqual(result.value.changedFields, ['userStrings', 'userData'])
  assert.equal(result.value.history.depth, HISTORY.depth)
})

test('cad.update_document：校验矩阵全部零请求，错误码可操作', async () => {
  const session = createMockSession()
  const { byName } = table(session)

  const cases = [
    { patch: 'x', code: '参数有误' },
    { patch: { foo: 1 }, code: 'patch-field-unsupported' },
    { patch: { userStrings: { bad: 42 } }, code: 'cad-invalid-user-strings' },
    { patch: { userData: [{ pluginId: 'p', dataBase64: 'not-base64!' }] }, code: 'cad-invalid-user-data' },
    { patch: {}, code: 'cad-empty-patch' },
  ]
  for (const { patch, code } of cases) {
    const result = await call(byName, 'cad.update_document', { patch })
    assert.equal(result.ok, false, `${code} 应失败`)
    assert.match(result.error, new RegExp(`^${code}：`), `${code}：${result.error}`)
  }
  assert.equal(session.calls.length, 0, '客户端校验失败不得发请求')
})

test('cad.update_document：服务端失败原文透传（带 geo-* 错误码）', async () => {
  const session = createMockSession({
    updateDocumentResult: {
      ok: false,
      code: 'geo-invalid-document',
      message: '更新文档元数据后文档校验不通过：userStrings 的值必须是字符串',
    },
  })
  const { byName } = table(session)
  const result = await call(byName, 'cad.update_document', {
    patch: { userStrings: { ok: '1' } },
  })
  assert.equal(result.ok, false)
  assert.match(result.error, /^geo-invalid-document：/)
})

test('cad.get_state：文档级元数据默认只给布尔，includeUserData 给全量', async () => {
  const objects = [pointObject('pt-1', [0, 0, 0], { userStrings: { k: 'v' } })]
  const document = {
    ...makeDocument(objects),
    userStrings: USER_STRINGS,
    userData: USER_DATA,
  }
  const { byName } = table(createMockSession({ document }))

  const summary = await call(byName, 'cad.get_state')
  assert.equal(summary.ok, true)
  assert.equal(summary.value.hasDocumentUserData, true)
  assert.equal(summary.value.documentUserStrings, undefined)
  assert.equal(summary.value.documentUserData, undefined)

  const full = await call(byName, 'cad.get_state', { includeUserData: true })
  assert.equal(full.ok, true)
  assert.deepEqual(full.value.documentUserStrings, USER_STRINGS)
  assert.deepEqual(full.value.documentUserData, USER_DATA)

  // 没有文档级元数据时布尔为 false，全量请求也不给空壳字段。
  const empty = await call(
    table(createMockSession({ document: makeDocument() })).byName,
    'cad.get_state',
    { includeUserData: true },
  )
  assert.equal(empty.value.hasDocumentUserData, false)
  assert.equal(empty.value.documentUserStrings, undefined)
  assert.equal(empty.value.documentUserData, undefined)
})

test('cad.update_document → cad.get_state：文档级两字段在工具层写读闭环逐字段一致', async () => {
  // 有状态假会话：updateDocument 真的把补丁落到文档上，get_state 再读同一份。
  const state = {
    document: makeDocument(),
    loaded: true,
    selectedIds: [],
    selectedId: null,
    history: { canUndo: false, canRedo: false, depth: 0 },
  }
  const session = {
    getState: () => state,
    async updateDocument(patch) {
      state.document = { ...state.document, ...patch }
      state.history = { canUndo: true, canRedo: false, depth: 1, undoLabel: '更新文档元数据' }
      return { ok: true, document: state.document, history: state.history }
    },
  }
  const { byName } = table(session)

  const written = await call(byName, 'cad.update_document', {
    patch: {
      userStrings: USER_STRINGS,
      userData: USER_DATA,
    },
  })
  assert.equal(written.ok, true)
  assert.deepEqual(written.value.changedFields, ['userStrings', 'userData'])
  assert.equal(written.value.history.depth, 1, '一次调用只产生一条历史')

  const read = await call(byName, 'cad.get_state', { includeUserData: true })
  assert.equal(read.ok, true)
  assert.equal(read.value.hasDocumentUserData, true)
  assert.deepEqual(read.value.documentUserStrings, USER_STRINGS)
  assert.deepEqual(read.value.documentUserData, USER_DATA)
})
