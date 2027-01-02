/**
 * 右栏「属性」面板（P227 起）：只保留选中对象的属性/几何/样式/组/可见/锁定。
 *
 * 对象列表与图层列表已迁到左栏「项目浏览器」（`geo-browser.js`）；本面板不再
 * 画列表，也不再自己 fetch。选择仍由 `geo-session` 这一份状态驱动——左栏行、
 * 视口拾取、右栏属性三处天然同步。
 *
 * 颜色/间距全部来自 `--bio-*` token，样式由 `index.js` 用
 * `injectStylesOnce` 注入（本文件只导出字符串）。
 */

import {
  GEO_KIND_LABELS,
  GEO_SURFACE_KINDS,
  describeObject,
  findObject,
  formatAngleDegrees,
  formatArea,
  formatLength,
  formatNumber,
  formatVec3,
  formatVolume,
  selectionSummary,
} from './geo-model.js'
import {
  GEO_MEASUREMENT_LABELS,
  isAnnotationKind,
} from './geo-annotation.js'
import { BREP_DISPLAY_LABELS, BREP_KIND_LABELS } from './geo-brep-session.js'
import { controlPointPanelInfoFromState } from './geo-controlpoints.js'
import {
  controlNetReason,
  controlNetSummary,
  describeControlNetState,
  untrimmedFaceSummary,
} from './geo-control-net.js'
import { surfaceAnalysisPanelRows } from './geo-surface-analysis.js'
import { formatFilterState, isFilterDefault } from './geo-filter.js'
import { formatSubSelectionState } from './geo-subobject.js'
import { polySurfaceSubObjectProperties } from './geo-polysurface-subobject.js'
import { formatVisibilityState } from './geo-visibility.js'
import {
  objectUserDataModel,
  userDataSizeText,
} from './geo-userdata.js'
import { subscribeLocale, t } from './i18n.js'

/** 生成曲面：显示网格与面积来自内核（P172），平面面仍走文档三角化。 */
function isGeneratedSurfaceKind(kind) {
  return GEO_SURFACE_KINDS.includes(kind) && kind !== 'planar-surface' && kind !== 'polysurface'
}

/**
 * 从主题 CSS 变量取一个可给 `<input type="color">` 用的 `#rrggbb`。
 *
 * 面板不能写死颜色字面量（design-token 门禁），但原生颜色输入需要一个合法
 * 初值；取主题 token，取不到就留空（浏览器自行给出默认色，用户改动后一定
 * 是合法 hex）。
 */
function themeHexColor(doc, token) {
  try {
    const value = doc?.defaultView
      ?.getComputedStyle?.(doc.documentElement)
      ?.getPropertyValue(token)
      ?.trim()
    return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : ''
  } catch {
    return ''
  }
}

/** 面板稳定 id（`<plugin-id>.<name>`）。 */
export const GEO_OBJECTS_PANEL_ID = 'bio-plugin-cad3d.geo-objects'

/** 面板样式；只使用 token，不含色值。 */
export const GEO_PANEL_STYLES = `
.bio-geo-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  color: var(--bio-text);
  font: 12px/1.5 ui-sans-serif, system-ui, sans-serif;
}
.bio-geo-panel-head {
  flex: none;
  display: flex;
  align-items: baseline;
  gap: var(--bio-space-2);
  padding: var(--bio-space-2) var(--bio-space-3);
  border-bottom: 1px solid var(--bio-line);
}
.bio-geo-panel-title {
  font-weight: 600;
}
/* P261：逐面颜色行（颜色输入 + 清除按钮）；只用布局 token，不写死颜色。 */
.bio-geo-face-color-row {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  padding: var(--bio-space-1) 0;
}
.bio-geo-face-color-row input[type='color'] {
  width: 40px;
  height: 22px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-panel);
  padding: 0;
}

/* R6 用户数据（只读）：键值表与不透明条目都用同一套行样式，不新增色值。 */
.bio-geo-userdata {
  margin-top: var(--bio-space-3);
  border-top: 1px solid var(--bio-line);
  padding-top: var(--bio-space-2);
}
.bio-geo-userdata-title {
  margin: 0 0 var(--bio-space-1);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  font-weight: 600;
}
.bio-geo-userdata-list {
  display: grid;
  grid-template-columns: minmax(72px, auto) 1fr;
  gap: 2px var(--bio-space-2);
  margin: 0;
}
.bio-geo-userdata-list dt {
  color: var(--bio-muted);
  overflow-wrap: anywhere;
}
.bio-geo-userdata-list dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.bio-geo-userdata-entry {
  margin: var(--bio-space-1) 0 0;
  padding: var(--bio-space-1) var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
}
.bio-geo-userdata-hint {
  margin: var(--bio-space-1) 0 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-geo-panel-count {
  margin-left: auto;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
/* 选中数量与类型（M7）：有选择时用强调色，与“对象总数”区分开。 */
.bio-geo-panel-selection {
  flex: none;
  max-width: 55%;
  overflow: hidden;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bio-geo-panel-selection.is-active {
  color: var(--bio-accent);
  font-weight: 600;
}
/* 过滤器 / 隐藏 / 子对象状态（P200）：一行小字，不抢对象列表的空间。 */
.bio-geo-panel-state {
  display: flex;
  flex-wrap: wrap;
  gap: var(--bio-space-1) var(--bio-space-3);
  padding: 0 var(--bio-space-3) var(--bio-space-2);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-geo-panel-state-chip {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bio-geo-panel-state-chip.is-active {
  color: var(--bio-warn);
}
.bio-geo-panel-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: var(--bio-space-2) var(--bio-space-2) var(--bio-space-3);
}
.bio-geo-panel-empty {
  padding: var(--bio-space-3);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-geo-group {
  margin-top: var(--bio-space-2);
}
.bio-geo-group:first-child {
  margin-top: 0;
}
.bio-geo-group-title {
  display: flex;
  align-items: baseline;
  gap: var(--bio-space-1);
  padding: var(--bio-space-1) var(--bio-space-2);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  letter-spacing: 0.04em;
}
.bio-geo-group-count {
  margin-left: auto;
  color: var(--bio-muted);
}
.bio-geo-row {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  width: 100%;
  min-height: var(--bio-control-sm);
  padding: 0 var(--bio-space-2);
  border: 0;
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.bio-geo-row:hover {
  background: var(--bio-hover);
}
.bio-geo-row.is-selected {
  background: var(--bio-sel);
  color: var(--bio-accent-text-strong);
}
.bio-geo-row:focus-visible {
  outline: none;
  box-shadow: 0 0 0 1px var(--bio-focus-ring);
}
.bio-geo-row-icon {
  flex: none;
  width: 14px;
  color: var(--bio-muted);
  text-align: center;
}
.bio-geo-row.is-selected .bio-geo-row-icon {
  color: var(--bio-accent);
}
.bio-geo-row-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bio-geo-row-kind {
  flex: none;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-geo-row-name {
  margin-left: auto;
  max-width: 45%;
  overflow: hidden;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bio-geo-props {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: var(--bio-space-2) var(--bio-space-3) var(--bio-space-3);
  border-top: 1px solid var(--bio-line);
}
.bio-geo-measurement {
  margin-top: var(--bio-space-2);
  padding-top: var(--bio-space-2);
  border-top: 1px solid var(--bio-line);
}
.bio-geo-props-title {
  margin: 0 0 var(--bio-space-1);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  font-weight: 600;
  letter-spacing: 0.04em;
}
.bio-geo-props-list {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: var(--bio-space-1) var(--bio-space-2);
  margin: 0;
  font-size: var(--bio-font-xs);
}
.bio-geo-props-list dt {
  color: var(--bio-muted);
}
.bio-geo-props-list dd {
  margin: 0;
  overflow-wrap: anywhere;
}
/* P240：可点击的统计值（边界边/非流形边 → 视口高亮）。只在真的有边时给动作样式。 */
.bio-geo-props-list dd.is-action {
  cursor: pointer;
  color: var(--bio-accent-text);
  text-decoration: underline dotted;
  text-underline-offset: 2px;
}
.bio-geo-props-list dd.is-action:hover {
  text-decoration-style: solid;
}
.bio-geo-props-list dd.is-action:focus-visible {
  outline: 1px solid var(--bio-accent);
  outline-offset: 1px;
}
.bio-geo-props-hint {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
/* ── 图层区（P171）：位于对象列表之前 ───────────────────────── */
.bio-geo-layers {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: var(--bio-space-1) var(--bio-space-1) var(--bio-space-2);
  border-bottom: 1px solid var(--bio-line);
}
.bio-geo-layers-head {
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
  padding: 0 var(--bio-space-1) var(--bio-space-1);
}
.bio-geo-layers-title {
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  font-weight: 600;
  letter-spacing: 0.04em;
}
.bio-geo-layers-actions {
  display: flex;
  gap: var(--bio-space-1);
  margin-left: auto;
}
.bio-geo-layer-row {
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
  min-height: var(--bio-control-sm);
  padding: 0 var(--bio-space-1);
  border-radius: var(--bio-radius-sm);
  color: var(--bio-text);
  cursor: pointer;
}
.bio-geo-layer-row:hover {
  background: var(--bio-hover);
}
.bio-geo-layer-row.is-selected {
  background: var(--bio-hover);
  box-shadow: inset 0 0 0 1px var(--bio-line);
}
.bio-geo-layer-row.is-current {
  background: var(--bio-sel);
  color: var(--bio-accent-text-strong);
}
.bio-geo-layer-row.is-current .bio-geo-layer-name {
  font-weight: 600;
}
.bio-geo-layer-select {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  min-width: 0;
  flex: 1 1 auto;
  height: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: inherit;
}
.bio-geo-layer-swatch {
  flex: none;
  width: 10px;
  height: 10px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-layer-color, transparent);
}
.bio-geo-layer-swatch.is-theme {
  background: var(--bio-panel);
}
.bio-geo-layer-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bio-geo-layer-count {
  flex: none;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  font-variant-numeric: tabular-nums;
}
.bio-geo-layer-badge {
  flex: none;
  padding: 0 var(--bio-space-1);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-accent);
  color: var(--bio-on-accent);
  font-size: var(--bio-font-xs);
}
.bio-geo-layer-controls {
  display: flex;
  flex: none;
  gap: 1px;
}
.bio-geo-icon-btn {
  min-width: 20px;
  height: 20px;
  padding: 0 2px;
  border: 0;
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: var(--bio-font-xs);
  line-height: 1;
  cursor: pointer;
}
.bio-geo-icon-btn:hover {
  background: var(--bio-hover);
  color: var(--bio-text);
}
.bio-geo-icon-btn[aria-pressed="true"] {
  color: var(--bio-accent);
}
.bio-geo-icon-btn[disabled] {
  opacity: 0.45;
  cursor: default;
}
.bio-geo-icon-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 1px var(--bio-focus-ring);
}
.bio-geo-layer-add,
.bio-geo-layer-assign {
  height: 22px;
  padding: 0 var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-panel);
  color: var(--bio-text);
  font: inherit;
  font-size: var(--bio-font-xs);
  cursor: pointer;
}
.bio-geo-layer-add:hover,
.bio-geo-layer-assign:hover {
  background: var(--bio-hover);
}
.bio-geo-layer-add[disabled],
.bio-geo-layer-assign[disabled] {
  opacity: 0.55;
  cursor: default;
}
.bio-geo-row-layer {
  flex: none;
  max-width: 34%;
  overflow: hidden;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  text-overflow: ellipsis;
  white-space: nowrap;
}
`

