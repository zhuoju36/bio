# ADR-0030 实体单元（solid）：hex8 / tet4 的文档契约与接入边界

- 状态：**accepted（P5.1 范围，2026-11-26，CTO 决策；2026-11-27 实现并验收）**；
  **P5.2 能力边界已更新（2026-11-27，见文末「P5.2 更新」与 ADR-0040）**
- 关联：ADR-0017（定义引用）、ADR-0028（构件按维度命名）、ADR-0029（板/膜）
- 交付包：`femrs` 内核（`addHex8`/`addTet4`/`solidStresses`/零刚度自动约束扩展）、
  `bio-struct-analysis`（IR/校验）、`bio-struct-model`（派生）、`bio-struct-solver-femrs`（适配）、
  `bio-plugin-struct-workbench`（UI，下一轮）
- 内核版本：`femrs` main **1ea5de7**（`merge fix-p5-tet4-jacobian`；wasm 已重建）

## 背景

`MEMBER_KINDS` 自 ADR-0028 起含 `solid`（体块），但 P1–P4 一直 **fail-closed**
（`solid-not-implemented`）：文档层没有体块几何字段、派生层没有单元选型、适配层未接线。
femrs 内核早在 P2 连续体阶段就有 `Hex8`/`Tet4`（线弹性、自重、集中质量），
但 wasm 只暴露了 `addHex8(id, nodes, e, nu)` / `addTet4(...)`——**没有 density、
没有应力输出**，且模型层缺少"实体结点转动自由度"的处理，无法安全接入 6 自由度文档模型。

现实需求：复杂节点区、厚壁转换构件、设备基础、混凝土短肢/牛腿等用梁壳近似会失真，
需要真正的三维实体单元；而实体单元没有**应力**就没有验算价值（位移/反力不够看）。

## 决策

### D1 单元集合：`hex8` + `tet4`（P5.1 不做其它）

| 类型 | 结点 | 积分 | 说明 |
|---|---|---|---|
| `hex8` | 8 | 2×2×2 Gauss | 三线性等参，可畸形但需非退化 Jacobian |
| `tet4` | 4 | 1 点（常应变） | 网格/复杂几何兜底；弯曲需要足够密 |

楔形（6 结点）、二次单元（hex20/tet10）、非协调/减缩积分模式 **不在 P5.1**。

### D2 几何契约：`DocumentMember.vertices`

新增可选字段 `vertices?: readonly Point3[]`：

- `solid` **必须**给：4 点 → `tet4`；8 点 → `hex8`。顺序即内核结点顺序
  （hex8：底面 1-2-3-4 自外法向看逆时针，顶面 5-6-7-8 与底面同名结点沿厚度方向对应；
  tet4：基面 1-2-3 逆时针，顶点 4）。
- 非 `solid` 给 `vertices` → `member-vertices-ignored` warning（与 `corners` 同口径）。
- `corners` 对 `solid` 仍报 `member-corners-ignored` warning。
- **不做自动网格剖分**：几何由用户/图纸给出，派生不猜。
- 校验：点数只能是 4 或 8；结点两两不同；有符号体积非零且为正
  （负 = 顺序反了 / 左手系）。提前报，不留给内核崩。
- `points` 对 `solid` 可省略：缺省取 `[vertices[0], vertices[last]]` 作为 i/j 锚点
  （与面 `points[0]=corners[0]`、`points[last]=corners[2]` 同一口径）；显式给出时
  必须恰好 2 个且与这两点 nodeKey 重合（`member-points-vertices-mismatch`）。

> **实现事实（类型层）**：运行时（JSON / 外部文档）允许省略 `points`，校验器与派生都
> 通过 `memberAnchorPoints()` 回退；但 `DocumentMember.points` 的 TypeScript 声明仍是
> 必填——把它改成可选会波及 10 个包（含本轮不拥有的 UI / CAD / 图纸提取），
> 属于"为一个字段改全仓形状"的改动，留给下一轮 UI 接线时统一处理。

新增 / 修改的校验码：

| 码 | 级别 | 触发 | 文案要点 |
|---|---|---|---|
| `member-vertices-required` | error | `solid` 缺 vertices | 4 / 8 点、tet4 / hex8、points 不是几何来源 |
| `member-vertices-count-invalid` | error | 点数不是 4 / 8、vertices 非数组 | 楔形 / 二次单元不在 P5.1 |
| `member-vertices-invalid` | error | 顶点不是 3 个有限数 | NaN / 缺分量 |
| `member-vertices-duplicate` | error | 两顶点在结点容差内重合 | 会合并成同一结点、单元退化 |
| `member-vertices-degenerate` | error | 体积零/负 | 零 = 共面/共线；负 = 顺序反了（点名右手法则） |
| `member-vertices-ignored` | warning | 非 solid 带 vertices | 不会被使用；改 kind 或删除 |
| `member-points-vertices-mismatch` | error | 显式 points ≠ 首末顶点 | 锚点会落空 |
| `member-section-ignored` | warning | solid 带 sectionId | 体块刚度只由材料 + vertices 决定 |

