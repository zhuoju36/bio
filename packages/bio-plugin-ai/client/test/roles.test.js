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

test('角色提示：三个角色各自说清边界；planner 有 JSON 契约', () => {
  assert.match(ROLE_PROMPTS.planner, /只输出一个 JSON 对象/)
  assert.match(ROLE_PROMPTS.planner, /写任务只能派给 modeler/)
  assert.match(ROLE_PROMPTS.reviewer, /不得审自己的实现/)
  assert.match(ROLE_PROMPTS.reviewer, /只有只读工具/)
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