function setText(element, text) {
  element.textContent = text
}

/**
 * 曲面面积文案：内核给了面积才显示数字；加载中/失败/未同步统一显示「未就绪」，
 * 避免把「0.000 m²」或文档三角化的近似值误当成内核结果。
 */
function surfaceAreaText(summary) {
  if (Number.isFinite(summary.area)) return formatArea(summary.area)
  if (summary.surfaceStatus === 'loading') return t('cad3d.panel.not-ready-loading')
  return t('cad3d.panel.not-ready')
}

function appendProps(doc, root, summary, options = {}) {
  const title = doc.createElement('p')
  title.className = 'bio-geo-props-title'
  setText(title, t('cad3d.panel.selected-object'))
  root.append(title)

  const list = doc.createElement('dl')
  list.className = 'bio-geo-props-list'
  /**
   * 一行属性。`kind`/`count`/`onClick` 只给 P240 的网格统计用：
   * 有内容的计数行渲染成可点击值（键盘 Enter/Space 同效），点击后由 index
   * 让视口高亮对应边；0 条时保留纯文本与解释 title，不给假按钮。
   */
  const add = (key, value, options = {}) => {
    const dt = doc.createElement('dt')
    setText(dt, key)
    const dd = doc.createElement('dd')
    setText(dd, value)
    if (typeof options.role === 'string' && options.role !== '') {
      dd.setAttribute('data-role', options.role)
    }
    if (Number.isFinite(options.count)) dd.setAttribute('data-count', String(options.count))
    if (typeof options.title === 'string' && options.title !== '') dd.title = options.title
    if (typeof options.onClick === 'function') {
      dd.classList.add('is-action')
      dd.setAttribute('role', 'button')
      dd.tabIndex = 0
      dd.addEventListener('click', () => options.onClick())
      dd.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        options.onClick()
      })
    }
    list.append(dt, dd)
  }

  add('ID', summary.id)
  add(t('cad3d.panel.type'), summary.kindLabel)
  add(t('cad3d.panel.name'), summary.name === '' ? '—' : summary.name)
  add(t('cad3d.panel.layer'), summary.layerName === '' ? '—' : summary.layerName)
  // 用户编组（P212）：空串是“无组”，显式显示「—」而不是藏起整行。
  add(t('cad3d.panel.group'), typeof summary.group === 'string' && summary.group !== '' ? summary.group : '—')
  add(t('cad3d.panel.visible'), summary.visible ? t('cad3d.panel.yes') : t('cad3d.panel.no'))
  add(t('cad3d.panel.locked'), summary.locked ? t('cad3d.panel.yes') : t('cad3d.panel.no'))

  if (summary.kind === 'block-definition') {
    // 定义只在浏览器/属性面板里出现，不占模型空间：给“它是库”而不是一排「—」。
    add(t('cad3d.panel.block-name'), summary.blockName === '' ? '—' : summary.blockName)
    add(t('cad3d.panel.definition-id'), summary.id)
    add(t('cad3d.panel.local-objects'), t('cad3d.panel.p0', { p0: summary.definitionObjectCount ?? 0 }))
    add(t('cad3d.panel.instances'), t('cad3d.panel.p0', { p0: summary.instanceCount ?? 0 }))
    add(t('cad3d.panel.nested'), summary.nested === true ? t('cad3d.panel.yes-contains-block-instances') : t('cad3d.panel.no'))
    add(t('cad3d.panel.nesting-depth'), t('cad3d.panel.p0-levels-down-0-flat-block', { p0: summary.nestingDepth ?? 0 }))
    if (Array.isArray(summary.objectKinds) && summary.objectKinds.length > 0) {
      add(t('cad3d.panel.object-types'), summary.objectKinds.map((kind) => GEO_KIND_LABELS[kind] ?? kind).join('、'))
    }
    add(t('cad3d.panel.display'), t('cad3d.panel.definitions-are-not-displayed-directly-they'))
  } else if (summary.kind === 'block-instance') {
    add(t('cad3d.panel.block-name'), summary.blockName === '' ? '—' : summary.blockName)
    add(t('cad3d.panel.definition-id'), summary.definitionId === '' ? '—' : summary.definitionId)
    add(t('cad3d.panel.insertion-point'), Array.isArray(summary.insert) ? `(${formatVec3(summary.insert)}) m` : '—')
    add(
      t('cad3d.panel.rotation'),
      t('cad3d.panel.p0-p1-rad-about-world-z', { p0: formatAngleDegrees(summary.rotation ?? 0), p1: formatNumber(summary.rotation ?? 0, 4) }),
    )
    add(t('cad3d.panel.scale'), Array.isArray(summary.scale) ? summary.scale.map((value) => formatNumber(value, 4)).join(' × ') : '—')
    add(t('cad3d.panel.objects-in-definition'), t('cad3d.panel.p0', { p0: summary.definitionObjectCount ?? 0 }))
    add(t('cad3d.panel.display-primitives'), t('cad3d.panel.p0-expanded-definition-geometry', { p0: summary.primitiveCount ?? 0 }))
    add(t('cad3d.panel.nested'), summary.nested === true ? t('cad3d.panel.yes-definition-contains-block-instances') : t('cad3d.panel.no'))
    add(t('cad3d.panel.nesting-depth'), t('cad3d.panel.p0-levels-including-this-instance-1-flat-block', { p0: summary.nestingDepth ?? 1 }))
    if (summary.userStringCount > 0) {
      add(t('cad3d.panel.block-attributes-user-strings'), t('cad3d.panel.p0-read-only-see-user-data-below', { p0: summary.userStringCount }))
    }
    if (Array.isArray(summary.blockWarnings) && summary.blockWarnings.length > 0) {
      add(t('cad3d.panel.expansion-warnings'), summary.blockWarnings.join('；'))
    }
    add(t('cad3d.panel.edit'), t('cad3d.panel.transform-the-block-instance-internal-geometry'))
  } else if (summary.kind === 'point') {
    add(t('cad3d.panel.coordinates'), summary.position === undefined ? '—' : `(${formatVec3(summary.position)}) m`)
  } else if (isAnnotationKind(summary.kind)) {
    // 注释（P217）：类型/测量值/精度/文本/字高全部只读；编辑入口是下面的
    // 「编辑标注…」按钮（走 session.update，一条 undo）。
    add(t('cad3d.panel.reference-points'), t('cad3d.panel.p0', { p0: summary.pointCount ?? 0 }))
    if (Number.isFinite(summary.measurement)) {
      add(t('cad3d.panel.measured-value'), formatLength(summary.measurement))
    } else if (summary.kind === 'level') {
      add(t('cad3d.panel.elevation'), summary.annotationText ?? '—')
    }
    add(t('cad3d.panel.displayed-text'), summary.annotationText === undefined ? '—' : summary.annotationText)
    add(t('cad3d.panel.precision'), String(summary.precision ?? 3))
    if (Number.isFinite(summary.height)) add(t('cad3d.panel.text-height'), formatLength(summary.height))
    if (Number.isFinite(summary.rotation)) add(t('cad3d.panel.rotation-angle'), formatAngleDegrees(summary.rotation))
    if (Array.isArray(summary.offset)) {
      add(t('cad3d.panel.dimension-offset'), `(${formatVec3(summary.offset)}) m`)
    }
    if (typeof summary.textOverride === 'string' && summary.textOverride !== '') {
      add(t('cad3d.panel.override-text'), summary.textOverride)
    }
    if (Array.isArray(summary.pointRefs)) {
      add(t('cad3d.panel.leader-vertices'), summary.pointRefs.join(' → '))
    } else if (typeof summary.startRef === 'string') {
      add(t('cad3d.panel.measurement-points'), `${summary.startRef} → ${summary.endRef}`)
    } else if (typeof summary.positionRef === 'string') {
      add(t('cad3d.panel.anchor'), summary.positionRef)
    }
    // 让“为什么变换/控制点按钮不适用”在属性区也有答案，而不是只靠禁用提示。
    add(t('cad3d.panel.transform'), t('cad3d.panel.not-applicable-annotations-follow-referenced'))
    add(t('cad3d.panel.control-points'), t('cad3d.panel.not-applicable-annotations-are-generated-from'))
  } else if (summary.kind === 'line') {
    add(t('cad3d.panel.start'), Array.isArray(summary.start) ? `(${formatVec3(summary.start)}) m` : '—')
    add(t('cad3d.panel.end'), Array.isArray(summary.end) ? `(${formatVec3(summary.end)}) m` : '—')
    add(t('cad3d.panel.length'), Number.isFinite(summary.length) ? formatLength(summary.length) : '—')
    add(
      t('cad3d.panel.angle'),
      Number.isFinite(summary.angle)
        ? t('cad3d.panel.p0-in-the-xy-plane-counterclockwise-is-positive', { p0: formatAngleDegrees(summary.angle) })
        : '—',
    )
  } else if (summary.kind === 'arc') {
    add(t('cad3d.panel.center'), Array.isArray(summary.center) ? `(${formatVec3(summary.center)}) m` : '—')
    add(t('cad3d.panel.radius'), Number.isFinite(summary.radius) ? formatLength(summary.radius) : '—')
    add(
      t('cad3d.panel.start-angle'),
      Number.isFinite(summary.startAngle) ? formatAngleDegrees(summary.startAngle) : '—',
    )
    add(t('cad3d.panel.end-angle'), Number.isFinite(summary.endAngle) ? formatAngleDegrees(summary.endAngle) : '—')
    add(t('cad3d.panel.central-angle'), Number.isFinite(summary.sweep) ? formatAngleDegrees(summary.sweep) : '—')
    add(t('cad3d.panel.normal'), Array.isArray(summary.normal) ? `(${formatVec3(summary.normal)})` : '—')
    add(t('cad3d.panel.full-circle'), summary.fullCircle === true ? t('cad3d.panel.yes-sweep-2') : t('cad3d.panel.no'))
    add(t('cad3d.panel.arc-length'), Number.isFinite(summary.length) ? formatLength(summary.length) : '—')
  } else if (summary.kind === 'ellipse') {
    add(t('cad3d.panel.center-2'), Array.isArray(summary.center) ? `(${formatVec3(summary.center)}) m` : '—')
    add(t('cad3d.panel.semi-major-axis'), Number.isFinite(summary.majorRadius) ? formatLength(summary.majorRadius) : '—')
    add(t('cad3d.panel.semi-minor-axis'), Number.isFinite(summary.minorRadius) ? formatLength(summary.minorRadius) : '—')
    add(t('cad3d.panel.major-axis-xaxis'), Array.isArray(summary.xAxis) ? `(${formatVec3(summary.xAxis)})` : '—')
    add(
      t('cad3d.panel.start-angle'),
      Number.isFinite(summary.startAngle) ? formatAngleDegrees(summary.startAngle) : '—',
    )
    add(t('cad3d.panel.end-angle'), Number.isFinite(summary.endAngle) ? formatAngleDegrees(summary.endAngle) : '—')
    add(t('cad3d.panel.full-ellipse'), summary.fullEllipse === true ? t('cad3d.panel.yes-sweep-2') : t('cad3d.panel.no'))
    add(
      t('cad3d.panel.perimeter-numerical-integration'),
      Number.isFinite(summary.circumference) ? formatLength(summary.circumference) : '—',
    )
    add(t('cad3d.panel.arc-length'), Number.isFinite(summary.length) ? formatLength(summary.length) : '—')
  } else if (summary.kind === 'polyline') {
    add(t('cad3d.panel.vertex-count'), t('cad3d.panel.p0', { p0: summary.vertexCount ?? 0 }))
    add(t('cad3d.panel.closed'), summary.closed === true ? t('cad3d.panel.yes') : t('cad3d.panel.no'))
    add(t('cad3d.panel.length'), Number.isFinite(summary.length) ? formatLength(summary.length) : '—')
    if (Array.isArray(summary.vertices) && summary.vertices.length > 0) {
      const preview = summary.vertices
        .slice(0, 4)
        .map((point) => `(${formatVec3(point)})`)
        .join(' → ')
      add(
        t('cad3d.panel.vertex'),
        summary.vertices.length > 4 ? t('cad3d.panel.p0-p1-points-total', { p0: preview, p1: summary.vertices.length }) : preview,
      )
    }
  } else if (summary.kind === 'polycurve') {
    add(t('cad3d.panel.segment-count'), t('cad3d.panel.p0-2', { p0: summary.segmentCount ?? 0 }))
    const histogram = summary.segmentTypes ?? {}
    const histogramText = Object.entries(histogram)
      .filter(([, count]) => count > 0)
      .map(([kind, count]) => `${GEO_KIND_LABELS[kind] ?? kind} ${count}`)
      .join(' · ')
    add(t('cad3d.panel.type-histogram'), histogramText === '' ? '—' : histogramText)
    add('continuity', summary.continuity === 'g1' ? t('cad3d.panel.g1-tangent-continuous') : t('cad3d.panel.g0-position-continuous'))
    add(t('cad3d.panel.closed'), summary.closed === true ? t('cad3d.panel.yes') : t('cad3d.panel.no'))
    add(t('cad3d.panel.total-length'), Number.isFinite(summary.length) ? formatLength(summary.length) : '—')
    if (Array.isArray(summary.segmentKinds)) {
      add(t('cad3d.panel.segments'), summary.segmentKinds.map((kind) => GEO_KIND_LABELS[kind] ?? kind).join(' → '))
    }
    if (Array.isArray(summary.segmentDomains)) {
      add(
        t('cad3d.panel.segment-domain'),
        summary.segmentDomains
          .map((entry) => `[${formatNumber(entry[0], 3)}, ${formatNumber(entry[1], 3)}]`)
          .join(' '),
      )
    }
  } else if (summary.kind === 'nurbs-curve') {
    // 初等提示：面板先回答“这条 NURBS 其实是线/圆/弧/…”，再列 NURBS 字段。
    const primitiveKind = summary.primitiveKind
    const primitiveLabels = {
      line: t('cad3d.panel.line'),
      polyline: t('cad3d.panel.polyline'),
      circle: t('cad3d.panel.circle'),
      arc: t('cad3d.panel.arc'),
      ellipse: t('cad3d.panel.ellipse'),
      spline: t('cad3d.panel.spline'),
    }
    if (primitiveKind !== undefined) {
      add(t('cad3d.panel.curve-type'), primitiveLabels[primitiveKind] ?? primitiveKind)
    }
    if (primitiveKind === 'line') {
      if (Array.isArray(summary.start) && Array.isArray(summary.end)) {
        add(t('cad3d.panel.start'), `(${formatVec3(summary.start)}) m`)
        add(t('cad3d.panel.end'), `(${formatVec3(summary.end)}) m`)
      }
    } else if (primitiveKind === 'polyline') {
      add(t('cad3d.panel.vertex'), t('cad3d.panel.p0', { p0: summary.vertexCount ?? 0 }))
      add(t('cad3d.panel.closed'), summary.closed === true ? t('cad3d.panel.yes') : t('cad3d.panel.no'))
    } else if (primitiveKind === 'circle') {
      if (Array.isArray(summary.center)) add(t('cad3d.panel.center-2'), `(${formatVec3(summary.center)}) m`)
      if (summary.radius !== undefined) add(t('cad3d.panel.radius'), formatLength(summary.radius))
    } else if (primitiveKind === 'arc') {
      if (Array.isArray(summary.start)) add(t('cad3d.panel.start'), `(${formatVec3(summary.start)}) m`)
      if (Array.isArray(summary.through)) add(t('cad3d.panel.through-points'), `(${formatVec3(summary.through)}) m`)
      if (Array.isArray(summary.end)) add(t('cad3d.panel.end'), `(${formatVec3(summary.end)}) m`)
      if (summary.radius !== undefined) add(t('cad3d.panel.radius'), formatLength(summary.radius))
      if (summary.sweep !== undefined) add(t('cad3d.panel.central-angle'), formatAngleDegrees(summary.sweep))
    } else if (primitiveKind === 'ellipse') {
      if (Array.isArray(summary.center)) add(t('cad3d.panel.center-2'), `(${formatVec3(summary.center)}) m`)
      if (summary.majorRadius !== undefined) add(t('cad3d.panel.semi-major-axis'), formatLength(summary.majorRadius))
      if (summary.minorRadius !== undefined) add(t('cad3d.panel.semi-minor-axis'), formatLength(summary.minorRadius))
      if (summary.rotation !== undefined) add(t('cad3d.panel.rotation-angle'), formatAngleDegrees(summary.rotation))
    } else if (primitiveKind === 'spline') {
      add(t('cad3d.panel.fit-points'), t('cad3d.panel.p0', { p0: summary.fitPointCount ?? 0 }))
      add(t('cad3d.panel.closed'), summary.closed === true ? t('cad3d.panel.yes') : t('cad3d.panel.no'))
    }
    add(t('cad3d.panel.degree'), summary.degree === undefined ? '—' : String(summary.degree))
    add(t('cad3d.panel.poles'), t('cad3d.panel.p0', { p0: summary.poleCount ?? 0 }))
    const knots = Array.isArray(summary.knots) ? summary.knots : []
    const multiplicities = Array.isArray(summary.multiplicities) ? summary.multiplicities : []
    add(t('cad3d.panel.knots'), t('cad3d.panel.p0-p1-internal', { p0: knots.length, p1: Math.max(0, knots.length - 2) }))
    add('knots', knots.length === 0 ? '—' : `[${knots.map((knot) => formatNumber(knot, 4)).join(', ')}]`)
    add(
      t('cad3d.panel.multiplicity'),
      multiplicities.length === 0 ? '—' : `[${multiplicities.join(', ')}]`,
    )
    add(t('cad3d.panel.rational'), summary.rational === true ? t('cad3d.panel.yes') : t('cad3d.panel.no-weights-default-to-1'))
    add(t('cad3d.panel.periodic'), summary.periodic === true ? t('cad3d.panel.yes-periodic-sampling-is-not-yet-supported-for') : t('cad3d.panel.no'))
    add(
      t('cad3d.panel.control-point-groups'),
      t('cad3d.panel.p0-poles-1-group-cannot-add-or-remove', { p0: summary.controlPointGroups?.[0]?.pointCount ?? summary.poleCount ?? 0 }),
    )
    add(
      t('cad3d.panel.weights'),
      Array.isArray(summary.weights)
        ? summary.weights.map((weight) => formatNumber(weight, 4)).join(' / ')
        : t('cad3d.panel.non-rational'),
    )
    // 采样近似值：精确长度以内核 createGeoNurbsCurve 的 B-Rep 为准。
    add(t('cad3d.panel.length-approximate'), summary.length === undefined ? '—' : formatLength(summary.length))
  } else if (summary.kind === 'trimmed-curve') {
    add(t('cad3d.panel.source-curve'), summary.source === undefined || summary.source === '' ? '—' : summary.source)
    add(t('cad3d.panel.start-parameter'), summary.start === undefined ? '—' : formatNumber(summary.start, 4))
    add(t('cad3d.panel.end-parameter'), summary.end === undefined ? '—' : formatNumber(summary.end, 4))
    // 采样近似值：精确端点/长度以内核 trimGeoCurve 的 B-Rep 结果为准。
    add(t('cad3d.panel.length-approximate'), summary.length === undefined ? '—' : formatLength(summary.length))
  } else if (summary.kind === 'offset-curve') {
    add(t('cad3d.panel.source-curve'), summary.source === undefined || summary.source === '' ? '—' : summary.source)
    add(t('cad3d.panel.offset-distance'), summary.distance === undefined ? '—' : formatLength(summary.distance))
    // 采样近似值：精确长度以内核 offsetGeoCurve 的 B-Rep 结果为准。
    add(t('cad3d.panel.length-approximate'), summary.length === undefined ? '—' : formatLength(summary.length))
  } else if (summary.kind === 'mesh') {
    // 顶点/边/三角/边界边/非流形边是文档几何的离散统计（P240）；体积/面积
    // 优先内核 measure（同口径），未测量时用客户端离散值兜底，避免一片「—」。
    add(t('cad3d.panel.vertex'), t('cad3d.panel.p0', { p0: summary.vertexCount ?? 0 }))
    add(t('cad3d.panel.edge'), t('cad3d.panel.p0-3', { p0: summary.edgeCount ?? 0 }))
    add(t('cad3d.panel.triangle'), t('cad3d.panel.p0', { p0: summary.triangleCount ?? 0 }))
    if (summary.poly !== undefined) {
      add(
        t('cad3d.panel.polygon-face'),
        t('cad3d.panel.p0-quads-p1-n-gons-p2-triangles-p3', { p0: summary.poly.faceCount ?? 0, p1: summary.poly.quadCount ?? 0, p2: summary.poly.nGonCount ?? 0, p3: summary.poly.triangleFaceCount ?? 0 }),
        {
          role: 'mesh-poly-faces',
          title: t('cad3d.panel.adr-0069-native-polygon-table-statistics-3-n'),
        },
      )
      add(t('cad3d.panel.polygon-edges'), t('cad3d.panel.p0-3', { p0: summary.poly.polyEdgeCount ?? 0 }), {
        role: 'mesh-poly-edges',
        title: t('cad3d.panel.real-polygon-outline-edge-count-excluding'),
      })
      if (summary.poly.hasCornerNormals === true) {
        add(t('cad3d.panel.crease-normals'), t('cad3d.panel.yes-face-corner-normals-preserved'), {
          role: 'mesh-poly-corner-normals',
          title: t('cad3d.panel.creases-are-stored-in-poly-cornernormalsbase64'),
        })
      }
    }
    const boundaryCount = Number.isFinite(summary.boundaryEdgeCount)
      ? summary.boundaryEdgeCount
      : 0
    add(t('cad3d.panel.boundary-edges'), t('cad3d.panel.p0-3', { p0: boundaryCount }), {
      role: 'mesh-boundary-edges',
      count: boundaryCount,
      title:
        boundaryCount > 0
          ? t('cad3d.panel.click-to-highlight-all-boundary-edges-in-the')
          : t('cad3d.panel.no-boundary-edges-every-edge-is-used-by-exactly'),
      ...(boundaryCount > 0 && typeof options.onMeshEdgeHighlight === 'function'
        ? { onClick: () => options.onMeshEdgeHighlight(summary.id, 'boundary') }
        : {}),
    })
    const boundaryLoopCount = Number.isFinite(summary.boundaryLoopCount)
      ? summary.boundaryLoopCount
      : 0
    add(t('cad3d.panel.boundary-loops'), t('cad3d.panel.p0', { p0: boundaryLoopCount }), {
      role: 'mesh-boundary-loops',
      count: boundaryLoopCount,
      title:
        boundaryLoopCount > 0
          ? t('cad3d.panel.number-of-closed-loops-formed-by-connected')
          : t('cad3d.panel.no-boundary-loops-the-mesh-is-closed-or-its'),
    })
    const watertight = summary.watertight === true
    add(t('cad3d.panel.watertight'), watertight ? t('cad3d.panel.yes') : t('cad3d.panel.no'), {
      role: 'mesh-watertight',
      count: watertight ? 1 : 0,
      title: watertight
        ? t('cad3d.panel.every-edge-is-used-by-exactly-2-triangles-with')
        : t('cad3d.panel.has-boundary-non-manifold-edges-or-inconsistent') +
          t('cad3d.panel.planar-cuts-trims-are-not-capped-by-default'),
    })
    const nonManifoldCount = Number.isFinite(summary.nonManifoldEdgeCount)
      ? summary.nonManifoldEdgeCount
      : 0
    add(t('cad3d.panel.non-manifold-edges'), t('cad3d.panel.p0-3', { p0: nonManifoldCount }), {
      role: 'mesh-non-manifold-edges',
      count: nonManifoldCount,
      title:
        nonManifoldCount > 0
          ? t('cad3d.panel.click-to-highlight-all-non-manifold-edges-in')
          : t('cad3d.panel.no-non-manifold-edges'),
      ...(nonManifoldCount > 0 && typeof options.onMeshEdgeHighlight === 'function'
        ? { onClick: () => options.onMeshEdgeHighlight(summary.id, 'nonManifold') }
        : {}),
    })
    add(t('cad3d.panel.average-edge-length'), summary.averageEdgeLength === undefined ? '—' : formatLength(summary.averageEdgeLength), {
      title: t('cad3d.panel.average-unique-undirected-edge-length-m2-p248'),
    })
    add(t('cad3d.panel.volume'), summary.volume === undefined ? '—' : formatVolume(summary.volume))
    const bounds = summary.kernelBounds ?? summary.meshBounds
    if (
      bounds !== undefined &&
      Array.isArray(bounds.min) &&
      Array.isArray(bounds.max)
    ) {
      add(t('cad3d.panel.bounding-box'), `(${formatVec3(bounds.min)}) ~ (${formatVec3(bounds.max)}) m`)
    } else {
      add(t('cad3d.panel.bounding-box'), '—')
    }
    const area = Number.isFinite(summary.kernelArea)
      ? summary.kernelArea
      : Number.isFinite(summary.meshArea)
        ? summary.meshArea
        : undefined
    add(t('cad3d.panel.area'), area === undefined ? '—' : formatArea(area))
    // 流形优先用内核判定；内核未测量时用客户端边界边/非流形边推导（不冒充内核）。
    const manifold =
      typeof summary.manifold === 'boolean'
        ? summary.manifold
          ? t('cad3d.panel.yes')
          : t('cad3d.panel.no')
        : Number.isFinite(summary.boundaryEdgeCount) &&
            Number.isFinite(summary.nonManifoldEdgeCount)
          ? boundaryCount === 0 && nonManifoldCount === 0
            ? t('cad3d.panel.yes-client')
            : t('cad3d.panel.no-client')
          : '—'
    add(t('cad3d.panel.manifold'), manifold)
    // M5/P253：只读分析入口与结果。未分析时是可点击的「点击计算」，分析后
    // 显示内核数字；分析本身不写文档、不占 undo（面板只是缓存展示）。
    const analysis = summary.analysis !== null && typeof summary.analysis === 'object'
      ? summary.analysis
      : null
    const analysisCurvature = analysis?.kind === 'curvature' ? analysis : null
    const analysisDraft = analysis?.kind === 'draft' ? analysis : null
    const analysisStats = analysis?.kind === 'statistics' ? analysis : null
    const analysisEdges = analysis?.kind === 'edges' ? analysis : null
    const runAnalysis = (kind) =>
      typeof options.onMeshAnalyze === 'function'
        ? { onClick: () => options.onMeshAnalyze(summary.id, kind) }
        : {}
    add(
      t('cad3d.panel.curvature'),
      analysisCurvature === null
        ? t('cad3d.panel.click-to-calculate-gaussian-discrete')
        : `${analysisCurvature.curvature === 'mean' ? t('cad3d.panel.mean') : t('cad3d.panel.gaussian')}：` +
          `${formatNumber(analysisCurvature.min, 4)} … ${formatNumber(analysisCurvature.max, 4)} ` +
          `${analysisCurvature.curvature === 'mean' ? '1/m' : '1/m²'}` +
          t('cad3d.panel.mean-p0', { p0: formatNumber(analysisCurvature.mean, 4) }),
      {
        role: 'mesh-curvature',
        title: t('cad3d.panel.gaussian-uses-angle-defect-and-mean-uses'),
        ...runAnalysis('curvature'),
      },
    )
    add(
      t('cad3d.panel.draft-angle'),
      analysisDraft === null
        ? t('cad3d.panel.click-to-calculate-z-pull-read-only')
        : `${formatNumber(analysisDraft.min, 2)}° … ${formatNumber(analysisDraft.max, 2)}°；` +
          t('cad3d.panel.p0-undercut-faces-p1-vertical-faces', { p0: analysisDraft.undercutFaces ?? 0, p1: analysisDraft.verticalFaces ?? 0 }),
      {
        role: 'mesh-draft',
        title: t('cad3d.panel.angle-between-face-normal-and-pull-direction'),
        ...runAnalysis('draft'),
      },
    )
    add(
      t('cad3d.panel.edge-analysis'),
      analysisEdges === null
        ? t('cad3d.panel.click-to-show-boundary-non-manifold-edges')
        : t('cad3d.panel.p0-boundary-edges-p1-non-manifold-edges', { p0: analysisEdges.boundaryEdges ?? 0, p1: analysisEdges.nonManifoldEdges ?? 0 }),
      {
        role: 'mesh-edge-analysis',
        title: t('cad3d.panel.highlight-boundary-edges-yellow-and-non'),
        ...runAnalysis('edges'),
      },
    )
    add(
      t('cad3d.panel.mesh-statistics'),
      analysisStats === null
        ? t('cad3d.panel.click-to-compute-volume-area-centroid-inertia')
        : t('cad3d.panel.volume-p0-area-p1', { p0: formatVolume(analysisStats.absVolume), p1: formatArea(analysisStats.area) }),
      {
        role: 'mesh-statistics',
        title: t('cad3d.panel.kernel-discrete-statistics-volume-area-centroid'),
        ...runAnalysis('statistics'),
      },
    )
    if (analysisStats !== null) {
      const centroid = analysisStats.massProperties?.centroid ?? analysisStats.areaCentroid
      if (Array.isArray(centroid)) {
        add(t('cad3d.panel.centroid'), `(${formatVec3(centroid)}) m`, { role: 'mesh-centroid' })
      }
      const inertia = analysisStats.massProperties?.inertia
      if (inertia !== null && inertia !== undefined) {
        add(
          t('cad3d.panel.inertia-density-1'),
          `Ixx ${formatNumber(inertia.xx, 4)}、Iyy ${formatNumber(inertia.yy, 4)}、` +
            `Izz ${formatNumber(inertia.zz, 4)} kg·m²`,
          {
            role: 'mesh-inertia',
            title: t('cad3d.panel.inertia-about-the-centroid-tetrahedral'),
          },
        )
      }
      const warnings = Array.isArray(analysisStats.warnings) ? analysisStats.warnings : []
      if (warnings.length > 0) {
        add(t('cad3d.panel.statistics-note'), warnings[0], { role: 'mesh-statistics-warning' })
      }
    }
    if (typeof summary.meshId === 'string') add(t('cad3d.panel.kernel-mesh'), summary.meshId)
    if (typeof summary.meshError === 'string') add(t('cad3d.panel.kernel-error'), summary.meshError)
  } else if (summary.kind === 'polysurface') {
    // 多重曲面（P259）：面积/面数/边数/网格都随文档保存，不等内核。
    add(t('cad3d.panel.area'), Number.isFinite(summary.area) ? formatArea(summary.area) : '—')
    add(t('cad3d.panel.faces-edges'), t('cad3d.panel.p0-faces-p1-edges', { p0: summary.faceCount ?? 0, p1: summary.edgeCount ?? 0 }))
    add(t('cad3d.panel.display-mesh'), t('cad3d.panel.p0-vertices-p1-triangles', { p0: summary.vertexCount ?? 0, p1: summary.triangleCount ?? 0 }))
    add(t('cad3d.panel.closed-solid'), summary.solid === true ? t('cad3d.panel.yes') : t('cad3d.panel.no-open-shell-compound'))
    add(t('cad3d.panel.brep-valid'), summary.valid === true ? t('cad3d.panel.yes') : t('cad3d.panel.no'))
    if (Array.isArray(summary.bounds?.min) && Array.isArray(summary.bounds?.max)) {
      add(
        t('cad3d.panel.bounding-box'),
        `(${formatVec3(summary.bounds.min)}) ~ (${formatVec3(summary.bounds.max)}) m`,
      )
    }
  } else if (summary.kind === 'brep') {
    // 中性 B-Rep（M1-B2）：计数来自拓扑表；显示网格/三角化是 M2，M1 只给
    // bbox 线框占位，不拿估计值冒充面积/体积。
    add(
      t('cad3d.panel.faces-edges-vertices'),
      t('cad3d.panel.p0-faces-p1-edges-p2-vertices', { p0: summary.faceCount ?? 0, p1: summary.edgeCount ?? 0, p2: summary.vertexCount ?? 0 }),
      { role: 'brep-topology' },
    )
    add(
      t('cad3d.panel.trim-loop-shells'),
      t('cad3d.panel.p0-trims-p1-loops-p2-shells', { p0: summary.trimCount ?? 0, p1: summary.loopCount ?? 0, p2: summary.shellCount ?? 0 }),
      { role: 'brep-trims' },
    )
    add(t('cad3d.panel.surfaces-curves'), t('cad3d.panel.p0-surfaces-p1-curves', { p0: summary.surfaceCount ?? 0, p1: summary.curveCount ?? 0 }))
    add(
      t('cad3d.panel.topology-complete'),
      summary.topologyComplete === true ? t('cad3d.panel.yes-edges-vertices-shells-present') : t('cad3d.panel.no-legacy-faces-only'),
      { role: 'brep-topology-complete' },
    )
    add(t('cad3d.panel.closed-solid'), summary.solid === true ? t('cad3d.panel.yes') : t('cad3d.panel.no-open-shell-compound'))
    if (Array.isArray(summary.bounds?.min) && Array.isArray(summary.bounds?.max)) {
      add(
        t('cad3d.panel.bounding-box'),
        `(${formatVec3(summary.bounds.min)}) ~ (${formatVec3(summary.bounds.max)}) m`,
        { role: 'brep-bounds' },
      )
    }
    // M2-B：显示状态区分「已有网格 / 排队 / 三角化中 / 失败保留 bbox」，
    // 失败给出可读原因；三角形数来自网格本身，不是估算。
    const tessellationStatus = summary.brepTessellationStatus ?? 'idle'
    const tierLabel =
      summary.brepTessellationTier === 'coarse'
        ? t('cad3d.panel.coarse')
        : summary.brepTessellationTier === 'fine'
          ? t('cad3d.panel.fine')
          : null
    const displayText =
      summary.brepDisplay === 'mesh'
        ? t('cad3d.panel.real-mesh-p0-p1-triangles-p2-vertices', { p0: tierLabel === null ? '' : `（${tierLabel}）`, p1: summary.triangleCount ?? 0, p2: summary.meshVertexCount ?? '—' })
        : tessellationStatus === 'queued'
          ? t('cad3d.panel.bbox-wireframe-placeholder-queued-waiting-for')
          : tessellationStatus === 'running'
            ? t('cad3d.panel.bbox-wireframe-placeholder-tessellating')
            : tessellationStatus === 'error'
              ? t('cad3d.panel.bbox-wireframe-placeholder-tessellation-failed')
              : t('cad3d.panel.bbox-wireframe-placeholder-tessellates')
    add(t('cad3d.panel.display'), displayText, { role: 'brep-display' })
    if (tierLabel !== null) {
      add(t('cad3d.panel.lod-level'), `${tierLabel}（${tierLabel === t('cad3d.panel.fine') ? 'deflection 0.01' : 'deflection 0.1'}）`, {
        role: 'brep-tessellation-tier',
      })
    }
    add(
      t('cad3d.panel.tessellation'),
      {
        idle: t('cad3d.panel.not-scheduled-queued-once-visible-zoomed'),
        queued: t('cad3d.panel.queued'),
        running: t('cad3d.panel.in-progress'),
        done: t('cad3d.panel.done'),
        error: t('cad3d.panel.failed-bbox-kept'),
      }[tessellationStatus] ?? tessellationStatus,
      { role: 'brep-tessellation-status' },
    )
    if (summary.meshLoaded) {
      add(t('cad3d.panel.triangle-count'), String(summary.triangleCount ?? 0), {
        role: 'brep-triangle-count',
        title: t('cad3d.panel.display-mesh-triangle-count-geom-sidecar'),
      })
    }
    if (typeof summary.brepTessellationError === 'string') {
      add(t('cad3d.panel.tessellation-error'), summary.brepTessellationError, {
        role: 'brep-tessellation-error',
        title: t('cad3d.panel.bbox-placeholder-is-kept-on-failure-fix-and'),
      })
    }
  } else if (summary.kind === 'planar-surface') {
    if (Array.isArray(summary.corners)) {
      add(t('cad3d.panel.corner-count'), t('cad3d.panel.p0', { p0: summary.corners.length }))
      add('origin', `(${formatVec3(summary.corners[0])}) m`)
    }
    add(t('cad3d.panel.area'), summary.area === undefined ? '—' : formatArea(summary.area))
    if (Array.isArray(summary.normal)) {
      add(t('cad3d.panel.normal'), `(${formatVec3(summary.normal)})`)
    }
    appendSurfaceAnalysisRows(doc, list, summary, options, add)
  } else if (isGeneratedSurfaceKind(summary.kind)) {
    // 生成曲面（P172）：轮廓点数/面积来自文档引用与内核 info；内核未就绪时
    // 显示「未就绪」而不是 0 或模型估计值。
    add(t('cad3d.panel.outline-point-count'), t('cad3d.panel.p0', { p0: summary.profileCount ?? 0 }))
    add(t('cad3d.panel.area'), surfaceAreaText(summary))
    if (Number.isFinite(summary.faceCount)) add(t('cad3d.panel.kernel-face-count'), String(summary.faceCount))
    if (typeof summary.surfaceId === 'string') add(t('cad3d.panel.kernel-surface'), summary.surfaceId)
    // 包围盒只用内核 B-Rep 的 bounds：生成曲面的引用点包围盒不含扫掠/旋转后的
    // 范围，拿来显示会误导，未就绪时如实写「未就绪」。
    const bounds = summary.kernelBounds
    if (
      bounds !== undefined &&
      Array.isArray(bounds.min) &&
      Array.isArray(bounds.max)
    ) {
      add(t('cad3d.panel.bounding-box'), `(${formatVec3(bounds.min)}) ~ (${formatVec3(bounds.max)}) m`)
    } else {
      add(t('cad3d.panel.bounding-box'), t('cad3d.panel.not-ready'))
    }
    if (typeof summary.surfaceError === 'string') add(t('cad3d.panel.kernel-error'), summary.surfaceError)
    appendSurfaceAnalysisRows(doc, list, summary, options, add)
  }

  root.append(list)
}

