# 结构设计数据清单

> 状态：**v0.3 文档现状对齐**（2026-12-22）。当前文档格式是 **v9**；字段级现行 schema 见
> [结构持久化存储 Schema 说明](struct-persistence-schema.md)。
> 依据：[ADR-0017](adr/0017-struct-core-and-specializations.md)（三层数据与特化插件）、
> [ADR-0007](adr/0007-engineering-model-vs-analysis-model.md)（工程模型 vs 分析模型）、
> [ADR-0056](adr/0056-struct-document-v7-joints-first.md)（v7 joints 一等实体）、
> [ADR-0059](adr/0059-section-material-composition-v8.md)（v8 材料/截面对象化）、
> [ADR-0060](adr/0060-brep-kernel-openNURBS-storage.md)（v9 几何）、
> [ADR-0021](adr/0021-sign-conventions.md)（当前符号约定与格式版本）。
> 用途：数据层分类与归属的清单来源。ADR 放判据与决策；**当前磁盘字段级 schema 以
> [结构持久化存储 Schema 说明](struct-persistence-schema.md) 和代码为准**。
> 口径：当前文档层为 **v9**；打开只接受 v9，v8 及更早版本显式拒绝、不做迁移。
> 说明：本文 §2 的逐字段表与“现状”列保留了 2026-11-20 v0.2 至 v7 的演进记录；
> v8/v9 的材料、截面、支座和结果差异以 schema 文档为准，不能把旧表当作当前字段清单。

---

## 0. 怎么用这份文档

- 每一行都是**一类数据**，标注它属于哪一层、谁产生、能不能手改、现在实现了没有；
- 做 `ProjectDocument` 或任何插件的契约时，从这里取字段，不要凭印象；
- 打 ❌ 的条目按需实现，不必一次做全——但**归属层**不能挪（那是 ADR-0017 定的）。

状态图例：✅ 已实现 · 🔶 部分实现 · ❌ 未实现 · ➖ 不属于当前阶段

---

## 1. 总表

| # | 类别 | 归属层 | 产生者 | 可否手改 | 现状 |
|---|---|---|---|---|---|
| ① | 几何与拓扑 | 文档 | 人 / 图纸提取 | ✅ | 🔶 |
| ② | 材料与截面 | 文档 | 人（选库） | ✅ | 🔶 |
| ③ | 边界与连接 | 文档 | 人 | ✅ | 🔶 |
| ④ | 荷载与组合 | 文档 | 人 + 规范/特化 | ✅ | 🔶 |
| ④b | 施工阶段 | 文档（计划）+ **分析层**（每阶段 IR）+ **结果层**（每阶段结果） | 人 + 派生 | ✅ | 🔶 文档 / 派生 / 哈希（T1）已实现；阶段求解（T2）与非线性阶段（T3）未做 |
| ⑤ | 分析设置 | 文档（配置） | 人 + 特化 | ✅ | ❌ |
| ⑥ | 分析结果 | **结果层** | 求解器 | ❌ | 🔶 |
| ⑦ | 验算与配筋 | **结果层** | 验算 / 配筋插件 | ⚠️ 见 §5 | ❌ |
| ⑧ | 交付（计算书/图纸/工程量） | **交付层** | 由前几层生成 | ❌ | 🔶 工程量统计已实现（只读派生内外表面积/体积/重量/质量）；计算书/图纸/修改记录未实现 |
| ⑨ | 元数据（约定/假设/溯源/审计） | 全层 | 系统 | ❌ | 🔶 |

---

## 2. 逐类字段

### ① 几何与拓扑

