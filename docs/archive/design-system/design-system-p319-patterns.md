# 设计系统 P319：模式组件（Tree / Table / CommandDock / PropertyInspector）

> 分支 `feat-ui-patterns`，基线 `main@44e7fd47`（P318 统一基础件之后）。
> 范围：`packages/bio-ui` 新增四个**模式组件**，以及结构工作台（模型树材料
> 分区 / 结果面板 / 属性面板）、CAD2D 命令坞的代表迁移。
> **不改命令/状态语义**；颜色、字号、间距全部走 `--bio-*` token；不新增裸色值、
> 裸字号或内联 `style.width`。

## 0. 结论

1. **新增 4 个模式组件**（纯 DOM + 句柄式，Node 单测覆盖）：
   - `Tree`：展开/折叠、单选/多选、键盘、行内重命名、图标/徽标/副标题、尾部操作 slot；受控 `selected`/`expanded`。
   - `Table`：列定义、排序（受控/自管）、对齐、数值/单位格式化钩子、粘性表头、行选择、空/加载/错误态。
   - `CommandDock`：历史（`role="log"`）、prompt + chips、状态行、输入行、↑↓ 历史、Tab 补全 listbox。
   - `PropertyInspector`：分组、行、只读/可编辑（text/number/select/checkbox）、单位后缀、错误（`aria-invalid` + `role="alert"`）。
2. **代表迁移**（只动呈现层，业务数据/命令不动）：
   - 结构模型树：**材料分区**（第一个组）走 `Tree`，其余组仍走 10 万构件虚拟列表；
   - 结构结果面板：端力 / 位移 / 反力摘要表走 `Table`（数值列可排序）；
   - 结构属性面板：几何 / 物理的「属性 / 值」表走 `PropertyInspector`（只读行）；
   - CAD2D 命令栏：命令坞壳接管历史/提示/chips/输入/补全，命令执行仍由视口负责。
3. **测试**：bio-ui **400 / 400**；全仓 TS 单测 **4550 通过 / 23 跳过**；client JS **3248 / 3248**；demo-web **1567 通过 / 14 跳过**。
4. **真机验收**：`p319-acceptance.mjs` **60 / 60 PASS**（三段 profile，0 非预期 pageerror），日志 `p319-verify-log.txt`。
5. **回归**：p235 73/73、p295 54/54、p302 64/64、p312 68/68、p313 71/71、p314 149/149、p316 155/155、p318 50/50。
6. **样式基线**：`check:styles` 新增 **0**（基线未放宽）；`build` / `typecheck` 退出码 0。

## 1. bio-ui 新增模式组件

| 模块 | 导出 | 契约要点 |
|---|---|---|
| `tree.ts` | `Tree` / `TreeNode` / `TreeNodeAction` / `canRenameNode` / `collectExpandableIds` | `role=tree/treeitem`；roving tabindex；↑↓/←→/Home/End/Enter/Space/F2；`aria-expanded`/`aria-selected`/`aria-level`/`aria-disabled`；`selected`/`expanded` 受控、不传则自管；`beginRename`/`onRename`；`dataset` 原样写 `data-*`（保留既有定位器） |
| `table.ts` | `Table` / `TableColumn` / `TableSort` / `TableState` | 语义 `<table>`；`th scope=col` + `aria-sort`；排序列头是按钮；`sortValue` 取原始值、缺省从显示文本识别数字前缀（`—` 排最后）；`selectionMode` + `aria-selected`；空/加载/错误态（`role=status` / `role=alert` + 重试）；粘性表头为 CSS |
| `command-dock.ts` | `CommandDock` / `commandMessagePresentation` / `CommandPrompt` / `CommandChip` | 历史 `role=log` + 上限；prompt 行 + chips；状态行；输入行（Enter/Esc/↑↓/Tab/Ctrl+L/空格开关）；补全唯一候选直接填、多候选 `role=listbox`；`entryClassName` 供业务定位器 |
| `property-inspector.ts` | `PropertyInspector` / `PropertyRow` / `PropertyGroup` / `PropertyValue` | 分组 `<section>` + `<table>`（caption 为组标题）；只读行文本 + `unit` 后缀；text/number/select/checkbox 提交值（number 空输入 → `null`）；`error` → `aria-invalid` + `aria-describedby` + `role=alert`；`tableClassName` 供 `bio-properties-table` |

