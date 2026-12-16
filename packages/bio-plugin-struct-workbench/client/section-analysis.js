/**
 * 「截面分析」对话框的**纯函数层**：文档读取、参数覆盖、图表几何、PM 表格。
 *
 * 分工（与 `response-spectrum-dialog.js` 同构）：
 *  - 本文件只做**数据 → 数据**：从 v8 文档里取截面/材料、把界面上键入的
 *    本构参数折成"覆盖后的材料对象"、把引擎返回的 `points` 折成 SVG 几何与
 *    表格行。Node 测试可以直接断言这些纯函数（不需要 DOM、不需要真引擎）；
 *  - DOM 在 `section-analysis-dialog.js`，力学在 `@building-in-one/bio-struct-analysis`
 *    （浏览器经 `section-analysis-engine.js` 注入）。这里**不重算**任何力学量。
 *
 * ## 单位
 *
 * 引擎走 v8 文档单位：长度 m、应力 kPa、轴力 kN、弯矩 kN·m、曲率 1/m。
 * 界面上强度按工程习惯用 **MPa** 输入（1 MPa = 1000 kPa），本文件只在
 * `materialParameterFields` / `materialOverridesFromRows` 两处做 ×1000 / ÷1000，
 * 换算不会散落到对话框里。应变与硬化比无量纲，原样透传。
 *
 * ## 轴力符号
 *
 * 输入框收 **kN，拉正压负**——与引擎、本构、`M = ΣσA(y−ȳ)` 同一套符号。
 * 柱轴压填负值。这一点在对话框说明与轴力标签里都写出来，因为"轴力填正"
 * 是结构工程里最常见的符号事故。
 */

import { t } from './i18n.js'
import { formatNumber } from './units.js'

/* ═══════════════════════ 文档读取 ═══════════════════════ */

/** 文档里的框架截面数组（畸形文档返回空数组，不抛）。 */
export function frameSectionsOf(document) {
  if (document === null || typeof document !== 'object') return []
  return Array.isArray(document.frameSections) ? document.frameSections : []
}

/** 文档里的材料数组（畸形文档返回空数组，不抛）。 */
export function materialsOf(document) {
  if (document === null || typeof document !== 'object') return []
  return Array.isArray(document.materials) ? document.materials : []
}

/** 按 id 取截面；找不到返回 `undefined`。 */
export function sectionById(document, sectionId) {
  if (typeof sectionId !== 'string' || sectionId === '') return undefined
  return frameSectionsOf(document).find((section) => section?.id === sectionId)
}

/** 按 id 取材料；找不到返回 `undefined`。 */
export function materialById(document, materialId) {
  if (typeof materialId !== 'string' || materialId === '') return undefined
  return materialsOf(document).find((material) => material?.id === materialId)
}

