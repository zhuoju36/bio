# ADR-0096：桥梁设计套件架构、插件边界与仓库归属

> **术语沿革（ADR-0107）**：本文中的 `bio-suite-*` / Suite / `BIO_SUITES_DIR` / `bio suite` 等名称已统一为 `bio-bundle-*` / Bundle / `BIO_BUNDLES_DIR` / `bio bundle`；历史正文保留原貌，实施与新增文档以 ADR-0107 为准。


- **状态**：已接受（架构与边界决策；实施未排期。用户确认“先写一个 ADR，以后慢慢实施”）
- **日期**：2026-12-30
- **影响**：
  - 新增桥梁特化、预应力、施工与调索、移动荷载特化插件，JTG 规范参数与组合包、PSC/RC 与钢桥验算插件、桥梁材料/截面/支座库插件、桥梁出图插件，以及 `bio-suite-bridge` Suite Bundle 元包与共享库 `bio-design-kit`。
  - 细化并沿用 [ADR-0012](0012-discipline-profiles.md)（Profile 装配）、[ADR-0017](0017-struct-core-and-specializations.md)（特化插件）、[ADR-0018](0018-norm-checks-as-plugins.md)（规范插件正交）、[ADR-0019](0019-material-and-section-libraries.md)（库快照导入）、[ADR-0022](0022-construction-stages.md)（施工阶段）、[ADR-0071](0071-modular-suite-installation-and-dynamic-profiles.md)（Suite Bundle 分发）、[ADR-0095](0095-lazy-load-combinations.md)（组合按需计算）。
  - **本文修订 [ADR-0017](0017-struct-core-and-specializations.md) §二 表中部分荷载的归类**（沿用 ADR-0018 修订 §四 `checks`、ADR-0022 修订 §二 `施工阶段` 的先例，不改写旧 ADR 原文），并明确保持文档 `FORMAT_VERSION = 9` 的兼容扩展方式。
  - **合入本 ADR 只新增文档，不改动任何运行时代码、依赖、schema 或 5199 配置。**

---

## 1. 背景与已核实的代码基线

目标：参照 MIDAS 桥梁产品体系（`Civil NX Analysis` 整体分析、`Civil Designer` 构件验算、`SmartBDS` 构造与钢束出图）建设 BiO 的**桥梁设计套件**。

仓库在 2026-11-27 留有 `docs/profiles/bridge-profile-plan.md`（用户当时确认“先记下来，以后再实施”，状态 parked）。此后一个月间结构侧合入了多项与桥梁直接相关的能力（ADR-0073 悬链线索与索阶段出生、ADR-0022 T1–T3 阶段化、SRC/CFST 多 part 截面、纤维截面 M-φ、Link 与刚性连接、原生 sidecar 协议 v2、ADR-0095 组合按需计算）。2026-12-30 对 `main`（`4b9707462`）与 `fem-rs`（工作区版本 `0.3.9`）源码核查后的**事实基线**如下：

| 能力域 | 当前真实状态（以代码为准） | 对桥梁的意义 |
|---|---|---|
| 文档与事实源 | `FORMAT_VERSION = 9`；持久化接口名仍为 `ProjectDocumentV8`；**无旧版本自动迁移**（非 v9 报 `format-version-unsupported`）；构件 `kind ∈ {frame, surface, solid, link, cable}`；节点为 `joints[]`，支座在 `joints[].support`；无强制楼层字段 | 无楼层结构可直接建模；**新增字段必须向后兼容，不能为桥梁升 v10 强切存量文件** |
| 工作台与编排 | `bio-plugin-struct-workbench` 统一持有 `ctx.structAnalysis`、`structSolvers`、`structChecks`、`structMetrics`、`structSpecializations`、`structLibraries`、`structCombinationGenerators`、`structPlasticHingeCapacities`；撤销/重做、模型锁、`inputHash` 过期、按 `ctx.structSolvers.pick` 选求解器均在通用层 | **直接复用、不 fork**；多高层特化本身也不参与派生与求解 |
| 单元与截面 | `frame` 支持 `taper`（阶梯化常截面细分，≤256 段）；`cable` 为悬链线 `CatenaryCable`（带 `prestrain`，非线性/弧长全程追踪，线性/模态等在索自重/初张平衡参考构形上线性化）；`SectionPart` 12 种形状但**排除 `polygon` 零件**（part 只可 `offset` 平移、不可旋转、不做布尔减）；有 `rebar-layer`（任意 `positions` 点筋）；`section-shapes.ts` 有单外环 `polygon` 公式但未接入 v9 `SectionPart`；`section-props.ts` 忽略 `Ivw` 且无剪心计算 | 普通梁/墩/索构件可用；箱梁截面可先由插件生成**非重叠矩形零件拼装**并精确给特性，多边形带孔 part 作为底座后续扩展 |
| 线弹性与常用分析 | 线性静力、模态（子空间迭代，非 Lanczos；`method:'ritz'` 校验放行但实现未读取）、反应谱（SRSS/CQC/ABS，平台不内置规范谱，由 `responseSpectra` 提供）、线性直接积分时程、P-Δ、屈曲已接通；原生 `--sidecar-v2`（优先 `~/.bio/runtime/femrs/femrs`）与 WASM 经 `FemrsBackend` 路由 | **直接复用**；桥规设计反应谱由规范插件生成写入 `responseSpectra` |
| 移动荷载 / 影响线 | fem-rs 内核有 `influence.rs`（单次分解多次回代 `FactoredSystem`、集中荷载车队 `convoy` 包络）与 WASM `solveInfluenceLines`/`solveMovingEnvelope`；**原生 sidecar v2 未暴露**；BiO 侧 `moving-load` 在 `NOT_IMPLEMENTED_CASE_TYPES`、`moving` 在 `NOT_IMPLEMENTED_PATTERN_KINDS`；内核影响线路径只走节点、响应只给端力/位移/反力，普通组合 `envelope` 只是单支主导值 | **内核接口补齐 + 底座接通 + 特化插件承载车道/车辆/最不利布载**，属“半有基础、未接线” |
| 施工阶段 | `staged-construction` 支持按显式组激活与增量荷载；线性逐阶段重解与非线性 `solve_staged_nonlinear` 可用。**显式拒绝**：构件拆除（`case-stage-deactivation-not-implemented`）、支座/约束随阶段变化、截面/材料阶段切换、一般温度与梁初应变阶段加载（`solver.ts` 阶段门禁）、非线性阶段弹簧/MPC/局部轴、已出生单元后期分布荷载；**多阶段含 `u_act` 单元端力不映射**（`canMapStagedEndForces` 仅单阶段或全索为真）；阶段结果不进普通组合，`runChecks` 对阶段结果一律 `skipped` | 只有无拆除、无支座转换、无张拉初应变的最简阶段模板现在能跑；悬臂浇筑与简支转连续需要**内核级补齐** |
| 预应力 | 仅有线性 `frame3d` 均匀初应变 `StrainLoad` 与索 `prestrain`；无曲线钢束对象、无孔道摩阻（μ/κ）/锚具回缩/松弛/分批张拉弹性压缩损失模型 | 钢束几何与编辑 UI 可做插件，**阶段张拉与压浆共同受力依赖内核补齐** |
| 徐变 / 收缩 / 龄期 / 水化热 | BiO 与 fem-rs 均无（`staged.rs` 明确不做时间积分；ADR-0022 §四明确禁止用 `E/(1+φ)` 冒充多龄期徐变） | **内核新研发项**，规范 φ(t,τ)、ε_sh(t) 参数由规范/库插件提供 |
| 非线性 / 减隔震 / Pushover | 已有共旋杆壳、Crisfield 弧长、小位移 `frame3d-plastic`（4 个独立标量铰，无 P-M/My-Mz 相关、不支持共旋）、`hex8-j2`（仅 hex8）；**缺**成品 Pushover（`displacement-control` 抛错，内核仅有暖启动积木 `solveNonlinearIncremental` 未接）、非线性时程积分（`transient.rs` 为常刚度线性且时程结果无构件内力/反力历程）、滞回减隔震支座、gap/hook、非线性 F-D 曲线、6×6 耦合 Link、纤维梁单元进整体求解（fem-rs `ROADMAP` Non-Goals 列有“接触/摩擦”） | 线性抗震直接复用；非线性抗震与减隔震属**后期内核专项**，不能靠 TS 插件硬凑 |
| 构件验算与规范 | `CheckSpec`/`ctx.structChecks` 样板仅 3 条（ADR-0018 三态契约，非 `CheckSpec` 的四材料设计插件各自 `ctx.provide('xxxDesign')` 独立运行）。混插件仅放行单 `rect` 梁柱（无预应力/箱梁/裂缝宽度/受扭，C20–C60）；钢插件限双轴对称 `h/box/ring` 且拒 `taper`（纯弯 φb 未做，无抗剪/抗扭/疲劳/节点）；铝/木与桥无关；无任何 JTG/TB 组合与条文 | **JTG 构件验算主体新建独立包**；设计插件工程外壳抽共享库复用 |
| 截面 M-φ / P-M | 已有 `fiber-section.ts`（支持多 part + `rebar-layer` 点筋）、`moment-curvature.ts`（`momentCurvature`、`pmInteraction`）及工作台“截面分析…”对话框（UI 写死 `angle=0`、只单向标量力臂扫描、无钢绞线本构） | **增强底座现有模块**，不另造孤立 GSD 插件 |
| 出图与工程量 | `bio-plugin-struct-drawings` 只做显式组轴测构成图与三视图 2×2（只画 `frame`、外接矩形盒棱未消隐、版面只有 line/circle/text、自写 DXF 只含 LINE/CIRCLE/TEXT、导出 SVG/DXF/PNG，无 PDF/DIMENSION）；底层 `draft-rs` 有 DXF 读写、DWG 读（acadrust sidecar）、线性/对齐 DIMENSION 写出。`quantity-takeoff` 按编组汇总体积/重量/质量与内外表面积并导 CSV/JSON | 新建桥梁出图插件，纸张/图框/下载辅助可借，DXF 导出接 `draft-rs`；工程量扩展分跨/节段/钢束统计 |
| 外部接口 | `.s2k` 导入导出硬编码在宿主（非插件扩展点，导出恒 `IsCurved=No` 且丢 `link`/弹簧/温度/初应变）；DXF 线/面导入有 `planDxfImport`；无 `.mct` 导入器；无 Revit/Tekla/YJK/PKPM/STAAD 真实接口 | 自建 MCT 文本导入工具用于商业软件对拍与存量迁移 |

