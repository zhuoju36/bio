# BiO 结构无头工具索引（自动生成，请勿手改）

> 共收录 **141** 个**默认可用**的可在 Headless HTTP 模式下经 `/api/tools/call` 调用的结构与设计服务端工具（已排除所有浏览器视口/客户端工具）。
> 另有 **4** 个可选 Addon 工具（下表“可用性”列标注）：默认 `struct` profile 不包含，需安装 `@building-in-one/bio-bundle-addon-struct-multistory` 后才会出现在 `GET /api/tools`。
> 精确参数 Schema 请实时查询 `GET /api/tools` 或 `GET /api/openapi.json`。

| 工具名 | 影响面 | 可用性 | 一句话说明 | 关联手册主题 |
| --- | --- | --- | --- | --- |
| `struct.get_document` | read | 默认 | 读当前结构文档的 **v9 摘要**：名称/版本/单位、joint 数、构件数量按种类、分页构件清单（id/kind/name/section/material/**join… | overview、modeling-workflow、members-sections-materials、loads-cases-combinations、supports-links-rigidlinks、analysis-results、groups-stages、import-export、material-takeoff、quantity-takeoff、errors-troubleshooting |
| `struct.get_document_sample` | read | 默认 | 看文档规模与前 N 个样本（默认 10、上限 20）：各类计数、节点 joint / 构件 / 样式 / 工况 / 组合样本、字段特征、荷载与组合规模 | overview、modeling-workflow、loads-cases-combinations、analysis-results |
| `struct.get_document_stats` | read | 默认 | 按类型统计当前文档：joint 数 / 构件 byKind（含 link） / 长度范围 / 包围盒 / 缺截面材料、荷载 byKind/方向/样式与 q 范围、工况按类型与… | overview、modeling-workflow、loads-cases-combinations、analysis-results |
| `struct.query_document` | read | 默认 | 按集合筛选/排序/分页读取少量对象：collection = members / joints / loads / patterns / cases / combinatio… | overview、modeling-workflow、loads-cases-combinations、analysis-results |
| `struct.run` | read | 默认 | 对当前已打开的结构项目跑一遍分析（检查 → 派生 → 选求解器 → 求解 → 缓存），返回 inputHash、派生指纹与分析类型；静力给各工况的最大位移/最大反力/弹簧反力… | overview、members-sections-materials、analysis-results、material-takeoff、quantity-takeoff、steel-design、concrete-design、aluminum-design、timber-design |
| `struct.check` | read | 默认 | 对最近一次成功求解结果跑规范验算，返回三态结论（通过/不通过/跳过）与逐条判据的作用/抗力/单位/工况 | overview、modeling-workflow、members-sections-materials、loads-cases-combinations、analysis-results、groups-stages、errors-troubleshooting |
| `struct.query_result` | read | 默认 | 查当前结果状态：有没有可用结果、是否已过期（stale）、文档是否只能编辑（analysisBlocked + error 数）、inputHash/耗时/求解器，以及结果完… | overview、modeling-workflow、geometry-move、members-sections-materials、loads-cases-combinations、supports-links-rigidlinks、analysis-results、import-export、errors-troubleshooting |
| `struct.capacity` | read | 默认 | 只读：返回规范插件给每根梁/柱算出的塑性铰容量提案（两端 my/mz，N·m）与与文档已有容量的一致性（unset/differs/consistent），以及拿不到提案的原因 | overview、analysis-results |
| `struct.run_staged` | read | 默认 | 对当前已打开的结构项目做**逐阶段（施工阶段）**求解（ADR-0022）：每个阶段解一次增量问题并把增量累加成阶段末总量（新结点的刚体延伸、端力按单元累加都在编排层完成） | overview、analysis-results |
| `struct.validate` | read | 默认 | 只读校验**当前已打开**的结构文档：按当前装配的特化插件现算问题清单，返回 error / warning 计数与前若干条 issues（code / severity /… | overview、modeling-workflow、analysis-results、import-export、errors-troubleshooting |
| `struct.list_combination_generators` | read | 默认 | 列出当前 profile 已登记的自动组合生成器（id、显示名、规范与版本） | loads-cases-combinations |
| `struct.get_member` | read | 默认 | 读取**单个构件**的完整定义（截面 / 材料 / **joints 节点 id** / beta / 释放 / 细分 / 面行为）；joints 是构件引用的节点身份（有序… | overview、modeling-workflow、members-sections-materials、loads-cases-combinations、supports-links-rigidlinks、groups-stages、material-takeoff、errors-troubleshooting |
| `struct.list_joints` | read | 默认 | 列出文档级**节点（joint）**：每个节点的 **joint id** + 坐标 + 引用它的对象（构件 / 连接、刚性连接 master/slave、编组成员、节点荷载… | overview、modeling-workflow、geometry-move、members-sections-materials、loads-cases-combinations、supports-links-rigidlinks、groups-stages、errors-troubleshooting |
| `struct.list_loads` | read | 默认 | 列出当前文档的全部荷载样式与每条荷载（patternId + loadIndex + 荷载内容） | overview、modeling-workflow、loads-cases-combinations |
| `struct.move_joint` | reversible | 默认 | 移动一个**节点（joint）**：joint 是 v9 文档实体、有持久 id；移动它会让所有引用它的对象（构件节点 / 连接 Link、刚性连接、编组节点成员）**一起*… | overview、geometry-move、supports-links-rigidlinks、errors-troubleshooting |
| `struct.translate_members` | reversible | 默认 | 平移构件：**整体平移用这个**（例如"整个模型向上移动 1 m"） | overview、modeling-workflow、geometry-move |
| `struct.rotate_members` | reversible | 默认 | 绕任意轴**旋转**构件（整根刚性旋转：长度不变、截面方位角 beta 不变） | overview、geometry-move |
| `struct.copy_members` | reversible | 默认 | **复制**构件：生成新 id 的副本，**原件不动**（要移动原件请用 struct.translate_members） | geometry-move |
| `struct.array_members` | reversible | 默认 | **阵列**构件：按线性方向或圆形角度生成 count 份**新 id** 副本（原件不动） | geometry-move |
| `struct.mirror_copy` | reversible | 默认 | **镜像复制**：按平面反射生成**新 id** 副本，**原件不动**（镜像只作为复制方式；不做原地镜像——要移动原件请用 struct.translate_members） | geometry-move |
| `struct.update_member` | reversible | 默认 | 修改**单个构件**（补丁语义）：截面 / 材料 / 名称 / 方位角 / 端部释放 / 细分段数 / 面行为 | overview、modeling-workflow、geometry-move、members-sections-materials |
| `struct.update_members` | reversible | 默认 | 把**同一个补丁**批量应用到多个构件（ids + 同一 member 补丁） | overview、geometry-move、members-sections-materials |
| `struct.update_surface_member` | reversible | 默认 | 修改一个**面构件**（补丁语义）：面截面 / 材料 / 名称 / 角点 / 面刚度行为；只给要改的字段，缺键保持原值 | members-sections-materials |
| `struct.delete_members` | reversible | 默认 | 按 id 批量删除构件 | overview、modeling-workflow、members-sections-materials |
| `struct.add_member` | reversible | 默认 | 新建一根**框架构件**：两个端点坐标 + 截面 id + 材料 id（可选名称 / beta / 释放 / 细分 / 面行为按 store 支持） | overview、modeling-workflow、members-sections-materials |
| `struct.add_surface_member` | reversible | 默认 | 新建一个**面构件**：3 个角点（三角面）或 4 个角点（四角面）+ 面截面 id（可选名称 / 面刚度行为） | modeling-workflow、members-sections-materials |
| `struct.add_solid_member` | reversible | 默认 | 新建一个**体块构件**：4 个 joint（tet4 四面体）或 8 个 joint（hex8 六面体）+ 体块截面 id（可选名称） | modeling-workflow、members-sections-materials |
| `struct.add_cable_member` | reversible | 默认 | 新建一根**索构件**：恰好 2 个 joint + 索截面 id + 可选 prestrain（ε0，负 = 预张） | modeling-workflow、members-sections-materials |
| `struct.add_joint` | reversible | 默认 | 新建一个**节点（joint）**：坐标 + 后续可从它画构件 / 建 Link；返回持久的 **joint id** | modeling-workflow、geometry-move、members-sections-materials、supports-links-rigidlinks、groups-stages |
| `struct.delete_joint` | reversible | 默认 | 删除一个节点（joint，按 joint id） | overview、geometry-move、supports-links-rigidlinks |
| `struct.delete_joints` | reversible | 默认 | 按 id **批量删除节点**（joint） | overview、geometry-move、supports-links-rigidlinks |
| `struct.set_joint_support` | reversible | 默认 | 设置或移除**节点上的支座属性**（ADR-0057：支座不是独立实体，没有支座 id，也不再能用"构件 + 端部"表达） | modeling-workflow、supports-links-rigidlinks |
| `struct.set_joint_csys` | reversible | 默认 | 设置或清除**节点的局部坐标系**（ADR-0057）：csys 的 x / y / z 三行是局部轴在全局中的**方向余弦**，必须是右手单位正交基 | modeling-workflow、supports-links-rigidlinks |
| `struct.set_joint_mass` | reversible | 默认 | 设置或清除**节点的附加集中质量**（`Joint.mass`）：节点属性，与支座 / 弹簧并列，不再属于质量源 | modeling-workflow、supports-links-rigidlinks |
| `struct.rename_joint` | reversible | 默认 | 设置或清除一个**节点的显示名称**（按 joint id）：名称只用于显示与溯源，不参与计算、不影响任何引用，因此**不让结果过期**（这点与 set_joint_supp… | supports-links-rigidlinks |
| `struct.join_joints` | reversible | 默认 | 把 **source 节点合并进 target 节点**（保留 target 的 id 与坐标，source 删除）：所有对 source 的引用（构件端点 / 内部连接点、… | geometry-move、supports-links-rigidlinks |
| `struct.split_joint` | reversible | 默认 | 把一个**共享节点拆成两个同坐标、不同身份**的节点（按 joint id）：用于"两个重合端点必须分开建模"（零长度 Link、只在一侧加支座 / 局部系、解除刚性连接带来… | supports-links-rigidlinks |
| `struct.add_link` | reversible | 默认 | 新建一条 **Link（连接）**：给 **joint id** 与 linkPropertyId（引用 Link 属性库）或 6 个**全局坐标**兼容对角刚度 stiff… | overview、modeling-workflow、supports-links-rigidlinks |
| `struct.update_link` | reversible | 默认 | **补丁式**修改一条 Link：只给要改的字段（name / joints / stiffness / linkPropertyId / beta / linkAxes /… | supports-links-rigidlinks |
| `struct.delete_link` | reversible | 默认 | 按 id 删除一条 Link | supports-links-rigidlinks |
| `struct.add_rigid_link` | reversible | 默认 | 新建一条**刚性连接（两点 MPC）**：masterJoint / slaveJoint 是 **joint id**，slave 自由度 = master 同名自由度 | modeling-workflow、supports-links-rigidlinks |
| `struct.update_rigid_link` | reversible | 默认 | **补丁式**修改一条刚性连接：只给要改的字段（name / masterJoint / slaveJoint / dofs），省略的键保持原值；要清除名称用 clear:[… | supports-links-rigidlinks |
| `struct.delete_rigid_link` | reversible | 默认 | 按 id 删除一条刚性连接 | supports-links-rigidlinks |
| `struct.add_load` | reversible | 默认 | 在指定荷载样式末尾**追加一条荷载**（nodal / line / surface / temperature / strain / displacement 六种 Loa… | overview、modeling-workflow、loads-cases-combinations |
| `struct.update_load` | reversible | 默认 | 修改一条既有荷载（补丁语义）：只给要改的字段，缺键保持原值；用 clear 删除可选字段（例如 clear:["transfer"] 清回旧文档默认） | overview、modeling-workflow、loads-cases-combinations |
| `struct.add_span_point_load` | reversible | 默认 | 在框架构件**跨内**施加集中力：位置在构件上一按比例 a/L（0–1，i→j）给出 | overview、modeling-workflow、loads-cases-combinations |
| `struct.remove_load` | reversible | 默认 | 按「样式 id + 数组下标」删除一条荷载 | overview、modeling-workflow、loads-cases-combinations |
| `struct.undo` | reversible | 默认 | 撤销**应用内历史**的最近一步（与 Ctrl+Z 是同一份服务端历史，不是另一套栈） | overview、geometry-move、loads-cases-combinations、supports-links-rigidlinks、analysis-results、groups-stages、errors-troubleshooting |
| `struct.redo` | reversible | 默认 | 重做**应用内历史**的最近一步（与 Ctrl+Y / Ctrl+Shift+Z 是同一份服务端历史） | overview、geometry-move、supports-links-rigidlinks |
| `struct.list_definitions` | read | 默认 | 列出文档里的**定义**（v9）：材料（elastic.E kPa / density kN/m³ / design 强度）、框架截面（parts 组合 + 组合类型）、面截… | overview、modeling-workflow、members-sections-materials、loads-cases-combinations、analysis-results |
| `struct.add_material` | reversible | 默认 | 新建一条**材料定义**（v9：材料是独立对象，E 用 kPa、density 用 kN/m³、强度用 kPa） | overview、modeling-workflow、members-sections-materials |
| `struct.update_material` | reversible | 默认 | 修改一条**材料定义**（补丁语义：只给要改的字段，缺键保持原值；可选物理量用 clear 清空） | overview、modeling-workflow、members-sections-materials |
| `struct.delete_material` | reversible | 默认 | 删除一条**材料定义** | overview、modeling-workflow、members-sections-materials |
| `struct.add_section` | reversible | 默认 | 新建一条**截面定义**（v9：截面 = parts 组合，材料在 part 里） | overview、modeling-workflow、members-sections-materials |
| `struct.update_section` | reversible | 默认 | 修改一条**截面定义**（补丁语义：只给要改的字段） | overview、modeling-workflow、members-sections-materials |
| `struct.delete_section` | reversible | 默认 | 删除一条**截面定义** | overview、modeling-workflow、members-sections-materials |
| `struct.add_load_pattern` | reversible | 默认 | 新建一条**荷载样式**（荷载的容器：dead/live/wind/… + 自重系数 + 荷载数组） | overview、modeling-workflow、loads-cases-combinations |
| `struct.update_load_pattern` | reversible | 默认 | 修改一条**荷载样式**（补丁语义：只给要改的字段，缺键保持原值） | overview、modeling-workflow、loads-cases-combinations |
| `struct.delete_load_pattern` | reversible | 默认 | 删除一条**荷载样式** | overview、modeling-workflow、loads-cases-combinations |
| `struct.add_load_case` | reversible | 默认 | 新建一条**荷载工况**（按名字识别，没有实体 id；名字是结果 / 组合 / 依赖图的键，必须唯一） | overview、modeling-workflow、loads-cases-combinations、analysis-results |
| `struct.update_load_case` | reversible | 默认 | 修改一条**荷载工况**（补丁语义：缺键保持原值；给 loads / spec 时是完整替换） | overview、modeling-workflow、loads-cases-combinations |
| `struct.delete_load_case` | reversible | 默认 | 删除一条**荷载工况** | overview、modeling-workflow、loads-cases-combinations |
| `struct.add_combination` | reversible | 默认 | 新建一条**荷载组合**（按名字识别；工况引用与系数在写入前校验） | overview、modeling-workflow、loads-cases-combinations、analysis-results |
| `struct.update_combination` | reversible | 默认 | 修改一条**荷载组合**（补丁语义：缺键保持原值；给 factors 时是完整替换） | overview、modeling-workflow、loads-cases-combinations |
| `struct.delete_combination` | reversible | 默认 | 删除一条**荷载组合**（没有别的实体引用组合，因此无删除守卫） | overview、modeling-workflow、loads-cases-combinations |
| `struct.generate_combinations` | reversible | 默认 | 用已登记的组合生成器（规范插件提供，如 gb50068-auto）按当前文档自动生成**荷载组合**并写入（一次可撤销编辑：整个生成只占 1 步历史） | loads-cases-combinations |
| `struct.list_response_spectra` | read | 默认 | 列出文档的**命名反应谱库**：id / 名称 / 单位 / 阻尼 / 点列，以及被哪些反应谱工况引用 | loads-cases-combinations |
| `struct.add_response_spectrum` | reversible | 默认 | 新建一条**命名反应谱**，返回 id | loads-cases-combinations |
| `struct.update_response_spectrum` | reversible | 默认 | 修改一条命名反应谱（补丁语义：缺键保持原值；给 points 时是**完整替换**） | loads-cases-combinations |
| `struct.delete_response_spectrum` | reversible | 默认 | 删除一条命名反应谱 | loads-cases-combinations |
| `struct.list_link_properties` | read | 默认 | 列出文档里的 **Link 属性库**（v10 / ADR-0100）：id / name / type / directions / 质量 / 耦合矩阵等 | supports-links-rigidlinks |
| `struct.add_link_property` | reversible | 默认 | 新建一条 **Link 属性**（v10：Link 的刚度 / 阻尼 / 非线性本构定义） | supports-links-rigidlinks |
| `struct.update_link_property` | reversible | 默认 | **补丁式**修改一条 Link 属性：linkProperty 里只给要改的顶层字段（省略的键保持原值）；directions 若给出会整体替换（请给完整的 6 自由度映射） | supports-links-rigidlinks |
| `struct.delete_link_property` | reversible | 默认 | 删除一条 **Link 属性** | supports-links-rigidlinks |
| `struct.list_groups` | read | 默认 | 列出当前文档的**显式编组**（id / 名称 / membership / 父组 / 三类成员计数与节点成员 joint id）与**施工阶段计划**（每条 staged-… | groups-stages |
| `struct.add_group` | reversible | 默认 | 新建一个**显式编组**（membership: explicit，用户显式选择集） | groups-stages |
| `struct.update_group` | reversible | 默认 | **补丁式**修改一个显式编组：只给要改的键（name / kind / parentId / order / attributes / jointIds） | groups-stages |
| `struct.delete_group` | reversible | 默认 | 删除一个显式编组 | groups-stages |
| `struct.assign_group` | reversible | 默认 | 把构件 / 连接 / 节点引用加入（mode=add）或移出（mode=remove）一个**显式编组** | groups-stages |
| `struct.add_stage` | reversible | 默认 | 在施工阶段序列末尾新增一个阶段（施工顺序 = 数组顺序） | groups-stages |
| `struct.update_stage` | reversible | 默认 | **补丁式**修改一个施工阶段：name / activates / deactivates / activateGroups / deactivateGroups / lo… | groups-stages |
| `struct.delete_stage` | reversible | 默认 | 按 stageName 删除一个施工阶段（一条命令 = 一步撤销） | groups-stages |
| `struct.save` | irreversible | 默认 | 把**当前打开的项目**写回它在磁盘上的 project.json（与界面「保存」同一套原子写：同目录临时文件 + rename；只覆盖该项目自己的 project.json… | overview、import-export、errors-troubleshooting |
| `struct.open` | irreversible | 默认 | 打开一个工作区项目并把它交给结构工作台（与界面打开工作区**同一条链**：读文档 → 版本门 → 宽松打开 editable → 登记归属） | overview、modeling-workflow、import-export、errors-troubleshooting |
| `struct.create_workspace` | irreversible | 默认 | 在**工作区根目录**下新建一个磁盘项目：创建一个子目录并写入空白 project.json（与界面「文件 → 新建项目」同一实现） | overview、modeling-workflow、import-export |
| `struct.export_results` | irreversible | 默认 | 把**当前求解结果**导出成 CSV（与「文件 → 导出结果」同一份格式化：BOM + CRLF + 12 位有效数字） | overview、analysis-results、import-export、errors-troubleshooting |
| `struct.export_model` | irreversible | 默认 | 把**当前模型**导出成 CSV（与「文件 → 导出模型表」同一份格式化：位置 / 构件 / 荷载三张表；编号与结果表一一对应） | overview、analysis-results、import-export、errors-troubleshooting |
| `struct.set_model_lock` | irreversible | 默认 | **锁定**当前模型（与界面「模型 → 锁定模型」、`POST /api/struct/lock {"locked":true}` 同一把锁）：锁定后所有改文档入口被拒（构件… | overview、analysis-results、errors-troubleshooting |
| `struct.unlock_model` | irreversible | 默认 | **解锁**当前模型（与界面「模型 → 解锁模型」同一条语义，`POST /api/struct/lock {"locked":false}`）：有**可用结果**时先删除全… | overview、analysis-results、errors-troubleshooting |
| `help.list` | read | 默认 | 列出可用的 AI 工具使用手册主题（id / 标题 / 一句话） | overview、errors-troubleshooting |
| `help.get` | read | 默认 | 读取一篇 AI 工具使用手册（markdown）：何时用哪个工具、怎么组合、坑在哪、失败怎么修 | overview、errors-troubleshooting |
| `steel.get_state` | read | 默认 | 读取钢结构设计的当前状态：首选项、设计组、构件覆盖项、构件清单、最近一次验算结果（若有）与 sidecar 校验问题 | steel-design |
| `steel.query_results` | read | 默认 | 查询最近一次**用户已运行**的钢结构验算结果摘要：构件控制 D/C、控制组合/判据/条文、失败与跳过项 | steel-design |
| `steel.get_report` | read | 默认 | 读取最近一次用户已运行验算的 Markdown 报告全文（含依据、限制、逐站结果） | steel-design |
| `steel.update_preferences` | irreversible | 默认 | 更新钢结构设计首选项（规范版本固定 GB 50017-2017；可改结构体系/抗震设防类别/抗震等级/默认 K、L、Cb、β、截面分类、稳定曲线、D/C 限值、是否抗震调整、… | steel-design |
| `steel.list_design_groups` | read | 默认 | 列出钢结构设计组（组名、构件集合、组覆盖项）与每个构件所属的组 | steel-design |
| `steel.save_design_group` | irreversible | 默认 | 新建或更新一个设计组（按 id） | steel-design |
| `steel.delete_design_group` | irreversible | 默认 | 删除一个设计组（组内覆盖项一并消失；构件级覆盖项不受影响） | steel-design |
| `steel.get_member_design` | read | 默认 | 查看一个构件的设计参数三层继承（默认/设计组/构件覆盖 + 生效值 + 来源），用于解释“这个 Kx 是从哪来的” | steel-design |
| `steel.set_member_override` | irreversible | 默认 | 设置一个构件的设计覆盖项（K/L、Cb/Cm、β、截面分类、设计截面、抗震等级、D/C 限值） | steel-design |
| `steel.clear_member_override` | irreversible | 默认 | 清除一个构件的覆盖项：给 `field` 只清除该字段（恢复继承），不给则清除全部 | steel-design |
| `steel.list_supported` | read | 默认 | 列出首版支持的钢材牌号、截面形状、截面分类与不适用项（节点/连接、抗剪/抗扭/疲劳/冷弯/二阶/性能化、圆管双向压弯、单轴对称、变截面、S5） | steel-design |
| `concrete.get_state` | read | 默认 | 读取混凝土设计的当前状态：首选项、设计组、构件覆盖项、构件清单、最近一次验算结果（若有）与 sidecar 校验问题 | concrete-design |
| `concrete.query_results` | read | 默认 | 查询最近一次**用户已运行**的混凝土验算结果摘要：构件控制 D/C、控制组合/判据/条文、所需 As/Asv-s、失败与跳过项 | concrete-design |
| `concrete.get_report` | read | 默认 | 读取最近一次用户已运行验算的 Markdown 报告全文（含依据、限制、逐站结果） | concrete-design |
| `concrete.update_preferences` | irreversible | 默认 | 更新混凝土设计首选项（规范版本固定 GB 50010-2010（2015年版）；可改结构体系/抗震设防类别/抗震等级/混凝土等级/纵筋牌号/箍筋牌号/保护层/as/默认纵筋配… | concrete-design |
| `concrete.list_design_groups` | read | 默认 | 列出混凝土设计组（组名、构件集合、组覆盖项）与每个构件所属的组 | concrete-design |
| `concrete.save_design_group` | irreversible | 默认 | 新建或更新一个设计组（按 id） | concrete-design |
| `concrete.delete_design_group` | irreversible | 默认 | 删除一个设计组（组内覆盖项一并消失；构件级覆盖项不受影响） | concrete-design |
| `concrete.get_member_design` | read | 默认 | 查看一个构件的设计参数三层继承（默认/设计组/构件覆盖 + 生效值 + 来源），用于解释“这个 b/h 或抗震等级是从哪来的” | concrete-design |
| `concrete.set_member_override` | irreversible | 默认 | 设置一个构件的设计覆盖项（b/h、as、保护层、混凝土/纵筋/箍筋等级、抗震等级、D/C 限值） | concrete-design |
| `concrete.clear_member_override` | irreversible | 默认 | 清除一个构件的覆盖项：给 `field` 只清除该字段（恢复继承），不给则清除全部 | concrete-design |
| `concrete.list_supported` | read | 默认 | 列出首版支持的矩形梁/柱、混凝土等级、钢筋牌号、抗震等级与不适用项（圆形/型钢混凝土/预应力/节点/抗扭/疲劳/非线性/梁双向/体系 P-Δ 等） | concrete-design |
| `aluminum.get_state` | read | 默认 | 读取铝合金设计的当前状态：首选项、设计组、构件覆盖项、构件清单、最近一次验算结果（若有）与 sidecar 校验问题 | aluminum-design |
| `aluminum.query_results` | read | 默认 | 查询最近一次**用户已运行**的铝合金验算结果摘要：构件控制 D/C、控制组合/判据/条文、失败与跳过项 | aluminum-design |
| `aluminum.get_report` | read | 默认 | 读取最近一次用户已运行验算的 Markdown/CSV/HTML 报告全文（含依据、限制、逐站结果） | aluminum-design |
| `aluminum.update_preferences` | irreversible | 默认 | 更新铝合金设计首选项（规范版本固定 GB 50429-2007；可改默认 K、L、β1、βmx/βmy、D/C 限值） | aluminum-design |
| `aluminum.list_design_groups` | read | 默认 | 列出铝合金设计组（组名、构件集合、组覆盖项）与每个构件所属的组 | aluminum-design |
| `aluminum.save_design_group` | irreversible | 默认 | 新建或更新一个设计组（按 id） | aluminum-design |
| `aluminum.delete_design_group` | irreversible | 默认 | 删除一个设计组（组内覆盖项一并消失；构件级覆盖项不受影响） | aluminum-design |
| `aluminum.get_member_design` | read | 默认 | 查看一个构件的设计参数三层继承（默认/设计组/构件覆盖 + 生效值 + 来源），用于解释“这个 Kx 是从哪来的” | aluminum-design |
| `aluminum.set_member_override` | irreversible | 默认 | 设置一个构件的设计覆盖项（K/L、β1、β、设计截面、D/C 限值） | aluminum-design |
| `aluminum.clear_member_override` | irreversible | 默认 | 清除一个构件的覆盖项：给 `field` 只清除该字段（恢复继承），不给则清除全部 | aluminum-design |
| `aluminum.list_supported` | read | 默认 | 列出首版支持的铝合金牌号/状态、截面形状、硬化类别与不适用项 | aluminum-design |
| `timber.get_state` | read | 默认 | 读取木结构设计的当前状态：首选项、设计组、构件覆盖项、构件清单、最近一次验算结果（若有）与 sidecar 校验问题 | timber-design |
| `timber.query_results` | read | 默认 | 查询最近一次**用户已运行**的木结构验算结果摘要：构件控制 D/C、控制组合/判据/条文、失败与跳过项 | timber-design |
| `timber.get_report` | read | 默认 | 读取最近一次用户已运行验算的 Markdown 报告全文（含依据、限制、逐站结果、构件级判据） | timber-design |
| `timber.update_preferences` | irreversible | 默认 | 更新木结构设计首选项（规范固定 GB 50005-2017；可改组别 A/B、使用条件、设计使用年限、含水率、尺寸调整、受压构件类别、挠度类别、默认 K/L/le/侧向支承/… | timber-design |
| `timber.list_design_groups` | read | 默认 | 列出木结构设计组（组名、构件集合、组覆盖项）与每个构件所属的组 | timber-design |
| `timber.save_design_group` | irreversible | 默认 | 新建或更新一个设计组（按 id） | timber-design |
| `timber.delete_design_group` | irreversible | 默认 | 删除一个设计组（组内覆盖项一并消失；构件级覆盖项不受影响） | timber-design |
| `timber.get_member_design` | read | 默认 | 查看一个构件的设计参数三层继承（默认/设计组/构件覆盖 + 生效值 + 来源），用于解释“这个 Kx 是从哪来的” | timber-design |
| `timber.set_member_override` | irreversible | 默认 | 设置一个构件的设计覆盖项（K/L/le/侧向支承/组别/受压类别/挠度类别/e0/设计截面/D-C 限值） | timber-design |
| `timber.clear_member_override` | irreversible | 默认 | 清除一个构件的覆盖项：给 `field` 只清除该字段（恢复继承），不给则清除全部 | timber-design |
| `timber.list_supported` | read | 默认 | 列出首版支持的木材等级/组别、截面形状、已实现与不适用条文 | timber-design |
| `struct.material_takeoff` | read | 默认 | 按材料汇总当前结构项目文档中已建模材料（frame / surface / solid / cable）的体积（m³）与质量（t） | material-takeoff |
| `struct.material_takeoff_detail` | read | 默认 | 读取当前结构项目文档的材料统计**构件 × 材料 part 明细**：构件 id/名称/种类、截面/规格、part、材料、长度/面积、体积(m³)、质量(t)、所属组；只读派… | material-takeoff |
| `struct.export_material_takeoff` | irreversible | 默认 | 把当前材料统计视图（summary 按材料汇总 / details 按构件明细）导出为 CSV，写到**当前磁盘项目**内的相对路径 | material-takeoff |
| `struct.quantity_takeoff` | read | 默认 | 按组汇总当前结构项目文档的工程量：每组（或指定组）的构件数、外表面积(m²)、内表面积(m²)、体积(m³)、重量(kN)与质量(t) | quantity-takeoff |
| `struct.quantity_takeoff_detail` | read | 默认 | 读取当前结构项目文档的工程量构件明细：每个构件的 id/名称/种类、截面/材料、长度、外表面积(m²)、内表面积(m²)、表面积是否可用、体积(m³)、重量(kN)、质量(t… | quantity-takeoff |
| `struct.export_quantity_takeoff` | irreversible | 默认 | 把当前工程量视图（summary 按组汇总 / details 按构件明细）导出为 CSV，写到当前磁盘项目内的相对路径 | quantity-takeoff |
| `struct.list_storeys` | read | 需安装多高层结构 Addon（@building-in-one/bio-bundle-addon-struct-multistory）后可用 | 列出当前结构文档的全部楼层编组（显式 attributes.storey 与兼容规则 storey 组）：名称、成员/节点数、Z 标高范围、塔号、层序，以及显式编组按节点 Z… | multistory |
| `struct.set_storey_groups` | reversible | 需安装多高层结构 Addon（@building-in-one/bio-bundle-addon-struct-multistory）后可用 | 把已有显式编组指定/更新/取消为楼层编组（写入或删除 attributes.storey）：每个 assignment 给 groupId 与 elevation/heigh… | multistory |
| `struct.propose_storeys` | reversible | 需安装多高层结构 Addon（@building-in-one/bio-bundle-addon-struct-multistory）后可用 | 按当前模型节点 Z 标高聚类自动划层：批量创建显式楼层编组（写入 memberIds、jointIds 与 attributes.storey，保留原有显式编组不动） | multistory |
| `struct.storey_metrics` | read | 需安装多高层结构 Addon（@building-in-one/bio-bundle-addon-struct-multistory）后可用 | 读取按塔号/楼层/工况组织的结构化楼层指标：构件数、标高/层高、层顶节点数、合向与 X/Y 分向最大/平均位移与位移比、层间位移角与 1/θ、跳过原因（未收敛/包络/缺节点/… | multistory |
