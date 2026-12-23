# ADR-0078：无头（Headless）服务端模式——AI API（HTTP/OpenAPI + MCP）与 Skills 体系

- **状态**：提议（待评审后按 M1–M3 分阶段实施）
- **日期**：2026-12-23
- **影响**：`bio-cli`、`bio-host`、`bio-core`、新增 `packages/bio-mcp`（及 M3 抽离 `packages/bio-server`）、`examples/bio-demo-web/src/tool-gateway.ts`、`scripts/gen-ai-tools-manual.mjs`、新增 `skills/` 自动生成产物。**不改变文档格式版本 `v9`，不影响既有桌面版与浏览器交互模式的安全边界。**
- **关联**：[ADR-0012](0012-discipline-profiles.md)（Profile 装配）、[ADR-0014](0014-loader-as-runtime-engine.md)（Cordis 运行时）、[ADR-0016](0016-llm-as-caller.md)（LLM 是一等调用方）、[ADR-0034](0034-solve-worker.md)（求解 Worker 隔离）、[ADR-0071](0071-modular-suite-installation-and-dynamic-profiles.md)（按需套件安装与动态 Profile）

---

## 背景

BiO 已经具备较完整的 Node.js 服务端与工具化底座：

1. **`bio-cli`**（`packages/bio-cli/src/cli.ts`）已支持 `--no-open` 无浏览器启动、`plugin` / `suite` / `validate` 子命令、`BIO_PROFILE` / `BIO_DATA_DIR` / `PORT` 注入以及随包 WASM 路径配置与退出码 `75` 平滑重启。
2. **`bio-host`** 的 `createProfileRuntime` / `installLoader` 是纯 Node.js Cordis 宿主，不依赖浏览器。
3. **服务端工具网关**（`examples/bio-demo-web/src/tool-gateway.ts`）已统一基于 `ToolDescriptor`（`name` / `description` / `parameters: ParamShape` / `impact: ToolImpact`）提供 `/api/tools`、`/api/tools/call`、`/api/tools/preview`，并实现了按 `ProfileCapabilities` 过滤与 `confirmed: true` 门禁。
4. **AI 工具手册**（`docs/ai-tools/index.md`）已由 `scripts/gen-ai-tools-manual.mjs` 自动生成并由 `pnpm check:ai-tools` 校验防漂移，目前覆盖 **23 篇主题 / 341 个工具**。

但在面向外部 AI Agent（Claude Code、Cursor、Codex、Antigravity、LangGraph/自定义编排器）提供**纯服务端无头模式**时，仍存在以下缺口：

- 服务端主体仍耦合在 `examples/bio-demo-web/server.ts`，混杂静态页面、前端 SSE/快照与领域接口；
- 缺少标准 AI 协议入口（OpenAPI 3.1 schema 与 MCP `stdio` / `Streamable HTTP`）；
- `NAMESPACE_CAPABILITY` 目前仅登记了 `struct`、`help`、`steel`、`concrete`、`python`，其余设计插件与依赖浏览器视口的工具（`cad.*` 客户端工具、`sunlight.*`、`site.*`、`metrics.*`、`arch_mass.*`、`bim.*`）在无头模式下的可用边界尚未显式声明；
- 交互模式中 `isAiSolveTool` 硬屏蔽 `struct.run` / `struct.run_staged`（403 `tool-solve-user-only`），且所有 `reversible` / `irreversible` 操作均需请求体显式 `confirmed: true`，无法满足无人值守或外层编排器授权的自动化场景；
- 341 个工具若一次性注入 LLM 上下文会严重膨胀 token 并降低选工具准确率，需要标准的渐进式披露（Progressive Disclosure）Skills 产物。

---

## 决策

### 1. 总体路线：先薄壳双协议（M1–M2），再抽离 `bio-server`（M3）

不推翻现有服务端重写，采用渐进演进路线：

- **M1（薄无头入口 + MCP `stdio`）**：在既有服务端底座上增加 `--headless` 模式（跳过 `public/`、`client/` 静态托管与纯前端资源装配），并新增独立 MCP 入口 `bio mcp`（`stdio` 传输），直接复用 `bio-host` 与 `tool-gateway.ts` 调度工具。
- **M2（OpenAPI 3.1 + 自动生成 Skills）**：从同一份 `ToolDescriptor` 派生 `GET /api/openapi.json` 与 MCP `Streamable HTTP`（`/mcp`）；扩展 `scripts/gen-ai-tools-manual.mjs` 自动输出标准 Agent Skills 目录（`skills/`），并纳入漂移校验。
- **M3（服务化解耦）**：将 `examples/bio-demo-web/server.ts` 中的无头领域路由、会话与工具网关抽离为 `packages/bio-server`，由 `bio-headless`、`bio-demo-web` 与 `bio-desktop` 各自作为薄壳装配；同时引入异步任务 API（Job）与多会话隔离容器。

