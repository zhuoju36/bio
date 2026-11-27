/**
 * 视口侧模型锁的契约。
 *
 * 覆盖：6 个写动作的锁定矩阵、未知动作 fail-closed、镜像只接受布尔、
 * 事件到达后状态生效 / 同值不重复通知 / 卸载后不再响应、提示文案含解锁路径。
 *
 * 视口里的"真正入口"（绘制、删除、拖动）在 `viewport.js` 的挂载闭包里，
 * 依赖 three 与 DOM，Node 里 import 不了；这些入口由真实浏览器验收
 * （`docs/ui-mockups/real/p54-acceptance.mjs`）覆盖。本文件把**判定矩阵**
 * 与事件通道钉死，入口接线只需调用同一个 `canEditViewport`。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { translate } from './i18n.js'
import {
  LOCK_CHANGED_EVENT,
  VIEWPORT_EDIT_ACTIONS,
  applyLockChanged,
  blockedViewportNotice,
  canEditViewport,
  installLockMirror,
  isViewportEditAction,
} from './lock-guard.js'

/** 最小 window 替身。 */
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
    emit(type, detail) {
      for (const handler of [...(listeners.get(type) ?? [])]) handler({ type, detail })
    },
    listenerCount(type) {
      return (listeners.get(type) ?? []).length
    },
  }
}

test('canEditViewport：锁定后 6 个写动作全部禁止，解锁后全部允许', () => {
  assert.deepEqual([...VIEWPORT_EDIT_ACTIONS], ['draw', 'delete', 'drag', 'duplicate', 'link', 'isolate'])
  for (const action of VIEWPORT_EDIT_ACTIONS) {
    assert.equal(canEditViewport({ locked: true }, action), false, `锁定时应禁止 ${action}`)
    assert.equal(canEditViewport({ locked: false }, action), true, `解锁时应允许 ${action}`)
    assert.equal(canEditViewport({}, action), true, `缺 locked 字段按未锁定：${action}`)
  }
})

test('canEditViewport：未知动作一律拒绝', () => {
  for (const action of ['', 'select', 'view', 'result', 'solve', 'minimize', 1, null]) {
    assert.equal(canEditViewport({ locked: false }, action), false, `未知动作应拒绝：${String(action)}`)
    assert.equal(isViewportEditAction(action), false)
  }
})

test('查看类动作不在"可编辑动作"里（选择/视图/结果/求解不受锁影响）', () => {
  // 这些动作**不调用**守卫；列在这里是为了防止以后把"查看"误加进编辑清单。
  for (const action of ['select', 'box-select', 'view', 'result', 'solve', 'export']) {
    assert.equal(isViewportEditAction(action), false, action)
  }
})

test('blockedViewportNotice：中英文都给出动作与解锁路径', () => {
  const draw = blockedViewportNotice('draw')
  assert.ok(draw.includes('模型已锁定'), draw)
  assert.ok(draw.includes('绘制构件/节点/支座'), draw)
  assert.ok(draw.includes('解锁'), draw)
  // P7.14：锁入口在状态栏（不再要求切回「模型」页）。
  assert.ok(draw.includes('状态栏'), draw)

  const en = translate('en-US', 'struct.lock.blocked', {
    action: translate('en-US', 'struct.lock.action.draw'),
  })
  assert.match(en, /locked/i)
  assert.match(en, /[Uu]nlock/)
  assert.match(en, /status bar/i)

  // 6 个动作各有独立文案，不是共用一个"编辑"。
  for (const action of VIEWPORT_EDIT_ACTIONS) {
    if (action === 'draw') continue
    assert.notEqual(
      translate('zh-CN', `struct.lock.action.${action}`),
      translate('zh-CN', 'struct.lock.action.draw'),
      action,
    )
  }
})

test('installLockMirror：事件到达后状态生效，选择/视图判定不受影响', () => {
  const win = createWindow()
  const store = { locked: false, emit() {} }
  const off = installLockMirror(store, win)
  assert.equal(win.listenerCount(LOCK_CHANGED_EVENT), 1)

  win.emit(LOCK_CHANGED_EVENT, { locked: true })
  assert.equal(store.locked, true)
  assert.equal(canEditViewport(store, 'draw'), false, '绘制入口被拦')
  assert.equal(canEditViewport(store, 'delete'), false, '删除入口被拦')
  assert.equal(canEditViewport(store, 'drag'), false, '拖动入口被拦')
  // 选择/视图没有守卫，锁定不影响它们：这是设计事实，不是漏挡。
  assert.equal(isViewportEditAction('select'), false)
  assert.equal(isViewportEditAction('view'), false)

  win.emit(LOCK_CHANGED_EVENT, { locked: false })
  assert.equal(store.locked, false)
  assert.equal(canEditViewport(store, 'draw'), true)

  off()
  assert.equal(win.listenerCount(LOCK_CHANGED_EVENT), 0)
  win.emit(LOCK_CHANGED_EVENT, { locked: true })
  assert.equal(store.locked, false, '卸载后不再响应')
})

test('installLockMirror：畸形载荷不改变镜像、不抛异常', () => {
  const win = createWindow()
  const store = { locked: false, emit() {} }
  installLockMirror(store, win)
  for (const detail of [undefined, null, 'x', {}, { locked: 'true' }, { locked: 1 }]) {
    win.emit(LOCK_CHANGED_EVENT, detail)
    assert.equal(store.locked, false, `应忽略 ${JSON.stringify(detail)}`)
  }
  // 没有 window 的环境（Node 直接 import store）安装也应安全。
  const off = installLockMirror(store, undefined)
  off()
})

test('applyLockChanged：同值不 emit（避免视口每帧重绘）', () => {
  let emits = 0
  const store = {
    locked: true,
    emit() {
      emits += 1
    },
  }
  assert.equal(applyLockChanged(store, { locked: true }), false)
  assert.equal(emits, 0)
  assert.equal(applyLockChanged(store, { locked: false }), true)
  assert.equal(emits, 1)
})
