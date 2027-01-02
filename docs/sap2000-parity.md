# 与 SAP2000 的功能对齐清单

> 目标（CTO 定）：通用结构设计模块在**插件化架构**下，功能尽可能对齐 SAP2000。
> 本文是唯一的功能对照表：新增能力先在这里登记，再派任务。
>
> 图例：✅ 已具备 · 🔨 进行中 · ⚠️ 部分（有基础但不完整） · ❌ 缺失

## 一、建模

| SAP2000 能力 | 我们 | 归属 | 备注 |
|---|---|---|---|
| 材料（弹性/密度/泊松/膨胀） | ✅ | `bio-struct-analysis` + `bio-plugin-library-cn` | 强度归规范插件（ADR-0019） |
| 材料库 | ✅ | `bio-plugin-library-cn` | C20–C50、Q235/Q355 |
| 截面：矩形/圆/圆管/H/箱/T/槽/角/Z/多边形 | ✅ | `section-shapes.ts` | 10 种形状族 |
| Section Designer（任意轮廓组合） | ⚠️ | `polygon` | 单材料多边形已支持；**多材料组合见下** |
| 组合截面（CFST/SRC） | 🔨 | T15 | `SectionDef.parts` + 换算截面 |
| 框架单元 | ✅ | `femrs` frame3d | Timoshenko 默认 |
| 桁架/索单元 | ⚠️ | `femrs` truss | 内核有，BiO 未接 |
| 壳单元（板/墙） | ✅ | `femrs` shell4 / shell4-corotational | 板/墙→shell4 已接通（`joints` 3 / 4 个节点 + `params.thickness`，v7）；几何非线性分析（`nonlinear-static` / `arc-length`）下自动派生为共旋 MITC4 壳；quad4/tri3 未接 |
| 实体单元 | ⚠️ | `femrs` hex8/tet4 | 内核有，BiO 未接 |
| 支座：固定/铰/滚动 | ✅ | `SUPPORT_PRESET_FIXED` | |
| 支座：弹簧 | ✅ | 文档 `Support.springs` → IR → `addSpring`；**线性 / 模态 / 屈曲 / 时程 / P-Δ / 非线性静力 / 弧长法**的装配都包含节点弹簧，反力含 `springForces`（弧长法取末态 `finalSpringForces`）；同自由度约束+弹簧在打开文档时即报错 |
| 支座：沉降 | ✅ | `Support.settlement` → `setConstraint`；两跨梁中支座沉降反力 `−6EIδ/L³` 误差 `1.6e-16`；时程分析下显式拒绝 |
| 单元端部释放 | ✅（IR）/ ❌（文档层） | `addFrame3D(..., release_i, release_j)` | IR 每端 6 个独立分量（`ux/uy/uz/rx/ry/rz`，共 12），线性静力 / 模态 / 瞬态支持；禁止两端同名平动/扭转（机构），两端弯曲允许；非线性 / 阶段 / 弧长 / P-Δ 对混合释放 fail-closed。释放端力恒 0，端位移走 `elementEndDisplacements`。**文档层 `StructMember.releases` 与 UI 未落（T4）** |
| 单元偏心（刚域） | ❌ | 内核缺口 | 影响组合截面形心偏移 |
| Link（线性 / 非线性连接） | ✅ | v10：顶层 `linkProperties`（`LinkPropertyDef`，12 种类型）+ 构件 `linkPropertyId` → 派生 Link 单元；线性方向 `effectiveStiffness = 0` 表示该分量不连接；局部轴 / 耦合 / 质量 / P-Delta 见 [ADR-0100](adr/0100-link-properties-local-axes-and-s2k-contract.md) | 当前 v10 必须引用 Link 属性，不再有成员级六刚度 `stiffness` 简写；历史 v9 / 早期 v10 内联数据只在迁移入口转换。零长 Link 用两个不同 joint id、同坐标表达，不再按坐标合并 |
| 刚性楼板/隔板 | ❌ | `AnalysisAssumptions.rigidDiaphragm` 有字段无实现；非阶段模型派生/状态会发出 `rigid-diaphragm-unimplemented` warning（不静默），存在施工阶段且为 true 时校验报错 | |
| 变截面构件 | ✅ | 派生细分（`taper` 桩号 + `taperSegments`）：同形状插值尺寸后按形状公式算特性；跨形状插值特性并 warning；16 段误差 0.16% |
| 楼层（Story） | ✅ | `bio-plugin-struct-multistory` | 分组种类 + 层指标 |
| 荷载样式 / 工况 / 组合 | ✅ | ADR-0020 | 三级 + v1→v2 迁移 |
| 楼面导荷（单向/双向板） | ✅ | [ADR-0077](adr/0077-general-surface-load-transfer.md)：按荷载指派选择 `target: shell / frames / joints` 与 `distribution: one-way / two-way`（旧文档仍走 `behavior:'none'` + `auto` 兼容）。3/4 角点、平面凸、任意朝向框架；矩形 45°、三角形形心、单向沿面积局部 1 轴；缺边框架折成角点集中力；轴向通过 `setFrameLoad("x")` 进入 `frame3d`（共旋/塑性铰由适配层折算等效节点力）。阶段 `spec.stages[].loads` 的样式也参与切点计划（关闭静默丢载）。**P4 入口**：工作台面荷载编辑器按每条荷载设置 / 显示 `transfer.target` 与 `distribution`（旧文档未写 `transfer` 时显示派生默认、不改则保持旧默认；只导荷面禁用 shell；新写入到框架强制显式 one-way / two-way）；AI `struct.add_load` / `struct.update_load` / `struct.list_loads` 与手册同步；属性检查器与模型树显示导荷；S2K 已支持只导荷面（含三角面）`Section=None`、`AREA LOADS - UNIFORM TO FRAME` 导出与重导入（`target='joints'` 仍显式跳过）。**当前边界**：任意四边形双向采用最近边 / 角平分线推广，SAP 对任意四边形的精确内部算法未公开，逐点 SAP 数值对拍留 P5 |
| 自动组合生成 | ✅ | `CombinationGeneratorSpec` + `gb50068-auto`（常用值，非规范表） | |
| 面荷载 | ✅ | `bio-struct-model` + `bio-struct-solver-femrs` | **法向 + 面内（膜荷载）**：文档 `SurfaceLoad` → IR `ElementLoad.components[0..2]`（**一律 N/m²**）→ 内核 `setShellMembraneLoad(id,q1,q2)`（分量 0/1，面内）+ `addShell4` 的 `pressure`（分量 2，法向）。两个入口**独立、可同时存在**，等效节点力线性相加。`local-x`/`local-y` 直连分量 0/1；`local-z` 直连分量 2；`global-Z` 只取法向（`q = p_z·n_z`，竖墙投影为零时显式失败）；`global-X`/`global-Y` 按壳局部系**完整投影**（面内→膜荷载，法向→压力）。局部系与内核同一算法：`e1 = normalize(p2−p1)`、`e3 = normalize((p3−p1)×(p4−p2))`、`e2 = e3×e1`。⚠️ `local-y`/`global-Y` 的表观方向**依赖角点顺序**：反转 1→2→3→4 时 `e1` 不变、`e3/e2` 反号，`q2` 与压力随之反号（内核约定，不是 bug）。面荷载只能作用于板/墙，杆件仍显式失败 |
| 温度荷载 | ✅ | `TemperatureLoad`（`kind: 'temperature'`）→ IR `LoadCase.temperatureLoads` → 内核 `setElementTemperature` | 均匀升温 + 梯度；温度是**约束应变**不是外力；α 取荷载显式值，缺省用材料 `alphaT`；梯度方向 = 单元局部 +z / 壳法向；frame 梯度需截面高度；只支持 `linear` / `p-delta` |
| 强制节点位移（按工况） | ✅ | `DisplacementLoad`（`kind: 'displacement'`）→ IR `LoadCase.prescribedDisplacements` → 适配层在建好模型后 `setConstraint` | 与模型级 `Support.settlement` 并列：工况值只在本工况生效，同结点同自由度**覆盖**模型级沉降；同一工况同自由度多来源**线性累加**；只允许 frame 端点；同一自由度非零弹簧 + 强制位移显式拒绝；只支持 `linear-static` / `p-delta`（非线性 / 弧长 / 阶段 / 模态 / 屈曲 / 时程 / 反应谱显式拒绝） |
| 预应力 | ❌ | `LoadCaseKind.prestress` 有词无实现（需初应变 / 索单元）；与未实现种类一样显式拒绝，不按外力算 | |
| 风荷载自动生成 | ❌ | 规范插件 | |
| 地震（反应谱/等效静力） | ⚠️ | 反应谱已接通（见 §二）；等效静力待规范插件 | 反应谱的谱由用户/规范插件给数据，本平台不做规范谱；等效静力（底部剪力法）属条文，未实现 |
| 移动荷载 / 影响线 | ❌ | `LoadCaseKind.moving` 有词无实现；与未实现种类一样显式拒绝（需影响线 / 移动荷载工况） | |
| 施工阶段 | ⚠️ | **线性 + 几何/材料非线性**（壳 / MPC / 弹簧 / 支座变化仍不支持）：`documentStages`（激活顺序 + 每阶段荷载）→ 线性走逐阶段增量重解（新构件出生无应力 + 刚体延伸安装位移），`nonlinear-static` 走内核 `solve_staged_nonlinear`（增量续算 + 单元出生 + 状态跨阶段；塑性铰 `θp` 跨阶段累积）；`struct.run_staged` 可查每阶段累计/增量；`gravityElements` 限定阶段自重。**仍显式拒绝**：壳 / Link / 节点弹簧 / MPC / 沉降 / 支座移动 / 拆除的阶段化，以及 p-Δ / 弧长 / 模态 / 屈曲 / 时程 / 反应谱 + 阶段（没有阶段语义）；龄期/徐变后置（ADR-0022 §四） | 桥梁必需；T1/T2/T3 已完成（壳阶段化、龄期、拆除仍后置） |

