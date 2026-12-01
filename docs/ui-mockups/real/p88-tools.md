# P88 AI 工具接线（P1 客户端注册表 + P2 服务端网关 + 只读结构工具）

分支 `feat-ai-tools`，基线 `main@f418d7d`，验收端口 **5156**。
真机脚本 `p88-acceptance.mjs` 自起演示服务（隔离数据 `/tmp/p88-data`、
工作区 `/tmp/p88-workspace`）与**本地假模型**（5310，OpenAI 兼容），
**46 / 46** 通过；日志见 `p88-verify-log.txt`。

## 1. 解决的问题

改造前 AI 面板只读 `window.__draftTools`：那是 CAD 插件用
`Object.defineProperty` 挂的**单一全局**，只能有一个写入者，没有重名保护；
结构工具已经在服务端 `ctx.bio.tools` 里（`struct.run` 等），但 AI 完全看不到。
本任务把两条来源接成一张表，并让服务端自己判定"当前 profile 能给 AI 什么"。

```
AI 面板
  → api.tools（浏览器注册表，15 个 cad.*）
  → GET /api/tools（服务端网关，当前 profile 的 struct.*）
  → 合并成一张 function 表（冲突显式报告、失败降级并显示原因）
  → 模型 tool_calls
      ├─ cad.*  → 客户端注册表 handler（用户眼前的图）
      └─ struct.* → POST /api/tools/call → ctx.bio.tools → runTool
```

## 2. 契约

### 2.1 客户端注册表（`@building-in-one/bio-ui`）

```ts
api.tools.register(descriptor) -> () => void   // 注销；重名/非法名抛错
api.tools.list() -> descriptor[]               // 登记顺序
api.tools.functions() -> { name, description, parameters }[]  // OpenAI schema
api.tools.call(name, args, { confirmed? }) -> Promise<{ ok, value|error, issues? }>
api.tools.subscribe(handler) -> () => void
```

descriptor：`{ name, namespace, title, description, parameters, impact, handler }`；
`name` 必须以 `namespace.` 开头。`handler` 可返回普通值、完整
`{ ok, ... }`（CAD 的 `runTool` 结果原样透传）或抛错（归一成 `{ ok:false }`）。
`impact: 'irreversible'` 未带 `confirmed` 时**不执行**，返回 `requiresConfirmation`。

CAD 的 15 个工具全部改经 `api.tools.register`；`window.__draftTools` 保留为
**注册表派生视图**（`list/functions/call`），旧消费者行为不变。

### 2.2 服务端网关

`GET /api/tools` → `200`，`cache-control: no-store`：

```jsonc
{ "ok": true, "profile": "struct",
  "tools": [{ "name": "struct.get_document", "title": "struct.get_document",
              "description": "…", "parameters": { /* ParamShape */ },
              "impact": "read", "owner": "struct", "source": "server" }] }
```

- 只列 `execution === 'server'` 且命名空间在能力表里登记过的工具
  （`struct.* → structAnalysis`）；`cad.*` 的无头图纸工具本阶段**不暴露**。
- 切换期间沿用全局 503 `profile-switching`；`active=null` 时不读旧服务。

`POST /api/tools/call`：

```jsonc
// 请求
{ "name": "struct.run", "arguments": {} }
// 成功 / 工具领域失败都 200
{ "ok": true, "name": "struct.run", "result": {…}, "content": [{ "type": "text", "text": "…" }] }
{ "ok": false, "name": "struct.check",
  "error": { "code": "tool-failed", "message": "…", "issues": ["…"] } }
// 请求本身不成立
404 { "error": { "code": "tool-unknown", … } }          // 未登记 / 已注销 / 别 profile
403 { "error": { "code": "tool-not-in-profile", … } }   // 能力不符
403 { "error": { "code": "tool-namespace-not-exposed", … } } // cad.* 服务端工具
403 { "error": { "code": "tool-impact-not-allowed", … } }     // 非只读（为编辑工具预留）
400 { "error": { "code": "tool-arguments-invalid", … } }      // 参数不是对象
```

工具失败**不 500**：`runTool` 的可操作消息与 `issues` 原样回给 AI 循环自修正。

### 2.3 AI 合并层

- 工具列表 = 客户端注册表 + `GET /api/tools`；每项带 `source: 'client' | 'server'`。
- 同名冲突：保留客户端实现、丢弃服务端同名项，并在面板显式报告
  （`tool-name-conflict`）。
- 服务端清单失败（503 / 网络 / 旧服务端无端点）：客户端工具照常可用，
  `status().issues` 给出原因，面板在「可调用工具」下方显示，**不静默消失**。
- 面板显示 `可调用工具（客户端 N · 服务端 M）`；每个 chip 的 title 标注来源与影响面。
- `impact` 判定与确认逻辑不变（`agent.js` 仍是唯一判定处）。

## 3. 工具清单与 profile 过滤（真机 + 单测）

| profile | 客户端（浏览器） | 服务端（`/api/tools`） |
|---|---|---|
| `struct` | 15 个 `cad.*` | 6 个：`struct.get_document`、`struct.run`、`struct.check`、`struct.query_result`、`struct.capacity`、`struct.run_staged` |
| `cad-only` | 15 个 `cad.*` | 0 个（`/api/tools` 返回空数组；调用 `struct.*` → 404） |

