# ADR-0100：Link 属性库、构件字段、局部轴语义与 S2K Link 契约

- **状态**：已接受（实施中；2027-01-02 修订：成员级 `stiffness` 兼容输入已移除，见 ADR-0099 D4 修订）
- **日期**：2026-12-31
- **影响**：
  - `bio-struct-analysis`：新增 `LINK_PROPERTY_TYPES` / `LinkPropertyDef` / `LinkDirectionalProps` / `LinkFrequencyDependentProps`；`ProjectDocumentV8.linkProperties?`；`DocumentMemberV8(kind:'link')` 新增 `linkPropertyId`、`linkAxes`、`linkGround` 并启用 `beta`；校验器、派生与截面无关的 Link 属性解释；
  - `bio-struct-model`：Link 属性 → 分析 IR 的映射（有效刚度 / 阻尼、6×6 耦合、局部轴、1 节点落地、零长 Link、质量 / 转动惯量 / P-Delta）；
  - `bio-struct-solver-femrs` / `fem-rs`：`addLinkEx`、`addNonlinearLink`、`solveSteadyState` 及 sidecar capabilities（非线性时程见 [ADR-0101](0101-nonlinear-link-and-nonlinear-time-history.md)）；
  - `examples/bio-demo-web`：S2K Link 全套表的导入导出（逐表映射与验收见 [ADR-0102](0102-s2k-link-roundtrip-and-acceptance.md)）；
  - `bio-plugin-struct-workbench` / 视口 / AI 工具 / 设计插件：Link 属性库管理、属性编辑、局部轴显示与文档字段说明。
- **关联**：[ADR-0021](0021-sign-conventions.md)（`(u,v,w)` 局部轴与 `bio/v2`）、[ADR-0053](0053-s2k-import.md)、[ADR-0055](0055-s2k-export.md)、[ADR-0056](0056-struct-document-v7-joints-first.md)、[ADR-0077](0077-general-surface-load-transfer.md)（可选字段不升级的先例）、[ADR-0096](0096-bridge-design-suite-architecture.md)（桥梁插件边界）、[ADR-0099](0099-document-v10-and-migration.md)（v10 版本门与迁移）、[ADR-0101](0101-nonlinear-link-and-nonlinear-time-history.md)、[ADR-0102](0102-s2k-link-roundtrip-and-acceptance.md)
- **共享契约**：[`docs/plans/struct-link-suite-v10-implementation.md`](../plans/struct-link-suite-v10-implementation.md)

---

## 背景

v9 的 Link 是 `members` 中 `kind: 'link'` 的两节点构件（[ADR-0056](0056-struct-document-v7-joints-first.md) 起不再是顶层 `links[]`），唯一属性是六个**全局坐标对角刚度** `stiffness`。这只能表达“两个 joint 之间六个互不耦合的线性弹簧”，无法表达：

- 局部坐标系下的 Link（SAP 的 Link 局部 1/2/3 轴、`Angle`、高级轴）；
- 6×6 耦合刚度 / 阻尼（弯剪耦合、质量耦合）；
- SAP 的 Link 属性类型（Gap、Hook、Damper、MultiLinear、Plastic Wen、各类隔震支座）；
- 1 节点落地 Link（`linkGround`）；
- 零长 Link 的显式方向（同坐标两个 joint 在 v7 中合法，但局部轴不能只靠端点差）；
- 质量、转动惯量、自重、DefLength / DefArea、P-Delta 与频变属性。

同时，S2K 导入目前明确跳过 `CONNECTIVITY - LINK` 与 Link 属性表（[ADR-0053](0053-s2k-import.md) D7），导出也明确排除 Link（[ADR-0055](0055-s2k-export.md) D6）。v10 要把这两侧打通；若仍然“跳过并计数”，含隔震支座 / 阻尼器的 SAP 模型导入后会缺关键连接，属于结构性丢失。

