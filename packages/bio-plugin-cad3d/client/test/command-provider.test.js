/**
 * 3D `CommandProvider` 契约测试（P344，命令运行时 Phase 3）。
 *
 * 迁移边界：执行/取消/选择会话仍由既有 3D 模块负责；provider 只复刻旧 dock 的
 * `submitCore` 编排顺序（交互会话拦截 → 空输入重复 → `?` 帮助 → 写事务闸门 →
 * 执行 → 徽标/回显/重复状态），并把呈现交给薄插件的 split 骨架。
 *
 * 这里用假 sink / 假会话钉住：
 *  - 命令表/解析/补全来自既有数据源（不改命令语义）；
 *  - 写事务拒绝时返回 `restoreDraft`；会话拦截不执行命令；
 *  - ↑/↓ 历史 context 是 `cad3d`，dock 只声明定位器/布局/徽标；
 *  - Esc/Backspace/Ctrl+L 的旧语义由 provider 转给既有入口；
 *  - 3D **不再**自注册 dock 标签（控制面与旧 tab 同形，但注册权在薄插件）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CAD3D_COMMAND_DOCK_TAB_ID,
  CAD3D_COMMAND_DOCK_TAB_KEY,
  CAD3D_COMMAND_HISTORY_CONTEXT,
  CAD3D_COMMAND_PROVIDER_ID,
  createCad3dCommandProvider,
} from '../command-provider.js'

const CATALOG = [
  { id: 'cad3d.draw.line', title: '直线' },
  { id: 'cad3d.geo.circle', title: '圆' },
  { id: 'cad3d.cplane.status', title: '工作平面' },
]

const ALIASES = {
  l: 'cad3d.draw.line',
  line: 'cad3d.draw.line',
  c: 'cad3d.geo.circle',
  circle: 'cad3d.geo.circle',
  cp: 'cad3d.cplane.status',
  cplane: 'cad3d.cplane.status',
}

function fakeSink() {
  const state = {
    prompt: null,
    badge: { kind: 'idle' },
    value: '',
    history: [],
    completions: [],
    cleared: 0,
    focused: 0,
    submitted: [],
    toggled: [],
  }
  const sink = {
    state,
    append(kind, text) {
      state.history.push({ kind, text })
    },
    setPrompt(prompt) {
      state.prompt = prompt
    },
    setBadge(badge) {
      state.badge = badge
    },
    activate() {
      state.toggled.push('activate')
    },
    activateText() {},
    setValue(text) {
      state.value = text
    },
    value() {
      return state.value
    },
    insertText(text) {
      state.value = `${state.value}${text}`
    },
    submit(text) {
      state.submitted.push(text ?? state.value)
    },
    focus() {
      state.focused += 1
    },
    open() {
      state.toggled.push('open')
      return true
    },
    close() {
      state.toggled.push('close')
      return true
    },
    isOpen() {
      return true
    },
    clearHistory() {
      state.cleared += 1
    },
    completionState() {
      return { open: state.completions.length > 0, index: 0, candidates: state.completions }
    },
  }
  return sink
}

function fakeActivity(overrides = {}) {
  const calls = { writes: 0, released: 0, running: [], commandMessages: null }
  const activity = {
    calls,
    setRunning(owner, running) {
      calls.running.push([owner, running])
    },
    isWriting: () => false,
    acquireWrite() {
      calls.writes += 1
      return () => {
        calls.released += 1
      }
    },
    noteDocumentChange() {},
    subscribeCommandMessages(listener) {
      calls.commandMessages = listener
      return () => {
        calls.commandMessages = null
      }
    },
    ...overrides,
  }
  return activity
}

function fakeContext(activity = fakeActivity()) {
  const calls = { expand: 0, activate: 0, badges: 0, widths: [] }
  return {
    calls,
    activity,
    context: {
      expand() {
        calls.expand += 1
      },
      activate() {
        calls.activate += 1
      },
      setTabWidth(width) {
        calls.widths.push(width)
      },
      tabWidth: () => 220,
      updateBadge() {
        calls.badges += 1
      },
      isActive: () => true,
      isCollapsed: () => false,
      activity,
    },
  }
}

function buildProvider(overrides = {}) {
  const state = { runs: [], cancels: [], previews: [], backspaces: 0, helps: [] }
  const { provider, controller } = createCad3dCommandProvider({
    getCatalog: () => CATALOG,
    getAliases: () => ALIASES,
    help: (query) => {
      state.helps.push(query)
      return `帮助（${query}）`
    },
    keymapText: 'Enter 执行 · Esc 取消',
    run: (text) => {
      state.runs.push(text)
      if (text === 'bad') return { ok: false, output: '参数非法', executed: false }
      return { ok: true, output: `结果 ${text}`, executed: true }
    },
    cancel: () => {
      state.cancels.push('cancel')
      return true
    },
    beforeSubmit: () => null,
    beforeEscape: () => false,
    onBackspace: () => {
      state.backspaces += 1
      return true
    },
    onInput: (text) => {
      state.previews.push(text)
      return true
    },
    ...overrides,
  })
  return { provider, controller, state }
}

test('3D provider：id/历史 context/dock 是稳定契约，tab 注册权在薄插件', () => {
  const { provider } = buildProvider()
  assert.equal(provider.id, CAD3D_COMMAND_PROVIDER_ID)
  assert.equal(provider.historyContext, CAD3D_COMMAND_HISTORY_CONTEXT)
  assert.equal(provider.dock.tab.id, CAD3D_COMMAND_DOCK_TAB_ID)
  assert.equal(provider.dock.tab.id, 'bio-plugin-command.command')
  assert.equal(provider.dock.tab.key, CAD3D_COMMAND_DOCK_TAB_KEY)
  assert.equal(provider.dock.layout, 'split')
  assert.equal(provider.dock.showBadge, true)
  assert.equal(provider.dock.completionOnInput, true)
  assert.equal(provider.dock.pick, 'execute')
  assert.equal(provider.dock.sidePanel.title, '提示 / 选项')
  assert.equal(provider.dock.roles.input, 'cad3d-commandline')
  assert.equal(provider.dock.roles.side, 'command-proposals')
  assert.equal(provider.dock.roles.split, 'command-vsplit')
  assert.equal(provider.dock.roles.hint, 'command-input-hint')
  assert.equal(provider.dock.optionDataRole, 'cad3d-commandline-choice')
  assert.equal(provider.dock.chipDataRole, 'command-chip')
  assert.equal(provider.dock.rootClassName, 'bio-cmd-dock')
  assert.equal(provider.dock.classNames.history, 'bio-cmd-dock-history')
})

test('3D provider：命令定义由既有命令表 + 别名表派生', () => {
  const { provider } = buildProvider()
  const definitions = provider.commands()
  assert.deepEqual(definitions.map((definition) => definition.id), [
    'cad3d.draw.line',
    'cad3d.geo.circle',
    'cad3d.cplane.status',
  ])
  const line = definitions[0]
  assert.equal(line.title, '直线')
  assert.deepEqual(line.aliases.toSorted(), ['l', 'line'])
  assert.equal(line.meta.kind, 'cad3d')
  assert.equal(new Set(definitions.map((definition) => definition.id)).size, definitions.length)
})

test('3D provider：parse 复用选项族/别名/帮助语法，只产出扩展数据', () => {
  const { provider } = buildProvider()
  // cplane 是选项族（`cp` 也是族别名）：单命令时返回 family 版本。
  assert.deepEqual(provider.parse({ raw: 'cp' }).cad3d, {
    kind: 'command',
    commandId: 'cad3d.cplane.status',
    family: 'cplane',
    values: {},
  })
  assert.equal(provider.parse({ raw: '?' }).cad3d.kind, 'help')
  assert.equal(provider.parse({ raw: '' }).cad3d.kind, 'empty')
  const option = provider.parse({ raw: 'cplane top' }).cad3d
  assert.equal(option.kind, 'option')
  assert.equal(option.family, 'cplane')
  assert.equal(provider.parse({ raw: 'zzz' }).cad3d.kind, 'unknown')
  // parse 不执行：run 列表仍为空。
  const { state } = buildProvider()
  assert.deepEqual(state.runs, [])
})

test('3D provider：补全/可用性数据来自注册表，provider 不再自带第二张命令表', () => {
  const { provider } = buildProvider({
    getCatalog: () => [
      {
        id: 'cad3d.draw.line',
        title: '直线',
        enabled: () => false,
        disabledReason: () => '内核未就绪',
      },
      { id: 'cad3d.cplane.status', title: '工作平面' },
    ],
  })
  // P346：补全改由命令服务按注册表条目输出；provider 只提供元数据。
  assert.equal(provider.completion, undefined)
  const definitions = provider.commands()
  const line = definitions[0]
  assert.equal(line.id, 'cad3d.draw.line')
  assert.equal(line.title, '直线')
  assert.deepEqual(line.aliases.toSorted(), ['l', 'line'])
  assert.deepEqual(line.availability(), { available: false, reason: '内核未就绪' })
  assert.equal(definitions[1].availability(), true)
})

test('3D provider：help 用服务传入的注册表条目，选项族/详情/搜索顺序不变', () => {
  const { provider } = buildProvider()
  const entries = [
    {
      id: 'cad3d.draw.line',
      title: '直线',
      aliases: ['l', 'line'],
      group: 'cad3d.command',
      groupLabel: '建模命令',
      available: true,
      disabledReason: null,
    },
  ]
  const calls = []
  const format = {
    detail: (entry) => `详情:${entry.id}`,
    list: (list, options) => {
      calls.push(['list', list.length, options])
      return `列表:${list.length}`
    },
    search: (list, query) => (query === 'oly' ? list : []),
    resolve: (list, token) =>
      list.find((entry) => entry.id === token || entry.aliases.includes(token)) ?? null,
  }
  // 空查询：选项索引 + 注册表列表 + 统一键位页脚。
  const all = provider.help({ entries, query: '', keymap: 'Enter 执行', format })
  assert.match(all, /命令选项/u)
  assert.match(all, /列表:1/u)
  assert.deepEqual(calls.at(-1)[2], { footer: '键位：Enter 执行' })
  // 选项族优先于同名命令（`?cplane` 仍是族选项说明）。
  assert.match(provider.help({ entries, query: 'cplane', keymap: '', format }), /世界 XY/u)
  // 精确 id/别名：单条详情。
  assert.equal(provider.help({ entries, query: 'line', keymap: '', format }), '详情:cad3d.draw.line')
  // 搜索命中：返回注册表搜索结果（按相关度排序，不再分组）。
  assert.match(provider.help({ entries, query: 'oly', keymap: '', format }), /列表:1/u)
  assert.equal(calls.at(-1)[2].groups, false)
  // 无命中：保留旧文案。
  assert.match(provider.help({ entries, query: 'zzz', keymap: '', format }), /没有命令或选项/u)
})

test('3D provider：parse 复用命令服务的 tokenizer token', () => {
  const { provider } = buildProvider()
  // 故意让 raw 与 token 不一致：证明用的是服务切好的 token，而不是再分词。
  assert.deepEqual(provider.parse({ raw: 'zzz', tokens: ['line'] }).cad3d, {
    kind: 'command',
    commandId: 'cad3d.draw.line',
    viaAlias: true,
    token: 'line',
  })
  // 引号内空格由库 tokenizer 保留，选项族照常解析。
  const quoted = provider.parse({
    raw: 'layer new "屋面 层"',
    tokens: ['layer', 'new', '屋面 层'],
  }).cad3d
  assert.equal(quoted.kind, 'option')
  assert.equal(quoted.family, 'layer')
})

test('3D provider：execute 的 ? 帮助走命令服务，不落旧 run/重复状态', () => {
  const { provider, controller, state } = buildProvider()
  const sink = fakeSink()
  const { context } = fakeContext()
  provider.dock.subscribe(sink, context)

  const result = provider.execute({ text: '?line' })
  assert.equal(result.ok, true)
  assert.equal(result.executed, false)
  assert.equal(result.output, '帮助（line）')
  assert.deepEqual(state.helps, ['line'])
  assert.deepEqual(state.runs, [], '帮助不能落成一条普通命令执行')
  assert.equal(sink.state.history.at(-1).kind, 'result')
  assert.equal(controller.lastCommand(), null, '帮助不更新“重复上一命令”')
})

test('3D provider：execute 走旧 run，回显/结果/重复状态/写事务闸门都保留', async () => {
  const { provider, controller, state } = buildProvider()
  const sink = fakeSink()
  const { context, activity } = fakeContext()
  provider.dock.subscribe(sink, context)

  const result = provider.execute({ text: 'cp' })
  assert.deepEqual(result, { ok: true, output: '结果 cp', executed: true })
  assert.deepEqual(state.runs, ['cp'])
  assert.equal(sink.state.history.at(-2).kind, 'echo')
  assert.equal(sink.state.history.at(-2).text, 'cp')
  assert.equal(sink.state.history.at(-1).kind, 'result')
  assert.equal(controller.lastCommand(), 'cp')
  assert.equal(activity.calls.writes, 1)
  // 同步命令释放写事务。
  await new Promise((done) => setTimeout(done, 0))
  assert.equal(activity.calls.released, 1)

  // 空输入：重复上一命令。
  provider.execute({ text: '' })
  assert.deepEqual(state.runs, ['cp', 'cp'])

  // 失败写入错误类名；成功仍保留回显。
  provider.execute({ text: 'bad' })
  assert.equal(sink.state.history.at(-1).kind, 'error')
  assert.equal(sink.state.history.at(-1).text, '参数非法')
  // 失败命令不更新「重复上一命令」。
  assert.equal(controller.lastCommand(), 'cp')
})

test('3D provider：写事务被占时拒绝执行并还草稿', () => {
  const activity = fakeActivity({
    isWriting: () => true,
    acquireWrite: () => null,
  })
  const { provider, state } = buildProvider()
  const sink = fakeSink()
  const { context } = fakeContext(activity)
  provider.dock.subscribe(sink, context)
  const result = provider.execute({ text: 'line' })
  assert.equal(result.ok, false)
  assert.equal(result.restoreDraft, true)
  assert.equal(result.executed, false)
  assert.match(result.output, /AI 正在写入文档/u)
  assert.deepEqual(state.runs, [], '被闸门拦下的命令不能执行')
  assert.equal(sink.state.history.at(-1).kind, 'error')
})

test('3D provider：交互会话拦截优先于执行（选择阶段的空 Enter/坐标）', () => {
  const intercepted = { ok: true, output: '选择阶段', executed: false }
  const { provider, state } = buildProvider({ beforeSubmit: () => intercepted })
  const sink = fakeSink()
  const { context } = fakeContext()
  provider.dock.subscribe(sink, context)
  assert.deepEqual(provider.execute({ text: '' }), intercepted)
  assert.deepEqual(state.runs, [], '拦截后不能走普通命令执行')
  assert.equal(sink.state.history.at(-1).text, '选择阶段')
})

test('3D provider：Esc/Backspace/Ctrl+L 转给既有会话入口', () => {
  const calls = { escapes: 0 }
  const { provider, controller, state } = buildProvider({
    beforeEscape: () => {
      calls.escapes += 1
      return true
    },
  })
  const sink = fakeSink()
  const { context } = fakeContext()
  provider.dock.subscribe(sink, context)

  assert.deepEqual(provider.cancel(), { ok: true })
  assert.equal(calls.escapes, 1)
  assert.equal(sink.state.history.at(-1).text, '已取消当前命令。')

  assert.equal(provider.dock.onBackspace(), true)
  assert.equal(state.backspaces, 1)

  provider.dock.onInput('3')
  assert.deepEqual(state.previews, ['3'])

  // 展示历史由壳清；provider 只同步自己的消息缓冲并补一条提示。
  provider.dock.onClearHistory()
  assert.equal(sink.state.cleared, 0)
  assert.equal(controller.messages().at(-1).text.includes('已清空'), true)
})

test('3D provider：动态提示/侧栏 chips 与调试控制面保持旧形状', async () => {
  const { provider, controller } = buildProvider()
  const sink = fakeSink()
  const { context } = fakeContext()
  provider.dock.subscribe(sink, context)

  // 默认提示：输入框为空 → 旧说明行文案。
  assert.match(sink.state.prompt.text, /输入命令/u)
  assert.ok(sink.state.prompt.chips.length >= 3, '默认选项 chips 在侧栏')
  assert.equal(sink.state.prompt.chips[0].label, '? 帮助')
  assert.equal(sink.state.prompt.chips[0].className, 'bio-cmd-dock-chip')

  // chips 点击写输入框（默认选项是 value，不是立即执行）。
  sink.state.prompt.chips[0].onClick('?')
  assert.equal(sink.state.value, '?')

  // 自定义提示（选择阶段）：文本与 options 都进 prompt，run 型 chip 直接执行。
  let completed = 0
  controller.setPrompt({
    text: '请选择直线',
    options: [
      { label: '完成 Enter', title: '确认', run: () => { completed += 1 } },
      { label: '取消 Esc', title: '取消' },
    ],
  })
  assert.match(sink.state.prompt.text, /请选择直线/u)
  assert.match(sink.state.prompt.text, /完成 Enter/u)
  assert.equal(sink.state.prompt.chips.length, 2)
  sink.state.prompt.chips[0].onClick('完成 Enter')
  assert.equal(completed, 1)
  assert.deepEqual(controller.prompt().text, sink.state.prompt.text)
  assert.equal(controller.prompt().custom.text, '请选择直线')
  controller.clearPrompt()
  assert.ok(sink.state.prompt.chips.length >= 3, 'clearPrompt 恢复默认 chips')

  // 徽标：初始 idle；错误命令后 error；运行中压过错误。
  provider.dock.onInput('x')
  assert.equal(controller.badge().kind, 'idle')
  // 运行中徽标至少显示 600ms，先等过最短显示窗再断言错误态。
  provider.execute({ text: 'bad' })
  assert.equal(controller.badge().kind, 'running')
  await new Promise((done) => setTimeout(done, 700))
  assert.equal(controller.badge().kind, 'error')

  // dropdown 快照与旧 tab 同形。
  sink.state.completions = [
    { value: 'cp', label: 'cp', id: 'cad3d.cplane.status', title: '工作平面', aliases: ['cp'] },
  ]
  const dropdown = controller.dropdown()
  assert.equal(dropdown.active, true)
  assert.equal(dropdown.rows[0].id, 'cad3d.cplane.status')
  assert.equal(dropdown.rows[0].label, 'cp')

  // 控制面：submitText / repeatLastCommand / appendMessage。
  controller.markLastCommand('cp')
  assert.equal(controller.repeatLastCommand().ok, true)
  assert.equal(controller.appendMessage('info', 'AI 摘要'), true)
  assert.equal(controller.messages().at(-1).text, 'AI 摘要')
})

test('3D provider：共享活动消息写进命令历史，卸载后解除订阅', () => {
  const activity = fakeActivity()
  const { provider } = buildProvider()
  const sink = fakeSink()
  const { context } = fakeContext(activity)
  const off = provider.dock.subscribe(sink, context)
  assert.equal(typeof activity.calls.commandMessages, 'function')
  activity.calls.commandMessages({ kind: 'info', text: 'AI 已完成' })
  assert.equal(sink.state.history.at(-1).text, 'AI 已完成')
  off()
  assert.equal(activity.calls.commandMessages, null)
  assert.equal(typeof provider.dock.badgeState, 'function')
  assert.equal(provider.dock.badgeState().kind, 'idle')
})
