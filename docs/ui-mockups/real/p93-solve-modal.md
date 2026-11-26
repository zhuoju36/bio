# P93 求解模态：实时日志 + 求解期间禁止模型操作

> 基线 `main@5018f9f`（P91 已把求解状态收窄为功能区单一胶囊）。
> 本任务把 P91 遗留的「求解过程模态 + 实时日志」补上，并且**不加第二处状态显示**：
> 过程/详情只在模态里，SSE 仍然只发结果身份事件。

## 边界

- **不改求解器算法**：日志是观测性回调，不参与数值；不给内核加逐工况进度。
- **不改 SSE**：`struct/events` 仍只有 `struct/document-changed` /
  `struct/result-changed`；日志只走一次请求的 NDJSON 流。
- **不做假取消**：服务端当前无法中断同步 WASM，求解中关闭按钮禁用、无取消按钮。
- 不改工况树/profile/struct 去 CAD/CAD 绘图；模态只在 UI 求解命令里出现，
  AI 工具与脚本调 `run()` 不受影响。

## 服务端日志契约

`StructAnalysisService.run` / `runStaged` 的 `RunOptions.onLog`（可选）：

```ts
interface SolveLogEntry {
  at: string                       // ISO-8601，取编排层 now()（与 elapsedMs 同钟）
  level: 'info' | 'warn' | 'error'
  scope: string                    // 稳定英文，不翻译
  message: string                  // 可读中文（含数量/原因）
}
```

`scope`：

| scope | 时点 / 内容 |
|---|---|
| `request` | `solveRequest` 收到请求：工作区 / 文档 / 工况范围（流端点专属入口） |
| `run` | 开始（文档/目标）、结束（总耗时/inputHash/工况完成/未运行/失败/警告/跳过组合）、失败原文 |
| `model` | 模型检查与派生完成（节点/单元/工况数、文档 & 派生 warning、耗时） |
| `case:<名>` | 交给求解器前"开始"；返回后按状态表报"完成 / 未运行 + 原因 / 未完成 + 原因" |
| `combination:<名>` | 组合开始；有结果完成、没结果 warn；被跳过的组合 warn 并带原因 |
| `stage:<名>` | 逐阶段：第 k/n 阶段开始（新增单元/构件）与完成（提示数） |

级别约定：开始/完成/成功 `info`；条件性跳过、warning、未运行 `warn`；
求解失败 / 失败工况 `error`。`onLog` 抛错被编排层吞掉（流断开不能把已算出的结果变成失败）；
条目是纯数据、可序列化。逐工况耗时**不伪造**：内核一次调用解整批，日志只报真实的
开始入队时刻与结果状态结论；总耗时在结束条目里。

## 流式端点 `POST /api/solve/stream`

- 请求体与 `/api/solve` 相同（`workspace` / `sections` / `document` / `mode` / `caseName`）。
- 成功：HTTP 200 + `application/x-ndjson`，逐行
  `{type:'log', at, level, scope, message}`，最后一行
  `{type:'result', result: <与 /api/solve 完全相同的响应体>}`。
- 失败：能力缺失 / JSON 非法在写头前 4xx JSON；求解失败（含并发）HTTP 200 +
  `{type:'error', error:{message, code?}}` 后正常结束。客户端按 `type` 区分，
  不会把错误行当结果；`code:'solve-in-progress'` 表示并发拒绝。
- 与旧端点共用 `solveRequest` / 会话归属 / 能力守卫 / 求解器选择；旧端点行为不变。
- 并发求解仍由 `run()` 的 `#pending` 拒绝；流端点把错误映射成流内 error（写头前
  已并发时直接 409 JSON）。

## 求解期间写操作防御

服务层本来就会在 `#pending` 时拒绝 `edit()` / `open()` / `clearResults()` /
并发 `run()`。本次加了两层：