---

## 2. 决策总览（十条）

1. **路线 A：不 fork `StructWorkbench`，不建独立“桥梁后端工作台”。** 桥梁是叠加在通用结构底座上的特化层，与多高层（`multistory`）平级；桥规是独立规范层（ADR-0018）。`bio-plugin-struct-workbench` 仍是文档编辑、撤销、模型锁、派生、求解、结果与组合的唯一编排者。
2. **严格服从 `AGENTS.md` §6：“特化插件不参与派生”。** 派生保持纯函数 `(doc) => IR`；特化插件**只能通过四条既有路径影响分析**：分组 `GroupKindSpec.resolve()`、`loadGenerators` 荷载生成器、`structMetrics` 指标、`analysisConfig` 默认值，外加在**编辑期**把用户向导参数展开成标准/契约文档对象写入 `doc`。通用派生代码**绝不回调特化插件函数**。
3. **桥梁特有的“编辑语义”进特化插件，“力学荷载与材料机制”进通用契约层（修订 ADR-0017 §二 归类）。**
   - 归入**通用契约与求解层**（与 ADR-0022 把施工阶段定为通用能力的理由相同——非桥梁结构也用得上：大跨预应力看台、拉索光伏、高耸塔架索力、桥梁顶推/温度梯度）：移动荷载/影响线工况与结果契约、预应力等效荷载/初应变机制、时间依存材料（徐变/收缩）与阶段时间轴参数、双支 `min/max` 包络语义、非线性弹簧/支座本构（远期）。这些对象的文档字段与纯函数展开规则写在 `bio-struct-analysis` / `bio-struct-model` / fem-rs，**不依赖桥梁插件是否安装**。
   - 归入**特化插件层**：桥轴线与平竖曲线几何生成、跨/节段/桥墩/桥塔的 `GroupKindSpec`、桥型与梁格建模向导、PSC 参数化截面生成模板、钢束线形编辑与损失参数计算、施工方法阶段模板（挂篮/支架/移动模架/顶推/合龙）、预拱度与调索优化算法、横向分布系数计算、车道与车辆编辑界面及影响线查看器。插件把用户意图**展开成通用文档对象**写进 `doc`。
   - 归入**规范插件层**（ADR-0018）：JTG/TB 荷载组合规则与分项/组合值系数、公路/城市抗震设计反应谱数据、冲击系数与标准温度梯度参数、材料强度设计值与龄期系数、JTG 3362 / JTG D64 等构件验算公式与限值。
   - 归入**库插件层**（ADR-0019）：材料牌号、钢绞线与松弛等级、箱梁/T 梁/墩截面模板、支座与锚具目录，**导入即快照**，库未安装不影响既有文档打开与求解。
