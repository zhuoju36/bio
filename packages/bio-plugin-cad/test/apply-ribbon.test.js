/**
 * 插件装配层的功能区接线测试。
 *
 * 这里不 mount 视口（视口的内部状态由 viewport.smoke.test.js 覆盖），只验证：
 *  - cad-only 装配 CAD 自己的页签与全部命令；
 *  - struct profile 不注册 CAD 页签（结构功能区保持原样）；
 *  - 视口状态事件 → api.refreshRibbon()；dispose 后摘掉监听与命令。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { COMMANDS } from '../client/commands.js'

/** 最小 window：只记录监听器，供事件分发断言。 */
function installWindow() {
  const listeners = new Map()
  globalThis.window = {
    __draftViewportApi: undefined,
    addEventListener(type, handler) {
      const list = listeners.get(type) ?? []
      list.push(handler)
      listeners.set(type, list)
    },
    removeEventListener(type, handler) {
      listeners.set(
        type,
        (listeners.get(type) ?? []).filter((item) => item !== handler),
      )
    },
    dispatchEvent(event) {
      for (const handler of listeners.get(event.type) ?? []) handler(event)
      return true
    },
  }
  globalThis.CustomEvent = class {
    constructor(type) {
      this.type = type
    }
  }
  return listeners
}

function makeApi(profile) {
  const state = { tabs: [], commands: [], refreshCount: 0, notices: [] }
  const api = {
    profile,
    params: new URLSearchParams(),
    notify(message, kind) {
      state.notices.push({ message, kind })
    },
    refreshRibbon() {
      state.refreshCount += 1
    },
    registerPanel() {
      return () => {}
    },
    registerRibbonTab(tab) {
      state.tabs.push(tab)
      return () => {
        state.tabs = state.tabs.filter((candidate) => candidate !== tab)
      }
    },
    registerRibbonCommand(command) {
      state.commands.push(command)
      return () => {
        state.commands = state.commands.filter((candidate) => candidate !== command)
      }
    },
    tools: {
      register() {
        return () => {}
      },
      list() {
        return []
      },
      functions() {
        return []
      },
      call() {
        return Promise.resolve({ ok: true })
      },
    },
  }
  return { api, state }
}

const plugin = (await import('../client/index.js')).default

test('装配：cad-only 注册 CAD 页签 + 全部命令，状态事件驱动 refreshRibbon', () => {
  const listeners = installWindow()
  const { api, state } = makeApi({ capabilities: { struct: false } })

  const dispose = plugin.apply(api)
  try {
    assert.equal(state.tabs.length, 4)
    assert.deepEqual(
      state.tabs.map((tab) => tab.id),
      ['cad.start', 'cad.manage', 'cad.layout', 'cad.annotate'],
    )
    for (const tab of state.tabs) {
      assert.equal(typeof tab.title, 'function', '页签标题是函数，切语言可重新求值')
      assert.ok(tab.order < 100)
    }
    assert.equal(state.tabs[0].title(), '绘图')
    assert.equal(state.tabs[1].title(), '管理')
    assert.equal(state.tabs[2].title(), '布局')
    assert.equal(state.tabs[3].title(), '注释')
    // 按钮只包含注册表里没 hidden 的条目；捕捉/正交/栅格开关不在功能区。
    const visible = Object.entries(COMMANDS).filter(([, entry]) => entry.hidden !== true)
    assert.equal(state.commands.length, visible.length)
    assert.ok(
      state.commands.every((command) =>
        ['cad.start', 'cad.manage', 'cad.layout', 'cad.annotate', 'file'].includes(command.tab),
      ),
    )
    assert.ok(!state.commands.some((command) => command.id === 'cad.snap.endpoint'))

    // 视口状态变化 → 外壳功能区刷新（按钮 enabled/checked 才能跟着选择变）
    const before = state.refreshCount
    globalThis.window.dispatchEvent(new CustomEvent('bio:draft-state-change'))
    assert.equal(state.refreshCount, before + 1)

    // 视口不存在时点按钮不抛错，而是给一条可读提示
    const line = state.commands.find((command) => command.id === 'cad.tool.line')
    assert.ok(line !== undefined)
    line.run()
    // 这个 api 没有 services：apply 时还会有一条"选择服务未发布"的降级提示。
    const viewportNotice = state.notices.find((notice) =>
      /图纸视口尚未就绪/.test(notice.message),
    )
    assert.ok(viewportNotice !== undefined)
    assert.equal(viewportNotice.kind, 'error')
    assert.ok(
      state.notices.some((notice) => /api\.services/.test(notice.message)),
      '旧宿主应有一条选择服务降级提示',
    )
  } finally {
    dispose()
  }

  assert.equal(state.tabs.length, 0, 'dispose 要注销 CAD 页签')
  assert.equal(state.commands.length, 0, 'dispose 要注销全部 CAD 命令')
  assert.equal(listeners.get('bio:draft-state-change')?.length ?? 0, 0, 'dispose 要摘掉状态监听')
})

test('装配：struct profile 不注册 CAD 页签（结构功能区保持原样）', () => {
  installWindow()
  const { api, state } = makeApi({ capabilities: { struct: true } })
  const dispose = plugin.apply(api)
  try {
    assert.equal(state.tabs.length, 0)
    assert.equal(state.commands.length, 0)
  } finally {
    dispose()
  }
})

test('装配：老宿主没有功能区 API 时告警，不抛错（快捷键/右键菜单仍可用）', () => {
  installWindow()
  const { api } = makeApi({ capabilities: { struct: false } })
  delete api.registerRibbonTab
  delete api.registerRibbonCommand
  const warnings = []
  const original = console.warn
  console.warn = (...args) => warnings.push(args.join(' '))
  try {
    const dispose = plugin.apply(api)
    dispose()
    assert.ok(warnings.some((message) => message.includes('没有功能区 API')))
  } finally {
    console.warn = original
  }
})
