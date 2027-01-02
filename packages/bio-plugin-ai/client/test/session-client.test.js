/**
 * 会话客户端测试：项目指针恢复 / 404 新建 / 网络失败降级 / 切换与清空的 epoch。
 *
 * 面板刷新依赖这条链路；最关键的行为是**网络坏了也不能把 AI 面板弄坏**，
 * 而且不能把已有会话/项目指针冲掉。当前会话指针由服务端存在项目目录，
 * 客户端不再把 id 写进 localStorage。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { clearLegacySessionPointers, createSessionClient } from '../session-client.js'

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
})

const sessionOf = (id, extra = {}) => ({
  id,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  interrupted: false,
  messages: [],
  plan: null,
  taskStatus: {},
  lastTurn: null,
  events: { cursor: 0, trimmedThrough: 0, recent: [] },
  ...extra,
})

/** 记录请求并把 URL 解成路径/查询参数；handler 可以返回 Promise 或抛错。 */
function fakeFetch(handler) {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' && init.body !== '' ? JSON.parse(init.body) : undefined
    const parsed = new URL(String(url), 'http://test.local')
    const call = {
      url: String(url),
      method,
      body,
      pathname: parsed.pathname,
      params: parsed.searchParams,
      init,
    }
    calls.push(call)
    return handler(call)
  }
  return { calls, fetchImpl }
}

/** 只实现「浏览器 localStorage」需要的那部分枚举接口。 */
function enumerableStorage(initial = {}) {
  const values = new Map(Object.entries(initial))
  return {
    get length() {
      return values.size
    },
    key(index) {
      return [...values.keys()][index] ?? null
    },
    getItem(key) {
      return values.has(key) ? values.get(key) : null
    },
    setItem(key, value) {
      values.set(key, String(value))
    },
    removeItem(key) {
      values.delete(key)
    },
  }
}

test('ensure：项目里没有当前会话 → 先读指针再创建；请求带 profile + project', async () => {
  const { calls, fetchImpl } = fakeFetch(({ method, pathname }) => {
    if (method === 'GET' && pathname === '/api/ai/session-current') {
      return jsonResponse(200, { session: null })
    }
    if (method === 'POST' && pathname === '/api/ai/session') {
      return jsonResponse(200, { session: sessionOf('s-struct-aaaa1111') })
    }
    return jsonResponse(404, { error: 'unexpected' })
  })
  const client = createSessionClient({
    fetch: fetchImpl,
    profileId: 'struct',
    projectId: 'default:demo',
  })
  assert.equal(client.id, null)
  const snapshot = await client.ensure()
  assert.equal(snapshot.id, 's-struct-aaaa1111')
  assert.equal(client.id, 's-struct-aaaa1111')
  assert.equal(client.projectId, 'default:demo')
  assert.equal(calls.length, 2)
  assert.equal(calls[0].method, 'GET')
  assert.equal(calls[0].pathname, '/api/ai/session-current')
  assert.equal(calls[0].params.get('profileId'), 'struct')
  assert.equal(calls[0].params.get('projectId'), 'default:demo')
  assert.equal(calls[1].method, 'POST')
  assert.equal(calls[1].pathname, '/api/ai/session')
  assert.deepEqual(calls[1].body, { profileId: 'struct', projectId: 'default:demo' })
})

test('restoreCurrent：只读项目指针，不创建空会话', async () => {
  const { calls, fetchImpl } = fakeFetch(({ method, pathname }) => {
    if (method === 'GET' && pathname === '/api/ai/session-current') {
      return jsonResponse(200, { session: null })
    }
    throw new Error(`不应调用 ${method} ${pathname}`)
  })
  const client = createSessionClient({ fetch: fetchImpl, profileId: 'struct', projectId: 'P' })
  assert.equal(await client.restoreCurrent(), null)
  assert.equal(calls.length, 1)
  assert.equal(client.id, null)
})

test('restoreCurrent / ensure：从项目指针恢复已有会话，不新建', async () => {
  const snapshot = sessionOf('s-struct-existing1', { messages: [{ role: 'user', content: '旧消息' }] })
  const { calls, fetchImpl } = fakeFetch(({ method, pathname }) => {
    if (method === 'GET' && pathname === '/api/ai/session-current') {
      return jsonResponse(200, { session: snapshot })
    }
    throw new Error('不应创建/读取其它端点')
  })
  const client = createSessionClient({ fetch: fetchImpl, profileId: 'struct', projectId: 'P' })
  assert.equal((await client.restoreCurrent()).id, snapshot.id)
  assert.equal(client.id, snapshot.id)
  assert.equal(calls.length, 1)
})

