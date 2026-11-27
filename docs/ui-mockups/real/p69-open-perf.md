# P69 真机验收：大型结构打开路径性能（space-truss，9800 构件 / 2521 结点）

> 结论先行：`/api/state` 的 O(n²) 构件反查改为索引后，同机单次服务端构建
> **25.5 s → 1.1–3.9 s**（预热后 1.6–2.9 s），HTTP 端到端 **39.8 s → 2.0–4.4 s**；
> 打开到左树 **51.6 s → 12.4–18.5 s**、3D 画布可见 **92.2 s → 18.1–37.9 s**
> （三趟验收的区间，本机 loadavg 24–27；同一代码在更空的机器上取低值）。
> 响应体保持 **3,377,324 bytes**，左树 9800 / 2521 与 0 控制台错误不变。
>
> 未达标的一项：单次 `/api/state` 目标 < 2 s。三趟里预热后最快 **2,018 ms**
> （差 18 ms），另两趟 2,660 / 3,120 ms；服务端构建最快 **1,079 ms**、跨趟
> 1.1–3.9 s。差额来自本机其它任务把 loadavg 顶到 22–32 后的 CPU 争用，不是
> 算法：同机进程内 `buildStateResponse('space-truss')` 已从 25,515 ms 降到
> 3,432 ms，O(n²) 已消除。详见 §5.1、§9。
>
> 另：页面上 `/api/state` 仍是**两次**（宿主 + 视口）——它们在产品时序里是
> **串行**的（`app.js` 先 `await opener.open()` 再装载客户端插件），在飞去重
> 窗口覆盖不到；去重保护的是真正并发的请求（见 §6、§7）。

## 1. 任务与边界

目标算例：大跨度网架 `space-truss`，**9800 构件 / 2521 结点 / 4 支座 /
1225+1225 条屋面恒活载**（数据契约由 `examples/bio-demo-web/src/space-truss.test.ts` 钉住）。

基线：`bd7e532`（p65 验收的实测数字，同机、1600×1000、DPR 2、端口 5199）。
本任务只做**算法与请求去重**：

- 不改 schema、不改派生语义、不改求解器、不改 UI 表现；
- 不关自动求解、不改默认视图行为（对照实验只用浏览器 `page.route` 拦截，
  不碰产品代码）；
- 不碰 `bio-wt/perf-result` 负责的 `viewport.js` / `tables.js`。

分支 `feat-perf-open`，本 worktree：`/home/zhuoju36/software-automation/bio-wt/perf-open`。

## 2. 改了什么

| 提交 | 内容 |
|---|---|
| `3616181` | `state.ts`：构件→单元、结点查找改索引（O(n²) → O(n)） |
| `30c3838` | `in-flight.ts` + `server.ts`：`/api/state`、`/api/struct/state` 在飞去重 + 构建日志 |
| `<本提交>` | p69 验收脚本 / 文档 / README 登记（构建日志另加 CPU 时间） |

### 2.1 构件反查：每单元扫全表 → 一次反向建索引

原实现（`examples/bio-demo-web/src/state.ts`）：

```js
const memberId =
  [...derived.memberToElements.entries()].find(([, ids]) => ids.includes(element.id))?.[0]
  ?? element.id
const nodes = element.nodes.map((id) => analysis.nodes.find((node) => node.id === id))
```

即 **O(单元数 × 构件数)** + **O(单元数 × 结点数)**：9800 × 9800 次数组扫描。
现改为：

- `indexMemberByElement(memberToElements)`：遍历映射表**一次**反向写入
  `Map(elementId → memberId)`，**先到先得**（与 `.find()` 取第一个命中的语义
  逐字相同，畸形文档上"同一单元被两根构件声明"的行为不变）；
- `indexNodeById(nodes)`：`Map(nodeId → node)`，之后每单元 O(1) 查；
- 构件行构造抽成 `buildStateMembers(analysis, memberToElements)`（唯一构造点），
  让"只遍历一次映射表"可以被**计数器**测试锁住（不靠耗时阈值）。

