# 本地 Node sidecar 求解后端（P164 阶段 A）

> 状态：**已落地（阶段 A）**。范围仅限"把求解从 `worker_threads` 搬到本地 Node
> 子进程，并抽出可替换的后端接口"。
>
> **不做**：原生 Rust sidecar、远程求解服务、结果分块 / 部分结果。它们属于后续阶段，
> 见 [`docs/roadmap-solve-backends.md`](roadmap-solve-backends.md) 与
> [`docs/architecture/desktop-memory-strategy.md`](architecture/desktop-memory-strategy.md)。

## 1. 为什么

求解位置预计会换三次：`worker_threads`（现状）→ 本地 Node 子进程（本阶段）→
原生 Rust sidecar → 远程求解服务。如果 `server.ts` 直接依赖 `SolveWorkerRegistry`，
每换一次都要动 HTTP 层。

本阶段把"在途求解清单 / 取消 / 数量"收敛成 `SolveBackend` 接口：

```text
server.ts（/api/solve、/api/solve/stream、/api/solve/cancel、409 判据）
   │
   └─ SolveBackend（solve-backend.ts）
        ├─ SolveWorkerRegistry   worker_threads + femrs wasm（默认）
        └─ SolveSidecarBackend   Node 子进程 + NDJSON（SOLVE_RUNTIME=sidecar）
```

HTTP 契约与结果序列化**完全不变**：两条路径都返回同一个 `AnalysisRun`，再由
`solveResponseOf()` 生成响应。sidecar 只改变"在哪里算"，不改变"算什么 / 怎么返回"。

## 2. 运行时选择

| 环境变量 | 取值 | 说明 |
|---|---|---|
| `SOLVE_RUNTIME` | `worker`（默认）/ `sidecar` | 主变量 |
| `BIO_SOLVE_RUNTIME` | 同上 | 别名；`SOLVE_RUNTIME` 优先 |

- 都不设或空串 → `worker`（保持既有行为）；
- 非法值 → 服务启动时**直接失败**（列出允许值），不静默退回 worker；
- 显式 `sidecar` 启动失败时，请求返回可操作的 **503**（`sidecar-missing` /
  `sidecar-start-failed`），**不会**自动改跑 worker。部署方显式选了 sidecar，
  就应当看到真实的失败原因；将来的"自动降级"属于路由层，不在本阶段。

启动日志会打印实际选择：

```text
[bio-demo] 求解运行时：sidecar（本地 Node 子进程，NDJSON / stdin-stdout）
[bio-demo] 求解后端就绪：sidecar 子进程，启动 17 ms
```

## 3. 协议

一行一条 JSON（NDJSON）。一个子进程只处理**一次**求解。

### 3.1 主进程 → sidecar（stdin，一行）

```json
{
  "type": "solve.request",
  "id": "solve-mf3k2-1",
  "document": { "formatVersion": 2, "guid": "…" },
  "workspaceId": "default:三层框架示例",
  "caseName": "恒载",
  "femrsModule": "/abs/path/to/femrs.js",
  "specializationIds": ["multistory"]
}
```

- `document` 是主线程已解析好的 `ProjectDocument`（版本门 / 截面覆写 / 会话归属
  已在主线程完成）；
- `caseName` / `caseNames` 可选且互斥；省略两者 = 全部工况。`caseNames` 是非空、唯一的工况名
  数组，前置工况由编排层自动纳入。批量选择也可以通过 UI「选择工况求解…」发起；
- `id` 用于日志与诊断对齐；
- 子进程也接受"整段 JSON 不分行"的写法，但主进程总是写一行 + 换行后关闭 stdin。

### 3.2 sidecar → 主进程（stdout，每行一条）

| 消息 | 载荷 | 说明 |
|---|---|---|
| `ready` | `{ "type": "ready", "loadMs": 17 }` | 内核已加载；`loadMs` 是子进程内的启动耗时 |
| `log` | `{ "type": "log", "entry": { "at", "level", "scope", "message" } }` | 与 `service.run({onLog})` 同形 |
| `result` | `{ "type": "result", "run": { … } }` | 完整 `AnalysisRun` |
| `error` | `{ "type": "error", "code": "…", "message": "…" }` | 稳定英文 code + 中文可操作原文 |

