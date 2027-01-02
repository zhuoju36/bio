/**
 * 指标报表生成（ADR-0067 **M2 §4**：Markdown / CSV / HTML 经济技术指标表）。
 *
 * 本文件是**纯函数**：不碰 DOM、不碰 `Blob`、不发请求——同一个 `result` 进来，
 * 同一段文本出去。真正触发下载的 `Blob` / `<a download>` / `URL.createObjectURL`
 * 放在 `metrics-download.js`，这样：
 *
 * - 面板、`metrics.export` 命令、AI 工具 `metrics.export_report` 用的是**同一份**
 *   报表正文（不会出现"屏幕一个数、导出另一个数"）；
 * - 导出用的 `result` 就是面板显示的 `live.getState().result`，**不重算**；
 * - Node 单测直接断言字符串，不需要浏览器。
 *
 * ## 三种格式
 *
 * | 格式 | 用途 | 关键点 |
 * |---|---|---|
 * | Markdown | 粘进汇报文档 / 交给模型 | 项目/城市/口径、汇总、分业态、限值达成、对比表、快照清单、免责声明 |
 * | CSV | Excel / 表格软件 | 表头固定 `metric,value,unit,limit,status`；逗号/引号/换行按 RFC 4180 转义 |
 * | HTML | 直接打印/另存 | **自包含**：内联 CSS、无外链图片/字体/脚本；顶部与页脚都有免责声明 |
 *
 * ## 不写假的 0
 *
 * `null`（未绑定用地红线 / 未设置限值 / 未计算）在三种格式里都写 `—`（CSV 里
 * 写空单元格 + `not-set` / `unbound` 状态），**绝不写成 `0`**：`FAR 0.00` 与
 * `FAR —` 是两件完全不同的事。
 *
 * ## 对比
 *
 * `compareMetrics(current, snapshot)` 出的是**数值差**（`current - snapshot`）；
 * 任一侧缺值 → 对应 delta 是 `null`，渲染时写 `—`。差值不取绝对值：正负本身
 * 就是"变大/变小"的信息。
 */

import { getLocale, t } from './i18n.js'
import {
  DEFAULT_REFERENCE_FLOOR_HEIGHT,
  formatArea,
  formatFar,
  formatHeight,
  formatPercent,
} from './metrics/index.js'

/** 格式 id（面板下拉、命令默认值、AI 工具 enum 共用）。 */
export const REPORT_FORMAT_MARKDOWN = 'markdown'
export const REPORT_FORMAT_CSV = 'csv'
export const REPORT_FORMAT_HTML = 'html'

/** 支持的导出格式；顺序 = 面板下拉顺序。 */
export const REPORT_FORMATS = Object.freeze([
  Object.freeze({
    id: REPORT_FORMAT_MARKDOWN,
    label: 'Markdown',
    extension: 'md',
    mime: 'text/markdown;charset=utf-8',
  }),
  Object.freeze({
    id: REPORT_FORMAT_CSV,
    label: 'CSV',
    extension: 'csv',
    mime: 'text/csv;charset=utf-8',
  }),
  Object.freeze({
    id: REPORT_FORMAT_HTML,
    label: 'HTML',
    extension: 'html',
    mime: 'text/html;charset=utf-8',
  }),
])

/** 导出文件里的免责声明（HTML 顶部与页脚、Markdown 末段都要有）。 */
export const REPORT_DISCLAIMER =
  '计算摘要，不替代报建/审查。'

/** 缺失值占位符：与面板一致用 em dash。 */
const MISSING = '—'

/** CSV 表头（ADR-0067 M2 的固定列）。 */
export const REPORT_CSV_HEADER = Object.freeze(['metric', 'value', 'unit', 'limit', 'status'])

/** CSV 状态口径（英文，便于表格软件筛选；与引擎 `status` 同名）。 */
export const REPORT_STATUS = Object.freeze({
  ok: 'ok',
  over: 'over',
  notSet: 'not-set',
  unbound: 'unbound',
  incomplete: 'incomplete',
})

/** 达标状态中文（面板/报告共用）。 */
export const REPORT_STATUS_TEXT = Object.freeze({
  get ok() {
    return t('metrics.compliant')
  },
  get over() {
    return t('metrics.over-limit')
  },
  get unbound() {
    return t('metrics.no-site-boundary-bound-2')
  },
  get 'not-set'() {
    return t('metrics.no-limit-set')
  },
  get incomplete() {
    return t('metrics.footprint-incomplete')
  },
})

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 只保留有限数字（0 是真实值）。 */
function num(value) {
  return isFiniteNumber(value) ? value : null
}

