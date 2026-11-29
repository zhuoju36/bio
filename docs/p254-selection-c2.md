# P254 命令选择双模式 C2：多组 / 有序选择

> 状态：**完成**（布尔第一组/第二组、放样有序截面、拉伸/旋转/扫掠、
> 按曲线修剪两组、连接多曲面，以及子对象选择只读保留）
> 关联：[p242-command-selection.md](p242-command-selection.md)（C0：会话核心 +
> 删除/隐藏/移动点试点）、[p249-selection-c1.md](p249-selection-c1.md)（C1：隔离 /
> 编组 / 变换 / 移层）、[p238-surface-create-ui.md](p238-surface-create-ui.md)、
> [p244-surface-trim.md](p244-surface-trim.md)、[p250-mesh-boolean.md](p250-mesh-boolean.md)。
> 验收：`docs/ui-mockups/real/p254-acceptance.mjs`（**104/104**，0 pageerror /
> 0 非预期 console error / 0 原生 dialog）。
>
> **C3 合并（P255 `7dfb16e6`）**：C2 的 `selectionPlan` 多组/有序能力与 C3 的
> `subObjects` 子对象通道、选择过滤器、`selectInCommand` 同时保留。单步计划
> 仍走 C3 的子对象/对象统一判定，多组计划走 C2 的组判定；网格布尔使用 C2 的
> 两组计划，其余网格编辑命令使用 C3 的单步 `selection`。
>
> **C4 收尾（[p256-selection-c4.md](p256-selection-c4.md)）**：Backspace 撤回
> 最后候选、命令内 Select 重选、非法预选忽略/重选、视口 Space 重复上一命令、
> 状态栏/历史记录选择阶段；并把 C2+C3 的边界写死为“多步计划不启用子对象通道”。
> 多组顺序（布尔 a/b、放样 sections）在撤回/重选/忽略后仍按用户选择先后。

## 1. 本批目标

C0/C1 的 `awaitSelection` 只支持**一组**对象：删除/隐藏/移动/编组/变换/移层
都是“选中一批 → Enter → 执行一次”。C2 把选择扩展成**选择计划**，覆盖
“输入天然是多组/有序”的命令：

| 分类 | 命令 | selection |
|---|---|---|
| 布尔（第一组/第二组） | `cad3d.geo.mesh-boolean` | 两组各恰 1 个网格，互斥；组顺序 = a/b |
| 放样（有序截面） | `cad3d.surface.loft` | 1 组，≥2 条曲线，**选择顺序 = 截面顺序** |
| 拉伸 / 旋转（曲线 + 轴/方向） | `cad3d.surface.extrude` / `.revolve` | 1 组，恰 1 条曲线；轴/方向仍在原对话框 |
| 扫掠（曲线 + 路径） | `cad3d.surface.sweep` | 1 组，恰 2 条曲线（1 开放轨道 + 1 闭合轮廓，顺序保留） |
| 按曲线修剪（曲面 + 切割曲线） | `cad3d.surface.trim-curve` | 2 组：1 个曲面 → ≥1 条闭合切割曲线 |
| 连接（多曲面） | `cad3d.surface.join` | 1 组，≥2 个曲面 |
| 子对象输入 | 所有带 selection 的命令 | 已有的面/边/顶点子选择**只读保留**，不清空 |

与 C0/C1 完全同一条执行链：功能区与命令行走同一个 `run`，`index.js` 的
`withCommandSelection` 在布局覆盖后、注册前统一包一层；完成时仍然只调用一次
原动作，因此“一条 undo”不变。

## 2. selection 从“一组”升级为“选择计划”

`selection` 现在接受三种写法，`normalizeSelectionPlan` 统一归一到 `steps[]`：

```js
// 旧口径（C0/C1）：隐式单步
selection: { label: '点', kinds: ['point'], min: 1, max: 1 }

// C2：数组 = 多组（布尔第一组/第二组）
selection: [
  { label: '网格（第一组）', kinds: ['mesh'], min: 1, max: 1 },
  { label: '网格（第二组）', kinds: ['mesh'], min: 1, max: 1 },
]

// 显式写法（等价）
selection: { steps: [specA, specB] }
```

