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
  computeVirtualWindow,
  filterBrowserObjects,
  flattenModelRows,
  groupBrowserObjectsByLayer,
  groupRows,
  legacyGroupRows,
  selectionSetRows,
  historyListRows,
  layerObjectIds,
  layerRowsWithCounts,
  objectKindLabelOf,
  objectLabelOf,
  annotationRow,
  annotationRows,
} from '../geo-browser-model.js'
import { layerRows } from '../geo-model.js'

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

test('组行：R6 读 document.groups；旧 style.group 单独列兼容行', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0], { group: '组A' }),
    point('pt-2', [1, 0, 0], { group: '组A' }),
    point('pt-3', [2, 0, 0], { group: '组B' }),
    point('pt-4', [3, 0, 0], { group: '' }),
    point('pt-5', [4, 0, 0]),
  ])
  // 没有 document.groups：权威组为空，旧编组进兼容行（映射优先级见 geo-groups）。
  assert.deepEqual(groupRows(document), [])
  assert.deepEqual(legacyGroupRows(document), [
    { name: '组A', count: 2, ids: ['pt-1', 'pt-2'], source: 'legacy' },
    { name: '组B', count: 1, ids: ['pt-3'], source: 'legacy' },
  ])
  const withGroups = {
    ...document,
    groups: [
      { id: 'grp-1', name: '结构组', objectIds: ['pt-1', 'pt-5'] },
      { id: 'grp-2', name: '空组', objectIds: [] },
    ],
  }
  assert.deepEqual(groupRows(withGroups), [
    { id: 'grp-1', name: '结构组', count: 2, ids: ['pt-1', 'pt-5'], source: 'document' },
    { id: 'grp-2', name: '空组', count: 0, ids: [], source: 'document' },
  ])
  // pt-1 已属于文档组 → 不再重复出现在旧编组行；pt-2 仍在旧组 A。
  assert.deepEqual(legacyGroupRows(withGroups), [
    { name: '组A', count: 1, ids: ['pt-2'], source: 'legacy' },
    { name: '组B', count: 1, ids: ['pt-3'], source: 'legacy' },
  ])
  assert.deepEqual(groupRows(makeDocument([])), [])
  assert.deepEqual(legacyGroupRows(makeDocument([])), [])
})

