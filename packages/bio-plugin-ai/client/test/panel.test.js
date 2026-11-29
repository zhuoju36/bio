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

/* ────────────────────────────── 描述符 ────────────────────────────── */

test('描述符：id 带命名空间、占 ai 槽位（不再占右栏第 5 个标签）', () => {
  const panel = createAssistantPanel()
  assert.equal(panel.id, 'bio-plugin-ai.assistant')
  assert.match(panel.id, /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/)
  assert.equal(panel.slot, 'ai')
  assert.equal(panel.icon, '✦')
})

/* ────────────────────────────── 三段布局 ────────────────────────────── */

test('布局：输入条（输入框 + 上下文 chip + / 提示）、提案卡、会话抽屉都在自己的容器里', async () => {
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

  const input = findByClass(container, 'bio-ai-input')[0]
  assert.ok(input, '输入条里必须有自己的输入框')
  assert.equal(input.placeholder, translate('zh-CN', 'ai.input-placeholder'))
  assert.ok(container.textContent.includes(translate('zh-CN', 'ai.slash-hint')))
  assert.equal(input.getAttribute('aria-label'), translate('zh-CN', 'ai.input-aria'))

  // 上下文 chip：选中 N 构件 / 单位（+ 无工具时的能力提示）。
  // P161：入口不复述工作区/项目名——名字是用户自己在下拉里选的，且工作区
  // 切换由外壳标题栏表达；重复一次只会挤窄真正会变的 chip。
  assert.ok(
    container.textContent.includes(translate('zh-CN', 'ai.selected-members', { count: 1 })),
  )
  assert.match(container.textContent, /m·kN/)

  const chipTexts = findByClass(container, 'bio-ai-chip').map((chip) => chip.textContent ?? '')
  assert.deepEqual(
    chipTexts,
    [
      translate('zh-CN', 'ai.selected-members', { count: 1 }),
      'm·kN',
      translate('zh-CN', 'ai.no-tools'),
    ],
    '入口 chip 只保留选中数 / 单位 / 能力提示，不复述工作区名',
  )
  assert.ok(!chipTexts.includes('门式刚架'), '入口 chip 不得出现项目/工作区名')
  // 但工作区没有丢：上下文抽屉的「工作区」行仍然给（P161 只要求入口不显示）。
  const contextPane = findByClass(container, 'bio-ai-ctx')[0]
  assert.ok(contextPane, '上下文抽屉必须存在')
  assert.match(contextPane.textContent ?? '', /工作区/)
  assert.match(contextPane.textContent ?? '', /门式刚架/)
  // 审计条目 ⑥：状态栏已经显示「派生 v27」，底栏 chip 不再复述。
  assert.ok(!chipTexts.some((text) => text.includes('派生')), 'chips 不应再出现派生指纹')
  // 但指纹没有丢：下方「本轮上下文」仍然给（排障要看）。
  assert.match(container.textContent, /派生/)
  assert.match(container.textContent, /v27/)
  assert.match(container.textContent, /0ee938ff/)

  // 三段各自的容器
  assert.equal(findByClass(container, 'bio-ai-assistant').length, 1)
  assert.equal(findByClass(container, 'bio-ai-proposal').length, 1)
  assert.equal(findByClass(container, 'bio-ai-drawer').length, 1)

  // 没有工具时如实提示（chip 改短，完整解释留在上下文面板）
  assert.ok(container.textContent.includes(translate('zh-CN', 'ai.no-tools')))
})

test('语言切换：常驻输入条的占位 / 指令 / 能力 chip 跟着变，不重挂面板', async () => {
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
    assert.ok(container.textContent.includes(translate('en-US', 'ai.slash-hint')))
    const chipsEn = findByClass(container, 'bio-ai-chip').map((chip) => chip.textContent ?? '')
    assert.ok(chipsEn.includes(translate('en-US', 'ai.no-tools')), '能力 chip 应是英文')
    assert.ok(!chipsEn.includes(translate('zh-CN', 'ai.no-tools')), '能力 chip 不应残留中文')
    assert.ok(!chipsEn.includes('门式刚架'), '切语言后入口 chip 仍不显示工作区名')
  } finally {
    setLocale('zh-CN')
  }
  assert.equal(input.placeholder, translate('zh-CN', 'ai.input-placeholder'))
})

