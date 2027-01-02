/**
 * 场地插件**装配面与服务联动**测试（`client/index.js`，ADR-0065 M1）。
 *
 * 钉住 M1 的装配契约：
 *
 *  - 「场地」页签 `id: 'site'`、`order: 92`，五条命令按分组注册；
 *  - 面板 + 场景 provider 真的注册进 facade，卸载时全部摘掉；
 *  - `site.context.v1` 在**写成功之后**把新值推给订阅方（不轮询）；订阅时
 *    立即回调一次当前快照（与 `PluginServices` 同口径）；
 *  - 旧宿主（没有 `api.services` / 功能区 API / `api.viewport`）各自给一次
 *    可读降级，不假装成功、不整体装配失败；
 *  - `site.report` 是只读命令：有上下文时才给摘要。
 */

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'

import plugin, {
  PLUGIN_ID,
  SITE_COMMAND_IDS,
  SITE_CONTEXT_SERVICE_ID,
  SITE_PANEL_ID,
  SITE_SCENE_PROVIDER_ID,
  SITE_TAB,
} from '../index.js'
import { SITE_STRING_KEYS, serializeSiteContext } from '@building-in-one/bio-site-context'

const CONTEXT = {
  version: 1,
  location: { cityName: '上海市', lat: 31.23, lng: 121.47, trueNorthDeg: 10 },
}

const originalFetch = globalThis.fetch
const originalWindow = globalThis.window
afterEach(() => {
  globalThis.fetch = originalFetch
  globalThis.window = originalWindow
})

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

