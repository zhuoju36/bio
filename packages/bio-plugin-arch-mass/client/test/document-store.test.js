/**
 * 文档级体块语义存储（`document-store.js`，ADR-0066 M1）的测试。
 *
 * 用**假后端**（一条真·可变 `ArchDocument` + 记录每次读写）跑生产代码，钉住：
 *
 *  1. 读：键存在 → 归一化值；键不存在 → `value:null`（不是错误）；
 *  2. 写：一次 `POST /api/geo/document` = 一条 undo，且**保留其它 userStrings**；
 *  3. 坏 JSON / 坏结构 → `{ok:false, reason}`，且**不发 POST**（不覆盖）；
 *  4. `setLevels` / `setBuilding` / `removeBuilding` / `setGrids` 是读-改-写：
 *     每次都基于文档最新值，互不覆盖；
 *  5. HTTP 500 → `{ok:false,status:500}`，不抛异常；
 *  6. 写成功 / 启动读成功都会通知订阅方（指标插件踩过的坑）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DOC_CONTEXT_SERVICE_ID,
  DOC_STORE_KEY,
  createDocumentStore,
  defaultDocStore,
  parseDocStore,
  parseGridValueList,
  serializeDocStore,
} from '../semantics/document-store.js'

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

/**
 * 假后端：一条真·可变文档；GET 返回当前文档，POST /api/geo/document 用请求体
 * 整体替换 `userStrings`（与真实 `/api/geo/document` 语义一致）。
 */
function createBackend({ userStrings = {}, failGet = null, failPost = null } = {}) {
  const document = { format: 'bio-arch', version: 6, objects: [], userStrings: clone(userStrings) }
  const calls = []
  let getCount = 0
  let postCount = 0
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    calls.push({ url, method, body: init.body === undefined ? undefined : JSON.parse(init.body) })
    if (method === 'GET' && url === '/api/geo/state') {
      getCount += 1
      if (failGet !== null) return jsonResponse({ ok: false }, failGet)
      return jsonResponse({ ok: true, document: clone(document) })
    }
    if (method === 'POST' && url === '/api/geo/document') {
      postCount += 1
      if (failPost !== null) return jsonResponse({ ok: false }, failPost)
      const body = JSON.parse(init.body)
      document.userStrings = clone(body.userStrings)
      return jsonResponse({ ok: true })
    }
    return jsonResponse({ ok: false }, 404)
  }
  return {
    document,
    calls,
    getCount: () => getCount,
    postCount: () => postCount,
    posts: () => calls.filter((call) => call.method === 'POST'),
    fetch: fetchImpl,
  }
}

const LEVELS = {
  version: 1,
  levels: [
    { id: 'L1', name: '1F', elevation: 0, height: 3000 },
    { id: 'L2', name: '2F', elevation: 3000, height: 3000 },
  ],
}

const BUILDING = {
  version: 1,
  name: '1# 住宅',
  useType: '住宅',
  counted: true,
  wwr: 0.4,
  enableLevels: true,
}

test('读：键存在 → 归一化值；键不存在 → value:null（新文档不是错误）', async () => {
  const withDoc = createBackend({
    userStrings: { 'bio.site.context.v1': '{}', [DOC_STORE_KEY]: serializeDocStore(defaultDocStore()) },
  })
  const first = createDocumentStore({ fetch: withDoc.fetch })
  const read = await first.readDocStore()
  assert.equal(read.ok, true)
  assert.equal(read.value.version, 1)
  assert.equal(read.value.levels.levels.length, 1)
  assert.deepEqual(read.value.buildings, {})
  assert.deepEqual(read.value.grids, { x: { values: [] }, y: { values: [] }, labels: {} })
  assert.equal(first.get(), read.value, 'get() 返回最近一次读到的快照')
  first.dispose()

  const empty = createBackend()
  const second = createDocumentStore({ fetch: empty.fetch })
  const emptyRead = await second.readDocStore()
  assert.equal(emptyRead.ok, true)
  assert.equal(emptyRead.value, null)
  assert.equal(second.get(), null)
  second.dispose()
})

