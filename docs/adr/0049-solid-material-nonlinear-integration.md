# ADR-0049 BiO 接入：实体材料非线性（J2 / `hex8-j2`）

- 状态：**accepted（2026-11-27，CTO 决策；实现并验收于本分支 `feat-p52b-bio`）**
- 关联：ADR-0017（三层数据）、ADR-0024（工况即分析）、ADR-0030（P5.1 实体）、
  ADR-0040（P5.2 实体几何非线性）、ADR-0021（符号约定）、ADR-0007（模型分层）
- 内核：`femrs` main **9947214**（`Hex8J2` / `addHex8J2` / committed 塑性状态；
  `solidStresses` 对 `hex8_j2` 给出 `equivalentPlasticStrain` / `plastic`；
  路径门禁与 `hex8_tl` 混用拒绝）
- 交付包：`bio-struct-analysis`（契约/校验/IR/结果）、`bio-struct-model`（派生/存储）、
  `bio-struct-solver-femrs`（适配）、`bio-plugin-struct-workbench`（UI）、
  `examples/bio-demo-web`（定义端点 / 序列化 / 验收）

## 背景

P5.1（ADR-0030）交付线性实体（`hex8` / `tet4`）；P5.2（ADR-0040）交付几何非线性
实体（`hex8-tl`）、面压力、实体温度与刚性连接。两者都把**材料非线性**留给本期：
派生只会把非线性工况的 8 顶点体块选成 `hex8-tl`，文档层没有"屈服强度 / 硬化"
的位置，`solidStresses` 的结果契约也没有等效塑性应变。

内核 P5.2b 已就绪且自带基准（`scripts/smoke-solid-p52b.mjs`），但 BiO 侧没有任何
入口：用户在材料对话框填不了 `fy`，工况对话框选不了"材料非线性"，派生、IR 校验、
适配层都不知道 `hex8-j2`，结果表也没有 εp。

本 ADR 定义 BiO 侧的接入边界。**不做**的事见 §9（tet4 材料非线性、几何 + 材料
耦合、框架 / 面材料非线性、损伤 / 混凝土本构、随动硬化、实体阶段 / 时程、
`hex8_tl` 应力恢复）。

## 决策

### D1 `MaterialDef` 增加**本构**参数 `fy` / `hardening`（不是规范强度）

```ts
interface MaterialDef {
  // ...
  readonly fy?: number        // J2 初始屈服应力（Pa），给出时必须有限且 > 0
  readonly hardening?: number // 等向硬化模量 H（Pa），给出时必须有限且 ≥ 0；缺省 0
}
```

**为什么不违反 ADR-0019 的"强度不进材料"**：

| | 规范强度（仍不进材料） | 本构参数（本期新增） |
|---|---|---|
| 例子 | `fck` / `fcd` / `ftk` / `ftd` / `fyd` | `fy` / `hardening` |
| 谁拥有 | 规范条文 + 验算插件 | 求解器 / 本构模型 |
| 何时用 | `struct.check` 验算时按 `codeId` 取值 | 增量塑性在何时开始屈服 |
| 换规范 | 数值变，模型不变 | 不变（本构与规范无关） |

同一个 Q355 在 GB / EN 下的**设计强度**不同（规范强度归验算插件），但它作为
J2 材料的**初始屈服应力**是求解输入，必须随文档保存并进 `inputHash`——否则改
屈服强度不会让旧结果过期，用户会拿旧塑性结果配新模型。

**只在被 J2 实体引用时才要求 `fy`**：普通弹性材料（框架 / 面 / 线性实体）不填也
合法，避免所有材料被迫提供与分析无关的参数。`hardening` 更宽松：缺省按 0
（理想塑性）解释；显式给出时必须是有限非负数（负硬化 = 软化，本期未定义）。

### D2 新增 IR 单元类型 `hex8-j2`

| 属性 | 值 |
|---|---|
| `nodeCount` | 8（与 `hex8` / `hex8-tl` **完全相同**的结点顺序 / 参考构形） |
| `requiredProps` | `E`、`nu`、`fy`；`hardening` 可选（缺省 0） |
| `loadComponents` | **0**（无分布荷载；也没有面压力 / 温度入口） |
| 分析路径 | 非线性静力 / 弧长 ✅；线性静力 / 模态 / 屈曲 / P-Δ / 时程 / 反应谱 / 施工阶段 ❌ |
| 应力恢复 | ✅（`solidStresses` 用已提交塑性状态；带 εp / plastic） |
| 与 `hex8-tl` 混用 | ❌（几何 + 材料耦合未实现） |

**IR id 用连字符 `hex8-j2`，结果 `kind` 用下划线 `hex8_j2`**：IR 的单元类型
统一用连字符（`hex8-tl`、`frame3d-corotational`）；内核 `solidStresses` 的 `kind`
是 Rust 风格下划线。适配层负责映射，结果契约保留内核口径，让"结果来自哪个内核
单元"可直接追溯。

