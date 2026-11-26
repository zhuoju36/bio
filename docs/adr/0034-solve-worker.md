# ADR-0034 求解放进 worker 线程：长任务不阻塞事件循环、可取消、并发 409 可观测

- 状态：**accepted（P9，2026-11-27；实现与真机验收同日完成）**
- 关联：ADR-0017（三层数据 / 结果按 `inputHash` 绑定）、ADR-0012（profile 装配）、
  ADR-0018（验算插件）、ADR-0024（工况即分析）
- 交付：`examples/bio-demo-web/src/solve-worker.ts`（worker 入口）、
  `solve-worker-protocol.ts`（协议）、`solve-service.ts`（最小求解环境）、
  `solve-worker-runner.ts`（主线程登记表）、`server.ts`（HTTP 接线）、
  `solve.ts`（解析 / 响应构造拆分）、`p114-acceptance.mjs`（真机验收）
- 契约变更：`StructAnalysisService.adoptRun(run)`（见 §D6）

## 背景

P9 之前 `/api/solve` 与 `/api/solve/stream` 都在**主线程同步**调用 WASM 求解：

```
请求 → solveRequest(...) → service.open(document) → service.run(...) → 响应
                                  └── 内核是同步 WASM：这段时间事件循环完全停摆
```

由此产生三个在真机上可复现的问题：

1. **长任务卡死整个宿主**：门式刚架几十毫秒没事，space-truss（9800 构件）
   一次求解就是几秒到几十秒；期间 `/api/state`、SSE、其它用户请求全部排队，
   浏览器看起来"服务挂了"。
2. **并发 409 不可观测**：`respondSolveInProgress` 读工作台的 `solving` 位，
   但第二次请求根本得不到事件循环——它要等第一次求解**算完**才被处理，
   于是永远看到 200。P93 的 409 只在"替身求解器 + 等待 gate"的 harness 里
   成立，真机不成立。
3. **不能取消**：同步 WASM 没有协作式中断点，旧文案只能写"请刷新页面
   （服务端会算完本次请求）"。

## 决策

### D1 每次求解一个 worker 线程，不做常驻池

- worker 由 `new Worker(new URL('./solve-worker.ts', import.meta.url))` 启动；
- worker **只处理一次**求解：`open(document)` → `run({onLog})` → 回传
  `AnalysisRun` 或可操作错误；
- 结束后主线程 `terminate()` 并 `await exit`（见 §D7）。

**为什么不是常驻池**：实测启动开销（本机、portal-frame 60 个自由度，
见 §验证 D）——worker 就绪 249–661 ms（冷启动 543–661，warm 249），
`spawn → 结果` 332–864 ms，而求解本身 49–154 ms。也就是说**启动比求解还贵**，
池化看起来"划算"；但池化要回答"哪个线程算哪份文档、WASM 内核的内存与
线程状态要不要复用、取消一个任务后线程还能不能再用"——这些问题在
"一次一个 worker"里根本不存在。当前需求是"不阻塞 + 可取消"，不是吞吐；
按项目规则（先跑通最小实现、不为未完成的复杂度拆掉能跑的东西）**先池化条件
不成立**：>1 s 才讨论池化，实测 <1 s。将来若单次求解普遍 > 数秒、或需要并发
多份模型，再按"每线程一个常驻实例 + 任务队列"演进，接口不变（`SolveWorkerRegistry`）。

### D2 worker 内的最小求解环境必须与主线程一致

worker 里没有 cordis 容器，但编排实现 `StructWorkbench` 本来就是可以脱离
cordis 驱动的（`WorkbenchDeps` 注入）。`solve-service.ts` 用**同一批注册表类**
构造它：

| 注册表 | worker | 与主线程一致吗 |
|---|---|---|
| `StructSolverRegistryImpl` | 只注册 `FemrsSolver`（同一份 `load`） | 一致（主线程的求解器选择也只会选它） |
| `StructSpecializationRegistry` | 注册 `multistory` 的 `storeyKind` | **由协议保证**（见下） |
| `MetricRegistry` / `CheckRegistry` / 库 / 组合生成器 | 空表 | `run()` **不读**它们；验算不是求解 |

**为什么特化必须一致**：`StructWorkbench.check()`（求解前那一步）用特化注册表
校验文档——分组种类未登记 → `group-kind-unknown`，项目声明的特化未装配 →
`specialization-missing`。它们是 warning，不阻断求解，但会改变日志与 `check()`
的结论。只"数字一致、诊断不一致"不是等价。

**保证方式（不是口头约定）**：主线程启动 worker 时把当前 profile 的特化 id
（`activeSpecializationIds()`）放进 `workerData.specializationIds`；worker 构造完
环境后逐项核对，缺任何一个就**显式失败** `worker-specialization-missing`，
消息点名缺谁、改 `solve-service.ts` 的 `SOLVE_WORKER_SPECIALIZATIONS`。
`examples/bio-demo-web/src/solve-worker.test.ts` 用含 `storey` 分组的文档钉住
"worker 的 check() 与主线程同口径"，并用空注册表做对照（证明断言能失败）。

