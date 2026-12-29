# 钢结构设计：首选项、设计组、构件覆盖项与查结果

> 钢结构设计插件（`bio-plugin-steel-design`）是独立包：设计参数存插件自有 sidecar，不写基础结构文档。AI 能读状态、改首选项/设计组/覆盖项、查已运行结果；**运行验算只能由用户点 Ribbon「构件设计 → 钢结构 → 运行验算」触发**，没有对应的 AI 工具。

## 1. 先分清四层数据

| 层 | 存在哪 | 谁改 | 说明 |
|---|---|---|---|
| 结构文档 `ProjectDocument` | `project.json` / 工作台 | 结构插件 / `struct.*` 工具 | 几何、截面、材料、荷载、组合；钢结构插件**不改** |
| 求解结果 `AnalysisRun` | 工作台内存 / 结果文件 | `struct.run`（用户触发） | 按 `inputHash` 绑定；过期后钢结构验算拒绝用旧结果 |
| 钢结构设计参数 | `<DATA_DIR>/steel-design/<guid>.json` | `steel.*` 写工具 | 首选项 / 设计组 / 构件覆盖项 |
| 钢结构验算结果 | 插件内存 | 用户点「运行验算」 | 不暴露给 AI 运行；只能 `steel.query_results` 读 |

## 2. 读状态（`steel.get_state`）

- 返回首选项、设计组、构件覆盖项、框架构件清单、最近一次验算结果（若有）、sidecar 校验问题。
- 没有结果时 `result: null`，`resultStale` 说明是"从没运行"还是"运行后文档/结果变了"。
- 不要为了"看看能不能算"调用 `steel.get_state` 之后又反复催用户；先读状态，再告诉用户下一步是求解还是点运行验算。

## 3. 首选项（`steel.update_preferences`）

- 规范版本固定 GB 50017-2017（含 2019-07 勘误）；没有"换规范"参数。
- 可改：结构体系、抗震设防类别、默认抗震等级、默认 Kx/Ky/Kz、默认 Lx/Ly/Lz、默认 Cb/βmx/βmy/βt、默认截面分类、默认稳定曲线、D/C 限值、是否考虑抗震调整、高层开关。
- 只改给出的字段；写盘操作需要用户确认。
- **默认抗震等级是「非抗震」**：不做 GB 50011 8.3.2 / JGJ 99 7.4.1 的抗震构造宽厚比。用户明确要求抗震设计时再设一级–四级。
- `dcLimit` 只能在 0.5–1.0：用户可比规范更严，不能更松。

## 4. 设计组（`steel.list_design_groups` / `steel.save_design_group` / `steel.delete_design_group`）

- 设计组 = 组名 + 构件集合 + **组级覆盖项**；解析优先级：构件覆盖 > 设计组 > 首选项（逐字段继承）。
- 一个构件只允许属于一个设计组；保存时会把重复构件从其它组移除。
- 组 id / 名称必须非空；`memberIds` 必须是当前文档里存在的正整数构件 id。
- 组级覆盖项写在 `overrides`：键是构件 id 字符串，值是该构件的覆盖字段（K/L、Cb/Cm、β、截面分类、设计截面、抗震等级、受力角色 `memberRole`、D/C 限值）。
- 删除组会一并删掉组级覆盖；构件级覆盖不受影响。

## 5. 构件覆盖项（`steel.get_member_design` / `steel.set_member_override` / `steel.clear_member_override`）

- 覆盖项是优先级最高的一层，适合"这根柱的计算长度/截面与组里不同"。
- `steel.get_member_design` 返回每个字段的「默认 / 设计组 / 构件覆盖 / 生效 / 来源」，回答"这个 Kx 从哪来"。
- `set_member_override` 只合并给出的字段；`null` 表示显式恢复自动（β 留空自动、L 留空取几何长度）。
- `memberRole`：`auto`（默认）/ `column` / `beam` / `chord` / `brace`。`column`/`beam` 按第 8 章压弯/拉弯；`chord`/`brace`（桁架弦杆/支撑）的纯轴心站按第 7 章轴心受力（7.1.1/7.2.1/7.3.1/7.4.6），不套梁的 8.2.x 与 8.3.2；弯矩不可忽略时仍补第 8 章（截面 S5 时保留 8.4.x 处理，不按全截面通过）。
- 清除：给 `field` 只清该字段（恢复继承），不给则清全部；`clear_member_override.field` 枚举包含 `memberRole`。
- 写盘操作需要用户确认；不要连续多次改同一字段试探。

