# 几何移动与旋转：整体平移 vs 节点移动 vs 旋转 vs 复制 / 阵列 / 镜像复制 vs 逐根修改

> 整体移动用 `struct.translate_members`，移动共享节点用 `struct.move_joint`，旋转用 `struct.rotate_members`，复制 / 阵列用 `struct.copy_members` / `struct.array_members`，按平面反射副本用 `struct.mirror_copy`（都是新 id、原件不动）；逐根 `struct.update_member` 只在“确实只改一根、且不共享节点”时使用。

## 1. 几个工具的区别（先选对工具）

| 场景 | 用哪个 | 范围 |
|---|---|---|
| 整个模型平移（如“整体向上 1 m”） | `struct.translate_members`，省略 `ids` | 全部构件（joint 引用）+ 全部 Link / 刚性连接 + 全部孤立节点 |
| 指定一批构件平移 | `struct.translate_members` + `ids` | 只平移这些构件的 joint；连接与孤立节点**不动** |
| 移动一个节点（joint） | `struct.move_joint` | 该 joint 上的所有引用一起移动 |
| 新建 / 删除**孤立节点** | `struct.add_joint` / `struct.delete_joint` / `struct.delete_joints` | 新建返回 joint id；删除按 joint id；缺省自动修正非构件引用，批量用 `delete_joints`（一步撤销） |
| 绕任意轴旋转（角度用度） | `struct.rotate_members` | 指定构件（或整个模型）；共享 joint 按 `mode` 联动或拆开 |
| 复制一份并偏移（原件不动） | `struct.copy_members` | 指定构件；新 id 副本，可选复制支座 / 荷载 / 编组 |
| 线性 / 圆形排列多份 | `struct.array_members` | 指定构件；`count` 份副本**不含原件**，上限 200 |
| 按平面镜像生成副本（原件不动） | `struct.mirror_copy` | 指定构件 / 连接；反射副本（手性只在副本上处理） |
| 改一根构件的截面 / 属性 | `struct.update_member` | 只改这一根；**不改几何**（几何用移动 / joint / 重建） |

**不要**用逐根 `struct.update_member` 拼整体平移、节点移动或旋转：会写出 N 步历史，中途失败会留下半移动模型，且共享 joint 会被拆开。

## 2. 整体平移（最常用）

- 调用 `struct.translate_members` 时**省略 `ids`**，给 `dx` / `dy` / `dz`（米，Z 向上）。
- 例：整个模型向上 1 m → `{ "dx": 0, "dy": 0, "dz": 1 }`。
- 连接、刚性连接、自由 joint 会一起平移；如果只给 `ids`，它们不跟着走，可能产生悬空连接。
- 一条命令 = 一步撤销，历史标签是“整体平移模型”。零增量不占撤销步，但仍会校验参数。

## 3. 移动节点（先查坐标，再移动）

1. `struct.list_joints` 查 **joint id**、坐标与引用摘要；分页用 `limit` / `offset`。
2. `struct.move_joint` 给 `from`（节点坐标）与 `delta`（平移量），例如
   `{ "from": [0, 0, 4], "delta": [0, 0, 1] }`。
3. 该 joint 上的构件引用、Link、刚性连接**一起**移动；支座与节点荷载锚在 joint 上，随节点移动。
4. 一条命令 = 一步撤销，历史标签是“移动节点 (x, y, z)”。

**新建 / 删除节点**：`struct.add_joint` 新建一个**孤立节点**并返回 **joint id**（重复坐标或
与已有 joint 重合会被拒绝）；`struct.delete_joint` 按 **joint id** 删除一个节点，
`struct.delete_joints` 批量删除（`{"joints":[3,4]}`，一次调用 = **一步撤销**）。

删除缺省**自动修正引用**（本次行为变更）：锚在该节点上的节点荷载 / 强制位移行、
编组节点成员、一端落在该节点的刚性连接、时程荷载行一并删除，响应 `cascaded`
列出顺带删了什么（荷载行 / 编组 / 刚性连接 + notes）。构件端点 / 内部连接点
（含 Link）仍**整条拒绝**——构件不能没有节点，先改构件几何 / 删连接 / 用
`struct.join_joints` 合并。`cascade:false` 时任何引用都整批拒绝并列出（确认对话框用）。
先 `struct.list_joints` 确认 id、坐标与引用，不要把坐标当 id 传。

## 4. 旋转（`struct.rotate_members`）

- **角度单位是度**，右手定则为正：绕全局 Z 轴转平面写 `angle: 90`。
- **轴**：任意非零向量 `axis`（内部归一化）。绕竖轴 `[0,0,1]`、绕全局 X 轴 `[1,0,0]`。
- **中心**：`pivot` 省略 = 选中对象的**包围盒中心**（“绕自己转”）；写 `[0,0,0]` 才是绕全局原点；也可以给任意点。
- **整根刚性旋转**：构件长度不变、截面方位角 `beta` 不变；支座局部轴**不会**自动跟着转（要改请显式改支座）。
- 例：把梁 #3 绕竖轴转 90° → `{ "ids": [3], "axis": [0,0,1], "angle": 90 }`；
  绕自身包围盒中心转 30° → `{ "ids": [3], "axis": [0,0,1], "angle": 30 }`（省略 pivot）。
