# P10 真实 provider 验证与提示词 / 角色调优

- 分支：`feat-ai-real-tuning`（基于 `main` `f9e649a`，未合并）
- 关联：[ADR-0039](../../adr/0039-ai-session-runtime-and-roles.md)（附录 A 为本次真实兼容性结论）、
  [P10 交付](p10-ai-runtime-delivery.md)
- 真实模型：**DeepSeek `deepseek-flash`**（服务端 `PROVIDER_PRESETS.deepseek` 预设；
  `/api/ai/status` 返回 `provider=deepseek`）
- 证据脚本：`docs/ui-mockups/real/p124-real-e2e.mjs`（浏览器端到端）、
  `docs/ui-mockups/real/p124-real-ai-smoke.mjs`（无浏览器冒烟，无 Key 自动 SKIP）
- 原始证据：`p124-real-evidence.txt` / `p124-real-evidence.json`、
  截图 `p124-real-01…07-*.png`

## 1. 环境与隔离

| 项 | 值 |
|---|---|
| 服务 | `examples/bio-demo-web/server.ts`，`BIO_PROFILE=struct`，`FEMRS_MODULE` 指向 femrs wasm |
| 端口 | e2e **5499**、冒烟 **5498**（p120 用 5180，互不冲突） |
| 数据 | `BIO_DATA_DIR=/tmp/p124-real-data`、`BIO_WORKSPACE_DIR=/tmp/p124-real-workspace` |
| 密钥 | 只通过 `set -a; . /tmp/ai-key.env; set +a` 注入**启动隔离服务的进程**；仓库、commit、日志、脚本、测试夹具与文档都不含 Key；验证结束后删除 `/tmp/ai-key.env` 并核对 `git status` |
| 文档 | 打开 `portal-frame`（4 根框架构件、2 个支座、2 个荷载样式、2 个工况、1 个组合、无求解结果） |

p124 脚本自己起服务、自己清理；不会触碰 `bio` / 其它 worktree 的进程与数据目录。

## 2. 真实模型观察（逐项）

### 2.1 普通对话流式（①）

- 真实 SSE 逐段到达（每段 1–4 个字符，整段回复约 1–4 s），NDJSON 事件
  `start → delta… → step_end → done` 齐全；`done.message` 与非流式同形。
- **停止（②）**：一次长回答在出现增量后点「停止」，`step_finished{aborted:true}`，
  1.2 s 内长度不再增长，发送按钮立即恢复；本轮没有写操作，因此不涉及回滚。

### 2.2 工具调用

真实模型能正确调用工具，但有一个**关键差异**：它看到的是**模型侧函数名**。

```
工具真实名（工具表 / 计划校验 / 界面）：struct.get_document
模型看到的函数名（schema 里）：        struct_get_document   ← 点号被换成下划线
```

- 工具执行路径本来就有映射（`buildToolNameMap` / `resolveModelToolName`），
  模型返回 `struct_get_document` 能正确反解并执行；
- **坑在计划 JSON**：planner 会照抄它看到的函数名写 `"tools": ["struct_get_document"]`，
  而计划校验按真实名匹配 → 旧代码报 `task-tool-unknown`，服务端 400，计划不可用
  （详见 §3.1）。

实测 modeler 的写路径：`struct.get_member(3)` → `struct.update_member({id:3, member:{name:"B2-REAL"}})`，
参数形状正确、写入成功（构件 3 名 `B2 → B2-REAL`）。

### 2.3 队列：steer 注入时机

- running 中入队 2 条（1 steer + 1 followup）正常；steer 在**下一个 step 边界**注入
  （读文档 → 注入 → 再回答），followup 在上一个 turn 结束后自动开新 turn。
- **真实模型的 step 只有 1–2 个**：如果用户补得稍晚，steer 等不到下一个边界。
  旧行为是"留在队列里、既不发送也不提醒"——最糟的失败模式（用户以为说了，其实没说）。
  本次改为 **turn 结束时把剩余 steer 升格为新 turn**（带"中途补充，上一轮已结束"标记），
  测试覆盖 `steer_promoted` 事件。

### 2.4 计划模式（④）

调优后（本次证据）：

1. planner 先调只读工具读文档（1–2 步），再输出**围栏 JSON**；
2. 客户端解析、工具名反解成真实名、预校验 **0 issue**；
3. 服务端 `propose` 接受，`planStatus=proposed`，面板显示任务（2–3 条，全部 `modeler`）；
4. reviewer 独立复核计划（只读；真实模型常给 `needs_revision`，是参考意见，不阻塞批准）；
5. **退回（必填原因）→「按退回原因重生成」**：planner 收到上一版计划 + 退回原因，
   重新产出计划并再次走 propose / 复核（不是让用户重打字）；
6. 批准 → DAG 执行（读任务 + 写任务）→ 结果复核 → 计划 `done`；写任务真实落到文档。

