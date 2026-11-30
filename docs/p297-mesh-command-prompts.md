# P297 剩余网格命令：Rhino 式命令行逐步提示

> 状态：**完成（2026-12-01）**。布尔 / 减面 / 重网格 / 四边重网格 / 导入 / 导出 /
> 修复 / 焊接 / 拆分 / 补洞的主入口从**非模态对话框**或「一次只带一个选项」
> 改为 **dock 命令栏逐步提示 + 可点击 chips + 实时内核预览**，与 P236 绘制、
> P242 选择、P289 曲面命令同一套 Enter / Backspace / Esc 语义。
> 旧对话框函数保留导出，作为 legacy 入口（验收/调试用）。
> 关联：[p246](p246-mesh-weld.md)、[p248](p248-mesh-smooth.md)、
> [p250](p250-mesh-boolean.md)、[p288](p288-quadremesh-product.md)、
> [p289](p289-surface-command-prompts.md)、[p292](p292-curve-controlpoints-rhino.md)、
> [p295](p295-curve-performance.md)。

## 1. 为什么要改

P246/P248/P250/P288 已经给网格命令做了「选择 → 预览 → apply/cancel」，但参数
入口仍不统一：

1. 布尔/减面/重网格/四边重网格/导出是**非模态对话框填表**；与 P289 之后的曲面
   命令（命令栏逐步问）割裂，Esc/Enter/Backspace 在两类命令里表现不同。
2. P288 的四边重网格虽然已经是「预览 → 应用」，但目标边长/面数仍要在对话框里填。
3. 修复、焊接、拆分、补洞的选项只能靠 `mesh.weld angle 30` 这类**一次一个**
   命令行动词；没有“命令启动 → 逐步问”的入口，也没有 Input 中预览。
4. 导入/导出没有命令行格式/文件名选项；导出文件名只能接受内核返回值。

P297 的取舍：**命令行提示是主入口**；旧对话框保留函数与 legacy 钩子，不删能力。

## 2. 交互模型

### 2.1 启动

- 功能区「网格」页的命令：`cad3d.geo.mesh-boolean|simplify|remesh|quadremesh|
  repair|weld|unweld|fill-holes|import|export`。
- 有预选且选择合法 → 直接进入参数步骤；没有预选 → 先走 C0/C2 的
  `awaitSelection`（Enter 完成、Esc 零写入），选择完成后再进入参数提示。
- 拆分（`unweld`）保留 C3 契约：功能区入口先进入「网格边」子对象选择；
  **逐步提示入口是 `mesh.unweld prompt`**（按角/按边在提示行里选）。
- 命令栏也提供显式入口：`mesh.<family> prompt`（`interactive` / `step` 别名）。
  例如 `mesh.repair prompt`、`mesh.quadremesh prompt`。
- 选择结构满足但几何/对象不合法（布尔不是 2 个网格、拆分按边但没选边等）：
  会话照开，提示行原地写原因；「重新选择」清空选择并重跑命令。

### 2.2 步骤表

| 命令 | 参数步骤（顺序即提问顺序） | 默认值 |
|---|---|---|
| `mesh.boolean` | ① 布尔运算 ② KeepInput | `union`；保留输入 Yes |
| `mesh.simplify` | ① 减面百分比（5–95） | 50% |
| `mesh.remesh` | ① 目标边长（m，留空=自动） | 当前网格平均边长 |
| `mesh.quadremesh` | ① 目标边长（m，必填）② 目标面数提示（可留空） | 表面积估算（约 1000 quad，包围盒夹住） |
| `mesh.repair` | 无：直接确认（三个开关在提示行/键入） | Weld / RemoveDegenerate / UnifyNormals 全开 |
| `mesh.weld` | ① 焊接角度（0–180°） | 180° |
| `mesh.unweld` | ① 方式（按角 / 按边）② 二面角阈值（仅按角） | 按角 30° |
| `mesh.fillHoles` | ① 最大边界环边数（3–4096） | 64 |
| `mesh.import` | ① 格式（auto/obj/stl/ply）② 文件选择 | auto（按扩展名） |
| `mesh.export` | ① 格式 ② 下载文件名（可留空=内核默认） | obj；内核默认名 |

参数之外的非步骤选项在提示行里**随时**可点/可键入，不占步骤：

