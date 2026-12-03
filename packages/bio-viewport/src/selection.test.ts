/**
 * 选择集内核的单元测试（node --test，无 DOM、无 three）。
 *
 * 钉住 Phase 2 迁移的**选择语义**（与 P295/P312 的真机行为同源）：
 *  - 替换 / Shift 追加 / Ctrl 翻转；
 *  - 顺序 = 加入顺序，主选中 = 最后加入的构件（构件优先于结点）；
 *  - 隐藏/不可用的候选被丢弃并计数（`filtered`）；
 *  - 集合没变不广播、`revision` 不涨；
 *  - `clear` / `selectAll` 与领域层 `store.selectMany` 同一套 id 口径。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { SelectionChange } from './contracts.ts'
import {
  SelectionStore,
  isSelectionItem,
  mergeSelectionIds,
  normalizeSelectionIds,
  normalizeSelectionItems,
  normalizeSelectionMode,
  normalizeSelectionSource,
  sameIdList,
  selectionItemKey,
} from './selection.ts'

const member = (id: number): { kind: string; id: number } => ({ kind: 'member', id })
const node = (id: number): { kind: string; id: number } => ({ kind: 'node', id })

test('normalizeSelectionMode / Source：合法值归一，未知值 null', () => {
  assert.equal(normalizeSelectionMode(' ADD '), 'add')
  assert.equal(normalizeSelectionMode('toggle'), 'toggle')
  assert.equal(normalizeSelectionMode('replace'), 'replace')
  assert.equal(normalizeSelectionMode('pan'), null)
  assert.equal(normalizeSelectionMode(undefined), null)
  assert.equal(normalizeSelectionSource('box'), 'box')
  assert.equal(normalizeSelectionSource('keyboard'), 'keyboard')
  assert.equal(normalizeSelectionSource('telepathy'), null)
})

test('normalizeSelectionIds：只留正整数、去重、保序', () => {
  assert.deepEqual(normalizeSelectionIds([3, 1, 3, 2]), [3, 1, 2])
  assert.deepEqual(normalizeSelectionIds([0, -1, 1.5, Number.NaN, '7', 5]), [7, 5])
  assert.deepEqual(normalizeSelectionIds(null), [])
  assert.deepEqual(normalizeSelectionIds(42), [], '非可迭代输入得到空集合')
})

test('mergeSelectionIds：add 追加、toggle 翻转、未知模式按 replace', () => {
  assert.deepEqual(mergeSelectionIds([1, 2], [2, 3], 'add'), [1, 2, 3])
  assert.deepEqual(mergeSelectionIds([1, 2], [2, 3], 'toggle'), [1, 3])
  assert.deepEqual(mergeSelectionIds([1, 2], [3], 'toggle'), [1, 2, 3])
  assert.deepEqual(mergeSelectionIds([1, 2], [9], 'replace'), [9])
  assert.deepEqual(mergeSelectionIds([1, 2], [9], 'bogus'), [9])
  const base = [1, 2]
  mergeSelectionIds(base, [3], 'add')
  assert.deepEqual(base, [1, 2], 'mergeSelectionIds 不修改入参')
  assert.equal(sameIdList([1, 2], [1, 2]), true)
  assert.equal(sameIdList([1, 2], [2, 1]), false)
})

test('normalizeSelectionItems：畸形丢弃、按 kind+id 去重、保留 subId', () => {
  const items = normalizeSelectionItems([
    { kind: 'member', id: 1 },
    { kind: 'member', id: 1 },
    { kind: 'node', id: 1 },
    { kind: '', id: 2 },
    { kind: 'member', id: 'x' },
    { kind: 'face', id: 3, subId: 'f1' },
    null,
  ])
  // 字符串 id 合法（CAD 子对象/几何对象用字符串 id），只丢弃畸形项。
  assert.deepEqual(items, [
    { kind: 'member', id: 1 },
    { kind: 'node', id: 1 },
    { kind: 'member', id: 'x' },
    { kind: 'face', id: 3, subId: 'f1' },
  ])
  assert.equal(selectionItemKey({ kind: 'node', id: 1 }), 'node\u00001')
  assert.equal(isSelectionItem({ kind: 'member', id: 1 }), true)
  assert.equal(isSelectionItem({ kind: 'member' }), false)
})

test('SelectionStore：replace / add / toggle 与 store 的 id 合并语义一致', () => {
  const store = new SelectionStore()
  store.replace([member(1), member(2)])
  assert.deepEqual(store.items, [member(1), member(2)])

  store.apply([member(2), member(3)], { mode: 'add', source: 'box' })
  assert.deepEqual(store.items, [member(1), member(2), member(3)])

  store.apply([member(1)], { mode: 'toggle', source: 'pointer' })
  assert.deepEqual(store.items, [member(2), member(3)], 'toggle 移除已存在项并保持顺序')

  store.apply([member(9)], { mode: 'toggle', source: 'pointer' })
  assert.deepEqual(store.items, [member(2), member(3), member(9)], 'toggle 追加新项到末尾')

  // 同一批 id 走 `mergeSelectionIds` 的结果必须逐项一致（领域 store 仍用
  // 这个纯函数；两条路径不能漂移）。
  const merged = mergeSelectionIds(mergeSelectionIds([1, 2, 3], [1], 'toggle'), [9], 'toggle')
  assert.deepEqual(
    store.items.map((item) => item.id),
    merged,
    '同源语义',
  )
})

test('SelectionStore：主选中按 kind 优先级取最后加入', () => {
  const store = new SelectionStore({ primaryKindOrder: ['member', 'node'] })
  store.replace([node(1), member(5), node(2), member(6)])
  assert.deepEqual(store.primary, member(6), '构件优先，取最后加入的构件')
  store.replace([node(1), node(2)])
  assert.deepEqual(store.primary, node(2), '没有构件时取最后加入的结点')
  store.replace([])
  assert.equal(store.primary, null, '空集合没有主选中')
})

test('SelectionStore：集合没变不广播、revision 不涨；变化才 +1', () => {
  const store = new SelectionStore()
  const changes: SelectionChange[] = []
  const off = store.subscribe((change) => changes.push(change))

  const first = store.replace([member(1)], { source: 'pointer' })
  assert.equal(first.revision, 1)
  assert.equal(changes.length, 1)
  assert.deepEqual(first.added, [member(1)])

  const again = store.replace([member(1)], { source: 'pointer' })
  assert.equal(again.revision, 1, '集合没变 revision 不动')
  assert.equal(changes.length, 1, '集合没变不广播')
  assert.deepEqual(again.added, [])
  assert.deepEqual(again.removed, [])
  assert.equal(
    store.lastChange?.source,
    'pointer',
    '空操作不覆盖最近一次真实变化的来源（诊断靠它区分点选/镜像同步）',
  )

  store.replace([member(1), member(2)], { source: 'pointer' })
  assert.equal(store.revision, 2)
  store.replace([member(2)], { source: 'pointer' })
  assert.equal(store.revision, 3)
  assert.deepEqual(store.lastChange?.removed, [member(1)])
  assert.equal(changes.length, 3, '每次真实变化各广播一次')
  off()
  store.clear()
  assert.equal(changes.length, 3, '退订后不再收到事件')
})

test('SelectionStore：隐藏/不可用过滤 + filtered 计数', () => {
  const hidden = new Set([2])
  const store = new SelectionStore({
    isSelectable: (item) => item.kind !== 'member' || !hidden.has(Number(item.id)),
  })
  const change = store.apply([member(1), member(2), node(2)], { mode: 'replace', source: 'box' })
  assert.deepEqual(change.selected, [member(1), node(2)], '隐藏构件被丢弃；结点同 id 不受影响')
  assert.equal(change.filtered, 1, '被丢弃的候选计数')
  assert.equal(store.filtered, 1)

  // 清空过滤后同一批候选全部可选。
  store.setFilter(null)
  const second = store.apply([member(1), member(2), node(2)], { mode: 'replace', source: 'box' })
  assert.deepEqual(second.selected, [member(1), member(2), node(2)])
  assert.equal(second.filtered, 0)
})

test('SelectionStore：全选 / 清空 / 坏输入', () => {
  const store = new SelectionStore()
  store.selectAll([member(1), member(2), member(3)], { source: 'command' })
  assert.equal(store.items.length, 3)
  assert.equal(store.lastChange?.source, 'command')
  store.clear('keyboard')
  assert.deepEqual(store.items, [])
  assert.equal(store.lastChange?.source, 'keyboard')

  // 坏输入：得到空集合，而不是把 undefined 混进去。
  store.apply(null, { mode: 'replace' })
  assert.deepEqual(store.items, [])
  store.apply('nope', { mode: 'add' })
  assert.deepEqual(store.items, [])
  // 未知 mode 按 replace，未知 source 按 api。
  store.replace([member(5)])
  const change = store.apply([member(6)], { mode: 'wat', source: 'wat' })
  assert.deepEqual(change.selected, [member(6)])
  assert.equal(change.mode, 'replace')
  assert.equal(change.source, 'api')
})

test('SelectionStore：onChange 便捷回调与 subscribe 等价；监听抛错不影响其它监听', () => {
  const seen: number[] = []
  const store = new SelectionStore({
    onChange: (change) => {
      seen.push(change.revision)
    },
  })
  store.subscribe(() => {
    throw new Error('boom')
  })
  const other: number[] = []
  store.subscribe((change) => other.push(change.revision))
  store.replace([member(1)])
  assert.deepEqual(seen, [1])
  assert.deepEqual(other, [1], '一个监听抛错不打断其它监听')
})

const members = (from: number, count: number): { kind: string; id: number }[] =>
  Array.from({ length: count }, (_, index) => member(from + index))

test('SelectionStore：2000→2000 部分重叠时 added / removed 各自保持顺序', () => {
  const store = new SelectionStore({ primaryKindOrder: ['member', 'node'] })
  const before = members(1, 2000)
  const after = members(1001, 2000)
  store.replace(before)
  const change = store.replace(after, { source: 'box' })

  assert.equal(change.revision, 2)
  assert.deepEqual(change.selected, after, 'selected 是合并后的数组，顺序不变')
  assert.deepEqual(change.added, members(2001, 1000), 'added 保持 merged 顺序')
  assert.deepEqual(change.removed, members(1, 1000), 'removed 保持 previous 顺序')
  assert.deepEqual(store.items, after)
})

test('SelectionStore：2000 项同序替换返回 unchanged，revision 不自增', () => {
  const store = new SelectionStore({ primaryKindOrder: ['member', 'node'] })
  const before = members(1, 2000)
  store.replace(before, { source: 'pointer' })
  // 新对象、同样的 kind+id 序列：按 key 判等，集合没变。
  const same = before.map((item) => ({ ...item }))
  const change = store.replace(same, { source: 'box' })

  assert.equal(change.revision, 1, '集合没变 revision 不动')
  assert.equal(store.revision, 1)
  assert.deepEqual(change.added, [])
  assert.deepEqual(change.removed, [])
  assert.equal(change.selected, store.items, 'unchanged 返回当前快照')
  assert.equal(store.lastChange?.source, 'pointer', '空操作不覆盖最近一次真实变化')
})

test('SelectionStore：重复 id 去重、全清空、再从空集合追加的边界', () => {
  const store = new SelectionStore()
  store.replace([member(1), member(1), node(1), member(2)])
  assert.deepEqual(store.items, [member(1), node(1), member(2)], '同 key 去重、kind 区分命名空间')

  store.clear()
  assert.deepEqual(store.items, [])
  assert.equal(store.primary, null)

  const change = store.apply([member(1), member(1)], { mode: 'add' })
  assert.deepEqual(change.added, [member(1)], '从空集合 add：added 按 merged 顺序')
  assert.deepEqual(change.removed, [])
})

test('SelectionStore：差集按 key 集合一次遍历（确定性复杂度守卫）', () => {
  // 这条测试不测时间：用自定义 keyOf 计数，把「差集是否退化成 O(P×M)」变成
  // 确定性的调用次数断言。旧实现 removed 用 `merged.some(...)`，2000→2000
  // 部分重叠会调用 keyOf 数百万次；线性实现约 2×(P+M)。
  let calls = 0
  const store = new SelectionStore({
    keyOf: (item) => {
      calls += 1
      return selectionItemKey(item)
    },
    primaryKindOrder: ['member', 'node'],
  })

  store.replace(members(1, 2000))
  store.replace(members(1001, 2000), { source: 'box' })
  // 两次 replace 合计约 (0+2000)+(2000+2000)=6000 次；留足余量后仍远小于
  // 旧实现的百万级，同时不会因为一次重排就误报。
  assert.ok(calls < 20000, `keyOf 调用 ${calls} 次，超出 O(P+M) 线性量级`)
})

test('SelectionStore.state 是不可变快照', () => {
  const store = new SelectionStore()
  store.replace([member(1)])
  const snapshot = store.state()
  store.replace([member(2)])
  assert.deepEqual(snapshot.items, [member(1)], '旧快照不被后续变化改写')
  assert.deepEqual(store.items, [member(2)])
})
