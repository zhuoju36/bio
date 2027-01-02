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
 * ## 自动应用与轮末摘要（P273）
 *
 * - 写工具由 `agent.js` 直接执行（没有提案/确认暂停）；桌面层只负责收事件。
 * - 每次写之前，运行时记录文档 undo 深度；写成功后对账“是否恰好 +1”，
 *   没有产生 undo 的写会 emit `write_undo_missing` 并在界面报错。
 * - turn 开始/结束时各读一份只读文档快照，用 diff 算“已创建/已修改/已删除”
 *   的数量，emit `turn_summary`；界面只显示这一句，不贴工具 JSON/坐标。
 * - `state.history` 是**模型历史**（保留必要的 assistant/tool 配对，工具结果
 *   已按预算截断）；同步给会话服务端的仍是纯对话（`conversationOf`）。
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

import {
  AI_PERMISSION_LEVEL_DEFAULT,
  isAiPermissionLevel,
} from '@building-in-one/bio-core'

import { DEFAULT_SYSTEM_PROMPT, NO_TOOLS_TEXT, createAgent } from './agent.js'
import {
  TOOL_RESULT_BUDGET,
  budgetForContextWindow,
  codePointLength,
  compactHistory,
  contextUsageOf,
  messagesChars,
  modelHistoryOf,
  normalizeUsageSnapshot,
} from './context-budget.js'
import {
  canUndoDocument,
  diffDocumentSnapshots,
  formatDiffSummary,
  readDocumentSnapshot,
  undoDocumentSteps,
} from './document.js'
import { normalizeImageAttachments } from './images.js'
import { createCommandQueue, isControlCommand } from './queue.js'
import { buildRulesPrompt, normalizeRuleProfile, rulesRecordOf } from './rules.js'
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
import {
  buildDomainSystemPrompt,
  buildDynamicContext,
  buildSplitSystemPrompt,
} from './prompts/struct-domain.js'

/** 单轮默认 step 上限（与 agent 默认一致）。 */
const DEFAULT_MAX_STEPS = 32
/** 角色 turn 的 step 上限（计划任务更聚焦，给 6 步足够）。 */
const DEFAULT_ROLE_MAX_STEPS = 16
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
    .map((message) => {
      const attachments =
        message.role === 'user' ? normalizeImageAttachments(message.attachments) : []
      return {
        role: message.role,
        content: message.content ?? '',
        ...(attachments.length === 0 ? {} : { attachments }),
      }
    })
    // 图片-only 消息的 content 是空串，但有附件仍然是一条有效对话。
    .filter((message) => message.content !== '' || (message.attachments?.length ?? 0) > 0)
}