### D3 输入解析留在主线程，worker 只算

`workerData`：

```ts
{
  document: ProjectDocument,   // 已按请求解析好的文档（版本门/截面覆写/会话归属都已完成）
  workspaceId: string,         // 仅日志
  caseName?: string,
  femrsModule: string,         // femrs.js 绝对路径（主线程探测 / FEMRS_MODULE）
  specializationIds: string[], // 等价性核对（见 D2）
}
```

**为什么不在 worker 里解析 workspace**：文档归属（"工作台当前文档"）只有主线程
知道（`DocumentSession` + 活动 profile 的工作台），worker 再实现一遍必然得到
第二套"要算哪份模型"的答案。请求里的 `sections` 已经在装配阶段换算进文档，
**不再单独传给 worker**（传了也不会用：worker 拿到的是装配结果）。

主线程仍然 `service.open(document)`（`openSolveDocument`）：`/api/state`、结果
面板、导出读的是工作台的当前文档与结果缓存，两边必须是同一份；这一步只做
严格打开/检查，不求解。

### D4 结果登记：新增 `adoptRun()`，仍然只有 `inputHash` 一个有效性判据

求解搬进 worker 后，主线程工作台不再 `run()`。如果不管，`/api/struct/state`
（结果面板、导出、SSE 的数据源）看不到一次成功求解——比阻塞更糟
（"算完了但界面没有"）。

`StructWorkbench` 新增 `adoptRun(run)`：

1. 重新派生当前文档并算 `inputHash`，与 `run.inputHash` 比对，不一致就**拒绝
   登记**（错误里带两边哈希前缀）——这是与 `result()` 过期判定**同一个哈希**，
   不新增第二套"结果是否有效"的真相；
2. `analysisBlocked()` 时拒绝（与 `run()` 同口径）；
3. 登记成功发 `struct/result-changed`（订阅方在事件里 `result()` 必须已可见）；
4. **不做**检查 / 派生 / IR 校验 / 求解——那些在 worker 里已经做过。

这个方法是"执行位置改变"的必要配套，不是新分层：工作台仍是"当前结果是哪一份"
的唯一所有者。

### D5 取消语义：terminate 线程，没有部分结果

| 场景 | HTTP | 客户端看到 |
|---|---|---|
| 流式求解中点「取消求解」 | 取消端点 200；原流写 `{type:'cancelled'}` 后结束 | 摘要"求解已取消"、状态胶囊 `⊘ 求解已取消`、可关闭、可立刻重算 |
| 非流式求解被取消（客户端断开 / 端到端取消） | 409 `{code:'solve-cancelled'}` | 与普通失败同一形状，但 code 区分"用户停止" |
| 未知 / 已结束的 `solveId` | 404 `{code:'solve-not-found'}` | 提示"本次求解已经结束"，不假装取消成功 |
| 客户端断开（`response.close` 且未结束） | —（没人接收） | 服务端终止 worker |

- 取消是**杀死线程**：同步 WASM 没有协作式中断点。因此**没有部分结果**，
  不缓存任何东西（工作台的 `#lastRun` 不变），流里也不写 `result`；
- 取消与失败在 UI 上是**两种状态**：`cancelled` 用 warn 色、无错误计数、
  aria-live polite、不出现「查看问题」；
- 取消之后工作台**回到可编辑**：登记表立即清除，后续写端点不再 409。

### D6 并发语义：在途登记表是唯一判据

`SolveWorkerRegistry.isRunning()` = 有在途 worker。所有写端点（求解 / 打开 /
生成 / 编辑 / 清结果）的 409 判定改为
`solveWorkers.isRunning() || structAnalysis.solving`——保留后半句是因为 `/api/bench/solve`
等主线程路径仍然存在。

- 同一时刻只允许一次求解（与 ADR-0017 的"结果对应哪次输入不可判定"同一理由）；
- 第二次 `/api/solve` 与 `/api/solve/stream` 在**写响应头之前**就 409，
  客户端按普通错误处理；流式端点不会先 200 再在流里报并发；
- 409 文案改为指向「取消求解」，不再教用户刷新页面。

### D7 超时与泄漏：terminate + await exit，登记表归零

- **超时**：10 分钟（`SOLVE_WORKER_TIMEOUT_MS`）。到点 terminate + 错误码
  `solve-timeout`（非流式 504）。超时不改变任何数值语义，只给"卡住"一个出口；
- **每条路径都走同一个 `#shutdownWorker`**：`terminate()` 之后 `await exit`，
  **然后**才从登记表删除并结算 Promise。`await job.promise` 返回时线程已经退出；
- **无泄漏的可观测证据**：`registry.activeCount` 必须归零。单测在每次
  result / error / cancel / timeout 后断言；真机验收在取消后立刻再发一次求解
  必须 200（若残留登记，会 409）；
