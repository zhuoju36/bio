/**
 * AI 面板的 DOM 测试。
 *
 * 用 `./dom-stub.js` 的最小 DOM 替身，不联网、不启浏览器：
 *
 * - 描述符：`slot === 'ai'`、id 带命名空间（`bio-plugin-ai.assistant`）；
 * - 提案卡：`proposal` 事件后出现，取消/应用后消失；提案阶段工具一次都不调；
 * - 历史召回：输入框为空时 `↑` 填回上一条（跨挂载持久化，最多 50 条）。
 *
 * 面板的依赖（chat / 工具表 / storage / 状态接口 / fetch）全部注入，
 * 所以这些用例跑的是和生产同一份面板代码。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { setLocale, translate } from '../i18n.js'
import { createAssistantPanel } from '../panel.js'
import { ARCH_DOMAIN_PROMPT } from '../prompts/arch-domain.js'
import {
  click,
  collectElements,
  createStubDocument,
  findByClass,
  findByTag,
  flush,
} from './dom-stub.js'

/* ────────────────────────────── 夹具 ────────────────────────────── */

const textReply = (text) => ({ message: { role: 'assistant', content: text } })
const callReply = (...calls) => ({
  message: { role: 'assistant', content: null, tool_calls: calls },
})
const toolCall = (id, name, args) => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
})

/** 按脚本回复的假模型；记录收到的请求。 */
function scriptedChat(replies) {
  const requests = []
  let index = 0
  return {
    requests,
    async chat(request) {
      requests.push(request)
      const reply = replies[Math.min(index, replies.length - 1)]
      index += 1
      return reply
    },
  }
}

/** 假工具表：`list()` 带 impact（与 bio-core 的 ToolDescriptor 同形）。 */
function fakeTools(entries, handler) {
  const calls = []
  return {
    calls,
    list: () =>
      entries.map((entry) => ({
        name: entry.name,
        description: entry.description ?? '',
        impact: entry.impact,
      })),
    functions: () =>
      entries.map((entry) => ({
        name: entry.name,
        description: entry.description ?? '',
        parameters: { type: 'object', properties: {} },
      })),
    call: async (name, args, options) => {
      calls.push({ name, args, options })
      if (handler !== undefined) return handler(name, args, options)
      return { ok: true, value: { changed: true }, content: [{ type: 'text', text: `${name} 完成` }] }
    },
  }
}

function createMemoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial))
  return {
    getItem(key) {
      return values.has(key) ? values.get(key) : null
    },
    setItem(key, value) {
      values.set(key, String(value))
    },
  }
}

/** 默认把 `/api/struct/state` 兜底与状态查询都关掉，测试不碰网络。 */
const offlineFetch = () => Promise.reject(new Error('离线（测试不联网）'))

