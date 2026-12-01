/**
 * 结构求解只能由用户触发：AI 工具表不暴露、直调被策略层/网关拒绝。
 *
 * 钉住的决策点：
 *  - `struct.run` / `struct.run_staged` 从 AI 工具表（合并层 + agent schema）删除；
 *  - 即使旧对话/脚本直调真实名，策略层仍拒绝并给出**可读原因**（不是“工具不存在”）；
 *  - 拒绝时不执行求解、不写文档；`struct.check` / `query_result` / `capacity`
 *    仍可用（验算/读结果不受影响）；
 *  - 领域提示词与通用提示词都写明“求解只能由用户点击/命令触发、不得伪造结果”；
 *  - 用户/命令行求解不经过这些路径（服务端网关测试见 tool-gateway.test.ts）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createAgent, DEFAULT_SYSTEM_PROMPT } from '../agent.js'
import { classifyToolAccess, rejectionMessage } from '../document-policy.js'
import { createRoleTools } from '../roles.js'
import { STRUCT_DOMAIN_PROMPT, buildStructSystemPrompt } from '../prompts/struct-domain.js'
import { createMergedTools } from '../tools.js'

const SOLVE_TOOLS = ['struct.run', 'struct.run_staged']

const flush = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

/** 只实现 agent 需要的三个方法的假工具表。 */
function fakeTools(entries) {
  const calls = []
  const declarations = entries.map((entry) => ({
    name: entry.name,
    impact: entry.impact,
    parameters: {},
  }))
  return {
    calls,
    list: () => declarations,
    functions: () =>
      entries.map((entry) => ({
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
      function: { name, arguments: '{}' },
    })),
  },
})

test('策略层：求解工具即使声明 read 也拒绝，原因可读；验算/读结果/容量仍只读放行', () => {
  for (const name of SOLVE_TOOLS) {
    for (const impact of ['read', 'reversible', undefined]) {
      const decision = classifyToolAccess(name, impact)
      assert.equal(decision.access, 'reject', `${name}/${impact} 必须被拒绝`)
      assert.match(decision.reason, /求解必须由用户点击\/命令触发/)
      assert.match(decision.reason, /AI 只做求解前建模与求解后数据处理/)
      assert.match(decision.reason, /不得伪造求解结果/)
      assert.match(rejectionMessage(decision.reason), /已拒绝这次调用/)
      assert.match(rejectionMessage(decision.reason), /没有修改文档/)
    }
  }

  // 不能把“拦求解”扩大成“拦结果读取/验算”。
  for (const name of ['struct.check', 'struct.query_result', 'struct.capacity']) {
    assert.deepEqual(classifyToolAccess(name, 'read'), { access: 'read' }, name)
  }
})

test('合并工具表：服务端清单里的求解工具被删除；直调返回可读原因且不发调用请求', async () => {
  const httpCalls = []
  const serverTools = [
    { name: 'struct.query_result', title: 'struct.query_result', description: '查结果', parameters: {}, impact: 'read', owner: 'struct', source: 'server' },
    { name: 'struct.run', title: 'struct.run', description: '求解', parameters: {}, impact: 'read', owner: 'struct', source: 'server' },
    { name: 'struct.run_staged', title: 'struct.run_staged', description: '阶段求解', parameters: {}, impact: 'read', owner: 'struct', source: 'server' },
  ]
  const tools = createMergedTools({
    fetch: async (url, init = {}) => {
      if (url === '/api/tools') {
        return { ok: true, status: 200, json: async () => ({ ok: true, tools: serverTools }) }
      }
      httpCalls.push({ url, body: init.body })
      return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) }
    },
  })
  await flush()

  assert.deepEqual(tools.list().map((entry) => entry.name), ['struct.query_result'])
  assert.deepEqual(tools.functions().map((entry) => entry.name), ['struct.query_result'])
  assert.equal(tools.status().total, 1)

  for (const name of SOLVE_TOOLS) {
    const outcome = await tools.call(name, {})
    assert.equal(outcome.ok, false, `${name} 不得执行`)
    if (!outcome.ok) {
      assert.match(outcome.error, /求解必须由用户点击\/命令触发/)
      assert.match(outcome.error, /AI 只做求解前建模与求解后数据处理/)
      assert.match(outcome.error, /本次没有执行求解/)
    }
  }
  assert.deepEqual(httpCalls, [], '被拒绝的求解不能发 /api/tools/call')
})

