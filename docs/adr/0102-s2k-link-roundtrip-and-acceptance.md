# ADR-0102：S2K Link 逐表映射、未知字段处理与 round-trip 验收

- **状态**：已接受（实施中；2027-01-02 修订：导出不再为只有旧 `stiffness` 的连接合成 `linear` 属性）
- **日期**：2026-12-31
- **影响**：
  - `examples/bio-demo-web/src/s2k-import.ts`：读取 Link 全套表、属性定义、指派、局部轴、频变属性、1 节点 Link；不等翼缘 `t2b/tfb` 与 SD Section 单 I 保真；
  - `examples/bio-demo-web/src/s2k-export.ts`：导出上述表，真实写出下翼缘，1 节点 / 零长 / 耦合 / 频变 Link 的往返；
  - 校验器 / 导入报告：新增 Link 相关错误码与未知字段告警；
  - 验收：S2K round-trip、CSI Group 6 对照、SDOF 解析解、守恒与滞回耗能、旧模型回归。
- **关联**：[ADR-0053](0053-s2k-import.md)（S2K 导入基线，本文修订其 Link 跳过与 `t2b/tfb` 行为）、[ADR-0055](0055-s2k-export.md)（S2K 导出基线，本文修订其 Link 排除与不等翼缘 SD 回退）、[ADR-0099](0099-document-v10-and-migration.md)、[ADR-0100](0100-link-properties-local-axes-and-s2k-contract.md)、[ADR-0101](0101-nonlinear-link-and-nonlinear-time-history.md)、[ADR-0083](0083-desktop-update-ai-images-bim-io-audit.md)（v10 前的最小 `t2b/tfb` 修复）
- **共享契约**：[`docs/plans/struct-link-suite-v10-implementation.md`](../plans/struct-link-suite-v10-implementation.md)
- **关联计划**：[`docs/plans/struct-v10-asymmetric-i-section.md`](../plans/struct-v10-asymmetric-i-section.md)

---

## 背景

本地真实样例 `samples/shantou.s2k`（`CurrUnits=N, mm, C`）含完整 Link 数据：

| 表 | 样例内容 |
|---|---|
| `LINK PROPERTY DEFINITIONS 01 - GENERAL` | `LIN1`、`rigid`、`TMD`、`VDWX`、`VDWY`；`LinkType=Linear` 或 `Damper - Exponential`；`Mass`、`Weight`、`RotInert1/2/3`、`DefLength`、`DefArea`、`PDM2I/2J/3I/3J`、`StiffDFact` |
| `LINK PROPERTY DEFINITIONS 02 - LINEAR` | `Link`、`DOF`、`Fixed`、`TransKE`、`TransCE` |
| `LINK PROPERTY DEFINITIONS 04 - DAMPER` | `Link`、`DOF`、`Fixed`、`NonLinear`、`TransKE`、`TransCE`、`DJ`、`TransK`、`TransC`、`CExp` |
| `CONNECTIVITY - LINK` | `Link`、`JointI`、`JointJ`、`Length`、`CentroidX/Y/Z`、`GUID` |
| `LINK PROPERTY ASSIGNMENTS` | `Link`、`LinkType`、`LinkJoints=TwoJoint`、`LinkProp`、`LinkFDProp=None`、`PropMod` |

`CONNECTIVITY - LINK` 在样例里多达数千条；v10 前导入器把它与 `LINK PROPERTY DEFINITIONS` / `LINK PROPERTY ASSIGNMENTS` 作为“不导入”表计数（ADR-0053 D7）。本 ADR 的目标是：

1. 导入不再结构性丢失 Link；
2. 导出能被自身导入器读回，参数等价；
3. 未知 LinkType / 缺分表 / 非法参数 fail-closed；
4. 工字型 `t2b/tfb` 与 SD Section 单 I 保真；
5. 形成可复现的验收基准。

---

## 决策

### D1 导入：表驱动、按 LinkProp 组装

导入顺序：

