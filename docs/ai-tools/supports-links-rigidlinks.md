# 支座、连接与刚性连接：自由度掩码与实体边界

> 支座锚在构件端，Link 是两点弹簧，刚性连接是两点 MPC；三类边界条件与节点都有 AI 增改删工具，先查引用再写，一次调用一步 undo。

## 1. 支座 Support

- **锚在构件端**（member + end），不锚裸坐标；构件移动后支座随端点移动，不会悬空。
- `preset` 是工程意图（fixed/pinned/roller/spring/one-way/custom…）；`fixed` 是 6 位掩码，位序 `uX,uY,uZ,θX,θY,θZ`（bit0=uX … bit5=θZ），`0b111111` = 固接。
- 掩码缺省时由 `preset` 解析；**给了就必须与 preset 一致**，否则 `support-mask-preset-mismatch`。`custom` 没有默认映射，必须给非空掩码（`support-custom-mask-missing` / `support-custom-empty`）。
- 弹簧支座给 6 个刚度分量（N/m、N·m/rad）；`preset:'spring'` 时必须给，且不能与固定掩码冲突（`support-springs-conflict`）。
- **沉降是模型级基线**：所有工况共用；要按工况指定位移请用荷载里的强制位移，工况值**覆盖**模型级沉降（不是相加）。向下沉降写负值（全局 Z 向上）。
- 局部轴 `axes`：三行必须是右手单位正交基，分别报 `support-axes-*`；纯板/纯膜与用户局部轴互斥（`support-axes-plate-membrane-unsupported`，内核自动局部基）。
- 预设只表达掩码，不是非线性接触；`one-way` 也只是竖向约束掩码。

## 2. 连接 Link（两点线性弹簧）

- 两端是**坐标对**（不挂构件），按 1e-6 m 与既有节点合并；顺序有意义：内核 `Δ = u₂ − u₁`。
- 6 个**全局坐标**对角刚度（N/m / N·m/rad），`0` 表示该分量不连接，不是无穷大；全 0 报 `link-stiffness-all-zero`。
- 不承受任何分布荷载；不能模拟只压/只拉、摩擦、滞回；无质量、不产生自重。
- 大刚度冒充刚接会恶化条件数：与相邻构件刚度级差建议不超过 3 个数量级；真正刚接请共用节点或刚性连接。
- 两端落在同一个节点时是自连接（`link-self-connection`），刚度贡献为零。
- 连接参与编组，但**不参与施工阶段**（阶段只激活构件）。

## 3. 刚性连接 RigidLink（MPC）

- 两端坐标：`positions[0]` = master，`positions[1]` = slave（slave 自由度 = master 同名自由度）。
- 6 位掩码同支座位序；**省略时**：任一端落在体块上 → 3 个平动（`0b111`），否则 6 个自由度。
- **实体-框架只能平动**：实体没有转动刚度，掩码含转动位不传弯矩，文档校验给 warning `rigid-link-solid-rotation-not-transferred`。
- 两坐标落在同一节点是自连接（`rigid-link-self-connection`）；两端不落在已派生节点上报 `rigid-link-anchor-missing`。
- 框架-实体平动刚接需要两个节点：让框架端点与实体顶点**错开大于 1e-6 m**（如 1 mm），再用刚性连接绑定。
- MPC 只支持线性静力类路径；非线性/模态/屈曲/时程/阶段会显式拒绝（`rigid-link-analysis-unsupported`）。

## 4. AI 工具面：节点、支座、Link、刚性连接都能写

所有写工具都是 `reversible`：一条调用 = 恰好一步历史，失败（校验拒绝 / 引用保护 /
锁定）不改文档、不占撤销步；成功摘要返回实体 `id`（节点返回 `index`）与
派生 warning。**先读再写**：坐标用 `struct.list_joints` 查，id 用
`struct.get_document` 查，不要猜。

### 4.1 节点（joint）

| 工具 | 行为 |
|---|---|
| `struct.add_joint` | 新建**孤立节点**（点画锚点，坐标即身份）；重复坐标 / 与构件端点重合会被拒绝。返回 `isolatedNodes` 下标。节点不参与派生、不能直接加支座/荷载，后续可从它画构件。 |
| `struct.delete_joint` | 按**坐标**删除坐标簇（先 `struct.list_joints` 查准）。只删孤立节点，**不会**删构件端点；仍被构件 / Link / 刚性连接 / 编组节点引用时整条拒绝并列出引用方，先解除引用再删。 |

节点没有 id：`move_joint` / `delete_joint` / `add_joint` 全部按坐标或下标操作，
不要臆造“节点 id”。删除后撤销会把节点插回原下标（列表顺序对用户可见）。

### 4.2 支座 Support

| 工具 | 行为 |
|---|---|
| `struct.add_support` | 在**构件端**（`member` + `end`）新建支座；锚点是构件端点，不是结点 id。 |
| `struct.update_support` | **补丁式**改 preset / fixed / springs / settlement / axes；省略的键不动。 |
| `struct.delete_support` | 按 id 删除；支座不被其它实体引用，无级联。 |

