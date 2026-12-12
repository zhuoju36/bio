/**
 * 工具调用循环的**写工具参数校验**（P7.5）。
 *
 * 根因回归：模型对"整个模型向上移动 1 m"发出 `{}` 的空参数写调用，客户端仍然
 * 生成确认卡，卡上"没有参数、影响却写 inputHash 变化"。这里钉住：
 *
 *  - 必填参数缺失 / 空对象 / 坏类型 → **不生成提案卡**，工具一次都不调用；
 *  - 可操作错误回给模型（tool 消息）与用户（tool 事件）；
 *  - 参数合法时仍走提案 → 应用，影响文案来自工具 preview。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createAgent, validateToolArguments } from '../agent.js'

const WRITE_DECL = {
  name: 'struct.translate_members',
  impact: 'reversible',
  parameters: {
    ids: { type: 'array', items: { type: 'number', integer: true }, description: '构件 id；省略 = 全模型' },
    dx: { type: 'number', required: true, description: 'X 向平移（米）' },
    dy: { type: 'number', required: true },
    dz: { type: 'number', required: true },
  },
}

const READ_DECL = {
  name: 'struct.list_joints',
  impact: 'read',
  parameters: { limit: { type: 'number', integer: true } },
}

function fakeTools({ declarations = [WRITE_DECL, READ_DECL], preview } = {}) {
  const calls = []
  return {
    calls,
    list: () => declarations,
    functions: () =>
      declarations.map((entry) => ({
        name: entry.name,
        description: entry.description ?? '',
        parameters: { type: 'object', properties: {} },
      })),
    async call(name, args, options) {
      calls.push({ name, args, options })
      return { ok: true, value: { changed: 1 }, content: [{ type: 'text', text: `${name} 完成` }] }
    },
    ...(preview === undefined ? {} : { preview }),
  }
}

const textReply = (content) => ({ message: { role: 'assistant', content } })
const callReply = (name, args) => ({
  message: {
    role: 'assistant',
    content: null,
    tool_calls: [{ id: 'c1', type: 'function', function: { name, arguments: JSON.stringify(args) } }],
  },
})

test('validateToolArguments：空对象 / 缺必填 / 坏类型 / 空数组都被拦下', () => {
  const empty = validateToolArguments('struct.translate_members', {}, [WRITE_DECL])
  assert.equal(empty.ok, false)
  assert.match(empty.error, /缺少参数：dx/)
  assert.match(empty.error, /不会凭空成功/)

  const missing = validateToolArguments('struct.translate_members', { dx: 0, dy: 0 }, [WRITE_DECL])
  assert.equal(missing.ok, false)
  assert.match(missing.error, /缺少参数：dz/)

  const badNumber = validateToolArguments(
    'struct.translate_members',
    { dx: Number.NaN, dy: 0, dz: 1 },
    [WRITE_DECL],
  )
  assert.equal(badNumber.ok, false)
  assert.match(badNumber.error, /有限数值/)
  assert.match(badNumber.error, /静默转成 0/)

  const badInteger = validateToolArguments(
    'struct.translate_members',
    { ids: [1.5], dx: 0, dy: 0, dz: 1 },
    [WRITE_DECL],
  )
  assert.equal(badInteger.ok, false)
  assert.match(badInteger.error, /整数/)

  const emptyIds = validateToolArguments(
    'struct.translate_members',
    { ids: [], dx: 0, dy: 0, dz: 1 },
    [WRITE_DECL],
  )
  assert.equal(emptyIds.ok, false)
  assert.match(emptyIds.error, /空数组/)

  const valid = validateToolArguments(
    'struct.translate_members',
    { ids: [1, 2], dx: 0, dy: 0, dz: 1 },
    [WRITE_DECL],
  )
  assert.deepEqual(valid, { ok: true })

  // 声明里没有 parameters 时无法判断必填：不挡调用（由服务端给领域错误）。
  assert.deepEqual(
    validateToolArguments('struct.translate_members', {}, [{ name: 'struct.translate_members' }]),
    { ok: true },
  )
})

test('空参写调用：不生成提案卡、不调用工具，可操作错误回给模型与用户', async () => {
  const tools = fakeTools()
  const events = []
  const requests = []
  let step = 0
  const agent = createAgent({
    tools,
    chat: async (request) => {
      requests.push(request)
      step += 1
      return step === 1 ? callReply('struct_translate_members', {}) : textReply('参数不完整，我不会假装已经移动。')
    },
  })

  const result = await agent.run('整个模型向上移动 1m', { onEvent: (event) => events.push(event) })
  assert.equal(result.status, 'done')
  assert.equal(tools.calls.length, 0, '空参写调用一次工具都不能调')
  assert.equal(events.filter((event) => event.type === 'proposal').length, 0, '不得生成提案卡')

  const invalid = events.find((event) => event.type === 'tool' && event.invalidArguments === true)
  assert.ok(invalid, '用户侧要收到一条明确的工具失败提示')
  assert.equal(invalid.ok, false)
  assert.match(invalid.message, /缺少参数：dx/)

  // 错误必须回给模型（tool 消息），否则模型没有机会补参数。
  const toolMessage = (requests[1]?.messages ?? []).find((message) => message.role === 'tool')
  assert.ok(toolMessage)
  const payload = JSON.parse(toolMessage.content)
  assert.equal(payload.ok, false)
  assert.match(payload.error, /缺少参数/)
})

test('合法写调用：自动应用（无提案/无确认），工具带 confirmed=true', async () => {
  const tools = fakeTools()
  const events = []
  let step = 0
  const agent = createAgent({
    tools,
    chat: async () => {
      step += 1
      return step === 1
        ? callReply('struct_translate_members', { dx: 0, dy: 0, dz: 1 })
        : textReply('已应用。')
    },
  })

  const result = await agent.run('整个模型向上移动 1m', { onEvent: (event) => events.push(event) })
  assert.equal(result.status, 'done')
  assert.equal(tools.calls.length, 1, '写工具在第一步就执行（不再等应用）')
  assert.equal(tools.calls[0].name, 'struct.translate_members')
  assert.deepEqual(tools.calls[0].args, { dx: 0, dy: 0, dz: 1 })
  assert.deepEqual(tools.calls[0].options, { confirmed: true }, 'confirmed 由策略层注入，模型不能自己放行')
  assert.equal(events.filter((event) => event.type === 'proposal').length, 0, '不再有提案事件')
  assert.equal(events.filter((event) => event.type === 'confirm').length, 0, '不再有确认事件')
  assert.equal(result.writesApplied, 1)
})

test('安全边界：导出 / run_script / 会话态 / 非文档命名空间一律拒绝，工具一次都不调', async () => {
  const declarations = [
    { name: 'cad.export_3dm', impact: 'reversible' },
    { name: 'cad.run_script', impact: 'reversible' },
    { name: 'cad.select_objects', impact: 'reversible' },
    { name: 'file.write', impact: 'reversible' },
    { name: 'cad.delete_objects', impact: 'irreversible' },
  ]
  const tools = fakeTools({ declarations })
  const events = []
  const requests = []
  let step = 0
  const agent = createAgent({
    tools,
    chat: async (request) => {
      requests.push(request)
      step += 1
      if (step === 1) {
        return {
          message: {
            role: 'assistant',
            content: null,
            tool_calls: ['cad_export_3dm', 'cad_run_script', 'cad_select_objects', 'file_write'].map(
              (name, index) => ({
                id: `c${index}`,
                type: 'function',
                function: { name, arguments: '{}' },
              }),
            ),
          },
        }
      }
      return textReply('这些操作被拒绝了。')
    },
  })

  const result = await agent.run('导出并清空', { onEvent: (event) => events.push(event) })
  assert.equal(result.status, 'done')
  assert.equal(tools.calls.length, 0, '被拒绝的调用不能碰工具')
  assert.equal(events.filter((event) => event.type === 'tool' && event.rejected === true).length, 4)
  const toolMessages = (requests[1]?.messages ?? []).filter((message) => message.role === 'tool')
  assert.equal(toolMessages.length, 4, '每个被拒绝的调用都要回一条配对的 tool 消息')
  for (const message of toolMessages) {
    const payload = JSON.parse(message.content)
    assert.equal(payload.ok, false)
    assert.equal(payload.rejected, true)
    assert.match(payload.error, /已拒绝/)
  }

  // cad.delete_objects 是唯一例外：声明 irreversible，但由文档 store 的 undo
  // 兜底，属于“可 undo 的文档写”，自动应用并带 confirmed。
  let deleteStep = 0
  const deleteTools = fakeTools({ declarations })
  const deleteAgent = createAgent({
    tools: deleteTools,
    chat: async () => {
      deleteStep += 1
      return deleteStep === 1
        ? callReply('cad_delete_objects', { ids: ['cv-1'] })
        : textReply('删掉了。')
    },
  })
  const deleted = await deleteAgent.run('删掉这个圆')
  assert.equal(deleted.status, 'done')
  assert.equal(deleteTools.calls.length, 1)
  assert.equal(deleteTools.calls[0].name, 'cad.delete_objects')
  assert.deepEqual(deleteTools.calls[0].options, { confirmed: true })
  assert.equal(deleteTools.calls[0].args.ids[0], 'cv-1')
})

test('上下文预算：工具结果截断、被省略的历史进系统提示、动态上下文每步刷新', async () => {
  const declarations = [{ name: 'struct.get_document', impact: 'read' }]
  const bigValue = { members: Array.from({ length: 400 }, (_, index) => ({ id: index, name: `M${index}` })) }
  const tools = fakeTools({ declarations })
  tools.call = async (name, args, options) => {
    tools.calls.push({ name, args, options })
    return { ok: true, value: bigValue, content: [{ type: 'text', text: '大结果' }] }
  }
  const requests = []
  const prompts = []
  let step = 0
  const agent = createAgent({
    tools,
    maxSteps: 4,
    buildSystemPrompt: ({ step: current }) => {
      prompts.push(current)
      return `系统提示 v${current}`
    },
    chat: async (request) => {
      requests.push(request)
      step += 1
      if (step === 1) {
        return {
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [
              { id: 'c1', type: 'function', function: { name: 'struct_get_document', arguments: '{}' } },
            ],
          },
        }
      }
      return textReply('读完了。')
    },
  })

  await agent.run('读一下文档')
  assert.deepEqual(prompts.slice(0, 2), [1, 2], '每次模型调用前重建系统提示（动态上下文刷新）')

  const toolMessage = (requests[1]?.messages ?? []).find((message) => message.role === 'tool')
  assert.ok(toolMessage)
  assert.ok(toolMessage.content.length < 8192, '工具结果必须落在预算内')
  const payload = JSON.parse(toolMessage.content)
  assert.equal(payload.truncated, true)
  assert.equal(typeof payload.head, 'string')
  assert.equal(typeof payload.tail, 'string')
  assert.ok(payload.originalChars > 8192)
  assert.ok(!toolMessage.content.includes('M200'), '中间被裁剪的原始大 JSON 不能进历史')
})

test('只读工具不受必填校验影响：空参仍直接执行（结果里另有领域错误）', async () => {
  const tools = fakeTools()
  const events = []
  let step = 0
  const agent = createAgent({
    tools,
    chat: async () => {
      step += 1
      return step === 1 ? callReply('struct_list_joints', {}) : textReply('查完了。')
    },
  })
  const result = await agent.run('列出节点', { onEvent: (event) => events.push(event) })
  assert.equal(result.status, 'done')
  assert.equal(tools.calls.length, 1)
  assert.equal(events.some((event) => event.invalidArguments === true), false)
})

/** 供应商配对校验（OpenAI 兼容）：assistant.tool_calls 的每个 id 都要有 tool 响应。 */
function assertToolCallsPaired(messages) {
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    if (message?.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue
    for (const call of message.tool_calls) {
      const matched = messages
        .slice(index + 1)
        .some((candidate) => candidate?.role === 'tool' && candidate.tool_call_id === call.id)
      assert.ok(matched, `tool_call ${call.id} 缺少配对的 role:'tool' 响应（会被供应商判 400）`)
    }
  }
}

