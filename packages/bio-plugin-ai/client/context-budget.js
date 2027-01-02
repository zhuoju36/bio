/**
 * 模型上下文的**预算与裁剪**：对齐 DeepSeek Harness（DSH）的上下文管理。
 *
 * 三条与 DSH 同口径的决定：
 *
 * 1. **工具结果进历史前先截断。** DSH 的 `compaction-tool-result-pruner` 用
 *    “头部 + 中间裁剪标记 + 尾部”替换超预算的工具输出（缺省 8192 字符，
 *    头 4096 / 尾 1024，按 Unicode code point 切）。这里用同一组预算，但
 *    因为 BiO 的工具消息是 **JSON 契约**（`{ok,result}`），直接把 JSON 从中间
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

import { normalizeImageAttachments } from './images.js'
import { t } from './i18n.js'

/** DSH `compaction-tool-result-pruner` 的缺省预算（字符 = Unicode code point）。 */
export const TOOL_RESULT_BUDGET = Object.freeze({
  thresholdChars: 8192,
  headChars: 4096,
  tailChars: 1024,
})

/** 估算 token 的换算比例：4 字符 ≈ 1 token（粗估，不是 tokenizer）。 */
export const CHARS_PER_TOKEN = 4

/** 历史预算：约 6k token（按 4 字符/token 粗估），保留最近至少 2 轮。 */
export const HISTORY_BUDGET = Object.freeze({
  maxChars: 24000,
  minRecentTurns: 2,
})

/**
 * 一张图片在字符预算里的保守当量（约 1024 tokens × 4 字符/token）。
 *
 * 真实图片 token 随分辨率/供应商变化（DeepSeek Flash 的图片会按视觉 token
 * 计费）；这里只用于**裁剪与占用估算**，后续用服务商返回的 prompt_tokens
 * 校准。每轮工具调用都会重发历史图片，因此成本不能按 0 计。
 */
export const IMAGE_CHAR_COST = 1024 * CHARS_PER_TOKEN

/**
 * 按设置页的模型最大上下文（tokens）生成历史预算。
 *
 * 设置页的 `contextWindow` 是模型输入 + 输出合计上限；这里按同一换算
 * （4 字符 ≈ 1 token）得到字符预算。显式设置时不再套用 24k 字符的旧默认，
 * 否则输入框下方的占用上限会与设置页显示不一致。服务商返回实测 prompt_tokens
 * 后，`budgetWithMeasuredUsage` 仍会按真实密度把字符预算收紧。
 *
 * @param {number} contextWindow 模型最大上下文（tokens）；非正数返回默认预算。
 * @returns {{maxChars:number,minRecentTurns:number,maxPromptTokens:number|undefined}}
 */
export function budgetForContextWindow(contextWindow) {
  if (!Number.isInteger(contextWindow) || contextWindow <= 0) {
    return { ...HISTORY_BUDGET, maxPromptTokens: undefined }
  }
  return {
    maxChars: contextWindow * CHARS_PER_TOKEN,
    minRecentTurns: HISTORY_BUDGET.minRecentTurns,
    maxPromptTokens: contextWindow,
  }
}

/**
 * 上下文占用显示的变色阈值（P311）。
 *
 * 达到 80% 用琥珀色提示“接近预算”，达到/超过 100% 用错误色提示“已超预算”。
 * 口径与当前裁剪预算一致：分母是活动预算的 maxChars（字符；默认 `HISTORY_BUDGET.maxChars`），
 * 分子是“system 提示 + 历史”的字符数（历史是否已按 P273 裁剪由调用方决定）。
 */
export const CONTEXT_USAGE_WARN_PERCENT = 80
export const CONTEXT_USAGE_DANGER_PERCENT = 100

/** 上游实测 prompt_tokens 的默认软上限（超出时自动按真实密度收紧字符预算）。 */
export const DEFAULT_PROMPT_TOKEN_LIMIT = 12000

/** 工具结果被裁剪时写进内容的标记（模型可读、可搜索）。 */
export const TOOL_PRUNE_MARKER = '\n\n[... 工具结果中间已裁剪 ...]\n\n'

