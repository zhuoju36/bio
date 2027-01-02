/**
 * 计划：结构化解析、客户端预校验、DAG 调度器。
 *
 * 服务端（`examples/bio-demo-web/src/ai-plan.ts`）才是审批的权威校验；这里的
 * 预校验用于**编辑时即时反馈**（面板禁用"批准"并指出哪一条坏了），调度器则
 * 负责执行期约束：
 *
 * - 依赖满足才跑（`dependsOn` 全部 done）；
 * - **写任务串行 + 文档锁**：有写任务在跑时不再启动任何任务；写任务只在没有
 *   其它任务运行时启动；
 * - **只读任务最多 2 路并发**；
 * - 失败重试由编排层做（1 次），本模块只记录状态并把下游标 `blocked`；
 * - 停止 → 计划 `halted`，未启动任务保持 `pending`，运行中的任务回到 `pending`
 *   以便显式恢复；绝不静默改计划。
 */

import { buildToolNameMap } from './agent.js'
import { t } from './i18n.js'

/** 三个角色（与服务端同一份裁决）。 */
export const PLAN_ROLES = ['planner', 'modeler', 'reviewer']

/** 任务状态机。 */
export const TASK_STATUSES = ['pending', 'running', 'done', 'failed', 'blocked', 'cancelled']

/** 默认预算（与服务端 `DEFAULT_PLAN_BUDGET` 同值）。 */
export const DEFAULT_PLAN_BUDGET = { maxSteps: 40, maxMinutes: 15 }

/** 是否是普通对象。 */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 非空字符串。 */
function textOf(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

/** 字符串数组（丢弃空项）。 */
function stringList(value) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const item of value) {
    const text = textOf(item)
    if (text !== undefined) out.push(text)
  }
  return out
}

/**
 * 模型侧函数名 → 工具表里的真实名。
 *
 * 真实 provider 看到的是**规范化后的**函数名（点号换成下划线，见 `agent.js`
 * 的 `buildToolNameMap`），所以它写进计划 `tools` 字段的往往是
 * `struct_get_document`，而不是真实名 `struct.get_document`。这既不是模型
 * 违规、也不该让整份计划作废：按同一张映射表反解即可。
 *
 * 规则：
 * - 已经是工具表里的真实名 → 原样保留；
 * - 能按模型侧名字反解 → 换成真实名；
 * - 都不匹配 → 原样保留，交给校验报"工具不存在"（不猜、不静默改写语义）。
 *
 * @param value 计划里写的工具名（可能带点、可能是下划线形式）
 * @param catalog 可调用工具 `[{name, impact}]`
 */
export function canonicalToolName(value, catalog = []) {
  if (typeof value !== 'string' || value === '') return value
  const mapping = catalogNameMap(catalog)
  const mapped = mapping.byModel.get(value)
  return typeof mapped === 'string' ? mapped : value
}

/**
 * 由工具表建立「模型名 → 真实名」映射（与 agent 建 schema 时同一份规则）。
 *
 * 抽成函数是为了让 `normalizePlan` 一次建表、多个任务复用；`agent.js` 的
 * `buildToolNameMap` 是唯一实现，这里不复制规则。
 */
function catalogNameMap(catalog) {
  const names = []
  for (const tool of Array.isArray(catalog) ? catalog : []) {
    if (tool !== null && typeof tool === 'object' && typeof tool.name === 'string' && tool.name !== '') {
      names.push(tool.name)
    }
  }
  return buildToolNameMap(names)
}

/**
 * 把任务里的工具名统一成真实名（模型侧下划线名 → 带点真实名）。
 *
 * 只做名字映射，不做删除：仍然不认识的名字保留下来，让校验给出可操作的问题。
 */
function canonicalTools(values, catalog) {
  if (!Array.isArray(values) || values.length === 0) return []
  const mapping = catalogNameMap(catalog)
  return values.map((value) => {
    if (typeof value !== 'string') return value
    const mapped = mapping.byModel.get(value)
    return typeof mapped === 'string' ? mapped : value
  })
}