1. 解析 `LINK PROPERTY DEFINITIONS 01 - GENERAL`，取得 `Link` 名称、`LinkType` 与通用字段；
2. 按 `LinkType` 读取对应分表（Linear / Multilinear / Damper / Gap / Hook / Rubber / Sliding / Plastic …），汇总每个 `Link` 的方向属性；
3. 读取 `LINK PROPERTY ASSIGNMENTS`，把每个 Link 对象关联到 `LinkProp`（及 `LinkFDProp`）；
4. 读取 `CONNECTIVITY - LINK`，把 Link 对象变成 `members[]`（`kind:'link'`）；
5. 读取 `LINK LOCAL AXES ASSIGNMENTS 1/2`，写 `beta` / `linkAxes`；
6. 读取 `LINK FREQUENCY DEPENDENT PROPERTIES 01/02`，写 `frequencyDependent`；
7. 按既有 S2K 单位白名单换算为 SI，再走候选文档校验。

映射原则：

- 属性名 `Link` → `linkProperties[].name`；`LinkProp` → 构件的 `linkPropertyId`。`id` 由导入器生成并保证唯一（生成规则与截面 / 材料一致，`name` 保留 SAP 名）；导出按 `name` 还原 `LinkProp`。
- Link 对象名 `Link` → `members[].name`；`JointI/JointJ` → `members[].joints`；1 节点用单 `Joint` 并写 `linkGround: true`。
- `LinkJoints=TwoJoint` 必须有两个不同 joint id（坐标可相同，即零长 Link）；`LinkJoints=SingleJoint`（导入同时识别 `OneJoint`）时必须只有一个 joint（`linkGround: true`）。与连通表列数不一致是错误，不猜。
- `pDelta` 读 `PDM2I/PDM2J/PDM3I/PDM3J` 四项，写入 `[PDM2I, PDM2J, PDM3I, PDM3J]`；I / J 两端不同可保真（共享契约 2026-12-31 修订）。
- `Mass`、`Weight`、`RotInert1/2/3`、`DefLength`、`DefArea` 直接映射；`Weight` 为力（N），`Mass` 为质量（kg），按单位因子换算。
- `Color`、`GUID`、`Notes`、`CentroidX/Y/Z`（连通表）、`PropMod`、`StiffDFact` 等显示 / 标识 / 派生字段不进入文档；`Color` / GUID / Notes / Centroid / PropMod 按显示信息忽略，`StiffDFact` 在样例中为 1（默认）时忽略、非 1 时给 warning（当前契约未建模该字段；若后续确认其参与刚度，必须升级为显式映射或 fail-closed，不得静默吞掉）。
- `Fixed=Yes` → `directions[dof].fixed = true`（约束语义，见 ADR-0100 D7）；`Fixed=No` 且 `NonLinear=No` → 线性方向，读 `TransKE` / `RotKE` 写入 `effectiveStiffness`，`TransCE` / `RotCE` 写入 `effectiveDamping`；`NonLinear=Yes` → 读 `TransK` / `RotK` 等写入非线性 `stiffness` 及类型专属参数，同时 `TransKE/TransCE` 仍作为线性代表值。
- 02 LINEAR 中 `DOF` 为单 DOF 时写对角 `effectiveStiffness`；`DOF` 为 `U1U2`、`U1R1` 等对子时写 `coupledStiffness` 的对应项，并设 `type: 'coupled-linear'`。`coupledDamping` 同理按耦合行 / 对应列组装。缺省（未出现的项）为 0，校验对称。
- 04 DAMPER：`TransK` → `stiffness`，`TransC` → `damping`，`CExp` → `dampingExponent`；`TransKE/TransCE` → `effective*`；`Damper - Exponential` 与 `Damper` 都归入 `damper`，后者 α=1。
- 03 MULTILINEAR：`Type=Elastic` → `multi-linear-elastic`；`Type=Plastic` → `multi-linear-plastic`，`Hysteresis` 映射 `kinematic/takeda/pivot`（大小写归一）；曲线点列写 `curve`（位移严格升序，原单位换算）。缺失 / 未知 `Hysteresis` 按 Kinematic 并 warning（若 SAP 实际缺省不同，以真实导行为准）。
- 05/06 GAP/HOOK：`opening` 与 `stiffness` 按对应列；`NonLinear`、`Fixed`、`TransKE/TransCE` 同上。
- 07 RUBBER ISOLATOR、08 SLIDING ISOLATOR、09 PLASTIC (WEN)、10 PLASTIC (KINEMATIC)：按 SAP 字段映射到 ADR-0100 D3 的对应参数；10 表 → `multi-linear-plastic` + `hysteresis:'kinematic'`（参数等价优先于表号保真）。
- 1 节点 Link：`LinkJoints=SingleJoint`（导入兼容 `OneJoint`）+ 单 `Joint` → `joints:[joint]`, `linkGround:true`。线性 1 节点 Link 可由节点弹簧 / 虚拟固定节点实现；非线性 1 节点 Link 必须由内核支持（ADR-0100 D6）。
- Link 局部轴：`LINK LOCAL AXES ASSIGNMENTS 1 - TYPICAL` 的 `Angle`（度）→ `beta`（弧度）；`AdvanceAxes=Yes` 时读 2 - ADVANCED 的轴参考向量并写 `linkAxes`。高级轴列名（如参考向量 / 平面参考向量）**以真实 SAP 导行为准**；无法唯一确定轴时保留 `beta` 并显式 warning，不猜方向。
- 频变属性：`LINK FREQUENCY DEPENDENT PROPERTIES 01 - GENERAL` 建属性；`02 - DETAILS` 的 `Frequency`、`DOF`、`TransK/RotK`、`TransC/RotC` 及各耦合项按 36 元素矩阵组装为 `frequencyDependent.stiffness/damping`；频率必须严格升序，否则 `s2k-link-frequency-invalid`。
- 导入后的 Link 属性一律写 `linkProperties`，构件写非空且存在于属性库的 `linkPropertyId`；不再写构件级 `stiffness`。当前 v10 校验也会拒绝成员级 `stiffness`（`member-link-stiffness-not-applicable`），导入不提供任何内联刚度分支。属性库 id / name 唯一。

