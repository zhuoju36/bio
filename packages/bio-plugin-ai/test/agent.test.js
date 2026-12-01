/**
 * 工具调用循环的测试（P273：写工具自动应用 + 安全边界）。
 *
 * 全部用假模型 + 假工具：这一层是纯逻辑，跑通每条分支不需要网络，
 * 也不需要浏览器。真正在页面里跑的时候，`chat` 换成 HTTP 代理、
 * `getTools` 换成 `window.__draftTools`，逻辑不再变。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFAULT_SYSTEM_PROMPT,
  MODEL_TOOL_NAME_MAX,
  MODEL_TOOL_NAME_PATTERN,
  NO_TOOLS_TEXT,
  buildToolNameMap,
  classifyImpact,
  createAgent,
  resolveModelToolName,
  toModelToolName,
} from '../client/agent.js'

/* ────────────────────────────── 夹具 ────────────────────────────── */

const call = (id, name, args) => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
})

const rawCall = (id, name, raw) => ({ id, type: 'function', function: { name, arguments: raw } })

const textReply = (text) => ({ message: { role: 'assistant', content: text } })
const callReply = (...calls) => ({
  message: { role: 'assistant', content: null, tool_calls: calls },
})

function scriptedChat(replies) {
  const requests = []
  let index = 0
  return {
    requests,
    async chat(request) {
      requests.push(request)
      const reply = replies[Math.min(index, replies.length - 1)]
      index += 1
      return reply
    },
  }
}

function fakeTools(options = {}) {
  const entries = options.entries ?? []
  const calls = []
  return {
    calls,
    list: () =>
      entries.map((entry) => ({
        name: entry.name,
        description: entry.description ?? '',
        impact: entry.impact,
      })),
    functions: () =>
      entries.map((entry) => ({
        name: entry.name,
        description: entry.description ?? '',
        parameters: entry.parameters ?? { type: 'object', properties: {} },
      })),
    call: async (name, args, callOptions) => {
      calls.push({ name, args, options: callOptions })
      if (options.handler !== undefined) return options.handler(name, args, callOptions)
      return {
        ok: true,
        value: { changed: true },
        content: [{ type: 'text', text: `${name} 完成` }],
      }
    },
  }
}

const typesOf = (events) => events.map((event) => event.type)
const toolMessages = (messages) => messages.filter((message) => message.role === 'tool')

const READ_ONLY = [{ name: 'struct.query_result', impact: 'read' }]
const CHANGE = [{ name: 'struct.update_member', impact: 'reversible' }]
const IRREVERSIBLE = [{ name: 'struct.export_doc', impact: 'irreversible' }]

/* ────────────────────────── 影响面分类 ────────────────────────── */

test('classifyImpact：工具声明优先；没有声明时按名字兜底（只读/不可撤销/其余变更）', () => {
  assert.deepEqual(classifyImpact('struct.query_result', []), { impact: 'read', source: 'name' })
  assert.deepEqual(classifyImpact('struct.run', []), { impact: 'read', source: 'name' })
  assert.deepEqual(classifyImpact('cad.get_state', []), { impact: 'read', source: 'name' })
  assert.deepEqual(classifyImpact('cad.save_dxf', []), {
    impact: 'irreversible',
    source: 'name',
  })
  assert.deepEqual(classifyImpact('struct.delete_document', []), {
    impact: 'irreversible',
    source: 'name',
  })
  assert.deepEqual(classifyImpact('struct.update_member', []), {
    impact: 'reversible',
    source: 'name',
  })
  assert.deepEqual(classifyImpact('struct.mystery', [{ name: 'struct.mystery', impact: 'read' }]), {
    impact: 'read',
    source: 'declared',
  })
})

/* ────────────────────────── 只读工具直接执行 ────────────────────────── */

