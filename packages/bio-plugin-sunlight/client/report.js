/**
 * 日照分析**报告导出**（M3，[ADR-0064](../../../docs/adr/0064-arch-scheme-sunlight-analysis.md) M3）。
 *
 * 纯函数：不碰 DOM、不读时钟（`generatedAt` 由调用方给，缺省才用 `Date.now()`
 * 并**写进报告正文**）。输入是面板/工具已经展示过的那一份 `result` 与
 * `judgment`，输出 Markdown 与 CSV 两种文本。
 *
 * ## 同源原则（为什么签名是 `{state, result, judgment}`）
 *
 * 报告**不重算任何东西**：平均/最小/最大取自 `result.stats`，逐点分钟数取自
 * `result.minutes`，达标判定取自调用方传进来的 `judgment`。面板的屏幕摘要与
 * 导出的报告读的是**同一个对象**——否则"屏幕上 360 分钟、报告里 350 分钟"
 * 这类不一致会让报告失去证据价值。
 *
 * ## 报告里必须有的东西
 *
 * - 项目/城市/经纬度/真北/计算日/有效时间带/时间步长/采样点数/遮挡体数量；
 * - **场地基准**（有 `result.siteBasis.linked` 时）：真北、场地高程、周边遮挡体
 *   标记数；没有 site 服务时这几行**不出现**，报告结构不变；
 * - 平均·最小·最大累计日照；
 * - 规范判定（条款、阈值、达标率、不达标采样点数）；
 * - **免责声明**：本报告为计算摘要，不替代施工图审查/正式日照分析软件结论。
 *
 * ## 单位与取舍
 *
 * - 长度单位取自快照的 `lengthUnit`（M0 契约里是 `'m'` / `'mm'`；cad3d 默认
 *   `'mm'`），报告里**原样写出**，不做换算也不假装是米；
 * - 坐标/分钟数的格式化是**固定的**（坐标 3 位小数、分钟 1 位小数、达标
 *   1/0），保证同一份结果导出两次得到逐字节相同的文本（可 diff、可归档）；
 * - 判定不可用（`insufficient-data`）时 CSV 的 `compliant` 列写**空**而不是
 *   0/1：写 0 会被下游读成"已判定为不达标"，而事实是"没有判定"。
 */

import { t } from './i18n.js'
import { CITY_PRESETS, SOLAR_DAY_PRESETS } from './viewer-state.js'
import { SUNLIGHT_JUDGMENT_DAYS } from './standards.js'

/** 报告页脚/正文的免责声明（只此一句，工具与面板共用）。 */
export const SUNLIGHT_REPORT_DISCLAIMER =
  '本报告为计算摘要，不替代施工图审查/正式日照分析软件结论。'

/** CSV 表头（列序即数据行序）。 */
export const SUNLIGHT_REPORT_CSV_HEADER = 'x,y,z,minutes,compliant'

/** 报告里"数据不足"时显示的空值。 */
const DASH = '—'

function finiteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function formatNumber(value, digits) {
  const finite = finiteOrNull(value)
  if (finite === null) return DASH
  // 避免 `-0.000`：浮点误差会让坐标看起来带负号。
  const rounded = Number(finite.toFixed(digits))
  return Object.is(rounded, -0) ? (0).toFixed(digits) : rounded.toFixed(digits)
}

function formatDate(year, month, day) {
  const y = Number.isInteger(year) ? String(year) : DASH
  const m = Number.isInteger(month) ? String(month).padStart(2, '0') : DASH
  const d = Number.isInteger(day) ? String(day).padStart(2, '0') : DASH
  return `${y}-${m}-${d}`
}

function formatClock(minutes) {
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) return DASH
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return `${String(hours).padStart(2, '0')}:${String(rest).padStart(2, '0')}`
}

/** 城市名：优先城市预设，其次"自定义"；经纬度另列，不靠名字传达位置。 */
function cityNameOf(state) {
  const preset = CITY_PRESETS.find((city) => city.id === state?.cityId)
  if (preset !== undefined) return t(`sunlight.city.${preset.id}`)
  if (typeof state?.cityId === 'string' && state.cityId !== '' && state.cityId !== 'custom') {
    return state.cityId
  }
  return t('sunlight.field.custom')
}

