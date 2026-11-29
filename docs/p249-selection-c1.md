# P249 命令选择双模式 C1：剩余“有选择才可用”的常用命令迁移

> 状态：**完成**（隔离 / 编组·取消编组·选择同组 / 移到图层 / 移动·旋转·缩放·复制 /
> 镜像·阵列）
> 关联：[p242-command-selection.md](p242-command-selection.md)（C0：会话核心 +
> 删除/隐藏/移动点试点）、[p212-group-views.md](p212-group-views.md)、
> [p200-selection2.md](p200-selection2.md)、[p211-mirror-array.md](p211-mirror-array.md)、
> [p235 底栏 dock](../ui-mockups/real/p235-acceptance.mjs)。
> 后续：C3（[p255-selection-c3.md](p255-selection-c3.md)）把“网格编辑依赖子对象
> 选择”一项收口：子对象/过滤器进入 `awaitSelection`，网格编辑/Trim 命令改为
> 无选择先进入选择阶段；C4（[p256-selection-c4.md](p256-selection-c4.md)）收尾
> 选择阶段本身（Backspace 撤回 / Select 重选 / 非法预选忽略 / Space 重复 /
> 状态栏与历史记录），C1 的“非法预选先报原因”口径不变。
> 验收：`docs/ui-mockups/real/p249-acceptance.mjs`（148/148，0 pageerror /
> 0 非预期 console error / 0 原生 dialog）。

## 1. 本批目标

C0（P242）只把「删除 / 隐藏 / 移动点」从 `enabled()` 里拆出来，并明确“其它
有选择才可用的命令保持旧口径，等各自任务迁移”。C1 收掉剩余**常用**命令：

| 分类 | 命令 | 本批处理 |
|---|---|---|
| 选择全/反/清空 | `cad3d.edit.select-all` / `select-invert` / `select-none` | **保持**（作用于整份文档/当前选择，不是“先选对象再执行”的形态） |
| 隐藏/隔离/显示 | `hide` / `isolate` / `show-all` / `show-selected` | 隐藏 C0 已迁移；本批迁移 `isolate`；`show-all`/`show-selected` **保持**（前置条件是“有隐藏记录”，不是选择） |
| 编组 | `group` / `ungroup` / `select-group` | **迁移** |
| 图层 | `assign-layer` / `layer-new` | 迁移 `assign-layer`；`layer-new` 本来就不需要选择，保持 |
| 变换 | `move` / `rotate` / `scale` / `copy` / `mirror` / `array` | **迁移** |
| 删除 | `delete` | C0 已迁移，本批回归 |

与 C0 完全同一条执行链：功能区与命令行走同一个 `run`，`index.js` 的
`withCommandSelection` 在布局覆盖后、注册前统一包一层。

## 2. selection 元数据（C1 追加 `check`）

C0 的元数据只能表达“类型 / 数量 / 可编辑”。C1 有几条命令的闸门是**对象属性**：

- 「取消编组 / 选择同组」要求选中的对象真的在某个组里；
- 「移动/旋转/缩放/复制/镜像/阵列」不接受注释对象（标注没有自己的可变换几何，
  移动被引用点后自动跟随）。

为此 `normalizeSelectionSpec` 增加可选 `check(state, object)`，返回一句可操作
原因或 `null`：

```js
selection: {
  label: '几何对象',
  min: 1,
  action: '取消编组',
  check: (state, object) =>
    groupNameOf(object) === '' ? `选中的 ${object.id} 不在任何组里；…` : null,
}
```

规范化只接受函数（`null`/字符串/对象一律按“没有 check”处理）；`check` 抛异常
时回落到「选中的 X 无法校验，请重新选择」，不会把会话卡死。判定顺序固定：
存在 → 类型（`kinds`）→ 可见/锁定（`editable`）→ `check`，因此选到隐藏对象
时仍先报“已隐藏”，而不是自定义原因。

## 3. 各命令的 selection 与行为

