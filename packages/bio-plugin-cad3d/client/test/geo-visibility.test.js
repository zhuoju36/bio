/**
 * 隐藏 / 隔离测试（P200）：补丁生成、只改对象级 visible、文案。
 *
 * 关键口径（与 index/服务端一致）：
 *  - 一条 `updateBatch` = 一条 undo，所以这里断言的是“一批补丁里有什么”；
 *  - 补丁只含真正会变化的对象，按文档顺序；
 *  - 图层 visible 永远不被写。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  buildVisibilityPatches,
  createVisibilityState,
  formatVisibilityDetail,
  formatVisibilityState,
  hiddenObjectCount,
  hiddenObjectIds,
  hidePatches,
  isObjectLevelHidden,
  isolatePatches,
  showAllPatches,
  showSelectedPatches,
} from '../geo-visibility.js'

const LAYERS = [
  { id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 },
  { id: 'ly-2', name: '隐藏层', visible: false, locked: false, order: 1 },
]

/** 对象 `style.visible` 用显式值；缺省 = 未对象级隐藏。 */
function makeDocument(objects) {
  return {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: LAYERS,
    currentLayerId: 'ly-1',
    counters: { point: 10, curve: 10, surface: 10, mesh: 0, layer: 2 },
    objects,
  }
}

function point(id, layerId = 'ly-1', style) {
  return {
    kind: 'point',
    id,
    layerId,
    point: [0, 0, 0],
    ...(style === undefined ? {} : { style }),
  }
}

const VISIBLE = makeDocument([point('pt-1'), point('pt-2'), point('pt-3', 'ly-2')])
const MIXED = makeDocument([
  point('pt-1'),
  point('pt-2', 'ly-1', { visible: false }),
  point('pt-3', 'ly-2'),
  point('pt-4', 'ly-1', { color: '#ff0000' }),
])

test('isObjectLevelHidden 只认对象级 style.visible=false（图层隐藏不算）', () => {
  assert.equal(isObjectLevelHidden({ style: { visible: false } }), true)
  assert.equal(isObjectLevelHidden({ style: { visible: true } }), false)
  assert.equal(isObjectLevelHidden({ style: {} }), false)
  assert.equal(isObjectLevelHidden({ layerId: 'ly-2' }), false)
  assert.equal(isObjectLevelHidden(null), false)
})

test('hidePatches：只对当前可见对象生成 visible:false，顺序=文档顺序', () => {
  const document = makeDocument([
    point('pt-1'),
    point('pt-2', 'ly-1', { visible: false }),
    point('pt-3', 'ly-2'),
  ])
  assert.deepEqual(hidePatches(document, ['pt-1', 'pt-2', 'pt-3', 'ghost']), [
    { id: 'pt-1', patch: { style: { visible: false } } },
    { id: 'pt-3', patch: { style: { visible: false } } },
  ])
  assert.deepEqual(hidePatches(document, []), [])
  assert.deepEqual(hidePatches(null, ['pt-1']), [])
})

test('showSelectedPatches：只恢复对象级隐藏对象；整批仍是一条 undo', () => {
  assert.deepEqual(showSelectedPatches(MIXED, ['pt-1', 'pt-2', 'pt-3']), [
    { id: 'pt-2', patch: { style: { visible: true } } },
  ])
  assert.deepEqual(showSelectedPatches(MIXED, ['pt-3']), [])
})

test('showAllPatches：恢复全部对象级隐藏对象，不含图层隐藏层对象', () => {
  assert.deepEqual(showAllPatches(MIXED), [
    { id: 'pt-2', patch: { style: { visible: true } } },
  ])
  assert.deepEqual(showAllPatches(VISIBLE), [], '没有隐藏对象时零补丁（零 undo）')
  // 补丁从不写图层 visible。
  for (const entry of showAllPatches(MIXED)) {
    assert.deepEqual(Object.keys(entry.patch.style), ['visible'])
  }
})

