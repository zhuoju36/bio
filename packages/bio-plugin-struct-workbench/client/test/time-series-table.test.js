/**
 * 表格波形纯数据层单测（ADR-0026 §①）。
 *
 * 钉住的是**契约**而不是实现：
 *  - CSV 的两条输入路径（两列 t,a；一列 a + 按 dt 生成 t）；
 *  - 非法输入的**可操作**报错（行号、具体值、怎么修），以及"不静默改成别的东西"；
 *  - 行编辑器的"≥ 2 点 / 严格递增 / 全部有限 / ≤ 上限"；
 *  - 文档 `points` 与编辑行的互转（回填既有工况用）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  MAX_TIME_SERIES_TABLE_POINTS,
  formatTableRowsAsCsv,
  parseTableCsv,
  tablePointsFromRows,
  tableRowsFromPoints,
} from '../time-series-table.js'

test('表格 CSV：两列 t,a（逗号 / 空格 / 分号都可）→ 采样点', () => {
  const parsed = parseTableCsv('0, 0\n0.1  1.5\n0.2;0\n', '0.01')
  assert.deepEqual(parsed.points, [
    { t: 0, a: 0 },
    { t: 0.1, a: 1.5 },
    { t: 0.2, a: 0 },
  ])
})

test('表格 CSV：只有一列幅值 → 按 dt 均匀生成 t（0, dt, 2dt…）', () => {
  const parsed = parseTableCsv('0\n1\n0\n-1\n', '0.005')
  assert.deepEqual(parsed.points, [
    { t: 0, a: 0 },
    { t: 0.005, a: 1 },
    { t: 0.01, a: 0 },
    { t: 0.015, a: -1 },
  ])
})

test('表格 CSV：一列但没有有效 dt → 报错说明如何生成时间列，不猜 dt', () => {
  for (const dt of ['', '0', '-0.01', 'abc']) {
    const parsed = parseTableCsv('1\n2\n3\n', dt)
    assert.equal(parsed.points, undefined)
    assert.match(parsed.error.message, /dt=/, `dt=${JSON.stringify(dt)} 必须出现在报错里`)
    assert.match(parsed.error.message, /2 列 t,a/)
  }
})

test('表格 CSV：空内容 / 只有注释 → 「没有数据点」而不是空表通过', () => {
  const blank = parseTableCsv('\n# 注释\n\n', '0.01')
  assert.match(blank.error.message, /没有数据点/)
  const comments = parseTableCsv('# t,a\n# 0,0\n', '0.01')
  assert.match(comments.error.message, /没有数据点/)
})

test('表格 CSV：3 列 / 列数混排 → 指出行号、列数、原始行（可操作）', () => {
  const tooMany = parseTableCsv('0,1,2\n0.1,2,3\n', '0.01')
  assert.match(tooMany.error.message, /第 1 行有 3 列/)
  assert.match(tooMany.error.message, /1 列.*2 列/)

  const mixed = parseTableCsv('0,0\n0.1,1\n0.2\n', '0.01')
  assert.match(mixed.error.message, /第 3 行有 1 列/)
  assert.match(mixed.error.message, /第一行是 2 列/)
})

test('表格 CSV：非有限 t / a → 指出行号和原文，不把 NaN 塞进文档', () => {
  const badT = parseTableCsv('0,0\nInfinity,1\n', '0.01')
  assert.match(badT.error.message, /第 2 行的时间 "Infinity"/)
  const badA = parseTableCsv('0,0\n0.1,NaN\n', '0.01')
  assert.match(badA.error.message, /第 2 行的幅值 "NaN"/)
})

test('表格 CSV：t 非严格递增 → 指出第一处逆序（行号、当前值、上一行值）', () => {
  const reversed = parseTableCsv('0,0\n0.2,1\n0.1,2\n0.3,3\n', '0.01')
  assert.match(reversed.error.message, /第 3 行的时间 t=0\.1 不大于上一行 0\.2/)
  assert.equal(reversed.error.row, 2, 'row 是 0 起的第一个问题点')

  const duplicated = parseTableCsv('0,0\n0.1,1\n0.1,2\n', '0.01')
  assert.match(duplicated.error.message, /第 3 行.*不大于上一行 0\.1/)
})

test('表格 CSV：少于 2 点被拒绝（单点无法定义随时间的变化）', () => {
  const one = parseTableCsv('0,1\n', '0.01')
  assert.match(one.error.message, /至少需要 2 个数据点（当前 1 个）/)
  const oneColumn = parseTableCsv('42\n', '0.01')
  assert.match(oneColumn.error.message, /至少需要 2 个数据点/)
})

test('表格 CSV：点数上限与 schema 同值；恰好 10000 通过，10001 拒绝并提示重采样', () => {
  assert.equal(MAX_TIME_SERIES_TABLE_POINTS, 10_000)
  const exact = Array.from({ length: 10_000 }, (_item, index) => `${index * 0.01},${index}`).join('\n')
  const parsed = parseTableCsv(exact, '0.01')
  assert.equal(parsed.points.length, 10_000)

  const over = Array.from({ length: 10_001 }, (_item, index) => `${index * 0.01},${index}`).join('\n')
  const rejected = parseTableCsv(over, '0.01')
  assert.match(rejected.error.message, /10001 点.*超过上限 10000 点/)
  assert.match(rejected.error.message, /重采样/)
})

test('编辑行 → 采样点：合法行给出数字；空表 / 1 点 / 逆序 / 非有限都被拒绝', () => {
  assert.deepEqual(
    tablePointsFromRows([
      { t: '0', a: '0' },
      { t: '0.25', a: '-3.5' },
    ]).points,
    [
      { t: 0, a: 0 },
      { t: 0.25, a: -3.5 },
    ],
  )

  assert.match(tablePointsFromRows([]).error.message, /至少需要 2 个数据点（当前 0 个）/)
  assert.match(tablePointsFromRows([{ t: '0', a: '1' }]).error.message, /当前 1 个/)

  const missing = tablePointsFromRows([{ t: '0', a: '' }, { t: '0.1', a: '1' }])
  assert.match(missing.error.message, /第 1 行没填完整/)
  assert.equal(missing.error.row, 0)

  const notFinite = tablePointsFromRows([
    { t: '0', a: '0' },
    { t: '0.1', a: 'Infinity' },
  ])
  assert.match(notFinite.error.message, /第 2 行的幅值 a=Infinity/)
  assert.equal(notFinite.error.row, 1)

  const reversed = tablePointsFromRows([
    { t: '0', a: '0' },
    { t: '0.2', a: '1' },
    { t: '0.1', a: '2' },
  ])
  assert.match(reversed.error.message, /第 3 行的时间 t=0\.1 不大于上一行 0\.2/)
  assert.equal(reversed.error.row, 2)
})

test('编辑行 → 采样点：超过上限的行数也被拒绝（与 CSV 同一条规则）', () => {
  const rows = Array.from({ length: 10_001 }, (_item, index) => ({
    t: String(index * 0.01),
    a: '0',
  }))
  const parsed = tablePointsFromRows(rows)
  assert.match(parsed.error.message, /10001 点.*超过上限 10000 点/)
})

test('文档 points → 编辑行 → 文档 points：回填既有工况时不丢精度 / 不串数据', () => {
  const points = [
    { t: 0, a: 0 },
    { t: 0.005, a: 3.926183e-3 },
    { t: 0.01, a: 0 },
  ]
  const rows = tableRowsFromPoints(points)
  assert.deepEqual(rows, [
    { t: '0', a: '0' },
    { t: '0.005', a: '0.003926183' },
    { t: '0.01', a: '0' },
  ])
  assert.deepEqual(tablePointsFromRows(rows).points, points)
  assert.equal(formatTableRowsAsCsv(rows), '0,0\n0.005,0.003926183\n0.01,0')
})

test('文档 points 里的畸形条目：行保留为空串（界面标红），不抛异常', () => {
  const rows = tableRowsFromPoints([{ t: 'x', a: 1 }, null, { t: 0.1, a: Infinity }])
  assert.deepEqual(rows, [
    { t: '', a: '1' },
    { t: '', a: '' },
    { t: '0.1', a: '' },
  ])
  assert.match(tablePointsFromRows(rows).error.message, /第 1 行没填完整/)
  // 畸形输入（不是数组）也不抛。
  assert.deepEqual(tableRowsFromPoints(null), [])
  assert.match(tablePointsFromRows(null).error.message, /至少需要 2 个数据点/)
  assert.match(tablePointsFromRows('nope').error.message, /至少需要 2 个数据点/)
})
