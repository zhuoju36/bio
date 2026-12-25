# P289 曲面命令：Rhino 式命令行逐步提示

> 状态：**完成（2026-11-30）**。六种「按曲线创建」曲面命令
> （`cad3d.surface.planar|extrude|revolve|loft|sweep|patch`）的主入口从
> **非模态对话框填表**改为 **dock 命令栏逐步提示 + 可点击 chips + 实时内核预览**，
> 与 P236 绘制会话、P242 选择会话同一套 Enter/Esc/Backspace 语义。
> 关联：[p238](p238-surface-create-ui.md)、[p244](p244-surface-trim.md)、
> [p257](p257-surface-advanced.md)、[p254](p254-selection-c2.md)、
> [p242](p242-command-selection.md)、[ADR-0054](../../adr/0054-occt-wasm-first-3d-cad-kernel.md)。

## 1. 为什么要改

P238 的六种曲面创建命令用非模态对话框收参数：选中曲线 → 点按钮 → 弹窗填表 →
提交。它能用，但和产品既定的命令习惯不一致：

1. **命令先启动、再逐项问**是 Rhino/AutoCAD 的基本心智；对话框把“选曲线”和
   “填参数”割成两个界面，选错要关窗重来。
2. dock 里已经有两条命令会话（P236 绘制、P242 选择），它们的 Enter/Esc/
   Backspace 语义、chips、命令历史都已经打磨过；参数提示缺一条同构状态机，
   于是同一个 Esc 在三种会话里表现不同。
3. 对话框是**非模态**的，视口里还能改选；但“参数已填、选择已变”没有统一的
   复核入口，只能靠提交时报错。

P289 把参数收集变成**命令栏的一次会话**：选择仍交给 C0/C2 的 `awaitSelection`
（预选优先），参数/选项由本会话逐步问；输入过程中内核已经画出结果预览。

## 2. 交互模型

### 2.1 启动

- 功能区按钮 / 命令栏输入 `cad3d.surface.extrude` 等 id。
- **有预选且选择合法**：直接进入参数步骤（预选优先，不重复问选择）。
- **没有预选**：先进入 `awaitSelection`（点选/框选、Shift 加选、Ctrl 减选、
  Enter 完成、Esc 零写入取消）；完成后自动接上参数提示。
- **预选结构满足、但几何非法**（开放曲线当拉伸轮廓、截面点数不一致…）：
  会话照开，提示行原地写原因，并给「重新选择」chip；不退回 toast 把用户打回起点。
- 六条命令的 `enabled` 只看“文档已加载、不忙”——不再用“先选中…”把按钮变灰。

### 2.2 步骤表

参数步骤之外，「实体 / 闭合」两个 v4 options 在提示行里**随时**可点/可键入，
不单独占一步。

| 命令 | 参数步骤（顺序即提问顺序） | 默认值 |
|---|---|---|
| `planar` | 无：直接确认创建 | — |
| `extrude` | ① 拉伸方向 ② 拉伸距离（m） | 当前 CPlane 法向；1 m |
| `revolve` | ① 旋转轴起点（x,y,z） ② 旋转轴方向 ③ 旋转角（°） | 原点；当前 CPlane 法向；360° |
| `loft` | 无：确认创建（提示行按选择顺序显示 `截面 cv-1 → cv-2`） | — |
| `sweep` | 无：确认创建（按闭合性识别，显示 `轨道 … / 轮廓 …`） | — |
| `patch` | 无：确认创建（显示 `边界 … → …` 环顺序） | — |

### 2.3 键盘 / chips