function mountPanel(options = {}) {
  const document = createStubDocument()
  const container = document.createElement('div')
  const panel = createAssistantPanel({
    readStatus: async () => null,
    fetch: offlineFetch,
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
  return { document, container, panel, unmount }
}

/** 输入一条指令并提交，等异步链路跑完。 */
async function sendCommand(form, input, text) {
  input.value = text
  form.dispatch('submit')
  await flush()
}

/** 手动控制何时返回的假 chat：用来观察"进行中"的界面状态。 */
function deferredReply() {
  let resolve = () => {}
  const promise = new Promise((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

const visibleState = (root) =>
  findByClass(root, 'bio-ai-state').find((node) => !node.className.split(/\s+/).includes('is-hidden'))

const buttonByText = (root, text) =>
  findByTag(root, 'button').find((node) => (node.textContent ?? '').trim() === text)

const buttonIn = (root, act) =>
  collectElements(root, (element) => element.dataset['act'] === act)[0]

const IMAGE_ID = `${'a'.repeat(64)}.png`
const IMAGE_ATTACHMENT = {
  id: IMAGE_ID,
  mime: 'image/png',
  name: 'shot.png',
  size: 123,
  width: 640,
  height: 480,
}
const IMAGE_STATUS = {
  enabled: true,
  maxBytes: 10 * 1024 * 1024,
  maxCount: 4,
  maxDimension: 4096,
  accept: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
}
const imageFile = (overrides = {}) => ({
  name: 'shot.png',
  type: 'image/png',
  size: 123,
  ...overrides,
})
const transferOf = (files) => ({
  files,
  items: files.map((file) => ({
    kind: 'file',
    type: file.type,
    getAsFile: () => file,
  })),
  types: ['Files'],
})

/* ────────────────────────────── 描述符 ────────────────────────────── */

test('描述符：id 带命名空间、占 ai 槽位（不再占右栏第 5 个标签）', () => {
  const panel = createAssistantPanel()
  assert.equal(panel.id, 'bio-plugin-ai.assistant')
  assert.match(panel.id, /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/)
  assert.equal(panel.slot, 'ai')
  assert.equal(panel.icon, '✦')
})

/* ────────────────────────────── 三段布局 ────────────────────────────── */

test('布局（P265/2026-12-15）：输入条保留输入框与发送按钮，其它 chip/状态/斜杠提示移除', async () => {
  const { container } = mountPanel({
    getTools: () => null,
    resolveSource: () => ({
      document: () => ({}),
      result: () => ({ inputHash: '0ee938ff' }),
      derivationFingerprint: 'v27',
    }),
    getWorkspace: () => ({ id: 'demo', name: '门式刚架' }),
    getSelection: () => ({ kind: 'member', id: 2 }),
    storage: createMemoryStorage(),
  })
  await flush()

  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  assert.ok(form, '输入条容器必须存在')
  assert.ok(input, '输入条里必须有自己的输入框')
  assert.equal(input.placeholder, translate('zh-CN', 'ai.input-placeholder'))
  assert.equal(input.getAttribute('aria-label'), translate('zh-CN', 'ai.input-aria'))
  assert.equal(input.getAttribute('role'), 'combobox')
  assert.equal(input.getAttribute('aria-expanded'), 'false')

  // 2026-12-15 用户裁决：输入行右侧恢复常驻发送/停止切换按钮；
  // 图片入口在输入框与语音按钮之间，语音按钮在发送按钮前面；
  // P265 移除的模式/状态按钮与 chip 仍不得恢复。
  const formButtons = findByTag(form, 'button')
  assert.equal(formButtons.length, 3, '输入条应有图片、语音与发送/停止三个按钮')
  const imageButton = formButtons.find((button) => button.dataset['role'] === 'ai-image')
  const voiceButton = formButtons.find((button) => button.dataset['role'] === 'ai-voice')
  const sendButton = formButtons.find((button) => button.dataset['role'] === 'ai-send')
  assert.ok(imageButton, '输入框与语音之间应有图片按钮')
  assert.ok(voiceButton, '发送按钮前应有语音输入按钮')
  assert.ok(sendButton, '输入条应有发送/停止按钮')
  assert.equal(formButtons[0], imageButton, '图片按钮排在语音按钮前面')
  assert.equal(formButtons[1], voiceButton, '语音按钮排在发送按钮前面')
  assert.equal(formButtons[2], sendButton)
  assert.equal(imageButton.textContent, translate('zh-CN', 'ai.image.button'))
  assert.match(imageButton.className, /bio-ai-image-btn/)
  assert.equal(imageButton.disabled, true, '尚未读到图片能力时按钮禁用')
  assert.equal(voiceButton.textContent, translate('zh-CN', 'ai.voice.button'))
  assert.match(voiceButton.className, /bio-ai-voice-btn/)
  assert.equal(voiceButton.disabled, true, '尚未读到语音能力时按钮禁用')
  assert.equal(sendButton.textContent, translate('zh-CN', 'ai.send'), '空闲态显示发送')
  assert.match(sendButton.className, /bio-ai-send-btn/)
  assert.doesNotMatch(sendButton.className, /is-stop/, '空闲态不应是停止样式')
  assert.equal(
    sendButton.getAttribute('aria-label'),
    translate('zh-CN', 'ai.send-aria'),
    '空闲态 aria 说明发送',
  )
  assert.equal(findByClass(form, 'bio-ai-chips').length, 0, '上下文 chip 已移除')
  assert.equal(findByClass(form, 'bio-ai-chip').length, 0, '上下文 chip 已移除')
  assert.equal(findByClass(form, 'bio-ai-state').length, 0, '状态按钮已移除')
  assert.equal(findByClass(form, 'bio-ai-slash').length, 0, '斜杠提示已移除')
  assert.ok(!container.textContent.includes(translate('zh-CN', 'ai.slash-hint')))
  assert.ok(!container.textContent.includes('计划模式'), '输入条不应再出现计划模式按钮文案')

  // 斜杠下拉仍在（隐藏），是输入框的一部分而不是右侧控件。
  const menu = findByClass(container, 'bio-ai-slash-menu')[0]
  assert.ok(menu, '斜杠命令下拉必须存在')
  assert.equal(menu.getAttribute('role'), 'listbox')
  assert.match(menu.className, /is-hidden/)

  // 用户裁决：右侧「本轮上下文 / 可调用工具」整列移除，只保留聊天列。
  assert.deepEqual(findByClass(container, 'bio-ai-ctx'), [], '右侧上下文列必须移除')
  assert.deepEqual(findByClass(container, 'bio-ai-ctx-splitter'), [], '上下文列分隔条必须移除')
  assert.deepEqual(
    collectElements(container, (node) => node.dataset?.['role'] === 'ai-ctx-splitter'),
    [],
    '不再留有任何上下文分隔条入口',
  )
  const chatColumn = findByClass(container, 'bio-ai-chat-column')[0]
  assert.ok(chatColumn, '聊天列必须存在')
  assert.ok(findByClass(chatColumn, 'bio-ai-chat')[0], '聊天区仍在聊天列内')

  // 三段各自的容器
  assert.equal(findByClass(container, 'bio-ai-assistant').length, 1)
  assert.equal(findByClass(container, 'bio-ai-proposal').length, 0, 'P273 不再有提案卡')
  assert.equal(findByClass(container, 'bio-ai-drawer').length, 1)
})

test('移除右侧上下文列后：工作区 / 选择 / 派生 / 结果哈希仍进入 AI 动态上下文', async () => {
  const scripted = scriptedChat([textReply('收到')])
  const { container } = mountPanel({
    chat: scripted.chat,
    resolveSource: () => ({
      document: () => ({}),
      result: () => ({ inputHash: '0ee938ff' }),
      derivationFingerprint: 'v27',
    }),
    getWorkspace: () => ({ id: 'demo', name: '门式刚架' }),
    getSelection: () => ({ kind: 'member', id: 2 }),
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    readStatus: async () => ({ configured: true }),
    storage: createMemoryStorage(),
  })
  await flush()

  assert.deepEqual(findByClass(container, 'bio-ai-ctx'), [], '右侧上下文列必须移除')
  assert.deepEqual(findByClass(container, 'bio-ai-ctx-splitter'), [], '上下文列分隔条必须移除')

  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  await sendCommand(form, input, '看看当前上下文')

  const requestText = scripted.requests[0].messages
    .map((message) => String(message.content ?? ''))
    .join('\n')
  assert.match(requestText, /工作区：门式刚架/, '工作区仍供 AI 使用')
  assert.match(requestText, /当前选择：1 个构件/, '当前选择仍供 AI 使用')
  assert.match(requestText, /派生指纹：v27/, '派生指纹仍供 AI 使用')
  assert.match(requestText, /最近结果：inputHash 0ee938ff/, '结果哈希仍供 AI 使用')
})

test('dock 布局（回归）：抽屉体只保留聊天列，不再读写上下文列宽度', async () => {
  const document = createStubDocument()
  // 替身刻意不实现 classList（面板主路径不该用它）；dock 分支的 `is-dock`
  // 是唯一一处，这里只在本地补一个 add 来让 dock 分支可测，不动 dom-stub。
  const createElement = document.createElement.bind(document)
  document.createElement = (tagName) => {
    const element = createElement(tagName)
    element.classList = {
      add: (...tokens) => {
        const current = element.className.split(/\s+/).filter(Boolean)
        for (const token of tokens) {
          if (!current.includes(token)) current.push(token)
        }
        element.className = current.join(' ')
      },
    }
    return element
  }
  const container = document.createElement('div')
  const widthCalls = []
  const dockContext = {
    isActive: () => true,
    subscribeActive: () => () => {},
    activate: () => {},
    collapse: () => {},
    updateBadge: () => {},
    activity: { setRunning: () => {}, appendCommandMessage: () => {} },
    tabWidth: () => {
      widthCalls.push('tabWidth')
      return 336
    },
    setTabWidth: () => {
      widthCalls.push('setTabWidth')
    },
  }
  const panel = createAssistantPanel({
    dock: true,
    readStatus: async () => null,
    fetch: offlineFetch,
    getTools: () => null,
    storage: createMemoryStorage(),
  })
  const unmount = panel.mount(container, dockContext)
  await flush()

  const body = findByClass(container, 'bio-ai-drawer-body')[0]
  assert.ok(body, 'dock 抽屉体必须存在')
  const children = body.childNodes.filter((node) => node.nodeType === 1)
  assert.deepEqual(
    children.map((node) => node.className),
    ['bio-ai-chat-column'],
    'dock 抽屉体只保留聊天列',
  )
  assert.deepEqual(findByClass(container, 'bio-ai-ctx'), [], 'dock 里不再有右侧上下文列')
  assert.deepEqual(findByClass(container, 'bio-ai-ctx-splitter'), [], 'dock 里不再有分隔条')
  assert.deepEqual(widthCalls, [], '不再读取/持久化 AI 标签的上下文列宽度')
  unmount()
})

test('语言切换：输入框占位 / aria-label 跟着变，不重挂面板', async () => {
  const container = createStubDocument().createElement('div')
  const panel = createAssistantPanel({
    chat: async () => textReply(''),
    getTools: () => ({ tools: [] }),
    getWorkspace: () => ({ id: 'demo', name: '门式刚架' }),
    storage: createMemoryStorage(),
  })
  panel.mount(container)
  await flush()
  const input = findByClass(container, 'bio-ai-input')[0]
  assert.ok(input)
  setLocale('en-US')
  try {
    assert.equal(input.placeholder, translate('en-US', 'ai.input-placeholder'))
    assert.equal(input.getAttribute('aria-label'), translate('en-US', 'ai.input-aria'))
    assert.ok(!findByClass(container, 'bio-ai-chip').length, '切语言后仍不应出现入口 chip')
  } finally {
    setLocale('zh-CN')
  }
  assert.equal(input.placeholder, translate('zh-CN', 'ai.input-placeholder'))
})

test('输入条无右侧控件：工具可用、有选中时也不渲染任何 chip', async () => {
  const { container } = mountPanel({
    getTools: () => fakeTools([{ name: 'struct.model_info', impact: 'read' }]),
    getWorkspace: () => ({ id: 'demo', name: '门式刚架' }),
    getSelection: () => ({ kind: 'member', id: 2 }),
    storage: createMemoryStorage(),
  })
  await flush()
  assert.deepEqual(findByClass(container, 'bio-ai-chip'), [], '入口 chip 已移除')
  assert.deepEqual(findByClass(container, 'bio-ai-chips'), [], 'chip 容器已移除')
})

/* ────────────────────── 斜杠命令（P265） ────────────────────── */

/** 模拟"用户继续输入"：stub 不会因为改 value 自动发 input 事件。 */
function typeInto(input, value) {
  input.value = value
  input.dispatch('input')
}

test('斜杠：首字符 / 立即打开 listbox，继续输入过滤，↑↓ 移动 aria-selected', async () => {
  const { container } = mountPanel({ getTools: () => null, storage: createMemoryStorage() })
  const input = findByClass(container, 'bio-ai-input')[0]
  const menu = findByClass(container, 'bio-ai-slash-menu')[0]
  assert.match(menu.className, /is-hidden/)
  assert.equal(menu.getAttribute('role'), 'listbox')
  assert.equal(input.getAttribute('aria-expanded'), 'false')

  typeInto(input, '/')
  assert.doesNotMatch(menu.className, /is-hidden/, '首字符 / 必须立即打开下拉')
  assert.equal(input.getAttribute('aria-expanded'), 'true')
  const allOptions = findByClass(container, 'bio-ai-slash-option')
  assert.equal(allOptions.length, 6, '/plan /steer /stop /clear /compact /help 六条')
  assert.deepEqual(
    allOptions.map((option) => option.dataset['command']),
    ['/plan', '/steer', '/stop', '/clear', '/compact', '/help'],
  )
  for (const option of allOptions) assert.equal(option.getAttribute('role'), 'option')
  assert.equal(allOptions[0].getAttribute('aria-selected'), 'true')
  assert.equal(input.getAttribute('aria-activedescendant'), allOptions[0].id)

  // 继续输入过滤
  typeInto(input, '/pl')
  const filtered = findByClass(container, 'bio-ai-slash-option')
  assert.equal(filtered.length, 1, '/pl 只匹配 /plan')
  assert.equal(filtered[0].dataset['command'], '/plan')

  // 无匹配时收起下拉，但输入仍保留（不会误发）
  typeInto(input, '/zzz')
  assert.match(menu.className, /is-hidden/)
  assert.equal(input.value, '/zzz')

  // ↑↓ 选择
  typeInto(input, '/')
  input.dispatch('keydown', { key: 'ArrowDown' })
  let options = findByClass(container, 'bio-ai-slash-option')
  assert.equal(options[1].getAttribute('aria-selected'), 'true')
  assert.equal(input.getAttribute('aria-activedescendant'), options[1].id)
  input.dispatch('keydown', { key: 'ArrowUp' })
  options = findByClass(container, 'bio-ai-slash-option')
  assert.equal(options[0].getAttribute('aria-selected'), 'true')
})

test('斜杠：Enter 执行高亮命令（/plan）并清空输入，不把 /plan 发给模型', async () => {
  const requests = []
  const { container } = mountPanel({
    chat: async (request) => {
      requests.push(request)
      return textReply('不该收到 /plan')
    },
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    readStatus: async () => ({ configured: true }),
    storage: createMemoryStorage(),
  })
  const input = findByClass(container, 'bio-ai-input')[0]
  const menu = findByClass(container, 'bio-ai-slash-menu')[0]
  typeInto(input, '/pl')
  input.dispatch('keydown', { key: 'Enter' })
  await flush()

  assert.equal(requests.length, 0, '斜杠命令绝不进入模型上下文')
  assert.match(menu.className, /is-hidden/)
  assert.equal(input.value, '')
  assert.equal(input.dataset['planMode'], 'on')
  assert.match(container.textContent, /计划模式已开启/)
  assert.ok(!findByClass(container, 'bio-ai-chat')[0].textContent.includes('/pl'), '命令文本不写进对话')
})

test('斜杠：/steer 切换入队模式，/help 列出全部命令', async () => {
  const requests = []
  const { container } = mountPanel({
    chat: async (request) => {
      requests.push(request)
      return textReply('ok')
    },
    getTools: () => null,
    storage: createMemoryStorage(),
  })
  const input = findByClass(container, 'bio-ai-input')[0]
  typeInto(input, '/steer')
  input.dispatch('keydown', { key: 'Enter' })
  await flush()
  assert.equal(input.dataset['queueMode'], 'steer')
  assert.match(container.textContent, /入队模式：下一步注入/)
  // 再切换回默认
  typeInto(input, '/steer')
  input.dispatch('keydown', { key: 'Enter' })
  await flush()
  assert.equal(input.dataset['queueMode'], 'followup')

  typeInto(input, '/help')
  input.dispatch('keydown', { key: 'Enter' })
  await flush()
  assert.match(container.textContent, /\/plan 计划模式/)
  assert.match(container.textContent, /\/stop 停止/)
  assert.match(container.textContent, /\/clear 清空/)
  assert.match(container.textContent, /Esc 只关下拉/)
  assert.equal(requests.length, 0, '控制命令不产生模型调用')
})

test('斜杠：Esc 只关下拉，不收起抽屉、不取消 turn', async () => {
  const pending = deferredReply()
  const { container } = mountPanel({
    chat: () => pending.promise,
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    readStatus: async () => ({ configured: true }),
    storage: createMemoryStorage(),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  const drawer = findByClass(container, 'bio-ai-drawer')[0]
  input.value = '跑一轮'
  form.dispatch('submit')
  await flush()
  assert.doesNotMatch(drawer.className, /is-hidden/)

  typeInto(input, '/')
  const menu = findByClass(container, 'bio-ai-slash-menu')[0]
  assert.doesNotMatch(menu.className, /is-hidden/)
  input.dispatch('keydown', { key: 'Escape' })
  assert.match(menu.className, /is-hidden/, 'Esc 关闭下拉')
  assert.doesNotMatch(drawer.className, /is-hidden/, 'Esc 不应顺手收起抽屉')
  assert.ok(!container.textContent.includes('已停止'), 'Esc 不应取消 turn')
  assert.equal(input.value, '/', 'Esc 只关下拉，不清输入')

  pending.resolve(textReply('跑完了'))
  await flush()
  await flush()
  assert.ok(container.textContent.includes('跑完了'), 'turn 继续跑完')
})

test('斜杠：/clear 清空对话与队列；未知命令给提示且不发送', async () => {
  const requests = []
  const { chat } = scriptedChat([textReply('第一轮完成'), textReply('第二轮完成')])
  const { container } = mountPanel({
    chat: async (request) => {
      requests.push(request)
      return chat(request)
    },
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    readStatus: async () => ({ configured: true }),
    storage: createMemoryStorage(),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  await sendCommand(form, input, '帮我读一下')
  assert.ok(findByClass(container, 'bio-ai-msg').length > 0)

  typeInto(input, '/clear')
  input.dispatch('keydown', { key: 'Enter' })
  await flush()
  assert.equal(findByClass(container, 'bio-ai-msg').length, 0, '对话区必须清空')
  assert.equal(findByClass(container, 'bio-ai-queue-item').length, 0, '队列也要清空')
  assert.equal(input.value, '')

  const before = requests.length
  typeInto(input, '/nope')
  input.dispatch('keydown', { key: 'Enter' })
  await flush()
  assert.match(container.textContent, /未知命令/)
  assert.equal(input.value, '', '未知命令被吞掉，不留在输入框里误发')
  assert.equal(requests.length, before, '未知命令没有发给模型')
})

/* ────────────────────────────── 状态栏 ────────────────────────────── */

test('状态：有 key 时显示「服务商 · 模型」，缺 key 时仍提示未配置', async () => {
  const deepseek = mountPanel({
    readStatus: async () => ({
      configured: true,
      provider: 'deepseek',
      providerLabel: 'DeepSeek',
      model: 'deepseek-flash',
    }),
  })
  await flush()
  assert.equal(
    findByClass(deepseek.container, 'bio-ai-model')[0].textContent,
    'DeepSeek · deepseek-flash',
  )
  deepseek.unmount()

  const kimi = mountPanel({
    readStatus: async () => ({
      configured: true,
      provider: 'kimi',
      providerLabel: 'Kimi',
      model: 'kimi-k3.1-pro',
    }),
  })
  await flush()
  assert.equal(findByClass(kimi.container, 'bio-ai-model')[0].textContent, 'Kimi · kimi-k3.1-pro')
  kimi.unmount()

  // 没有 provider 字段的旧状态 / 未配置 key 都按原来的提示走。
  const legacy = mountPanel({
    readStatus: async () => ({ configured: true, model: 'deepseek-chat' }),
  })
  await flush()
  assert.equal(findByClass(legacy.container, 'bio-ai-model')[0].textContent, '模型：deepseek-chat')
  legacy.unmount()

  const missing = mountPanel({
    readStatus: async () => ({ configured: false, provider: 'kimi', model: 'kimi-k3.1-pro' }),
  })
  await flush()
  const missingLabel = findByClass(missing.container, 'bio-ai-model')[0]
  assert.equal(missingLabel.textContent, translate('zh-CN', 'ai.status.unconfigured'))
  assert.match(missingLabel.textContent, /未配置 API Key/, '无 key 时正文必须点明原因')
  assert.match(missingLabel.textContent, /设置/, '无 key 时正文给出可操作入口（去设置）')
  assert.equal(missingLabel.title, translate('zh-CN', 'ai.status.unconfigured-hint'))
  missing.unmount()
})

test('设置保存后：监听 bio:settings-changed 重读状态，不需要刷新页面', async () => {
  const events = new EventTarget()
  const statuses = [
    {
      configured: true,
      provider: 'deepseek',
      providerLabel: 'DeepSeek',
      model: 'deepseek-flash',
    },
    {
      configured: false,
      provider: 'deepseek',
      providerLabel: 'DeepSeek',
      model: 'deepseek-flash',
    },
  ]
  let calls = 0
  const { container, unmount } = mountPanel({
    events,
    readStatus: async () => statuses[Math.min(calls++, statuses.length - 1)],
  })
  await flush()
  const label = () => findByClass(container, 'bio-ai-model')[0]

  assert.equal(label().textContent, 'DeepSeek · deepseek-flash')
  const callsBefore = calls

  // 设置页保存成功会派发这个事件（同一个 window）
  events.dispatchEvent(new Event('bio:settings-changed'))
  await flush()

  assert.ok(calls > callsBefore, '事件后应重新读 /api/ai/status，而不是沿用挂载时的快照')
  assert.equal(label().textContent, translate('zh-CN', 'ai.status.unconfigured'))

  // 卸载后不再响应（不把监听留给下一个面板）
  unmount()
  const callsAfterUnmount = calls
  events.dispatchEvent(new Event('bio:settings-changed'))
  await flush()
  assert.equal(calls, callsAfterUnmount, '卸载后不该再发状态请求')
})

test('模型选择器：会话覆盖显示在脚注并驱动上下文窗口；改模型成功后标签与窗口同步', async () => {
  const requested = []
  const fetchStub = async (url) => {
    requested.push(String(url))
    if (String(url).startsWith('/api/ai/models')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          provider: 'deepseek',
          providerLabel: 'DeepSeek',
          model: 'deepseek-flash',
          models: [
            {
              id: 'deepseek-flash',
              name: 'DeepSeek Flash',
              contextWindow: 1000000,
              reasoningEfforts: ['high', 'max'],
              defaultReasoningEffort: 'high',
            },
            {
              id: 'deepseek-v4-pro',
              name: 'DeepSeek V4 Pro',
              contextWindow: 2000000,
              reasoningEfforts: ['high', 'max'],
              defaultReasoningEffort: 'high',
            },
          ],
        }),
      }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  let selection = {
    provider: 'deepseek',
    model: 'deepseek-v4-pro',
    reasoningEffort: 'max',
  }
  const snapshotOf = () => ({ id: 's-model-0001', modelSelection: selection, messages: [] })
  const savedSelections = []
  const session = {
    id: 's-model-0001',
    projectId: null,
    get snapshot() {
      return snapshotOf()
    },
    async restoreCurrent() {
      return snapshotOf()
    },
    async ensure() {
      return snapshotOf()
    },
    async selectModel(next) {
      savedSelections.push(next)
      selection =
        next === null
          ? null
          : {
              provider: next.provider,
              model: next.model,
              ...(next.reasoningEffort === undefined
                ? {}
                : { reasoningEffort: next.reasoningEffort }),
            }
      return { ok: true, session: snapshotOf() }
    },
    reset() {
      return Promise.resolve()
    },
    setProject() {},
  }
  const { container, document, unmount } = mountPanel({
    fetch: fetchStub,
    session,
    getTools: () => null,
    readStatus: async () => ({
      configured: true,
      provider: 'deepseek',
      providerLabel: 'DeepSeek',
      model: 'deepseek-flash',
      reasoningEffort: '',
      contextWindow: 1048576,
    }),
  })
  await flush()
  await flush()

  const label = () => findByClass(container, 'bio-ai-model')[0]
  assert.equal(label().textContent, 'DeepSeek · DeepSeek V4 Pro · max')
  const meter = () => findByClass(container, 'bio-ai-context-meter')[0]
  assert.match(meter().textContent, /\/ 2,000,000 tokens/u, '上下文窗口应取所选模型的目录元数据')

  click(label())
  const popover = findByClass(document.body, 'bio-ai-model-popover')[0]
  assert.ok(popover, 'popover 挂在 body')
  assert.doesNotMatch(popover.className, /is-hidden/u)
  click(findByClass(popover, 'bio-ai-model-cell')[0])
  const v4 = findByClass(popover, 'bio-ai-model-option').find((option) =>
    option.textContent.includes('DeepSeek V4 Pro'),
  )
  assert.equal(v4.getAttribute('aria-checked'), 'true')
  click(
    findByClass(popover, 'bio-ai-model-option').find((option) =>
      option.textContent.includes('DeepSeek Flash'),
    ),
  )
  await flush()
  assert.deepEqual(savedSelections, [{ provider: 'deepseek', model: 'deepseek-flash' }])
  assert.equal(label().textContent, 'DeepSeek · DeepSeek Flash · high')
  assert.match(meter().textContent, /\/ 1,000,000 tokens/u)
  assert.match(popover.className, /is-hidden/u)
  unmount()
})

/* ────────────────────────────── 提案卡 ────────────────────────────── */

test('自动应用（P273）：写工具直接执行，没有提案卡/确认按钮，摘要进对话', async () => {
  const tools = fakeTools([{ name: 'struct.update_member', impact: 'reversible' }])
  const { chat } = scriptedChat([
    callReply(toolCall('c1', 'struct.update_member', { memberId: 2, material: 'C40' })),
    textReply('已把 1 个构件的材料改为 C40。'),
  ])
  const { container } = mountPanel({
    chat,
    getTools: () => tools,
    storage: createMemoryStorage(),
  })

  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  await sendCommand(form, input, '把 2 号柱材料改成 C40')

  assert.equal(findByClass(container, 'bio-ai-proposal').length, 0, '没有提案卡')
  assert.equal(findByClass(container, 'bio-ai-confirm').length, 0, '没有确认气泡')
  assert.equal(findByClass(container, 'bio-ai-tool').length, 0, '不画逐个工具卡')
  assert.equal(tools.calls.length, 1, '写工具在第一步就执行')
  assert.deepEqual(tools.calls[0].options, { confirmed: true })
  assert.match(container.textContent, /已把 1 个构件的材料改为 C40。/)
})

test('自动应用（P273）：写工具失败也不生成提案/确认，错误回给模型', async () => {
  const tools = fakeTools([{ name: 'struct.update_member', impact: 'reversible' }])
  tools.call = async (name, args, options) => {
    tools.calls.push({ name, args, options })
    return { ok: false, error: '构件不存在：2' }
  }
  const { chat, requests } = scriptedChat([
    callReply(toolCall('c1', 'struct.update_member', { memberId: 2, material: 'C40' })),
    textReply('构件不存在，请先确认 id。'),
  ])
  const { container } = mountPanel({
    chat,
    getTools: () => tools,
    storage: createMemoryStorage(),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  await sendCommand(form, input, '把 2 号柱材料改成 C40')

  assert.equal(findByClass(container, 'bio-ai-proposal').length, 0)
  assert.equal(findByClass(container, 'bio-ai-confirm').length, 0)
  assert.equal(tools.calls.length, 1)
  const toolMessage = (requests[1]?.messages ?? []).find((message) => message.role === 'tool')
  assert.ok(toolMessage, '失败也要回配对的 tool 消息')
  assert.match(toolMessage.content, /构件不存在/)
  assert.match(container.textContent, /构件不存在，请先确认 id。/)
})

test('轮末摘要：不画工具卡，只显示按对象类型统计的 diff 计数', async () => {
  const tools = fakeTools([{ name: 'cad.create_point', impact: 'reversible' }])
  const documentState = { objects: [], layers: [{ id: 'ly-1', name: '默认图层' }], depth: 0 }
  tools.call = async (name, args, options) => {
    tools.calls.push({ name, args, options })
    documentState.objects = [
      ...documentState.objects,
      { id: `pt-${documentState.objects.length + 1}`, kind: 'point', point: args.point },
    ]
    documentState.depth += 1
    return { ok: true, value: { ok: true }, content: [{ type: 'text', text: '已创建点' }] }
  }
  const { chat } = scriptedChat([
    callReply(toolCall('c1', 'cad.create_point', { point: [0, 0, 0] })),
    textReply('创建了一个点。'),
  ])
  const { container } = mountPanel({
    chat,
    getTools: () => tools,
    getDocument: () => ({
      document: { objects: documentState.objects, layers: documentState.layers },
      history: { depth: documentState.depth, canUndo: documentState.depth > 0 },
    }),
    storage: createMemoryStorage(),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  await sendCommand(form, input, '在原点画一个点')

  assert.equal(findByClass(container, 'bio-ai-tool').length, 0, '不画工具卡')
  const summary = findByClass(container, 'bio-ai-msg').find((row) =>
    row.className.split(/\s+/).includes('is-summary'),
  )
  assert.ok(summary, '轮末必须有摘要行')
  assert.equal(summary.textContent.replace(/^✦/, '').trim(), '已创建：点 1；可用 undo 撤销。')
  assert.doesNotMatch(summary.textContent, /pt-|point|\[0,0,0\]/, '摘要不贴 kind/id/坐标/JSON')
})

/* ────────────────────────────── 无工具 ────────────────────────────── */

test('无工具：不调用模型，也不假装能算（no-tools 走同一条提示）', async () => {
  const { chat, requests } = scriptedChat([textReply('不该被调用')])
  const { container } = mountPanel({
    chat,
    getTools: () => null,
    storage: createMemoryStorage(),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  await sendCommand(form, input, '帮我算一下这条梁')

  assert.equal(requests.length, 0, '没有工具时根本不该请求模型')
  assert.match(container.textContent, /当前 profile 没有可调用的工具/)
  assert.match(container.textContent, /不会假装能算/)
})

/* ────────────────────────────── 发送反馈（P94） ────────────────────────────── */

test('发送：发送按钮空闲显示发送、运行中变停止；Enter 发送，运行中再 Enter 仍按队列语义 followup', async () => {
  const pending = deferredReply()
  const tools = fakeTools([{ name: 'struct.get_document', impact: 'read' }])
  const { container } = mountPanel({
    chat: () => pending.promise,
    getTools: () => tools,
    readStatus: async () => ({ configured: true, provider: 'deepseek', model: 'fake-model' }),
    storage: createMemoryStorage(),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  const drawer = findByClass(container, 'bio-ai-drawer')[0]
  assert.match(drawer.className, /is-hidden/, '初始抽屉是收起的')
  const sendButton = findByTag(form, 'button').find(
    (node) => node.dataset?.['role'] === 'ai-send',
  )
  assert.ok(sendButton, '输入行应有常驻发送/停止按钮')
  assert.equal(sendButton.textContent, translate('zh-CN', 'ai.send'), '空闲显示发送')
  assert.equal(sendButton.dataset['state'], 'send')
  assert.doesNotMatch(sendButton.className, /is-stop/, '空闲不是停止样式')
  assert.equal(sendButton.getAttribute('aria-label'), translate('zh-CN', 'ai.send-aria'))

  input.value = '读取当前结构文档'
  form.dispatch('submit')
  await flush()

  assert.doesNotMatch(drawer.className, /is-hidden/, '发送后抽屉必须自动展开')
  assert.ok(container.textContent.includes('读取当前结构文档'), '用户气泡必须先于回复出现')
  // 2026-12-15 裁决：输入行右侧是常驻发送/停止切换按钮；空闲显示「发送」，
  // 运行中变为「停止」，输入框始终保持可用。
  assert.equal(input.disabled, false, '运行中不能禁用输入框（提交走队列）')
  assert.equal(sendButton.textContent, translate('zh-CN', 'ai.stop'), '运行中按钮显示停止')
  assert.match(sendButton.className, /bio-ai-send-btn is-stop/)
  assert.equal(sendButton.dataset['state'], 'stop')
  assert.equal(
    sendButton.getAttribute('aria-label'),
    translate('zh-CN', 'ai.stop-aria'),
    '运行中 aria 说明停止',
  )
  assert.equal(input.getAttribute('aria-busy'), 'true', '运行中 aria-busy 应可被读屏感知')

  // 运行中再提交：进入队列（默认 followup），而不是被丢弃或并发发送。
  input.value = '顺便读一下结果'
  form.dispatch('submit')
  await flush()
  const queued = findByClass(container, 'bio-ai-queue-item')
  assert.equal(queued.length, 1, '运行中提交必须出现在队列里')
  assert.match(findByClass(container, 'bio-ai-queue-summary')[0].textContent, /排队 1 条/)

  pending.resolve(textReply('已读取：4 个构件。'))
  await flush()
  await flush()
  assert.equal(input.disabled, false, '这一轮结束后输入框恢复可用')
  assert.ok(container.textContent.includes('已读取：4 个构件。'), '助手最终回复必须显示')
  assert.equal(input.getAttribute('aria-busy'), 'false')
  assert.equal(findByClass(container, 'bio-ai-queue-item').length, 0, 'followup 必须被取走并自动发送')
  assert.equal(sendButton.textContent, translate('zh-CN', 'ai.send'), '本轮结束后按钮恢复发送')
  assert.doesNotMatch(sendButton.className, /is-stop/)
})

test('发送按钮：空闲点击输入行右侧按钮走现有发送路径', async () => {
  const scripted = scriptedChat([textReply('收到')])
  const { container } = mountPanel({
    chat: scripted.chat,
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    readStatus: async () => ({ configured: true }),
    storage: createMemoryStorage(),
  })
  const input = findByClass(container, 'bio-ai-input')[0]
  const sendButton = findByClass(container, 'bio-ai-send-btn')[0]
  assert.ok(sendButton, '空闲时发送按钮必须存在')

  input.value = '点击发送'
  sendButton.dispatch('click', {})
  await flush()

  assert.equal(scripted.requests.length, 1, '点击发送按钮必须发起一次模型请求')
  assert.ok(container.textContent.includes('点击发送'), '用户输入进入对话')
})

test('工具成功：不画工具行，只保留助手回复（P273）', async () => {
  const tools = fakeTools([{ name: 'struct.get_document', impact: 'read' }])
  const { chat } = scriptedChat([
    callReply(toolCall('c1', 'struct.get_document', {})),
    textReply('文档读取完成：4 个构件、3 个荷载样式。'),
  ])
  const { container } = mountPanel({
    chat,
    getTools: () => tools,
    readStatus: async () => ({ configured: true }),
    storage: createMemoryStorage(),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  await sendCommand(form, input, '读一下文档')

  assert.equal(findByClass(container, 'bio-ai-tool').length, 0, 'P273 不渲染逐个工具卡/工具事件')
  assert.ok(container.textContent.includes('文档读取完成：4 个构件、3 个荷载样式。'))
  assert.doesNotMatch(findByClass(container, 'bio-ai-drawer')[0].className, /is-hidden/)
})

test('profile：面板把宿主 api.profile 带进系统提示，arch-scheme 选建筑方案段', async () => {
  const tools = fakeTools([{ name: 'cad.get_state', impact: 'read' }])
  const scripted = scriptedChat([textReply('我是建筑方案三维设计助手。')])
  const { container } = mountPanel({
    chat: scripted.chat,
    getTools: () => tools,
    // 宿主 `/api/profile` 的形状：profile.id 嵌套在 profile 下，能力是布尔表。
    getProfile: () => ({
      profile: { id: 'arch-scheme', name: '建筑方案' },
      capabilities: { cad: false, cad3d: true, struct: false, structAnalysis: false, ai: true },
    }),
    readStatus: async () => ({ configured: true }),
    storage: createMemoryStorage(),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  await sendCommand(form, input, '你是谁？能做什么？')

  const system = scripted.requests[0].messages[0].content
  const tail =
    scripted.requests[0].messages.find(
      (message) => message.role === 'user' && String(message.content ?? '').includes('【动态上下文】'),
    )?.content ?? ''
  assert.ok(system.includes(ARCH_DOMAIN_PROMPT), 'arch-scheme 必须注入建筑方案领域段')
  assert.doesNotMatch(system, /结构建模与分析助手/)
  assert.match(tail, /当前 profile：arch-scheme（能力：cad3d、ai）/)
})

test('规则包：发送前拉 /api/ai/rules，按 profile 注入 system（P291）', async () => {
  const requested = []
  const fetchStub = async (url) => {
    requested.push(String(url))
    if (String(url).startsWith('/api/ai/rules')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          profile: 'struct',
          sha: 'rules-sha-1',
          rules: [
            {
              id: 'common',
              profiles: ['*'],
              priority: 10,
              version: '1',
              updated: '2026-11-30',
              body: 'COMMON 规则：先读后写。',
              chars: 13,
              sha256: 'a'.repeat(64),
            },
          ],
          errors: [],
        }),
      }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  const scripted = scriptedChat([textReply('好')])
  const { container } = mountPanel({
    fetch: fetchStub,
    chat: scripted.chat,
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    getProfile: () => ({
      profile: { id: 'struct', name: '结构设计' },
      capabilities: { ai: true, structAnalysis: true },
    }),
    readStatus: async () => ({ configured: true }),
    storage: createMemoryStorage(),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  await sendCommand(form, input, '读一下文档')

  assert.ok(
    requested.some((url) => url === '/api/ai/rules?profile=struct'),
    `应带 profile 拉规则，实际：${requested.join(', ')}`,
  )
  const system = scripted.requests[0].messages[0].content
  assert.match(system, /专业规则包（受信任配置）/)
  assert.match(system, /COMMON 规则：先读后写。/)
})

test('失败：错误原文进红色气泡（不吞错误）', async () => {
  const tools = fakeTools([{ name: 'struct.get_document', impact: 'read' }])
  const { container } = mountPanel({
    chat: async () => {
      throw new Error('AI 代理返回 502：上游模型不可用')
    },
    getTools: () => tools,
    readStatus: async () => ({ configured: true }),
    storage: createMemoryStorage(),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  await sendCommand(form, input, '读一下文档')

  const errorRow = findByClass(container, 'bio-ai-msg').find((row) =>
    row.className.split(/\s+/).includes('is-error'),
  )
  assert.ok(errorRow, '失败必须有红色错误气泡')
  assert.match(errorRow.textContent, /AI 代理返回 502：上游模型不可用/, '错误原文不能被吞')
})

test('无正文：只有工具调用时补「✓ 已完成」，不是发送后没反应', async () => {
  const tools = fakeTools([{ name: 'struct.get_document', impact: 'read' }])
  const { chat } = scriptedChat([callReply(toolCall('c1', 'struct.get_document', {})), textReply('')])
  const { container } = mountPanel({
    chat,
    getTools: () => tools,
    readStatus: async () => ({ configured: true }),
    storage: createMemoryStorage(),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  await sendCommand(form, input, '读一下文档')

  const marker = findByClass(container, 'bio-ai-msg').find((row) =>
    row.className.split(/\s+/).includes('is-done'),
  )
  assert.ok(marker, '模型没写正文时必须出现完成标记')
  assert.match(marker.textContent, /✓ 已完成/)
})

test('Esc：运行中只取消 turn、不收起抽屉，结果仍写入对话', async () => {
  const pending = deferredReply()
  const tools = fakeTools([{ name: 'struct.get_document', impact: 'read' }])
  const { document, container } = mountPanel({
    chat: () => pending.promise,
    getTools: () => tools,
    readStatus: async () => ({ configured: true }),
    storage: createMemoryStorage(),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  const drawer = findByClass(container, 'bio-ai-drawer')[0]
  input.value = '读一下文档'
  form.dispatch('submit')
  await flush()
  assert.doesNotMatch(drawer.className, /is-hidden/)

  // 2026-12-05 裁决：Esc 取消当前操作（停止运行中的 turn），不收起底部栏。
  document.dispatch('keydown', { key: 'Escape' })
  assert.doesNotMatch(drawer.className, /is-hidden/, 'Esc 不应收起抽屉')
  assert.equal(findByClass(container, 'bio-ai-state').length, 0, '不再有折叠条状态按钮')

  pending.resolve(textReply('读完了。'))
  await flush()
  // Esc 取消 turn 后，迟到的回复应被丢弃（不写入对话），抽屉保持可见。
  assert.doesNotMatch(drawer.className, /is-hidden/, '结果不应把抽屉收起')
  assert.ok(!container.textContent.includes('读完了。'), '已取消的 turn 不应再写入回复')
  assert.match(container.textContent, /已停止/, '应给出停止回执')

  // 再发一轮确认状态可继续使用。
  input.value = '再读一次'
  form.dispatch('submit')
  await flush()
  assert.doesNotMatch(drawer.className, /is-hidden/)
})

test('未配置：不发 chat 请求；抽屉给出可操作文案与「去设置」入口', async () => {
  const requests = []
  const opened = []
  const tools = fakeTools([{ name: 'struct.get_document', impact: 'read' }])
  const { container } = mountPanel({
    chat: async (request) => {
      requests.push(request)
      return textReply('不该被调用')
    },
    getTools: () => tools,
    readStatus: async () => ({ configured: false, provider: 'deepseek', model: 'deepseek-flash' }),
    openSettings: (sectionId) => opened.push(sectionId),
    storage: createMemoryStorage(),
  })
  // 挂载时的状态读取与发送前的探测要分开计：这里只关心"有没有发 chat"
  await flush()
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  input.value = '帮我算一下'
  form.dispatch('submit')
  await flush()

  assert.equal(requests.length, 0, '未配置时不能发注定 502 的请求')
  assert.doesNotMatch(findByClass(container, 'bio-ai-drawer')[0].className, /is-hidden/)
  assert.match(container.textContent, /AI 未配置/)
  assert.match(container.textContent, /设置 → AI 助手/)
  assert.equal(input.value, '帮我算一下', '原文保留，配好 Key 后可直接重发')

  const settingsButton = buttonByText(container, translate('zh-CN', 'ai.send.open-settings'))
  assert.ok(settingsButton, '有 openSettings 能力时必须给真按钮')
  settingsButton.dispatch('click')
  assert.deepEqual(opened, ['plugin.bio-plugin-ai'], '按钮直接打开 AI 设置分区')
  assert.equal(findByClass(container, 'bio-ai-state').length, 0, '失败也不再靠折叠条状态按钮提示')
})

/* ────────────────────────────── 历史召回 ────────────────────────────── */

test('历史：↑/↓ 在输入框为空时召回上一条/下一条命令（最多 50 条，跨挂载持久化）', async () => {
  const storage = createMemoryStorage()
  const tools = fakeTools([{ name: 'struct.query_result', impact: 'read' }])
  const { chat } = scriptedChat([textReply('第一次完成'), textReply('第二次完成')])
  const mounted = mountPanel({ chat, getTools: () => tools, storage })
  const form = findByTag(mounted.container, 'form')[0]
  const input = findByClass(mounted.container, 'bio-ai-input')[0]

  await sendCommand(form, input, '第一条')
  await sendCommand(form, input, '第二条')
  input.value = ''

  input.dispatch('keydown', { key: 'ArrowUp' })
  assert.equal(input.value, '第二条')
  input.dispatch('keydown', { key: 'ArrowUp' })
  assert.equal(input.value, '第一条')
  input.dispatch('keydown', { key: 'ArrowDown' })
  assert.equal(input.value, '第二条')
  input.dispatch('keydown', { key: 'ArrowDown' })
  assert.equal(input.value, '', '越过最后一条回到召回前的空草稿')

  // 卸载再挂载（同一份 storage）：历史还在，且没超过 50 条
  mounted.unmount()
  const remounted = mountPanel({ chat, getTools: () => tools, storage })
  const inputAgain = findByClass(remounted.container, 'bio-ai-input')[0]
  inputAgain.dispatch('keydown', { key: 'ArrowUp' })
  assert.equal(inputAgain.value, '第二条')

  const saved = JSON.parse(storage.getItem('bio-ai.command-history.v1.default'))
  assert.deepEqual(saved, ['第一条', '第二条'])
  assert.ok(saved.length <= 50)
})

test('命令历史按 profile 隔离（P273）：同一浏览器里两个专业不互相召回', async () => {
  const storage = createMemoryStorage()
  const tools = fakeTools([{ name: 'struct.query_result', impact: 'read' }])
  const { chat } = scriptedChat([textReply('完成')])
  const arch = mountPanel({
    chat,
    getTools: () => tools,
    storage,
    getProfile: () => ({ profile: { id: 'arch-scheme' } }),
  })
  await sendCommand(
    findByTag(arch.container, 'form')[0],
    findByClass(arch.container, 'bio-ai-input')[0],
    'arch 指令',
  )
  arch.unmount()
  assert.deepEqual(
    JSON.parse(storage.getItem('bio-ai.command-history.v1.arch-scheme')),
    ['arch 指令'],
  )
  assert.equal(storage.getItem('bio-ai.command-history.v1.struct'), null)

  const struct = mountPanel({
    chat,
    getTools: () => tools,
    storage,
    getProfile: () => ({ profile: { id: 'struct' } }),
  })
  const structInput = findByClass(struct.container, 'bio-ai-input')[0]
  structInput.dispatch('keydown', { key: 'ArrowUp' })
  assert.equal(structInput.value, '', 'struct 不召回 arch 的指令')
  await sendCommand(findByTag(struct.container, 'form')[0], structInput, 'struct 指令')
  assert.deepEqual(
    JSON.parse(storage.getItem('bio-ai.command-history.v1.struct')),
    ['struct 指令'],
  )
  assert.deepEqual(
    JSON.parse(storage.getItem('bio-ai.command-history.v1.arch-scheme')),
    ['arch 指令'],
  )
})

/* ────────────────────────────── 键盘 ────────────────────────────── */

test('键盘：/ 聚焦输入，Ctrl+L 展开抽屉并聚焦，Esc 不收起抽屉', async () => {
  const { container, document } = mountPanel({
    getTools: () => null,
    storage: createMemoryStorage(),
  })
  const input = findByClass(container, 'bio-ai-input')[0]
  const drawer = findByClass(container, 'bio-ai-drawer')[0]
  assert.match(drawer.className, /is-hidden/)

  document.dispatch('keydown', { key: '/', target: document.body })
  assert.equal(document.activeElement, input, '/ 应聚焦输入框')

  document.dispatch('keydown', { key: 'l', ctrlKey: true, target: input })
  assert.doesNotMatch(drawer.className, /is-hidden/, 'Ctrl+L 应展开抽屉')
  assert.equal(document.activeElement, input)

  document.dispatch('keydown', { key: 'Escape', target: document.body })
  assert.doesNotMatch(drawer.className, /is-hidden/, 'Esc 不应收起底部栏（2026-12-05 裁决）')

  // 焦点在输入框里时 `/` 正常输入，不被抢走
  document.activeElement = input
  const event = document.dispatch('keydown', { key: '/', target: input })
  assert.equal(event.defaultPrevented, undefined, '输入框里的 / 不该被拦截')
})

/* ────────────────────────────── 卸载 ────────────────────────────── */

test('卸载：移除自己创建的 DOM 与 document 监听（不把事件留给下一个面板）', async () => {
  const { container, document, unmount } = mountPanel({
    getTools: () => null,
    storage: createMemoryStorage(),
  })
  assert.equal(container.childNodes.length, 1)
  unmount()
  assert.equal(container.childNodes.length, 0)

  const event = { key: '/', target: document.body }
  document.dispatch('keydown', event)
  // 监听已解除：activeElement 不会被已卸载的面板改掉
  assert.equal(document.activeElement, null)
})

/* ───────────────────── P104：模型锁仍进入 AI 动态上下文 ───────────────────── */

test('上下文数据：模型锁随 struct/lock-changed 刷新并进入 AI 上下文（不再有界面行）', async () => {
  let locked = true
  const handlers = new Map()
  const source = {
    document: () => ({ name: 'demo' }),
    result: () => undefined,
    get locked() {
      return locked
    },
    on(event, handler) {
      handlers.set(event, handler)
      return () => handlers.delete(event)
    },
  }
  const scripted = scriptedChat([textReply('收到'), textReply('收到')])
  const { container, unmount } = mountPanel({
    chat: scripted.chat,
    resolveSource: () => source,
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    readStatus: async () => ({ configured: true }),
  })
  await flush()

  assert.ok(
    handlers.has('struct/lock-changed'),
    'AI 面板必须订阅锁事件，锁态才能随服务端变化（不只首屏）',
  )
  assert.deepEqual(findByClass(container, 'bio-ai-ctx'), [], '模型锁不再有界面行')
  assert.deepEqual(findByClass(container, 'bio-ai-kv'), [], '上下文 kv 行已随右栏移除')

  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  await sendCommand(form, input, '读一下文档')
  const first = scripted.requests[0].messages
    .map((message) => String(message.content ?? ''))
    .join('\n')
  assert.match(first, /模型锁：\*\*已锁定\*\*/, '锁态仍供 AI 使用')

  locked = false
  handlers.get('struct/lock-changed')?.({ locked: false })
  await flush()
  await sendCommand(form, input, '再读一下')
  const second = scripted.requests[1].messages
    .map((message) => String(message.content ?? ''))
    .join('\n')
  assert.match(second, /模型锁：未锁定/, '锁态刷新后进入 AI 上下文')
  unmount()
})

/* ────────────────────── P120：停止 / 队列 / 计划 / 恢复 ────────────────────── */

/** 反复 flush 直到条件成立（运行时链路比一次 setImmediate 长）。 */
async function flushUntil(run, label, rounds = 300) {
  for (let index = 0; index < rounds; index += 1) {
    if (run()) return
    await flush()
  }
  throw new Error(`等待超时：${label}`)
}

test('停止：运行中点停止按钮中断 turn，Esc / `/stop` 是同一入口', async () => {
  let aborted = false
  let started = false
  const { container } = mountPanel({
    streamChat: async (_request, { signal, onDelta }) => {
      started = true
      onDelta?.('生成了一半')
      await new Promise((resolve) => {
        if (signal?.aborted === true) resolve()
        else signal?.addEventListener('abort', resolve, { once: true })
      })
      aborted = true
      const error = new Error('已停止')
      error.name = 'AbortError'
      throw error
    },
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    readStatus: async () => ({ configured: true }),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  input.value = '慢慢生成'
  form.dispatch('submit')
  await flushUntil(() => started, '模型调用开始')
  const stopButton = findByTag(form, 'button').find(
    (node) => node.dataset?.['role'] === 'ai-send',
  )
  assert.ok(stopButton, '输入行应常驻发送/停止按钮')
  assert.equal(stopButton.textContent, translate('zh-CN', 'ai.stop'))
  assert.match(stopButton.className, /is-stop/)

  // 点击停止按钮与 /stop 走同一条 stopRun：这里走点击路径。
  stopButton.dispatch('click', {})
  await flushUntil(() => aborted, 'abort 生效')
  await flushUntil(() => container.textContent.includes('已停止'), '停止标注')
  assert.equal(aborted, true, '在途请求必须被 abort')
  assert.match(container.textContent, /已停止/)
  assert.equal(input.value, '', '斜杠命令执行后清空输入框')
  assert.equal(input.disabled, false, '停止后输入框立即可用')
  assert.match(container.textContent, /生成了一半/, '已经显示的增量保留，不被清空')
})

test('队列 UI：模式切换 / 编辑 / 删除 / 置顶都作用在运行时队列上', async () => {
  const pending = deferredReply()
  const { container } = mountPanel({
    chat: () => pending.promise,
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    readStatus: async () => ({ configured: true }),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  input.value = '第一轮'
  form.dispatch('submit')
  await flush()

  for (const text of ['补充一', '补充二', '后续']) {
    input.value = text
    form.dispatch('submit')
    await flush()
  }
  assert.equal(findByClass(container, 'bio-ai-queue-item').length, 3)
  assert.match(findByClass(container, 'bio-ai-queue-summary')[0].textContent, /排队 3 条（0 条下步注入 \/ 3 条结束后发送）/)

  // 把第一条切成 steer：摘要要立刻变成 1 条下步注入
  const firstMode = findByClass(container, 'bio-ai-queue-item')[0].childNodes.find(
    (node) => node.dataset?.['act'] === 'queue-mode',
  )
  click(firstMode)
  await flush()
  assert.match(findByClass(container, 'bio-ai-queue-summary')[0].textContent, /排队 3 条（1 条下步注入 \/ 2 条结束后发送）/)

  // 置顶第二条
  const up = findByClass(container, 'bio-ai-queue-item')[1].childNodes.find(
    (node) => node.dataset?.['act'] === 'queue-up',
  )
  click(up)
  await flush()
  assert.equal(findByClass(container, 'bio-ai-queue-text')[0].value, '补充二')

  // 删除最后一条
  const remove = findByClass(container, 'bio-ai-queue-item')[2].childNodes.find(
    (node) => node.dataset?.['act'] === 'queue-del',
  )
  click(remove)
  await flush()
  assert.equal(findByClass(container, 'bio-ai-queue-item').length, 2)

  pending.resolve(textReply('完成'))
  await flush()
  await flush()
})

test('计划面板：计划模式产出 → reviewer 复核 → 退回（必须写原因）→ 批准执行 → 完成', async () => {
  const plan = {
    goal: '给门式刚架改名',
    assumptions: [],
    risks: [],
    tasks: [
      {
        id: 'T1',
        title: '读取并改名',
        objective: '把 B1 改名',
        dependsOn: [],
        assignee: 'modeler',
        tools: ['struct.update_member'],
        writes: true,
        acceptance: ['B1 名称变为 B1-AI'],
      },
    ],
    budget: { maxSteps: 10, maxMinutes: 5 },
  }
  let reviewRound = 0
  let plannerCalls = 0
  const session = {
    id: 's-plan1234567',
    ensure: async () => null,
    append: async () => null,
    syncMessages: async () => null,
    stop: async () => null,
    plan: async () => ({ ok: true, session: null }),
  }
  const { container } = mountPanel({
    session,
    streamChat: async (request) => {
      const messages = request.messages ?? []
      const key =
        [...messages].reverse().find((message) => message.role === 'user')?.content ?? ''
      if (request.role === 'planner') {
        plannerCalls += 1
        return textReply('```json\n' + JSON.stringify(plan) + '\n```')
      }
      if (request.role === 'reviewer' && key.includes('【计划复核】')) {
        return textReply(JSON.stringify({ verdict: 'pass', findings: [] }))
      }
      if (request.role === 'reviewer' && key.includes('【结果复核】')) {
        reviewRound += 1
        return textReply(JSON.stringify({ verdict: 'pass', findings: [] }))
      }
      if (request.role === 'modeler') {
        return textReply('已改名：B1 → B1-AI。')
      }
      return textReply('未匹配')
    },
    getTools: () =>
      fakeTools(
        [
          { name: 'struct.get_document', impact: 'read' },
          { name: 'struct.update_member', impact: 'reversible' },
        ],
        () => ({ ok: true, value: { changed: 1 }, content: [{ type: 'text', text: '已改名' }] }),
      ),
    readStatus: async () => ({ configured: true }),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]

  // P265：计划模式不再有按钮，改由 `/plan` 切换；执行后写一行提示。
  input.value = '/plan'
  input.dispatch('keydown', { key: 'Enter' })
  await flush()
  assert.match(container.textContent, /计划模式已开启/)
  assert.equal(input.dataset['planMode'], 'on')
  input.value = '给门式刚架改名'
  form.dispatch('submit')

  await flushUntil(
    () =>
      findByClass(container, 'bio-ai-plan-task').length === 1 &&
      findByClass(container, 'bio-ai-plan-review')[0]?.textContent.includes('pass') === true,
    '计划面板与复核结论',
  )
  assert.match(findByClass(container, 'bio-ai-plan-status')[0].textContent, /待审批/)
  assert.match(findByClass(container, 'bio-ai-plan-review')[0].textContent, /reviewer 复核：pass/)
  assert.match(findByClass(container, 'bio-ai-plan-goal')[0].value, /改名/)

  // 退回：空原因被拒绝
  const returnButton = findByTag(container, 'button').find((node) => node.textContent === '退回')
  click(returnButton)
  await flush()
  assert.match(container.textContent, /退回计划必须写原因/)

  const reason = findByClass(container, 'bio-ai-plan-reason')[0]
  reason.value = '补一条验收'
  click(returnButton)
  await flushUntil(() => container.textContent.includes('计划已退回'), '退回标注')
  assert.match(findByClass(container, 'bio-ai-plan-status')[0].textContent, /已退回/)

  // 按退回原因重生成：不是让用户自己重打一遍，planner 必须收到退回原因
  const revise = findByTag(container, 'button').find((node) => node.textContent === '按退回原因重生成')
  click(revise)
  await flushUntil(
    () => findByClass(container, 'bio-ai-plan-status')[0]?.textContent === '待审批',
    '重生成后计划回到待审批',
  )
  assert.equal(plannerCalls, 2)
  assert.match(container.textContent, /按退回原因重生成计划：补一条验收/)
  assert.match(findByClass(container, 'bio-ai-plan-status')[0].textContent, /待审批/)

  const approve = findByTag(container, 'button').find((node) => node.textContent === '批准并执行')
  click(approve)
  await flushUntil(() => container.textContent.includes('计划已完成'), '计划完成')
  assert.equal(reviewRound, 1, '结果复核恰好一轮')
  assert.match(findByClass(container, 'bio-ai-plan-status')[0].textContent, /已完成/)
})

test('刷新恢复：会话快照回放消息 + 计划，并标注上次 turn 被中断', async () => {
  const plan = {
    goal: '被中断的计划',
    assumptions: [],
    risks: [],
    tasks: [
      {
        id: 'T1',
        title: '读取',
        objective: '读取',
        dependsOn: [],
        assignee: 'modeler',
        tools: ['struct.get_document'],
        writes: false,
        acceptance: [],
      },
    ],
    budget: { maxSteps: 10, maxMinutes: 5 },
  }
  const snapshot = {
    id: 's-restore123456',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    status: 'idle',
    interrupted: true,
    messages: [
      { role: 'user', content: '上一轮的指令' },
      { role: 'assistant', content: '上一轮的回复' },
    ],
    plan,
    planStatus: 'halted',
    taskStatus: { T1: 'pending' },
    lastTurn: { id: 'turn-1', status: 'running', startedAt: '2026-01-01T00:00:00.000Z' },
    events: { cursor: 3, trimmedThrough: 0, recent: [] },
  }
  const session = {
    id: snapshot.id,
    ensure: async () => snapshot,
    restore: async () => snapshot,
    append: async () => null,
    syncMessages: async () => null,
    stop: async () => null,
    plan: async () => ({ ok: true, session: snapshot }),
  }
  const { container } = mountPanel({
    session,
    streamChat: async () => textReply('不应调用'),
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    readStatus: async () => ({ configured: true }),
  })
  await flushUntil(() => container.textContent.includes('上次 turn 被中断'), '中断标注')
  assert.match(container.textContent, /上一轮的指令/)
  assert.match(container.textContent, /上一轮的回复/)
  assert.equal(findByClass(container, 'bio-ai-plan-task').length, 1, '计划从快照恢复')
  assert.match(findByClass(container, 'bio-ai-plan-status')[0].textContent, /已停止/)
  const resume = findByTag(container, 'button').find((node) => node.textContent === '继续')
  assert.equal(resume.disabled, false, 'halted 计划可以显式继续')
})

/* ─────────────── P311：输入行重排 + 上下文占用 + /compact ─────────────── */

test('布局（P311）：无 drawer head；输入行为前缀/输入框/发送按钮；占用与模型在脚注行', async () => {
  const { container } = mountPanel({
    getTools: () => null,
    readStatus: async () => ({
      configured: true,
      provider: 'deepseek',
      providerLabel: 'DeepSeek',
      model: 'deepseek-flash',
    }),
    storage: createMemoryStorage(),
  })
  await flush()

  // 1) 旧 head 整行（会话 / 自动应用说明 / 清空 / 收起）全部移除。
  assert.equal(findByClass(container, 'bio-ai-drawer-head').length, 0, '不再有 drawer head')
  assert.equal(findByClass(container, 'bio-ai-legend').length, 0, '不再有自动应用说明行')
  assert.equal(findByClass(container, 'bio-ai-head-btn').length, 0, '不再有清空/收起按钮')
  assert.ok(!container.textContent.includes('● 写操作自动应用'), '旧说明文案不残留')
  assert.ok(!container.textContent.includes('收起 ▾'), '收起按钮文案不残留')

  // 2) 输入行：✦ 前缀 → 输入框 → 图片按钮 → 语音按钮 → 发送/停止按钮 → 斜杠下拉；模型不在输入行。
  const form = findByTag(container, 'form')[0]
  const children = form.childNodes.filter((node) => node.nodeType === 1)
  assert.deepEqual(
    children.map((node) => node.className),
    [
      'bio-ai-sign',
      'bio-ai-input',
      'bio-ai-image-btn',
      'bio-ai-voice-btn',
      'bio-ai-send-btn',
      'bio-ai-slash-menu is-hidden',
    ],
    '输入行的可见顺序：前缀 → 输入框 → 图片 → 语音 → 发送按钮 → 下拉',
  )
  assert.equal(children[0].textContent, '✦', 'AI 四角星前缀')
  assert.deepEqual(findByClass(form, 'bio-ai-model'), [], '输入行不再包含模型')

  // 3) 法律说明改成“/ 前缀 + 复核 + 提供方”的整句。
  const legal = findByClass(container, 'bio-ai-legal-note')[0]
  assert.equal(
    legal.textContent,
    '/显示斜杠命令，AI输出可能错误，需人工复核；对话与图片会发送给模型提供方',
  )

  // 4) 输入框下方脚注行：合规说明 → 上下文占用 → 当前模型（最右）。
  const foot = findByClass(container, 'bio-ai-input-foot')[0]
  assert.ok(foot, '输入框下方脚注行必须存在')
  const footChildren = foot.childNodes.filter((node) => node.nodeType === 1)
  assert.deepEqual(
    footChildren.map((node) => node.className),
    ['bio-ai-legal-note', 'bio-ai-context-meter', 'bio-ai-model'],
    '脚注行顺序：合规说明 → 上下文占用 → 当前模型',
  )
  const meter = findByClass(container, 'bio-ai-context-meter')[0]
  assert.ok(meter, '上下文占用必须存在')
  assert.match(meter.textContent, /^[\d.]+k? \/ 24k · \d+%$/, `格式 12.3k / 24k · 51%：${meter.textContent}`)
  assert.match(meter.title, /上下文占用 \d+ 字符（system \d+ \+ 历史 \d+）/, '标题说明字符口径的构成')
  assert.match(meter.title, /不是 tokenizer/, '不把字符估算冒充 tokenizer')
  const model = findByClass(foot, 'bio-ai-model')[0]
  assert.ok(model, '模型必须位于脚注行')
  assert.equal(model.textContent, 'DeepSeek · deepseek-flash', '模型信息在上下文占用右侧')
})

test('P311 脚注上限：/api/ai/status 的 contextWindow 与设置页显示一致（tokens）', async () => {
  const { container } = mountPanel({
    getTools: () => null,
    readStatus: async () => ({
      configured: true,
      provider: 'deepseek',
      providerLabel: 'DeepSeek',
      model: 'deepseek-flash',
      contextWindow: 1048576,
    }),
    storage: createMemoryStorage(),
  })
  await flush()
  const meter = findByClass(container, 'bio-ai-context-meter')[0]
  assert.ok(meter, '上下文占用必须存在')
  assert.match(
    meter.textContent,
    /^[\d,]+ \/ 1,048,576 tokens · \d+%$/,
    `脚注应显示设置里的最大上下文：${meter.textContent}`,
  )
  assert.match(meter.title, /最大上下文 1048576 tokens/)
  assert.match(meter.title, /4194304 字符预算/, 'token 上限与字符预算按同一 4 字符/token 换算')
})

test('P311 /compact：空历史明确提示；超预算后压缩并刷新占用百分比', async () => {
  const { container } = mountPanel({ getTools: () => null, storage: createMemoryStorage() })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  const meter = findByClass(container, 'bio-ai-context-meter')[0]
  const percentOf = () => Number(/(\d+)%/.exec(meter.textContent)?.[1] ?? '0')
  const runCompact = async () => {
    typeInto(input, '/compact')
    input.dispatch('keydown', { key: 'Enter' })
    await flush()
  }

  // 1) 没有历史：给明确提示，不进模型、不改上下文。
  const beforePercent = percentOf()
  await runCompact()
  assert.match(container.textContent, /当前没有可压缩的对话历史/, '无历史必须明确提示')
  assert.equal(percentOf(), beforePercent, '无历史时占用不变')

  // 2) 3 轮 × 约 9k 字符：超过 24k 预算后压缩，丢最旧一轮、保留最近 2 轮。
  for (const prefix of ['a', 'b', 'c']) {
    await sendCommand(form, input, `${prefix}${'x'.repeat(9000)}`)
  }
  const before = percentOf()
  assert.ok(before >= 100, `压缩前应达到/超过 100%：${meter.textContent}`)

  await runCompact()
  assert.match(container.textContent, /已压缩上下文/, '成功时输出压缩结果')
  assert.match(container.textContent, /保留最近 2 轮/)
  assert.match(container.textContent, /压缩 1 轮/)
  assert.match(container.textContent, /条消息/)
  assert.match(container.textContent, /估算 \d+ → \d+ tokens/, '输出估算 tokens 的前后值')
  assert.match(container.textContent, /会话快照已同步/)
  assert.ok(percentOf() < before, `压缩后百分比必须下降：${meter.textContent}`)
})

test('轮级复合撤销按钮：多步写入后点「撤销本轮」一次性回退并保留摘要原句', async () => {
  const stack = []
  const documentState = {
    objects: [],
    layers: [{ id: 'ly-1', name: '默认图层' }],
    depth: 0,
  }
  const source = () => ({
    document: { objects: documentState.objects, layers: documentState.layers },
    history: { depth: documentState.depth, canUndo: documentState.depth > 0 },
    session: {
      undo() {
        const prev = stack.pop()
        if (!prev) return { ok: false }
        documentState.objects = prev.objects
        documentState.depth = prev.depth
        return { ok: true }
      },
    },
  })
  const tools = fakeTools([{ name: 'cad.create_point', impact: 'reversible' }], (name, args) => {
    stack.push({ objects: [...documentState.objects], depth: documentState.depth })
    documentState.objects = [
      ...documentState.objects,
      { id: `pt-${documentState.objects.length + 1}`, kind: 'point', point: args.point },
    ]
    documentState.depth += 1
    return { ok: true, value: { id: `pt-${documentState.objects.length}` }, content: [{ type: 'text', text: '已创建点' }] }
  })
  const chat = scriptedChat([
    callReply(
      toolCall('c1', 'cad_create_point', { point: [0, 0, 0] }),
      toolCall('c2', 'cad_create_point', { point: [2, 0, 0] }),
    ),
    textReply('已创建两个点。'),
  ])
  const { container } = mountPanel({
    chat: chat.chat,
    getTools: () => tools,
    getDocument: source,
    storage: createMemoryStorage(),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  await sendCommand(form, input, '画两个点')

  const summary = findByClass(container, 'bio-ai-msg').find((row) =>
    row.className.split(/\s+/).includes('is-summary'),
  )
  assert.equal(summary.textContent.replace(/^✦/, '').trim(), '已创建：点 2；可用 undo 撤销。')
  const actionRow = findByClass(container, 'bio-ai-turn-actions')[0]
  assert.ok(actionRow, '摘要下方应渲染轮级复合撤销条')
  const undoBtn = findByTag(actionRow, 'button')[0]
  assert.equal(undoBtn.textContent, '撤销本轮 (2 步)')

  click(undoBtn)
  await flush()
  assert.equal(documentState.objects.length, 0, '点击一次应回退本轮全部 2 步写入')
  assert.equal(documentState.depth, 0)
  assert.match(container.textContent, /已撤销本轮 2 步修改/)
})

test('/compact 接入模型语义摘要（失败自动回退，成功附语义标注）', async () => {
  const summarizeRequests = []
  const chat = async (request) => {
    const sys = request.messages?.[0]?.content ?? ''
    if (sys.includes('工程对话上下文压缩助手')) {
      summarizeRequests.push(request)
      return textReply('已完成截面 H400x200 建库与恒载工况 DEAD 分配。')
    }
    return textReply('好')
  }
  const { container } = mountPanel({
    chat,
    getTools: () => null,
    readStatus: async () => ({ configured: true }),
    storage: createMemoryStorage(),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  for (const prefix of ['p', 'q', 'r']) {
    await sendCommand(form, input, `${prefix}${'x'.repeat(9000)}`)
  }
  typeInto(input, '/compact')
  input.dispatch('keydown', { key: 'Enter' })
  await flush()
  assert.equal(summarizeRequests.length, 1)
  assert.match(container.textContent, /（已生成语义摘要）/)
})

/* ─────────────────── P323：followup 并发 / 撤销按钮绑定 ─────────────────── */

test('P323 followup 启动后 busy 不被外层 finally 误清，/stop 仍能停止在途请求', async () => {
  let calls = 0
  let releaseFirst = () => {}
  let followupSignal = null
  const { container } = mountPanel({
    streamChat: async (request, options = {}) => {
      calls += 1
      if (calls === 1) {
        return new Promise((resolve) => {
          releaseFirst = () => resolve(textReply('第一轮完成。'))
        })
      }
      followupSignal = options.signal
      return new Promise((resolve, reject) => {
        options.signal?.addEventListener(
          'abort',
          () => {
            const error = new Error('已停止')
            error.name = 'AbortError'
            reject(error)
          },
          { once: true },
        )
      })
    },
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    readStatus: async () => ({ configured: true }),
    storage: createMemoryStorage(),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]

  input.value = '第一轮'
  form.dispatch('submit')
  await flush()
  input.value = 'followup 任务'
  form.dispatch('submit')
  await flush()
  assert.equal(findByClass(container, 'bio-ai-queue-item').length, 1, '运行中提交进入 followup 队列')

  releaseFirst()
  await flush()
  await flush()
  assert.equal(calls, 2, 'followup 必须自动开始第二轮')
  assert.equal(
    input.getAttribute('aria-busy'),
    'true',
    'followup 运行中 busy 不能被上一轮 send 的 finally 清成 false',
  )

  // 此时 busy 仍为 true，/stop 必须真的 abort followup 的在途请求。
  input.value = '/stop'
  form.dispatch('submit')
  await flush()
  await flush()
  assert.equal(followupSignal?.aborted, true, '/stop 必须 abort followup 的请求')
  assert.equal(input.getAttribute('aria-busy'), 'false')
  assert.match(container.textContent, /已停止/)
})

test('P323 撤销按钮绑定 turnId：新 turn 开始后旧按钮禁用为「已过期」', async () => {
  // 文档源：每写一次点就压一条 undo。
  const documentState = { objects: [], layers: [{ id: 'ly-1', name: '默认图层' }], depth: 0 }
  const source = () => ({
    document: { objects: documentState.objects, layers: documentState.layers },
    history: { depth: documentState.depth, canUndo: documentState.depth > 0 },
    session: {
      undo() {
        documentState.objects = documentState.objects.slice(0, -1)
        documentState.depth = Math.max(0, documentState.depth - 1)
        return { ok: true }
      },
    },
  })
  const tools = {
    list: () => [
      { name: 'cad.create_point', impact: 'reversible' },
      { name: 'struct.get_document', impact: 'read' },
    ],
    functions: () => [
      { name: 'cad.create_point', description: '', parameters: { type: 'object', properties: {} } },
      { name: 'struct.get_document', description: '', parameters: { type: 'object', properties: {} } },
    ],
    async call(name, args) {
      if (name === 'cad.create_point') {
        documentState.objects = [
          ...documentState.objects,
          { id: `pt-${documentState.objects.length + 1}`, kind: 'point', point: args.point },
        ]
        documentState.depth += 1
        return { ok: true, value: {}, content: [{ type: 'text', text: '已创建点' }] }
      }
      return { ok: true, value: {}, content: [{ type: 'text', text: 'ok' }] }
    },
  }
  let call = 0
  const { container } = mountPanel({
    streamChat: async () => {
      call += 1
      if (call % 2 === 1) return callReply(toolCall(`c${call}`, 'cad.create_point', { point: [call, 0, 0] }))
      return textReply(`完成 ${call}`)
    },
    getTools: () => tools,
    getDocument: source,
    readStatus: async () => ({ configured: true }),
    storage: createMemoryStorage(),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]

  input.value = '第一轮写一个点'
  form.dispatch('submit')
  await flush()
  await flush()
  const firstUndo = findByTag(container, 'button').find((node) => /撤销本轮/.test(node.textContent ?? ''))
  assert.ok(firstUndo, '轮末必须出现撤销按钮')
  assert.equal(firstUndo.disabled, false)

  input.value = '第二轮再写一个点'
  form.dispatch('submit')
  await flush()
  // 新 turn 一开始旧按钮就过期（turn_started 事件同步处理）。
  assert.equal(firstUndo.disabled, true, '旧轮次的撤销按钮必须禁用')
  assert.match(firstUndo.textContent ?? '', /已过期/)

  await flush()
  const undoButtons = findByTag(container, 'button').filter((node) => /撤销本轮/.test(node.textContent ?? ''))
  const fresh = undoButtons.filter((node) => node.disabled !== true)
  assert.equal(fresh.length, 1, '新轮次有自己的撤销按钮')
})

/* ────────────────────── P332：助手气泡按 Markdown 渲染 ────────────────────── */

test('P332：流式期间纯文本，轮末在同一个气泡按 Markdown 重画', async () => {
  const pending = deferredReply()
  const markdown = '## 读取完成\n\n- **4 个**构件\n- `H400`\n\n[报告](https://example.com)'
  let streamed = false
  const { container } = mountPanel({
    streamChat: async (_request, { onDelta }) => {
      onDelta(markdown)
      streamed = true
      return pending.promise
    },
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    readStatus: async () => ({ configured: true }),
    storage: createMemoryStorage(),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  input.value = '读一下文档'
  form.dispatch('submit')
  await flushUntil(() => streamed, '流式开始')

  const streaming = findByClass(container, 'bio-ai-bubble').at(-1)
  assert.equal(findByTag(streaming, 'h2').length, 0, '流式期间不渲染半截 Markdown')
  assert.match(streaming.textContent, /## 读取完成/, '流式期间是纯文本')

  pending.resolve(textReply(markdown))
  await flush()
  const bubble = findByClass(container, 'bio-ai-bubble').at(-1)
  assert.equal(findByTag(bubble, 'h2').length, 1, '完成后 h2 出现')
  assert.equal(findByTag(bubble, 'strong').length, 1, '完成后粗体生效')
  assert.equal(findByTag(bubble, 'code').length, 1, '行内代码生效')
  assert.equal(findByTag(bubble, 'a').length, 1, '链接生成锚点')
  assert.equal(bubble.className.split(/\s+/).includes('is-md'), true)
})

test('P332：用户消息 / 错误气泡保持纯文本，不执行 Markdown 语法', async () => {
  const { container } = mountPanel({
    chat: async () => {
      throw new Error('**错误**：模型不可用')
    },
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    readStatus: async () => ({ configured: true }),
    storage: createMemoryStorage(),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  await sendCommand(form, input, '**用户粗体** ~~删除~~ `code`')

  const userRow = findByClass(container, 'bio-ai-msg').find((row) =>
    row.textContent.includes('用户粗体'),
  )
  assert.ok(userRow, '用户消息必须显示')
  assert.equal(findByTag(userRow, 'strong').length, 0, '用户输入不渲染粗体')
  assert.equal(findByTag(userRow, 'del').length, 0, '用户输入不渲染删除线')
  assert.equal(findByTag(userRow, 'code').length, 0, '用户输入不渲染行内代码')
  assert.match(userRow.textContent, /\*\*用户粗体\*\*/, '用户原文按字面显示')

  const errorRow = findByClass(container, 'bio-ai-msg').find((row) =>
    row.className.split(/\s+/).includes('is-error'),
  )
  assert.ok(errorRow, '错误气泡必须存在')
  assert.equal(findByTag(errorRow, 'strong').length, 0, '错误文本不渲染 Markdown')
  assert.match(errorRow.textContent, /\*\*错误\*\*：模型不可用/, '错误原文不能被当成语法')
})

test('M2：python.run_analysis 渲染可复核源码卡（含结果、stdout、异常 traceback 与系统提示词指引）', async () => {
  const { buildSplitSystemPrompt, PYTHON_SANDBOX_RULE } = await import(
    '../prompts/struct-domain.js'
  )
  const withoutPy = buildSplitSystemPrompt({ profile: 'struct' })
  assert.equal(withoutPy.staticSystemPrompt.includes(PYTHON_SANDBOX_RULE), false)
  const withPy = buildSplitSystemPrompt({ profile: 'struct', hasPythonSandbox: true })
  assert.equal(withPy.staticSystemPrompt.includes(PYTHON_SANDBOX_RULE), true)

  let step = 0
  const { container } = mountPanel({
    chat: async () => {
      step += 1
      if (step === 1) {
        return callReply(
          toolCall('py-1', 'python_run_analysis', {
            code: 'import bio\nprint("ok")\nbio.set_result({"steel_kg": 42})',
          }),
          toolCall('py-2', 'python_run_analysis', {
            code: '1 / 0',
          }),
        )
      }
      return textReply('已完成统计并发现除零错误。')
    },
    getTools: () =>
      fakeTools([{ name: 'python.run_analysis', impact: 'read' }], async (_name, args) => {
        if (args.code.includes('1 / 0')) {
          return {
            ok: true,
            value: {
              ok: false,
              source: 'python-sandbox',
              durationMs: 9,
              stdout: '',
              stderr: '',
              error: {
                code: 'runtime-error',
                message: 'ZeroDivisionError: division by zero',
                traceback:
                  'Traceback (most recent call last):\n  File "<bio>", line 1\nZeroDivisionError',
              },
            },
          }
        }
        return {
          ok: true,
          value: {
            ok: true,
            source: 'python-sandbox',
            durationMs: 18,
            stdout: 'ok\n',
            stderr: '',
            result: { steel_kg: 42 },
          },
        }
      }),
    readStatus: async () => ({ configured: true }),
    storage: createMemoryStorage(),
  })

  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  await sendCommand(form, input, '统计用钢量')

  const pyCards = findByClass(container, 'bio-ai-py-card')
  assert.equal(pyCards.length, 2, '应渲染 2 张 Python 沙箱可复核卡片')
  assert.equal(findByClass(container, 'bio-ai-tool').length, 0, '不回归普通 .bio-ai-tool 卡')

  // 第一张成功卡：标题耗时、JSON 结果、stdout、可折叠源码、复制按钮
  assert.match(pyCards[0].textContent, /Python 计算 · 18 ms/)
  assert.match(pyCards[0].textContent, /"steel_kg": 42/)
  assert.match(pyCards[0].textContent, /查看源码/)
  assert.match(pyCards[0].textContent, /bio\.set_result/)
  assert.equal(findByTag(pyCards[0], 'button').length, 1, '应提供复制脚本按钮')

  // 第二张失败卡：is-error、异常信息与可折叠 traceback
  assert.equal(pyCards[1].className.split(/\s+/).includes('is-error'), true)
  assert.match(pyCards[1].textContent, /Python 计算失败 · 9 ms/)
  assert.match(pyCards[1].textContent, /ZeroDivisionError: division by zero/)
  assert.match(pyCards[1].textContent, /查看异常堆栈/)
})

test('M3：python.run_batch_ops 走可撤销写链路并复用可复核源码卡（含 appliedCount / rejectedOps / 提示词指引）', async () => {
  const { buildSplitSystemPrompt, PYTHON_SANDBOX_RULE } = await import(
    '../prompts/struct-domain.js'
  )
  const withPy = buildSplitSystemPrompt({ profile: 'struct', hasPythonSandbox: true })
  assert.equal(withPy.staticSystemPrompt.includes(PYTHON_SANDBOX_RULE), true)
  assert.match(withPy.staticSystemPrompt, /python\.run_batch_ops/)
  assert.match(withPy.staticSystemPrompt, /bio\.emit\('struct\.add_member'/)
  assert.match(withPy.staticSystemPrompt, /struct\.run/)

  const docState = { depth: 0 }
  const tools = fakeTools([{ name: 'python.run_batch_ops', impact: 'reversible' }], async (_name, args) => {
    if (args.code.includes('bad_call')) {
      return {
        ok: true,
        value: {
          ok: false,
          source: 'python-sandbox',
          durationMs: 11,
          stdout: '',
          stderr: '',
          appliedCount: 0,
          recorded: false,
          rolledBack: true,
          rejectedOps: [{ index: 0, tool: 'struct.run', reason: 'AI 禁止调用求解工具' }],
          error: {
            code: 'runtime-error',
            message: '批量操作校验失败',
            traceback: 'Traceback (most recent call last):\n  File "<bio>", line 2\nValueError: rejected',
          },
        },
      }
    }
    docState.depth += 1
    return {
      ok: true,
      value: {
        ok: true,
        source: 'python-sandbox',
        durationMs: 24,
        stdout: 'emitted 6 members\n',
        stderr: '',
        appliedCount: 6,
        recorded: true,
        ops: Array.from({ length: 7 }, (_, i) => ({ tool: 'struct.add_member', args: { id: i } })),
        rejectedOps: [{ index: 6, tool: 'cad.export_dxf', reason: '导出操作禁止' }],
        result: { addedMembers: 6 },
      },
    }
  })

  let step = 0
  const { container } = mountPanel({
    chat: async () => {
      step += 1
      if (step === 1) {
        return callReply(
          toolCall('batch-1', 'python_run_batch_ops', {
            code: "import bio\nfor i in range(6):\n  bio.emit('struct.add_member', {'id': i})\nprint('emitted 6 members')",
          }),
          toolCall('batch-2', 'python_run_batch_ops', {
            code: "import bio\n# bad_call\nbio.emit('struct.run', {})",
          }),
        )
      }
      return textReply('已完成批量生成构件。')
    },
    getTools: () => tools,
    getDocument: () => ({ document: { objects: [], layers: [] }, history: docState }),
    readStatus: async () => ({ configured: true }),
    storage: createMemoryStorage(),
  })

  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  await sendCommand(form, input, '批量生成 6 根杆件')

  // 失败/回滚的 batch-2 不会误触发 write_undo_missing 错误气泡。
  const errorBubbles = findByClass(container, 'bio-ai-msg').filter((row) =>
    row.className.split(/\s+/).includes('is-error'),
  )
  assert.equal(errorBubbles.length, 0, '批量失败/回滚不能误报 write_undo_missing 错误气泡')

  // 验证写策略放行：工具调用已实际执行且自动注入 confirmed=true。
  assert.equal(tools.calls.length, 2, '两次 python.run_batch_ops 均应走写链路执行')
  assert.deepEqual(tools.calls[0].options, { confirmed: true })
  assert.deepEqual(tools.calls[1].options, { confirmed: true })

  const pyCards = findByClass(container, 'bio-ai-py-card')
  assert.equal(pyCards.length, 2, '应渲染 2 张 Python 批量建模可复核卡片')
  assert.equal(findByClass(container, 'bio-ai-tool').length, 0, '不回归普通 .bio-ai-tool 卡')

  // 成功卡：标题、appliedCount/emittedCount 摘要、rejectedOps、结果、stdout、源码、复制按钮
  assert.equal(pyCards[0].className.split(/\s+/).includes('is-error'), false)
  assert.match(pyCards[0].textContent, /Python 批量建模 · 24 ms/)
  assert.match(pyCards[0].textContent, /批量建模：已应用 6 \/ 7 条写操作 · 被拒绝 1 条/)
  assert.match(pyCards[0].textContent, /查看被拒绝操作（1）/)
  assert.match(pyCards[0].textContent, /cad\.export_dxf/)
  assert.match(pyCards[0].textContent, /"addedMembers": 6/)
  assert.match(pyCards[0].textContent, /emitted 6 members/)
  assert.match(pyCards[0].textContent, /查看源码/)
  assert.match(pyCards[0].textContent, /bio\.emit\('struct\.add_member'/)
  assert.equal(findByTag(pyCards[0], 'button').length, 1, '应提供复制脚本按钮')

  // 失败卡：is-error、appliedCount=0 摘要、rejectedOps、错误信息、异常堆栈
  assert.equal(pyCards[1].className.split(/\s+/).includes('is-error'), true)
  assert.match(pyCards[1].textContent, /Python 批量建模失败 · 11 ms/)
  assert.match(pyCards[1].textContent, /批量建模：已应用 0 条写操作 · 被拒绝 1 条 · 已回滚/)
  assert.match(pyCards[1].textContent, /批量操作校验失败/)
  assert.match(pyCards[1].textContent, /查看异常堆栈/)
  assert.match(pyCards[1].textContent, /查看被拒绝操作（1）/)
  assert.match(pyCards[1].textContent, /struct\.run/)
})

test('内核能力表：geom 后端的不可用能力进入动态上下文（一次做对，不白试 503）', async () => {
  const tools = fakeTools([{ name: 'cad.fillet_polysurface_edges', impact: 'read' }])
  const scripted = scriptedChat([textReply('当前后端不支持边圆角。')])
  const { container } = mountPanel({
    chat: scripted.chat,
    getTools: () => tools,
    readStatus: async () => ({ configured: true }),
    // 宿主从 GET /api/solid/status 读到的能力表；geom 后端缺 native-only 十项。
    readKernelStatus: async () => ({
      ok: true,
      backend: 'geom',
      features: [
        { feature: 'brep', available: true, nativeOnly: false },
        { feature: 'brepFillet', available: false, nativeOnly: true },
      ],
    }),
    storage: createMemoryStorage(),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  await sendCommand(form, input, '给这条边倒圆角')

  const messages = scripted.requests[0].messages
  const joined = messages.map((message) => String(message.content ?? '')).join('\n')
  assert.match(joined, /几何后端：geom/, '能力表必须进入动态上下文')
  assert.match(joined, /边圆角（cad\.fillet_polysurface_edges）/, '要指出具体工具')
  assert.match(joined, /503 solid-kernel-unavailable/, '要说明失败方式与不要重试')
})

test('内核能力表：没有 readKernelStatus 的旧宿主不注入、不报错', async () => {
  const tools = fakeTools([{ name: 'struct.get_document', impact: 'read' }])
  const scripted = scriptedChat([textReply('读到文档了。')])
  const { container } = mountPanel({
    chat: scripted.chat,
    getTools: () => tools,
    readStatus: async () => ({ configured: true }),
    storage: createMemoryStorage(),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  await sendCommand(form, input, '读一下文档')
  const joined = scripted.requests[0].messages.map((m) => String(m.content ?? '')).join('\n')
  assert.doesNotMatch(joined, /几何后端：/)
})

/* ────────────────────── 统一选择服务（bio.selection.v1） ────────────────────── */

test('选择服务：快照 summary 进入动态上下文（有选择时优先于“N 个构件”）', async () => {
  const scripted = scriptedChat([textReply('收到，你选的是矩形#3 与直线#5。')])
  const { container } = mountPanel({
    chat: scripted.chat,
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    getWorkspace: () => ({ id: 'demo', name: '门式刚架' }),
    // 宿主把 api.services.get('bio.selection.v1').get() 的结果交给面板。
    getSelection: () => ({
      count: 2,
      summary: '已选中 2 个图元：矩形#3、直线#5',
    }),
    readStatus: async () => ({ configured: true }),
    storage: createMemoryStorage(),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  await sendCommand(form, input, '看看我选了什么')

  assert.equal(scripted.requests.length, 1)
  const requestText = scripted.requests[0].messages
    .map((message) => String(message.content ?? ''))
    .join('\n')
  assert.match(requestText, /当前选择：已选中 2 个图元：矩形#3、直线#5/)
  assert.doesNotMatch(requestText, /当前选择：2 个构件/, '有摘要时不再退化成数量行')
})

test('旧宿主回退：没有 getSelection / 没有选择时动态上下文不出现选择行（回归）', async () => {
  const previous = globalThis.__structSelection
  delete globalThis.__structSelection
  try {
    const scripted = scriptedChat([textReply('收到')])
    const { container } = mountPanel({
      chat: scripted.chat,
      getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
      getWorkspace: () => ({ id: 'demo', name: '门式刚架' }),
      readStatus: async () => ({ configured: true }),
      storage: createMemoryStorage(),
    })
    const form = findByTag(container, 'form')[0]
    const input = findByClass(container, 'bio-ai-input')[0]
    await sendCommand(form, input, '读一下文档')

    const tail =
      scripted.requests[0].messages.find(
        (message) => message.role === 'user' && String(message.content ?? '').includes('【动态上下文】'),
      )?.content ?? ''
    assert.match(tail, /工作区：门式刚架/, '动态上下文本身要存在，才能证明“没有选择行”')
    assert.doesNotMatch(tail, /当前选择/, '无选择不能编造“选中 0 个”或空摘要行')
  } finally {
    if (previous === undefined) delete globalThis.__structSelection
    else globalThis.__structSelection = previous
  }
})

test('旧宿主回退：面板默认 getSelection 仍读 __structSelection（只有数量，无摘要）', async () => {
  const previous = globalThis.__structSelection
  globalThis.__structSelection = { kind: 'member', id: 2 }
  try {
    const scripted = scriptedChat([textReply('收到')])
    const { container } = mountPanel({
      chat: scripted.chat,
      getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
      getWorkspace: () => ({ id: 'demo', name: '门式刚架' }),
      readStatus: async () => ({ configured: true }),
      storage: createMemoryStorage(),
    })
    const form = findByTag(container, 'form')[0]
    const input = findByClass(container, 'bio-ai-input')[0]
    await sendCommand(form, input, '读一下文档')

    const tail =
      scripted.requests[0].messages.find(
        (message) => message.role === 'user' && String(message.content ?? '').includes('【动态上下文】'),
      )?.content ?? ''
    assert.match(tail, /当前选择：1 个构件/, '旧口径仍然只报数量')
    assert.doesNotMatch(tail, /当前选择：.*已选中/, '旧对象没有摘要，不能编造对象名')
  } finally {
    if (previous === undefined) delete globalThis.__structSelection
    else globalThis.__structSelection = previous
  }
})

/* ────────────────────────────── 语音输入 ────────────────────────────── */

const speechReady = () => ({
  configured: true,
  provider: 'deepseek',
  providerLabel: 'DeepSeek',
  model: 'fake-model',
  speech: {
    available: true,
    provider: 'deepseek',
    providerLabel: 'DeepSeek',
    model: '',
    maxDurationSeconds: 120,
    maxBytes: 8 * 1024 * 1024,
  },
})

function voiceCaptureFixture(options = {}) {
  const calls = { start: 0, finish: 0, cancel: 0 }
  const audio = options.audio ?? new Uint8Array([1, 2, 3])
  const createVoiceCapture = () => ({
    calls,
    async start() {
      calls.start += 1
      if (options.startError !== undefined) throw options.startError
    },
    async finish() {
      calls.finish += 1
      if (options.finishError !== undefined) throw options.finishError
      return audio
    },
    async cancel() {
      calls.cancel += 1
    },
  })
  return { calls, createVoiceCapture }
}

function voiceMount(overrides = {}) {
  const fixture = overrides.fixture ?? voiceCaptureFixture()
  const transcribeCalls = []
  const scripted = overrides.chat ?? scriptedChat([textReply('收到')])
  const mounted = mountPanel({
    chat: scripted.chat,
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    readStatus: async () => speechReady(),
    storage: createMemoryStorage(),
    voiceSupported: true,
    createVoiceCapture: fixture.createVoiceCapture,
    transcribe: async (audio, signal) => {
      transcribeCalls.push({ audio, signal })
      return { text: overrides.transcript ?? ' 创建框架 ' }
    },
    ...overrides.panel,
  })
  return { ...mounted, fixture, transcribeCalls, scripted }
}

test('语音输入：发送按钮前的麦克风按钮按状态切换；转写只插入草稿，不自动发送', async () => {
  const { container, unmount, fixture, transcribeCalls, scripted } = voiceMount()
  await flush()
  const input = findByClass(container, 'bio-ai-input')[0]
  const voiceButton = findByClass(container, 'bio-ai-voice-btn')[0]
  const sendButton = findByClass(container, 'bio-ai-send-btn')[0]
  assert.ok(voiceButton, '输入条应有语音按钮')
  assert.equal(voiceButton.disabled, false, '读到语音能力后麦克风按钮可用')
  assert.equal(voiceButton.textContent, translate('zh-CN', 'ai.voice.button'))

  input.value = '帮我'
  input.selectionStart = 2
  input.selectionEnd = 2
  click(voiceButton)
  await flush()
  assert.equal(fixture.calls.start, 1)
  assert.equal(voiceButton.dataset['state'], 'recording')
  assert.equal(voiceButton.textContent, translate('zh-CN', 'ai.voice.stop'))
  assert.equal(voiceButton.getAttribute('aria-pressed'), 'true')
  assert.equal(sendButton.disabled, true, '录音中不能误发已有草稿')

  click(voiceButton)
  await flush()
  await flush()
  assert.equal(fixture.calls.finish, 1)
  assert.equal(transcribeCalls.length, 1)
  assert.equal(transcribeCalls[0].audio.byteLength, 3)
  assert.equal(input.value, '帮我创建框架', '转写结果插入光标处并保留已有草稿')
  assert.equal(voiceButton.dataset['state'], 'idle')
  assert.equal(sendButton.disabled, false)
  assert.equal(scripted.requests.length, 0, '语音输入不自动发送，必须由用户确认')
  unmount()
})

test('语音输入：权限被拒绝时给出可操作提示并回到空闲态', async () => {
  const denied = Object.assign(new Error('NotAllowedError'), { name: 'NotAllowedError' })
  const fixture = voiceCaptureFixture({ startError: denied })
  const { container, unmount, transcribeCalls } = voiceMount({ fixture })
  await flush()
  const voiceButton = findByClass(container, 'bio-ai-voice-btn')[0]
  click(voiceButton)
  await flush()
  assert.equal(fixture.calls.start, 1)
  assert.equal(fixture.calls.cancel, 1, '启动失败时必须释放 capture')
  assert.equal(voiceButton.dataset['state'], 'idle')
  assert.equal(transcribeCalls.length, 0)
  assert.equal(voiceButton.title, translate('zh-CN', 'ai.voice.error.permission'))
  unmount()
})

test('语音输入：再次开始录音时清除上一次失败提示，进入录音态', async () => {
  let created = 0
  const { container, unmount } = voiceMount({
    fixture: {
      calls: { start: 0, finish: 0, cancel: 0 },
      createVoiceCapture: () => {
        created += 1
        return {
          async start() {
            if (created === 1) {
              throw Object.assign(new Error('permission denied'), { name: 'NotAllowedError' })
            }
          },
          async finish() {
            return new Uint8Array([1, 2, 3])
          },
          async cancel() {},
        }
      },
    },
  })
  await flush()
  const input = findByClass(container, 'bio-ai-input')[0]
  const voiceButton = findByClass(container, 'bio-ai-voice-btn')[0]
  click(voiceButton)
  await flush()
  assert.equal(voiceButton.title, translate('zh-CN', 'ai.voice.error.permission'))
  click(voiceButton)
  await flush()
  assert.equal(voiceButton.dataset['state'], 'recording')
  assert.equal(voiceButton.title, translate('zh-CN', 'ai.voice.recording-hint'))
  assert.match(findByClass(container, 'bio-ai-model')[0].textContent, /fake-model/)
  input.dispatch('keydown', { key: 'Escape', target: input })
  await flush()
  assert.equal(voiceButton.dataset['state'], 'idle')
  unmount()
})

test('语音输入：请求麦克风期间 Esc 取消，不把主动取消误报成录音失败', async () => {
  let rejectStart
  const startPromise = new Promise((_, reject) => {
    rejectStart = reject
  })
  let cancelCalls = 0
  const { container, unmount } = voiceMount({
    fixture: {
      calls: { start: 0, finish: 0, cancel: 0 },
      createVoiceCapture: () => ({
        async start() {
          return startPromise
        },
        async finish() {
          return new Uint8Array([1, 2, 3])
        },
        async cancel() {
          cancelCalls += 1
        },
      }),
    },
  })
  await flush()
  const input = findByClass(container, 'bio-ai-input')[0]
  const voiceButton = findByClass(container, 'bio-ai-voice-btn')[0]
  click(voiceButton)
  await flush()
  assert.equal(voiceButton.dataset['state'], 'requesting')
  input.dispatch('keydown', { key: 'Escape', target: input })
  await flush()
  assert.equal(voiceButton.dataset['state'], 'idle')
  assert.equal(cancelCalls, 1)
  rejectStart(Object.assign(new Error('录音已取消'), { name: 'AbortError' }))
  await flush()
  assert.equal(voiceButton.dataset['state'], 'idle')
  assert.equal(voiceButton.title, translate('zh-CN', 'ai.voice.hint'))
  unmount()
})

test('语音输入：Esc 取消录音并释放麦克风；转写期间 Enter 不会发送草稿', async () => {
  const pending = deferredReply()
  const slowTranscribe = async () => pending.promise
  const { container, unmount, fixture } = voiceMount()
  await flush()
  const input = findByClass(container, 'bio-ai-input')[0]
  const voiceButton = findByClass(container, 'bio-ai-voice-btn')[0]
  click(voiceButton)
  await flush()
  input.dispatch('keydown', { key: 'Escape', target: input })
  await flush()
  assert.equal(fixture.calls.cancel, 1)
  assert.equal(voiceButton.dataset['state'], 'idle')

  const secondFixture = voiceCaptureFixture()
  const secondChat = scriptedChat([textReply('收到')])
  const second = voiceMount({
    fixture: secondFixture,
    chat: secondChat,
    panel: { transcribe: slowTranscribe },
  })
  await flush()
  const secondInput = findByClass(second.container, 'bio-ai-input')[0]
  const secondButton = findByClass(second.container, 'bio-ai-voice-btn')[0]
  secondInput.value = '草稿不被误发'
  click(secondButton)
  await flush()
  click(secondButton)
  await flush()
  secondInput.dispatch('keydown', { key: 'Enter', target: secondInput })
  await flush()
  assert.equal(second.scripted.requests.length, 0, '转写等待期间按 Enter 不能发送旧草稿')
  pending.resolve({ text: '转写结果' })
  await flush()
  await flush()
  assert.equal(secondInput.value, '草稿不被误发转写结果')
  second.unmount()
  unmount()
})

test('语音输入：AI 运行期间禁用麦克风与发送按钮互不误伤；卸载时释放录音', async () => {
  const pending = deferredReply()
  const fixture = voiceCaptureFixture()
  const { container, unmount } = voiceMount({
    fixture,
    panel: { chat: () => pending.promise },
  })
  await flush()
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  const voiceButton = findByClass(container, 'bio-ai-voice-btn')[0]
  const sendButton = findByClass(container, 'bio-ai-send-btn')[0]
  await sendCommand(form, input, '读取当前结构文档')
  assert.equal(voiceButton.disabled, true, 'AI 运行中麦克风禁用')
  assert.equal(voiceButton.title, translate('zh-CN', 'ai.voice.busy'))
  assert.equal(sendButton.disabled, false, '运行中的发送/停止按钮必须保持可用')
  assert.equal(sendButton.textContent, translate('zh-CN', 'ai.stop'))
  pending.resolve(textReply('已读取：4 个构件。'))
  await flush()
  await flush()
  assert.equal(voiceButton.disabled, false, '本轮结束后麦克风恢复可用')
  assert.equal(voiceButton.title, translate('zh-CN', 'ai.voice.hint'))

  click(voiceButton)
  await flush()
  assert.equal(fixture.calls.start, 1)
  unmount()
  await flush()
  assert.equal(fixture.calls.cancel, 1, '卸载时取消正在进行的录音')
})

test('语音输入：未配置 / 未装配识别能力时按钮禁用并说明原因', async () => {
  const { container, unmount } = voiceMount({
    panel: {
      readStatus: async () => ({
        configured: true,
        speech: { available: false, reason: '未配置语音识别 API Key。' },
      }),
    },
  })
  await flush()
  const voiceButton = findByClass(container, 'bio-ai-voice-btn')[0]
  assert.equal(voiceButton.disabled, true)
  assert.equal(voiceButton.title, '未配置语音识别 API Key。')
  unmount()
})

test('语音输入：取消后立即重启，旧的异步启动结果不得重置新录音状态', async () => {
  let resolveFirst
  const firstStart = new Promise((resolve) => {
    resolveFirst = resolve
  })
  let created = 0
  const { container, unmount } = voiceMount({
    fixture: {
      calls: { start: 0, finish: 0, cancel: 0 },
      createVoiceCapture: () => {
        created += 1
        const index = created
        return {
          async start() {
            if (index === 1) return firstStart
          },
          async finish() {
            return new Uint8Array([1, 2, 3])
          },
          async cancel() {},
        }
      },
    },
  })
  await flush()
  const input = findByClass(container, 'bio-ai-input')[0]
  const voiceButton = findByClass(container, 'bio-ai-voice-btn')[0]

  click(voiceButton)
  await flush()
  assert.equal(voiceButton.dataset['state'], 'requesting')
  input.dispatch('keydown', { key: 'Escape', target: input })
  await flush()
  assert.equal(voiceButton.dataset['state'], 'idle')

  // 取消后立即开始新会话；新会话已进入 recording。
  click(voiceButton)
  await flush()
  assert.equal(voiceButton.dataset['state'], 'recording')

  // 旧会话的 start 此时才 resolve；它不得把新会话状态改回 idle / requesting。
  resolveFirst()
  await flush()
  assert.equal(voiceButton.dataset['state'], 'recording')
  assert.equal(voiceButton.textContent, translate('zh-CN', 'ai.voice.stop'))
  unmount()
})

/* ───────────────────────── 图片输入（MVP：普通对话） ───────────────────────── */

test('图片输入：选图进入待发送托盘，发送时才上传；图片-only 可发送并显示缩略图', async () => {
  const requests = []
  const uploadCalls = []
  const { container } = mountPanel({
    chat: async (request) => {
      requests.push(request)
      return textReply('看到了')
    },
    uploadImage: async (file) => {
      uploadCalls.push(file)
      return { ok: true, image: IMAGE_ATTACHMENT }
    },
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    readStatus: async () => ({ configured: true, images: IMAGE_STATUS }),
    storage: createMemoryStorage(),
  })
  await flush()

  const input = findByClass(container, 'bio-ai-input')[0]
  const imageButton = findByClass(container, 'bio-ai-image-btn')[0]
  const fileInput = findByClass(container, 'bio-ai-image-input')[0]
  const pending = findByClass(container, 'bio-ai-pending')[0]
  const form = findByTag(container, 'form')[0]
  assert.equal(imageButton.disabled, false, '读到 images.enabled 后图片按钮可用')

  const file = imageFile()
  fileInput.files = [file]
  fileInput.dispatch('change')
  await flush()

  assert.equal(uploadCalls.length, 0, '选图时不上传（发送时才上传）')
  assert.doesNotMatch(pending.className, /is-hidden/u)
  assert.match(pending.textContent, /待发送图片 1\/4/u)
  assert.match(pending.textContent, /shot\.png/u)

  // 不输入文字直接发送：图片-only 消息也允许。
  form.dispatch('submit')
  await flushUntil(() => requests.length === 1, '图片-only 发送')
  await flush()

  assert.equal(uploadCalls.length, 1)
  assert.equal(uploadCalls[0], file)
  assert.match(pending.className, /is-hidden/u, '上传成功并发送后清空托盘')
  assert.equal(input.value, '')

  const userMessage = requests[0].messages
    .filter((message) => message.role === 'user')
    .at(-1)
  assert.equal(userMessage.content, '')
  assert.deepEqual(userMessage.attachments, [IMAGE_ATTACHMENT])

  const thumbs = findByClass(container, 'bio-ai-image-thumb')
  assert.equal(thumbs.length, 1, '用户气泡显示自己的图片附件')
  assert.equal(thumbs[0].src, `/api/ai/images/${IMAGE_ID}`)
  assert.equal(thumbs[0].alt, 'shot.png')
})

test('图片输入：上传失败保留输入与待发送托盘，不发起对话', async () => {
  const requests = []
  let uploadCalls = 0
  const { container } = mountPanel({
    chat: async (request) => {
      requests.push(request)
      return textReply('不应调用')
    },
    uploadImage: async () => {
      uploadCalls += 1
      return { ok: false, code: 'ai-image-too-large', message: '图片超过单张上限 10 MB。' }
    },
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    readStatus: async () => ({ configured: true, images: IMAGE_STATUS }),
    storage: createMemoryStorage(),
  })
  await flush()

  const input = findByClass(container, 'bio-ai-input')[0]
  const fileInput = findByClass(container, 'bio-ai-image-input')[0]
  const pending = findByClass(container, 'bio-ai-pending')[0]
  const form = findByTag(container, 'form')[0]
  input.value = '看图'
  fileInput.files = [imageFile({ name: 'huge.png' })]
  fileInput.dispatch('change')
  await flush()

  form.dispatch('submit')
  await flushUntil(() => uploadCalls === 1, '上传失败')
  await flush()

  assert.equal(requests.length, 0, '上传失败不能发起模型请求')
  assert.equal(input.value, '看图', '失败时保留输入框原文')
  assert.doesNotMatch(pending.className, /is-hidden/u, '失败时保留待发送图片')
  assert.match(container.textContent, /图片上传失败：图片超过单张上限 10 MB/u)
})

test('图片输入：计划模式禁用图片按钮并拒绝发送，图片保留在待发送区', async () => {
  const requests = []
  let uploadCalls = 0
  const { container } = mountPanel({
    chat: async (request) => {
      requests.push(request)
      return textReply('不应调用')
    },
    uploadImage: async () => {
      uploadCalls += 1
      return { ok: true, image: IMAGE_ATTACHMENT }
    },
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    readStatus: async () => ({ configured: true, images: IMAGE_STATUS }),
    storage: createMemoryStorage(),
  })
  await flush()

  const input = findByClass(container, 'bio-ai-input')[0]
  const imageButton = findByClass(container, 'bio-ai-image-btn')[0]
  const fileInput = findByClass(container, 'bio-ai-image-input')[0]
  const pending = findByClass(container, 'bio-ai-pending')[0]
  const form = findByTag(container, 'form')[0]
  fileInput.files = [imageFile()]
  fileInput.dispatch('change')
  await flush()

  typeInto(input, '/plan')
  input.dispatch('keydown', { key: 'Enter' })
  await flush()
  assert.equal(input.dataset['planMode'], 'on')
  assert.equal(imageButton.disabled, true, '计划模式下不能继续添加图片')

  typeInto(input, '看图')
  form.dispatch('submit')
  await flush()
  assert.equal(uploadCalls, 0, '计划模式不回退成上传再拒绝')
  assert.equal(requests.length, 0)
  assert.match(container.textContent, /计划模式暂不支持图片/u)
  assert.equal(input.value, '看图', '输入保留，方便关闭计划模式后重发')
  assert.doesNotMatch(pending.className, /is-hidden/u)
})

test('图片输入：最多 4 张；/clear 清空待发送图片且不上传', async () => {
  const requests = []
  let uploadCalls = 0
  const { container } = mountPanel({
    chat: async (request) => {
      requests.push(request)
      return textReply('不应调用')
    },
    uploadImage: async () => {
      uploadCalls += 1
      return { ok: true, image: IMAGE_ATTACHMENT }
    },
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    readStatus: async () => ({ configured: true, images: IMAGE_STATUS }),
    storage: createMemoryStorage(),
  })
  await flush()

  const input = findByClass(container, 'bio-ai-input')[0]
  const fileInput = findByClass(container, 'bio-ai-image-input')[0]
  const pending = findByClass(container, 'bio-ai-pending')[0]
  fileInput.files = Array.from({ length: 5 }, (_, index) =>
    imageFile({ name: `shot-${index + 1}.png` }),
  )
  fileInput.dispatch('change')
  await flush()

  assert.equal(findByClass(pending, 'bio-ai-pending-item').length, 4, '只保留前 4 张')
  assert.match(container.textContent, /每条消息最多 4 张图片/u)

  typeInto(input, '/clear')
  input.dispatch('keydown', { key: 'Enter' })
  await flush()
  assert.match(pending.className, /is-hidden/u)
  assert.equal(findByClass(pending, 'bio-ai-pending-item').length, 0)
  assert.equal(uploadCalls, 0)
  assert.equal(requests.length, 0)
})

test('图片恢复：快照里的图片-only 消息渲染缩略图；点击打开预览、Esc 关闭', async () => {
  const snapshot = {
    id: 's-image1234567',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    status: 'idle',
    interrupted: false,
    messages: [
      { role: 'user', content: '', attachments: [IMAGE_ATTACHMENT] },
      { role: 'assistant', content: '看到了' },
      { role: 'user', content: '再说一次', attachments: [IMAGE_ATTACHMENT] },
    ],
    plan: null,
    taskStatus: {},
    lastTurn: null,
    events: { cursor: 1, trimmedThrough: 0, recent: [] },
  }
  const session = {
    id: snapshot.id,
    ensure: async () => snapshot,
    append: async () => null,
    syncMessages: async () => null,
    stop: async () => null,
    plan: async () => ({ ok: true, session: snapshot }),
  }
  const { container, document } = mountPanel({
    session,
    streamChat: async () => textReply('不应调用'),
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    readStatus: async () => ({ configured: true, images: IMAGE_STATUS }),
  })
  await flushUntil(() => container.textContent.includes('看到了'), '恢复带图片的会话')

  const thumbs = findByClass(container, 'bio-ai-image-thumb')
  assert.equal(thumbs.length, 2, '图片-only 消息也恢复缩略图')
  assert.equal(thumbs[0].src, `/api/ai/images/${IMAGE_ID}`)
  assert.match(container.textContent, /再说一次/u)

  const openButton = findByClass(container, 'bio-ai-image-open')[0]
  click(openButton)
  const preview = findByClass(container, 'bio-ai-image-preview')[0]
  assert.doesNotMatch(preview.className, /is-hidden/u)
  const previewImg = findByClass(container, 'bio-ai-image-preview-img')[0]
  assert.equal(previewImg.src, `/api/ai/images/${IMAGE_ID}`)

  document.dispatch('keydown', { key: 'Escape' })
  assert.match(preview.className, /is-hidden/u)
})

test('图片输入：输入框粘贴图片进入待发送托盘，普通文本粘贴不拦截', async () => {
  const { container } = mountPanel({
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    readStatus: async () => ({ configured: true, images: IMAGE_STATUS }),
    storage: createMemoryStorage(),
  })
  await flush()

  const input = findByClass(container, 'bio-ai-input')[0]
  const pending = findByClass(container, 'bio-ai-pending')[0]
  const pasted = input.dispatch('paste', {
    clipboardData: { files: [imageFile({ name: 'clipboard.png' })], items: [] },
  })
  await flush()
  assert.equal(pasted.defaultPrevented, true, '图片粘贴应被面板接管')
  assert.doesNotMatch(pending.className, /is-hidden/u)
  assert.match(pending.textContent, /clipboard\.png/u)

  const textPasted = input.dispatch('paste', {
    clipboardData: { files: [], items: [{ kind: 'string', type: 'text/plain' }] },
  })
  assert.notEqual(textPasted.defaultPrevented, true, '普通文本粘贴交给浏览器/输入框处理')
})

test('图片输入：拖入图片由 AI 面板接管，非图片拖放不拦截', async () => {
  const { container } = mountPanel({
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    readStatus: async () => ({ configured: true, images: IMAGE_STATUS }),
    storage: createMemoryStorage(),
  })
  await flush()

  const root = findByClass(container, 'bio-ai-assistant')[0]
  const pending = findByClass(container, 'bio-ai-pending')[0]
  const imageTransfer = transferOf([imageFile({ name: 'drag.png' })])
  let stopped = 0
  const over = root.dispatch('dragover', {
    dataTransfer: imageTransfer,
    stopPropagation: () => {
      stopped += 1
    },
  })
  assert.equal(over.defaultPrevented, true)
  assert.equal(stopped, 1, '必须阻止冒泡到 window 的全局拖放逻辑')

  const drop = root.dispatch('drop', {
    dataTransfer: imageTransfer,
    stopPropagation: () => {
      stopped += 1
    },
  })
  await flush()
  assert.equal(drop.defaultPrevented, true)
  assert.equal(stopped, 2)
  assert.doesNotMatch(pending.className, /is-hidden/u)
  assert.match(pending.textContent, /drag\.png/u)

  const jsonTransfer = transferOf([
    { name: 'project.json', type: 'application/json', size: 10 },
  ])
  const jsonOver = root.dispatch('dragover', { dataTransfer: jsonTransfer })
  assert.notEqual(jsonOver.defaultPrevented, true, '非图片拖放仍留给全局打开逻辑')
  const jsonDrop = root.dispatch('drop', { dataTransfer: jsonTransfer })
  assert.notEqual(jsonDrop.defaultPrevented, true)
  assert.doesNotMatch(pending.textContent, /project\.json/u)
})

test('图片输入：拖放只有图片类型但取不到文件时给出可读提示', async () => {
  const { container } = mountPanel({
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    readStatus: async () => ({ configured: true, images: IMAGE_STATUS }),
    storage: createMemoryStorage(),
  })
  await flush()

  const root = findByClass(container, 'bio-ai-assistant')[0]
  const drop = root.dispatch('drop', {
    dataTransfer: {
      files: [],
      items: [{ kind: 'file', type: 'image/png', getAsFile: () => null }],
    },
  })
  await flush()
  assert.equal(drop.defaultPrevented, true)
  assert.match(container.textContent, /无法读取拖放的图片/u)
})

test('切换工作区：清空旧会话运行态、按项目恢复会话与图片；不把空消息同步回旧项目', async () => {
  const snapshotA = {
    id: 's-struct-projectA1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    status: 'idle',
    interrupted: false,
    messages: [
      { role: 'user', content: '项目A的指令' },
      { role: 'assistant', content: '项目A的会话' },
    ],
    plan: null,
    taskStatus: {},
    lastTurn: null,
    events: { cursor: 1, trimmedThrough: 0, recent: [] },
  }
  const snapshotB = {
    id: 's-struct-projectB1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    status: 'idle',
    interrupted: false,
    messages: [
      { role: 'user', content: '', attachments: [IMAGE_ATTACHMENT] },
      { role: 'assistant', content: '项目B的会话' },
    ],
    plan: null,
    taskStatus: {},
    lastTurn: null,
    events: { cursor: 1, trimmedThrough: 0, recent: [] },
  }
  const snapshots = { 'proj-A': snapshotA, 'proj-B': snapshotB }
  const calls = []
  let sessionProject = 'proj-A'
  let sessionId = null
  let sessionSnapshot = null
  const session = {
    get id() {
      return sessionId
    },
    get snapshot() {
      return sessionSnapshot
    },
    get projectId() {
      return sessionProject
    },
    current() {
      return sessionSnapshot
    },
    setProject(next) {
      calls.push(['setProject', next])
      sessionProject = next
      sessionId = null
      sessionSnapshot = null
    },
    async restoreCurrent() {
      calls.push(['restoreCurrent', sessionProject])
      const snapshot = snapshots[sessionProject] ?? null
      sessionSnapshot = snapshot
      sessionId = snapshot?.id ?? null
      return snapshot
    },
    async ensure() {
      calls.push(['ensure', sessionProject])
      return null
    },
    async append() {
      return null
    },
    async syncMessages(messages) {
      calls.push(['syncMessages', messages])
      return null
    },
    async stop() {
      return null
    },
    async plan() {
      return { ok: true, session: snapshotA }
    },
    reset() {
      calls.push(['reset'])
      sessionId = null
      sessionSnapshot = null
    },
  }

  let workspace = { id: 'proj-A', name: '项目 A' }
  let workspaceHandler = null
  const { container } = mountPanel({
    session,
    getWorkspace: () => workspace,
    onWorkspaceChange: (handler) => {
      workspaceHandler = handler
      return () => {
        workspaceHandler = null
      }
    },
    getTools: () => null,
    readStatus: async () => ({ configured: true }),
    storage: createMemoryStorage(),
  })
  assert.equal(typeof workspaceHandler, 'function')
  await flushUntil(() => container.textContent.includes('项目A的会话'), '恢复项目 A 的会话')
  assert.ok(calls.some(([kind, project]) => kind === 'restoreCurrent' && project === 'proj-A'))

  workspace = { id: 'proj-B', name: '项目 B' }
  workspaceHandler(workspace)
  await flushUntil(() => container.textContent.includes('项目B的会话'), '恢复项目 B 的会话')
  await flush()
  assert.match(container.textContent, /项目B的会话/u)
  assert.doesNotMatch(container.textContent, /项目A的会话/u)
  assert.doesNotMatch(container.textContent, /项目A的指令/u)
  assert.ok(calls.some(([kind, project]) => kind === 'setProject' && project === 'proj-B'))
  assert.ok(calls.some(([kind, project]) => kind === 'restoreCurrent' && project === 'proj-B'))
  assert.equal(
    calls.filter(
      ([kind, messages]) =>
        kind === 'syncMessages' && Array.isArray(messages) && messages.length === 0,
    ).length,
    0,
    '切换工作区不能把空消息同步回旧项目的会话',
  )
  const thumbs = findByClass(container, 'bio-ai-image-thumb')
  assert.equal(thumbs.length, 1)
  assert.equal(thumbs[0].src, `/api/ai/images/${IMAGE_ID}?projectId=proj-B`)

  workspace = { id: 'proj-A', name: '项目 A' }
  workspaceHandler(workspace)
  await flushUntil(() => container.textContent.includes('项目A的会话'), '切回项目 A')
  await flush()
  assert.match(container.textContent, /项目A的会话/u)
  assert.doesNotMatch(container.textContent, /项目B的会话/u)
  assert.equal(findByClass(container, 'bio-ai-image-thumb').length, 0)
  })

test('ADR-0083 P1-8 / P2-9 / P2-10：混合剪贴板保留文本粘贴、控制词附图不上传不清空、停止发送中止在途上传', async () => {
  let uploadCalls = 0
  let abortedSignals = 0
  let releaseUpload = null
  const { container } = mountPanel({
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    readStatus: async () => ({ configured: true, images: IMAGE_STATUS }),
    storage: createMemoryStorage(),
    uploadImage: (_file, opts) => {
      uploadCalls += 1
      return new Promise((resolve, reject) => {
        opts?.signal?.addEventListener('abort', () => {
          abortedSignals += 1
          const err = new Error('aborted')
          err.name = 'AbortError'
          reject(err)
        })
        releaseUpload = resolve
      })
    },
  })
  await flush()

  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  const pending = findByClass(container, 'bio-ai-pending')[0]
  const sendBtn = findByClass(container, 'bio-ai-send-btn')[0]

  // 1. 混合剪贴板（Excel/富文本同时带 text/plain 与 image/png）：保留原生文本粘贴
  const mixed = input.dispatch('paste', {
    clipboardData: {
      files: [imageFile({ name: 'cells.png' })],
      items: [],
      getData: (type) => (type === 'text/plain' ? 'A1\tB1' : ''),
    },
  })
  await flush()
  assert.notEqual(mixed.defaultPrevented, true, '带纯文本的混合剪贴板应保留原生粘贴')
  assert.match(pending.className, /is-hidden/u)

  // 2. 纯图片粘贴 + 控制词 "stop"：不触发上传、不清空待发图片
  input.dispatch('paste', {
    clipboardData: { files: [imageFile({ name: 'shot.png' })], items: [] },
  })
  await flush()
  await sendCommand(form, input, 'stop')
  assert.equal(uploadCalls, 0, '控制词附图不应上传图片')
  assert.doesNotMatch(pending.className, /is-hidden/u, '控制词被拒后应保留待发图片')

  // 3. 正常发送进入上传后点停止（运行中 sendBtn 切换为停止按钮）：立即 abort 上传信号
  await sendCommand(form, input, '分析这张图')
  assert.equal(uploadCalls, 1)
  click(sendBtn)
  await flush()
  assert.equal(abortedSignals, 1, '点停止应立即中止在途图片上传信号')
  releaseUpload?.({ ok: false, message: 'late' })
  await flush()
})

test('「思考中…」作为对话流内普通回复行显示：头像+气泡、排在用户消息下方，正文/结束时移除且不残留', async () => {
  const gate = deferredReply()
  let chatStarted = false
  const { container, unmount } = mountPanel({
    streamChat: async (_request, { onDelta }) => {
      chatStarted = true
      await gate.promise
      onDelta?.('计算完成：')
      return textReply('计算完成：一切正常。')
    },
    getTools: () => fakeTools([{ name: 'struct.get_document', impact: 'read' }]),
    readStatus: async () => ({ configured: true }),
  })

  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  input.value = '帮我算一下'
  form.dispatch('submit')

  await flushUntil(() => {
    const rows = findByClass(container, 'bio-ai-msg').filter((r) =>
      r.className.split(/\s+/).includes('is-thinking'),
    )
    return chatStarted && rows.length === 1
  }, '思考中行出现在对话流中')

  const chatLog = findByClass(container, 'bio-ai-chat')[0]
  const thinkingRows = chatLog.childNodes.filter((n) =>
    typeof n.className === 'string' && n.className.split(/\s+/).includes('is-thinking'),
  )
  assert.equal(thinkingRows.length, 1)
  const tRow = thinkingRows[0]
  // 与普通回复同一行 DOM 结构：22px AI 头像 + 气泡
  assert.equal(tRow.childNodes.length, 2)
  assert.ok(tRow.childNodes[0].className.includes('bio-ai-av'))
  assert.ok(tRow.childNodes[0].className.includes('is-ai'))
  assert.equal(tRow.childNodes[1].className, 'bio-ai-bubble')
  assert.equal(tRow.childNodes[1].textContent, '思考中…')
  // 排在用户消息下方（在 chatLog 子节点里索引更靠后）
  const childIdx = chatLog.childNodes.indexOf(tRow)
  const userIdx = chatLog.childNodes.findIndex(
    (n) => typeof n.className === 'string' && n.className.split(/\s+/).includes('bio-ai-msg') && !n.className.includes('is-thinking'),
  )
  assert.ok(userIdx >= 0 && childIdx > userIdx, `思考中行应在用户消息下方（userIdx=${userIdx}, thinkingIdx=${childIdx}）`)
  assert.equal(findByClass(container, 'bio-ai-status-row').length, 0, '顶部状态行已移除')
  assert.equal(findByClass(container, 'bio-ai-status').length, 0, '顶部状态文本已移除')

  // 首个 delta 到达后立即替换为正常流式气泡
  gate.resolve('ignored-by-streamChat')
  await flushUntil(() => findByClass(container, 'bio-ai-msg').some((r) => (r.textContent ?? '').includes('计算完成')), '正文出现')
  assert.equal(
    findByClass(container, 'bio-ai-msg').filter((r) => r.className.split(/\s+/).includes('is-thinking')).length,
    0,
    '正文出现后思考中行必须移除',
  )
  await flushUntil(
    () => findByClass(container, 'bio-ai-bubble').some((b) => b.className.includes('is-md')),
    '轮末 Markdown 完成',
  )
  assert.equal(
    findByClass(container, 'bio-ai-msg').filter((r) => r.className.split(/\s+/).includes('is-thinking')).length,
    0,
    '轮次结束后不得残留思考中行',
  )
  unmount()
})

test('Python 卡片整体可折叠：成功默认收起、失败默认展开，头部点击/键盘切换且复制按钮阻止冒泡', async () => {
  const tools = fakeTools([{ name: 'python.run_analysis', impact: 'read' }], async (_name, args) => {
    if (args.code.includes('fail_me')) {
      return {
        ok: true,
        value: { ok: false, durationMs: 5, error: { code: 'runtime-error', message: '除零错误' } },
      }
    }
    return {
      ok: true,
      value: { ok: true, durationMs: 12, result: { answer: 42 }, stdout: 'hello' },
    }
  })
  const { container } = mountPanel({
    chat: async () => {
      if (tools.calls.length === 0) {
        return callReply(
          toolCall('p-ok', 'python.run_analysis', { code: 'print(1)' }),
          toolCall('p-err', 'python.run_analysis', { code: 'fail_me()' }),
        )
      }
      return textReply('已完成两次 Python 调用。')
    },
    getTools: () => tools,
    readStatus: async () => ({ configured: true }),
    storage: createMemoryStorage(),
  })
  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  await sendCommand(form, input, '运行两个脚本')

  const cards = findByClass(container, 'bio-ai-py-card')
  assert.equal(cards.length, 2)
  const [okCard, errCard] = cards
  const okHead = findByClass(okCard, 'bio-ai-py-head')[0]
  const okBody = findByClass(okCard, 'bio-ai-py-body')[0]

  // 成功卡默认折叠为一行标题，但正文节点仍在 DOM（折叠只是隐藏）
  assert.ok(okCard.className.split(/\s+/).includes('is-collapsed'))
  assert.equal(okBody.hidden, true)
  assert.equal(okHead.getAttribute('aria-expanded'), 'false')
  assert.equal(findByClass(okCard, 'bio-ai-py-chevron')[0].textContent, '▸')
  assert.match(okCard.textContent, /Python 计算 · 12 ms/)
  assert.match(okCard.textContent, /"answer": 42/)
  assert.match(okCard.textContent, /hello/)
  assert.equal(findByTag(okCard, 'button').length, 1, '折叠头不用 button，仍只有 1 个复制脚本按钮')

  // 失败卡默认展开错误信息
  assert.ok(!errCard.className.split(/\s+/).includes('is-collapsed'))
  assert.equal(findByClass(errCard, 'bio-ai-py-body')[0].hidden, false)
  assert.equal(findByClass(errCard, 'bio-ai-py-head')[0].getAttribute('aria-expanded'), 'true')
  assert.match(errCard.textContent, /除零错误/)

  // 点击头部展开成功卡 → 再次点击重新折叠
  click(okHead)
  assert.ok(!okCard.className.split(/\s+/).includes('is-collapsed'))
  assert.equal(okBody.hidden, false)
  assert.equal(okHead.getAttribute('aria-expanded'), 'true')
  assert.equal(findByClass(okCard, 'bio-ai-py-chevron')[0].textContent, '▾')
  okHead.dispatch('keydown', { key: 'Enter', target: okHead })
  assert.equal(okBody.hidden, true, 'Enter 键可折叠')

  // 点击复制脚本：调用 stopPropagation，不触发头部折叠切换
  let propagationStopped = false
  const copyBtn = findByTag(okCard, 'button')[0]
  copyBtn.dispatch('click', {
    stopPropagation() {
      propagationStopped = true
    },
  })
  assert.equal(propagationStopped, true, '复制脚本必须阻止事件冒泡到折叠头')
  assert.equal(okBody.hidden, true, '点复制脚本不应改变折叠状态')

  // 多轮后对话里不留思考中行
  assert.equal(
    findByClass(container, 'bio-ai-msg').filter((r) => r.className.split(/\s+/).includes('is-thinking')).length,
    0,
  )
})
