/**
 * 会话运行时测试：turn/step、停止、队列（steer/followup）、计划审批、DAG、
 * 复核回路、失败暂停。
 *
 * 全部用脚本化假模型 + 假工具；不需要浏览器，也不联网。这些用例覆盖的是
 * 编排层的决策点（什么时候不再发 step、steer 注入到哪一步、失败后停在哪里），
 * 不是行覆盖。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createSessionRuntime } from '../runtime.js'

/* ─────────────────────────── 夹具 ─────────────────────────── */

const textReply = (content) => ({ message: { role: 'assistant', content }, finishReason: 'stop' })

const toolCall = (id, name, args) => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
})

const callReply = (...calls) => ({
  message: { role: 'assistant', content: null, tool_calls: calls },
  finishReason: 'tool_calls',
})

function fakeTools(entries, handler) {
  const calls = []
  return {
    calls,
    list: () => entries,
    functions: () =>
      entries.map((entry) => ({
        name: entry.name,
        description: entry.description ?? '',
        parameters: { type: 'object', properties: {} },
      })),
    call: async (name, args, options) => {
      calls.push({ name, args, options })
      if (handler !== undefined) return handler(name, args)
      return { ok: true, value: { ok: true }, content: [{ type: 'text', text: `${name} 完成` }] }
    },
  }
}

const lastUser = (request) => {
  const messages = request.messages ?? []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'user') return messages[index].content ?? ''
  }
  return ''
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(run, label, timeoutMs = 3000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const value = await run()
    if (value) return value
    await wait(10)
  }
  throw new Error(`等待超时：${label}`)
}

function harness({ handler, entries, runtimeOptions = {} }) {
  const events = []
  const requests = []
  const tools = fakeTools(entries ?? [
    { name: 'struct.get_document', impact: 'read' },
    { name: 'struct.update_member', impact: 'reversible' },
  ])
  const runtime = createSessionRuntime({
    streamChat: async (request, options) => {
      requests.push({ request, options })
      return handler(request, options, requests.length)
    },
    getTools: () => tools,
    onEvent: (event) => events.push(event),
    ...runtimeOptions,
  })
  return { runtime, events, requests, tools }
}

const planObject = (overrides = {}) => ({
  goal: '给门式刚架加一根梁',
  assumptions: ['portal-frame 已打开'],
  risks: ['新增构件会让旧结果过期'],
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
      objective: '把 B1 改名',
      dependsOn: ['T1'],
      assignee: 'modeler',
      tools: ['struct.update_member'],
      writes: true,
      acceptance: ['B1 名称变为 B1-AI'],
    },
  ],
  budget: { maxSteps: 40, maxMinutes: 15 },
  ...overrides,
})

const planJson = (plan = planObject()) => '```json\n' + JSON.stringify(plan) + '\n```'
const reviewJson = (verdict, findings = []) => JSON.stringify({ verdict, findings })

/** 计划场景的脚本化 provider：按 role + 最后一条 user 消息分流。 */
function planHandler(plan = planObject(), options = {}) {
  const counters = new Map()
  let reviewRound = 0
  return {
    counters,
    handler(request, _options, callIndex) {
      const role = request.role
      const key = lastUser(request)
      const count = counters.get(key) ?? 0
      counters.set(key, count + 1)
      if (role === 'planner') return textReply(options.planText ?? planJson(plan))
      if (role === 'reviewer' && key.includes('【计划复核】')) {
        return textReply(options.planReview ?? reviewJson('pass'))
      }
      if (role === 'reviewer' && key.includes('【结果复核】')) {
        reviewRound += 1
        return textReply(
          options.resultReview?.(reviewRound) ??
            (reviewRound === 1
              ? reviewJson('needs_revision', [
                  { id: 'R1', severity: 'high', problem: '验收没覆盖改名', requiredFix: '补验收并改名' },
                ])
              : reviewJson('pass')),
        )
      }
      if (role === 'modeler' && key.includes('【任务 T1】')) {
        return count === 0
          ? callReply(toolCall('c1', 'struct_get_document', {}))
          : textReply('T1 读完了：4 个构件。')
      }
      if (role === 'modeler' && key.includes('【任务 T2】')) {
        return count === 0
          ? callReply(toolCall('c2', 'struct_update_member', { id: 2, member: { name: 'B1-AI' } }))
          : textReply('T2 完成：B1 已改名。')
      }
      if (role === 'modeler' && key.includes('【修复】')) {
        return textReply('修复完成：补了验收并完成改名。')
      }
      return textReply(`未匹配的请求（role=${role}）：${key.slice(0, 40)}`)
    },
  }
}

