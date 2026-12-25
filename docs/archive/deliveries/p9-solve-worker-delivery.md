# P9 交付：求解进 worker 线程（不阻塞 / 可取消 / 并发 409 可观测）

- 分支：`feat-solve-worker`（基于 `main` `2cb0b0e`，未合并）
- 关联 ADR：[ADR-0034](../../adr/0034-solve-worker.md)
- 验收：`docs/ui-mockups/real/p114-acceptance.mjs`（51/51 PASS）

## 1. 交付清单

### 新增（服务端 / worker）

| 文件 | 作用 |
|---|---|
| `examples/bio-demo-web/src/solve-worker.ts` | worker 入口：解析 `workerData` → 构造环境 → `open()`+`run()` → `ready/log/result/error` |
| `examples/bio-demo-web/src/solve-worker-protocol.ts` | 消息与错误码、`workerData` 运行时校验、10 分钟超时常量 |
| `examples/bio-demo-web/src/solve-service.ts` | worker 内的最小求解环境（同一批注册表 + femrs 内核预加载 + `multistory` 特化） |
| `examples/bio-demo-web/src/solve-worker-runner.ts` | 主线程登记表：启动、转发、取消、超时、`terminate + await exit`、`activeCount` |

### 修改（服务端）

| 文件 | 改动 |
|---|---|
| `examples/bio-demo-web/src/solve.ts` | 拆成 `prepareSolveRequest` / `openSolveDocument` / `solveResponseOf`；`solveRequest` 保持原行为（主线程路径，供基准端点与测试） |
| `examples/bio-demo-web/server.ts` | `/api/solve`、`/api/solve/stream` 改 worker；新增 `POST /api/solve/cancel`；并发判据改登记表；断开/超时/错误接线 |
| `examples/bio-demo-web/src/solve-in-progress.ts` | 409 文案指向「取消求解」（不再说"刷新页面"） |
| `packages/.../struct-workbench/src/{services,workbench,index}.ts` | 新增 `adoptRun(run)`：按 `inputHash` 登记 worker 算出的结果（见 ADR §D4） |

### 修改（客户端）

| 文件 | 改动 |
|---|---|
| `examples/bio-demo-web/public/struct-workbench-bridge.js` | `readSolveStream` 认 `start` / `cancelled`；`runSolveStream` 透传 `onStart`；新增 `cancelSolveRequest` |
| `examples/bio-demo-web/public/app.js` | `source.runStream` 透传 `onStart`；数据源新增 `cancelSolve(solveId)` |
| `packages/.../client/solve-dialog.js` | 「取消求解」按钮、`cancelled` 记录/摘要、`setSolveId`、取消失败回退 |
| `packages/.../client/analysis-commands.js` | 首行 `solveId` 接线取消；`solve-cancelled` 走"已取消"而不是失败 |
| `packages/.../client/{store,analysis-status}.js` | 新增 `cancelled` 阶段与 `cancelSolve()` 迁移 |
| `packages/.../client/messages.js` | 中英成对词条（取消、已取消、取消失败、reveal-cancelled） |

### 测试 / 文档 / 验收

| 文件 | 内容 |
|---|---|
| `examples/bio-demo-web/src/solve-worker.test.ts` | 9 项：等价性（含混合夹具 / storey）、启动失败、特化缺失、取消、超时、畸形输入 |
| `examples/bio-demo-web/src/solve-stream.test.ts` | 新增 start / cancelled / cancelSolveRequest 契约 |
| `packages/.../client/test/{solve-dialog,analysis-status}.test.js` | 取消按钮 / cancelled 阶段 / store 迁移 |
| `docs/adr/0034-solve-worker.md` | 决策、取舍、被否方案、启动开销实测 |
| `docs/ui-mockups/real/p114-acceptance.mjs` | 真机验收（自起 5179 / 5169 两个实例） |
| `docs/ui-mockups/real/p114-0{1..5}-*.png`、`p114-verify-log.txt` | 截图与验收日志 |