/**
 * 从模型回复里抠出一个 JSON 对象。
 *
 * 模型经常把 JSON 包在 ```json 围栏里，或前后带一句"这是我的计划："。
 * 先试围栏，再在全文里找第一个**配平**的 `{}`（跳过字符串里的括号）。
 *
 * @returns 解析出的对象；找不到返回 `null`
 */
export function extractJsonObject(text) {
  if (typeof text !== 'string' || text === '') return null
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  const candidates = []
  if (fenced !== null) candidates.push(fenced[1])
  candidates.push(text)
  for (const candidate of candidates) {
    const start = candidate.indexOf('{')
    if (start < 0) continue
    let depth = 0
    let inString = false
    let escaped = false
    for (let index = start; index < candidate.length; index += 1) {
      const char = candidate[index]
      if (inString) {
        if (escaped) escaped = false
        else if (char === '\\') escaped = true
        else if (char === '"') inString = false
        continue
      }
      if (char === '"') {
        inString = true
        continue
      }
      if (char === '{') depth += 1
      else if (char === '}') {
        depth -= 1
        if (depth === 0) {
          const slice = candidate.slice(start, index + 1)
          try {
            const parsed = JSON.parse(slice)
            if (isRecord(parsed)) return parsed
          } catch {
            // 这个候选不合法，继续找下一个
          }
          break
        }
      }
    }
  }
  return null
}

/**
 * 规范化一份计划（缺字段补空，不校验）。
 *
 * 任务在缺 id 时补 `T{index+1}`，让面板还能编辑；真正提交时服务端仍会按
 * 原始 id 校验（补出来的 id 提交后是确定的，不会漂移）。
 *
 * `catalog` 给了时，任务里的工具名会从「模型侧下划线名」反解成真实名
 * （真实 provider 会把 `struct.get_document` 发成 `struct_get_document`，
 * 模型照着看到的函数名写计划是常态，不能因此让计划作废）。
 *
 * @param input 任意输入
 * @param catalog 可调用工具 `[{name, impact}]`；省略时不做工具名反解
 */
export function normalizePlan(input, catalog = []) {
  const raw = isRecord(input) ? input : {}
  const rawTasks = Array.isArray(raw.tasks) ? raw.tasks : []
  const tasks = []
  for (const [index, item] of rawTasks.entries()) {
    const task = isRecord(item) ? item : {}
    const assignee = PLAN_ROLES.includes(task.assignee) ? task.assignee : 'modeler'
    const writes = task.writes === true
    tasks.push({
      id: textOf(task.id) ?? `T${index + 1}`,
      title: textOf(task.title) ?? t('ai.plan.default-task-title', { index: index + 1 }),
      objective: textOf(task.objective) ?? '',
      dependsOn: stringList(task.dependsOn),
      assignee,
      tools: canonicalTools(stringList(task.tools), catalog),
      writes,
      acceptance: stringList(task.acceptance),
    })
  }
  const budget = isRecord(raw.budget) ? raw.budget : {}
  const positive = (value, fallback) =>
    typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback
  return {
    goal: textOf(raw.goal) ?? '',
    assumptions: stringList(raw.assumptions),
    risks: stringList(raw.risks),
    tasks,
    budget: {
      maxSteps: positive(budget.maxSteps, DEFAULT_PLAN_BUDGET.maxSteps),
      maxMinutes: positive(budget.maxMinutes, DEFAULT_PLAN_BUDGET.maxMinutes),
    },
  }
}

/** 找一条依赖环（返回 id 路径或 null）。与服务端同一算法，供面板即时提示。 */
export function findDependencyCycle(tasks) {
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const indegree = new Map(tasks.map((task) => [task.id, 0]))
  const dependents = new Map(tasks.map((task) => [task.id, []]))
  for (const task of tasks) {
    for (const dependency of task.dependsOn) {
      if (!byId.has(dependency)) continue
      indegree.set(task.id, (indegree.get(task.id) ?? 0) + 1)
      dependents.get(dependency)?.push(task.id)
    }
  }
  const ready = [...indegree.entries()].filter(([, value]) => value === 0).map(([id]) => id)
  let visited = 0
  while (ready.length > 0) {
    const id = ready.shift()
    visited += 1
    for (const next of dependents.get(id) ?? []) {
      const value = (indegree.get(next) ?? 0) - 1
      indegree.set(next, value)
      if (value === 0) ready.push(next)
    }
  }
  if (visited === tasks.length) return null
  const remaining = tasks.find((task) => (indegree.get(task.id) ?? 0) > 0)
  if (remaining === undefined) return null
  const path = []
  const seen = new Set()
  let current = remaining
  while (current !== undefined && !seen.has(current.id)) {
    seen.add(current.id)
    path.push(current.id)
    const nextId = current.dependsOn.find((id) => byId.has(id))
    current = nextId === undefined ? undefined : byId.get(nextId)
  }
  if (current !== undefined) path.push(current.id)
  return path.reverse()
}