全部服务端工具 `impact: 'read'`；`struct.run/check/query_result` 经网关实测可调用
（`struct.run` 真机用 femrs 求解 3 个工况/组合，`query_result.hasResult = true`）。

## 4. `struct.get_document`

参数：`limit`（默认 100，上限 500）、`offset`（默认 0）、`kind`
（`frame | surface | solid`）、`include`（`nodes | supports | loads`，缺省不含）。

返回：

- `guid/name/formatVersion/units/conventions`；
- `counts`：`members`、`membersByKind`（三个固定键，0 也给出）、`nodes`（孤立节点）、
  `supports`、`loads`、`patterns`、`cases`、`combinations`、`sections`、`materials`、`groups`；
- `members`：`{ total, offset, limit, returned, hasMore, kind?, items[] }`，
  每项 `id/kind/name?/sectionId?/materialId?/points/surfaceBehavior?`；
- `patterns`（id/name/kind/count/自重系数）、`cases`（name/type/patternCount）、
  `combinations`（name/kind/category?/factorCount）**总是返回**；
- `nodes/supports/loads` 仅 `include` 时返回；节点/支座硬上限 200 并带 `truncated`；
  荷载只给按 kind / pattern 的**计数**，不展开单条荷载。

大文档：9800 构件默认只返回 100 条（`hasMore: true`），`limit: 501` 被截到 500。
**不返回任何求解结果**（仍由 `struct.run` / `struct.query_result` 提供）。
畸形参数（负 limit、NaN offset、未知 kind/include）退回缺省并继续，不抛 TypeError。

## 5. 测试

| 范围 | 结果 |
|---|---|
| `packages/bio-ui/src/*.test.ts` | 202 / 202（新增 `client-tools.test.ts` 12 条） |
| `packages/bio-plugin-ai`（server + client） | 40 / 40（新增 `client/test/tools.test.js` 12 条） |
| `packages/bio-plugin-cad/test/*.test.js` | 230 / 230（新增 `client-registry.test.js` 3 条） |
| `packages/bio-plugin-struct-tools/src/*.test.ts`（不含 femrs 集成） | 107 / 107（新增 `get-document.test.ts` 11 条） |
| `examples/bio-demo-web/src/*.test.ts` | 538 / 538（新增 `tool-gateway.test.ts` 13 条） |
| 全仓 `pnpm test` | src 2741（2718 pass / 23 skip）、test 265、workbench 764、demo 538，0 fail |
| 全仓 `pnpm typecheck` / `tsc -b` | 通过 |
| i18n 覆盖率 | 63.3%（≥ 62.8% 门槛；新增工具文案已进 `bio-ui` / `ai` 词条） |
| 真机 `p88-acceptance.mjs` | 46 / 46，控制台 0 error（预期 503 除外） |

## 6. 截图

- `p88-01-tool-list.png`：struct profile，AI 抽屉「客户端 15 · 服务端 6」，21 个工具 chip；
- `p88-02-get-document.png`：经 AI 调 `struct.get_document`，回复门式刚架 4 个构件（C1/B1/B2/C2）；
- `p88-03-run-check.png`：经 AI 调 `struct.run`（femrs 求解 3 个工况/组合）与 `struct.check`；
- `p88-04-cad-only-tools.png`：切 cad-only 后只剩 15 个 CAD 工具，服务端 0；
- `p88-verify-log.txt`：完整断言与服务端日志。

## 7. 已知边界 / 下一步

- **只读**：编辑 / 荷载 / 撤销 / 项目保存工具未接入；网关的
  `tool-impact-not-allowed` 是给它们预留的策略口。
- **无头 CAD 工具不暴露**：`cad.create_drawing`、`cad.list_drawings`、`cad.query` 等
  服务端工具作用于**无头图纸**，与"用户眼前这张图"的 15 个客户端工具是两套；
  本阶段不进 `/api/tools`，需要时在 `tool-gateway.ts` 的命名空间能力表里登记。
- **客户端插件卸载**：`loadClientPlugins` 目前不调用 `apply()` 的返回值，
  所以 CAD 注册的 disposer 只在插件显式走清理路径时生效；换 profile 是整页重载，
  注册表随页面一起丢弃，不会残留。要支持“原地热换插件”需要先给宿主补卸载编排
  （与 P86 方案 A 的取舍一致）。
- **服务端鉴权/锁**：本地 demo 无用户身份，网关的授权依据只有"当前 profile 能力"；
  多用户部署需要补身份与请求锁（本任务未做，属部署层）。
- **`struct.check` 在 struct profile 返回"未配置规范验算"**：该 profile 未装配
  `bio-plugin-norm-cn`，0 条验算规格是如实结果（不是失败）；接入规范插件后即可得到
  `pass/fail/skipped`。
- 真机 AI 使用本地假模型（环境无真实 API Key）：验证的是"工具表 → tool_calls →
  网关 → 结果回模型"链路，模型选择由脚本固定；真实模型下的回答质量不在本任务范围。
