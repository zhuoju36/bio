# ADR-0040 P5.2 bio 接入：几何非线性实体 / 面压力 / 实体温度 / 刚性连接

- 状态：**accepted（2026-11-27，CTO 决策；实现并验收于本分支 `feat-p52-bio`）**
- 关联：ADR-0017（三层数据）、ADR-0024（工况即分析）、ADR-0030（P5.1 实体）、
  ADR-0028（构件按维度命名）、ADR-0021（符号约定）
- 内核：`femrs` main **fa708b0**（`hex8_tl` 变分修复 + 面压力 + 温度 +
  `addRigidLink`；`addHex8TL` / `setHex8FacePressure` / `setTet4FacePressure` /
  `setSolidTemperature` / `addRigidLink` 已导出）
- 交付包：`bio-struct-analysis`（契约/校验/IR）、`bio-struct-model`（派生/存储）、
  `bio-struct-solver-femrs`（适配）、`bio-plugin-struct-workbench`（UI）、
  `examples/bio-demo-web`（编辑端点 / 数据源 / 验收）

## 背景

P5.1（ADR-0030）把 `hex8` / `tet4` 从 fail-closed 接到**线性静力 + 模态**，
并明确把四件事留给 P5.2：几何非线性（`hex8_tl`）、实体面压力、实体温度、
实体-框架刚接。P5.2 内核已经就绪，但 bio 侧**没有任何入口**：

- 派生只认 `hex8` / `tet4`，`nonlinear-static` / `arc-length` 对实体一律
  `solid-analysis-unsupported`；
- 文档层没有"面编号 + q"的荷载，实体挂面荷载只能落到 `SurfaceLoad`
  （按方向投影，语义不匹配）或干脆被 `solid-element-load-unsupported` 拒绝；
- 温度只覆盖 frame / shell / plate / membrane，实体温度被显式拒绝；
- `hex8_tl` 没有应力恢复（内核 `solidStresses` 只恢复线性实体）；
- 实体-框架共结点 = 铰接（ADR-0030 D4），没有任何"刚接"表达。

本 ADR 定义 bio 侧的接入边界。**不做**的事情在 §9 列清（材料非线性、
`tet4_tl`、`hex8_tl` 应力恢复、实体动力 / 施工阶段、实体-框架弯矩刚接自动转换）。

## 决策

### D1 新增单元类型 `hex8-tl`（总 Lagrangian）

| 属性 | 值 |
|---|---|
| `nodeCount` | 8（与 `hex8` **完全相同**的结点顺序 / 参考构形） |
| `requiredProps` | `E`、`nu`；`density` 可选（只影响自重 / 集中质量） |
| `loadComponents` | **0**（面压力走独立 IR 字段，见 D3） |
| 分析路径 | 线性静力 ✅；非线性静力 / 弧长 ✅；模态 / 屈曲 / P-Δ / 时程 / 反应谱 / 施工阶段 ❌ |
| 温度 | ❌（内核 `setSolidTemperature` 不覆盖 TL 单元） |
| 应力恢复 | ❌（§D6：结果里 `skipped` + 原因） |

`isSolidElementType` **保持 P5.1 的窄语义**（只 `hex8` / `tet4`）：它被十几处
"拒绝非线性 / 拒绝应力恢复 / 拒绝温度"的门禁使用，把 `hex8-tl` 混进去会让那些
门禁反向失效。新增共用的 `isAnySolidElementType`（任何实体）、
`isHex8TlElementType` 与 `solidFaceCountOf` / `solidTemperatureCapabilityOf`。

### D2 派生按**分析类型**选型，三层路径门禁

- `linear` / `modal` → `hex8`（8 点）/ `tet4`（4 点）；
- `nonlinear-static`（standard / arc-length）→ **`hex8-tl`**（8 点）；
  `tet4` **没有 TL 版本**：派生显式 `solid-tet4-nonlinear-unsupported`，
  给出"改 8 点六面体 / 改线性静力"的替代——不让用户去"改派 hex8_tl"
  （顶点数不够，改不出来）；
- P-Δ / pushover / 屈曲 / 时程 / 反应谱 / 施工阶段 → 拒绝。

**三层各挡一次**（任一被绕过都不会静默按线性算）：