/**
 * B-rep 结果区（P181/M4）：只显示**最近一次**结果的 kind/volume/area/
 * faceCount/valid 与显示模式；历史结果留在 `brepState()` 里给脚本/调试查。
 *
 * 不在这里放操作按钮：切换显示/清空是功能区命令，面板只做只读汇报。
 */
/**
 * 用户数据小节（R6，只读）：对象 `userStrings` 键值 + 不透明 `userData`。
 *
 * 不渲染输入框：R5 只保证“导入能读、未知类字节能往返”，文档 API 没有通用的
 * 用户字符串写入口；给可编辑控件会让人以为改动会保存/可撤销。面板明确写
 * “只读 + 原因”，把能力边界摆在用户眼前。
 */
function appendUserDataSection(doc, root, summary) {
  if (summary === null || typeof summary !== 'object') return
  const model = objectUserDataModel(summary)
  if (model.userStrings.length === 0 && model.userData.length === 0) return
  const section = doc.createElement('section')
  section.className = 'bio-geo-userdata'
  section.setAttribute('data-role', 'geo-userdata')
  const title = doc.createElement('p')
  title.className = 'bio-geo-userdata-title'
  setText(title, t('cad3d.panel.user-data-read-only'))
  section.append(title)

  if (model.userStrings.length > 0) {
    const list = doc.createElement('dl')
    list.className = 'bio-geo-userdata-list'
    list.setAttribute('data-role', 'geo-user-strings')
    for (const row of model.userStrings) {
      const dt = doc.createElement('dt')
      setText(dt, row.key)
      const dd = doc.createElement('dd')
      setText(dd, row.value)
      list.append(dt, dd)
    }
    section.append(list)
  }

  if (model.userData.length > 0) {
    const list = doc.createElement('div')
    list.setAttribute('data-role', 'geo-user-data')
    for (const row of model.userData) {
      const entry = doc.createElement('dl')
      entry.className = 'bio-geo-userdata-list bio-geo-userdata-entry'
      const add = (key, value) => {
        const dt = doc.createElement('dt')
        setText(dt, key)
        const dd = doc.createElement('dd')
        setText(dd, value)
        entry.append(dt, dd)
      }
      add(t('cad3d.panel.plugin-id'), row.pluginId)
      if (row.className !== '') add(t('cad3d.panel.class-name'), row.className)
      if (row.classId !== '') add(t('cad3d.panel.class-id'), row.classId)
      add(t('cad3d.panel.size'), userDataSizeText(row))
      if (row.archiveVersion !== null) add(t('cad3d.panel.archive-version'), String(row.archiveVersion))
      list.append(entry)
    }
    section.append(list)
  }

  const hint = doc.createElement('p')
  hint.className = 'bio-geo-userdata-hint'
  setText(
    hint,
    model.userData.length > 0
      ? t('cad3d.panel.opaque-user-data-comes-from-the-3dm-plugin-s')
      : t('cad3d.panel.user-strings-come-from-3dm-currently-read-only'),
  )
  section.append(hint)
  root.append(section)
}

