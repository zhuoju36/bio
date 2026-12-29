# ADR-0046：三角板 / 三角膜 P4.2b 接入（plate3 / membrane3 与共旋三角版）

- **状态**：**已接受**（2026-11-27，P4.2b BiO 接入）
- **日期**：2026-11-27
- **影响**：BiO 元素类型（`bio-struct-analysis`）、派生与门禁（`bio-struct-model`）、
  IR 校验、femrs 适配（`bio-struct-solver-femrs`）、工作台界面与 i18n、
  真机验收与文档
- **关联**：[ADR-0029](0029-plate-membrane-elements.md)（P4.1 纯板 / 纯膜能力边界）、
  [ADR-0041](0041-plate-membrane-p4.2-integration.md)（P4.2 倾斜面 / 共旋版）、
  [ADR-0038](0038-surface-triangulation.md)（三角面 `shell3` 导入）、
  [ADR-0017](0017-struct-core-and-specializations.md)、
  femrs `docs/plate-membrane.md` §2.3 / §6 / §7.6（内核 P4.2b，`2bcfd0f`）
- **2026-12-29 修订**：三角面 + `none`（只导荷）已按 [ADR-0090](0090-triangle-load-only.md)
  放开；本文中“三角 `none` 仍拒绝”的表述只代表 P4.2b 当时状态。

---

## 1. 背景

P6.2（ADR-0038）把图纸三角面接进 BiO 时，三角面**只能**派生 `shell3`
（CST 膜 + DKT 弯曲 + 钻孔），而 `surface.behavior = plate / membrane` 在三角面上
显式 fail-closed。结果是：

- 图纸三角化的楼板 / 墙板无法按"纯板 / 纯膜"建模——它们被强制当作完整壳，
  多出另一组刚度（纯板没有膜刚度、纯膜没有弯曲刚度），结果无法区分；
- 倾斜三角面只能走 shell3；`plate` / `membrane` 的 P4.2 能力（倾斜面、共旋）
  在三角面上完全缺失；
- 用户在看到"三角面只允许 shell"时没有可执行的替代（把三角面补成四边形会改
  面积与刚度）。

femrs P4.2b（`2bcfd0f`）补齐了内核：

1. `Shell3` 增加 `Shell3Behavior::{Shell, Plate, Membrane}` 开关，复用既有
   CST / DKT 积木；纯板 / 纯膜的被抑制分量**精确 0**，`shell3` 缺省行为逐位不变；
2. 新增 `addPlate3` / `addMembrane3`（线性）与 `addPlate3Corotational` /
   `addMembrane3Corotational`（共旋）；
3. 三角纯板 / 纯膜同样支持**任意平面**（三角形恒平面，零面积显式拒绝）与
   `autoLocalAxes`；
4. 面荷载 / 温度规则与 P4.1 / P4.2 的四边形版一致：板只收法向压力 + 温度梯度、
   膜只收面内牵引 + 均匀升温；共旋三角版任何温度都 `NOT_IMPLEMENTED`；
5. 仍不做：三角板 / 膜屈曲 / P-Δ / 时程 / 施工阶段、随动压力、面内非均匀温度、
   MITC3 厚板、DKT 边中点转角实体化。

本 ADR 决定 BiO 如何把这份内核能力接成**契约、派生、门禁、结果与界面**。

## 2. 决策

### D1：新增四个独立单元类型，而不是给 `plate4` 加"三角"开关

```text
plate3                   3 结点，E/ν/thickness；只收法向压力 q3；温度只梯度
membrane3                3 结点，E/ν/thickness；只收面内牵引 q1/q2；温度只均匀
plate3-corotational      3 结点；只收法向压力；无温度；仅非线性静力 / 弧长
membrane3-corotational   3 结点；只收面内牵引；无温度；仅非线性静力 / 弧长
```

**理由**（与 ADR-0041 D1 同一立场）：单元类型是**求解路径的声明**。适配层按类型
选内核入口（`addPlate3` vs `addPlate4`）、IR 校验按类型判"能不能进非线性"、
派生按分析类型选型。一个 `triangular: true` 属性会逼所有消费方在"类型 + 属性"
两处判断，且属性缺失时的缺省会让"本该用三角版的模型静默按四边形算"。

谓词拆到"结点数 × 线性/共旋"四档：

