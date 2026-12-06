/**
 * 选择过滤器测试（P200）：类型表、规范化、闸门 `filterIds`、状态机与文案。
 *
 * 夹具：两层（0 层可见、1 层可见），对象覆盖点/曲线/矩形面/生成曲面/网格，
 * 断言只看纯数据，不需要 DOM/three。
 */

import assert from 'node:assert/strict'
import { normalizeLegacyObjects } from './curve-fixtures.js'
import { test } from 'node:test'

import { GEO_KIND_LABELS } from '../geo-model.js'
import {
  GEO_FILTER_TYPES,
  GEO_FILTER_TYPE_KEYS,
  createSelectionFilters,
  defaultFilterTypes,
  filterIds,
  filterLayerLabel,
  filterTypeOf,
  formatFilterDetail,
  formatFilterState,
  isFilterDefault,
  normalizeFilterTypes,
  objectMatchesFilter,
  unfilteredCurveKinds,
} from '../geo-filter.js'

const LAYERS = [
  { id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 },
  { id: 'ly-2', name: '曲线层', visible: true, locked: false, order: 1 },
]

/** v2 文档：id 稳定，引用点也都在文档里（拾取/采样需要）。 */
function makeDocument(objects) {
  return {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: LAYERS,
    currentLayerId: 'ly-1',
    counters: { point: 10, curve: 10, surface: 10, mesh: 1, layer: 2 },
    objects: normalizeLegacyObjects(objects),
  }
}

