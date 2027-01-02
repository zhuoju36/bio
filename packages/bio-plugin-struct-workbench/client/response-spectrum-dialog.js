/**
 * **命名反应谱库对话框**：新建 / 编辑 / 删除可复用的反应谱定义。
 *
 * 布局与材料 / 截面 / 时程函数对话框同构：左列表 + 右表单 + footer
 * （应用 / 确定 / 取消），左侧下方是新建 / 复制 / 删除。
 *
 * | 字段 | 说明 |
 * |---|---|
 * | 名称 | 列表与报告里的可读标识，文档内唯一（工况引用走 id） |
 * | 单位 | `m/s²`（伪加速度谱）或 `m`（位移谱）；决定点列 `value` 的量纲 |
 * | 阻尼比 | 定义级默认值（0 ≤ ζ < 1）；新建工况时预填 `spec.damping` |
 * | 插值 | `linear`（缺省）/ `log-log`；log-log 要求周期与谱值全为正 |
 * | 点列 | 周期（s）- 谱值两列表格；周期严格升序、谱值非负、至少一点 |
 * | 备注 | 只做标注，不参与计算 |
 *
 * ## 为什么谱库与工况分开
 *
 * 同一条规范谱会被多条工况（多方向、多方案）引用。内联在工况里时改谱要逐条
 * 改，漏一条就得到两套不一致的结果且没有任何报错。定义库让"改一处、所有引用
 * 一起变"成为默认行为；工况只写 `spectrumId`，改名也不会让引用悬空。
 *
 * ## 校验分两层
 *
 * 本模块的 `responseSpectrumDraftErrors` 是**即时反馈**（空名 / 重名 / 点列
 * 升序 / 数值 / 阻尼）；服务端（`POST /api/struct/definitions/response-spectrum`）
 * 才是权威：它复用契约包的 `responseSpectrumDefinitionIssues`，与文档校验、
 * 派生层同一份实现。服务端错误原样显示在 footer，**不关闭窗口**。
 */

import { canOpenDialog } from './dialog-open.js'
import { t } from './i18n.js'
import { uniqueDefinitionName } from './definition-defaults.js'

import { createDialogFrame, setSubmitEnabled } from './definitions-dialog.js'
import { createDialogKit, ensureDialogFormStyles, messageOf } from './load-editor-dialog.js'

/** 对话框稳定 id（平台据此保证单实例 + 记忆位置）。 */
export const RESPONSE_SPECTRUM_DIALOG_ID = 'struct-workbench.definitions.response-spectrum'

// P336：表单多了「周期 - 谱值曲线」面板，xwide 的缺省 660 高会把它裁在
// 页脚后面；显式 740 让点列 + 曲线同屏（视口更矮时平台仍会夹到可视区）。
const DIALOG_SIZE = { size: 'xwide', height: 740 }

/** 谱值单位（与契约包 `RESPONSE_SPECTRUM_UNITS` 同值；界面只做显示）。 */
export const SPECTRUM_UNIT_OPTIONS = [
  { value: 'm/s²', get label() { return t('workbench.response-spectrum.unit.acceleration') } },
  { value: 'm', get label() { return t('workbench.response-spectrum.unit.displacement') } },
]

/** 插值方式。 */
export const SPECTRUM_INTERPOLATION_OPTIONS = [
  { value: 'linear', get label() { return t('workbench.response-spectrum.interpolation.linear') } },
  { value: 'log-log', get label() { return t('workbench.response-spectrum.interpolation.log-log') } },
]

function textOf(value) {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
}

function numberFromText(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value !== 'string' || value.trim() === '') return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

/** 一条空定义草稿（单位默认伪加速度、阻尼 0.05）。 */
export function blankResponseSpectrumDraft() {
  return {
    name: '',
    unit: 'm/s²',
    damping: '0.05',
    interpolation: 'linear',
    description: '',
    points: [{ period: '0', value: '' }],
  }
}

/** 默认谱形是示例起点（非规范谱）；打开后应提示用户按工程实际复核或替换。 */
const DEFAULT_SPECTRUM_POINTS = Object.freeze([
  { period: '0', value: '0.1' },
  { period: '0.1', value: '0.25' },
  { period: '0.5', value: '0.25' },
  { period: '1', value: '0.15' },
  { period: '2', value: '0.05' },
])

/** 新建反应谱：唯一名称 + 一组满足升序/非负校验的示例点列。 */
export function newResponseSpectrumDraft(options = {}) {
  const draft = blankResponseSpectrumDraft()
  draft.name = uniqueDefinitionName(
    t('workbench.default-name.response-spectrum'),
    options.existingNames,
  )
  draft.points = DEFAULT_SPECTRUM_POINTS.map((point) => ({ ...point }))
  return draft
}

