# BiO 结构分析结果与钢/混/铝/木规范设计参考（自动生成，请勿手改）

> 由 `scripts/gen-ai-tools-manual.mjs --emit-skills` 从 `docs/ai-tools/{analysis-results,multistory,steel-design,concrete-design,aluminum-design,timber-design}.md` 合并生成。
> 修改领域说明请直接编辑 `docs/ai-tools/*.md` 后运行 `pnpm docs:ai-tools`。

---

<!-- source: docs/ai-tools/analysis-results.md -->

# 分析与结果：工况类型、能力边界、读取与过期

> 先 `struct.query_result` 判断有没有可用结果；**默认求解由用户点击/命令触发（AI 不调用）**；宿主显式启用 `BIO_ALLOW_AGENT_SOLVE=1` 时，AI 可经工具网关调用 `struct.run` / `struct.run_staged` 做受控自动求解（走正式求解后端，见 §3）。结果按 inputHash 绑定，过期数值一律不得引用。

## 1. 工况类型（文档层 CaseType）

- 已实现：`linear-static`、`nonlinear-static`、`staged-construction`、`modal`、`response-spectrum`、`buckling`、`time-history`。
- 已声明但未实现：`moving-load`、`steady-state`、`psd`、`hyperstatic`——文档可保存，**分析时显式拒绝**，不要当成能算。
- P-Δ 与弧长法不是独立工况类型，是 `nonlinear-static` 的数值手段；pushover 本期不做。
- 工况/组合可写：`struct.add_load_case` / `update_load_case` / `delete_load_case`、`struct.add_combination` / `update_combination` / `delete_combination`（按名字引用，先 `struct.list_definitions`）。AI 读取 `struct.get_document` 的 `cases` 清单。

## 2. 单元与分析路径边界（会被显式拒绝，别凭记忆断言）

- **板/膜（P4.2 / P4.2b）**：四边形纯板/膜（`plate4`/`membrane4`）与三角纯板/膜（`plate3`/`membrane3`，面行为 `plate`/`membrane` + 3 个角点）规则相同——线性版只能走线性静力/模态；共旋版（`plate3-corotational`/`membrane3-corotational` 等）只能走非线性静力/弧长；屈曲/P-Δ/时程/反应谱/施工阶段**全部拒绝**。倾斜面允许（三角面恒平面、零面积拒绝；四角面翘曲拒绝 `surface-warped-unsupported`）；纯板只收法向压力+温度梯度、纯膜只收面内牵引+均匀升温，共旋版无温度；纯板/纯膜与用户支座局部轴互斥。三角面 + 面行为 `shell` 仍是 `shell3`，且只允许线性静力。
- **实体（P5.2 / P5.2b）**：线性 `hex8`/`tet4` 只走线性类；几何非线性/弧长用 8 点 `hex8-tl`；
  材料非线性（`nonlinear-static` 的 `spec.nonlinearity='material'`）用 8 点 `hex8-j2`，要求材料
  `fy > 0`（`hardening` 缺省 0 = 理想塑性），只支持 standard / 弧长；`tet4` 非线性/材料非线性
  拒绝并提示改六面体；`hex8-tl` / `hex8-j2` 都不支持模态/屈曲/P-Δ/时程/反应谱/阶段；
  几何 + 材料耦合（混用）与框架/面材料非线性拒绝；线性实体不支持非线性。
- **实体温度**：线性实体只均匀升温；梯度拒绝；`hex8-tl` 无温度入口。实体面压力只作用于 solid，且不支持模态。
- **塑性铰**：只在 `nonlinear-static` 下派生；其它类型忽略，release 与非线性不兼容会拒绝。
- **框架几何非线性**：`beta ≠ 0` 与构件偏移在 `nonlinear-static` 下不兼容（共旋单元没有这些入口）。
- **刚性连接 MPC**：只支持线性静力类路径；非线性/模态/屈曲/时程/阶段拒绝。
- 具体能不能算以**当前求解器与 IR 校验的显式拒绝**为准；失败信息会点名单元/工况与替代路径。