SAP2000 的 Link 属性模型以 **LinkType + 每个局部自由度的方向属性 + 类型专属参数 + 可选频变属性**组织。本 ADR 把这套语义落到 v10 文档，并保证线性分析只使用有效刚度 / 有效阻尼，非线性分析才使用非线性本构（规则见 ADR-0101）。

---

## 决策

### D1 顶层 Link 属性库：`linkProperties` 可选、字符串 id 唯一

- v10 顶层新增**可选**字段 `linkProperties?: readonly LinkPropertyDef[]`；没有 Link 属性的文档仍可打开。
- 每个 `LinkPropertyDef` 的 `id` 与 `name` 在 `linkProperties` 内唯一；`id` 是字符串（如 `linkprop-12`），与截面 / 材料的字符串 id 同类，**不占用数字水位线 `nextId`**。
- 构件通过 `linkPropertyId` 引用属性；引用必须存在，悬空为硬校验错误。
- v9→v10 迁移会为使用旧 `stiffness` 的构件生成 `linkProperties` 条目（见 ADR-0099 D2）；迁移不要求用户手工补属性库。迁移入口加载早期 v10 写出的内联 `stiffness` 时也做同样转换，但这只是历史数据迁移。
- 当前 v10 每个 Link 都必须有非空且存在于 `linkProperties` 的 `linkPropertyId`；构件级 `stiffness` 已不再接受（缺失报 `member-link-property-required`，出现 `stiffness` 报 `member-link-stiffness-not-applicable`）。不再有“构件级 `stiffness` 作为线性简写兼容输入”的规则（见 ADR-0099 D4 修订）。

### D2 类型枚举：12 种 `LinkPropertyType`

```ts
export const LINK_PROPERTY_TYPES = [
  'linear',
  'coupled-linear',
  'multi-linear-elastic',
  'multi-linear-plastic',
  'gap',
  'hook',
  'damper',
  'plastic-wen',
  'rubber-isolator',
  'high-damping-rubber-isolator',
  'friction-isolator',
  'tc-friction-isolator',
] as const
```

| v10 类型 | 物理含义 | 主要字段 | SAP 侧对应（详见 ADR-0102） |
|---|---|---|---|
| `linear` | 线性弹簧，六个方向独立 | `directions[*].effectiveStiffness` / `effectiveDamping`；`fixed` | `LinkType=Linear`，02 LINEAR 的对角行 |
| `coupled-linear` | 线性但 6×6 刚度 / 阻尼耦合 | `coupledStiffness`、`coupledDamping`，可选 `directions` | `LinkType=Linear` + 02 LINEAR 的单 / 双 DOF 行（`U1U2` 等） |
| `multi-linear-elastic` | 多折线弹性（卸载沿原曲线，无滞回） | `curve`、`stiffness`（初始） | `LinkType=MultiLinear Elastic`，03 MULTILINEAR |
| `multi-linear-plastic` | 多折线弹塑性，带滞回 | `curve`、`hysteresis`（`kinematic` / `takeda` / `pivot`） | `LinkType=MultiLinear Plastic` 或 `Plastic (Kinematic)`，03 / 10 表 |
| `gap` | 受压接触，允许初始开口 | `opening`、`stiffness` | `LinkType=Gap`，05 GAP |
| `hook` | 受拉钩，允许初始间隙 | `opening`、`stiffness` | `LinkType=Hook`，06 HOOK |
| `damper` | 黏滞阻尼器（可并联弹性刚度） | `damping`（C）、`dampingExponent`（α）、`stiffness` | `LinkType=Damper` / `Damper - Exponential`，04 DAMPER |
| `plastic-wen` | Wen 塑性模型 | `stiffness`、`yieldStrength`、`postYieldStiffnessRatio`、`yieldExponent` | `LinkType=Plastic (Wen)`，09 PLASTIC (WEN) |
| `rubber-isolator` | 橡胶隔震支座 | `stiffness`、`yieldStrength`、`postYieldStiffnessRatio`、退化参数 | `LinkType=Rubber Isolator`，07 RUBBER ISOLATOR |
| `high-damping-rubber-isolator` | 高阻尼橡胶支座（HDRB） | `stiffness`、`yieldStrength`、`postYieldStiffnessRatio`、退化参数 | SAP 中 HDRB 的 LinkType / 分表以真实导出行核实 |
| `friction-isolator` | 摩擦摆隔震支座 | `radius`、`frictionCoefficientSlow/Fast`、`rateParameter`、`uplift`、`upliftClearance` | `LinkType=Sliding Isolator` / `Friction Isolator`，08 SLIDING ISOLATOR |
| `tc-friction-isolator` | 拉压（T/C）摩擦摆，带抗拉能力 | 摩擦摆参数 + `tensionStiffness`、`tensionYieldStrength` | SAP `T/C Friction Isolator`；分表以真实导出行核实 |

