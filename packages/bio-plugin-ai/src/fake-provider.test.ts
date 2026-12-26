import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  createFakeProvider,
  lastUserText,
  loadFakeScriptFromFile,
  ruleMatches,
} from './fake-provider.ts'
import type { FakeScript } from './fake-provider.ts'

/**
 * 假 provider 的测试。
 *
 * 验收里的"逐字输出 / 停止 / 计划 / 复核"都建立在这套脚本语义上，
 * 所以先把它钉死：规则怎么选、步骤怎么消费、neverEnd 能不能被 abort、
 * 脚本写坏了会不会给出可操作的错误。
 */

/** 不真的等待：测试只关心"调用了几次 sleep / 有没有被 abort"。 */
const instantSleep = async (ms: number, signal?: AbortSignal) => {
  if (signal?.aborted === true) {
    const error = new Error('aborted')
    error.name = 'AbortError'
    throw error
  }
  void ms
}

const requestOf = (...messages: Array<{ role: 'user' | 'assistant'; content: string }>) =>
  ({ messages: messages.map((message) => ({ role: message.role, content: message.content })) })

test('假 provider：规则按 role + match 选中，步骤按请求顺序消费', async () => {
  const provider = createFakeProvider(
    {
      rules: [
        {
          role: 'modeler',
          match: '读文档',
          steps: [
            { toolCalls: [{ name: 'struct_get_document', arguments: {} }] },
            { content: '读完了。' },
          ],
        },
      ],
    },
    { sleep: instantSleep },
  )
  const request = requestOf({ role: 'user', content: '请读文档' })
  const first = await provider.chat(request, { role: 'modeler' })
  assert.equal(first.message.tool_calls?.[0]?.function.name, 'struct_get_document')
  assert.equal(first.finishReason, 'tool_calls')
  const second = await provider.chat(request, { role: 'modeler' })
  assert.equal(second.message.content, '读完了。')
  assert.equal(second.finishReason, 'stop')
})

test('假 provider：没有匹配规则时用 default，role 不匹配也不抢规则', async () => {
  const provider = createFakeProvider(
    {
      rules: [{ role: 'reviewer', match: '复核', steps: [{ content: 'verdict' }] }],
      default: { content: '默认回复' },
    },
    { sleep: instantSleep },
  )
  const request = requestOf({ role: 'user', content: '复核一下' })
  const wrongRole = await provider.chat(request, { role: 'modeler' })
  assert.equal(wrongRole.message.content, '默认回复')
  const rightRole = await provider.chat(request, { role: 'reviewer' })
  assert.equal(rightRole.message.content, 'verdict')
})

test('假 provider：repeatLast=false 时步骤耗尽回默认，不会无限重复同一句', async () => {
  const provider = createFakeProvider(
    {
      rules: [
        {
          match: '一次性',
          repeatLast: false,
          steps: [{ content: '第一步' }],
        },
      ],
      default: { content: '默认' },
    },
    { sleep: instantSleep },
  )
  const request = requestOf({ role: 'user', content: '一次性请求' })
  assert.equal((await provider.chat(request)).message.content, '第一步')
  assert.equal((await provider.chat(request)).message.content, '默认')
})

test('假 provider：流式按 chunkChars 分片回调 delta，最终文本与实际发出的一致', async () => {
  const seen: string[] = []
  const provider = createFakeProvider(
    {
      rules: [{ match: '逐字', steps: [{ content: '逐字输出测试', chunkChars: 2, delayMs: 0 }] }],
    },
    { sleep: instantSleep },
  )
  const reply = await provider.chatStream(requestOf({ role: 'user', content: '逐字' }), {
    onDelta: (text) => seen.push(text),
  })
  assert.deepEqual(seen, ['逐字', '输出', '测试'])
  assert.equal(reply.message.content, '逐字输出测试')
})

test('假 provider：neverEnd 步骤一直输出，直到调用方 abort', async () => {
  let emitted = 0
  const controller = new AbortController()
  const provider = createFakeProvider(
    {
      rules: [
        {
          match: '别停',
          steps: [{ content: '很长', chunkChars: 2, neverEnd: true }],
        },
      ],
    },
    {
      sleep: async (ms, signal) => {
        void ms
        if (signal?.aborted === true) {
          const error = new Error('aborted')
          error.name = 'AbortError'
          throw error
        }
        emitted += 1
        if (emitted >= 3) controller.abort()
      },
    },
  )
  await assert.rejects(
    () =>
      provider.chatStream(requestOf({ role: 'user', content: '别停' }), {
        signal: controller.signal,
        onDelta: () => {},
      }),
    (error: unknown) => (error as Error).name === 'AbortError',
  )
  assert.ok(emitted >= 3, 'abort 之前必须真的输出了几轮')
})

test('假 provider：工具参数是对象时转成 JSON 字符串，id 可复现', async () => {
  const provider = createFakeProvider(
    { rules: [{ match: '改', steps: [{ toolCalls: [{ name: 'struct_update_member', arguments: { id: 2 } }] }] }] },
    { sleep: instantSleep },
  )
  const reply = await provider.chat(requestOf({ role: 'user', content: '改一下' }))
  assert.equal(reply.message.tool_calls?.[0]?.function.arguments, '{"id":2}')
  assert.match(reply.message.tool_calls?.[0]?.id ?? '', /^fake_\d+_0$/)
})

test('假 provider：lastUserText 只取最后一条 user 消息；规则空字段视为通配', () => {
  assert.equal(
    lastUserText([
      { role: 'user', content: '旧' },
      { role: 'assistant', content: '中' },
      { role: 'user', content: '新' },
    ]),
    '新',
  )
  assert.equal(lastUserText([{ role: 'assistant', content: '只有助手' }]), '')
  assert.equal(
    lastUserText([
      {
        role: 'user',
        content: [
          { type: 'text', text: '看图' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } },
        ],
      },
    ]),
    '看图',
    '多模态 content parts 仍按文字部分匹配假脚本',
  )
  assert.equal(ruleMatches({ steps: [] }, '任意', undefined), true)
  assert.equal(ruleMatches({ steps: [], match: '没有' }, '任意'), false)
})

test('脚本文件：合法 JSON 能读；坏 JSON / 读不到都给可操作错误', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bio-fake-script-'))
  const good = join(dir, 'good.json')
  await writeFile(good, JSON.stringify({ default: { content: '好' } }), 'utf8')
  const script = await loadFakeScriptFromFile(good)
  assert.deepEqual(script.default, { content: '好' })

  const bad = join(dir, 'bad.json')
  await writeFile(bad, '{不是 JSON', 'utf8')
  await assert.rejects(() => loadFakeScriptFromFile(bad), /不是合法 JSON/)

  await assert.rejects(
    () => loadFakeScriptFromFile(join(dir, 'missing.json')),
    /读不到 AI_FAKE_SCRIPT 脚本/,
  )
  // 不给路径 → 默认回复，不抛
  const fallback = await loadFakeScriptFromFile(undefined)
  assert.deepEqual(fallback.default, {
    content: '（fake provider）这是脚本化回复；当前没有配置 AI_FAKE_SCRIPT。',
  })
})

test('假 provider：脚本里 steps 为空时不匹配，退回 default', async () => {
  const script: FakeScript = { rules: [{ match: '空', steps: [] }], default: { content: '默认' } }
  const provider = createFakeProvider(script, { sleep: instantSleep })
  assert.equal((await provider.chat(requestOf({ role: 'user', content: '空' }))).message.content, '默认')
})
