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

## 2. 截面与材料（AI 只读，不建定义库）

- 当前工具面**没有新建/编辑截面或材料定义**的工具；`struct.get_document` 只给数量与既有构件引用的 id。
- 新建构件时**复用现有构件上的 `sectionId` / `materialId`**；用户需要新截面/新材料时，请他在工作台定义库中先建好。
- 截面与 kind 必须匹配：面截面不能给 frame，否则校验会拒绝并给出可用范围。

## 3. 几何（AI 可写，但能力有限）

- `struct.add_member` **只支持新建 frame（两点框架构件）**；面、体块要用工作台或导入。
- 端点会按 1e-6 m 容差对齐到已有节点；落点上的孤立节点在同一步被取代。
- 需要“先落点、后连构件”时用 `struct.add_joint`（孤立节点）；`struct.delete_joint` 只删孤立节点且检查引用。
- 先想清楚“节点是坐标簇”：同一坐标上的柱顶/梁端会共享节点；移动一个节点会带走所有引用。
- 新建一根构件 = 一步撤销；批量新建请一次一条命令，不要留下半成品。

## 4. 支座与连接（AI 可写）

- 支座锚在**构件端**：`struct.add_support` 用 `member + end`（不是结点 id），`struct.update_support` 是补丁式、`struct.delete_support` 按 id 删。孤立节点不能直接加支座——先连构件。
- 弹簧 / 沉降 / 局部轴的单位与约束见 `supports-links-rigidlinks`：弹簧 `N/m`、`N·m/rad`；沉降 `m`、`rad` 且是模型级基线。
- 两点线性弹簧用 `struct.add_link`（坐标对 + 6 个全局对角刚度，0 = 不连接）；真刚接用 `struct.add_rigid_link`（MPC），不要用大刚度 Link 冒充。
- AI 也能读：`struct.get_document` 的 `counts.supports` 与 `include:['supports']` 汇总，`struct.list_joints` 里锚在节点上的支座。
- 读不到某个节点的支座，不等于“没约束”：模型级支座可能锚在另一根共享同坐标的构件端上。
- 删除节点 / 连接前先看引用；被引用的节点删除会整条拒绝（见 `supports-links-rigidlinks` §5）。

## 5. 荷载样式（AI 可写）

- `struct.list_loads` 先看样式 id 与每条荷载的 `loadIndex`；荷载没有全局 id，按“样式 id + 下标”寻址。
- `struct.add_load` 追加一条（线荷载可用 `q` / `q2` 表达三角形 / 梯形）；`struct.add_span_point_load` 在构件跨内施加集中力（自动打断，一步撤销）；`struct.remove_load` 删除一条（后面的条目会前移，**不要缓存下标**）。
- 温度荷载的 α 缺省链：荷载显式 α → 构件材料 `alphaT` → 显式失败（不猜 0）。见 `loads-cases-combinations`。

## 6. 工况与组合（AI 只读）

- 工况类型（线性/非线性/模态/屈曲/时程/施工阶段等）与组合在文档里；**当前工具面没有建改工况/组合的工具**，用工作台或 HTTP。
- AI 能读：`struct.get_document` 的 `cases` / `combinations` 清单（名称、类型、引用数）。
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

`struct.open`、`struct.get_document`、`struct.query_result`、`struct.add_member`、`struct.add_joint`、
`struct.delete_joint`、`struct.add_support`、`struct.update_support`、`struct.delete_support`、
`struct.add_link`、`struct.update_link`、`struct.delete_link`、`struct.add_rigid_link`、
`struct.update_rigid_link`、`struct.delete_rigid_link`、`struct.list_loads`、`struct.add_load`、
`struct.remove_load`、`struct.run`、`struct.check`、`struct.list_joints`、`struct.get_member`
