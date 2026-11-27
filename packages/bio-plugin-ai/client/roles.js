/**
 * 三个角色：planner / modeler / reviewer。
 *
 * 用户裁决：只保留这三个角色；loads / solver / checker 不单独成角色，而是
 * 变成 modeler 的工具调用与 reviewer 的只读复核。角色之间的边界靠三样东西
 * 落地，缺一不可：
 *
 * 1. **独立系统提示**（本文件的 ROLE_PROMPTS）——说清"你只做什么"；
 * 2. **工具白名单**（`createRoleTools`）——planner / reviewer 只拿到只读工具，
 *    想写也没有可调用的函数；modeler 拿到全部工具；
 * 3. **独立 step 循环**——每个角色一次 turn 复用同一条 stream/session 通道，
 *    事件带 `role`；队长（主会话）汇总并唯一对用户回复。
 *
 * reviewer 不得审自己的实现：执行器只会把 **modeler 的任务**交给 reviewer，
 * 修复任务也派给 modeler（见 runtime.js）。
 */

import { classifyImpact } from './agent.js'

/** 角色显示名。 */
export const ROLE_LABELS = {
  planner: '规划者',
  modeler: '建模者',
  reviewer: '复核者',
}

/** 角色说明（给界面与事件日志）。 */
export const ROLE_DESCRIPTIONS = {
  planner: '只读工具；把复杂请求拆成可执行计划（不执行任何写入）。',
  modeler: '全部工具；按计划任务执行，写入前过锁与提案确认。',
  reviewer: '只读工具；独立复核计划与结果，输出 verdict + findings。',
}

/** 角色是否只读。 */
export function isReadOnlyRole(role) {
  return role === 'planner' || role === 'reviewer'
}

/**
 * 计划 JSON 的输出契约（planner 的系统提示里原样引用）。
 *
 * 用代码块写死形状，是为了让模型不需要猜字段名：执行器与面板都按这个
 * 形状读，猜错一个字段就是一条"模型看着像在干活、其实什么也没发生"。
 */
export const PLAN_JSON_CONTRACT = `{
  "goal": "一句话目标",
  "assumptions": ["前提/假设"],
  "risks": ["风险"],
  "tasks": [
    {
      "id": "T1",
      "title": "短标题",
      "objective": "这一条要产出的具体结果",
      "dependsOn": ["依赖的任务 id"],
      "assignee": "planner | modeler | reviewer",
      "tools": ["允许调用的工具真实名"],
      "writes": false,
      "acceptance": ["可判定的验收标准"]
    }
  ],
  "budget": { "maxSteps": 40, "maxMinutes": 15 }
}`

/** reviewer 的输出契约。 */
export const REVIEW_JSON_CONTRACT = `{
  "verdict": "pass | needs_revision | reject",
  "findings": [
    {
      "id": "R1",
      "severity": "low | medium | high | blocker",
      "problem": "具体问题（说清哪里不对）",
      "requiredFix": "改法（可执行）"
    }
  ]
}`

/** 三个角色的系统提示。 */
export const ROLE_PROMPTS = {
  planner: [
    '你是 bio 结构平台的**规划者（planner）**，只做计划，不执行写入。',
    '',
    '边界：',
    '1. 你只有只读工具（查文档 / 规范 / 结果）。没有写工具是刻意的：计划在用户批准之前，任何写入都不允许发生。',
    '2. 把用户的复杂请求拆成可执行、可验收的任务；写任务只能派给 modeler。',
    '3. 需要独立复核时，把复核派给 reviewer（它只读，不审自己的实现）。',
    '4. 任务之间的依赖用 id 表达；不要制造环。',
    '',
    '输出：**只输出一个 JSON 对象**（必要的话放在 ```json 围栏里），不要写解释性长文。形状：',
    PLAN_JSON_CONTRACT,
    '',
    '约束：',
    '- 写任务（writes:true）必须有非空 acceptance；',
    '- tools 只能引用当前会话实际可用的工具真实名；',
    '- 预算给正整数；没有把握时用默认 40 步 / 15 分钟。',
  ].join('\n'),

  modeler: [
    '你是 bio 结构平台的**建模者（modeler）**，按计划执行具体任务。',
    '',
    '边界：',
    '1. 你拥有全部工具（含写）。写入前仍然要经过模型锁与提案确认；不可撤销操作要等用户逐条确认。',
    '2. 只做当前任务目标范围内的事；不要顺便改计划、不要替 reviewer 下结论。',
    '3. 改模型前先查状态 / 定位真实 id，不要编造构件 id 或数值。',
    '4. 做完了用一两句中文说明改了什么、涉及几个构件；不要复述坐标或贴工具原始 JSON。',
    '',
    '失败时如实说明失败原因与下一步能改什么；不要假装成功。',
  ].join('\n'),

  reviewer: [
    '你是 bio 结构平台的**复核者（reviewer）**，独立复核计划与结果。',
    '',
    '边界：',
    '1. 你只有只读工具，不能修改模型，也不能修复——修复任务由 modeler 做。',
    '2. 你**不得审自己的实现**：你审的是 modeler 的任务与结果。',
    '3. 用验收标准逐条核对；不要用"看起来没问题"代替证据。',
    '',
    '输出：**只输出一个 JSON 对象**（必要的话放在 ```json 围栏里），不要写解释性长文。形状：',
    REVIEW_JSON_CONTRACT,
    '',
    '判定：',
    '- pass：全部验收标准满足；findings 可以为空；',
    '- needs_revision：可修复的问题，逐条给 requiredFix；',
    '- reject：方向性错误 / 不可修复，说明原因。',
  ].join('\n'),
}

