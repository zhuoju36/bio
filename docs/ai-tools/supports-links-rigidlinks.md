# 支座、连接与刚性连接：自由度掩码与实体边界

> 支座锚在构件端，Link 是两点弹簧，刚性连接是两点 MPC；当前 AI 工具面只读不写，编辑在工作台/HTTP。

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

## 4. AI 工具面的边界

- 当前**没有**支座/Link/刚性连接的编辑工具；`struct.get_document` 的 `include:['supports']` 给支座汇总，`struct.list_joints` 给锚在节点上的支座。
- 连接与刚性连接可从 `struct.get_member` 的引用信息、`struct.list_joints` 的节点引用间接确认；编辑请走工作台或 HTTP 端点。
- 用户问“为什么这个节点有支座”时，看 `struct.list_joints` 的支座锚点，而不是只看坐标。

## 5. 锁定与求解进行中

- 模型锁定期间：几何移动返回 422 `model-locked`（与 groups/dxf-apply 同约定）；构件 create/update/remove 保持 409；只读与求解不受影响。
- 求解进行中写操作被拒绝（`solve-in-progress`）；不要反复重试，先等求解结束或停止求解。
- 解锁路径：工作台锁定按钮或 `POST /api/struct/lock`；AI 无解锁工具，只能提示用户。

## 相关工具（真实名）

`struct.get_document`、`struct.list_joints`、`struct.get_member`、`struct.query_result`、`struct.run`、`struct.undo`