| 命令 | selection | 无预选 | 预选满足 |
|---|---|---|---|
| `cad3d.edit.isolate` | 任意可编辑对象，≥1 | 进入选择，Enter 后隔离 | 直接隔离（一条 undo） |
| `cad3d.edit.group` | 任意可编辑对象，≥2 | 进入选择；只选 1 个时 Enter 拒绝并留在选择阶段 | 直接开编组对话框 |
| `cad3d.edit.ungroup` | ≥1，`check` 要求在组里 | 进入选择；选到无组对象当场提示重选 | 直接取消编组 |
| `cad3d.edit.select-group` | ≥1，`check` 要求在组里 | 进入选择；完成后选中整组 | 直接选中整组 |
| `cad3d.geo.assign-layer` | 任意可编辑对象，≥1 | 进入选择，Enter 后开移层对话框 | 直接开对话框 |
| `cad3d.edit.move/rotate/scale/copy` | ≥1 可编辑、非标注 | 进入选择，Enter 后开原对话框 | 直接开对话框 |
| `cad3d.edit.mirror/array` | 同变换（镜像/阵列动作名） | 同上 | 同上 |

共同语义（与 C0 一致，本批不改写入路径）：

- **预选优先**：当前选择满足元数据时**不进入选择阶段**，直接调用原
  `run`，与迁移前的行为逐字一致（对话框、校验、提示都不变）。
- **无预选 `awaitSelection`**：点选 / 框选、Shift 加、Ctrl 减、Enter 完成、
  Esc 取消；dock 提示行 + 「完成 Enter / 取消 Esc」chips 复用 P235 `setPrompt`。
- **非法重选**：类型/数量/可编辑/`check` 的失败只更新提示并留在选择阶段，
  已选候选不被吞掉；Enter 是最后一道闸门。
- **Esc 零写入**：取消只恢复进入前的选择，不调原动作；视口焦点与 dock 输入框
  焦点两条路径都覆盖（window 捕获阶段收键，沿用 C0 结论）。
- **一条 undo**：完成时把候选写回 `geoSession` 再执行原动作，写入路径没有第二
  份实现；隔离/编组/变换/移层仍然各自是一条脚本事务 / `updateBatch`。

## 4. 保持原口径的命令（不是遗漏）

- `select-all` / `select-invert`：对象宇宙是整份文档（可见未锁定 + 过滤器），
  与当前选择无关；无选择也可用。
- `select-none`：前置条件就是“当前有选择”，这个判断属于命令语义本身，
  迁到 `awaitSelection` 会变成“先选一批再清空”的荒谬流程。
- `show-all`：前置条件是“文档里有对象级隐藏对象”，与选择无关。
- `show-selected`：被隐藏对象**不可被选择**，所以它恢复的是“最近一次隐藏/隔离
  的对象集合”；选择阶段无法提供这份输入。
- `layer-new`：新建图层不需要对象；它一直在“可用”一侧。

## 5. 顺带修复：`selectGroupReason` 未导入（P212 潜在崩溃）

「选择同组」的动作 `selectSameGroup()` 调用了 `selectGroupReason`，但
`index.js` 从未从 `geo-groups.js` 导入它。P212 验收只覆盖了命令注册/禁用与
编组写入，没有点过「选择同组」的**动作**，因此这个 ReferenceError 一直潜伏。
C1 用选择双模式打通“预选组员 → 选择同组 → 选中整组”后立刻暴露，本批补上导入
并纳入 p249 验收（预选/无预选两条路径都跑）。

## 6. 验收与回归（p249）

`p249-acceptance.mjs`（148 断言，端口 5299，BIO_PROFILE=arch-scheme，
隔离 `/tmp/p249-arch-*`）覆盖：

- 功能区：12 条命令在**无选择**时不禁用（含「新建图层」对照）；「显示全部」
  「显示选中」「清空选择」保持各自禁用原因；全选/反选保持可用；
