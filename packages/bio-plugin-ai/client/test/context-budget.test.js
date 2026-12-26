/**
 * 上下文预算：对齐 DSH 的“工具结果裁剪 + 历史按轮省略”。
 *
 * 钉住四件事：
 *  1. 工具结果是**合法 JSON**，不会从中间切成语法坏掉的文本；
 *  2. 超预算时头/尾保留、中间标记清楚，且总长不超过预算；
 *  3. 历史裁剪以整轮为单位，不拆 assistant `tool_calls` 与 `tool` 的配对；
 *  4. 被省略的轮次留下确定性摘要（不额外调模型）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  HISTORY_NOTE_TITLE,
  IMAGE_CHAR_COST,
  TOOL_PRUNE_MARKER,
  TOOL_RESULT_BUDGET,
  boundedToolPayload,
  budgetForContextWindow,
  budgetWithMeasuredUsage,
  codePointLength,
  compactHistory,
  contextUsageOf,
  extractEntityHints,
  formatContextUsage,
  isContextOverflowError,
  messagesChars,
  modelHistoryOf,
  normalizeUsageSnapshot,
  trimHistory,
  truncateText,
} from '../context-budget.js'

test('codePointLength / truncateText：按 code point 计数，不切半个 emoji', () => {
  assert.equal(codePointLength(''), 0)
  assert.equal(codePointLength('abc'), 3)
  assert.equal(codePointLength('🙂🙂'), 2, '代理对按 1 个 code point 计')

  const short = truncateText('短')
  assert.deepEqual(short, { text: '短', truncated: false, originalChars: 1 })

  const long = '🙂'.repeat(10)
  const cut = truncateText(long, { thresholdChars: 6, headChars: 2, tailChars: 2 })
  assert.equal(cut.truncated, true)
  assert.equal(cut.originalChars, 10)
  assert.ok(cut.text.startsWith('🙂🙂'))
  assert.ok(cut.text.endsWith('🙂🙂'))
  assert.ok(cut.text.includes(TOOL_PRUNE_MARKER))
})

test('boundedToolPayload：小结果原样；大结果截断后仍是合法 JSON 且不超预算', () => {
  const small = { ok: true, result: { id: 'pt-1' } }
  assert.equal(boundedToolPayload(small), JSON.stringify(small))

  const big = {
    ok: true,
    result: {
      objects: Array.from({ length: 500 }, (_, index) => ({
        id: `pt-${index}`,
        kind: 'point',
        point: [index, index, 0],
      })),
    },
  }
  const text = boundedToolPayload(big)
  assert.ok(codePointLength(text) <= TOOL_RESULT_BUDGET.thresholdChars)
  const payload = JSON.parse(text)
  assert.equal(payload.ok, true)
  assert.equal(payload.truncated, true)
  assert.equal(payload.originalChars, codePointLength(JSON.stringify(big)))
  assert.equal(typeof payload.head, 'string')
  assert.equal(typeof payload.tail, 'string')
  assert.match(payload.note, /裁剪/)
})

test('trimHistory：丢最旧的整轮、保留最近轮，摘要带主题', () => {
  const messages = []
  for (let index = 1; index <= 5; index += 1) {
    messages.push({ role: 'user', content: `第 ${index} 轮：创建点 ${'x'.repeat(100)}` })
    messages.push({
      role: 'assistant',
      content: null,
      tool_calls: [{ id: `c${index}`, type: 'function', function: { name: 'cad.create_point', arguments: '{}' } }],
    })
    messages.push({ role: 'tool', tool_call_id: `c${index}`, content: '{"ok":true,"result":{"id":"pt-1"}}' })
    messages.push({ role: 'assistant', content: `第 ${index} 轮完成` })
  }
  const trimmed = trimHistory(messages, { maxChars: 500, minRecentTurns: 2 })
  assert.ok(trimmed.droppedTurns > 0)
  assert.ok(trimmed.keptTurns >= 2)
  assert.ok(trimmed.messages.length < messages.length)
  assert.ok(trimmed.summary.startsWith(HISTORY_NOTE_TITLE))
  assert.match(trimmed.summary, /最近 \d+ 轮逐字保留/)

  // 保留段从 user 开始：不会出现“孤立的 tool 消息”。
  assert.equal(trimmed.messages[0].role, 'user')
  // 每个 assistant tool_calls 后面的 tool 消息仍在同一段里。
  for (let index = 0; index < trimmed.messages.length; index += 1) {
    const message = trimmed.messages[index]
    if (message.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue
    const paired = trimmed.messages[index + 1]
    assert.ok(paired, 'assistant tool_calls 后必须有配对 tool 消息')
    assert.equal(paired.role, 'tool')
  }
})

test('trimHistory：预算足够时不改写消息；空历史返回空摘要', () => {
  const messages = [
    { role: 'user', content: '你好' },
    { role: 'assistant', content: '你好，有什么可以帮你？' },
  ]
  const trimmed = trimHistory(messages, { maxChars: 1000, minRecentTurns: 2 })
  assert.deepEqual(trimmed.messages, messages)
  assert.equal(trimmed.droppedTurns, 0)
  assert.equal(trimmed.summary, '')

  const empty = trimHistory([], {})
  assert.deepEqual(empty, { messages: [], droppedTurns: 0, droppedChars: 0, keptTurns: 0, summary: '' })
})

test('modelHistoryOf：去掉 system，保留 user/assistant/tool 配对，工具内容按预算截断', () => {
  const big = { ok: true, result: { rows: Array.from({ length: 3000 }, (_, index) => index) } }
  const messages = [
    { role: 'system', content: '旧系统提示' },
    { role: 'user', content: '读文档' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'cad.list_objects', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: JSON.stringify(big) },
    { role: 'assistant', content: '读完了。' },
    { role: 'assistant', content: '' },
  ]
  const result = modelHistoryOf(messages)
  assert.equal(result.messages.some((message) => message.role === 'system'), false)
  assert.equal(result.messages[0].role, 'user')
  const tool = result.messages.find((message) => message.role === 'tool')
  assert.ok(tool)
  assert.ok(codePointLength(tool.content) <= TOOL_RESULT_BUDGET.thresholdChars)
  assert.equal(JSON.parse(tool.content).truncated, true)
  assert.equal(result.messages.filter((message) => message.role === 'assistant').length, 2, '空 assistant 被丢掉')
})

/* ─────────────────── P311：上下文占用显示 + /compact ─────────────────── */

