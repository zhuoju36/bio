/**
 * 时程结果的**视图数据**与**时间-位移曲线**（结果面板用）。
 *
 * ## 为什么视图数据与绘图分开
 *
 * `results.js` 的渲染函数是纯函数（状态 → vnode），Node 测试不需要真浏览器；
 * canvas 是唯一必须碰真实 DOM 的地方。所以：
 *  - `buildTimeHistoryView` / `timeHistorySeries` 是**纯函数**：峰值表行、坐标轴范围、
 *    选中自由度、体积保护提示都在这里算好，测试直接断言；
 *  - `drawTimeHistoryCurve` 只在挂载时拿 canvas 2D 上下文画（测试用假上下文记录调用，
 *    断言坐标轴文字与折线真的画了）。
 *
 * ## 画布而不是 SVG 的理由
 *
 * 不引新依赖。仓库的极简 vdom（`vdom.js`）用 `document.createElement` 建节点，
 * 而 SVG 子节点必须走 `createElementNS` 才有命名空间；为一个曲线图改公共渲染器
 * 的风险大于收益。canvas 只需要一个 `<canvas>` 元素 + `getContext('2d')`，
 * 不依赖 vdom 扩展，也不把几千个点变成几千个 DOM 节点。
 *
 * ## 图上的坐标轴标注
 *
 * - 横轴：时间 `t (s)`，范围 `0 … steps × dt`；
 * - 纵轴：按**所选自由度的物理量**——平动是位移 `(mm)`（文档层 SI 米 → 界面 mm，
 *   换算只在 `units.js`；这里调用它的同一套显示规则），转动是转角 `(rad)`。
 *
 * 平移 / 转动**不能混画**：1.5e-3 m 与 1.5e-3 rad 谁大谁小没有工程意义，
 * 量纲也已经错了。所以一次只画一个自由度，峰值表里两者用各自的单位格式。
 *
 * ## 体积
 *
 * 画布只画当前选中的**一个**自由度（`steps + 1` 个点），不是整条历史。
 * 折线按像素宽度抽稀（最多 {@link CURVE_MAX_POINTS} 个点）：几万步的时程按
 * 一帧一点画既没有新增信息，也会让挂载明显变慢。
 */

import { t } from './i18n.js'
import { formatNumber, toDisplayLength, toDisplayRotation } from './units.js'

/** 峰值表最多列多少行（按峰值绝对值降序）。 */
export const TIME_HISTORY_TOP_PEAKS = 20

/** 曲线上最多画多少个点（超过时按等距抽稀）。 */
export const CURVE_MAX_POINTS = 2000

/** 画布内部像素尺寸（CSS 宽度 100%，浏览器按容器缩放）。 */
export const CURVE_WIDTH = 680
export const CURVE_HEIGHT = 200

/** 每结点自由度分量名（`dof` 是每结点序号 0..5）。 */
export const COMPONENT_NAMES = Object.freeze(['uX', 'uY', 'uZ', 'θX', 'θY', 'θZ'])

/** 前 3 个分量是平动（m），之后是转动（rad）。 */
export const TRANSLATION_DOF_COUNT = 3

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function asArray(value) {
  return Array.isArray(value) ? value : []
}

/** 分量名；越界返回 `undefined`（调用方据此报"结果形状无法解释"）。 */
export function componentName(component) {
  return Number.isInteger(component) && component >= 0 && component < COMPONENT_NAMES.length
    ? COMPONENT_NAMES[component]
    : undefined
}

/** 该分量是否是平动（位移 mm）；转动返回 `false`。 */
export function isTranslationComponent(component) {
  return Number.isInteger(component) && component >= 0 && component < TRANSLATION_DOF_COUNT
}

/**
 * 全局自由度下标 → `{ node, component, location }`；`dofs` 非法时返回 `undefined`。
 *
 * `i = (结点 − 1) × dofs + 分量`（与静力结果同一套扁排）。没有 `dofs` 就无法
 * 把分量对应到结点／物理量，这时**不猜**：界面显示"分量 #i"，坐标轴按位移画
 * 并注明"自由度编号无法解释"。
 */
export function locateDof(index, dofs) {
  if (!Number.isInteger(index) || index < 0) return undefined
  if (!Number.isInteger(dofs) || dofs < 1 || dofs > COMPONENT_NAMES.length) return undefined
  const node = Math.floor(index / dofs) + 1
  const component = index % dofs
  const name = componentName(component)
  if (name === undefined) return undefined
  return { node, component, location: t('workbench.th.location', { node, name }) }
}

/** 峰值的显示文本（平动 mm / 转动 rad；非有限值原样标注，不归零）。 */
export function peakText(value, component) {
  if (value === undefined) return '—'
  return isTranslationComponent(component) ? toDisplayLength(value) : toDisplayRotation(value)
}

