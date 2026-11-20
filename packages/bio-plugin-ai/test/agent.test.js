/**
 * 工具调用循环的测试。
 *
 * 全部用假模型 + 假工具：这一层是纯逻辑，跑通每条分支不需要网络，
 * 也不需要浏览器。真正在页面里跑的时候，`chat` 换成 HTTP 代理、
 * `tools` 换成 `window.__draftTools`，逻辑不再变。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DEFAULT_SYSTEM_PROMPT, createAgent } from '../client/agent.js'

/* ────────────────────────────── 夹具 ────────────────────────────── */

/** 一个工具调用（OpenAI 形状）。 */
const call = (id, name, args) => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
})

const textReply = (text) => ({ message: { role: 'assistant', content: text } })
const callReply = (...calls) => ({
  message: { role: 'assistant', content: null, tool_calls: calls },
})

/** 按脚本依次回复的假模型；记录收到的每个请求。 */
function scriptedChat(replies) {
  const requests = []
  let index = 0
  return {
    requests,
    async chat(request) {
      requests.push(request)
      const reply = replies[Math.min(index, replies.length - 1)]
      index++
      return typeof reply === 'function' ? reply(request) : reply
    },
  }
}

/** 假工具入口：记录调用（含执行选项），结果由 `handler` 决定。 */
function fakeTools({ names = ['cad.move'], handler } = {}) {
  const calls = []
  return {
    calls,
    functions: () =>
      names.map((name) => ({
        name,
        description: `说明：${name}`,
        parameters: { type: 'object', properties: { dx: { type: 'number' } } },
      })),
    call: async (name, args, options) => {
      calls.push({ name, args, options })
      if (handler !== undefined) return handler(name, args, options)
      return { ok: true, value: { changed: true }, content: [{ type: 'text', text: `${name} 完成` }] }
    },
  }
}

const toolMessages = (messages) => messages.filter((message) => message.role === 'tool')

/* ────────────────────────────── 基本闭环 ────────────────────────────── */

test('纯文本回答：一次对话就结束，不调用工具', async () => {
  const { chat } = scriptedChat([textReply('你好，需要改哪部分？')])
  const tools = fakeTools()
  const agent = createAgent({ chat, tools })

  const result = await agent.run('你好')
  assert.equal(result.status, 'done')
  assert.equal(result.text, '你好，需要改哪部分？')
  assert.equal(tools.calls.length, 0)
})

test('一次工具调用后给出结论，并把调用与结果配对写回历史', async () => {
  const { chat, requests } = scriptedChat([
    callReply(call('c1', 'cad.move', { dx: 10, dy: 0 })),
    textReply('已经把选中图元右移 10。'),
  ])
  const tools = fakeTools()
  const agent = createAgent({ chat, tools })

  const result = await agent.run('右移 10')
  assert.equal(result.status, 'done')
  assert.equal(result.text, '已经把选中图元右移 10。')
  assert.deepEqual(tools.calls, [{ name: 'cad.move', args: { dx: 10, dy: 0 }, options: undefined }])

  // 第二次请求必须带上工具调用与结果，否则供应商会判非法
  const second = requests[1].messages
  const assistant = second.find((message) => message.role === 'assistant')
  assert.deepEqual(assistant.tool_calls, [call('c1', 'cad.move', { dx: 10, dy: 0 })])

  const [tool] = toolMessages(second)
  assert.equal(tool.tool_call_id, 'c1')
  assert.deepEqual(JSON.parse(tool.content), { ok: true, result: { changed: true } })
})

test('连续多次工具调用都在一轮内完成', async () => {
  const { chat, requests } = scriptedChat([
    callReply(call('c1', 'cad.select', { ids: [1] })),
    callReply(call('c2', 'cad.move', { dx: 5, dy: 0 })),
    textReply('已选中并移动 1 个图元。'),
  ])
  const tools = fakeTools()
  const agent = createAgent({ chat, tools })

  const result = await agent.run('把 1 号往右挪 5')
  assert.equal(result.status, 'done')
  assert.deepEqual(
    tools.calls.map((entry) => entry.name),
    ['cad.select', 'cad.move'],
  )
  assert.equal(toolMessages(requests[2].messages).length, 2)
})

/* ────────────────────────────── 失败不中断 ────────────────────────────── */

test('工具失败时把 ok:false 回给模型，循环继续', async () => {
  const { chat, requests } = scriptedChat([
    callReply(call('c1', 'cad.move', { dx: 1, dy: 0 })),
    textReply('这个 id 不存在，要先查一下。'),
  ])
  const tools = fakeTools({
    handler: () => ({
      ok: false,
      error: '图元不存在：99',
      issues: ['ids[0]: 不存在'],
    }),
  })
  const agent = createAgent({ chat, tools })

  const result = await agent.run('挪 99 号')
  assert.equal(result.status, 'done')
  const [tool] = toolMessages(requests[1].messages)
  assert.deepEqual(JSON.parse(tool.content), {
    ok: false,
    error: '图元不存在：99',
    issues: ['ids[0]: 不存在'],
  })
})

