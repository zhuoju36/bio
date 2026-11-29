/**
 * AI 常驻条 / 提案卡 / 会话抽屉的样式。
 *
 * 外壳只画 38px 的条、`✦` 和 `.bio-ai-body` 容器；输入框、上下文 chip、提案卡、
 * 抽屉都由本插件画。`ai` 槽位是 `overflow: hidden` 的，所以浮在条上方的两块
 * **必须 `position: fixed`**（见 `packages/bio-ui/src/types.ts` 的槽位约定）——
 * 普通子元素溢出会被裁剪，画不出来。
 *
 * 颜色一律走外壳的 CSS 变量（`--bio-line` / `--bio-accent` / …）：T2 起
 * 深色/浅色两套 token 由外壳按 `data-theme` 切换，插件面板只读变量就自动
 * 跟随。少数 `var(--bio-x, #fallback)` 里的十六进制是**兜底值**（宿主没装
 * 外壳样式时用），不是第三套主题色。
 *
 * 尺寸：
 *
 * | 块 | 高度 | 溢出策略 |
 * |---|---|---|
 * | 输入条 | 38px（外壳给） | 横向 `flex`，输入框 `flex:1;min-width:0`；chip 不换行 |
 * | 提案卡 | 内容自适应，上限 168px | 字段多时 `.bio-ai-proposal-body` 纵向滚动 |
 * | 会话抽屉 | 340px（小屏 `55vh`） | 对话区与右侧上下文各自滚动 |
 *
 * 两块浮层都贴在输入条上沿（`bottom: 38px + 26px`：AI 条 + 状态栏），
 * 不遮画布中心，也不用 modal/遮罩——用户仍然可以点画布（见任务书 §1）。
 */