| 数据 | 字段 | 说明 | 现状 |
|---|---|---|---|
| 构件 | `id, kind, joints[], interiorJoints?, surface?, sectionId?, materialId?, groupIds?` | `kind`：按几何维度 `frame` / `surface` / `solid`，链接 `link` 也并入构件（ADR-0028 / ADR-0056） | ✅ v7：几何是 `joints`（joint id 有序数组；frame 2 / surface 3\|4 / solid 4\|6\|8 / link 2），构件本身不存坐标；面的 `surface.behavior` 与 `interiorJoints`（frame 内部连接点）已落；截面/材料是**定义引用**（`sectionId`/`materialId`，ADR-0017 §六） |
| 构件种类 | `frame, surface, solid` | 3 个几何维度；面再按 `surface.behavior` 分 `shell` / `plate` / `membrane` / `none` | ✅ `frame → frame3d`、`surface(shell) → shell4`、`surface(plate) → plate4`、`surface(membrane) → membrane4`、`surface(none)` 只导荷；🔶 `solid` 仍 fail-closed（P5）。P4.1 的纯板/纯膜**仅轴对齐面 + 线性静力/模态**；倾斜面 / 非线性 / 时程显式拒绝（P4.2） |
| 构件级细分 | `segments?: number`（1–64 整数，**仅 frame**） | 沿杆长等分 N 段、每段一个常截面 `frame3d`；缺省 / 1 = 不细分（写出时规范化删除该键）。v7 细分产生的内部分析结点用 `an:<n>` 命名空间（从 `maxJointId + 1` 起，不并入文档 `joints`）；释放 / 偏心只落首段 i、末段 j；自重 / 分布荷载 / 质量按段分配 | ✅ 字段 + 校验 + 派生（P2）；与 `taper` / 双向板虚面导荷切分**互斥 fail-closed**（本期不叠加），`inputHash` 随段数变化 |
| 端部释放 | 文档 `DocumentMember.releases: { i?: ReleaseDof[], j?: ReleaseDof[] }`（每端 6 个：`ux/uy/uz/rx/ry/rz`，共 12；复用 IR 的 `ReleaseDof`）→ IR `AnalysisElement.releases` | 两端铰接 = 释放 `ry`+`rz`（**只受轴力**的通用表达；v4 的 brace/truss 迁移时自动补）；释放后该分量端力恒 0；i/j 与 `joints[0]/joints[last]` 同序 | ✅ 文档字段（v4 引入，v5 沿用：缺省 = 两端刚接，写出时只为有释放的构件写键）→ 派生原样映射（同端按 `ux/uy/uz/rx/ry/rz` 固定顺序；变截面 / 只导荷面分段时 i 端只落第一段、j 端只落最后一段）→ femrs 位掩码 `addFrame3D(..., release_i, release_j)`，线性静力/模态/瞬态支持。文档校验与 IR 校验共用 `releases.ts`：分量合法/去重、非 frame 构件 `member-release-type-unsupported`、两端同名平动/扭转 `member-release-mechanism`；非线性/阶段 `member-release-in-nonlinear` + 适配层 fail-closed。UI 属性面板（T4b）已落 |
| 塑性铰 | `plasticHinge: { i?: {my,mz}, j?: {my,mz}, alpha? }` | 集中塑性铰容量（N·m）；`alpha` 硬化比 `[0, 0.5)`、缺省 0.02；只对 `frame` 有意义 | ✅ 文档层字段；`nonlinear-static` 下派生 `frame3d-plastic`，其它分析类型忽略并 warning。两端释放 `ry`+`rz` 的只受轴力构件不做塑铰提案/复核 |
| 偏心 | `eccentricity: { dx, dy, dz }` | 梁柱偏心、节点偏心 | ❌ |
| 截面朝向 | `orientation` / `bDir` + `hDir` | 局部轴的摆放 | ✅ 派生时按默认规则算 |
| 洞口 | `hostMember, position, size` | 板/墙开洞 | ❌ |
| 连接关系 | 谁和谁相连 | 由 `joints[]` 的**同一 joint id** 直接表达（共享节点就是同一实体） | ✅ 文档层显式 |
| 孤立节点 | 没有独立字段：**没有被任何构件 / Link / 刚性连接 / 编组引用的 joint** 就是孤立节点 | v6 的 `isolatedNodes?: Point3[]` 已删除；孤立节点有持久 joint id，可吸附、可作构件起点，也可直接加支座 / 荷载；删除前检查引用 | ✅ 文档字段（`joints[]`）+ 仓库 CRUD（可撤销）+ 视口吸附/绘制；`nodeKey` 容差 1e-6 m |
| 分组归属（特化） | （不存）由 `GroupKindSpec.resolve()` 算 | `Group.membership` 缺省 = `resolved`；楼层/跨/节间/阵列等轴由声明该 `kind` 的特化解释（ADR-0033） | ✅ 契约与校验保留；通用层不解释成员 |
| 通用编组（显式成员） | `Group.membership:'explicit'` + `DocumentMember.groupIds: number[]` + `Group.jointIds: number[]`（P7.4 / ADR-0056） | **单一真相源**：构件 / 连接成员挂对象侧；节点成员是组侧 **joint id 集合**（去重升序、空集合省略、引用必须存在，`group-joint-*`）。删组在同一命令里清构件 / 连接引用、丢弃 jointIds；删 joint 前检查组引用（ADR-0035 / ADR-0042 的 v7 形状） | ✅ 契约/校验/存储命令/`POST /api/struct/groups`/模型树「编组」组（构件 + 连接 + 节点计数）+ 构件表过滤 + 属性面板分类计数（含悬空）；后续分步施工只展开构件 |

> **显示颜色（P153）**：本轮**不给材料 / 截面加颜色字段**（避免 schema / 校验 / 迁移改动）。原始模型的「按材料 / 按截面」着色按 id 生成确定性颜色，将来定义上若出现可选颜色字段则优先；分组仍读 `attributes.color`，没有颜色时也按组 id 生成。颜色只影响显示，不进分析 IR / `inputHash`，见 [model-color-modes.md](model-color-modes.md)。

### ② 材料与截面

| 数据 | 字段 | 说明 | 现状 |
|---|---|---|---|
| 材料身份 | `id, name('C30'), kind(concrete/steel/composite)` | 引用目标 | 🔶 只有字符串 `material` |
| 材料来源 | `origin: { kind:'manual', note? } \| { kind:'library', libraryId, libraryVersion, entryId }` | 导入即快照，库升级不影响已有项目（[ADR-0019](adr/0019-material-and-section-libraries.md)） | ❌ |
| 强度 | `fck, fcd, ftk, ftd, fy, fyd` | 验算必需 | ❌ |
| 弹性 | `E, ν` | `E` 现由构件 `props.E` 或材料表给 | 🔶 |
| 物理 | `density, alphaT`（线膨胀系数） | 自重、温度作用 | ✅ `density` 由派生写进单元 props，适配层传给内核；`alphaT` 是温度荷载 `alpha` 的**缺省来源**（荷载显式值覆盖材料值，两者都没有时派生显式失败，不猜 α） |
| 截面身份（框架） | `frameSections[]`: `id, name, shape, params` | `shape`：10 种单材料形状（`rect/circle/ring/h/box/tee/channel/angle/zed/polygon`）+ `composite` | ✅ `params` 按形状注册表校验，另支持显式 `properties` / `outline` / `principalAngle`（ADR-0045：与面截面是两个独立集合，共享 id 空间） |
| 截面身份（面） | `surfaceSections[]`: `id, name, params.thickness` | 只有厚度（米）；没有 shape / properties / 主轴 | ✅ 被参与刚度的面引用时必须为正；多余键报 warning 并指路框架截面（ADR-0045） |
| 截面特性 | `A, Iu, Iv, J` | 刚度矩阵用 | ✅ `rectanglePrincipalMoments` |
| 截面模量 | `Wu, Wv` | 抗弯验算用 | ✅ `SectionProperties.Wu/Wv`；按形状算时写进 `props.Wu/Wv`（显式 `properties` 路径不转写，见 `stress.ts`） |
| 塑性截面模量 | `WplU, WplV` | `M_p = W_pl·f_y` 的几何因子（m³，几何量、与材料无关） | ✅ `SectionProperties.WplU/WplV`；形状公式算出、或按 `properties` 权威转写进 `props.WplU/WplV`；组合截面不给（塑性中性轴取决于材料强度比） |
| 截面高度 | `h` | **温度梯度**用的截面高度（m，沿单元局部 z）：自由曲率 `κ = −α·ΔT/h` 的分母 | ✅ `SectionProperties.h`；读取顺序 `properties.h` → 形状参数（`rect`/`h`/`box`/`tee`/`channel`/`zed` 的 `params.h`、`circle`/`ring` 的 `params.d`、`angle` 的 `params.a`、`polygon` 轮廓高度）；**不进刚度矩阵**，只服务温度梯度；frame3d 梯度取不到高度时派生显式拒绝（不按矩形等效 `sqrt(12·Iu/A)` 反算）；参与截面去重比较（仅 `h` 不同的两条截面不是同一条定义） |
| 剪切面积 | `Asu, Asv` | 抗剪验算用 | ❌ |
| 塑性发展系数 | `gammaU, gammaV` | 钢结构验算用 | ❌ |