function fixture() {
  return makeDocument([
    { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
    { kind: 'line', id: 'cv-1', layerId: 'ly-2', start: 'pt-1', end: 'pt-2' },
    { kind: 'point', id: 'pt-2', layerId: 'ly-2', point: [2, 0, 0] },
    { kind: 'circle', id: 'cv-2', layerId: 'ly-1', center: 'pt-1', normal: [0, 0, 1], radius: 1 },
    {
      kind: 'planar-surface',
      id: 'sf-1',
      layerId: 'ly-1',
      origin: 'pt-1',
      u: 'pt-2',
      v: 'pt-1',
    },
    {
      kind: 'extrude-surface',
      id: 'sf-2',
      layerId: 'ly-2',
      profile: ['cv-2'],
      vector: [0, 0, 1],
    },
    {
      kind: 'mesh',
      id: 'ms-1',
      layerId: 'ly-1',
      positionsBase64: '',
      indicesBase64: '',
      triangleCount: 0,
      vertexCount: 0,
    },
  ])
}

const ALL_IDS = ['pt-1', 'cv-1', 'pt-2', 'cv-2', 'sf-1', 'sf-2', 'ms-1']

test('类型表：17 类唯一 key，覆盖曲线族/注释/块/中性 B-Rep 与五种生成曲面', () => {
  const keys = GEO_FILTER_TYPES.map((type) => type.key)
  assert.equal(keys.length, 17)
  assert.equal(new Set(keys).size, 17)
  assert.deepEqual(GEO_FILTER_TYPE_KEYS, keys)
  assert.equal(filterTypeOf('point'), 'point')
  assert.equal(filterTypeOf('nurbs-curve'), 'nurbs-curve')
  assert.equal(filterTypeOf('trimmed-curve'), 'trimmed-curve')
  assert.equal(filterTypeOf('offset-curve'), 'offset-curve')
  assert.equal(filterTypeOf('planar-surface'), 'planar-surface')
  // 五种生成曲面折进同一个「生成曲面」桶。
  for (const kind of ['extrude-surface', 'revolve-surface', 'loft-surface', 'sweep-surface', 'patch-surface']) {
    assert.equal(filterTypeOf(kind), 'generated-surface', kind)
  }
  assert.equal(filterTypeOf('brep'), 'brep')
  assert.equal(filterTypeOf('mesh'), 'mesh')
  assert.equal(filterTypeOf('block-definition'), 'block')
  assert.equal(filterTypeOf('block-instance'), 'block')
  // 四种注释折进同一个「注释」桶（P217）。
  for (const kind of ['linear-dimension', 'text', 'leader', 'level']) {
    assert.equal(filterTypeOf(kind), 'annotation', kind)
  }
  assert.equal(filterTypeOf('unknown-kind'), null)
  assert.equal(filterTypeOf(''), null)
  assert.deepEqual(unfilteredCurveKinds(), [], '曲线族每一种都有过滤器类型')
  // 文档出现的每一种 kind 都必须在 17 类里有归属，否则默认过滤器会静默漏掉对象。
  for (const kind of Object.keys(GEO_KIND_LABELS)) {
    assert.notEqual(filterTypeOf(kind), null, kind)
  }
})

test('规范化：缺字段=全选、未知 key 丢弃、空数组保持空（全不勾就不能选）', () => {
  assert.deepEqual(normalizeFilterTypes(undefined), defaultFilterTypes())
  assert.deepEqual(normalizeFilterTypes(null), defaultFilterTypes())
  assert.equal(defaultFilterTypes().length, 17)
  assert.deepEqual(normalizeFilterTypes(['mesh', 'point', 'mesh', '??']), ['point', 'mesh'])
  assert.deepEqual(normalizeFilterTypes([]), [], '空数组不回落成全选')
  assert.equal(isFilterDefault({}), true)
  assert.equal(isFilterDefault({ types: defaultFilterTypes(), layerId: null }), true)
  assert.equal(isFilterDefault({ types: ['mesh'] }), false)
  assert.equal(isFilterDefault({ types: defaultFilterTypes(), layerId: 'ly-2' }), false)
})

test('filterIds：类型闸门、图层闸门、未知/重复 id 与顺序', () => {
  const document = fixture()
  // 默认过滤器原样放行（存在且顺序保留）。
  assert.deepEqual(filterIds(document, [...ALL_IDS, 'pt-1', 'ghost-1'], {}), ALL_IDS, '重复/不存在的 id 被丢弃')
  // 只允许曲线：点/面/网格都被排除。
  const curves = filterIds(document, ALL_IDS, { types: ['line', 'circle'] })
  assert.deepEqual(curves, ['cv-1', 'cv-2'])
  // 只允许曲线层：ly-2 上的线 + 生成曲面。
  const onLayer = filterIds(document, ALL_IDS, { layerId: 'ly-2' })
  assert.deepEqual(onLayer, ['cv-1', 'pt-2', 'sf-2'])
  // 类型 + 图层同时生效。
  assert.deepEqual(filterIds(document, ALL_IDS, { types: ['generated-surface'], layerId: 'ly-1' }), [])
  assert.deepEqual(filterIds(document, ALL_IDS, { types: ['mesh'], layerId: 'ly-1' }), ['ms-1'])
  // 空类型 = 一个都不放行。
  assert.deepEqual(filterIds(document, ALL_IDS, { types: [] }), [])
  // 坏文档/坏入参返回空数组，不抛异常。
  assert.deepEqual(filterIds(null, ['pt-1'], {}), [])
  assert.deepEqual(filterIds(document, null, {}), [])
})

test('objectMatchesFilter 与图层文案：全部 / 具体层 / 层已删退回 id', () => {
  const document = fixture()
  assert.equal(objectMatchesFilter({ kind: 'point', layerId: 'ly-1' }, {}), true)
  assert.equal(objectMatchesFilter({ kind: 'point', layerId: 'ly-1' }, { types: ['mesh'] }), false)
  assert.equal(objectMatchesFilter({ kind: 'mesh', layerId: 'ly-2' }, { layerId: 'ly-1' }), false)
  assert.equal(objectMatchesFilter(null, {}), false)
  assert.equal(filterLayerLabel(document, {}), '全部')
  assert.equal(filterLayerLabel(document, { layerId: 'ly-2' }), '曲线层')
  assert.equal(filterLayerLabel(document, { layerId: 'ly-9' }), 'ly-9')
})

test('文案：默认「类型 全部 · 图层 全部」；部分显示 N/16；具体层名', () => {
  const document = fixture()
  assert.equal(formatFilterState(document, {}), '过滤器：类型 全部 · 图层 全部')
  assert.equal(
    formatFilterState(document, { types: ['point', 'line', 'circle'], layerId: 'ly-2' }),
    '过滤器：类型 3/17 · 图层 曲线层',
  )
  assert.match(
    formatFilterDetail(document, { types: ['point', 'line'] }),
    /类型 点、直线；图层 全部$/,
  )
  assert.match(formatFilterDetail(document, {}), /类型 全部 17 类/)
})

test('状态机：set/setTypes/setLayer/toggleType/reset 只在真变化时通知', () => {
  const filters = createSelectionFilters({ types: ['point'], layerId: 'ly-2' })
  assert.deepEqual(filters.get(), { types: ['point'], layerId: 'ly-2' })
  let events = 0
  const unsubscribe = filters.subscribe(() => {
    events += 1
  })
  filters.set({ types: ['point'], layerId: 'ly-2' })
  assert.equal(events, 0, '同值不通知')
  filters.setTypes(['mesh', 'point'])
  assert.deepEqual(filters.get().types, ['point', 'mesh'], '按标准顺序排列')
  assert.equal(events, 1)
  assert.equal(filters.get().layerId, 'ly-2', 'setTypes 不动图层')
  filters.setLayer(null)
  assert.equal(filters.get().layerId, null)
  assert.equal(events, 2)
  filters.toggleType('point')
  assert.deepEqual(filters.get().types, ['mesh'])
  assert.equal(events, 3)
  filters.toggleType('point')
  assert.deepEqual(filters.get().types, ['point', 'mesh'])
  filters.toggleType('not-a-type')
  assert.equal(events, 4, '未知类型不产生状态变化')
  assert.equal(filters.text(fixture()), '过滤器：类型 2/17 · 图层 全部')
  filters.setLayer('ly-2')
  filters.reset()
  assert.deepEqual(filters.get(), { types: defaultFilterTypes(), layerId: null })
  unsubscribe()
  filters.setLayer('ly-1')
  assert.equal(events, 6, '退订后不再回调（reset + setLayer 各一次）')
})
