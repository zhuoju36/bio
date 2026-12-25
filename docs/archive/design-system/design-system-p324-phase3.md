# 设计系统 P324：UI 阶段三（正确性 + 虚拟化 + 迁移）

> 分支 `feat-ui-phase3-core`，基线 `main@e812d8e1`（P319 模式组件之后）。
> 范围：P319 审计遗留的 7 类正确性问题、Table/Tree 虚拟窗口、底栏与钢结构
> 逐站表迁移；**不改业务语义**，颜色/字号/间距继续只走 `--bio-*` token。

## 0. 结论

1. **A 正确性 7 项全部修复**：Table 初始 roving tabindex/排序原始下标/焦点
   与滚动保持；Tree 折叠/更新焦点、失焦提交不抢焦点、重命名期间重绘；
   CommandDock `aria-activedescendant` + Enter 选补全；Dialog 关闭焦点归还、
   DialogShell 单例不重复 append；Toast `--bio-dur-base`；Ribbon / 钢结构
   `html` 的 SVG 白名单净化；SearchBox.destroy 幂等、results/properties
   卸载释放句柄、DialogShell 样式引用释放。
2. **B 虚拟化**：`Table` / `Tree` 新增可见窗口渲染（10k 行 / 10k 节点 DOM
   从 3 万 / 8 万降到 73 / 21），滚动、焦点、排序、选择、展开语义保持。
3. **迁移**：
   - 底栏「结果表 / 校验问题 / 消息」三张表走虚拟 `Table`（`P159` 用户裁决
     已移除构件表/荷载表，所以不存在第四页；见 §5）；
   - 钢结构「逐站结果表」走虚拟 `Table`（D/C 色/列/单位保留）；
   - 结构结果面板摘要表、属性面板几何/物理只读行沿用 P319 的 `Table` /
     `PropertyInspector` 迁移。
4. **测试**：bio-ui `421 / 421`；p324 真机验收 `83 / 83`；全仓
   `build` / `typecheck` / `check:styles`（新增违规 0）。
5. **性能（Node DOM 替身，10k）**：

| 组件 | 指标 | 前 | 后 |
|---|---|---|---|
| Table | 构建 | 104.92 ms | 6.08 ms |
| Table | DOM 节点 | 30014 | 73 |
| Table | 表头排序 | 112.53 ms | 25.2 ms |
| Tree | 构建 | 169.27 ms | 0.41 ms |
| Tree | DOM 节点 | 80011 | 11 |
| Tree | focus 尾节点 | 154.65 ms | 0.81 ms |

## 1. A 正确性

| 项 | 修复 | 验证 |
|---|---|---|
| A1 Table | 初始第一行 `tabindex=0`（原先全 -1，Tab 进不去）；排序只改展示顺序，`rowKey`/`rowLabel`/`onRowActivate` 收到**原始**下标；重绘前记录并恢复 `scrollTop/scrollLeft` 与行/排序按钮焦点；重建 tbody 时显式还原滚动位置（清空会让滚动高度瞬降为 0，浏览器把 `scrollTop` 夹回顶部） | `table.test.ts` + p324 真机 |
| A2 Tree | 展开/折叠只在焦点原本位于树内时还焦点；`update()` 用真实 `activeElement` 的 `data-tree-id` 恢复焦点，节点被删则落第一行；重命名失焦**原位换标签**（不整树重绘，不抢用户点击目标）；重命名期间 `update()` 挂起，提交/取消后一次应用 | `tree.test.ts` + p324 真机 |
| A3 CommandDock | 每个候选有稳定 id，输入框 `aria-activedescendant` 随 ↑/↓ 同步并 `scrollIntoView`；列表打开时 Enter 选候选（不再提交半截命令）；收起清空 activedescendant | `command-dock.test.ts` + p324 真机 |
| A4 Dialog | 打开时记录触发控件，关闭后（仍连接时）还焦点；DialogShell 用根节点标记 + 已有 `.bio-dialog-shell-body/-actions` 检测，单例复用不重复 append | `dialog.test.ts` / `dialog-shell.test.ts` + p324 真机 |
| A5 Toast | `--dur-base` → `--bio-dur-base`（旧变量不存在，整条 transition 失效）；单测钉住 token 与离场 opacity | `toast.test.ts` + 真机 computed style |
| A6 Ribbon / steel | 新增 `sanitizeSvgIcon`（失败即关闭的白名单重建）：只允许 `svg/path/g/circle/...` 与几何/描边/无障碍属性；`script`、`on*`、`foreignObject`、`javascript:`、`data:`、非 `url(#id)` 全部拒绝；非法图标退化首字。钢结构 `el({html})` 分支使用同规则净化 | `svg-icon.test.ts` / `ui.test.js` / `ribbon.test.ts` + 真机 |
| A7 泄漏 | SearchBox.destroy 幂等；results/properties 的 `keepUi` 面板补 `detach()` 释放原语句柄；DialogShell 关闭时释放样式引用（重复 destroy 不误删别人的样式） | `primitives.test.ts` / `dialog-shell.test.ts` + 真机 |

## 2. B 虚拟化

### 2.1 Table

- 新参数：`virtualize`、`rowHeight`、`overscan`、`fallbackViewportHeight`；
  行高经 `--bio-table-row-height` 下发，单元格只允许单行（调用方保证）。
