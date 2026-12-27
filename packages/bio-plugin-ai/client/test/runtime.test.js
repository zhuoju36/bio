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

import { conversationOf, createSessionRuntime } from '../runtime.js'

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
  // P273：写工具第一步就自动执行，不再有提案暂停。
  await waitFor(() => step === 2, '写执行后进入下一步')
  assert.equal(tools.calls.length, 1, '写操作自动执行（没有确认卡）')
  assert.deepEqual(tools.calls[0].options, { confirmed: true })
  const stopped = await runtime.stop('用户停止')
  await turn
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

test('自动应用 + 轮末摘要：diff 计数、undo 对账、无提案事件', async () => {
  const events = []
  const requests = []
  /** 假文档源：与 cad3d 的调试钩子同形（document + history）。 */
  const documentState = {
    objects: [],
    layers: [{ id: 'ly-1', name: '默认图层' }],
    depth: 0,
  }
  const source = () => ({
    document: { objects: documentState.objects, layers: documentState.layers },
    history: { depth: documentState.depth, canUndo: documentState.depth > 0 },
  })
  const tools = {
    calls: [],
    list: () => [
      { name: 'cad.create_point', impact: 'reversible' },
      { name: 'cad.export_3dm', impact: 'reversible' },
    ],
    functions: () => [
      { name: 'cad.create_point', description: '', parameters: { type: 'object', properties: {} } },
      { name: 'cad.export_3dm', description: '', parameters: { type: 'object', properties: {} } },
    ],
    async call(name, args, options) {
      this.calls.push({ name, args, options })
      if (name === 'cad.create_point') {
        documentState.objects = [
          ...documentState.objects,
          { id: `pt-${documentState.objects.length + 1}`, kind: 'point', point: args.point },
        ]
        documentState.depth += 1
        return { ok: true, value: { id: `pt-${documentState.objects.length}` }, content: [{ type: 'text', text: '已创建点' }] }
      }
      return { ok: false, error: '不应执行' }
    },
  }
  let step = 0
  const runtime = createSessionRuntime({
    streamChat: async (request) => {
      requests.push(request)
      step += 1
      if (step === 1) {
        return callReply(
          toolCall('c1', 'cad_create_point', { point: [0, 0, 0] }),
          toolCall('c2', 'cad_export_3dm', {}),
        )
      }
      return textReply('创建了一个点。')
    },
    getTools: () => tools,
    getDocument: source,
    onEvent: (event) => events.push(event),
  })

  const result = await runtime.submit('在原点画一个点')
  assert.equal(result.status, 'done')
  assert.equal(tools.calls.length, 1, '导出被拒绝，点被自动创建')
  assert.equal(tools.calls[0].name, 'cad.create_point')
  assert.deepEqual(tools.calls[0].options, { confirmed: true })
  assert.equal(events.filter((event) => event.type === 'proposal').length, 0, '没有提案事件')
  assert.equal(events.filter((event) => event.type === 'confirm').length, 0, '没有确认事件')

  const summary = events.find((event) => event.type === 'turn_summary')
  assert.ok(summary, '轮末要有 diff 摘要')
  assert.equal(summary.text, '已创建：点 1；可用 undo 撤销。')
  assert.deepEqual(summary.counts.created, { point: 1 })
  const finished = events.find((event) => event.type === 'turn_finished')
  assert.equal(finished.changed, 1)
  assert.equal(finished.writesApplied, 1)
  assert.equal(events.filter((event) => event.type === 'write_undo_missing').length, 0)
  assert.ok(events.some((event) => event.type === 'write_audit' && event.undoDelta === 1))
  // 模型历史保留配对的 tool 消息（界面不画，但模型下一轮需要）
  assert.ok(runtime.history.some((message) => message.role === 'tool'))
  const rejected = (requests[1]?.messages ?? []).find((message) => message.role === 'tool')
  assert.ok(rejected, '被拒绝的调用也要回 tool 消息')
})

test('undo 对账：写成功但文档 store 没多一条 undo → 报 write_undo_missing', async () => {
  const events = []
  const documentState = { depth: 0 }
  const tools = {
    calls: [],
    list: () => [{ name: 'cad.create_point', impact: 'reversible' }],
    functions: () => [{ name: 'cad.create_point', description: '', parameters: { type: 'object', properties: {} } }],
    async call(name, args, options) {
      this.calls.push({ name, args, options })
      // 故意不改 depth：模拟“绕过了 document store”的写。
      return { ok: true, value: { ok: true }, content: [{ type: 'text', text: '假装成功' }] }
    },
  }
  let step = 0
  const runtime = createSessionRuntime({
    streamChat: async () => {
      step += 1
      if (step === 1) return callReply(toolCall('c1', 'cad_create_point', { point: [0, 0, 0] }))
      return textReply('做完了。')
    },
    getTools: () => tools,
    getDocument: () => ({ document: { objects: [], layers: [] }, history: documentState }),
    onEvent: (event) => events.push(event),
  })
  await runtime.submit('画点')
  const missing = events.find((event) => event.type === 'write_undo_missing')
  assert.ok(missing, '没有 undo 的写必须显式报错')
  assert.match(missing.message, /没有产生 undo/)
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

  const tailOf = (request) =>
    (request.messages ?? []).find(
      (message) => message.role === 'user' && String(message.content ?? '').includes('【动态上下文】'),
    )?.content ?? ''
  const calls = requests.map((entry) => entry.request)
  const systems = calls.map((request) => request.messages?.[0]?.content ?? '')
  assert.ok(systems.length >= 3, '至少 planner / reviewer / modeler 各一次')
  for (const request of calls) {
    const system = request.messages?.[0]?.content ?? ''
    const tail = tailOf(request)
    assert.match(system, /节点 joint/, '每个角色都要有结构领域段')
    assert.equal(system.includes('工作区：portal-frame'), false, '默认 tail 模式静态 system 不含动态字段')
    assert.match(tail, /【动态上下文】/)
    assert.match(tail, /工作区：portal-frame/)
  }
  const planner = calls.find((request) => request.role === 'planner')
  assert.ok(planner)
  const plannerSystem = planner.messages[0].content
  const plannerTail = tailOf(planner)
  assert.match(plannerSystem, /规划者/)
  assert.match(plannerTail, /struct\.get_document（read）/, '动态上下文列出实际工具')
  assert.doesNotMatch(
    plannerTail,
    /WRONG\.not_the_runtime_table/,
    '动态工具目录必须按角色过滤后的工具表取，不能用调用方乱传的清单',
  )
  assert.doesNotMatch(plannerTail, /struct\.update_member（reversible）/, 'planner 只拿到只读工具')
  const modeler = calls.find((request) => request.role === 'modeler')
  assert.ok(modeler)
  assert.match(modeler.messages[0].content, /建模者/)
  assert.match(tailOf(modeler), /struct\.update_member（reversible）/)
})

