# 底栏表格：三个标签、结果表只留概览（P159）

> 用户裁决（P159 原文）：「底部栏只需要保留消息、校验问题和结果表，结果表只需要
> 保留概览的内容，其他全部移除」

实施位置：`packages/bio-plugin-struct-workbench/client/tables.js`。
真机验收：[`docs/ui-mockups/real/p159-acceptance.mjs`](ui-mockups/real/p159-acceptance.mjs)
（端口 5221，`/tmp/p159-*`，三层框架夹具）。

## 当前界面

底栏表格面板只有三个标签，**顺序固定**：

| 顺序 | 标签 id | 文案 | 内容 |
|---|---|---|---|
| 1 | `results` | 结果表 | 每工况极值**概览** |
| 2 | `issues` | 校验问题 | `documentIssues` 清单 |
| 3 | `messages` | 消息 | SSE `struct/*` 事件（最近 50 条） |

- 面板每次打开（含底栏折叠后再展开）默认落在 **结果表**；
- 未知 / 历史标签 id（`members`、`loads`、乱码）一律回退到结果表；
- `showTablesTab(api, tabId)` 只接受上面三个 id，其它值返回 `false`，不会
  打开或切换任何旧表。

## 结果表：只有概览

列集合与 P46 的「概览」一致，没有第二套列：

| 列 | 来源 | 读不到时 |
|---|---|---|
| 工况 | `run.result.cases` 的键 | — |
| 最大位移 / 位置 | `splitMaxAbsComponent(displacements, dofs)` | `—` |
| 最大弯矩 / 位置 | `maxBendingMoment(localEndForces)`（直接读端力表） | `—`，并说明缺 `localEndForces` |
| 支座反力 | `splitMaxAbsComponent(reactions, dofs)` | `—` |

三态（与删除前一致）：

- **未求解**：显示「尚未求解」空态，不给 0；
- **结果过期**：显示「结果已过期」空态，旧数字全部消失；
- **结果形状坏掉**：显示「结果数据不完整」，不猜。

行仍走 `virtual-list.js`：`<tbody>` 只渲染可见行 + overscan；行数据按需构造，
不因"概览只有几个工况"改成一次性物化。

## 移除了什么

- **构件表 / 荷载表两个标签**：标签按钮、`buildTables` 分支、行点击
  （`member` / `load` / `result-component`）、荷载删除按钮与 `ui.deleteLoad`
  全部删除；`showTablesTab` 也不接受这两个 id。
- **结果表分量选择器**（概览 / 位移 / 轴力 / 剪力 / 扭矩 / 弯矩 / 实体应力）：
  按钮、`activeComponent` / `resultComponent` 界面状态、`setResultComponent`
  入口、按分量结果表与实体应力表的数据/渲染路径全部删除。
- **结果视图 → 结果表分量的单向联动**：`client/result-view-link.js` 与其测试
  删除，`index.js` 不再注册；`bio-plugin-struct` 不再派发
  `bio:struct-result-view { component }`。点功能区的「弯矩 M_z」等结果视图只
  换画布，底栏标签与列集合都不动。
- 底栏原语路径不再要求 `Spacer` / `StatusChip`（只有标签条 Button、空态
  Card、Toolbar 三类原语）。

`results-components.js` 仍保留：它是纯数据层，`selected-result.js`（右栏结果
面板）还要用其中的 `readEndForceTable`；结果表概览的最大弯矩也走同一份解析。

## 命令

| 命令 | 行为 |
|---|---|
| `struct.result.table` | 派发 `bio:struct-show-table-tab { tab: 'results' }`；工作台真的切到结果表后回填 `handled=true`，否则提示用户点底栏 |
| 分析命令的「校验问题」落点 | 调 `showTablesTab(api, 'issues')`，仍有效 |

没有「构件表」「荷载表」命令，也不存在能靠伪造标签 id 重新打开旧表的入口。

## 测试

- 单元：`packages/bio-plugin-struct-workbench/client/test/tables.test.js`
  （三个标签/顺序/默认结果表、未知 id 回退、概览列与三态、无分量选择器、
  校验问题/消息、概览虚拟列表、`showTablesTab`）；
- 结构插件：`packages/bio-plugin-struct/client/result-commands.test.js`
  （`struct.result.table` 仍成功切换；不再派发分量事件）；
- 真机：`node docs/ui-mockups/real/p159-acceptance.mjs`（端口 5221）。

## 遗留脚本（历史验收记录，未随 P159 改写）

这些脚本的断言仍按旧界面（5 个标签 / 构件表 / 荷载表 / 分量选择器）编写，
需要按当时的历史版本复跑，**不能**作为当前底栏的验收口径：

- `docs/ui-mockups/real/p46-acceptance.mjs`（结果表按分量视图 + 联动）
- `docs/ui-mockups/real/p70-acceptance.mjs`、`p70-table-bench.mjs`
  （分量结果表 / 荷载表微基准）
- `docs/ui-mockups/real/p101-acceptance.mjs`（四页底栏、荷载删除、
  「五个标签」断言）
- `docs/ui-mockups/real/p110-acceptance.mjs`、`p111`、`p112`、`p113`、
  `p118`、`p121`、`p122`、`p128`、`p129`、`p130`（`members` / `loads` 标签、
  `solid-stress` 分量入口）
- `docs/ui-mockups/real/p83-acceptance.mjs`、`p85-acceptance.mjs`、
  `p87-acceptance.mjs`、`p43-acceptance.mjs`、`p51-acceptance.mjs`、
  `p53-perf.mjs`、`p67-acceptance.mjs`、`p148-acceptance.mjs`（构件表 /
  荷载表 / 结果表旧列名的历史引用）

当前口径以 `p159-acceptance.mjs` 为准；上述脚本若以后还要复跑，需要先把
「打开构件表/荷载表」的步骤改成读取结果表概览或 `p159` 断言。