/** 文档里的命名反应谱 → 编辑草稿（数值存用户键入的字符串）。 */
export function responseSpectrumDraftOf(spectrum) {
  const draft = blankResponseSpectrumDraft()
  if (spectrum === null || typeof spectrum !== 'object') return draft
  const points = Array.isArray(spectrum.points) ? spectrum.points : []
  return {
    name: typeof spectrum.name === 'string' ? spectrum.name : '',
    unit: spectrum.unit === 'm' ? 'm' : 'm/s²',
    damping: textOf(spectrum.damping) === '' ? '0.05' : textOf(spectrum.damping),
    interpolation: spectrum.interpolation === 'log-log' ? 'log-log' : 'linear',
    description: typeof spectrum.description === 'string' ? spectrum.description : '',
    points:
      points.length === 0
        ? [{ period: '0', value: '' }]
        : points.map((point) => ({
            period: textOf(point?.period),
            value: textOf(point?.value),
          })),
  }
}

/** 复制草稿（「复制」按钮用）。 */
export function copyResponseSpectrumDraft(draft) {
  return {
    ...draft,
    name: draft.name.trim() === '' ? '' : t('workbench.auto.11ed043c6f', { p0: draft.name }),
    points: draft.points.map((point) => ({ ...point })),
  }
}

/**
 * 草稿校验：返回 `{ field, message }[]`（空数组 = 可提交）。
 *
 * 字段路径与服务端请求体对齐（`responseSpectrum.points`），界面据此把错误标到
 * 对应控件上。面对畸形草稿不抛异常。
 */
export function responseSpectrumDraftErrors(draft, options = {}) {
  const errors = []
  const push = (field, message) => errors.push({ field, message })
  const name = typeof draft?.name === 'string' ? draft.name.trim() : ''
  if (name === '') push('responseSpectrum.name', t('workbench.response-spectrum.name-required'))
  const spectra = Array.isArray(options.spectra) ? options.spectra : []
  if (
    name !== '' &&
    spectra.some((entry) => entry?.id !== options.selfId && String(entry?.name ?? '').trim() === name)
  ) {
    push('responseSpectrum.name', t('workbench.response-spectrum.name-duplicate', { name }))
  }
  const unit = draft?.unit
  if (unit !== 'm/s²' && unit !== 'm') push('responseSpectrum.unit', t('workbench.response-spectrum.unit-invalid'))
  const damping = numberFromText(draft?.damping)
  if (damping === undefined || damping < 0 || damping >= 1) {
    push('responseSpectrum.damping', t('workbench.response-spectrum.damping-invalid'))
  }
  const logLog = draft?.interpolation === 'log-log'
  const points = Array.isArray(draft?.points) ? draft.points : []
  if (points.length === 0) push('responseSpectrum.points', t('workbench.response-spectrum.points-empty'))
  let previousPeriod
  let positivityReported = false
  for (const [index, point] of points.entries()) {
    const period = numberFromText(point?.period)
    const value = numberFromText(point?.value)
    if (period === undefined || period < 0) {
      push(`responseSpectrum.points.${index}.period`, t('workbench.response-spectrum.period-invalid', { index: index + 1 }))
    } else {
      if (previousPeriod !== undefined && !(period > previousPeriod)) {
        push(
          `responseSpectrum.points.${index}.period`,
          t('workbench.response-spectrum.period-order', { index: index + 1, previous: previousPeriod }),
        )
      }
      previousPeriod = period
      if (logLog && !(period > 0) && !positivityReported) {
        positivityReported = true
        push(`responseSpectrum.points.${index}.period`, t('workbench.response-spectrum.log-log-positive'))
      }
    }
    if (value === undefined || value < 0) {
      push(`responseSpectrum.points.${index}.value`, t('workbench.response-spectrum.value-invalid', { index: index + 1 }))
    } else if (logLog && !(value > 0) && !positivityReported) {
      positivityReported = true
      push(`responseSpectrum.points.${index}.value`, t('workbench.response-spectrum.log-log-positive'))
    }
  }
  return errors
}

/** 草稿 → 服务端请求体里的定义（数值化；非法输入交给校验先拦）。 */
export function responseSpectrumFromDraft(draft) {
  const damping = numberFromText(draft.damping)
  return {
    name: String(draft.name ?? '').trim(),
    unit: draft.unit === 'm' ? 'm' : 'm/s²',
    damping: damping === undefined ? 0.05 : damping,
    ...(draft.interpolation === 'log-log' ? { interpolation: 'log-log' } : {}),
    ...(String(draft.description ?? '').trim() === ''
      ? {}
      : { description: String(draft.description).trim() }),
    points: (Array.isArray(draft.points) ? draft.points : []).map((point) => ({
      period: numberFromText(point.period),
      value: numberFromText(point.value),
    })),
  }
}

/** 列表行摘要：`m/s² · 8 点 · 被 2 个工况引用`。 */
export function responseSpectrumSummary(spectrum, usageCount = 0) {
  const points = Array.isArray(spectrum?.points) ? spectrum.points.length : 0
  const unit = spectrum?.unit === 'm' ? 'm' : 'm/s²'
  const damp = numberFromText(spectrum?.damping)
  return (
    t('workbench.auto.a44a23939a', { p0: unit, p1: points }) +
    (damp === undefined ? '' : ` · ζ=${String(damp)}`) +
    (usageCount > 0 ? t('workbench.auto.6bbff89e66', { p0: usageCount }) : '')
  )
}

/* ── 周期 - 谱值曲线（纯函数 + 原生 SVG，不引入图表库） ─────────── */

