/**
 * 模型上下文的**预算与裁剪**：对齐 DeepSeek Harness（DSH）的上下文管理。
 *
 * 三条与 DSH 同口径的决定：
 *
 * 1. **工具结果进历史前先截断。** DSH 的 `compaction-tool-result-pruner` 用
 *    “头部 + 中间裁剪标记 + 尾部”替换超预算的工具输出（缺省 8192 字符，
 *    头 4096 / 尾 1024，按 Unicode code point 切）。这里用同一组预算，但
 *    因为 bio 的工具消息是 **JSON 契约**（`{ok,result}`），直接把 JSON 从中间
 *    切成两半会让模型收到语法坏掉的载荷；所以超预算时返回一个**仍然合法的
 *    JSON**：`{ok, truncated, originalChars, head, tail, note}`。模型照样能读，
 *    也知道自己看到的是被裁过的片段。
 * 2. **历史按“轮”裁剪，不按消息条数。** 一轮 = 一条 user 消息到下一个 user
 *    消息之前。裁剪必须以整轮为单位，否则会把 assistant 的 `tool_calls` 和
 *    它对应的 `tool` 消息拆开——供应商会直接 400。DSH 的 compaction 也是按
 *    连续的会话区间压缩，而不是随机丢消息。
 * 3. **被丢掉的轮次留一句摘要。** 摘要进入系统提示的“历史压缩”段，告诉模型
 *    “前面还有 N 轮被省略了”。DSH 用一次额外的模型调用生成摘要；这里用
 *    确定性的首句摘录（不额外烧额度、可复现），差异在交付文档里如实写明。
 *
 * 这一层是纯函数：不读时钟、不联网、不碰 DOM，因此可以在 Node 里把边界
 * （空历史、单条超长、tool_calls 配对）全部跑完。
 */

/** DSH `compaction-tool-result-pruner` 的缺省预算（字符 = Unicode code point）。 */
export const TOOL_RESULT_BUDGET = Object.freeze({
  thresholdChars: 8192,
  headChars: 4096,
  tailChars: 1024,
})

/** 历史预算：约 6k token（按 4 字符/token 粗估），保留最近至少 2 轮。 */
export const HISTORY_BUDGET = Object.freeze({
  maxChars: 24000,
  minRecentTurns: 2,
})

/** 工具结果被裁剪时写进内容的标记（模型可读、可搜索）。 */
export const TOOL_PRUNE_MARKER = '\n\n[... 工具结果中间已裁剪 ...]\n\n'

/** 历史被裁剪时写进系统提示的标题。 */
export const HISTORY_NOTE_TITLE = '【历史压缩】'

/**
 * 按 Unicode code point 数长度，避免把 emoji / 代理对切成半个。
 *
 * @param {unknown} text
 * @returns {number}
 */
export function codePointLength(text) {
  if (typeof text !== 'string' || text === '') return 0
  return Array.from(text).length
}

/** 按 code point 取头部。 */
function headOf(text, count) {
  if (count <= 0) return ''
  return Array.from(text).slice(0, count).join('')
}

/** 按 code point 取尾部。 */
function tailOf(text, count) {
  if (count <= 0) return ''
  const points = Array.from(text)
  return points.slice(Math.max(0, points.length - count)).join('')
}

/**
 * 中段截断：保留头 `headChars` + 标记 + 尾 `tailChars`。
 *
 * @param {string} text
 * @param {{thresholdChars?:number,headChars?:number,tailChars?:number}} [budget]
 * @returns {{text:string, truncated:boolean, originalChars:number}}
 */
export function truncateText(text, budget = TOOL_RESULT_BUDGET) {
  const raw = typeof text === 'string' ? text : String(text ?? '')
  const limits = resolveBudget(budget)
  const originalChars = codePointLength(raw)
  if (originalChars <= limits.thresholdChars) {
    return { text: raw, truncated: false, originalChars }
  }
  const trimmed = `${headOf(raw, limits.headChars)}${TOOL_PRUNE_MARKER}${tailOf(raw, limits.tailChars)}`
  return { text: trimmed, truncated: true, originalChars }
}

/** 预算归一并做最小合法性检查（坏配置退回缺省，而不是让整轮对话失败）。 */
function resolveBudget(budget) {
  const source = budget !== null && typeof budget === 'object' ? budget : {}
  const positive = (value, fallback) =>
    Number.isInteger(value) && value > 0 ? value : fallback
  return {
    thresholdChars: positive(source.thresholdChars, TOOL_RESULT_BUDGET.thresholdChars),
    headChars: Number.isInteger(source.headChars) && source.headChars >= 0
      ? source.headChars
      : TOOL_RESULT_BUDGET.headChars,
    tailChars: Number.isInteger(source.tailChars) && source.tailChars >= 0
      ? source.tailChars
      : TOOL_RESULT_BUDGET.tailChars,
  }
}