function appendBrepResults(doc, root, brepState) {
  if (brepState === null || brepState === undefined) return
  const results = Array.isArray(brepState.results) ? brepState.results : []
  if (results.length === 0) return
  const latest = results.at(-1)
  const section = doc.createElement('div')
  section.className = 'bio-geo-group'
  section.setAttribute('data-role', 'brep-results')
  section.setAttribute('data-brep-count', String(results.length))

  const heading = doc.createElement('div')
  heading.className = 'bio-geo-group-title'
  const title = doc.createElement('span')
  setText(title, t('cad3d.panel.b-rep-results'))
  const count = doc.createElement('span')
  count.className = 'bio-geo-group-count'
  setText(count, String(results.length))
  heading.append(title, count)
  section.append(heading)

  const list = doc.createElement('dl')
  list.className = 'bio-geo-props-list'
  const add = (key, value, attribute) => {
    const dt = doc.createElement('dt')
    setText(dt, key)
    const dd = doc.createElement('dd')
    setText(dd, value)
    if (attribute !== undefined) dd.setAttribute(attribute, value)
    list.append(dt, dd)
  }
  add(t('cad3d.panel.latest-result'), latest.brepId)
  add(t('cad3d.panel.type'), BREP_KIND_LABELS[latest.kind] ?? latest.kind, 'data-brep-kind')
  add(
    t('cad3d.panel.volume'),
    Number.isFinite(latest.volume)
      ? formatVolume(latest.volume)
      : t('cad3d.panel.face-edge-results-have-no-volume'),
    'data-brep-volume',
  )
  add(
    t('cad3d.panel.area'),
    Number.isFinite(latest.area) ? formatArea(latest.area) : '—',
    'data-brep-area',
  )
  add(
    t('cad3d.panel.faces'),
    Number.isInteger(latest.faceCount) ? t('cad3d.panel.p0-faces', { p0: latest.faceCount }) : '—',
    'data-brep-face-count',
  )
  add(t('cad3d.panel.valid'), latest.valid === true ? t('cad3d.panel.yes') : t('cad3d.panel.no'), 'data-brep-valid')
  if (Number.isFinite(latest.edgeCount) && latest.edgeCount > 0) {
    add(t('cad3d.panel.intersection'), t('cad3d.panel.p0-3', { p0: latest.edgeCount }))
  }
  if (typeof latest.meshError === 'string' && latest.meshError !== '') {
    add(t('cad3d.panel.mesh-error'), latest.meshError)
  }
  section.append(list)

  const mode = doc.createElement('p')
  mode.className = 'bio-geo-props-hint'
  setText(
    mode,
    t('cad3d.panel.display-p0', { p0: BREP_DISPLAY_LABELS[brepState.displayMode] ?? brepState.displayMode }) +
      t('cad3d.panel.the-toggle-display-source-result-command-cycles'),
  )
  section.append(mode)
  root.append(section)
}

