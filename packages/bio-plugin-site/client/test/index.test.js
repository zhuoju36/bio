/**
 * 场地插件**服务与装配契约**测试（`client/index.js`）。
 *
 * 这一组只钉 M0 留下来的那部分语义（M1 的页签/命令/面板/provider 在
 * `site-wiring.test.js` 里单独测）：
 *
 *  - 有 `api.services`：`provide('site.context.v1', {get,subscribe})` 真的发生；
 *    订阅立即拿到当前快照，写操作后再次推送；
 *  - 旧宿主（没有 services）：`api.notify` 一次可读原因、不伪造服务、不抛错，
 *    功能区/面板仍照常注册（M1 起面板不依赖服务注册表）；
 *  - 服务 id 被占用：notify 错误原因，不假装发布成功；
 *  - 运行环境没有 fetch：notify 错误原因且不注册任何界面贡献；
 *  - 首次读失败（HTTP 500）不影响服务发布：get() 保持 null，订阅仍可用；
 *  - 卸载：撤销发布（ids() 归零），不留悬空服务，重复卸载不炸。
 */

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'

import plugin, { PLUGIN_ID, SITE_CONTEXT_SERVICE_ID } from '../index.js'
import { SITE_STRING_KEYS, serializeSiteContext } from '@building-in-one/bio-site-context'

const CONTEXT = {
  version: 1,
  location: { cityName: '上海市', lat: 31.2, lng: 121.5, trueNorthDeg: 10 },
}

const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
})

/** 只实现 index.js 用到的注册表语义（与 bio-ui 的实现同口径）。 */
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

/**
 * 假 facade：默认给齐 M1 用到的可选契约（功能区/面板/视口），
 * 这样"正常路径"测试不会混进降级提示。
 */
function createFakeApi({ services, ribbon = true, panels = true, viewport = true } = {}) {
  const notifications = []
  const tabs = []
  const commands = []
  const registeredPanels = []
  const registeredProviders = []
  const api = {
    shell: { openPanel() {} },
    ui: {},
    params: new URLSearchParams(),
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
  if (viewport) {
    api.viewport = {
      attached: true,
      sceneMesh: () => null,
      onSceneMeshChange: () => () => {},
      registerSceneProvider(provider) {
        registeredProviders.push(provider)
        return () => {
          const index = registeredProviders.indexOf(provider)
          if (index !== -1) registeredProviders.splice(index, 1)
        }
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
  return { api, notifications, tabs, commands, registeredPanels, registeredProviders }
}

/** 一次 state 响应：文档里有场地上下文。 */
function installFetch({ status = 200, context = CONTEXT } = {}) {
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? 'GET' })
    if (status !== 200) {
      return { ok: false, status, json: async () => ({ ok: false }) }
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        document: {
          objects: [],
          userStrings: { [SITE_STRING_KEYS.context]: serializeSiteContext(context) },
        },
      }),
    }
  }
  return calls
}

/** 让 index.js 里 fire-and-forget 的首次读完成。 */
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

test('有 services：发布 site.context.v1，get() 首发 null、预热后为文档快照', async () => {
  const calls = installFetch()
  const services = createFakeServices()
  const harness = createFakeApi({ services })

  const unload = plugin.apply(harness.api)
  assert.equal(typeof unload, 'function')
  assert.deepEqual(services.ids(), [SITE_CONTEXT_SERVICE_ID])
  const service = services.get(SITE_CONTEXT_SERVICE_ID)
  assert.equal(typeof service.get, 'function')
  assert.equal(typeof service.subscribe, 'function')
  assert.equal(service.get(), null, '首次读还没完成时是 null，不是空对象')

  await settle()
  assert.deepEqual(service.get(), CONTEXT)
  assert.equal(calls[0].url, '/api/geo/state')
  assert.equal(harness.notifications.length, 0, '正常路径不应有降级提示')

  // 订阅：与 PluginServices 同口径，立即回调当前值。
  const seen = []
  const off = service.subscribe((context) => seen.push(context))
  assert.deepEqual(seen, [CONTEXT])
  off()

  unload()
  assert.deepEqual(services.ids(), [], '卸载必须撤销服务发布')
  assert.equal(services.get(SITE_CONTEXT_SERVICE_ID), undefined)
  assert.deepEqual(harness.tabs, [], '卸载必须注销页签')
  assert.deepEqual(harness.registeredPanels, [])
  assert.deepEqual(harness.registeredProviders, [])
})

test('旧宿主没有 api.services：notify 一次可读降级，不伪造服务、不抛错', () => {
  installFetch()
  const harness = createFakeApi({ viewport: false, ribbon: false, panels: false })
  const unload = plugin.apply(harness.api)
  assert.equal(typeof unload, 'function')
  const serviceWarning = harness.notifications.filter((notice) =>
    /api\.services/.test(notice.message),
  )
  assert.equal(serviceWarning.length, 1, '服务缺失只提示一次，不刷屏')
  assert.equal(serviceWarning[0].kind, 'warn')
  assert.match(serviceWarning[0].message, /旧宿主/)
  assert.match(serviceWarning[0].message, /SiteContext/)
  // 没有服务可撤销时卸载也不炸。
  unload()
})

test('services 被其它插件占用：notify 错误原因，不假装发布成功', async () => {
  installFetch()
  const services = createFakeServices()
  services.provided.set(SITE_CONTEXT_SERVICE_ID, { owner: 'other' })
  const harness = createFakeApi({ services })

  const unload = plugin.apply(harness.api)
  const errors = harness.notifications.filter((notice) => notice.kind === 'error')
  assert.equal(errors.length, 1)
  assert.match(errors[0].message, /已被占用|发布/)
  // 别人的服务不能被我们的卸载删掉。
  unload()
  assert.deepEqual(services.ids(), [SITE_CONTEXT_SERVICE_ID])
})

test('运行环境没有 fetch：notify 错误原因且不注册任何贡献', () => {
  globalThis.fetch = undefined
  const services = createFakeServices()
  const harness = createFakeApi({ services })

  const unload = plugin.apply(harness.api)
  assert.equal(harness.notifications.length, 1)
  assert.equal(harness.notifications[0].kind, 'error')
  assert.match(harness.notifications[0].message, /fetch/)
  assert.deepEqual(services.ids(), [])
  assert.deepEqual(harness.tabs, [])
  unload()
})

test('首次读失败（HTTP 500）不影响服务发布：get() 保持 null，订阅仍可用', async () => {
  installFetch({ status: 500 })
  const services = createFakeServices()
  const harness = createFakeApi({ services })
  const unload = plugin.apply(harness.api)
  await settle()

  const service = services.get(SITE_CONTEXT_SERVICE_ID)
  assert.equal(service.get(), null)
  const seen = []
  service.subscribe((context) => seen.push(context))
  assert.deepEqual(seen, [null], '没有快照时订阅立即收到 null')
  unload()
})

test('插件身份与幂等卸载：id 与清单一致，重复 unload 不炸', async () => {
  installFetch()
  assert.equal(plugin.id, 'bio-plugin-site')
  assert.equal(PLUGIN_ID, 'bio-plugin-site')
  const services = createFakeServices()
  const harness = createFakeApi({ services })
  const unload = plugin.apply(harness.api)
  await settle()
  unload()
  unload()
  assert.deepEqual(services.ids(), [])
})