### 2.5 三角色与复核回路（⑤）

- 事件都带 `role`：`step_started/step_finished(planner|reviewer|modeler)`、
  `tool_called/tool_result`、`review_verdict`、`subagent_message`。
- 真实 reviewer 的输出是**合法 JSON**（围栏或纯 JSON 都出现过），findings 质量可用；
  实测一轮 `needs_revision` → 修复任务交 modeler → 第二轮 `pass` → 计划完成。
  另一轮 reviewer 第一轮直接 `pass`——真实模型有随机性，两种都记录为正常结果。
- reviewer 只能读：它复核时会自己调 `struct.get_document` / `struct.get_member` /
  `struct.query_result` 取证据，而不是只信 modeler 的自述（提示词已明确要求）。

### 2.6 刷新恢复（⑥）

- 生成中刷新 → 服务端快照 `interrupted=true`、界面显示"上次 turn 被中断"；
- 消息、计划、任务状态从快照恢复（本次恢复的是 `planStatus=done` 的计划）。

## 3. 失败模式与修复（调优前后对比）

### 3.1 计划工具名：`struct_get_document` vs `struct.get_document`

**调优前实测**（同一台隔离服务，真实 planner 输出）：

```
tasks[0].tools：计划引用了不存在的工具 struct_get_member：先从工具表里去掉或改名。
tasks[0].tools：计划引用了不存在的工具 struct_get_document：先从工具表里去掉或改名。
tasks[1].tools：计划引用了不存在的工具 struct_get_member：…
tasks[1].tools：计划引用了不存在的工具 struct_get_document：…
tasks[2].tools：计划引用了不存在的工具 struct_get_member：…
tasks[2].tools：计划引用了不存在的工具 struct_get_document：…
tasks[3].tools：计划引用了不存在的工具 struct_query_result：…
```

→ 客户端预校验 7 条 issue，服务端 `POST /api/ai/session/:id/plan` 返回 **400**，
`planStatus=null`；面板出现"计划没有通过校验，见 issues"，**批准无法执行**。

**调优后**：

- 客户端 `plan.js` 增加 `canonicalToolName` / `normalizePlan(input, catalog)`：
  按 `buildToolNameMap`（与发 schema 同一份规则）把模型侧下划线名反解成真实名；
  校验时再做一次防御性反解（老客户端 / 手改计划也接受）；
- 服务端 `ai-plan.ts` 也做同一反解（审批是权威，不能假设客户端已经规范化过）；
- planner 提示词明确要求 `tools` 写**真实名（带点号）**，并在用户消息里附上
  本次实际可用的只读工具目录。

真实模型随后产出的计划工具名为 `struct.get_member` / `struct.update_member`，
预校验 0 issue，服务端 `proposed`。

### 3.2 planner 给出"planner 任务" / 写任务却只列只读工具

调优前真实计划出现过：

```json
{ "id": "T1", "assignee": "planner", "tools": ["struct_get_document"], "writes": false }
{ "id": "T2", "assignee": "modeler", "writes": true, "tools": ["struct_get_member"] }
```

- **planner 任务**：执行器给 planner 的系统提示是"产出计划 JSON"，拿它跑普通任务会返回
  另一份计划却记为 `done`——静默假成功。现在客户端与服务端都报
  `task-planner-not-executable`（"改派 modeler"），面板可改；
  提示词也明确 `tasks 只派给 modeler`（reviewer 的独立复核由执行器自动发起）。
- **写任务的 tools 只列了只读工具**：`task.tools` 目前只是**提示**，不是执行白名单
  （modeler 拿全部工具）。旧提示词没有要求写任务列出写工具；现在要求
  `writes:true` 任务的 `tools` 必须包含实际写工具（例如 `struct.update_member`）。
  这是提示词约束，服务端不强制（否则一份"工具列错但能跑"的计划会被无谓挡下）。

### 3.3 JSON 输出不稳定

