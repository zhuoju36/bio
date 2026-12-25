# ADR-0041：纯板 / 纯膜 P4.2 接入（倾斜面、共旋版、自动局部基）

- **状态**：**已接受**（2026-11-27，P4.2 BiO 接入）
- **日期**：2026-11-27
- **影响**：BiO 元素类型（`bio-struct-analysis`）、派生与门禁（`bio-struct-model`）、
  IR 校验、femrs 适配（`bio-struct-solver-femrs`）、结果契约与工作台界面、
  真机验收与文档
- **关联**：[ADR-0029](0029-plate-membrane-elements.md)（P4.1 能力边界）、
  [ADR-0017](0017-struct-core-and-specializations.md)、
  [ADR-0021](0021-sign-conventions.md) §5.2、
  femrs `docs/plate-membrane.md`（内核 P4.2，`3ef019d`）、
  [ADR-0040](0040-solid-p5.2-integration.md)（同一套"能力边界分层显式拒绝"模式）

---

## 1. 背景

P4.1（ADR-0029）只交付了**轴对齐、线性静力 / 模态**的纯板 / 纯膜：

- 倾斜面在派生、IR、内核三层显式拒绝（`inclined-surface-requires-p4-2` /
  `INCLINED_SURFACE_NOT_SUPPORTED`）；
- 非线性 / 弧长显式拒绝（内核只有小位移刚度，共旋版归 P4.2）；
- 用户结点局部轴（`Support.axes`）与纯板 / 纯膜同时出现时由内核隐式拒绝，
  BiO 层没有可操作说明。

femrs P4.2（`3ef019d`）补齐了内核能力：

1. **倾斜 / 竖直平面纯板 / 纯膜**：内核对每个倾斜结点按面法向**自动生成局部基**
   （用户无需输入），被抑制自由度在局部基下判定；轴对齐面不生成基（P4.1 逐位不变）。
2. **共旋纯板 / 纯膜**：`Plate4Corotational` / `Membrane4Corotational` 接入
   `solveNonlinear` / `solveArcLength`；线性 `plate4` / `membrane4` 仍在非线性路径拒绝。
3. **结果字段**：线性 / 模态结果新增 `autoLocalAxisNodes` / `autoLocalAxes`
   （每结点 9 个，行主序 `e1/e2/e3`）；非线性结果不导出自动基。
4. **温度边界**：共旋板 / 膜任何温度分量都 `NOT_IMPLEMENTED`；纯膜梯度、纯板均匀
   升温仍拒绝；面内非均匀温度（结点温度场）全部拒绝。
5. **仍不做**：三角板 / 膜、共旋板膜屈曲 / P-Δ / 时程 / 施工阶段、随动压力、
   转动惯量 / 一致质量。

本 ADR 决定 BiO 如何把这份内核能力接成**契约、派生、门禁、结果与界面**。

## 2. 决策

### D1：新增独立单元类型，而不是给 `plate4` 加布尔开关

新增两个 IR 单元类型：

```text
plate4-corotational      4 结点，E/ν/thickness；只收法向压力；无温度；仅非线性/弧长
membrane4-corotational   4 结点，E/ν/thickness；只收面内牵引；无温度；仅非线性/弧长
```

**理由**：单元类型是**求解路径的声明**。适配层按类型选内核入口
（`addPlate4` vs `addPlate4Corotational`）、IR 校验按类型判"能不能进非线性"、
派生按分析类型选型。一个 `geometric: true` 属性会逼所有消费方在"类型 + 属性"
两处判断，且属性缺失时的缺省（= 线性）会让"本该用共旋的模型静默按线性算"。

谓词拆成四档，避免门禁互相放行：

| 谓词 | 含义 | 用途 |
|---|---|---|
| `isPlate4ElementType` / `isMembrane4ElementType` | 仅**线性**版 | "只允许线性静力 / 模态"的门禁 |
| `isPlate4CorotationalElementType` / `isMembrane4CorotationalElementType` | 仅**共旋**版 | "只允许非线性 / 弧长"的门禁 |
| `isPlateMembraneElementType` | 四者任一 | 几何 / 荷载 / 温度 / axes 互斥等**共性**规则 |
| `isLinearPlateMembraneElementType` / `isCorotationalPlateMembraneElementType` | 按路径分组 | 派生选型、路径校验 |

> P4.1 曾把"纯板 / 纯膜"只当作线性两类；P4.2 起这个集合扩成四类，
> 因此所有用它做"只允许线性"的门禁都必须改判（本次逐处改过）。

### D2：派生按分析类型选型；倾斜面允许，翘曲仍拒绝

`derive.ts` 的 `plateMembraneTypeFor`：

