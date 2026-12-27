/**
 * 合并工具表：客户端注册表 + 服务端 `/api/tools`。
 *
 * 用例只钉合并契约：并集、来源、冲突显式报告、服务端读不到时降级但仍保留
 * 客户端工具、`call()` 分派到正确的执行位置。面板的 DOM 渲染在
 * `panel.test.js`，这里不需要 DOM。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createMergedTools, guardToolsByProject } from '../tools.js'

const flush = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

/** 假客户端注册表：只实现合并层会用的四个方法。 */
function fakeRegistry(entries, calls = []) {
  return {
    calls,
    list: () => entries,
    functions: () =>
      entries.map((entry) => ({
        name: entry.name,
        description: entry.description,
        parameters: { type: 'object', properties: {} },
      })),
    async call(name, args) {
      calls.push({ name, args })
      return { ok: true, value: { client: name }, content: [{ type: 'text', text: name }] }
    },
    subscribe: () => () => {},
  }
}

const CLIENT_TOOL = {
  name: 'cad.get_state',
  namespace: 'cad',
  title: 'cad.get_state',
  description: '读取图纸状态',
  parameters: {},
  impact: 'read',
}

const SERVER_TOOL = {
  name: 'struct.get_document',
  title: 'struct.get_document',
  description: '读取结构文档摘要',
  parameters: { limit: { type: 'number', integer: true, description: '每页数量' } },
  impact: 'read',
  owner: 'struct',
  source: 'server',
}

/** 假 fetch：GET 返回工具清单；POST 记录并返回成功。 */
function fakeFetch({ tools = [SERVER_TOOL], listStatus = 200, calls = [] } = {}) {
  return async (url, init = {}) => {
    if (url === '/api/tools') {
      if (listStatus !== 200) {
        return {
          ok: false,
          status: listStatus,
          json: async () => ({ error: { code: 'profile-switching', message: '正在切换专业' } }),
        }
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, tools }) }
    }
    if (url === '/api/tools/call') {
      const body = JSON.parse(init.body)
      calls.push(body)
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          name: body.name,
          result: { server: body.name, args: body.arguments },
          content: [{ type: 'text', text: `${body.name} 完成` }],
        }),
      }
    }
    throw new Error(`未预期的 URL：${url}`)
  }
}

test('合并：客户端 + 服务端工具都在列表里，来源标记正确', async () => {
  const tools = createMergedTools({
    registry: fakeRegistry([CLIENT_TOOL]),
    fetch: fakeFetch(),
  })
  await flush()

  const list = tools.list()
  assert.deepEqual(
    list.map((entry) => [entry.name, entry.source]),
    [
      ['cad.get_state', 'client'],
      ['struct.get_document', 'server'],
    ],
  )
  const status = tools.status()
  assert.equal(status.client, 1)
  assert.equal(status.server, 1)
  assert.equal(status.total, 2)
  assert.deepEqual(status.issues, [])
})

test('合并：functions() 同时给出两张表的 OpenAI schema', async () => {
  const tools = createMergedTools({
    registry: fakeRegistry([CLIENT_TOOL]),
    fetch: fakeFetch(),
  })
  await flush()

  const functions = tools.functions()
  assert.deepEqual(
    functions.map((fn) => fn.name),
    ['cad.get_state', 'struct.get_document'],
  )
  const server = functions.find((fn) => fn.name === 'struct.get_document')
  assert.deepEqual(Object.keys(server.parameters.properties ?? {}), ['limit'])
})

test('合并：服务端清单读不到时保留客户端工具，并给出明确原因（不静默消失）', async () => {
  const tools = createMergedTools({
    registry: fakeRegistry([CLIENT_TOOL]),
    fetch: fakeFetch({ listStatus: 503 }),
  })
  await flush()

  assert.deepEqual(
    tools.list().map((entry) => entry.name),
    ['cad.get_state'],
  )
  const status = tools.status()
  assert.equal(status.server, 0)
  assert.equal(status.issues.length, 1)
  assert.match(status.issues[0].message, /服务端工具清单加载失败/)
  assert.match(status.issues[0].message, /profile-switching/)
  assert.match(status.issues[0].message, /客户端工具仍可用/)
})