test('工具参数不是合法 JSON 时不调用工具，把错误回给模型', async () => {
  const { chat, requests } = scriptedChat([
    { message: { role: 'assistant', content: null, tool_calls: [
      { id: 'c1', type: 'function', function: { name: 'cad.move', arguments: '{dx: 10' } },
    ] } },
    textReply('参数打错了，我重来。'),
  ])
  const tools = fakeTools()
  const agent = createAgent({ chat, tools })

  await agent.run('右移')
  assert.equal(tools.calls.length, 0)
  const [tool] = toolMessages(requests[1].messages)
  assert.match(JSON.parse(tool.content).error, /不是合法 JSON/)
})

test('工具入口自己抛错也不会炸掉循环', async () => {
  const { chat } = scriptedChat([
    callReply(call('c1', 'cad.move', { dx: 1, dy: 0 })),
    textReply('工具坏了，先跳过。'),
  ])
  const tools = fakeTools({
    handler: () => {
      throw new Error('渲染函数炸了')
    },
  })
  const agent = createAgent({ chat, tools })

  const result = await agent.run('右移')
  assert.equal(result.status, 'done')
  assert.equal(result.text, '工具坏了，先跳过。')
})

/* ────────────────────────── 不可恢复操作要问用户 ────────────────────────── */

/**
 * 一个"写盘"型工具：未确认时返回 requiresConfirmation 且不执行，
 * 带 confirmed 重试才真的执行。
 */
function needsConfirmation(handler) {
  const calls = []
  return {
    calls,
    functions: () => [
      { name: 'cad.save_dxf', description: '写盘', parameters: { type: 'object', properties: {} } },
    ],
    call: async (name, args, options) => {
      calls.push({ name, args, options })
      if (options?.confirmed !== true) {
        return {
          ok: false,
          error: 'cad.save_dxf: 这个操作不可恢复，需要用户确认后才能执行',
          requiresConfirmation: true,
          impact: 'irreversible',
        }
      }
      return { ok: true, value: { bytes: 12 }, content: [{ type: 'text', text: '已写出 12 字节' }] }
    },
    handler,
  }
}

test('用户确认后带 confirmed 重试，模型看到成功', async () => {
  const { chat } = scriptedChat([
    callReply(call('c1', 'cad.save_dxf', { path: '/tmp/a.dxf' })),
    textReply('已保存到 /tmp/a.dxf。'),
  ])
  const tools = needsConfirmation()
  const asked = []
  const agent = createAgent({
    chat,
    tools,
    onConfirm: async (request) => {
      asked.push(request)
      return true
    },
  })

  const result = await agent.run('存一下')
  assert.equal(result.status, 'done')
  assert.equal(asked.length, 1)
  assert.equal(asked[0].name, 'cad.save_dxf')
  assert.equal(asked[0].impact, 'irreversible')
  assert.deepEqual(asked[0].arguments, { path: '/tmp/a.dxf' })

  // 第一次不带 confirmed，第二次带
  assert.deepEqual(
    tools.calls.map((entry) => entry.options),
    [undefined, { confirmed: true }],
  )
})

test('用户拒绝时把"取消"回给模型，不再重试', async () => {
  const { chat, requests } = scriptedChat([
    callReply(call('c1', 'cad.save_dxf', { path: '/tmp/a.dxf' })),
    textReply('好的，不保存。'),
  ])
  const tools = needsConfirmation()
  const agent = createAgent({ chat, tools, onConfirm: async () => false })

  const result = await agent.run('存一下')
  assert.equal(result.status, 'done')
  assert.equal(tools.calls.length, 1)

  const [tool] = toolMessages(requests[1].messages)
  const payload = JSON.parse(tool.content)
  assert.equal(payload.ok, false)
  assert.match(payload.error, /用户取消/)
})

test('没有确认回调时把 requiresConfirmation 原样交给模型', async () => {
  const { chat, requests } = scriptedChat([
    callReply(call('c1', 'cad.save_dxf', { path: '/tmp/a.dxf' })),
    textReply('这次保存需要你手动确认。'),
  ])
  const tools = needsConfirmation()
  const agent = createAgent({ chat, tools })

  await agent.run('存一下')
  assert.equal(tools.calls.length, 1)
  const [tool] = toolMessages(requests[1].messages)
  const payload = JSON.parse(tool.content)
  assert.equal(payload.requiresConfirmation, true)
})

