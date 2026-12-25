> **2026-12-20 口径更新**：P339 后隐藏对象会立即移出选择。`struct.view.show-selected`（`Shift+H`）的显示名改为「显示上次隐藏」，语义改为恢复**最近一次隐藏 / 隔离**的对象（构件、连接、节点、轴线）；隐藏选中同时支持连接，以及编组选中时的连接 / 节点成员。下文“隐藏后选中集仍保留、显示选中恢复当前选择”属于 P113 历史口径。
>
# 三维视口「显示 / 隐藏选中构件」（P113）

> 分支 `feat-view-hide`（基于 `main` 07ae9fd），结构专业插件 3D 视口
> `packages/bio-plugin-struct/client/`。**不是** `bio-plugin-cad`。

## 1. 范围

用户原话：**UI 增加一个显示/隐藏三维视图中选中构件的功能。**

| 做 | 不做 |
|---|---|
| 视图页「显示」分组新增 3 条命令（隐藏选中 / 显示选中 / 显示全部） | 不改文档、不进撤销、不持久化（刷新即恢复全部可见） |
| 快捷键 `H` / `Shift+H` / `Shift+A`（与功能区命令等价） | 不隐藏模型树 / 构件表 / 结果表；不改变选择与验算 |
| 视口重建与结果视图（变形 / 振型 / 内力）都按隐藏集合过滤 | 不隐藏结点（隐藏的粒度是**构件**，见 §5 取舍） |
| 隐藏构件不参与点选 / 框选 / 包围盒 | 不加"隐藏全部同类构件""按图层隐藏"这类扩展（未要求） |
| HUD 常驻「已隐藏 N 个构件」+ 选中隐藏构件时提示"仍可编辑" | 不在文档 schema 里加任何字段（ADR-0017 不受影响） |

## 2. 状态模型：瞬态视图状态 vs 文档状态

```
store.hiddenMemberIds: Set<number>     ← 唯一写入口 store.setHiddenMembers()
        │
        ├── view-commands.js（功能区 3 条命令）
        ├── viewport.js（H / Shift+H / Shift+A、HUD、渲染过滤、拾取/框选过滤）
        └── store.js（刷新几何时清理被删构件、换工作区清空）
```

* **不进文档**：`hiddenMemberIds` 只是 `store`（前端共享数据层）的视图字段；
  `/api/state`、`/api/struct/state` 的文档里没有它，也不会被任何编辑/保存路径写回。
* **不进撤销、不持久化**：`persistDisplay()` 的名单里没有它（显示模式/图层开关/
  指针 profile/变形倍数才有），刷新页面恢复全部可见。
* **编辑/刷新后按 id 保持**：`refreshGeometry()`（点画、删除、支座编辑、SSE 刷新
  都走它）拿到新几何后执行 `pruneHiddenMembers(hidden, payload.members)`——
  仍然存在的构件继续保持隐藏，**被删除的构件自动移出**（否则 HUD 会报一个
  不存在的隐藏构件、「显示全部」永远可点）。
* **换工作区清空**：构件 id 只在文档内唯一，把 A 的隐藏集合带到 B 会误隐藏
  同号构件（`loadWorkspace()` 显式重置）。
* 集合用 `Set<number>`：视口每次 `sync()` 都要按 id 判断可见性，数组的
  `includes` 在 10 万构件下是整屏级别的开销。所有集合运算在
  `client/visibility.js`（纯函数、无 DOM/three/i18n，`node --test` 直接测）。

## 3. 命令与启用条件

视图页 `view` 选项卡 →「显示」分组（与显示模式/荷载/标签/支座/网格同组），
order 15–17：

| 命令 id | 标题 | 快捷键 | `enabled()` | 反馈 |
|---|---|---|---|---|
| `struct.view.hide-selected` | 隐藏选中 | `H` | 选中里至少有一个**未隐藏**构件 | `已隐藏 N 个构件` |
| `struct.view.show-selected` | 显示选中 | `Shift+H` | 选中里至少有一个**已隐藏**构件 | `已显示 N 个构件` |
| `struct.view.show-all` | 显示全部 | `Shift+A` | 隐藏集合非空 | `已显示全部构件（K 个）` |