**温度荷载的语义（实现细节）**

- 温度是**约束应变**，不是外力：自由膨胀时内力恒 0；受约束才有内力。派生写进 IR 的
  `temperatureLoads`，**不混进** `elementLoads.components`（那是 N/m，会把 α 当集度）。
- `dtUniform`（K，均匀升温；负值降温）与 `dtGradient`（K，梯度）分开。梯度方向：
  `frame3d` 沿**单元局部 +z**（截面高度，绕 y 弯曲）、`shell4` 沿**板厚法向**；
  `dtGradient = T(+侧) − T(−侧)`，正值 = 正侧更热。文档层**故意不用** `T_top/T_bottom`：
  斜杆、竖柱、绕轴转过的截面下"上侧"有歧义。
- α（1/K）：荷载 `alpha` 优先；缺省取构件材料的 `alphaT`；两者都没有 → 显式失败（不猜）。
  荷载级覆盖材料级时分类报 warning。
- `frame3d` 的梯度需要**截面高度**：`SectionProperties.h`，或形状参数
  （`rect/h/box/tee/channel/zed` 的 `h`、`circle/ring` 的 `d`、`angle` 的 `a`、
  `polygon` 轮廓包围盒）。都没有 → 显式失败，**不**按内核矩形等效
  `sqrt(12·Iy/A)` 反算（H 型钢会算错）。截面相对单元轴转过角
  （`beta + principalAngle ≠ 0`）时梯度显式拒绝。
