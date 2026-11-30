/**
 * 会话客户端测试：恢复 / 404 新建 / 网络失败降级 / 各端点请求形状。
 *
 * 面板刷新依赖这条链路；最关键的行为是**网络坏了也不能把 AI 面板弄坏**，
 * 而且不能把已有会话 id 冲掉。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SESSION_STORAGE_KEY,
  SESSION_STORAGE_KEY_PREFIX,
  createMemoryStorage,
  createSessionClient,
  sessionStorageKey,
} from '../session-client.js'

/** 记录请求、按路由返回预设响应的假 fetch。 */
function fakeFetch(routes) {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ url, method, body })
    const key = `${method} ${url.split('?')[0]}`
    const route = routes[key]
    if (route === undefined) {
      return {
        ok: false,
        status: 404,
        json: async () => ({ error: `未知路由 ${key}` }),
      }
    }
    return { ok: route.status === undefined || route.status < 400, status: route.status ?? 200, json: async () => route.body }
  }
  return { calls, fetchImpl }
}

const sessionBody = (id, overrides = {}) => ({
  session: {
    id,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    status: 'idle',
    interrupted: false,
    messages: [],
    plan: null,
    planStatus: null,
    taskStatus: {},
    lastTurn: null,
    events: { cursor: 0, trimmedThrough: 0, recent: [] },
    ...overrides,
  },
})

test('创建会话：存 id 到 storage，adopt 快照', async () => {
  const storage = createMemoryStorage()
  const { fetchImpl, calls } = fakeFetch({
    'POST /api/ai/session': { body: sessionBody('s-created1234') },
  })
  const client = createSessionClient({ fetch: fetchImpl, storage })
  const session = await client.create()
  assert.equal(session.id, 's-created1234')
  assert.equal(client.id, 's-created1234')
  assert.equal(storage.getItem(SESSION_STORAGE_KEY), 's-created1234')
  assert.equal(calls[0].method, 'POST')
})

test('恢复：storage 里的 id 先 GET；404 时新建，网络错误保持本地 id 不动', async () => {
  const storage = createMemoryStorage({ [SESSION_STORAGE_KEY]: 's-saved123456' })
  const ok = fakeFetch({ 'GET /api/ai/session/s-saved123456': { body: sessionBody('s-saved123456') } })
  const restored = createSessionClient({ fetch: ok.fetchImpl, storage })
  assert.equal((await restored.ensure()).id, 's-saved123456')

  const missing = fakeFetch({
    'GET /api/ai/session/s-saved123456': { status: 404, body: { error: '不存在' } },
    'POST /api/ai/session': { body: sessionBody('s-new12345678') },
  })
  const recreated = createSessionClient({ fetch: missing.fetchImpl, storage })
  assert.equal((await recreated.ensure()).id, 's-new12345678')
  assert.equal(recreated.id, 's-new12345678')

  const errors = []
  const offlineStorage = createMemoryStorage({ [SESSION_STORAGE_KEY]: 's-saved123456' })
  const client = createSessionClient({
    fetch: async () => {
      throw new Error('断网')
    },
    storage: offlineStorage,
    onError: (message) => errors.push(message),
  })
  assert.equal(await client.ensure(), null)
  assert.equal(client.id, 's-saved123456', '恢复失败不能把已有 id 清掉')
  assert.deepEqual(errors, ['断网'])
})

test('事件：after 游标进 query；append 发送 events 数组；plan 带回 issues', async () => {
  const storage = createMemoryStorage({ [SESSION_STORAGE_KEY]: 's-events12345' })
  const { fetchImpl, calls } = fakeFetch({
    'GET /api/ai/session/s-events12345/events': {
      body: { events: [{ seq: 5, type: 'delta' }], cursor: 5, trimmedThrough: 0, truncated: false },
    },
    'POST /api/ai/session/s-events12345/events': { body: { accepted: [{ seq: 6 }], cursor: 6 } },
    'POST /api/ai/session/s-events12345/plan': {
      status: 400,
      body: { error: '计划没有通过校验', code: 'plan-invalid', issues: [{ code: 'x', field: 'tasks', message: '坏' }] },
    },
  })
  const client = createSessionClient({ fetch: fetchImpl, storage })
  const page = await client.events(4)
  assert.equal(page.cursor, 5)
  assert.equal(calls[0].url, '/api/ai/session/s-events12345/events?after=4')

  await client.append([{ type: 'tool_called', data: { name: 'x' } }])
  assert.deepEqual(calls[1].body, { events: [{ type: 'tool_called', data: { name: 'x' } }] })

  const result = await client.plan('approve', {})
  assert.equal(result.ok, false)
  assert.equal(result.status, 400)
  assert.deepEqual(result.issues, [{ code: 'x', field: 'tasks', message: '坏' }])
  assert.deepEqual(calls[2].body, { action: 'approve' })
})