- `preset` 与 `fixed` 是两套真相：掩码省略时由 preset 解析；**给了就必须与 preset
  一致**（`custom` 例外，必须显式给非空组合）。`preset:'spring'` 必须给 6 个刚度。
- 弹簧刚度 6 个分量：前 3 个 N/m、后 3 个 N·m/rad；**0 = 该分量不约束**，不是无穷大。
- `settlement` 是**模型级沉降/偏置**（m、rad）：所有工况共用，工况里的强制位移
  **覆盖**它（不是相加）；向下沉降写负值（全局 Z 向上）。
- 局部轴 `axes` 三行必须是右手单位正交基；给出后掩码/弹簧/沉降的分量含义都变成
  该局部系。
- **换锚点不在 update 能力内**：`member` / `end` 不可改；要换请删除后按新端点重建。
- 用 `clear:["springs"]` / `clear:["settlement"]` / `clear:["axes"]` / `clear:["fixed"]`
  清除可选字段（工具 schema 表达不了 `null`）；同一字段同时出现在 patch 与 clear 会拒绝。

### 4.3 连接 Link（两点线性弹簧）

| 工具 | 行为 |
|---|---|
| `struct.add_link` | 两个坐标（米）+ 6 个**全局坐标**对角刚度；坐标按 1e-6 m 与既有节点合并。 |
| `struct.update_link` | 补丁式改 name / positions / stiffness；`clear:["name"]` 清名称。 |
| `struct.delete_link` | 按 id 删除；不被其它实体引用，无级联。 |

- 刚度 0 = 该分量不连接；六个全 0 拒绝（`link-stiffness-all-zero`），负值拒绝。
- 端点悬空时文档仍自洽，但成功响应带 `warnings`（`link-dangling-endpoint`）——
  **当场转告用户**，不要等求解报 `MATRIX_SINGULAR`。
- 两端落在同一节点是自连接（`link-self-connection`，刚度贡献为零）；不能模拟
  只压/只拉、摩擦、滞回；无质量、不产生自重；不参与施工阶段。

### 4.4 刚性连接 RigidLink（MPC）

| 工具 | 行为 |
|---|---|
| `struct.add_rigid_link` | 两端坐标 `[master, slave]` + 6 位 `dofs` 掩码；省略 = 自动（实体端→3 平动，否则 6 自由度）。 |
| `struct.update_rigid_link` | 补丁式改 name / positions / dofs；`clear:["dofs"]` 回到自动。 |
| `struct.delete_rigid_link` | 按 id 删除；不被其它实体引用，无级联。 |

- 两端必须落在**已派生节点**（构件端点 / 体块顶点 / Link 端点），否则文档校验报
  `rigid-link-anchor-missing`；两端同节点是自连接，直接拒绝。
- 实体-框架只能平动：实体没有转动刚度，掩码含转动位不传弯矩（warning
  `rigid-link-solid-rotation-not-transferred`）。要做“错开两节点”的刚接，间距必须
  大于结点容差（如 1 mm）。
- MPC 只支持线性静力类路径；非线性/模态/屈曲/时程/阶段会显式拒绝。

## 5. 引用保护与失败修法

- **删除节点前**：`struct.list_joints` 看 `members` / `links` / `rigidLinks` /
  `isolatedNodes` 引用；有引用时 `struct.delete_joint` 会点名引用方。按依赖顺序删：
  先删 Link / 刚性连接，再移动或删除构件，最后删节点。
- **删除支座/Link/刚性连接前**：用一个只读工具确认 id 还在（`struct.get_document`），
  不要根据上一次响应缓存 id；删除未知 id 返回领域错误、不改文档。
- **失败不要连续重试同一个坏调用**：读 `{ ok:false, error }` 里的字段级原因，修正后
  再试；同一个坏参数重试三次不会变好。
- 支座预设与掩码、Link 刚度、刚性连接自连接这类错误都是**领域拒绝**：文档与撤销栈
  都没有变化，不需要“先撤销再修”。

## 6. 锁定与求解进行中

- 模型锁定期间：几何移动返回 422 `model-locked`（与 groups/dxf-apply 同约定）；
  构件 / 支座 / 连接 / 节点写工具一律被拒绝；只读与求解不受影响。
- 求解进行中写操作被拒绝（`solve-in-progress`）；不要反复重试，先等求解结束或停止求解。
- 解锁路径：工作台锁定按钮或 `POST /api/struct/lock`；AI 无解锁工具，只能提示用户。

## 相关工具（真实名）

`struct.get_document`、`struct.list_joints`、`struct.get_member`、`struct.query_result`、`struct.run`、
`struct.add_joint`、`struct.delete_joint`、`struct.move_joint`、
`struct.add_support`、`struct.update_support`、`struct.delete_support`、
`struct.add_link`、`struct.update_link`、`struct.delete_link`、
`struct.add_rigid_link`、`struct.update_rigid_link`、`struct.delete_rigid_link`、
`struct.undo`、`struct.redo`
