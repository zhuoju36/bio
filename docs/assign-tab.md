# 功能区「指定」页与属性面板只读化 — 实施记录（已落地）

> **历史记录（v6 口径）**：本文是 P7.3.2 的实施记录；其中「节点坐标」走
> `nodes {action:'move'}`、体块需带 `points` 等描述属于当时的 v6 模型。v7 起
> 节点移动走 `/api/struct/joints/:id`、体块几何是 `joints`（ADR-0056）。
> 本文的命令 / 对话框布局仍有效，字段形状以 ADR-0056 为准。

> 设计稿：[`ribbon-assign-tab.md`](ribbon-assign-tab.md)（本文只记录**实现结果**、
> 边界与后续项，不重复设计理由）。
>
> 状态：**已实现**（分支 `feat-assign-tab`，P7.3.2）；**P349 起页签结构被
> 按对象拆页签取代**（见 [`p349-object-ribbon-tabs.md`](archive/deliveries/p349-object-ribbon-tabs.md)）：
> 本文的组 / 命令 / 对话框内容除“指定连接刚度”外仍然有效（v10 起连接只能
> 引用连接属性库，该命令与空的 `links` 分组已移除）；命令的 tab 从 `assign` 改到
> `nodes` / `frames` / `surfaces` / `solids` / `links`，`assign` 页签在 struct
> profile 下为空并自动隐藏。

## 1. 交付内容

### 1.1 平台选项卡

P7.3.2：`packages/bio-ui/src/ribbon.ts` 的 `PLATFORM_RIBBON_TABS` 在「定义」
与「荷载」之间插入：

```ts
{ id: 'assign', title: () => t('ribbon.tab.assign') }
```

P349：该槽位（order 40）保留，但新增五个对象页签（order 31–35）：

```ts
{ id: 'nodes', title: () => t('ribbon.tab.nodes'), order: 31 }
{ id: 'frames', title: () => t('ribbon.tab.frames'), order: 32 }
{ id: 'surfaces', title: () => t('ribbon.tab.surfaces'), order: 33 }
{ id: 'solids', title: () => t('ribbon.tab.solids'), order: 34 }
{ id: 'links', title: () => t('ribbon.tab.links'), order: 35 }
```

i18n：中文「指定」/ 英文「Assign」（`packages/bio-i18n/src/messages.ts`）。
标题是函数，切语言后 `ribbon.refresh()` 重新求值；单元测试钉住完整顺序
（`packages/bio-ui/src/ribbon.test.ts`）。P349 新增五个对象页签词条。

### 1.2 四组命令（`assign-commands.js`）

| 组（稳定 id / 标签 / P349 页签） | 命令 | id |
|---|---|---|
| 节点 `assign.nodes` / `nodes` | 节点局部轴… | `struct.assign.node-axes` |
| | 节点约束… | `struct.assign.node-constraints` |
| | 节点坐标…（P166） | `struct.assign.node-coordinates` |
| 框架 `assign.frames` / `frames` | 截面… | `struct.assign.frame-section` |
| | 材料… | `struct.assign.frame-material` |
| | 端部释放… | `struct.assign.frame-releases` |
| | 局部轴…（β + 端部偏心） | `struct.assign.frame-orientation` |
| | 细分…（1–64） | `struct.assign.frame-segments` |
| | 变截面…（P166） | `struct.assign.frame-taper` |
| 面 `assign.surfaces` / `surfaces` | 面截面… | `struct.assign.surface-section` |
| | 厚度… | `struct.assign.surface-thickness` |
| | 面行为…（shell/plate/membrane/只导荷） | `struct.assign.surface-behavior` |
| | 材料… | `struct.assign.surface-material` |
| 体块 `assign.solids` / `solids` | 材料… | `struct.assign.solid-material` |
| | 单元/分析提示（只读） | `struct.assign.solid-analysis-hint` |

