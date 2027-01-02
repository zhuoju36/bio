# ADR-0039 AI 会话运行时：turn / step、停止、指令队列、计划审批与三角色协作

- 状态：**accepted（P10 范围，2026-11-27）**
- 关联：ADR-0016（LLM 是一等调用方）、ADR-0017（三层数据与编排）、
  ADR-0024（工况依赖图执行——本 ADR 的 DAG 调度沿用它的"依赖满足才跑"）、
  ADR-0034（求解进 worker——同一条"长任务可取消、状态可观测"原则）
- 交付包：`packages/bio-plugin-ai`（服务端 provider 代理 + 客户端运行时/面板）、
  `examples/bio-demo-web`（会话/事件/计划 HTTP 面）、
  `docs/ui-mockups/real/p120-acceptance.mjs`（真机验收）
- DSH 参考语义：turn / step、`followup`（结束后排队的新 turn）、
  `steer`（**下一个 step 边界**注入）、计划先审批后执行
- **P273 修订（2026-11-30）**：逐条提案/确认已被取消——写工具自动应用，
  安全边界改为“只文档层 + 每条写一条 undo + 拒绝不可恢复操作”；计划仍是
  “先批准后执行”，但批准后写任务同样自动应用。上下文预算/动态刷新/轮末
  diff 摘要与会话按 profile 隔离见 [`docs/p273-ai-context-auto-apply.md`](../archive/deliveries/p273-ai-context-auto-apply.md)。

## 背景

P94 的 AI 面板只有一条无状态的完整回复：模型一次返回、工具循环在浏览器里
跑完，服务端只做 `/api/ai/chat` 转发。它无法回答四个工程问题：

1. **生成中能不能停？** 不能。用户只能等一次最长 120 s 的请求结束；
   刷新页面则对话全丢。
2. **运行中能不能补充？** 不能。输入框在 busy 时被禁用，用户要么等、
   要么关掉页面。
3. **复杂请求能不能先看方案？** 不能。模型直接开始调工具，用户看到的是
   一串已经发生的提案，而不是"准备做什么"。
4. **谁对结果负责？** 没有独立复核。做与审是同一次上下文，模型很容易
   自己给自己判"通过"。

本 ADR 把 AI 面板升级成**会话运行时**：有 turn/step、可停止、有队列、
有计划审批、有三个角色（planner / modeler / reviewer），并把会话与事件
落到服务端。用户裁决：角色只保留这三个；loads / solver / checker 不单独
成角色——它们并入 modeler 的工具调用与 reviewer 的只读复核。

## 决策

### D1 turn / step 与流式协议

- 一个 **turn** = 用户的一次指令（或队列里的一条 followup）；
- 一个 turn 里可以有多个 **step**：每次"模型 → 工具 → 再模型"是一次 step；
- 一次 step = 一次 `POST /api/ai/chat/stream`。服务端把 provider 请求改成
  `stream: true`（OpenAI 兼容 SSE），解析 `delta` 与分片的 `tool_calls`，
  以 **NDJSON** 逐行转发：

  | 事件 | 载荷 | 含义 |
  |---|---|---|
  | `start` | `sessionId? role? model at` | 这一步开始（HTTP 头已发出） |
  | `delta` | `text` | 正文增量 |
  | `tool_call` | `index id name arguments` | 本步聚合完成的工具调用 |
  | `step_end` | `finishReason usage?` | 本步聚合结束 |
  | `done` | `message finishReason usage?` | 与非流式接口同形的完整回复 |
  | `error` | `error aborted?` | 失败 / 被停止 |

- `tool_calls` 的 `arguments` 会被供应商切成多片、`name` 可能只在第一片出现；
  聚合规则钉在 `packages/bio-plugin-ai/src/stream.ts`（按 `index` 建槽、逐片拼接、
  缺 id 补确定占位、缺参数补 `{}`），并有单元测试。
- 服务端保留 `POST /api/ai/chat`（非流式兼容）：旧客户端、脚本与"只想拿一次
  完整回复"的调用方不受影响。**新面板默认走流式**，停止/队列依赖它。