| 输入 | 行为 |
|---|---|
| `Enter`（参数步骤） | 接受当前值（默认或已键入）并前进 |
| `Enter`（最后一步/确认态） | 创建；服务端失败留在会话里可改参数重试 |
| 数字（`2`、`2.5`、`2m`、`180°`） | 距离/角度；非法值原地报错、不推进 |
| 坐标（`1,2,0` / `1 2 0` / `(1,2,0)`） | 轴起点 |
| 方向（`x` `y` `z` `-z` `cplane` `法向` 或 `dx,dy,dz`） | 方向/轴方向；零向量拒绝 |
| 选项名（`solid` `closed` `实体` `闭合` `封盖`；也可 `实体 on`/`solid off`） | 切换 v4 options，不推进步骤 |
| `Enter`（确认态里的其他文本） | 原地报错，不静默创建 |
| `Backspace`（输入框为空） | 回退上一个参数步骤（零写入） |
| `Esc` / `x` / `取消` | 取消，丢弃预览，零写入 |
| 已注册命令名 | 静默结束本会话并执行该命令（Rhino 习惯） |
| `?` | 当前步骤的帮助与选项名 |

提示行同时给**可点击 chips**：选项开关（显示当前值）、轴名（X/Y/Z/法向）、
常用值（距离 1/2/5 m；角度 90/180/270/360°）、`取消 Esc`。

### 2.4 输入中预览

输入框逐字符回调（`dock.onInput`）把「临时值」交给预览：键入 `3` 时拉伸预览
立刻变成 3 m，但**步骤不推进、不提交**；按 Enter 才提交。非法/清空的临时输入
回落到已生效值，不会把预览闪没。

## 3. 实时预览

- 每次参数/选项/确认态变化后，用**内核**建一张临时面：
  `POST /api/geo/surface`（create）→ `POST /api/geo/surface/tessellate` →
  `POST /api/geo/surface/dispose`。请求串行化、**最新的赢**：连续键入不会堆请求，
  迟到结果用会话代数（generation）丢弃。
- 临时面**不登记**到曲面会话（不显示状态、不参与文档对账），用完立刻释放；
  失败路径也 dispose，避免内核里堆孤儿面。
- 视口 `setSurfacePreview({kind, mesh})` 画半透明 accent 色网格：独立 Group、
  不随文档 `rebuild()` 清理、**不参与拾取**；提交/取消/失败/重开命令都显式清掉。
- 预览失败只在提示行写注记（“预览失败：…”），**不阻止**提交——真正的错误由
  提交时的服务端原文给出。

## 4. 写入口径

- 一次创建 = **一次 `POST /api/geo/objects` = 一条 undo**；成功后选中新曲面。
- 提交前按**当前选择**重新复核（命令非模态）：会话期间改选/撤销会让提示行
  立刻按新选择重新复核并刷新预览。
- 选择非法、参数非法、服务端失败都**零写入**且会话不关；Esc 是唯一的“丢弃”出口。
- 选择阶段（`awaitSelection`）的 Esc 只恢复进入前的选择，不写文档。

## 5. 选项支持表（如实）

| 需求里的选项 | 状态 | 说明 |
|---|---|---|
| Extrude 方向 / 距离 | ✅ 支持 | 方向默认 CPlane 法向；距离 > 0 |
| Revolve 轴 / 角度 | ✅ 支持 | 轴起点 + 轴方向 + `(0, 360]` 度 |
| 实体 `solid` / 闭合 `closed` | ✅ 支持（**透传**） | 写进 v4 `options` 随对象保存；内核/文档暂无对应几何语义（与 P238 对话框同口径） |
| Patch 边界顺序 | ✅ 支持 | 选择顺序即环顺序，提示行显示 `→` 顺序 |
| Extrude **双侧 BothSides** | ❌ 未支持 | v4 `extrude-surface` 只有 `profile + vector`，内核爆拉没有“双侧”字段 |
| Extrude/Revolve **封盖 Cap** | ❌ 未支持为独立选项 | 内核按闭合轮廓生成通常已带端盖；没有 `cap` 契约，不能假装能关掉端盖 |
| Extrude **删除输入 DeleteInput** | ❌ 未支持 | 曲面是**曲线引用**（改曲线后重建）；删掉输入曲线会让文档引用悬空。要支持需先有“非参数化 B-Rep 曲面”的写入路径 |
| Loft **风格**（Normal/Loose/Straight/Tight） | ❌ 未支持 | 内核 loft 只有按序号对齐的 `ThruSections`，没有风格参数 |
| Sweep **对齐 / 扭转 / 路标** | ❌ 未支持 | 内核 sweep 只有 `profile + path` |