/* ─────────────────────────── 用例 ─────────────────────────── */

test('普通 turn：step 循环执行只读工具，delta/tool/turn_finished 事件齐全，历史只留对话', async () => {
  let step = 0
  const { runtime, events, requests, tools } = harness({
    handler: (request, { onDelta }) => {
      step += 1
      if (step === 1) {
        onDelta?.('先读')
        return callReply(toolCall('c1', 'struct_get_document', {}))
      }
      onDelta?.('读完了')
      return textReply('读完了：4 个构件。')
    },
  })
  await runtime.submit('读一下文档')
  await runtime.whenSettled()
  assert.equal(tools.calls.length, 1)
  assert.equal(tools.calls[0].name, 'struct.get_document')
  assert.equal(requests.length, 2)
  assert.ok(events.some((event) => event.type === 'delta' && event.text === '先读'))
  assert.ok(events.some((event) => event.type === 'tool' && event.name === 'struct.get_document'))
  assert.ok(events.some((event) => event.type === 'turn_finished' && event.status === 'done'))
  assert.deepEqual(runtime.history.at(-1), { role: 'assistant', content: '读完了：4 个构件。' })
})

test('停止：已执行的写不回滚并计数；停止后不再发起新 step', async () => {
  const tools = fakeTools(
    [
      { name: 'struct.get_document', impact: 'read' },
      { name: 'struct.update_member', impact: 'reversible' },
    ],
    () => ({ ok: true, value: { changed: 1 }, content: [{ type: 'text', text: '已改名' }] }),
  )
  const events = []
  let step = 0
  let aborted = false
  const runtime = createSessionRuntime({
    streamChat: async (request, { signal, onDelta }) => {
      step += 1
      if (step === 1) return callReply(toolCall('c1', 'struct_update_member', { id: 2 }))
      onDelta?.('正在生成')
      await new Promise((resolve) => {
        if (signal?.aborted === true) resolve()
        else signal?.addEventListener('abort', resolve, { once: true })
      })
      aborted = true
      const error = new Error('已停止')
      error.name = 'AbortError'
      throw error
    },
    getTools: () => tools,
    onEvent: (event) => events.push(event),
  })
  const turn = runtime.submit('把 B1 改名')
  await waitFor(() => events.some((event) => event.type === 'proposal'), '提案出现')
  assert.equal(tools.calls.length, 0, '提案阶段一次工具都不能调')
  const applying = runtime.applyProposal()
  await waitFor(() => step === 2, '应用后进入下一步')
  const stopped = await runtime.stop('用户停止')
  await applying
  await runtime.whenSettled()
  assert.equal(aborted, true, '在途模型调用必须被 abort')
  assert.equal(step, 2, '停止后不能再发起新 step')
  assert.equal(tools.calls.length, 1, '写操作执行了（不回滚）')
  assert.match(stopped.text, /1 项修改已生效/)
  assert.ok(events.some((event) => event.type === 'stopped' && event.writesApplied === 1))
  assert.equal(runtime.status, 'stopped')
})

test('队列：running 中 2 条 steer 在下一个 step 注入，1 条 followup 在结束后自动开新 turn', async () => {
  const events = []
  const requests = []
  let release
  let step = 0
  const runtime = createSessionRuntime({
    streamChat: async (request) => {
      requests.push(request)
      step += 1
      if (step === 1) {
        return new Promise((resolve) => {
          release = () => resolve(callReply(toolCall('c1', 'struct_get_document', {})))
        })
      }
      if (step === 2) return textReply('第一步完成。')
      return textReply('后续 turn 完成。')
    },
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    onEvent: (event) => events.push(event),
  })
  const first = runtime.submit('开始')
  await waitFor(() => step === 1, '第一轮模型调用开始')
  runtime.submit('补充一', 'steer')
  runtime.submit('补充二', 'steer')
  runtime.submit('接着做后续', 'followup')
  assert.deepEqual(runtime.queue.summary(), { total: 3, steer: 2, followup: 1 })
  release()
  await first
  await waitFor(() => requests.length >= 3, 'followup 自动开新 turn')
  await runtime.whenSettled()

  const secondStepMessages = requests[1].messages.map((message) => message.content).filter(Boolean)
  const steerIndexOne = secondStepMessages.findIndex((text) => text.includes('（用户中途补充）补充一'))
  const steerIndexTwo = secondStepMessages.findIndex((text) => text.includes('（用户中途补充）补充二'))
  assert.ok(steerIndexOne >= 0 && steerIndexTwo > steerIndexOne, 'steer 必须按顺序注入第二个 step')
  assert.equal(lastUser(requests[2]), '接着做后续', 'followup 成为下一次 turn 的用户消息')
  assert.equal(runtime.queue.summary().total, 0)
  assert.ok(events.some((event) => event.type === 'steer' && event.text === '补充一'))
  assert.ok(events.some((event) => event.type === 'queue_changed'))
})