**为什么服务端不执行工具循环。** 工具分处浏览器（选择集、画布）与 Node
（文档、求解、导出），唯一同时看得见两边的是浏览器里的 AI 面板。服务端只
负责"模型 ↔ 浏览器"的流式转发与密钥隔离；step 循环、停止、队列、计划都在
客户端编排（D2–D6）。这也保持了 ADR-0016 的边界：模型是调用方，不是服务。

### D2 停止语义

`AbortController` 是唯一入口，三层同时收口：

| 层 | 行为 |
|---|---|
| 浏览器 | abort 当前 fetch；`agent` 在每个 step 之前、模型返回之后、每个工具调用之后检查 signal，**不再发起新 step** |
| 服务端 | `response` close / `POST /api/ai/session/:id/stop` → abort provider；把在途 step 记 `step_finished{aborted:true}`，会话不会永远 running |
| 界面 | 发送按钮变「停止」；停止后立即恢复「发送」，输入框**全程可用** |

刻意的取舍：

- **在途只读工具的结果丢弃并标 `cancelled`**：它不是用户要的答案；继续显示
  会让人误以为"停止前它算完了"。
- **已执行的写操作不回滚**：它们已经进了文档历史（可撤销），回滚会违反
  "写操作必须与用户确认一致"的契约。界面标注
  **"已停止；此前 N 项修改已生效"**，N 来自本轮成功写工具事件数。
- 状态探测（`/api/ai/status`）期间点停止会**作废本次发送**（`sendToken`），
  不会在停止后又悄悄起一个 turn。

**刷新 / 关闭页面 = 硬中断。** 面板把 `sessionId` 存 localStorage；刷新后
`GET /api/ai/session/:id` 恢复消息与计划。服务端没有在途流、但上次 turn
仍是 `running` → 快照标 `interrupted:true`，界面显示"上次 turn 被中断"。
为了这条能成立：卸载时**只 abort 本地请求、不发服务端 stop**（stop 会把
turn 标成 stopped，反而让"被中断"消失）。

### D3 指令队列：steer / followup

| 模式 | 行为 |
|---|---|
| `followup`（默认） | 当前 turn **结束后**作为新 turn 自动发送；可在队列里改成"结束丢弃"（删除） |
| `steer` | 在**下一个 step 边界**注入一条 user 消息，带"（用户中途补充）"标记 |

- 队列条目 `{ id, content, mode, createdAt }`；界面可编辑内容、切换模式、
  置顶、删除；摘要固定一句话："排队 N 条（X 条下步注入 / Y 条结束后发送）"。
- 队列是纯数据（`client/queue.js`）：`takeSteers()` 只在 step 边界取走全部
  steer；`shiftFollowup()` 只在 turn 结束取一条。
- **控制命令**（停止 / 取消 / 别做了 / stop…）整句匹配后**直接 interrupt，
  不入队**：排队会让人以为"点了没反应"。
- 所有入队、模式变化、注入事件都进 session 事件日志（`queue_changed` /
  `steer_injected`）。

### D4 会话与事件日志

HTTP 面（demo 服务端）：

| 端点 | 用途 |
|---|---|
| `POST /api/ai/session` | 创建 / 按 id 恢复会话 |
| `GET /api/ai/session/:id` | 快照（消息、计划、任务状态、最近事件、游标、interrupted） |
| `GET /api/ai/session/:id/events?after=` | 事件回放（`seq > after`） |
| `POST /api/ai/session/:id/events` | 客户端追加事件（运行时同步工具/计划/邮箱） |
| `POST /api/ai/session/:id/messages` | 同步消息快照（刷新恢复用） |
| `POST /api/ai/session/:id/model` | 保存 / 清除会话级模型与思考强度（`selection:null` = 跟随设置） |
| `POST /api/ai/session/:id/stop` | 停止（abort 在途 provider；计划 halted） |
| `POST /api/ai/session/:id/plan` | `propose` / `approve` / `return` / `resume` |

事件 append-only，`seq` 由服务端单调分配，类型：