function dayNameOf(state) {
  const preset = SOLAR_DAY_PRESETS.find(
    (candidate) => candidate.month === state?.month && candidate.day === state?.day,
  )
  return preset === undefined ? t('sunlight.day.custom') : t(`sunlight.day.${preset.id}`)
}

/**
 * 从一次运行结果里取"有效时间带"的文字与分钟数。
 *
 * 优先用结果自带的窗口（结果才是"算的时候用的窗口"），没有才退回判定日
 * 的规范窗口。窗长 ≠ 规范窗长时**照实写出**窗长，方便读者发现口径偏差。
 */
function windowOf(result, judgment) {
  const start = Number.isInteger(result?.startMinutes)
    ? result.startMinutes
    : judgment?.judgmentDay?.startMinutes
  const end = Number.isInteger(result?.endMinutes)
    ? result.endMinutes
    : judgment?.judgmentDay?.endMinutes
  const minutes = finiteOrNull(result?.windowMinutes)
  return {
    startMinutes: Number.isInteger(start) ? start : null,
    endMinutes: Number.isInteger(end) ? end : null,
    windowMinutes: minutes,
    text:
      Number.isInteger(start) && Number.isInteger(end)
        ? `${formatClock(start)}–${formatClock(end)}`
        : DASH,
  }
}

/** 判定文字（无判定时返回"未判定"）。 */
function verdictTextOf(judgment) {
  if (judgment === null || typeof judgment !== 'object') return t('sunlight.not-judged')
  switch (judgment.verdict) {
    case 'pass':
      return t('sunlight.compliant')
    case 'fail':
      return t('sunlight.non-compliant')
    case 'insufficient-data':
      return t('sunlight.analysis.compliance-insufficient')
    default:
      return t('sunlight.not-judged')
  }
}

function percentText(rate) {
  const finite = finiteOrNull(rate)
  if (finite === null) return DASH
  return `${(finite * 100).toFixed(1)}%`
}

function thresholdText(thresholdMinutes) {
  const finite = finiteOrNull(thresholdMinutes)
  if (finite === null) return DASH
  const hours = formatNumber(finite / 60, 1)
  return t('sunlight.threshold.label', { hours, minutes: Math.round(finite) })
}

/**
 * 采样点逐行 CSV。
 *
 * 行数 = 采样点数 + 1（表头）。判定不可用时 `compliant` 列写空。
 *
 * @param {{
 *   positions: Float32Array|number[],
 *   minutes: Float32Array|number[],
 *   judgment?: object|null,
 * }} input
 * @returns {string} 以 `\n` 结尾的 CSV 文本（无 BOM）
 */
export function buildSunlightReportCsv(input) {
  const positions = input?.positions
  const minutes = input?.minutes
  if (
    positions === null ||
    positions === undefined ||
    typeof positions.length !== 'number' ||
    minutes === null ||
    minutes === undefined ||
    typeof minutes.length !== 'number'
  ) {
    throw new TypeError(t('sunlight.the-report-csv-needs-positions-and-minutes-per'))
  }
  if (positions.length !== minutes.length * 3) {
    throw new RangeError(
      t('sunlight.positions-length-0-does-not-match-minutes', { 0: positions.length, 1: minutes.length }) +
        t('sunlight.expected-minutes-length-3'),
    )
  }
  const judgment = input.judgment ?? null
  const threshold = finiteOrNull(judgment?.thresholdMinutes)
  const lines = [SUNLIGHT_REPORT_CSV_HEADER]
  for (let index = 0; index < minutes.length; index += 1) {
    const base = index * 3
    const x = formatNumber(positions[base], 3)
    const y = formatNumber(positions[base + 1], 3)
    const z = formatNumber(positions[base + 2], 3)
    const value = finiteOrNull(minutes[index])
    const minutesText = value === null ? '' : formatNumber(value, 1)
    let compliant = ''
    if (threshold !== null && value !== null) compliant = value >= threshold ? '1' : '0'
    lines.push(`${x},${y},${z},${minutesText},${compliant}`)
  }
  return `${lines.join('\n')}\n`
}

