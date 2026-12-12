/**
 * AI 常驻条 / 会话抽屉 / 计划面板的样式。
 *
 * 外壳只画 38px 的条、`✦` 和 `.bio-ai-body` 容器；输入框、斜杠命令下拉、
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
 * | 输入行 | dock 内 37px（1px 上边框 + 4px + 28px + 4px） | 横向 `flex`：`✦` 前缀 + 输入框 `flex:1;min-width:0` + 右侧模型信息；不再有按钮/chip |
 * | 输入脚注 | 一行 11.5px/1.5 | 左端斜杠命令 + 合规说明，右端上下文占用 `12.3k / 24k · 51%` |
 * | 会话抽屉 | 340px（小屏 `55vh`） | 无 drawer head；状态行固定一行，对话区与右侧上下文各自滚动 |
 *
 * P311：模型信息在输入行右侧、`✦` 前缀与命令输入框的 `>` 同款；
 * 抽屉 head（会话 / 自动应用说明 / 清空 / 收起）已整体移除。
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
  /* 与命令输入行一致：前缀 / 输入框 / 模型信息之间留同一档间距（P311）。 */
  gap: var(--bio-space-1);
  margin: 0;
  /* 斜杠下拉以输入条为锚点（absolute）；非 dock 宿主改用 fixed，见下。 */
  position: relative;
}

/*
 * P311：输入框前缀 ✦ 与命令输入框的 >（.bio-cmd-dock-sign）同一套
 * 颜色/字号/行高/宽度策略——两者都是 flex:none 的单字符，行高小于
 * 28px 的输入框，所以加前缀不会把输入行撑高（AI/命令行等高）。
 */
.bio-ai-form .bio-ai-sign {
  flex: none;
  color: var(--bio-accent-text);
  font: var(--bio-font-ui) / 1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
  user-select: none;
}

/*
 * P265/P285：输入框与命令输入框（.bio-cmd-dock-input）逐项对齐——字号/
 * 行高/内边距/边框/字体族/高度都取同一组值：集中字号 --bio-font-ui
 * （11.5px）、行高 1.6、内边距 0 7px、1px 边框、高度 --bio-control-ui
 * （28px）。box-sizing:border-box 让 28px 就是**可见高度**，量出来不再
 * 多出上下 2px 边框（否则 AI/命令两行会差 2px）。
 */
.bio-ai-form .bio-ai-input {
  flex: 1 1 auto;
  min-width: 60px;
  box-sizing: border-box;
  height: var(--bio-control-ui);
  padding: 0 7px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  outline: none;
  background: var(--bio-field);
  color: var(--bio-text);
  font: var(--bio-font-ui) / 1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
}
.bio-ai-form .bio-ai-input:focus {
  border-color: var(--bio-accent-border);
  box-shadow: 0 0 0 2px var(--bio-focus-ring-soft);
}

.bio-ai-form .bio-ai-input::placeholder {
  color: var(--bio-muted, #7d8b9a);
}

/* busy 时输入框禁用：视觉上明确"这一轮还没结束"，也堵住重复发送 */
.bio-ai-form .bio-ai-input:disabled {
  opacity: 0.65;
  cursor: progress;
}

/*
 * P311：模型信息从抽屉标题栏移到输入框同一行右侧
 * （DeepSeek · deepseek-flash）。flex:none + ellipsis，长模型名不会
 * 把输入框挤到不可用；配色与原来的标题栏一致（muted）。
 */
/* 运行中的「停止」：只在忙碌时出现，空闲隐藏（P311 不放常驻按钮）。 */
.bio-ai-form .bio-ai-stop {
  flex: none;
  margin-left: 8px;
  padding: 2px 10px;
  border: 1px solid var(--bio-border);
  border-radius: 999px;
  background: transparent;
  color: var(--bio-muted);
  cursor: pointer;
  font: var(--bio-font-ui) / 1.4 inherit;
}

.bio-ai-form .bio-ai-stop:hover {
  border-color: var(--bio-danger, var(--bio-warn));
  color: var(--bio-danger, var(--bio-warn));
}

.bio-ai-form .bio-ai-model {
  flex: none;
  max-width: 36%;
  margin-left: auto;
  overflow: hidden;
  color: var(--bio-muted);
  text-overflow: ellipsis;
  white-space: nowrap;
  font: var(--bio-font-ui) / 1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
}

/* ── 斜杠命令下拉（P265） ───────────────────────────────────────
 *
 * 首字符 / 打开，继续输入过滤；↑↓ 高亮、Enter 执行、Esc 关闭。
 * dock 模式下绝对定位在输入条上方（标签内容高度足够，不越界）；
 * 旧宿主是 38px 的 overflow:hidden 槽位，改用 fixed（panel.js 写坐标）。
 */
.bio-ai-slash-menu {
  position: absolute;
  left: 0;
  right: 0;
  bottom: calc(100% + 6px);
  z-index: 40;
  max-height: 240px;
  overflow: auto;
  padding: var(--bio-space-1);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-panel);
  box-shadow: 0 6px 24px var(--bio-shadow);
}

