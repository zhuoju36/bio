/**
 * 计划契约与校验（服务端口径）。
 *
 * 计划模式的第一条规则是**先审批、后执行**：计划在审批前不产生任何写入。
 * 因此校验必须在服务端做一遍（客户端的面板编辑不可信），且**面对畸形输入
 * 不抛异常**——只读打开一个坏计划时，用户要看到"哪一条坏了"，而不是 500。
 *
 * 校验覆盖的决策点（与 ADR-0039 对应）：
 * - 依赖必须存在、且无环（否则执行器会永远等不到可跑任务）；
 * - 工具必须存在（客户端交出它实际能调用的工具表，服务端按 `impact` 判读）；
 * - 写任务必须有验收标准（否则"做完了"不可判定）；
 * - planner / reviewer 只读：不能声明写任务，工具白名单只能是 `read`；
 * - 预算必须是正数；缺省值由执行器兜底，但显式写错要报出来。
 */

/** 三个角色（用户裁决：loads/solver/checker 并入 modeler / reviewer）。 */
export const PLAN_ROLES = ['planner', 'modeler', 'reviewer'] as const
export type PlanRole = (typeof PLAN_ROLES)[number]

/** 任务状态机（执行器写，服务端只存）。 */
export const TASK_STATUSES = ['pending', 'running', 'done', 'failed', 'blocked', 'cancelled'] as const
export type TaskStatus = (typeof TASK_STATUSES)[number]

/** 计划状态（审批 + 执行）。 */
export const PLAN_STATUSES = [
  'proposed',
  'returned',
  'approved',
  'running',
  'paused',
  'halted',
  'escalated',
  'done',
] as const
export type PlanStatus = (typeof PLAN_STATUSES)[number]

/** 一条计划任务（与前端 `Plan` 同形）。 */
export interface PlanTask {
  readonly id: string
  readonly title: string
  readonly objective: string
  readonly dependsOn: readonly string[]
  readonly assignee: PlanRole
  readonly tools: readonly string[]
  readonly writes: boolean
  readonly acceptance: readonly string[]
}

/** 结构化计划。 */
export interface Plan {
  readonly goal: string
  readonly assumptions: readonly string[]
  readonly risks: readonly string[]
  readonly tasks: readonly PlanTask[]
  readonly budget: { readonly maxSteps: number; readonly maxMinutes: number }
}

/** 客户端能调用的工具（`/api/tools` + 浏览器注册表的并集）。 */
export interface PlanToolInfo {
  readonly name: string
  readonly impact: string
}

/** 一条校验问题（code 稳定，message 可直接显示）。 */
export interface PlanIssue {
  readonly code: string
  readonly field: string
  readonly message: string
}

/** 校验结果：要么是规范化后的计划，要么是问题清单。 */
export type PlanValidation =
  | { readonly ok: true; readonly plan: Plan }
  | { readonly ok: false; readonly issues: readonly PlanIssue[] }

/** 默认预算：执行器不填时用它，面板也显示同一个数。 */
export const DEFAULT_PLAN_BUDGET = { maxSteps: 40, maxMinutes: 15 } as const

/** 是否是普通对象（数组 / null / 原始值都不算）。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 非空字符串（去掉首尾空白后判断；返回值保持原样）。 */
function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

/** 字符串数组（只保留非空字符串；非数组返回空表）。 */
function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    const text = nonEmptyString(item)
    if (text !== undefined) out.push(text)
  }
  return out
}

/**
 * 模型侧函数名（真实名的非法字符换成 `_`）。
 *
 * 与 `packages/bio-plugin-ai/client/agent.js` 的 `toModelToolName` 同一规则中
 * 最常用的那一半：真实 provider 只会看到 `struct_get_document` 这种形式，
 * 于是模型写计划时也常照抄它。这里只做"非法字符 → `_`"的反解；超过 64 位的
 * 截断/哈希后缀不在服务端复核（当前工具名都远短于 64 位）。
 */
function modelToolName(realName: string): string {
  return realName.replace(/[^A-Za-z0-9_-]/g, '_')
}

/**
 * 把计划里的工具名反解成**工具表真实名**（不认识的原样保留，交给校验报问题）。
 *
 * 服务端是审批的权威，不能假设客户端已经规范化过：老客户端 / 手改计划 /
 * 直接调 API 的脚本都可能带下划线名。只映射"能确定对应哪个真实工具"的值。
 */
