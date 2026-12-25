# P273：AI 上下文对齐 DSH、自动应用与安全边界、按对象类型的结果摘要

状态：**已实现并通过真机验收**（2026-11-30）。
关联：[ADR-0039](../../adr/0039-ai-session-runtime-and-roles.md)（会话/计划/角色）、
[ADR-0016](../../adr/0016-llm-as-caller.md)（模型是调用方，不是层）、
[P265](p265-ai-input.md)（输入框与斜杠命令）、`docs/ui-mockups/real/p235-acceptance.mjs`（dock 装配）。

参考实现（只读，不修改）：`/home/zhuoju36/deepseek-harness/` 的
`packages/compaction/*`、`packages/context/*`、`packages/core/system-prompt`、
`packages/core/session`。

## 1. 需求与落点

| 需求 | 落点 |
|---|---|
| 会话上下文注入/管理对齐 DSH：system + 历史 + 工具结果结构、历史预算/裁剪、工具结果截断、动态上下文刷新、不把原始大 JSON 塞历史 | `client/context-budget.js`、`client/agent.js`、`client/runtime.js`、`client/prompts/struct-domain.js` |
| 不渲染逐个工具卡/工具事件（保留“处理中”） | `client/panel.js`：`tool` 事件只更新状态条，不建 DOM；删除 `.bio-ai-tool` 样式 |
| 写工具自动应用，不再生成提案/确认卡 | `client/agent.js`（`invokeWrite`）、`client/document-policy.js`；删除 `proposal.js` 与面板提案卡 |
| 安全边界：只改文档层、可 undo；拒绝 export/导入/删除文档/不可恢复/非文档操作；每次写一条 undo | `client/document-policy.js` + `client/runtime.js` 的 undo 深度对账 |
| 轮末只显示按对象类型统计的数量（轮前/轮后 diff） | `client/document.js` + `runtime.js` 的 `turn_summary` + `panel.js` 摘要行 |
| 保留 `/plan` 等斜杠命令；计划模式不再作为写入门禁 | `/plan` 保留；计划改为**只读计划**，批准后执行时写操作与对话一样自动应用 |
| 会话按 profile 隔离 | `client/session-client.js`、`client/panel.js`、`examples/bio-demo-web/src/ai-sessions.ts`、`server.ts` |

## 2. 与 DSH 的对齐

### 2.1 结构：system + 历史 + 工具结果

DSH 每一步都用 **system prompt（有序段）+ 会话历史 + 工具结果** 组装请求
（`packages/core/system-prompt` 的 section/order 装配、`packages/core/session` 的
事件回放）。BiO 侧保持同一结构：

```
system（静态规则 + 领域段 + 角色段 + 【历史压缩】 + 【动态上下文】）
历史（user / assistant-with-tool_calls / tool，成对保留）
当前 user
```

- `state.messages` **保留完整历史**（含工具的 assistant/tool 配对），
  每次模型调用只发**裁剪后的请求副本**（`agent.js` 的 `refreshPrompt`）。
  这样 turn 结束的 `result.messages` 仍是完整历史，会话快照和下一轮上下文
  不会因为一次预算裁剪而丢轮次。
- 工具结果回给模型的是规范值 `{ok, result}`（不是人话），且先过预算
  （见 2.3）。

### 2.2 历史预算与压缩

DSH 的 `compaction-basic` 以 token 压力触发，用一次额外的模型调用把旧历史
**摘要**成一段（`thresholdRatio` / `retainRatio`，默认真实栈保留最近 16%）；
BiO 侧用确定性的字符预算：

- 预算：`HISTORY_BUDGET = { maxChars: 24000, minRecentTurns: 2 }`
  （约 6k token 的粗估；按 4 字符/token）；
- 裁剪单位是**轮**（一条 user 到下一个 user 之前），永不拆
  assistant `tool_calls` 与 `tool` 消息；
- 被省略的轮次在 system 里留一句
  `【历史压缩】较早的 N 轮对话已按上下文预算省略（约 X 字符），最近 M 轮逐字保留。
  被省略轮次的用户主题：…`；
- 摘要跨 step 保留（第 1 步裁剪后，第 2 步不会因为“没有可丢的”而丢掉摘要）。

### 2.3 工具结果截断

与 DSH `compaction-tool-result-pruner` 同预算：`thresholdChars: 8192`、
`headChars: 4096`、`tailChars: 1024`，按 **Unicode code point** 切，不切半个
代理对。差异在于 BiO 的工具消息是 JSON 契约，直接从中间切会得到语法坏掉的
载荷；因此超预算时返回**仍合法的 JSON**：

```json
{"ok":true,"truncated":true,"originalChars":12606,
 "note":"工具结果超过上下文预算，中间部分已裁剪；不要根据被裁剪的片段猜 id 或数值。",
 "head":"…","tail":"…"}
```

### 2.4 动态上下文刷新

DSH 的 `packages/context/*` 把时间/指令/会话引用等上下文作为**每一步可见**的
durable 内容；BiO 侧在 `agent.js` 的 `buildSystemPrompt({step, droppedTurns,
historyChars, summary})` 里**每步重建 system**：领域提示、profile 能力、当前
文档摘要、选择、锁、可用工具表都重新读取。轮末 diff 与动态上下文使用同一份
`client/document.js` 快照事实，摘要与事实不会两套。

