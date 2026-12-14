/**
 * 「截面分析…」对话框：**M-φ 曲线 + PM 相关曲线**（v8 P3-A）。
 *
 * ## 它做什么、不做什么
 *
 * - 选一个**框架截面**、填轴力 N 与本构参数 → 调
 *   `@building-in-one/bio-struct-analysis` 的纤维截面引擎（浏览器经
 *   `section-analysis-engine.js` 注入），显示弯矩-曲率曲线、屈服/极限点、
 *   PM 点图表与截面几何摘要；
 * - **不做规范验算、不给承载力结论**：结果只是本构参数下的曲线与点，
 *   规范承载力是组合结构设计插件的事（用户裁决）。
 * - 计算是**纯浏览器侧**的（纤维 <1000 根、几十个曲率点），不需要服务端端点；
 *   引擎不可用或本构参数不合法时给可读错误，不弹空图。
 *
 * ## 参数来自哪里
 *
 * 截面 `parts` 引用的材料（去重）各占一块参数；强度从材料 `design` 预填、
 * 本构参数从 `constitutive.params` 预填（与引擎缺省一致）。改过的值写进
 * **材料副本**（`section-analysis.js` 的 `applyMaterialOverrides`），不改文档、
 * 不触发保存——这个对话框是只读分析工具，不是材料编辑器。
 *
 * ## 轴力符号
 *
 * 输入框是 **kN、拉正压负**（柱轴压填负值）。对话框说明与字段提示都写了这一句：
 * 轴力符号写反会让 PM 点整体镜像，而曲线本身"看起来正常"。
 *
 * ## 失败怎么说
 *
 * - 引擎加载失败 → "请先 pnpm run build 并重启演示服务"；
 * - 本构参数非法 / 缺少强度 → 引擎原文（材料名 + 参数名）显示在错误行；
 * - M-φ 成功但 PM 失败（例如混入 elastic 本构）→ **M-φ 照常显示**，PM 区给出
 *   失败原因。两条曲线各自独立，不因为一条失败就把另一条也藏掉。
 *
 * ## 样式
 *
 * 只用 `--bio-*` token，经宿主 `api.injectStylesOnce` 注入一次；宿主没有
 * 注入器时只失去观感，行为不变（与其他对话框一致）。SVG 元素必须用
 * `createElementNS`（`document.createElement('svg')` 在真实浏览器里不是 SVG）。
 */

import { t } from './i18n.js'
import { canOpenDialog, openWorkbenchDialog } from './dialog-open.js'
import { createDialogKit } from './load-editor-dialog.js'
import {
  buildSectionAnalysisRequest,
  frameSectionsOf,
  momentCurvatureChartModel,
  pmChartModel,
  pmTableRows,
  sectionAnalysisSummary,
  sectionById,
  sectionGeometryText,
  sectionMaterialRows,
} from './section-analysis.js'
import {
  ensureSectionAnalysisEngine,
  sectionAnalysisEngine,
} from './section-analysis-engine.js'

/** 对话框稳定 id（平台据此保证单实例 + 记忆位置）。 */
export const SECTION_ANALYSIS_DIALOG_ID = 'struct-workbench.analysis.section-analysis'

/** M-φ 扫描的缺省曲率点数（与引擎缺省一致；加密靠用户改 `steps` 不开放）。 */
export const SECTION_ANALYSIS_STEPS = 40

/** PM 每个轴力水平的扫描点数。 */
export const SECTION_ANALYSIS_CURVATURE_STEPS = 24

/** 24×24 内联 SVG（与功能区其他命令同一套画法）。 */
const CHART_ICON =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 19V4"/><path d="M4 19h16"/><path d="M5 16c3 0 3-6 6-6s3 3 5 3 2-1 3-3"/></svg>'

/** 命令标题/图标的导出（index.js 注册功能区命令用）。 */
export const SECTION_ANALYSIS_COMMAND = Object.freeze({
  id: 'struct.analysis.section-analysis',
  titleKey: 'workbench.section-analysis.command',
  hintKey: 'workbench.section-analysis.hint',
  icon: CHART_ICON,
})