```
turn_started  step_started  assistant_delta  tool_called  tool_result
step_finished turn_finished turn_stopped     plan_proposed plan_approved
plan_returned task_changed  subagent_message  queue_changed steer_injected
review_verdict session_note
```

- **落盘**：`DATA_DIR/ai-sessions/<id>.json`，临时文件 + `rename()` 原子写；
  内存先行、磁盘异步串行。重启后可读。
- **上限**：每个会话事件序列化后 **2 MB**。超出从最旧裁剪并记录
  `trimmedThrough`；回放请求早于边界时返回 `truncated:true`——缺失就明说，
  不把"没记录"当成"没发生"。消息快照与当前计划不参与裁剪（恢复界面的
  最小状态）。
- `assistant_delta` **按 step 合并**（不是逐 token）：2 MB 上限下逐 token
  会把一次长回答的日志吃满，而回放只需要知道"这一步说了什么"。
- 责任划分：服务端写引擎事件（`turn_started / step_started / assistant_delta /
  step_finished`）；客户端写工具、队列、计划、任务、邮箱与 turn 收尾事件。

### D5 计划模式与审批

**先审批、后执行**：计划在用户批准之前**不执行任何写入**（planner 只拿只读
工具，物理上也没有写工具可调）。

```ts
type Plan = {
  goal: string
  assumptions: string[]
  risks: string[]
  tasks: {
    id: string
    title: string
    objective: string
    dependsOn: string[]
    assignee: 'planner' | 'modeler' | 'reviewer'
    tools: string[]
    writes: boolean
    acceptance: string[]
  }[]
  budget: { maxSteps: number; maxMinutes: number }
}
```

- 计划由 planner 产出；**服务端校验是权威**（`examples/bio-demo-web/src/ai-plan.ts`），
  客户端预校验只用于编辑时即时反馈。校验规则：
  - 依赖必须存在、无环（Kahn）；
  - 工具必须存在（客户端交出实际工具表 `[{name, impact}]`）；
  - **写任务必须有非空 acceptance**（否则"做完了"不可判定）；
  - planner / reviewer 不能有写任务，工具只能是 `read`；
  - 预算必须是正整数。
  所有校验函数对畸形输入**报问题并继续**，不抛 TypeError。
- 面板可编辑任务/依赖/指派/工具白名单/验收；**批准 / 退回（必填原因）**；
  退回后计划保持 `returned`，可编辑再提交。计划复核由 reviewer 独立完成，
  结论显示在计划面板（`reviewer 复核：pass / needs_revision / reject`）。
- **执行器**（`client/runtime.js`，DAG 调度器在 `client/plan.js`）：
  - 依赖满足才跑；任务状态 `pending → running → done | failed | blocked | cancelled`；
  - **写任务串行 + 文档锁语义**：任何任务在跑时都不启动写任务，写任务在跑时
    不启动任何其它任务；
  - **只读任务最多 2 路并发**（`MAX_CONCURRENT_READS = 2`；单测验证两个无依赖
    只读任务会同时发起）；
  - 失败自动重试 **1 次**；仍失败 → 计划 `paused` 并汇报（**不静默改计划**）；
  - 预算超限 → 暂停（在跑任务先收尾，不拦腰砍断）；
  - 停止 → 计划 `halted`；未启动任务保持 `pending`；运行中任务回到
    `pending`，可显式 `resume` 继续；
  - 完成 → reviewer 复核结果；`needs_revision` 生成 **修复任务交 modeler**，
    最多 2 轮；超限 → 计划 `escalated` 并汇报用户。`reject` 立即升级。

### D6 三角色协作

| 角色 | 工具白名单 | 职责 | 不能做什么 |
|---|---|---|---|
| `planner` | 只读 | 查文档/规范/结果，产出或修订计划 | 写模型、执行任务 |
| `modeler` | 全部（含写） | 按计划任务执行；写入前过锁与提案确认 | 改计划、替 reviewer 下结论 |
| `reviewer` | 只读 | 独立复核计划与结果，输出 `verdict + findings` | 修改模型、修复、**审自己的实现** |

