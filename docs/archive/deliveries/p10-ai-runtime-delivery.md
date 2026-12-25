# P10 交付：AI 会话运行时、计划执行与三角色协作

- 分支：`feat-ai-roles`（基于 `main` `9ebdd47`，未合并）
- 关联 ADR：[ADR-0039](../../adr/0039-ai-session-runtime-and-roles.md)
- 真机验收：`docs/ui-mockups/real/p120-acceptance.mjs`（**56/56 PASS**）
- 截图：`docs/ui-mockups/real/p120-01…06-*.png`；日志：`p120-verify-log.txt`

## 1. 交付清单

### 服务端（AI 插件）

| 文件 | 作用 |
|---|---|
| `packages/bio-plugin-ai/src/stream.ts` | SSE 解析 + `tool_calls` 分片聚合；`requestChatCompletionStream` 发 `stream:true` |
| `packages/bio-plugin-ai/src/fake-provider.ts` | `AI_PROVIDER=fake` 脚本化 provider（延迟/逐字/neverEnd/error），仅测试与演示 |
| `packages/bio-plugin-ai/src/index.ts` | `AiService.chatStream`（chat 保留非流式）；fake 模式 `configured=true`、verify 直通 |

### 服务端（demo 应用）

| 文件 | 作用 |
|---|---|
| `examples/bio-demo-web/src/ai-sessions.ts` | 会话 + append-only 事件、原子落盘、2 MB 裁剪、stop、计划审批状态机 |
| `examples/bio-demo-web/src/ai-plan.ts` | Plan 契约与权威校验（依赖无环 / 工具存在 / 写任务验收 / 角色只读 / 预算） |
| `examples/bio-demo-web/src/ai-chat-stream.ts` | 流式请求体校验、NDJSON 写出、abort 语义 |
| `examples/bio-demo-web/server.ts` | `POST/GET /api/ai/session…`、`/plan`、`/stop`、`/events`、`/messages`、`POST /api/ai/chat/stream` |

### 客户端（`packages/bio-plugin-ai/client`）

| 文件 | 作用 |
|---|---|
| `stream.js` | NDJSON 增量解析、消费流、abort 后立即结束 |
| `queue.js` | steer / followup 队列（编辑/删除/置顶/切模式/控制命令） |
| `plan.js` | 从模型回复提取计划 JSON、客户端预校验、DAG 调度器 |
| `roles.js` | 三角色系统提示、只读工具过滤、reviewer verdict 解析 |
| `session-client.js` | 会话 API 封装（恢复/404 新建/断网降级/回放/停止/计划） |
| `runtime.js` | turn/step 编排、停止、队列注入、计划审批与执行、复核回路、预算/暂停/恢复 |
| `agent.js` | 停止检查、`takeSteers`、`autoApplyWrites`、工具开始事件与 `writesApplied` |
| `panel.js` | 停止按钮、队列 UI、计划面板（可编辑/批准/退回/继续/退出）、角色/复核/中断展示、刷新恢复 |
| `styles.js` | 新增块的样式（只用外壳 CSS 变量；design-token 0 新增违规） |

### 测试 / 文档 / 验收

| 文件 | 内容 |
|---|---|
| `packages/bio-plugin-ai/src/{stream,fake-provider}.test.ts` | 分片聚合、SSE 边界、HTTP/中止、脚本规则/neverEnd/错误脚本 |
| `packages/bio-plugin-ai/client/test/{stream,queue,plan,roles,session-client,runtime}.test.js` | 客户端纯逻辑与编排（停止、队列、DAG、复核回路、恢复） |
| `packages/bio-plugin-ai/client/test/panel.test.js` | 面板 DOM：停止、队列交互、计划面板全流程、刷新中断恢复 |
| `examples/bio-demo-web/src/ai-{plan,sessions,chat-stream}.test.ts` | 服务端计划校验、事件落盘/裁剪/恢复、NDJSON 协议 |
| `docs/ui-mockups/real/p120-acceptance.mjs` | 真机验收（自起服务、独立端口 5180、隔离 `/tmp`） |
| `docs/adr/0039-ai-session-runtime-and-roles.md` | 协议/状态机/角色边界/与 DSH 对应 |

## 2. 协议与状态机

### 2.1 turn / step / 流

```
用户指令 ──► turn_started
              │
              ├─ step 1：POST /api/ai/chat/stream ──► start/delta…/tool_call/step_end/done
              │      ↳ 只读工具直接执行；写工具出提案（交互模式）或自动应用（计划已批准）
              │
              ├─（下一个 step 前）steer 注入：user 消息「（用户中途补充）…」
              │
              └─ step N：模型不再调工具 ──► assistant / turn_finished
                                          或 proposal / turn_waiting
                                          或 stopped / turn_stopped
```

