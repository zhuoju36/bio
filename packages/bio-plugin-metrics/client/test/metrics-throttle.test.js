/**
 * 实时重算的节流与生命周期测试（`metrics-live.js`，ADR-0067 M1 §4）。
 *
 * 两套时钟各证明一件事：
 *
 * | 时钟 | 证明 |
 * |---|---|
 * | **注入的假定时器** | 连续 5 次变更只排 **1** 个尾沿定时器、只重算 **1** 次；窗口内不执行；手动重算取消 pending |
 * | **真实定时器** | 从"拖高体块"到面板拿到新值 **< 1000 ms**（ADR M1 验收线），且不早于 300 ms 节流窗口 |
 *
 * 另外钉住生命周期：`deactivate()`（面板关闭）取消 pending + 退订两个来源；
 * `dispose()`（插件卸载）之后任何变化都不再触发计算；没有消费者时不排 CPU。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { METRICS_THROTTLE_MS, METRICS_SITE_SERVICE_ID, createMetricsLive } from '../metrics-live.js'

/** 手摇定时器：`tick()` 执行当前排队的全部回调（模拟"300 ms 到了"）。 */
function fakeTimers() {
  let nextId = 1
  const queue = new Map()
  return {
    setTimeout(handler, ms) {
      const id = nextId
      nextId += 1
      queue.set(id, { handler, ms })
      return id
    },
    clearTimeout(id) {
      queue.delete(id)
    },
    tick() {
      const entries = [...queue.values()]
      queue.clear()
      for (const entry of entries) entry.handler()
    },
    pending() {
      return queue.size
    },
    delays() {
      return [...queue.values()].map((entry) => entry.ms)
    },
  }
}

/** 10 m × 10 m × `height` mm 的盒子。 */
function boxSnapshot(height) {
  return {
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
          0, 0, height,
          10000, 0, height,
          10000, 10000, height,
          0, 10000, height,
        ]),
        indices: new Uint32Array([0, 1, 2]),
      },
    ],
  }
}

function fakeViewport(snapshot) {
  const listeners = new Set()
  let current = snapshot
  return {
    sceneMesh: () => current,
    onSceneMeshChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    setSnapshot(next) {
      current = next
    },
    emit() {
      for (const listener of [...listeners]) listener({ revision: 2, kinds: ['geometry'] })
    },
    listenerCount: () => listeners.size,
  }
}

function fakeServices() {
  const values = new Map()
  const listeners = new Map()
  return {
    get: (id) => values.get(id),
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
    publish(id, value) {
      values.set(id, value)
      for (const listener of [...(listeners.get(id) ?? [])]) listener(value)
    },
    listenerCount: (id) => listeners.get(id)?.size ?? 0,
  }
}

function liveWithFakeTimers(viewport, services = null) {
  const timers = fakeTimers()
  const live = createMetricsLive({
    viewport,
    services,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
  })
  return { live, timers }
}

test('节流：连续 5 次变更只排 1 个定时器、只重算 1 次（按 300ms 窗口合并）', () => {
  const viewport = fakeViewport(boxSnapshot(6000))
  const { live, timers } = liveWithFakeTimers(viewport)
  try {
    live.activate()
    assert.equal(live.getState().computeCount, 1, 'activate 立即算一次（首屏不等 300ms）')
    assert.equal(live.getState().result.totals.maxHeightM, 6)

    for (let index = 0; index < 5; index += 1) {
      viewport.setSnapshot(boxSnapshot(3000 * (index + 2)))
      viewport.emit()
    }

    assert.equal(live.counters().requestCount, 5, '五次变更都到了控制器')
    assert.equal(timers.pending(), 1, '窗口内只保留一个尾沿定时器（不叠加）')
    assert.deepEqual(timers.delays(), [METRICS_THROTTLE_MS])
    assert.equal(live.getState().computeCount, 1, '窗口内不执行重算')
    assert.equal(live.hasPending(), true)

    timers.tick()
    assert.equal(live.getState().computeCount, 2, '合并成恰好 1 次重算')
    assert.equal(live.hasPending(), false)
    // 重算读的是执行那一刻的最新快照（最后一次变更 height=18000）。
    assert.equal(live.getState().result.totals.maxHeightM, 18)

    // 之后再来一次变化：重新开窗（上一轮已清理，不会积累定时器）。
    viewport.emit()
    assert.equal(timers.pending(), 1)
    timers.tick()
    assert.equal(live.getState().computeCount, 3)
  } finally {
    live.dispose()
  }
})