4. **参数自包含进文档与 IR，不用 sidecar 藏受力参数。** 凡是影响求解结果的桥梁参数（钢束线形与张力、车道宽度与冲击系数、张拉批次、徐变收缩参数），要么直接写入 `doc` 的通用契约字段/可选顶层字段，要么在编辑事务中展开为标准 `loads`/`patterns`/`loadCases` 落盘——确保纯函数派生能读、`inputHash` 能区分、CLI/无头/他人未装特化插件时结果口径一致。插件 sidecar JSON **只允许存非力学参数**（如 UI 首选项、设计分组习惯、默认出图设置；构件验算的配筋/规范覆盖参数若影响验算结果，由验算插件自己按其 `service` 缓存键与文档 `guid`/`inputHash` 双重绑定并显式标 stale）。
5. **文档保持 `FORMAT_VERSION = 9`，只加向后兼容可选字段。** 采用 `axes`/`rigidLinks` 式的可选顶层字段或既有对象的可选子字段（例如 `tendons?`、`moving-load` 工况 `spec` 内的车道/车辆自包含数据、`StagedConstructionStage.durationDays?`、材料可选 `creepShrinkage?` 参数）。不加自由 `metadata` 袋存放受力参数（防止哈希漏覆盖）。依 `rfcs/README.md` §1 判据（向后兼容的新增可选字段不走 RFC），由本 ADR 直接承载契约决策；若扩展公开 TypeScript 接口（如 `CombinationGeneratorSpec.generate(doc, options?)`），**只允许新增可选参数或返回可选字段**，不得让现有实现方编译失败或行为改变，否则另行走 RFC。
6. **契约纪律与单位口径。** `validate*` 对畸形输入（`null`/缺字段/`NaN`/未知枚举）必须**报问题清单并继续、绝不抛 TypeError**（`AGENTS.md` §3.3）；遵守 `strict`、`exactOptionalPropertyTypes` 等编译开关，禁止 `as any` 兜底。单位遵循 **ADR-0059**：文档材料 `elastic.E` 为 **kPa**、`density` 为 **kN/m³**、强度字段为 **kPa**（派生转 IR 时乘 1000 换 Pa），几何长度 m，其它荷载按各字段契约；实施时在桥规/预应力代码评审中把“直接读 `doc.materials[].elastic.E` 当 Pa 用”列为必查项，并同步修正 `AGENTS.md` §6 仍写“一律 Pa”的滞后表述。文档 `node` 仅指 IR 节点，文档实体称 `joint`（`joints[]`）。
7. **特化与规范正交，PSC 与钢桥各建独立验算包。** 不在 `bio-plugin-concrete-design` 里加 JTG 分支，也不直接复用 `bio-plugin-steel-design` 验算桥钢。桥梁验算采用四个设计插件已验证的形态（`ctx.provide('<name>Design')` + `bio.http` 前缀路由 + `bio.tools` 工具集 + `member-design` 共享页签 + `resultColorProvider` D/C 云图），同时把通用指标判据按需注册 `CheckSpec` 供 `struct.check` 调用。
8. **先抽共享设计脚手架 `bio-design-kit`（纯库），新桥先用。** 从现有四插件抽取重复的前后端骨架（`stations.ts` 内力采样并扩展双支包络、`preferences.ts`、`service.ts`、`query.ts`、`http.ts`、`sidecar.ts` 与前端 `form-kit`/`data-table`/`dialogs`/`panel` 骨架）。**首版只供新桥插件使用，不回头迁移旧四插件**，保护存量测试与行为；底座现有“截面分析”模块直接增强（多边形/孔洞、钢绞线本构、`directionAngle`/`angles` 开放），不新建重复的 GSD 插件。
9. **`bio-suite-bridge` 采用外部可安装 `kind:'base'` Suite Bundle 分发，不进入宿主静态 `PROFILES` 强耦合。** 清单与 `createBridgeSuiteProfile()` 的唯一事实源放在 `bio-suite-bridge` 包内；安装/联调走 `BIO_SUITES_DIR`（`~/.bio/suites`）动态发现与 `composeInstalledSuiteProfiles`（ADR-0071）。**禁止在 `examples/bio-demo-web`（即 `@building-in-one/bio-server`）顶层静态 `import` 桥梁插件或把桥梁依赖加进它的强制 `dependencies`**，避免任何专业（哪怕只用 2D CAD）都被迫安装桥梁求解与设计栈。默认清单**不装** `bio-plugin-struct-multistory`、`bio-plugin-norm-cn`、房建钢/混/铝/木设计插件（附属建筑需求走可选 `kind:'addon'` 叠加包）。
10. **代码与拆仓：桥梁包先留在本 monorepo（`packages/*` 平铺），按“可独立成仓”标准守边界，拆仓只认触发器。** 代码位置与 git 分发、运行时装载是两回事：代码同仓保跨包原子改动，分发用外部 Suite Bundle 隔离。详细拆仓边界与触发条件见 §6。

---

## 3. 插件与包清单（命名与职责边界）

包命名沿用当前仓库现行约定（插件 `bio-plugin-*`、库 `bio-plugin-library-*`、套件 `bio-suite-*`、叠加包 `bio-bundle-addon-*`、纯库 `bio-*`），不沿用旧 parked 文档中的 `bio-bridge-workbench`（其 UI 职责拆回各特化插件的 `client/` 目录，避免长成第二个工作台）。

### 3.1 套件元包与特化插件（结构类型层，不含规范系数表与条文）

| 包名 | 类型 | 职责与允许使用的扩展点 | 里程碑 |
|---|---|---|---|
| **`bio-suite-bridge`** | `kind:'base'` Suite Bundle（npm 元包，`bundle.json` + `src/manifest.ts`） | 声明 `id:'bridge'` Profile 的有序 `layers` 与全部 `dependencies`；导出 `createBridgeSuiteProfile()`。层：AI、command、viewport3d、`bio-plugin-struct`（三维视口与客户端交互）+ `bio-plugin-struct-workbench`、femrs 适配、通用结构工具、`files`、下列桥梁插件与桥梁库、默认桥规包；`bio-plugin-norm-cn`/multistory 不入层。自带 e2e 装配测试（用 drop-in 临时目录装进 `BIO_SUITES_DIR` 验证可启动、可打开/新建、可求解） | M0 |
| **`bio-plugin-bridge-model`** | 特化插件（服务 + AI 工具 + `client/` UI + `bio.http`） | `ctx.structSpecializations.register({id:'bridge', groupKinds:[span, segment, pier, tower ...]})`；`ctx.structMetrics` 注册桥梁体系指标（跨中挠度、支座位移、墩顶/塔顶偏位、索张力等，供规范 `requiresMetrics` 消费）。<br>编辑功能（全部走 `ctx.structAnalysis.edit()` 一次事务一步撤销，或经 `/api/tools/call`）：平/竖曲线与超高中心线生成；连续梁/连续刚构/简支梁/拱/缆索桥骨架建模向导；悬臂节段切分为构件与 `explicit` 编组；Hambly/折面梁格/空间网格生成；PSC/墩参数化截面 → 生成**非重叠标准零件**拼装 `FrameSection`（或底座就绪后的多边形截面）。<br>复用 `bio-plugin-struct` 的三维视口与捕捉；桥梁专有图形（轴线里程刻度、车道示意）用 `api.viewport` `SceneProvider`/`OverlayProvider` 画 | M1 |
| **`bio-plugin-bridge-moving-load`** | 特化插件 | 车道（路径/横向偏距/宽度/多车道折减/冲击系数引用）、车辆与车队（轴距轴重、规范车辆编号引用规范包数据）的编辑对话框与校验；把车道与车辆参数写入 `moving-load` 工况的自包含 `spec`（或通用荷载生成器 `loadGenerators` 展开）；横向分布系数纯函数工具（杠杆法、刚性横梁法、修正偏心受压法、铰接板法）；影响线查看器、最不利布载位置反查与双支 `min/max` 包络结果面板。<br>**不在插件内做单元刚度/回代计算**——求解与影响线力学调用通用 `structSolvers` | M1 |
| **`bio-plugin-bridge-prestress`** | 特化插件 | 钢束三维线形编辑（控制点/抛物线/样条段、相对截面定位）、张拉参数（σcon、一端/两端、锚具回缩、μ/κ、张拉批次与压浆标记）录入与 3D 钢束管线显示（含按钢束应力着色）；预应力损失纯函数计算（摩阻、回缩、弹性压缩迭代、松弛，以及读通用徐变收缩结果后的长期损失）；把钢束参数写入文档 `tendons?` 契约字段（由通用派生展开）或调用通用预应力展开纯函数生成等效荷载并写进对应阶段的荷载引用；钢束坐标表/张拉伸长量表与“调束”交互。<br>通用派生层不认识本插件，只认 `tendons` 数据契约 | M2 |
| **`bio-plugin-bridge-stages`** | 特化插件 | 施工方法阶段模板（悬臂浇筑挂篮前移/湿重/张拉、支架现浇与落架、移动模架、顶推、简支转连续/双杆叠合模型生成、转体）；阶段时间轴编辑（每阶段持续天数、节段龄期）与 `durationDays` 写入；预拱度与立模标高反算（读施工阶段累计位移结果计算并写回目标/几何参数）；调索与未知荷载系数优化（在 TS 侧构造影响矩阵、最小二乘/约束求解，循环调用 `ctx.structSolvers`）；施工时间线与阶段动画播放 | M2 |