test('P323 停止中途：剩余 tool_calls 补 cancelled 的 role:tool 响应，下一轮不 400', async () => {
  const controller = new AbortController()
  const called = []
  const declarations = [
    { name: 'struct.get_a', impact: 'read' },
    { name: 'struct.get_b', impact: 'read' },
    { name: 'struct.get_c', impact: 'read' },
  ]
  const tools = {
    list: () => declarations,
    functions: () =>
      declarations.map((entry) => ({
        name: entry.name,
        description: '',
        parameters: { type: 'object', properties: {} },
      })),
    async call(name) {
      called.push(name)
      // 第一条只读调用执行期间用户点了停止：在途结果丢弃，剩下两条不得执行。
      if (called.length === 1) controller.abort()
      return { ok: true, value: { name }, content: [{ type: 'text', text: `${name} 完成` }] }
    },
  }
  let step = 0
  const firstAgent = createAgent({
    tools,
    chat: async () => {
      step += 1
      if (step === 1) {
        return {
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [
              { id: 'c1', type: 'function', function: { name: 'struct_get_a', arguments: '{}' } },
              { id: 'c2', type: 'function', function: { name: 'struct_get_b', arguments: '{}' } },
              { id: 'c3', type: 'function', function: { name: 'struct_get_c', arguments: '{}' } },
            ],
          },
        }
      }
      return textReply('停止后不应再发起新的 step')
    },
  })

  const stopped = await firstAgent.run('读三个结构查询', { signal: controller.signal })
  assert.equal(stopped.status, 'stopped')
  assert.deepEqual(called, ['struct.get_a'], '停止后剩余调用不得执行')

  const assistantIndex = stopped.messages.findIndex(
    (message) => message.role === 'assistant' && Array.isArray(message.tool_calls),
  )
  assert.ok(assistantIndex >= 0)
  const toolMessages = stopped.messages.slice(assistantIndex + 1).filter((m) => m.role === 'tool')
  assert.deepEqual(
    toolMessages.map((message) => message.tool_call_id),
    ['c1', 'c2', 'c3'],
    '三条 tool_calls 都必须有配对响应，顺序一致',
  )
  assert.equal(toolMessages.length, 3, '不能只在停止点截断历史')
  for (const message of toolMessages) {
    const payload = JSON.parse(message.content)
    assert.equal(payload.ok, false)
    assert.equal(payload.cancelled, true, '未执行的调用必须明确标成 cancelled，而不是伪造成功')
  }

  // 用这份历史继续对话：配对校验通过（否则真实供应商直接 400）。
  const requests = []
  const secondAgent = createAgent({
    tools,
    chat: async (request) => {
      requests.push(request)
      return textReply('继续处理')
    },
  })
  const next = await secondAgent.run('继续', { history: stopped.messages.slice(1) })
  assert.equal(next.status, 'done')
  assertToolCallsPaired(requests[0].messages)
})

