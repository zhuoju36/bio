/**
 * 日照**规范判定**（M3，[ADR-0064](../../../docs/adr/0064-arch-scheme-sunlight-analysis.md) M3）。
 *
 * 纯函数：不碰 DOM、不 import three、不读时钟。输入是 M2 算出来的逐采样点
 * 有效日照分钟数与判定条件，输出"是否达标 + 达标率 + 不达标采样点"。
 *
 * ## 规范口径（GB 50180-2018 第 4.0.9 条）
 *
 * 引用条款：**GB 50180-2018《城市居住区规划设计标准》第 4.0.9 条
 * 「住宅建筑日照标准」**。本文实现该条表格里的以下口径（与 ADR-0064 M3
 * 任务书一致，逐项写清，不做延伸解释）：
 *
 * | 建筑气候区划 | 日照标准日 | 日照时数 | 有效日照时间带（当地真太阳时） |
 * |---|---|---|---|
 * | Ⅰ、Ⅱ、Ⅲ、Ⅶ 气候区 | 大寒日 | ≥ 2 h（120 min） | 8:00–16:00 |
 * | Ⅳ 气候区 | 大寒日 | ≥ 3 h（180 min） | 8:00–16:00 |
 * | Ⅴ、Ⅵ 气候区 | 冬至日 | ≥ 1 h（60 min） | 9:00–15:00 |
 *
 * 另有**老年人居住建筑**一项：**冬至日 ≥ 2 h（120 min）**。它在本模块里是
 * **单独选项**（`isElderly: true`），**不会**按气候区自动套用——是否需要按
 * 老年人标准判定，取决于项目性质与当地规划要求，工具不替使用者做这个决定。
 * 4.0.9 的主体表只规定住宅建筑，老年人标准来自该条条文说明与老年人居住
 * 建筑相关标准的衔接；本模块只实现"当用户选择老年人标准时"的阈值与判定日。
 *
 * **不建模的部分（见已知限制）**：4.0.9 的表格还按"城区常住人口"分档、
 * 计算起点为"底层窗台面"（距室内地坪 0.9 m 高的外墙位置）。本工具既不
 * 区分人口档、也不从窗台面起算，采样点来自三维场景顶点（`analysis/sampling.js`）。
 * 因此判定结论是**对当前采样点集合**的判定，不是对"某套住宅的某扇窗"的判定。
 *
 * ## 时间带口径（必须说清，不能含糊）
 *
 * GB 50180 的"有效日照时间带"以**当地真太阳时**表示（8:00–16:00 / 9:00–15:00）。
 * 本实现（M1 起一以贯之）把时间窗解释为**当地民用时**：`sun-samples.js` 用
 * `Date.UTC(year, month-1, day) - timeZoneOffsetMinutes * 60000 + 分钟数 *
 * 60000` 得到绝对时刻，`timeZoneOffsetMinutes` 是当地时区相对 UTC 的偏移
 * （北京 = +480）。它与真太阳时的差 = **均时差 + (当地经度 − 时区中央经线)/15°**，
 * 在中国的典型城市可到 ±30 分钟量级。
 *
 * 也就是说：本模块判定的是"**当地民用时** 8:00–16:00 内的累计日照是否达到
 * 规范时长"。这是一个**已声明**的近似口径，与 M1 的实时阴影、M2 的云图完全
 * 同源；M3 不偷偷改成真太阳时（那会让屏幕摘要与历史验收结果对不上）。若
 * 需要严格真太阳时口径，应在时间窗输入侧做经度/均时差修正后重新执行分析，
 * 而不是在判定层偷偷加减分钟数。
 *
 * ## 边界（刻意选择）
 *
 * - **`minutes === threshold` 算达标**（规范写的是"≥"），不放 epsilon：分钟数
 *   是 `步长 × 命中时刻数` 的整数倍，float32 在 2²⁴ 以内是精确的；
 * - **数据为空**（没有采样点/全为非有限分钟数）→ `insufficient-data`，
 *   `thresholdMinutes`/`complianceRate` 都为 `null`，**不按达标处理**；
 * - **窗口与判定日不匹配**（大寒日却给了 6 h 窗口、冬至日却给了 8 h 窗口）
 *   → `insufficient-data`。8 h 窗口判大寒日阈值会把 16:00 后的日照算进去，
 *   这不是"多算一点"，而是换了口径，不能默认接受；
 * - **区划与判定日不匹配**（例如 Ⅳ 区却按冬至日算）→ `insufficient-data`：
 *   规范给 Ⅳ 区定的是大寒日，用冬至日的结果去套 3 h 阈值是伪造结论；
 * - 非有限分钟数（NaN/Infinity）计入 `totalCount` 并记为**不达标**
 *   （同时计入 `invalidCount`），不悄悄从分母里去掉——分母变小会让达标率
 *   看起来更好。
 *
 * ## 连续 vs 累计
 *
 * 规范里"日照时数"是**累计**（窗内有效时刻之和，M2 的 `minutes`），但工程
 * 讨论里常问"最长连续日照"（连续遮挡是否超过某段）。两者不能互相反推：
 * `[1,1,0,1,1,1]` 累计 5 步、最长连续 3 步；只知道累计值永远算不出连续段。
 * 因此 `maxContinuousMinutes()` 的输入是 **M2 逐时刻命中结果的布尔序列**
 * （`accumulate.js` 的 `recordHits` 输出，Uint8Array，1 = 该时刻有日照），
 * 而不是分钟数。
 */