### ③ 边界与连接

| 数据 | 字段 | 说明 | 现状 |
|---|---|---|---|
| 支座 | `joint(joint id), preset(fixed/pinned/roller/spring/one-way/custom)` | 见 ADR-0017 §七 / ADR-0056；`custom` 没有预设默认掩码（新增能力，不改变旧预设语义） | ✅ 文档 `Support` → 派生 IR `Restraint`（预设 + 固定掩码 + 弹簧 + 沉降） |
| 固定自由度掩码 | `fixed: number` | 6 位（`0b111111` = 固接），位序 `[uX,uY,uZ,rX,rY,rZ]`；旧预设必须等于 `SUPPORT_PRESET_FIXED[preset]`（`support-mask-preset-mismatch`），`custom` **必须显式给出**且可任意组合（仅转动 / 单平动 / 混合），但至少一位固定、或一个正弹簧、或非零沉降（`support-custom-mask-missing` / `support-custom-empty`）；同一自由度固定 + 弹簧报 `support-springs-conflict`（派生 / store 同口径） | ✅ |
| 弹簧刚度 | `springs: number[6]` | 弹性支座 | ✅ `Support.springs` → IR → femrs `addSpring`；**线性 / 非线性 / 弧长 / 时程 / 模态 / 屈曲 / P-Δ 全部参与**（2026-11 修复：此前 Newton 装配漏弹簧），结果含 `springForces = k·u`、`reactions = −springForces`；`struct.run` 的 `cases[].spring` 摘要给出绝对值最大者（结点 / 分量 / 单位）与参与的弹簧自由度数——**字段缺省 = 求解器没导出 springForces，不是"没有弹簧"**，全 0 才是 `activeCount: 0` |
| 节点附加质量 | `Joint.mass: number[6]`（`[mX,mY,mZ,rX,rY,rZ]`，kg / kg·m²） | 结点属性（与支座 / 弹簧 / 局部系并列）；6 个有限非负数、至少一个非零；设备 / 水箱直接挂结点，不再属于质量源 | ✅ 文档校验 `joint-mass-*` → 派生 `AnalysisNode.mass` → femrs `addNodalMass`（平动 + 转动，lumped）；对全部模态 / 时程 / 反应谱工况生效，静力 / 屈曲不消费；3 自由度模型的转动分量显式拒绝 |
| 沉降 | `settlement: number[6]` | 支座沉降工况 | ✅ `Support.settlement` → IR → femrs `setConstraint`（线性/非线性）；时程分析以零初始构形积分，非零沉降**显式拒绝** |
| 支座局部坐标轴 | `Support.axes: { x, y, z }`（`Vec3 = [number, number, number]`） | 三行 = 局部 x/y/z 轴在**全局**中的方向余弦（右手单位正交基，三行单位 / 两两正交 / det = +1）；给出后该支座的 `fixed` 掩码、`springs`、`settlement` 分量改按**局部系**解释（位序仍是 `[uX,uY,uZ,rX,rY,rZ]`），`settlement` 正方向改为沿局部轴正方向；缺省 = 全局轴（[ADR-0027](adr/0027-node-local-axes.md)） | ✅ 文档字段 + 校验 `support-axes-invalid/-not-unit/-not-orthogonal/-left-handed`（容差 1e-9，与内核同口径）+ 派生原样透传 `Restraint.axes` + store CRUD（设置/替换/清除）+ `inputHash` 覆盖；内核装配与其余分析路径的 fail-closed 由内核分支实现 |
| 节点刚接/铰接 | 半刚性转动刚度 | 与"端部释放"分工：释放是构件端，节点是交汇处 | 🔶 `members[kind:'link']` 可表达两个 joint 之间的弹簧（含两个同坐标 joint 的零长度连接，v7 不再按坐标合并节点）；但质量源按面荷载角点反查 joint 时坐标重合会显式失败 `v7-derivation-coincident-joints`，需错开或在节点属性 `mass` 上直接给附加质量 |
| 连接（Link，v10） | `DocumentMemberV8(kind:'link'): { id, name?, joints: [i,j] 或 [i], linkPropertyId, beta?, linkAxes?, linkGround?, groupIds?: number[] }`；属性定义在顶层 `linkProperties`（v6 的顶层 `links[]` 已并入 `members`） | 两结点 **joint id**（或 1 个 joint + `linkGround:true`）；当前 v10 每个 Link 都必须引用非空且存在的 `linkPropertyId`，不能使用成员级 `stiffness`。线性 / 非线性、耦合、质量、局部轴由 `LinkPropertyDef` 表达（ADR-0100）；`groupIds` 与构件同构（P7.4） | ✅ 派生 Link 单元 → 内核 `addLink` / `addLinkEx` / `addNonlinearLink`；视口绘制连接线并按组着色 / 高亮。历史 v9 / 早期 v10 内联六刚度只经迁移入口转换为属性；v6 只读投影可能仍写 `stiffness`，仅是历史视图 |
| 基础 | `type, size, depth, bearingCapacity, pileType` | 地基基础（后续插件） | ➖ |