> **分期合并弹性**：若实施人力紧张，`bio-plugin-bridge-stages` 可在 M2 初期作为 `bio-plugin-bridge-model` 的子模块开发，待接口稳定再按包拆出；但 `bio-plugin-bridge-model` 与 `bio-plugin-bridge-prestress`/`moving-load` 的依赖方向必须单向（预应力/移动荷载可依赖桥轴几何查询纯函数或文档字段，模型插件不得反向 import 它们内部实现）。

### 3.2 规范参数与构件验算层（规范层，与特化正交）

| 包名 | 类型 | 职责 | 里程碑 |
|---|---|---|---|
| **`bio-plugin-bridge-code-cn`** | 规范参数与组合插件（ADR-0018 `NormPlugin` 思路） | ① 实现 `CombinationGeneratorSpec` 注册进 `ctx.structCombinationGenerators`：JTG D60-2015 / JTG 3362-2018、CJJ 11-2011（2019 版）的基本/偶然/频遇/准永久组合及**施工阶段组合（CS）**；通过 `generate(doc, options?)` 的可选 `options` 接收安全等级、公路等级、环境类别等（同时允许从文档 `codes`/规范设置对象读取，保证缺 options 时行为确定）。<br>② 生成公路/城市桥梁抗震设计反应谱写入 `responseSpectra`（填平台既有谱库槽位）。<br>③ 提供桥规材料强度设计值表（C40–C80 含龄期发展、钢绞线 `fpk/fpd`、桥梁钢）、冲击系数公式参数、标准温度梯度曲线参数与规范效应分类映射的只读数据接口（纯数据导出 + 文档标签约定，不靠中文样式名猜测——在样式/工况上写显式 `actionCategory` 或规范映射字段） | M1（组合与谱）→ M3（验算参数表） |
| **`bio-plugin-bridge-pc-design`** | PSC / RC 桥涵验算插件 | 基于 `bio-design-kit`，`ctx.provide('bridgePcDesign')` + `/api/bridge-pc` 路由 + 11 个同构 AI 工具（查询/首选项/设计组/构件覆盖/支持清单；是否给 AI 开 `run` 按 ADR-0016 安全裁决，默认沿用 `runIsUserOnly` 由用户触发）+ `member-design` 页签 + D/C 云图 + `result-color`。<br>验算项（JTG 3362-2018 主版，参数接口预留 D62-2004 / AASHTO 切换）：<br>- **双套截面特性**：净截面（扣孔道 `An/In`）与换算截面（钢束按 `Ep/Ec` 换算、按压浆进度计入的 `A0/I0`），含钢束重心偏心 `ep` 与每截面**有效预加力 `Np` 和有效预应力 `σpe`**（由通用预应力结果或 `bridge-prestress` 计算提供，接口显式声明单位 kN/kPa）；<br>- **承载能力极限状态**：预应力受弯、斜截面受剪（含预应力弯起分量）、偏压/偏拉（矩形墩可复用抽出的混规纯函数但用 JTG 系数与参数）、受扭（按箱梁薄壁/矩形规则）；<br>- **正常使用与应力**：抗裂（全预应力/A 类/B 类，`σst−σpc` 限值）、混凝土压应力限值、钢束拉应力限值、腹板主拉应力、普通 RC 裂缝宽度、长期挠度与预拱度限值、箱梁桥整体抗倾覆稳定；<br>- **短暂状况（施工阶段）**：按龄期强度验算施工阶段混凝土压/拉应力与钢束应力——走**新增显式施工阶段验算入口**（读阶段分项内力与龄期），不修改 ADR-0022 使用阶段 `runChecks` 跳过阶段结果的安全约束 | M3 |
| **`bio-plugin-bridge-steel-design`** | 钢桥与组合梁验算插件 | JTG D64-2015（钢主梁强度/净截面、整体稳定、腹板与翼缘局部稳定与加劲肋、有效板宽与剪力滞、抗剪与抗扭、疲劳细节 S-N 与等效疲劳荷载模型）与 JTG/T D64-01-2015（钢混组合梁有效板宽、施工/成桥阶段应力叠加、抗剪连接件）。仅当首发含钢主梁/组合梁桥时提前至 M3，否则排 M4 | M4（可选提前） |

### 3.3 库、出图、共享库与可选对拍工具

| 包名 | 类型 | 职责 | 里程碑 |
|---|---|---|---|
| **`bio-plugin-library-bridge-cn`** | 库插件（`ctx.structLibraries`） | 按 ADR-0019 注册 `LibrarySpec`（导入即快照写 `origin`）：钢绞线（`fpk` 1860/1960、Ep、松弛级别，材料 `kind` 与结构材料类型映射需底座确认支持新 `kind` 或用弹性材料携带预应力设计参数）、C40–C80 混凝土（含 `fck/ftk` 与设计参数快照、徐变收缩基准参数）、桥梁钢 Q345qD/E–Q420qD/E（按板厚分组强度标注）、精轧螺纹钢（竖向预应力）、PSC 截面参数模板、盆式/球型/摩擦摆/板式橡胶支座目录与锚具目录 | M1（基础材料截面）→ M2/M3（预应力与支座参数补全） |
| **`bio-plugin-bridge-drawings`** | 出图与计算书插件（客户端为主 + 必要纯函数） | **一期**：桥梁总体布置图（纵剖面/立面、平面、标准横断面图，带桩号、墩台号、标高与尺寸标注，A4–A0 横竖版与比例尺——借 `struct-drawings` 纸张参数与 SVG→PNG 管线，DXF 走 `draft-rs` `write_dxf`）；**钢束布置图**（立面展开、平面投影、逐束坐标/倾角/束长/锚具表）；施工阶段与双支包络内力图；逐步代入数值的计算书（HTML 打印 PDF + `.docx`）。<br>**二期**：普通钢筋构造图与弯折下料表——前置条件是底座新增三维钢筋弯折段几何模型（当前 `rebar-layer` 只有截面点坐标，不够） | 一期 M3；二期远期 |
| **`bio-design-kit`** | **纯共享库（非插件）** | 从四材料设计插件抽取通用骨架（内力沿杆采样 `stations` 并补 min/max 双支与非 `linear-add` 处理、`preferences`、`service`、`query`、`http`、`sidecar`、前端表单/表格/面板骨架）。只依赖 `bio-struct-analysis` 契约与 `bio-sdk` 类型，不依赖 workbench 私有实现 | M0 |
| **`bio-plugin-bridge-mct-io`**（可选但推荐早做） | 导入/导出工具插件 | 解析 MIDAS `.mct` 文本命令生成 BiO 标准构件/变截面/荷载/施工阶段（导入），以及反向导出；用于**同模型与 MIDAS Civil 自动双软件对拍**和存量迁移。若需挂到宿主文件页导入按钮，先把宿主 S2K 专用入口泛化为通用 `fileImporters` 注册槽（纯增量、不改 S2K 行为） | M1 最小对拍版 → 按需完善 |

