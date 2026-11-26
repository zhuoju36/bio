/**
 * 工具调用循环的测试（两阶段：提案 → 用户确认 → 执行）。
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

/** 一个工具调用（OpenAI 形状）。 */
const call = (id, name, args) => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
})

/** 参数不是合法 JSON 的调用（模拟模型手滑）。 */
const rawCall = (id, name, raw) => ({ id, type: 'function', function: { name, arguments: raw } })

const textReply = (text) => ({ message: { role: 'assistant', content: text } })
const callReply = (...calls) => ({
  message: { role: 'assistant', content: null, tool_calls: calls },
})

/** 按脚本依次回复的假模型；记录收到的每个请求。 */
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

/**
 * 假工具入口。
 *
 * `list()` 返回带 `impact` 的描述符（与 bio-core 的 `ToolDescriptor` 一致），
 * `functions()` 返回 OpenAI 投影（没有 impact，服务真实模型用）。
 */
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
    ...(options.preview === undefined ? {} : { preview: options.preview }),
  }
}

/** 收集事件类型。 */
const typesOf = (events) => events.map((event) => event.type)

const toolMessages = (messages) => messages.filter((message) => message.role === 'tool')

const READ_ONLY = [{ name: 'struct.query_result', impact: 'read' }]
const CHANGE = [{ name: 'struct.update_member', impact: 'reversible' }]
const IRREVERSIBLE = [{ name: 'struct.export_doc', impact: 'irreversible' }]

/* ────────────────────────── 影响面分类 ────────────────────────── */

test('classifyImpact：工具声明优先；没有声明时按名字兜底（只读/不可撤销/其余变更）', () => {
  assert.deepEqual(classifyImpact('struct.query_result', []), { impact: 'read', source: 'name' })
  assert.deepEqual(classifyImpact('struct.run', []), { impact: 'read', source: 'name' })
  assert.deepEqual(classifyImpact('struct.run_staged', []), { impact: 'read', source: 'name' })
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
  // 工具自己声明的 impact 覆盖名字猜测
  assert.deepEqual(classifyImpact('struct.mystery', [{ name: 'struct.mystery', impact: 'read' }]), {
    impact: 'read',
    source: 'declared',
  })
})

/* ────────────────────────── 只读工具直接执行 ────────────────────────── */

test('只读工具：直接执行；事件序列 step → tool(ok, 只读) → assistant', async () => {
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
  assert.deepEqual(typesOf(events), ['step', 'tool', 'step', 'assistant'])
  assert.equal(events[1].readOnly, true)
  assert.equal(events[1].ok, true)
  assert.equal(events[1].name, 'struct.query_result')
  // 去掉中间的 step，就是任务书要求的 step → tool → assistant
  assert.deepEqual(typesOf(events).filter((type) => type !== 'step'), ['tool', 'assistant'])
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
  const events = []
  const agent = createAgent({ chat, tools })

  const result = await agent.run('查结果', { onEvent: (event) => events.push(event) })

  assert.equal(result.status, 'done')
  assert.equal(events[1].ok, false)
  const [message] = toolMessages(requests[1].messages)
  assert.deepEqual(JSON.parse(message.content), {
    ok: false,
    error: '结果已过期',
    issues: ['result: stale'],
  })
})

/* ────────────────────────── 变更工具：提案 → 应用 ────────────────────────── */

