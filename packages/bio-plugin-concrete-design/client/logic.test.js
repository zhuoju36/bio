import assert from 'node:assert/strict'
import test from 'node:test'

import {
  combinationsOf,
  dcTone,
  filterRows,
  flattenRows,
  formatAreaM2,
  formatAsv,
  formatDc,
  memberGoverningRows,
  noResultMemberTotalOf,
  projectCloud,
  skipReasonEntriesOf,
  skipSummaryTextOf,
  statusLabel,
  summaryText,
  summaryTextOfSummary,
} from './logic.js'

const RESULT = {
  combinations: ['C1', 'C2'],
  summary: {
    memberCount: 1,
    stationCount: 1,
    combinationCount: 2,
    checkCount: 4,
    passCount: 3,
    failCount: 1,
    skipCount: 0,
    maxDc: 0.87,
  },
  members: [
    {
      memberId: 1,
      name: '柱-1',
      role: 'column',
      sectionLabel: '矩形 500×500',
      concreteGrade: 'C30',
      longitudinalGrade: 'HRB400',
      stirrupGrade: 'HRB400',
      seismicGrade: '二级',
      rhoMin: 0.8,
      rhoMax: 5,
      points: [
        [0, 0, 0],
        [0, 0, 3],
      ],
      governing: { station: 0, combination: 'C1', checkId: 'gb50010-2010.6.2.17', checkLabel: '柱', provision: 'GB 50010-2010 6.2.17', dc: 0.87 },
      longitudinalBars: { count: 8, diameterMm: 20, areaMm2: 2513, clearSpacingMm: 90, note: '周边 8Φ20' },
      stirrups: { diameterMm: 8, legs: 4, spacingMm: 100, asvPerS: 0.00201, note: '4肢Φ8@100' },
      stations: [
        {
          station: 0,
          ratio: 0,
          combinations: [
            {
              combination: 'C1',
              seismic: true,
              gammaRE: 0.8,
              N: -800e3,
              Mx: 300e3,
              My: 0,
              Vz: 100e3,
              Vy: 0,
              asRequired: 1.06e-3,
              asRequiredTotal: 2.12e-3,
              asvRequired: 6.5e-4,
              rho: 0.85,
              checks: [
                { id: 'a', status: 'pass', dc: 0.8 },
                { id: 'b', status: 'fail', dc: 1.2, provision: 'P' },
              ],
              dc: 1.2,
              governingCheckId: 'b',
            },
            {
              combination: 'C2',
              seismic: false,
              gammaRE: 1,
              N: -600e3,
              Mx: 200e3,
              My: 0,
              Vz: 80e3,
              Vy: 0,
              asRequired: 5.3e-4,
              asRequiredTotal: 1.06e-3,
              asvRequired: 3e-4,
              rho: 0.42,
              checks: [{ id: 'a', status: 'pass', dc: 0.4 }],
              dc: 0.4,
              governingCheckId: 'a',
            },
          ],
        },
      ],
    },
  ],
}

test('formatDc/formatAreaM2/formatAsv/statusLabel：NaN 不写成 0', () => {
  assert.equal(formatDc(0.8712), '0.8712')
  assert.equal(formatDc(null), '—')
  assert.equal(formatDc(Number.NaN), '—')
  assert.equal(formatAreaM2(1.06e-3), '1060')
  assert.equal(formatAreaM2(null), '—')
  assert.equal(formatAsv(6.5e-4), '650')
  assert.equal(statusLabel('pass'), '通过')
  assert.equal(statusLabel('fail'), '失败')
  assert.equal(statusLabel('skipped'), '跳过')
})

test('dcTone：<0.8 绿、0.8–<1 黄、>=1 红、null 灰（与云图 0–1 口径一致）', () => {
  assert.equal(dcTone(0.79), 'ok')
  assert.equal(dcTone(0.8), 'warn')
  assert.equal(dcTone(0.81), 'warn')
  assert.equal(dcTone(1), 'error')
  assert.equal(dcTone(1.01), 'error')
  assert.equal(dcTone(null), 'muted')
})

test('flattenRows：每构件/站/组合一行，带控制判据', () => {
  const rows = flattenRows(RESULT)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].combination, 'C1')
  assert.equal(rows[0].dc, 1.2)
  assert.equal(rows[0].checkId, 'b')
  assert.equal(rows[0].asRequired, 1.06e-3)
  assert.equal(rows[0].asvRequired, 6.5e-4)
  assert.equal(rows[0].status, 'fail')
  assert.equal(rows[1].dc, 0.4)
})