/**
 * 造一个会话运行时。
 *
 * @param options.streamChat `(request, {signal, onDelta}) => Promise<{message, finishReason}>`
 * @param options.getTools 工具桥（每次 turn / 角色时现取）
 * @param options.session 会话客户端（可选；没有时只在本地工作）
 * @param options.onEvent 界面事件回调
 * @param options.getDocument 只读文档快照源（`() => source`）：轮前/轮后 diff
 *   与写 undo 对账都靠它；没有时摘要退化为“本轮未修改文档”，不编造数量
 * @param options.getPermissionLevel 当前项目 AI 权限（ADR-0084）；缺省 L1
 * @param options.confirmProjectOperation 宿主确认入口；L2 项目操作执行前必须
 *   拿到用户允许，缺失时 fail-closed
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
  /**
   * 文档快照源（可选）：只读、同步。用于两件事——
   *  1. 轮前/轮后的 diff 计数（P273 的“简要结果”）；
   *  2. 每次写之后对账文档 store 的 undo 深度是否恰好 +1。
   */
  const getDocument = typeof options.getDocument === 'function' ? options.getDocument : undefined
  /**
   * 规则包快照源（P291，可选）：`() => ({packs: [...]})`。
   *
   * 面板在**每次发送前**刷新 `/api/ai/rules`，运行时在 turn 开始时读一次并
   * 拼成 system 段；同 turn 内所有 step 复用，保证一个 turn 不被热更新劈成
   * 两套规则。没有这个源时退化为“没有规则包”，与改造前一致。
   */
  const getRules = typeof options.getRules === 'function' ? options.getRules : undefined
  const getPermissionLevel =
    typeof options.getPermissionLevel === 'function'
      ? options.getPermissionLevel
      : () => AI_PERMISSION_LEVEL_DEFAULT
  const confirmProjectOperation =
    typeof options.confirmProjectOperation === 'function'
      ? options.confirmProjectOperation
      : null
  /** 当前项目权限；失败/未知值回退 L1（不是 L2）。 */
  const permissionLevelNow = () => {
    try {
      const level = getPermissionLevel()
      return isAiPermissionLevel(level) ? level : AI_PERMISSION_LEVEL_DEFAULT
    } catch {
      return AI_PERMISSION_LEVEL_DEFAULT
    }
  }
  const maxSteps =
    Number.isInteger(options.maxSteps) && options.maxSteps > 0 ? options.maxSteps : DEFAULT_MAX_STEPS
  const roleMaxSteps =
    Number.isInteger(options.roleMaxSteps) && options.roleMaxSteps > 0
      ? options.roleMaxSteps
      : DEFAULT_ROLE_MAX_STEPS
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const contextPlacement = options.contextPlacement === 'system' ? 'system' : 'tail'
  /**
   * 设置页的最大上下文（tokens）。0 = 未设置，沿用 P273 的 24k 字符预算。
   * 运行时在每次组 prompt / 压缩 / 显示占用时现取，设置保存后无需重建 runtime。
   */
  let contextWindow =
    Number.isInteger(options.contextWindow) && options.contextWindow > 0
      ? options.contextWindow
      : 0
  const historyBudgetNow = () => budgetForContextWindow(contextWindow)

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
    /** 当前 turn 开始时的文档快照（轮末 diff 的基线）。 */
    turnDocBefore: null,
    /** 最近一次 turn 的 diff 计数（面板/命令历史可读）。 */
    lastDiff: null,
    /** 本轮写操作 undo 对账：{ checked, missing }。 */
    undoAudit: { checked: 0, missing: 0 },
    /** 本轮经过 write_audit 验证的新增 undo 步数。 */
    turnAuditUndoSteps: 0,
    /** 最近一轮可复合撤销的记录：{ turnId, beforeDepth, afterDepth, steps, undone }。 */
    lastTurnUndo: null,
    /** 当前在途写的 undo 深度基线（tool_started 记、tool 对账）。 */
    pendingWriteAudit: null,
    lastTurn: null,
    /** 最近一次 turn 实际生效的规则包记录（P291，调试/快照可读）。 */
    lastRules: null,
    /**
     * P311：被省略历史留给模型的摘要（`/compact` 写入、下一次 turn 传给 agent）。
     * 与 agent 内部每步重算的摘要互补：这里保存的是“用户主动压缩后仍要告诉
     * 模型前情”的那一段。
     */
    historySummary: '',
    /** 最近一次模型调用返回的真实 token / KV-Cache 统计（上游未返回时为 null）。 */
    lastUsage: null,
    interrupted: false,
    sessionAvailable: session !== null,
  }

  let abort = null
  let stopRequested = false
  let activeRun = null
  /**
   * P323 并发互斥：
   * - `planExecutionLock`：批准 / 恢复计划从「服务端审批」到「DAG 跑完」只允许
   *   一个入口持有；双击批准不会并起两个执行器（两个执行器会各自建 scheduler、
   *   同时写文档）。
   * - `compactionLock`：`compactAsync` 等待语义摘要期间持锁；新的 turn 在
   *   `waitForCompaction` 处等待，避免摘要回来时把新 turn 的历史覆盖掉。
   */
  let planExecutionLock = false
  let compactionLock = null

  /** 等当前压缩落盘（没有压缩时立即返回；压缩失败也不阻塞对话）。 */
  const waitForCompaction = async () => {
    const lock = compactionLock
    if (lock === null) return
    try {
      await lock.promise
    } catch {
      // 压缩失败已经自己 emit；对话继续，不能让历史被永久锁住
    }
  }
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
      // 会话快照只存纯对话：tool 消息属于模型上下文，恢复时会重新由文档状态
      // 推导；把它写进快照既撑大 2 MB 预算，也会让刷新后的历史出现工具残影。
      const promise = Promise.resolve(session.syncMessages(conversationOf(messages))).catch(() => null)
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
  /** 读一次宿主/面板给的上下文快照；任何异常都退化为“没有上下文”。 */
  const readProvidedContext = () => {
    try {
      return getContext === undefined ? undefined : getContext()
    } catch {
      return undefined
    }
  }

  const contextSnapshotFor = (tools) => {
    const provided = readProvidedContext()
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

  /** 读一次规则包快照；没有源 / getter 抛错都当作“没有规则包”。 */
  const readRules = () => {
    if (getRules === undefined) return null
    try {
      return getRules()
    } catch {
      return null
    }
  }


  /**
   * 按当前 profile 读规则包并拼成规则段（**只读**，不写 state）。
   *
   * `/compact` 的占用估算与真正发出去的 turn 共用它：如果估算用一份规则、
   * 请求用另一份，百分比就会“看起来对、其实不对”。
   */
  const resolveRulesForProfile = () => {
    if (getRules === undefined) return null
    const provided = readProvidedContext()
    const profile =
      provided !== null && typeof provided === 'object' && !Array.isArray(provided)
        ? normalizeRuleProfile(provided.profile)
        : ''
    const snapshot = readRules()
    if (snapshot === null || snapshot === undefined) {
      // 读不到 = 不知道有没有规则，不写“本轮没有规则”的记录（与“服务端明确
      // 返回空列表”区分开）。
      return null
    }
    const packs = Array.isArray(snapshot.packs)
      ? snapshot.packs
      : Array.isArray(snapshot)
        ? snapshot
        : []
    const built = buildRulesPrompt({ packs, budget: options.rulesBudget })
    // 返回的规则段由调用方闭包持有（角色 turn 可能并发，不能用模块级变量）。
    return { ...built, profile }
  }

  /**
   * 每个 turn 开始时解析一次规则包。
   */
  const rulesForTurn = () => {
    // 每 turn 先清空上一轮的记录：规则源消失/读不到时不能把旧 turn 的记录
    // 当成这一轮的。
    state.lastRules = null
    return resolveRulesForProfile()
  }

  /**
   * 记一次 `rules_applied`：事件给界面/回放，append 写进会话事件日志。
   *
   * 记录只放 `{id,version,sha256}`（需求口径）；截断与省略的 id 另列，排障时
   * 能回答“模型为什么没看到完整规则”。
   */
  const recordRulesApplied = (context, rules) => {
    if (rules === null || rules === undefined) return
    const record = { ...rulesRecordOf(rules), profile: typeof rules.profile === 'string' ? rules.profile : '' }
    state.lastRules = record
    emit({
      type: 'rules_applied',
      ...context,
      profile: record.profile,
      rules: record.applied,
      truncated: record.truncated,
      omitted: record.omitted,
      chars: record.chars,
    })
    append([
      {
        type: 'rules_applied',
        ...(context === null || typeof context !== 'object' || context.role === undefined
          ? {}
          : { role: context.role }),
        data: {
          ...(context !== null && typeof context === 'object' && context.turnId !== undefined
            ? { turnId: context.turnId }
            : {}),
          ...(record.profile === '' ? {} : { profile: record.profile }),
          rules: record.applied,
          truncated: record.truncated,
          omitted: record.omitted,
          chars: record.chars,
        },
      },
    ])
  }

  /** 取工具表；getter 抛错时按"没有工具"处理（与面板同口径）。 */
  const toolsNow = () => {
    try {
      return getTools()
    } catch {
      return null
    }
  }

  /** 取文档源（可能带 `session.undo` / `undo`）；读不到或抛错返回 null。 */
  const documentSourceNow = () => {
    if (getDocument === undefined) return null
    try {
      return getDocument() ?? null
    } catch {
      return null
    }
  }

  /** 取一份只读文档快照；没有源 / 读不到时返回 null（不编造数量）。 */
  const documentSnapshotNow = () => {
    const source = documentSourceNow()
    if (source === null) return null
    return readDocumentSnapshot(source)
  }

  /**
   * 写后对账：文档 store 的 undo 深度必须恰好 +1。
   *
   * 这是“每次写必须经现有 document store 的一条 undo”的可观测断言：
   * 少一条（写没落 store / 绕过事务）或多条（一次调用产生多步历史）都会
   * emit `write_undo_missing`，界面报错，验收脚本把它当失败。
   */
  const auditWriteUndo = (event, context) => {
    const pending = state.pendingWriteAudit
    state.pendingWriteAudit = null
    if (pending === null || pending.hadDocument !== true || pending.depth === null) return
    const after = documentSnapshotNow()
    if (after === null || after.history === null) return
    const delta = after.history.depth - pending.depth
    // 显式声明未写入文档记录的幂等/空变更调用（如无 diff 的 python.run_batch_ops），
    // 不算漏记 undo，不增加 missing 计数也不发 write_undo_missing。
    if (event.value?.recorded === false && delta === 0) return
    state.undoAudit.checked += 1
    if (delta === 1) {
      state.turnAuditUndoSteps += 1
      emit({
        type: 'write_audit',
        name: event.name,
        ok: true,
        undoDelta: delta,
        role: context.role,
        taskId: context.taskId,
      })
      return
    }
    state.undoAudit.missing += 1
    const message =
      delta <= 0
        ? t('ai.runtime.write-undo-missing.no-undo', { name: event.name })
        : t('ai.runtime.write-undo-missing.multiple', { name: event.name, delta })
    emit({
      type: 'write_undo_missing',
      name: event.name,
      ok: false,
      undoDelta: delta,
      message,
      role: context.role,
      taskId: context.taskId,
    })
  }

  /**
   * 拼系统提示词：支持 `tail`（默认，DSH KV-Cache 优化，静态规则冻结在 system，
   * 动态上下文与历史摘要以独立尾随上下文发送）与 `system`（动态段拼在 system 末尾）。
   */
  const systemPromptFor = (parts, info = {}, rules = null) => {
    const summary = typeof info.summary === 'string' ? info.summary : ''
    return buildDomainSystemPrompt({
      ...parts,
      ...(rules !== null && rules.text !== '' ? { rulesPrompt: rules.text } : {}),
      ...(summary === '' ? {} : { historyNote: summary }),
    })
  }

  /** 判断当前工具源是否暴露了 Python 沙箱工具（支持数组或 `list()` 对象）。 */
  const hasPythonSandboxTool = (toolSource) => {
    const list =
      typeof toolSource?.list === 'function'
        ? toolSource.list()
        : Array.isArray(toolSource)
          ? toolSource
          : []
    return (
      Array.isArray(list) &&
      list.some((item) => item?.name === 'python.run_analysis' || item?.name === 'python.run_batch_ops')
    )
  }

  /** 角色与队长共用的 agent 提示配置（避免两处各自拼 `contextPlacement`）。 */
  const buildAgentPromptConfig = ({
    getToolsForTurn,
    basePrompt,
    rolePrompt,
    turnRules,
    permissionLevelForPrompt = permissionLevelNow,
  }) => ({
    contextPlacement,
    buildSystemPrompt: (info) => {
      const turnTools = getToolsForTurn()
      const fresh = contextSnapshotFor(turnTools)
      const parts = {
        ...(basePrompt === undefined ? {} : { basePrompt }),
        ...(rolePrompt === undefined ? {} : { rolePrompt }),
        ...(turnRules !== null && turnRules.text !== '' ? { rulesPrompt: turnRules.text } : {}),
        ...(typeof info.summary === 'string' && info.summary !== '' ? { historyNote: info.summary } : {}),
        ...(hasPythonSandboxTool(turnTools) ? { hasPythonSandbox: true } : {}),
        aiPermissionLevel: permissionLevelForPrompt(),
        dynamicContext: fresh.dynamicContext,
        profile: fresh.profile,
        profileCapabilities: fresh.profileCapabilities,
      }
      if (contextPlacement === 'tail') {
        return buildSplitSystemPrompt(parts).staticSystemPrompt
      }
      return buildDomainSystemPrompt(parts)
    },
    ...(contextPlacement !== 'tail'
      ? {}
      : {
          buildTailContext: (info) => {
            const fresh = contextSnapshotFor(getToolsForTurn())
            return buildSplitSystemPrompt({
              ...(typeof info.summary === 'string' && info.summary !== ''
                ? { historyNote: info.summary }
                : {}),
              dynamicContext: fresh.dynamicContext,
              profile: fresh.profile,
              profileCapabilities: fresh.profileCapabilities,
            }).tailContextMessage
          },
        }),
  })

  /**
   * 当前上下文占用估算（P311）：system 提示 + **保存中的**模型历史，
   * 若上一步拿到了上游真实 token / KV-Cache 用量则一并带回。
   */
  const contextUsageNow = () => {
    const historyChars = messagesChars(state.history)
    const measured = state.lastUsage ?? undefined
    try {
      const fresh = contextSnapshotFor(toolsNow())
      const rules = resolveRulesForProfile()
      const systemChars = codePointLength(
        systemPromptFor(
          {
            basePrompt: DEFAULT_SYSTEM_PROMPT,
            aiPermissionLevel: permissionLevelNow(),
            dynamicContext: fresh.dynamicContext,
            profile: fresh.profile,
            profileCapabilities: fresh.profileCapabilities,
            ...(state.historySummary === '' ? {} : { historyNote: state.historySummary }),
          },
          {},
          rules,
        ),
      )
      const budget = historyBudgetNow()
      return contextUsageOf({
        systemChars,
        historyChars,
        budgetChars: budget.maxChars,
        ...(budget.maxPromptTokens === undefined
          ? {}
          : { maxPromptTokens: budget.maxPromptTokens }),
        ...(measured === undefined ? {} : { measured }),
      })
    } catch {
      const budget = historyBudgetNow()
      return contextUsageOf({
        historyChars,
        budgetChars: budget.maxChars,
        ...(budget.maxPromptTokens === undefined
          ? {}
          : { maxPromptTokens: budget.maxPromptTokens }),
        available: false,
        ...(measured === undefined ? {} : { measured }),
      })
    }
  }

  /**
   * 跑一个角色 turn：独立系统提示 + 白名单工具 + 独立循环。
   *
   * @returns agent 的 `{status, text, messages}`；被停止时 `status:'stopped'`
   */
  const runRoleTurn = async ({ role, userMessage, taskId, autoApplyWrites = false, history = [] }) => {
    const roleTools = createRoleTools(role, toolsNow())
    const permissionForRole = () => (isReadOnlyRole(role) ? 'read' : permissionLevelNow())
    // 角色 turn 也按同一份规则包：planner / reviewer 不能少了专业安全边界。
    const turnRules = rulesForTurn()
    const agent = createAgent({
      chat: (request, chatOptions) =>
        streamChat(request, {
          ...(chatOptions?.signal === undefined ? {} : { signal: chatOptions.signal }),
          ...(chatOptions?.onDelta === undefined ? {} : { onDelta: chatOptions.onDelta }),
        }),
      getTools: () => roleTools,
      ...buildAgentPromptConfig({
        getToolsForTurn: () => roleTools,
        rolePrompt: roleSystemPrompt(role, toolNamesHint()),
        turnRules,
        permissionLevelForPrompt: permissionForRole,
      }),
      getPermissionLevel: permissionForRole,
      confirmProjectOperation,
      historyBudget: historyBudgetNow(),
      maxSteps: roleMaxSteps,
    })
    emit({ type: 'role_started', role, label: ROLE_LABELS[role], labelText: ROLE_LABELS[role], taskId })
    const turnId = `${role}-${++state.roleTurnSeq}`
    recordRulesApplied({ role, turnId, taskId }, turnRules)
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

  /** 主会话（队长）的一轮：保留 steer / 队列 / 自动应用与轮末摘要。 */
  const runCaptainTurn = async (text, attachments = []) => {
    const imageAttachments = normalizeImageAttachments(attachments)
    const turnRules = rulesForTurn()
    const agent = createAgent({
      chat: (request, chatOptions) =>
        streamChat(request, {
          ...(chatOptions?.signal === undefined ? {} : { signal: chatOptions.signal }),
          ...(chatOptions?.onDelta === undefined ? {} : { onDelta: chatOptions.onDelta }),
        }),
      getTools: toolsNow,
      ...buildAgentPromptConfig({
        getToolsForTurn: toolsNow,
        basePrompt: DEFAULT_SYSTEM_PROMPT,
        turnRules,
      }),
      getPermissionLevel: permissionLevelNow,
      confirmProjectOperation,
      historyBudget: historyBudgetNow(),
      maxSteps,
    })
    const turnId = `turn-${++state.turnSeq}`
    // 轮前快照：轮末 diff 的唯一基线（读不到就是 null，摘要退化为“未修改”）。
    state.turnDocBefore = documentSnapshotNow()
    state.undoAudit = { checked: 0, missing: 0 }
    state.turnAuditUndoSteps = 0
    state.lastTurn = { id: turnId, status: 'running', startedAt: now() }
    // 用户消息先同步到快照：刷新/关页面时，服务端至少要能恢复
    // "用户说了什么、turn 停在哪里"，而不是只剩一个空的 interrupted 标记。
    // 注意**不能**把它先塞进 state.history：agent.run 会再追加一次当前 user，
    // 历史里就会出现两条同样的指令（刷新恢复时可见）。
    emit({
      type: 'turn_started',
      turnId,
      text,
      ...(imageAttachments.length === 0 ? {} : { attachments: imageAttachments }),
    })
    append([
      {
        type: 'turn_started',
        data: {
          turnId,
          text,
          ...(imageAttachments.length === 0 ? {} : { attachments: imageAttachments }),
        },
      },
      { type: 'session_note', data: { text: t('ai.runtime.session-note.captain-start') } },
    ])
    recordRulesApplied({ turnId }, turnRules)
    syncMessages([
      ...state.history,
      {
        role: 'user',
        content: text,
        ...(imageAttachments.length === 0 ? {} : { attachments: imageAttachments }),
      },
    ])
    try {
      const result = await agent.run(text, {
        history: state.history,
        ...(imageAttachments.length === 0 ? {} : { attachments: imageAttachments }),
        // P311：`/compact` 留下的“哪些旧轮被省略”摘要必须交给下一个 turn，
        // 否则模型会以为对话就是从保留的那几轮开始的。
        ...(state.historySummary === '' ? {} : { historySummary: state.historySummary }),
        signal: abort?.signal,
        role: undefined,
        onEvent: (event) => handleAgentEvent(event, { turnId }),
        takeSteers: () => takeSteers(turnId),
      })
      finishTurn(turnId, result, text, imageAttachments)
      return result
    } catch (error) {
      const stopped = stopRequested || (error instanceof Error && error.name === 'AbortError')
      if (!stopped) {
        emit({ type: 'error', message: messageOf(error) })
        append([
          {
            type: 'session_note',
            data: { text: t('ai.runtime.session-note.turn-failed', { message: messageOf(error) }) },
          },
        ])
      }
      finishTurn(
        turnId,
        { status: stopped ? 'stopped' : 'error', messages: [] },
        text,
        imageAttachments,
      )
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
      // 写操作前记录文档 undo 深度：写成功后对账“是否恰好 +1”，
      // 保证每次写都经过现有 document store 的一条 undo。
      // L2 项目操作（保存/导出/求解/文件工具）不是文档 store 的写，不参与对账。
      if (event.readOnly !== true && event.projectOperation !== true) {
        const snapshot = documentSnapshotNow()
        state.pendingWriteAudit = {
          name: event.name,
          depth: snapshot?.history?.depth ?? null,
          hadDocument: snapshot !== null,
        }
      }
      append([
        {
          type: 'tool_called',
          ...(context.role === undefined ? {} : { role: context.role }),
          data: {
            name: event.name,
            arguments: event.arguments,
            readOnly: event.readOnly === true,
            ...(event.projectOperation === true ? { projectOperation: true } : {}),
            taskId: context.taskId,
          },
        },
      ])
      emit({ ...event, ...context })
      return
    }
    if (event.type === 'tool') {
      if (
        event.readOnly !== true &&
        event.projectOperation !== true &&
        event.ok === true &&
        event.cancelled !== true
      ) {
        state.writesApplied += 1
        state.turnWrites += 1
        auditWriteUndo(event, context)
      } else if (event.readOnly !== true && event.projectOperation !== true) {
        state.pendingWriteAudit = null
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
            rejected: event.rejected === true,
            ...(event.projectOperation === true ? { projectOperation: true } : {}),
            taskId: context.taskId,
          },
        },
      ])
      emit({ ...event, ...context })
      return
    }
    if (event.type === 'context_usage') {
      if (context.role === undefined) {
        const measured = normalizeUsageSnapshot({
          promptTokens: event.measuredPromptTokens,
          completionTokens: event.measuredCompletionTokens,
          cacheHitTokens: event.cacheHitTokens,
          cacheMissTokens: event.cacheMissTokens,
        })
        if (measured !== undefined) state.lastUsage = measured
      }
      emit({ ...event, ...context })
      return
    }
    if (event.type === 'context_overflow_recovery') {
      emit({ ...event, ...context })
      append([
        {
          type: 'session_note',
          ...(context.role === undefined ? {} : { role: context.role }),
          data: {
            turnId: context.turnId,
            text: t('ai.runtime.session-note.context-overflow', {
              attempt: event.attempt,
              before: event.beforeChars,
              after: event.afterChars,
            }),
          },
        },
      ])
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

  /**
   * 轮末文档记账（主会话 turn 与计划执行共用）。
   *
   * P323：`executePlan` 的写发生在角色 turn 里，原来只有主会话 turn 会记
   * `turnDocBefore` / `lastTurnUndo`，所以计划执行完无法轮级撤销。把 diff、
   * undo 深度与 `lastTurnUndo` 收成一处，两个入口用同一套口径：深度差为准，
   * 深度读不到时才退回 write_audit 的累计步数。
   *
   * @param turnId 这次记账归属的 turn id（撤销按钮按它绑定，过期就拒绝）
   */
  const recordTurnAccounting = (turnId) => {
    const docAfter = documentSnapshotNow()
    const diff = diffDocumentSnapshots(state.turnDocBefore, docAfter)
    state.lastDiff = diff
    const summary = formatDiffSummary(diff)
    const changed = diff?.changed ?? 0
    const beforeDepth = state.turnDocBefore?.history?.depth ?? null
    const afterDepth = docAfter?.history?.depth ?? null
    const depthDelta =
      beforeDepth !== null && afterDepth !== null && afterDepth > beforeDepth
        ? afterDepth - beforeDepth
        : 0
    const undoSteps = depthDelta > 0 ? depthDelta : state.turnAuditUndoSteps
    const canUndoTurn = undoSteps > 0 && canUndoDocument(documentSourceNow(), toolsNow())
    state.lastTurnUndo =
      undoSteps > 0
        ? {
            turnId,
            beforeDepth,
            afterDepth,
            steps: undoSteps,
            undone: false,
          }
        : null
    return { diff, summary, changed, undoSteps, canUndoTurn }
  }

  /** turn 收尾：历史、事件、消息同步，然后自动发 followup。 */
  const finishTurn = (turnId, result, text, attachments = []) => {
    // 旧的 turn 收尾迟到（例如停止后新 turn 已经开跑）：丢掉它的状态写入，
    // 只保留已经 emit 的流式内容，避免把新 turn 的界面冲成"已停止"。
    if (state.lastTurn !== null && state.lastTurn.id !== turnId) return
    const status = result?.status ?? 'done'
    const stopped = status === 'stopped'
    if (Array.isArray(result?.messages) && result.messages.length > 0) {
      // 模型历史保留必要的 assistant/tool 配对（工具结果已按预算截断）；
      // 这里**不按字符预算裁剪**：agent 在每次模型调用前从这份完整历史里
      // 按轮裁剪并生成摘要，才能如实告诉模型“哪些轮被省略”。若在这一层先
      // 裁掉，下一轮就只能看到“本来就这么短”的历史，摘要会丢。
      state.history = modelHistoryOf(result.messages, {
        historyBudget: { maxChars: Number.MAX_SAFE_INTEGER, minRecentTurns: 1 },
      }).messages
    } else if (text !== undefined) {
      // 失败且无助手回复时不再把失败轮次的 attachments 写入历史，避免单次拒图/缺图永久锁死整条会话（ADR-0083 P1-7）。
      if (status === 'error') {
        // 保留出错提示事件，不向模型上下文注入中毒的失败用户轮次。
      } else {
        const imageAttachments = normalizeImageAttachments(attachments)
        const last = state.history.at(-1)
        const lastIds = normalizeImageAttachments(last?.attachments)
          .map((item) => item.id)
          .join(',')
        const nextIds = imageAttachments.map((item) => item.id).join(',')
        if (last?.role !== 'user' || last.content !== text || lastIds !== nextIds) {
          state.history = [
            ...state.history,
            {
              role: 'user',
              content: text,
              ...(imageAttachments.length === 0 ? {} : { attachments: imageAttachments }),
            },
          ]
        }
      }
    }
    if (state.lastTurn?.id === turnId) {
      state.lastTurn = {
        ...state.lastTurn,
        status: stopped ? 'stopped' : 'finished',
      }
    }
    // 轮末 diff：只按对象类型给数量，不贴工具 JSON、不贴坐标。
    const accounting = recordTurnAccounting(turnId)
    const { diff, summary, changed, undoSteps, canUndoTurn } = accounting
    if (changed > 0) {
      emit({
        type: 'turn_summary',
        turnId,
        text: summary,
        changed,
        counts: countsOfDiff(diff),
        undoSteps,
        canUndoTurn,
      })
    }
    if (result?.usage !== undefined) {
      const normalized = normalizeUsageSnapshot(result.usage)
      if (normalized !== undefined) state.lastUsage = normalized
    }
    const usageNow = contextUsageNow()
    if (!stopped) {
      // 停止事件由服务端 stop 端点写（避免同一件事两条 turn_stopped）；
      // 其余情况写一条 turn_finished，带上 diff 摘要、undo 对账与上下文用量审计元数据。
      append([
        {
          type: status === 'error' ? 'session_note' : 'turn_finished',
          data: {
            turnId,
            status,
            writesApplied: state.turnWrites,
            changed,
            summary,
            rules: state.lastRules?.applied ?? [],
            ...(state.lastUsage === null ? {} : { usage: state.lastUsage }),
            context: {
              chars: usageNow.chars,
              budgetChars: usageNow.budgetChars,
              placement: contextPlacement,
            },
          },
        },
      ])
    }
    syncMessages()
    // P311：历史变了，输入框下方的占用百分比随发送刷新（真实字符数，非猜测）。
    emit({ type: 'context_usage', ...usageNow })
    setStatus(stopped ? 'stopped' : 'idle')
    emit({
      type: 'turn_finished',
      turnId,
      status,
      text: result?.text,
      writesApplied: state.turnWrites,
      changed,
      summary,
      undoSteps,
      canUndoTurn,
      undoAudit: { ...state.undoAudit },
      rules: state.lastRules?.applied ?? [],
      ...(state.lastUsage === null ? {} : { usage: state.lastUsage }),
    })
    state.turnDocBefore = null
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

  /** diff 的 Map → 可序列化对象（事件/日志用，界面只读 text）。 */
  const countsOfDiff = (diff) => {
    if (diff === null) return { created: {}, modified: {}, deleted: {} }
    return {
      created: Object.fromEntries(diff.created),
      modified: Object.fromEntries(diff.modified),
      deleted: Object.fromEntries(diff.deleted),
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
    const content = steers
      .map((item) => t('ai.runtime.steer-prefix', { text: item.content }))
      .join('\n')
    void startTurn(content, { fromQueue: true })
  }

  /** 开一轮普通对话。 */
  const startTurn = async (text, options = {}) => {
    const attachments = normalizeImageAttachments(options?.attachments)
    // P323：压缩正在等语义摘要时先等它落盘，避免新 turn 的写入被压缩结果覆盖。
    await waitForCompaction()
    if (state.status === 'running') {
      return { status: 'busy' }
    }
    state.turnWrites = 0
    stopRequested = false
    // 每次 turn 自己的 controller：followup 在上一轮 `finally` 里启动时，
    // 上一轮不能再把 global `abort` 清空（否则 followup 期间 /stop 失去信号）。
    const controller = new AbortController()
    abort = controller
    setStatus('running')
    const promise = runCaptainTurn(text, attachments)
    activeRun = promise
    try {
      return await promise
    } finally {
      if (activeRun === promise) activeRun = null
      if (abort === controller) abort = null
    }
  }

  /* ───────────────────────── 计划流程 ───────────────────────── */

  /**
   * planner turn 的公共骨架：产出 → 解析 → 服务端校验落计划 → reviewer 复核。
   *
   * `requestPlan`（首次生成）与 `revisePlan`（按退回原因重生成）共用这里：
   * 两者只差交给 planner 的用户消息，其余状态机完全一样，分成两份实现迟早漂移。
   */
  const runPlannerTurn = async ({ userMessage, text }) => {
    // 与普通 turn 同一条压缩互斥：压缩落盘前不重建历史/提示。
    await waitForCompaction()
    if (state.status === 'running') return { status: 'busy' }
    stopRequested = false
    state.turnWrites = 0
    state.planSteps = 0
    const controller = new AbortController()
    abort = controller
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
          append([
            {
              type: 'session_note',
              role: 'planner',
              data: {
                text: t('ai.runtime.session-note.plan-parse-failed', { error: parsed.error }),
              },
            },
          ])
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
              error: proposed?.error ?? t('ai.runtime.plan-propose-failed-unavailable'),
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
        if (abort === controller) abort = null
      }
    })()
    activeRun = promise
    return promise
  }

  /** 计划模式：planner 只读产出计划 → 服务端 propose → reviewer 复核。 */
  const requestPlan = async (text) => {
    if (state.status === 'running') return { status: 'busy' }
    if (planExecutionLock) return { status: 'busy', reason: 'plan-approval' }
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
    if (state.status === 'running') {
      return { status: 'busy', ok: false, error: t('ai.runtime.revise.running') }
    }
    if (planExecutionLock) {
      return { status: 'busy', ok: false, error: t('ai.runtime.revise.plan-busy') }
    }
    if (state.plan === null || state.planStatus !== 'returned') {
      return { status: 'idle', ok: false, error: t('ai.runtime.revise.not-returned') }
    }
    const reason = typeof state.planReason === 'string' ? state.planReason.trim() : ''
    if (reason === '') {
      return { status: 'idle', ok: false, error: t('ai.runtime.revise.no-reason') }
    }
    return runPlannerTurn({
      userMessage: buildPlanRevisionUserMessage(state.plan, reason, toolCatalog(toolsNow())),
      text: t('ai.runtime.revise.text', { reason }),
    })
  }

  /** reviewer 复核计划（结果只作参考，用户有最终决定权）。 */
  const reviewPlanTurn = async (plan) => {
    const result = await runRoleTurn({
      role: 'reviewer',
      userMessage: buildPlanReviewUserMessage(plan, toolCatalog(toolsNow())),
      history: [],
    })
    if (result.status === 'stopped') {
      return { ok: false, aborted: true, error: t('ai.runtime.stopped') }
    }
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
    if (state.status === 'running') {
      return { ok: false, error: t('ai.runtime.approve.running') }
    }
    // P323：批准 + DAG 执行是一个互斥入口。双击/连点批准时，第二个请求在
    // 任何 await 之前就被这里挡住，不会各自建一个 scheduler 并起两个执行器。
    if (planExecutionLock) {
      return { ok: false, error: t('ai.runtime.approve.plan-busy') }
    }
    // 面板编辑也可能写成模型侧下划线工具名（用户是从模型回复里抄的）：
    // 批准前按工具表反解成真实名，再交给权威校验。
    const catalog = toolCatalog(toolsNow())
    const plan = normalizePlan(editedPlan ?? state.plan, catalog)
    const validation = validateClientPlan(plan, catalog)
    if (!validation.ok) {
      emit({ type: 'plan_invalid', issues: validation.issues, error: t('ai.runtime.plan.invalid') })
      return { ok: false, issues: validation.issues }
    }
    planExecutionLock = true
    try {
      // 压缩还在等摘要时不批准执行：先让压缩落盘，避免历史被覆盖。
      await waitForCompaction()
      if (state.status === 'running') {
        return { ok: false, error: t('ai.runtime.approve.running') }
      }
      stopRequested = false
      state.turnWrites = 0
      state.planSteps = 0
      if (session !== null) {
        const proposed = await session.plan('propose', {
          plan,
          availableTools: toolCatalog(toolsNow()),
        })
        if (stopRequested) {
          return { ok: false, status: 'stopped', error: t('ai.runtime.stopped-plan-not-run') }
        }
        if (proposed === null || proposed.ok !== true) {
          emit({
            type: 'plan_invalid',
            issues: proposed?.issues ?? [],
            error: proposed?.error ?? t('ai.runtime.plan.propose-failed'),
          })
          return { ok: false, issues: proposed?.issues ?? [] }
        }
        const approved = await session.plan('approve', { availableTools: toolCatalog(toolsNow()) })
        if (stopRequested) {
          return { ok: false, status: 'stopped', error: t('ai.runtime.stopped-plan-not-run') }
        }
        if (approved === null || approved.ok !== true) {
          emit({
            type: 'plan_invalid',
            issues: approved?.issues ?? [],
            error: approved?.error ?? t('ai.runtime.plan.approve-failed'),
          })
          return { ok: false, issues: approved?.issues ?? [] }
        }
      }
      if (stopRequested) {
        return { ok: false, status: 'stopped', error: t('ai.runtime.stopped-plan-not-run') }
      }
      state.plan = plan
      state.planStatus = 'approved'
      state.planReason = undefined
      state.scheduler = createPlanScheduler(plan)
      state.taskStatus = Object.fromEntries(plan.tasks.map((task) => [task.id, 'pending']))
      emit({ type: 'plan_approved', plan })
      append([{ type: 'subagent_message', role: 'captain', data: { from: 'captain', to: 'modeler', kind: 'plan_approved', summary: plan.goal } }])
      const controller = new AbortController()
      abort = controller
      setStatus('running')
      const promise = executePlan()
      activeRun = promise
      try {
        return await promise
      } finally {
        if (activeRun === promise) activeRun = null
        if (abort === controller) abort = null
      }
    } finally {
      planExecutionLock = false
    }
  }

  /** 退回计划（必须给原因）。 */
  const returnPlan = async (reason) => {
    const text = typeof reason === 'string' ? reason.trim() : ''
    if (text === '') return { ok: false, error: t('ai.runtime.return.reason-required') }
    if (session !== null) {
      const returned = await session.plan('return', { reason: text })
      if (returned === null || returned.ok !== true) {
        return { ok: false, error: returned?.error ?? t('ai.runtime.return.failed') }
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
    if (plan === null || state.scheduler === null) {
      return { ok: false, error: t('ai.runtime.plan.none-executable') }
    }
    const scheduler = state.scheduler
    /**
     * P323：计划执行也按“一轮”记账。批准/恢复计划时写操作发生在角色 turn 里，
     * 原来没有 turn 级基线，执行完没有 `lastTurnUndo`，也就没有撤销按钮。
     * turnId 由这里分配，面板按钮与 `undoLastTurn(turnId)` 按它校验过期。
     */
    const planTurnId = `plan-${++state.turnSeq}`
    state.turnDocBefore = documentSnapshotNow()
    state.undoAudit = { checked: 0, missing: 0 }
    state.turnAuditUndoSteps = 0
    const startedAt = now()
    const completed = new Set()
    for (const [taskId, status] of Object.entries(state.taskStatus)) {
      if (status === 'done') completed.add(taskId)
    }
    setPlanStatus('running')
    emit({ type: 'plan_status', status: 'running', plan, tasks: state.taskStatus })

    const budgetExceeded = () => {
      if (state.planSteps >= plan.budget.maxSteps) {
        return t('ai.runtime.plan.budget-steps', { steps: plan.budget.maxSteps })
      }
      if (now() - startedAt >= plan.budget.maxMinutes * 60_000) {
        return t('ai.runtime.plan.budget-minutes', { minutes: plan.budget.maxMinutes })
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
          setPlanStatus('halted', t('ai.runtime.stop-reason.user'))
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
          setPlanStatus('halted', t('ai.runtime.stop-reason.user'))
          emit({ type: 'plan_halted', plan, tasks: state.taskStatus })
          return { ok: false, status: 'stopped' }
        }
        if (settled.outcome === 'done') {
          completed.add(settled.task.id)
          continue
        }
        pause(settled.outcome.reason ?? t('ai.runtime.plan.task-failed'))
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
          ? t('ai.runtime.plan.blocked')
          : t('ai.runtime.plan.no-claimable')
      pause(reason)
      return { ok: false, status: 'paused', reason }
    } finally {
      setStatus('idle')
      // 计划执行收尾：与主会话 turn 用同一套 diff/undo 记账，写完文档后
      // 面板仍能“一键撤销本轮”。停止/暂停时也记已有写入（不谎报 0）。
      const accounting = recordTurnAccounting(planTurnId)
      if (accounting.changed > 0) {
        emit({
          type: 'turn_summary',
          turnId: planTurnId,
          text: accounting.summary,
          changed: accounting.changed,
          counts: countsOfDiff(accounting.diff),
          undoSteps: accounting.undoSteps,
          canUndoTurn: accounting.canUndoTurn,
        })
      }
      state.turnDocBefore = null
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
      updateTask(
        task.id,
        'running',
        attempt > 1 ? t('ai.runtime.task.attempt', { attempt }) : undefined,
      )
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
        updateTask(task.id, 'pending', t('ai.runtime.task.stopped'))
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
          return { reason: t('ai.runtime.review.task-failed', { taskId: task.id, problem }) }
        }
        scheduler.markDone(task.id)
        updateTask(task.id, 'done', result.text)
        return 'done'
      }
      const reason = result.text || t('ai.runtime.task.model-incomplete')
      if (attempt < 2) {
        emit({ type: 'task_retry', taskId: task.id, attempt: attempt + 1, reason })
        continue
      }
      scheduler.markFailed(task.id)
      updateTask(task.id, 'failed', reason)
      return { reason: t('ai.runtime.task.failed', { taskId: task.id, reason }) }
    }
    return { reason: t('ai.runtime.task.retry-incomplete') }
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
      emit({ type: 'review_skipped', reason: t('ai.runtime.review.skipped') })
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
        setPlanStatus('paused', t('ai.runtime.review.undetermined', { error: verdict.error }))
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
        escalate(
          t('ai.runtime.review.rejected', {
            problems:
              verdict.findings
                .map((finding) => finding.problem)
                .join(t('ai.list.semicolon')) || t('ai.runtime.review.directional'),
          }),
        )
        return { ok: false, status: 'escalated' }
      }
      // needs_revision
      if (round >= MAX_REVIEW_ROUNDS) {
        escalate(
          t('ai.runtime.review.rounds-failed', {
            rounds: MAX_REVIEW_ROUNDS,
            problems: verdict.findings
              .map((finding) => finding.problem)
              .join(t('ai.list.semicolon')),
          }),
        )
        return { ok: false, status: 'escalated' }
      }
      const repairId = `R${round}`
      updateTask(repairId, 'running', t('ai.runtime.review.repair-task'))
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
        escalate(
          t('ai.runtime.repair.failed', {
            message: repaired.text || t('ai.runtime.repair.model-incomplete'),
          }),
        )
        return { ok: false, status: 'escalated' }
      }
      updateTask(repairId, 'done', repaired.text)
      emit({ type: 'repair_done', round, taskId: repairId })
    }
    escalate(
      t('ai.runtime.review.rounds-failed-no-findings', { rounds: MAX_REVIEW_ROUNDS }),
    )
    return { ok: false, status: 'escalated' }
  }

  const escalate = (reason) => {
    state.scheduler?.escalate()
    setPlanStatus('escalated', reason)
    emit({ type: 'plan_escalated', reason, plan: state.plan, tasks: state.taskStatus })
    append([
      {
        type: 'session_note',
        data: { text: t('ai.runtime.plan.escalated-note', { reason }) },
      },
    ])
  }

  const finishPlanDone = () => {
    setPlanStatus('done')
    const summary = t('ai.runtime.plan.done-summary', {
      goal: state.plan?.goal ?? '',
      count: Object.values(state.taskStatus).filter((status) => status === 'done').length,
    })
    state.history = [...state.history, { role: 'assistant', content: summary }]
    syncMessages()
    emit({ type: 'plan_done', plan: state.plan, tasks: state.taskStatus, summary })
  }

  /* ───────────────────────── 对外动作 ───────────────────────── */

  /**
   * 用户提交一条指令（空闲 = 立刻开 turn；运行中 = 入队 / 控制命令）。
   *
   * `options.attachments` 是本次 user 消息的图片引用。MVP 只支持空闲时
   * 普通对话附图：运行中不入队、计划模式不支持、斜杠命令不接受图片。
   */
  const submit = async (text, mode = 'followup', options = {}) => {
    const content = typeof text === 'string' ? text.trim() : ''
    const attachments = normalizeImageAttachments(options?.attachments)
    if (content === '' && attachments.length === 0) return { status: 'empty' }
    if (content !== '' && isControlCommand(content)) {
      if (attachments.length > 0) {
        return { status: 'unsupported', reason: 'control-with-images' }
      }
      if (state.status === 'running') {
        await stop(t('ai.runtime.stop-reason.user'))
        return { status: 'interrupted' }
      }
      emit({ type: 'control_noop', message: t('ai.runtime.control-noop') })
      return { status: 'control-noop' }
    }
    if (state.status === 'running') {
      if (attachments.length > 0) {
        // 队列 / 中途注入的协议目前只收文本；附图不静默丢图，直接告诉调用方。
        return { status: 'busy', reason: 'attachments-while-running' }
      }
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
    // 计划正在审批 / DAG 执行时不再插一轮普通对话：否则两个执行器会同时
    // 写文档，历史也会与计划摘要交错。调用方（面板）会把它当成忙提示。
    if (planExecutionLock) return { status: 'busy', reason: 'plan-approval' }
    if (state.planMode) {
      if (attachments.length > 0) return { status: 'unsupported', reason: 'plan-mode-images' }
      return requestPlan(content)
    }
    return startTurn(content, { attachments })
  }

  /** 停止：abort 在途 step、服务端 abort、计划 halted；已执行的写不回滚。 */
  const stop = async (reason = t('ai.runtime.stop-reason.user')) => {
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
    setStatus('stopped')
    const text =
      writes > 0
        ? t('ai.runtime.stop.done-writes', { writes })
        : t('ai.runtime.stop.done-clean')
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
    // 允许立即开始新 turn（输入框保持可用）；但若等待期间已经有新 turn
    // 启动，不能把它的 abort controller 清掉（否则 /stop 又失效）。
    if (state.status !== 'running') abort = null
    return { status: 'stopped', text, writesApplied: writes }
  }

  /** 计划 halted / paused 后显式恢复。 */
  const resumePlan = async () => {
    if (state.scheduler === null || state.plan === null) {
      return { ok: false, error: t('ai.runtime.plan.none-resumable') }
    }
    if (state.status === 'running') return { ok: false, error: t('ai.runtime.busy.running') }
    // 与 approvePlan 共用同一个互斥：双击「继续」不会并起两个 DAG。
    if (planExecutionLock) {
      return { ok: false, error: t('ai.runtime.approve.plan-busy') }
    }
    planExecutionLock = true
    try {
      await waitForCompaction()
      if (state.status === 'running') return { ok: false, error: t('ai.runtime.busy.running') }
      stopRequested = false
      if (session !== null) {
        const resumed = await session.plan('resume')
        if (stopRequested) {
          return { ok: false, status: 'stopped', error: t('ai.runtime.stopped-plan-not-resumed') }
        }
        if (resumed === null || resumed.ok !== true) {
          return { ok: false, error: resumed?.error ?? t('ai.runtime.resume.failed') }
        }
      }
      if (stopRequested) {
        return { ok: false, status: 'stopped', error: t('ai.runtime.stopped-plan-not-resumed') }
      }
      state.scheduler.resume()
      state.planStatus = 'approved'
      emit({ type: 'plan_resumed', plan: state.plan, tasks: state.taskStatus })
      state.turnWrites = 0
      state.planSteps = 0
      const controller = new AbortController()
      abort = controller
      setStatus('running')
      const promise = executePlan()
      activeRun = promise
      try {
        return await promise
      } finally {
        if (activeRun === promise) activeRun = null
        if (abort === controller) abort = null
      }
    } finally {
      planExecutionLock = false
    }
  }

  /** 从服务端快照恢复（刷新后）。 */
  const restore = (snapshot) => {
    if (snapshot === null || typeof snapshot !== 'object') return
    state.interrupted = snapshot.interrupted === true
    state.history = conversationOf(snapshot.messages)
    // 恢复的是服务端完整对话：上一页里的 `/compact` 摘要没有随快照保存，
    // 不能把旧摘要套到新历史上。
    state.historySummary = ''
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
      messages: conversationOf(state.history),
    })
    if (state.interrupted) {
      emit({ type: 'interrupted', lastTurn: snapshot.lastTurn })
    }
    // P311：恢复后先给出上下文占用（没有历史时也从 system 估算）。
    emit({ type: 'context_usage', ...contextUsageNow() })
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
    append([{ type: 'session_note', data: { text: t('ai.runtime.plan.exit-note') } }])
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
   *
   * @param {{ sync?: boolean }} [options] `sync:false` 用于切换工作区：只清
   *   本地运行态，不把空消息写回旧项目的会话（切回去还要能恢复）。
   */
  const clearConversation = (options = {}) => {
    if (state.status === 'running') return false
    // 压缩在等语义摘要时清空，摘要回来会把旧历史写回来（等于复活已清空的会话）。
    if (compactionLock !== null) return false
    state.history = []
    state.historySummary = ''
    state.lastUsage = null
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
    state.turnDocBefore = null
    state.lastDiff = null
    state.undoAudit = { checked: 0, missing: 0 }
    state.turnAuditUndoSteps = 0
    state.lastTurnUndo = null
    state.mode = 'chat'
    queue.clear()
    // 切换工作区时传 `sync:false`：旧项目的会话应原样保留，切回去还能恢复；
    // 只有用户主动 `/clear` 才把空消息写回当前会话。
    if (options?.sync !== false) syncMessages([])
    emit({ type: 'conversation_cleared' })
    emit({ type: 'context_usage', ...contextUsageNow() })
    return true
  }

  /**
   * 等当前 turn 与在途压缩都收尾（不主动停止）。
   *
   * 切换工作区时先 `stop()` 中止旧 turn，再调用它等压缩锁释放，避免新项目
   * 的历史被旧压缩摘要覆盖。调用方应在 project 切换期间禁止新 turn 启动。
   */
  const waitForIdle = async () => {
    while (activeRun !== null) {
      const run = activeRun
      try {
        await run
      } catch {
        // turn 自己已经处理过错误；这里只等它收尾
      }
      if (activeRun === run) activeRun = null
    }
    await waitForCompaction()
  }

  /**
   * 合并两段“历史压缩”摘要（P323）：旧摘要不因二次压缩而丢失。
   *
   * 同一段摘要重复出现时只保留一份；总长有上限，避免反复压缩把 system 提示
   * 撑爆（确定性摘要本身通常只有几百字符，上限只是兜底）。
   */
  const HISTORY_SUMMARY_MAX_CHARS = 4000
  const mergeHistorySummary = (previous, next) => {
    const oldText = typeof previous === 'string' ? previous.trim() : ''
    const newText = typeof next === 'string' ? next.trim() : ''
    if (newText === '') return oldText
    if (oldText === '') return newText
    if (newText.includes(oldText)) return newText
    if (oldText.includes(newText)) return oldText
    const combined = `${oldText}\n${newText}`
    return combined.length <= HISTORY_SUMMARY_MAX_CHARS
      ? combined
      : combined.slice(0, HISTORY_SUMMARY_MAX_CHARS)
  }

  /**
   * 用户主动压缩上下文（P311 `/compact`）。
   *
   * 复用 P273 的同一组预算与算法（`compactHistory` → 工具结果 8192 头/尾、
   * 当前上下文预算、至少保留最近 2 轮），但由用户显式触发：
   *
   * - running 中拒绝（在途 turn 还会往历史里写，压缩会被冲掉）；
   * - 空历史 / 未超预算 / 压缩失败都给明确结果，**不改任何状态**；
   * - 只有 `status === 'compacted'` 才写回 `state.history` 并把压缩后的
   *   纯对话同步给会话快照（刷新后模型看到的就是压缩后的上下文）；
   * - 全流程不碰文档、不调模型，失败时零写入。
   *
   * @returns {{status:string, beforeChars?:number, afterChars?:number, ...}}
   */
  const applyCompactedResult = (result, summaryOverride) => {
    state.history = result.messages
    const freshSummary =
      typeof summaryOverride === 'string' && summaryOverride.trim() !== ''
        ? summaryOverride.trim()
        : typeof result.summary === 'string'
          ? result.summary.trim()
          : ''
    // P323：二次压缩不能覆盖第一次的摘要。旧摘要描述的是更早被省略的轮次，
    // 新摘要只描述这次新丢的轮次；用“保留旧的 + 追加新的”合并，模型才不会
    // 只记得最近一次压缩、忘了更早的工程实体。
    const mergedSummary = mergeHistorySummary(state.historySummary, freshSummary)
    if (mergedSummary !== '') state.historySummary = mergedSummary
    // 会话快照跟着压缩：否则刷新后又会把完整对话恢复回来，等于没压。
    syncMessages()
    const usage = contextUsageNow()
    const { messages: _compactedMessages, ...summary } = result
    const finalSummary = mergedSummary
    emit({ type: 'context_compacted', ...summary, summary: finalSummary, usage })
    emit({ type: 'context_usage', ...usage })
    append([
      {
        type: 'session_note',
        data: {
          text: t('ai.runtime.compact.note', {
            before: result.beforeChars,
            after: result.afterChars,
            kept: result.keptTurns,
            dropped: result.droppedTurns,
          }),
        },
      },
    ])
    return { ...result, summary: finalSummary, usage }
  }

  /**
   * 用户主动压缩上下文（P311 `/compact`）。同步返回结果，失败零写入。
   */
  const compact = () => {
    if (state.status === 'running') return { status: 'busy' }
    if (compactionLock !== null) return { status: 'busy', reason: 'compacting' }
    const result = compactHistory(state.history, {
      toolBudget: TOOL_RESULT_BUDGET,
      historyBudget: historyBudgetNow(),
    })
    if (result.status !== 'compacted') {
      return result
    }
    return applyCompactedResult(result)
  }

  /**
   * 带可选 LLM 语义摘要回调的异步压缩（DSH `compaction-basic` 风格）：
   * 先按 P273 预算压缩，若提供了 `summarize` 回调且压缩成功，则异步请求语义摘要；
   * 回调失败或返回空串时自动退回包含工程实体引用的确定性摘要。
   *
   * P323 并发约定：
   * - 从进入函数到摘要落盘持 `compactionLock`；第二个 `/compact` 直接返回
   *   `busy`，不会两份结果互相覆盖；
   * - 等待摘要期间新的 turn 会在 `waitForCompaction` 处等待，不会让新历史
   *   被这份“基于旧历史算出来的”压缩结果覆盖；
   * - 传给摘要回调的 `droppedMessages` 用 `compactHistory` 的精确计数，
   *   不再用 `state.history.length - result.messages.length`（工具裁剪不删
   *   消息、畸形消息会被过滤，数组长度差会切错前缀）。
   */
  const compactAsync = async (compactOptions = {}) => {
    if (state.status === 'running') return { status: 'busy' }
    if (compactionLock !== null) {
      return {
        status: 'busy',
        reason: 'compacting',
        message: t('ai.runtime.compact.busy'),
      }
    }
    let releaseLock = () => {}
    const lock = {
      promise: new Promise((resolve) => {
        releaseLock = resolve
      }),
    }
    compactionLock = lock
    try {
      const result = compactHistory(state.history, {
        toolBudget: TOOL_RESULT_BUDGET,
        historyBudget: historyBudgetNow(),
      })
      if (result.status !== 'compacted') return result

      let semanticSummary = ''
      if (typeof compactOptions.summarize === 'function' && result.droppedTurns > 0) {
        try {
          const droppedCount = Number.isInteger(result.droppedMessages)
            ? Math.min(Math.max(0, result.droppedMessages), state.history.length)
            : 0
          const raw = await compactOptions.summarize({
            droppedMessages: state.history.slice(0, droppedCount),
            droppedTurns: result.droppedTurns,
            deterministicSummary: result.summary,
          })
          if (typeof raw === 'string' && raw.trim() !== '') {
            semanticSummary = `【历史压缩】${raw.trim().slice(0, 1000)}`
          }
        } catch {
          // 摘要模型调用失败时静默退回确定性摘要，保证 /compact 本身成功
        }
      }
      return {
        ...applyCompactedResult(result, semanticSummary),
        semanticSummary: semanticSummary !== '',
      }
    } finally {
      if (compactionLock === lock) compactionLock = null
      releaseLock()
    }
  }

  /**
   * 轮级复合撤销：一次性回退最近一轮 AI 修改产生的所有 undo 步。
   *
   * P323：
   * - `turnId` 可选；旧按钮会把新建时的 turnId 带上，若之后又开始了新 turn，
   *   直接拒绝（`stale-turn`），绝不能“点旧按钮撤销新的一轮”。
   * - 部分回滚失败时按 `undoneSteps` 扣减 `lastTurnUndo.steps`，并把下一次的
   *   `expectedDepth` 换成实际深度；返回值写明剩余步数，不谎报成功。
   */
  const undoLastTurn = async (turnId) => {
    if (state.status === 'running') {
      return {
        ok: false,
        code: 'busy',
        message: t('ai.runtime.undo.busy'),
        undoneSteps: 0,
        remainingSteps: state.lastTurnUndo?.steps ?? 0,
      }
    }
    const target = state.lastTurnUndo
    if (target === null || target.steps <= 0) {
      return {
        ok: false,
        code: 'nothing-to-undo',
        message: t('ai.runtime.undo.none'),
        undoneSteps: 0,
        remainingSteps: 0,
      }
    }
    if (typeof turnId === 'string' && turnId !== '' && target.turnId !== turnId) {
      return {
        ok: false,
        code: 'stale-turn',
        message: t('ai.runtime.undo.stale'),
        undoneSteps: 0,
        remainingSteps: target.steps,
      }
    }
    if (target.undone === true) {
      return {
        ok: false,
        code: 'already-undone',
        message: t('ai.runtime.undo.done'),
        undoneSteps: 0,
        remainingSteps: 0,
      }
    }
    const result = await undoDocumentSteps({
      getSource: documentSourceNow,
      getSnapshot: documentSnapshotNow,
      tools: toolsNow(),
      steps: target.steps,
      expectedDepth: target.afterDepth,
      expectedBeforeDepth: target.beforeDepth,
    })
    if (result.ok !== true) {
      const undone = Number.isInteger(result.undoneSteps) && result.undoneSteps > 0
        ? result.undoneSteps
        : 0
      const remaining = Math.max(0, target.steps - undone)
      const currentAfterDepth =
        Number.isInteger(result.afterDepth) ? result.afterDepth : target.afterDepth
      if (undone > 0) {
        // 下一次只回退剩余步数，并从**实际**深度继续校验；剩余为 0 表示
        // 步数已经走完（例如最终深度不符），标记 undone，避免再次点击。
        state.lastTurnUndo = {
          ...target,
          steps: remaining,
          afterDepth: currentAfterDepth,
          undone: remaining === 0,
        }
        emit({
          type: 'turn_undo_partial',
          turnId: target.turnId,
          undoneSteps: undone,
          remainingSteps: remaining,
          message: result.message,
        })
        append([
          {
            type: 'session_note',
            data: {
              text: t('ai.runtime.undo.partial-note', {
                undone,
                remaining,
                message: result.message ?? t('ai.runtime.undo.failed'),
              }),
              turnId: target.turnId,
            },
          },
        ])
      }
      return {
        ...result,
        undoneSteps: undone,
        remainingSteps: remaining,
        message:
          undone > 0
            ? t('ai.runtime.undo.partial-result', {
                undone,
                remaining,
                message: result.message ?? t('ai.runtime.undo.failed'),
              })
            : result.message,
      }
    }
    state.lastTurnUndo = { ...target, undone: true }
    emit({
      type: 'turn_undone',
      turnId: target.turnId,
      steps: result.undoneSteps,
      beforeDepth: result.beforeDepth,
      afterDepth: result.afterDepth,
    })
    append([
      {
        type: 'session_note',
        data: {
          text: t('ai.runtime.undo.done-note', { steps: result.undoneSteps }),
          turnId: target.turnId,
        },
      },
    ])
    emit({ type: 'context_usage', ...contextUsageNow() })
    return { ...result, remainingSteps: 0 }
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
    restore,
    dispose,
    dismissPlan,
    clearConversation,
    /** 等当前 turn 与压缩收尾；用于切换工作区前。 */
    waitForIdle,
    /** P311：用户主动压缩上下文（`/compact`）。同步返回结果，失败零写入。 */
    compact,
    /** DSH：支持异步语义摘要回调的上下文压缩（失败自动回退确定性摘要）。 */
    compactAsync,
    /** 轮级复合撤销：一次性回退上一轮 AI 写入的所有 undo 步。 */
    undoLastTurn,
    /** P311：当前上下文占用估算（system + 保存中的历史，含可选实测 token/缓存命中）。 */
    contextUsage: contextUsageNow,
    /**
     * 设置页保存最大上下文后同步本地预算；0 = 回到默认 24k 字符。
     * 不清空历史，只改变下一轮 prompt 裁剪与占用显示的分母。
     */
    setContextWindow(tokens) {
      const next = Number.isInteger(tokens) && tokens > 0 ? tokens : 0
      if (next === contextWindow) return
      contextWindow = next
      emit({ type: 'context_usage', ...contextUsageNow() })
    },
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
    /** 最近一轮的文档 diff（Map 形式；界面用 turn_summary 的 text）。 */
    get lastDiff() {
      return state.lastDiff
    },
    get interrupted() {
      return state.interrupted
    },
    get lastTurn() {
      return state.lastTurn
    },
    /** 最近一轮可复合撤销的记录（无写操作时为 null）。 */
    get lastTurnUndo() {
      return state.lastTurnUndo === null ? null : { ...state.lastTurnUndo }
    },
    /** P323：是否有压缩正在等语义摘要（面板据此拒绝清空/再次压缩）。 */
    get compacting() {
      return compactionLock !== null
    },
    /** 最近一次 turn 生效的规则包记录（P291；会话快照另有服务端投影）。 */
    get lastRules() {
      return state.lastRules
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