test('入口 chip：没有选中、工具可用时只剩单位 chip，不留空白占位', async () => {
  const { container } = mountPanel({
    getTools: () => fakeTools([{ name: 'struct.model_info', impact: 'read' }]),
    getWorkspace: () => ({ id: 'demo', name: '门式刚架' }),
    getSelection: () => undefined,
    storage: createMemoryStorage(),
  })
  await flush()
  const chipTexts = findByClass(container, 'bio-ai-chip').map((chip) => chip.textContent ?? '')
  assert.deepEqual(chipTexts, ['m·kN'], '只该有单位一个 chip（工作区名不会占位）')
  const chipsRow = findByClass(container, 'bio-ai-chips')[0]
  assert.equal(chipsRow.childNodes.length, 1, 'chip 容器里只有一个子元素，不留下空 chip')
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

/* ────────────────────────────── 提案卡 ────────────────────────────── */

test('提案：变更工具只产生提案卡，不调用工具；取消后卡片消失、工具仍未被调用', async () => {
  const tools = fakeTools([{ name: 'struct.update_member', impact: 'reversible' }])
  const { chat } = scriptedChat([
    callReply(toolCall('c1', 'struct.update_member', { memberId: 2, material: 'C40' })),
    textReply('好的，已取消，没有改模型。'),
  ])
  const { container } = mountPanel({
    chat,
    getTools: () => tools,
    storage: createMemoryStorage(),
  })

  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  await sendCommand(form, input, '把 2 号柱材料改成 C40')

  const card = findByClass(container, 'bio-ai-proposal')[0]
  assert.doesNotMatch(card.className, /is-hidden/, '提案事件后卡片必须出现')
  assert.match(card.textContent, /待确认变更/)
  assert.match(card.textContent, /构件 #2/)
  assert.match(card.textContent, /inputHash 变化/)
  assert.equal(tools.calls.length, 0, '提案阶段绝不能调用变更工具')

  // 查看证据：展开模型发出的原始调用 JSON
  card.dispatch('click') // 卡片本身不是按钮，不该有副作用
  buttonIn(card, 'evidence').dispatch('click')
  assert.doesNotMatch(
    findByClass(card, 'bio-ai-proposal-evidence')[0].className,
    /is-hidden/,
    '查看证据应展开原始 JSON',
  )
  assert.match(findByTag(card, 'pre')[0].textContent, /struct\.update_member/)
  assert.match(findByTag(card, 'pre')[0].textContent, /memberId/)

  buttonIn(card, 'cancel').dispatch('click')
  await flush()

  assert.match(card.className, /is-hidden/, '取消后提案卡必须消失')
  assert.equal(tools.calls.length, 0, '取消后仍然不能调用工具')
  assert.match(container.textContent, /已取消，没有修改模型/)
  assert.match(container.textContent, /好的，已取消，没有改模型。/)
})

test('提案：Enter（或应用按钮）才真正调用工具，并把结果写进对话', async () => {
  const tools = fakeTools([{ name: 'struct.update_member', impact: 'reversible' }])
  const { chat } = scriptedChat([
    callReply(toolCall('c1', 'struct.update_member', { memberId: 2, material: 'C40' })),
    textReply('已把 1 个构件的材料改为 C40。'),
  ])
  const { container, document } = mountPanel({
    chat,
    getTools: () => tools,
    storage: createMemoryStorage(),
  })

  const form = findByTag(container, 'form')[0]
  const input = findByClass(container, 'bio-ai-input')[0]
  await sendCommand(form, input, '把 2 号柱材料改成 C40')
  const card = findByClass(container, 'bio-ai-proposal')[0]
  assert.doesNotMatch(card.className, /is-hidden/)

  // 焦点不在输入框时 Enter = 应用
  document.dispatch('keydown', { key: 'Enter', target: document.body })
  await flush()

  assert.equal(tools.calls.length, 1, '应用后才第一次调用变更工具')
  assert.equal(tools.calls[0].name, 'struct.update_member')
  assert.deepEqual(tools.calls[0].args, { memberId: 2, material: 'C40' })
  assert.deepEqual(
    tools.calls[0].options,
    { confirmed: true },
    '应用提案卡就是用户确认：可逆变更必须把 confirmed 带给服务端网关（否则 403）',
  )
  assert.match(card.className, /is-hidden/)
  assert.match(container.textContent, /struct\.update_member/)
  assert.match(container.textContent, /已把 1 个构件的材料改为 C40。/)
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

test('发送：抽屉展开、用户气泡立即出现；运行中输入不阻塞（按钮变停止、提交进队列）', async () => {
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

  input.value = '读取当前结构文档'
  form.dispatch('submit')
  await flush()

  assert.doesNotMatch(drawer.className, /is-hidden/, '发送后抽屉必须自动展开')
  assert.ok(container.textContent.includes('读取当前结构文档'), '用户气泡必须先于回复出现')
  // 新语义：运行中输入框**保持可用**（不阻塞输入），发送按钮变「停止」。
  assert.equal(input.disabled, false, '运行中不能禁用输入框（提交走队列）')
  const send = findByTag(container, 'button').find((node) => (node.textContent ?? '').trim() === '停止')
  assert.ok(send, '运行中发送按钮必须变成「停止」')
  assert.equal(send.dataset['act'], 'stop')
  const busyState = visibleState(container)
  assert.ok(busyState, '折叠条必须显示进行中状态')
  assert.match(busyState.className, /is-busy/)
  assert.match(busyState.textContent, /思考中/)
  const spinner = findByClass(container, 'bio-ai-state-spinner')[0]
  assert.doesNotMatch(spinner.className, /is-hidden/, '刷新中的 spinner 必须可见')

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
  const doneState = visibleState(container)
  assert.match(doneState.className, /is-done/)
  assert.match(doneState.textContent, /已完成/)
  assert.equal(findByClass(container, 'bio-ai-queue-item').length, 0, 'followup 必须被取走并自动发送')
})

test('工具成功：工具行带 ok/只读标签；助手回复同屏可见', async () => {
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

  const toolRow = findByClass(container, 'bio-ai-tool')[0]
  assert.ok(toolRow, '工具调用必须留下可见的一行')
  assert.match(toolRow.textContent, /struct\.get_document/)
  assert.match(toolRow.textContent, /只读，未修改模型/, '只读工具也要成功反馈')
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
  assert.ok(system.includes(ARCH_DOMAIN_PROMPT), 'arch-scheme 必须注入建筑方案领域段')
  assert.doesNotMatch(system, /结构建模与分析助手/)
  assert.match(system, /当前 profile：arch-scheme（能力：cad3d、ai）/)
})

test('失败：错误原文进红色气泡，折叠条显示 ✕ 失败（不吞错误）', async () => {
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
  const failedState = visibleState(container)
  assert.match(failedState.className, /is-failed/)
  assert.match(failedState.textContent, /失败/)
  assert.equal(failedState.title, 'AI 代理返回 502：上游模型不可用', '悬停能看到错误原文')
})

test('无正文：只有工具调用时补「✓ 已完成（N 个工具调用）」，不是发送后没反应', async () => {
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
  assert.match(marker.textContent, /已完成（1 个工具调用）/)
})

test('收起抽屉后仍能看到进度：spinner → 未读点；点击状态区展开并清除未读', async () => {
  const pending = deferredReply()
  const tools = fakeTools([{ name: 'struct.get_document', impact: 'read' }])
  const { container } = mountPanel({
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

  // 用户在这一轮跑完之前主动收起抽屉
  buttonByText(container, '收起 ▾').dispatch('click')
  assert.match(drawer.className, /is-hidden/)
  assert.match(visibleState(container).className, /is-busy/, '收起后折叠条仍显示 spinner')

  pending.resolve(textReply('读完了。'))
  await flush()
  assert.match(drawer.className, /is-hidden/, '结果不该偷偷把抽屉弹开打断用户')
  const unreadState = visibleState(container)
  assert.match(unreadState.className, /is-unread/, '收起期间到达的结果要留未读点')
  assert.doesNotMatch(findByClass(container, 'bio-ai-state-unread')[0].className, /is-hidden/)

  unreadState.dispatch('click')
  assert.doesNotMatch(drawer.className, /is-hidden/, '点状态区应展开抽屉')
  assert.match(findByClass(container, 'bio-ai-state-unread')[0].className, /is-hidden/, '展开后清除未读')
  assert.ok(container.textContent.includes('读完了。'), '展开后能看到完整对话')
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

  const failedState = visibleState(container)
  assert.match(failedState.className, /is-failed/)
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

  const saved = JSON.parse(storage.getItem('bio-ai.command-history.v1'))
  assert.deepEqual(saved, ['第一条', '第二条'])
  assert.ok(saved.length <= 50)
})

/* ────────────────────────────── 键盘 ────────────────────────────── */

test('键盘：/ 聚焦输入，Ctrl+L 展开抽屉并聚焦，Esc 收起抽屉', async () => {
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
  assert.match(drawer.className, /is-hidden/, 'Esc 应收起抽屉')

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

/* ───────────────────── P104：本轮上下文的模型锁 ───────────────────── */

test('上下文：模型锁行显示当前锁态，并随 struct/lock-changed 更新（只显示不控制）', async () => {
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
  const { container, unmount } = mountPanel({
    resolveSource: () => source,
    getTools: () => ({ list: () => [] }),
  })
  await flush()

  const context = findByClass(container, 'bio-ai-kv')
    .map((row) => row.textContent ?? '')
    .join('\n')
  assert.match(context, /模型锁/)
  assert.match(context, /已锁定/)
  assert.ok(
    handlers.has('struct/lock-changed'),
    'AI 面板必须订阅锁事件，锁态才能随服务端变化（不只首屏）',
  )

  locked = false
  handlers.get('struct/lock-changed')?.({ locked: false })
  await flush()
  const updated = findByClass(container, 'bio-ai-kv')
    .map((row) => row.textContent ?? '')
    .join('\n')
  assert.match(updated, /未锁定/)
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

test('停止：运行中按钮变「停止」，点击后标注已停止、不再有新输出、按钮恢复发送', async () => {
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
  await flushUntil(() => findByTag(container, 'button').some((node) => node.textContent === '停止'), '停止按钮')

  await flushUntil(() => started, '模型调用开始')
  const stopButton = findByTag(container, 'button').find((node) => node.textContent === '停止')
  click(stopButton)
  await flushUntil(() => container.textContent.includes('已停止'), '停止标注')
  await flushUntil(() => aborted, 'abort 生效')
  assert.equal(aborted, true, '在途请求必须被 abort')
  assert.match(container.textContent, /已停止/)
  assert.ok(findByTag(container, 'button').some((node) => node.textContent === '发送'), '按钮恢复「发送」')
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

  const planModeButton = findByTag(container, 'button').find((node) => node.textContent === '计划模式')
  click(planModeButton)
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