test('节流：面板关闭（deactivate）取消 pending 并退订两个来源', () => {
  const viewport = fakeViewport(boxSnapshot(6000))
  const services = fakeServices()
  const { live, timers } = liveWithFakeTimers(viewport, services)
  try {
    live.activate()
    assert.equal(viewport.listenerCount(), 1)
    assert.equal(services.listenerCount(METRICS_SITE_SERVICE_ID), 1)

    viewport.emit()
    assert.equal(live.hasPending(), true)
    const before = live.getState().computeCount

    live.deactivate()
    assert.equal(live.hasPending(), false, 'deactivate 必须取消 pending')
    assert.equal(viewport.listenerCount(), 0, 'deactivate 必须退订视口')
    assert.equal(services.listenerCount(METRICS_SITE_SERVICE_ID), 0, 'deactivate 必须退订场地服务')

    timers.tick()
    assert.equal(live.getState().computeCount, before, '取消之后不再有迟到重算')

    // 退订后变化不再触达控制器（没有消费者就不排 CPU）。
    viewport.emit()
    services.publish(METRICS_SITE_SERVICE_ID, { siteBoundary: { netArea: 1e6 } })
    assert.equal(live.hasPending(), false)
    assert.equal(live.counters().requestCount, 1)
  } finally {
    live.dispose()
  }
})

test('卸载（dispose）：之后任何变化都不再重算，pending 被清掉', () => {
  const viewport = fakeViewport(boxSnapshot(6000))
  const { live, timers } = liveWithFakeTimers(viewport)
  const seen = []
  const off = live.subscribe((state) => seen.push(state.computeCount))
  live.activate()
  viewport.emit()
  assert.equal(live.hasPending(), true)
  const before = live.getState().computeCount

  live.dispose()
  assert.equal(live.hasPending(), false)
  assert.equal(viewport.listenerCount(), 0)
  const requestCount = live.counters().requestCount

  viewport.emit()
  timers.tick()
  assert.equal(live.getState().computeCount, before, '卸载后不再重算')
  assert.equal(live.counters().requestCount, requestCount, '卸载后连请求都不记')
  // 订阅在卸载时被清空：不再通知任何监听方。
  const afterDispose = seen.length
  live.dispose()
  assert.equal(seen.length, afterDispose)
  off()
})

test('手动重算（recompute）立即执行并取消已排队的那次', () => {
  const viewport = fakeViewport(boxSnapshot(6000))
  const { live, timers } = liveWithFakeTimers(viewport)
  try {
    live.activate()
    viewport.emit()
    assert.equal(live.hasPending(), true)

    live.recompute()
    assert.equal(live.hasPending(), false, '手动重算取消 pending（不重复算两次）')
    assert.equal(live.getState().computeCount, 2)
    timers.tick()
    assert.equal(live.getState().computeCount, 2, '被取消的尾沿不会补算')
  } finally {
    live.dispose()
  }
})

test('没有消费者时（面板没开）不排 CPU，activate 时补算', () => {
  const viewport = fakeViewport(boxSnapshot(6000))
  const { live, timers } = liveWithFakeTimers(viewport)
  try {
    // 装配后、面板挂载前：订阅在，但没有消费者。
    viewport.emit()
    assert.equal(live.hasPending(), false)
    assert.equal(live.counters().requestCount, 0)
    assert.equal(live.counters().rejectedWhileInactive, 1)
    assert.equal(timers.pending(), 0)

    live.activate()
    assert.equal(live.getState().status, 'ready', 'activate 立即补算一次')
    assert.equal(live.getState().computeCount, 1)
  } finally {
    live.dispose()
  }
})

