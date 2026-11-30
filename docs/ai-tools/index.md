# AI 工具手册索引（自动生成，请勿手改）

> 由 `scripts/gen-ai-tools-manual.mjs` 生成；正文在 `docs/ai-tools/*.md`。
> 手册只回答“何时用哪个工具、怎么组合、坑在哪、失败怎么修”；**参数与必填项以工具 schema 为准**，这里不复制参数表。
> 工具变更必须同步手册并跑 `pnpm check:ai-tools`（`--check` 会校验工具名、主题覆盖与 index 漂移）。

## 主题（10 篇）

| 主题 | 一句话 | 覆盖工具 |
| --- | --- | --- |
| [AI 工具手册总览：对象模型、工具全景与读写语义](overview.md) | 先看这一篇：弄清文档对象之间怎么引用、哪些工具读、哪些工具写、写操作何时真正生效。 | 47 |
| [建模工作流：从空文档到可求解](modeling-workflow.md) | 按“读摘要 → 截面/材料 → 几何 → 支座 → 荷载样式 → 工况/组合 → 求解 → 结果 → 验算”推进；每一步先确认证据，再决定能不能写。 | 36 |
| [几何移动与旋转：整体平移 vs 节点移动 vs 旋转 vs 复制 / 阵列 / 镜像复制 vs 逐根修改](geometry-move.md) | 整体移动用 `struct.translate_members`，移动共享节点用 `struct.move_joint`，旋转用 `struct.rotate_members`，复制 / 阵列用 `struct.copy_members` / `struct.array_members`，按平面反射副本用 `struct.mirror_copy`（都是新 id、原件不动）；逐根 `struct.update_member` 只在“确实只改一根、且不共享节点”时使用。 | 15 |
| [构件、截面与材料：新建、更新、删除与引用](members-sections-materials.md) | 构件是几何与截面/材料的引用；改引用前先读旧值，删除前先看引用。AI 能建改删材料/截面定义、frame 构件与面构件（三角面 / 四角面）；体块仍需在工作台或导入。 | 18 |
| [荷载、工况与组合：方向、单位与温度 α 缺省链](loads-cases-combinations.md) | 先分清“样式（pattern）→ 工况（case）→ 组合（combination）”三层；AI 能读三层，也能建改删样式/工况/组合，删除仍被引用的对象会被拒绝。 | 20 |
| [支座、连接与刚性连接：自由度掩码与实体边界](supports-links-rigidlinks.md) | 支座锚在构件端，Link 是两点弹簧，刚性连接是两点 MPC；三类边界条件与节点都有 AI 增改删工具，先查引用再写，一次调用一步 undo。 | 19 |
| [分析与结果：工况类型、能力边界、读取与过期](analysis-results.md) | 先 `struct.query_result` 判断有没有可用结果，再 `struct.run` 重算；结果按 inputHash 绑定，过期数值一律不得引用。 | 15 |
| [编组与施工阶段：显式集合、按组赋值与只激活构件](groups-stages.md) | 编组是显式集合（构件 id、连接 id、节点坐标引用）；施工阶段按组展开时只激活构件，含连接/节点引用的组会被拒绝。AI 能增改删编组、按组赋值与编辑阶段。 | 15 |
| [导入导出与项目文件：新建/保存/打开、DXF、CSV 与单位](import-export.md) | 新建/打开/保存项目与 CSV 导出有 AI 工具；DXF 导入导出目前走工作台或 HTTP 端点。写盘类操作不可撤销，必须用户确认。 | 9 |
| [错误与排障：常见拒绝、错误码与下一步](errors-troubleshooting.md) | 工具失败是**领域结果**，不是异常：读 `{ ok:false, error, issues }` 修正后重试；同一个坏调用不要重复三次。 | 16 |

## 工具 → 主题（72 个）

