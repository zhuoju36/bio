import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DEFAULT_PLAN_BUDGET, findDependencyCycle, validatePlan } from './ai-plan.ts'
import type { PlanTask } from './ai-plan.ts'

/**
 * 计划校验的测试。
 *
 * 验收里"退回 → 编辑 → 批准"依赖这份校验；它必须做到两件事：
 * 1. 合法的计划被**规范化**（缺省预算补齐），执行器拿到确定的形状；
 * 2. 畸形输入**报问题并继续**，绝不 TypeError——否则用户只能看到 500，
 *    不知道是哪一条坏了。
 */

const AVAILABLE = [
  { name: 'struct.get_document', impact: 'read' },
  { name: 'struct.update_member', impact: 'reversible' },
  { name: 'struct.save', impact: 'irreversible' },
]

/** 一份最小合法计划（每条用例在它上面改一处）。 */
const basePlan = (overrides: Record<string, unknown> = {}) => ({
  goal: '把 B1 改名',
  assumptions: ['模型已打开'],
  risks: ['改名影响导出'],
  tasks: [
    {
      id: 'T1',
      title: '读取文档',
      objective: '拿到构件清单',
      dependsOn: [],
      assignee: 'modeler',
      tools: ['struct.get_document'],
      writes: false,
      acceptance: [],
    },
    {
      id: 'T2',
      title: '改名',
      objective: '把 2 号构件改名',
      dependsOn: ['T1'],
      assignee: 'modeler',
      tools: ['struct.update_member'],
      writes: true,
      acceptance: ['构件名为 B1-AI'],
    },
  ],
  ...overrides,
})

test('计划校验：合法计划通过，缺省预算补齐为执行器同一份默认值', () => {
  const result = validatePlan(basePlan(), AVAILABLE)
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.plan.tasks.length, 2)
  assert.deepEqual(result.plan.tasks[1]?.dependsOn, ['T1'])
  assert.deepEqual(result.plan.budget, DEFAULT_PLAN_BUDGET)
  assert.deepEqual(result.plan.assumptions, ['模型已打开'])
})

test('计划校验：写任务必须有验收标准（否则"做完了"不可判定）', () => {
  const plan = basePlan()
  const task = plan.tasks[1] as Record<string, unknown>
  task.acceptance = []
  const result = validatePlan(plan, AVAILABLE)
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.ok(result.issues.some((issue) => issue.code === 'task-write-needs-acceptance'))
})

test('计划校验：planner / reviewer 不能有写任务，也不能引用非只读工具', () => {
  const plan = basePlan()
  const first = plan.tasks[0] as Record<string, unknown>
  first.assignee = 'reviewer'
  first.writes = true
  first.tools = ['struct.update_member']
  const result = validatePlan(plan, AVAILABLE)
  assert.equal(result.ok, false)
  if (result.ok) return
  const codes = result.issues.map((issue) => issue.code)
  assert.ok(codes.includes('task-readonly-role-writes'))
  assert.ok(codes.includes('task-role-tool-not-readonly'))
})

test('计划校验：引用不存在的工具要报出来（工具表是执行期的真实边界）', () => {
  const plan = basePlan()
  const first = plan.tasks[0] as Record<string, unknown>
  first.tools = ['struct.not_a_tool']
  const result = validatePlan(plan, AVAILABLE)
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.ok(result.issues.some((issue) => issue.code === 'task-tool-unknown'))
})

test('计划校验：依赖不存在 / 自依赖 / 成环都是错误，且给可读环路径', () => {
  const missing = basePlan()
  ;(missing.tasks[1] as Record<string, unknown>).dependsOn = ['NOPE']
  const missingResult = validatePlan(missing, AVAILABLE)
  assert.equal(missingResult.ok, false)
  if (!missingResult.ok) {
    assert.ok(missingResult.issues.some((issue) => issue.code === 'task-dep-missing'))
  }

  const self = basePlan()
  ;(self.tasks[0] as Record<string, unknown>).dependsOn = ['T1']
  const selfResult = validatePlan(self, AVAILABLE)
  assert.equal(selfResult.ok, false)
  if (!selfResult.ok) {
    assert.ok(selfResult.issues.some((issue) => issue.code === 'task-dep-self'))
  }

  const cycle = basePlan()
  ;(cycle.tasks[0] as Record<string, unknown>).dependsOn = ['T2']
  const cycleResult = validatePlan(cycle, AVAILABLE)
  assert.equal(cycleResult.ok, false)
  if (!cycleResult.ok) {
    const issue = cycleResult.issues.find((candidate) => candidate.code === 'task-dep-cycle')
    assert.ok(issue, '必须报出环')
    assert.match(issue.message, /T1|T2/)
  }
})