- **荷载方向不变**：旋转模型不等于旋转荷载方向；锚在 joint 上的节点荷载随节点移动，但全局方向的分量保持原值。
- 旋转后与其他节点重合（1e-6 m 内）会**自动合并 joint**，返回 `mergedNodes`；让别的构件退化成零长度时整条拒绝。
- **不做原地镜像**：原地反射会改变截面手性与面角点绕向；镜像只作为**复制方式**，用 `struct.mirror_copy`（见 §8），`struct.rotate_members` 没有 mirror 参数。

## 5. 共享节点：联动还是拆开（`mode`）

`struct.rotate_members` 与 `struct.translate_members`（给了 `mode` 时）按 **joint** 处理：
一个 joint 被多个对象引用时，先决定"一起动"还是"拆开"。

| `mode` | 行为 |
|---|---|
| `auto`（缺省） | 引用该 joint 的对象**全部**在选中集 → 整块刚性移动；只有部分在选中集 → 只改选中对象，共享 joint 被拆开 |
| `linked` | 该 joint 上的**全部**引用一起移动（未选中的柱顶也跟着走） |
| `detach` | 只改选中对象的引用；未选中的留在原 joint |

返回的 `counts` 里：

- `joints`：坐标真的变了的节点数；
- `splitNodes`：被拆开的共享节点数（**必须转告用户**：柱顶留在了原坐标）；
- `mergedNodes`：与已有节点重合而合并的节点数；
- `groupRefs`：被改写的组节点成员（`jointIds`）数（joint 合并 / 拆分会改成员 id）。

`struct.translate_members` **省略 `mode`** 时是旧语义：只改这些构件的几何，连接与孤立节点不动（等价于强制分离），返回 `members/points/links/rigidLinks/isolatedNodes` 五项计数（`points` 数的是 joint 引用处，`isolatedNodes` 数的是无构件引用的 joint）。要“共享节点一起动”就给 `mode: "linked"`。

## 6. 复制（`struct.copy_members`）

- **原件不动、副本拿新 id**（文档 `nextId` 分配）；要移动原件请用 `struct.translate_members`。
- 偏移 `dx / dy / dz`（米）一次性作用在副本上；`0,0,0` = 完全重合（会提示重合，通常不是想要的）。
- 副本完整复制：joint（副本拿新 joint id）、`kind`、截面 / 材料引用、名称（自动加 `-副本` 后缀并避让重名）、`beta`、
  端部刚臂偏移、释放、细分、面行为、变截面、塑性铰。
- `copySupports` / `copyLoads` 缺省 **true**：锚在副本 joint 上的支座（按旧 joint → 新 joint 映射）、
  引用副本构件的荷载条目（节点 / 线 / 面 / 温度 / 应变 / 强制位移）复制到**同一荷载样式**。
  `addToGroups` 缺省 **false**（编组是显式集合，复制几何不等于加入原编组）。
- 连接（Link）只有**两端都在副本几何内**才复制；单端会跳过并在 `counts.skipped` 里报数。
- 一条命令 = 一步撤销；失败（未知 id / 新引入零长度 / 引用悬空）整条回滚。
- 镜像复制用 `struct.mirror_copy`（见 §8）：反射只作用于副本，原件不动；不复制刚性连接。

## 7. 阵列（`struct.array_members`）

- `count` 是**副本份数，不含原件**：`count: 3` → 原件 1 份 + 副本 3 份；上限 **200**（超限显式拒绝，不截断）。
- 线性：`kind: "linear"` + `direction`（单位向量，缺省 `[1,0,0]`）+ `spacing`（米，第 k 份偏移 `spacing×k`）。
- 圆形：`kind: "circular"` + `center`（缺省原点）+ `axis`（缺省 `[0,0,1]`）+ `totalAngle`（度，缺省 360）；
  **角度步长 = totalAngle / count**（总角度从原件位置到最后一个副本），`totalAngle = 360, count = 3`
  得到 120° / 240° / 360° 三份，不与原件重合。
- 每份副本都完整复制构件与支座 / 荷载（`copySupports` / `copyLoads` 缺省 true）。
- **整批一条命令 = 一步撤销**：不存在“撤销一次只退一份”。失败整批回滚。
- “沿路径 / 曲线”的阵列不做。

## 8. 镜像复制（`struct.mirror_copy`）

- **镜像只是复制方式**：原件逐位不动，副本拿新 id（文档 `nextId` 分配）；不做原地镜像。
- 平面：`plane: { point: [x,y,z], normal: [nx,ny,nz] }`（过 point、法向任意非零向量，
  内部归一化）。X=0 / Y=0 / Z=0 分别写 point `[0,0,0]`、normal `[1,0,0]` / `[0,1,0]` / `[0,0,1]`。