- 隔离：无预选 → `awaitSelection` + prompt/chips + 零写入；点选 → Enter →
  隔离其余 5 个对象、一条 undo；隔离后「显示选中」可用并恢复全部；预选直接
  隔离、一条 undo；
- 编组：无预选 → 选 1 个 Enter 拒绝（零写入）→ Shift 加选 → Enter →
  原对话框 → 提交 → 两个对象写入组名、一条 undo；预选 ≥2 直接开对话框，
  取消零写入；
- 取消编组/选择同组：预选组员直接执行（取消编组一条 undo + 撤销恢复）；
  预选无组对象 → 进入选择并报「不在任何组里」；重选组员 → Enter → 取消编组；
  选择同组预选/无预选都选整组；
- 变换：移动 无预选 → 选 2 个 → Enter → 对话框 → dx=1 → 两个点写入、
  一条 undo；旋转/缩放/复制/镜像/阵列 无预选各自进入选择并 Esc/x 取消
  （零写入、对象数不变）；预选复制/镜像/阵列直接开对话框、取消零写入；
  预选标注对象 → 进入选择并报「标注对象，不能移动」，Enter 仍拒绝，
  Esc 恢复原标注选择；
- 移到图层：无预选 → 选择 → Enter → 原对话框 → 选「层B」→ layerId 变更、
  一条 undo；预选直接开对话框、取消零写入；
- Esc：视口焦点、dock 焦点两条路径都零写入并恢复进入前选择；
- 0 pageerror / 0 非预期 console error / 0 原生 dialog；文档对象数回到夹具值。

回归：p242 76/76、p232 67/67、p235 81/81、p236 70/70（见各自 verify-log /
本批提交说明）。单测：`geo-command-session` / `geo-commands` /
`geo-edit-commands` / `geo-groups` / `geo-mirror-array` 以及 cad3d 全量 client
测试（0 失败）。

## 7. 未迁移项（仍保持旧 `enabled()` 口径）

这些命令同样“有选择才可用”，但不在本批（各自任务/风险更大）：

- 编辑：`clipboard.copy` / `cut`（清空选择时禁用）；`block.create`（做成块）。
- 曲线编辑：插入/删除节点、曲线偏移/修剪/分割/求交，都以“选中的曲线类型与
  数量”作为前置条件，且需要曲线会话配合。
- 曲面/实体：`surface.sew` / `surface.trim` / `surface.untrim`、Section 等仍以
  B-Rep/曲线选择为前提；`brep-section` 明确要求 1–2 个实体。
  **C2（[p254-selection-c2.md](p254-selection-c2.md)）已迁移 `surface.trim-curve`
  与 `surface.join`。**
- 网格编辑（P240/P246）：Weld/清理/补洞/边界提取都依赖子对象选择。
  **C2 已迁移网格布尔；C3（[p255-selection-c3.md](p255-selection-c3.md)）已把
  其余网格编辑命令的选择与子对象通道接入 awaitSelection。**
- SDF 编辑（P245）：预览/转网格要求先选中 SDF 节点。
- 子对象模式下的面/边选择：C3 已把顶点/边/面拾取接进 `awaitSelection`；
  C2 只额外保证多组推进时命令选择阶段**不清空**已有子选择。

另：P212/P211 的验收脚本里仍有「无选择时命令禁用」的旧断言（行为已被本批
有意改变），需要各自任务刷新；本批不动它们以免掩盖真实差异。

## 8. 限制

- ~~选择阶段仍不支持 Backspace 撤掉最后一个候选（C0 遗留）。~~
  **C4（[p256-selection-c4.md](p256-selection-c4.md)）已补**：视口 / dock 空输入
  Backspace 撤回最后一个候选（对象与子对象通道各自 LIFO），零写入。
- 预选类型非法时进入选择阶段会保留原候选并先报原因；这是有意行为（用户
  可以直接改选，也可以 Esc 回到原选择）。
- 编组/取消编组的 `check` 只看“有没有组名”，不检查组名是否已被其它对象的
  同名组复用——组名语义仍由 `geo-groups.js` 的纯函数决定。
