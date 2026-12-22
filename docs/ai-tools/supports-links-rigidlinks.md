# 支座、连接与刚性连接：自由度掩码与实体边界

> 当前 v9 文档里节点是持久实体：支座锚在 **joint id**、结点荷载锚 joint、Link / 刚性连接两端也按 joint id；三类边界条件与节点都有 AI 增改删工具，先查引用再写，一次调用一步 undo。

## 1. 支座 Support

- **锚在 joint id**（`{joint, preset}`）；节点是持久身份，构件移动 / 删除后支座仍锚在同一个节点，不会悬空。
- `preset` 是工程意图（fixed/pinned/roller/spring/one-way/custom…）；`fixed` 是 6 位掩码，位序 `uX,uY,uZ,θX,θY,θZ`（bit0=uX … bit5=θZ），`0b111111` = 固接。
- 掩码缺省时由 `preset` 解析；**给了就必须与 preset 一致**，否则 `support-mask-preset-mismatch`。`custom` 没有默认映射，必须给非空掩码（`support-custom-mask-missing` / `support-custom-empty`）。
- 弹簧支座给 6 个刚度分量（N/m、N·m/rad）；`preset:'spring'` 时必须给，且不能与固定掩码冲突（`support-springs-conflict`）。
- **沉降是模型级基线**：所有工况共用；要按工况指定位移请用荷载里的强制位移，工况值**覆盖**模型级沉降（不是相加）。向下沉降写负值（全局 Z 向上）。
- 局部轴 `axes`：三行必须是右手单位正交基，分别报 `support-axes-*`；纯板/纯膜与用户局部轴互斥（`support-axes-plate-membrane-unsupported`，内核自动局部基）。
- 预设只表达掩码，不是非线性接触；`one-way` 也只是竖向约束掩码。

## 2. 连接 Link（两点线性弹簧）

- 两端是 **joint id**（`joints:[i,j]`，先用 `struct.list_joints` 查）；顺序有意义：内核 `Δ = u₂ − u₁`。
- 6 个**全局坐标**对角刚度（N/m / N·m/rad），`0` 表示该分量不连接，不是无穷大；全 0 报 `link-stiffness-all-zero`。
- 不承受任何分布荷载；不能模拟只压/只拉、摩擦、滞回；无质量、不产生自重。
- 大刚度冒充刚接会恶化条件数：与相邻构件刚度级差建议不超过 3 个数量级；真正刚接请共用节点或刚性连接。
- 两端落在同一个节点时是自连接（`link-self-connection`），刚度贡献为零。
- 连接参与编组，但**不参与施工阶段**（阶段只激活构件）。

## 3. 刚性连接 RigidLink（MPC）

- 两端是 **joint id**：`masterJoint` = master、`slaveJoint` = slave（slave 自由度 = master 同名自由度）。
- 6 位掩码同支座位序；**省略时**：任一端落在体块上 → 3 个平动（`0b111`），否则 6 个自由度。
- **实体-框架只能平动**：实体没有转动刚度，掩码含转动位不传弯矩，文档校验给 warning `rigid-link-solid-rotation-not-transferred`。
- `masterJoint` 与 `slaveJoint` 是同一个节点是自连接（直接拒绝）；两端必须是已存在的 joint。
- 框架-实体平动刚接需要两个节点：让框架端点与实体顶点**错开大于 1e-6 m**（如 1 mm），再用刚性连接绑定。
- MPC 只支持线性静力类路径；非线性/模态/屈曲/时程/阶段会显式拒绝（`rigid-link-analysis-unsupported`）。

## 4. AI 工具面：节点、支座、Link、刚性连接都能写

所有写工具都是 `reversible`：一条调用 = 恰好一步历史，失败（校验拒绝 / 引用保护 /
锁定）不改文档、不占撤销步；成功摘要返回实体 `id`，节点 / 连接 / 刚性连接
同时返回 `joint` / `joints`（持久身份）与派生 warning。**先读再写**：joint id 用
`struct.list_joints` 的 `id`、`struct.get_member` 的 `joints` 或 `struct.add_joint`
的返回值取，实体 id 用 `struct.get_document` 查，不要猜。

### 4.1 节点（joint）

| 工具 | 行为 |
|---|---|
| `struct.add_joint` | 新建节点并返回 **joint id**；同一坐标（1 µm 容差）/ 构件端点会**复用已有节点身份**，不产生重复节点。节点是当前 v9 文档实体：可以画构件、建 Link、作为支座 / 荷载锚点；没被任何对象引用时就是孤立节点。 |
| `struct.delete_joint` / `struct.delete_joints` | 按 **joint id** 删除一个 / 批量删除节点。缺省**自动修正引用**：节点荷载 / 强制位移行、编组节点成员、刚性连接（整条）、时程荷载行随节点删除，响应 `cascaded` 列出明细；构件端点 / 内部连接点（含 Link）仍整条拒绝并列出引用方。`cascade:false` 时才“有引用就拒绝”。批量 = 一次调用 / 一步撤销。 |

节点是持久实体（有 id）：之后的构件、支座、结点荷载、编组节点成员、Link / 刚性连接
都按 **joint id** 引用；坐标只用于建点。`struct.move_joint` 移动的是 joint，
引用它的对象一起移动。

### 4.2 结点支座 Support（结点属性，ADR-0057）

