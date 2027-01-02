# ADR —— 架构决策记录

每则 ADR 记录**一个已做出的决策**及其论证（含被否方案与理由）。
变更既有决策走 [`rfcs/`](../../rfcs/README.md) 流程，不直接改 ADR。

格式：状态 / 日期 / 影响 / 背景 / 决策 / 理由 / 被否方案 / 后果 / 关联。

> **读取历史 ADR 时注意**：ADR 记录的是**当时**的决策，正文不会随实现回头改写。
> 2026-12-04 起结构文档模型为 **v7**（`joints` 一等实体，[ADR-0056](0056-struct-document-v7-joints-first.md)）；
> 2026-12-05 已接受 **v8**（材料对象 + 截面 parts 组合，[ADR-0059](0059-section-material-composition-v8.md)），
> 实施完成后 v7 的 `member.materialId` / 单材料截面口径将被取代且不提供迁移；
> 2026-12-31 已接受 **v10**（工字型不等翼缘 + Link 属性库，[ADR-0099](0099-document-v10-and-migration.md)、
> [ADR-0100](0100-link-properties-local-axes-and-s2k-contract.md)）；**仅提供 v9→v10 单向无损迁移**，
> v8 及更早仍按 [ADR-0021](0021-sign-conventions.md) / [ADR-0056](0056-struct-document-v7-joints-first.md) 拒绝；
> 更早 ADR 中的 `points` / `corners` / `vertices`、`nodeRefs`、`isolatedNodes`、
> `member-end`、`snapshot()` 等字段是 v6 口径，已被 ADR-0056 / ADR-0057 取代（重点见
> [ADR-0042](0042-group-members-links-and-nodes.md)、[ADR-0043](0043-geometry-move-tools-and-struct-prompt.md)、
> [ADR-0047](0047-geometry-transform-tools.md) 头部的取代说明）。

