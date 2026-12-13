/**
 * 上下文读取（`readContext` / `countSelection`）的选择语义测试。
 *
 * 这一层只做只读归一化，钉住三件事：
 *
 *  - `bio.selection.v1` 快照：`count` 是权威计数（`ids` 可能被截断），
 *    `selectionSummary` 来自 `summarizeSelection`，`selectedLabels` ≤5；
 *  - 旧对象（`{kind:'member',id}` / 数组）：行为与改造前一致，只有数量；
 *  - 没有选择：数量 0，摘要/标签字段**整个缺省**（面板与提示词据此不显示，
 *    不把"没数据"画成"选中 0 个"）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { countSelection, readContext } from '../context.js'

/** 合法快照夹具：2D 选中 2 个图元，带生产者摘要。 */
function snapshot2d(overrides = {}) {
  return {
    domain: '2d',
    revision: 3,
    count: 2,
    ids: ['rect-3', 'line-5'],
    items: [
      { id: 'rect-3', kind: 'rect', label: '矩形#3' },
      { id: 'line-5', kind: 'line', label: '直线#5' },
    ],
    faces: [],
    summary: '已选中 2 个图元：矩形#3、直线#5',
    ...overrides,
  }
}

test('readContext：快照输入 → selectedCount 用 count，summary / labels 原样带出', () => {
  const context = readContext(null, { selection: snapshot2d() })
  assert.equal(context.selectedCount, 2)
  assert.equal(context.selectionSummary, '已选中 2 个图元：矩形#3、直线#5')
  assert.deepEqual(context.selectedLabels, ['矩形#3', '直线#5'])
})

test('readContext：快照没有 summary 时用 items[].label 生成摘要', () => {
  const context = readContext(null, {
    selection: snapshot2d({ summary: '' }),
  })
  assert.equal(context.selectedCount, 2)
  assert.equal(context.selectionSummary, '已选中 2 个：矩形#3、直线#5')
  assert.deepEqual(context.selectedLabels, ['矩形#3', '直线#5'])
})

test('readContext：count 与 ids 矛盾时 selectedCount 以 count 为准', () => {
  const context = readContext(null, {
    selection: snapshot2d({ count: 2, ids: ['rect-3', 'line-5', 'arc-9'] }),
  })
  assert.equal(context.selectedCount, 2, 'ids 可能被截断，不能反推数量')
  assert.equal(context.selectionSummary, '已选中 2 个图元：矩形#3、直线#5')
})

test('readContext：旧对象输入 → 只有数量，不产生摘要/标签', () => {
  const single = readContext(null, { selection: { kind: 'member', id: 2 } })
  assert.equal(single.selectedCount, 1)
  assert.equal('selectionSummary' in single, false)
  assert.equal('selectedLabels' in single, false)

  const multi = readContext(null, { selection: [2, 3] })
  assert.equal(multi.selectedCount, 2)
  assert.equal('selectionSummary' in multi, false)
})

test('readContext：无选择 → selectedCount 0，摘要/标签缺省（不编造）', () => {
  const context = readContext(null, {})
  assert.equal(context.selectedCount, 0)
  assert.equal('selectionSummary' in context, false)
  assert.equal('selectedLabels' in context, false)

  // 空快照（契约里"没有选择"不是 null，而是 count:0 + 固定 summary）也不能
  // 把"未选中任何对象"塞进动态上下文的数量行。
  const empty = readContext(null, {
    selection: snapshot2d({ count: 0, ids: [], items: [], summary: '未选中任何对象' }),
  })
  assert.equal(empty.selectedCount, 0)
  assert.equal('selectionSummary' in empty, false)
})

test('readContext：options.selection 缺省时读源上的 selection（getter 也接）', () => {
  const context = readContext({
    selection: () => snapshot2d(),
  })
  assert.equal(context.selectedCount, 2)
  assert.equal(context.selectionSummary, '已选中 2 个图元：矩形#3、直线#5')
})

test('readContext：selectedLabels 最多 5 个，且只认非空字符串 label', () => {
  const context = readContext(null, {
    selection: {
      count: 7,
      items: [
        { id: 1, label: 'A' },
        { id: 2, label: 'B' },
        { id: 3, label: 'C' },
        { id: 4, label: 'D' },
        { id: 5, label: 'E' },
        { id: 6, label: 'F' },
        { id: 7, label: '   ' },
        { id: 8 },
        'not-an-item',
      ],
      summary: '',
    },
  })
  assert.deepEqual(context.selectedLabels, ['A', 'B', 'C', 'D', 'E'])
  assert.match(context.selectionSummary, /已选中 7 个：A、B、C、D、E 等/)
})

test('countSelection：快照 count 优先，非法 count 退回旧逻辑', () => {
  assert.equal(countSelection({ count: 2, ids: ['a'] }), 2)
  assert.equal(countSelection({ count: 0 }), 0)
  // 非法 count（NaN / 负数 / 字符串 / Infinity）不能当权威计数。
  assert.equal(countSelection({ count: Number.NaN, ids: ['a', 'b'] }), 2)
  assert.equal(countSelection({ count: -1, ids: ['a'] }), 1)
  assert.equal(countSelection({ count: '2', ids: ['a', 'b'] }), 2)
  assert.equal(countSelection({ count: Number.POSITIVE_INFINITY, ids: ['a'] }), 1)
})

test('countSelection：旧形状保持原语义（member 计数，非 member 实体不算）', () => {
  assert.equal(countSelection(null), 0)
  assert.equal(countSelection(undefined), 0)
  assert.equal(countSelection(3), 0)
  assert.equal(countSelection({ kind: 'member', id: 2 }), 1)
  assert.equal(countSelection({ kind: 'material', id: 2 }), 0)
  assert.equal(countSelection({ members: [{}, {}, {}] }), 3)
  assert.equal(countSelection({ ids: ['a', 'b'] }), 2)
  assert.equal(countSelection([2, 'a', { kind: 'member', id: 1 }, { kind: 'material', id: 2 }]), 3)
})