test('只读工具：直接执行；事件 step → tool_started → tool(ok, 只读) → assistant', async () => {
  const { chat } = scriptedChat([
    callReply(call('c1', 'struct.query_result', { caseName: '恒载' })),
    textReply('基本组合跨中挠度 4.111e-4 m。'),
  ])
  const tools = fakeTools({ entries: READ_ONLY })
  const events = []
  const agent = createAgent({ chat, tools })

  const result = await agent.run('查一下跨中挠度', { onEvent: (event) => events.push(event) })

  assert.equal(result.status, 'done')
  assert.equal(result.text, '基本组合跨中挠度 4.111e-4 m。')
  assert.equal(tools.calls.length, 1, '只读工具应立即执行')
  assert.equal(tools.calls[0].options, undefined)
  // P311：每个 step 在发请求前上报一次上下文占用（真实 system + 历史字符数）。
  assert.deepEqual(typesOf(events), [
    'step',
    'context_usage',
    'tool_started',
    'tool',
    'step',
    'context_usage',
    'assistant',
  ])
  const usage = events.find((event) => event.type === 'context_usage')
  assert.equal(usage.available, true)
  assert.equal(usage.budgetChars, 24000)
  assert.ok(usage.systemChars > 0)
  assert.ok(usage.chars >= usage.systemChars + usage.historyChars)
  const tool = events.find((event) => event.type === 'tool')
  assert.equal(tool.readOnly, true)
  assert.equal(tool.ok, true)
  assert.equal(tool.name, 'struct.query_result')
  assert.ok(events.find((event) => event.type === 'tool_started').readOnly)
})

test('只读工具失败不中断循环：ok:false + issues 回给模型，下一轮继续', async () => {
  const { chat, requests } = scriptedChat([
    callReply(call('c1', 'struct.query_result', {})),
    textReply('结果过期了，先重新 struct.run。'),
  ])
  const tools = fakeTools({
    entries: READ_ONLY,
    handler: () => ({ ok: false, error: '结果已过期', issues: ['result: stale'] }),
  })
  const agent = createAgent({ chat, tools })

  const result = await agent.run('查结果', { onEvent: () => {} })

  assert.equal(result.status, 'done')
  const [message] = toolMessages(requests[1].messages)
  assert.deepEqual(JSON.parse(message.content), {
    ok: false,
    error: '结果已过期',
    issues: ['result: stale'],
  })
})

/* ────────────────────────── 变更工具：自动应用 ────────────────────────── */

test('变更工具：自动应用（no proposal/no confirm），工具带 confirmed=true', async () => {
  const tools = fakeTools({ entries: CHANGE })
  const { chat, requests } = scriptedChat([
    callReply(call('c1', 'struct.update_member', { memberId: 2, material: 'C40' })),
    textReply('已把 2 号柱材料改成 C40。'),
  ])
  const events = []
  const agent = createAgent({ chat, tools })

  const result = await agent.run('把 2 号柱材料改成 C40', {
    onEvent: (event) => events.push(event),
  })

  assert.equal(result.status, 'done')
  assert.equal(result.writesApplied, 1)
  assert.deepEqual(tools.calls, [
    { name: 'struct.update_member', args: { memberId: 2, material: 'C40' }, options: { confirmed: true } },
  ])
  assert.equal(events.some((event) => event.type === 'proposal'), false, '没有提案事件')
  assert.equal(events.some((event) => event.type === 'confirm'), false, '没有确认事件')
  // P311：每个 step 在发请求前上报一次上下文占用（真实 system + 历史字符数）。
  assert.deepEqual(typesOf(events), [
    'step',
    'context_usage',
    'tool_started',
    'tool',
    'step',
    'context_usage',
    'assistant',
  ])
  const usage = events.find((event) => event.type === 'context_usage')
  assert.equal(usage.available, true)
  assert.equal(usage.budgetChars, 24000)
  assert.ok(usage.systemChars > 0)
  assert.ok(usage.chars >= usage.systemChars + usage.historyChars)
  // 工具调用与结果必须配对写回历史，否则下一轮供应商判非法
  const assistant = result.messages.find((message) => message.role === 'assistant')
  assert.deepEqual(assistant.tool_calls, [
    call('c1', 'struct.update_member', { memberId: 2, material: 'C40' }),
  ])
  const [message] = toolMessages(requests[1].messages)
  assert.equal(message.tool_call_id, 'c1')
  assert.deepEqual(JSON.parse(message.content), { ok: true, result: { changed: true } })
})

test('变更工具：参数不是合法 JSON 时不调用工具，可操作错误回给模型', async () => {
  const tools = fakeTools({ entries: CHANGE })
  const { chat, requests } = scriptedChat([
    callReply(rawCall('c1', 'struct.update_member', '{memberId: 2')),
    textReply('参数打错了，我重来。'),
  ])
  const events = []
  const agent = createAgent({ chat, tools })

  const result = await agent.run('改材料', { onEvent: (event) => events.push(event) })
  assert.equal(result.status, 'done')
  assert.equal(events.some((event) => event.type === 'proposal'), false)
  assert.equal(tools.calls.length, 0)
  const [message] = toolMessages(requests[1].messages)
  assert.match(JSON.parse(message.content).error, /不是合法 JSON/)
})

