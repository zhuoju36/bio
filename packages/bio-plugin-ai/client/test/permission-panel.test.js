/**
 * AI 面板的 L2 项目审批卡（ADR-0084）。
 *
 * 用面板测试同一份 DOM 替身与离线 fetch，验证：
 *  - 审批以对话内卡片呈现，不再依赖宿主模态框；
 *  - 允许一次后执行项目工具并带 confirmed，拒绝后不执行；
 *  - Enter 允许、Escape 拒绝，等待期间输入框锁定；
 *  - 权限降级与卸载时待审批请求 fail-closed 并清理卡片。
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

function fakeTools(extra = []) {
  const calls = []
  const declarations = [
    {
      name: 'file.list',
      description: '列出当前项目目录',
      impact: 'read',
      parameters: {},
    },
    ...extra,
  ]
  return {
    calls,
    list: () => declarations,
    functions: () =>
      declarations.map((entry) => ({
        name: entry.name,
        description: entry.description,
        parameters: entry.parameters ?? { type: 'object', properties: {} },
      })),
    async call(name, args, options) {
      calls.push({ name, args, options })
      return { ok: true, value: { entries: [] }, content: [{ type: 'text', text: '已执行' }] }
    },
  }
}

function fakePermissionManager({ level = 'project' } = {}) {
  const state = {
    loaded: true,
    projectId: 'p1',
    kind: 'project',
    level,
    canSetLevel: true,
    persisted: true,
    saving: false,
  }
  const listeners = new Set()
  return {
    state,
    snapshot: () => ({ ...state }),
    getLevel: () => state.level,
    subscribe(handler) {
      listeners.add(handler)
      return () => listeners.delete(handler)
    },
    downgrade(next) {
      state.level = next
      for (const listener of [...listeners]) listener({ ...state })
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
  return { container, unmount, document }
}

async function submit(container, text) {
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  input.value = text
  form.dispatch('submit')
  await flush()
  await flush()
}

function approvalCard(container) {
  return findByClass(container, 'bio-ai-approval')[0]
}

function approvalButton(card, act) {
  return findByTag(card, 'button').find((button) => button.dataset['act'] === act)
}

test('L2：审批卡出现在对话内；允许一次后只执行本次并带 confirmed', async () => {
  const tools = fakeTools()
  let steps = 0
  const { container, unmount } = mountPanel({
    streamChat: async () => {
      steps += 1
      return steps === 1 ? toolReply('file_list') : textReply('已列出。')
    },
    getTools: () => tools,
    getPermissionLevel: () => 'project',
    getWorkspace: () => ({ id: 'p1', name: '项目一' }),
  })
  await submit(container, '列出项目文件')
  const card = approvalCard(container)
  assert.ok(card, '对话内应出现审批卡')
  assert.equal(card.dataset['role'], 'ai-approval')
  assert.match(card.textContent, /等待审批/)
  assert.match(card.textContent, /允许 AI 执行项目操作/)
  assert.match(card.textContent, /AI 请求执行 file\.list（项目：项目一）/)
  assert.match(card.textContent, /列出当前项目目录/)
  assert.match(card.textContent, /需要逐次确认/)
  const input = findByClass(container, 'bio-ai-input')[0]
  assert.equal(input.disabled, true, '等待审批时输入框应锁定')
  assert.equal(tools.calls.length, 0, '用户决定前不得调用项目工具')

  const allow = approvalButton(card, 'ai-permission-allow')
  const deny = approvalButton(card, 'ai-permission-deny')
  assert.equal(allow.textContent, '允许一次')
  assert.equal(deny.textContent, '拒绝')
  allow.dispatch('click')
  assert.equal(approvalCard(container), undefined, '作出决定后卡片收起')
  assert.equal(input.disabled, false, '决定后输入框恢复')

  await flush()
  await flush()
  assert.equal(tools.calls.length, 1, '只执行一次')
  assert.deepEqual(tools.calls[0].options, { confirmed: true })
  assert.equal(steps, 2)
  assert.match(container.textContent, /已允许本次项目操作：file\.list/)
  unmount()
})

test('L2：用户拒绝后不调用项目工具', async () => {
  const tools = fakeTools()
  let steps = 0
  const { container, unmount } = mountPanel({
    streamChat: async () => {
      steps += 1
      return steps === 1 ? toolReply('file_list') : textReply('已取消。')
    },
    getTools: () => tools,
    getPermissionLevel: () => 'project',
    getWorkspace: () => ({ id: 'p1', name: '项目一' }),
  })
  await submit(container, '列出项目文件')
  const card = approvalCard(container)
  assert.ok(card)
  approvalButton(card, 'ai-permission-deny').dispatch('click')
  assert.equal(approvalCard(container), undefined)
  await flush()
  await flush()
  assert.equal(tools.calls.length, 0)
  assert.equal(steps, 2)
  assert.match(container.textContent, /已拒绝本次项目操作：file\.list/)
  unmount()
})

test('L2：Enter 允许一次；审批卡展示工具说明与参数摘要', async () => {
  const tools = fakeTools([
    {
      name: 'file.write',
      description: '写入项目文件',
      impact: 'irreversible',
      parameters: {},
    },
  ])
  let steps = 0
  const { container, unmount, document } = mountPanel({
    streamChat: async () => {
      steps += 1
      return steps === 1
        ? toolReply('file_write', { path: 'notes/a.md', content: 'hello' })
        : textReply('已写入。')
    },
    getTools: () => tools,
    getPermissionLevel: () => 'project',
    getWorkspace: () => ({ id: 'p1', name: '项目一' }),
  })
  await submit(container, '写入文件')
  const card = approvalCard(container)
  assert.ok(card)
  assert.match(card.textContent, /写入项目文件/)
  assert.match(card.textContent, /notes\/a\.md/)
  assert.match(card.textContent, /此操作会写盘或覆盖文件，不能撤销/)
  assert.equal(document.activeElement, card, '审批卡应获得焦点以便键盘操作')

  card.dispatch('keydown', { key: 'Enter', target: card })
  assert.equal(approvalCard(container), undefined)
  await flush()
  await flush()
  assert.equal(tools.calls.length, 1)
  assert.deepEqual(tools.calls[0].options, { confirmed: true })
  assert.equal(steps, 2)
  unmount()
})

test('L2：Escape 拒绝当前项目操作', async () => {
  const tools = fakeTools()
  let steps = 0
  const { container, unmount } = mountPanel({
    streamChat: async () => {
      steps += 1
      return steps === 1 ? toolReply('file_list') : textReply('已取消。')
    },
    getTools: () => tools,
    getPermissionLevel: () => 'project',
    getWorkspace: () => ({ id: 'p1', name: '项目一' }),
  })
  await submit(container, '列出项目文件')
  const card = approvalCard(container)
  assert.ok(card)
  card.dispatch('keydown', { key: 'Escape', target: card })
  assert.equal(approvalCard(container), undefined)
  await flush()
  await flush()
  assert.equal(tools.calls.length, 0)
  assert.equal(steps, 2)
  assert.match(container.textContent, /已拒绝本次项目操作：file\.list/)
  unmount()
})

test('L2：同轮第二次项目操作重新审批，没有“记住选择”', async () => {
  const tools = fakeTools()
  let steps = 0
  const { container, unmount } = mountPanel({
    streamChat: async () => {
      steps += 1
      return steps <= 2 ? toolReply('file_list') : textReply('两次都完成了。')
    },
    getTools: () => tools,
    getPermissionLevel: () => 'project',
    getWorkspace: () => ({ id: 'p1', name: '项目一' }),
  })
  await submit(container, '连续列出两次')
  const first = approvalCard(container)
  assert.ok(first)
  approvalButton(first, 'ai-permission-allow').dispatch('click')
  await flush()
  await flush()
  const second = approvalCard(container)
  assert.ok(second, '第二次项目操作必须重新出现审批卡')
  assert.equal(tools.calls.length, 1, '第二次审批前只执行第一次')
  approvalButton(second, 'ai-permission-allow').dispatch('click')
  await flush()
  await flush()
  assert.equal(approvalCard(container), undefined)
  assert.equal(tools.calls.length, 2)
  assert.equal(steps, 3)
  unmount()
})

test('L2：权限降级时待审批卡失效，不执行项目工具', async () => {
  const tools = fakeTools()
  const permission = fakePermissionManager({ level: 'project' })
  let steps = 0
  const { container, unmount } = mountPanel({
    streamChat: async () => {
      steps += 1
      return steps === 1 ? toolReply('file_list') : textReply('权限已降低。')
    },
    getTools: () => tools,
    permission,
    getWorkspace: () => ({ id: 'p1', name: '项目一' }),
  })
  await submit(container, '列出项目文件')
  const card = approvalCard(container)
  assert.ok(card)
  permission.downgrade('edit')
  assert.equal(approvalCard(container), undefined, '权限降级应清除旧审批卡')
  await flush()
  await flush()
  assert.equal(tools.calls.length, 0)
  assert.equal(steps, 2)
  unmount()
})

test('L2：卸载时待审批请求 fail-closed，不执行项目工具', async () => {
  const tools = fakeTools()
  let steps = 0
  const { container, unmount } = mountPanel({
    streamChat: async () => {
      steps += 1
      return steps === 1 ? toolReply('file_list') : textReply('已停止。')
    },
    getTools: () => tools,
    getPermissionLevel: () => 'project',
    getWorkspace: () => ({ id: 'p1', name: '项目一' }),
  })
  await submit(container, '列出项目文件')
  assert.ok(approvalCard(container))
  unmount()
  await flush()
  await flush()
  assert.equal(tools.calls.length, 0)
})
