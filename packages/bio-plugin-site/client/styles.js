/**
 * 场地面板的样式（只使用外壳的设计 token）。
 *
 * 与日照面板同一口径：颜色一律走 `var(--bio-*)`，不在插件里写死色值——深色/
 * 浅色主题由外壳按 `data-theme` 切；插件写死颜色会在另一套主题下变成补丁块。
 * 测试用的 DOM 替身不检查样式，所以这里只要求"真实外壳里 token 一定存在"。
 *
 * 布局：纵向四段（场地参数 / 用地红线 / 退距控制线 / 控高与包络）+ 摘要与脚注。
 * 段与段之间用 1px `--bio-line` 分隔，与右栏其它参数面板一致。
 */

export const SITE_STYLE_ID = 'bio-plugin-site.styles'

/** 面板与罗盘的 CSS。 */
export const SITE_STYLES = `
.bio-site-panel {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
  padding: var(--bio-space-2);
  color: var(--bio-text);
  font: var(--bio-font-ui, 11.5px) / 1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
  overflow: auto;
}

.bio-site-section {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  padding-bottom: var(--bio-space-2);
  border-bottom: 1px solid var(--bio-line);
}

.bio-site-section:last-of-type {
  border-bottom: none;
}

.bio-site-section-title {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs, 10.5px);
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.bio-site-row {
  display: grid;
  grid-template-columns: 92px minmax(0, 1fr);
  align-items: center;
  gap: var(--bio-space-1);
}

.bio-site-label {
  color: var(--bio-text-dim);
  white-space: nowrap;
}

.bio-site-input,
.bio-site-select {
  min-width: 0;
  padding: 2px 4px;
  color: var(--bio-text);
  background: var(--bio-surface-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm, 3px);
  font: inherit;
}

.bio-site-button {
  padding: 3px 8px;
  color: var(--bio-text);
  background: var(--bio-surface-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm, 3px);
  font: inherit;
  cursor: pointer;
}

.bio-site-button:disabled {
  color: var(--bio-muted);
  cursor: default;
}

.bio-site-checkline {
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
}

.bio-site-note {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs, 10.5px);
}

.bio-site-warning {
  margin: 0;
  padding: var(--bio-space-1);
  color: var(--bio-warn);
  background: var(--bio-warn-soft);
  border: 1px solid var(--bio-warn);
  border-radius: var(--bio-radius-sm, 3px);
}

.bio-site-status {
  margin: 0;
  min-height: 1.5em;
  color: var(--bio-text-dim);
  word-break: break-word;
}

.bio-site-status.is-error {
  color: var(--bio-danger);
}

.bio-site-status.is-warn {
  color: var(--bio-warn);
}

.bio-site-readout {
  display: grid;
  grid-template-columns: 108px minmax(0, 1fr);
  gap: 2px var(--bio-space-1);
  margin: 0;
}

.bio-site-readout dt {
  color: var(--bio-text-dim);
}

.bio-site-readout dd {
  margin: 0;
  color: var(--bio-text);
  word-break: break-word;
}

.bio-site-compass-wrap {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
}

.bio-site-compass {
  width: 84px;
  height: 84px;
  flex: none;
  cursor: crosshair;
}

.bio-site-compass-ring {
  fill: none;
  stroke: var(--bio-line);
  stroke-width: 1.5;
}

.bio-site-compass-tick {
  stroke: var(--bio-muted);
  stroke-width: 1;
}

.bio-site-compass-arrow {
  fill: var(--bio-accent);
}

.bio-site-compass-label {
  fill: var(--bio-text-dim);
  font-size: 11px;
  text-anchor: middle;
}

.bio-site-occluders {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 180px;
  overflow: auto;
}

.bio-site-occluder-label {
  color: var(--bio-text);
  word-break: break-word;
}

textarea.bio-site-input {
  min-height: 56px;
  resize: vertical;
  font: inherit;
  white-space: pre;
}

.bio-site-violations {
  margin: 0;
  padding-left: 1.2em;
  color: var(--bio-text);
}

.bio-site-violations li {
  word-break: break-word;
}

.bio-site-footer {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs, 10.5px);
}
`