- 每个角色 = **独立系统提示 + 工具白名单 + 独立 step 循环**；复用同一条
  stream/session 通道，事件带 `role`。工具白名单是物理隔离（`createRoleTools`
  对 planner/reviewer 只暴露 `impact === 'read'` 的函数，越权调用直接拒绝）。
- reviewer 只审 **modeler 的任务**；修复任务也只派给 modeler，因此"审自己"
  在调度上不会发生。
- 角色之间通过 session 邮箱事件 `subagent_message` 通信；**队长（主会话）
  唯一对用户回复**，并负责汇总计划、任务、复核结论。
- 用户可随时打断：停止后计划面板提供「继续 / 修改计划 / 退出协作」。
- reviewer 的原始 JSON **不倾倒进对话区**：计划面板显示计划、复核行显示
  verdict/findings，避免用户读协议。

### D7 与 DSH 语义的对应

| DSH | 本实现 |
|---|---|
| turn | 一次用户指令 / 一条 followup |
| step | 一次模型调用（含工具往返） |
| `followup` | 队列默认模式；turn 结束自动发下一条 |
| `steer` | 队列 `steer` 模式；step 边界注入 user 消息 |
| 计划先审批 | `propose → approve/return`；批准前不写 |
| 子代理 | 三个角色独立循环 + 邮箱事件；队长汇总 |

### D8 假 provider 的边界

`AI_PROVIDER=fake` + `AI_FAKE_SCRIPT=<json>` 提供**脚本化响应**：按 role /
最后一条 user 消息匹配规则，步骤按请求顺序消费，支持延迟、逐字分片、
`neverEnd`（取消测试）与 `error`（失败暂停测试）。

- 只有环境变量能开启；配置 schema 的 provider 下拉框**没有 fake**，生产配置
  无法选中；
- 不接触密钥、不发网络请求；脚本路径只从 `AI_FAKE_SCRIPT` 读；
- 这是**测试/演示夹具**，不是第二套 provider 实现；真实 provider 的流式解析
  另有单测（`stream.test.ts`），不依赖 fake。

## 后果与边界

- **单进程内存 + 文件**：会话状态不跨进程共享（本阶段不做多端实时同步/数据库）。
  两个浏览器窗口各自有运行时，服务端只共享 append-only 事件；同一会话的
  并发写没有分布式锁。
- **token 不精确计费**：`usage` 原样透传（供应商给才有），不做预算折算；
  计划预算是 **step 数 / 分钟**，不是 token。
- **事件不是完整审计**：正文按 step 合并、2 MB 裁剪；工具参数/结果在
  `tool_called/tool_result` 里保留，但更长证据（预览、JSON 大字段）仍以会话
  快照/文档历史为准。
- **计划 JSON 依赖模型遵守契约**：解析失败会明确报错并留在计划模式，不会
  用半个计划去执行；但"模型写出语义正确、结构合法的坏计划"仍需 reviewer
  与用户裁决兜底。
- **只读并发 2 路是上限，不是保证**：当前任务粒度是一个模型 turn；调度器
  会同时启动最多 2 个无依赖只读任务，实际并发取决于 provider 与工具延迟。
- **停止不保证零延迟**：网络分片可能已经到达浏览器，界面允许一小段缓冲
  delta 排空；断言口径是"稳定后 1.2 s 内不再增长"（见 p120 验收）。
- 未做：工作流脚本、多端实时同步、角色自定义/插件化、工具级精确计费。

## 附录 A：真实 provider 兼容性（2026-11-27 实测，DeepSeek `deepseek-flash`）

真实模型验证（脚本 `docs/ui-mockups/real/p124-real-*.mjs`，报告
[`docs/p10-real-provider-validation.md`](../archive/deliveries/p10-real-provider-validation.md)）确认
D1–D7 的协议与状态机成立，同时暴露了四条只有真实模型才会出现的兼容性问题。
本附录把它们钉成实现约束；与正文冲突时，以本附录为准。

### A1 工具名的双轨制