## 2. 关键取舍

### 2.1 worker 内注册表如何与主线程一致

- 用**同一批注册表类**构造 `StructWorkbench`（不经过 cordis；`WorkbenchDeps` 本来就
  允许脱离容器驱动）；
- 求解器只注册 `FemrsSolver`，**内核只加载一次**（启动期就回答"在不在"，失败给
  可操作消息，而不是等第一次 `run()` 报 `Cannot find module`）；
- 特化注册 `multistory` 的 `storeyKind`；主线程把当前 profile 的**特化 id 列表**
  放进 `workerData.specializationIds`，worker 构造完逐项核对，缺一个就
  `worker-specialization-missing` 显式失败（消息点名缺谁、改哪里）；
- 指标 / 验算 / 库 / 组合生成器给空表：`run()` 不读它们；worker 只求数值，不跑验算。

等价性的**判据**不是"数字看起来一样"，而是：

1. 两条路径共用 `prepareSolveRequest`（同一份解析 / 版本门）与 `solveResponseOf`
   （同一份响应构造）；
2. worker 与主线程用同一份 `StructWorkbench` 实现；
3. `adoptRun` 用**同一个 `inputHash`** 把结果绑回当前文档；
4. 测试逐位比较 `inputHash / 位移 / 反力 / 端力 / 状态表`。

### 2.2 取消语义

- 取消 = `worker.terminate()`：同步 WASM 没有协作式中断点，**不存在部分结果**；
- 流式：首行 `{type:'start', solveId}`；取消后写 `{type:'cancelled'}` 再结束；
- 非流式：客户端断开 → 终止 worker（没有接收方，不写响应）；
- 未知 / 已结束 `solveId` → 404 `solve-not-found`（不假装成功）；
- UI：`cancelled` 是独立状态（warn 色、无错误计数、aria-live polite），
  解除阻塞、可立刻重算；日志写"正在取消求解…"与"求解已取消"。

### 2.3 并发语义

- `SolveWorkerRegistry.isRunning()` 是判据（求解搬进 worker 后主线程 `solving`
  恒为 false，旧判据会让 409 永远触发不了）；
- 所有写端点的 409 统一走 `respondSolveInProgress`（`registry || 主线程 pending`）；
- 第二个求解请求在**写响应头之前** 409，流式端点不会先 200 再在流里报并发。

### 2.4 超时 / 泄漏

- 10 分钟超时 → `terminate` + `solve-timeout`（非流式 504）；
- 所有路径（结果 / 错误 / 取消 / 超时 / 断开）都走同一个
  `terminate → await exit → 删登记表 → 结算 Promise`；
- `activeCount` 必须归零：单测每次结束都断言；真机验收在取消后立刻再求解（200）。

### 2.5 一个必要的契约新增：`adoptRun`

worker 算出的 `AnalysisRun` 必须登记回主线程工作台，否则 `/api/state`、
结果面板、导出都看不到一次成功求解。`adoptRun(run)`：

- 重新派生当前文档算 `inputHash`，与 `run.inputHash` 不一致就拒绝；
- 与 `run()` 同口径：`analysisBlocked()` 时拒绝；登记成功发 `struct/result-changed`；
- 不重复检查 / 派生 / 求解（那些在 worker 里做过）。

## 3. 等价性证据

测试：`examples/bio-demo-web/src/solve-worker.test.ts`（真机 femrs，无产物时 skip）。

| 夹具 | 内容 | worker vs 主线程 |
|---|---|---|
| `portal-frame` | 框架 + 静力/风/组合，60 自由度 | `inputHash=a54cc427` 相同；位移 / 反力 / 端力 / 状态表 `deepEqual` |
| P9 混合夹具 | 悬臂框架 + 顶面壳（4 点）+ hex8 体块 + 一个线性静力工况（共结点） | `inputHash=5b7bb3b2` 相同；位移 / 反力 / **实体应力** /（存在的）端力 `deepEqual` |
| `portal-frame` + `storey` 分组 | 框架 + 一个 `storey` 分组、项目声明 `multistory` | worker 的 `check()` 无 `group-kind-unknown` / `specialization-missing`；空注册表对照会降级 |