function appendPropsHint(doc, root) {
  const title = doc.createElement('p')
  title.className = 'bio-geo-props-title'
  setText(title, t('cad3d.panel.selected-object'))
  root.append(title)
  const hint = doc.createElement('p')
  hint.className = 'bio-geo-props-hint'
  setText(hint, t('cad3d.panel.click-an-object-in-the-viewport-or-a-row-in-the'))
  root.append(hint)
}

/**
 * 控制点区（阶段 A，只读）：模式 + 组数/点数 + 是否可增删及原因 + 组列表。
 *
 * 开关与增删入口都在功能区命令组；面板只把“当前会发生什么”讲清楚，
 * 不让用户在一个 disabled 的按钮上猜原因。
 */
/**
 * 曲面只读分析行（S5/P258）：四行入口 + 结果，点击跑同一只读分析。
 *
 * 只对**曲面对象**显示；未分析时是"点击计算"，已分析时显示内核数字。
 * 结果来自 `surfaceSession.getInfo(id).analysis`（经 `describeObject` 的
 * `extras.surface.analysis`），面板不自己 fetch、不重算。
 */
function appendSurfaceAnalysisRows(doc, list, summary, options, add) {
  if (options.surfaceSession === null || options.surfaceSession === undefined) return
  const rows = surfaceAnalysisPanelRows(summary.surfaceAnalysis ?? null)
  for (const row of rows) {
    add(row.label, row.value, {
      role: row.role,
      title: row.title,
      ...(typeof options.onSurfaceAnalyze === 'function'
        ? { onClick: () => options.onSurfaceAnalyze(summary.id, row.kind) }
        : {}),
    })
  }
}