## 3. 求解（默认由用户触发；宿主开关允许时 AI 可调用）

- **默认**：`struct.run` / `struct.run_staged` 不在 AI 工具表，直调 403 `tool-solve-user-only`；此时请用户点击求解。
- **受控自动求解**：宿主设置 `BIO_ALLOW_AGENT_SOLVE=1` 后，这两个工具出现在工具表并可调用。`struct.run` 经工具网关时**走与 `/api/solve` 相同的求解后端管线**（prepare → worker/sidecar → adoptRun 合并 → 落盘），因此并发求解同样 409、客户端断开同样取消后台任务、结果同样持久化；输出带 `complete` / `runSummary`（与 `struct.query_result`、`/api/struct/state` 同口径：**合并后的当前结果**，按 `adoptRun` 合并同一 inputHash 旧批次后计数）。主结果槽只含工况，`struct.run` 的摘要读取前会按需合成当前组合（临时视图，不写回）；`skippedCombinations` 仍如实带出非叠加分析不适用的组合。部分 `caseName` 求解里其它工况没算时 `complete:false`——不能只看 `stale:false`。
- 通过工具网关的 `struct.run` **不支持 `solverId`**（后端协议没有该入口，会显式失败，不会静默换求解器）；`caseName` 支持。`struct.run_staged` 与 `/api/solve/staged` 一样在主线程跑阶段求解（并发同样 409；阶段结果不落盘）。
- 默认解全部工况；组合在查看/验算时按当前定义按需合成（`caseName` 只调试单个工况，拼错会列出可用名称）。
- 返回 `inputHash`、派生指纹、分析类型，以及各工况摘要：静力给最大位移/反力/内力极值；模态给频率；屈曲给因子；时程给 dt/steps/峰值；非线性给载荷因子/收敛/迭代；反应谱给质量参与、合成最大位移**幅值**以及正幅值端力/反力的极值（标明“幅值、无符号”；缺逐模力能力时由 `amplitude.omissions` 写清原因，不补 0）；施工阶段由用户触发阶段化求解。
- **混合静力 + RSA 模型**：`analysisType` 可能是 `linear`（主分析类型不唯一），反应谱摘要仍在 `responseSpectra` 里给出（单数 `responseSpectrum` 只在主导分析类型是反应谱时出现），不会被 `cases` / 静力摘要吞掉。
- **含 RSA 的 `linear-add` 组合**：`envelopes` 逐项给出 `min`/`max`/`governing` 三分支的逐分量极值、分项来源与缺项，并明确标注这是组合包络（不是普通静力组合，`governing` 不代表单一时刻）。`staticCasesOf` 不会把它当单值静力组合读取。
- 不返回整条位移/端力数组；逐结点/逐单元明细去结果视图或导出 CSV。
- 求解不改文档，可安全重试；求解失败先修模型，请用户重新点击求解，不要重复同一个坏输入。
- 引用了未解工况的组合会被跳过并记录，不要当成已算。

## 4. 读取结果（`struct.query_result`）

