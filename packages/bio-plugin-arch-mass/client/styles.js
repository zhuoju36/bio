/**
 * 「体块」面板的样式（只使用外壳的设计 token）。
 *
 * 与场地/日照面板同一口径：颜色一律走 `var(--bio-*)`，不在插件里写死色值。
 * 布局：纵向三段（标高 / 体块 / 轴网）+ 摘要与状态行；段间用 1px `--bio-line`
 * 分隔，与右栏其它参数面板一致。
 */

export const MASS_STYLE_ID = 'bio-plugin-arch-mass.styles'

/** 面板 CSS。 */
export const MASS_STYLES = `
.bio-mass-panel {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
  padding: var(--bio-space-2);
  color: var(--bio-text);
  font: var(--bio-font-ui, 11.5px) / 1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
  overflow: auto;
}

.bio-mass-section {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  padding-bottom: var(--bio-space-2);
  border-bottom: 1px solid var(--bio-line);
}

.bio-mass-section:last-of-type {
  border-bottom: none;
}

.bio-mass-section-title {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs, 10.5px);
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.bio-mass-row {
  display: grid;
  grid-template-columns: 92px minmax(0, 1fr);
  align-items: center;
  gap: var(--bio-space-1);
}

.bio-mass-label {
  color: var(--bio-text-dim);
  white-space: nowrap;
}

.bio-mass-input,
.bio-mass-select {
  min-width: 0;
  padding: 2px 4px;
  color: var(--bio-text);
  background: var(--bio-surface-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm, 3px);
  font: inherit;
}

.bio-mass-button {
  padding: 3px 8px;
  color: var(--bio-text);
  background: var(--bio-surface-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm, 3px);
  font: inherit;
  cursor: pointer;
}

.bio-mass-button:disabled {
  color: var(--bio-muted);
  cursor: default;
}

.bio-mass-checkline {
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
}

.bio-mass-note {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs, 10.5px);
  word-break: break-word;
}

.bio-mass-warning {
  margin: 0;
  padding: var(--bio-space-1);
  color: var(--bio-warn);
  background: var(--bio-warn-soft);
  border: 1px solid var(--bio-warn);
  border-radius: var(--bio-radius-sm, 3px);
}

.bio-mass-status {
  margin: 0;
  min-height: 1.5em;
  color: var(--bio-text-dim);
  word-break: break-word;
}

.bio-mass-status.is-error {
  color: var(--bio-danger);
}

.bio-mass-status.is-warn {
  color: var(--bio-warn);
}

.bio-mass-list {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  margin: 0;
  padding: 0;
  list-style: none;
}

.bio-mass-level-item {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 68px 68px auto;
  align-items: center;
  gap: var(--bio-space-1);
}

.bio-mass-level-name {
  color: var(--bio-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bio-mass-summary {
  margin: 0;
  color: var(--bio-text-dim);
  word-break: break-word;
}
`
