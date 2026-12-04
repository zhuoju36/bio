/**
 * 荷载显示**按样式**展开的单元测试（需求 5）。
 *
 * 钉住用户裁决的语义：
 *  1. 荷载显示不再展开工况/组合：一条样式就是它自己的 `loads[]`，系数恒 1；
 *  2. 没有选择（`null`）→ 第一条样式；`'all'` → 全部样式；
 *  3. 工作台事件 `bio:struct-load-display-pattern` 的 `patternId: null`
 *     = 全部样式（不是关闭）；坏事件值忽略，不把"格式坏了"当成"清空"；
 *  4. 畸形文档不抛异常，给出可显示的 error / code。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  LOAD_DISPLAY_PATTERN_EVENT,
  LOAD_PATTERN_ALL,
  expandPatternLoads,
  loadPatternChoices,
  loadPatternSelectionFromEvent,
  loadPatternsOf,
  normalizeLoadPatternSelection,
  resolveLoadPatternSelection,
} from './load-patterns.js'

function fixtureDocument() {
  return {
    patterns: [
      {
        id: 10,
        name: '恒载样式',
        kind: 'dead',
        selfWeightMultiplier: 1,
        loads: [
          { kind: 'nodal', joint: 1, components: { fz: -1000 } },
          { kind: 'line', member: 1, direction: 'gravity', q: 500 },
        ],
      },
      {
        id: 11,
        name: '风载样式',
        kind: 'wind',
        loads: [{ kind: 'surface', member: 2, direction: 'global-X', q: 800 }],
      },
    ],
    // 结果层的工况/组合仍在文档里，但荷载显示**不应**读它们。
    loadCases: [{ name: '恒载', loads: [{ pattern: '恒载样式', factor: 2 }] }],
    loadCombinations: [{ name: '基本组合', factors: { 恒载: 1.5 } }],
  }
}

test('事件名是逐字契约（与工作台一致）', () => {
  assert.equal(LOAD_DISPLAY_PATTERN_EVENT, 'bio:struct-load-display-pattern')
  assert.equal(LOAD_PATTERN_ALL, 'all')
})

test('expandPatternLoads：只展开选中的样式，系数恒 1（不乘工况/组合系数）', () => {
  const document = fixtureDocument()
  const expanded = expandPatternLoads(document, 10)
  assert.equal(expanded.error, null)
  assert.equal(expanded.code, null)
  assert.equal(expanded.kind, 'pattern')
  assert.equal(expanded.patternId, 10)
  assert.equal(expanded.patternName, '恒载样式')
  assert.equal(expanded.entries.length, 2)
  for (const entry of expanded.entries) {
    assert.equal(entry.factor, 1, '样式不是工况，没有引用系数')
    assert.equal(entry.patternId, 10)
    assert.equal(entry.patternName, '恒载样式')
  }
  assert.equal(expanded.entries[0].load.kind, 'nodal')
  assert.equal(expanded.entries[1].load.kind, 'line')
  // 文档里的工况系数 2 和组合系数 1.5 都不能乘进来。
  assert.equal(expanded.selfWeightMultiplier, 1, '只取选中样式自己的自重系数')
})

test('expandPatternLoads：null → 第一条样式；all → 全部样式', () => {
  const document = fixtureDocument()
  const fallback = expandPatternLoads(document, null)
  assert.equal(fallback.patternId, 10, '没收到事件时默认第一个样式')
  assert.equal(fallback.entries.length, 2)

  const all = expandPatternLoads(document, LOAD_PATTERN_ALL)
  assert.equal(all.kind, 'all')
  assert.equal(all.patternId, LOAD_PATTERN_ALL)
  assert.equal(all.entries.length, 3)
  assert.deepEqual(
    all.entries.map((entry) => entry.patternId),
    [10, 10, 11],
  )
  assert.equal(all.selfWeightMultiplier, 1)
})

test('expandPatternLoads：选中的样式被删除时给可操作错误，不静默改成第一条', () => {
  const expanded = expandPatternLoads(fixtureDocument(), 999)
  assert.equal(expanded.code, 'missing-pattern')
  assert.match(expanded.error, /#999/)
  assert.match(expanded.error, /恒载样式/)
  assert.equal(expanded.entries.length, 0)
})

test('expandPatternLoads：没有文档 / 没有样式都给中性提示，不抛异常', () => {
  assert.match(expandPatternLoads(null, 10).error, /尚未读取/)
  assert.equal(expandPatternLoads(undefined, null).code, 'document-missing')

  const empty = expandPatternLoads({ patterns: [] }, null)
  assert.equal(empty.code, 'no-pattern')
  assert.match(empty.error, /没有荷载样式/)

  // 畸形输入：样式不是数组 / 坏条目跳过，不抛。
  assert.equal(expandPatternLoads({ patterns: {} }, null).code, 'no-pattern')
  assert.doesNotThrow(() => expandPatternLoads({ patterns: [null, { id: 0 }, { id: 'x' }] }, null))
})

test('loadPatternsOf：按文档顺序、id 去重、坏条目跳过', () => {
  const patterns = loadPatternsOf({
    patterns: [
      { id: 10, name: 'A', kind: 'dead', loads: [{ kind: 'nodal', joint: 1 }, null] },
      { id: 10, name: '重复' },
      null,
      { id: 0, name: '坏 id' },
      { id: 11, name: '', selfWeightMultiplier: -1, loads: 'bad' },
    ],
  })
  assert.equal(patterns.length, 2)
  assert.equal(patterns[0].id, 10)
  assert.equal(patterns[0].loads.length, 1, '坏荷载行被过滤')
  assert.equal(patterns[1].id, 11)
  assert.deepEqual(patterns[1].loads, [])
  assert.equal(patterns[1].selfWeightMultiplier, 0, '负数/坏系数按 0')
  assert.deepEqual(loadPatternsOf(null), [])
})

test('事件 → 选择值：null = 全部样式；数字/字符串数字接受；坏值忽略', () => {
  assert.equal(loadPatternSelectionFromEvent({ patternId: 11 }), 11)
  assert.equal(loadPatternSelectionFromEvent({ patternId: '11' }), 11)
  assert.equal(loadPatternSelectionFromEvent({ patternId: null }), LOAD_PATTERN_ALL, 'null = 全部样式')
  for (const bad of [
    null,
    undefined,
    {},
    { patternId: 0 },
    { patternId: -1 },
    { patternId: 1.5 },
    { patternId: '' },
    { patternId: 'x' },
    { visible: true },
  ]) {
    assert.equal(loadPatternSelectionFromEvent(bad), undefined, JSON.stringify(bad))
  }
})

test('normalizeLoadPatternSelection / resolveLoadPatternSelection：白名单与回落', () => {
  assert.equal(normalizeLoadPatternSelection(11), 11)
  assert.equal(normalizeLoadPatternSelection('11'), 11)
  assert.equal(normalizeLoadPatternSelection(LOAD_PATTERN_ALL), LOAD_PATTERN_ALL)
  for (const bad of [0, -1, 1.5, 'x', {}, null]) {
    assert.equal(normalizeLoadPatternSelection(bad), null)
  }

  const document = fixtureDocument()
  assert.equal(resolveLoadPatternSelection(document, null), 10)
  assert.equal(resolveLoadPatternSelection(document, 11), 11)
  assert.equal(resolveLoadPatternSelection(document, 999), 10, '失效 id 回落第一条')
  assert.equal(resolveLoadPatternSelection(document, LOAD_PATTERN_ALL), LOAD_PATTERN_ALL)
  assert.equal(resolveLoadPatternSelection({ patterns: [] }, 11), null)
})

test('loadPatternChoices：只列样式，不列工况/组合；无名样式写 #id', () => {
  assert.deepEqual(loadPatternChoices(fixtureDocument()), [
    { value: '10', label: '恒载样式' },
    { value: '11', label: '风载样式' },
  ])
  assert.deepEqual(loadPatternChoices({ patterns: [{ id: 7, name: '  ' }] }), [
    { value: '7', label: '#7' },
  ])
  assert.deepEqual(loadPatternChoices({ loadCases: [{ name: '恒载' }] }), [])
})
