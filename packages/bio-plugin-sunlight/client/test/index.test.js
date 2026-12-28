/**
 * 日照插件**装配面**测试（`client/index.js`）。
 *
 * 用假宿主 facade 跑生产 `apply()`，钉住 ADR-0064 M1 的装配契约：
 *
 *  - 「日照」页签 `id: 'sunlight'`、`order: 95`（变换 90 之后、工具 1000 之前）；
 *  - 四条命令的 id / 分组 / 勾选态随状态变化；
 *  - 参数面板 id 带命名空间；场景 provider 真的注册进 `api.viewport`；
 *  - `api.viewport` / `registerRibbonTab` / `registerRibbonCommand` 缺席时
 *    **明确降级**（notify 可读原因、命令 disabled），不假装成功；
 *  - 卸载时把 provider 从视口服务摘掉。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import plugin, { PLUGIN_ID, SUNLIGHT_COMMAND_IDS, SUNLIGHT_TAB } from '../index.js'
import { SUNLIGHT_PANEL_ID } from '../panel.js'
import { SUNLIGHT_ANALYSIS_PANEL_ID } from '../analysis-panel.js'
import { SUNLIGHT_HEATMAP_PROVIDER_ID } from '../analysis/heatmap-provider.js'
import { SUNLIGHT_SCENE_PROVIDER_ID } from '../scene-provider.js'
import { createStubDocument, findByData } from './dom-stub.js'

function createFakeViewport({ withRegister = true } = {}) {
  const registered = []
  const viewport = {
    attached: false,
    sceneMesh: () => null,
    onSceneMeshChange: () => () => {},
  }
  if (withRegister) {
    viewport.registerSceneProvider = (provider) => {
      registered.push(provider)
      return () => {
        const index = registered.indexOf(provider)
        if (index !== -1) registered.splice(index, 1)
      }
    }
  }
  return { viewport, registered }
}

function createSiteService(initialContext) {
  let current = initialContext
  const listeners = new Set()
  return {
    get: () => current,
    subscribe(listener) {
      listeners.add(listener)
      listener(current)
      return () => listeners.delete(listener)
    },
    setContext(next) {
      current = next
      for (const listener of [...listeners]) listener(current)
    },
  }
}

/** 宿主 `PluginServices` 的最小替身（与 bio-ui 的 provide/get/subscribe 同语义）。 */
function createFakeServices(initial = null) {
  const values = new Map()
  const listeners = new Map()
  if (initial !== null) values.set('site.context.v1', initial)
  function notify(id, value) {
    for (const listener of [...(listeners.get(id) ?? [])]) listener(value)
  }
  return {
    get(id) {
      return values.get(id)
    },
    provide(id, value) {
      values.set(id, value)
      notify(id, value)
      return () => {
        values.delete(id)
        notify(id, undefined)
      }
    },
    subscribe(id, listener) {
      const set = listeners.get(id) ?? new Set()
      set.add(listener)
      listeners.set(id, set)
      if (values.has(id)) listener(values.get(id))
      return () => {
        set.delete(listener)
      }
    },
  }
}

function createFakeApi({
  viewport = null,
  ribbon = true,
  toolRegistry = false,
  services = undefined,
} = {}) {
  const tabs = []
  const commands = []
  const panels = []
  const notifications = []
  const registeredTools = []
  const api = {
    shell: {},
    ui: {},
    tools: { list: () => [], functions: () => [], call: async () => ({}) },
    params: new URLSearchParams(),
    viewport,
    notify(message, kind) {
      notifications.push({ message, kind })
    },
    refreshRibbon() {},
    registerPanel(panel) {
      panels.push(panel)
      return () => {
        const index = panels.indexOf(panel)
        if (index !== -1) panels.splice(index, 1)
      }
    },
    registerRegionContribution: () => () => {},
    registerSettingsSection: () => () => {},
    setWorkspaces() {},
    onWorkspaceChange: () => () => {},
    setStatus() {},
    injectStylesOnce: () => () => {},
  }
  if (services !== undefined) api.services = services
  if (toolRegistry) {
    api.tools.register = (tool) => {
      registeredTools.push(tool)
      return () => {
        const index = registeredTools.indexOf(tool)
        if (index !== -1) registeredTools.splice(index, 1)
      }
    }
  }
  if (ribbon) {
    api.registerRibbonTab = (tab) => {
      tabs.push(tab)
      return () => tabs.splice(tabs.indexOf(tab), 1)
    }
    api.registerRibbonCommand = (command) => {
      commands.push(command)
      return () => commands.splice(commands.indexOf(command), 1)
    }
  }
  return { api, tabs, commands, panels, notifications, registeredTools }
}

