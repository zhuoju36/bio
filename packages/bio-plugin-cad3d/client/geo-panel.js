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
  if (summary.surfaceStatus === 'loading') return '未就绪（加载中…）'
  return '未就绪'
}

function appendProps(doc, root, summary, options = {}) {
  const title = doc.createElement('p')
  title.className = 'bio-geo-props-title'
  setText(title, '选中对象')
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
  add('类型', summary.kindLabel)
  add('名称', summary.name === '' ? '—' : summary.name)
  add('图层', summary.layerName === '' ? '—' : summary.layerName)
  // 用户编组（P212）：空串是“无组”，显式显示「—」而不是藏起整行。
  add('组', typeof summary.group === 'string' && summary.group !== '' ? summary.group : '—')
  add('可见', summary.visible ? '是' : '否')
  add('锁定', summary.locked ? '是' : '否')

  if (summary.kind === 'block-definition') {
    // 定义只在浏览器/属性面板里出现，不占模型空间：给“它是库”而不是一排「—」。
    add('块名', summary.blockName === '' ? '—' : summary.blockName)
    add('定义 ID', summary.id)
    add('局部对象', `${summary.definitionObjectCount ?? 0} 个`)
    add('实例数', `${summary.instanceCount ?? 0} 个`)
    add('嵌套', summary.nested === true ? '是（内含块实例）' : '否')
    add('嵌套深度', `${summary.nestingDepth ?? 0} 层（向下；0 = 平块）`)
    if (Array.isArray(summary.objectKinds) && summary.objectKinds.length > 0) {
      add('对象类型', summary.objectKinds.map((kind) => GEO_KIND_LABELS[kind] ?? kind).join('、'))
    }
    add('显示', '定义不直接显示：插入实例后才在模型空间出现')
  } else if (summary.kind === 'block-instance') {
    add('块名', summary.blockName === '' ? '—' : summary.blockName)
    add('定义 ID', summary.definitionId === '' ? '—' : summary.definitionId)
    add('插入点', Array.isArray(summary.insert) ? `(${formatVec3(summary.insert)}) m` : '—')
    add(
      '旋转',
      `${formatAngleDegrees(summary.rotation ?? 0)}（${formatNumber(summary.rotation ?? 0, 4)} rad，绕世界 Z 轴）`,
    )
    add('缩放', Array.isArray(summary.scale) ? summary.scale.map((value) => formatNumber(value, 4)).join(' × ') : '—')
    add('定义内对象数', `${summary.definitionObjectCount ?? 0} 个`)
    add('显示图元', `${summary.primitiveCount ?? 0} 个（已展开定义几何）`)
    add('嵌套', summary.nested === true ? '是（定义内含块实例）' : '否')
    add('嵌套深度', `${summary.nestingDepth ?? 1} 层（含本实例；1 = 平块）`)
    if (summary.userStringCount > 0) {
      add('块属性（用户字符串）', `${summary.userStringCount} 条（只读，见下方用户数据）`)
    }
    if (Array.isArray(summary.blockWarnings) && summary.blockWarnings.length > 0) {
      add('展开告警', summary.blockWarnings.join('；'))
    }
    add('编辑', '变换走块实例变换；内部几何只读，需炸开后编辑')
  } else if (summary.kind === 'point') {
    add('坐标', summary.position === undefined ? '—' : `(${formatVec3(summary.position)}) m`)
  } else if (isAnnotationKind(summary.kind)) {
    // 注释（P217）：类型/测量值/精度/文本/字高全部只读；编辑入口是下面的
    // 「编辑标注…」按钮（走 session.update，一条 undo）。
    add('参考点', `${summary.pointCount ?? 0} 个`)
    if (Number.isFinite(summary.measurement)) {
      add('测量值', formatLength(summary.measurement))
    } else if (summary.kind === 'level') {
      add('标高值', summary.annotationText ?? '—')
    }
    add('显示文字', summary.annotationText === undefined ? '—' : summary.annotationText)
    add('精度', String(summary.precision ?? 3))
    if (Number.isFinite(summary.height)) add('字高', formatLength(summary.height))
    if (Number.isFinite(summary.rotation)) add('旋转角', formatAngleDegrees(summary.rotation))
    if (Array.isArray(summary.offset)) {
      add('尺寸线偏移', `(${formatVec3(summary.offset)}) m`)
    }
    if (typeof summary.textOverride === 'string' && summary.textOverride !== '') {
      add('覆盖文字', summary.textOverride)
    }
    if (Array.isArray(summary.pointRefs)) {
      add('引线顶点', summary.pointRefs.join(' → '))
    } else if (typeof summary.startRef === 'string') {
      add('测量点', `${summary.startRef} → ${summary.endRef}`)
    } else if (typeof summary.positionRef === 'string') {
      add('锚点', summary.positionRef)
    }
    // 让“为什么变换/控制点按钮不适用”在属性区也有答案，而不是只靠禁用提示。
    add('变换', '不适用：移动被引用点后注释自动跟随')
    add('控制点', '不适用：注释由引用点与参数生成')
  } else if (summary.kind === 'line') {
    add('起点', Array.isArray(summary.start) ? `(${formatVec3(summary.start)}) m` : '—')
    add('终点', Array.isArray(summary.end) ? `(${formatVec3(summary.end)}) m` : '—')
    add('长度', Number.isFinite(summary.length) ? formatLength(summary.length) : '—')
    add(
      '角度',
      Number.isFinite(summary.angle)
        ? `${formatAngleDegrees(summary.angle)}（XY 平面内，逆时针为正）`
        : '—',
    )
  } else if (summary.kind === 'arc') {
    add('圆心', Array.isArray(summary.center) ? `(${formatVec3(summary.center)}) m` : '—')
    add('半径', Number.isFinite(summary.radius) ? formatLength(summary.radius) : '—')
    add(
      '起始角',
      Number.isFinite(summary.startAngle) ? formatAngleDegrees(summary.startAngle) : '—',
    )
    add('终止角', Number.isFinite(summary.endAngle) ? formatAngleDegrees(summary.endAngle) : '—')
    add('圆心角', Number.isFinite(summary.sweep) ? formatAngleDegrees(summary.sweep) : '—')
    add('法向', Array.isArray(summary.normal) ? `(${formatVec3(summary.normal)})` : '—')
    add('整圆', summary.fullCircle === true ? '是（扫角 2π）' : '否')
    add('弧长', Number.isFinite(summary.length) ? formatLength(summary.length) : '—')
  } else if (summary.kind === 'ellipse') {
    add('中心', Array.isArray(summary.center) ? `(${formatVec3(summary.center)}) m` : '—')
    add('长半轴', Number.isFinite(summary.majorRadius) ? formatLength(summary.majorRadius) : '—')
    add('短半轴', Number.isFinite(summary.minorRadius) ? formatLength(summary.minorRadius) : '—')
    add('长轴 xAxis', Array.isArray(summary.xAxis) ? `(${formatVec3(summary.xAxis)})` : '—')
    add(
      '起始角',
      Number.isFinite(summary.startAngle) ? formatAngleDegrees(summary.startAngle) : '—',
    )
    add('终止角', Number.isFinite(summary.endAngle) ? formatAngleDegrees(summary.endAngle) : '—')
    add('整周', summary.fullEllipse === true ? '是（扫角 2π）' : '否')
    add(
      '周长（数值积分）',
      Number.isFinite(summary.circumference) ? formatLength(summary.circumference) : '—',
    )
    add('弧长', Number.isFinite(summary.length) ? formatLength(summary.length) : '—')
  } else if (summary.kind === 'polyline') {
    add('顶点数', `${summary.vertexCount ?? 0} 个`)
    add('闭合', summary.closed === true ? '是' : '否')
    add('长度', Number.isFinite(summary.length) ? formatLength(summary.length) : '—')
    if (Array.isArray(summary.vertices) && summary.vertices.length > 0) {
      const preview = summary.vertices
        .slice(0, 4)
        .map((point) => `(${formatVec3(point)})`)
        .join(' → ')
      add(
        '顶点',
        summary.vertices.length > 4 ? `${preview} → …（共 ${summary.vertices.length} 点）` : preview,
      )
    }
  } else if (summary.kind === 'polycurve') {
    add('段数', `${summary.segmentCount ?? 0} 段`)
    const histogram = summary.segmentTypes ?? {}
    const histogramText = Object.entries(histogram)
      .filter(([, count]) => count > 0)
      .map(([kind, count]) => `${GEO_KIND_LABELS[kind] ?? kind} ${count}`)
      .join(' · ')
    add('类型直方图', histogramText === '' ? '—' : histogramText)
    add('continuity', summary.continuity === 'g1' ? 'G1（切向连续）' : 'G0（位置连续）')
    add('闭合', summary.closed === true ? '是' : '否')
    add('总长', Number.isFinite(summary.length) ? formatLength(summary.length) : '—')
    if (Array.isArray(summary.segmentKinds)) {
      add('分段', summary.segmentKinds.map((kind) => GEO_KIND_LABELS[kind] ?? kind).join(' → '))
    }
    if (Array.isArray(summary.segmentDomains)) {
      add(
        '段参数域',
        summary.segmentDomains
          .map((entry) => `[${formatNumber(entry[0], 3)}, ${formatNumber(entry[1], 3)}]`)
          .join(' '),
      )
    }
  } else if (summary.kind === 'nurbs-curve') {
    // 初等提示：面板先回答“这条 NURBS 其实是线/圆/弧/…”，再列 NURBS 字段。
    const primitiveKind = summary.primitiveKind
    const primitiveLabels = {
      line: '直线',
      polyline: '多段线',
      circle: '圆',
      arc: '弧',
      ellipse: '椭圆',
      spline: '样条',
    }
    if (primitiveKind !== undefined) {
      add('曲线类型', primitiveLabels[primitiveKind] ?? primitiveKind)
    }
    if (primitiveKind === 'line') {
      if (Array.isArray(summary.start) && Array.isArray(summary.end)) {
        add('起点', `(${formatVec3(summary.start)}) m`)
        add('终点', `(${formatVec3(summary.end)}) m`)
      }
    } else if (primitiveKind === 'polyline') {
      add('顶点', `${summary.vertexCount ?? 0} 个`)
      add('闭合', summary.closed === true ? '是' : '否')
    } else if (primitiveKind === 'circle') {
      if (Array.isArray(summary.center)) add('中心', `(${formatVec3(summary.center)}) m`)
      if (summary.radius !== undefined) add('半径', formatLength(summary.radius))
    } else if (primitiveKind === 'arc') {
      if (Array.isArray(summary.start)) add('起点', `(${formatVec3(summary.start)}) m`)
      if (Array.isArray(summary.through)) add('经过点', `(${formatVec3(summary.through)}) m`)
      if (Array.isArray(summary.end)) add('终点', `(${formatVec3(summary.end)}) m`)
      if (summary.radius !== undefined) add('半径', formatLength(summary.radius))
      if (summary.sweep !== undefined) add('圆心角', formatAngleDegrees(summary.sweep))
    } else if (primitiveKind === 'ellipse') {
      if (Array.isArray(summary.center)) add('中心', `(${formatVec3(summary.center)}) m`)
      if (summary.majorRadius !== undefined) add('长半轴', formatLength(summary.majorRadius))
      if (summary.minorRadius !== undefined) add('短半轴', formatLength(summary.minorRadius))
      if (summary.rotation !== undefined) add('旋转角', formatAngleDegrees(summary.rotation))
    } else if (primitiveKind === 'spline') {
      add('拟合点', `${summary.fitPointCount ?? 0} 个`)
      add('闭合', summary.closed === true ? '是' : '否')
    }
    add('次数', summary.degree === undefined ? '—' : String(summary.degree))
    add('极点', `${summary.poleCount ?? 0} 个`)
    const knots = Array.isArray(summary.knots) ? summary.knots : []
    const multiplicities = Array.isArray(summary.multiplicities) ? summary.multiplicities : []
    add('节点', `${knots.length} 个（内部 ${Math.max(0, knots.length - 2)} 个）`)
    add('knots', knots.length === 0 ? '—' : `[${knots.map((knot) => formatNumber(knot, 4)).join(', ')}]`)
    add(
      '重数',
      multiplicities.length === 0 ? '—' : `[${multiplicities.join(', ')}]`,
    )
    add('有理', summary.rational === true ? '是' : '否（权重默认 1）')
    add('周期', summary.periodic === true ? '是（显示暂不支持周期采样）' : '否')
    add(
      '控制点组',
      `${summary.controlPointGroups?.[0]?.pointCount ?? summary.poleCount ?? 0} 个极点（1 组，不可增删）`,
    )
    add(
      '权重',
      Array.isArray(summary.weights)
        ? summary.weights.map((weight) => formatNumber(weight, 4)).join(' / ')
        : '—（非有理）',
    )
    // 采样近似值：精确长度以内核 createGeoNurbsCurve 的 B-Rep 为准。
    add('长度（近似）', summary.length === undefined ? '—' : formatLength(summary.length))
  } else if (summary.kind === 'trimmed-curve') {
    add('源曲线', summary.source === undefined || summary.source === '' ? '—' : summary.source)
    add('起始参数', summary.start === undefined ? '—' : formatNumber(summary.start, 4))
    add('结束参数', summary.end === undefined ? '—' : formatNumber(summary.end, 4))
    // 采样近似值：精确端点/长度以内核 trimGeoCurve 的 B-Rep 结果为准。
    add('长度（近似）', summary.length === undefined ? '—' : formatLength(summary.length))
  } else if (summary.kind === 'offset-curve') {
    add('源曲线', summary.source === undefined || summary.source === '' ? '—' : summary.source)
    add('偏移距离', summary.distance === undefined ? '—' : formatLength(summary.distance))
    // 采样近似值：精确长度以内核 offsetGeoCurve 的 B-Rep 结果为准。
    add('长度（近似）', summary.length === undefined ? '—' : formatLength(summary.length))
  } else if (summary.kind === 'mesh') {
    // 顶点/边/三角/边界边/非流形边是文档几何的离散统计（P240）；体积/面积
    // 优先内核 measure（同口径），未测量时用客户端离散值兜底，避免一片「—」。
    add('顶点', `${summary.vertexCount ?? 0} 个`)
    add('边', `${summary.edgeCount ?? 0} 条`)
    add('三角', `${summary.triangleCount ?? 0} 个`)
    if (summary.poly !== undefined) {
      add(
        '多边形面',
        `${summary.poly.faceCount ?? 0} 个（四边 ${summary.poly.quadCount ?? 0} / N边 ${summary.poly.nGonCount ?? 0} / 三角 ${summary.poly.triangleFaceCount ?? 0}）`,
        {
          role: 'mesh-poly-faces',
          title: 'ADR-0069 原生多边形面表统计（3..=N 边一等公民）',
        },
      )
      add('多边形边', `${summary.poly.polyEdgeCount ?? 0} 条`, {
        role: 'mesh-poly-edges',
        title: '真实多边形轮廓边数（不包含内部三角剖分对角线）',
      })
      if (summary.poly.hasCornerNormals === true) {
        add('折痕法向', '有（面角法向保留）', {
          role: 'mesh-poly-corner-normals',
          title: '折痕存储于 poly.cornerNormalsBase64，不撕裂拓扑顶点索引',
        })
      }
    }
    const boundaryCount = Number.isFinite(summary.boundaryEdgeCount)
      ? summary.boundaryEdgeCount
      : 0
    add('边界边', `${boundaryCount} 条`, {
      role: 'mesh-boundary-edges',
      count: boundaryCount,
      title:
        boundaryCount > 0
          ? '单击在视口高亮全部边界边（只高亮，不改几何）'
          : '没有边界边（每条边都恰好被 2 个三角形使用）',
      ...(boundaryCount > 0 && typeof options.onMeshEdgeHighlight === 'function'
        ? { onClick: () => options.onMeshEdgeHighlight(summary.id, 'boundary') }
        : {}),
    })
    const boundaryLoopCount = Number.isFinite(summary.boundaryLoopCount)
      ? summary.boundaryLoopCount
      : 0
    add('边界环', `${boundaryLoopCount} 个`, {
      role: 'mesh-boundary-loops',
      count: boundaryLoopCount,
      title:
        boundaryLoopCount > 0
          ? '边界边首尾相连形成的封闭环数（补洞可一次闭合一个环）'
          : '没有边界环（网格闭合或边界不是封闭环）',
    })
    const watertight = summary.watertight === true
    add('水密', watertight ? '是' : '否', {
      role: 'mesh-watertight',
      count: watertight ? 1 : 0,
      title: watertight
        ? '每条边恰好被 2 个三角形使用且朝向一致（闭合实体）'
        : '有边界边/非流形边或朝向不一致；布尔与边界修剪通常给出水密结果，' +
          '平面切割/修剪默认不封口',
    })
    const nonManifoldCount = Number.isFinite(summary.nonManifoldEdgeCount)
      ? summary.nonManifoldEdgeCount
      : 0
    add('非流形边', `${nonManifoldCount} 条`, {
      role: 'mesh-non-manifold-edges',
      count: nonManifoldCount,
      title:
        nonManifoldCount > 0
          ? '单击在视口高亮全部非流形边（被 3 个及以上三角形使用）'
          : '没有非流形边',
      ...(nonManifoldCount > 0 && typeof options.onMeshEdgeHighlight === 'function'
        ? { onClick: () => options.onMeshEdgeHighlight(summary.id, 'nonManifold') }
        : {}),
    })
    add('平均边长', summary.averageEdgeLength === undefined ? '—' : formatLength(summary.averageEdgeLength), {
      title: '去重无向边长的平均值（M2/P248）：减面/重建后据此判断网格实际变粗还是变细；重网格对话框的默认目标边长同口径',
    })
    add('体积', summary.volume === undefined ? '—' : formatVolume(summary.volume))
    const bounds = summary.kernelBounds ?? summary.meshBounds
    if (
      bounds !== undefined &&
      Array.isArray(bounds.min) &&
      Array.isArray(bounds.max)
    ) {
      add('包围盒', `(${formatVec3(bounds.min)}) ~ (${formatVec3(bounds.max)}) m`)
    } else {
      add('包围盒', '—')
    }
    const area = Number.isFinite(summary.kernelArea)
      ? summary.kernelArea
      : Number.isFinite(summary.meshArea)
        ? summary.meshArea
        : undefined
    add('面积', area === undefined ? '—' : formatArea(area))
    // 流形优先用内核判定；内核未测量时用客户端边界边/非流形边推导（不冒充内核）。
    const manifold =
      typeof summary.manifold === 'boolean'
        ? summary.manifold
          ? '是'
          : '否'
        : Number.isFinite(summary.boundaryEdgeCount) &&
            Number.isFinite(summary.nonManifoldEdgeCount)
          ? boundaryCount === 0 && nonManifoldCount === 0
            ? '是（客户端）'
            : '否（客户端）'
          : '—'
    add('流形', manifold)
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
      '曲率',
      analysisCurvature === null
        ? '点击计算（高斯，离散近似）'
        : `${analysisCurvature.curvature === 'mean' ? '平均' : '高斯'}：` +
          `${formatNumber(analysisCurvature.min, 4)} … ${formatNumber(analysisCurvature.max, 4)} ` +
          `${analysisCurvature.curvature === 'mean' ? '1/m' : '1/m²'}` +
          `（均值 ${formatNumber(analysisCurvature.mean, 4)}）`,
      {
        role: 'mesh-curvature',
        title: '高斯用角亏、平均用余切 Laplace（离散近似）；点击重新计算并在视口着色（只读）',
        ...runAnalysis('curvature'),
      },
    )
    add(
      '拔模角',
      analysisDraft === null
        ? '点击计算（+Z 拉拔，只读）'
        : `${formatNumber(analysisDraft.min, 2)}° … ${formatNumber(analysisDraft.max, 2)}°；` +
          `倒扣 ${analysisDraft.undercutFaces ?? 0} 面、竖直 ${analysisDraft.verticalFaces ?? 0} 面`,
      {
        role: 'mesh-draft',
        title: '按拉拔方向的面法向夹角（负值=倒扣）；点击重新计算并在视口着色（只读）',
        ...runAnalysis('draft'),
      },
    )
    add(
      '边分析',
      analysisEdges === null
        ? '点击显示边界边/非流形边'
        : `边界边 ${analysisEdges.boundaryEdges ?? 0}、非流形边 ${analysisEdges.nonManifoldEdges ?? 0}`,
      {
        role: 'mesh-edge-analysis',
        title: '在视口同时高亮边界边（黄）与非流形边（红），只读',
        ...runAnalysis('edges'),
      },
    )
    add(
      '网格统计',
      analysisStats === null
        ? '点击统计体积/面积/质心/惯性矩'
        : `体积 ${formatVolume(analysisStats.absVolume)}、面积 ${formatArea(analysisStats.area)}`,
      {
        role: 'mesh-statistics',
        title: '内核离散统计（体积/面积/质心/惯性矩，密度 1）；只读，不写文档',
        ...runAnalysis('statistics'),
      },
    )
    if (analysisStats !== null) {
      const centroid = analysisStats.massProperties?.centroid ?? analysisStats.areaCentroid
      if (Array.isArray(centroid)) {
        add('质心', `(${formatVec3(centroid)}) m`, { role: 'mesh-centroid' })
      }
      const inertia = analysisStats.massProperties?.inertia
      if (inertia !== null && inertia !== undefined) {
        add(
          '惯性矩（密度 1）',
          `Ixx ${formatNumber(inertia.xx, 4)}、Iyy ${formatNumber(inertia.yy, 4)}、` +
            `Izz ${formatNumber(inertia.zz, 4)} kg·m²`,
          {
            role: 'mesh-inertia',
            title: '绕质心的惯性矩（四面体分解，密度 1 kg/m³）；只对闭合水密网格代表实体',
          },
        )
      }
      const warnings = Array.isArray(analysisStats.warnings) ? analysisStats.warnings : []
      if (warnings.length > 0) {
        add('统计提示', warnings[0], { role: 'mesh-statistics-warning' })
      }
    }
    if (typeof summary.meshId === 'string') add('内核网格', summary.meshId)
    if (typeof summary.meshError === 'string') add('内核错误', summary.meshError)
  } else if (summary.kind === 'polysurface') {
    // 多重曲面（P259）：面积/面数/边数/网格都随文档保存，不等内核。
    add('面积', Number.isFinite(summary.area) ? formatArea(summary.area) : '—')
    add('面数 / 边数', `${summary.faceCount ?? 0} 面 / ${summary.edgeCount ?? 0} 边`)
    add('显示网格', `${summary.vertexCount ?? 0} 顶点 / ${summary.triangleCount ?? 0} 三角`)
    add('封闭实体', summary.solid === true ? '是' : '否（开放壳/复合体）')
    add('BRep 有效', summary.valid === true ? '是' : '否')
    if (Array.isArray(summary.bounds?.min) && Array.isArray(summary.bounds?.max)) {
      add(
        '包围盒',
        `(${formatVec3(summary.bounds.min)}) ~ (${formatVec3(summary.bounds.max)}) m`,
      )
    }
  } else if (summary.kind === 'brep') {
    // 中性 B-Rep（M1-B2）：计数来自拓扑表；显示网格/三角化是 M2，M1 只给
    // bbox 线框占位，不拿估计值冒充面积/体积。
    add(
      '面 / 边 / 顶点',
      `${summary.faceCount ?? 0} 面 / ${summary.edgeCount ?? 0} 边 / ${summary.vertexCount ?? 0} 顶点`,
      { role: 'brep-topology' },
    )
    add(
      'trim / loop / 壳',
      `${summary.trimCount ?? 0} trim / ${summary.loopCount ?? 0} loop / ${summary.shellCount ?? 0} 壳`,
      { role: 'brep-trims' },
    )
    add('曲面 / 曲线', `${summary.surfaceCount ?? 0} 曲面 / ${summary.curveCount ?? 0} 曲线`)
    add(
      '拓扑完整',
      summary.topologyComplete === true ? '是（edges/vertices/shells 齐全）' : '否（旧 faces-only）',
      { role: 'brep-topology-complete' },
    )
    add('封闭实体', summary.solid === true ? '是' : '否（开放壳/复合体）')
    if (Array.isArray(summary.bounds?.min) && Array.isArray(summary.bounds?.max)) {
      add(
        '包围盒',
        `(${formatVec3(summary.bounds.min)}) ~ (${formatVec3(summary.bounds.max)}) m`,
        { role: 'brep-bounds' },
      )
    }
    // M2-B：显示状态区分「已有网格 / 排队 / 三角化中 / 失败保留 bbox」，
    // 失败给出可读原因；三角形数来自网格本身，不是估算。
    const tessellationStatus = summary.brepTessellationStatus ?? 'idle'
    const tierLabel =
      summary.brepTessellationTier === 'coarse'
        ? '粗档'
        : summary.brepTessellationTier === 'fine'
          ? '细档'
          : null
    const displayText =
      summary.brepDisplay === 'mesh'
        ? `真实网格${tierLabel === null ? '' : `（${tierLabel}）`}（${summary.triangleCount ?? 0} 三角 / ${summary.meshVertexCount ?? '—'} 顶点）`
        : tessellationStatus === 'queued'
          ? 'bbox 线框占位（已排队，等待三角化）'
          : tessellationStatus === 'running'
            ? 'bbox 线框占位（三角化中…）'
            : tessellationStatus === 'error'
              ? 'bbox 线框占位（三角化失败，见下方原因）'
              : 'bbox 线框占位（可见后自动三角化）'
    add('显示', displayText, { role: 'brep-display' })
    if (tierLabel !== null) {
      add('LOD 档位', `${tierLabel}（${tierLabel === '细档' ? 'deflection 0.01' : 'deflection 0.1'}）`, {
        role: 'brep-tessellation-tier',
      })
    }
    add(
      '三角化',
      {
        idle: '未调度（等待可见/缩放后入队）',
        queued: '排队中',
        running: '进行中',
        done: '完成',
        error: '失败（保留 bbox）',
      }[tessellationStatus] ?? tessellationStatus,
      { role: 'brep-tessellation-status' },
    )
    if (summary.meshLoaded) {
      add('三角形数', String(summary.triangleCount ?? 0), {
        role: 'brep-triangle-count',
        title: '显示网格的三角形数（geom-sidecar 三角化结果；不写文档）',
      })
    }
    if (typeof summary.brepTessellationError === 'string') {
      add('三角化错误', summary.brepTessellationError, {
        role: 'brep-tessellation-error',
        title: '失败时保留 bbox 占位；可修复后重试/等待下次调度',
      })
    }
  } else if (summary.kind === 'planar-surface') {
    if (Array.isArray(summary.corners)) {
      add('角点', `${summary.corners.length} 个`)
      add('origin', `(${formatVec3(summary.corners[0])}) m`)
    }
    add('面积', summary.area === undefined ? '—' : formatArea(summary.area))
    if (Array.isArray(summary.normal)) {
      add('法向', `(${formatVec3(summary.normal)})`)
    }
    appendSurfaceAnalysisRows(doc, list, summary, options, add)
  } else if (isGeneratedSurfaceKind(summary.kind)) {
    // 生成曲面（P172）：轮廓点数/面积来自文档引用与内核 info；内核未就绪时
    // 显示「未就绪」而不是 0 或模型估计值。
    add('轮廓点数', `${summary.profileCount ?? 0} 个`)
    add('面积', surfaceAreaText(summary))
    if (Number.isFinite(summary.faceCount)) add('内核面数', String(summary.faceCount))
    if (typeof summary.surfaceId === 'string') add('内核曲面', summary.surfaceId)
    // 包围盒只用内核 B-Rep 的 bounds：生成曲面的引用点包围盒不含扫掠/旋转后的
    // 范围，拿来显示会误导，未就绪时如实写「未就绪」。
    const bounds = summary.kernelBounds
    if (
      bounds !== undefined &&
      Array.isArray(bounds.min) &&
      Array.isArray(bounds.max)
    ) {
      add('包围盒', `(${formatVec3(bounds.min)}) ~ (${formatVec3(bounds.max)}) m`)
    } else {
      add('包围盒', '未就绪')
    }
    if (typeof summary.surfaceError === 'string') add('内核错误', summary.surfaceError)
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
  setText(title, '用户数据（只读）')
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
      add('插件 ID', row.pluginId)
      if (row.className !== '') add('类名', row.className)
      if (row.classId !== '') add('类 ID', row.classId)
      add('大小', userDataSizeText(row))
      if (row.archiveVersion !== null) add('归档版本', String(row.archiveVersion))
      list.append(entry)
    }
    section.append(list)
  }

  const hint = doc.createElement('p')
  hint.className = 'bio-geo-userdata-hint'
  setText(
    hint,
    model.userData.length > 0
      ? '不透明用户数据来自 3dm 插件私有格式：只展示类/字节大小，不解释、不可编辑。'
      : '用户字符串来自 3dm；当前为只读展示（R5 未提供通用写入口）。',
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
  setText(title, 'B-rep 结果')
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
  add('最近结果', latest.brepId)
  add('类型', BREP_KIND_LABELS[latest.kind] ?? latest.kind, 'data-brep-kind')
  add(
    '体积',
    Number.isFinite(latest.volume)
      ? formatVolume(latest.volume)
      : '—（面/边结果无体积）',
    'data-brep-volume',
  )
  add(
    '面积',
    Number.isFinite(latest.area) ? formatArea(latest.area) : '—',
    'data-brep-area',
  )
  add(
    '面数',
    Number.isInteger(latest.faceCount) ? `${latest.faceCount} 面` : '—',
    'data-brep-face-count',
  )
  add('有效', latest.valid === true ? '是' : '否', 'data-brep-valid')
  if (Number.isFinite(latest.edgeCount) && latest.edgeCount > 0) {
    add('交线', `${latest.edgeCount} 条`)
  }
  if (typeof latest.meshError === 'string' && latest.meshError !== '') {
    add('网格错误', latest.meshError)
  }
  section.append(list)

  const mode = doc.createElement('p')
  mode.className = 'bio-geo-props-hint'
  setText(
    mode,
    `显示：${BREP_DISPLAY_LABELS[brepState.displayMode] ?? brepState.displayMode}；` +
      '命令「切换显示源/结果」循环切换。',
  )
  section.append(mode)
  root.append(section)
}

