/**
 * 模型树行内删除动作：孤立节点的**跨包请求契约**。
 *
 * 决策点：
 *  - 二次确认只在"确实要发请求"之前问一次；取消/确认框抛错都不删；
 *  - 下标 0 是合法的孤立节点身份，不能被"正整数 id"规则误杀；
 *  - 没装视口（无人接住事件）时如实提示，不假装成功；
 *  - 畸形载荷不发事件（跨包边界不信任输入）。
 *
 * 支座没有删除动作（ADR-0057）：它是结点属性，删结点即删支座。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ISOLATED_JOINT_DELETE_EVENT,
  requestIsolatedJointDelete,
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

test('requestIsolatedJointDelete：按 joint id 派发 {joint}', async () => {
  const { target, events } = makeWindow(true)
  const view = makeView()
  assert.equal(await requestIsolatedJointDelete(view, { id: 7 }, target), true)
  assert.match(view.asked[0], /确定删除孤立节点 #7/)
  assert.equal(events.length, 1)
  assert.equal(events[0].type, ISOLATED_JOINT_DELETE_EVENT)
  assert.deepEqual(events[0].detail, { joint: 7, handled: true })
})

test('requestIsolatedJointDelete：非正整数 / 缺字段拒绝；没有视口时提示', async () => {
  const view = makeView()
  const { target } = makeWindow(true)
  for (const bad of [null, undefined, {}, { id: 0 }, { id: -1 }, { id: 1.5 }, { id: '7' }]) {
    assert.equal(await requestIsolatedJointDelete(view, bad, target), false, `应拒绝 ${JSON.stringify(bad)}`)
  }
  const noWindow = makeWindow(false)
  assert.equal(await requestIsolatedJointDelete(view, { id: 7 }, noWindow.target), false)
  assert.match(view.notifications.at(-1).message, /无法删除孤立节点/)
})