function applyPlugin(options = {}) {
  const harness = createFakeApi(options)
  const unload = plugin.apply(harness.api)
  return { ...harness, unload }
}

function commandOf(commands, id) {
  const command = commands.find((candidate) => candidate.id === id)
  assert.ok(command !== undefined, `缺少命令 ${id}`)
  return command
}

/** 普通 Ribbon 按钮都必须有独立的内联 SVG 图标，不能靠宿主退化成标题首字。 */
function assertRibbonIcons(commands) {
  const buttons = commands.filter((command) => command.kind !== 'dropdown')
  assert.ok(buttons.length > 0, '应至少注册一条普通 Ribbon 命令')
  for (const command of buttons) {
    assert.equal(typeof command.icon, 'string', `${command.id} 缺 icon（会退化成标题首字）`)
    assert.match(command.icon, /^<svg /, `${command.id} 的 icon 必须是内联 SVG`)
    assert.match(command.icon, /viewBox="0 0 24 24"/, `${command.id} 的 icon 应为 24×24`)
    assert.match(command.icon, /stroke="currentColor"/, `${command.id} 的 icon 只能用 currentColor`)
    assert.match(command.icon, /aria-hidden="true"/, `${command.id} 的 icon 应 aria-hidden`)
  }
  assert.equal(
    new Set(buttons.map((command) => command.icon)).size,
    buttons.length,
    '不同命令不能共用同一个通用图标',
  )
}

test('插件身份：id 与清单一致，apply 返回卸载函数', () => {
  assert.equal(plugin.id, 'bio-plugin-sunlight')
  assert.equal(PLUGIN_ID, 'bio-plugin-sunlight')
  const { unload } = applyPlugin({ viewport: createFakeViewport().viewport })
  assert.equal(typeof unload, 'function')
  unload()
})

test('「日照」页签：id/order 95/空态可读；四条命令按分组注册', () => {
  const { viewport } = createFakeViewport()
  const { tabs, commands, unload } = applyPlugin({ viewport })
  try {
    assert.equal(tabs.length, 1)
    const tab = tabs[0]
    assert.equal(tab.id, 'sunlight')
    assert.equal(SUNLIGHT_TAB.order, 95)
    assert.equal(tab.order, 95)
    assert.equal(tab.title(), '日照')
    assert.equal(typeof tab.empty?.title(), 'string')

    assert.deepEqual(
      commands.map((command) => command.id),
      [
        'sunlight.toggle',
        'sunlight.now',
        'sunlight.date',
        'sunlight.shadow',
      ],
    )
    for (const command of commands) {
      assert.equal(command.tab, 'sunlight')
      assert.ok(command.group.length > 0)
      assert.equal(command.enabled(), true)
    }
    assert.equal(commandOf(commands, SUNLIGHT_COMMAND_IDS.toggle).group, 'sunlight-time')
    assert.equal(commandOf(commands, SUNLIGHT_COMMAND_IDS.date).group, 'sunlight-site')
    assertRibbonIcons(commands)
  } finally {
    unload()
  }
})

test('命令行为：轨迹/阴影开关翻勾选态，计算日在四个预设之间循环', () => {
  const { viewport } = createFakeViewport()
  const { commands, unload } = applyPlugin({ viewport })
  try {
    const toggle = commandOf(commands, SUNLIGHT_COMMAND_IDS.toggle)
    assert.equal(toggle.checked(), true)
    toggle.run({})
    assert.equal(toggle.checked(), false)
    toggle.run({})
    assert.equal(toggle.checked(), true)

    const shadow = commandOf(commands, SUNLIGHT_COMMAND_IDS.shadow)
    assert.equal(shadow.checked(), true)
    assert.match(shadow.title(), /开/)
    shadow.run({})
    assert.equal(shadow.checked(), false)
    assert.match(shadow.title(), /关/)

    const date = commandOf(commands, SUNLIGHT_COMMAND_IDS.date)
    const seen = []
    for (let index = 0; index < 5; index += 1) {
      seen.push(date.title())
      date.run({})
    }
    // 预设顺序是大寒 → 冬至 → 夏至 → 春秋分；默认冬至，所以先到夏至。
    assert.match(seen[0], /冬至日/)
    assert.match(seen[1], /夏至日/)
    assert.match(seen[2], /春秋分/)
    assert.match(seen[3], /大寒日/)
    assert.match(seen[4], /冬至日/)
  } finally {
    unload()
  }
})