test('contextUsageOf / formatContextUsage：字符占比、阈值与不可用显示 —', () => {
  const usage = contextUsageOf({ systemChars: 8000, historyChars: 4300, budgetChars: 24000 })
  assert.equal(usage.available, true)
  assert.equal(usage.chars, 12300)
  assert.equal(usage.percent, 51)
  assert.equal(usage.level, 'ok')
  assert.equal(usage.tokens, 3075, '按 4 字符 ≈ 1 token 粗估')
  assert.equal(formatContextUsage(usage), '12.3k / 24k · 51%')

  assert.equal(formatContextUsage(null), '—')
  assert.equal(formatContextUsage({ available: false, chars: 0 }), '—')
  assert.equal(formatContextUsage(contextUsageOf({ available: false })), '—')

  const warn = contextUsageOf({ systemChars: 0, historyChars: 20000, budgetChars: 24000 })
  assert.equal(warn.percent, 83)
  assert.equal(warn.level, 'warn', '>=80% 变色')
  const danger = contextUsageOf({ systemChars: 6000, historyChars: 24000, budgetChars: 24000 })
  assert.equal(danger.percent, 125)
  assert.equal(danger.level, 'danger', '>=100% 用错误色（不截到 100）')
  assert.match(formatContextUsage(danger), /30k \/ 24k · 125%/)
})

