/**
 * 日照参数面板的样式（只使用外壳的设计 token）。
 *
 * 为什么颜色走 `var(--bio-*)`：面板挂在外壳里，深色/浅色主题由外壳按
 * `data-theme` 切；插件自己写死色值就会在另一套主题下变成"补丁块"。
 * 这里不写任何十六进制兜底——面板只在真实外壳里挂载，token 一定存在
 * （测试用 DOM 替身不检查样式）。
 *
 * 布局：纵向三段（场地与气象 / 时刻与阴影 / 太阳位置读数）+ 一行脚注。
 * 段与段之间用 1px `--bio-line` 分隔，与右栏其它面板（属性/分析）一致。
 */

export const SUNLIGHT_STYLE_ID = 'bio-plugin-sunlight.styles'

/** 面板与读数区的 CSS。 */
export const SUNLIGHT_STYLES = `
.bio-sunlight-panel {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
  padding: var(--bio-space-2);
  color: var(--bio-text);
  font: var(--bio-font-ui, 11.5px) / 1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
  overflow: auto;
}

.bio-sunlight-section {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  padding-bottom: var(--bio-space-2);
  border-bottom: 1px solid var(--bio-line);
}

.bio-sunlight-section:last-of-type {
  border-bottom: none;
}

.bio-sunlight-section-title {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs, 10.5px);
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.bio-sunlight-row {
  display: grid;
  grid-template-columns: 88px minmax(0, 1fr);
  align-items: center;
  gap: var(--bio-space-1);
}

.bio-sunlight-label {
  color: var(--bio-text-dim);
  white-space: nowrap;
}

.bio-sunlight-input,
.bio-sunlight-select {
  box-sizing: border-box;
  width: 100%;
  height: var(--bio-control-sm, 24px);
  padding: 0 var(--bio-space-1);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-field, var(--bio-bg));
  color: var(--bio-text);
  font: inherit;
}

.bio-sunlight-input:focus,
.bio-sunlight-select:focus {
  outline: none;
  border-color: var(--bio-accent);
}

.bio-sunlight-checkline {
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
}

.bio-sunlight-slider {
  width: 100%;
  accent-color: var(--bio-accent);
}

.bio-sunlight-value {
  color: var(--bio-text);
  font-variant-numeric: tabular-nums;
}

.bio-sunlight-readout {
  display: grid;
  grid-template-columns: 88px minmax(0, 1fr);
  gap: 2px var(--bio-space-1);
  margin: 0;
  font-variant-numeric: tabular-nums;
}

.bio-sunlight-readout dt {
  color: var(--bio-text-dim);
}

.bio-sunlight-readout dd {
  margin: 0;
}

.bio-sunlight-note {
  color: var(--bio-muted);
}

.bio-sunlight-warning {
  padding: var(--bio-space-1) var(--bio-space-2);
  border: 1px solid var(--bio-warn);
  border-radius: var(--bio-radius-sm);
  color: var(--bio-warn);
}

.bio-sunlight-footer {
  color: var(--bio-muted);
  font-size: var(--bio-font-xs, 10.5px);
}

/* ── 累计日照（M2）────────────────────────────────────────────── */

.bio-sunlight-actions {
  display: flex;
  gap: var(--bio-space-1);
}

.bio-sunlight-button {
  flex: 1 1 0;
  height: var(--bio-control-sm, 24px);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-field, var(--bio-bg));
  color: var(--bio-text);
  font: inherit;
  cursor: pointer;
}

.bio-sunlight-button:hover:not(:disabled) {
  border-color: var(--bio-accent);
}

.bio-sunlight-button:disabled {
  color: var(--bio-muted);
  cursor: not-allowed;
}

.bio-sunlight-button[data-kind='primary'] {
  border-color: var(--bio-accent);
  color: var(--bio-accent);
}

/* 原生 <progress>：只调尺寸/强调色，具体轨道与填充由浏览器画。 */
.bio-sunlight-progress {
  width: 100%;
  height: 6px;
  accent-color: var(--bio-accent);
}

.bio-sunlight-status {
  color: var(--bio-text-dim);
}

.bio-sunlight-error {
  padding: var(--bio-space-1) var(--bio-space-2);
  border: 1px solid var(--bio-warn);
  border-radius: var(--bio-radius-sm);
  color: var(--bio-warn);
}

.bio-sunlight-stale {
  color: var(--bio-warn);
}

/* colorbar 本体是 position:absolute（bio-viewport 的布局约定）；
   宿主块必须定位，才能让它落在面板里而不是整个页面。 */
.bio-sunlight-colorbar-host {
  position: relative;
  height: 280px;
  overflow: hidden;
}
`
