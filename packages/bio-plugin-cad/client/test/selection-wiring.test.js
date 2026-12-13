/**
 * 二维选择服务的**装配面**测试（`client/index.js`）。
 *
 * 钉住生产者义务：
 *  - 有 `api.services` 时真的 `provide('bio.selection.v1', service)`；
 *  - 视口派发 `bio:draft-state-change` 后服务才通知（同值不重复）；
 *  - 旧宿主没有 `api.services` 时 `api.notify` **一次**可读降级，不发布空壳、
 *    不整体装配失败；
 *  - 卸载后撤销发布、摘掉事件监听并 `dispose`（再派发事件不通知）。
 *
 * 用 `EventTarget` 当最小 window 替身：CAD 插件只用 add/removeEventListener
 * 与 dispatchEvent，不需要 DOM 树。
 */

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'

import plugin from '../index.js'
import { BIO_SELECTION_SERVICE_ID } from '../selection-service.js'

const originalWindow = globalThis.window
afterEach(() => {
  globalThis.window = originalWindow
})

function createFakeServices() {
  const provided = new Map()
  return {
    provided,
    provide(id, value) {
      if (provided.has(id)) throw new Error(`服务 id 已被占用：${id}`)
      provided.set(id, value)
      return () => {
        if (provided.get(id) === value) provided.delete(id)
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

function createFakeApi({ services = createFakeServices(), notify = true } = {}) {
  const panels = []
  const tools = []
  const notifications = []
  const api = {
    params: new URLSearchParams(),
    injectStylesOnce: () => () => {},
    registerPanel(panel) {
      panels.push(panel)
      return () => panels.splice(panels.indexOf(panel), 1)
    },
    tools: {
      register(tool) {
        tools.push(tool)
        return () => tools.splice(tools.indexOf(tool), 1)
      },
      list: () => [],
      functions: () => [],
      call: () => {},
    },
  }
  if (notify) {
    api.notify = (message, kind) => {
      notifications.push({ message, kind })
    }
  }
  if (services !== null) api.services = services
  return { api, panels, tools, notifications, services }
}

test('有 services：provide 服务；选择变化事件驱动通知，同值不重复', () => {
  globalThis.window = new EventTarget()
  const harness = createFakeApi()
  const unload = plugin.apply(harness.api)

  const service = harness.services.get(BIO_SELECTION_SERVICE_ID)
  assert.ok(service !== undefined, 'apply 必须发布 bio.selection.v1')
  assert.equal(typeof service.get, 'function')
  assert.equal(typeof service.subscribe, 'function')

  const editor = {
    entities: [
      { id: 3, kind: 'rectangle' },
      { id: 5, kind: 'line' },
    ],
    selection: new Set(),
  }
  globalThis.window.__draftViewportApi = { editor }
  const received = []
  service.subscribe((snapshot) => received.push(snapshot))

  assert.equal(service.get().summary, '未选中任何对象')

  editor.selection = new Set([5])
  globalThis.window.dispatchEvent(new CustomEvent('bio:draft-state-change'))
  assert.equal(received.length, 1)
  assert.equal(received[0].summary, '已选中 1 个图元：直线#5')

  // 同一个选择再派发一次：不重复通知。
  globalThis.window.dispatchEvent(new CustomEvent('bio:draft-state-change'))
  assert.equal(received.length, 1)

  editor.selection = new Set([3, 5])
  globalThis.window.dispatchEvent(new CustomEvent('bio:draft-state-change'))
  assert.equal(received.length, 2)
  assert.equal(received[1].summary, '已选中 2 个图元：矩形#3、直线#5')

  unload()
  assert.equal(harness.services.get(BIO_SELECTION_SERVICE_ID), undefined, '卸载必须撤销发布')
  assert.equal(globalThis.window.__draftTools, undefined, '卸载必须摘掉兼容层')

  // 监听已摘、服务已 dispose：卸载后的事件不能再通知。
  editor.selection = new Set([3])
  globalThis.window.dispatchEvent(new CustomEvent('bio:draft-state-change'))
  assert.equal(received.length, 2)
})

test('没有 api.services：notify 一次可读降级，不发布空壳且不抛', () => {
  globalThis.window = new EventTarget()
  const harness = createFakeApi({ services: null })
  let unload
  assert.doesNotThrow(() => {
    unload = plugin.apply(harness.api)
  })

  const degraded = harness.notifications.filter((notice) => /api\.services/.test(notice.message))
  assert.equal(degraded.length, 1, '缺 services 只提示一次')
  assert.match(degraded[0].message, /bio\.selection\.v1/)
  assert.match(degraded[0].message, /未发布/)

  assert.doesNotThrow(() => unload())
})

test('发布失败（同 id 被占）：可读告警，不假装已发布，卸载仍安全', () => {
  globalThis.window = new EventTarget()
  const services = createFakeServices()
  services.provided.set(BIO_SELECTION_SERVICE_ID, { owner: 'other' })
  const harness = createFakeApi({ services })
  const unload = plugin.apply(harness.api)

  const failed = harness.notifications.filter((notice) =>
    /发布失败/.test(notice.message),
  )
  assert.equal(failed.length, 1)
  assert.match(failed[0].message, /bio\.selection\.v1/)
  assert.equal(harness.services.get(BIO_SELECTION_SERVICE_ID).owner, 'other', '不能覆盖别家的值')

  assert.doesNotThrow(() => unload())
})