function appendPropsHint(doc, root) {
  const title = doc.createElement('p')
  title.className = 'bio-geo-props-title'
  setText(title, '选中对象')
  root.append(title)
  const hint = doc.createElement('p')
  hint.className = 'bio-geo-props-hint'
  setText(hint, '点击视口对象或左栏对象行查看属性。')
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
  setText(title, '原生控制网')
  const badge = doc.createElement('span')
  badge.className = 'bio-geo-group-count'
  setText(badge, available ? '可用' : '不可用')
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
  add('能力', available ? '原生 sidecar 可用' : '不可用', {
    role: 'control-net-availability',
  })
  const reason = controlNetReason(status)
  if (reason !== null) add('不可用原因', reason, { role: 'control-net-reason' })
  add('曲面', state.net === null || state.net === undefined ? '未创建' : controlNetSummary(state.net), {
    role: 'control-net-surface',
  })
  add(
    '未修剪面',
    state.face === null || state.face === undefined ? '—' : untrimmedFaceSummary(state.face),
    { role: 'control-net-face' },
  )
  if (state.net !== null && state.net !== undefined) {
    const rows = state.net.poles?.length ?? 0
    const columns = rows === 0 ? 0 : state.net.poles[0]?.length ?? 0
    add('极点', `${rows}×${columns}（可拖，松手提交 SetPole）`, { role: 'control-net-poles' })
  }
  if (typeof state.error === 'string' && state.error !== '') {
    add('错误', state.error, { role: 'control-net-error' })
  }
  section.append(list)

  const hint = doc.createElement('p')
  hint.className = 'bio-geo-props-hint'
  setText(
    hint,
    '原生 sidecar 的临时 B 样条曲面：不写文档、不占 undo；关命令会释放 sidecar 曲面与进程。',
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
  setText(title, '控制点')
  const count = doc.createElement('span')
  count.className = 'bio-geo-group-count'
  setText(count, info.objectCount === 0 ? '—' : `${info.groupCount} 组 / ${info.pointCount} 点`)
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
  add('状态', info.enabled ? '开' : '关')
  add('对象', info.objectCount === 0 ? '未选中可显示控制点的对象' : `${info.objectCount} 个`)
  add('组数', String(info.groupCount))
  add('点数', String(info.pointCount))
  add('可增删', info.editable ? '是' : '否')
  if (info.selected !== null && info.selected !== undefined) {
    add('选中控制点', `${info.selected.ordinal} / ${info.selected.total}`)
    const position = Array.isArray(info.selected.position)
      ? `(${info.selected.position.map((value) => formatNumber(value, 3)).join(', ')}) m`
      : '—'
    add('控制点坐标', position)
  }
  if (info.editable !== true && info.reason !== '') add('不可增删原因', info.reason)
  if (info.groupRows.length > 0) {
    add(
      '组',
      info.groupRows
        .map(
          (row) =>
            `${row.label}（${row.pointCount} 点${row.readOnly ? '，只读' : ''}` +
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
      notify('当前宿主没有对话框能力。', 'error')
      return
    }
    try {
      const result = action(...args)
      if (result !== null && typeof result === 'object' && result.ok === false) {
        notify(
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : '图层操作失败。',
          'error',
        )
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  return {
    id: GEO_OBJECTS_PANEL_ID,
    title: '属性',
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
      setText(title, '属性')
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
      filterChip.title = '选择过滤器（类型 + 图层）；命令「选择过滤器…」修改，保存立即生效'
      const visibilityChip = doc.createElement('span')
      visibilityChip.className = 'bio-geo-panel-state-chip'
      visibilityChip.setAttribute('data-role', 'geo-visibility')
      visibilityChip.title = '对象级隐藏/隔离状态；命令「隐藏 / 隔离 / 显示全部 / 显示选中」'
      const subObjectChip = doc.createElement('span')
      subObjectChip.className = 'bio-geo-panel-state-chip'
      subObjectChip.setAttribute('data-role', 'geo-subobject')
      subObjectChip.title =
        '子对象模式（顶点/边/面）：单击网格高亮子对象，Ctrl/⌘ 切换、Shift 追加，Esc 清空'
      // 控制点模式（阶段 A）常驻一行：开关是功能区命令，这里只读摘要。
      const controlPointChip = doc.createElement('span')
      controlPointChip.className = 'bio-geo-panel-state-chip'
      controlPointChip.setAttribute('data-role', 'geo-controlpoints-state')
      controlPointChip.title =
        '控制点模式：命令「打开控制点 / 关闭控制点 / 插入控制点 / 删除控制点」'
      stateRow.append(filterChip, visibilityChip, subObjectChip, controlPointChip)
      root.append(stateRow)

      /** P200 三块状态与对象列表/选择摘要同一帧刷新，避免“状态栏已变、面板还是旧值”。 */
      function renderSelectionState(state) {
        const document = state?.document ?? null
        const currentFilters = filters?.get?.() ?? null
        if (currentFilters === null) {
          setText(filterChip, '过滤器：全部')
        } else {
          setText(filterChip, formatFilterState(document, currentFilters))
          filterChip.classList.toggle('is-active', isFilterDefault(currentFilters) !== true)
        }
        const visibilityText =
          typeof visibility?.text === 'function' ? visibility.text(document) : '可见：全部'
        setText(visibilityChip, visibilityText)
        visibilityChip.classList.toggle('is-active', visibilityText.startsWith('隔离'))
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
        controlPointChip.title = info.detail === '' ? '控制点模式' : info.detail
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
        setText(button, '编辑标注…')
        button.title = '修改精度/覆盖文字/字高/旋转等标注参数（一条 undo）'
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
          setText(button, '编辑参数…')
          button.title = '按类型编辑端点/圆心半径角度/长短轴/折线顶点（一条 undo）'
          button.addEventListener('click', () => runAction('editCurve', summary.id))
          row.append(button)
        }
        if (reversible && typeof actions.reverseCurve === 'function') {
          const button = doc.createElement('button')
          button.type = 'button'
          button.className = 'bio-geo-btn bio-geo-typed-curve-reverse'
          button.setAttribute('data-action', 'reverse-curve')
          button.setAttribute('data-geo-id', summary.id)
          setText(button, '反转方向')
          button.title = '保持类型反转曲线参数方向（一条 undo）'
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
        setText(heading, '只读测量')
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
          '结果',
          current === null
            ? '—（用「距离 / 角度 / 面积」命令点选）'
            : current.text,
        )
        if (current !== null) {
          add('类型', GEO_MEASUREMENT_LABELS[current.kind] ?? current.kind)
          add('点数', `${current.points.length} 个`)
          add('说明', '只读：显示数值+单位，不写入文档')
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
        setText(title, '子对象属性')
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
          add('多重曲面', `${objectId}（面 ${object.topology?.faces?.length ?? 0} / 边 ${object.topology?.edges?.length ?? 0}）`)
          if (record.faces.length > 0) {
            const faces = record.faces
              .map((index) => polySurfaceSubObjectProperties(object, 'face', index))
              .filter((entry) => entry !== null)
            add('面号', faces.map((entry) => entry.index).join(', '), 'poly-face-indices')
            const areas = faces
              .map((entry) => entry.area)
              .filter((area) => Number.isFinite(area))
            add(
              '面积',
              areas.length === 0
                ? '—'
                : formatArea(areas.reduce((sum, area) => sum + area, 0)),
              'poly-face-area',
            )
            const triangles = faces
              .map((entry) => entry.triangleCount)
              .filter((count) => Number.isInteger(count))
            add(
              '显示三角',
              triangles.length === 0 ? '—' : `${triangles.reduce((sum, n) => sum + n, 0)} 个`,
            )
            add(
              '相邻边',
              faces
                .map((entry) => `面 ${entry.index}：${entry.adjacentEdges} 条`)
                .join('；'),
            )
            const colors = faces.map((entry) => entry.color)
            const color = colors.find((value) => typeof value === 'string') ?? null
            add('面颜色', color ?? '对象 / 图层色', 'poly-face-color-text')
            // 颜色输入：只在单选一张面时给确定值；多面时用第一张的当前色预填，
            // 用户选一个颜色会覆盖所有已选面（Rhino 的逐面颜色同口径）。
            const colorRow = doc.createElement('div')
            colorRow.className = 'bio-geo-face-color-row'
            const input = doc.createElement('input')
            input.type = 'color'
            input.value = color ?? themeHexColor(doc, '--bio-surface')
            input.setAttribute('data-role', 'poly-face-color')
            input.title = '设置选中面的颜色（逐面样式）'
            input.addEventListener('change', () => {
              runAction('setPolyFaceColor', String(input.value).toUpperCase())
            })
            const clear = doc.createElement('button')
            clear.type = 'button'
            clear.className = 'bio-geo-btn'
            clear.setAttribute('data-action', 'poly-face-color-clear')
            setText(clear, '清除面颜色')
            clear.title = '删除选中面的颜色覆盖，恢复对象/图层色（一条 undo）'
            clear.addEventListener('click', () => runAction('setPolyFaceColor', null))
            colorRow.append(input, clear)
            list.append(colorRow)
          }
          if (record.edges.length > 0) {
            const edges = record.edges
              .map((index) => polySurfaceSubObjectProperties(object, 'edge', index))
              .filter((entry) => entry !== null)
            add('边号', edges.map((entry) => entry.index).join(', '), 'poly-edge-indices')
            const lengths = edges
              .map((entry) => entry.length)
              .filter((length) => Number.isFinite(length))
            add(
              '长度（折线）',
              lengths.length === 0
                ? '—'
                : formatLength(lengths.reduce((sum, length) => sum + length, 0)),
              'poly-edge-length',
            )
            add(
              '相邻面',
              edges
                .map((entry) =>
                  entry.faceIndices.length === 0
                    ? `边 ${entry.index}：—`
                    : `边 ${entry.index}：面 ${entry.faceIndices.join('/')}`,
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
        count.textContent = state.loaded ? `${state.objectCount} 个对象` : '未加载'
        // P200：过滤器 / 隐藏隔离 / 子对象三块常驻状态与列表同一帧刷新。
        renderSelectionState(state)
        const selectedSummary = selectionSummary(state.document, state.selectedIds)
        selection.textContent =
          selectedSummary.count === 0
            ? '未选中'
            : `选中 ${selectedSummary.count}（${selectedSummary.text}）`
        selection.classList.toggle('is-active', selectedSummary.count > 0)
        selection.title =
          selectedSummary.count === 0
            ? '单击选择；Ctrl/⌘ 切换、Shift 追加；空白处左→右窗口选择、右→左交叉选择'
            : `已选 ${selectedSummary.count} 个：${selectedSummary.text}`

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
              ? '正在读取几何文档…'
              : state.lastError !== null
                ? state.lastError
                : '尚未加载几何文档。',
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
