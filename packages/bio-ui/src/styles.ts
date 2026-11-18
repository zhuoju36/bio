/**
 * 外壳样式。
 *
 * 以字符串形式内联注入，这样外壳既能被构建工具打包，
 * 也能在无构建的静态页面里直接用——UI 机制层不该强迫使用者引入 CSS 管线。
 *
 * 配色与项目其他部分一致（深色、低饱和、强调色 `#4cc2ff`）。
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

  height: 100%;
  color: var(--bio-text);
  background: var(--bio-bg);
  font: 13px/1.6 -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
}

.bio-shell {
  display: grid;
  grid-template-columns: 236px minmax(0, 1fr) 320px;
  grid-template-rows: minmax(0, 1fr) 26px;
  height: 100%;
}

/* ── 左栏 ────────────────────────────────────────────── */

.bio-rail {
  grid-row: 1;
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 16px 14px;
  background: var(--bio-panel);
  border-right: 1px solid var(--bio-line);
  overflow-y: auto;
}

.bio-rail-header h1 {
  margin: 0;
  font-size: 19px;
  letter-spacing: 0.04em;
  color: var(--bio-accent);
}

.bio-rail-subtitle {
  margin: 2px 0 0;
  font-size: 11px;
  color: var(--bio-muted);
}

.bio-rail-section h2 {
  margin: 0 0 7px;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--bio-muted);
}

.bio-workspace-select {
  width: 100%;
  padding: 6px 8px;
  border: 1px solid var(--bio-line);
  border-radius: 4px;
  background: #0d1218;
  color: var(--bio-text);
  font: inherit;
}

.bio-activity {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.bio-activity-empty {
  color: var(--bio-muted);
  font-size: 11px;
}

.bio-activity-button {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.bio-activity-button:hover {
  background: #0d1218;
  border-color: var(--bio-line);
  color: var(--bio-text);
}

.bio-activity-button.is-active {
  background: var(--bio-accent-dim);
  border-color: var(--bio-accent);
  color: var(--bio-text);
}

.bio-activity-icon {
  width: 16px;
  text-align: center;
  opacity: 0.85;
}

.bio-rail-spacer {
  flex: 1;
}

.bio-rail-footer {
  border-top: 1px solid var(--bio-line);
  padding-top: 10px;
}

.bio-rail-action {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  cursor: pointer;
}

.bio-rail-action:hover {
  background: #0d1218;
  border-color: var(--bio-line);
  color: var(--bio-text);
}

.bio-rail-action-icon {
  width: 16px;
  text-align: center;
}

/* ── 槽位 ────────────────────────────────────────────── */

.bio-slot {
  grid-row: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  border-right: 1px solid var(--bio-line);
  background: var(--bio-bg);
}

.bio-slot-right {
  border-right: none;
  border-left: 1px solid var(--bio-line);
  background: var(--bio-panel);
}

.bio-slot.is-hidden {
  display: none;
}

.bio-slot.is-empty {
  display: none;
}

.bio-slot-tabs {
  display: flex;
  gap: 2px;
  padding: 6px 8px 0;
  border-bottom: 1px solid var(--bio-line);
  overflow-x: auto;
  flex: none;
}

.bio-tab {
  padding: 5px 11px;
  border: 1px solid transparent;
  border-bottom: none;
  border-radius: 4px 4px 0 0;
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}

.bio-tab:hover {
  color: var(--bio-text);
}

.bio-tab.is-active {
  background: #0d1218;
  border-color: var(--bio-line);
  color: var(--bio-text);
}

.bio-tab.is-flash {
  color: var(--bio-accent);
}

.bio-slot-body {
  flex: 1;
  min-height: 0;
  position: relative;
  overflow: auto;
}

/* ── 状态栏 ──────────────────────────────────────────── */

.bio-status {
  grid-column: 1 / -1;
  grid-row: 2;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 0 12px;
  border-top: 1px solid var(--bio-line);
  background: var(--bio-panel);
  color: var(--bio-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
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
  background: #0d1218;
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
  background: #0d1218;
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
  background: #0d1218;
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
  background: #0d1218;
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