### 3.4 底座直接增强（不新建插件）

1. **截面分析与任意截面编辑器**：扩展 `fiber-section.ts` 支持多边形外轮廓与孔洞（含 `general` 明确排除的语义保持），`constitutive.ts` 增加预应力钢绞线本构（含张拉初应变与松弛/有效应力水平），`moment-curvature.ts` 提供真正耦合 `My–Mz` 的 PMM 包络面，工作台 `section-analysis-dialog.js` 暴露 `directionAngle`/`angles` 与多边形绘制、任意 `rebar-layer.positions` 布点（底层 `positions` 已支持任意坐标，只缺交互画布）。
2. **文档材料库与钢绞线 `kind`**：若 `StructMaterialKind` 需要新增 `'strand'`/`'tendon'` 枚举或复用 `'rebar'`/`'steel'` 加子类型，按 v9 向后兼容规则评审并同步文档校验、显示映射与工程量统计归类。
3. **通用 `fileImporters` 注册槽与插件写路由锁包装**：把宿主现在硬编码的 `/api/struct/multistory` 锁包装、S2K 专用端点泛化为按前缀声明 `requiresModelLock` / `recordsHistory` 的机制，消除“加一个专业就往 `server.ts` 写硬编码特判”的坏味道。

---

## 4. 非插件前置依赖（fem-rs 内核与通用底座契约）

以下事项不解决，对应里程碑的插件功能不得宣称完成（fail-closed，禁止静默近似冒充精确解）：

| 编号 | 前置项 | 涉及层 | 阻塞的里程碑 |
|---|---|---|---|
| K1 | **影响线与移动包络接通**：sidecar v2 暴露影响线/移动包络（或经明确 capability 路由至 WASM）；支持沿单元任意位置集中荷载插值与车道均布荷载 q 积分；跨内指定截面响应恢复（加密控制截面细分或解析跨内荷载叠加）；非线性索/支座的线性影响线限制显式报告 | fem-rs + `bio-struct-solver-femrs` + 契约解禁 `moving-load` | M1 移动荷载 |
| K2 | **线性求解分解复用与求解器选择**：BiO 接入内核 `Ldlt`（比当前默认 `SparseLu` 快 2.5–3.6×）、`FactoredSystem` / sidecar v2 `linear.reuse-factor` 与 `model.load-update`，避免每个加载位置/工况重建并重分解 K；大模型必要时暴露 AMG 迭代求解选项 | `bio-struct-solver-femrs` + sidecar v2 | M1 性能门槛 |
| K3 | **双支 min/max 包络与阶段组合**：通用组合层支持真双支极值（记录控制来源位置）与“施工阶段末累计 + 使用阶段工况”的显式组合语义；扩展 ADR-0095 按需合成，支持移动包络流式归约，避免把上万位置包络全量物化进快照/网络 | `bio-struct-analysis` 结果组合 + workbench | M1 包络 / M2 阶段组合 |
| K4 | **多阶段单元内力恢复**：内核以安装构形为参考计算 `u_act` 与共旋/桁架单元的阶段真实内力，消除 BiO `canMapStagedEndForces=false` 的根因 | fem-rs `staged.rs` + 适配层 | M2 所有施工阶段内力/应力 |
| K5 | **阶段拆除、支座/约束阶段变化与温度荷载**：内核阶段活动集支持移除（拆除无应力回弹与荷载重分配）、支座/弹簧/约束集按阶段激活变化与非零支座移动；放开阶段温度荷载；非线性阶段对已出生单元后期分布荷载按一致/等效荷载路径支持 | fem-rs `staged.rs` + `validate` / 适配层 | M2 支架拆除、落架、简支转连续、顶推 |
| K6 | **阶段预应力与压浆共同工作**：`StagedFemModel` 支持阶段初应变/预应力增量入口；压浆后截面刚度与换算特性随阶段切换（或内核对双杆叠合模型与阶段连接释放提供完整支持） | fem-rs + `bio-struct-solver-femrs` + `derive.ts` | M2 精确分批张拉与压浆受力 |
| K7 | **时间轴与徐变收缩积分**：按 ADR-0022 §四 的诚实口径实现应力历史 Boltzmann 叠加（增量递推模型）、φ(t,τ) 与 ε_sh(t)（JTG 3362 / CEB-FIP 参数由规范插件给）、龄期 E(τ) 与强度 fck(τ)/ftk(τ) 发展；结果区分弹性项与徐变/收缩项以便规范组合取用 | fem-rs `material`/`staged` + IR 结果契约 | M2 长期预应力损失与次内力 |
| K8 | **多边形带孔截面与净/换算截面特性**：v9 可选 `polygon` 零件（外环 `outline` + 可选 `holes`）或桥插件非重叠零件拼装 + 插件层精确 `J`；`section-props.ts` 正确计入 `Ivw`/`principalAngle`；PSC 净截面与按压浆进度换算截面专用纯函数 | `bio-struct-analysis` + `bio-struct-model` | M3 PSC 验算精度（一期可先用插件生成非重叠零件） |
| K9 | **非线性动力与减隔震（远期）**：修订 fem-rs `ROADMAP` 接触/摩擦 Non-Goals 决策后，新增滞回支座（橡胶/铅芯/摩擦摆）、间隙/摩擦、黏滞阻尼；非线性 Newmark/HHT 时程与构件内力/反力历程恢复；P-M/My-Mz 相关塑性铰或纤维梁单元；Pushover 驱动（侧向力模式 + 位移控制）接入 WASM 与 sidecar v2；MPC 在非线性/动力路径支持；`modal` 的 `'ritz'` 要么实现要么显式拒绝 | fem-rs 内核专项 + 底座 IR | M4+ 大跨减隔震与性能化抗震 |

**M2 中 K6 的过渡口径**：在 K6 内核入口完成前，`bio-plugin-bridge-prestress` 可发布**显式标注“等效外荷载近似”**的模式——用曲线钢束的锚固端集中力 + 径向分布力/节点等效力（普通荷载，可进 `stages[].loads`）模拟压浆前张拉次内力。它**不得**声称已精确计入梁压缩弹性压缩损失与压浆后钢束共同受力；界面与结果溯源 `provenance` 必须带该近似标记，正式 PSC 出图验算需 K6 落地后解锁。

