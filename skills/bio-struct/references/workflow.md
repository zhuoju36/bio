# BiO 结构无头工作流与排错参考（自动生成，请勿手改）

> 由 `scripts/gen-ai-tools-manual.mjs --emit-skills` 从 `docs/ai-tools/{overview,modeling-workflow,errors-troubleshooting}.md` 合并生成。
> 修改领域说明请直接编辑 `docs/ai-tools/*.md` 后运行 `pnpm docs:ai-tools`。

---

<!-- source: docs/ai-tools/overview.md -->

# AI 工具手册总览：对象模型、工具全景与读写语义

> 先看这一篇：弄清文档对象之间怎么引用、哪些工具读、哪些工具写、写操作何时真正生效。

## 1. 手册怎么用

- 手册回答“什么时候用哪个、怎么组合、坑在哪、失败怎么修”，**不复制参数表**；参数与必填项一律**以工具 schema 为准**。
- 不确定流程时先 `help.list` 列主题，再 `help.get` 取对应篇章；不要凭记忆拼跨工具流程。
- 手册由仓库 `docs/ai-tools/*.md` 维护，`pnpm check:ai-tools` 校验工具名与主题覆盖；工具变更必须同步手册。

## 2. 文档对象模型（回答“改这个会连带什么”）

文档模型是 **v9**（joints 一等实体，材料和截面对象化）；打开**只接受 v9**：v8 及更早版本显式报 `format-version-unsupported`，不再自动迁移；新文档只写 v9。

1. **节点 joint 是文档实体，有持久 id**：`joints[]` 是唯一几何来源（`{id, coords, name?}`）。构件不存坐标，只存 `joints`（joint id 的有序数组）：frame 2 个、surface 3 / 4 个、solid 4 / 6 / 8 个、Link 2 个。**移动 / 删除 / 锚定都按 joint id**。
2. **坐标只是创建与显示用语**：`struct.add_member` 允许给 `points` 创建框架（服务端按 1e-6 m 容差复用或新建 joint），之后改几何必须用 `joints`。`struct.get_document` 的构件摘要给 **`joints`（joint id）**；节点清单用 `struct.list_joints`（**返回 joint id + 坐标 + 引用摘要**），单个构件的 `joints` / `jointCoords` 用 `struct.get_member` 取。
3. **支座、结点荷载、强制位移锚在 joint id**（`{joint}`）；构件移动 / 删除后它们仍锚在同一个节点。支座写工具只接受 joint id；结点荷载既可直接给 `joint`，也可给 `{member,end}` 由服务端换算（落库仍是 joint，不存 `member-end`）。
4. **连接 Link 是 `members[kind:'link']`**（AI 仍用 `struct.add_link` / `update_link` / `delete_link` 操作），两端是 `joints:[i,j]`；刚性连接 `masterJoint` / `slaveJoint` 也是 joint id。二者都不挂在构件上。
5. **编组成员**：构件 / 连接用对象侧 `groupIds`；节点成员是组侧 **`jointIds`**（joint id，去重升序），不再是坐标。施工阶段只激活构件。
6. **孤立节点 = 没有被任何构件 / 连接 / 编组引用的 joint**（v7 起删除 `isolatedNodes` 字段）：可以画构件、建 Link、被移动；仍被引用时删除会整条拒绝并列出引用方。
7. **分析模型与结果都是派生物**：结果不入文档，按 `inputHash` 绑定；文档一变，旧结果即过期。

> 旧字段（`points` / `corners` / `vertices`、`{member,end}`、`nodeRefs`、`isolatedNodes`）
> 已不是现行契约：编辑端点会以 `legacy-v6-edit-removed` 显式拒绝，工具输出也不再以它们为身份。
> 看到这些字段说明调用的是旧宿主 / 旧脚本，请改按 joint id 处理。

## 3. 工具全景（按用途，真实名）