真实模型大多数时候会把 JSON 放进 ```` ```json ```` 围栏，但也会给纯 JSON、前后带一句
解释。旧解析已经能处理围栏 / 散文；本次额外：

- planner / reviewer 的请求**开供应商 JSON 模式**（`response_format: {type:"json_object"}`，
  只在 role 为 planner / reviewer 时发；已实测 DeepSeek 可与 `tools` 同时使用）；
- 解析失败的错误改成可操作文案；如果模型给的是"别的 JSON"（例如 verdict），
  明确说"不是计划对象（没有 goal / tasks；顶层字段：…）"，而不是让用户猜；
- reviewer verdict 归一化：`PASS` / `passed` / `通过` / `needs-revision` / `需修改` / `REJECT`
  都归一，散文里的"我觉得可以通过"仍然拒绝（不可判定）。

### 3.4 reviewer 复核缺少验收依据

旧 `buildResultReviewUserMessage` 只给 reviewer 任务 id / 标题 / 状态 / modeler 自述，
**没有给验收标准**。真实 reviewer 只能凭标题猜"什么算做完"，容易过度或不足。
现在每条任务都带 `目标` + `验收` + `执行说明`，并明确要求"用只读工具亲自读到证据"。

### 3.5 工具参数形状

真实 DeepSeek 返回的 `arguments` 是 JSON 字符串（标准形状），实测正常；但部分代理会
直接给对象。`parseArguments` 现在两者都接受，畸形仍回可操作错误（不抛）。

## 4. 调优清单（按文件）

| 文件 | 变更 | 为什么 |
|---|---|---|
| `client/plan.js` | `canonicalToolName`；`normalizePlan(input, catalog)` 反解工具名；校验容错；非计划 JSON 明确报错 | 真实模型照抄模型侧下划线名；"给错 JSON"与"计划缺字段"要分开说 |
| `client/roles.js` | planner 提示：2–5 条、只派 modeler、真实工具名、写任务列写工具、≤3 step；用户消息带工具目录；新增计划修订消息；reviewer：findings 必填 / 三态 / ≤3 step / 引用真实名；结果复核带验收；verdict 归一 | 真实模型的行为偏差需要**在提示词层**收窄，而不是只靠事后校验 |
| `client/runtime.js` | 抽出 `runPlannerTurn`；新增 `revisePlan`（退回原因 → 重生成）；剩余 steer 升格为新 turn；批准前工具名反解 | 退回原因要能回到 planner；steer 不能静默丢 |
| `client/panel.js` | 计划面板新增「按退回原因重生成」；状态机禁用条件 | 让"退回 → 重生成"成为可点的流程 |
| `client/agent.js` | `arguments` 接受对象或字符串 | 供应商差异兜底 |
| `src/stream.ts` / `src/index.ts` | planner / reviewer 开 `response_format: json_object` | 把"结构正确"从提示词升级为协议 |
| `examples/bio-demo-web/src/ai-plan.ts` | 服务端工具名反解；planner 任务校验 | 审批权威不能依赖客户端；planner 任务会假成功 |

## 5. 验证

### 5.1 单元 / 集成测试

`pnpm test` 五个套件全部 **0 fail / 0 skip**（数字见 §5.4）；新增覆盖：

- 工具名反解（真实名下划线 ↔ 带点）、未 normalize 的计划也接受、未知工具仍报；
- 非计划 JSON（verdict）→ 明确错误；
- planner 任务 → `task-planner-not-executable`；
- verdict 大小写 / 连字符 / 中文归一；
- 计划消息带工具目录；修订消息带原因与上一版计划；结果复核消息带验收；
- 退回后 `revisePlan`：planner 收到原因、重新 propose、`planReason` 清空；
- 剩余 steer 升格为新 turn（`steer_promoted`）且队列清空；
- 计划面板「按退回原因重生成」按钮全流程；
- `response_format` 只在 planner / reviewer 的流式请求里出现（`jsonModeForRole`）。

### 5.2 p120（fake provider，口径不变）

`node docs/ui-mockups/real/p120-acceptance.mjs` → **56/56 PASS**（见 §5.4 的实际输出）。

### 5.3 p124（真实 provider）

```bash
# 无 Key：自动 SKIP（exit 0）
node docs/ui-mockups/real/p124-real-ai-smoke.mjs

