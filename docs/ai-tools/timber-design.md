# 木结构设计：首选项、设计组、构件覆盖项与查结果

> 木结构设计插件（`bio-plugin-timber-design`）是独立包：设计参数存插件自有 sidecar，不写基础结构文档。AI 能读状态、改首选项/设计组/覆盖项、查已运行结果；**运行验算只能由用户点 Ribbon「构件设计 → 木结构 → 运行验算」触发**，没有对应的 AI 工具。

## 1. 先分清四层数据

| 层 | 存在哪 | 谁改 | 说明 |
|---|---|---|---|
| 结构文档 `ProjectDocument` | `project.json` / 工作台 | 结构插件 / `struct.*` 工具 | 几何、截面、材料、荷载、组合；木结构插件**不改** |
| 求解结果 `AnalysisRun` | 工作台内存 / 结果文件 | `struct.run`（用户触发） | 按 `inputHash` 绑定；过期后木结构验算拒绝用旧结果 |
| 木结构设计参数 | `<DATA_DIR>/timber-design/<guid>.json` | `timber.*` 写工具 | 首选项 / 设计组 / 构件覆盖项 |
| 木结构验算结果 | 插件内存 | 用户点「运行验算」 | 不暴露给 AI 运行；只能 `timber.query_results` 读 |

## 2. 读状态（`timber.get_state`）

- 返回首选项、设计组、构件覆盖项、框架构件清单、最近一次验算结果（若有）、sidecar 校验问题。
- 没有结果时 `result: null`，`resultStale` 说明是"从没运行"还是"运行后文档/结果/设计参数变了"。
- 不要为了"看看能不能算"调用 `timber.get_state` 之后又反复催用户；先读状态，再告诉用户下一步是求解还是点运行验算。

## 3. 首选项（`timber.update_preferences`）

- 规范版本固定 GB 50005-2017《木结构设计标准》；没有"换规范"参数。
- 可改：组别 A/B、使用条件、设计使用年限、含水率条件、尺寸调整、受压构件类别、挠度类别、默认 K/L/le/侧向支承/e0、D/C 限值、是否考虑抗震调整。
- 只改给出的字段；写盘操作需要用户确认。
- 缺省口径：组别 `A`、使用条件 `indoor`、设计使用年限 `50`、含水率 `air-dry`、尺寸调整 `true`、受压构件类别 `main`、挠度类别 `floor-joist`、`defaultKx/Ky=1.0`、`defaultLeFactor=1.0`、`defaultLateralBracing=none`、`e0/h=0.05`、`dcLimit=1.0`、`considerSeismic=true`。
- `dcLimit` 只能在 0.5–1.0：用户可比规范更严，不能更松。

## 4. 设计组（`timber.list_design_groups` / `timber.save_design_group` / `timber.delete_design_group`）

- 设计组 = 组名 + 构件集合 + **组级覆盖项**；解析优先级：构件覆盖 > 设计组 > 首选项（逐字段继承）。
- 一个构件只允许属于一个设计组；保存时会把重复构件从其它组移除。
- 组 id / 名称必须非空；`memberIds` 必须是当前文档里存在的正整数构件 id。
- 组级覆盖项写在 `overrides`：键是构件 id 字符串，值是覆盖字段（Kx/Ky/Lx/Ly/leFactor/lateralBracing/gradeGroup/memberCategory/deflectionCategory/initialEccentricityRatio/designSection/dcLimit）。
- 删除组会一并删掉组级覆盖；构件级覆盖不受影响。

## 5. 构件覆盖项（`timber.get_member_design` / `timber.set_member_override` / `timber.clear_member_override`）

- 覆盖项是优先级最高的一层，适合"这根柱的计算长度/截面与组里不同"。
- `timber.get_member_design` 返回每个字段的「默认 / 设计组 / 构件覆盖 / 生效 / 来源」，回答"这个 Kx 从哪来"。
- `set_member_override` 只合并给出的字段；`null` 表示显式恢复自动。
- 清除：给 `field` 只清该字段（恢复继承），不给则清全部。
- 写盘操作需要用户确认；不要连续多次改同一字段试探。

## 6. 查结果（`timber.query_results` / `timber.get_report`）

- 结果包含：每根构件的控制站/组合/判据/条文/D-C、强度等级与组别、长细比、侧向稳定 φl、构件级判据（如标准组合挠度）、summary、整根跳过的构件原因、体系级 skipped 项、报告限制。
- 没有结果或结果过期时工具返回可操作原因：**不要自己求解**，让用户先 `struct.run`（求解）再点「构件 → 木结构 → 运行验算」。
- `timber.get_report` 只导出**已运行**的结果（markdown / csv / html 文本），不会触发验算。

## 7. 首版范围（不适用项必须明说）

- 只做 `kind === 'frame'`、矩形实木（方木）单 part 截面、常截面、`beta = 0`、非组合截面。
- 强度等级 TC17 / TC15 / TC13 / TC11（A/B 组）；材料 `design.ft0/fc0/fm/fv` 存在时按字段覆盖。
- 已实现判据：轴心受拉 5.1.1；轴心受压强度 5.1.2-1；轴心受压稳定 5.1.2-2/5.1.4（两主轴）；受压长细比 4.3.17；受弯强度 5.2.1-1；受弯侧向稳定 5.2.1-2/5.2.2/5.2.3；受剪 5.2.4；双向受弯 5.2.10；拉弯 5.3.1；压弯强度 5.3.2-1；压弯平面内稳定 5.3.2-2~5；压弯平面外稳定 5.3.3；挠度 5.2.9/表 4.3.15（仅标准组合）。
- 不验算：连接与紧固件（第 6 章）、防火（第 10 章）、楼盖振动（附录 Q）、长期变形/蠕变、胶合木/CLT/规格材/进口结构材专项、非矩形截面、组合截面与变截面、二阶效应、双向压弯、切口/局部承压（5.2.6–5.2.8）、扭转。
- 净截面：首版按毛截面（An=A、Wn=W）；有螺栓孔/齿槽/缺口时必须另行复核。
- 挠度由分析弯矩曲率积分求**构件相对挠度**（端弦线为零），不含支座位移/整体侧移与长期蠕变；柱类构件不按受弯构件验算。
- 抗震：地震组合按表 4.2.10 取 γRE（柱、梁 0.80；偏拉、受剪 0.85）；其它调整显式跳过。

## 8. 与求解的关系（硬规则）

- AI **不得**替用户求解或运行木结构验算：工具表里没有运行验算，`struct.run` 是求解工具（也不由 AI 主动调用）。
- 顺序永远是：用户 `struct.run` 求解 → 用户点「运行验算」→ AI 才能 `timber.query_results`。
- 模型/荷载/组合/设计参数一变，验算结果失效，要用户重新走一遍。

## 相关工具（真实名）

`timber.get_state`、`timber.query_results`、`timber.get_report`、`timber.update_preferences`、`timber.list_design_groups`、`timber.save_design_group`、`timber.delete_design_group`、`timber.get_member_design`、`timber.set_member_override`、`timber.clear_member_override`、`timber.list_supported`
