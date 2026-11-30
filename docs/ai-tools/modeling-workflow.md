# 建模工作流：从空文档到可求解

> 按“读摘要 → 截面/材料 → 几何 → 支座 → 荷载样式 → 工况/组合 → 求解 → 结果 → 验算”推进；每一步先确认证据，再决定能不能写。

## 0. 先分清三种状态

- **没有文档**：`struct.open` 打开已有工作区项目；新建项目、导入图纸不在 AI 工具面。
- **有文档但不可分析**：`struct.query_result` 会报 `analysisBlocked` 与 error 数；先修文档，别急着求解。
- **有有效结果**：直接读结果；文档一改，结果立即过期。

## 1. 读摘要（必须先做）

- `struct.get_document` 给构件 id/kind/sectionId/materialId/points、荷载样式、工况与组合清单、各类计数。
- 大数据集用 `limit` + `offset` 分页；`kind` 只看一类；需要节点/支座/荷载汇总时用 `include`。
- 不要凭“用户说有一根 3 号梁”直接写；以真实 id 与坐标为唯一依据。

## 2. 截面与材料（AI 可写定义）

- 先用 `struct.list_definitions`（`kind:"material"` / `"frame-section"` / `"surface-section"`）拿真实 id、参数与既有引用。
- 定义可增改删：`struct.add_material` / `struct.update_material` / `struct.delete_material`、`struct.add_section` / `struct.update_section` / `struct.delete_section`。单位一律 SI（米、Pa、kg/m³、1/K）。
- 删除仍被构件引用的定义会**拒绝**并给引用数；先 `struct.update_member` 把引用改走，不要指望级联。
- 新建构件时也可**复用现有构件上的 `sectionId` / `materialId`**；截面与 kind 必须匹配：面截面不能给 frame，否则校验会拒绝并给出可用范围。
- 细节（形状参数键、面截面只有 thickness、补丁与 clear）见 `members-sections-materials`。

## 3. 几何（AI 可写，但能力有限）

- `struct.add_member` **只支持新建 frame（两点框架构件）**；面、体块、连接、刚性连接要用工作台或导入。
- 端点会按 1e-6 m 容差对齐到已有节点；落点上的孤立节点在同一步被取代。
- 先想清楚“节点是坐标簇”：同一坐标上的柱顶/梁端会共享节点；移动一个节点会带走所有引用。
- 新建一根构件 = 一步撤销；批量新建请一次一条命令，不要留下半成品。

## 4. 支座（AI 只读）

- 当前工具面**没有支座编辑工具**；支座在工作台/HTTP 端点编辑。
- AI 能读：`struct.get_document` 的 `counts.supports` 与 `include:['supports']` 汇总，`struct.list_joints` 里锚在节点上的支座。
- 读不到某个节点的支座，不等于“没约束”：模型级支座可能锚在另一根共享同坐标的构件端上。

## 5. 荷载样式（AI 可写）

- 整条样式的新建 / 改名 / 删除用 `struct.add_load_pattern` / `update_load_pattern` / `delete_load_pattern`；本节讲样式**内部**的荷载条目。
- `struct.list_loads` 先看样式 id 与每条荷载的 `loadIndex`；荷载没有全局 id，按“样式 id + 下标”寻址。
- `struct.add_load` 追加一条（线荷载可用 `q` / `q2` 表达三角形 / 梯形）；`struct.add_span_point_load` 在构件跨内施加集中力（自动打断，一步撤销）；`struct.remove_load` 删除一条（后面的条目会前移，**不要缓存下标**）。
- 温度荷载的 α 缺省链：荷载显式 α → 构件材料 `alphaT` → 显式失败（不猜 0）。见 `loads-cases-combinations`。

## 6. 工况与组合（AI 可写）

- 三层都可写：样式 `struct.add_load_pattern` / `update_load_pattern` / `delete_load_pattern`，工况 `struct.add_load_case` / `update_load_case` / `delete_load_case`，组合 `struct.add_combination` / `update_combination` / `delete_combination`。
- 工况按**名字**识别、不支持改名；组合按名字识别、允许改名。工况的 `loads` 按**样式名**引用，不是样式 id。
- 删除仍被引用的样式（被工况引用）或工况（被组合 / 续算链引用）会拒绝并列出引用；先改引用再删。
- 只读清单：`struct.get_document` 的 `cases` / `combinations`，或 `struct.list_definitions` 的完整定义。
- 工况名是求解与导出的入口；写 `struct.run` 的 `caseName` 前先确认拼写。

## 7. 求解与结果

- `struct.run` 跑全部工况与组合，返回 inputHash、派生指纹与各工况摘要；`caseName` 只调试用。
- 求解前确认：文档无 error、支座/荷载齐全、截面材料引用有效。失败时读错误码，不要重试同一个坏模型。
- 结果读取与过期判定见 `analysis-results`。

## 8. 验算（计算 ≠ 验算）

- `struct.check` 基于**最近一次成功求解**的结果跑规范验算；结果过期会显式失败，先重算。
- 三态结论：通过 / 不通过 / 跳过。全部跳过时 verdict 是 `none`，**不得渲染成通过**。
- 没有调用验算工具就读到 pass 前，不要写“满足规范”。

## 9. 汇报口径

- 改了什么、涉及几个构件、旧结果是否过期、下一步要用户做什么（建截面/补支座/重算/验算）。
- 数值带单位与来源（工况/组合/工具）；未求解或未验算就明说。

## 相关工具（真实名）

`struct.open`、`struct.get_document`、`struct.list_definitions`、`struct.add_material`、`struct.update_material`、`struct.delete_material`、`struct.add_section`、`struct.update_section`、`struct.delete_section`、`struct.add_load_pattern`、`struct.update_load_pattern`、`struct.delete_load_pattern`、`struct.add_load_case`、`struct.update_load_case`、`struct.delete_load_case`、`struct.add_combination`、`struct.update_combination`、`struct.delete_combination`、`struct.query_result`、`struct.add_member`、`struct.list_loads`、`struct.add_load`、`struct.remove_load`、`struct.run`、`struct.check`、`struct.list_joints`、`struct.get_member`
