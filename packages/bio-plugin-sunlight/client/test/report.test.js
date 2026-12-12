/**
 * 日照报告导出（`client/report.js`）的测试（M3）。
 *
 * 钉住三件事：
 *
 *  1. Markdown 必须包含报告要交代的全部字段（项目/城市/经纬度/真北/计算日/
 *     有效时间带/步长/采样点数/遮挡体/平均·最小·最大/判定与达标率/结论 +
 *     免责声明）；
 *  2. CSV 行数 = 采样点数 + 1（表头），列序固定 `x,y,z,minutes,compliant`；
 *  3. **不重算**：判定来自调用方传入的 `judgment` 对象。故意传一个与气候区
 *     不一致的判定（阈值 180）时，报告跟着它走（3.0 h、compliant 翻转），
 *     而不是按 state 里的 Ⅱ 区重新算成 2 h。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SUNLIGHT_REPORT_CSV_HEADER,
  SUNLIGHT_REPORT_DISCLAIMER,
  buildSunlightReport,
  buildSunlightReportCsv,
  buildSunlightReportFileNames,
  buildSunlightReportMarkdown,
} from '../report.js'
import { judgeSunlightCompliance } from '../standards.js'
import { createViewerState } from '../viewer-state.js'

const GENERATED_AT = new Date('2024-01-20T08:30:00.000Z')

/** 一次真实运行结果的形状（与 `analysis-session.js` 的 record.result 对齐）。 */
function fixture(overrides = {}) {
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
  const positions = new Float32Array([
    -10, -10, 0,
    0, 0, 1000,
    10, 10, 2000,
  ])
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
    aboveHorizonCount: 40,
    stats: { sampleCount: 3, mean: 140, min: 60, max: 240 },
    occluderBodyCount: 2,
    lengthUnit: 'mm',
  }
  return {
    state: state.get(),
    result,
    judgment,
    generatedAt: GENERATED_AT,
    projectName: '演示项目',
    ...overrides,
  }
}

test('Markdown：关键字段齐全（项目/城市/经纬度/真北/计算日/时间带/步长/采样点/遮挡体/统计/判定/结论）', () => {
  const input = fixture()
  const markdown = buildSunlightReportMarkdown(input)

  for (const expected of [
    '# 日照分析报告',
    '演示项目',
    '北京',
    '39.9000',
    '116.4000',
    '15.00',
    '2024-01-20',
    '大寒日',
    '8:00–16:00',
    '480 分钟',
    '10 分钟',
    '48',
    '3',
    '2 个网格（bodyId）',
    'inline',
    '140.0',
    '60.0',
    '240.0',
    'GB 50180-2018 4.0.9',
    'Ⅰ、Ⅱ、Ⅲ、Ⅶ 气候区·大寒日 ≥ 2 h',
    '2.0 h（120 分钟）',
    '66.7%',
    '不达标',
    'mm',
    '2024-01-20T08:30:00.000Z',
  ]) {
    assert.ok(markdown.includes(expected), `报告应包含「${expected}」`)
  }

  // 免责声明必须出现（正文开头与说明各一次）。
  const disclaimerCount = markdown.split(SUNLIGHT_REPORT_DISCLAIMER).length - 1
  assert.equal(disclaimerCount, 2)
  assert.match(markdown, /不替代施工图审查/)
  // 报告要如实交代时间带口径（当地民用时 vs 真太阳时）。
  assert.match(markdown, /当地民用时/)
  assert.match(markdown, /真太阳时/)
  // 结论段落也提到不达标点位数。
  assert.match(markdown, /1 \/ 3/)
})

test('CSV：行数 = 采样点数 + 表头，列序固定', () => {
  const input = fixture()
  const csv = buildSunlightReportCsv({
    positions: input.result.positions,
    minutes: input.result.minutes,
    judgment: input.judgment,
  })
  const lines = csv.trimEnd().split('\n')
  assert.equal(lines.length, input.result.minutes.length + 1)
  assert.equal(lines[0], SUNLIGHT_REPORT_CSV_HEADER)
  assert.equal(lines[0], 'x,y,z,minutes,compliant')
  assert.deepEqual(lines.slice(1), [
    '-10.000,-10.000,0.000,240.0,1',
    '0.000,0.000,1000.000,120.0,1',
    '10.000,10.000,2000.000,60.0,0',
  ])
  assert.ok(csv.endsWith('\n'), 'CSV 以换行结尾（便于追加/拼接）')
  // 判定不可用时 compliant 列留空，而不是写 0（0 会被读成"已判不达标"）。
  const noJudgment = buildSunlightReportCsv({
    positions: input.result.positions,
    minutes: input.result.minutes,
    judgment: null,
  })
  assert.equal(noJudgment.trimEnd().split('\n')[3], '10.000,10.000,2000.000,60.0,')
})