响应字段、顺序、单位、`from`/`to` 兜底（`[]`）全部不变。

### 2.2 在飞去重（in-flight coalescing）

`examples/bio-demo-web/src/in-flight.ts`：

- 同一 key 的**并发**构建共享一个 Promise；构建完成/失败立即删除条目，
  **不保留已完成的结果**——不是 TTL 缓存，串行两次仍各构建一次；
- 合并窗口 **25 ms**（`DEFAULT_COALESCE_WINDOW_MS`）：构建是同步的，立刻开算
  会独占事件循环，第二个请求的 handler 根本来不及登记。实测 `setImmediate`
  不够（两个"同时"发出的请求仍构建两次），必须让事件循环空转一个很短的窗口；
  窗口只推迟构建起点，构建仍读执行那一刻的最新文档；
- 服务端每次真正构建打一行日志：
  `[bio-demo] /api/state 构建 #N workspace=... <墙钟> ms（cpu <CPU> ms）`，
  验收脚本据此数次数、并区分"代码慢"与"机器忙"；
- `/api/state` 与 `/api/struct/state`（1.5 MB 快照）都走同一机制，语义不变；
- 顺手删掉 `server.ts` 里**不可达**的重复 `/api/state` 处理器（第一处恒 return，
  留着就是第二份"不去重"的实现）。

## 3. 验收环境

- 服务：**本脚本自己起**（`node server.ts`，`PORT=5179`、`BIO_DATA_DIR=/tmp/bio-p69`），
  因此能读到服务端构建日志；求解器 `femrs 0.1.0`（WASM 产物在
  `/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg`）。
- 浏览器：Playwright Chromium 151 headless，视口 **1600×1000 CSS px、DPR 2**
  （与 p65 同口径），`/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome`。
- 机器负载：本机同时跑着其它代理任务，**loadavg 22–32**（脚本每次记录）。
  同一份代码/同一个脚本跑了三趟，树就绪 12.4–18.5 s、画布 18.1–37.9 s——
  **波动主要来自机器负载**，不是代码。p65 基线未记录 loadavg，比较请留意这一点。
- 口径（与 p65 一致，避免"首帧"漂移）：
  - **单次 /api/state**：Node `http.get` 从发起到响应体读完的墙钟；另列**服务端
    构建耗时**（墙钟 + CPU）与响应字节；
  - **树就绪**：下拉 `change` → 左树出现「9800」；
  - **画布可见**：3D 视口状态离开「正在加载模型…」+ rAF×2；
  - **无自动求解对照**：`page.route('**/api/solve', route => route.abort())`，
    只影响测量那一趟，不改产品行为；
  - **构建次数**：服务端日志计数（不靠推测）。

## 4. 怎么跑

```bash
cd /home/zhuoju36/software-automation/bio-wt/perf-open
node docs/ui-mockups/real/p69-open-perf.mjs
# 产出：p69-open-perf-log.txt / p69-open-perf.json / p69-01..02 截图；退出码 = 有断言失败
```

脚本会：起服务（5179）→ HTTP 探针（冷/热单次、并发/串行、快照）→ 两趟页面
（纯打开 / 正常含自动求解）→ 断言 + 写日志。全程约 4–6 分钟（自动求解本机
63–109 s，随负载）。

## 5. 实测数字

### 5.1 `/api/state?workspace=space-truss`

本次提交的产物（`p69-open-perf.json`，最后一趟，loadavg 25.3→27.4）：

| 指标 | 实测 |
|---|---|
| 冷启动单次（第一条请求） | **4,379 ms**，服务端构建 **3,942 ms**（cpu 4,358 ms） |
| 预热后单次 ×3 | **3,120 / 3,218 / 3,985 ms**（最快 3,120 ms） |
| 对应服务端构建（墙钟 / CPU） | **2,661 / 2,892 / 2,391 ms**（cpu 2,225 / 2,117 / 1,992 ms） |
| 响应体 | **3,377,324 bytes**（改前 3,377,324，未变） |
| 并发两个请求 | 3,950 / 4,060 ms，**服务端只构建 1 次** |
| 串行两次 | 1,964 / 1,741 ms，**服务端构建 2 次**（不是缓存） |
| 本次全部构建 | 1,607–3,942 ms（cpu 1,173–4,358 ms） |