| 场景 | 用的名字 | 例子 |
|---|---|---|
| 工具表 / 界面 / 计划校验 / 审计 | **真实名** | `struct.get_document` |
| 发给模型的 function schema / 模型返回的 `tool_calls` / 模型写计划时 | **模型侧名**（非法字符换 `_`） | `struct_get_document` |

- 供应商对 function 名有硬约束 `^[a-zA-Z0-9_-]+$`；带点号会被**直接 400**
  （实测：`Invalid 'tools[0].function.name' ...`）。所以 schema 侧必须规范化，
  工具执行前再反解（`agent.js`）。
- **计划 JSON 的 `tools` 必须按真实名存取**：真实 planner 会照抄它看到的
  模型侧名。客户端 `plan.js` 与服务端 `ai-plan.ts` **都要**做反解——客户端负责
  面板与预校验，服务端是审批权威，不能假设输入已经规范化过。
- 未识别的名字保持原样并报 `task-tool-unknown`（不猜）。

### A2 planner / reviewer 的 JSON 模式

`AiService.chatStream` 对 **role ∈ {planner, reviewer}** 的请求加
`response_format: { type: "json_object" }`（`jsonModeForRole`）。这两个角色的
整段输出就是计划 / verdict 协议，结构正确性是硬要求；modeler 与队长要保持
自然语言，不能开。

- 实测 DeepSeek 可与 `tools` 同时使用（先 `tool_calls`、后 JSON）。
- 这是对 D5「解析失败明确报错」的加固，不替代解析容错：围栏 / 前后散文 /
  `PASS` / `needs-revision` 等写法仍要能解析。
- **兼容性边界**：该字段要求供应商支持 OpenAI 的 JSON 模式；不支持时会 400，
  本阶段不做静默降级（降级会让"到底用没用 JSON 模式"不可解释）。换供应商
  必须显式验证。

### A3 角色与计划任务边界

- **planner 不能执行任务**：executor 给 planner 的系统提示是"产出计划 JSON"，
  拿它跑普通任务只会得到另一份计划并被记为 `done`（静默假成功）。校验报
  `task-planner-not-executable`，要求改派 modeler；提示词进一步要求
  `tasks 只派给 modeler`（reviewer 的独立复核由执行器在计划完成后自动发起，
  不需要单列）。
- **`task.tools` 是提示，不是执行白名单**：modeler 拿全部工具，写任务漏列写工具
  仍可能完成，反之亦然。服务端只校验"工具存在 / 只读角色不列写工具"，不强制
  写任务必须列写工具（否则会挡下"列错但能跑"的计划）。
- **结果复核必须拿到验收标准**：reviewer 只看任务标题无法判定"什么算做完"；
  `buildResultReviewUserMessage` 现在逐条给 `目标 / 验收 / 执行说明`，并要求
  证据来自它自己调用的只读工具。

### A4 队列与停止的真实延迟

- 真实模型的 step 只有 1–2 个，steer 常常等不到"下一个 step 边界"。**turn 结束时
  剩余的 steer 升格为新 turn**（标记"中途补充，上一轮已结束"），不再留在队列里
  静默丢弃；停止（stopped）时除外。
- 停止语义不变：在途只读结果丢弃、已执行写不回滚、1.2 s 内不再增长（p120 口径）。
- reviewer 的 verdict 做**整串归一化**（`PASS` / `passed` / `通过` / `needs-revision` /
  `需修改` / `REJECT` 等）；散文仍然不可判定。pass / needs_revision / reject 三态
  不变；`needs_revision` 无 findings 仍是错误。

### A5 真实模型的随机性是边界，不是缺陷

同一份计划，reviewer 一次 `pass`、一次 `needs_revision` 都是实测结果。因此：

- p120（fake）与单测负责**确定性地**钉住回路（needs_revision → 修复 → 通过、
  失败暂停、预算、停止）；
- p124（真实）只证明"真实模型能走通"，并把每次的 verdict / findings 原样记录；
- 计划复核结论仍只是参考，**不阻塞用户批准**（D5 不变）；`needs_revision` 也不
  自动改计划，修复任务只由结果复核回路生成。