> **`LinkJoints` 口径（已与 lead 确认）**：SAP 旧版数据库手册把 `LinkJoints` 写成 `SingleJoint` / `TwoJoint`，部分新版资料使用 `OneJoint`。导入同时识别 `OneJoint` 与 `SingleJoint`（大小写 / 版本容错）；导出先写 `SingleJoint`（1-joint）/ `TwoJoint`（2-joint），以目标 SAP 版本的真实导出为准。未知取值不得当作 `TwoJoint` 处理。

### D2 导出：反向映射与可读性

导出以导入器实际读取的键为契约（沿用 ADR-0055 D1）：

- 每个可导出的 Link 都必须有 `linkPropertyId`，按引用属性导出 `LINK PROPERTY DEFINITIONS 01 - GENERAL` + 对应类型分表。**不再有**“只有旧 `stiffness`、没有 `linkPropertyId` 的连接合成一条 `linear` 属性并导出”的 fallback，也不内联导出成员级刚度；`linkPropertyId` 缺失或引用的属性不可导出时，按现有错误 / 跳过语义处理（`link-property-missing` / `link-property-not-exported` 等），不猜造属性。
- `LINK PROPERTY ASSIGNMENTS` 写 `Link`、`LinkType`、`LinkJoints`、`LinkProp`、`LinkFDProp`、`PropMod`；`LinkProp` 用属性 `name`。
- `CONNECTIVITY - LINK` 写 `Link`、`JointI/JointJ`（1 节点用 `Joint`）、`Length`、`CentroidX/Y/Z`、`GUID`；长度 / 形心按当前 joint 坐标计算。
- 1 节点 Link 写 `LinkJoints=SingleJoint`；两节点写 `LinkJoints=TwoJoint`；导出先按此写出，以目标 SAP 版本真实导出为准；1 节点配单 `Joint`，两节点零长 Link 写两个**不同 joint id、相同坐标**的 `JointI/JointJ` + `Length=0`。
- 02 LINEAR：单 DOF 写对角 `TransKE/TransCE`；有 `coupledStiffness` / `coupledDamping` 时按单 / 双 DOF 行（`DOF=U1U2` 等）展开，`LinkType=Linear`，不丢耦合项。非零 `fixed` 方向写 `Fixed=Yes`。
- `beta` 非零时写 `LINK LOCAL AXES ASSIGNMENTS 1 - TYPICAL` 的 `Angle`（弧度 → 度）；`linkAxes` 存在时写 2 - ADVANCED（列名按真实 SAP 导出核实）。
- `frequencyDependent` 写 01 GENERAL + 02 DETAILS 矩阵；`LinkFDProp` 关联。
- 质量 / 自重 / 转动惯量 / DefLength / DefArea / pDelta 四项按 SI 反算回文件单位。
- 未知 / 不可表达的类型或分表（包括尚未核实的 HDRB、T/C Friction 分表）：导出返回显式 `s2k-link-export-unsupported` / 跳过并计数，**不得**写成 `Linear` 近似。核实并实现后纳入 round-trip。
- 工字型：`t2/tf` 写 `flangeWidth/flangeThickness`，`t2b/tfb` 写 `bottomFlangeWidth/bottomFlangeThickness`；等翼缘自然得到 `t2b=t2`、`tfb=tf`。不再使用 ADR-0055 2026-12-26 的“下翼缘 = 上翼缘”临时修复。

