# 设计系统 P328：CAD3D 命令坞迁移到 CommandDock 壳（富候选）

> 分支 `feat-p328`，基线 `main@9b9f335f`（P326 之后）。范围两块：
> **A** `bio-ui CommandDock` 的富候选/宿主布局契约；**B** CAD3D 命令坞
> （`geo-commandline-dock.js`）把历史/提示/chips/输入/补全迁到壳，执行器侧栏
> 保留。**不改命令/状态语义**；颜色、字号、间距全部走 `--bio-*` token。

> **P344 后续（命令运行时 Phase 3）**：本文描述的「3D 命令坞保留执行器侧栏
> 与命令语义」继续成立，但**注册/渲染权已移交** `bio-plugin-command`：3D 改为
> 注册 `CommandProvider`（`client/command-provider.js`），薄插件按
> `layout: 'split'` 搭建 `.bio-cmd-dock` 骨架 + 右侧 `command-proposals` +
> `command-vsplit` + `command-input-hint` + 徽标；3D 不再注册
> `bio-plugin-cad3d.commandline`。本文的定位器/键盘/文案契约由
> `p344-acceptance.mjs`（arch-scheme，76/76）继续钉住。

## 0. 结论

1. **A 完成**：`CommandDock` 的候选从"字符串数组"扩展成字符串或富候选
   `{value,label,title?,aliases?,id?,kind?,detail?,icon?}`；新增
   `filterCommandCandidates`、`completionOnInput`、`promptTarget`/`chipsHost`
   宿主布局、`optionDataRole`/`chipDataRole` 业务定位器、`onPick`/`onBackspace`/
   `onClearHistory` 回调、`submit`/`completionState` 控制面；键盘补 Home/End，
   处理过的按键 `preventDefault + stopPropagation`。默认值全部保持 2D 行为。
2. **B 完成**：CAD3D 命令坞的**历史/提示/chips/输入/补全**由壳渲染；3D 只保留
   **执行器/提示侧栏**（`command-proposals` + 竖分隔条 `command-vsplit`）与
   **命令语义**（执行/取消/写事务闸门/运行中徽标/重复命令/交互会话拦截）。
   无 `api.ui.CommandDock` 的旧宿主仍走自建实现（与 2D 的 P319 同构）。
3. **既有契约保留**（P235/P289/P297/P298/P301）：
   - 定位器：`data-role="command-dock|command-history|command-message|command-chip|
     command-badge|command-input-hint|command-proposals|command-vsplit"`、
     `[data-role="cad3d-commandline"]`、候选行 `data-role="cad3d-commandline-choice"`
     + `data-command-id` / `data-alias`；
   - 类名：`.bio-cmd-dock*`、`.bio-cad3d-commandline-*`、`.bio-cmd-dock-input` 28px；
   - 键盘：Tab 回填、鼠标点击候选执行、边打边列时 Enter 提交当前文本、
     Esc 先收列表再取消命令、空输入 Backspace 交给会话、Ctrl+L 清屏；
   - P302：输入框上方不再有提示/选项行，提示文本在 `command-input-hint`，
     可点击选项在右侧栏；
   - 选择阶段（P242）、曲面/网格/曲线提示会话（P289/P297/P298）的
     `beforeSubmit`/`beforeEscape`/`onBackspace`/`onInput` 全部原样接入壳。
4. **真机验收**：`docs/ui-mockups/real/p328-acceptance.mjs` **84 / 84 PASS**
   （arch-scheme，0 pageerror / 0 非预期 console error / 0 原生 dialog），
   日志 `p328-verify-log.txt`。
5. **回归（本分支真机复跑）**：p235 73/73、p289 105/105、p298 84/84、
   p301 65/65、p319 60/60、p324 83/83、p302 64/64、p285 46/46、p311 51/51；
   p297 69/70（**main 既有**：P312 已按用户要求把「导入网格」从功能区移除，
   脚本仍在等该入口；同一断言在 main 上同样失败）。
6. **测试**：bio-ui **428 / 428**（新增 7 条富候选/宿主/键盘用例）、
   cad3d client **1154 / 1154**（新增 2 条挂载用例：旧宿主自建实现 + 壳实现）、
   bio-plugin-cad client 33 / 33（+4 跳过）、demo-web 1587 / 1587（+14 跳过）。