- 先看：有没有结果、`stale` 是否过期、`complete` / `runSummary`（覆盖度：solved/failed/notRun/skippedCombinations）、`analysisBlocked`（文档有 error 时禁止分析）、`inputHash`、耗时、求解器。`stale=false` 不等于算完了——部分失败同样 `stale=false`，必须看 `complete` / `runSummary`。
- **过期只报 `stale=true`，不返回旧数值**；默认请用户点击求解；宿主允许自动求解时，可调用 `struct.run` 重算后再读（不能拿旧数值凑合）。
- `analysisBlocked=true` 时修文档后需要重新打开文档才恢复（不是改完立刻可算）。
- 逐项明细：结果视图或 `struct.export_results`。静力结果是位移/端力/反力/平衡四表；独立 RSA 是位移/端力/反力**幅值**表（幅值、无符号，不算平衡）；含 RSA 的组合是逐分量 min/max/governing 包络表。包络不完整会返回 `envelope-incomplete`，不截断、不补 0（见 `import-export`）。
- **实体应力**：线性静力与材料非线性（`hex8-j2`）的非线性静力/弧长末态会带 `solidStresses`；
  `hex8_j2` 的点/单元还带 `equivalentPlasticStrain` / `plastic`（`maxEquivalentPlasticStrain`），
  线性实体不带这些字段（不适用，不是 0）；`hex8-tl` 的应力在 `solidStressesSkipped`（不是 0）。
  组合结果不叠加应力；模态/屈曲/时程/反应谱没有实体应力。

## 5. 结果过期与 inputHash

- 结果不入文档，按 `inputHash` 绑定；几何/截面/材料/荷载/工况/阶段/约束等工况输入变化会让 hash 变、旧结果过期。组合定义不参与工况哈希：改组合不会使工况结果过期，查看/验算时按当前定义按需合成。
- 撤销/重做也可能让结果过期（文档变了）；不要拿撤销前的结果配撤销后的模型。
- 关闭项目/打开新项目会清空当前结果；换项目后必须重新求解。
- 汇报时写清结果来源（工况/组合/工具）与是否过期；过期就说“需要重新求解”。

## 6. 验算与容量（`struct.check` / `struct.capacity`）

- `struct.check` 基于**最近一次成功求解**结果跑规范验算；结果过期会显式失败（需先请用户点击求解）。三态：通过/不通过/跳过；全部跳过 verdict 为 `none`，**不得说成通过**。
- 阶段化求解的结果**不喂使用阶段验算**：`struct.check` 对它一律 skipped + 原因；要验算先请用户点击一次性求解。
- `struct.capacity` 只读返回规范插件的塑性铰容量提案与一致性（unset/differs/consistent）；回填请走工作台命令，不在 AI 工具面。
- 计算 ≠ 验算；没有真实验算结果，不得写“满足规范”。

## 7. 模型锁与结果（`struct.set_model_lock` / `struct.unlock_model`）

- 锁用来保护一份已经算过的结果：锁定期间改文档入口被拒，查看与求解不受影响；锁是**进程级服务端会话态**，不随文档保存。
- 解锁沿用传统结构软件语义：有**可用结果**时先删除全部求解结果（内存 + 持久化文件）再解锁——结果按 `inputHash` 绑定，解锁就是为了改模型，旧结果必然失效。
- 解锁失败分两种，都如实报告：清结果失败 → 模型保持锁定、结果原样；清结果成功但解锁没生效 → 结果已删、锁仍在（再调一次解锁）。
- 没有可用结果（含 stale）时直接解锁、不删东西；求解进行中拒绝解锁（不清结果、不动锁）。
- 两个工具都是 `irreversible`（不在 `struct.undo` 里），需要用户确认；解锁后要数值必须请用户重新求解，要验算重新 `struct.check`。

## 8. 施工阶段求解（默认由用户触发；宿主开关允许时 AI 可调用）

- 逐阶段解增量问题并累加阶段末总量；与一次性求解结果分槽缓存、互不顶替。
- 宿主设置 `BIO_ALLOW_AGENT_SOLVE=1` 时 `struct.run_staged` 可经工具网关调用（与 `/api/solve/staged` 同一入口、同样受并发 409 守卫；阶段结果不落盘）；默认仍 403，需要用户点击。
- 只支持 `linear` 路径；没有施工阶段或类型不对会显式失败（非线性阶段化未实现）。
- 只支持 2 结点杆系单元（框架/桁架/索）；壳/实体阶段化未实现，会在派生入口点名拒绝。
- 阶段只能“激活”，拆除（deactivateGroups）当前内核不支持；不要用“近似不激活”替代。

