# ADR-0078：无头（Headless）服务端模式——原生 HTTP AI API（OpenAPI）与 Skills 体系

> **术语沿革（ADR-0107）**：本文中的 `bio-suite-*` / Suite / `BIO_SUITES_DIR` / `bio suite` 等名称已统一为 `bio-bundle-*` / Bundle / `BIO_BUNDLES_DIR` / `bio bundle`；历史正文保留原貌，实施与新增文档以 ADR-0107 为准。


- **状态**：已实施（M1 原生 HTTP 无头模式 + M2 OpenAPI 3.1 & 自动 Skills + M3 异步 `/api/jobs` & `X-Bio-Session-Id` 多会话隔离均已落地；Docker 镜像按决策暂缓）
- **日期**：2026-12-23（2026-12-26 评审修订：聚焦原生 HTTP 无头服务，暂不做 MCP；明确支持动态套件切换、并剔除内置 AI 助手避免递归调用）
- **影响**：`bio-cli`、`examples/bio-demo-web`（新增 `src/headless.ts`、改造 `src/tool-gateway.ts` / `src/health.ts` / `server.ts`）、`scripts/gen-ai-tools-manual.mjs`、新增 `skills/` 自动生成产物（M2）及 `packages/bio-server`（M3）。**不改变文档格式版本 `v9`，不影响既有桌面版与浏览器交互模式的安全边界。**
- **关联**：[ADR-0012](0012-discipline-profiles.md)（Profile 装配）、[ADR-0014](0014-loader-as-runtime-engine.md)（Cordis 运行时）、[ADR-0016](0016-llm-as-caller.md)（LLM 是一等调用方）、[ADR-0034](0034-solve-worker.md)（求解 Worker 隔离）、[ADR-0071](0071-modular-suite-installation-and-dynamic-profiles.md)（按需套件安装与动态 Profile）、[ADR-0080](0080-femrs-native-default-and-optional-wasm.md)（原生 `femrs` Sidecar 默认分发）

---

## 背景

BiO 已经具备较完整的 Node.js 服务端与工具化底座：

1. **`bio-cli`**（`packages/bio-cli/src/cli.ts`）已支持 `--no-open`、`plugin` / `suite` / `validate` 子命令、`BIO_PROFILE` / `BIO_DATA_DIR` / `PORT` 注入、随包内核路径探测与退出码 `75` 平滑重启。
2. **`bio-host`** 的 `createProfileRuntime` / `installLoader` 是纯 Node.js Cordis 宿主，且 `ProfileSwitchController` 与 `userSuiteController` 均可在无浏览器条件下完成动态套件切换与热装配。
3. **服务端工具网关**（`examples/bio-demo-web/src/tool-gateway.ts`）已统一基于 `ToolDescriptor`（`name` / `description` / `parameters: ParamShape` / `impact: ToolImpact`）提供 `/api/tools`、`/api/tools/call`、`/api/tools/preview`，并已打通 `BIO_ALLOW_AGENT_SOLVE=1` 经正式 worker/sidecar 求解管线执行 `struct.run`（B-12①）。
4. **AI 工具手册**（`docs/ai-tools/index.md`）已由 `scripts/gen-ai-tools-manual.mjs` 自动生成并由 `pnpm check:ai-tools` 校验防漂移。

但在面向外部 AI Agent（Claude Code、Cursor、Codex、Antigravity、Python/工作流编排器）提供**纯服务端无头模式**时，仍存在以下缺口：

- 服务端主体仍托管 `public/`、`assets/`、`/plugins/*/client` 等前端静态资源，并默认装配内置 AI 助手插件（`bio-plugin-ai`、`bio-plugin-speech`）与 `/api/ai/*` 对话接口——在外部 Agent 调用 BiO 时不仅无意义，还容易造成「Agent 调 BiO 内置 AI 再调工具」的递归调用与冗余凭据管理；
- `NAMESPACE_CAPABILITY` 尚未登记 `aluminum` / `timber`，`python.*` 仍耦合在 `capabilities.ai` 上，且依赖浏览器视口的工具（`sunlight.*`、`site.*`、`metrics.*`、`arch_mass.*`、`bim.*`）在无头模式下的拒绝口径尚未显式化；
- 缺少独立的无头权限策略（求解开关、变更确认策略、动态切套件与装卸套件开关、非回环绑定强制 Bearer Token 鉴权、工作区路径边界）；
- 缺少机器可读的 OpenAPI 3.1 Schema 与渐进式披露的 Agent Skills 产物。

---

## 决策

### 1. 总体路线：聚焦原生 HTTP Headless，暂不做 MCP，分 M1–M3 演进