> **契约开放项（已回报 lead）**：共享契约列出 S2K `LINK PROPERTY DEFINITIONS 01–10`，但 `high-damping-rubber-isolator` 与 `tc-friction-isolator` 的分表编号 / LinkType 文本未在契约中固定，且不同 SAP 版本可能不同。导入按 `LinkType` 与分表实际内容识别，缺分表 fail-closed；不得把两者静默当作 `linear`。

### D3 方向属性：每个局部自由度独立解释

`LinkDirectionalProps` 是 `directions: Partial<Record<LinkDof, ...>>` 的值，`LinkDof = 'U1'|'U2'|'U3'|'R1'|'R2'|'R3'`。单位：平动刚度 N/m、转动刚度 N·m/rad；平动阻尼 N·(s/m)^α、转动阻尼 N·m·(s/rad)^α；位移 m、转角 rad；力 N、力矩 N·m。

| 字段 | 含义 | 缺省 / 约束 |
|---|---|---|
| `fixed` | 该自由度相对变形被固结 | 缺省 `false`；**用约束实现**，不是把 `effectiveStiffness` 设成巨数 |
| `effectiveStiffness` | SAP Effective Stiffness；线性静力 / 模态 / 反应谱 / 线性时程使用的线性有效刚度 | 必填（该方向存在属性时）；有限、非负 |
| `effectiveDamping` | SAP Effective Damping；线性分析 / 线性时程使用 | 缺省 `0`；有限、非负 |
| `nonlinear` | `true` = 非线性分析使用非线性本构；线性分析仍用 `effective*` | 缺省 `false` |
| `stiffness` | 非线性初始 / 弹性刚度 `k` | 缺省取 `effectiveStiffness` |
| `damping` | Damper 黏滞系数 C | 仅 Damper 类；缺省 `0` |
| `dampingExponent` | Damper 速度指数 α | 缺省 `1`；`0 < α ≤ 2` 量级，有限 |
| `curve` | `multi-linear-elastic` / `multi-linear-plastic` 曲线点列 | 位移严格升序；至少一个点；单位按自由度 |
| `hysteresis` | `multi-linear-plastic` 滞回模型 | `kinematic` / `takeda` / `pivot` |
| `opening` | Gap / Hook 初始开口 | U 为 m，R 为 rad；有限、非负 |
| `yieldStrength` | 塑性 / 隔震类型屈服强度 Fy | N 或 N·m；有限、非负 |
| `postYieldStiffnessRatio` | 屈服后刚度比 α | 有限、非负 |
| `yieldExponent` | Plastic Wen 屈服指数 n | 缺省 `1`；有限、正 |
| `stiffnessDegradation` / `strengthDegradation` | 滞回退化参数 | 按类型文档；缺省 `0` / `1`（以实现与类型文档为准） |
| `radius` | 摩擦摆滑动面半径 | 仅摩擦摆类；有限、正 |
| `frictionCoefficientSlow` / `frictionCoefficientFast` | 慢 / 快摩擦系数 | 仅摩擦摆类；有限、非负 |
| `rateParameter` | 摩擦系数随速度变化的速率参数 | 仅摩擦摆类 |
| `uplift` / `upliftClearance` | 是否允许上拔及上拔间隙 | 仅摩擦摆类 |
| `tensionStiffness` / `tensionYieldStrength` | T/C 摩擦摆 / 抗拉参数 | 仅 `tc-friction-isolator` 等 |

