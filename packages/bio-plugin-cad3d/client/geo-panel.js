/**
 * 右栏「几何对象」面板：对象列表 + 选中属性。
 *
 * 列表按 **点 / 曲线 / 面** 分组（行是 `[data-geo-object][data-geo-id]`，
 * 验收脚本按这两个属性定位）；点击一行调 `session.select(id)`，视口覆盖层订阅
 * 同一份会话，因此列表与画布的选择天然双向同步。
 *
 * 面板不自己 fetch、不 import three：没有文档时显示等待/错误原文，
 * 有文档时只从 `describeObject` 取属性。颜色/间距全部来自 `--bio-*` token，
 * 样式由 `index.js` 用 `injectStylesOnce` 注入（本文件只导出字符串）。
 */

import {
  GEO_KIND_LABELS,
  GEO_SURFACE_KINDS,
  describeObject,
  formatAngleDegrees,
  formatArea,
  formatLength,
  formatNumber,
  formatVec3,
  formatVolume,
  groupObjects,
  layerNameOf,
  layerRows,
  selectionSummary,
} from './geo-model.js'
import {
  GEO_MEASUREMENT_LABELS,
  isAnnotationKind,
} from './geo-annotation.js'
import { BREP_DISPLAY_LABELS, BREP_KIND_LABELS } from './geo-brep-session.js'
import { controlPointPanelInfoFromState } from './geo-controlpoints.js'
import { formatFilterState, isFilterDefault } from './geo-filter.js'
import { formatSubSelectionState } from './geo-subobject.js'
import { formatVisibilityState } from './geo-visibility.js'

/** 列表中每种对象的行图标（纯文本，不引图标库；颜色仍来自 token）。 */
const ROW_ICONS = Object.freeze({
  point: '●',
  line: '／',
  polyline: '⌇',
  circle: '○',
  arc: '◠',
  ellipse: '⬭',
  spline: '∿',
  'nurbs-curve': '⌒',
  'trimmed-curve': '✂',
  'offset-curve': '⇥',
  'planar-surface': '▭',
  'extrude-surface': '▥',
  'revolve-surface': '◎',
  'loft-surface': '▤',
  'sweep-surface': '⌁',
  'patch-surface': '⬠',
  mesh: '▦',
  // 注释（P217）：尺寸/文字/引线/标高各一个可读文本图标。
  'linear-dimension': '↔',
  text: 'T',
  leader: '↗',
  level: '⏚',
})