/** 对话框样式：只使用 `--bio-*` token。 */
export const SECTION_ANALYSIS_STYLES = `
.bio-sa-root {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
  min-width: 0;
}

.bio-sa-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--bio-space-2);
}

.bio-sa-params {
  display: flex;
  flex-wrap: wrap;
  gap: var(--bio-space-2);
}

.bio-sa-material {
  flex: 1 1 260px;
  min-width: 0;
  padding: var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-surface);
}

.bio-sa-material-fields {
  display: grid;
  /* 112px：SRC 三个材料块各约 264px 宽，140px 的最小列宽会让它退化成单列
     （4 个参数竖排 200+px，把 PM 表顶到页脚外）；112px 正好两列。 */
  grid-template-columns: repeat(auto-fit, minmax(112px, 1fr));
  gap: var(--bio-space-1);
}

.bio-sa-material-title {
  display: flex;
  justify-content: space-between;
  gap: var(--bio-space-1);
  margin: 0 0 var(--bio-space-1);
  font-size: var(--bio-font-sm);
  font-weight: 600;
}

.bio-sa-material-kind {
  color: var(--bio-text-dim);
  font-weight: 400;
}

.bio-sa-note {
  margin: 0;
  color: var(--bio-text-dim);
  font-size: var(--bio-font-sm);
}

.bio-sa-error {
  margin: 0;
  padding: var(--bio-space-1) var(--bio-space-2);
  border: 1px solid var(--bio-error);
  border-radius: var(--bio-radius-sm);
  color: var(--bio-error);
  font-size: var(--bio-font-sm);
  white-space: pre-wrap;
}

.bio-sa-summary {
  margin: 0;
  color: var(--bio-text);
  font-size: var(--bio-font-sm);
}

.bio-sa-charts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
  gap: var(--bio-space-2);
  align-items: start;
}

.bio-sa-panel {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  min-width: 0;
}

.bio-sa-chart-host {
  min-width: 0;
  /* flex 列里的图表不能收缩：收缩会把 SVG 裁成一条（overflow-x:auto 会
     把 overflow-y 也算成 auto），下一块内容就叠在图上。 */
  flex: 0 0 auto;
  overflow-x: auto;
}

.bio-sa-legend {
  display: flex;
  gap: var(--bio-space-2);
  margin: 0;
  color: var(--bio-text-dim);
  font-size: var(--bio-font-sm);
}

.bio-sa-legend-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-right: 4px;
}

.bio-sa-legend-dot--yield {
  background: var(--bio-warn);
}

.bio-sa-legend-dot--ultimate {
  background: var(--bio-error);
}

.bio-sa-chart-svg {
  display: block;
  width: 100%;
  height: auto;
}

.bio-sa-chart-grid {
  stroke: var(--bio-line);
  stroke-width: 1;
  stroke-dasharray: 2 4;
}

.bio-sa-chart-axis {
  stroke: var(--bio-line-hover);
  stroke-width: 1;
}

.bio-sa-chart-line {
  fill: none;
  stroke: var(--bio-accent);
  stroke-width: 2;
  stroke-linejoin: round;
  stroke-linecap: round;
}

.bio-sa-chart-point {
  fill: var(--bio-accent);
}

.bio-sa-chart-yield {
  fill: var(--bio-warn);
}

.bio-sa-chart-ultimate {
  fill: var(--bio-error);
}

.bio-sa-chart-tick {
  fill: var(--bio-text-dim);
  font-size: 11px;
}

.bio-sa-chart-axis-label {
  fill: var(--bio-text-dim);
  font-size: 12px;
}

.bio-sa-chart-empty {
  margin: 0;
  padding: var(--bio-space-4);
  border: 1px dashed var(--bio-line);
  border-radius: var(--bio-radius-sm);
  color: var(--bio-text-dim);
  font-size: var(--bio-font-sm);
  text-align: center;
}

.bio-sa-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--bio-font-sm);
}

.bio-sa-table th,
.bio-sa-table td {
  padding: 2px var(--bio-space-1);
  border-bottom: 1px solid var(--bio-line);
  text-align: right;
  white-space: nowrap;
}

.bio-sa-table th:first-child,
.bio-sa-table td:first-child {
  text-align: left;
}

.bio-sa-table thead th {
  color: var(--bio-text-dim);
  font-weight: 600;
}
`

