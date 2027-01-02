/**
 * 左栏「项目浏览器」（P227）：模型 / 图层 / 组 / 注释 / 视图 + 底部历史。
 *
 * 定位：**视图层**。选择/图层/可见性全部以 `geo-session` 的文档快照为准，
 * 这里不另存对象副本；写操作走会话命令，保持“一条操作 = 一条 undo”。
 *
 * 与右栏的分工（Revit 式）：
 *  - 左栏 = 导航（对象树、图层、组、注释、视图、历史）；
 *  - 右栏 `geo-panel.js` = 只读属性（选中对象的几何/样式/组/可见/锁定）。
 *
 * 验收脚本依赖的稳定选择器（P169/P170/P171/P210/P212 继续命中）：
 *  - 对象行：`[data-geo-object][data-geo-id]`（本文件用 `div` 而不是旧 `button`，
 *    因为行内要放可见/锁定两个小按钮，button 嵌套 button 是非法 HTML）；
 *  - 图层行：`[data-geo-layer][data-geo-layer-id]` 及行内 `data-layer-*` 按钮。
 *
 * 样式只用 `--bio-*` token；坐标/拖拽等运行时值走 CSS 变量（`style.setProperty`），
 * 不写裸色值与内联样式属性。
 */

import {
  MODEL_PAGE_SIZE,
  BROWSER_TABS,
  VIRTUAL_OVERSCAN,
  VIRTUAL_ROW_GAP,
  VIRTUAL_ROW_HEIGHT,
  VIRTUAL_THRESHOLD,
  blockDefinitionRows,
  blockInstanceRows,
  computeVirtualWindow,
  createUndoHistoryCache,
  filterBrowserObjects,
  flattenModelRows,
  groupBrowserObjectsByLayer,
  groupRows,
  legacyGroupRows,
  selectionSetRows,
  historyListRows,
  annotationRows,
  layerObjectIds,
  layerRowsWithCounts,
  objectKindLabelOf,
  objectLabelOf,
  objectNameOf,
} from './geo-browser-model.js'
import { filterIds } from './geo-filter.js'
import {
  documentUserDataModel,
  layerUserDataModel,
  userDataSizeText,
} from './geo-userdata.js'
import {
  effectiveGeoStyle,
  findObject,
  formatAngleDegrees,
  formatNumber,
} from './geo-model.js'
import { subscribeLocale, t } from './i18n.js'

/** 对象行图标；注释用打字机/尺寸符号，几何沿用右栏同一套字形。 */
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
  'linear-dimension': '↔',
  text: 'T',
  leader: '↗',
  level: '≡',
  // 块：定义用叠放方块，实例用实心方块（与“定义只是库、实例才在模型空间”对应）。
  'block-definition': '▣',
  'block-instance': '■',
})

/** 左栏面板 id。 */
export const GEO_BROWSER_PANEL_ID = 'bio-plugin-cad3d.project-browser'

/** 面板样式；全部使用 token。 */
export const GEO_BROWSER_STYLES = `
.bio-browser {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  color: var(--bio-text);
  font: 12px/1.5 ui-sans-serif, system-ui, sans-serif;
}
.bio-browser-head {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-0);
  padding: var(--bio-space-2) var(--bio-space-3);
  border-bottom: 1px solid var(--bio-line);
}
.bio-browser-profile {
  display: flex;
  align-items: baseline;
  gap: var(--bio-space-1);
  min-width: 0;
}
.bio-browser-profile-name {
  min-width: 0;
  overflow: hidden;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bio-browser-profile-tag {
  flex: none;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-browser-workspace {
  min-width: 0;
  overflow: hidden;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bio-browser-tabs {
  flex: none;
  box-sizing: border-box;
  height: 29px;
  padding: 0 var(--bio-space-2);
  border-bottom: 1px solid var(--bio-line);
  overflow-x: auto;
}
/* P316：度量/激活色由 bio-ui 的共享 .bio-tab 给；这里只保留左栏横向
 * 排布（标签不压缩，窄栏横滚）。 */
.bio-browser-tab {
  flex: none;
}
.bio-browser-block-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: var(--bio-space-1);
}
.bio-browser-block-head {
  display: flex;
  align-items: baseline;
  gap: var(--bio-space-1);
  padding: var(--bio-space-2) var(--bio-space-2) var(--bio-space-1);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-browser-block-head-actions {
  margin-left: auto;
  display: flex;
  gap: var(--bio-space-1);
}
.bio-browser-block-edit {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  padding: var(--bio-space-1) var(--bio-space-2);
  border: 1px solid var(--bio-warn);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-panel);
}
.bio-browser-block-edit-head {
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
}
.bio-browser-block-edit-name {
  flex: 1;
  min-width: 0;
  color: var(--bio-text);
  font: inherit;
  background: var(--bio-panel);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  padding: 2px var(--bio-space-1);
}
.bio-browser-block-edit-hint {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-browser-block-badge {
  flex: none;
  padding: 0 var(--bio-space-1);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  color: var(--bio-accent-text-strong);
  font-size: var(--bio-font-xs);
  white-space: nowrap;
}
.bio-browser-block-warning {
  padding: var(--bio-space-1) var(--bio-space-2);
  color: var(--bio-warn);
  font-size: var(--bio-font-xs);
}
.bio-browser-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: var(--bio-space-1) var(--bio-space-2);
  /* P5：虚拟列表用 content.offsetTop 算列表在滚动坐标里的原点；
   * offsetTop 相对 offsetParent，这里把滚动容器设为定位祖先即可，
   * 不必每帧/每次渲染 getBoundingClientRect。 */
  position: relative;
}
/* P5：虚拟列表。内容容器只负责撑开滚动条（height 由 JS 写，
 * = 行数 × 行距）；行绝对定位在内容坐标系里，跟着 scrollTop 滚动。
 * 行高/位置由 JS 按缓存行高写死，DOM 行数 = 可见行 + 上下 overscan。 */
.bio-browser-virtual {
  position: relative;
  flex: none;
  width: 100%;
  /* 内容高度 = 行数 × 行距，由 JS 按当前行高写成 CSS 变量（不改内联属性）。 */
  height: var(--bio-virtual-height, 0px);
}
.bio-browser-virtual-window {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
}
/* 用后代选择器（0,2,0）压过 .bio-geo-layer-row / .bio-browser-layer-head
 * 的 position: relative（0,1,0，且出现在后面）：虚拟行必须是绝对定位，
 * 位置完全由 --bio-vrow-top 决定。行内编辑态不走虚拟列表，相对定位不受影响。 */
.bio-browser-virtual .bio-browser-vrow {
  position: absolute;
  top: var(--bio-vrow-top, 0px);
  right: 0;
  left: 0;
  box-sizing: border-box;
  height: var(--bio-vrow-height, 26px);
  overflow: hidden;
}
.bio-browser-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bio-space-1);
  padding: var(--bio-space-1) 0 var(--bio-space-2);
}
.bio-browser-search {
  flex: 1 1 100%;
  min-width: 0;
  height: 24px;
  padding: 0 var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: inherit;
  font-size: var(--bio-font-xs);
}
.bio-browser-search:focus {
  outline: none;
  border-color: var(--bio-accent);
}
.bio-browser-filter {
  flex: 1 1 auto;
  min-width: 0;
  height: 22px;
  padding: 0 var(--bio-space-1);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-panel);
  color: var(--bio-text);
  font: inherit;
  font-size: var(--bio-font-xs);
}
.bio-browser-count {
  margin-left: auto;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  font-variant-numeric: tabular-nums;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bio-browser-section-head {
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
  padding: var(--bio-space-1) 0;
}
.bio-browser-section-title {
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  font-weight: 600;
  letter-spacing: 0.04em;
  flex: none;
  white-space: nowrap;
}
.bio-browser-layer-head {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
  min-height: var(--bio-control-sm);
  padding: 0 var(--bio-space-1);
  border-radius: var(--bio-radius-sm);
  color: var(--bio-muted);
  cursor: pointer;
  user-select: none;
}
.bio-browser-layer-head:hover {
  background: var(--bio-hover);
}
.bio-browser-layer-head.is-drop-target {
  box-shadow: inset 0 0 0 1px var(--bio-accent);
  background: var(--bio-accent-dim);
}
.bio-browser-layer-swatch {
  flex: none;
  width: 10px;
  height: 10px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-layer-color, transparent);
}
.bio-browser-layer-swatch.is-theme {
  background: var(--bio-panel);
}
.bio-browser-layer-name {
  min-width: 0;
  overflow: hidden;
  font-size: var(--bio-font-xs);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bio-browser-layer-count {
  flex: none;
  margin-left: auto;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  font-variant-numeric: tabular-nums;
}
.bio-browser-object {
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
  min-height: var(--bio-control-sm);
  padding: 0 var(--bio-space-1) 0 var(--bio-space-4);
  border: 0;
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.bio-browser-object:hover {
  background: var(--bio-hover);
}
.bio-browser-object.is-selected {
  background: var(--bio-sel);
  color: var(--bio-accent-text-strong);
}
.bio-browser-object.is-hidden-row,
.bio-browser-object.is-locked-row {
  color: var(--bio-muted);
}
.bio-browser-object.is-hidden-row .bio-browser-object-label {
  text-decoration: line-through;
}
.bio-browser-object.is-hidden-row .bio-browser-object-icon,
.bio-browser-object.is-locked-row .bio-browser-object-icon {
  opacity: 0.55;
}
.bio-browser-object-toggle {
  flex: none;
  min-width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: var(--bio-font-xs);
  line-height: 1;
  cursor: pointer;
}
.bio-browser-object-toggle:hover {
  background: var(--bio-hover);
  color: var(--bio-text);
}
.bio-browser-object-icon {
  flex: none;
  width: 14px;
  color: var(--bio-muted);
  text-align: center;
}
.bio-browser-object-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bio-browser-object-name {
  margin-left: auto;
  max-width: 42%;
  overflow: hidden;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bio-browser-object-kind {
  flex: none;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-browser-more {
  width: 100%;
  margin: var(--bio-space-1) 0;
  padding: 4px var(--bio-space-2);
  border: 1px dashed var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: var(--bio-font-xs);
  cursor: pointer;
}
.bio-browser-more:hover {
  background: var(--bio-hover);
  color: var(--bio-text);
}
.bio-browser-empty {
  margin: var(--bio-space-2) var(--bio-space-1);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  line-height: 1.6;
}
.bio-browser-group-list,
.bio-browser-annotation-list,
.bio-browser-view-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.bio-browser-item {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  min-height: var(--bio-control-sm);
  padding: 0 var(--bio-space-1);
  border: 1px solid transparent;
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.bio-browser-item:hover {
  background: var(--bio-hover);
}
.bio-browser-item.is-selected {
  background: var(--bio-sel);
}
.bio-browser-item-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bio-browser-item-meta {
  margin-left: auto;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  white-space: nowrap;
}
.bio-browser-item-actions {
  display: flex;
  flex: none;
  gap: 1px;
}
.bio-browser-badge {
  flex: none;
  padding: 0 var(--bio-space-1);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-accent);
  color: var(--bio-on-accent);
  font-size: var(--bio-font-xs);
}
.bio-browser-preset-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--bio-space-1);
  padding: 0 0 var(--bio-space-1);
}
.bio-browser-preset {
  padding: 2px var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-panel);
  color: var(--bio-text);
  font: inherit;
  font-size: var(--bio-font-xs);
  cursor: pointer;
}
.bio-browser-preset:hover {
  background: var(--bio-hover);
}
.bio-browser-preset.is-active {
  border-color: var(--bio-accent-border);
  background: var(--bio-accent-dim);
  color: var(--bio-accent-text-strong);
}
.bio-browser-history {
  flex: none;
  max-height: 32%;
  overflow: auto;
  padding: var(--bio-space-1) var(--bio-space-2);
  border-top: 1px solid var(--bio-line);
}
.bio-browser-history-head {
  display: flex;
  align-items: baseline;
  gap: var(--bio-space-1);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  font-weight: 600;
  letter-spacing: 0.04em;
}
.bio-browser-history-note {
  margin-left: auto;
  font-weight: 400;
  letter-spacing: 0;
}
.bio-browser-history-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin: var(--bio-space-1) 0;
}
.bio-browser-history-row {
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
  min-height: 20px;
  padding: 0 var(--bio-space-1);
  border: 1px solid transparent;
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-text);
  font: inherit;
  font-size: var(--bio-font-xs);
  text-align: left;
  cursor: pointer;
}
.bio-browser-history-row:hover {
  background: var(--bio-hover);
}
.bio-browser-history-row.is-current {
  border-color: var(--bio-accent-border);
  color: var(--bio-accent-text-strong);
}
.bio-browser-history-row.is-selected {
  background: var(--bio-sel);
}
.bio-browser-history-row.is-undone {
  color: var(--bio-muted);
  text-decoration: line-through;
}
.bio-browser-history-index {
  flex: none;
  color: var(--bio-muted);
  font-variant-numeric: tabular-nums;
}
.bio-browser-history-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bio-browser-history-current {
  flex: none;
  margin-left: auto;
  color: var(--bio-accent);
}
.bio-browser-history-actions {
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
}
.bio-browser-history-undo {
  padding: 2px var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-panel);
  color: var(--bio-text);
  font: inherit;
  font-size: var(--bio-font-xs);
  cursor: pointer;
}
.bio-browser-history-undo:hover:not([disabled]) {
  background: var(--bio-hover);
}
.bio-browser-history-undo[disabled] {
  opacity: 0.55;
  cursor: default;
}
.bio-browser-menu {
  position: fixed;
  z-index: 20;
  min-width: 140px;
  padding: var(--bio-space-1);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-panel);
  color: var(--bio-text);
  box-shadow: 0 4px 18px var(--bio-shadow);
}
.bio-browser-menu-item {
  display: block;
  width: 100%;
  padding: 3px var(--bio-space-2);
  border: 0;
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: var(--bio-font-xs);
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
}
.bio-browser-menu-item:hover {
  background: var(--bio-hover);
}
.bio-browser-menu-item.is-danger {
  color: var(--bio-danger);
}
/* P312：实体 / SDF 分区（模型树底部；不是文档对象，不按图层分组） */
.bio-browser-external-head {
  margin-top: var(--bio-space-2);
  padding: var(--bio-space-1) var(--bio-space-2);
  border-top: 1px solid var(--bio-line);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  letter-spacing: 0.4px;
  text-transform: uppercase;
}
.bio-browser-object-count {
  flex: none;
  margin-left: auto;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  font-variant-numeric: tabular-nums;
}
/* P312：图层名/颜色内联编辑（不弹对话框） */
.bio-geo-layer-name-input {
  flex: 1 1 auto;
  min-width: 0;
  padding: 1px 4px;
  border: 1px solid var(--bio-accent);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-field);
  color: var(--bio-text);
  font: inherit;
  font-size: var(--bio-font-xs);
}
.bio-geo-layer-name-input.is-invalid {
  border-color: var(--bio-error);
}
.bio-browser-layer-error {
  margin: 0;
  padding: 0 var(--bio-space-1) 2px var(--bio-space-4);
  color: var(--bio-error-text);
  font-size: var(--bio-font-xs);
}
.bio-browser-layer-error[hidden] {
  display: none;
}
.bio-geo-layer-palette {
  position: absolute;
  z-index: 8;
  top: calc(100% - 2px);
  left: var(--bio-space-4);
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
  width: 138px;
  padding: 6px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-field);
  box-shadow: 0 6px 18px var(--bio-shadow-strong);
}
.bio-geo-palette-swatch {
  width: 18px;
  height: 18px;
  padding: 0;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-swatch-color, var(--bio-text-dim));
  cursor: pointer;
}
.bio-geo-palette-swatch:hover {
  border-color: var(--bio-accent-border);
}
.bio-geo-palette-label {
  width: 100%;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-geo-layer-color-input {
  width: 100%;
  height: 22px;
  padding: 0;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  cursor: pointer;
}
.bio-geo-layer-row,
.bio-browser-layer-head {
  position: relative;
}
`

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isEditableTarget(target) {
  const element = target
  if (element === null || element === undefined || typeof element !== 'object') return false
  const tagName = typeof element.tagName === 'string' ? element.tagName.toLowerCase() : ''
  if (tagName === 'input' || tagName === 'textarea' || tagName === 'select') return true
  if (element.isContentEditable === true) return true
  return element.closest?.('[contenteditable="true"]') !== null
}