import { t } from './i18n.js'
/** 建筑气候区划（罗马数字，与 GB 50180-2018 4.0.9 表格同一套）。 */
export const SUNLIGHT_CLIMATE_ZONES = Object.freeze(['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'])

/** 规范判定日（GB 50180-2018 4.0.9 的两个标准日）。 */
export const SUNLIGHT_JUDGMENT_DAYS = Object.freeze({
  'major-cold': Object.freeze({
    id: 'major-cold',
    get name() {
      return t('sunlight.major-cold')
    },
    month: 1,
    day: 20,
    startMinutes: 8 * 60,
    endMinutes: 16 * 60,
    windowLabel: '8:00–16:00',
  }),
  'winter-solstice': Object.freeze({
    id: 'winter-solstice',
    get name() {
      return t('sunlight.winter-solstice')
    },
    month: 12,
    day: 21,
    startMinutes: 9 * 60,
    endMinutes: 15 * 60,
    windowLabel: '9:00–15:00',
  }),
})

/** 判定日 id 白名单（校验用）。 */
export const SUNLIGHT_JUDGMENT_DATE_TYPES = Object.freeze(
  Object.keys(SUNLIGHT_JUDGMENT_DAYS),
)

/**
 * GB 50180-2018 4.0.9 的阈值表（住宅建筑；不区分城区常住人口档）。
 *
 * 每行是一条规则：`zones` 命中哪个区划、`dateType` 是规范判定日、
 * `thresholdMinutes` 是"≥"的分钟数。表是**数据**而不是 if 分支，判定函数
 * 只做查表 + 一致性校验，改口径只改这张表。
 */
export const SUNLIGHT_THRESHOLD_RULES = Object.freeze([
  Object.freeze({
    id: 'gb50180-4.0.9-residential-cold',
    zones: Object.freeze(['I', 'II', 'III', 'VII']),
    dateType: 'major-cold',
    thresholdMinutes: 120,
    get label() {
      return t('sunlight.climate-zones-i-ii-iii-vii-major-cold-2-h')
    },
  }),
  Object.freeze({
    id: 'gb50180-4.0.9-residential-hot-summer',
    zones: Object.freeze(['IV']),
    dateType: 'major-cold',
    thresholdMinutes: 180,
    get label() {
      return t('sunlight.climate-zone-iv-major-cold-3-h')
    },
  }),
  Object.freeze({
    id: 'gb50180-4.0.9-residential-mild',
    zones: Object.freeze(['V', 'VI']),
    dateType: 'winter-solstice',
    thresholdMinutes: 60,
    get label() {
      return t('sunlight.climate-zones-v-vi-winter-solstice-1-h')
    },
  }),
])