test('budgetForContextWindow：显式上下文用同一 token 口径，设置页与输入框正文一致', () => {
  const budget = budgetForContextWindow(1048576)
  assert.equal(budget.maxChars, 4194304)
  assert.equal(budget.maxPromptTokens, 1048576)
  assert.equal(budget.minRecentTurns, 2)

  const usage = contextUsageOf({
    systemChars: 4000,
    historyChars: 4000,
    budgetChars: budget.maxChars,
    maxPromptTokens: budget.maxPromptTokens,
  })
  assert.equal(usage.budgetTokens, 1048576)
  assert.equal(formatContextUsage(usage), '2,000 / 1,048,576 tokens · 0%')

  // 未设置时保持原 24k 字符口径，旧行为与旧测试不漂移。
  assert.equal(budgetForContextWindow(0).maxChars, 24000)
  assert.equal(formatContextUsage(contextUsageOf({ systemChars: 4000, historyChars: 4000, budgetChars: 24000 })), '8k / 24k · 33%')
})

test('compactHistory：空历史 empty、未超预算 noop、失败零写入', () => {
  assert.deepEqual(compactHistory([]), { status: 'empty', beforeChars: 0 })
  assert.equal(compactHistory(null).status, 'failed', '非数组历史明确失败，不抛错')

  const short = [
    { role: 'user', content: '你好' },
    { role: 'assistant', content: '你好，有什么可以帮你？' },
  ]
  const noop = compactHistory(short)
  assert.equal(noop.status, 'noop')
  assert.equal(noop.droppedTurns, 0)
  assert.equal(noop.keptTurns, 1)
  assert.equal(noop.beforeChars, noop.afterChars)
  assert.equal(noop.messages, undefined, 'noop 不返回改写后的消息（调用方零写入）')
})

test('compactHistory：复用 P273（24k / 最近 2 轮 / 工具结果 8192）并给出 before-after', () => {
  const bigTool = JSON.stringify({
    ok: true,
    result: { rows: Array.from({ length: 5000 }, (_, index) => ({ id: `pt-${index}` })) },
  })
  assert.ok(codePointLength(bigTool) > TOOL_RESULT_BUDGET.thresholdChars)
  const messages = []
  for (let index = 1; index <= 4; index += 1) {
    messages.push({ role: 'user', content: `第 ${index} 轮：${'x'.repeat(9000)}` })
    messages.push({ role: 'assistant', content: null, tool_calls: [{ id: `c${index}`, type: 'function', function: { name: 'cad.list_objects', arguments: '{}' } }] })
    messages.push({ role: 'tool', tool_call_id: `c${index}`, content: bigTool })
    messages.push({ role: 'assistant', content: `第 ${index} 轮完成` })
  }
  const result = compactHistory(messages)
  assert.equal(result.status, 'compacted')
  assert.equal(result.keptTurns, 2, '至少保留最近 2 轮')
  assert.equal(result.droppedTurns, 2)
  assert.ok(result.afterChars < result.beforeChars)
  assert.ok(result.beforeTokens > result.afterTokens)
  assert.equal(result.toolResultsTruncated, 2, '保留轮里的工具结果按 8192 预算裁剪')
  assert.ok(result.summary.startsWith(HISTORY_NOTE_TITLE))
  // 保留段从第 3 轮的 user 开始，且 tool_calls 与 tool 配对没被拆开。
  assert.match(result.messages[0].content, /^第 3 轮/)
  for (let index = 0; index < result.messages.length; index += 1) {
    const message = result.messages[index]
    if (message.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue
    assert.equal(result.messages[index + 1]?.role, 'tool')
  }
  // 纯函数：不修改入参。
  assert.equal(messages.length, 16)
})

test('DSH：extractEntityHints 与 formatHistorySummary 保留工程实体引用并过滤标签', () => {
  const messages = [
    { role: 'user', content: `建立截面与荷载 ${'a'.repeat(12000)}` },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'struct.create_section', arguments: '{}' } }],
    },
    {
      role: 'tool',
      tool_call_id: 'c1',
      content: JSON.stringify({
        ok: true,
        result: {
          sectionId: 'H400x200<evil>',
          materialId: 'Q355B',
          caseName: 'DEAD',
        },
      }),
    },
    { role: 'user', content: `第二轮 ${'b'.repeat(12000)}` },
    { role: 'assistant', content: '好' },
    { role: 'user', content: '第三轮：继续' },
    { role: 'assistant', content: '收到' },
  ]
  const trimmed = trimHistory(messages, { maxChars: 13000, minRecentTurns: 2 })
  assert.equal(trimmed.droppedTurns, 1)
  assert.match(trimmed.summary, /涉及对象：H400x200 evil、Q355B、DEAD/)
  assert.equal(trimmed.summary.includes('<evil>'), false)
  const hints = extractEntityHints([{ messages: messages.slice(0, 3) }])
  assert.deepEqual(hints, ['H400x200 evil', 'Q355B', 'DEAD'])
})