test('一次回复里多个调用：只读与文档写都执行，被拒绝的导出不执行', async () => {
  const tools = fakeTools({
    entries: [
      { name: 'struct.query_selection', impact: 'read' },
      { name: 'struct.update_member', impact: 'reversible' },
      { name: 'struct.export_doc', impact: 'irreversible' },
    ],
  })
  const { chat } = scriptedChat([
    callReply(
      call('c1', 'struct.query_selection', {}),
      call('c2', 'struct.update_member', { memberId: 2, material: 'C40' }),
      call('c3', 'struct.export_doc', { path: '/tmp/a.json' }),
    ),
    textReply('已改材料；导出被拒绝。'),
  ])
  const events = []
  const agent = createAgent({ chat, tools })

  const result = await agent.run('改选中的柱并导出', { onEvent: (event) => events.push(event) })
  assert.equal(result.status, 'done')
  assert.deepEqual(
    tools.calls.map((entry) => entry.name),
    ['struct.query_selection', 'struct.update_member'],
    '只读与文档写执行，导出被安全边界拒绝',
  )
  assert.equal(result.writesApplied, 1)
  assert.equal(events.filter((event) => event.type === 'tool' && event.rejected === true).length, 1)
})

/* ────────────────────────── 安全边界：拒绝 ────────────────────────── */

test('不可恢复：导出被拒绝，一次都不调用工具（没有二次确认）', async () => {
  const tools = fakeTools({ entries: IRREVERSIBLE })
  const { chat, requests } = scriptedChat([
    callReply(call('c1', 'struct.export_doc', { path: '/tmp/a.json' })),
    textReply('导出被拒绝了。'),
  ])
  const events = []
  const agent = createAgent({ chat, tools })

  const result = await agent.run('导出', { onEvent: (event) => events.push(event) })
  assert.equal(result.status, 'done')
  assert.equal(tools.calls.length, 0, '拒绝的调用不能碰工具')
  assert.equal(result.writesApplied, 0)
  const payload = JSON.parse(toolMessages(requests[1].messages)[0].content)
  assert.equal(payload.ok, false)
  assert.equal(payload.rejected, true)
  assert.match(payload.error, /已拒绝/)
  assert.equal(events.some((event) => event.type === 'confirm'), false)
  assert.equal(events.some((event) => event.type === 'proposal'), false)
})

test('文档写工具仍返回 requiresConfirmation：按拒绝处理，不重试第二次', async () => {
  // 一个**允许**的文档写（cad.create_point），但工具实现仍要求确认：
  // 说明它没有落文档 store，策略层按拒绝处理。
  const tools = fakeTools({
    entries: [{ name: 'cad.create_point', impact: 'reversible' }],
    handler: () => ({
      ok: false,
      error: '这个操作不可恢复，需要用户确认后才能执行',
      requiresConfirmation: true,
      impact: 'irreversible',
    }),
  })
  const { chat, requests } = scriptedChat([
    callReply(call('c1', 'cad.create_point', { point: [0, 0, 0] })),
    textReply('没有创建。'),
  ])
  const events = []
  const agent = createAgent({ chat, tools })

  const result = await agent.run('画点', { onEvent: (event) => events.push(event) })
  assert.equal(result.status, 'done')
  assert.equal(tools.calls.length, 1, '带 confirmed 调一次就够，不能再问第二次')
  const payload = JSON.parse(toolMessages(requests[1].messages)[0].content)
  assert.equal(payload.rejected, true)
  assert.match(payload.error, /不可恢复/)
})

/* ────────────────────────── 无工具 / 上限 ────────────────────────── */

test('无工具：明确发 no-tools 事件、不抛错、不调用模型', async () => {
  let chatCalls = 0
  const chat = async () => {
    chatCalls += 1
    return textReply('不该被调用')
  }

  for (const getTools of [
    () => null,
    () => fakeTools({ entries: [] }),
    () => {
      throw new Error('CAD 桥装配失败')
    },
  ]) {
    const events = []
    const agent = createAgent({ chat, getTools })
    const result = await agent.run('算一下', { onEvent: (event) => events.push(event) })
    assert.equal(result.status, 'no-tools')
    assert.equal(result.text, NO_TOOLS_TEXT)
    assert.deepEqual(result.messages, [])
    assert.deepEqual(typesOf(events), ['no-tools'])
  }
  assert.equal(chatCalls, 0, '没有工具时不该请求模型')
})