| 分析类型 | 纯板 / 纯膜 |
|---|---|
| `linear` / `modal` | `plate4` / `membrane4` |
| `nonlinear-static` / `arc-length` | `plate4-corotational` / `membrane4-corotational` |
| `p-delta` / `pushover` / 其它 | 显式失败，点名可用路径与 shell 替代 |

几何门禁改为**只查平面性**（`|e1·e3| ≤ 1e-9`）：倾斜 / 竖直平面由内核自动局部基
支持；翘曲（非平面）四边形仍报 `surface-warped-unsupported`（含内核错误码
`INCLINED_SURFACE_NOT_SUPPORTED`，便于对日志）。

> **补充（P287）**：平面性判据与阈值收进 `bio-struct-analysis/src/surface-quality.ts`
> 单一实现；派生 / IR / 内核保持 1e-9，**建模（创建 / 改角点）改为 5e-10**（更严），
> 完整壳仍只 warning、允许投影。见 [P287](../archive/deliveries/p287-surface-quality.md)。

`buckling` / `time-history` / `response-spectrum` / `staged-construction` 在
`declaredAnalysisType` 里会被收敛成 `linear`，所以派生层另按**原始工况类型**
先挡一次（`surface-behavior-analysis-unsupported`）；IR 校验再按**逐工况**判一次——
一份 IR 的单元表要服务多种工况，"哪种工况能用"不能只看模型级类型。

### D3：`autoLocalAxes` 是**结果**，不是 IR

IR 不新增字段：自动局部基由内核按几何生成，属于求解诊断。结果契约：

```ts
interface AutoLocalAxis { node: number; axes: readonly number[] } // 9 个，行主序 e1/e2/e3
CaseResult.autoLocalAxes?: readonly AutoLocalAxis[]
ModalOutcome.autoLocalAxes?: readonly AutoLocalAxis[]
```

语义与 `autoConstrained` 同一位置 / 同一省略规则：

- 只有**倾斜**纯板 / 纯膜的结点出现；轴对齐模型**缺省**（不写空数组）；
- 缺省还表示"求解器没导出该字段"或该路径不导出（非线性结果没有自动基）；
- 适配层校验形状：结点号正整数、严格升序、`axes.length === 9 × nodes.length`、
  全部有限；坏形状**显式失败**（错位的基会标错结点 / 分量，比不显示更糟）。

序列化侧（`/api/solve`、`/api/struct/state`、模态结果）同样"缺省不出现键"，
旧轴对齐模型的响应逐位不变。

### D4：用户 `Support.axes` 与纯板 / 纯膜互斥，三层都拦

内核遇到"自动局部基 + 用户 `setNodeAxes`"报 `NOT_IMPLEMENTED`，绝不静默选一套。
BiO 在**文档校验 / 派生 / IR 校验 / 适配层**都显式拒绝，消息统一为：

> 内核自动局部基与用户结点局部轴互斥；请去掉 axes 或改用 shell。

理由：内核文案只说结点 / 单元号，用户不知道是哪条业务规则；而"两套基互相覆盖"
是一种**方向性静默错误**（约束方向可能整体转错），必须在打开文档 / 派生 / 求解前
就给出可执行替代（去掉 axes，或把面改成 shell）。实体 + axes 的既有门禁不变。

### D5：共旋版温度一律拒绝；线性版保持 P4.1 边界

- 纯板：均匀升温拒绝、梯度允许（P4.1 保留）；
- 纯膜：梯度拒绝、均匀升温允许（P4.1 保留）；
- 共旋板 / 膜：**任何**温度分量拒绝，消息点名"共旋版温度未实现"
  （内核 `setElementTemperature` 报 `NOT_IMPLEMENTED`；共旋框架下温度自由应变的
  客观性未实现）；
- 面内非均匀温度（结点温度场）不在 BiO 文档模型里，本次不接。

### D6：结果 / 界面

- 结果视图：新增「倾斜面自动局部基（N 个结点）」诊断（静力 + 模态）；与
  「自动约束 N 个自由度」并列，回答"哪些结点的被抑制自由度按局部基解释"。
- 属性面板：面构件显示按**面行为 + 工况类型**决定的单元类型
  （`plate4` / `plate4-corotational` / `membrane4` / `membrane4-corotational` /
  `shell3` / `shell4` / `shell4-corotational` / 只导荷）；面行为提示更新为
  "倾斜允许、非线性用共旋、屈曲 / 时程 / 阶段不支持、axes 互斥"，并删掉
  P4.1 的"仅轴对齐 / 归 P4.2"旧文案。
- 表格 / 树：不新增列；树行既有"单元类型"文字（`elementTypeLabel`）按面行为 +
  角点数显示，倾斜面不改变类型。

### D7：测试与验收分层