test('停止：只读调用在途时立即返回，不等几何算完', async () => {
  // 回归：几何 op 是秒级的，停止若只在检查点生效，runtime.stop() 会
  // await activeRun，而 activeRun 卡在工具调用里 → 用户按 Esc 后还要干等。
  const controller = new AbortController()
  const events = []
  let started = 0
  const fn = (name) => ({ type: 'function', name, description: '', parameters: { type: 'object', properties: {} } })
  const tools = {
    list: () => [{ name: 'struct.slow_read', impact: 'read', description: '', parameters: {} }],
    functions: () => [fn('struct_slow_read')],
    async call() {
      started += 1
      // 200ms 才返回，模拟一次慢几何查询
      await new Promise((resolve) => setTimeout(resolve, 200))
      return { ok: true, value: { big: 'payload' }, content: [{ type: 'text', text: '完成' }] }
    },
  }
  const agent = createAgent({
    tools,
    chat: async () => ({
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 'c1', type: 'function', function: { name: 'struct_slow_read', arguments: '{}' } },
        ],
      },
    }),
  })
  const startedAt = Date.now()
  const pending = agent.run('读一个大查询', {
    signal: controller.signal,
    onEvent: (event) => events.push(event),
  })
  setTimeout(() => controller.abort(), 20)
  const result = await pending
  const elapsed = Date.now() - startedAt
  assert.equal(result.status, 'stopped')
  assert.equal(started, 1)
  assert.ok(elapsed < 150, `停止应立即返回，实际 ${elapsed}ms（工具要 200ms 才算完）`)
  const cancelled = events.filter((event) => event.type === 'tool' && event.cancelled === true)
  assert.equal(cancelled.length, 1, '在途只读结果必须标记为取消')
  assert.match(cancelled[0].message, /已停止/)
})

test('停止：未开始的写不执行，已发起的写等结果落地', async () => {
  const controller = new AbortController()
  const calls = []
  const fn = (name) => ({ type: 'function', name, description: '', parameters: { type: 'object', properties: {} } })
  const tools = {
    list: () => [{ name: 'struct.write_x', impact: 'reversible', description: '', parameters: {} }],
    functions: () => [fn('struct_write_x')],
    async call(name) {
      calls.push(name)
      return { ok: true, value: { ok: true }, content: [{ type: 'text', text: '已应用' }] }
    },
  }
  // 场景 1：进 turn 之前已中止 → 写不得执行
  controller.abort()
  const agent = createAgent({
    tools,
    chat: async () => ({
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 'c1', type: 'function', function: { name: 'struct_write_x', arguments: '{}' } },
        ],
      },
    }),
  })
  const result = await agent.run('写一次', { signal: controller.signal })
  assert.equal(result.status, 'stopped')
  assert.deepEqual(calls, [], '停止后不得再发起写')
})