* 禁用时 `disabledReason` 分两种情况：**没有选中** →「请先在画布或模型树里
  选中构件」；**选中了但都已在目标状态** →「选中的构件已全部隐藏 / 没有被隐藏」、
  「没有已隐藏的构件」。bio-ui 把原因写进按钮 tooltip，用户不会以为功能坏了。
* 命令被脚本/快捷键绕过禁用直接调用时，`run()` 也返回同一句可读文案，而不是
  假装成功。
* 不参与撤销：隐藏是"看什么"，不是对文档的编辑（与显示模式 `M` 同一语义）。

### 坐标与选择语义

* 命令按 `store.selectedMembers`（多选集合）工作，重复 id 幂等；
* 隐藏**不改变选择**：选中的构件被隐藏后仍然选中（右栏/树仍高亮），所以
  `Shift+H` 能立刻把它们显示回来；HUD 会补一句"其中 N 个不可见但仍可编辑"。

## 4. 快捷键（无冲突核对）

视口内部键盘绑定（`viewport.js` 的 `onKeyDownWindow`，焦点在输入框时不接管）：

| 键 | 既有语义 | 新语义 |
|---|---|---|
| `M` | 点线 ⇄ 实体 | — |
| `W` | 循环工作平面 | — |
| `F` | 缩放到全部 | — |
| `1/2/3` | 透视/立面/平面 | — |
| `Delete/Backspace` | 删除选中 | — |
| `Escape` | 关对话框/退绘制/清选中 | — |
| **`H`** | （空） | **隐藏选中** |
| **`Shift+H`** | （空） | **显示选中** |
| **`Shift+A`** | （空） | **显示全部** |

其它监听器均不占这三个键：宿主 `app.js` 只认 F5（求解）、Ctrl+Z/Y（撤销/重做）；
workbench `shortcuts.js` 只认 F5、Ctrl+S、Ctrl+Shift+S、Ctrl+O；bio-ui 外壳只认
F9/F10/F11、Esc、Ctrl+F1。`onKeyDown` 先排除 Ctrl/Meta/Alt，因此
`Ctrl+S`、`Ctrl+H` 之类浏览器/宿主组合不会被抢。

实现顺序：先判 `h/H`，再用 `event.shiftKey` 分流（`Shift+H` 的 `event.key` 仍是
`'H'`）；`Shift+A` 单独判。`H` 的判定放在 `M/W/F` 之前，互不占用键位。

## 5. 渲染 / 拾取 / 结果视图的交互与取舍

### 5.1 模型与结果都过滤

| 路径 | 做法 |
|---|---|
| 视口模型（`rebuildModel`） | 通过 `display.js` 的 `buildModelDisplay({hiddenIds})` 统一过滤：两种显示模式都**不建**隐藏构件图元（线框批次里也不留顶点），体块/面按 member id 一次挡掉它可能存在的多个视口对象（多个 shell/unit 行共用 id） |
| 变形 / 振型（`drawDisplacedShape`） | 构件循环跳过隐藏 id（隐藏构件连原构形都没有，单独留一条变形线会像"凭空多出一根") |
| 内力图（`rebuildInternalForces`） | 同上，隐藏构件的弯矩/剪力旗面不挂在空中 |
| 应力云图 | 线框批次只含可见构件，隐藏构件没有可着色的顶点；色标范围仍取数据全体（不因隐藏而改变物理量的参考尺度） |
| 支座符号 | **不随构件隐藏**：支座是结点级图层（`showSupports` 开关），锚在结点上；结点本身不因隐藏构件而消失 |
| 荷载箭头 / 数值标签 | **随构件隐藏**：荷载的锚点由"那根构件"给出（结点荷载的端部、线/面荷载的 `load.member`），构件看不见后箭头会悬在空中。与"显示荷载/标签"图层开关语义一致：图层开关管"这类信息画不画"，隐藏集合管"这根构件画不画" |
| 结点 | **不隐藏**：隐藏的粒度是构件（用户需求原文"隐藏选中的构件"）。结点是共享实体，藏在它上面的构件不该把相邻可见构件的端点也带走；代价是隐藏构件的端点仍显示为小点（截图 p113-02 可见） |
| 拾取（点选） | 线框拾取索引由批次顶点构建 → 隐藏构件没有顶点，天然选不到；**结点 → 构件**的解析（`memberAtNode`）额外排除隐藏 id，否则点亮在隐藏构件的端点仍可能选中它 |
| 框选 | 框选走屏幕空间几何（`screenActors`），不经过 `pickables`，显式跳过隐藏 id（与"施工阶段未激活构件"同一处理） |
| 包围盒 / 缩放到全部 | 由已建图元求 → 隐藏构件不参与（相机不再为看不见的东西留白） |

