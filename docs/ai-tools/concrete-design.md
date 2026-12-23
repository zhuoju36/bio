# 混凝土设计：首选项、设计组、构件覆盖项与查结果

> 混凝土设计插件（`bio-plugin-concrete-design`）是独立包：设计参数存插件自有 sidecar，不写基础结构文档。AI 能读状态、改首选项/设计组/覆盖项、查已运行结果；**运行验算只能由用户点 Ribbon「构件设计 → 混凝土 → 运行验算」触发**，没有对应的 AI 工具。

## 1. 先分清四层数据

| 层 | 存在哪 | 谁改 | 说明 |
|---|---|---|---|
| 结构文档 `ProjectDocument` | `project.json` / 工作台 | 结构插件 / `struct.*` 工具 | 几何、截面、材料、荷载、组合；混凝土插件**不改** |
| 求解结果 `AnalysisRun` | 工作台内存 / 结果文件 | `struct.run`（用户触发） | 按 `inputHash` 绑定；过期后混凝土验算拒绝用旧结果 |
| 混凝土设计参数 | `<DATA_DIR>/concrete-design/<guid>.json` | `concrete.*` 写工具 | 首选项 / 设计组 / 构件覆盖项 |
| 混凝土验算结果 | 插件内存 | 用户点「运行验算」 | 不暴露给 AI 运行；只能 `concrete.query_results` 读 |

## 2. 读状态（`concrete.get_state`）

- 返回首选项、设计组、构件覆盖项、框架构件清单、最近一次验算结果（若有）、sidecar 校验问题。
- 没有结果时 `result: null`，`resultStale` 说明是"从没运行"还是"运行后文档/结果变了"。
- 不要为了"看看能不能算"调用 `concrete.get_state` 之后又反复催用户；先读状态，再告诉用户下一步是求解还是点运行验算。

## 3. 首选项（`concrete.update_preferences`）

- 规范版本固定 GB 50010-2010（2015年版）；另引用 GB 55008-2021、GB/T 50011-2010（2024年版）、JGJ 3-2010。没有"换规范"参数。
- 可改：结构体系、抗震设防类别、默认抗震等级、混凝土等级、纵筋/箍筋牌号、保护层、默认 as、默认纵筋配筋率、默认箍筋配筋率、D/C 限值、是否考虑抗震调整、高层开关。
- 只改给出的字段；写盘操作需要用户确认。
- **默认抗震等级是「非抗震」**：不做 GB/T 50011 的抗震构造限值。用户明确要求抗震设计时再设一级–四级。
- **默认配筋率只作为 D/C 的假定实配**：正截面/斜截面 D/C = 计算所需 / 假定实配；实际配筋以结果表 `As` / `Asv-s` 为准。报告与结果表都按这个口径解释。柱双向偏压（6.2.21）例外：D/C=NDesign/Nu，`asRequired=null`，不反算所需 As。
- `dcLimit` 只能在 0.5–1.0：用户可比规范更严，不能更松。

## 4. 设计组（`concrete.list_design_groups` / `concrete.save_design_group` / `concrete.delete_design_group`）

- 设计组 = 组名 + 构件集合（+ 可选的组级覆盖项）；解析优先级：构件覆盖 > 设计组 > 首选项（逐字段继承）。
- 一个构件只允许属于一个设计组；保存时会把重复构件从其它组移除。
- 组 id / 名称必须非空；`memberIds` 必须是当前文档里存在的正整数构件 id。
- 组级覆盖项写在 `overrides`：键是构件 id 字符串，值是该构件的覆盖字段（b/h、as、保护层、混凝土/纵筋/箍筋等级、抗震等级、D/C 限值）。
- 删除组会一并删掉组级覆盖；构件级覆盖不受影响。

## 5. 构件覆盖项（`concrete.get_member_design` / `concrete.set_member_override` / `concrete.clear_member_override`）

- 覆盖项是优先级最高的一层，适合"这根柱的截面/抗震等级与组里不同"。
- `concrete.get_member_design` 返回每个字段的「默认 / 设计组 / 构件覆盖 / 生效 / 来源」，回答"这个 b/h 或抗震等级从哪来"。
- `set_member_override` 只合并给出的字段；`null` 表示显式恢复自动（b/h 用文档矩形截面，as/保护层/等级用首选项）。
- 清除：给 `field` 只清该字段（恢复继承），不给则清全部。
- 写盘操作需要用户确认；不要连续多次改同一字段试探。