/**
 * 造左栏项目浏览器面板。
 *
 * @param {object} session `createGeoSession` 返回值
 * @param {{
 *   notify?: (message:string, kind?:string)=>void,
 *   prompt?: (options:object)=>Promise<string|null>,
 *   profileName?: string,
 *   workspaceName?: string,
 *   filters?: {get?: Function, subscribe?: Function},
 *   visibility?: {get?: Function, subscribe?: Function},
 *   actions?: {
 *     newLayer?: Function,
 *     renameLayer?: (id:string)=>void,
 *     colorLayer?: (id:string)=>void,
 *     deleteLayer?: (id:string)=>void,
 *     assignSelected?: ()=>void,
 *     groupSelected?: ()=>void,
 *     hideObjects?: (ids:string[])=>Promise<object>|object,
 *     isolateObjects?: (ids:string[])=>Promise<object>|object,
 *   },
 *   namedViews?: {list?:Function, load?:Function, remove?:Function, active?:Function},
 *   namedCPlanes?: {list?:Function, load?:Function, remove?:Function, active?:Function},
 *   cplanePresets?: {list?:Function, load?:Function},
 *   subscribeRefresh?: (handler:()=>void)=>()=>void,
 * }} [options]
 */
/** 图层色块：平台 ColorSwatch 优先，旧宿主退回 `.bio-browser-layer-swatch`。 */
function makeLayerSwatch(doc, ui, color, label) {
  if (ui !== null && typeof ui === 'object' && typeof ui.ColorSwatch === 'function') {
    const swatch = ui.ColorSwatch({
      color: color === '' ? null : color,
      size: 'sm',
      label: t('cad3d.browser.p0-color', { p0: label }),
      title: color === '' ? t('cad3d.browser.inherit-theme-color') : color,
    })
    return swatch.element
  }
  const swatch = doc.createElement('span')
  swatch.className = 'bio-browser-layer-swatch'
  if (color !== '') swatch.style.setProperty('--bio-layer-color', color)
  else swatch.classList.add('is-theme')
  return swatch
}

/**
 * 左栏行高：读壳的 `--bio-control-sm`（当前 26px），读不到就退回常量。
 *
 * 只读一次（挂载时），不参与滚动/渲染循环；虚拟列表按这个行高写死每行
 * 高度，保证"第 i 行 top = i × 行距"与 CSS 实际渲染一致。
 */
function resolveRowHeight(element) {
  const raw = globalThis.getComputedStyle?.(element)?.getPropertyValue?.('--bio-control-sm')?.trim?.() ?? ''
  const match = /^(\d+(?:\.\d+)?)px$/.exec(raw)
  if (match !== null) {
    const value = Number(match[1])
    if (Number.isFinite(value) && value > 0) return Math.max(1, Math.round(value))
  }
  return VIRTUAL_ROW_HEIGHT
}

/**
 * 轻量虚拟列表（左栏专用）。
 *
 * 为什么自己实现而不是复用 `bio-plugin-struct-workbench` 的 virtual-list：
 * 左栏在 `bio-plugin-cad3d` 里，不能反向依赖结构插件；而且它需要按左栏的
 * 实际形态处理"滚动容器里还有工具栏/图层头"（列表内容不是滚动容器的唯一
 * 子节点）——这里用 `content.offsetTop` 把列表原点换算到滚动坐标，滚动帧内
 * 只读 `scrollTop`（不碰布局），避免 getBoundingClientRect 风暴。
 *
 * 行 DOM 不整段重建：窗口每次移动几行时只回收离开窗口的节点、按需创建进入
 * 窗口的节点（滚动一帧通常只新建 1–2 行）；`overscan` 让快速滚动时少露白。
 *
 * @param {{
 *   doc: Document,
 *   scrollHost: HTMLElement,
 *   parent: HTMLElement,
 *   count: number,
 *   rowHeight: number,
 *   rowPitch: number,
 *   overscan?: number,
 *   viewportHeight?: number,
 *   fallbackViewportHeight?: number,
 *   renderRow: (index:number)=>HTMLElement,
 * }} options
 */
function createVirtualRows(options) {
  const doc = options.doc
  const scrollHost = options.scrollHost
  const parent = options.parent
  const renderRow = options.renderRow
  const rawCount = Number.isFinite(options.count) ? options.count : 0
  const count = Math.max(0, Math.trunc(rawCount))
  const rowHeight =
    Number.isFinite(options.rowHeight) && options.rowHeight > 0
      ? options.rowHeight
      : VIRTUAL_ROW_HEIGHT
  const rowPitch =
    Number.isFinite(options.rowPitch) && options.rowPitch >= rowHeight
      ? options.rowPitch
      : rowHeight + VIRTUAL_ROW_GAP
  const overscan = Number.isFinite(options.overscan)
    ? Math.max(0, Math.trunc(options.overscan))
    : VIRTUAL_OVERSCAN
  const fallbackViewportHeight =
    Number.isFinite(options.fallbackViewportHeight) && options.fallbackViewportHeight > 0
      ? options.fallbackViewportHeight
      : 480

  const content = doc.createElement('div')
  content.className = 'bio-browser-virtual'
  content.setAttribute('data-role', 'browser-virtual-list')
  const rowsHost = doc.createElement('div')
  rowsHost.className = 'bio-browser-virtual-window'
  content.append(rowsHost)
  parent.append(content)

  let viewportHeight = Number.isFinite(options.viewportHeight) ? options.viewportHeight : 0
  let offsetTop = 0
  let slots = []
  let visibleRange = { start: 0, end: 0 }
  let destroyed = false
  let scheduled = false
  let frameHandle = null

  const requestFrame = (callback) =>
    typeof globalThis.requestAnimationFrame === 'function'
      ? globalThis.requestAnimationFrame(callback)
      : setTimeout(callback, 16)
  const cancelFrame = (handle) => {
    if (handle === null) return
    if (typeof globalThis.cancelAnimationFrame === 'function') globalThis.cancelAnimationFrame(handle)
    else clearTimeout(handle)
  }

  /** 缓存列表内容在滚动坐标里的原点；只在挂载/重绘/尺寸变化时读一次布局。 */
  const measureOffset = () => {
    const top = Number(content.offsetTop)
    offsetTop = Number.isFinite(top) ? top : 0
  }

  const detach = (element) => {
    if (element === null || element === undefined) return
    if (element.parentNode !== null && element.parentNode !== undefined && typeof element.remove === 'function') {
      element.remove()
    }
  }

  const makeRow = (index) => {
    const element = renderRow(index)
    if (element === null || typeof element !== 'object') {
      throw new Error(`renderRow(${index}) 没有返回 DOM 元素：虚拟列表无法给这一行定位。`)
    }
    element.classList.add('bio-browser-vrow')
    element.setAttribute('data-virtual-row', '')
    // 坐标/行高是运行时几何值：按仓库约定走 CSS 变量（style.setProperty），
    // 静态部分（absolute/left/right/box-sizing）在 `.bio-browser-vrow` 里。
    element.style.setProperty('--bio-vrow-top', `${index * rowPitch}px`)
    element.style.setProperty('--bio-vrow-height', `${rowHeight}px`)
    return element
  }

  /**
   * 把一个槽位绑到第 index 行；`before` 给出时插到该节点前面。
   *
   * 行 DOM 始终保持**按 index 升序**（Tab 顺序/读屏顺序与视觉一致）：向下滚
   * 追加到末尾，向上滚从头部插入。行本身绝对定位，顺序只影响可访问性。
   */
  const bindSlot = (slot, index, before = null) => {
    const element = makeRow(index)
    if (before !== null && before !== undefined && before.parentNode === rowsHost) {
      rowsHost.insertBefore(element, before)
    } else {
      rowsHost.append(element)
    }
    slot.element = element
    slot.index = index
  }

  const rebuild = (start, span) => {
    for (const slot of slots) detach(slot.element)
    slots = []
    for (let step = 0; step < span; step += 1) {
      const slot = { element: null, index: -1 }
      slots.push(slot)
      bindSlot(slot, start + step)
    }
  }

  /** 向下滚：最上面的 shift 个槽位回收，新进入底部的行追加到末尾。 */
  const rotateDown = (shift, span, oldStart) => {
    for (let step = 0; step < shift; step += 1) {
      const leaving = slots.shift()
      detach(leaving.element)
    }
    const enteringBase = oldStart + span
    for (let step = 0; step < shift; step += 1) {
      const slot = { element: null, index: -1 }
      slots.push(slot)
      bindSlot(slot, enteringBase + step)
    }
  }

  /** 向上滚：最下面的 shift 个槽位回收，新进入顶部的行按升序插到头部。 */
  const rotateUp = (shift, newStart) => {
    for (let step = 0; step < shift; step += 1) {
      const leaving = slots.pop()
      detach(leaving.element)
    }
    const firstElement = slots.length > 0 ? slots[0].element : null
    const entering = []
    for (let step = 0; step < shift; step += 1) {
      const slot = { element: null, index: -1 }
      // 升序插到第一行之前：后插入的行落在上一行之后，DOM 保持升序。
      bindSlot(slot, newStart + step, firstElement)
      entering.push(slot)
    }
    slots = entering.concat(slots)
  }

  const render = () => {
    if (destroyed) return
    const window = computeVirtualWindow({
      scrollTop: scrollHost.scrollTop,
      viewportHeight: viewportHeight > 0 ? viewportHeight : fallbackViewportHeight,
      rowPitch,
      count,
      overscan,
      offsetTop,
    })
    content.style.setProperty('--bio-virtual-height', `${window.totalHeight}px`)
    visibleRange = { start: window.visibleStart, end: window.visibleEnd }
    const span = window.end - window.start
    if (span <= 0) {
      for (const slot of slots) detach(slot.element)
      slots = []
      return
    }
    if (slots.length !== span) {
      rebuild(window.start, span)
      return
    }
    if (slots.length === 0) return
    const oldStart = slots[0].index
    const shift = window.start - oldStart
    if (shift === 0) return
    if (shift > 0 && shift < span) rotateDown(shift, span, oldStart)
    else if (shift < 0 && -shift < span) rotateUp(-shift, window.start)
    else rebuild(window.start, span)
  }

  const flush = () => {
    scheduled = false
    frameHandle = null
    render()
  }

  // 滚动事件用 rAF 合并：一帧内多次 scroll 只算一次窗口、只动离开/进入的几行。
  const onScroll = () => {
    if (destroyed || scheduled) return
    scheduled = true
    frameHandle = requestFrame(flush)
  }

  scrollHost.addEventListener('scroll', onScroll, { passive: true })
  measureOffset()
  render()

  return {
    get visibleRange() {
      return { start: visibleRange.start, end: visibleRange.end }
    },
    /** 整页重绘后恢复滚动位置：重算原点并同步窗口（不排队到下一帧）。 */
    refresh() {
      if (destroyed) return
      measureOffset()
      render()
    },
    /** ResizeObserver 报告新视口高度：用缓存值重算，不再读 clientHeight。 */
    resize(nextViewportHeight) {
      if (destroyed) return
      if (Number.isFinite(nextViewportHeight) && nextViewportHeight >= 0) {
        viewportHeight = nextViewportHeight
      }
      measureOffset()
      render()
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      scrollHost.removeEventListener('scroll', onScroll)
      if (scheduled) {
        cancelFrame(frameHandle)
        scheduled = false
        frameHandle = null
      }
      for (const slot of slots) detach(slot.element)
      slots = []
      content.remove()
    },
  }
}

