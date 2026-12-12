/**
 * 指标看板 / 功能区状态色的样式（ADR-0067 M1 §3）。
 *
 * 与场地/日照面板同一口径：颜色一律走 `var(--bio-*)` token，插件里不写死色值
 * ——深色/浅色主题由外壳按 `data-theme` 切换，写死颜色会在另一套主题下变成
 * 补丁块。状态灯三档语义与引擎的 `site.status` 一一对应：
 *
 * | 状态 | 类 | 语义 |
 * |---|---|---|
 * | `ok` | `.bio-metrics-status.is-ok` | 已绑定用地且全部达标（绿） |
 * | `over` | `.bio-metrics-status.is-over` | 已绑定但有超限项（红） |
 * | `unbound` | `.bio-metrics-status.is-unbound` | 未绑定用地红线（灰） |
 *
 * 布局沿用右栏参数面板：纵向分段（汇总 / 分业态 / 约束与超限 / 脚注），段间
 * 1px `--bio-line` 分隔。
 */

/** 样式注入 id（宿主 `injectStylesOnce` 的去重键）。 */
export const METRICS_STYLE_ID = 'bio-plugin-metrics.styles'

/** 面板 CSS。 */
export const METRICS_STYLES = `
.bio-metrics-panel {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
  padding: var(--bio-space-2);
  color: var(--bio-text);
  font: var(--bio-font-ui, 11.5px) / 1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
  overflow: auto;
}

.bio-metrics-header {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
}

.bio-metrics-status {
  padding: 1px var(--bio-space-1);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm, 3px);
  color: var(--bio-muted);
  white-space: nowrap;
}

.bio-metrics-status.is-ok {
  color: var(--bio-ok);
  border-color: var(--bio-ok);
}

.bio-metrics-status.is-over {
  color: var(--bio-error);
  border-color: var(--bio-error);
}

.bio-metrics-status.is-unbound {
  color: var(--bio-muted);
}

.bio-metrics-notice {
  margin: 0;
  color: var(--bio-warn);
}

.bio-metrics-section {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  padding-bottom: var(--bio-space-2);
  border-bottom: 1px solid var(--bio-line);
}

.bio-metrics-section:last-of-type {
  border-bottom: none;
}

.bio-metrics-section-title {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs, 10.5px);
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.bio-metrics-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: baseline;
  gap: var(--bio-space-1);
}

.bio-metrics-label {
  color: var(--bio-text-dim);
  white-space: nowrap;
}

.bio-metrics-value {
  color: var(--bio-text);
  font-variant-numeric: tabular-nums;
  text-align: right;
  white-space: nowrap;
}

.bio-metrics-value.is-kpi {
  font-size: var(--bio-font-lg, 13px);
  font-weight: 600;
}

.bio-metrics-value.is-over,
.bio-metrics-row.is-over .bio-metrics-label,
.bio-metrics-warning.is-over {
  color: var(--bio-error);
}

.bio-metrics-table {
  width: 100%;
  border-collapse: collapse;
  font-variant-numeric: tabular-nums;
}

.bio-metrics-table th,
.bio-metrics-table td {
  padding: 2px var(--bio-space-1);
  border-bottom: 1px solid var(--bio-table-line, var(--bio-line));
  text-align: right;
  white-space: nowrap;
}

.bio-metrics-table th:first-child,
.bio-metrics-table td:first-child {
  text-align: left;
}

.bio-metrics-table th {
  color: var(--bio-muted);
  font-weight: 600;
}

.bio-metrics-table td.bio-metrics-empty {
  color: var(--bio-muted);
  text-align: center;
}

.bio-metrics-warnings {
  margin: 0;
  padding-left: var(--bio-space-3);
  color: var(--bio-text-dim);
}

.bio-metrics-warnings > li {
  margin: 2px 0;
}

.bio-metrics-note {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs, 10.5px);
  white-space: pre-line;
}

/* ── M2：快照与导出 ─────────────────────────────────────────── */

.bio-metrics-actions {
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
}

.bio-metrics-input,
.bio-metrics-select {
  flex: 1 1 auto;
  min-width: 0;
  padding: 2px var(--bio-space-1);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm, 3px);
  background: var(--bio-control-bg, var(--bio-panel));
  color: var(--bio-text);
  font: inherit;
}

.bio-metrics-button {
  flex: 0 0 auto;
  padding: 2px var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm, 3px);
  background: var(--bio-control-bg, var(--bio-panel));
  color: var(--bio-text);
  font: inherit;
  cursor: pointer;
}

.bio-metrics-button:hover {
  background: var(--bio-row-hover, transparent);
}

.bio-metrics-snapshot-list {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  margin: 0;
  padding: 0;
  list-style: none;
}

.bio-metrics-snapshot-row {
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
}

.bio-metrics-snapshot-button {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  padding: 2px var(--bio-space-1);
  border: 1px solid transparent;
  border-radius: var(--bio-radius-sm, 3px);
  background: transparent;
  color: var(--bio-text-dim);
  font: inherit;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.bio-metrics-snapshot-button:hover {
  border-color: var(--bio-line);
}

.bio-metrics-snapshot-button.is-selected {
  border-color: var(--bio-accent);
  color: var(--bio-text);
}

.bio-metrics-remove {
  flex: 0 0 auto;
  padding: 1px var(--bio-space-1);
  border: 1px solid transparent;
  border-radius: var(--bio-radius-sm, 3px);
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  cursor: pointer;
}

.bio-metrics-remove:hover {
  color: var(--bio-error);
}

.bio-metrics-snapshot-note,
.bio-metrics-export-status {
  margin: 0;
}

.bio-metrics-note.is-warn {
  color: var(--bio-warn);
}

.bio-metrics-comparison {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
}
`
