import test from 'node:test'
import assert from 'node:assert/strict'

import { createRequestActivityTracker, isMutationMethod } from './request-activity.ts'

test('isMutationMethod：只读方法不算写请求', () => {
  for (const method of [undefined, 'GET', 'get', 'HEAD', 'OPTIONS']) {
    assert.equal(isMutationMethod(method), false, `${String(method)} 应为只读`)
  }
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'post']) {
    assert.equal(isMutationMethod(method), true, `${String(method)} 应为写请求`)
  }
})

test('只读请求在飞时，写操作判定不忙；写请求在飞时才忙', () => {
  const tracker = createRequestActivityTracker()
  assert.equal(tracker.hasActiveRequests(), false)
  assert.equal(tracker.hasActiveMutations(), false)

  const endStatus = tracker.begin('GET')
  assert.equal(tracker.activeRequests, 1)
  assert.equal(tracker.activeMutations, 0)
  assert.equal(tracker.hasActiveRequests(), true)
  assert.equal(tracker.hasActiveMutations(), false, 'slow GET /api/solid/status 不应让安装被 409 拦截')

  const endInstall = tracker.begin('POST')
  assert.equal(tracker.activeRequests, 2)
  assert.equal(tracker.activeMutations, 1)
  assert.equal(tracker.hasActiveMutations(), true)

  endInstall()
  assert.equal(tracker.activeMutations, 0)
  assert.equal(tracker.hasActiveRequests(), true)
  endStatus()
  assert.equal(tracker.activeRequests, 0)
})

test('释放函数幂等，计数不会被减成负数', () => {
  const tracker = createRequestActivityTracker()
  const end = tracker.begin('POST')
  end()
  end()
  end()
  assert.equal(tracker.activeRequests, 0)
  assert.equal(tracker.activeMutations, 0)
  assert.equal(tracker.hasActiveRequests(), false)
  assert.equal(tracker.hasActiveMutations(), false)
})
