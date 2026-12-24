# 结构 REST API 速查（B-12 对齐后）

> 本文只列**契约速查**：参数别名、错误码、组合生成 / 补算端点与宿主开关。参数 schema 与
> 可操作错误文案仍以各端点的实现为准（`examples/bio-demo-web/src/loads.ts`、
> `definitions.ts`、`struct-combinations-api.ts`）。

## 1. CRUD 动作与主键别名（向下兼容）

| 资源端点 | 动作（接受的别名） | 主键（接受的别名） |
|---|---|---|
| `POST /api/struct/patterns` | `create` / `update` / `remove`（或 `delete`） | `patternId`（数字）；或 `id`；或 `name`（样式名） |
| `POST /api/struct/load-cases` | `create` / `update` / `remove`（或 `delete`） | `caseName`；或 `name`；或 `id` |
| `POST /api/struct/load-combinations` | `create` / `update` / `remove`（或 `delete`） | `combinationName`；或 `name`；或 `id` |
| `POST /api/struct/definitions/material` | `create` / `update` / `delete`（或 `remove`） | `id`（字符串 `mat-N`）；或 `name`（材料名） |
| `POST /api/struct/definitions/frame-section`（及 surface / solid / cable） | `create` / `update` / `delete`（或 `remove`） | `id`（字符串 `sec-N`）；或 `name`（同一类截面内解析） |

说明：

- 响应里的 `action` 仍统一报规范词（`remove` / `delete`）；别名只影响入参。
- `name` 按**当前文档**解析成实体 id；解析不到时按原错误码显式失败（`pattern-missing` /
  `case-missing` / `combination-missing` / `material-not-found` / `section-not-found`），
  `field` 指到 `name` 且消息带实际名称（例如「材料「不存在的材料」不在当前文档中」），不会猜。
- 材料 / 截面的请求体形状不变（`material` 嵌套 `elastic` / `design`，`section` 嵌套 `parts`）；
  别名只改主键与动作词。
- 同名的旧写法继续可用；这是**向下兼容**，不是两套语义。

## 2. 组合生成与补算（B-10 / B-03）

```
GET  /api/struct/combinations/generators
→ 200 { ok:true, generators:[{id,label,code,codeVersion}] }

POST /api/struct/combinations/generate
  { "generatorId": "gb50068-auto", "dryRun": true }   // dryRun 可省略 = 实际写入
→ 200 { ok:true, generatorId, dryRun, added:[…], skipped:[{name,reason}], notes:[…] }

POST /api/struct/combinations/recompute
  {}                                                  // 用已有工况结果补算组合，不调求解器
→ 200 { ok:true, added:[…], skipped:[…], changed, runSummary? }
```

- `generators`：只读列出当前 profile 已登记的生成器；前端「生成组合」入口据此选 id，不写死。
- `generate`：`dryRun:true` 只预览（生成器、契约校验、重名过滤都照做），**不写文档**；
  缺省 / `false` 时走一次可撤销编辑写入（整个生成占 1 步历史）。生成器 id 未知 →
  `404 combination-generator-not-found`（消息列出当前可用 id）；生成器报 `problems` 或
  返回值不合契约 → `422 combination-generation-failed`（一条都不写）。
- `recompute`：已有结果但缺组合（例如老结果、手动导入）时补算；没有结果 / 结果过期 →
  `409 result-unavailable`；服务没有该能力 → `503 capability-missing`。补算成功且结果变化时
  服务端会同步落盘结果缓存，重启后仍可恢复。
- 局部 `caseName` 求解后，宿主**自动**合并同一 `inputHash` 的旧结果并补算依赖已满足的组合；
  `recompute` 是显式重算入口。

## 3. `/api/struct/state`

- 结果里带 `runSummary`（顶层与 `run.runSummary` 同源）：
  `{ totalCases, solvedCases, failedCases, notRunCases, skippedCombinations, complete }`。
