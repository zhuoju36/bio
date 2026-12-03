# 实体单元（BiO 侧能力与用法）

> 本文件是 **BiO 侧**的实体能力清单：怎么选型、哪些分析路径可走、结果里有什么。
> 内核单元公式与数值基准见 `femrs/docs/solid-elements.md`；契约与决策见
> [ADR-0030](adr/0030-solid-elements.md)（P5.1）、
> [ADR-0040](adr/0040-solid-p5.2-integration.md)（P5.2）、
> [ADR-0049](adr/0049-solid-material-nonlinear-integration.md)（P5.2b）。

## 1. 文档层：体块（`kind: 'solid'`）

- 几何来源是构件的 **`joints`**（v7，joint id 有序数组）：**4 个 → `tet4`，8 个 → `hex8`**
  （6 个是预留的楔形顶点数，派生未接通）；8 顶点在非线性路径下按 `nonlinearity`
  派生 `hex8-tl` 或 `hex8-j2`。v6 的 `vertices` / `points` 字段已删除，旧文档打开时迁移。
- 结点顺序（即 `joints` 的顺序）：8 点 = 底面 1-2-3-4 自外法向看逆时针、顶面 5-6-7-8
  与底面同名对应（右手系，有符号体积为正）；4 点 = 基面 1-2-3 自顶点 4 看逆时针。
- 体块没有截面、没有 `beta` / `offsets` / 塑性铰；joint 同时可被其它构件共享，
  共结点按同一 joint id 表达。
- 实体结点只有 3 个平动自由度；6 DOF 模型里纯实体结点的转动分量由内核
  **零刚度自动约束**（结果 `autoConstrained` 列出）。
- 实体-框架共结点 = **铰接**（实体不传递弯矩）；刚接需要刚性连接（MPC，仅线性）。

## 2. 选型：分析类型 × 非线性类型

| 分析 | 8 顶点 | 4 顶点 | 说明 |
|---|---|---|---|
| `linear-static` / `modal` | `hex8` | `tet4` | 线性弹性；模态质量来自材料密度 |
| `nonlinear-static` / `arc-length`，`nonlinearity` 缺省 / `geometric` | `hex8-tl` | 拒绝 | 几何非线性（总 Lagrangian） |
| `nonlinear-static` / `arc-length`，`nonlinearity: 'material'` | `hex8-j2` | 拒绝 | J2 等向硬化弹塑性；要求材料 `fy > 0` |
| 屈曲 / P-Δ / 时程 / 反应谱 / 施工阶段 | 拒绝 | 拒绝 | 没有实体装配路径 |

- 几何与材料非线性**不能混用**（`hex8_tl` + `hex8_j2` 耦合未做）。
- 材料非线性**只支持实体**：模型里有框架 / 面构件时整-model 拒绝。
- 一份模型只有一张单元表：材料非线性不能与线性 / 模态 / 几何非线性工况共存。
- 线性实体进非线性仍指向 `hex8-tl`；`tet4` 的非线性 / 材料非线性都拒绝并提示
  改 8 顶点六面体。

## 3. 材料参数

| 字段 | 单位 | 缺省 | 何时必须 |
|---|---|---|---|
| `E` | Pa | — | 总是 |
| `nu` | — | 体块派生缺省 0.2 | 建议显式给 |
| `density` | kg/m³ | 0（无质量） | 模态 / 自重时需要 |
| `fy` | Pa（界面 MPa） | 无 | **被 `hex8-j2` 引用时必须有**（有限正数） |
| `hardening` | Pa（界面 MPa） | 0 = 理想塑性 | 可选；给出时必须有限 ≥ 0 |

屈服面：`q ≤ fy + H·εp`（`q` = von Mises，`εp` = 等效塑性应变）。只支持
**各向同性线性硬化**；随动硬化 / 混合硬化 / 损伤 / 混凝土本构不在本期。

> `fy` / `hardening` 是**本构参数**，不是规范强度：规范强度仍由验算插件按
> `codeId` 提供并记录在 `CheckResult.inputs`。见 ADR-0049 §D1。

## 4. 荷载与边界

| 能力 | `hex8` / `tet4` | `hex8-tl` | `hex8-j2` |
|---|---|---|---|
| 结点平动荷载 | ✅ | ✅ | ✅ |
| 面压力（1–6 / 1–4 面） | ✅ | ✅（初始构形死荷载） | ❌ |
| 均匀温度 | ✅ | ❌ | ❌ |
| 结点转动分量 | ❌（自动约束 / 显式拒绝） | ❌ | ❌ |
| 强制结点位移 | ❌ | ❌ | ❌ |
| 自重 / 集中质量 | ✅（需 `density > 0`） | ✅ | ✅ |

## 5. 结果

- 线性静力：`solidStresses`（每单元 8 Gauss + centroid，Pa，拉为正）；
- 材料非线性（`hex8-j2`）的非线性静力 / 弧长**末态**：`solidStresses` 用已提交
  塑性状态，带 `equivalentPlasticStrain`（无量纲）与 `plastic`；
  `maxEquivalentPlasticStrain` / `plastic` 汇总在单元级；
- 几何非线性（`hex8-tl`）：内核未接应力恢复 → 结果给 `solidStressesSkipped`
  （带原因），**不是**应力 0；
- 线性实体的结果**不带**塑性字段（"不适用"而不是"未屈服"）；
- 组合结果不叠加应力；模态 / 屈曲 / 时程 / 反应谱不输出实体应力。

## 6. 关键错误码与替代

| 场景 | 错误码（前缀） | 替代 |
|---|---|---|
| 材料非线性缺 `fy` | `solid-material-nonlinear-fy-missing` | 材料里填 fy（MPa） |
| 框架 / 面 + 材料非线性 | `solid-material-nonlinear-member-kind-unsupported` | 移出框架 / 面，或改几何非线性 / 线性 |
| `tet4` + 材料非线性 | `solid-tet4-material-nonlinear-unsupported` | 改 8 顶点六面体 |
| 几何 + 材料非线性混用 | `solid-tl-j2-mixed` / `solid-material-geometric-mixed` | 拆成两份模型 |
| 线性 / 模态 + 材料非线性 | `solid-material-nonlinear-mixed-analysis` | 材料非线性单独建模 |
| `hex8-j2` 进线性 / 模态 | `solid-j2-in-linear` / `solid-geometric-element-analysis-unsupported` | 改非线性静力 / 弧长 |
| 线性实体进非线性 | `solid-linear-element-in-nonlinear` | 重新派生（自动 `hex8-tl`）或改线性 |
| `hex8-tl` 模态 / 阶段 / 温度 | `solid-*-unsupported` | 改线性实体或拆模型 |
