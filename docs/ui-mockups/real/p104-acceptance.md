# P104 模型锁：客户端 ↔ 服务端同步

分支 `feat-lock-sync`，基线 `main@a6fa543`，验收端口 **5148**（任务写的 5149
被并行任务占用，未抢；5148 空闲且仍在 5150–5186 之外）。真机脚本
`p104-acceptance.mjs` 自起演示服务（隔离数据 `/tmp/p104-data`、工作区
`/tmp/p104-workspace`），**30 / 30** 通过；日志见 `p104-verify-log.txt`。

## 1. 解决的问题

P73 的模型锁只在**客户端会话态**：刷新页面即解锁，直接 `POST /api/struct/*`
的脚本和 AI 工具绕得过。P89 加了服务端 `DocumentSession.locked` 与 409 /
工具拒绝，但客户端从未调用它——两把锁互不相干，锁一个不锁另一个。

P104 把它们合成**同一把锁**：

```
界面「锁定 / 解锁」
  → store.requestLock(locked)
  → POST /api/struct/lock { locked }
  → DocumentSession.setLocked()（服务端唯一权威）
  → SSE struct/lock-changed { locked, at }
  → 所有连接（含 AI 面板、另一个窗口）静默更新
```

服务端锁同时兜住编辑路由（409 `model-locked`）与 AI 工具（200 +
`{ok:false}` + 可读原因）。**锁定态下客户端写入口仍然零请求**（`canEditModel`
先拦），不为"同步"多发一次注定被拒的请求。

## 2. 客户端 → 服务端契约

### 2.1 `store.requestLock(locked)` 是唯一写入口

- 参数不是布尔 → `{ok:false, error:{code:'lock-invalid'}}`，不猜；
- 已有请求在途 → `{ok:false, error:{code:'lock-in-flight'}}`（防连点）；
  命令按钮同时由 `enabled()` 依据 `state.lockPending` 禁用；
- 数据源没有 `requestLock`（宿主没桥接锁端点）→ `lock-endpoint-missing`，
  **不**退回"只改本地"——那正是这次的假锁；
- `POST` 成功 → **用服务端回执的 `locked`**（权威值）写
  `store.state.locked`，派发一次 `bio:struct-lock-changed`、`emit()`、
  功能区重注册；
- `POST` 失败（4xx/5xx/网络）→ 本地状态不动，`requestLock` 原样返回服务端
  `error.message`；命令提示「模型锁同步失败…（服务端原文）」。

覆盖入口：手动锁定/解锁、求解后 `lockAfterSolve`、宿主/命令调用。全部异步，
**成功后才改 UI**。

### 2.2 自动锁（求解后）

`applyEvent(struct/result-changed)` 与逐阶段求解成功后调用
`store.lockAfterSolve()` → `requestLock(true)`。失败时：

- 本地保持未锁定（不假装锁上）；
- 给一条 error 提示并带服务端原文——"用户以为算完锁上了、实际 AI 还能改"
  比不锁更危险。

### 2.3 解锁（有结果）顺序

严格按 **确认 → 清结果 → reload → 广播清空 → 最后锁 false**：

1. 弹非模态确认框（有结果时）；
2. `POST /api/struct/results/clear`：失败 → 保持锁定、不调解锁接口；
3. `source.reload()` + 广播 `bio:struct-results-cleared`（视口清图）；
4. `store.requestLock(false)`：成功 → 提示"结果已清空，模型已解锁"；
   失败 → **不回滚已删结果**（结果确实没了），锁保持服务端状态，提示
   "结果已清空，但解锁失败：<服务端原文>"，再点一次解锁即可。

真机用真实网络请求顺序钉死：`["clear","lock"]`（见验收点 4）。

### 2.4 没有结果 / 打开新文档

- 没有可用结果 → 直接 `requestLock(false)`，不弹框、不删结果；
- 打开/替换文档：服务端释放锁（见 §3.3），客户端从快照/SSE 跟随；
  `bio:document-replaced` / `bio:document-opened` 仍保留"本地兜底解锁"，
  只对没有 `source.locked` 的旧宿主生效。

