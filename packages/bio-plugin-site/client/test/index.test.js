/**
 * 场地插件**装配面**测试（`client/index.js`，ADR-0065 M0）。
 *
 * M0 不做 Ribbon/UI，装配面只剩一件事：把只读 `SiteContext` 服务发布到
 * `api.services`，旧宿主如实降级。这里钉住：
 *
 *  - 有 services：`provide('site.context.v1', {get,subscribe})` 真的发生；
 *  - 订阅立即拿到当前快照，写操作后再次推送；
 *  - 旧宿主（没有 services）：`api.notify` 一次可读原因，不伪造服务、不抛错；
 *  - 卸载：撤销发布（`ids()` 归零），不留悬空服务。
 */

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'

import plugin, { PLUGIN_ID, SITE_CONTEXT_SERVICE_ID } from '../index.js'
import { SITE_STRING_KEYS, serializeSiteContext } from '../site-context.js'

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

/** 假 facade：只有 index.js 会用到的字段。 */
function createFakeApi({ services } = {}) {
  const notifications = []
  const api = {
    notify(message, kind) {
      notifications.push({ message, kind })
    },
  }
  if (services !== undefined) api.services = services
  return { api, notifications }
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
  const { api, notifications } = createFakeApi({ services })

  const unload = plugin.apply(api)
  assert.equal(typeof unload, 'function')
  assert.deepEqual(services.ids(), [SITE_CONTEXT_SERVICE_ID])
  const service = services.get(SITE_CONTEXT_SERVICE_ID)
  assert.equal(typeof service.get, 'function')
  assert.equal(typeof service.subscribe, 'function')
  assert.equal(service.get(), null, '首次读还没完成时是 null，不是空对象')

  await settle()
  assert.deepEqual(service.get(), CONTEXT)
  assert.equal(calls[0].url, '/api/geo/state')
  assert.equal(notifications.length, 0, '正常路径不应有降级提示')

  // 订阅：与 PluginServices 同口径，立即回调当前值。
  const seen = []
  const off = service.subscribe((context) => seen.push(context))
  assert.deepEqual(seen, [CONTEXT])
  off()

  unload()
  assert.deepEqual(services.ids(), [], '卸载必须撤销服务发布')
  assert.equal(services.get(SITE_CONTEXT_SERVICE_ID), undefined)
})

test('旧宿主没有 api.services：notify 一次可读降级，不伪造服务、不抛错', () => {
  installFetch()
  const { api, notifications } = createFakeApi()
  const unload = plugin.apply(api)
  assert.equal(typeof unload, 'function')
  assert.equal(notifications.length, 1, '只提示一次，不刷屏')
  assert.equal(notifications[0].kind, 'warn')
  assert.match(notifications[0].message, /api\.services/)
  assert.match(notifications[0].message, /旧宿主/)
  assert.match(notifications[0].message, /SiteContext/)
  // 没有服务可撤销时卸载也不炸。
  unload()
})

test('services 被其它插件占用：notify 错误原因，不假装发布成功', async () => {
  installFetch()
  const services = createFakeServices()
  services.provided.set(SITE_CONTEXT_SERVICE_ID, { owner: 'other' })
  const { api, notifications } = createFakeApi({ services })

  const unload = plugin.apply(api)
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0].kind, 'error')
  assert.match(notifications[0].message, /已被占用|发布/)
  // 别人的服务不能被我们的卸载删掉。
  unload()
  assert.deepEqual(services.ids(), [SITE_CONTEXT_SERVICE_ID])
})

test('运行环境没有 fetch：notify 错误原因且不发布服务', () => {
  globalThis.fetch = undefined
  const services = createFakeServices()
  const { api, notifications } = createFakeApi({ services })

  const unload = plugin.apply(api)
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0].kind, 'error')
  assert.match(notifications[0].message, /fetch/)
  assert.deepEqual(services.ids(), [])
  unload()
})

test('首次读失败（HTTP 500）不影响服务发布：get() 保持 null，订阅仍可用', async () => {
  installFetch({ status: 500 })
  const services = createFakeServices()
  const { api } = createFakeApi({ services })
  const unload = plugin.apply(api)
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
  const { api } = createFakeApi({ services })
  const unload = plugin.apply(api)
  await settle()
  unload()
  unload()
  assert.deepEqual(services.ids(), [])
})