function round(value, digits) {
  if (!isFiniteNumber(value)) return null
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

/* ─────────────────────────── 归一化 ─────────────────────────── */

/**
 * 把"引擎结果"或"快照记录"归一成同一份报表视图。
 *
 * 两种入参形状：
 *  - 引擎结果：`{ ok:true, totals, site, byUseType, methods, warnings, … }`；
 *  - 会话快照：`{ id, takenAt, label, metrics:{totals, site, byUseType}, source }`。
 *
 * 归一后才允许渲染，因此导出**永远不会**因为"传进来的是快照"而少掉口径字段。
 *
 * @param {unknown} input
 * @returns {object | null} 不可渲染时 `null`
 */
export function normalizeMetricsInput(input) {
  if (!isRecord(input)) return null
  let totals
  let site
  let byUseType
  let methods = null
  let footprintMethod = null
  let netAreaSource = null
  let referenceFloorHeight = null
  let warnings = []
  let label = null
  let takenAt = null
  let exact = null
  let baseAreaComplete = true

  if (isRecord(input.metrics) && isRecord(input.metrics.totals)) {
    const metrics = input.metrics
    totals = metrics.totals
    site = metrics.site
    byUseType = metrics.byUseType
    const source = isRecord(input.source) ? input.source : {}
    methods = isRecord(source.methods) ? source.methods : null
    footprintMethod = nonEmptyString(source.footprintMethod)
    netAreaSource =
      source.netAreaSource === 'site' || source.netAreaSource === 'none'
        ? source.netAreaSource
        : null
    referenceFloorHeight = num(source.referenceFloorHeight)
    warnings = Array.isArray(source.warnings) ? source.warnings.filter(isText) : []
    label = nonEmptyString(input.label)
    takenAt = nonEmptyString(input.takenAt)
    exact = methods !== null && typeof methods.exact === 'boolean' ? methods.exact : null
  } else if (isRecord(input.totals)) {
    totals = input.totals
    site = input.site
    byUseType = input.byUseType
    methods = isRecord(input.methods) ? input.methods : null
    footprintMethod = 'aabb-bbox'
    netAreaSource = num(site?.netArea) === null ? 'none' : 'site'
    referenceFloorHeight = num(input.referenceFloorHeight)
    warnings = Array.isArray(input.warnings) ? input.warnings.filter(isText) : []
    exact = methods !== null && typeof methods.exact === 'boolean' ? methods.exact : null
    baseAreaComplete = input.totals.baseAreaComplete !== false
  } else {
    return null
  }

  if (!isRecord(totals) || !isRecord(site)) return null
  // 基底完整性：引擎与快照都把 `baseAreaComplete` 存在 totals 里（缺省视为完整）。
  baseAreaComplete = totals.baseAreaComplete !== false
  const groups = Array.isArray(byUseType) ? byUseType.filter(isRecord) : []
  return {
    totals,
    site,
    byUseType: groups,
    methods,
    footprintMethod,
    netAreaSource,
    referenceFloorHeight,
    warnings,
    label,
    takenAt,
    exact,
    baseAreaComplete,
  }
}

function isText(value) {
  return typeof value === 'string'
}

function requireView(input) {
  const view = normalizeMetricsInput(input)
  if (view === null) {
    throw new TypeError(
      t('metrics.metrics-report-input-must-be-an-engine-result') +
        t('metrics.metrics-totals-site-byusetype-got') +
        JSON.stringify(input === null ? null : typeof input) +
        '。',
    )
  }
  return view
}

/** 限值对象（三种格式共用同一份读数）。 */
function constraintsOf(view) {
  const constraints = isRecord(view.site.constraints) ? view.site.constraints : {}
  return {
    maxFar: num(constraints.maxFar),
    maxDensity: num(constraints.maxDensity),
    maxHeightMm: num(constraints.maxHeight),
  }
}

/** 单行"限值达标"读数（Markdown / HTML / 面板共用同一份）。 */
function limitEntries(view) {
  const constraints = constraintsOf(view)
  const far = num(view.site.far)
  const density = num(view.site.density)
  const heightM = num(view.totals.maxHeightM)
  const entries = []

  const statusOf = (over, current, limit) => {
    if (limit === null) return REPORT_STATUS.notSet
    if (current === null) return REPORT_STATUS.unbound
    return over === true ? REPORT_STATUS.over : REPORT_STATUS.ok
  }

  entries.push({
    label: t('metrics.floor-area-ratio-far'),
    current: far,
    currentText: formatFar(far),
    limit: constraints.maxFar,
    limitText: formatFar(constraints.maxFar),
    unit: '',
    status: statusOf(view.site.farOverLimit, far, constraints.maxFar),
  })
  entries.push({
    label: t('metrics.building-density'),
    current: density,
    currentText: formatPercent(density),
    limit: constraints.maxDensity,
    limitText: formatPercent(constraints.maxDensity),
    unit: '%',
    status: statusOf(view.site.densityOverLimit, density, constraints.maxDensity),
  })
  entries.push({
    label: t('metrics.tallest-building-height'),
    current: heightM,
    currentText: formatHeight(heightM),
    limit: constraints.maxHeightMm === null ? null : constraints.maxHeightMm / 1000,
    limitText:
      constraints.maxHeightMm === null ? MISSING : formatHeight(constraints.maxHeightMm / 1000),
    unit: 'm',
    status: statusOf(view.site.heightOverLimit, heightM, constraints.maxHeightMm),
  })
  return entries
}

/** 口径三行（AABB/精确、净用地来源、参考层高）。 */
export function describeCaliber(input) {
  const view = normalizeMetricsInput(input)
  if (view === null) return null
  const exact = view.exact === true
  const footprintMethod = view.footprintMethod ?? view.methods?.footprintUnion ?? 'aabb-bbox'
  // 面积来源（M2 联调）：arch-mass 逐层切片 / AABB 估算回退；缺字段按 M1 口径。
  const floorAreaSource = view.methods?.floorAreaSource ?? 'aabb-bbox'
  const netBound = view.netAreaSource !== 'none' && num(view.site.netArea) !== null
  return {
    exact,
    floorAreaSource,
    floorAreaText:
      floorAreaSource === 'arch-mass'
        ? t('metrics.arch-mass-storey-slicing-getfloorareas-method')
        : t('metrics.aabb-estimate-fallback-unsliced-storeys-method'),
    areaText: exact
      ? floorAreaSource === 'arch-mass'
        ? t('metrics.exact-arch-mass-storey-slice-areas-orthogonal')
        : t('metrics.exact-storey-slice-areas-orthogonal-union')
      : t('metrics.estimated-aabb-bounding-box-unsliced-storeys'),
    footprintText:
      footprintMethod === 'aabb-bbox'
        ? t('metrics.aabb-bounding-box-estimate-rotated-irregular')
        : t('metrics.footprint-union-method-0', { 0: footprintMethod }),
    footprintMethod,
    netAreaText: netBound
      ? t('metrics.site-site-context-v1-siteboundary-netarea')
      : t('metrics.not-bound-no-siteboundary-netarea-from-site'),
    netAreaSource: netBound ? 'site' : 'none',
    referenceFloorHeightText:
      view.referenceFloorHeight === null
        ? t('metrics.default-0-mm-engine-default-reference-floor', { 0: DEFAULT_REFERENCE_FLOOR_HEIGHT })
        : `${view.referenceFloorHeight} mm`,
  }
}

/* ─────────────────────────── 对比 ─────────────────────────── */

function figuresOf(view) {
  if (view === null) return null
  return {
    far: num(view.site.far),
    density: num(view.site.density),
    grossArea: num(view.totals.grossArea),
    countedArea: num(view.totals.countedArea),
    baseArea: num(view.totals.baseArea),
    maxHeightM: num(view.totals.maxHeightM),
    buildingCount: num(view.totals.buildingCount),
    status: typeof view.site.status === 'string' ? view.site.status : null,
    label: view.label,
    takenAt: view.takenAt,
  }
}

/**
 * 当前结果 vs 快照的差值（`current - previous`）。
 *
 * 任一侧缺值 → 对应 delta 为 `null`（渲染成 `—`，**不写 0**）。
 *
 * @param {unknown} current 当前引擎结果或快照
 * @param {unknown} previous 对比基准（通常是快照）
 */
export function compareMetrics(current, previous) {
  const left = figuresOf(normalizeMetricsInput(current))
  const right = figuresOf(normalizeMetricsInput(previous))
  const delta = (key, digits) => {
    if (left === null || right === null) return null
    const a = left[key]
    const b = right[key]
    if (a === null || b === null) return null
    return round(a - b, digits)
  }
  return {
    current: left,
    previous: right,
    farDelta: delta('far', 6),
    densityDelta: delta('density', 6),
    grossAreaDelta: delta('grossArea', 6),
    countedAreaDelta: delta('countedArea', 6),
    baseAreaDelta: delta('baseArea', 6),
    maxHeightDelta: delta('maxHeightM', 6),
    buildingCountDelta: delta('buildingCount', 6),
    statusChange: {
      from: right?.status ?? null,
      to: left?.status ?? null,
    },
  }
}

/** 对比表的行定义（Markdown / HTML / 面板共用；`render` 负责格式化）。 */
export function comparisonRows(comparison) {
  if (!isRecord(comparison)) return []
  const current = isRecord(comparison.current) ? comparison.current : null
  const previous = isRecord(comparison.previous) ? comparison.previous : null
  const rows = [
    {
      key: 'far',
      label: t('metrics.floor-area-ratio-far'),
      current: current?.far ?? null,
      previous: previous?.far ?? null,
      delta: comparison.farDelta ?? null,
      format: formatFar,
      deltaFormat: 'far',
    },
    {
      key: 'density',
      label: t('metrics.building-density'),
      current: current?.density ?? null,
      previous: previous?.density ?? null,
      delta: comparison.densityDelta ?? null,
      format: formatPercent,
      deltaFormat: 'percent',
    },
    {
      key: 'grossArea',
      label: t('metrics.total-floor-area'),
      current: current?.grossArea ?? null,
      previous: previous?.grossArea ?? null,
      delta: comparison.grossAreaDelta ?? null,
      format: formatArea,
      deltaFormat: 'area',
    },
    {
      key: 'countedArea',
      label: t('metrics.counted-floor-area'),
      current: current?.countedArea ?? null,
      previous: previous?.countedArea ?? null,
      delta: comparison.countedAreaDelta ?? null,
      format: formatArea,
      deltaFormat: 'area',
    },
    {
      key: 'maxHeightM',
      label: t('metrics.tallest-building-height'),
      current: current?.maxHeightM ?? null,
      previous: previous?.maxHeightM ?? null,
      delta: comparison.maxHeightDelta ?? null,
      format: formatHeight,
      deltaFormat: 'height',
    },
  ]
  rows.push({
    key: 'status',
    label: t('metrics.compliance-status'),
    current: current?.status ?? null,
    previous: previous?.status ?? null,
    delta: null,
    format: (value) => (typeof value === 'string' ? statusText(value) : MISSING),
    deltaFormat: 'none',
  })
  return rows
}

/** 引擎/报表 `status` → 中文；未知值原样返回（不猜）。 */
function statusText(status) {
  if (typeof status !== 'string' || status === '') return MISSING
  return REPORT_STATUS_TEXT[status] ?? status
}

/** 差值格式化：正数带 `+`，负数自带 `-`，0 不带符号，`null` → `—`。 */
export function formatDelta(value, kind = 'far') {
  if (!isFiniteNumber(value)) return MISSING
  const magnitude = Math.abs(value)
  switch (kind) {
    case 'percent':
      return `${sign(value)}${(magnitude * 100).toFixed(1)}%`
    case 'area':
      return `${sign(value)}${magnitude.toFixed(1)} m²`
    case 'height':
      return `${sign(value)}${magnitude.toFixed(1)} m`
    case 'integer':
      return `${sign(value)}${Math.round(magnitude)}`
    case 'none':
      return MISSING
    case 'far':
    default:
      return `${sign(value)}${magnitude.toFixed(2)}`
  }
}

function sign(value) {
  if (value > 0) return '+'
  if (value < 0) return '-'
  return ''
}

/* ─────────────────────────── 文件名 ─────────────────────────── */

/** 文件名片段净化：去掉路径分隔符/保留字符与控制字符（不转成 URL 编码）。 */
export function sanitizeFileNameSegment(text) {
  if (typeof text !== 'string') return ''
  const cleaned = text
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .trim()
  return cleaned.slice(0, 48)
}

function dateStamp(generatedAt) {
  const text = typeof generatedAt === 'string' ? generatedAt : ''
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text)
  if (iso !== null) return `${iso[1]}${iso[2]}${iso[3]}`
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}${month}${day}`
}

/**
 * 导出文件名：`经济技术指标-<城市>-<YYYYMMDD>.<ext>`。
 *
 * @param {{ format?: string, cityName?: string | null, generatedAt?: string | null }} [options]
 */
export function buildReportFileName(options = {}) {
  const settings = isRecord(options) ? options : {}
  const format = formatOf(settings.format) ?? REPORT_FORMAT_MARKDOWN
  const city =
    sanitizeFileNameSegment(nonEmptyString(settings.cityName) ?? '') ||
    sanitizeFileNameSegment(t('metrics.unspecified-city'))
  const date = dateStamp(settings.generatedAt)
  return t('metrics.economic-technical-metrics-0-1-2', { 0: city, 1: date, 2: format.extension })
}

/** 格式描述对象；未知格式返回 null（调用方给可读原因）。 */
export function formatOf(format) {
  return REPORT_FORMATS.find((entry) => entry.id === format) ?? null
}

/* ─────────────────────────── 报表元信息 ─────────────────────────── */

function metaOf(options) {
  const settings = isRecord(options) ? options : {}
  const meta = isRecord(settings.meta) ? settings.meta : {}
  return {
    projectName: nonEmptyString(meta.projectName) ?? t('metrics.unspecified-project'),
    cityName: nonEmptyString(meta.cityName) ?? t('metrics.unspecified-city'),
    generatedAt: nonEmptyString(meta.generatedAt) ?? new Date().toISOString(),
  }
}

/** Markdown 单元格：竖线要转义，换行压平（否则表格断掉）。 */
function mdCell(text) {
  return String(text).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

function mdTable(headers, rows) {
  const lines = [`| ${headers.map(mdCell).join(' | ')} |`]
  lines.push(`| ${headers.map(() => '---').join(' | ')} |`)
  for (const row of rows) lines.push(`| ${row.map(mdCell).join(' | ')} |`)
  return lines
}

/* ─────────────────────────── Markdown ─────────────────────────── */

/**
 * Markdown 经济技术指标表。
 *
 * @param {unknown} result 引擎结果或会话快照
 * @param {{ snapshots?: object[], comparison?: object, meta?: object }} [options]
 * @returns {string}
 */
export function buildMetricsMarkdown(result, options = {}) {
  const view = requireView(result)
  const settings = isRecord(options) ? options : {}
  const meta = metaOf(settings)
  const caliber = describeCaliber(view)
  const snapshots = Array.isArray(settings.snapshots) ? settings.snapshots.filter(isRecord) : []
  const comparison = isRecord(settings.comparison) ? settings.comparison : null

  const lines = []
  lines.push(t('metrics.economic-and-technical-metrics'))
  lines.push('')
  lines.push(t('metrics.project-0', { 0: meta.projectName }))
  lines.push(t('metrics.city-0', { 0: meta.cityName }))
  lines.push(t('metrics.generated-0', { 0: meta.generatedAt }))
  lines.push(t('metrics.area-basis-0-2', { 0: caliber.areaText }))
  lines.push(t('metrics.footprint-basis-0', { 0: caliber.footprintText }))
  lines.push(t('metrics.net-site-area-source-0-2', { 0: caliber.netAreaText }))
  lines.push(t('metrics.reference-storey-height-0', { 0: caliber.referenceFloorHeightText }))
  lines.push(t('metrics.units-input-mm-area-m-height-m-far-and-density-2'))
  lines.push('')
  lines.push(`> ${t('metrics.calculation-summary-only-not-a-substitute-for')}`)
  lines.push('')

  /* 汇总 */
  const totals = view.totals
  const site = view.site
  lines.push(t('metrics.summary-2'))
  lines.push('')
  lines.push(
    ...mdTable(
      [t('metrics.report.metric-header'), t('metrics.value')],
      [
        [t('metrics.total-floor-area'), formatArea(totals.grossArea)],
        [t('metrics.counted-floor-area'), formatArea(totals.countedArea)],
        [t('metrics.building-footprint-area'), baseAreaText(view)],
        [t('metrics.building-density'), formatPercent(site.density)],
        [t('metrics.floor-area-ratio-far'), formatFar(site.far)],
        [t('metrics.tallest-building-height'), formatHeight(totals.maxHeightM)],
        [t('metrics.building-count'), buildingCountText(totals.buildingCount)],
        [t('metrics.net-site-area'), formatArea(site.netArea)],
      ],
    ),
  )
  lines.push('')

  /* 分业态 */
  lines.push(t('metrics.by-use-type-2'))
  lines.push('')
  if (view.byUseType.length === 0) {
    lines.push(t('metrics.no-use-type-data'))
  } else {
    lines.push(
      ...mdTable(
        [t('metrics.use-type'), t('metrics.total-floor-area-2'), t('metrics.counted'), t('metrics.share')],
        view.byUseType.map((group) => [
          typeof group.useType === 'string' ? group.useType : t('metrics.uncategorized'),
          formatArea(group.grossArea),
          formatArea(group.countedArea),
          formatPercent(group.share),
        ]),
      ),
    )
  }
  lines.push('')

  /* 限值达成 */
  lines.push(t('metrics.limit-compliance'))
  lines.push('')
  lines.push(
    ...mdTable(
      [t('metrics.report.metric-header'), t('metrics.current-value'), t('metrics.limit'), t('metrics.verdict')],
      limitEntries(view).map((entry) => [
        entry.label,
        entry.currentText,
        entry.limitText,
        statusText(entry.status),
      ]),
    ),
  )
  lines.push('')

  /* 对比表（当前 vs 快照） */
  if (comparison !== null) {
    lines.push(t('metrics.comparison-current-vs-snapshot'))
    lines.push('')
    const base = isRecord(comparison.previous) ? comparison.previous : null
    const baseLabel = base?.label ?? t('metrics.report.snapshot-header')
    const baseTime = base?.takenAt ?? null
    lines.push(t('metrics.snapshot-0-1', { 0: baseLabel, 1: baseTime === null ? '' : t('metrics.report.snapshot-time', { 0: baseTime }) }))
    lines.push('')
    lines.push(
      ...mdTable(
        [t('metrics.report.metric-header'), t('metrics.current'), t('metrics.report.snapshot-header'), t('metrics.difference')],
        comparisonRows(comparison).map((row) => [
          row.label,
          row.format(row.current),
          row.format(row.previous),
          row.deltaFormat === 'none' ? MISSING : formatDelta(row.delta, row.deltaFormat),
        ]),
      ),
    )
    lines.push('')
  }

  /* 快照清单 */
  if (snapshots.length > 0) {
    lines.push(t('metrics.snapshot-list'))
    lines.push('')
    lines.push(t('metrics.label-time-far-building-density-max-height'))
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |')
    snapshots.forEach((snapshot, index) => {
      const snapshotView = normalizeMetricsInput(snapshot)
      const label = typeof snapshot.label === 'string' ? snapshot.label : t('metrics.unnamed')
      const time = typeof snapshot.takenAt === 'string' ? snapshot.takenAt : MISSING
      if (snapshotView === null) {
        lines.push(`| ${index + 1} | ${mdCell(label)} | ${mdCell(time)} | ${MISSING} | ${MISSING} | ${MISSING} | ${MISSING} | ${MISSING} |`)
        return
      }
      lines.push(
        `| ${index + 1} | ${mdCell(label)} | ${mdCell(time)} | ${formatFar(
          snapshotView.site.far,
        )} | ${formatPercent(snapshotView.site.density)} | ${formatHeight(
          snapshotView.totals.maxHeightM,
        )} | ${formatArea(snapshotView.totals.grossArea)} | ${formatArea(
          snapshotView.totals.countedArea,
        )} |`,
      )
    })
    lines.push('')
  }

  /* 口径说明 */
  lines.push(t('metrics.basis-notes'))
  lines.push('')
  lines.push(t('metrics.over-limit-rule-only-current-limit-is-over'))
  lines.push(t('metrics.building-density-union-of-ground-orthographic'))
  lines.push(t('metrics.area-basis-0-3', { 0: caliber.areaText }))
  if (view.warnings.length > 0) {
    lines.push(t('metrics.engine-warnings'))
    for (const warning of view.warnings) lines.push(`  - ${warning}`)
  }
  lines.push('')
  lines.push(`> ${t('metrics.calculation-summary-only-not-a-substitute-for')}`)
  lines.push('')
  return lines.join('\n')
}

function baseAreaText(view) {
  const value = num(view.totals.baseArea)
  if (value === null) return MISSING
  return view.baseAreaComplete ? formatArea(value) : t('metrics.0-footprint-incomplete', { 0: formatArea(value) })
}

function buildingCountText(value) {
  const count = num(value)
  return count === null ? MISSING : t('metrics.0-buildings', { 0: count })
}

/* ─────────────────────────── CSV ─────────────────────────── */

/** RFC 4180：含逗号/引号/换行的单元格用双引号包起来，内部引号写两遍。 */
export function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value)
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`
  return text
}

