/**
 * 对象捕捉状态栏入口的契约：状态文案、菜单快照、命令 id 兼容。
 *
 * 菜单 DOM 属于浏览器行为，真机验收覆盖；这里用真实 store 钉住
 * "按钮文案 → store" 没有中间层，以及迁移后 `data-command` 保持旧 id。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SNAP_STATUS_COMMAND_ID,
  SNAP_STATUS_ID,
  createSnapStatusItem,
  snapMenuSnapshot,
  snapStatusText,
} from './snap-status.js'
import { store } from './store.js'
import { setLocale } from './i18n.js'

function snapshot() {
  return {
    enabled: store.snapEnabled,
    grid: store.snapGrid,
    radius: store.snapRadius,
    spacing: store.snapGridSpacing,
    kinds: [...store.snapKinds],
  }
}

function restore(saved) {
  store.snapEnabled = saved.enabled
  store.snapGrid = saved.grid
  store.snapRadius = saved.radius
  store.snapGridSpacing = saved.spacing
  store.snapKinds = saved.kinds
  store.persistDisplay()
}

test('状态项：id/commandId/order 稳定，commandId 沿用旧捕捉命令', () => {
  const status = createSnapStatusItem({ store })
  assert.equal(status.item.id, SNAP_STATUS_ID)
  assert.equal(status.item.id, 'struct.snap.status')
  assert.equal(status.item.commandId, SNAP_STATUS_COMMAND_ID)
  assert.equal(status.item.commandId, 'struct.model.snap')
  assert.equal(status.item.order, 40)
  assert.equal(typeof status.item.text, 'function')
  assert.equal(typeof status.item.title, 'function')
  assert.equal(typeof status.item.onClick, 'function')
  assert.equal(status.isOpen(), false)
})

test('状态文案跟随 store；菜单快照包含开关/网格/类型/半径', () => {
  const saved = snapshot()
  setLocale('zh-CN')
  try {
    store.snapEnabled = true
    assert.match(snapStatusText(store), /开/)
    store.snapEnabled = false
    assert.match(snapStatusText(store), /关/)

    store.snapEnabled = true
    store.snapGrid = true
    store.setSnapRadius(20)
    store.setSnapKind('endpoint', true)
    const state = snapMenuSnapshot(store)
    assert.equal(state.enabled, true)
    assert.equal(state.grid, true)
    assert.equal(state.radius, 20)
    assert.ok(state.kinds.includes('endpoint'))
    assert.ok(state.kinds.includes('node'))
  } finally {
    restore(saved)
  }
})

test('无 document 时点击不抛错（Node / 旧宿主）', () => {
  const status = createSnapStatusItem({ store })
  assert.doesNotThrow(() => status.item.onClick())
  assert.equal(status.isOpen(), false)
})