- 手册：`help.list`、`help.get`。
- 选择集：`struct.query_selection`（读当前选择集的构件 / 节点 / 连接 / 轴线 id）、`struct.select_objects`（替换会话选择；`clear:true` 清空；不改文档）。
- 读文档/定位：`struct.get_document`（小文档摘要）、`struct.get_document_sample`（计数 + 前 N 个样本 + 字段特征）、`struct.get_document_stats`（分组/范围/异常）、`struct.query_document`（筛选/排序/分页）、`struct.get_member`、`struct.list_joints`、`struct.list_loads`、`struct.list_definitions`、`struct.query_result`、`struct.validate`（只读文档校验，返回 issues）。
- 定义（材料/截面/样式/工况/组合）：`struct.add_material` / `struct.update_material` / `struct.delete_material`、`struct.add_section` / `struct.update_section` / `struct.delete_section`、`struct.add_load_pattern` / `struct.update_load_pattern` / `struct.delete_load_pattern`、`struct.add_load_case` / `struct.update_load_case` / `struct.delete_load_case`、`struct.add_combination` / `struct.update_combination` / `struct.delete_combination`。
- 几何移动与旋转：`struct.translate_members`（整体或指定构件平移；可选 `mode` 联动/拆开）、`struct.move_joint`（移动一个节点 joint，所有引用一起动）、`struct.rotate_members`（绕任意轴旋转，角度用度）。
- 构件：`struct.add_member`、`struct.update_member`、`struct.update_members`、`struct.delete_members`。
- 荷载：`struct.add_load`、`struct.update_load`（补丁语义改一条荷载，含面荷载 `transfer` 导荷）、`struct.add_span_point_load`（跨内集中力，自动打断构件）、`struct.remove_load`。
- 求解/验算/结果：`struct.check`、`struct.capacity`、`struct.query_result`（**默认求解只由用户点击/命令触发，AI 不调用求解工具**；宿主显式设置 `BIO_ALLOW_AGENT_SOLVE=1` 后，可经工具网关调用 `struct.run` / `struct.run_staged` 做受控自动求解，走正式求解后端）。`struct.query_result` / `struct.run` 会给出 `complete` / `runSummary`：`stale=false` 不代表算完了，必须看失败/未运行工况与缺失组合。
- 历史：`struct.undo`、`struct.redo`。
- 项目与导出：`struct.create_workspace`（新建磁盘项目，不自动打开）、`struct.open`、`struct.save`、`struct.export_results`、`struct.export_model`。
- 模型锁：`struct.set_model_lock`（锁定）、`struct.unlock_model`（解锁；有可用结果时先删除结果）。

## 4. 读取顺序（先读后写，证据不足就停在只读阶段）

1. `struct.query_result`：有没有结果、是否过期、能否分析。避免引用旧数值。用户说“选中的”时先 `struct.query_selection` 取真实 id，再用编辑工具；要改变选择用 `struct.select_objects`。
2. **先看规模再读对象**：大文档先 `struct.get_document_sample` 看计数/前 N 个样本/字段特征，再用 `struct.get_document_stats` 看分组/范围/异常，最后用 `struct.query_document` 按特征筛选。小文档才用 `struct.get_document`：构件 id、工况/组合清单、各类计数；需要时用 `include` 附加节点/支座/荷载汇总。文档超过 **500 构件或 1000 条荷载**时 `struct.get_document` 会拒绝并提示这三个入口，不要循环分页绕过。
3. 改完模型或打开一份坏文档后，用 `struct.validate` 看**现在**还有没有 error（返回 issues 与计数）；有 error 时不要求解（默认求解由用户触发；宿主允许自动求解时也只修好后再调用 `struct.run`）。
4. 要改定义（材料/截面/样式/工况/组合）时先 `struct.list_definitions` 拿真实 id / 名字 / 参数，不要猜 id 或尺寸。
5. 按目标再用 `struct.get_member` / `struct.list_joints` / `struct.list_loads` 拿准确旧值与坐标。
6. 写之前想清楚“一条命令 = 一步撤销”；批量与整体操作优先用专用批量工具。

## 5. 写操作语义（确认、撤销、锁定）

- `impact: read` 直接执行；`reversible`（改内存文档、可一步 undo）由 AI 运行时自动应用；`irreversible`（写盘 / 建目录 / 改会话锁删结果）要求用户确认，AI 面板的策略层**不会自动应用**。
- 每个修改类工具调用**恰好记一步历史**；参数被拒绝时**不记步**，文档逐字节不变。
- 锁定或求解进行中，写工具会被拒绝；如实说明解锁/停止求解路径，**不要反复重试同一个调用**。
- 模型锁是**服务端会话态**（进程级，不随文档保存）：`struct.set_model_lock` 锁定、`struct.unlock_model` 解锁；解锁有可用结果时会先删除结果（不可撤销），需要用户确认。锁定期间只读与求解不受影响。
- `struct.undo` / `struct.redo` 与应用内 Ctrl+Z/Ctrl+Y 共用一份历史，本身不产生新步；锁与项目文件操作**不在**撤销栈里。
- 写工具之间不要拼“半成品”：中途失败会留下部分修改，正确做法是一次批量或专用移动命令。