function fixedOrEmpty(value, digits) {
  return isFiniteNumber(value) ? value.toFixed(digits) : ''
}

/**
 * CSV 经济技术指标表。
 *
 * 表头固定 `metric,value,unit,limit,status`；`value` 为空的单元格表示**不可用**
 * （`—` 在 CSV 里写成空串 + `unbound` / `not-set` 状态），从不写 0。
 *
 * @param {unknown} result 引擎结果或会话快照
 * @returns {string}
 */
export function buildMetricsCsv(result) {
  const view = requireView(result)
  const totals = view.totals
  const site = view.site
  const constraints = constraintsOf(view)
  const densityPercent = num(site.density) === null ? null : site.density * 100
  const maxDensityPercent =
    constraints.maxDensity === null ? null : constraints.maxDensity * 100
  const maxHeightM = constraints.maxHeightMm === null ? null : constraints.maxHeightMm / 1000

  const rows = [
    [t('metrics.total-floor-area'), fixedOrEmpty(num(totals.grossArea), 1), 'm2', '', ''],
    [t('metrics.counted-floor-area'), fixedOrEmpty(num(totals.countedArea), 1), 'm2', '', ''],
    [
      t('metrics.building-footprint-area'),
      fixedOrEmpty(num(totals.baseArea), 1),
      'm2',
      '',
      view.baseAreaComplete ? '' : REPORT_STATUS.incomplete,
    ],
    [
      t('metrics.building-density'),
      fixedOrEmpty(densityPercent, 1),
      '%',
      fixedOrEmpty(maxDensityPercent, 1),
      densityStatus(view, densityPercent, maxDensityPercent),
    ],
    [
      t('metrics.far'),
      fixedOrEmpty(num(site.far), 2),
      '',
      fixedOrEmpty(constraints.maxFar, 2),
      farStatus(view),
    ],
    [
      t('metrics.tallest-building-height'),
      fixedOrEmpty(num(totals.maxHeightM), 1),
      'm',
      fixedOrEmpty(maxHeightM, 1),
      heightStatus(view),
    ],
    [t('metrics.building-count'), fixedOrEmpty(num(totals.buildingCount), 0), t('metrics.buildings'), '', ''],
    [t('metrics.net-site-area'), fixedOrEmpty(num(site.netArea), 1), 'm2', '', ''],
  ]

  for (const group of view.byUseType) {
    const useType = typeof group.useType === 'string' ? group.useType : t('metrics.uncategorized')
    rows.push([
      t('metrics.by-use-type-0-total-floor-area', { 0: useType }),
      fixedOrEmpty(num(group.grossArea), 1),
      'm2',
      '',
      '',
    ])
    rows.push([
      t('metrics.by-use-type-0-counted-floor-area', { 0: useType }),
      fixedOrEmpty(num(group.countedArea), 1),
      'm2',
      '',
      '',
    ])
    rows.push([
      t('metrics.by-use-type-0-share', { 0: useType }),
      fixedOrEmpty(num(group.share) === null ? null : group.share * 100, 1),
      '%',
      '',
      '',
    ])
  }

  const lines = [REPORT_CSV_HEADER.join(',')]
  for (const row of rows) lines.push(row.map(csvCell).join(','))
  return `${lines.join('\n')}\n`
}