| 层 | 内容 |
|---|---|
| 契约 / IR | 四类型声明、分量能力、温度能力、倾斜通过 / 翘曲拒绝、线性 vs 共旋双向路径门禁、axes 互斥、共旋温度 |
| 派生 | 线选线性版、非线性 / 弧长选共旋版、P-Δ / 屈曲 / 时程 / 阶段 fail-closed、axes 互斥、共旋温度 |
| 适配（替身） | `addPlate4Corotational` / `addMembrane4Corotational` 参数映射、面荷载入口、路径门禁、`autoLocalAxes` 映射与坏形状失败 |
| 真机数值 | 倾斜 (1,1,1)/√3 纯板静力 / 模态 vs 水平参照（相对 < 1e-6）；共旋悬臂板大挠度 = 内核基准（8 段 −1.965699 m，相对 < 2e-3）；纯膜均匀升温全约束应力（相对 < 1e-9）；轴对齐旧结果 inputHash / 位移探针逐位不变 |
| 真机 UI | `docs/ui-mockups/real/p122-acceptance.mjs`：60 项检查、5 张截图、0 非预期 console error |

## 3. 被否方案

| 方案 | 为什么否 |
|---|---|
| 给 `plate4` 加 `corotational: true` 属性 | 属性缺失 = 线性是一条静默降级通道；适配 / 校验 / 派生到处要判"类型 + 属性" |
| 倾斜面继续由派生层转成 shell | 用户明确选"纯板 / 纯膜"（无膜 / 无弯刚度），用 shell 会多出另一组刚度，且结果无法区分 |
| 结果把自动基塞进 IR 的 nodes | 自动基由内核几何算法产生、随求解器实现变化；放进 IR 会让 inputHash 依赖求解器内部，且第三方 IR 作者无法提供 |
| `autoLocalAxes` 轴对齐时给空数组 | 会给既有 shell / frame 结果增加一个键，破坏"旧结果逐位不变"；空数组与缺省在诊断上同义 |
| 允许用户 axes 覆盖自动基 | 两套基互相覆盖是方向性静默错误；内核也显式拒绝，BiO 不应绕过 |

## 4. 后果

- 倾斜纯板 / 纯膜在**线性静力 / 模态**下可直接建模，无需人工方向约束；翘曲面仍需
  shell 或细分。
- 非线性 / 弧长下纯板 / 纯膜必须用共旋版，且**没有模态 / 屈曲 / P-Δ / 时程 / 阶段**；
  这些路径的拒绝消息点名替代（shell / 线性静力）。
- 轴对齐旧模型：IR / 结果 / `inputHash` / 位移逐位不变（真机测试与 p122 验收钉住）。
- 新字段是**可选**的：旧结果、旧内核产物、旧客户端都不因它破坏。
- 遗留（与内核一致）：三角板 / 膜、共旋板膜屈曲 / P-Δ / 时程 / 阶段、随动压力、
  面内非均匀温度、转动惯量 / 一致质量；非线性结果不导出自动局部基。

## 5. 验证

见 `docs/p4.2-plate-membrane-delivery.md` §数值对拍与 §验收，以及
`docs/ui-mockups/real/p122-verify-log.txt`（60/60 PASS）。

---

## 附录 A：P4.2b 三角板 / 三角膜（2026-11-27，ADR-0046）

本 ADR 的选型 / 门禁 / 温度 / 结果规则**同样适用于三角版**；P4.2b 只增加了
"结点数"这一个维度，没有改变判定逻辑：

| 条目 | P4.2（四边形） | P4.2b（三角，ADR-0046） |
|---|---|---|
| 单元类型 | `plate4` / `membrane4` + 共旋版 | 新增 `plate3` / `membrane3` + 共旋三角版 |
| 派生选型 | 按分析类型 | 按**角点数 + 面行为 + 分析类型**（3 → 三角版、4 → 四角版） |
| 倾斜面 | 任意平面；自动局部基；翘曲拒绝 | 任意平面；三角形恒平面（无翘曲判定），零面积拒绝 |
| 温度 | 板梯度 / 膜均匀；共旋无温度 | **完全相同的分量规则** |
| 面荷载 | 板只收法向压力、膜只收面内牵引 | 相同 |
| 路径 | 线性 / 模态（线性版）；非线性 / 弧长（共旋版）；其余拒绝 | 相同 |
| 端力口径 | 全局 24 元组 | 全局 18 元组（3 结点 × 6） |
| `autoLocalAxes` | 倾斜四角面透出 | 倾斜三角面同样透出（同一通道） |

本 ADR 正文中"纯板 / 纯膜是四结点单元"的表述在 P4.2b 之后**不再成立**，
只作历史记录保留；三角版的能力边界以 ADR-0046 与 femrs `docs/plate-membrane.md`
§2.3 为准。