/**
 * 曲线画布（viewBox 坐标）。显示时 `width:100%` 等比缩放，所以窄窗口下
 * 仍然完整可见；刻度与字体是 SVG 单位，不随窗口换行。
 */
const SPECTRUM_CHART_WIDTH = 640
const SPECTRUM_CHART_HEIGHT = 208
const SPECTRUM_CHART_PADDING = { top: 14, right: 18, bottom: 36, left: 60 }
/** 谱值轴顶部留 8% 余量：峰值贴着上边框会看不清点。 */
const SPECTRUM_CHART_HEADROOM = 1.08

/** 刻度步长取 1 / 2 / 5 × 10^n，保证刻度是"好读的圆整数"。 */
function niceTickStep(span, target) {
  const rough = span / Math.max(1, target)
  if (!Number.isFinite(rough) || rough <= 0) return 1
  const magnitude = 10 ** Math.floor(Math.log10(rough))
  const residual = rough / magnitude
  const factor = residual >= 5 ? 10 : residual >= 2 ? 5 : residual >= 1 ? 2 : 1
  return factor * magnitude
}

function decimalsForStep(step) {
  if (!(step > 0)) return 0
  return Math.min(6, Math.max(0, Math.ceil(-Math.log10(step)) + 1))
}

/** 数字 → 刻度文字：去尾零，避免「0.30000000000004」。 */
function formatChartNumber(value, decimals = 3) {
  if (!Number.isFinite(value)) return ''
  const text = value.toFixed(decimals)
  return text.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1')
}

/**
 * 区间内的刻度值（含端点附近），最多 12 个。
 *
 * 纯函数：同一组参数永远得到同一串刻度，真机与单测可逐值比对。
 */
function tickValues(min, max, target = 5) {
  if (!Number.isFinite(min) || !Number.isFinite(max) || !(max > min)) {
    return Number.isFinite(min) ? [min] : []
  }
  const step = niceTickStep(max - min, target)
  const decimals = decimalsForStep(step)
  const start = Math.ceil(min / step - 1e-9) * step
  const values = []
  for (let value = start; value <= max + step * 1e-9 && values.length < 12; value += step) {
    values.push(Number(value.toFixed(decimals)))
  }
  return values.length > 0 ? values : [min, max]
}

/**
 * 草稿点列 → 曲线几何（纯函数）。
 *
 * 只画**有效**点（周期有限且 ≥ 0、谱值有限且 ≥ 0）；非法/空格不参与绘图。
 * 点按周期升序排列后再连线（与点列校验的"严格升序"是两件事：这里只保证
 * 画出来的折线不会来回折返，校验仍按用户输入顺序报错）。
 *
 * 返回 `{ empty, reason, points, path, xTicks, yTicks, plot, domain, ... }`：
 *  - `empty === true` 时 `reason` 是 `'empty'`（没有点）或 `'invalid'`
 *    （有点但全非法），界面据此显示空态；
 *  - `points[i].x/y` 是 viewBox 坐标，`path` 是 SVG path 的 `d`；
 *  - `domain` 是实际画出的坐标范围（单测断言用）。
 *
 * @param {Array<{period?: string|number, value?: string|number}>} points
 * @param {{unit?: 'm'|'m/s²', width?: number, height?: number}} [options]
 */