test('isolatePatches：非选中隐藏、选中恢复；已隐藏对象不重复补丁', () => {
  const patches = isolatePatches(MIXED, ['pt-2'])
  assert.deepEqual(patches, [
    { id: 'pt-1', patch: { style: { visible: false } } },
    { id: 'pt-2', patch: { style: { visible: true } } },
    { id: 'pt-3', patch: { style: { visible: false } } },
    { id: 'pt-4', patch: { style: { visible: false } } },
  ])
  // 隔离只改对象级可见：图层数组原样。
  assert.deepEqual(MIXED.layers.map((layer) => layer.visible), [true, false])
  assert.deepEqual(
    isolatePatches(MIXED, []),
    [
      { id: 'pt-1', patch: { style: { visible: false } } },
      { id: 'pt-3', patch: { style: { visible: false } } },
      { id: 'pt-4', patch: { style: { visible: false } } },
    ],
    '空选择 = 把没隐藏的都藏起来（与 showAll 的方向相反）',
  )
  assert.deepEqual(isolatePatches(VISIBLE, ['pt-1']), [
    { id: 'pt-2', patch: { style: { visible: false } } },
    { id: 'pt-3', patch: { style: { visible: false } } },
  ])
})

test('hiddenObjectIds/Count 与状态文案：全部可见 / 隐藏 N / 隔离', () => {
  assert.deepEqual(hiddenObjectIds(MIXED), ['pt-2'])
  assert.equal(hiddenObjectCount(MIXED), 1)
  assert.equal(hiddenObjectCount(VISIBLE), 0)
  assert.equal(formatVisibilityState(VISIBLE, null), '可见：全部')
  assert.equal(formatVisibilityState(MIXED, null), '隐藏：1 个')
  assert.equal(
    formatVisibilityState(MIXED, { active: true, count: 3 }),
    '隔离：3 个（隐藏 1）',
  )
  assert.equal(
    formatVisibilityState(MIXED, { active: false, count: 3 }),
    '隐藏：1 个',
    '隔离已退出就回到普通隐藏文案',
  )
  assert.match(formatVisibilityDetail(MIXED, { active: true, count: 3 }), /隐藏 1 个；已隔离 3 个/)
  assert.match(formatVisibilityDetail(VISIBLE, null), /隐藏 0 个；未隔离/)
})

test('buildVisibilityPatches 是 hide/show 的同一份实现（visible 参数决定方向）', () => {
  assert.deepEqual(
    buildVisibilityPatches(VISIBLE, ['pt-1'], false),
    [{ id: 'pt-1', patch: { style: { visible: false } } }],
  )
  assert.deepEqual(
    buildVisibilityPatches(VISIBLE, ['pt-1'], true),
    [],
    '已经可见的对象不再写 visible:true',
  )
})

test('createVisibilityState：整体替换、去重通知、文案方法', () => {
  const VISIBLE_DOC = makeDocument([point('pt-1'), point('pt-2')])
  const state = createVisibilityState()
  let events = 0
  const unsubscribe = state.subscribe(() => {
    events += 1
  })
  assert.deepEqual(state.get(), { isolate: null, lastHiddenIds: [] })
  state.set({ isolate: { active: true, count: 2 }, lastHiddenIds: ['pt-1', ''] })
  assert.deepEqual(state.get(), { isolate: { active: true, count: 2 }, lastHiddenIds: ['pt-1'] })
  assert.equal(events, 1)
  state.set({ isolate: { active: true, count: 2 }, lastHiddenIds: ['pt-1'] })
  assert.equal(events, 1, '同值不通知')
  state.setLastHiddenIds(['pt-2'])
  assert.deepEqual(state.get().lastHiddenIds, ['pt-2'])
  assert.equal(state.get().isolate.count, 2, 'setLastHiddenIds 不动隔离')
  state.setIsolate(null)
  assert.equal(state.get().isolate, null)
  state.set({ isolate: { active: false, count: 9 } })
  assert.equal(state.get().isolate, null, '非 active 的隔离值按未隔离处理')
  assert.equal(state.text(VISIBLE_DOC), '可见：全部')
  state.set({ isolate: { active: true, count: 1 }, lastHiddenIds: [] })
  assert.equal(state.text(VISIBLE_DOC), '隔离：1 个（隐藏 0）')
  state.reset()
  assert.deepEqual(state.get(), { isolate: null, lastHiddenIds: [] })
  unsubscribe()
  state.setIsolate({ active: true, count: 1 })
  assert.equal(events, 6, '退订后不再回调（上面 6 次真实变化各通知一次）')
})