| 命令 | 选项 | 说明 |
|---|---|---|
| boolean | KeepInput | Yes = 结果新建、输入保留；No = 同一脚本事务里创建结果并删除 a/b（仍一条 undo） |
| remesh | `iterations 1-100`、`boundary on\|off`、`project on\|off` | 透传内核 `targetEdgeLength/iterations/preserveBoundary/projectToSurface` |
| repair | `weld` / `degenerate` / `normals` on\|off | 见 §4 |
| quadremesh | 目标面数提示 | 只作对照，不参与规划、不承诺面数 |
| weld | `angle <0-180>` | 与步骤 ① 同义 |
| fillHoles | `max <3-4096>` | 与步骤 ① 同义 |
| unweld | `mode angle\|edges` | 与步骤 ① 同义 |
| export | `format obj\|stl\|ply`、`path <name>` | `path` 只取文件名（下载目录由浏览器决定） |
| import | `format auto\|obj\|stl\|ply` | 指定后校验所选文件扩展名；不匹配原地报错 |

### 2.3 键盘 / chips

| 输入 | 行为 |
|---|---|
| `Enter`（参数步骤） | 接受当前值（默认或已键入）并前进 |
| `Enter`（确认态，有预览） | 应用 → 一条 undo |
| `Enter`（四边重网格确认态） | 应用；质量报告已在提示行 |
| `Enter`（修复无变化） | 结束会话，不写文档 |
| `Backspace` | 回退上一个参数步骤（确认态回到最后一步）；第一步再退只提示 |
| `Esc` / `x` / `取消` | 取消：丢弃预览、清提示、零写入 |
| 非法数字/选项 | 原地报错，会话不关、不推进、不请求内核 |
| 已注册命令名 | 静默结束本会话，交回 dock 执行该命令 |
| `?` | 当前步骤/hint 与可用选项 |

提示行同时给可点击 chips：步骤选项（并集/差集/交集、保留/删除输入、按角/按边、
格式）、常用数值（25/50/75/90%、30/60/90/180°、16/64/256/1024 边）、
修复三开关、`应用 Enter`、`取消 Esc`。

### 2.4 输入中预览

dock 的 `onInput` 逐字符回调把**临时值**交给预览：键入 `30` 时减面预览立刻
按 30% 重算，但步骤不推进；按 Enter 才生效。非法/清空输入回落到已生效值，
不会把预览闪没。

## 3. 写入口径

- 预览：内核临时结果 → 读回几何 → 只登记 `pendingEdit`，不写文档。
- 应用：`applyEdit` 一次写入；布尔 KeepInput=No 也用**一条脚本事务**
  （create + delete）保证一条 undo。
- 预览后输入几何被别处改过：`applyEdit` 按定义签名复核，拒绝把过期结果
  覆盖到新几何（拒绝原文由会话显示）。
- 导入：`/api/mesh/import` → 读回 → 一次 `create`（一条 undo）。
- 导出：只读文档，不占 undo；字节来自内核 `/api/mesh/export`。
- 失败（参数、内核 400/422/503、应用失败）零写入，会话保持，可改参数重试；
  Esc 是唯一“丢弃”出口。
- 会话期间改选/撤销：按当前选择重新复核；选择不再合法 → 进「选择不可用」态，
  清 pending 预览，但**不自动写文档**。

## 4. 修复的三开关（如实）

内核 v1 的 `/api/mesh/repair` 是固定流水线（焊接 → 去退化 → 统一朝向 → 压缩
顶点），**没有按步开关**。P297 没有造三个假开关：

- **三项全开**（默认）→ 直接调内核 `repair`，与旧「修复网格」入口同一语义；
- **只选其中几项** → 按 焊接 → 去退化 → 统一朝向 的顺序串接**真实**端点
  `/api/mesh/weld`、`/api/mesh/cleanup`、`/api/mesh/normals`；中间结果用完即
  dispose；
- **三项全关** → 明确拒绝「至少选择一项修复」，不产生预览、零写入。

因此修复提示行不提供角度：角度是 `mesh.weld` 的契约；`repair` 的焊接步沿用
内核固定流水线的默认。要按角度焊接请用「焊接」命令。

## 5. 选项支持表（如实）

| 需求里的选项 | 状态 | 说明 |
|---|---|---|
| 布尔 union/difference/intersection | ✅ | 两组选择顺序 = a/b；差集 a − b |
| 布尔 KeepInput=Yes/No | ✅ | 客户端写入策略；No 时 create+delete 一条 undo |
| 减面 Percent=5–95 | ✅ | 客户端换算 `targetRatio = percent/100`；内核范围 (0,1] |
| 重网格 TargetEdgeLength（默认平均边长） | ✅ | 留空/0 交给内核自动（平均边长） |
| 重网格 iterations / boundary / project | ✅ | 内核 `/api/mesh/remesh` 已支持，作为提示行选项 |
| 四边重网格 TargetEdgeLength + 面数提示 | ✅ | 面数只对照；质量报告（四边覆盖率/边界/偏差/耗时） |
| 网格导入格式/路径 | 部分 ✅ | 格式 auto/obj/stl/ply + 文件选择；**浏览器不能按本地路径读文件**，`path` 明确拒绝并指向文件选择 |
| 网格导出格式/路径 | 部分 ✅ | 格式 obj/stl/ply；`path` 只作为下载**文件名**，目录由浏览器决定（不写到任意本地路径） |
| 修复 Weld / RemoveDegenerate / UnifyNormals | ✅ | 全开走内核 repair；子集串接 weld/cleanup/normals；全关明确拒绝 |
| 焊接角度 | ✅ | (0, 180]；180 = 合并全部重合点 |
| 拆分为按角/按边 | ✅ | 按角阈值 (0,180]；按边用当前网格边子选择；功能区保留 C3 边选择入口 |
| 补洞最大边数 | ✅ | 3–4096 整数 |
| 拆分按边但没选边 | ✅ 拒绝 | 原地提示“先选中至少一条边” |
| 任意本地路径导入 | ❌ 未支持 | 浏览器安全模型不允许按路径读文件；不做假入口 |
| 修复按角度 | ❌ 未提供 | 内核 repair 无角度参数；用「焊接」命令 |