test('ensure：断网时不新建、不丢已有 id（避免覆盖服务端仍存在的会话）', async () => {
  const { calls, fetchImpl } = fakeFetch(({ method, pathname }) => {
    if (method === 'GET' && pathname === '/api/ai/session/s-struct-keep1234') {
      throw new Error('fetch failed')
    }
    throw new Error('断网时不应调用其它端点')
  })
  const client = createSessionClient({
    fetch: fetchImpl,
    profileId: 'struct',
    projectId: 'P',
    sessionId: 's-struct-keep1234',
  })
  assert.equal(await client.ensure(), null)
  assert.equal(client.id, 's-struct-keep1234')
  assert.equal(calls.length, 1)
})

test('ensure：没有当前会话且读指针网络失败时也不新建', async () => {
  const { calls, fetchImpl } = fakeFetch(({ method, pathname }) => {
    if (method === 'GET' && pathname === '/api/ai/session-current') throw new Error('offline')
    throw new Error(`不应调用 ${method} ${pathname}`)
  })
  const client = createSessionClient({ fetch: fetchImpl, profileId: 'struct', projectId: 'P' })
  assert.equal(await client.ensure(), null)
  assert.equal(calls.length, 1)
  assert.equal(client.id, null)
})

test('ensure：按 id 恢复 404 时新建设；已有 id 的请求先于新建', async () => {
  const { calls, fetchImpl } = fakeFetch(({ method, pathname }) => {
    if (method === 'GET' && pathname === '/api/ai/session/s-struct-gone1234') {
      return jsonResponse(404, { error: '不存在' })
    }
    if (method === 'POST' && pathname === '/api/ai/session') {
      return jsonResponse(200, { session: sessionOf('s-struct-new12345') })
    }
    return jsonResponse(404, { error: 'unexpected' })
  })
  const client = createSessionClient({
    fetch: fetchImpl,
    profileId: 'struct',
    projectId: 'P',
    sessionId: 's-struct-gone1234',
  })
  assert.equal((await client.ensure()).id, 's-struct-new12345')
  assert.deepEqual(
    calls.map((call) => `${call.method} ${call.pathname}`),
    ['GET /api/ai/session/s-struct-gone1234', 'POST /api/ai/session'],
  )
})

test('reset：先清本地 id，等服务端删除指针落地后 ensure 才新建（不让 DELETE 删掉新指针）', async () => {
  const resetGate = deferred()
  let created = 0
  const { calls, fetchImpl } = fakeFetch(async ({ method, pathname }) => {
    if (method === 'GET' && pathname === '/api/ai/session-current') {
      return jsonResponse(200, { session: null })
    }
    if (method === 'POST' && pathname === '/api/ai/session') {
      created += 1
      return jsonResponse(200, { session: sessionOf(created === 1 ? 's-struct-first111' : 's-struct-second22') })
    }
    if (method === 'DELETE' && pathname === '/api/ai/session-current') {
      await resetGate.promise
      return jsonResponse(200, { ok: true })
    }
    return jsonResponse(404, { error: 'unexpected' })
  })
  const client = createSessionClient({ fetch: fetchImpl, profileId: 'struct', projectId: 'P' })
  await client.ensure()
  assert.equal(client.id, 's-struct-first111')

  const resetPromise = client.reset()
  assert.equal(client.id, null)
  assert.equal(client.snapshot, null)
  assert.equal(calls.at(-1).method, 'DELETE')
  assert.equal(calls.at(-1).params.get('projectId'), 'P')

  const next = client.ensure()
  await flush()
  assert.equal(
    calls.filter((call) => call.method === 'POST').length,
    1,
    '删除指针未落地前不能创建新会话',
  )
  resetGate.resolve()
  await resetPromise
  assert.equal((await next).id, 's-struct-second22')
  assert.equal(calls.filter((call) => call.method === 'GET').length, 1, '清空后直接新建，不再读旧指针')
  assert.equal(client.id, 's-struct-second22')
})

test('setProject：在途的旧项目恢复结果不能写回新项目', async () => {
  const oldGate = deferred()
  const { calls, fetchImpl } = fakeFetch(async ({ method, pathname, params }) => {
    if (method === 'GET' && pathname === '/api/ai/session-current') {
      if (params.get('projectId') === 'A') return oldGate.promise
      if (params.get('projectId') === 'B') {
        return jsonResponse(200, { session: sessionOf('s-struct-projectB1') })
      }
    }
    return jsonResponse(404, { error: 'unexpected' })
  })
  const client = createSessionClient({ fetch: fetchImpl, profileId: 'struct', projectId: 'A' })
  const oldEnsure = client.ensure()
  await flush()
  client.setProject('B')
  assert.equal(client.id, null)
  const newEnsure = client.ensure()
  assert.equal((await newEnsure).id, 's-struct-projectB1')
  oldGate.resolve(jsonResponse(200, { session: sessionOf('s-struct-projectA1') }))
  assert.equal(await oldEnsure, null)
  assert.equal(client.id, 's-struct-projectB1')
  assert.equal(client.projectId, 'B')
  assert.equal(
    calls.filter((call) => call.method === 'GET').length,
    2,
  )
})

