# AI 工具手册总览：对象模型、工具全景与读写语义

> 先看这一篇：弄清文档对象之间怎么引用、哪些工具读、哪些工具写、写操作何时真正生效。

## 1. 手册怎么用

- 手册回答“什么时候用哪个、怎么组合、坑在哪、失败怎么修”，**不复制参数表**；参数与必填项一律**以工具 schema 为准**。
- 不确定流程时先 `help.list` 列主题，再 `help.get` 取对应篇章；不要凭记忆拼跨工具流程。
- 手册由仓库 `docs/ai-tools/*.md` 维护，`pnpm check:ai-tools` 校验工具名与主题覆盖；工具变更必须同步手册。

## 2. 文档对象模型（回答“改这个会连带什么”）

1. **构件 member 拥有几何**：frame 用 `points` 两端；surface 用角点；solid 用顶点。梁/柱/墙/板是特化角色，不是通用 kind。
2. **节点 joint 是坐标簇，不是实体**：文档层没有节点对象，节点是构件端点/角点/顶点、Link 与刚性连接端点、孤立节点按坐标（1e-6 m 容差）合并出来的簇。移动一个节点会同时移动所有引用。
3. **支座与结点荷载锚在构件端**（member + end），不锚在裸坐标上；构件移动后它们随端点移动。
4. **连接 Link 与刚性连接有自己的坐标对**，不挂在构件上；孤立节点只是绘图锚点，不参与分析。
5. **编组成员存在对象一侧**：构件/连接用 `groupIds`，节点在组侧用坐标引用；施工阶段只激活构件。
6. **分析模型与结果都是派生物**：结果不入文档，按 `inputHash` 绑定；文档一变，旧结果即过期。

## 3. 工具全景（按用途，真实名）

- 手册：`help.list`、`help.get`。
- 读文档/定位：`struct.get_document`、`struct.get_member`、`struct.list_joints`、`struct.list_loads`、`struct.query_result`。
- 几何移动与旋转：`struct.translate_members`（整体或指定构件平移；可选 `mode` 联动/拆开）、`struct.move_joint`（移动一个坐标簇）、`struct.rotate_members`（绕任意轴旋转，角度用度）。
- 构件：`struct.add_member`、`struct.update_member`、`struct.update_members`、`struct.delete_members`。
- 节点：`struct.add_joint`（孤立节点/后续画构件）、`struct.delete_joint`（按坐标删，检查引用）。
- 边界条件：`struct.add_support` / `struct.update_support` / `struct.delete_support`（锚在构件端）、
  `struct.add_link` / `struct.update_link` / `struct.delete_link`（两点线性弹簧）、
  `struct.add_rigid_link` / `struct.update_rigid_link` / `struct.delete_rigid_link`（两点 MPC）。
- 荷载：`struct.add_load`、`struct.add_span_point_load`（跨内集中力，自动打断构件）、`struct.remove_load`。
- 求解/验算/结果：`struct.run`、`struct.run_staged`、`struct.check`、`struct.capacity`。
- 历史：`struct.undo`、`struct.redo`。
- 项目与导出：`struct.open`、`struct.save`、`struct.export_results`、`struct.export_model`。

## 4. 读取顺序（先读后写，证据不足就停在只读阶段）

1. `struct.query_result`：有没有结果、是否过期、能否分析。避免引用旧数值。
2. `struct.get_document`：构件 id、工况/组合清单、各类计数；需要时用 `include` 附加节点/支座/荷载汇总。
3. 按目标再用 `struct.get_member` / `struct.list_joints` / `struct.list_loads` 拿准确旧值与坐标。
4. 写之前想清楚“一条命令 = 一步撤销”；批量与整体操作优先用专用批量工具。

## 5. 写操作语义（确认、撤销、锁定）

- `impact: read` 直接执行；`reversible`（只改内存文档、可一步 undo）由 P273 策略**自动应用**，
  不需要逐条确认；`irreversible`（写盘 / 导出 / 打开）仍需用户确认。调用返回前不要声称“已修改”。
- 每个修改类工具调用**恰好记一步历史**；参数被拒绝时**不记步**，文档逐字节不变。
- 锁定或求解进行中，写工具会被拒绝；如实说明解锁/停止求解路径，**不要反复重试同一个调用**。
- `struct.undo` / `struct.redo` 与应用内 Ctrl+Z/Ctrl+Y 共用一份历史，本身不产生新步。
- 写工具之间不要拼“半成品”：中途失败会留下部分修改，正确做法是一次批量或专用移动命令。

## 6. 常见误用

- 用逐根 `struct.update_member` 拼“整体平移/节点移动”：会碎成 N 步历史，且共享节点会被拆开。见 `geometry-move`。
- 编造 id / 坐标 / 工况名：先 `struct.get_document` 或对应查询工具，不要猜。
- 改完直接引用旧结果：先 `struct.run` 重算，再读结果。
- 凭记忆断言“满足规范”：必须调用 `struct.check` 并读到 pass/skipped 的真实结论。

## 相关工具（真实名）

`help.list`、`help.get`、`struct.get_document`、`struct.get_member`、`struct.list_joints`、`struct.list_loads`、`struct.query_result`、`struct.run`、`struct.check`、`struct.translate_members`、`struct.rotate_members`、`struct.move_joint`、`struct.add_joint`、`struct.delete_joint`、`struct.update_member`、`struct.update_members`、`struct.add_member`、`struct.delete_members`、`struct.add_support`、`struct.update_support`、`struct.delete_support`、`struct.add_link`、`struct.update_link`、`struct.delete_link`、`struct.add_rigid_link`、`struct.update_rigid_link`、`struct.delete_rigid_link`、`struct.add_load`、`struct.remove_load`、`struct.undo`、`struct.redo`、`struct.open`、`struct.save`、`struct.export_results`、`struct.export_model`、`struct.run_staged`、`struct.capacity`