| 谓词 | 含义 |
|---|---|
| `isPlate3ElementType` / `isMembrane3ElementType` | 仅**线性**三角版 |
| `isPlate3CorotationalElementType` / `isMembrane3CorotationalElementType` | 仅**共旋**三角版 |
| `isTrianglePlateMembraneElementType` | 四个三角类型任一（按结点数取几何） |
| `isPlateElementType` / `isMembraneElementType` | 线性 / 共旋 × 三角 / 四边形（板 / 膜语义） |
| `isPlateMembraneElementType` | 上述全部（荷载 / 温度 / axes 互斥等共性规则） |
| `isLinearPlateMembraneElementType` / `isCorotationalPlateMembraneElementType` | 按路径分组（门禁） |
| `isQuadSurfaceElementType` | **只含四边形**（4 角点几何） |
| `isSurfaceElementType` | 全部面单元（含三角壳 / 三角板 / 三角膜） |

> `isQuadSurfaceElementType` 在 P4.2b 前后**语义必须保持"4 结点"**：它被用于
> "按 4 个角点取几何 / 端力 24 元组"的判断。把三角类型并进去会让三角单元
> 按 4 角点取几何而静默错位。

### D2：派生选型按"角点数 + 面行为 + 分析类型"

`derive.ts` 的 `plateMembraneTypeFor(member, behavior, analysisType, cornerCount)`：

| 面行为 | `linear` / `modal` | `nonlinear-static` / `arc-length` | 其它路径（`p-delta` / 屈曲 / 时程 / 反应谱 / 施工阶段 / pushover） |
|---|---|---|---|
| `shell` + 3 角点 | `shell3`（仅线性静力） | 显式失败（shell3 无共旋 / K_g） | 显式失败 |
| `shell` + 4 角点 | `shell4` | `shell4-corotational` | 按 P4.1/P4.2 原有门禁 |
| `plate` + 3 角点 | `plate3` | `plate3-corotational` | 显式失败 |
| `plate` + 4 角点 | `plate4` | `plate4-corotational` | 显式失败 |
| `membrane` + 3 角点 | `membrane3` | `membrane3-corotational` | 显式失败 |
| `membrane` + 4 角点 | `membrane4` | `membrane4-corotational` | 显式失败 |
| `none` + 3 角点 | 显式失败（导荷规则按矩形四边推导） | 同 | 同 |
| `none` + 4 角点 | 不派生单元（只导荷，P1 起） | 同 | 同 |

- **删除** P6.2 的 `surface-triangle-behavior-unsupported`（"三角面只允许 shell"）
  在**板 / 膜**上的分支；该错误码只为"三角面 + `none`"保留（导荷没有三角规则）。
- `shell3` 路径**逐位不变**：三角面 + `shell` 仍是 `shell3`，仍只允许线性静力。
- 三角**板 / 膜**的路径门禁与四边形版共用同一段逻辑：只有 `linear` / `modal`
  可派生线性版，只有 `nonlinear-static`（standard / arc-length）可派生共旋版；
  `p-delta` / pushover 由 `plateMembraneTypeFor` 点名分析类型，屈曲 / 时程 /
  反应谱 / 施工阶段由派生入口的原始工况门禁点名替代。
- 面行为 = `none`（只导荷）**仍不派生单元**；三角面 + `none` 仍拒绝。

### D3：面荷载投影按内核三角局部系，不能用四边形公式

派生层把 `SurfaceLoad` 投影成局部 `[q1,q2,q3]` 时必须与内核同一个局部系：

```text
三角（addPlate3 / addMembrane3）：e3 = normalize((p2−p1) × (p3−p1))
四边形（addPlate4 / addMembrane4）：e3 = normalize((p3−p1) × (p4−p2))
两者都是 e1 = normalize(p2−p1)、e2 = e3×e1
```

`derive.ts` 的 `shellLocalFrame` 更名为 `surfaceLocalFrame` 并按结点数分支。
**不能用错公式**：三角形用对角线公式会让 `global-X/Y` 的投影整体偏一个转角，
荷载方向静默错误而不报错。

### D4：温度与共旋温度边界沿用 P4.1 / P4.2

| 类型 | 均匀升温 `Δt` | 温度梯度 `ΔT` |
|---|---|---|
| `plate3` | ❌ 拒绝（无膜刚度，不产生应力） | ✅ |
| `membrane3` | ✅ | ❌ 拒绝（无弯曲刚度，不产生曲率） |
| `plate3-corotational` / `membrane3-corotational` | ❌ 拒绝，点名"共旋版温度未实现" | ❌ 同 |

温度是**约束应变**，不能折算成等效外荷载；静默接受会让"加了温度"与"没加"
结果一样。共旋框架下温度自由应变的客观性未实现（内核 `NOT_IMPLEMENTED`）。

### D5：结果与界面

- `autoLocalAxes`：倾斜三角板 / 三角膜与四边形版走**同一条通道**（结果字段由
  内核透出、适配层映射、结果面板摘要）；轴对齐三角面不出现该键（旧结果逐位不变）。
- 端力口径：三角纯板 / 纯膜是**全局 18 元组**（3 结点 × 6），`bases = 'global'`
  （与 `shell3` 同一布局）。