每个步骤仍是 C0/C1 的 spec（`label / kinds / min / max / action / editable /
check`），并新增可选的 `checkGroup(state, ids)`：类型/数量/可编辑描述不了的
**整组属性**（例如“扫掠必须是 1 条开放 + 1 条闭合”）由命令给一句可操作原因。
畸形输入（空数组 / 半份对象 / 非函数 check）只回落默认值，不抛异常。

判定函数分三层，命令包装、Enter 完成、dock/框选共用同一口径：

- `selectionStepIssue(state, ids, spec)`：一步的数量/类型/可编辑/组级问题；
- `selectionSpecReason`：单步整体判定（C0/C1 文案逐字不变）；
- `selectionPlanReason`：多步整体判定，原因是带 `第 x/y 组：` 前缀的可操作文案。

## 3. 多组交互语义

- **预选优先**：当前选择能按步骤拆成合法的各组 → 不进入选择阶段，直接跑原
  动作（放样/扫掠/修剪/连接仍是原对话框，预选顺序原样保留）。
- **部分预选**：只满足前面几步时，从第一个不满足的步骤开始；已满足的组保留
  为“已确认”，用户不用把已经选好的第一组再选一遍。
- **Enter**：单步 = 完成并执行；多步且不是最后一组 = **确认本组并进入下一组**
  （只改会话选择、不写文档）；最后一组 = 校验所有组 → 按组顺序扁平写回
  `selectedIds` → 调用一次原动作。
- **Esc 回退/取消**：第 2 组起 Esc = 回退上一组（不写文档）；第 1 组 Esc =
  取消整个会话，恢复进入前的选择（零写入）。dock 里 `b/back/上一组` 同义，
  `x/esc/取消` 总是取消整个会话。
- **命令内重新 Select**：点选 / 框选 / Shift 加 / Ctrl 减沿用 C0/C1；推进到
  下一组时清空候选，用户可以重新点选本组。
- **非法重选**：类型/数量/可编辑/组级 `check` 失败只更新提示并留在当前组，
  已选候选不被吞掉；**不同组不能选同一个对象**（当场提示“第 1 组已经选中了
  X；请为两组选择不同对象”），完成时还有一次闸门。
- **预选的拆组规则**：按输入顺序把每个 id 放进第一个“类型允许且未达上限”的
  步骤；组内保序。这样布尔的第 1/2 个网格自然成为第一组/第二组，修剪的
  “曲面 + 切割曲线”按类型落位（切割曲线先选也能落第二组）。哪一步都放不进去
  的 id 不静默丢弃，完成闸门会报原因。
- **一条 undo**：多组只把“选择”分阶段，执行仍是一次原动作；布尔/曲面的
  create、修剪/连接的文档写入没有第二份实现。

## 4. 各命令的 selection 与行为

| 命令 | selection | 无预选 | 预选满足 |
|---|---|---|---|
| `cad3d.geo.mesh-boolean` | 网格第一组 / 第二组各 1 | 选第一组 → Enter → 选第二组 → Enter → 原布尔对话框 | 直接开对话框，a/b = 选择顺序 |
| `cad3d.surface.loft` | 曲线 ≥2（有序） | 依次点选截面 → Enter → 原放样对话框 | 直接开对话框，sections = 预选顺序 |
| `cad3d.surface.extrude` | 曲线恰 1 | 选轮廓 → Enter → 原拉伸对话框（方向/距离） | 直接开对话框 |
| `cad3d.surface.revolve` | 曲线恰 1 | 选轮廓 → Enter → 原旋转对话框（轴/角度） | 直接开对话框 |
| `cad3d.surface.sweep` | 曲线恰 2 | 选轨道+轮廓 → Enter → 原扫掠对话框 | 直接开对话框，rail/profile 按闭合性识别 |
| `cad3d.surface.trim-curve` | 曲面 → 闭合切割曲线 | 选曲面 → Enter → 选切割曲线 → Enter → 原修剪对话框 | 直接开对话框（两组按类型拆，顺序不限） |
| `cad3d.surface.join` | 曲面 ≥2 | 点选/框选多个曲面 → Enter → 原连接对话框 | 直接开对话框 |

