/**
 * 客户端纯函数测试：结果表展开、过滤、D/C 云图投影、格式化。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  combinationsOf,
  dcColor,
  dcTone,
  filterRows,
  flattenRows,
  formatDc,
  formatNumber,
  formatSummary,
  memberGoverningRows,
  projectCloud,
  responseSummaryOf,
  statusLabel,
  summaryText,
} from './logic.js'
import {
  MEMBER_ROLES,
  SECTION_CLASSES,
  SEISMIC_GRADES,
  STEEL_GRADES,
  STABILITY_CURVES,
  STRUCTURAL_SYSTEMS,
} from './messages.js'

const CHECK = {
  id: 'gb50017-2017.8.2.5-2',
  label: '双向压弯整体稳定（平面外）',
  provision: 'GB 50017-2017 8.2.5-2',
  mandatory: [],
  status: 'pass',
  dc: 0.54,
  inputs: {},
}

const RESULT = {
  documentGuid: 'doc',
  inputHash: 'h',
  generatedAt: '2026-12-01T00:00:00.000Z',
  preferences: {},
  members: [
    {
      memberId: 1,
      name: '柱-1',
      sectionLabel: 'H 400×300',
      grade: 'Q355',
      sectionClass: 'S3',
      lambdaX: 23,
      lambdaY: 54,
      points: [
        [0, 0, 0],
        [0, 0, 4],
      ],
      governing: {
        memberId: 1,
        station: 0,
        ratio: 0,
        combination: 'C2',
        checkId: CHECK.id,
        checkLabel: CHECK.label,
        provision: CHECK.provision,
        dc: 0.54,
        demand: {},
        capacity: {},
        seismic: false,
        gammaRE: 1,
      },
      stations: [
        {
          station: 0,
          ratio: 0,
          combinations: [
            {
              combination: 'C1',
              seismic: false,
              gammaRE: 1,
              N: -800e3,
              Mx: 120e3,
              My: 0,
              Vy: 0,
              Vz: 0,
              checks: [{ ...CHECK, dc: 0.5 }],
              dc: 0.5,
              governingCheckId: CHECK.id,
            },
            {
              combination: 'C2',
              seismic: true,
              gammaRE: 0.8,
              N: -600e3,
              Mx: 80e3,
              My: 30e3,
              Vy: 0,
              Vz: 0,
              checks: [CHECK],
              dc: 0.54,
              governingCheckId: CHECK.id,
            },
          ],
        },
      ],
    },
    {
      memberId: 2,
      name: '梁-1',
      sectionLabel: 'H 400×300',
      grade: 'Q355',
      sectionClass: 'S3',
      lambdaX: 23,
      lambdaY: 54,
      points: [
        [0, 0, 4],
        [6, 0, 4],
      ],
      governing: null,
      stations: [],
    },
  ],
  skippedMembers: [],
  combinations: ['C1', 'C2'],
  systemChecks: [],
  notes: [],
  summary: {
    memberCount: 2,
    checkedMemberCount: 1,
    stationCount: 1,
    combinationCount: 2,
    checkCount: 2,
    passCount: 2,
    failCount: 0,
    skipCount: 0,
    maxDc: 0.54,
    maxDcMemberId: 1,
    maxDcCombination: 'C2',
  },
}

test('格式化：非有限数不冒充 0；D/C 4 位；状态中文', () => {
  assert.equal(formatNumber(Number.NaN), '—')
  assert.equal(formatNumber(1.23456, 2), '1.23')
  assert.equal(formatDc(null), '—')
  assert.equal(formatDc(0.5), '0.5000')
  assert.equal(statusLabel('pass'), '通过')
  assert.equal(statusLabel('fail'), '失败')
  assert.equal(statusLabel('skipped'), '跳过')
  assert.equal(dcTone(0.5), 'ok')
  assert.equal(dcTone(0.9), 'warn')
  assert.equal(dcTone(1.2), 'error')
  assert.equal(dcTone(1), 'error')
  assert.equal(dcTone(null), 'muted')
  assert.equal(dcColor(0.5), 'var(--bio-ok)')
})

test('结果表展开：每个站/组合一行，控制判据取 D/C 最大', () => {
  const rows = flattenRows(RESULT)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].memberId, 1)
  assert.equal(rows[0].combination, 'C1')
  assert.equal(rows[0].dc, 0.5)
  assert.equal(rows[1].combination, 'C2')
  assert.equal(rows[1].dc, 0.54)
  assert.equal(rows[1].checkId, CHECK.id)
  assert.equal(rows[1].provision, 'GB 50017-2017 8.2.5-2')
  assert.equal(rows[1].seismic, true)
})

test('过滤：构件/状态/组合/文本', () => {
  const rows = flattenRows(RESULT)
  assert.equal(filterRows(rows, { memberId: '1' }).length, 2)
  assert.equal(filterRows(rows, { combination: 'C2' }).length, 1)
  assert.equal(filterRows(rows, { query: '8.2.5' }).length, 2)
  assert.equal(filterRows(rows, { query: '不存在的词' }).length, 0)
  assert.equal(filterRows(rows, { status: 'fail' }).length, 0)
})

test('控制项表：每根构件一行；无控制项写 skipped', () => {
  const rows = memberGoverningRows(RESULT)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].dc, 0.54)
  assert.equal(rows[0].status, 'pass')
  assert.equal(rows[1].dc, null)
  assert.equal(rows[1].status, 'skipped')
})

test('D/C 云图：立面 XZ 投影归一化到 0–1，按控制 D/C 着色', () => {
  const cloud = projectCloud(RESULT, 'elevation-x')
  assert.equal(cloud.lines.length, 2)
  // 柱：x=0 恒定 → u=0；梁：x 0→6 → u 0→1（包围盒 minX=0,maxX=6）
  const column = cloud.lines.find((line) => line.memberId === 1)
  assert.ok(column !== undefined)
  assert.equal(column.u1, 0)
  assert.equal(column.u2, 0)
  assert.equal(column.v1, 0)
  assert.equal(column.v2, 1)
  assert.equal(column.dc, 0.54)
  assert.equal(cloud.bounds.minX, 0)
  assert.equal(cloud.bounds.maxX, 6)
})

test('云图：平面视图中梁有长度、柱投影为一点（不伪造长度）', () => {
  const cloud = projectCloud(RESULT, 'plan')
  const column = cloud.lines.find((line) => line.memberId === 1)
  assert.ok(column !== undefined)
  assert.equal(column.u1, column.u2)
  assert.equal(column.v1, column.v2)
  const beam = cloud.lines.find((line) => line.memberId === 2)
  assert.ok(beam !== undefined)
  assert.notEqual(beam.u1, beam.u2)
})

test('组合列表与摘要文本', () => {
  assert.deepEqual(combinationsOf(RESULT), ['C1', 'C2'])
  assert.match(summaryText(RESULT), /最大 D\/C 0\.5400/)
  assert.equal(summaryText(null), '尚未运行验算')
})

test('客户端枚举常量与服务端取值一致（改一处漏一处会在保存时被 400 拒绝）', () => {
  assert.deepEqual(STRUCTURAL_SYSTEMS, ['框架', '框架-支撑', '其他'])
  assert.deepEqual(SEISMIC_GRADES, ['一级', '二级', '三级', '四级', '非抗震'])
  assert.deepEqual(SECTION_CLASSES, ['S1', 'S2', 'S3', 'S4', 'S5'])
  assert.deepEqual(STABILITY_CURVES, ['a', 'b', 'c', 'd'])
  assert.deepEqual(MEMBER_ROLES, ['column', 'beam', 'chord', 'brace'])
  assert.deepEqual(STEEL_GRADES, ['Q235', 'Q355', 'Q390', 'Q420'])
})

test('B-14：formatDc 不把 Number.MAX_VALUE / 非有限值格式化成 309 位数字', () => {
  assert.equal(formatDc(Number.MAX_VALUE), '越界')
  assert.equal(formatDc(Number.POSITIVE_INFINITY), '越界')
  assert.equal(formatDc(Number.NaN), '—')
  assert.equal(formatDc(1e12), '越界')
  assert.match(formatDc(1234567.89), /^1\.23e\+6$/)
  assert.equal(formatDc(0.5), '0.5000')
})

test('B-14：摘要主指标是构件级通过/失败，判据条数只作次要说明', () => {
  const summary = {
    memberCount: 4277,
    checkedMemberCount: 4277,
    passedMemberCount: 3866,
    failedMemberCount: 411,
    failedCheckEntryCount: 51224,
    stationCount: 12,
    combinationCount: 45,
    checkCount: 3631371,
    passCount: 3631371,
    failCount: 51224,
    skipCount: 0,
    outOfDomainCount: 28,
    maxDc: 1.79,
    maxDcMemberId: 7,
    maxDcCombination: 'C2',
  }
  const text = formatSummary(summary)
  assert.match(text, /构件通过 3866 \/ 已检 4277 根（失败 411 根）/, '主指标是构件数，分母=已检')
  assert.match(text, /判据通过 3631371 \/ 失败 51224/)
  assert.match(text, /越界判据 28/)
  assert.match(text, /最大 D\/C 1\.7900/)
  // 有整根跳过/未检查构件时，分母不能拿 memberCount 冒充已检数。
  const withUnchecked = formatSummary({ ...summary, memberCount: 100, checkedMemberCount: 90, passedMemberCount: 85, failedMemberCount: 5 })
  assert.match(withUnchecked, /构件通过 85 \/ 已检 90 根（失败 5 根，未检 10 根）/)
  // 旧服务端没有 failedMemberCount：不得把 failCount（条目数）冒充构件失败数。
  const legacy = formatSummary({ ...summary, failedMemberCount: undefined, failedCheckEntryCount: undefined, passedMemberCount: undefined })
  assert.doesNotMatch(legacy, /构件通过 .*失败 51224 根/)
  assert.match(legacy, /判据通过/)
})

test('B-13：run 响应直接消费 summary（不依赖巨型 result）；旧响应可回退', () => {
  const summary = {
    memberCount: 2,
    checkedMemberCount: 2,
    passedMemberCount: 1,
    failedMemberCount: 1,
    failedCheckEntryCount: 3,
    stationCount: 2,
    combinationCount: 1,
    checkCount: 5,
    passCount: 2,
    failCount: 3,
    skipCount: 0,
    outOfDomainCount: 0,
    maxDc: 1.2,
  }
  assert.deepEqual(responseSummaryOf({ summary }), summary)
  assert.deepEqual(responseSummaryOf({ result: { summary } }), summary)
  assert.equal(responseSummaryOf({}), null)
  assert.equal(responseSummaryOf(null), null)
  assert.match(formatSummary(responseSummaryOf({ summary })), /失败 1 根/)
})
