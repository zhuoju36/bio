/** 光伏方案摘要面板样式：只使用外壳设计 token。 */
export const PV_STUDY_STYLES = `
.bio-pv-summary {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
  padding: var(--bio-space-2);
  color: var(--bio-text);
  font: var(--bio-font-ui, 11.5px) / 1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
  overflow: auto;
}

.bio-pv-summary-heading {
  margin: 0;
  font-size: var(--bio-font-sm, 12.5px);
  font-weight: 600;
}

.bio-pv-summary-section {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  padding-bottom: var(--bio-space-2);
  border-bottom: 1px solid var(--bio-line);
}

.bio-pv-summary-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: baseline;
  gap: var(--bio-space-1);
}

.bio-pv-summary-label {
  color: var(--bio-text-dim);
}

.bio-pv-summary-value {
  color: var(--bio-text);
  font-variant-numeric: tabular-nums;
}

.bio-pv-summary-note {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs, 10.5px);
}
`
