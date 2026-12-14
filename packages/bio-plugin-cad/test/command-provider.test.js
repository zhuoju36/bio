/**
 * 二维 `CommandProvider` 契约测试（P342）。
 *
 * 用假视口钉住迁移边界：
 *  - 修复前的解析/补全数据仍来自 `command-line.js`（不改命令语义）；
 *  - `execute` / `cancel` 原样转发视口入口；
 *  - dock 只声明定位器/事件桥，注册 tab 不在 CAD 插件里；
 *  - 视口缺失时给可操作错误，而不是抛异常。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CAD_COMMAND_HISTORY_CONTEXT,
  CAD_COMMAND_PROVIDER_ID,
  buildCadCommandDefinitions,
  createCadCommandProvider,
} from '../client/command-provider.js'

function fakeViewport(overrides = {}) {
  const state = {
    run: [],
    cancelled: 0,
    prompt: { text: '直线：指定起点', active: true, step: 0 },
  }
  return {
    state,
    commandPrompt: () => state.prompt,
    runCommandLine(text) {
      state.run.push(text)
      if (text === 'bad') return { ok: false, message: '参数非法' }
      return { ok: true }
    },
    cancelCommand() {
      state.cancelled += 1
      return { ok: true, message: '已取消当前命令' }
    },
    ...overrides,
  }
}

test('2D provider：命令定义由既有别名表派生，中文别名优先作标题', () => {
  const definitions = buildCadCommandDefinitions()
  const line = definitions.find((definition) => definition.id === 'tool:line')
  assert.ok(line !== undefined)
  assert.equal(line.title, '直线')
  assert.ok(line.aliases.includes('line'))
  assert.ok(line.aliases.includes('l'))
  assert.ok(line.aliases.includes('直线'))
  assert.ok(definitions.every((definition) => definition.id.startsWith('tool:') || definition.id.startsWith('cmd:')))
  // 同一命令只出现一次（按 command id 归并别名）。
  assert.equal(new Set(definitions.map((definition) => definition.id)).size, definitions.length)
})

test('2D provider：id/历史 context/dock 定位器是稳定契约', () => {
  const provider = createCadCommandProvider({ viewportOf: () => null })
  assert.equal(provider.id, CAD_COMMAND_PROVIDER_ID)
  assert.equal(provider.historyContext, CAD_COMMAND_HISTORY_CONTEXT)
  assert.equal(provider.dock.tab.id, 'bio-plugin-command.command')
  assert.equal(provider.dock.tab.key, 'command')
  assert.equal(provider.dock.className, 'bio-cad-cmd')
  assert.equal(provider.dock.entryClassName, 'bio-cad-cmd-entry')
  assert.deepEqual(provider.dock.roles, {
    dock: 'cad-command-dock',
    history: 'cad-command-history',
    prompt: 'cad-command-prompt',
    input: 'cad-command-input',
  })
  assert.deepEqual(
    provider.dock.chips.map((chip) => chip.label),
    ['完成', '取消'],
  )
})

test('2D provider：parse 复用坐标/文字/别名语法，只产出扩展数据', () => {
  const viewport = fakeViewport()
  const provider = createCadCommandProvider({ viewportOf: () => viewport })
  assert.deepEqual(provider.parse({ raw: '100,200' }).cad2d, {
    kind: 'point',
    point: [100, 200],
  })
  assert.deepEqual(provider.parse({ raw: 'l' }).cad2d, {
    kind: 'command',
    commandId: 'tool:line',
  })
  assert.deepEqual(provider.parse({ raw: 'hello world' }).cad2d, {
    kind: 'unknown',
    text: 'hello world',
  })
  // 等文字状态：整行都是文字内容（含空格）。
  viewport.state.prompt = { text: '输入文字内容', active: true, step: 'text' }
  assert.deepEqual(provider.parse({ raw: '屋面 层' }).cad2d, {
    kind: 'text',
    text: '屋面 层',
  })
})

test('2D provider：parse 在字高/角度阶段把数字交给会话，内容阶段整行当文字', () => {
  const viewport = fakeViewport()
  const provider = createCadCommandProvider({ viewportOf: () => viewport })

  // 字高阶段：acceptsNumber 成立、awaitingText 不成立。
  viewport.state.prompt = {
    text: '文字高度（Enter 使用默认 300）（Esc 取消）',
    active: true,
    step: 'height',
    acceptsNumber: true,
    awaitingText: false,
  }
  const height = provider.parse({ raw: '150' })
  assert.deepEqual(height.cad2d, { kind: 'number', value: 150 })
  assert.equal(height.awaitingText, false)
  assert.deepEqual(provider.parse({ raw: ' 150 ' }).cad2d, { kind: 'number', value: 150 })

  // 角度阶段：数字同样交给会话（可为负数）。
  viewport.state.prompt = {
    text: '旋转角度（度，Enter 使用 0）（Esc 取消）',
    active: true,
    step: 'angle',
    acceptsNumber: true,
    awaitingText: false,
  }
  const angle = provider.parse({ raw: '-45' })
  assert.deepEqual(angle.cad2d, { kind: 'number', value: -45 })
  assert.equal(angle.awaitingText, false)

  // 内容阶段：整行（含空格/逗号/数字）都是文字，而不是坐标或数字。
  viewport.state.prompt = {
    text: '输入文字内容，回车确认（Esc 取消）',
    active: true,
    step: 'text',
    acceptsNumber: false,
    awaitingText: true,
  }
  const content = provider.parse({ raw: '标高 3.000, 30' })
  assert.deepEqual(content.cad2d, { kind: 'text', text: '标高 3.000, 30' })
  assert.equal(content.awaitingText, true)
  assert.deepEqual(provider.parse({ raw: '30' }).cad2d, { kind: 'text', text: '30' })
})

test('2D provider：execute/cancel 原样转发视口入口', () => {
  const viewport = fakeViewport()
  const provider = createCadCommandProvider({ viewportOf: () => viewport })
  assert.deepEqual(provider.execute({ text: 'line' }), { ok: true, executed: true, data: { ok: true } })
  assert.deepEqual(provider.execute({ text: 'bad' }), {
    ok: false,
    message: '参数非法',
    data: { ok: false, message: '参数非法' },
  })
  assert.deepEqual(viewport.state.run, ['line', 'bad'])
  assert.deepEqual(provider.cancel(), { ok: true, message: '已取消当前命令' })
  assert.equal(viewport.state.cancelled, 1)
})

test('2D provider：视口未就绪时 execute 给可操作错误并通知宿主', () => {
  const notices = []
  const provider = createCadCommandProvider({
    viewportOf: () => null,
    notify: (message, kind) => notices.push({ message, kind }),
  })
  const result = provider.execute({ text: 'line' })
  assert.equal(result.ok, false)
  assert.match(result.message, /图纸视口尚未就绪/u)
  assert.deepEqual(notices, [{ message: result.message, kind: 'error' }])
  assert.deepEqual(provider.cancel(), { ok: true })
})

test('2D provider：帮助/补全走命令服务，provider 只提供命令元数据', () => {
  const viewport = fakeViewport()
  const calls = []
  const provider = createCadCommandProvider({
    viewportOf: () => viewport,
    help: (query) => {
      calls.push(query)
      return `帮助（${query}）`
    },
  })
  // P346：候选数据源是命令服务按注册表算好的 items；provider 只保留 2D 的
  // “别名前缀、返回短名”口径（`li` 不会因为 id 包含命中冒出 polyline）。
  const items = [
    { value: 'line', id: 'tool:line', aliases: ['l', 'line'] },
    { value: 'pl', id: 'tool:polyline', aliases: ['pl', 'polyline'] },
    { value: 'la', id: 'cmd:layerManager', aliases: ['la', 'layer'] },
  ]
  assert.deepEqual(provider.completion('li', items), ['line'])
  assert.deepEqual(provider.completion('l', items), ['line', 'la'])
  assert.deepEqual(provider.completion('', items), [])
  assert.deepEqual(provider.completion('zzz', items), [])
  const line = provider.commands().find((definition) => definition.id === 'tool:line')
  assert.ok(line.aliases.includes('l'))
  assert.equal(line.meta.groupLabel, '二维工具')

  // `?` 不经过视口：帮助文本来自命令服务，事件桥把它写进展示历史。
  const dispatched = []
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent(event) {
      dispatched.push(event)
      return true
    },
  }
  globalThis.CustomEvent = class CustomEvent {
    constructor(type, init) {
      this.type = type
      this.detail = init?.detail
    }
  }
  try {
    const result = provider.execute({ text: '?line' })
    assert.equal(result.ok, true)
    assert.equal(result.executed, false)
    assert.equal(result.output, '帮助（line）')
    assert.deepEqual(calls, ['line'])
    assert.deepEqual(viewport.state.run, [], '帮助不能落到视口变成“未知命令”')
    assert.equal(dispatched.length, 1)
    assert.deepEqual(dispatched[0].detail, { kind: 'info', text: '帮助（line）' })
  } finally {
    delete globalThis.window
    delete globalThis.CustomEvent
  }

  // 没有帮助入口（旧宿主）：`?` 保持原样交给视口，行为不回退成静默。
  const legacy = createCadCommandProvider({ viewportOf: () => viewport })
  assert.equal(legacy.execute({ text: '?' }).ok, true)
  assert.deepEqual(viewport.state.run, ['?'])
})

test('2D provider：键位说明由命令服务统一提供，2D 只追加坐标差异', () => {
  const provider = createCadCommandProvider({
    viewportOf: () => fakeViewport(),
    keymapText: 'Enter 执行 · Esc 取消 · Tab 补全',
  })
  assert.match(provider.dock.hint, /Enter 执行/u)
  assert.match(provider.dock.hint, /坐标 x,y/u)
})

test('2D provider：dock 订阅桥转发历史/提示/键入', () => {
  const provider = createCadCommandProvider({ viewportOf: () => fakeViewport() })

  const listeners = new Map()
  globalThis.window = {
    addEventListener(type, handler) {
      listeners.set(type, handler)
    },
    removeEventListener(type) {
      listeners.delete(type)
    },
  }
  try {
    const events = []
    const off = provider.dock.subscribe({
      append: (kind, text) => events.push(['append', kind, text]),
      setPrompt: (text, active) => events.push(['prompt', text, active]),
      activate: () => events.push(['activate']),
      activateText: (text) => events.push(['text', text]),
    })
    listeners.get('bio:draft-command-message')({ detail: { kind: 'error', text: '未知命令' } })
    listeners.get('bio:draft-command-prompt')({ detail: { text: '指定下一点', active: true } })
    listeners.get('bio:draft-typing')({ detail: { text: 'l' } })
    assert.deepEqual(events, [
      ['append', 'error', '未知命令'],
      ['prompt', '指定下一点', true],
      ['text', 'l'],
    ])
    off()
    assert.equal(listeners.size, 0, '卸载要摘掉三个视口事件监听')
  } finally {
    delete globalThis.window
  }

  assert.deepEqual(provider.dock.initialPrompt(), { text: '直线：指定起点', active: true })
})

test('2D provider：携带 chips 时转发可点击子选项与 onBackspace', () => {
  let backspaced = 0
  const vp = fakeViewport({
    backspaceCommand() {
      backspaced += 1
      return true
    },
  })
  vp.state.prompt = {
    text: '多段线：指定下一点或 [闭合(C)/放弃(U)]',
    active: true,
    chips: [{ label: '闭合(C)', value: 'c' }],
  }
  const provider = createCadCommandProvider({ viewportOf: () => vp })
  const init = provider.dock.initialPrompt()
  assert.equal(init.chips.length, 1)
  assert.equal(init.chips[0].label, '闭合(C)')
  init.chips[0].onClick()
  assert.deepEqual(vp.state.run, ['c'])
  assert.equal(provider.dock.onBackspace(), true)
  assert.equal(backspaced, 1)
})

test('2D provider：dock.onInput 派发动态输入回显事件（带 provider id 与原文）', () => {
  const dispatched = []
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent(event) {
      dispatched.push(event)
      return true
    },
  }
  globalThis.CustomEvent = class CustomEvent {
    constructor(type, init) {
      this.type = type
      this.detail = init?.detail
    }
  }
  try {
    const provider = createCadCommandProvider({ viewportOf: () => fakeViewport() })
    provider.dock.onInput('5000')
    provider.dock.onInput('')
    provider.dock.onInput(123)
    assert.equal(dispatched.length, 3)
    assert.equal(dispatched[0].type, 'bio:draft-command-input')
    assert.deepEqual(dispatched[0].detail, {
      providerId: CAD_COMMAND_PROVIDER_ID,
      text: '5000',
    })
    assert.deepEqual(dispatched[1].detail, {
      providerId: CAD_COMMAND_PROVIDER_ID,
      text: '',
    })
    assert.deepEqual(dispatched[2].detail, {
      providerId: CAD_COMMAND_PROVIDER_ID,
      text: '',
    })
  } finally {
    delete globalThis.window
    delete globalThis.CustomEvent
  }

  // 没有 window 的宿主（SSR/单测）：onInput 静默返回，不抛错。
  const provider = createCadCommandProvider({ viewportOf: () => fakeViewport() })
  assert.doesNotThrow(() => provider.dock.onInput('5000'))
})