“几何合法性”仍由原命令在对话框里内联报错（零写入），例如：

- 拉伸选到开放直线：选择计划只校验“是曲线、恰 1 条”，对话框内联
  “不是闭合曲线”；
- 放样截面点数不一致、扫掠两个闭合曲线、修剪切割曲线不共面：同样在对话框
  内联报错，不写文档。

为什么不在选择阶段就拦这些：p238 的既有口径是“选中了结构上合法的曲线 →
打开对话框 → 表单内联说明具体几何问题”，这样用户能改选/改参数，不会因为
按钮灰掉而不知道差在哪。C2 只把“完全没选/选错类型/数量不对/两组重复”提前到
选择阶段。

## 5. 子对象（面/边/顶点）选择只读保留

`geo-subobject.js` 是独立会话；C2 不改它，只做两件事：

1. `createGeoCommandSelection` 注入 `getSubSelection`，进入会话时快照面/边/
   顶点选择，并在 dock 提示行里显示“保留当前 N 个子对象选择”；
2. `index.js` 的 `geoSession` 订阅原来会在 `selectedIds` 变化时清掉“拥有网格
   未被选中”的子选择。命令选择阶段推进到下一组时会临时清空/改写选择，这不是
   用户放弃子对象，因此 **会话进行中跳过这次清理**；会话结束/取消后选择恢复，
   下一次真实选择变化仍走同一套清理。

这样“先进入边子对象模式选几条边，再启动需要多选的命令”不会在推进组时把边
选择抹掉，命令完成后 `collectMeshEditTarget(subSelection...)` 仍拿到同一份输入。

## 6. 验收与回归（p254）

`p254-acceptance.mjs`（104 断言，端口 5303，BIO_PROFILE=arch-scheme，隔离
`/tmp/p254-arch-*`）覆盖：

- 功能区：7 条迁移命令在无选择时不禁用；planar 保持“先选中曲线”的旧口径；
- 布尔：2 组计划、第一组 Enter 只推进不执行、第二组 chips 变“回退 Esc”、
  对话框 a/b = 组顺序、预选 2 个网格直接开对话框且保留预选顺序；
  第二组重复选第一组对象当场拒绝；Esc 回退 → 再 Esc 取消零写入；
  执行 union 创建 1 个结果、输入保留、一条 undo；
- 放样：无预选按点选顺序；对话框与 sections 都保留顺序；预选反向 B,A 也按
  预选顺序写入；两条路径各一条 undo；
- 拉伸：无预选先选轮廓；点选点对象被拒绝且不吞候选；重选曲线后开原对话框，
  profile 正确、一条 undo；旋转预选直接开对话框；无预选 Enter 后开轴/角度框；
- 扫掠：无预选选轨道+轮廓（顺序保留），生成 sweep-surface，rail/profile 正确、
  一条 undo；
- 按曲线修剪：两组计划（曲面 → 切割曲线）、第一组 Enter 推进、第二组 Enter
  开原对话框；trimmed-surface 的 source/cutters/keep 正确、一条 undo；
  预选“切割曲线 + 曲面”逆序也直接开对话框；Esc 回退/取消；
- 连接：无预选点多曲面 → Enter → joined-surface，sources 保留两个来源、
  一条 undo；
- 子对象：网格边子选择在第二组选择/完成/Esc 取消后仍保留，并仍能整理成
  编辑输入；
- 0 pageerror / 0 非预期 console error / 0 原生 dialog；对象数与历史深度回到
  夹具值；截图 4 张。

回归（均 0 失败）：

- p242 76/76、p249 148/148、p255（C3）61/61、p238 91/91、p244 **56/56**。
- p244 的两条断言按 C2 的有意行为更新：按曲线修剪无选择时按钮不再禁用
  （启动进入 awaitSelection）；开放切割曲线不再让按钮灰掉，由选择计划/对话框
  给原因。其余 p244 断言（对话框、source/cutters/keep、Join、Sew、untrim、
  一条 undo、失败零写入）不变。
