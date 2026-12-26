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
 * **色值不在本文件**：`--bio-*` 变量由 `tokens.ts` 的 `themeCss()` 生成后
 * 拼在字符串开头；下面的规则只写 `var(--bio-*)`，不再手写 hex/rgba。
 * 新增颜色请改 `tokens.ts`，不要在这里加。
 */
import { TOAST_STYLES } from './toast.ts'
import { themeCss } from './tokens.ts'

export const SHELL_STYLES = `${themeCss()}

.bio-root {
  height: 100%;
  color: var(--bio-text);
  background: var(--bio-bg);
  /*
   * 原生控件（select 的选项弹层、复选框、日期选择器）按 color-scheme
   * 决定配色，**CSS 改不到弹层内部**：不声明时 Chromium 用浅色主题渲染选项，
   * 于是深色面板上弹出一块白底黑字的列表（实测 case-type 的 select 背景是
   * rgb(239,239,239)）。
   *
   * color-scheme 由 themeCss() 在 :root 与 .bio-root[data-theme] 上按当前
   * 主题声明；这里不再写死 dark，否则浅色主题下原生弹层仍是深色。没有主题
   * 服务的老宿主仍由 themeCss() 的 .bio-root { color-scheme: dark } 兜底，
   * 行为与 P0 一致。
   */
  font: 12.5px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
    "Microsoft YaHei", sans-serif;
  -webkit-font-smoothing: antialiased;
  /*
   * P285 紧凑界面档：AI 助手、命令底栏、三维 CAD 对话框统一用这一档字号
   * （11.5px，以 AI 面板「● 写操作自动应用……」标签为基准）和输入框高度
   * （28px）。11.5px 不在 --bio-font-xs…xxl 六档里，所以这里定义**集中
   * 变量**而不是新增字号 token：数值只出现一次，组件样式一律
   * var(--bio-font-ui) / var(--bio-control-ui)，不得再写裸值。
   */
  --bio-font-ui: 11.5px;
  --bio-control-ui: 28px;
}

.bio-shell {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  /*
   * UI 信息文字默认不可选中（P302）：桌面工程软件里拖拽/双击按钮时不该
   * 顺带选中旁边的标题，误选还会让画布拖拽看起来"卡了一下"。
   *
   * 例外只有两处，且必须显式开口：AI 对话正文（用户要复制回答）与命令
   * 行上下文历史（用户要复制命令回执）；输入控件本身也保留文本选择，
   * 否则输入框里的选区操作会被禁掉。
   */
  user-select: none;
}

.bio-shell .bio-ai-chat,
.bio-shell .bio-cmd-dock-history,
.bio-shell input,
.bio-shell textarea,
.bio-shell [contenteditable="true"] {
  user-select: text;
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
  flex: 0 0 calc(var(--bio-left-width, 280px) + 3px);
  width: calc(var(--bio-left-width, 280px) + 3px);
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
 * 高度归功能区自己（「.bio-shell-ribbon」展开 132px / 折叠 28px）：槽位只做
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
  /* P302：与右栏「.bio-slot-head」同为 30px 高的标题行；工作区下拉撑满这一行。
   * 没有工作区时外壳直接 hidden 整个顶行（见 shell.ts），不再留 16px 空带。 */
  height: 30px;
  padding: 0 10px;
  box-sizing: border-box;
  border-bottom: 1px solid var(--bio-line);
  background: var(--bio-panel);
}

/* 作者样式的 display:flex 会覆盖 UA 的 [hidden]{display:none}；没有工作区时
 * 顶行必须真的消失（P302：左栏顶部不留空带）。 */
.bio-rail-top[hidden] {
  display: none;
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
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: inherit;
  font-size: 12px;
}

.bio-workspace-select:focus {
  outline: none;
  border-color: var(--bio-accent);
}

/* 左栏活动栏：同一时刻只显示一个左栏面板，图标+标题切换。
 * 标签自身的度量/激活态由 .bio-tab 统一给；这里只保留条本身的布局。 */
.bio-left-activity {
  flex: none;
  padding: 0 var(--bio-space-2) var(--bio-space-1);
  overflow-x: auto;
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

/*
 * ── 统一标签页（P316） ─────────────────────────────────────────
 *
 * 全应用**只有这一份**标签按钮度量：功能区、左栏活动栏、右栏槽位、底栏、
 * 三维项目浏览器、二维布局页签、结构属性页签、结果表页签、钢结构页签都
 * 用 .bio-tab；标签条本身用 .bio-tab-bar，只描述底色/边框/滚动。
 *
 * 因此任何模块都不再写标签的 height/font/padding/border-radius/激活色——
 * 要改标签视觉，只改这里。值全部取既有 token，不新增第二套变量；深浅色
 * 由 token 自动一致。
 */
.bio-tab-bar {
  display: flex;
  align-items: flex-end;
  gap: 2px;
  min-width: 0;
}

.bio-tab,
button.bio-tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--bio-space-1);
  height: 28px;
  padding: 0 var(--bio-space-3);
  border: 0;
  border-bottom: 2px solid transparent;
  border-radius: 0;
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: var(--bio-font-md);
  line-height: 1;
  letter-spacing: normal;
  cursor: pointer;
  white-space: nowrap;
  transition:
    color var(--bio-dur-fast) ease,
    border-color var(--bio-dur-fast) ease;
}

button.bio-tab:hover:not(:disabled) {
  background: transparent;
  border-color: transparent;
  color: var(--bio-text);
}

.bio-tab.is-active,
button.bio-tab.is-active,
button.bio-tab.is-active:hover:not(:disabled) {
  background: transparent;
  color: var(--bio-accent-text-strong);
  border-bottom-color: var(--bio-accent);
}

button.bio-tab:focus-visible {
  outline: 1px solid var(--bio-accent);
  outline-offset: -2px;
}

button.bio-tab:disabled {
  opacity: 0.45;
  cursor: not-allowed;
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
  border-radius: var(--bio-radius-sm);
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
 * 对齐设计稿 01-main.html 的右栏：没有全局标签栏，每段一个 28px 标题行。
 *
 * **高度语义（P7.12）**：
 *
 *  - 非最后一段的高度由**显式状态**决定（--bio-stack-section-h，默认
 *    260/220，用户可拖分隔条），不再由内容撑开/缩回。切构件、刷新数据、
 *    内容变长变短时段高不变——这是"右栏不跳动"的根；
 *  - 段 body 自己滚（overflow:auto），内容超出只在段内滚；
 *  - 最后一段（结果）flex:1 吃掉剩余高度，并保底 120px；
 *  - 固定段总和超过可用高度时，整个 stack body 纵向滚：固定段不被压扁、
 *    最后一段也不被压成 0（两条 min-height 是这条策略的落点）。
 */
.bio-slot.is-stack > .bio-slot-head {
  display: none;
}

.bio-slot.is-stack > .bio-slot-body {
  display: flex;
  flex-direction: column;
  overflow-x: hidden;
  overflow-y: auto;
}

.bio-stack-section {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  box-sizing: border-box;
  min-height: 0;
  border-bottom: 1px solid var(--bio-line);
}

/* 显式高度段：高度只读 CSS 变量（外壳按布局状态写入），内容不参与计算。
 * min-height 与布局层的夹取下限一致（80px）。 */
.bio-stack-section.is-sized {
  height: var(--bio-stack-section-h, 220px);
  min-height: 80px;
}

/* 最后一段：吃掉剩余高度（设计稿里是"结果"段）。
 * 保底 120px：窗口再矮也不把结果段压成 0；不够时由外层 body 滚动。 */
.bio-stack-section.is-grow {
  flex: 1 1 auto;
  min-height: 120px;
}

/* 折叠：只剩 28px 标题行。放在 .is-sized / .is-grow 之后，
 * 同优先级下后者生效；外壳只写变量、不写内联 height，所以这里压得住。 */
.bio-stack-section.is-collapsed {
  flex: 0 0 auto;
  height: auto;
  min-height: 0;
}

.bio-stack-section:last-child {
  border-bottom: none;
}

/* 相邻段之间的 5px 横向分隔条：拖动调整**上方**分段的高度。
 * 命中区就是 5px 本身（不做 ::before 放大——那会盖住两侧的段边界）。 */
.bio-stack-splitter {
  flex: 0 0 5px;
  height: 5px;
  cursor: row-resize;
  background: transparent;
}

.bio-stack-splitter:hover,
.bio-stack-splitter:focus-visible {
  background: var(--bio-accent-dim);
  outline: none;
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
  border-radius: var(--bio-radius-sm);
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

/* 段 body 吃掉标题行剩下的高度并独立滚动：内容多少只影响这里的 scrollHeight，
 * 不再反向撑高段本身（固定高度段的“不跳动”就靠这条）。 */
.bio-stack-section-body {
  flex: 1 1 auto;
  min-height: 0;
  max-height: none;
  overflow: auto;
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

/*
 * 两个状态项容器同布局：leading 在状态文本之前（最左），items 在之后。
 *
 * leading 为空时整块不参与 flex，避免给状态文本多加一段 12px 的父级 gap；
 * 其它 profile（没有模型锁）不该因为多了一个空容器而让状态文字右移。
 */
.bio-status-leading,
.bio-status-items {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.bio-status-leading:empty {
  display: none;
}

/*
 * 常驻状态项（P7.14：求解状态 / 模型锁）。
 *
 * 外观比槽位开关更"轻"：没有默认边框，只在 hover 时描边——它首先是**状态**，
 * 其次才是按钮。颜色语义与功能区命令同一套 token（ok / warn / error /
 * accent / muted），所以同一件事在功能区与状态栏不会显示成两种颜色。
 */
.bio-status-item {
  display: inline-flex;
  align-items: center;
  max-width: 320px;
  height: 19px;
  padding: 0 7px;
  border: 1px solid transparent;
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}

.bio-status-item:hover:not(:disabled) {
  color: var(--bio-text);
  border-color: var(--bio-line-hover);
}

.bio-status-item:disabled {
  opacity: 0.5;
  cursor: default;
}

.bio-status-item.is-ok {
  color: var(--bio-ok);
}

.bio-status-item.is-warn {
  color: var(--bio-warn);
}

.bio-status-item.is-info {
  color: var(--bio-accent);
}

.bio-status-item.is-muted {
  color: var(--bio-muted);
}

/*
 * error 态必须**显著**：模型锁定时用户要一眼看到"现在不能改模型"，只在
 * 文字上换个颜色太容易被忽略（状态栏本来就只有 11px 灰字）。文字、边框、
 * 浅红底三者同时上，并且 hover 不变回普通文字色。
 */
.bio-status-item.is-error {
  color: var(--bio-error);
  border-color: var(--bio-error);
  background: color-mix(in srgb, var(--bio-error) 16%, transparent);
  font-weight: 600;
}

.bio-status-item.is-error:hover:not(:disabled) {
  color: var(--bio-error);
  border-color: var(--bio-error);
  background: color-mix(in srgb, var(--bio-error) 24%, transparent);
}

.bio-status-toggles {
  display: flex;
  align-items: center;
  gap: 3px;
  margin-left: auto;
}

.bio-status-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 20px;
  padding: 0;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  cursor: pointer;
}

.bio-status-toggle-icon {
  display: block;
  width: 12px;
  height: 12px;
  box-sizing: border-box;
  border: 1px solid currentColor;
  border-radius: var(--bio-radius-sm);
}

.bio-status-toggle-icon.is-left {
  background: linear-gradient(to right, currentColor 0 50%, transparent 50% 100%);
}

.bio-status-toggle-icon.is-bottom {
  background: linear-gradient(to top, currentColor 0 50%, transparent 50% 100%);
}

.bio-status-toggle-icon.is-right {
  background: linear-gradient(to left, currentColor 0 50%, transparent 50% 100%);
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

/* ── 法律声明对话框（P224；P264 移除常驻条）────────────────
 *
 * 入口只有状态栏的 「法律声明」（由应用宿主注册）。P264 移除了状态栏上方
 * 那条常驻条——它与状态栏入口重复、还固定占 24px 高度；这里只保留对话框
 * 正文与版本行的样式。
 *
 * 颜色只取 token：这里属于外壳样式，新增色值应先改 「tokens.ts」。
 */
/* 对话框正文：分节标题 + 段落 + 版本行；滚动由 「.bio-dialog-body」 负责。 */
.bio-dialog-body.bio-legal-dialog {
  flex-direction: column;
  gap: var(--bio-space-3);
  padding: var(--bio-space-4);
  font-size: var(--bio-font-sm);
  line-height: 1.7;
}

.bio-legal-section {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
}

.bio-legal-heading {
  margin: 0;
  color: var(--bio-text);
  font-size: var(--bio-font-sm);
  font-weight: 600;
}

.bio-legal-text {
  margin: 0;
  color: var(--bio-text-dim);
}

.bio-legal-meta {
  margin: var(--bio-space-2) 0 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  font-variant-numeric: tabular-nums;
}

.bio-legal-close {
  flex: none;
}

/* ── 提示（P318：宿主与队列的样式统一在 toast.ts） ──────── */
${TOAST_STYLES}

/* ── 画布顶部居中短回声（结构视口 .bio-vtoast） ─────────── */
/*
 * 定位/尺寸/字体由视口按画布尺寸内联给（见 viewport.js）；这里只给
 * 语义色。P160 用户要求：普通消息绿、警告黄、错误红，暗色画布上要醒目。
 * 颜色只取 token，不在插件里硬编码。
 */
.bio-vtoast {
  background: var(--bio-toast-bg);
  border: 1px solid var(--bio-line);
  color: var(--bio-text);
  /* 与 .bio-toast 同一口径：画布顶部回声只占一行，长清单不撑高。 */
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bio-vtoast[data-tone='info'] {
  border-color: var(--bio-ok);
  color: var(--bio-ok);
}

.bio-vtoast[data-tone='warn'] {
  border-color: var(--bio-warn);
  color: var(--bio-warn);
}

.bio-vtoast[data-tone='error'] {
  border-color: var(--bio-error);
  color: var(--bio-error-text);
}

/* ── 画布左下问题清单（结构视口 .bio-viewport-notices） ───── */
/*
 * Phase 5：DOM 由结构视口的 OverlayProvider 创建/增量更新；这里只给
 * 几何与语义色，颜色全部走 token，插件不再内联 rgba/#hex。
 */
.bio-viewport-notices {
  position: absolute;
  left: 12px;
  bottom: 46px;
  max-width: min(560px, calc(100% - 150px));
  display: flex;
  flex-direction: column;
  gap: 4px;
  pointer-events: none;
  font: 11px/1.55 ui-sans-serif, system-ui, sans-serif;
}

.bio-viewport-notice-item {
  padding: 4px 8px;
  border-radius: var(--bio-radius-sm);
  background: var(--bio-viewport-notice-bg);
  border: 1px solid var(--bio-viewport-notice-border);
  color: var(--bio-viewport-notice-text);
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

.bio-table thead th {
  position: sticky;
  top: 0;
  /* P334：与 bio-ui Table 同一口径——表头压住滚动行，底色必须不透明。
   * 对话框正文里的同层定位元素不能把表头盖住。 */
  z-index: 4;
  background: var(--bio-row);
  background-color: var(--bio-row);
  box-shadow: inset 0 -1px 0 var(--bio-table-line);
}

.bio-table th {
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

/* 设置面板整体 border-box：宽/高与 208/44/44 的验收值都是**含边框**的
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
  border-radius: var(--bio-radius-lg);
  overflow: hidden;
  box-shadow: 0 24px 64px var(--bio-shadow-strong);
}

.bio-settings-header {
  flex: 0 0 auto;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 12px 0 16px;
  border-bottom: 1px solid var(--bio-line);
  background: var(--bio-surface);
}

.bio-settings-heading {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.bio-settings-header h2 {
  margin: 0;
  font-size: var(--bio-font-md);
  font-weight: 600;
  line-height: 1.25;
  letter-spacing: 0.01em;
}

.bio-settings-close {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: 1px solid transparent;
  border-radius: var(--bio-radius-md);
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: var(--bio-font-sm);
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
  flex: 0 0 208px;
  width: 208px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 8px 12px;
  border-right: 1px solid var(--bio-line);
  background: var(--bio-surface);
  overflow-y: auto;
}

.bio-settings-nav-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 10px;
}

.bio-settings-nav-group:first-child {
  margin-top: 2px;
}

.bio-settings-nav-title {
  margin-bottom: 2px;
  padding: 0 8px;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.bio-settings-nav-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 28px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: var(--bio-radius-md);
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: var(--bio-font-sm);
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
  top: 5px;
  bottom: 5px;
  left: 0;
  width: 3px;
  border-radius: 0 2px 2px 0;
  background: var(--bio-accent);
}

.bio-settings-nav-icon {
  flex: 0 0 14px;
  width: 14px;
  color: inherit;
  font-size: var(--bio-font-sm);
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
  padding: var(--bio-space-4) var(--bio-space-4);
  overflow-y: auto;
}

.bio-settings-section {
  max-width: 720px;
  margin: 0 auto;
}

.bio-settings-section-head {
  margin-bottom: var(--bio-space-3);
}

.bio-settings-section h3 {
  margin: 0;
  color: var(--bio-text);
  font-size: var(--bio-font-sm);
  font-weight: 600;
  line-height: 1.3;
}

.bio-settings-section-desc {
  margin: var(--bio-space-1) 0 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
}

.bio-settings-content {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-3);
}

.bio-settings-footer {
  flex: 0 0 auto;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 16px;
  border-top: 1px solid var(--bio-line);
  background: var(--bio-surface);
}

.bio-settings-footer-note {
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}

.bio-settings-done {
  height: var(--bio-control-sm);
  padding: 0 var(--bio-space-3);
  border: 1px solid var(--bio-accent-dim);
  border-radius: var(--bio-radius-md);
  background: var(--bio-accent);
  color: var(--bio-on-accent);
  font: inherit;
  font-size: var(--bio-font-sm);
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

@media (max-width: 1100px) {
  .bio-settings-panel {
    width: min(1000px, 94vw);
  }

  .bio-settings-nav {
    flex-basis: 188px;
    width: 188px;
  }

  .bio-settings-body {
    padding: var(--bio-space-4);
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
    font-size: var(--bio-font-sm);
  }

  .bio-settings-body {
    padding: var(--bio-space-3);
  }

  .bio-settings-footer {
    padding: 0 var(--bio-space-3);
  }
}

/* ── 设置页内部原语与表格紧凑口径（对齐统一对话框密度） ──── */

.bio-settings .bio-ui-card--pad-md {
  padding: var(--bio-space-3) var(--bio-space-4);
}

.bio-settings .bio-ui-card-title {
  font-size: var(--bio-font-sm);
}

.bio-settings .bio-ui-card-desc {
  font-size: var(--bio-font-xs);
}

.bio-settings .bio-ui-input-control,
.bio-settings .bio-ui-select {
  height: var(--bio-control-ui);
  font-size: var(--bio-font-sm);
}

/* 取色器与同行的十六进制输入在设置页里同高（原语默认用 control-lg）。 */
.bio-settings .bio-ui-color-input-picker {
  width: var(--bio-control-ui);
  height: var(--bio-control-ui);
}

.bio-settings .bio-ui-form-row {
  min-height: 32px;
  gap: var(--bio-space-4);
  padding: 2px 0;
}

.bio-settings .bio-ui-form-row-label {
  font-size: var(--bio-font-sm);
}

.bio-settings .bio-ui-form-row-hint {
  font-size: var(--bio-font-xs);
}

.bio-settings .bio-ui-checkbox,
.bio-settings .bio-ui-switch {
  font-size: var(--bio-font-sm);
}

.bio-settings .bio-ui-btn {
  font-size: var(--bio-font-sm);
}

.bio-settings .bio-ui-btn[hidden] {
  display: none;
}

.bio-settings .bio-muted {
  font-size: var(--bio-font-xs);
}

.bio-settings p.bio-muted {
  margin: 0;
}

.bio-settings .bio-table {
  font-size: var(--bio-font-sm);
}

.bio-settings .bio-table th,
.bio-settings .bio-table td {
  padding: 6px 10px;
  height: auto;
  min-height: 26px;
  white-space: normal;
  line-height: 1.45;
}

.bio-settings .bio-table tbody th {
  width: 140px;
  font-weight: 500;
  color: var(--bio-muted);
  font-size: var(--bio-font-sm);
}

/* ── 配置表单（由 schema 派生，插件不写界面代码） ───────── */

/* 两列栅格是**排版**，不属于任何单个原语：短字段（服务商 / 模型）并排，
 * 长字段（地址 / 路径 / 密钥）整行。dense 回填让 baseUrl 这种整行字段不把
 * 后面的短字段挤到下一行：DOM 顺序不变（屏幕阅读器仍按服务商 → 地址 →
 * 模型 → Key 读），只是视觉上模型补到第一行右侧。label/hint/输入框/密码
 * 切换的样式全部由 bio-ui 原语负责。 */
.bio-config-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  grid-auto-flow: row dense;
  gap: var(--bio-space-3) var(--bio-space-4);
}

.bio-config-field {
  display: block;
  min-width: 0;
  margin-bottom: var(--bio-space-3);
}

.bio-config-fields .bio-config-field {
  margin-bottom: 0;
}

.bio-config-fields > .bio-config-field.is-full {
  grid-column: 1 / -1;
}

.bio-config-status {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}

.bio-config-status[hidden] {
  display: none;
}

.bio-config-status.is-error {
  color: var(--bio-error);
}

.bio-config-status.is-ok {
  color: var(--bio-accent);
}

/* 设置页底部的状态 chip 行（AI 服务端状态 + 测试结论）。 */
.bio-settings-statusline {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: var(--bio-space-2);
  min-width: 0;
}

/* 测试失败原因可能很长（HTTP 状态 + 服务端原文）：允许换行，不能用
 * chip 默认的 nowrap 截断——用户需要读到完整原因。 */
.bio-settings-statusline .bio-ui-chip.is-wrap {
  white-space: normal;
}

.bio-settings-statusline .bio-ui-chip.is-wrap .bio-ui-chip-text {
  white-space: normal;
  word-break: break-word;
}

/* 「操作」行左端的即时生效说明。 */
.bio-settings-actions-note {
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}

/* ── 工作区根目录（P1b 后只剩结构布局，控件/卡片/chip 用原语） ── */

.bio-roots {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-3);
  min-width: 0;
}

.bio-roots-note {
  margin: 0;
  color: var(--bio-muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: var(--bio-font-xs);
  word-break: break-all;
}

.bio-roots-warning {
  margin: 0;
  padding: var(--bio-space-1) var(--bio-space-3);
  border-left: 2px solid var(--bio-warn);
  color: var(--bio-warn);
  font-size: var(--bio-font-xs);
  white-space: pre-wrap;
}

.bio-roots-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
}

.bio-roots-row-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bio-space-2);
  min-width: 0;
}

.bio-roots-name {
  color: var(--bio-text);
  font-size: var(--bio-font-sm);
  font-weight: 600;
}

.bio-roots-status-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bio-space-1);
}

.bio-roots-path {
  overflow: hidden;
  margin-top: var(--bio-space-1);
  color: var(--bio-muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: var(--bio-font-xs);
  white-space: nowrap;
  text-overflow: ellipsis;
}

.bio-roots-error-detail {
  margin-top: var(--bio-space-1);
  color: var(--bio-error-text);
  font-size: var(--bio-font-xs);
  white-space: pre-wrap;
  word-break: break-word;
}

.bio-roots-inline {
  margin-top: var(--bio-space-2);
}

.bio-roots-inline.bio-ui-toolbar {
  padding: 0;
}

.bio-roots-inline .bio-ui-input {
  flex: 1 1 180px;
  min-width: 0;
}

.bio-roots-confirm {
  margin-top: var(--bio-space-2);
  padding: var(--bio-space-2) var(--bio-space-3);
  border: 1px solid var(--bio-error);
  border-radius: var(--bio-radius-md);
  color: var(--bio-error-text);
  font-size: var(--bio-font-xs);
  white-space: pre-wrap;
}

.bio-roots-add-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  grid-auto-flow: row dense;
  gap: var(--bio-space-3) var(--bio-space-4);
}

.bio-roots-field {
  min-width: 0;
}

.bio-roots-field.is-full {
  grid-column: 1 / -1;
}

.bio-roots-status {
  margin: 0;
  min-height: 16px;
  font-size: var(--bio-font-xs);
  white-space: pre-wrap;
  word-break: break-word;
}

.bio-roots-status.is-ok {
  color: var(--bio-ok);
}

.bio-roots-status.is-error {
  color: var(--bio-error);
}

@media (max-width: 720px) {
  .bio-roots-add-fields {
    grid-template-columns: 1fr;
  }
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
  border-radius: var(--bio-radius-sm);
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
  border-radius: var(--bio-radius-sm);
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
  border-radius: var(--bio-radius-md);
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
  gap: 4px 12px;
  align-items: baseline;
  font-size: var(--bio-font-sm);
  line-height: 1.5;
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
  border-radius: var(--bio-radius-sm);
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
  border-radius: var(--bio-radius-sm);
}

.bio-scroll-x::-webkit-scrollbar-thumb:hover {
  background: var(--bio-muted);
}
`