**零长 Link 与 joint 合并**：现有导入会把 1 µm 内同坐标的源 joint 合并。对同时作为某条两节点 Link 两端的 **零长 Link**，必须保留两个独立 joint；否则 Link 退化为零长度同节点，语义丢失。导入时对这类端点不参与坐标吸附（或合并后保证两端仍是不同 joint），并在报告计数 / warning 中说明；导出时同坐标的两行 joint 是合法的零长 Link 表达，不应触发普通 `joint-coordinate-duplicate` 告警（或降级为 info）。这是对 ADR-0053 P23 修订“1 µm 坐标吸附”的例外，仅限零长 Link 两端。

### D3 `LinkType` 与 v10 `LinkPropertyType` 对应

| SAP `LinkType`（含派生表） | v10 类型 | 说明 |
|---|---|---|
| `Linear`（02 LINEAR 仅单 DOF） | `linear` | 六对角 `effectiveStiffness` / `effectiveDamping` |
| `Linear`（02 LINEAR 含 `U1U2` 等对子行） | `coupled-linear` | 组装 6×6 `coupledStiffness` / `coupledDamping` |
| `MultiLinear Elastic` | `multi-linear-elastic` | 03 表 `Type=Elastic` |
| `MultiLinear Plastic` | `multi-linear-plastic` | 03 表 `Type=Plastic` + `Hysteresis` |
| `Plastic (Kinematic)` | `multi-linear-plastic` | 10 表；`hysteresis:'kinematic'` |
| `Gap` | `gap` | 05 表 |
| `Hook` | `hook` | 06 表 |
| `Damper` / `Damper - Exponential` | `damper` | 04 表；`CExp` → `dampingExponent` |
| `Plastic (Wen)` | `plastic-wen` | 09 表 |
| `Rubber Isolator` | `rubber-isolator` | 07 表 |
| High Damping Rubber Isolator（若 SAP 以独立 LinkType 导出） | `high-damping-rubber-isolator` | 分表 / LinkType 文本以真实导行核实；未识别时 fail-closed |
| `Sliding Isolator` / `Friction Isolator` | `friction-isolator` | 08 表 |
| `T/C Friction Isolator` | `tc-friction-isolator` | 分表 / LinkType 文本以真实导行核实；未识别时 fail-closed |
| 其他 / 未知 | — | `s2k-link-type-unsupported`，整份导入拒绝 |

> **契约开放项（已回报 lead）**：共享契约的 S2K 表清单列出 01–10 与频变表，但未固定 HDRB 与 T/C Friction 的分表编号 / LinkType 拼写；不同 SAP 版本可能用 `Rubber Isolator` 选项或新分表表达。本 ADR 要求按真实导行核实；在此之前，识别到但无法完整解析的类型按 fail-closed 处理，不静默当作线性。

### D4 工字型不等翼缘与 SD Section

