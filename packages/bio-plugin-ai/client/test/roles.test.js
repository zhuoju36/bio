/**
 * 角色边界测试：只读工具过滤、reviewer verdict 解析、工具目录。
 *
 * "reviewer 不得审自己的实现"在执行器里保证；这里钉住的是它**没有写工具**，
 * 以及 verdict 必须是结构化 JSON——散文不能当 pass。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ROLE_PROMPTS,
  buildPlanReviewUserMessage,
  buildPlanRevisionUserMessage,
  buildPlanUserMessage,
  buildResultReviewUserMessage,
  buildTaskUserMessage,
  createRoleTools,
  parseReviewVerdict,
  toolCatalog,
} from '../roles.js'

const TOOLS = [
  { name: 'struct.get_document', impact: 'read', description: '读文档' },
  { name: 'struct.query_result', impact: 'read', description: '查结果' },
  { name: 'struct.update_member', impact: 'reversible', description: '改构件' },
  { name: 'struct.save', impact: 'irreversible', description: '保存' },
]

function fakeTools() {
  const calls = []
  return {
    calls,
    list: () => TOOLS,
    functions: () => TOOLS.map((tool) => ({ name: tool.name, description: tool.description, parameters: {} })),
    call: async (name, args) => {
      calls.push({ name, args })
      return { ok: true, value: { name } }
    },
  }
}

test('角色工具：planner / reviewer 只拿到 read，调用写工具被拒绝且不进工具桥', async () => {
  for (const role of ['planner', 'reviewer']) {
    const base = fakeTools()
    const tools = createRoleTools(role, base)
    assert.deepEqual(
      tools.functions().map((fn) => fn.name),
      ['struct.get_document', 'struct.query_result'],
      `${role} 的函数表不能出现写工具`,
    )
    assert.deepEqual(
      tools.list().map((tool) => tool.name),
      ['struct.get_document', 'struct.query_result'],
    )
    const denied = await tools.call('struct.update_member', { id: 1 })
    assert.equal(denied.ok, false)
    assert.match(denied.error, /只读工具/)
    assert.equal(base.calls.length, 0, '被拒绝的调用不能落到真实工具桥')
    const allowed = await tools.call('struct.get_document', {})
    assert.equal(allowed.ok, true)
    assert.equal(base.calls.length, 1)
  }
})

test('角色工具：help.list / help.get 是只读，planner / reviewer 都能查手册', async () => {
  const helpTools = [
    { name: 'help.list', impact: 'read', description: '列手册主题' },
    { name: 'help.get', impact: 'read', description: '读手册主题' },
  ]
  const all = [...TOOLS, ...helpTools]
  const base = {
    list: () => all,
    functions: () => all.map((tool) => ({ name: tool.name, description: tool.description, parameters: {} })),
    call: async (name) => ({ ok: true, value: { name } }),
  }
  for (const role of ['planner', 'reviewer']) {
    const tools = createRoleTools(role, base)
    const names = tools.functions().map((fn) => fn.name)
    assert.ok(names.includes('help.list'), `${role} 应能列手册主题`)
    assert.ok(names.includes('help.get'), `${role} 应能读手册主题`)
    assert.ok(!names.includes('struct.update_member'), `${role} 仍不能写`)
  }
  assert.equal(createRoleTools('modeler', base), base, 'modeler 不额外过滤手册')
})

test('角色工具：modeler 拿到全部工具；没有 impact 声明时按名字兜底分类', async () => {
  const base = fakeTools()
  assert.equal(createRoleTools('modeler', base), base)

  const untyped = {
    list: () => [],
    functions: () => [
      { name: 'cad.get_state', description: '', parameters: {} },
      { name: 'cad.move_selection', description: '', parameters: {} },
    ],
    call: async () => ({ ok: true, value: null }),
  }
  const tools = createRoleTools('reviewer', untyped)
  assert.deepEqual(tools.functions().map((fn) => fn.name), ['cad.get_state'])
})

test('reviewer verdict：pass / needs_revision / reject 都能解析，findings 归一化', () => {
  const pass = parseReviewVerdict('```json\n{"verdict":"pass","findings":[]}\n```')
  assert.equal(pass.ok, true)
  assert.equal(pass.verdict, 'pass')

  const revise = parseReviewVerdict(
    JSON.stringify({
      verdict: 'needs_revision',
      findings: [
        { severity: 'high', problem: '验收未覆盖', requiredFix: '补一条验收' },
        { id: 'R9', severity: '奇怪', problem: '', requiredFix: '' },
      ],
    }),
  )
  assert.equal(revise.ok, true)
  assert.equal(revise.findings.length, 2)
  assert.equal(revise.findings[0].id, 'R1')
  assert.equal(revise.findings[1].id, 'R9')
  assert.equal(revise.findings[1].severity, 'medium', '未知 severity 退化为 medium')

  assert.equal(parseReviewVerdict('{"verdict":"reject"}').verdict, 'reject')
})

test('reviewer verdict：散文 / 未知 verdict / needs_revision 无 findings 都不算通过', () => {
  for (const text of ['我觉得可以通过', '{"verdict":"ok"}', '{"verdict":"needs_revision"}', '']) {
    const parsed = parseReviewVerdict(text)
    assert.equal(parsed.ok, false, text)
    assert.match(parsed.error, /verdict|findings/)
  }
})

test('reviewer verdict：真实模型的大小写 / 连字符 / 中文三态都归一，其余仍拒绝', () => {
  const cases = [
    ['{"verdict":"PASS","findings":[]}', 'pass'],
    ['{"verdict":"passed","findings":[]}', 'pass'],
    ['{"verdict":"通过","findings":[]}', 'pass'],
    ['{"verdict":"needs-revision","findings":[{"problem":"p","requiredFix":"f"}]}', 'needs_revision'],
    ['{"verdict":"需修改","findings":[{"problem":"p","requiredFix":"f"}]}', 'needs_revision'],
    ['{"verdict":"REJECT","findings":[]}', 'reject'],
  ]
  for (const [text, verdict] of cases) {
    const parsed = parseReviewVerdict(text)
    assert.equal(parsed.ok, true, text)
    assert.equal(parsed.verdict, verdict, text)
  }
  const prose = parseReviewVerdict('{"verdict":"我认为可以","findings":[]}')
  assert.equal(prose.ok, false)
  assert.match(prose.error, /verdict 不合法/)
})

test('计划消息：把可用工具真实名交给 planner / reviewer，并禁止下划线函数名', () => {
  const catalog = [
    { name: 'struct.get_document', impact: 'read' },
    { name: 'struct.update_member', impact: 'reversible' },
  ]
  const planMessage = buildPlanUserMessage('改名', catalog)
  assert.match(planMessage, /可用工具（真实名，影响面）：struct\.get_document（read）/)
  assert.match(planMessage, /tasks 只派给 modeler/)
  const reviewMessage = buildPlanReviewUserMessage({ goal: 'g', tasks: [] }, catalog)
  assert.match(reviewMessage, /struct\.update_member（reversible）/)
  assert.match(reviewMessage, /tool 名是否真实存在/)
  // 没有工具表时不能出现空的"可用工具"行
  assert.doesNotMatch(buildPlanUserMessage('改名', []), /可用工具/)
})

test('计划修订消息：带上退回原因与上一版计划（退回不是从头再来）', () => {
  const message = buildPlanRevisionUserMessage(
    { goal: 'g', tasks: [{ id: 'T1' }] },
    '补一条旧结果过期的验收',
    [{ name: 'struct.get_document', impact: 'read' }],
  )
  assert.match(message, /^【计划修订】/)
  assert.match(message, /退回原因：补一条旧结果过期的验收/)
  assert.match(message, /上一版计划：.*"T1"/)
  assert.match(message, /保留上一版里没被指出问题的任务/)
})

test('结果复核消息：把每条任务的验收标准交给 reviewer（否则无法判定）', () => {
  const message = buildResultReviewUserMessage({
    plan: { goal: '改名' },
    tasks: [
      {
        id: 'T1',
        title: '改名',
        objective: '把构件 3 改名',
        status: 'done',
        acceptance: ['构件 3 名为 B2-REAL'],
        lastMessage: '已完成',
      },
    ],
    round: 1,
  })
  assert.match(message, /验收：构件 3 名为 B2-REAL/)
  assert.match(message, /执行说明：已完成/)
})

test('角色提示：三个角色各自说清边界；planner 有 JSON 契约', () => {
  assert.match(ROLE_PROMPTS.planner, /只输出一个 JSON 对象/)
  assert.match(ROLE_PROMPTS.planner, /tasks 只派给 modeler/)
  assert.match(ROLE_PROMPTS.planner, /真实工具名（带点号）/)
  assert.match(ROLE_PROMPTS.reviewer, /不得审自己的实现/)
  assert.match(ROLE_PROMPTS.reviewer, /只有只读工具/)
  assert.match(ROLE_PROMPTS.reviewer, /findings 不得为空/)
  assert.match(ROLE_PROMPTS.modeler, /全部工具/)
})

test('提示词：复核 / 任务消息带稳定的类型前缀（假 provider 脚本按它匹配）', () => {
  assert.match(buildPlanReviewUserMessage({ goal: 'g', tasks: [] }), /^【计划复核】/)
  assert.match(
    buildResultReviewUserMessage({ plan: { goal: 'g' }, tasks: [], round: 2 }),
    /^【结果复核】第 2 轮/,
  )
  const task = buildTaskUserMessage({
    id: 'T2',
    title: '改名',
    objective: '把 B1 改名',
    acceptance: ['名为 B1-AI'],
    tools: ['struct.update_member'],
  })
  assert.match(task, /^【任务 T2】/)
  assert.match(task, /验收：名为 B1-AI/)
})

test('toolCatalog：只保留有名字的工具，缺 impact 的按名字分类', () => {
  const catalog = toolCatalog({
    list: () => [
      { name: 'struct.get_document' },
      { name: 'struct.update_member', impact: 'reversible' },
      { notName: true },
    ],
  })
  assert.equal(catalog.length, 2)
  assert.equal(catalog[0].impact, 'read')
  assert.equal(catalog[1].impact, 'reversible')
  assert.deepEqual(toolCatalog(null), [])
})

test('M3 角色边界：planner / reviewer 过滤 python.run_batch_ops（含缺 impact 或误标 read），保留 python.run_analysis；modeler 全部保留', async () => {
  const declaredEntries = [
    { name: 'python.run_analysis', impact: 'read', description: '只读分析' },
    { name: 'python.run_batch_ops', impact: 'reversible', description: '批量建模' },
  ]
  const declaredBase = {
    calls: [],
    list: () => declaredEntries,
    functions: () => declaredEntries.map((item) => ({ name: item.name, description: item.description, parameters: {} })),
    call: async (name) => ({ ok: true, value: { name } }),
  }

  for (const role of ['planner', 'reviewer']) {
    const tools = createRoleTools(role, declaredBase)
    assert.deepEqual(tools.functions().map((fn) => fn.name), ['python.run_analysis'])
    assert.deepEqual(tools.list().map((item) => item.name), ['python.run_analysis'])
    const denied = await tools.call('python.run_batch_ops', { code: 'pass' })
    assert.equal(denied.ok, false)
  }
  assert.equal(createRoleTools('modeler', declaredBase), declaredBase)

  // 缺 impact 声明时也不能让 python.run_batch_ops 借 READ_NAME 里的 `run` 兜底成只读。
  const omittedImpactBase = {
    list: () => [],
    functions: () => [
      { name: 'python.run_analysis', description: '只读分析', parameters: {} },
      { name: 'python.run_batch_ops', description: '批量建模', parameters: {} },
    ],
    call: async (name) => ({ ok: true, value: { name } }),
  }
  for (const role of ['planner', 'reviewer']) {
    const tools = createRoleTools(role, omittedImpactBase)
    assert.deepEqual(tools.functions().map((fn) => fn.name), ['python.run_analysis'])
    const denied = await tools.call('python.run_batch_ops', { code: 'pass' })
    assert.equal(denied.ok, false)
  }
  assert.equal(createRoleTools('modeler', omittedImpactBase), omittedImpactBase)

  // 即使错误声明为 impact: 'read'，策略层也必须在 planner / reviewer 处拦截 python.run_batch_ops。
  const misdeclaredReadBase = {
    list: () => [
      { name: 'python.run_analysis', impact: 'read', description: '只读分析' },
      { name: 'python.run_batch_ops', impact: 'read', description: '误标只读' },
    ],
    functions: () => [
      { name: 'python.run_analysis', description: '', parameters: {} },
      { name: 'python.run_batch_ops', description: '', parameters: {} },
    ],
    call: async (name) => ({ ok: true, value: { name } }),
  }
  for (const role of ['planner', 'reviewer']) {
    const tools = createRoleTools(role, misdeclaredReadBase)
    assert.deepEqual(tools.functions().map((fn) => fn.name), ['python.run_analysis'])
  }
})