test('达到上限就停下，并如实说明（不再调用模型）', async () => {
  const { chat, requests } = scriptedChat([callReply(call('c1', 'struct.query_result', {}))])
  const tools = fakeTools({ entries: READ_ONLY })
  const events = []
  const agent = createAgent({ chat, tools, maxSteps: 2 })

  const result = await agent.run('一直查', { onEvent: (event) => events.push(event) })
  assert.equal(result.status, 'limit')
  assert.match(result.text, /上限/)
  assert.equal(requests.length, 2)
  assert.equal(tools.calls.length, 2)
  assert.equal(events.filter((event) => event.type === 'assistant').length, 1)
})

/* ────────────────────────── 上下文 / 提示词 ────────────────────────── */

test('系统提示词在最前，历史消息按顺序跟在后面；工具声明按 OpenAI 形状发出', async () => {
  const { chat, requests } = scriptedChat([textReply('好的')])
  const tools = fakeTools({
    entries: [
      {
        name: 'struct.query_result',
        impact: 'read',
        description: '查结果状态',
        parameters: { type: 'object', properties: { caseName: { type: 'string' } } },
      },
    ],
  })
  const agent = createAgent({ chat, tools })

  await agent.run('继续', {
    history: [
      { role: 'user', content: '选中 3 号' },
      { role: 'assistant', content: '已选中。' },
    ],
  })

  const request = requests[0]
  assert.equal(request.messages[0].role, 'system')
  assert.equal(request.messages[0].content, DEFAULT_SYSTEM_PROMPT)
  assert.deepEqual(
    request.messages.slice(1).map((message) => message.content),
    ['选中 3 号', '已选中。', '继续'],
  )
  assert.deepEqual(request.tools, [
    {
      type: 'function',
      function: {
        name: 'struct_query_result',
        description: '查结果状态\n（canonical: struct.query_result）',
        parameters: { type: 'object', properties: { caseName: { type: 'string' } } },
      },
    },
  ])
})

test('buildSystemPrompt：每一步都重建（动态上下文刷新）', async () => {
  const { chat } = scriptedChat([
    callReply(call('c1', 'struct.query_result', {})),
    textReply('读完了'),
  ])
  const tools = fakeTools({ entries: READ_ONLY })
  const prompts = []
  const agent = createAgent({
    chat,
    tools,
    buildSystemPrompt: ({ step }) => {
      prompts.push(step)
      return `系统提示 v${step}`
    },
  })
  await agent.run('读')
  assert.deepEqual(prompts, [1, 2], '每次模型调用前重建（step 从 1 开始）')
})

test('工具结果超预算：回给模型的是合法 JSON 包装，不塞原始大 JSON', async () => {
  const big = { rows: Array.from({ length: 2000 }, (_, index) => ({ id: index, name: `R${index}` })) }
  const tools = fakeTools({
    entries: READ_ONLY,
    handler: () => ({ ok: true, value: big, content: [{ type: 'text', text: '大结果' }] }),
  })
  const { chat, requests } = scriptedChat([
    callReply(call('c1', 'struct.query_result', {})),
    textReply('读完了'),
  ])
  const agent = createAgent({ chat, tools })
  await agent.run('读')
  const message = toolMessages(requests[1].messages)[0]
  assert.ok(message.content.length < 8192)
  const payload = JSON.parse(message.content)
  assert.equal(payload.truncated, true)
  assert.ok(payload.originalChars > 8192)
  assert.doesNotMatch(message.content, /R1000/, '中间部分必须被裁掉')
})

/* ────────────────────── 模型侧工具名：规范化 / 映射 / 调用链 ────────────────────── */

test('toModelToolName：点号/空格/非法字符换下划线，合法名原样，空名有兜底', () => {
  assert.equal(toModelToolName('struct.get_document'), 'struct_get_document')
  assert.equal(toModelToolName('cad.tool.line'), 'cad_tool_line')
  assert.equal(toModelToolName('a b'), 'a_b')
  assert.equal(toModelToolName('a..b'), 'a__b')
  assert.equal(toModelToolName('a@b#c'), 'a_b_c')
  assert.equal(toModelToolName('already_ok-1'), 'already_ok-1')
  assert.equal(toModelToolName(''), 'tool')
  assert.equal(toModelToolName(null), 'tool')
  for (const real of ['struct.get_document', 'a b', 'a..b', 'a@b#c', '', null]) {
    assert.match(toModelToolName(real), MODEL_TOOL_NAME_PATTERN)
  }
})