/**
 * 客户端预校验（服务端仍会再校验一遍）。
 *
 * @param plan `normalizePlan` 之后的计划
 * @param catalog 可调用工具 `[{name, impact}]`；省略时跳过工具检查
 * @returns `{ ok, issues: [{code, field, message}] }`
 */
export function validateClientPlan(plan, catalog = []) {
  const issues = []
  const push = (code, field, message) => issues.push({ code, field, message })
  if (textOf(plan?.goal) === undefined) {
    push('plan-goal-missing', 'goal', t('ai.plan.validation.goal-missing'))
  }
  if (!Array.isArray(plan?.tasks) || plan.tasks.length === 0) {
    push('plan-tasks-empty', 'tasks', t('ai.plan.validation.tasks-empty'))
  }
  const impacts = new Map()
  for (const tool of Array.isArray(catalog) ? catalog : []) {
    if (typeof tool?.name === 'string' && tool.name !== '') {
      impacts.set(tool.name, typeof tool.impact === 'string' ? tool.impact : 'unknown')
    }
  }
  const seen = new Set()
  for (const [index, task] of (plan?.tasks ?? []).entries()) {
    const field = `tasks[${index}]`
    if (typeof task.id !== 'string' || task.id === '') {
      push('task-id-missing', `${field}.id`, t('ai.plan.validation.task-id-missing'))
    } else if (seen.has(task.id)) {
      push(
        'task-id-duplicate',
        `${field}.id`,
        t('ai.plan.validation.task-id-duplicate', { id: task.id }),
      )
    }
    else seen.add(task.id)
    if (task.title === '') {
      push('task-title-missing', `${field}.title`, t('ai.plan.validation.task-title-missing'))
    }
    if (task.objective === '') {
      push(
        'task-objective-missing',
        `${field}.objective`,
        t('ai.plan.validation.task-objective-missing'),
      )
    }
    if (!PLAN_ROLES.includes(task.assignee)) {
      push(
        'task-assignee-invalid',
        `${field}.assignee`,
        t('ai.plan.validation.task-assignee-invalid'),
      )
    } else if (task.assignee !== 'modeler' && task.writes === true) {
      push(
        'task-readonly-role-writes',
        `${field}.writes`,
        t('ai.plan.validation.task-readonly-role', { role: task.assignee }),
      )
    }
    if (task.assignee === 'planner') {
      // 执行器给 planner 的系统提示是"产出计划 JSON"，拿它去跑一条普通任务
      // 会得到一份看起来像在工作、实际没有执行任何东西的计划——静默假成功。
      // 与其让它跑，不如在这里明确要求改派（面板可改）。
      push(
        'task-planner-not-executable',
        `${field}.assignee`,
        t('ai.plan.validation.task-planner-not-executable'),
      )
    }
    if (task.writes === true && (!Array.isArray(task.acceptance) || task.acceptance.length === 0)) {
      push(
        'task-write-needs-acceptance',
        `${field}.acceptance`,
        t('ai.plan.validation.task-write-acceptance'),
      )
    }
    for (const tool of task.tools) {
      // 校验同样接受模型侧下划线名：真实 provider 的计划里这是常态，
      // 报"工具不存在"会让用户面对一份其实能跑的计划。
      const realName = canonicalToolName(tool, catalog)
      const impact = impacts.get(realName)
      if (catalog.length > 0 && impact === undefined) {
        push(
          'task-tool-unknown',
          `${field}.tools`,
          t('ai.plan.validation.task-tool-unknown', { tool }),
        )
      } else if ((task.assignee === 'planner' || task.assignee === 'reviewer') && impact !== undefined && impact !== 'read') {
        push(
          'task-role-tool-not-readonly',
          `${field}.tools`,
          t('ai.plan.validation.task-role-tool', {
            role: task.assignee,
            tool,
            impact,
          }),
        )
      }
    }
  }
  const tasks = Array.isArray(plan?.tasks) ? plan.tasks : []
  const known = new Set(tasks.map((task) => task.id))
  for (const [index, task] of tasks.entries()) {
    for (const dependency of task.dependsOn) {
      if (dependency === task.id) {
        push(
          'task-dep-self',
          `tasks[${index}].dependsOn`,
          t('ai.plan.validation.task-dep-self', { taskId: task.id }),
        )
      }
      else if (!known.has(dependency)) {
        push(
          'task-dep-missing',
          `tasks[${index}].dependsOn`,
          t('ai.plan.validation.task-dep-missing', {
            taskId: task.id,
            dependency,
          }),
        )
      }
    }
  }
  const cycle = findDependencyCycle(tasks)
  if (cycle !== null) {
    push(
      'task-dep-cycle',
      'tasks',
      t('ai.plan.validation.task-dep-cycle', { cycle: cycle.join(' → ') }),
    )
  }
  return { ok: issues.length === 0, issues }
}

