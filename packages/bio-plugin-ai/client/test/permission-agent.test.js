/**
 * L2 项目权限的 agent 行为：确认、拒绝、降级、无确认入口与求解 schema（ADR-0084）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createAgent } from '../agent.js'

const DECLARATIONS = [
  {
    name: 'file.list',
    impact: 'read',
    description: '列出当前项目目录',
    parameters: { path: { type: 'string' } },
  },
  {
    name: 'file.write',
    impact: 'irreversible',
    description: '写入当前项目文件',
    parameters: {
      path: { type: 'string', required: true },
      content: { type: 'string', required: true },
    },
  },
  { name: 'struct.query_result', impact: 'read', description: '读结果', parameters: {} },
  { name: 'struct.run', impact: 'read', description: '求解', parameters: {} },
  { name: 'cad.create_line', impact: 'reversible', description: '画线', parameters: {} },
]

function fakeTools(declarations = DECLARATIONS) {
  const calls = []
  return {
    calls,
    list: () =>
      declarations.map((entry) => ({
        name: entry.name,
        impact: entry.impact,
        description: entry.description,
        parameters: entry.parameters ?? {},
      })),
    functions: () =>
      declarations.map((entry) => ({
        name: entry.name,
        description: entry.description ?? '',
        parameters: { type: 'object', properties: {} },
      })),
    async call(name, args, options) {
      calls.push({ name, args, options })
      return { ok: true, value: { name }, content: [{ type: 'text', text: name }] }
    },
  }
}

const textReply = (content) => ({ message: { role: 'assistant', content } })
const callReply = (...names) => ({
  message: {
    role: 'assistant',
    content: null,
    tool_calls: names.map((name, index) => ({
      id: `c${index + 1}`,
      type: 'function',
      function: { name: name.replaceAll('.', '_'), arguments: '{}' },
    })),
  },
})
const callReplyArgs = (name, args) => ({
  message: {
    role: 'assistant',
    content: null,
    tool_calls: [
      {
        id: 'c1',
        type: 'function',
        function: { name: name.replaceAll('.', '_'), arguments: JSON.stringify(args) },
      },
    ],
  },
})

test('L2：项目操作先经宿主确认；确认后才执行且带顶层 confirmed，不计入文档写', async () => {
  const tools = fakeTools()
  const events = []
  const confirmations = []
  let step = 0
  const agent = createAgent({
    tools,
    getPermissionLevel: () => 'project',
    confirmProjectOperation: async (request) => {
      confirmations.push(request)
      return true
    },
    chat: async () => {
      step += 1
      return step === 1 ? callReply('file.list') : textReply('已列出项目文件。')
    },
  })

  const result = await agent.run('列出项目文件', { onEvent: (event) => events.push(event) })
  assert.equal(result.status, 'done')
  assert.equal(result.writesApplied, 0)
  assert.equal(confirmations.length, 1)
  assert.equal(confirmations[0].name, 'file.list')
  assert.equal(confirmations[0].description, '列出当前项目目录')
  assert.deepEqual(tools.calls, [
    { name: 'file.list', args: {}, options: { confirmed: true } },
  ])
  const started = events.filter((event) => event.type === 'tool_started')
  assert.equal(started.length, 1)
  assert.equal(started[0].projectOperation, true)
  const toolEvent = events.find((event) => event.type === 'tool')
  assert.equal(toolEvent.projectOperation, true)
  assert.equal(toolEvent.ok, true)
})

test('L2：用户拒绝后不执行，并回给模型可读的 rejected 结果', async () => {
  const tools = fakeTools()
  const events = []
  let step = 0
  const agent = createAgent({
    tools,
    getPermissionLevel: () => 'project',
    confirmProjectOperation: async () => false,
    chat: async () => {
      step += 1
      return step === 1
        ? callReplyArgs('file.write', { path: 'notes/a.md', content: 'hello' })
        : textReply('你拒绝了，这次不会写文件。')
    },
  })

  const result = await agent.run('写一个文件', {
    onEvent: (event) => events.push(event),
  })
  assert.equal(result.status, 'done')
  assert.equal(tools.calls.length, 0, '拒绝后不得调用工具')
  assert.equal(events.filter((event) => event.type === 'tool_started').length, 0)
  const denied = events.find((event) => event.type === 'tool' && event.rejected === true)
  assert.ok(denied)
  assert.equal(denied.projectOperation, true)
  assert.match(denied.message, /用户拒绝/)
  const toolMessages = result.messages.filter((message) => message.role === 'tool')
  assert.equal(toolMessages.length, 1)
  const payload = JSON.parse(toolMessages[0].content)
  assert.equal(payload.ok, false)
  assert.equal(payload.rejected, true)
})

test('L2：确认入口缺失时 fail-closed，不执行', async () => {
  const tools = fakeTools()
  const events = []
  let step = 0
  const agent = createAgent({
    tools,
    getPermissionLevel: () => 'project',
    chat: async () => {
      step += 1
      return step === 1 ? callReply('file.list') : textReply('当前环境不能确认，不会执行。')
    },
  })
  await agent.run('列出文件', { onEvent: (event) => events.push(event) })
  assert.equal(tools.calls.length, 0)
  const rejected = events.find((event) => event.type === 'tool' && event.rejected === true)
  assert.match(rejected.message, /没有提供确认对话框/)
})

test('L2：确认后权限降级为 L1 时不执行', async () => {
  let level = 'project'
  const tools = fakeTools()
  const events = []
  let step = 0
  const agent = createAgent({
    tools,
    getPermissionLevel: () => level,
    confirmProjectOperation: async () => {
      level = 'edit'
      return true
    },
    chat: async () => {
      step += 1
      return step === 1 ? callReply('file.list') : textReply('权限已变化。')
    },
  })
  await agent.run('列出文件', { onEvent: (event) => events.push(event) })
  assert.equal(tools.calls.length, 0)
  const rejected = events.find((event) => event.type === 'tool' && event.rejected === true)
  assert.match(rejected.message, /项目权限已变化/)
})

test('L0：只读放行，写工具与项目操作拒绝', async () => {
  const tools = fakeTools([
    { name: 'struct.query_result', impact: 'read' },
    { name: 'cad.create_line', impact: 'reversible' },
    { name: 'file.list', impact: 'read' },
  ])
  const events = []
  let step = 0
  const agent = createAgent({
    tools,
    getPermissionLevel: () => 'read',
    confirmProjectOperation: async () => true,
    chat: async () => {
      step += 1
      return step === 1
        ? callReply('struct.query_result', 'cad.create_line', 'file.list')
        : textReply('只读。')
    },
  })
  await agent.run('只读检查', { onEvent: (event) => events.push(event) })
  assert.deepEqual(
    tools.calls.map((call) => call.name),
    ['struct.query_result'],
  )
  assert.equal(
    events.filter((event) => event.type === 'tool' && event.rejected === true).length,
    2,
  )
})

test('L2：求解工具进入 function schema；L1 不进入', async () => {
  const build = (level) => {
    const requests = []
    const tools = fakeTools([
      { name: 'struct.query_result', impact: 'read' },
      { name: 'struct.run', impact: 'read' },
    ])
    const agent = createAgent({
      tools,
      getPermissionLevel: () => level,
      confirmProjectOperation: async () => true,
      chat: async (request) => {
        requests.push(request)
        return textReply('好')
      },
    })
    return { agent, requests }
  }

  const l1 = build('edit')
  await l1.agent.run('看一下')
  const l1Names = (l1.requests[0].tools ?? []).map((tool) => tool.function.name)
  assert.equal(l1Names.includes('struct_run'), false)
  assert.equal(l1Names.includes('struct_query_result'), true)

  const l2 = build('project')
  await l2.agent.run('看一下')
  const l2Names = (l2.requests[0].tools ?? []).map((tool) => tool.function.name)
  assert.equal(l2Names.includes('struct_run'), true)
})