- **暂不引入 MCP**：优先把**原生 HTTP REST + OpenAPI 3.1 + Skills** 做到极致——零 MCP SDK 依赖、兼容所有支持 HTTP/Shell/Python 的外部 Agent，且在动态切换套件后 `GET /api/tools` 与 `GET /api/openapi.json` 立即反映最新工具表（避免不同 MCP 客户端对 `tools/list_changed` 刷新行为不一致的问题）。
- **M1（薄无头 HTTP 入口 + 策略与边界隔离）**：
  - 支持 `bio serve --headless`（或 `bio --headless` / `BIO_HEADLESS=1`）；
  - 剔除前端静态托管与内置 AI 助手（`bio-plugin-ai`、`bio-plugin-speech`、`/api/ai/*`）及纯 UI 壳子插件（`bio-plugin-viewport`、`bio-plugin-command`）；
  - 解耦 `python.*` 沙箱与 `capabilities.ai` 的耦合，补齐 `aluminum.*` / `timber.*` 网关能力登记，对依赖视口工具显式返回 `tool-requires-viewport`；
  - 落地 `HeadlessPolicy`（动态切换、装卸套件、求解开关、确认策略、工作区边界、非回环地址强制 Bearer Token）与 `/api/health` 策略自省。
- **M2（OpenAPI 3.1 + 自动生成 Skills）**：
  - 从同一份 `ToolDescriptor` 实时编译 `GET /api/openapi.json`（随动态切换套件实时更新）；
  - 扩展 `scripts/gen-ai-tools-manual.mjs --emit-skills` 自动产出 `skills/bio-headless/` 与各专业参考（首批 `bio-struct`），并纳入 `pnpm check:ai-tools` 防漂移校验。
- **M3（服务化解耦与多会话）**：
  - 将无头领域路由、会话与工具网关抽离为独立 `packages/bio-server`（彻底去除前端依赖）；
  - 引入 `sessionId` 多会话容器、异步长任务 API（`POST /api/jobs` + `GET /api/jobs/:id`）与无 Electron 最小 Docker 镜像（配原生 `femrs` sidecar）。

### 2. Headless 默认剔除内置 AI 助手与纯前端资源

Headless 模式下，BiO 定位为**供外部 AI 调用的工程计算与建模引擎**：

1. **禁止加载内置 AI 助手与纯 UI 壳插件**：在 `resolveProfile` 装配阶段自动剥离 `bio-plugin-ai`、`bio-plugin-speech`、`bio-plugin-viewport`、`bio-plugin-command`，不加载内置 LLM Provider 配置，不暴露语音转写与内置聊天会话。
2. **显式关闭 `/api/ai/*` 与前端静态路径**：
   - 任何 `/api/ai/*` 请求统一返回 `404 { error: { code: 'headless-ai-disabled', message: '...' } }`；
   - 任何前端页面/静态资源路径（`/`、`public/`、`assets/`、`vendor/`、`/plugins/*/client` 等）统一返回 `404 { error: { code: 'headless-ui-disabled', message: '...' } }`；
   - 跳过 `resolveClientDir` 与 `clientModules` 装配。
3. **工具可用性边界**：
   - `struct.*`、`help.*`、`steel.*`、`concrete.*`、`aluminum.*`、`timber.*` 归属 `structAnalysis`；
   - `python.*` 改为独立检测 Python 沙箱是否可用（不再绑定 `capabilities.ai`），确保剔除内置 AI 助手后外部 Agent 仍可使用无头 Python 沙箱；
   - 依赖浏览器 WebGL/BVH 的命名空间（`sunlight`、`site`、`metrics`、`arch_mass`、`bim`）在 headless 模式下从 `/api/tools` 过滤，直接调用时返回 `403 { error: { code: 'tool-requires-viewport', ... } }`。

### 3. 支持动态切换套件，并与套件装卸权限解耦

外部 Agent 可在同一个长驻无头服务实例内跨专业动态切换套件（如从 `modeling` 切到 `struct` 或 `cad-only`）：

- **动态切换已装套件（`--allow-profile-switch`，默认 `true`）**：
  - `GET /api/profile`、`GET /api/suites` 始终只读可用；
  - `POST /api/profile/switch` 默认在 headless 下可用（沿用现有在途请求 409 守卫），切换后自动刷新内核路径（原生 `femrs` sidecar / `draft-wasm`），并在响应中附带新 profile 的 `capabilities` 与 `toolCount` 提示调用方重新查询 `GET /api/tools`；
  - 若显式传入 `--no-profile-switch`（`BIO_HEADLESS_ALLOW_PROFILE_SWITCH=0`），则 `POST /api/profile/switch` 返回 `403 headless-profile-switch-disabled`。
- **HTTP 装卸外部套件/插件（`--allow-suite-manage`，默认 `false`）**：
  - 默认拒绝通过 HTTP 触发 `npm install/update/remove`（`/api/suites/{install,update,remove}` 与 `/api/plugins/{install,update,remove}` 返回 `403 headless-suite-manage-disabled`），防止外部 Agent 任意联网装包；
  - 需运行时动态安装套件时，由部署方显式开启 `--allow-suite-manage`（`BIO_HEADLESS_ALLOW_SUITE_MANAGE=1`）或事先通过 `bio suite install <pkg>` 预装。