### 5.2 HUD 可见性提示

左上角 HUD（`.bio-viewport-hud`）在选择摘要之后追加：

* 有隐藏项：`· 已隐藏 N 个构件`（`show-all` 后消失）；
* 选中的构件里有隐藏项：`（其中 K 个不可见但仍可编辑）`——模型树/属性面板
  仍能选中、编辑它，用户不能以为它被删了。

HUD 在每次 `store.emit()` / 重建后 `renderLegend()` 重写，切语言也重拼（文案走
i18n，中英成对）。

### 5.3 模型树 / 构件表 / 文档

**不隐藏**。隐藏只影响视口的三维绘制；模型树行、构件表行、`/api/struct/state`
的构件数、求解/验算全部照旧（验收 ⑥ 实测 4/4/4）。

### 5.4 锁定态

模型锁定**不禁止**视图操作（与显示模式 `M`、相机预设 `1/2/3` 一致）：隐藏是纯
视图状态，不写文档。验收 ⑧ 在锁定态下按 `H`，期间 **0 条** `POST /api/struct/*`。

## 6. 实现文件

| 文件 | 变更 |
|---|---|
| `packages/bio-plugin-struct/client/visibility.js` | **新增**：隐藏集合纯函数（normalize / hide / show / prune / pendingHide / pendingShow / hiddenKey / sameMemberIds） |
| `packages/bio-plugin-struct/client/display.js` | `buildModelDisplay` 接受 `hiddenIds`，两种显示模式都过滤；`hidden` 计数单列（不混进 `skipped`） |
| `packages/bio-plugin-struct/client/store.js` | `hiddenMemberIds: Set`、`setHiddenMembers()`（没变不 emit）、`refreshGeometry()` 清理已删构件、`loadWorkspace()` 清空 |
| `packages/bio-plugin-struct/client/view-commands.js` | 3 条命令 + 图标 + 文案 + shortcut；注册器新增 `enabled` 签名跟踪（可用性变化只 `ribbon.refresh()`，不重建按钮） |
| `packages/bio-plugin-struct/client/viewport.js` | 隐藏集合过滤（模型/变形/振型/内力/荷载/自承重箭头）、拾取与框选排除、HUD 计数与提示、`H/Shift+H/Shift+A`、`sync()` 的 `hiddenChanged` 分支 |
| `packages/bio-plugin-struct/client/messages.js` | 中英成对新增 10 条词条（3 条命令名 + 原因/完成文案 + 2 条 HUD） |
| `packages/bio-plugin-struct/client/index.js` | 文件头说明 10 → 13 条视图命令与隐藏集合的归属 |

## 7. 测试

### 7.1 单测（`node --test packages/bio-plugin-struct/client/*.test.js`）

| 文件 | 新增/覆盖 |
|---|---|
| `visibility.test.js`（**新增 11 条**） | 加入/移除/清空、重复隐藏幂等、坏 id（字符串/负数/NaN）忽略、删除构件清理、换工作区清空、隐藏集合不进 `document`、重建不重置 |
| `display.test.js`（+4 条） | 线框/实体模式下隐藏构件**一次 builder 都不调**；体块/面的多个 shell 行按 id 全挡；`hidden` 与 `skipped` 分离；坏 `hiddenIds` 容器不抛 |
| `view-commands.test.js`（命令 25 → 34 条） | 13 条命令契约、快捷键映射、enable/disable 与原因、`run()` 文案、显示全部清空、注册器"可用性变化只 refresh" |

数据（本分支实测）：

```text
node --test packages/bio-plugin-struct/client/*.test.js   → 553 pass / 0 fail
```

### 7.2 仓库验证

