/**
 * 轻量查询层单测（P333）。
 *
 * 钉住：
 *  - `view=filters` 只给元数据，不返回行（结果对话框打开时不拉全量数据）；
 *  - 六个筛选维度取**交集**，搜索覆盖构件/判据/条文/组合；
 *  - 「当前选中构件」按传入 id 过滤，空选中如实返回空表；
 *  - 分页 offset/limit 与上限夹取；
 *  - 统计口径：只统计有限 D/C，超限严格 >1，分位数/直方图可复算。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { runSteelDesign } from './design.ts'
import { buildReport } from './report.ts'
import {
  STEEL_QUERY_DEFAULT_LIMIT,
  STEEL_QUERY_MAX_LIMIT,
  STEEL_STATS_POINT_LIMIT,
  STEEL_UNGROUPED_LABEL,
  buildSteelMemberQuery,
  buildSteelQuery,
  dcStatsOf,
  facetsOf,
  filterQueryRows,
  histogramOf,
  normalizeLimit,
  normalizeOffset,
  normalizeView,
  percentile,
} from './query.ts'
import type { SteelGoverningRow } from './query.ts'
import { emptySidecar } from './sidecar.ts'
import { fakeAnalysis } from './test-support.ts'

const STATE = emptySidecar('test-steel-doc')

function resultOf() {
  return runSteelDesign(fakeAnalysis(), STATE)
}

function queryInput(overrides: Partial<Parameters<typeof buildSteelQuery>[0]> = {}) {
  const result = resultOf()
  return {
    view: 'filters' as const,
    documentGuid: result.documentGuid,
    documentName: '钢结构手算例题',
    result,
    resultStale: false,
    members: [],
    issues: [],
    filters: {},
    memberIds: [],
    offset: 0,
    limit: STEEL_QUERY_DEFAULT_LIMIT,
    ...overrides,
  } satisfies Parameters<typeof buildSteelQuery>[0]
}

function rowOf(overrides: Partial<SteelGoverningRow> = {}): SteelGoverningRow {
  return {
    memberId: 1,
    name: '柱-1',
    section: 'H400',
    material: 'Q355',
    group: STEEL_UNGROUPED_LABEL,
    sectionClass: 'S3',
    lambdaX: 20,
    lambdaY: 50,
    station: 0,
    combination: 'C1',
    checkId: 'check-1',
    checkLabel: '稳定',
    provision: 'GB 50017-2017 8.2.5',
    dc: 0.5,
    status: 'pass',
    ...overrides,
  }
}

test('参数归一化：未知视图回 filters；limit 默认/夹取；offset 非法回 0', () => {
  assert.equal(normalizeView('stats'), 'stats')
  assert.equal(normalizeView('nope'), 'filters')
  assert.equal(normalizeView(undefined), 'filters')
  assert.equal(normalizeLimit(undefined), STEEL_QUERY_DEFAULT_LIMIT)
  assert.equal(normalizeLimit(0), STEEL_QUERY_DEFAULT_LIMIT)
  assert.equal(normalizeLimit(-10), STEEL_QUERY_DEFAULT_LIMIT)
  assert.equal(normalizeLimit(4.9), 4)
  assert.equal(normalizeLimit(99999), STEEL_QUERY_MAX_LIMIT)
  assert.equal(normalizeOffset(undefined), 0)
  assert.equal(normalizeOffset(-1), 0)
  assert.equal(normalizeOffset(3.9), 3)
})

test('filters 视图：只给候选值/规模，不返回任何行，也不返回整份结果', () => {
  const query = buildSteelQuery(queryInput())
  assert.equal(query.view, 'filters')
  assert.deepEqual(query.rows, [])
  assert.equal(query.total, 2, '构件总数仍可用，便于显示规模')
  assert.equal(query.resultReady, true)
  assert.deepEqual(query.facets.materials, ['Q355'])
  assert.deepEqual(query.facets.combinations, ['C1', 'C2'])
  assert.deepEqual(query.facets.groups, [STEEL_UNGROUPED_LABEL])
  assert.ok(!Object.hasOwn(query, 'result'), '响应里不能出现整份 result')
})

test('governing 视图：每构件一行，受 limit/offset 控制，total 是全量', () => {
  const first = buildSteelQuery(queryInput({ view: 'governing', limit: 1 }))
  assert.equal(first.rows.length, 1)
  assert.equal(first.total, 2)
  const second = buildSteelQuery(queryInput({ view: 'governing', limit: 1, offset: 1 }))
  assert.equal(second.rows.length, 1)
  assert.notEqual(first.rows[0]?.memberId, second.rows[0]?.memberId)
})

test('stations 视图：站×组合行，组合筛选只留该组合', () => {
  const all = buildSteelQuery(queryInput({ view: 'stations', limit: STEEL_QUERY_MAX_LIMIT }))
  const onlyC1 = buildSteelQuery(
    queryInput({ view: 'stations', limit: STEEL_QUERY_MAX_LIMIT, filters: { combination: 'C1' } }),
  )
  assert.ok(all.total > 0)
  assert.ok(onlyC1.total > 0 && onlyC1.total < all.total)
  assert.ok(onlyC1.rows.every((row) => row.combination === 'C1'))
})

test('六个维度取交集：材料 + 截面 + 编组 + 状态 + 组合 + 搜索同时满足', () => {
  const rows = [
    rowOf({ memberId: 1 }),
    rowOf({ memberId: 2, material: 'Q235', group: '首层柱' }),
    rowOf({ memberId: 3, status: 'fail', dc: 1.2, combination: 'C2', name: '梁-1' }),
  ]
  const filters = {
    material: 'Q355',
    section: 'H400',
    group: STEEL_UNGROUPED_LABEL,
    status: 'pass',
    combination: 'C1',
    query: '稳定',
  }
  assert.deepEqual(
    filterQueryRows(rows, filters).map((row) => row.memberId),
    [1],
    '任一维度不满足都要被 AND 掉',
  )
  // 逐项放宽，证明每个维度都真的在生效。
  assert.deepEqual(filterQueryRows(rows, { ...filters, material: 'Q235' }).map((row) => row.memberId), [])
  assert.deepEqual(filterQueryRows(rows, { ...filters, status: 'fail', combination: 'C2', group: '首层柱' }).map((row) => row.memberId), [])
  assert.deepEqual(filterQueryRows(rows, { query: '8.2.5' }).map((row) => row.memberId), [1, 2, 3], '条文搜索')
  assert.deepEqual(filterQueryRows(rows, { query: '梁-1' }).map((row) => row.memberId), [3], '构件名搜索')
})

test('「当前选中构件」：按传入 id 过滤；空选中如实返回空表', () => {
  const rows = [rowOf({ memberId: 1 }), rowOf({ memberId: 2 }), rowOf({ memberId: 3 })]
  assert.deepEqual(
    filterQueryRows(rows, { memberScope: 'selected' }, [1, 3]).map((row) => row.memberId),
    [1, 3],
  )
  assert.deepEqual(filterQueryRows(rows, { memberScope: 'selected' }, []), [])
  // 默认 all：没选构件时不能把表筛空。
  assert.equal(filterQueryRows(rows, {}).length, 3)
})

test('统计：均值/最大/超限/分位数/直方图按控制项口径', () => {
  const rows = [
    rowOf({ memberId: 1, dc: 0.2 }),
    rowOf({ memberId: 2, dc: 0.5 }),
    rowOf({ memberId: 3, dc: 0.8 }),
    rowOf({ memberId: 4, dc: 1.2, status: 'fail' }),
    rowOf({ memberId: 5, dc: null, status: 'skipped' }),
  ]
  const stats = dcStatsOf(rows)
  assert.equal(stats.count, 5, 'skipped 计入总数')
  assert.equal(stats.checkedCount, 4, '只统计有限 D/C')
  assert.equal(stats.mean, 0.675)
  assert.equal(stats.min, 0.2)
  assert.equal(stats.max, 1.2)
  assert.equal(stats.overLimitCount, 1)
  assert.equal(stats.overLimitRatio, 0.25)
  assert.equal(stats.quantiles.p50, 0.65)
  assert.equal(stats.quantiles.p99, 1.188)
  assert.equal(stats.points.length, 4)
  assert.equal(stats.pointsTruncated, false)
  const total = stats.histogram.reduce((sum, bin) => sum + bin.count, 0)
  assert.equal(total, 4, '直方图覆盖全部有限值')
  assert.deepEqual(
    stats.histogram.filter((bin) => bin.count > 0).map((bin) => [bin.from, bin.to, bin.count]),
    [
      [0.2, 0.4, 1],
      [0.4, 0.6, 1],
      [0.8, 1, 1],
      [1.2, 1.5, 1],
    ],
  )
})

test('统计：无有限 D/C 时不编造均值/分位数（全部 null）', () => {
  const stats = dcStatsOf([rowOf({ dc: null, status: 'skipped' })])
  assert.equal(stats.count, 1)
  assert.equal(stats.checkedCount, 0)
  assert.equal(stats.mean, null)
  assert.equal(stats.max, null)
  assert.equal(stats.overLimitCount, 0)
  assert.equal(stats.overLimitRatio, null)
  assert.equal(stats.quantiles.p50, null)
  assert.ok(stats.histogram.every((bin) => bin.count === 0))
})

test('统计：点集有上限，超过时 pointsTruncated=true（数字仍覆盖全部）', () => {
  const rows = Array.from({ length: STEEL_STATS_POINT_LIMIT + 10 }, (_value, index) =>
    rowOf({ memberId: index + 1, dc: 0.1 + index / 10000 }),
  )
  const stats = dcStatsOf(rows)
  assert.equal(stats.checkedCount, rows.length)
  assert.equal(stats.points.length, STEEL_STATS_POINT_LIMIT)
  assert.equal(stats.pointsTruncated, true)
})

test('分位数/直方图纯函数：边界与开区间桶', () => {
  assert.equal(percentile([], 50), 0)
  assert.equal(percentile([2], 90), 2)
  assert.equal(percentile([0, 1, 2, 3, 4], 50), 2)
  assert.equal(percentile([0, 1, 2, 3, 4], 75), 3)
  const bins = histogramOf([0, 0.2, 1, 1.5, 9])
  assert.deepEqual(bins.map((bin) => bin.count), [1, 1, 0, 0, 0, 1, 0, 2])
  assert.equal(bins.at(-1)?.to, null, '最后一桶上不封顶')
})

test('facets：候选值来自完整结果，不受筛选影响', () => {
  const result = resultOf()
  const facets = facetsOf(result)
  assert.deepEqual(facets.statuses, ['pass'])
  assert.ok(facets.sections.length >= 1)
  assert.equal(facets.combinations.length, result.combinations.length)
})

/* ─────────────────── 设计组构件轻量查询（P340） ─────────────────── */