### ④ 荷载与组合

| 数据 | 字段 | 说明 | 现状 |
|---|---|---|---|
| 工况 | `id, name, kind, gravity?, loads[]` | `kind`：恒/活/风/雪/地震/温度/预应力/移动 | 🔶 IR 有 `name/gravity/forces/elementLoads/equivalentLoads`；温度是**约束应变**，单独走 `temperatureLoads`（不折进外力）；`equivalentLoads` 是 gravity 线荷载轴向分量的**等效端节点力**溯源（求解不读，见线荷载行） |
| 点荷载 | `joint(joint id), components / direction` | 结点集中力/力矩 | ✅ 文档 `components`（全局六分量）或 `{direction:'gravity', q}`（q>0 向下，二者互斥）；锚点从 v6 的 `member+end` 换算为 joint |
| 线荷载 | `member, direction('local-u'/'local-v'/'local-w'/'gravity'/'global-X/Y/Z'), q, q2?` | 梁上均布 | ✅ `local-u/v/w` 与 `global-*`/`gravity` 已接通；`local-u` 写 `ElementLoad.components[0]`/`ramp[0]`，线性 frame3d 走真实 `setFrameLoad("x")`，共旋/塑性铰由适配层折算成一致节点力。`gravity` 按世界重力 `(0,0,-1)` 逐单元**完整分解**：横向 qy/qz 进 `ElementLoad`；其轴向分量（竖杆 / 斜杆）目前仍折算成**等效端节点力**写 IR `forces`，并在 `LoadCase.equivalentLoads` 逐段记录 `{kind:'line-axial', member, element, length, qx1, qx2?, nodeForces}`（一致节点荷载 `F_i=L(2qx1+qx2)/6`、`F_j=L(qx1+2qx2)/6`；静力等效，杆件轴向内力分布是近似值，派生 `warnings` 以 `line-load-gravity-axial-equivalent` 说明）。水平杆 qx=0，IR 与 P283 逐位一致。 |
| 面荷载 | `member, direction, q, transfer?` | 楼面/墙面 | ✅ 七个方向全部接通：`local-u/v/w`、`global-X/Y/Z`、`gravity`；`transfer` 按荷载指派 `target: shell / frames / joints`，框架可配 `distribution: one-way / two-way / auto`。到壳时沿用壳 / 板 / 膜方向语义（法向 / 面内能力边界显式失败）；到框架 / 节点支持全部七个方向，框架按局部三轴分解（`qu` 进入内核真实轴向），节点按 3/4 角点一致节点力。3/4 角点、平面凸；矩形双向 45°、三角形形心、单向沿面积局部 1 轴；缺边框架折成角点集中力；任意四边形双向为最近边推广（精确 SAP 对拍留 P5）。`surface.behavior='none'` 缺省 `frames/auto`，其余缺省 `shell`；三角与四角只导荷面均支持（三角 `none` 见 ADR-0090）。**P4**：文档层 / store 写入守卫 / 派生层三处校验同一组组合（unknown 枚举、非 frames 带 distribution、只导荷面选 shell）；工作台编辑器按每条荷载设置 / 显示 `transfer`（旧文档未写时显示派生默认、不改则不写字段；新写入到框架强制显式 one-way / two-way）；AI `struct.add_load` / `struct.update_load` 接受 `transfer`；属性检查器 / 模型树显示导荷。**格式版本不升级**：`transfer` 是可选字段，缺省语义与旧文档一致，旧文档可原样打开，无需迁移。S2K 已支持只导荷面 `Section=None` 与 `AREA LOADS - UNIFORM TO FRAME` 导出 / 重导入（`target='joints'` 仍显式跳过）。点荷载 (nodal) 支持 `components` 或 `{direction:'gravity', q}`（q>0 向下，二选一）。`temperature` / `strain` / `displacement` / `face-pressure` 没有方向字段，不接受 gravity |
| 温度荷载 | `member, dtUniform, dtGradient?, alpha?, ignored?` | **约束应变**（初应变），不是外力：`dtUniform` 均匀升温（K，负值降温）；`dtGradient` 梯度（K，缺省 0），方向为 frame3d 单元**局部 +z** / shell4 **壳法向 +n**，即 `dtGradient = T(+z) − T(−z)`（正值 = +z / 法向正侧更热）；`alpha`（1/K）缺省取构件材料 `alphaT`，显式给出时覆盖材料值（校验器报 warning）；`ignored=true` 是**显式忽略**（ADR-0087）：不参与任何工况、文档校验给 `temperature-load-ignored` warning、结果不含该荷载；忽略荷载 warning 保留，设计页签不受其影响（ADR-0091）；取消忽略后重新按正常规则校验/派生 | ✅ 文档 `TemperatureLoad` → 派生 IR `temperatureLoads`（`ElementTemperature`，与 `elementLoads` 并列）→ 内核 `setElementTemperature` 按约束应变求解；α 与温差都缺失/非法、同一工况同一单元重复、或 frame3d 梯度取不到截面高度 / 截面转过角（`beta + principalAngle ≠ 0`）时**派生显式拒绝** |
| 强制节点位移 | `joint, components { ux, uy, uz, rx, ry, rz }` | **按工况**的指定位移（不是模型级沉降）：平动 m、转动 rad，全局坐标正方向；v7 直接锚 **joint**（v6 的 `member + end` 迁移成 joint）。工况 `factor` 乘到六个分量；同一工况同一节点同一自由度多来源**线性累加**；与 `Support.settlement` 同自由度时**工况值覆盖**模型级沉降；同一自由度非零弹簧 + 强制位移 → 显式错误 | ✅ 文档 `DisplacementLoad` → 派生 IR `LoadCase.prescribedDisplacements`（`PrescribedDisplacement`：`node` + 长度 = `dofs` 的 `values`）→ 适配层在 `#applyRestraints` 之后 `setConstraint`。**支持 linear-static 与 p-delta**；非线性 / 弧长 / 阶段 / 模态 / 屈曲 / 时程 / 反应谱显式拒绝（IR 校验 + 适配层双保险）。`dofs = 3` 模型的转动分量显式拒绝 |
| 自重 | `gravity` 系数 | 按容重自动施加 | ✅ 派生写入 `density`，适配层按 `gravity × g` 传给内核 |
| 显式忽略（温度 / 应变） | `TemperatureLoad.ignored?` / `StrainLoad.ignored?` / `SurfaceStrainLoad.ignored?` | `true` = 该条荷载明确不参与任何工况；缺省 / `false` = 正常参与。字段校验仍要合法，只有目标单元 / 分析类型的能力判定被跳过；文档校验输出 `temperature-load-ignored` / `strain-load-ignored` warning，派生层跳过；忽略荷载 warning 保留，设计页签不受其影响（[ADR-0087](adr/0087-ignored-temperature-strain-loads.md)、[ADR-0091](adr/0091-ignored-loads-do-not-block-design.md)） | ✅ 文档校验 + store 写入守卫 + 派生跳过 + 荷载编辑器勾选 + `struct.add_load` / `struct.update_load`；**格式版本不升级**（可选字段）；另有派生自动忽略（下一行） |
| 自动忽略（温度 / 应变） | 无文档字段（派生输出 warning） | 目标能力不匹配时派生层整条跳过：`temperature-load-auto-ignored` / `strain-load-auto-ignored`，消息带工况、样式、loads 下标、构件、原因；不写 `ignored`、不改文件，修正目标自动恢复；数值 / 缺 α / 重复等数据错误仍硬失败；忽略 warning 保留，设计页签不受其影响（[ADR-0089](adr/0089-auto-ignore-incompatible-temperature-strain-loads.md)、[ADR-0091](adr/0091-ignored-loads-do-not-block-design.md)） | ✅ 派生层预检 + 校验问题表 / 模型检查；设计页签门禁已取消；当前覆盖温度 / 应变，线 / 面 / 节点 / 体块待扩展 |
| 取值依据 | 风：`w0, roughness, muS`；地震：`intensity, siteCategory, group, damping, periodReduction` | **不是荷载条目**，是生成荷载的输入 | ❌（应归特化/规范插件） |
| 组合 | `id, name, type(基本/标准/准永久/偶然), factors(caseId→系数)` | 见 §4.2 | 🔶 IR 有，按 name 索引 |
| 包络 | `envelopeElementForces(cases)` | 结果层纯函数（库可用；工作台/计算书尚无调用方） | ⚠️ |