test('写：一次 POST = 一条 undo，保留文档级其它 userStrings', async () => {
  const backend = createBackend({ userStrings: { 'other.plugin': 'keep-me' } })
  const store = createDocumentStore({ fetch: backend.fetch })
  try {
    const next = {
      version: 1,
      levels: LEVELS,
      buildings: { 'body-1': BUILDING },
      grids: { x: { values: [0, 6000] }, y: { values: [0] }, labels: { x: '①②' } },
    }
    const written = await store.writeDocStore(next)
    assert.equal(written.ok, true)
    assert.equal(backend.getCount(), 1, '写前 GET 一次拿其它键')
    assert.equal(backend.postCount(), 1, '一次写接口调用 = 一条 undo')
    assert.equal(backend.document.userStrings['other.plugin'], 'keep-me', '其它插件的键不能被清空')
    const persisted = parseDocStore(backend.document.userStrings[DOC_STORE_KEY])
    assert.equal(persisted.ok, true)
    assert.deepEqual(persisted.value.buildings['body-1'], BUILDING)
  } finally {
    store.dispose()
  }
})

test('坏 JSON / 坏结构：读返回 reason，读改写拒绝写且不发 POST（不覆盖）', async () => {
  const backend = createBackend({
    userStrings: { 'other.plugin': 'keep-me', [DOC_STORE_KEY]: '{"version":1,"levels":[' },
  })
  const store = createDocumentStore({ fetch: backend.fetch })
  try {
    const read = await store.readDocStore()
    assert.equal(read.ok, false)
    assert.match(read.reason, /JSON 解析失败/)
    assert.equal(store.get(), null, '坏数据不进入会话快照')

    const setLevels = await store.setLevels(LEVELS)
    assert.equal(setLevels.ok, false)
    assert.match(setLevels.message, /已拒绝写入以避免覆盖坏数据/)
    assert.equal(backend.postCount(), 0, '坏数据绝不能被写路径覆盖')

    const setBuilding = await store.setBuilding('body-1', BUILDING)
    assert.equal(setBuilding.ok, false)
    assert.equal(backend.postCount(), 0)

    // 坏结构（version/levels 不合法）同样拒绝。
    const structural = createBackend({
      userStrings: { [DOC_STORE_KEY]: JSON.stringify({ version: 9, levels: 'nope' }) },
    })
    const store2 = createDocumentStore({ fetch: structural.fetch })
    const structuralRead = await store2.readDocStore()
    assert.equal(structuralRead.ok, false)
    assert.match(structuralRead.reason, /version 必须是 1/)
    store2.dispose()
  } finally {
    store.dispose()
  }
})

test('读-改-写：setLevels → setBuilding → setGrids → removeBuilding 互不覆盖', async () => {
  const backend = createBackend({ userStrings: { 'other.plugin': 'keep-me' } })
  const store = createDocumentStore({ fetch: backend.fetch })
  try {
    const levelsWritten = await store.setLevels(LEVELS)
    assert.equal(levelsWritten.ok, true)
    assert.equal(levelsWritten.value.levels.levels.length, 2)
    assert.equal(backend.postCount(), 1)

    const buildingWritten = await store.setBuilding('body-1', BUILDING)
    assert.equal(buildingWritten.ok, true)
    assert.equal(buildingWritten.value.levels.levels.length, 2, '写建筑不能丢掉已写的层表')
    assert.deepEqual(buildingWritten.value.buildings['body-1'], BUILDING)
    assert.equal(backend.postCount(), 2)

    const gridsWritten = await store.setGrids({
      x: { values: [12000, 0, 6000] },
      y: { values: [0, 6000] },
      labels: { x: '①②③', y: 'ⒶⒷ' },
    })
    assert.equal(gridsWritten.ok, true)
    assert.deepEqual(gridsWritten.value.grids.x.values, [0, 6000, 12000], '轴线排序去重')
    assert.deepEqual(gridsWritten.value.buildings['body-1'], BUILDING, '写轴网不能丢掉已写的单体')
    assert.equal(backend.postCount(), 3)

    const removed = await store.removeBuilding('body-1')
    assert.equal(removed.ok, true)
    assert.equal(removed.removed, true)
    assert.deepEqual(removed.value.buildings, {})
    assert.equal(removed.value.levels.levels.length, 2)
    assert.equal(backend.postCount(), 4)

    const removedAgain = await store.removeBuilding('body-1')
    assert.equal(removedAgain.ok, true)
    assert.equal(removedAgain.removed, false, '本来就没有不是错误')
    assert.equal(backend.postCount(), 5)

    // 每次写都保留其它插件的键。
    assert.equal(backend.document.userStrings['other.plugin'], 'keep-me')
    assert.equal(backend.getCount(), 5, '每次读-改-写各 GET 一次')
  } finally {
    store.dispose()
  }
})