### 2. 双协议 AI API（HTTP/OpenAPI + MCP）共用单一真相源

所有工具定义继续只来源于插件注册的 `ToolDescriptor`（`parameters: ParamShape`、`impact: ToolImpact`），禁止为 HTTP、MCP、Skill 手工维护多份 schema：

1. **HTTP REST + OpenAPI 3.1**：
   - 保留 `/api/tools`、`/api/tools/call`、`/api/tools/preview`、`/api/solve*`、`/api/workspace/*`；
   - 新增 `GET /api/openapi.json`，由 `ParamShape` 自动编译为 OpenAPI 3.1 Schema，供 curl / Python / 工作流编排器消费。
2. **MCP Server（新增 `packages/bio-mcp`）**：
   - `stdio` 传输：`bio mcp --profile <name> --workspace-root <dir>`，适合本地 Agent 零端口拉起、天然进程级隔离；
   - `Streamable HTTP` 传输：挂载在 headless HTTP 服务的 `/mcp` 路径，适合远程/多客户端接入；
   - 协议映射：
     - `ToolDescriptor` → MCP `tools/list` / `tools/call`（工具领域失败保持 `{ ok: false, error, issues }`，不吞错误）；
     - `docs/ai-tools/*.md` 与当前项目文档摘要 → MCP `resources`；
     - 典型建模/校验/导出流程 → MCP `prompts`。

### 3. 工具无头可用性分层（显式边界，禁止静默假装可用）

在工具网关中显式区分两类能力，并补齐服务端命名空间登记：

- **原生无头可用**：结构建模/查询/派生/求解/验算/项目文件/DXF/S2K/CSV（`struct.*`、`help.*`）、专业设计插件（`steel.*`、`concrete.*`，补齐 `aluminum.*`、`timber.*` 登记）、`python.*` 沙箱、IFC IDS 校验（`bio-host/src/ids-validator.ts`）。
- **需前端视口或待迁至服务端**：依赖浏览器 WebGL/BVH/当前页面的工具（`sunlight.*`、`site.*`、`metrics.*`、`arch_mass.*`、`bim.*` 以及 `cad.*` 客户端工具）在 headless 模式下必须显式从可用工具表过滤，或在直接调用时返回可读的 `tool-requires-viewport` 拒绝错误；已有的无头 CAD 服务端工具（如 `cad.create_drawing`）后续按能力门禁单独接入。

### 4. Headless 专属权限与安全策略（`HeadlessPolicy`）

**不改变**既有桌面版/浏览器模式的默认红线（浏览器侧仍由用户点求解、变更需用户确认）。headless 模式通过显式启动策略对象 `HeadlessPolicy` 控制边界，**默认保持最保守配置**：

- **求解开关**：`--allow-solve`（默认 `false`）。关闭时沿用 `tool-solve-user-only`（403）；开启后允许 AI 经工具/API 调用 `struct.run` / `struct.run_staged` 与设计验算。
- **变更确认策略**：`--confirm-policy=require | reversible-auto | all-auto`（默认 `require`）：
  - `require`：`reversible` 与 `irreversible` 均要求请求体顶层 `confirmed: true`；
  - `reversible-auto`：内存文档修改自动放行（保留 undo 栈），写盘/覆盖（`irreversible`）仍需 `confirmed: true`；
  - `all-auto`：全部放行，仅限受控沙箱或容器环境使用。
- **路径与网络边界**：
  - 所有项目读写与导出严格限定在 `--workspace-root`（`BIO_WORKSPACE_DIR`）内并做 `realpath` 校验；
  - 默认监听 `127.0.0.1`；绑定非回环地址时强制要求 `Authorization: Bearer <token>`（缺失/不匹配直接拒绝启动或返回 401）。
- **长任务异步化**：针对大型有限元模型求解，headless HTTP 除同步调用外，规划在 M3 提供 `POST /api/jobs` + `GET /api/jobs/:id`（状态：`queued | running | succeeded | failed | cancelled`，支持取消），避免 MCP / LLM 客户端超时断开。

### 5. Skills 体系：从 `docs/ai-tools/` 自动生成并按需披露

直接复用 `scripts/gen-ai-tools-manual.mjs` 的工具解析与主题元数据，新增 `--emit-skills` 目标（并纳入 `pnpm check:ai-tools` 校验防漂移），避免把 341 个工具一次性塞入模型上下文：