export const ASSISTANT_STYLES = `
.bio-ai-assistant {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  height: 100%;
}

.bio-ai-form {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
}

/* 外壳已定义 .bio-ai-input；这里只补占满与选中态，避免覆盖外壳的配色 */
.bio-ai-form .bio-ai-input {
  flex: 1 1 auto;
  min-width: 60px;
}

.bio-ai-form .bio-ai-input::placeholder {
  color: var(--bio-muted, #7d8b9a);
}

.bio-ai-chips {
  flex: none;
  display: flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}

.bio-ai-chip {
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bio-ai-chip.is-warn {
  border-color: var(--bio-warn-border);
  color: var(--bio-warn);
}

.bio-ai-slash {
  flex: none;
  color: var(--bio-muted, #7d8b9a);
  font-size: 11.5px;
  white-space: nowrap;
}

/* ── 折叠输入条的状态区：不展开抽屉也能看到"在跑 / 完成 / 失败 / 未读" ──
 *
 * 它是 38px 条里的一块，必须 flex: none 且不换行：状态文案再长也只占
 * 一个省略号，不能把输入框挤没。按钮语义（可点击展开）由 panel.js 负责，
 * 这里只画外观；颜色仍走外壳变量。
 */
.bio-ai-state {
  flex: none;
  display: flex;
  align-items: center;
  gap: 5px;
  max-width: 200px;
  padding: 2px 5px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--bio-muted, #7d8b9a);
  font: inherit;
  font-size: 11.5px;
  line-height: 1.4;
  white-space: nowrap;
  overflow: hidden;
  cursor: pointer;
}

.bio-ai-state.is-hidden {
  display: none;
}

.bio-ai-state:hover {
  border-color: var(--bio-line, #26313d);
}

.bio-ai-state.is-busy {
  color: var(--bio-accent, #4cc2ff);
}

.bio-ai-state.is-done {
  color: var(--bio-ok, #5dd39e);
}

.bio-ai-state.is-failed {
  color: var(--bio-error, #ff6b6b);
}

.bio-ai-state.is-waiting {
  color: var(--bio-warn);
}

.bio-ai-state.is-unread {
  border-color: var(--bio-line, #26313d);
}

.bio-ai-state-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bio-ai-state-spinner {
  flex: none;
  width: 9px;
  height: 9px;
  border: 1.5px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: bio-ai-spin 0.8s linear infinite;
}

.bio-ai-state-spinner.is-hidden {
  display: none;
}

.bio-ai-state-unread {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--bio-accent, #4cc2ff);
}

.bio-ai-state-unread.is-hidden {
  display: none;
}

@keyframes bio-ai-spin {
  to {
    transform: rotate(360deg);
  }
}

/* busy 时输入框禁用：视觉上明确"这一轮还没结束"，也堵住重复发送 */
.bio-ai-form .bio-ai-input:disabled {
  opacity: 0.65;
  cursor: progress;
}

/* 未配置时的「去设置」按钮：挂在错误气泡右侧，保持行内尺寸 */
.bio-ai-inline-btn {
  margin-left: 8px;
  flex: none;
}

/* 模型没写正文时补的完成标记：绿色，但不与模型原话混淆 */
.bio-ai-msg.is-done .bio-ai-bubble {
  color: var(--bio-ok, #5dd39e);
}

/* ── 提案卡：浮在输入条上方 ─────────────────────────────── */

.bio-ai-proposal {
  position: fixed;
  left: 50%;
  bottom: 64px;
  transform: translateX(-50%);
  width: min(760px, calc(100vw - 24px));
  z-index: 30;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--bio-accent-border);
  border-radius: 9px;
  background: var(--bio-panel);
  box-shadow: 0 10px 30px var(--bio-shadow-strong), inset 0 0 0 1px var(--bio-accent-dim);
  overflow: hidden;
}

.bio-ai-proposal.is-hidden {
  display: none;
}

.bio-ai-proposal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 11px;
  background: var(--bio-accent-dim);
  color: var(--bio-accent-text);
  font-size: 12px;
}

.bio-ai-proposal-count {
  color: var(--bio-accent-text);
  font-variant-numeric: tabular-nums;
}

.bio-ai-proposal-body {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 168px;
  overflow: auto;
  padding: 9px 11px;
}

.bio-ai-proposal-line {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  font: 12.5px/1.55 ui-monospace, Menlo, Consolas, monospace;
}

.bio-ai-proposal-label {
  color: var(--bio-muted, #7d8b9a);
  flex: none;
}

.bio-ai-proposal-value {
  color: var(--bio-text, #d8e2ec);
  text-align: right;
  overflow-wrap: anywhere;
}

.bio-ai-proposal-warn {
  margin: 0 11px 8px;
  padding: 6px 9px;
  border: 1px solid var(--bio-warn-border);
  border-radius: 6px;
  background: color-mix(in srgb, var(--bio-warn) 14%, transparent);
  color: var(--bio-warn);
  font-size: 12px;
}

.bio-ai-proposal-warn.is-hidden {
  display: none;
}

.bio-ai-proposal-evidence {
  margin: 0 11px 8px;
  max-height: 150px;
  overflow: auto;
  border: 1px solid var(--bio-line, #26313d);
  border-radius: 6px;
  background: var(--bio-field);
}

.bio-ai-proposal-evidence.is-hidden {
  display: none;
}

.bio-ai-proposal-evidence pre {
  margin: 0;
  padding: 8px 10px;
  color: var(--bio-text-dim);
  font: 11.5px/1.55 ui-monospace, Menlo, Consolas, monospace;
  white-space: pre-wrap;
}

.bio-ai-proposal-acts {
  display: flex;
  gap: 8px;
  padding: 0 11px 11px;
}

.bio-ai-btn {
  padding: 5px 12px;
  border: 1px solid var(--bio-line, #26313d);
  border-radius: 6px;
  background: var(--bio-control-bg);
  color: var(--bio-text, #d8e2ec);
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
}

.bio-ai-btn.is-primary {
  border-color: var(--bio-accent-border);
  background: var(--bio-accent-dim);
  color: var(--bio-accent-text-strong);
  font-weight: 600;
}

.bio-ai-btn.is-ghost {
  background: transparent;
  color: var(--bio-muted, #7d8b9a);
}

/* ── 会话抽屉：向上占用画布下方空间，不做 modal、不加遮罩 ── */

.bio-ai-drawer {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 64px;
  height: min(340px, 55vh);
  z-index: 20;
  display: flex;
  flex-direction: column;
  background: var(--bio-bg);
  border-top: 1px solid var(--bio-line, #26313d);
  box-shadow: 0 -12px 28px var(--bio-shadow);
}

.bio-ai-drawer.is-hidden {
  display: none;
}

.bio-ai-drawer-head {
  flex: none;
  height: 28px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 12px;
  border-bottom: 1px solid var(--bio-line, #26313d);
  color: var(--bio-muted, #7d8b9a);
  font-size: 11.5px;
}

.bio-ai-legend {
  color: var(--bio-ok, #5dd39e);
}

.bio-ai-status {
  color: var(--bio-muted, #7d8b9a);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bio-ai-spacer {
  flex: 1 1 auto;
}

.bio-ai-model {
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bio-ai-head-btn {
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
  padding: 2px 4px;
}

.bio-ai-head-btn:hover {
  color: var(--bio-text, #d8e2ec);
}

.bio-ai-drawer-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
}

/* 抽屉底部的合规提示（P224）：常驻一行，不参与对话滚动，也不逐轮追加。 */
.bio-ai-legal-note {
  flex: none;
  padding: 5px 14px;
  border-top: 1px solid var(--bio-line);
  color: var(--bio-muted);
  font-size: 11px;
  line-height: 1.4;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bio-ai-chat {
  flex: 1 1 auto;
  min-width: 0;
  overflow: auto;
  padding: 10px 14px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.bio-ai-msg {
  display: flex;
  gap: 9px;
  max-width: 900px;
}

.bio-ai-av {
  flex: none;
  width: 22px;
  height: 22px;
  border-radius: 6px;
  display: grid;
  place-items: center;
  font-size: 12px;
}

.bio-ai-av.is-me {
  background: var(--bio-chip-bg);
  color: var(--bio-text-dim);
}

.bio-ai-av.is-ai {
  background: var(--bio-accent-dim);
  color: var(--bio-accent, #4cc2ff);
  box-shadow: inset 0 0 0 1px var(--bio-accent-border);
}

.bio-ai-bubble {
  min-width: 0;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.bio-ai-msg.is-error .bio-ai-bubble {
  color: var(--bio-error, #ff6b6b);
}

.bio-ai-tool {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
  padding: 6px 9px;
  border: 1px solid var(--bio-line, #26313d);
  border-radius: 7px;
  background: var(--bio-field);
  color: var(--bio-text-dim);
  font: 12px/1.6 ui-monospace, Menlo, Consolas, monospace;
}

.bio-ai-tool-name {
  color: var(--bio-accent, #4cc2ff);
}

.bio-ai-tool-msg {
  overflow-wrap: anywhere;
}

.bio-ai-tool-tag {
  margin-left: auto;
  font-size: 11px;
}

.bio-ai-tool-tag.is-ok {
  color: var(--bio-ok, #5dd39e);
}

.bio-ai-tool-tag.is-warn {
  color: var(--bio-warn, #ffb454);
}

/* 二次确认（不可撤销操作）：在对话里占一行，不用浏览器 confirm */
.bio-ai-confirm {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border: 1px solid var(--bio-warn-border);
  border-radius: 7px;
  background: color-mix(in srgb, var(--bio-warn) 12%, transparent);
}

.bio-ai-confirm-text {
  color: var(--bio-warn);
  font-size: 11.5px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.bio-ai-confirm-acts {
  display: flex;
  gap: 6px;
}

/* 右侧：本轮上下文 / 可调用工具 */

.bio-ai-ctx {
  flex: 0 0 336px;
  min-width: 0;
  overflow: auto;
  padding: 10px 12px;
  border-left: 1px solid var(--bio-line, #26313d);
}

.bio-ai-ctx h5 {
  margin: 0 0 7px;
  color: var(--bio-muted, #7d8b9a);
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.6px;
  text-transform: uppercase;
}

.bio-ai-ctx h5 + h5 {
  margin-top: 12px;
}

.bio-ai-kv {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  padding: 3px 0;
  border-bottom: 1px dashed var(--bio-line);
  font-size: 12px;
}

.bio-ai-kv span:first-child {
  color: var(--bio-muted, #7d8b9a);
}

.bio-ai-kv span:last-child {
  text-align: right;
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}

.bio-ai-tools {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 4px;
}

.bio-ai-tool-chip {
  padding: 4px 7px;
  border: 1px solid var(--bio-line, #26313d);
  border-radius: 5px;
  background: var(--bio-chip-bg);
  color: var(--bio-text-dim);
  font: 11.5px/1 ui-monospace, Menlo, Consolas, monospace;
}

.bio-ai-tool-chip.is-read {
  border-color: var(--bio-accent-border);
  color: var(--bio-accent-text);
  background: var(--bio-accent-dim);
}

.bio-ai-tool-chip.is-warn {
  border-color: var(--bio-warn-border);
  color: var(--bio-warn);
}

.bio-ai-ctx-hint {
  margin: 10px 0 0;
  color: var(--bio-muted, #7d8b9a);
  font-size: 11.5px;
  line-height: 1.6;
}

.bio-ai-ctx-warn {
  margin: 4px 0 0;
  color: var(--bio-warn);
  font-size: 11.5px;
  line-height: 1.6;
}

@media (max-width: 900px) {
  .bio-ai-ctx {
    display: none;
  }
}

/* ────────────────── P120：发送/停止、队列、计划、角色、通知 ────────────────── */
/*
 * 新增块只使用外壳的 CSS 变量，不引入新的裸颜色（设计 token 门禁按指纹计数；
 * 新颜色会被判为新增违规）。角色/状态靠背景与边框的变量组合区分。
 */

.bio-ai-send-btn,
.bio-ai-mode-btn,
.bio-ai-planmode-btn {
  flex: none;
  height: 26px;
  padding: 0 9px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: var(--bio-font-xs) / 1 inherit;
  white-space: nowrap;
  cursor: pointer;
}

.bio-ai-send-btn {
  border-color: var(--bio-accent-border);
  background: var(--bio-accent-dim);
  color: var(--bio-accent-text);
}

.bio-ai-send-btn.is-stop {
  border-color: var(--bio-error);
  background: var(--bio-row);
  color: var(--bio-error-text);
}

.bio-ai-mode-btn.is-steer,
.bio-ai-planmode-btn.is-on {
  border-color: var(--bio-accent-border);
  background: var(--bio-accent-dim);
  color: var(--bio-accent-text);
}

.bio-ai-send-btn:disabled,
.bio-ai-mode-btn:disabled,
.bio-ai-planmode-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

/* 队列条：抽屉标题与对话区之间 */
.bio-ai-queue.is-hidden,
.bio-ai-plan.is-hidden {
  display: none;
}

.bio-ai-queue {
  flex: none;
  max-height: 96px;
  overflow: auto;
  padding: 6px 14px 8px;
  border-bottom: 1px solid var(--bio-line);
  background: var(--bio-row);
}

.bio-ai-queue-summary {
  color: var(--bio-accent-text);
  font: var(--bio-font-xs) / 1.5 inherit;
}

.bio-ai-queue-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 4px;
}

.bio-ai-queue-item {
  display: flex;
  align-items: center;
  gap: 6px;
}

.bio-ai-queue-mode {
  flex: none;
  padding: 2px 6px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  color: var(--bio-muted);
  font: var(--bio-font-xs) / 1.2 inherit;
  cursor: pointer;
}

.bio-ai-queue-mode.is-steer {
  border-color: var(--bio-accent-border);
  color: var(--bio-accent-text);
}

.bio-ai-queue-text {
  flex: 1 1 auto;
  min-width: 40px;
  height: 22px;
  padding: 0 6px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-field);
  color: var(--bio-text);
  font: var(--bio-font-xs) / 1 inherit;
}

.bio-ai-queue-act {
  flex: none;
  padding: 2px 6px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-muted);
  font: var(--bio-font-xs) / 1.2 inherit;
  cursor: pointer;
}

.bio-ai-queue-act.is-warn {
  color: var(--bio-error-text);
}

/* 计划面板：浮在抽屉上方 */
.bio-ai-plan {
  position: fixed;
  left: 12px;
  right: 12px;
  bottom: 412px;
  z-index: 21;
  max-height: min(340px, 46vh);
  overflow: auto;
  padding: 10px 12px;
  border: 1px solid var(--bio-accent-border);
  border-radius: var(--bio-radius-md);
  background: var(--bio-panel);
  box-shadow: var(--bio-shadow);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.bio-ai-plan-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.bio-ai-plan-title {
  font: var(--bio-font-md) / 1.3 inherit;
  color: var(--bio-text);
  font-weight: 600;
}

.bio-ai-plan-status {
  padding: 2px 7px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  color: var(--bio-muted);
  font: var(--bio-font-xs) / 1.2 inherit;
}

.bio-ai-plan-status.is-running,
.bio-ai-plan-status.is-approved {
  border-color: var(--bio-accent-border);
  color: var(--bio-accent-text);
}

.bio-ai-plan-status.is-paused,
.bio-ai-plan-status.is-halted {
  color: var(--bio-warn, var(--bio-text)); /* 外壳没有 --bio-warn 时回退文本色 */
}

.bio-ai-plan-status.is-escalated,
.bio-ai-plan-status.is-returned {
  color: var(--bio-error-text);
}

.bio-ai-plan-status.is-done {
  color: var(--bio-ok);
}

.bio-ai-plan-goal {
  width: 100%;
  height: 26px;
  padding: 0 7px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-field);
  color: var(--bio-text);
  font: var(--bio-font-sm) / 1 inherit;
}

.bio-ai-plan-review {
  color: var(--bio-muted);
  font: var(--bio-font-xs) / 1.5 inherit;
}

.bio-ai-plan-reviews {
  display: flex;
  flex-direction: column;
  gap: 2px;
  color: var(--bio-muted);
  font: var(--bio-font-xs) / 1.5 inherit;
}

.bio-ai-plan-review-round.is-pass {
  color: var(--bio-ok);
}

.bio-ai-plan-review-round.is-needs_revision,
.bio-ai-plan-review-round.is-reject {
  color: var(--bio-error-text);
}

.bio-ai-plan-tasks {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.bio-ai-plan-task {
  display: grid;
  grid-template-columns: 18px minmax(80px, 1fr) 76px minmax(70px, 0.8fr) 36px minmax(80px, 1fr) minmax(90px, 1.1fr) 58px;
  gap: 4px;
  align-items: center;
  padding-top: 4px;
  border-top: 1px solid var(--bio-line);
}

.bio-ai-plan-index {
  color: var(--bio-muted);
  font: var(--bio-font-xs) / 1 inherit;
  text-align: right;
}

.bio-ai-plan-field {
  min-width: 0;
  height: 24px;
  padding: 0 5px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-field);
  color: var(--bio-text);
  font: var(--bio-font-xs) / 1 inherit;
}

.bio-ai-plan-writes {
  display: flex;
  align-items: center;
  gap: 3px;
  color: var(--bio-muted);
  font: var(--bio-font-xs) / 1 inherit;
}

.bio-ai-plan-taskstatus {
  color: var(--bio-muted);
  font: var(--bio-font-xs) / 1 inherit;
  white-space: nowrap;
}

.bio-ai-plan-taskstatus.is-done {
  color: var(--bio-ok);
}

.bio-ai-plan-taskstatus.is-failed {
  color: var(--bio-error-text);
}

.bio-ai-plan-taskstatus.is-running {
  color: var(--bio-accent-text);
}

.bio-ai-plan-issues {
  color: var(--bio-error-text);
  font: var(--bio-font-xs) / 1.5 inherit;
}

.bio-ai-plan-reason {
  width: 100%;
  height: 26px;
  padding: 0 7px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-field);
  color: var(--bio-text);
  font: var(--bio-font-xs) / 1 inherit;
}

.bio-ai-plan-acts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

/* 对话里的运行时提示 */
.bio-ai-notice {
  padding: 5px 9px;
  border-left: 2px solid var(--bio-line);
  color: var(--bio-muted);
  font: var(--bio-font-xs) / 1.5 inherit;
}

.bio-ai-notice.is-stopped {
  border-left-color: var(--bio-error);
  color: var(--bio-error-text);
}

.bio-ai-notice.is-warn,
.bio-ai-notice.is-interrupted {
  border-left-color: var(--bio-accent-border);
  color: var(--bio-accent-text);
}

.bio-ai-notice.is-error {
  border-left-color: var(--bio-error);
  color: var(--bio-error-text);
}

.bio-ai-notice.is-done {
  border-left-color: var(--bio-ok);
  color: var(--bio-ok);
}

.bio-ai-notice.is-plan {
  border-left-color: var(--bio-accent);
  color: var(--bio-accent-text);
}

.bio-ai-role-line,
.bio-ai-mail,
.bio-ai-task-line {
  color: var(--bio-muted);
  font: var(--bio-font-xs) / 1.5 inherit;
}

.bio-ai-task-line.is-ok {
  color: var(--bio-ok);
}

.bio-ai-task-line.is-warn {
  color: var(--bio-error-text);
}

.bio-ai-review {
  padding: 4px 8px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-row);
  color: var(--bio-muted);
  font: var(--bio-font-xs) / 1.5 inherit;
}

.bio-ai-review.is-ok {
  border-color: var(--bio-ok);
  color: var(--bio-ok);
}

.bio-ai-review.is-warn {
  border-color: var(--bio-accent-border);
  color: var(--bio-accent-text);
}

.bio-ai-review.is-error {
  border-color: var(--bio-error);
  color: var(--bio-error-text);
}

.bio-ai-review-head {
  font-weight: 600;
}

.bio-ai-review-finding {
  margin-top: 2px;
}

.bio-ai-msg.is-steer .bio-ai-bubble {
  border-style: dashed;
}

/* ── dock 模式（P235）：AI 抽屉整体搬进底部共享 dock 的「AI」标签 ──
 *
 * 旧模式是"38px 输入条 + fixed 浮层抽屉"；dock 里会话区就是标签内容，
 * 输入条固定在标签底部。提案/计划卡在标签内绝对定位，不再越出 dock。
 * 全部使用 token，新样式不引入裸色值。
 */
.bio-ai-assistant.is-dock {
  flex-direction: column;
  align-items: stretch;
  height: 100%;
  min-height: 0;
  position: relative;
  overflow: hidden;
}
.bio-ai-assistant.is-dock .bio-ai-drawer {
  position: static;
  left: auto;
  right: auto;
  bottom: auto;
  width: auto;
  height: auto;
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  margin: 0;
  /* flex item 上的 z-index 会建立层叠上下文，把绝对定位的提案卡压到下面；
   * dock 里抽屉不是浮层，清掉 z-index 让提案/计划卡正常盖在会话上。 */
  z-index: auto;
  border-top: none;
  box-shadow: none;
  background: var(--bio-field);
}
.bio-ai-assistant.is-dock .bio-ai-drawer-body {
  min-height: 0;
}
.bio-ai-assistant.is-dock .bio-ai-form {
  flex: 0 0 auto;
  padding: var(--bio-space-1) var(--bio-space-2);
  border-top: 1px solid var(--bio-line);
  background: var(--bio-panel);
}
.bio-ai-assistant.is-dock .bio-ai-proposal,
.bio-ai-assistant.is-dock .bio-ai-plan {
  position: absolute;
  left: var(--bio-space-2);
  right: var(--bio-space-2);
  width: auto;
  transform: none;
  bottom: 52px;
  z-index: 12;
}
.bio-ai-assistant.is-dock .bio-ai-plan {
  bottom: 52px;
  max-height: 70%;
  overflow: auto;
}
.bio-ai-ctx-splitter {
  flex: 0 0 3px;
  cursor: ew-resize;
  background: var(--bio-line);
}
.bio-ai-ctx-splitter:hover {
  background: var(--bio-accent-border);
}
.bio-ai-proposal-conflict {
  margin: 0 11px;
  padding: 4px 8px;
  border: 1px solid var(--bio-accent-border);
  border-radius: var(--bio-radius-sm);
  color: var(--bio-accent-text);
  font-size: 11.5px;
  line-height: 1.4;
}
.bio-ai-proposal-conflict.is-hidden {
  display: none;
}
.bio-ai-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
`