7. **构建/检查**：`pnpm run build`、`pnpm run typecheck`、`pnpm run check:styles`
   全部退出码 0（`check:styles` 新增违规 0，基线未放宽）。

## 1. A：bio-ui CommandDock 富候选契约

| 部分 | 扩展 | 默认行为 |
|---|---|---|
| 候选 | `completion` 可返回 `string` 或 `{value,label,title?,aliases?,id?,kind?,detail?,icon?}` | 字符串仍渲染成纯文本一行 |
| 渲染 | 富行 = 图标 slot + 主标签 + 别名段 + 命令 id + 标题 + 说明；写 `data-value`、`data-command-id`、`data-alias`、`data-kind` | 字符串候选不写富行结构 |
| 过滤 | `filterCommandCandidates(list, query)` 按 `value/label/aliases` 大小写不敏感子串匹配 | `title` 不参与（排序器的标题匹配行不被壳二次过滤掉） |
| 自动补全 | `completionOnInput`：键入即列（旧 3D 行为），列表是**提示态** | 默认关闭（2D 只在 Tab 时列） |
| 布局 | `promptTarget` / `chipsHost`：提示文本与 chips 渲染到调用方容器；此时壳内提示行**不插入 DOM** | 默认仍在壳内提示行 |
| 定位器 | `optionDataRole`（候选行 `data-role`）、`chipDataRole`（chip `data-role`） | 默认不写 |
| 选择 | `onPick(candidate)`：点击/Enter 选中后回调（3D 用它"点候选即执行"）；Tab 只回填不回调 | 默认无 |
| 键盘 | ↑/↓/Home/End 移动活动项并同步 `aria-activedescendant`；Tab 选；Esc 收列表；`Backspace` 空输入回调；Ctrl/⌘+L 回调 | 2D A3 语义不变 |
| 控制面 | `submit(text?)`、`completionState()`、`inputRow`/`completionElement` 句柄 | 旧字段不变 |

**选择态 vs 提示态**（避免 3D 的"填完命令按 Enter 反被候选截胡"）：

| 列表打开方式 | 未移动活动项时 Enter | 移动过 ↑/↓/Home/End 后 Enter |
|---|---|---|
| Tab / 显式请求（选择态） | 选中活动候选（2D P324 A3 行为） | 选中活动候选 |
| 键入自动列（提示态） | 提交当前文本（P235 3D 行为） | 选中活动候选 |

**按键不再冒泡**：壳处理过的键 `preventDefault + stopPropagation`。否则 AI 面板
的窗口级 Esc 会把整条底栏收起来（P328 真机抓到；旧 3D 自建实现一直显式
`stopPropagation`）。2D 命令坞同样适用，无回归（p319 60/60、p325 97/97 路径不变）。

## 2. B：CAD3D 迁移边界

### 2.1 壳负责 / 3D 保留

| 壳（bio-ui CommandDock） | 3D（`geo-commandline-dock.js`） |
|---|---|
| 历史 DOM/上限/配色（`role=log`、`aria-live`） | 消息环形缓冲（`messages()` 调试快照）与入口（命令/AI/选择阶段记录） |
| 提示文本写入宿主 + chips 渲染/点击 | 提示文案组合（默认提示、`（选项：…）`摘要）与 `setPrompt`/`clearPrompt` 语义 |
| 输入行/键盘/历史回看/Tab 补全/候选列表与 aria | 命令执行（`run`）、取消（`cancel`）、写事务闸门、运行中徽标、重复命令、交互会话拦截 |
| 候选过滤/选择/`onPick` | 候选数据：命令别名 / 命令 id / 标题（`rankCommandCandidates`） |
| — | 右侧执行器栏（`command-proposals` + 标题 + chips 宿主）、竖分隔条调宽 |

### 2.2 布局

```
.bio-cmd-dock[data-role=command-dock]
  .bio-cmd-dock-main
    .bio-ui-command-dock        ← 壳：历史 / 候选浮层 / 输入行（+ 徽标）
    .bio-cmd-dock-vsplit        ← 竖分隔条（拖宽，写 dock 每标签宽度）
    aside[data-role=command-proposals]   ← 标题「提示 / 选项」+ chips
  .bio-cmd-dock-hint[data-role=command-input-hint]  ← 壳外：输入框下方说明
```