test('toModelToolName：超过 64 位截断 + 短 hash，同名稳定、异名可区分', () => {
  const prefix = 'x'.repeat(70)
  const first = toModelToolName(`${prefix}A`)
  const second = toModelToolName(`${prefix}B`)
  assert.equal(first.length, MODEL_TOOL_NAME_MAX)
  assert.match(first, MODEL_TOOL_NAME_PATTERN)
  assert.notEqual(first, second)
  assert.equal(toModelToolName(`${prefix}A`), first)
  const exact = 'y'.repeat(MODEL_TOOL_NAME_MAX)
  assert.equal(toModelToolName(exact), exact)
})

test('toModelToolName：撞名追加 _2/_3，且不修改传入的 used', () => {
  const used = new Set(['struct_update_member'])
  const first = toModelToolName('struct.update_member', used)
  assert.equal(first, 'struct_update_member_2')
  assert.deepEqual([...used], ['struct_update_member'])
  used.add(first)
  assert.equal(toModelToolName('struct.update_member', used), 'struct_update_member_3')
})

test('buildToolNameMap：合法真实名先原样占位；反解优先真实名、也认 sanitized 名', () => {
  const mapping = buildToolNameMap([
    'struct.update_member',
    'struct_update_member',
    'struct.get_document',
    'struct.get_document',
    '',
  ])
  assert.equal(mapping.byModel.get('struct_update_member'), 'struct_update_member')
  assert.equal(mapping.byModel.get('struct_update_member_2'), 'struct.update_member')
  assert.equal(mapping.byModel.get('struct_get_document'), 'struct.get_document')
  assert.equal(mapping.byModel.size, 3)
  assert.equal(mapping.modelNameByReal.get('struct.get_document'), 'struct_get_document')
  assert.equal(resolveModelToolName('struct_get_document', mapping), 'struct.get_document')
  assert.equal(resolveModelToolName('struct.get_document', mapping), 'struct.get_document')
  assert.equal(resolveModelToolName('struct_update_member_2', mapping), 'struct.update_member')
  assert.equal(resolveModelToolName('struct_update_member', mapping), 'struct_update_member')
  assert.equal(resolveModelToolName('nope', mapping), null)
  assert.equal(resolveModelToolName('', mapping), null)
})

test('发给模型的 function 名全部合法：参数不变，描述附 canonical 真实名', async () => {
  const { chat, requests } = scriptedChat([textReply('好')])
  const tools = fakeTools({
    entries: [
      { name: 'struct.get_document', impact: 'read', description: '读文档' },
      { name: 'cad.tool.line', impact: 'reversible', description: '' },
      { name: 'already_ok-1', impact: 'read', description: '本来就是合法名' },
    ],
  })
  const agent = createAgent({ chat, tools })
  await agent.run('看看', { onEvent: () => {} })

  const schemas = requests[0].tools
  assert.deepEqual(
    schemas.map((schema) => schema.function.name),
    ['struct_get_document', 'cad_tool_line', 'already_ok-1'],
  )
  for (const schema of schemas) {
    assert.match(schema.function.name, MODEL_TOOL_NAME_PATTERN)
    assert.ok(schema.function.name.length <= MODEL_TOOL_NAME_MAX)
  }
  assert.deepEqual(schemas[0].function.parameters, { type: 'object', properties: {} })
  assert.match(schemas[0].function.description, /canonical: struct\.get_document/)
  assert.equal(schemas[2].function.description, '本来就是合法名')
})

test('超长真实名发给模型时截断到 64 位并带 hash', async () => {
  const long = `struct.${'x'.repeat(70)}`
  const { chat, requests } = scriptedChat([textReply('好')])
  const tools = fakeTools({ entries: [{ name: long, impact: 'read' }] })
  const agent = createAgent({ chat, tools })
  await agent.run('看看', { onEvent: () => {} })

  const [schema] = requests[0].tools
  assert.equal(schema.function.name.length, MODEL_TOOL_NAME_MAX)
  assert.match(schema.function.name, MODEL_TOOL_NAME_PATTERN)
  assert.match(schema.function.description, /canonical: struct\.x{20}/)
})