## 6. 查结果（`steel.query_results` / `steel.get_report`）

- 结果包含：每根构件的控制站/组合/判据/条文/D-C、summary、整根跳过的构件原因、体系级 skipped 项（层间位移）、报告限制。
- `steel.get_state` / `steel.query_results` 读的是轻量 overview：每根构件只带控制项/角色/警告，不含站×组合明细；完整逐站/判据走 `/api/steel/query` 或 `/api/steel/detail`（单构件按需重算），全量文本走 `steel.get_report`。
- summary：`passedMemberCount` / `failedMemberCount` 是构件级（分母为 `checkedMemberCount`，另有未检数），`passCount` / `failCount` / `failedCheckEntryCount` 是判据条目级；UI 主指标显示构件级通过/失败。
- 没有结果或结果过期时工具返回可操作原因：**不要自己求解**，让用户先 `struct.run`（求解）再点「构件 → 钢结构 → 运行验算」。
- `steel.get_report` 只导出**已运行**的结果（markdown / csv / html 文本），不会触发验算。

## 7. 首版范围（不适用项必须明说）

- 只做 H 型钢 / 箱形（含方管）/ 圆管，双轴对称、常截面、`beta = 0`。
- 压弯：GB 50017-2017 8.2.1（圆管单向）/ 8.2.5（H、箱形双向）；拉弯：8.1.1 强度。
- 轴心角色（`chord`/`brace`）：7.1.1 轴拉强度 / 7.2.1 轴压整体稳定 / 7.3.1 轴压局部稳定 / 7.4.6 受压容许长细比；`auto` 按几何 + 逐站/组合轴力弯矩占比判定并写 warnings。
- S1–S4 可用；压弯/受弯 S5 需要 8.4.2 有效截面法，首版显式拒绝；轴心角色在无显著弯矩的站不因表 3.5.1 的 S5 短接 7.x 检查（自动分类 S5 仅展示分类）；轴心角色有显著弯矩时仍保留 S5 的 8.4.x 处理。
- 抗震构造宽厚比 8.3.2 只在含地震作用的组合里施加；梁腹板限值随轴压比降到 ≤0 时按超出公式适用域 skipped（outOfDomain），不用哨兵硬判 fail；轴心角色不套梁柱 8.3.2。
- 不验算：节点/连接、抗剪/抗扭/疲劳、冷弯、直接分析法二阶、性能化设计、圆管双向压弯 8.2.4、单轴对称 8.2.1-4、变截面；层间位移是体系级，单列 skipped。
- 7.4.6 未覆盖：跨度≥60m 桁架的受压弦杆/端压杆/直接承受动力荷载的受压腹杆长细比不宜大于 120；首版没有跨度/桁架类型数据，`chord` 按 150、`brace` 按 200（利用率≤50% 可取 200），需另行复核。
- 强度按毛截面；有螺栓孔削弱时要另行按净截面复核。

## 8. 与求解的关系（硬规则）

- AI **不得**替用户求解或运行钢结构验算：工具表里没有运行验算，`struct.run` 是求解工具（也不由 AI 主动调用）。
- 顺序永远是：用户 `struct.run` 求解 → 用户点「运行验算」→ AI 才能 `steel.query_results`。
- 模型/荷载一变，求解结果失效；组合变化不使工况结果过期，但会使钢结构验算结果失效；要用户重新走一遍。

## 相关工具（真实名）

`steel.get_state`、`steel.query_results`、`steel.get_report`、`steel.update_preferences`、`steel.list_design_groups`、`steel.save_design_group`、`steel.delete_design_group`、`steel.get_member_design`、`steel.set_member_override`、`steel.clear_member_override`、`steel.list_supported`
