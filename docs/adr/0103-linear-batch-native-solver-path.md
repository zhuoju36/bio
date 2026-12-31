# ADR-0103：线性静力批量求解走原生 sidecar 快路径

- **状态**：已实施（2026-12-31）
- **日期**：2026-12-31
- **影响**：
  - `packages/bio-struct-solver-femrs/src/sidecar-v2-protocol.ts` / `sidecar-v2-client.ts` / `backend-native.ts`：解析和调用 `solve.batch`、`results.open`、`limits.maxBatchOpsPerCase`；
  - `packages/bio-struct-solver-femrs/src/backend.ts`：新增 `solveLinearBatch` 可选后端接口与批量请求 / 结果类型；
  - `packages/bio-struct-solver-femrs/src/solver.ts`：`solve()` 内对满足条件的线性静力工况做一次批量预计算，逐工况入口命中缓存；结果收尾仍走统一 `#linearCaseResult`；
  - 依赖 fem-rs `0.4.1` 的 `linear.batch-rhs` 能力位与 sidecar `solve.batch`。
- **关联**：fem-rs [ADR-0003](../../../fem-rs/docs/adr/0003-linear-multi-rhs-batch.md)；[ADR-0095](0095-lazy-load-combinations.md)（组合按需计算）。

## 背景

5199 汕头站模型有 6 个线性静力工况、6106 节点、19412 个单元（`frame3d` + `shell3`）。
在 fem-rs `0.4.0` 上逐工况建模并每次重新分解，6 个工况的 `solver.solve` 约 103 s；
用户体感还包括结果持久化 / 状态回读，整体更长。瓶颈是 6 次相同刚度矩阵的分解，
不是荷载装配。

fem-rs `0.4.1` 已把线性求解底层统一成多列 RHS，并在原生 sidecar 提供
`solve.batch`：一个已提交的结构模型 + 每工况独立荷载 op 列表，内核只分解一次，
多列 RHS 一次回代。Bio 需要决定在哪里接入，同时不能改变编排层的组合、状态表和
失败语义。

## 决策

在 `FemrsSolver.solve()` 的 `#withPinnedSelection` 内、`runAnalysis` 之前做一次
**保守的批量预计算**，把每个工况的 `CaseResult` 按工况名放入本次求解作用域的
缓存；`#solveCaseStatic` 命中缓存时直接返回。编排层仍照常建图、逐工况调用
`solveCase`、合成组合、维护 `statuses` / `problems`。

批量资格（全部满足才尝试，否则回退逐工况）：

- 后端实现可选的 `solveLinearBatch`，且握手声明 `linear.batch-rhs`；
- 模型只含 `frame3d` / `shell3` / `shell4`，无 MPC；无续算链；
- 工况是 `linear-static`，无 `continuesFrom`、无工况级 `prescribedDisplacements`、
  无索内集中荷载、无实体面压力；无实体 / 悬链线单元；
- 无 `frame3d` 温度梯度（该路径使用 `setFrameSectionDepth`，不在批量纯荷载
  op 白名单内，且 `clearLoads` 不会重置它）；
- 每个工况的纯荷载 op 数不超过握手 `limits.maxBatchOpsPerCase`。

执行：

1. 用结构 + 约束构建**无工况荷载的基模型**；密度保持全量，由内核
   `LinearCase.gravity_elements` 处理逐工况过滤；
2. 每个工况用 `createModel` 记录器生成纯荷载程序：先记录单元荷载 setter，
   再调用 `#applyLoads`（节点力 / 温度 / 初应变 / 2D 初应变）；
3. 调一次 `backend.solveLinearBatch`，拿回每个 `caseId` 的线性结果；
4. 每个工况用与逐工况路径**同一个** `#linearCaseResult` 收尾，保证端力口径、
   缺省字段、自动约束 / 局部基与查询行为一致；
5. 任何一步不满足或抛错都返回 `undefined`，由原路径逐工况重算；不把失败伪装成
   结果，也不把半成品写入工况表。

WASM 侧的 `FemStaticBatch` 不接入 Bio 的日常求解：Bio 的 WASM 路径没有 native 的
纯荷载记录器（`WasmFemrsBackend.createModel` 会构造真实模型），而批量接口要求为
每个工况提供完整模型。保留为显式 WASM 批量 API，不做隐式降级。

## 被否方案

- **在编排层加 `solveCases` 回调**：需要改 `bio-struct-orchestrator` 的公共
  `StructSolverService` 契约，且组合 / 续算 / 状态表的细节会扩散到编排层；本次
  只需加速已规划的线性静力逐工况调用，放在适配层更小。
- **`reuseFactor` + 逐工况 `solve`**：仍要每工况一次 `solve` 请求和结果读取，
  没有利用多列 RHS 的一次回代；保留给需要逐工况更新荷载的场景。
- **把批量做成默认、失败即报错**：批量只是优化，失败时让原逐工况路径给出真正的
  能力 / 输入错误更安全；资格检查也避免对不支持模型做无效工作。
- **在 Bio 里自行重新实现 `solve.batch` 的荷载 op 解释**：会与 sidecar 的荷载
  op 语义分叉；只把 sidecar 已支持的 op 原样记录并发送。

## 后果

- 5199 同模型实测（0.4.1、`includeCombinations=false`、同一台机器）：
  批量 38.0 s，逐工况 105.2 s，加速 2.77×；6 个工况的 `CaseResult` 全字段逐位
  一致。
- 结果恢复仍逐工况；组合仍由编排层计算；UI 无需改动。
- 批量路径只覆盖线性静力；模态 / 屈曲 / 时程 / 非线性 / 弧长、含 MPC / 悬链线 /
  实体的模型继续逐工况，不会静默降级。
- 批量结果不保留可查询句柄；Bio 的资格检查排除了需要实体应力 / 悬链线索查询的
  模型，避免「批量算完却查不了」。
- 大型模型单工况可能有数万条节点荷载；sidecar 的 `maxBatchOpsPerCase` 单独设为
  100000（与 `maxOpsPerChunk` 分开），Bio 在发请求前检查该上限。