function farStatus(view) {
  const constraints = constraintsOf(view)
  if (constraints.maxFar === null) return REPORT_STATUS.notSet
  if (num(view.site.far) === null) return REPORT_STATUS.unbound
  return view.site.farOverLimit === true ? REPORT_STATUS.over : REPORT_STATUS.ok
}

function densityStatus(view, current, limit) {
  if (limit === null) return REPORT_STATUS.notSet
  if (current === null) return REPORT_STATUS.unbound
  return view.site.densityOverLimit === true ? REPORT_STATUS.over : REPORT_STATUS.ok
}

function heightStatus(view) {
  const constraints = constraintsOf(view)
  if (constraints.maxHeightMm === null) return REPORT_STATUS.notSet
  if (num(view.totals.maxHeightM) === null) return REPORT_STATUS.unbound
  return view.site.heightOverLimit === true ? REPORT_STATUS.over : REPORT_STATUS.ok
}

/* ─────────────────────────── HTML ─────────────────────────── */

/** HTML 转义：报表里的所有文本（业态名、标签、warning）都必须过这一道。 */
export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * 报表 CSS：**全部**用系统色（`Canvas` / `CanvasText` / `GrayText`）与具名色，
 * 不写裸 `#rrggbb` / `rgb()` —— 报表要能脱离应用主题单独打开，同时也不能在
 * 深浅色主题之间变成一块补丁。选择器全部带 `.bio-metrics-report` 前缀，
 * 避免被当成全局选择器。
 */
