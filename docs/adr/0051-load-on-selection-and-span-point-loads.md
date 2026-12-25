# ADR-0051 荷载按当前选择施加、线荷载两端集度与跨内集中力（自动打断）

- 状态：**accepted（2026-11-27，CTO 决策；实现并验收于本分支 `feat-p65-loads`）**
- 日期：2026-11-27
- 影响：
  - `bio-struct-analysis`：`LineLoad.q2`、线荷载 q2 校验
  - `bio-struct-model`：派生写 IR `ramp`、`StructModelStore.splitMember`
  - `bio-plugin-struct-workbench`：`/api/struct/loads` 的 `apply` / `apply-span-point`、
    荷载对话框（目标来自选择、叠加 / 覆盖、q1/q2、跨内集中力）、荷载表显示
  - `examples/bio-demo-web`：桥接命令、历史标签、AI 工具 `struct.add_span_point_load`
  - 文档：`docs/ai-tools/loads-cases-combinations.md`
- 关联：ADR-0017（三层数据）、ADR-0020（荷载样式 → 工况 → 组合）、
  ADR-0021（符号约定）、ADR-0024（工况即分析）、ADR-0035（显式编组）、
  ADR-0036（施工阶段）、ADR-0044（AI 工具手册）、ADR-0048（复制 / 阵列的迁移模式）

## 背景

P6 之前，用户施加荷载必须先在对话框的下拉里**再选一次目标构件**：

- 视口 / 树里已经选中了对象，打开荷载对话框还要在下拉里找同一根构件，选中多根
  时根本表达不了"给这 3 根各加一条"；
- 荷载样式（pattern）是进入工况的唯一通道，用户改错了样式只能删了重加——
  没有"覆盖同一目标上的同类荷载"的入口；
- 线荷载契约只有单个 `q`，内核（femrs `setFrameLoad(id, axis, q1, q2)`）早已支持
  三角形 / 梯形，但 BiO 侧没有字段、没有 UI、没有 AI 参数；
- 内核 `frame3d` 没有单元内点荷载，跨中集中力只能让用户自己先"打断构件、
  再在端点加节点荷载"——这是产品缺口，不是内核能一夜补齐的。

P6.5 / P6.6 设计文档（`docs/p6.5-load-on-selection.md` / `docs/p6.6-span-point-load.md`）
给出了目标与验收。本 ADR 记录落到契约与分层上的决定。

## 决策

### D1 目标来自**选择快照**，不来自对话框下拉

- 打开对话框时对 `store.selectionSet`（members / nodes）取**快照**；之后视口选择
  变化不影响本次（"填表期间点了一下画布把目标换掉"是最难解释的一类 bug）。
- 目标解析按荷载类型进行：框架 → 线 / 温度 / 应变 / 强制位移 / 结点荷载（端部）；
  面 → 面荷载 / 面温度 / 面压力；节点 → 结点荷载 / 强制位移（按坐标簇解析规范
  锚点）；体块 → 均匀温度 / 面压力。不兼容对象跳过并**计数说明**。
- 节点目标不再由客户端选 member+end：客户端只送**坐标**，服务端按
  `nodeKey` 解析规范锚点（最低构件 id、i 优先），与 `NodalLoad` 的既有文档约定
  同一套规则。响应 `notes` 说明"该节点有 N 个构件端，荷载锚在构件 #x 的 i/j 端"。
- 孤立节点（`isolatedNodes`）不进分析 IR，**显式拒绝**并说明原因，不给假入口。
- AI 没有 UI 选择上下文：`struct.add_load` 保持显式 `member` 参数（不强制改成
  选择式）；跨内集中力另给 `struct.add_span_point_load`。

### D2 施加模式：**叠加（默认）/ 覆盖**

- `replace` 的删除范围是**同一 pattern、同一 load kind、同一目标对象**上的既有
  条目（结点荷载按解析后的锚点）。别的样式、别的类型、别的目标一律不动。
- 一条命令 = 一步撤销：删除与新增在同一个 `store.transaction` 里提交；写前用
  `validateProjectDocument` 比较"本次编辑新增的 error"，失败整体回滚。
- 响应 `{ ok, mode, applied, replaced, skipped, notes }`：界面能如实显示
  "覆盖 2 条并施加 3 个"，而不是只说"成功"。

### D3 线荷载：`q` 是 i 端集度，可选 `q2` 是 j 端集度

```ts
interface LineLoad {
  readonly kind: 'line'
  readonly member: number
  readonly direction: LoadDirection
  readonly q: number   // i 端（q1 的兼容别名）
  readonly q2?: number // j 端；缺省 = 均布
}
```

- **不把 `q` 改名为 `q1`**：旧文档 / 旧 IR / 旧哈希都按 `q` 读；改名必须迁移，
  迁移会让所有已算结果过期，代价不该由一次"纯改名"的 API 演进承担。
- 派生：`q2 === undefined` 走既有均布路径（IR 形状、哈希、结果**逐位不变**）；
  `q2 === q` 也按均布（不写 `ramp`，两种等价输入得到同一份 IR）；`q2 ≠ q` 时
  `components[i] = q×factor`、`ramp[i] = q2×factor`，适配层调用
  `setFrameLoad(id, axis, q1, q2)` 的梯形闭式。
- 方向仍只允许 `local-y` / `local-z`（全局方向与局部 x 继续显式拒绝）。
- 校验：`q2` 必须有限，两端不能同时为 0（`line-load-empty`）。

### D4 跨内集中力：`splitMember` + 结点荷载，同一事务

内核点荷载（一致节点荷载闭式）后置为 P5.4；本期用**产品变通**：