test('filterRows：构件/状态/组合/文本过滤', () => {
  const rows = flattenRows(RESULT)
  assert.equal(filterRows(rows, { memberId: 1 }).length, 2)
  assert.equal(filterRows(rows, { memberId: 2 }).length, 0)
  assert.equal(filterRows(rows, { status: 'fail' }).length, 1)
  assert.equal(filterRows(rows, { combination: 'C2' }).length, 1)
  assert.equal(filterRows(rows, { query: 'C30' }).length, 2)
  assert.equal(filterRows(rows, { query: 'P' }).length, 1)
})

test('combinationsOf / memberGoverningRows / summaryText', () => {
  assert.deepEqual(combinationsOf(RESULT), ['C1', 'C2'])
  const governing = memberGoverningRows(RESULT)
  assert.equal(governing.length, 1)
  assert.equal(governing[0].dc, 0.87)
  assert.equal(governing[0].role, 'column')
  assert.equal(governing[0].longitudinalBars.count, 8)
  assert.match(summaryText(RESULT), /构件 1/)
  assert.equal(summaryText(null), '尚未运行验算')
})

test('无结果摘要：数量 + 原因优先于通过/失败，不被当成全部通过', () => {
  const summary = {
    memberCount: 5,
    checkedMemberCount: 3,
    stationCount: 1,
    combinationCount: 1,
    checkCount: 10,
    passCount: 1,
    failCount: 0,
    skipCount: 9,
    maxDc: null,
    skippedMemberCount: 1,
    noResultMemberCount: 2,
    skipReasons: [
      {
        category: 'biaxial',
        label: '双向受力（梁双向受弯 / 梁柱双向受剪）',
        memberCount: 2,
        checkCount: 4,
        reason: '弱轴弯矩超过强轴 5%',
      },
      {
        category: 'second-order',
        label: '二阶效应（构件 P-δ 已实现；体系 P-Δ 未实现）',
        memberCount: 1,
        reason: '柱长细比超过 6.2.3 条件',
      },
    ],
  }
  assert.equal(noResultMemberTotalOf(summary), 3)
  assert.equal(skipReasonEntriesOf(summary).length, 2)
  const text = skipSummaryTextOf(summary)
  assert.match(text, /未得到结果 3 根/)
  assert.match(text, /整根跳过 1/)
  assert.match(text, /有结果但无可用判据 2/)
  assert.match(text, /双向受力/)
  assert.match(text, /二阶效应/)
  const full = summaryTextOfSummary(summary)
  assert.match(full, /构件 5/)
  // "没有结果"必须排在"通过"之前，避免只看到"通过 1"。
  assert.ok(full.indexOf('未得到结果') < full.indexOf('通过 1'))
  assert.equal(
    skipSummaryTextOf({ ...summary, skippedMemberCount: 0, noResultMemberCount: 0, skipReasons: [] }),
    '',
  )
  // 没有整体无结果、但个别组合被跳过，也要报出来（例如部分组合双向受力）。
  const partial = skipSummaryTextOf({
    ...summary,
    memberCount: 5,
    checkedMemberCount: 5,
    skippedMemberCount: 0,
    noResultMemberCount: 0,
  })
  assert.match(partial, /存在被跳过的组合\/判据/)
  assert.match(partial, /双向受力/)
})

test('无结果摘要：旧 summary 缺新字段时由 memberCount - checkedMemberCount 回退', () => {
  const legacy = {
    memberCount: 4,
    checkedMemberCount: 2,
    skippedMemberCount: 1,
    stationCount: 1,
    combinationCount: 1,
    checkCount: 1,
    passCount: 1,
    failCount: 0,
    skipCount: 0,
    maxDc: 1,
  }
  assert.equal(noResultMemberTotalOf(legacy), 3)
  assert.equal(skipReasonEntriesOf(legacy).length, 0)
  assert.match(skipSummaryTextOf(legacy), /未得到结果 3 根/)
})

test('projectCloud：三种视图都给出归一化线', () => {
  const elevation = projectCloud(RESULT, 'elevation-x')
  assert.equal(elevation.lines.length, 1)
  assert.equal(elevation.lines[0].dc, 0.87)
  assert.ok(elevation.lines[0].u1 >= 0 && elevation.lines[0].u1 <= 1)
  const plan = projectCloud(RESULT, 'plan')
  assert.equal(plan.lines.length, 1)
  assert.deepEqual(projectCloud(null), { lines: [], bounds: null })
})
