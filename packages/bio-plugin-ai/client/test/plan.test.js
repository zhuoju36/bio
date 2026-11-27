/**
 * 计划解析 / 客户端预校验 / DAG 调度器测试。
 *
 * 调度器是执行器的骨架：依赖顺序、写任务独占、只读上限、失败后暂停、
 * 停止可恢复——这些必须能在没有浏览器的 Node 里断言。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFAULT_PLAN_BUDGET,
  createPlanScheduler,
  extractJsonObject,
  normalizePlan,
  parsePlanFromText,
  validateClientPlan,
} from '../plan.js'

const task = (overrides = {}) => ({
  id: 'T1',
  title: '任务',
  objective: '产出',
  dependsOn: [],
  assignee: 'modeler',
  tools: [],
  writes: false,
  acceptance: [],
  ...overrides,
})

const planOf = (...tasks) => normalizePlan({ goal: '目标', tasks, budget: { maxSteps: 6, maxMinutes: 2 } })

const CATALOG = [
  { name: 'struct.get_document', impact: 'read' },
  { name: 'struct.update_member', impact: 'reversible' },
]

test('JSON 提取：围栏、前后散文、字符串里的花括号都能正确取出对象', () => {
  assert.deepEqual(extractJsonObject('```json\n{"a":1}\n```')?.a, 1)
  assert.deepEqual(extractJsonObject('这是我的计划：{"a":{"b":2}} 请批准。')?.a.b, 2)
  assert.deepEqual(extractJsonObject('{"text":"括号 } 在字符串里","a":1}')?.a, 1)
  assert.equal(extractJsonObject('没有 JSON'), null)
  assert.equal(extractJsonObject(''), null)
  assert.equal(extractJsonObject(null), null)
})

test('计划解析：合法 JSON → normalize + 预校验通过；缺字段补默认 id/预算', () => {
  const parsed = parsePlanFromText(
    JSON.stringify({
      goal: '改名',
      tasks: [{ title: '读', objective: '拿清单', assignee: 'modeler' }],
    }),
    CATALOG,
  )
  assert.equal(parsed.ok, true)
  assert.equal(parsed.plan.tasks[0].id, 'T1')
  assert.equal(parsed.plan.tasks[0].writes, false)
  assert.deepEqual(parsed.plan.budget, DEFAULT_PLAN_BUDGET)
  assert.equal(parsed.validation.ok, true)
})

test('计划解析：没有 JSON / 写任务缺验收 → 可读错误或 issues', () => {
  const none = parsePlanFromText('我觉得可以开始', CATALOG)
  assert.equal(none.ok, false)
  assert.match(none.error, /没有找到计划 JSON/)

  const parsed = parsePlanFromText(
    JSON.stringify({
      goal: '写',
      tasks: [task({ writes: true, acceptance: [] })],
    }),
    CATALOG,
  )
  assert.equal(parsed.ok, true)
  assert.equal(parsed.validation.ok, false)
  assert.ok(parsed.validation.issues.some((issue) => issue.code === 'task-write-needs-acceptance'))
})

test('客户端预校验：依赖不存在 / 成环 / 只读角色用写工具 / 未知工具', () => {
  const missing = validateClientPlan(
    planOf(task({ id: 'A', dependsOn: ['NOPE'] })),
    CATALOG,
  )
  assert.ok(missing.issues.some((issue) => issue.code === 'task-dep-missing'))

  const cycle = validateClientPlan(
    planOf(task({ id: 'A', dependsOn: ['B'] }), task({ id: 'B', dependsOn: ['A'] })),
    CATALOG,
  )
  assert.ok(cycle.issues.some((issue) => issue.code === 'task-dep-cycle'))

  const readonlyWrite = validateClientPlan(
    planOf(task({ id: 'A', assignee: 'reviewer', writes: true, acceptance: ['x'] })),
    CATALOG,
  )
  assert.ok(readonlyWrite.issues.some((issue) => issue.code === 'task-readonly-role-writes'))

  const unknownTool = validateClientPlan(planOf(task({ tools: ['struct.nope'] })), CATALOG)
  assert.ok(unknownTool.issues.some((issue) => issue.code === 'task-tool-unknown'))

  const reviewerWriteTool = validateClientPlan(
    planOf(task({ id: 'A', assignee: 'reviewer', tools: ['struct.update_member'] })),
    CATALOG,
  )
  assert.ok(reviewerWriteTool.issues.some((issue) => issue.code === 'task-role-tool-not-readonly'))
})

test('DAG：依赖满足才可启动；写任务串行（有任务在跑时不启动）；只读最多 2 路', () => {
  const scheduler = createPlanScheduler(
    planOf(
      task({ id: 'A' }),
      task({ id: 'B' }),
      task({ id: 'C' }),
      task({ id: 'W', writes: true, acceptance: ['x'], dependsOn: ['A'] }),
    ),
  )
  assert.deepEqual(scheduler.claimable().map((item) => item.id), ['A', 'B'], '只读上限 2')
  scheduler.markRunning('A')
  scheduler.markRunning('B')
  assert.equal(scheduler.next(), null, '没有空位；W 也依赖 A 且写任务要独占')
  scheduler.markDone('A')
  assert.equal(scheduler.claimable()[0]?.id, 'C', '空出一个只读位')
  scheduler.markDone('B')
  // 现在 C 在跑（未标 running），W 仍要求没有活动任务
  scheduler.markRunning('C')
  assert.equal(scheduler.claimable().length, 0)
  scheduler.markDone('C')
  assert.deepEqual(scheduler.claimable().map((item) => item.id), ['W'], '写任务独占启动')
  scheduler.markRunning('W')
  assert.equal(scheduler.claimable().length, 0, '写任务在跑时不再启动任何任务')
  scheduler.markDone('W')
  assert.equal(scheduler.planState(), 'done')
})

test('DAG：失败 → 下游 blocked，计划 paused；第一次失败可 retry（共 2 次尝试）', () => {
  const scheduler = createPlanScheduler(
    planOf(task({ id: 'A' }), task({ id: 'B', dependsOn: ['A'] }), task({ id: 'C', dependsOn: ['B'] })),
  )
  scheduler.markRunning('A')
  scheduler.markFailed('A')
  assert.equal(scheduler.statusOf('B'), 'blocked')
  assert.equal(scheduler.statusOf('C'), 'blocked')
  assert.equal(scheduler.planState(), 'paused')
  assert.equal(scheduler.canRetry('A'), true)
  assert.equal(scheduler.retry('A'), true)
  scheduler.markRunning('A')
  scheduler.markFailed('A')
  assert.equal(scheduler.canRetry('A'), false, '重试 1 次后不再自动重试')
  assert.equal(scheduler.planState(), 'paused')
})

test('DAG：halt 让运行中任务回 pending、未启动保持 pending；resume 后可继续', () => {
  const scheduler = createPlanScheduler(planOf(task({ id: 'A' }), task({ id: 'B' })))
  scheduler.markRunning('A')
  scheduler.halt()
  assert.equal(scheduler.statusOf('A'), 'pending')
  assert.equal(scheduler.statusOf('B'), 'pending')
  assert.equal(scheduler.planState(), 'halted')
  assert.deepEqual(scheduler.claimable(), [])
  scheduler.resume()
  assert.deepEqual(scheduler.claimable().map((item) => item.id), ['A', 'B'])
})

test('DAG：escalate 后停止调度；implementationTasks 只含 modeler（reviewer 不审自己）', () => {
  const plan = planOf(
    task({ id: 'A' }),
    task({ id: 'R', assignee: 'reviewer' }),
  )
  const scheduler = createPlanScheduler(plan)
  assert.deepEqual(scheduler.implementationTasks().map((item) => item.id), ['A'])
  scheduler.escalate()
  assert.equal(scheduler.planState(), 'escalated')
  assert.deepEqual(scheduler.claimable(), [])
  assert.equal(scheduler.snapshot().length, 2)
})