/**
 * 原生控制网区（S5/P258）：只读展示能力/曲面/未修剪面/极点数。
 *
 * 控制网不是文档对象（是原生 sidecar 的临时曲面），所以不挂在某个对象的
 * 属性里，而是作为独立小区；入口是功能区「控制网」命令。
 */
function appendControlNetProps(doc, root, state) {
  if (state === null || state === undefined) return
  const status = state.status ?? null
  const available = status !== null && status.available === true
  const section = doc.createElement('section')
  section.className = 'bio-geo-group'
  section.setAttribute('data-role', 'geo-control-net')
  section.setAttribute('data-cn-available', available ? 'true' : 'false')
  section.setAttribute('data-cn-poles', String(state.net?.poles?.length ?? 0))

  const heading = doc.createElement('div')
  heading.className = 'bio-geo-group-title'
  const title = doc.createElement('span')
  setText(title, t('cad3d.panel.native-control-net'))
  const badge = doc.createElement('span')
  badge.className = 'bio-geo-group-count'
  setText(badge, available ? t('cad3d.panel.available') : t('cad3d.panel.unavailable'))
  heading.append(title, badge)
  section.append(heading)

  const list = doc.createElement('dl')
  list.className = 'bio-geo-props-list'
  const add = (key, value, extra = {}) => {
    const dt = doc.createElement('dt')
    setText(dt, key)
    const dd = doc.createElement('dd')
    setText(dd, value)
    if (typeof extra.role === 'string') dd.setAttribute('data-role', extra.role)
    if (typeof extra.title === 'string') dd.title = extra.title
    if (typeof extra.onClick === 'function') {
      dd.classList.add('bio-geo-clickable')
      dd.addEventListener('click', extra.onClick)
    }
    list.append(dt, dd)
    return dd
  }
  add(t('cad3d.panel.capability'), available ? t('cad3d.panel.native-sidecar-available') : t('cad3d.panel.unavailable'), {
    role: 'control-net-availability',
  })
  const reason = controlNetReason(status)
  if (reason !== null) add(t('cad3d.panel.unavailable-reason'), reason, { role: 'control-net-reason' })
  add(t('cad3d.panel.surface'), state.net === null || state.net === undefined ? t('cad3d.panel.not-created') : controlNetSummary(state.net), {
    role: 'control-net-surface',
  })
  add(
    t('cad3d.panel.untrimmed-face'),
    state.face === null || state.face === undefined ? '—' : untrimmedFaceSummary(state.face),
    { role: 'control-net-face' },
  )
  if (state.net !== null && state.net !== undefined) {
    const rows = state.net.poles?.length ?? 0
    const columns = rows === 0 ? 0 : state.net.poles[0]?.length ?? 0
    add(t('cad3d.panel.poles'), t('cad3d.panel.p0-p1-drag-release-submits-setpole', { p0: rows, p1: columns }), { role: 'control-net-poles' })
  }
  if (typeof state.error === 'string' && state.error !== '') {
    add(t('cad3d.panel.error'), state.error, { role: 'control-net-error' })
  }
  section.append(list)

  const hint = doc.createElement('p')
  hint.className = 'bio-geo-props-hint'
  setText(
    hint,
    t('cad3d.panel.temporary-b-spline-surface-in-the-native'),
  )
  section.append(hint)
  root.append(section)
}

function appendControlPointProps(doc, root, info) {
  if (info === null || info === undefined || info.enabled !== true) return
  const section = doc.createElement('section')
  section.className = 'bio-geo-group'
  section.setAttribute('data-role', 'geo-controlpoints')
  section.setAttribute('data-cp-groups', String(info.groupCount))
  section.setAttribute('data-cp-points', String(info.pointCount))
  section.setAttribute('data-cp-editable', info.editable ? 'true' : 'false')

  const heading = doc.createElement('div')
  heading.className = 'bio-geo-group-title'
  const title = doc.createElement('span')
  setText(title, t('cad3d.panel.control-points'))
  const count = doc.createElement('span')
  count.className = 'bio-geo-group-count'
  setText(count, info.objectCount === 0 ? '—' : t('cad3d.panel.p0-groups-p1-points', { p0: info.groupCount, p1: info.pointCount }))
  heading.append(title, count)
  section.append(heading)

  const list = doc.createElement('dl')
  list.className = 'bio-geo-props-list'
  const add = (key, value) => {
    const dt = doc.createElement('dt')
    setText(dt, key)
    const dd = doc.createElement('dd')
    setText(dd, value)
    list.append(dt, dd)
  }
  add(t('cad3d.panel.status'), info.enabled ? t('cad3d.panel.on') : t('cad3d.panel.off'))
  add(t('cad3d.panel.object'), info.objectCount === 0 ? t('cad3d.panel.no-object-with-displayable-control-points') : t('cad3d.panel.p0', { p0: info.objectCount }))
  add(t('cad3d.panel.groups'), String(info.groupCount))
  add(t('cad3d.panel.points'), String(info.pointCount))
  add(t('cad3d.panel.editable'), info.editable ? t('cad3d.panel.yes') : t('cad3d.panel.no'))
  if (info.selected !== null && info.selected !== undefined) {
    add(t('cad3d.panel.selected-control-points'), `${info.selected.ordinal} / ${info.selected.total}`)
    const position = Array.isArray(info.selected.position)
      ? `(${info.selected.position.map((value) => formatNumber(value, 3)).join(', ')}) m`
      : '—'
    add(t('cad3d.panel.control-point-coordinates'), position)
  }
  if (info.editable !== true && info.reason !== '') add(t('cad3d.panel.reason-not-editable'), info.reason)
  if (info.groupRows.length > 0) {
    add(
      t('cad3d.panel.group'),
      info.groupRows
        .map(
          (row) =>
            t('cad3d.panel.p0-p1-points-p2', { p0: row.label, p1: row.pointCount, p2: row.readOnly ? t('cad3d.panel.read-only') : '' }) +
            `${row.note === '' ? '' : `；${row.note}`}）`,
        )
        .join('；'),
    )
  }
  section.append(list)

  if (info.detail !== '') {
    const hint = doc.createElement('p')
    hint.className = 'bio-geo-props-hint'
    setText(hint, info.detail)
    section.append(hint)
  }
  if (info.modeHint !== '') {
    const hint = doc.createElement('p')
    hint.className = 'bio-geo-props-hint'
    setText(hint, info.modeHint)
    section.append(hint)
  }
  root.append(section)
}

/**
 * 造右栏属性面板（P227 起只保留属性）。
 *
 * 对象列表/图层列表已迁到左栏项目浏览器；本面板只画选中对象的属性、状态
 * 摘要与 B-rep 结果。`data-role="geo-objects"` 与 `.bio-geo-panel` 保留，
 * 既有验收脚本仍按这两个选择器等待面板挂载。
 *
 * @param {object} session `createGeoSession` 返回值
 * @param {{
 *   surfaceSession?: {getInfo?: Function, subscribe?: Function},
 *   meshSession?: {getInfo?: Function, subscribe?: Function},
 *   brepSession?: {state?: Function, subscribe?: Function},
 *   brepTessellation?: {info?: Function, subscribe?: Function, statusText?: Function},
 *   filters?: {get?: Function, subscribe?: Function},
 *   subSelection?: {get?: Function, subscribe?: Function},
 *   visibility?: {text?: Function, subscribe?: Function},
 *   controlPoints?: {get?: Function, subscribe?: Function},
 *   measurements?: {get?: Function, subscribe?: Function},
 *   actions?: {
 *     editAnnotation?: (id:string) => object,
 *   },
 * }} [options]
 */