test('变更工具：先产生 proposal 事件并暂停，提案阶段一次都不调 tools.call', async () => {
  const previews = []
  const tools = fakeTools({
    entries: CHANGE,
    preview: async (name, args) => {
      previews.push({ name, args })
      return {
        changes: [{ target: '柱 #2', field: '材料', from: 'C30', to: 'C40' }],
        impact: 'inputHash 变化 · 现有结果将标记过期',
        warning: '材料强度提高但 E 也变化，内力可能重分布。',
      }
    },
  })
  const { chat, requests } = scriptedChat([
    callReply(call('c1', 'struct.update_member', { memberId: 2, material: 'C40' })),
    textReply('等你确认。'),
  ])
  const events = []
  const agent = createAgent({ chat, tools })

  const first = await agent.run('把 2 号柱材料改成 C40', {
    onEvent: (event) => events.push(event),
  })

  assert.equal(first.status, 'proposal')
  assert.equal(first.proposal.name, 'struct.update_member')
  assert.deepEqual(first.proposal.changes, [
    { target: '柱 #2', field: '材料', from: 'C30', to: 'C40' },
  ])
  assert.match(first.proposal.impactText, /inputHash 变化/)
  assert.equal(first.proposal.warning, '材料强度提高但 E 也变化，内力可能重分布。')
  assert.equal(first.proposal.irreversible, false)
  assert.deepEqual(previews, [
    { name: 'struct.update_member', args: { memberId: 2, material: 'C40' } },
  ])
  assert.equal(tools.calls.length, 0, '提案阶段绝不能调用工具')
  assert.equal(requests.length, 1, '用户决定前不再请求模型')
  assert.deepEqual(typesOf(events), ['step', 'proposal'])
  assert.equal(agent.pendingProposal.name, 'struct.update_member')

  const second = await agent.apply()
  assert.equal(second.status, 'done')
  assert.deepEqual(tools.calls, [
    // 提案卡被应用 = 用户确认：reversible 必须带 confirmed 给服务端网关。
    { name: 'struct.update_member', args: { memberId: 2, material: 'C40' }, options: { confirmed: true } },
  ])
  assert.deepEqual(typesOf(events), ['step', 'proposal', 'tool', 'step', 'assistant'])
  assert.equal(agent.pendingProposal, null)

  // 工具调用与结果必须配对写回历史，否则下一轮供应商判非法
  const assistant = second.messages.find((message) => message.role === 'assistant')
  assert.deepEqual(assistant.tool_calls, [
    call('c1', 'struct.update_member', { memberId: 2, material: 'C40' }),
  ])
  const [message] = toolMessages(second.messages)
  assert.equal(message.tool_call_id, 'c1')
  assert.deepEqual(JSON.parse(message.content), { ok: true, result: { changed: true } })
})

test('变更工具：取消不调用工具，并把 cancelled 回给模型', async () => {
  const tools = fakeTools({ entries: CHANGE })
  const { chat } = scriptedChat([
    callReply(call('c1', 'struct.update_member', { memberId: 2, material: 'C40' })),
    textReply('好的，不改了。'),
  ])
  const events = []
  const agent = createAgent({ chat, tools })

  const first = await agent.run('改材料', { onEvent: (event) => events.push(event) })
  assert.equal(first.status, 'proposal')

  const second = await agent.cancel()
  assert.equal(second.status, 'done')
  assert.equal(second.text, '好的，不改了。')
  assert.equal(tools.calls.length, 0, '取消后仍然不能调用工具')
  assert.equal(agent.pendingProposal, null)

  const [message] = toolMessages(second.messages)
  assert.deepEqual(JSON.parse(message.content), {
    ok: false,
    error: '用户取消了这次变更（没有修改模型）',
    cancelled: true,
  })
  assert.deepEqual(typesOf(events), ['step', 'proposal', 'tool', 'step', 'assistant'])
  assert.equal(events[2].cancelled, true)
})

test('变更工具：preview 抛错也不影响提案（少几行预览，不是崩溃）', async () => {
  const tools = fakeTools({
    entries: CHANGE,
    preview: async () => {
      throw new Error('preview 坏了')
    },
  })
  const { chat } = scriptedChat([
    callReply(call('c1', 'struct.update_member', { memberId: 2 })),
    textReply('等你确认。'),
  ])
  const agent = createAgent({ chat, tools })

  const result = await agent.run('改构件', { onEvent: () => {} })
  assert.equal(result.status, 'proposal')
  assert.deepEqual(result.proposal.changes, [])
  assert.equal(result.proposal.target, '构件 #2')
})