/**
 * 仅保留影响面为 `read` 的工具（planner / reviewer）。
 *
 * 返回与工具桥同形的对象，`agent.js` 不需要知道"角色"这回事。
 * 声明里没有 `impact` 时按名字兜底（`classifyImpact`，宁可多问也不擅自写）。
 */
export function filterReadOnlyTools(tools) {
  if (tools === null || tools === undefined) return null
  const declarations = (() => {
    try {
      const listed = typeof tools.list === 'function' ? tools.list() : []
      return Array.isArray(listed) ? listed.filter((item) => item !== null && typeof item === 'object') : []
    } catch {
      return []
    }
  })()
  const allowed = (name) => {
    for (const declaration of declarations) {
      if (declaration.name === name && typeof declaration.impact === 'string') {
        return declaration.impact === 'read'
      }
    }
    return classifyImpact(name, declarations).impact === 'read'
  }
  const readOnly = {
    list() {
      try {
        const listed = typeof tools.list === 'function' ? tools.list() : []
        return Array.isArray(listed) ? listed.filter((item) => allowed(item.name)) : []
      } catch {
        return []
      }
    },
    functions() {
      try {
        const listed = typeof tools.functions === 'function' ? tools.functions() : []
        return Array.isArray(listed) ? listed.filter((item) => allowed(item.name)) : []
      } catch {
        return []
      }
    },
    async call(name, args, options) {
      if (!allowed(name)) {
        return {
          ok: false,
          error: `当前角色只能调用只读工具；${name} 会修改模型，已拒绝。`,
        }
      }
      if (typeof tools.call !== 'function') return { ok: false, error: '工具桥没有 call()。' }
      return tools.call(name, args, options)
    },
  }
  if (typeof tools.preview === 'function') {
    readOnly.preview = (name, args) => (allowed(name) ? tools.preview(name, args) : Promise.resolve(undefined))
  }
  if (typeof tools.subscribe === 'function') {
    readOnly.subscribe = (handler) => tools.subscribe(handler)
  }
  if (typeof tools.status === 'function') {
    readOnly.status = () => tools.status()
  }
  return readOnly
}

/**
 * 按角色取工具视图。
 *
 * @param role planner / modeler / reviewer
 * @param tools 合并后的工具桥
 */
export function createRoleTools(role, tools) {
  if (role === 'modeler') return tools
  return filterReadOnlyTools(tools)
}

/** 角色系统提示 + 共用工具名说明（由 agent 的 DEFAULT_SYSTEM_PROMPT 提供）。 */
export function roleSystemPrompt(role, extra = '') {
  const prompt = ROLE_PROMPTS[role] ?? ROLE_PROMPTS.modeler
  return extra === '' ? prompt : `${prompt}\n\n${extra}`
}

/** 计划模式的用户消息（交给 planner）。 */
export function buildPlanUserMessage(requestText) {
  return [
    '【计划模式】请先产出结构化计划，**不要执行任何写入**。',
    `用户请求：${requestText}`,
    '',
    '只输出一个 JSON 对象（形状见系统提示）。任务里写清楚：谁做、依赖谁、用哪些工具、是否写入、怎么验收。',
  ].join('\n')
}

/** 计划复核的用户消息（交给 reviewer）。 */
export function buildPlanReviewUserMessage(plan) {
  return [
    '【计划复核】请独立复核下面这份计划，只输出 JSON（verdict + findings）。',
    `计划：${JSON.stringify(plan)}`,
    '',
    '重点：依赖是否成立、写任务是否有验收标准、角色边界是否越权、有没有缺的复核。',
  ].join('\n')
}