/** 假文档后端：GET 返回带场地上下文的文档，写接口返回 ok。 */
function installFetch({ context = CONTEXT } = {}) {
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    calls.push({ url, method, body: init.body === undefined ? undefined : JSON.parse(init.body) })
    if (method === 'GET' && url === '/api/geo/state') {
      return jsonResponse({
        ok: true,
        document: {
          objects: [],
          userStrings: { [SITE_STRING_KEYS.context]: serializeSiteContext(context) },
        },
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
      return () => {
        provided.delete(id)
      }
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

function createFakeApi({
  viewport = createFakeViewport(),
  ribbon = true,
  panels = true,
  services,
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
    shell: {
      openPanel(panelId) {
        opened.push(panelId)
      },
    },
    ui: {},
    tools: {
      register(tool) {
        registeredTools.push(tool)
        return () => {
          const index = registeredTools.indexOf(tool)
          if (index !== -1) registeredTools.splice(index, 1)
        }
      },
    },
    params: new URLSearchParams(),
    viewport,
    notify(message, kind) {
      notifications.push({ message, kind })
    },
    refreshRibbon() {
      refreshCount += 1
    },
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
  if (!tools) {
    delete api.tools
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
    refreshCount: () => refreshCount,
  }
}

async function settle(rounds = 3) {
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

test('装配面：「场地」页签 order 92 + 五条命令 + 面板 + provider', () => {
  installFetch()
  const services = createFakeServices()
  const harness = createFakeApi({ services })
  const unload = plugin.apply(harness.api)
  try {
    assert.equal(PLUGIN_ID, 'bio-plugin-site')
    assert.equal(SITE_TAB.id, 'site')
    assert.equal(SITE_TAB.order, 92)
    assert.equal(harness.tabs.length, 1)
    assert.equal(harness.tabs[0].id, 'site')
    assert.equal(harness.tabs[0].order, 92)
    assert.equal(harness.tabs[0].title(), '场地')

    assert.deepEqual(
      harness.commands.map((command) => command.id),
      ['site.locate', 'site.boundary', 'site.setback', 'site.envelope', 'site.report'],
    )
    for (const command of harness.commands) {
      assert.equal(command.tab, 'site')
      assert.ok(command.group.length > 0, '命令必须落在稳定分组里')
      assert.equal(typeof command.groupLabel, 'function')
      assert.ok(harness.commands.some((candidate) => candidate.id === command.id))
    }
    assert.equal(commandOf(harness.commands, SITE_COMMAND_IDS.locate).group, 'site-location')
    assert.equal(commandOf(harness.commands, SITE_COMMAND_IDS.boundary).group, 'site-redline')
    assert.equal(commandOf(harness.commands, SITE_COMMAND_IDS.setback).group, 'site-redline')
    assert.equal(commandOf(harness.commands, SITE_COMMAND_IDS.envelope).group, 'site-envelope')
    assertRibbonIcons(harness.commands)

    assert.deepEqual(
      harness.registeredPanels.map((panel) => panel.id),
      [SITE_PANEL_ID],
    )
    assert.deepEqual(
      harness.viewport.registered.map((provider) => provider.id),
      [SITE_SCENE_PROVIDER_ID],
    )
    assert.deepEqual(services.ids(), [SITE_CONTEXT_SERVICE_ID])
    assert.equal(harness.notifications.length, 0, '正常路径不应有降级提示')
  } finally {
    unload()
  }
  assert.deepEqual(harness.tabs, [], '卸载必须注销页签')
  assert.deepEqual(harness.commands, [], '卸载必须注销命令')
  assert.deepEqual(harness.registeredPanels, [])
  assert.deepEqual(harness.viewport.registered, [])
  assert.deepEqual(services.ids(), [])
})

test('命令行为：locate 打开面板并定位；envelope 切开关与标题；report 只读摘要', async () => {
  installFetch()
  const harness = createFakeApi({ services: createFakeServices() })
  const unload = plugin.apply(harness.api)
  try {
    await settle()
    const locate = commandOf(harness.commands, SITE_COMMAND_IDS.locate)
    locate.run()
    assert.deepEqual(harness.opened, [SITE_PANEL_ID])
    commandOf(harness.commands, SITE_COMMAND_IDS.setback).run()
    assert.deepEqual(harness.opened, [SITE_PANEL_ID, SITE_PANEL_ID])

    const envelope = commandOf(harness.commands, SITE_COMMAND_IDS.envelope)
    assert.equal(envelope.checked(), false)
    assert.match(envelope.title(), /关/)
    envelope.run()
    assert.equal(envelope.checked(), true)
    assert.match(envelope.title(), /开/)
    // 没有控高时给一次可读提醒（不假装包络会出现）。
    assert.ok(harness.notifications.some((notice) => /控高/.test(notice.message)))
    assert.ok(harness.refreshCount() > 0, '勾选态变了要刷新功能区')
    envelope.run()
    assert.equal(envelope.checked(), false)

    const report = commandOf(harness.commands, SITE_COMMAND_IDS.report)
    const before = harness.notifications.length
    report.run()
    const notice = harness.notifications[before]
    assert.equal(notice.kind, 'info')
    assert.match(notice.message, /上海市/)
    assert.match(notice.message, /真北偏角/)
    assert.match(notice.message, /超界体块：0 个/)
  } finally {
    unload()
  }
})

test('site.context.v1：写成功后订阅方收到新值（不轮询）；订阅立即回调当前快照', async () => {
  globalThis.window = {}
  const calls = installFetch()
  const services = createFakeServices()
  const harness = createFakeApi({ services })
  const unload = plugin.apply(harness.api)
  try {
    await settle()
    const service = services.get(SITE_CONTEXT_SERVICE_ID)
    assert.ok(service !== undefined)
    assert.equal(typeof service.get, 'function')
    assert.equal(typeof service.subscribe, 'function')
    assert.deepEqual(service.get(), CONTEXT, '启动读到的快照先预热服务')

    const seen = []
    const off = service.subscribe((value) => seen.push(value))
    assert.deepEqual(seen, [CONTEXT], '订阅时立即回调一次当前值')

    const session = globalThis.window.__bioSite.session
    const nextContext = {
      ...CONTEXT,
      location: { ...CONTEXT.location, trueNorthDeg: 45 },
    }
    const written = await session.writeContext(nextContext)
    assert.equal(written.ok, true)
    assert.deepEqual(seen, [CONTEXT, nextContext], '写成功后推送新值')
    assert.deepEqual(service.get(), nextContext)

    // 不轮询：写完之后不再有新的 GET/POST（除了本次写自身的两次请求）。
    const count = calls.length
    await settle(6)
    assert.equal(calls.length, count, '写完不该再有任何轮询请求')
    off()
  } finally {
    unload()
    delete globalThis.window
  }
})

test('旧宿主没有 api.services：面板/命令仍然注册，只提示一次服务缺失', async () => {
  installFetch()
  const harness = createFakeApi()
  const unload = plugin.apply(harness.api)
  try {
    await settle()
    assert.equal(harness.tabs.length, 1, '服务缺失不影响功能区')
    assert.equal(harness.commands.length, 5)
    const warning = harness.notifications.find((notice) => /api\.services/.test(notice.message))
    assert.ok(warning !== undefined)
    assert.equal(warning.kind, 'warn')
    assert.match(warning.message, /SiteContext/)
  } finally {
    unload()
  }
})

test('旧宿主没有功能区 API / 没有视口：各自一次可读降级，不整体失败', () => {
  installFetch()
  const harness = createFakeApi({ ribbon: false, viewport: null, services: createFakeServices() })
  const unload = plugin.apply(harness.api)
  try {
    assert.equal(harness.tabs.length, 0)
    assert.equal(harness.commands.length, 0)
    const texts = harness.notifications.map((notice) => notice.message).join('\n')
    assert.match(texts, /registerRibbonTab/)
    assert.match(texts, /registerRibbonCommand/)
    assert.match(texts, /api\.viewport/)
    assert.equal(harness.registeredPanels.length, 1, '面板不依赖视口')
  } finally {
    unload()
  }
})

test('没有 fetch：如实报错且不注册任何贡献', () => {
  globalThis.fetch = undefined
  const harness = createFakeApi({ services: createFakeServices() })
  const unload = plugin.apply(harness.api)
  try {
    assert.equal(harness.notifications.length, 1)
    assert.equal(harness.notifications[0].kind, 'error')
    assert.match(harness.notifications[0].message, /fetch/)
    assert.equal(harness.tabs.length, 0)
    assert.equal(harness.commands.length, 0)
    assert.equal(harness.registeredPanels.length, 0)
  } finally {
    unload()
  }
})

test('subscriber 抛错不影响其它订阅方与服务本身', async () => {
  installFetch()
  const services = createFakeServices()
  const harness = createFakeApi({ services })
  const originalError = console.error
  console.error = () => {}
  const unload = plugin.apply(harness.api)
  try {
    await settle()
    const service = services.get(SITE_CONTEXT_SERVICE_ID)
    const seen = []
    service.subscribe(() => {
      throw new Error('订阅方坏了')
    })
    service.subscribe((value) => seen.push(value))
    assert.deepEqual(seen, [CONTEXT])
    const written = await service.get() // 读路径不受影响
    assert.deepEqual(written, CONTEXT)
  } finally {
    unload()
    console.error = originalError
  }
})

test('M2 AI 工具：五条 site.* 经 api.tools.register 登记，卸载后全部注销', async () => {
  installFetch()
  const harness = createFakeApi({ services: createFakeServices() })
  const unload = plugin.apply(harness.api)
  try {
    await settle()
    assert.deepEqual(
      harness.registeredTools.map((tool) => tool.name),
      [
        'site.get_context',
        'site.set_location',
        'site.bind_boundary',
        'site.generate_setback',
        'site.check_envelope',
      ],
    )
    for (const tool of harness.registeredTools) {
      assert.equal(tool.namespace, 'site')
      assert.equal(typeof tool.handler, 'function')
    }
  } finally {
    unload()
  }
  assert.deepEqual(harness.registeredTools, [], '卸载必须注销 AI 工具')
})

test('M2 AI 工具：旧宿主没有 api.tools 时只 warn，不注册、不影响面板', async () => {
  installFetch()
  const originalWarn = console.warn
  const warnings = []
  console.warn = (message) => warnings.push(String(message))
  const harness = createFakeApi({ services: createFakeServices(), tools: false })
  const unload = plugin.apply(harness.api)
  try {
    await settle()
    assert.equal(harness.registeredTools.length, 0)
    assert.ok(warnings.some((message) => /api\.tools/.test(message)))
    assert.equal(harness.registeredPanels.length, 1)
  } finally {
    unload()
    console.warn = originalWarn
  }
})