test('系统提示按 profile 选择：arch-scheme 队长用建筑方案段，每步重读动态上下文', async () => {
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

  assert.ok(reads >= 1, '每一步读一次 getContext（P273 动态上下文按步刷新）')
  const system = requests[0].request.messages[0].content
  const tail =
    requests[0].request.messages.find(
      (message) => message.role === 'user' && String(message.content ?? '').includes('【动态上下文】'),
    )?.content ?? ''
  assert.match(system, /建筑方案三维设计助手/)
  assert.doesNotMatch(system, /结构建模与分析助手/)
  assert.match(tail, /当前 profile：arch-scheme（能力：cad3d、ai）/)
  assert.match(tail, /struct\.get_document（read）/, '动态上下文列出运行时真实工具')
  assert.match(tail, /【动态上下文】/)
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
  assert.ok(calls.length >= 3, '至少 planner / reviewer / modeler 各一次')
  for (const request of calls) {
    const system = request.messages?.[0]?.content ?? ''
    const tail =
      request.messages?.find(
        (message) => message.role === 'user' && String(message.content ?? '').includes('【动态上下文】'),
      )?.content ?? ''
    assert.match(system, /建筑方案三维设计助手/, '每个角色都要有建筑方案领域段')
    assert.doesNotMatch(system, /结构建模与分析助手/)
    assert.match(tail, /当前 profile：arch-scheme/)
    assert.match(tail, /【动态上下文】/)
  }
  const plannerSystem = calls.find((request) => request.role === 'planner')?.messages[0].content ?? ''
  assert.match(plannerSystem, /规划者/)
  const modelerSystem = calls.find((request) => request.role === 'modeler')?.messages[0].content ?? ''
  assert.match(modelerSystem, /建模者/)
})

/* ─────────────────── P311：上下文占用 + /compact ─────────────────── */

test('P311 上下文占用：system + 保存中的历史 / 24k 字符预算，available 明确', async () => {
  const { runtime } = harness({ handler: async () => textReply('好') })
  const initial = runtime.contextUsage()
  assert.equal(initial.available, true)
  assert.equal(initial.budgetChars, 24000, '分母是 P273 的 24k 字符预算')
  assert.ok(initial.systemChars > 0, 'system 提示本身也算占用')
  assert.equal(initial.historyChars, 0)
  assert.ok(initial.chars >= initial.systemChars)
  assert.ok(initial.tokens > 0, '按 4 字符 ≈ 1 token 粗估')

  await runtime.submit('你好')
  await runtime.whenSettled()
  const after = runtime.contextUsage()
  assert.ok(after.historyChars > 0, '发送后历史占用增加')
  assert.ok(after.chars > initial.chars)
})

test('P311 上下文上限：设置 contextWindow 后占用 / 裁剪预算同步，0 回退 24k', async () => {
  const { runtime, events } = harness({
    handler: async () => textReply('好'),
    runtimeOptions: { contextWindow: 1048576 },
  })
  const initial = runtime.contextUsage()
  assert.equal(initial.budgetChars, 4194304, '1,048,576 tokens × 4 字符/token')
  assert.equal(initial.budgetTokens, 1048576)
  assert.equal(initial.budgetChars / 4, initial.budgetTokens, '字符分母与 token 上限同口径')

  await runtime.submit('你好')
  await runtime.whenSettled()
  const lastUsage = events.filter((event) => event.type === 'context_usage').at(-1)
  assert.equal(lastUsage?.budgetTokens, 1048576, 'agent 每步上报的占用也带同一 token 上限')

  runtime.setContextWindow(8000)
  const smaller = runtime.contextUsage()
  assert.equal(smaller.budgetChars, 32000)
  assert.equal(smaller.budgetTokens, 8000)

  runtime.setContextWindow(0)
  const fallback = runtime.contextUsage()
  assert.equal(fallback.budgetChars, 24000)
  assert.equal(fallback.budgetTokens, undefined, '未设置时保持旧的字符口径')
})

test('P311 上下文裁剪：contextWindow 放大后不按旧 24k 截断历史', async () => {
  const { runtime, requests } = harness({
    handler: async () => textReply('好'),
    runtimeOptions: { contextWindow: 1048576 },
  })
  for (const prefix of ['a', 'b', 'c']) {
    await runtime.submit(`${prefix}${'x'.repeat(9000)}`)
    await runtime.whenSettled()
  }
  const latest = requests.at(-1)
  assert.ok(latest, '应发出模型请求')
  const users = latest.request.messages
    .filter((message) => message.role === 'user')
    .map((message) => String(message.content))
  assert.equal(
    users.filter((message) => /^[abc]x/.test(message)).length,
    3,
    '1M 预算下三轮用户历史都应进入请求（动态上下文另算一条 user）',
  )
  assert.ok(users.some((message) => /^a/.test(message)), '应有第 1 轮历史')
  assert.ok(users.some((message) => /^c/.test(message)), '应有第 3 轮历史')
})