test('真实计时：拖高体块后 < 1000ms 拿到新指标（ADR M1 验收线）', async () => {
  const viewport = fakeViewport(boxSnapshot(6000))
  const live = createMetricsLive({ viewport, services: null })
  const seen = []
  const off = live.subscribe((state) => {
    if (state.computeCount > 1) seen.push({ at: Date.now(), state })
  })
  try {
    live.activate()
    assert.equal(live.getState().result.totals.maxHeightM, 6)

    // 模拟"拖拉体块高度"：网格换了 + 一次变更事件。
    const startedAt = Date.now()
    viewport.setSnapshot(boxSnapshot(12000))
    viewport.emit()

    const deadline = startedAt + 1500
    while (seen.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    const elapsed = (seen[0]?.at ?? Date.now()) - startedAt

    assert.equal(seen.length, 1, '一次变化只产生一次重算')
    assert.ok(elapsed < 1000, `必须 1 秒内刷新，实际 ${elapsed} ms`)
    assert.ok(
      elapsed >= METRICS_THROTTLE_MS - 50,
      `不应早于节流窗口（约 ${METRICS_THROTTLE_MS} ms），实际 ${elapsed} ms`,
    )
    assert.equal(seen[0].state.result.totals.maxHeightM, 12, '面板读到的是新高度')
    assert.equal(seen[0].state.result.totals.grossArea, 400, '12m / 3m = 4 层 × 100 m²')
  } finally {
    off()
    live.dispose()
  }
})

test('场地服务发布 → 触发重算；净用地变化体现在 FAR 上', () => {
  const viewport = fakeViewport(boxSnapshot(6000))
  const services = fakeServices()
  const { live, timers } = liveWithFakeTimers(viewport, services)
  try {
    live.activate()
    assert.equal(live.getState().status, 'ready')
    assert.equal(live.getState().result.site.status, 'unbound')

    services.publish(METRICS_SITE_SERVICE_ID, { siteBoundary: { netArea: 200e6 } })
    assert.equal(live.hasPending(), true, '场地变化也走同一条节流路径')
    timers.tick()

    assert.equal(live.getState().site.bound, true)
    assert.equal(live.getState().result.site.status, 'ok')
    assert.equal(live.getState().result.site.far, 1)
  } finally {
    live.dispose()
  }
})


test('site.context.v1 的发布值是服务对象（{get,subscribe}）时，指标必须取 get() 并跟随其推送', () => {
  // 真机验收发现的缺陷：PluginServices 里存的是"只读服务对象"，不是 context。
  // 早先版本把服务对象当 context → netArea 永远 null（FAR/密度显示 —）。
  const snapshot = {
    meshes: [
      {
        bodyId: 'b1',
        positions: new Float32Array([0, 0, 0, 10000, 0, 0, 10000, 10000, 0, 0, 10000, 0, 0, 0, 6000]),
        indices: new Uint32Array([0, 1, 2]),
      },
    ],
  }
  let context = {
    version: 1,
    location: { lat: 39.9, lng: 116.4, trueNorthDeg: 0 },
    siteBoundary: { objectId: 'cv-1', netArea: 100_000_000 },
    constraints: { maxFar: 3, maxDensity: 1.2 },
  }
  const serviceListeners = []
  const service = {
    get: () => context,
    subscribe: (listener) => {
      serviceListeners.push(listener)
      return () => {}
    },
  }
  const live = createMetricsLive({
    viewport: { attached: true, sceneMesh: () => snapshot, onSceneMeshChange: () => () => {} },
    services: {
      get: () => service,
      subscribe: (id, listener) => {
        if (id === METRICS_SITE_SERVICE_ID) listener(service)
        return () => {}
      },
    },
    throttleMs: 0,
    setTimeout: (fn) => { fn(); return 1 },
    clearTimeout: () => {},
  })
  live.activate()
  assert.equal(live.getState().result.site.netArea, 100, 'netArea 必须来自服务 get()（mm²→m²）')
  assert.equal(live.getState().result.site.far, 2, 'FAR = 200/100')
  assert.equal(live.getState().result.site.status, 'ok')

  context = { ...context, siteBoundary: { objectId: 'cv-1', netArea: 200_000_000 } }
  for (const listener of serviceListeners) listener(context)
  assert.equal(live.getState().result.site.netArea, 200, '服务推送后 netArea 更新')
  assert.equal(live.getState().result.site.far, 1, 'FAR 随净用地变化为 1.00')
  live.dispose()
})
