import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { AiService, ChatOptions, ChatReply, ChatRequest } from '@building-in-one/bio-plugin-ai'

import {
  createNdjsonWriter,
  parseChatStreamBody,
  runChatStream,
} from './ai-chat-stream.ts'

/**
 * 流式协议层的测试。
 *
 * 服务端只做三件事：校验请求体、把 provider 的增量写成 NDJSON、在 step 边界
 * 写会话事件。停止语义的关键在这里——abort 后**只能**再写一条带 aborted 的
 * error，然后结束；任何"再多问一次"的实现都会让停止测试变成假绿。
 */

/** 只实现被用到的两个成员：model + chatStream。 */
function fakeAi(
  handler: (request: ChatRequest, options: ChatOptions) => Promise<ChatReply>,
): Pick<AiService, 'chatStream' | 'model'> {
  return {
    model: 'fake-model',
    chatStream: (request, options) => handler(request, options ?? {}),
  }
}

const userRequest = {
  messages: [{ role: 'user' as const, content: '读文档' }],
}

test('请求体：合法消息 / tools / role / sessionId 通过；畸形输入给可操作错误', () => {
  const parsed = parseChatStreamBody(
    JSON.stringify({
      messages: [{ role: 'user', content: '你好' }],
      tools: [{ type: 'function', function: { name: 'x', description: '', parameters: {} } }],
      role: 'planner',
      sessionId: 's-abcdef123456',
      projectId: 'default:demo',
      turnId: 'turn-1',
    }),
  )
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(parsed.role, 'planner')
  assert.equal(parsed.sessionId, 's-abcdef123456')
  assert.equal(parsed.projectId, 'default:demo')
  assert.equal(parsed.request.messages.length, 1)

  for (const [raw, pattern] of [
    ['{不是 JSON', /不是合法 JSON/],
    ['[]', /必须是 JSON 对象/],
    ['{"messages":[]}', /messages 必须是非空数组/],
    ['{"messages":[{"role":"nobody","content":"x"}]}', /未知 role/],
    ['{"messages":[{"role":"user","content":"x"}],"role":"solver"}', /role 只能是/],
    ['{"messages":[{"role":"user","content":"x"}],"sessionId":"../x"}', /sessionId/],
    ['{"messages":[{"role":"user","content":"x"}],"projectId":42}', /projectId 必须是字符串/],
    ['{"messages":[{"role":"user","content":"x"}],"tools":{}}', /tools 必须是数组/],
  ] as const) {
    const result = parseChatStreamBody(raw)
    assert.equal(result.ok, false, raw)
    if (!result.ok) assert.match(result.error, pattern)
  }
})

test('请求体：图片只接受 attachments 引用；content 数组与非法附件被拒绝', () => {
  const id = `${'a'.repeat(64)}.png`
  const parsed = parseChatStreamBody(
    JSON.stringify({
      messages: [
        {
          role: 'user',
          content: '',
          attachments: [{ id, mime: 'image/png', name: 'shot.png', size: 1 }],
        },
      ],
    }),
  )
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.deepEqual(parsed.request.messages[0]?.attachments, [
    { id, mime: 'image/png', name: 'shot.png', size: 1 },
  ])

  for (const [raw, pattern] of [
    [
      JSON.stringify({
        messages: [
          {
            role: 'user',
            content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }],
          },
        ],
      }),
      /content 必须是字符串或 null/u,
    ],
    [
      JSON.stringify({
        messages: [{ role: 'assistant', content: 'x', attachments: [{ id }] }],
      }),
      /只有 user 消息可以附带图片/u,
    ],
    [
      JSON.stringify({
        messages: [{ role: 'user', content: 'x', attachments: [{ id: '../../x.png' }] }],
      }),
      /attachments\[\]\.id 必须是服务端返回的图片 id/u,
    ],
    [
      JSON.stringify({
        messages: [
          {
            role: 'user',
            content: 'x',
            attachments: Array.from({ length: 5 }, () => ({ id })),
          },
        ],
      }),
      /最多附带 4 张图片/u,
    ],
  ] as const) {
    const result = parseChatStreamBody(raw)
    assert.equal(result.ok, false, raw)
    if (!result.ok) assert.match(result.error, pattern)
  }
})