- **手性只在副本上处理**：
  - 框架交换 i/j（`joints` 反序）：端部释放、刚臂偏移、塑性铰跟着换端；变截面桩号反序；
    `beta`（截面相对杆件的安装角）保持不变；
  - 面反转角点顺序（`joints` 顺序反转，保持右手系与法向，面压方向不会反）；
  - **体块（solid）显式拒绝**：反射会让单元 Jacobian 变负（内核取绝对值、不报错，
    结果却不可解释），v1 不支持实体镜像复制。要"镜像"体块请先拆成框架 / 面。
- **非双对称截面给 warning**：槽钢 / 角钢 / T 形 / Z 形 / 多边形 / 组合截面 / 不等翼缘 H 型
  （以及找不到截面定义的构件）的镜像形状**无法用引用原截面表达**——副本仍是原截面、
  形状未被镜像。`counts.asymmetricMembers` 给出条数，`warnings` 点名截面；
  确需真正的镜像截面时**新建一个镜像截面定义**再改副本引用，不要默认当前结果就是镜像截面。
- `copySupports` / `copyLoads` 缺省 **true**：锚在副本 joint 上的支座与引用副本构件的荷载条目
  复制到**同一荷载样式**；锚点会随副本 joint 映射（构件端 / 节点荷载都按新 joint），三角面等换不出来的条目
  跳过并计入 `counts.skipped`（warning 说明原因）。`addToGroups` 缺省 **false**。
- 连接只有**两端都落在副本几何内**才复制；单端跳过并计数。
- 一条命令 = 一步撤销；失败（未知 id / 平面非法 / 实体内镜像 / 新引入零长度或引用悬空）整条回滚。
- 与 `struct.copy_members` 的关系：复制回答"再放一份相同的东西"，镜像复制回答
  "放一份**反射**的副本"；要移动原件请用 `struct.translate_members`。

## 9. 逐根修改（什么时候才可以）

- 只改一根构件的截面/材料/名称/beta/释放/细分等字段：`struct.update_member`。
- **几何不在 `update_member` 里改**：当前 v9 的几何身份是 joint id，`points` 补丁会被拒绝。改端点用 `struct.move_joint`（移动共享节点）或 `struct.translate_members`（移动整根），必要时删掉重建。
- 多根构件应用同一补丁用 `struct.update_members`（一次一步历史）。

## 10. 陷阱清单

- **共享节点**：同一个 joint 被两根构件引用时，只改一根会拆开节点，求解结果异常或派生 warning。用 `mode: linked` 让柱顶跟随，或先确认 `splitNodes` 是不是你要的。
- **连接与孤立节点**：`struct.translate_members` 指定 `ids` 且不给 `mode` 时不会移动它们；整体平移或 `mode: linked` 才一起走。
- **零长度构件**：变换后新出现零长度构件（或连接锚点悬空）时整条命令拒绝，文档与撤销栈都不变。
- **既有 error 不背锅**：预检只拦“本次变换新引入”的 error；文档原有 error 不会让命令莫名失败。
- **结果过期**：任何几何变换都会让 `inputHash` 变、旧结果过期；引用数值前先请用户重新求解。
- **节点不存在**：`struct.move_joint` 会失败并列出可用坐标；不要换一个猜测坐标重试。
- **坐标容差**：joint 按 1e-6 m 匹配；写坐标前先 `struct.list_joints` 拿逐位一致的值。
- **浮点残差**：右角（90° / 180°）的三角函数已吸附到精确值，旋转后坐标不会出现 `1.8e-16` 这类噪声；其他角度仍可能有尾差，属正常。

## 11. 撤销与确认

- 移动 / 旋转 / 复制 / 阵列 / 镜像复制都是 `reversible`：先提案，用户应用后才执行；一条命令只占一步历史。
- 历史标签带计数：`移动 2 个构件（拆开 3 节点）` / `旋转 1 个构件` / `整体平移模型`。
- 撤销用 `struct.undo`，重做用 `struct.redo`；它们与应用内 Ctrl+Z/Ctrl+Y 共用历史。
- 锁定或求解进行中，移动 / 旋转 / 复制 / 阵列 / 镜像复制都会被拒绝；先解锁或等求解结束。
- 历史标签：`移动 2 个构件（拆开 3 节点）` / `旋转 1 个构件` / `复制 2 个构件` /
  `线性阵列 3 个副本` / `圆形阵列 4 个副本` / `镜像复制 2 个构件`。

## 相关工具（真实名）

`struct.translate_members`、`struct.rotate_members`、`struct.copy_members`、`struct.array_members`、
`struct.mirror_copy`、`struct.move_joint`、`struct.add_joint`、`struct.delete_joint`、`struct.delete_joints`、
`struct.list_joints`、`struct.update_member`、`struct.update_members`、`struct.undo`、
`struct.redo`、`struct.query_result`