/** 老年人居住建筑：冬至日 ≥ 2 h（单独选项，不按气候区自动套用）。 */
export const SUNLIGHT_ELDERLY_RULE = Object.freeze({
  id: 'gb50180-4.0.9-elderly',
  dateType: 'winter-solstice',
  thresholdMinutes: 120,
  get label() {
    return t('sunlight.elderly-residential-buildings-winter-solstice-2')
  },
})

/** 判定结论常量（三态；不把"不知道"折成 pass/fail）。 */
export const SUNLIGHT_VERDICTS = Object.freeze({
  pass: 'pass',
  fail: 'fail',
  insufficient: 'insufficient-data',
})

/**
 * 规范化区划输入：接受 `'II'`、`'ii'`、`'Ⅱ'`（罗马数字 U+2160 起）与两侧空白。
 *
 * 为什么容忍这些写法：AI 与用户都可能输入全角罗马数字或小写；把 `'Ⅱ'`
 * 当成非法输入再报"区划未知"是没必要的摩擦。无法识别时返回 `null`。
 *
 * @param {unknown} value
 * @returns {string|null}
 */
export function normalizeClimateZone(value) {
  if (typeof value !== 'string') return null
  const text = value.trim().toUpperCase()
  if (SUNLIGHT_CLIMATE_ZONES.includes(text)) return text
  // 全角罗马数字 → ASCII 罗马数字（Ⅰ…Ⅶ 按码位顺序，Ⅰ = U+2160）。
  const roman = value.trim().normalize('NFKC')
  const upper = roman.toUpperCase()
  if (SUNLIGHT_CLIMATE_ZONES.includes(upper)) return upper
  return null
}

/**
 * 计算日 → 规范判定日 id；不是规范判定日返回 `null`。
 *
 * 只认 1-20（大寒）与 12-21（冬至）：其它日期没有 GB 50180 的判定语义，
 * 拿夏至日的结果去套大寒日阈值是伪造结论。
 *
 * @param {number} month @param {number} day
 * @returns {'major-cold'|'winter-solstice'|null}
 */
export function judgmentDateTypeOf(month, day) {
  for (const id of SUNLIGHT_JUDGMENT_DATE_TYPES) {
    const day_ = SUNLIGHT_JUDGMENT_DAYS[id]
    if (day_.month === month && day_.day === day) return day_.id
  }
  return null
}

/**
 * 解析阈值：区划 + 判定日 (+ 老年人选项) → 一条规则。
 *
 * 老年人选项**优先**并且**强绑冬至日**：选了老年人标准却用大寒日窗口时，
 * 返回不可判定（而不是偷偷把窗口当冬至日）——窗口长度是 8 h，正好会多算
 * 2 h 的日照，这会让结论看起来更好。
 *
 * @param {{climateZone:unknown, dateType:unknown, isElderly?:boolean}} input
 * @returns {{
 *   ok:true, thresholdMinutes:number, ruleId:string, label:string,
 *   dateType:string, day:{id:string,name:string,month:number,day:number,startMinutes:number,endMinutes:number,windowLabel:string},
 * }} | {ok:false, reason:string}
 */