test('agent：求解工具不在 function schema；旧对话直调真实名被策略层拒绝且不执行', async () => {
  const tools = fakeTools([
    { name: 'struct.query_result', impact: 'read' },
    { name: 'struct.run', impact: 'read' },
    { name: 'struct.run_staged', impact: 'read' },
    { name: 'cad.create_line', impact: 'reversible' },
  ])
  const requests = []
  const events = []
  let step = 0
  const agent = createAgent({
    tools,
    chat: async (request) => {
      requests.push(request)
      step += 1
      if (step === 1) return callReply('struct_run', 'struct_run_staged')
      return textReply('求解必须由用户触发，我不会自己跑。')
    },
  })

  const result = await agent.run('算一下', { onEvent: (event) => events.push(event) })
  assert.equal(result.status, 'done')

  const schemaNames = (requests[0].tools ?? []).map((tool) => tool.function.name)
  assert.equal(schemaNames.includes('struct_run'), false, 'AI 工具表不得包含 struct.run')
  assert.equal(schemaNames.includes('struct_run_staged'), false, 'AI 工具表不得包含 struct.run_staged')
  assert.ok(schemaNames.includes('struct_query_result'), '读结果仍在表里')
  assert.ok(schemaNames.includes('cad_create_line'), '正常写工具仍在表里')

  assert.deepEqual(tools.calls, [], '直调求解一次都不能执行')
  assert.equal(result.writesApplied, 0)

  const rejected = events.filter((event) => event.type === 'tool' && event.rejected === true)
  assert.equal(rejected.length, 2)
  for (const event of rejected) {
    assert.match(event.message, /求解必须由用户点击\/命令触发/)
    assert.match(event.message, /AI 只做求解前建模与求解后数据处理/)
  }
  // 回给模型的是可读拒绝原因，不是“工具不存在”。
  const toolMessages = result.messages.filter((message) => message.role === 'tool')
  assert.equal(toolMessages.length, 2)
  for (const message of toolMessages) {
    assert.match(String(message.content), /求解必须由用户点击/)
    assert.doesNotMatch(String(message.content), /工具不存在/)
  }
})

test('角色工具视图：planner/reviewer 的只读清单里没有求解、导出与会话态工具', async () => {
  const raw = fakeTools([
    { name: 'struct.query_result', impact: 'read' },
    { name: 'struct.run', impact: 'read' },
    // 声明 read，但导出会带走整份文档：只读角色也不许调。
    { name: 'cad.export_dxf', impact: 'read' },
    { name: 'cad.mesh_measure', impact: 'read' },
  ])
  const planner = createRoleTools('planner', raw)
  assert.deepEqual(planner.list().map((entry) => entry.name), ['struct.query_result'])
  assert.deepEqual(planner.functions().map((entry) => entry.name), ['struct.query_result'])

  for (const name of ['struct.run', 'cad.export_dxf', 'cad.mesh_measure']) {
    const outcome = await planner.call(name, {})
    assert.equal(outcome.ok, false, `${name} 不得执行`)
    assert.match(outcome.error, /只能调用只读工具/)
  }
  assert.deepEqual(raw.calls, [])
})

test('提示词：领域段与通用段都写明求解只能由用户触发、不得伪造', () => {
  assert.match(STRUCT_DOMAIN_PROMPT, /不得调用求解工具/)
  assert.match(STRUCT_DOMAIN_PROMPT, /求解必须由用户点击\/命令触发/)
  assert.match(STRUCT_DOMAIN_PROMPT, /不得伪造求解结果/)
  assert.match(STRUCT_DOMAIN_PROMPT, /用户点击“求解”/)
  assert.match(DEFAULT_SYSTEM_PROMPT, /求解只能由用户点击\/命令触发/)
  assert.match(DEFAULT_SYSTEM_PROMPT, /不得伪造求解结果/)

  const system = buildStructSystemPrompt({ basePrompt: DEFAULT_SYSTEM_PROMPT, dynamicContext: '当前文档：门式刚架' })
  assert.match(system, /用户点击“求解”/)
  assert.match(system, /struct\.query_result/)
})