- 支持范围：梁/柱 → `frame3d`（非线性下 `frame3d-corotational`）、板/墙 → `shell4`（非线性/弧长下 `shell4-corotational`）；Link / 桁架 / 实体 /
  共旋梁柱 / **共旋壳（`shell4-corotational`）** / 塑性铰没有温度入口
  （共旋壳对温度显式报 NOT_IMPLEMENTED：温度自由曲率在当前构形下的客观性未实现）。
  分析类型只支持 `linear` / `p-delta`（其它路径静默忽略温度是不可接受的，因此
  显式失败；`nonlinear-static` / `arc-length` 下的板墙已是共旋壳，要施加温度请改用
  `linear`）。
- 真机对拍：两端固定杆 `N = −EAαΔt`、一端自由 `Δu = αΔtL` 且内力 0、
  固定梁梯度 `M = −EIαΔT/h`、四边固定壳 `σ = −EαΔT/(1−ν)`，相对误差 1e-9。

## 二、分析

| SAP2000 能力 | 我们 | 归属 |
|---|---|---|
| 线性静力 | ✅ | `femrs::solve_linear` |
| 自重 | ✅ | `solve_static_with_gravity` + `selfWeightMultiplier` |
| 模态 | ✅ | `solve_modal_js` 已接通：IR `analysisType` + `supportedAnalysisTypes` + `pick` 双重匹配 |
| 屈曲 | ✅ | `solve_buckling_js` 已接通（单工况参考荷载；gravity≠0 显式拒绝） |
| 时程 | ✅ | 文档层已可表达 `timeSeries`（`DocumentLoadCase.timeSeries` + `AnalysisConfig.timeHistory`）→ 派生进 IR → 内核 `solve_transient_js`；真机端到端：常值力 + 临界阻尼末态位移 = Timoshenko 静力解（相对误差 1.1e-9） |
| 反应谱 | ✅ | `response-spectrum`：适配层在**同一次求解**里先 `solveModal`（频率 / 质量归一化振型 / 参与系数 Γ）再按谱组合；谱由**用户或规范插件给数据**（`ResponseSpectrumSpec.points`，本平台不内置任何规范谱），组合方法 SRSS / CQC / ABS，CQC 用 Der Kiureghian 相关系数（ζ→0 时退化为 SRSS）。阶数按累计质量参与比自动截断（缺省 0.9，未达标只 warning），`maxModes` 显式给出即按其使用；未写 `maxModes` 时继承所引用 `modalCase.numModes`。**多方向合成系数由用户给**（如 1.0X+0.3Y+0.3Z；平台不内置规范值；缺省 1.0 并 warning）。结果：逐自由度位移响应（幅值）+ `modesUsed` / `massRatioByDir` / `periodRange` / warnings；工具摘要只给用了多少阶/三向参与比/合成最大位移。**不按荷载组合叠加**（谱代表地面运动，`cases` 为空）。谱外推到端点的周期会 warning（谱数据没覆盖） |
| 几何非线性（大位移） | ✅ | `nonlinear-static`：梁柱共旋（`frame3d-corotational`）+ **板/墙共旋 MITC4**（`shell4-corotational`，内核 `addShell4Corotational`）+ Newton。梁柱小位移一致性 6.1e-8、大位移双向误差 1.8e-4/3.1e-4（Bisshopp–Drucker）。**板/墙大位移已支持**：四边简支方板直接受分布压力（`pressure` + 膜荷载，随 λ 与结点力同一条载荷路径），真机 4×4 网格、L=1 m、t=0.01 m、q=100 kPa → `\|δ\|/t=3.69`、10 步收敛、每步 4–9 次迭代；同荷载下线性壳 `\|δ\|/t=14.46`，即**刚度硬化 3.91×**。小荷载极限 `δ/L≈1e-6` 时与线性 `shell4` 位移差 6.4e-15 m（相对 4.4e-9，受内核非线性残差的机器精度地板限制，不是模型差异）。刚体旋转客观性：整板绕任意轴 34°/178° 端力 2e-8 / 6.3e-8 N（相对 ~1e-16）。端力口径与线性壳相同：**全局 24 分量**（4 节点 × 6）、`bases='global'`、`types='shell4-corotational'`。**节点弹簧已进入 Newton 切线/残差**（内核 `ffa6890`），结果含 `springForces`；真机端部弹簧 `δ=P/(k+3EI/L³)` 相对误差 6.3e-10、与等效 Link 模型相对差 0。**自重仍不支持**（内核非线性入口没有重力项，`gravity≠0` 显式拒绝）；**温度不支持**（共旋壳对 `setElementTemperature` 报 NOT_IMPLEMENTED，派生 / IR 校验 / 适配层三层显式拒绝并点名原因）；**梁柱 udl 仍不支持**（共旋梁柱没有 udl 入口；壳的面荷载已支持） |
| 弧长法 / 后屈曲路径 | ✅ | `arc-length`：共旋单元 + Crisfield 球面弧长，把载荷因子 λ 也当未知量，**能连续跟踪极限点之后**的路径（λ 可下降、甚至反号，不会像力控制那样跳到远分支）。参数 `analysisConfig.arcLength`（maxSteps / maxIter / tolerance / psi）→ IR → 内核 `solve_arc_length`；结果契约是整条路径（`path` 只带 λ 与位移范数）+ 末态。工具摘要只给步骤数/收敛/极限点/末态 λ，**不吐整条路径**。板/墙与 `nonlinear-static` 一样改用**共旋壳**（壳的面荷载按 λ 加载）；无自重/梁柱 udl/温度/释放/非零指定位移（与非线同一套边界）。**节点弹簧已进入弧长切线/残差**（内核 `ffa6890`），末态含 `springForces`。真机：两杆浅拱极限点 λ=0.999978（闭合解，相对误差 2.2e-5），30% 悬臂末态与同 λ 载荷控制相对差 2.3e-12；带弹簧末态 `springForces=k·u`、`reactions=−springForces` |
| 材料非线性 | ✅ 梁柱集中塑性铰 | `DocumentMember.plasticHinge` → `nonlinear-static` + `frame3d-plastic`（双线性随动硬化，4 个标量铰）；只做**小位移**材料非线性，与共旋/P-Δ 互斥（见 §八）。内核另有 `hex8_j2`/`truss_plastic`，尚未接文档字段。**`arc-length` 下塑性铰被忽略并 warning**（该分析类型不会用塑性铰——弧长入口没有塑性状态量） |
| 施工阶段分析 | ⚠️ | 线性多阶段已实现（见上方「施工阶段」行）；两层框架实测：施工完成态下柱柱顶 12.391 vs 一次性 7.826 kN·m（**+58.3%**），施工峰值 15.000（**+91.7%**）。几何非线性阶段（T3）：两层柱算例下柱顶弯矩**线性 15000 < 逐阶段 16673.6 < 一次性 16695.3 N·m**（逐阶段与一次性差 0.13%，非线性下叠加原理失效；见 `staged-nonlinear.integration.test.ts`） |

