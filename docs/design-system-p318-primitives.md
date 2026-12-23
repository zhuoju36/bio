# 设计系统 P318：统一基础件（对话框壳 / 表单 / 颜色 / 提示）

> 分支 `feat-ui-primitives`，基线 `main@c5e550d2`。范围：`packages/bio-ui`
> 的新增/统一基础件，以及 **struct（结构工作台 + 结构视口）、cad2d、cad3d、
> steel** 四个插件的代表迁移。**不迁移标签页（P316 并行）、CommandDock、
> Tree/Table**；不改变业务命令/状态语义；颜色、字号、间距全部走 `--bio-*`
> token。

## 0. 结论

1. **新增 6 组公共基础件**（全部纯 DOM + 句柄式，Node 单测覆盖）：
   `openDialogShell`（统一窗口壳）、`NumberInput`、`SearchBox`、
   `ColorSwatch` / `ColorPalette` / `createColorPopover`、`Popover`、
   `Tooltip`、`Menu`、`EmptyState`、`createToastHost`（统一 `.bio-toast` 宿主）。
2. **插件代表迁移**：
   - 钢结构：5 个对话框全部改走统一壳；首选项 11 个数值字段 → `NumberInput`；
     20 个表单字段 → `Field`；页脚按钮 → `Button` 原语；
   - CAD2D：`scaffold()`（打开/另存/外部参照/布局/编组共 6 个对话框）→ 统一壳；
     `fieldRow` → `Field`；视口比例 `prompt` → 对话框 + `NumberInput`；
     图层色块 → `ColorSwatch`；
   - CAD3D：本地 `openDialogShell` 改用平台壳（覆盖 ~20 个几何对话框）；
     项目浏览器搜索框 → `SearchBox`；两处图层色块 → `ColorSwatch`；
   - 结构工作台：工况对话框、编组对话框 → 统一壳；
   - 结构视口：顶部短回声改由平台 `.bio-toast` 承接（`api.ui.toast`），
     旧宿主仍退回 `.bio-vtoast`。
3. **提示统一**：`shell.notify` 改为 `createToastHost` 的调用方；位置
   （顶部居中，P312 决策）、队列上限（5）、停留 4200ms / 淡出 240ms、语义色
   （info / success / warn / error）只在 `toast.ts` 定义一次。
4. **测试**：bio-ui **377 / 377**；全仓 TS 单测 4516 通过 / 23 跳过；
   client JS 单测 3236 / 3236；demo-web 1567 通过 / 14 跳过。
5. **真机验收**：`p318-acceptance.mjs` **50 / 50 PASS**（三段 profile，0
   pageerror）；回归 p235 / p289 / p295 / p312 / p313 / p314 全绿；p302
   61/64 的 3 项失败为 main 既有（P313 删「工具」页/并入自动化组，p302 未同步），
   已在未带本分支改动的 main 源码上复现（见 §5）。
6. **样式基线**：`check:styles` 新增违规 **0**（基线未放宽）；新增 CSS 全是
   token 规则，未新增 `!important`、裸色值或内联样式。

## 1. bio-ui 新增基础件

| 模块 | 导出 | 契约 |
|---|---|---|
| `dialog-shell.ts` | `openDialogShell(options)` | 在 `openDialog` 之上补"标题/说明 → 正文 → 页脚动作 → 错误条"；句柄**实现 `DialogHandle`**（`body/footer/setError/setBusy/setOnSubmit/focusInitial/close` 全可用），迁移只需换函数名；单实例、`first-field` 焦点、Esc、尺寸档复用平台 |
| `primitives.ts` | `NumberInput` | 步进（−/＋ 与 ↑/↓，按 `step` 并夹在 min/max）、单位后缀、就地校验（非数字 / 越界 → `aria-invalid` + `role=alert` 错误行）、Enter 提交（按 `precision` 格式化）、Esc 回到上次提交值 |
| `primitives.ts` | `SearchBox` | `input[type=search]` + 清空按钮（仅有内容时出现）+ Enter 搜索 + Esc 清空；`onInput/onSearch/onClear` |
| `color-swatch.ts` | `ColorSwatch` | 业务色经 CSS 变量 `--bio-swatch-color` 传入，语义色（accent/ok/warn/error/muted/text/text-dim）走 token；未设色显示 `is-none` 斜线；可交互时是 `<button>`（`aria-pressed`），否则 `role="img"` |
| `color-swatch.ts` | `ColorPalette` | `role="radiogroup"` + 每格 `role="radio"`/`aria-checked`；方向键/Home/End 移动；可选"无颜色"格 |
| `color-swatch.ts` | `createColorPopover` | 锚定色板弹层；选中后自动收起 |
| `popover.ts` | `createPopover` / `placeFloating` / `Popover*` 类型 | 锚定定位（越界翻转 + 夹取，纯函数可测）、Esc/外部点击关闭、关闭后焦点归还锚点；样式只用 token |
| `tooltip.ts` | `attachTooltip` | 悬停/聚焦延迟出现、`role="tooltip"` + `aria-describedby`、Esc 关闭 |
| `menu.ts` | `createMenu` | `role="menu"` / `menuitem` / `menuitemcheckbox` / `separator` / `header`；↑/↓ 跳过禁用项、Home/End、Enter/Space 执行、Esc 关闭、`aria-disabled` |
| `empty-state.ts` | `EmptyState` | `role="status"`、图标 `aria-hidden`、说明/操作区按内容显隐、紧凑档 |
| `toast.ts` | `createToastHost` + `TOAST_*` | `.bio-toast` 队列（上限 5）、位置档、4200/240ms、`info/success/warn/error`；可注入 timers；`show/clear/destroy/visible` |

