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
.bio-bim-head[hidden] {
  display: none;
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
  flex: 0 1 auto;
  min-width: 0;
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
.bio-bim-hint {
  position: absolute;
  right: var(--bio-space-2);
  bottom: var(--bio-space-1);
  z-index: 4;
  /* 直接画在画布上的标签：跟视口背景 tone 的画板走，而不是页面主题
     （浅色自适应背景 + 深色页面时，--bio-muted 会亮得几乎看不见）。 */
  color: var(--bio-viewport-legend-tick, var(--bio-muted));
  text-shadow: var(--bio-viewport-legend-shadow, none);
  font-size: var(--bio-font-xs);
  pointer-events: none;
}
/* 视口右键菜单项：底/边框/定位由共享 .bio-vcontext-menu 槽提供。 */
.bio-bim-menu-item {
  display: block;
  width: 100%;
  padding: 7px 10px;
  border: none;
  border-radius: var(--bio-radius-md);
  background: transparent;
  color: var(--bio-viewport-menu-item, var(--bio-text));
  font: inherit;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}
.bio-bim-menu-item:hover:not(:disabled) {
  background: var(--bio-viewport-menu-item-hover, var(--bio-hover));
}
.bio-bim-menu-item:disabled {
  opacity: 0.45;
  cursor: default;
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

/*
 * 多链接树：顶层每个链接一行（专业徽标 + 显示名 + 路径），下面才是该链接的
 * IFC 空间树。链接行是"哪份文件"的唯一入口，所以比构件行更重。
 */
.bio-bim-row.is-link {
  font-weight: 600;
  cursor: pointer;
}
.bio-bim-row.is-link:hover {
  background: var(--bio-row-hover);
}
.bio-bim-row.is-link.is-hidden {
  opacity: 0.45;
}
.bio-bim-discipline {
  flex: none;
  width: 18px;
  height: 18px;
  border-radius: var(--bio-radius-sm);
  background: var(--bio-accent-dim);
  color: var(--bio-text);
  font-size: var(--bio-font-xs);
  line-height: 18px;
  text-align: center;
}
.bio-bim-row-path {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  font-weight: 400;
}
/* 链接行的眼睛固定在行尾：长路径只压缩路径本身，不把按钮挤出可视区。 */
.bio-bim-row.is-link .bio-bim-eye {
  margin-left: auto;
}
.bio-bim-dirty {
  color: var(--bio-warn);
  font-size: var(--bio-font-xs);
}
/*
 * 文件组对话框（新建/打开/保存/另存为/导入/卸载共用）：
 * 字段行内排布、宽度按内容，错误条与平台对话框的 setError 并存（旧宿主
 * 没有 setError 时用它显示可操作原因）。
 */
.bio-bim-dialog-form {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
  min-width: 0;
}
.bio-bim-dialog-row {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  min-width: 0;
}
.bio-bim-dialog-label {
  flex: none;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-bim-dialog-input {
  flex: 1 1 auto;
  min-width: 0;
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
.bio-bim-dialog-input:focus-visible {
  outline: none;
  box-shadow: 0 0 0 1px var(--bio-focus-ring);
}
.bio-bim-dialog-error {
  margin: 0;
  color: var(--bio-error-text);
  font-size: var(--bio-font-xs);
  white-space: normal;
}
.bio-bim-dialog-hint {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  line-height: 1.6;
}
/* 复选行（剖切开关/翻转）：点击文字也能切换，勾选色走 accent token。 */
.bio-bim-dialog-check {
  cursor: pointer;
}
.bio-bim-dialog-check input {
  margin: 0;
  accent-color: var(--bio-accent);
}
.bio-bim-dialog-check .bio-bim-dialog-label {
  color: var(--bio-text);
}
/* 剖切对话框里的“当前：…”行，比普通说明更醒目、数字对齐。 */
.bio-bim-section-current {
  color: var(--bio-text);
  font-variant-numeric: tabular-nums;
}
/* 按属性着色对话框：当前规则一行用强调色，默认类型着色时退回次要色。 */
.bio-bim-dialog-rule {
  color: var(--bio-accent);
}
.bio-bim-dialog-rule[data-bim-color-rule="type"] {
  color: var(--bio-muted);
}
.bio-bim-dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--bio-space-1);
}
.bio-bim-dialog-btn {
  height: var(--bio-control-sm);
  padding: 0 var(--bio-space-3);
  border: 1px solid var(--bio-line-hover);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: inherit;
  font-size: var(--bio-font-xs);
  cursor: pointer;
}
.bio-bim-dialog-btn:hover {
  background: var(--bio-hover);
}
.bio-bim-dialog-btn.is-primary {
  border-color: var(--bio-accent-border);
  background: var(--bio-accent-dim);
}
.bio-bim-dialog-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
/*
 * 卸载对话框的链接列表：一行一份文件（显示名 / 专业 / 路径），点行选中，
 * 路径用次要色 + 省略号。
 */
.bio-bim-dialog-links {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  max-height: 260px;
  overflow: auto;
}
.bio-bim-dialog-link {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  padding: var(--bio-space-1) var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  cursor: pointer;
  min-width: 0;
}
.bio-bim-dialog-link.is-selected {
  border-color: var(--bio-accent-border);
  background: var(--bio-accent-dim);
}
.bio-bim-dialog-link-name {
  flex: none;
  font-weight: 600;
}
.bio-bim-dialog-link-path {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-bim-dialog-link-discipline {
  flex: none;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-bim-dialog-link-discipline {
  flex: none;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
/* 碰撞检查（M3）：数值 + 单位并排；底部结果列表行是按钮。 */
.bio-bim-dialog-inline {
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
  width: 100%;
  min-width: 0;
}
.bio-bim-dialog-inline .bio-bim-dialog-input:first-child {
  flex: 1 1 auto;
  min-width: 0;
}
.bio-bim-dialog-inline select {
  flex: none;
  width: 72px;
}
.bio-bim-clash-progress {
  color: var(--bio-warn);
  font-variant-numeric: tabular-nums;
}
.bio-bim-clash-empty {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--bio-space-3);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  text-align: center;
}
/* hidden 属性必须压过 flex：碰撞结果出现后空态要真正消失。 */
.bio-bim-clash-empty[hidden] {
  display: none;
}
.bio-bim-clash-rows {
  padding-top: 0;
}
.bio-bim-clash-row {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  width: 100%;
  box-sizing: border-box;
  padding: var(--bio-space-1) var(--bio-space-3);
  border: none;
  border-bottom: 1px solid var(--bio-line);
  background: transparent;
  color: var(--bio-text);
  font: inherit;
  font-size: var(--bio-font-xs);
  text-align: left;
  cursor: pointer;
  min-width: 0;
}
.bio-bim-clash-row:hover {
  background: var(--bio-control-bg);
}
.bio-bim-clash-row:focus-visible {
  outline: none;
  box-shadow: 0 0 0 1px var(--bio-focus-ring);
}
.bio-bim-clash-kind {
  flex: none;
  min-width: 96px;
  color: var(--bio-warn);
}
.bio-bim-clash-pair {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bio-bim-clash-point,
.bio-bim-clash-distance {
  flex: none;
  color: var(--bio-muted);
  font-variant-numeric: tabular-nums;
}
`