| 层 | 位置 | 典型错误码 |
|---|---|---|
| 文档（分析前） | `validateForAnalysis` | `solid-analysis-unsupported` / `solid-tet4-nonlinear-unsupported` / `solid-modal-nonlinear-model-mixed` |
| 派生 | `solidTypeFor` + 顶层路径门禁 | 同上（派生是公开入口，可绕过文档校验） |
| IR / 适配 | `validateAnalysisModel` + `#solveOneCase` / `#buildGeometry` | `solid-linear-element-in-nonlinear` / `solid-geometric-element-analysis-unsupported` |

**模态 + 几何非线性混用**：一份模型只有一张单元表；有非线性工况时 8 顶点体块
派生 `hex8-tl`，而 `hex8_tl` 没有模态路径。文档层直接拒绝这种混用
（`solid-modal-nonlinear-model-mixed`），要求拆成两份模型——而不是让模态
报一条"单元类型不支持"（那条错会指向类型，用户看不出是自己混了工况）。

### D3 面压力：文档新 `kind: 'face-pressure'` + IR 独立 `facePressures`

**文档层**（`FacePressureLoad`）：

```ts
{ kind: 'face-pressure', member: number, face: number, q: number }  // q: N/m²，正沿外法向
```

**为什么不扩展 `SurfaceLoad`**：`SurfaceLoad` 的语义是"沿某个方向的面集度"
（`direction: global-Z` 等），由派生层投影成壳的局部三分量；实体面压力是**沿该面
外法向**的标量，面编号本身就是方向。塞进 `SurfaceLoad` 会造出"给实体填
`direction: local-x` 是什么意思"这类无法回答的状态，也会让壳的消费方都要判断
"这条面荷载是壳还是实体"。

**面编号**从 **1** 开始，顺序即内核约定（6 面 / 4 面）：

```text
hex8 / hex8-tl：1:ζ=−1  2:ζ=+1  3:η=−1  4:η=+1  5:ξ=−1  6:ξ=+1
tet4：面 i 的对顶点是结点 i（1:[2,3,4] 2:[1,4,3] 3:[1,2,4] 4:[1,3,2]）
```

文档校验按体块顶点数判范围（8 → 1–6、4 → 1–4）、要求目标是 `solid`；
派生按**派生出的单元类型**再判一次（`solidFaceCountOf`），并与样式系数相乘；
IR 校验第三次判。同一个面多条荷载按 `(element, face)` **线性叠加**，适配层先
求和再每个面调用一次内核（`setHex8FacePressure` / `setTet4FacePressure` 是
**覆盖**语义）。

**分析范围**：`linear` / `nonlinear-static` / `arc-length`（面压力是静力荷载，
模态 / 屈曲 / 时程 / 反应谱 / P-Δ 入口都不消费它；静默忽略会让"加了压力"与
"没加"结果完全一样）。`q = 0` 派生后跳过、不写 IR；文档里单条 `q = 0` 报 error
（那是用户写错，不是系数缩放的正常结果）。

**方向与大小按初始构形**（死荷载）：`hex8-tl` 的大变形压力是初始构形面积上的
外法向力，与内核 `set_element_face_pressure` 一致；随动压力（follower pressure）
不在本期（§9）。

### D4 实体温度：线性实体只支持**均匀升温**

文档层继续复用 `TemperatureLoad`（`kind: 'temperature'`），把目标扩到 `solid`：

- `dtUniform = α·Δt` 进 IR `temperatureLoads`（与 frame / shell 同一条链）；
- 适配层对线性实体走 `setSolidTemperature(id, dtUniform, alpha)`；
- `dtGradient ≠ 0` **显式拒绝**（`temperature-solid-gradient-unsupported`）：
  三维体没有唯一的"方向 / 截面高度"来定义温度梯度；
- `alpha` 缺省链不变：荷载显式 α → 材料 `alphaT` → 显式失败（不猜 0）；
  材料缺 α 时文档校验 `temperature-alpha-missing`；
- `hex8-tl` 没有温度入口（`solid-temperature-unsupported`）——TL 温度自由应变未接。

### D5 刚性连接：文档 `rigidLinks` + IR `mpcs` + 适配层 `addMPC`

**文档**（`DocumentRigidLink`，`ProjectDocument.rigidLinks?`）：

```ts
{ id, name?, positions: [Point3, Point3], dofs?: number /* 1–63 六位掩码 */ }
```