`UiPrimitives`（`api.ui`）新增：`NumberInput`、`SearchBox`、`ColorSwatch`、
`ColorPalette`、`EmptyState`、`Tooltip`、`Menu`、`Popover`；facade 同时转发
`openDialogShell` 与 `ui.toast`（返回 true 表示已承接）。旧宿主不会因此崩：
每个插件调用点都保留了同形的退化路径。

> 后续变更（0.1.9）：`ColorInput`（取色器 + `#RRGGBB` 就地校验，非法草稿不回调）
> 已加入 `UiPrimitives`，供「3D 视图」背景颜色设置分区使用；完整原语清单以
> `UiPrimitives` 类型为准。

## 2. 插件迁移清单（代表）

| 插件 | 文件 | 迁移前 | 迁移后 |
|---|---|---|---|
| steel | `client/ui.js` | 自建 `.bio-steel-mask/.bio-steel-dialog` 模态壳（手写 Esc/遮罩/焦点归还）；`field()` 自建 label；footer 原生按钮；`numberInput()` 原生 input | `openDialogShell`（`modal:true` + wide/standard）；`api.ui.Field`；`api.ui.Button`（secondary/primary/danger/sm）；`api.ui.NumberInput`（保留 `.value` 读取口径） |
| steel | `client/dialogs.js` | 11 个数值字段 + 覆盖项数值列 | `NumberInput`（K/L/Cb/β/D-C，L 字段单位 `m`；`nullable` 读数兼容旧值） |
| cad2d | `client/dialogs.js` | `openDialog` + 自建 `.bio-cad-dialog-error` + 手写 label 行 | `openDialogShell`（含平台错误条）+ `Field`；视口比例改为对话框 + `NumberInput`（步进 0.01、单位「图纸/模型」） |
| cad2d | `client/layers.js` | `span.bio-cad-layer-swatch is-color-N` | `api.ui.ColorSwatch`（六个语义 token tone） |
| cad3d | `client/geo-dialogs.js` | 本地 `openDialogShell` 直接调 `api.openDialog` | 优先 `api.openDialogShell`（返回结构不变，~20 个几何对话框统一窗壳） |
| cad3d | `client/geo-browser.js` | 裸 `input[type=search]`；两处自建色块 | `SearchBox`；`ColorSwatch`（业务图层色经 `--bio-swatch-color`） |
| struct-workbench | `case-dialog.js` / `group-dialog.js` | 直接 `api.openDialog` | 优先 `api.openDialogShell`（单测替身只有 `openDialog` 时自动退回） |
| struct | `client/deformation-scale.js` | 手写内联样式 + 原生 input | `openDialogShell` + `NumberInput`（单位 `×`、步进 0.1、就地校验）；旧宿主保留原实现 |
| struct | `client/index.js` | `createResultToast` 固定走 `.bio-vtoast` | 优先 `api.ui.toast`（平台 `.bio-toast`），否则退回视口回声 |

## 3. 不变量

- **业务语义不变**：字段名、校验规则、保存/取消、锁定、AI 工具、`data-param` /
  `data-role` / 类名定位全部保留；`NumberInput` 的 `.value` 是 `number|null`，
  steel 的收集函数用 `numberOrNull/numberOf` 保持旧口径（空值 → `null` / `0`）。
- **不碰标签页**：P316 的标签页统一在并行分支；本分支没有修改任何
  `tabs` / ribbon tab 结构（`shell.ts` 只改了提示宿主与设置上下文）。
- **token**：新增样式没有裸色值/裸字号/魔法尺寸；`check:styles` 新增 0。
- **无障碍**：新增组件都带 role/aria/键盘；错误行 `role="alert"`，
  菜单/色板/浮层有方向键与 Esc。

