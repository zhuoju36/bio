/**
 * 导出报表与引擎提示的英文聚焦测试。
 *
 * 钉住两件事：切到 en-US 后 Markdown / CSV / HTML 正文、文件名、表头与
 * 引擎 warning / 校验原因都来自 catalog；同时不改变 CSV 固定表头、数值与
 * 文件名日期口径（与中文模式逐项对得上）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { getLocale, setLocale, t } from '../i18n.js'
import { computeMetrics } from '../metrics/index.js'
import { computeBuildingAreas, UNSPECIFIED_USE_TYPE } from '../metrics/floor-area.js'
import { unionFootprints } from '../metrics/footprint-union.js'
import {
  REPORT_DISCLAIMER,
  REPORT_STATUS_TEXT,
  buildMetricsCsv,
  buildMetricsHtml,
  buildMetricsMarkdown,
  buildMetricsReport,
  buildReportFileName,
} from '../metrics-report.js'

const META_EN = {
  cityName: 'Shanghai',
  projectName: 'Demo project',
  generatedAt: '2026-12-13T12:00:00.000Z',
}

function resultWithWarnings() {
  return computeMetrics({
    buildings: [
      {
        id: 'tower',
        useType: 'Residential',
        height: 3000,
        footprint: [
          [0, 0],
          [20000, 0],
          [20000, 10000],
          [0, 10000],
        ],
      },
    ],
    site: {
      netArea: 1000e6,
      constraints: { maxFar: 0.1, maxDensity: 0.1, maxHeight: 1000 },
    },
  })
}

function cjkOf(text) {
  return [...new Set(text.match(/[\u4e00-\u9fff]/g) ?? [])].join('')
}

test('metrics 引擎 warning / 校验原因：en-US 走 catalog，业态数据值保持中文', () => {
  const previous = getLocale()
  try {
    setLocale('zh-CN')
    const zhResult = resultWithWarnings()
    setLocale('en-US')
    const enResult = resultWithWarnings()
    assert.equal(enResult.ok, true)
    assert.equal(enResult.warnings.length, 4)
    for (const warning of enResult.warnings) {
      assert.equal(cjkOf(warning), '', `warning 不应含中文：${warning}`)
    }
    assert.match(enResult.warnings[0], /unsliced storeys/)
    assert.match(enResult.warnings[1], /^FAR .* exceeds the planned limit/)
    assert.match(enResult.warnings[2], /^Building density .* exceeds the planned limit/)
    assert.match(enResult.warnings[3], /^Tallest building height .* exceeds the planned height limit/)
    // 默认业态是持久化数据值，不随 UI 语言翻译。
    assert.equal(UNSPECIFIED_USE_TYPE, '未分类')
    const computed = computeBuildingAreas({ height: 3000, footprint: [[0, 0], [1000, 0], [1000, 1000], [0, 1000]] })
    assert.equal(computed.ok, true)
    assert.equal(computed.building.useType, '未分类')

    // 校验原因（返回问题而不是抛异常）也跟随当前语言。
    assert.match(computeMetrics(null).reason, /computeMetrics input must be an object/)
    assert.match(computeMetrics({ buildings: 'x' }).reason, /buildings must be an array/)
    assert.match(computeBuildingAreas(null).reason, /A building must be an object/)
    assert.match(unionFootprints(null).reason, /footprints must be an array/)
    assert.equal(zhResult.warnings[0].includes('未切分楼层'), true)
  } finally {
    setLocale(previous)
  }
})

test('metrics 导出：en-US 的 Markdown/HTML/CSV、标题表头、文件名与免责声明', () => {
  const previous = getLocale()
  try {
    setLocale('zh-CN')
    const zhCsv = buildMetricsCsv(resultWithWarnings())
    setLocale('en-US')
    const result = resultWithWarnings()
    const markdown = buildMetricsMarkdown(result, { meta: META_EN })
    const html = buildMetricsHtml(result, { meta: META_EN })
    const csv = buildMetricsCsv(result)

    assert.equal(cjkOf(markdown), '', '英文 Markdown 不应残留中文（用户数据均为英文）')
    assert.equal(cjkOf(html), '', '英文 HTML 不应残留中文（用户数据均为英文）')
    assert.equal(cjkOf(csv), '', '英文 CSV 不应残留中文（用户数据均为英文）')

    assert.match(markdown, /^# Economic and Technical Metrics$/m)
    assert.match(markdown, /^- Project: Demo project$/m)
    assert.match(markdown, /^## Summary$/m)
    assert.match(markdown, /\| Metric \| Value \|/)
    assert.match(markdown, /\| Total floor area \| 200\.0 m² \|/)
    assert.match(markdown, /\| Building count \| 1 buildings \|/)
    assert.match(markdown, /\| Floor area ratio \(FAR\) \| 0\.20 \|/)
    assert.match(markdown, /^## Limit compliance$/m)
    assert.match(markdown, /\| Over limit \|/)
    assert.match(markdown, /Calculation summary only; not a substitute for permit application or formal review\./)
    assert.equal(markdown.split(t('metrics.calculation-summary-only-not-a-substitute-for')).length - 1, 2)

    assert.match(html, /^<!doctype html>/)
    assert.match(html, /<html lang="en-US">/)
    assert.match(html, /<h1>Economic and Technical Metrics<\/h1>/)
    assert.match(html, /<h2>Summary<\/h2>/)
    assert.match(html, /<th>Metric<\/th><th>Value<\/th>/)
    assert.equal(html.split(t('metrics.calculation-summary-only-not-a-substitute-for')).length - 1, 2)

    // 固定 CSV 表头与数值口径不变；只翻译行名。
    const lines = csv.trimEnd().split('\n')
    assert.equal(lines[0], 'metric,value,unit,limit,status')
    assert.equal(lines.length, zhCsv.trimEnd().split('\n').length)
    assert.match(csv, /^Total floor area,200\.0,m2,,$/m)
    assert.match(csv, /^FAR,0\.20,,0\.10,over$/m)
    assert.match(csv, /^Building count,1,buildings,,$/m)

    const report = buildMetricsReport(result, { format: 'markdown', meta: META_EN })
    assert.equal(report.ok, true)
    assert.equal(report.fileName, 'Economic-technical-metrics-Shanghai-20261213.md')
    assert.equal(report.mime, 'text/markdown;charset=utf-8')
    assert.match(report.text, /^# Economic and Technical Metrics/)
    const csvReport = buildMetricsReport(result, { format: 'csv', meta: META_EN })
    assert.equal(csvReport.fileName, 'Economic-technical-metrics-Shanghai-20261213.csv')
    const unsupported = buildMetricsReport(result, { format: 'pdf', meta: META_EN })
    assert.equal(unsupported.ok, false)
    assert.match(unsupported.reason, /^Unsupported export format/)
    assert.match(unsupported.reason, /available: markdown \/ csv \/ html\./)

    assert.equal(
      buildReportFileName({ format: 'markdown', cityName: '', generatedAt: META_EN.generatedAt }),
      'Economic-technical-metrics-Unspecified-city-20261213.md',
    )
    // 中文模式仍保留原常量与中文状态，供既有调用方/测试使用。
    setLocale('zh-CN')
    assert.equal(REPORT_DISCLAIMER, '计算摘要，不替代报建/审查。')
    assert.equal(REPORT_STATUS_TEXT.ok, '达标')
  } finally {
    setLocale(previous)
  }
})