- `/api/solve` 与 `/api/solve/stream` 的 `result` 也带 `complete` / `runSummary`，口径是
  **合并后的当前结果**（服务端传 `adoptRun` 合并同一 inputHash 旧批次后的结果，与
  `/api/struct/state` 一致）；局部 `caseName` 求解若其它工况尚未算，仍可以是
  `complete:false`。合并范围超过最后一次 `caseName` 时 `caseName` 会被清空
  （合并结果含 A+B 时不再称"只解了 B"）。
- `run.complete` 与 `runSummary.complete` 表达"这次算完了多少"；`stale` 仍只表达
  "是否对应当前模型输入"。两者正交：部分失败的运行也可以 `stale:false`；
  客户端状态栏按 `complete` 显示「尚未求解 / 部分完成 / 已求解（结果最新）」。
- 不带 `?workspace=` 时默认回退到服务端**当前打开的磁盘工作区**（否则仍为 `portal-frame`）；
  `/api/workspaces` 把当前打开的磁盘工作区排在列表最前，新浏览器根 URL 因此不会落回示例夹具。

## 4. 求解错误码（流式与非流式一致）

`/api/solve` 与 `/api/solve/stream` 在写响应头之前完成**请求级**校验（参数 / 工况引用 /
文档能否打开）；这些失败返回 4xx JSON、错误体与非流式一致。注意：worker / sidecar 内
的求解失败、IR 校验失败等发生在写头之后 / 流内，`/api/solve/stream` 仍是 HTTP **200** +
NDJSON 末行 `{type:'error'}`（消费方必须以最后一行为准，不能只看 HTTP 200）；只有请求级
校验失败才是 4xx。

| `error.code` | 含义 | 典型 HTTP |
|---|---|---|
| `case-not-found` | `caseName` 不存在 | 422 |
| `analysis-model-invalid` | 派生出的分析模型不自洽 / IR 校验失败 | 422 |
| `modal-not-converged` | 模态特征值迭代未收敛 | 422 |
| `sidecar-timeout` | femrs sidecar 请求超时 | 504 |
| `solve-timeout` | 求解整体超时 | 504 |
| `solve-cancelled` | 用户取消 | 409 |
| `document-invalid` | 文档层打开 / 校验失败 | 422 |
| `solve-failed` | 其他求解失败（兜底） | 422 |

流式端点以最后一行的 `type` 为准；消费方不能只看 HTTP 200，也不要提前关闭连接
（`response.on('close')` 会取消后台求解）。

## 5. 宿主级求解开关（B-12①）

- 默认：`struct.run` / `struct.run_staged` 不出现在 `/api/tools`，直调返回 `403 tool-solve-user-only`。
- 设置环境变量 `BIO_ALLOW_AGENT_SOLVE=1`（只认字面量 `1`）后：这两个工具进入 AI 工具表、可经
  `POST /api/tools/call` 调用。
- **`struct.run` 经工具网关时走与 `/api/solve` 相同的正式求解后端管线**：
  `prepareSolveRequest`（含 caseName 校验）→ 启动 worker / sidecar → `adoptRun` 合并 →
  `persistSolvedRun` 落盘；并发求解同样 409（`solve-in-progress`），请求连接关闭同样取消后台
  求解，结果同样持久化。工具结果摘要由这份后端 `run` 生成（不在主线程重算）。
  工具网关路径**不接受 `solverId`**：后端协议没有该入口，会显式返回可读错误，不会静默改选求解器。
  返回的 `complete` / `runSummary` 与 `/api/struct/state` 同口径（合并后的当前结果）；
  `struct.run` 的 `cases` / `skippedCombinations` 仍描述本次返回的求解结果。
- **`struct.run_staged`** 与 `/api/solve/staged` 一样在主线程执行阶段求解（既有端点语义），
  同样受并发 409 守卫；阶段结果不落盘（与既有 `/api/solve/staged` 一致）。
- 开关只放开"经工具网关可调用"，不改变文档检查、结果校验与错误语义；关闭时行为与旧版逐字一致。
- 通过 `POST /api/tools/call` 调用时返回工具网关标准体（成功 `{ok:true,name,result,content}`，
  领域失败 `{ok:false,name,error:{code:'tool-failed',message}}`，HTTP 仍 200）；并发拒绝等
  请求级失败才返回 4xx。