> 结论：P289 只提供**契约真的支持**的选项。上表 ❌ 项没有做成“点了没反应”的
> 假 chip——这比不提供更糟。

## 6. 代码地图

| 文件 | 职责 |
|---|---|
| `packages/bio-plugin-cad3d/client/geo-surface-prompt.js` | **新增**：命令行状态机（步骤/默认值/输入解析/选项/预览调度/取消），纯逻辑、可 Node 测 |
| `geo-surface-commands.js` | 选择计划（六种都接 `awaitSelection`）、选择复核、`buildSurfacePreviewSpec`、命令表（同步返回 `{awaitSelection, prompt}`） |
| `geo-surface-session.js` | 新增 `preview(spec)`（临时面 create→tessellate→dispose）；网格归一化改为 **TypedArray** |
| `geo-viewport.js` | 新增 `setSurfacePreview/surfacePreviewInfo`；`addSurfaceMesh` 兜底转换索引数组 |
| `geo-commandline-dock.js` | 新增 `onInput` 钩子（输入中预览） |
| `index.js` | 注入会话、命令栏路由（beforeSubmit/Esc/Backspace/onInput）、启动时切到「命令」标签、debug hook `surfacePrompt/surfacePreview` |
| `geo-surface-analysis.js` | 分析请求把 TypedArray 摊回普通数组 |

### 6.1 顺带修掉的一个显示 bug

`geo-surface-session` 的 `normalizeMesh` 原来把 HTTP JSON 的 `positions/indices`
**原样（普通数组）**放进会话缓存；视口 `addSurfaceMesh` 用
`new THREE.BufferAttribute(indices, 1)` 只接受 TypedArray（three r187 会抛
`array should be a Typed Array`）。后果：**一张生成曲面入库后，视口 rebuild
抛错、整层曲线消失**，后续命令连曲线都点不中（P289 真机验收先撞到）。
现在会话层统一归一化成 `Float32Array/Uint32Array`，分析请求再摊回普通数组；
视口另加一层兜底。

## 7. 未迁移的命令

本次只迁**六种按曲线创建**命令。以下曲面命令仍保持原入口，未改命令行提示：

- 编辑：`cad3d.surface.sew` / `trim` / `join` / `trim-curve` / `untrim`
- 高级：`offset-srf` / `shell` / `edge-srf` / `flip` / `rebuild` / `seam` /
  `network`（原 `network-srf` 仍是显式禁用的兼容入口）
- 分析/控制网：`analysis-*` / `control-net*` 等只读或原生能力命令

旧对话框函数 `openSurfaceCreateDialog` 保留导出（legacy），但六条创建命令
**不再调用**它。

## 8. 验证

- 真机验收 `docs/ui-mockups/real/p289-acceptance.mjs`：**105 / 105**
  （端口 5295，arch-scheme，0 pageerror / 0 非预期 console error / 0 原生 dialog）。
  覆盖：六种命令逐步提示、chips、键入数值/选项、默认值、Esc 零写入、
  预选优先、无预选进入 awaitSelection、非法输入/非法选择零写入、一条 undo、
  每种命令的内核预览进视口、CPlane 决定拉伸默认方向、曲面命令启动自动切回
  「命令」标签。
- 回归（同一 worktree / 同一份构建，各自 verify log 已更新）：
  - `p238`（按曲线创建，驱动已改为命令行提示，语义断言不变）：**87 / 87**；
  - `p244`（按曲线修剪 / Join / Untrim）：**56 / 56**；
  - `p257`（高级曲面编辑）：**77 / 77**；
  - `p235`（底部 dock / 命令栏）：**72 / 72**；
  - `p273`（上下文对齐 / 文档层 undo）：**90 / 90**。
- 单测：`node --test packages/bio-plugin-cad3d/client/test/*.test.js` ——
  **1020 / 1020**（新增 `geo-surface-prompt.test.js` 19 例；曲面会话新增预览
  请求序列与“网格必须是 TypedArray”断言）。
- `pnpm run build` / `pnpm run typecheck` / `pnpm run check:styles` 全绿。