- 每个类型只读取自己定义的字段；不属于该类型的字段不得改变结果（校验器可提示无效果字段）。`multi-linear-plastic` 的骨架以 `curve` 为权威，`hysteresis` 选择滞回规则；`yieldStrength` / `postYieldStiffnessRatio` 主要用于 Plastic Wen 与隔震类型。
- 方向属性缺省（某自由度没有条目）等价于该自由度不连接 / 无属性，而不是“默认刚度为 1”。校验器对启用的类型至少要求一个有效方向；全空属性为错误。
- `effectiveStiffness` / `effectiveDamping` 是**线性分析的代表值**，不是对非线性本构的近似替代；两者与非线性参数必须同时满足各自约束（[ADR-0101](0101-nonlinear-link-and-nonlinear-time-history.md)）。

### D4 质量、自重、转动惯量、P-Delta 与频变属性

`LinkPropertyDef` 的全局字段：

| 字段 | 含义 | 缺省 |
|---|---|---|
| `mass` | 平动质量（kg），参与动力质量矩阵 | `0` |
| `weight` | 自重（N），用于自重 / 恒载等效 | `0` |
| `rotInertia` | 转动惯量 `[rx, ry, rz]`（kg·m²） | `[0,0,0]` |
| `defLength` | 剪切变形参考长度 DefLength（m） | 由实现按 SAP 缺省（1） |
| `defArea` | 参考面积 DefArea（m²） | 由实现按 SAP 缺省（1） |
| `pDelta` | P-Delta 参数 `[PDM2I, PDM2J, PDM3I, PDM3J]`，对应局部 2 / 3 轴弯矩在 I / J 端的分担比例 | 见下 |
| `frequencyDependent` | 频变属性 | 无 |

- `pDelta` 采用 SAP 的四项语义（共享契约 2026-12-31 修订），**I / J 两端不同可保真**；缺省按 SAP 的零值 / 默认因子处理。S2K 01 GENERAL 的四列可无损往返（[ADR-0102](0102-s2k-link-roundtrip-and-acceptance.md)）。
- `mass` 与 `rotInertia` 参与 Link 单元的一致质量矩阵（或 SAP 约定的集中质量近似）；`weight` 参与自重荷载，不重复计入材料密度自重。
- `frequencyDependent` 结构：
  - `frequencies`：Hz，严格升序；
  - `stiffness`：每频率一个 36 元素 6×6 行主序矩阵（局部系）；
  - `damping`：每频率一个 36 元素 6×6 行主序矩阵；
  - 用于稳态谐波（`steady-state`）与频域分析；与 `linkPropertyId` 一起通过 S2K `LinkFDProp` 关联。频率覆盖范围外的行为由实现定义但必须显式告警，不得静默取 0 或静默外推。

### D5 Link 构件字段

`DocumentMemberV8`（`kind: 'link'`）新增 / 变更：

```ts
readonly linkPropertyId?: string   // v10 当前必须给出非空且存在于 linkProperties 的 id（校验器强制）
readonly beta?: number             // Link Angle（局部 1 轴旋转角，弧度；v10 对 link 生效）
readonly linkAxes?: { x: Point3; y: Point3 }  // 零长 / 显式局部轴
readonly linkGround?: boolean      // 1-joint 落地 Link
```

