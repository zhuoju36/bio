# 铝合金设计：首选项、设计组、构件覆盖项与查结果

> 铝合金设计插件（`bio-plugin-aluminum-design`）是独立包：设计参数存插件自有 sidecar，不写基础结构文档。AI 能读状态、改首选项/设计组/覆盖项、查已运行结果；**运行验算只能由用户点 Ribbon「构件设计 → 铝合金 → 运行验算」触发**，没有对应的 AI 工具。

## 1. 先分清四层数据

| 层 | 存在哪 | 谁改 | 说明 |
|---|---|---|---|
| 结构文档 `ProjectDocument` | `project.json` / 工作台 | 结构插件 / `struct.*` 工具 | 几何、截面、材料、荷载、组合；铝合金插件**不改** |
| 求解结果 `AnalysisRun` | 工作台内存 / 结果文件 | `struct.run`（用户触发） | 按 `inputHash` 绑定；过期后铝合金验算拒绝用旧结果 |
| 铝合金设计参数 | `<DATA_DIR>/aluminum-design/<guid>.json` | `aluminum.*` 写工具 | 首选项 / 设计组 / 构件覆盖项 |
| 铝合金验算结果 | 插件内存 | 用户点「运行验算」 | 不暴露给 AI 运行；只能 `aluminum.query_results` 读 |

## 2. 读状态（`aluminum.get_state`）

- 返回首选项、设计组、构件覆盖项、框架构件清单、最近一次验算结果（若有）、sidecar 校验问题。
- 没有结果时 `result: null`，`resultStale` 说明是"从没运行"还是"运行后文档/结果变了"。
- 不要为了"看看能不能算"调用 `aluminum.get_state` 之后又反复催用户；先读状态，再告诉用户下一步是求解还是点运行验算。

## 3. 首选项（`aluminum.update_preferences`）

- 规范版本固定 GB 50429-2007《铝合金结构设计规范》；没有"换规范"参数。
- 可改：默认 Kx/Ky、默认 Lx/Ly、默认 β1、默认 βmx/βmy、D/C 限值。
- 只改给出的字段；写盘操作需要用户确认。
- `Lx`/`Ly` 留空语义是「取构件几何长度」；`βmx`/`βmy` 缺省按端弯矩自动。
- `dcLimit` 只能在 0.5–1.0：用户可比规范更严，不能更松。

## 4. 设计组（`aluminum.list_design_groups` / `aluminum.save_design_group` / `aluminum.delete_design_group`）

- 设计组 = 组名 + 构件集合 + **组级覆盖项**；解析优先级：构件覆盖 > 设计组 > 首选项（逐字段继承）。
- 一个构件只允许属于一个设计组；保存时会把重复构件从其它组移除。
- 组 id / 名称必须非空；`memberIds` 必须是当前文档里存在的正整数构件 id。
- 组级覆盖项写在 `overrides`：键是构件 id 字符串，值是该构件的覆盖字段（Kx/Ky/Lx/Ly/beta1/betaMx/betaMy/designSection/dcLimit）。
- 删除组会一并删掉组级覆盖；构件级覆盖不受影响。

## 5. 构件覆盖项（`aluminum.get_member_design` / `aluminum.set_member_override` / `aluminum.clear_member_override`）

- 覆盖项是优先级最高的一层，适合"这根柱的计算长度/截面与组里不同"。
- `aluminum.get_member_design` 返回每个字段的「默认 / 设计组 / 构件覆盖 / 生效 / 来源」，回答"这个 Kx 从哪来"。
- `set_member_override` 只合并给出的字段；`null` 表示显式恢复自动（β 留空自动、L 留空取几何长度）。
- 清除：给 `field` 只清该字段（恢复继承），不给则清全部。
- 写盘操作需要用户确认；不要连续多次改同一字段试探。

## 6. 查结果（`aluminum.query_results` / `aluminum.get_report`）

- 结果包含：每根构件的控制站/组合/判据/条文/D-C、牌号/硬化类别/f、长细比、summary、整根跳过的构件原因、体系级 skipped 项、报告限制。
- 没有结果或结果过期时工具返回可操作原因：**不要自己求解**，让用户先 `struct.run`（求解）再点「构件 → 铝合金 → 运行验算」。
- `aluminum.get_report` 只导出**已运行**的结果（markdown / csv / html 文本），不会触发验算。

## 7. 首版范围（不适用项必须明说）

- 只做 `kind==='frame'`、常数截面、`beta=0`、两结点 frame3d 单元、双轴对称 **H / 箱形（含方管）/ 圆管**、**非焊接**、**全截面有效**的构件。
- 牌号/状态：`6061-T4`、`6061-T6`、`6063-T5`、`6063-T6`、`6082-T4`、`6082-T6`。`6061/6063` 取表 4.3.4；`6082` 按 4.3.4 条文说明由附录 A 表 A-2 的 `f0.2` 导出。
- 已实现判据：轴心受拉 7.1.1、轴心受压 7.1.2；轴压整体稳定 7.2.1/7.2.2（附录 B）；受弯强度 6.1.1；受弯整体稳定 6.2.2（附录 C，闭合截面 φb=1.0）；拉弯/压弯强度 8.1.1；压弯平面内稳定 8.2.1-1；压弯平面外稳定 8.2.1-3；双向压弯整体稳定 8.2.2-1/-2（仅闭合截面）；受压板件全截面有效 5.2.1。
- 不验算：节点/连接、焊缝、螺栓、热影响区（焊接构件须另行按 5.3 折减，不能用本插件结果）；抗剪/抗扭/疲劳/冷弯；直接分析法二阶效应；性能化设计；单轴对称/斜主轴/变截面/组合截面。
- 受压板件超过表 5.2.1 限值的 5.2.3 有效厚度法与 5.4 有效截面：整条 skipped，不按毛截面冒算。
- H 形双向压弯 8.2.2（附录 C 只给绕强轴 φb，缺 φby）：显式 skipped。
- 层间位移/挠度等正常使用极限状态：`systemChecks` 中 skipped。
- 抗震承载力调整 γRE 与抗震构造宽厚比：首版未实现，需按 GB 50011 / GB 55002 另行复核。

## 8. 与求解的关系（硬规则）

- AI **不得**替用户求解或运行铝合金验算：工具表里没有运行验算，`struct.run` 是求解工具（也不由 AI 主动调用）。
- 顺序永远是：用户 `struct.run` 求解 → 用户点「运行验算」→ AI 才能 `aluminum.query_results`。
- 模型/荷载一变，求解结果失效；组合变化不使工况结果过期，但会使铝合金验算结果失效；要用户重新走一遍。

## 相关工具（真实名）

`aluminum.get_state`、`aluminum.query_results`、`aluminum.get_report`、`aluminum.update_preferences`、`aluminum.list_design_groups`、`aluminum.save_design_group`、`aluminum.delete_design_group`、`aluminum.get_member_design`、`aluminum.set_member_override`、`aluminum.clear_member_override`、`aluminum.list_supported`