- 直接 `I/Wide Flange`：`t2` → `flangeWidth`、`tf` → `flangeThickness`、`tw` → `webThickness`、`t3` → `height`、`t2b` → `bottomFlangeWidth`、`tfb` → `bottomFlangeThickness`。
- `t2b` 与 `tfb` **都存在**：保留真实上下翼缘；数值须满足六尺寸几何约束，否则按畸形截面处理并报错 / 跳过（与既有非法尺寸策略一致）。
- 两列**都缺失**：按旧文件兼容处理，视为等翼缘（`bottom = top`）并给 info 级 warning；不是静默补列。
- **只缺一列**或数值非法：按畸形行显式告警并跳过该截面，不猜另一个；引用它的构件随后按既有缺截面规则报出，不能悄悄用上翼缘。
- SD Section：读 `TopWidth/BotWidth/TopThick/BotThick`：
  - 单个 I 形状、无其他形状 / 偏移且局部几何可确定：直接生成不等翼缘 I part，**不再取平均**；
  - 多形状、非正交旋转或无法确定局部几何：继续走等效 General 特性（`properties`），但保留明确 warning，说明哪些数据没有几何保真；
  - 不用“上、下翼缘平均”冒充单 I 保真。
- 导出：原生 I part 一律写 `I/Wide Flange` 并写齐 `t2/tf/t2b/tfb`；不再因为“不等翼缘”退回 SD Section。其他形状（`channel/tee/angle/zed/polygon/composite` 等）的 SD 回退策略按 ADR-0055，不变。

### D5 未知字段与失败策略（错误码）

**整份导入拒绝（候选校验 error）**：

| 错误码 | 触发 | 报告内容 |
|---|---|---|
| `s2k-link-type-unsupported` | LinkType 未知 / 不受支持 | Link 属性名、LinkType、对象名 |
| `s2k-link-table-missing` | 引用了某类型但缺少必需定义分表 | 表名、Link 属性名、LinkType |
| `s2k-link-definition-invalid` | 参数非法（刚度 / 质量 / 阻尼 / 曲线 / opening / 频率等） | 属性名、字段、值、原因 |
| `s2k-link-property-missing` | `LinkProp` 指向未定义属性；`LinkFDProp` 指向未定义频变属性 | Link 对象、属性名 |
| `s2k-link-connectivity-invalid` | `LinkJoints` 与 `JointI/JointJ`/`Joint` 不一致、缺 joint、重复 Link 名 | Link 对象、原因 |
| `s2k-link-frequency-invalid` | 频变属性缺少 02 DETAILS、频率非严格升序、矩阵长度 / 对称性非法 | 属性名、频率、原因 |

**warning（不阻断，但报告）**：

| 告警码 | 触发 |
|---|---|
| `s2k-link-unknown-field` | 已知 Link 表中的未知列 / 键（按表名 / 字段汇总 + 示例）；不保证 round-trip 保留 |
| `s2k-link-pdelta-*` | P-Delta 列缺失 / 非数字等非致命情况（若无法按缺省值处理，则升级为 `s2k-link-definition-invalid`） |
| `s2k-section-flange-columns-missing` | `t2b/tfb` 两列都缺（info 级，按等翼缘兼容） |
| `s2k-section-flange-malformed` | 只缺一列 / 非法值；该截面跳过 |
| `s2k-link-advanced-axes-approximated` | 高级轴无法唯一解析，保留可确定的 `beta` 并说明 |
| `s2k-link-zero-length-joints-kept` | 为零长 Link 保留同坐标的两个 joint（info） |

规则：

- 任何“原本会被当作线性弹簧”的未知类型 / 缺分表 / 非法参数都必须命中上表 error，不进入候选文档；这是 fail-closed 的核心。
- 已知表的未知字段只给 warning，不让 SAP 新版本的附加列阻断导入；但未知字段不会被文档保留，导出不保证再现。
- 报告的 `warnings` / `errors` 必须包含 Link 名、属性名、类型与原因；错误响应沿用 ADR-0053 的 422 聚合 message / `summary` / `rootCauses` 风格。
- 导入的候选校验仍走 `validateDocumentForOpen`（v10）+ 派生门禁；Link 属性错误在候选校验阶段汇总，不产生半成功导入。

### D6 验收基准

**1. S2K round-trip**