```text
skills/bio-struct/
├── SKILL.md                  # 精简入口（≤ 150 行）：v9 对象模型与单位制、核心流程、红线与主题索引
├── references/
│   ├── workflow.md           # 建模→校验→求解→结果→验算标准闭环
│   ├── modeling.md           # 构件/截面/材料/支座/荷载/工况/组合
│   ├── analysis-design.md    # 求解能力边界、RSA 包络约束、设计插件口径
│   └── errors.md             # 常见错误码、拒绝原因与自愈步骤
└── scripts/
    └── bio_call.py           # 可选：供不支持 MCP 的 Agent 封装 HTTP/CLI 调用
```

其他专业套件（如 `bio-cad`、`bio-bim`）按同一模板按需生成独立 Skill 包，只收录对应 profile 在 headless 下真正可用的工具。

### 6. 会话与部署形态

- **M1–M2（单进程单工作区）**：与现有 `DocumentSession` / `ctx.structAnalysis` 语义一致，CLI / MCP `stdio` / 单用户容器天然隔离，零状态重构风险。
- **M3（多会话 HTTP 服务）**：在 `packages/bio-server` 中把 `{ store, session, history, workspace }` 收敛为按 `sessionId` 索引的会话容器，通过 HTTP Header 或 MCP Session 绑定，支持多 Agent 并发访问同一无头服务实例。

---

## 被否方案

1. **只靠把 `bio-demo-web` 用 `--no-open` 启动当作 headless 模式**：缺乏 MCP / OpenAPI 标准化入口、仍暴露静态前端资源、无法区分交互模式与自动化模式的求解/确认策略，也没有 Skills 产物。
2. **手工维护第二套 OpenAPI / MCP Schema 与 Skill 文档**：`bio` 已有 341 个工具，手工双写必然迅速漂移；必须以 `ToolDescriptor` 与 `gen-ai-tools-manual.mjs` 为单一真相源。
3. **一次性把 341 个工具全部暴露到单个巨型 `SKILL.md`**：会严重消耗上下文并劣化模型选工具准确率；必须按 profile 过滤并采用渐进式 `references/` 分层披露。
4. **为了 headless 直接放宽桌面/浏览器交互模式的安全红线**：会破坏 [ADR-0016](0016-llm-as-caller.md) 与现有网关关于“交互模式下求解与写盘必须由用户确认”的契约；headless 授权必须独立且显式开启。

---

## 后果

- **正面**：
  - 复用 `bio-host`、`bio-cli`、`tool-gateway.ts` 与 `docs/ai-tools/` 既有投入，M1 可用周期短、风险可控；
  - 同时兼容 MCP（本地 `stdio` / 远程 `Streamable HTTP`）与 HTTP/OpenAPI + Skills 三类主流 Agent 接入方式；
  - 交互模式与无头模式共享核心引擎，但策略完全解耦、默认最小权限。
- **代价与约束**：
  - M1 期间仍临时依托 `examples/bio-demo-web/server.ts`，彻底去除前端包依赖要等到 M3 抽离 `packages/bio-server`；
  - 依赖浏览器的插件工具（`sunlight.*` / `metrics.*` / `arch_mass.*` / `site.*` / `bim.*` 等）在几何计算迁出浏览器前，在 headless 下只能显式不可用；
  - M3 前 HTTP 无头服务仅适合单工作区/单并发写入，多 Agent 并发需等待 `sessionId` 会话隔离落地（或使用多个 `stdio` / 容器实例）。

---

## 实施分期

| 阶段 | 交付内容 | 验收标准 |
| --- | --- | --- |
| **M1** | `bio serve --headless`、`bio mcp`（`stdio`）、`HeadlessPolicy`（`--allow-solve` / `--confirm-policy` / Token / `--workspace-root`）、补齐 `aluminum`/`timber` 网关登记与 `tool-requires-viewport` 显式拒绝 | 不加载前端静态文件即可通过 MCP `stdio` 与 HTTP 完成空文档建模、校验、可选求解与导出；未开 `--allow-solve` 仍拒绝求解 |
| **M2** | `GET /api/openapi.json`、MCP `Streamable HTTP`（`/mcp`）、`gen-ai-tools-manual.mjs --emit-skills` 产出 `skills/bio-struct/` 并接入 `pnpm check:ai-tools` | OpenAPI 通过 schema 校验；Skills 与工具清单零漂移；主流 MCP 客户端可加载工具与资源完成端到端任务 |
| **M3** | 抽离 `packages/bio-server`、`sessionId` 会话隔离、异步 Job API（`/api/jobs`）、无 Electron 最小 Docker 镜像（配 `femrs` native sidecar） | `bio-headless` 零前端依赖独立构建运行；多会话互不串文档；长求解不触发客户端超时 |
