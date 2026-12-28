/**
 * 体块插件**装配面与服务联动**测试（`client/index.js`，ADR-0066 M1）。
 *
 * 钉住：
 *  - 「体块」页签 `id:'mass'` / `order:91`，四条命令按分组注册；
 *  - 面板 + 场景 provider 真的注册进 facade，卸载时全部摘掉；
 *  - `arch-mass.context.v1` 在**启动读成功 / 写成功之后**把新值推给订阅方
 *    （订阅时立即回调一次当前快照，与 `PluginServices` 同口径）；
 *  - 旧宿主（没有 services / 功能区 API / viewport）各自给一次可读降级，
 *    不假装成功、不整体装配失败。
 */

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'

import plugin, {
  DOC_CONTEXT_SERVICE_ID,
  MASS_COMMAND_IDS,
  MASS_PANEL_ID,
  MASS_SCENE_PROVIDER_ID,
  MASS_TAB,
  PLUGIN_ID,
} from '../index.js'
import {
  DOC_STORE_KEY,
  defaultDocStore,
  serializeDocStore,
} from '../semantics/document-store.js'
import { ARCH_MASS_TOOL_NAMES } from '../tools.js'

const originalFetch = globalThis.fetch
const originalWindow = globalThis.window
afterEach(() => {
  globalThis.fetch = originalFetch
  globalThis.window = originalWindow
})

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

function installFetch({ userStrings = {}, failGet = null } = {}) {
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    calls.push({ url, method, body: init.body === undefined ? undefined : JSON.parse(init.body) })
    if (method === 'GET' && url === '/api/geo/state') {
      if (failGet !== null) return jsonResponse({ ok: false }, failGet)
      return jsonResponse({
        ok: true,
        document: { format: 'bio-arch', version: 6, objects: [], userStrings },
      })
    }
    if (method === 'POST' && url === '/api/geo/document') return jsonResponse({ ok: true })
    return jsonResponse({ ok: false }, 404)
  }
  return calls
}

function createFakeServices() {
  const provided = new Map()
  return {
    provided,
    provide(id, value) {
      if (provided.has(id)) throw new Error(`服务 id 已被占用：${id}`)
      provided.set(id, value)
      return () => provided.delete(id)
    },
    get(id) {
      return provided.get(id)
    },
    subscribe() {
      return () => {}
    },
    ids() {
      return [...provided.keys()].sort()
    },
  }
}

function createFakeViewport() {
  const registered = []
  return {
    attached: true,
    registered,
    sceneMesh: () => null,
    onSceneMeshChange: () => () => {},
    registerSceneProvider(provider) {
      registered.push(provider)
      return () => {
        const index = registered.indexOf(provider)
        if (index !== -1) registered.splice(index, 1)
      }
    },
  }
}

function createFakeApi({ viewport = createFakeViewport(), ribbon = true, panels = true, services } = {}) {
  const tabs = []
  const commands = []
  const registeredPanels = []
  const registeredTools = []
  const notifications = []
  const opened = []
  const api = {
    shell: {
      openPanel(panelId) {
        opened.push(panelId)
      },
    },
    ui: {},
    tools: {
      register(tool) {
        registeredTools.push(tool)
        return () => registeredTools.splice(registeredTools.indexOf(tool), 1)
      },
    },
    params: new URLSearchParams(),
    viewport,
    notify(message, kind) {
      notifications.push({ message, kind })
    },
    refreshRibbon() {},
    setStatus() {},
    injectStylesOnce: () => () => {},
    registerRegionContribution: () => () => {},
    registerSettingsSection: () => () => {},
    setWorkspaces() {},
    onWorkspaceChange: () => () => {},
  }
  if (services !== undefined) api.services = services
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
  }
}

