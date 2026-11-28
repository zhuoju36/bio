/**
 * 信息回执跨插件通道的契约（`announce.js`）。
 *
 * 钉住的是**回执不丢**：结构插件在就由它接（顶部 toast），它不在/没收下就
 * 退回平台通知；空消息不弹；事件通道抛错也不能让消息消失。
 *
 * 这里不 import 结构插件：两端只靠事件名与 `detail.handled` 对齐，本文件用
 * 一个最小窗口替身扮演"结构插件已监听"。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { STRUCT_INFO_EVENT, announceInfo } from '../announce.js'

/** 最小 window 替身：记录派发的事件，可挂监听。 */
function createWindow() {
  const listeners = new Map()
  return {
    dispatched: [],
    addEventListener(type, handler) {
      const list = listeners.get(type) ?? []
      list.push(handler)
      listeners.set(type, list)
    },
    dispatchEvent(event) {
      this.dispatched.push(event)
      for (const handler of [...(listeners.get(event.type) ?? [])]) handler(event)
      return true
    },
  }
}

/** 模拟"结构插件已监听并显示了顶部 toast"。 */
function listenAsStruct(win) {
  const shown = []
  win.addEventListener(STRUCT_INFO_EVENT, (event) => {
    shown.push(event.detail.message)
    event.detail.handled = true
  })
  return shown
}

test('有接收方：派发 bio:struct-info，handled=true 时不再调平台通知', () => {
  const win = createWindow()
  const shown = listenAsStruct(win)
  const notified = []
  const handled = announceInfo({ notify: (message, kind) => notified.push({ message, kind }) }, '模型已锁定', win)

  assert.equal(handled, true)
  assert.deepEqual(shown, ['模型已锁定'])
  assert.equal(win.dispatched.length, 1)
  assert.equal(win.dispatched[0].type, STRUCT_INFO_EVENT)
  assert.equal(win.dispatched[0].detail.message, '模型已锁定')
  assert.deepEqual(notified, [], '顶部 toast 接住就不该再弹右下角')
})

test('tone：detail.tone 透传给结构插件；缺省/非法值按 info，兜底通知同 tone', () => {
  const win = createWindow()
  const details = []
  win.addEventListener(STRUCT_INFO_EVENT, (event) => {
    details.push(event.detail.tone)
    event.detail.handled = true
  })
  assert.equal(announceInfo({ notify: () => {} }, '降级提示', win, 'warn'), true)
  assert.equal(announceInfo({ notify: () => {} }, '失败', win, 'error'), true)
  assert.equal(announceInfo({ notify: () => {} }, '普通', win), true)
  assert.equal(announceInfo({ notify: () => {} }, '怪 tone', win, 'fatal'), true)
  assert.deepEqual(details, ['warn', 'error', 'info', 'info'])

  // 没有接收方：兜底 api.notify 也必须带同一个 tone（不能降级成 info）。
  const notified = []
  const handled = announceInfo(
    { notify: (message, kind) => notified.push({ message, kind }) },
    '降级提示',
    createWindow(),
    'warn',
  )
  assert.equal(handled, false)
  assert.deepEqual(notified, [{ message: '降级提示', kind: 'warn' }])
})

test('没有接收方收下（handled 未置 true）：退回平台通知，且只报一次', () => {
  const win = createWindow()
  const notified = []
  const handled = announceInfo(
    { notify: (message, kind) => notified.push({ message, kind }) },
    '已解锁模型',
    win,
  )

  assert.equal(handled, false)
  assert.equal(win.dispatched.length, 1)
  assert.deepEqual(notified, [{ message: '已解锁模型', kind: 'info' }])
})

test('Node 无 document / 无 targetWindow：直接调 api.notify', () => {
  const notified = []
  const handled = announceInfo(
    { notify: (message, kind) => notified.push({ message, kind }) },
    '求解完成，模型已锁定',
  )
  assert.equal(handled, false)
  assert.deepEqual(notified, [{ message: '求解完成，模型已锁定', kind: 'info' }])
})

test('空串 / 非字符串忽略：不派发、不通知', () => {
  const win = createWindow()
  const shown = listenAsStruct(win)
  const notified = []
  for (const bad of ['', '   ', null, undefined, 42, {}, []]) {
    assert.equal(announceInfo({ notify: () => notified.push('x') }, bad, win), false)
  }
  assert.deepEqual(shown, [])
  assert.equal(win.dispatched.length, 0)
  assert.deepEqual(notified, [])
})

test('事件通道抛错：仍退回 api.notify（回执不能静默消失）', () => {
  const win = {
    dispatchEvent() {
      throw new Error('boom')
    },
  }
  const notified = []
  const handled = announceInfo(
    { notify: (message, kind) => notified.push({ message, kind }) },
    '模型已锁定',
    win,
  )
  assert.equal(handled, false)
  assert.deepEqual(notified, [{ message: '模型已锁定', kind: 'info' }])
})

test('api 缺 notify / 非对象：事件通道失败也不抛', () => {
  const win = { dispatchEvent: () => true }
  assert.doesNotThrow(() => announceInfo(null, '模型已锁定', win))
  assert.doesNotThrow(() => announceInfo({}, '模型已锁定', win))
})