test('合并：网络异常同样降级成问题清单', async () => {
  const tools = createMergedTools({
    registry: fakeRegistry([CLIENT_TOOL]),
    fetch: async () => {
      throw new Error('断网了')
    },
  })
  await flush()

  assert.equal(tools.list().length, 1)
  assert.match(tools.status().issues[0].message, /断网了/)
})

test('合并：没有 fetch 时说明只能调用客户端工具', async () => {
  const tools = createMergedTools({ registry: fakeRegistry([CLIENT_TOOL]), fetch: null })
  await flush()
  assert.equal(tools.list().length, 1)
  assert.match(tools.status().issues[0].message, /只能调用客户端工具/)
})

test('合并：同名工具显式报告冲突，保留客户端实现', async () => {
  const conflict = { ...SERVER_TOOL, name: 'cad.get_state', owner: 'cad' }
  const tools = createMergedTools({
    registry: fakeRegistry([CLIENT_TOOL]),
    fetch: fakeFetch({ tools: [conflict, SERVER_TOOL] }),
  })
  await flush()

  const list = tools.list()
  assert.equal(list.filter((entry) => entry.name === 'cad.get_state').length, 1)
  assert.equal(list.find((entry) => entry.name === 'cad.get_state')?.source, 'client')
  assert.equal(list.filter((entry) => entry.name === 'struct.get_document').length, 1)
  assert.ok(tools.status().issues.some((issue) => issue.code === 'tool-name-conflict'))
})

test('调用：客户端工具走注册表，服务端工具走 /api/tools/call', async () => {
  const registryCalls = []
  const httpCalls = []
  const tools = createMergedTools({
    registry: fakeRegistry([CLIENT_TOOL], registryCalls),
    fetch: fakeFetch({ calls: httpCalls }),
  })
  await flush()

  const client = await tools.call('cad.get_state', { selectionLimit: 5 })
  assert.equal(client.ok, true)
  assert.deepEqual(registryCalls, [{ name: 'cad.get_state', args: { selectionLimit: 5 } }])

  const server = await tools.call('struct.get_document', { limit: 10 })
  assert.equal(server.ok, true)
  if (server.ok) assert.deepEqual(server.value, { server: 'struct.get_document', args: { limit: 10 } })
  assert.deepEqual(httpCalls, [{ name: 'struct.get_document', arguments: { limit: 10 } }])
})

test('调用：服务端返回 {ok:false} 时归一成失败结果（保留 issues）', async () => {
  const tools = createMergedTools({
    registry: fakeRegistry([CLIENT_TOOL]),
    fetch: async (url) => {
      if (url === '/api/tools') {
        return { ok: true, status: 200, json: async () => ({ ok: true, tools: [SERVER_TOOL] }) }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: false,
          name: 'struct.get_document',
          error: { code: 'tool-failed', message: '还没有打开文档', issues: ['先打开项目'] },
        }),
      }
    },
  })
  await flush()

  const outcome = await tools.call('struct.get_document', {})
  assert.equal(outcome.ok, false)
  if (!outcome.ok) {
    assert.equal(outcome.error, '还没有打开文档')
    assert.deepEqual(outcome.issues, ['先打开项目'])
  }
})

test('调用：服务端 4xx（未知工具/越权）变成可读错误，不抛异常', async () => {
  const tools = createMergedTools({
    registry: fakeRegistry([CLIENT_TOOL]),
    fetch: async (url) => {
      if (url === '/api/tools') {
        return { ok: true, status: 200, json: async () => ({ ok: true, tools: [SERVER_TOOL] }) }
      }
      return {
        ok: false,
        status: 403,
        json: async () => ({
          error: { code: 'tool-not-in-profile', message: '工具不属于当前 profile' },
        }),
      }
    },
  })
  await flush()

  const outcome = await tools.call('struct.get_document', {})
  assert.equal(outcome.ok, false)
  if (!outcome.ok) {
    assert.match(outcome.error, /tool-not-in-profile/)
    assert.match(outcome.error, /工具不属于当前 profile/)
  }
})