/** 该分量的纵轴标题。 */
export function axisTitleOf(component) {
  return isTranslationComponent(component)
    ? t('workbench.th.axis-displacement')
    : t('workbench.th.axis-rotation')
}

/**
 * 时程结果 → 峰值表行 + 选中自由度 + 状态说明。
 *
 * 返回形状：
 * ```js
 * {
 *   kind: 'time-history',
 *   caseName, dt, steps,
 *   rows: [{ dof, dofText, location, valueText, magnitude, selected }],
 *   selected: { dof, location, unit, axisTitle } | null,
 *   problems: string[],   // 结果形状坏掉的原因（有它就没有 rows）
 *   notes: string[],      // 体积保护 / 缺历史 / dofs 无法解释
 *   emptyText: string,
 *   history,              // 原始序列化结果（渲染曲线时按需取一个自由度）
 *   onSelect(dof),        // 点峰值表行切换曲线（闭包捕获面板 ui；无 ui 时是 no-op）
 * }
 * ```
 */
/** 读 `groundMotion` 摘要；形状不认识返回 `undefined`（不抛、不猜默认方向）。 */
function groundMotionOf(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const dof = value.dof
  const kind = value.kind
  if (dof !== 'UX' && dof !== 'UY' && dof !== 'UZ') return undefined
  if (kind !== 'const' && kind !== 'linear' && kind !== 'trig' && kind !== 'table') return undefined
  const pointCount = Number.isInteger(value.pointCount) && value.pointCount >= 0 ? value.pointCount : undefined
  return pointCount === undefined ? { dof, kind } : { dof, kind, pointCount }
}

export function buildTimeHistoryView(timeHistory, dofs, options = {}) {
  const problems = []
  const notes = []
  const onSelect = typeof options.onSelect === 'function' ? options.onSelect : () => {}

  if (timeHistory === null || typeof timeHistory !== 'object' || Array.isArray(timeHistory)) {
    return {
      kind: 'time-history',
      caseName: '',
      dt: undefined,
      steps: undefined,
      dofs,
      rows: [],
      selected: null,
      problems: [t('workbench.th.bad-shape')],
      notes: [],
      emptyText: t('workbench.th.empty'),
      history: undefined,
      onSelect,
    }
  }

  // 地面运动摘要：缺省 = 不含。形状坏掉不猜（宁可不显示，也不编一个方向）。
  const groundMotion = groundMotionOf(timeHistory.groundMotion)

  const caseName =
    typeof timeHistory.caseName === 'string' ? timeHistory.caseName : t('workbench.th.unnamed-case')
  const dt = isFiniteNumber(timeHistory.dt) && timeHistory.dt > 0 ? timeHistory.dt : undefined
  const steps =
    Number.isInteger(timeHistory.steps) && timeHistory.steps >= 1 ? timeHistory.steps : undefined
  if (dt === undefined) problems.push(t('workbench.th.dt-invalid'))
  if (steps === undefined) problems.push(t('workbench.th.steps-invalid'))

  const peakRecord =
    timeHistory.peak !== null && typeof timeHistory.peak === 'object' ? timeHistory.peak : undefined
  const peak = asArray(peakRecord?.displacements)
  if (peak.length === 0) {
    problems.push(t('workbench.th.no-peak'))
  }

  const rows = []
  let chosen = null
  for (let index = 0; index < peak.length; index += 1) {
    const value = peak[index]
    if (!isFiniteNumber(value)) {
      problems.push(t('workbench.th.peak-non-finite', { index }))
      continue
    }
    const located = locateDof(index, dofs)
    const component = located?.component ?? index % 3
    const magnitude = Math.abs(value)
    const row = {
      dof: index,
      dofText: `#${index}`,
      location:
        located?.location ??
        t('workbench.th.dof-unexplained', { index, dofs: String(dofs) }),
      valueText: peakText(value, component),
      magnitude,
      component,
      value,
      selected: false,
    }
    rows.push(row)
    if (chosen === null || magnitude > chosen.magnitude) chosen = row
  }

  // 选中的自由度：显式选择（点过峰值表 / ui 保留）优先，否则取绝对值最大的那个。
  const requested = options.selectedDof
  const explicit = rows.find((row) => row.dof === requested)
  const selectedRow = explicit ?? chosen
  if (selectedRow !== null) {
    selectedRow.selected = true
    for (const row of rows) {
      if (row !== selectedRow) row.selected = false
    }
  }

  // 峰值表按绝对值降序取前 N 行；选中行若不在前 N（用户点过它）也要保留，
  // 否则"点了一行 → 表里那行消失了"，看起来像选择失败。
  const top = [...rows].sort((a, b) => {
    if (b.magnitude !== a.magnitude) return b.magnitude - a.magnitude
    return a.dof - b.dof
  })
  const visible = top.slice(0, TIME_HISTORY_TOP_PEAKS)
  if (selectedRow !== null && !visible.includes(selectedRow)) {
    visible.splice(TIME_HISTORY_TOP_PEAKS - 1, 1, selectedRow)
  }
  // 恢复选中标记（升序展示前按 dof 排，便于对照全局自由度编号）。
  visible.sort((a, b) => a.dof - b.dof)

  if (rows.length > TIME_HISTORY_TOP_PEAKS) {
    notes.push(
      t('workbench.th.top-note', { top: TIME_HISTORY_TOP_PEAKS, count: rows.length }),
    )
  }
  if (timeHistory.truncated === true) {
    notes.push(
      typeof timeHistory.truncatedReason === 'string' && timeHistory.truncatedReason.length > 0
        ? timeHistory.truncatedReason
        : t('workbench.th.truncated'),
    )
  } else if (!Array.isArray(timeHistory.displacements)) {
    notes.push(t('workbench.th.no-history'))
  }
  if (!Number.isInteger(dofs) || dofs < 1 || dofs > COMPONENT_NAMES.length) {
    notes.push(t('workbench.th.bad-dofs', { dofs: String(dofs) }))
  }
  if (rows.length > 0 && peak.length % Math.max(1, dofs) !== 0) {
    notes.push(t('workbench.th.misaligned', { count: peak.length, dofs: String(dofs) }))
  }

  const selected =
    selectedRow === null
      ? null
      : {
          dof: selectedRow.dof,
          location: selectedRow.location,
          component: selectedRow.component,
          axisTitle: axisTitleOf(selectedRow.component),
        }

  return {
    kind: 'time-history',
    caseName,
    dt,
    steps,
    dofs,
    rows: visible,
    selected,
    problems,
    notes,
    emptyText: t('workbench.th.empty-peaks'),
    history: timeHistory,
    ...(groundMotion === undefined ? {} : { groundMotion }),
    onSelect,
  }
}