- 导入 → 导出 → 再导入：joint 坐标、Link 连通（含 1 节点 / 零长）、属性 `name`、LinkType、方向属性、`fixed`、`effectiveStiffness` / `effectiveDamping`、`stiffness`、`damping` / `dampingExponent`、`curve`、`hysteresis`、`opening`、`yieldStrength` / `postYieldStiffnessRatio` / `yieldExponent`、退化参数、`radius` / 摩擦系数 / `rateParameter` / `uplift`、`tensionStiffness` / `tensionYieldStrength`、`mass` / `weight` / `rotInertia`、`defLength` / `defArea`、`pDelta` 四项、`coupledStiffness` / `coupledDamping`、`beta` / `linkAxes`、`frequencyDependent` 均等价。
- 数值容差：导出数值沿用 12 位有效数字；SI 往返相对误差 ≤ 1e-9（离散参数按绝对容差 1e-12 的对应单位）；字符串 / 枚举精确相等。
- 1 节点 Link 必须保持 `joints.length === 1` + `linkGround: true`；零长 Link 必须保持两个不同 joint id + 同坐标（不得被合并）。
- 未知字段 / 高级轴近似等 warning 必须在报告中可见；带 warning 的 round-trip 不宣称逐字段保留。
- 本地样例回归：
  - `samples/shantou.s2k` 的 Link 表（`LIN1`、`rigid`、`TMD`、`VDWX`、`VDWY`）导入后 Link 数量 / 属性名 / `LinkType` / 方向参数正确；`Damper - Exponential` 的 `CExp`、`DJ`、`TransK`、`TransC` 正确落位；`rigid` 的全 `Fixed=Yes` 为约束而非巨刚度；
  - `samples/GJY-ZJ.s2k` 的 45 条 I/Wide Flange 行（含 `t2b/tfb`）导入后六尺寸与原文一致，导出后 `t2/tf/t2b/tfb` 与输入一致；旧文件缺两列的场景按 info + 等翼缘兼容。

**2. CSI 官方 Group 6（Link）算例**

以 CSI SAP2000 Verification Manual 的 Group 6（Link）为外部基准，至少覆盖：

| 算例 | 覆盖能力 | 验收 |
|---|---|---|
| 6-001 Linear Link with Ramp Loading | 线性 Link、时程加载 | 位移 / 力历程与解析解一致 |
| 6-002 Multi-Linear Elastic Link | MLE | 折线骨架与卸载路径一致 |
| 6-003 Gap Element | Gap 闭合 / 脱离 | 接触时序与最大反力一致 |
| 6-004 Hook Element | Hook 张紧 | 张紧时序与力一致 |
| 6-005 Damper Element Under Harmonic Loading | Damper、α=1 | 位移幅值 / 相位与解析解一致 |
| 6-006 / 6-007 SUNY Buffalo Damper（线性 / 非线性速度指数） | Damper α≠1 | 与公开结果 / 3D-BASIS-ME 对照 |
| 6-008 Plastic Wen Link | Plastic Wen、位移控制非线性静力、Link 局部轴、重力 | 滞回曲线 / 屈服力 / 耗能一致 |
| 6-009 Plastic Kinematic Link | 多折线 / Kinematic 滞回 | 骨架与滞回一致 |
| 6-010 SUNY Buffalo Eight-Story Building with Rubber Isolators | Rubber Isolator、零长 Link、模态 / 非线性时程 | 层位移 / 支座力与公开结果一致 |

- 数值目标：按算例公开容差；无明确容差时，关键响应（位移 / 力 / 加速度 / 滞回面积）相对误差 ≤ 1e-3。算例不可在 CI 自动运行时，至少保留离线对照记录与输入 / 输出文件，并在 CI 中运行其纯文档 / IR 映射与 SDOF 等价小算例。
- 本仓库不把 SAP2000 真机安装作为 CI 前提；以 SAP 公开算例结果 + 本仓库 SDOF 解析解 + 自 round-trip 作为可复现验收。若环境具备 SAP，应追加“导出文件能在 SAP 打开”的人工验收记录。

**3. 单自由度解析解**