- `positions[0]` = master、`positions[1]` = slave（内核 MPC 替换 slave 方程）；
- 两端坐标**必须落在已派生结点**上（构件端点 / 体块顶点 / Link 端）；派生
  **不会**为孤立端点新建结点（那样两端都没有刚度，MPC 等于没连）；
- 两坐标落在同一结点 → 文档校验 error（`rigid-link-self-connection`）：
  共结点本来就是刚接，不需要再写一条刚性连接。**同坐标的两个独立结点在当前
  文档层表达不出来**（结点按坐标合并），所以"错开 1 mm + 刚性连接"是表达
  "两结点刚接"的唯一方式；内核 `addMPC` 不使用坐标，误差只来自那 1 mm 几何偏移。
- **默认掩码**：任一端落在体块上 → 3 个平动（`0b111`）；否则 6 个自由度
  （`0b111111`）。实体没有转动刚度，默认 6 会让用户以为已经刚接（实际只是把
  无刚度的转动绑到框架上）。显式给含转动位的掩码且端点有实体时给 warning
  （`rigid-link-solid-rotation-not-transferred`）：**不传递弯矩**。

**IR**：`AnalysisModel.mpcs?: AnalysisMpc[]`，每条
`{ master, slave, dofs: number[] }`（逐自由度 `u_slave = u_master`）。
用**下标数组**而不是第二套位掩码：IR 的自由度已经用 0 基下标，少一层编码少一处漂移。
适配层对每个自由度调一次 `addMPC(slave, dof, [master], [dof], [1], 0)`——不用
`addRigidLink`，因为它不能只绑 3 个平动（"实体-框架默认平动"正需要掩码）。

**分析范围**：内核 `addMPC` 只在**静力线性**装配里生效。适配层按**当前工况**
判（不是按整个模型）：模型里同时有线性与其它工况时，线性工况仍可解，非线性的
那条在求解时显式拒绝（`[NOT_IMPLEMENTED] … 不支持刚性连接`）。IR 校验对
"模型里存在非线性路径 + MPC"给 error（一份模型一套约束，混合不可解），文档级
`validateForAnalysis` 逐工况报 `rigid-link-analysis-unsupported`。
`solveStaged` / `solveChain` 另加门禁。

**与共结点的关系**：共结点 = 铰接（ADR-0030 D4）；刚性连接 = MPC 约束。
设计假定是"刚接"时必须显式建刚性连接，不能靠共结点近似。

### D6 `hex8-tl` 没有应力恢复 → 结果显式 `skipped`

内核 `solidStresses` 只恢复线性实体的应力；`hex8_tl` 的第二 PK / 柯西应力
需要 push-forward（`σ = F·S·Fᵀ/J`）与旋转处理，未接。bio 结果契约新增：

```ts
CaseResult.solidStressesSkipped?: readonly ElementSolidStressSkip[]  // { element, kind, reason }
```

- `solidStresses` 永远只含**能恢复**的线性实体；`solidStressesSkipped` 列出不能的
  并给原因；
- 缺省 = 没有该结果（不引入空键，旧结果逐位不变）；
- **不当 0**：UI 结果表把 skipped 行显示为「未恢复」+ 6 个分量 `—`，并给出
  "没有应力结果，不是应力为零"的说明；
- 非线性 / 弧长结果也带 skipped（DR 派生 warning `solid-tl-stress-not-recovered`
  在求解前提示）。

### D7 UI

- **荷载对话框**新增「实体面压力」：目标只列体块、面编号（按顶点数提示 1–6 / 1–4）、
  `q` 以 **kN/m²** 输入（文档 SI），说明正 q 沿外法向；ribbon 增加锁定类型入口。
- **荷载表**显示 `实体面压力 / 面 N（外法向） / kN/m²`。
- **温度对话框**允许 solid 目标：目标为体块时隐藏 / 禁用梯度行、写明"只均匀升温"；
  非零梯度即时拒绝。
- **刚性连接**：模型树新增「刚性连接」独立分组（计数 / 空态新建入口 / 行内删除）；
  属性面板显示 id / 名称 / 两端坐标 / 有效掩码 / 掩码来源 / 分析范围 / 能力边界；
  对话框从**已有锚点**（构件端点 / 体块顶点 / 面角点 / Link 端）选择两端，
  "自动 / 6 自由度 / 只平动 3"三档，实时显示有效掩码与实体-框架局限。
