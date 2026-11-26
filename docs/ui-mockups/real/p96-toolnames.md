# P96 模型侧工具函数名规范化（修复供应商 400）

分支 `feat-ai-toolnames`，基线 `main@30b0e46`，验收端口 **5178**（假模型 **5177**）。
真机脚本 `p96-acceptance.mjs` 自起演示服务（隔离数据 `/tmp/p96-data`、工作区
`/tmp/p96-workspace`）与本地 OpenAI 兼容假模型，**42 / 42** 通过；日志
`p96-verify-log.txt`，请求体证据 `p96-tools-evidence.json`。

## 1. 问题

工具真实名是 `struct.get_document` / `cad.get_state` 这种带点的规范名。客户端
15 个 CAD 工具、服务端 16 个 struct 工具都直接以真实名注册；`agent.js` 的
`toToolSchema(fn)` 又把 `fn.name` 原样放进 `tools[].function.name`。供应商把
function 名当标识符校验，于是请求在到达模型之前就被拒绝：

```
Invalid 'tools[0].function.name': string does not match pattern.
Expected a string that matches the pattern '^[a-zA-Z0-9_-]+$'.
```

修复目标：**只改发给模型的 function 名**。工具真实名 / 注册表 / 服务端
`/api/tools` / AI 面板显示 / 求解 / 结构都不动；模型返回 `tool_calls` 后映射回
真实名再执行。

## 2. 规范化规则（`client/agent.js`）

| 情况 | 规则 | 例子 |
|---|---|---|
| 非法字符 | 每个字符换一个 `_` | `struct.get_document` → `struct_get_document`；`a..b` → `a__b` |
| 空名 / 非字符串 | 兜底 `tool` | `null` → `tool` |
| 超过 64 位 | 55 位前缀 + `_` + 8 位 FNV-1a 短 hash | 77 位名 → 64 位，同前缀异尾不撞 |
| 撞名 | 追加 `_2`、`_3`…（后缀也算在 64 位内） | 两个真实名都映射到 `a_b` → 第二个 `a_b_2` |
| 本来合法的真实名 | **先原样占位**，不因别人规范化后被改名 | `foo_bar` 保持 `foo_bar` |

- `toModelToolName(realName, used)` 是纯函数：不修改 `used`，同一 `used` +
  同一输入永远同一结果；
- `buildToolNameMap(realNames)` 按工具声明顺序建表（先合法名占位，再规范化
  非法名），同一会话内确定、可复现；`byModel`（模型名→真实名）与
  `modelNameByReal`（真实名→模型名）同源；
- `resolveModelToolName(modelName, mapping)` **先认精确真实名**（兼容旧对话 /
  直接回带点名的供应商），再查映射；都查不到返回 `null`；
- 模型能直接看到的名字仍然只有 function 名；真实名以
  `（canonical: struct.get_document）` 附在工具描述末尾，参数 schema 一个字
  不改。

## 3. 调用链

```
tools.functions()（真实名）
  → buildToolNameMap                // session 内保存映射
  → toToolSchema(fn, modelName)     // 发给模型的 function 名 + canonical 描述
模型 tool_calls[].function.name
  → resolveModelToolName            // 模型名或真实名 → 真实名
  → parseArguments(call)            // 参数解析不变
  → classifyImpact(真实名, declarations)
  → tools.call(真实名) / tools.preview(真实名)
  → onEvent.tool.name / proposal.name / proposal.evidence.tool / confirm.name
     全部是真实名（面板 / 日志可读）
  → tool 消息仍按原 tool_call_id 配对（模型给的名字原样留在 assistant 历史里）
```

- **未知 / 非法名不崩**：回一条可读 tool error（说明非法、给出下划线建议、
  列出可用模型名），并照常 push 一条配对的 `tool` 消息，循环继续；
- **调试日志**：每次会话建立映射时
  `console.debug('[bio-ai] 工具函数名映射（模型名 → 真实名）', …)`；
- **系统提示词**：工具示例改成模型合法名（`struct_query_result` 等），并新增
  一条说明"点号已换下划线、canonical 才是界面真实名"；
- **多轮历史**：面板跨轮只带 user/assistant 正文（既有行为），不重放
  `tool_calls`；同一轮内 assistant 的模型名与 tool 消息靠 `tool_call_id` 配对。

## 4. 测试

单测（`packages/bio-plugin-ai/test/agent.test.js`，**29 个**，+12）：

- `toModelToolName`：点号 / 空格 / 连续非法字符 / 空名 / 超 64 位 / hash 稳定 /
  撞名 `_2`/`_3` / 不修改 `used`；
- `buildToolNameMap` + `resolveModelToolName`：合法名占位、重复名去重、
  sanitized ↔ 真实名双向、真实名兼容、未知返回 `null`；