/** 生成曲面：显示网格与面积来自内核（P172），平面面仍走文档三角化。 */
function isGeneratedSurfaceKind(kind) {
  return GEO_SURFACE_KINDS.includes(kind) && kind !== 'planar-surface'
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
  flex: none;
  max-height: 46%;
  overflow: auto;
  padding: var(--bio-space-2) var(--bio-space-3) var(--bio-space-3);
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
  border-radius: 2px;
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

function makeRow(doc, document, definition) {
  const row = doc.createElement('button')
  row.type = 'button'
  row.className = 'bio-geo-row'
  row.setAttribute('data-geo-object', '')
  row.setAttribute('data-geo-id', definition.id)
  row.setAttribute('data-geo-kind', definition.kind)
  row.title = `${definition.id} · ${GEO_KIND_LABELS[definition.kind] ?? definition.kind}`

  const icon = doc.createElement('span')
  icon.className = 'bio-geo-row-icon'
  icon.textContent = ROW_ICONS[definition.kind] ?? '／'
  icon.setAttribute('aria-hidden', 'true')

  const label = doc.createElement('span')
  label.className = 'bio-geo-row-label'
  setText(label, definition.id)

  // 曲线族都叫 cv-N，只有图标不够分辨"圆/弧/椭圆/样条"；类型名同时进 DOM
  // 属性（脚本可读）与可见文本（人可读）。
  const kindLabel = GEO_KIND_LABELS[definition.kind] ?? definition.kind
  row.setAttribute('data-geo-kind-label', kindLabel)
  const kind = doc.createElement('span')
  kind.className = 'bio-geo-row-kind'
  setText(kind, kindLabel)

  row.append(icon, label, kind)

  // 图层归属：列表行直接显示层名，用户不用点进属性才知道对象在哪一层。
  const layerName = layerNameOf(document, definition)
  if (layerName !== '') {
    row.setAttribute('data-geo-layer-name', layerName)
    const layer = doc.createElement('span')
    layer.className = 'bio-geo-row-layer'
    setText(layer, layerName)
    row.append(layer)
  }

  const style = definition.style !== null && typeof definition.style === 'object' ? definition.style : {}
  if (typeof style.name === 'string' && style.name.trim() !== '') {
    const name = doc.createElement('span')
    name.className = 'bio-geo-row-name'
    setText(name, style.name.trim())
    row.append(name)
  }
  return row
}

function appendProps(doc, root, summary) {
  const title = doc.createElement('p')
  title.className = 'bio-geo-props-title'
  setText(title, '选中对象')
  root.append(title)

  const list = doc.createElement('dl')
  list.className = 'bio-geo-props-list'
  const add = (key, value) => {
    const dt = doc.createElement('dt')
    setText(dt, key)
    const dd = doc.createElement('dd')
    setText(dd, value)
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

  if (summary.kind === 'point') {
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
    if (summary.start !== undefined && summary.end !== undefined) {
      add('起点', `(${formatVec3(summary.start)}) m`)
      add('终点', `(${formatVec3(summary.end)}) m`)
    }
    add('长度', summary.length === undefined ? '—' : formatLength(summary.length))
  } else if (summary.kind === 'polyline') {
    add('顶点', `${summary.vertexCount ?? 0} 个`)
    add('闭合', summary.closed === true ? '是' : '否')
    add('长度', summary.length === undefined ? '—' : formatLength(summary.length))
  } else if (summary.kind === 'circle') {
    add('中心', summary.center === undefined ? '—' : `(${formatVec3(summary.center)}) m`)
    add('半径', summary.radius === undefined ? '—' : formatLength(summary.radius))
    add('长度', summary.length === undefined ? '—' : formatLength(summary.length))
  } else if (summary.kind === 'arc') {
    add('起点', summary.start === undefined ? '—' : `(${formatVec3(summary.start)}) m`)
    add('经过点', summary.through === undefined ? '—' : `(${formatVec3(summary.through)}) m`)
    add('终点', summary.end === undefined ? '—' : `(${formatVec3(summary.end)}) m`)
    add('半径', summary.radius === undefined ? '—' : formatLength(summary.radius))
    add('圆心角', summary.sweep === undefined ? '—' : formatAngleDegrees(summary.sweep))
    add('弧长', summary.length === undefined ? '—' : formatLength(summary.length))
  } else if (summary.kind === 'ellipse') {
    add('中心', summary.center === undefined ? '—' : `(${formatVec3(summary.center)}) m`)
    add('长半轴', summary.majorRadius === undefined ? '—' : formatLength(summary.majorRadius))
    add('短半轴', summary.minorRadius === undefined ? '—' : formatLength(summary.minorRadius))
    add('旋转角', summary.rotation === undefined ? '—' : formatAngleDegrees(summary.rotation))
    add('长度', summary.length === undefined ? '—' : formatLength(summary.length))
  } else if (summary.kind === 'spline') {
    add('拟合点', `${summary.fitPointCount ?? 0} 个`)
    add('闭合', summary.closed === true ? '是' : '否')
    add('长度', summary.length === undefined ? '—' : formatLength(summary.length))
  } else if (summary.kind === 'nurbs-curve') {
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
    // 顶点/三角/体积是文档自带的离散值；体积优先内核 measure（同值），
    // 未测量时用客户端 meshVolume 兜底，避免属性区一片「—」。
    add('顶点', `${summary.vertexCount ?? 0} 个`)
    add('三角', `${summary.triangleCount ?? 0} 个`)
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
    // 内核测量未就绪时如实显示「—」，不拿客户端近似值冒充内核面积/流形。
    add('面积', Number.isFinite(summary.kernelArea) ? formatArea(summary.kernelArea) : '—')
    add('流形', typeof summary.manifold === 'boolean' ? (summary.manifold ? '是' : '否') : '—')
    if (typeof summary.meshId === 'string') add('内核网格', summary.meshId)
    if (typeof summary.meshError === 'string') add('内核错误', summary.meshError)
  } else if (summary.kind === 'planar-surface') {
    if (Array.isArray(summary.corners)) {
      add('角点', `${summary.corners.length} 个`)
      add('origin', `(${formatVec3(summary.corners[0])}) m`)
    }
    add('面积', summary.area === undefined ? '—' : formatArea(summary.area))
    if (Array.isArray(summary.normal)) {
      add('法向', `(${formatVec3(summary.normal)})`)
    }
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
  }

  root.append(list)
}

/**
 * B-rep 结果区（P181/M4）：只显示**最近一次**结果的 kind/volume/area/
 * faceCount/valid 与显示模式；历史结果留在 `brepState()` 里给脚本/调试查。
 *
 * 不在这里放操作按钮：切换显示/清空是功能区命令，面板只做只读汇报。
 */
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
  setText(hint, '点击视口对象或上方列表项查看属性。')
  root.append(hint)
}

/**
 * 控制点区（阶段 A，只读）：模式 + 组数/点数 + 是否可增删及原因 + 组列表。
 *
 * 开关与增删入口都在功能区命令组；面板只把“当前会发生什么”讲清楚，
 * 不让用户在一个 disabled 的按钮上猜原因。
 */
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
 * 造右栏几何对象面板。
 *
 * P171 起面板顶部是**图层区**（行是 `[data-geo-layer][data-geo-layer-id]`，
 * 眼睛/锁/当前/改名/改色/删除都是带 `data-layer-*` 的按钮），下方仍是按
 * 点/曲线/面分组的对象列表。验收脚本按这些稳定属性定位，不依赖文案。
 *
 * 面板不自己 fetch：图层写操作走同一个 `session`，失败原文交给 `notify`；
 * 对话框型动作（新建/重命名/改色/移到图层）由 `index.js` 注入，测试可以不挂 DOM。
 *
 * @param {object} session `createGeoSession` 返回值
 * @param {{
 *   notify?: (message:string, kind?:string)=>void,
 *   surfaceSession?: {getInfo?: Function, subscribe?: Function},
 *   meshSession?: {getInfo?: Function, subscribe?: Function},
 *   brepSession?: {state?: Function, subscribe?: Function},
 *   filters?: {get?: Function, subscribe?: Function},
 *   subSelection?: {get?: Function, subscribe?: Function},
 *   visibility?: {text?: Function, subscribe?: Function},
 *   controlPoints?: {get?: Function, subscribe?: Function},
 *   actions?: {
 *     newLayer?: () => object,
 *     renameLayer?: (layerId:string) => object,
 *     colorLayer?: (layerId:string) => object,
 *     deleteLayer?: (layerId:string) => object,
 *     assignSelected?: () => object,
 *   },
 * }} [options]
 */
export function createGeoObjectsPanel(session, options = {}) {
  const actions = options.actions !== null && typeof options.actions === 'object' ? options.actions : {}
  const notify = typeof options.notify === 'function' ? options.notify : () => {}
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
    title: '几何对象',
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
      setText(title, '几何对象')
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
      subObjectChip.title = '子对象模式：单击网格面高亮该面，再点同一面取消，Esc 清空'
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
        const subState = subSelection?.get?.() ?? { mode: false, selection: null }
        setText(subObjectChip, formatSubSelectionState(subState))
        subObjectChip.classList.toggle(
          'is-active',
          subState?.mode === true && subState?.selection !== null,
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

      const scroll = doc.createElement('div')
      scroll.className = 'bio-geo-panel-scroll'
      root.append(scroll)

      const props = doc.createElement('div')
      props.className = 'bio-geo-props'
      root.append(props)

      /** 行内小按钮：文本图标 + data-* 属性，样式全部来自 token。 */
      function iconButton(text, titleText, attributes, onClick) {
        const button = doc.createElement('button')
        button.type = 'button'
        button.className = 'bio-geo-icon-btn'
        button.textContent = text
        button.title = titleText
        button.setAttribute('aria-label', titleText)
        for (const [name, value] of Object.entries(attributes)) button.setAttribute(name, value)
        button.addEventListener('click', (event) => {
          event.stopPropagation()
          if (button.disabled === true) return
          onClick()
        })
        return button
      }

      async function applyLayerPatch(layer, patch) {
        if (typeof session.updateLayer !== 'function') {
          notify('几何会话尚未就绪，无法修改图层。', 'error')
          return
        }
        const result = await session.updateLayer(layer.id, patch)
        if (!result.ok) {
          notify(result.message, 'error')
          return
        }
        // 先选中再锁定：锁定对象不可编辑，保留选中高亮会让用户以为还能删/移。
        // 只清掉落在该层上的选择，用户选中的其它层对象不受影响。
        if (patch.locked === true) clearSelectionOnLayer(layer.id)
      }

      /** 选择里只要有对象属于 `layerId`，就整体清空（选择是"用户正在操作的集合"）。 */
      function clearSelectionOnLayer(layerId) {
        const state = session.getState?.() ?? {}
        const objects = Array.isArray(state.document?.objects) ? state.document.objects : []
        const selected = Array.isArray(state.selectedIds)
          ? state.selectedIds
          : state.selectedId === null || state.selectedId === undefined
            ? []
            : [state.selectedId]
        const onLayer = selected.some((id) => {
          const object = objects.find((item) => item?.id === id)
          return object?.layerId === layerId
        })
        if (onLayer && typeof session.select === 'function') session.select(null)
      }

      function removeLayer(layer) {
        // 删除统一走对话框：层上有对象时由用户选迁移目标层，409 只是第二道闸门。
        runAction('deleteLayer', layer.id)
      }

      async function makeCurrent(layer) {
        if (typeof session.setCurrentLayer !== 'function') {
          notify('几何会话尚未就绪，无法切换图层。', 'error')
          return
        }
        const result = await session.setCurrentLayer(layer.id)
        if (!result.ok) notify(result.message, 'error')
      }

      function makeLayerRow(state, layer) {
        const rowEl = doc.createElement('div')
        rowEl.className = 'bio-geo-layer-row'
        rowEl.setAttribute('data-geo-layer', '')
        rowEl.setAttribute('data-geo-layer-id', layer.id)
        rowEl.setAttribute('data-geo-layer-name', layer.name)
        rowEl.title = `${layer.id} · ${layer.name}（${layer.count} 个对象）`
        if (layer.current) {
          rowEl.classList.add('is-current')
          rowEl.setAttribute('aria-current', 'true')
        }
        if (state.selectedLayerId === layer.id) rowEl.classList.add('is-selected')
        rowEl.addEventListener('click', (event) => {
          const control = event.target?.closest?.('[data-layer-toggle],[data-layer-action]')
          if (control !== null && control !== undefined) return
          if (typeof session.selectLayer === 'function') session.selectLayer(layer.id)
        })
        rowEl.addEventListener('dblclick', (event) => {
          const control = event.target?.closest?.('[data-layer-toggle],[data-layer-action]')
          if (control !== null && control !== undefined) return
          runAction('renameLayer', layer.id)
        })

        const selectButton = doc.createElement('button')
        selectButton.type = 'button'
        selectButton.className = 'bio-geo-layer-select'
        selectButton.title = '选中图层'
        const swatch = doc.createElement('span')
        swatch.className = 'bio-geo-layer-swatch'
        // 层色是用户数据（#RRGGBB），只能经自定义属性交给 CSS；缺省用主题色。
        if (typeof layer.color === 'string' && layer.color !== '') {
          swatch.style.setProperty('--bio-layer-color', layer.color)
        } else {
          swatch.classList.add('is-theme')
        }
        const name = doc.createElement('span')
        name.className = 'bio-geo-layer-name'
        setText(name, layer.name)
        const layerCount = doc.createElement('span')
        layerCount.className = 'bio-geo-layer-count'
        layerCount.setAttribute('data-geo-layer-count', '')
        setText(layerCount, String(layer.count))
        selectButton.append(swatch, name, layerCount)
        if (layer.current) {
          const badge = doc.createElement('span')
          badge.className = 'bio-geo-layer-badge'
          badge.setAttribute('data-geo-layer-current', '')
          setText(badge, '当前')
          selectButton.append(badge)
        }
        rowEl.append(selectButton)

        const controls = doc.createElement('div')
        controls.className = 'bio-geo-layer-controls'

        const eye = iconButton(
          layer.visible ? '◉' : '○',
          layer.visible ? '隐藏图层' : '显示图层',
          { 'data-layer-toggle': 'visible', 'aria-pressed': layer.visible ? 'true' : 'false' },
          () => void applyLayerPatch(layer, { visible: !layer.visible }),
        )
        const lock = iconButton(
          layer.locked ? '🔒' : '🔓',
          layer.locked ? '解锁图层' : '锁定图层',
          { 'data-layer-toggle': 'lock', 'aria-pressed': layer.locked ? 'true' : 'false' },
          () => void applyLayerPatch(layer, { locked: !layer.locked }),
        )
        const current = iconButton('◎', '设为当前图层', { 'data-layer-action': 'current' }, () =>
          void makeCurrent(layer),
        )
        current.disabled = layer.current
        const rename = iconButton('✎', '重命名图层', { 'data-layer-action': 'rename' }, () =>
          runAction('renameLayer', layer.id),
        )
        const color = iconButton('◐', '图层颜色', { 'data-layer-action': 'color' }, () =>
          runAction('colorLayer', layer.id),
        )
        const remove = iconButton('✕', '删除图层', { 'data-layer-action': 'delete' }, () =>
          void removeLayer(layer),
        )
        controls.append(eye, lock, current, rename, color, remove)
        rowEl.append(controls)
        return rowEl
      }

      function renderLayers(state) {
        const section = doc.createElement('section')
        section.className = 'bio-geo-layers'
        section.setAttribute('data-role', 'geo-layers')
        const sectionHead = doc.createElement('div')
        sectionHead.className = 'bio-geo-layers-head'
        const sectionTitle = doc.createElement('span')
        sectionTitle.className = 'bio-geo-layers-title'
        setText(sectionTitle, '图层')
        const sectionActions = doc.createElement('div')
        sectionActions.className = 'bio-geo-layers-actions'

        const selectedCount = Array.isArray(state.selectedIds)
          ? state.selectedIds.length
          : state.selectedId === null
            ? 0
            : 1
        const assign = doc.createElement('button')
        assign.type = 'button'
        assign.className = 'bio-geo-layer-assign'
        assign.setAttribute('data-layer-action', 'assign')
        assign.textContent = '移到图层…'
        assign.title = selectedCount === 0 ? '先选择要移层的几何对象' : `把 ${selectedCount} 个对象移到其它图层`
        assign.disabled = selectedCount === 0
        assign.addEventListener('click', () => runAction('assignSelected'))

        const add = doc.createElement('button')
        add.type = 'button'
        add.className = 'bio-geo-layer-add'
        add.setAttribute('data-layer-action', 'new')
        add.textContent = '新建'
        add.title = '新建图层'
        add.addEventListener('click', () => runAction('newLayer'))

        sectionActions.append(assign, add)
        sectionHead.append(sectionTitle, sectionActions)
        section.append(sectionHead)

        const rows = layerRows(state.document)
        if (rows.length === 0) {
          const empty = doc.createElement('p')
          empty.className = 'bio-geo-panel-empty'
          setText(empty, '当前文档没有图层信息。')
          section.append(empty)
          return section
        }
        for (const layer of rows) section.append(makeLayerRow(state, layer))
        return section
      }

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

      /** 只读测量区（P217）：最近一次距离/角度/面积；点选命令后自动刷新。 */
      function appendMeasurementSection() {
        const current = measurements?.get?.() ?? null
        const section = doc.createElement('div')
        section.className = 'bio-geo-props'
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

        scroll.textContent = ''
        props.textContent = ''
        // B-rep 结果与几何文档相互独立（实体在 /api/solid 里），未加载文档也照常显示。
        const brepState =
          typeof brepSession?.state === 'function' ? brepSession.state() : null

        if (!state.loaded) {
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
          scroll.append(empty)
          appendPropsHint(doc, props)
          appendMeasurementSection()
          appendBrepResults(doc, props, brepState)
          return
        }

        // 图层区在对象列表之前：先看/先切层，再看对象归属。
        scroll.append(renderLayers(state))

        const groups = groupObjects(state.document)
        const sections = [
          ['点', groups.points],
          ['曲线', groups.curves],
          ['注释', groups.annotations],
          ['面', groups.surfaces],
          ['网格', groups.meshes],
        ]
        const selectedIds =
          Array.isArray(state.selectedIds) && state.selectedIds.length > 0
            ? state.selectedIds
            : state.selectedId === null
              ? []
              : [state.selectedId]
        let rendered = 0
        for (const [groupTitle, definitions] of sections) {
          if (definitions.length === 0) continue
          rendered += definitions.length
          const group = doc.createElement('div')
          group.className = 'bio-geo-group'
          const heading = doc.createElement('div')
          heading.className = 'bio-geo-group-title'
          const name = doc.createElement('span')
          setText(name, groupTitle)
          const groupCount = doc.createElement('span')
          groupCount.className = 'bio-geo-group-count'
          setText(groupCount, String(definitions.length))
          heading.append(name, groupCount)
          group.append(heading)

          for (const definition of definitions) {
            const row = makeRow(doc, state.document, definition)
            if (selectedIds.includes(definition.id)) {
              row.classList.add('is-selected')
              if (definition.id === state.selectedId) row.setAttribute('aria-current', 'true')
            }
            row.addEventListener('click', (event) => {
              // Ctrl/⌘ 点击多选：批量“移到图层…”用同一份选择。
              if (
                (event.ctrlKey === true || event.metaKey === true) &&
                typeof session.toggleSelect === 'function'
              ) {
                session.toggleSelect(definition.id)
                return
              }
              session.select(definition.id)
            })
            group.append(row)
          }
          scroll.append(group)
        }

        if (rendered === 0) {
          const empty = doc.createElement('p')
          empty.className = 'bio-geo-panel-empty'
          setText(empty, '文档中还没有几何对象。用「点…」创建第一个点，或「导入网格…」。')
          scroll.append(empty)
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
        const summary =
          selectedId === null
            ? null
            : describeObject(state.document, selectedId, {
                surface: surfaceInfo,
                mesh: meshInfo,
              })
        if (summary === null) {
          appendPropsHint(doc, props)
        } else {
          appendProps(doc, props, summary)
          appendAnnotationAction(summary)
        }
        appendMeasurementSection()
        // 控制点区（阶段 A）：与选中属性并列，显示组数/点数/可增删原因。
        appendControlPointProps(doc, props, lastControlPointInfo)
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
      render()

      return () => {
        unsubscribe()
        unsubscribeSurface()
        unsubscribeMesh()
        unsubscribeBrep()
        unsubscribeFilters()
        unsubscribeSubSelection()
        unsubscribeVisibility()
        unsubscribeControlPoints()
        unsubscribeMeasurements()
        root.remove()
      }
    },
  }
}