/**
 * 完整 Markdown 报告。
 *
 * @param {{
 *   state: object,
 *   result: {
 *     minutes?: Float32Array|number[],
 *     positions?: Float32Array|number[],
 *     windowMinutes?: number,
 *     startMinutes?: number, endMinutes?: number,
 *     stepMinutes?: number,
 *     sunDirectionCount?: number,
 *     mode?: string,
 *     lengthUnit?: string|null,
 *     occluderBodyCount?: number,
 *     stats?: {sampleCount?:number, mean?:number, min?:number, max?:number},
 *   },
 *   judgment?: object|null,
 *   projectName?: string,
 *   generatedAt?: Date|number|string,
 * }} input
 * @returns {string}
 */
export function buildSunlightReportMarkdown(input) {
  const state = input?.state ?? {}
  const result = input?.result ?? {}
  const judgment = input?.judgment ?? null
  const stats = result.stats ?? {}
  const unit = typeof result.lengthUnit === 'string' && result.lengthUnit !== ''
    ? result.lengthUnit
    : null
  const window = windowOf(result, judgment)
  const sampleCount = finiteOrNull(stats.sampleCount) ?? result.minutes?.length ?? 0
  const dateText = formatDate(state.year, state.month, state.day)
  const trueNorth = finiteOrNull(state.trueNorthDeg)
  const city = cityNameOf(state)
  const generatedAt = input?.generatedAt
  const generatedText =
    generatedAt instanceof Date
      ? generatedAt.toISOString()
      : typeof generatedAt === 'number' && Number.isFinite(generatedAt)
        ? new Date(generatedAt).toISOString()
        : typeof generatedAt === 'string' && generatedAt !== ''
          ? generatedAt
          : new Date().toISOString()

  const lines = []
  lines.push(t('sunlight.sunlight-analysis-report'))
  lines.push('')
  lines.push(`> ${t('sunlight.this-report-is-a-calculation-summary-and-does')}`)
  lines.push('')
  lines.push(t('sunlight.1-project-and-site'))
  lines.push('')
  lines.push(t('sunlight.item-value'))
  lines.push('| --- | --- |')
  lines.push(t('sunlight.project-0', { 0: input?.projectName ?? t('sunlight.unnamed-project') }))
  lines.push(t('sunlight.city-0', { 0: city }))
  lines.push(t('sunlight.latitude-0', { 0: formatNumber(state.latitude, 4) }))
  lines.push(t('sunlight.longitude-0', { 0: formatNumber(state.longitude, 4) }))
  lines.push(t('sunlight.true-north-offset-0', { 0: trueNorth === null ? DASH : t('sunlight.0-clockwise-from-drawing-north', { 0: formatNumber(trueNorth, 2) }) }))
  // M2 场地联动：只有真的读了 site.context.v1 才写这一段（无 site 则报告不变）。
  const siteBasis = result.siteBasis ?? null
  if (siteBasis !== null && siteBasis.linked === true) {
    const terrainText =
      typeof siteBasis.terrainText === 'string' && siteBasis.terrainText !== ''
        ? siteBasis.terrainText
        : DASH
    const marked = finiteOrNull(siteBasis.contextOccluderCount)
    lines.push(
      t('sunlight.site-basis-true-north-0', { 0: trueNorth === null ? DASH : `${formatNumber(trueNorth, 2)}°` }) +
        t('sunlight.elevation-0-surrounding-occluders-1', { 0: terrainText, 1: marked === null ? DASH : String(marked) }),
    )
  }
  lines.push(t('sunlight.length-unit-0', { 0: unit === null ? t('sunlight.0-not-provided-by-snapshot', { 0: DASH }) : unit }))
  lines.push(t('sunlight.coordinate-convention-z-up-occluders-and-sample'))
  lines.push('')
  lines.push(t('sunlight.2-calculation-conditions'))
  lines.push('')
  lines.push(t('sunlight.item-value'))
  lines.push('| --- | --- |')
  lines.push(t('sunlight.analysis-day-0-1', { 0: dateText, 1: dayNameOf(state) }))
  lines.push(t('sunlight.effective-sunlight-window-0-local-civil-time', { 0: window.text }))
  lines.push(t('sunlight.window-length-0', { 0: window.windowMinutes === null ? DASH : t('sunlight.0-min', { 0: Math.round(window.windowMinutes) }) }))
  lines.push(t('sunlight.time-step-0', { 0: result.stepMinutes === undefined ? DASH : t('sunlight.0-min', { 0: formatNumber(result.stepMinutes, 0) }) }))
  lines.push(t('sunlight.instants-0', { 0: result.sunDirectionCount === undefined ? DASH : String(result.sunDirectionCount) }))
  lines.push(t('sunlight.sample-points-0', { 0: String(sampleCount) }))
  const markedOccluders = finiteOrNull(result.contextOccluderCount)
  lines.push(
    t('sunlight.occluders-0', { 0: result.occluderBodyCount === undefined
        ? DASH
        : t('sunlight.0-meshes-bodyid', { 0: result.occluderBodyCount }) +
          (markedOccluders === null ? '' : t('sunlight.of-which-0-are-marked-as-surrounding', { 0: markedOccluders })) }),
  )
  if (siteBasis !== null && siteBasis.linked === true) {
    lines.push(
      t('sunlight.site-elevation-0-1', { 0: typeof siteBasis.terrainText === 'string' ? siteBasis.terrainText : DASH, 1: siteBasis.terrainApplied === true ? t('sunlight.added-to-sample-point-z-occluder-meshes') : '' }),
    )
  }
  lines.push(t('sunlight.calculation-mode-0', { 0: result.mode ?? DASH }))
  lines.push('')
  lines.push(t('sunlight.3-result-summary'))
  lines.push('')
  lines.push(t('sunlight.metric-value'))
  lines.push('| --- | --- |')
  const meanHours =
    finiteOrNull(stats.mean) === null ? DASH : formatNumber(stats.mean / 60, 1)
  lines.push(t('sunlight.mean-accumulated-sunlight-0-min-1-h', { 0: formatNumber(stats.mean, 1), 1: meanHours }))
  lines.push(t('sunlight.minimum-accumulated-sunlight-0-min', { 0: formatNumber(stats.min, 1) }))
  lines.push(t('sunlight.maximum-accumulated-sunlight-0-min', { 0: formatNumber(stats.max, 1) }))
  lines.push('')
  lines.push(t('sunlight.4-code-compliance'))
  lines.push('')
  lines.push(t('sunlight.item-value'))
  lines.push('| --- | --- |')
  lines.push(t('sunlight.basis-0', { 0: judgment?.basis === undefined || judgment?.basis === '' ? DASH : judgment.basis }))
  lines.push(t('sunlight.building-climate-zone-0', { 0: judgment?.climateZone ?? DASH }))
  lines.push(t('sunlight.judgment-day-0', { 0: judgment?.judgmentDay?.name ?? DASH }))
  lines.push(t('sunlight.elderly-residential-building-standard-0', { 0: judgment?.isElderly === true ? t('sunlight.judged-on-winter-solstice-2-h') : t('sunlight.no-judged-by-residential-building-climate-zone') }))
  lines.push(t('sunlight.threshold-0', { 0: thresholdText(judgment?.thresholdMinutes) }))
  lines.push(t('sunlight.verdict-0', { 0: verdictTextOf(judgment) }))
  lines.push(t('sunlight.compliance-rate-0', { 0: percentText(judgment?.complianceRate) }))
  lines.push(
    t('sunlight.compliant-non-compliant-0', { 0: judgment === null || judgment === undefined ? DASH : `${judgment.compliantCount} / ${judgment.nonCompliantCount}` }),
  )
  lines.push(t('sunlight.best-worst-point-0-1-min', { 0: formatNumber(judgment?.bestMinutes, 1), 1: formatNumber(judgment?.worstMinutes, 1) }))
  if (judgment?.reason) lines.push(t('sunlight.not-judged-reason-0', { 0: judgment.reason }))
  lines.push('')
  lines.push(t('sunlight.5-conclusion'))
  lines.push('')
  lines.push(conclusionText({ judgment, window, sampleCount, dateText }))
  lines.push('')
  lines.push(t('sunlight.6-notes'))
  lines.push('')
  lines.push(`- ${t('sunlight.this-report-is-a-calculation-summary-and-does')}`)
  lines.push(
    t('sunlight.the-effective-sunlight-window-uses-local-civil') +
      t('sunlight.this-tool-does-not-silently-convert-at-this'),
  )
  lines.push(
    t('sunlight.sample-points-come-from-3d-scene-vertices-m0'),
  )
  lines.push(t('sunlight.per-sample-details-are-in-the-csv-of-the-same'))
  if (siteBasis !== null && siteBasis.linked === true) {
    lines.push(
      t('sunlight.the-site-basis-comes-from-site-context-v1-true') +
        t('sunlight.terrain-elevation-is-added-only-to-sample-point') +
        t('sunlight.and-rays-still-intersect-all-scene-meshes'),
    )
  }
  lines.push(t('sunlight.generated-0', { 0: generatedText }))
  lines.push('')
  return lines.join('\n')
}