补充：门式刚架真机基准 `max|u| = 1.0743182448e-3 m`（`assembly.test.ts`），
两条路径的响应里该值逐位相同。

## 4. 测试与验证（实际输出）

命令与结果（2026-11-27，本 worktree）：

```text
pnpm run build                        通过（tsc -b，无输出）
pnpm test                             通过：4 个套件全 0 fail / 0 skipped
  packages/*/src/*.test.ts            tests 3022 / pass 3022
  packages/*/test/*.test.js           tests 289 / pass 289
  packages/bio-plugin-struct-workbench/client/test/*.test.js  tests 912 / pass 912
  examples/bio-demo-web/src/*.test.ts tests 674 / pass 674
pnpm run typecheck                    通过（全部 tsconfig.test.json）
pnpm run check:styles                 通过（新增违规 0）
node docs/ui-mockups/real/p114-acceptance.mjs   51/51 PASS
```

（基线是 `3022 / 289 / 907 / 661`；新增的是本任务加的测试：
client +5 = 912，demo +13 = 674。）

## 5. 真机验收（p114）

`node docs/ui-mockups/real/p114-acceptance.mjs`：**51/51 PASS**，控制台 0 error。
两个隔离实例：正常内核 `:5179`、坏内核 `:5169`（`FEMRS_MODULE` 指向不存在文件）。

| 项 | 证据 |
|---|---|
| ① 正常求解 | 11 条日志逐条到达、摘要「求解完成」、求解器 `femrs`、`/api/struct/state.run` 非空且 `stale=false`；`p114-01-normal-done.png` |
| ② 大模型取消 | space-truss（9800 构件）求解中「取消求解」可点；取消后摘要「求解已取消」、状态 `⊘ 求解已取消`、进度停、可关闭、日志 5→5 条不再增长；取消后立刻再求解 200；`p114-02-solving-cancel.png`、`p114-03-cancelled.png` |
| ③ 并发 409 | 第二个 `/api/solve` HTTP 409 `solve-in-progress`；第二个流式请求在写头前被拒；`p114-04-concurrent-409.png`（面板是脚本抄写的真实响应体，非产品 UI） |
| ④ 不阻塞 | 求解期间 `/api/state` 3 次：283 / 177 / 104 ms（最慢 < 2 s；实现上主线程只做解析/派生与转发） |
| ⑤ 无 wasm | `/api/solve` 503 `wasm-missing`，消息点名缺的文件与 `FEMRS_MODULE` / wasm-bindgen；UI 红色摘要 + 可操作原文；`p114-05-wasm-missing.png` |

日志：`docs/ui-mockups/real/p114-verify-log.txt`（含每条 PASS/FAIL、服务端日志尾部）。

## 6. 遗留风险

1. **每次求解多 0.25–0.7 s 启动**（内核加载占大头）：短求解是净开销；实测 <1 s，
   ADR-0034 §D1 记录了">1 s 再谈池化"的门槛；
2. **主线程仍要派生一次**（解析 + `adoptRun` 的 `inputHash` 校验）：大模型上是
   几百毫秒级，但不阻塞求解本身；若将来要"主线程零派生"，需要把派生结果也从
   worker 回传（会改变 `/api/state` 的数据来源，属另一项决策）；
3. **`/api/bench/solve` 仍在主线程**：基准端点本来就在测主线程耗时，不服务交互式
   用户；未接 worker（接了就测不到"主线程跑多久"）；
4. **取消是硬终止**：worker 内没有机会写"已取消"日志，客户端自己补一条；
5. **worker 环境不含验算 / 库 / 组合生成器**：将来若在 worker 内跑验算，必须
   重新回答"规范插件怎么装配"（不能顺手复制主线程注册表）。