## 3. 服务端 → 客户端契约

### 3.1 初始/刷新：`/api/struct/state.locked`

`stateWithHistory()` 把 `session.locked` 拼进快照；`store.refresh()` 读
`source.locked`（桥接层 getter，缺字段/非布尔 → `false`）：

- 只更新本地值，**不派发** `bio:struct-lock-changed`（快照同步是校准，不是
  锁动作，避免"读快照 → 写服务端"的回环与动作回声）；
- 功能区标题/图标由 registrar 订阅 store、只在锁值真的变化时重注册；
- 宿主（`app.js`）在首屏插件 apply 完成后补发一次窗口事件，让**视口插件**
  的锁镜像也跟上（视口只监听窗口事件；刷新后界面说锁定、画布却以为能编辑
  是这次要消灭的不一致）。

### 3.2 运行中：SSE `struct/lock-changed`

服务端 `StructEventHub` / `/api/struct/events` 新增第三条事件：

```json
event: struct/lock-changed
data: {"locked": true, "at": "2026-11-26T13:30:00.000Z"}
```

- 只在**状态真的变化**时推送（同值 POST 不回推）；
- 载荷只带 `{locked, at}`，不带文档/结果；时间戳由服务端生成（跨窗口
  排查同一口时钟）；
- 客户端 `store.applyEvent(lockChanged)` 只认布尔 `locked`，畸形载荷忽略、
  保持旧状态等下次快照校准；合法值走 `setLocked()`，派发一次本地事件；
- 桥接层在事件到达时先重读快照再通知（与既有两条事件同一条串行队列），
  保证"事件与快照同源"。

### 3.3 打开/替换文档与切 profile

- **切工作区**：`/api/struct/open` 成功时服务端释放锁并推 SSE。判断依据是
  "目标工作区与当前归属不同"；**同一工作区的重新打开（刷新页面/首屏
  reload）保留锁**——否则刷新会被自己的初始化 open 冲掉。
- **文件页打开**：`/api/struct/document/open` 始终释放（显式换文档）。
- **切 profile**：`server.ts` 换新 `DocumentSession`，锁随新会话为 `false`。
- 锁不写进 `project.json` / 文档 schema。

## 4. AI / HTTP 脚本

- 锁定态：`/api/struct/members|nodes|restraints|links`、荷载、定义、撤销/
  重做仍回 409 `model-locked`；
- AI 工具（`/api/tools/call` → `struct.update_member` 等）回 200 +
  `{ok:false, error:{code:'tool-failed', message:'模型已锁定…'}}`；
- 解锁后同一工具调用成功（P89 harness 已覆盖完整 AI 循环；本次验收直接打
  网关同一路径）。
- **AI 面板**的本轮上下文新增「模型锁」行（`已锁定 / 未锁定 / —`），只显示、
  不控制；面板同时订阅 `struct/lock-changed`，所以 AI/脚本改锁后它会跟着更新
  （`bio-plugin-ai/client/panel.test.js` 覆盖）。
- **求解中允许锁/解锁**：锁操作本身不改模型，服务端 `POST /api/struct/lock`
  不受 `respondSolveInProgress` 拦截；求解成功后客户端自动锁。锁按钮除
  `lockPending` 外不禁用，不与求解的 busy 冲突。

## 5. 单测与数字

| 组 | 结果 |
|---|---|
| `packages/*/src/*.test.ts` | **2868**（基线 2868） |
| `packages/*/test/*.test.js` | **289**（基线 289） |
| workbench client | **840**（基线 830，+10） |
| demo server | **636**（基线 624，+12） |
| analysis 841 / model 520 / norm-cn 156 | 不变（含在 src 2868） |
| `pnpm typecheck` / `pnpm build` | 通过 |
| `pnpm check:styles` | 新增 **0**（workbench 580 / 总基线不变） |
| i18n | **66.0%**（≥ 65.9%） |

新增/更新的关键用例：

- client `store.requestLock`：成功/失败/防连点/无接口/回执不同值；成功后只
  派发一次事件；失败不改本地；
