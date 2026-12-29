# ADR-0095：荷载组合按需计算（求解只产工况）

- **状态**：已实施
- **日期**：2026-12-29
- **影响**：
  - 工况结果的有效性哈希改为**只含工况输入**；完整 IR 哈希仍用于 eager 求解的
    `provenance`（以及阶段 / 显式绑定）。
  - `SolveOptions` 新增 `includeCombinations`；工作台求解传 `false`，线性 / RSA
    组合改为在查看内力、变形或验算时按需合成。主结果槽与状态快照只带工况。
  - 新增 `StructAnalysisService.combinationResult(name)`（单条、不写回）与
    `resultWithCombinations()`（临时全量视图，不写回）；新增
    `POST /api/struct/combinations/result`。
  - 结果选择器 / 桥接 / 工作台 store / 视口 store 支持按需取一条组合；验算、
    四个设计插件、`struct.run` 摘要、结果 CSV 导出与 Python 结果上下文在使用
    组合前临时物化。
  - `combinationsDeferred: true` 标明主结果的 `combinations` 缺省是正常状态；
    `run()` / `adoptRun()` 会把历史结果里未声明的组合裁剪回工况视图。

## 背景

“GJY-ZJ”项目有 4,224 构件 / 2,678 节点、11 个工况、55 个荷载组合。旧路径在
`run()` 内合成全部组合，并把每条组合的位移、反力、端力（以及包络三支）一起放进
`AnalysisRun.result.combinations`。纯组合计算约 1.68 s / 55 条，但状态/求解/持久化
要序列化约 240 MB 的组合 JSON；求解响应、SSE 通知与每次读快照都会重复支付这笔
带宽和内存成本，而用户通常只看其中的一条。

组合是工况结果的**纯代数后处理**：`R_combo = Σ f_i · R_case_i`，
只依赖已完成的工况结果与当前组合定义，不需要重新调用求解器。把整批组合放在
“求解结果/状态快照”里，等于把一种查看时视图误当成求解产物。

## 决策

1. **工况结果与组合定义解耦**：`hashAnalysisModel` 继续覆盖完整 IR（供 provenance
   与显式完整输入绑定）；新增 `hashCaseAnalysisModel` 仅哈希工况输入、忽略
   `combinations`，用于 `AnalysisRun.inputHash`、`result()`/`stale` 与结果缓存。
   因此生成 / 编辑 / 删除组合不会让已算好的工况结果过期，改工况/荷载/约束/单元
   仍然会。求解时传给求解器的 `includeCombinations: false` 使编排/求解器不在
   求解阶段合成组合。
2. **主结果只含工况**：可按组合叠加的静力 / RSA 结果带 `combinationsDeferred:true`，
   `result.combinations` 为空是契约；`summarizeRun()` 不把未合成组合计为缺失，
   `complete` 只看工况。`run()` / `adoptRun()` 在入缓存前按当前模型裁剪历史或
   外部结果携带的组合，避免状态快照重新膨胀。非叠加类型（模态 / 屈曲 / 时程 /
   非线性 / P-Δ / 弧长法）继续把不适用组合写入 `skippedCombinations`。
3. **两种按需入口，语义分开**：
   - `combinationResult(name)`：只合成请求的一条，不写回缓存、不落盘、不发事件；
     没有结果/过期显式失败，组合不存在或无法合成（如 `srss`、引用未完成工况）
     给出原因。
   - `resultWithCombinations()`：返回临时物化当前全部组合的 `AnalysisRun`，用于
     需要批量组合的验算/导出；不写回、不落盘、不发事件。
   - REST `POST /api/struct/combinations/result {name}` 包装单条入口，响应带
     `inputHash` 供客户端丢弃过期结果；旧的
     `POST /api/struct/combinations/recompute` 保留为显式全量兼容入口（会写回并落盘），
     但正常查看/验算不再调用它。