test('setProject：相同 id 不清空当前会话；不同 id 清空并推进 epoch', async () => {
  const { fetchImpl } = fakeFetch(({ method, pathname }) => {
    if (method === 'GET' && pathname === '/api/ai/session-current') {
      return jsonResponse(200, { session: sessionOf('s-struct-keep12345') })
    }
    return jsonResponse(404, { error: 'unexpected' })
  })
  const client = createSessionClient({ fetch: fetchImpl, profileId: 'struct', projectId: 'A' })
  await client.ensure()
  assert.equal(client.id, 's-struct-keep12345')
  client.setProject('A')
  assert.equal(client.id, 's-struct-keep12345', '同项目重复通知不应清掉会话')
  client.setProject('C')
  assert.equal(client.id, null)
  assert.equal(client.projectId, 'C')
})

test('会话端点：events / messages / stop / plan 都带 profile + project', async () => {
  const id = 's-struct-fixed1234'
  const { calls, fetchImpl } = fakeFetch(({ method, pathname }) => {
    if (method === 'GET' && pathname === `/api/ai/session/${id}/events`) {
      return jsonResponse(200, {
        events: [],
        cursor: 0,
        trimmedThrough: 0,
        truncated: false,
      })
    }
    if (method === 'POST' && pathname === `/api/ai/session/${id}/messages`) {
      return jsonResponse(200, { session: sessionOf(id) })
    }
    if (method === 'POST' && pathname === `/api/ai/session/${id}/stop`) {
      return jsonResponse(200, { session: sessionOf(id, { status: 'stopped' }) })
    }
    if (method === 'POST' && pathname === `/api/ai/session/${id}/plan`) {
      return jsonResponse(200, { session: sessionOf(id) })
    }
    if (method === 'POST' && pathname === `/api/ai/session/${id}/events`) {
      return jsonResponse(200, { accepted: [], cursor: 0 })
    }
    return jsonResponse(404, { error: 'unexpected' })
  })
  const client = createSessionClient({
    fetch: fetchImpl,
    profileId: 'struct',
    projectId: 'project-A',
    sessionId: id,
  })
  await client.events(3)
  await client.syncMessages([{ role: 'user', content: 'hi' }])
  await client.stop()
  await client.append([{ type: 'turn_started' }])
  const planned = await client.plan('approve', { availableTools: [] })
  assert.equal(planned.ok, true)

  assert.equal(calls.length, 5)
  for (const call of calls) {
    assert.equal(call.params.get('profileId'), 'struct')
    assert.equal(call.params.get('projectId'), 'project-A')
  }
  assert.equal(calls[0].params.get('after'), '3')
  assert.deepEqual(calls[1].body, { messages: [{ role: 'user', content: 'hi' }] })
  assert.deepEqual(calls[2].body, {})
  assert.deepEqual(calls[3].body, { events: [{ type: 'turn_started' }] })
  assert.deepEqual(calls[4].body, { action: 'approve', availableTools: [] })
})

test('selectModel：完整选择写会话端点；null 清除覆盖；响应快照更新本地 current', async () => {
  const id = 's-struct-model1234'
  const selection = { provider: 'deepseek', model: 'deepseek-v4-pro', reasoningEffort: 'max' }
  const { calls, fetchImpl } = fakeFetch(({ method, pathname, body }) => {
    if (method === 'POST' && pathname === `/api/ai/session/${id}/model`) {
      return jsonResponse(200, {
        session: sessionOf(id, {
          modelSelection: body?.selection === null ? null : selection,
        }),
      })
    }
    return jsonResponse(404, { error: 'unexpected' })
  })
  const client = createSessionClient({
    fetch: fetchImpl,
    profileId: 'struct',
    projectId: 'project-A',
    sessionId: id,
  })

  const saved = await client.selectModel(selection)
  assert.equal(saved.ok, true)
  assert.deepEqual(saved.session.modelSelection, selection)
  assert.deepEqual(client.snapshot.modelSelection, selection)
  assert.deepEqual(calls[0].body, { selection })
  assert.equal(calls[0].params.get('profileId'), 'struct')
  assert.equal(calls[0].params.get('projectId'), 'project-A')

  const cleared = await client.selectModel(null)
  assert.equal(cleared.ok, true)
  assert.equal(cleared.session.modelSelection, null)
  assert.deepEqual(calls[1].body, { selection: null })
})

