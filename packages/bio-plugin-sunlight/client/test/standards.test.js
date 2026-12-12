/**
 * 规范判定（`client/standards.js`）的测试（M3）。
 *
 * 钉住 GB 50180-2018 4.0.9 的口径与"不知道就不判"的三态语义：
 *
 *  - 三档阈值：Ⅰ/Ⅱ/Ⅲ/Ⅶ 大寒日 120 min、Ⅳ 大寒日 180 min、Ⅴ/Ⅵ 冬至日 60 min；
 *  - 老年人居住建筑：冬至日 120 min，且**不自动套用**（大寒日给老年人标准 → 不判）；
 *  - 边界：`minutes === threshold` 算达标（≥），差 1 分钟算不达标；
 *  - 空数据 / 窗口与判定日不匹配 / 区划与判定日不匹配 → `insufficient-data`，
 *    阈值与达标率都是 null（不静默按达标处理）；
 *  - 非有限分钟数计入分母并记为不达标；
 *  - 连续日照：`[1,1,0,1,1,1]` 最长 3 个步长（不能由累计值反推）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SUNLIGHT_CLIMATE_ZONES,
  SUNLIGHT_ELDERLY_RULE,
  SUNLIGHT_JUDGMENT_DAYS,
  SUNLIGHT_THRESHOLD_RULES,
  judgeSunlightCompliance,
  judgmentDateTypeOf,
  longestHitRunSteps,
  maxContinuousMinutes,
  normalizeClimateZone,
  resolveSunlightThreshold,
  sunlightVerdictText,
} from '../standards.js'

const MAJOR_COLD_WINDOW = 480
const WINTER_SOLSTICE_WINDOW = 360

/** 判定输入的最小构造器（缺省北京 Ⅱ 区、大寒日）。 */
function judge(overrides = {}) {
  return judgeSunlightCompliance({
    minutesPerSample: [120, 120],
    windowMinutes: MAJOR_COLD_WINDOW,
    dateType: 'major-cold',
    climateZone: 'II',
    ...overrides,
  })
}