test('参数面板与场景 provider：M1 设置 + M2 分析两个面板，两个 provider 都注册进视口服务', () => {
  const { viewport, registered } = createFakeViewport()
  const { panels, unload } = applyPlugin({ viewport })
  try {
    assert.equal(panels.length, 2)
    assert.equal(panels[0].id, SUNLIGHT_PANEL_ID)
    assert.equal(panels[0].id, 'bio-plugin-sunlight.settings')
    assert.equal(panels[0].slot, 'right')
    assert.equal(panels[1].id, SUNLIGHT_ANALYSIS_PANEL_ID)
    assert.equal(panels[1].id, 'bio-plugin-sunlight.analysis')
    assert.equal(panels[1].slot, 'right')

    assert.equal(registered.length, 2)
    assert.equal(registered[0].id, SUNLIGHT_SCENE_PROVIDER_ID)
    assert.equal(registered[0].id, 'bio-plugin-sunlight.scene')
    assert.equal(registered[1].id, SUNLIGHT_HEATMAP_PROVIDER_ID)
    assert.equal(registered[1].id, 'bio-plugin-sunlight.analysis.heatmap')
  } finally {
    unload()
  }
  assert.equal(registered.length, 0, '卸载必须把 provider 从视口服务摘掉')
})

test('api.viewport 缺失：notify 说明原因、命令禁用、面板仍注册（读数可用）', () => {
  const { api, tabs, commands, panels, notifications, unload } = applyPlugin({ viewport: null })
  try {
    assert.equal(tabs.length, 1, '页签仍注册：面板是可用入口')
    assert.equal(commands.length, 4)
    for (const command of commands) {
      assert.equal(command.enabled(), false)
      assert.match(command.disabledReason(), /三维视口未就绪/)
    }
    assert.equal(panels.length, 2)
    assert.ok(notifications.some((note) => /三维视口未就绪/.test(note.message)))
    // 真正点下去也不能假装成功：notify 可读原因，不改状态。
    const toggle = commandOf(commands, SUNLIGHT_COMMAND_IDS.toggle)
    const before = toggle.checked()
    toggle.run({})
    assert.equal(toggle.checked(), before)
    assert.ok(notifications.some((note) => /三维视口未就绪/.test(note.message)))
    assert.equal(api.viewport, null)
  } finally {
    unload()
  }
})

test('api.viewport 存在但没有 registerSceneProvider：明确说缺哪个方法', () => {
  const { viewport } = createFakeViewport({ withRegister: false })
  const { notifications, unload } = applyPlugin({ viewport })
  try {
    assert.ok(
      notifications.some((note) => /registerSceneProvider/.test(note.message)),
      '降级信息必须点出缺失的方法名，而不是笼统失败',
    )
  } finally {
    unload()
  }
})

test('宿主没有功能区 API：notify 明确缺的是 registerRibbonTab/registerRibbonCommand', () => {
  const { viewport } = createFakeViewport()
  const { notifications, unload } = applyPlugin({ viewport, ribbon: false })
  try {
    assert.ok(notifications.some((note) => /registerRibbonTab/.test(note.message)))
    assert.ok(notifications.some((note) => /registerRibbonCommand/.test(note.message)))
    assert.ok(notifications.every((note) => note.kind === 'error'))
  } finally {
    unload()
  }
})

/* ── M3：AI 工具注册 ───────────────────────────────────────────── */