### ④b 施工阶段（[ADR-0022](adr/0022-construction-stages.md)，T1）

**三层各回答一个问题，不把三种含义塞进一个字段**（ADR-0022 §二回答本清单原 Q3）：

| 层 | 内容 | 字段 | 现状 |
|---|---|---|---|
| 文档层 | **一个模型 + 一份施工计划** | `ProjectDocument.documentStages?: DocumentStage[]`；`DocumentStage { id, name, activates: memberId[], loads: LoadPatternRef[] }`（数组顺序 = 施工顺序；无 `deactivates`、无阶段改截面） | ✅ `FORMAT_VERSION` 2 → 3；`migrateDocumentV2ToV3` 只升版本；缺省 / 空数组 = 不分阶段（旧语义逐位不变） |
| 分析层 | **每阶段一份完整 IR** | `DerivationResult.stages?: DerivedStage[]`，`DerivedStage { stage, name, members[], elements[], model: AnalysisModel }`；子模型：全局稳定结点 / 单元 id（取自完整模型）、全活动集、`dofs` 取完整模型值、每阶段**一个增量工况**（名字 = 阶段名）、不含组合 | ✅ `deriveAnalysisModel` 产出；`deriveStages()` 只产出阶段 IR + 哈希，**不调用求解器**；阶段无荷载不生成工况 |
| 分析层 | **阶段自重只作用于新增构件** | `LoadCase.gravityElements?: elementId[]`（缺省 = 全部单元）；阶段工况写"本阶段新增单元" | ✅ 派生写入、IR 校验、进 `inputHash`；求解侧装配归 T2 |
| 结果层 | **每阶段一份结果** | 阶段结果按 `hashStagedAnalysis(stages)` 绑定，与一次性结果**不共享缓存槽**；每阶段累计 / 增量位移、反力、端力、激活集 | ❌ T2（线性阶段求解）；T1 只到 IR + 哈希 |
| 校验 | 阶段计划的自洽性 | 悬空 / 重复 / 漏分配构件、悬空 / 重复样式、未实现种类（两级）、壳 / 支座 / Link 不得晚于第 1 阶段、非零沉降、`rigidDiaphragm`、非 linear 分析类型、阶段自重缺 density、阶段孤岛 | ✅ 文档层 `stage-*` error/warning + 派生层显式失败 |

**v1 的边界（显式失败，不静默降级）**：无龄期 / 徐变 / 收缩（没有时间轴）、无拆除 / 钝化、
无支座变化 / 体系转换、无壳阶段化（板 / 墙必须第 1 阶段激活）、无非线性阶段化
（`nonlinear-static` / `arc-length` + 阶段报"内置非线性阶段的求解器语义尚未实现"）、
阶段结果不进组合 / 使用阶段验算、阶段指标不算。