### A6 提示词分层（P7.5 补记）

P10 的通用系统提示只回答“怎么调用工具、怎么提案”，没有结构文档对象模型。
P7.5 起系统提示按 ADR-0043 D7 分层组装：

```
DEFAULT_SYSTEM_PROMPT（通用规则）
  + STRUCT_DOMAIN_PROMPT（client/prompts/struct-domain.js）
  + 角色提示（planner / modeler / reviewer，仍在 roles.js）
  + 【动态上下文】（buildDynamicContext）
```

- 三个角色的 turn 都经过 `buildStructSystemPrompt`，领域段不会某个角色漏掉；
- 动态上下文由运行时 `getContext` 在每次模型调用前现取，工具目录按**角色过滤后的
  工具表**渲染（planner / reviewer 只看到只读工具），不把工具清单写死进静态文本；
- 写工具在客户端参数校验之后才进入提案（ADR-0043 D5）；空参调用不会生成确认卡。

---

## 后续变更（2026-12-27）：会话按工作区落在项目目录

原先“客户端把 sessionId 存 localStorage、服务端集中写 `DATA_DIR/ai-sessions`”的
存储方式已被项目内存储取代。当前会话指针写在
`<项目>/.bio/ai-current/<profileId>.json`，会话写在
`<项目>/.bio/ai-sessions/`，图片写在 `<项目>/.bio/ai-images/`；夹具工作区与
没有工作区时落到 `DATA_DIR/ai-scopes/`。客户端不再把 sessionId 写入
localStorage，旧 `bio.ai.session.*` 键在挂载时清理；旧集中存储不迁移，启动时
移除。切换工作区会停止旧 turn、清运行态并从新项目的指针恢复；切换期间旧
turn 的工具调用会被拒绝。命令历史仍按 profile 存在
`bio-ai.command-history.v1.<profileId>`。

## 后续变更（2027-01-02）：会话级模型与思考强度

输入框脚注的模型标签改为 DSH 对齐的选择按钮（`client/model-selector.js`）：
根菜单进入「模型 / 思考强度」两个下钻页，模型超过 4 个时支持搜索。选择写入
会话快照的 `modelSelection`，形状为 `{provider, model, reasoningEffort?}`；
`null`（或字段缺失的旧会话）表示跟随设置页默认值。服务端在写入时按当前
provider 的 `/models` 目录校验模型与强度（422 拒绝非法选择），`/api/ai/chat`
与 `/api/ai/chat/stream` 在请求开始时解析会话覆盖并传给 `AiService`；旧的
provider 覆盖在设置页切换服务商后自动失效。`/models` 目录做进程内缓存，设置、
凭据或 profile 变化后失效。provider 本身不在选择器里切换——当前配置仍只有
一套凭据，多 provider 分组需要另行设计凭据存储。

内置供应商同时参考 DSH 安装目录扩展为 DeepSeek、Kimi、通义千问、智谱、
MiniMax、小米、蚂蚁百灵、OpenAI、Anthropic、Google Gemini（外加 custom）。
全部使用 OpenAI 兼容的 `/chat/completions`；Anthropic 与 Google 走官方
OpenAI 兼容层，其中 Anthropic 兼容层忽略 `reasoning_effort`，所以 Claude
条目不带强度档位。每个内置供应商带一份精选模型清单（`/models` 失败时的
兜底与元数据补齐），`/api/ai/verify` 仍只做真实连接测试，不把“有内置清单”
当成“密钥有效”。

自定义模型允许指向私网 / 本机地址：公网主机只接受 https，私网 / 本机可使用
https 或 http。设置页保存私网地址前必须由用户确认，`/api/settings/update`
对未确认请求返回 409 `ai-private-network-confirmation-required`；确认后运行时
允许已保存的私网地址。链路本地、组播、保留地址与云元数据 IP / 主机名始终
拒绝，不因确认而放行。这样局域网私有模型不再依赖管理员环境开关，同时保留
对云元数据与公网明文的防护。