`UiPrimitives`（`api.ui`）新增 `Tree` / `Table` / `CommandDock` / `PropertyInspector`；
`examples/bio-demo-web/public/app.js` 逐个转发。旧宿主没有这些字段时，插件保留
原有退化路径（见 §3）。

## 2. 迁移清单（代表）

| 插件 | 文件 | 迁移前 | 迁移后 |
|---|---|---|---|
| struct-workbench | `client/model-tree.js` | 材料组和其它 9 组一起进虚拟列表 | 材料分区 → `Tree`（`.bio-tree-definitions`，独立滚动区，`max-height:40%`）；组头保留 `data-group-header="materials"`、材料行保留 `data-item-kind="material"`/`data-item-id`；展开/折叠仍写 `view.ui.toggleGroup`；Tree 句柄跨重绘复用，键盘焦点不丢 |
| struct-workbench | `client/results.js` | 端力/位移/反力摘要用 vnode `<table>` + 内联样式 | 有 `api.ui.Table` 时走 `Table`（列 = 分量 / i 端 / j 端，数值列右对齐可排序）；旧宿主/单测替身退回原 vnode 表；新增 `createUi` 句柄帧，按绘制销毁 |
| struct-workbench | `client/properties.js` | 几何/物理「属性 / 值」表是 vnode `<table>` | 有 `api.ui.PropertyInspector` 时走检查器（只读行 + `tableClassName: bio-properties-table` 保留业务定位器）；缺失时退回原表 |
| cad2d | `client/command-dock.js` | 自建 `.bio-cad-cmd` 历史/提示/输入 DOM 与键盘处理 | 有 `api.ui.CommandDock` 时壳接管历史/提示/chips/状态/输入/补全；保留 `data-role="cad-command-*"`、`.bio-cad-cmd`、`.bio-cad-cmd-entry`；命令执行仍 `runCommandLine`、取消仍 `cancelCommand`；旧宿主保留原实现 |
| demo | `public/app.js` | `ui` 只转发 P318 的原语 | 追加 4 个模式组件 |
| bio-ui | `shell.ts` | 设置分区上下文 `SettingsUi` 缺模式组件 | 补齐，避免 `tsc` 结构契约缺字段 |

### 2.1 兼容性约定

- **类名/data 保留**：`data-group-header`、`data-item-kind`、`data-item-id`、
  `data-role="cad-command-*"`、`.bio-cad-cmd*`、`.bio-properties-table` 全部保留，
  p64/p112/p128/p314 等既有脚本的定位器不失效。
- **旧宿主退化**：每个调用点都按 `typeof ui.X === 'function'` 判断；缺失时走
  原实现，不半装配。
- **字体密度**：Tree 根字号取 `--bio-font-sm`（12px），与模型树既有"树内文字
  ≤12px"口径一致（P64 的度量契约不变）。

## 3. 不变量

- **业务语义不变**：模型树的选中/过滤/展开状态、结果面板的"唯一选中才显示数字"、
  属性面板的只读规则、命令的逐步提示/取消全部沿用原路径；本轮只换呈现与输入。
- **不碰虚拟化**：构件 / 节点 / 板墙等大列表仍走 `virtual-list.js`；Tree 只接管
  条目少的材料分区。10 万构件性能测试仍通过。
- **token**：新增 CSS 全部 `var(--bio-*)`；表格列宽经 CSS 变量
  `--bio-table-col-width` 传入，不写内联 `style.width`。
- **无障碍**：树有 roving tabindex 与完整 aria；表格有 `aria-sort`/`aria-selected`；
  命令坞历史是 `role=log`；属性错误行 `role=alert` 并关联控件。

## 4. 单测