- **客户端断开**：`response.on('close')` 且未 `writableEnded` → 取消。
- **启动失败**：缺 wasm / workerData 形状不对 / 特化缺失都在 worker 里转成
  `{type:'error', code, message}` 再退出，主线程**总能拿到可操作消息**；
  `error`/非零 `exit` 只会是兜底（`worker-start-failed` / `worker-crashed`）。

### D8 响应体形状：不变，只新增两种事件

非流式仍是原 JSON（`SolveResponse`，逐字段不变，`encodeSolveResponse` 仍只做传输
压缩）。流式仍是 NDJSON，新增：

- 首行 `{type:'start', solveId}`（取消用）；
- 取消时的 `{type:'cancelled'}`（无 `error` 字段）。

客户端 `readSolveStream` 对旧宿主兼容：不认识 `start` 时照常工作（只是没有取消
按钮），不认识 `cancelled` 会按未知事件报错——两边版本必须一起升级；这在本项目
"未上线、不需要向后兼容"的范围内，验收里用**同一份**服务端/客户端跑。

## 被否方案

| 方案 | 否掉的理由 |
|---|---|
| 保持主线程，只给 409 加个"在算"标志 | 标志在事件循环里根本发不出去；不解决卡死 |
| 用 `child_process` 而不是 worker | 跨进程要序列化全部输入/输出（大模型 8.8 MB 响应），且共享不了 `FemrsModule` 的加载路径；worker 的结构化克隆已足够 |
| 把 WASM 改造成 async / 可中断 | 要改内核与算法（本任务明确不改求解算法），且 WebAssembly 线程/中断不是当前依赖能提供的 |
| 取消用 `Atomics` 标志 + 内核轮询 | 内核里没有轮询点；等于改内核 |
| 结果不登记，`/api/state` 另存一份 | 制造第二份"当前结果"，与 ADR-0017 §一冲突 |
| 常驻线程池 | 见 D1：启动 <1 s，池化带来的状态复用问题远大于收益 |

## 后果 / 剩余风险

- **每次求解多 0.25–0.7 s 启动**（内核加载占大头）；对短求解是净开销，
  换来的是事件循环不被阻塞与可取消。已记录实测，超过 1 s 再谈池化；
- **内存峰值**：主线程与 worker 各持一份派生模型（worker 内 derive 一次、
  主线程 derive 一次用于显示/adoptRun 校验）。大模型下这是可感知的内存开销，
  但远小于主线程被阻塞的代价；
- **`/api/bench/solve` 仍在主线程**：它是基准端点（本来就要测"主线程跑多久"），
  不服务交互式用户；不属于本次"交互式求解不阻塞"的范围。若将来要它也不阻塞，
  应接同一个 registry；
- **取消是硬终止**：worker 里没有机会写"已取消"日志，所以 UI 的"正在取消求解…"
  由客户端自己写；服务端只保证线程退出与流结束；
- **worker 里的环境是"最小等价"**：不含验算 / 库 / 组合生成器。将来若要求
  worker 内跑验算，必须重新回答"规范插件在 worker 里怎么装配"，不能顺手复制。

## 验证

- 单测 `examples/bio-demo-web/src/solve-worker.test.ts`（9 项）：
  - 门式刚架：worker 与主线程 `solveRequest` 的 `inputHash` / 位移 / 反力 /
    端力 / 状态表逐位一致；
  - 混合夹具（框架 + 面 + 体块 + 工况）：两条路径逐位一致，且结果里确有体块应力；
  - 含 `storey` 分组：worker 的 `check()` 无 `group-kind-unknown` /
    `specialization-missing`（空注册表对照会降级）；
  - 启动失败（坏路径）→ `wasm-missing` + 可操作消息；
  - 少装特化 → `worker-specialization-missing`；
  - space-truss 在途取消 → `solve-cancelled`、线程退出、`activeCount === 0`；
  - 超时 → `solve-timeout`、清理；
  - `workerData` 畸形输入不抛 TypeError。
- 真机验收 `docs/ui-mockups/real/p114-acceptance.mjs`：51/51 PASS，见
  `docs/p9-solve-worker-delivery.md` 与 `p114-verify-log.txt`；
- 全仓 `pnpm test` / `pnpm run typecheck` / `pnpm run check:styles` 全绿
  （计数见交付文档）。

### D 启动开销实测

条件：Node 24、本机、portal-frame（60 自由度）、与全量测试并行（数值是上界）。

| 次数 | worker 就绪（ms） | spawn → 结果（ms） | 求解本身（ms） |
|---|---|---|---|
| 1 | 543 | 783 | 154 |
| 2 | 661 | 864 | 118 |
| 3 | 379 | 485 | 60 |
| 4 | 263 | 339 | 49 |
| 5 | 249 | 332 | 51 |

结论：**<1 s**（warm 约 0.25–0.35 s），不满足"池化"的讨论门槛。
