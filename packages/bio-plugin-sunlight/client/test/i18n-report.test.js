/**
 * 日照报告导出的英文聚焦测试。
 *
 * 钉住：en-US 下 Markdown 标题/表头/正文/免责声明、文件名与城市/规范日名称
 * 都来自 catalog；CSV 固定表头与逐采样点数值不随语言变化；规范标签与判定
 * 原因在运行中切换语言后也能刷新（getter 读取当前 locale）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { getLocale, setLocale, t } from '../i18n.js'
import { createViewerState } from '../viewer-state.js'
import { judgeSunlightCompliance } from '../standards.js'
import {
  SUNLIGHT_REPORT_CSV_HEADER,
  buildSunlightReport,
  buildSunlightReportCsv,
  buildSunlightReportFileNames,
  buildSunlightReportMarkdown,
} from '../report.js'

const GENERATED_AT = new Date('2024-01-20T08:30:00.000Z')

function fixture(projectName = 'Demo project') {
  const state = createViewerState({
    cityId: 'beijing',
    latitude: 39.9,
    longitude: 116.4,
    trueNorthDeg: 15,
    year: 2024,
    month: 1,
    day: 20,
    climateZone: 'II',
  })
  const minutes = new Float32Array([240, 120, 60])
  const positions = new Float32Array([-10, -10, 0, 0, 0, 1000, 10, 10, 2000])
  const judgment = judgeSunlightCompliance({
    minutesPerSample: minutes,
    windowMinutes: 480,
    dateType: 'major-cold',
    climateZone: 'II',
    stepMinutes: 10,
    month: 1,
    day: 20,
  })
  const result = {
    mode: 'inline',
    minutes,
    positions,
    windowMinutes: 480,
    startMinutes: 480,
    endMinutes: 960,
    stepMinutes: 10,
    sunDirectionCount: 48,
    stats: { sampleCount: 3, mean: 140, min: 60, max: 240 },
    occluderBodyCount: 2,
    lengthUnit: 'mm',
  }
  return { state: state.get(), result, judgment, generatedAt: GENERATED_AT, projectName }
}

function cjkOf(text) {
  return [...new Set(text.match(/[\u4e00-\u9fff]/g) ?? [])].join('')
}

test('sunlight 报告：en-US 的标题/表头/正文/免责声明/文件名与数值', () => {
  const previous = getLocale()
  try {
    setLocale('zh-CN')
    const zhInput = fixture('演示项目')
    const zhCsv = buildSunlightReportCsv({
      positions: zhInput.result.positions,
      minutes: zhInput.result.minutes,
      judgment: zhInput.judgment,
    })
    const zhNames = buildSunlightReportFileNames({ state: zhInput.state })
    assert.equal(zhNames.csv, '日照分析报告-北京-2024-01-20.csv')

    setLocale('en-US')
    const input = fixture()
    const markdown = buildSunlightReportMarkdown(input)
    const report = buildSunlightReport(input)

    assert.equal(cjkOf(markdown), '', '英文报告不应残留中文')
    assert.match(markdown, /^# Sunlight Analysis Report$/m)
    assert.match(markdown, /^## 1\. Project and site$/m)
    assert.match(markdown, /\| Project \| Demo project \|/)
    assert.match(markdown, /\| City \| Beijing \|/)
    assert.match(markdown, /\| Analysis day \| 2024-01-20 \(Major Cold\) \|/)
    assert.match(markdown, /\| Mean accumulated sunlight \| 140\.0 min \(2\.3 h\) \|/)
    assert.match(markdown, /\| Threshold \| 2\.0 h \(120 min\) \|/)
    assert.match(markdown, /\| Verdict \| Non-compliant \|/)
    assert.match(markdown, /\| Compliant \/ non-compliant \| 2 \/ 1 \|/)
    assert.match(markdown, /GB 50180-2018 4\.0\.9: Climate zones I, II, III, VII · Major Cold ≥ 2 h;/)
    assert.match(markdown, /Within the 08:00–16:00 window on 2024-01-20, 1 \/ 3 sample points/)
    assert.match(markdown, /See compliant=0 rows in the CSV/)
    assert.match(markdown, /^- Generated: 2024-01-20T08:30:00\.000Z$/m)
    const disclaimer = t('sunlight.this-report-is-a-calculation-summary-and-does')
    assert.match(markdown, /This report is a calculation summary and does not replace construction-drawing review/)
    assert.equal(markdown.split(disclaimer).length - 1, 2)
    assert.equal(report.disclaimer, disclaimer)
    assert.equal(report.filenames.base, 'Sunlight-report-Beijing-2024-01-20')
    assert.equal(report.filenames.markdown, 'Sunlight-report-Beijing-2024-01-20.md')
    assert.equal(report.filenames.csv, 'Sunlight-report-Beijing-2024-01-20.csv')

    // CSV 表头、列序与逐采样点数值不随语言变化。
    assert.equal(SUNLIGHT_REPORT_CSV_HEADER, 'x,y,z,minutes,compliant')
    assert.equal(report.csv, zhCsv)
    assert.equal(report.csv.split('\n')[0], 'x,y,z,minutes,compliant')
  } finally {
    setLocale(previous)
  }
})

test('sunlight 报告：en-US 自定义城市与数据不足的降级文案', () => {
  const previous = getLocale()
  try {
    setLocale('en-US')
    const state = createViewerState({ cityId: 'custom', latitude: -33.86, longitude: 151.2 })
    const insufficient = judgeSunlightCompliance({
      minutesPerSample: new Float32Array(0),
      windowMinutes: 480,
      dateType: 'major-cold',
      climateZone: 'II',
    })
    const input = { ...fixture(), state: state.get(), judgment: insufficient }
    const markdown = buildSunlightReportMarkdown(input)
    assert.equal(cjkOf(markdown), '')
    assert.match(markdown, /\| City \| Custom \|/)
    assert.match(markdown, /\| Verdict \| Insufficient data \(not judged\) \|/)
    assert.match(markdown, /\| Not-judged reason \|/)
    assert.match(markdown, /did not produce a usable code judgment: No sample points/)
    const names = buildSunlightReportFileNames(input)
    assert.equal(names.base, 'Sunlight-report-Custom-2024-12-21')

    // 运行中切回中文：标准日名称/标签与新生成报告恢复中文（getter 读取当前 locale）。
    setLocale('zh-CN')
    const zhNames = buildSunlightReportFileNames({ state: fixture().state })
    assert.equal(zhNames.base, '日照分析报告-北京-2024-01-20')
  } finally {
    setLocale(previous)
  }
})