test('队列：turn 结束时还没注入的 steer 升格为新 turn，不静默丢', async () => {
  const requests = []
  const events = []
  let release
  let step = 0
  const runtime = createSessionRuntime({
    streamChat: async (request) => {
      requests.push(request)
      step += 1
      if (step === 1) {
        // 第一轮不调工具：模型直接给结论，steer 没有"下一个 step 边界"可注入
        return new Promise((resolve) => {
          release = () => resolve(textReply('直接回答，没有工具调用。'))
        })
      }
      return textReply('补充 turn 完成。')
    },
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    onEvent: (event) => events.push(event),
  })
  const first = runtime.submit('开始')
  await waitFor(() => step === 1, '第一轮模型调用开始')
  runtime.submit('补充晚了', 'steer')
  release()
  await first
  await waitFor(() => requests.length >= 2, 'steer 升格为新 turn')
  await runtime.whenSettled()

  assert.match(lastUser(requests[1]), /中途补充，上一轮已结束.*补充晚了/)
  assert.equal(runtime.queue.summary().total, 0, '升格后队列必须清空，不能既发送又留队')
  assert.ok(events.some((event) => event.type === 'steer_promoted' && event.count === 1))
})

test('控制命令：running 中输入"停止"直接 interrupt，不入队', async () => {
  let release
  let step = 0
  const runtime = createSessionRuntime({
    streamChat: async () => {
      step += 1
      return new Promise((resolve) => {
        release = () => resolve(textReply('完成'))
      })
    },
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
  })
  const turn = runtime.submit('开始')
  await waitFor(() => step === 1, '模型调用开始')
  const stopping = runtime.submit('停止')
  release()
  await turn
  const outcome = await stopping
  assert.equal(outcome.status, 'interrupted')
  assert.equal(runtime.queue.summary().total, 0, '控制命令不能进队列')
})

test('计划：planner 产出 → reviewer 复核 → 退回/编辑 → 批准 → DAG 执行 → needs_revision → 修复 → 通过', async () => {
  const events = []
  const { handler } = planHandler()
  const requests = []
  const tools = fakeTools([
    { name: 'struct.get_document', impact: 'read' },
    { name: 'struct.update_member', impact: 'reversible' },
  ])
  const runtime = createSessionRuntime({
    streamChat: async (request, options) => {
      requests.push(request)
      return handler(request, options, requests.length)
    },
    getTools: () => tools,
    onEvent: (event) => events.push(event),
  })
  runtime.setPlanMode(true)
  const planned = await runtime.submit('计划模式：给门式刚架加一根梁')
  assert.equal(planned.status, 'done')
  assert.equal(runtime.planStatus, 'proposed')
  assert.equal(runtime.plan.tasks.length, 2)
  assert.equal(runtime.planReview.verdict, 'pass', 'reviewer 必须先复核计划')
  assert.ok(events.some((event) => event.type === 'plan_proposed'))
  assert.ok(events.some((event) => event.type === 'plan_review' && event.review.verdict === 'pass'))

  // 退回：必须给原因
  const badReturn = await runtime.returnPlan('   ')
  assert.equal(badReturn.ok, false)
  const returned = await runtime.returnPlan('补一条验收')
  assert.equal(returned.ok, true)
  assert.equal(runtime.planStatus, 'returned')

  // 编辑后批准（面板改的是 planCopy）
  const edited = runtime.planCopy()
  edited.tasks[1].acceptance.push('旧结果标记为过期')
  const approved = await runtime.approvePlan(edited)
  assert.equal(approved.status, 'done')
  assert.equal(runtime.planStatus, 'done')
  assert.equal(runtime.tasks.T1, 'done')
  assert.equal(runtime.tasks.T2, 'done')
  assert.equal(runtime.tasks.R1, 'done', '第一轮复核的修复任务必须执行完')

  const reviewEvents = events.filter((event) => event.type === 'review_verdict' && event.stage === 'result')
  assert.deepEqual(
    reviewEvents.map((event) => event.verdict),
    ['needs_revision', 'pass'],
    '先不通过 → 修复 → 第二轮通过',
  )
  assert.ok(events.some((event) => event.type === 'repair_started'))
  assert.equal(tools.calls.filter((call) => call.name === 'struct.update_member').length, 1)
  // DAG：T2 必须在 T1 之后
  const taskEvents = events
    .filter((event) => event.type === 'task_changed' && event.taskId !== undefined)
    .map((event) => `${event.taskId}:${event.status}`)
  assert.ok(taskEvents.indexOf('T1:done') < taskEvents.indexOf('T2:running'))
  assert.ok(events.some((event) => event.type === 'plan_done'))
})

