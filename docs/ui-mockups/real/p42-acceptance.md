# 连接单元技术债清理验收证据（feat-link-debt）

> 这些截图是**真实浏览器**（Playwright + 本机 Chromium）打开
> `examples/bio-demo-web`（端口 5302，本分支代码）后逐条操作截下来的，
> 不是手绘或拼贴。控制台错误见 [`p42-console-errors.txt`](p42-console-errors.txt)
> （**0**，口径见文末"预期的求解失败"）。同一次会话读到的关键数据落盘在
> [`p42-verify-log.txt`](p42-verify-log.txt)，截图脚本是
> [`p42-acceptance.mjs`](p42-acceptance.mjs)。
>
> 环境里没有系统 Chrome，用的是 `/home/zhuoju36/.cache/ms-playwright/` 下的
> Chromium（脚本用 `executablePath` 显式指定）。复现见文末。

## 这次清掉的债

`link-dangling-endpoint` 原来在客户端有**两份副本**（`bio-plugin-struct` 的
`client/link.js` 与 `bio-plugin-struct-workbench` 的 `client/link-model.js`），
按 `derive.ts` 的同一规则从文档几何重算。两份实现已经出现边界差异：变截面
构件在桩号处派生的中间结点客户端看不到，Link 端点恰好落在桩号上时会**多报**。

现在：

| 层 | 变化 |
|---|---|
| 服务端 | `/api/struct/state` 新增 `warnings`（**派生**结果，不是文档校验）；`POST /api/struct/links` 的 create/update/remove 成功响应新增 `warnings`（编辑后的派生结果）。两者共用同一份按文档缓存的派生（`examples/bio-demo-web/src/derived-warnings.ts`）。 |
| 视口客户端 | `client/link.js` 删除 `memberNodeKeys` / `supportedNodeKeys` / 几何重算；改为 `installDerivedWarnings` + 按 `code` + `linkId` 过滤（`store.js` 每次读快照后装填）。函数名与签名保留，兼容视口既有调用点。 |
| 工作台客户端 | `client/link-model.js` 删除同一份副本，新增 `linkWarnings`；属性面板从快照 `warnings` 过滤。模型树没有本地悬空判定（已核对），无需改。 |
| 传输形状 | `{ code, message, field, severity }` 与既有 `issues` 同形，另带 `linkId` / `end` 定位字段；message 是**派生原文**，客户端逐字显示。 |

## 操作产生的文档状态

演示工作区「门式刚架」原为 4 构件 / 5 节点 / 2 固定支座。本次验收：

| 实体 | 说明 |
|---|---|
| `Link #12` | 节点 #1 (0,0,0) ↔ 网格点 (3,1,0)，UZ=1e6 N/m；**端点 j 悬空**（只被这条 Link 引用）。 |
| `Link #13` | 删除 #12 后按构件节点重画：节点 #1 (0,0,0) ↔ 节点 #5 (6,0,0)，UZ=1e6 N/m；两端都有构件/支座刚度 → **没有**悬空告警。 |

其中 #12 的派生原文（服务端 / 编辑响应 / 提示条 / 属性面板四处**逐字一致**）：

```
连接单元 #5（Link 12）的端点 j (3.000, 1.000, 0.000) 只被该连接单元引用，没有其它构件或支座提供刚度——求解会因 MATRIX_SINGULAR 失败。请让该端点连到构件/板，或改掉这条连接，或给这个点加一个支座（当前支座只能锚在构件端点上，孤立结点不行）。
```

## 五条验收的对应证据

| # | 验收项 | 截图 / 证据 |
|---|---|---|
| 1 | 点「连接」建悬空 Link → 保存后**提示条立刻**出现 `link-dangling-endpoint`（不刷新页面） | [`p42-01-dangling-prompt.png`](p42-01-dangling-prompt.png)：页面顶部红色提示条以 `link-dangling-endpoint` 开头并带完整原文。脚本同时断言 `POST /api/struct/links` 的 **200 响应体**里就有 `warnings`（见 verify-log ①「编辑响应」，`id=12`、`linkId=12`、`end:'j'`、`severity:'warning'`），不需要再 GET。 |
| 2 | 属性面板同一条 warning，文案与服务端**逐字相同** | [`p42-02-properties-warning.png`](p42-02-properties-warning.png)：右栏警示行 = `link-dangling-endpoint\n<服务端 message 原文>`。脚本把面板 `innerText` 与 `/api/struct/state.warnings[].message`、以及编辑响应的 `message` 三方逐字比对，并断言 severity 是 `warning`（不是 error）。 |
| 3 | 端点改到构件节点上 → warning 消失 | [`p42-04-no-warning.png`](p42-04-no-warning.png)：删除悬空连接、按节点 #1 ↔ 节点 #5 重画后，提示条只有「已创建连接 #13」，属性面板**没有**警示行；服务端 `/api/struct/state.warnings` 与编辑响应 `warnings` 里都不再有 `link-dangling-endpoint`。 |
| 4 | 刷新页面后仍正确（来自 `/api/struct/state.warnings`） | [`p42-03-after-reload.png`](p42-03-after-reload.png)：`page.reload()` 后（悬空 Link 仍在文档里）左栏仍有 `连接 #12`，属性面板仍显示同一条逐字相同的 warning；服务端 `warnings` 仍点名 `linkId=12 / end:'j'`。页内连续两次 `/api/struct/state` 耗时 26/28 ms 与 22/9 ms，说明请求没有再付一次整模型派生（缓存口径见下）。 |
| 5 | 截图 + 控制台 0 错误 | [`p42-05-solved-after-removal.png`](p42-05-solved-after-removal.png)：删除悬空连接、再刷新时首屏求解成功（结果面板有 `femrs 0.1.0 · 29 ms`、位移色标、最大位移 1.07432 mm）；[`p42-console-errors.txt`](p42-console-errors.txt) 为 `[]`。 |