/** 安全数字（非有限返回 `undefined`）。 */
function finite(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * 材料用的是哪种本构模型（与 `constitutive.ts` 的映射表一致）。
 *
 * @returns {'steel-plastic' | 'concrete-confined' | 'elastic'}
 */
export function modelKindOfMaterial(material) {
  if (material === null || typeof material !== 'object') return 'elastic'
  const kind = material.constitutive?.kind
  if (kind === 'plastic') return 'steel-plastic'
  if (kind === 'confined-concrete') return 'concrete-confined'
  if (kind === 'elastic') return 'elastic'
  // 文档没有 constitutive（v8 Phase 1 的旧材料）时按材料种类给缺省。
  switch (material.kind) {
    case 'concrete':
      return 'concrete-confined'
    case 'steel':
    case 'rebar':
    case 'aluminum':
      return 'steel-plastic'
    case 'timber':
      // 木材按等效各向同性弹性材料；截面分析不套用钢材塑性本构。
      return 'elastic'
    default:
      return 'elastic'
  }
}

/**
 * 一个参数输入框的描述。
 *
 * @typedef {{
 *   key: string,
 *   labelKey: string,
 *   unitKey?: string,
 *   value: string,
 * }} MaterialParameterField
 */

/**
 * 一种材料的可编辑本构参数（**显示单位**：强度 MPa、应变/硬化比无量纲）。
 *
 * 预填值来自材料对象（`design.fy/fu/fc` 与 `constitutive.params`），缺省与
 * `constitutive.ts` 的工厂默认值一致（η=0.01、eps0=0.002、ecu=0.0035、r=0.2）。
 * 缺强度（旧文档没填 `design.fy`）时留空串，由引擎显式报"缺少 fy"——
 * 界面不替用户猜一个强度。
 *
 * @param {object} material v8 `StructMaterial`
 * @returns {{ materialId: string, name: string, modelKind: string,
 *   fields: MaterialParameterField[] }}
 */
export function materialParameterFields(material) {
  const modelKind = modelKindOfMaterial(material)
  const design = material?.design ?? {}
  const params = material?.constitutive?.params ?? {}
  const text = (value, scale = 1) => {
    const number = finite(value)
    return number === undefined ? '' : formatNumber(number * scale, 6)
  }
  if (modelKind === 'steel-plastic') {
    return {
      materialId: String(material?.id ?? ''),
      name: String(material?.name ?? ''),
      modelKind,
      fields: [
        {
          key: 'fy',
          labelKey: 'workbench.section-analysis.param.fy',
          unitKey: 'workbench.section-analysis.unit-mpa',
          value: text(design.fy, 1 / 1000),
        },
        {
          key: 'fu',
          labelKey: 'workbench.section-analysis.param.fu',
          unitKey: 'workbench.section-analysis.unit-mpa',
          value: text(design.fu, 1 / 1000),
        },
        {
          key: 'hardeningRatio',
          labelKey: 'workbench.section-analysis.param.eta',
          value: text(finite(params.hardeningRatio) ?? 0.01),
        },
      ],
    }
  }
  if (modelKind === 'concrete-confined') {
    return {
      materialId: String(material?.id ?? ''),
      name: String(material?.name ?? ''),
      modelKind,
      fields: [
        {
          key: 'fc',
          labelKey: 'workbench.section-analysis.param.fc',
          unitKey: 'workbench.section-analysis.unit-mpa',
          value: text(design.fc, 1 / 1000),
        },
        {
          key: 'eps0',
          labelKey: 'workbench.section-analysis.param.eps0',
          value: text(finite(params.eps0) ?? 0.002),
        },
        {
          key: 'ecu',
          labelKey: 'workbench.section-analysis.param.ecu',
          value: text(finite(params.ecu) ?? 0.0035),
        },
        {
          key: 'residualRatio',
          labelKey: 'workbench.section-analysis.param.residual',
          value: text(finite(params.residualRatio) ?? 0.2),
        },
      ],
    }
  }
  return {
    materialId: String(material?.id ?? ''),
    name: String(material?.name ?? ''),
    modelKind,
    fields: [],
  }
}

/**
 * 一个截面引用的材料（按 part 出现顺序去重）。
 *
 * @returns {{ materialId: string, name: string, modelKind: string,
 *   fields: MaterialParameterField[] }[]}
 */
export function sectionMaterialRows(document, section) {
  const rows = []
  const seen = new Set()
  const parts = Array.isArray(section?.parts) ? section.parts : []
  for (const part of parts) {
    const materialId = part?.materialId
    if (typeof materialId !== 'string' || seen.has(materialId)) continue
    seen.add(materialId)
    const material = materialById(document, materialId)
    if (material === undefined) {
      // 材料缺失由引擎显式报错；这里仍生成一行，让用户看到"缺的是哪个材料"。
      rows.push({
        materialId,
        name: t('workbench.section-analysis.missing-material', { id: materialId }),
        modelKind: 'elastic',
        fields: [],
      })
      continue
    }
    rows.push(materialParameterFields(material))
  }
  return rows
}

/* ═══════════════════════ 参数解析与覆盖 ═══════════════════════ */

/**
 * 输入框文本 → 有限数；空串 = 未给（`undefined`）；非数字 = `null`。
 *
 * `null` 与 `undefined` 必须分开：前者是"填错了"，后者是"留空用材料默认值"。
 */
export function parseParameterText(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * 轴力输入框 → kN（拉正压负）。空串按 0（纯弯）处理；非数字返回 `null`。
 */
export function parseAxialForce(value) {
  const parsed = parseParameterText(value)
  if (parsed === null) return null
  return parsed ?? 0
}

/**
 * 一行的输入 → 本构参数覆盖（**引擎单位**：强度 kPa）。
 *
 * @param {{ materialId: string, modelKind: string,
 *   fields: { key: string, value: string }[] }} row
 * @returns {{ materialId: string, params: Record<string, number> } | null}
 *   有非法输入时返回 `null`（调用方应先把错误标到字段上）
 */
export function materialOverridesFromRow(row) {
  if (row === null || typeof row !== 'object') return null
  const params = {}
  for (const field of Array.isArray(row.fields) ? row.fields : []) {
    const parsed = parseParameterText(field?.value)
    if (parsed === null) return null
    if (parsed === undefined) continue
    const key = String(field?.key ?? '')
    // 强度按 MPa 输入、引擎要 kPa。
    params[key] = key === 'fy' || key === 'fu' || key === 'fc' ? parsed * 1000 : parsed
  }
  return { materialId: String(row?.materialId ?? ''), params }
}

/**
 * 把参数覆盖套到材料副本上（**不改原文档对象**）。
 *
 * 覆盖写进 v8 文档的同一套字段：强度写 `design`，本构参数写
 * `constitutive.params`；本构种类固定成"该材料当前模型对应的文档 kind"
 * （`steel-plastic → plastic`、`concrete-confined → confined-concrete`），
 * 这样引擎的 `constitutiveFromMaterial` 不需要知道界面的模型名。
 *
 * @param {object} material v8 `StructMaterial`
 * @param {{ params: Record<string, number> }} override
 * @returns {object} 克隆后的材料
 */
export function applyMaterialOverrides(material, override) {
  const clone = {
    ...material,
    elastic: { ...(material?.elastic ?? {}) },
    design: { ...(material?.design ?? {}) },
    constitutive: { ...(material?.constitutive ?? {}) },
  }
  const modelKind = modelKindOfMaterial(material)
  const params = { ...(clone.constitutive.params ?? {}) }
  const values = override?.params ?? {}
  if (modelKind === 'steel-plastic') {
    if (values.fy !== undefined) clone.design.fy = values.fy
    if (values.fu !== undefined) clone.design.fu = values.fu
    if (values.hardeningRatio !== undefined) params.hardeningRatio = values.hardeningRatio
    clone.constitutive = { kind: 'plastic', params }
  } else if (modelKind === 'concrete-confined') {
    if (values.fc !== undefined) clone.design.fc = values.fc
    for (const key of ['eps0', 'ecu', 'residualRatio', 'ft', 'epsTu']) {
      if (values[key] !== undefined) params[key] = values[key]
    }
    clone.constitutive = { kind: 'confined-concrete', params }
  } else {
    clone.constitutive = { kind: 'elastic', params }
  }
  return clone
}

/**
 * 组装引擎输入。
 *
 * @param {{
 *   document: object,
 *   sectionId: string,
 *   axialText?: string,
 *   rows?: { materialId: string, modelKind: string,
 *     fields: { key: string, value: string }[] }[],
 *   steps?: number,
 *   curvatureSteps?: number,
 * }} options
 * @returns {{ input: object, pmInput: object, section: object }}
 * @throws {Error} 截面不存在 / 轴力非法 / 参数非法 / 材料缺失时抛可读错误
 */
export function buildSectionAnalysisRequest(options) {
  const document = options?.document
  const section = sectionById(document, options?.sectionId)
  if (section === undefined) {
    throw new Error(
      options?.sectionId === undefined || options.sectionId === ''
        ? t('workbench.section-analysis.no-section')
        : t('workbench.section-analysis.unknown-section', { id: String(options.sectionId) }),
    )
  }
  const axialForce = parseAxialForce(options?.axialText ?? '0')
  if (axialForce === null) {
    throw new Error(t('workbench.section-analysis.invalid-axial'))
  }
  const overrides = new Map()
  for (const row of Array.isArray(options?.rows) ? options.rows : []) {
    const override = materialOverridesFromRow(row)
    if (override === null) {
      throw new Error(
        t('workbench.section-analysis.invalid-param', {
          material: String(row?.name ?? row?.materialId ?? '?'),
        }),
      )
    }
    overrides.set(override.materialId, override)
  }
  const table = {}
  for (const material of materialsOf(document)) {
    const id = material?.id
    if (typeof id !== 'string') continue
    const override = overrides.get(id)
    table[id] = override === undefined ? material : applyMaterialOverrides(material, override)
  }
  const base = {
    section,
    materials: table,
    axialForce,
    ...(typeof options?.steps === 'number' ? { steps: options.steps } : {}),
  }
  return {
    section,
    input: base,
    pmInput: {
      section,
      materials: table,
      ...(typeof options?.curvatureSteps === 'number'
        ? { curvatureSteps: options.curvatureSteps }
        : {}),
    },
  }
}

/* ═══════════════════════ 图表几何（SVG） ═══════════════════════ */

/**
 * 曲线画布内部尺寸（CSS 宽度 100%，浏览器按容器缩放）。
 *
 * 对话框里两张图**并排**（M-φ | PM），半栏宽约 420px，所以 viewBox 取
 * 480×180：缩放后约 0.9 倍，11px 刻度字仍是可读的 ~10px；取 640×240 会缩到
 * 0.65 倍（刻度字只剩 7px），取更大的高度则两张图 + 7 行 PM 表挤不进
 * `max-height:88vh` 的窗口（表格最后几行会被页脚裁掉）。
 */
export const SECTION_CHART_WIDTH = 480
export const SECTION_CHART_HEIGHT = 180

const CHART_PADDING = { left: 62, right: 14, top: 14, bottom: 34 }

/** 生成等距刻度（含两端；`count` 是刻度个数）。 */
function evenTicks(min, max, count, format) {
  const ticks = []
  if (!(max > min)) return ticks
  for (let index = 0; index < count; index++) {
    const value = min + ((max - min) * index) / (count - 1)
    ticks.push({ value, label: format(value) })
  }
  return ticks
}

/** 把数值映射到画布坐标（y 轴向上 → SVG y 向下）。 */
function scaler(plot, xMin, xMax, yMin, yMax) {
  return {
    x: (value) => plot.x + ((value - xMin) / (xMax - xMin)) * plot.width,
    y: (value) => plot.y + plot.height - ((value - yMin) / (yMax - yMin)) * plot.height,
  }
}

function plotBox() {
  return {
    x: CHART_PADDING.left,
    y: CHART_PADDING.top,
    width: SECTION_CHART_WIDTH - CHART_PADDING.left - CHART_PADDING.right,
    height: SECTION_CHART_HEIGHT - CHART_PADDING.top - CHART_PADDING.bottom,
  }
}

/**
 * M-φ 曲线的几何模型。
 *
 * @param {readonly {curvature:number, moment:number, state:string}[]} points
 * @param {{ yieldMoment?: number, yieldCurvature?: number,
 *   ultimateMoment?: number, ultimateCurvature?: number }} [features]
 * @returns {object} `{ empty, reason, width, height, plot, xTicks, yTicks,
 *   path, points, yieldPoint?, ultimatePoint?, domain }`
 */
export function momentCurvatureChartModel(points, features = {}) {
  const valid = (Array.isArray(points) ? points : []).filter(
    (point) =>
      point !== null &&
      typeof point === 'object' &&
      Number.isFinite(point.curvature) &&
      Number.isFinite(point.moment),
  )
  const plot = plotBox()
  const base = {
    empty: true,
    reason: 'empty',
    width: SECTION_CHART_WIDTH,
    height: SECTION_CHART_HEIGHT,
    plot,
    xTicks: [],
    yTicks: [],
    path: '',
    points: [],
    domain: { curvatureMax: 0, momentMin: 0, momentMax: 0 },
  }
  if (valid.length < 2) return base
  const curvatureMax = Math.max(...valid.map((point) => point.curvature))
  const curvatureMin = Math.min(...valid.map((point) => point.curvature))
  let momentMin = Math.min(...valid.map((point) => point.moment))
  let momentMax = Math.max(...valid.map((point) => point.moment))
  // 弯矩可以为负（反向加载 / 轴拉），但画图至少给 0 一条基准线。
  momentMin = Math.min(momentMin, 0)
  momentMax = Math.max(momentMax, 0)
  // 数值噪声（例如 N=0 时弯矩 −2e−13）不要变成 "−2.06e−13" 的刻度：
  // 相对跨度小于 1e−6 的负值直接吸附到 0。
  if (momentMin < 0 && -momentMin < momentMax * 1e-6) momentMin = 0
  // 曲率没有跨度（所有点同一曲率）或弯矩没有跨度 → 图退化。
  if (!(curvatureMax > curvatureMin) || !(momentMax > momentMin)) {
    return { ...base, reason: 'degenerate' }
  }
  const scale = scaler(plot, 0, curvatureMax, momentMin, momentMax)
  const format = (value) => formatNumber(value, 3)
  const chartPoints = valid.map((point) => ({
    x: scale.x(point.curvature),
    y: scale.y(point.moment),
    curvature: point.curvature,
    moment: point.moment,
    state: point.state,
  }))
  const path = chartPoints
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(2)} ${point.y.toFixed(2)}`)
    .join(' ')
  const feature = (curvature, moment) => {
    if (!Number.isFinite(curvature) || !Number.isFinite(moment)) return undefined
    if (curvature < 0 || curvature > curvatureMax) return undefined
    return { x: scale.x(curvature), y: scale.y(moment), curvature, moment }
  }
  const yieldPoint = feature(features.yieldCurvature, features.yieldMoment)
  const ultimatePoint = feature(features.ultimateCurvature, features.ultimateMoment)
  return {
    empty: false,
    reason: null,
    width: SECTION_CHART_WIDTH,
    height: SECTION_CHART_HEIGHT,
    plot,
    xTicks: evenTicks(0, curvatureMax, 5, format).map((tick) => ({
      ...tick,
      x: scale.x(tick.value),
    })),
    yTicks: evenTicks(momentMin, momentMax, 5, format).map((tick) => ({
      ...tick,
      y: scale.y(tick.value),
    })),
    path,
    points: chartPoints,
    ...(yieldPoint === undefined ? {} : { yieldPoint }),
    ...(ultimatePoint === undefined ? {} : { ultimatePoint }),
    domain: { curvatureMax, momentMin, momentMax },
  }
}

/**
 * PM 相关曲线（轴力 N 为横轴、弯矩 M 为纵轴）的几何模型。
 *
 * 每个方向角一条折线（点按轴力排序），外加散点；表里同一份数据。
 *
 * @param {readonly {axialForce:number, moment:number, angle:number, state:string}[]} points
 * @returns {object}
 */
export function pmChartModel(points) {
  const valid = (Array.isArray(points) ? points : []).filter(
    (point) =>
      point !== null &&
      typeof point === 'object' &&
      Number.isFinite(point.axialForce) &&
      Number.isFinite(point.moment),
  )
  const plot = plotBox()
  const base = {
    empty: true,
    reason: 'empty',
    width: SECTION_CHART_WIDTH,
    height: SECTION_CHART_HEIGHT,
    plot,
    xTicks: [],
    yTicks: [],
    series: [],
    points: [],
    domain: { axialMin: 0, axialMax: 0, momentMax: 0 },
  }
  if (valid.length === 0) return base
  let axialMin = Math.min(...valid.map((point) => point.axialForce), 0)
  let axialMax = Math.max(...valid.map((point) => point.axialForce), 0)
  const momentMax = Math.max(...valid.map((point) => point.moment), 0)
  if (!(axialMax > axialMin) || !(momentMax > 0)) {
    return { ...base, reason: 'degenerate' }
  }
  // 轴力域：量级极小的负值（数值噪声）吸附到 0，再留 5% 边距。
  if (axialMin < 0 && -axialMin < axialMax * 1e-6) axialMin = 0
  const padding = (axialMax - axialMin) * 0.05
  axialMin -= padding
  axialMax += padding
  const scale = scaler(plot, axialMin, axialMax, 0, momentMax)
  const format = (value) => formatNumber(value, 3)
  const angles = [...new Set(valid.map((point) => point.angle))]
  const series = angles.map((angle) => {
    const ordered = valid
      .filter((point) => point.angle === angle)
      .sort((a, b) => a.axialForce - b.axialForce)
    const chartPoints = ordered.map((point) => ({
      x: scale.x(point.axialForce),
      y: scale.y(point.moment),
      axialForce: point.axialForce,
      moment: point.moment,
      angle: point.angle,
      state: point.state,
    }))
    return {
      angle,
      points: chartPoints,
      path: chartPoints
        .map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(2)} ${point.y.toFixed(2)}`)
        .join(' '),
    }
  })
  return {
    empty: false,
    reason: null,
    width: SECTION_CHART_WIDTH,
    height: SECTION_CHART_HEIGHT,
    plot,
    xTicks: evenTicks(axialMin, axialMax, 5, format).map((tick) => ({
      ...tick,
      x: scale.x(tick.value),
    })),
    yTicks: evenTicks(0, momentMax, 5, format).map((tick) => ({ ...tick, y: scale.y(tick.value) })),
    series,
    points: series.flatMap((entry) => entry.points),
    domain: { axialMin, axialMax, momentMax },
  }
}