/**
 * 工具结果 → 回给模型的 JSON 字符串，**保证不超过预算**。
 *
 * 小结果原样返回（保持 `{ok,result}` 契约）；超预算时返回合法 JSON 包装：
 * 头/尾是被裁剪的原始序列化文本，模型能读到开头与结尾，中间由 note 说明。
 *
 * @param {unknown} payload 已经规范化的工具载荷（`{ok:true,result}` / `{ok:false,...}`）
 * @param {{thresholdChars?:number,headChars?:number,tailChars?:number}} [budget]
 * @returns {string}
 */
export function boundedToolPayload(payload, budget = TOOL_RESULT_BUDGET) {
  const limits = resolveBudget(budget)
  let raw
  try {
    raw = JSON.stringify(payload)
  } catch {
    raw = String(payload)
  }
  if (raw === undefined) raw = String(payload)
  const originalChars = codePointLength(raw)
  if (originalChars <= limits.thresholdChars) return raw

  const ok = payload !== null && typeof payload === 'object' && payload.ok === true
  // 包装后 JSON 的引号/换行会被转义，体积大约涨 10%–20%：从预算里预留，
  // 再按需缩小，直到序列化结果真的落在阈值内（而不是“理论上”）。
  let headChars = Math.max(128, Math.floor(limits.headChars * 0.8))
  let tailChars = Math.max(64, Math.floor(limits.tailChars * 0.8))
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const wrapped = {
      ok,
      truncated: true,
      originalChars,
      note: '工具结果超过上下文预算，中间部分已裁剪；不要根据被裁剪的片段猜 id 或数值。',
      head: headOf(raw, headChars),
      tail: tailOf(raw, tailChars),
    }
    let text
    try {
      text = JSON.stringify(wrapped)
    } catch {
      text = ''
    }
    if (codePointLength(text) <= limits.thresholdChars) return text
    headChars = Math.max(128, Math.floor(headChars * 0.7))
    tailChars = Math.max(64, Math.floor(tailChars * 0.7))
  }
  return JSON.stringify({
    ok,
    truncated: true,
    originalChars,
    note: '工具结果超过上下文预算，已整体省略；请改用更小的查询（加过滤/limit）再读一次。',
  })
}

/** 一条消息在预算里占多少字符（content + tool_calls 的序列化长度）。 */
function messageChars(message) {
  if (message === null || typeof message !== 'object') return 0
  let total = codePointLength(message.content)
  if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
    try {
      total += codePointLength(JSON.stringify(message.tool_calls))
    } catch {
      // 不可序列化的调用参数：按 0 计，不能因为计量失败丢消息
    }
  }
  return total
}

/** 一组消息的总字符数。 */
export function messagesChars(messages) {
  if (!Array.isArray(messages)) return 0
  let total = 0
  for (const message of messages) total += messageChars(message)
  return total
}

/**
 * 把消息序列切成“轮”：每条 user 消息开启新的一轮。
 *
 * 前导消息（理论上不该有，例如恢复数据里第一条是 assistant）归入第一轮，
 * 保证“轮”覆盖全部输入、不会丢消息。
 *
 * @param {readonly object[]} messages
 * @returns {{messages: object[], chars: number, lead: string}[]}
 */
function splitIntoTurns(messages) {
  const turns = []
  let current = null
  for (const message of Array.isArray(messages) ? messages : []) {
    if (message === null || typeof message !== 'object') continue
    if (message.role === 'user' || current === null) {
      current = { messages: [], chars: 0, lead: '' }
      turns.push(current)
      if (message.role === 'user') {
        current.lead = typeof message.content === 'string' ? message.content : ''
      }
    }
    current.messages.push(message)
    current.chars += messageChars(message)
  }
  return turns
}

/** 一轮里第一条 user 消息的短摘录（用于被省略历史的摘要）。 */
function leadOf(turn, limit = 60) {
  const text = typeof turn.lead === 'string' ? turn.lead.trim().replace(/\s+/g, ' ') : ''
  if (text === '') return ''
  const points = Array.from(text)
  return points.length <= limit ? text : `${points.slice(0, limit).join('')}…`
}

/**
 * 历史预算：从最旧的整轮开始丢，直到总字符数落进预算。
 *
 * 保留规则：
 *  - 永远保留最近 `minRecentTurns` 轮（即使它们本身超预算）；
 *  - 永远保留最近一轮（`minRecentTurns` 至少为 1）；
 *  - 被丢掉的轮次生成一句确定性摘要，交给系统提示的“历史压缩”段。
 *
 * @param {readonly object[]} messages 不含 system 的消息（user / assistant / tool）
 * @param {{maxChars?:number,minRecentTurns?:number}} [budget]
 * @returns {{messages:object[], droppedTurns:number, droppedChars:number, keptTurns:number, summary:string}}
 */