/** 已注入样式文档（避免重复注入）。 */
const styledDocuments = new WeakSet()

function ensureStyles(api, doc) {
  if (doc === null || doc === undefined || styledDocuments.has(doc)) return
  const inject = api?.injectStylesOnce
  if (typeof inject !== 'function') return
  try {
    inject('bio-workbench.section-analysis', SECTION_ANALYSIS_STYLES, { doc })
    styledDocuments.add(doc)
  } catch (error) {
    console.warn('[bio-workbench-client] 截面分析对话框样式注入失败', error)
  }
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function el(doc, tag, className, text) {
  const node = doc.createElement(tag)
  if (className !== undefined && className !== '') node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function svgNode(doc, tag, attributes = {}) {
  const node =
    typeof doc.createElementNS === 'function'
      ? doc.createElementNS('http://www.w3.org/2000/svg', tag)
      : doc.createElement(tag)
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value))
  return node
}

/** 读当前文档：优先 store 快照，其次数据源的 `document()`。 */
function currentDocument(store, source) {
  const fromStore = store?.state?.document
  if (fromStore !== null && typeof fromStore === 'object') return fromStore
  if (source !== null && typeof source === 'object' && typeof source.document === 'function') {
    try {
      const document = source.document()
      if (document !== null && typeof document === 'object') return document
    } catch {
      return undefined
    }
  }
  return undefined
}

/** 材料模型的人读标签。 */
function modelKindLabel(modelKind) {
  switch (modelKind) {
    case 'steel-plastic':
      return t('workbench.section-analysis.model.steel-plastic')
    case 'concrete-confined':
      return t('workbench.section-analysis.model.concrete-confined')
    default:
      return t('workbench.section-analysis.model.elastic')
  }
}

/**
 * 打开截面分析对话框。
 *
 * @param {object} api 客户端插件 facade（`openDialogShell` / `openDialog` +
 *   `ui` / `injectStylesOnce` / `notify` 中若干项）
 * @param {{
 *   store?: object,
 *   source?: object,
 *   initialSectionId?: string,
 *   engineLoader?: Function,
 * }} [options]
 * @returns {object} `{ compute, close }`（测试/宿主可编程触发）
 * @throws {Error} 没有对话框能力 / 文档没有框架截面时抛可读错误
 */