export function resolveSunlightThreshold(input) {
  const zone = normalizeClimateZone(input?.climateZone)
  if (zone === null) {
    return {
      ok: false,
      reason:
        t('sunlight.unrecognized-building-climate-zone-give-one-of') +
        `${SUNLIGHT_CLIMATE_ZONES.join('/')}）。`,
    }
  }
  const dateType = input?.dateType
  if (!SUNLIGHT_JUDGMENT_DATE_TYPES.includes(dateType)) {
    return {
      ok: false,
      reason:
        t('sunlight.the-sunlight-standard-day-must-be-major-cold') +
        t('sunlight.got-0', { 0: String(dateType) }),
    }
  }
  const day = SUNLIGHT_JUDGMENT_DAYS[dateType]

  if (input?.isElderly === true) {
    if (dateType !== SUNLIGHT_ELDERLY_RULE.dateType) {
      return {
        ok: false,
        reason:
          t('sunlight.elderly-residential-buildings-are-judged-on-the') +
          t('sunlight.switch-the-analysis-day-to-the-winter-solstice'),
      }
    }
    return {
      ok: true,
      thresholdMinutes: SUNLIGHT_ELDERLY_RULE.thresholdMinutes,
      ruleId: SUNLIGHT_ELDERLY_RULE.id,
      label: SUNLIGHT_ELDERLY_RULE.label,
      dateType,
      day,
    }
  }

  for (const rule of SUNLIGHT_THRESHOLD_RULES) {
    if (!rule.zones.includes(zone)) continue
    if (rule.dateType !== dateType) {
      const required = SUNLIGHT_JUDGMENT_DAYS[rule.dateType]
      return {
        ok: false,
        reason:
          t('sunlight.for-climate-zone-0-the-standard-sunlight-day-is', { 0: zone, 1: required.name, 2: required.windowLabel }) +
          t('sunlight.but-the-current-day-is-0-switch-the-analysis', { 0: day.name, 1: required.name }),
      }
    }
    return {
      ok: true,
      thresholdMinutes: rule.thresholdMinutes,
      ruleId: rule.id,
      label: rule.label,
      dateType,
      day,
    }
  }

  return {
    ok: false,
    reason: t('sunlight.climate-zone-0-has-no-row-in-the-gb-50180-2018', { 0: zone }),
  }
}

/**
 * 规范判定：逐采样点分钟数 → 三态结论。
 *
 * @param {{
 *   minutesPerSample: Float32Array|number[],
 *   windowMinutes:number,
 *   dateType:'major-cold'|'winter-solstice',
 *   climateZone:string,
 *   isElderly?:boolean,
 *   stepMinutes?:number,
 *   month?:number, day?:number,
 * }} input
 * @returns {{
 *   verdict:'pass'|'fail'|'insufficient-data',
 *   thresholdMinutes:number|null,
 *   compliantCount:number, nonCompliantCount:number, totalCount:number,
 *   complianceRate:number|null,
 *   nonCompliantSampleIndices:number[],
 *   invalidCount:number,
 *   worstMinutes:number|null, bestMinutes:number|null, meanMinutes:number|null,
 *   windowMinutes:number|null, stepMinutes:number|null,
 *   climateZone:string|null, isElderly:boolean, dateType:string|null,
 *   judgmentDay:{id:string,name:string,month:number,day:number,startMinutes:number,endMinutes:number,windowLabel:string}|null,
 *   ruleId:string|null, basis:string, reason:string|null,
 * }}
 */