/**
 * 从模型回复解析计划。
 *
 * @param text 模型回复（可能有围栏 / 前后散文）
 * @param catalog 可调用工具 `[{name, impact}]`；同时用于工具名反解与校验
 * @returns `{ ok:true, plan, validation }` 或 `{ ok:false, error }`
 */
export function parsePlanFromText(text, catalog = []) {
  const object = extractJsonObject(text)
  if (object === null) {
    return {
      ok: false,
      error: t('ai.plan.parse.no-json'),
    }
  }
  // 模型有时会输出**别的** JSON（比如复核 verdict）。这不是"计划缺字段"，
  // 而是"给错了东西"：直接说清楚，别让用户去猜为什么计划面板是空的。
  if (!Array.isArray(object.tasks) && typeof object.goal !== 'string') {
    const keys = Object.keys(object).slice(0, 6)
    return {
      ok: false,
      error: t('ai.plan.parse.not-plan', {
        keys: keys.join(t('ai.list.separator')) || t('ai.plan.parse.empty-keys'),
      }),
    }
  }
  const plan = normalizePlan(object, catalog)
  const validation = validateClientPlan(plan, catalog)
  return { ok: true, plan, validation }
}

/**
 * DAG 调度器。
 *
 * 执行器是**顺序**驱动（一次只跑一个任务的模型 turn），但调度器仍按并发上限
 * 判定"哪些任务现在可以开始"——单测因此能验证"写任务串行、只读最多 2 路"，
 * 而不必真的开两个模型 turn。
 *
 * @param plan 规范化后的计划
 * @param options.maxReads 只读任务并发上限，默认 2
 */
