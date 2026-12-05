/**
 * 左栏项目浏览器纯逻辑测试：搜索/筛选、图层分组、注释测量、组行、历史缓存。
 *
 * 不碰 DOM/网络；DOM 交互由 p227 真机验收覆盖。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ANNOTATION_KINDS,
  HISTORY_LIMIT,
  createUndoHistoryCache,
  filterBrowserObjects,
  groupBrowserObjectsByLayer,
  groupRows,
  historyListRows,
  layerObjectIds,
  objectKindLabelOf,
  objectLabelOf,
  annotationRow,
  annotationRows,
} from '../geo-browser-model.js'

const LAYER = { id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }

function makeDocument(objects, layers = [LAYER], currentLayerId = LAYER.id) {
  return {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers,
    currentLayerId,
    counters: { point: 20, curve: 20, surface: 20, mesh: 20, annotation: 20, layer: layers.length },
    objects,
  }
}

function point(id, position, style, layerId = 'ly-1') {
  return { kind: 'point', id, layerId, point: position, ...(style === undefined ? {} : { style }) }
}

function fixture() {
  return makeDocument([
    point('pt-1', [0, 0, 0], { name: '起点' }),
    point('pt-2', [3, 4, 0], { visible: false }),
    point('pt-3', [0, 1, 0], { locked: true }),
    { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', end: 'pt-2' },
    {
      kind: 'planar-surface',
      id: 'sf-1',
      layerId: 'ly-1',
      origin: 'pt-1',
      u: 'pt-2',
      v: 'pt-3',
    },
    {
      kind: 'mesh',
      id: 'ms-1',
      layerId: 'ly-1',
      positions: [],
      indices: [],
      vertexCount: 0,
      triangleCount: 0,
      bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    },
    {
      kind: 'linear-dimension',
      id: 'an-1',
      layerId: 'ly-1',
      start: 'pt-1',
      end: 'pt-2',
      offset: [0, 0, 1],
      precision: 3,
    },
    { kind: 'text', id: 'an-2', layerId: 'ly-1', position: 'pt-1', text: '标高说明', height: 0.2 },
    { kind: 'level', id: 'an-3', layerId: 'ly-1', point: 'pt-2', precision: 2 },
  ])
}

test('对象名称/标签/类型中文名', () => {
  const [named, unnamed] = [fixture().objects[0], fixture().objects[2]]
  assert.equal(objectLabelOf(named), '起点')
  assert.equal(objectLabelOf(unnamed), 'pt-3')
  assert.equal(objectKindLabelOf('nurbs-curve'), 'NURBS 曲线')
  assert.equal(objectKindLabelOf('linear-dimension'), '线性尺寸')
  assert.equal(objectKindLabelOf('unknown-kind'), 'unknown-kind')
})

test('搜索：id / 名称 / 类型（中文与 kind）都能命中', () => {
  const document = fixture()
  const byId = filterBrowserObjects(document, { search: 'pt-2' }).map((object) => object.id)
  assert.deepEqual(byId, ['pt-2'])
  const byName = filterBrowserObjects(document, { search: '起点' }).map((object) => object.id)
  assert.deepEqual(byName, ['pt-1'])
  const byKind = filterBrowserObjects(document, { search: 'linear-dimension' }).map((object) => object.id)
  assert.deepEqual(byKind, ['an-1'])
  const byChinese = filterBrowserObjects(document, { search: '线性尺寸' }).map((object) => object.id)
  assert.deepEqual(byChinese, ['an-1'])
  assert.equal(filterBrowserObjects(document, { search: '不存在的对象' }).length, 0)
})

test('可见性/锁定筛选用 ByLayer 有效值', () => {
  const document = fixture()
  const hidden = filterBrowserObjects(document, { visibility: 'hidden' }).map((object) => object.id)
  assert.deepEqual(hidden, ['pt-2'])
  const visible = filterBrowserObjects(document, { visibility: 'visible' }).map((object) => object.id)
  assert.equal(visible.includes('pt-2'), false)
  const locked = filterBrowserObjects(document, { locked: 'locked' }).map((object) => object.id)
  assert.deepEqual(locked, ['pt-3'])
  const unlocked = filterBrowserObjects(document, { locked: 'unlocked' }).map((object) => object.id)
  assert.equal(unlocked.includes('pt-3'), false)

  // 图层隐藏/锁定也算 ByLayer 有效值：列表与视口拾取同口径。
  const hiddenLayerDoc = makeDocument(document.objects, [{ ...LAYER, visible: false }])
  const hiddenLayerRows = filterBrowserObjects(hiddenLayerDoc, { visibility: 'hidden' })
  assert.equal(hiddenLayerRows.length, document.objects.length)
  const lockedLayerDoc = makeDocument(document.objects, [{ ...LAYER, locked: true }])
  assert.equal(filterBrowserObjects(lockedLayerDoc, { locked: 'locked' }).length, document.objects.length)
})

test('按图层分组：按 order 排序、只保留有对象的层、未分配兜底', () => {
  const layers = [
    { id: 'ly-2', name: '第二层', visible: true, locked: false, order: 2 },
    { id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 1 },
    { id: 'ly-3', name: '空层', visible: true, locked: false, order: 3 },
  ]
  const document = makeDocument(
    [
      point('pt-1', [0, 0, 0], undefined, 'ly-2'),
      point('pt-2', [1, 0, 0], undefined, 'ly-1'),
      point('pt-3', [2, 0, 0], undefined, 'ly-9'),
    ],
    layers,
    'ly-1',
  )
  const groups = groupBrowserObjectsByLayer(document, document.objects)
  assert.deepEqual(groups.map((group) => group.name), ['默认图层', '第二层', '未分配图层'])
  assert.deepEqual(groups[0].objects.map((object) => object.id), ['pt-2'])
  assert.equal(groups[0].current, true)
  assert.deepEqual(layerObjectIds(document, 'ly-2'), ['pt-1'])
  assert.deepEqual(layerObjectIds(document, 'ly-3'), [])
})

test('注释行：尺寸测量、文字、引线、标高', () => {
  const document = fixture()
  assert.deepEqual(
    annotationRows(document).map((row) => row.id),
    ['an-1', 'an-2', 'an-3'],
  )
  const dimension = annotationRow(document, document.objects.find((object) => object.id === 'an-1'))
  assert.equal(dimension.kindLabel, '线性尺寸')
  assert.equal(dimension.measurement, 5)
  assert.equal(dimension.measurementText, '5.000 m')
  assert.equal(dimension.text, '5.000')
  const level = annotationRow(document, document.objects.find((object) => object.id === 'an-3'))
  assert.equal(level.measurement, 0)
  assert.equal(level.measurementText, '0.00 m')
  const text = annotationRow(document, document.objects.find((object) => object.id === 'an-2'))
  assert.equal(text.text, '标高说明')
  assert.equal(text.measurementText, '')
  assert.equal(ANNOTATION_KINDS.length, 4)
  // 非注释返回 null
  assert.equal(annotationRow(document, document.objects[0]), null)
})

test('组行：名称、成员数、成员 id；空组名忽略', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0], { group: '组A' }),
    point('pt-2', [1, 0, 0], { group: '组A' }),
    point('pt-3', [2, 0, 0], { group: '组B' }),
    point('pt-4', [3, 0, 0], { group: '' }),
    point('pt-5', [4, 0, 0]),
  ])
  assert.deepEqual(groupRows(document), [
    { name: '组A', count: 2, ids: ['pt-1', 'pt-2'] },
    { name: '组B', count: 1, ids: ['pt-3'] },
  ])
  assert.deepEqual(groupRows(makeDocument([])), [])
})

test('历史缓存：首次观察记 baseline，之后按 depth 追加标签', () => {
  const cache = createUndoHistoryCache({ limit: 20 })
  let snapshot = cache.record({ depth: 3, canUndo: true, canRedo: false, undoLabel: '创建点' })
  assert.deepEqual(snapshot.entries, [], '首次观察不能伪造 3 条历史')
  assert.equal(snapshot.baselineDepth, 3)
  assert.equal(snapshot.position, 3)

  snapshot = cache.record({ depth: 4, canUndo: true, undoLabel: '创建线' })
  assert.deepEqual(snapshot.entries, [{ depth: 4, label: '创建线' }])
  snapshot = cache.record({ depth: 5, canUndo: true, undoLabel: '创建圆' })
  assert.deepEqual(snapshot.entries, [
    { depth: 4, label: '创建线' },
    { depth: 5, label: '创建圆' },
  ])
  assert.equal(cache.canUndoTo(4), true)
  assert.equal(cache.canUndoTo(5), false, '当前指针不能撤销到自身')
  assert.equal(cache.canUndoTo(3), false, 'baseline 之前没有标签，不能点')
})

test('历史缓存：undo 回退指针、redo 恢复同标签、新写截断 redo', () => {
  const cache = createUndoHistoryCache({ limit: 20 })
  cache.record({ depth: 0 })
  cache.record({ depth: 1, undoLabel: '创建点' })
  cache.record({ depth: 2, undoLabel: '创建线' })
  let snapshot = cache.record({ depth: 1, canUndo: true, canRedo: true, redoLabel: '创建线' })
  assert.equal(snapshot.position, 1)
  assert.equal(snapshot.entries.length, 2)
  assert.equal(cache.canUndoTo(1), false)
  assert.equal(snapshot.entries[1].label, '创建线')

  snapshot = cache.record({ depth: 2, undoLabel: '创建线' })
  assert.deepEqual(snapshot.entries, [
    { depth: 1, label: '创建点' },
    { depth: 2, label: '创建线' },
  ])

  snapshot = cache.record({ depth: 1 })
  snapshot = cache.record({ depth: 2, undoLabel: '创建圆' })
  assert.deepEqual(snapshot.entries, [
    { depth: 1, label: '创建点' },
    { depth: 2, label: '创建圆' },
  ])
})

test('历史缓存：新文档 depth 归零清空，不把旧标签带过来', () => {
  const cache = createUndoHistoryCache()
  cache.record({ depth: 0 })
  cache.record({ depth: 1, undoLabel: '创建点' })
  const snapshot = cache.record({ depth: 0 })
  assert.deepEqual(snapshot.entries, [])
  assert.equal(snapshot.position, 0)
  assert.equal(snapshot.baselineDepth, 0)
})

test('历史缓存：最多保留 20 条，被裁掉的早记录不可撤销', () => {
  const cache = createUndoHistoryCache({ limit: HISTORY_LIMIT })
  cache.record({ depth: 0 })
  for (let depth = 1; depth <= HISTORY_LIMIT + 5; depth += 1) {
    cache.record({ depth, undoLabel: `操作 ${depth}` })
  }
  const snapshot = cache.snapshot()
  assert.equal(snapshot.entries.length, HISTORY_LIMIT)
  assert.equal(snapshot.entries[0].depth, 6)
  assert.equal(snapshot.entries.at(-1).depth, 25)
  assert.equal(cache.canUndoTo(5), false, '被裁掉的早记录不能再点')
  assert.equal(cache.canUndoTo(6), true)
})

test('历史展示行：倒序、当前指针、已撤销标记', () => {
  const cache = createUndoHistoryCache()
  cache.record({ depth: 0 })
  cache.record({ depth: 1, undoLabel: '创建点' })
  cache.record({ depth: 2, undoLabel: '创建线' })
  cache.record({ depth: 1 })
  const view = historyListRows(cache.snapshot())
  assert.deepEqual(view.rows.map((row) => row.depth), [2, 1])
  assert.equal(view.rows[0].current, false)
  assert.equal(view.rows[0].undone, true)
  assert.equal(view.rows[1].current, true)
  assert.equal(view.rows[0].canUndoTo, false)
  assert.equal(view.position, 1)
})