### 4. Headless 专属权限与安全策略（`HeadlessPolicy`）

**不改变**既有桌面版/浏览器交互模式的默认红线；headless 模式通过显式启动策略控制边界：

- **求解开关**：`--allow-solve`（`BIO_ALLOW_AGENT_SOLVE=1`，默认 `false`）。关闭时沿用 `403 tool-solve-user-only`；开启后经既有正式 worker/sidecar 管线执行 `struct.run` / `struct.run_staged`。
- **变更确认策略**：`--confirm-policy=require | reversible-auto | all-auto`（`BIO_HEADLESS_CONFIRM_POLICY`，默认 `require`）：
  - `require`：`reversible` 与 `irreversible` 均要求请求体顶层 `confirmed: true`；
  - `reversible-auto`：内存模型修改（`reversible`，保留 undo 栈）自动放行，写盘/覆盖（`irreversible`）仍需 `confirmed: true`；
  - `all-auto`：全部放行，仅限受控沙箱或容器环境。
- **网络与鉴权边界**：
  - 默认仅绑定 `127.0.0.1`（`--host` / `BIO_HEADLESS_HOST`）；
  - 绑定非回环地址（如 `0.0.0.0` 或局域网 IP）时**强制要求**配置 `--token` / `BIO_HEADLESS_TOKEN`，缺失则启动即退出（exit 1）；
  - 配置了 Token 后，除 `GET /api/health` 探活外的所有 `/api/*` 请求必须携带匹配的 `Authorization: Bearer <token>`（常时间比对，缺失或不匹配返回 `401 headless-unauthorized`）。
- **路径边界与自省**：
  - `--workspace-root <dir>` 映射到 `BIO_LOCAL_FILE_ROOTS`，严格约束项目文件读写与导出目录；
  - `GET /api/health` 在 headless 模式下附加 `headless: true` 与脱敏后的 `headlessPolicy` 摘要（绝不输出 token）。

### 5. 单一真相源：OpenAPI 3.1 与 Skills（M2）

- `GET /api/openapi.json` 由当前激活 profile 的 `ToolDescriptor`（`ParamShape`）实时编译，切换套件后即刻更新。
- 扩展 `scripts/gen-ai-tools-manual.mjs --emit-skills` 产出渐进式披露的 `skills/bio-headless/` 与各专业参考（首批 `skills/bio-struct/`），并纳入 `pnpm check:ai-tools` 校验防漂移，避免将数百个工具一次性注入模型上下文。

---

## 被否方案

1. **在 headless 模式下保留内置 `bio-plugin-ai` 聊天助手**：外部 Agent 调 BiO 时再嵌套一层内置 LLM 容易造成递归调用、双倍计费与凭据冗余，必须在无头模式默认剥离。
2. **首期同步实现 MCP（`stdio` + Streamable HTTP）**：引入额外协议栈与 SDK 维护成本，且动态切套件依赖客户端对 `notifications/tools/list_changed` 的兼容性；先做原生 HTTP + OpenAPI + Skills 覆盖面更广、复杂度更低，后续如有明确需求再作为薄壳叠加。
3. **只靠 `--no-open` 启动交互版服务端当作 headless**：仍暴露前端页面、内置 AI 助手与未受控的套件安装路由，且缺少确认策略与非回环鉴权边界。
4. **为了 headless 放宽桌面/浏览器交互模式的安全红线**：破坏 [ADR-0016](0016-llm-as-caller.md) 契约；无头策略必须独立且显式配置。

---

## 实施分期

| 阶段 | 交付内容 | 验收标准 |
| --- | --- | --- |
| **M1** | `bio serve --headless` / `bio --headless`、`HeadlessPolicy`（`--host` / `--token` / `--workspace-root` / `--allow-solve` / `--confirm-policy` / `--[no-]profile-switch` / `--allow-suite-manage`）、剥离内置 AI 与前端静态托管、解耦 `python.*`、补齐 `aluminum`/`timber` 与 `tool-requires-viewport`、`/api/health` 策略摘要 | 无前端、无 `/api/ai/*` 即可启动；支持动态 `POST /api/profile/switch`；非回环无 Token 拒绝启动；确认策略与求解开关单测与真机 HTTP 冒烟通过 |
| **M2** | `GET /api/openapi.json`、`gen-ai-tools-manual.mjs --emit-skills` 产出 `skills/bio-headless/` + `skills/bio-struct/` 并接入 `pnpm check:ai-tools` | OpenAPI 随动态切套件实时变化并通过校验；Skills 与工具清单零漂移 |
| **M3** | `sessionId` 多会话隔离（`X-Bio-Session-Id` + `/api/sessions` + `closeDocument`）、异步 Job API（`POST / GET /api/jobs`、`POST /api/jobs/:id/cancel`）；Docker 镜像暂缓 | 多会话互不串文档（求解中 409 守卫）；异步求解/工具 202 立即返回、支持轮询与真实子进程取消 |
