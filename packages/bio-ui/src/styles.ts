/**
 * 外壳样式。
 *
 * 以字符串形式内联注入，这样外壳既能被构建工具打包，
 * 也能在无构建的静态页面里直接用——UI 机制层不该强迫使用者引入 CSS 管线。
 *
 * 配色与密度对齐设计稿 `docs/ui-mockups/01-main.html`：
 *
 *  - 面板标题 11.5px、正文 12.5–13px；
 *  - 表格行高 26px、状态栏 26px、AI 条 38px；
 *  - 数字一律 `font-variant-numeric: tabular-nums`（对齐是表格可读性的前提）。
 *
 * 尺寸不是写死的：左/右栏宽度、底栏高度由 `createShell` 写到 `.bio-shell`
 * 的 CSS 变量上（`--bio-left-width` 等），拖拽/持久化只改状态，不改样式表。
 */
export const SHELL_STYLES = `
.bio-root {
  --bio-bg: #10151c;
  --bio-panel: #161d26;
  --bio-line: #26313d;
  --bio-text: #d8e2ec;
  --bio-muted: #7d8b9a;
  --bio-accent: #4cc2ff;
  --bio-accent-dim: #1d4a63;
  --bio-warn: #ffb454;
  --bio-error: #ff6b6b;
  --bio-ok: #5dd39e;
  /* 表格与控件内部色（设计稿 row / row-alt / sel） */
  --bio-row: #141b23;
  --bio-row-alt: #121820;
  --bio-sel: #17384a;
  --bio-field: #0d1218;
  --bio-bar: #0f1620;

  height: 100%;
  color: var(--bio-text);
  background: var(--bio-bg);
  font: 12.5px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
    "Microsoft YaHei", sans-serif;
  -webkit-font-smoothing: antialiased;
}

.bio-shell {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

/* ── 三栏 + 底部 + AI + 状态（外层是纵向 flex） ─────────────
 *
 * 用 flex 而不是 grid-template-areas：槽位可以隐藏（左栏没有面板时不留空条），
 * flex 下 display:none 的栏自然不再占位，不需要在网格模板里补 0 宽度。
 */

.bio-main-row {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
}

.bio-slot {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--bio-panel);
}

.bio-slot.is-hidden {
  display: none;
}

.bio-slot-left {
  flex: 0 0 var(--bio-left-width, 248px);
  width: var(--bio-left-width, 248px);
  border-right: 1px solid var(--bio-line);
}

.bio-slot-main {
  flex: 1 1 auto;
  background: var(--bio-field);
}

.bio-slot-right {
  flex: 0 0 var(--bio-right-width, 312px);
  width: var(--bio-right-width, 312px);
  border-left: 1px solid var(--bio-line);
}

.bio-slot-bottom {
  flex: 0 0 var(--bio-bottom-height, 148px);
  height: var(--bio-bottom-height, 148px);
  border-top: 1px solid var(--bio-line);
}

/* ── AI 条（38px 常驻；输入框与上下文 chip 由 AI 插件渲染） ── */

.bio-slot-ai {
  flex: 0 0 38px;
  height: 38px;
  flex-direction: row;
  align-items: center;
  gap: 9px;
  padding: 0 12px;
  background: var(--bio-bar);
  border-top: 1px solid #2a6a8c;
  border-bottom: 1px solid var(--bio-accent-dim);
}

.bio-slot-ai .bio-slot-head {
  display: none;
}

.bio-ai-star {
  flex: none;
  color: var(--bio-accent);
  font-size: 15px;
  line-height: 1;
}

.bio-ai-body {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  overflow: hidden;
}

.bio-ai-placeholder {
  color: var(--bio-muted);
  font-size: 13px;
}

.bio-ai-input {
  flex: 1;
  min-width: 0;
  padding: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--bio-text);
  font: inherit;
  font-size: 13.5px;
}

.bio-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border: 1px solid var(--bio-line);
  border-radius: 999px;
  background: #131c26;
  color: #a9b8c6;
  font-size: 11.5px;
  white-space: nowrap;
}

.bio-chip.is-accent {
  border-color: #2a6a8c;
  color: #bfe6ff;
}

.bio-chip.is-num {
  font-variant-numeric: tabular-nums;
}

/* ── 拖动分隔条 ─────────────────────────────────────────── */

.bio-splitter {
  flex: 0 0 3px;
  background: var(--bio-line);
  opacity: 0.7;
  position: relative;
  z-index: 5;
}

.bio-splitter:hover {
  background: var(--bio-accent);
  opacity: 1;
}

.bio-splitter.is-hidden {
  display: none;
}

.bio-splitter-left,
.bio-splitter-right {
  cursor: col-resize;
}

.bio-splitter-bottom {
  cursor: row-resize;
}

/* ── 左栏（平台所有：标题/工作区/设置 + 插件面板） ─────────── */

.bio-rail-header {
  flex: none;
  padding: 9px 10px 5px;
}

.bio-rail-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.bio-rail-title {
  margin: 0;
  font-size: 14px;
  font-weight: 650;
  letter-spacing: 0.04em;
  color: var(--bio-accent);
}

.bio-rail-subtitle {
  margin: 2px 0 0;
  font-size: 11px;
  color: var(--bio-muted);
}

.bio-rail-actions {
  display: flex;
  gap: 2px;
}

.bio-rail-workspace {
  flex: none;
  padding: 0 10px 8px;
}

.bio-workspace-select {
  width: 100%;
  padding: 4px 7px;
  border: 1px solid var(--bio-line);
  border-radius: 5px;
  background: #121922;
  color: var(--bio-text);
  font: inherit;
  font-size: 12px;
}

.bio-workspace-select:focus {
  outline: none;
  border-color: var(--bio-accent);
}

/* 左栏活动栏：同一时刻只显示一个左栏面板，图标+标题切换 */
.bio-left-activity {
  flex: none;
  display: flex;
  gap: 2px;
  padding: 0 8px 6px;
  overflow-x: auto;
}

.bio-left-tab {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
}

.bio-left-tab:hover {
  background: #121922;
  border-color: var(--bio-line);
  color: var(--bio-text);
}

.bio-left-tab.is-active {
  background: var(--bio-accent-dim);
  border-color: #2a6a8c;
  color: #dff3ff;
}

.bio-left-tab-icon {
  opacity: 0.9;
}

/* ── 槽位头 / 标签 ─────────────────────────────────────── */

.bio-slot-head {
  flex: none;
  display: flex;
  align-items: flex-end;
  height: 30px;
  padding: 0 8px;
  border-bottom: 1px solid var(--bio-line);
  background: var(--bio-panel);
}

.bio-slot-tabs {
  display: flex;
  align-items: flex-end;
  gap: 2px;
  flex: 1;
  min-width: 0;
  height: 100%;
  overflow-x: auto;
}

.bio-slot-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  padding-left: 6px;
  height: 100%;
}

.bio-tab {
  padding: 5px 11px;
  border: 1px solid transparent;
  border-bottom: none;
  border-radius: 6px 6px 0 0;
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: 11.5px;
  letter-spacing: 0.2px;
  cursor: pointer;
  white-space: nowrap;
}

.bio-tab:hover {
  color: var(--bio-text);
}

.bio-tab.is-active {
  background: var(--bio-bg);
  border-color: var(--bio-line);
  color: var(--bio-text);
  margin-bottom: -1px;
}

.bio-tab.is-flash {
  color: var(--bio-accent);
}

.bio-icon-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
}

.bio-icon-button:hover {
  background: #121922;
  border-color: var(--bio-line);
  color: var(--bio-text);
}

.bio-slot-body {
  flex: 1 1 auto;
  min-height: 0;
  position: relative;
  overflow: auto;
}

/* 画布自己管理滚动/缩放，外壳不要再套一层滚动 */
.bio-slot-main > .bio-slot-body {
  overflow: hidden;
}

/* ── 堆叠槽位（右栏默认：属性/分析/结果三段常驻） ─────────
 *
 * 对齐设计稿 01-main.html 的右栏：没有全局标签栏，每段一个 28px 标题行，
 * 段间 1px 分隔线。最后一段（结果）flex:1 吃掉剩余高度并自滚；其余段
 * 按内容高度、封顶 240px 后自滚——窗口矮时先保结果，属性/分析在段内滚。
 */
.bio-slot.is-stack > .bio-slot-head {
  display: none;
}

.bio-slot.is-stack > .bio-slot-body {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.bio-stack-section {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  min-height: 0;
  border-bottom: 1px solid var(--bio-line);
}

.bio-stack-section:last-child {
  border-bottom: none;
}

/* 最后一段：吃掉剩余高度（设计稿里是"结果"段） */
.bio-stack-section.is-grow {
  flex: 1 1 auto;
}

.bio-stack-section-head {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 28px;
  padding: 0 10px;
  color: var(--bio-muted);
  font-size: 11.5px;
  letter-spacing: 0.6px;
  text-transform: uppercase;
  cursor: pointer;
  user-select: none;
}

.bio-stack-section-head:hover {
  background: #141c25;
  color: var(--bio-text);
}

.bio-stack-section-head.is-flash {
  color: var(--bio-accent);
}

.bio-stack-section-head:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 1px var(--bio-accent-dim);
}

.bio-stack-section-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bio-stack-section-side {
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
  max-width: 60%;
}

/* 标题右侧的状态位：外壳只留位置，内容由面板自己渲染（例如"已求解 · 70 ms"） */
.bio-stack-section-meta {
  overflow: hidden;
  color: var(--bio-muted);
  font-size: 11px;
  letter-spacing: 0;
  text-transform: none;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bio-stack-section-arrow {
  width: 10px;
  font-size: 10px;
  line-height: 1;
  text-align: center;
}

/* 组内多面板时的"组内切换"下拉：小、无边框感，不抢标题的视觉重量 */
.bio-stack-section-select {
  max-width: 96px;
  padding: 0 2px;
  border: 1px solid var(--bio-line);
  border-radius: 3px;
  background: var(--bio-field);
  color: var(--bio-muted);
  font: inherit;
  font-size: 10.5px;
  letter-spacing: 0;
  text-transform: none;
}

.bio-stack-section-select:hover,
.bio-stack-section-select:focus {
  border-color: var(--bio-accent-dim);
  color: var(--bio-text);
  outline: none;
}

.bio-stack-section-body {
  flex: 0 1 auto;
  min-height: 0;
  max-height: 240px;
  overflow: auto;
}

/* 结果段吃掉剩余高度，不再封顶 */
.bio-stack-section.is-grow > .bio-stack-section-body {
  flex: 1 1 auto;
  max-height: none;
}

.bio-stack-section-body[hidden] {
  display: none;
}

/* ── 区域（组合点） ────────────────────────────────────── */

.bio-region {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.bio-region-item {
  min-width: 0;
}

/* ── 状态栏（26px） ─────────────────────────────────────── */

.bio-status {
  flex: 0 0 26px;
  height: 26px;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 0 10px;
  background: #0c1117;
  border-top: 1px solid var(--bio-line);
  color: var(--bio-muted);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}

.bio-status-toggles {
  display: flex;
  align-items: center;
  gap: 3px;
  margin-left: auto;
}

.bio-status-toggle {
  padding: 1px 6px;
  border: 1px solid var(--bio-line);
  border-radius: 4px;
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: 10.5px;
  line-height: 1.5;
  cursor: pointer;
}

.bio-status-toggle:hover {
  color: var(--bio-text);
  border-color: #3a4b5c;
}

.bio-status-toggle.is-active {
  background: var(--bio-accent-dim);
  border-color: #2a6a8c;
  color: #bfe6ff;
}

.bio-status-toggle:disabled {
  opacity: 0.35;
  cursor: default;
}

/* ── 提示 ────────────────────────────────────────────── */

.bio-toasts {
  position: fixed;
  right: 16px;
  bottom: 40px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  z-index: 40;
  pointer-events: none;
}

.bio-toast {
  padding: 8px 12px;
  border-radius: 4px;
  border: 1px solid var(--bio-line);
  background: #1a222c;
  color: var(--bio-text);
  font-size: 12px;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
  transition: opacity 0.24s ease, transform 0.24s ease;
}

.bio-toast-error {
  border-color: var(--bio-error);
  color: #ffd7d7;
}

.bio-toast.is-leaving {
  opacity: 0;
  transform: translateY(4px);
}

/* ── 表格（底栏面板复用；行高 26px、数字等宽） ───────────── */

.bio-num {
  font-variant-numeric: tabular-nums;
}

.bio-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}

.bio-table th,
.bio-table td {
  height: 26px;
  padding: 0 10px;
  border-bottom: 1px solid #1b232d;
  text-align: left;
  white-space: nowrap;
}

.bio-table th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--bio-row);
  color: var(--bio-muted);
  font-weight: 500;
  font-size: 11.5px;
  letter-spacing: 0.3px;
}

.bio-table tbody tr:nth-child(even) td {
  background: var(--bio-row-alt);
}

.bio-table tbody tr.is-selected td {
  background: var(--bio-sel);
}

.bio-table tbody tr:hover td {
  background: #18222d;
}

.bio-edit {
  color: var(--bio-accent);
  text-decoration: underline dotted;
  text-underline-offset: 2px;
  cursor: pointer;
}

/* ── 设置面板（导航 + 内容栏） ───────────────────────────
 *
 * 布局参照 DeepSeek Harness：左侧是分区导航，右侧是内容栏，
 * 一次只看一个分区。每个插件一块分区，表单由 schema 派生。
 */

.bio-settings {
  position: fixed;
  inset: 0;
  display: none;
  align-items: center;
  justify-content: center;
  background: rgba(8, 11, 15, 0.62);
  z-index: 30;
}

.bio-settings.is-open {
  display: flex;
}

.bio-settings-panel {
  width: min(920px, calc(100vw - 64px));
  height: min(640px, calc(100vh - 64px));
  display: grid;
  grid-template-columns: 232px minmax(0, 1fr);
  grid-template-rows: 48px minmax(0, 1fr);
  background: var(--bio-panel);
  border: 1px solid var(--bio-line);
  border-radius: 8px;
  overflow: hidden;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.5);
}

.bio-settings-header {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 16px;
  border-bottom: 1px solid var(--bio-line);
  background: #131a22;
}

.bio-settings-header h2 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.04em;
}

.bio-settings-close {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 1px solid var(--bio-line);
  border-radius: 4px;
  background: var(--bio-field);
  color: var(--bio-muted);
  font: inherit;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}

.bio-settings-close:hover {
  color: var(--bio-text);
  border-color: var(--bio-accent-dim);
}

.bio-settings-nav {
  border-right: 1px solid var(--bio-line);
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.bio-settings-nav-item {
  display: block;
  width: 100%;
  padding: 7px 10px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.bio-settings-nav-item:hover {
  background: var(--bio-field);
  color: var(--bio-text);
}

.bio-settings-nav-item.is-active {
  background: var(--bio-accent-dim);
  border-color: var(--bio-accent);
  color: var(--bio-text);
}

.bio-settings-body {
  overflow-y: auto;
  padding: 20px 24px 32px;
}

.bio-settings-section + .bio-settings-section {
  margin-top: 18px;
  padding-top: 18px;
  border-top: 1px solid var(--bio-line);
}

.bio-settings-section h3 {
  margin: 0 0 4px;
  font-size: 13px;
  font-weight: 600;
  color: var(--bio-text);
}

.bio-settings-section > p {
  margin: 0 0 14px;
  font-size: 12px;
  color: var(--bio-muted);
}

/* ── 配置表单（由 schema 派生，插件不写界面代码） ───────── */

.bio-config-field {
  display: block;
  margin-bottom: 16px;
  max-width: 420px;
}

.bio-config-field > .bio-config-label {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 6px;
  font-size: 12px;
  color: var(--bio-text);
}

.bio-config-hint {
  font-size: 11px;
  color: var(--bio-muted);
}

.bio-config-override {
  font-size: 10px;
  color: var(--bio-warn);
  border: 1px solid #4a3a1c;
  border-radius: 3px;
  padding: 0 4px;
}

.bio-config-field input[type="text"],
.bio-config-field input[type="number"],
.bio-config-field select {
  width: 100%;
  padding: 6px 9px;
  border: 1px solid var(--bio-line);
  border-radius: 4px;
  background: var(--bio-field);
  color: var(--bio-text);
  font: inherit;
  font-size: 12px;
}

.bio-config-field input:focus,
.bio-config-field select:focus {
  outline: none;
  border-color: var(--bio-accent);
}

.bio-config-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}

/* 布尔字段：复选框与标签同一行 */
.bio-config-field:has(> input[type="checkbox"]) {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}

.bio-config-field:has(> input[type="checkbox"]) > input[type="checkbox"] {
  margin: 0;
  transform: translateY(1px);
}

.bio-config-field:has(> input[type="checkbox"]) > .bio-config-label {
  margin-bottom: 0;
}

.bio-config-actions {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-top: 18px;
  padding-top: 14px;
  border-top: 1px solid var(--bio-line);
}

.bio-config-status {
  font-size: 11px;
  color: var(--bio-muted);
}

.bio-config-status.is-error {
  color: var(--bio-error);
}

.bio-config-status.is-ok {
  color: var(--bio-accent);
}

.bio-muted {
  color: var(--bio-muted);
}

/* ── 面板通用件（供插件面板复用，避免各自重写） ───────── */

.bio-field {
  display: block;
  margin-bottom: 12px;
}

.bio-field > span {
  display: block;
  margin-bottom: 5px;
  font-size: 12px;
  color: var(--bio-muted);
}

.bio-field select,
.bio-field input[type="text"],
.bio-field input[type="number"] {
  width: 100%;
  padding: 6px 8px;
  border: 1px solid var(--bio-line);
  border-radius: 4px;
  background: var(--bio-field);
  color: var(--bio-text);
  font: inherit;
}

.bio-field input[type="range"] {
  width: 100%;
  accent-color: var(--bio-accent);
}

.bio-field-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}

.bio-button {
  padding: 6px 12px;
  border: 1px solid var(--bio-accent-dim);
  border-radius: 4px;
  background: #14283a;
  color: var(--bio-accent);
  font: inherit;
  cursor: pointer;
}

.bio-button:hover {
  background: #1a3348;
}

.bio-button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.bio-panel-pad {
  padding: 12px 14px;
}

.bio-kv {
  margin: 0;
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 3px 12px;
  font-variant-numeric: tabular-nums;
}

.bio-kv dt {
  color: var(--bio-muted);
}

.bio-kv dd {
  margin: 0;
  text-align: right;
}

.bio-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
}
`