## 6. 代码地图

| 文件 | 职责 |
|---|---|
| `packages/bio-plugin-cad3d/client/geo-mesh-prompt.js` | **新增**：命令行状态机（步骤表/默认值/纯解析/预览调度/开关/取消/重选），不 import DOM/three |
| `geo-mesh-session.js` | `previewBoolean(...,{keepInput})`、`applyEdit` 布尔删输入、**新增 `previewRepair`**（全开 repair / 子集串接）、`MESH_EDIT_LABELS.repair` |
| `geo-commandoptions.js` | 新增 `mesh.repair` / `mesh.import` / `mesh.export` 族；`mesh.reduce percent`、`mesh.boolean keep`、各编辑族 `prompt` 入口；路径/格式/开关解析 |
| `index.js` | 注入提示会话；命令动作改为 `meshPromptSession.start(...)`；dock `beforeSubmit/beforeEscape/onBackspace/onInput` 接管；CLI `prompt` / repair / import / export 执行；debug 钩子 `meshPrompt/meshInfo/meshExport/legacyMeshDialog` |
| `geo-dialogs.js` | 旧对话框函数**保留**（legacy），不再被功能区直接调用 |
| `client/test/geo-mesh-prompt.test.js` | **新增** 30 例纯逻辑测试（步骤/默认值/解析/Esc 零写入/预览/导入导出） |
| `docs/ui-mockups/real/p297-acceptance.mjs` | **新增**真机验收（126 断言） |

## 7. 验证

- 真机验收 `docs/ui-mockups/real/p297-acceptance.mjs`：**126 / 126**
  （端口 5315，arch-scheme，真实 quadremesh wasm；0 pageerror / 0 非预期
  console error / 0 原生 dialog）。覆盖：布尔三操作 + KeepInput、减面、
  重网格、四边重网格质量报告 + quad 元数据、导入/导出（含格式不符与 path
  拒绝）、修复三开关与全关拒绝、焊接角度、拆分按角/按边、补洞最大边数、
  Enter 默认、Backspace 回退、Esc 零写入、非法输入原地报错、改选后重新复核、
  一条 undo（每类命令）、预览进视口、所有主入口不弹旧对话框、legacy 对话框
  仍可打开。
- 回归（同一 worktree / 同一份构建，verify log 已更新）：
  - `p281`：**121 / 121**（工具表断言从“恰好 77”改为“≥77”：后续 P289/P292/
    P293/P294 只增工具，原快照已过期；阶段 4 的 15 网格 + 10 SDF 仍在册）；
  - `p288`：**64 / 64**（四边重网格默认入口改为命令行提示，对话框改由
    `legacyMeshDialog('quadremesh')` 驱动，语义断言不变）；
  - `p294`：**62 / 62**；`p289`：**105 / 105**；`p295`：**54 / 54**；
    `p235`：**72 / 72**。
- 单测：`node --test packages/bio-plugin-cad3d/client/test/*.test.js` ——
  **1093 / 1093**（新增 `geo-mesh-prompt.test.js` 30 例）。
- `pnpm run build` / `pnpm run typecheck` / `pnpm run check:styles` /
  `pnpm run check:ai-tools` 全绿。

## 8. 未迁移 / 未支持的网格命令

- 切割 `mesh.split` / 修剪 `mesh.trim` / 合并 `mesh.join` / 提取边线
  `mesh.extract-edges` / 清理 `mesh.cleanup` / 法向 `mesh.normals`：已有
  「选择 → 预览 → apply/cancel」命令行入口，本次未改成逐步骤提示（需求未列）。
- 分析/显示类（曲率/拔模/统计/边分析/显示）只读，本次不动。
- 旧对话框保留为 legacy；不提供“点按钮弹旧对话框”的默认入口，避免两套参数
  入口同时存在。