---

## 5. 仓库归属与拆仓策略（回应“再加一个套件仓库会不会太大”）

### 5.1 2026-12-30 实测仓库体量

- **包与代码**：`packages/` 下 70 个包，`pnpm-workspace.yaml` 仅含 `packages/*` 与 `examples/*`；非测试 TS/JS 源码约 **83.2 万行**、测试代码约 **48.0 万行**，Git 跟踪文件 4,042 个；最大单个跟踪文件 < 1 MB。
- **巨型文件集中度高**：`derive.ts`（14,752 行）、`cad3d/client/index.js`（14,485 行）、`struct/client/viewport.js`（13,232 行）、`server.ts`（12,941 行）、`validate-document.ts`（12,757 行）、`store.ts`（11,019 行）、`solver-femrs/solver.ts`（10,794 行）都在一个文件里承载多方需求。桥梁若直接把钢束/车道/阶段逻辑内联进 `derive.ts` / `validate-document.ts` / `store.ts`，会迅速加剧合并冲突与代理上下文负担。
- **构建与类型检查拓扑**：根 `tsconfig.json` 有 **71 个项目引用**（`tsc -b` 支持增量），但 `pnpm run typecheck` 里串行执行了 **71 次 `tsc --noEmit -p .../tsconfig.test.json`**，每个包测试类型检查都重起一次编译器且互不共享增量缓存。根 `test`、`clean` 脚本也写死了 `packages/*/...` glob。
- **宿主包耦合**：`@building-in-one/bio-server` 就是 `examples/bio-demo-web`（`package.json` `name` 字段），仍有 **39 个 `dependencies`**（含 `opencascade.js`、`bio-3dm`、`bio-3dm-native`、`bio-occt-native`、`bio-plugin-cad`、`bio-plugin-python-sandbox`、`bio-plugin-struct-workbench` 等）和静态插件导入；ADR-0071 的 M2/M3 虽标记已落地，**源码层重依赖仍未从 `bio-server` 移干净**。
- **`.git` 体积（848 MB）的真实来源**：历史 blob 中没有任何单文件 > 5 MB；`docs/ui-mockups` 累积了 **3,308 个历史 blob、未压缩约 439 MB**（验收 PNG 截图不可增量压缩），`packages` 历史 blob 累计未压缩约 734 MB（源于上述万行级大文件高频修改产生的版本历史）。

### 5.2 本 ADR 的归属决策

**桥梁套件的 TypeScript 代码现阶段留在本 monorepo（`packages/bio-plugin-bridge-*` 平铺目录），不拆独立 git 仓；运行与分发通过 `bio-suite-bridge` 外部 Suite Bundle 实现物理与依赖隔离。** 理由：

1. **M1–M3 有大量跨包原子改动**：新增可选文档字段、阶段时间轴、移动荷载 IR 与包络结果，需要同时修改 `bio-struct-analysis`（契约/校验/IR）、`bio-struct-model`（`store`/`derive`）、`bio-struct-solver-femrs`（适配与门禁）、workbench（结果与编排）和桥梁插件。同仓一次提交即可原子完成并跑通集成测试；若此时拆成依赖 npm semver 的独立仓，每次改契约都要跨仓发版或 `link`，对“单 CTO + 代理团队、pre-1.0 快速迭代”是主要生产力损耗（与 `repo-split-strategy.md` 2026-11-27 结论一致）。
2. **独立仓的合理先例已经在用**：`fem-rs`、`draft-rs`、`geom-rs` 独立成仓，是因为它们是 **Rust 内核、通过 WASM 产物或明确的 NDJSON sidecar 协议边界连接**，语言栈、编译链与发布版本天然独立。而 TS 桥梁插件与 TS 文档契约共享大量结构化类型，跨仓维护类型一致性成本高得多。
3. **拆 git 仓不解决真正的体量痛点**：拆成两个 git 仓并不会减少 `typecheck` 里串行 `tsc` 的总次数（反而多一套跨仓流水线）、不会让 `derive.ts`/`server.ts` 变小、也不会消除历史 PNG 截图。先治理结构与流程，收益远大于拆仓本身。
4. **反对现在做 `packages/{base,struct,bridge}/...` 目录分组重排**：当前根 `typecheck` 71 条 `-p packages/<name>/...` 硬编码路径、`tsconfig.json` 71 条 `./packages/<name>` 引用、`test`/`clean` 的 `packages/*` glob 以及多个 `scripts/check-*.mjs` 均绑定平铺目录。目录重排是大规模机械变更，收益仅是目录看起来分组，首期不做。

### 5.3 同仓期间必须执行的“准跨仓”纪律与体量治理（M0 落地）

1. **显式依赖方向与边界检查脚本**：新增 `scripts/check-boundaries.mjs`（纳入 `typecheck` 前置轻量脚本，读 `package.json` 依赖 + 扫描相对路径深链 import）：
   - 平台底座（`bio-core`、`bio-host`、`bio-sdk`、`bio-ui`、`bio-i18n`、`bio-settings`、`bio-draft`）禁止 import 任何专业包；
   - `bio-struct-analysis` 契约层禁止 import 任何插件包（含桥梁插件），桥梁参数展开纯函数放在契约层或纯库包中；
   - 桥梁插件之间**只允许通过 `package.json` 声明的公开包名 import**（经 `exports` 字段暴露的类型与纯函数），禁止 `../bio-plugin-bridge-*/src/...` 深链；跨插件运行时协作优先走注册表（`ctx.*`）或文档数据；
   - 特化插件（`bridge-model`/`prestress`/`stages`/`moving-load`）**禁止 import 规范验算插件的实现**；规范插件可依赖桥梁指标的 id 数据与公开类型（优先 ADR-0018 的 `requiresMetrics` 数据声明而非代码耦合）；
   - 新增桥规参数/系数表只放在 `bio-plugin-bridge-code-*` 与对应规范验算包，且新增 npm 包同步登记 `docs/legal/publish-intent.json` 并通过 `check:legal`。
2. **不往万行通用文件里内联桥梁大段逻辑**：通用派生/校验对桥梁可选字段的处理写成独立小模块（如 `bio-struct-analysis/src/tendon-loads.ts`、`moving-load-case.ts`），由 `document.ts`/`validate-document.ts`/`derive.ts` 各用少量行挂载调用；桥梁 UI 对话框、向导生成器、梁格切分、预应力损失、调索矩阵全部放在各自插件包的新文件里，**单个新文件控制在 800 行以内、按职责再拆**，从源头控制大文件 churn。
3. **测试与类型检查提速（先于拆仓做）**：`typecheck` 的 71 个测试 tsconfig 检查改为支持并发池执行的脚本（如 `node scripts/typecheck-tests.mjs --jobs 4`）或给 `tsconfig.test.json` 配 `tsBuildInfoFile` + `--incremental` 复用缓存；日常包测试支持 `pnpm --filter "...[<changed-pkg>]" test` 受影响集筛选，全量 `pnpm test` 保留给合并前门禁。新增桥梁包加入 `tsconfig.json` references 后，`tsc -b` 自动增量只编译受影响子图。
4. **git 历史与截图减重**：后续 UI 验收截图（PNG）改为 CI 产物/外部附件或 Git LFS 管理，不再把全量高清截图直接提交进 `docs/ui-mockups/real/`；存量 `.git` 不必为拆仓重写历史（影响协作者成本高），先止血增量。
5. **宿主依赖隔离落实**：`bio-suite-bridge` 的依赖只挂在自己的 `package.json` 与 `layers` 上，宿主 `@building-in-one/bio-server` 通过既有 `~/.bio/suites` 扫描机制动态装载；后续再按 ADR-0071 原始 M2/M3 目标继续清理 `server.ts` 对 `opencascade.js` 等重依赖的静态耦合（属于全平台受益的独立底座任务，不阻塞桥梁 M1）。

