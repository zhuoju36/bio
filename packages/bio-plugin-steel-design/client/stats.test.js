/**
 * D/C 统计图几何的单测（P333）。
 *
 * 服务端只给统计数字/桶；这里钉住坐标映射不越界、限值线可见、空数据不崩。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  axisMaxOf,
  barRects,
  histogramBars,
  normalizeChartType,
  scatterPoints,
  statCards,
} from './stats.js'

const STATS = {
  count: 4,
  checkedCount: 3,
  mean: 0.6,
  min: 0.2,
  max: 1.4,
  overLimitCount: 1,
  overLimitRatio: 0.3333,
  quantiles: { p50: 0.6, p75: 0.9, p90: 1.2, p95: 1.3, p99: 1.39 },
  histogram: [
    { from: 0, to: 0.2, count: 0 },
    { from: 0.2, to: 0.4, count: 1 },
    { from: 1.2, to: 1.5, count: 2 },
  ],
  points: [
    { memberId: 1, name: '柱-1', dc: 0.2, status: 'pass', group: 'g', section: 's' },
    { memberId: 2, name: '柱-2', dc: 0.6, status: 'pass', group: 'g', section: 's' },
    { memberId: 3, name: '梁-1', dc: 1.4, status: 'fail', group: 'g', section: 's' },
  ],
  pointsTruncated: false,
}

test('图表类型归一化：未知值回散点', () => {
  assert.equal(normalizeChartType('bar'), 'bar')
  assert.equal(normalizeChartType('histogram'), 'histogram')
  assert.equal(normalizeChartType('pie'), 'scatter')
  assert.equal(normalizeChartType(null), 'scatter')
})

test('纵轴上限：至少包含 1.0 限值，并留余量', () => {
  assert.equal(axisMaxOf(STATS), 1.6)
  assert.equal(axisMaxOf({ max: 0.4 }), 1.2, '小 D/C 时也把 1.0 线留在图内并留余量')
  assert.equal(axisMaxOf({ max: null }), 1.2)
})

test('散点：数量与坐标范围正确，单点居中', () => {
  const geometry = scatterPoints(STATS.points, { width: 720, height: 280, padding: 36 })
  assert.equal(geometry.points.length, 3)
  assert.equal(geometry.plot.width, 648)
  assert.equal(geometry.plot.height, 208)
  for (const point of geometry.points) {
    assert.ok(point.x >= 36 && point.x <= 684)
    assert.ok(point.y >= 36 && point.y <= 244)
  }
  assert.equal(geometry.points[0].x, 36)
  assert.equal(geometry.points.at(-1).x, 684)
  const single = scatterPoints([STATS.points[0]], { width: 720, height: 280, padding: 36 })
  assert.equal(single.points[0].x, 36 + 648 / 2)
})

test('柱状：柱数/宽度/高度不越界，超量时 truncated', () => {
  const geometry = barRects(STATS.points, { width: 720, height: 280, padding: 36 })
  assert.equal(geometry.bars.length, 3)
  assert.equal(geometry.truncated, false)
  for (const bar of geometry.bars) {
    assert.ok(bar.width > 0)
    assert.ok(bar.height >= 0 && bar.y + bar.height <= 36 + 208)
  }
  const tooMany = barRects(
    Array.from({ length: 10 }, (_value, index) => ({ memberId: index + 1, name: `m${index}`, dc: 0.5, status: 'pass' })),
    { maxBars: 3 },
  )
  assert.equal(tooMany.bars.length, 3)
  assert.equal(tooMany.truncated, true)
})

test('直方图：桶数/高度按最大计数归一，空数据不崩', () => {
  const geometry = histogramBars(STATS.histogram, { width: 720, height: 280, padding: 36 })
  assert.equal(geometry.bars.length, 3)
  assert.equal(geometry.maxCount, 2)
  assert.equal(geometry.bars[2].height, 208, '最大桶占满绘图区高度')
  assert.equal(geometry.bars[0].height, 0)
  assert.deepEqual(histogramBars([]).bars, [])
})

test('统计卡片：数值/比例/空值格式化', () => {
  const cards = statCards(STATS)
  const byLabel = new Map(cards.map((card) => [card.label, card.value]))
  assert.equal(byLabel.get('均值'), '0.6000')
  assert.equal(byLabel.get('最大'), '1.4000')
  assert.equal(byLabel.get('超限数（>1）'), '1')
  assert.equal(byLabel.get('超限比例'), '33.3%')
  assert.equal(byLabel.get('P50'), '0.6000')
  assert.deepEqual(statCards(null), [])
  assert.equal(statCards({ count: 0, checkedCount: 0, mean: null })[2].value, '—')
})