test('变更工具：参数不是合法 JSON 时不产生提案、不调用工具', async () => {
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

test('一次回复里多个调用：只读的先执行，遇到变更就暂停并保留后面的调用', async () => {
  const tools = fakeTools({
    entries: [
      { name: 'struct.query_selection', impact: 'read' },
      { name: 'struct.update_member', impact: 'reversible' },
    ],
  })
  const { chat } = scriptedChat([
    callReply(
      call('c1', 'struct.query_selection', {}),
      call('c2', 'struct.update_member', { memberId: 2, material: 'C40' }),
    ),
    textReply('已应用。'),
  ])
  const events = []
  const agent = createAgent({ chat, tools })

  const first = await agent.run('把选中的柱材料改成 C40', {
    onEvent: (event) => events.push(event),
  })
  assert.equal(first.status, 'proposal')
  assert.deepEqual(
    tools.calls.map((entry) => entry.name),
    ['struct.query_selection'],
    '只读的已执行，变更的要等确认',
  )
  assert.deepEqual(typesOf(events), ['step', 'tool', 'proposal'])

  const second = await agent.apply()
  assert.equal(second.status, 'done')
  assert.deepEqual(
    tools.calls.map((entry) => entry.name),
    ['struct.query_selection', 'struct.update_member'],
  )
})

/* ────────────────────────── 不可撤销：二次确认 ────────────────────────── */

/** 一个"导出/写盘"型工具：没 confirmed 就要求确认，且不执行。 */
function confirmationTools(handlerExtra) {
  return fakeTools({
    entries: IRREVERSIBLE,
    handler: (name, args, options) => {
      if (options?.confirmed !== true) {
        return {
          ok: false,
          error: '这个操作不可恢复，需要用户确认后才能执行',
          requiresConfirmation: true,
          impact: 'irreversible',
        }
      }
      return {
        ok: true,
        value: { bytes: 12 },
        content: [{ type: 'text', text: '已写出 12 字节' }],
        ...(handlerExtra === undefined ? {} : handlerExtra),
      }
    },
  })
}

test('不可撤销：应用之后再问一次；确认后带 confirmed 重试，模型看到成功', async () => {
  const tools = confirmationTools()
  const asked = []
  const { chat } = scriptedChat([
    callReply(call('c1', 'struct.export_doc', { path: '/tmp/a.json' })),
    textReply('已导出。'),
  ])
  const events = []
  const agent = createAgent({
    chat,
    tools,
    onConfirm: async (request) => {
      asked.push(request)
      return true
    },
  })

  const first = await agent.run('导出', { onEvent: (event) => events.push(event) })
  assert.equal(first.status, 'proposal')
  assert.equal(first.proposal.irreversible, true)
  assert.equal(tools.calls.length, 0)

  const second = await agent.apply()
  assert.equal(second.status, 'done')
  assert.equal(asked.length, 1)
  assert.equal(asked[0].name, 'struct.export_doc')
  assert.equal(asked[0].impact, 'irreversible')
  assert.deepEqual(asked[0].arguments, { path: '/tmp/a.json' })
  // 第一次不带 confirmed（问用户），第二次带
  assert.deepEqual(
    tools.calls.map((entry) => entry.options),
    [undefined, { confirmed: true }],
  )
  assert.deepEqual(typesOf(events), [
    'step',
    'proposal',
    'confirm',
    'tool',
    'step',
    'assistant',
  ])
})

test('不可撤销：用户拒绝二次确认时不再重试，把取消回给模型', async () => {
  const tools = confirmationTools()
  const { chat, requests } = scriptedChat([
    callReply(call('c1', 'struct.export_doc', { path: '/tmp/a.json' })),
    textReply('好的，不导出。'),
  ])
  const agent = createAgent({ chat, tools, onConfirm: async () => false })

  await agent.run('导出', { onEvent: () => {} })
  const result = await agent.apply()
  assert.equal(result.status, 'done')
  assert.equal(tools.calls.length, 1, '拒绝后不能再带 confirmed 重试')
  const [message] = toolMessages(requests[1].messages)
  const payload = JSON.parse(message.content)
  assert.equal(payload.ok, false)
  assert.equal(payload.cancelled, true)
  assert.match(payload.error, /用户取消/)
})

test('不可撤销：没有确认回调时把 requiresConfirmation 原样交给模型', async () => {
  const tools = confirmationTools()
  const { chat, requests } = scriptedChat([
    callReply(call('c1', 'struct.export_doc', { path: '/tmp/a.json' })),
    textReply('这次导出需要你手动确认。'),
  ])
  const agent = createAgent({ chat, tools })

  await agent.run('导出', { onEvent: () => {} })
  const result = await agent.apply()
  assert.equal(result.status, 'done')
  assert.equal(tools.calls.length, 1)
  const [message] = toolMessages(requests[1].messages)
  assert.equal(JSON.parse(message.content).requiresConfirmation, true)
})

test('不可撤销：确认界面自己抛错时按"没确认"处理，绝不擅自执行', async () => {
  const tools = confirmationTools()
  const { chat } = scriptedChat([
    callReply(call('c1', 'struct.export_doc', { path: '/tmp/a.json' })),
    textReply('确认界面坏了，这次不导出。'),
  ])
  const agent = createAgent({
    chat,
    tools,
    onConfirm: async () => {
      throw new Error('确认框渲染失败')
    },
  })

  await agent.run('导出', { onEvent: () => {} })
  const result = await agent.apply()
  assert.equal(result.status, 'done')
  assert.equal(tools.calls.length, 1, '不能带 confirmed 重试')
})

/* ────────────────────────── 无工具 ────────────────────────── */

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

/* ────────────────────────── 上限 / 历史 / 提示词 ────────────────────────── */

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
        // 模型侧只能看到合法名：点号 → 下划线；描述末尾保留 canonical 真实名。
        name: 'struct_query_result',
        description: '查结果状态\n（canonical: struct.query_result）',
        parameters: { type: 'object', properties: { caseName: { type: 'string' } } },
      },
    },
  ])
})