.bio-ai-slash-menu.is-hidden {
  display: none;
}

.bio-ai-slash-menu.is-floating {
  position: fixed;
  right: auto;
  bottom: auto;
}

.bio-ai-slash-option {
  display: flex;
  align-items: baseline;
  gap: var(--bio-space-2);
  padding: 3px var(--bio-space-2);
  border-radius: var(--bio-radius-sm);
  color: var(--bio-text);
  font: var(--bio-font-ui) / 1.6 ui-sans-serif, system-ui, sans-serif;
  cursor: pointer;
}

.bio-ai-slash-option.is-active,
.bio-ai-slash-option[aria-selected='true'] {
  background: var(--bio-hover);
}

.bio-ai-slash-name {
  flex: none;
  min-width: 58px;
  color: var(--bio-accent-text);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.bio-ai-slash-desc {
  min-width: 0;
  overflow: hidden;
  color: var(--bio-text-dim);
  text-overflow: ellipsis;
  white-space: nowrap;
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

/* 轮末摘要（P273）：只显示按对象类型统计的数量，视觉上与模型正文分开 */
.bio-ai-msg.is-summary .bio-ai-bubble {
  color: var(--bio-text);
  font-variant-numeric: tabular-nums;
}

/* 轮末复合撤销条：紧接摘要行下方，不污染摘要气泡文本本身 */
.bio-ai-turn-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: 34px;
  font-size: var(--bio-font-ui);
  color: var(--bio-text-dim);
}

/* ── 按钮：计划面板 / 错误气泡里的行内操作 ── */

.bio-ai-btn {
  padding: 5px 12px;
  border: 1px solid var(--bio-line, #26313d);
  border-radius: var(--bio-radius-md);
  background: var(--bio-control-bg);
  color: var(--bio-text, #d8e2ec);
  font: inherit;
  font-size: var(--bio-font-ui);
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

/*
 * P311：整个 drawer head 已移除（会话标题 / 自动应用说明 / 模型 / 清空 /
 * 收起都不再占一条独立行）。运行状态改为 body 顶部的一行：固定一行高，
 * 状态出现/消失时不把对话区顶得跳上跳下。
 */
.bio-ai-status-row {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  min-height: calc(var(--bio-font-ui) * 1.5);
  padding: 0 14px;
  overflow: hidden;
  font: var(--bio-font-ui) / 1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
}

.bio-ai-status {
  min-width: 0;
  overflow: hidden;
  color: var(--bio-muted, #7d8b9a);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 对话列：状态行在上、对话区占满剩余高度（文内滚动）。 */
.bio-ai-chat-column {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.bio-ai-drawer-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
}

/* 输入框下方脚注（P311）：左端斜杠命令 + 合规说明，右端上下文占用。 */
.bio-ai-input-foot {
  flex: none;
  display: flex;
  align-items: baseline;
  gap: var(--bio-space-2);
  min-width: 0;
  overflow: hidden;
}

/* 合规提示（P224/P311）：常驻一行，不参与对话滚动，也不逐轮追加。 */
.bio-ai-legal-note {
  flex: 1 1 auto;
  min-width: 0;
  /* 与命令输入框下方提示行完全同一套排版（P285：11.5px / 1.5）。 */
  padding: 0 0 var(--bio-space-1) var(--bio-space-2);
  border-top: none;
  color: var(--bio-muted);
  font: var(--bio-font-ui) / 1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/*
 * 上下文占用（P311）：12.3k / 24k · 51%。
 * 数字用 tabular-nums，发送/压缩前后不抖动；>=80% 琥珀色、>=100% 错误色。
 */
.bio-ai-context-meter {
  flex: none;
  padding: 0 var(--bio-space-2) var(--bio-space-1) 0;
  color: var(--bio-muted);
  font: var(--bio-font-ui) / 1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.bio-ai-context-meter.is-warn {
  color: var(--bio-warn);
}

.bio-ai-context-meter.is-danger {
  color: var(--bio-error);
}

.bio-ai-chat {
  flex: 1 1 auto;
  min-width: 0;
  /* 在 .bio-ai-chat-column 里按列方向伸缩，必须允许收缩到 0 才能文内滚动。 */
  min-height: 0;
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
  border-radius: var(--bio-radius-md);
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
  /* 与命令历史同一字号/行高，切换标签时正文不再一大一小。 */
  font: var(--bio-font-ui) / 1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.bio-ai-msg.is-error .bio-ai-bubble {
  color: var(--bio-error, #ff6b6b);
}

/* ── Markdown 正文（P332） ─────────────────────────────────────
 *
 * 助手最终回复 / 轮末摘要按 Markdown 渲染；流式期间仍是纯文本，轮末在
 * 同一个气泡里重画，所以这里只负责“富文本长什么样”。尺寸沿用 11.5px 的
 * --bio-font-ui，颜色全部读外壳 token：深色/浅色自动跟随，不引入第三套色。
 *
 * 代码块与表格各自横向滚动（overflow-x: auto），不让长行把整个对话区撑宽。
 */
.bio-ai-bubble.is-md {
  /* 块级元素自带 margin；继承 pre-wrap 会把源码换行渲染成双倍空行 */
  white-space: normal;
}

.bio-ai-md {
  min-width: 0;
  overflow-wrap: anywhere;
}

.bio-ai-md > :first-child {
  margin-top: 0;
}

.bio-ai-md > :last-child {
  margin-bottom: 0;
}

.bio-ai-md-p {
  margin: 0 0 6px;
}

.bio-ai-md-heading {
  margin: 9px 0 4px;
  color: var(--bio-text);
  font-weight: 600;
  line-height: 1.35;
}

.bio-ai-md h1 {
  font-size: calc(var(--bio-font-ui) * 1.35);
}

.bio-ai-md h2 {
  font-size: calc(var(--bio-font-ui) * 1.25);
}

.bio-ai-md h3 {
  font-size: calc(var(--bio-font-ui) * 1.16);
}

.bio-ai-md h4,
.bio-ai-md h5,
.bio-ai-md h6 {
  font-size: var(--bio-font-ui);
}

.bio-ai-md-list {
  margin: 0 0 6px;
  padding-left: 18px;
}

.bio-ai-md-item + .bio-ai-md-item {
  margin-top: 2px;
}

.bio-ai-md-list.is-loose > .bio-ai-md-item + .bio-ai-md-item {
  margin-top: 4px;
}

.bio-ai-md-item > .bio-ai-md-list {
  margin: 2px 0 0;
}

.bio-ai-md-item.is-task {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  margin-left: -16px;
  list-style: none;
}

.bio-ai-md-task {
  flex: none;
  margin: 2px 0 0;
  accent-color: var(--bio-accent);
}

.bio-ai-md-task-body {
  min-width: 0;
}

.bio-ai-md-quote {
  margin: 0 0 6px;
  padding: 1px 0 1px 9px;
  border-left: 2px solid var(--bio-line);
  color: var(--bio-text-dim);
}

.bio-ai-md-quote > :last-child {
  margin-bottom: 0;
}

.bio-ai-md-hr {
  margin: 8px 0;
  border: 0;
  border-top: 1px solid var(--bio-line);
}

.bio-ai-md-inline-code {
  padding: 0 3px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-chip-bg);
  color: var(--bio-text);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.95em;
}

.bio-ai-md-code {
  margin: 6px 0 8px;
  overflow: hidden;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-field);
}

.bio-ai-md-code-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 1px 4px 1px 8px;
  border-bottom: 1px solid var(--bio-line);
  color: var(--bio-muted);
  font-size: var(--bio-font-ui);
  line-height: 1.5;
}

.bio-ai-md-code-lang {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.bio-ai-md-copy {
  flex: none;
  margin-left: auto;
  padding: 0 6px;
  border: 1px solid transparent;
  border-radius: var(--bio-radius-md);
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: var(--bio-font-ui);
  cursor: pointer;
}

.bio-ai-md-copy:hover {
  background: var(--bio-hover);
  color: var(--bio-text);
}

.bio-ai-md-copy:focus-visible {
  outline: 2px solid var(--bio-accent-border);
  outline-offset: 1px;
}

.bio-ai-md-pre {
  margin: 0;
  padding: 8px;
  overflow-x: auto;
}

.bio-ai-md-pre code {
  display: block;
  min-width: max-content;
  color: var(--bio-text);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: var(--bio-font-ui);
  line-height: 1.55;
  white-space: pre;
}

.bio-ai-md-table-wrap {
  max-width: 100%;
  margin: 6px 0 8px;
  overflow-x: auto;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
}

.bio-ai-md-table {
  min-width: 100%;
  border-collapse: collapse;
  color: var(--bio-text);
  font-size: var(--bio-font-ui);
  line-height: 1.5;
}

.bio-ai-md-th,
.bio-ai-md-td {
  padding: 3px 8px;
  border-right: 1px solid var(--bio-line);
  border-bottom: 1px solid var(--bio-line);
  text-align: left;
  vertical-align: top;
}

.bio-ai-md-th:last-child,
.bio-ai-md-td:last-child {
  border-right: 0;
}

.bio-ai-md-table tbody tr:last-child td {
  border-bottom: 0;
}

.bio-ai-md-th {
  background: var(--bio-chip-bg);
  font-weight: 600;
}

.bio-ai-md-th.is-center,
.bio-ai-md-td.is-center {
  text-align: center;
}

.bio-ai-md-th.is-right,
.bio-ai-md-td.is-right {
  text-align: right;
}

.bio-ai-md-link {
  color: var(--bio-accent-text);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.bio-ai-md-link:hover {
  color: var(--bio-accent-text-strong);
}

.bio-ai-md-del {
  color: var(--bio-text-dim);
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
  font-size: var(--bio-font-ui);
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
  font-size: var(--bio-font-ui);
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
  border-radius: var(--bio-radius-sm);
  background: var(--bio-chip-bg);
  color: var(--bio-text-dim);
  font: var(--bio-font-ui) / 1 ui-monospace, Menlo, Consolas, monospace;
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
  font-size: var(--bio-font-ui);
  line-height: 1.6;
}

.bio-ai-ctx-warn {
  margin: 4px 0 0;
  color: var(--bio-warn);
  font-size: var(--bio-font-ui);
  line-height: 1.6;
}

@media (max-width: 900px) {
  .bio-ai-ctx {
    display: none;
  }
}

/* ────────────────── P120：队列、计划、角色、通知 ────────────────── */
/*
 * 新增块只使用外壳的 CSS 变量，不引入新的裸颜色（设计 token 门禁按指纹计数；
 * 新颜色会被判为新增违规）。角色/状态靠背景与边框的变量组合区分。
 */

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
  font: var(--bio-font-ui) / 1.5 inherit;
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
  font: var(--bio-font-ui) / 1.2 inherit;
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
  font: var(--bio-font-ui) / 1 inherit;
}

.bio-ai-queue-act {
  flex: none;
  padding: 2px 6px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-muted);
  font: var(--bio-font-ui) / 1.2 inherit;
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
  font: var(--bio-font-ui) / 1.3 inherit;
  color: var(--bio-text);
  font-weight: 600;
}

.bio-ai-plan-status {
  padding: 2px 7px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  color: var(--bio-muted);
  font: var(--bio-font-ui) / 1.2 inherit;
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
  box-sizing: border-box;
  height: var(--bio-control-ui);
  padding: 0 7px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-field);
  color: var(--bio-text);
  font: var(--bio-font-ui) / 1 inherit;
}

.bio-ai-plan-review {
  color: var(--bio-muted);
  font: var(--bio-font-ui) / 1.5 inherit;
}

.bio-ai-plan-reviews {
  display: flex;
  flex-direction: column;
  gap: 2px;
  color: var(--bio-muted);
  font: var(--bio-font-ui) / 1.5 inherit;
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
  font: var(--bio-font-ui) / 1 inherit;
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
  font: var(--bio-font-ui) / 1 inherit;
}

.bio-ai-plan-writes {
  display: flex;
  align-items: center;
  gap: 3px;
  color: var(--bio-muted);
  font: var(--bio-font-ui) / 1 inherit;
}

.bio-ai-plan-taskstatus {
  color: var(--bio-muted);
  font: var(--bio-font-ui) / 1 inherit;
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
  font: var(--bio-font-ui) / 1.5 inherit;
}

.bio-ai-plan-reason {
  width: 100%;
  box-sizing: border-box;
  height: var(--bio-control-ui);
  padding: 0 7px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-field);
  color: var(--bio-text);
  font: var(--bio-font-ui) / 1 inherit;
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
  font: var(--bio-font-ui) / 1.5 inherit;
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
  font: var(--bio-font-ui) / 1.5 inherit;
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
  font: var(--bio-font-ui) / 1.5 inherit;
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
  /* 与命令标签的输入行同高：上下都留 var(--bio-space-1)，输入框自身
   * 的内边距/边框/高度与命令输入框一致（P285：28px）。两行都是
   * 1px 上边框 + 4px + 28px + 4px = 37px，切标签时底栏不跳。
   * 旧实现只留横向内边距，导致 AI 行比命令行矮 8px（P265 回归失败）。 */
  padding: var(--bio-space-1) var(--bio-space-2);
  border-top: 1px solid var(--bio-line);
  background: var(--bio-panel);
}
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
.bio-ai-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.bio-ai-py-card {
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-panel);
  padding: 8px 10px;
  margin: 6px 0;
  font-size: var(--bio-font-ui);
}
.bio-ai-py-card.is-error {
  border-color: var(--bio-warn-border);
}
.bio-ai-py-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.bio-ai-py-title {
  font-weight: 600;
  color: var(--bio-text);
}
.bio-ai-py-card.is-error .bio-ai-py-title {
  color: var(--bio-warn);
}
.bio-ai-py-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.bio-ai-py-copy {
  padding: 2px 8px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: transparent;
  color: var(--bio-text-dim);
  font-size: var(--bio-font-ui);
  cursor: pointer;
}
.bio-ai-py-copy:hover {
  border-color: var(--bio-accent-border);
  color: var(--bio-text);
}
.bio-ai-py-err {
  margin: 6px 0 0;
  color: var(--bio-warn);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.bio-ai-py-pre {
  margin: 6px 0 0;
  padding: 6px 8px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-chip-bg);
  color: var(--bio-text);
  font: var(--bio-font-ui) / 1.45 ui-monospace, Menlo, Consolas, monospace;
  white-space: pre-wrap;
  overflow-x: auto;
  max-height: 220px;
}
.bio-ai-py-details {
  margin-top: 6px;
}
.bio-ai-py-details > summary {
  cursor: pointer;
  color: var(--bio-muted);
  user-select: none;
}
.bio-ai-py-note {
  margin: 4px 0 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-ui);
}
`