export function spectrumChartModel(points, options = {}) {
  const width = Number.isFinite(options.width) && options.width > 0
    ? options.width
    : SPECTRUM_CHART_WIDTH
  const height = Number.isFinite(options.height) && options.height > 0
    ? options.height
    : SPECTRUM_CHART_HEIGHT
  const unit = options.unit === 'm' ? 'm' : 'm/s²'
  const rawPoints = Array.isArray(points) ? points : []
  const padding = { ...SPECTRUM_CHART_PADDING }
  const plot = {
    x: padding.left,
    y: padding.top,
    width: Math.max(1, width - padding.left - padding.right),
    height: Math.max(1, height - padding.top - padding.bottom),
  }
  const base = {
    width,
    height,
    padding,
    plot,
    unit,
    totalCount: rawPoints.length,
    invalidCount: 0,
    empty: true,
    reason: 'empty',
    points: [],
    path: '',
    xTicks: [],
    yTicks: [],
    domain: null,
  }

  const parsed = []
  for (const [index, point] of rawPoints.entries()) {
    const period = numberFromText(point?.period)
    const value = numberFromText(point?.value)
    if (period === undefined || period < 0) continue
    if (value === undefined || value < 0) continue
    parsed.push({ index, period, value })
  }
  base.invalidCount = rawPoints.length - parsed.length
  if (parsed.length === 0) {
    // 新建草稿只有一个"周期 0、谱值空"的占位点：还没输入谱值时是**空态**，
    // 不是"非法"——别一打开就报错。用户真的填了非数字/负数才算非法。
    const typedValue = rawPoints.some(
      (point) => typeof point?.value === 'number' || String(point?.value ?? '').trim() !== '',
    )
    return { ...base, reason: typedValue ? 'invalid' : 'empty' }
  }
  parsed.sort((left, right) => left.period - right.period || left.index - right.index)

  const periods = parsed.map((entry) => entry.period)
  const values = parsed.map((entry) => entry.value)
  let periodMin = Math.min(...periods)
  let periodMax = Math.max(...periods)
  if (!(periodMax > periodMin)) {
    // 单点 / 所有周期相同：给一根 0.5 s 的对称小窗口，点落在中间。
    periodMin = Math.max(0, periodMin - 0.5)
    periodMax = periodMax + 0.5
  }
  const valueMin = 0
  let valueMax = Math.max(...values) * SPECTRUM_CHART_HEADROOM
  if (!Number.isFinite(valueMax) || !(valueMax > 0)) valueMax = 1

  const xOf = (period) =>
    plot.x + ((period - periodMin) / (periodMax - periodMin)) * plot.width
  const yOf = (value) =>
    plot.y + plot.height - ((value - valueMin) / (valueMax - valueMin)) * plot.height

  const chartPoints = parsed.map((entry) => ({
    index: entry.index,
    period: entry.period,
    value: entry.value,
    x: Number(xOf(entry.period).toFixed(2)),
    y: Number(yOf(entry.value).toFixed(2)),
  }))
  const path = chartPoints.length < 2
    ? ''
    : chartPoints
        .map((entry, index) => `${index === 0 ? 'M' : 'L'}${entry.x} ${entry.y}`)
        .join(' ')
  const xStep = niceTickStep(periodMax - periodMin, 5)
  const yStep = niceTickStep(valueMax - valueMin, 5)
  const xTicks = tickValues(periodMin, periodMax, 5).map((value) => ({
    value,
    x: Number(xOf(value).toFixed(2)),
    label: formatChartNumber(value, decimalsForStep(xStep) + 1),
  }))
  const yTicks = tickValues(valueMin, valueMax, 5).map((value) => ({
    value,
    y: Number(yOf(value).toFixed(2)),
    label: formatChartNumber(value, decimalsForStep(yStep) + 1),
  }))

  return {
    ...base,
    empty: false,
    reason: null,
    invalidCount: rawPoints.length - parsed.length,
    points: chartPoints,
    path,
    xTicks,
    yTicks,
    domain: { periodMin, periodMax, valueMin, valueMax },
  }
}

/**
 * 把曲线画进 `host`：SVG 折线 + 坐标轴 + 刻度 + 单位、每个数据点一个小圆点；
 * 空/非法点列显示空态文字。返回本次的几何模型（测试可直接断言点数/范围）。
 *
 * 不依赖任何图表库：只用 `createElementNS` 建 SVG 节点，颜色/线宽全部由
 * 注入样式里的 `--bio-*` token 决定（深浅色主题自动跟随）。
 */
function renderSpectrumChart(host, doc, points, unit) {
  const model = spectrumChartModel(points, { unit })
  host.replaceChildren()
  host.setAttribute('data-chart-empty', model.empty ? 'true' : 'false')
  if (model.empty) {
    const note = doc.createElement('p')
    note.className = 'rs-chart-empty'
    note.textContent = t(
      model.reason === 'invalid'
        ? 'workbench.response-spectrum.chart-invalid'
        : 'workbench.response-spectrum.chart-empty',
    )
    host.append(note)
    host.setAttribute('aria-label', note.textContent)
    return model
  }

  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('class', 'rs-chart-svg')
  svg.setAttribute('viewBox', `0 0 ${String(model.width)} ${String(model.height)}`)
  svg.setAttribute('role', 'img')
  svg.setAttribute(
    'aria-label',
    t('workbench.response-spectrum.chart-summary', {
      count: String(model.points.length),
      periodMin: formatChartNumber(model.domain.periodMin, 3),
      periodMax: formatChartNumber(model.domain.periodMax, 3),
      valueMax: formatChartNumber(model.domain.valueMax, 3),
      unit: model.unit,
    }),
  )
  const add = (tag, attributes) => {
    const node = doc.createElementNS('http://www.w3.org/2000/svg', tag)
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value))
    svg.append(node)
    return node
  }

  // 网格线先画，折线与点在网格之上。
  for (const tick of model.xTicks) {
    add('line', {
      class: 'rs-chart-grid',
      x1: tick.x,
      x2: tick.x,
      y1: model.plot.y,
      y2: model.plot.y + model.plot.height,
    })
  }
  for (const tick of model.yTicks) {
    add('line', {
      class: 'rs-chart-grid',
      x1: model.plot.x,
      x2: model.plot.x + model.plot.width,
      y1: tick.y,
      y2: tick.y,
    })
  }
  // 坐标轴：只画左、下两条，避免四边框。
  add('line', {
    class: 'rs-chart-axis',
    x1: model.plot.x,
    x2: model.plot.x,
    y1: model.plot.y,
    y2: model.plot.y + model.plot.height,
  })
  add('line', {
    class: 'rs-chart-axis',
    x1: model.plot.x,
    x2: model.plot.x + model.plot.width,
    y1: model.plot.y + model.plot.height,
    y2: model.plot.y + model.plot.height,
  })
  for (const tick of model.xTicks) {
    const text = add('text', {
      class: 'rs-chart-tick',
      x: tick.x,
      y: model.plot.y + model.plot.height + 14,
      'text-anchor': 'middle',
    })
    text.textContent = tick.label
  }
  for (const tick of model.yTicks) {
    const text = add('text', {
      class: 'rs-chart-tick',
      x: model.plot.x - 6,
      y: tick.y + 3,
      'text-anchor': 'end',
    })
    text.textContent = tick.label
  }
  const xLabel = add('text', {
    class: 'rs-chart-axis-label',
    x: model.plot.x + model.plot.width / 2,
    y: model.height - 6,
    'text-anchor': 'middle',
  })
  xLabel.textContent = t('workbench.response-spectrum.chart-axis-period')
  const yLabel = add('text', {
    class: 'rs-chart-axis-label',
    x: 12,
    y: model.plot.y + model.plot.height / 2,
    'text-anchor': 'middle',
    transform: `rotate(-90 12 ${String(model.plot.y + model.plot.height / 2)})`,
  })
  yLabel.textContent = t('workbench.response-spectrum.chart-axis-value', { unit: model.unit })

  if (model.path !== '') {
    add('path', { class: 'rs-chart-line', d: model.path })
  }
  for (const point of model.points) {
    const circle = add('circle', {
      class: 'rs-chart-point',
      cx: point.x,
      cy: point.y,
      r: 2.6,
    })
    const title = doc.createElementNS('http://www.w3.org/2000/svg', 'title')
    title.textContent = t('workbench.response-spectrum.chart-point', {
      period: formatChartNumber(point.period, 3),
      value: formatChartNumber(point.value, 3),
      unit: model.unit,
    })
    circle.append(title)
  }
  host.append(svg)
  host.setAttribute('aria-label', svg.getAttribute('aria-label'))
  return model
}