## 三、结果

| SAP2000 能力 | 我们 | 归属 |
|---|---|---|
| 位移 / 反力 / 质量 | ✅ | `SolveResult` |
| 单元端力（N/V/M/T） | ✅ | 内核导出 + BiO 透传/组合叠加 + `envelopeElementForces` 包络 |
| 单元应力 | ⚠️ 库可用、未接工具 | `stress.ts` 的 `elementStressExtremes` / `maxNormalStressByCase` 已实现（端力 + 截面特性反算），但尚未接进工具表 / 编排，生产代码无调用方 |
| 组合截面各材料应力 | ❌ | 端力 + `n` 可反算（T15 已留 `ERef/n`） |
| 包络（Envelope） | ⚠️ 库可用 | `envelopeElementForces`（逐分量 max/min + 来源名）已实现，**生产代码尚无调用方**（未接结果层 / 工具） |
| 影响线 | ❌ | |

## 四、设计与验算

| SAP2000 能力 | 我们 | 归属 |
|---|---|---|
| 规范验算框架 | ✅ | `CheckSpec`/`CheckResult`（ADR-0018） |
| 一条真实判据 | ✅ | GB 50011 5.5.1 层间位移角 |
| 混凝土配筋设计 | ❌ | 规范插件 + 端力 |
| 钢结构构件设计 | ❌ | 同上 |
| 组合梁设计 | ❌ | 同上 |
| 基础/节点设计 | ❌ | 远期 |