test('转发：start → delta → tool_call → step_end → done，生命周期只写一次正文', async () => {
  const events: Array<Record<string, unknown>> = []
  const life: string[] = []
  const ai = fakeAi(async (_request, options) => {
    options.onDelta?.('你好')
    options.onDelta?.('，世界')
    return {
      message: {
        role: 'assistant',
        content: '你好，世界',
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'struct_get_document', arguments: '{}' },
          },
        ],
      },
      finishReason: 'tool_calls',
    }
  })
  const outcome = await runChatStream({
    ai,
    request: userRequest,
    role: 'modeler',
    sessionId: 's-abcdef123456',
    emit: (event) => events.push(event),
    lifecycle: {
      begin: () => life.push('begin'),
      delta: (text) => life.push(`delta:${text}`),
      finish: (detail) => life.push(`finish:${detail.finishReason ?? ''}:${detail.aborted === true}`),
    },
    now: () => new Date('2026-01-01T00:00:00Z'),
  })
  assert.equal(outcome.status, 'done')
  assert.deepEqual(events.map((event) => event['type']), ['start', 'delta', 'delta', 'tool_call', 'step_end', 'done'])
  assert.equal(events[0]?.['role'], 'modeler')
  assert.equal(events[0]?.['model'], 'fake-model')
  assert.deepEqual(events[3], {
    type: 'tool_call',
    index: 0,
    id: 'call_1',
    name: 'struct_get_document',
    arguments: '{}',
  })
  assert.deepEqual(life, ['begin', 'delta:你好，世界', 'finish:tool_calls:false'])
})

test('转发：中止后只写 error(aborted) 并结束，不再发第二次请求', async () => {
  const events: Array<Record<string, unknown>> = []
  const life: string[] = []
  let calls = 0
  const controller = new AbortController()
  const ai = fakeAi(async (_request, options) => {
    calls += 1
    options.onDelta?.('写到一半')
    controller.abort()
    const error = new Error('已停止')
    error.name = 'AbortError'
    throw error
  })
  const outcome = await runChatStream({
    ai,
    request: userRequest,
    signal: controller.signal,
    emit: (event) => events.push(event),
    lifecycle: {
      begin: () => life.push('begin'),
      delta: (text) => life.push(`delta:${text}`),
      finish: (detail) => life.push(`finish:${detail.aborted === true ? 'aborted' : 'done'}`),
    },
  })
  assert.equal(calls, 1)
  assert.equal(outcome.status, 'aborted')
  assert.deepEqual(events.map((event) => event['type']), ['start', 'delta', 'error'])
  assert.equal(events[2]?.['aborted'], true)
  assert.deepEqual(life, ['begin', 'delta:写到一半', 'finish:aborted'])
})

test('转发：provider 报错 → status=error + error 事件，step 仍然收尾', async () => {
  const events: Array<Record<string, unknown>> = []
  const life: string[] = []
  const ai = fakeAi(async () => {
    throw new Error('模型接口返回 500：上游炸了')
  })
  const outcome = await runChatStream({
    ai,
    request: userRequest,
    emit: (event) => events.push(event),
    lifecycle: {
      begin: () => life.push('begin'),
      delta: () => life.push('delta'),
      finish: (detail) => life.push(`finish:${detail.aborted === true ? 'aborted' : 'done'}`),
    },
  })
  assert.equal(outcome.status, 'error')
  assert.match(outcome.error ?? '', /上游炸了/)
  assert.deepEqual(events.map((event) => event['type']), ['start', 'error'])
  assert.deepEqual(life, ['begin', 'finish:done'], '不是中止，step_finished 不能标 aborted')
})

test('NDJSON 写入：结束之后不再写，且不重复 end', () => {
  const lines: string[] = []
  let ended = 0
  const writer = createNdjsonWriter({
    write: (chunk) => {
      lines.push(chunk)
      return true
    },
    end: () => {
      ended += 1
    },
  })
  writer.emit({ type: 'start' })
  writer.end()
  writer.emit({ type: 'delta', text: '迟到' })
  writer.end()
  assert.deepEqual(lines, ['{"type":"start"}\n'])
  assert.equal(ended, 1)
})

test('转发：会话级模型 / 强度覆盖传给 provider，start 事件报告实际模型', async () => {
  const events: Array<Record<string, unknown>> = []
  let received: ChatOptions | undefined
  const ai = fakeAi(async (_request, options) => {
    received = options
    return textReplyOf('收到')
  })
  const outcome = await runChatStream({
    ai,
    request: userRequest,
    selection: { model: 'deepseek-v4-pro', reasoningEffort: 'max' },
    model: 'deepseek-v4-pro',
    emit: (event) => events.push(event),
  })
  assert.equal(outcome.status, 'done')
  assert.deepEqual(received?.selection, { model: 'deepseek-v4-pro', reasoningEffort: 'max' })
  assert.equal(events[0]?.['model'], 'deepseek-v4-pro')
  assert.equal(events[0]?.['type'], 'start')
})

function textReplyOf(text: string): ChatReply {
  return {
    message: { role: 'assistant', content: text },
    finishReason: 'stop',
  }
}