test('P311 /compact：空历史明确返回 empty，零写入', async () => {
  const { runtime, events } = harness({ handler: async () => textReply('好') })
  const before = runtime.history
  const result = runtime.compact()
  assert.equal(result.status, 'empty')
  assert.equal(runtime.history, before, '失败/空路径不改历史')
  assert.equal(events.some((event) => event.type === 'context_compacted'), false)
})

test('P311 /compact：运行中拒绝（busy），turn 结束后才可压缩', async () => {
  let release = () => {}
  const pending = new Promise((resolve) => {
    release = resolve
  })
  const { runtime } = harness({
    handler: async () => {
      await pending
      return textReply('完成')
    },
  })
  const running = runtime.submit('慢慢来')
  await waitFor(() => runtime.status === 'running', 'turn 进入 running')
  const result = runtime.compact()
  assert.equal(result.status, 'busy')
  release()
  await running
  await runtime.whenSettled()
  assert.equal(runtime.status, 'idle')
})

test('P311 /compact：未超预算返回 noop，保留原历史', async () => {
  const { runtime } = harness({ handler: async () => textReply('好') })
  await runtime.submit('聊一句')
  await runtime.whenSettled()
  const before = runtime.history
  const result = runtime.compact()
  assert.equal(result.status, 'noop')
  assert.equal(result.droppedTurns, 0)
  assert.ok(result.beforeChars > 0)
  assert.equal(runtime.history, before)
})

test('P311 /compact：超预算时保留最近 2 轮、输出 before/after 与会话快照同步', async () => {
  const synced = []
  const session = {
    append: async () => null,
    syncMessages: (messages) => {
      synced.push(messages)
    },
    stop: async () => ({ ok: true }),
  }
  const { runtime, events } = harness({
    handler: async () => textReply('好'),
    runtimeOptions: { session },
  })
  // 3 轮 × 约 9k 字符：总历史超过 24k，压缩应丢掉最旧一轮。
  for (const prefix of ['a', 'b', 'c']) {
    await runtime.submit(`${prefix}${'x'.repeat(9000)}`)
    await runtime.whenSettled()
  }
  const beforeMessages = runtime.history.length
  const beforeChars = runtime.contextUsage().historyChars
  const result = runtime.compact()
  assert.equal(result.status, 'compacted')
  assert.equal(result.keptTurns, 2, '至少保留最近 2 轮')
  assert.equal(result.droppedTurns, 1, '只丢掉最旧一轮')
  assert.ok(result.afterChars < result.beforeChars, '压缩后字符数下降')
  assert.ok(result.beforeTokens > result.afterTokens, '估算 token 也下降')
  assert.equal(result.keptTurns + result.droppedTurns, 3)
  assert.ok(runtime.history.length < beforeMessages)
  assert.equal(runtime.history[0].role, 'user')
  assert.match(runtime.history[0].content, /^b/, '保留段从第 2 轮开始')
  assert.ok(runtime.contextUsage().historyChars < beforeChars)

  const compactedEvent = events.find((event) => event.type === 'context_compacted')
  assert.ok(compactedEvent, 'emit context_compacted')
  assert.equal(compactedEvent.status, 'compacted')
  assert.ok(events.some((event) => event.type === 'context_usage' && event.available === true))
  const lastSynced = synced.at(-1)
  assert.ok(Array.isArray(lastSynced))
  assert.ok(
    lastSynced.length <= runtime.history.length,
    '会话快照同步的是压缩后的纯对话（刷新后不会把旧轮恢复回来）',
  )
  assert.ok(!lastSynced.some((message) => typeof message.content === 'string' && message.content.startsWith('a')),
    '最旧一轮已从会话快照移除')
})

test('DSH runtime：tail 动静分离、实测 token/缓存透传与 compactAsync 语义摘要', async () => {
  const appended = []
  let objectCount = 1
  const session = {
    append: async (events) => {
      appended.push(...events)
      return null
    },
    syncMessages: () => {},
    stop: async () => ({ ok: true }),
  }
  const { runtime, requests, events } = harness({
    handler: async () => ({
      message: { role: 'assistant', content: `回复 ${objectCount++}` },
      finishReason: 'stop',
      usage: { promptTokens: 1000, completionTokens: 30, cacheHitTokens: 800, cacheMissTokens: 200 },
    }),
    runtimeOptions: {
      session,
      contextPlacement: 'tail',
      getContext: () => ({
        workspaceName: 'portal-frame',
        selectionCount: objectCount,
      }),
    },
  })

  await runtime.submit(`r1 ${'x'.repeat(9000)}`)
  await runtime.whenSettled()
  await runtime.submit(`r2 ${'y'.repeat(9000)}`)
  await runtime.whenSettled()
  await runtime.submit(`r3 ${'z'.repeat(9000)}`)
  await runtime.whenSettled()

  const sys0 = requests[0].request.messages[0].content
  const sys1 = requests[1].request.messages[0].content
  assert.equal(sys0, sys1, '默认 tail 模式下静态 system 在多轮之间保持逐字一致')
  assert.equal(sys0.includes('【动态上下文】\n<untrusted_context>'), false)
  assert.ok(
    requests[1].request.messages.some(
      (message) => message.role === 'user' && /【动态上下文】\n<untrusted_context>/.test(String(message.content)),
    ),
  )

  const usage = runtime.contextUsage()
  assert.equal(usage.measuredPromptTokens, 1000)
  assert.equal(usage.cacheHitTokens, 800)
  assert.equal(usage.cacheHitPercent, 80)

  const finishedAudit = appended.filter((item) => item.type === 'turn_finished').at(-1)
  assert.deepEqual(finishedAudit?.data?.usage, {
    promptTokens: 1000,
    completionTokens: 30,
    cacheHitTokens: 800,
    cacheMissTokens: 200,
  })
  assert.equal(finishedAudit?.data?.context?.placement, 'tail')

  // compactAsync：语义摘要优先，失败自动回退确定性摘要
  const compacted = await runtime.compactAsync({
    summarize: async () => '已建 H400x200 截面与 DEAD 恒载。',
  })
  assert.equal(compacted.status, 'compacted')
  assert.equal(compacted.semanticSummary, true)
  assert.match(compacted.summary, /已建 H400x200 截面/)
  assert.ok(events.some((e) => e.type === 'context_compacted'))
})