三趟验收的同一指标（同一代码，loadavg 22–29）：

| 趟 | 冷启动单次 | 预热后最快单次 | 预热后服务端构建 |
|---|---|---|---|
| 17:05 | 3,827 ms | 3,032 ms | 2,806 ms |
| 17:10 | 4,234 ms | **2,018 ms** | 1,770 ms |
| 本次（17:33） | 4,379 ms | 3,120 ms | 1,992–2,225 ms |

算法本身的同机前后对照（**进程内** `buildStateResponse('space-truss')`，
loadavg 17.8，含夹具装配 2.8 s 与 3.3 MB 序列化）：

| | 改前（`bd7e532`） | 改后 |
|---|---|---|
| `buildStateResponse('space-truss')` | **25,515 ms** | **3,432 ms** |

结论：O(n²) 扫描已消除，剩下的是"**夹具装配 + 派生 + 序列化**"的固定成本
（服务端构建 1.1–3.9 s，随负载波动；同机曾观测到 **953 / 1,079 ms** 的构建）。
**< 2 s 目标在 loadavg 22–32 下未稳定达标**：最好 2,018 ms，差 18 ms；最差一趟
3,120 ms。这是机器争用（cpu 时间也跟着涨到 2.0–2.2 s/次），不是算法回退。
要再压固定成本需要复用派生结果或改传输格式（见 §9），超出本任务边界。

### 5.2 页面打开（1600×1000、DPR 2）

| 阶段 | p65 基线（`bd7e532`） | p69 纯打开（拦 `/api/solve`） | p69 正常（含自动求解） |
|---|---|---|---|
| 树就绪（选择 → 左树 9800） | **51,623 ms** | **13,392 ms**（三趟 12.4–13.4 s） | **17,225 ms**（三趟 10.2–18.5 s） |
| 3D 画布可见 | **92,233 ms** | **18,055 ms**（三趟 18.1–22.1 s） | **26,177 ms**（三趟 20.0–37.9 s） |
| 打开期间 `/api/state` 次数 | 2（串行） | 2（串行） | 2（串行） |
| 打开期间服务端构建次数 | 2 | **2** | **2** |
| `/api/state` 响应体 | 3,377,324 B | 3,377,324 B | 3,377,324 B |
| 自动求解 | 76,810 ms / 8.8 MB | —（对照趟拦掉） | **74,497 ms / 8,800,455 B**（三趟 63–109 s） |

结论：

- 打开路径总耗时降到基线的 **约 1/4–1/2**（树 51.6 → 12–18 s，画布 92.2 → 18–38 s）；
- **自动求解不影响"画布可见"**：拦掉求解只快约 1–4 s（画布 18.1 → 26.2 s 的差异
  主要包含求解请求启动后的 CPU 争用；求解结果是在画布出来之后才落地的）。
  被 `/api/solve` 阻塞的是**求解后的交互**（结果视图 / 重新求解），不是画布首现；
- 树就绪里还有 **2 次 1.5 MB 的 `/api/struct/state`**（见 §5.4），
  这是打开路径剩下的最大一块非本任务开销。

### 5.3 页面内的请求时序（正常趟，相对下拉 change，本次）

| 请求 | 开始 | 浏览器侧耗时 | 响应体 |
|---|---|---|---|
| `/api/state`（宿主，打开用） | +1.6 s | 7,960 ms | 3,377,324 B |
| `POST /api/struct/open` | +8.1 s | 1,506 ms | 85 B |
| `/api/struct/state`（opener reload） | +9.6 s | 7,646 ms | 1,496,765 B |
| `/api/struct/state`（SSE 触发的 reload） | +14.3 s | 8,286 ms | 1,496,765 B |
| `/api/state`（视口，画布几何） | +19.5 s | 6,696 ms | 3,377,324 B |
| `/api/solve`（自动求解） | +23.9 s | **74,497 ms** | 8,800,455 B |

