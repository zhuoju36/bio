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

import { isAiSolveTool } from '@building-in-one/bio-core'

import { classifyImpact } from './agent.js'
import { classifyToolAccess } from './document-policy.js'
import { t } from './i18n.js'

/** 角色显示名（每次读取按当前 locale 求值，切换语言后界面随之更新）。 */
export const ROLE_LABELS = {
  get planner() {
    return t('ai.role.planner')
  },
  get modeler() {
    return t('ai.role.modeler')
  },
  get reviewer() {
    return t('ai.role.reviewer')
  },
}

/** 角色说明（给界面与事件日志）。 */
export const ROLE_DESCRIPTIONS = {
  get planner() {
    return t('ai.role.planner.description')
  },
  get modeler() {
    return t('ai.role.modeler.description')
  },
  get reviewer() {
    return t('ai.role.reviewer.description')
  },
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
 *
 * `tools` 的说明必须点明**真实名带点号**：真实 provider 看到的是
 * `struct_get_document` 这种规范化函数名（点号换下划线），照抄进计划会被
 * 校验当成不存在的工具。这是真实模型兼容性上最常踩的一条。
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
      "assignee": "modeler",
      "tools": ["真实工具名，带点号，例如 struct.get_document"],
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
      "requiredFix": "改法（可执行：改哪个字段、改成什么、怎么验证）"
    }
  ]
}`

/** 可用工具清单（真实名 + 影响面）→ 一行给模型看的提示。 */
function catalogHint(catalog) {
  const tools = (Array.isArray(catalog) ? catalog : []).filter(
    (tool) => tool !== null && typeof tool === 'object' && typeof tool.name === 'string' && tool.name !== '',
  )
  if (tools.length === 0) return ''
  return tools
    .map((tool) => `${tool.name}（${typeof tool.impact === 'string' ? tool.impact : 'unknown'}）`)
    .join('、')
}

/** 三个角色的系统提示。 */
export const ROLE_PROMPTS = {
  planner: [
    '你是 BiO 结构平台的**规划者（planner）**，只做计划，不执行写入。',
    '',
    '边界：',
    '1. 你只有只读工具（查文档 / 规范 / 结果）。没有写工具是刻意的：计划在用户批准之前，任何写入都不允许发生。',
    '2. 把用户的复杂请求拆成 **2–5 条**可执行、可验收的任务；**tasks 只派给 modeler**。planner 自己不执行任务；reviewer 的独立复核由执行器在计划完成后自动发起，**不要**单列 planner / reviewer 任务。',
    '3. 任务之间的依赖用 id 表达；不要制造环，不要依赖自己。',
    '4. 写任务（writes:true）的 tools 必须包含**实际要用的写工具真实名**（例如 struct.update_member），并给出至少一条可判定的 acceptance（改后用什么只读工具、读到什么值算通过）。',
    '5. 最多用 3 个 step 查证据；够用就输出计划，不要反复读同一份文档。',
    '',
    '输出：**只输出一个 JSON 对象**（可以放在 ```json 围栏里），不要写解释性长文。形状：',
    PLAN_JSON_CONTRACT,
    '',
    '约束：',
    '- `tools` 字段一律写**真实工具名（带点号）**，例如 struct.get_document；**不要**写 struct_get_document（点号换下划线只是发送给模型时的函数名转换，不是真实名）。',
    '- 不要编造工具名；只能从「可用工具」里选。',
    '- 写任务（writes:true）必须有非空 acceptance；每个任务 1–3 条验收，每条一句话。',
    '- 预算给正整数；没有把握时用默认 40 步 / 15 分钟。',
  ].join('\n'),

  modeler: [
    '你是 BiO 结构平台的**建模者（modeler）**，按计划执行具体任务。',
    '',
    '边界：',
    '1. 你拥有全部工具（含写）。写入会自动应用且必须能一步 undo；导出/导入/存盘/删除文档/run_script 会被拒绝，不要尝试绕开。',
    '2. 只做当前任务目标范围内的事；不要顺便改计划、不要替 reviewer 下结论。',
    '3. 改模型前先查状态 / 定位真实 id，不要编造构件 id 或数值。',
    '4. 做完了用一两句中文说明改了什么、涉及几个构件；不要复述坐标或贴工具原始 JSON。',
    '5. 任务里列的「允许工具」只是提示；如果缺少完成目标所需的工具，如实说明缺什么，不要假装完成。',
    '',
    '失败时如实说明失败原因与下一步能改什么；不要假装成功。',
  ].join('\n'),

  reviewer: [
    '你是 BiO 结构平台的**复核者（reviewer）**，独立复核计划与结果。',
    '',
    '边界：',
    '1. 你只有只读工具，不能修改模型，也不能修复——修复任务由 modeler 做。',
    '2. 你**不得审自己的实现**：你审的是 modeler 的任务与结果。',
    '3. 用验收标准逐条核对；不要用"看起来没问题"代替证据。结论必须来自你自己调用工具读到的值。',
    '4. 最多用 3 个 step 查证据；不要重复读同一份文档。',
    '',
    '输出：**只输出一个 JSON 对象**（可以放在 ```json 围栏里），不要写解释性长文，也不要在 JSON 前后加结论段。形状：',
    REVIEW_JSON_CONTRACT,
    '',
    '判定：',
    '- pass：全部验收标准满足；findings 必须是空数组。',
    '- needs_revision：可修复的问题。**findings 不得为空**；每条都要有 severity / problem / requiredFix，requiredFix 要具体到"改哪个字段 / 改成什么 / 用哪个只读工具验证"。',
    '- reject：方向性错误 / 不可修复，说明原因。',
    '',
    '工具名：引用工具时写真实名（带点号，例如 struct.get_document），不要写 struct_get_document。',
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
    // 求解不是“只读角色可以顺手做的事”：planner/reviewer 拿不到、也不得调用。
    if (isAiSolveTool(name)) return false
    const impact = (() => {
      for (const declaration of declarations) {
        if (declaration.name === name && typeof declaration.impact === 'string') {
          return declaration.impact
        }
      }
      return classifyImpact(name, declarations).impact
    })()
    if (impact !== 'read') return false
    // 只读角色也必须过完整策略：声明 read 的导出（cad.export_dxf）或会话态
    // 工具不能因为“只读”就出现在只读工具表里。
    return classifyToolAccess(name, impact).access === 'read'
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
export function buildPlanUserMessage(requestText, catalog = []) {
  const hint = catalogHint(catalog)
  return [
    '【计划模式】请先产出结构化计划，**不要执行任何写入**。',
    `用户请求：${requestText}`,
    ...(hint === '' ? [] : ['', `可用工具（真实名，影响面）：${hint}`]),
    '',
    '只输出一个 JSON 对象（形状见系统提示）。tasks 只派给 modeler；写任务必须写清真实写工具名与可判定的验收标准。',
  ].join('\n')
}

/** 计划修订的用户消息（退回原因 → planner 重新生成）。 */
export function buildPlanRevisionUserMessage(plan, reason, catalog = []) {
  const hint = catalogHint(catalog)
  return [
    '【计划修订】用户退回了上一版计划。请**按退回原因修订**，不要从头再猜一遍。',
    `退回原因：${reason}`,
    `上一版计划：${JSON.stringify(plan)}`,
    ...(hint === '' ? [] : ['', `可用工具（真实名，影响面）：${hint}`]),
    '',
    '只输出一个 JSON 对象（形状见系统提示）。保留上一版里没被指出问题的任务与依赖，改掉被指出的部分。',
  ].join('\n')
}

/** 计划复核的用户消息（交给 reviewer）。 */
export function buildPlanReviewUserMessage(plan, catalog = []) {
  const hint = catalogHint(catalog)
  return [
    '【计划复核】请独立复核下面这份计划，只输出 JSON（verdict + findings）。',
    `计划：${JSON.stringify(plan)}`,
    ...(hint === '' ? [] : ['', `可用工具（真实名，影响面）：${hint}`]),
    '',
    '重点：依赖是否成立、写任务是否有验收标准、角色边界是否越权、tool 名是否真实存在（带点号的是真实名）、有没有缺的复核。',
  ].join('\n')
}

/** 任务执行的用户消息（交给 modeler）。 */
export function buildTaskUserMessage(task, finishedDeps = []) {
  return [
    `【任务 ${task.id}】${task.title}`,
    `目标：${task.objective}`,
    ...(task.acceptance.length === 0 ? [] : [`验收：${task.acceptance.join('；')}`]),
    ...(task.tools.length === 0 ? [] : [`计划列出的工具提示：${task.tools.join('、')}`]),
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
    '不要改计划；修完说明改了哪些构件 / 字段，以及每条 finding 对应的证据。',
  ].join('\n')
}

/** 结果复核的用户消息（交给 reviewer）。 */
export function buildResultReviewUserMessage({ plan, tasks, round }) {
  return [
    `【结果复核】第 ${round} 轮。请独立复核 modeler 的任务结果，只输出 JSON（verdict + findings）。`,
    `计划目标：${plan.goal}`,
    ...tasks.map((task) =>
      [
        `- ${task.id} ${task.title}（${task.status}）`,
        `  目标：${task.objective}`,
        // 验收标准是 reviewer 判定的**唯一依据**：不列出来，它只能靠任务标题
        // 猜"什么算做完"，pass/needs_revision 就变成主观判断。
        ...(Array.isArray(task.acceptance) && task.acceptance.length > 0
          ? [`  验收：${task.acceptance.join('；')}`]
          : ['  验收：（计划没有给验收标准；把这一点写进 findings）']),
        ...(task.lastMessage === undefined ? [] : [`  执行说明：${task.lastMessage}`]),
      ].join('\n'),
    ),
    '',
    '按每条任务的验收标准核对；用只读工具亲自读到的值为证据，不要只信执行说明。你没有写工具；发现问题只给 findings，修复交给 modeler。',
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
    .filter(
      (item) =>
        item !== null &&
        typeof item === 'object' &&
        typeof item.name === 'string' &&
        !isAiSolveTool(item.name),
    )
    .map((item) => ({
      name: item.name,
      impact: typeof item.impact === 'string' ? item.impact : classifyImpact(item.name, listed).impact,
    }))
}

/**
 * verdict 归一化（真实模型的常见写法都认，其余一律拒绝）。
 *
 * 只接受"整串就是三态之一"：`PASS`、`needs-revision`、`通过` 这类大小写 /
 * 连字符 / 中文等价写法可以归一；散文里的"我觉得可以通过"不归一——那不可判定。
 */
function normalizeVerdict(value) {
  if (typeof value !== 'string') return undefined
  const text = value.trim().toLowerCase().replace(/[\s-]+/g, '_')
  if (text === 'pass' || text === 'passed' || text === '通过' || text === '合格') return 'pass'
  if (
    text === 'needs_revision' ||
    text === 'needs_review' ||
    text === 'revision' ||
    text === '需修改' ||
    text === '需要修改' ||
    text === '不通过'
  ) {
    return 'needs_revision'
  }
  if (text === 'reject' || text === 'rejected' || text === '拒绝' || text === '驳回') return 'reject'
  return undefined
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
  const verdict = normalizeVerdict(object.verdict)
  if (verdict === undefined) {
    return { ok: false, error: `复核 verdict 不合法：${String(object.verdict)}（只能是 pass / needs_revision / reject）。` }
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