### 5.4 未来物理拆独立仓的触发条件（同时满足或明确命中其一以上）

不在“套件数量”或“感觉仓库大”时拆仓，只在以下条件**客观命中**时启动：

- **团队与发布**：出现独立的桥梁研发团队（与平台核心团队分开排期、分开 Code Owner）或桥梁套件要求**独立于平台的商业授权/发版节奏**；
- **外部生态**：出现第三方插件作者需要只依赖已发布的 `@building-in-one/bio-*` 契约包开发桥梁插件，`bio` 核心契约需要承诺 semver 稳定窗口（例如连续 2 个次版本不做破坏性字段/接口变更）；
- **CI/构建瓶颈实测超标**：已完成 §5.3 第 3 条的并发/增量/受影响分片优化后，全量 CI 仍常态化 **> 15–20 分钟**且瓶颈明确落在非桥梁包；
- **许可证或闭源边界**：某桥梁规范库/商业组件因许可不能进入主仓开源工作区。

届时拆分方式（保证低成本迁移）：

1. 整组把 `packages/bio-plugin-bridge-*`、`bio-plugin-library-bridge-cn`、`bio-suite-bridge`（及共享的 `bio-design-kit` 若仅桥梁用）剪切到独立仓 `bio-bridge`，**包名不变**（业务源码 import 路径零改动）；
2. 平台仓只发布稳定契约包（`bio-core`、`bio-sdk`、`bio-ui`、`bio-struct-analysis`、`bio-struct-model`、workbench 接口类型等）的 semver 版本；桥梁仓以 `peerDependencies` 声明兼容区间开发，通过 `pnpm overrides` 在联调期链接平台仓构建产物；
3. 平台仓 CI 增加“主契约包 PR 触发桥梁仓 contract tests”的矩阵门禁，防止契约暗改打破外部套件；
4. 内核适配若需桥梁专用求解器后端，实现 `StructSolverService` 并向 `ctx.structSolvers` 注册独立 `solverId`（不要往 fem-rs 单适配器里无限堆私有分支），仍保持 `structSolvers.pick` 统一调度。

---

## 6. 实施分期与验收门槛

每一阶段完成判定遵循仓库铁律（`docs/sap2000-parity.md`）：**有可复现的数值对拍（解析解 / 标准算例 / MIDAS Civil 同模型结果），且核对测试全过、`typecheck` 全过、无 `as any`、校验器畸形输入不抛异常、AI 工具手册 `check:ai-tools` 同步**。未经用户明确要求不 push。

- **M0（骨架与脚手架，未排期）**
  - `bio-suite-bridge`（外部 Suite Bundle 装进临时 `BIO_SUITES_DIR` 可启动、可见桥梁 Ribbon、复用 workbench 与 femrs 跑通简支梁）；
  - `bio-plugin-bridge-model` 空骨架注册 `span`/`segment` `GroupKindSpec` 与桥梁指标占位（指标未实现前返回 `MetricSkip`，不造假值）；
  - 抽 `bio-design-kit`（只给新桥用）；新增 `scripts/check-boundaries.mjs`；改进测试类型检查并发/增量脚本。
- **M1（梁桥整体分析 + 移动荷载闭环）**
  - K1、K2、K3（移动包络部分）；`bio-plugin-bridge-model`（平竖曲线、连续梁/刚构向导、非重叠零件拼装箱梁截面、Hambly 梁格助手）；`bio-plugin-bridge-moving-load`（车道/车辆/冲击/折减、横向分布工具、影响线查看器与双支包络）；`bio-plugin-bridge-code-cn`（JTG D60/CJJ 11 组合 + 冲击 + 规范反应谱）；`bio-plugin-library-bridge-cn` 基础批；`bio-plugin-bridge-mct-io` 最小对拍版。
  - **数值门槛**：简支/三跨连续梁在公路-I 级车道荷载下的跨中弯矩、支点反力包络与 MIDAS Civil 对拍（误差 ≤ 2%，离散差异须在报告写明）；JTG 温度梯度简支梁自平衡与连续梁温度次内力对拍解析解；Hambly 梁格与板壳参考模型对拍。
- **M2（预应力、施工全过程与徐变收缩）**
  - K4、K5、K6、K7；`bio-plugin-bridge-prestress`（曲线束、μ/κ/回缩/弹性压缩/松弛损失、三维显示与调束）与 `bio-plugin-bridge-stages`（悬臂浇筑/支架落架/简支转连续模板、时间轴、预拱度立模标高、调索未知荷载系数优化、CS 组合）；阶段时间轴与材料徐变参数进 v9 可选字段并通过 `inputHash` 覆盖测试。
  - **数值门槛**：两跨连续梁分批张拉次弯矩与 Civil 对拍；简支转连续徐变收缩二次内力与经典理论/ Civil 对拍；悬臂浇筑全阶段合龙线形与阶段应力（阶段累计、非临时一次性值）与 Civil 对拍；改钢束张力/张拉阶段后旧结果 `inputHash` 必然过期。
- **M3（JTG PSC/RC 验算 + 出图一期 + 截面工具增强）**
  - K8；`bio-plugin-bridge-pc-design`、`bio-plugin-bridge-drawings` 一期（总体布置图、钢束投影与坐标表、施工阶段/包络内力图、代入公式计算书）；工程量分跨/节段/钢束统计扩展；底座截面多边形/点筋 UI 与钢绞线本构增强。
  - **数值门槛**：标准预制箱梁与连续刚构控制截面按 JTG 3362 手算/ Civil Designer 对拍（抗弯、抗剪、抗裂、压应力、预拱度与抗倾覆逐项对比），施工阶段应力按对应龄期强度对拍。
- **M4+（按需扩展，单独评审子 ADR）**
  - 缆索桥正装/倒拆成桥精化；K9 非线性减隔震、动力弹塑性时程、Pushover 与纤维铰；`bio-plugin-bridge-steel-design`（JTG D64 / 组合梁与疲劳）；7 自由度翘曲梁（最后）；三维普通钢筋弯折模型与 SmartBDS 级钢筋图/下料（二期）；局部实体精细分析（需先解决体网格器许可证与外部网格导入、实体动力/阶段限制与视口场云图，**不作为 Civil NX 对标主线承诺**）；铁路轨道作用 A8 与车桥耦合（若立项为独立 addon）。

---

## 7. 被否方案

