/**
 * 混凝土命令可用性缓存的单测（P331）。
 *
 * 钉住：无求解结果时「运行验算」禁用；无/过期验算结果时「D/C 云图」禁用；
 * 状态未知时也禁用（不拿未知状态放行）；事件触发重拉并通知，注销后摘监听。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CLOUD_NEEDS_RUN_REASON,
  CLOUD_STALE_REASON,
  RUN_NEEDS_ANALYSIS_REASON,
  STATE_LOADING_REASON,
  cloudDisabledReasonOf,
  createDesignStateCache,
  runDisabledReasonOf,
} from './command-state.js'

test('运行验算：只有 analysisReady 才可点', () => {
  assert.equal(runDisabledReasonOf(null), STATE_LOADING_REASON)
  assert.equal(runDisabledReasonOf({ analysisReady: false }), RUN_NEEDS_ANALYSIS_REASON)
  assert.match(RUN_NEEDS_ANALYSIS_REASON, /结构求解/)
  assert.equal(runDisabledReasonOf({ analysisReady: true }), null)
})

test('D/C 云图：要有未过期结果，过期/没有结果分别说明', () => {
  assert.equal(cloudDisabledReasonOf(null), STATE_LOADING_REASON)
  assert.equal(cloudDisabledReasonOf({ result: null }), CLOUD_NEEDS_RUN_REASON)
  assert.match(CLOUD_NEEDS_RUN_REASON, /运行验算/)
  assert.equal(cloudDisabledReasonOf({ result: null, resultStale: true }), CLOUD_STALE_REASON)
  assert.match(CLOUD_STALE_REASON, /过期/)
  assert.equal(cloudDisabledReasonOf({ result: { members: [] }, resultStale: false }), null)
  // 有旧结果但已判过期：同样禁用，不能拿旧 D/C 云图放行。
  assert.equal(cloudDisabledReasonOf({ result: { members: [] }, resultStale: true }), CLOUD_STALE_REASON)
})

function fakeTarget() {
  const handlers = new Map()
  return {
    addEventListener(name, handler) {
      const set = handlers.get(name) ?? new Set()
      set.add(handler)
      handlers.set(name, set)
    },
    removeEventListener(name, handler) {
      handlers.get(name)?.delete(handler)
    },
    dispatch(name) {
      for (const handler of [...(handlers.get(name) ?? [])]) handler({ type: name })
    },
    get names() {
      return [...handlers.keys()].filter((name) => (handlers.get(name)?.size ?? 0) > 0)
    },
  }
}

test('缓存：refresh 拉状态并通知，事件去重，注销后摘监听', async () => {
  const target = fakeTarget()
  let calls = 0
  let changes = 0
  const cache = createDesignStateCache({
    load: async () => {
      calls += 1
      return { analysisReady: true, result: null }
    },
    targetWindow: target,
    events: ['bio:concrete-changed', 'bio:struct-solved'],
    onChange: () => {
      changes += 1
    },
  })
  assert.equal(cache.get(), null)
  assert.deepEqual(target.names.sort(), ['bio:concrete-changed', 'bio:struct-solved'])
  await cache.refresh()
  assert.equal(calls, 1)
  assert.equal(changes, 1)
  assert.deepEqual(cache.get(), { analysisReady: true, result: null })
  // 同一轮多个事件合并成一次请求。
  target.dispatch('bio:concrete-changed')
  target.dispatch('bio:struct-solved')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(calls, 2)
  assert.equal(changes, 2)
  cache.dispose()
  assert.equal(target.names.length, 0)
  assert.equal(cache.get(), null)
})

test('缓存：读取失败退回禁用态（state = null），不沿用旧状态', async () => {
  let fail = false
  let last = 'unset'
  const cache = createDesignStateCache({
    load: async () => {
      if (fail) throw new Error('network')
      return { analysisReady: true }
    },
    targetWindow: null,
    onChange: (state) => {
      last = state
    },
  })
  await cache.refresh()
  assert.deepEqual(cache.get(), { analysisReady: true })
  fail = true
  await cache.refresh()
  assert.equal(cache.get(), null)
  assert.equal(last, null)
  cache.dispose()
})