function canonicalToolNames(values: readonly string[], toolImpact: ReadonlyMap<string, string>): string[] {
  return values.map((value) => {
    if (toolImpact.has(value)) return value
    for (const name of toolImpact.keys()) {
      if (modelToolName(name) === value) return name
    }
    return value
  })
}

/** 正整数（容错：数字字符串也接受？不——显式写错要报，别猜）。 */
function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

/**
 * 校验并规范化一份计划。
 *
 * @param input 任意输入（来自 HTTP 请求体，必须当成不可信）
 * @param availableTools 当前实际可调用的工具（缺省时跳过"工具存在"检查，
 *   但角色只读约束仍按声明的 `writes` 判断）
 */
export function validatePlan(
  input: unknown,
  availableTools: readonly PlanToolInfo[] = [],
): PlanValidation {
  const issues: PlanIssue[] = []
  const push = (code: string, field: string, message: string): void => {
    issues.push({ code, field, message })
  }

  if (!isRecord(input)) {
    return {
      ok: false,
      issues: [{ code: 'plan-not-object', field: 'plan', message: '计划必须是一个 JSON 对象。' }],
    }
  }

  const goal = nonEmptyString(input['goal'])
  if (goal === undefined) {
    push('plan-goal-missing', 'goal', '计划缺少目标（goal）：用一句话说清这次要做什么。')
  }

  const rawBudget = isRecord(input['budget']) ? input['budget'] : undefined
  const maxSteps =
    rawBudget === undefined ? DEFAULT_PLAN_BUDGET.maxSteps : positiveInteger(rawBudget['maxSteps'])
  const maxMinutes =
    rawBudget === undefined
      ? DEFAULT_PLAN_BUDGET.maxMinutes
      : positiveInteger(rawBudget['maxMinutes'])
  if (maxSteps === undefined) {
    push('plan-budget-invalid', 'budget.maxSteps', '预算 maxSteps 必须是正整数。')
  }
  if (maxMinutes === undefined) {
    push('plan-budget-invalid', 'budget.maxMinutes', '预算 maxMinutes 必须是正整数。')
  }

  const rawTasks = Array.isArray(input['tasks']) ? input['tasks'] : []
  if (rawTasks.length === 0) {
    push('plan-tasks-empty', 'tasks', '计划至少要有一条任务；没有任务就不是可执行的计划。')
  }

  const toolImpact = new Map<string, string>()
  for (const tool of availableTools) {
    if (typeof tool?.name === 'string' && tool.name !== '') toolImpact.set(tool.name, tool.impact)
  }

  const tasks: PlanTask[] = []
  const seenTaskIds = new Set<string>()
  for (let index = 0; index < rawTasks.length; index += 1) {
    const raw = rawTasks[index]
    const field = `tasks[${index}]`
    if (!isRecord(raw)) {
      push('task-not-object', field, '任务必须是 JSON 对象。')
      continue
    }
    const id = nonEmptyString(raw['id'])
    const title = nonEmptyString(raw['title'])
    const objective = nonEmptyString(raw['objective'])
    const assignee = raw['assignee']
    if (id === undefined) {
      push('task-id-missing', `${field}.id`, '任务缺少 id（计划内唯一）。')
    } else if (seenTaskIds.has(id)) {
      push('task-id-duplicate', `${field}.id`, `任务 id ${id} 重复；依赖按 id 引用，必须唯一。`)
    } else {
      seenTaskIds.add(id)
    }
    if (title === undefined) push('task-title-missing', `${field}.title`, '任务缺少标题（title）。')
    if (objective === undefined) {
      push('task-objective-missing', `${field}.objective`, '任务缺少目标（objective）：说清这一条要产出什么。')
    }
    if (assignee !== 'planner' && assignee !== 'modeler' && assignee !== 'reviewer') {
      push(
        'task-assignee-invalid',
        `${field}.assignee`,
        '任务的 assignee 只能是 planner / modeler / reviewer（用户裁决的三个角色）。',
      )
    } else if (assignee !== 'modeler' && raw['writes'] === true) {
      push(
        'task-readonly-role-writes',
        `${field}.writes`,
        `${assignee} 是只读角色，不能有写任务；写操作只能派给 modeler。`,
      )
    }
    if (assignee === 'planner') {
      // planner 的系统提示是"产出计划 JSON"；拿它执行普通任务只会得到另一份
      // 计划，任务却记为 done——静默假成功。要求改派，别让它跑。
      push(
        'task-planner-not-executable',
        `${field}.assignee`,
        'planner 只产出计划、不执行任务：把这条改派给 modeler（独立复核由 reviewer 在计划完成后自动执行）。',
      )
    }

    const writes = raw['writes'] === true
    const acceptance = stringList(raw['acceptance'])
    if (writes && acceptance.length === 0) {
      push(
        'task-write-needs-acceptance',
        `${field}.acceptance`,
        '写任务必须有验收标准（acceptance）：否则"做完了"不可判定。',
      )
    }
    const tools = canonicalToolNames(stringList(raw['tools']), toolImpact)
    if (availableTools.length > 0) {
      for (const tool of tools) {
        const impact = toolImpact.get(tool)
        if (impact === undefined) {
          push('task-tool-unknown', `${field}.tools`, `计划引用了不存在的工具 ${tool}：先从工具表里去掉或改名。`)
          continue
        }
        if ((assignee === 'planner' || assignee === 'reviewer') && impact !== 'read') {
          push(
            'task-role-tool-not-readonly',
            `${field}.tools`,
            `${assignee} 只能使用只读工具，${tool} 的影响面是 ${impact}。`,
          )
        }
      }
    }

    tasks.push({
      id: id ?? '',
      title: title ?? '',
      objective: objective ?? '',
      dependsOn: stringList(raw['dependsOn']),
      assignee: assignee === 'planner' || assignee === 'reviewer' ? assignee : 'modeler',
      tools,
      writes,
      acceptance,
    })
  }

  // 依赖存在性 + 自依赖 + 环。放在最后统一查：先收集完所有 id 才判"存在"。
  const known = new Set(tasks.map((task) => task.id).filter((id) => id !== ''))
  for (const [index, task] of tasks.entries()) {
    for (const dependency of task.dependsOn) {
      if (dependency === task.id) {
        push('task-dep-self', `tasks[${index}].dependsOn`, `任务 ${task.id} 依赖自己。`)
      } else if (!known.has(dependency)) {
        push(
          'task-dep-missing',
          `tasks[${index}].dependsOn`,
          `任务 ${task.id} 依赖的 ${dependency} 不存在。`,
        )
      }
    }
  }
  const cycle = findDependencyCycle(tasks)
  if (cycle !== null) {
    push(
      'task-dep-cycle',
      'tasks',
      `任务依赖成环：${cycle.join(' → ')}；DAG 里环会让执行器永远等不到可跑任务。`,
    )
  }

  if (issues.length > 0 || goal === undefined || maxSteps === undefined || maxMinutes === undefined) {
    return { ok: false, issues }
  }
  return {
    ok: true,
    plan: {
      goal,
      assumptions: stringList(input['assumptions']),
      risks: stringList(input['risks']),
      tasks,
      budget: { maxSteps, maxMinutes },
    },
  }
}

