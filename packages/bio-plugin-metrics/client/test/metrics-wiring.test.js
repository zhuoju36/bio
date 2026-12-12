/**
 * 「指标」插件的**装配面**测试（`client/index.js`，ADR-0067 M1 §2/§5）。
 *
 * 钉住 M1 的装配契约：
 *
 *  - 「指标」页签 `id: 'metrics'`、`order: 93`（场地 92 之后、日照 95 之前）；
 *  - 三条命令 `metrics.dashboard` / `metrics.recompute` / `metrics.export` 落在
 *    稳定分组里，命令标题带 KPI 摘要（`FAR 1.00`），状态变化后 `refreshRibbon()`
 *    被调用；
 *  - `metrics.export` 只给"M2 提供"的可读提示，**不生成任何文件**；
 *  - 面板注册/注销，`api.shell.openPanel` 打开的是看板；
 *  - `site.context.v1` 与 `sceneMesh` 两个订阅在卸载后**都解除**；
 *  - `window.__bioMetrics = { state, lastResult, recompute }` 存在并在卸载时摘除；
 *  - 旧宿主（没有功能区 API / 面板 API / 视口 / 服务注册表）各自可读降级。
 */

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'

import plugin, {
  METRICS_COMMAND_IDS,
  METRICS_GROUPS,
  METRICS_PANEL_ID,
  METRICS_TAB,
  PLUGIN_ID,
  kpiSummary,
} from '../index.js'
import { METRICS_SITE_SERVICE_ID } from '../metrics-live.js'
import { createStubDocument } from './dom-stub.js'

const SITE_CONTEXT = {
  version: 1,
  location: { cityName: '上海市', lat: 31.23, lng: 121.47, trueNorthDeg: 0 },
  siteBoundary: { objectId: 'cv-1', netArea: 200e6 },
  constraints: { maxFar: 3, maxDensity: 0.8, maxHeight: 60000 },
}

/** 10 m × 10 m × 6 m 的盒子（2 层 × 100 m² = 200 m²）。 */
const BOX_SNAPSHOT = {
  revision: 1,
  lengthUnit: 'mm',
  meshes: [
    {
      bodyId: 'body-1',
      positions: new Float32Array([
        0, 0, 0,
        10000, 0, 0,
        10000, 10000, 0,
        0, 10000, 0,
        0, 0, 6000,
        10000, 0, 6000,
        10000, 10000, 6000,
        0, 10000, 6000,
      ]),
      indices: new Uint32Array([0, 1, 2]),
    },
  ],
}

const originalWindow = globalThis.window
afterEach(() => {
  globalThis.window = originalWindow
})

function createFakeServices(initial = {}) {
  const values = new Map(Object.entries(initial))
  const listeners = new Map()
  return {
    get(id) {
      return values.get(id)
    },
    subscribe(id, listener) {
      let set = listeners.get(id)
      if (set === undefined) {
        set = new Set()
        listeners.set(id, set)
      }
      set.add(listener)
      if (values.has(id)) listener(values.get(id))
      return () => set.delete(listener)
    },
    provide(id, value) {
      values.set(id, value)
      for (const listener of [...(listeners.get(id) ?? [])]) listener(value)
      return () => values.delete(id)
    },
    ids() {
      return [...values.keys()].sort()
    },
    listenerCount(id) {
      return listeners.get(id)?.size ?? 0
    },
  }
}

function createFakeViewport(snapshot = BOX_SNAPSHOT) {
  const listeners = new Set()
  return {
    registered: [],
    attached: true,
    sceneMesh: () => snapshot,
    onSceneMeshChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    listenerCount: () => listeners.size,
    registerSceneProvider(provider) {
      this.registered.push(provider)
      return () => {}
    },
  }
}