- 提示文本走 `promptTarget`（即 hint div），chips 走 `chipsHost`（侧栏）：
  P302「输入框上方不再有提示/选项行」保持不变；
- 候选浮层挂在**壳内**（`position:relative` 于 `.bio-ui-command-dock`），不再横向
  盖住右侧栏；高度 `calc(100% - 49px)` 夹在坞内，8 条富候选不会顶到标签条上
  被挡住点击（旧实现 `max-height:40vh` 在 230px 高的底栏会溢出）；
- 输入行、输入框、历史区继续带业务类名（`.bio-cmd-dock-input-row`、
  `.bio-cmd-dock-input` 28px、`.bio-cmd-dock-history`），P285 的度量契约不变。

### 2.3 富候选数据映射

`rankCommandCandidates` 的一行 → 壳候选：

| 3D 字段 | 壳字段 | 渲染/定位器 |
|---|---|---|
| `label`（回填别名） | `value` + `label` | 主标签 + `data-value` + `data-alias` |
| `id`（命令 id） | `id` | 命令 id 段 + `data-command-id` |
| `title`（命令标题） | `title` | 标题段 |
| `aliases` | `aliases` | 别名段（去掉与主标签重复的那条） |
| 常量 `'command'` | `kind` | `is-command` 类 + `data-kind` |

选择写回的稳定值仍是**别名**（`row.label`），与旧实现 `executeRow(row.label)`
完全一致；`onPick` 里再走同一条 `submitCore`（写事务闸门/历史/徽标不分叉）。

## 3. 不变量

- **命令语义不变**：执行/取消/撤销重做/写事务闸门/重复上一命令/选择阶段
  零写入/提示会话参数推进，全部沿用原路径（`submitCore` 是唯一提交入口）。
- **定位器/类名保留**：见 §0.3；`p235` 的 `[data-role="command-prompt"]` 计数为 0
  的断言继续成立。
- **token**：新增 CSS 全部 `var(--bio-*)`；`check:styles` 新增 0，基线未放宽。
- **旧宿主退化**：`typeof api.ui.CommandDock === 'function'` 才走壳；缺失时
  自建实现原样可用（P328 用 `geo-commandline-dock-mount.test.js` 的替身 DOM 覆盖；
  P344 起该路径已被 provider + 薄插件取代，测试改为 `command-provider.test.js`）。

## 4. 未迁移 / 限制（如实）

1. **提示文案组合仍在 3D 适配器**：默认提示（"当前输入：…"）与选项摘要
   `（选项：a · b）` 依赖命令上下文（补全当前行、自定义提示），壳只负责写进宿主
   与渲染 chips。把文案也搬进壳会把命令语义塞进平台原语，收益为负。
2. **侧栏标题「提示 / 选项」恢复显示**：旧实现的 `renderChips(sideHost)` 会
   `replaceChildren()` 把标题一起清掉（P302 之后实际一直不显示）。本轮 chips
   渲染到独立容器，标题回来了——与 P302 文案一致，但截图与旧版不同。
3. **候选列表不再盖住侧栏**：旧实现按坞根 `left/right` 铺满，候选多时会把右侧
   提示/选项栏整块遮住；现在限制在壳宽内。属于观感改进，接受为差异。
4. **鼠标命中从 `mousedown` 变成 `click`**：壳的候选是 `<button>` + click。
   旧脚本若用 `dispatchEvent('mousedown')` 点候选（如 `p199`）会失效；本轮要求
   的回归（p235 起）都用真实点击，已通过。p199 未在回归清单内。
5. **`Enter` 的两态语义**：边打边列且未移动活动项时 Enter 提交文本（P235 语义）；
   移动过之后 Enter 选中并执行。与旧实现一致；与 2D `P324 A3` 的"Enter 只选
   不执行"不同——因为 3D 传了 `onPick`（点候选即执行），2D 不传。
6. **旧宿主路径未在真机页面覆盖**：演示宿主总提供 `api.ui.CommandDock`；P328
   用 `client/test/geo-commandline-dock-mount.test.js` 的替身 DOM 验收挂载、
   定位器、Tab/Enter/Esc/chips/setPrompt 与卸载。P344 删除自建 mount 路径后，
   该测试由 `client/test/command-provider.test.js`（provider 语义 + 薄插件
   split 骨架）接替。
