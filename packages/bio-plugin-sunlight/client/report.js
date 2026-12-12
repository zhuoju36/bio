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
  if (preset !== undefined) return preset.name
  if (typeof state?.cityId === 'string' && state.cityId !== '' && state.cityId !== 'custom') {
    return state.cityId
  }
  return '自定义'
}

function dayNameOf(state) {
  const preset = SOLAR_DAY_PRESETS.find(
    (candidate) => candidate.month === state?.month && candidate.day === state?.day,
  )
  return preset === undefined ? '自定义日期' : preset.name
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
  if (judgment === null || typeof judgment !== 'object') return '未判定'
  switch (judgment.verdict) {
    case 'pass':
      return '达标'
    case 'fail':
      return '不达标'
    case 'insufficient-data':
      return '数据不足（未判定）'
    default:
      return '未判定'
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
  return `${hours} h（${Math.round(finite)} 分钟）`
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
    throw new TypeError('报告 CSV 需要 positions 与 minutes（逐采样点）。')
  }
  if (positions.length !== minutes.length * 3) {
    throw new RangeError(
      `positions 长度 ${positions.length} 与 minutes 长度 ${minutes.length} 不匹配` +
        '（应为 minutes.length × 3）。',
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
  lines.push('# 日照分析报告')
  lines.push('')
  lines.push(`> ${SUNLIGHT_REPORT_DISCLAIMER}`)
  lines.push('')
  lines.push('## 1. 项目与场地')
  lines.push('')
  lines.push('| 项 | 值 |')
  lines.push('| --- | --- |')
  lines.push(`| 项目 | ${input?.projectName ?? '未命名项目'} |`)
  lines.push(`| 城市 | ${city} |`)
  lines.push(`| 纬度 | ${formatNumber(state.latitude, 4)}° |`)
  lines.push(`| 经度 | ${formatNumber(state.longitude, 4)}° |`)
  lines.push(`| 真北偏角 | ${trueNorth === null ? DASH : `${formatNumber(trueNorth, 2)}°（真北在图纸北顺时针）`} |`)
  // M2 场地联动：只有真的读了 site.context.v1 才写这一段（无 site 则报告不变）。
  const siteBasis = result.siteBasis ?? null
  if (siteBasis !== null && siteBasis.linked === true) {
    const terrainText =
      typeof siteBasis.terrainText === 'string' && siteBasis.terrainText !== ''
        ? siteBasis.terrainText
        : DASH
    const marked = finiteOrNull(siteBasis.contextOccluderCount)
    lines.push(
      `| 场地基准 | 真北 ${trueNorth === null ? DASH : `${formatNumber(trueNorth, 2)}°`}、` +
        `高程 ${terrainText}、周边遮挡体 ${marked === null ? DASH : String(marked)} 个 |`,
    )
  }
  lines.push(`| 长度单位 | ${unit === null ? `${DASH}（快照未提供）` : unit} |`)
  lines.push(`| 坐标约定 | Z 向上；遮挡体与采样点均取自三维视口只读网格快照，不做单位换算 |`)
  lines.push('')
  lines.push('## 2. 计算条件')
  lines.push('')
  lines.push('| 项 | 值 |')
  lines.push('| --- | --- |')
  lines.push(`| 计算日 | ${dateText}（${dayNameOf(state)}） |`)
  lines.push(`| 有效时间带 | ${window.text}（当地民用时；GB 50180 原表为当地真太阳时） |`)
  lines.push(`| 时间窗长度 | ${window.windowMinutes === null ? DASH : `${Math.round(window.windowMinutes)} 分钟`} |`)
  lines.push(`| 时间步长 | ${result.stepMinutes === undefined ? DASH : `${formatNumber(result.stepMinutes, 0)} 分钟`} |`)
  lines.push(`| 时刻数 | ${result.sunDirectionCount === undefined ? DASH : String(result.sunDirectionCount)} |`)
  lines.push(`| 采样点数 | ${String(sampleCount)} |`)
  const markedOccluders = finiteOrNull(result.contextOccluderCount)
  lines.push(
    `| 遮挡体 | ${
      result.occluderBodyCount === undefined
        ? DASH
        : `${result.occluderBodyCount} 个网格（bodyId）` +
          (markedOccluders === null ? '' : `，其中周边标记 ${markedOccluders} 个`)
    } |`,
  )
  if (siteBasis !== null && siteBasis.linked === true) {
    lines.push(
      `| 场地高程 | ${
        typeof siteBasis.terrainText === 'string' ? siteBasis.terrainText : DASH
      }${siteBasis.terrainApplied === true ? '（已加到采样点 Z；遮挡体网格不动）' : ''} |`,
    )
  }
  lines.push(`| 计算模式 | ${result.mode ?? DASH} |`)
  lines.push('')
  lines.push('## 3. 结果摘要')
  lines.push('')
  lines.push('| 指标 | 值 |')
  lines.push('| --- | --- |')
  const meanHours =
    finiteOrNull(stats.mean) === null ? DASH : formatNumber(stats.mean / 60, 1)
  lines.push(`| 平均累计日照 | ${formatNumber(stats.mean, 1)} 分钟（${meanHours} h） |`)
  lines.push(`| 最小累计日照 | ${formatNumber(stats.min, 1)} 分钟 |`)
  lines.push(`| 最大累计日照 | ${formatNumber(stats.max, 1)} 分钟 |`)
  lines.push('')
  lines.push('## 4. 规范判定')
  lines.push('')
  lines.push('| 项 | 值 |')
  lines.push('| --- | --- |')
  lines.push(`| 依据 | ${judgment?.basis === undefined || judgment?.basis === '' ? DASH : judgment.basis} |`)
  lines.push(`| 建筑气候区划 | ${judgment?.climateZone ?? DASH} |`)
  lines.push(`| 判定日 | ${judgment?.judgmentDay?.name ?? DASH} |`)
  lines.push(`| 老年人居住建筑标准 | ${judgment?.isElderly === true ? '按冬至日 ≥ 2 h 判定' : '否（按住宅建筑气候区划判定）'} |`)
  lines.push(`| 阈值 | ${thresholdText(judgment?.thresholdMinutes)} |`)
  lines.push(`| 结论 | ${verdictTextOf(judgment)} |`)
  lines.push(`| 达标率 | ${percentText(judgment?.complianceRate)} |`)
  lines.push(
    `| 达标 / 不达标 | ${judgment === null || judgment === undefined ? DASH : `${judgment.compliantCount} / ${judgment.nonCompliantCount}`} |`,
  )
  lines.push(`| 最有利点 / 最不利点 | ${formatNumber(judgment?.bestMinutes, 1)} / ${formatNumber(judgment?.worstMinutes, 1)} 分钟 |`)
  if (judgment?.reason) lines.push(`| 未判定原因 | ${judgment.reason} |`)
  lines.push('')
  lines.push('## 5. 结论')
  lines.push('')
  lines.push(conclusionText({ judgment, window, sampleCount, dateText }))
  lines.push('')
  lines.push('## 6. 说明')
  lines.push('')
  lines.push(`- ${SUNLIGHT_REPORT_DISCLAIMER}`)
  lines.push(
    '- 有效日照时间带按**当地民用时**（时区偏移）执行；GB 50180 原表写的是当地真太阳时，两者相差均时差与经度修正，' +
      '本工具不在此层偷偷换算。',
  )
  lines.push(
    '- 采样点取自三维场景顶点（M0 只读快照），不区分"底层窗台面"等规范计算起点；结论针对当前采样点集合。',
  )
  lines.push('- 逐采样点明细见同名 CSV（x,y,z,minutes,compliant）。')
  if (siteBasis !== null && siteBasis.linked === true) {
    lines.push(
      '- 场地基准来自 `site.context.v1`：真北/经纬度可能是场地给的默认值（用户在日照面板改过则以用户为准）；' +
        '地形高程只加在**采样点 Z** 上，遮挡体网格保持模型坐标；周边遮挡体标记只用于计数，' +
        '射线仍对全部场景网格求交（保守，不漏遮挡）。',
    )
  }
  lines.push(`- 生成时间：${generatedText}`)
  lines.push('')
  return lines.join('\n')
}

function conclusionText({ judgment, window, sampleCount, dateText }) {
  const verdict = judgment?.verdict
  if (verdict === 'pass') {
    return (
      `在 ${dateText} 的 ${window.text} 时间带内，${sampleCount} 个采样点的累计日照全部达到 ` +
      `${thresholdText(judgment.thresholdMinutes)}，实测最小 ${formatNumber(judgment.worstMinutes, 1)} 分钟。`
    )
  }
  if (verdict === 'fail') {
    return (
      `在 ${dateText} 的 ${window.text} 时间带内，${judgment.nonCompliantCount} / ${judgment.totalCount} ` +
      `个采样点累计日照低于 ${thresholdText(judgment.thresholdMinutes)}，最不利点 ${formatNumber(judgment.worstMinutes, 1)} 分钟。` +
      '不达标点位见 CSV 的 compliant=0 行，需调整体块/间距/朝向或另行做正式日照分析。'
    )
  }
  return (
    `本次计算（${dateText}，${window.text}）未形成可用的规范判定` +
    `${judgment?.reason ? `：${judgment.reason}` : '：缺少判定条件'}。`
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
  const base = `日照分析报告-${city === '' ? '未命名' : city}-${date}`
  return { base, markdown: `${base}.md`, csv: `${base}.csv` }
}

/**
 * 一次导出所需的全部产物：Markdown + CSV + 文件名。
 *
 * @param {Parameters<typeof buildSunlightReportMarkdown>[0]} input
 */
export function buildSunlightReport(input) {
  if (input === null || typeof input !== 'object') {
    throw new TypeError('buildSunlightReport 需要一个 { state, result, judgment } 对象。')
  }
  const result = input.result
  if (result === null || typeof result !== 'object') {
    throw new TypeError('buildSunlightReport 需要 result（一次分析的运行结果）。')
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
    throw new TypeError('buildSunlightReport 需要 result.positions 与 result.minutes（逐采样点）。')
  }
  const markdown = buildSunlightReportMarkdown(input)
  const csv = buildSunlightReportCsv({ positions, minutes, judgment: input.judgment })
  const filenames = buildSunlightReportFileNames(input)
  return { markdown, csv, filenames, disclaimer: SUNLIGHT_REPORT_DISCLAIMER }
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