- **编辑端点**：`POST /api/struct/rigid-links`（create / update / remove），
  与其它编辑端点同一条 `service.edit()`（可撤销、发文档事件、与求解互斥）；
  `dofs: null` = 回到自动。

### D8 格式版本：**不升级 `FORMAT_VERSION`**

`rigidLinks` / `face-pressure` 都是**可选新增**：

- 旧文档没有 `rigidLinks` → 缺省 = 没有刚性连接，派生结果与输入哈希逐位不变；
- 旧文档没有 `face-pressure` 荷载 → 与以前一致；
- 新文档被旧读取器打开时：`face-pressure` 是未知 `kind`，文档校验报
  `document-malformed`（**打不开**，不是静默算错）；`rigidLinks` 是未知顶层字段，
  旧校验器忽略后**会按没有刚性连接求解**——这是**静默降级**。因此本轮仍不升
  版本，只在交付说明里记录："用能识别 `rigidLinks` 的版本打开带刚性连接的文档"；
  若后续出现更多"旧代码忽略却静默算错"的字段，统一升 v6。

**为什么不像 v4→v5 那样为 `rigidLinks` 升版**：升版要迁移函数与可读版本数组，
而这里没有任何语义迁移可做（缺省就是"没有"）；旧读取器忽略刚性连接与"用户
本来就没建"无法区分，但**模型文件的向后兼容不是本阶段的约束**（AGENTS §0.1：
未上线、不需要向后兼容）。真正需要防的是"新代码漏读"——那由校验器
（`checkRigidLinks` 逐条校验）与派生（`deriveRigidLinks`）挡住。

### D9 面压力 / 温度 / 刚接的"三层"一致性

一个能力只写一处判断，三层引用同一份：

| 判断 | 单一来源 |
|---|---|
| 实体面数（1–6 / 1–4） | `solidFaceCountOf(type)` |
| 实体温度分量能力 | `solidTemperatureCapabilityOf(type)` / `temperatureCapabilityOf(type)` |
| 刚性连接默认掩码 | `defaultRigidLinkDofs(touchesSolid)` |
| 掩码 ↔ 自由度 | `rigidLinkDofList` / `rigidLinkMaskOf` |
| 端点落在什么构件上 | `memberAnchorKindAt(point, members, tolerance)` |
| 分析类型 ↔ 单元类型 | 派生 `solidTypeFor` + IR `checkSolidElementPaths` + 适配 `assertNoSolidForPath` |

`hex8-tl` 出现在模态 / 屈曲 / P-Δ / 时程 / 阶段时，三处都会拒绝；线性 `hex8`
出现在非线性时三处都会拒绝并指向 `hex8-tl`。

## 被否方案

1. **给 `hex8` 加 `geometric: true` 属性**而不是新类型：属性缺失的缺省（= 线性）
   会让"本该用 TL 的模型静默按线性算"；类型是求解路径的声明，派生 / 校验 /
   适配都按类型分派。否。
2. **面压力复用 `SurfaceLoad` + 额外 `face` 字段**：造出"实体面荷载要不要
   `direction`"的不可判定状态。否（见 D3）。
3. **把面压力塞进 `ElementLoad.components`**：`components` 是"局部均布荷载分量"，
   实体没有这个入口；还会让 `supportedLoadComponents` 的机械判断失效。否。
4. **实体温度支持梯度**：三维体没有唯一的"方向 / 截面高度"，内核也显式拒绝；
   与其编一个"沿 z 的梯度"约定，不如显式不支持。否。
5. **把刚性连接写成 `Link`（大刚度弹簧）**：恶化条件数、且"刚度无穷大"只是
   近似；内核有 MPC 入口，用约束才是精确表达。否。
6. **刚性连接默认 6 自由度**：实体端绑转动既不传弯矩、也没有实体侧刚度承接，
   默认 6 会让用户误以为已经刚接。否（默认 3，显式才给 6）。
7. **允许派生为刚性连接新建孤立端点结点**：两端都没有刚度，MPC 等于没连；
   显式失败并让用户把端点移到构件上。否。
8. **`hex8_tl` 应力不输出、也不说**：下游会把"没有应力"当成"应力为零"。
   必须显式 `skipped` + 原因。否。
9. **为 `rigidLinks` 升 FORMAT_VERSION**：无可迁移语义，且旧读取器忽略该字段
   属于"文件不会被本阶段兼容"，见 D8。否（记录约束，待出现更多字段时统一升版）。