## 五、交互

| SAP2000 能力 | 我们 | 归属 |
|---|---|---|
| 图形界面 | ⚠️ | 四面板（模型树/属性/荷载/结果），**视觉未经真人验收** |
| 编辑能力 | ⚠️ | store 全实体 CRUD；界面尚未接编辑 |
| API / 命令 | ✅ | 工具表 3 个工具（`struct.run`/`check`/`query_result`） |
| 导入导出 | ❌ | |

## 六、当前优先级（CTO 排定）

> **范围决定（2026-11-22）**：**与建筑规范相关的一切工作后置**，优先完善
> **通用结构分析/求解**能力。规范侧（材料牌号标注层、混凝土配筋设计、
> 钢构件稳定设计、风/雪荷载规范生成、更细的规范判据）暂停在现有状态：
> 已合并的 `bio-plugin-norm-cn`（强度表 / `M_pl` 承载力 / 3 条判据）保持可用，
> 但**不再新增规范相关工作**。
>
> 判据："这是**通用结构力学/数值方法**能力，还是**某部规范**的知识？"
> 前者优先，后者后置。



原有 1–7 项已全部完成（内核端力导出、面荷载接线、包络、导荷、自动组合、截面轴/偏心/弹簧/沉降、模态/屈曲/时程）。新的待办：