export function createPlanScheduler(plan, options = {}) {
  const maxReads = Number.isInteger(options.maxReads) && options.maxReads > 0 ? options.maxReads : 2
  const tasks = Array.isArray(plan?.tasks) ? plan.tasks : []
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const status = new Map(tasks.map((task) => [task.id, 'pending']))
  const attempts = new Map(tasks.map((task) => [task.id, 0]))
  let halted = false
  let escalated = false

  const statusOf = (id) => status.get(id) ?? 'pending'

  const dependentsOf = (id) => tasks.filter((task) => task.dependsOn.includes(id))

  const blockDependents = (id, seen = new Set()) => {
    if (seen.has(id)) return
    seen.add(id)
    for (const dependent of dependentsOf(id)) {
      if (statusOf(dependent.id) === 'pending') status.set(dependent.id, 'blocked')
      blockDependents(dependent.id, seen)
    }
  }

  const running = () => tasks.filter((task) => statusOf(task.id) === 'running')

  /** 依赖全部 done 的待跑任务（按计划顺序）。 */
  const readyTasks = () =>
    tasks.filter(
      (task) =>
        statusOf(task.id) === 'pending' &&
        task.dependsOn.every((dependency) => statusOf(dependency) === 'done'),
    )

  /**
   * 现在可以启动的任务（受写串行 / 只读并发上限约束）。
   * 已停止或已升级为 escalated 时返回空表。
   */
  const claimableTasks = () => {
    if (halted || escalated) return []
    const active = running()
    if (active.some((task) => task.writes)) return []
    const reads = active.filter((task) => !task.writes).length
    const out = []
    for (const task of readyTasks()) {
      if (task.writes) {
        // 写任务独占：有任何一个在跑都不启动；只取第一条写任务
        if (active.length === 0 && out.length === 0) out.push(task)
      } else if (reads + out.length < maxReads) {
        out.push(task)
      }
    }
    return out
  }

  /** 计划级状态，供界面与事件使用。 */
  const planState = () => {
    if (escalated) return 'escalated'
    if (halted) return 'halted'
    if (tasks.every((task) => statusOf(task.id) === 'done')) return 'done'
    const active = running()
    if (active.length > 0) return 'running'
    const pending = tasks.filter((task) => statusOf(task.id) === 'pending')
    const failed = tasks.filter((task) => statusOf(task.id) === 'failed')
    if (pending.length === 0) {
      return failed.length > 0 ? 'paused' : 'done'
    }
    if (failed.length > 0 && claimableTasks().length === 0) return 'paused'
    return claimableTasks().length > 0 ? 'ready' : 'blocked'
  }

  const canRetry = (id) => statusOf(id) === 'failed' && (attempts.get(id) ?? 0) < 2

  return {
    statusOf,
    attemptsOf: (id) => attempts.get(id) ?? 0,

    ready() {
      return readyTasks()
    },

    claimable() {
      return claimableTasks()
    },

    /** 取下一个要跑的任务（执行器顺序驱动时用）。 */
    next() {
      return claimableTasks()[0] ?? null
    },

    /**
     * 从服务端快照恢复任务状态。
     *
     * 中断时留下的 `running` 回到 `pending`（没有在途 turn 了），其余原样；
     * 这样刷新后点"继续"能从那一条重跑，而不是永远卡在 running。
     */
    adoptTaskStatus(byTask = {}) {
      for (const [taskId, taskStatus] of Object.entries(byTask)) {
        if (!status.has(taskId)) continue
        status.set(taskId, taskStatus === 'running' ? 'pending' : taskStatus)
      }
    },

    markRunning(id) {
      if (!status.has(id)) return false
      status.set(id, 'running')
      attempts.set(id, (attempts.get(id) ?? 0) + 1)
      return true
    },

    markDone(id) {
      if (!status.has(id)) return false
      status.set(id, 'done')
      return true
    },

    markFailed(id) {
      if (!status.has(id)) return false
      status.set(id, 'failed')
      blockDependents(id)
      return true
    },

    markCancelled(id) {
      if (!status.has(id)) return false
      status.set(id, 'cancelled')
      blockDependents(id)
      return true
    },

    /** 失败后重试一次：只有第一次失败可重试（attempts < 2）。 */
    canRetry,

    retry(id) {
      if (!canRetry(id)) return false
      status.set(id, 'pending')
      return true
    },

    /** 停止：运行中的任务回到 pending（显式恢复后可重跑），未启动保持 pending。 */
    halt() {
      halted = true
      for (const task of tasks) {
        if (statusOf(task.id) === 'running') status.set(task.id, 'pending')
      }
    },

    resume() {
      halted = false
    },

    escalate() {
      escalated = true
    },

    isHalted: () => halted,
    isEscalated: () => escalated,

    /** 计划级状态，供界面与事件使用。 */
    planState,

    /** 快照（事件 / 调试）。 */
    snapshot() {
      return tasks.map((task) => ({
        id: task.id,
        assignee: task.assignee,
        writes: task.writes,
        status: statusOf(task.id),
        attempts: attempts.get(task.id) ?? 0,
      }))
    },

    /** 计划里所有 modeler 的实现任务（reviewer 只审这些，不审自己）。 */
    implementationTasks() {
      return tasks.filter((task) => task.assignee === 'modeler')
    },

    taskById: (id) => byId.get(id) ?? null,
  }
}