- 属性面板：三角面的单元类型行按"行为 + 本次工况是否为非线性"显示
  `plate3` / `plate3-corotational` / `membrane3` / `membrane3-corotational`；
  面行为下拉从"只能 shell"改为 `shell` / `plate` / `membrane`（只导荷仍不提供，
  因为选了必然报错）；三角面提示改写为"派生什么 + 倾斜允许 + 非线性用共旋 +
  温度限制 + 只导荷不支持"，删除"三角板 / 三角膜未实现"旧文案。
- 模型树 / 构件表：`elementTypeLabel` 对 3 角面按行为显示
  `shell3` / `plate3` / `membrane3`（线性口径；非线性实际类型由属性面板按工况显示）。
- i18n：中英同步；`check:styles` 新增 0。

### D6：测试与验收分层

| 层 | 内容 |
|---|---|
| 契约 / IR | 四类型声明（3 结点、分量、温度能力）、三角退化（共线 / 零面积报错）、分量与温度边界、线性 vs 共旋双向路径门禁、三角 + axes 互斥 |
| 派生 | 线性 / 模态 → `plate3` / `membrane3`；非线性 / 弧长 → 共旋三角版；`p-delta` / 屈曲 / 时程 / 阶段 fail-closed；`shell3` 路径不变；三角 + `none` 拒绝；旧四角面 / 三角壳 IR 哈希冻结（HEAD 1970095 的四个哈希） |
| 适配（替身） | `addPlate3` / `addMembrane3` / 共旋入口参数逐位映射、面荷载入口与越权拒绝、旧产物缺入口提示、三角面 `autoLocalAxes` 映射 |
| 真机数值 | 倾斜 `(1,1,1)/√3` 三角板静力 / 模态 vs 水平参照（相对 < 1e-6）；三角膜单轴 `σ=Eε` 与均匀升温 `σ=−EαΔt/(1−ν)`（相对 < 1e-9）；共旋三角板悬臂大挠度 = 内核基准（8 段 `−1.942997 m`，相对 < 2e-3）；轴对齐旧结果 inputHash / 位移探针逐位不变 |
| 真机 UI | `docs/ui-mockups/real/p129-acceptance.mjs`：66 项检查、5 张截图、0 非预期 console error |

## 3. 被否方案

| 方案 | 为什么否 |
|---|---|
| 给 `plate4` 加 `triangular: true` 属性 | 属性缺失 = 四边形是一条静默降级通道；适配 / 校验 / 派生到处要判"类型 + 属性" |
| 三角面继续强制派生 `shell3` | 与用户明确的"纯板 / 纯膜"意图不符：会多出另一组刚度，且结果无法区分 |
| 把三角面自动补成四边形 | 改变面积与刚度并改变结点数；没有任何地方会报错 |
| 让三角纯板 / 膜也走 `addShell3` + 行为开关 | 单元类型必须是求解路径的声明；`addShell3` 没有压力 / 密度 / 温度入口 |
| 三角面 + `none` 用四边形导荷规则近似 | 45° 屈服线按矩形四边推导；三角面套用会得到错误的周边线荷载且不报错 |
| 三角板 / 膜在 `p-delta` / 屈曲 / 时程 / 阶段上按线性单元凑合 | 内核没有对应装配路径；结果"看起来正常、物理错误" |

## 4. 后果

- 图纸三角化的板 / 墙可以按纯板 / 纯膜建模，倾斜三角面同样支持；模态 / 非线性
  按同一套规则选型。
- 三角纯板 / 纯膜**没有**屈曲 / P-Δ / 时程 / 反应谱 / 施工阶段；这些路径显式
  拒绝并点名替代（shell / 线性静力 / 四边形）。
- 旧模型（四角壳 / 四角纯板膜 / 三角壳）的 IR、`inputHash`、位移逐位不变：
  派生指纹仍是 `default/v29`（新类型只在三角面 + plate/membrane 上出现）。
- 已知内核边界（记录在交付文档）：轴对齐**四边形**纯板放在 `z ≠ 0` 平面 + 面压
  时，内核的压力面内分量会留下 ~1e-13 舍入残量，被"抑制自由度上有荷载"检查
  拒绝；倾斜面（自动局部基路径）与 `z = 0` 不受影响。三角板 / 膜的真机基准
  都在 `z = 0` 或倾斜面上，不受该边界影响。
- 遗留（与内核一致）：三角板 / 膜屈曲 / P-Δ / 时程 / 阶段、随动压力、面内
  非均匀温度、MITC3 厚板、DKT 边中点转角实体化。

## 5. 验证

见 `docs/p4.2b-triangle-delivery.md` 与
`docs/ui-mockups/real/p129-verify-log.txt`（66/66 PASS）。