4. **查看入口按需加载**：结果选择器在 `combinationsDeferred` 下列出全部文档组合
   （“按需计算”），选中后经桥接 POST 取一条，合并进本地快照；失败只通知错误、
   不切换视口。按需结果通过 `bio:struct-combination-result` 同步到视口 store。
   组合名来自用户文档，合并表一律用 `defineProperty` 防原型污染。
5. **验算与导出消费临时物化视图**：`runChecks()`、四个设计插件的验算入口、
   `struct.run` 摘要、CSV 导出与 Python `results` 上下文按需物化；设计缓存的
   `designKeyOf` 增加 `loadCombinations`，确保改组合后不会复用旧设计结果。其余
   读取方（`struct.query_result`、结果面板）仍只读主结果 / 本地已加载的单条。
6. **不做全量组合的提前向量化**：当前组合算术为 TypedArray 逐元素循环，先做
   就地累加（每条组合每个字段只分配一次结果数组，来源数组只读、加法顺序不变），
   消除每个来源一次分配。真正的批量矩阵乘 / SIMD 需要把组合语义下沉到 Rust/WASM；
   lazy 拆分后单条查看只算一条，主要瓶颈已从组合算术转为过去的大体积序列化，
   因此把向量化留到“验算确实需要全量组合”的批处理路径再做基准驱动优化。

## 被否方案

1. **只在前端隐藏组合**：求解响应、状态快照与持久化文件仍带全部组合，240 MB
   的序列化/传输成本不变。
2. **保留求解阶段合成，只优化序列化**：仍会在每次求解时做 55 条组合的 CPU 计算，
   且状态对象继续长期占用内存。
3. **不区分工况哈希与完整 IR 哈希**：仅改组合也会使所有工况结果过期，迫使用户
   为“看哪条组合”重新求解。
4. **删除 `recompute` 端点**：会破坏已有脚本与显式全量补算的兼容入口；保留并将
   其与正常按需路径的语义分开更安全。
5. **先做组合 SIMD / GPU**：在组合结果仍被整批放入状态时，向量化只能加速算术，
   无法消除更大的序列化与内存瓶颈；收益与复杂度不匹配。

## 边界与代价

- **旧持久化结果需要重算一次**：旧结果按完整 IR 哈希命名/校验，新代码按工况哈希
  查找，旧文件不会被自动采纳（可后续做迁移/回退读取；当前采取“重新求解一次”）。
- **按需组合不持久化**：刷新页面/重启后需重新取一次；查看单条的成本远低于整批。
- **显式 `recompute` 仍可能把组合写入主结果**；下一次 `run()` / `adoptRun()` 会
  重新裁剪。需要长期批量查看的脚本应改用验收流程的临时物化入口。
- 主结果的 `combinationsDeferred` 对旧宿主/测试替身是可缺省字段：缺省时按旧口径
  （组合完整性参与判断）处理，第三方实现可以不提供新的可选服务方法。
- 设计 / 验算结果仍可能因组合定义变化而过期（其设计键包含 `loadCombinations`）；
  这与工况结果的工况哈希解耦是两件事，前者必须重新验算才能给出新组合下的结论。

## 验证

- 工作台：`workbench.test.ts` 覆盖主结果槽裁剪、改组合不过期、单条按需不写回、
  验算临时物化、`run()` 后再次裁剪；`femrs.integration.test.ts` 真机确认求解结果
  只含工况而按需组合反力平衡。
- 契约：`bio-struct-analysis` 的哈希与组合算术测试；`bio-struct-orchestrator`
  的 `includeCombinations:false` 只产工况且 provenance 绑定工况哈希。
- 服务端 / 客户端：`struct-combinations-api.test.ts`（新端点 200/400/409/422/503）、
  `struct-bridge.test.ts` 与 `loads-bridge.test.ts`（单条请求、inputHash 校验、本地缓存）、
  `case-commands.test.js` 与 `store-events.test.js`（选择器按需加载、视口合并、
  原型污染防护）。
- 下游消费：`struct-tools`、`bio-plugin-norm-cn`、四个设计插件、`python-context`、
  `frame-stress`、`case-refactor-parity` 与示例服务端测试均已按新语义更新。