function conclusionText({ judgment, window, sampleCount, dateText }) {
  const verdict = judgment?.verdict
  if (verdict === 'pass') {
    return (
      t('sunlight.within-the-1-window-on-0-all-2-sample-points', { 0: dateText, 1: window.text, 2: sampleCount }) +
      t('sunlight.0-measured-minimum-1-min', { 0: thresholdText(judgment.thresholdMinutes), 1: formatNumber(judgment.worstMinutes, 1) })
    )
  }
  if (verdict === 'fail') {
    return (
      t('sunlight.within-the-1-window-on-0-2-3', { 0: dateText, 1: window.text, 2: judgment.nonCompliantCount, 3: judgment.totalCount }) +
      t('sunlight.sample-points-have-accumulated-sunlight-below-0', { 0: thresholdText(judgment.thresholdMinutes), 1: formatNumber(judgment.worstMinutes, 1) }) +
      t('sunlight.see-compliant-0-rows-in-the-csv-for-non')
    )
  }
  return (
    t('sunlight.this-calculation-0-1-did-not-produce-a-usable', { 0: dateText, 1: window.text }) +
    (judgment?.reason
      ? t('sunlight.reason-suffix', { 0: judgment.reason })
      : t('sunlight.missing-judgment-conditions')) +
    t('sunlight.sentence-period')
  )
}