/** 历史被裁剪时写进系统提示的标题。 */
export const HISTORY_NOTE_TITLE = '【历史压缩】'

/**
 * 是否存在代理对（surrogate pair）。
 *
 * P323：旧实现用 `Array.from(text)` 数中文/emoji 的 code point，对大工具
 * 文本（一次 `list_objects` 可能就是几十万字符）会分配一个等长数组，且
 * `truncateText → codePointLength + headOf + tailOf` 一次裁剪要分配 3 次。
 * 绝大多数文本没有代理对，可以直接用 `text.length`；只有真有代理对时才
 * 线性扫描，且不再建中间数组。
 */
const SURROGATE_PATTERN = /[\uD800-\uDFFF]/

/**
 * 按 Unicode code point 数长度，避免把 emoji / 代理对切成半个。
 *
 * @param {unknown} text
 * @returns {number}
 */
export function codePointLength(text) {
  if (typeof text !== 'string' || text === '') return 0
  if (!SURROGATE_PATTERN.test(text)) return text.length
  let count = 0
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) index += 1
    }
    count += 1
  }
  return count
}

/** 按 code point 取头部（无代理对时直接 slice，不再 Array.from）。 */
function headOf(text, count) {
  if (count <= 0 || text === '') return ''
  if (!SURROGATE_PATTERN.test(text)) return text.slice(0, count)
  if (count >= codePointLength(text)) return text
  let index = 0
  let seen = 0
  while (index < text.length && seen < count) {
    const code = text.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) index += 1
    }
    index += 1
    seen += 1
  }
  return text.slice(0, index)
}