- 单测：`geo-command-session`（C0/C1 15 条不变）+ 新增
  `geo-command-session-c2` 12 条 + `geo-commands` / `geo-surface-commands` /
  `geo-surface-create` 更新；合并 C3 后 cad3d 全量 client 测试 810/810。

## 7. 未迁移项（仍保持旧 `enabled()` 口径）

以下命令同样“有选择才可用”，但不在 C2（各自输入形态不同/风险更大）：

- **按曲线创建曲面**：`planar` / `patch` 仍未迁移。planar 仍要求先选 1 条
  闭合平面曲线；patch 仍要求先按环顺序选 2–4 条边界。p238 对 planar 的
  “无选择禁用”断言因此保持不变。
- **曲面临时结果**：`surface.sew` / `surface.trim`（内核 B-rep 结果，不写文档）、
  `surface.untrim`（要求 1 个 trimmed-surface）仍按选择禁用。
- **网格编辑**：C3 已把 `mesh.split/trim/join/simplify/remesh/repair/weld/
  unweld/cleanup/normals/fill-holes/boundary/extract-edges/measure/分析/显示`
  等命令的选择移出 `enabled()`；C2 只额外把**网格布尔**改成两组计划。两者在
  同一条 `withCommandSelection` 链上共存。
- **删除子对象**：C3 让「删除」在子对象模式有候选时删网格顶点/边/面；C2 的
  `selectionPlan` 不改这条路径，只保留“命令阶段不清子选择”的兼容。
- **曲线编辑**：偏移/修剪/分割/求交/连接/投影/权重/节点编辑仍以“选中的曲线
  类型与数量”为前置条件。
- **剪贴板 / 块**：`clipboard.copy/cut`、`block.create` 等仍按选择禁用。
- **B-rep 实体命令**：`brep.fillet/chamfer/shell/offset/thicken/section` 使用
  实体会话的 `bodyIds`/`faceIds`，不是 `geoSession.selectedIds`；C3/C2 都不改
  这套选择口径（`brep.shell` 的 Alt 拾取面仍可用）。
- **SDF**：预览/转网格仍要求先选中 SDF 节点。
- **子对象拾取**：C3 已把顶点/边/面拾取接进 `awaitSelection`；C2 只需保证
  多组推进时不把子选择清掉（合并后由 C3 子对象通道 + C2 的会话期清理豁免
  共同保证）。
- ~~选择阶段仍不支持 Backspace 撤掉最后一个候选（C0 遗留）。~~
  **C4（[p256-selection-c4.md](p256-selection-c4.md)）已补**：多组时 Backspace
  只撤当前组候选，已确认的前组与组顺序不变。

## 8. 限制

- 多组的“拆组”是确定性贪心：按输入顺序放进第一个类型允许且未满的组。对
  布尔/修剪这种组间类型不同或各 1 个的场景是稳定的；若未来出现“两组同类型且
  可多选”的命令，需要显式的组切换按键（当前仍没有；C4 只补了“本组重选
  Select”与 Esc 回退上一组，没有“直接跳到第 1 组”）。
- 组内顺序 = 点选/框选/预选顺序；框选的顺序来自视口返回的文档顺序，不是用户
  拖框的顺序。
- 布尔只迁移了**网格**布尔；仓库目前没有实体 B-rep 布尔命令，因此没有“实体
  布尔第一组/第二组”可迁移。
- 推进到下一组时会清空视口对象选择（避免上一组高亮被误认为本组候选）；子对象
  选择按第 5 节保留。

## 9. 提交

1. `feat(cad3d)：选择计划支持多组/有序与子对象保留（P254）`（会话核心 +
   index 接线 + 网格布尔/曲面创建/修剪/连接迁移）
2. `test(p254)：多组/有序选择单测与真机验收 104/104`（单测 + 验收脚本 +
   p244 两条断言按 C2 更新 + 回归日志）
3. `docs(p254)：选择双模式 C2 交付说明与未迁移清单`
