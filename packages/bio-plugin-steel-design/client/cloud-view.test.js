/**
 * 「D/C 云图」切换/回退分支的单测（P331）。
 *
 * 旧宿主没有 `api.structResultView`、provider 没注册（open 返回 false）、
 * 跨插件调用抛错——三种都要返回 false，让 Ribbon 走原来的结果对话框；
 * 只有 open 成功才提示"已切换三维 D/C 云图"。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { notifyShort, switchToCloudView, waitForCloudReady } from './cloud-view.js'

test('切换成功：返回 true 并给 toast（带 provider id）', () => {
  const calls = []
  const api = {
    structResultView: {
      open(providerId) {
        calls.push(providerId)
        return true
      },
    },
    ui: { toast: (message) => calls.push(message) },
  }
  assert.equal(switchToCloudView(api, 'steel-utilization'), true)
  assert.deepEqual(calls, ['steel-utilization', '已切换三维 D/C 云图'])
})

test('旧宿主 / provider 不可用 / open 抛错：返回 false 交给调用方回退', () => {
  assert.equal(switchToCloudView({}, 'steel-utilization'), false)
  assert.equal(
    switchToCloudView({ structResultView: { open: () => false } }, 'steel-utilization'),
    false,
  )
  assert.equal(
    switchToCloudView(
      {
        structResultView: {
          open() {
            throw new Error('boom')
          },
        },
      },
      'steel-utilization',
    ),
    false,
  )
})

test('旧宿主提示：没有 ui.toast 时退回 api.notify', () => {
  const messages = []
  notifyShort({ notify: (message) => messages.push(message) }, '提示')
  assert.deepEqual(messages, ['提示'])
  // toast 承接了就不再重复 notify。
  const both = []
  notifyShort(
    {
      ui: { toast: (message) => (both.push(`toast:${message}`), true) },
      notify: (message) => both.push(`notify:${message}`),
    },
    '提示',
  )
  assert.deepEqual(both, ['toast:提示'])
})


test('waitForCloudReady：ready 变 true 返回；旧宿主/永不就绪/抛错返回 false', async () => {
  let polls = 0
  const api = {
    structResultView: {
      ready: () => {
        polls += 1
        return polls >= 3
      },
    },
  }
  assert.equal(await waitForCloudReady(api, 'id', { timeoutMs: 200, intervalMs: 5 }), true)
  assert.equal(polls >= 3, true)
  assert.equal(await waitForCloudReady({}, 'id', { timeoutMs: 20 }), false)
  assert.equal(
    await waitForCloudReady({ structResultView: {} }, 'id', { timeoutMs: 20 }),
    false,
  )
  assert.equal(
    await waitForCloudReady({ structResultView: { ready: () => false } }, 'id', { timeoutMs: 20, intervalMs: 5 }),
    false,
  )
  assert.equal(
    await waitForCloudReady(
      {
        structResultView: {
          ready() {
            throw new Error('boom')
          },
        },
      },
      'id',
      { timeoutMs: 20, intervalMs: 5 },
    ),
    false,
  )
})