test('三档阈值：Ⅰ/Ⅱ/Ⅲ/Ⅶ 大寒日 120、Ⅳ 大寒日 180、Ⅴ/Ⅵ 冬至日 60（分钟）', () => {
  for (const zone of ['I', 'II', 'III', 'VII']) {
    const resolved = resolveSunlightThreshold({ climateZone: zone, dateType: 'major-cold' })
    assert.equal(resolved.ok, true, `${zone} 应能解析`)
    assert.equal(resolved.thresholdMinutes, 120)
    assert.equal(resolved.dateType, 'major-cold')
    assert.equal(resolved.day.startMinutes, 8 * 60)
    assert.equal(resolved.day.endMinutes, 16 * 60)
    assert.match(resolved.label, /2 h/)
  }
  const zone4 = resolveSunlightThreshold({ climateZone: 'IV', dateType: 'major-cold' })
  assert.equal(zone4.ok, true)
  assert.equal(zone4.thresholdMinutes, 180)
  assert.equal(zone4.day.label ?? zone4.day.windowLabel, '8:00–16:00')

  for (const zone of ['V', 'VI']) {
    const resolved = resolveSunlightThreshold({ climateZone: zone, dateType: 'winter-solstice' })
    assert.equal(resolved.ok, true, `${zone} 应能解析`)
    assert.equal(resolved.thresholdMinutes, 60)
    assert.equal(resolved.day.startMinutes, 9 * 60)
    assert.equal(resolved.day.endMinutes, 15 * 60)
    assert.equal(resolved.day.name, '冬至日')
  }

  // 数据表与函数结果一致（改口径只改表，不允许两套数字）。
  assert.equal(SUNLIGHT_THRESHOLD_RULES.length, 3)
  assert.equal(SUNLIGHT_ELDERLY_RULE.thresholdMinutes, 120)
  assert.deepEqual(SUNLIGHT_CLIMATE_ZONES, ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'])
  assert.equal(SUNLIGHT_JUDGMENT_DAYS['major-cold'].name, '大寒日')
  assert.equal(SUNLIGHT_JUDGMENT_DAYS['winter-solstice'].name, '冬至日')
})

test('边界：minutes === threshold 算达标（≥），差 1 分钟算不达标', () => {
  const exactly = judge({ minutesPerSample: [120, 480, 200] })
  assert.equal(exactly.verdict, 'pass')
  assert.equal(exactly.compliantCount, 3)
  assert.equal(exactly.nonCompliantCount, 0)
  assert.equal(exactly.complianceRate, 1)
  assert.deepEqual(exactly.nonCompliantSampleIndices, [])
  assert.equal(exactly.worstMinutes, 120)

  const oneBelow = judge({ minutesPerSample: [120, 119.999, 480] })
  assert.equal(oneBelow.verdict, 'fail')
  assert.equal(oneBelow.compliantCount, 2)
  assert.equal(oneBelow.nonCompliantCount, 1)
  assert.deepEqual(oneBelow.nonCompliantSampleIndices, [1])
  assert.equal(oneBelow.worstMinutes, 119.999)
  assert.equal(sunlightVerdictText(oneBelow), '不达标：1 / 3 个采样点累计日照 < 2 h')

  // Ⅳ 区 3 h（180）边界。
  const zone4 = judge({ minutesPerSample: [180, 179], climateZone: 'IV' })
  assert.equal(zone4.verdict, 'fail')
  assert.equal(zone4.thresholdMinutes, 180)
  assert.deepEqual(zone4.nonCompliantSampleIndices, [1])

  // Ⅴ 区冬至日 1 h（60）边界：窗口必须是冬至日的 6 h。
  const zone5 = judgeSunlightCompliance({
    minutesPerSample: [60, 59],
    windowMinutes: WINTER_SOLSTICE_WINDOW,
    dateType: 'winter-solstice',
    climateZone: 'V',
  })
  assert.equal(zone5.thresholdMinutes, 60)
  assert.deepEqual(zone5.nonCompliantSampleIndices, [1])
})

test('空数据 → insufficient-data（阈值/达标率 null，不按达标处理）', () => {
  for (const minutesPerSample of [[], new Float32Array(0)]) {
    const judgment = judge({ minutesPerSample })
    assert.equal(judgment.verdict, 'insufficient-data')
    assert.equal(judgment.thresholdMinutes, null)
    assert.equal(judgment.complianceRate, null)
    assert.equal(judgment.totalCount, 0)
    assert.equal(judgment.worstMinutes, null)
    assert.match(judgment.reason, /没有采样点/)
  }
  // 请求体本身不是数组：同样不判，而不是当成 0 个点"全部达标"。
  assert.equal(judge({ minutesPerSample: null }).verdict, 'insufficient-data')
  assert.equal(judge({ minutesPerSample: 'abc' }).verdict, 'insufficient-data')
})

test('窗口与判定日不匹配 → insufficient-data（6 h 窗口不套大寒日阈值）', () => {
  const judgment = judge({
    minutesPerSample: [300],
    windowMinutes: WINTER_SOLSTICE_WINDOW,
    climateZone: 'II',
    dateType: 'major-cold',
  })
  assert.equal(judgment.verdict, 'insufficient-data')
  assert.match(judgment.reason, /不一致/)
  assert.equal(judgment.thresholdMinutes, null)
  // 冬至日却给 8 h 窗口，同样拒绝。
  const reversed = judge({
    minutesPerSample: [60],
    windowMinutes: MAJOR_COLD_WINDOW,
    dateType: 'winter-solstice',
    climateZone: 'V',
  })
  assert.equal(reversed.verdict, 'insufficient-data')
})

test('区划与判定日不匹配 → insufficient-data（Ⅳ 区不能用冬至日套 3 h）', () => {
  const judgment = judge({
    minutesPerSample: [360],
    windowMinutes: WINTER_SOLSTICE_WINDOW,
    dateType: 'winter-solstice',
    climateZone: 'IV',
  })
  assert.equal(judgment.verdict, 'insufficient-data')
  assert.match(judgment.reason, /大寒日/)
  // 反过来：Ⅴ 区按大寒日判 → 不判。
  const reversed = judge({
    minutesPerSample: [480],
    climateZone: 'V',
    dateType: 'major-cold',
  })
  assert.equal(reversed.verdict, 'insufficient-data')
  assert.match(reversed.reason, /冬至日/)
})

test('老年人居住建筑：冬至日 120 分钟；大寒日给老年人标准 → 不判（不自动套用）', () => {
  const elderly = judgeSunlightCompliance({
    minutesPerSample: [120, 119],
    windowMinutes: WINTER_SOLSTICE_WINDOW,
    dateType: 'winter-solstice',
    climateZone: 'II',
    isElderly: true,
  })
  assert.equal(elderly.thresholdMinutes, 120)
  assert.equal(elderly.isElderly, true)
  assert.equal(elderly.verdict, 'fail')
  assert.deepEqual(elderly.nonCompliantSampleIndices, [1])
  assert.match(elderly.basis, /老年人居住建筑/)

  const wrongDay = judgeSunlightCompliance({
    minutesPerSample: [480],
    windowMinutes: MAJOR_COLD_WINDOW,
    dateType: 'major-cold',
    climateZone: 'II',
    isElderly: true,
  })
  assert.equal(wrongDay.verdict, 'insufficient-data')
  assert.match(wrongDay.reason, /冬至日/)

  // "不自动套用"：同一份数据，isElderly 缺省/false 时按气候区阈值判。
  const notElderly = judgeSunlightCompliance({
    minutesPerSample: [130],
    windowMinutes: MAJOR_COLD_WINDOW,
    dateType: 'major-cold',
    climateZone: 'II',
  })
  assert.equal(notElderly.isElderly, false)
  assert.equal(notElderly.thresholdMinutes, 120)
  assert.equal(notElderly.verdict, 'pass')
})

test('非有限分钟数：计入分母、记为不达标、单独计 invalidCount', () => {
  const judgment = judge({ minutesPerSample: [240, Number.NaN, 480, Infinity] })
  assert.equal(judgment.totalCount, 4)
  assert.equal(judgment.invalidCount, 2)
  assert.equal(judgment.compliantCount, 2)
  assert.equal(judgment.complianceRate, 0.5)
  assert.deepEqual(judgment.nonCompliantSampleIndices, [1, 3])
  assert.equal(judgment.verdict, 'fail')
  assert.equal(judgment.worstMinutes, 240, '最不利值只看有限值')
})

test('连续日照：布尔序列 [1,1,0,1,1,1] → 最长 3 个步长（不能用累计值反推）', () => {
  const series = [1, 1, 0, 1, 1, 1]
  assert.equal(longestHitRunSteps(series), 3)
  // 累计（5 步）与最长连续（3 步）不同：这正是要单独记录命中序列的原因。
  const accumulated = series.reduce((sum, hit) => sum + hit, 0)
  assert.equal(accumulated, 5)
  assert.notEqual(longestHitRunSteps(series), accumulated)

  const hits = new Uint8Array([...series, 1, 1, 1, 1, 0, 1])
  const sunCount = 6
  assert.equal(
    maxContinuousMinutes({ hits, sunCount, sampleIndex: 0, stepMinutes: 10 }),
    30,
  )
  assert.equal(
    maxContinuousMinutes({ hits, sunCount, sampleIndex: 1, stepMinutes: 10 }),
    40,
    '第二个采样点是 [1,1,1,1,0,1] → 4 个步长',
  )
  assert.equal(longestHitRunSteps([0, 0, 0]), 0)
  assert.equal(longestHitRunSteps([]), 0)
  assert.equal(maxContinuousMinutes({ hits, sunCount, sampleIndex: 2, stepMinutes: 10 }), 0)
  assert.equal(maxContinuousMinutes({ hits: [], sunCount, sampleIndex: 0, stepMinutes: 10 }), 0)
})

test('气候区划输入容忍 Ⅱ/ii/II 与两侧空白；无法识别时给可读原因', () => {
  assert.equal(normalizeClimateZone('II'), 'II')
  assert.equal(normalizeClimateZone('ii'), 'II')
  assert.equal(normalizeClimateZone(' Ⅳ '), 'IV', '全角罗马数字应被接受')
  assert.equal(normalizeClimateZone('Ⅱ'), 'II')
  assert.equal(normalizeClimateZone('X'), null)
  assert.equal(normalizeClimateZone(null), null)

  const judgment = judge({ climateZone: 'X' })
  assert.equal(judgment.verdict, 'insufficient-data')
  assert.match(judgment.reason, /建筑气候区划无法识别/)
})

test('判定日一致性：给了 month/day 但不是判定日 → insufficient-data', () => {
  const judgment = judge({ minutesPerSample: [240], month: 6, day: 21 })
  assert.equal(judgment.verdict, 'insufficient-data')
  assert.match(judgment.reason, /不是大寒日/)
  // 日期对得上（1-20）就正常判。
  const ok = judge({ minutesPerSample: [240], month: 1, day: 20 })
  assert.equal(ok.verdict, 'pass')

  assert.equal(judgmentDateTypeOf(1, 20), 'major-cold')
  assert.equal(judgmentDateTypeOf(12, 21), 'winter-solstice')
  assert.equal(judgmentDateTypeOf(6, 21), null)
})

test('判定结论文字：三态措辞不同，且带阈值', () => {
  const pass = judge({ minutesPerSample: [240] })
  assert.match(sunlightVerdictText(pass), /^达标：全部 1 个采样点/)
  const fail = judge({ minutesPerSample: [60] })
  assert.match(sunlightVerdictText(fail), /^不达标：1 \/ 1/)
  const insufficient = judge({ minutesPerSample: [] })
  assert.match(sunlightVerdictText(insufficient), /^数据不足，无法判定/)
  assert.equal(sunlightVerdictText(null), '—')
})