7. **历史回看去重**：旧实现用 `createCommandHistory`（连续重复去重）；壳的
   ↑ 回看取 `echo` 历史，连续执行同一命令会出现两条。行为差异仅在"重复同一个
   命令后连按 ↑"的条数，不影响执行。
8. **选择阶段 Enter**：空 Enter 由选择会话接管（零写入、留在会话），已有
   P242/P256 回归；本轮 p328 也覆盖。

## 5. 真机验收与回归

`docs/ui-mockups/real/p328-acceptance.mjs`：**84 / 84 PASS**，日志
`p328-verify-log.txt`。覆盖：

1. 壳结构（壳类名、历史 role/aria、combobox、28px 输入框、无上方提示行、
   侧栏/竖分隔条/徽标、listbox）；
2. 富候选（三段富行、图标 slot、`data-command-id`/`data-alias`/`data-value`、
   包含/别名/标题过滤、无匹配收起）；
3. 键盘（Tab 回填稳定值、↑/↓/Home/End + `aria-activedescendant`、
   提示态 Enter 提交文本、移动后 Enter 执行候选、Esc 先收列表、点击候选执行）；
4. 历史与执行（回显/结果/错误/`?` 帮助/徽标、`session.create → u → r`、空格重复、
   ↑ 回看、Ctrl+L 清屏并同步业务缓冲）；
5. chips/setPrompt/侧栏（默认 chips 点击、`setPrompt`/`clearPrompt`、竖分隔条
   拖宽并写入 dock 持久化）；
6. 选择阶段（`div` 无预选进入选择阶段、提示/chips、空 Enter 接管且零写入、
   Esc 取消零写入、点「取消」chip 退出零写入）；
7. 0 pageerror / 0 非预期 console error / 0 原生 dialog。

回归（本分支真机复跑，日志在各 `p*-verify-log.txt`）：

| 脚本 | 结果 |
|---|---|
| p235 | 73 / 73 PASS |
| p289 | 105 / 105 PASS |
| p297 | 69 / 70（main 既有：P312 移除「导入网格」功能区入口） |
| p298 | 84 / 84 PASS |
| p301 | 65 / 65 PASS |
| p319 | 60 / 60 PASS |
| p324 | 83 / 83 PASS |
| p302 | 64 / 64 PASS |
| p285 | 46 / 46 PASS |
| p311 | 51 / 51 PASS |

## 6. 测试

| 包 | 结果 |
|---|---|
| bio-ui | 428 / 428（`command-dock.test.ts` +7：富候选渲染/稳定值/键盘/边打边列/过滤/宿主布局/Backspace-CtrlL-submit） |
| bio-plugin-cad3d client | 1154 / 1154（P328 时；`geo-commandline-dock-mount.test.js` +2。P344 改为 `command-provider.test.js` 10 条） |
| bio-plugin-cad client | 33 / 33（4 跳过） |
| demo-web | 1587 / 1587（14 跳过） |

## 7. 关键文件

| 文件 | 变更 |
|---|---|
| `packages/bio-ui/src/command-dock.ts` | 富候选、过滤助手、宿主布局、键盘/选择回调、`submit`/`completionState`、按键不冒泡 |
| `packages/bio-ui/src/command-dock.test.ts` | +7 条 P328 用例 |
| `packages/bio-ui/src/test-dom.ts` | 替身补 `children` / `replaceChildren`（命令坞按它裁历史、重置容器） |
| `packages/bio-plugin-cad3d/client/geo-commandline-dock.js` | 拆成"共享命令语义 + 壳实现 + 旧实现"，保留全部业务定位器/键盘 |
| `packages/bio-plugin-cad3d/client/index.js` | 把 `api.ui` 传给命令坞标签（有 `CommandDock` 才走壳） |
| ~~`packages/bio-plugin-cad3d/client/test/geo-commandline-dock-mount.test.js`~~ | P344 删除（自建 mount 路径退场），由 `command-provider.test.js` 接替 |
| `docs/ui-mockups/real/p328-acceptance.mjs` | 真机验收（84 断言） |