## 6. 查结果（`concrete.query_results` / `concrete.get_report`）

- 结果包含：每根构件的控制站/组合/判据/条文/D-C、计算所需 As/Asv-s（柱双向偏压为 null，见 6.2.21 判据）、推荐纵筋/箍筋、summary、整根跳过的构件原因、体系级 skipped 项、报告限制。
- 没有结果或结果过期时工具返回可操作原因：**不要自己求解**，让用户先 `struct.run`（求解）再点「构件 → 混凝土 → 运行验算」。
- `concrete.get_report` 只导出**已运行**的结果（markdown / csv / html 文本），不会触发验算。

## 7. 首版范围（不适用项必须明说）

- 只做**矩形梁 / 矩形柱**；圆形、型钢混凝土、预应力、T/I 形、箱形、组合截面显式拒绝。
- 梁：单筋抗弯 GB 50010-2010 6.2.10；柱：对称配筋偏心受压 6.2.17（大偏心 + 6.2.17-7/-8 小偏心近似）。
- 柱双向偏压：GB 50010-2010 6.2.21 的 Nikitin 近似式，按假定实配 As 做**承载力复核**；D/C=NDesign/Nu，
  不反算所需 As（结果里 `asRequired/asRequiredTotal` 为 null）；弱轴弯矩不再使柱整站跳过。
- 柱构件级 P-δ：GB 50010-2010 6.2.3/6.2.4 的 Cm-ηns，强轴/弱轴分别放大 Mx/My；普通组合按两端弯矩比，
  包络组合按最不利 M1/M2=+1 保守取；系数与一阶内力在各判据 `inputs.secondOrder`。轴压力/轴压比用未放大的 N。
- 受剪：梁 6.3.4-2（αcv=0.7）；柱 6.3.12（含 0.07N，强轴 Vz/Mx 用 (b,h0)、弱轴 Vy/My 用 (h,b−as)，λ 分别取对应方向 M/(V·h0) 并取 1–3）；受剪截面 6.3.1。
- 柱双向受剪：强轴、弱轴分别按 6.3.12/6.3.1 验算；同配箍筋取两方向较大 Asv/s，受剪截面限制取两方向更严者；弱轴剪力>强轴 5% 不再使柱整站跳过。
- 构造：最小/最大配筋率、梁端受压区高度比、柱轴压比、箍筋直径/间距/体积配箍率；抗震等级按 GB/T 50011-2010 与 JGJ 3-2010（高层开关取较严者）。
- 不验算：节点/锚固、抗扭/抗冲切/局部受压、疲劳、裂缝/挠度、梁双向受弯/双向受剪、柱双向偏拉、体系侧移二阶效应（P-Δ，附录 B）、板/墙/基础、非线性分析。
- 柱双向偏压是承载力复核口径，不是“所需 As”设计；需要 As 数字时请用单向 6.2.17 或人工复核。包络组合的二阶系数是保守值。
- 保护层下限按一类环境梁柱 20mm 校核；首版不采集环境类别，实际工程需按表 8.2.1 人工核对。
- 角柱/框支柱未识别，柱最小配筋率按中柱/边柱取值；若为角柱/框支柱应按表 6.3.7-1 提高。

## 8. 与求解的关系（硬规则）

- AI **不得**替用户求解或运行混凝土验算：工具表里没有运行验算，`struct.run` 是求解工具（也不由 AI 主动调用）。
- 顺序永远是：用户 `struct.run` 求解 → 用户点「运行验算」→ AI 才能 `concrete.query_results`。
- 模型/荷载/组合一变，求解结果失效；混凝土验算结果也随之失效，要用户重新走一遍。

## 相关工具（真实名）

`concrete.get_state`、`concrete.query_results`、`concrete.get_report`、`concrete.update_preferences`、`concrete.list_design_groups`、`concrete.save_design_group`、`concrete.delete_design_group`、`concrete.get_member_design`、`concrete.set_member_override`、`concrete.clear_member_override`、`concrete.list_supported`