function createFakeApi({
  viewport = createFakeViewport(),
  services = createFakeServices({ [METRICS_SITE_SERVICE_ID]: SITE_CONTEXT }),
  ribbon = true,
  panels = true,
  shell = true,
  notify = true,
} = {}) {
  const tabs = []
  const commands = []
  const registeredPanels = []
  const notifications = []
  const opened = []
  let refreshCount = 0
  const api = {
    ui: {},
    params: new URLSearchParams(),
    viewport,
    injectStylesOnce: () => () => {},
    registerRegionContribution: () => () => {},
    registerSettingsSection: () => () => {},
    setWorkspaces() {},
    onWorkspaceChange: () => () => {},
    refreshRibbon() {
      refreshCount += 1
    },
    setStatus() {},
  }
  if (notify) {
    api.notify = (message, kind) => {
      notifications.push({ message, kind })
    }
  }
  if (shell) {
    api.shell = {
      openPanel(panelId) {
        opened.push(panelId)
      },
    }
  }
  if (services !== null) api.services = services
  if (panels) {
    api.registerPanel = (panel) => {
      registeredPanels.push(panel)
      return () => registeredPanels.splice(registeredPanels.indexOf(panel), 1)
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
  return {
    api,
    tabs,
    commands,
    registeredPanels,
    notifications,
    opened,
    viewport,
    services,
    refreshCount: () => refreshCount,
  }
}

function commandOf(commands, id) {
  const command = commands.find((candidate) => candidate.id === id)
  assert.ok(command !== undefined, `缺少命令 ${id}`)
  return command
}

test('装配面：「指标」页签 order 93 + 三条命令 + 看板面板', () => {
  globalThis.window = {}
  const harness = createFakeApi()
  const unload = plugin.apply(harness.api)
  try {
    assert.equal(PLUGIN_ID, 'bio-plugin-metrics')
    assert.equal(METRICS_TAB.id, 'metrics')
    assert.equal(METRICS_TAB.order, 93, '场地(92) 与 日照(95) 之间')
    assert.equal(METRICS_TAB.title(), '指标')

    assert.equal(harness.tabs.length, 1)
    assert.equal(harness.tabs[0].id, 'metrics')
    assert.equal(harness.tabs[0].order, 93)
    assert.equal(harness.tabs[0].title(), '指标')

    assert.deepEqual(
      harness.commands.map((command) => command.id),
      ['metrics.dashboard', 'metrics.recompute', 'metrics.export'],
    )
    for (const command of harness.commands) {
      assert.equal(command.tab, 'metrics')
      assert.equal(typeof command.group, 'string')
      assert.ok(command.group.length > 0)
      assert.equal(typeof command.groupLabel, 'function')
      assert.equal(command.size, 'small')
    }
    assert.equal(commandOf(harness.commands, METRICS_COMMAND_IDS.dashboard).group, METRICS_GROUPS.dashboard.id)
    assert.equal(commandOf(harness.commands, METRICS_COMMAND_IDS.recompute).group, METRICS_GROUPS.compute.id)
    assert.equal(commandOf(harness.commands, METRICS_COMMAND_IDS.export).group, METRICS_GROUPS.compute.id)

    assert.deepEqual(
      harness.registeredPanels.map((panel) => panel.id),
      [METRICS_PANEL_ID],
    )
    assert.equal(harness.registeredPanels[0].slot, 'right')
    assert.equal(harness.registeredPanels[0].group, 'analysis')
    assert.equal(harness.notifications.length, 0, '正常装配不应有降级提示')
  } finally {
    unload()
  }
  assert.deepEqual(harness.tabs, [], '卸载必须注销页签')
  assert.deepEqual(harness.commands, [], '卸载必须注销命令')
  assert.deepEqual(harness.registeredPanels, [])
})

test('命令行为：dashboard 打开看板；recompute 带 FAR 摘要；export 只给 M2 提示', () => {
  globalThis.window = {}
  const harness = createFakeApi()
  const unload = plugin.apply(harness.api)
  try {
    // 装配后还没算过：标题里是 —（不编一个 FAR）。
    assert.equal(kpiSummary(null), 'FAR —')
    const dashboard = commandOf(harness.commands, METRICS_COMMAND_IDS.dashboard)
    dashboard.run()
    assert.deepEqual(harness.opened, [METRICS_PANEL_ID])

    const recompute = commandOf(harness.commands, METRICS_COMMAND_IDS.recompute)
    const refreshBefore = harness.refreshCount()
    recompute.run()
    const notice = harness.notifications.at(-1)
    assert.equal(notice.kind, 'info')
    assert.match(notice.message, /重算完成：建筑 1 栋/)
    assert.match(notice.message, /计容 200\.0 m²/)
    assert.match(notice.message, /FAR 1\.00/)
    assert.match(notice.message, /密度 50\.0%/)
    assert.ok(harness.refreshCount() > refreshBefore, '状态变化要 refreshRibbon')
    // 标题里的 KPI 摘要来自同一份结果。
    assert.equal(recompute.title(), '立即重算（FAR 1.00）')

    const exported = commandOf(harness.commands, METRICS_COMMAND_IDS.export)
    const before = harness.notifications.length
    exported.run()
    const exportNotice = harness.notifications[before]
    assert.equal(exportNotice.kind, 'info')
    assert.match(exportNotice.message, /导出将在 M2 提供/)
    assert.match(exportNotice.message, /不生成任何文件/)
  } finally {
    unload()
  }
})

test('验收钩子：window.__bioMetrics 的 state/lastResult/recompute，卸载时摘除', () => {
  globalThis.window = {}
  const harness = createFakeApi()
  const unload = plugin.apply(harness.api)
  try {
    const hook = globalThis.window.__bioMetrics
    assert.ok(hook !== undefined)
    assert.equal(hook.pluginId, 'bio-plugin-metrics')
    assert.equal(hook.panelId, METRICS_PANEL_ID)
    assert.equal(hook.tabId, 'metrics')
    assert.deepEqual(hook.commandIds, ['metrics.dashboard', 'metrics.recompute', 'metrics.export'])
    assert.equal(typeof hook.recompute, 'function')

    assert.equal(hook.state.status, 'idle', '还没算过（面板没挂载）')
    assert.equal(hook.lastResult, null)

    const state = hook.recompute()
    assert.equal(state.status, 'ready')
    assert.equal(state.result.totals.grossArea, 200)
    assert.equal(hook.state.status, 'ready', 'getter 读的是最新状态')
    assert.equal(hook.lastResult.site.far, 1)
  } finally {
    unload()
  }
  assert.equal(globalThis.window.__bioMetrics, undefined, '卸载必须摘除钩子')
})

test('订阅生命周期：sceneMesh 与 site.context.v1 在卸载后都解除', () => {
  globalThis.window = {}
  const harness = createFakeApi()
  assert.equal(harness.viewport.listenerCount(), 0)
  assert.equal(harness.services.listenerCount(METRICS_SITE_SERVICE_ID), 0)

  const unload = plugin.apply(harness.api)
  assert.equal(harness.viewport.listenerCount(), 1, '装配即订阅视口网格变更')
  assert.equal(harness.services.listenerCount(METRICS_SITE_SERVICE_ID), 1, '装配即订阅场地服务')

  unload()
  assert.equal(harness.viewport.listenerCount(), 0, '卸载必须退订视口')
  assert.equal(harness.services.listenerCount(METRICS_SITE_SERVICE_ID), 0, '卸载必须退订场地服务')
})

test('面板挂载/卸载：面板打开即算，关闭后退订；pending 不残留', () => {
  globalThis.window = {}
  const harness = createFakeApi()
  const unload = plugin.apply(harness.api)
  try {
    const panel = harness.registeredPanels[0]
    const doc = createStubDocument()
    const container = doc.createElement('div')
    const unmount = panel.mount(container, {
      workspaceId: null,
      flash() {},
      region() {
        throw new Error('指标看板没有声明区域')
      },
      setData() {},
    })
    assert.equal(harness.viewport.listenerCount(), 1)
    assert.equal(globalThis.window.__bioMetrics.state.status, 'ready')
    unmount()
    assert.equal(harness.viewport.listenerCount(), 0, '面板关闭必须退订视口')
    assert.equal(harness.services.listenerCount(METRICS_SITE_SERVICE_ID), 0, '面板关闭必须退订服务')
  } finally {
    unload()
  }
})

test('旧宿主：没有功能区/面板/shell/视口/服务 → 各自一次可读降级，不整体失败', () => {
  globalThis.window = {}
  const harness = createFakeApi({
    viewport: null,
    services: null,
    ribbon: false,
    panels: false,
    shell: false,
  })
  const unload = plugin.apply(harness.api)
  try {
    assert.equal(harness.tabs.length, 0)
    assert.equal(harness.commands.length, 0)
    assert.equal(harness.registeredPanels.length, 0)
    const texts = harness.notifications.map((notice) => notice.message).join('\n')
    assert.match(texts, /api\.viewport/)
    assert.match(texts, /api\.services/)
    assert.match(texts, /registerRibbonTab/)
    assert.match(texts, /registerRibbonCommand/)
    assert.match(texts, /registerPanel/)
    // 钩子仍然可用：没有视口时如实给 no-viewport，而不是一排 0。
    const state = globalThis.window.__bioMetrics.recompute()
    assert.equal(state.status, 'no-viewport')
    assert.equal(state.result, null)
  } finally {
    unload()
  }
})

test('没有视口但宿主齐全：命令照常注册，recompute 给可读原因', () => {
  globalThis.window = {}
  const harness = createFakeApi({ viewport: null })
  const unload = plugin.apply(harness.api)
  try {
    assert.equal(harness.tabs.length, 1)
    assert.equal(harness.commands.length, 3)
    assert.equal(harness.registeredPanels.length, 1)
    const recompute = commandOf(harness.commands, METRICS_COMMAND_IDS.recompute)
    recompute.run()
    const notice = harness.notifications.at(-1)
    assert.equal(notice.kind, 'warn')
    assert.match(notice.message, /视口未就绪/)
    assert.equal(recompute.title(), '立即重算（FAR —）')
  } finally {
    unload()
  }
})
