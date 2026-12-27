/**
 * AI 面板的 L2 项目确认接线（ADR-0084）。
 *
 * 用面板测试同一份 DOM 替身与离线 fetch，验证宿主 `confirmDialog` 真的被调用、
 * 用户拒绝时不执行，以及确认框展示项目、工具名与说明。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createAssistantPanel } from '../panel.js'
import {
  createStubDocument,
  findByClass,
  findByTag,
  flush,
} from './dom-stub.js'

const textReply = (text) => ({ message: { role: 'assistant', content: text } })
const toolReply = (name, args = {}) => ({
  message: {
    role: 'assistant',
    content: null,
    tool_calls: [
      {
        id: 'c1',
        type: 'function',
        function: { name, arguments: JSON.stringify(args) },
      },
    ],
  },
})

function createMemoryStorage() {
  const values = new Map()
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
  }
}

function fakeTools() {
  const calls = []
  const declarations = [
    {
      name: 'file.list',
      description: '列出当前项目目录',
      impact: 'read',
      parameters: {},
    },
  ]
  return {
    calls,
    list: () => declarations,
    functions: () =>
      declarations.map((entry) => ({
        name: entry.name,
        description: entry.description,
        parameters: { type: 'object', properties: {} },
      })),
    async call(name, args, options) {
      calls.push({ name, args, options })
      return { ok: true, value: { entries: [] }, content: [{ type: 'text', text: '已列出' }] }
    },
  }
}

function mountPanel(options) {
  const document = createStubDocument()
  const container = document.createElement('div')
  const panel = createAssistantPanel({
    readStatus: async () => null,
    fetch: () => Promise.reject(new Error('离线（测试不联网）')),
    storage: createMemoryStorage(),
    ...options,
  })
  const unmount = panel.mount(container, {
    workspaceId: null,
    flash: () => {},
    region: () => {
      throw new Error('AI 面板没有声明区域')
    },
    setData: () => {},
  })
  return { container, unmount }
}

async function submit(container, text) {
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  input.value = text
  form.dispatch('submit')
  await flush()
  await flush()
}

test('L2：面板调用宿主确认框；允许后执行项目工具并带 confirmed', async () => {
  const tools = fakeTools()
  const confirmations = []
  let steps = 0
  const { container, unmount } = mountPanel({
    streamChat: async () => {
      steps += 1
      return steps === 1 ? toolReply('file_list') : textReply('已列出。')
    },
    getTools: () => tools,
    getPermissionLevel: () => 'project',
    getWorkspace: () => ({ id: 'p1', name: '项目一' }),
    confirmDialog: async (options) => {
      confirmations.push(options)
      return true
    },
  })
  await submit(container, '列出项目文件')
  assert.equal(confirmations.length, 1)
  assert.match(confirmations[0].title, /允许 AI 执行项目操作/)
  assert.match(confirmations[0].message, /file\.list/)
  assert.match(confirmations[0].message, /项目一/)
  assert.match(confirmations[0].detail, /列出当前项目目录/)
  assert.equal(confirmations[0].confirmLabel, '允许本次')
  assert.equal(confirmations[0].cancelLabel, '拒绝')
  assert.equal(tools.calls.length, 1)
  assert.deepEqual(tools.calls[0].options, { confirmed: true })
  assert.equal(steps, 2)
  unmount()
})

test('L2：用户拒绝后不调用项目工具', async () => {
  const tools = fakeTools()
  let confirmations = 0
  let steps = 0
  const { container, unmount } = mountPanel({
    streamChat: async () => {
      steps += 1
      return steps === 1 ? toolReply('file_list') : textReply('已取消。')
    },
    getTools: () => tools,
    getPermissionLevel: () => 'project',
    getWorkspace: () => ({ id: 'p1', name: '项目一' }),
    confirmDialog: async () => {
      confirmations += 1
      return false
    },
  })
  await submit(container, '列出项目文件')
  assert.equal(confirmations, 1)
  assert.equal(tools.calls.length, 0)
  assert.equal(steps, 2)
  unmount()
})
