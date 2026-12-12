/**
 * 指标报表纯函数 + 下载路径单测（ADR-0067 **M2 §4**）。
 *
 * 钉住的口径：
 *
 *  - Markdown 含项目/城市/口径（AABB 估算、净用地来源）、汇总、分业态、限值达成、
 *    对比表（当前 vs 快照）与免责声明；差值正负号与 `—`（缺值）都对；
 *  - CSV 表头固定 `metric,value,unit,limit,status`，行数 = 8 个总量行 + 每业态 3 行，
 *    逗号/引号/换行按 RFC 4180 转义，缺失值是空单元格 + `unbound` / `not-set`；
 *  - HTML 自包含（无 http/https 外链、无 link/script/img），带 `<style>` 与免责声明；
 *  - `compareMetrics` 任一侧缺值 → `null`，渲染写 `—` 而不是 0；
 *  - `buildMetricsReport` 文件名带城市/日期/扩展名；格式非法给可读原因；
 *  - `downloadReport` 无 DOM/Blob/createObjectURL 时返回可读原因（不抛），CSV 带 BOM。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { computeMetrics } from '../metrics/index.js'
import { snapshotFromResult } from '../metrics-snapshots.js'
import {
  REPORT_CSV_HEADER,
  REPORT_DISCLAIMER,
  buildMetricsCsv,
  buildMetricsHtml,
  buildMetricsMarkdown,
  buildMetricsReport,
  buildReportFileName,
  compareMetrics,
  comparisonRows,
  csvCell,
  describeCaliber,
  escapeHtml,
  formatDelta,
  normalizeMetricsInput,
} from '../metrics-report.js'
import { downloadReport } from '../metrics-download.js'

const META = { cityName: '上海市', projectName: '示例项目', generatedAt: '2026-12-13T12:00:00.000Z' }

/** 两个业态：住宅 200 m²、办公 200 m²；基底并集 200 m²；净用地 1000 m²。 */
function baseResult({ netArea = 1000e6 } = {}) {
  const result = computeMetrics({
    buildings: [
      {
        id: 'res',
        useType: '住宅',
        height: 3000,
        footprint: [
          [0, 0],
          [20000, 0],
          [20000, 10000],
          [0, 10000],
        ],
      },
      {
        // 逗号 + 引号进 CSV 转义断言；竖线进 Markdown 转义断言。
        id: 'office',
        useType: '办公,楼"B|塔',
        height: 6000,
        footprint: [
          [30000, 0],
          [40000, 0],
          [40000, 10000],
          [30000, 10000],
        ],
      },
    ],
    site: {
      netArea,
      constraints: { maxFar: 3, maxDensity: 0.5, maxHeight: 5000 },
    },
  })
  assert.equal(result.ok, true)
  return result
}