### D3 自由度策略：文档 `dofs` 恒为 6，实体转动分量零刚度自动约束

不改 ADR-0017 的支座/荷载 6 分量契约。实体单元每结点只有 3 个平动自由度，
6 自由度模型里实体结点的 `rx/ry/rz` 由内核 **P4.1 零刚度自动约束**机制处理：

- `diag(K)[d] == 0` 且相邻实体声明该分量无刚度、无弹簧、无 MPC → 隐式固定，
  列入 `autoConstrained`（与显式支座同口径：有反力、结果里标注）；
- 该自由度上有外荷载/等效荷载 → `INVALID_MODEL`，点名节点/分量/单元；
- 与框架共结点时框架提供转动刚度、不触发约束 → **铰接**语义（见 D4）。

内核能力上支持 `ndf=3` 的纯实体模型（矩阵更干净），但 **bio 层不使用**：
文档的支座/强制位移/结点转角给的是 6 分量，切到 3 会引入第二套契约。
不变式：**bio 派生出的模型一律 `dofs = 6`**。

### D4 连接语义：实体-框架共结点 = 铰接，不是刚接

实体结点无转动自由度，框架端传给结点的弯矩**没有实体侧刚度承接**，被自动约束后
等于释放。这是物理事实，不是缺陷，但必须显式告知：

- 派生结果带两条 warning（只对含实体的模型）：
  - `solid-rotational-dof-auto-constrained`：纯实体结点的 `rx/ry/rz` 会被隐式固定，
    结果里的 `autoConstrained` 必须能被 UI / 计算书解释，不能当成"支座"；
  - `solid-frame-connection-hinged`：实体与框架/面共结点按**铰接**连接，
    设计假定若是刚接则当前模型会少传弯矩；
- 刚接需要刚性连接（刚性杆/MPC，把结点转动与实体面位移耦合）→ **P5.2**；
- 不允许静默当成刚接（那会低估或高估内力且无任何提示）。

### D5 分析范围：线性静力 + 模态

- ✅ 线性静力（含自重、质量源、结点力）、模态（频率/振型，质量来自材料密度）；
- ❌ 非线性静力 / 弧长 / 线性屈曲 / P-Δ / 时程 / 反应谱 / 施工阶段 → `NOT_IMPLEMENTED`，
  点名单元与替代方案（`hex8_tl`/`hex8_j2` 已在 femrs 但未接线，归 P5.2）；
- 不含几何非线性意味着**大位移/失稳问题不能算**——UI 必须按分析类型禁用并说明。

门禁落三处（三层各挡一次，任何一层被绕过都不会静默按线性算）：
文档 `validateForAnalysis`（`solid-analysis-unsupported`）、
派生 `deriveAnalysisModel` / `DEFAULT_RULES.elementTypeFor`（`solid-analysis-unsupported`）、
IR `validateAnalysisModel`（`solid-element-analysis-unsupported`）、
适配层 `#solveOneCase` / `#buildGeometry`（`[NOT_IMPLEMENTED]`）。

### D6 荷载与质量

| 输入 | P5.1 | 错误码 / 处理 |
|---|---|---|
| 结点平动荷载 | ✅ | IR `forces`（由样式系数缩放） |
| 结点转动分量（实体端点） | ❌ | 派生 `solid-rotational-load-unsupported`；IR 对"只被实体引用"的结点同样拒绝 |
| 自重（`selfWeight`） | ✅ | 材料密度 → 内核 `self_weight`（ρVg 均分结点） |
| 质量源附加质量 | ✅ | 复用既有质量源语义，体块按密度计入 |
| 线荷载指向体块 | ❌ | `solid-line-load-unsupported`（无分布荷载入口） |
| 面荷载指向体块 | ❌ | `surface-load-element-unsupported`（P5.2 面压力） |
| 温度 / 初应变 | ❌ | `solid-thermal-unsupported` / `strain-element-unsupported`（P5.2） |
| 强制位移（按工况）/ 支座沉降 | ❌ | `solid-prescribed-displacement-unsupported` / `solid-settlement-unsupported`（P5.2） |
| 材料缺失 | ❌ 报错 | 沿用 `resolveMaterial` 的 `material-missing` |
| 模态缺密度 | ❌ 报错 | `solid-density-missing`（质量只来自材料密度，不猜 0） |
| 支座 `axes`（结点局部轴） | ❌ | `solid-node-axes-unsupported` / `solid-restraint-axes-unsupported`（见下） |