test('显式 contextPlacement=system 保留兼容（动态上下文写入 system）；默认已切到 tail', async () => {
  const { runtime, requests } = harness({
    handler: () => textReply('好'),
    runtimeOptions: {
      contextPlacement: 'system',
      getContext: () => ({ workspaceName: 'legacy-ws' }),
    },
  })
  await runtime.submit('兼容检查')
  const system = requests[0].request.messages[0].content
  assert.match(system, /【动态上下文】/)
  assert.match(system, /工作区：legacy-ws/)
})

test('轮级复合撤销：多步写一轮一键回退，轮后手动修改则拒绝误撤销', async () => {
  const stack = []
  const documentState = {
    objects: [],
    layers: [{ id: 'ly-1', name: '默认图层' }],
    depth: 0,
  }
  const source = () => ({
    document: { objects: documentState.objects, layers: documentState.layers },
    history: { depth: documentState.depth, canUndo: documentState.depth > 0 },
    session: {
      undo() {
        const prev = stack.pop()
        if (!prev) return { ok: false, error: '没有可撤销' }
        documentState.objects = prev.objects
        documentState.depth = prev.depth
        return { ok: true }
      },
    },
  })
  const tools = {
    list: () => [{ name: 'cad.create_point', impact: 'reversible' }],
    functions: () => [{ name: 'cad.create_point', description: '', parameters: { type: 'object', properties: {} } }],
    async call(name, args) {
      if (name === 'cad.create_point') {
        stack.push({ objects: [...documentState.objects], depth: documentState.depth })
        documentState.objects = [
          ...documentState.objects,
          { id: `pt-${documentState.objects.length + 1}`, kind: 'point', point: args.point },
        ]
        documentState.depth += 1
        return { ok: true, value: { id: `pt-${documentState.objects.length}` }, content: [{ type: 'text', text: '已创建点' }] }
      }
      return { ok: false, error: '未知工具' }
    },
  }
  let step = 0
  const events = []
  const runtime = createSessionRuntime({
    streamChat: async () => {
      step += 1
      if (step === 1) {
        return callReply(
          toolCall('c1', 'cad_create_point', { point: [0, 0, 0] }),
          toolCall('c2', 'cad_create_point', { point: [1, 0, 0] }),
        )
      }
      return textReply('画了两个点。')
    },
    getTools: () => tools,
    getDocument: source,
    onEvent: (event) => events.push(event),
  })

  await runtime.submit('画两个点')
  const summary = events.find((event) => event.type === 'turn_summary')
  assert.equal(summary.undoSteps, 2)
  assert.equal(summary.canUndoTurn, true)
  assert.equal(documentState.objects.length, 2)
  assert.equal(documentState.depth, 2)

  const undone = await runtime.undoLastTurn()
  assert.equal(undone.ok, true)
  assert.equal(undone.undoneSteps, 2)
  assert.equal(documentState.objects.length, 0)
  assert.equal(documentState.depth, 0)
  assert.ok(events.some((event) => event.type === 'turn_undone' && event.steps === 2))

  // 重复撤销被拒绝
  const second = await runtime.undoLastTurn()
  assert.equal(second.ok, false)
  assert.equal(second.code, 'already-undone')

  // 下一轮写入后用户又手动改了一步 → 拒绝误撤销
  step = 0
  await runtime.submit('再画两个点')
  stack.push({ objects: [...documentState.objects], depth: documentState.depth })
  documentState.objects = [...documentState.objects, { id: 'manual-1', kind: 'point', point: [9, 9, 9] }]
  documentState.depth += 1
  const guarded = await runtime.undoLastTurn()
  assert.equal(guarded.ok, false)
  assert.equal(guarded.code, 'depth-changed')
  assert.equal(documentState.objects.length, 3, '被拒绝后文档不受影响')
})

/* ─────────────────── P323 并发 / 撤销 / 压缩回归 ─────────────────── */

const abortError = () => {
  const error = new Error('已停止')
  error.name = 'AbortError'
  return error
}