/**
 * 取一个自由度的整条位移历史（SI 值）。
 *
 * 返回 `undefined` 表示"没有可用历史"，原因由 `buildTimeHistoryView` 的 notes
 * 给出（体积保护 / 缺 displacements / 形状对不上）。**不抛异常**：这是展示路径，
 * 坏结果应当显示成"曲线不可用"，而不是让整个结果面板白屏。
 */
export function timeHistorySeries(timeHistory, dof, options = {}) {
  if (timeHistory === null || typeof timeHistory !== 'object') return undefined
  const frames = timeHistory.displacements
  if (!Array.isArray(frames) || frames.length === 0) return undefined
  const dt = isFiniteNumber(timeHistory.dt) && timeHistory.dt > 0 ? timeHistory.dt : undefined
  if (dt === undefined) return undefined
  if (!Number.isInteger(dof) || dof < 0) return undefined
  const values = []
  for (const frame of frames) {
    if (!Array.isArray(frame) || frame.length <= dof) return undefined
    const value = frame[dof]
    if (!isFiniteNumber(value)) return undefined
    values.push(value)
  }
  const dofs = options.dofs
  const located = locateDof(dof, dofs)
  const component = located?.component ?? (Number.isInteger(dofs) ? dof % dofs : undefined)
  return {
    dof,
    dt,
    values,
    component,
    unit: isTranslationComponent(component) ? 'mm' : 'rad',
    axisTitle: axisTitleOf(component),
    tMax: (values.length - 1) * dt,
  }
}

/**
 * 画时间-位移曲线（canvas 2D）。
 *
 * 只依赖 `canvas.getContext`：没有上下文（DOM 替身 / 老浏览器）时静默返回，
 * 调用方仍显示坐标轴说明文字——"画不出来"不能变成一块空白。
 *
 * 抽稀：`values.length` 超过 {@link CURVE_MAX_POINTS} 时按等距取点，但**强制保留
 * 最后一个点**（终态位移是用户最关心的一点）。
 */