- schema：所有 `function.name` 匹配 `^[a-zA-Z0-9_-]+$`、≤64、参数不变、
  canonical 只在改名时附加；
- 调用链：模型回 sanitized 名 → 调真实工具、事件用真实名、tool 消息按
  `tool_call_id` 配对；模型回真实名 → 兼容；未知名 → 可读错误且循环继续；
- 提案 / 二次确认：sanitized 名进入 `proposal.name` / `evidence.tool` /
  `preview` / `onConfirm.name`，apply 时才用真实名调工具。

全仓验证（本 worktree 实跑）：

- `pnpm test`：src 2779 / test 289（基线 277 + 12）/ workbench 800 / demo 573，0 fail；
- `pnpm run typecheck`：通过（含 `check-joint-node-wording` 与 21 个 test tsconfig）；
- `pnpm run build`：通过（`tsc -b`）；
- i18n 覆盖率：**64.5%**（1862 / 2885，`node scripts/i18n-coverage.mjs
  --check --threshold=0.645`）。

## 5. 真机 / 假模型证据

假模型对每个请求按供应商规则校验
`tools[i].function.name`（`^[a-zA-Z0-9_-]+$` 且 ≤64），违反即返回与线上一致的
400。脚本先主动复现错误，再走真实面板：

| 步骤 | 结果 |
|---|---|
| 直接发 `struct.get_document` | 400，错误原文与线上逐字一致 |
| 同请求改发 `struct_get_document` | 200 |
| 直接发 `cad.create_line` | 400 |
| struct profile（16 个服务端工具） | 请求里全部合法、无点号；含 `struct_get_document` / `struct_update_member` |
| 模型回 `struct_get_document` | 真工具执行；面板工具行显示 `struct.get_document`，助手文本「4 个构件」 |
| 模型回 `struct_update_member` | 提案卡 → 应用；证据里 `"tool": "struct.update_member"`；B1 截面真的改成 #6 |
| 模型回 `struct_bogus_tool` | tool error「未知工具…可用工具（模型名）…」，循环继续 |
| cad-only profile（15 个客户端工具） | 请求里全部合法、无点号；含 `cad_get_state` / `cad_create_line`；面板仍显示 `cad.get_state` |
| 控制台 | 0 error（故意的 400 与既有 503 除外） |

请求体证据（`p96-tools-evidence.json`，节选）：

```json
{
  "pattern": "^[a-zA-Z0-9_-]+$",
  "structProfile": { "count": 16, "toolNames": ["struct_get_document", "struct_run", "…"], "allLegal": true },
  "cadOnlyProfile": { "count": 15, "toolNames": ["cad_get_state", "cad_create_line", "…"], "allLegal": true }
}
```

截图：

| 文件 | 内容 |
|---|---|
| `p96-01-tool-call-ok.png` | AI 面板一次成功 `struct.get_document` 调用：工具行真实名 + 「只读，未修改模型」+ 助手文本 |
| `p96-02-proposal-real-name.png` | `struct_update_member` 提案卡 + 「查看证据」里的 `"tool": "struct.update_member"` |
| `p96-03-unknown-tool-error.png` | 未知名 tool error 与继续回话 |
| `p96-04-cad-client-name.png` | cad-only 下 `cad.get_state` 调用（客户端工具也规范化） |

## 6. 遗留 / 说明

1. **没有真实 API Key**，未对 DeepSeek / Kimi 真机发请求；假模型按同一
   pattern 严格校验并复现了 400 原文。有 Key 时可直接用同一脚本把 `baseUrl`
   换成真实服务；命名规则一致。
2. **"15 客户端 + 16 服务端"不能在同一请求里同时出现**：P92 之后 `struct`
   profile 不装 CAD，`cad-only` 不装 struct。验收分两段覆盖：struct 的 16 个
   服务端名、cad-only 的 15 个客户端名；两边都断言了 pattern / ≤64 / 无点号。
3. **模型侧看不到真实名**（只有描述里的 canonical）。如果将来要求模型在回复里
   直接说真实名，需要另加约定；当前面板 / 提案 / 证据已经用真实名。
4. **长度上限取 64**（OpenAI 常见值）。若某供应商更短（如 40），需要再缩短
   `MODEL_TOOL_NAME_MAX` 并同步测试；当前 DeepSeek / Kimi 的报错只约束 pattern。
5. **旧会话兼容**：历史里的 `tool_calls` 若还带真实点号名，`resolveModelToolName`
   仍能认；但映射表按当次 `functions()` 重建，工具表变化后模型名可能变化，
   旧对话不应跨工具表重放（面板当前跨轮不带 `tool_calls`）。