test('选择集行：id/name/成员数，坏数据跳过', () => {
  const document = makeDocument([point('pt-1', [0, 0, 0]), point('pt-2', [1, 0, 0])])
  assert.deepEqual(selectionSetRows(document), [])
  document.selectionSets = [
    { id: 'sel-1', name: '屋面', objectIds: ['pt-1', 'pt-2'] },
    { id: 'sel-2', name: '空集', objectIds: [] },
    { id: 'bad' },
  ]
  assert.deepEqual(selectionSetRows(document), [
    { id: 'sel-1', name: '屋面', count: 2, ids: ['pt-1', 'pt-2'] },
    { id: 'sel-2', name: '空集', count: 0, ids: [] },
  ])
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

/* ───────────── P5：虚拟列表窗口计算 / 模型树扁平化 ───────────── */

test('虚拟窗口：311 层首屏只算视口 + 上下 overscan', () => {
  const window = computeVirtualWindow({
    count: 311,
    viewportHeight: 653,
    rowPitch: 27,
    scrollTop: 0,
    overscan: 10,
  })
  // 653px / 27px = 24.2 → 视口里要画 25 行；上下各 10 行缓冲。
  assert.equal(window.visibleStart, 0)
  assert.equal(window.visibleEnd, 25)
  assert.equal(window.start, 0)
  assert.equal(window.end, 35)
  assert.equal(window.offsetY, 0)
  assert.equal(window.totalHeight, 311 * 27)
  assert.ok(window.end - window.start <= 25 + 20)
})

test('虚拟窗口：滚动后窗口平移（第 37 行可见 → 从第 27 行开始画）', () => {
  const window = computeVirtualWindow({
    count: 311,
    viewportHeight: 653,
    rowPitch: 27,
    scrollTop: 1000,
  })
  assert.equal(window.visibleStart, Math.floor(1000 / 27))
  assert.equal(window.start, 37 - 10)
  assert.equal(window.end, 37 + 25 + 10)
  assert.equal(window.offsetY, 27 * 27)
  // 纯视口区间不含 overscan：调用方拿它判断"当前可见行"。
  assert.equal(window.visibleEnd - window.visibleStart, 25)
})

test('虚拟窗口：offsetTop 把"列表前面还有工具栏"换算进滚动坐标', () => {
  const window = computeVirtualWindow({
    count: 311,
    viewportHeight: 653,
    rowPitch: 27,
    scrollTop: 1000,
    offsetTop: 55,
  })
  assert.equal(window.visibleStart, Math.floor((1000 - 55) / 27))
  assert.equal(window.start, window.visibleStart - 10)
})

test('虚拟窗口：夹取越界滚动 / 空列表 / 畸形输入，不抛异常', () => {
  const beyond = computeVirtualWindow({
    count: 311,
    viewportHeight: 653,
    rowPitch: 27,
    scrollTop: 999999,
  })
  assert.ok(beyond.start >= 0)
  assert.equal(beyond.end, 311)
  assert.ok(beyond.start <= beyond.end)

  const empty = computeVirtualWindow({ count: 0, viewportHeight: 653, rowPitch: 27 })
  assert.deepEqual(
    { start: empty.start, end: empty.end, totalHeight: empty.totalHeight },
    { start: 0, end: 0, totalHeight: 0 },
  )

  const malformed = computeVirtualWindow({
    count: Number.NaN,
    viewportHeight: -1,
    rowPitch: Number.NaN,
    scrollTop: Number.NaN,
    offsetTop: Number.NaN,
    overscan: Number.NaN,
  })
  assert.deepEqual({ start: malformed.start, end: malformed.end }, { start: 0, end: 0 })
  assert.ok(malformed.rowPitch > 0)

  const noViewport = computeVirtualWindow({ count: 100, viewportHeight: 0, rowPitch: 26 })
  // 视口高度未知时至少画 1 行 + 下方 overscan；列表顶部没有上方缓冲，
  // 所以首屏是 11 行（滚到中间才会上下各 10 行）。
  assert.equal(noViewport.end - noViewport.start, 11)
  const noViewportMid = computeVirtualWindow({ count: 100, viewportHeight: 0, rowPitch: 26, scrollTop: 500 })
  assert.equal(noViewportMid.end - noViewportMid.start, 21)
})

test('模型树扁平化：展开/折叠、分页上限与旧的按层循环一致', () => {
  const groups = [
    { id: 'ly-1', name: 'A', objects: [{ id: 'pt-1' }, { id: 'pt-2' }] },
    { id: 'ly-2', name: 'B', objects: [{ id: 'pt-3' }] },
  ]
  const expanded = flattenModelRows(groups, { modelLimit: 200 })
  assert.deepEqual(
    expanded.rows.map((row) => (row.kind === 'layer' ? `layer:${row.group.id}` : row.object.id)),
    ['layer:ly-1', 'pt-1', 'pt-2', 'layer:ly-2', 'pt-3'],
  )
  assert.equal(expanded.objectCount, 3)

  const collapsed = flattenModelRows(groups, { collapsed: new Set(['ly-1']), modelLimit: 200 })
  assert.deepEqual(
    collapsed.rows.map((row) => (row.kind === 'layer' ? `layer:${row.group.id}` : row.object.id)),
    ['layer:ly-1', 'layer:ly-2', 'pt-3'],
  )
  assert.equal(collapsed.objectCount, 1)

  const limited = flattenModelRows(groups, { modelLimit: 2 })
  assert.deepEqual(
    limited.rows.map((row) => (row.kind === 'layer' ? `layer:${row.group.id}` : row.object.id)),
    ['layer:ly-1', 'pt-1', 'pt-2'],
  )
  assert.equal(limited.objectCount, 2, '到分页上限后不再新增图层头')
  // 行 key 必须唯一：虚拟列表按它避免同一行被画两次 / 复用错内容。
  const keys = flattenModelRows(groups, { modelLimit: 200 }).rows.map((row) => row.key)
  assert.equal(new Set(keys).size, keys.length)
})

test('模型树扁平化：空图层也占一行（与模型树既有行为一致）', () => {
  const { rows, objectCount } = flattenModelRows(
    [
      { id: 'ly-1', name: '空层', objects: [] },
      { id: 'ly-2', name: '有对象', objects: [{ id: 'pt-1' }] },
    ],
    { modelLimit: 200 },
  )
  assert.deepEqual(
    rows.map((row) => (row.kind === 'layer' ? `layer:${row.group.id}` : row.object.id)),
    ['layer:ly-1', 'layer:ly-2', 'pt-1'],
  )
  assert.equal(objectCount, 1)
})

test('模型树扁平化：畸形分组/对象跳过而不是抛异常', () => {
  const { rows } = flattenModelRows(
    [
      null,
      { id: 'ly-1', objects: [null, { id: '' }, { id: 'pt-1' }] },
    ],
    { modelLimit: 200 },
  )
  assert.deepEqual(
    rows.map((row) => (row.kind === 'layer' ? `layer:${row.group.id}` : row.object.id)),
    ['layer:ly-1', 'pt-1'],
  )
  assert.deepEqual(flattenModelRows(null).rows, [])
})

test('图层行（一次遍历计数）与 geo-model.layerRows 逐字段一致', () => {
  const layers = [
    { id: 'ly-2', name: '第二层', visible: false, locked: true, order: 2, color: '#00ff00' },
    { id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 1 },
    { id: 'ly-3', name: '同序层', visible: true, locked: false, order: 1 },
    { id: 'ly-4', name: '', visible: true, locked: false },
  ]
  const objects = [
    point('pt-1', [0, 0, 0], undefined, 'ly-2'),
    point('pt-2', [1, 0, 0], undefined, 'ly-1'),
    point('pt-3', [2, 0, 0], undefined, 'ly-9'),
    point('pt-4', [3, 0, 0], undefined, 'ly-2'),
  ]
  const document = makeDocument(objects, layers, 'ly-2')
  assert.deepEqual(layerRowsWithCounts(document), layerRows(document))
  // 坏文档：两边都返回空数组，不抛异常。
  assert.deepEqual(layerRowsWithCounts(null), [])
  assert.deepEqual(layerRowsWithCounts({ format: 'bio-arch', units: 'm', version: 5 }), [])
})

test('按图层分组不再为每组 filter 对象：顺序/字段与旧口径一致', () => {
  const layers = [
    { id: 'ly-2', name: '第二层', visible: true, locked: false, order: 2 },
    { id: 'ly-1', name: '默认图层', visible: false, locked: true, order: 1, color: '#ff0000' },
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
  assert.equal(groups[0].current, true)
  assert.equal(groups[0].visible, false)
  assert.equal(groups[0].locked, true)
  assert.equal(groups[0].color, '#ff0000')
  assert.equal(groups[1].color, '')
  assert.deepEqual(
    groups.map((group) => group.objects.map((object) => object.id)),
    [['pt-2'], ['pt-1'], ['pt-3']],
  )
})