/** 按 code point 取尾部（从后往前扫，避免整段 Array.from）。 */
function tailOf(text, count) {
  if (count <= 0 || text === '') return ''
  if (!SURROGATE_PATTERN.test(text)) {
    return text.slice(Math.max(0, text.length - count))
  }
  if (count >= codePointLength(text)) return text
  let index = text.length
  let seen = 0
  while (index > 0 && seen < count) {
    index -= 1
    const code = text.charCodeAt(index)
    if (code >= 0xdc00 && code <= 0xdfff && index > 0) {
      const previous = text.charCodeAt(index - 1)
      if (previous >= 0xd800 && previous <= 0xdbff) index -= 1
    }
    seen += 1
  }
  return text.slice(index)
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
  total += normalizeImageAttachments(message.attachments).length * IMAGE_CHAR_COST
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
 * 字符数 → 估算 token（4 字符 ≈ 1 token 的**粗估**，不是 tokenizer）。
 *
 * 中文实际大约 1–1.5 字符/token、英文约 4 字符/token，所以这个数字只能用于
 * “量级”；界面与命令输出都明确标成“估算”。
 */
export function estimateTokens(chars) {
  if (typeof chars !== 'number' || !Number.isFinite(chars) || chars <= 0) return 0
  return Math.round(chars / CHARS_PER_TOKEN)
}

/** 千字符显示（`12345 → 12.3k`，`24000 → 24k`，不到 1k 原样）。 */
function formatCharCount(chars) {
  if (typeof chars !== 'number' || !Number.isFinite(chars) || chars <= 0) return '0'
  if (chars < 1000) return String(Math.round(chars))
  const k = Math.round((chars / 1000) * 10) / 10
  return Number.isInteger(k) ? `${k}k` : `${k.toFixed(1)}k`
}

/**
 * 归一化模型返回的真实 token 与 KV-Cache 用量。
 *
 * @param {unknown} raw
 * @returns {{promptTokens:number,completionTokens:number,cacheHitTokens?:number,cacheMissTokens?:number}|undefined}
 */
export function normalizeUsageSnapshot(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const nonNegInt = (value) =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined
  const promptTokens = nonNegInt(raw.promptTokens ?? raw.prompt_tokens)
  const completionTokens = nonNegInt(raw.completionTokens ?? raw.completion_tokens)
  if (promptTokens === undefined && completionTokens === undefined) return undefined
  const cacheHitTokens = nonNegInt(
    raw.cacheHitTokens ?? raw.prompt_cache_hit_tokens ?? raw.prompt_tokens_details?.cached_tokens,
  )
  const cacheMissTokens = nonNegInt(raw.cacheMissTokens ?? raw.prompt_cache_miss_tokens)
  return {
    promptTokens: promptTokens ?? 0,
    completionTokens: completionTokens ?? 0,
    ...(cacheHitTokens === undefined ? {} : { cacheHitTokens }),
    ...(cacheMissTokens === undefined ? {} : { cacheMissTokens }),
  }
}

/**
 * 判断异常是否属于“上下文超限 / 请求过长”（DSH overflow recovery 判据）。
 *
 * @param {unknown} error
 * @returns {boolean}
 */
export function isContextOverflowError(error) {
  const text =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : String(error ?? '')
  return /context[_\s-]?length[_\s-]?exceeded|maximum context length|exceeds? (?:the )?(?:model|maximum) (?:context|token)|too many tokens|reduce the length of the messages|prompt is too long|request too large|\b413\b/i.test(
    text,
  )
}

/**
 * 上下文占用（P311）：system 提示 + 历史的字符数，对当前上下文预算（默认 24k 字符，
 * 设置页显式 contextWindow 时按 token × 4 换算）取占比，
 * 若有上游实测 token / KV-Cache 命中数则一并附带。
 */
export function contextUsageOf(usage = {}) {
  const source = usage !== null && typeof usage === 'object' ? usage : {}
  const nonNegative = (value) =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
  const systemChars = nonNegative(source.systemChars)
  const historyChars = nonNegative(source.historyChars)
  const budgetChars =
    Number.isInteger(source.budgetChars) && source.budgetChars > 0
      ? source.budgetChars
      : HISTORY_BUDGET.maxChars
  const available = source.available !== false
  const chars = systemChars + historyChars
  // 超过 100% 时仍显示真实百分比（例如 133%），不截到 100 假装刚好用完。
  const percent = Math.round((chars / budgetChars) * 100)
  const level =
    percent >= CONTEXT_USAGE_DANGER_PERCENT
      ? 'danger'
      : percent >= CONTEXT_USAGE_WARN_PERCENT
        ? 'warn'
        : 'ok'
  const measured = normalizeUsageSnapshot(source.measured)
  const tokenLimit =
    Number.isInteger(source.maxPromptTokens) && source.maxPromptTokens > 0
      ? source.maxPromptTokens
      : DEFAULT_PROMPT_TOKEN_LIMIT
  const cacheHitPercent =
    measured !== undefined &&
    measured.cacheHitTokens !== undefined &&
    measured.promptTokens > 0
      ? Math.min(100, Math.round((measured.cacheHitTokens / measured.promptTokens) * 100))
      : undefined
  const recommendCompact =
    percent >= CONTEXT_USAGE_WARN_PERCENT ||
    (measured !== undefined && measured.promptTokens >= tokenLimit)
  return {
    available,
    chars,
    systemChars,
    historyChars,
    budgetChars,
    ...(Number.isInteger(source.maxPromptTokens) && source.maxPromptTokens > 0
      ? { budgetTokens: source.maxPromptTokens }
      : {}),
    percent,
    level,
    recommendCompact,
    tokens: estimateTokens(chars),
    ...(measured !== undefined && measured.promptTokens > 0
      ? { measuredPromptTokens: measured.promptTokens }
      : {}),
    ...(measured !== undefined && measured.completionTokens > 0
      ? { measuredCompletionTokens: measured.completionTokens }
      : {}),
    ...(measured?.cacheHitTokens !== undefined ? { cacheHitTokens: measured.cacheHitTokens } : {}),
    ...(measured?.cacheMissTokens !== undefined ? { cacheMissTokens: measured.cacheMissTokens } : {}),
    ...(cacheHitPercent !== undefined ? { cacheHitPercent } : {}),
  }
}

/**
 * 基于上游实测 `promptTokens` 自适应收紧历史字符预算：
 * 中文/高密度 JSON 时实际 tokenizer 往往远超 `4 字符 ≈ 1 token`，
 * 当 `measured.promptTokens > tokenLimit` 时按实际比例缩窄 `maxChars`，避免撞上硬超限。
 *
 * @param {{maxChars?:number,minRecentTurns?:number,maxPromptTokens?:number}} [baseBudget]
 * @param {unknown} [measuredUsage]
 * @param {number} [lastSentChars]
 */
export function budgetWithMeasuredUsage(baseBudget = HISTORY_BUDGET, measuredUsage, lastSentChars = 0) {
  const source = baseBudget !== null && typeof baseBudget === 'object' ? baseBudget : HISTORY_BUDGET
  const baseMax =
    Number.isInteger(source.maxChars) && source.maxChars > 0 ? source.maxChars : HISTORY_BUDGET.maxChars
  const minRecentTurns =
    Number.isInteger(source.minRecentTurns) && source.minRecentTurns > 0
      ? source.minRecentTurns
      : HISTORY_BUDGET.minRecentTurns
  const measured = normalizeUsageSnapshot(measuredUsage)
  const tokenLimit =
    Number.isInteger(source.maxPromptTokens) && source.maxPromptTokens > 0
      ? source.maxPromptTokens
      : DEFAULT_PROMPT_TOKEN_LIMIT
  if (
    measured === undefined ||
    measured.promptTokens <= tokenLimit ||
    typeof lastSentChars !== 'number' ||
    !Number.isFinite(lastSentChars) ||
    lastSentChars <= 0
  ) {
    return source
  }
  const scaled = Math.max(2000, Math.min(baseMax, Math.floor(lastSentChars * (tokenLimit / measured.promptTokens))))
  if (scaled >= baseMax) return source
  return { maxChars: scaled, minRecentTurns, maxPromptTokens: tokenLimit }
}

/**
 * 上下文占用 → 输入框下方右端的一行文本（`12.3k / 24k · 51%`）。
 *
 * 不可用（没有运行时 / 估算失败）时返回 `—`，不显示 0/0 假装有数据。
 */
export function formatContextUsage(usage) {
  if (usage === null || typeof usage !== 'object' || usage.available !== true) return '—'
  if (Number.isInteger(usage.budgetTokens) && usage.budgetTokens > 0) {
    return `${formatExactCount(usage.tokens)} / ${formatExactCount(usage.budgetTokens)} tokens · ${usage.percent}%`
  }
  return `${formatCharCount(usage.chars)} / ${formatCharCount(usage.budgetChars)} · ${usage.percent}%`
}

/** 精确数字（带千分位）：设置的是 1,048,576，输入框下方就显示同一个数。 */
function formatExactCount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '0'
  const rounded = Math.round(value)
  return String(rounded).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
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
        const text = typeof message.content === 'string' ? message.content : ''
        // 图片-only 轮次也要有主题，否则被省略时摘要会出现空主题。
        current.lead =
          text.trim() === '' && normalizeImageAttachments(message.attachments).length > 0
            ? '[图片]'
            : text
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
  if (!SURROGATE_PATTERN.test(text) && text.length <= limit) return text
  return codePointLength(text) <= limit ? text : `${headOf(text, limit)}…`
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

const ENTITY_HINT_KEYS = [
  'sectionId',
  'materialId',
  'patternId',
  'caseName',
  'combinationName',
  'memberId',
  'objectId',
  'id',
  'name',
]

function sanitizeHintToken(value) {
  if (typeof value !== 'string') return ''
  return value
    .replace(/[\x00-\x1f\x7f<>\x60]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 48)
}

function collectEntityRefsFromObject(node, seen, depth = 0) {
  if (node === null || typeof node !== 'object' || depth > 3 || seen.size >= 16) return
  if (Array.isArray(node)) {
    for (const item of node.slice(0, 8)) {
      collectEntityRefsFromObject(item, seen, depth + 1)
    }
    return
  }
  for (const key of ENTITY_HINT_KEYS) {
    const clean = sanitizeHintToken(node[key])
    if (clean !== '') seen.add(clean)
  }
  for (const [key, value] of Object.entries(node)) {
    if (seen.size >= 16) break
    if (typeof value === 'object' && value !== null && key !== 'truncated') {
      collectEntityRefsFromObject(value, seen, depth + 1)
    }
  }
}

/**
 * 从被省略轮次的成功工具结果中提取工程实体标识符（截面/材料/工况/构件 id 等），
 * 防止长期建模压缩后模型遗忘此前已建立的名称与 ID。
 *
 * @param {readonly {messages: readonly object[]}[]} dropped
 * @param {{maxItems?:number,maxChars?:number}} [options]
 * @returns {string[]}
 */
export function extractEntityHints(dropped, options = {}) {
  const maxItems = Number.isInteger(options?.maxItems) && options.maxItems > 0 ? options.maxItems : 8
  const maxChars = Number.isInteger(options?.maxChars) && options.maxChars > 0 ? options.maxChars : 200
  const seen = new Set()
  for (const turn of Array.isArray(dropped) ? dropped : []) {
    for (const message of Array.isArray(turn?.messages) ? turn.messages : []) {
      if (message?.role !== 'tool' || typeof message.content !== 'string') continue
      try {
        const parsed = JSON.parse(message.content)
        if (parsed?.ok !== true || parsed?.result === undefined) continue
        collectEntityRefsFromObject(parsed.result, seen)
      } catch {
        // 截断或非 JSON 载荷静默跳过
      }
      if (seen.size >= maxItems) break
    }
    if (seen.size >= maxItems) break
  }
  const result = []
  let usedChars = 0
  for (const item of seen) {
    if (result.length >= maxItems) break
    if (usedChars + item.length > maxChars && result.length > 0) break
    result.push(item)
    usedChars += item.length + 1
  }
  return result
}

/** 被省略轮次 → 一行确定性摘要（保留最近 4 轮主题及关键工程实体引用）。 */
function formatHistorySummary(dropped, droppedChars, keptTurns) {
  const leads = dropped
    .map((turn) => leadOf(turn))
    .filter((text) => text !== '')
    .slice(0, 4)
  const entities = extractEntityHints(dropped)
  const head =
    `${HISTORY_NOTE_TITLE}较早的 ${dropped.length} 轮对话已按上下文预算省略` +
    `（约 ${droppedChars} 字符），最近 ${keptTurns} 轮逐字保留。`
  const entityClause = entities.length === 0 ? '' : `涉及对象：${entities.join('、')}。`
  if (leads.length === 0 && entityClause === '') return head
  const topicClause = leads.length === 0 ? '' : `被省略轮次的用户主题：${leads.join('；')}。`
  return `${head}${topicClause}${entityClause}需要旧细节时重新向用户确认或重新查询，不要凭记忆编造。`
}

/**
 * 轮次消息 → 可跨轮保存的模型历史：去掉 system，保留 user / assistant / tool，
 * 工具消息再过一次预算（旧数据 / 恢复数据可能带大载荷）。
 *
 * @param {readonly object[]} messages agent 一轮结束时的完整消息
 * @param {{toolBudget?:object,historyBudget?:object}} [options]
 * @returns {{messages:object[], droppedTurns:number, droppedChars:number, keptTurns:number, summary:string, droppedMessages:number, toolResultsTruncated:number}}
 */
export function modelHistoryOf(messages, options = {}) {
  const toolBudget = options?.toolBudget ?? TOOL_RESULT_BUDGET
  const historyBudget = options?.historyBudget ?? HISTORY_BUDGET
  const source = Array.isArray(messages) ? messages : []
  const out = []
  /**
   * `out` 的每一项来自原始消息的第几条。P323：`/compact` 需要把**被省略的
   * 原始消息**交给摘要模型；数组长度差会把“被过滤的畸形消息”算进去、把前缀
   * 切错。这里记录来源下标，裁剪后按第一个保留项反查即可精确切分。
   */
  const sourceIndexes = []
  /**
   * 被裁剪的工具消息对象。裁剪发生在按轮省略**之前**，但 `/compact` 的输出
   * 只应统计“保留下来的轮里”的条数——被整轮丢掉的工具结果不算数。
   */
  const truncatedToolMessages = new WeakSet()
  for (let sourceIndex = 0; sourceIndex < source.length; sourceIndex += 1) {
    const message = source[sourceIndex]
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
      sourceIndexes.push(sourceIndex)
      continue
    }
    if (message.role === 'tool') {
      const bounded = boundExistingToolContent(message.content, toolBudget)
      const record = {
        role: 'tool',
        tool_call_id: typeof message.tool_call_id === 'string' ? message.tool_call_id : '',
        content: bounded,
      }
      if (bounded !== message.content) truncatedToolMessages.add(record)
      out.push(record)
      sourceIndexes.push(sourceIndex)
      continue
    }
    const attachments = normalizeImageAttachments(message.attachments)
    out.push({
      role: 'user',
      content: typeof message.content === 'string' ? message.content : '',
      ...(attachments.length === 0 ? {} : { attachments }),
    })
    sourceIndexes.push(sourceIndex)
  }
  const trimmed = trimHistory(out, historyBudget)
  let toolResultsTruncated = 0
  for (const message of trimmed.messages) {
    if (truncatedToolMessages.has(message)) toolResultsTruncated += 1
  }
  // 精确的“被省略原始消息数”（不是数组长度差）：
  //  - 什么都没保留：输入里的全部消息都被省略；
  //  - 第一个保留项来自原始第 N 条：它之前的 N 条（含被过滤的畸形消息）全丢。
  let droppedMessages = 0
  if (trimmed.messages.length === 0) {
    droppedMessages = source.length
  } else {
    const firstKeptIndex = out.indexOf(trimmed.messages[0])
    const originalIndex = firstKeptIndex >= 0 ? sourceIndexes[firstKeptIndex] : 0
    droppedMessages = Number.isInteger(originalIndex) ? originalIndex : 0
  }
  return {
    messages: trimmed.messages,
    droppedTurns: trimmed.droppedTurns,
    droppedChars: trimmed.droppedChars,
    keptTurns: trimmed.keptTurns,
    summary: trimmed.summary,
    droppedMessages,
    toolResultsTruncated,
  }
}