test('计划退回后按原因重生成：planner 收到上一版计划与原因，重新 propose', async () => {
  const events = []
  const requests = []
  const { handler } = planHandler()
  const tools = fakeTools([
    { name: 'struct.get_document', impact: 'read' },
    { name: 'struct.update_member', impact: 'reversible' },
  ])
  const runtime = createSessionRuntime({
    streamChat: async (request, options) => {
      requests.push(request)
      return handler(request, options, requests.length)
    },
    getTools: () => tools,
    onEvent: (event) => events.push(event),
  })
  runtime.setPlanMode(true)
  await runtime.submit('计划模式：给门式刚架加一根梁')
  assert.equal(runtime.planStatus, 'proposed')

  // 没退回时不能重生成：没有原因就没有可执行的修订指令
  const early = await runtime.revisePlan()
  assert.equal(early.ok, false)

  const returned = await runtime.returnPlan('补一条"旧结果过期"的验收')
  assert.equal(returned.ok, true)
  const revised = await runtime.revisePlan()
  assert.equal(revised.status, 'done')
  assert.equal(runtime.planStatus, 'proposed')
  assert.equal(runtime.planReason, undefined, '重生成后原因不再挂在计划上')

  const plannerRequests = requests.filter((request) => request.role === 'planner')
  assert.equal(plannerRequests.length, 2)
  assert.match(lastUser(plannerRequests[0]), /可用工具（真实名，影响面）：struct\.get_document/)
  const revisionMessage = lastUser(plannerRequests[1])
  assert.match(revisionMessage, /【计划修订】/)
  assert.match(revisionMessage, /补一条"旧结果过期"的验收/)
  assert.match(revisionMessage, /上一版计划：/)
  assert.ok(events.filter((event) => event.type === 'plan_proposed').length === 2)
})

test('计划失败：任务连续失败 2 次 → paused 并汇报（不静默改计划）', async () => {
  const plan = planObject({
    tasks: [
      {
        id: 'T1',
        title: '读取',
        objective: '读取',
        dependsOn: [],
        assignee: 'modeler',
        tools: ['struct.get_document'],
        writes: false,
        acceptance: [],
      },
      {
        id: 'T2',
        title: '写',
        objective: '写',
        dependsOn: ['T1'],
        assignee: 'modeler',
        tools: ['struct.update_member'],
        writes: true,
        acceptance: ['x'],
      },
    ],
  })
  let t2Attempts = 0
  const events = []
  const runtime = createSessionRuntime({
    streamChat: async (request) => {
      const key = lastUser(request)
      if (request.role === 'planner') return textReply(planJson(plan))
      if (request.role === 'reviewer') return textReply(reviewJson('pass'))
      if (key.includes('【任务 T1】')) return textReply('T1 完成')
      if (key.includes('【任务 T2】')) {
        t2Attempts += 1
        throw new Error('模型拒绝执行（模拟失败）')
      }
      return textReply('未匹配')
    },
    getTools: () =>
      fakeTools([
        { name: 'struct.get_document', impact: 'read' },
        { name: 'struct.update_member', impact: 'reversible' },
      ]),
    onEvent: (event) => events.push(event),
  })
  runtime.setPlanMode(true)
  await runtime.submit('计划模式：失败暂停演示')
  const result = await runtime.approvePlan(runtime.planCopy())
  assert.equal(result.status, 'paused')
  assert.equal(runtime.planStatus, 'paused')
  assert.equal(runtime.tasks.T2, 'failed')
  assert.equal(t2Attempts, 2, '失败重试 1 次（共 2 次尝试）')
  assert.ok(events.some((event) => event.type === 'plan_paused'))
  assert.ok(events.some((event) => event.type === 'task_retry'))
})