export function createGeoObjectsPanel(session, options = {}) {
  /** 曲面内核状态（P172）：面积/包围盒/未就绪由它提供，面板自己不 fetch。 */
  const surfaceSession =
    options.surfaceSession !== null && typeof options.surfaceSession === 'object'
      ? options.surfaceSession
      : null
  /** 网格内核状态（P176/M5b）：measure/area/manifold 由它提供，面板自己不 fetch。 */
  const meshSession =
    options.meshSession !== null && typeof options.meshSession === 'object'
      ? options.meshSession
      : null
  /** B-rep 结果（P181/M4）：最近结果的 kind/volume/area/faceCount/valid。 */
  const brepSession =
    options.brepSession !== null && typeof options.brepSession === 'object'
      ? options.brepSession
      : null
  /**
   * 中性 Brep 显示三角化调度（M2-B）：属性区显示“排队/三角化中/三角数/失败原因”。
   * 面板不 fetch、不写文档；网格是否已到达只读调度器的逐 id 状态。
   */
  const brepTessellation =
    options.brepTessellation !== null && typeof options.brepTessellation === 'object'
      ? options.brepTessellation
      : null
  /** 选择过滤器（P200）：面板只读展示，修改入口是命令/对话框。 */
  const filters =
    options.filters !== null && typeof options.filters === 'object' ? options.filters : null
  /** 子对象选择（P200）：面板展示「子对象：ms-1 面 12」并随状态刷新。 */
  const subSelection =
    options.subSelection !== null && typeof options.subSelection === 'object'
      ? options.subSelection
      : null
  /** 隐藏/隔离状态（P200）：隔离是命令层临时状态，文案由它提供。 */
  const visibility =
    options.visibility !== null && typeof options.visibility === 'object'
      ? options.visibility
      : null
  /** 控制点模式（阶段 A）：只读展示组数/点数/能否增删；开关入口是功能区命令。 */
  const controlPoints =
    options.controlPoints !== null && typeof options.controlPoints === 'object'
      ? options.controlPoints
      : null
  /** 只读测量状态（P217）：最近一次距离/角度/面积，不在面板里重新算。 */
  const measurements =
    options.measurements !== null && typeof options.measurements === 'object'
      ? options.measurements
      : null
  /** 原生控制网会话（S5/P258）：能力/曲面/未修剪面摘要，面板只读。 */
  const controlNetSession =
    options.controlNetSession !== null && typeof options.controlNetSession === 'object'
      ? options.controlNetSession
      : null

  const actions = options.actions !== null && typeof options.actions === 'object' ? options.actions : {}
  const notify = typeof options.notify === 'function' ? options.notify : () => {}

  /** 对话框型动作的统一入口：缺能力给可读原因，抛错原文进 toast。 */
  function runAction(name, ...args) {
    const action = actions[name]
    if (typeof action !== 'function') {
      notify(t('cad3d.panel.the-current-host-has-no-dialog-capability'), 'error')
      return
    }
    try {
      const result = action(...args)
      if (result !== null && typeof result === 'object' && result.ok === false) {
        notify(
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : t('cad3d.panel.layer-operation-failed'),
          'error',
        )
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  return {
    id: GEO_OBJECTS_PANEL_ID,
    get title() {
      return t('cad3d.panel.properties')
    },
    slot: 'right',
    order: 24,
    icon: '◇',
    mount(container) {
      const doc = container.ownerDocument ?? globalThis.document
      const root = doc.createElement('div')
      root.className = 'bio-geo-panel'
      root.setAttribute('data-role', 'geo-objects')
      container.append(root)

      const head = doc.createElement('div')
      head.className = 'bio-geo-panel-head'
      const title = doc.createElement('span')
      title.className = 'bio-geo-panel-title'
      setText(title, t('cad3d.panel.properties'))
      const count = doc.createElement('span')
      count.className = 'bio-geo-panel-count'
      // 选中摘要：数量 + 类型（与状态栏同一份 selectionSummary 统计）。
      const selection = doc.createElement('span')
      selection.className = 'bio-geo-panel-selection'
      selection.setAttribute('data-role', 'geo-selection')
      head.append(title, selection, count)
      root.append(head)

      // 过滤器 / 隐藏隔离 / 子对象状态（P200）：常驻一行小字，与状态栏同口径。
      const stateRow = doc.createElement('div')
      stateRow.className = 'bio-geo-panel-state'
      const filterChip = doc.createElement('span')
      filterChip.className = 'bio-geo-panel-state-chip'
      filterChip.setAttribute('data-role', 'geo-filter')
      filterChip.title = t('cad3d.panel.selection-filter-type-layer-change-it-with-the')
      const visibilityChip = doc.createElement('span')
      visibilityChip.className = 'bio-geo-panel-state-chip'
      visibilityChip.setAttribute('data-role', 'geo-visibility')
      visibilityChip.title = t('cad3d.panel.object-level-hide-isolate-state-use-the-hide')
      const subObjectChip = doc.createElement('span')
      subObjectChip.className = 'bio-geo-panel-state-chip'
      subObjectChip.setAttribute('data-role', 'geo-subobject')
      subObjectChip.title =
        t('cad3d.panel.sub-object-mode-vertex-edge-face-click-the-mesh')
      // 控制点模式（阶段 A）常驻一行：开关是功能区命令，这里只读摘要。
      const controlPointChip = doc.createElement('span')
      controlPointChip.className = 'bio-geo-panel-state-chip'
      controlPointChip.setAttribute('data-role', 'geo-controlpoints-state')
      controlPointChip.title =
        t('cad3d.panel.control-point-mode-use-the-show-control-points')
      stateRow.append(filterChip, visibilityChip, subObjectChip, controlPointChip)
      root.append(stateRow)

      /** P200 三块状态与对象列表/选择摘要同一帧刷新，避免“状态栏已变、面板还是旧值”。 */
      function renderSelectionState(state) {
        const document = state?.document ?? null
        const currentFilters = filters?.get?.() ?? null
        if (currentFilters === null) {
          setText(filterChip, t('cad3d.panel.filter-all'))
        } else {
          setText(filterChip, formatFilterState(document, currentFilters))
          filterChip.classList.toggle('is-active', isFilterDefault(currentFilters) !== true)
        }
        const visibilityText =
          typeof visibility?.text === 'function' ? visibility.text(document) : t('cad3d.panel.visible-all')
        setText(visibilityChip, visibilityText)
        visibilityChip.classList.toggle('is-active', visibilityText.startsWith(t('cad3d.panel.isolated')))
        const subState =
          subSelection?.snapshot?.() ?? subSelection?.get?.() ?? { mode: false, selection: null }
        setText(subObjectChip, formatSubSelectionState(subState))
        subObjectChip.classList.toggle(
          'is-active',
          subState?.mode === true &&
            (subState?.selections?.length > 0 || subState?.selection !== null),
        )
        // 控制点（阶段 A）：模式 + 对象/组/点计数 + 能否增删（原因进 title/属性区）。
        const enabled = controlPoints?.get?.()?.enabled === true
        const info = controlPointPanelInfoFromState(state, enabled)
        lastControlPointInfo = info
        setText(controlPointChip, info.text)
        controlPointChip.title = info.detail === '' ? t('cad3d.panel.control-point-mode') : info.detail
        controlPointChip.classList.toggle('is-active', enabled)
      }
      /** 最近一帧的控制点摘要；属性区与状态 chip 共用同一份纯函数结果。 */
      let lastControlPointInfo = null

      const props = doc.createElement('div')
      props.className = 'bio-geo-props'
      root.append(props)

      /** 注释属性区的「编辑标注…」按钮：按 kind 打开同一个参数对话框（预填）。 */
      function appendAnnotationAction(summary) {
        if (isAnnotationKind(summary.kind) !== true) return
        if (typeof actions.editAnnotation !== 'function') return
        const button = doc.createElement('button')
        button.type = 'button'
        button.className = 'bio-geo-btn bio-geo-annotation-edit'
        button.setAttribute('data-action', 'edit-annotation')
        button.setAttribute('data-geo-id', summary.id)
        setText(button, t('cad3d.panel.edit-annotation'))
        button.title = t('cad3d.panel.edit-annotation-parameters-such-as-precision')
        button.addEventListener('click', () => {
          runAction('editAnnotation', summary.id)
        })
        props.append(button)
      }

      /** 类型化曲线属性区的编辑入口：参数编辑 + 反转方向（R4）。 */
      function appendTypedCurveAction(summary) {
        const editable = ['line', 'arc', 'ellipse', 'polyline'].includes(summary.kind)
        const reversible = ['line', 'arc', 'ellipse', 'polyline', 'polycurve', 'nurbs-curve'].includes(
          summary.kind,
        )
        if (!editable && !reversible) return
        const row = doc.createElement('div')
        row.className = 'bio-geo-dialogs-row'
        if (editable && typeof actions.editCurve === 'function') {
          const button = doc.createElement('button')
          button.type = 'button'
          button.className = 'bio-geo-btn bio-geo-typed-curve-edit'
          button.setAttribute('data-action', 'edit-curve')
          button.setAttribute('data-geo-id', summary.id)
          setText(button, t('cad3d.panel.edit-parameters'))
          button.title = t('cad3d.panel.edit-endpoints-center-radius-angles-major-minor')
          button.addEventListener('click', () => runAction('editCurve', summary.id))
          row.append(button)
        }
        if (reversible && typeof actions.reverseCurve === 'function') {
          const button = doc.createElement('button')
          button.type = 'button'
          button.className = 'bio-geo-btn bio-geo-typed-curve-reverse'
          button.setAttribute('data-action', 'reverse-curve')
          button.setAttribute('data-geo-id', summary.id)
          setText(button, t('cad3d.panel.reverse-direction'))
          button.title = t('cad3d.panel.reverse-curve-parameter-direction-while-keeping')
          button.addEventListener('click', () => runAction('reverseCurve', summary.id))
          row.append(button)
        }
        if (row.childElementCount > 0) props.append(row)
      }

      /** 只读测量区（P217）：最近一次距离/角度/面积；点选命令后自动刷新。 */
      function appendMeasurementSection() {
        const current = measurements?.get?.() ?? null
        const section = doc.createElement('div')
        // 独立类名：面板里已经有一个 `.bio-geo-props` 属性区，测量区再用同名
        // 会让验收脚本的 `locator('.bio-geo-props')` 命中两个元素（strict mode）。
        section.className = 'bio-geo-measurement'
        section.setAttribute('data-role', 'geo-measurement')
        const heading = doc.createElement('p')
        heading.className = 'bio-geo-props-title'
        setText(heading, t('cad3d.panel.read-only-measurement'))
        section.append(heading)
        const list = doc.createElement('dl')
        list.className = 'bio-geo-props-list'
        const add = (key, value) => {
          const dt = doc.createElement('dt')
          setText(dt, key)
          const dd = doc.createElement('dd')
          setText(dd, value)
          list.append(dt, dd)
        }
        add(
          t('cad3d.panel.result'),
          current === null
            ? t('cad3d.panel.use-the-distance-angle-area-commands')
            : current.text,
        )
        if (current !== null) {
          add(t('cad3d.panel.type'), GEO_MEASUREMENT_LABELS[current.kind] ?? current.kind)
          add(t('cad3d.panel.points'), t('cad3d.panel.p0', { p0: current.points.length }))
          add(t('cad3d.panel.notes'), t('cad3d.panel.read-only-shows-value-unit-does-not-write-to'))
        }
        section.append(list)
        props.append(section)
      }

      /**
       * 多重曲面子对象属性（P261）：面 = 面积/三角数/相邻边/颜色；边 = 长度/
       * 点数/相邻面。数据全部来自文档拓扑，不需要内核。
       *
       * 面颜色输入框是「逐面样式」的落地入口：改颜色走 `setPolyFaceColor`
       * action（服务端 faceColors patch，一条 undo）；清除按钮传 null。
       */
      function appendPolySubObjectProps(doc, root, state) {
        const subState =
          subSelection?.snapshot?.() ?? subSelection?.get?.() ?? { selections: [] }
        const selections = Array.isArray(subState?.selections)
          ? subState.selections.filter(
              (selection) =>
                selection?.kind === 'poly-face' || selection?.kind === 'poly-edge',
            )
          : []
        if (selections.length === 0) return
        const groups = new Map()
        for (const selection of selections) {
          if (typeof selection.objectId !== 'string') continue
          const record = groups.get(selection.objectId) ?? { faces: [], edges: [] }
          if (selection.kind === 'poly-face') record.faces.push(selection.faceIndex)
          else record.edges.push(selection.edgeIndex)
          groups.set(selection.objectId, record)
        }
        if (groups.size === 0) return
        const section = doc.createElement('div')
        section.className = 'bio-geo-group'
        section.setAttribute('data-role', 'poly-subobject-props')
        const heading = doc.createElement('div')
        heading.className = 'bio-geo-group-title'
        const title = doc.createElement('span')
        setText(title, t('cad3d.panel.sub-object-properties'))
        heading.append(title)
        section.append(heading)
        const list = doc.createElement('dl')
        list.className = 'bio-geo-props-list'
        const add = (key, value, attribute) => {
          const dt = doc.createElement('dt')
          setText(dt, key)
          const dd = doc.createElement('dd')
          setText(dd, value)
          if (attribute !== undefined) dd.setAttribute('data-role', attribute)
          list.append(dt, dd)
        }
        for (const [objectId, record] of groups) {
          const object = findObject(state.document, objectId)
          if (object === undefined || object.kind !== 'polysurface') continue
          add(t('cad3d.panel.polysurface'), t('cad3d.panel.p0-faces-p1-edges-p2', { p0: objectId, p1: object.topology?.faces?.length ?? 0, p2: object.topology?.edges?.length ?? 0 }))
          if (record.faces.length > 0) {
            const faces = record.faces
              .map((index) => polySurfaceSubObjectProperties(object, 'face', index))
              .filter((entry) => entry !== null)
            add(t('cad3d.panel.face-number'), faces.map((entry) => entry.index).join(', '), 'poly-face-indices')
            const areas = faces
              .map((entry) => entry.area)
              .filter((area) => Number.isFinite(area))
            add(
              t('cad3d.panel.area'),
              areas.length === 0
                ? '—'
                : formatArea(areas.reduce((sum, area) => sum + area, 0)),
              'poly-face-area',
            )
            const triangles = faces
              .map((entry) => entry.triangleCount)
              .filter((count) => Number.isInteger(count))
            add(
              t('cad3d.panel.display-triangles'),
              triangles.length === 0 ? '—' : t('cad3d.panel.p0', { p0: triangles.reduce((sum, n) => sum + n, 0) }),
            )
            add(
              t('cad3d.panel.adjacent-edges'),
              faces
                .map((entry) => t('cad3d.panel.face-p0-p1', { p0: entry.index, p1: entry.adjacentEdges }))
                .join('；'),
            )
            const colors = faces.map((entry) => entry.color)
            const color = colors.find((value) => typeof value === 'string') ?? null
            add(t('cad3d.panel.face-color'), color ?? t('cad3d.panel.object-layer-color'), 'poly-face-color-text')
            // 颜色输入：只在单选一张面时给确定值；多面时用第一张的当前色预填，
            // 用户选一个颜色会覆盖所有已选面（Rhino 的逐面颜色同口径）。
            const colorRow = doc.createElement('div')
            colorRow.className = 'bio-geo-face-color-row'
            const input = doc.createElement('input')
            input.type = 'color'
            input.value = color ?? themeHexColor(doc, '--bio-surface')
            input.setAttribute('data-role', 'poly-face-color')
            input.title = t('cad3d.panel.set-the-color-of-selected-faces-per-face-style')
            input.addEventListener('change', () => {
              runAction('setPolyFaceColor', String(input.value).toUpperCase())
            })
            const clear = doc.createElement('button')
            clear.type = 'button'
            clear.className = 'bio-geo-btn'
            clear.setAttribute('data-action', 'poly-face-color-clear')
            setText(clear, t('cad3d.panel.clear-face-color'))
            clear.title = t('cad3d.panel.remove-the-selected-faces-color-override-and')
            clear.addEventListener('click', () => runAction('setPolyFaceColor', null))
            colorRow.append(input, clear)
            list.append(colorRow)
          }
          if (record.edges.length > 0) {
            const edges = record.edges
              .map((index) => polySurfaceSubObjectProperties(object, 'edge', index))
              .filter((entry) => entry !== null)
            add(t('cad3d.panel.edge-number'), edges.map((entry) => entry.index).join(', '), 'poly-edge-indices')
            const lengths = edges
              .map((entry) => entry.length)
              .filter((length) => Number.isFinite(length))
            add(
              t('cad3d.panel.length-polyline'),
              lengths.length === 0
                ? '—'
                : formatLength(lengths.reduce((sum, length) => sum + length, 0)),
              'poly-edge-length',
            )
            add(
              t('cad3d.panel.adjacent-faces'),
              edges
                .map((entry) =>
                  entry.faceIndices.length === 0
                    ? t('cad3d.panel.edge-p0', { p0: entry.index })
                    : t('cad3d.panel.edge-p0-face-p1', { p0: entry.index, p1: entry.faceIndices.join('/') }),
                )
                .join('；'),
              'poly-edge-faces',
            )
          }
        }
        section.append(list)
        root.append(section)
      }

      function render() {
        const state = session.getState()
        count.textContent = state.loaded ? t('cad3d.panel.p0-objects', { p0: state.objectCount }) : t('cad3d.panel.not-loaded')
        // P200：过滤器 / 隐藏隔离 / 子对象三块常驻状态与列表同一帧刷新。
        renderSelectionState(state)
        const selectedSummary = selectionSummary(state.document, state.selectedIds)
        selection.textContent =
          selectedSummary.count === 0
            ? t('cad3d.panel.no-selection')
            : t('cad3d.panel.p0-selected-p1', { p0: selectedSummary.count, p1: selectedSummary.text })
        selection.classList.toggle('is-active', selectedSummary.count > 0)
        selection.title =
          selectedSummary.count === 0
            ? t('cad3d.panel.click-to-select-ctrl-toggles-shift-adds-drag')
            : t('cad3d.panel.p0-selected-p1-2', { p0: selectedSummary.count, p1: selectedSummary.text })

        props.textContent = ''
        // B-rep 结果与几何文档相互独立（实体在 /api/solid 里），未加载文档也照常显示。
        const brepState =
          typeof brepSession?.state === 'function' ? brepSession.state() : null

        if (!state.loaded) {
          appendPropsHint(doc, props)
          const empty = doc.createElement('p')
          empty.className = 'bio-geo-panel-empty'
          setText(
            empty,
            state.status === 'loading'
              ? t('cad3d.panel.loading-geometry-document')
              : state.lastError !== null
                ? state.lastError
                : t('cad3d.panel.geometry-document-not-loaded-yet'),
          )
          props.append(empty)
          appendMeasurementSection()
          appendBrepResults(doc, props, brepState)
          return
        }

        const selectedId = state.selectedId
        const surfaceInfo =
          selectedId === null || typeof surfaceSession?.getInfo !== 'function'
            ? undefined
            : surfaceSession.getInfo(selectedId)
        const meshInfo =
          selectedId === null || typeof meshSession?.getInfo !== 'function'
            ? undefined
            : meshSession.getInfo(selectedId)
        const brepInfo =
          selectedId === null || typeof brepTessellation?.info !== 'function'
            ? undefined
            : brepTessellation.info(selectedId)
        const summary =
          selectedId === null
            ? null
            : describeObject(state.document, selectedId, {
                surface: surfaceInfo,
                mesh: meshInfo,
                brep: brepInfo,
              })
        if (summary === null) {
          appendPropsHint(doc, props)
        } else {
          appendProps(doc, props, summary, {
            surfaceSession,
            onMeshEdgeHighlight: (objectId, kind) =>
              runAction('meshEdgeHighlight', objectId, kind),
            // P253：面板即分析入口——点一行就跑同一只读分析（不写文档）。
            onMeshAnalyze: (objectId, kind) => runAction('meshAnalyze', objectId, kind),
            // P258/S5：曲面分析四行——点一行就跑同一只读分析（不写文档）。
            onSurfaceAnalyze: (objectId, kind) => runAction('surfaceAnalyze', objectId, kind),
          })
          appendUserDataSection(doc, props, summary)
          appendAnnotationAction(summary)
          appendTypedCurveAction(summary)
        }
        appendMeasurementSection()
        // 控制点区（阶段 A）：与选中属性并列，显示组数/点数/可增删原因。
        appendControlPointProps(doc, props, lastControlPointInfo)
        // 原生控制网区（S5/P258）：能力/曲面/未修剪面/极点（只读摘要）。
        appendControlNetProps(
          doc,
          props,
          typeof controlNetSession?.getState === 'function' ? controlNetSession.getState() : null,
        )
        // P261：多重曲面面/边子对象属性（含逐面颜色入口）。
        appendPolySubObjectProps(doc, props, state)
        appendBrepResults(doc, props, brepState)
      }

      const unsubscribe = session.subscribe(render)
      // 语言切换时整块属性区/状态条按新词条重画（标题 getter 也随 t() 现算）。
      const unsubscribeLocale = subscribeLocale(() => render())
      // 内核网格/面积异步就绪时属性区要自动从「未就绪」变成面积数字。
      const unsubscribeSurface =
        typeof surfaceSession?.subscribe === 'function'
          ? surfaceSession.subscribe(render)
          : () => {}
      // 网格测量/内核错误异步变化时，属性区自动从「—」变成数字。
      const unsubscribeMesh =
        typeof meshSession?.subscribe === 'function' ? meshSession.subscribe(render) : () => {}
      // B-rep 结果/显示模式变化时属性区跟着更新。
      const unsubscribeBrep =
        typeof brepSession?.subscribe === 'function' ? brepSession.subscribe(render) : () => {}
      // M2-B：显示三角化的排队/到达/失败也刷新属性区（不经过几何会话）。
      const unsubscribeBrepTessellation =
        typeof brepTessellation?.subscribe === 'function'
          ? brepTessellation.subscribe(render)
          : () => {}
      // P200：过滤器/子对象变化不经过几何会话，单独订阅；隐藏隔离文案由
      // index 在文档变化时一并刷新（renderSelectionState 每次 render 都重算）。
      const unsubscribeFilters =
        typeof filters?.subscribe === 'function' ? filters.subscribe(render) : () => {}
      const unsubscribeSubSelection =
        typeof subSelection?.subscribe === 'function'
          ? subSelection.subscribe(render)
          : () => {}
      const unsubscribeVisibility =
        typeof visibility?.subscribe === 'function' ? visibility.subscribe(render) : () => {}
      // 控制点开关不经过几何会话，单独订阅（文档/选择变化走 session.subscribe）。
      const unsubscribeControlPoints =
        typeof controlPoints?.subscribe === 'function'
          ? controlPoints.subscribe(render)
          : () => {}
      // 只读测量（P217）：命令完成后刷新“最近一次测量”区。
      const unsubscribeMeasurements =
        typeof measurements?.subscribe === 'function' ? measurements.subscribe(render) : () => {}
      // 原生控制网（S5/P258）：能力查询/建面/改极点/关闭时刷新摘要。
      const unsubscribeControlNet =
        typeof controlNetSession?.subscribe === 'function'
          ? controlNetSession.subscribe(render)
          : () => {}
      render()

      return () => {
        unsubscribe()
        unsubscribeLocale()
        unsubscribeSurface()
        unsubscribeMesh()
        unsubscribeBrep()
        unsubscribeBrepTessellation()
        unsubscribeFilters()
        unsubscribeSubSelection()
        unsubscribeVisibility()
        unsubscribeControlPoints()
        unsubscribeMeasurements()
        unsubscribeControlNet()
        root.remove()
      }
    },
  }
}