支座**不是独立实体**：它是结点的一个属性 `joints[].support`，没有支座 id，也没有
`add_support` / `update_support` / `delete_support` 三个旧工具。

| 工具 | 行为 |
|---|---|
| `struct.set_joint_support` | 在 **joint id** 上设 / 换支座（`{"joint":3,"support":{"preset":"fixed"}}`）；输出 `id` 是 joint id。`remove:true` 移除该结点的支座（`support` 与 `remove` 不能同时给）。 |
| `struct.set_joint_csys` | 设置 / 清除结点的局部坐标系（`{"joint":3,"csys":{"x":[...],"y":[...],"z":[...]}}`）；`remove:true` 回到全局轴。 |
| `struct.join_joints` | 把 source 节点并入 target（保留 target 的 id / 坐标），所有引用一次改指；合并会引入问题的（零长度构件、两套支座 / 局部系、刚性连接两端变同一点）整条拒绝。 |
| `struct.split_joint` | 把一个共享节点拆成两个同坐标身份；**原节点保留支座 / 局部坐标系、新节点不继承**（响应 note 会说明）。 |
| `struct.rename_joint` | 设置 / 清除结点的**显示名称**（`{"joint":3,"name":"柱顶"}`；空串 = 清除）。名称不参与计算、不影响引用，**不让结果过期**（与上面两个工具不同）。 |

- `preset` 与 `fixed` 是两套真相：掩码省略时由 preset 解析；**给了就必须与 preset
  一致**（`custom` 例外，必须显式给非空组合）。`preset:'spring'` 必须给 6 个刚度。
- 弹簧刚度 6 个分量：前 3 个 N/m、后 3 个 N·m/rad；**0 = 该分量不约束**，不是无穷大。
- `settlement` 是**模型级沉降/偏置**（m、rad）：所有工况共用，工况里的强制位移
  **覆盖**它（不是相加）；向下沉降写负值（全局 Z 向上）。
- 局部坐标系 `csys` 三行必须是右手单位正交基；给出后该结点上**支座分量 / 节点荷载
  分量 / 强制位移分量**都按这个局部系解释；`direction:"gravity"` 恒全局。
- **换锚点**：支座挂在结点上；把支座挪到另一个结点 = 在目标结点 `set_joint_support`，
  再对源结点 `set_joint_support` + `remove:true`（两步、各一步撤销）。
- 工具 DSL 表达不了 `null`：清除用显式 `remove:true`（HTTP 端点用 `support:null` / `csys:null`）。

### 4.3 连接 Link（两点线性弹簧）

| 工具 | 行为 |
|---|---|
| `struct.add_link` | 两个 **joint id** + 6 个**全局坐标**对角刚度（`{"joints":[1,2],...}`）；输出带 `joints`。 |
| `struct.update_link` | 补丁式改 name / joints / stiffness；`clear:["name"]` 清名称。 |
| `struct.delete_link` | 按 id 删除；不被其它实体引用，无级联。 |

- 刚度 0 = 该分量不连接；六个全 0 拒绝（`link-stiffness-all-zero`），负值拒绝。
- 端点悬空时文档仍自洽，但成功响应带 `warnings`（`link-dangling-endpoint`）——
  **当场转告用户**，不要等求解报 `MATRIX_SINGULAR`。
- 两端是同一个 joint 是自连接（直接拒绝）；不能模拟
  只压/只拉、摩擦、滞回；无质量、不产生自重；不参与施工阶段。

### 4.4 刚性连接 RigidLink（MPC）

| 工具 | 行为 |
|---|---|
| `struct.add_rigid_link` | `masterJoint` / `slaveJoint` + 6 位 `dofs` 掩码；省略 = 自动（实体端→3 平动，否则 6 自由度）。 |
| `struct.update_rigid_link` | 补丁式改 name / masterJoint / slaveJoint / dofs；`clear:["dofs"]` 回到自动。 |
| `struct.delete_rigid_link` | 按 id 删除；不被其它实体引用，无级联。 |

- 两端必须是**已存在的 joint**；两端同节点是自连接，直接拒绝。
- 实体-框架只能平动：实体没有转动刚度，掩码含转动位不传弯矩（warning
  `rigid-link-solid-rotation-not-transferred`）。要做“错开两节点”的刚接，间距必须
  大于结点容差（如 1 mm）。
- MPC 只支持线性静力类路径；非线性/模态/屈曲/时程/阶段会显式拒绝。

## 5. 引用保护与失败修法

- **删除节点前**：`struct.list_joints` 看 `members` / `rigidLinks` / `groups` / `supports` /
  `nodalLoads`。缺省自动修正非构件引用；构件端点 / 内部连接点仍会拒绝（构件不能
  没有节点），按依赖顺序删：先删 Link / 刚性连接，再移动或删除构件，最后删节点。
  需要“先看清单再决定”时给 `cascade:false`，得到 409 + 逐条引用。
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

`struct.get_document`、`struct.list_joints`、`struct.get_member`、`struct.query_result`、
`struct.add_joint`、`struct.delete_joint`、`struct.move_joint`、
`struct.set_joint_support`、`struct.set_joint_csys`、`struct.rename_joint`、
`struct.join_joints`、`struct.split_joint`、
`struct.add_link`、`struct.update_link`、`struct.delete_link`、
`struct.add_rigid_link`、`struct.update_rigid_link`、`struct.delete_rigid_link`、
`struct.undo`、`struct.redo`