1. `StructAnalysisService.solving`（只读观测位）——demo 写路由在解析请求体后、
   调用纯编辑函数前先判，直接返回 **409**：
   `{ error: { code:'solve-in-progress', message:<可操作中文>, field:'document' } }`；
   覆盖 members / nodes / restraints / links / loads / patterns / load-cases /
   load-combinations / definitions / libraries / open / document/open / undo /
   redo / workspace save / generate / results-clear / solve / solve/stream；
2. 服务层原文识别（`isSolveInProgressError`）兜住竞态：即使前置判定漏了，
   `edit()` 抛出的「正在计算…」也会被映射成 409，而不是 500/400。

**真机 409 证据的诚实说明**：femrs 是同步 WASM，求解期间 Node 事件循环被占满，
演示服务上的并发 HTTP 请求只能排队到求解结束——因此无法在 5150 直接观察到"求解中
curl 写端点 → 409"。验收脚本因此在 **5149** 起一个 harness：同一份真实
`StructWorkbench` + 一个等待 gate 的替身求解器（保持 `#pending` 可观察），HTTP 层
调用产品代码的 `writeSolveInProgress`，再用真实 curl 打 members / solve /
solve/stream / open，四条全部 409 `solve-in-progress`（见日志）。内核改成
worker/可中断后，这个并发窗口才会在演示服务上自然可见。

## 客户端模态

新文件 `packages/bio-plugin-struct-workbench/client/solve-dialog.js`：

- 标题「分析运行 — <项目名>」；副标题「求解器 · 工况数 · 开始时间」，求解器未返回时
  写「待定」，完成后更新为真实 `solverId`。

- 平台 `api.openDialog({modal:true})`：遮罩 + 焦点陷阱；求解中 `onBeforeClose`
  返回 false（Esc / 标题栏 ✕ / 空白处都关不掉），标题栏 ✕ 与底部「关闭」同时禁用；
  无取消按钮。
- 日志区：时间 / 级别 / 范围 / 消息，逐条追加、自动滚底、可复制（内存上限 2000 条，
  超出丢最早并记 `droppedLogs`）。
- 摘要：求解中蓝 + 原生 `<progress>` 不确定进度；完成绿；有警告琥珀（文档 issues
  或日志 warn）+「查看问题」；失败红 + 错误原文完整展示（`white-space: pre-wrap`）
  +「查看问题」。完成后「查看结果 / 查看问题 / 关闭」可用。
- 缓存：最近一次运行的记录只在模块内存里（不落盘），关闭后点击功能区
  `struct.analysis.status` 胶囊**优先重开该次日志**；无缓存（刷新页面后）退回
  P91 的结果/问题落点。
- 阻塞：模态期间鼠标被遮罩挡住；求解中捕获阶段吞掉 Ctrl+Z/Y、Delete、Backspace、
  F5、Esc 与绘图字符键；`canEditModel` 把 `analysisStatus.phase==='solving'` 视同
  不可写，`withModelLock` 让服务面写方法（save*/generate*/undo/redo）在求解中
  **零调用**返回 `solve-in-progress`；`store.solving` 是同一判定的直读出口。
- 允许"刷新即恢复"：模态与锁都是会话态；超过 5 分钟没有新日志时补一条"可刷新恢复"
  提示，不自动解锁（服务端可能仍在算，自动放行会诱导重复求解）。

## 接入

`analysis-commands.js` 的 `solve()` / `solveCase()` / `solveStaged()`：

1. 先开模态并 `store.beginSolve()`；有 `source.runStream` 时传 `onLog` 逐条追加；
2. 宿主缺流能力 → 回退旧 `run`，模态先显示"该宿主不支持实时日志，求解完成后显示摘要"，
   完成时补一条完成日志；`runStream` 返回 404/405（`code:'stream-unsupported'`）
   也走同一回退，不把"路由不存在"当求解失败；
3. 成功 `session.finish(...)`、失败 `session.fail(服务端原文, ...)`，`analysisStatus`
   仍按 P91 状态机更新（没有新增底栏/banner/toast）。