async function settle(rounds = 4) {
  for (let index = 0; index < rounds; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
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

test('装配面：「体块」页签 order 91 + 四条命令 + 面板 + provider + 服务', async () => {
  installFetch({ userStrings: { [DOC_STORE_KEY]: serializeDocStore(defaultDocStore()) } })
  const services = createFakeServices()
  const harness = createFakeApi({ services })
  const unload = plugin.apply(harness.api)
  try {
    assert.equal(PLUGIN_ID, 'bio-plugin-arch-mass')
    assert.equal(MASS_TAB.id, 'mass')
    assert.equal(MASS_TAB.order, 91)
    assert.equal(harness.tabs.length, 1)
    assert.equal(harness.tabs[0].title(), '体块')

    assert.deepEqual(
      harness.commands.map((command) => command.id),
      ['mass.levels', 'mass.buildings', 'mass.grids', 'mass.sync'],
    )
    for (const command of harness.commands) {
      assert.equal(command.tab, 'mass')
      assert.ok(command.group.length > 0)
      assert.equal(typeof command.groupLabel, 'function')
    }
    assert.equal(commandOf(harness.commands, MASS_COMMAND_IDS.levels).group, 'mass-levels')
    assert.equal(commandOf(harness.commands, MASS_COMMAND_IDS.buildings).group, 'mass-buildings')
    assert.equal(commandOf(harness.commands, MASS_COMMAND_IDS.grids).group, 'mass-grids')
    assertRibbonIcons(harness.commands)

    assert.deepEqual(
      harness.registeredPanels.map((panel) => panel.id),
      [MASS_PANEL_ID],
    )
    assert.deepEqual(
      harness.viewport.registered.map((provider) => provider.id),
      [MASS_SCENE_PROVIDER_ID],
    )
    assert.deepEqual(services.ids(), [DOC_CONTEXT_SERVICE_ID])
    assert.equal(DOC_CONTEXT_SERVICE_ID, 'arch-mass.context.v1')
    assert.deepEqual(harness.notifications, [], '正常路径不应有降级提示')
  } finally {
    unload()
  }
  assert.deepEqual(harness.tabs, [])
  assert.deepEqual(harness.commands, [])
  assert.deepEqual(harness.registeredPanels, [])
  assert.deepEqual(harness.viewport.registered, [])
  assert.deepEqual(services.ids(), [])
})

test('命令：levels/buildings/grids 打开面板并定位；sync 重新读文档并提示', async () => {
  const calls = installFetch({
    userStrings: { [DOC_STORE_KEY]: serializeDocStore(defaultDocStore()) },
  })
  const harness = createFakeApi({ services: createFakeServices() })
  const unload = plugin.apply(harness.api)
  try {
    await settle()
    commandOf(harness.commands, MASS_COMMAND_IDS.levels).run()
    commandOf(harness.commands, MASS_COMMAND_IDS.buildings).run()
    commandOf(harness.commands, MASS_COMMAND_IDS.grids).run()
    assert.deepEqual(harness.opened, [MASS_PANEL_ID, MASS_PANEL_ID, MASS_PANEL_ID])

    const before = calls.filter((call) => call.method === 'GET').length
    commandOf(harness.commands, MASS_COMMAND_IDS.sync).run()
    await settle()
    const after = calls.filter((call) => call.method === 'GET').length
    assert.equal(after, before + 1, 'mass.sync = 重新 GET 一次文档')
    assert.ok(
      harness.notifications.some((note) => note.message.includes('已重新读取文档体块语义')),
      `sync 应给可读提示；实际：${JSON.stringify(harness.notifications)}`,
    )
  } finally {
    unload()
  }
})

test('服务：订阅时立即回调当前快照；启动读成功再推一次真实值', async () => {
  installFetch({ userStrings: { [DOC_STORE_KEY]: serializeDocStore(defaultDocStore()) } })
  const services = createFakeServices()
  const harness = createFakeApi({ services })
  const unload = plugin.apply(harness.api)
  try {
    const service = services.get(DOC_CONTEXT_SERVICE_ID)
    assert.ok(service !== undefined)
    const seen = []
    const off = service.subscribe((value) => seen.push(value))
    assert.equal(seen.length, 1, '订阅时立即回调一次（当前是 null）')
    assert.equal(seen[0], null)

    await settle()
    assert.ok(seen.length >= 2, '启动读成功必须再通知一次')
    assert.equal(seen.at(-1).levels.levels.length, 1, '订阅方拿到文档里的真实语义')

    off()
    const count = seen.length
    await settle()
    assert.equal(seen.length, count, '退订后不再收到')
  } finally {
    unload()
  }
})

test('旧宿主降级：没有 services / 功能区 / 面板 / viewport 各自给可读提示，不装配失败', () => {
  installFetch()
  const harness = createFakeApi({ ribbon: false, panels: false, services: undefined })
  harness.api.viewport = null
  let unload
  assert.doesNotThrow(() => {
    unload = plugin.apply(harness.api)
  })
  try {
    const messages = harness.notifications.map((note) => note.message).join('\n')
    assert.match(messages, /api\.services/)
    assert.match(messages, /api\.viewport/)
    assert.match(messages, /api\.registerPanel/)
    assert.match(messages, /api\.registerRibbonTab/)
    assert.match(messages, /api\.registerRibbonCommand/)
  } finally {
    unload()
  }
})

test('坏文档：启动读失败只 console.warn，不阻断装配（面板自己显示状态）', async () => {
  installFetch({ userStrings: { [DOC_STORE_KEY]: '{"version":1,"levels":[' } })
  const originalWarn = console.warn
  const warnings = []
  console.warn = (...args) => warnings.push(args.join(' '))
  const harness = createFakeApi({ services: createFakeServices() })
  let unload
  try {
    unload = plugin.apply(harness.api)
    await settle()
    assert.ok(
      warnings.some((message) => message.includes('启动读取文档体块语义失败')),
      '坏 JSON 应给可诊断警告',
    )
    assert.equal(harness.tabs.length, 1, '装配不受影响')
  } finally {
    for (const command of harness.commands) void command
    if (unload !== undefined) unload()
    console.warn = originalWarn
  }
})


test('AI 工具与服务：六条 arch_mass.* 注册；getFloorAreas 无缓存返回 null', async () => {
  installFetch({ userStrings: { [DOC_STORE_KEY]: serializeDocStore(defaultDocStore()) } })
  const services = createFakeServices()
  const harness = createFakeApi({ services })
  const unload = plugin.apply(harness.api)
  try {
    await settle()
    assert.deepEqual(
      harness.registeredTools.map((tool) => tool.name),
      Object.values(ARCH_MASS_TOOL_NAMES),
    )
    for (const tool of harness.registeredTools) {
      assert.equal(tool.namespace, 'arch_mass')
      assert.equal(typeof tool.handler, 'function')
    }
    const service = services.get(DOC_CONTEXT_SERVICE_ID)
    assert.equal(typeof service.getFloorAreas, 'function')
    // 叠加层没 build 过 / 没有网格：缓存为 null，消费方必须回退估算。
    assert.equal(service.getFloorAreas(), null)
  } finally {
    unload()
  }
  assert.deepEqual(harness.registeredTools, [], '卸载必须注销 AI 工具')
})