test('不重算：报告跟随传入的 judgment（阈值 3 h 时 compliant 翻转）', () => {
  const input = fixture()
  // 故意给一个"Ⅳ 区 3 h"的判定（与 state 的 Ⅱ 区矛盾），验证报告不自己重算。
  const foreignJudgment = judgeSunlightCompliance({
    minutesPerSample: input.result.minutes,
    windowMinutes: 480,
    dateType: 'major-cold',
    climateZone: 'IV',
    stepMinutes: 10,
    month: 1,
    day: 20,
  })
  assert.equal(foreignJudgment.thresholdMinutes, 180)
  const markdown = buildSunlightReportMarkdown({ ...input, judgment: foreignJudgment })
  assert.ok(markdown.includes('3.0 h（180 分钟）'))
  assert.ok(markdown.includes('Ⅳ 气候区·大寒日 ≥ 3 h'))
  assert.equal(markdown.includes('2.0 h（120 分钟）'), false)

  const csv = buildSunlightReportCsv({
    positions: input.result.positions,
    minutes: input.result.minutes,
    judgment: foreignJudgment,
  })
  assert.deepEqual(csv.trimEnd().split('\n').slice(1), [
    '-10.000,-10.000,0.000,240.0,1',
    '0.000,0.000,1000.000,120.0,0',
    '10.000,10.000,2000.000,60.0,0',
  ])
})

test('数据不足：报告写"未判定"与原因，不编造阈值/达标率', () => {
  const input = fixture()
  const insufficient = judgeSunlightCompliance({
    minutesPerSample: new Float32Array(0),
    windowMinutes: 480,
    dateType: 'major-cold',
    climateZone: 'II',
  })
  const markdown = buildSunlightReportMarkdown({ ...input, judgment: insufficient })
  assert.match(markdown, /数据不足（未判定）/)
  assert.match(markdown, /未判定原因/)
  assert.match(markdown, /没有采样点/)
  assert.match(markdown, /未形成可用的规范判定/)
  assert.equal(markdown.includes('达标率 0.0%'), false)
})

test('文件名带城市与计算日；buildSunlightReport 一次给出 md/csv/文件名', () => {
  const names = buildSunlightReportFileNames({ state: fixture().state })
  assert.equal(names.base, '日照分析报告-北京-2024-01-20')
  assert.equal(names.markdown, '日照分析报告-北京-2024-01-20.md')
  assert.equal(names.csv, '日照分析报告-北京-2024-01-20.csv')

  const report = buildSunlightReport(fixture())
  assert.equal(report.disclaimer, SUNLIGHT_REPORT_DISCLAIMER)
  assert.equal(report.filenames.csv, '日照分析报告-北京-2024-01-20.csv')
  assert.match(report.markdown, /^# 日照分析报告/)
  assert.equal(report.csv.split('\n').length - 2, 3)
})

test('自定义经纬度：城市写「自定义」，文件名回退「未命名」而不是编一个城市名', () => {
  const state = createViewerState({ cityId: 'custom', latitude: -33.86, longitude: 151.2 })
  const names = buildSunlightReportFileNames({ state: state.get() })
  assert.equal(names.base, '日照分析报告-自定义-2024-12-21')
  const markdown = buildSunlightReportMarkdown({
    ...fixture(),
    state: state.get(),
    judgment: null,
  })
  assert.ok(markdown.includes('| 城市 | 自定义 |'))
  assert.ok(markdown.includes('| 阈值 | — |'))
})

test('坏输入：缺 positions/minutes 直接抛错（不静默导出一份空报告）', () => {
  assert.throws(() => buildSunlightReport({}), TypeError)
  assert.throws(
    () => buildSunlightReport({ state: fixture().state, result: { minutes: new Float32Array(0) } }),
    TypeError,
  )
  assert.throws(
    () =>
      buildSunlightReportCsv({
        positions: new Float32Array([0, 0, 0, 0, 0, 0]),
        minutes: new Float32Array([1]),
      }),
    RangeError,
  )
})