## 相关工具（真实名）

`struct.query_result`、`struct.check`、`struct.capacity`、`struct.get_document`、`struct.get_document_sample`、`struct.get_document_stats`、`struct.query_document`、`struct.export_results`、`struct.export_model`、`struct.validate`、`struct.set_model_lock`、`struct.unlock_model`

---

<!-- source: docs/ai-tools/multistory.md -->

# 多高层结构：显式楼层编组、自动划层、楼层表与楼层指标

> 多高层是**可选官方 Addon**（默认 `struct` 不含它）：安装 `@building-in-one/bio-bundle-addon-struct-multistory`（`extends: struct`）后才出现 `storey.*` 指标、`struct.*storey*` 工具、「多高层」Ribbon 与 `/api/struct/multistory/*` 路由；未安装时工具不存在、相关文档仍可按通用编组只读打开。

## 1. 两种楼层编组（先读懂再写）

- **显式楼层编组（推荐）**：任意 `membership: 'explicit'` 的通用编组（`kind` 可为 `selection` / `group`），保留原有名称、成员、颜色、施工阶段引用，只额外写入 `attributes.storey = { elevation, height, tower?, order? }`：
  - `elevation` 层底标高（m，有限数）；`height` 层高（m，有限数且 `>= 0`）；`tower` 可选塔号；`order` 可选层序（展示排序）。
  - 取消指定只删除 `attributes.storey`，原组无损保留。
  - 节点作用域**只**来自该组自身 `jointIds` ∪ 该组成员/连接端点 `joints`（按 `NODE_SNAP_TOLERANCE` 映射到分析结点）。**多塔同标高不会串层**；只看楼面构件、缺层底节点时，只在**同塔**找紧邻下一层的层顶作底参照；仍找不到则显式 skipped。
- **规则楼层编组（兼容旧文档）**：`kind: 'storey'` 且 `membership` 省略/`resolved`，几何在 `attributes.elevation / height`，成员按全模型最低控制点标高带派生。保持旧行为，但**不能**用 `struct.set_storey_groups` 修改（请直接改 `attributes` 或用显式编组）。

自动划层（`struct.propose_storeys`）会创建 `kind:'storey'`、`membership:'explicit'` 的新组，并写入成员 `groupIds`、组侧 `jointIds` 与 `attributes.storey`；它是**显式**组，之后可用 `struct.set_storey_groups` 改名/改标高/取消指定。

## 2. 工具怎么选

| 目标 | 工具 | 影响面 | 关键点 |
| --- | --- | --- | --- |
| 看现有楼层与候选显式组 | `struct.list_storeys` | read | 返回楼层编组（显式+规则）与全部显式编组；含成员/节点数、标高/层高、`suggested`（按节点 Z 推算，纯楼面可能是 `height: 0`） |
| 指定/更新/取消显式楼层 | `struct.set_storey_groups` | reversible | `assignments` 非空数组；`clear: true` 只删 `attributes.storey`；一次调用一个事务 = **一步撤销**；不能改规则组 |
| 按模型标高自动划层 | `struct.propose_storeys` | reversible | `dryRun: true` 只返回预览不改文档；可调 `tolerance`（m，缺省 0.001）、`tower`、`namePrefix` |
| 读楼层指标/导出 CSV | `struct.storey_metrics` | read | 按塔号/楼层/工况返回详情；`format:'csv'` 同时给同口径 CSV 文本；不自动求解、旧结果会标 `stale` |

## 3. 推荐流程（先读后写、先预览后应用）

