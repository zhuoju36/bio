import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CONVENTIONS,
  FORMAT_VERSION,
  NODE_SNAP_TOLERANCE,
  allocateEntityId,
  displayValue,
  isDerivedValueOverridden,
  nodeKey,
  recomputeDerivedValue,
} from './document.ts'
import type { DerivedValue } from './document.ts'

test('格式版本与约定版本是固定常量', () => {
  assert.equal(FORMAT_VERSION, 1)
  assert.equal(CONVENTIONS, 'bio/v1')
})

test('派生值展示：有 manual 时展示 manual', () => {
  const value: DerivedValue<number> = { auto: 100, manual: 120 }
  assert.equal(displayValue(value), 120)
})

test('派生值展示：没有 manual 时展示 auto', () => {
  const value: DerivedValue<number> = { auto: 100 }
  assert.equal(displayValue(value), 100)
})

test('派生值展示：manual 为 0 是合法覆盖，不能用真值判断丢掉它', () => {
  const value: DerivedValue<number> = { auto: 100, manual: 0 }
  assert.equal(isDerivedValueOverridden(value), true)
  assert.equal(displayValue(value), 0)
})

test('人工覆盖标记：只有 manual 才算覆盖', () => {
  assert.equal(isDerivedValueOverridden({ auto: 1 }), false)
  assert.equal(isDerivedValueOverridden({ auto: 1, manual: 1 }), true)
})

test('manual 为 null 视为未覆盖（与省略同义）', () => {
  const value: DerivedValue<number> = { auto: 1, manual: null }

  assert.equal(displayValue(value), 1)
  assert.equal(isDerivedValueOverridden(value), false, 'null 不能标记为已覆盖')
  // 重算也不把 null 变成“已覆盖”。
  const recomputed = recomputeDerivedValue(value, 2)
  assert.equal(displayValue(recomputed), 2)
  assert.equal(isDerivedValueOverridden(recomputed), false)
})

test('重算只更新 auto，manual 与 overriddenBy 原样保留', () => {
  const before: DerivedValue<number> = { auto: 4, manual: 6, overriddenBy: '张工 2026-11-20' }
  const after = recomputeDerivedValue(before, 5)

  assert.equal(after.auto, 5)
  assert.equal(after.manual, 6, '重算不得清除人工值')
  assert.equal(after.overriddenBy, '张工 2026-11-20')
  assert.equal(displayValue(after), 6, '展示仍以人工值为准')
})

test('连续重算后人工值仍在：自动值变化只更新 auto', () => {
  const first = recomputeDerivedValue<number>({ auto: 4, manual: 6 }, 5)
  const second = recomputeDerivedValue(first, 9)

  assert.equal(second.auto, 9)
  assert.equal(second.manual, 6)
})

test('重算返回新对象，不修改原派生值（文档层不可变）', () => {
  const before: DerivedValue<string> = { auto: 'Φ20', manual: 'Φ25', overriddenBy: '李工' }
  const after = recomputeDerivedValue(before, 'Φ22')

  assert.notEqual(after, before)
  assert.equal(before.auto, 'Φ20')
  assert.equal(after.auto, 'Φ22')
})

test('分配 id：发出 nextId 并推进计数器，不修改原文档', () => {
  const doc = { nextId: 3 }
  const allocation = allocateEntityId(doc)

  assert.deepEqual(allocation, { id: 3, nextId: 4 })
  assert.equal(doc.nextId, 3, '分配是纯函数，写回由调用方完成')
})

test('分配 id：删除最高编号后不回退，已删除的编号不会再发出', () => {
  // 假设实体 2 已被删除，但计数器顶在 3；下一次分配必须是 3，而不是 2。
  const afterDeletion = allocateEntityId({ nextId: 3 })

  assert.equal(afterDeletion.id, 3)
  assert.notEqual(afterDeletion.id, 2)
  // 连续分配继续单调递增。
  assert.deepEqual(allocateEntityId({ nextId: afterDeletion.nextId }), { id: 4, nextId: 5 })
})

test('分配 id：文档计数器非法时显式失败，不发出可能重号的 id', () => {
  assert.throws(() => allocateEntityId({ nextId: 0 }), /计数器非法/)
  assert.throws(() => allocateEntityId({ nextId: 1.5 }), /计数器非法/)
})

test('nodeKey 逐轴量化，与派生规则同形', () => {
  assert.equal(nodeKey([0, 0, 0]), '0,0,0')
  assert.equal(nodeKey([0.0000004, 0, 0]), '0,0,0')
  assert.equal(nodeKey([0.0000006, 0, 0]), '1,0,0')
})

test('nodeKey 在欧氏距离很近但跨量化边界时给出不同键（这正是不能用欧氏距离的原因）', () => {
  const a: readonly [number, number, number] = [0.0000004, 0, 0]
  const b: readonly [number, number, number] = [0.0000006, 0, 0]

  assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < NODE_SNAP_TOLERANCE)
  assert.notEqual(nodeKey(a), nodeKey(b))
})

test('nodeKey 拒绝非正容差', () => {
  assert.throws(() => nodeKey([0, 0, 0], 0), /容差必须是正数/)
  assert.throws(() => nodeKey([0, 0, 0], Number.NaN), /容差必须是正数/)
})