/**
 * 报告文件名（带城市与计算日；不含路径）。
 *
 * 用**计算日**而不是导出时间：报告描述的是那一次分析，同名报告应当能被
 * 覆盖/比对，而不是每次导出都得到一个新名字。
 *
 * @param {{state: object}} input
 * @returns {{markdown:string, csv:string, base:string}}
 */
export function buildSunlightReportFileNames(input) {
  const state = input?.state ?? {}
  const city = cityNameOf(state).replace(/[\\/:*?"<>|\s]+/g, '')
  const date = formatDate(state.year, state.month, state.day)
  const base = t('sunlight.sunlight-report-0-1', { 0: city === '' ? t('sunlight.unnamed') : city, 1: date })
  return { base, markdown: `${base}.md`, csv: `${base}.csv` }
}

/**
 * 一次导出所需的全部产物：Markdown + CSV + 文件名。
 *
 * @param {Parameters<typeof buildSunlightReportMarkdown>[0]} input
 */
export function buildSunlightReport(input) {
  if (input === null || typeof input !== 'object') {
    throw new TypeError(t('sunlight.buildsunlightreport-needs-an-object-state'))
  }
  const result = input.result
  if (result === null || typeof result !== 'object') {
    throw new TypeError(t('sunlight.buildsunlightreport-needs-result-the-result-of'))
  }
  const positions = result.positions
  const minutes = result.minutes
  if (
    positions === null ||
    positions === undefined ||
    typeof positions.length !== 'number' ||
    minutes === null ||
    minutes === undefined ||
    typeof minutes.length !== 'number'
  ) {
    throw new TypeError(t('sunlight.buildsunlightreport-needs-result-positions-and'))
  }
  const markdown = buildSunlightReportMarkdown(input)
  const csv = buildSunlightReportCsv({ positions, minutes, judgment: input.judgment })
  const filenames = buildSunlightReportFileNames(input)
  return { markdown, csv, filenames, disclaimer: t('sunlight.this-report-is-a-calculation-summary-and-does') }
}

/**
 * 判断某一天是否规范判定日（报告里写"计算日/判定日"用）。
 *
 * @param {number} month @param {number} day
 */
export function isJudgmentDay(month, day) {
  for (const id of Object.keys(SUNLIGHT_JUDGMENT_DAYS)) {
    const day_ = SUNLIGHT_JUDGMENT_DAYS[id]
    if (day_.month === month && day_.day === day) return true
  }
  return false
}
