/**
 * 结构选择服务的**装配面**测试（`client/index.js`）。
 *
 * 用真实的工作台 store 单例（插件读的就是它），钉住：
 *  - 有 `api.services` 时 `provide('bio.selection.v1', service)`；
 *  - `store.select(...)` 后订阅方收到新快照（同一份 store 驱动，不轮询）；
 *  - 没有数据源（apply 会提前 return）时服务照样发布、卸载照样清理；
 *  - 旧宿主没有 `api.services` 时 notify 一次可读降级；
 *  - 卸载后撤销发布且不再通知。
 */

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'

import { workbenchClient } from '../index.js'
import { BIO_SELECTION_SERVICE_ID } from '../selection-service.js'
import { store } from '../store.js'

afterEach(() => {
  // 单例 store 在同一个测试文件里跨用例复用：恢复空选择，避免串味。
  store.setViewportSelection({ members: [], nodes: [] })
  store.select(null)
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
  const notifications = []
  const api = {
    registerPanel(panel) {
      panels.push(panel)
      return () => panels.splice(panels.indexOf(panel), 1)
    },
  }
  if (notify) {
    api.notify = (message, kind) => {
      notifications.push({ message, kind })
    }
  }
  if (services !== null) api.services = services
  return { api, panels, notifications, services }
}

test('有 services：apply 发布；store 选择变化驱动通知；卸载撤销发布', () => {
  store.setViewportSelection({ members: [], nodes: [] })
  store.select(null)

  const harness = createFakeApi()
  const unload = workbenchClient.apply(harness.api)
  try {
    const service = harness.services.get(BIO_SELECTION_SERVICE_ID)
    assert.ok(service !== undefined, 'apply 必须发布 bio.selection.v1')
    assert.equal(typeof service.get, 'function')

    const received = []
    service.subscribe((snapshot) => received.push(snapshot))
    assert.equal(service.get().summary, '未选中任何对象')

    store.select({ kind: 'member', id: 3 })
    assert.equal(received.length, 1)
    assert.deepEqual(received[0].ids, ['member:3'])
    assert.equal(received[0].summary, '已选中 1 个构件')

    store.select({ kind: 'node', id: 9 })
    assert.equal(received.length, 2)
    assert.deepEqual(received[1].ids, ['node:9'])
    assert.equal(received[1].summary, '已选中 1 个节点')

    unload()
    assert.equal(harness.services.get(BIO_SELECTION_SERVICE_ID), undefined, '卸载必须撤销发布')

    // 卸载后 store 再变，订阅方不能再收到通知。
    store.select({ kind: 'member', id: 4 })
    assert.equal(received.length, 2)
  } finally {
    store.select(null)
  }
})

test('没有数据源（apply 提前 return）：服务仍发布，卸载仍清理', () => {
  store.select(null)
  const harness = createFakeApi()
  const unload = workbenchClient.apply(harness.api)
  try {
    assert.ok(harness.services.get(BIO_SELECTION_SERVICE_ID) !== undefined)
    // 本包没有接到数据源，会有一条 info 提示（不是错误）。
    assert.ok(
      harness.notifications.some((notice) => /未连接数据源/.test(notice.message)),
    )
  } finally {
    unload()
  }
  assert.equal(harness.services.get(BIO_SELECTION_SERVICE_ID), undefined)
})

test('没有 api.services：notify 一次可读降级，不发布空壳且不抛', () => {
  store.select(null)
  const harness = createFakeApi({ services: null })
  let unload
  assert.doesNotThrow(() => {
    unload = workbenchClient.apply(harness.api)
  })

  const degraded = harness.notifications.filter((notice) => /api\.services/.test(notice.message))
  assert.equal(degraded.length, 1, '缺 services 只提示一次')
  assert.match(degraded[0].message, /bio\.selection\.v1/)
  assert.match(degraded[0].message, /未发布/)

  assert.doesNotThrow(() => unload())
})

test('发布失败（同 id 被占）：可读告警，不覆盖别家的值，卸载仍安全', () => {
  store.select(null)
  const services = createFakeServices()
  services.provided.set(BIO_SELECTION_SERVICE_ID, { owner: 'other' })
  const harness = createFakeApi({ services })
  const unload = workbenchClient.apply(harness.api)

  const failed = harness.notifications.filter((notice) => /发布失败/.test(notice.message))
  assert.equal(failed.length, 1)
  assert.match(failed[0].message, /bio\.selection\.v1/)
  assert.equal(harness.services.get(BIO_SELECTION_SERVICE_ID).owner, 'other')

  assert.doesNotThrow(() => unload())
})
