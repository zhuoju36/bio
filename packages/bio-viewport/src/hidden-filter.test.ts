/**
 * 可见 / 锁定过滤的单元测试（node --test，无 DOM、无 three）。
 *
 * 钉住 Phase 2 的统一口径：
 *  - 逐对象隐藏 / 整类隐藏 / 不可用（未激活幽灵）→ **不可选**；
 *  - 模型锁 / 逐对象锁 → **可选中但不可编辑**（`lock-guard` 的产品语义）；
 *  - kind 与 id 分属不同命名空间（隐藏 member #1 不影响 node #1）；
 *  - 坏输入（`null`、字符串、NaN、非迭代对象）不抛异常。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SelectionGate,
  combineIdSets,
  createSelectionGate,
  isSelectionHidden,
  normalizeIdSet,
  selectionFilterKey,
} from './hidden-filter.ts'

const member = (id: number | string): { kind: string; id: number | string } => ({
  kind: 'member',
  id,
})
const node = (id: number | string): { kind: string; id: number | string } => ({
  kind: 'node',
  id,
})

test('normalizeIdSet / combineIdSets：只留正整数、去重、并集不改入参', () => {
  assert.deepEqual([...normalizeIdSet([3, 1, 3, 0, -2, 1.5, Number.NaN, '4'])], [3, 1])
  assert.deepEqual([...normalizeIdSet(null)], [])
  assert.deepEqual([...normalizeIdSet(42)], [])
  assert.deepEqual([...combineIdSets(new Set([1, 2]), [2, 3])], [1, 2, 3])
  assert.deepEqual([...combineIdSets()], [])
})

test('SelectionGate：逐对象隐藏 / 不可用 / 整类隐藏 → 不可选', () => {
  const gate = new SelectionGate()
  gate.setHidden('member', [2])
  gate.setUnavailable('member', [3])
  gate.setKindHidden('node', true)

  assert.equal(gate.isSelectable(member(1)), true, '普通构件可选')
  assert.equal(gate.isSelectable(member(2)), false, '隐藏构件不可选')
  assert.equal(gate.isVisible(member(2)), false)
  assert.equal(gate.isSelectable(member(3)), false, '不可用（未激活幽灵）不可选')
  assert.equal(gate.isVisible(member(3)), true, '不可用 ≠ 隐藏')
  assert.equal(gate.isSelectable(node(1)), false, '结点整类隐藏时不可选')

  gate.setKindHidden('node', false)
  assert.equal(gate.isSelectable(node(1)), true, '恢复结点显示后可选')
  // kind 命名空间隔离：隐藏 member #2 不影响 node #2。
  assert.equal(gate.isSelectable(node(2)), true)
  assert.equal(gate.isSelectable(null), false)
  assert.equal(gate.isSelectable({ kind: '', id: 1 }), false)
})

test('SelectionGate：锁定不影响选择，只影响编辑', () => {
  const gate = new SelectionGate()
  gate.setLocked('member', [7])
  assert.equal(gate.isSelectable(member(7)), true, '逐对象锁仍可选中（lock-guard 语义）')
  assert.equal(gate.isEditable(member(7)), false)
  assert.equal(gate.isEditable(member(8)), true)

  gate.setModelLocked(true)
  assert.equal(gate.isSelectable(member(8)), true, '模型锁不禁选择')
  assert.equal(gate.isEditable(member(8)), false, '模型锁禁编辑')
  assert.equal(gate.locked, true)

  gate.setModelLocked(false)
  assert.equal(gate.isEditable(member(8)), true)
  // 隐藏项即使解锁也不可编辑（看不见的对象不能改）。
  gate.setHidden('member', [8])
  gate.setModelLocked(false)
  assert.equal(gate.isEditable(member(8)), false)
})

test('SelectionGate：filterSelectable / filterEditable 保序', () => {
  const gate = new SelectionGate()
  gate.setHidden('member', [2])
  gate.setLocked('member', [3])
  const items = [member(1), member(2), member(3), member(4)]
  assert.deepEqual(gate.filterSelectable(items), [member(1), member(3), member(4)])
  assert.deepEqual(gate.filterEditable(items), [member(1), member(4)])
})

test('SelectionGate.snapshot 只给计数，不泄漏内部集合', () => {
  const gate = new SelectionGate()
  gate.setHidden('member', [1, 2])
  gate.setUnavailable('member', [3])
  gate.setLocked('node', [9])
  gate.setKindHidden('surface', true)
  gate.setModelLocked(true)
  assert.deepEqual(gate.snapshot(), {
    hidden: { member: 2 },
    unavailable: { member: 1 },
    locked: { node: 1 },
    kindHidden: ['surface'],
    modelLocked: true,
  })
  // 覆盖写同一个 kind 的集合（不是累加）。
  gate.setHidden('member', [5])
  assert.deepEqual(gate.snapshot().hidden, { member: 1 })
  gate.setHidden('member', [])
  assert.deepEqual(gate.snapshot().hidden, {})
})

test('createSelectionGate / selectionFilterKey 是稳定的 JS 入口', () => {
  const gate = createSelectionGate()
  assert.equal(gate.isSelectable(member(1)), true)
  assert.equal(selectionFilterKey({ kind: 'member', id: 12 }), 'member\u000012')
})

test('isSelectionHidden：模型树/跨包选择请求的隐藏判定（与 store 同口径）', () => {
  // 构件看隐藏集合（该集合是显式隐藏 ∪ 整类显示模式隐藏的并集）。
  assert.equal(isSelectionHidden({ kind: 'member', id: 3 }, { hiddenMembers: [3] }), true)
  assert.equal(isSelectionHidden({ kind: 'member', id: 4 }, { hiddenMembers: [3] }), false)
  // 结点整类显示开关。
  assert.equal(isSelectionHidden({ kind: 'node', id: 1 }, { showNodes: false }), true)
  assert.equal(isSelectionHidden({ kind: 'node', id: 1 }, { showNodes: true }), false)
  assert.equal(
    isSelectionHidden({ kind: 'node', id: 7 }, { hiddenNodes: [7] }),
    true,
    '逐结点隐藏也按同一口径不可选',
  )
  assert.equal(isSelectionHidden({ kind: 'node', id: 8 }, { hiddenNodes: [7] }), false)
  assert.equal(
    isSelectionHidden({ kind: 'isolated-node', id: 0 }, { showNodes: false }),
    true,
  )
  // 连接/支座不在隐藏口径里。
  assert.equal(isSelectionHidden({ kind: 'link', id: 1 }, { showNodes: false }), false)
  assert.equal(
    isSelectionHidden({ kind: 'link', id: 5 }, { hiddenMembers: [5] }),
    true,
    '连接与构件共用逐对象隐藏集合',
  )
  assert.equal(isSelectionHidden({ kind: 'support', id: 1 }, { showNodes: false }), false)
  // 坏输入 fail-open（不隐藏），交给下游自身校验。
  assert.equal(isSelectionHidden(null), false)
  assert.equal(isSelectionHidden({ kind: 'member', id: Number.NaN }), false)
})