# 有 Key
set -a; . /tmp/ai-key.env; set +a
node docs/ui-mockups/real/p124-real-ai-smoke.mjs
node docs/ui-mockups/real/p124-real-e2e.mjs
```

冒烟 3 个最小用例：流式事件齐全、真实 `tool_call` 可反解并执行、计划 JSON 可解析
且工具名可反解。e2e 覆盖 ①–⑥，并把原始证据写进 `p124-real-evidence.{txt,json}`。

### 5.4 实际结果

| 检查 | 结果 |
|---|---|
| `pnpm run build` | ✅ `tsc -b` 通过 |
| `pnpm run typecheck` | ✅ 0 error（21 个 tsconfig.test + 3 个脚本检查） |
| `pnpm run check:styles` | ✅ 新增违规 0（基线 color 442 / inlineStyle 228 / globalSelector 14 / styleTag 2） |
| `pnpm test` | ✅ **3232 / 289 / 564 / 1116 / 753**，全 0 fail / 0 skip（基线 3230/289/564/1105/750，只增不减） |
| `node docs/ui-mockups/real/p120-acceptance.mjs` | ✅ **56/56 PASS**（fake provider，口径不变） |
| p124 smoke（**无** `DEEPSEEK_API_KEY`） | ✅ **SKIP，exit 0** |
| p124 smoke（**有** Key） | ✅ **14/14 PASS** |
| p124 e2e（有 Key） | ✅ **34/34 PASS** |

p124 e2e（`p124-real-evidence.json`）覆盖：流式（①）、停止（②）、队列（③）、
计划审批 + 退回原因重生成 + DAG 含写任务（④）、三角色事件与结果复核（⑤）、
刷新中断恢复（⑥）。

真实模型两次运行的复核结果不同，两次都保留：

- 本次提交的 e2e 证据（34/34）：结果复核第一轮直接 `pass`，计划 `done`；
- 另一次真实运行（`p124-real-evidence-review-loop-run.txt`，原始控制台输出）：
  **结果复核第一轮 `needs_revision` → 生成修复任务交 modeler → 第二轮 `pass` → 计划 `done`**，
  写任务把构件 3 从 `B2` 改为 `B2-REAL`。该次运行在 ⑥ 因为脚本自身的
  "按 `data-act=send` 查停止按钮"缺陷被中断（`data-act` 运行中会变成 `stop`），
  该缺陷随后已修复；计划执行与复核回路部分不受影响，按原始日志保留。

冒烟脚本还抓到一个真实的契约细节：**供应商拒绝带点号的 function 名**
（`Invalid 'tools[0].function.name': string does not match pattern '^[a-zA-Z0-9_-]+$'`）。
面板的 `agent.js` 一直做这层规范化；冒烟脚本最初直接发真实名，收到 400，
修正为复用 `buildToolNameMap` 后才通过——这条值得留在文档里，避免以后写
外部脚本时重踩。

## 6. 遗留与风险

1. **真实模型有随机性**：reviewer 的 verdict（pass / needs_revision）每次都可能不同；
   同一份计划也可能被 reviewer 指出"证据不足"。这是"独立复核"的代价，不是缺陷；
   p120 + 单测把**回路**本身钉死，真实 e2e 只把"真实模型能走通"作为证据。
2. **计划复核只是参考**：reviewer 说 `needs_revision` 不会自动阻止批准（用户有最终决定权，
   与 ADR 一致）。这意味着"坏但结构合法"的计划仍可能被执行；由用户 + 结果复核兜底。
3. **JSON 模式依赖供应商支持**：目前只在 DeepSeek / Kimi 这类 OpenAI 兼容接口上验证；
   若某供应商拒绝 `response_format`，planner / reviewer 调用会 400。没有做"失败自动
   降级重试"——那会让"到底用没用 JSON 模式"变得不可解释；换供应商时需要显式验证。
4. **`task.tools` 不是执行白名单**：写任务列错工具仍可能被 modeler 用别的工具完成；
   反过来，列了写工具也不代表一定会写。计划质量靠提示词 + reviewer + 用户审阅。
5. **reviewer 可能不调工具**：提示词要求"证据必须来自工具"，但没有强制；若它只读
   modeler 自述就下结论，pass 的可信度会下降。这是角色提示的边界，不是协议保证。
6. **planner 仍可能产出语义不严谨的计划**（例如要求回写文档里不存在的字段）：
   结构校验能挡住"工具不存在 / 依赖成环 / 写任务无验收"，挡不住语义问题；
   真实 e2e 中 reviewer 多次指出这类问题，属于预期的"人机共同裁决"。
7. 其余 P10 边界不变：单进程会话存储、2 MB 事件裁剪、预算按 step/分钟、停止有
   缓冲窗口、只读并发上限 2 路。
8. 本次只验证 DeepSeek；Kimi 走同一套 OpenAI 兼容代码路径，但**未实测**。

## 7. 实测记录（2026-11-27）

```
# 1) 无 Key：SKIP
$ env -u DEEPSEEK_API_KEY node docs/ui-mockups/real/p124-real-ai-smoke.mjs
SKIP p124-real-ai-smoke：没有 DEEPSEEK_API_KEY（真实 provider 冒烟需要密钥）。
→ exit 0

# 2) 有 Key：真实 provider 冒烟
$ set -a; . /tmp/ai-key.env; set +a
$ node docs/ui-mockups/real/p124-real-ai-smoke.mjs
→ 14/14 PASS（DeepSeek / deepseek-flash；流式 + tool_call + 计划 JSON）

# 3) 有 Key：浏览器端到端
$ node docs/ui-mockups/real/p124-real-e2e.mjs
→ 34/34 PASS（截图 p124-real-01…07-*.png；证据 p124-real-evidence.{txt,json}）

# 4) fake provider 验收（口径不变）
$ node docs/ui-mockups/real/p120-acceptance.mjs
→ 56/56 PASS

# 5) 单元 / 集成
$ pnpm test
→ 3232 / 289 / 564 / 1116 / 753，0 fail / 0 skip
```

验证结束后 `/tmp/ai-key.env` 已删除；`git status` 不含任何密钥文件。
