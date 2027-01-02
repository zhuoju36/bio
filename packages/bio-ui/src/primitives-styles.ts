/**
 * 组件原语样式（P1a）。
 *
 * 与外壳/对话框一样内联成字符串，由 `injectStylesOnce('bio-ui.primitives', …)`
 * 注入：原语不要求宿主引入 CSS 管线，也不新增 `.css` 文件。
 *
 * 三条约束（与 P0 的 token 治理对齐）：
 *
 *  1. **颜色/间距/字号/控件高/圆角/动效一律 `var(--bio-*)`**，本文件不写
 *     任何 hex / rgb / hsl。需要新颜色先改 `tokens.ts`，不要在这里加；
 *  2. **类名只用 `bio-ui-*`**：现有 `bio-*` 是外壳与插件的命名空间，
 *     原语不能污染它（否则 P1b 迁移时新旧样式会互相覆盖）；
 *  3. **状态用类/属性表达**：`--primary` 是变体，`is-loading` 是状态，
 *     `aria-checked`/`aria-invalid` 同时供屏幕阅读器与 CSS 使用。
 *
 * 视觉口径沿用 P0 的深色密度：控件高 26/30/32（`--bio-control-*`），
 * 正文 12.5px（`--bio-font-md`），焦点环 2px（`--bio-focus-ring*`）。
 */