- `refresh` 首屏静默同步（不发事件、不发请求）；SSE 锁事件更新 + 畸形载荷
  忽略；`documentReplaced` 仍能兜底解锁；
- 自动锁走服务端、失败不假装锁上、已锁幂等；
- 解锁顺序 `clear → reload → lock(false)`，清结果失败不调解锁、清成功但
  解锁失败不回滚结果；
- 桥接层：`locked` getter、`requestLock` POST 体/错误透传/非法值不发请求、
  `noteLock` 让在途旧快照不覆盖刚写成功的锁；
- 服务端：`struct/lock-changed` 序列化/反序列化、畸形拒绝、Hub 扇出；
  新 `DocumentSession` 锁复位；打开后释放锁由真机覆盖。

## 6. 真机验收（30 / 30）

端口 5148（5149 被并行任务占用），脚本自起服务；控制台 **0 error**。

1. 界面锁定 → `GET /api/struct/lock` locked=true；请求体
   `{"locked":true}` 真的发出；状态栏/按钮同步；
2. 刷新页面 → 服务端仍 locked=true、`/api/struct/state.locked=true`、
   界面仍是「解锁模型」；
3. 服务端直接 `POST /api/struct/lock true` → 客户端**无需刷新**自动变锁；
   锁定时走界面删除入口零写请求、文档构件数不变；
4. 锁定时 AI 工具被拒（200 + `{ok:false}`）、HTTP 编辑/撤销 409
   `model-locked`；
5. 求解 → 自动锁定（服务端 true）；解锁（有结果）真实请求顺序
   `["clear","lock"]`，结果清空、状态栏回未锁；
6. 切工作区（门式刚架 → 悬臂梁）→ 服务端锁复位、界面解锁；
7. 切 profile（struct → cad-only → struct）→ 新会话锁复位
   `locked=false`。

### 截图

| 文件 | 内容 |
|---|---|
| `p104-01-lock-sync.png` | 界面「锁定模型」后：工具栏变「解锁模型」、状态栏「模型已锁定」；服务端 `GET /api/struct/lock` 为 true |
| `p104-02-server-lock-pushed.png` | 服务端直接 POST 锁 true（模拟 AI/脚本）后，客户端未刷新自动变锁 |
| `p104-03-unlock-clear.png` | 有结果时解锁：先清结果再解锁；结果面板回「尚未求解」、状态栏「模型已解锁」 |
| `p104-04-refresh-persist.png` | 刷新页面后仍锁定（不再是"刷新即解锁"） |

## 7. 与 P89 / P73 的关系

- P89 的 409 与 AI 工具锁**未破坏**（真机同路径复验）；
- P89 验收里"求解后界面自动锁没有冒充服务端锁"的断言被 P104 **有意取代**：
  自动锁现在就是服务端锁。P89 脚本是历史存档（README 分类），未改；
  若重跑该脚本，需在 AI 撤销/重做前先 `POST /api/struct/lock false`。
- P73 的解锁语义（确认、列结果、不可撤销、先清后解）保留，只是最后一步
  改成走服务端。

## 8. 遗留 / 边界（如实声明）

- **不是多用户鉴权**：没有会话身份，锁是**进程级**的；同一进程的所有连接
  共享一把锁，最后一个写者生效。多用户需要真正的会话身份 + 鉴权。
- **锁不持久化**：不写 `project.json`、不进文档 schema；服务端进程重启即
  解锁（演示服务语义）。
- **刷新识别的边界**：服务端按"同一夹具工作区的重新打开"保留锁；如果脚本
  用 `POST /api/struct/open` 以"同工作区 + 不同文档"替换模型，锁也会保留
  （它看起来就是刷新/重开）。文件页打开与切工作区仍释放。
- **整份替换不受锁约束**：锁保护"改当前模型"，`/api/struct/open` 可以换掉
  整个模型（换模型本身不是编辑）。脚本仍可经 open 换模型；要阻止换模型需要
  另一层"项目写权限"，不在本任务。
- 视口的锁镜像仍靠窗口事件（跨包约定）；首屏由宿主在插件 apply 后补发，
  没有新增视口→服务端的锁请求。