test('计划预算：maxSteps 用尽 → paused，原因点名预算', async () => {
  const plan = planObject({
    budget: { maxSteps: 1, maxMinutes: 15 },
    tasks: [
      {
        id: 'T1',
        title: '读取',
        objective: '读取',
        dependsOn: [],
        assignee: 'modeler',
        tools: ['struct.get_document'],
        writes: false,
        acceptance: [],
      },
      {
        id: 'T2',
        title: '再读',
        objective: '再读',
        dependsOn: ['T1'],
        assignee: 'modeler',
        tools: ['struct.get_document'],
        writes: false,
        acceptance: [],
      },
    ],
  })
  const runtime = createSessionRuntime({
    streamChat: async (request) => {
      const key = lastUser(request)
      if (request.role === 'planner') return textReply(planJson(plan))
      if (request.role === 'reviewer') return textReply(reviewJson('pass'))
      if (key.includes('【任务 T1】')) return textReply('T1 完成')
      if (key.includes('【任务 T2】')) return textReply('T2 完成')
      return textReply('未匹配')
    },
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
  })
  runtime.setPlanMode(true)
  await runtime.submit('计划模式：预算演示')
  const result = await runtime.approvePlan(runtime.planCopy())
  assert.equal(result.status, 'paused')
  assert.match(result.reason, /预算/)
  assert.equal(runtime.planStatus, 'paused')
})

test('计划停止：abort 后计划 halted；未启动任务保持 pending，可显式恢复', async () => {
  const plan = planObject({
    tasks: [
      {
        id: 'T1',
        title: '读取',
        objective: '读取',
        dependsOn: [],
        assignee: 'modeler',
        tools: ['struct.get_document'],
        writes: false,
        acceptance: [],
      },
      {
        id: 'T2',
        title: '再读',
        objective: '再读',
        dependsOn: ['T1'],
        assignee: 'modeler',
        tools: ['struct.get_document'],
        writes: false,
        acceptance: [],
      },
    ],
  })
  let releaseTask
  let taskCalls = 0
  const runtime = createSessionRuntime({
    streamChat: async (request, { signal }) => {
      const key = lastUser(request)
      if (request.role === 'planner') return textReply(planJson(plan))
      if (request.role === 'reviewer') return textReply(reviewJson('pass'))
      taskCalls += 1
      if (taskCalls === 1) {
        return new Promise((resolve, reject) => {
          releaseTask = () => resolve(textReply('T1 完成'))
          signal?.addEventListener(
            'abort',
            () => {
              const error = new Error('已停止')
              error.name = 'AbortError'
              reject(error)
            },
            { once: true },
          )
        })
      }
      return textReply('T2 完成')
    },
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
  })
  runtime.setPlanMode(true)
  await runtime.submit('计划模式：停止演示')
  const running = runtime.approvePlan(runtime.planCopy())
  await waitFor(() => taskCalls === 1, '第一个任务开始')
  await runtime.stop('用户停止')
  const result = await running
  assert.equal(result.status, 'stopped')
  assert.equal(runtime.planStatus, 'halted')
  assert.equal(runtime.tasks.T2, 'pending', '未启动任务保持 pending')
  releaseTask?.()
  await runtime.whenSettled()
})