test('DSH：isContextOverflowError 与实测 token/KV-Cache 用量统计', () => {
  assert.equal(isContextOverflowError(new Error('400 context_length_exceeded')), true)
  assert.equal(isContextOverflowError('This model maximum context length is 65536 tokens'), true)
  assert.equal(isContextOverflowError(new Error('413 Payload Too Large')), true)
  assert.equal(isContextOverflowError(new Error('network timeout')), false)

  const normalized = normalizeUsageSnapshot({
    prompt_tokens: 2000,
    completion_tokens: 80,
    prompt_cache_hit_tokens: 1500,
    prompt_cache_miss_tokens: 500,
  })
  assert.deepEqual(normalized, {
    promptTokens: 2000,
    completionTokens: 80,
    cacheHitTokens: 1500,
    cacheMissTokens: 500,
  })
  const usage = contextUsageOf({
    systemChars: 6000,
    historyChars: 4000,
    budgetChars: 24000,
    measured: normalized,
  })
  assert.equal(usage.measuredPromptTokens, 2000)
  assert.equal(usage.cacheHitTokens, 1500)
  assert.equal(usage.cacheHitPercent, 75)
  assert.equal(usage.recommendCompact, false)

  const tightBudget = budgetWithMeasuredUsage(
    { maxChars: 24000, minRecentTurns: 2, maxPromptTokens: 12000 },
    { promptTokens: 24000, completionTokens: 10 },
    18000,
  )
  assert.equal(tightBudget.maxChars, 9000, '实测 token 超限两倍时按比例收紧字符预算')

  const highTokenUsage = contextUsageOf({
    systemChars: 6000,
    historyChars: 6000,
    budgetChars: 24000,
    measured: { promptTokens: 12500, completionTokens: 50 },
  })
  assert.equal(highTokenUsage.recommendCompact, true, '实测 promptTokens 达软上限时建议 /compact')
})

/* ───────────────────── P323：精确丢弃计数 / 大文本裁剪 ───────────────────── */

test('P323 codePointLength / truncateText：代理对按 code point 切，不产生半个字符', () => {
  const emoji = '😀' // 代理对，length 2 / code point 1
  assert.equal(codePointLength(emoji), 1)
  assert.equal(codePointLength(`${emoji}ab`), 3)
  assert.equal(codePointLength('中文abc'), 5)

  const trimmed = truncateText(`${'头'.repeat(10)}${emoji}${'尾'.repeat(10)}`, {
    thresholdChars: 5,
    headChars: 2,
    tailChars: 2,
  })
  assert.equal(trimmed.truncated, true)
  assert.equal(trimmed.text.startsWith('头头'), true)
  assert.equal(trimmed.text.endsWith('尾尾'), true)
  // 头/尾都不能切出孤立代理项（否则 JSON/终端里会出现坏字符）。
  assert.equal(/[\uD800-\uDBFF]$/.test(trimmed.text), false)
  assert.equal(/^[\uDC00-\uDFFF]/.test(trimmed.text), false)
})