1. ~~**框架塑性**（集中塑性铰 / 材料非线性）~~ ✅ 完成（`DocumentMember.plasticHinge` → `frame3d-plastic` + `nonlinear-static`；真机端到端按 `M = 1.5·M_y` 对拍弹塑性位移，见 §八）
2. ~~**弧长法 / 跳支跟踪**~~ ✅ 完成（内核 `solveArcLength` + BiO `arc-length` 分析类型）
   - 内核：Crisfield 球面弧长；Williams 翻转架完整追踪、Lee 框架 snap-back、两杆浅拱逐点与闭合解 6.5e-9
   - BiO：独立分析类型（不复用 `nonlinear-static` 加开关——输入/输出形状不同：一个是终态，一个是整条路径）；
     派生仍用共旋单元；结果 `ArcLengthOutcome`（path / 末态 / 极限点），`cases` 只放末态；
     `converged=false` 编排层抛错，越过极限点返回 + warning；不按组合叠加
   - 真机对拍：两杆浅拱极限点 λ=0.999978（闭合解 `P_cr`，相对误差 **2.2e-5**）、
     越过极限点后 λ 显著下降；浅拱单步末态与同 λ 载荷控制相对差 **6.9e-11**、
     30% 悬臂末态与同 λ `nonlinear-static` 相对差 **2.3e-12**；无极限点算例 `limitPointDetected=false`；
     端部弹簧末态 `springForces=k·u`、`reactions=−springForces`（相对误差 0）
   - 边界：板/墙仍是线性壳；无自重 / 单元均布荷载 / 端部释放 / **非零指定位移**
     （弧长法要求单一参考荷载比例加载）；塑性铰被忽略并 warning；
     节点弹簧**已支持**（内核 `ffa6890` 起进入切线/残差，结果含 `springForces`）
   - 会失败的情形：初始切线奇异（机构）、参考荷载在自由自由度上恒为 0、
     `maxSteps` 不够（路径在极限点前被截断，`converged` 仍可为 true）、
     极限点附近迭代上限/容差过紧或 `psi` 过大导致某步重试仍不收敛（`converged=false`）
3. ~~**P-Δ 二阶效应**~~ ✅ 完成（内核 `solvePDelta` + BiO `p-delta` 分析类型）
   - 内核：线性单元 + 几何刚度迭代；放大系数 vs `1/(1−P/Pcr)` 误差 0.17% / 0.50% / 2.42%；`P>Pcr` 时 `converged=false` + `nearCritical=true`
   - BiO：真机端到端放大 1.990834 vs 2（**0.058% 偏差**）；`gravity≠0` 显式拒绝（内核无自重入口）；不按组合叠加
4. ~~**壳共旋（板墙大位移）**~~ ✅ 完成 —— 内核 `addShell4Corotational` + BiO
   `shell4-corotational`（`nonlinear-static` / `arc-length` 下板/墙自动派生）。
   - 真机：四边简支方板 q=100 kPa → `\|δ\|/t=3.69`、10 步收敛（每步 4–9 次迭代）、
     线性同荷载 `\|δ\|/t=14.46`（**刚度硬化 3.91×**）；小荷载极限与线性壳差
     6.4e-15 m（相对 4.4e-9，受内核残差机器精度地板限制）；
   - 刚体旋转 34°/178° 端力 2e-8 / 6.3e-8 N（力尺度 1e8 N）；
   - 面荷载（pressure + 膜荷载）进入非线性/弧长载荷路径，反力 = `−q·A`（相对 5e-12）；
   - 端力 24 个全局分量，与线性壳在同一位移下相对差 4e-12；
   - 边界：**自重仍不支持**（非线性/弧长入口无重力项）、**温度不支持**（共旋壳
     NOT_IMPLEMENTED，三层显式拒绝）、梁柱 udl 仍不支持（壳的面荷载已支持）。
