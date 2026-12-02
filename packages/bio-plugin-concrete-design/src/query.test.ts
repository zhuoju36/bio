/**
 * 混凝土轻量查询层单测（P333）。
 *
 * 钉住：filters 视图不返回行、六维交集、当前选中构件、分页、统计口径。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { runConcreteDesign } from './design.ts'
import {
  CONCRETE_QUERY_DEFAULT_LIMIT,
  CONCRETE_QUERY_MAX_LIMIT,
  CONCRETE_UNGROUPED_LABEL,
  buildConcreteQuery,
  dcStatsOf,
  facetsOf,
  filterQueryRows,
  normalizeLimit,
  normalizeView,
} from './query.ts'
import type { ConcreteGoverningRow } from './query.ts'
import { emptySidecar } from './sidecar.ts'
import { fakeAnalysis } from './test-support.ts'

function resultOf() {
  return runConcreteDesign(fakeAnalysis(), emptySidecar('test-concrete-doc'))
}

function queryInput(overrides: Partial<Parameters<typeof buildConcreteQuery>[0]> = {}) {
  const result = resultOf()
  return {
    view: 'filters' as const,
    documentGuid: result.documentGuid,
    documentName: '混凝土手算例题',
    result,
    resultStale: false,
    members: [],
    issues: [],
    filters: {},
    memberIds: [],
    offset: 0,
    limit: CONCRETE_QUERY_DEFAULT_LIMIT,
    ...overrides,
  } satisfies Parameters<typeof buildConcreteQuery>[0]
}

function rowOf(overrides: Partial<ConcreteGoverningRow> = {}): ConcreteGoverningRow {
  return {
    memberId: 1,
    name: '柱-1',
    role: 'column',
    section: '矩形 500×500',
    material: 'C30',
    longitudinalGrade: 'HRB400',
    stirrupGrade: 'HRB400',
    group: CONCRETE_UNGROUPED_LABEL,
    station: 0,
    combination: 'C1',
    checkId: 'gb50010-2010.6.2.17',
    checkLabel: '偏心受压',
    provision: 'GB 50010-2010 6.2.17',
    dc: 0.5,
    status: 'pass',
    longitudinalNote: '4Φ20',
    stirrupNote: 'Φ8@200',
    ...overrides,
  }
}

test('参数归一化：未知视图回 filters；limit 夹取', () => {
  assert.equal(normalizeView('stats'), 'stats')
  assert.equal(normalizeView('x'), 'filters')
  assert.equal(normalizeLimit(undefined), CONCRETE_QUERY_DEFAULT_LIMIT)
  assert.equal(normalizeLimit(9999), CONCRETE_QUERY_MAX_LIMIT)
})

test('filters 视图：只给元数据，不返回整份结果行', () => {
  const query = buildConcreteQuery(queryInput())
  assert.deepEqual(query.rows, [])
  assert.equal(query.total, 2)
  assert.equal(query.resultReady, true)
  assert.deepEqual(query.facets.materials, ['C30'])
  assert.deepEqual(query.facets.combinations, ['C1', 'C2'])
  assert.deepEqual(query.facets.groups, [CONCRETE_UNGROUPED_LABEL])
  assert.ok(!Object.hasOwn(query, 'result'))
})

test('governing / stations：分页与组合筛选', () => {
  const first = buildConcreteQuery(queryInput({ view: 'governing', limit: 1 }))
  assert.equal(first.rows.length, 1)
  assert.equal(first.total, 2)
  const stations = buildConcreteQuery(
    queryInput({ view: 'stations', limit: CONCRETE_QUERY_MAX_LIMIT, filters: { combination: 'C2' } }),
  )
  assert.ok(stations.total > 0)
  assert.ok(stations.rows.every((row) => row.combination === 'C2'))
  assert.ok(stations.rows.every((row) => 'asRequired' in row))
})

test('六维交集 + 搜索 + 当前选中构件', () => {
  const rows = [
    rowOf({ memberId: 1 }),
    rowOf({ memberId: 2, material: 'C35', group: '首层柱', role: 'beam' }),
    rowOf({ memberId: 3, status: 'fail', dc: 1.3, combination: 'C2', name: '梁-1', provision: 'GB 50010-2010 6.3.4' }),
  ]
  const filters = {
    material: 'C30',
    section: '矩形 500×500',
    group: CONCRETE_UNGROUPED_LABEL,
    status: 'pass',
    combination: 'C1',
    query: '6.2.17',
  }
  assert.deepEqual(filterQueryRows(rows, filters).map((row) => row.memberId), [1])
  assert.deepEqual(filterQueryRows(rows, { query: '6.3.4' }).map((row) => row.memberId), [3])
  assert.deepEqual(
    filterQueryRows(rows, { memberScope: 'selected' }, [1, 3]).map((row) => row.memberId),
    [1, 3],
  )
  assert.deepEqual(filterQueryRows(rows, { memberScope: 'selected' }, []), [])
  assert.equal(filterQueryRows(rows, {}).length, 3)
})

test('统计：只统计有限 D/C，超限 >1，分位数/直方图覆盖全部', () => {
  const stats = dcStatsOf([
    rowOf({ memberId: 1, dc: 0.2 }),
    rowOf({ memberId: 2, dc: 0.5 }),
    rowOf({ memberId: 3, dc: 1.4, status: 'fail' }),
    rowOf({ memberId: 4, dc: null, status: 'skipped' }),
  ])
  assert.equal(stats.count, 4)
  assert.equal(stats.checkedCount, 3)
  assert.equal(stats.mean, 0.7)
  assert.equal(stats.max, 1.4)
  assert.equal(stats.overLimitCount, 1)
  assert.equal(stats.quantiles.p50, 0.5)
  assert.equal(stats.points.length, 3)
  assert.equal(stats.pointsTruncated, false)
  assert.equal(stats.histogram.reduce((sum, bin) => sum + bin.count, 0), 3)
})

test('facets 来自完整结果（不受筛选影响）', () => {
  const facets = facetsOf(resultOf())
  assert.deepEqual(facets.materials, ['C30'])
  assert.ok(facets.sections.length >= 1)
  assert.deepEqual(facets.statuses, ['pass'])
})