const REPORT_CSS = `
.bio-metrics-report {
  margin: 0 auto;
  max-width: 960px;
  padding: 24px 20px 40px;
  background: Canvas;
  color: CanvasText;
  font: 13px/1.65 system-ui, -apple-system, "Segoe UI", sans-serif;
}

.bio-metrics-report h1 {
  margin: 0 0 4px;
  font-size: 20px;
}

.bio-metrics-report h2 {
  margin: 24px 0 8px;
  padding-bottom: 4px;
  border-bottom: 1px solid GrayText;
  font-size: 15px;
}

.bio-metrics-report p {
  margin: 6px 0;
}

.bio-metrics-report .bio-metrics-report-meta {
  margin: 8px 0;
  padding-left: 18px;
  color: GrayText;
}

.bio-metrics-report .bio-metrics-report-disclaimer {
  margin: 10px 0 0;
  padding: 6px 10px;
  border-left: 3px solid GrayText;
  color: GrayText;
}

.bio-metrics-report table {
  width: 100%;
  margin: 8px 0 4px;
  border-collapse: collapse;
  font-variant-numeric: tabular-nums;
}

.bio-metrics-report th,
.bio-metrics-report td {
  padding: 4px 8px;
  border-bottom: 1px solid GrayText;
  text-align: right;
  vertical-align: top;
}

.bio-metrics-report th:first-child,
.bio-metrics-report td:first-child {
  text-align: left;
}

.bio-metrics-report th {
  color: GrayText;
  font-weight: 600;
}

.bio-metrics-report td.bio-metrics-report-missing {
  color: GrayText;
}

.bio-metrics-report .bio-metrics-report-over {
  color: red;
  font-weight: 600;
}

.bio-metrics-report .bio-metrics-report-note {
  color: GrayText;
  font-size: 12px;
}

.bio-metrics-report .bio-metrics-report-footer {
  margin-top: 28px;
  padding-top: 10px;
  border-top: 1px solid GrayText;
  color: GrayText;
  font-size: 12px;
}
`

