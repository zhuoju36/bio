/**
 * F5 求解快捷键的单元测试。
 *
 * 这里钉住四条决策：
 *
 *  1. F5 触发求解，并 **preventDefault**（不刷新浏览器）；
 *  2. 焦点在 input / textarea / select / contentEditable 里**不接管**；
 *  3. 求解中（`isRunning()` 为 true）忽略动作，但**仍然拦掉刷新**；
 *  4. 带修饰键的组合（Ctrl+F5 = 浏览器强制刷新）不抢；解绑后不再响应。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SOLVE_COMMAND_ID,
  bindSolveShortcut,
  isCommandDisabled,
  isEditableTarget,
} from '../shortcuts.js'

/** 只实现 keydown 的最小事件目标。 */
function createTarget() {
  const listeners = new Set()
  return {
    addEventListener(type, handler) {
      if (type === 'keydown') listeners.add(handler)
    },
    removeEventListener(type, handler) {
      if (type === 'keydown') listeners.delete(handler)
    },
    listenerCount: () => listeners.size,
    dispatch(event) {
      for (const handler of [...listeners]) handler(event)
      return event
    },
  }
}

function keyEvent(key, extra = {}) {
  let prevented = false
  return {
    key,
    target: undefined,
    preventDefault() {
      prevented = true
    },
    get prevented() {
      return prevented
    },
    ...extra,
  }
}

test('F5：拦截默认刷新并执行 run', () => {
  const target = createTarget()
  const calls = []
  bindSolveShortcut({ target, run: () => calls.push('solve') })
  const event = keyEvent('F5')
  target.dispatch(event)
  assert.equal(event.prevented, true)
  assert.deepEqual(calls, ['solve'])
})

test('焦点在输入控件内：不接管（不 preventDefault、不求解）', () => {
  const target = createTarget()
  const calls = []
  bindSolveShortcut({ target, run: () => calls.push('solve') })
  for (const tag of ['INPUT', 'TEXTAREA', 'SELECT']) {
    const event = keyEvent('F5', { target: { tagName: tag } })
    target.dispatch(event)
    assert.equal(event.prevented, false, `${tag} 内不该 preventDefault`)
  }
  const editable = keyEvent('F5', { target: { tagName: 'DIV', isContentEditable: true } })
  target.dispatch(editable)
  assert.equal(editable.prevented, false)
  assert.deepEqual(calls, [])
  assert.equal(isEditableTarget({ tagName: 'input' }), true)
  assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: true }), true)
  assert.equal(isEditableTarget({ tagName: 'DIV' }), false)
  assert.equal(isEditableTarget(null), false)
})

test('求解中：动作被忽略，但浏览器刷新仍然被拦掉', () => {
  const target = createTarget()
  const calls = []
  bindSolveShortcut({
    target,
    run: () => calls.push('solve'),
    isRunning: () => true,
  })
  const event = keyEvent('F5')
  target.dispatch(event)
  assert.equal(event.prevented, true)
  assert.deepEqual(calls, [], '求解中不得重入')
})

test('带修饰键的 F5 不抢（Ctrl+F5 是浏览器强制刷新）', () => {
  const target = createTarget()
  const calls = []
  bindSolveShortcut({ target, run: () => calls.push('solve') })
  for (const modifier of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }]) {
    const event = keyEvent('F5', modifier)
    target.dispatch(event)
    assert.equal(event.prevented, false)
  }
  assert.deepEqual(calls, [])
})

test('其他按键不响应；解绑后 F5 不再执行', () => {
  const target = createTarget()
  const calls = []
  const dispose = bindSolveShortcut({ target, run: () => calls.push('solve') })
  target.dispatch(keyEvent('F6'))
  assert.deepEqual(calls, [])
  dispose()
  assert.equal(target.listenerCount(), 0)
  target.dispatch(keyEvent('F5'))
  assert.deepEqual(calls, [])
})

test('装配错误：缺目标/缺 run 在绑定时就报错', () => {
  assert.throws(() => bindSolveShortcut({ run: () => {} }), /事件目标/)
  assert.throws(() => bindSolveShortcut({ target: createTarget() }), /run\(\)/)
})

test('isCommandDisabled：读按钮 aria-disabled；按钮不存在返回 false', () => {
  const doc = {
    querySelector(selector) {
      if (selector !== `[data-command="${SOLVE_COMMAND_ID}"]`) return null
      return {
        getAttribute(name) {
          return name === 'aria-disabled' ? 'true' : null
        },
      }
    },
  }
  assert.equal(isCommandDisabled(doc, SOLVE_COMMAND_ID), true)
  assert.equal(isCommandDisabled({ querySelector: () => null }, SOLVE_COMMAND_ID), false)
  assert.equal(isCommandDisabled(undefined, SOLVE_COMMAND_ID), false)
})
