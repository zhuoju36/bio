# AGENTS.md — BiO 的协作规则

本文件规定**人、架构负责人（CTO）与开发/审计代理**之间怎么协作。
它不是项目介绍（见 `README.md`），也不是架构决策（见 `docs/adr/`），
而是**工作方式**。

---

## 0. 角色

| 角色 | 主要工作 | **不做什么** |
|---|---|---|
| **用户** | 提需求、拍板架构取舍、验收 | — |
| **CTO（架构负责人）** | 与用户讨论架构、做决策、写 ADR/设计文档、拆分任务、派发、**评审与最终合并** | **不亲自写实现代码** |
| **开发代理** | 在指定的 worktree + 分支上实现一个已定架构的任务 | 不改别人所有权的文件；不自行改架构决策 |
| **审计代理** | 用独立上下文审查开发结果 | 不顺手改代码；不与开发代理共享上下文 |

CTO 唯一会直接写的东西：`AGENTS.md`、`docs/adr/*`、设计文档、评审意见、合并操作。

团队的任何代码、决策、文档变更都不得违反以下要求：

1. **AI 是一等公民，不区分专业。** 任何能对模型/文档产生操作的能力，都必须有对应的 AI 工具（读、写、分析、导入导出；不可逆操作也要有受控工具）。新增、调整、移除任何文档操作功能时，必须同步新增/调整/移除对应 AI 工具、工具手册与工具测试；没有对应 AI 工具的功能视为未完成。
2. 当前系统还在早期开发阶段，未上线，不需要考虑向后兼容。
3. 优先使用能满足当前需求的最简单实现。不要预防性抽象，不要多此一举的配置层。
4. 系统分层生长。先跑通一个最小的端到端版本，再往上加东西。绝不为了未完成的复杂度拆掉能跑的东西。
5. 组件保持模块化，关注点分离。
6. 优先使用成熟的、有人维护的库。没有明确理由不要自己重写。
7. 先翻项目里已有的依赖能做什么，再考虑加新包或者自己写。
8. 架构决策要有长远眼光。不接受"先这样以后再换"的临时方案。
9. 先看成熟产品怎么解决同一个问题，用已验证的模式，不要从零发明。

---

## 1. 并行开发：一个任务 = 一个 worktree + 一个分支

```bash
# 从当前集成分支切出（不要从 main 切）
git worktree add -b feat/<task> ../bio-wt/<task> <集成分支>
cd ../bio-wt/<task> && pnpm install --offline   # 约 10 秒
```

约定：

- worktree 路径：`/home/zhuoju36/software-automation/bio-wt/<task>`
- 分支名：`feat/<task>`；修复类 `fix/<task>`
- **每个任务开工前，CTO 必须显式声明文件所有权**（见 §2）
- 合并完成后 `git worktree remove` 清理，不留下废目录

### 磁盘占用（曾经把盘写满过一次）

两类"隐形大头"：

| 目录 | 单个 worktree 占用 | 处理 |
|---|---|---|
| `fem-wt/<task>/target`（cargo 构建产物） | **1.4–1.9 GB** | 全部 worktree **共享** `CARGO_TARGET_DIR`（见下） |
| `bio-wt/<task>/node_modules` | 约 60 MB | 合并后随 worktree 一起删 |

**内核构建目录的适用边界（2026-11-23 修正）**：

- **串行**（同一时刻只有一个内核任务）：可用共享 `CARGO_TARGET_DIR=/home/zhuoju36/software-automation/.cargo-target`，省磁盘；
- **并行**（两个以上内核 worktree 同时构建）：**必须用各自独立的 target**：

```bash
export CARGO_TARGET_DIR=/home/zhuoju36/software-automation/fem-wt/<task>/target
```

**原因（实测踩过）**：构建布局是 `debug/build/<pkg>/<unit-hash>/out/`，而 **unit-hash 不区分源码路径**。两个 worktree 构建同一个 `fem-core` 会落到**同一个 rlib 路径**、互相覆盖。

**症状很阴**：`cargo check` 与**单元测试正常**，但**集成测试 / doctest 报 "no method named …" / "no field …"**（拿到对方 worktree 的旧 rlib）——极易被误判成"代码没写对"。

处置：改用独立 target（首次重编 1–2 分钟），必要时 `cargo clean -p <pkg>`。代价是每个 target 约 1.5–1.9 GB，所以**内核并行任务不要超过 2 个**（这也是之前的建议，但理由现在是"构建正确性"而不是"磁盘")。