function htmlTable(headers, rows, { overIndexes = [] } = {}) {
  const head = `<tr>${headers.map((header) => `<th>${escapeHtml(header)}</th>`).join('')}</tr>`
  const body = rows
    .map((row, rowIndex) => {
      const cells = row
        .map((cell) => {
          const text = cell === null || cell === undefined ? MISSING : String(cell)
          const missing = text === MISSING || text === ''
          const over = overIndexes.includes(rowIndex)
          const classes = [
            missing ? 'bio-metrics-report-missing' : '',
            over ? 'bio-metrics-report-over' : '',
          ]
            .filter(Boolean)
            .join(' ')
          return `<td${classes === '' ? '' : ` class="${classes}"`}>${escapeHtml(text)}</td>`
        })
        .join('')
      return `<tr>${cells}</tr>`
    })
    .join('')
  return `<table><thead>${head}</thead><tbody>${body}</tbody></table>`
}

/**
 * 自包含 HTML 经济技术指标表（内联 CSS、无外链资源）。
 *
 * @param {unknown} result 引擎结果或会话快照
 * @param {{ snapshots?: object[], comparison?: object, meta?: object }} [options]
 * @returns {string}
 */
export function buildMetricsHtml(result, options = {}) {
  const view = requireView(result)
  const settings = isRecord(options) ? options : {}
  const meta = metaOf(settings)
  const caliber = describeCaliber(view)
  const snapshots = Array.isArray(settings.snapshots) ? settings.snapshots.filter(isRecord) : []
  const comparison = isRecord(settings.comparison) ? settings.comparison : null

  const parts = []
  parts.push('<!doctype html>')
  parts.push(`<html lang="${getLocale()}">`)
  parts.push('<head>')
  parts.push('<meta charset="utf-8">')
  parts.push('<meta name="viewport" content="width=device-width, initial-scale=1">')
  parts.push(`<title>${escapeHtml(t('metrics.economic-and-technical-metrics-0', { 0: meta.projectName }))}</title>`)
  parts.push(`<style>${REPORT_CSS}</style>`)
  parts.push('</head>')
  parts.push('<body class="bio-metrics-report">')
  parts.push(t('metrics.h1-economic-and-technical-metrics-h1'))
  parts.push(`<p class="bio-metrics-report-disclaimer">${escapeHtml(t('metrics.calculation-summary-only-not-a-substitute-for'))}</p>`)
  parts.push('<ul class="bio-metrics-report-meta">')
  parts.push(t('metrics.li-project-0-li', { 0: escapeHtml(meta.projectName) }))
  parts.push(t('metrics.li-city-0-li', { 0: escapeHtml(meta.cityName) }))
  parts.push(t('metrics.li-generated-0-li', { 0: escapeHtml(meta.generatedAt) }))
  parts.push(t('metrics.li-area-basis-0-li', { 0: escapeHtml(caliber.areaText) }))
  parts.push(t('metrics.li-footprint-basis-0-li', { 0: escapeHtml(caliber.footprintText) }))
  parts.push(t('metrics.li-net-site-area-source-0-li', { 0: escapeHtml(caliber.netAreaText) }))
  parts.push(t('metrics.li-reference-storey-height-0-li', { 0: escapeHtml(caliber.referenceFloorHeightText) }))
  parts.push(
    t('metrics.li-units-0-li', { 0: escapeHtml(t('metrics.report.units')) }),
  )
  parts.push('</ul>')

  /* 汇总 */
  parts.push(t('metrics.h2-summary-h2'))
  parts.push(
    htmlTable(
      [t('metrics.report.metric-header'), t('metrics.value')],
      [
        [t('metrics.total-floor-area'), formatArea(view.totals.grossArea)],
        [t('metrics.counted-floor-area'), formatArea(view.totals.countedArea)],
        [t('metrics.building-footprint-area'), baseAreaText(view)],
        [t('metrics.building-density'), formatPercent(view.site.density)],
        [t('metrics.floor-area-ratio-far'), formatFar(view.site.far)],
        [t('metrics.tallest-building-height'), formatHeight(view.totals.maxHeightM)],
        [t('metrics.building-count'), buildingCountText(view.totals.buildingCount)],
        [t('metrics.net-site-area'), formatArea(view.site.netArea)],
      ],
    ),
  )

  /* 分业态 */
  parts.push(t('metrics.h2-by-use-type-h2'))
  if (view.byUseType.length === 0) {
    parts.push(t('metrics.p-class-bio-metrics-report-note-no-use-type'))
  } else {
    parts.push(
      htmlTable(
        [t('metrics.use-type'), t('metrics.total-floor-area-2'), t('metrics.counted'), t('metrics.share')],
        view.byUseType.map((group) => [
          typeof group.useType === 'string' ? group.useType : t('metrics.uncategorized'),
          formatArea(group.grossArea),
          formatArea(group.countedArea),
          formatPercent(group.share),
        ]),
      ),
    )
  }

  /* 限值达成 */
  const limitRows = limitEntries(view)
  parts.push(t('metrics.h2-limit-compliance-h2'))
  parts.push(
    htmlTable(
      [t('metrics.report.metric-header'), t('metrics.current-value'), t('metrics.limit'), t('metrics.verdict')],
      limitRows.map((entry) => [
        entry.label,
        entry.currentText,
        entry.limitText,
        statusText(entry.status),
      ]),
      {
        overIndexes: limitRows
          .map((entry, index) => (entry.status === REPORT_STATUS.over ? index : -1))
          .filter((index) => index >= 0),
      },
    ),
  )

  /* 对比表 */
  if (comparison !== null) {
    const base = isRecord(comparison.previous) ? comparison.previous : null
    parts.push(t('metrics.h2-comparison-current-vs-snapshot-h2'))
    parts.push(
      t('metrics.p-class-bio-metrics-report-note-snapshot-0-p', { 0: escapeHtml(
        `${base?.label ?? t('metrics.report.snapshot-header')}${base?.takenAt === null || base?.takenAt === undefined ? '' : t('metrics.report.snapshot-time', { 0: base.takenAt })}`,
      ) }),
    )
    parts.push(
      htmlTable(
        [t('metrics.report.metric-header'), t('metrics.current'), t('metrics.report.snapshot-header'), t('metrics.difference')],
        comparisonRows(comparison).map((row) => [
          row.label,
          row.format(row.current),
          row.format(row.previous),
          row.deltaFormat === 'none' ? MISSING : formatDelta(row.delta, row.deltaFormat),
        ]),
      ),
    )
  }

  /* 快照清单 */
  if (snapshots.length > 0) {
    parts.push(t('metrics.h2-snapshot-list-h2'))
    const rows = snapshots.map((snapshot, index) => {
      const snapshotView = normalizeMetricsInput(snapshot)
      const label = typeof snapshot.label === 'string' ? snapshot.label : t('metrics.unnamed')
      const time = typeof snapshot.takenAt === 'string' ? snapshot.takenAt : MISSING
      if (snapshotView === null) {
        return [String(index + 1), label, time, MISSING, MISSING, MISSING]
      }
      return [
        String(index + 1),
        label,
        time,
        formatFar(snapshotView.site.far),
        formatPercent(snapshotView.site.density),
        formatHeight(snapshotView.totals.maxHeightM),
      ]
    })
    parts.push(
      htmlTable(['#', t('metrics.label'), t('metrics.time'), t('metrics.far'), t('metrics.building-density'), t('metrics.max-height')], rows),
    )
  }

  /* 口径说明 + 免责声明 */
  parts.push(t('metrics.h2-basis-notes-h2'))
  parts.push(
    t('metrics.p-class-bio-metrics-report-note-over-limit-rule') +
      t('metrics.code-current-limit-code-is-compliant-equal-is') +
      t('metrics.union-of-ground-orthographic-footprints-p'),
  )
  if (view.warnings.length > 0) {
    parts.push('<ul class="bio-metrics-report-note">')
    for (const warning of view.warnings) {
      parts.push(`<li>${escapeHtml(warning)}</li>`)
    }
    parts.push('</ul>')
  }
  parts.push('<footer class="bio-metrics-report-footer">')
  parts.push(`<p>${escapeHtml(t('metrics.calculation-summary-only-not-a-substitute-for'))}</p>`)
  parts.push('</footer>')
  parts.push('</body>')
  parts.push('</html>')
  parts.push('')
  return parts.join('\n')
}

