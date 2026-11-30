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
  TOOL_PRUNE_MARKER,
  TOOL_RESULT_BUDGET,
  boundedToolPayload,
  codePointLength,
  modelHistoryOf,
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
