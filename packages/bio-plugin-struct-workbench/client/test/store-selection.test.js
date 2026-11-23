/**
 * 荷载选中（`store.selectLoad`）的契约。
 *
 * 它和通用 `selection` 分开：点一条荷载时构件选中要保持不变（右栏属性仍显示
 * 它作用的构件），所以这里单独钉住"写入什么、拒绝什么"。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { createWorkbenchStore } from '../store.js'

test('selectLoad：写入规范的 {kind,patternId,loadIndex} 并通知订阅者', () => {
  const store = createWorkbenchStore()
  let notifications = 0
  store.subscribe(() => {
    notifications += 1
  })
  store.selectLoad({ patternId: 40, loadIndex: 1 })
  assert.deepEqual(store.state.loadSelection, {
    kind: 'load',
    patternId: 40,
    loadIndex: 1,
  })
  assert.equal(notifications, 1)

  store.selectLoad(null)
  assert.equal(store.state.loadSelection, null)
  assert.equal(notifications, 2)
})

test('selectLoad：畸形输入不写坏状态（不出现"差一位"的删除目标）', () => {
  const store = createWorkbenchStore()
  store.selectLoad({ patternId: 40, loadIndex: 1 })
  const previous = store.state.loadSelection

  for (const bad of [
    { patternId: 40, loadIndex: -1 },
    { patternId: 40, loadIndex: 1.5 },
    { patternId: 40 },
    { loadIndex: 0 },
    { patternId: Number.NaN, loadIndex: 0 },
    'nope',
  ]) {
    store.selectLoad(bad)
    assert.equal(store.state.loadSelection, previous, `应忽略 ${JSON.stringify(bad)}`)
  }
})

test('selectLoad：不改变通用 selection（构件属性面板不跟着清空）', () => {
  const store = createWorkbenchStore()
  store.select({ kind: 'member', id: 3 })
  store.selectLoad({ patternId: 40, loadIndex: 0 })
  assert.deepEqual(store.state.selection, { kind: 'member', id: 3 })
})