/* ─────────────────────────── 分发 ─────────────────────────── */

function utf8Length(text) {
  if (typeof TextEncoder === 'function') return new TextEncoder().encode(text).length
  return text.length
}

/**
 * 按格式生成报表正文 + 文件名（面板 / 命令 / AI 工具共用的唯一入口）。
 *
 * @param {unknown} result 引擎结果或会话快照
 * @param {{ format?: string, snapshots?: object[], comparison?: object, meta?: object }} [options]
 * @returns
 *   | { ok:true, format, fileName, mime, text, bytes }
 *   | { ok:false, reason: string }
 */
export function buildMetricsReport(result, options = {}) {
  const settings = isRecord(options) ? options : {}
  const format = formatOf(settings.format ?? REPORT_FORMAT_MARKDOWN)
  if (format === null) {
    return {
      ok: false,
      reason:
        t('metrics.unsupported-export-format-0', { 0: JSON.stringify(settings.format) }) +
        t('metrics.available-0', { 0: REPORT_FORMATS.map((entry) => entry.id).join(' / ') }),
    }
  }
  const meta = metaOf(settings)
  const snapshotOptions = {
    snapshots: Array.isArray(settings.snapshots) ? settings.snapshots : [],
    meta,
  }
  if (isRecord(settings.comparison)) snapshotOptions.comparison = settings.comparison
  let text
  try {
    if (format.id === REPORT_FORMAT_CSV) text = buildMetricsCsv(result)
    else if (format.id === REPORT_FORMAT_HTML) text = buildMetricsHtml(result, snapshotOptions)
    else text = buildMetricsMarkdown(result, snapshotOptions)
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) }
  }
  return {
    ok: true,
    format: format.id,
    fileName: buildReportFileName({
      format: format.id,
      cityName: meta.cityName,
      generatedAt: meta.generatedAt,
    }),
    mime: format.mime,
    text,
    bytes: utf8Length(text),
  }
}