- 每个 Link 都必须引用一条存在于 `linkProperties` 的属性；构件级 `stiffness` 不是 v10 字段。缺少 `linkPropertyId` 报 `member-link-property-required`，出现 `stiffness` 报 `member-link-stiffness-not-applicable`，`linkPropertyId` 悬空仍是硬校验错误（不能回退到六刚度）。
- 历史数据（v9 与早期 v10 内联六刚度）只在迁移入口转换为 `linear` 属性定义（见 ADR-0099 D4 修订）；v6 只读投影为了输出旧格式仍可能写 `stiffness`，那只是历史视图，不是当前 v10 输入兼容。
- `beta` 对 Link 生效（v9 的 Link 没有局部轴语义）；单位弧度，绕局部 1 轴，按右手法则。
- `linkAxes.x` / `linkAxes.y` 必须非零且不平行；局部 3 轴由 `x × y` 得到，内核做正交化。
- `linkGround` 只对 1 个 joint 的 Link 合法；`MEMBER_JOINT_COUNTS_V7.link` 允许 `[1, 2]`。

### D6 局部轴语义

| 构件形态 | 局部 1 轴 | 局部 2 / 3 轴 | `beta` |
|---|---|---|---|
| 2 节点、非零长 | `unit(p2 - p1)` | 按 SAP frame 规则由端点方向与全局 Z 构造，右手系；与框架构件的局部轴同源（ADR-0021 / ADR-0053 D4） | 绕局部 1 轴旋转 |
| 2 节点、零长（两 joint 同坐标） | 有 `linkAxes` 时取其 `x`；否则取全局 X | 有 `linkAxes` 时取其 `y` 正交化；否则局部 2/3 取全局 Y/Z | 有 `linkAxes` 或默认全局轴时绕局部 1 轴旋转（默认即绕 X） |
| 1 节点、落地 | 有 `linkAxes` 时取 `x`；否则全局 X | 有 `linkAxes` 时取 `y`；否则全局 Y/Z | 绕局部 1 轴；缺省全局轴 |

- 零长 Link 用**两个不同 joint id、相同坐标**表达；v7/v8 起 joint 是一等实体，允许同坐标不同 id。派生、求解、导入导出与删点引用检查**不得把它们合并**；ID 身份优先于坐标。
- 1 节点落地 Link：`joints` 只有一个 joint，它就是 i 端，j 端为地；`linkGround` 必须为 `true`。1 节点但 `linkGround` 不为 true 是校验错误。1 节点 + `linkGround` + 2 个 joint 同时给出也是校验错误。
- 1 节点线性的实现可以是节点弹簧或虚拟固定节点；**非线性 1 节点 Link 必须由内核显式支持**，不得用巨刚度伪造接地。
- `linkAxes` 是“显式方向”，不是对端点方向的替代：2 节点非零长 Link 仍以端点方向为局部 1 轴；若要改方向，用 `beta`。
- 局部轴的符号 / 旋转方向沿用 ADR-0021 的 `(u,v,w)` 与 SAP 1/2/3 对应关系；`beta` 的正方向按 SAP 右手定则。

### D7 固定自由度（`fixed`）的约束语义

- SAP 的 `Fixed=Yes` 表示该自由度相对变形为零（两端对应自由度固结），**不是**“刚度很大”；`fixed` 必须用约束（MPC / 合并自由度 / 专用约束）实现。
- 约束实现不得破坏既有 `addMPC` 的语义；同一节点 / 自由度上的多个约束须按求解器既有优先级检查冲突。
- 线性与非线性分析中，`fixed` 方向不参与本构积分；其反力由约束给出。
- 全部 6 个自由度 `fixed` 等价于刚接 Link；不得用“每个方向 1e15”之类的巨刚度代替，否则会造成病态矩阵与错误反力 / 频率。

### D8 6×6 耦合线性（`coupled-linear`）

