# P215：建筑方案 profile 专用提示词

## 1. 结论

arch-scheme 不再复用 `STRUCT_DOMAIN_PROMPT`，改为按 **profile / capability** 选择
`ARCH_DOMAIN_PROMPT`（`packages/bio-plugin-ai/client/prompts/arch-domain.js`）。
结构 profile 的输出保持原样：`buildStructSystemPrompt` 与 `buildDomainSystemPrompt`
在结构分支上拼出的字符串与改造前完全一致。

## 2. 选择规则

| profile / 能力 | 领域段 |
|---|---|
| `profile === 'arch-scheme'` | `ARCH_DOMAIN_PROMPT` |
| 能力含 `cad3d`（含 `cad3d.*`）且不含结构能力 | `ARCH_DOMAIN_PROMPT` |
| `profile === 'struct'`，或能力含 `struct` / `struct.analysis` / `struct.solve`（含 camelCase 写法） | `STRUCT_DOMAIN_PROMPT` |
| 未知 profile、`cad-only`、没有 `getContext` / 上下文读取失败 | `STRUCT_DOMAIN_PROMPT`（兼容旧行为） |

能力表同时接受两种形状：

- `buildDynamicContext` 的数组：`['cad3d', 'ai']`；
- `/api/profile.capabilities` 的布尔表：`{ cad3d: true, structAnalysis: false }`（只认显式 `true`）。

## 3. 运行时接线

```
宿主 /api/profile
  └─ api.profile（应用 shell 挂到插件 facade）
       └─ panel.getProfile → profileContextOf()：profile + profileCapabilities
            └─ runtime.getContext()（每轮一次）
                 ├─ buildDynamicContext（profile/能力/工具/文档摘要…）
                 └─ buildDomainSystemPrompt({profile, profileCapabilities, basePrompt, rolePrompt, dynamicContext})
                      └─ captain / planner / modeler / reviewer 共用同一选择逻辑
```

- `getContext()` **每轮只调用一次**：领域选择与动态上下文共用同一份快照，避免
  “建筑方案身份 + 结构能力”的自相矛盾。
- 角色段与动态上下文的顺序不变：通用规则 → 领域段 → 角色段 → 动态上下文。
- 动态工具表仍由 `buildDynamicContext` 注入，静态段不写死任何工具清单。

## 4. 兼容导出

| 导出 | 行为 |
|---|---|
| `STRUCT_DOMAIN_PROMPT` | 结构正文，未改动 |
| `ARCH_DOMAIN_PROMPT` | 建筑方案正文（≈1.8k 字符，<2k tokens 量级） |
| `buildStructSystemPrompt(parts)` | 保留原行为：始终拼结构段 |
| `buildDomainSystemPrompt(parts)` | 新增：按 profile / 能力选领域段 |
| `selectDomainPrompt(input)` | 新增：纯选择函数，便于测试 |

## 5. 测试与验证

| 命令 | 结果 |
|---|---|
| `pnpm run build` | 0 |
| `node --test packages/bio-plugin-ai/client/test/*.test.js packages/bio-plugin-ai/src/*.test.ts` | 166 tests / 166 pass / 0 fail |
| `pnpm run typecheck` | 0（含 wording / tsconfig / design-token 自检） |
| `pnpm run check:styles` | 新增违规 0 |

新增测试：

- `arch-domain-prompt.test.js`：建筑方案段内容与禁用词、arch/struct/未知 profile 选择、
  结构正文不变、组装顺序、动态上下文仍注入 profile/能力/工具、畸形 profile 输入。
- `runtime.test.js`：arch-scheme 下队长只读一次 `getContext()` 且用建筑方案段；
  计划模式里 planner / modeler / reviewer 都拿到建筑方案段。
- `panel.test.js`：面板把宿主 `api.profile`（`/api/profile` 形状）归一后带进系统
  提示，arch-scheme 注入建筑方案段并显示 profile 能力行。

## 6. 偏差与未做

1. **任务前提与工作树略有出入**：改造前 `panel.getContext()` 并未携带
   `profile` / `profileCapabilities`（`readContext` 只返回文档/选择/结果等字段）。
   本次在 `bio-plugin-ai` 范围内补了 `getProfile` → `profileContextOf()` 接线，
   宿主 facade 的 `api.profile` 已有该数据，不需要改 `examples/`。
2. **`cad-only` 仍回退结构段**：按任务约定“未知/无上下文默认结构”处理；
   它不是 arch-scheme，也没有 `cad3d`。若后续要给它单独文案，应另立任务。
3. **未跑真机对话**：没有 DeepSeek Key，跳过“你是谁/能做什么”的真机确认；
   选择逻辑与提示文本已由单测覆盖。
4. **未改 ADR 附录**：`AGENTS.md` 要求把提示词分层变更记入 ADR-0039/0043/0044，
   但本任务文件所有权限定在 `packages/bio-plugin-ai/**` 与 `docs/p215-arch-prompt.md`；
   本文第 2–3 节可作为 CTO 合并时补 ADR 附录的素材。