/** 曲线面板样式：只用 token（深浅主题自动跟随），SVG 宽度随容器缩放。 */
export const RESPONSE_SPECTRUM_STYLES = `
.rs-points-title {
  margin-top: var(--bio-space-1);
  color: var(--bio-text-dim);
  font-size: var(--bio-font-sm);
  font-weight: 600;
}

/* 点列：序号 / 周期 / 谱值 / 删除 四列一行，行高与表单其它行一致。
   之前点行没有样式，每个输入框独占一整行，3 个点就把曲线挤出可视区。 */
.rs-points-host {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.rs-point-row {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr) minmax(0, 1fr) 24px;
  gap: 6px;
  align-items: center;
}

.rs-point-row > .bio-ui-input {
  width: 100%;
  min-width: 0;
}

/* 原生 input 带 rs-period / rs-value 类（kit.number 的 className 落在 input 上）。 */
.rs-point-row .rs-period,
.rs-point-row .rs-value {
  width: 100%;
  box-sizing: border-box;
}

.rs-point-index {
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  text-align: right;
}

.rs-point-remove {
  justify-self: start;
  width: 24px;
  min-width: 24px;
  padding: 0;
}

.rs-chart {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  margin-top: var(--bio-space-2);
  padding: var(--bio-space-1) var(--bio-space-2) var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-bg);
}

.rs-chart-title {
  color: var(--bio-text-dim);
  font-size: var(--bio-font-sm);
  font-weight: 600;
}

.rs-chart-body { min-height: 120px; }

/* viewBox + width:100%：容器变窄时整张图等比缩小，不出现横向滚动条。 */
.rs-chart-svg {
  display: block;
  width: 100%;
  height: auto;
}

.rs-chart-grid { stroke: var(--bio-line); stroke-width: 1; }
.rs-chart-axis { stroke: var(--bio-muted); stroke-width: 1; }
.rs-chart-tick,
.rs-chart-axis-label { fill: var(--bio-muted); font-size: 10px; }
.rs-chart-line {
  fill: none;
  stroke: var(--bio-accent);
  stroke-width: 1.6;
  vector-effect: non-scaling-stroke;
}
.rs-chart-point {
  fill: var(--bio-bg);
  stroke: var(--bio-accent);
  stroke-width: 1.4;
  vector-effect: non-scaling-stroke;
}
.rs-chart-empty {
  margin: 0;
  padding: var(--bio-space-3) 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-sm);
  text-align: center;
}
`

const styledSpectrumDocuments = new WeakSet()

/** 注入曲线 / 点列样式；没有注入器的旧宿主只失去观感。 */
function ensureResponseSpectrumStyles(api, doc) {
  if (doc === null || doc === undefined || styledSpectrumDocuments.has(doc)) return
  if (typeof api?.injectStylesOnce !== 'function') return
  try {
    api.injectStylesOnce('bio-workbench.response-spectrum', RESPONSE_SPECTRUM_STYLES, { doc })
    styledSpectrumDocuments.add(doc)
  } catch (error) {
    console.warn('[bio-workbench-client] 反应谱样式注入失败', error)
  }
}

/**
 * 打开命名反应谱库对话框。
 *
 * @param {object} api 客户端插件 facade（必须有 `openDialog`）
 * @param {{source?: object, store?: object, spectrum?: object, confirm?: Function, onSaved?: Function}} [options]
 */