**阶段哈希进什么**：阶段顺序、激活集合、每阶段荷载引用（含 `gravityElements`）、阶段名；
**不进**：阶段 `id`、`nextId`、`guid`、编辑历史（ADR-0022 §五）。

### ⑤ 分析设置

| 数据 | 字段 | 说明 | 现状 |
|---|---|---|---|
| 分析类型 | `linear / p-delta / modal / response-spectrum / time-history / buckling / pushover` | `linear` / `nonlinear-static` / `p-delta` / `modal` / `buckling` / `time-history` 已接通（文档 → 派生 → 适配层 → 工作台）；`response-spectrum` / `pushover` 只有枚举，校验器显式拒绝（不降级成静力） | ✅ |
| 温度 × 分析类型 | 仅 `linear` / `p-delta` | 带 `temperatureLoads` 的工况只有这两类有温度求解路径；共旋（`nonlinear-static` / `arc-length`）、模态、屈曲、时程入口没有温度状态量，静默忽略会让"加了温度"与"没加"结果完全一样 | ✅ 校验器 `temperature-analysis-unsupported` **显式拒绝**（不是 warning）：派生照常产出 IR，闸门在 IR 校验 → 求解之前 |
| 离散化 | `shellTargetSize` + 构件 `DocumentMemberV7.segments` | 壳网格目标边长（模型级）；构件细分是**构件级**设置（模型级 `segmentsPerMember` 已从 v5 删除）。`segments` 语义见 §2 ①"构件级细分" | 🔶 `shellTargetSize` 字段保留、尚未参与派生；`segments` 已落字段 / 校验 / 派生（P2） |
| 假定 | `rigidDiaphragm, planeSection, slabInplaneStiffness` | 每条可勾选、进计算书 | ❌ |
| 质量源 | `massSources[]`：`id / name / selfWeight? / loadPatterns?`；工况用 `spec.massSourceName` 引用；legacy `spec.massSource` 保留只读语义 | 命名质量源只改变材料密度与按样式转出的质量：`selfWeight=false` 按工况把材料密度质量清零；`loadPatterns` 支持节点荷载（分量 `m = \|fz\|/g`，或 `gravity` 形式 `m = \|q\|/g`，加到三个平动分量）、世界竖向（`global-Z` / `gravity`）的线荷载（`\|q\|×长度/g`，两端各一半）与面荷载（`\|q\|×面积/g`，角点均分，面积用 Newell 多边形）。其它方向 / 温度 / 应变 / 强制位移显式拒绝。legacy `dead` / `dead+live` 两者都只取材料密度质量（旧文档逐位不变）。静力 / 屈曲不消费质量源（校验 warning）。旧的 `addedMasses` 字段显式报错指向 `Joint.mass` | ✅ 文档 / 校验 / 派生 / femrs 适配层 / 定义对话框 / 模型树 / 工况下拉；精确 tributary 分配与局部方向转质量仍留后续（见 `docs/acceptance/p105/README.md`） |
| 阻尼 | `dampingRatio, rayleigh` | 动力分析用 | ❌ |
| 收敛 | `maxIterations, tolerance` | 非线性用 | ❌ |

### ⑥ 分析结果

| 数据 | 字段 | 说明 | 现状 |
|---|---|---|---|
| 节点位移 | `displacements: Float64Array`（按 dof） | | ✅ |
| 支座反力 | `reactions: Float64Array` | 符号约定 `R = f_int − f_ext` | ✅ |
| 质量 | `mass: Float64Array`（集中质量对角阵，每个平动方向各存一份） | 模态/时程的质量来源 | ✅ 内核导出 → `CaseResult.mass`；`struct.run` 的 `cases[].mass` 摘要给 `total`（沿分量 0 逐结点求和 = `density·ΣV`，kg）与 `activeCount`（非 0 分量数）——**缺字段 = 求解器没导出 mass，不是"模型没有质量"**；数组全 0 才是 `activeCount: 0` |
| **单元端力** | 梁端 `Mi, Mj, Vi, Vj, N`；杆 `N`；板（壳给 24 个全局节点分量） | 结构分析的核心产出 | ✅ 内核导出 → 线性 `CaseResult.localEndForces` / 非线性 `CaseResult.globalEndForces`（逐单元 `bases/types` 标口径：**共旋梁柱/桁架 = 变形后局部端力（`bases=local`）**，**集中塑性铰 = 局部 12 元组**，壳/板/膜/实体/索 = 全局节点分量，线性 `frame3d` = 局部；表名不等于口径，必须读 `bases`）→ 包络/应力/工具摘要；`struct.run` 的 `cases[].endForces` 按**六类内力**各给一个绝对最大值（轴力 0/6、剪力 y 1/7、剪力 z 2/8、扭矩 3/9、弯矩 y 4/10、弯矩 z 5/11；符号保留、带分量下标与单元 id），旧字段 `maxBendingMoment` / `maxAxialForce` 保留 |
| **端部位移** | `elementEndDisplacements`（CSR：`values/offsets/elementIds/bases/types`） | `frame3d` 局部 12 元组；释放端是 `u_b` 回代值（节点转角已剔除，画变形图必须用它）；壳/Link 为全局分量 | ✅ 内核 `solveStatic` → `CaseResult.elementEndDisplacements`；适配层**只在模型有释放时**填充（无释放时节点位移=端位移，省略以控制响应体积）→ `/api/solve` 的 `cases[].elementEndDisplacements`（CSR 与 `elementIds` 对齐，缺省 = 没有，不是零）。**组合结果**：来源全都有时按组合系数逐位线性合成（CSR 布局逐项核对，不一致显式失败）；来源全都没有（无释放模型）不引入该字段；部分来源缺 → 显式失败（不按 0 补） |
| 应力 | `σx, τxy, 主应力, von Mises` | 壳/实体用 | ❌ |
| 模态 | `frequencies, eigenvalues, modes[], massParticipation?` | `massParticipation` 内核未导出，缺省 = 未知（不是全 0） | ✅ 内核 `solve_modal_js` → `SolveResult.modal`；工作台 `modal` 字段 |
| 屈曲 | `factors[], modes[]` | 临界荷载 = 因子 × **参考工况**荷载；多工况未指定参考工况显式失败 | ✅ 内核 `solve_buckling_js` → `SolveResult.buckling`；工作台 `buckling` 字段 |
| 特化指标 | 层位移角、层刚度比、层质量、跨中挠度、塔顶位移 | 由特化插件算 | ❌ |