- 命令只作用于**当前选择**；空选 / 类型不匹配 / 锁定 / 求解中 → 禁用 +
  可读 `disabledReason`（按钮 tooltip 原文）。
- `assign-commands.js` 监听 store 的选择 / 锁定签名，只在签名变化时
  `api.refreshRibbon()`——宿主的功能区刷新原本只跟文档 / 结果事件，不跟选择。

### 1.3 对话框（`assign-dialogs.js`）

统一走 P155 对话框壳（`api.openDialog` + `createDialogKit`：尺寸档位、sticky
footer、错误条、Esc/Enter、处理中锁定）。打开时对选择取快照，说明行写明
「已选 N 个…，将…」；一次确认 = 一条命令 = 一步撤销。

复用关系：

| 操作 | 写入路径 |
|---|---|
| 端部释放 / 局部轴 / 细分 / 面行为（单根） | 属性面板时代的 `submitMemberReleases` / `submitMemberOrientation` / `submitMemberSegments` / `submitMemberSurfaceBehavior`（同一端点、同一错误文本） |
| 端部释放 / 细分 / 截面 / 材料 / 面行为（多选） | `POST /api/struct/members/batch-update { ids, member }`：服务端 `store.transaction`，任一构件校验失败**整批拒绝、零写入** |
| 局部轴（多选，局部偏心需逐根换算） | 同一端点 `{ updates:[{id,member}] }`：每根构件按自己的局部系把局部 mm 换算成全局米 |
| 支座局部轴 / 约束 | 既有 `/api/struct/restraints` patch，多个支座共用一个 `historyGroup`（服务端合并成一步撤销） |
| 面厚度 | 既有 `/api/struct/definitions/surface-section`（厚度是**截面定义**，同截面下的面一起变）；多截面共用 `historyGroup` |
| 连接属性 | `/api/struct/links { action:'update', patch:{ linkPropertyId } }`（必须引用已有 `linkProperties`；不再接受 `patch.stiffness`） |
| 节点坐标（P166，单选） | `POST /api/struct/nodes { action:'move', from, delta }`：平移该坐标簇的全部引用，一步撤销 |
| 变截面（P166，多选） | `POST /api/struct/members/batch-update { ids, member:{ taper, taperSegments } }`；清除写 `{taper:null,taperSegments:null}`，不删 `sectionId` |

### 1.4 属性面板只读（`properties.js`）

- 删除全部文档写入控件：β/偏心输入框、端部释放复选框、细分输入、
  面行为下拉、厚度输入、支座局部轴/六自由度编辑器与保存按钮。
- 保留值展示：截面 / 材料 / β / 端部偏心 / 端部释放 / 细分 / 面行为 /
  厚度 / 支座约束与局部轴三行 / 连接 6 个刚度 / 来源与派生提示。
- 多选仍是「公共值 / 多个值」，但纯只读。
- 增加唯一编辑入口「去『指定』修改」：点击切到 `assign` 选项卡
  （`api.shell.ribbon.setActiveTab('assign')`）；没有功能区时给可读说明。
- 锁定 / 求解中：面板本来就没有可编辑控件，因此无需额外禁用（值照常显示）。

## 2. 验证

| 命令 | 结果 |
|---|---|
| `pnpm run build` | ✅ |
| `pnpm run typecheck` | ✅（23 个 tsconfig + 术语/样式检查） |
| `pnpm test` | ✅ 1001 + 各包测试全部通过 |
| `pnpm run check:styles` | ✅ 新增违规 0 |
| `pnpm run check:ai-tools` | ✅ |
| `node docs/ui-mockups/real/p137-acceptance.mjs` | ✅ **32/32**（端口 5220） |

p137 的关键测量（详见 `docs/ui-mockups/real/p137-verify-log.txt`）：