5. ~~**Link 文档字段**~~ ✅ 已完成（v10：`linkProperties` + `linkPropertyId` → 派生 Link 单元；更早的 `DocumentLink` 已并入 `members[kind:'link']`）
6. ~~**导荷非均布**~~ ✅ 完成 —— 双向板（`b/a < 2`）的面荷载不再折成等效均布：
   - 在 45° 屈服线折点处把周边梁细分为 2–3 段（长边折点 `a/2`、`b−a/2`；短边跨中），
     两侧虚面加载同一根梁时折点取并集，单构件 > 8 段显式失败；
   - 线荷载用 IR 的 `ElementLoad.ramp`（i / j 两端集度）→ 适配层 `setFrameLoad`
     （`addFrame3D` 之后调用；同方向多条荷载先在派生/适配层按两端叠加）；
   - **对拍**（4 m 正方形板、四边简支、p = 10 kN/m²）：跨中弯矩 26666.666667 N·m vs
     解析积分 26666.666667（相对误差 **5.5e-16**）；跨中挠度 6.666666667e-4 m vs 解析
     6.666666667e-4（**3.3e-16**）。**等效均布**：跨中弯矩 20000（偏小 **25%**）、
     挠度 5.208333e-4 m（偏小 **21.9%**）——这正是必须换掉它的理由；
   - 单向板（`b/a ≥ 2`）保持均布、不切分，`inputHash` 与改造前逐位一致（测试硬编码对拍）；
   - 仍是近似的部分：只支持矩形虚面；屈服线图式固定为 45°（不因梁刚度比调整）；
     梁与虚面边必须共线且只取水平 / 竖向杆件；变截面 + 导荷时每段取段中点截面。
7. **MPC / 刚性楼板** —— `AnalysisAssumptions.rigidDiaphragm` 有字段无实现；非阶段模型派生/状态给 warning，`stage + true` 显式报错
8. ~~**施工阶段**~~ ⚠️ **线性 + 非线性已完成**（ADR-0022 T1/T2/T3）：文档 `documentStages`、线性逐阶段增量重解、`struct.run_staged`；`nonlinear-static` + 阶段走内核 `solve_staged_nonlinear`（增量续算 + 单元出生 + 状态跨阶段，femrs 已合并）；悬链线索阶段已支持（fem-rs 0.3.1）。**仍后置**：壳 / MPC / 节点弹簧 / 支座移动 / 体系转换 / 拆除的阶段化（内核 `NOT_IMPLEMENTED`，显式拒绝并给出改法）、龄期/徐变（ADR-0022 §四）；阶段端力仅单阶段 / 全悬链线索多阶段映射（含 u_act 单元的多阶段暂缺）

> 判断标准：**每项都要有可对拍的数值验证**（解析解、标准算例或商业软件结果），
> 没有对拍的"功能"不算完成——这是本项目一路坚持的口径。

---

## 七、P-Δ 与几何非线性静力的边界（工程师选型用）

两者**不是同一分析假定，不能互相替代**。