- 服务端只转发模型，不执行工具（工具分处浏览器与 Node；浏览器是唯一能同时
  看到两边的地方）；
- `done.message` 与旧 `/api/ai/chat` 同形，工具循环无需知道"流"；
- 每步服务端写 `step_started / assistant_delta / step_finished`；客户端写
  `tool_called / tool_result / turn_* / plan_* / task_changed / subagent_message`
  与队列事件。

### 2.2 停止

```
点击「停止」
  ├─ sendToken++（作废状态探测期间的发送）
  ├─ AbortController.abort()
  ├─ 服务端 response close / POST stop → abort provider → step_finished{aborted}
  ├─ agent 不再发起新 step；在途只读结果丢弃并标 cancelled
  ├─ 已执行的写不回滚：writesApplied 计数
  └─ 界面「已停止；此前 N 项修改已生效」+ 输入框/按钮立即恢复
```

刷新是硬中断：`localStorage.sessionId` → `GET /api/ai/session/:id`；服务端
`lastTurn.status === 'running'` 且无在途流 → `interrupted:true`，界面显示
"上次 turn 被中断"。

### 2.3 队列

```
running 中提交
  ├─ 控制命令（停止/取消/别做了）→ 直接 interrupt，不入队
  └─ 入队 { content, mode }
        ├─ steer   → 下一个 step 边界注入（按提交顺序）
        └─ followup→ 当前 turn 结束后作为新 turn 自动发送
```

事件：`queue_changed`（enqueued / steer_taken / followup_started），
`steer_injected`（注入点）。

### 2.4 计划状态机

```
（planner 只读）─► proposed ──► approved ──► running ──► done
                     │             │            │
                     │             │            ├─ 失败重试 1 次仍失败 → paused（可 resume）
                     │             │            └─ 用户停止 → halted（可 resume，未启动任务保持 pending）
                     │             │
                     └─ 退回（原因）→ returned ─┘
执行完成后 reviewer 复核结果：
  pass → done
  needs_revision → 修复任务（modeler）→ 再复核（最多 2 轮）→ 超限 escalated
  reject → escalated
```

并发：只读最多 2 路；写任务独占（有任务在跑不启动写；写任务在跑不启动任何
其它任务）。预算按**模型 step 数 / 分钟**，超限在任务边界暂停。

### 2.5 角色边界

```
planner  → 只读工具；产出/修订计划（不执行写入；物理上没有写工具）
modeler  → 全部工具；按任务执行；写入过锁 + 提案（计划已批准时自动应用，
           不可逆仍逐条 onConfirm）
reviewer → 只读工具；复核计划与 modeler 结果；输出 verdict+findings；不修复
队长     → 唯一对用户回复；汇总计划/任务/复核；邮箱事件 subagent_message
```

## 3. 验证

### 3.1 单元 / 集成测试（离线可复现）

| 套件 | 基线 | 本次 |
|---|---|---|
| `packages/*/src/*.test.ts` | 3096 | 3113 |
| `packages/*/test/*.test.js` | 289 | 289 |
| `packages/*/client/*.test.js` | 553 | 553 |
| `packages/*/client/test/*.test.js` | 1011 | 1060 |
| `examples/bio-demo-web/src/*.test.ts` | 708 | 729 |

全部 **0 fail / 0 skip**（`pnpm test`，构建 + 五个套件）。新增覆盖的决策点：

- 流式：`tool_calls` 跨片拼接、index 排序、缺 id/参数兜底、SSE CRLF/多 data 行、
  HTTP 错误、已中止信号不发请求；
- 停止：写不回滚并计数、停止后不再发 step、在途只读结果标 cancelled；
- 队列：steer 注入顺序、followup 顺序、控制命令不入队、编辑/置顶/切模式；
- 计划校验：依赖存在/自依赖/无环、工具存在、写任务 acceptance、角色只读、
  预算、空/畸形输入只报 issue（不抛）；
- DAG：依赖顺序、写串行、只读 2 路并发、失败 blocked + 重试 1 次、halt/resume、
  budget 暂停；
- 复核回路：needs_revision → 修复任务 → 重审 → 上限 escalated；
- 会话：事件落盘/重载、2 MB 裁剪与 `truncated`、interrupted 判定、stop abort、
  计划状态机、坏 data 折成截断标记；
- 面板：停止、队列 UI、计划面板全流程（退回原因/编辑/批准/执行/复核）、
  刷新恢复与中断标注。

### 3.2 静态检查

```
pnpm run build        ✅ tsc -b
pnpm run typecheck    ✅ 0 error（含 demo tsconfig.test）
pnpm run check:styles ✅ 新增违规 0（基线 color 442 / inlineStyle 228 /
                          globalSelector 14 / styleTag 2 未恶化）
```