| 文件 | 覆盖 |
|---|---|
| `tree.test.ts` | role/aria/level、图标/徽标/副标题/dataset、箭头展开折叠、↑↓/←→/Home/End/Enter、Space/Ctrl 多选、F2/beginRename 提交与 Esc 取消、尾部操作不选中、update/destroy/受控展开 |
| `table.test.ts` | 语义表/对齐/单位、排序升→降→取消与 `aria-sort`、受控排序、空/加载/错误 + 重试 + `aria-busy`、单选/多选/全选/Space、update/destroy |
| `command-dock.test.ts` | 历史类别前缀与上限、Enter/Esc/空格、↑↓ 只回看 echo + 草稿、Tab 唯一/多候选 listbox（↑↓/点击）、prompt/chips/status、update/destroy |
| `property-inspector.test.ts` | 分组/表头/业务类名、只读 + 单位、text/number（空→null）/select/checkbox、错误 aria、全局 onChange、update/destroy |

## 5. 真机验收与回归

- `docs/ui-mockups/real/p319-acceptance.mjs`：**60 / 60 PASS**，日志
  `p319-verify-log.txt`。三段：
  1. `struct`：材料分区 Tree（唯一性、`aria-expanded`、键盘 →/←、点击材料行过滤）、
     属性面板 PropertyInspector（语义表 + 表头 + 行数）、求解后结果面板 Table
     （列定义、排序按钮、`aria-sort`、行序变化）；
  2. `cad-only`：命令坞壳结构与定位器、`line` 逐步提示、chips、坐标落图元、
     未知命令进历史、Esc 收起提示；
  3. 页面内 harness：用 `/vendor/bio-ui/index.js` 在真实 Chromium 里实例化四个
     组件，验证业务面板没覆盖到的能力（Tree 行内重命名、Table 空态/行选择、
     PropertyInspector 可编辑与错误、CommandDock 补全）。
- 回归（本分支真机复跑）：

| 脚本 | 结果 |
|---|---|
| p235 | 73 / 73 PASS |
| p295 | 54 / 54 PASS |
| p302 | 64 / 64 PASS |
| p312 | 68 / 68 PASS |
| p313 | 71 / 71 PASS |
| p314 | 149 / 149 PASS（命令坞壳兼容性） |
| p316 | 155 / 155 PASS |
| p318 | 50 / 50 PASS |

## 6. 未迁移清单（如实）

1. **模型树其余 9 组仍走虚拟列表**：Tree 没有虚拟化；构件/节点/板墙/荷载等大列表
   继续用 `virtual-list.js`。材料分区独立滚动区上限 40%，条目极多时会出现
   "材料区自己滚"的观感差异。
2. **行内重命名没有接业务**：Tree 的行内重命名已实现并在真机 harness 验证，但
   结构模型树**没有既有的"树内改名"命令**；不新造业务语义，故本轮不接。
3. **底栏四页（构件/结果/荷载/消息）未迁 Table**：它们是虚拟化表格，行复用/占位行/
   sticky 表头是 `virtual-list.js` 的契约；本轮只迁结果面板摘要表。
4. **属性面板的荷载表与编辑块未迁**：荷载表有"样式→工况→条目"的分组跨列行，
   编辑块（β/偏心/面行为等）仍是既有 Field/FormRow 组合；`PropertyInspector`
   只接管几何/物理的只读行表。
5. **CAD3D 命令坞未迁**：`geo-commandline-dock.js`（~1100 行）含执行器列表、
   右侧面板与逐行执行结果，交互面比 2D 大；本轮先抽壳并只接 2D。
   （P325 复核：仍未迁——富候选行/侧栏/竖分隔条超出 `CommandDock` 当前契约，
   需要先扩壳；原因与下一步见 `docs/design-system-p325-coverage.md` §6。
   **P328 已完成**：`CommandDock` 加富候选与宿主布局，CAD3D 命令坞迁移并与旧宿主
   双路径并存，见 `docs/design-system-p328-cad3d-commanddock.md`。）
6. **Table 只做基础 DataGrid**：没有列宽拖拽、列显隐、多级表头、单元格编辑、
   行拖拽排序；排序只支持单列。
7. **CommandDock 不含执行行**：2D 的"候选执行行/右键菜单"仍由视口提供；
   壳只统一输入与呈现。
8. **p101 真机脚本未更新**：它等待 `.bio-viewport-hud`，而该元素在 P313 之后
   已不存在于本分支（与本轮改动无关）；脚本因此超时。本轮未改旧验收脚本，
   属性/结果相关断言由 p319 与单测覆盖。
