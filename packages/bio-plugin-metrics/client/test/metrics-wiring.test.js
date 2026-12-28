/**
 * 「指标」插件的**装配面**测试（`client/index.js`，ADR-0067 M1 §2/§5）。
 *
 * 钉住 M1 的装配契约：
 *
 *  - 「指标」页签 `id: 'metrics'`、`order: 93`（场地 92 之后、日照 95 之前）；
 *  - 三条命令 `metrics.dashboard` / `metrics.recompute` / `metrics.export` 落在
 *    稳定分组里（导出在 `metrics-output`「比选与导出」组），命令标题带 KPI
 *    摘要（`FAR 1.00`），状态变化后 `refreshRibbon()` 被调用；
 *  - `metrics.export` **真正生成并下载** Markdown 指标表（文件名带城市/日期）；
 *    没有 DOM/Blob 的宿主给可读提示，不假装成功；
 *  - 五条 `metrics.*` AI 工具经 `api.tools.register` 登记，卸载时注销；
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
  tools = true,
} = {}) {
  const tabs = []
  const commands = []
  const registeredPanels = []
  const registeredTools = []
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
  if (tools) {
    api.tools = {
      register(tool) {
        registeredTools.push(tool)
        return () => registeredTools.splice(registeredTools.indexOf(tool), 1)
      },
    }
  }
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
    registeredTools,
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
    assert.equal(commandOf(harness.commands, METRICS_COMMAND_IDS.export).group, METRICS_GROUPS.output.id)
    assertRibbonIcons(harness.commands)

    assert.deepEqual(
      harness.registeredPanels.map((panel) => panel.id),
      [METRICS_PANEL_ID],
    )
    assert.equal(harness.registeredPanels[0].slot, 'right')
    assert.equal(harness.registeredPanels[0].group, 'analysis')

    // 五条 AI 工具：名字/命名空间/impact 与手册一致。
    assert.deepEqual(
      harness.registeredTools.map((tool) => tool.name),
      [
        'metrics.get_kpis',
        'metrics.diagnose_over_limit',
        'metrics.save_snapshot',
        'metrics.compare_snapshots',
        'metrics.export_report',
      ],
    )
    for (const tool of harness.registeredTools) {
      assert.equal(tool.namespace, 'metrics')
      assert.equal(typeof tool.handler, 'function')
      assert.match(tool.description, /AABB/)
    }
    assert.equal(
      harness.registeredTools.find((tool) => tool.name === 'metrics.save_snapshot').impact,
      'reversible',
    )
    assert.equal(harness.notifications.length, 0, '正常装配不应有降级提示')
  } finally {
    unload()
  }
  assert.deepEqual(harness.tabs, [], '卸载必须注销页签')
  assert.deepEqual(harness.commands, [], '卸载必须注销命令')
  assert.deepEqual(harness.registeredPanels, [])
  assert.deepEqual(harness.registeredTools, [], '卸载必须注销 AI 工具')
})

test('命令行为：dashboard 打开看板；recompute 带 FAR 摘要；export 在没有 DOM 时给可读原因', () => {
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

    // Node 测试环境没有 document：导出必须给可读原因，不能假装下载成功。
    const exported = commandOf(harness.commands, METRICS_COMMAND_IDS.export)
    const before = harness.notifications.length
    exported.run()
    const exportNotice = harness.notifications[before]
    assert.equal(exportNotice.kind, 'warn')
    assert.match(exportNotice.message, /导出指标表失败/)
    assert.match(exportNotice.message, /DOM/)
    assert.match(exportNotice.message, /metrics\.export_report|取回文本/)
  } finally {
    unload()
  }
})

test('导出命令：有 DOM/Blob 时真正下载 Markdown 指标表（文件名带城市/日期）', () => {
  globalThis.window = {}
  const originalDocument = globalThis.document
  const originalUrl = globalThis.URL
  const clicked = []
  const anchor = {
    click() {
      clicked.push(this.download)
    },
    remove() {},
  }
  globalThis.document = {
    createElement: () => anchor,
    body: { append() {} },
  }
  globalThis.URL = {
    createObjectURL: () => 'blob:fake-metrics',
    revokeObjectURL() {},
  }
  try {
    const harness = createFakeApi()
    const unload = plugin.apply(harness.api)
    try {
      // 先算一次（面板没挂载也能手动重算）。
      commandOf(harness.commands, METRICS_COMMAND_IDS.recompute).run()
      const before = harness.notifications.length
      commandOf(harness.commands, METRICS_COMMAND_IDS.export).run()
      const notice = harness.notifications[before]
      assert.equal(notice.kind, 'info')
      assert.match(notice.message, /已导出 .*经济技术指标-.*-\d{8}\.md/)
      assert.match(notice.message, /Markdown/)
      assert.equal(clicked.length, 1)
      assert.match(clicked[0], /^经济技术指标-.*-\d{8}\.md$/)
    } finally {
      unload()
    }
  } finally {
    globalThis.document = originalDocument
    globalThis.URL = originalUrl
  }
})

test('没有 api.tools（旧宿主）：AI 工具不注册，但面板/命令/快照照常', () => {
  globalThis.window = {}
  const harness = createFakeApi({ tools: false })
  const unload = plugin.apply(harness.api)
  try {
    assert.equal(harness.registeredTools.length, 0)
    assert.equal(harness.commands.length, 3)
    assert.equal(harness.registeredPanels.length, 1)
    const texts = harness.notifications.map((notice) => notice.message).join('\n')
    assert.match(texts, /api\.tools/)
    assert.match(texts, /metrics\.\*/)
    // 快照存储仍然可用（验收钩子暴露 store；Node 没有 localStorage 时如实不可用）。
    const store = globalThis.window.__bioMetrics.snapshots
    assert.equal(typeof store.save, 'function')
    assert.equal(store.list().length, 0)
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
    assert.deepEqual(hook.toolNames, [
      'metrics.get_kpis',
      'metrics.diagnose_over_limit',
      'metrics.save_snapshot',
      'metrics.compare_snapshots',
      'metrics.export_report',
    ])
    assert.equal(typeof hook.snapshotKey, 'string')
    assert.equal(typeof hook.snapshots.list, 'function')
    assert.equal(typeof hook.recompute, 'function')
    assert.equal(typeof hook.exportReport, 'function')

    assert.equal(hook.state.status, 'idle', '还没算过（面板没挂载）')
    assert.equal(hook.lastResult, null)

    const state = hook.recompute()
    assert.equal(state.status, 'ready')
    assert.equal(state.result.totals.grossArea, 200)
    assert.equal(hook.state.status, 'ready', 'getter 读的是最新状态')
    assert.equal(hook.lastResult.site.far, 1)
    // 导出钩子在没有 DOM 的测试环境里给可读原因（不抛）。
    const report = hook.exportReport('markdown')
    assert.equal(report.ok, false)
    assert.match(report.reason, /DOM/)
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
    tools: false,
  })
  const unload = plugin.apply(harness.api)
  try {
    assert.equal(harness.tabs.length, 0)
    assert.equal(harness.commands.length, 0)
    assert.equal(harness.registeredPanels.length, 0)
    assert.equal(harness.registeredTools.length, 0)
    const texts = harness.notifications.map((notice) => notice.message).join('\n')
    assert.match(texts, /api\.viewport/)
    assert.match(texts, /api\.services/)
    assert.match(texts, /registerRibbonTab/)
    assert.match(texts, /registerRibbonCommand/)
    assert.match(texts, /registerPanel/)
    assert.match(texts, /api\.tools/)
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