export function judgeSunlightCompliance(input) {
  if (input === null || typeof input !== 'object') {
    throw new TypeError(t('sunlight.judgesunlightcompliance-needs-an-object'))
  }
  const values = input.minutesPerSample
  const isArrayLike =
    values !== null &&
    values !== undefined &&
    typeof values === 'object' &&
    typeof values.length === 'number'
  const totalCount = isArrayLike ? values.length : 0
  const isElderly = input.isElderly === true
  const zone = normalizeClimateZone(input.climateZone)
  const dateType = typeof input.dateType === 'string' ? input.dateType : null
  const windowMinutes =
    typeof input.windowMinutes === 'number' && Number.isFinite(input.windowMinutes)
      ? input.windowMinutes
      : null
  const stepMinutes =
    typeof input.stepMinutes === 'number' && Number.isFinite(input.stepMinutes)
      ? input.stepMinutes
      : null

  const base = {
    verdict: SUNLIGHT_VERDICTS.insufficient,
    thresholdMinutes: null,
    compliantCount: 0,
    nonCompliantCount: 0,
    totalCount,
    complianceRate: null,
    nonCompliantSampleIndices: [],
    invalidCount: 0,
    worstMinutes: null,
    bestMinutes: null,
    meanMinutes: null,
    windowMinutes,
    stepMinutes,
    climateZone: zone,
    isElderly,
    dateType,
    judgmentDay: null,
    ruleId: null,
    basis: '',
    reason: null,
  }

  if (!isArrayLike) {
    return { ...base, reason: t('sunlight.no-per-sample-sunlight-data-minutespersample-is') }
  }

  const resolved = resolveSunlightThreshold({ climateZone: zone, dateType, isElderly })
  if (resolved.ok !== true) {
    return { ...base, reason: resolved.reason }
  }
  const day = resolved.day
  const requiredWindowMinutes = day.endMinutes - day.startMinutes
  const basis =
    t('sunlight.standard-basis', { 0: resolved.label }) +
    t('sunlight.effective-sunlight-window-local-true-solar-time', { 0: day.windowLabel })

  // 窗口与判定日不匹配：不判。
  if (windowMinutes === null) {
    return { ...base, judgmentDay: day, ruleId: resolved.ruleId, basis, reason: t('sunlight.missing-windowminutes-cannot-check-the-judgment') }
  }
  if (windowMinutes !== requiredWindowMinutes) {
    return {
      ...base,
      judgmentDay: day,
      ruleId: resolved.ruleId,
      basis,
      reason:
        t('sunlight.the-0-minute-window-does-not-match-the', { 0: Math.round(windowMinutes), 1: day.name }) +
        t('sunlight.0-1-minutes', { 0: day.windowLabel, 1: requiredWindowMinutes }) +
        t('sunlight.a-different-window-changes-accumulated-sunlight'),
    }
  }

  // 日期与判定日一致性（调用方给了 month/day 才校验）。
  if (
    Number.isInteger(input.month) &&
    Number.isInteger(input.day) &&
    (input.month !== day.month || input.day !== day.day)
  ) {
    return {
      ...base,
      judgmentDay: day,
      ruleId: resolved.ruleId,
      basis,
      reason:
        t('sunlight.the-current-analysis-date-is-0-1-not-2', { 0: input.month, 1: input.day, 2: day.name }) +
        t('sunlight.the-gb-50180-2018-4-0-9-0-is-judged-on-1', { 0: resolved.label, 1: day.name }),
    }
  }

  if (totalCount === 0) {
    return {
      ...base,
      judgmentDay: day,
      ruleId: resolved.ruleId,
      basis,
      reason: t('sunlight.no-sample-points-the-current-scene-has-nothing'),
    }
  }

  const threshold = resolved.thresholdMinutes
  const nonCompliantSampleIndices = []
  let compliantCount = 0
  let invalidCount = 0
  let worst = Infinity
  let best = -Infinity
  let sum = 0
  for (let index = 0; index < totalCount; index += 1) {
    const value = values[index]
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      // 非有限值：计入分母、记为不达标（不静默按达标处理）。
      invalidCount += 1
      nonCompliantSampleIndices.push(index)
      continue
    }
    sum += value
    if (value < worst) worst = value
    if (value > best) best = value
    // 边界：`>=`——分钟数等于阈值算达标（规范写"≥"）。
    if (value >= threshold) compliantCount += 1
    else nonCompliantSampleIndices.push(index)
  }
  const validCount = totalCount - invalidCount
  const nonCompliantCount = nonCompliantSampleIndices.length
  const complianceRate = compliantCount / totalCount
  return {
    ...base,
    verdict: nonCompliantCount === 0 ? SUNLIGHT_VERDICTS.pass : SUNLIGHT_VERDICTS.fail,
    thresholdMinutes: threshold,
    compliantCount,
    nonCompliantCount,
    complianceRate,
    nonCompliantSampleIndices,
    invalidCount,
    // 最不利值只看有限值；全是 NaN 时保持 null（不补 0 冒充"实测为 0"）。
    worstMinutes: validCount === 0 ? null : worst,
    bestMinutes: validCount === 0 ? null : best,
    meanMinutes: validCount === 0 ? null : sum / validCount,
    judgmentDay: day,
    ruleId: resolved.ruleId,
    basis,
    reason: null,
  }
}