test('Markdown：项目/城市/口径/汇总/分业态/限值达成/对比表/免责声明', () => {
  const snapshot = snapshotFromResult(baseResult(), {
    label: '方案 A',
    takenAt: Date.UTC(2026, 11, 13, 3, 0, 0),
  })
  const current = baseResult({ netArea: 500e6 }) // FAR 0.80、密度 40%
  const markdown = buildMetricsMarkdown(current, {
    snapshots: [snapshot],
    comparison: compareMetrics(current, snapshot),
    meta: META,
  })

  // 头部：项目/城市/口径三件套
  assert.match(markdown, /^# 经济技术指标表$/m)
  assert.match(markdown, /- 项目：示例项目/)
  assert.match(markdown, /- 城市：上海市/)
  assert.match(markdown, /- 生成时间：2026-12-13T12:00:00\.000Z/)
  assert.match(markdown, /- 面积口径：估算（AABB 包围盒/)
  assert.match(markdown, /- 基底口径：AABB 包围盒估算/)
  assert.match(markdown, /- 净用地来源：场地（site\.context\.v1 → siteBoundary\.netArea）/)

  // 汇总与分业态
  assert.match(markdown, /\| 总建筑面积 \| 400\.0 m² \|/)
  assert.match(markdown, /\| 计容建筑面积 \| 400\.0 m² \|/)
  assert.match(markdown, /\| 容积率 FAR \| 0\.80 \|/)
  assert.match(markdown, /\| 建筑基底面积 \| 300\.0 m² \|/)
  assert.match(markdown, /\| 建筑密度 \| 60\.0% \|/)
  assert.match(markdown, /\| 最高建筑高度 \| 6\.0 m \|/)
  assert.match(markdown, /\| 住宅 \| 200\.0 m² \| 200\.0 m² \| 50\.0% \|/)
  // Markdown 单元格转义：业态名里的竖线不能把表格拆坏。
  assert.match(markdown, /办公,楼"B\\\|塔/)
  assert.doesNotMatch(markdown, /\| 办公,楼"B\|塔 \|/, '裸竖线必须被转义')

  // 限值达成：FAR 0.80 ≤ 3.00 达标；密度 20% ≤ 50% 达标；高度 6.0 > 5.0 超限
  assert.match(markdown, /\| 容积率 FAR \| 0\.80 \| 3\.00 \| 达标 \|/)
  assert.match(markdown, /\| 建筑密度 \| 60\.0% \| 50\.0% \| 超限 \|/)
  assert.match(markdown, /\| 最高建筑高度 \| 6\.0 m \| 5\.0 m \| 超限 \|/)

  // 对比表（当前 vs 快照）：FAR 0.80 vs 0.40 = +0.40；密度 20% vs 10% = +10.0%
  assert.match(markdown, /## 对比（当前 vs 快照）/)
  assert.match(markdown, /快照：方案 A（2026-12-13T03:00:00\.000Z）/)
  assert.match(markdown, /## 快照清单/)
  assert.match(markdown, /\| 容积率 FAR \| 0\.80 \| 0\.40 \| \+0\.40 \|/)
  assert.match(markdown, /\| 建筑密度 \| 60\.0% \| 30\.0% \| \+30\.0% \|/)
  assert.match(markdown, /\| 达标状态 \| 超限 \| 超限 \| — \|/)

  // 免责声明在头与尾都出现（报表离开应用后仍能自证"不是报建文件"）。
  assert.equal(markdown.split(REPORT_DISCLAIMER).length - 1, 2)

  // 口径说明写清边界判定。
  assert.match(markdown, /当前值 > 限值` 才超限/)
  // 估算建筑的引擎 warning 原样带上（不抹掉口径）。
  assert.match(markdown, /未切分楼层/)
})

test('Markdown：未绑定用地/未设置限值 → 净用地与 FAR 是 —，不写 0', () => {
  const result = computeMetrics({
    buildings: [
      {
        id: 'b',
        height: 6000,
        footprint: [
          [0, 0],
          [10000, 0],
          [10000, 10000],
          [0, 10000],
        ],
      },
    ],
  })
  assert.equal(result.ok, true)
  const markdown = buildMetricsMarkdown(result, { meta: META })
  assert.match(markdown, /- 净用地来源：未绑定（没有 site\.context\.v1 的 siteBoundary\.netArea）/)
  assert.match(markdown, /\| 建筑密度 \| — \|/)
  assert.match(markdown, /\| 容积率 FAR \| — \|/)
  assert.match(markdown, /\| 净用地面积 \| — \|/)
  assert.match(markdown, /\| 容积率 FAR \| — \| — \| 未设置限值 \|/)
  assert.match(markdown, /\| 建筑密度 \| — \| — \| 未设置限值 \|/)
  assert.doesNotMatch(markdown, /FAR 0\.00|容积率 FAR \| 0\.00/)
})

test('CSV：表头固定、行数正确、逗号/引号/换行转义、缺失值空 + 状态', () => {
  const result = baseResult({ netArea: 500e6 })
  const csv = buildMetricsCsv(result)
  const lines = csv.trimEnd().split('\n')

  assert.equal(lines[0], REPORT_CSV_HEADER.join(','))
  assert.equal(lines[0], 'metric,value,unit,limit,status')
  // 8 个总量行 + 2 个业态 × 3 行 = 14 行数据
  assert.equal(lines.length, 1 + 8 + 6)

  // 总量行
  assert.match(csv, /^总建筑面积,400\.0,m2,,$/m)
  assert.match(csv, /^计容建筑面积,400\.0,m2,,$/m)
  assert.match(csv, /^建筑基底面积,300\.0,m2,,$/m)
  assert.match(csv, /^建筑密度,60\.0,%,50\.0,over$/m)
  assert.match(csv, /^容积率,0\.80,,3\.00,ok$/m)
  assert.match(csv, /^最高建筑高度,6\.0,m,5\.0,over$/m)
  assert.match(csv, /^建筑数量,2,栋,,$/m)
  assert.match(csv, /^净用地面积,500\.0,m2,,$/m)

  // 逗号/引号/竖线转义：整个字段用双引号包起来，内部引号写两遍。
  assert.match(csv, /^"分业态-办公,楼""B\|塔-总建筑面积",200\.0,m2,,$/m)
  assert.match(csv, /^"分业态-办公,楼""B\|塔-占比",50\.0,%,,$/m)
  // 没有需要转义的字段时不加引号。
  assert.match(csv, /^分业态-住宅-总建筑面积,200\.0,m2,,$/m)

  // 未绑定用地：值空、状态 unbound（不是 0）。
  const unbound = computeMetrics({
    buildings: [
      {
        id: 'b',
        height: 6000,
        footprint: [
          [0, 0],
          [10000, 0],
          [10000, 10000],
          [0, 10000],
        ],
      },
    ],
  })
  const unboundCsv = buildMetricsCsv(unbound)
  assert.match(unboundCsv, /^建筑密度,,%,,not-set$/m)
  assert.match(unboundCsv, /^容积率,,,,not-set$/m)
  assert.match(unboundCsv, /^净用地面积,,m2,,$/m)
  assert.doesNotMatch(unboundCsv, /^建筑密度,0/m)

  // csvCell 的 RFC 4180 口径
  assert.equal(csvCell('plain'), 'plain')
  assert.equal(csvCell('a,b'), '"a,b"')
  assert.equal(csvCell('a"b'), '"a""b"')
  assert.equal(csvCell('a\nb'), '"a\nb"')
  assert.equal(csvCell(null), '')
  assert.equal(csvCell(undefined), '')
})

test('HTML：自包含（无外链资源/脚本）+ 内联 CSS + 免责声明', () => {
  const snapshot = snapshotFromResult(baseResult(), { label: '方案 A', takenAt: 1_700_000_000_000 })
  const html = buildMetricsHtml(baseResult({ netArea: 500e6 }), {
    snapshots: [snapshot],
    comparison: compareMetrics(baseResult({ netArea: 500e6 }), snapshot),
    meta: META,
  })

  assert.match(html, /^<!doctype html>/)
  assert.match(html, /<html lang="zh-CN">/)
  assert.match(html, /<meta charset="utf-8">/)
  assert.match(html, /<style>/)
  // 自包含：没有外链图片/样式/脚本，也没有 http(s) 资源地址。
  assert.doesNotMatch(html, /<link\b/i)
  assert.doesNotMatch(html, /<script\b/i)
  assert.doesNotMatch(html, /<img\b/i)
  assert.doesNotMatch(html, /https?:\/\//i)
  assert.doesNotMatch(html, /url\(/i)
  // 免责声明出现在顶部与页脚。
  assert.equal(html.split(REPORT_DISCLAIMER).length - 1, 2)
  assert.match(html, /计算摘要，不替代报建\/审查/)
  // 关键数据与口径都在；超限行带红色语义类。
  assert.match(html, /容积率 FAR/)
  assert.match(html, /AABB 包围盒估算/)
  assert.match(html, /bio-metrics-report-over/)
  // 用户数据被转义：业态名里的 `"` 不会提前闭合属性/标签。
  assert.match(html, /办公,楼&quot;B\|塔/)
  assert.doesNotMatch(html, /办公,楼"B/)

  // 没有快照/对比时也是合法自包含文档。
  const minimal = buildMetricsHtml(baseResult(), { meta: META })
  assert.match(minimal, /^<!doctype html>/)
  assert.doesNotMatch(minimal, /## 对比/)
  assert.doesNotMatch(minimal, /https?:\/\//i)
})

test('compareMetrics：差值 = 当前 − 快照；null 参与时是 null（不是 0）', () => {
  const snapshot = snapshotFromResult(baseResult(), { label: '方案 A', takenAt: 1_700_000_000_000 })
  const current = baseResult({ netArea: 500e6 })
  const comparison = compareMetrics(current, snapshot)

  assert.equal(comparison.farDelta, 0.4)
  assert.equal(comparison.densityDelta, 0.3)
  assert.equal(comparison.grossAreaDelta, 0)
  assert.equal(comparison.countedAreaDelta, 0)
  assert.equal(comparison.maxHeightDelta, 0)
  assert.equal(comparison.buildingCountDelta, 0)
  assert.deepEqual(comparison.statusChange, { from: 'over', to: 'over' })
  assert.equal(comparison.previous.label, '方案 A')
  assert.equal(comparison.current.label, null)

  // 缺少净用地的一侧：FAR/密度 delta 是 null（渲染成 —，不是 0）。
  const noSite = computeMetrics({
    buildings: [
      {
        id: 'b',
        height: 6000,
        footprint: [
          [0, 0],
          [10000, 0],
          [10000, 10000],
          [0, 10000],
        ],
      },
    ],
  })
  const mixed = compareMetrics(noSite, snapshot)
  assert.equal(mixed.farDelta, null)
  assert.equal(mixed.densityDelta, null)
  assert.notEqual(mixed.farDelta, 0)
  assert.equal(mixed.grossAreaDelta, -200, '200 − 400 = −200 是真实差值，不是 null')
  // 反过来（快照 vs 当前）也是 null。
  const reversed = compareMetrics(snapshot, noSite)
  assert.equal(reversed.farDelta, null)

  // 两侧都不可用 → current/previous 是 null，delta 全 null。
  const none = compareMetrics(null, null)
  assert.equal(none.current, null)
  assert.equal(none.previous, null)
  assert.equal(none.farDelta, null)

  // comparisonRows 的渲染：缺值写 —，状态行差值恒 —。
  const rows = comparisonRows(mixed)
  assert.equal(rows.length, 6)
  assert.equal(rows[0].label, '容积率 FAR')
  assert.equal(rows[5].key, 'status')
  assert.equal(rows[5].deltaFormat, 'none')
  assert.equal(formatDelta(rows[0].delta, rows[0].deltaFormat), '—')
})

test('formatDelta：正负号、单位与 null → —', () => {
  assert.equal(formatDelta(null), '—')
  assert.equal(formatDelta(undefined), '—')
  assert.equal(formatDelta(0, 'far'), '0.00')
  assert.equal(formatDelta(0.2, 'far'), '+0.20')
  assert.equal(formatDelta(-0.2, 'far'), '-0.20')
  assert.equal(formatDelta(0.05, 'percent'), '+5.0%')
  assert.equal(formatDelta(-50, 'area'), '-50.0 m²')
  assert.equal(formatDelta(1.5, 'height'), '+1.5 m')
  assert.equal(formatDelta(2, 'integer'), '+2')
  assert.equal(formatDelta(1, 'none'), '—')
})

test('buildMetricsReport：格式分发、文件名（城市/日期/扩展名）、非法格式与结果', () => {
  const result = baseResult()
  const markdown = buildMetricsReport(result, { format: 'markdown', meta: META })
  assert.equal(markdown.ok, true)
  assert.equal(markdown.format, 'markdown')
  assert.equal(markdown.fileName, '经济技术指标-上海市-20261213.md')
  assert.equal(markdown.mime, 'text/markdown;charset=utf-8')
  assert.ok(markdown.bytes > 0)
  assert.match(markdown.text, /^# 经济技术指标表/)

  const csv = buildMetricsReport(result, { format: 'csv', meta: META })
  assert.equal(csv.ok, true)
  assert.equal(csv.fileName, '经济技术指标-上海市-20261213.csv')
  assert.equal(csv.text.split('\n')[0], 'metric,value,unit,limit,status')
  assert.doesNotMatch(csv.text, /^\ufeff/, '纯函数 CSV 不带 BOM（BOM 只在下载路径加）')

  const html = buildMetricsReport(result, { format: 'html', meta: META })
  assert.equal(html.ok, true)
  assert.equal(html.fileName, '经济技术指标-上海市-20261213.html')
  assert.match(html.text, /^<!doctype html>/)

  const unsupported = buildMetricsReport(result, { format: 'pdf', meta: META })
  assert.equal(unsupported.ok, false)
  assert.match(unsupported.reason, /不支持的导出格式/)
  assert.match(unsupported.reason, /markdown \/ csv \/ html/)

  const empty = buildMetricsReport(null, { format: 'markdown', meta: META })
  assert.equal(empty.ok, false)
  assert.match(empty.reason, /指标报表输入必须是引擎结果|指标报表/)

  // 文件名净化：城市里的路径分隔符不能拼出目录穿越。
  assert.equal(
    buildReportFileName({ format: 'markdown', cityName: '上海/市', generatedAt: META.generatedAt }),
    '经济技术指标-上海-市-20261213.md',
  )
  assert.equal(
    buildReportFileName({ format: 'csv', cityName: '', generatedAt: META.generatedAt }),
    '经济技术指标-未指定城市-20261213.csv',
  )
  // 不传 generatedAt 时用当天日期（只断言形状）。
  assert.match(buildReportFileName({ format: 'html' }), /^经济技术指标-未指定城市-\d{8}\.html$/)
})

test('normalizeMetricsInput / describeCaliber / escapeHtml：快照与结果同口径', () => {
  const result = baseResult()
  const snapshot = snapshotFromResult(result, { label: '方案 A', takenAt: 1_700_000_000_000 })

  const fromResult = normalizeMetricsInput(result)
  const fromSnapshot = normalizeMetricsInput(snapshot)
  assert.equal(fromResult.totals.grossArea, fromSnapshot.totals.grossArea)
  assert.equal(fromResult.site.far, fromSnapshot.site.far)
  assert.equal(fromSnapshot.label, '方案 A')
  assert.equal(fromSnapshot.takenAt, new Date(1_700_000_000_000).toISOString())
  assert.equal(normalizeMetricsInput(null), null)
  assert.equal(normalizeMetricsInput({ hello: 1 }), null)

  const caliber = describeCaliber(result)
  assert.equal(caliber.exact, false)
  assert.match(caliber.areaText, /估算/)
  assert.match(caliber.footprintText, /AABB/)
  assert.match(caliber.netAreaText, /场地/)
  assert.match(caliber.referenceFloorHeightText, /3000 mm/)

  assert.equal(escapeHtml('<a & "b">'), '&lt;a &amp; &quot;b&quot;&gt;')
})

test('downloadReport：Blob + <a download> 触发下载；CSV 带 BOM，缺 DOM/Blob/URL 时给可读原因', () => {
  const report = {
    fileName: '经济技术指标-上海市-20261213.csv',
    format: 'csv',
    mime: 'text/csv;charset=utf-8',
    text: 'metric,value\n总建筑面积,200.0\n',
  }
  const clicked = []
  const appended = []
  const revoked = []
  const blobs = []
  class FakeBlob {
    constructor(parts, options) {
      this.parts = parts
      this.type = options.type
      blobs.push(this)
    }
  }
  const anchor = {
    click() {
      clicked.push(this.download)
    },
    remove() {},
  }
  const fakeDocument = {
    body: { append: (node) => appended.push(node) },
    createElement(tagName) {
      assert.equal(tagName, 'a')
      return anchor
    },
  }
  const createdBlobs = []
  const fakeUrl = {
    createObjectURL(blob) {
      createdBlobs.push(blob)
      return `blob:fake-${createdBlobs.length}`
    },
    revokeObjectURL(url) {
      revoked.push(url)
    },
  }

  const outcome = downloadReport(report, {
    documentRef: fakeDocument,
    urlApi: fakeUrl,
    BlobCtor: FakeBlob,
    setTimeoutFn: (callback) => callback(),
  })
  assert.deepEqual(outcome, { ok: true, fileName: report.fileName })
  assert.deepEqual(clicked, [report.fileName])
  assert.equal(appended.length, 1)
  assert.equal(anchor.download, report.fileName)
  assert.equal(anchor.href, 'blob:fake-1')
  assert.equal(createdBlobs[0], blobs[0])
  assert.equal(anchor.hidden, true, '用 hidden 属性而不是内联 style（设计 token 检查）')
  // CSV 加 UTF-8 BOM，Markdown/HTML 不加。
  assert.equal(blobs[0].parts[0], `\ufeff${report.text}`)
  assert.equal(blobs[0].type, report.mime)
  assert.deepEqual(revoked, ['blob:fake-1'])

  const markdownOutcome = downloadReport(
    { ...report, format: 'markdown', fileName: 'x.md', text: '# x\n' },
    { documentRef: fakeDocument, urlApi: fakeUrl, BlobCtor: FakeBlob, setTimeoutFn: () => {} },
  )
  assert.equal(markdownOutcome.ok, true)
  assert.equal(blobs.at(-1).parts[0], '# x\n', 'Markdown 不加 BOM')

  // 降级：没有 DOM / Blob / createObjectURL 时都返回可读原因，不抛。
  const noDom = downloadReport(report, { documentRef: null })
  assert.equal(noDom.ok, false)
  assert.match(noDom.reason, /DOM/)
  assert.match(noDom.reason, /metrics\.export_report/)

  const noBlob = downloadReport(report, {
    documentRef: fakeDocument,
    urlApi: fakeUrl,
    BlobCtor: null,
  })
  assert.equal(noBlob.ok, false)
  assert.match(noBlob.reason, /Blob/)

  const noUrl = downloadReport(report, {
    documentRef: fakeDocument,
    urlApi: {},
    BlobCtor: FakeBlob,
  })
  assert.equal(noUrl.ok, false)
  assert.match(noUrl.reason, /createObjectURL/)

  // 报表缺失也给出可读原因。
  assert.equal(downloadReport(null).ok, false)
})