### ⑦ 验算与配筋

| 数据 | 字段 | 说明 | 现状 |
|---|---|---|---|
| 验算项 | `target, item(抗弯/抗剪/稳定/裂缝/位移角/轴压比/剪重比), provision(条文号), caseOrCombo, utilization` | 结论必须是"通过/不通过/**跳过**"三态，不是布尔 | ❌ |
| 规范归属 | `codeId, codeVersion` | 多规范并存时不能合并成一个"通过"（[ADR-0018](adr/0018-norm-checks-as-plugins.md)） | ❌ |
| 跳过原因 | `skipReason: missing-metric / missing-provision / incomplete-model` | "没算"显示成"通过"是最危险的静默错误 | ❌ |
| 公式输入 | `inputs: Record<string, number>` | 计算书要能复现公式里每个数 | ❌ |
| 依据 | 规范版本、公式、中间量 | 计算书要用 | ❌ |
| 配筋（混凝土） | `longitudinal{count, diameter, area, layout}, stirrup{diameter, spacing, legs, zone}` | | ❌ |
| 连接（钢） | 螺栓/焊缝/节点板/加劲肋 | | ❌ |
| 人工覆盖 | 见 §5 | | ❌ |

### ⑧ 交付

| 数据 | 内容 | 现状 |
|---|---|---|
| 计算书 | 章节 + 公式 + 数值 + 图表 + 结论 + 溯源 | ➖ |
| 图纸 | 平面/剖面/详图/节点图/加工图 | ➖ |
| 工程量 | 按编组的构件内外表面积、体积、重量、质量 | ✅ 默认内置插件 `@building-in-one/bio-plugin-struct-quantity-takeoff`（ADR-0105）：内置材料派生核心（原 ADR-0086 能力已并入）按截面 part 计算体积/质量，再按单个组统计 `frame` / `surface` / `solid` / `cable` 的内外表面积（m²）、体积（m³）、重量（kN）与质量（t）；组合截面的表面积显式不可用（`quantity-surface-unavailable`）。独立 Ribbon「工程量 → 工程量统计…」、`/api/struct/quantity-takeoff`、CSV 与三类 AI 工具共用同一服务；不写回文档 |
| 修改记录 | 谁改了什么、为什么 | ➖ |

**这类数据全部由前几层生成，不单独维护。** 允许手写计算书，它立刻会和模型脱节。

### ⑨ 元数据

| 数据 | 字段 | 现状 |
|---|---|---|
| 约定 | `conventions: 'bio/v1'`（坐标系、局部轴、弯矩与荷载正负号） | ❌ **必须固定，不可配置**（ADR-0017 §八） |
| 假设 | `assumptions: string[]`，每条可勾选 | ❌ |
| 溯源 | `solverId, solverVersion, kernelVersion, inputHash, derivationFingerprint, elementTypes, timestamp, codeHash, residual` | ✅ `Provenance` |
| 审计 | 操作者、时间、命令标签 | 🔶 有 `CommandStack` 的 label |

---

## 3. 三条分界线

```
输入（人定的）        几何、截面、材料、支座、荷载取值、组合系数
派生（算出来的）      内力、位移、应力、配筋、验算结论
```

**判据：能否由其它数据重算出来。** 可重算的都不该让人手改（除 §5 的覆盖规则）。

```
文档（可 diff、可评审、进版本库，生命周期：项目全程）
结果（不可 diff、改模型即失效，生命周期：一次求解）
```

```
通用（任何结构都有）  构件、节点、截面、材料、支座、工况、组合、施工阶段
特化（只有某些有）    楼层、跨、节间、阵列；移动荷载
```

> 施工阶段原来列在「特化」：ADR-0022 修订了这条口径——阶段化是**通用求解能力**
> （与 `nonlinear-static` 同级），桥梁 / 多高层特化只提供"阶段模板 / 生成器"。
> 与 ADR-0018 把 `checks` 从特化拆出去是同一个判断。

---

## 4. 三个容易漏、漏了后患很大的点

### 4.1 符号约定必须固定

SAP2000 / MIDAS / PKPM 的梁端弯矩正负号与局部轴取向各不相同。
若做成配置项，同一模型在不同设置下会给出"看起来都正常、结论相反"的结果。

**固定一套 + 文档存约定版本号**，改就走版本升级 + 数据迁移。

### 4.2 取值依据与施加位置必须分开

基本风压、设防烈度、场地类别决定风与地震的大小，但它们**不是荷载条目**。
混进 `LoadCase.loads` 后，"改基本风压"会变成"改一堆荷载数值"，取值过程不可追溯。

正确做法：`LoadCase` 只存**施加结果**；取值依据归特化/规范插件，
生成时写入 provenance（"风荷载由 W0=0.55, B 类地貌, μs=1.3 生成"）。

### 4.3 离散化设置影响结果，必须进文档与哈希

同一根梁划 1 段和 4 段，跨中弯矩可能差几个百分点；壳网格密度影响应力集中。
若"每构件几段"是隐式默认值，半年后重算得不到同样的结果。

