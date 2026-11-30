/**
 * 会话运行时：turn / step / 停止 / 队列 / 计划审批 / 三角色协作的编排。
 *
 * 这一层不碰 DOM，也不直接发 HTTP——`streamChat`、工具桥、会话 API 全部注入，
 * 因此队列与 DAG 的关键路径可以在 Node 里用假模型跑完（见 test/runtime.test.js）。
 *
 * ## turn 与 step
 *
 * 一个 **turn** = 用户的一次指令（或队列里的一条 followup）；一个 turn 里可能
 * 有多个 **step**（模型 → 工具 → 再模型）。每次 `streamChat` 是一次 step。
 * `signal` 检查在 step 边界：停止后不再发起新 step；已经执行的写不回滚。
 *
 * ## 队列
 *
 * - running 中提交：入队，默认 followup；可切 steer；
 * - steer 在**下一个 step 边界**注入（agent 的 `takeSteers`），带"（用户中途
 *   补充）"标记；followup 在当前 turn 结束后作为新 turn 自动发送；
 * - 停止 / 取消 / 别做了是控制命令，直接 interrupt，不入队。
 *
 * ## 计划
 *
 * 计划模式：planner 只读产出计划 → 服务端校验/存 → reviewer 复核计划 →
 * 面板编辑/批准/退回。批准后执行器按 DAG 调度：写任务串行、只读最多 2 路、
 * 失败重试 1 次后暂停并汇报；全部完成后 reviewer 复核结果，`needs_revision`
 * 生成修复任务交 modeler，最多 2 轮，超限 `escalated`。停止 → `halted`，
 * 可显式恢复（resume），未启动任务保持 pending。
 *
 * ## 角色
 *
 * 每个角色独立系统提示 + 工具白名单 + 独立 step 循环；事件都带 `role`。
 * 队长（主会话）唯一对用户回复；角色之间通过 session 的 `subagent_message`
 * 事件通信（本文件在关键交接处 append）。
 */

import { DEFAULT_SYSTEM_PROMPT, NO_TOOLS_TEXT, createAgent } from './agent.js'
import { createCommandQueue, isControlCommand } from './queue.js'
import {
  createPlanScheduler,
  normalizePlan,
  parsePlanFromText,
  validateClientPlan,
} from './plan.js'
import {
  ROLE_LABELS,
  buildPlanReviewUserMessage,
  buildPlanRevisionUserMessage,
  buildPlanUserMessage,
  buildRepairUserMessage,
  buildResultReviewUserMessage,
  buildTaskUserMessage,
  createRoleTools,
  isReadOnlyRole,
  parseReviewVerdict,
  roleSystemPrompt,
  toolCatalog,
} from './roles.js'
import { t } from './i18n.js'
import { buildDomainSystemPrompt, buildDynamicContext } from './prompts/struct-domain.js'

/** 单轮默认 step 上限（与 agent 默认一致）。 */
const DEFAULT_MAX_STEPS = 8
/** 角色 turn 的 step 上限（计划任务更聚焦，给 6 步足够）。 */
const DEFAULT_ROLE_MAX_STEPS = 6
/** 复核最多轮数（needs_revision 后可修复的轮次）。 */
const MAX_REVIEW_ROUNDS = 2
/** 只读任务并发上限（写任务仍然独占）。 */
const MAX_CONCURRENT_READS = 2

/** 异常 → 一行可显示文本。 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 从 agent 的消息历史里只保留对话（去掉 system / tool 过程）。 */
export function conversationOf(messages) {
  if (!Array.isArray(messages)) return []
  return messages
    .filter((message) => message?.role === 'user' || message?.role === 'assistant')
    .map((message) => ({ role: message.role, content: message.content ?? '' }))
    .filter((message) => message.content !== '')
}

/**
 * 造一个会话运行时。
 *
 * @param options.streamChat `(request, {signal, onDelta}) => Promise<{message, finishReason}>`
 * @param options.getTools 工具桥（每次 turn / 角色时现取）
 * @param options.session 会话客户端（可选；没有时只在本地工作）
 * @param options.onEvent 界面事件回调
 * @param options.onConfirm 不可撤销操作的二次确认 `(request) => Promise<boolean>`
 * @param options.maxSteps 主会话单轮 step 上限
 * @param options.roleMaxSteps 角色 turn 的 step 上限
 * @param options.now 时钟（预算）
 */