| 编号 | 标题 | 状态 | 日期 |
|---|---|---|---|
| [0001](0001-federated-discipline-models.md) | 采用组合式专业模型，而非统一 BIM 模型 | 已接受 | 2026-11-18 |
| [0002](0002-cordis-adapter-layer.md) | Cordis 置于适配层之下，平台契约不依赖其 API | 已接受 | 2026-11-18 |
| [0003](0003-ifc-as-exchange-view.md) | IFC 作为交换视图，而非项目真相 | 已接受 | 2026-11-18 |
| [0004](0004-license-constraints.md) | 依赖许可证红线——禁用 xeokit | 已接受 | 2026-11-18 |
| [0005](0005-platform-facade-and-manifest.md) | 平台门面服务与平台自有的插件清单层 | 已接受 | 2026-11-18 |
| [0006](0006-vertical-recompute-horizontal-reconciliation.md) | 纵向重算，横向核对——跨专业没有依赖 | 已接受 | 2026-11-18 |
| [0007](0007-engineering-model-vs-analysis-model.md) | 工程模型与分析模型分层，轴网归共享基础服务 | 已接受 | 2026-11-18 |
| [0008](0008-ui-layer.md) | UI 独立成 L5 层，与渲染分离 | 已接受 | 2026-11-18 |
| [0009](0009-ui-shared-components.md) | L5 内部分三层——机制、共享组件、专业内容 | 已接受 | 2026-11-18 |
| [0010](0010-dwg-as-exchange-layer.md) | DWG/DXF 作为 2D 图纸交换层，与 IFC 同级 | 已接受 | 2026-11-18 |
| [0011](0011-cad-editing-as-base-profession.md) | CAD 编辑是「基础专业」，L2 分两类 | 已接受 | 2026-11-18 |
| [0012](0012-discipline-profiles.md) | 专业 profile —— 装配层的命名组合 | 已接受 | 2026-11-18 |
| [0013](0013-settings-from-config-schema.md) | 设置从插件 Config schema 派生 | 已接受 | 2026-11-18 |
| [0014](0014-loader-as-runtime-engine.md) | cordis loader 作为运行时引擎，而非条目模型 | 已接受 | 2026-11-19 |
| [0015](0015-client-side-plugins.md) | 客户端插件——界面也归插件 | 已接受 | 2026-11-19 |
| [0016](0016-llm-as-caller.md) | LLM 是一等调用方，不是一等层 | 已接受 | 2026-11-20 |
| [0017](0017-struct-core-and-specializations.md) | 通用结构核心与特化插件——三层数据与编排 | 已接受 | 2026-11-20 |
| [0018](0018-norm-checks-as-plugins.md) | 规范验算是一类可插拔插件——核心不含条文 | 已接受 | 2026-11-20 |
| [0019](0019-material-and-section-libraries.md) | 材料与截面库是可插拔插件——导入即快照 | 已接受 | 2026-11-20 |
| [0020](0020-load-patterns.md) | 荷载样式 → 工况 → 组合三层，组合不嵌套 | 已接受 | 2026-11-22 |
| [0021](0021-sign-conventions.md) | 符号与内力约定——全单元对齐 SAP2000 `(u, v, w)` 体系 | 已接受（Phase 0 定稿，待实施） | 2026-12-15 |
| [0022](0022-construction-stages.md) | 施工阶段——逐阶段增量重解，新构件出生无应力 | 已接受（T1–T3 已实施；壳阶段化 / 龄期 / 徐变 / 拆除后置） | 2026-11-23 |
| [0023](0023-single-mit-license.md) | 项目许可统一为 MIT 单一许可 | 已接受 | 2026-11-23 |
| [0024](0024-load-cases-as-analysis.md) | 工况即分析——每工况类型、显式续算与依赖图执行 | 已接受 | 2026-11-23 |
| [0025](0025-triangular-shell-element.md) | 三角形壳单元 Shell3（DKT + CST + 钻孔） | 已接受 | 2026-11-24 |
| [0026](0026-table-waveform-and-ground-motion.md) | 表格波形与地面运动输入（`-M·a_g` 一致激励） | 已接受 | 2026-11-25 |
| [0027](0027-node-local-axes.md) | 结点局部坐标轴（斜向支座约束方向；v1 只支持线性静力） | 已接受 | 2026-11-25 |
| [0028](0028-member-dimension-terminology.md) | 构件按维度统一命名——框架 / 面 / 体块 | 实施中（P1 已完成；P2/P3/P6 待做） | 2026-11-25 |
| [0029](0029-plate-membrane-elements.md) | 纯板（plate）与纯膜（membrane）单元——行为子集 + 轴对齐面零刚度自动约束 | 提议（P4 审计结论，待 CTO 裁决） | 2026-11-26 |
| [0030](0030-solid-elements.md) | 实体单元（solid）——hex8 / tet4 的文档契约、派生、适配与 P5.1 能力边界 | 已接受（P5.1） | 2026-11-27 |
| [0031](0031-dxf-import.md) | DXF 导入（P6.1）——按 SAP2000 范式：单位 + 图层映射、线 → 框架 / 连接、确定性吸附、一步撤销 | 已接受（P6.1） | 2026-11-27 |
| [0032](0032-surface-sections.md) | 面截面——可选 `kind`、旧文档按引用推断、厚度在截面上材料在构件上 | 已被 ADR-0045 取代（P7.8） | 2026-11-27 |
| [0033](0033-generic-groups-vs-specialization-axes.md) | 通用编组与特化组织轴分离——通用层不含楼层概念，分组只在特化里解释 | 已接受 | 2026-11-27 |
| [0034](0034-solve-worker.md) | 求解放进 worker 线程——长任务不阻塞事件循环、可取消、并发 409 可观测 | 已接受（P9） | 2026-11-27 |
| [0035](0035-generic-explicit-groups.md) | 通用显式编组——成员单一真相源、两条成员语义、批量命令与撤销 | 已接受（P7.1） | 2026-11-27 |
| [0036](0036-staged-construction-by-group.md) | 按组分步施工——阶段写显式编组，展开在派生期 | 已接受（P7.2） | 2026-11-27 |
| [0037](0037-dxf-export.md) | 结构模型导出 DXF（P6.4）——与导入对称的二维映射、图层策略、不可表达项、往返约束 | 已接受（P6.4） | 2026-11-27 |
| [0045](0045-frame-surface-sections-split.md) | 框架截面与面截面拆成两个集合——用途由存放位置表达、共享 id、v5→v6 迁移 | 已接受（P7.8） | 2026-11-27 |
| [0039](0039-ai-session-runtime-and-roles.md) | AI 会话运行时——turn/step、停止、steer/followup 队列、计划先审批后执行、planner/modeler/reviewer 三角色 | 已接受（P10） | 2026-11-27 |
| [0046](0046-triangular-plate-membrane-integration.md) | 三角板 / 三角膜 P4.2b 接入——`plate3` / `membrane3` 与共旋三角版、按角点数选型、温度 / 路径门禁 | 已接受（P4.2b） | 2026-11-27 |
| [0047](0047-geometry-transform-tools.md) | 结构对象三维变换（平移 / 旋转）、联动语义与 AI 工具 | 已接受（P7.9） | 2026-11-27 |
| [0048](0048-copy-and-array.md) | 复制（clone 核心）与阵列——新 id / 原件不动、支座 / 荷载 / 编组策略、count 不含原件、整批一步撤销 | 已接受（P7.10） | 2026-11-27 |
| [0049](0049-solid-material-nonlinear-integration.md) | 实体材料非线性（J2）——材料本构 fy/H、`hex8-j2`、工况 nonlinearity、三层门禁与塑性应力结果 | 已接受（P5.2b） | 2026-11-27 |
| [0050](0050-mirror-copy.md) | 镜像复制——反射只作用于副本、frame 交换 i/j / surface 反转角点序 / solid 拒绝、非对称截面 warning、复用 clone 核心 | 已接受（P7.11） | 2026-11-27 |
| [0051](0051-load-on-selection-and-span-point-loads.md) | 荷载按当前选择施加、线荷载两端集度 q1/q2、跨内集中力（自动打断构件 + 节点荷载） | 已接受（P6.5/P6.6） | 2026-11-27 |
| [0053](0053-s2k-import.md) | SAP2000 `.s2k` 导入——TABLE 文本映射、单位白名单、局部轴换算、整份替换（不压撤销点）、p142 真机验收 | 已接受（P7.17） | 2026-11-27 |
| [0054](0054-occt-wasm-first-3d-cad-kernel.md) | 三维 CAD 内核采用 OCCT wasm 优先、原生按需；2 GB/9.5KB 每简单体的实测预算 | 已接受（P8） | 2026-11-27 |
| [0055](0055-s2k-export.md) | SAP2000 `.s2k` 导出——以导入器为契约的表名 / 列名、单位反算、五个原生形状 + SD 回退、荷载反解、round-trip 验收 | 已接受（P7.18） | 2026-11-27 |
| [0056](0056-struct-document-v7-joints-first.md) | 结构文档模型 v7：joint 一等实体与 joints-first 硬切——删除 v6 编辑视图 / 字段，只在打开时迁移，不做兼容层 | 已接受（P25） | 2026-12-04 |
| [0057](0057-joint-support-and-node-local-axes.md) | 支座改为结点属性（删结点即删支座）+ 结点局部坐标系（支座 / 节点荷载 / 强制位移共用）+ 节点荷载去位置；IR 用模型级 `nodeAxes` 对齐内核口径 | 已实施（2026-12-15 回写） | 2026-12-04 |
| [0058](0058-bim-viewer-suite.md) | 新增 BIM/IFC 查看套件（独立专业，三栏工作台；IFC 只读交换层） | 实施中（M0–M2 主体及项目/碰撞、M3 AI 只读工具、视图持久化、IDS profile/CLI、`bio-bim-view` 包已落地；真实 `.ids`/CI 与性能偏差待做） | 2026-12-04 |
| [0059](0059-section-material-composition-v8.md) | 结构文档 v8：材料独立对象 + 截面 parts 组合（SRC/CFST/纤维预留），删除 `member.materialId`；不向后兼容 | 已接受 | 2026-12-05 |
| [0060](0060-brep-kernel-openNURBS-storage.md) | 几何内核：NURBS/B-Rep/网格存储用 OpenNURBS 兼容中性结构；高级编辑先借 OCCT、逐步净室自研 `geom-rs`；主仓保持 MIT/Apache | 已接受 | 2026-12-05 |
| [0061](0061-typed-curve-storage.md) | 文档曲线改为类型化存储（line/arc/ellipse/polyline/polycurve/nurbs-curve），删除 `primitive` 提示；B-Rep trim 保持 2D pcurve + 3D 类型化曲线；v5→v6 迁移、识别失败保留 NURBS | 已接受（R1） | 2026-12-06 |
| [0062](0062-r5-3dm-blocks-groups-userdata.md) | 3dm 数据级兼容：块/实例、组、用户字符串、未知类不透明用户数据（v6 加法字段）；选择集/已知类用户数据明确 N/A；`--write-doc` 写回 | 已接受（R5） | 2026-12-06 |
| [0063](0063-geom-format-and-protocol-two-stage-evolution.md) | `geom-rs` 数据格式与 sidecar 协议两阶段演进：阶段一轻量整理（schema 内聚、统一快照/句柄、`geom-mesh` 原生 `faceOfTriangle`），阶段二二进制 IPC / N-API | 已实施（阶段一 + 路线 A BIOF） | 2026-12-11 |
| [0064](0064-arch-scheme-sunlight-analysis.md) | 建筑方案日照分析插件与路线图：`arch-scheme` Addon 专属装配、「日照」Ribbon 页签、主视口共享叠加、WebWorker BVH 两阶段演进 | 已实施（M0–M3） | 2026-12-12 |
| [0065](0065-arch-scheme-site-planning.md) | 建筑方案场地规划与基准插件（`bio-plugin-site`）：`arch-scheme` Addon 专属、真北/经纬度/红线退距/控高/周边遮挡体单一事实来源 | 已实施（M0–M2） | 2026-12-12 |
| [0066](0066-arch-scheme-massing-and-levels.md) | 建筑方案标高、轴网与体块语义插件（`bio-plugin-arch-mass`）：`arch-scheme` Addon 专属、自由体块 + 非破坏性楼层切分/业态/WWR | 已实施（M0–M2） | 2026-12-12 |
| [0067](0067-arch-scheme-metrics.md) | 建筑方案经济技术指标实时核算插件（`bio-plugin-metrics`）：`arch-scheme` Addon 专属、精确切片/估算两级口径、FAR/密度实时校核与快照对比 | 已实施（M0–M2） | 2026-12-12 |
| [0068](0068-cad2d-autocad-command-prompt.md) | 二维制图 AutoCAD 式逐步命令行引导对齐（`bio-plugin-cad`）：直接距离/极坐标、`[选项]` chips、先命令后选对象及修改类命令子步骤 | 已实施（M1–M3） | 2026-12-12 |
| [0069](0069-polygon-mesh-kernel.md) | 多边形网格内核（`geom-poly`）：三角/四边/n-gon 一等公民、网格子对象编辑、3dm/OBJ 保真往返与 schema v2 | 实施中（M0a + M1 + M2 + M3 已落地；M0b、M4 待做） | 2026-12-13 |
| [0070](0070-struct-axis-objects.md) | 结构文档一等轴线对象：复用三维建模曲线（直线/圆弧/椭圆/NURBS/复合）、3D 视口可开关参照、端点/中点/圆心/象限/交点捕捉 | 已实施（M0–M3） | 2026-12-13 |
| [0071](0071-modular-suite-installation-and-dynamic-profiles.md) | 底座与专业工作台按需拆分安装及动态 Profile 注册（安装目录与命令已由 ADR-0107 统一为 Bundle，官方 scope 信任边界、M1–M4 分期） | 已接受（M1–M4 已落地） | 2026-12-14 |
| [0072](0072-struct-reference-underlay.md) | 结构套件 DXF/DWG 只读参照：项目级 sidecar、默认链接/可选复制、XY 平面叠加、捕捉 | 已实施（M0–M2；已知限制见实施现状） | 2026-12-15 |
| [0073](0073-cable-catenary-upgrade.md) | 索构件升级为 fem-rs 0.3.0 悬链线索单元：现有 cable 直接接线、全局均布线荷载、dead 自重、catenary 结果与真实索形 | 已实施（2026-12-19） | 2026-12-19 |
| [0074](0074-struct-result-unified-deformation-view.md) | 结构结果按工况统一、阶次/步按工况生成；模态/屈曲并入单一变形视图 | 已接受（实施完成） | 2026-12-21 |
| [0075](0075-response-spectrum-envelope-and-modal-forces.md) | 反应谱结果：工况幅值、含 RSA 组合的 ± 包络与逐模内力恢复 | 已接受（实施完成） | 2026-12-21 |
| [0076](0076-post-rsa-audit-remediation.md) | 第 3 批后代码审查缺陷定性与分批修复契约（RSA 包络拆分、求解适配、CSV/UI、安全与打包） | 提议（待分批修复） | 2026-12-22 |
| [0077](0077-general-surface-load-transfer.md) | 通用面荷载导荷：荷载指派级目标、三角形/四边形、到框架/节点与轴向分布荷载 | 已接受；P3 核心 + P4 UI/AI/校验/文档已实现；S2K 面积导荷的 `Section=None` 与 `UNIFORM TO FRAME` 已由 ADR-0055 修订补齐（任意四边形双向的精确 SAP 对拍留 P5） | 2026-12-23 |
| [0078](0078-headless-ai-api-and-skills.md) | 无头（Headless）服务端模式：原生 HTTP AI API（OpenAPI）、Skills、异步 Jobs 与多会话隔离（剥离内置 AI 与前端） | 已实施（M1–M3 已落地；Docker 镜像暂缓） | 2026-12-23 |
| [0079](0079-v0111-femrs036-audit-remediation.md) | v0.1.11+ 与 fem-rs 0.3.6 跨仓代码审计缺陷定性与 4 批次修复契约（反应谱对话框、构成图插件、求解器生命周期、几何导荷、规范与设计插件） | 已实施（Batch 1–4 全部落地） | 2026-12-25 |
| [0080](0080-femrs-native-default-and-optional-wasm.md) | fem-rs 原生 Sidecar 默认 npm 平台包分发（`optionalDependencies`）与 WASM 可选化（`optional peerDependencies` + 运行时解耦） | 已实施（`fem-rs v0.3.8` 全平台发包，阶段 1 & 2 已落地） | 2026-12-25 |
| [0081](0081-ai-image-input.md) | AI 助手图片输入：附件引用 + 服务端内容寻址存储 + 最后一跳转 `image_url` content parts；限 PNG/JPEG/WebP/GIF、10 MB、4 张、4096 px；仅队长普通对话；补充输入框粘贴/AI 面板拖放 | 已实施（MVP + 粘贴/拖放） | 2026-12-26 |
| [0082](0082-desktop-app-in-place-update.md) | Electron 桌面安装版本体更新：`electron-updater` + Nightly `latest*.yml` generic feed；主进程状态机、受控 IPC、设置页桌面分支；Windows 自动安装，macOS 需稳定签名，Linux/源码不支持 | 已实现（待 Windows/macOS 实机验收；macOS 待签名） | 2026-12-27 |
| [0083](0083-desktop-update-ai-images-bim-io-audit.md) | 桌面应用内更新、AI 图片输入与 BIM 文件 I/O 审计缺陷定性与 3 批次修复契约（Nightly 通道清单、Windows 进程树与安装恢复、BIM 路径安全边界、AI 跨消息 Base64 上限与会话防锁死） | 已实施（Batch 1–3 全部落地） | 2026-12-27 |
| [0084](0084-ai-project-permissions.md) | AI 助手项目级权限：L0 只读 / L1 安全编辑 / L2 项目受控（项目文件、导入导出、保存、文件管理与求解逐次确认；不做工作区范围，L3 不进入普通界面） | 已实施（2026-12-27） | 2026-12-27 |
| [0085](0085-struct-multistory-addon-ribbon-and-storey-groups.md) | 多高层可选 Addon 拆分、显式楼层编组指定与独立「多高层」Ribbon（`@building-in-one/bio-bundle-addon-struct-multistory` 默认不安装、求解 Worker 静态依赖解耦、`attributes.storey` 非破坏性指定、M1 位移比与 M2 剪力/刚度比） | 已实施（M1；M2 待实施） | 2026-12-28 |
| [0086](0086-struct-material-takeoff.md) | 结构材料统计（材料表）：从项目文档只读派生体积/质量，默认内置插件，Ribbon 材料统计、HTTP/CSV 与 AI 工具；首版不含钢筋配料、模板与造价 | 已取代（材料统计插件已移除，体积/质量派生核心并入工程量统计） | 2026-12-28 |
| [0087](0087-ignored-temperature-strain-loads.md) | 显式忽略不适用的温度 / 应变荷载（`ignored`）：派生跳过、文档校验 warning；原设计页签禁用门禁已由 ADR-0091 取消；修正三角面温度 UI 误拦截 | 已实施 | 2026-12-29 |
| [0088](0088-split-load-ribbon-entries-by-target.md) | 荷载页按目标对象拆分施加入口：框架 / 面 / 体块温度、面温度 / 面应变、合并的面导荷载；不改文档 kind / transfer 字段 | 已实施 | 2026-12-29 |
| [0089](0089-auto-ignore-incompatible-temperature-strain-loads.md) | 派生自动忽略目标能力不匹配的温度 / 应变荷载：能力问题 warning、数据错误仍硬失败、不写 `ignored`；原设计页签禁用门禁已由 ADR-0091 取消 | 已实施 | 2026-12-29 |
| [0090](0090-triangle-load-only.md) | 三角只导荷面：放开文档校验 / 写入守卫 / UI 的三角 `none`，按三角形形心 / 单向条带导荷，并补齐 S2K `Section=None` 往返 | 已实施 | 2026-12-29 |
| [0091](0091-ignored-loads-do-not-block-design.md) | 忽略荷载（显式 / 自动）不再禁用「构件设计」页签：warning 保留、结果页与运行验算的独立门禁保留 | 已实施 | 2026-12-29 |
| [0092](0092-coalesce-batch-events-and-skip-geometry-refresh.md) | AI 批量写操作按批次合并为一次 `document-changed`；纯荷载 / 工况 / 组合变更通过 `geometryChanged:false` 跳过三维几何重拉；温度提示去重 | 已实施 | 2026-12-29 |
| [0093](0093-auto-combinations-include-temperature.md) | 自动组合生成器纳入温度样式：基本 / 标准 / 准永久组合按 γQ=1.5、ψc=0.6、ψq=0.4 参与；温度不计入 GE 与抗震基本组合 | 已实施 | 2026-12-29 |
| [0094](0094-struct-pick-occlusion-and-surface-competition.md) | 结构视口拾取按可见性竞争：节点 / 端点吸附加不透明面遮挡过滤；框架线 / 轮廓与不透明面按射线距离竞争；实体框架下补面轮廓拾取；线框 / 隐藏面仍只拾取轮廓 | 已实施 | 2026-12-29 |
| [0095](0095-lazy-load-combinations.md) | 荷载组合按需计算：求解只产工况、工况哈希与组合定义解耦、查看单条 / 验算临时物化，状态快照不再携带整批组合 | 已实施 | 2026-12-29 |
| [0096](0096-bridge-design-suite-architecture.md) | 桥梁设计工作台架构、插件边界与仓库归属（路线 A 不 fork 工作台、特化不参与派生、移动荷载/预应力/徐变归通用力学契约层、v9 可选字段兼容、外部 Bundle 分发、代码暂留单仓按可拆仓纪律守边界） | 已接受（实施未排期） | 2026-12-30 |
| [0097](0097-deferred-derivation-and-view-decoupling.md) | 文档校验与分析门禁分层、派生/导荷延迟到分析前（编辑快速校验跳过导荷切分几何预检、分析完整校验独立缓存、导荷错误不清空三维骨架视图） | 已接受（核心分层已实施） | 2026-12-30 |
| [0098](0098-sap-u2f-load-transfer-module.md) | SAP 式导荷网格导梁（U2F）节点等效导荷模块（`bio-load-transfer-u2f`、三角剖分精确守恒权重 + 孤儿移轴力偶归并、`transfer.method: 'u2f'`） | 已接受（分批实施中） | 2026-12-30 |
| [0099](0099-document-v10-and-migration.md) | 结构文档 v10：版本门、唯一白名单 v9→v10 无损迁移、首次保存前只读备份、工字型不等翼缘 | 已接受（实施中；2027-01-02 修订：移除成员级 `stiffness` 兼容输入） | 2026-12-31 |
| [0100](0100-link-properties-local-axes-and-s2k-contract.md) | Link 属性库、构件字段、局部轴语义、固定自由度约束与 S2K Link 表契约 | 已接受（实施中；2027-01-02 修订：移除成员级 `stiffness` 兼容输入） | 2026-12-31 |
| [0101](0101-nonlinear-link-and-nonlinear-time-history.md) | 非线性 Link 本构与非线性时程：`ke/ce` 规则、HHT-α + Newton、子步回退与中震/大震强制门禁 | 已接受（实施中） | 2026-12-31 |
| [0102](0102-s2k-link-roundtrip-and-acceptance.md) | S2K Link 逐表映射、未知字段 fail-closed 策略、工字型 `t2b/tfb` 与 round-trip 验收基准 | 已接受（实施中；2027-01-02 修订：导出不再合成内联六刚度 fallback） | 2026-12-31 |
| [0103](0103-linear-batch-native-solver-path.md) | 线性静力批量求解走原生 sidecar 快路径：一次分解 + 多列 RHS，按工况预计算并由同一结果收尾路径恢复，保守资格 + 自动回退 | 已实施 | 2026-12-31 |
| [0104](0104-link-shear-location-and-kinematics.md) | 非零长 Link 剪切位置（`shearDistance` / SAP `DJ`）耦合运动学与 S2K 往返，全面废除旧点弹簧近似 | 已采纳（待实施） | 2026-12-31 |
| [0105](0105-struct-quantity-takeoff.md) | 结构工程量统计：独立 Ribbon「工程量」页签，按编组只读派生内外表面积、体积、重量与质量；内置材料体积/质量派生核心、组合截面表面积显式不可用，含 HTTP/CSV/AI 工具 | 已实施 | 2027-01-02 |
| [0106](0106-joint-added-mass.md) | 节点附加质量改为结点属性：`Joint.mass` 6 分量，节点「指定」组入口；质量源删除 `addedMasses`（旧字段显式报错），IR `AnalysisNode.mass` → femrs `addNodalMass` | 已实施 | 2027-01-02 |
| [0107](0107-bundle-profile-terminology-and-base-bundle-packages.md) | 统一 Bundle / Profile 术语、移除 Suite 中间层与重复 Base 清单、layerId / lock.providedBy 与安装通道迁移 | 已实施 | 2027-01-02 |
| [0108](0108-rooftop-distributed-pv-bundle-architecture.md) | 屋顶分布式光伏设计配置（pv）的 Bundle 边界与实施路线：公共能力复用、类型化项目模型、发电量与报告闭环，结构 / 屋面导入 / 电气 / 出图按扩展包叠加 | 已接受（M0 已实施；M1+ 未排期） | 2027-01-02 |
