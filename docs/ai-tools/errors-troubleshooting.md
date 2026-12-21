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