export function openResponseSpectrumDialog(api, options = {}) {
  if (!canOpenDialog(api)) {
    throw new Error('openResponseSpectrumDialog 需要对话框能力（api.openDialogShell / api.openDialog）：请在客户端插件 facade 上转发平台对话框能力。')
  }
  const source =
    options.source ?? (api.structWorkbench !== null && typeof api.structWorkbench === 'object'
      ? api.structWorkbench
      : undefined)
  if (
    source === undefined ||
    typeof source.definitions !== 'function' ||
    typeof source.saveResponseSpectrum !== 'function'
  ) {
    api.notify?.(t('workbench.response-spectrum.no-source'), 'error')
    return undefined
  }

  let snapshot = null
  let currentId = null
  let draft = newResponseSpectrumDraft()
  let dirty = false
  let saving = false
  let closed = false

  const frame = createDialogFrame(api, {
    id: RESPONSE_SPECTRUM_DIALOG_ID,
    title: t('workbench.response-spectrum.dialog-title'),
    ...DIALOG_SIZE,
    listTitle: t('workbench.response-spectrum.list-title'),
    newLabel: t('workbench.response-spectrum.new'),
    store: options.store,
    onLockChange: () => refresh(),
    confirm: options.confirm,
    isDirty: () => dirty && !closed,
    onClose: () => {
      closed = true
    },
    onNew: async () => {
      if (!(await confirmDiscard())) return
      const existingNames = Array.isArray(snapshot?.responseSpectra)
        ? snapshot.responseSpectra.map((item) => item?.name)
        : []
      currentId = null
      draft = newResponseSpectrumDraft({ existingNames })
      dirty = false
      renderForm()
      renderList()
    },
    onCopy: async () => {
      if (!(await confirmDiscard())) return
      currentId = null
      draft = copyResponseSpectrumDraft(draft)
      dirty = true
      renderForm()
      renderList()
    },
    onDelete: () => {
      void removeCurrent()
    },
  })
  const doc = frame.doc
  const kit = createDialogKit(api, doc)
  ensureDialogFormStyles(api, doc)
  ensureResponseSpectrumStyles(api, doc)

  const nameInput = kit.text({
    className: 'rs-name',
    value: draft.name,
    placeholder: t('workbench.response-spectrum.name-placeholder'),
  })
  const unitSelect = kit.select({ className: 'rs-unit', options: SPECTRUM_UNIT_OPTIONS, value: draft.unit })
  const dampingInput = kit.number({ className: 'rs-damping', value: draft.damping })
  const interpolationSelect = kit.select({
    className: 'rs-interpolation',
    options: SPECTRUM_INTERPOLATION_OPTIONS,
    value: draft.interpolation,
  })
  const descriptionInput = kit.text({
    className: 'rs-description',
    value: draft.description,
    placeholder: t('workbench.response-spectrum.description-placeholder'),
  })

  const nameField = kit.field({ label: t('workbench.response-spectrum.name'), control: nameInput })
  const unitField = kit.field({ label: t('workbench.response-spectrum.unit'), row: true, control: unitSelect })
  const dampingField = kit.field({ label: t('workbench.response-spectrum.damping'), row: true, control: dampingInput })
  const interpolationField = kit.field({
    label: t('workbench.response-spectrum.interpolation'),
    row: true,
    control: interpolationSelect,
  })
  const descriptionField = kit.field({
    label: t('workbench.response-spectrum.description'),
    control: descriptionInput,
  })

  const pointsHost = kit.element('div', 'rs-points-host')
  const pointsTitle = kit.element('div', 'rs-points-title', t('workbench.response-spectrum.points-title'))
  const addPointButton = kit.button({
    label: t('workbench.response-spectrum.add-point'),
    className: 'rs-add-point',
    size: 'sm',
    variant: 'secondary',
    onClick: () => {
      const last = draft.points[draft.points.length - 1]
      const previous = last === undefined ? undefined : numberFromText(last.period)
      draft.points = [
        ...draft.points,
        { period: previous === undefined ? '' : String(previous + 0.1), value: '' },
      ]
      dirty = true
      renderForm()
      refresh()
    },
  })
  // 曲线面板：当前草稿点列的 period → value 折线。刷新与点列编辑同一入口
  //（refresh()），所以改点、换谱、重开窗口都会重画。
  const chartPanel = kit.element('section', 'rs-chart')
  const chartTitle = kit.element('div', 'rs-chart-title', t('workbench.response-spectrum.chart-title'))
  const chartHost = kit.element('div', 'rs-chart-body')
  chartPanel.setAttribute('aria-label', t('workbench.response-spectrum.chart-title'))
  chartPanel.append(chartTitle, chartHost)

  const usageText = kit.note('rs-usage', '', 'muted')
  const fieldsError = kit.note('rs-fields-error', '', 'error')
  fieldsError.hidden = true

  frame.formPane.append(
    nameField.element,
    unitField.element,
    dampingField.element,
    interpolationField.element,
    descriptionField.element,
    pointsTitle,
    pointsHost,
    addPointButton.element,
    chartPanel,
    fieldsError,
    usageText,
  )
  // 初始空草稿也要有明确的空态（而不是一块空白面板）。
  renderSpectrumChart(chartHost, doc, draft.points, draft.unit)

  const fields = new Map([
    ['responseSpectrum.name', { control: nameInput, field: nameField }],
    ['responseSpectrum.unit', { control: unitSelect, field: unitField }],
    ['responseSpectrum.damping', { control: dampingInput, field: dampingField }],
    ['responseSpectrum.interpolation', { control: interpolationSelect, field: interpolationField }],
  ])

  async function confirmDiscard() {
    if (!dirty) return true
    if (frame.confirm === undefined) return true
    return (
      (await frame.confirm(t('workbench.response-spectrum.discard'), {
        title: t('workbench.response-spectrum.discard-title'),
        detail: t('workbench.response-spectrum.discard-detail'),
        confirmLabel: t('workbench.response-spectrum.discard-confirm'),
        tone: 'danger',
      })) === true
    )
  }

  for (const [fieldKey, entry] of fields) {
    entry.control.native.addEventListener('input', () => {
      if (fieldKey === 'responseSpectrum.name') draft.name = entry.control.value
      else if (fieldKey === 'responseSpectrum.unit') draft.unit = entry.control.value
      else if (fieldKey === 'responseSpectrum.damping') draft.damping = entry.control.value
      else draft.interpolation = entry.control.value
      dirty = true
      refresh()
    })
    entry.control.native.addEventListener('change', () => {
      if (fieldKey === 'responseSpectrum.unit') draft.unit = entry.control.value
      if (fieldKey === 'responseSpectrum.interpolation') {
        draft.interpolation = entry.control.value
        dirty = true
        renderForm()
      }
      refresh()
    })
  }
  descriptionInput.native.addEventListener('input', () => {
    draft.description = descriptionInput.value
    dirty = true
  })
  frame.cancelButton.addEventListener('click', () => frame.handle.close())
  frame.applyButton.addEventListener('click', () => {
    void save(false)
  })
  frame.confirmButton.addEventListener('click', () => {
    void save(true)
  })

  function currentValidation() {
    return {
      errors: responseSpectrumDraftErrors(draft, {
        ...(snapshot === null ? {} : { spectra: snapshot.responseSpectra }),
        ...(currentId === null ? {} : { selfId: currentId }),
      }),
    }
  }

  function updateUsage() {
    if (snapshot === null || currentId === null) {
      usageText.textContent = currentId === null ? t('workbench.response-spectrum.new-note') : ''
      return
    }
    const count = snapshot.usage?.responseSpectra?.[String(currentId)] ?? 0
    usageText.textContent = t('workbench.response-spectrum.usage', { count })
  }

  function refresh() {
    const validation = currentValidation()
    const firstByField = new Map()
    for (const error of validation.errors) {
      if (!firstByField.has(error.field)) firstByField.set(error.field, error.message)
    }
    for (const [fieldKey, entry] of fields) {
      const invalid = firstByField.has(fieldKey)
      entry.control.setInvalid(invalid)
      entry.field?.setError(invalid ? firstByField.get(fieldKey) : '')
    }
    // 点列错误没有独立控件句柄：把第一条挂到表格上方的说明里。
    const pointError = validation.errors.find((error) => error.field.startsWith('responseSpectrum.points'))
    fieldsError.textContent = pointError?.message ?? ''
    fieldsError.hidden = pointError === undefined
    setSubmitEnabled(frame, !saving && validation.errors.length === 0)
    frame.setApplyLabel(saving ? t('workbench.dialog.saving') : t('dialog.apply'))
    frame.setConfirmLabel(saving ? t('workbench.dialog.saving') : t('dialog.ok'))
    frame.copyButton.disabled = saving
    frame.deleteButton.disabled = saving || frame.locked || currentId === null
    frame.handle.setTitleSuffix(dirty ? frame.dirtyMark : null)
    updateUsage()
    // 点列 / 单位变化立即重画曲线（与校验同一个入口，避免两套失效条件）。
    renderSpectrumChart(chartHost, doc, draft.points, draft.unit)
  }

  /** 重建点列表格（增删行时重建；单格编辑只改草稿，不重建以免丢焦点）。 */
  function renderPoints() {
    pointsHost.replaceChildren()
    for (const [index, point] of draft.points.entries()) {
      const row = kit.element('div', `rs-point-row rs-point-row-${index}`)
      const period = kit.number({ className: `rs-period rs-period-${index}`, value: point.period })
      period.native.addEventListener('input', () => {
        draft.points[index] = { ...draft.points[index], period: period.value }
        dirty = true
        refresh()
      })
      const value = kit.number({ className: `rs-value rs-value-${index}`, value: point.value })
      value.native.addEventListener('input', () => {
        draft.points[index] = { ...draft.points[index], value: value.value }
        dirty = true
        refresh()
      })
      const remove = kit.button({
        label: '×',
        className: `rs-point-remove rs-point-remove-${index}`,
        size: 'sm',
        variant: 'danger',
        title: t('workbench.response-spectrum.remove-point', { index: index + 1 }),
        onClick: () => {
          draft.points = draft.points.filter((_item, at) => at !== index)
          dirty = true
          renderForm()
          refresh()
        },
      })
      row.append(
        kit.element('span', 'rs-point-index', String(index + 1)),
        period.element,
        value.element,
        remove.element,
      )
      pointsHost.append(row)
    }
  }

  function renderForm() {
    nameInput.setValue(draft.name)
    unitSelect.setValue(draft.unit)
    dampingInput.setValue(draft.damping)
    interpolationSelect.setValue(draft.interpolation)
    descriptionInput.setValue(draft.description)
    renderPoints()
    refresh()
  }

  function renderList() {
    const spectra = snapshot === null ? [] : (snapshot.responseSpectra ?? [])
    frame.setListCount(spectra.length)
    frame.listNode.replaceChildren()
    if (spectra.length === 0) {
      frame.listNode.append(
        kit.note('bio-dialog-list-empty rs-list-empty', t('workbench.response-spectrum.empty')),
      )
      return
    }
    for (const spectrum of spectra) {
      const count = snapshot?.usage?.responseSpectra?.[String(spectrum?.id)] ?? 0
      const row = kit.button({
        label: `${String(spectrum?.name ?? '')} · ${responseSpectrumSummary(spectrum, count)}`,
        className: 'rs-list-item bio-dialog-list-item',
        variant: 'ghost',
        onClick: () => {
          if (spectrum?.id === currentId) return
          void (async () => {
            if (!(await confirmDiscard())) return
            selectSpectrum(spectrum?.id)
          })()
        },
      })
      row.element.value = String(spectrum?.id ?? '')
      if (spectrum?.id === currentId) row.element.className += ' is-active'
      frame.listNode.append(row.element)
    }
  }

  function selectSpectrum(id) {
    const spectra = snapshot === null ? [] : (snapshot.responseSpectra ?? [])
    const spectrum = spectra.find((item) => item?.id === id)
    if (spectrum === undefined) return
    currentId = spectrum.id
    draft = responseSpectrumDraftOf(spectrum)
    dirty = false
    renderForm()
    renderList()
  }

  async function reload(selectId) {
    const result = await source.definitions()
    if (closed) return
    if (!result?.ok) {
      frame.listNode.replaceChildren(
        kit.note(
          'rs-list-error',
          t('workbench.response-spectrum.load-failed', {
            message: result?.error?.message ?? '?',
          }),
          'error',
        ),
      )
      return
    }
    snapshot = result.definitions
    renderList()
    if (selectId !== undefined) {
      selectSpectrum(selectId)
      return
    }
    const spectra = snapshot.responseSpectra ?? []
    if (currentId !== null && spectra.some((item) => item?.id === currentId)) {
      selectSpectrum(currentId)
    } else if (spectra.length > 0) {
      selectSpectrum(spectra[0].id)
    } else {
      currentId = null
      draft = newResponseSpectrumDraft()
      dirty = false
      renderForm()
    }
  }

  async function save(closeAfter) {
    if (saving) return false
    const validation = currentValidation()
    if (validation.errors.length > 0) {
      refresh()
      return false
    }
    const definition = responseSpectrumFromDraft(draft)
    saving = true
    frame.footerError.textContent = ''
    refresh()
    const payload = {
      action: currentId === null ? 'create' : 'update',
      ...(currentId === null ? {} : { id: currentId }),
      responseSpectrum: definition,
    }
    let result
    try {
      result = await source.saveResponseSpectrum(payload)
    } catch (error) {
      result = { ok: false, error: { code: 'save-failed', message: messageOf(error) } }
    }
    saving = false
    if (!result?.ok) {
      frame.footerError.textContent = result?.error?.message ?? t('workbench.response-spectrum.save-failed')
      refresh()
      return false
    }
    currentId = result.id
    dirty = false
    await reload(result.id)
    frame.footerError.textContent = ''
    api.setStatus?.(t('workbench.response-spectrum.saved', { name: definition.name, id: result.id }))
    options.onSaved?.()
    if (closeAfter) frame.handle.close()
    return true
  }

  async function removeCurrent() {
    if (currentId === null || saving) return
    const name = draft.name || `#${currentId}`
    if (
      frame.confirm !== undefined &&
      (await frame.confirm(t('workbench.response-spectrum.delete-confirm', { name }), {
        title: t('workbench.response-spectrum.delete-title'),
        detail: t('workbench.response-spectrum.delete-detail'),
        confirmLabel: t('workbench.response-spectrum.delete-confirm-label'),
        tone: 'danger',
      })) !== true
    ) {
      return
    }
    saving = true
    frame.footerError.textContent = ''
    refresh()
    let result
    try {
      result = await source.saveResponseSpectrum({ action: 'delete', id: currentId })
    } catch (error) {
      result = { ok: false, error: { code: 'delete-failed', message: messageOf(error) } }
    }
    saving = false
    if (!result?.ok) {
      // 被工况引用时服务端点名工况：原样显示，窗口保持打开让用户去改引用。
      frame.footerError.textContent = result?.error?.message ?? t('workbench.response-spectrum.delete-failed')
      refresh()
      return
    }
    dirty = false
    currentId = null
    draft = newResponseSpectrumDraft()
    await reload(undefined)
    frame.footerError.textContent = ''
    api.setStatus?.(t('workbench.response-spectrum.deleted', { name }))
  }

  void reload(options.spectrum?.id)
  return frame.handle
}