test('调用：403 tool-confirmation-required 映射成 requiresConfirmation（不可逆操作的二次确认信号）', async () => {
  const tools = createMergedTools({
    registry: fakeRegistry([CLIENT_TOOL]),
    fetch: async (url) => {
      if (url === '/api/tools') {
        return { ok: true, status: 200, json: async () => ({ ok: true, tools: [SERVER_TOOL] }) }
      }
      return {
        ok: false,
        status: 403,
        json: async () => ({
          error: {
            code: 'tool-confirmation-required',
            message: '工具 struct.save 会写盘，需要用户确认',
          },
        }),
      }
    },
  })
  await flush()

  const outcome = await tools.call('struct.get_document', {})
  assert.equal(outcome.ok, false)
  if (!outcome.ok) {
    // agent.js 只在 requiresConfirmation 时走 onConfirm；少了它，写盘类工具
    // 会把 403 当成失败直接回给模型，用户永远没有"确认执行"的入口。
    assert.equal(outcome.requiresConfirmation, true)
    assert.equal(outcome.impact, 'irreversible')
    // 面板会把 error 直接显示在确认按钮旁：是用户能读懂的一句话，不是网关字段名。
    assert.match(outcome.error, /不可撤销/)
    assert.match(outcome.error, /确认后才会执行/)
  }
})

test('调用：确认后的重试把 confirmed:true 放在请求体顶层（不是 arguments）', async () => {
  const httpCalls = []
  const tools = createMergedTools({
    registry: fakeRegistry([CLIENT_TOOL]),
    fetch: fakeFetch({ calls: httpCalls }),
  })
  await flush()

  await tools.call('struct.get_document', { limit: 1 }, { confirmed: true })
  assert.deepEqual(httpCalls, [
    { name: 'struct.get_document', arguments: { limit: 1 }, confirmed: true },
  ])
})

test('调用：未知名字 → 可操作错误（带上可用工具清单）', async () => {
  const tools = createMergedTools({
    registry: fakeRegistry([CLIENT_TOOL]),
    fetch: fakeFetch(),
  })
  await flush()

  const outcome = await tools.call('struct.nope', {})
  assert.equal(outcome.ok, false)
  if (!outcome.ok) {
    assert.match(outcome.error, /工具不存在：struct\.nope/)
    assert.match(outcome.error, /cad\.get_state/)
  }
})

test('订阅：服务端清单到达时通知一次，退订后不再通知', async () => {
  let notifications = 0
  const tools = createMergedTools({
    registry: fakeRegistry([CLIENT_TOOL]),
    fetch: fakeFetch(),
  })
  const off = tools.subscribe(() => {
    notifications += 1
  })
  await flush()
  assert.ok(notifications >= 1)
  off()
  const before = notifications
  await tools.refresh()
  assert.equal(notifications, before)
})

test('订阅：客户端注册表变化会转发（晚挂载的插件工具能被看到）', async () => {
  const entries = []
  const registry = {
    list: () => entries,
    functions: () => [],
    call: async () => ({ ok: true, value: null, content: [] }),
    subscribe: (handler) => {
      registry.handler = handler
      return () => {
        registry.handler = undefined
      }
    },
    handler: undefined,
  }
  const tools = createMergedTools({ registry, fetch: fakeFetch() })
  let changed = 0
  tools.subscribe(() => {
    changed += 1
  })
  await flush()
  entries.push(CLIENT_TOOL)
  registry.handler()
  assert.ok(changed >= 1)
  assert.equal(tools.list().length, 2)
})