**结点局部轴与实体互斥**：实体转动分量靠"零刚度自动约束"隐式固定，而自动约束按
**全局分量**判定；结点局部轴会改变自由度基。内核在装配阶段直接拒绝（文案是 P4.1 的
"纯板/纯膜…"），因此 bio 在派生 / IR / 适配层先给出实体专属消息与替代方案
（删除 axes 分解到全局分量 / 改用框架或壳承接 / 等 P5.2 方向约束）。

### D7 输出：位移、反力、单元结点力、**应力**

内核 `Model::solid_stresses(u)`：每个单元给 Gauss 点（hex8 8 个、tet4 1 个）与重心处
的 `σxx, σyy, σzz, τxy, τyz, τzx`（拉为正，Pa）与 von Mises；wasm 暴露
`solidStresses(disp)`。适配层映射到结果契约 `CaseResult.solidStresses`：

```ts
interface ElementSolidStress {
  element: number
  kind: 'hex8' | 'tet4'
  maxVonMises: number        // 全部积分点与重心的最大值（UI 摘要直接消费）
  points: SolidStressPoint[] // hex8：8；tet4：1
  centroid: SolidStressPoint // 参数原点代表值
}
```

出现范围：只在线性静力的**工况**结果里；模型无实体时字段缺省（既有模型结果逐位不变）；
**组合结果不叠加应力**（缺省 = 没有该结果，不是应力为零）；不做结点平均/等值面（P5.2）。

实体端力：内核 `local_end_forces` 默认实现给"每结点 comps 个全局节点分量"
（hex8 24 元组、tet4 12 元组）。适配层把它们标成 `bases = 'global'` 放进
`localEndForces`，`localBasisEndForces` 会把它们归入 `skipped`——
**不会**按 frame 的局部 12 元组误读。

### D8 格式版本：**不升级 `FORMAT_VERSION`**

`vertices` 是可选新增字段，旧 v5 读取器遇到 `kind: solid` 仍会在派生层显式失败
（旧派生 `solid-not-implemented`）——**不会静默算错**。为它升版本会强制迁移函数与
可读版本数组变更，却没有任何语义迁移可做。若后续出现"旧代码会忽略却静默算错"的
情形，再升版本（与 ADR-0024 的"宁可打不开"原则一致：这里旧代码是打不开）。

## 被否方案

1. **让实体结点也带 6 自由度、给转动补伪刚度**（如 `1e-8·E·V`）：伪造刚度会污染
   频率与内力，且让"铰接/刚接"变得不可解释。否。
2. **要求纯实体模型用 `dofs=3`**：与支座/强制位移/转角荷载的 6 分量契约冲突，
   模型一旦混入框架就要换 DOF，派生复杂度与用户困惑都更高。否（内核保留能力）。
3. **先只做 hex8、tet4 以后再说**：tet4 是复杂几何与现有网格导出的事实标准，
   缺了它等于实体功能只对规则六面体可用。否。
4. **P5.1 不输出应力**：实体无应力无法验算，交付即"能算不能用"。否。
5. **实体-框架共结点按刚接近似**：无依据的刚度放大，且没有任何机制表达真实约束。否。
6. **在 bio 侧给 tet4 做 Jacobian 转置补偿**（内核缺陷绕行）：不是结点顺序问题，
   任何节点排列都补不回来；且会让 bio 与 femrs 的实现分裂。改为**修内核**
   （`femrs` 1ea5de7，见下）。否。

## 实现事实与验收

- **内核缺陷修复**：P5.1 内核合并后做真机对拍时发现 `Tet4::b_matrix` 把 Jacobian
  用成了转置（`j` 是"行=坐标、列=参数"却按 Hex8 的行约定乘 `inv`）。轴对齐四面体的
  `J` 是对角阵，转置无影响，所以内核原有测试测不出来；畸变/旋转四面体全部算错。
  已由 CTO 在 `femrs` **1ea5de7**（`merge fix-p5-tet4-jacobian`）修复并加入
  `tet4_skewed_patch_stress` / `tet4_rotated_geometry_matches_analytic_stress`
  回归（旧代码 FAILED、修复后 < 1e-9），wasm 已重建。bio 侧集成测试
  `tet4 剪切畸变 patch（6 个非对角 Jacobian 的四面体）` 对修复后的产物做同样钉住。