export function trimHistory(messages, budget = HISTORY_BUDGET) {
  const source = budget !== null && typeof budget === 'object' ? budget : {}
  const maxChars = Number.isInteger(source.maxChars) && source.maxChars > 0
    ? source.maxChars
    : HISTORY_BUDGET.maxChars
  const minRecentTurns = Number.isInteger(source.minRecentTurns) && source.minRecentTurns > 0
    ? source.minRecentTurns
    : HISTORY_BUDGET.minRecentTurns

  const turns = splitIntoTurns(messages)
  if (turns.length === 0) {
    return { messages: [], droppedTurns: 0, droppedChars: 0, keptTurns: 0, summary: '' }
  }

  const keep = Math.max(1, Math.min(minRecentTurns, turns.length))
  let start = turns.length - keep
  let total = 0
  for (let index = start; index < turns.length; index += 1) total += turns[index].chars
  while (start > 0 && total + turns[start - 1].chars <= maxChars) {
    start -= 1
    total += turns[start].chars
  }
  // 没有丢任何轮：预算本身够用，不做无意义改写。
  const kept = turns.slice(start)
  const dropped = turns.slice(0, start)
  const droppedChars = dropped.reduce((sum, turn) => sum + turn.chars, 0)
  const droppedTurns = dropped.length
  const summary =
    droppedTurns === 0
      ? ''
      : formatHistorySummary(dropped, droppedChars, kept.length)

  const out = []
  for (const turn of kept) {
    for (const message of turn.messages) out.push(message)
  }
  return {
    messages: out,
    droppedTurns,
    droppedChars,
    keptTurns: kept.length,
    summary,
  }
}

/** 被省略轮次 → 一行确定性摘要（最多列 4 轮的首句，不复制正文）。 */
function formatHistorySummary(dropped, droppedChars, keptTurns) {
  const leads = dropped
    .map((turn) => leadOf(turn))
    .filter((text) => text !== '')
    .slice(0, 4)
  const head =
    `${HISTORY_NOTE_TITLE}较早的 ${dropped.length} 轮对话已按上下文预算省略` +
    `（约 ${droppedChars} 字符），最近 ${keptTurns} 轮逐字保留。`
  if (leads.length === 0) return head
  return `${head}被省略轮次的用户主题：${leads.join('；')}。需要旧细节时重新向用户确认或重新查询，不要凭记忆编造。`
}

/**
 * 轮次消息 → 可跨轮保存的模型历史：去掉 system，保留 user / assistant / tool，
 * 工具消息再过一次预算（旧数据 / 恢复数据可能带大载荷）。
 *
 * @param {readonly object[]} messages agent 一轮结束时的完整消息
 * @param {{toolBudget?:object,historyBudget?:object}} [options]
 * @returns {{messages:object[], droppedTurns:number, summary:string}}
 */
export function modelHistoryOf(messages, options = {}) {
  const toolBudget = options?.toolBudget ?? TOOL_RESULT_BUDGET
  const historyBudget = options?.historyBudget ?? HISTORY_BUDGET
  const out = []
  for (const message of Array.isArray(messages) ? messages : []) {
    if (message === null || typeof message !== 'object') continue
    if (message.role !== 'user' && message.role !== 'assistant' && message.role !== 'tool') continue
    if (message.role === 'assistant') {
      const content = typeof message.content === 'string' ? message.content : null
      const calls = Array.isArray(message.tool_calls) ? message.tool_calls : []
      if ((content === null || content === '') && calls.length === 0) continue
      out.push({
        role: 'assistant',
        content,
        ...(calls.length === 0 ? {} : { tool_calls: calls }),
      })
      continue
    }
    if (message.role === 'tool') {
      out.push({
        role: 'tool',
        tool_call_id: typeof message.tool_call_id === 'string' ? message.tool_call_id : '',
        content: boundExistingToolContent(message.content, toolBudget),
      })
      continue
    }
    out.push({ role: 'user', content: typeof message.content === 'string' ? message.content : '' })
  }
  const trimmed = trimHistory(out, historyBudget)
  return { messages: trimmed.messages, droppedTurns: trimmed.droppedTurns, summary: trimmed.summary }
}

/**
 * 已有工具内容字符串的预算化：能解析成 JSON 就按 JSON 契约包装，
 * 否则退回纯文本中段截断。
 */
function boundExistingToolContent(content, budget) {
  if (typeof content !== 'string') return ''
  if (codePointLength(content) <= resolveBudget(budget).thresholdChars) return content
  try {
    return boundedToolPayload(JSON.parse(content), budget)
  } catch {
    return truncateText(content, budget).text
  }
}

/**
 * 历史摘要 → 拼进系统提示的文本（空摘要返回空串）。
 *
 * @param {string} summary trimHistory / modelHistoryOf 返回的 summary
 * @returns {string}
 */
export function historyNoteOf(summary) {
  return typeof summary === 'string' && summary.trim() !== '' ? summary.trim() : ''
}