| 被否方案 | 否决理由 |
|---|---|
| **路线 B：另写 `bio-bridge-workbench` 后端或 fork `StructWorkbench`** | 复制撤销、锁、历史、`inputHash`、结果缓存、派生缓存后双份维护；违背 ADR-0017 与旧 parked 规划已定的路线 A。桥梁 UI 放进各特化插件 `client/` 与 `GroupKindSpec` 即可 |
| **特化插件注册回调进入 `derive()` 做派生** | 违反 `AGENTS.md` §6“特化插件不参与派生、派生是纯函数”硬约束；导致未装插件时同一文档算出不同模型、无头 CLI 与桌面结果不一致、跨仓复现困难。模板展开必须在**编辑期**落文档，通用力学规则在纯派生层 |
| **把钢束张力、车道参数只存插件 sidecar JSON 或 `Group.attributes`** | sidecar 与未映射进 IR 的 `Group.attributes` 改动**不会触发 `inputHash` 过期**（`deriveAnalysisModelV8` 只组装已知字段进 IR），会出现“改了钢束力、旧内力不判 stale”的严重错误。凡影响力学结果的参数必须进 IR |
| **把 JTG 3362 直接加进 `bio-plugin-concrete-design` 加开关切换** | 该插件类型常量、`resolveRectSection`、首选项与抗震构造深绑 GB 50010 矩形梁柱（且完全不支持箱梁/预应力/`ftk`）；违反 ADR-0018 结构类型与规范正交原则，污染现有 157 项测试 |
| **把桥梁跨/节段伪装成 `storey` 分组借用 `multistory` 插件** | 语义错误（跨长与标高非楼层概念），污染层间位移角/位移比等指标；`GroupKindSpec` 本来就支持自由注册 `'span'`/`'segment'` |
| **为加 `tendons`/`moving-load` 字段直接把 `FORMAT_VERSION` 升到 10** | 当前 store 只接受 v9 且无自动迁移，会让全部存量 v9 工作区立刻打不开（`format-version-unsupported`）。向后兼容新增可选字段无需升主版本 |
| **现在就为桥梁包单独建 git 仓开发** | M1–M3 跨 `bio-struct-analysis`/`bio-struct-model`/`solver-femrs` 契约改动极频繁，拆仓后跨仓版本漂移与 `pnpm install` 联调成本高于收益；先靠公开 `exports` + `check-boundaries.mjs` 保持“随时可拆”的状态 |
| **做 `packages/{base,struct,bridge}/...` 目录重排作为桥梁落地前置** | 会一次性打破 71 条 `typecheck` 路径、`tsconfig.json` 71 个引用和 `packages/*` glob 脚本；平铺目录 + 包名前缀 + 边界检查足以表达边界 |
| **为了对标 Civil 首期承诺 FEA NX 任意实体网格、7 自由度翘曲与车桥耦合** | 三者都是当前内核/网格层的非小工作量研发（无体网格器、实体禁入阶段/动力、`ndfMax=6`、无车桥耦合动力学）；把它们写进首期必达会拖垮梁桥主线的可用交付 |

---

## 8. 后果

- **正面**：桥梁研发严格沿底座契约扩展，现有多高层/房建链路零回归风险；外部 Suite Bundle 保证只装 CAD/房建的用户不下载桥梁依赖；包清单与 ADR-0018 正交规则使 JTG 与未来的 AASHTO/欧标桥规、公路与铁路规范可以并列插拔。
- **代价（必须承担）**：
  1. 通用契约层需要接纳移动荷载、预应力、时间依存材料等**原本在 ADR-0017 表里划给特化**的力学机制——这是刻意的职责上收，换来派生纯函数与无头一致性；
  2. 在 K4–K7 内核能力落地前，桥梁套件只能交付“线弹性整体分析 + 线性影响线移动荷载 + 有限/近似阶段模拟”，产品界面必须如实声明边界；
  3. 同仓期间 `packages/` 包数会增长至约 80 个，必须靠 §5.3 的并发类型检查、受影响包测试筛选和边界 lint 控制日常开发速度；
  4. 后续还要做一次独立的宿主解耦清理（把 `bio-server` 剩余的 `opencascade.js`/插件静态耦合按 ADR-0071 原意移出），否则外部桥梁 Suite 虽自身干净，但底座安装包依然偏重。
- **中立**：M0 开始后需在 `docs/profiles/` 维护桥梁实施进度表（或将 `bridge-profile-plan.md` 标记为已被本 ADR 取代），并在 `AGENTS.md` §6 同步材料 kPa/kN/m³ 单位口径与 v9 现状说明。

---

## 9. 关联

- 修订/细化：[ADR-0012](0012-discipline-profiles.md)、[ADR-0017](0017-struct-core-and-specializations.md)、[ADR-0018](0018-norm-checks-as-plugins.md)、[ADR-0019](0019-material-and-section-libraries.md)、[ADR-0022](0022-construction-stages.md)
- 组合与性能：[ADR-0093](0093-auto-combinations-include-temperature.md)、[ADR-0095](0095-lazy-load-combinations.md)
- 索与截面：[ADR-0059](0059-section-material-composition-v8.md)、[ADR-0073](0073-cable-catenary-upgrade.md)
- 套件与信任边界：[ADR-0071](0071-modular-suite-installation-and-dynamic-profiles.md)、[ADR-0085](0085-struct-multistory-addon-ribbon-and-storey-groups.md)
- 许可证：[ADR-0004](0004-license-constraints.md)、[ADR-0018](0018-norm-checks-as-plugins.md) §三
- 文档：[`docs/profiles/bridge-profile-plan.md`](../profiles/bridge-profile-plan.md)（历史 parked 规划，本文取代）、[`docs/architecture/repo-split-strategy.md`](../architecture/repo-split-strategy.md)、[`docs/sap2000-parity.md`](../sap2000-parity.md)、[`rfcs/README.md`](../../rfcs/README.md)

## 2026-12-31 修订：文档升级 v10 与桥梁插件边界

- [ADR-0099](0099-document-v10-and-migration.md) / [ADR-0100](0100-link-properties-local-axes-and-s2k-contract.md)
  因 **Link 属性库 + 工字型不等翼缘契约**将文档 `FORMAT_VERSION` 升到 10（v9→v10 唯一白名单迁移），
  不再保持本文 §2 决策 5 的“文档保持 v9”版本号表述。本文的其余结论不变：
  - 路线 A、不 fork 工作台、特化插件不参与派生、通用力学契约层与特化 / 规范 / 库的职责划分不变；
  - 桥梁特有的受力参数仍必须进入文档 / IR 的通用契约或可选字段，不加自由 `metadata` 袋、不只存 sidecar；
  - **v9 可选字段原则本身不变**：后续桥梁字段仍采用向后兼容的可选字段，不因本次升 v10 而改成必填或任意破坏；
  - `bio-suite-bridge` 的外部 Suite Bundle 分发、包边界与“可独立成仓”纪律不变。
- 桥梁插件读写文档时必须经过 ADR-0099 的统一版本门；不得自行解析 / 跳过迁移，也不得把 v10 的 Link
  属性库误当作桥梁专属契约（它是通用力学契约层，[ADR-0100](0100-link-properties-local-axes-and-s2k-contract.md)）。