- **数值证据**（`docs/acceptance/p5.1/`）：
  - hex8 单轴拉伸 patch：`σxx = 1000 Pa`，相对误差 < 1e-9，横向应力 < 1e-6 Pa；
  - tet4 六面体剖分 patch（非对角 Jacobian）：6 个单元 `σxx` 均 < 1e-9 相对误差；
  - 悬臂（16×4×4，L=4，1×1 截面）：顶点平均挠度与 Timoshenko 梁理论相差 ~5.7%
    （容差 6%，粗网格弯曲离散误差）；
  - 模态一阶频率：50.14 Hz vs Euler–Bernoulli 50.96 Hz（-1.6%，容差 3%）；
  - 混合实体+框架：共结点的转动分量**不**出现在 `autoConstrained`（铰接），
    其余 7 个实体结点 ×3 = 21 个自由度出现；
  - 派生 → 求解端到端：体块 + 3 根支撑框架，竖向反力之和 = 外荷载（相对误差 < 1e-9）。
- **已知边界（P5.1，不是缺陷）**：
  - 文档层支座 / 结点荷载只能锚在构件端点：体块只有 `i = vertices[0]` 与
    `j = vertices[last]` 两个锚点。只固定两个顶点的平动无法消除绕两点连线的
    刚体转动（机构）——稳定的体块模型需要同时有框架 / 壳共结点提供额外约束，
    或等 P5.2 的"面 / 结点级"支座。
  - 组合结果不携带应力；应力云图 / 结点平均 / 等值面归 P5.2。
  - `hex8` / `tet4` 的 `density` 只影响自重与集中质量，不影响刚度。

## 后果

- 文档新增 `vertices` 字段与六条校验/告警；`solid` 从 fail-closed 变为可用（P5.1 边界内）。
- 6 自由度含实体模型的结果里会出现一批 `autoConstrained` 自由度——UI 必须能解释，
  不能当成"支座"（派生 warning 已提示）。
- 混合模型（实体+框架）的铰接语义写进术语表与诊断文案；刚接/面压力/温度/几何非线性
  明确列为 P5.2。
- 下一轮 UI 工作：体块属性面板（4/8 顶点）、分析类型禁用/说明、`autoConstrained`
  提示、应力表格/云图入口。

## P5.2 更新（2026-11-27，ADR-0040）

P5.1 明确留给 P5.2 的四项已实现，能力边界相应更新（本 ADR 的 D5 / D6 不再代表
当前事实，**以本节 + ADR-0040 为准**）：

| 能力 | P5.1 | P5.2 |
|---|---|---|
| 几何非线性（大位移 / 大转动） | ❌ | ✅ **仅 `hex8-tl`**（8 顶点六面体）；线性静力 / 非线性静力（standard）/ 弧长。`tet4` 无 TL 版本，非线性下显式拒绝并给替代 |
| 模态 | ✅ 线性实体 | ✅ 线性实体；`hex8-tl` **拒绝**（无 TL 一致质量）。**模态 + 几何非线性不能共用一份模型**（一份模型一张单元表） |
| 实体面压力 | ❌ | ✅ 文档 `kind: 'face-pressure'`（面编号 1–6 / 1–4 + q，正沿外法向）；`hex8` / `hex8-tl` / `tet4` |
| 实体温度 | ❌ | ✅ 线性 `hex8` / `tet4` 只均匀升温（`setSolidTemperature`）；梯度与 `hex8-tl` 拒绝 |
| 实体-框架刚接 | ❌（共结点 = 铰接） | ✅ 刚性连接（MPC，`rigidLinks`）+ **默认只绑平动**；实体-框架的弯矩刚接仍需多点运动学 MPC（未做） |
| 屈曲 / P-Δ / 时程 / 反应谱 / 施工阶段 | ❌ | ❌ 不变 |
| 应力恢复 | ✅ 线性实体 | ✅ 线性实体；`hex8-tl` **未接** → 结果 `solidStressesSkipped`（不当中 0） |
| 材料非线性（`hex8_j2`） | ❌ | ❌ 不变（归 P5b） |
| 面压力的方向 / 大小 | — | **初始构形死荷载**（随动压力未做） |

新增约束：

- 线性实体出现在非线性路径 → 派生 / IR / 适配三层拒绝并点名 `hex8-tl`；
- 实体结点局部轴（`axes`）仍与实体互斥（P4.1 自动约束的全局分量前提）；
- 带刚性连接的模型只在**静力线性**工况里可解；阶段化 / 续算链另加门禁；
- `hex8_tl` 的温度、模态、应力恢复都是"显式拒绝 / skipped"，不静默降级。