- `coupled-linear` 必须提供 `coupledStiffness`：36 个数的 6×6 对称矩阵，行主序、局部坐标系；可选 `coupledDamping` 同样 36 个数。
- 校验：长度必须为 36；矩阵对称（容差内）；默认要求半正定；若实现按 SAP 风格容许负对角并降级为 warning，须在实施记录中登记，**不得静默**。
- 全局装配：`K_global = Rᵀ K_local R`（`R` 为局部轴到全局的旋转）；阻尼同理。存在完整矩阵时使用完整矩阵，不再重复叠加 `directions[*].effectiveStiffness` 的对角项；`directions` 中可保留有效阻尼 / fixed 等标记，但不得造成双重计数。
- `type: 'linear'` 不应携带 `coupledStiffness` / `coupledDamping`；若出现，按校验错误处理（或由实现规范化为 `coupled-linear` 并在文档中登记，不得静默混用）。
- `coupled-linear` 是线性属性；非线性分析不使用它的非线性本构。

### D9 S2K Link 表清单（导入 / 导出）

- 构件连通与指派：
  - `CONNECTIVITY - LINK`：`Link`、`JointI` / `JointJ`（1 节点用 `Joint`）、`Length`、`CentroidX/Y/Z`、`GUID` 等；1 节点 Link 由 `LinkJoints=SingleJoint` 标识（导入兼容 `OneJoint` / `SingleJoint`；导出先写 `SingleJoint`，以目标 SAP 版本真实导出为准）；
  - `LINK PROPERTY ASSIGNMENTS`：`Link`、`LinkType`、`LinkJoints`、`LinkProp`、`LinkFDProp`、`PropMod`。
- Link 属性定义分表（01–10）：
  - `LINK PROPERTY DEFINITIONS 01 - GENERAL`
  - `LINK PROPERTY DEFINITIONS 02 - LINEAR`
  - `LINK PROPERTY DEFINITIONS 03 - MULTILINEAR`
  - `LINK PROPERTY DEFINITIONS 04 - DAMPER`
  - `LINK PROPERTY DEFINITIONS 05 - GAP`
  - `LINK PROPERTY DEFINITIONS 06 - HOOK`
  - `LINK PROPERTY DEFINITIONS 07 - RUBBER ISOLATOR`
  - `LINK PROPERTY DEFINITIONS 08 - SLIDING ISOLATOR`
  - `LINK PROPERTY DEFINITIONS 09 - PLASTIC (WEN)`
  - `LINK PROPERTY DEFINITIONS 10 - PLASTIC (KINEMATIC)`
- 频变属性：
  - `LINK FREQUENCY DEPENDENT PROPERTIES 01 - GENERAL`
  - `LINK FREQUENCY DEPENDENT PROPERTIES 02 - DETAILS`
- 局部轴：
  - `LINK LOCAL AXES ASSIGNMENTS 1 - TYPICAL`（`Link`、`Angle`、`AdvanceAxes`）
  - `LINK LOCAL AXES ASSIGNMENTS 2 - ADVANCED`（高级轴参考向量；列名以真实 SAP 导出为准）
- 1 节点 Link：`LINK PROPERTY ASSIGNMENTS` 的 `LinkJoints=SingleJoint`（导入兼容 `OneJoint` / `SingleJoint`；导出先写 `SingleJoint`），连通表使用单 `Joint` 列；导入为 `joints.length === 1` + `linkGround: true`。

逐列映射、`LinkType` 与 v10 类型的对应、未知字段 / 失败策略、round-trip 验收见 [ADR-0102](0102-s2k-link-roundtrip-and-acceptance.md)。本 ADR 只确定：**Link 表不得再被计入“跳过”，导入的属性写为 `linkProperties`、构件写 `linkPropertyId`；导出反向。导出只为可导出的 `linkPropertyId` 写属性定义，不再合成 `linear` 属性，也不把缺失 / 不可导出的连接内联导出。**

### D10 未知类型与非法参数：fail-closed