/** 假文档源：对象数组 + undo 栈；写入必须经过 store 的一条 undo。 */
function docFixture({ undoFailAfter = Number.POSITIVE_INFINITY } = {}) {
  const stack = []
  const documentState = {
    objects: [],
    layers: [{ id: 'ly-1', name: '默认图层' }],
    depth: 0,
  }
  let undoCalls = 0
  const state = { undoFailAfter }
  const source = () => ({
    document: { objects: documentState.objects, layers: documentState.layers },
    history: { depth: documentState.depth, canUndo: documentState.depth > 0 },
    session: {
      undo() {
        undoCalls += 1
        if (undoCalls > state.undoFailAfter) return { ok: false, error: '磁盘只读' }
        const previous = stack.pop()
        if (!previous) return { ok: false, error: '没有可撤销' }
        documentState.objects = previous.objects
        documentState.depth = previous.depth
        return { ok: true }
      },
    },
  })
  const tools = {
    list: () => [
      { name: 'cad.create_point', impact: 'reversible' },
      { name: 'struct.get_document', impact: 'read' },
    ],
    functions: () => [
      { name: 'cad.create_point', description: '', parameters: { type: 'object', properties: {} } },
      { name: 'struct.get_document', description: '', parameters: { type: 'object', properties: {} } },
    ],
    async call(name, args) {
      if (name === 'cad.create_point') {
        stack.push({ objects: [...documentState.objects], depth: documentState.depth })
        documentState.objects = [
          ...documentState.objects,
          { id: `pt-${documentState.objects.length + 1}`, kind: 'point', point: args.point },
        ]
        documentState.depth += 1
        return { ok: true, value: { id: `pt-${documentState.objects.length}` }, content: [{ type: 'text', text: '已创建点' }] }
      }
      return { ok: true, value: { objects: [] }, content: [{ type: 'text', text: 'ok' }] }
    },
  }
  return { documentState, state, source, tools }
}

test('P323 followup 自动启动后 /stop 仍能 abort 在途请求（abort 所有权不被上层 finally 清空）', async () => {
  const events = []
  let calls = 0
  let abortObserved = false
  const runtime = createSessionRuntime({
    streamChat: async (request, { signal }) => {
      calls += 1
      if (calls === 1) return textReply('第一轮完成。')
      return new Promise((resolve, reject) => {
        if (signal?.aborted === true) {
          abortObserved = true
          reject(abortError())
          return
        }
        signal?.addEventListener(
          'abort',
          () => {
            abortObserved = true
            reject(abortError())
          },
          { once: true },
        )
      })
    },
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    onEvent: (event) => events.push(event),
  })

  const first = runtime.submit('第一轮')
  await waitFor(() => calls === 1, '第一轮开始')
  runtime.submit('followup 后续', 'followup')
  await first
  await waitFor(() => calls === 2, 'followup 自动启动为第二轮')
  assert.equal(runtime.status, 'running', 'followup 是新的运行中 turn')

  const stopped = await runtime.stop('用户停止')
  await runtime.whenSettled()
  assert.equal(abortObserved, true, 'followup 的 abort 必须真的触发，/stop 不能是空操作')
  assert.equal(stopped.status, 'stopped')
  assert.equal(runtime.status, 'stopped')
  assert.ok(events.some((event) => event.type === 'stopped'))
})

test('P323 计划互斥：双击批准只起一个 DAG；双击恢复只起一个执行器', async () => {
  const events = []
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
    ],
  })
  let taskCalls = 0
  let blocking = false
  const runtime = createSessionRuntime({
    streamChat: async (request, { signal }) => {
      const key = lastUser(request)
      if (request.role === 'planner') return textReply(planJson(plan))
      if (request.role === 'reviewer') return textReply(reviewJson('pass'))
      if (key.includes('【任务 T1】')) {
        taskCalls += 1
        if (blocking && taskCalls === 1) {
          return new Promise((resolve, reject) => {
            signal?.addEventListener(
              'abort',
              () => reject(abortError()),
              { once: true },
            )
          })
        }
        return textReply('T1 完成')
      }
      return textReply('未匹配')
    },
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    onEvent: (event) => events.push(event),
  })
  runtime.setPlanMode(true)
  await runtime.submit('计划模式：互斥演示')

  // 同一 tick 连点批准：第二个必须在任何 await 之前被 planExecutionLock 挡住。
  const first = runtime.approvePlan(runtime.planCopy())
  const second = runtime.approvePlan(runtime.planCopy())
  const [accepted, duplicated] = await Promise.all([first, second])
  assert.equal(duplicated.ok, false, '第二个批准请求必须被拒绝')
  assert.match(String(duplicated.error), /正在批准或执行|仍在运行/)
  assert.equal(accepted.status, 'done')
  assert.equal(events.filter((event) => event.type === 'plan_approved').length, 1, '只能有一个 DAG')
  assert.equal(taskCalls, 1, '任务只执行一次')

  // 再跑一次：第一次任务阻塞，停止后 halted；随后双击「继续」也只能起一个执行器。
  blocking = true
  taskCalls = 0
  const running = runtime.approvePlan(runtime.planCopy())
  await waitFor(() => taskCalls === 1, '阻塞任务开始')
  await runtime.stop('用户停止')
  const halted = await running
  assert.equal(halted.status, 'stopped')
  assert.equal(runtime.planStatus, 'halted')
  blocking = false

  const resumedFirst = runtime.resumePlan()
  const resumedSecond = runtime.resumePlan()
  const [resumed, duplicateResume] = await Promise.all([resumedFirst, resumedSecond])
  assert.equal(duplicateResume.ok, false, '第二个恢复请求必须被拒绝')
  assert.equal(resumed.status, 'done')
  assert.equal(events.filter((event) => event.type === 'plan_resumed').length, 1, '只能有一个恢复执行器')
})

