# P349 结构专业 Ribbon 按对象拆页签

> 状态：**已实现**（分支 `feat-p349`）。
> 关联：[`ribbon-assign-tab.md`](../../ribbon-assign-tab.md)（P7.3.2 指定页设计）、
> [`assign-tab.md`](../../assign-tab.md)（实现记录）、
> [`p213-ribbon-tabs.md`](p213-ribbon-tabs.md)（平台页签槽位）。
>
> 验收：`docs/ui-mockups/real/p349-acceptance.mjs`（真机 ≥35 断言）。

## 1. 结果

平台默认页签在「定义」之后插入五个**对象页签**，位于「荷载」之前：

```
文件 → 建模 → 定义 → 节点 → 框架 → 面 → 体块 → 连接 → 荷载 → 分析 → 结果 → 视图
```

| 页签 | id | order | 组 | 命令 |
|---|---|---|---|---|
| 节点 | `nodes` | 31 | `assign.nodes`（节点，10–12） | 节点局部轴 / 节点约束 / 节点坐标 |
| 框架 | `frames` | 32 | `assign.frames`（框架，20–25） | 截面 / 材料 / 端部释放 / 局部轴 / 细分 / 变截面 |
| | | | `section`（截面，26–27） | 框架截面…（定义）/ 截面库…（通用库入口） |
| 面 | `surfaces` | 33 | `assign.surfaces`（面，30–33） | 面截面 / 厚度 / 面行为 / 材料 |
| | | | `section`（截面，34） | 面截面…（定义） |
| 体块 | `solids` | 34 | `assign.solids`（体块，40–41） | 材料 / 单元·分析提示 |
| 连接 | `links` | 35 | `assign.links`（连接，50） | 刚度 |

- 组 id、组标题、命令 id、`enabled` / `disabledReason`、选择过滤、`run`、
  图标与 `size` 全部沿用原「指定」页；只改 `tab` 与页内 `order`。
- 「定义」页保留：材料（含材料库）、质量源、反应谱、时程函数、工况与组合。
- 框架 / 面页签里的「截面」组是**定义入口**（编辑截面定义），与「框架 / 面」
  组（把定义赋给选中对象）分开，按钮仍保持原来的 large 尺寸。
- 旧「指定」页签仍保留在 `PLATFORM_RIBBON_TABS`（order 40），但 struct
  profile 不再注册 assign 命令。`bio-ui` 对空页签的规则是**不挂进 DOM**，
  所以界面上没有「指定」页，别的 profile 若仍注册 assign 命令也不受影响。

## 2. 为什么用平台默认页签而不是插件动态注册

五个对象页签的顺序（31–35）必须稳定落在「定义」30 与「荷载」50 之间；平台
页签表是唯一的顺序契约，CAD / 钢 / 混凝土插件的页签都靠这套固定槽位插入。
把对象页签放在插件里会让顺序变成"插件装载顺序 + 空隙猜测"，且空页签在
其它 profile 的可见性还要再补一层判断。放在平台表里则由 `syncTabVisibility()`
统一处理：没有命令 → 不挂 DOM → cad-only / arch 等 profile 不会多出五格。

页签 id 用复数 `frames` / `surfaces` / `solids` / `links`：CAD3D 插件已有
`surface` / `solid` 页签，同一个 shell 同时装配结构工作台与 CAD3D 时，
重复 id 会让功能区注册直接抛错。

## 3. 落点

| 文件 | 改动 |
|---|---|
| `packages/bio-ui/src/ribbon.ts` | `PLATFORM_RIBBON_TABS` 增加 5 个对象页签（31–35）；`assign` 40 保留为空槽位 |
| `packages/bio-i18n/src/messages.ts` | 新增 `ribbon.tab.nodes/frames/surfaces/solids/links`（中/英） |
| `packages/bio-plugin-struct-workbench/client/index.js` | `struct.define.frame-section` → `frames`（26）、`struct.define.surface-section` → `surfaces`（34） |
| `packages/bio-plugin-struct-workbench/client/library-commands.js` | `struct.define.section-library` → `frames`（27）；材料库留在 `define` |
| `packages/bio-plugin-struct-workbench/client/assign-commands.js` | 16 条指定命令按组改 tab；面 30–33 / 体块 40–41 / 连接 50 |
| 单测 | `ribbon.test.ts`、`messages.test.ts`、`assign-commands.test.js`、`definitions-dialog.test.js`、`library-commands.test.js` |
| 真机验收 | 新增 `p349-acceptance.mjs`；`p137` / `p166` / `p282` 的 `activateTab('assign')` 改到对象页签 |

## 4. 取舍与未做

- `struct.define.section-library` 是**通用截面库**入口（库清单不按类别过滤），
  但 `openSectionDialog` 的默认类别是框架，所以按需求放在「框架 · 截面」组；
  面截面的库导入仍可从面截面对话框里的「从库导入」进入。如果将来库入口要
  按类别各放一个，再拆成两条命令。
- 旧 `assign` 页签没有从平台表删除：删掉会让别的 profile/宿主注册的 assign
  命令落到最后一个页签并告警。空页签自动隐藏已经满足"界面上消失"。
- 属性面板的"去『指定』修改"入口在 P313 已移除（面板只读）；`properties.js`
  里遗留的 `gotoAssignTab()` 不再被渲染层调用，本任务没有复活它。
- 不改变任何命令语义、对话框与写文档路径；只改功能区归属与顺序。