export function createSessionRuntime(options = {}) {
  const streamChat = options.streamChat
  if (typeof streamChat !== 'function') {
    throw new Error('createSessionRuntime 需要一个 streamChat 函数')
  }
  const getTools = typeof options.getTools === 'function' ? options.getTools : () => null
  /**
   * 动态上下文的读取函数（可选）：返回对象（见 `buildDynamicContext`）或已拼好的字符串。
   *
   * 只读快照，运行时在**每次模型调用前**现取；任何异常都退化为空上下文——
   * 上下文坏了不该让整轮对话失败。
   */
  const getContext = typeof options.getContext === 'function' ? options.getContext : undefined
  const session = options.session ?? null
  const emitRaw = typeof options.onEvent === 'function' ? options.onEvent : () => {}
  const onConfirm = typeof options.onConfirm === 'function' ? options.onConfirm : undefined
  const maxSteps =
    Number.isInteger(options.maxSteps) && options.maxSteps > 0 ? options.maxSteps : DEFAULT_MAX_STEPS
  const roleMaxSteps =
    Number.isInteger(options.roleMaxSteps) && options.roleMaxSteps > 0
      ? options.roleMaxSteps
      : DEFAULT_ROLE_MAX_STEPS
  const now = typeof options.now === 'function' ? options.now : () => Date.now()

  const queue = createCommandQueue({
    onChange: (items) => {
      emit({ type: 'queue_changed', items, summary: queue.summary() })
    },
  })

  /** 对外状态。 */
  const state = {
    status: 'idle',
    mode: 'chat',
    planMode: false,
    history: [],
    plan: null,
    planStatus: null,
    planReason: undefined,
    planReview: null,
    taskStatus: {},
    scheduler: null,
    turnSeq: 0,
    roleTurnSeq: 0,
    writesApplied: 0,
    /** 本轮（或本次计划执行）已生效的写操作数；停止文案用它。 */
    turnWrites: 0,
    /** 计划执行期间的模型 step 计数（预算）。 */
    planSteps: 0,
    /** 提案暂停时保留的 agent，apply/cancel 从同一处继续。 */
    pendingAgent: null,
    pendingTurnId: null,
    lastTurn: null,
    interrupted: false,
    sessionAvailable: session !== null,
  }

  let abort = null
  let stopRequested = false
  let activeRun = null
  /** 尚未完成的会话事件写入（whenSettled 等它）。 */
  const pendingAppends = new Set()

  const emit = (event) => {
    try {
      emitRaw(event)
    } catch {
      // 界面回调坏了不能中断编排
    }
  }

  /** 追加会话事件（fire-and-forget；失败只在 UI 提示一次）。 */
  const append = (events) => {
    if (session === null || !Array.isArray(events) || events.length === 0) return
    let promise
    try {
      promise = Promise.resolve(session.append(events)).catch((error) => {
        emit({ type: 'session_error', message: messageOf(error) })
        return null
      })
    } catch (error) {
      emit({ type: 'session_error', message: messageOf(error) })
      return
    }
    pendingAppends.add(promise)
    void promise.finally(() => pendingAppends.delete(promise))
  }

  const syncMessages = (messages = state.history) => {
    if (session === null) return
    try {
      const promise = Promise.resolve(session.syncMessages(messages)).catch(() => null)
      pendingAppends.add(promise)
      void promise.finally(() => pendingAppends.delete(promise))
    } catch {
      // 同步消息失败不影响本地会话
    }
  }

  const setStatus = (status) => {
    state.status = status
    emit({ type: 'status', status })
  }

  const setPlanStatus = (status, reason) => {
    state.planStatus = status
    if (reason !== undefined) state.planReason = reason
    emit({ type: 'plan_status', status, plan: state.plan, tasks: state.taskStatus, ...(reason === undefined ? {} : { reason }) })
    append([{ type: 'task_changed', data: { planStatus: status, ...(reason === undefined ? {} : { reason }) } }])
  }

  const updateTask = (taskId, status, note) => {
    state.taskStatus[taskId] = status
    emit({ type: 'task_changed', taskId, status, note, plan: state.plan, tasks: state.taskStatus })
    append([{ type: 'task_changed', data: { taskId, status, ...(note === undefined ? {} : { note }) } }])
  }

  const toolNamesHint = () => t('ai.prompt.tool-names')

  /**
   * 拼动态上下文并按 profile 选领域段：一次 turn 只读一次 `getContext()`。
   *
   * 领域选择与动态上下文必须来自**同一份**快照：分两次调用会读到不同状态
   * （例如用户恰好在两次调用之间切了专业），系统提示就会出现“建筑方案身份 +
   * 结构 profile 能力”的自相矛盾。快照里的 `profile` / `profileCapabilities`
   * 原样交给 `buildDomainSystemPrompt`；读不到时由它回退结构领域段。
   *
   * @param tools 本角色实际可调用的工具表（planner / reviewer 已过滤）
   * @returns {{dynamicContext:string, profile?:unknown, profileCapabilities?:unknown}}
   */
  const contextSnapshotFor = (tools) => {
    let provided
    try {
      provided = getContext === undefined ? undefined : getContext()
    } catch {
      provided = undefined
    }
    if (typeof provided === 'string') return { dynamicContext: provided }
    const base =
      provided !== null && typeof provided === 'object' && !Array.isArray(provided)
        ? { ...provided }
        : {}
    let dynamicContext = ''
    try {
      dynamicContext = buildDynamicContext({ ...base, tools: toolCatalog(tools) })
    } catch {
      dynamicContext = ''
    }
    return {
      dynamicContext,
      profile: base.profile,
      profileCapabilities: base.profileCapabilities,
    }
  }

  /** 取工具表；getter 抛错时按"没有工具"处理（与面板同口径）。 */
  const toolsNow = () => {
    try {
      return getTools()
    } catch {
      return null
    }
  }

  /**
   * 跑一个角色 turn：独立系统提示 + 白名单工具 + 独立循环。
   *
   * @returns agent 的 `{status, text, messages}`；被停止时 `status:'stopped'`
   */
  const runRoleTurn = async ({ role, userMessage, taskId, autoApplyWrites = false, history = [] }) => {
    const roleTools = createRoleTools(role, toolsNow())
    const context = contextSnapshotFor(roleTools)
    const agent = createAgent({
      chat: (request, chatOptions) =>
        streamChat(request, {
          ...(chatOptions?.signal === undefined ? {} : { signal: chatOptions.signal }),
          ...(chatOptions?.onDelta === undefined ? {} : { onDelta: chatOptions.onDelta }),
        }),
      getTools: () => roleTools,
      ...(onConfirm === undefined ? {} : { onConfirm }),
      systemPrompt: buildDomainSystemPrompt({
        rolePrompt: roleSystemPrompt(role, toolNamesHint()),
        dynamicContext: context.dynamicContext,
        profile: context.profile,
        profileCapabilities: context.profileCapabilities,
      }),
      maxSteps: roleMaxSteps,
    })
    emit({ type: 'role_started', role, label: ROLE_LABELS[role], labelText: ROLE_LABELS[role], taskId })
    const turnId = `${role}-${++state.roleTurnSeq}`
    try {
      return await agent.run(userMessage, {
        history,
        signal: abort?.signal,
        role,
        onEvent: (event) => handleAgentEvent(event, { role, turnId, taskId }),
        ...(autoApplyWrites ? { autoApplyWrites: true } : {}),
      })
    } catch (error) {
      // 角色 turn 的异常折成"这一步失败"，由执行器决定重试/暂停；
      // 往上抛会让整个计划以未捕获异常结束，用户只看到一句网络错误。
      // 用户停止导致的 abort 不是错误：静默返回 stopped，别在界面刷红字。
      const stopped = stopRequested || (error instanceof Error && error.name === 'AbortError')
      if (!stopped) emit({ type: 'error', role, taskId, message: messageOf(error) })
      return { status: stopped ? 'stopped' : 'error', text: messageOf(error), messages: [] }
    } finally {
      emit({ type: 'role_finished', role, label: ROLE_LABELS[role], taskId })
    }
  }

  /** 主会话（队长）的一轮：保留交互式提案与 steer。 */
  const runCaptainTurn = async (text) => {
    const context = contextSnapshotFor(toolsNow())
    const agent = createAgent({
      chat: (request, chatOptions) =>
        streamChat(request, {
          ...(chatOptions?.signal === undefined ? {} : { signal: chatOptions.signal }),
          ...(chatOptions?.onDelta === undefined ? {} : { onDelta: chatOptions.onDelta }),
        }),
      getTools: toolsNow,
      ...(onConfirm === undefined ? {} : { onConfirm }),
      systemPrompt: buildDomainSystemPrompt({
        basePrompt: DEFAULT_SYSTEM_PROMPT,
        dynamicContext: context.dynamicContext,
        profile: context.profile,
        profileCapabilities: context.profileCapabilities,
      }),
      maxSteps,
    })
    const turnId = `turn-${++state.turnSeq}`
    state.pendingAgent = null
    state.pendingTurnId = null
    state.lastTurn = { id: turnId, status: 'running', startedAt: now() }
    // 用户消息先同步到快照：刷新/关页面时，服务端至少要能恢复
    // "用户说了什么、turn 停在哪里"，而不是只剩一个空的 interrupted 标记。
    // 注意**不能**把它先塞进 state.history：agent.run 会再追加一次当前 user，
    // 历史里就会出现两条同样的指令（刷新恢复时可见）。
    emit({ type: 'turn_started', turnId, text })
    append([
      { type: 'turn_started', data: { turnId, text } },
      { type: 'session_note', data: { text: '队长开始一轮对话' } },
    ])
    syncMessages([...state.history, { role: 'user', content: text }])
    try {
      const result = await agent.run(text, {
        history: state.history,
        signal: abort?.signal,
        role: undefined,
        onEvent: (event) => handleAgentEvent(event, { turnId }),
        takeSteers: () => takeSteers(turnId),
      })
      if (result?.status === 'proposal') {
        state.pendingAgent = agent
        state.pendingTurnId = turnId
      }
      finishTurn(turnId, result, text)
      return result
    } catch (error) {
      const stopped = stopRequested || (error instanceof Error && error.name === 'AbortError')
      if (!stopped) {
        emit({ type: 'error', message: messageOf(error) })
        append([{ type: 'session_note', data: { text: `turn 失败：${messageOf(error)}` } }])
      }
      finishTurn(turnId, { status: stopped ? 'stopped' : 'error', messages: [] }, text)
      return { status: stopped ? 'stopped' : 'error', text: messageOf(error), messages: [] }
    } finally {
      if (state.lastTurn?.id === turnId && state.lastTurn.status === 'running') {
        state.lastTurn = { ...state.lastTurn, status: 'finished' }
      }
    }
  }

  /** 统一处理 agent 事件：补 role/taskId 后交给界面，并把工具事件写进会话。 */
  const handleAgentEvent = (event, context) => {
    if (event === null || typeof event !== 'object') return
    if (event.type === 'delta') {
      emit({ ...event, ...context })
      return
    }
    if (event.type === 'step') {
      if (state.planStatus === 'running' || state.planStatus === 'approved') {
        state.planSteps += 1
      }
      emit({ ...event, ...context })
      return
    }
    if (event.type === 'steer') {
      emit({ ...event, ...context })
      append([{ type: 'steer_injected', role: context.role, data: { text: event.text, turnId: context.turnId } }])
      return
    }
    if (event.type === 'tool_started') {
      append([
        {
          type: 'tool_called',
          ...(context.role === undefined ? {} : { role: context.role }),
          data: {
            name: event.name,
            arguments: event.arguments,
            readOnly: event.readOnly === true,
            taskId: context.taskId,
          },
        },
      ])
      emit({ ...event, ...context })
      return
    }
    if (event.type === 'tool') {
      if (event.readOnly !== true && event.ok === true && event.cancelled !== true) {
        state.writesApplied += 1
        state.turnWrites += 1
      }
      append([
        {
          type: 'tool_result',
          ...(context.role === undefined ? {} : { role: context.role }),
          data: {
            name: event.name,
            ok: event.ok === true,
            message: event.message,
            cancelled: event.cancelled === true,
            taskId: context.taskId,
          },
        },
      ])
      emit({ ...event, ...context })
      return
    }
    emit({ ...event, ...context })
  }

  /** 取走 steer 并记事件（step 边界由 agent 调）。 */
  const takeSteers = (turnId) => {
    const steers = queue.takeSteers()
    if (steers.length > 0) {
      emit({ type: 'queue_changed', items: queue.list(), summary: queue.summary() })
      append(
        steers.map((item) => ({
          type: 'queue_changed',
          data: { action: 'steer_taken', id: item.id, content: item.content, turnId },
        })),
      )
    }
    return steers.map((item) => item.content)
  }

  /** turn 收尾：历史、事件、消息同步，然后自动发 followup。 */
  const finishTurn = (turnId, result, text) => {
    // 旧的 turn 收尾迟到（例如停止后新 turn 已经开跑）：丢掉它的状态写入，
    // 只保留已经 emit 的流式内容，避免把新 turn 的界面冲成"已停止"。
    if (state.lastTurn !== null && state.lastTurn.id !== turnId) return
    const status = result?.status ?? 'done'
    const stopped = status === 'stopped'
    const waiting = status === 'proposal'
    if (Array.isArray(result?.messages) && result.messages.length > 0) {
      state.history = conversationOf(result.messages)
    } else if (text !== undefined && state.history.at(-1)?.content !== text) {
      state.history = [...state.history, { role: 'user', content: text }]
    }
    if (state.lastTurn?.id === turnId) {
      state.lastTurn = {
        ...state.lastTurn,
        status: stopped ? 'stopped' : 'finished',
      }
    }
    if (!stopped) {
      // 停止事件由服务端 stop 端点写（避免同一件事两条 turn_stopped）；
      // 提案暂停不是 turn 结束，写一条 note 让日志能解释"为什么停在这里"。
      append([
        {
          type: waiting ? 'session_note' : status === 'error' ? 'session_note' : 'turn_finished',
          data: {
            turnId,
            status,
            writesApplied: state.turnWrites,
            ...(waiting ? { text: '等待用户确认提案' } : {}),
          },
        },
      ])
    }
    syncMessages()
    if (waiting) {
      // 提案未决：不自动发 followup（用户下一步是应用/取消）
      state.pendingAgent = state.pendingAgent ?? null
      state.pendingTurnId = turnId
      emit({ type: 'turn_waiting', turnId, proposal: result?.proposal })
      setStatus('idle')
      return
    }
    setStatus(stopped ? 'stopped' : 'idle')
    emit({
      type: 'turn_finished',
      turnId,
      status,
      text: result?.text,
      writesApplied: state.turnWrites,
    })
    if (!stopped && status !== 'error' && (status === 'done' || status === 'limit')) {
      const next = queue.shiftFollowup()
      if (next !== null) {
        emit({ type: 'queue_changed', items: queue.list(), summary: queue.summary() })
        append([{ type: 'queue_changed', data: { action: 'followup_started', id: next.id, content: next.content } }])
        // 新 turn：不阻塞当前调用栈的收尾
        void startTurn(next.content, { fromQueue: true })
      } else {
        promoteLeftoverSteers()
      }
    }
  }

  /**
   * turn 结束时还有没被注入的 steer：**升格成新 turn**，不静默丢。
   *
   * steer 的正常归宿是"下一个 step 边界"；真实 provider 的 step 只有 1–2 个，
   * 用户如果补得稍晚，那条补充就永远等不到边界。留在队列里既不会发送、
   * 也不会提醒，是最糟的失败模式——用户以为说了，实际没说。
   *
   * 停止（stopped）时不升格：用户已经明确叫停，队列保持原样由用户处置。
   */
  const promoteLeftoverSteers = () => {
    const steers = queue.takeSteers()
    if (steers.length === 0) return
    emit({ type: 'queue_changed', items: queue.list(), summary: queue.summary() })
    append([
      {
        type: 'queue_changed',
        data: { action: 'steer_promoted', ids: steers.map((item) => item.id), contents: steers.map((item) => item.content) },
      },
    ])
    emit({ type: 'steer_promoted', count: steers.length })
    const content = steers.map((item) => `（中途补充，上一轮已结束）${item.content}`).join('\n')
    void startTurn(content, { fromQueue: true })
  }

  /** 开一轮普通对话。 */
  const startTurn = async (text, options = {}) => {
    if (state.status === 'running') {
      return { status: 'busy' }
    }
    state.turnWrites = 0
    stopRequested = false
    abort = new AbortController()
    setStatus('running')
    const promise = runCaptainTurn(text)
    activeRun = promise
    try {
      return await promise
    } finally {
      if (activeRun === promise) activeRun = null
      // 提案暂停时保留 abort：apply / cancel 还要用同一个 signal 继续，
      // 停止也必须能打断继续后的模型调用。
      if (state.pendingAgent === null) abort = null
    }
  }

  /** 应用当前提案（用户点了"应用"）。 */
  const applyProposal = async () => {
    const agent = state.pendingAgent
    const turnId = state.pendingTurnId
    if (agent === null || turnId === null) return { status: 'no-proposal' }
    setStatus('running')
    state.turnWrites = 0
    const promise = (async () => {
      try {
        const result = await agent.apply()
        state.pendingAgent = null
        state.pendingTurnId = null
        finishTurn(turnId, result)
        return result
      } catch (error) {
        const stopped = stopRequested || (error instanceof Error && error.name === 'AbortError')
        if (!stopped) emit({ type: 'error', message: messageOf(error) })
        state.pendingAgent = null
        state.pendingTurnId = null
        finishTurn(turnId, { status: stopped ? 'stopped' : 'error', messages: [] })
        return { status: stopped ? 'stopped' : 'error', text: messageOf(error) }
      } finally {
        if (activeRun === promise) activeRun = null
        abort = null
      }
    })()
    activeRun = promise
    return promise
  }

  /** 取消当前提案（不调用变更工具，把 cancelled 回给模型继续收尾）。 */
  const cancelProposal = async () => {
    const agent = state.pendingAgent
    const turnId = state.pendingTurnId
    if (agent === null || turnId === null) return { status: 'no-proposal' }
    setStatus('running')
    const promise = (async () => {
      try {
        const result = await agent.cancel()
        state.pendingAgent = null
        state.pendingTurnId = null
        finishTurn(turnId, result)
        return result
      } catch (error) {
        emit({ type: 'error', message: messageOf(error) })
        return { status: 'error', text: messageOf(error) }
      } finally {
        if (activeRun === promise) activeRun = null
        abort = null
      }
    })()
    activeRun = promise
    return promise
  }

  /* ───────────────────────── 计划流程 ───────────────────────── */

  /**
   * planner turn 的公共骨架：产出 → 解析 → 服务端校验落计划 → reviewer 复核。
   *
   * `requestPlan`（首次生成）与 `revisePlan`（按退回原因重生成）共用这里：
   * 两者只差交给 planner 的用户消息，其余状态机完全一样，分成两份实现迟早漂移。
   */
  const runPlannerTurn = async ({ userMessage, text }) => {
    stopRequested = false
    state.turnWrites = 0
    state.planSteps = 0
    abort = new AbortController()
    setStatus('running')
    state.mode = 'plan'
    state.planMode = false
    const promise = (async () => {
      try {
        emit({ type: 'turn_started', role: 'planner', text, planMode: true })
        append([{ type: 'turn_started', role: 'planner', data: { text, planMode: true } }])
        syncMessages([...state.history, { role: 'user', content: text }])
        const result = await runRoleTurn({
          role: 'planner',
          userMessage,
          history: [],
        })
        if (result.status === 'stopped') {
          setStatus('stopped')
          emit({ type: 'turn_finished', status: 'stopped' })
          return { status: 'stopped' }
        }
        const parsed = parsePlanFromText(result.text, toolCatalog(toolsNow()))
        if (!parsed.ok) {
          emit({ type: 'plan_error', error: parsed.error, text: result.text })
          append([{ type: 'session_note', role: 'planner', data: { text: `计划解析失败：${parsed.error}` } }])
          setStatus('idle')
          emit({ type: 'turn_finished', status: 'error' })
          return { status: 'error', error: parsed.error }
        }
        state.plan = parsed.plan
        state.planStatus = 'proposed'
        state.planReason = undefined
        state.planReview = null
        state.taskStatus = {}
        emit({ type: 'plan_proposed', plan: parsed.plan, validation: parsed.validation })
        append([
          { type: 'subagent_message', role: 'planner', data: { from: 'planner', to: 'captain', kind: 'plan', summary: parsed.plan.goal } },
        ])
        // 服务端校验并落计划（不可信输入：客户端的面板编辑也可能被改）
        let serverAccepted = true
        if (session !== null) {
          const proposed = await session.plan('propose', {
            plan: parsed.plan,
            availableTools: toolCatalog(toolsNow()),
          })
          if (proposed === null || proposed.ok !== true) {
            serverAccepted = false
            emit({
              type: 'plan_invalid',
              issues: proposed?.issues ?? [],
              error: proposed?.error ?? '计划提交失败（会话不可用）',
            })
          }
        }
        if (!serverAccepted) {
          setStatus('idle')
          emit({ type: 'turn_finished', status: 'error' })
          return { status: 'error', plan: parsed.plan }
        }
        // reviewer 独立复核计划（只读；用户仍可编辑/批准）
        const review = await reviewPlanTurn(parsed.plan)
        state.planReview = review
        emit({ type: 'plan_review', review })
        setStatus('idle')
        emit({ type: 'turn_finished', status: 'done', plan: parsed.plan })
        return { status: 'done', plan: parsed.plan, review }
      } catch (error) {
        emit({ type: 'error', message: messageOf(error) })
        setStatus('idle')
        return { status: 'error', error: messageOf(error) }
      } finally {
        if (activeRun === promise) activeRun = null
        abort = null
      }
    })()
    activeRun = promise
    return promise
  }

  /** 计划模式：planner 只读产出计划 → 服务端 propose → reviewer 复核。 */
  const requestPlan = async (text) => {
    if (state.status === 'running') return { status: 'busy' }
    return runPlannerTurn({
      userMessage: buildPlanUserMessage(text, toolCatalog(toolsNow())),
      text,
    })
  }

  /**
   * 计划被退回后，按退回原因让 planner **重生成**（而不是让用户重打字）。
   *
   * 只在 `returned` 状态可用：没有退回原因就没有可执行的修订指令，
   * 直接拒绝，避免"点了一下什么都没发生"。
   */
  const revisePlan = async () => {
    if (state.status === 'running') return { status: 'busy', ok: false, error: '当前仍在运行，先停止再重生成计划。' }
    if (state.plan === null || state.planStatus !== 'returned') {
      return { status: 'idle', ok: false, error: '只有已退回的计划才能按原因重生成。' }
    }
    const reason = typeof state.planReason === 'string' ? state.planReason.trim() : ''
    if (reason === '') {
      return { status: 'idle', ok: false, error: '计划没有退回原因：先退回并写明要改什么。' }
    }
    return runPlannerTurn({
      userMessage: buildPlanRevisionUserMessage(state.plan, reason, toolCatalog(toolsNow())),
      text: `按退回原因重生成计划：${reason}`,
    })
  }

  /** reviewer 复核计划（结果只作参考，用户有最终决定权）。 */
  const reviewPlanTurn = async (plan) => {
    const result = await runRoleTurn({
      role: 'reviewer',
      userMessage: buildPlanReviewUserMessage(plan, toolCatalog(toolsNow())),
      history: [],
    })
    if (result.status === 'stopped') return { ok: false, aborted: true, error: '已停止' }
    const verdict = parseReviewVerdict(result.text)
    const review = {
      ok: verdict.ok,
      ...(verdict.ok
        ? { verdict: verdict.verdict, findings: verdict.findings }
        : { error: verdict.error }),
      text: result.text,
    }
    append([
      {
        type: 'review_verdict',
        role: 'reviewer',
        data: { stage: 'plan', ...review },
      },
      { type: 'subagent_message', role: 'reviewer', data: { from: 'reviewer', to: 'captain', kind: 'plan_review', summary: review.verdict ?? review.error } },
    ])
    emit({ type: 'mailbox', from: 'reviewer', to: 'captain', kind: 'plan_review', summary: review.verdict ?? review.error })
    return review
  }

  /** 批准计划并开始执行（面板传入编辑后的计划）。 */
  const approvePlan = async (editedPlan) => {
    if (state.status === 'running') return { ok: false, error: '当前仍在运行，先停止再批准计划。' }
    // 面板编辑也可能写成模型侧下划线工具名（用户是从模型回复里抄的）：
    // 批准前按工具表反解成真实名，再交给权威校验。
    const catalog = toolCatalog(toolsNow())
    const plan = normalizePlan(editedPlan ?? state.plan, catalog)
    const validation = validateClientPlan(plan, catalog)
    if (!validation.ok) {
      emit({ type: 'plan_invalid', issues: validation.issues, error: '计划没有通过校验' })
      return { ok: false, issues: validation.issues }
    }
    if (session !== null) {
      const proposed = await session.plan('propose', {
        plan,
        availableTools: toolCatalog(toolsNow()),
      })
      if (proposed === null || proposed.ok !== true) {
        emit({ type: 'plan_invalid', issues: proposed?.issues ?? [], error: proposed?.error ?? '计划提交失败' })
        return { ok: false, issues: proposed?.issues ?? [] }
      }
      const approved = await session.plan('approve', { availableTools: toolCatalog(toolsNow()) })
      if (approved === null || approved.ok !== true) {
        emit({ type: 'plan_invalid', issues: approved?.issues ?? [], error: approved?.error ?? '计划批准失败' })
        return { ok: false, issues: approved?.issues ?? [] }
      }
    }
    state.plan = plan
    state.planStatus = 'approved'
    state.planReason = undefined
    state.scheduler = createPlanScheduler(plan)
    state.taskStatus = Object.fromEntries(plan.tasks.map((task) => [task.id, 'pending']))
    emit({ type: 'plan_approved', plan })
    append([{ type: 'subagent_message', role: 'captain', data: { from: 'captain', to: 'modeler', kind: 'plan_approved', summary: plan.goal } }])
    stopRequested = false
    state.turnWrites = 0
    state.planSteps = 0
    abort = new AbortController()
    setStatus('running')
    const promise = executePlan()
    activeRun = promise
    try {
      return await promise
    } finally {
      if (activeRun === promise) activeRun = null
      abort = null
    }
  }

  /** 退回计划（必须给原因）。 */
  const returnPlan = async (reason) => {
    const text = typeof reason === 'string' ? reason.trim() : ''
    if (text === '') return { ok: false, error: '退回计划必须写原因' }
    if (session !== null) {
      const returned = await session.plan('return', { reason: text })
      if (returned === null || returned.ok !== true) {
        return { ok: false, error: returned?.error ?? '退回失败（会话不可用）' }
      }
    }
    state.planStatus = 'returned'
    state.planReason = text
    emit({ type: 'plan_returned', reason: text, plan: state.plan })
    append([{ type: 'subagent_message', role: 'captain', data: { from: 'captain', to: 'planner', kind: 'plan_returned', summary: text } }])
    return { ok: true }
  }

  /**
   * 执行器：DAG 调度 + 预算 + 失败暂停。
   *
   * 并发规则（由调度器判定，执行器只负责填满槽位）：
   * - 只读任务最多 **2 路并发**（`claimable()` 返回最多 2 条）；
   * - 写任务串行且**独占**：有任务在跑时不会启动写任务，写任务在跑时也不启动
   *   任何其它任务（文档锁语义）；
   * - 依赖满足才启动；失败重试 1 次后暂停并汇报。
   */
  const executePlan = async () => {
    const plan = state.plan
    if (plan === null || state.scheduler === null) return { ok: false, error: '没有可执行的计划' }
    const scheduler = state.scheduler
    const startedAt = now()
    const completed = new Set()
    for (const [taskId, status] of Object.entries(state.taskStatus)) {
      if (status === 'done') completed.add(taskId)
    }
    setPlanStatus('running')
    emit({ type: 'plan_status', status: 'running', plan, tasks: state.taskStatus })

    const budgetExceeded = () => {
      if (state.planSteps >= plan.budget.maxSteps) return `已达到计划预算（${plan.budget.maxSteps} 步）`
      if (now() - startedAt >= plan.budget.maxMinutes * 60_000) {
        return `已达到计划预算（${plan.budget.maxMinutes} 分钟）`
      }
      return null
    }

    const pause = (reason) => {
      scheduler.halt()
      setPlanStatus('paused', reason)
      emit({ type: 'plan_paused', reason, plan, tasks: state.taskStatus })
    }

    /** 在跑的任务：taskId → Promise<{task, outcome}>。只读最多 2 条。 */
    const inflight = new Map()
    const startTask = (task) => {
      const promise = executeTask(task, { completed })
        .then((outcome) => ({ task, outcome }))
        .catch((error) => ({ task, outcome: { reason: messageOf(error) } }))
        .finally(() => inflight.delete(task.id))
      inflight.set(task.id, promise)
    }

    try {
      for (;;) {
        if (stopRequested) {
          scheduler.halt()
          setPlanStatus('halted', '用户停止')
          emit({ type: 'plan_halted', plan, tasks: state.taskStatus })
          return { ok: false, status: 'stopped' }
        }
        // 预算只在没有在跑任务时判：不能把已经开始的 turn 从中间砍掉
        if (inflight.size === 0) {
          const budget = budgetExceeded()
          if (budget !== null) {
            pause(budget)
            return { ok: false, status: 'paused', reason: budget }
          }
        }
        if (inflight.size < MAX_CONCURRENT_READS) {
          for (const task of scheduler.claimable()) {
            if (inflight.size >= MAX_CONCURRENT_READS) break
            if (task.writes && inflight.size > 0) break
            startTask(task)
            if (task.writes) break
          }
        }
        if (inflight.size === 0) break
        const settled = await Promise.race([...inflight.values()])
        if (stopRequested || settled.outcome === 'stopped') {
          // 让其它在跑的只读任务也收到 abort 后收尾，避免留下未登记状态
          await Promise.allSettled([...inflight.values()])
          scheduler.halt()
          setPlanStatus('halted', '用户停止')
          emit({ type: 'plan_halted', plan, tasks: state.taskStatus })
          return { ok: false, status: 'stopped' }
        }
        if (settled.outcome === 'done') {
          completed.add(settled.task.id)
          continue
        }
        pause(settled.outcome.reason ?? '任务失败')
        await Promise.allSettled([...inflight.values()])
        return { ok: false, status: 'paused', reason: settled.outcome.reason }
      }

      if (scheduler.planState() === 'done' || allTasksDone(plan, state.taskStatus)) {
        const review = await finalReview(completed)
        if (review.status === 'done') {
          finishPlanDone()
          return { ok: true, status: 'done', review }
        }
        return review
      }
      // 没有可跑任务但也没全部完成：依赖被 blocked / 失败，暂停汇报
      const reason =
        scheduler.planState() === 'blocked'
          ? '有任务的依赖无法满足（前置任务失败或被阻塞）'
          : '计划还有未完成任务，但没有可调度的任务'
      pause(reason)
      return { ok: false, status: 'paused', reason }
    } finally {
      setStatus('idle')
    }
  }

  const allTasksDone = (plan, taskStatus) =>
    plan.tasks.every((task) => taskStatus[task.id] === 'done')

  /** 执行一个任务：失败重试 1 次；reviewer 任务要解析 verdict。 */
  const executeTask = async (task, context) => {
    const scheduler = state.scheduler
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      if (stopRequested) return 'stopped'
      scheduler.markRunning(task.id)
      updateTask(task.id, 'running', attempt > 1 ? `第 ${attempt} 次尝试` : undefined)
      const finishedDeps = task.dependsOn.filter((id) => context.completed.has(id))
      const userMessage =
        task.assignee === 'reviewer'
          ? buildResultReviewUserMessage({
              plan: state.plan,
              tasks: implementationSnapshot(),
              round: 1,
            })
          : buildTaskUserMessage(task, finishedDeps)
      const result = await runRoleTurn({
        role: task.assignee,
        userMessage,
        taskId: task.id,
        autoApplyWrites: task.assignee === 'modeler',
        history: [],
      })
      if (result.status === 'stopped') {
        scheduler.markCancelled(task.id)
        updateTask(task.id, 'pending', '已停止，恢复后可重试')
        return 'stopped'
      }
      if (result.status === 'done') {
        if (task.assignee === 'reviewer') {
          const verdict = parseReviewVerdict(result.text)
          if (verdict.ok && verdict.verdict === 'pass') {
            scheduler.markDone(task.id)
            updateTask(task.id, 'done', result.text)
            emit({ type: 'review_verdict', round: 1, stage: 'task', verdict: verdict.verdict, findings: verdict.findings })
            return 'done'
          }
          const problem = verdict.ok ? `verdict=${verdict.verdict}` : verdict.error
          if (attempt < 2) continue
          scheduler.markFailed(task.id)
          updateTask(task.id, 'failed', problem)
          return { reason: `复核任务 ${task.id} 未通过：${problem}` }
        }
        scheduler.markDone(task.id)
        updateTask(task.id, 'done', result.text)
        return 'done'
      }
      const reason = result.text || '模型没有完成这个任务'
      if (attempt < 2) {
        emit({ type: 'task_retry', taskId: task.id, attempt: attempt + 1, reason })
        continue
      }
      scheduler.markFailed(task.id)
      updateTask(task.id, 'failed', reason)
      return { reason: `任务 ${task.id} 失败：${reason}` }
    }
    return { reason: '任务重试后仍未完成' }
  }

  /** 已完成任务的结果摘要（给 reviewer 复核）。 */
  const implementationSnapshot = () =>
    (state.plan?.tasks ?? [])
      .filter((task) => task.assignee === 'modeler')
      .map((task) => ({
        ...task,
        status: state.taskStatus[task.id] ?? 'pending',
      }))

  /** 结果复核回路：最多 2 轮；needs_revision → 修复任务交 modeler。 */
  const finalReview = async () => {
    const modelerTasks = implementationSnapshot()
    if (modelerTasks.length === 0) {
      emit({ type: 'review_skipped', reason: '计划里没有 modeler 任务，没有实现可复核。' })
      return { status: 'done' }
    }
    for (let round = 1; round <= MAX_REVIEW_ROUNDS; round += 1) {
      if (stopRequested) return { status: 'stopped' }
      const result = await runRoleTurn({
        role: 'reviewer',
        userMessage: buildResultReviewUserMessage({ plan: state.plan, tasks: modelerTasks, round }),
        history: [],
      })
      if (result.status === 'stopped') return { status: 'stopped' }
      const verdict = parseReviewVerdict(result.text)
      if (!verdict.ok) {
        emit({ type: 'review_invalid', error: verdict.error, text: result.text })
        append([{ type: 'review_verdict', role: 'reviewer', data: { stage: 'result', round, error: verdict.error } }])
        state.scheduler?.halt()
        setPlanStatus('paused', `复核输出无法判定：${verdict.error}`)
        return { ok: false, status: 'paused', reason: verdict.error }
      }
      emit({
        type: 'review_verdict',
        round,
        stage: 'result',
        verdict: verdict.verdict,
        findings: verdict.findings,
      })
      append([
        {
          type: 'review_verdict',
          role: 'reviewer',
          data: { stage: 'result', round, verdict: verdict.verdict, findings: verdict.findings },
        },
        {
          type: 'subagent_message',
          role: 'reviewer',
          data: { from: 'reviewer', to: 'modeler', kind: 'verdict', round, summary: verdict.verdict },
        },
      ])
      emit({ type: 'mailbox', from: 'reviewer', to: 'modeler', kind: 'verdict', summary: verdict.verdict })
      if (verdict.verdict === 'pass') {
        state.planReview = verdict
        return { ok: true, status: 'done', verdict }
      }
      if (verdict.verdict === 'reject') {
        escalate(`复核拒绝：${verdict.findings.map((finding) => finding.problem).join('；') || '方向性错误'}`)
        return { ok: false, status: 'escalated' }
      }
      // needs_revision
      if (round >= MAX_REVIEW_ROUNDS) {
        escalate(`复核 ${MAX_REVIEW_ROUNDS} 轮仍未通过：${verdict.findings.map((finding) => finding.problem).join('；')}`)
        return { ok: false, status: 'escalated' }
      }
      const repairId = `R${round}`
      updateTask(repairId, 'running', 'reviewer 提出的修复任务')
      emit({ type: 'repair_started', round, taskId: repairId, findings: verdict.findings })
      const repaired = await runRoleTurn({
        role: 'modeler',
        userMessage: buildRepairUserMessage(verdict.findings, round),
        taskId: repairId,
        autoApplyWrites: true,
        history: [],
      })
      if (repaired.status === 'stopped') return { status: 'stopped' }
      if (repaired.status !== 'done') {
        updateTask(repairId, 'failed', repaired.text)
        escalate(`修复任务失败：${repaired.text || '模型没有完成修复'}`)
        return { ok: false, status: 'escalated' }
      }
      updateTask(repairId, 'done', repaired.text)
      emit({ type: 'repair_done', round, taskId: repairId })
    }
    escalate(`复核 ${MAX_REVIEW_ROUNDS} 轮仍未通过`)
    return { ok: false, status: 'escalated' }
  }

  const escalate = (reason) => {
    state.scheduler?.escalate()
    setPlanStatus('escalated', reason)
    emit({ type: 'plan_escalated', reason, plan: state.plan, tasks: state.taskStatus })
    append([{ type: 'session_note', data: { text: `计划升级（需用户裁决）：${reason}` } }])
  }

  const finishPlanDone = () => {
    setPlanStatus('done')
    const summary = `计划已完成：${state.plan?.goal ?? ''}；任务 ${Object.values(state.taskStatus).filter((status) => status === 'done').length} 项，复核通过。`
    state.history = [...state.history, { role: 'assistant', content: summary }]
    syncMessages()
    emit({ type: 'plan_done', plan: state.plan, tasks: state.taskStatus, summary })
  }

  /* ───────────────────────── 对外动作 ───────────────────────── */

  /** 用户提交一条指令（空闲 = 立刻开 turn；运行中 = 入队 / 控制命令）。 */
  const submit = async (text, mode = 'followup') => {
    const content = typeof text === 'string' ? text.trim() : ''
    if (content === '') return { status: 'empty' }
    if (isControlCommand(content)) {
      if (state.status === 'running') {
        await stop('用户停止')
        return { status: 'interrupted' }
      }
      emit({ type: 'control_noop', message: '当前没有运行中的任务。' })
      return { status: 'control-noop' }
    }
    if (state.pendingAgent !== null) {
      return { status: 'proposal-pending' }
    }
    if (state.status === 'running') {
      const item = queue.enqueue(content, mode)
      emit({ type: 'queue_changed', items: queue.list(), summary: queue.summary() })
      append([
        {
          type: 'queue_changed',
          data: { action: 'enqueued', id: item?.id, content, mode: item?.mode },
        },
      ])
      return { status: 'queued', item }
    }
    if (state.planMode) return requestPlan(content)
    return startTurn(content)
  }

  /** 停止：abort 在途 step、服务端 abort、计划 halted；已执行的写不回滚。 */
  const stop = async (reason = '用户停止') => {
    stopRequested = true
    const writes = state.turnWrites
    try {
      abort?.abort()
    } catch {
      // 已经 abort
    }
    // 等当前 turn / 计划执行真正收尾，再对外宣布"已停止"。
    // 否则旧的 finishTurn 会在新 turn 开始之后才跑，把新 turn 的状态/历史冲掉。
    if (activeRun !== null) {
      try {
        await activeRun
      } catch {
        // 停止路径上的异常不再上抛
      }
    }
    if (state.scheduler !== null && (state.planStatus === 'running' || state.planStatus === 'approved')) {
      state.scheduler.halt()
      setPlanStatus('halted', reason)
    }
    if (session !== null) {
      try {
        await session.stop()
      } catch {
        // 服务端 stop 失败：本地仍然已停；刷新后以服务端快照为准
      }
    }
    if (state.lastTurn?.status === 'running') {
      state.lastTurn = { ...state.lastTurn, status: 'stopped' }
    }
    // 提案未决时停止：丢掉待确认的 agent（不执行变更），卡片由界面清空
    if (state.pendingAgent !== null) {
      state.pendingAgent = null
      state.pendingTurnId = null
      emit({ type: 'proposal_discarded' })
    }
    setStatus('stopped')
    const text =
      writes > 0
        ? `已停止；此前 ${writes} 项修改已生效（不会自动回滚，可用撤销恢复）。`
        : '已停止；本次没有修改模型。'
    emit({
      type: 'stopped',
      reason,
      text,
      writesApplied: writes,
      plan: state.plan,
      planStatus: state.planStatus,
    })
    append([
      {
        type: 'session_note',
        data: { text: reason, writesApplied: writes, planStatus: state.planStatus },
      },
    ])
    syncMessages()
    // 允许立即开始新 turn（输入框保持可用）
    abort = null
    return { status: 'stopped', text, writesApplied: writes }
  }

  /** 计划 halted / paused 后显式恢复。 */
  const resumePlan = async () => {
    if (state.scheduler === null || state.plan === null) return { ok: false, error: '没有可恢复的计划' }
    if (state.status === 'running') return { ok: false, error: '当前仍在运行' }
    if (session !== null) {
      const resumed = await session.plan('resume')
      if (resumed === null || resumed.ok !== true) {
        return { ok: false, error: resumed?.error ?? '恢复失败（会话不可用）' }
      }
    }
    state.scheduler.resume()
    state.planStatus = 'approved'
    emit({ type: 'plan_resumed', plan: state.plan, tasks: state.taskStatus })
    stopRequested = false
    state.turnWrites = 0
    state.planSteps = 0
    abort = new AbortController()
    setStatus('running')
    const promise = executePlan()
    activeRun = promise
    try {
      return await promise
    } finally {
      if (activeRun === promise) activeRun = null
      abort = null
    }
  }

  /** 从服务端快照恢复（刷新后）。 */
  const restore = (snapshot) => {
    if (snapshot === null || typeof snapshot !== 'object') return
    state.interrupted = snapshot.interrupted === true
    state.history = conversationOf(snapshot.messages)
    if (snapshot.plan !== null && typeof snapshot.plan === 'object') {
      const plan = normalizePlan(snapshot.plan)
      state.plan = plan
      state.planStatus = snapshot.planStatus ?? null
      state.planReason = snapshot.planReason
      state.taskStatus = { ...(snapshot.taskStatus ?? {}) }
      state.scheduler = createPlanScheduler(plan)
      state.scheduler.adoptTaskStatus?.(snapshot.taskStatus ?? {})
    }
    emit({
      type: 'restored',
      session: snapshot,
      interrupted: state.interrupted,
      plan: state.plan,
      planStatus: state.planStatus,
      tasks: state.taskStatus,
      messages: state.history,
    })
    if (state.interrupted) {
      emit({ type: 'interrupted', lastTurn: snapshot.lastTurn })
    }
  }

  /** 卸载：只中止本地在途请求，不发服务端 stop（刷新要能标"被中断"）。 */
  const dispose = () => {
    stopRequested = true
    try {
      abort?.abort()
    } catch {
      // 已 abort
    }
    abort = null
    state.pendingAgent = null
    state.pendingTurnId = null
    state.status = 'idle'
  }

  /** 退出协作：清空计划（服务端任务状态由会话事件保留，不再继续调度）。 */
  const dismissPlan = () => {
    state.plan = null
    state.planStatus = null
    state.planReason = undefined
    state.planReview = null
    state.scheduler = null
    state.taskStatus = {}
    state.planMode = false
    emit({ type: 'plan_dismissed' })
    append([{ type: 'session_note', data: { text: '用户退出协作（计划不再调度）' } }])
  }

  /** 计划模式开关（下一次空闲提交走 planner）。 */
  const setPlanMode = (value) => {
    state.planMode = value === true
    emit({ type: 'plan_mode', enabled: state.planMode })
  }

  /**
   * 清空本地会话（P265 `/clear`）：消息历史、计划/任务状态与队列一起复位。
   *
   * 运行中拒绝：调用方先停止 turn，否则在途 agent 收尾时会把旧历史写回来。
   * 计划模式开关是用户偏好，不随会话清空重置。
   */
  const clearConversation = () => {
    if (state.status === 'running') return false
    state.history = []
    state.plan = null
    state.planStatus = null
    state.planReason = undefined
    state.planReview = null
    state.scheduler = null
    state.taskStatus = {}
    state.lastTurn = null
    state.interrupted = false
    state.writesApplied = 0
    state.turnWrites = 0
    state.planSteps = 0
    state.pendingAgent = null
    state.pendingTurnId = null
    state.mode = 'chat'
    queue.clear()
    syncMessages([])
    emit({ type: 'conversation_cleared' })
    return true
  }

  const whenSettled = async () => {
    if (activeRun !== null) {
      try {
        await activeRun
      } catch {
        // 运行时自己会 emit error
      }
    }
    await Promise.allSettled([...pendingAppends])
  }

  return {
    submit,
    stop,
    applyProposal,
    cancelProposal,
    restore,
    dispose,
    dismissPlan,
    clearConversation,
    setPlanMode,
    requestPlan,
    revisePlan,
    approvePlan,
    returnPlan,
    resumePlan,
    whenSettled,
    queue,
    get status() {
      return state.status
    },
    get planMode() {
      return state.planMode
    },
    get plan() {
      return state.plan
    },
    get planStatus() {
      return state.planStatus
    },
    get planReason() {
      return state.planReason
    },
    get planReview() {
      return state.planReview
    },
    get tasks() {
      return { ...state.taskStatus }
    },
    get history() {
      return state.history
    },
    get writesApplied() {
      return state.writesApplied
    },
    get interrupted() {
      return state.interrupted
    },
    get lastTurn() {
      return state.lastTurn
    },
    get session() {
      return session
    },
    /** 当前计划的可编辑副本（面板用）。 */
    planCopy() {
      return state.plan === null ? null : structuredClone(state.plan)
    },
    /** 是否只读角色（界面用）。 */
    isReadOnlyRole,
    NO_TOOLS_TEXT,
  }
}