test('P323 撤销部分失败：扣减剩余步数、下一次只回退剩余；旧 turnId 被拒绝', async () => {
  const { documentState, state, source, tools } = docFixture({ undoFailAfter: 1 })
  let step = 0
  const events = []
  const runtime = createSessionRuntime({
    streamChat: async () => {
      step += 1
      if (step === 1) {
        return callReply(
          toolCall('c1', 'cad_create_point', { point: [0, 0, 0] }),
          toolCall('c2', 'cad_create_point', { point: [1, 0, 0] }),
        )
      }
      return textReply('画了两个点。')
    },
    getTools: () => tools,
    getDocument: source,
    onEvent: (event) => events.push(event),
  })

  await runtime.submit('画两个点')
  const summary = events.find((event) => event.type === 'turn_summary')
  assert.equal(summary.undoSteps, 2)
  const firstTurnId = summary.turnId

  // 第一步 undo 成功、第二步失败：必须如实返回 1/1，而不是 ok:true。
  const partial = await runtime.undoLastTurn(firstTurnId)
  assert.equal(partial.ok, false)
  assert.equal(partial.undoneSteps, 1)
  assert.equal(partial.remainingSteps, 1)
  assert.match(String(partial.message), /已回退 1 步，剩余 1 步/)
  assert.equal(runtime.lastTurnUndo.steps, 1, '剩余步数必须落状态，下一次不能重复整轮回退')
  assert.equal(documentState.depth, 1)
  assert.ok(events.some((event) => event.type === 'turn_undo_partial' && event.remainingSteps === 1))

  // 恢复写入能力后只回退剩余 1 步，深度归零。
  state.undoFailAfter = Number.POSITIVE_INFINITY
  const rest = await runtime.undoLastTurn(firstTurnId)
  assert.equal(rest.ok, true)
  assert.equal(rest.undoneSteps, 1)
  assert.equal(documentState.depth, 0)

  // 新的一轮有写：旧 turnId 的按钮必须被拒绝，文档不受影响。
  step = 0
  await runtime.submit('再画一个点')
  const newSummary = events.filter((event) => event.type === 'turn_summary').at(-1)
  assert.notEqual(newSummary.turnId, firstTurnId)
  const stale = await runtime.undoLastTurn(firstTurnId)
  assert.equal(stale.ok, false)
  assert.equal(stale.code, 'stale-turn')
  assert.equal(documentState.depth, 2, '过期撤销不能碰当前这一轮')
  const current = await runtime.undoLastTurn(newSummary.turnId)
  assert.equal(current.ok, true)
  assert.equal(documentState.depth, 0)
})

test('P323 计划执行也记 turnDocBefore/lastTurnUndo：批准后可轮级撤销', async () => {
  const { documentState, source, tools } = docFixture()
  const events = []
  const plan = planObject({
    tasks: [
      {
        id: 'T1',
        title: '改点',
        objective: '创建一个点',
        dependsOn: [],
        assignee: 'modeler',
        tools: ['cad.create_point'],
        writes: true,
        acceptance: ['点已创建'],
      },
    ],
  })
  let modelerCalls = 0
  const runtime = createSessionRuntime({
    streamChat: async (request) => {
      const key = lastUser(request)
      if (request.role === 'planner') return textReply(planJson(plan))
      if (request.role === 'reviewer') return textReply(reviewJson('pass'))
      if (key.includes('【任务 T1】')) {
        modelerCalls += 1
        if (modelerCalls === 1) return callReply(toolCall('c1', 'cad_create_point', { point: [2, 0, 0] }))
        return textReply('点已创建。')
      }
      return textReply('未匹配')
    },
    getTools: () => tools,
    getDocument: source,
    onEvent: (event) => events.push(event),
  })
  runtime.setPlanMode(true)
  await runtime.submit('计划模式：创建一个点')
  const approved = await runtime.approvePlan(runtime.planCopy())
  assert.equal(approved.status, 'done')
  assert.equal(documentState.depth, 1)

  const undo = runtime.lastTurnUndo
  assert.ok(undo !== null, '计划执行完必须有 lastTurnUndo')
  assert.match(String(undo.turnId), /^plan-/)
  assert.equal(undo.steps, 1)
  const summary = events.filter((event) => event.type === 'turn_summary').at(-1)
  assert.equal(summary.turnId, undo.turnId)
  assert.equal(summary.canUndoTurn, true)

  const undone = await runtime.undoLastTurn(undo.turnId)
  assert.equal(undone.ok, true)
  assert.equal(documentState.depth, 0)
})

test('P323 compactAsync：等摘要期间持锁；二次压缩不覆盖旧摘要；droppedMessages 精确', async () => {
  const events = []
  const runtime = createSessionRuntime({
    streamChat: async (request) => textReply(`回复 ${lastUser(request).slice(0, 12)}`),
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    onEvent: (event) => events.push(event),
  })

  // 造 4 轮长历史，确保超过 24k 预算、至少丢最旧一轮。
  for (let index = 1; index <= 4; index += 1) {
    await runtime.submit(`第 ${index} 轮 ${'x'.repeat(9000)}`)
  }
  const beforeHistory = [...runtime.history]

  let releaseSummary
  const summarizeGate = new Promise((resolve) => {
    releaseSummary = resolve
  })
  const firstCompaction = runtime.compactAsync({
    summarize: async ({ droppedMessages, droppedTurns }) => {
      assert.ok(droppedTurns >= 1)
      // 摘要参数来自原始历史前缀（不是数组长度差切出来的错位区间）。
      assert.equal(droppedMessages.every((message) => message.role !== 'system'), true)
      await summarizeGate
      return '旧摘要 A：H400x200 与 DEAD。'
    },
  })

  // 摘要还没回来：第二次压缩被锁拒绝；新 turn 等待锁，不得插进历史中间。
  const duplicate = await runtime.compactAsync()
  assert.equal(duplicate.status, 'busy')
  assert.equal(duplicate.reason, 'compacting')
  const blockedSubmit = runtime.submit('压缩期间的新消息')
  assert.equal(runtime.status, 'idle', '新 turn 必须等压缩落盘后才开始')

  releaseSummary()
  const compacted = await firstCompaction
  assert.equal(compacted.status, 'compacted')
  assert.equal(compacted.semanticSummary, true)
  const waited = await blockedSubmit
  assert.equal(waited.status, 'done')
  assert.ok(runtime.history.some((message) => message.role === 'user' && /压缩期间的新消息/.test(String(message.content))))

  // 再攒两轮长消息触发第二次压缩：旧摘要不能被新摘要覆盖。
  await runtime.submit(`第 5 轮 ${'y'.repeat(9000)}`)
  const compactedEvents = () => events.filter((event) => event.type === 'context_compacted')
  const previousSummary = compactedEvents().at(-1)?.summary ?? ''
  assert.match(previousSummary, /旧摘要 A/)
  await runtime.submit(`第 6 轮 ${'z'.repeat(9000)}`)
  await runtime.submit(`第 7 轮 ${'w'.repeat(9000)}`)
  const second = await runtime.compactAsync({ summarize: async () => '新摘要 B：新增支座。' })
  assert.equal(second.status, 'compacted')
  const finalSummary = compactedEvents().at(-1)?.summary ?? ''
  assert.match(finalSummary, /旧摘要 A/, '二次压缩不能把第一次的摘要覆盖掉')
  assert.match(finalSummary, /新摘要 B/)
  assert.ok(beforeHistory.length > 0)
})