test('stop / messages：端点与请求体正确；reset 清掉本地 id', async () => {
  const storage = createMemoryStorage({ [SESSION_STORAGE_KEY]: 's-stop1234567' })
  const { fetchImpl, calls } = fakeFetch({
    'POST /api/ai/session/s-stop1234567/stop': { body: sessionBody('s-stop1234567', { status: 'stopped' }) },
    'POST /api/ai/session/s-stop1234567/messages': { body: sessionBody('s-stop1234567') },
  })
  const client = createSessionClient({ fetch: fetchImpl, storage })
  const stopped = await client.stop()
  assert.equal(stopped.status, 'stopped')
  assert.deepEqual(calls[0].body, {})
  await client.syncMessages([{ role: 'user', content: 'hi' }])
  assert.deepEqual(calls[1].body, { messages: [{ role: 'user', content: 'hi' }] })
  client.reset()
  assert.equal(client.id, null)
  assert.equal(storage.getItem(SESSION_STORAGE_KEY), null)
})

test('没有会话时 append/events/plan 不发请求；没有 fetch 时 ensure 返回 null', async () => {
  let calls = 0
  const client = createSessionClient({
    fetch: async () => {
      calls += 1
      throw new Error('不该请求')
    },
    storage: createMemoryStorage(),
  })
  assert.equal(await client.append([{ type: 'x' }]), null)
  assert.equal(await client.events(0), null)
  assert.equal((await client.plan('propose', {})).ok, false)
  assert.equal(calls, 0)

  const offline = createSessionClient({ fetch: null, storage: createMemoryStorage() })
  assert.equal(await offline.ensure(), null)
})

test('profile 隔离（P273）：storage 键与创建请求都带 profile，两个专业互不可见', async () => {
  assert.equal(sessionStorageKey('struct'), `${SESSION_STORAGE_KEY_PREFIX}.struct`)
  assert.equal(sessionStorageKey('arch-scheme'), `${SESSION_STORAGE_KEY_PREFIX}.arch-scheme`)
  assert.equal(sessionStorageKey(''), SESSION_STORAGE_KEY)
  assert.equal(sessionStorageKey('bad profile!'), SESSION_STORAGE_KEY, '非法 id 兜底 default')

  const storage = createMemoryStorage()
  const structFetch = fakeFetch({
    'POST /api/ai/session': { body: sessionBody('s-struct-aaaaaaaa') },
  })
  const archFetch = fakeFetch({
    'POST /api/ai/session': { body: sessionBody('s-arch-scheme-bbbbbbbb') },
  })
  const struct = createSessionClient({ fetch: structFetch.fetchImpl, storage, profileId: 'struct' })
  const arch = createSessionClient({
    fetch: archFetch.fetchImpl,
    storage,
    profileId: 'arch-scheme',
  })
  assert.equal(struct.storageKey, `${SESSION_STORAGE_KEY_PREFIX}.struct`)
  assert.equal(arch.storageKey, `${SESSION_STORAGE_KEY_PREFIX}.arch-scheme`)

  await struct.create()
  await arch.create()
  assert.deepEqual(structFetch.calls[0].body, { profileId: 'struct' })
  assert.deepEqual(archFetch.calls[0].body, { profileId: 'arch-scheme' })
  assert.equal(storage.getItem(`${SESSION_STORAGE_KEY_PREFIX}.struct`), 's-struct-aaaaaaaa')
  assert.equal(
    storage.getItem(`${SESSION_STORAGE_KEY_PREFIX}.arch-scheme`),
    's-arch-scheme-bbbbbbbb',
  )

  // 新客户端的会话请求也带 profile，服务端据此拒绝跨专业 id。
  const eventsFetch = fakeFetch({
    'GET /api/ai/session/s-arch-scheme-bbbbbbbb/events': {
      body: { events: [], cursor: 0, trimmedThrough: 0, truncated: false },
    },
  })
  const resumed = createSessionClient({
    fetch: eventsFetch.fetchImpl,
    storage,
    profileId: 'arch-scheme',
  })
  await resumed.ensure()
  assert.match(eventsFetch.calls[0].url, /profileId=arch-scheme/)
})