其它规则：

- 合并后立刻 `git worktree remove <path> --force`（分支可留，目录必删）；
- 不提交构建产物：`pkg/`、`target/`、`node_modules/` 都应在 `.gitignore` 里（已确认）；
- 冒烟脚本与测试**不要写大文件到仓库**；需要临时数据写 `/tmp`（约 16 GB 可用）；
- 出现 `ENOSPC` 时先 `du -sh */` 定位，**不要**先删源码。

---

## 2. 文件所有权

并行开发只在**文件不重叠**时才真正并行。CTO 派发任务时给出：

```
拥有（可改）：packages/x/src/a.ts, packages/x/src/a.test.ts
只读：       packages/y/**（需要改就报告，等裁决）
```

- 子代理**不得**超出所有权范围改文件；
- 汇总文件（`index.ts`、`package.json`、根 `tsconfig.json`）的冲突一律由 CTO 在合并时解决，
  子代理只管把自己的内容加上去，不要动别人的行；
- 发现必须跨范围修改的，**停下来报告**，不要自行扩大范围。

---

## 3. 开发代理的交付要求

1. **先读再写**：`docs/adr/0017-*.md`、`docs/adr/0018-*.md`、`docs/struct-data-inventory.md`，
   以及要改的包的现有代码与注释。
2. **遵守仓库约定**：
   - 注释用中文，解释**为什么**，不解释代码在做什么；
   - `tsconfig.base.json` 开了 `strict` / `exactOptionalPropertyTypes` /
     `verbatimModuleSyntax` / `erasableSyntaxOnly` / `noUncheckedIndexedAccess`，
     **不要为通过类型检查而放宽容**（禁止 `as any` 兜底、禁止关开关）；
   - 类型只在必要处断言，断言必须附注释说明为什么安全。
3. **"检查/校验"类函数必须对畸形输入也不抛异常**：契约里凡是返回问题清单的函数
   （`validate*`），面对缺字段、`null`、`NaN`、未知枚举时都要**报问题并继续**，
   而不是 TypeError。这条不是风格偏好——只读打开一个坏文档时，用户需要看到
   "哪里坏了"，而不是一个崩掉的界面。
4. **自己跑通验证**，失败不得提交：
   ```bash
   ./node_modules/.bin/tsc -b                 # 全仓构建
   node --test packages/<pkg>/src/*.test.ts   # 单包测试
   ./node_modules/.bin/tsc --noEmit -p packages/<pkg>/tsconfig.test.json
   ```
5. **提交**：按仓库风格写中文提交信息，说明决策依据（引用 ADR 编号）。
6. **报告**（给 CTO）：
   - 改了什么、为什么这么改；
   - 验证命令与**实际输出**（不要只说"通过"）；
   - 没做的事 / 发现的坑 / 与 ADR 不一致之处（要主动报，不要藏）。

---

## 4. 审计代理的规则

- **独立上下文**：不继承开发代理的对话，只拿 diff + 相关 ADR + 任务描述。
- 审计范围：
  | 维度 | 查什么 |
  |---|---|
  | 契约一致性 | 是否与 ADR-0017/0018、数据清单一致；命名与既有代码是否同风格 |
  | 类型严谨 | 有无 `as any`、`@ts-expect-error`、非空断言滥用、放宽 tsconfig |
  | 边界条件 | 空集合、重复 id、缺失引用、越界值、并发/重入 |
  | **畸形输入** | 缺字段 / `null` / `NaN` / `Infinity` / 未知枚举 / 非正整数 id：校验器是否**报问题并继续**，而不是抛 TypeError（用 `{...} as unknown` 直接构造坏文档来验） |
  | 哈希覆盖 | 新增/修改了影响结果的字段时，`hashAnalysisModel` 是否仍然区分它们 |
  | 可诊断性 | 错误信息是否**可操作**（"缺什么、怎么补"），而不是"出错了" |
  | 测试 | 是否覆盖**决策点**（不只是覆盖行）；断言是否真的能失败 |
  | 越权 | 是否改了所有权之外的文件 |
- 结论二选一：
  - `pass`；
  - `needs_revision` —— 必须给出文件:行号 + 问题 + **具体修法**。
- 退回原开发代理修改，CTO 复看后再合。

---

## 5. 合并规则（CTO）

合并前必须全部满足：