test('P323 droppedMessages：按原始前缀精确计数（不被畸形消息 / 工具裁剪影响）', () => {
  const messages = [
    { role: 'user', content: `旧一轮 ${'x'.repeat(30000)}` },
    { role: 'assistant', content: '旧一轮完成' },
    { role: 'user', content: '保留一轮' },
    // 被 modelHistoryOf 过滤掉的畸形 assistant：既不在 kept（保留轮里），
    // 也不属于“被轮次省略”的前缀。长度差会把它算进去，精确计数不能算。
    { role: 'assistant', content: '', tool_calls: [] },
    { role: 'assistant', content: '保留完成' },
    { role: 'user', content: '最后一轮' },
    { role: 'assistant', content: '最后一轮完成' },
  ]
  const compacted = compactHistory(messages)
  assert.equal(compacted.status, 'compacted')
  assert.equal(compacted.droppedTurns, 1)
  // 旧一轮的 user + assistant 两条被省略；畸形消息在被省略轮次之后（保留轮里），
  // 本就不在 kept 中，但也不属于“被省略的原始前缀”。
  assert.equal(compacted.droppedMessages, 2)
  assert.equal(compacted.beforeMessages, 7)
  assert.ok(compacted.messages.length < compacted.beforeMessages)

  // 畸形消息位于被省略轮次之前时，它属于被丢弃前缀，计数要包含。
  const leadingMalformed = [
    { role: 'assistant', content: '', tool_calls: [] },
    { role: 'user', content: `旧一轮 ${'x'.repeat(30000)}` },
    { role: 'assistant', content: '旧一轮完成' },
    { role: 'user', content: '保留一轮' },
    { role: 'assistant', content: '保留完成' },
    { role: 'user', content: '最后一轮' },
    { role: 'assistant', content: '最后一轮完成' },
  ]
  const second = compactHistory(leadingMalformed)
  assert.equal(second.status, 'compacted')
  assert.equal(second.droppedTurns, 1)
  assert.equal(second.droppedMessages, 3, '前缀里的畸形消息也属于被省略的原始消息')
})

/* ───────────────────────── 图片附件与上下文预算 ───────────────────────── */

test('图片附件：计入字符预算；图片-only 轮次摘要有占位；历史保留引用', () => {
  const id = `${'a'.repeat(64)}.png`
  const attachment = { id, mime: 'image/png', name: 'shot.png', size: 1 }
  const imageOnly = { role: 'user', content: '', attachments: [attachment] }
  assert.equal(messagesChars([imageOnly]), IMAGE_CHAR_COST)
  assert.equal(messagesChars([imageOnly, { role: 'assistant', content: '看到了' }]), IMAGE_CHAR_COST + 3)

  const twoTurns = [
    imageOnly,
    { role: 'assistant', content: '第一张' },
    { role: 'user', content: '第二轮', attachments: [attachment] },
    { role: 'assistant', content: '第二张' },
  ]
  const trimmed = trimHistory(twoTurns, { maxChars: 5000, minRecentTurns: 1 })
  assert.equal(trimmed.droppedTurns, 1, '图片按保守字符当量计入后，旧轮会被预算裁掉')
  assert.match(trimmed.summary, /\[图片\]/u, '图片-only 轮次的主题不能是空串')
  assert.deepEqual(trimmed.messages[0]?.attachments, [attachment], '保留轮次的附件引用不丢')

  const history = modelHistoryOf(twoTurns, {
    historyBudget: { maxChars: 100000, minRecentTurns: 1 },
  })
  assert.deepEqual(history.messages[0]?.attachments, [attachment])
  assert.deepEqual(history.messages[2]?.attachments, [attachment])
})
