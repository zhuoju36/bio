/**
 * 模型树行内删除动作：支座 / 孤立节点的**跨包请求契约**。
 *
 * 决策点：
 *  - 二次确认只在"确实要发请求"之前问一次；取消/确认框抛错都不删；
 *  - 下标 0 是合法的孤立节点身份，不能被"正整数 id"规则误杀；
 *  - 没装视口（无人接住事件）时如实提示，不假装成功；
 *  - 畸形载荷不发事件（跨包边界不信任输入）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ISOLATED_NODE_DELETE_EVENT,
  SUPPORT_DELETE_EVENT,
  requestIsolatedNodeDelete,
  requestSupportDelete,
} from '../object-actions.js'

/** 记录派发的事件；`handled` 由测试决定，模拟"视口接住/没接住"。 */
function makeWindow(handled = true) {
  const events = []
  const target = {
    dispatchEvent(event) {
      events.push(event)
      event.detail.handled = handled
      return true
    },
  }
  return { target, events }
}

function makeView({ answer = true, throws = false, confirm } = {}) {
  const asked = []
  const notifications = []
  return {
    asked,
    notifications,
    api: {
      confirm:
        confirm ??
        ((message) => {
          asked.push(message)
          if (throws) throw new Error('confirm 坏了')
          return answer
        }),
      notify(message, level) {
        notifications.push({ message, level })
      },
    },
  }
}

test('requestSupportDelete：确认一次 → 派发 bio:struct-support-delete，handled 回填', async () => {
  const { target, events } = makeWindow(true)
  const view = makeView()
  assert.equal(await requestSupportDelete(view, { id: 21 }, target), true)
  assert.equal(view.asked.length, 1)
  assert.match(view.asked[0], /确定删除支座 #21/)
  assert.equal(events.length, 1)
  assert.equal(events[0].type, SUPPORT_DELETE_EVENT)
  assert.deepEqual(events[0].detail, { id: 21, handled: true })
})

test('requestSupportDelete：取消确认/确认框抛错 → 不发事件', async () => {
  for (const options of [{ answer: false }, { throws: true }]) {
    const { target, events } = makeWindow(true)
    const view = makeView(options)
    assert.equal(await requestSupportDelete(view, { id: 21 }, target), false)
    assert.equal(events.length, 0, '不删的时候不该派发删除事件')
  }
})

test('requestSupportDelete：没有视口接住 → 明确提示，返回 false', async () => {
  const { target } = makeWindow(false)
  const view = makeView()
  assert.equal(await requestSupportDelete(view, { id: 21 }, target), false)
  assert.equal(view.notifications.length, 1)
  assert.match(view.notifications[0].message, /无法删除支座/)
  assert.equal(view.notifications[0].level, 'error')
})

test('requestSupportDelete：畸形 id 直接拒绝，连确认都不问', async () => {
  const { target, events } = makeWindow(true)
  const view = makeView()
  for (const bad of [null, undefined, {}, { id: 0 }, { id: -1 }, { id: 1.5 }, { id: '21' }]) {
    assert.equal(await requestSupportDelete(view, bad, target), false, `应拒绝 ${JSON.stringify(bad)}`)
  }
  assert.equal(view.asked.length, 0)
  assert.equal(events.length, 0)
})

test('requestIsolatedNodeDelete：下标 0 合法，派发 {index:0}', async () => {
  const { target, events } = makeWindow(true)
  const view = makeView()
  assert.equal(await requestIsolatedNodeDelete(view, { index: 0 }, target), true)
  assert.match(view.asked[0], /确定删除孤立节点 1/)
  assert.equal(events.length, 1)
  assert.equal(events[0].type, ISOLATED_NODE_DELETE_EVENT)
  assert.deepEqual(events[0].detail, { index: 0, handled: true })
})

test('requestIsolatedNodeDelete：负下标/小数/缺字段拒绝；没有视口时提示', async () => {
  const view = makeView()
  const { target } = makeWindow(true)
  for (const bad of [null, undefined, {}, { index: -1 }, { index: 1.5 }, { index: '0' }]) {
    assert.equal(await requestIsolatedNodeDelete(view, bad, target), false, `应拒绝 ${JSON.stringify(bad)}`)
  }
  const noWindow = makeWindow(false)
  assert.equal(await requestIsolatedNodeDelete(view, { index: 2 }, noWindow.target), false)
  assert.match(view.notifications.at(-1).message, /无法删除孤立节点/)
})
