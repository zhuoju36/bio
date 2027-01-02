/** 光伏布置面板样式：只使用外壳设计 token。 */
export const PV_LAYOUT_STYLE_ID = 'bio-plugin-pv-layout.styles'

export const PV_LAYOUT_STYLES = `
.bio-pv-panel {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
  padding: var(--bio-space-2);
  color: var(--bio-text);
  font: var(--bio-font-ui, 11.5px) / 1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
  overflow: auto;
}

.bio-pv-headline {
  margin: 0;
  font-size: var(--bio-font-sm, 12.5px);
  font-weight: 600;
}

.bio-pv-section {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  padding-bottom: var(--bio-space-2);
  border-bottom: 1px solid var(--bio-line);
}

.bio-pv-section:last-of-type {
  border-bottom: none;
}

.bio-pv-section-title {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs, 10.5px);
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.bio-pv-meta {
  margin: 0;
  color: var(--bio-text-dim);
  word-break: break-word;
}

.bio-pv-row {
  display: grid;
  grid-template-columns: 96px minmax(0, 1fr);
  align-items: center;
  gap: var(--bio-space-1);
}

.bio-pv-label {
  color: var(--bio-text-dim);
  white-space: nowrap;
}

.bio-pv-input,
.bio-pv-select {
  min-width: 0;
  padding: 2px 4px;
  color: var(--bio-text);
  background: var(--bio-surface-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm, 3px);
  font: inherit;
}

.bio-pv-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--bio-space-1);
}

.bio-pv-button {
  padding: 3px 8px;
  color: var(--bio-text);
  background: var(--bio-surface-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm, 3px);
  font: inherit;
  cursor: pointer;
}

.bio-pv-button:disabled {
  color: var(--bio-muted);
  cursor: default;
}

.bio-pv-note {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs, 10.5px);
}

.bio-pv-status {
  margin: 0;
  min-height: 1.5em;
  color: var(--bio-text-dim);
  word-break: break-word;
}

.bio-pv-status.is-error {
  color: var(--bio-danger);
}

.bio-pv-issues {
  margin: 0;
  padding: var(--bio-space-1) var(--bio-space-2);
  color: var(--bio-danger);
  background: var(--bio-surface-2);
  border: 1px solid var(--bio-danger);
  border-radius: var(--bio-radius-sm, 3px);
}

.bio-pv-issues-title {
  margin: 0 0 var(--bio-space-1);
  font-weight: 600;
}
`