## 4. 单测

| 文件 | 覆盖 |
|---|---|
| `dialog-shell.test.ts` | 标题/说明/尺寸档/正文容器/页脚动作顺序与变体、错误条、`aria-labelledby`、单实例复用、动作点击与 `closeOnClick`、Enter 提交、destroy |
| `toast.test.ts` | 4200/240ms 顺序、四类语义 class、空消息忽略、队列上限、复用宿主容器、clear/destroy 幂等 |
| `components.test.ts` | NumberInput（结构/单位/步进/夹取/min-max 校验/精度/Enter/Esc/外部错误/禁用）、SearchBox（清空/Enter/Esc/update）、ColorSwatch（业务色/语义色/未设色/aria-pressed）、ColorPalette（radiogroup/选中/方向键）、EmptyState、`placeFloating` 翻转夹取、Popover（定位/焦点/Esc/外部点击）、Tooltip（延迟/aria-describedby/Esc）、Menu（role/键盘/禁用/勾选/空态） |

## 5. 真机验收与回归

- `docs/ui-mockups/real/p318-acceptance.mjs`：**50 / 50 PASS**，日志
  `p318-verify-log.txt`。三段 profile：
  1. `struct`：统一壳（钢结构首选项/工况/编组）、NumberInput（11 个、单位、
     步进、越界红框）、页脚原语按钮、toast 顶部居中/语义色/视口回声统一；
  2. `cad-only`：打开图纸/布局管理器统一壳 + `Field`；
  3. `arch-scheme`：项目浏览器 `SearchBox`（过滤生效）与图层 `ColorSwatch`
     （不再有 `.bio-browser-layer-swatch`）。
- 回归（本分支真机复跑）：
  | 脚本 | 结果 |
  |---|---|
  | p235 | 73 / 73 PASS |
  | p289 | 105 / 105 PASS |
  | p295 | 54 / 54 PASS |
  | p312 | 68 / 68 PASS |
  | p313 | 71 / 71 PASS |
  | p314 | **149 / 149 PASS**（首跑 145/149：CAD 对话框错误文案只写到平台错误条，`[data-role="cad-dialog-error"]` 读不到；已改为两处同步文本后复跑全绿） |
  | p302 | **61 / 64**（3 项失败是 main 既有：p302 仍断言 12 个 Ribbon 页签含「工具」且管理页只有编组/块/图层；P313 已删除平台「工具」页并把「自动化」组并入管理页（`ribbon-layout.js` 注释逐字写明），P313 提交未同步改 p302。用 `git stash` 在**未带本分支改动**的 main 源码上复跑 p302 同样 61/64，确认与本轮无关；本分支未改 Ribbon/标签页） |

## 6. 未迁移清单（如实）

1. **标签页 / CommandDock / Tree / Table**：按计划留到后续阶段（P316 正在做
   标签页，本分支刻意不碰）。
2. **编组颜色面板的交互**：结构工作台 `group-dialog.js` 的预设色板仍是
   inline swatch 按钮（未换成 `ColorPalette` + `Popover`）；`ColorPalette` /
   `createColorPopover` 已有单测，但没有业务调用点。
3. **CAD3D 图层颜色对话框** `openLayerEditDialog`：仍用文本输入 `#RRGGBB`；
   `ColorSwatch` 只用于图层列表显示，尚未把编辑入口换成色板弹层。
4. **CAD2D 图层颜色**：图层色仍按序号映射 token（不可编辑），迁移的是显示
   色块；2D 没有颜色编辑入口。
5. **struct-workbench 其余对话框**：只迁了工况 / 编组两个代表，其余
   （生成、组合、定义、时程函数、质量源、导入导出等 ~20 个）仍直接
   `api.openDialog`；它们已经用原语表单，但窗口壳未换 `openDialogShell`。
6. **CAD3D 内联错误条**：几何对话框仍用 `.bio-geo-inline-error`（表单内），
   平台窗口错误条暂未接管；窗壳已统一。
7. **结构视口 `.bio-vtoast` 兜底宿主**：`viewport.js` 仍创建该元素作为旧宿主
   兜底；有 `api.ui.toast` 时消息不再进入它（验收用 `data-state="shown"`
   断言过）。
8. **steel 的表格/预览**：设计结果表、覆盖项表仍是原生 `<table>`，未迁
   Table/虚拟化（后续阶段）。
9. **`api.ui` 类型面**：`UiPrimitives` 已扩到新原语，但 `bio-sdk` 的
   `ClientPluginApi` 仍未声明对话框/提示方法（与既有口径一致：facade 运行时
   转发，类型上不承诺）。