| 维度 | P-Δ（`p-delta`） | 几何非线性静力（`nonlinear-static`） |
|---|---|---|
| 单元 | 线性 `frame3d` / `shell4` / `link` | 共旋梁柱（`frame3d-corotational`）；声明了 `plasticHinge` 的构件用 `frame3d-plastic`（小位移材料非线性）；板/墙用**共旋壳** `shell4-corotational`（几何非线性 MITC4） |
| 平衡位置 | 未变形构形（小转角线性化） | 变形后构形（Newton 迭代） |
| 二阶效应来源 | 轴力折减横向刚度的 `K_g` | 大位移/大转角（P-δ + P-Δ + 变形后平衡） |
| 端力口径 | 与线性相同（`frame3d` 局部 12 元组，`bases=local`） | **共旋梁柱/桁架**：变形后局部端力（`bases=local`；梁柱 12 元组、桁架 `2·ndim`）；**共旋壳/板/膜**：全局节点分量（`bases=global`，壳 24 分量）；**集中塑性铰**：局部 12 元组（`bases=local`）。非线性表放在 `CaseResult.globalEndForces`，逐单元读 `bases/types` |
| 可施加荷载 | 结点力、单元均布、壳面荷载、端部释放 | 结点集中力 + **壳的面荷载**（pressure + 膜荷载，随 λ 加载）；无自重、无梁柱 udl、无温度、无释放 |
| 节点弹簧 | ✅ 线性装配包含，结果含 `springForces` | ✅ Newton 切线/残差包含（内核 `ffa6890`），结果含 `springForces` |
| 代价 | 线性解 + 2–6 轮回代 | 增量 Newton，可能不收敛/跳支 |
| 失效标记 | `converged=false` / `nearCritical=true` | `snapThroughSuspected` / `instabilityDetected` |

**选型判据**：

1. 侧移 < 跨度/50、构件转角 < 1/100 的框架二阶内力与侧移、轴压构件弯矩放大、桁架应力刚度折减 → **P-Δ 足够**；
2. 大位移/大转角（>1/100）、极限承载力、屈曲后路径、塑性铰后重分布、索/膜 → **必须 `nonlinear-static`**；
3. P-Δ 在 `P/Pcr ≳ 0.6`（`nearCritical=true`）或迭代不收敛时**不得作为设计依据**；
4. 两者都**不按荷载组合叠加**，一次只跑一条参考工况；
5. 两者都**没有自重入口**，自重需折算成等效结点力；
6. 两者都**不给极限承载力**，只回答"当前荷载下的响应"。

---

## 八、材料非线性（塑性铰）的边界

内核 `frame3d_plastic` 是**集中塑性铰**模型（不是分布塑性/纤维截面）。

| 能做 | 不能做 |
|---|---|
| 单调加载到屈服后的内力重分布 | **循环/滞回**（无捏拢、强度退化、断裂） |
| Pushover 屈服机制（强柱弱梁校核） | 局部屈曲、节点核心区、剪切破坏 |
| 一端设铰 / 两端设铰（缺省端 = 不屈服） | 大位移/共旋（塑性铰单元是小位移） |
| 双线性随动硬化（`α` 缺省 0.02） | `Iyz ≠ 0`（斜交截面）、刚域偏心 |
| 与 P-Δ **互斥**：`p-delta` 下塑性铰被忽略并 warning | 分布荷载/自重/质量（内核返回零） |

**容量来源**：`M_y = W_pl·f_y`。`W_pl` 由截面注册表算出（`WplU/WplV`，m³，几何量）
并已经**派生写进单元 `props.WplU/WplV`**：显式 `SectionProperties.WplU/WplV` 给出时
原样转写（`properties` 权威），否则由形状公式给出；组合截面没有单一定义的塑性中性轴，
注册表显式不给。`f_y` 属规范插件（材料不带强度）。文档字段
`plasticHinge.{i,j}.{my,mz}` 是**结果量**，由规范插件算好后写入——文档层不实现规范公式（ADR-0018）。

**已知限制**：

- 内核塑性单元的剪切面积固定 `κ·A = 5/6·A`；适配层对 `Asu/Asv ≠ 5/6·A` 的截面
  （H 型钢/箱形/圆管）**显式失败**，出路是在截面 properties 里显式写 `Asu = Asv = 5/6·A`；
- 单轴屈服只能在另一方向填大数（如 `1e12`）近似，契约暂不支持分量省略；
- `nonlinear-static` + 塑性铰时**几何非线性不生效**（塑性单元是小位移）；
  若同模型混有共旋构件，派生会给出 `plastic-hinge-small-displacement` warning；
- 塑性铰与 `taper`（变截面）不兼容：细分后段端会多出文档里没有的铰。