1. `struct.list_storeys` 看现有组与建议几何；要新建组就记下显式编组的 `groupId`，不要凭名字猜 id。
2. 指定已有组：`struct.set_storey_groups`，每个 assignment 给 `groupId` + `elevation` / `height`（可选 `tower` / `order`）。纯楼面组自动推算的层高是 0，需补真实层高。
3. 自动划层：先 `struct.propose_storeys` + `dryRun: true` 看方案；调整 `tolerance` / `tower` / `namePrefix` 后去掉 `dryRun` 应用（会一次性创建全部显式楼层组，一步撤销）。
4. 有可用求解结果后再 `struct.storey_metrics`（按 `caseName` 可只看一个工况/组合）。默认求解由用户点击触发；AI 不自行求解。
5. 需要导出：`format: 'csv'` 取文本；GUI 用「多高层 → 楼层指标表… → 导出 CSV」。

## 4. 指标口径与跳过（不得把 skipped 当 0）

- 指标 id：`storey.member-count`（显式组 = 该组显式成员数；规则组 = 标高带派生成员数）、`storey.drift-ratio`（层间位移角）、`storey.displacement-ratio`（层位移比）。
- 层位移比：层顶节点水平合位移 `u_i = sqrt(uX²+uY²)`，主值 `max(u_i)/avg(u_i)`；详情另给 X/Y 分向最大/平均/比值（平均 ≤ 1e-12 m 时分向比值为 `null`，主指标直接 skipped）。层顶节点数 `< 2` 或平均 ≤ 1e-12 m 时显式 skipped，**绝不**返回 `1.0` 冒充。
- 含 RSA 的逐分量 min/max **包络组合**缺节点同步相位：位移比按组合名**显式 skipped**，不捏造比值（层间位移角仍按静力均值 + 非负幅值保守上界）。
- 未收敛 / 疑似跳支 / P-Δ 近临界 / 弧长法结果、缺位移、数组长度不符、二维模型（`dofs < 3`）、非法 `attributes.storey`（缺字段 / 非有限 / `height < 0`）、缺层顶/层底节点，都返回 `skipped` + 可操作原因。
- 显式楼层缺层底时**只在同塔**找更低楼层层顶；多塔同标高绝不退回全模型扫描。

## 5. 常见失败与修法

- `storey-group-not-explicit`：目标是规则楼层组（`resolved`）；改用显式编组，或直接改规则组的 `elevation/height` 属性。
- `storey-attributes-invalid`：`elevation` / `height` 不是有限数、`height < 0`、`tower` 为空串或 `order` 非有限；修正数值后重试。
- `storey-group-not-found` / `storey-group-duplicate`：先 `struct.list_storeys` 取真实 id，合并同一组的重复条目。
- `storey-clear-conflict`：同一条既有 `clear:true` 又带标高/层高；只保留一种意图。
- 文档无楼层/无工况：`notes` 会说明原因；先建/指定楼层，再让用户完成求解。
- 模型已锁定（HTTP 写接口 422 `model-locked`）：先请用户在「模型」页解锁；解锁有可用结果时会先确认删除结果，不要绕过锁直接改文档。
- 未安装多高层 Addon：工具与 `/api/struct/multistory/*` 路由都不存在（`/api/tools` 不会列出）；需要时安装官方 Addon 后重拉 `/api/tools`。

## 相关工具（真实名）

`struct.list_storeys`、`struct.set_storey_groups`、`struct.propose_storeys`、`struct.storey_metrics`

---

<!-- source: docs/ai-tools/steel-design.md -->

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

---

<!-- source: docs/ai-tools/concrete-design.md -->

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
- 模型/荷载一变，求解结果失效；组合变化不使工况结果过期，但会使混凝土验算结果失效；要用户重新走一遍。

## 相关工具（真实名）

`concrete.get_state`、`concrete.query_results`、`concrete.get_report`、`concrete.update_preferences`、`concrete.list_design_groups`、`concrete.save_design_group`、`concrete.delete_design_group`、`concrete.get_member_design`、`concrete.set_member_override`、`concrete.clear_member_override`、`concrete.list_supported`

---

<!-- source: docs/ai-tools/aluminum-design.md -->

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

---

<!-- source: docs/ai-tools/timber-design.md -->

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