/** 任务执行的用户消息（交给 modeler）。 */
export function buildTaskUserMessage(task, finishedDeps = []) {
  return [
    `【任务 ${task.id}】${task.title}`,
    `目标：${task.objective}`,
    ...(task.acceptance.length === 0 ? [] : [`验收：${task.acceptance.join('；')}`]),
    ...(task.tools.length === 0 ? [] : [`允许工具：${task.tools.join('、')}`]),
    ...(finishedDeps.length === 0
      ? []
      : [`已完成的前置任务：${finishedDeps.map((id) => `${id}`).join('、')}`]),
    '',
    '只做这个任务范围内的事，做完用一两句中文说明结果。',
  ].join('\n')
}

/** 修复任务的用户消息（交给 modeler）。 */
export function buildRepairUserMessage(findings, round) {
  return [
    `【修复】复核第 ${round} 轮未通过，请按下面每一条修复，只输出修复结果说明。`,
    ...findings.map(
      (finding, index) =>
        `${index + 1}. [${finding.severity}] ${finding.problem}\n   修法：${finding.requiredFix}`,
    ),
    '',
    '不要改计划；修完说明改了哪些构件 / 字段。',
  ].join('\n')
}

/** 结果复核的用户消息（交给 reviewer）。 */
export function buildResultReviewUserMessage({ plan, tasks, round }) {
  return [
    `【结果复核】第 ${round} 轮。请独立复核 modeler 的任务结果，只输出 JSON（verdict + findings）。`,
    `计划目标：${plan.goal}`,
    ...tasks.map(
      (task) =>
        `- ${task.id} ${task.title}（${task.status}${task.lastMessage === undefined ? '' : `）：${task.lastMessage}`}`,
    ),
    '',
    '按每条任务的验收标准核对。你没有写工具；发现问题只给 findings，修复交给 modeler。',
  ].join('\n')
}

/** 读取工具声明的影响面（给计划校验用的 catalog）。 */
export function toolCatalog(tools) {
  if (tools === null || tools === undefined) return []
  let listed = []
  try {
    listed = typeof tools.list === 'function' ? tools.list() : []
  } catch {
    listed = []
  }
  if (!Array.isArray(listed)) return []
  return listed
    .filter((item) => item !== null && typeof item === 'object' && typeof item.name === 'string')
    .map((item) => ({
      name: item.name,
      impact: typeof item.impact === 'string' ? item.impact : classifyImpact(item.name, listed).impact,
    }))
}

/**
 * 从 reviewer 的回复里解析 verdict。
 *
 * 必须是 JSON：散文里的"我觉得可以通过"不可判定，也不该被当成 pass。
 *
 * @returns `{ ok:true, verdict, findings }` 或 `{ ok:false, error }`
 */
export function parseReviewVerdict(text) {
  const object = extractObject(text)
  if (object === null) {
    return { ok: false, error: '复核回复里没有 verdict JSON；无法判断通过与否。' }
  }
  const verdict = object.verdict
  if (verdict !== 'pass' && verdict !== 'needs_revision' && verdict !== 'reject') {
    return { ok: false, error: `复核 verdict 不合法：${String(verdict)}（只能是 pass / needs_revision / reject）。` }
  }
  const rawFindings = Array.isArray(object.findings) ? object.findings : []
  const findings = []
  for (const [index, item] of rawFindings.entries()) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
    const problem = typeof item.problem === 'string' && item.problem !== '' ? item.problem : '未说明问题'
    const requiredFix =
      typeof item.requiredFix === 'string' && item.requiredFix !== ''
        ? item.requiredFix
        : '未给出修法'
    const severity =
      item.severity === 'low' || item.severity === 'medium' || item.severity === 'high' || item.severity === 'blocker'
        ? item.severity
        : 'medium'
    findings.push({
      id: typeof item.id === 'string' && item.id !== '' ? item.id : `R${index + 1}`,
      severity,
      problem,
      requiredFix,
    })
  }
  if (verdict === 'needs_revision' && findings.length === 0) {
    return { ok: false, error: 'verdict=needs_revision 但 findings 为空：修复任务无从下手。' }
  }
  return { ok: true, verdict, findings }
}

/** 从文本里抠 JSON 对象（与 plan.js 的 extractJsonObject 同一规则，避免循环依赖）。 */
function extractObject(text) {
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
          try {
            const parsed = JSON.parse(candidate.slice(start, index + 1))
            if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
          } catch {
            // 试下一个候选
          }
          break
        }
      }
    }
  }
  return null
}