### 3.3 真机验收

`node docs/ui-mockups/real/p120-acceptance.mjs` → **56/56 PASS**，
浏览器控制台 **0 非预期 error**，页面无未捕获异常（日志 `p120-verify-log.txt`）。

| 场景 | 断言要点 | 截图 |
|---|---|---|
| ① 流式逐字 | 同一段回复出现中间态（最大中间长度 18）；最终完整；服务端 `assistant_delta`、step 成对 | `p120-01-streaming.png` |
| ② 生成中停止 | 停止前已有增量；停止后 1.2 s 长度不变；`此前 1 项修改已生效`；写未回滚（构件 2 = B1-P120-STOP）；`step_finished.aborted` | `p120-02-stopped.png` |
| ③ 队列 | 排队 3 条（2 steer + 1 followup）；steer 在第二 step 前按序出现；followup 在第一步完成后开新 turn；队列清空 | `p120-03-queue.png` |
| ④ 计划模式 | reviewer 计划复核 pass；2 条任务；退回空原因被拒；退回→编辑→批准；DAG 读→写；计划 done | `p120-04-plan.png` |
| ⑤ 复核回路 | 第一轮 needs_revision（含 finding）→ 修复任务 → 第二轮 pass；写/修复都落文档（构件 3 = B2-P120-REPAIRED） | `p120-05-review.png` |
| ⑥ 刷新恢复 | 显示"上次 turn 被中断"；恢复被中断的指令、计划与任务状态；服务端 `interrupted=true` / `paused` | `p120-06-restored.png` |
| ⑦ 失败暂停 | 任务连续失败 2 次（重试 1 次）→ 计划 paused；T1 done / T2 failed；继续按钮可用 | 由 ⑤/⑥ 面板与事件断言覆盖 |
| ⑧ 重启可读 | 杀进程重启后 `GET /api/ai/session/:id` 仍返回消息与计划状态（原子落盘） | — |

验收脚本自起服务（独立端口 **5180**），数据目录 `/tmp/p120-ai-runtime-data`、
工作区 `/tmp/p120-ai-runtime-workspace`、假脚本 `/tmp/p120-ai-runtime-fake.json`，
不触碰真实数据目录；进程结束会清理子进程。

### 3.4 真实 provider 验证（已完成，见独立报告）

P10 交付时环境没有密钥，真实 provider 冒烟是**未跑**状态。后续任务
`feat-ai-real-tuning` 在 DeepSeek `deepseek-flash` 上完成了真实验证与调优，
并把兼容性约束写进 [ADR-0039 附录 A](../../adr/0039-ai-session-runtime-and-roles.md)：

- 报告：[`p10-real-provider-validation.md`](p10-real-provider-validation.md)；
- 脚本：`docs/ui-mockups/real/p124-real-ai-smoke.mjs`（无 Key 自动 SKIP）、
  `docs/ui-mockups/real/p124-real-e2e.mjs`（浏览器端到端）；
- 结果：真实流式 / 停止 / 队列 / 计划审批 / 三角色复核回路 / 刷新恢复全部跑通；
  p120（fake）仍 **56/56**。

## 4. 复现

```bash
# 全量（构建 + 五个测试套件）
pnpm test

# 静态检查
pnpm run typecheck
pnpm run check:styles

# 真机验收（自起服务，AI_PROVIDER=fake）
node docs/ui-mockups/real/p120-acceptance.mjs
```

## 5. 遗留与风险

1. **单进程会话存储**：`DATA_DIR/ai-sessions/*.json` + 内存 Map；多实例部署
   需要外部存储与事件版本，本阶段不做多端实时同步。
2. **并发写没有分布式锁**：同一会话被两个浏览器同时操作时，事件 append 是
   串行的，但角色 turn 会交叉；当前按"一个用户、一个面板"设计。
3. **事件裁剪**：2 MB 后旧事件不可回放（`truncated` 明示）；需要长期审计时
   应导出到外部日志。
4. **计划预算不是 token**：按 step/分钟，`usage` 只透传；精确计费未做。
5. **只读并发 2 路是上限**：当前任务粒度是模型 turn；provider 慢时真实并发
   受延迟影响。写任务独占是有意的（文档锁语义）。
6. **停止有缓冲窗口**：已经到达浏览器的 delta 允许排空；验收口径是稳定后
   1.2 s 不再增长，不是"点击瞬间零输出"。
7. **fake 只用于测试**：生产配置无法选中 `fake`；真实 provider 的兼容性仍
   取决于其 OpenAI 兼容 SSE 实现（解析器按标准 SSE + `[DONE]` 处理）。
