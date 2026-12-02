/**
 * P339 状态栏「选中数量」：节点 / 框架 / 面 / 体块分别计数。
 *
 * 纯函数 + 状态项描述符两层都测；不挂外壳 DOM。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { translate } from '../i18n.js'
import {
  SELECTION_STATUS_ITEM_ID,
  createSelectionStatusItem,
  selectionCounts,
} from '../selection-status.js'

const zh = (key, params) => translate('zh-CN', key, params)

const DOCUMENT = {
  members: [
    { id: 1, kind: 'frame' },
    { id: 2, kind: 'frame' },
    { id: 3, kind: 'surface' },
    { id: 4, kind: 'solid' },
    { id: 5, kind: 'solid' },
    // 坏行不计数，也不抛。
    null,
    { id: '6', kind: 'frame' },
    { id: 7 },
  ],
}

test('selectionCounts：按文档 kind 分类计数，坏 id / 未知 kind 不猜', () => {
  assert.deepEqual(selectionCounts(null, DOCUMENT), {
    nodes: 0,
    frames: 0,
    surfaces: 0,
    solids: 0,
  })
  assert.deepEqual(
    selectionCounts(
      { members: [1, 2, 3, 4, 5, 7, 99, '1'], nodes: [10, 11, 11, 0, -2, '12'] },
      DOCUMENT,
    ),
    { nodes: 2, frames: 2, surfaces: 1, solids: 2 },
    '结点去重；id 7 没有 kind 不猜；99 不在文档里不计数',
  )
  // 没有文档时只数节点，构件分类无从谈起（不猜成框架）。
  assert.deepEqual(selectionCounts({ members: [1, 2], nodes: [3] }, null), {
    nodes: 1,
    frames: 0,
    surfaces: 0,
    solids: 0,
  })
})

test('状态项：紧挨锁定按钮（leading / order 11），文案随 store 变化', () => {
  const state = {
    document: DOCUMENT,
    selectionSet: { members: [1, 3, 4], nodes: [8] },
  }
  const item = createSelectionStatusItem({ store: { state } })
  assert.equal(item.id, SELECTION_STATUS_ITEM_ID)
  assert.equal(item.leading, true)
  assert.equal(item.order, 11, '锁定项是 10，计数排在它右侧')
  assert.equal(item.text(), zh('workbench.selection.status', {
    nodes: 1,
    frames: 1,
    surfaces: 1,
    solids: 1,
  }))
  assert.match(item.title(), /隐藏的对象会被移出选择/)

  state.selectionSet = { members: [], nodes: [] }
  assert.equal(item.text(), zh('workbench.selection.status', {
    nodes: 0,
    frames: 0,
    surfaces: 0,
    solids: 0,
  }), '无选中显示 0（不隐藏按钮，避免状态栏左右跳动）')
})
