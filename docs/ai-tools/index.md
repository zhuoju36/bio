# AI 工具手册索引（自动生成，请勿手改）

> 由 `scripts/gen-ai-tools-manual.mjs` 生成；正文在 `docs/ai-tools/*.md`。
> 手册只回答“何时用哪个工具、怎么组合、坑在哪、失败怎么修”；**参数与必填项以工具 schema 为准**，这里不复制参数表。
> 工具变更必须同步手册并跑 `pnpm check:ai-tools`（`--check` 会校验工具名、主题覆盖与 index 漂移）。

## 主题（26 篇）

| 主题 | 一句话 | 覆盖工具 |
| --- | --- | --- |
| [AI 工具手册总览：对象模型、工具全景与读写语义](overview.md) | 先看这一篇：弄清文档对象之间怎么引用、哪些工具读、哪些工具写、写操作何时真正生效。 | 56 |
| [建模工作流：从空文档到可求解](modeling-workflow.md) | 按“读摘要 → 截面/材料 → 几何 → 支座 → 荷载样式 → 工况/组合 → 求解 → 结果 → 验算”推进；每一步先确认证据，再决定能不能写。 | 51 |
| [几何移动与旋转：整体平移 vs 节点移动 vs 旋转 vs 复制 / 阵列 / 镜像复制 vs 逐根修改](geometry-move.md) | 整体移动用 `struct.translate_members`，移动共享节点用 `struct.move_joint`，旋转用 `struct.rotate_members`，复制 / 阵列用 `struct.copy_members` / `struct.array_members`，按平面反射副本用 `struct.mirror_copy`（都是新 id、原件不动）；逐根 `struct.update_member` 只在“确实只改一根、且不共享节点”时使用。 | 16 |
| [构件、截面与材料：新建、更新、删除与引用](members-sections-materials.md) | 构件是几何与截面/材料的引用；改引用前先读旧值，删除前先看引用。AI 能建改删材料（mat）与四族截面（frame / surface / solid / cable），也能建 frame 构件、面构件、体块（solid）与索（cable）构件；体块与索的几何也按 `joints` 表达。 | 22 |
| [结构材料统计（材料表）：按材料汇总、按构件明细与 CSV 导出](material-takeoff.md) | 材料统计是当前结构项目文档的**只读派生**：按截面 `parts[].materialId` 统计已建模的 frame / surface / solid / cable 材料体积（m³）与质量（t），不写回文档、不要求先求解；未建模的钢筋配料、模板、连接件与造价不纳入，缺截面/材料/重度/非法几何进结构化 skipped。 | 6 |
| [结构工程量统计：按编组查看内外表面积、体积、重量与质量](quantity-takeoff.md) | 工程量是当前结构项目文档的只读派生：按所选编组的成员统计构件内/外表面积（m²）、体积（m³）、重量（kN）与质量（t），不写回文档、不要求先求解；组合截面暂不计算表面积并显式进入 skipped。 | 5 |
| [荷载、工况与组合：方向、单位与温度 α 缺省链](loads-cases-combinations.md) | 先分清“样式（pattern）→ 工况（case）→ 组合（combination）”三层；AI 能读三层，也能建改删样式/工况/组合，还能查看已登记的自动组合生成器；删除仍被引用的对象会被拒绝。 | 30 |
| [支座、连接与刚性连接：自由度掩码与实体边界](supports-links-rigidlinks.md) | 当前 v10 文档里节点是持久实体：支座锚在 **joint id**、结点荷载锚 joint、Link / 刚性连接两端也按 joint id；Link 另有属性库 `linkProperties`（局部轴 / 落地 / 本构），先查引用再写，一次调用一步 undo。 | 26 |
| [分析与结果：工况类型、能力边界、读取与过期](analysis-results.md) | 先 `struct.query_result` 判断有没有可用结果；**默认求解由用户点击/命令触发（AI 不调用）**；宿主显式启用 `BIO_ALLOW_AGENT_SOLVE=1` 时，AI 可经工具网关调用 `struct.run` / `struct.run_staged` 做受控自动求解（走正式求解后端，见 §3）。结果按 inputHash 绑定，过期数值一律不得引用。 | 18 |
| [多高层结构：显式楼层编组、自动划层、楼层表与楼层指标](multistory.md) | 多高层是**可选官方 Addon**（默认 `struct` 不含它）：安装 `@building-in-one/bio-bundle-addon-struct-multistory`（`extends: struct`）后才出现 `storey.*` 指标、`struct.*storey*` 工具、「多高层」Ribbon 与 `/api/struct/multistory/*` 路由；未安装时工具不存在、相关文档仍可按通用编组只读打开。 | 4 |
| [编组与施工阶段：显式集合与只激活构件](groups-stages.md) | 编组是显式集合（构件 id、连接 id、节点 **joint id**）；施工阶段按组展开时只激活构件，含连接/节点成员的组会被拒绝。AI 能增改删编组与编辑阶段。 | 14 |
| [导入导出与项目文件：新建/保存/打开、DXF、CSV 与单位](import-export.md) | 新建/打开/保存项目与 CSV 导出有 AI 工具；DXF 导入导出目前走工作台或 HTTP 端点。写盘类操作不可撤销，必须用户确认。 | 8 |
| [错误与排障：常见拒绝、错误码与下一步](errors-troubleshooting.md) | 工具失败是**领域结果**，不是异常：读 `{ ok:false, error, issues }` 修正后重试；同一个坏调用不要重复三次。 | 16 |
| [三维 CAD 几何：文档对象、曲线、曲面、多重曲面、块与 3dm/DXF 交换](cad-geometry.md) | 先 `cad.get_state` 读当前文档，再按“点/曲线 → 标注 → 曲面 → 多重曲面/块”推进；创建/编辑都记**一条 undo**，失败零写入；native-only 能力未握手时原文拒绝，不伪造。 | 81 |
| [三维网格：编辑、布尔/切割/修剪/合并、边线与只读分析](cad-mesh.md) | 网格操作的目标是**文档网格 id**（`ms-*`，见 `cad.list_objects`），不是 B-rep 的 `bodyId`；每个写工具只改一次文档 = 一条 undo，失败零写入，内核原因原文返回。 | 32 |
| [SDF 客户端树：建基元、组合、变换、分辨率、预览与转网格](cad-sdf.md) | SDF 树只在**当前页面会话**里：不进几何文档 schema、没有 undo、刷新即丢；只有 `cad.sdf_to_mesh` 会把结果写成文档网格（一条 undo）。转出的是 Dual Contouring 近似网格，不是 B-rep 实体。 | 15 |
| [二维图纸（cad.*，cad-only）](cad-2d.md) | 二维图纸用 `cad.*` 工具改"用户眼前这张图"：先 `cad.get_state`，再建/改/标注；每次写调用都是**一步撤销**，保存是真实 DXF 文件路径。 | 72 |
| [钢结构设计：首选项、设计组、构件覆盖项与查结果](steel-design.md) | 钢结构设计插件（`bio-plugin-steel-design`）是独立包：设计参数存插件自有 sidecar，不写基础结构文档。AI 能读状态、改首选项/设计组/覆盖项、查已运行结果；**运行验算只能由用户点 Ribbon「构件设计 → 钢结构 → 运行验算」触发**，没有对应的 AI 工具。 | 12 |
| [混凝土设计：首选项、设计组、构件覆盖项与查结果](concrete-design.md) | 混凝土设计插件（`bio-plugin-concrete-design`）是独立包：设计参数存插件自有 sidecar，不写基础结构文档。AI 能读状态、改首选项/设计组/覆盖项、查已运行结果；**运行验算只能由用户点 Ribbon「构件设计 → 混凝土 → 运行验算」触发**，没有对应的 AI 工具。 | 12 |
| [铝合金设计：首选项、设计组、构件覆盖项与查结果](aluminum-design.md) | 铝合金设计插件（`bio-plugin-aluminum-design`）是独立包：设计参数存插件自有 sidecar，不写基础结构文档。AI 能读状态、改首选项/设计组/覆盖项、查已运行结果；**运行验算只能由用户点 Ribbon「构件设计 → 铝合金 → 运行验算」触发**，没有对应的 AI 工具。 | 12 |
| [木结构设计：首选项、设计组、构件覆盖项与查结果](timber-design.md) | 木结构设计插件（`bio-plugin-timber-design`）是独立包：设计参数存插件自有 sidecar，不写基础结构文档。AI 能读状态、改首选项/设计组/覆盖项、查已运行结果；**运行验算只能由用户点 Ribbon「构件设计 → 木结构 → 运行验算」触发**，没有对应的 AI 工具。 | 12 |
| [建筑日照分析：GB 50180 规范判定、报告导出与 sunlight.* 工具](sunlight-analysis.md) | 日照分析只看**用户眼前这个三维场景**：`sunlight.run_analysis` 在浏览器里用三角网格 BVH 打阴影射线算出每个采样点的累计日照，`sunlight.export_report` 把最近一次结果导成 Markdown + CSV **文本**。工具不写几何文档、不落盘；判定口径是 GB 50180-2018 4.0.9，采样点是场景顶点而不是"底层窗台面"。 | 4 |
| [建筑方案场地规划：真北、红线退距、控高包络与 site.* 工具](site-planning.md) | 场地面向"建筑方案"（`arch-scheme`）：`site.*` 工具把场地基准写进文档级 `bio.site.context.v1`（真北/经纬度/红线/控高/地形/周边遮挡体标记），再复用同一份上下文给日照与指标。工具写文档是**一条 undo**（绑红线是两条：对象角色 + 文档），只读工具不写任何东西。 | 9 |
| [经济技术指标：实时核算、快照比选与 metrics.* 工具](metrics-analysis.md) | 指标面向"建筑方案"（`arch-scheme`）：`metrics.*` 工具只读当前三维场景与场地上下文，算出总建面 / 计容 / 基底 / 建筑密度 / 容积率 FAR / 最高高度，并与规划限值比对。**面积优先用 arch-mass 的逐层切片**（`arch-mass.context.v1.getFloorAreas()`），没有服务/缓存时回退 AABB 包围盒估算（`caliber.floorAreaSource` 标明来源）、净用地来自场地、超限判定为"当前值 > 限值才超限"；快照只存数字、不写文档。 | 13 |
| [建筑体块：楼层表、业态、窗墙比与 arch_mass.* 工具](arch-mass.md) | 体块插件（`bio-plugin-arch-mass`）面向"建筑方案"：把场景里的体块标注成建筑单体（业态/计容/窗墙比/是否逐层切片），维护项目层表与正交轴网，并用 M0 水平剖切内核给出**逐层面积**与**体形系数**。`arch_mass.*` 工具读写这些语义，指标插件的精确面积也来自这里；口径是 **mm、Z 向上**，逐层面积来自**三角网格切片**（不是 AABB 估算），体形系数 = 外表面积 / 体积（1/m，只对闭合体块有效）。 | 10 |
| [BIM 查看：只读 IFC 查询、楼层隔离、按属性着色与测量（bim.* 工具）](bim-viewer.md) | BIM 查看器（`bim` profile / `bio-plugin-bim`）只做 IFC 的**渲染与查看**：真相是外部 IFC 文件，不是项目文档。`bim.*` 五条工具全部是只读查询/查看状态工具——不写 IFC、不做建模或求解、不派生分析模型；`isolate_storey` 与 `color_by_property` 只改视图配置（随项目文档持久化；当前选择仍是会话状态），不调用保存、不产生 undo。 | 5 |