## 3. 自动应用与安全边界

### 3.1 策略表（`client/document-policy.js`）

| 判定 | 行为 |
|---|---|
| `read` | 直接执行 |
| `write`：`cad.*` / `struct.*` 的文档层写 | 直接执行（`confirmed:true` 由策略层注入），计数 `writesApplied` |
| `reject`：导出/导入/存盘/打开/删除文档/工程/环境/undo/redo/select/fit_view/`run_script`/B-rep 会话态/非文档命名空间 | 不执行；返回 `{ok:false, rejected:true, error:"已拒绝…没有修改文档，也没有产生 undo"}` |

- `cad.delete_objects` 是**唯一例外**：通用调用方看到的 `impact=irreversible`
  （要确认），但它走文档 store 的删除事务、`undo` 能恢复；AI 侧按“可 undo 的
  文档写”自动应用，删除数量进轮末摘要。
- 判据是“**能不能一步 undo** + 是不是文档层”，不是工具名听起来危不危险。
  未知/未分类工具一律拒绝（fail closed），新增工具要显式加进命名空间/白名单。

### 3.2 undo 对账

`runtime.js` 在 `tool_started`（写）记录文档 store 的 `history.depth`，在
`tool` 成功后读一次，要求 `depth_after === depth_before + 1`：

- 恰好 +1：`write_audit {ok:true}`；
- 没有 undo / 多出多条：`write_undo_missing`，面板显示错误（安全边界被绕过）。

这不能替代策略层（一个自写内存、不落 store 的工具仍可能成功返回），但能让
“写成功却没有 undo”变成可见失败，而不是静默的历史污染。

### 3.3 为什么取消确认卡是安全的

- 写只发生在文档层，文档 store 的每条写都有 undo；
- 不可恢复操作（导出/导入/删除文档/脚本）在策略层直接拒绝；
- 每次写后对账 undo 深度；
- 模型不能从 `arguments` 放行 `confirmed`：标志只由策略层在判定为 `write`
  之后注入（`WRITE_CONFIRM_OPTION`）。

## 4. 轮末简要结果

`client/document.js` 在轮前/轮后取只读快照（对象 id → kind + 内容 hash、图层
id → 内容 hash、undo 深度），按 id 集合差与 hash 差计算：

```
已创建：点 2、直线 1；已修改：图层 1；已删除：圆 1；可用 undo 撤销。
```

- 顺序：数量降序 + 标签稳定排序（同数量时按中文标签）；
- 图层并入同一句（`图层 1`），不另开统计口径；
- 没有变化：`本轮未修改文档。`（不写摘要行）；
- 不贴工具 JSON、不贴坐标、不贴对象 id；只显示一句
  `.bio-ai-msg.is-summary`。
- 摘要与命令历史：dock 模式下同一条写进命令历史（`AI 已完成：…`），
  P235 的“AI 结果摘要进命令历史”契约保留。

## 5. 会话按 profile 隔离

- 客户端 sessionId：`bio.ai.session.<profileId>`；命令历史：
  `bio-ai.command-history.v1.<profileId>`；
- 服务端会话 id 带 profile 段（`s-arch-scheme-<hex>` / `s-struct-<hex>`），
  记录里持久化 `profileId`，请求带 `?profileId=`；id 与创建时的 profile
  不一致按 **404** 处理（不回显“这是别的专业的会话”）；
- 演示应用的切换专业是**整页重载**（`profile-switch.ts` 的方案 A）：旧面板、
  队列、计划、未读状态随旧页面丢弃；新页面只按当前 profile 建会话、加载工具表；
- 真机验收覆盖：arch 发消息 → 切 struct 历史为空/无 arch 消息/无计划/无队列 →
  发 struct 消息 → 切回 arch 恢复 arch 历史且不显示 struct → 再切 struct 恢复
  struct 历史；两专业 sessionId 不同、工具表不同、system 不注入对方领域段。

## 6. 计划模式

`/plan`、计划面板、审批/退回/恢复/退出、三角色协作都保留。变化只有一条：
**计划不再是写入门禁**。计划模式下的写任务在批准后执行时与对话写入一样
自动应用（每条写仍一条 undo）；planner 仍是只读角色。计划里的“写任务串行”
不变。

## 7. 实现清单