test('M3：sunlight.* 四个工具登记进 api.tools，卸载后全部注销', () => {
  const { viewport } = createFakeViewport()
  const { registeredTools, unload } = applyPlugin({ viewport, toolRegistry: true })
  try {
    assert.deepEqual(
      registeredTools.map((tool) => tool.name),
      [
        'sunlight.get_state',
        'sunlight.set_city',
        'sunlight.run_analysis',
        'sunlight.export_report',
      ],
    )
    for (const tool of registeredTools) {
      assert.equal(tool.namespace, 'sunlight')
      assert.equal(typeof tool.handler, 'function')
      assert.ok(['read', 'reversible', 'irreversible'].includes(tool.impact))
    }
    // 注册顺序稳定（AI 侧 KV 缓存不会每轮失效）。
    assert.equal(registeredTools.length, 4)
  } finally {
    unload()
  }
  assert.equal(registeredTools.length, 0, '卸载后不留悬空工具实现')
})

test('M3：宿主没有 api.tools 时跳过注册并 warn，面板/命令照常工作', () => {
  const { viewport } = createFakeViewport()
  const { registeredTools, panels, commands, unload } = applyPlugin({ viewport })
  try {
    assert.equal(registeredTools.length, 0)
    assert.equal(panels.length, 2, '两个面板仍然注册')
    assert.equal(commands.length, 4)
  } finally {
    unload()
  }
})

test('M2 场地联动：site.context.v1 作为默认值，面板来源显示「场地」；用户覆盖后不再被覆盖', async () => {
  globalThis.window = {}
  const service = createSiteService({
    version: 1,
    location: { cityName: '北京', lat: 39.9, lng: 116.4, trueNorthDeg: 30 },
    contextOccluders: ['body-a', 'body-b'],
    terrain: { kind: 'elevation', elevation: 12000 },
  })
  const services = createFakeServices(service)
  const { viewport } = createFakeViewport()
  const { panels, unload } = applyPlugin({ viewport, services })
  try {
    const state = globalThis.window.__bioSunlight.state
    assert.equal(state.get().latitude, 39.9)
    assert.equal(state.get().longitude, 116.4)
    assert.equal(state.get().trueNorthDeg, 30)
    assert.equal(state.get().locationSource, 'site')
    assert.equal(state.get().trueNorthSource, 'site')
    assert.equal(state.get().cityId, 'beijing')
    // 场地不提供时区/气候区：沿用日照本地值，不猜。
    assert.equal(state.get().timeZoneOffsetMinutes, 480)
    assert.equal(state.get().climateZone, 'II')

    const settingsPanel = panels.find((panel) => panel.id === SUNLIGHT_PANEL_ID)
    const doc = createStubDocument()
    const container = doc.createElement('div')
    const unmount = settingsPanel.mount(container, {
      workspaceId: null,
      flash() {},
      region() {
        throw new Error('no region')
      },
      setData() {},
    })
    const byRole = (role) => findByData(container, 'role', role)[0]
    assert.equal(byRole('sunlight-readout-location-source').textContent, '场地')
    assert.equal(byRole('sunlight-readout-true-north-source').textContent, '场地')
    assert.match(byRole('sunlight-readout-site-terrain').textContent, /12000\.0 mm/)

    // 用户改真北 → 来源变本地；场地再改真北不覆盖，位置仍跟随场地。
    const trueNorthInput = byRole('sunlight-true-north')
    trueNorthInput.value = '15'
    trueNorthInput.dispatch('input')
    assert.equal(state.get().trueNorthDeg, 15)
    assert.equal(state.get().trueNorthSource, 'local')
    assert.equal(byRole('sunlight-readout-true-north-source').textContent, '本地')

    service.setContext({
      version: 1,
      location: { cityName: '北京', lat: 39.95, lng: 116.45, trueNorthDeg: 45 },
      contextOccluders: [],
      terrain: { kind: 'elevation', elevation: 5000 },
    })
    assert.equal(state.get().trueNorthDeg, 15, '用户覆盖后以用户为准')
    assert.equal(state.get().latitude, 39.95, '位置来源仍是场地，跟随场地')
    assert.equal(state.get().locationSource, 'site')
    assert.match(byRole('sunlight-readout-site-terrain').textContent, /5000\.0 mm/)
    unmount()
  } finally {
    unload()
    delete globalThis.window
  }
})