## 执行顺序（与验收项编号不同，需要说明）

脚本按 ① → ② → **④** → ③ → ⑤ 执行：先建悬空 Link 并验证提示条/属性面板，
再刷新验证缓存，然后才把端点改到构件节点上（删掉悬空连接、重画一条），最后
求解。

原因：刷新页面时**悬空 Link 仍在文档里**，宿主首屏会自动求解一次，这次求解
按预期 `MATRIX_SINGULAR` 失败（`/api/solve` → HTTP 422）。若先做 ③ 再刷新，
第 ④ 条就验证不到"悬空 warning 在刷新后仍来自快照"了。p39 的验收也用了同样的
重排（见 `p39-acceptance.md` 的"过程说明"）。

### 预期的求解失败（已排除，不计入控制台错误）

任务说明明确："悬空 Link 会导致求解 `MATRIX_SINGULAR`，验收脚本要**先撤销/
删除再求解**，避免把预期失败算成错误。" 本次唯一的预期失败是：

```
刷新页面（悬空 Link 仍在）→ 宿主自动求解 → POST /api/solve → HTTP 422
```

脚本在日志里记录该 `url/status`，确认它**恰好一条且只来自 `/api/solve`**，
然后从"控制台 0 错误"窗口排除；其余任何控制台错误都不放过。
**删除悬空连接后**的刷新求解成功、`/api/solve` 没有再失败（脚本断言
`cleanReloadFailures.length === 0`），所以这不是"把失败当成 0 错误"。

## 派生缓存（`/api/struct/state.warnings`）

`examples/bio-demo-web/src/derived-warnings.ts` 的 `DerivationCache`：

- **键**：完整文档的规范化 JSON（`JSON.stringify`，逐字符比较而不是 32 位哈希）——
  宁可"内容相同但键序不同"多派生一次，也不让哈希碰撞把旧 warning 冒充成新
  文档的；派生是纯函数，所以命中与重算结果逐字相同。
- **容量**：2 份文档（覆盖"编辑后撤销回上一份"）；进程级单例，由
  `/api/struct/state` 与 `POST /api/struct/links` 共用。
- **命中率证据**：单元测试里第一次快照是 `misses=1 / derivations=1`，文档不变
  的第二次快照 `hits=1` 且 `derivations` 仍为 1；编辑后 `misses=2`。浏览器
  里保存连接后紧接着的快照刷新直接命中编辑响应刚算出的那一份（verify-log 的
  ms 读数是辅助证据，受机器负载影响，不作为断言）。

## 复现

> 脚本从**干净的演示进程**开始（文档里不应已有 Link；撤销点只保留最近一次，
> 第二次运行前必须重启服务进程）。

```bash
cd /home/zhuoju36/software-automation/bio-wt/debt
# 1) 构建（客户端按构建产物/源码由示例服务下发；工作台与 i18n 需要 dist）
./node_modules/.bin/tsc -b

# 2) 起演示服务（全新进程；端口与脚本一致）
PORT=5302 \
FEMRS_MODULE=/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js \
node examples/bio-demo-web/server.ts

# 3) 另一个终端：跑验收（截图 + 日志写在 docs/ui-mockups/real/）
BIO_DEMO_URL=http://127.0.0.1:5302/ node docs/ui-mockups/real/p42-acceptance.mjs
```

脚本在画布上取 4 个 `.bio-vcursor` 落点读数拟合"屏幕 → 工作平面(z=0)"单应
矩阵，再用真实 pointer 事件点节点/网格点——走的是界面的吸附与状态机，而不是
直接调 API。列宽在脚本里调到 420px（用户可拖宽），否则默认 248px 左栏放不下
"编号 + 名称 + 坐标 + 刚度摘要 + 删除"。
