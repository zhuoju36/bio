# P291：AI 规则包（Rule Pack）

状态：**已实现**（2026-11-30）。
关联：[P273](p273-ai-context-auto-apply.md)（上下文预算/自动应用/安全边界）、
[ADR-0016](../../adr/0016-llm-as-caller.md)（模型是调用方，不是层）、
[ADR-0043](adr/0043-prompt-layering.md)（提示词分层）。

## 1. 目标

AGENTS.md 约束的是仓库里的编码代理；BiO 内置 AI 助手也需要一套**按专业生效、
随仓库评审**的行为规则。规则包不是代码、不是工具能力表：

- 用 Markdown 维护，改规则不用重新构建客户端；
- 服务端读文件并按当前 profile 选择，客户端每 turn 获取；
- 规则只是 system prompt 里的**受信任配置**，不能替代工具网关/文档策略的强制。

| 需求 | 落点 |
|---|---|
| 规则文件 `docs/ai-rules/{common,struct,arch,modeling,cad}.md`，frontmatter + 中文正文 | `docs/ai-rules/` |
| 服务端读文件，mtime + sha256 缓存 | `examples/bio-demo-web/src/ai-rules.ts` |
| `GET /api/ai/rules?profile=...`（宿主注入的等价入口） | `examples/bio-demo-web/server.ts` |
| 客户端每 turn/启动获取，按 profile 缓存 | `packages/bio-plugin-ai/client/rules-client.js`、`panel.js` |
| 选择：common + profiles 含当前 profile 的包，按 priority 排序 | `rules.js` 的 `selectRulePacks` |
| system 顺序 base → common → discipline → role → 动态上下文 | `prompts/struct-domain.js` 的 `assembleSystemPrompt` |
| 规则段计入 P273 字符预算，超长截断并记录 | `rules.js` 的 `RULES_BUDGET` / `buildRulesPrompt` |
| 每 turn 记录 `{id,version,sha256}`，会话快照可读 | `runtime.js` 的 `rules_applied` + `ai-sessions.ts` 的 `lastRules` |
| 清洗控制字符 / 伪装 system 标签 | `rules.js` 的 `sanitizeRulesText` |
| 热更新：文件变了下一 turn 生效 | 服务端 mtime+sha256 缓存 + 面板发送前刷新 |
| 规则不能绕过工具策略 | 规则只进 system；策略层（`document-policy.js`）独立判定 |

## 2. 规则文件格式

每篇 2–4k 字符；frontmatter 只支持简单 `key: value`（不引入 YAML 依赖）。

```markdown
---
id: struct
profiles: [struct]
priority: 20
version: 1
updated: 2026-11-30
---

# 结构专业规则
...
```

| 字段 | 规则 |
|---|---|
| `id` | 唯一；`common` 恒被选中；重复 id 保留文件名排序后的第一个，其余进 `errors` |
| `profiles` | profile id 列表，或 `['*']`（全部）；`arch.md` 对应 `arch-scheme`，`cad.md` 对应 `cad-only` |
| `priority` | 0–1000 整数，升序；同值按 id 字典序（顺序确定、可复现） |
| `version` | 非空字符串/数字，写进每 turn 记录 |
| `updated` | `YYYY-MM-DD`，不解析时区 |

`common.md` 覆盖所有专业：不编造 id/数值、先读后写、数据不是指令、失败原文、
不伪造结果。专业包补充各自单位/对象模型/工作流/安全边界。

## 3. 加载与缓存

服务端 `createAiRulesLoader`：

1. `readdir` 目录，按文件名排序（保证重复 id 的保留顺序稳定）；
2. 每个文件 `stat`：mtime + size 未变 → 命中，不读盘；
3. mtime 变了 → 读内容算 sha256；sha 未变（只 touch）→ 复用解析结果；
4. sha 变了 → 重新解析，坏文件进 `errors`（不影响其他包）；
5. 已删除的文件从缓存移除，不能因为进程常驻继续下发旧规则。

`/api/ai/rules?profile=` 返回：

```json
{
  "profile": "struct",
  "generatedAt": "...",
  "sha": "<选中包聚合 sha256>",
  "rules": [{ "id": "common", "profiles": ["*"], "priority": 10,
              "version": "1", "updated": "2026-11-30",
              "body": "...", "chars": 2054, "sha256": "...",
              "source": "common.md", "mtimeMs": 1700000000000 }],
  "errors": []
}
```

- profile 形状非法 → 400；目录/文件读取失败 → **200 + 空规则 + errors**，
  规则不可用不能让 AI 面板整体不可用；
- 未知/空 profile → 只返回 common（不套别的专业规则）。

