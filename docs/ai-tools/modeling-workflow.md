# 建模工作流：从空文档到可求解

> 按“读摘要 → 截面/材料 → 几何 → 支座 → 荷载样式 → 工况/组合 → 求解 → 结果 → 验算”推进；每一步先确认证据，再决定能不能写。

## 0. 先分清三种状态

- **没有文档**：`struct.open` 打开已有工作区项目；要从零开始就先 `struct.create_workspace` 建空项目（磁盘目录 + 空白 `project.json`，不会自动打开），再 `struct.open`。导入图纸不在 AI 工具面。
- **有文档但不可分析**：`struct.query_result` 会报 `analysisBlocked` 与 error 数；先修文档，别急着求解。
- **有有效结果**：直接读结果；文档一改，结果立即过期。

## 1. 读摘要（必须先做）

- **先判断规模**：`struct.get_document_sample` 给计数、前 N 个样本与字段特征；`struct.get_document_stats` 给分组/范围/异常。大文档不要一上来 `struct.get_document`：超过 **500 构件或 1000 条荷载**会被拒绝。
- 定位具体对象用 `struct.query_document`：`collection` + `where`（kind/sectionId/materialId/patternId…）+ `sortBy`/`order` + 分页；只回一页与总数。让用户给出“按什么特征/分组看”，不要用循环翻页把整份文档拉进上下文。
- 小文档才用 `struct.get_document`：构件 id/kind/sectionId/materialId/**joints（joint id）**、荷载样式、工况与组合清单、各类计数；`kind` 只看一类，需要节点/支座/荷载汇总时用 `include`（`joints` 返回 id + 坐标）。构件引用了哪些 joint 用 `struct.get_member` 的 `joints` / `jointCoords` 取，节点清单用 `struct.list_joints`。
- 不要凭“用户说有一根 3 号梁”直接写；以真实 id 与坐标为唯一依据。

## 1b. 当前选择集（AI 可读写会话选择）

- 用户说“选中的 / 当前选择”时，先用 `struct.query_selection` 读取选择集：返回 `memberIds`（构件）、`jointIds`（节点）、`linkId`（连接）、`axisIds`（轴线）与摘要；**不要猜 id**。选择集超过 500 个对象时会带 `truncated:true`，不要把截断后的 id 当成全部选择。
- 需要让用户看到选择、或改变当前选择时用 `struct.select_objects`：传 `memberIds` / `jointIds`（两类可同时）或单独传 `linkId` / `axisIds`，会**替换**当前选择；传 `clear:true` 清空。它只改会话选择，不改文档、不入 undo、不写结果。
- 隐藏 / 不存在 / 类型不符的 id 会放进 `ignored` 并说明原因；全部不可选时失败且保持原选择。选择集读写的口径由当前结构视口落地，模型树 / 属性面板 / AI 动态上下文看到同一份选择。
- 对选择集中的对象继续编辑时，把 `struct.query_selection` 返回的真实 id 传给 `struct.delete_members` / `struct.translate_members` / `struct.update_member` 等工具；这些工具仍各自校验锁定与参数，不会因为“来自选择”而放宽。

## 2. 校验文档（`struct.validate`）

- 改完模型、或打开一份宽松打开的坏文档后，先 `struct.validate`：它按当前特化插件**现算** issues，返回 `ok` / `errorCount` / `warningCount` / `issues`（code / severity / message / subject）。
- 有 error 时求解会被拒绝；按 `subject`（如 `#12`）定位构件，按 `code` 判断修法，修完再 `struct.validate` 复核。
- `analysisBlocked=true` 表示文档是宽松打开的、分析禁令仍在；修好后要重新 `struct.open` 才能恢复求解。
- 只读：不改文档、不进撤销栈、不需要确认。要判断"满足规范"仍用 `struct.check`（计算 ≠ 验算）。

## 3. 截面与材料（AI 可写定义）

- 先用 `struct.list_definitions`（`kind:"material"` / `"frame-section"` / `"surface-section"`）拿真实 id、参数与既有引用。
- 定义可增改删：`struct.add_material` / `struct.update_material` / `struct.delete_material`、`struct.add_section` / `struct.update_section` / `struct.delete_section`。单位一律 SI（米、Pa、kg/m³、1/K）。
- 删除仍被构件引用的定义会**拒绝**并给引用数；先 `struct.update_member` 把引用改走，不要指望级联。
- 新建构件时也可**复用现有构件上的 `sectionId` / `materialId`**；截面与 kind 必须匹配：面截面不能给 frame，否则校验会拒绝并给出可用范围。
- 细节（形状参数键、面截面只有 thickness、补丁与 clear）见 `members-sections-materials`。

## 4. 几何（AI 可写，但能力有限）

- `struct.add_member` **只支持新建 frame（两点框架构件）**；面构件用 `struct.add_surface_member`（3 / 4 个角点）、体块用 `struct.add_solid_member`（4 或 8 个已有 joint）、索用 `struct.add_cable_member`（2 个 joint + 索截面 + 可选 `prestrain`）；连接与刚性连接要用工作台或导入。
- 新建时给 `points` 两个端点即可：服务端按 1e-6 m 容差复用 / 新建 **joint**，落库是 joint 身份（响应带 `joints`）。之后的改几何只能按 joint id，不再接受 `points` 补丁。
- 同一坐标上的柱顶/梁端会复用同一个 joint；移动 / 删除一个 joint 会带走所有引用。构件引用了哪些 joint 用 `struct.get_member` 的 `joints` 查，节点清单用 `struct.list_joints` 看 **joint id**、坐标与引用摘要。
- 新建一根构件 = 一步撤销；批量新建请一次一条命令，不要留下半成品。

## 4b. 轴线对象（AI 可写，ADR-0070）

- 轴线是一等文档对象（`line` / `polyline` / `arc` / `ellipse` / `nurbs-curve` / `polycurve`），id 由服务端水位线分配；**不要自己编 id**。先用 `struct.axis_list` 读 `{ count, nextAxisId, axes }`，默认带完整曲线；只要看规模时传 `includeCurve:false`，返回 `kind` 与 `curveSummary`（点数量 / 是否闭合），不塞控制点。
- `struct.axis_create` 一次追加 1..N 条（`axes:[{ name?, curve, visible? }]`），**一条请求 = 一条 undo**，返回 `createdIds / nextAxisId / summary`；服务端校验失败时 `issues` 原文返回。
- `struct.axis_update` 按正整数 id 改 `patch`（`name` / `curve` / `visible`，非空对象）；`struct.axis_delete` 按 id 删一条（**不级联**构件 / 节点，一条 undo）。
- 写成功后工具自己重读文档快照，视口轴线叠加层立即更新；生成对话框里的「参照：N 条轴线」只画 `visible=true` 的轴线，**不参与生成**、不改预演参数。
- 隐藏某条轴线用 `struct.axis_update` 的 `{ visible:false }`（文档字段），不是删掉；要恢复显示再写 `{ visible:true }`。

## 5. 支座与结点局部系（AI 可写）

- 支座是**结点属性**（ADR-0057）：`struct.set_joint_support` 设 / 换 / 移除（`remove:true`），没有独立支座 id、也没有 `add_support` / `update_support` / `delete_support`。joint id 用 `struct.list_joints` / `struct.get_member` 的 `joints` 或 `struct.add_joint` 的返回值取；`struct.list_joints` 的每个结点直接带 `support` / `csys` / `mass`。
- 局部坐标系也是结点属性：`struct.set_joint_csys` 设置右手单位正交基（`{x,y,z}` 三行方向余弦），`remove:true` 清除。它同时决定该结点上支座分量、节点荷载分量、强制位移分量的坐标系；`direction:"gravity"` 恒全局。
- 结点附加质量也是结点属性：`struct.set_joint_mass` 写 `mass:[mX,mY,mZ,rX,rY,rZ]`（kg / kg·m²），`remove:true` 清除。它对全部模态 / 时程 / 反应谱工况生效，不再放在质量源里。
- 一次写 = 一步撤销；读不到某个节点的支座，不等于“没约束”——先 `struct.list_joints` 看它的 `support`。
- Link / 刚性连接同理：`struct.add_link` / `update_link` / `delete_link`、`struct.add_rigid_link` / `update_rigid_link` / `delete_rigid_link`；细节见 `supports-links-rigidlinks`。

## 6. 荷载样式（AI 可写）

- 整条样式的新建 / 改名 / 删除用 `struct.add_load_pattern` / `update_load_pattern` / `delete_load_pattern`；本节讲样式**内部**的荷载条目。
- `struct.list_loads` 先看样式 id 与每条荷载的 `loadIndex`；荷载没有全局 id，按“样式 id + 下标”寻址。
- `struct.add_load` 追加一条（线荷载可用 `q` / `q2` 表达三角形 / 梯形）；`struct.update_load` 用补丁语义改一条既有荷载（面荷载可改 `transfer` 导荷目标 / 分布，`clear:["transfer"]` 清回旧文档默认；不能改 `kind`）；`struct.add_span_point_load` 在构件跨内施加集中力（自动打断，一步撤销）；`struct.remove_load` 删除一条（后面的条目会前移，**不要缓存下标**）。
- 面荷载导荷（ADR-0077）：`transfer.target` = `shell` / `frames` / `joints`；只有 `frames` 接受 `distribution`（新写入必须显式 `one-way` / `two-way`，`auto` 仅旧文档兼容）；只导荷虚面不能 `target='shell'`。详见 [loads-cases-combinations](loads-cases-combinations.md) §5.2。
- 显式忽略（ADR-0087 / ADR-0091）：温度 / 应变荷载可设 `ignored: true`，派生跳过该条并保留在文档中，文档校验给 warning；忽略荷载不再禁用「构件设计」页签。`struct.update_load` 可用 `ignored:false` 或 `clear:["ignored"]` 恢复。不要把 ignored 当作用来掩盖字段 / 数值错误的通用手段。
- 自动忽略（ADR-0089 / ADR-0091）：温度 / 应变荷载落在无派生单元或单元 / 分析类型不支持的构件上时，派生层**整条跳过并给 `*-load-auto-ignored` warning**（不写 `ignored`、不改文件）；数据错误（数值 / 缺 α / 重复 / 引用等）仍硬失败。自动忽略 warning 不再禁用设计页签。
- 温度荷载的 α 缺省链：荷载显式 α → 构件材料 `alphaT` → 显式失败（不猜 0）。见 `loads-cases-combinations`。

## 7. 工况与组合（AI 可写）

- 三层都可写：样式 `struct.add_load_pattern` / `update_load_pattern` / `delete_load_pattern`，工况 `struct.add_load_case` / `update_load_case` / `delete_load_case`，组合 `struct.add_combination` / `update_combination` / `delete_combination`。
- 工况按**名字**识别、不支持改名；组合按名字识别、允许改名。工况的 `loads` 按**样式名**引用，不是样式 id。
- 删除仍被引用的样式（被工况引用）或工况（被组合 / 续算链引用）会拒绝并列出引用；先改引用再删。
- 只读清单：`struct.get_document` 的 `cases` / `combinations`，或 `struct.list_definitions` 的完整定义。
- 工况名是求解与导出的入口；请用户求解前，确认工况名拼写（求解不是 AI 的动作）。

## 8. 求解与结果

- 用户点击求解后，结果按 inputHash、派生指纹与各工况摘要给出；AI 只读取这些结果，不触发求解。
- 求解前确认：文档无 error、支座/荷载齐全、截面材料引用有效。失败时读错误码，不要重试同一个坏模型。
- 结果读取与过期判定见 `analysis-results`。

## 9. 验算（计算 ≠ 验算）

- `struct.check` 基于**最近一次成功求解**的结果跑规范验算；结果过期会显式失败，先重算。
- 三态结论：通过 / 不通过 / 跳过。全部跳过时 verdict 是 `none`，**不得渲染成通过**。
- 没有调用验算工具就读到 pass 前，不要写“满足规范”。

## 10. 汇报口径

- 改了什么、涉及几个构件、旧结果是否过期、下一步要用户做什么（建截面/补支座/重算/验算）。
- 数值带单位与来源（工况/组合/工具）；未求解或未验算就明说。

## 相关工具（真实名）

`struct.create_workspace`、`struct.open`、`struct.validate`、`struct.query_selection`、`struct.select_objects`、`struct.get_document`、`struct.get_document_sample`、`struct.get_document_stats`、`struct.query_document`、`struct.list_definitions`、`struct.set_joint_support`、`struct.set_joint_csys`、`struct.set_joint_mass`、`struct.add_material`、`struct.update_material`、`struct.delete_material`、`struct.add_section`、`struct.update_section`、`struct.delete_section`、`struct.add_load_pattern`、`struct.update_load_pattern`、`struct.delete_load_pattern`、`struct.add_load_case`、`struct.update_load_case`、`struct.delete_load_case`、`struct.add_combination`、`struct.update_combination`、`struct.delete_combination`、`struct.query_result`、`struct.add_member`、`struct.list_loads`、`struct.add_load`、`struct.update_load`、`struct.remove_load`、`struct.check`、`struct.list_joints`、`struct.get_member`、`struct.axis_list`、`struct.axis_create`、`struct.axis_update`、`struct.axis_delete`