1. 审计结论 = `pass`；
2. `tsc -b` 通过、相关包测试通过（**实际跑过**，不是引用子代理的报告）；
3. CTO 自己看一遍 diff；
4. 冲突由 CTO 解决，**不要求子代理 rebase 猜**；
5. 未通过审计的分支**不合**。

合并后：清理 worktree，更新受影响的文档（ADR 状态、数据清单的"现状"列）。

### 5.1 远程推送（硬规则）

- **除非用户当次明确要求推送**，CTO 最多只做本地 `git commit`；**不得** `git push`，
  不得推送 tags / 其他分支。
- 之前的推送授权**不延续**到后续任务：每次推送都需要新的明确指令。
- 子代理只在自己的 worktree 分支上提交，同样**不得推送远程**。
- 用户明确要求推送时，默认只推 `main`；推送前确认本地工作区干净、测试已通过。

### 5.2 覆盖率测试（硬规则）

- **除非用户当次明确要求**（例如「跑覆盖率」「生成覆盖率报告」），不得运行
  `pnpm run test:coverage`、`c8`、`cargo tarpaulin` 等覆盖率命令。
- 覆盖率是发布/审计动作，不进入日常回归；日常验收只跑 `pnpm test` 与对应
  `p*-acceptance.mjs`。
- 之前的覆盖率运行**不延续**到后续任务：每次都需要新的明确指令。

**若被合并的分支新增了 workspace 依赖**，合并后必须先在集成分支跑一次
`pnpm install --offline`（约 10 秒）——否则 `node_modules` 里没有那个包，
`tsc -b` 会以 `TS2307` 失败。本次 `bio-struct-solver-femrs` 新增
`@building-in-one/bio-sdk` 依赖时踩过一次。

---

## 6. 上手必读（架构背景）

| 文档 | 内容 |
|---|---|
| [ADR-0017](docs/adr/0017-struct-core-and-specializations.md) | 三层数据（文档/分析/结果）、通用分组 + 特化插件、截面引用化、符号约定固定 |
| [ADR-0018](docs/adr/0018-norm-checks-as-plugins.md) | 规范验算独立成插件、指标 id 依赖、`skipped` 三态 |
| [ADR-0056](docs/adr/0056-struct-document-v7-joints-first.md) | **文档模型 v7**：joint 一等实体、joints-first 硬切、删除 v6 编辑视图、**不再支持 v4–v6 读取** |
| [struct-data-inventory.md](docs/struct-data-inventory.md) | 九类数据的字段级清单与现状 |
| [ADR-0016](docs/adr/0016-llm-as-caller.md) | 工具契约、影响面与确认闸门 |

几条**已经定了、不要再讨论**的约定：

- **文档模型是 v7（joints-first）**：`joints[]` 是唯一几何来源，构件只存 `joints`
  （joint id）与属性；支座锚 `joint`，编组节点成员存 `jointIds`，Link 并入
  `members[kind:'link']`。`snapshot()` / `toV6View` / `toV7PreservingJoints` 等 v6
  编辑出口已删除，`documentV7()` 是唯一文档出口。打开路径**只接受 v7**：旧
  v4/v5/v6 文件显式报 `format-version-unsupported`，不再自动迁移（ADR-0056）；
  `documentV7FromV6Shape` 只服务最小模型构造与测试夹具；
- 文档层一律 **SI**（N、m、Pa）；只有 UI 层做工程单位换算；
- 实体 id 用**数字**（文档内唯一、删除不复用、`nextId` 持久化），文档用 `Guid`；
- 跨专业引用用 `{ docGuid, memberId }` 复合键，**不给每个构件发 Guid**；
- **特化插件不参与派生**：派生是纯函数 `(doc) => IR`，特化只能通过
  分组 `resolve()`、荷载生成器、指标、`analysisConfig` 默认值四条路影响；
- 平台事件只发**文档级**变更，构件级明细由订阅方自己查；
- 结果不入文档，按 `inputHash` 绑定，过期即失效；
- **凡是影响求解结果的字段，`hashAnalysisModel` 必须覆盖**。hash 用**规范化序列化**
  （递归、键排序、数字 `toPrecision(12)`），**不手维护字段清单**——手动清单必然漂移，
  已经同时漏过 `element.releases` 与 `restraint.springs`；
- 派生值可人工覆盖，但必须同时保留 `auto` 与 `manual`。

---

## 7. 不要做的事

