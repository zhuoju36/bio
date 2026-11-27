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

test('合法写调用：生成提案（影响文案来自 preview），应用后才真正调工具', async () => {
  const tools = fakeTools({
    preview: async () => ({
      target: '整个模型',
      changes: [
        { field: 'px', to: '0' },
        { field: 'py', to: '0' },
        { field: 'pz', to: '1' },
      ],
      impact: '将平移 2 个构件（Δt = (0, 0, 1) m）；一条命令 = 一步撤销',
    }),
  })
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

  const paused = await agent.run('整个模型向上移动 1m', { onEvent: (event) => events.push(event) })
  assert.equal(paused.status, 'proposal')
  assert.equal(tools.calls.length, 0, '提案阶段不执行工具')
  const proposal = events.find((event) => event.type === 'proposal')?.proposal
  assert.ok(proposal)
  assert.equal(proposal.impactText, '将平移 2 个构件（Δt = (0, 0, 1) m）；一条命令 = 一步撤销')
  assert.deepEqual(proposal.changes.map((change) => change.field), ['px', 'py', 'pz'])

  const applied = await agent.apply()
  assert.equal(applied.status, 'done')
  assert.equal(tools.calls.length, 1)
  assert.equal(tools.calls[0].name, 'struct.translate_members')
  assert.deepEqual(tools.calls[0].args, { dx: 0, dy: 0, dz: 1 })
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
