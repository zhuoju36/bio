/**
 * P339「隐藏对象不可选中」的共享口径：显式隐藏 ∪ 整类显示模式隐藏。
 *
 * 视口点选/框选、模型树、命令选择都必须读同一份并集；这里钉住纯函数与
 * store 的"隐藏后取消已选"，不碰 three/DOM。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  combinedHiddenMemberIds,
  hiddenCategoryMemberIds,
  memberCategoryOfRecord,
  selectionTargetHidden,
} from './hidden-members.js'
import { applySelectRequest, store } from './store.js'

const DOCUMENT = {
  members: [
    { id: 1, kind: 'frame' },
    { id: 2, kind: 'frame' },
    { id: 3, kind: 'surface' },
    { id: 4, kind: 'solid' },
  ],
}
const GEOMETRY = {
  members: [
    { id: 1, type: 'frame3d' },
    { id: 2, type: 'frame3d' },
    { id: 3, type: 'shell4' },
    { id: 4, type: 'hex8' },
  ],
}

function resetStore() {
  store.workspaceId = null
  store.geometry = null
  store.document = null
  store.selectedMembers = []
  store.selectedNodes = []
  store.selectedLink = null
  store.selectedSupport = null
  store.selection = null
  store.selectionRef = null
  store.hiddenMemberIds = new Set()
  store.displayMode = 'wire'
  store.surfaceDisplayMode = 'wire'
  store.solidDisplayMode = 'show'
  store.showNodes = true
  store.status = '就绪'
}

test('memberCategoryOfRecord：文档 kind 优先，几何类型兜底', () => {
  assert.equal(memberCategoryOfRecord({ type: 'frame3d' }, { kind: 'frame' }), 'frame')
  assert.equal(memberCategoryOfRecord({ type: 'shell4' }, { kind: 'surface' }), 'surface')
  assert.equal(memberCategoryOfRecord({ type: 'hex8' }, { kind: 'solid' }), 'solid')
  assert.equal(memberCategoryOfRecord({ type: 'shell4' }, undefined), 'surface')
  assert.equal(memberCategoryOfRecord({ type: 'frame3d' }, undefined), 'frame')
})

test('hiddenCategoryMemberIds：框架 / 面 / 体块各自的隐藏模式只藏自己的类别', () => {
  const frame = hiddenCategoryMemberIds({
    document: DOCUMENT,
    geometry: GEOMETRY,
    displayMode: 'hidden',
    surfaceDisplayMode: 'wire',
    solidDisplayMode: 'show',
  })
  assert.deepEqual([...frame].sort((a, b) => a - b), [1, 2])

  const surface = hiddenCategoryMemberIds({
    document: DOCUMENT,
    geometry: GEOMETRY,
    displayMode: 'wire',
    surfaceDisplayMode: 'hidden',
    solidDisplayMode: 'show',
  })
  assert.deepEqual([...surface], [3])

  const solid = hiddenCategoryMemberIds({
    document: DOCUMENT,
    geometry: GEOMETRY,
    displayMode: 'wire',
    surfaceDisplayMode: 'wire',
    solidDisplayMode: 'hidden',
  })
  assert.deepEqual([...solid], [4])

  // 没有任何类别隐藏：空集合（不要拿文档 id 列表冒充"画了哪些"）。
  assert.equal(
    hiddenCategoryMemberIds({
      document: DOCUMENT,
      geometry: GEOMETRY,
      displayMode: 'wire',
      surfaceDisplayMode: 'wire',
      solidDisplayMode: 'show',
    }).size,
    0,
  )
  assert.equal(hiddenCategoryMemberIds({ document: DOCUMENT }).size, 0)
})

test('combinedHiddenMemberIds：显式隐藏与整类隐藏取并集', () => {
  const hidden = combinedHiddenMemberIds(new Set([9]), {
    document: DOCUMENT,
    geometry: GEOMETRY,
    displayMode: 'wire',
    surfaceDisplayMode: 'hidden',
    solidDisplayMode: 'show',
  })
  assert.deepEqual([...hidden].sort((a, b) => a - b), [3, 9])
})

test('selectionTargetHidden：结点看 showNodes，构件看隐藏集合', () => {
  assert.equal(selectionTargetHidden({ kind: 'member', id: 3 }, { hiddenMembers: [3] }), true)
  assert.equal(selectionTargetHidden({ kind: 'member', id: 4 }, { hiddenMembers: [3] }), false)
  assert.equal(selectionTargetHidden({ kind: 'node', id: 7 }, { hiddenNodes: [7] }), true)
  assert.equal(selectionTargetHidden({ kind: 'node', id: 8 }, { hiddenNodes: [7] }), false)
  assert.equal(selectionTargetHidden({ kind: 'node', id: 1 }, { showNodes: false }), true)
  assert.equal(selectionTargetHidden({ kind: 'node', id: 1 }, { showNodes: true }), false)
  assert.equal(selectionTargetHidden({ kind: 'link', id: 1 }, { showNodes: false }), false)
  assert.equal(
    selectionTargetHidden({ kind: 'link', id: 1 }, { hiddenMembers: [1] }),
    true,
    '连接也走逐对象隐藏集合',
  )
})

test('store：整类隐藏后把该类已选对象移出选择，并广播可见性快照', () => {
  resetStore()
  store.document = DOCUMENT
  store.geometry = GEOMETRY
  store.selectedMembers = [1, 3]
  store.selectedNodes = [11]
  store.selection = 3
  store.selectionRef = { kind: 'member', id: 3 }
  const events = []
  const off = store.subscribe(() => events.push('emit'))
  try {
    // 框架隐藏：只移出框架 #1，面 #3 与结点保留。
    store.setDisplayMode('hidden')
    assert.deepEqual(store.selectedMembers, [3])
    assert.deepEqual(store.selectedNodes, [11])
    assert.equal(store.selection, 3)
    assert.ok(events.length >= 1)
    assert.deepEqual(store.visibilitySnapshot(), {
      hiddenMembers: [1, 2],
      hiddenNodes: [],
      hiddenAxes: [],
      showAxes: true,
      showNodes: true,
      displayMode: 'hidden',
      surfaceDisplayMode: 'wire',
      solidDisplayMode: 'show',
    })

    // 面隐藏：面 #3 也移出；主选中回落到仍选中的结点 #11。
    store.setSurfaceDisplayMode('hidden')
    assert.deepEqual(store.selectedMembers, [])
    assert.equal(store.selection, 11)
    assert.deepEqual(store.selectionRef, { kind: 'node', id: 11 })
    assert.deepEqual(store.selectedNodes, [11], '结点不受面隐藏影响')

    // 点显示隐藏：结点也移出。
    store.setShowNodes(false)
    assert.deepEqual(store.selectedNodes, [])
  } finally {
    off()
    resetStore()
  }
})

test('store：隐藏连接会把连接选择移出，并清掉 selectionRef', () => {
  resetStore()
  store.hiddenMemberIds = new Set([70])
  store.selectedLink = 70
  store.selectionRef = { kind: 'link', id: 70 }
  assert.equal(store.pruneSelectionForVisibility(), true)
  assert.equal(store.selectedLink, null)
  assert.equal(store.selectionRef, null)
  assert.equal(store.selection, null)
  resetStore()
})

test('store：applySelectRequest 拒绝隐藏构件与隐藏结点', () => {
  resetStore()
  store.document = DOCUMENT
  store.geometry = GEOMETRY
  store.displayMode = 'hidden'
  store.showNodes = false

  assert.equal(applySelectRequest({ kind: 'member', id: 1 }), false)
  assert.deepEqual(store.selectedMembers, [])
  assert.equal(applySelectRequest({ kind: 'node', id: 2 }), false)
  assert.deepEqual(store.selectedNodes, [])
  assert.equal(applySelectRequest({ members: [1, 2, 3], nodes: [2] }), true)
  assert.deepEqual(store.selectedMembers, [3], '集合形态里也过滤隐藏的框架')
  assert.deepEqual(store.selectedNodes, [])
  resetStore()
})
