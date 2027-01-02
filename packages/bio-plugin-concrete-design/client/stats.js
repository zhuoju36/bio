/**
 * D/C 统计图的**纯几何**（P333）。
 *
 * 统计数字与直方图桶由服务端 `/api/concrete/query?view=stats` 给（口径与云图/
 * 汇总一致）；这里只把点/桶换算成 SVG 坐标，方便在 `node --test` 里钉住
 * 坐标范围与条数，不用起浏览器。
 *
 * 三种视图（可切换）：
 *  - `scatter`：横轴构件序号、纵轴 D/C，附带 1.0 限值线；
 *  - `bar`：每根构件一根柱，高度 = D/C；
 *  - `histogram`：服务端分桶的柱状分布。
 */

import { t } from './i18n.js'
export const CHART_TYPES = ['scatter', 'bar', 'histogram']

export function normalizeChartType(value) {
  return typeof value === 'string' && CHART_TYPES.includes(value) ? value : 'scatter'
}

/** 纵轴上限：至少到 1.0（限值必须可见），再留 10% 余量并向上取 0.2 的整数倍。 */
export function axisMaxOf(stats) {
  const max = typeof stats?.max === 'number' && Number.isFinite(stats.max) ? stats.max : 0
  const target = Math.max(1.2, max * 1.1)
  // 0.2 的整数倍，先四舍五入到 1e-6 再乘，避免 6×0.2=1.2000000000000002。
  return Math.round(Math.ceil(target / 0.2) * 0.2 * 1e6) / 1e6
}

/** 把数值夹到 [0,max] 并映射到像素 y（自上而下）。 */
function yOf(value, axisMax, plotTop, plotHeight) {
  const ratio = axisMax <= 0 ? 0 : Math.min(1, Math.max(0, value / axisMax))
  return plotTop + plotHeight * (1 - ratio)
}

/** 散点图：x 按序号均分，y 按 D/C。 */
export function scatterPoints(points, { width = 720, height = 280, padding = 36 } = {}) {
  const source = Array.isArray(points) ? points : []
  const axisMax = axisMaxOf({ max: source.reduce((max, point) => Math.max(max, point?.dc ?? 0), 0) })
  const plotWidth = Math.max(1, width - padding * 2)
  const plotHeight = Math.max(1, height - padding * 2)
  const denominator = Math.max(1, source.length - 1)
  return {
    axisMax,
    points: source.map((point, index) => ({
      memberId: point.memberId,
      name: point.name,
      dc: point.dc,
      status: point.status,
      x: padding + (source.length === 1 ? plotWidth / 2 : (plotWidth * index) / denominator),
      y: yOf(point.dc, axisMax, padding, plotHeight),
    })),
    plot: { left: padding, top: padding, width: plotWidth, height: plotHeight },
  }
}

/** 柱状图：每根构件一根竖条。 */
export function barRects(points, { width = 720, height = 280, padding = 36, maxBars = 400 } = {}) {
  const source = (Array.isArray(points) ? points : []).slice(0, maxBars)
  const axisMax = axisMaxOf({ max: source.reduce((max, point) => Math.max(max, point?.dc ?? 0), 0) })
  const plotWidth = Math.max(1, width - padding * 2)
  const plotHeight = Math.max(1, height - padding * 2)
  const step = plotWidth / Math.max(1, source.length)
  const barWidth = Math.max(1, Math.min(14, step * 0.7))
  return {
    axisMax,
    truncated: (Array.isArray(points) ? points.length : 0) > source.length,
    bars: source.map((point, index) => {
      const top = yOf(point.dc, axisMax, padding, plotHeight)
      return {
        memberId: point.memberId,
        name: point.name,
        dc: point.dc,
        status: point.status,
        x: padding + step * index + (step - barWidth) / 2,
        y: top,
        width: barWidth,
        height: Math.max(0, padding + plotHeight - top),
      }
    }),
    plot: { left: padding, top: padding, width: plotWidth, height: plotHeight },
  }
}

/** 直方图：服务端桶（from/to/count）→ 等宽柱。 */
export function histogramBars(bins, { width = 720, height = 280, padding = 36 } = {}) {
  const source = Array.isArray(bins) ? bins : []
  const maxCount = source.reduce((max, bin) => Math.max(max, bin?.count ?? 0), 0)
  const plotWidth = Math.max(1, width - padding * 2)
  const plotHeight = Math.max(1, height - padding * 2)
  const step = plotWidth / Math.max(1, source.length)
  const barWidth = Math.max(1, step * 0.86)
  return {
    maxCount,
    bars: source.map((bin, index) => {
      const ratio = maxCount <= 0 ? 0 : (bin.count ?? 0) / maxCount
      const barHeight = plotHeight * ratio
      return {
        from: bin.from,
        to: bin.to,
        count: bin.count,
        x: padding + step * index + (step - barWidth) / 2,
        y: padding + plotHeight - barHeight,
        width: barWidth,
        height: barHeight,
      }
    }),
    plot: { left: padding, top: padding, width: plotWidth, height: plotHeight },
  }
}

/** 统计卡片：均值/最大/超限数/分位数，`—` 表示没有可统计的值。 */
export function statCards(stats) {
  if (stats === null || typeof stats !== 'object') return []
  return [
    { label: t('concrete.ui.members'), value: String(stats.count ?? '—') },
    { label: t('concrete.ui.with-d-c'), value: String(stats.checkedCount ?? '—') },
    { label: t('concrete.ui.mean'), value: formatStat(stats.mean) },
    { label: t('concrete.ui.max'), value: formatStat(stats.max) },
    { label: t('concrete.ui.over-limit-1'), value: String(stats.overLimitCount ?? '—') },
    { label: t('concrete.ui.over-limit-ratio'), value: percent(stats.overLimitRatio) },
    { label: 'P50', value: formatStat(stats.quantiles?.p50) },
    { label: 'P75', value: formatStat(stats.quantiles?.p75) },
    { label: 'P90', value: formatStat(stats.quantiles?.p90) },
    { label: 'P95', value: formatStat(stats.quantiles?.p95) },
    { label: 'P99', value: formatStat(stats.quantiles?.p99) },
  ]
}

function formatStat(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(4) : '—'
}

function percent(value) {
  return typeof value === 'number' && Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : '—'
}

/** 图表切换按钮的稳定顺序与文案。 */
export const CHART_LABELS = Object.freeze({
  get scatter() {
    return t('concrete.ui.scatter')
  },
  get bar() {
    return t('concrete.ui.bar')
  },
  get histogram() {
    return t('concrete.ui.histogram')
  },
})