const MEMBERS = [
  { id: 1, name: '柱-1', kind: 'frame', sectionName: 'H400', materialName: 'Q355', length: 6, groupName: '首层' },
  { id: 2, name: '柱-2', kind: 'frame', sectionName: 'H400', materialName: 'Q355', length: 6 },
  { id: 3, name: '梁-1', kind: 'frame', sectionName: 'HN300', materialName: 'Q235', length: 8 },
]

function memberQueryInput(overrides: Partial<Parameters<typeof buildSteelMemberQuery>[0]> = {}) {
  return {
    documentGuid: 'doc',
    documentName: '钢框架',
    members: MEMBERS,
    groups: [{ id: 'g1', name: '首层', memberIds: [1], overrides: {} }],
    view: 'filters' as const,
    filters: {},
    offset: 0,
    limit: 200,
    ...overrides,
  } satisfies Parameters<typeof buildSteelMemberQuery>[0]
}

test('P340 构件查询 filters：只给候选值/总数，不返回构件行', () => {
  const result = buildSteelMemberQuery(memberQueryInput())
  assert.equal(result.view, 'filters')
  assert.deepEqual(result.rows, [])
  assert.equal(result.memberCount, 3)
  assert.equal(result.total, 3)
  assert.deepEqual(result.facets.materials, ['Q355', 'Q235'])
  assert.deepEqual(result.facets.sections, ['H400', 'HN300'])
  assert.deepEqual(result.facets.groups, ['首层', STEEL_UNGROUPED_LABEL])
  assert.equal(result.groups.length, 1)
})