test('HTTP 500：读/写都返回 ok:false + status，不抛异常', async () => {
  const failingRead = createBackend({ failGet: 500 })
  const store = createDocumentStore({ fetch: failingRead.fetch })
  try {
    const read = await store.readDocStore()
    assert.equal(read.ok, false)
    assert.equal(read.status, 500)
    assert.match(read.message, /HTTP 500/)
  } finally {
    store.dispose()
  }

  const failingWrite = createBackend({ failPost: 500 })
  const store2 = createDocumentStore({ fetch: failingWrite.fetch })
  try {
    const written = await store2.writeDocStore(defaultDocStore())
    assert.equal(written.ok, false)
    assert.equal(written.status, 500)
    assert.match(written.message, /HTTP 500/)
    assert.equal(store2.get(), null, '写失败不更新快照')
  } finally {
    store2.dispose()
  }
})

test('订阅：写成功后收到新值；启动读成功也通知一次', async () => {
  const backend = createBackend({
    userStrings: { [DOC_STORE_KEY]: serializeDocStore(defaultDocStore()) },
  })
  const store = createDocumentStore({ fetch: backend.fetch })
  const seen = []
  const off = store.subscribe((value) => seen.push(value))
  try {
    // 启动读成功：通知一次（订阅时不是立即回调，读成功才推）。
    assert.deepEqual(seen, [])
    const read = await store.readDocStore()
    assert.equal(read.ok, true)
    assert.equal(seen.length, 1, '读成功必须通知订阅方')
    assert.equal(seen.at(-1).levels.levels.length, 1)

    const written = await store.setLevels(LEVELS)
    assert.equal(written.ok, true)
    assert.equal(seen.length, 2, '写成功再通知一次')
    assert.equal(seen.at(-1).levels.levels.length, 2)

    off()
    await store.setLevels(LEVELS)
    assert.equal(seen.length, 2, '退订后不再收到')
  } finally {
    store.dispose()
  }
})

test('校验：非法输入在发请求前被拒绝（setLevels / setBuilding / setGrids）', async () => {
  const backend = createBackend()
  const store = createDocumentStore({ fetch: backend.fetch })
  try {
    const badLevels = await store.setLevels({
      version: 1,
      levels: [{ id: 'L1', name: '1F', elevation: 0, height: 0 }],
    })
    assert.equal(badLevels.ok, false)
    assert.match(badLevels.message, /层高必须 > 0|height 必须/)

    const badBuilding = await store.setBuilding('body-1', { version: 1, useType: '工厂' })
    assert.equal(badBuilding.ok, false)
    assert.match(badBuilding.message, /useType/)

    const badGrids = await store.setGrids({ x: { values: [0, Number.NaN] } })
    assert.equal(badGrids.ok, false)
    assert.match(badGrids.message, /grids\.x\.values\[1\]/)

    assert.equal(backend.getCount(), 0)
    assert.equal(backend.postCount(), 0)
  } finally {
    store.dispose()
  }
})

test('parseGridValueList：逗号/空格/中文逗号分隔；非数字整条拒绝', () => {
  assert.deepEqual(parseGridValueList('0, 6000, 12000'), { ok: true, values: [0, 6000, 12000] })
  assert.deepEqual(parseGridValueList('0 6000  12000'), { ok: true, values: [0, 6000, 12000] })
  assert.deepEqual(parseGridValueList('0，6000、12000'), { ok: true, values: [0, 6000, 12000] })
  assert.deepEqual(parseGridValueList(''), { ok: true, values: [] })
  const bad = parseGridValueList('0, abc, 6000')
  assert.equal(bad.ok, false)
  assert.match(bad.reason, /「abc」不是有效数字/)
  assert.equal(parseGridValueList(null).ok, false)
})

test('服务 id 是跨插件只读服务契约名', () => {
  assert.equal(DOC_CONTEXT_SERVICE_ID, 'arch-mass.context.v1')
})
