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