- `splitMember(memberId, at)`：原 id 保留 i..split，新 id 取 split..j；线性插值、
  `beta` 两段相同；截面 / 材料 / 面行为相同；端部释放与偏心留外侧，打断处刚接、
  无偏心；塑性铰同样按端保留。
- 引用迁移：原 **j 端**的支座 / 结点荷载 / 强制位移 / 时程荷载改锚第二段 j 端；
  i 端不动；线荷载按位置线性拆分（均布保持、三角形 / 梯形保持）；温度 / 应变
  两段同值；编组两段都保留；施工阶段 `activates` / `deactivates` 里的原 id 换成
  `[原 id, 新 id]`。
- 拒绝（整批、不部分写入）：非框架、变截面 `taper`、`segments > 1`、`at` 越界或
  与端点落在结点容差内。
- `apply-span-point`：位置在端点（容差内）→ 不打断、端部节点荷载；位置已有节点
  → **复用**该节点（并在响应 notes 说明"该位置不是目标构件端部"）；否则
  `splitMember`。打断 + 荷载在同一 `store.transaction`，一步撤销。
- **只支持叠加**：既有结点荷载没有 id，无法稳健识别"上一次的跨内集中力"，
  覆盖会删掉用户在同一节点上手加的其它分量。

### D5 分层落点

| 层 | 内容 |
|---|---|
| 契约（analysis） | `LineLoad.q2`、线荷载 q2 校验；不做任何 UI / 推导 |
| 存储 / 派生（model） | `splitMember`（文档变换，一条命令）、`appendLineLoad` 写 `ramp` |
| 服务（workbench / server） | `POST /api/struct/loads` 的 `apply` / `apply-span-point`；锁定 422、求解中拒绝、历史一步 |
| UI（workbench client） | 目标快照摘要、叠加 / 覆盖、q1/q2 + 快捷形状 + 合力、跨内集中力预览 |
| AI（bio-demo-web） | `struct.add_load`（q1/q2）、`struct.add_span_point_load`（自动打断说明） |

## 理由

1. **选择即目标**符合用户心智（选中 → 施加），也避免"对话框的目标下拉与视口选择
   两个真相"。快照让"填表期间改选择"不产生隐蔽的目标漂移。
2. **服务端解析节点锚点**：坐标簇的规范化规则（最低构件 id、i 优先）已经在
   `NodalLoad` 文档注释与校验器里定义；放到客户端会再出现第二套规则。
3. **`q` + 可选 `q2`** 是唯一能做到"旧模型逐位不变"的字段设计；`ramp` 是 IR
   已有的表达能力（虚面导荷已用），不需要扩 IR。
4. **自动打断 + 结点荷载** 在不改内核的前提下给出可求解的跨内集中力，且
   `splitMember` 是通用能力（未来的"打断"命令可直接复用），不是一次性 hack。
5. **覆盖范围收窄到同 pattern / 同 kind / 同目标**：这是用户能解释的语义；
   扩大到"同目标的所有荷载"会静默删掉别的工况贡献。

## 被否方案

| 方案 | 否掉的理由 |
|---|---|
| 把 `q` 改名 `q1` 并迁移 | 契约演进成本落在所有旧文档上（结果全部过期），换不来语义收益 |
| 客户端解析节点锚点后送 member+end | 两套规范化规则必然分叉（视口选择与文档校验不一致） |
| 覆盖 = 删除目标上所有荷载 | 会删掉其它 kinetics / 工况的贡献，用户无法从预览看出 |
| 跨内集中力直接写"单元内点荷载" | 内核没有该入口；等 P5.4，届时可换实现而保留 API/UI 形态 |
| 跨内集中力支持覆盖 | 结点荷载没有 id，识别"同类跨内荷载"不可靠；宁可显式只支持叠加 |
| 在 `LineLoad` 里加 `shape: 'uniform' \| 'triangle' \| 'trapezoid'` | 形状完全由两端集度决定，再加枚举会出现"`shape: triangle` 而两端相等"的矛盾文档 |

## 后果

- 旧文档 / 旧模型：`LineLoad` 无 `q2`、IR 无 `ramp`，派生与哈希逐位不变；
  新增字段只在用户显式给出时出现。
- 新 API 是**增量**的：`action:'apply'` / `action:'apply-span-point'` 与既有
  `add` / `update` / `remove` 共用锁定、求解互斥、历史记账与撤销栈。
- 锁定响应由 409 调整为 **422**（与 P6.5 / P6.6 设计文档一致），错误码仍是
  `model-locked`，客户端按状态码/错误码均可识别。
- 跨内集中力的结果仍是**线性 frame3d + 节点荷载**，没有"单元内点荷载"的闭式
  精度优势；这是已裁决的产品变通（内核任务 P5.4 后续跟进）。
- 变截面 / 细分构件不能在跨内打断：用户需要先改回常截面 / `segments=1`；
  这是显式拒绝，不是静默降级。
- AI 工具表 28 → 29；`docs/ai-tools/*` 与 `pnpm check:ai-tools` 同步更新。

## 不做

- 内核点荷载闭式（P5.4 后续）；
- 跨内集中力的覆盖模式；
- 跨内集中力多荷载自动合并；
- 变截面 / `segments > 1` 构件的打断；
- 全局方向线荷载。

## 关联

- 设计文档：[P6.5](../archive/deliveries/p6.5-load-on-selection.md)、[P6.6](../archive/deliveries/p6.6-span-point-load.md)
- 交付说明：[p6.5-p6.6-loads-delivery.md](../archive/deliveries/p6.5-p6.6-loads-delivery.md)
- 验收：`docs/ui-mockups/real/p135-acceptance.mjs`（38/38）、
  `p136-acceptance.mjs`（37/37）