/* ────────────────────── 模型侧工具名：规范化 / 映射 / 调用链 ────────────────────── */

test('toModelToolName：点号/空格/非法字符换下划线，合法名原样，空名有兜底', () => {
  assert.equal(toModelToolName('struct.get_document'), 'struct_get_document')
  assert.equal(toModelToolName('cad.tool.line'), 'cad_tool_line')
  assert.equal(toModelToolName('a b'), 'a_b')
  // 逐个替换而不是把连续非法串压成一个 `_`：不同的真实名尽量保持可区分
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
  assert.notEqual(first, second, '前缀相同、尾部不同时不能截成同一个名字')
  assert.equal(toModelToolName(`${prefix}A`), first, '同一输入必须稳定')
  const exact = 'y'.repeat(MODEL_TOOL_NAME_MAX)
  assert.equal(toModelToolName(exact), exact, '恰好 64 位不应截断')
})

test('toModelToolName：撞名追加 _2/_3，且不修改传入的 used（同一会话由调用方定序）', () => {
  const used = new Set(['struct_update_member'])
  const first = toModelToolName('struct.update_member', used)
  assert.equal(first, 'struct_update_member_2')
  assert.deepEqual([...used], ['struct_update_member'], '纯函数不能偷偷改 used')
  used.add(first)
  assert.equal(toModelToolName('struct.update_member', used), 'struct_update_member_3')
})