test('普通失败不会惊动用户：只有 requiresConfirmation 才问', async () => {
  const { chat } = scriptedChat([
    callReply(call('c1', 'cad.move', { dx: 1, dy: 0 })),
    textReply('那个 id 不存在。'),
  ])
  const tools = fakeTools({ handler: () => ({ ok: false, error: '图元不存在：99' }) })
  let asked = 0
  const agent = createAgent({
    chat,
    tools,
    onConfirm: async () => {
      asked++
      return true
    },
  })

  await agent.run('挪 99 号')
  assert.equal(asked, 0)
})

test('确认事件会出现在进度回调里（界面据此弹确认）', async () => {
  const { chat } = scriptedChat([
    callReply(call('c1', 'cad.save_dxf', { path: '/tmp/a.dxf' })),
    textReply('好了'),
  ])
  const events = []
  const agent = createAgent({
    chat,
    tools: needsConfirmation(),
    onConfirm: async () => true,
  })

  await agent.run('存一下', { onEvent: (event) => events.push(event) })
  const kinds = events.map((event) => event.type)
  assert.deepEqual(kinds, ['step', 'confirm', 'tool', 'step', 'assistant'])
  assert.equal(events[1].name, 'cad.save_dxf')
})

/* ────────────────────────────── 上限 ────────────────────────────── */

test('达到上限就停下，并如实说明（不再调用模型）', async () => {
  const { chat, requests } = scriptedChat([callReply(call('c1', 'cad.move', { dx: 1, dy: 0 }))])
  const tools = fakeTools()
  const agent = createAgent({ chat, tools, maxSteps: 2 })

  const result = await agent.run('一直改')
  assert.equal(result.status, 'limit')
  assert.match(result.text, /上限/)
  assert.equal(requests.length, 2)
  assert.equal(tools.calls.length, 2)
})

/* ────────────────────────────── 提示词与工具声明 ────────────────────────────── */

test('系统提示词在最前，历史消息按顺序跟在后面', async () => {
  const { chat, requests } = scriptedChat([textReply('好的')])
  const agent = createAgent({ chat, tools: fakeTools() })

  await agent.run('继续', {
    history: [
      { role: 'user', content: '选中 3 号' },
      { role: 'assistant', content: '已选中。' },
    ],
  })

  const messages = requests[0].messages
  assert.equal(messages[0].role, 'system')
  assert.equal(messages[0].content, DEFAULT_SYSTEM_PROMPT)
  assert.deepEqual(
    messages.slice(1).map((message) => message.content),
    ['选中 3 号', '已选中。', '继续'],
  )
})

test('工具声明按 OpenAI 的 function 形状发出', async () => {
  const { chat, requests } = scriptedChat([textReply('好的')])
  const agent = createAgent({ chat, tools: fakeTools({ names: ['cad.get_state'] }) })

  await agent.run('看看图纸')
  assert.deepEqual(requests[0].tools, [
    {
      type: 'function',
      function: {
        name: 'cad.get_state',
        description: '说明：cad.get_state',
        parameters: { type: 'object', properties: { dx: { type: 'number' } } },
      },
    },
  ])
})

test('没有工具可用时不发 tools 字段（纯对话）', async () => {
  const { chat, requests } = scriptedChat([textReply('好的')])
  const tools = fakeTools({ names: [] })
  const agent = createAgent({ chat, tools })

  await agent.run('你好')
  assert.equal(requests[0].tools, undefined)
})

/* ────────────────────────────── 进度回调 ────────────────────────────── */

test('onEvent 依次报告 step / tool / assistant', async () => {
  const { chat } = scriptedChat([
    callReply(call('c1', 'cad.move', { dx: 1, dy: 0 })),
    textReply('完成了'),
  ])
  const events = []
  const agent = createAgent({ chat, tools: fakeTools() })

  await agent.run('右移', { onEvent: (event) => events.push(event) })

  assert.deepEqual(
    events.map((event) => event.type),
    ['step', 'tool', 'step', 'assistant'],
  )
  assert.equal(events[1].name, 'cad.move')
  assert.equal(events[1].ok, true)
  assert.equal(events[1].message, 'cad.move 完成')
  assert.equal(events[3].text, '完成了')
})

/* ────────────────────────────── 构造校验 ────────────────────────────── */

test('缺少 chat 或工具入口时直接失败，而不是静默空转', () => {
  assert.throws(() => createAgent({ tools: fakeTools() }), /chat 函数/)
  assert.throws(() => createAgent({ chat: async () => textReply('x') }), /工具入口/)
  assert.throws(() => createAgent({ chat: async () => textReply('x'), tools: {} }), /工具入口/)
})