- 未知 `LinkType`、引用但缺少对应定义分表、定义参数非法、指派引用不存在的属性、频变属性结构非法：按候选文档错误处理，**整份导入拒绝**，报告明确列出 Link 名 / 属性名 / 类型 / 原因；不得降级为 `linear`、不得静默跳过、不得部分导入。
- 已知表的未知列 / 未知可选键：给 warning（按表名 / 字段汇总 + 示例），不阻断导入；round-trip 不保证保留这些未知字段。
- 新增错误码在 [ADR-0102](0102-s2k-link-roundtrip-and-acceptance.md) 定义（如 `s2k-link-type-unsupported`、`s2k-link-table-missing`、`s2k-link-definition-invalid`、`s2k-link-property-missing`）。
- 推导层不得读取未知类型并猜测其线性刚度；未知 / 非法属性在校验阶段拒绝，不能进入 IR。

### D11 与 ADR-0077 / ADR-0096 / 桥梁插件边界的关系

- [ADR-0077](0077-general-surface-load-transfer.md) 的先例是“纯新增可选字段且语义不变时不升版本”。Link 属性库与不等翼缘不属于该情形：它们改变了 Link / 截面构件的必填字段与解释方式，旧程序会静默忽略，因此由 [ADR-0099](0099-document-v10-and-migration.md) 升 v10。
- ADR-0077 的面荷载导荷链路不受本 ADR 影响；Link 不作为面荷载导荷目标，导荷规则不变。
- 依 [ADR-0096](0096-bridge-design-suite-architecture.md)，Link 属性库属于**通用力学契约层**，不是桥梁插件私有字段：隔震支座、阻尼器等是桥梁 / 房建共用的通用能力；桥梁插件边界、`bio-suite-bridge` 分发方式与“特化不参与派生”均不改变。

---

## 被否方案

1. **继续只保留六对角 `stiffness`，把其他能力放进插件私有 sidecar。** 不影响文档版本，但影响 `inputHash` / 跨工具一致性，且 S2K 导入会丢属性；Link 是通用力学对象，必须进文档。
2. **把 `linkProperties` 做成自由 `metadata` 袋。** 字段不透明、校验弱、哈希与派生无法覆盖；违背 ADR-0096 §4 的“参数自包含且进 IR”原则。
3. **6×6 耦合用六个独立对角线近似。** 丢失弯剪 / 质量耦合，SAP 对照结果会错且无告警；必须保留完整 36 元素矩阵。
4. **`fixed` 用 1e15 巨刚度实现。** 造成病态矩阵、错误模态频率与反力；必须用约束。
5. **零长 Link 靠错开 1 mm 坐标绕过。** 会让几何、支座、显示与导出出现假长度；v7 的 joint 身份已经允许同坐标不同 id，必须直接支持。
6. **1 节点 Link 一律用虚拟固定节点近似（包括非线性）。** 线性可作为实现细节，但非线性必须由内核按真实对地约束积分；否则隔震 / 阻尼器的接地边界错误。
7. **未知 LinkType 按普通线性弹簧导入并附 warning。** SAP 的 Gap / Damper / 隔震被当作线性弹簧会产生数量级错误；fail-closed。
8. **把 Link 属性表继续列在 `skipped` 里，仅计数。** 含 Link 的模型导入后缺连接，比明确拒绝更危险；v10 必须真正导入或拒绝。
9. **为 Link 属性再开一个顶层集合 `links[]`。** v7 起 Link 已在构件集合中；重新引入独立数组会拆裂拓扑 / 编组 / 撤销语义。
10. **HDRB / T-C 分表未确认时静默映射到已知类型。** 参数语义不同，必须按真实导出行核实并 fail-closed。

---

## 后果与风险

- **正向**：Link 从“六对角线性弹簧”升级为可表达 SAP Link 属性库的通用连接单元；S2K 含 Link 模型不再结构性丢连接；Link 字段有唯一文档真相与 `inputHash` 覆盖。
- **代价 / 风险**：
  1. `linkProperties` 与每个构件的 `linkPropertyId` 增加文档体积与引用校验；属性改名 / 删除需检查引用。
  2. 局部轴的退化情形（零长、1 节点、竖直 2 节点）最容易出错，必须有手算 / SAP 对照测试。
  3. `fixed` 约束与既有 MPC / 支座约束的交互需专门回归；不能破坏既有 `addMPC`。
  4. 1 节点非线性 Link、频变属性、HDRB / T-C Friction 的 S2K 分表依赖内核与真实 SAP 导出；在核实前文档与实现必须保留明确的“不支持 / 待核实”标记。
  5. 未知字段不被 round-trip 保留；SAP 新版本新增列会触发 warning 而非静默。