test('模型返回 sanitized 名：调用 / 事件 / 工具结果配对都用真实名', async () => {
  const tools = fakeTools({ entries: READ_ONLY })
  const { chat } = scriptedChat([
    callReply(call('c1', 'struct_query_result', { caseName: '恒载' })),
    textReply('好了'),
  ])
  const events = []
  const agent = createAgent({ chat, tools })

  const result = await agent.run('查', { onEvent: (event) => events.push(event) })

  assert.equal(result.status, 'done')
  assert.deepEqual(
    tools.calls.map((entry) => entry.name),
    ['struct.query_result'],
  )
  assert.equal(events.find((event) => event.type === 'tool').name, 'struct.query_result')
  const [message] = toolMessages(result.messages)
  assert.equal(message.tool_call_id, 'c1')
  const assistant = result.messages.find(
    (entry) => entry.role === 'assistant' && Array.isArray(entry.tool_calls),
  )
  assert.equal(assistant.tool_calls[0].function.name, 'struct_query_result')
})

test('模型直接返回真实名：仍然调用真实工具（旧对话 / 供应商兼容）', async () => {
  const tools = fakeTools({ entries: READ_ONLY })
  const { chat } = scriptedChat([
    callReply(call('c1', 'struct.query_result', {})),
    textReply('好了'),
  ])
  const agent = createAgent({ chat, tools })

  const result = await agent.run('查', { onEvent: () => {} })
  assert.equal(result.status, 'done')
  assert.deepEqual(
    tools.calls.map((entry) => entry.name),
    ['struct.query_result'],
  )
})

test('未知 / 非法工具名：回可读 tool error、列出可用名、循环不崩', async () => {
  const tools = fakeTools({ entries: READ_ONLY })
  const { chat, requests } = scriptedChat([
    callReply(call('c1', 'struct.nope', {}), call('c2', 'unknown_tool', {})),
    textReply('我改用 struct_query_result。'),
  ])
  const events = []
  const agent = createAgent({ chat, tools })

  const result = await agent.run('查', { onEvent: (event) => events.push(event) })

  assert.equal(result.status, 'done')
  assert.equal(tools.calls.length, 0, '解析不出真实名时绝不能拿模型名去调工具')
  const messages = toolMessages(requests[1].messages)
  assert.equal(messages.length, 2, '每个 tool_call 都必须有配对的 tool 消息')
  const illegal = JSON.parse(messages[0].content)
  assert.equal(illegal.ok, false)
  assert.match(illegal.error, /不合法/)
  assert.match(illegal.error, /struct_nope/)
  assert.match(illegal.error, /struct_query_result/)
  const unknown = JSON.parse(messages[1].content)
  assert.match(unknown.error, /未知工具/)
  assert.equal(messages[0].tool_call_id, 'c1')
  assert.equal(messages[1].tool_call_id, 'c2')
  assert.equal(events.filter((event) => event.type === 'tool').length, 2)
  assert.equal(events.filter((event) => event.type === 'tool')[0].ok, false)
})

test('变更工具经 sanitized 名：自动应用，工具与事件都用真实名', async () => {
  const tools = fakeTools({ entries: CHANGE })
  const { chat } = scriptedChat([
    callReply(call('c1', 'struct_update_member', { memberId: 2, material: 'C40' })),
    textReply('改好了。'),
  ])
  const events = []
  const agent = createAgent({ chat, tools })

  const result = await agent.run('改材料', { onEvent: (event) => events.push(event) })
  assert.equal(result.status, 'done')
  assert.deepEqual(tools.calls, [
    {
      name: 'struct.update_member',
      args: { memberId: 2, material: 'C40' },
      options: { confirmed: true },
    },
  ])
  assert.equal(events.find((event) => event.type === 'tool').name, 'struct.update_member')
})

test('不可撤销经 sanitized 名：仍然被拒绝（名字映射不能绕开安全边界）', async () => {
  const tools = fakeTools({ entries: IRREVERSIBLE })
  const { chat } = scriptedChat([
    callReply(call('c1', 'struct_export_doc', { path: '/tmp/a.json' })),
    textReply('导出被拒绝了。'),
  ])
  const agent = createAgent({ chat, tools })

  const result = await agent.run('导出', { onEvent: () => {} })
  assert.equal(result.status, 'done')
  assert.equal(tools.calls.length, 0)
})