顺序固定为 `ready` → 若干 `log` → `result` 或 `error`。`ready` 之前失败仍是
`error`（例如 `wasm-missing`），主进程据此区分"环境没装好"与"文档算不了"。

### 3.3 TypedArray / 特殊数值

`AnalysisRun` 里有大量 `Float64Array` / `Uint32Array`（位移、反力、端力表、模态
振型、时程历史）。`JSON.stringify` 会把它们变成 `{"0":…}` 普通对象，下游
`instanceof` / `Array.from` 全部失真。协议在传输边界显式标记：

```json
{ "$bioTypedArray": "Float64Array", "values": [0.1, 0.2] }
{ "$bioNumber": "NaN" }
{ "$bioNumber": "Infinity" }
{ "$bioNumber": "-Infinity" }
{ "$bioNumber": "-0" }
```

解码按标记还原具体构造器（`Float64Array` / `Float32Array` / `Uint32Array` /
`Int32Array` / `Uint16Array` / `Int16Array` / `Uint8Array` / `Int8Array` /
`Uint8ClampedArray`），并保留 `NaN` / `±Infinity` / `-0`。这样 sidecar 与 worker
的 `AnalysisRun` **逐位同形**，验收可以直接 `deepEqual` 位移 / 反力 / 端力。

## 4. 生命周期

```text
start()
  → spawn(process.execPath, [solve-sidecar.ts], { stdio: ['pipe','pipe','pipe'], shell:false })
  → 写一行 solve.request，关闭 stdin
  → ready（记录启动耗时）
  → log …（转发给调用方）
  → result / error
  → 等子进程退出（SIGTERM → 宽限期 → SIGKILL）→ 从登记表删除 → resolve/reject
```

要点：

- **每请求一个进程**，不复用、不监听新任务；
- **不经过 shell**：脚本路径是 `import.meta.url` 解析出的字面量，请求里没有
  用户可控路径进入命令行；
- **结算前必须等退出**：`await job.promise` 返回时子进程已经没了，
  `activeCount === 0` 就可以断言"无残留 / 无孤儿"；
- **stdout 只走协议**：子进程把 `console.log/info/debug` 重定向到 stderr，
  stderr 只用于致命 / 意外信息。

## 5. 超时与取消

- **超时**：默认 10 分钟（与 worker 相同，`solve-worker-protocol.ts` 的
  `SOLVE_WORKER_TIMEOUT_MS`）。到点终止子进程，错误码 `solve-timeout`（HTTP 504）。
- **取消**：`POST /api/solve/cancel { solveId }` → SIGTERM；等 2 秒（可注入）仍不退出
  则 SIGKILL。在途请求以 `solve-cancelled` 结束（非流式 409；流式写一行
  `{type:"cancelled"}`）。重复取消返回 `false`（HTTP 404）。
- **没有部分结果**：WASM 求解在同步段内没有协作式中断点，取消 = 杀掉执行体。
  子进程在 SIGTERM 后直接退出，不再写 `result`；主进程也只认第一次结算，
  迟到的结果行被忽略。这与 worker 的 `terminate()` 语义一致。

## 6. 错误码

复用 worker 已有的 code：

| code | HTTP | 含义 |
|---|---|---|
| `wasm-missing` | 503 | femrs 产物不存在 / 不是 Node 目标 |
| `worker-specialization-missing` | 500 | 求解环境少装了主线程声明的特化（两种后端共用） |
| `document-invalid` | 422 | 文档不自洽 / 版本不受支持 |
| `solve-failed` | 422 | 检查 / 派生 / IR 校验 / 求解器报错 |
| `solve-cancelled` | 409 | 用户取消 |
| `solve-timeout` | 504 | 超时 |

sidecar 专属：