export const PRIMITIVES_STYLES = `
/* ── Button / IconButton ─────────────────────────────────── */

.bio-ui-btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: transparent;
  color: var(--bio-text);
  font: inherit;
  font-size: var(--bio-font-md);
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background var(--bio-dur-fast) ease,
    border-color var(--bio-dur-fast) ease,
    color var(--bio-dur-fast) ease;
}

.bio-ui-btn--sm {
  height: var(--bio-control-sm);
  padding: 0 var(--bio-space-3);
  font-size: var(--bio-font-sm);
}

.bio-ui-btn--md {
  height: var(--bio-control-md);
  padding: 0 var(--bio-space-4);
}

.bio-ui-btn--lg {
  height: var(--bio-control-lg);
  padding: 0 var(--bio-space-5);
  font-size: var(--bio-font-lg);
}

/* 图标按钮没有文字，宽度与高度相同（三档控件高） */
.bio-ui-btn--icon.bio-ui-btn--sm {
  width: var(--bio-control-sm);
  padding: 0;
}

.bio-ui-btn--icon.bio-ui-btn--md {
  width: var(--bio-control-md);
  padding: 0;
}

.bio-ui-btn--icon.bio-ui-btn--lg {
  width: var(--bio-control-lg);
  padding: 0;
}

.bio-ui-btn:hover:not(:disabled) {
  background: var(--bio-row);
  border-color: var(--bio-line-hover);
}

.bio-ui-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--bio-focus-ring);
}

.bio-ui-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.bio-ui-btn--primary {
  border-color: var(--bio-accent-dim);
  background: var(--bio-accent);
  color: var(--bio-on-accent);
  font-weight: 600;
}

.bio-ui-btn--primary:hover:not(:disabled) {
  border-color: var(--bio-accent);
  background: var(--bio-accent);
  filter: brightness(1.08);
}

.bio-ui-btn--ghost {
  border-color: transparent;
  background: transparent;
  color: var(--bio-muted);
}

.bio-ui-btn--ghost:hover:not(:disabled) {
  border-color: var(--bio-line);
  background: var(--bio-control-bg);
  color: var(--bio-text);
}

.bio-ui-btn--danger {
  border-color: var(--bio-error);
  background: transparent;
  color: var(--bio-error);
}

.bio-ui-btn--danger:hover:not(:disabled) {
  border-color: var(--bio-error);
  background: var(--bio-row);
}

.bio-ui-btn.is-loading {
  cursor: progress;
}

.bio-ui-btn-icon {
  flex: none;
  line-height: 1;
}

.bio-ui-btn-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bio-ui-btn-spinner {
  flex: none;
  width: 12px;
  height: 12px;
  box-sizing: border-box;
  border: 2px solid var(--bio-focus-ring);
  border-top-color: var(--bio-accent);
  border-radius: 50%;
  animation: bio-ui-spin 0.8s linear infinite;
}

@keyframes bio-ui-spin {
  to {
    transform: rotate(360deg);
  }
}

/* ── Field（纵向 / 行内两种布局） ─────────────────────────────── */

.bio-ui-field {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  min-width: 0;
}

.bio-ui-field-label {
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
  color: var(--bio-text);
  font-size: var(--bio-font-sm);
  line-height: 1.4;
}

.bio-ui-field-required {
  color: var(--bio-error);
  font-size: var(--bio-font-sm);
  line-height: 1;
}

.bio-ui-field-required[hidden] {
  display: none;
}

.bio-ui-field-control {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  min-width: 0;
  /* 显式宽度只钉控件槽：纵向布局未设置时 width:auto 仍会被 flex 拉伸，
     即"缺省撑满所在列"，不改变现有页面；行内布局由下面的规则按内容宽。 */
  width: var(--bio-field-width, auto);
}

/*
 * 行内布局：标签 | 控件 | 单位后缀 同一行、垂直居中。
 *
 * 为什么用 flex-wrap 而不是新增 row 包装层：业务侧已有
 * .bio-form-field > .bio-ui-field-control 的直接子元素选择器；插一层 wrapper
 * 会让这些既有样式静默失效。hint/error 用 flex-basis:100% 换到下一行，
 * 既保住了"同一行"的视觉，也保住了"说明在字段下方"的语义。
 */
.bio-ui-field--inline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  column-gap: var(--bio-space-3);
  row-gap: var(--bio-space-1);
}

.bio-ui-field--inline .bio-ui-field-label {
  flex: 0 0 var(--bio-field-label-width, auto);
  width: var(--bio-field-label-width, auto);
  min-width: 0;
}

.bio-ui-field--inline .bio-ui-field-control {
  flex: 0 0 var(--bio-field-width, auto);
  width: var(--bio-field-width, auto);
}

/* hint/error 必须整行在字段下方：行内布局也不把校验文案挤进参数行。 */
.bio-ui-field--inline .bio-ui-field-hint,
.bio-ui-field--inline .bio-ui-field-error {
  flex: 1 0 100%;
}

/* help 为空时按钮靠 hidden 收起：UA 的 [hidden] 会因下面的 flex 规则被覆盖，
   所以显式给一条（与对话框 hidden 元素同一教训）。 */
.bio-ui-field-help[hidden],
.bio-ui-form-row-help[hidden] {
  display: none;
}

/*
 * 字段说明「?」按钮。
 *
 * 视觉只有 16×16（不能比一行参数更高，否则行距被它顶开），但用 ::after
 * 把**指针命中区域**扩到 24×24，满足 §10 的指针目标下限；键盘聚焦时
 * 2px focus ring 与其它控件一致。圆形（50%）与钢结构/混凝土设计插件的
 * form-kit 一致——用户在两个安装包之间切换时，同一个「?」不能是两种形状。
 */
.bio-ui-field-help,
.bio-ui-form-row-help {
  position: relative;
  flex: none;
  box-sizing: border-box;
  width: 16px;
  height: 16px;
  padding: 0;
  border: 1px solid var(--bio-line);
  border-radius: 50%;
  background: var(--bio-control-bg);
  color: var(--bio-muted);
  font: inherit;
  font-size: var(--bio-font-xs);
  line-height: 1;
  cursor: help;
}

.bio-ui-field-help::after,
.bio-ui-form-row-help::after {
  content: "";
  position: absolute;
  inset: -4px;
}

.bio-ui-field-help:hover,
.bio-ui-form-row-help:hover {
  border-color: var(--bio-accent);
  color: var(--bio-accent);
}

.bio-ui-field-help:focus-visible,
.bio-ui-form-row-help:focus-visible {
  outline: none;
  border-color: var(--bio-accent);
  box-shadow: 0 0 0 2px var(--bio-focus-ring);
  color: var(--bio-accent);
}

.bio-ui-field-hint {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
}

.bio-ui-field-error {
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
  margin: 0;
  color: var(--bio-error-text);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
}

/* 错误/提示用 hidden 属性隐藏时，必须压过上面的 display:flex */
.bio-ui-field-hint[hidden],
.bio-ui-field-error[hidden] {
  display: none;
}

.bio-ui-field-error-icon {
  flex: none;
  line-height: 1;
}

/* ── TextInput（含密码可见切换） ─────────────────────────── */

.bio-ui-input {
  position: relative;
  display: flex;
  align-items: center;
  width: 100%;
  min-width: 0;
}

.bio-ui-input-control {
  box-sizing: border-box;
  width: 100%;
  height: var(--bio-control-lg);
  padding: 0 var(--bio-space-3);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: inherit;
  font-size: var(--bio-font-md);
  transition:
    border-color var(--bio-dur-fast) ease,
    box-shadow var(--bio-dur-fast) ease;
}

.bio-ui-input-control::placeholder {
  color: var(--bio-muted);
}

.bio-ui-input-control:hover:not(:disabled) {
  border-color: var(--bio-line-hover);
}

.bio-ui-input-control:focus-visible {
  outline: none;
  border-color: var(--bio-accent);
  box-shadow: 0 0 0 2px var(--bio-focus-ring-soft);
}

.bio-ui-input-control:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.bio-ui-input.is-invalid .bio-ui-input-control {
  border-color: var(--bio-error);
}

.bio-ui-input.is-invalid .bio-ui-input-control:focus-visible {
  box-shadow: 0 0 0 2px var(--bio-focus-ring);
}

/* 有可见切换按钮时给文字留出右侧空间 */
.bio-ui-input.has-reveal .bio-ui-input-control {
  padding-right: var(--bio-space-7);
}

.bio-ui-input-reveal {
  position: absolute;
  right: var(--bio-space-1);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: var(--bio-control-sm);
  padding: 0 var(--bio-space-2);
  border: 1px solid transparent;
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: var(--bio-font-xs);
  line-height: 1;
  cursor: pointer;
}

.bio-ui-input-reveal:hover {
  border-color: var(--bio-line);
  background: var(--bio-control-bg);
  color: var(--bio-text);
}

.bio-ui-input-reveal:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--bio-focus-ring);
}

/* ── ColorInput（取色器 + #RRGGBB 校验） ─────────────────── */

.bio-ui-color-input {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bio-space-1);
  max-width: 100%;
}

.bio-ui-color-input-picker {
  box-sizing: border-box;
  flex: none;
  width: var(--bio-control-lg);
  height: var(--bio-control-lg);
  padding: var(--bio-space-1);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-control-bg);
  cursor: pointer;
  transition:
    border-color var(--bio-dur-fast) ease,
    box-shadow var(--bio-dur-fast) ease;
}

.bio-ui-color-input-picker:hover:not(:disabled) {
  border-color: var(--bio-line-hover);
}

.bio-ui-color-input-picker:focus-visible {
  outline: none;
  border-color: var(--bio-accent);
  box-shadow: 0 0 0 2px var(--bio-focus-ring-soft);
}

.bio-ui-color-input-picker:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* 七位 "#rrggbb" 约需的宽度；调用方给 TextInput.width 时以内联宽度为准。 */
.bio-ui-color-input .bio-ui-input {
  flex: none;
  width: 112px;
}

.bio-ui-color-input-error {
  display: flex;
  flex-basis: 100%;
  align-items: center;
  gap: var(--bio-space-1);
  margin: 0;
  color: var(--bio-error-text);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
}

.bio-ui-color-input-error[hidden] {
  display: none;
}

.bio-ui-color-input-error-icon {
  flex: none;
  line-height: 1;
}

/* ── Select ──────────────────────────────────────────────── */

.bio-ui-select {
  box-sizing: border-box;
  width: 100%;
  height: var(--bio-control-lg);
  padding: 0 var(--bio-space-3);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: inherit;
  font-size: var(--bio-font-md);
  transition: border-color var(--bio-dur-fast) ease;
}

.bio-ui-select:hover:not(:disabled) {
  border-color: var(--bio-line-hover);
}

.bio-ui-select:focus-visible {
  outline: none;
  border-color: var(--bio-accent);
  box-shadow: 0 0 0 2px var(--bio-focus-ring-soft);
}

.bio-ui-select:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.bio-ui-select.is-invalid {
  border-color: var(--bio-error);
}

.bio-ui-select option {
  background: var(--bio-panel);
  color: var(--bio-text);
}

/* ── Checkbox（自定义 16×16 勾选） ──────────────────────── */

.bio-ui-checkbox {
  display: inline-flex;
  align-items: center;
  gap: var(--bio-space-2);
  min-width: 0;
  color: var(--bio-text);
  font-size: var(--bio-font-md);
  line-height: 1.4;
  cursor: pointer;
}

.bio-ui-checkbox-input {
  box-sizing: border-box;
  flex: none;
  width: 16px;
  height: 16px;
  margin: 0;
  display: inline-grid;
  place-content: center;
  appearance: none;
  -webkit-appearance: none;
  border: 1px solid var(--bio-muted);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-field);
  cursor: pointer;
  transition:
    background var(--bio-dur-fast) ease,
    border-color var(--bio-dur-fast) ease;
}

.bio-ui-checkbox-input:hover:not(:disabled) {
  border-color: var(--bio-accent);
}

.bio-ui-checkbox-input:checked {
  border-color: var(--bio-accent);
  background: var(--bio-accent);
}

.bio-ui-checkbox-input:checked::after {
  content: "";
  width: 9px;
  height: 5px;
  border-bottom: 2px solid var(--bio-on-accent);
  border-left: 2px solid var(--bio-on-accent);
  transform: translateY(-1px) rotate(-45deg);
}

.bio-ui-checkbox-input:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--bio-focus-ring);
}

.bio-ui-checkbox-input:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.bio-ui-checkbox.is-disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.bio-ui-checkbox-text {
  user-select: none;
}

/* ── Switch（role="switch" 的自定义轨道） ────────────────── */

.bio-ui-switch {
  display: inline-flex;
  align-items: center;
  gap: var(--bio-space-2);
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--bio-text);
  font: inherit;
  font-size: var(--bio-font-md);
  line-height: 1.4;
  text-align: left;
  cursor: pointer;
}

.bio-ui-switch:focus-visible {
  outline: none;
}

.bio-ui-switch:focus-visible .bio-ui-switch-track {
  box-shadow: 0 0 0 2px var(--bio-focus-ring);
}

.bio-ui-switch-track {
  position: relative;
  flex: none;
  width: 32px;
  height: 18px;
  box-sizing: border-box;
  border: 1px solid var(--bio-line);
  border-radius: 999px;
  background: var(--bio-field);
  transition:
    background var(--bio-dur-fast) ease,
    border-color var(--bio-dur-fast) ease;
}

.bio-ui-switch-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--bio-muted);
  transition:
    transform var(--bio-dur-fast) ease,
    background var(--bio-dur-fast) ease;
}

.bio-ui-switch[aria-checked="true"] .bio-ui-switch-track {
  border-color: var(--bio-accent-border);
  background: var(--bio-accent-dim);
}

.bio-ui-switch[aria-checked="true"] .bio-ui-switch-thumb {
  background: var(--bio-accent);
  transform: translateX(14px);
}

.bio-ui-switch:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.bio-ui-switch-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ── Card / Section ─────────────────────────────────────── */

.bio-ui-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-lg);
  background: var(--bio-card);
}

.bio-ui-card--pad-none {
  padding: 0;
}

.bio-ui-card--pad-sm {
  padding: var(--bio-space-3) var(--bio-space-4);
}

.bio-ui-card--pad-md {
  padding: var(--bio-space-4) var(--bio-space-5);
}

.bio-ui-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--bio-space-4);
  margin-bottom: var(--bio-space-3);
}

.bio-ui-card-head[hidden] {
  display: none;
}

.bio-ui-card-heading {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  min-width: 0;
}

.bio-ui-card-title {
  margin: 0;
  color: var(--bio-text);
  font-size: var(--bio-font-md);
  font-weight: 600;
  line-height: 1.35;
}

.bio-ui-card-desc {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-sm);
  line-height: 1.5;
}

.bio-ui-card-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
}

.bio-ui-card-actions:empty {
  display: none;
}

.bio-ui-card-body {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-3);
  min-width: 0;
}

.bio-ui-card-body:empty {
  display: none;
}

.bio-ui-section {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-4);
  min-width: 0;
}

.bio-ui-section--compact {
  gap: var(--bio-space-2);
}

.bio-ui-section-head {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
}

.bio-ui-section-title {
  margin: 0;
  color: var(--bio-text);
  font-size: var(--bio-font-lg);
  font-weight: 600;
  line-height: 1.3;
}

.bio-ui-section-desc {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-sm);
  line-height: 1.6;
}

.bio-ui-section-body {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-3);
  min-width: 0;
}

/* ── StatusChip ─────────────────────────────────────────── */

/* hidden 必须真的隐藏：下面的 display:inline-flex 会覆盖 UA 的
   [hidden]{display:none}，导致空错误 chip 在对话框里留下一个红色空胶囊
   （P155 实测 rigid-link / load-editor / case 三处）。 */
.bio-ui-chip[hidden] {
  display: none;
}

.bio-ui-chip {
  display: inline-flex;
  align-items: center;
  gap: var(--bio-space-1);
  max-width: 100%;
  padding: 2px var(--bio-space-2);
  box-sizing: border-box;
  border: 1px solid var(--bio-line);
  border-radius: 999px;
  background: var(--bio-chip-bg);
  color: var(--bio-text-dim);
  font-size: var(--bio-font-xs);
  line-height: 16px;
  white-space: nowrap;
}

.bio-ui-chip-icon {
  flex: none;
  line-height: 1;
}

.bio-ui-chip-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bio-ui-chip--ok {
  border-color: var(--bio-ok);
  color: var(--bio-ok);
}

.bio-ui-chip--warn {
  border-color: var(--bio-warn);
  color: var(--bio-warn);
}

.bio-ui-chip--error {
  border-color: var(--bio-error);
  color: var(--bio-error);
}

.bio-ui-chip--info {
  border-color: var(--bio-accent-border);
  color: var(--bio-accent-text);
}

.bio-ui-chip--muted {
  border-color: var(--bio-line);
  color: var(--bio-muted);
}

/* ── FormRow（横向：label 左、control 右） ──────────────── */

.bio-ui-form-row {
  display: flex;
  align-items: center;
  gap: var(--bio-space-5);
  min-height: 38px;
  padding: var(--bio-space-1) var(--bio-space-2);
  border-radius: var(--bio-radius-md);
}

.bio-ui-form-row:hover {
  background: var(--bio-row);
}

.bio-ui-form-row.is-disabled {
  opacity: 0.55;
  pointer-events: none;
}

.bio-ui-form-row-text {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  width: var(--bio-form-label-width, auto);
}

/* 固定标签列：flex-basis 与 width 都钉住，行与行之间控件左边缘对齐。
   未设置 labelWidth 时不加这个类，保持现有设置页"标签吃剩余宽度"的行为。 */
.bio-ui-form-row--fixed-label .bio-ui-form-row-text {
  flex: 0 0 var(--bio-form-label-width, auto);
  width: var(--bio-form-label-width, auto);
}

.bio-ui-form-row-label {
  color: var(--bio-text);
  font-size: var(--bio-font-md);
  line-height: 1.4;
}

.bio-ui-form-row-label-required {
  color: var(--bio-error);
}

.bio-ui-form-row-hint {
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
}

.bio-ui-form-row-control {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--bio-space-2);
  min-width: 0;
  /* 控件列宽：缺省 auto（由控件自身撑开）；给 width 时整列固定，
     列内的 TextInput/Select 仍按自身 100% 填满这一列。 */
  width: var(--bio-form-width, auto);
}

/* ── FormGrid（对话框内的表单网格） ─────────────────────── */

.bio-ui-form-grid {
  display: grid;
  grid-template-columns: repeat(var(--bio-form-grid-columns, 2), minmax(0, 1fr));
  align-items: start;
  column-gap: var(--bio-space-4);
  row-gap: var(--bio-space-2);
  min-width: 0;
}

.bio-ui-form-grid--compact {
  row-gap: var(--bio-space-1);
}

/*
 * 紧凑网格里的行是「定义 / 设置」类对话框的参数行：控件高 26px、标签
 * 与控件间距 8px，标签列宽度由调用方经 labelWidth 传入。不能在这里写死
 * 88px——英文或较长字段名会被截断，同一组件在不同语言下就不可用了。
 */
.bio-ui-form-grid--compact > .bio-ui-form-row {
  min-height: var(--bio-control-sm);
  padding: 0;
  gap: var(--bio-space-2);
}

.bio-ui-form-grid--compact > .bio-ui-form-row > .bio-ui-form-row-text {
  flex: 0 0 var(--bio-form-grid-label-width, auto);
  width: var(--bio-form-grid-label-width, auto);
}

.bio-ui-form-grid--compact > .bio-ui-form-row > .bio-ui-form-row-text > .bio-ui-form-row-label {
  font-size: var(--bio-font-sm);
  line-height: 1.3;
}

.bio-ui-form-grid--compact > .bio-ui-form-row > .bio-ui-form-row-control {
  flex-wrap: nowrap;
}

.bio-ui-form-grid--compact > .bio-ui-form-row > .bio-ui-form-row-control > .bio-ui-input,
.bio-ui-form-grid--compact > .bio-ui-form-row > .bio-ui-form-row-control > .bio-ui-select,
.bio-ui-form-grid--compact > .bio-ui-form-row > .bio-ui-form-row-control > .bio-ui-number {
  flex: 1 1 0;
  width: auto;
  min-width: 0;
  max-width: 100%;
}

.bio-ui-form-grid--compact .bio-ui-select,
.bio-ui-form-grid--compact .bio-ui-input-control,
.bio-ui-form-grid--compact .bio-ui-number-control {
  height: var(--bio-control-sm);
  padding: 0 var(--bio-space-2);
  font-size: var(--bio-font-sm);
}

/* ── Toolbar / Spacer ───────────────────────────────────── */

.bio-ui-toolbar {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  min-width: 0;
  padding: var(--bio-space-2) 0;
}

.bio-ui-toolbar--end {
  justify-content: flex-end;
}

.bio-ui-spacer {
  flex: 1 1 auto;
  min-width: var(--bio-space-2);
}

/* ── NumberInput（步进 / 单位后缀 / 校验） ─────────────────── */

.bio-ui-number {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  min-width: 0;
}

.bio-ui-number-row {
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
  min-width: 0;
}

.bio-ui-number-control {
  box-sizing: border-box;
  flex: 1 1 auto;
  width: 100%;
  min-width: 0;
  height: var(--bio-control-md);
  padding: 0 var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-field);
  color: var(--bio-text);
  font: inherit;
  font-size: var(--bio-font-sm);
  font-variant-numeric: tabular-nums;
}

/* 显式宽度只作用于输入框：单位/步进是附属信息，不跟着"5 位数字 ≈ 56px"
   一起缩放，否则同一个数值在不同单位下宽度不一致。 */
.bio-ui-number--fixed .bio-ui-number-control {
  flex: 0 0 var(--bio-number-width, auto);
  width: var(--bio-number-width, auto);
}

.bio-ui-number-control::placeholder {
  color: var(--bio-muted);
}

.bio-ui-number-control:hover:not(:disabled) {
  border-color: var(--bio-line-hover);
}

.bio-ui-number-control:focus-visible {
  outline: none;
  border-color: var(--bio-accent-border);
  box-shadow: 0 0 0 1px var(--bio-focus-ring-soft);
}

.bio-ui-number.is-invalid .bio-ui-number-control {
  border-color: var(--bio-error);
}

.bio-ui-number.is-invalid .bio-ui-number-control:focus-visible {
  border-color: var(--bio-error-text);
  box-shadow: 0 0 0 1px var(--bio-focus-ring-soft);
}

.bio-ui-number.is-disabled .bio-ui-number-row {
  opacity: 0.45;
}

.bio-ui-number-unit {
  flex: none;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  white-space: nowrap;
}

.bio-ui-number-unit[hidden] {
  display: none;
}

.bio-ui-number-steppers {
  flex: none;
  display: flex;
}

.bio-ui-number-steppers[hidden] {
  display: none;
}

.bio-ui-number-step {
  box-sizing: border-box;
  width: var(--bio-control-md);
  height: var(--bio-control-md);
  padding: 0;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: inherit;
  font-size: var(--bio-font-sm);
  line-height: 1;
  cursor: pointer;
}

.bio-ui-number-step + .bio-ui-number-step {
  margin-left: calc(-1 * var(--bio-space-1) / 2);
}

.bio-ui-number-step:hover:not(:disabled) {
  border-color: var(--bio-line-hover);
  background: var(--bio-row);
}

.bio-ui-number-step:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--bio-focus-ring);
}

.bio-ui-number-step:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.bio-ui-number-error {
  margin: 0;
  color: var(--bio-error-text);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
}

.bio-ui-number-error[hidden] {
  display: none;
}

/* ── SearchBox ───────────────────────────────────────────── */

.bio-ui-search {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
  min-width: 0;
  height: var(--bio-control-md);
  padding: 0 var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-field);
  color: var(--bio-text);
}

.bio-ui-search:focus-within {
  border-color: var(--bio-accent-border);
  box-shadow: 0 0 0 1px var(--bio-focus-ring-soft);
}

.bio-ui-search-icon {
  flex: none;
  color: var(--bio-muted);
  font-size: var(--bio-font-md);
  line-height: 1;
}

.bio-ui-search-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: var(--bio-font-sm);
  outline: none;
}

.bio-ui-search-input::placeholder {
  color: var(--bio-muted);
}

.bio-ui-search-input::-webkit-search-cancel-button {
  display: none;
}

.bio-ui-search-clear {
  flex: none;
  width: var(--bio-control-sm);
  height: var(--bio-control-sm);
  padding: 0;
  border: 0;
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: var(--bio-font-xs);
  line-height: 1;
  cursor: pointer;
}

.bio-ui-search-clear:hover {
  background: var(--bio-hover);
  color: var(--bio-text);
}

.bio-ui-search-clear:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--bio-focus-ring);
}

.bio-ui-search-clear[hidden] {
  display: none;
}

.bio-ui-search.is-disabled {
  opacity: 0.45;
}
`