## 6. 常见误用

- 用逐根 `struct.update_member` 拼“整体平移/节点移动”：会碎成 N 步历史，且共享节点会被拆开。见 `geometry-move`。
- 编造 id / 坐标 / 工况名：先 `struct.get_document_sample` / `struct.query_document` / 对应查询工具，不要猜；大文档不要一上来读整份。
- 用 `struct.get_document` 读 9800 构件：会被拒绝；先 sample/stats，再让用户给出按什么特征/分组看。
- 改完直接引用旧结果：默认先请用户点击求解重算，再读结果；宿主允许自动求解时，可调用 `struct.run` 重算后再读（不能用旧数值凑合）。
- 凭记忆断言“满足规范”：必须调用 `struct.check` 并读到 pass/skipped 的真实结论。

## 相关工具（真实名）

`help.list`、`help.get`、`struct.query_selection`、`struct.select_objects`、`struct.get_document`、`struct.get_document_sample`、`struct.get_document_stats`、`struct.query_document`、`struct.get_member`、`struct.list_joints`、`struct.list_loads`、`struct.list_definitions`、`struct.validate`、`struct.add_material`、`struct.update_material`、`struct.delete_material`、`struct.add_section`、`struct.update_section`、`struct.delete_section`、`struct.add_load_pattern`、`struct.update_load_pattern`、`struct.delete_load_pattern`、`struct.add_load_case`、`struct.update_load_case`、`struct.delete_load_case`、`struct.add_combination`、`struct.update_combination`、`struct.delete_combination`、`struct.query_result`、`struct.check`、`struct.translate_members`、`struct.rotate_members`、`struct.move_joint`、`struct.update_member`、`struct.update_members`、`struct.add_member`、`struct.delete_members`、`struct.delete_joint`、`struct.delete_joints`、`struct.add_load`、`struct.update_load`、`struct.remove_load`、`struct.undo`、`struct.redo`、`struct.create_workspace`、`struct.open`、`struct.save`、`struct.export_results`、`struct.export_model`、`struct.set_model_lock`、`struct.unlock_model`、`struct.capacity`

---

<!-- source: docs/ai-tools/modeling-workflow.md -->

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

---

<!-- source: docs/ai-tools/errors-troubleshooting.md -->

# 错误与排障：常见拒绝、错误码与下一步

> 工具失败是**领域结果**，不是异常：读 `{ ok:false, error, issues }` 修正后重试；同一个坏调用不要重复三次。

## 1. 先分清失败层级

- **200 + `{ok:false}`**：工具执行失败（参数不合法、没打开文档、结果过期、文档校验拒绝）。AI 应读 error/issues 自我修正。
- **4xx**：请求本身不成立——工具不存在、不属于当前 profile、未确认的写操作、参数不是对象。不要靠重试绕过。
- **异常/网络失败**：上游或服务端意外；重试一次仍失败就停下汇报，不要假装成功。

## 2. 参数类

- 写工具在客户端就校验必填项：缺参/空对象/null **不会生成提案卡**，直接回“缺少参数：…”。先补齐参数再调用。
- 参数名/枚举写错会列可用值；**参数以工具 schema 为准**，不要凭记忆改字段名。
- 数值不接受 NaN/Infinity/字符串；整数参数不接受小数；空数组不是“什么都不做”。
- 只读工具的空参由服务端给领域错误（例如 `struct.move_joint` 的坐标在文档里不存在），不要因此判定工具坏了。

## 3. 工具与能力类

| 错误码 | 含义 | 下一步 |
|---|---|---|
| `tool-unknown` | 工具不存在/已卸载 | 看动态上下文里的真实工具名，不要编 |
| `tool-not-in-profile` | 当前 profile 没这个能力 | 说明缺什么，让用户切换 profile |
| `tool-namespace-not-exposed` | 命名空间不经网关 | 客户端工具由浏览器执行；无头 CAD 未接 AI |
| `tool-client-only` | 服务端网关不执行客户端工具 | 由 AI 客户端直接调用 |
| `tool-confirmation-required` | 写操作未带用户确认 | 让用户点提案；`confirmed` 在请求体顶层，**不在 arguments** |

## 4. 锁定与求解进行中