**离散化进文档，且进 `inputHash`。**

---

## 5. 派生值的人工覆盖

配筋、截面选型这类数据工艺上必须允许手改（自动配筋是起点，不是终点）。
统一形状：

```ts
interface DerivedValue<T> {
  readonly auto: T
  readonly manual?: T
  readonly overriddenBy?: string
}
```

| 规则 | 行为 |
|---|---|
| 展示 | 有 `manual` 时展示 manual |
| 保留 | `auto` 永不丢弃 |
| 提示 | 界面显示"已人工修改（原自动值：…）" |
| 重算 | **不清除** manual，只更新 auto，并标记"自动值已变，人工值可能已过期" |
| 出书 | 计算书里两者都出，注明来源 |

价值：一年后有人问"这根梁为什么配 4Φ25"，能回答得出来。

---

## 6. 数据流

```
图纸 / 交互 ──▶ ① 几何  ② 材料截面  ③ 边界  ④ 荷载  ⑤ 设置      ← 文档层（可撤销）
                   │
                   │ 派生（+ 特化：分组解析、导荷）
                   ▼
              分析模型 IR ──▶ 求解器 ──▶ ⑥ 结果（+ 特化：层指标）
                                              │
                                              ▼
                                     ⑦ 验算 / 配筋（含人工覆盖）
                                              │
                                              ▼
                                     ⑧ 计算书 / 图纸 / 工程量
```

**阶段化（ADR-0022）不改变上面这条链**，只在「派生」与「结果」各多一层维度：
同一份文档 → 完整模型（一次性分析用）+ **每阶段一份完整子 IR** → **每阶段一份结果**。
文档层始终只有一个模型 + 一份计划；阶段只引用构件 / 样式，不复制几何、截面、材料、支座。

---

## 7. 与现有代码的映射

| 数据 | 现在在哪里 | 缺什么 |
|---|---|---|
| 构件 | `StructMember`（`bio-struct-model/src/model.ts`）与文档 `DocumentMemberV7`（`bio-struct-analysis/src/document.ts`，v7 joints） | 偏心；端部释放已落（`releases` → IR，见 §2①） |
| 截面特性 | `section.ts`（`rectanglePrincipalMoments`） | 模量、剪切面积、塑性系数、多形状 |
| 材料 | 构件 `props.E` 或 `DerivationRules.materialProps` | 独立 `MaterialDef`（强度、ν、密度、α） |
| 支座 | IR `Restraint` | 工程层实体 + 预设 + 弹簧 + 沉降 + 局部轴（`Support.axes`／ADR-0027） |
| 荷载 | IR `LoadCase`（点荷载 + 自重） | 线荷载、面荷载、取值依据 |
| 组合 | IR `LoadCombination` | 组合类型、包络、按 id 索引 |
| 施工阶段（文档） | `ProjectDocument.documentStages`（`bio-struct-analysis/src/document.ts`，`FORMAT_VERSION` 3） | 阶段编辑器 / 阶段模板生成器（桥梁、多高层特化） |
| 施工阶段（派生） | `DerivationResult.stages` / `DerivedStage` / `deriveStages()`（`bio-struct-model/src/derive.ts`）；`LoadCase.gravityElements`（IR）；`hashStagedAnalysis`（`bio-struct-analysis/src/solver.ts`） | 阶段求解（T2：`gravityElements` 的等价节点力装配、`runStaged()`、阶段结果缓存）；非线性阶段（T3，等内核能力） |
| 分析设置 | 无 | 全部 |
| 结果 | `CaseResult`（位移/反力/质量/springForces/localEndForces/globalEndForces） | 应力（库可用未接工具）、包络（库可用无调用方）、模态/屈曲/时程/非线性（已接）；`struct.run` 的逐工况摘要已接位移/反力/弹簧/六类内力/质量 |
| 验算 | 无 | 全部；由独立的规范验算插件产出（ADR-0018） |
| 配筋 | 无 | 全部；回写构件，属另一类插件 |
| 溯源 | `Provenance` + `hashAnalysisModel` | 约定版本、假设记录 |

---

## 8. 未决

| # | 问题 | 影响 |
|---|---|---|
| Q1 | ~~端力由 femrs 导出，还是 BiO 侧重算？~~ | ✅ 已定：内核导出（`40474fb`），BiO 只做口径标记与后处理 |
| Q2 | 移动荷载 / 影响线是否进 IR，还是留在桥梁特化？ | IR 扩展需 RFC |
| Q3 | ~~施工阶段是"多个模型"还是"一个模型多阶段"？~~ | ✅ 已定（[ADR-0022](adr/0022-construction-stages.md) §二）：**文档层一个模型 + 一份计划；分析层每阶段一份完整 IR；结果层每阶段一份结果**。T1（文档 / 派生 / 哈希）已实现；线性阶段求解（T2）与非线性阶段（T3，等内核）待做 |
| Q4 | 半刚性节点何时引入？ | 与端部释放的关系需先理清 |
| Q5 | 组合按 id 还是 name 索引（IR 层）？ | ADR-0017 已定：暂不改，但存历史结果前必须定 |
| Q6 | 条文文本的许可证：规范插件是用户自带，核心要不要提供"条文元数据"（编号/名称/限值类型的 schema）？ | 提供 schema 不涉著作权，但会把核心拖进规范细节 |
| Q7 | 多规范对同一构件给出相反结论时怎么呈现？ | 必须并列而非取其一，否则对拍失去意义 |

> 板/墙补充：`DocumentMemberV7.joints`（3 / 4 个 joint，米）与 `SurfaceSectionDef.params.thickness`（壳厚，米）。
> 两者都是显式的——派生不按两角点+宽度猜矩形，也不按 b/h 推厚度。
> v6 的 `DocumentMember.corners` 只是迁移输入，产品写路径不再产出。