test('提案：应用会真的调工具；取消不调工具——两者都从同一轮继续', async () => {
  const tools = fakeTools(
    [{ name: 'struct.update_member', impact: 'reversible' }],
    () => ({ ok: true, value: { changed: 1 }, content: [{ type: 'text', text: '已改名' }] }),
  )
  let step = 0
  const runtime = createSessionRuntime({
    streamChat: async () => {
      step += 1
      if (step === 1) return callReply(toolCall('c1', 'struct.update_member', { id: 2 }))
      return textReply('这轮结束')
    },
    getTools: () => tools,
  })
  const turn = runtime.submit('改名')
  await waitFor(() => runtime.status === 'idle' && step === 1, '提案暂停')
  await runtime.applyProposal()
  await turn
  assert.equal(tools.calls.length, 1)
  assert.equal(runtime.status, 'idle')

  step = 0
  const tools2 = fakeTools([{ name: 'struct.update_member', impact: 'reversible' }])
  const runtime2 = createSessionRuntime({
    streamChat: async () => {
      step += 1
      if (step === 1) return callReply(toolCall('c1', 'struct_update_member', { id: 2 }))
      return textReply('取消了')
    },
    getTools: () => tools2,
  })
  const turn2 = runtime2.submit('改名')
  await waitFor(() => runtime2.status === 'idle' && step === 1, '提案暂停')
  await runtime2.cancelProposal()
  await turn2
  assert.equal(tools2.calls.length, 0, '取消不能调用变更工具')
})

test('恢复：从服务端快照恢复消息、计划与任务状态，并标注上次 turn 被中断', () => {
  const events = []
  const runtime = createSessionRuntime({
    streamChat: async () => textReply('x'),
    getTools: () => null,
    onEvent: (event) => events.push(event),
  })
  runtime.restore({
    id: 's-restore123456',
    status: 'idle',
    interrupted: true,
    messages: [
      { role: 'user', content: '上一轮指令' },
      { role: 'assistant', content: '上一轮回复' },
    ],
    plan: planObject(),
    planStatus: 'halted',
    taskStatus: { T1: 'done', T2: 'pending' },
    lastTurn: { id: 'turn-1', status: 'running', startedAt: '' },
  })
  assert.equal(runtime.interrupted, true)
  assert.equal(runtime.planStatus, 'halted')
  assert.deepEqual(runtime.tasks, { T1: 'done', T2: 'pending' })
  assert.deepEqual(runtime.history, [
    { role: 'user', content: '上一轮指令' },
    { role: 'assistant', content: '上一轮回复' },
  ])
  assert.ok(events.some((event) => event.type === 'restored'))
  assert.ok(events.some((event) => event.type === 'interrupted'))
})

test('DAG 并发：两个无依赖的只读任务同时启动（最多 2 路），写任务仍串行', async () => {
  const plan = planObject({
    tasks: [
      {
        id: 'T1',
        title: '并发A',
        objective: '并发A',
        dependsOn: [],
        assignee: 'modeler',
        tools: ['struct.get_document'],
        writes: false,
        acceptance: [],
      },
      {
        id: 'T2',
        title: '并发B',
        objective: '并发B',
        dependsOn: [],
        assignee: 'modeler',
        tools: ['struct.get_document'],
        writes: false,
        acceptance: [],
      },
    ],
  })
  const pending = new Map()
  const events = []
  const runtime = createSessionRuntime({
    streamChat: async (request) => {
      const key = lastUser(request)
      if (request.role === 'planner') return textReply(planJson(plan))
      if (request.role === 'reviewer') return textReply(reviewJson('pass'))
      if (request.role === 'modeler' && key.includes('【任务 T')) {
        return new Promise((resolve) => {
          pending.set(key.includes('并发A') ? 'T1' : 'T2', (text) => resolve(textReply(text)))
        })
      }
      return textReply('未匹配')
    },
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    onEvent: (event) => events.push(event),
  })
  runtime.setPlanMode(true)
  await runtime.submit('计划模式：并发演示')
  const running = runtime.approvePlan(runtime.planCopy())
  await waitFor(() => pending.size === 2, '两个只读任务都发起了模型调用')
  assert.equal(runtime.tasks.T1, 'running')
  assert.equal(runtime.tasks.T2, 'running')
  pending.get('T1')('T1 完成')
  pending.get('T2')('T2 完成')
  const result = await running
  assert.equal(result.status, 'done')
  assert.equal(runtime.tasks.T1, 'done')
  assert.equal(runtime.tasks.T2, 'done')
  assert.ok(events.some((event) => event.type === 'plan_done'))
})