- 锁定态：几何移动 → 422 `model-locked`（groups / dxf-apply 同约定）；构件 create/update/remove → 409 `model-locked`；只读与求解不受影响。
- 求解进行中：写操作被拒（`solve-in-progress`）；等求解结束或停止求解，不要反复重试。
- 锁只有两个 AI 入口：`struct.set_model_lock`（锁定）与 `struct.unlock_model`（解锁）。两者都是 `irreversible`（不在 `struct.undo` 里），需要用户确认，AI 面板不会自动应用；**不要**为了继续写而擅自解锁。
- 解锁会先删除**可用**求解结果（`POST /api/struct/results/clear` 同源）再解锁；结果删除不可撤销。没有可用结果（含 stale）时直接解锁、不删东西。求解进行中解锁会被拒绝（不清结果、不动锁）。
- “先解锁再重试”不是万能：锁定期间用户可能正在看结果，确认后再写；解锁后要数值必须请用户重新求解。

## 5. 没有文档 / 文档打不开

- 工具报“没有打开文档”时先 `struct.open` 打开工作区项目；当前没有可打开项目就问用户。
- 文档不可自洽会被拒绝打开并列出 error（如 `temperature-alpha-missing`）：改材料 α 或荷载 α 后再开。
- `analysisBlocked=true`：文档有 error，禁止求解/验算；修好后需重新打开文档才恢复。
- 只读打开坏文档用于查看问题，不等于可以求解。
- 不确定"现在还有没有 error"时调 `struct.validate`（只读、现算）：它返回全量计数与最多 200 条 issues（`truncated` 注明截断），`subject` 里的 `#id` 可直接用于 `struct.get_member`。

## 6. 悬空引用类

| 错误码 | 含义 | 修法 |
|---|---|---|
| `support-member-missing` | 支座锚的构件不存在 | 删除/改锚点；先 `struct.list_joints` 看现存锚点 |
| `link-dangling-endpoint` | Link 端点没有落在任何构件/节点 | 调整坐标或删连接；派生 warning 也要转告 |
| `rigid-link-anchor-missing` | 刚性连接端点找不到派生节点 | 让端点落在构件端/体块顶点，或先建节点 |
| `group-node-ref-dangling` | 组里的节点坐标找不到落点 | **warning**，可继续；在组面板删掉悬空引用 |
| `member-degenerate` | 构件两端重合（零长度） | 改坐标；检查移动是否造成端点重合 |

## 7. 派生/求解拒绝类

- 材料/截面引用失效：`member-section-missing` / `member-material-missing`；换成文档里存在的 id。
- 截面与几何不匹配：`section-kind-surface-used-by-frame`；换匹配截面。
- 温度：`temperature-alpha-missing`（材料/荷载都没给 α）、`temperature-solid-gradient-unsupported`、`solid-temperature-unsupported`。
- 面/实体/刚性连接路径：`surface-warped-unsupported`、`solid-linear-element-in-nonlinear`、`solid-analysis-unsupported`、`rigid-link-analysis-unsupported`；按消息给的替代路径改分析类型或单元。
- 构件释放与非线性：`member-release-in-nonlinear`；非线性下不要给释放。
- 矩阵奇异 `MATRIX_SINGULAR`：常见于 Link 只有刚度、没有其它约束，或结构几何不稳定；先查支座/连接，不要靠加大刚度硬压。

## 8. 结果与导出类

- `stale=true`：结果过期，只报过期不返回旧值；请用户重新求解（AI 不调用求解工具）。
- `struct.check` 失败：结果过期或没有成功结果；先请用户点击求解。全部跳过时 verdict=none，不得说通过。
- 导出结果失败：没结果/过期/多工况未指定 `case`；先重算并指定工况。含 RSA 的包络若返回 `envelope-incomplete`（`omissions` 非空或缺支/缺量/布局不符），不要手工补数——按错误原因补全逐模端力/反力能力或重新求解后再导出；不会截断或补 0。
- 路径被拒：绝对路径、`..`、反斜杠、隐藏目录、父目录不存在、指向 `project.json`；改用相对路径。

## 9. 排障纪律

- 第一次失败读原因；第二次换一个真正不同的修法；第三次仍失败就停下来汇报“卡在哪、缺什么”。
- 不要用 `struct.undo` 掩埋失败：失败通常不记步，撤销会撤掉上一条真实修改。
- 不要把异常原文直接甩给用户：翻译成“哪个对象、什么错、下一步怎么做”。
- 文档有既有 error 时，先说明是既有问题还是本次编辑引入的，再动手。

## 相关工具（真实名）

`struct.query_result`、`struct.get_document`、`struct.validate`、`struct.list_joints`、`struct.get_member`、`struct.check`、`struct.undo`、`struct.save`、`struct.export_results`、`struct.export_model`、`struct.set_model_lock`、`struct.unlock_model`、`help.list`、`help.get`