/**
 * 用户主动压缩（P311 `/compact`）：把 P273 的“工具结果按预算裁 + 历史按轮省略”
 * 一次性作用到当前历史。
 *
 * 纯函数：不修改入参、不写任何状态。调用方只有拿到 `status === 'compacted'`
 * 才把 `messages` 写回运行时——失败 / 无需压缩的路径零写入。
 *
 * @param {readonly object[]} messages 当前模型历史（不含 system）
 * @param {{toolBudget?:object,historyBudget?:object}} [options]
 * @returns {{status:'empty'|'noop'|'compacted'|'failed', message?:string, beforeChars:number, ...}}
 */
export function compactHistory(messages, options = {}) {
  if (!Array.isArray(messages)) {
    return { status: 'failed', message: t('ai.context-budget.not-array'), beforeChars: 0 }
  }
  if (messages.length === 0) return { status: 'empty', beforeChars: 0 }
  const beforeChars = messagesChars(messages)
  let compacted
  let failure = ''
  try {
    compacted = modelHistoryOf(messages, {
      toolBudget: options?.toolBudget ?? TOOL_RESULT_BUDGET,
      historyBudget: options?.historyBudget ?? HISTORY_BUDGET,
    })
  } catch (error) {
    compacted = null
    failure = error instanceof Error ? error.message : String(error)
  }
  if (compacted === null) {
    return { status: 'failed', message: failure, beforeChars }
  }
  const afterChars = messagesChars(compacted.messages)
  const base = {
    beforeChars,
    afterChars,
    budgetChars:
      Number.isInteger(options?.historyBudget?.maxChars) && options.historyBudget.maxChars > 0
        ? options.historyBudget.maxChars
        : HISTORY_BUDGET.maxChars,
    beforeTokens: estimateTokens(beforeChars),
    afterTokens: estimateTokens(afterChars),
    beforeMessages: messages.length,
    afterMessages: compacted.messages.length,
    keptTurns: compacted.keptTurns,
    droppedTurns: compacted.droppedTurns,
    // 精确的原始消息条数（含被过滤的畸形消息），不是 messages.length 差。
    droppedMessages: compacted.droppedMessages,
    toolResultsTruncated: compacted.toolResultsTruncated,
    summary: compacted.summary,
  }
  if (
    compacted.droppedTurns === 0 &&
    compacted.toolResultsTruncated === 0 &&
    afterChars === beforeChars
  ) {
    return { status: 'noop', ...base }
  }
  return { status: 'compacted', ...base, messages: compacted.messages }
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