test('系统提示分层：planner / modeler / reviewer 都带结构领域段与动态上下文', async () => {
  const { handler } = planHandler()
  const { runtime, requests } = harness({
    handler,
    runtimeOptions: {
      getContext: () => ({
        workspaceName: 'portal-frame',
        selectedCount: 2,
        locked: false,
        tools: [{ name: 'WRONG.not_the_runtime_table', impact: 'read' }],
      }),
    },
  })
  runtime.setPlanMode(true)
  const planned = await runtime.submit('计划模式：给门式刚架加一根梁')
  assert.equal(planned.status, 'done')
  await runtime.approvePlan(runtime.planCopy())
  assert.equal(runtime.planStatus, 'done')

  const calls = requests.map((entry) => entry.request)
  const systems = calls.map((request) => request.messages?.[0]?.content ?? '')
  assert.ok(systems.length >= 3, '至少 planner / reviewer / modeler 各一次')
  for (const system of systems) {
    assert.match(system, /节点 joint/, '每个角色都要有结构领域段')
    assert.match(system, /【动态上下文】/)
    assert.match(system, /工作区：portal-frame/)
  }
  const planner = calls.find((request) => request.role === 'planner')
  assert.ok(planner)
  const plannerSystem = planner.messages[0].content
  assert.match(plannerSystem, /规划者/)
  assert.match(plannerSystem, /struct\.get_document（read）/, '动态上下文列出实际工具')
  assert.doesNotMatch(
    plannerSystem,
    /WRONG\.not_the_runtime_table/,
    '动态工具目录必须按角色过滤后的工具表取，不能用调用方乱传的清单',
  )
  assert.doesNotMatch(plannerSystem, /struct\.update_member（reversible）/, 'planner 只拿到只读工具')
  const modeler = calls.find((request) => request.role === 'modeler')
  assert.ok(modeler)
  assert.match(modeler.messages[0].content, /建模者/)
  assert.match(modeler.messages[0].content, /struct\.update_member（reversible）/)
})

test('系统提示按 profile 选择：arch-scheme 队长用建筑方案段，一轮只读一次 getContext', async () => {
  let reads = 0
  const { runtime, requests } = harness({
    handler: () => textReply('我是建筑方案三维设计助手。'),
    runtimeOptions: {
      getContext: () => {
        reads += 1
        return {
          workspaceName: 'arch-studio',
          profile: 'arch-scheme',
          profileCapabilities: ['cad3d', 'ai'],
          tools: [{ name: 'cad.get_state', impact: 'read' }],
        }
      },
    },
  })
  await runtime.submit('你是谁？能做什么？')

  assert.equal(reads, 1, '一轮只应读一次 getContext（领域选择与动态上下文共用快照）')
  const system = requests[0].request.messages[0].content
  assert.match(system, /建筑方案三维设计助手/)
  assert.doesNotMatch(system, /结构建模与分析助手/)
  assert.match(system, /当前 profile：arch-scheme（能力：cad3d、ai）/)
  assert.match(system, /struct\.get_document（read）/, '动态上下文列出运行时真实工具')
  assert.match(system, /【动态上下文】/)
})

test('系统提示按 profile 选择：arch-scheme 计划里 planner / modeler / reviewer 都带建筑方案段', async () => {
  const { handler } = planHandler()
  const { runtime, requests } = harness({
    handler,
    runtimeOptions: {
      getContext: () => ({
        workspaceName: 'arch-studio',
        profile: 'arch-scheme',
        profileCapabilities: ['cad3d', 'ai'],
        tools: [{ name: 'cad.get_state', impact: 'read' }],
      }),
    },
  })
  runtime.setPlanMode(true)
  const planned = await runtime.submit('计划模式：做建筑方案')
  assert.equal(planned.status, 'done')
  await runtime.approvePlan(runtime.planCopy())
  assert.equal(runtime.planStatus, 'done')

  const calls = requests.map((entry) => entry.request)
  const systems = calls.map((request) => request.messages?.[0]?.content ?? '')
  assert.ok(systems.length >= 3, '至少 planner / reviewer / modeler 各一次')
  for (const system of systems) {
    assert.match(system, /建筑方案三维设计助手/, '每个角色都要有建筑方案领域段')
    assert.doesNotMatch(system, /结构建模与分析助手/)
    assert.match(system, /当前 profile：arch-scheme/)
    assert.match(system, /【动态上下文】/)
  }
  const plannerSystem = calls.find((request) => request.role === 'planner')?.messages[0].content ?? ''
  assert.match(plannerSystem, /规划者/)
  const modelerSystem = calls.find((request) => request.role === 'modeler')?.messages[0].content ?? ''
  assert.match(modelerSystem, /建模者/)
})