export function createGeoBrowserPanel(session, options = {}) {
  const actions = isRecord(options.actions) ? options.actions : {}
  // P318：宿主原语（SearchBox / ColorSwatch）经 options 注入；旧宿主没有
  // `ui` 时退回本文件既有的原生控件，行为不变。
  const ui = isRecord(options.ui) ? options.ui : null
  const notify = typeof options.notify === 'function' ? options.notify : () => {}
  const prompt = typeof options.prompt === 'function' ? options.prompt : null
  const filters = isRecord(options.filters) ? options.filters : null
  const visibility = isRecord(options.visibility) ? options.visibility : null
  const namedViews = isRecord(options.namedViews) ? options.namedViews : null
  const namedCPlanes = isRecord(options.namedCPlanes) ? options.namedCPlanes : null
  const cplanePresets = isRecord(options.cplanePresets) ? options.cplanePresets : null
  // P312：实体与 SDF 不是几何文档对象；左栏模型树把它们作为独立分区渲染。
  const solidSession =
    isRecord(options.solidSession) && typeof options.solidSession.getState === 'function'
      ? options.solidSession
      : null
  const sdfSession =
    isRecord(options.sdfSession) && typeof options.sdfSession.getState === 'function'
      ? options.sdfSession
      : null

  /** 当前页签、搜索/筛选与分页；这些是**视图状态**，不写文档。 */
  let activeTab = 'layers'
  /** 组/选择集成员列表的展开态（key: `${source}:${id||name}`）；重新渲染后保留。 */
  const expandedLibraryRows = new Set()
  let search = ''
  let visibilityFilter = 'all'
  let lockedFilter = 'all'
  let modelLimit = MODEL_PAGE_SIZE
  let searchFocused = false
  let searchCaret = 0
  let anchorId = null
  let draggedId = null
  let activeMenu = null
  let historyBusy = false
  let historySelectedDepth = null
  const collapsedLayers = new Set()
  /** P312：图层行内编辑状态（会话 emit 重建 DOM 后要恢复同一个输入框）。 */
  let inlineLayerEdit = null
  /**
   * P316：编辑框是否已经在 DOM 里。编辑期间会话 emit（尤其是 updateLayer 的
   * busy/unbusy）不再整体重绘，否则正在输入/取色的控件会被替换掉（实测
   * Playwright 连续 fill 会一直踩到 detached）；提交/取消后统一收尾重绘。
   */
  let inlineEditRendered = false

  /** 撤销历史缓存：只在浏览器会话里保留最近 20 条标签（见纯逻辑模块）。 */
  const historyCache = createUndoHistoryCache()

  /** mount 内注册的切页签实现；面板未挂载时命令只给提示，不伪造 UI。 */
  let showTabImpl = null

  return {
    id: GEO_BROWSER_PANEL_ID,
    get title() {
      return t('cad3d.browser.project-browser')
    },
    slot: 'left',
    order: 10,
    icon: '▤',
    /** 验收/调试只读快照：页签、筛选与历史缓存（不暴露 DOM）。 */
    /** 命令/管理器跳到指定页签；页签移除后（组/选择集、块、注释）返回 false，不伪造 UI。 */
    showTab(key) {
      if (!BROWSER_TABS.some((tab) => tab.key === key)) return false
      if (typeof showTabImpl === 'function') return showTabImpl(key)
      return false
    },
    getState() {
      return {
        tab: activeTab,
        search,
        visibility: visibilityFilter,
        locked: lockedFilter,
        modelLimit,
        history: historyCache.snapshot(),
      }
    },
    mount(container, context) {
      const doc = container.ownerDocument ?? globalThis.document
      const root = doc.createElement('div')
      root.className = 'bio-browser'
      root.setAttribute('data-role', 'project-browser')
      container.append(root)

      const profileName =
        typeof options.profileName === 'string' && options.profileName !== ''
          ? options.profileName
          : t('cad3d.browser.current-workspace')
      const workspaceName =
        typeof options.workspaceName === 'string' && options.workspaceName !== ''
          ? options.workspaceName
          : typeof context?.workspaceId === 'string' && context.workspaceId !== ''
            ? context.workspaceId
            : t('cad3d.browser.no-workspace-selected')

      // 左栏不再显示“工作台 / 工作区”标签行：页面标题栏/状态栏已表达上下文，
      // 这里把高度留给项目树本身。
      void profileName
      void workspaceName

      /* ── 中部页签 ─────────────────────────────────────────── */
      const tabs = doc.createElement('nav')
      tabs.className = 'bio-tab-bar bio-browser-tabs'
      tabs.setAttribute('role', 'tablist')
      tabs.setAttribute('aria-label', t('cad3d.browser.project-browser'))
      const tabButtons = new Map()
      for (const tab of BROWSER_TABS) {
        const button = doc.createElement('button')
        button.type = 'button'
        button.className = 'bio-tab bio-browser-tab'
        button.setAttribute('role', 'tab')
        button.setAttribute('data-browser-tab', tab.key)
        button.textContent = tab.title
        button.addEventListener('click', () => {
          activeTab = tab.key
          inlineLayerEdit = null
          inlineEditRendered = false
          render()
        })
        tabButtons.set(tab.key, button)
        tabs.append(button)
      }
      root.append(tabs)

      const body = doc.createElement('div')
      body.className = 'bio-browser-body'
      root.append(body)

      /* ── P5：虚拟列表状态 ─────────────────────────────────── */
      // 行高只读一次壳 token（26px），虚拟列表按它写死行高；不参与滚动循环。
      const rowHeight = resolveRowHeight(root)
      // 当前挂载的虚拟列表；整页重绘前先销毁（解绑滚动监听、取消待执行帧）。
      let activeVirtualList = null
      // 滚动容器视口高度缓存：挂载时读一次，之后由 ResizeObserver 更新；
      // 滚动帧内不再读 clientHeight。
      let virtualViewportHeight = Number.isFinite(body.clientHeight) ? body.clientHeight : 0

      /* ── 底部历史 ─────────────────────────────────────────── */
      const historyRoot = doc.createElement('footer')
      historyRoot.className = 'bio-browser-history'
      historyRoot.setAttribute('data-role', 'browser-history')
      root.append(historyRoot)

      /* ── 样式/交互辅助 ────────────────────────────────────── */

      function setText(element, text) {
        element.textContent = text
      }

      function iconButton(className, text, titleText, attributes, onClick) {
        const button = doc.createElement('button')
        button.type = 'button'
        button.className = className
        button.textContent = text
        button.title = titleText
        button.setAttribute('aria-label', titleText)
        for (const [name, value] of Object.entries(attributes ?? {})) {
          button.setAttribute(name, value)
        }
        button.addEventListener('click', (event) => {
          event.stopPropagation()
          if (button.disabled === true) return
          onClick()
        })
        return button
      }

      function selectedIdsOf(state) {
        if (Array.isArray(state.selectedIds) && state.selectedIds.length > 0) {
          return state.selectedIds
        }
        return state.selectedId === null || state.selectedId === undefined
          ? []
          : [state.selectedId]
      }

      async function runAction(name, ...args) {
        const action = actions[name]
        if (typeof action !== 'function') {
          notify(t('cad3d.browser.the-current-host-lacks-panel-capability-for'), 'error')
          return null
        }
        try {
          const result = await action(...args)
          if (isRecord(result) && result.ok === false) {
            notify(
              typeof result.message === 'string' && result.message !== ''
                ? result.message
                : t('cad3d.browser.operation-failed'),
              'error',
            )
          }
          return result
        } catch (error) {
          notify(error instanceof Error ? error.message : String(error), 'error')
          return null
        }
      }

      async function setObjectVisible(object, next) {
        const result = await session.update(object.id, { style: { visible: next } })
        if (!result.ok) notify(result.message, 'error')
      }

      async function setObjectLocked(object, next) {
        const result = await session.update(object.id, { style: { locked: next } })
        if (!result.ok) notify(result.message, 'error')
        if (next === true) clearSelectionOnLayer(null, object.id)
      }

      /** 锁定后清掉落在锁定对象上的选择（与右栏旧行为一致）。 */
      function clearSelectionOnLayer(layerId, objectId) {
        const state = session.getState()
        const selected = selectedIdsOf(state)
        if (selected.length === 0) return
        const hit = selected.some((id) => {
          if (objectId !== null && id === objectId) return true
          if (layerId === null) return false
          const object = findObject(state.document, id)
          return object?.layerId === layerId
        })
        if (hit) session.select(null)
      }

      async function renameObject(object) {
        if (prompt === null) {
          notify(t('cad3d.browser.the-current-host-has-no-rename-dialog-capability'), 'error')
          return
        }
        const currentName = objectNameOf(object)
        const value = await prompt({
          title: t('cad3d.browser.rename-object'),
          label: t('cad3d.panel.name'),
          message: t('cad3d.browser.display-name-for-object-p0-the-id-is-unchanged', { p0: object.id }),
          value: currentName,
          confirmLabel: t('cad3d.browser.rename'),
          validate: (text) => {
            const trimmed = String(text ?? '').trim()
            if (trimmed.length > 64) return t('cad3d.browser.name-is-at-most-64-characters')
            if (/[\u0000-\u001f]/.test(trimmed)) return t('cad3d.browser.name-cannot-contain-control-characters')
            return null
          },
        })
        if (value === null || value === undefined) return
        const name = String(value).trim()
        const result = await session.update(object.id, { style: { name } })
        if (!result.ok) {
          notify(result.message, 'error')
          return
        }
        notify(name === '' ? t('cad3d.browser.cleared-the-name-of-object-p0', { p0: object.id }) : t('cad3d.browser.renamed-p0', { p0: name }), 'info')
      }

      async function deleteObject(object) {
        const result = await session.remove(object.id)
        if (!result.ok) notify(result.message, 'error')
        else notify(t('cad3d.index.deleted-p0', { p0: object.id }), 'info')
      }

      function ensureSelected(id) {
        const state = session.getState()
        if (selectedIdsOf(state).includes(id)) return
        session.select(id)
      }

      /* ── 右键菜单 ─────────────────────────────────────────── */
      function closeMenu() {
        if (activeMenu === null) return
        activeMenu.remove()
        activeMenu = null
        doc.removeEventListener('mousedown', onMenuOutside, true)
        doc.removeEventListener('keydown', onMenuKeyDown, true)
      }

      function onMenuOutside(event) {
        if (activeMenu === null) return
        if (event.target instanceof Node && activeMenu.contains(event.target)) return
        closeMenu()
      }

      function onMenuKeyDown(event) {
        if (event.key === 'Escape') {
          event.preventDefault?.()
          closeMenu()
        }
      }

      function openMenu(event, object) {
        closeMenu()
        ensureSelected(object.id)
        const menu = doc.createElement('div')
        menu.className = 'bio-browser-menu'
        menu.setAttribute('data-role', 'browser-context-menu')
        menu.style.setProperty('left', `${event.clientX}px`)
        menu.style.setProperty('top', `${event.clientY}px`)
        const effective = effectiveGeoStyle(session.getState().document, object)
        const items = [
          ['rename', t('cad3d.browser.rename-2')],
          ['hide', t('cad3d.index.hidden-2')],
          ['isolate', t('cad3d.panel.isolated')],
          ['lock', effective.locked ? t('cad3d.browser.unlock') : t('cad3d.panel.locked')],
          ['move-layer', t('cad3d.command.geo.assign-layer.title')],
          ['group', t('cad3d.browser.group')],
          ['delete', t('cad3d.dialog.delete')],
        ]
        for (const [key, label] of items) {
          const item = doc.createElement('button')
          item.type = 'button'
          item.className = 'bio-browser-menu-item'
          if (key === 'delete') item.classList.add('is-danger')
          item.setAttribute('data-browser-menu-action', key)
          item.textContent = label
          item.addEventListener('click', () => {
            closeMenu()
            void handleMenuAction(key, object)
          })
          menu.append(item)
        }
        doc.body.append(menu)
        activeMenu = menu
        doc.addEventListener('mousedown', onMenuOutside, true)
        doc.addEventListener('keydown', onMenuKeyDown, true)
        // 贴边时避免菜单出界：读到实际尺寸后用视口夹取（不写内联属性）。
        const rect = menu.getBoundingClientRect?.()
        if (rect !== undefined && rect !== null) {
          const maxX = Math.max(0, (globalThis.innerWidth ?? rect.right) - rect.width - 4)
          const maxY = Math.max(0, (globalThis.innerHeight ?? rect.bottom) - rect.height - 4)
          menu.style.setProperty('left', `${Math.min(event.clientX, maxX)}px`)
          menu.style.setProperty('top', `${Math.min(event.clientY, maxY)}px`)
        }
      }

      async function handleMenuAction(key, object) {
        if (key === 'rename') return renameObject(object)
        if (key === 'hide') return runAction('hideObjects', [object.id])
        if (key === 'isolate') return runAction('isolateObjects', [object.id])
        if (key === 'lock') {
          const effective = effectiveGeoStyle(session.getState().document, object)
          return setObjectLocked(object, !effective.locked)
        }
        if (key === 'move-layer') {
          ensureSelected(object.id)
          return runAction('assignSelected')
        }
        if (key === 'group') {
          ensureSelected(object.id)
          return runAction('groupSelected')
        }
        if (key === 'delete') return deleteObject(object)
      }

      /* ── 模型页签 ─────────────────────────────────────────── */

      /**
       * 对象行。
       *
       * `selectedIds` 是**当前选中集合**（Set）；虚拟列表按需创建行时必须
       * 用它判断高亮——旧实现用 `visibleIds`（筛选后全部对象）当选中集合，
       * 结果首屏所有行都画成选中（要靠 `updateSelectionStyles` 事后纠正，
       * 而滚进窗口的新行等不到那次纠正）。
       */
      function makeObjectRow(state, object, visibleIds, selectedIds) {
        const effective = effectiveGeoStyle(state.document, object)
        const objectStyle = isRecord(object.style) ? object.style : {}
        const objectLevelVisible = objectStyle.visible !== false
        const objectLevelLocked = objectStyle.locked === true
        const hidden = effective.visible !== true
        const locked = effective.locked === true
        const kindLabel = objectKindLabelOf(object.kind)

        const row = doc.createElement('div')
        row.className = 'bio-browser-object'
        row.setAttribute('role', 'button')
        row.setAttribute('tabindex', '0')
        row.setAttribute('data-geo-object', '')
        row.setAttribute('data-geo-id', object.id)
        row.setAttribute('data-geo-kind', object.kind)
        row.setAttribute('data-geo-kind-label', kindLabel)
        row.setAttribute('data-browser-object', '')
        row.draggable = true
        row.title = `${object.id} · ${kindLabel}${hidden ? t('cad3d.browser.hidden') : ''}${locked ? t('cad3d.browser.locked') : ''}`
        if (hidden) row.classList.add('is-hidden-row')
        if (locked) row.classList.add('is-locked-row')
        const selected =
          selectedIds instanceof Set ? selectedIds : new Set(selectedIdsOf(state))
        if (selected.has(object.id)) {
          row.classList.add('is-selected')
          if (state.selectedId === object.id) row.setAttribute('aria-current', 'true')
        }

        const eye = iconButton(
          'bio-browser-object-toggle',
          objectLevelVisible ? '◉' : '○',
          objectLevelVisible ? t('cad3d.browser.hide-object') : t('cad3d.browser.show-object'),
          {
            'data-object-toggle': 'visible',
            'data-object-id': object.id,
            'aria-pressed': objectLevelVisible ? 'true' : 'false',
          },
          () => void setObjectVisible(object, !objectLevelVisible),
        )
        const lock = iconButton(
          'bio-browser-object-toggle',
          objectLevelLocked ? '🔒' : '🔓',
          objectLevelLocked ? t('cad3d.browser.unlock-object') : t('cad3d.browser.lock-object'),
          {
            'data-object-toggle': 'lock',
            'data-object-id': object.id,
            'aria-pressed': objectLevelLocked ? 'true' : 'false',
          },
          () => void setObjectLocked(object, !objectLevelLocked),
        )
        const icon = doc.createElement('span')
        icon.className = 'bio-browser-object-icon'
        icon.textContent = ROW_ICONS[object.kind] ?? '◇'
        icon.setAttribute('aria-hidden', 'true')
        const label = doc.createElement('span')
        label.className = 'bio-browser-object-label'
        setText(label, objectLabelOf(object))
        const kind = doc.createElement('span')
        kind.className = 'bio-browser-object-kind'
        setText(kind, kindLabel)
        row.append(eye, lock, icon, label, kind)
        const name = objectNameOf(object)
        if (name !== '') {
          const nameEl = doc.createElement('span')
          nameEl.className = 'bio-browser-object-name'
          setText(nameEl, name)
          row.append(nameEl)
        }

        row.addEventListener('click', (event) => {
          const control = event.target?.closest?.('[data-object-toggle]')
          if (control !== null && control !== undefined) return
          handleRowSelect(event, object.id, visibleIds)
        })
        row.addEventListener('dblclick', () => void renameObject(object))
        row.addEventListener('contextmenu', (event) => {
          event.preventDefault()
          openMenu(event, object)
        })
        row.addEventListener('dragstart', (event) => {
          draggedId = object.id
          event.dataTransfer?.setData?.('text/plain', object.id)
          if (event.dataTransfer !== null && event.dataTransfer !== undefined) {
            event.dataTransfer.effectAllowed = 'move'
          }
          row.classList.add('is-dragging')
        })
        row.addEventListener('dragend', () => {
          draggedId = null
          row.classList.remove('is-dragging')
        })
        return row
      }

      function handleRowSelect(event, id, visibleIds) {
        const state = session.getState()
        if (event.ctrlKey === true || event.metaKey === true) {
          if (typeof session.toggleSelect === 'function') session.toggleSelect(id)
          else session.select(id)
          anchorId = id
          return
        }
        if (event.shiftKey === true && anchorId !== null) {
          const from = visibleIds.indexOf(anchorId)
          const to = visibleIds.indexOf(id)
          if (from >= 0 && to >= 0) {
            const start = Math.min(from, to)
            const end = Math.max(from, to)
            session.selectMany(visibleIds.slice(start, end + 1))
            return
          }
        }
        session.select(id)
        anchorId = id
      }

      function makeLayerHead(group) {
        const headRow = doc.createElement('div')
        headRow.className = 'bio-browser-layer-head'
        headRow.setAttribute('data-browser-layer-group', group.id)
        headRow.setAttribute('data-geo-layer', '')
        headRow.setAttribute('data-geo-layer-id', group.id)
        headRow.setAttribute('data-geo-layer-name', group.name)
        headRow.setAttribute('data-geo-layer-drop', group.id)
        headRow.title = t('cad3d.browser.drag-objects-here-to-change-layer-click-to')
        if (group.current) {
          headRow.classList.add('is-current')
          headRow.setAttribute('aria-current', 'true')
        }
        const collapsed = collapsedLayers.has(group.id)
        const swatch = makeLayerSwatch(doc, ui, group.color ?? '', group.name ?? group.id)
        const arrow = doc.createElement('span')
        arrow.className = 'bio-browser-layer-count'
        setText(arrow, collapsed ? '▸' : '▾')
        const name = doc.createElement('span')
        name.className = 'bio-browser-layer-name'
        setText(name, group.name)
        const count = doc.createElement('span')
        count.className = 'bio-browser-layer-count'
        count.setAttribute('data-geo-layer-count', '')
        setText(count, `${group.objects.length}`)
        headRow.append(arrow, swatch, name, count)
        if (group.current) {
          const badge = doc.createElement('span')
          badge.className = 'bio-geo-layer-badge'
          badge.setAttribute('data-geo-layer-current', '')
          setText(badge, t('cad3d.dialog.current'))
          headRow.append(badge)
        }
        const layerLike = {
          id: group.id,
          name: group.name,
          visible: group.visible,
          locked: group.locked,
          current: group.current,
          color: group.color,
          count: group.objects.length,
        }
        headRow.append(makeLayerControls(layerLike, true, headRow))
        headRow.addEventListener('click', (event) => {
          const control = event.target?.closest?.('[data-layer-toggle],[data-layer-action]')
          if (control !== null && control !== undefined) return
          if (collapsedLayers.has(group.id)) collapsedLayers.delete(group.id)
          else collapsedLayers.add(group.id)
          render()
        })
        headRow.addEventListener('dblclick', (event) => {
          const control = event.target?.closest?.('[data-layer-toggle],[data-layer-action]')
          if (control !== null && control !== undefined) return
          startLayerRename(layerLike, headRow)
        })
        headRow.addEventListener('dragover', (event) => {
          if (draggedId === null) return
          event.preventDefault()
          if (event.dataTransfer !== null && event.dataTransfer !== undefined) {
            event.dataTransfer.dropEffect = 'move'
          }
          headRow.classList.add('is-drop-target')
        })
        headRow.addEventListener('dragleave', () => {
          headRow.classList.remove('is-drop-target')
        })
        headRow.addEventListener('drop', (event) => {
          event.preventDefault()
          headRow.classList.remove('is-drop-target')
          const id = draggedId ?? event.dataTransfer?.getData?.('text/plain') ?? ''
          draggedId = null
          if (typeof id !== 'string' || id === '') return
          void assignObjectLayer(id, group.id, group.name)
        })
        return headRow
      }

      async function assignObjectLayer(objectId, layerId, layerName) {
        if (typeof session.assignLayer !== 'function') {
          notify(t('cad3d.browser.geometry-session-is-not-ready-objects-cannot-be'), 'error')
          return
        }
        const result = await session.assignLayer([objectId], layerId)
        if (!result.ok) notify(result.message, 'error')
        else notify(t('cad3d.browser.moved-p0-to-layer-p1', { p0: objectId, p1: layerName }), 'info')
      }

      /* ── P312：实体 / SDF 分区（模型树） ─────────────────── */

      function makeSolidRow(body) {
        const bodyId = String(body.bodyId)
        const row = doc.createElement('div')
        row.className = 'bio-browser-object bio-browser-external'
        row.setAttribute('role', 'button')
        row.setAttribute('tabindex', '0')
        row.setAttribute('data-browser-solid', '')
        row.setAttribute('data-solid-body-id', bodyId)
        row.title = t('cad3d.browser.n-3d-body-p0', { p0: bodyId })
        const solidState = solidSession === null ? null : solidSession.getState()
        const selected = Array.isArray(solidState?.selectedBodyIds)
          ? solidState.selectedBodyIds.map(String).includes(bodyId)
          : false
        if (selected) {
          row.classList.add('is-selected')
          row.setAttribute('aria-current', 'true')
        }
        const visible = body.visible !== false
        const eye = iconButton(
          'bio-browser-object-toggle',
          visible ? '◉' : '○',
          visible ? t('cad3d.browser.hide-body') : t('cad3d.browser.show-body'),
          {
            'data-solid-toggle': 'visible',
            'data-solid-body-id': bodyId,
            'aria-pressed': visible ? 'true' : 'false',
          },
          () => {
            const result = solidSession?.setBodyVisible?.(body.bodyId, !visible)
            if (result?.ok === false) notify(result.message, 'error')
          },
        )
        const icon = doc.createElement('span')
        icon.className = 'bio-browser-object-icon'
        icon.textContent = '⬢'
        icon.setAttribute('aria-hidden', 'true')
        const label = doc.createElement('span')
        label.className = 'bio-browser-object-label'
        setText(label, bodyId)
        const kind = doc.createElement('span')
        kind.className = 'bio-browser-object-kind'
        setText(kind, t('cad3d.ribbon.tab.solid'))
        const count = doc.createElement('span')
        count.className = 'bio-browser-object-count'
        setText(
          count,
          Number.isInteger(body.triangleCount) ? t('cad3d.dialog.p0-triangles-2', { p0: body.triangleCount }) : '',
        )
        row.append(eye, icon, label, kind, count)
        row.addEventListener('click', (event) => {
          const control = event.target?.closest?.('[data-solid-toggle]')
          if (control !== null && control !== undefined) return
          const additive = event.ctrlKey === true || event.metaKey === true
          const result = additive
            ? solidSession?.toggleBodySelection?.(body.bodyId)
            : solidSession?.selectBody?.(body.bodyId)
          if (result?.ok === false) notify(result.message, 'error')
          if (session.getState().selectedIds.length > 0) session.select(null)
          if (sdfSession !== null && sdfSession.getState().selectedId !== null) {
            sdfSession.select(null)
          }
        })
        return row
      }

      function makeSdfRow(object) {
        const row = doc.createElement('div')
        row.className = 'bio-browser-object bio-browser-external'
        row.setAttribute('role', 'button')
        row.setAttribute('tabindex', '0')
        row.setAttribute('data-browser-sdf', '')
        row.setAttribute('data-sdf-object-id', object.id)
        row.title = t('cad3d.browser.sdf-object-p0-client-session-not-written-to-the', { p0: object.id })
        const sdfState = sdfSession === null ? null : sdfSession.getState()
        if (sdfState?.selectedId === object.id) {
          row.classList.add('is-selected')
          row.setAttribute('aria-current', 'true')
        }
        const visible = object.visible !== false
        const eye = iconButton(
          'bio-browser-object-toggle',
          visible ? '◉' : '○',
          visible ? t('cad3d.browser.hide-sdf-object') : t('cad3d.browser.show-sdf-object'),
          {
            'data-sdf-toggle': 'visible',
            'data-sdf-object-id': object.id,
            'aria-pressed': visible ? 'true' : 'false',
          },
          () => {
            const result = sdfSession?.setVisible?.(object.id, !visible)
            if (result?.ok === false) notify(result.message, 'error')
          },
        )
        const icon = doc.createElement('span')
        icon.className = 'bio-browser-object-icon'
        icon.textContent = '◍'
        icon.setAttribute('aria-hidden', 'true')
        const label = doc.createElement('span')
        label.className = 'bio-browser-object-label'
        setText(label, object.id)
        const kind = doc.createElement('span')
        kind.className = 'bio-browser-object-kind'
        setText(kind, 'SDF')
        row.append(eye, icon, label, kind)
        row.addEventListener('click', async (event) => {
          const control = event.target?.closest?.('[data-sdf-toggle]')
          if (control !== null && control !== undefined) return
          const selected = sdfSession?.select?.(object.id)
          if (selected?.ok === false) {
            notify(selected.message, 'error')
            return
          }
          if (session.getState().selectedIds.length > 0) session.select(null)
          if (solidSession !== null && solidSession.getState().selectedBodyIds.length > 0) {
            solidSession.selectBody(null)
          }
          // 选中 SDF 但没有它的预览网格时，明确告诉用户怎么让它可操作，
          // 不显示一个“拖不动”的 Gumball。
          const state = sdfSession.getState()
          if (state.preview === null || state.preview.objectId !== object.id) {
            const preview = await sdfSession.preview()
            if (preview?.ok !== true) {
              notify(
                t('cad3d.browser.sdf-object-p0-is-selected-but-preview-is', { p0: object.id }) +
                  `${preview?.message ?? t('cad3d.browser.the-kernel-returned-no-mesh')}。` +
                  t('cad3d.browser.window-selection-dragging-is-unavailable'),
                'warn',
              )
            }
          }
        })
        return row
      }

      /**
       * 模型树底部的「实体 / SDF」两个分区。
       *
       * 它们不是文档对象，所以不参与按图层分组；空时整段不画（不占空行）。
       * 搜索时按 id/名称过滤；可见性过滤同样生效（隐藏的实体/SDF 行仍保留，
       * 否则用户没有办法把它们再显示出来）。
       */
      function renderExternalSections() {
        if (solidSession !== null) {
          const bodies = Array.isArray(solidSession.getState().bodies)
            ? solidSession.getState().bodies
            : []
          const rows = bodies.filter((body) => {
            const id = String(body.bodyId)
            if (visibilityFilter === 'hidden' && body.visible !== false) return false
            if (visibilityFilter === 'visible' && body.visible === false) return false
            if (search !== '' && !id.toLowerCase().includes(search.toLowerCase())) return false
            return true
          })
          if (rows.length > 0) {
            const head = doc.createElement('div')
            head.className = 'bio-browser-external-head'
            head.setAttribute('data-browser-section', 'solid')
            setText(head, t('cad3d.browser.n-3d-bodies-p0', { p0: rows.length }))
            body.append(head)
            for (const row of rows) body.append(makeSolidRow(row))
          }
        }
        if (sdfSession !== null) {
          const objects = Array.isArray(sdfSession.getState().objects)
            ? sdfSession.getState().objects
            : []
          const rows = objects.filter((object) => {
            if (visibilityFilter === 'hidden' && object.visible !== false) return false
            if (visibilityFilter === 'visible' && object.visible === false) return false
            if (search !== '' && !String(object.name ?? object.id).toLowerCase().includes(search.toLowerCase())) {
              return false
            }
            return true
          })
          if (rows.length > 0) {
            const head = doc.createElement('div')
            head.className = 'bio-browser-external-head'
            head.setAttribute('data-browser-section', 'sdf')
            setText(head, `SDF · ${rows.length}`)
            body.append(head)
            for (const row of rows) body.append(makeSdfRow(row))
          }
        }
      }

      /**
       * 图层行缓存：左栏每次会话 emit 都重绘，但只有文档快照换代时图层行
       * 才会变——按 document 引用缓存一份派生行，选中/忙闲等 emit 不再重复
       * 统计。`layerRowsWithCounts` 一次遍历对象算完各层对象数（311 层 ×
       * 6700 对象实测比逐层 filter 快一个数量级）。
       */
      let layerRowsDocument = null
      let layerRowsCache = null
      function currentLayerRows(document) {
        if (document === layerRowsDocument && layerRowsCache !== null) return layerRowsCache
        layerRowsDocument = document
        layerRowsCache = layerRowsWithCounts(document)
        return layerRowsCache
      }

      /**
       * 模型树派生数据缓存（过滤后的对象、按图层分组、可见 id 列表）。
       *
       * 与图层行同理：这些只取决于文档快照 + 搜索/筛选；页签来回切、选中变化
       * 时会重绘，但不该每次重新过滤/分组 6700 个对象（实测 311 层文档一次
       * 要 ~100ms）。缓存键包含全部影响结果的视图状态。
       */
      let modelDataDocument = null
      let modelDataKey = null
      let modelDataCache = null
      function currentModelData(state) {
        const filtering =
          search !== '' || visibilityFilter !== 'all' || lockedFilter !== 'all'
        const key = `${search}\u0000${visibilityFilter}\u0000${lockedFilter}\u0000${filtering ? 1 : 0}`
        if (state.document === modelDataDocument && key === modelDataKey && modelDataCache !== null) {
          return modelDataCache
        }
        const objects = filterBrowserObjects(state.document, {
          search,
          visibility: visibilityFilter,
          locked: lockedFilter,
        })
        const groups = groupBrowserObjectsByLayer(state.document, objects, {
          includeEmpty: !filtering,
        })
        modelDataCache = {
          filtering,
          objects,
          groups,
          visibleIds: objects.map((object) => object.id),
        }
        modelDataDocument = state.document
        modelDataKey = key
        return modelDataCache
      }

      function renderModelTab(state) {
        const toolbar = doc.createElement('div')
        toolbar.className = 'bio-browser-toolbar'
        const searchBox =
          ui !== null && typeof ui.SearchBox === 'function'
            ? ui.SearchBox({
                value: search,
                placeholder: t('cad3d.browser.search-id-name-type'),
                ariaLabel: t('cad3d.browser.search-objects'),
                onInput: (value) => {
                  search = value
                  searchCaret = searchInput.selectionStart ?? value.length
                  modelLimit = MODEL_PAGE_SIZE
                  anchorId = null
                  render()
                },
              })
            : null
        const searchInput =
          searchBox !== null
            ? searchBox.input
            : doc.createElement('input')
        if (searchBox === null) {
          searchInput.type = 'search'
          searchInput.className = 'bio-browser-search'
          searchInput.placeholder = t('cad3d.browser.search-id-name-type')
          searchInput.value = search
          searchInput.addEventListener('input', () => {
            search = searchInput.value
            searchCaret = searchInput.selectionStart ?? search.length
            modelLimit = MODEL_PAGE_SIZE
            anchorId = null
            render()
          })
        }
        searchInput.setAttribute('data-role', 'browser-search')
        searchInput.setAttribute('aria-label', t('cad3d.browser.search-objects'))
        searchInput.addEventListener('focus', () => {
          searchFocused = true
        })
        searchInput.addEventListener('blur', () => {
          searchFocused = false
        })
        const visibilitySelect = doc.createElement('select')
        visibilitySelect.className = 'bio-browser-filter'
        visibilitySelect.setAttribute('data-browser-filter', 'visibility')
        visibilitySelect.title = t('cad3d.browser.filter-by-visibility-includes-layer-visibility')
        for (const [value, label] of [
          ['all', t('cad3d.browser.visibility-all')],
          ['visible', t('cad3d.browser.visible-only')],
          ['hidden', t('cad3d.browser.hidden-only')],
        ]) {
          const option = doc.createElement('option')
          option.value = value
          option.textContent = label
          option.selected = visibilityFilter === value
          visibilitySelect.append(option)
        }
        visibilitySelect.addEventListener('change', () => {
          visibilityFilter = visibilitySelect.value
          modelLimit = MODEL_PAGE_SIZE
          anchorId = null
          render()
        })
        const lockedSelect = doc.createElement('select')
        lockedSelect.className = 'bio-browser-filter'
        lockedSelect.setAttribute('data-browser-filter', 'locked')
        lockedSelect.title = t('cad3d.browser.filter-by-lock-state-includes-layer-lock')
        for (const [value, label] of [
          ['all', t('cad3d.browser.lock-all')],
          ['locked', t('cad3d.browser.locked-only')],
          ['unlocked', t('cad3d.browser.unlocked-only')],
        ]) {
          const option = doc.createElement('option')
          option.value = value
          option.textContent = label
          option.selected = lockedFilter === value
          lockedSelect.append(option)
        }
        lockedSelect.addEventListener('change', () => {
          lockedFilter = lockedSelect.value
          modelLimit = MODEL_PAGE_SIZE
          anchorId = null
          render()
        })
        const countEl = doc.createElement('span')
        countEl.className = 'bio-browser-count'
        countEl.setAttribute('data-role', 'browser-count')
        toolbar.append(searchBox !== null ? searchBox.element : searchInput, visibilitySelect, lockedSelect, countEl)

        // 默认（无搜索/筛选）把空图层也画出来：模型树就是“按图层分组的对象
        // 树”，空图层也是一层；验收脚本按 `[data-geo-layer-id]` 找行（P171）。
        const { filtering, objects, groups, visibleIds } = currentModelData(state)
        countEl.textContent = t('cad3d.panel.p0-objects', { p0: objects.length })
        body.append(toolbar)

        const selectedNow = new Set(selectedIdsOf(state))
        // P5：图层头 + 对象行先扁平成"一维行表"，虚拟列表只按 index 取行。
        // 展开/折叠、分页语义与旧循环一致（见 flattenModelRows）。
        const { rows, objectCount } = flattenModelRows(groups, {
          collapsed: collapsedLayers,
          modelLimit,
        })
        if (rows.length >= VIRTUAL_THRESHOLD) {
          activeVirtualList = createVirtualRows({
            doc,
            scrollHost: body,
            parent: body,
            count: rows.length,
            rowHeight,
            // 模型树行之间没有间距：行距 = 行高。
            rowPitch: rowHeight,
            overscan: VIRTUAL_OVERSCAN,
            viewportHeight: virtualViewportHeight,
            renderRow: (index) => {
              const row = rows[index]
              if (row.kind === 'layer') return makeLayerHead(row.group)
              // 行按需创建时读当前选中态：render 的快路径不会重建列表，
              // 但滚动会让此前未渲染的行进窗。
              const current = session.getState()
              return makeObjectRow(
                current,
                row.object,
                visibleIds,
                new Set(selectedIdsOf(current)),
              )
            },
          })
        } else {
          for (const row of rows) {
            if (row.kind === 'layer') body.append(makeLayerHead(row.group))
            else body.append(makeObjectRow(state, row.object, visibleIds, selectedNow))
          }
        }

        renderExternalSections()
        if (objects.length === 0) {
          const empty = doc.createElement('p')
          empty.className = 'bio-browser-empty'
          setText(
            empty,
            filtering
              ? t('cad3d.browser.no-matching-objects-clear-the-search-or-relax')
              : t('cad3d.browser.the-document-has-no-geometry-objects-yet-use'),
          )
          body.append(empty)
        }
        if (objectCount < objects.length) {
          const more = doc.createElement('button')
          more.type = 'button'
          more.className = 'bio-browser-more'
          more.setAttribute('data-role', 'browser-more')
          setText(more, t('cad3d.browser.show-more-p0-p1-shown-click-to-load-the-next', { p0: objectCount, p1: objects.length }))
          more.addEventListener('click', () => {
            modelLimit += MODEL_PAGE_SIZE
            render()
          })
          body.append(more)
        }
        if (searchFocused) {
          searchInput.focus()
          searchInput.setSelectionRange(searchCaret, searchCaret)
        }
      }

      /* ── 图层页签 ─────────────────────────────────────────── */

      function renderLayersTab(state) {
        if (!state.loaded) {
          const empty = doc.createElement('p')
          empty.className = 'bio-browser-empty'
          setText(empty, t('cad3d.panel.geometry-document-not-loaded-yet'))
          body.append(empty)
          return
        }
        const section = doc.createElement('section')
        section.className = 'bio-geo-layers'
        section.setAttribute('data-role', 'geo-layers')
        const sectionHead = doc.createElement('div')
        sectionHead.className = 'bio-geo-layers-head'
        const sectionTitle = doc.createElement('span')
        sectionTitle.className = 'bio-geo-layers-title'
        setText(sectionTitle, t('cad3d.panel.layer'))
        const sectionActions = doc.createElement('div')
        sectionActions.className = 'bio-geo-layers-actions'

        const selectedCount = selectedIdsOf(state).length
        const assign = doc.createElement('button')
        assign.type = 'button'
        assign.className = 'bio-geo-layer-assign'
        assign.setAttribute('data-layer-action', 'assign')
        assign.textContent = t('cad3d.command.geo.assign-layer.title')
        assign.title =
          selectedCount === 0 ? t('cad3d.browser.select-geometry-objects-to-move-first') : t('cad3d.browser.move-p0-objects-to-another-layer', { p0: selectedCount })
        assign.disabled = selectedCount === 0
        assign.addEventListener('click', () => void runAction('assignSelected'))

        const add = doc.createElement('button')
        add.type = 'button'
        add.className = 'bio-geo-layer-add'
        add.setAttribute('data-layer-action', 'new')
        add.textContent = t('cad3d.dialog.create-2')
        add.title = t('cad3d.dialog.new-layer')
        add.addEventListener('click', () => void runAction('newLayer'))

        sectionActions.append(assign, add)
        sectionHead.append(sectionTitle, sectionActions)
        section.append(sectionHead)

        const rows = currentLayerRows(state.document)
        if (rows.length === 0) {
          const empty = doc.createElement('p')
          empty.className = 'bio-browser-empty'
          setText(empty, t('cad3d.browser.the-current-document-has-no-layer-information'))
          section.append(empty)
          body.append(section)
          appendLayerUserData(state)
          return
        }
        // 列表内容要在 section 里先占好位置，虚拟列表才能用 offsetTop 算
        // "列表顶部在滚动坐标里的原点"（它前面还有 section 头）。
        body.append(section)
        if (rows.length >= VIRTUAL_THRESHOLD && inlineLayerEdit === null) {
          // 大列表：只渲染视口 + overscan 行。图层行之间保留 1px 间距
          // （`.bio-geo-layers { gap: 1px }`），所以行距 = 行高 + 1。
          activeVirtualList = createVirtualRows({
            doc,
            scrollHost: body,
            parent: section,
            count: rows.length,
            rowHeight,
            rowPitch: rowHeight + VIRTUAL_ROW_GAP,
            overscan: VIRTUAL_OVERSCAN,
            viewportHeight: virtualViewportHeight,
            // 滚动时新进入窗口的行读**当前**会话状态：选中/当前层可能在
            // 列表创建后变过（render 的快路径只改已渲染行）。
            renderRow: (index) => makeLayerRow(session.getState(), rows[index]),
          })
          appendLayerUserData(state)
          return
        }
        // 小列表 / 行内编辑：走原路径整段渲染，像素与交互完全不变。
        // 编辑态特意不虚拟化——输入框、错误行、取色板都依赖真实行节点，
        // 万一编辑中的行滚出窗口就会被回收；编辑是低频操作，整段渲染可接受。
        for (const layer of rows) {
          section.append(makeLayerRow(state, layer))
        }
        appendLayerUserData(state)
      }

      /**
       * 文档/图层用户数据（R6，只读）。
       *
       * 图层页签是唯一同时看得到“文档属性”和“当前图层属性”的地方：文档级
       * `userStrings` 来自 3dm `ONX_Model::GetDocumentUserStrings`，图层级来自
       * `ON_Layer`。都只读——R5 没有图层/文档用户字符串写入口。
       */
      function appendLayerUserData(state) {
        const document = state?.document
        if (document === null || document === undefined) return
        const docModel = documentUserDataModel(document)
        const selectedLayerId = state.selectedLayerId
        const layer =
          typeof selectedLayerId === 'string'
            ? (Array.isArray(document.layers) ? document.layers : []).find(
                (candidate) => candidate?.id === selectedLayerId,
              )
            : undefined
        const layerModel = layerUserDataModel(layer)
        if (
          docModel.userStrings.length === 0 &&
          docModel.userData.length === 0 &&
          layerModel.userStrings.length === 0 &&
          layerModel.userData.length === 0
        ) {
          return
        }
        const root = doc.createElement('section')
        root.className = 'bio-geo-userdata'
        root.setAttribute('data-role', 'browser-userdata')
        const title = doc.createElement('p')
        title.className = 'bio-geo-userdata-title'
        setText(title, t('cad3d.panel.user-data-read-only'))
        root.append(title)

        const appendStrings = (label, rows) => {
          if (rows.length === 0) return
          const subtitle = doc.createElement('p')
          subtitle.className = 'bio-geo-userdata-hint'
          setText(subtitle, label)
          root.append(subtitle)
          const list = doc.createElement('dl')
          list.className = 'bio-geo-userdata-list'
          for (const row of rows) {
            const dt = doc.createElement('dt')
            setText(dt, row.key)
            const dd = doc.createElement('dd')
            setText(dd, row.value)
            list.append(dt, dd)
          }
          root.append(list)
        }
        appendStrings(t('cad3d.browser.document-user-strings-p0', { p0: docModel.userStrings.length }), docModel.userStrings)
        if (docModel.userData.length > 0) {
          const subtitle = doc.createElement('p')
          subtitle.className = 'bio-geo-userdata-hint'
          setText(subtitle, t('cad3d.browser.document-opaque-user-data-p0', { p0: docModel.userData.length }))
          root.append(subtitle)
          for (const row of docModel.userData) {
            const list = doc.createElement('dl')
            list.className = 'bio-geo-userdata-list bio-geo-userdata-entry'
            const add = (key, value) => {
              const dt = doc.createElement('dt')
              setText(dt, key)
              const dd = doc.createElement('dd')
              setText(dd, value)
              list.append(dt, dd)
            }
            add(t('cad3d.panel.plugin-id'), row.pluginId)
            if (row.className !== '') add(t('cad3d.panel.class-name'), row.className)
            if (row.classId !== '') add(t('cad3d.panel.class-id'), row.classId)
            add(t('cad3d.panel.size'), userDataSizeText(row))
            root.append(list)
          }
        }
        if (layer !== undefined) {
          appendStrings(
            t('cad3d.browser.current-layer-p0-user-strings-p1', { p0: typeof layer.name === 'string' ? layer.name : layer.id, p1: layerModel.userStrings.length }),
            layerModel.userStrings,
          )
        } else {
          const hint = doc.createElement('p')
          hint.className = 'bio-geo-userdata-hint'
          setText(hint, t('cad3d.browser.select-a-layer-to-view-its-user-strings'))
          root.append(hint)
        }
        body.append(root)
      }

      async function applyLayerPatch(layer, patch) {
        if (typeof session.updateLayer !== 'function') {
          notify(t('cad3d.browser.geometry-session-is-not-ready-layers-cannot-be'), 'error')
          return
        }
        const result = await session.updateLayer(layer.id, patch)
        if (!result.ok) {
          notify(result.message, 'error')
          return
        }
        if (patch.locked === true) clearSelectionOnLayer(layer.id, null)
      }

      async function makeCurrent(layer) {
        if (typeof session.setCurrentLayer !== 'function') {
          notify(t('cad3d.browser.geometry-session-is-not-ready-the-current-layer'), 'error')
          return
        }
        const result = await session.setCurrentLayer(layer.id)
        if (!result.ok) notify(result.message, 'error')
      }

      /**
       * P312/P316：图层名/颜色内联编辑（不弹对话框）。
       *
       * 左栏会随会话 emit 整体重绘（选中、忙闲、实体状态都会触发）；如果编辑
       * 框只挂在 DOM 上，下一次 render 就会把它冲掉——用户看到“点一下闪一下”。
       * 所以编辑态放在 `inlineLayerEdit`，每次 render 后由 `applyInlineEdit`
       * 原位重建输入框/色板，并把已输入内容、光标与滚动位置恢复。
       *
       * 校验失败**不写文档**：错误显示在行下（`data-layer-inline-error`），
       * 输入框留在原地（不重绘、不关编辑态），用户改完可直接再提交。
       */
      function showInlineLayerError(edit, message) {
        edit.error = message
        const rowEl = body.querySelector(`[data-geo-layer-id="${edit.layerId}"]`)
        if (rowEl === null) return
        let errorEl = body.querySelector('[data-layer-inline-error]')
        if (errorEl === null) {
          errorEl = doc.createElement('p')
          errorEl.className = 'bio-browser-layer-error'
          errorEl.setAttribute('data-layer-inline-error', edit.layerId)
          rowEl.after(errorEl)
        }
        errorEl.hidden = false
        errorEl.textContent = message
        const input = rowEl.querySelector('.bio-geo-layer-name-input')
        if (input !== null) input.classList.add('is-invalid')
      }

      /** 结束行内编辑并重绘一次（成功/取消/外点关闭共用）。 */
      function endInlineEdit() {
        inlineLayerEdit = null
        inlineEditRendered = false
        render()
      }

      function startLayerRename(layer, rowEl) {
        if (rowEl === null || rowEl === undefined) return
        inlineEditRendered = false
        inlineLayerEdit = {
          kind: 'name',
          layerId: layer.id,
          draft: layer.name,
          original: layer.name,
          error: null,
          selectionStart: 0,
          selectionEnd: layer.name.length,
        }
        render()
      }

      function startLayerColor(layer, rowEl) {
        if (rowEl === null || rowEl === undefined) return
        if (typeof session.updateLayer !== 'function') {
          notify(t('cad3d.browser.geometry-session-is-not-ready-the-layer-color'), 'error')
          return
        }
        if (inlineLayerEdit !== null && inlineLayerEdit.kind === 'color' && inlineLayerEdit.layerId === layer.id) {
          endInlineEdit()
          return
        }
        inlineEditRendered = false
        inlineLayerEdit = { kind: 'color', layerId: layer.id, error: null }
        render()
      }

      /** 重绘后把行内编辑框/色板放回对应图层行；提交/取消后清掉编辑态。 */
      function applyInlineEdit() {
        const edit = inlineLayerEdit
        if (edit === null) return
        const rowEl = body.querySelector(`[data-geo-layer-id="${edit.layerId}"]`)
        if (rowEl === null) {
          inlineLayerEdit = null
          inlineEditRendered = false
          return
        }
        const doc2 = doc
        if (edit.kind === 'name') {
          const nameEl = rowEl.querySelector('.bio-geo-layer-name')
          if (nameEl === null) {
            inlineLayerEdit = null
            inlineEditRendered = false
            return
          }
          const input = doc2.createElement('input')
          input.type = 'text'
          input.className = 'bio-geo-layer-name-input'
          input.value = edit.draft
          input.setAttribute('data-layer-inline-name', edit.layerId)
          if (edit.error !== null) input.classList.add('is-invalid')
          nameEl.replaceWith(input)
          if (edit.error !== null) {
            const errorEl = doc2.createElement('p')
            errorEl.className = 'bio-browser-layer-error'
            errorEl.setAttribute('data-layer-inline-error', edit.layerId)
            errorEl.textContent = edit.error
            rowEl.after(errorEl)
          }
          input.addEventListener('input', () => {
            edit.draft = input.value
            edit.selectionStart = input.selectionStart
            edit.selectionEnd = input.selectionEnd
          })
          input.addEventListener('keydown', (event) => {
            event.stopPropagation()
            if (event.key === 'Enter') {
              event.preventDefault()
              void commitInlineName(input.value)
            } else if (event.key === 'Escape') {
              event.preventDefault()
              endInlineEdit()
            }
          })
          input.addEventListener('blur', () => void commitInlineName(input.value))
          input.focus()
          const start = Math.min(edit.selectionStart ?? 0, input.value.length)
          const end = Math.min(edit.selectionEnd ?? input.value.length, input.value.length)
          try {
            input.setSelectionRange(start, end)
          } catch {
            // 旧环境不支持 setSelectionRange；不影响提交。
          }
          return
        }
        const existing = rowEl.querySelector('[data-layer-palette]')
        if (existing !== null) return
        const palette = doc2.createElement('div')
        palette.className = 'bio-geo-layer-palette'
        palette.setAttribute('data-layer-palette', '')
        palette.setAttribute('data-layer-palette-layer', edit.layerId)
        const layer = currentLayerRows(session.getState().document).find((row) => row.id === edit.layerId)
        const style = globalThis.getComputedStyle?.(root)
        const token = (name) => style?.getPropertyValue(name)?.trim() ?? ''
        const presets = [
          ['--bio-accent', t('cad3d.browser.accent')],
          ['--bio-ok', t('cad3d.browser.green')],
          ['--bio-warn', t('cad3d.browser.yellow')],
          ['--bio-error', t('cad3d.browser.red')],
          ['--bio-text-dim', t('cad3d.browser.dark-gray')],
          ['--bio-muted', t('cad3d.browser.gray')],
        ]
        for (const [name, label] of presets) {
          const color = token(name)
          if (color === '') continue
          const option = doc2.createElement('button')
          option.type = 'button'
          option.className = 'bio-geo-palette-swatch'
          option.title = label
          option.setAttribute('aria-label', `${label}（${color}）`)
          option.style.setProperty('--bio-swatch-color', color)
          option.addEventListener('click', () => void commitInlineColor(edit, color))
          palette.append(option)
        }
        const label = doc2.createElement('span')
        label.className = 'bio-geo-palette-label'
        label.textContent = t('cad3d.browser.custom-color')
        const input = doc2.createElement('input')
        input.type = 'color'
        input.className = 'bio-geo-layer-color-input'
        input.setAttribute('data-layer-inline-color', edit.layerId)
        const fallback =
          typeof layer?.color === 'string' && layer.color !== ''
            ? layer.color
            : token('--bio-accent')
        if (/^#[0-9a-fA-F]{6}$/.test(fallback)) input.value = fallback
        input.title = t('cad3d.browser.choose-a-layer-color-applies-immediately-one')
        input.addEventListener('keydown', (event) => {
          event.stopPropagation()
          if (event.key === 'Escape') {
            event.preventDefault()
            endInlineEdit()
          }
        })
        input.addEventListener('change', () => void commitInlineColor(edit, input.value))
        palette.append(label, input)
        rowEl.append(palette)
        if (edit.error !== null) showInlineLayerError(edit, edit.error)
        palette.focus?.()
      }

      async function commitInlineColor(edit, color) {
        if (inlineLayerEdit === null) return
        const value = typeof color === 'string' ? color.trim() : ''
        if (!/^#[0-9a-fA-F]{6}$/.test(value)) {
          showInlineLayerError(edit, '图层颜色需要 #rrggbb 格式')
          return
        }
        const result = await session.updateLayer(edit.layerId, { color: value })
        if (result?.ok !== true) {
          showInlineLayerError(edit, result?.message ?? '修改图层颜色失败')
          return
        }
        endInlineEdit()
      }

      async function commitInlineName(value) {
        const edit = inlineLayerEdit
        if (edit === null || edit.kind !== 'name') return
        const name = typeof value === 'string' ? value.trim() : ''
        if (name === '') {
          showInlineLayerError(edit, '图层名不能为空')
          return
        }
        if (name === edit.original) {
          endInlineEdit()
          return
        }
        if (name.length > 64) {
          showInlineLayerError(edit, '图层名最多 64 个字符')
          return
        }
        if (/[\u0000-\u001f\u007f]/.test(name)) {
          showInlineLayerError(edit, '图层名不能包含控制字符')
          return
        }
        // 本地先做重名预检（服务端不区分大小写）：常见输入错误不必发一条
        // 必然 400 的请求，页面也不会在控制台留下资源错误。
        const layers = Array.isArray(session.getState().document?.layers)
          ? session.getState().document.layers
          : []
        const duplicate = layers.some(
          (layer) =>
            layer?.id !== edit.layerId &&
            typeof layer?.name === 'string' &&
            layer.name.trim().toLowerCase() === name.toLowerCase(),
        )
        if (duplicate) {
          showInlineLayerError(edit, `图层名「${name}」已存在（不区分大小写）`)
          return
        }
        const result = await session.updateLayer(edit.layerId, { name })
        if (result?.ok !== true) {
          showInlineLayerError(edit, result?.message ?? '重命名图层失败')
          return
        }
        endInlineEdit()
      }

      function makeLayerRow(state, layer) {
        const rowEl = doc.createElement('div')
        rowEl.className = 'bio-geo-layer-row'
        rowEl.setAttribute('data-geo-layer', '')
        rowEl.setAttribute('data-geo-layer-id', layer.id)
        rowEl.setAttribute('data-geo-layer-name', layer.name)
        rowEl.title = t('cad3d.browser.p0-p1-p2-objects', { p0: layer.id, p1: layer.name, p2: layer.count })
        if (layer.current) {
          rowEl.classList.add('is-current')
          rowEl.setAttribute('aria-current', 'true')
        }
        if (state.selectedLayerId === layer.id) rowEl.classList.add('is-selected')
        rowEl.addEventListener('click', (event) => {
          const control = event.target?.closest?.('[data-layer-toggle],[data-layer-action]')
          if (control !== null && control !== undefined) return
          if (typeof session.selectLayer === 'function') session.selectLayer(layer.id)
          // 需求：点图层 = 选中该层对象（仍按当前选择过滤器规则）。
          const ids = layerObjectIds(state.document, layer.id)
          const allowed = filters !== null && typeof filters.get === 'function'
            ? filterIds(state.document, ids, filters.get())
            : ids
          session.selectMany(allowed)
        })
        rowEl.addEventListener('dblclick', (event) => {
          const control = event.target?.closest?.('[data-layer-toggle],[data-layer-action]')
          if (control !== null && control !== undefined) return
          startLayerRename(layer, rowEl)
        })

        const selectButton = doc.createElement('button')
        selectButton.type = 'button'
        selectButton.className = 'bio-geo-layer-select'
        selectButton.title = t('cad3d.browser.select-the-layer-and-its-objects')
        const swatch = makeLayerSwatch(doc, ui, typeof layer.color === 'string' ? layer.color : '', layer.name ?? layer.id)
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
          setText(badge, t('cad3d.dialog.current'))
          selectButton.append(badge)
        }
        rowEl.append(selectButton)

        rowEl.append(makeLayerControls(layer, false, rowEl))
        return rowEl
      }

      /**
       * 图层行/树头的行内按钮。
       *
       * `compact` 只保留模型树里最常用的四个（可见/锁定/当前/删除）：
       * 280px 左栏放不下重命名/改色两个额外按钮，完整操作在「图层」页签。
       */
      function makeLayerControls(layer, compact, rowEl) {
        const controls = doc.createElement('div')
        controls.className = 'bio-geo-layer-controls'
        const eye = iconButton(
          'bio-geo-icon-btn',
          layer.visible ? '◉' : '○',
          layer.visible ? t('cad3d.browser.hide-layer') : t('cad3d.browser.show-layer'),
          { 'data-layer-toggle': 'visible', 'aria-pressed': layer.visible ? 'true' : 'false' },
          () => void applyLayerPatch(layer, { visible: !layer.visible }),
        )
        const lock = iconButton(
          'bio-geo-icon-btn',
          layer.locked ? '🔒' : '🔓',
          layer.locked ? t('cad3d.browser.unlock-layer') : t('cad3d.browser.lock-layer'),
          { 'data-layer-toggle': 'lock', 'aria-pressed': layer.locked ? 'true' : 'false' },
          () => void applyLayerPatch(layer, { locked: !layer.locked }),
        )
        const current = iconButton('bio-geo-icon-btn', '◎', t('cad3d.command.geo.layer-current.title'), { 'data-layer-action': 'current' }, () =>
          void makeCurrent(layer),
        )
        current.disabled = layer.current === true
        controls.append(eye, lock, current)
        if (compact !== true) {
          const rename = iconButton('bio-geo-icon-btn', '✎', t('cad3d.browser.rename-layer-inline-edit'), { 'data-layer-action': 'rename' }, () =>
            startLayerRename(layer, rowEl),
          )
          const color = iconButton('bio-geo-icon-btn', '◐', t('cad3d.browser.layer-color-inline-color-picker'), { 'data-layer-action': 'color' }, () =>
            startLayerColor(layer, rowEl),
          )
          controls.append(rename, color)
        }
        const remove = iconButton('bio-geo-icon-btn', '✕', t('cad3d.dialog.delete-layer'), { 'data-layer-action': 'delete' }, () =>
          void runAction('deleteLayer', layer.id),
        )
        controls.append(remove)
        return controls
      }

      /* ── 组页签 ───────────────────────────────────────────── */

      function renderGroupsTab(state) {
        const groups = groupRows(state.document)
        const legacy = legacyGroupRows(state.document)
        const sets = selectionSetRows(state.document)
        const selected = new Set(selectedIdsOf(state))

        const head = doc.createElement('div')
        head.className = 'bio-browser-section-head'
        const title = doc.createElement('span')
        title.className = 'bio-browser-section-title'
        setText(title, t('cad3d.browser.groups-selection-sets'))
        const countEl = doc.createElement('span')
        countEl.className = 'bio-browser-count'
        countEl.setAttribute('data-role', 'browser-group-count')
        setText(
          countEl,
          t('cad3d.browser.p0-groups-p1-selection-sets-p2', { p0: groups.length, p1: sets.length, p2: legacy.length > 0 ? t('cad3d.browser.p0-legacy-groups', { p0: legacy.length }) : '' }),
        )
        head.append(title, countEl)
        const headActions = doc.createElement('div')
        headActions.className = 'bio-browser-block-head-actions'
        const groupButton = doc.createElement('button')
        groupButton.type = 'button'
        groupButton.className = 'bio-browser-more'
        groupButton.setAttribute('data-group-action', 'group')
        groupButton.textContent = t('cad3d.browser.group')
        groupButton.title = t('cad3d.browser.name-the-current-selection-2-objects-as-a')
        groupButton.addEventListener('click', () => void runAction('groupSelected'))
        headActions.append(groupButton)
        if (legacy.length > 0) {
          const migrateButton = doc.createElement('button')
          migrateButton.type = 'button'
          migrateButton.className = 'bio-browser-more'
          migrateButton.setAttribute('data-group-action', 'migrate')
          migrateButton.textContent = t('cad3d.browser.migrate-legacy-groups')
          migrateButton.title = t('cad3d.browser.convert-legacy-style-group-groups-into-document')
          migrateButton.addEventListener('click', () => void runAction('migrateLegacyGroups'))
          headActions.append(migrateButton)
        }
        head.append(headActions)
        body.append(head)

        if (groups.length === 0 && legacy.length === 0 && sets.length === 0) {
          const empty = doc.createElement('p')
          empty.className = 'bio-browser-empty'
          empty.setAttribute('data-role', 'browser-group-empty')
          setText(empty, t('cad3d.browser.the-current-document-has-no-groups-or-selection'))
          body.append(empty)
          return
        }

        if (groups.length > 0) {
          body.append(librarySectionHead(t('cad3d.browser.document-groups'), t('cad3d.panel.p0', { p0: groups.length })))
          const list = doc.createElement('div')
          list.className = 'bio-browser-group-list'
          list.setAttribute('data-role', 'browser-groups')
          for (const row of groups) {
            list.append(
              makeGroupRow(row, selected, {
                source: 'document',
                actions: [
                  ['◎', t('cad3d.browser.select-the-whole-group'), 'select', () => void selectGroup(row)],
                  ['☰', t('cad3d.browser.show-hide-members'), 'members', () => toggleMembers(row, 'document')],
                  ['✎', t('cad3d.browser.rename-group'), 'rename', () => void runAction('renameGroup', row.id)],
                  ['✕', t('cad3d.browser.delete-document-group'), 'delete', () => void runAction('deleteGroup', row.id)],
                ],
              }),
            )
          }
          body.append(list)
        }

        if (legacy.length > 0) {
          body.append(librarySectionHead(t('cad3d.browser.legacy-groups-style-group-compatibility'), t('cad3d.panel.p0', { p0: legacy.length })))
          const note = doc.createElement('p')
          note.className = 'bio-browser-empty'
          setText(note, t('cad3d.browser.legacy-style-group-groups-can-still-be-selected'))
          body.append(note)
          const list = doc.createElement('div')
          list.className = 'bio-browser-group-list'
          list.setAttribute('data-role', 'browser-legacy-groups')
          for (const row of legacy) {
            list.append(
              makeGroupRow(row, selected, {
                source: 'legacy',
                actions: [
                  ['◎', t('cad3d.browser.select-the-whole-group'), 'select', () => void selectGroup(row)],
                  ['☰', t('cad3d.browser.show-hide-members'), 'members', () => toggleMembers(row, 'legacy')],
                  ['⇪', t('cad3d.browser.migrate-to-document-group'), 'migrate', () => void runAction('migrateLegacyGroups')],
                ],
              }),
            )
          }
          body.append(list)
        }

        const setHead = librarySectionHead(t('cad3d.ribbon.group.selection-set'), t('cad3d.panel.p0', { p0: sets.length }))
        const setActions = doc.createElement('button')
        setActions.type = 'button'
        setActions.className = 'bio-browser-more'
        setActions.setAttribute('data-selection-set-action', 'save')
        setActions.textContent = t('cad3d.browser.save')
        setActions.title = t('cad3d.browser.save-the-current-selection-as-a-named-selection')
        setActions.addEventListener('click', () => void runAction('saveSelectionSet'))
        setHead.append(setActions)
        body.append(setHead)
        if (sets.length === 0) {
          const empty = doc.createElement('p')
          empty.className = 'bio-browser-empty'
          empty.setAttribute('data-role', 'browser-selection-set-empty')
          setText(empty, t('cad3d.browser.no-selection-sets-yet-select-objects-and-click'))
          body.append(empty)
          return
        }
        const setList = doc.createElement('div')
        setList.className = 'bio-browser-group-list'
        setList.setAttribute('data-role', 'browser-selection-sets')
        for (const row of sets) {
          const item = doc.createElement('div')
          item.className = 'bio-browser-item'
          item.setAttribute('data-browser-selection-set', '')
          item.setAttribute('data-selection-set-id', row.id)
          item.setAttribute('data-selection-set-name', row.name)
          item.setAttribute('data-selection-set-count', String(row.count))
          item.setAttribute('role', 'button')
          item.tabIndex = 0
          item.title = t('cad3d.browser.selection-set-p0-p1-members', { p0: row.name, p1: row.count })
          item.addEventListener('click', (event) => {
            if (event.target?.closest?.('[data-selection-set-action]') !== null) return
            void restoreSelectionSet(row)
          })
          const icon = doc.createElement('span')
          icon.className = 'bio-browser-object-icon'
          icon.textContent = '▣'
          icon.setAttribute('aria-hidden', 'true')
          const label = doc.createElement('span')
          label.className = 'bio-browser-item-label'
          setText(label, row.name)
          const meta = doc.createElement('span')
          meta.className = 'bio-browser-item-meta'
          setText(meta, t('cad3d.browser.p0-members-p1', { p0: row.count, p1: row.id }))
          const controls = doc.createElement('div')
          controls.className = 'bio-browser-item-actions'
          controls.append(
            iconButton('bio-geo-icon-btn', '◎', t('cad3d.dialog.restore-selection-set'), { 'data-selection-set-action': 'restore' }, () =>
              void restoreSelectionSet(row),
            ),
            iconButton('bio-geo-icon-btn', '☰', t('cad3d.browser.show-hide-members'), { 'data-selection-set-action': 'members' }, () =>
              toggleMembers(row, 'set'),
            ),
            iconButton('bio-geo-icon-btn', '✎', t('cad3d.browser.rename-selection-set'), { 'data-selection-set-action': 'rename' }, () =>
              void runAction('renameSelectionSet', row.id),
            ),
            iconButton('bio-geo-icon-btn', '✕', t('cad3d.browser.delete-selection-set'), { 'data-selection-set-action': 'delete' }, () =>
              void runAction('deleteSelectionSet', row.id),
            ),
          )
          item.append(icon, label, meta, controls)
          setList.append(item)
        }
        body.append(setList)
      }

      /** 组/选择集小节标题（左栏同一套排版，不新增样式 token）。 */
      function librarySectionHead(label, countText) {
        const head = doc.createElement('div')
        head.className = 'bio-browser-section-head'
        const title = doc.createElement('span')
        title.className = 'bio-browser-section-title'
        setText(title, label)
        const count = doc.createElement('span')
        count.className = 'bio-browser-count'
        setText(count, countText)
        head.append(title, count)
        return head
      }

      /** 展开/收起成员列表；展开态存闭包，重新渲染后仍保留。 */
      function toggleMembers(row, kind) {
        const key = `${kind}:${row.id ?? row.name}`
        if (expandedLibraryRows.has(key)) expandedLibraryRows.delete(key)
        else expandedLibraryRows.add(key)
        render()
      }

      /** 成员列表（展开时插在行下方）：点成员选中它，不改变组的成员关系。 */
      function makeMemberList(row) {
        const list = doc.createElement('div')
        list.className = 'bio-geo-userdata-list'
        list.setAttribute('data-role', 'group-members')
        list.setAttribute('data-group-members', row.name)
        for (const id of row.ids ?? []) {
          const dt = doc.createElement('dt')
          setText(dt, id)
          const dd = doc.createElement('dd')
          const object = findObject(session.getState().document, id)
          setText(dd, object === undefined ? t('cad3d.browser.object-no-longer-exists') : objectLabelOf(object))
          list.append(dt, dd)
        }
        return list
      }

      function makeGroupRow(row, selected, options) {
        const item = doc.createElement('div')
        item.className = 'bio-browser-item'
        item.setAttribute('data-browser-group', '')
        item.setAttribute('data-group-name', row.name)
        item.setAttribute('data-group-count', String(row.count))
        item.setAttribute('data-group-source', options.source)
        if (options.source === 'document') item.setAttribute('data-group-id', row.id)
        if (row.ids.some((id) => selected.has(id))) item.classList.add('is-selected')
        item.setAttribute('role', 'button')
        item.tabIndex = 0
        item.title = t('cad3d.browser.p0-p1-p2-members', { p0: options.source === 'legacy' ? t('cad3d.browser.legacy-group') : t('cad3d.browser.document-groups'), p1: row.name, p2: row.count })
        item.addEventListener('click', (event) => {
          if (event.target?.closest?.('[data-group-action]') !== null) return
          void selectGroup(row)
        })
        item.addEventListener('dblclick', (event) => {
          if (event.target?.closest?.('[data-group-action]') !== null) return
          toggleMembers(row, options.source)
        })
        const label = doc.createElement('span')
        label.className = 'bio-browser-item-label'
        setText(label, row.name)
        const meta = doc.createElement('span')
        meta.className = 'bio-browser-item-meta'
        meta.setAttribute('data-group-instance-count', String(row.count))
        setText(meta, t('cad3d.browser.p0-members-p1-2', { p0: row.count, p1: row.id === undefined ? '' : ` · ${row.id}` }))
        const actionsEl = doc.createElement('div')
        actionsEl.className = 'bio-browser-item-actions'
        for (const [text, title, action, handler] of options.actions) {
          actionsEl.append(
            iconButton('bio-geo-icon-btn', text, title, { 'data-group-action': action }, handler),
          )
        }
        item.append(label, meta, actionsEl)
        const key = `${options.source}:${row.id ?? row.name}`
        if (expandedLibraryRows.has(key)) item.append(makeMemberList(row))
        return item
      }

      async function selectGroup(row) {
        const state = session.getState()
        const memberIds = (row.ids ?? []).filter((id) => findObject(state.document, id) !== undefined)
        const allowed = filters !== null && typeof filters.get === 'function'
          ? filterIds(state.document, memberIds, filters.get())
          : memberIds
        if (allowed.length === 0) {
          notify(t('cad3d.browser.group-p0-has-no-selectable-members-objects-were', { p0: row.name }), 'error')
          return
        }
        session.selectMany(allowed)
      }

      async function restoreSelectionSet(row) {
        const state = session.getState()
        const members = (row.ids ?? []).filter((id) => findObject(state.document, id) !== undefined)
        const allowed = filters !== null && typeof filters.get === 'function'
          ? filterIds(state.document, members, filters.get())
          : members
        if (allowed.length === 0) {
          notify(t('cad3d.browser.selection-set-p0-has-no-restorable-objects', { p0: row.name }), 'error')
          return
        }
        session.selectMany(allowed)
        notify(
          t('cad3d.dialog.restored-selection-set-p0-p1-objects', { p0: row.name, p1: allowed.length }) +
            `${members.length > allowed.length ? t('cad3d.dialog.p0-hidden-locked-excluded-by-filter', { p0: members.length - allowed.length }) : ''}。`,
          'info',
        )
      }

      /* ── 注释页签 ─────────────────────────────────────────── */

      function renderAnnotationsTab(state) {
        const rows = annotationRows(state.document)
        const selected = new Set(selectedIdsOf(state))
        const sectionHead = doc.createElement('div')
        sectionHead.className = 'bio-browser-section-head'
        const title = doc.createElement('span')
        title.className = 'bio-browser-section-title'
        setText(title, t('cad3d.ribbon.tab.annotate'))
        const countEl = doc.createElement('span')
        countEl.className = 'bio-browser-count'
        setText(countEl, t('cad3d.panel.p0-3', { p0: rows.length }))
        sectionHead.append(title, countEl)
        body.append(sectionHead)
        if (rows.length === 0) {
          const empty = doc.createElement('p')
          empty.className = 'bio-browser-empty'
          empty.setAttribute('data-role', 'browser-annotation-empty')
          setText(empty, t('cad3d.browser.dimensions-text-leaders-elevations-will-be'))
          body.append(empty)
          return
        }
        const list = doc.createElement('div')
        list.className = 'bio-browser-annotation-list'
        for (const row of rows) {
          const item = doc.createElement('button')
          item.type = 'button'
          item.className = 'bio-browser-item'
          item.setAttribute('data-browser-annotation', '')
          item.setAttribute('data-annotation-id', row.id)
          item.setAttribute('data-annotation-kind', row.kind)
          if (selected.has(row.id)) item.classList.add('is-selected')
          item.title = `${row.id} · ${row.kindLabel}${row.text === '' ? '' : ` · ${row.text}`}`
          item.addEventListener('click', () => session.select(row.id))
          const icon = doc.createElement('span')
          icon.className = 'bio-browser-object-icon'
          icon.textContent = ROW_ICONS[row.kind] ?? 'T'
          icon.setAttribute('aria-hidden', 'true')
          const label = doc.createElement('span')
          label.className = 'bio-browser-item-label'
          setText(label, row.name === '' ? row.id : `${row.id} · ${row.name}`)
          const meta = doc.createElement('span')
          meta.className = 'bio-browser-item-meta'
          meta.setAttribute('data-annotation-measurement', row.measurementText)
          const parts = [row.kindLabel]
          if (row.measurementText !== '') parts.push(row.measurementText)
          if (row.text !== '' && row.measurementText === '') parts.push(row.text)
          setText(meta, parts.join(' · '))
          item.append(icon, label, meta)
          list.append(item)
        }
        body.append(list)
      }

      /* ── 块页签（P241） ───────────────────────────────────── */

      /**
       * 块定义 + 实例列表。
       *
       * 定义行提供编辑定义/改名/插入/删除；实例行提供选择/变换/炸开。
       * 定义内部几何是局部对象、**不在模型空间文档里**：点「编辑定义」后
       * 由服务端把内部几何提升成临时文档（见 renderBlockEditTab），保存时
       * 一次性写回定义（一条 undo），所以列表仍不把它们混进模型空间对象里。
       */
      /**
       * 块编辑模式（P251/B3）的块页签：块名 + 保存/取消 + 定义内部对象列表。
       *
       * 编辑期间文档已经被服务端换成定义内部几何，所以这里不再列“定义/实例”
       * （它们不在临时文档里），而是把内部对象当普通对象列出，点击即选择。
       */
      function renderBlockEditTab(state, editing) {
        const banner = doc.createElement('div')
        banner.className = 'bio-browser-block-edit'
        banner.setAttribute('data-role', 'block-edit-banner')
        banner.setAttribute('data-block-edit-id', editing.definitionId)
        banner.setAttribute('data-block-edit-name', editing.name)
        const head = doc.createElement('div')
        head.className = 'bio-browser-block-edit-head'
        const title = doc.createElement('span')
        title.className = 'bio-browser-section-title'
        setText(title, t('cad3d.browser.block-edit-p0', { p0: editing.name === '' ? editing.definitionId : editing.name }))
        const nameInput = doc.createElement('input')
        nameInput.type = 'text'
        nameInput.className = 'bio-browser-block-edit-name'
        nameInput.setAttribute('data-role', 'block-edit-name')
        nameInput.setAttribute('aria-label', t('cad3d.panel.block-name'))
        nameInput.value = editing.name
        const saveButton = iconButton(
          'bio-browser-more',
          t('cad3d.dialog.save'),
          t('cad3d.browser.save-back-to-definition-one-undo-instances'),
          { 'data-block-action': 'save-edit' },
          () => void runAction('saveBlockEdit', nameInput.value),
        )
        const cancelButton = iconButton(
          'bio-browser-more',
          t('cad3d.dialog.cancel'),
          t('cad3d.browser.cancel-block-editing-discard-changes-without'),
          { 'data-block-action': 'cancel-edit' },
          () => void runAction('cancelBlockEdit'),
        )
        head.append(title, nameInput, saveButton, cancelButton)
        banner.append(head)
        const hint = doc.createElement('p')
        hint.className = 'bio-browser-block-edit-hint'
        setText(
          hint,
          t('cad3d.browser.the-document-now-shows-the-definition-s', { p0: editing.objectCount }) +
            t('cad3d.browser.saving-writes-back-to-the-definition-one-undo'),
        )
        banner.append(hint)
        body.append(banner)

        const objects = Array.isArray(state.document?.objects) ? state.document.objects : []
        if (objects.length === 0) {
          const empty = doc.createElement('p')
          empty.className = 'bio-browser-empty'
          setText(empty, t('cad3d.browser.the-definition-has-no-objects-yet-draw-with'))
          body.append(empty)
          return
        }
        const list = doc.createElement('div')
        list.className = 'bio-browser-block-list'
        list.setAttribute('data-role', 'browser-block-edit-objects')
        const selected = new Set(selectedIdsOf(state))
        for (const object of objects) {
          if (typeof object?.id !== 'string') continue
          const item = doc.createElement('button')
          item.type = 'button'
          item.className = 'bio-browser-item'
          item.setAttribute('data-geo-object', '')
          item.setAttribute('data-geo-id', object.id)
          item.setAttribute('data-block-edit-object', '')
          if (selected.has(object.id)) item.classList.add('is-selected')
          const kind = objectKindLabelOf(object)
          item.title = `${object.id} · ${kind}`
          item.addEventListener('click', () => session.select(object.id))
          const icon = doc.createElement('span')
          icon.className = 'bio-browser-object-icon'
          icon.textContent = ROW_ICONS[object.kind] ?? '·'
          icon.setAttribute('aria-hidden', 'true')
          const label = doc.createElement('span')
          label.className = 'bio-browser-item-label'
          setText(label, object.id)
          const meta = doc.createElement('span')
          meta.className = 'bio-browser-item-meta'
          setText(meta, kind)
          item.append(icon, label, meta)
          list.append(item)
        }
        body.append(list)
      }

      function renderBlocksTab(state) {
        const editing = state.blockEdit
        if (editing !== null && editing !== undefined) {
          renderBlockEditTab(state, editing)
          return
        }
        const definitions = blockDefinitionRows(state.document)
        const instances = blockInstanceRows(state.document)
        const selected = new Set(selectedIdsOf(state))
        const head = doc.createElement('div')
        head.className = 'bio-browser-block-head'
        const title = doc.createElement('span')
        title.className = 'bio-browser-section-title'
        setText(title, t('cad3d.ribbon.group.block'))
        const count = doc.createElement('span')
        count.className = 'bio-browser-count'
        count.setAttribute('data-role', 'browser-block-count')
        setText(count, t('cad3d.browser.p0-definitions-p1-instances', { p0: definitions.length, p1: instances.length }))
        const headActions = doc.createElement('div')
        headActions.className = 'bio-browser-block-head-actions'
        const createButton = doc.createElement('button')
        createButton.type = 'button'
        createButton.className = 'bio-browser-more'
        createButton.setAttribute('data-block-action', 'create')
        createButton.textContent = t('cad3d.browser.create-block')
        createButton.title = t('cad3d.browser.make-the-current-selection-into-a-block')
        createButton.addEventListener('click', () => void runAction('createBlock'))
        headActions.append(createButton)
        head.append(title, count, headActions)
        body.append(head)

        if (definitions.length === 0 && instances.length === 0) {
          const empty = doc.createElement('p')
          empty.className = 'bio-browser-empty'
          empty.setAttribute('data-role', 'browser-block-empty')
          setText(empty, t('cad3d.browser.the-current-document-has-no-blocks-select'))
          body.append(empty)
          return
        }

        const defList = doc.createElement('div')
        defList.className = 'bio-browser-block-list'
        defList.setAttribute('data-role', 'browser-block-definitions')
        for (const row of definitions) {
          const item = doc.createElement('div')
          item.className = 'bio-browser-item'
          item.setAttribute('data-geo-block', '')
          item.setAttribute('data-geo-block-id', row.id)
          item.setAttribute('data-geo-block-name', row.name)
          item.setAttribute('role', 'button')
          item.tabIndex = 0
          if (selected.has(row.id)) item.classList.add('is-selected')
          item.title = t('cad3d.browser.p0-p1-p2-local-objects-p3-instances', { p0: row.name === '' ? row.id : row.name, p1: row.id, p2: row.objectCount, p3: row.instanceCount })
          item.addEventListener('click', (event) => {
            if (event.target?.closest?.('[data-block-action]') !== null) return
            session.select(row.id)
          })
          // R6：双击块定义 = 进入块定义编辑（“定位”定义内部几何）；嵌套定义
          // 保持既有边界（编辑器暂不支持），给出可操作原因而不是静默无响应。
          item.addEventListener('dblclick', (event) => {
            if (event.target?.closest?.('[data-block-action]') !== null) return
            session.select(row.id)
            if (row.nested) {
              notify(t('cad3d.browser.this-block-definition-contains-nested-instances'), 'error')
              return
            }
            void runAction('editDefinition', row.id)
          })
          const icon = doc.createElement('span')
          icon.className = 'bio-browser-object-icon'
          icon.textContent = ROW_ICONS['block-definition']
          icon.setAttribute('aria-hidden', 'true')
          const label = doc.createElement('span')
          label.className = 'bio-browser-item-label'
          setText(label, row.label)
          const meta = doc.createElement('span')
          meta.className = 'bio-browser-item-meta'
          meta.setAttribute('data-block-instance-count', String(row.instanceCount))
          setText(
            meta,
            t('cad3d.browser.p0-p1-objects-p2-instances-p3', { p0: row.id, p1: row.objectCount, p2: row.instanceCount, p3: row.nested ? t('cad3d.browser.nested') : '' }),
          )
          const actions = doc.createElement('div')
          actions.className = 'bio-browser-item-actions'
          actions.append(
            iconButton(
              'bio-geo-icon-btn',
              '✎',
              row.nested
                ? t('cad3d.browser.contains-nested-instances-the-block-editor-does')
                : t('cad3d.browser.open-block-definition-to-edit-internal-geometry'),
              {
                'data-block-action': 'edit-definition',
                ...(row.nested ? { disabled: '' } : {}),
              },
              () => void runAction('editDefinition', row.id),
            ),
            iconButton('bio-geo-icon-btn', 'Aa', t('cad3d.browser.rename-block-definition'), { 'data-block-action': 'rename' }, () =>
              void runAction('renameBlockDefinition', row.id),
            ),
            iconButton('bio-geo-icon-btn', '＋', t('cad3d.browser.insert-block-instance'), { 'data-block-action': 'insert' }, () =>
              void runAction('insertBlock', row.id),
            ),
            iconButton('bio-geo-icon-btn', '✕', t('cad3d.browser.delete-block-definition-protected-while'), { 'data-block-action': 'delete' }, () =>
              void runAction('deleteBlockDefinition', row.id),
            ),
          )
          item.append(icon, label, meta, actions)
          defList.append(item)
        }
        if (definitions.length > 0) {
          body.append(defList)
        }

        const instanceHead = doc.createElement('div')
        instanceHead.className = 'bio-browser-section-head'
        const instanceTitle = doc.createElement('span')
        instanceTitle.className = 'bio-browser-section-title'
        setText(instanceTitle, t('cad3d.browser.block-instances'))
        const instanceCount = doc.createElement('span')
        instanceCount.className = 'bio-browser-count'
        setText(instanceCount, t('cad3d.panel.p0', { p0: instances.length }))
        instanceHead.append(instanceTitle, instanceCount)
        body.append(instanceHead)

        if (instances.length === 0) {
          const empty = doc.createElement('p')
          empty.className = 'bio-browser-empty'
          setText(empty, t('cad3d.browser.no-instances-inserted-yet-click-the-definition'))
          return
        }
        const instanceList = doc.createElement('div')
        instanceList.className = 'bio-browser-block-list'
        instanceList.setAttribute('data-role', 'browser-block-instances')
        for (const row of instances) {
          const item = doc.createElement('div')
          item.className = 'bio-browser-item'
          item.setAttribute('data-geo-block-instance', '')
          item.setAttribute('data-geo-block-instance-id', row.id)
          item.setAttribute('data-geo-block-definition-id', row.definitionId)
          item.setAttribute('role', 'button')
          item.tabIndex = 0
          if (selected.has(row.id)) item.classList.add('is-selected')
          item.title =
            `${row.id}：${row.definitionId === '' ? t('cad3d.browser.unknown-definition') : row.definitionId}` +
            t('cad3d.browser.insertion-point-p0-m', { p0: row.insert.map((value) => formatNumber(value, 3)).join(', ') })
          item.addEventListener('click', (event) => {
            if (event.target?.closest?.('[data-block-action]') !== null) return
            session.select(row.id)
          })
          // R6：双击实例 = 选中并取景（定位），实例语义不变。
          item.addEventListener('dblclick', (event) => {
            if (event.target?.closest?.('[data-block-action]') !== null) return
            session.select(row.id)
            void runAction('zoomExtents')
          })
          const icon = doc.createElement('span')
          icon.className = 'bio-browser-object-icon'
          icon.textContent = ROW_ICONS['block-instance']
          icon.setAttribute('aria-hidden', 'true')
          const label = doc.createElement('span')
          label.className = 'bio-browser-item-label'
          setText(label, row.label)
          const meta = doc.createElement('span')
          meta.className = 'bio-browser-item-meta'
          setText(
            meta,
            `${row.definitionName === '' ? t('cad3d.browser.unknown-definition') : row.definitionName} · ` +
              `R ${formatAngleDegrees(row.rotation)} · S ${row.scale.map((value) => formatNumber(value, 3)).join('×')}`,
          )
          const actions = doc.createElement('div')
          actions.className = 'bio-browser-item-actions'
          actions.append(
            iconButton('bio-geo-icon-btn', '✎', t('cad3d.browser.edit-block-instance-transform'), { 'data-block-action': 'edit' }, () =>
              void runAction('editBlock', row.id),
            ),
            iconButton('bio-geo-icon-btn', '✂', t('cad3d.browser.explode-block-instance'), { 'data-block-action': 'explode' }, () =>
              void runAction('explodeBlock', row.id),
            ),
          )
          item.append(icon, label, meta, actions)
          instanceList.append(item)
        }
        body.append(instanceList)
      }

      /* ── 视图页签（命名视图 + 工作平面） ──────────────────── */

      function renderViewsTab() {
        const viewResult =
          namedViews !== null && typeof namedViews.list === 'function'
            ? namedViews.list()
            : { ok: false, message: t('cad3d.browser.the-current-host-has-no-named-view-capability') }
        const activeView =
          namedViews !== null && typeof namedViews.active === 'function'
            ? namedViews.active()
            : null
        const viewHead = doc.createElement('div')
        viewHead.className = 'bio-browser-section-head'
        const viewTitle = doc.createElement('span')
        viewTitle.className = 'bio-browser-section-title'
        setText(viewTitle, t('cad3d.ribbon.group.view-named'))
        const viewCount = doc.createElement('span')
        viewCount.className = 'bio-browser-count'
        const viewRows = viewResult?.ok === true && Array.isArray(viewResult.views) ? viewResult.views : []
        setText(viewCount, t('cad3d.panel.p0', { p0: viewRows.length }))
        viewHead.append(viewTitle, viewCount)
        body.append(viewHead)
        if (viewResult?.ok !== true) {
          const empty = doc.createElement('p')
          empty.className = 'bio-browser-empty'
          setText(empty, typeof viewResult?.message === 'string' ? viewResult.message : t('cad3d.browser.named-views-are-unavailable'))
          body.append(empty)
        } else if (viewRows.length === 0) {
          const empty = doc.createElement('p')
          empty.className = 'bio-browser-empty'
          setText(empty, t('cad3d.browser.no-named-views-saved-on-this-machine-yet-use'))
          body.append(empty)
        } else {
          const list = doc.createElement('div')
          list.className = 'bio-browser-view-list'
          for (const row of viewRows) {
            list.append(makeViewRow(row.name, activeView))
          }
          body.append(list)
        }

        const presetResult =
          cplanePresets !== null && typeof cplanePresets.list === 'function'
            ? cplanePresets.list()
            : []
        const presetActive =
          cplanePresets !== null && typeof cplanePresets.activeLabel === 'function'
            ? cplanePresets.activeLabel()
            : null
        const cplaneHead = doc.createElement('div')
        cplaneHead.className = 'bio-browser-section-head'
        const cplaneTitle = doc.createElement('span')
        cplaneTitle.className = 'bio-browser-section-title'
        setText(cplaneTitle, t('cad3d.ribbon.group.cplane'))
        const cplaneCount = doc.createElement('span')
        cplaneCount.className = 'bio-browser-count'
        setText(cplaneCount, t('cad3d.browser.presets-local-named'))
        cplaneHead.append(cplaneTitle, cplaneCount)
        body.append(cplaneHead)

        const presetRow = doc.createElement('div')
        presetRow.className = 'bio-browser-preset-row'
        for (const preset of Array.isArray(presetResult) ? presetResult : []) {
          const button = doc.createElement('button')
          button.type = 'button'
          button.className = 'bio-browser-preset'
          button.setAttribute('data-browser-cplane-preset', preset.key)
          setText(button, preset.label)
          if (presetActive === preset.label) button.classList.add('is-active')
          button.addEventListener('click', async () => {
            const result =
              cplanePresets !== null && typeof cplanePresets.load === 'function'
                ? await cplanePresets.load(preset.key)
                : null
            if (isRecord(result) && result.ok === false) notify(result.message, 'error')
            render()
          })
          presetRow.append(button)
        }
        body.append(presetRow)

        const cplaneResult =
          namedCPlanes !== null && typeof namedCPlanes.list === 'function'
            ? namedCPlanes.list()
            : { ok: false, message: t('cad3d.browser.the-current-host-has-no-named-cplane-capability') }
        const cplaneRows =
          cplaneResult?.ok === true && Array.isArray(cplaneResult.planes) ? cplaneResult.planes : []
        if (cplaneResult?.ok !== true) {
          const empty = doc.createElement('p')
          empty.className = 'bio-browser-empty'
          setText(
            empty,
            typeof cplaneResult?.message === 'string'
              ? cplaneResult.message
              : t('cad3d.browser.named-cplanes-are-unavailable'),
          )
          body.append(empty)
        } else if (cplaneRows.length === 0) {
          const empty = doc.createElement('p')
          empty.className = 'bio-browser-empty'
          setText(empty, t('cad3d.browser.no-cplanes-saved-on-this-machine-yet-use-the'))
          body.append(empty)
        } else {
          const list = doc.createElement('div')
          list.className = 'bio-browser-view-list'
          const savedCPlaneActive =
            namedCPlanes !== null && typeof namedCPlanes.active === 'function'
              ? namedCPlanes.active()
              : null
          for (const row of cplaneRows) {
            list.append(makeCPlaneRow(row.name, savedCPlaneActive))
          }
          body.append(list)
        }
      }

      function makeViewRow(name, activeView) {
        const item = doc.createElement('div')
        item.className = 'bio-browser-item'
        item.setAttribute('data-browser-view', '')
        item.setAttribute('data-view-name', name)
        item.tabIndex = 0
        item.setAttribute('role', 'button')
        item.title = t('cad3d.browser.named-view-p0', { p0: name })
        item.addEventListener('click', (event) => {
          const control = event.target?.closest?.('[data-view-action]')
          if (control !== null && control !== undefined) return
          void loadView(name)
        })
        const label = doc.createElement('span')
        label.className = 'bio-browser-item-label'
        setText(label, name)
        const actionsEl = doc.createElement('div')
        actionsEl.className = 'bio-browser-item-actions'
        actionsEl.append(
          iconButton('bio-geo-icon-btn', '▷', t('cad3d.browser.load-view'), { 'data-view-action': 'load' }, () =>
            void loadView(name),
          ),
          iconButton('bio-geo-icon-btn', '✕', t('cad3d.browser.delete-view'), { 'data-view-action': 'delete' }, () =>
            void removeView(name),
          ),
        )
        item.append(label)
        if (typeof activeView === 'string' && activeView.toLowerCase() === name.toLowerCase()) {
          const badge = doc.createElement('span')
          badge.className = 'bio-browser-badge'
          badge.setAttribute('data-view-current', '')
          setText(badge, t('cad3d.dialog.current'))
          item.append(badge)
        }
        item.append(actionsEl)
        return item
      }

      function makeCPlaneRow(name, activeName) {
        const item = doc.createElement('div')
        item.className = 'bio-browser-item'
        item.setAttribute('data-browser-cplane', '')
        item.setAttribute('data-cplane-name', name)
        item.tabIndex = 0
        item.setAttribute('role', 'button')
        item.title = t('cad3d.browser.named-cplane-p0', { p0: name })
        item.addEventListener('click', (event) => {
          const control = event.target?.closest?.('[data-cplane-action]')
          if (control !== null && control !== undefined) return
          void loadCPlane(name)
        })
        const label = doc.createElement('span')
        label.className = 'bio-browser-item-label'
        setText(label, name)
        const actionsEl = doc.createElement('div')
        actionsEl.className = 'bio-browser-item-actions'
        actionsEl.append(
          iconButton('bio-geo-icon-btn', '▷', t('cad3d.browser.load-cplane'), { 'data-cplane-action': 'load' }, () =>
            void loadCPlane(name),
          ),
          iconButton('bio-geo-icon-btn', '✕', t('cad3d.browser.delete-cplane'), { 'data-cplane-action': 'delete' }, () =>
            void removeCPlane(name),
          ),
        )
        item.append(label)
        if (typeof activeName === 'string' && activeName === name) {
          const badge = doc.createElement('span')
          badge.className = 'bio-browser-badge'
          badge.setAttribute('data-cplane-current', '')
          setText(badge, t('cad3d.dialog.current'))
          item.append(badge)
        }
        item.append(actionsEl)
        return item
      }

      async function loadView(name) {
        const result =
          namedViews !== null && typeof namedViews.load === 'function'
            ? await namedViews.load(name)
            : null
        if (isRecord(result) && result.ok === false) notify(result.message, 'error')
        render()
      }

      async function removeView(name) {
        const result =
          namedViews !== null && typeof namedViews.remove === 'function'
            ? await namedViews.remove(name)
            : null
        if (isRecord(result) && result.ok === false) notify(result.message, 'error')
        render()
      }

      async function loadCPlane(name) {
        const result =
          namedCPlanes !== null && typeof namedCPlanes.load === 'function'
            ? await namedCPlanes.load(name)
            : null
        if (isRecord(result) && result.ok === false) notify(result.message, 'error')
        render()
      }

      async function removeCPlane(name) {
        const result =
          namedCPlanes !== null && typeof namedCPlanes.remove === 'function'
            ? await namedCPlanes.remove(name)
            : null
        if (isRecord(result) && result.ok === false) notify(result.message, 'error')
        render()
      }

      /* ── 历史（底部） ─────────────────────────────────────── */

      function renderHistory(snapshot) {
        historyRoot.textContent = ''
        const { rows, position } = historyListRows(snapshot)
        const headEl = doc.createElement('div')
        headEl.className = 'bio-browser-history-head'
        const title = doc.createElement('span')
        setText(title, t('cad3d.ribbon.group.history'))
        const note = doc.createElement('span')
        note.className = 'bio-browser-history-note'
        setText(note, t('cad3d.browser.latest-p0-entries-this-session-only', { p0: snapshot.limit }))
        headEl.append(title, note)
        historyRoot.append(headEl)

        if (rows.length === 0) {
          const empty = doc.createElement('p')
          empty.className = 'bio-browser-empty'
          empty.setAttribute('data-role', 'browser-history-empty')
          setText(empty, t('cad3d.browser.no-undoable-actions-in-this-session-yet'))
          historyRoot.append(empty)
          return
        }

        const list = doc.createElement('div')
        list.className = 'bio-browser-history-list'
        for (const row of rows) {
          const item = doc.createElement('button')
          item.type = 'button'
          item.className = 'bio-browser-history-row'
          item.setAttribute('data-history-entry', '')
          item.setAttribute('data-history-depth', String(row.depth))
          if (row.current) {
            item.classList.add('is-current')
            item.setAttribute('data-history-current', '')
            item.setAttribute('aria-current', 'true')
          }
          if (row.undone) item.classList.add('is-undone')
          item.title = t('cad3d.browser.step-p0-p1-p2', { p0: row.depth, p1: row.label, p2: row.current ? t('cad3d.browser.current') : '' })
          item.addEventListener('click', () => {
            historySelectedDepth = row.depth
            renderHistory(historyCache.snapshot())
          })
          const index = doc.createElement('span')
          index.className = 'bio-browser-history-index'
          setText(index, `${row.depth}`)
          const label = doc.createElement('span')
          label.className = 'bio-browser-history-label'
          setText(label, row.label)
          item.append(index, label)
          if (row.current) {
            const marker = doc.createElement('span')
            marker.className = 'bio-browser-history-current'
            setText(marker, t('cad3d.dialog.current'))
            item.append(marker)
          }
          if (historySelectedDepth === row.depth) item.classList.add('is-selected')
          list.append(item)
        }
        historyRoot.append(list)

        const actionsEl = doc.createElement('div')
        actionsEl.className = 'bio-browser-history-actions'
        const selectedRow = rows.find((row) => row.depth === historySelectedDepth)
        const canUndo =
          selectedRow !== undefined && historyCache.canUndoTo(selectedRow.depth)
        const undo = doc.createElement('button')
        undo.type = 'button'
        undo.className = 'bio-browser-history-undo'
        undo.setAttribute('data-history-action', 'undo-to')
        undo.disabled = !canUndo || historyBusy
        const steps = canUndo ? position - selectedRow.depth : 0
        setText(undo, historyBusy ? t('cad3d.browser.undoing') : canUndo ? t('cad3d.browser.undo-to-here-p0-steps', { p0: steps }) : t('cad3d.browser.undo-to-here'))
        undo.title = canUndo
          ? t('cad3d.browser.undo-p0-steps-and-return-to-after-step-p1', { p0: steps, p1: selectedRow.depth })
          : historySelectedDepth === null
            ? t('cad3d.browser.click-an-earlier-record-in-the-list-first')
            : t('cad3d.browser.this-record-cannot-be-undone-older-than-this')
        undo.addEventListener('click', () => {
          if (selectedRow === undefined || !historyCache.canUndoTo(selectedRow.depth)) return
          void undoTo(selectedRow.depth)
        })
        const hint = doc.createElement('span')
        hint.className = 'bio-browser-count'
        setText(hint, t('cad3d.browser.read-only-list-you-can-undo-to-any-step-within'))
        actionsEl.append(undo, hint)
        historyRoot.append(actionsEl)
      }

      async function undoTo(targetDepth) {
        if (historyBusy) return
        historyBusy = true
        historySelectedDepth = null
        render()
        try {
          let guard = 0
          while (
            session.getState().history.depth > targetDepth &&
            session.getState().history.canUndo === true &&
            guard < 80
          ) {
            guard += 1
            const result = await session.undo()
            if (!result.ok) {
              notify(result.message, 'error')
              break
            }
          }
          if (session.getState().history.depth === targetDepth) {
            notify(t('cad3d.browser.undid-to-after-step-p0', { p0: targetDepth }), 'info')
          }
        } finally {
          historyBusy = false
          render()
        }
      }

      /* ── 总渲染 ───────────────────────────────────────────── */

      /**
       * 只改选中行的 class，不重建整棵树（P301）。
       *
       * 会话每次 emit 都会调用 `render()`；选中一个对象并不改变文档/页签/筛选，
       * 但原实现会清空 body 并重建整个模型页签。10 万对象时一次点选要重新分组
       * 整份文档，用户感觉“点了没反应”。选择变化只影响行的 `is-selected`。
       */
      function updateSelectionStyles(state) {
        const selected = new Set(selectedIdsOf(state))
        for (const row of body.querySelectorAll('[data-geo-id]')) {
          const id = row.getAttribute('data-geo-id')
          const isSelected = id !== null && selected.has(id)
          row.classList.toggle('is-selected', isSelected)
          if (isSelected && state.selectedId === id) row.setAttribute('aria-current', 'true')
          else row.removeAttribute('aria-current')
        }
      }

      /** 整棵树的“非选择”依赖；相同且选择变化时可走上面的快路径。 */
      let lastFullRenderKey = null
      let lastRenderDocument = null
      function fullRenderKey(state) {
        return [
          activeTab,
          search,
          visibilityFilter,
          modelLimit,
          // P316：收起/展开是视图状态，不写文档；不放进 key 的话 render 的
          // 同键早退会吞掉这次点击（实测点图层头没有反应）。
          [...collapsedLayers].sort().join(','),
          filters !== null && typeof filters.get === 'function' ? JSON.stringify(filters.get()) : '',
          visibility !== null && typeof visibility.get === 'function'
            ? JSON.stringify(visibility.get())
            : '',
          // P312：实体/SDF 的选中、可见性与网格变化也要触发整棵模型树重绘。
          solidSession === null
            ? ''
            : `solid:${solidSession
                .getState()
                .bodies.map((body) => `${String(body.bodyId)}:${body.visible !== false ? 1 : 0}`)
                .join(',')}|${(solidSession.getState().selectedBodyIds ?? []).join(',')}`,
          sdfSession === null
            ? ''
            : `sdf:${sdfSession.getState().revision}|${sdfSession.getState().selectedId ?? ''}|` +
              sdfSession
                .getState()
                .objects.map((object) => `${object.id}:${object.visible !== false ? 1 : 0}`)
                .join(','),
        ].join('\u0000')
      }

      function render() {
        if (inlineLayerEdit !== null && inlineEditRendered) return
        const state = session.getState()
        const key = fullRenderKey(state)
        if (
          key === lastFullRenderKey &&
          activeTab === 'model' &&
          state.document === lastRenderDocument
        ) {
          updateSelectionStyles(state)
          return
        }
        lastFullRenderKey = key
        lastRenderDocument = state.document
        const historySnapshot = historyCache.record(state.history)
        for (const [key, button] of tabButtons) {
          button.classList.toggle('is-active', key === activeTab)
          button.setAttribute('aria-selected', key === activeTab ? 'true' : 'false')
        }
        // P316：编辑提交/外部 emit 会整体重绘；滚动位置必须原样恢复。
        const scrollTop = body.scrollTop
        // P5：旧虚拟列表随旧 DOM 一起作废；先解绑滚动监听/取消待执行帧。
        if (activeVirtualList !== null) {
          activeVirtualList.destroy()
          activeVirtualList = null
        }
        body.textContent = ''
        if (activeTab === 'model') renderModelTab(state)
        else if (activeTab === 'layers') renderLayersTab(state)
        else if (activeTab === 'groups') renderGroupsTab(state)
        else if (activeTab === 'blocks') renderBlocksTab(state)
        else if (activeTab === 'annotations') renderAnnotationsTab(state)
        else renderViewsTab()
        body.scrollTop = scrollTop
        // 虚拟列表创建时滚动位置还是 0（body 已被清空）；恢复滚动位置后
        // 立即按真实 scrollTop 重算窗口，不能等到下一次滚动事件。
        if (activeVirtualList !== null) activeVirtualList.refresh()
        applyInlineEdit()
        inlineEditRendered = inlineLayerEdit !== null
        renderHistory(historySnapshot)
      }

      /* ── 色板外点关闭（会话级监听，随面板卸载） ───────────── */
      function onDocumentPointerDown(event) {
        if (inlineLayerEdit === null || inlineLayerEdit.kind !== 'color') return
        const target = event.target
        const inside =
          typeof target?.closest === 'function'
            ? target.closest('[data-layer-palette],[data-layer-action="color"]')
            : null
        if (inside !== null && inside !== undefined) return
        endInlineEdit()
      }

      /* ── 键盘：Esc 清选择 / F2 重命名 ─────────────────────── */
      function onDocumentKeyDown(event) {
        if (event.defaultPrevented) return
        if (event.key === 'Escape') {
          if (activeMenu !== null) {
            event.preventDefault?.()
            closeMenu()
            return
          }
          if (isEditableTarget(event.target)) return
          if (typeof event.target?.closest === 'function' && event.target.closest('[role="dialog"]') !== null) {
            return
          }
          if (selectedIdsOf(session.getState()).length > 0) {
            event.preventDefault?.()
            session.select(null)
          }
          return
        }
      }

      function onRootKeyDown(event) {
        if (event.key !== 'F2') return
        if (isEditableTarget(event.target)) return
        const ids = selectedIdsOf(session.getState())
        if (ids.length !== 1) return
        const object = findObject(session.getState().document, ids[0])
        if (object === undefined) return
        event.preventDefault?.()
        void renameObject(object)
      }

      /* ── 订阅与卸载 ────────────────────────────────────────── */
      /**
       * P5：容器尺寸只由 ResizeObserver 报告，缓存进 `virtualViewportHeight`；
       * 滚动帧里不再读 clientHeight/getBoundingClientRect。
       *
       * 没有 ResizeObserver 的旧宿主：沿用挂载时读到的视口高度，滚动仍可用
       * （只是窗口高度不随面板缩放刷新，下次整树重绘会重新读一次）。
       */
      let virtualResizeObserver = null
      if (typeof globalThis.ResizeObserver === 'function') {
        virtualResizeObserver = new globalThis.ResizeObserver(() => {
          const height = Number.isFinite(body.clientHeight) ? body.clientHeight : 0
          virtualViewportHeight = height
          if (activeVirtualList !== null) activeVirtualList.resize(height)
        })
        virtualResizeObserver.observe(body)
      }
      const unsubscribe = session.subscribe(render)
      // 语言切换时整块左栏重新渲染（标题 getter 也随 t() 现算）。
      const unsubscribeLocale = subscribeLocale(() => render())
      const unsubscribeSolid =
        solidSession !== null && typeof solidSession.subscribe === 'function'
          ? solidSession.subscribe(render)
          : () => {}
      const unsubscribeSdf =
        sdfSession !== null && typeof sdfSession.subscribe === 'function'
          ? sdfSession.subscribe(render)
          : () => {}
      const unsubscribeFilters =
        filters !== null && typeof filters.subscribe === 'function'
          ? filters.subscribe(render)
          : () => {}
      const unsubscribeVisibility =
        visibility !== null && typeof visibility.subscribe === 'function'
          ? visibility.subscribe(render)
          : () => {}
      const unsubscribeRefresh =
        typeof options.subscribeRefresh === 'function'
          ? options.subscribeRefresh(render)
          : () => {}
      doc.addEventListener('keydown', onDocumentKeyDown)
      doc.addEventListener('pointerdown', onDocumentPointerDown, true)
      root.addEventListener('keydown', onRootKeyDown)
      render()

      return () => {
        unsubscribe()
        unsubscribeLocale()
        unsubscribeSolid()
        unsubscribeSdf()
        unsubscribeFilters()
        unsubscribeVisibility()
        unsubscribeRefresh()
        virtualResizeObserver?.disconnect?.()
        if (activeVirtualList !== null) {
          activeVirtualList.destroy()
          activeVirtualList = null
        }
        doc.removeEventListener('keydown', onDocumentKeyDown)
        doc.removeEventListener('pointerdown', onDocumentPointerDown, true)
        root.removeEventListener('keydown', onRootKeyDown)
        closeMenu()
        root.remove()
      }
    },
  }
}