test('P340 构件查询 rows：材料/截面/编组/搜索取交集 + 分页', () => {
  const byMaterial = buildSteelMemberQuery(memberQueryInput({ view: 'rows', filters: { material: 'Q355' } }))
  assert.deepEqual(byMaterial.rows.map((row) => row.id), [1, 2])
  const bySection = buildSteelMemberQuery(memberQueryInput({ view: 'rows', filters: { section: 'HN300' } }))
  assert.deepEqual(bySection.rows.map((row) => row.id), [3])
  const byGroup = buildSteelMemberQuery(memberQueryInput({ view: 'rows', filters: { group: STEEL_UNGROUPED_LABEL } }))
  assert.deepEqual(byGroup.rows.map((row) => row.id), [2, 3])
  const byQuery = buildSteelMemberQuery(memberQueryInput({ view: 'rows', filters: { query: '柱-2' } }))
  assert.deepEqual(byQuery.rows.map((row) => row.id), [2])
  const paged = buildSteelMemberQuery(memberQueryInput({ view: 'rows', offset: 1, limit: 1 }))
  assert.deepEqual(paged.rows.map((row) => row.id), [2])
  assert.equal(paged.total, 3)
  assert.equal(paged.offset, 1)
})

test('P340 构件查询 ids：载入已有设计组时已选构件仍可取到（不受当前筛选影响）', () => {
  const selected = buildSteelMemberQuery(memberQueryInput({ view: 'rows', filters: { ids: [3] } }))
  assert.deepEqual(selected.rows.map((row) => row.id), [3])
  assert.equal(selected.total, 1)
})