export function drawTimeHistoryCurve(canvas, series) {
  if (canvas === null || typeof canvas !== 'object') return
  if (typeof canvas.getContext !== 'function') return
  const context = canvas.getContext('2d')
  if (context === null || typeof context !== 'object') return
  if (series === null || typeof series !== 'object') return
  const values = Array.isArray(series.values) ? series.values : []
  if (values.length === 0) return

  canvas.width = CURVE_WIDTH
  canvas.height = CURVE_HEIGHT
  const factor = series.unit === 'mm' ? 1000 : 1
  const ys = values.map((value) => value * factor)

  const left = 66
  const right = 14
  const top = 16
  const bottom = 30
  const plotWidth = CURVE_WIDTH - left - right
  const plotHeight = CURVE_HEIGHT - top - bottom

  // 用循环而不是 `Math.min(...ys)`：几万个点做参数展开会触发 RangeError（栈溢出），
  // 而"历史很长"正是这条路径要处理的常态。
  let yMin = 0
  let yMax = 0
  for (const value of ys) {
    if (value < yMin) yMin = value
    if (value > yMax) yMax = value
  }
  if (!(yMax > yMin)) {
    // 全零（或数值尺度小到浮点上相等）：给一个对称的 ±1 显示单位，
    // 让"零历史"仍然有一条看得见的零线，而不是除零。
    yMin = -1
    yMax = 1
  } else {
    const pad = (yMax - yMin) * 0.08
    yMin -= pad
    yMax += pad
    if (yMin > 0) yMin = 0
    if (yMax < 0) yMax = 0
  }
  const tMax = series.tMax > 0 ? series.tMax : (values.length - 1) * series.dt
  const xOf = (time) => left + (tMax > 0 ? (time / tMax) * plotWidth : 0)
  const yOf = (value) => top + plotHeight - ((value - yMin) / (yMax - yMin)) * plotHeight

  context.clearRect(0, 0, CURVE_WIDTH, CURVE_HEIGHT)
  context.fillStyle = '#0d1218'
  context.fillRect(0, 0, CURVE_WIDTH, CURVE_HEIGHT)
  context.font = '11px system-ui, sans-serif'
  context.lineWidth = 1

  // 网格与刻度
  const ticks = 4
  context.strokeStyle = '#1c2732'
  context.fillStyle = '#7c8b9a'
  context.textAlign = 'right'
  context.textBaseline = 'middle'
  for (let tick = 0; tick <= ticks; tick += 1) {
    const value = yMin + ((yMax - yMin) * tick) / ticks
    const y = yOf(value)
    context.beginPath()
    context.moveTo(left, y)
    context.lineTo(left + plotWidth, y)
    context.stroke()
    context.fillText(formatNumber(value), left - 6, y)
  }
  context.textAlign = 'center'
  context.textBaseline = 'top'
  for (let tick = 0; tick <= ticks; tick += 1) {
    const time = (tMax * tick) / ticks
    const x = xOf(time)
    context.beginPath()
    context.moveTo(x, top)
    context.lineTo(x, top + plotHeight)
    context.stroke()
    context.fillText(formatNumber(time), x, top + plotHeight + 6)
  }

  // 零线（有正负时更醒目）
  if (yMin < 0 && yMax > 0) {
    context.strokeStyle = '#2f4a63'
    context.beginPath()
    context.moveTo(left, yOf(0))
    context.lineTo(left + plotWidth, yOf(0))
    context.stroke()
  }

  // 折线（等距抽稀，但保留终点）
  context.strokeStyle = '#5ad1ff'
  context.lineWidth = 1.5
  context.beginPath()
  const step = Math.max(1, Math.ceil(values.length / CURVE_MAX_POINTS))
  let first = true
  for (let index = 0; index < values.length; index += step) {
    const x = xOf(index * series.dt)
    const y = yOf(ys[index])
    if (first) {
      context.moveTo(x, y)
      first = false
    } else {
      context.lineTo(x, y)
    }
  }
  const lastIndex = values.length - 1
  if (lastIndex % step !== 0) {
    context.lineTo(xOf(lastIndex * series.dt), yOf(ys[lastIndex]))
  }
  context.stroke()

  // 坐标轴标题
  context.fillStyle = '#9fb3c6'
  context.textAlign = 'center'
  context.textBaseline = 'bottom'
  context.fillText('t (s)', left + plotWidth / 2, CURVE_HEIGHT - 2)
  context.save()
  context.translate(14, top + plotHeight / 2)
  context.rotate(-Math.PI / 2)
  context.textBaseline = 'top'
  context.fillText(series.axisTitle, 0, 0)
  context.restore()

  // 给 DOM 侧留痕：测试与"当前画的是哪个自由度"的说明都读它。
  if (canvas.dataset !== undefined) {
    canvas.dataset.dof = String(series.dof)
    canvas.dataset.points = String(values.length)
    canvas.dataset.unit = String(series.unit)
    canvas.dataset.tMax = String(tMax)
  }
}

/**
 * 曲线说明行（DOM 文本，作为 canvas 的无障碍 / 无 canvas 时的替代说明）。
 *
 * `displayNumber` 只用于时间（秒）；峰值量纲由 `peakText` 负责。
 */
export function curveCaption(series) {
  if (series === null || typeof series !== 'object') {
    return t('workbench.th.caption-unavailable')
  }
  return t('workbench.th.caption', {
    max: formatNumber(series.tMax),
    frames: series.values.length,
    dt: formatNumber(series.dt),
    axis: series.axisTitle,
    dof: series.dof,
  })
}
