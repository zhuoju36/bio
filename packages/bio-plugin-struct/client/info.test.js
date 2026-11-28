/**
 * 结构插件信息回执通道的契约（`info.js`）。
 *
 * 覆盖三条**决策点**：
 *
 *  - 本插件自己的回执（显示开关）走注入出口；
 *  - 跨插件事件 `bio:struct-info` 经同一条出口，成功后置 `detail.handled`
 *    （派发方据此决定是否退回右下角通知）；
 *  - 出口失败 / 消息畸形时保持 `handled=false`，且不抛异常。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  STRUCT_INFO_EVENT,
  handleStructInfo,
  installInfoNotice,
  listenStructInfo,
  notifyInfo,
} from './info.js'

/** 每个用例都从"没有注入出口"开始，避免模块级状态串味。 */
function reset() {
  installInfoNotice(null)
}

/** 最小窗口替身：只实现监听/摘除/派发。 */
function createWindow() {
  const listeners = new Map()
  return {
    addEventListener(type, handler) {
      const list = listeners.get(type) ?? []
      list.push(handler)
      listeners.set(type, list)
    },
    removeEventListener(type, handler) {
      listeners.set(
        type,
        (listeners.get(type) ?? []).filter((item) => item !== handler),
      )
    },
    dispatchEvent(event) {
      for (const handler of [...(listeners.get(event.type) ?? [])]) handler(event)
      return true
    },
    listenerCount(type) {
      return (listeners.get(type) ?? []).length
    },
  }
}

test('installInfoNotice + notifyInfo：注入出口后消息原样送达', () => {
  reset()
  const shown = []
  installInfoNotice((message) => shown.push(message))
  assert.equal(notifyInfo('已显示支座'), true)
  assert.deepEqual(shown, ['已显示支座'])
})

test('notifyInfo：tone 默认 info，warn / error 原样送达出口；未知值回落 info', () => {
  reset()
  const shown = []
  installInfoNotice((message, tone) => shown.push(`${tone}:${message}`))
  assert.equal(notifyInfo('普通回执'), true)
  assert.equal(notifyInfo('降级提示', 'warn'), true)
  assert.equal(notifyInfo('失败', 'error'), true)
  assert.equal(notifyInfo('坏 tone', 'fatal'), true)
  assert.deepEqual(shown, [
    'info:普通回执',
    'warn:降级提示',
    'error:失败',
    'info:坏 tone',
  ])
})

test('handleStructInfo：detail.tone 透传；畸形 tone 回落 info 且不抛', () => {
  reset()
  const shown = []
  installInfoNotice((message, tone) => shown.push(`${tone}:${message}`))
  for (const [tone, expected] of [
    [undefined, 'info'],
    ['warn', 'warn'],
    ['error', 'error'],
    ['fatal', 'info'],
    [42, 'info'],
    [{}, 'info'],
  ]) {
    const detail = { message: '模型已锁定', handled: false, tone }
    assert.equal(handleStructInfo({ detail }), true)
    assert.equal(detail.handled, true)
    assert.equal(shown.at(-1), `${expected}:模型已锁定`, `tone=${JSON.stringify(tone)}`)
  }
})

test('notifyInfo：空串 / 非字符串忽略，出口不被调用', () => {
  reset()
  const shown = []
  installInfoNotice((message) => shown.push(message))
  for (const bad of ['', '   ', null, undefined, 42, {}, []]) {
    assert.equal(notifyInfo(bad), false)
  }
  assert.deepEqual(shown, [])
})

test('notifyInfo：没注入出口时不抛，并返回 false（派发方要兜底通知）', () => {
  reset()
  assert.doesNotThrow(() => notifyInfo('模型已锁定'))
  assert.equal(notifyInfo('模型已锁定'), false, '静默吞掉回执比多弹一条更糟')
})

test('handleStructInfo：合法事件 → 注入出口收到消息并把 handled 置 true', () => {
  reset()
  const shown = []
  installInfoNotice((message) => shown.push(message))
  const detail = { message: '模型已锁定：编辑入口已停用。', handled: false }

  assert.equal(handleStructInfo({ detail }), true)
  assert.deepEqual(shown, ['模型已锁定：编辑入口已停用。'])
  assert.equal(detail.handled, true, '派发方据此不再退回平台通知')
})

test('handleStructInfo：畸形 detail / 空消息 → 不显示、不置 handled、不抛', () => {
  reset()
  const shown = []
  installInfoNotice((message) => shown.push(message))
  const cases = [
    null,
    undefined,
    {},
    { detail: null },
    { detail: 'nope' },
    { detail: { message: '' } },
    { detail: { message: '   ' } },
    { detail: { message: 42 } },
  ]
  for (const event of cases) {
    const detail = event?.detail
    assert.equal(handleStructInfo(event), false, `应忽略 ${JSON.stringify(event)}`)
    if (detail !== null && typeof detail === 'object') {
      assert.notEqual(detail.handled, true, '没显示就不能声称已处理')
    }
  }
  assert.deepEqual(shown, [])
})

test('handleStructInfo：出口抛错 → 返回 false 且 handled 保持 false（派发方会兜底通知）', () => {
  reset()
  installInfoNotice(() => {
    throw new Error('toast host 已销毁')
  })
  const detail = { message: '已解锁模型', handled: false }
  assert.equal(handleStructInfo({ detail }), false)
  assert.equal(detail.handled, false)
})

test('listenStructInfo：收到窗口事件走同一条出口；dispose 后不再触发', () => {
  reset()
  const win = createWindow()
  const shown = []
  installInfoNotice((message) => shown.push(message))
  const dispose = listenStructInfo(win)
  assert.equal(win.listenerCount(STRUCT_INFO_EVENT), 1)

  const detail = { message: '求解完成，模型已锁定。', handled: false }
  win.dispatchEvent({ type: STRUCT_INFO_EVENT, detail })
  assert.deepEqual(shown, ['求解完成，模型已锁定。'])
  assert.equal(detail.handled, true)

  dispose()
  assert.equal(win.listenerCount(STRUCT_INFO_EVENT), 0)
  win.dispatchEvent({ type: STRUCT_INFO_EVENT, detail: { message: '再来一条' } })
  assert.deepEqual(shown, ['求解完成，模型已锁定。'], '重挂时旧监听不能重复弹 toast')
})

test('listenStructInfo：没有窗口时返回空操作（Node / 嵌入式宿主）', () => {
  reset()
  const dispose = listenStructInfo(undefined)
  assert.equal(typeof dispose, 'function')
  assert.doesNotThrow(() => dispose())
  assert.doesNotThrow(() => listenStructInfo(null)())
})

test('listenStructInfo：处理器抛错不冒泡（跨包事件里抛错会污染宿主控制台）', () => {
  reset()
  const win = createWindow()
  const dispose = listenStructInfo(win, () => {
    throw new Error('handler boom')
  })
  assert.doesNotThrow(() => win.dispatchEvent({ type: STRUCT_INFO_EVENT, detail: {} }))
  dispose()
})