/* ═══════════════════════ 表格 / 摘要文案 ═══════════════════════ */

/** 状态 → 词条 key。 */
export function stateLabelKey(state) {
  switch (state) {
    case 'cracked':
      return 'workbench.section-analysis.state.cracked'
    case 'yielding':
      return 'workbench.section-analysis.state.yielding'
    case 'ultimate':
      return 'workbench.section-analysis.state.ultimate'
    default:
      return 'workbench.section-analysis.state.elastic'
  }
}

/** PM 表格行（数值保留 4 位有效数字；角度给到 1°）。 */
export function pmTableRows(result) {
  const points = Array.isArray(result?.points) ? result.points : []
  return points.map((point) => ({
    angle: Number.isFinite(point.angle) ? `${formatNumber((point.angle * 180) / Math.PI, 3)}°` : '—',
    axialForce: formatNumber(point.axialForce, 4),
    moment: formatNumber(point.moment, 4),
    curvature: formatNumber(point.curvature, 4),
    state: t(stateLabelKey(point.state)),
  }))
}

/**
 * 结果摘要（一行）：纤维数 / 峰值弯矩 / 极限曲率 / 轴压轴拉上界。
 *
 * 缺哪个特征就省哪段（不给假数字）。
 *
 * @param {object} result `momentCurvature` 结果
 * @param {object} [pm] `pmInteraction` 结果（可选，用来补轴压/轴拉上界）
 */