test('ADR-0079 A-27：facetsOf 尊重自定义 dcLimit 下的 governing.status，dcStatsOf 过滤越界哨兵', () => {
  const baseResult = resultOf()
  const customFailResult = {
    ...baseResult,
    members: baseResult.members.map((member, index) =>
      index === 0 && member.governing !== null
        ? { ...member, governing: { ...member.governing, dc: 0.85, status: 'fail' as const } }
        : member,
    ),
  }
  const facets = facetsOf(customFailResult)
  assert.ok(facets.statuses.includes('fail'), 'dc=0.85 但 status=fail（dcLimit<1）时 facets 必须包含 fail')

  const stats = dcStatsOf([
    {
      memberId: 1,
      name: 'M1',
      section: 'H400',
      material: 'Q355',
      group: '（未编组）',
      sectionClass: 'S1',
      lambdaX: 30,
      lambdaY: 40,
      station: 0,
      combination: 'C1',
      checkId: 'c1',
      checkLabel: '强度',
      provision: 'p1',
      dc: 0.5,
      status: 'pass',
    },
    {
      memberId: 2,
      name: 'M2',
      section: 'H400',
      material: 'Q355',
      group: '（未编组）',
      sectionClass: 'S1',
      lambdaX: 30,
      lambdaY: 40,
      station: 0,
      combination: 'C1',
      checkId: 'c1',
      checkLabel: '稳定',
      provision: 'p1',
      dc: Number.MAX_VALUE,
      status: 'fail',
    },
  ])
  assert.equal(stats.checkedCount, 1)
  assert.equal(stats.mean, 0.5)
  assert.equal(stats.max, 0.5)

  const html = buildReport(customFailResult, 'html').content
  assert.match(html, /class="fail">0\.8500<\/td>/, 'HTML 控制项应按 governing.status===fail 标红')

  const oodResult = {
    ...baseResult,
    members: baseResult.members.map((member, index) =>
      index === 0 && member.governing !== null
        ? { ...member, governing: { ...member.governing, dc: Number.MAX_VALUE, status: 'fail' as const } }
        : member,
    ),
  }
  const md = buildReport(oodResult, 'markdown').content
  assert.match(md, /\| 越界 \|/, '越界 D/C 必须渲染为「越界」而非 309 位大数')
  assert.equal(md.includes('1797693134862315'), false)
})