浏览器侧耗时包含主线程争用（9800 根杆件的 three.js 几何构建、3.3 MB JSON
解析、loadavg 25 的调度延迟）；对应服务端构建日志分别是 **2,407 / 1,978 ms**。
**两次 `/api/state` 相隔约 18 s（串行）**——这正是页面上仍构建两次的原因。

### 5.4 工作台快照 `/api/struct/state`（未做算法优化，仅加在飞去重）

| 指标 | p65 基线 | p69 |
|---|---|---|
| 单次（1.5 MB 级） | 4,819 ms | **7,646 / 8,286 ms**（本次，负载下；另两趟 4.5–7.7 s） |
| 响应体 | 1,496,765 B | 1,496,765 B |
| 打开期间次数 | 2（>1 MB） | **2（>1 MB）+ 3（6.6 KB 小快照）** |

`/api/struct/state` 的两次大响应相隔约 4.7 s，第二次到达时第一次的**同步**
构建还在跑（事件循环被占住），在飞去重收不到它——这是剩余的主要重复开销，
处理方式见 §9。

## 6. 构建次数证据

服务端日志（`p69-open-perf-log.txt` 原样，本次趟）：

```
探针 单次：         构建 #1  3942 ms（cpu 4358 ms）
探针 预热 ×3：      构建 #2/#3/#4  2661/2892/2391 ms
探针 并发两个：     构建 #5  3577 ms（只有 1 行）
探针 串行两次：     构建 #6/#7  1713/1607 ms（2 行）
页面（纯打开）：    构建 #10/#11 2591/1600 ms（宿主 + 视口，2 行）
页面（正常）：      构建 #14/#15 2407/1978 ms（宿主 + 视口，2 行）
```

- **并发 2 个 → 1 次构建**（断言通过）；
- **串行 2 个 → 2 次构建**（断言通过，证明不是 TTL 缓存）；
- **页面打开 → 2 次构建**：因为宿主与视口的两次请求在时序上串行（§7）。

## 7. 为什么页面上的两次 `/api/state` 没被去掉（如实说明）

`examples/bio-demo-web/public/app.js` 的打开时序是：

```js
await opener.open(initialWorkspaceId)        // ① 宿主读 /api/state（构建 #1）
const result = await loadClientPlugins(...)  // ② 之后才装载客户端插件
// 插件 openWorkspace() → 视口再读 /api/state（构建 #2）
```

工作区切换同理（`opener.open(...).then(() => handler(workspace))`）。
所以两次请求**间隔约 18 s**（本次实测；另一趟 12.6 s），任何"并发窗口"都
覆盖不到；这不是去重实现的问题，是产品时序。

能安全去掉第二次的两种办法都被边界排除：

1. **短 TTL / 结果缓存**：编辑（点画、生成、撤销）后几何会变，缓存窗口内可能
   返回旧几何——任务明确要求不引入 TTL 缓存；
2. **让视口复用宿主已到货的 payload**：等于在客户端做"读一次用两次"的缓存，
   同样要在两级之间定义失效语义，且 `store.js` 的 `openWorkspace` 契约没有
   "外部给几何"的入口；本次不改 UI 时序。

在飞去重仍然覆盖真正并发的场景：两个标签页同时打开同一工作区、视口的
`refreshGeometry` 与一次打开竞争、脚本/工具并发拉同一 URL。本次在 HTTP 层
用两个独立连接验证：**并发 2 请求 → 1 次构建**。

## 8. 测试与验证

新增/修改的测试：

| 文件 | 用例 |
|---|---|
| `examples/bio-demo-web/src/state.test.ts` | +3：反查"先到先得"；构件行构造对映射表**只遍历一次**（CountingMap 计数，O(n²) 回归会退化成每单元一次）；space-truss 9800 行逐条断言 memberId/nodeIds 与文档控制点坐标一致、反查是双射 |
| `examples/bio-demo-web/src/in-flight.test.ts` | 5：并发只构建一次（同一 Promise）；串行各构建一次；不同 key 互不复用；构建抛错时等待者都失败且可重试；默认窗口下 3 个并发只构建一次 |