## 工具 → 主题（358 个）

| 工具 | 影响面 | 说明摘要（摘自工具 description） | 手册主题 |
| --- | --- | --- | --- |
| `struct.get_document` | read | 读当前结构文档的 **v9 摘要**：名称/版本/单位、joint 数、构件数量按种类、分页构件清单（id/kind/name/section/material/**join… | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md)、[material-takeoff](material-takeoff.md)、[quantity-takeoff](quantity-takeoff.md)、[loads-cases-combinations](loads-cases-combinations.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md)、[analysis-results](analysis-results.md)、[groups-stages](groups-stages.md)、[import-export](import-export.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.get_document_sample` | read | 看文档规模与前 N 个样本（默认 10、上限 20）：各类计数、节点 joint / 构件 / 样式 / 工况 / 组合样本、字段特征、荷载与组合规模 | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[loads-cases-combinations](loads-cases-combinations.md)、[analysis-results](analysis-results.md) |
| `struct.get_document_stats` | read | 按类型统计当前文档：joint 数 / 构件 byKind（含 link） / 长度范围 / 包围盒 / 缺截面材料、荷载 byKind/方向/样式与 q 范围、工况按类型与… | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[loads-cases-combinations](loads-cases-combinations.md)、[analysis-results](analysis-results.md) |
| `struct.query_document` | read | 按集合筛选/排序/分页读取少量对象：collection = members / joints / loads / patterns / cases / combinatio… | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[loads-cases-combinations](loads-cases-combinations.md)、[analysis-results](analysis-results.md) |
| `struct.run` | read | 对当前已打开的结构项目跑一遍分析（检查 → 派生 → 选求解器 → 求解 → 缓存），返回 inputHash、派生指纹与分析类型；静力给各工况的最大位移/最大反力/弹簧反力… | [overview](overview.md)、[members-sections-materials](members-sections-materials.md)、[material-takeoff](material-takeoff.md)、[quantity-takeoff](quantity-takeoff.md)、[analysis-results](analysis-results.md)、[steel-design](steel-design.md)、[concrete-design](concrete-design.md)、[aluminum-design](aluminum-design.md)、[timber-design](timber-design.md) |
| `struct.check` | read | 对最近一次成功求解结果跑规范验算，返回三态结论（通过/不通过/跳过）与逐条判据的作用/抗力/单位/工况 | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md)、[loads-cases-combinations](loads-cases-combinations.md)、[analysis-results](analysis-results.md)、[groups-stages](groups-stages.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.query_result` | read | 查当前结果状态：有没有可用结果、是否已过期（stale）、文档是否只能编辑（analysisBlocked + error 数）、inputHash/耗时/求解器，以及结果完… | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[geometry-move](geometry-move.md)、[members-sections-materials](members-sections-materials.md)、[loads-cases-combinations](loads-cases-combinations.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md)、[analysis-results](analysis-results.md)、[import-export](import-export.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.capacity` | read | 只读：返回规范插件给每根梁/柱算出的塑性铰容量提案（两端 my/mz，N·m）与与文档已有容量的一致性（unset/differs/consistent），以及拿不到提案的原因 | [overview](overview.md)、[analysis-results](analysis-results.md) |
| `struct.run_staged` | read | 对当前已打开的结构项目做**逐阶段（施工阶段）**求解（ADR-0022）：每个阶段解一次增量问题并把增量累加成阶段末总量（新结点的刚体延伸、端力按单元累加都在编排层完成） | [overview](overview.md)、[analysis-results](analysis-results.md) |
| `struct.validate` | read | 只读校验**当前已打开**的结构文档：按当前装配的特化插件现算问题清单，返回 error / warning 计数与前若干条 issues（code / severity /… | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[analysis-results](analysis-results.md)、[import-export](import-export.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.list_combination_generators` | read | 列出当前 profile 已登记的自动组合生成器（id、显示名、规范与版本） | [loads-cases-combinations](loads-cases-combinations.md) |
| `struct.get_member` | read | 读取**单个构件**的完整定义（截面 / 材料 / **joints 节点 id** / beta / 释放 / 细分 / 面行为）；joints 是构件引用的节点身份（有序… | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md)、[material-takeoff](material-takeoff.md)、[loads-cases-combinations](loads-cases-combinations.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md)、[groups-stages](groups-stages.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.list_joints` | read | 列出文档级**节点（joint）**：每个节点的 **joint id** + 坐标 + 引用它的对象（构件 / 连接、刚性连接 master/slave、编组成员、节点荷载… | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[geometry-move](geometry-move.md)、[members-sections-materials](members-sections-materials.md)、[loads-cases-combinations](loads-cases-combinations.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md)、[groups-stages](groups-stages.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.list_loads` | read | 列出当前文档的全部荷载样式与每条荷载（patternId + loadIndex + 荷载内容） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[loads-cases-combinations](loads-cases-combinations.md) |
| `struct.move_joint` | reversible | 移动一个**节点（joint）**：joint 是 v9 文档实体、有持久 id；移动它会让所有引用它的对象（构件节点 / 连接 Link、刚性连接、编组节点成员）**一起*… | [overview](overview.md)、[geometry-move](geometry-move.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.translate_members` | reversible | 平移构件：**整体平移用这个**（例如"整个模型向上移动 1 m"） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[geometry-move](geometry-move.md) |
| `struct.rotate_members` | reversible | 绕任意轴**旋转**构件（整根刚性旋转：长度不变、截面方位角 beta 不变） | [overview](overview.md)、[geometry-move](geometry-move.md) |
| `struct.copy_members` | reversible | **复制**构件：生成新 id 的副本，**原件不动**（要移动原件请用 struct.translate_members） | [geometry-move](geometry-move.md) |
| `struct.array_members` | reversible | **阵列**构件：按线性方向或圆形角度生成 count 份**新 id** 副本（原件不动） | [geometry-move](geometry-move.md) |
| `struct.mirror_copy` | reversible | **镜像复制**：按平面反射生成**新 id** 副本，**原件不动**（镜像只作为复制方式；不做原地镜像——要移动原件请用 struct.translate_members） | [geometry-move](geometry-move.md) |
| `struct.update_member` | reversible | 修改**单个构件**（补丁语义）：截面 / 材料 / 名称 / 方位角 / 端部释放 / 细分段数 / 面行为 | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[geometry-move](geometry-move.md)、[members-sections-materials](members-sections-materials.md) |
| `struct.update_members` | reversible | 把**同一个补丁**批量应用到多个构件（ids + 同一 member 补丁） | [overview](overview.md)、[geometry-move](geometry-move.md)、[members-sections-materials](members-sections-materials.md) |
| `struct.update_surface_member` | reversible | 修改一个**面构件**（补丁语义）：面截面 / 材料 / 名称 / 角点 / 面刚度行为；只给要改的字段，缺键保持原值 | [members-sections-materials](members-sections-materials.md) |
| `struct.delete_members` | reversible | 按 id 批量删除构件 | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md) |
| `struct.add_member` | reversible | 新建一根**框架构件**：两个端点坐标 + 截面 id + 材料 id（可选名称 / beta / 释放 / 细分 / 面行为按 store 支持） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md) |
| `struct.add_surface_member` | reversible | 新建一个**面构件**：3 个角点（三角面）或 4 个角点（四角面）+ 面截面 id（可选名称 / 面刚度行为） | [modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md) |
| `struct.add_solid_member` | reversible | 新建一个**体块构件**：4 个 joint（tet4 四面体）或 8 个 joint（hex8 六面体）+ 体块截面 id（可选名称） | [modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md) |
| `struct.add_cable_member` | reversible | 新建一根**索构件**：恰好 2 个 joint + 索截面 id + 可选 prestrain（ε0，负 = 预张） | [modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md) |
| `struct.add_joint` | reversible | 新建一个**节点（joint）**：坐标 + 后续可从它画构件 / 建 Link；返回持久的 **joint id** | [modeling-workflow](modeling-workflow.md)、[geometry-move](geometry-move.md)、[members-sections-materials](members-sections-materials.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md)、[groups-stages](groups-stages.md) |
| `struct.delete_joint` | reversible | 删除一个节点（joint，按 joint id） | [overview](overview.md)、[geometry-move](geometry-move.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.delete_joints` | reversible | 按 id **批量删除节点**（joint） | [overview](overview.md)、[geometry-move](geometry-move.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.set_joint_support` | reversible | 设置或移除**节点上的支座属性**（ADR-0057：支座不是独立实体，没有支座 id，也不再能用"构件 + 端部"表达） | [modeling-workflow](modeling-workflow.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.set_joint_csys` | reversible | 设置或清除**节点的局部坐标系**（ADR-0057）：csys 的 x / y / z 三行是局部轴在全局中的**方向余弦**，必须是右手单位正交基 | [modeling-workflow](modeling-workflow.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.set_joint_mass` | reversible | 设置或清除**节点的附加集中质量**（`Joint.mass`）：节点属性，与支座 / 弹簧并列，不再属于质量源 | [modeling-workflow](modeling-workflow.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.rename_joint` | reversible | 设置或清除一个**节点的显示名称**（按 joint id）：名称只用于显示与溯源，不参与计算、不影响任何引用，因此**不让结果过期**（这点与 set_joint_supp… | [supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.join_joints` | reversible | 把 **source 节点合并进 target 节点**（保留 target 的 id 与坐标，source 删除）：所有对 source 的引用（构件端点 / 内部连接点、… | [geometry-move](geometry-move.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.split_joint` | reversible | 把一个**共享节点拆成两个同坐标、不同身份**的节点（按 joint id）：用于"两个重合端点必须分开建模"（零长度 Link、只在一侧加支座 / 局部系、解除刚性连接带来… | [supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.add_link` | reversible | 新建一条 **Link（连接）**：给 **joint id** 与 linkPropertyId（引用 Link 属性库）或 6 个**全局坐标**兼容对角刚度 stiff… | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.update_link` | reversible | **补丁式**修改一条 Link：只给要改的字段（name / joints / stiffness / linkPropertyId / beta / linkAxes /… | [supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.delete_link` | reversible | 按 id 删除一条 Link | [supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.add_rigid_link` | reversible | 新建一条**刚性连接（两点 MPC）**：masterJoint / slaveJoint 是 **joint id**，slave 自由度 = master 同名自由度 | [modeling-workflow](modeling-workflow.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.update_rigid_link` | reversible | **补丁式**修改一条刚性连接：只给要改的字段（name / masterJoint / slaveJoint / dofs），省略的键保持原值；要清除名称用 clear:[… | [supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.delete_rigid_link` | reversible | 按 id 删除一条刚性连接 | [supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.add_load` | reversible | 在指定荷载样式末尾**追加一条荷载**（nodal / line / surface / temperature / strain / displacement 六种 Loa… | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[loads-cases-combinations](loads-cases-combinations.md) |
| `struct.update_load` | reversible | 修改一条既有荷载（补丁语义）：只给要改的字段，缺键保持原值；用 clear 删除可选字段（例如 clear:["transfer"] 清回旧文档默认） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[loads-cases-combinations](loads-cases-combinations.md) |
| `struct.add_span_point_load` | reversible | 在框架构件**跨内**施加集中力：位置在构件上一按比例 a/L（0–1，i→j）给出 | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[loads-cases-combinations](loads-cases-combinations.md) |
| `struct.remove_load` | reversible | 按「样式 id + 数组下标」删除一条荷载 | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[loads-cases-combinations](loads-cases-combinations.md) |
| `struct.undo` | reversible | 撤销**应用内历史**的最近一步（与 Ctrl+Z 是同一份服务端历史，不是另一套栈） | [overview](overview.md)、[geometry-move](geometry-move.md)、[loads-cases-combinations](loads-cases-combinations.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md)、[analysis-results](analysis-results.md)、[groups-stages](groups-stages.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.redo` | reversible | 重做**应用内历史**的最近一步（与 Ctrl+Y / Ctrl+Shift+Z 是同一份服务端历史） | [overview](overview.md)、[geometry-move](geometry-move.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.list_definitions` | read | 列出文档里的**定义**（v9）：材料（elastic.E kPa / density kN/m³ / design 强度）、框架截面（parts 组合 + 组合类型）、面截… | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md)、[loads-cases-combinations](loads-cases-combinations.md)、[analysis-results](analysis-results.md) |
| `struct.add_material` | reversible | 新建一条**材料定义**（v9：材料是独立对象，E 用 kPa、density 用 kN/m³、强度用 kPa） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md) |
| `struct.update_material` | reversible | 修改一条**材料定义**（补丁语义：只给要改的字段，缺键保持原值；可选物理量用 clear 清空） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md) |
| `struct.delete_material` | reversible | 删除一条**材料定义** | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md) |
| `struct.add_section` | reversible | 新建一条**截面定义**（v9：截面 = parts 组合，材料在 part 里） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md) |
| `struct.update_section` | reversible | 修改一条**截面定义**（补丁语义：只给要改的字段） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md) |
| `struct.delete_section` | reversible | 删除一条**截面定义** | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md) |
| `struct.add_load_pattern` | reversible | 新建一条**荷载样式**（荷载的容器：dead/live/wind/… + 自重系数 + 荷载数组） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[loads-cases-combinations](loads-cases-combinations.md) |
| `struct.update_load_pattern` | reversible | 修改一条**荷载样式**（补丁语义：只给要改的字段，缺键保持原值） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[loads-cases-combinations](loads-cases-combinations.md) |
| `struct.delete_load_pattern` | reversible | 删除一条**荷载样式** | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[loads-cases-combinations](loads-cases-combinations.md) |
| `struct.add_load_case` | reversible | 新建一条**荷载工况**（按名字识别，没有实体 id；名字是结果 / 组合 / 依赖图的键，必须唯一） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[loads-cases-combinations](loads-cases-combinations.md)、[analysis-results](analysis-results.md) |
| `struct.update_load_case` | reversible | 修改一条**荷载工况**（补丁语义：缺键保持原值；给 loads / spec 时是完整替换） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[loads-cases-combinations](loads-cases-combinations.md) |
| `struct.delete_load_case` | reversible | 删除一条**荷载工况** | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[loads-cases-combinations](loads-cases-combinations.md) |
| `struct.add_combination` | reversible | 新建一条**荷载组合**（按名字识别；工况引用与系数在写入前校验） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[loads-cases-combinations](loads-cases-combinations.md)、[analysis-results](analysis-results.md) |
| `struct.update_combination` | reversible | 修改一条**荷载组合**（补丁语义：缺键保持原值；给 factors 时是完整替换） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[loads-cases-combinations](loads-cases-combinations.md) |
| `struct.delete_combination` | reversible | 删除一条**荷载组合**（没有别的实体引用组合，因此无删除守卫） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[loads-cases-combinations](loads-cases-combinations.md) |
| `struct.generate_combinations` | reversible | 用已登记的组合生成器（规范插件提供，如 gb50068-auto）按当前文档自动生成**荷载组合**并写入（一次可撤销编辑：整个生成只占 1 步历史） | [loads-cases-combinations](loads-cases-combinations.md) |
| `struct.list_response_spectra` | read | 列出文档的**命名反应谱库**：id / 名称 / 单位 / 阻尼 / 点列，以及被哪些反应谱工况引用 | [loads-cases-combinations](loads-cases-combinations.md) |
| `struct.add_response_spectrum` | reversible | 新建一条**命名反应谱**，返回 id | [loads-cases-combinations](loads-cases-combinations.md) |
| `struct.update_response_spectrum` | reversible | 修改一条命名反应谱（补丁语义：缺键保持原值；给 points 时是**完整替换**） | [loads-cases-combinations](loads-cases-combinations.md) |
| `struct.delete_response_spectrum` | reversible | 删除一条命名反应谱 | [loads-cases-combinations](loads-cases-combinations.md) |
| `struct.list_link_properties` | read | 列出文档里的 **Link 属性库**（v10 / ADR-0100）：id / name / type / directions / 质量 / 耦合矩阵等 | [supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.add_link_property` | reversible | 新建一条 **Link 属性**（v10：Link 的刚度 / 阻尼 / 非线性本构定义） | [supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.update_link_property` | reversible | **补丁式**修改一条 Link 属性：linkProperty 里只给要改的顶层字段（省略的键保持原值）；directions 若给出会整体替换（请给完整的 6 自由度映射） | [supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.delete_link_property` | reversible | 删除一条 **Link 属性** | [supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.list_groups` | read | 列出当前文档的**显式编组**（id / 名称 / membership / 父组 / 三类成员计数与节点成员 joint id）与**施工阶段计划**（每条 staged-… | [groups-stages](groups-stages.md) |
| `struct.add_group` | reversible | 新建一个**显式编组**（membership: explicit，用户显式选择集） | [groups-stages](groups-stages.md) |
| `struct.update_group` | reversible | **补丁式**修改一个显式编组：只给要改的键（name / kind / parentId / order / attributes / jointIds） | [groups-stages](groups-stages.md) |
| `struct.delete_group` | reversible | 删除一个显式编组 | [groups-stages](groups-stages.md) |
| `struct.assign_group` | reversible | 把构件 / 连接 / 节点引用加入（mode=add）或移出（mode=remove）一个**显式编组** | [groups-stages](groups-stages.md) |
| `struct.add_stage` | reversible | 在施工阶段序列末尾新增一个阶段（施工顺序 = 数组顺序） | [groups-stages](groups-stages.md) |
| `struct.update_stage` | reversible | **补丁式**修改一个施工阶段：name / activates / deactivates / activateGroups / deactivateGroups / lo… | [groups-stages](groups-stages.md) |
| `struct.delete_stage` | reversible | 按 stageName 删除一个施工阶段（一条命令 = 一步撤销） | [groups-stages](groups-stages.md) |
| `struct.save` | irreversible | 把**当前打开的项目**写回它在磁盘上的 project.json（与界面「保存」同一套原子写：同目录临时文件 + rename；只覆盖该项目自己的 project.json… | [overview](overview.md)、[import-export](import-export.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.open` | irreversible | 打开一个工作区项目并把它交给结构工作台（与界面打开工作区**同一条链**：读文档 → 版本门 → 宽松打开 editable → 登记归属） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[import-export](import-export.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.create_workspace` | irreversible | 在**工作区根目录**下新建一个磁盘项目：创建一个子目录并写入空白 project.json（与界面「文件 → 新建项目」同一实现） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[import-export](import-export.md) |
| `struct.export_results` | irreversible | 把**当前求解结果**导出成 CSV（与「文件 → 导出结果」同一份格式化：BOM + CRLF + 12 位有效数字） | [overview](overview.md)、[analysis-results](analysis-results.md)、[import-export](import-export.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.export_model` | irreversible | 把**当前模型**导出成 CSV（与「文件 → 导出模型表」同一份格式化：位置 / 构件 / 荷载三张表；编号与结果表一一对应） | [overview](overview.md)、[analysis-results](analysis-results.md)、[import-export](import-export.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.set_model_lock` | irreversible | **锁定**当前模型（与界面「模型 → 锁定模型」、`POST /api/struct/lock {"locked":true}` 同一把锁）：锁定后所有改文档入口被拒（构件… | [overview](overview.md)、[analysis-results](analysis-results.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.unlock_model` | irreversible | **解锁**当前模型（与界面「模型 → 解锁模型」同一条语义，`POST /api/struct/lock {"locked":false}`）：有**可用结果**时先删除全… | [overview](overview.md)、[analysis-results](analysis-results.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `help.list` | read | 列出可用的 AI 工具使用手册主题（id / 标题 / 一句话） | [overview](overview.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `help.get` | read | 读取一篇 AI 工具使用手册（markdown）：何时用哪个工具、怎么组合、坑在哪、失败怎么修 | [overview](overview.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `cad.get_state` | read | 读取当前几何文档摘要：版本、单位、对象总数与各类型计数、图层、当前选中 id、撤销历史、文档级元数据提示（hasDocumentUserData） | [cad-geometry](cad-geometry.md)、[cad-2d](cad-2d.md)、[metrics-analysis](metrics-analysis.md)、[arch-mass](arch-mass.md) |
| `cad.list_objects` | read | 列出当前文档里的几何对象摘要（id/kind/layerId/名称），可按 kind 过滤（如 point/line/circle/extrude-surface） | [cad-geometry](cad-geometry.md)、[cad-mesh](cad-mesh.md)、[cad-sdf](cad-sdf.md)、[site-planning](site-planning.md)、[metrics-analysis](metrics-analysis.md)、[arch-mass](arch-mass.md) |
| `cad.create_point` | reversible | 按坐标创建一个点对象（单位米） | [cad-geometry](cad-geometry.md) |
| `cad.create_line` | reversible | 创建直线：start/end 都传 [x,y,z] 时同时创建两个端点；都传已有点 id 时只建线 | [cad-geometry](cad-geometry.md)、[cad-2d](cad-2d.md) |
| `cad.create_circle` | reversible | 创建圆：圆心坐标 + 半径（米）；normal 缺省 [0,0,1] | [cad-geometry](cad-geometry.md) |
| `cad.create_spline` | reversible | 过拟合点创建样条：fitPoints 是 [[x,y,z], ...] 坐标数组，closed 表示首尾闭合 | [cad-geometry](cad-geometry.md) |
| `cad.create_annotation` | reversible | 创建一条三维标注（P216 文档层）：`kind=linear-dimension` 用 `start`/`end`（坐标或点 id）+ 可选 `offset`（米制位移，缺… | [cad-geometry](cad-geometry.md) |
| `cad.create_extrude_surface` | reversible | 把闭合轮廓曲线沿 vector 拉伸成曲面 | [cad-geometry](cad-geometry.md) |
| `cad.delete_objects` | irreversible | 删除多个几何对象（不可撤销：调用前必须由用户确认） | [cad-geometry](cad-geometry.md) |
| `cad.run_script` | reversible | 执行一段脚本事务（create/update/delete），整段原子写入且只产生一条 undo；后一个动作能看到前一个动作的结果 | [cad-geometry](cad-geometry.md) |
| `cad.get_selection` | read | 读取用户当前选中的几何对象（id 与摘要） | [cad-geometry](cad-geometry.md) |
| `cad.create_arc` | reversible | 创建三点弧 | [cad-geometry](cad-geometry.md) |
| `cad.create_ellipse` | reversible | 创建椭圆 | [cad-geometry](cad-geometry.md) |
| `cad.offset_curve` | reversible | 偏移圆/弧/椭圆（含它们的修剪/偏移结果）：distance 单位米，正 = 外扩、负 = 内缩，不能为 0；样条/直线/折线没有内核偏移，直接拒绝 | [cad-geometry](cad-geometry.md) |
| `cad.trim_curve` | reversible | 按归一化参数 start/end（0..1，start < end）修剪曲线，创建一条 trimmed-curve；源曲线不被修改 | [cad-geometry](cad-geometry.md) |
| `cad.split_curve` | reversible | 按内部分割点 parameters（(0,1) 开区间，可乱序，自动升序去重）把曲线切成 N+1 段 trimmed-curve；批量一条 undo，返回全部分段 id | [cad-geometry](cad-geometry.md) |
| `cad.join_curves` | reversible | 把 ≥2 条直线/多段线按端点容差（≤1e-6 m）连成一条 polyline；分叉/断口/闭合多段线带原因拒绝 | [cad-geometry](cad-geometry.md) |
| `cad.project_point` | reversible | 把点投影到曲线（圆/弧/椭圆/样条及其修剪/偏移结果）上的最近点 | [cad-geometry](cad-geometry.md) |
| `cad.intersect_curves` | reversible | 求两条曲线（圆/弧/椭圆/样条及其修剪/偏移结果）的交点，坐标按 1e-6 去重后批量建点，返回 ids 与坐标；没有交点时不写文档 | [cad-geometry](cad-geometry.md) |
| `cad.self_intersect_curve` | read | 检测一条曲线（圆/弧/椭圆/样条/NURBS 及其修剪/偏移结果）与自身的交点，返回 points（坐标 + 两处参数 + transverse）与 warnings（相切/… | [cad-geometry](cad-geometry.md) |
| `cad.move_objects` | reversible | 按 delta [dx,dy,dz]（米）移动指定对象；对象引用的点一起移动 | [cad-geometry](cad-geometry.md) |
| `cad.rotate_objects` | reversible | 绕世界 Z 轴旋转指定对象，angle 单位度；center 缺省为对象包围盒中心 | [cad-geometry](cad-geometry.md) |
| `cad.scale_objects` | reversible | 以 center（缺省为对象包围盒中心）为中心等比缩放指定对象，scale 必须 > 0 | [cad-geometry](cad-geometry.md) |
| `cad.copy_objects` | reversible | 复制指定对象并偏移 delta [dx,dy,dz]（米）；被引用的点和 trimmed/offset 来源链一起复制 | [cad-geometry](cad-geometry.md) |
| `cad.update_objects` | reversible | 批量修改对象属性（补丁语义）：name / style{color,visible,locked} / userStrings / userData / text | [cad-geometry](cad-geometry.md)、[cad-2d](cad-2d.md) |
| `cad.hide_objects` | reversible | 隐藏对象：把 ids（省略 = 当前选中）的 style.visible 写成 false | [cad-geometry](cad-geometry.md)、[cad-2d](cad-2d.md) |
| `cad.isolate_objects` | reversible | 隔离：只让 ids（省略 = 当前选中）可见，其余对象的 style.visible 全部写成 false | [cad-geometry](cad-geometry.md)、[cad-2d](cad-2d.md) |
| `cad.show_all` | reversible | 把所有 style.visible=false 的对象恢复为 visible=true（持久化文档数据；一次批量 = 一条 undo） | [cad-geometry](cad-geometry.md)、[cad-2d](cad-2d.md) |
| `cad.update_document` | reversible | 写文档级元数据（不是对象级）：userStrings / userData | [cad-geometry](cad-geometry.md) |
| `cad.list_layers` | read | 列出全部图层：id、名称、颜色、可见/锁定、对象数、是否当前层，以及当前图层 id | [cad-geometry](cad-geometry.md) |
| `cad.create_layer` | reversible | 新建图层（name 必填，可带 color/visible/locked） | [cad-geometry](cad-geometry.md)、[cad-2d](cad-2d.md) |
| `cad.update_layer` | reversible | 修改图层字段：patch 只接受 name/color/visible/locked 中的项（至少一项） | [cad-geometry](cad-geometry.md) |
| `cad.set_current_layer` | reversible | 把指定图层设为当前图层；之后新建的对象进入该层 | [cad-geometry](cad-geometry.md)、[cad-2d](cad-2d.md) |
| `cad.assign_layer` | reversible | 把一批对象移到指定图层，一次批量写入、一条 undo | [cad-geometry](cad-geometry.md) |
| `cad.delete_layer` | reversible | 删除图层（可 undo，与删除对象不同） | [cad-geometry](cad-geometry.md) |
| `cad.select_objects` | reversible | 把指定对象设为当前选择（只改选择、不改文档、不入 undo） | [cad-geometry](cad-geometry.md) |
| `cad.create_planar_surface` | reversible | 创建平面面：boundaries 给闭合平面曲线 id（首条外边界），或给 origin/u/v 三点坐标（自动生成闭合折线） | [cad-geometry](cad-geometry.md) |
| `cad.create_revolve_surface` | reversible | 把闭合轮廓曲线绕轴旋转成曲面 | [cad-geometry](cad-geometry.md) |
| `cad.create_loft_surface` | reversible | 由 ≥2 个等点数闭合截面放样成曲面：sections 是闭合曲线 id 数组，或旧点 id 矩阵（每截面 ≥3 点、各截面点数一致） | [cad-geometry](cad-geometry.md) |
| `cad.create_sweep_surface` | reversible | 闭合轮廓曲线沿路径曲线扫掠成曲面：profile/rail 给曲线 id（rail 是 v4 字段名，path 是旧别名），也接受旧点 id 数组 | [cad-geometry](cad-geometry.md) |
| `cad.create_patch_surface` | reversible | 由恰好 4 条边界曲线补面：boundaries 给 4 条曲线 id，也接受旧点 id 矩阵（每条 ≥2 点） | [cad-geometry](cad-geometry.md) |
| `cad.create_nurbs_surface` | reversible | 创建**文档级** NURBS 曲面（可保存/重开/撤销）：poles 是 [x,y,z] 的二维网格（poles[u][v]，至少 2×2），degreeU/degreeV… | [cad-geometry](cad-geometry.md) |
| `cad.edit_surface_poles` | reversible | 移动 1 张文档级 NURBS 曲面的极点：moves 每项 {u, v, point}（u/v 是 0 基下标，point 是 [x,y,z] 米）；整批只产生一条 und… | [cad-geometry](cad-geometry.md) |
| `cad.sew_surfaces` | reversible | 把 ≥2 个文档曲面缝成 B-rep 结果：先把每个曲面 ensure 成内核 surface-N，再 POST /brep/sew，结果登记进 B-rep 结果列表（bre… | [cad-geometry](cad-geometry.md) |
| `cad.trim_surface` | reversible | 按当前工作平面（法向/原点）沿法向偏移 offset 后修剪一个曲面，keepSide 选择保留正/反一侧；结果登记进 B-rep 结果列表（brep-N）并在视口显示 | [cad-geometry](cad-geometry.md) |
| `cad.join_surfaces` | reversible | 把 ≥2 个曲面写成 joined-surface 文档对象：sources 记录来源曲面，删除保护仍生效；写文档前先用内核预览同一条重建链，失败零写入 | [cad-geometry](cad-geometry.md) |
| `cad.trim_surface_by_curve` | reversible | 用 ≥1 条闭合边界曲线（圆/椭圆/闭合多段线/闭合样条，必须共面）修剪 1 个曲面，写成 trimmed-surface 文档对象（记录 source/cutters 历史… | [cad-geometry](cad-geometry.md) |
| `cad.untrim_surface` | reversible | 删除一个 trimmed-surface 的修剪历史并恢复来源曲面：只删除修剪面对象本身，来源曲面从未被修改、原样保留 | [cad-geometry](cad-geometry.md) |
| `cad.offset_surface` | reversible | 沿法向把 1 个曲面或多重曲面偏移 distance，写成 offset-surface 文档对象（source/distance 历史）；正距离沿源法向、负距离反向，不能为… | [cad-geometry](cad-geometry.md) |
| `cad.shell_surface` | reversible | 把 1 个面/壳（或多重曲面）按壁厚加厚成实体，写成 shell-surface 文档对象（source/thickness 历史）；thickness 必须 > 0 | [cad-geometry](cad-geometry.md) |
| `cad.network_surface` | reversible | 用 2–4 条开放曲线建 B 样条面，写成 polysurface 文档对象：2 条按截面放样、3–4 条按闭环 Coons 填充（native sidecar 的 Geom… | [cad-geometry](cad-geometry.md) |
| `cad.match_surface` | reversible | 把 1 个非有理 NURBS 控制网面（sourceId）的边界按 G0/G1/G2 精确匹配到另一个 NURBS 面（targetId）的边界 | [cad-geometry](cad-geometry.md) |
| `cad.fillet_polysurface_edges` | reversible | 对 1 个多重曲面选中的边倒圆角：edgeIndices 是 0 基边号（见 cad.get_polysurface），radius 单位米、必须 > 0；原生 sideca… | [cad-geometry](cad-geometry.md) |
| `cad.blend_polysurface_edges` | reversible | 对 1 个多重曲面选中的边做边混接（BlendEdge）：continuity G1/G2 映射为原生 BRepFilletAPI_MakeFillet 的曲面内部连续性（G… | [cad-geometry](cad-geometry.md) |
| `cad.blend_polysurface_surfaces` | reversible | 在同一个多重曲面的同一个自由边界环上选 2 条开放边界边，用原生 BRepOffsetAPI_MakeFilling 生成过渡面：continuity G0/G1（G2 明确… | [cad-geometry](cad-geometry.md) |
| `cad.untrim_surface_face` | reversible | 对 1 个多重曲面的 1 张面做 Untrim：原生 sidecar 取该面底层 B 样条曲面，按自然参数域重建未修剪面并替换，其它面/逐面颜色不变；写回同一个对象（一条 u… | [cad-geometry](cad-geometry.md) |
| `cad.fillet_body` | reversible | 对实体全部边倒圆角（内核 v1 不支持单边选择） | [cad-geometry](cad-geometry.md)、[cad-sdf](cad-sdf.md) |
| `cad.chamfer_body` | reversible | 对实体全部边倒角（内核 v1 不支持单边选择） | [cad-geometry](cad-geometry.md) |
| `cad.shell_body` | reversible | 按壁厚抽壳 | [cad-geometry](cad-geometry.md) |
| `cad.offset_body` | reversible | 把实体表面沿法向偏移出新的 B-rep 结果 | [cad-geometry](cad-geometry.md) |
| `cad.thicken_body` | reversible | 按厚度把实体加厚为 B-rep 结果 | [cad-geometry](cad-geometry.md) |
| `cad.section_bodies` | reversible | 求两个实体的截面/交线（纯边结果） | [cad-geometry](cad-geometry.md) |
| `cad.list_bodies` | read | 列出 3D 实体会话里的实体（bodyId、体积/质量/面数/三角形数）与当前选中实体 | [cad-geometry](cad-geometry.md) |
| `cad.get_polysurface` | read | 读取一个多重曲面的持久化摘要：面积、valid、是否实体、面数与逐面面积、边数与逐边相邻面号（0 基），以及 sources/editHistory/bounds | [cad-geometry](cad-geometry.md) |
| `cad.capture_polysurface` | reversible | 把 ≥1 个曲面（含 Join/修剪历史面）的精确 B-Rep、face/edge 拓扑与显示网格存成 polysurface 文档对象；多张曲面先用 Join 同一条重建链… | [cad-geometry](cad-geometry.md) |
| `cad.extract_polysurface_faces` | reversible | 把多重曲面选中的面逐一提取成新的 polysurface 文档对象（每张面一个对象，Rhino ExtractSrf 语义）；来源对象保留，新对象 sources 记录它 | [cad-geometry](cad-geometry.md) |
| `cad.explode_polysurface` | reversible | 把 ≥1 个多重曲面按面炸开成多个 polysurface 对象，并在同一事务里删除原对象；结果用 editHistory 记录 explode 溯源（sources 为空，… | [cad-geometry](cad-geometry.md) |
| `cad.split_polysurface` | reversible | 把 1 个多重曲面沿面或边拆成多个 polysurface：faceIndices = 选中面一块/其余一块（给全部面等于没分割，拒绝）；edgeIndices = 把选中边… | [cad-geometry](cad-geometry.md) |
| `cad.rebuild_polysurface` | reversible | 用内核重新捕获 1 个多重曲面的 B-Rep/拓扑/网格并写回同一个对象（面级编辑后刷新）；保留样式/逐面颜色/溯源，面数变化会如实报告 | [cad-geometry](cad-geometry.md) |
| `cad.list_blocks` | read | 列出当前文档的块定义（id/名称/对象数/被实例引用数）与块实例（id/definitionId/insert/rotation/scale），以及当前是否正在编辑某个定义 | [cad-geometry](cad-geometry.md) |
| `cad.create_block` | reversible | 由 ≥1 个模型空间对象创建块定义并命名 | [cad-geometry](cad-geometry.md) |
| `cad.insert_block` | reversible | 在文档里插入一个块实例：definitionId 必须是已存在的 block-definition（见 cad.list_blocks），insert 是插入点 [x,y,z… | [cad-geometry](cad-geometry.md) |
| `cad.explode_block` | reversible | 把一个块实例炸开成展开后的普通几何对象，并删除实例；整批一条 undo | [cad-geometry](cad-geometry.md) |
| `cad.open_block_definition` | reversible | 进入块定义编辑模式：文档切换为该定义的局部几何（提升为顶层对象），供后续编辑；此时不能用普通写工具改真实文档，需 cad.save_block_edit 保存或 cad.ca… | [cad-geometry](cad-geometry.md) |
| `cad.save_block_edit` | reversible | 把块编辑模式下的局部几何写回定义（可选同时改名），回到真实文档；写回属于真实文档的一次 undo（标签「编辑块定义」） | [cad-geometry](cad-geometry.md)、[cad-2d](cad-2d.md) |
| `cad.cancel_block_edit` | reversible | 丢弃块编辑模式下的改动并回到真实文档；不产生 undo | [cad-geometry](cad-geometry.md)、[cad-2d](cad-2d.md) |
| `cad.mesh_measure` | read | 测量一个文档网格：体积、面积、三角数、是否流形（内核测量，只读、不写文档） | [cad-mesh](cad-mesh.md)、[cad-sdf](cad-sdf.md) |
| `cad.mesh_boolean` | reversible | 对两个文档网格做并集/差集/交集（a − b 指 idA − idB），结果写入文档为一个**新网格**对象，两个源对象保留；一条 undo | [cad-mesh](cad-mesh.md) |
| `cad.mesh_simplify` | reversible | 按比例减面并**更新原网格对象**（id/图层/名称保留），一条 undo | [cad-mesh](cad-mesh.md) |
| `cad.mesh_repair` | reversible | 修复网格（焊接重复顶点、去退化三角、统一朝向）并更新原对象；几何真的变了才写文档（一条 undo），没变就只回统计 | [cad-mesh](cad-mesh.md)、[cad-sdf](cad-sdf.md) |
| `cad.mesh_remesh` | reversible | 各向同性重网格并更新原对象（一条 undo） | [cad-mesh](cad-mesh.md) |
| `cad.mesh_quadremesh` | reversible | 按目标边长做 quad-dominant 重网格并**更新原对象**（一条 undo），保留 3–6 边面与四边拓扑元数据 | [cad-mesh](cad-mesh.md) |
| `cad.mesh_export` | reversible | 把一个文档网格导出为 OBJ/STL/PLY 并触发浏览器下载；只回 {filename, bytes}，不把文件字节放进上下文 | [cad-mesh](cad-mesh.md) |
| `cad.mesh_import` | reversible | 把 OBJ/STL/PLY 文件（base64，解码后 ≤ 8 MB）导入为**新的文档网格**对象，一条 undo；源文件不在服务端留存 | [cad-mesh](cad-mesh.md) |
| `cad.mesh_weld` | reversible | 焊接网格里的重合/近重合顶点并**更新原对象**（id/图层/名称保留），一条 undo | [cad-mesh](cad-mesh.md) |
| `cad.mesh_unweld` | reversible | 把共享顶点拆开（按法向夹角或按指定边），**更新原对象**，一条 undo | [cad-mesh](cad-mesh.md) |
| `cad.mesh_cleanup` | reversible | 清理网格的退化三角、重复三角、孤立顶点并统一朝向，**更新原对象**，一条 undo | [cad-mesh](cad-mesh.md) |
| `cad.mesh_normals` | reversible | 统一网格三角朝向（unify）或整体翻转（flip），**更新原对象**，一条 undo | [cad-mesh](cad-mesh.md) |
| `cad.mesh_fill_holes` | reversible | 填补网格上的小洞（按边界环三角化），**更新原对象**，一条 undo | [cad-mesh](cad-mesh.md) |
| `cad.mesh_smooth` | reversible | 对网格做拉普拉斯/陶宾平滑，**更新原对象**，一条 undo | [cad-mesh](cad-mesh.md) |
| `cad.mesh_split` | reversible | 用平面把一个网格切成两半：原对象被**两个新网格**替换（正/负侧各一个），一条 undo | [cad-mesh](cad-mesh.md) |
| `cad.mesh_trim` | reversible | 按平面或闭合边界修剪网格，**更新原对象**，一条 undo | [cad-mesh](cad-mesh.md) |
| `cad.mesh_join` | reversible | 把多个网格焊接成一份：**全部输入被一个新网格替换**，一条 undo | [cad-mesh](cad-mesh.md) |
| `cad.mesh_extract_edges` | reversible | 把网格的边界边/特征边提取成**文档多段线**，一条 undo；网格本身不动 | [cad-mesh](cad-mesh.md) |
| `cad.mesh_boundary` | read | 只读：报告网格的边界边数/边界环数，并回前 12 条边下标与各环顶点数（超过 12 条标 truncated） | [cad-mesh](cad-mesh.md) |
| `cad.mesh_curvature` | read | 只读：用内核算离散高斯/平均曲率，回 min/max/mean 与边界/内部顶点数（单位 1/m² 或 1/m） | [cad-mesh](cad-mesh.md) |
| `cad.mesh_draft` | read | 只读：按指定拉拔方向算每个面的拔模角，回 min/max/mean 与倒扣/竖直/水平/退化面数 | [cad-mesh](cad-mesh.md) |
| `cad.mesh_stats` | read | 只读：回网格的顶点/三角/边数、边界/非流形边数、面积、体积（含符号）、包围盒、面积质心、质量属性（质心/惯性矩/水密） | [cad-mesh](cad-mesh.md)、[cad-sdf](cad-sdf.md) |
| `cad.mesh_analysis` | read | 只读：统计网格的边界边与非流形边数量（两者都回） | [cad-mesh](cad-mesh.md) |
| `cad.mesh_poly_info` | read | 只读：返回文档网格的多边形面数、四边/n-gon/三角面统计、多边形真边数、折痕法向标志、triCacheHash 及多边形能力摘要（AI 可读面表摘要） | [cad-mesh](cad-mesh.md) |
| `cad.mesh_extrude_face` | reversible | 对多边形网格的指定面列表沿平均法向（distance）或给定向量（vector）挤出并生成四边侧壁，保留选区内部共享边，一条 undo | [cad-mesh](cad-mesh.md) |
| `cad.mesh_merge_faces` | reversible | 在同一多边形网格上将至少 2 个连通流形面合并为一个单一多边形面（自动拒绝非连通或产生内洞的合并），一条 undo | [cad-mesh](cad-mesh.md) |
| `cad.mesh_explode` | reversible | 将一个多边形网格按连通壳/未焊合折痕（byFaces=false，缺省）或逐个多边形面（byFaces=true）拆分为多个独立网格对象并替换原对象，一条 undo | [cad-mesh](cad-mesh.md) |
| `cad.mesh_split_face` | reversible | 沿给定两顶点（vertices: [u,v]）或平面（plane: {origin, normal}）劈分单个多边形面，并在必要时升边剖分相邻面以保证零 T-junction… | [cad-mesh](cad-mesh.md) |
| `cad.mesh_loop_cut` | reversible | 从给定四边面邻接边 edge=[u,v] 出发沿对边追踪整条四边环并按 factor∈(0,1)（缺省 0.5）插入环切边，相邻非四边面自动退化收口，一条 undo | [cad-mesh](cad-mesh.md) |
| `cad.mesh_collapse_edge` | reversible | 坍缩网格上指定顶点对 edge=[u,v]，先验 Link Condition 与重面保护防止非流形，一条 undo | [cad-mesh](cad-mesh.md) |
| `cad.export_3dm` | reversible | 把当前几何文档导出为 model.3dm 并触发浏览器下载；返回 {filename, bytes, warnings} | [cad-geometry](cad-geometry.md) |
| `cad.import_3dm` | irreversible | 把 3dm 文件（base64，解码后 ≤ 8 MB）解析为几何文档并**整份替换当前文档**（旧文档与撤销历史都会丢失，不可撤销：调用前必须由用户确认） | [cad-geometry](cad-geometry.md) |
| `cad.export_dxf` | read | 把当前文档的曲线导出为 model.dxf 并触发浏览器下载；返回 {filename, bytes, skipped, notes} | [cad-geometry](cad-geometry.md) |
| `cad.import_dxf` | reversible | 把 .dxf 文件（base64，解码后 ≤ 8 MB）解析成曲线并**追加**到当前文档：LINE/LWPOLYLINE/POLYLINE/CIRCLE/ARC/SPLIN… | [cad-geometry](cad-geometry.md) |
| `cad.sdf_get_state` | read | 只读：列出当前页面 SDF 会话里的对象（id/名称/单行摘要/节点数/用到的 op）、选中对象、分辨率、求解范围、当前预览与最近一次转网格记录 | [cad-sdf](cad-sdf.md) |
| `cad.sdf_create_primitive` | reversible | 在当前页面 SDF 树里新建一个基元对象（不进文档、无 undo），返回对象 id 与摘要 | [cad-sdf](cad-sdf.md) |
| `cad.sdf_combine` | reversible | 用两个已有 SDF 对象生成一个新的组合对象（**源对象保留**；不进文档、无 undo） | [cad-sdf](cad-sdf.md) |
| `cad.sdf_transform` | reversible | 对指定 SDF 对象包一层变换（**替换该对象的根节点**，不新建对象；不进文档、无 undo） | [cad-sdf](cad-sdf.md) |
| `cad.sdf_set_resolution` | reversible | 设置转网格的目标最长轴 cell 数（64–256 的整数），会清掉旧预览（数值变了画面必须重算） | [cad-sdf](cad-sdf.md) |
| `cad.sdf_set_bounds` | reversible | 设置无界树（例如单独平面）的求解包围盒（米）；有限树仍用自动推导的内容包围盒 | [cad-sdf](cad-sdf.md) |
| `cad.sdf_select` | reversible | 把会话当前选中对象切换为指定 id（预览/转网格都作用于选中对象） | [cad-sdf](cad-sdf.md) |
| `cad.sdf_delete` | irreversible | 从当前页面 SDF 会话里删除一个对象 | [cad-sdf](cad-sdf.md) |
| `cad.sdf_preview` | read | 对当前选中（或给定 id）的 SDF 对象做 Dual Contouring 预览，返回顶点/三角/分辨率/cells/耗时；**近似网格，不是 B-rep** | [cad-sdf](cad-sdf.md) |
| `cad.sdf_to_mesh` | reversible | 把当前选中（或给定 id）的 SDF 对象转成**文档网格对象**：先按需复用/生成预览，再一次性写入文档（一条 undo，可撤销） | [cad-mesh](cad-mesh.md)、[cad-sdf](cad-sdf.md) |
| `cad.query_entities` | read | 按图层 / 种类 / 包围盒筛图元，分页返回 id、坐标与 hidden（对象级隐藏） | [cad-2d](cad-2d.md) |
| `cad.select` | reversible | 选中图元：按 ids 选，或按图层 / 种类筛，或 all 全选；additive 表示追加 | [cad-2d](cad-2d.md) |
| `cad.move` | reversible | 平移图元（相对位移，不新建对象） | [cad-2d](cad-2d.md) |
| `cad.copy` | reversible | 按位移复制图元（原对象保留） | [cad-2d](cad-2d.md) |
| `cad.rotate` | reversible | 绕基点旋转图元（原地旋转，不新建对象） | [cad-2d](cad-2d.md) |
| `cad.scale` | reversible | 以基点为心缩放图元（原地缩放） | [cad-2d](cad-2d.md) |
| `cad.mirror` | reversible | 以两点连线为轴生成**镜像副本**，原对象保留 | [cad-2d](cad-2d.md) |
| `cad.delete` | reversible | 删除图元（可撤销） | [cad-2d](cad-2d.md) |
| `cad.array_rect` | reversible | 矩形阵列：按行列与间距生成副本（原对象保留；第 1 行第 1 列就是原对象本身，所以副本数是 rows×cols−1） | [cad-2d](cad-2d.md) |
| `cad.array_polar` | reversible | 环形阵列：绕 (cx,cy) 均布生成副本（原对象保留） | [cad-2d](cad-2d.md) |
| `cad.undo` | reversible | 撤销一步 | [cad-geometry](cad-geometry.md)、[cad-2d](cad-2d.md) |
| `cad.redo` | reversible | 重做一步（撤销的反向操作） | [cad-2d](cad-2d.md) |
| `cad.fit_view` | reversible | 把所有可见图元缩放到视口里（相当于"缩放到全图"） | [cad-2d](cad-2d.md) |
| `cad.create_entities` | reversible | 按世界坐标创建图元：line=[x0,y0,x1,y1]；circle=[cx,cy,r]；arc=[cx,cy,r,起始弧度,结束弧度]；polyline=顶点序列；poi… | [cad-2d](cad-2d.md) |
| `cad.break` | reversible | 打断一个图元：给 at=[x,y] 在点处打断（含该点的那一段被切开）；给 between=[[x1,y1],[x2,y2]] 删掉两点之间的部分 | [cad-2d](cad-2d.md) |
| `cad.trim` | reversible | 修剪：删除 id 图元上包含 [x,y] 的那一段；边界默认取其余可见图元，也可用 boundaryIds 指定 | [cad-2d](cad-2d.md) |
| `cad.extend` | reversible | 延伸：把 id 图元靠近 [x,y] 的那一端延伸到最近的边界；边界规则同 cad.trim | [cad-2d](cad-2d.md) |
| `cad.fillet` | reversible | 两条线的圆角；半径取参数（0 = 只收角） | [cad-2d](cad-2d.md) |
| `cad.chamfer` | reversible | 两条线的倒角；距离取参数 | [cad-2d](cad-2d.md) |
| `cad.explode` | reversible | 把选中（或 ids 指定）的多段线炸成线段；返回生成的段数 | [cad-2d](cad-2d.md) |
| `cad.divide` | reversible | 定数等分：在 id 图元上按 segments 段放等分点 | [cad-2d](cad-2d.md) |
| `cad.measure` | reversible | 定距等分：在 id 图元上按 distance 放等分点 | [cad-2d](cad-2d.md) |
| `cad.intersections` | read | 求选中（或 ids 指定）图元两两之间的交点；只读，不改图 | [cad-2d](cad-2d.md) |
| `cad.break_at_intersections` | reversible | 在全部交点处打断（走 draft-geom 内核）；不给 ids 时处理可见图元，给了就只处理这些 | [cad-2d](cad-2d.md) |
| `cad.batch_trim` | reversible | 批量修剪：选中（或 ids）是目标，其余可见图元是边界；走 draft-geom 内核 | [cad-2d](cad-2d.md) |
| `cad.batch_extend` | reversible | 批量延伸：把选中（或 ids）图元的两端延伸到最近边界；走 draft-geom 内核 | [cad-2d](cad-2d.md) |
| `cad.layers` | read | 读图层：名称、图元数、可见性、当前图层 | [cad-2d](cad-2d.md) |
| `cad.set_layer` | reversible | 把选中（或 ids）图元改到指定图层；一次撤销可还原 | [cad-2d](cad-2d.md) |
| `cad.set_layer_visibility` | reversible | 显示/隐藏一个图层（隐藏的层不参与绘制、选择与捕捉） | [cad-2d](cad-2d.md) |
| `cad.set_layer_color` | reversible | 设置图层颜色（`#rrggbb`） | [cad-2d](cad-2d.md) |
| `cad.set_units` | reversible | 设置当前图纸单位（0=无单位、1=英寸、2=英尺、3=英里、4=毫米、5=厘米、6=米、7=千米……） | [cad-2d](cad-2d.md) |
| `cad.set_snap` | reversible | 设置对象捕捉：enabled 是总开关；其余键（endpoint/midpoint/intersection/center/quadrant/perpendicular/ta… | [cad-2d](cad-2d.md) |
| `cad.set_ortho` | reversible | 正交模式（F8）：打开后从上一个点起只走水平/垂直 | [cad-2d](cad-2d.md) |
| `cad.set_grid` | reversible | 栅格显示（F7） | [cad-2d](cad-2d.md) |
| `cad.annotate` | reversible | 创建标注：text(文字)、linear(线性)、aligned(对齐)、radius(半径)、diameter(直径)、angular(角度)、leader(引线) | [cad-2d](cad-2d.md) |
| `cad.update_text` | reversible | 修改一个文字图元的内容（一次撤销可还原） | [cad-2d](cad-2d.md) |
| `cad.clipboard` | reversible | 剪贴板：copy 复制选中、cut 剪切选中、paste 偏移粘贴 | [cad-2d](cad-2d.md) |
| `cad.group` | reversible | 编组（DXF ACAD_GROUP）：create 从选中创建、select 选中整组、ungroup 解除 | [cad-2d](cad-2d.md) |
| `cad.layouts` | read | 读布局与视口：当前空间、布局页、每个视口的矩形/比例/选中项 | [cad-2d](cad-2d.md) |
| `cad.create_layout` | reversible | 新建布局页（自动带一个铺满纸面的视口）并切换过去 | [cad-2d](cad-2d.md) |
| `cad.rename_layout` | reversible | 重命名布局；id 省略时改当前布局 | [cad-2d](cad-2d.md) |
| `cad.delete_layout` | reversible | 删除布局（不可恢复；布局随保存写入 DXF LAYOUT） | [cad-2d](cad-2d.md) |
| `cad.create_viewport` | reversible | 在当前布局新建视口（默认铺满纸面、按模型范围自动定比例） | [cad-2d](cad-2d.md) |
| `cad.update_viewport` | reversible | 改视口矩形/比例（图纸单位）：x/y/width/height/scale（如 "1:100" 或 0.01） | [cad-2d](cad-2d.md) |
| `cad.delete_viewport` | reversible | 删除视口；id 省略时删选中视口 | [cad-2d](cad-2d.md) |
| `cad.set_space` | reversible | 切换模型空间 / 布局空间 | [cad-2d](cad-2d.md) |
| `cad.blocks` | read | 读块定义（DXF BLOCKS）：名称、图元数、顶层插入次数、嵌套引用、是否被引用、匿名标记 | [cad-2d](cad-2d.md) |
| `cad.block_manage` | reversible | 块管理动作（一次调用 = 一个撤销步）：rename 重命名并同步全部引用；delete 删除（仅未引用，被引用时给出可读拒绝）；redefine 用当前选中图元重建定义并替… | [cad-2d](cad-2d.md) |
| `cad.enter_block_edit` | read | 进入块编辑：隔离显示块定义，后续 cad.create_entities / cad.move 等工具作用于块定义而不是图纸 | [cad-2d](cad-2d.md) |
| `cad.block_create` | reversible | 把选中图元定义成块（DXF BLOCK），并用一个真实 INSERT 替换选中集 | [cad-2d](cad-2d.md) |
| `cad.block_insert` | reversible | 在 (x, y) 插入一个块定义（真实 DXF INSERT，带块名/比例/旋转） | [cad-2d](cad-2d.md) |
| `cad.block_explode` | reversible | 炸开选中的块插入：按插入变换展开块定义里的图元，INSERT 被替换成普通图元 | [cad-2d](cad-2d.md) |
| `cad.export_layout` | reversible | 导出布局：把当前图纸（含 LAYOUT / VIEWPORT）写成 DXF 并触发下载 | [cad-2d](cad-2d.md) |
| `cad.xref_attach` | reversible | 附着外部参照：从图纸目录读一张真实 DXF，只读显示并参与捕捉；参照表（路径/插入点/比例/旋转）随保存写入 DXF | [cad-2d](cad-2d.md) |
| `cad.xref_list` | read | 列出已附着的外部参照（路径/图元数/是否缺失/是否卸载） | [cad-2d](cad-2d.md) |
| `cad.xref_reload` | read | 重载外部参照（重新读磁盘文件）；name 省略时重载全部 | [cad-2d](cad-2d.md) |
| `cad.xref_unload` | reversible | 卸载外部参照（会话级：只隐藏，不删记录；DXF 不携带 xref 卸载位，重开后自动加载）；name 省略时卸载全部 | [cad-2d](cad-2d.md) |
| `cad.xref_detach` | reversible | 移除外部参照记录（不删磁盘文件） | [cad-2d](cad-2d.md) |
| `cad.xref_bind` | reversible | 绑定外部参照：把参照图元变成普通图元（可编辑、可保存），参照记录移除；一次撤销可还原 | [cad-2d](cad-2d.md) |
| `cad.file_open` | irreversible | 从图纸目录打开一张 DXF，替换当前图纸（未保存改动会丢失，没有撤销） | [cad-2d](cad-2d.md) |
| `cad.file_save` | irreversible | 保存到当前文件（真实 DXF 路径） | [cad-2d](cad-2d.md) |
| `cad.file_save_as` | irreversible | 另存为：写入图纸目录（真实绝对路径），同名覆盖 | [cad-2d](cad-2d.md) |
| `steel.get_state` | read | 读取钢结构设计的当前状态：首选项、设计组、构件覆盖项、构件清单、最近一次验算结果（若有）与 sidecar 校验问题 | [steel-design](steel-design.md) |
| `steel.query_results` | read | 查询最近一次**用户已运行**的钢结构验算结果摘要：构件控制 D/C、控制组合/判据/条文、失败与跳过项 | [steel-design](steel-design.md) |
| `steel.get_report` | read | 读取最近一次用户已运行验算的 Markdown 报告全文（含依据、限制、逐站结果） | [steel-design](steel-design.md) |
| `steel.update_preferences` | irreversible | 更新钢结构设计首选项（规范版本固定 GB 50017-2017；可改结构体系/抗震设防类别/抗震等级/默认 K、L、Cb、β、截面分类、稳定曲线、D/C 限值、是否抗震调整、… | [steel-design](steel-design.md) |
| `steel.list_design_groups` | read | 列出钢结构设计组（组名、构件集合、组覆盖项）与每个构件所属的组 | [steel-design](steel-design.md) |
| `steel.save_design_group` | irreversible | 新建或更新一个设计组（按 id） | [steel-design](steel-design.md) |
| `steel.delete_design_group` | irreversible | 删除一个设计组（组内覆盖项一并消失；构件级覆盖项不受影响） | [steel-design](steel-design.md) |
| `steel.get_member_design` | read | 查看一个构件的设计参数三层继承（默认/设计组/构件覆盖 + 生效值 + 来源），用于解释“这个 Kx 是从哪来的” | [steel-design](steel-design.md) |
| `steel.set_member_override` | irreversible | 设置一个构件的设计覆盖项（K/L、Cb/Cm、β、截面分类、设计截面、抗震等级、D/C 限值） | [steel-design](steel-design.md) |
| `steel.clear_member_override` | irreversible | 清除一个构件的覆盖项：给 `field` 只清除该字段（恢复继承），不给则清除全部 | [steel-design](steel-design.md) |
| `steel.list_supported` | read | 列出首版支持的钢材牌号、截面形状、截面分类与不适用项（节点/连接、抗剪/抗扭/疲劳/冷弯/二阶/性能化、圆管双向压弯、单轴对称、变截面、S5） | [steel-design](steel-design.md) |
| `concrete.get_state` | read | 读取混凝土设计的当前状态：首选项、设计组、构件覆盖项、构件清单、最近一次验算结果（若有）与 sidecar 校验问题 | [concrete-design](concrete-design.md) |
| `concrete.query_results` | read | 查询最近一次**用户已运行**的混凝土验算结果摘要：构件控制 D/C、控制组合/判据/条文、所需 As/Asv-s、失败与跳过项 | [concrete-design](concrete-design.md) |
| `concrete.get_report` | read | 读取最近一次用户已运行验算的 Markdown 报告全文（含依据、限制、逐站结果） | [concrete-design](concrete-design.md) |
| `concrete.update_preferences` | irreversible | 更新混凝土设计首选项（规范版本固定 GB 50010-2010（2015年版）；可改结构体系/抗震设防类别/抗震等级/混凝土等级/纵筋牌号/箍筋牌号/保护层/as/默认纵筋配… | [concrete-design](concrete-design.md) |
| `concrete.list_design_groups` | read | 列出混凝土设计组（组名、构件集合、组覆盖项）与每个构件所属的组 | [concrete-design](concrete-design.md) |
| `concrete.save_design_group` | irreversible | 新建或更新一个设计组（按 id） | [concrete-design](concrete-design.md) |
| `concrete.delete_design_group` | irreversible | 删除一个设计组（组内覆盖项一并消失；构件级覆盖项不受影响） | [concrete-design](concrete-design.md) |
| `concrete.get_member_design` | read | 查看一个构件的设计参数三层继承（默认/设计组/构件覆盖 + 生效值 + 来源），用于解释“这个 b/h 或抗震等级是从哪来的” | [concrete-design](concrete-design.md) |
| `concrete.set_member_override` | irreversible | 设置一个构件的设计覆盖项（b/h、as、保护层、混凝土/纵筋/箍筋等级、抗震等级、D/C 限值） | [concrete-design](concrete-design.md) |
| `concrete.clear_member_override` | irreversible | 清除一个构件的覆盖项：给 `field` 只清除该字段（恢复继承），不给则清除全部 | [concrete-design](concrete-design.md) |
| `concrete.list_supported` | read | 列出首版支持的矩形梁/柱、混凝土等级、钢筋牌号、抗震等级与不适用项（圆形/型钢混凝土/预应力/节点/抗扭/疲劳/非线性/梁双向/体系 P-Δ 等） | [concrete-design](concrete-design.md) |
| `aluminum.get_state` | read | 读取铝合金设计的当前状态：首选项、设计组、构件覆盖项、构件清单、最近一次验算结果（若有）与 sidecar 校验问题 | [aluminum-design](aluminum-design.md) |
| `aluminum.query_results` | read | 查询最近一次**用户已运行**的铝合金验算结果摘要：构件控制 D/C、控制组合/判据/条文、失败与跳过项 | [aluminum-design](aluminum-design.md) |
| `aluminum.get_report` | read | 读取最近一次用户已运行验算的 Markdown/CSV/HTML 报告全文（含依据、限制、逐站结果） | [aluminum-design](aluminum-design.md) |
| `aluminum.update_preferences` | irreversible | 更新铝合金设计首选项（规范版本固定 GB 50429-2007；可改默认 K、L、β1、βmx/βmy、D/C 限值） | [aluminum-design](aluminum-design.md) |
| `aluminum.list_design_groups` | read | 列出铝合金设计组（组名、构件集合、组覆盖项）与每个构件所属的组 | [aluminum-design](aluminum-design.md) |
| `aluminum.save_design_group` | irreversible | 新建或更新一个设计组（按 id） | [aluminum-design](aluminum-design.md) |
| `aluminum.delete_design_group` | irreversible | 删除一个设计组（组内覆盖项一并消失；构件级覆盖项不受影响） | [aluminum-design](aluminum-design.md) |
| `aluminum.get_member_design` | read | 查看一个构件的设计参数三层继承（默认/设计组/构件覆盖 + 生效值 + 来源），用于解释“这个 Kx 是从哪来的” | [aluminum-design](aluminum-design.md) |
| `aluminum.set_member_override` | irreversible | 设置一个构件的设计覆盖项（K/L、β1、β、设计截面、D/C 限值） | [aluminum-design](aluminum-design.md) |
| `aluminum.clear_member_override` | irreversible | 清除一个构件的覆盖项：给 `field` 只清除该字段（恢复继承），不给则清除全部 | [aluminum-design](aluminum-design.md) |
| `aluminum.list_supported` | read | 列出首版支持的铝合金牌号/状态、截面形状、硬化类别与不适用项 | [aluminum-design](aluminum-design.md) |
| `timber.get_state` | read | 读取木结构设计的当前状态：首选项、设计组、构件覆盖项、构件清单、最近一次验算结果（若有）与 sidecar 校验问题 | [timber-design](timber-design.md) |
| `timber.query_results` | read | 查询最近一次**用户已运行**的木结构验算结果摘要：构件控制 D/C、控制组合/判据/条文、失败与跳过项 | [timber-design](timber-design.md) |
| `timber.get_report` | read | 读取最近一次用户已运行验算的 Markdown 报告全文（含依据、限制、逐站结果、构件级判据） | [timber-design](timber-design.md) |
| `timber.update_preferences` | irreversible | 更新木结构设计首选项（规范固定 GB 50005-2017；可改组别 A/B、使用条件、设计使用年限、含水率、尺寸调整、受压构件类别、挠度类别、默认 K/L/le/侧向支承/… | [timber-design](timber-design.md) |
| `timber.list_design_groups` | read | 列出木结构设计组（组名、构件集合、组覆盖项）与每个构件所属的组 | [timber-design](timber-design.md) |
| `timber.save_design_group` | irreversible | 新建或更新一个设计组（按 id） | [timber-design](timber-design.md) |
| `timber.delete_design_group` | irreversible | 删除一个设计组（组内覆盖项一并消失；构件级覆盖项不受影响） | [timber-design](timber-design.md) |
| `timber.get_member_design` | read | 查看一个构件的设计参数三层继承（默认/设计组/构件覆盖 + 生效值 + 来源），用于解释“这个 Kx 是从哪来的” | [timber-design](timber-design.md) |
| `timber.set_member_override` | irreversible | 设置一个构件的设计覆盖项（K/L/le/侧向支承/组别/受压类别/挠度类别/e0/设计截面/D-C 限值） | [timber-design](timber-design.md) |
| `timber.clear_member_override` | irreversible | 清除一个构件的覆盖项：给 `field` 只清除该字段（恢复继承），不给则清除全部 | [timber-design](timber-design.md) |
| `timber.list_supported` | read | 列出首版支持的木材等级/组别、截面形状、已实现与不适用条文 | [timber-design](timber-design.md) |
| `sunlight.get_state` | read | 读取当前日照分析状态：城市/经纬度/时区/真北偏角、建筑气候区划与老年人标准选项、计算日（含是否规范判定日）、最近一次累计日照结果的摘要（模式、采样点数、时间窗与步长、平均/… | [sunlight-analysis](sunlight-analysis.md)、[site-planning](site-planning.md) |
| `sunlight.set_city` | reversible | 设置日照分析的场地条件 | [sunlight-analysis](sunlight-analysis.md) |
| `sunlight.run_analysis` | reversible | 在**当前三维场景**上跑一次累计日照分析（BVH 阴影射线，WebWorker 或主线程分块），返回摘要：模式、采样点数、时间窗与步长、平均/最小/最大累计分钟数、遮挡体网… | [sunlight-analysis](sunlight-analysis.md)、[site-planning](site-planning.md) |
| `sunlight.export_report` | read | 把**最近一次**累计日照结果导出成 Markdown 报告与逐采样点 CSV **文本**（返回 `{markdown, csv}`，不写服务器文件、不下载）：Markdo… | [sunlight-analysis](sunlight-analysis.md)、[site-planning](site-planning.md) |
| `site.get_context` | read | 读取文档里的场地上下文（`bio.site.context.v1`）：城市/经纬度/海拔/真北偏角、用地红线（objectId 与净用地面积，mm² 与 m² 两种读数）、规… | [site-planning](site-planning.md)、[metrics-analysis](metrics-analysis.md) |
| `site.set_location` | reversible | 设置场地位置与真北偏角（写入文档级 SiteContext，一条 undo） | [site-planning](site-planning.md)、[metrics-analysis](metrics-analysis.md) |
| `site.bind_boundary` | reversible | 把一条**闭合**对象（闭合折线/闭合复合曲线/整圆/整椭圆）绑定为用地红线（`site-boundary`），返回净用地面积（mm² 与 m²） | [site-planning](site-planning.md)、[metrics-analysis](metrics-analysis.md) |
| `site.generate_setback` | reversible | 按退距规则把已绑定的红线**向内偏置**，生成退界线（`setback` 对象）并写入 `constraints.setbackRules` | [site-planning](site-planning.md) |
| `site.check_envelope` | read | 只读检查当前场景体块是否超出规划控高或退界控制线，返回超界 bodyId 与原因（`height` / `horizontal`） | [site-planning](site-planning.md) |
| `metrics.get_kpis` | read | 只读：当前场景的经济技术指标 KPI——总建筑面积、计容建筑面积、建筑基底面积、净用地面积、容积率 FAR、建筑密度、最高建筑高度、建筑数量、达标状态（ok / over /… | [metrics-analysis](metrics-analysis.md)、[arch-mass](arch-mass.md) |
| `metrics.diagnose_over_limit` | read | 只读：逐项诊断规划限值超限情况——容积率 FAR、建筑密度、最高建筑高度各自给出当前值、限值、是否超限、**超出多少**（exceed，只在超限时给）、余量与可能原因提示（h… | [metrics-analysis](metrics-analysis.md)、[arch-mass](arch-mass.md) |
| `metrics.save_snapshot` | reversible | 把**当前**指标结果存成会话内快照（用于多方案比选），返回快照 id、标签、时间与指标摘要 | [metrics-analysis](metrics-analysis.md) |
| `metrics.compare_snapshots` | read | 只读：对比两个侧面的指标差异（差异表） | [metrics-analysis](metrics-analysis.md) |
| `metrics.export_report` | read | 只读：把当前指标（或指定快照）生成经济技术指标表文本，返回 content、fileName、mime 与字节数 | [metrics-analysis](metrics-analysis.md) |
| `arch_mass.get_context` | read | 读取文档里的建筑体块语义（`bio.arch-mass.doc.v1`）：项目标高表（层 id/名称/底标高/层高/层顶，**mm**）、已标注单体的业态/计容系数/窗墙比（… | [metrics-analysis](metrics-analysis.md)、[arch-mass](arch-mass.md) |
| `arch_mass.set_levels` | reversible | 写项目标高表（文档级 `bio.arch-mass.doc.v1`，一条 undo） | [arch-mass](arch-mass.md) |
| `arch_mass.assign_building` | reversible | 把一个场景体块标注为建筑单体并写回文档（一条 undo） | [metrics-analysis](metrics-analysis.md)、[arch-mass](arch-mass.md) |
| `arch_mass.compute_floor_areas` | read | 用 M0 水平剖切内核计算逐层面积（只读，不改文档）：对每层在**层中**（层底 + 层高 × 0.5）水平剖切三角网格，闭合成环后求精确平面面积 | [metrics-analysis](metrics-analysis.md)、[arch-mass](arch-mass.md) |
| `arch_mass.shape_coefficient` | read | 计算体块的**体形系数 = 外表面积 / 体积**（单位 **1/m**），只读 | [arch-mass](arch-mass.md) |
| `arch_mass.set_wwr` | reversible | 设置体块窗墙比并写回文档（一条 undo） | [arch-mass](arch-mass.md) |
| `struct.axis_list` | read | 读取当前结构文档的轴线对象：返回 `{ count, nextAxisId, axes:[{ id, name, kind, visible, curve? }] }` | [modeling-workflow](modeling-workflow.md) |
| `struct.axis_create` | reversible | 向当前文档批量追加 1..N 条轴线（`POST /api/struct/axes`，**一条请求 = 一条 undo**） | [modeling-workflow](modeling-workflow.md) |
| `struct.axis_update` | reversible | 按 id 修改一条轴线的 `name` / `curve` / `visible`（`PATCH /api/struct/axes/:id`，一条 undo） | [modeling-workflow](modeling-workflow.md) |
| `struct.axis_delete` | reversible | 按 id 删除一条轴线（`DELETE /api/struct/axes/:id`，一条 undo，**不级联**构件 / 节点） | [modeling-workflow](modeling-workflow.md) |
| `struct.query_selection` | read | 读取用户当前在结构视口中选中的对象：返回 `memberIds`（构件）、`jointIds`（节点）、`linkId`（连接）、`axisIds`（轴线）与 `summar… | [overview](overview.md)、[modeling-workflow](modeling-workflow.md) |
| `struct.select_objects` | reversible | 把指定对象设为当前选择（替换现有选择；只改会话选择，不改文档、不入 undo） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md) |
| `bim.list_elements` | read | 只读查询项目里的 IFC 构件（跨链接）：可按 linkId / storeyId / storeyName / type / name / guid 过滤，按树顺序分页 | [bim-viewer](bim-viewer.md) |
| `bim.get_element` | read | 只读读取一个 IFC 构件的属性集/属性（Pset → 属性名/值/可选单位） | [bim-viewer](bim-viewer.md) |
| `bim.isolate_storey` | read | 按链接 + 楼层 id 隔离显示（楼层单选，复用 store 现有视图状态）：只显示该楼层的构件；或 clear=true 明确清除该链接的楼层隔离（恢复该链接原本的楼层可见… | [bim-viewer](bim-viewer.md) |
| `bim.color_by_property` | read | 复用 M2 的按属性着色规则（颜色逻辑在 store/logic 里，本工具不重复实现） | [bim-viewer](bim-viewer.md) |
| `bim.measure` | read | 只读测量两个端点之间的最近距离（当前项目坐标系，**米**；BIM/IFC 为 Y-up） | [bim-viewer](bim-viewer.md) |
| `struct.list_storeys` | read | 列出当前结构文档的全部楼层编组（显式 attributes.storey 与兼容规则 storey 组）：名称、成员/节点数、Z 标高范围、塔号、层序，以及显式编组按节点 Z… | [multistory](multistory.md) |
| `struct.set_storey_groups` | reversible | 把已有显式编组指定/更新/取消为楼层编组（写入或删除 attributes.storey）：每个 assignment 给 groupId 与 elevation/heigh… | [multistory](multistory.md) |
| `struct.propose_storeys` | reversible | 按当前模型节点 Z 标高聚类自动划层：批量创建显式楼层编组（写入 memberIds、jointIds 与 attributes.storey，保留原有显式编组不动） | [multistory](multistory.md) |
| `struct.storey_metrics` | read | 读取按塔号/楼层/工况组织的结构化楼层指标：构件数、标高/层高、层顶节点数、合向与 X/Y 分向最大/平均位移与位移比、层间位移角与 1/θ、跳过原因（未收敛/包络/缺节点/… | [multistory](multistory.md) |
| `struct.material_takeoff` | read | 按材料汇总当前结构项目文档中已建模材料（frame / surface / solid / cable）的体积（m³）与质量（t） | [material-takeoff](material-takeoff.md) |
| `struct.material_takeoff_detail` | read | 读取当前结构项目文档的材料统计**构件 × 材料 part 明细**：构件 id/名称/种类、截面/规格、part、材料、长度/面积、体积(m³)、质量(t)、所属组；只读派… | [material-takeoff](material-takeoff.md) |
| `struct.export_material_takeoff` | irreversible | 把当前材料统计视图（summary 按材料汇总 / details 按构件明细）导出为 CSV，写到**当前磁盘项目**内的相对路径 | [material-takeoff](material-takeoff.md) |
| `struct.quantity_takeoff` | read | 按组汇总当前结构项目文档的工程量：每组（或指定组）的构件数、外表面积(m²)、内表面积(m²)、体积(m³)、重量(kN)与质量(t) | [quantity-takeoff](quantity-takeoff.md) |
| `struct.quantity_takeoff_detail` | read | 读取当前结构项目文档的工程量构件明细：每个构件的 id/名称/种类、截面/材料、长度、外表面积(m²)、内表面积(m²)、表面积是否可用、体积(m³)、重量(kN)、质量(t… | [quantity-takeoff](quantity-takeoff.md) |
| `struct.export_quantity_takeoff` | irreversible | 把当前工程量视图（summary 按组汇总 / details 按构件明细）导出为 CSV，写到当前磁盘项目内的相对路径 | [quantity-takeoff](quantity-takeoff.md) |

> `待补` = 已注册但手册没写到；`--check` 会把它当失败。`internal` = 明确不面向模型（理由见生成脚本）。