test('M3 python.run_batch_ops undo 对账：失败回滚不记 writesApplied；recorded:false 且 delta===0 不误报 write_undo_missing；recorded:true 且 delta===1 对账通过', async () => {
  const scenarios = [
    {
      name: '失败/回滚（value.ok === false）',
      mode: 'failed',
      delta: 0,
      value: {
        ok: false,
        source: 'python-sandbox',
        durationMs: 12,
        stdout: '',
        stderr: '',
        appliedCount: 0,
        recorded: false,
        rolledBack: true,
        rejectedOps: [{ index: 0, tool: 'struct.run', reason: '禁止求解' }],
        error: { code: 'batch-rejected', message: '批量操作校验失败' },
      },
      expectWritesApplied: 0,
      expectMissing: 0,
      expectChecked: 0,
      expectAuditPassed: false,
      expectToolOk: false,
    },
    {
      name: '幂等空写（value.ok === true && value.recorded === false && delta === 0）',
      mode: 'unrecorded',
      delta: 0,
      value: {
        ok: true,
        source: 'python-sandbox',
        durationMs: 8,
        stdout: '',
        stderr: '',
        appliedCount: 0,
        recorded: false,
        ops: [],
      },
      expectWritesApplied: 1,
      expectMissing: 0,
      expectChecked: 0,
      expectAuditPassed: false,
      expectToolOk: true,
    },
    {
      name: '正常落库（value.ok === true && value.recorded === true && delta === 1）',
      mode: 'recorded',
      delta: 1,
      value: {
        ok: true,
        source: 'python-sandbox',
        durationMs: 20,
        stdout: 'ok\n',
        stderr: '',
        appliedCount: 4,
        recorded: true,
        ops: [{ tool: 'struct.add_member', args: {} }],
      },
      expectWritesApplied: 1,
      expectMissing: 0,
      expectChecked: 1,
      expectAuditPassed: true,
      expectToolOk: true,
    },
  ]

  for (const scenario of scenarios) {
    const events = []
    const requests = []
    const documentState = { depth: 0 }
    const tools = {
      list: () => [{ name: 'python.run_batch_ops', impact: 'reversible' }],
      functions: () => [
        { name: 'python.run_batch_ops', description: '', parameters: { type: 'object', properties: {} } },
      ],
      async call(_name, _args, options) {
        assert.deepEqual(options, { confirmed: true })
        documentState.depth += scenario.delta
        return {
          ok: true,
          value: scenario.value,
          content: [{ type: 'text', text: scenario.name }],
        }
      },
    }
    let step = 0
    const runtime = createSessionRuntime({
      streamChat: async (request) => {
        requests.push(request)
        step += 1
        if (step === 1) {
          return callReply(
            toolCall(`batch-${scenario.mode}`, 'python_run_batch_ops', { code: 'import bio' }),
          )
        }
        return textReply('完成')
      },
      getTools: () => tools,
      getDocument: () => ({ document: { objects: [], layers: [] }, history: documentState }),
      onEvent: (event) => events.push(event),
    })

    const res = await runtime.submit(`运行 ${scenario.mode}`)
    assert.equal(res.status, 'done', scenario.name)
    assert.equal(runtime.writesApplied, scenario.expectWritesApplied, scenario.name)
    const finished = events.find((event) => event.type === 'turn_finished')
    assert.ok(finished, scenario.name)
    assert.equal(finished.writesApplied, scenario.expectWritesApplied, scenario.name)
    assert.equal(
      events.filter((event) => event.type === 'write_undo_missing').length,
      scenario.expectMissing,
      scenario.name,
    )
    assert.equal(finished.undoAudit.missing, scenario.expectMissing, scenario.name)
    assert.equal(finished.undoAudit.checked, scenario.expectChecked, scenario.name)
    assert.equal(
      events.some((event) => event.type === 'write_audit' && event.ok === true && event.undoDelta === 1),
      scenario.expectAuditPassed,
      scenario.name,
    )
    const toolEvent = events.find((event) => event.type === 'tool' && event.name === 'python.run_batch_ops')
    assert.ok(toolEvent, scenario.name)
    assert.equal(toolEvent.ok, scenario.expectToolOk, scenario.name)
    assert.deepEqual(toolEvent.value, scenario.value, scenario.name)

    // 验证发回模型的 role:tool 消息保留诊断并在 value.ok === false 时标记 ok: false
    const modelToolMsg = (requests[1]?.messages ?? []).find((msg) => msg.role === 'tool')
    assert.ok(modelToolMsg, scenario.name)
    const parsedPayload = JSON.parse(modelToolMsg.content)
    assert.equal(parsedPayload.ok, scenario.expectToolOk, scenario.name)
    if (!scenario.expectToolOk) {
      assert.equal(parsedPayload.error, '批量操作校验失败', scenario.name)
      assert.equal(parsedPayload.result.rolledBack, true, scenario.name)
    }
  }
})