```text
pnpm run build      → 通过（无输出/退出 0）
pnpm test           → 2995 / 289 / 893 / 646，全部 0 fail
                      （与 main 07ae9fd 的基线一致；本任务只改 client/*.js，
                       不在根 test 脚本覆盖范围内，另有上面的 553 条客户端单测）
pnpm run typecheck  → 通过（21 个 tsconfig.test + 文案/样式检查）
pnpm run check:styles → 新增违规 0 ✅（基线与扫描文件数不变）
```

## 8. 真机验收（`docs/ui-mockups/real/p113-acceptance.mjs`）

脚本自起演示服务（**端口 5199，被占则 5189**；并行 worktree 把这两个都占住时
再顺延 5179/5169/5159，绝不抢别人的服务）、隔离数据 `/tmp/p113-data` 与工作区
`/tmp/p113-workspace`、跑完自清理；截图写 `docs/ui-mockups/real/`。

模型：演示工作区 `portal-frame`（门式刚架，4 根构件）。多选 2 根用**产品自己的
跨包选择通道** `bio:struct-select-request` 的集合形态（工作台"选中使用该截面的
全部构件"走的就是它），避免把验收绑在相机像素上；其余全部走真实键盘/按钮/鼠标。

**结果：41 / 41 通过，控制台 0 非预期 error。** 日志
`docs/ui-mockups/real/p113-verify-log.txt`。

覆盖：

1. 无选中/无隐藏时三条命令禁用 + tooltip 指明原因；选中后「隐藏选中」变可用；
2. `H` 隐藏 2 根：toast 回执、HUD「已隐藏 2 个构件（其中 2 个不可见但仍可编辑）」、
   **画布像素确实变化**（同机位前后截图 bytes 不同）、按钮可用性翻转；
3. 全可见时框选基线 4 个构件 → 隐藏 2 根后框选只剩 2 个；画布 15 个点扫描
   点选从未选中隐藏构件；
4. `Shift+H` 显示选中、`Shift+A` 显示全部，HUD 计数消失；功能区命令与快捷键
   写同一份集合、提示条回执一致；
5. 隐藏期间模型树 4 行、构件表 4 行、`/api/struct/state` 4 根构件（视图状态
   不影响文档）；
6. 求解后切变形视图：隐藏前后画布像素不同、HUD 计数一致（结果视图同样过滤）；
7. 锁定态（求解后自动锁）按 `H` 仍能隐藏，隐藏期间 **0 条 `POST /api/struct/*`**。

### 截图索引

| 截图 | 内容 |
|---|---|
| `docs/ui-mockups/real/p113-01-selected.png` | 选中 2 根构件（HUD「已选 2 个构件」），准备隐藏 |
| `docs/ui-mockups/real/p113-02-hidden.png` | 按 `H` 之后：2 根消失、HUD「已隐藏 2 个构件（其中 2 个不可见但仍可编辑）」、树/表仍是 4 根 |
| `docs/ui-mockups/real/p113-03-box-select.png` | 隐藏后交叉框选：只框到 2 根可见构件（隐藏构件不参与框选） |
| `docs/ui-mockups/real/p113-04-result-view.png` | 变形视图下隐藏同样生效（变形图只画 2 根，HUD 计数一致） |
| `docs/ui-mockups/real/p113-05-locked.png` | 锁定态（求解后自动锁）下 `H` 仍生效，且 0 条文档写请求 |

## 9. 遗留 / 已知边界

* **隐藏粒度是构件**：结点、支座符号仍显示（见 §5.1 取舍）；"隐藏结点"不在本
  需求内。
* 隐藏不跨工作区、不跨刷新保留（瞬态视图状态，符合需求；若以后要"记住隐藏"，
  应在 `persist.js` 的显示偏好里新增字段，而不是进文档）。
* 隐藏集合不参与撤销（撤销是文档历史；`Ctrl+Z` 不会"撤销隐藏"）。
* 应力云图的色标范围仍按数据全体计算（隐藏不改变物理量参考尺度）；若用户希望
  "只按可见构件取范围"，需要另立口径。
* 快捷键 `H/Shift+H/Shift+A` 只在视口键盘监听里生效（焦点在输入框时不接管），
  bio-ui 其他面板的同类按键不受影响。