export function sectionAnalysisSummary(result, pm) {
  if (result === null || typeof result !== 'object') return ''
  const parts = []
  const fibers = finite(result.section?.fiberCount)
  if (fibers !== undefined) {
    parts.push(t('workbench.section-analysis.summary-fibers', { count: String(fibers) }))
  }
  if (Number.isFinite(result.peakMoment)) {
    parts.push(
      t('workbench.section-analysis.summary-peak', {
        moment: formatNumber(result.peakMoment, 4),
        curvature: formatNumber(result.peakCurvature, 3),
      }),
    )
  }
  if (Number.isFinite(result.yieldMoment)) {
    parts.push(
      t('workbench.section-analysis.summary-yield', {
        moment: formatNumber(result.yieldMoment, 4),
      }),
    )
  }
  if (Number.isFinite(result.ultimateCurvature)) {
    parts.push(
      t('workbench.section-analysis.summary-ultimate', {
        curvature: formatNumber(result.ultimateCurvature, 3),
      }),
    )
  }
  if (Number.isFinite(pm?.compressionCapacity) && Number.isFinite(pm?.tensionCapacity)) {
    parts.push(
      t('workbench.section-analysis.summary-axial-range', {
        compression: formatNumber(pm.compressionCapacity, 4),
        tension: formatNumber(pm.tensionCapacity, 4),
      }),
    )
  }
  return parts.join(' · ')
}

/** 截面几何摘要（A / Iv / Iw）。 */
export function sectionGeometryText(result) {
  const section = result?.section
  if (section === null || typeof section !== 'object') return ''
  return t('workbench.section-analysis.geometry', {
    area: formatNumber(section.area, 4),
    iv: formatNumber(section.Iv, 4),
    iw: formatNumber(section.Iw, 4),
  })
}