/**
 * 找一条依赖环（Kahn 拓扑排序后仍有剩余即说明有环）。
 *
 * 返回的路径用于错误文案；找不到环时返回 `null`（没有 Kahan 残余）。
 */
export function findDependencyCycle(tasks: readonly PlanTask[]): string[] | null {
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const indegree = new Map<string, number>()
  const dependents = new Map<string, string[]>()
  for (const task of tasks) {
    indegree.set(task.id, 0)
    dependents.set(task.id, [])
  }
  for (const task of tasks) {
    for (const dependency of task.dependsOn) {
      if (!byId.has(dependency) || !indegree.has(dependency)) continue
      indegree.set(task.id, (indegree.get(task.id) ?? 0) + 1)
      dependents.get(dependency)?.push(task.id)
    }
  }
  const queue = [...indegree.entries()].filter(([, value]) => value === 0).map(([id]) => id)
  let visited = 0
  while (queue.length > 0) {
    const id = queue.shift() as string
    visited += 1
    for (const next of dependents.get(id) ?? []) {
      const value = (indegree.get(next) ?? 0) - 1
      indegree.set(next, value)
      if (value === 0) queue.push(next)
    }
  }
  if (visited === tasks.length) return null
  // 剩余节点里挑一个，沿依赖回溯到重复点，形成一条可读环
  const remaining = tasks.find((task) => (indegree.get(task.id) ?? 0) > 0)
  if (remaining === undefined) return null
  const path: string[] = []
  let current: PlanTask | undefined = remaining
  const seen = new Set<string>()
  while (current !== undefined && !seen.has(current.id)) {
    seen.add(current.id)
    path.push(current.id)
    const nextId: string | undefined = current.dependsOn.find((id) => byId.has(id))
    current = nextId === undefined ? undefined : byId.get(nextId)
  }
  if (current !== undefined) path.push(current.id)
  return path.reverse()
}