- 线性 Link + 斜坡荷载：位移 / 端力解析式；
- MLE：给定折线段的力–位移关系与残余位移（MLE 无塑性残余，逐段验证）；
- Gap / Hook：闭合 / 张紧前后刚度切换与初始开口；
- Damper：简谐位移 `u=U sin(ωt)` 下的力幅值 `C(Uω)^α`（α≠1 的相位 / 波形按数值积分对照）；
- Plastic Wen / 多折线塑性：屈服位移、屈服力、屈服后刚度、循环滞回面积；
- Gap / Hook 与阻尼器组合、摩擦摆滑移 / 上拔、T/C 摩擦受拉的解析或半解析对照。
- 目标：单自由度位移 / 力相对误差 ≤ 1e-6（解析可闭式时），滞回面积相对误差 ≤ 1e-3。

**4. 守恒与滞回耗能**

- 无阻尼弹性自由振动（含线性 Link 与 MLE 在小变形段）：总能量（动能 + 应变能）相对漂移 ≤ 1e-6；HHT-α 数值耗散单独记账。
- 有阻尼 / 滞回：`外部功 = 动能变化 + 应变能变化 + 粘滞耗能 + 滞回耗能 + 数值耗散 + 残差`，各分量相对残差 ≤ 1e-4；滞回环面积与解析 / 逐步积分对照相对误差 ≤ 1e-3。
- 反例守卫：Rayleigh 刚度项作用于非线性切线刚度时会改变耗能；验收必须包含能暴露该错误的测试（构造屈服后段仍使用切线刚度的对照结果，确认与正确结果不同）。
- 状态回退：不收敛子步二分后，Link 状态（塑性位移 / 滑移 / 损伤）与未发生该子步的基准一致；最终结果逐位可复现。

**5. 旧模型回归**

- v9 纯线性 Link 模型（含旧 `stiffness`）经 v9→v10 迁移转换为 `linkProperties` + `linkPropertyId` 后，Link 属性与求解结果与 v9 逐位一致（baseline hash）；`addLink` / `solveTransient` 对既有模型结果逐位不变。这里的旧 `stiffness` 只是迁移输入，不是当前 v10 的兼容字段。
- v9 既有环状 I 截面（等翼缘）在 v10 中 `A/Iv/Iw/J`、形心、纤维、taper 与 v9 逐位一致。
- S2K 旧文件（无 Link 表、无 `t2b/tfb`）导入结果与 v9 既有回归一致；新增 warning 类型不得改变文档数值。
- 旧结果缓存不因 v10 文档版本升级而自动失效；但文档 `inputHash` 因新增字段 / 迁移而变化时应按既有机制过期，不伪造旧结果。

---

## 被否方案

1. **继续跳过 Link 表，仅计数。** 含隔震 / 阻尼器的模型导入后缺连接，比明确拒绝更危险；v10 必须导入或 fail-closed。
2. **未知 LinkType 按 Linear 导入并 warning。** 会把 Gap / Damper / 隔震当线性弹簧，数量级错误；只能拒绝。
3. **缺一个 Link 分表时用 01 GENERAL 的默认值补齐。** 会把“未导出 / 不完整文件”读成“零刚度 / 默认参数”模型；必须报缺表。
4. **只导入 01/02 表，其他类型跳过。** 会让 S2K 含 Damper / Rubber 的模型悄悄丢属性；必须整套表按类型解析，解析不了就拒绝。
5. **`pDelta` 只存两项并在导出时复制 I 端到 J 端。** 会丢 I / J 不同的 SAP 参数；共享契约已改为四项，必须保真。
6. **不等翼缘 SD Section 继续取上、下平均。** 与无损保真目标冲突；单 I 必须直接生成不等翼缘 I part。
7. **`t2b/tfb` 只缺一列时用另一列补齐。** 会猜错几何；必须按畸形行处理。
8. **导出不等翼缘 I 时继续写 SD Section / 省略 `t2b/tfb`。** SAP 会按等翼缘或丢失下翼缘；v10 原生 I 行必须写齐六列。
9. **为零长 Link 合并同坐标 joint（沿用 1 µm 吸附）。** 会让 Link 两端变成同一 joint，丢失独立连接；必须保留双身份。
10. **未知列直接报错。** SAP 新版本新增列会让旧文件全部打不开；未知列应 warning 并忽略，只有未知类型 / 缺分表 / 非法参数才 fail-closed。
11. **导出未知类型时写 Linear 近似并只 warning。** 参数语义改变且不报错；必须显式 unsupported。
12. **把 S2K round-trip 等同于“SAP2000 真机能打开”。** 本机无 SAP 时不能做该验证；文档明确以本仓库导入器 + 公开算例 + 人工记录为验收，避免虚假承诺。