- 窗口 = `scrollTop / rowHeight`，上下各 `overscan`；上下占位行撑出总高度，
  表头 sticky/列宽/斑马纹仍是原生表格行为。
- 键盘/焦点跨窗口：`focus(key)` 先改 `scrollTop` 再重绘，行不在窗口时也能跳过去。
- 惰性行源 `lazy: { rowCount, rowAt, rowKeyAt }`：10 万行只为可见行构造对象；
  `rowKeyAt` 让键索引不物化行。
- 新钩子：`rowClassName` / `rowDataset` / `onRowClick` / 列 `cellClassName` /
  `cellTitle` / `cellStyle`，供底栏迁移保留问题严重度色、行定位器与点击语义。
- `scrollTop(value?)` 句柄：面板重挂后恢复位置。

### 2.2 Tree

- 新参数同 Table；虚拟模式把可见节点**拍平**成 `role=treeitem`（`aria-level`
  表达层级，`--bio-tree-depth` 控制缩进），行容器按 `start × rowHeight`
  下移，窗口外的节点不建 DOM。
- 展开/折叠、↑↓/←→/Home/End、行内重命名、roving tabindex 与焦点恢复沿用原语义；
  滚动时只重算窗口，不重新 DFS 整棵树。
- 模型树材料分区开启虚拟窗口；其余 9 组继续走 `virtual-list.js`（本来就是
  10 万构件级的虚拟列表，未改业务）。

## 3. 迁移清单

| 位置 | 文件 | 迁移后 |
|---|---|---|
| 底栏结果表/校验问题/消息 | `packages/bio-plugin-struct-workbench/client/tables.js` | 有 `api.ui.Table` 时走虚拟 Table（惰性行源、列/单位/问题严重度色、点问题行跳转、↑↓ 游标保留）；旧宿主退回原 `<table>` + `virtual-list.js` |
| 钢结构逐站结果表 | `packages/bio-plugin-steel-design/client/panel.js` | 有 `api.ui.Table` 时走虚拟 Table（10 列、N/Mx/My 数值排序、D/C 色、单位表头）；关窗/重绘显式 destroy；旧宿主保留原表 |
| 结构结果面板摘要表 | `packages/bio-plugin-struct-workbench/client/results.js` | P319 已迁 Table（列排序），本轮补卸载释放 |
| 属性面板几何/物理只读行 | `packages/bio-plugin-struct-workbench/client/properties.js` | P319 已迁 PropertyInspector，本轮补 `detach()` 释放临时原语 |
| 模型树材料分区 | `packages/bio-plugin-struct-workbench/client/model-tree.js` | Tree 虚拟窗口，容器改为自身滚动 |

## 4. 测试与验收

- 单测：`node --test packages/bio-ui/src/*.test.ts` → **421 / 421**；
  新增覆盖 `table`（初始 tabindex、原始下标、焦点/滚动/10k/惰性 100k）、
  `tree`（焦点/失焦/重命名期间 update/10k）、`command-dock`（activedescendant/
  Enter）、`dialog`（焦点归还）、`dialog-shell`（单例/样式释放）、`toast`
  （token）、`svg-icon`、`ribbon`（净化）、`primitives`（SearchBox 幂等）。
- 真机：`docs/ui-mockups/real/p324-acceptance.mjs` **83 / 83**，日志
  `p324-verify-log.txt`。断言覆盖 10k 行/节点 DOM 数与滚动、focus、排序、
  焦点保持、Tree 重命名、CommandDock 活动项、Dialog 焦点/单例、Toast 过渡、
  SVG 净化、SearchBox destroy，以及 struct 业务里材料虚拟树、底栏结果表与
  属性面板。
- 性能基准：`docs/ui-mockups/real/p324-bench.mjs` → `p324-bench.json`。

## 5. 未迁移 / 风险（如实）

1. **底栏只有三页**：`P159` 用户裁决已移除「构件表 / 荷载表」，当前
   `TABLE_TAB_SPECS` 只剩结果表/校验问题/消息。本轮迁移的是这三页；没有为了
   对齐旧任务描述而复活已删除的业务页。
2. **可编辑荷载表与 β/偏心块未迁 PropertyInspector**：它们的控制器闭包捕获
   当次 `view`，且荷载表有"样式 → 工况 → 条目"的跨列分组；贸然迁移会把
   编辑语义与键盘/焦点一起改掉。本轮保持原 Field/FormRow 组合，只迁只读
   几何/物理行（与 P319 口径一致）。
3. **Table 仍是基础 DataGrid**：没有列宽拖拽/列显隐/多级表头/单元格编辑/
   行拖拽；排序仍单列，且惰性行源排序会按需读取行（10 万行排序有成本）。
4. **底栏键盘游标只在有 `api.ui.Table` 的新宿主生效**：旧宿主保留
   `virtual-list.js` + 原键盘实现，两套路径都保留但不再共用一个游标实现。
5. **钢结构逐站表排序是新增能力**：原表无排序；数值列的排序按显示值
   （已按单位换算后的数值）比较，与结果面板 Table 的口径一致。
6. **p101 等旧脚本未改**：与本轮无关的既存失效脚本（P319 已记录），本轮
   只保证列出的 9 个回归脚本通过。