| 文件 | 内容 |
|---|---|
| `client/context-budget.js` **新增** | code point 长度、中段截断、工具结果合法 JSON 包装、按轮裁剪、历史摘要；纯函数 |
| `client/document.js` **新增** | 文档源解析、快照归一化（cad3d/门面/二维）、diff 计数、摘要与动态上下文 brief |
| `client/document-policy.js` **新增** | 读/写/拒绝判定、拒绝文案、`WRITE_CONFIRM_OPTION` |
| `client/agent.js` | 写工具自动应用；每步 `buildSystemPrompt`；`tool_started`；工具结果预算；删除提案/确认/`decide`；`acceptsId` 参数校验（cad3d 的“坐标或点 id”） |
| `client/runtime.js` | turn 前后文档快照与 `turn_summary`；写 undo 对账；完整模型历史 vs 请求裁剪；删除提案状态机；`conversationOf` 仅用于会话快照 |
| `client/panel.js` | 删除提案卡/确认气泡/工具行；`处理中…` 状态；轮末摘要行；动态上下文加文档摘要；profile 隔离的会话与命令历史 |
| `client/session-client.js` | `bio.ai.session.<profileId>`、create body/所有请求带 profile |
| `client/proposal.js` / `client/test/proposal.test.js` | 删除（提案 UI 已不存在） |
| `client/context.js` | `IMPACT_LABELS` 迁入（不再依赖 proposal.js） |
| `client/styles.js` | 删除提案卡/工具行/确认气泡死样式；新增 `.bio-ai-msg.is-summary` |
| `client/test/{context-budget,document,document-policy}.test.js` **新增** | 预算/裁剪/配对、快照/diff/文案、读/写/拒绝矩阵 + profile 隔离 |
| `examples/bio-demo-web/src/ai-sessions.ts` | `profileId` 进 id/记录/快照/落盘；`createSessionId(profileId)`；`isValidProfileId` |
| `examples/bio-demo-web/server.ts` | `POST /api/ai/session` 接收 profileId；会话路由按 `?profileId=` 对账 |

## 8. 验收

命令（仓库根目录，先 `pnpm run build`）：

```bash
pnpm run build
pnpm run typecheck
pnpm run check:styles
pnpm test
node docs/ui-mockups/real/p273-acceptance.mjs
node docs/ui-mockups/real/p235-acceptance.mjs
node docs/ui-mockups/real/p243-acceptance.mjs
node docs/ui-mockups/real/p265-acceptance.mjs
```

| 脚本 | 结果 | 说明 |
|---|---|---|
| `p273` | **PASS 90/90** | 自动应用、无提案/确认/工具卡、只文档层、undo 一条、摘要数量、上下文裁剪、动态刷新、profile 隔离、0 pageerror/console error/dialog |
| `p235` | **PASS 73/73** | dock 装配与命令历史回归；AI 段改为 P273 自动应用契约 |
| `p243` | **PASS 53/53** | 浅色/深色主题 |
| `p265` | **PASS 63/63** | AI 输入框 / 斜杠命令 |
| 全仓测试 | **通过** | `pnpm test`：src + package + client + demo 测试全绿（0 fail） |

日志：`docs/ui-mockups/real/p273-verify-log.txt`、`p235-verify-log.txt`、
`p243-verify-log.txt`、`p265-verify-log.txt`。

## 9. 与 DSH 的差异 / 限制（如实）

1. **没有 token meter。** DSH 按真实 token 压力触发 compaction，还能按
   provider/model 配不同阈值；BiO 用字符预算（24000 字符 ≈ 6k token）做确定性
   近似，不读模型上下文窗口。
2. **没有 LLM 摘要。** DSH 用一次额外模型调用把旧历史压缩成摘要；BiO 用
   “被省略轮次的用户主题”确定性摘要，不烧额度、可复现，但信息量更低。
3. **没有 `/compact`、图片 offload、上下文溢出重试。** 这些是 DSH 的独立能力；
   BiO 本轮只做“每次请求前裁剪 + 截断”。
4. **动态上下文放在 system 里，而不是 durable user-role context 事件。**
   DSH 的 context 插件把上下文写进会话历史（可重放、可压缩）；BiO 每步重建
   system，因此它不会出现在会话快照/回放里。行为上每步可见，但不可审计
   “某一轮看到的上下文原文”。
5. **会话存储更简单。** DSH 是类型化 session 事件日志（v3 格式、检查点、
   压缩 shadow 价格）；BiO 的 demo 服务是 JSON 快照 + append-only 事件、
   2 MB 裁剪。profile 隔离靠“id 带 profile + 存储键 + 路由对账”，不是完整
   多租户会话管理。
6. **工具结果截断是 JSON 包装而非原始文本切片。** 好处是模型拿到的仍是合法
   JSON；代价是“头/尾”在字段里，不能像 DSH 那样让中间标记与原始文本逐字对齐。
7. **undo 对账是事后检查。** 它能发现“写成功但没有 undo”，不能在工具内部
   阻止绕过 store 的写；策略层对未知工具 fail closed 才是主要闸门。
8. **`cad.delete_objects` 的 impact 仍是 `irreversible`。** 我们没改 cad3d 的
   通用契约（别的调用方仍要确认），只在 AI 策略层把它当“可 undo 的文档写”。
   如果将来文档 store 的删除不再可 undo，必须同步移出白名单。
9. **一次 turn 多条写 = 多条 undo。** 摘要提示“可用 undo 撤销”，但一次 undo
   只回退最后一条；需要整轮回退时得连续 undo。验收里的“undo 一条”用的是
   单写轮（建圆/删圆）。
10. **计划模式仍是“先批准后执行”**；“不再作为写入门禁”指批准后写任务自动
    应用，而不是取消计划审批本身。
