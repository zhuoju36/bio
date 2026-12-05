/**
 * BIM 面板样式（深色，与 bio-ui token 对齐）。
 *
 * 客户端插件不 import `bio-ui`，样式通过宿主 `api.injectStylesOnce` 注入。
 * **颜色一律走 `var(--bio-*)`**（P0 设计 token 门禁：新代码不允许裸色值）；
 * 间距/圆角优先用 token，纯结构性数值（1px 边框、z-index、栅格列宽）保留
 * 字面量。类名统一 `bio-bim-` 前缀，避免与结构工作台/CAD 面板撞名。
 */

export const BIM_STYLES = `
.bio-bim-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  color: var(--bio-text);
  font: var(--bio-font-sm) / 1.45 system-ui, -apple-system, "Segoe UI", sans-serif;
}
.bio-bim-head {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  padding: var(--bio-space-2) var(--bio-space-3);
  border-bottom: 1px solid var(--bio-line);
}
.bio-bim-title-row {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
}
.bio-bim-title {
  font-weight: 600;
  letter-spacing: 0.2px;
}
.bio-bim-spacer {
  flex: 1 1 auto;
}
.bio-bim-muted {
  color: var(--bio-muted);
}
.bio-bim-input {
  width: 100%;
  height: var(--bio-control-sm);
  box-sizing: border-box;
  padding: 0 var(--bio-space-1);
  border: 1px solid var(--bio-line-hover);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: inherit;
  font-size: var(--bio-font-xs);
}
.bio-bim-input:focus-visible {
  outline: none;
  box-shadow: 0 0 0 1px var(--bio-focus-ring);
}
.bio-bim-button {
  flex: none;
  height: var(--bio-control-sm);
  padding: 0 var(--bio-space-2);
  border: 1px solid var(--bio-accent-border);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-accent-dim);
  color: var(--bio-text);
  font: inherit;
  font-size: var(--bio-font-xs);
  cursor: pointer;
}
.bio-bim-button:hover {
  background: var(--bio-hover);
}
.bio-bim-button:disabled {
  opacity: 0.5;
  cursor: default;
}
.bio-bim-button.is-ghost {
  border-color: var(--bio-line);
  background: transparent;
}
.bio-bim-path-row {
  display: flex;
  gap: var(--bio-space-1);
}
.bio-bim-search-row {
  display: flex;
  gap: var(--bio-space-1);
  align-items: center;
}
.bio-bim-rows {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: var(--bio-space-1) 0 var(--bio-space-3);
}
/*
 * 虚拟化：inner 撑开总高度（行数 × 行高），行绝对定位在内容坐标系。
 * 行高必须与 tree-window.js 的 TREE_ROW_HEIGHT（23）一致——固定行高是
 * scrollTop ↔ 行号 O(1) 映射的前提。
 */
.bio-bim-rows-inner {
  position: relative;
  width: 100%;
}
.bio-bim-row {
  position: absolute;
  left: 0;
  right: 0;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 5px;
  height: 23px;
  padding-right: var(--bio-space-2);
  white-space: nowrap;
  cursor: default;
  user-select: none;
}
.bio-bim-row.is-element {
  cursor: pointer;
}
.bio-bim-row.is-element:hover {
  background: var(--bio-row-hover);
}
.bio-bim-row.is-selected {
  background: var(--bio-sel);
  box-shadow: inset 2px 0 0 var(--bio-accent);
}
.bio-bim-row.is-hidden {
  opacity: 0.45;
}
.bio-bim-row.is-match .bio-bim-row-label {
  color: var(--bio-warn);
}
.bio-bim-arrow {
  flex: none;
  width: 14px;
  text-align: center;
  color: var(--bio-muted);
}
.bio-bim-eye {
  flex: none;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  line-height: 18px;
  text-align: center;
  cursor: pointer;
}
.bio-bim-eye:hover {
  background: var(--bio-line);
  color: var(--bio-text);
}
.bio-bim-row-label {
  overflow: hidden;
  text-overflow: ellipsis;
}
.bio-bim-row-kind {
  flex: none;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-bim-badge {
  flex: none;
  margin-left: auto;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-bim-status {
  flex: none;
  padding: var(--bio-space-1) var(--bio-space-3);
  border-top: 1px solid var(--bio-line);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bio-bim-error {
  color: var(--bio-error-text);
  white-space: normal;
}
.bio-bim-empty {
  padding: var(--bio-space-5) var(--bio-space-4);
  color: var(--bio-muted);
  line-height: 1.7;
  text-align: center;
}
.bio-bim-props {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
.bio-bim-props-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: var(--bio-space-2) var(--bio-space-3) var(--bio-space-3);
}
.bio-bim-field {
  display: grid;
  grid-template-columns: 84px 1fr;
  gap: var(--bio-space-1);
  padding: 3px 0;
}
.bio-bim-field-name {
  color: var(--bio-muted);
  /* IFC 实体名（IFCMECHANICALFASTENER）比 84px 列宽长，必须换行，否则会
     盖住右侧计数（多选类型统计里最容易看到）。 */
  overflow-wrap: anywhere;
}
.bio-bim-field-value {
  overflow-wrap: anywhere;
}
.bio-bim-set {
  margin-top: var(--bio-space-3);
  border-top: 1px solid var(--bio-line);
  padding-top: var(--bio-space-2);
}
.bio-bim-set-title {
  margin: 0 0 var(--bio-space-1);
  font-weight: 600;
  color: var(--bio-text);
  font-size: var(--bio-font-sm);
}
.bio-bim-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--bio-font-xs);
}
.bio-bim-table th,
.bio-bim-table td {
  padding: 3px var(--bio-space-1) 3px 0;
  border-bottom: 1px solid var(--bio-table-line);
  text-align: left;
  vertical-align: top;
}
.bio-bim-table th {
  color: var(--bio-muted);
  font-weight: 500;
  width: 42%;
}
.bio-bim-viewport {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--bio-bg);
}
.bio-bim-canvas {
  position: absolute;
  inset: 0;
}
.bio-bim-viewport-status {
  position: absolute;
  left: var(--bio-space-2);
  top: var(--bio-space-1);
  z-index: 4;
  padding: 3px var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-status-bg);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  pointer-events: none;
}
.bio-bim-viewport-empty {
  position: absolute;
  inset: 0;
  z-index: 3;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--bio-muted);
  background: var(--bio-bg);
  text-align: center;
  line-height: 1.8;
}
.bio-bim-drop {
  position: absolute;
  inset: var(--bio-space-1);
  z-index: 6;
  display: none;
  align-items: center;
  justify-content: center;
  border: 2px dashed var(--bio-accent);
  border-radius: var(--bio-radius-lg);
  background: var(--bio-surface);
  color: var(--bio-text);
  font-size: var(--bio-font-sm);
  pointer-events: none;
}
.bio-bim-drop.is-active {
  display: flex;
}
.bio-bim-hint {
  position: absolute;
  right: var(--bio-space-2);
  bottom: var(--bio-space-1);
  z-index: 4;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  pointer-events: none;
}
/*
 * 框选矩形：颜色/线型只由 class 决定（token），几何由视口面板按指针坐标
 * 写 left/top/width/height。窗口=accent 蓝实线；交叉=ok 绿虚线。
 */
.bio-bim-vbox {
  position: absolute;
  display: none;
  z-index: 8;
  box-sizing: border-box;
  pointer-events: none;
  border-radius: var(--bio-radius-sm);
}
.bio-bim-vbox.is-window {
  border: 1px solid var(--bio-accent);
  background: color-mix(in srgb, var(--bio-accent) 12%, transparent);
}
.bio-bim-vbox.is-crossing {
  border: 1px dashed var(--bio-ok);
  background: color-mix(in srgb, var(--bio-ok) 12%, transparent);
}
.bio-bim-vbox-label {
  position: absolute;
  left: 0;
  top: -20px;
  padding: 2px var(--bio-space-1);
  border: 1px solid currentColor;
  border-radius: var(--bio-radius-sm);
  background: var(--bio-status-bg);
  color: var(--bio-accent);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
  white-space: nowrap;
}
.bio-bim-vbox.is-crossing .bio-bim-vbox-label {
  color: var(--bio-ok);
}
/* 矩形贴到画布顶部时标签放进框内，避免负 top 被 overflow:hidden 裁掉。 */
.bio-bim-vbox-label.is-inside {
  top: 2px;
  left: 2px;
}
.bio-bim-multi-summary {
  padding: var(--bio-space-2) 0 var(--bio-space-1);
  font-weight: 600;
  color: var(--bio-text);
}
.bio-bim-multi-types {
  margin-top: var(--bio-space-1);
}
/*
 * 多选类型统计：类型名可以很长（IFCMECHANICALFASTENER），让名称列吃满
 * 剩余宽度、计数列只占内容宽，比固定 84px 名称列 + 换行三行好读。
 */
.bio-bim-multi-types .bio-bim-field {
  grid-template-columns: 1fr auto;
}
`