- **验收要点**：
  - `linkProperties` 引用完整性、唯一 id、类型枚举、每方向必填 `effectiveStiffness` 的校验；
  - 2 节点 / 零长 / 1 节点三种局部轴与 SAP 的 1/2/3 轴一致；
  - 6×6 耦合矩阵装配 `Rᵀ K R` 与转角 / 平动耦合手算一致；
  - `fixed` 约束下相对位移为零、反力正确、模态无病态；
  - S2K Link 全套表 round-trip 与未知类型 fail-closed 见 ADR-0102；
  - 旧 `addLink` / 旧 `solveTransient` 对既有模型结果逐位不变（ADR-0101）。

---

## 实施现状（2026-12-31）

- **已实现**：v10 `LinkPropertyDef` 12 种类型契约、方向属性、6×6 耦合、mass/rotInertia/weight、`linkPropertyId`/`linkAxes`/`linkGround`/`beta`、LinkProperty CRUD（store + HTTP `/api/struct/definitions/link-property` + 前端对话框 + AI 工具）、1-joint 落地 Link（派生为虚拟固定结点 + link）、零长双身份 joint Link、同坐标不合并、2D 含 Link 显式拒绝、S2K Link 01–10/频变/连通/赋值/典型 Link Angle 导入导出、UI 与 AI 工具。
- 2027-01-02：移除当前 v10 的成员级 `stiffness` 兼容输入；`/api/struct/links` 与 `struct.add_link` / `struct.update_link` 只接受 `linkPropertyId`，校验器报 `member-link-property-required` / `member-link-stiffness-not-applicable`；S2K 导出不再为只有旧 `stiffness` 的连接合成 `linear` 属性（见 ADR-0099 D4 修订）。
- **明确限制（不静默冒充）**：
  - `fixed` 方向当前由内核 MPC/solver 约束实现，仅在**线性静力/施工阶段等支持 MPC 的路径**可用；模态/瞬态/非线性/反应谱/P-Δ/弧长中带 fixed 的 Link 显式报错（不改为巨刚度）。
  - `pDelta` 四项已解析/存储并可 S2K 往返，但**内核几何刚度未实现**，非零时显式 `NOT_IMPLEMENTED`。
  - S2K 高级 Link 局部轴表（`LINK LOCAL AXES ASSIGNMENTS 2` / `AdvanceAxes=Yes`）只告警不映射 `linkAxes`；`linkAxes` 导出不保留；`DJ`/`StiffDFact`/`PropMod` 等无 v10 对应字段只告警；`GROUPS 2` 的 Link 编组仍沿用既有未支持限制。
  - HDRB（高阻尼橡胶）与 T/C Friction 的 S2K 分表真实字段仍需按目标 SAP 版本导行核实。

---

## 关联

- 版本门与迁移：[ADR-0099](0099-document-v10-and-migration.md)
- 非线性本构与非线性时程：[ADR-0101](0101-nonlinear-link-and-nonlinear-time-history.md)
- S2K 逐表映射与验收：[ADR-0102](0102-s2k-link-roundtrip-and-acceptance.md)
- 旧 S2K 契约：[ADR-0053](0053-s2k-import.md)、[ADR-0055](0055-s2k-export.md)
- 符号 / 局部轴：[ADR-0021](0021-sign-conventions.md)
- 桥梁边界与可选字段先例：[ADR-0096](0096-bridge-design-suite-architecture.md)、[ADR-0077](0077-general-surface-load-transfer.md)
- 持久化字段：[`struct-persistence-schema.md`](../struct-persistence-schema.md)