- 不在 `main` 或集成分支上直接开发；
- 不写"以后再说"的占位实现：TODO 必须写明**阻塞原因**与**解除条件**；
- 不为通过测试而放宽类型或跳过断言；
- 不把 UI 逻辑写进编排服务（编排要能被 CLI 与工具表复用）；
- 不在没有 ADR 支撑的情况下自行引入新的分层或新包；
- 不静默降级：缺插件、缺指标、缺条文时一律**显式报告**（`skipped` + 原因）。

---

## 8. AI 助手提示词与工具维护

**两层，不要混写**：

- **系统提示词**是产品运行时契约（每次请求注入、按 token 计费、给结构助手看）：
  `packages/bio-plugin-ai/client/prompts/struct-domain.js`（结构领域）+ `roles.js`（角色叠加）
  + `agent.js`（基础规则与动态上下文）。领域正文（joint/node 术语、文档对象关系、
  单位符号、能力边界、工作流、结果解读）**只写在这里**。
- **AGENTS.md 是开发代理的工作规则**（给改仓库的代理看，不发给产品 AI）：指路、
  修改流程、验证门槛、安全规则。**不要在本文件复制提示词正文**——两处文本必然漂移。

**改提示词 = 改产品行为，必须走验证**：

1. 改提示词/工具描述时，同步检查工具 schema 与影响面（`impact`）是否仍然准确；
2. 写工具的参数必须声明 `required: true`；客户端会在提案前校验，空参不得生成确认卡；
3. 跑 `pnpm test`（含提示词/工具单测）、`pnpm run typecheck`、`pnpm run check:styles`、
   `node docs/ui-mockups/real/p120-acceptance.mjs`（fake，口径不变）；
4. 有真实 Key 时再跑 `p124-real-ai-smoke.mjs` / `p125-real-smoke.mjs`；**无 Key 必须
   自动 SKIP 且 exit 0**，不能把"没跑"伪装成"通过"；
5. 术语必须遵守 `scripts/check-joint-node-wording.mjs`：**节点 = joint**（v7 文档的
   一等实体，有持久 id）、**结点 = node**（派生有限元结点）；文档与工具输出不得再把
   joint 说成"坐标簇 / 不是实体"；
6. 改动理由记入 `docs/adr/0039-ai-session-runtime-and-roles.md`（运行时/角色）、
   `docs/adr/0043-geometry-move-tools-and-struct-prompt.md`（几何移动/提示词分层）
   或 `docs/adr/0044-ai-tool-manual-on-demand.md`（工具手册/按需查阅）附录，不在 AGENTS.md 里复述设计；
7. **工具变更必须同步 `docs/ai-tools/*.md` 并跑 `pnpm check:ai-tools`**：新工具没有
   手册归属、手册引用不存在的工具名、index 与生成结果不一致都会 exit 1；索引用
   `pnpm docs:ai-tools` 生成（不手改）。

**密钥纪律**：API Key 绝不写入仓库、commit、日志、脚本、夹具或文档；只能在启动隔离
测试服务时通过环境变量或 `/tmp/ai-key.env`（`chmod 600`）注入，用完立即删除，并确认
`git status` 干净。

**分层组装**（改哪一层改哪一层，不要互相抄）：

```
基础规则 (agent.js DEFAULT_SYSTEM_PROMPT)
+ 结构领域 (prompts/struct-domain.js)
+ 角色叠加 (roles.js: planner / modeler / reviewer)
+ 动态上下文 (当前文档摘要 / 选择 / 校验 issues / 结果是否过期 / 工具表 / 锁定 / profile 能力)
```

工具清单与当前文档状态**不得写死进静态提示词**（必须动态注入，避免漂移）。

---

## 9. 前端 UI 规范（硬规则）

所有前端改动（`packages/*/client`、`bio-ui`、`examples/bio-demo-web/public`、新插件 UI）
**必须**遵守 [`docs/ui-design-spec.md`](docs/ui-design-spec.md)：

- 颜色/间距/字号/控件高/圆角/动效只用 `--bio-*` token；**禁止**硬编码色值与魔法字号；
- 优先使用 `bio-ui` 原语；新增共享组件必须进 `bio-ui` + UI-kit + 规范 §4；
- 反馈通道按规范 §5 分工，禁止同一动作重复播报；
- 新页面/组件/插件合并前对照规范 §13 验收清单，附真机截图；
- `pnpm run check:styles` 新增违规必须为 0；历史基线只允许减少；
- 例外必须在代码注释写 `UI-SPEC-WAIVER: <原因>` 并在规范附录登记，禁止静默绕过。