| code | HTTP | 含义 |
|---|---|---|
| `sidecar-missing` | 503 | 入口脚本不存在（启动前检查）或 Node 可执行文件找不到 |
| `sidecar-start-failed` | 503 | 启动即失败：还没发出 `ready` 就退出 / spawn 报错 |
| `sidecar-crashed` | 500 | `ready` 之后意外退出（崩溃 / 外部杀掉） |
| `sidecar-protocol-invalid` | 500 | 非 JSON、未知消息、字段缺失、超长行、未知类型化数组标记 |

错误消息必须可操作：缺什么、怎么补、看哪份文档。stderr 的末尾若干行会拼进
崩溃 / 协议错误的 `message`，便于定位。

## 7. 校验与限制

- **严格运行时校验**：每条入站行都经 `parseSolveSidecarLine()` 的结构校验；
  非法输入变成可读错误，而不是半截对象进入下游；
- **大小上限**：单行默认 64 M 字符（`SOLVE_SIDECAR_MAX_LINE_CHARS`）。超过即
  `sidecar-protocol-invalid`，防止对端 bug 把内存吃满；
- **一个进程一次求解**：没有排队、复用或并发；HTTP 层仍然一次只允许一个在途求解
  （409 判据来自 `SolveBackend.isRunning()`）；
- **Node 子进程开销**：每次求解都要创建进程并重新加载 WASM。本机实测：
  **子进程内**从入口到 `ready` 约 15–30 ms；从主进程 `spawn` 到 `ready` 还要
  加上 Node 冷启动（数十到数百 ms，取决于系统负载），整次三层框架小模型求解
  约 0.5–0.7 s。比 worker 多一次进程启动成本；
- **没有部分结果 / 结果分块**：一次 `result` 整包返回；大模型结果会占用一整行
  内存。结果分块、流式写盘属于后续阶段；
- **不能中断同步 WASM**：SIGTERM 处理器只会在当前同步段结束后运行，所以取消依赖
  主进程的"宽限期后 SIGKILL"，不会有协作式中断；
- **stderr 环形缓冲**：只保留末尾约 20 行 / 8 KB，避免长时间运行的日志无限增长。

## 8. 测试与验收

```bash
pnpm run build
node --test examples/bio-demo-web/src/solve-backend.test.ts
node --test examples/bio-demo-web/src/solve-sidecar-protocol.test.ts
node --test examples/bio-demo-web/src/solve-sidecar-runner.test.ts
node docs/ui-mockups/real/p164-acceptance.mjs
```

- 协议单测：请求 / 响应编解码、TypedArray / 特殊数值往返、畸形行与超长行；
- runner 单测：假 sidecar 覆盖 ready / log / result / error / 畸形 / 崩溃 / 启动失败 /
  取消 / SIGTERM 被忽略 / 超时 / 结果后驻留；每条都断言子进程真的退出；
- 真机集成：同一文档分别走 worker 与 sidecar，比较 inputHash、工况名、位移、
  反力、端力（没有 femrs 产物时按既有约定跳过，并给出明确原因）；
- p164 真机验收：`SOLVE_RUNTIME=sidecar` 起服务，流式求解两个工况、校验日志 /
  持久化 / 取消 / 无孤儿 / 重启恢复 / UI 结果，并与 worker 路径对拍关键数字。

## 9. 将来：原生 Rust / 远程后端

`SolveBackend` 是替换点，sidecar 协议是消息语义的参考：

- **原生 Rust sidecar**：仍是"一行请求 → ready / log / result / error"，只是
  stdin/stdout 换成同一个 NDJSON（或后续 MessagePack / 分块）。结果分块与
  provenance 里的 backend / kernelVersion 属于该阶段；
- **远程后端**：`SolveBackend` 的实现把 `start()` 翻译成 HTTP job 提交，
  `cancel()` 翻译成 cancel API；超时 / 取消 / 无部分结果的语义保持一致；
- **路由层**（模型规模 / 内存估算 / 用户显式选择）在接口之外实现。本阶段的
  `SOLVE_RUNTIME` 只是"显式选择"，不是最终路由策略。
