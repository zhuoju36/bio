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