`isSolidElementType` **保持 P5.1 的窄语义**（只 `hex8` / `tet4`），
`isHex8J2ElementType` 单独判断；`isAnySolidElementType` 扩为四种实体。
`solidFaceCountOf` / `solidTemperatureCapabilityOf` 对 `hex8-j2` 返回
`undefined`——它没有面压力 / 温度入口。

### D3 非线性类型写在 `nonlinear-static` 的 spec 上

```ts
spec: {
  type: 'nonlinear-static',
  solution: 'standard' | 'arc-length',   // 既有
  nonlinearity?: 'geometric' | 'material' // 新增；缺省 geometric
}
```

- `'geometric'`（缺省）：8 顶点 → `hex8-tl`（P5.2 既有行为）；
- `'material'`：8 顶点 → `hex8-j2`，要求材料 `fy > 0`；只有 `standard` /
  `arc-length` 可用（P-Δ / 位移控制没有 J2 实体入口）；
- 解析/写法：**省略与显式 `'geometric'` 产出同一份 IR / `inputHash`**
  （`withCaseIdentity` 归一化掉缺省值）；`'material'` 才写键。
- 旧文档（没有该字段）逐位不变：单元选型、props、IR 形状、`inputHash` 都不变；
  派生规则指纹因此升到 `default/v30`（规则确实变了，但只影响显式材料非线性文档）。

**为什么不新增 `AnalysisType = 'material-nonlinear'`**：两条路径共用
`solveNonlinear` / `solveArcLength` 内核入口，IR 分派、结果语义、收敛诊断完全
一样；差别只在**派生出的单元类型与材料参数**。新增类型会让求解器分派、IR 校验、
结果消费方都多一档，而它们其实不需要区分。

### D4 模型级约束（一份模型只有一张单元表）

材料非线性把**整张单元表**的 8 顶点体块都派生为 `hex8-j2`，因此：

| 模型里同时有 | 结果 |
|---|---|
| 材料非线性 + 框架 / 面构件 | 拒绝：本期材料非线性只有实体 J2（框架 / 面没有分布塑性 / 纤维截面） |
| 材料非线性 + 4 顶点体块（tet4） | 拒绝：没有 J2 四面体，改 8 顶点六面体 |
| 材料非线性 + 几何非线性工况 | 拒绝：`hex8_tl` + `hex8_j2` 混用（几何 + 材料耦合未做） |
| 材料非线性 + 线性 / 模态 / 时程 / 反应谱 / 屈曲 / 阶段 | 拒绝：`hex8-j2` 只有非线性静力 / 弧长入口 |
| 材料非线性 + 没有实体 | 拒绝：本期只交付实体 J2 |

这些门禁在**文档分析级校验**与**派生**各判一次（派生是公开入口，可绕过校验）；
IR 校验再按**单元类型 × 分析类型**判一次（手写 IR 绕过派生）。

### D5 三层门禁

| 层 | 位置 | 典型错误码 |
|---|---|---|
| 文档（分析前） | `validateForAnalysis` | `solid-material-nonlinear-member-kind-unsupported` / `solid-material-nonlinear-mixed-analysis` / `solid-material-geometric-mixed` / `solid-tet4-material-nonlinear-unsupported` / `solid-material-nonlinear-fy-missing` |
| 派生 | `solidTypeFor` + 顶层类型门禁 | `solid-material-nonlinear-fy-missing` / `solid-material-nonlinear-path-unsupported` / `solid-material-geometric-mixed` |
| IR / 适配 | `validateAnalysisModel` + `#solveOneCase` / `#buildGeometry` | `solid-j2-in-linear` / `solid-tl-j2-mixed` / `solid-j2-in-linear` / `solid-j2-element-analysis-unsupported` |

### D6 结果：塑性字段按单元类型透出

- `ElementSolidStress.kind` 增加 `'hex8_j2'`；
- `SolidStressPoint` 增加可选 `equivalentPlasticStrain` / `plastic`；
  `ElementSolidStress` 增加可选 `maxEquivalentPlasticStrain` / `plastic`
  （全部点与重心的最大值 / 任一塑性点）；
- **线性实体（hex8 / tet4）的结果对象不带这些键**：内核返回 `null` / `false` 时
  适配层省略字段，既有结果与序列化逐位不变；
- `hex8_j2` 的弹性点由内核返回 `null`（尚未屈服），适配层按单元类型补
  `0` / `false`——UI 显示"0 / 弹性"，而不是"—"（— 只用于线性实体：不适用）；
- 非线性静力 / 弧长的末态结果用**收敛位移**调用 `solidStresses`（塑性应力
  路径相关，必须传该次求解的位移）；`hex8-tl` 仍走 `solidStressesSkipped`；
- 应力表增加 `max εp` 与「塑性 / 弹性」两列；`examples/bio-demo-web` 的两条
  序列化通道（`/api/solve` 与 `/api/struct/state`）共用同一份透出规则。

### D7 `inputHash` 与派生指纹