test('selectModel：没有会话时不发请求；服务端拒绝时不覆盖本地快照', async () => {
  const { calls, fetchImpl } = fakeFetch(({ method, pathname }) => {
    if (method === 'POST' && pathname === '/api/ai/session/s-struct-model1234/model') {
      return jsonResponse(422, { error: '模型不可用' })
    }
    return jsonResponse(404, { error: 'unexpected' })
  })
  const none = createSessionClient({ fetch: fetchImpl, profileId: 'struct', projectId: 'P' })
  const noSession = await none.selectModel({ provider: 'deepseek', model: 'x' })
  assert.equal(noSession.ok, false)
  assert.equal(calls.length, 0)

  const client = createSessionClient({
    fetch: fetchImpl,
    profileId: 'struct',
    projectId: 'P',
    sessionId: 's-struct-model1234',
  })
  const before = client.snapshot
  const rejected = await client.selectModel({ provider: 'deepseek', model: 'x' })
  assert.equal(rejected.ok, false)
  assert.match(rejected.error, /模型不可用/u)
  assert.equal(client.snapshot, before)
})

test('没有会话时 append/events/plan 不发请求；没有 fetch 时 ensure 返回 null', async () => {
  let calls = 0
  const client = createSessionClient({
    fetch: async () => {
      calls += 1
      throw new Error('不该请求')
    },
    profileId: 'struct',
  })
  assert.equal(await client.append([{ type: 'x' }]), null)
  assert.equal(await client.events(0), null)
  assert.equal((await client.plan('propose', {})).ok, false)
  assert.equal(calls, 0)

  const offline = createSessionClient({ fetch: null, profileId: 'struct' })
  assert.equal(await offline.ensure(), null)
})

test('旧 localStorage 指针键会被清理，命令历史不受影响', () => {
  const storage = enumerableStorage({
    'bio.ai.session': 's-old-default',
    'bio.ai.session.struct': 's-old-struct',
    'bio.ai.session.arch-scheme': 's-old-arch',
    'bio-ai.command-history.v1.struct': '["旧命令"]',
    'bio.ai.session-not-a-pointer': '保留',
  })
  assert.equal(clearLegacySessionPointers(storage), 3)
  assert.equal(storage.getItem('bio.ai.session'), null)
  assert.equal(storage.getItem('bio.ai.session.struct'), null)
  assert.equal(storage.getItem('bio.ai.session.arch-scheme'), null)
  assert.equal(storage.getItem('bio-ai.command-history.v1.struct'), '["旧命令"]')
  assert.equal(storage.getItem('bio.ai.session-not-a-pointer'), '保留')

  // 不能枚举的替身 / 隐私模式下不能抛错
  assert.equal(
    clearLegacySessionPointers({
      getItem: () => null,
      removeItem: () => {},
    }),
    0,
  )
  assert.equal(clearLegacySessionPointers(null), 0)
})

test('ensure（B3-M5）：同一 epoch 并发调用合并为一次会话创建，避免模型选择与首条发送同时建两条会话', async () => {
  const currentGate = deferred()
  const createGate = deferred()
  let created = 0
  const { calls, fetchImpl } = fakeFetch(async ({ method, pathname }) => {
    if (method === 'GET' && pathname === '/api/ai/session-current') {
      return currentGate.promise
    }
    if (method === 'POST' && pathname === '/api/ai/session') {
      created += 1
      return createGate.promise
    }
    return jsonResponse(404, { error: 'unexpected' })
  })
  const client = createSessionClient({
    fetch: fetchImpl,
    profileId: 'struct',
    projectId: 'project-race',
  })

  const first = client.ensure()
  const second = client.ensure()
  await flush()
  assert.equal(
    calls.filter((call) => call.method === 'GET' && call.pathname === '/api/ai/session-current').length,
    1,
    '同一 epoch 内的并发 ensure 应复用在途请求',
  )

  currentGate.resolve(jsonResponse(200, { session: null }))
  await flush()
  assert.equal(created, 1, '绝不能并发创建两个服务端会话')
  createGate.resolve(jsonResponse(200, { session: sessionOf('s-struct-single01') }))

  const [a, b] = await Promise.all([first, second])
  assert.equal(a.id, 's-struct-single01')
  assert.equal(b.id, 's-struct-single01')
  assert.equal(client.id, 's-struct-single01')
})