- 2 根框架端部释放批量写入后，**一次撤销**两根都回到 `releases: undefined`；
- 局部轴 β=15° 写入 `0.2617993877991494` rad；局部偏心 i x=20 mm 写成全局
  `[0,0,0.02]` m（竖向柱，按自身局部系换算）；
- 面厚度写到截面定义 `params.thickness = 0.2` m；
- 支座局部轴 α=45° 写入 `[0.70710678, 0.70710678, 0]`；
- 连接 k3 `3e6 N/m`；体块材料 #2；
- 属性面板 `input/select/textarea` 数量 0，`去「指定」修改` 可切换页签；
- 锁定时框架命令 tooltip 为「模型已锁定：解锁后才能保存…」，全部指定命令禁用；
- 控制台 0 非预期 error。

## 3. 与设计稿的差异 / 边界（显式报告）

1. **「节点坐标…」已在 P166 实现**：单选派生结点、绝对米坐标，走
   `nodes {action:'move'}`（与视口拖节点同一命令）；多选时显式禁用。见
   [`node-coords-taper.md`](node-coords-taper.md)。
2. **「变截面…」已在 P166 实现**：对话框 v1 只支持两端桩号（at=0 / at=1），
   批量走 `members/batch-update` 一条事务；清除变截面不删除 `sectionId`。
   见 [`node-coords-taper.md`](node-coords-taper.md)。
3. **体块材料**要求体块文档带 `points`（首点 = vertices[0]、末点 =
   vertices[last]）。这是 `StructModelStore.#assertMemberDefinition` 的既有契约；
   本页没有绕过它，只在验收夹具里按契约给了锚点。
4. **多支座 / 多截面**没有服务端批量端点：逐个请求 + 同一 `historyGroup`
   （服务端合并成一步撤销），校验失败时已写入的项不会自动回滚。客户端已先
   校验；这与设计稿"校验失败整批回滚"只在**构件**批量上完全成立（`updates`
   一条事务）。
5. **面行为只读提示**保留在属性面板（派生契约 / 倾斜 / 三角面 / 服务端原文），
   避免只读化丢掉诊断信息。
6. 纯膜面 + 用户结点局部轴会被文档校验判为互斥；p137 在验证局部轴后显式用
   「清除局部轴」恢复自洽，再继续连接刚度验收。这是既有校验规则，不是本页
   引入的限制。

## 4. 需要跟进迁移的旧验收脚本

属性面板的编辑控件删除后，以下脚本仍按旧选择器操作面板，需在后续任务里改为
「指定」页入口（本分支不逐个重写）：

- 直接使用 β / 释放 / 细分 / 面行为 / 厚度 / 支座编辑器选择器的：
  `p49`、`p57`、`p79`、`p80`、`p81`、`p99`、`p101`、`p112`；
- 依赖属性面板文案 / "编辑刚度…"按钮的，需要复核（可能只改断言）：
  `p110`、`p119`、`p121`、`p122`、`p128`。

## 5. 文件清单

- 平台：`packages/bio-ui/src/ribbon.ts`、`ribbon.test.ts`；
  `packages/bio-i18n/src/messages.ts`、`messages.test.ts`
- 工作台客户端：`assign-commands.js`、`assign-dialogs.js`、`assign-icons.js`、
  `index.js`、`properties.js`、`messages.js`
- 服务端：`examples/bio-demo-web/server.ts`（新路由
  `/api/struct/members/batch-update`）、`src/struct-edit.ts`
  （`membersBatchPatchRequest`）、`src/struct-history.ts`（历史标签）
- 测试：`assign-commands.test.js`、`assign-dialogs.test.js`，以及改写为
  「只读 + 引导」的 `properties*.test.js` / `support-dofs.test.js` /
  `surface-sections.test.js` / `primitives-panels.test.js`；
  `examples/bio-demo-web/src/struct-edit.test.ts`
- 验收：`docs/ui-mockups/real/p137-acceptance.mjs` + `p137-verify-log.txt` +
  6 张截图