/**
 * 一条布尔命中序列里最长的**连续命中**步数。
 *
 * @param {ArrayLike<number>} series 1 = 命中（该时刻有日照），0 = 未命中；
 *   其它非零值按命中处理（`accumulate` 只写 0/1）。
 * @returns {number}
 */
export function longestHitRunSteps(series) {
  if (series === null || series === undefined || typeof series.length !== 'number') return 0
  let longest = 0
  let current = 0
  for (let index = 0; index < series.length; index += 1) {
    if (series[index]) {
      current += 1
      if (current > longest) longest = current
    } else {
      current = 0
    }
  }
  return longest
}

/**
 * 某个采样点的最长**连续**日照分钟数。
 *
 * 输入必须是 M2 的**逐时刻命中序列**（`accumulate.js` 的 `recordHits`，
 * 长度 = 采样点数 × 时刻数，行优先），不能由累计分钟数反推：
 * `[1,1,0,1,1,1]` 累计 5 步、最长连续 3 步。
 *
 * 地平线以下时刻在命中序列里是 0（`accumulate.js` 不发射射线），因此它们
 * **天然打断**连续段——这是对的：日出前/日落后不是"连续日照"。
 *
 * @param {{
 *   hits: ArrayLike<number>,
 *   sunCount:number,
 *   sampleIndex?:number,
 *   stepMinutes:number,
 * }} input
 * @returns {number} 分钟；`sampleIndex` 越界/数据不合法返回 0
 */
export function maxContinuousMinutes(input) {
  if (input === null || typeof input !== 'object') {
    throw new TypeError(t('sunlight.maxcontinuousminutes-needs-an-object-parameter'))
  }
  const { hits } = input
  const sunCount = input.sunCount
  const stepMinutes = input.stepMinutes
  const sampleIndex = input.sampleIndex === undefined ? 0 : input.sampleIndex
  if (hits === null || hits === undefined || typeof hits.length !== 'number') return 0
  if (!Number.isInteger(sunCount) || sunCount < 1) return 0
  if (typeof stepMinutes !== 'number' || !Number.isFinite(stepMinutes) || stepMinutes <= 0) {
    return 0
  }
  if (hits.length !== sunCount * Math.round(hits.length / sunCount)) return 0
  if (!Number.isInteger(sampleIndex) || sampleIndex < 0) return 0
  const offset = sampleIndex * sunCount
  if (offset + sunCount > hits.length) return 0
  let longest = 0
  let current = 0
  for (let index = 0; index < sunCount; index += 1) {
    if (hits[offset + index]) {
      current += 1
      if (current > longest) longest = current
    } else {
      current = 0
    }
  }
  return longest * stepMinutes
}

/** 把判定结论折成一句中文结论（面板/报告共用的同一句，避免两套措辞）。 */
export function sunlightVerdictText(judgment) {
  if (judgment === null || typeof judgment !== 'object') return '—'
  if (judgment.verdict === SUNLIGHT_VERDICTS.insufficient) {
    return t('sunlight.insufficient-data-cannot-judge-0', {
      0: judgment.reason ? t('sunlight.reason-suffix', { 0: judgment.reason }) : '',
    })
  }
  const threshold = judgment.thresholdMinutes
  const thresholdText = Number.isFinite(threshold)
    ? threshold % 60 === 0
      ? `${threshold / 60} h`
      : `${threshold} min`
    : '—'
  if (judgment.verdict === SUNLIGHT_VERDICTS.pass) {
    return t('sunlight.pass-all-0-samples-meet-accumulated-sunlight-1', { 0: judgment.totalCount, 1: thresholdText })
  }
  return (
    t('sunlight.fail-0-1-samples-have-accumulated-sunlight-2', { 0: judgment.nonCompliantCount, 1: judgment.totalCount, 2: thresholdText })
  )
}