| 工具 | 影响面 | 说明摘要（摘自工具 description） | 手册主题 |
| --- | --- | --- | --- |
| `struct.get_document` | read | 读当前结构文档的摘要：名称/版本/单位、构件数量按种类、分页构件清单（id/kind/name/section/material/points）、荷载样式、工况与组合清单 | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md)、[loads-cases-combinations](loads-cases-combinations.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md)、[analysis-results](analysis-results.md)、[groups-stages](groups-stages.md)、[import-export](import-export.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.run` | read | 对当前已打开的结构项目跑一遍分析（检查 → 派生 → 选求解器 → 求解 → 缓存），返回 inputHash、派生指纹与分析类型；静力给各工况的最大位移/最大反力/弹簧反力… | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[geometry-move](geometry-move.md)、[members-sections-materials](members-sections-materials.md)、[loads-cases-combinations](loads-cases-combinations.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md)、[analysis-results](analysis-results.md)、[groups-stages](groups-stages.md)、[import-export](import-export.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.check` | read | 对最近一次成功求解结果跑规范验算，返回三态结论（通过/不通过/跳过）与逐条判据的作用/抗力/单位/工况 | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md)、[loads-cases-combinations](loads-cases-combinations.md)、[analysis-results](analysis-results.md)、[groups-stages](groups-stages.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.query_result` | read | 查当前结果状态：有没有可用结果、是否已过期（stale）、文档是否只能编辑（analysisBlocked + error 数）、inputHash/耗时/求解器 | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[geometry-move](geometry-move.md)、[members-sections-materials](members-sections-materials.md)、[loads-cases-combinations](loads-cases-combinations.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md)、[analysis-results](analysis-results.md)、[import-export](import-export.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.capacity` | read | 只读：返回规范插件给每根梁/柱算出的塑性铰容量提案（两端 my/mz，N·m）与与文档已有容量的一致性（unset/differs/consistent），以及拿不到提案的原因 | [overview](overview.md)、[analysis-results](analysis-results.md) |
| `struct.run_staged` | read | 对当前已打开的结构项目做**逐阶段（施工阶段）**求解（ADR-0022）：每个阶段解一次增量问题并把增量累加成阶段末总量（新结点的刚体延伸、端力按单元累加都在编排层完成） | [overview](overview.md)、[analysis-results](analysis-results.md)、[groups-stages](groups-stages.md) |
| `struct.validate` | read | 只读校验**当前已打开**的结构文档：按当前装配的特化插件现算问题清单，返回 error / warning 计数与前若干条 issues（code / severity /… | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[analysis-results](analysis-results.md)、[import-export](import-export.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.get_member` | read | 读取**单个构件**的完整定义（截面 / 材料 / 端点 / beta / 释放 / 细分 / 面行为）；面构件额外返回 corners（3 / 4 个角点）与 surfac… | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md)、[loads-cases-combinations](loads-cases-combinations.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.list_joints` | read | 列出文档级**节点（joint）**：每个坐标 + 引用它的对象（构件端点 / 角点 / 顶点、连接、刚性连接、孤立节点）+ 锚在该节点上的支座与节点荷载 | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[geometry-move](geometry-move.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md)、[groups-stages](groups-stages.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.list_loads` | read | 列出当前文档的全部荷载样式与每条荷载（patternId + loadIndex + 荷载内容） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[loads-cases-combinations](loads-cases-combinations.md) |
| `struct.move_joint` | reversible | 移动一个**节点（joint）**：节点是**坐标簇**，不是实体——该坐标上的所有引用对象（构件端点 / 面角点 / 体块顶点、连接 Link、刚性连接、孤立节点）会**一… | [overview](overview.md)、[geometry-move](geometry-move.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.translate_members` | reversible | 平移构件：**整体平移用这个**（例如"整个模型向上移动 1 m"） | [overview](overview.md)、[geometry-move](geometry-move.md) |
| `struct.rotate_members` | reversible | 绕任意轴**旋转**构件（整根刚性旋转：长度不变、截面方位角 beta 不变） | [overview](overview.md)、[geometry-move](geometry-move.md) |
| `struct.copy_members` | reversible | **复制**构件：生成新 id 的副本，**原件不动**（要移动原件请用 struct.translate_members） | [geometry-move](geometry-move.md) |
| `struct.array_members` | reversible | **阵列**构件：按线性方向或圆形角度生成 count 份**新 id** 副本（原件不动） | [geometry-move](geometry-move.md) |
| `struct.mirror_copy` | reversible | **镜像复制**：按平面反射生成**新 id** 副本，**原件不动**（镜像只作为复制方式；不做原地镜像——要移动原件请用 struct.translate_members） | [geometry-move](geometry-move.md) |
| `struct.update_member` | reversible | 修改**单个构件**（补丁语义）：截面 / 材料 / 名称 / 方位角 / 端部释放 / 细分段数 / 端点 / 面行为 | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[geometry-move](geometry-move.md)、[members-sections-materials](members-sections-materials.md) |
| `struct.update_members` | reversible | 把**同一个补丁**批量应用到多个构件（ids + 同一 member 补丁） | [overview](overview.md)、[geometry-move](geometry-move.md)、[members-sections-materials](members-sections-materials.md) |
| `struct.update_surface_member` | reversible | 修改一个**面构件**（补丁语义）：面截面 / 材料 / 名称 / 角点 / 面刚度行为；只给要改的字段，缺键保持原值 | [members-sections-materials](members-sections-materials.md) |
| `struct.delete_members` | reversible | 按 id 批量删除构件 | [overview](overview.md)、[members-sections-materials](members-sections-materials.md) |
| `struct.add_member` | reversible | 新建一根**框架构件**：两个端点 + 截面 id + 材料 id（可选名称 / beta / 释放 / 细分 / 面行为按 store 支持） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md) |
| `struct.add_surface_member` | reversible | 新建一个**面构件**：3 个角点（三角面）或 4 个角点（四角面）+ 面截面 id + 材料 id（可选名称 / 面刚度行为） | [members-sections-materials](members-sections-materials.md) |
| `struct.add_joint` | reversible | 新建一个**孤立节点（joint）**：坐标 + 后续可从它画构件 / 建 Link | [geometry-move](geometry-move.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.delete_joint` | reversible | 删除一个**孤立节点（joint）**（按坐标定位坐标簇） | [geometry-move](geometry-move.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.add_support` | reversible | 在**构件端**新建支座 | [modeling-workflow](modeling-workflow.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.update_support` | reversible | **补丁式**修改一个支座：只给要改的字段（preset / fixed / springs / settlement / axes），省略的键保持原值；要清除可选字段用 c… | [modeling-workflow](modeling-workflow.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.delete_support` | reversible | 按 id 删除一个支座 | [modeling-workflow](modeling-workflow.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.add_link` | reversible | 新建一条 **Link（两点线性弹簧）**：直接给两个坐标（米）与 6 个**全局坐标**对角刚度 | [modeling-workflow](modeling-workflow.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.update_link` | reversible | **补丁式**修改一条 Link：只给要改的字段（name / positions / stiffness），省略的键保持原值；要清除名称用 clear:["name"] | [supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.delete_link` | reversible | 按 id 删除一条 Link | [supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.add_rigid_link` | reversible | 新建一条**刚性连接（两点 MPC）**：positions[0]=master、positions[1]=slave，slave 自由度 = master 同名自由度 | [modeling-workflow](modeling-workflow.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.update_rigid_link` | reversible | **补丁式**修改一条刚性连接：只给要改的字段（name / positions / dofs），省略的键保持原值；要清除名称用 clear:["name"]，要让 dofs… | [supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.delete_rigid_link` | reversible | 按 id 删除一条刚性连接 | [supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.add_load` | reversible | 在指定荷载样式末尾**追加一条荷载**（nodal / line / surface / temperature / strain / displacement 六种 Loa… | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[loads-cases-combinations](loads-cases-combinations.md) |
| `struct.add_span_point_load` | reversible | 在框架构件**跨内**施加集中力：位置在构件上一按比例 a/L（0–1，i→j）给出 | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[loads-cases-combinations](loads-cases-combinations.md) |
| `struct.remove_load` | reversible | 按「样式 id + 数组下标」删除一条荷载 | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[loads-cases-combinations](loads-cases-combinations.md) |
| `struct.undo` | reversible | 撤销**应用内历史**的最近一步（与 Ctrl+Z 是同一份服务端历史，不是另一套栈） | [overview](overview.md)、[geometry-move](geometry-move.md)、[loads-cases-combinations](loads-cases-combinations.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md)、[analysis-results](analysis-results.md)、[groups-stages](groups-stages.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.redo` | reversible | 重做**应用内历史**的最近一步（与 Ctrl+Y / Ctrl+Shift+Z 是同一份服务端历史） | [overview](overview.md)、[geometry-move](geometry-move.md)、[supports-links-rigidlinks](supports-links-rigidlinks.md) |
| `struct.list_definitions` | read | 列出文档里的**定义**：材料（含 E / ν / 密度）、框架截面（形状 + 参数）、面截面（厚度）、荷载样式（含荷载条目）、荷载工况（类型 + 引用样式）、荷载组合（种类… | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md)、[loads-cases-combinations](loads-cases-combinations.md)、[analysis-results](analysis-results.md) |
| `struct.add_material` | reversible | 新建一条**材料定义**（文档层 SI：E / fy / hardening 单位 Pa，density kg/m³，alphaT 1/K） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md) |
| `struct.update_material` | reversible | 修改一条**材料定义**（补丁语义：只给要改的字段，缺键保持原值；可选物理量用 clear 清空） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md) |
| `struct.delete_material` | reversible | 删除一条**材料定义** | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md) |
| `struct.add_section` | reversible | 新建一条**截面定义**（框架截面 = shape + 形状参数；面截面 = params.thickness） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md) |
| `struct.update_section` | reversible | 修改一条**截面定义**（补丁语义：只给要改的字段，缺键保持原值） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[members-sections-materials](members-sections-materials.md) |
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
| `struct.list_groups` | read | 列出当前文档的**显式编组**（id / 名称 / membership / 父组 / 三类成员计数与节点坐标）与**施工阶段计划**（每条 staged-construct… | [groups-stages](groups-stages.md) |
| `struct.add_group` | reversible | 新建一个**显式编组**（membership: explicit，用户显式选择集） | [groups-stages](groups-stages.md) |
| `struct.update_group` | reversible | **补丁式**修改一个显式编组：只给要改的键（name / kind / parentId / order / attributes / nodeRefs） | [groups-stages](groups-stages.md) |
| `struct.delete_group` | reversible | 删除一个显式编组 | [groups-stages](groups-stages.md) |
| `struct.assign_group` | reversible | 把构件 / 连接 / 节点引用加入（mode=add）或移出（mode=remove）一个**显式编组** | [groups-stages](groups-stages.md) |
| `struct.batch_assign_group` | reversible | **按组批量赋值**：把同一个属性值一次应用到显式编组的全部**适用**构件 | [groups-stages](groups-stages.md) |
| `struct.add_stage` | reversible | 在施工阶段序列末尾新增一个阶段（施工顺序 = 数组顺序） | [groups-stages](groups-stages.md) |
| `struct.update_stage` | reversible | **补丁式**修改一个施工阶段：name / activates / deactivates / activateGroups / deactivateGroups / lo… | [groups-stages](groups-stages.md) |
| `struct.delete_stage` | reversible | 按 stageName 删除一个施工阶段（一条命令 = 一步撤销） | [groups-stages](groups-stages.md) |
| `struct.save` | irreversible | 把**当前打开的项目**写回它在磁盘上的 project.json（与界面「保存」同一套原子写：同目录临时文件 + rename；只覆盖该项目自己的 project.json… | [overview](overview.md)、[import-export](import-export.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.open` | irreversible | 打开一个工作区项目并把它交给结构工作台（与界面打开工作区**同一条链**：读文档 → 版本门 → 宽松打开 editable → 登记归属） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[import-export](import-export.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.create_workspace` | irreversible | 在**工作区根目录**下新建一个磁盘项目：创建一个子目录并写入空白 project.json（与界面「文件 → 新建项目」同一实现） | [overview](overview.md)、[modeling-workflow](modeling-workflow.md)、[import-export](import-export.md) |
| `struct.export_results` | irreversible | 把**当前求解结果**导出成 CSV（与「文件 → 导出结果」同一份格式化：BOM + CRLF + 12 位有效数字；位移 / 端力 / 反力 / 平衡四张表） | [overview](overview.md)、[analysis-results](analysis-results.md)、[import-export](import-export.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.export_model` | irreversible | 把**当前模型**导出成 CSV（与「文件 → 导出模型表」同一份格式化：位置 / 构件 / 荷载三张表；编号与结果表一一对应） | [overview](overview.md)、[analysis-results](analysis-results.md)、[import-export](import-export.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.set_model_lock` | irreversible | **锁定**当前模型（与界面「模型 → 锁定模型」、`POST /api/struct/lock {"locked":true}` 同一把锁）：锁定后所有改文档入口被拒（构件… | [overview](overview.md)、[analysis-results](analysis-results.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `struct.unlock_model` | irreversible | **解锁**当前模型（与界面「模型 → 解锁模型」同一条语义，`POST /api/struct/lock {"locked":false}`）：有**可用结果**时先删除全… | [overview](overview.md)、[analysis-results](analysis-results.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `help.list` | read | 列出可用的 AI 工具使用手册主题（id / 标题 / 一句话） | [overview](overview.md)、[errors-troubleshooting](errors-troubleshooting.md) |
| `help.get` | read | 读取一篇 AI 工具使用手册（markdown）：何时用哪个工具、怎么组合、坑在哪、失败怎么修 | [overview](overview.md)、[errors-troubleshooting](errors-troubleshooting.md) |

> `待补` = 已注册但手册没写到；`--check` 会把它当失败。`internal` = 明确不面向模型（理由见生成脚本）。