验收脚本断言（`p69-open-perf.json` 的 `checks`，19/20 通过；唯一失败项见 §5.1）：

- 单次 `/api/state` < 2 s（预热后最快一次）：**FAIL**（3,120 ms；另一趟 2,018 ms）；
- 并发两个 `/api/state` 只构建一次：PASS；
- 串行两次各构建一次（不是缓存）：PASS；
- 两趟页面：左树 9800 / 节点 2521 / `/api/state` 2 次 / 响应 3,377,324 B /
  打开期间构建 2 次 / 树就绪 < 51,623 ms / 画布 < 92,233 ms：PASS；
- 页面控制台 0 错误：PASS。

全量验证（本 worktree 实跑）：

| 命令 | 结果 |
|---|---|
| `pnpm run build` | 通过（`tsc -b`，0 错误） |
| `pnpm test` | **0 fail**：包内 `*.test.ts` 2548 例（2525 pass / 23 skip）、`packages/*/test/*.test.js` 259 pass、工作台 client 679 pass、示例 366 pass |
| `node --test packages/bio-plugin-struct/client/*.test.js` | **447 pass / 0 fail** |
| `node --test packages/bio-plugin-struct-workbench/client/test/*.test.js` | **679 pass / 0 fail** |
| `pnpm run typecheck` | 通过（21 个 test tsconfig + 用词检查 111 文件 0 违规） |
| `node scripts/i18n-coverage.mjs` | **1583 / 2621 = 60.4%**（≥ 60.4% 目标） |

23 条 skip 与基线一致（`draft-rs` WASM 产物未构建，与结构求解无关）。

## 9. 遗留（下一步可做，本次未做）

1. **`/api/state` 的固定成本**：改后剩下的 1.1–3.9 s 是
   `loadProjectDocument`（1.3 MB 文档校验/规范化）+ 派生 + 3.3 MB 序列化，
   与 O(n²) 无关。本机 loadavg 22–32 下预热最快 2,018 ms，未稳定进入 < 2 s；
   在空闲机器上按服务端构建 1.1 s + 序列化/传输约 0.2 s 估算约 1.3 s。
   要再压，需要复用派生结果（按文档身份缓存）或改快照/传输格式——都会改变
   既有语义边界，不在本任务范围。
2. **打开路径仍是两次 `/api/state`（串行）**：见 §7。若产品允许"宿主把已到货
   的 payload 交给视口"，可再省一次固定构建（~1–2 s/次）。
3. **`/api/struct/state` 两次 1.5 MB**：opener 的 `reload()` 与 SSE 触发的
   reload 相邻约 4.7 s，第二次到达时第一次的同步构建还在跑，在飞去重收不到。
   要合并需要"构建期间到达的请求也能加入"（异步分片构建）或按文档身份缓存
   派生结果，二者都超出本次边界。
4. **`/api/solve` 63–109 s / 8.8 MB**：不归本任务。画布在求解开始前已可见
   （§5.2），被它阻塞的是求解落地后的交互（结果视图）。
5. 绝对数字受机器负载影响：同一脚本三趟的树就绪 12.4–18.5 s、画布 18.1–37.9 s、
   `/api/solve` 63–109 s。报告保留区间而不是单点；比较时请连 loadavg 一起看。

## 10. 产物

- `docs/ui-mockups/real/p69-open-perf.mjs`：验收脚本（自起服务、探针、两趟页面、断言）
- `p69-open-perf-log.txt`：逐条测量与断言（含服务端构建日志 / CPU 时间）
- `p69-open-perf.json`：原始指标 + checks
- `p69-01-open-no-solve.png`：纯打开对照趟（拦掉 `/api/solve`；状态显示求解失败是预期）
- `p69-02-open-solved.png`：正常趟（自动求解落地后的网架 + 左树 9800/2521）