test('buildToolNameMap：合法真实名先原样占位；反解优先真实名、也认 sanitized 名', () => {
  const mapping = buildToolNameMap([
    'struct.update_member',
    'struct_update_member', // 合法真实名：不应因为上面的规范化结果撞名而改名
    'struct.get_document',
    'struct.get_document', // 重复真实名去重
    '',
  ])
  assert.equal(mapping.byModel.get('struct_update_member'), 'struct_update_member')
  assert.equal(mapping.byModel.get('struct_update_member_2'), 'struct.update_member')
  assert.equal(mapping.byModel.get('struct_get_document'), 'struct.get_document')
  assert.equal(mapping.byModel.size, 3)
  assert.equal(mapping.modelNameByReal.get('struct.get_document'), 'struct_get_document')

  assert.equal(resolveModelToolName('struct_get_document', mapping), 'struct.get_document')
  // 兼容：有些供应商 / 旧对话直接回带点的真实名
  assert.equal(resolveModelToolName('struct.get_document', mapping), 'struct.get_document')
  assert.equal(resolveModelToolName('struct_update_member_2', mapping), 'struct.update_member')
  // 合法真实名与它自己的模型名一致，不会指向另一个工具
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
  // 合法名不附加 canonical，描述保持原样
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
  // 助手消息原样保留模型给的名字——tool_call_id 才是配对键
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

test('变更工具经 sanitized 名：提案 / preview / apply / evidence 全用真实名', async () => {
  const previews = []
  const tools = fakeTools({
    entries: CHANGE,
    preview: async (name, args) => {
      previews.push({ name, args })
      return { changes: [{ target: '构件 #2', field: '材料', from: 'C30', to: 'C40' }] }
    },
  })
  const { chat } = scriptedChat([
    callReply(call('c1', 'struct_update_member', { memberId: 2, material: 'C40' })),
    textReply('等你确认。'),
  ])
  const events = []
  const agent = createAgent({ chat, tools })

  const first = await agent.run('改材料', { onEvent: (event) => events.push(event) })
  assert.equal(first.status, 'proposal')
  assert.equal(first.proposal.name, 'struct.update_member')
  assert.equal(first.proposal.evidence.tool, 'struct.update_member')
  assert.deepEqual(previews, [
    { name: 'struct.update_member', args: { memberId: 2, material: 'C40' } },
  ])
  const proposalEvent = events.find((event) => event.type === 'proposal')
  assert.equal(proposalEvent.proposal.name, 'struct.update_member')
  assert.equal(tools.calls.length, 0, '提案阶段一次都不能调工具')

  const second = await agent.apply()
  assert.equal(second.status, 'done')
  assert.deepEqual(tools.calls, [
    {
      name: 'struct.update_member',
      args: { memberId: 2, material: 'C40' },
      options: { confirmed: true },
    },
  ])
  assert.equal(events.find((event) => event.type === 'tool').name, 'struct.update_member')
})

test('不可撤销经 sanitized 名：二次确认请求用真实名', async () => {
  const tools = confirmationTools()
  const asked = []
  const { chat } = scriptedChat([
    callReply(call('c1', 'struct_export_doc', { path: '/tmp/a.json' })),
    textReply('已导出。'),
  ])
  const agent = createAgent({
    chat,
    tools,
    onConfirm: async (request) => {
      asked.push(request)
      return true
    },
  })

  await agent.run('导出', { onEvent: () => {} })
  const result = await agent.apply()
  assert.equal(result.status, 'done')
  assert.equal(asked.length, 1)
  assert.equal(asked[0].name, 'struct.export_doc')
  assert.deepEqual(
    tools.calls.map((entry) => entry.name),
    ['struct.export_doc', 'struct.export_doc'],
  )
})

test('系统提示词列举合法的模型名，并说明 canonical 映射', () => {
  assert.match(DEFAULT_SYSTEM_PROMPT, /struct_query_result/)
  assert.match(DEFAULT_SYSTEM_PROMPT, /struct_query_selection/)
  assert.match(DEFAULT_SYSTEM_PROMPT, /canonical/)
  assert.match(DEFAULT_SYSTEM_PROMPT, /下划线/)
  // 示例不再用点号模型名（唯一允许出现点号的是解释映射的那一行）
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

test('还有提案未决时不允许发下一条（否则会话会串）；取消后恢复', async () => {
  const tools = fakeTools({ entries: CHANGE })
  const { chat } = scriptedChat([
    callReply(call('c1', 'struct.update_member', { memberId: 2 })),
    textReply('好'),
  ])
  const agent = createAgent({ chat, tools })

  await agent.run('改构件', { onEvent: () => {} })
  await assert.rejects(() => agent.run('再来一条', { onEvent: () => {} }), /待确认/)
  await agent.cancel()
  const third = await agent.run('再来一条', { onEvent: () => {} })
  assert.equal(third.status, 'done')
})