export function openSectionAnalysisDialog(api, options = {}) {
  if (!canOpenDialog(api)) {
    throw new Error(
      '当前宿主没有对话框能力（api.openDialogShell / api.openDialog）：无法打开截面分析窗口。',
    )
  }
  const store = options.store
  const source =
    options.source ??
    (api?.structWorkbench !== null && typeof api?.structWorkbench === 'object'
      ? api.structWorkbench
      : undefined)
  const document = currentDocument(store, source)
  const sections = frameSectionsOf(document)
  if (sections.length === 0) {
    throw new Error(t('workbench.section-analysis.no-sections'))
  }

  let sectionId =
    typeof options.initialSectionId === 'string' &&
    sectionById(document, options.initialSectionId) !== undefined
      ? options.initialSectionId
      : String(sections[0]?.id ?? '')
  let rows = sectionMaterialRows(document, sectionId === '' ? undefined : sectionById(document, sectionId))
  /** @type {{ control: object, fieldKey: string, materialId: string }[]} */
  let paramControls = []
  let running = false
  let closed = false

  const handle = openWorkbenchDialog(api, {
    id: SECTION_ANALYSIS_DIALOG_ID,
    title: t('workbench.section-analysis.title'),
    description: t('workbench.section-analysis.description'),
    size: 'xwide',
    // 940：参数块（2~4 个本构参数）+ 两张并排图 + 7 行 PM 表刚好吃满；
    // 再矮就会把表格最后几行留在页脚后面（平台按可视区夹到 ~94vh）。
    height: 940,
    onClose: () => {
      closed = true
    },
  })
  const doc = handle.body?.ownerDocument ?? globalThis.document
  ensureStyles(api, doc)
  if (handle.body === undefined || handle.body === null) {
    throw new Error('截面分析对话框缺少正文宿主（handle.body）：宿主实现不完整。')
  }

  const root = el(doc, 'div', 'bio-sa-root')
  handle.body.append(root)

  /* ── 控制区：截面 / 轴力 ── */
  const controls = el(doc, 'div', 'bio-sa-controls')
  const kit = createDialogKit(api, doc)
  const sectionOptions = sections.map((section) => ({
    value: String(section.id ?? ''),
    label: String(section.name ?? section.id ?? '?'),
  }))
  const sectionSelect = kit.select({
    className: 'bio-sa-section',
    options: sectionOptions,
    value: sectionId,
    onChange: (value) => {
      sectionId = value
      const section = sectionById(currentDocument(store, source), sectionId)
      rows = sectionMaterialRows(currentDocument(store, source), section)
      renderParams()
      // 换截面后旧图已不对应：清掉曲线，提示重新计算。
      renderIdle()
    },
  })
  const axialInput = kit.text({
    className: 'bio-sa-axial',
    type: 'number',
    value: '0',
    onInput: () => {
      /* 值在计算时读取；这里不需要即时重算 */
    },
  })
  controls.append(
    kit.field({
      label: t('workbench.section-analysis.section'),
      row: true,
      control: sectionSelect,
    }).element,
    kit.field({
      label: t('workbench.section-analysis.axial'),
      row: true,
      unit: 'kN',
      control: axialInput,
    }).element,
  )
  root.append(controls)
  const axialNote = kit.note('bio-sa-note', t('workbench.section-analysis.axial-hint'))
  root.append(axialNote)

  /* ── 参数区 ── */
  const paramsHost = el(doc, 'div', 'bio-sa-params')
  root.append(paramsHost)

  function renderParams() {
    paramsHost.replaceChildren()
    paramControls = []
    const docNow = currentDocument(store, source)
    const section = sectionById(docNow, sectionId)
    rows = sectionMaterialRows(docNow, section)
    if (rows.length === 0) {
      paramsHost.append(kit.note('bio-sa-note', t('workbench.section-analysis.no-materials')))
      return
    }
    for (const row of rows) {
      const block = el(doc, 'div', 'bio-sa-material')
      const title = el(doc, 'h4', 'bio-sa-material-title', row.name)
      const kind = el(doc, 'span', 'bio-sa-material-kind', modelKindLabel(row.modelKind))
      title.append(kind)
      block.append(title)
      if (row.fields.length === 0) {
        block.append(
          kit.note('bio-sa-note', t('workbench.section-analysis.elastic-note')),
        )
      }
      const fieldsHost = el(doc, 'div', 'bio-sa-material-fields')
      for (const field of row.fields) {
        const control = kit.text({
          className: `bio-sa-param-${field.key}`,
          width: '7.5em',
          value: field.value,
        })
        paramControls.push({ control, fieldKey: field.key, materialId: row.materialId })
        fieldsHost.append(
          kit.field({
            label: t(field.labelKey),
            unit: field.unitKey === undefined ? undefined : t(field.unitKey),
            control,
          }).element,
        )
      }
      block.append(fieldsHost)
      paramsHost.append(block)
    }
  }

  /* ── 状态 / 错误 / 曲线 ── */
  const statusNote = kit.note('bio-sa-status', t('workbench.section-analysis.pending'))
  const errorNote = el(doc, 'p', 'bio-sa-error')
  errorNote.hidden = true
  const summaryNote = el(doc, 'p', 'bio-sa-summary')
  summaryNote.hidden = true
  const curveTitle = el(doc, 'h4', 'bio-sa-material-title', t('workbench.section-analysis.curve-title'))
  const curveHost = el(doc, 'div', 'bio-sa-chart-host bio-sa-chart')
  const curveLegend = el(doc, 'p', 'bio-sa-legend')
  const yieldDot = el(doc, 'span', 'bio-sa-legend-dot bio-sa-legend-dot--yield')
  const ultimateDot = el(doc, 'span', 'bio-sa-legend-dot bio-sa-legend-dot--ultimate')
  curveLegend.append(
    yieldDot,
    el(doc, 'span', '', t('workbench.section-analysis.legend-yield')),
    ultimateDot,
    el(doc, 'span', '', t('workbench.section-analysis.legend-ultimate')),
  )
  const pmTitle = el(doc, 'h4', 'bio-sa-material-title', t('workbench.section-analysis.pm-title'))
  const pmHost = el(doc, 'div', 'bio-sa-chart-host bio-sa-pm')
  const curvePanel = el(doc, 'div', 'bio-sa-panel')
  curvePanel.append(curveTitle, curveHost, curveLegend)
  const pmPanel = el(doc, 'div', 'bio-sa-panel')
  pmPanel.append(pmTitle, pmHost)
  const charts = el(doc, 'div', 'bio-sa-charts')
  charts.append(curvePanel, pmPanel)
  const pmTableHost = el(doc, 'div', 'bio-sa-pm-table')
  root.append(statusNote, errorNote, summaryNote, charts, pmTableHost)

  function showError(message) {
    const text = message === undefined || message === null ? '' : String(message)
    errorNote.textContent = text
    errorNote.hidden = text === ''
    if (typeof handle.setError === 'function') handle.setError(text)
  }

  function setStatus(message) {
    statusNote.textContent = message ?? ''
    statusNote.hidden = message === undefined || message === null || message === ''
  }

  function clearResults() {
    curveHost.replaceChildren()
    pmHost.replaceChildren()
    pmTableHost.replaceChildren()
    summaryNote.textContent = ''
    summaryNote.hidden = true
  }

  function renderIdle() {
    clearResults()
    setStatus(t('workbench.section-analysis.pending'))
    showError('')
  }

  /** 当前界面上的参数行（读输入框）。 */
  function currentRows() {
    return rows.map((row) => ({
      materialId: row.materialId,
      name: row.name,
      modelKind: row.modelKind,
      fields: row.fields.map((field) => {
        const control = paramControls.find(
          (entry) => entry.materialId === row.materialId && entry.fieldKey === field.key,
        )
        return { key: field.key, value: control === undefined ? field.value : control.control.value }
      }),
    }))
  }

  /* ── 绘图 ── */
  function drawEmpty(host, reason) {
    host.replaceChildren()
    const note = el(
      doc,
      'p',
      'bio-sa-chart-empty',
      t(
        reason === 'degenerate'
          ? 'workbench.section-analysis.chart-degenerate'
          : 'workbench.section-analysis.chart-empty',
      ),
    )
    host.append(note)
    host.setAttribute('aria-label', note.textContent)
  }

  function drawCurve(result) {
    const model = momentCurvatureChartModel(result?.points, result ?? {})
    if (model.empty) {
      drawEmpty(curveHost, model.reason)
      return model
    }
    const svg = svgNode(doc, 'svg', {
      class: 'bio-sa-chart-svg',
      viewBox: `0 0 ${model.width} ${model.height}`,
      role: 'img',
      'aria-label': t('workbench.section-analysis.chart-summary', {
        peak: String(model.domain.momentMax),
        curvature: String(model.domain.curvatureMax),
      }),
    })
    const add = (tag, attributes) => {
      const node = svgNode(doc, tag, attributes)
      svg.append(node)
      return node
    }
    for (const tick of model.xTicks) {
      add('line', {
        class: 'bio-sa-chart-grid',
        x1: tick.x,
        x2: tick.x,
        y1: model.plot.y,
        y2: model.plot.y + model.plot.height,
      })
    }
    for (const tick of model.yTicks) {
      add('line', {
        class: 'bio-sa-chart-grid',
        x1: model.plot.x,
        x2: model.plot.x + model.plot.width,
        y1: tick.y,
        y2: tick.y,
      })
    }
    add('line', {
      class: 'bio-sa-chart-axis',
      x1: model.plot.x,
      x2: model.plot.x,
      y1: model.plot.y,
      y2: model.plot.y + model.plot.height,
    })
    add('line', {
      class: 'bio-sa-chart-axis',
      x1: model.plot.x,
      x2: model.plot.x + model.plot.width,
      y1: model.plot.y + model.plot.height,
      y2: model.plot.y + model.plot.height,
    })
    for (const tick of model.xTicks) {
      const text = add('text', {
        class: 'bio-sa-chart-tick',
        x: tick.x,
        y: model.plot.y + model.plot.height + 15,
        'text-anchor': 'middle',
      })
      text.textContent = tick.label
    }
    for (const tick of model.yTicks) {
      const text = add('text', {
        class: 'bio-sa-chart-tick',
        x: model.plot.x - 6,
        y: tick.y + 3,
        'text-anchor': 'end',
      })
      text.textContent = tick.label
    }
    const xLabel = add('text', {
      class: 'bio-sa-chart-axis-label',
      x: model.plot.x + model.plot.width / 2,
      y: model.height - 6,
      'text-anchor': 'middle',
    })
    xLabel.textContent = t('workbench.section-analysis.chart-x-curvature')
    const yLabel = add('text', {
      class: 'bio-sa-chart-axis-label',
      x: 12,
      y: model.plot.y + model.plot.height / 2,
      'text-anchor': 'middle',
      transform: `rotate(-90 12 ${String(model.plot.y + model.plot.height / 2)})`,
    })
    yLabel.textContent = t('workbench.section-analysis.chart-y-moment')
    if (model.path !== '') add('path', { class: 'bio-sa-chart-line', d: model.path })
    for (const point of model.points) {
      add('circle', { class: 'bio-sa-chart-point', cx: point.x, cy: point.y, r: 2.2 })
    }
    if (model.yieldPoint !== undefined) {
      add('circle', {
        class: 'bio-sa-chart-yield',
        cx: model.yieldPoint.x,
        cy: model.yieldPoint.y,
        r: 4.2,
      })
    }
    if (model.ultimatePoint !== undefined) {
      add('circle', {
        class: 'bio-sa-chart-ultimate',
        cx: model.ultimatePoint.x,
        cy: model.ultimatePoint.y,
        r: 4.2,
      })
    }
    curveHost.replaceChildren(svg)
    curveHost.setAttribute('aria-label', svg.getAttribute('aria-label'))
    return model
  }

  function drawPm(result) {
    const model = pmChartModel(result?.points)
    if (model.empty) {
      drawEmpty(pmHost, model.reason)
      return model
    }
    const svg = svgNode(doc, 'svg', {
      class: 'bio-sa-chart-svg',
      viewBox: `0 0 ${model.width} ${model.height}`,
      role: 'img',
      'aria-label': t('workbench.section-analysis.pm-summary', {
        count: String(model.points.length),
      }),
    })
    const add = (tag, attributes) => {
      const node = svgNode(doc, tag, attributes)
      svg.append(node)
      return node
    }
    for (const tick of model.xTicks) {
      add('line', {
        class: 'bio-sa-chart-grid',
        x1: tick.x,
        x2: tick.x,
        y1: model.plot.y,
        y2: model.plot.y + model.plot.height,
      })
    }
    for (const tick of model.yTicks) {
      add('line', {
        class: 'bio-sa-chart-grid',
        x1: model.plot.x,
        x2: model.plot.x + model.plot.width,
        y1: tick.y,
        y2: tick.y,
      })
    }
    add('line', {
      class: 'bio-sa-chart-axis',
      x1: model.plot.x,
      x2: model.plot.x,
      y1: model.plot.y,
      y2: model.plot.y + model.plot.height,
    })
    add('line', {
      class: 'bio-sa-chart-axis',
      x1: model.plot.x,
      x2: model.plot.x + model.plot.width,
      y1: model.plot.y + model.plot.height,
      y2: model.plot.y + model.plot.height,
    })
    for (const series of model.series) {
      if (series.path === '') continue
      add('path', { class: 'bio-sa-chart-line', d: series.path })
      for (const point of series.points) {
        add('circle', {
          class: 'bio-sa-chart-point',
          cx: point.x,
          cy: point.y,
          r: 2.6,
        })
      }
    }
    for (const tick of model.xTicks) {
      const text = add('text', {
        class: 'bio-sa-chart-tick',
        x: tick.x,
        y: model.plot.y + model.plot.height + 15,
        'text-anchor': 'middle',
      })
      text.textContent = tick.label
    }
    for (const tick of model.yTicks) {
      const text = add('text', {
        class: 'bio-sa-chart-tick',
        x: model.plot.x - 6,
        y: tick.y + 3,
        'text-anchor': 'end',
      })
      text.textContent = tick.label
    }
    const xLabel = add('text', {
      class: 'bio-sa-chart-axis-label',
      x: model.plot.x + model.plot.width / 2,
      y: model.height - 6,
      'text-anchor': 'middle',
    })
    xLabel.textContent = t('workbench.section-analysis.chart-x-axial')
    const yLabel = add('text', {
      class: 'bio-sa-chart-axis-label',
      x: 12,
      y: model.plot.y + model.plot.height / 2,
      'text-anchor': 'middle',
      transform: `rotate(-90 12 ${String(model.plot.y + model.plot.height / 2)})`,
    })
    yLabel.textContent = t('workbench.section-analysis.chart-y-moment')
    pmHost.replaceChildren(svg)
    pmHost.setAttribute('aria-label', svg.getAttribute('aria-label'))
    return model
  }

  /**
   * PM 表格（同一份数据的可读版本：方向角 / 轴力 / 弯矩 / 曲率 / 状态）。
   *
   * 与图分开成独立全宽区域：PM 点表有 5 列，塞进半栏会把数值挤成两行。
   */
  function drawPmTable(result) {
    const rows = pmTableRows(result)
    if (rows.length === 0) {
      pmTableHost.replaceChildren()
      return
    }
    const table = el(doc, 'table', 'bio-sa-table')
    const thead = el(doc, 'thead')
    const headerRow = el(doc, 'tr')
    for (const key of [
      'workbench.section-analysis.column-angle',
      'workbench.section-analysis.column-axial',
      'workbench.section-analysis.column-moment',
      'workbench.section-analysis.column-curvature',
      'workbench.section-analysis.column-state',
    ]) {
      headerRow.append(el(doc, 'th', '', t(key)))
    }
    thead.append(headerRow)
    const tbody = el(doc, 'tbody')
    for (const row of rows) {
      const tr = el(doc, 'tr', 'bio-sa-pm-row')
      for (const cell of [row.angle, row.axialForce, row.moment, row.curvature, row.state]) {
        tr.append(el(doc, 'td', '', cell))
      }
      tbody.append(tr)
    }
    table.append(thead, tbody)
    pmTableHost.replaceChildren(table)
  }

  /* ── 计算 ── */
  async function compute() {
    if (running || closed) return undefined
    running = true
    showError('')
    setStatus(t('workbench.section-analysis.computing'))
    computeButton.setLoading(true)
    try {
      const documentNow = currentDocument(store, source)
      const request = buildSectionAnalysisRequest({
        document: documentNow,
        sectionId,
        axialText: axialInput.value,
        rows: currentRows(),
        steps: SECTION_ANALYSIS_STEPS,
        curvatureSteps: SECTION_ANALYSIS_CURVATURE_STEPS,
      })
      let active = sectionAnalysisEngine()
      if (active === null) {
        active = await ensureSectionAnalysisEngine(options.engineLoader)
      }
      if (active === null) {
        throw new Error(t('workbench.section-analysis.engine-missing'))
      }
      const problems = []
      let curveResult
      let pmResult
      try {
        curveResult = active.momentCurvature(request.input)
      } catch (error) {
        problems.push(t('workbench.section-analysis.curve-failed', { message: messageOf(error) }))
      }
      try {
        pmResult = active.pmInteraction(request.pmInput)
      } catch (error) {
        problems.push(t('workbench.section-analysis.pm-failed', { message: messageOf(error) }))
      }
      if (curveResult === undefined && pmResult === undefined) {
        throw new Error(problems.join('\n'))
      }
      clearResults()
      if (curveResult !== undefined) drawCurve(curveResult)
      else {
        drawEmpty(curveHost, 'empty')
      }
      if (pmResult !== undefined) {
        drawPm(pmResult)
        drawPmTable(pmResult)
      } else {
        drawEmpty(pmHost, 'empty')
        pmTableHost.replaceChildren()
      }
      const summary = [
        curveResult === undefined ? '' : sectionAnalysisSummary(curveResult, pmResult),
        curveResult === undefined ? '' : sectionGeometryText(curveResult),
      ]
        .filter((line) => line !== '')
        .join(' · ')
      summaryNote.textContent = summary
      summaryNote.hidden = summary === ''
      if (problems.length > 0) {
        showError(problems.join('\n'))
        setStatus(t('workbench.section-analysis.partial'))
      } else {
        setStatus(t('workbench.section-analysis.done'))
      }
      return { curve: curveResult, pm: pmResult }
    } catch (error) {
      clearResults()
      showError(messageOf(error))
      setStatus(t('workbench.section-analysis.failed'))
      return undefined
    } finally {
      running = false
      computeButton.setLoading(false)
      if (closed) return
      computeButton.setDisabled(false)
    }
  }

  /* ── 页脚 ── */
  const computeButton = kit.button({
    label: t('workbench.section-analysis.compute'),
    className: 'bio-sa-compute',
    variant: 'primary',
    onClick: () => {
      void compute()
    },
  })
  const closeButton = kit.button({
    label: t('workbench.section-analysis.close'),
    className: 'bio-sa-close',
    variant: 'secondary',
    onClick: () => {
      closed = true
      handle.close()
    },
  })
  handle.setOnSubmit?.(() => {
    void compute()
  })
  if (handle.footer !== undefined && handle.footer !== null) {
    handle.footer.append(closeButton.element, computeButton.element)
  }

  // 先画参数（不依赖引擎），再后台加载引擎；加载失败把原因写进状态行，
  // 用户仍能看到参数与错误（不弹空窗）。
  renderParams()
  renderIdle()
  if (sectionAnalysisEngine() === null) {
    void ensureSectionAnalysisEngine(options.engineLoader).then((engine) => {
      if (closed) return
      if (engine === null) {
        setStatus(t('workbench.section-analysis.engine-missing'))
      } else {
        setStatus(t('workbench.section-analysis.pending'))
      }
    })
  }

  return {
    handle,
    compute,
    close() {
      closed = true
      handle.close()
    },
    /** 当前选中的截面 id（测试用）。 */
    sectionId: () => sectionId,
    /** 参数行（测试用，读当前输入）。 */
    rows: () => currentRows(),
    /** 状态 / 错误原文（测试用）。 */
    status: () => statusNote.textContent,
    error: () => (errorNote.hidden ? '' : errorNote.textContent),
  }
}