- `fy` / `hardening` 进单元 `props`，`spec.nonlinearity` 进工况 `spec`；
  `hashAnalysisModel` 的规范化序列化自动覆盖——换 `fy` / `H` / 非线性类型都会让
  旧结果过期；
- `hardening` 缺省写成 `0`（而不是省略）：省略与显式 0 物理等价，必须产出同一
  哈希，否则"显式抄一遍缺省值"会让旧结果无谓过期；
- 派生规则指纹 `default/v29` → **`default/v30`**；省略 `nonlinearity` 的旧文档
  IR / `inputHash` 逐位不变（有测试钉住）。

### D8 UI

- 材料对话框新增「材料非线性（可选，J2 实体）」卡片：`fy` / `H` 按 **MPa** 输入，
  实时显示 MPa→Pa 换算；`fy` 留空时提示"材料非线性分析需要 fy"；校验错误可读；
- 非线性工况对话框新增「非线性类型：几何 / 材料 (J2)」；材料非线性提示
  "仅实体 hex8；框架 / 面不支持"，并对求解策略 / 成员种类 / tet4 做前置校验；
- 体块属性按当前分析显示 `hex8_j2` / `hex8-tl` / `hex8`，并给材料非线性说明；
- 实体应力表显示 `max εp` 与「塑性 / 弹性」列（线性实体为 —）。

## 理由

- **本构参数与规范强度分离**：`fy` 是求解输入，规范强度是验算输入；混在一起会
  让"换规范"变成"改材料"，或让"改屈服强度"不触发结果过期（两者都危险）。
- **显式 `nonlinearity` 而不是让材料"自动出现 fy 就切材料非线性"**：同一份材料
  可以既做弹性分析又做 J2 分析，选哪种是**分析工况**的决定；自动切换会让线性
  工况静默变成材料非线性（或反过来），而结果看起来都正常。
- **模型级拒绝混用**：当前 IR 只有一张单元表；`hex8-j2` 只有非线性静力 / 弧长
  入口，与其它工况共用时必然有一条算错。拆成两份模型是唯一诚实的做法。
- **结果字段按单元类型透出**：线性实体的结果对象逐位不变，避免"没有塑性"被
  显示成 0 / 弹性（那是"不适用"，不是"没屈服"）。
- **内核位移控制基准与 BiO 力控制的差异**：BiO 对实体强制位移是 fail-closed，
  所以 `hex8_j2` 的基准对拍（σ=fy、εp=ε−fy/E）在集成测试里直接用内核
  `prescribeNode` 复现；BiO 入口用弧长 / 硬化覆盖可收敛的工程路径。

## 被否方案

| 方案 | 否决理由 |
|---|---|
| 给 `MaterialDef` 直接加 `fck/fcd/...` | 把规范钉进数据（ADR-0019 已否）；本构 `fy` 只用一个字段 |
| 新增 `AnalysisType: 'material-nonlinear'` | 求解入口 / 结果语义与 `nonlinear-static` 完全相同，只增加分派复杂度 |
| `hex8` 加一个 `materialNonlinear: true` 布尔 | 类型是"求解路径的声明"；布尔缺失时的缺省会让"本该 J2 的模型静默按弹性算"（与 ADR-0040 否掉 `geometric: true` 同一理由） |
| 材料有 `fy` 就自动派生 J2 | 同一材料可服务弹性与塑性两类工况；自动切换是静默改变物理 |
| 材料非线性同时支持框架 / 面 | 分布塑性 / 纤维截面未做；按弹性算却又声称"材料非线性"是最危险的一类静默错误 |
| 与 `hex8-tl` 混用（几何 + 材料） | 有限应变 J2（push-forward、客观率）内核未实现，混用会得到错误切线 |
| 线性实体也输出 εp=0 / plastic=false | 会改变旧结果对象与序列化；且"不适用"与"未屈服"是两件事 |

## 后果

- 材料定义多了两个可选字段；不填不影响任何既有文档。
- 派生指纹升到 `default/v30`：所有既有结果按规则版本过期一次（旧文档 IR 不变，
  只是 provenance 的指纹变了）。这是"规则确实变了"的如实记录。
- `hex8-j2` 不能进线性 / 模态 / 阶段 / 时程——用户必须为材料非线性单独建模；
  错误信息点名原因与替代方案。
- 材料非线性只能到非线性静力 / 弧长，且必须 8 顶点六面体；tet4 用户需要改网格。
- UI 多两组输入 / 结果列；线性实体用户看不到这两列有数据（显示 —）。

## 关联

- [ADR-0030](0030-solid-elements.md)：P5.1 实体（hex8 / tet4）契约与能力边界
- [ADR-0040](0040-solid-p5.2-integration.md)：P5.2 几何非线性实体 / 面压力 / 温度 / MPC
- [P5.2b 交付说明](../archive/deliveries/p5.2b-material-nonlinear-delivery.md)
- BiO 侧实体能力清单：[docs/solid-elements.md](../solid-elements.md)
- 内核文档：`femrs/docs/solid-elements.md` §9（J2 本构与基准）
