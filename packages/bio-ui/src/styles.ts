/**
 * 外壳样式。
 *
 * 以字符串形式内联注入，这样外壳既能被构建工具打包，
 * 也能在无构建的静态页面里直接用——UI 机制层不该强迫使用者引入 CSS 管线。
 *
 * 配色与密度对齐设计稿 `docs/ui-mockups/01-main.html`：
 *
 *  - 面板标题 11.5px、正文 12.5–13px；
 *  - 表格行高 26px、状态栏 26px、AI 条 38px；
 *  - 数字一律 `font-variant-numeric: tabular-nums`（对齐是表格可读性的前提）。
 *
 * 尺寸不是写死的：左/右栏宽度、底栏高度由 `createShell` 写到 `.bio-shell`
 * 的 CSS 变量上（`--bio-left-width` 等），拖拽/持久化只改状态，不改样式表。
 *
 * **色值不在本文件**：`.bio-root` 的 `--bio-*` 变量由 `tokens.ts` 的
 * `tokensCss()` 生成后拼在字符串开头；下面的规则只写 `var(--bio-*)`，
 * 不再手写 hex/rgba。新增颜色请改 `tokens.ts`，不要在这里加。
 */
import { tokensCss } from './tokens.ts'

export const SHELL_STYLES = `${tokensCss()}

.bio-root {
  height: 100%;
  color: var(--bio-text);
  background: var(--bio-bg);
  /*
   * 原生控件（select 的选项弹层、复选框、日期选择器）按 color-scheme
   * 决定配色，**CSS 改不到弹层内部**：不声明时 Chromium 用浅色主题渲染选项，
   * 于是深色面板上弹出一块白底黑字的列表（实测 case-type 的 select 背景是
   * rgb(239,239,239)）。
   */
  color-scheme: dark;
  font: 12.5px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
    "Microsoft YaHei", sans-serif;
  -webkit-font-smoothing: antialiased;
}

.bio-shell {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}

/* ── 三行：通宽功能区 / 三栏工作行 / 通宽状态栏 ───────────────
 *
 * 左/右栏**从功能区下沿通到状态栏上沿**：功能区与状态栏是通宽的行，夹在
 * 中间的工作行才是三列。用 flex 而不是 grid-template-areas：槽位可以隐藏
 * （左栏没有面板时不留空条），flex 下 display:none 的列自然不再占位，
 * 不需要在网格模板里补 0 宽度。
 */

.bio-ribbon-host,
.bio-status-host {
  flex: 0 0 auto;
  min-width: 0;
}

.bio-work-row {
  display: flex;
  flex-direction: row;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

/* 列宽 = 槽位内容宽（CSS 变量）+ 3px 分隔条。变量语义与"左右栏还在主槽位
 * 行里"时完全一致：「--bio-left-width」 仍然是左栏内容宽度，不是列宽。
 */

.bio-col {
  display: flex;
  flex-direction: row;
  flex: 0 0 auto;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.bio-col.is-left {
  flex: 0 0 calc(var(--bio-left-width, 248px) + 3px);
  width: calc(var(--bio-left-width, 248px) + 3px);
}

.bio-col.is-right {
  flex: 0 0 calc(var(--bio-right-width, 312px) + 3px);
  width: calc(var(--bio-right-width, 312px) + 3px);
}

/* 折叠（或没有面板）时整列消失：不留一条只有分隔条的空白带 */
.bio-col.is-hidden {
  display: none;
  width: 0;
}

/* 列里的槽位吃满剩余宽度（列宽已扣掉分隔条）；槽位自身仍是纵向 flex */
.bio-col > .bio-slot {
  flex: 1 1 auto;
  width: auto;
  height: 100%;
}

.bio-center {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  /* AI 抽屉/提案卡以中列为锚（见下方 「.bio-center .bio-ai-*」）；overflow
   * 让它们被裁在中列里，不会横跨左右栏 */
  position: relative;
  overflow: hidden;
}

.bio-main-row {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
}

.bio-slot {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--bio-panel);
}

.bio-slot.is-hidden {
  display: none;
}

/* 左/右栏的宽度由所属通高列给（「.bio-col.is-left/right」），槽位只负责边框：
 * 如果这里再写 flex-basis，列宽与槽位宽会互相抢，折叠/拖动时容易差 3px。 */
.bio-slot-left {
  border-right: 1px solid var(--bio-line);
}

.bio-slot-main {
  flex: 1 1 auto;
  background: var(--bio-field);
}

.bio-slot-right {
  border-left: 1px solid var(--bio-line);
}

.bio-slot-bottom {
  flex: 0 0 var(--bio-bottom-height, 148px);
  height: var(--bio-bottom-height, 148px);
  border-top: 1px solid var(--bio-line);
}

/* ── 顶部槽位（平台功能区专用） ─────────────────────────────
 *
 * 高度归功能区自己（「.bio-shell-ribbon」展开 122px / 折叠 28px）：槽位只做
 * "通宽、不参与三栏高度分配"的容器，不能再给高度——否则会与功能区抢。
 * body 要能纵向容纳功能区（flex column）、不加内边距（功能区自己贴边画
 * 选项卡条与边框），也不滚动（功能区内部已有横向滚动容器）。
 *
 * 「.bio-ribbon-host」是历史类名，仍挂在同一个节点上（见 shell.ts 的
 * 「makeSlot」），宿主与既有选择器不用改。
 */
.bio-slot-top {
  flex: 0 0 auto;
  min-width: 0;
}

.bio-slot-top > .bio-slot-body {
  display: flex;
  flex-direction: column;
  padding: 0;
  min-height: 0;
  overflow: hidden;
}

/* ── AI 条（38px 常驻；输入框与上下文 chip 由 AI 插件渲染） ── */

.bio-slot-ai {
  flex: 0 0 38px;
  height: 38px;
  flex-direction: row;
  align-items: center;
  gap: 9px;
  padding: 0 12px;
  background: var(--bio-bar);
  border-top: 1px solid var(--bio-accent-border);
  border-bottom: 1px solid var(--bio-accent-dim);
}

.bio-slot-ai .bio-slot-head {
  display: none;
}

.bio-ai-star {
  flex: none;
  color: var(--bio-accent);
  font-size: 15px;
  line-height: 1;
}

.bio-ai-body {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  overflow: hidden;
}

.bio-ai-placeholder {
  color: var(--bio-muted);
  font-size: 13px;
}

/* ── AI 浮层（会话抽屉 / 提案卡）：按**中列**锚定 ────────────────
 *
 * AI 面板（不归外壳所有）给这两块写的是 「position: fixed」：它按整个窗口底部
 * 定位，会横跨左/右栏。左右栏通高之后这不再成立——浮层必须只属于中间列。
 *
 * 外壳**不改插件代码**，只改锚定方式（CSS 类名约定）：
 *
 *  1. 把 ai 槽位的 body 改回 「position: static」。于是绝对定位的浮层以
 *     「.bio-center」（「position: relative」）为包含块；
 *  2. CSS 规定 「overflow: hidden」 的裁剪**不作用于**包含块在裁剪元素之外的
 *     子孙——浮层的包含块是中列，所以它能正常画出 38px 的 ai 条，不会像普通
 *     子元素那样被 「.bio-slot-ai」 裁掉；
 *  3. 「bottom: 38px」 = 中列里 AI 条的高度（状态栏现在是通宽的第三行，
 *     不在中列内部）；插件原来的 64px 是"AI 条 + 状态栏"，减掉状态栏正好
 *     是 38px，浮层仍然贴在 AI 条上沿；
 *  4. 宽度从窗口的 「100vw」 换成相对中列的 「min(760px, 100%)」，水平居中；
 *     「left/right: 0」 保证锚定盒不越出中列（左右栏不会被压住）。
 *
 * 插件若被装进没有 「.bio-center」 的宿主，这些选择器不命中，它仍是原来的
 * 「position: fixed」——插件单独使用时的行为不变。
 */

.bio-slot-ai,
.bio-slot-ai > .bio-slot-body {
  position: static;
}

.bio-center .bio-ai-drawer {
  position: absolute;
  /* 锚定盒仍占满中列（不越界到左右栏），抽屉本体封顶 760px 并水平居中 */
  left: 0;
  right: 0;
  width: min(760px, 100%);
  margin: 0 auto;
  bottom: 38px;
}

.bio-center .bio-ai-proposal {
  position: absolute;
  left: 50%;
  bottom: 38px;
  transform: translateX(-50%);
  width: min(760px, calc(100% - 24px));
}

.bio-ai-input {
  flex: 1;
  min-width: 0;
  padding: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--bio-text);
  font: inherit;
  font-size: 13.5px;
}

.bio-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border: 1px solid var(--bio-line);
  border-radius: 999px;
  background: var(--bio-chip-bg);
  color: var(--bio-text-dim);
  font-size: 11.5px;
  white-space: nowrap;
}

.bio-chip.is-accent {
  border-color: var(--bio-accent-border);
  color: var(--bio-accent-text);
}

.bio-chip.is-num {
  font-variant-numeric: tabular-nums;
}

/* ── 拖动分隔条 ─────────────────────────────────────────── */

.bio-splitter {
  flex: 0 0 3px;
  background: var(--bio-line);
  opacity: 0.7;
  position: relative;
  z-index: 5;
}

.bio-splitter:hover {
  background: var(--bio-accent);
  opacity: 1;
}

.bio-splitter.is-hidden {
  display: none;
}

.bio-splitter-left,
.bio-splitter-right {
  cursor: col-resize;
}

.bio-splitter-bottom {
  cursor: row-resize;
}

/* ── 左栏（平台所有：工作区/设置 + 插件面板） ───────────────
 *
 * 左栏顶部只有工作区选择器 + 设置/收起按钮：品牌字标在功能区选项卡条
 * （见 「ribbon.ts」 的 「.bio-shell-ribbon-brand」），副标题只做 tooltip。
 * 省下的约 56px 高度全部归结构树。
 */

.bio-rail-top {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
}

.bio-rail-actions {
  display: flex;
  flex: none;
  gap: 2px;
}

.bio-workspace-select {
  flex: 1 1 auto;
  min-width: 0;
  padding: 4px 7px;
  border: 1px solid var(--bio-line);
  border-radius: 5px;
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: inherit;
  font-size: 12px;
}

.bio-workspace-select:focus {
  outline: none;
  border-color: var(--bio-accent);
}

/* 左栏活动栏：同一时刻只显示一个左栏面板，图标+标题切换 */
.bio-left-activity {
  flex: none;
  display: flex;
  gap: 2px;
  padding: 0 8px 6px;
  overflow-x: auto;
}

.bio-left-tab {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
}

.bio-left-tab:hover {
  background: var(--bio-control-bg);
  border-color: var(--bio-line);
  color: var(--bio-text);
}

.bio-left-tab.is-active {
  background: var(--bio-accent-dim);
  border-color: var(--bio-accent-border);
  color: var(--bio-accent-text-strong);
}

.bio-left-tab-icon {
  opacity: 0.9;
}

/* ── 槽位头 / 标签 ─────────────────────────────────────── */

.bio-slot-head {
  flex: none;
  display: flex;
  align-items: flex-end;
  height: 30px;
  padding: 0 8px;
  border-bottom: 1px solid var(--bio-line);
  background: var(--bio-panel);
}

.bio-slot-tabs {
  display: flex;
  align-items: flex-end;
  gap: 2px;
  flex: 1;
  min-width: 0;
  height: 100%;
  overflow-x: auto;
}

.bio-slot-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  padding-left: 6px;
  height: 100%;
}

.bio-tab {
  padding: 5px 11px;
  border: 1px solid transparent;
  border-bottom: none;
  border-radius: 6px 6px 0 0;
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: 11.5px;
  letter-spacing: 0.2px;
  cursor: pointer;
  white-space: nowrap;
}

.bio-tab:hover {
  color: var(--bio-text);
}

.bio-tab.is-active {
  background: var(--bio-bg);
  border-color: var(--bio-line);
  color: var(--bio-text);
  margin-bottom: -1px;
}

.bio-tab.is-flash {
  color: var(--bio-accent);
}

.bio-icon-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
}

.bio-icon-button:hover {
  background: var(--bio-control-bg);
  border-color: var(--bio-line);
  color: var(--bio-text);
}

.bio-slot-body {
  flex: 1 1 auto;
  min-height: 0;
  position: relative;
  overflow: auto;
}

/* 画布自己管理滚动/缩放，外壳不要再套一层滚动 */
.bio-slot-main > .bio-slot-body {
  overflow: hidden;
}

/* ── 堆叠槽位（右栏默认：属性/分析/结果三段常驻） ─────────
 *
 * 对齐设计稿 01-main.html 的右栏：没有全局标签栏，每段一个 28px 标题行，
 * 段间 1px 分隔线。最后一段（结果）flex:1 吃掉剩余高度并自滚；其余段
 * 按内容高度、封顶 240px 后自滚——窗口矮时先保结果，属性/分析在段内滚。
 */
.bio-slot.is-stack > .bio-slot-head {
  display: none;
}

.bio-slot.is-stack > .bio-slot-body {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.bio-stack-section {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  min-height: 0;
  border-bottom: 1px solid var(--bio-line);
}

.bio-stack-section:last-child {
  border-bottom: none;
}

/* 最后一段：吃掉剩余高度（设计稿里是"结果"段） */
.bio-stack-section.is-grow {
  flex: 1 1 auto;
}

.bio-stack-section-head {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 28px;
  padding: 0 10px;
  color: var(--bio-muted);
  font-size: 11.5px;
  letter-spacing: 0.6px;
  text-transform: uppercase;
  cursor: pointer;
  user-select: none;
}

.bio-stack-section-head:hover {
  background: var(--bio-panel-hover);
  color: var(--bio-text);
}

.bio-stack-section-head.is-flash {
  color: var(--bio-accent);
}

.bio-stack-section-head:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 1px var(--bio-accent-dim);
}

.bio-stack-section-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bio-stack-section-side {
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
  max-width: 60%;
}

/* 标题右侧的状态位：外壳只留位置，内容由面板自己渲染（例如"已求解 · 70 ms"） */
.bio-stack-section-meta {
  overflow: hidden;
  color: var(--bio-muted);
  font-size: 11px;
  letter-spacing: 0;
  text-transform: none;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bio-stack-section-arrow {
  width: 10px;
  font-size: 10px;
  line-height: 1;
  text-align: center;
}

/* 组内多面板时的"组内切换"下拉：小、无边框感，不抢标题的视觉重量 */
.bio-stack-section-select {
  max-width: 96px;
  padding: 0 2px;
  border: 1px solid var(--bio-line);
  border-radius: 3px;
  background: var(--bio-field);
  color: var(--bio-muted);
  font: inherit;
  font-size: 10.5px;
  letter-spacing: 0;
  text-transform: none;
}

.bio-stack-section-select:hover,
.bio-stack-section-select:focus {
  border-color: var(--bio-accent-dim);
  color: var(--bio-text);
  outline: none;
}

.bio-stack-section-body {
  flex: 0 1 auto;
  min-height: 0;
  max-height: 240px;
  overflow: auto;
}

/* 结果段吃掉剩余高度，不再封顶 */
.bio-stack-section.is-grow > .bio-stack-section-body {
  flex: 1 1 auto;
  max-height: none;
}

.bio-stack-section-body[hidden] {
  display: none;
}

/* ── 区域（组合点） ────────────────────────────────────── */

.bio-region {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.bio-region-item {
  min-width: 0;
}

/* ── 状态栏（26px） ─────────────────────────────────────── */

.bio-status {
  flex: 0 0 26px;
  height: 26px;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 0 10px;
  background: var(--bio-status-bg);
  border-top: 1px solid var(--bio-line);
  color: var(--bio-muted);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}

.bio-status-toggles {
  display: flex;
  align-items: center;
  gap: 3px;
  margin-left: auto;
}

.bio-status-toggle {
  padding: 1px 6px;
  border: 1px solid var(--bio-line);
  border-radius: 4px;
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: 10.5px;
  line-height: 1.5;
  cursor: pointer;
}

.bio-status-toggle:hover {
  color: var(--bio-text);
  border-color: var(--bio-line-hover);
}

.bio-status-toggle.is-active {
  background: var(--bio-accent-dim);
  border-color: var(--bio-accent-border);
  color: var(--bio-accent-text);
}

.bio-status-toggle:disabled {
  opacity: 0.35;
  cursor: default;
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
  background: var(--bio-toast-bg);
  color: var(--bio-text);
  font-size: 12px;
  box-shadow: 0 6px 20px var(--bio-shadow);
  transition: opacity 0.24s ease, transform 0.24s ease;
}

.bio-toast-error {
  border-color: var(--bio-error);
  color: var(--bio-error-text);
}

.bio-toast.is-leaving {
  opacity: 0;
  transform: translateY(4px);
}

/* ── 表格（底栏面板复用；行高 26px、数字等宽） ───────────── */

/*
 * 列宽下限：底栏是 13 列（构件/结果表），中间列变窄后按百分比会被压到
 * 30–40px，标题与数值都被省略号吃掉。面板给的 「<col style="width:x%">」
 * 保留相对比例，这里只加一个下限——固定布局表格的最小宽度会把每列的
 * min-width 计进去，容器随即出现横向滚动。
 *
 * 为什么下限写在外壳而不是面板里：列宽是"宿主给的宽度不够时怎么办"的
 * 问题，和 「.bio-table」 的 26px 行高一样属于外壳表格约定；面板只描述
 * "这一列相对多宽"。行高完全不受影响（min-width 不碰高度）。
 */
.bio-table col {
  min-width: 90px;
}

.bio-num {
  font-variant-numeric: tabular-nums;
}

.bio-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}

.bio-table th,
.bio-table td {
  height: 26px;
  padding: 0 10px;
  border-bottom: 1px solid var(--bio-table-line);
  text-align: left;
  white-space: nowrap;
}

.bio-table th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--bio-row);
  color: var(--bio-muted);
  font-weight: 500;
  font-size: 11.5px;
  letter-spacing: 0.3px;
}

.bio-table tbody tr:nth-child(even) td {
  background: var(--bio-row-alt);
}

.bio-table tbody tr.is-selected td {
  background: var(--bio-sel);
}

.bio-table tbody tr:hover td {
  background: var(--bio-row-hover);
}

.bio-edit {
  color: var(--bio-accent);
  text-decoration: underline dotted;
  text-underline-offset: 2px;
  cursor: pointer;
}

/* ── 设置面板（分组导航 + 内容栏 + footer） ───────────────
 *
 * 桌面 1440 下宽 1080（92vw 封顶），高度随内容在 560–760 之间收缩：
 * header/footer 固定、只有内容区滚动。左侧导航按语义分组，当前项用
 * 左侧 3px 强调条 + 深色底；颜色只用既有变量，不换肤。
 */

.bio-settings {
  position: fixed;
  inset: 0;
  display: none;
  align-items: center;
  justify-content: center;
  background: var(--bio-overlay);
  z-index: 30;
}

.bio-settings.is-open {
  display: flex;
}

/* 设置面板整体 border-box：宽/高与 216/58/56 的验收值都是**含边框**的
 * 视觉尺寸，content-box 下每条 1px 边框都会把尺寸顶超。 */
.bio-settings-panel,
.bio-settings-header,
.bio-settings-main,
.bio-settings-nav,
.bio-settings-body,
.bio-settings-footer,
.bio-settings-nav-item {
  box-sizing: border-box;
}

.bio-settings-panel {
  width: min(1080px, 92vw);
  min-height: 560px;
  max-height: min(760px, 88vh);
  display: flex;
  flex-direction: column;
  background: var(--bio-panel);
  border: 1px solid var(--bio-line);
  border-radius: 10px;
  overflow: hidden;
  box-shadow: 0 24px 64px var(--bio-shadow-strong);
}

.bio-settings-header {
  flex: 0 0 auto;
  height: 58px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 0 18px 0 22px;
  border-bottom: 1px solid var(--bio-line);
  background: var(--bio-surface);
}

.bio-settings-heading {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.bio-settings-header h2 {
  margin: 0;
  font-size: 19px;
  font-weight: 600;
  line-height: 1.2;
  letter-spacing: 0.01em;
}

.bio-settings-subtitle {
  margin: 0;
  overflow: hidden;
  color: var(--bio-muted);
  font-size: 12px;
  line-height: 1.4;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.bio-settings-close {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
}

.bio-settings-close:hover {
  background: var(--bio-row);
  border-color: var(--bio-line);
  color: var(--bio-text);
}

.bio-settings-main {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
}

.bio-settings-nav {
  flex: 0 0 216px;
  width: 216px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 10px 10px 16px;
  border-right: 1px solid var(--bio-line);
  background: var(--bio-surface);
  overflow-y: auto;
}

.bio-settings-nav-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 12px;
}

.bio-settings-nav-group:first-child {
  margin-top: 2px;
}

.bio-settings-nav-title {
  margin-bottom: 4px;
  padding: 0 8px;
  color: var(--bio-muted);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.bio-settings-nav-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 34px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}

.bio-settings-nav-item:hover {
  background: var(--bio-row);
  color: var(--bio-text);
}

.bio-settings-nav-item.is-active {
  background: var(--bio-sel);
  color: var(--bio-text);
}

.bio-settings-nav-item.is-active::before {
  content: "";
  position: absolute;
  top: 7px;
  bottom: 7px;
  left: 0;
  width: 3px;
  border-radius: 0 2px 2px 0;
  background: var(--bio-accent);
}

.bio-settings-nav-icon {
  flex: 0 0 16px;
  width: 16px;
  color: inherit;
  font-size: 13px;
  line-height: 1;
  text-align: center;
  opacity: 0.85;
}

.bio-settings-nav-item.is-active .bio-settings-nav-icon {
  color: var(--bio-accent);
  opacity: 1;
}

.bio-settings-body {
  flex: 1 1 auto;
  min-width: 0;
  padding: 22px 28px 28px;
  overflow-y: auto;
}

.bio-settings-section {
  max-width: 720px;
  margin: 0 auto;
}

.bio-settings-section-head {
  margin-bottom: 16px;
}

.bio-settings-section h3 {
  margin: 0;
  color: var(--bio-text);
  font-size: 16px;
  font-weight: 600;
  line-height: 1.3;
}

.bio-settings-section-desc {
  margin: 6px 0 0;
  color: var(--bio-muted);
  font-size: 12px;
  line-height: 1.6;
}

.bio-settings-content {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.bio-settings-footer {
  flex: 0 0 auto;
  height: 56px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 0 22px;
  border-top: 1px solid var(--bio-line);
  background: var(--bio-surface);
}

.bio-settings-footer-note {
  color: var(--bio-muted);
  font-size: 11.5px;
}

.bio-settings-done {
  height: 32px;
  padding: 0 18px;
  border: 1px solid var(--bio-accent-dim);
  border-radius: 6px;
  background: var(--bio-accent);
  color: var(--bio-on-accent);
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}

.bio-settings-done:hover {
  filter: brightness(1.08);
}

.bio-settings-done:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--bio-focus-ring);
}

/* 设置页里的分组卡片：内容都进卡片，卡片之间由 content 的 gap 分隔。 */
.bio-settings-card {
  padding: 16px 18px;
  border: 1px solid var(--bio-line);
  border-radius: 8px;
  background: var(--bio-card);
}

.bio-settings-card-head {
  display: flex;
  align-items: baseline;
  gap: 10px;
  margin-bottom: 12px;
}

.bio-settings-card-title {
  margin: 0;
  color: var(--bio-text);
  font-size: 13px;
  font-weight: 600;
}

.bio-settings-card-desc {
  margin: 0;
  color: var(--bio-muted);
  font-size: 11.5px;
}

/* 显示页这类「label + 说明 + 控件」行：整行 hover，控件右对齐。 */
.bio-settings-rows {
  display: flex;
  flex-direction: column;
}

.bio-settings-row {
  display: flex;
  align-items: center;
  gap: 18px;
  min-height: 38px;
  padding: 6px 8px;
  margin: 0 -8px;
  border-radius: 6px;
}

.bio-settings-row + .bio-settings-row {
  margin-top: 12px;
}

.bio-settings-row:hover {
  background: var(--bio-row);
}

.bio-settings-row-text {
  flex: 1 1 auto;
  min-width: 0;
}

.bio-settings-row-label {
  color: var(--bio-text);
  font-size: 12.5px;
  line-height: 1.45;
}

.bio-settings-row-desc {
  margin-top: 2px;
  color: var(--bio-muted);
  font-size: 11.5px;
  line-height: 1.5;
}

.bio-settings-row-control {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  min-width: 0;
}

.bio-settings-row-control select,
.bio-settings-row-control input[type="text"] {
  box-sizing: border-box;
  width: 320px;
  max-width: 40vw;
  height: 32px;
  border-radius: 6px;
  font-size: 12.5px;
}

.bio-settings-row-control select:focus,
.bio-settings-row-control input[type="text"]:focus {
  outline: none;
  border-color: var(--bio-accent);
  box-shadow: 0 0 0 2px var(--bio-focus-ring-soft);
}

.bio-settings-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.bio-settings-actions-spacer {
  flex: 1 1 auto;
}

.bio-settings-statusline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.bio-settings-chip {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  padding: 4px 10px;
  border: 1px solid var(--bio-line);
  border-radius: 999px;
  background: var(--bio-field);
  color: var(--bio-muted);
  font-size: 11.5px;
  line-height: 1.4;
}

.bio-settings-chip.is-empty {
  display: none;
}

.bio-settings-chip.is-ok {
  border-color: var(--bio-accent-dim);
  background: var(--bio-sel);
  color: var(--bio-accent);
}

.bio-settings-chip.is-warn {
  color: var(--bio-warn);
}

.bio-settings-chip.is-error {
  color: var(--bio-error);
}

@media (max-width: 1100px) {
  .bio-settings-panel {
    width: min(1000px, 94vw);
  }

  .bio-settings-nav {
    flex-basis: 188px;
    width: 188px;
  }

  .bio-settings-body {
    padding: 20px 20px 24px;
  }
}

@media (max-width: 720px) {
  .bio-settings-panel {
    width: calc(100vw - 24px);
    min-height: 0;
    max-height: calc(100vh - 24px);
  }

  .bio-settings-nav {
    flex-basis: 152px;
    width: 152px;
    padding: 8px 6px;
  }

  .bio-settings-nav-item {
    padding: 0 8px;
    font-size: 12px;
  }

  .bio-settings-body {
    padding: 16px 14px 20px;
  }

  .bio-settings-row {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
  }

  .bio-settings-row-control {
    justify-content: flex-start;
  }

  .bio-settings-row-control select,
  .bio-settings-row-control input[type="text"] {
    width: 100%;
    max-width: none;
  }

  .bio-settings-footer {
    padding: 0 14px;
  }
}

/* ── 配置表单（由 schema 派生，插件不写界面代码） ───────── */

/* 两列栅格：短字段（服务商 / 模型）并排，长字段（地址 / 路径 / 密钥）整行。
 * dense 回填让 baseUrl 这种整行字段不把后面的短字段挤到下一行：
 * DOM 顺序不变（屏幕阅读器仍按服务商 → 地址 → 模型 → Key 读），只是视觉
 * 上模型补到第一行右侧。 */
.bio-config-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  grid-auto-flow: row dense;
  gap: 16px 18px;
}

.bio-config-field {
  display: block;
  min-width: 0;
  margin-bottom: 16px;
}

.bio-config-fields .bio-config-field {
  margin-bottom: 0;
}

.bio-config-fields > .bio-config-field.is-full {
  grid-column: 1 / -1;
}

.bio-config-label {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
  color: var(--bio-muted);
  font-size: 12px;
  line-height: 1.4;
}

.bio-config-label > span:first-child {
  color: var(--bio-text);
}

.bio-config-hint {
  display: block;
  margin-top: 6px;
  color: var(--bio-muted);
  font-size: 11.5px;
  line-height: 1.6;
}

.bio-config-override {
  padding: 0 4px;
  border: 1px solid var(--bio-warn-border);
  border-radius: 3px;
  color: var(--bio-warn);
  font-size: 10px;
}

.bio-config-state {
  padding: 1px 7px;
  border: 1px solid var(--bio-line);
  border-radius: 999px;
  font-size: 10.5px;
  line-height: 16px;
}

.bio-config-state.is-on {
  border-color: var(--bio-accent-dim);
  background: var(--bio-sel);
  color: var(--bio-accent);
}

.bio-config-state.is-off {
  background: var(--bio-field);
  color: var(--bio-muted);
}

.bio-config-field input[type="text"],
.bio-config-field input[type="number"],
.bio-config-field input[type="password"],
.bio-config-field select {
  box-sizing: border-box;
  width: 100%;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--bio-line);
  border-radius: 6px;
  background: var(--bio-field);
  color: var(--bio-text);
  font: inherit;
  font-size: 12.5px;
  transition: border-color 0.12s, box-shadow 0.12s;
}

.bio-config-field input:focus,
.bio-config-field select:focus {
  outline: none;
  border-color: var(--bio-accent);
  box-shadow: 0 0 0 2px var(--bio-focus-ring-soft);
}

.bio-config-secret {
  display: flex;
  align-items: center;
  gap: 8px;
}

.bio-config-secret input {
  flex: 1 1 auto;
  min-width: 0;
}

.bio-config-secret-toggle {
  flex: 0 0 auto;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--bio-line);
  border-radius: 6px;
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
}

.bio-config-secret-toggle:hover {
  background: var(--bio-row);
  color: var(--bio-text);
}

.bio-config-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}

/* 自定义复选框：16×16、圆角 4、选中实心蓝 + 勾。原生勾选框在深色主题里
 * 大小/边框都不统一，这是设置页最显眼的"旧控件感"来源之一。 */
.bio-settings input[type="checkbox"] {
  box-sizing: border-box;
  flex: 0 0 auto;
  width: 16px;
  height: 16px;
  margin: 0;
  display: inline-grid;
  place-content: center;
  appearance: none;
  -webkit-appearance: none;
  border: 1px solid var(--bio-muted);
  border-radius: 4px;
  background: var(--bio-field);
  cursor: pointer;
}

.bio-settings input[type="checkbox"]:checked {
  border-color: var(--bio-accent);
  background: var(--bio-accent);
}

.bio-settings input[type="checkbox"]:checked::after {
  content: "";
  width: 9px;
  height: 5px;
  border-bottom: 2px solid var(--bio-on-accent);
  border-left: 2px solid var(--bio-on-accent);
  transform: translateY(-1px) rotate(-45deg);
}

.bio-settings input[type="checkbox"]:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--bio-focus-ring);
}

/* 布尔字段：复选框与标签同一行 */
.bio-config-field:has(> input[type="checkbox"]) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.bio-config-field:has(> input[type="checkbox"]) > .bio-config-label {
  margin-bottom: 0;
}

.bio-config-field:has(> input[type="checkbox"]) .bio-config-hint {
  flex-basis: 100%;
  margin-top: 0;
}

.bio-config-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--bio-line);
}

.bio-config-status {
  color: var(--bio-muted);
  font-size: 11.5px;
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
  background: var(--bio-field);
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

/*
 * 原生控件统一成主题色。
 *
 * 为什么写在 .bio-root 的**全局**选择器上而不是逐个面板：对话框、设置抽屉、
 * 表格过滤器各自造 select，逐个补类名必然漏（实测漏的是工况对话框的
 * case-type：浅灰底黑字，跟深色对话框完全冲突）。类级规则（.bio-field select
 * 等）优先级更高，仍然可以覆盖这里的默认值。
 */
.bio-root select,
.bio-root textarea {
  padding: 4px 6px;
  border: 1px solid var(--bio-line);
  border-radius: 4px;
  background: var(--bio-field);
  color: var(--bio-text);
  font: inherit;
  box-sizing: border-box;
}

.bio-root select:hover:not(:disabled),
.bio-root textarea:hover:not(:disabled) {
  border-color: var(--bio-muted);
}

.bio-root select:focus,
.bio-root textarea:focus {
  outline: none;
  border-color: var(--bio-accent);
}

.bio-root select:disabled,
.bio-root textarea:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

/* 选项列表（弹层）由 color-scheme 决定深浅；这里只保证选中项有对比度。 */
.bio-root option {
  background: var(--bio-panel);
  color: var(--bio-text);
}

.bio-root input[type="checkbox"],
.bio-root input[type="radio"] {
  accent-color: var(--bio-accent);
}

.bio-root input[type="range"] {
  accent-color: var(--bio-accent);
}

/* 设置页按钮：默认是描边次按钮；主操作加 is-primary（实心蓝），
 * 危险操作加 is-danger（红描边）。高度统一 32px。 */
.bio-button {
  height: 32px;
  padding: 0 14px;
  border: 1px solid var(--bio-line);
  border-radius: 6px;
  background: transparent;
  color: var(--bio-text);
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
  transition: border-color 0.12s, background 0.12s;
}

.bio-button:hover:not(:disabled) {
  background: var(--bio-row);
  border-color: var(--bio-muted);
}

.bio-button.is-primary {
  border-color: var(--bio-accent-dim);
  background: var(--bio-accent);
  color: var(--bio-on-accent);
  font-weight: 600;
}

.bio-button.is-primary:hover:not(:disabled) {
  background: var(--bio-accent);
  border-color: var(--bio-accent);
  filter: brightness(1.08);
}

.bio-button.is-danger {
  border-color: var(--bio-error);
  color: var(--bio-error);
}

.bio-button.is-danger:hover:not(:disabled) {
  background: var(--bio-row);
  border-color: var(--bio-error);
}

.bio-button:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--bio-focus-ring);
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

/* ── 滚动条：跟随主题（深色细条，不再露出浏览器默认的亮灰白条） ──────
 *
 * 只有功能区内容区显式设过 scrollbar-width: thin，左栏模型树、右栏面板、
 * 底栏表格、对话框、AI 抽屉都还是浏览器默认皮肤——在深色面板上是一条亮灰
 * 白带，和 --bio-panel 的对比非常刺眼。
 *
 * 两套属性都要写：
 *
 *  - **标准属性**（Firefox / 新版 Chromium）：scrollbar-color 是**继承属性**，
 *    写在 .bio-root 上一次就覆盖全部后代；scrollbar-width 不是继承属性
 *    （实测子容器仍是 auto），所以必须显式写 .bio-root * ——否则只有 root
 *    自己变细，左栏/底栏/对话框还是默认宽度；
 *  - **WebKit 伪元素**（Chromium/Safari 旧路径）：不继承，必须用全局选择器
 *    兜底；.bio-scroll-x 是功能区内容区的能力标记，再显式覆盖一次，保证
 *    横向滚动条同样是 8px 细条。
 *
 * 颜色只用现有变量：轨道透明（露出 --bio-panel）、滑块 --bio-line、
 * hover 提亮到 --bio-muted；圆角 3px 与面板/按钮的 3–4px 半径一致。
 * 不引入新色值，深色主题不必单独再写一套。
 */

.bio-root,
.bio-root * {
  scrollbar-width: thin;
  scrollbar-color: var(--bio-line) transparent;
}

::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}

::-webkit-scrollbar-track {
  background: transparent;
}

::-webkit-scrollbar-thumb {
  background: var(--bio-line);
  border-radius: 3px;
}

::-webkit-scrollbar-thumb:hover {
  background: var(--bio-muted);
}

.bio-scroll-x {
  scrollbar-width: thin;
  scrollbar-color: var(--bio-line) transparent;
}

.bio-scroll-x::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}

.bio-scroll-x::-webkit-scrollbar-track {
  background: transparent;
}

.bio-scroll-x::-webkit-scrollbar-thumb {
  background: var(--bio-line);
  border-radius: 3px;
}

.bio-scroll-x::-webkit-scrollbar-thumb:hover {
  background: var(--bio-muted);
}
`