---

## 后果与风险

- **正向**：含 Link 的 S2K 模型不再结构性丢失；工字型不等翼缘可往返；新增错误 / 告警让“导入不完整”立即可见；验收基准覆盖 CSI Group 6、SDOF、能量与旧模型回归。
- **代价 / 已知边界**：
  1. HDRB / T/C Friction 的 SAP 分表与 LinkType 拼写需真实导行核实；核实前这两类按 fail-closed，不能 round-trip；
  2. SAP 高级轴表列名 / 方向约定需核实；核实前保留可解析的 `beta` 并 warning；
  3. 未知字段不保留；SAP 新版本字段可能触发 `s2k-link-unknown-field`；
  4. 零长 Link 的同坐标 joint 不再按 1 µm 合并，导入报告的 `documentJoints` / 计数语义需要相应说明（这是有意的例外）；
  5. 本机无 SAP2000 时不能做“SAP 真机打开”验证；以公开 Group 6 算例、解析解与自 round-trip 为准，人工 SAP 验收另行记录；
  6. `LinkType=Plastic (Kinematic)` 与 03 MULTILINEAR 的 Kinetic 参数等价但导出表号可能不同（例如统一写 10 表）；验收以参数等价为准，不承诺表号逐字保真。
- **回滚**：S2K 导入 / 导出是纯映射，关闭 Link 导入 / 导出分支即可回到 v9 行为（但 v10 文档中的 Link 属性会失去 S2K 往返，需显式 unsupported）。v10 文档不回退（ADR-0099）。

---

## 实施现状（2026-12-31）

- **已实现**：Link 属性表 01–10 + 频变属性表、`CONNECTIVITY - LINK`、`LINK PROPERTY ASSIGNMENTS`、典型 Link Angle 导入导出；1-joint `OneJoint`/`SingleJoint` 识别、导出 `SingleJoint`/`TwoJoint`；未知 LinkType 与未知 `LinkJoints` 显式跳过/告警，不静默按线性；`Fixed=Yes`、`Damper - Exponential`、MLE/MLP(Kinematic)/Gap/Hook/Wen/Rubber/HDRB/Friction/Sliding/T-C 映射；I `t2b/tfb` 与 SD 单 I 保真；Link 与不等翼缘 I 的 round-trip 测试。
- **未验证/限制**：未在真实 SAP2000 开/导验收；高级 Link 局部轴表只告警未映射 `linkAxes`；`linkAxes` 导出不保留；`DJ`/`StiffDFact`/`PropMod`/`StiffLOpt` 等只给 warning；`GROUPS 2` Link 编组仍不支持；HDRB/T-C 分表与 `LinkType` 拼写待真实 SAP 导行核实；`Plastic (Kinematic)` 无曲线时按 `TransK/TransYield/Ratio` 合成双线性骨架，表号可能与 SAP 导出不同。

---

## 关联

- 导入 / 导出基线：[ADR-0053](0053-s2k-import.md)、[ADR-0055](0055-s2k-export.md)
- v10 版本门与不等翼缘：[ADR-0099](0099-document-v10-and-migration.md)、[`struct-v10-asymmetric-i-section.md`](../plans/struct-v10-asymmetric-i-section.md)
- Link 数据契约与局部轴：[ADR-0100](0100-link-properties-local-axes-and-s2k-contract.md)
- 非线性本构与时程：[ADR-0101](0101-nonlinear-link-and-nonlinear-time-history.md)
- 前序最小修复与审计：[ADR-0083](0083-desktop-update-ai-images-bim-io-audit.md)
- 持久化字段：[`struct-persistence-schema.md`](../struct-persistence-schema.md)