## 实现事实与验收

- **内核**：`femrs` main `fa708b0`；`hex8_tl` 的变分一致性修复（P5.2 首版遗漏
  `B_NL` 项 / 几何刚度对角近似）在 `7303f21`，Newton 从每步 15+ 次迭代降到 5–7 次。
- **数值对拍**（真机 wasm，`packages/bio-struct-solver-femrs/src/solid-p52.integration.test.ts`）：
  - `hex8-tl` 悬臂大挠度（`nx=8`、L=10、截面 1×1、`PL²/EI = 3`）：
    **w = 4.624292 m**，与内核基准一致（相对 < 0.2%）；
  - 面压力：`hex8` 面 6 → 反力合力 `= −q·A`（相对 < 1e-9）、`σxx = q`（< 1e-9）；
    `tet4` 斜面 → 合力 `= q·A` 沿外法向（< 1e-9）；
  - 实体温度：单轴约束 `σxx = −EαΔt`（< 1e-9，横向 ≈ 0）；
    全约束 `σ = −EαΔt/(1−2ν)`（三向，< 1e-9，剪应力 ≈ 0）；
  - 刚性连接：两段框架 6 DOF MPC = 连续梁（端部挠度 vs `PL³/3EI`，< 2e‑3）
    + 6 个自由度逐位相等；框架-实体 3 平动 MPC → 平动一致；
  - `hex8-tl` 线性静力结果只有 `solidStressesSkipped`，不冒充应力 0；
  - MPC 进非线性 / 模态 → 显式拒绝。
- **UI 真机验收**：`docs/ui-mockups/real/p121-acceptance.mjs` —— **80/80 通过**，
  截图 `p121-01…06`，控制台 0 非预期 error；日志 `p121-verify-log.txt`。
- **单元 / 契约测试**：`solid-p52-contract.test.ts`（元素类型 / 面数 / 温度能力 /
  掩码 / 锚点 / 哈希）、`solid-p52-validate.test.ts`（面压力 & MPC 的 IR 校验）、
  `derive-p52.test.ts`（面压力派生 / 刚性连接派生 / 实体温度）、
  `solver.test.ts` 的两条参数映射测试（`addHex8TL` / 面压力求和 / `addMPC` /
  `setSolidTemperature`）。

## 后果

- 文档新增可选 `rigidLinks` 与 `face-pressure` 荷载；IR 新增
  `LoadCase.facePressures` / `AnalysisModel.mpcs`；结果新增
  `CaseResult.solidStressesSkipped`。
- 实体分析路径从"线性静力 + 模态"扩到"线性静力 / 几何非线性 / 弧长 / 模态
  （仅线性实体）"；**模态 + 几何非线性混用**被显式拒绝（一份模型一张单元表）。
- 实体-框架的"刚接"只能通过刚性连接 + **平动** 表达；弯矩刚接需要多点运动学
  MPC（`θ = (u_a − u_b)/h`），不在本期。
- 刚性连接只在线性静力装配里生效；同一份模型里线性与非线性工况混用时，
  只有线性工况能带 MPC。

## 未做项与触发条件

| 项 | 状态 | 触发条件 |
|---|---|---|
| `hex8_j2` 材料非线性接线 | 未做 | 需要实体塑性（钢结构节点域 / 混凝土压溃）；把 `Hex8J2` 接进非线性静力与应力恢复，补单轴 / 循环基准 |
| `tet4_tl` 几何非线性四面体 | 未做 | 需要四面体网格的大变形；本期 tet4 在非线性下显式拒绝并给替代 |
| `hex8_tl` 应力恢复（第二 PK / 柯西） | 未做 | 需要大变形应力云图；push-forward `σ = F·S·Fᵀ/J` 并按单元输出，结果契约去掉 skipped |
| 实体动力时程 / 施工阶段 | 未做 | 需要 TL 一致质量、阶段化安装构形与动力基准 |
| 实体-框架**弯矩**刚接自动转换 | 未做 | 需要多结点运动学 MPC（`θ = (u_a−u_b)/h`）或刚性梁单元 |
| 面压力随动（follower pressure） | 未做 | 需要流固 / 大变形压力跟随；当前是初始构形死荷载 |
| 应力云图 / 结点平均 / 等值面 | 未做 | 上层建模平台（bio）后处理，不属契约 |