test('系统提示词列举合法的模型名，并说明 canonical 映射', () => {
  assert.match(DEFAULT_SYSTEM_PROMPT, /struct_query_result/)
  assert.match(DEFAULT_SYSTEM_PROMPT, /struct_query_selection/)
  assert.match(DEFAULT_SYSTEM_PROMPT, /canonical/)
  assert.match(DEFAULT_SYSTEM_PROMPT, /下划线/)
  for (const line of DEFAULT_SYSTEM_PROMPT.split('\n')) {
    if (line.includes('canonical')) continue
    assert.equal(/struct\./.test(line), false, `提示词里仍有带点的模型名：${line}`)
  }
})

/* ────────────────────────── 构造 / 状态守卫 ────────────────────────── */

test('缺少 chat 时直接失败；缺少工具入口不失败（无工具是正常装配状态）', () => {
  assert.throws(() => createAgent({ getTools: () => fakeTools() }), /chat 函数/)
  assert.doesNotThrow(() => createAgent({ chat: async () => textReply('x') }))
  assert.doesNotThrow(() =>
    createAgent({ chat: async () => textReply('x'), tools: fakeTools({ entries: [] }) }),
  )
})

test('一轮结束后可以继续下一轮（自动应用不再有 pending 状态）', async () => {
  const tools = fakeTools({ entries: CHANGE })
  const { chat } = scriptedChat([
    callReply(call('c1', 'struct.update_member', { memberId: 2 })),
    textReply('好'),
    textReply('再来一条也可以'),
  ])
  const agent = createAgent({ chat, tools })

  const first = await agent.run('改构件', { onEvent: () => {} })
  assert.equal(first.status, 'done')
  const second = await agent.run('再来一条', { onEvent: () => {} })
  assert.equal(second.status, 'done')
  assert.equal(tools.calls.length, 1)
})

test('DSH：contextPlacement=tail 保持静态 system 前缀恒定，并在超限时自动收紧压缩重试', async () => {
  let docCount = 1
  let attempts = 0
  const events = []
  const requests = []
  const tools = fakeTools({ entries: READ_ONLY })
  const agent = createAgent({
    tools,
    contextPlacement: 'tail',
    buildSystemPrompt: () => 'STATIC-SYSTEM-PREFIX',
    buildTailContext: () => `【动态上下文】对象 ${docCount}`,
    historyBudget: { maxChars: 60000, minRecentTurns: 2 },
    chat: async (req) => {
      requests.push(req)
      attempts += 1
      if (attempts === 1) {
        throw new Error('400 context_length_exceeded: maximum context length exceeded')
      }
      docCount = 2
      return {
        message: { role: 'assistant', content: '压缩恢复后已完成' },
        finishReason: 'stop',
        usage: { promptTokens: 420, completionTokens: 20, cacheHitTokens: 360, cacheMissTokens: 60 },
      }
    },
  })

  const longHistory = [
    { role: 'user', content: `第一轮 ${'x'.repeat(8000)}` },
    { role: 'assistant', content: `第一轮回复 ${'y'.repeat(8000)}` },
    { role: 'user', content: `第二轮 ${'z'.repeat(8000)}` },
    { role: 'assistant', content: '第二轮回复' },
  ]
  const res = await agent.run('当前请求', {
    history: longHistory,
    onEvent: (event) => events.push(event),
  })
  assert.equal(res.status, 'done')
  assert.equal(res.text, '压缩恢复后已完成')
  assert.equal(attempts, 2, '超限后自动压缩并重试 1 次成功')
  assert.deepEqual(res.usage, {
    promptTokens: 420,
    completionTokens: 20,
    cacheHitTokens: 360,
    cacheMissTokens: 60,
  })
  assert.ok(events.some((e) => e.type === 'context_overflow_recovery' && e.attempt === 1))
  assert.equal(requests[0].messages[0].content, 'STATIC-SYSTEM-PREFIX')
  assert.equal(requests[1].messages[0].content, 'STATIC-SYSTEM-PREFIX')
  assert.equal(
    requests[1].messages.find((m) => m.role === 'user' && String(m.content).includes('【动态上下文】'))?.content,
    '【动态上下文】对象 1',
  )
  assert.equal(requests[1].messages.at(-1).content, '当前请求', '真实用户消息仍位于最后一条 user')
})