4. 桥接：`public/struct-workbench-bridge.js` 新增 `readSolveStream` / `runSolveStream`
   （任意 chunk 边界、非法行/缺 result 可读错误、Abort 保留、onLog 抛错隔离），
   `app.js` 挂 `source.runStream`；旧 `source.run` 不变。

## 测试

新增/改动测试：

- `packages/bio-plugin-struct-workbench/src/workbench.test.ts`：onLog 顺序/级别/
  每工况条目、失败原文、回调抛错隔离、`solving` 观测位 + 并发/编辑拒绝；
- `examples/bio-demo-web/src/solve-stream.test.ts`：`solveRequest` 透传 onLog、
  NDJSON 任意分块、error 行 code、非法行/缺结果、Abort、404 标记、409 writer；
- `client/test/solve-dialog.test.js`：状态机（solving/done/warn/fail）、关闭禁用/
  完成可关、日志追加/滚底/上限、重开不重复、回退、快捷键拦截；
- `client/test/analysis-commands.test.js`：胶囊重开日志（不是直接跳结果）；
- `client/test/model-lock.test.js`：求解中写方法零调用、错误码 `solve-in-progress`。

全仓数字（本分支实跑）：

| 组 | 测试数 |
|---|---|
| `packages/*/src/*.test.ts` | 2779（基线 2775，+4 workbench） |
| `packages/*/test/*.test.js` | 277（不变） |
| workbench client | 796（基线 777，+19） |
| demo `src/*.test.ts` | 571（基线 560，+11） |
| struct-analysis | 825（不变） |
| struct-model | 501（不变） |
| norm-cn | 156（不变） |

`pnpm test` / `pnpm typecheck` / `pnpm build` 全过；i18n 覆盖率 64.2%（要求 ≥63.9%）。

## 真机验收

脚本：`node docs/ui-mockups/real/p93-acceptance.mjs`（自起 5150，隔离
`/tmp/p93-data` / `/tmp/p93-workspace`；409 harness 用 5149；不抢 5151–5186）。
为了让截图里的"实时日志"可观察，页面注入一层**仅客户端**的 fetch 包装，按 90ms/行
转发真实 NDJSON 流（服务端仍是真的边算边写，不伪造日志内容）。

| 截图 | 验证 |
|---|---|
| `p93-01-modal-solving.png` | 门式刚架求解中：模态出现、日志已有 request/run/model、关闭禁用、进度条、遮罩 |
| `p93-02-modal-done.png` | 完成绿色摘要；日志含开始/派生/每工况/组合/结束；关闭可用 |
| `p93-03-modal-failed.png` | 注入 422 多行原文：红色摘要 + 原文完整 + 日志 error 行 |
| `p93-04-modal-warning.png` | 注入 1 条 warning：琥珀摘要；「查看问题」切底栏 issues |
| `p93-05-reopen.png` | 关闭后点胶囊重开同一份日志（不重复、不重算） |

日志：`p93-verify-log.txt`（**47/47** checks；Esc/Delete/底层点击不关窗；
失败/警告/重开；curl 409 四条；控制台 0 error）。

## 遗留

- **取消**：服务端同步 WASM 不可中断，本次不做；`#runningMessage` 的解除条件仍是
  "求解改由可中断 Worker 承载或内核提供中断 API"。
- **日志持久化**：只在本次会话内存里，刷新即清空（设计如此，避免把"上次运行"当
  "当前结果"的证据）。
- **多窗口**：模块级单例，标准单窗口 demo 够用；多窗口同时求解需要按窗口隔离缓存，
  且服务端 `#pending` 本来就会拒绝第二次求解。
- **逐工况耗时 / 百分比**：内核一次调用解整批，编排层没有逐工况时刻；只报真实状态，
  不伪造百分比。
- **409 实时性**：见上文"诚实说明"——同步内核阻塞事件循环时，并发 HTTP 无法被
  服务；harness 验证的是契约与 writer 本身。