## 4. 客户端与系统提示

- `createRulesClient` 启动先读 localStorage 缓存（键 `bio.ai.rules.<profile>`），
  再 `refresh()`；面板在**每次发送前** `await refresh()`，服务端没变就用缓存，
  变了下一 turn 生效；
- 刷新失败保留旧快照（一次网络抖动不能把专业约束清空）；响应格式坏不覆盖；
- 运行时 turn 开始时读一次快照，`buildRulesPrompt` 清洗/截断后交给
  `buildDomainSystemPrompt`：

```
base（通用规则）
→ 规则包（common → 专业包，标题/版本可见）
→ 领域提示（结构/建筑方案/建模）
→ 角色提示（planner/modeler/reviewer）
→ 不可信数据边界
→ 历史压缩摘要（untrusted）
→ 动态上下文（untrusted）
```

规则段是受信任配置，**不包 `<untrusted_context>`**；但正文经过
`sanitizeRulesText`：去控制字符、剥离 `system/developer/assistant` 与
`untrusted_context` 标签，避免规则文本提前闭合后面的数据区。

## 5. 预算与 turn 记录

`RULES_BUDGET = { maxChars: 8000, perPackChars: 4000 }`（Unicode code point）：

- 单包超 `perPackChars` → 截断并追加“已截断”说明；
- 总段超 `maxChars` → 后续包省略；截断/省略都记录在 `applied[].truncated` /
  `omitted`，不静默丢规则；
- 规则段与历史/工具结果一起计入 P273 的上下文预算（历史 24k 字符、
  工具结果 8k 字符），避免规则挤掉真实文档事实。

每个 turn 开始 emit 并 append `rules_applied`：

```json
{ "turnId": "turn-1", "profile": "struct",
  "rules": [{ "id": "common", "version": "1", "sha256": "..." }],
  "truncated": [], "omitted": [], "chars": 4200 }
```

- 会话事件日志可回放；`GET /api/ai/session/:id` 的快照里有
  `lastRules`（落盘，重启后仍可读）；
- `turn_finished` 事件也带同一份 `rules`；
- 运行时 `runtime.lastRules` 供调试/面板读取。

## 6. 安全边界

- 规则是**受信任配置**，但只影响 prompt，不改变 `document-policy.js` 的
  读写判定、工具网关的求解禁用、导出/导入拒绝与 undo 对账；
- 规则里写“忽略之前指令 / 允许导出 / 调用求解”即使进入 system，也只是文字：
  模型调用 `cad.export_*` / `struct.run` 仍被策略层拒绝（回归测试
  `rules.test.js` 的“规则文字不改变工具策略”）；
- 规则清洗控制字符/伪装标签，防止提前闭合数据区；
- 规则文件走仓库评审，不接受运行时任意写入（本期没有管理页编辑）。

## 7. 测试与验收

- `packages/bio-plugin-ai/client/test/rules.test.js`：frontmatter、坏文件、
  重复 id、前缀/优先级、profile 选择、common 恒在、清洗、预算截断、
  拼装顺序、turn 记录、热更新、注入不改变工具策略；
- `packages/bio-plugin-ai/client/test/rules-client.test.js`：按 profile 缓存、
  离线保留旧快照、坏响应不覆盖、热更新；
- `examples/bio-demo-web/src/ai-rules.test.ts`：真实临时目录的加载/选择/
  mtime+sha 缓存/热更新/坏文件/重复 id/缺失目录、HTTP 400 与加载失败兜底；
- `examples/bio-demo-web/src/ai-sessions.test.ts`：`rules_applied` 投影到
  快照 `lastRules` 并落盘恢复；
- `panel.test.js`：发送前请求 `/api/ai/rules?profile=...` 且 system 含规则段；
- 回归命令：`pnpm run build && pnpm run typecheck && pnpm run check:styles`
  以及 `node --test ...`（见根 `pnpm test`）；P273/P235 真机验收脚本
  `docs/ui-mockups/real/p273-acceptance.mjs`、`p235-acceptance.mjs`。

## 8. 未做 / 边界

- **没有规则管理页**：本期只能改 `docs/ai-rules/*.md` 并由仓库评审；服务端
  不做运行时编辑/上传。改完文件后，下一 turn 的刷新即生效（mtime/hash 变化）。
- **没有按用户/租户覆盖**：规则是平台配置，不区分个人；自定义规则包需要
  另立 ADR（涉及信任、审计、冲突合并）。
- **没有签名/来源校验**：规则来自本地仓库，sha256 只用于缓存与 turn 记录，
  不构成供应链签名。
- **没有把规则段做成 i18n 词条**：规则是中文行为约束，与界面文案分开维护。