test('计划校验：重复 id 报错；空/畸形输入不抛异常，只给问题清单', () => {
  const duplicate = basePlan()
  ;(duplicate.tasks[1] as Record<string, unknown>).id = 'T1'
  const duplicateResult = validatePlan(duplicate, AVAILABLE)
  assert.equal(duplicateResult.ok, false)
  if (!duplicateResult.ok) {
    assert.ok(duplicateResult.issues.some((issue) => issue.code === 'task-id-duplicate'))
  }

  for (const bad of [null, undefined, [], 'plan', 42, { goal: 123, tasks: [null, 5] }]) {
    assert.doesNotThrow(() => {
      const result = validatePlan(bad)
      assert.equal(result.ok, false)
    }, `畸形输入 ${JSON.stringify(bad)} 必须只报问题`)
  }

  const badBudget = validatePlan(basePlan({ budget: { maxSteps: Number.NaN, maxMinutes: -1 } }), AVAILABLE)
  assert.equal(badBudget.ok, false)
  if (!badBudget.ok) {
    assert.equal(
      badBudget.issues.filter((issue) => issue.code === 'plan-budget-invalid').length,
      2,
    )
  }
})

test('findDependencyCycle：无环返回 null，DAG 顺序不影响判定', () => {
  const task = (id: string, dependsOn: string[]): PlanTask => ({
    id,
    title: id,
    objective: id,
    dependsOn,
    assignee: 'modeler',
    tools: [],
    writes: false,
    acceptance: [],
  })
  assert.equal(
    findDependencyCycle([task('a', []), task('b', ['a']), task('c', ['a', 'b'])]),
    null,
  )
  const cycle = findDependencyCycle([task('a', ['c']), task('b', ['a']), task('c', ['b'])])
  assert.ok(cycle !== null && cycle.length >= 3)
})

test('计划校验：assignee 只能是三个角色；未知角色报错而不是悄悄改成 modeler', () => {
  const plan = basePlan()
  ;(plan.tasks[0] as Record<string, unknown>).assignee = 'solver'
  const result = validatePlan(plan, AVAILABLE)
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.ok(result.issues.some((issue) => issue.code === 'task-assignee-invalid'))
})

test('计划校验：模型侧下划线工具名（真实 provider 的常见输出）在服务端反解成真实名', () => {
  const plan = basePlan()
  const first = plan.tasks[0] as Record<string, unknown>
  const second = plan.tasks[1] as Record<string, unknown>
  first.tools = ['struct_get_document']
  second.tools = ['struct_update_member']
  const result = validatePlan(plan, AVAILABLE)
  assert.equal(result.ok, true, JSON.stringify(result.ok ? [] : result.issues))
  if (!result.ok) return
  assert.deepEqual(result.plan.tasks[0]?.tools, ['struct.get_document'])
  assert.deepEqual(result.plan.tasks[1]?.tools, ['struct.update_member'])
})

test('计划校验：planner 任务不可执行（会产出另一份计划）→ 要求改派', () => {
  const plan = basePlan()
  ;(plan.tasks[0] as Record<string, unknown>).assignee = 'planner'
  const result = validatePlan(plan, AVAILABLE)
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.ok(result.issues.some((issue) => issue.code === 'task-planner-not-executable'))
})

test('计划校验：不认识的下划线工具名仍然报"不存在"（不把拼写错误当合法工具）', () => {
  const plan = basePlan()
  ;(plan.tasks[0] as Record<string, unknown>).tools = ['struct_get_documents']
  const result = validatePlan(plan, AVAILABLE)
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.ok(result.issues.some((issue) => issue.code === 'task-tool-unknown'))
})