test('预览：服务端工具走 POST /api/tools/preview，只读、不调用工具执行', async () => {
  const seen = []
  const tools = createMergedTools({
    fetch: async (url, init = {}) => {
      if (url === '/api/tools') {
        return { ok: true, status: 200, json: async () => ({ ok: true, tools: [SERVER_TOOL] }) }
      }
      if (url === '/api/tools/preview') {
        const body = JSON.parse(init.body)
        seen.push(body)
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            name: body.name,
            preview: {
              target: '整个模型',
              changes: [{ field: '平移', to: '(0, 0, 1) m' }],
              impact: '将平移 2 个构件；一条命令 = 一步撤销',
            },
          }),
        }
      }
      throw new Error(`未预期的 URL：${url}`)
    },
  })
  await flush()
  const preview = await tools.preview('struct.get_document', { limit: 5 })
  assert.equal(seen.length, 1, '只发一次 preview 请求')
  assert.deepEqual(seen[0], { name: 'struct.get_document', arguments: { limit: 5 } })
  assert.equal(preview.target, '整个模型')
  assert.match(preview.impact, /2 个构件/)
})

test('预览：未知工具 / 客户端注册表不支持 / 网络失败都返回 undefined（不挡住提案）', async () => {
  const tools = createMergedTools({
    registry: fakeRegistry([CLIENT_TOOL]),
    fetch: async (url) => {
      if (url === '/api/tools') {
        return { ok: true, status: 200, json: async () => ({ ok: true, tools: [SERVER_TOOL] }) }
      }
      throw new Error('网络坏了')
    },
  })
  await flush()
  assert.equal(await tools.preview('struct.not_exists', {}), undefined)
  assert.equal(await tools.preview('cad.get_state', {}), undefined)
  assert.equal(await tools.preview('struct.get_document', {}), undefined)
})

test('工作区守卫：工具表绑定取得时的工作区；切走后拒绝调用，仍在原项目时透传', async () => {
  const calls = []
  const base = {
    list: () => [{ name: 'cad.create_point' }],
    functions: () => [{ name: 'cad.create_point' }],
    async call(name, args) {
      calls.push({ name, args })
      return { ok: true, value: { name } }
    },
  }
  let project = 'project-A'
  let blocked = false
  const guarded = guardToolsByProject(base, {
    getProjectId: () => project,
    isBlocked: () => blocked,
  })

  assert.deepEqual(guarded.list(), [{ name: 'cad.create_point' }])
  assert.deepEqual(guarded.functions(), [{ name: 'cad.create_point' }])
  assert.equal((await guarded.call('cad.create_point', { x: 1 })).ok, true)
  assert.equal(calls.length, 1)

  project = 'project-B'
  const rejected = await guarded.call('cad.create_point', { x: 2 })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.rejected, true)
  assert.match(rejected.error, /切换工作区/)
  assert.equal(calls.length, 1, '切走后不能再执行旧工作区的工具')

  project = 'project-A'
  blocked = true
  const blockedResult = await guarded.call('cad.create_point', { x: 3 })
  assert.equal(blockedResult.rejected, true)
  assert.equal(calls.length, 1, '切换进行中一律拒绝')

  blocked = false
  assert.equal((await guarded.call('cad.create_point', { x: 4 })).ok, true)
  assert.equal(calls.length, 2)
})

test('工作区守卫：空工具表/没有 call 的对象原样返回；守卫自身读不到状态时宁可拒绝', async () => {
  assert.equal(guardToolsByProject(null), null)
  const withoutCall = { list: () => [] }
  assert.equal(guardToolsByProject(withoutCall), withoutCall)

  let projectReads = 0
  const base = { call: async () => ({ ok: true }) }
  const guarded = guardToolsByProject(base, {
    getProjectId: () => {
      projectReads += 1
      if (projectReads === 1) return 'A'
      throw new Error('读不到工作区')
    },
  })
  const result = await guarded.call('x', {})
  assert.equal(result.rejected, true)
  assert.match(result.error, /切换工作区/)
})