/* ───────────────────────── 图片附件（MVP：空闲普通对话） ───────────────────────── */

const imageAttachment = {
  id: `${'a'.repeat(64)}.png`,
  mime: 'image/png',
  name: 'shot.png',
  size: 123,
  width: 640,
  height: 480,
}

test('图片附件：turn_started / 会话快照 / 模型请求 / 历史都只带引用，图片-only 也能跑', async () => {
  const synced = []
  const session = {
    append: async () => null,
    syncMessages: async (messages) => {
      synced.push(structuredClone(messages))
    },
  }
  const { runtime, events, requests } = harness({
    handler: async () => textReply('看到了'),
    runtimeOptions: { session },
  })
  const result = await runtime.submit('', 'followup', { attachments: [imageAttachment] })
  assert.equal(result.status, 'done')

  const started = events.find((event) => event.type === 'turn_started')
  assert.deepEqual(started.attachments, [imageAttachment])

  const request = requests[0]?.request
  // 默认尾随上下文会先插一条 user 数据消息；当前用户消息是最后一条 user。
  const userMessage = request.messages.filter((message) => message.role === 'user').at(-1)
  assert.equal(userMessage.content, '')
  assert.deepEqual(userMessage.attachments, [imageAttachment])

  assert.ok(
    synced.some((messages) =>
      messages.some(
        (message) =>
          message.role === 'user' &&
          message.content === '' &&
          Array.isArray(message.attachments) &&
          message.attachments[0]?.id === imageAttachment.id,
      ),
    ),
    '同步给会话快照的 user 消息必须保留附件引用（不丢图片-only）',
  )
  assert.deepEqual(runtime.history.at(-2)?.attachments, [imageAttachment])
  assert.equal(runtime.history.at(-2)?.content, '')
})

test('restore / conversationOf：图片-only 消息不被空 content 过滤掉', () => {
  assert.deepEqual(
    conversationOf([
      { role: 'user', content: '', attachments: [imageAttachment] },
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: '', attachments: [{ id: 'bad' }] },
    ]),
    [
      { role: 'user', content: '', attachments: [imageAttachment] },
      { role: 'assistant', content: 'ok' },
    ],
  )
  const { runtime, events } = harness({ handler: async () => textReply('不应调用') })
  runtime.restore({
    messages: [
      { role: 'user', content: '', attachments: [imageAttachment] },
      { role: 'assistant', content: '看到了' },
    ],
    plan: null,
    interrupted: false,
  })
  const restored = events.find((event) => event.type === 'restored')
  assert.deepEqual(restored.messages[0], {
    role: 'user',
    content: '',
    attachments: [imageAttachment],
  })
  assert.deepEqual(runtime.history[0]?.attachments, [imageAttachment])
})

test('图片附件：计划模式 / 运行中 / 控制命令都拒绝，且不丢图或入队', async () => {
  const { runtime, requests } = harness({ handler: async () => textReply('不应调用') })
  runtime.setPlanMode(true)
  const planResult = await runtime.submit('看图', 'followup', {
    attachments: [imageAttachment],
  })
  assert.deepEqual(planResult, { status: 'unsupported', reason: 'plan-mode-images' })
  assert.equal(requests.length, 0)
  runtime.setPlanMode(false)

  const control = await runtime.submit('停止', 'followup', {
    attachments: [imageAttachment],
  })
  assert.deepEqual(control, { status: 'unsupported', reason: 'control-with-images' })

  let release = () => {}
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const { runtime: busyRuntime, requests: busyRequests } = harness({
    handler: async () => {
      await gate
      return textReply('完成')
    },
  })
  const first = busyRuntime.submit('开始')
  await waitFor(() => busyRuntime.status === 'running', '第一轮开始')
  const busy = await busyRuntime.submit('', 'followup', {
    attachments: [imageAttachment],
  })
  assert.deepEqual(busy, { status: 'busy', reason: 'attachments-while-running' })
  assert.equal(busyRuntime.queue.list().length, 0, '图片不入队')
  release()
  await first
  assert.equal(busyRequests.length, 1)
})

test('L2 项目操作：面板确认回调传入运行时的 agent；不参与写计数/undo 对账', async () => {
  const confirmations = []
  let step = 0
  const { runtime, events, requests, tools } = harness({
    entries: [
      { name: 'file.list', impact: 'read', description: '列出当前项目目录' },
      { name: 'struct.update_member', impact: 'reversible' },
    ],
    handler: () => {
      step += 1
      return step === 1
        ? callReply(toolCall('c1', 'file_list', {}))
        : textReply('已列出。')
    },
    runtimeOptions: {
      getPermissionLevel: () => 'project',
      confirmProjectOperation: async (request) => {
        confirmations.push(request)
        return true
      },
    },
  })
  await runtime.submit('列出项目文件')
  await runtime.whenSettled()
  assert.equal(confirmations.length, 1)
  assert.equal(confirmations[0].name, 'file.list')
  assert.equal(tools.calls.length, 1)
  assert.deepEqual(tools.calls[0].options, { confirmed: true })
  assert.equal(
    events.some((event) => event.type === 'write_undo_missing'),
    false,
    '项目操作不得被当成文档写去对账 undo',
  )
  const finished = events.find((event) => event.type === 'turn_finished')
  assert.equal(finished?.writesApplied, 0)
  assert.ok(
    events.some(
      (event) =>
        event.type === 'tool' && event.name === 'file.list' && event.projectOperation === true,
    ),
  )
  const system = requests[0]?.request?.messages?.[0]?.content ?? ''
  assert.match(system, /【当前 AI 权限：L2 项目受控】/)
})
