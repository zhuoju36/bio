---
name: bio-headless
description: Use BiO (Building in One) in native HTTP headless mode without UI or built-in AI assistant — start the server, authenticate, dynamically switch Bundles/Profiles, inspect OpenAPI/tools, and invoke server tools safely.
---

# BiO Headless HTTP API（自动生成，请勿手改）

> 由 `scripts/gen-ai-tools-manual.mjs --emit-skills` 生成（ADR-0078）。
> Headless 模式仅暴露纯服务端 HTTP API，**不托管前端静态页面（`/` → 404）**，也**不装载内置 AI 助手（`/api/ai/*` → 404）**，避免外部 Agent 嵌套/递归调用。

## 1. 启动无头服务端

```bash
# 本机回环启动（默认 127.0.0.1:5199，允许动态切换已安装 Bundle、允许求解、内存修改自动放行）
bio serve --headless --profile struct --allow-solve --confirm-policy reversible-auto

# 绑定非回环地址（如容器/局域网）时必须配置 Bearer Token
bio serve --headless --host 0.0.0.0 --port 5199 --token "$BIO_HEADLESS_TOKEN" --workspace-root /workspace
```

常用启动策略开关：
- `--allow-solve`（`BIO_ALLOW_AGENT_SOLVE=1`）：放行 `struct.run` / `struct.run_staged` 经正式求解后端执行（默认关闭，返回 403）。
- `--confirm-policy require|reversible-auto|all-auto`：变更确认策略（默认 `require`；`reversible-auto` 自动放行内存建模，写盘仍需顶层 `confirmed: true`）。
- `--no-profile-switch`：禁止运行时 `POST /api/profile/switch`（默认允许在已安装 Bundle 间动态切换）。
- `--allow-bundle-manage`：允许 HTTP 触发 `POST /api/bundles/{install,update,remove}`（默认关闭，建议先用 `bio bundle install` 预装）。

## 2. 核心 HTTP 接口

| 接口 | 说明 |
| --- | --- |
| `GET /api/health` | 探活与脱敏策略自省（无需 Token，返回 `headless: true` 与 `headlessPolicy`） |
| `GET /api/profile` | 查询当前激活的 profile、已装配插件与 `capabilities` |
| `GET /api/bundles` | 列出内置与已安装 Bundle（可切换目标） |
| `POST /api/profile/switch` | 动态切换工作台 Profile `{"profileId":"struct","confirm":true}`；响应带新 `toolCount`，切换后必须重拉 `/api/tools` |
| `GET /api/tools` | 获取当前激活 profile 暴露的服务端工具清单 |
| `GET /api/openapi.json` | 获取当前激活 Profile 的 OpenAPI 3.1.0 Schema（切换工作台后实时更新） |
| `POST /api/tools/call` | 执行服务端工具：`{"name":"...","arguments":{},"confirmed":true}` |
| `GET / POST /api/sessions`、`DELETE /api/sessions/:id` | 多会话隔离管理；在请求头带 `X-Bio-Session-Id: <id>` 切换独立文档与历史 |
| `POST / GET /api/jobs`、`GET /api/jobs/:id`、`POST /api/jobs/:id/cancel` | 异步长任务（`kind: "solve" \| "tool"`，立即返回 202，避免长求解超时断开） |

## 3. 调用约定与错误处理

- 启用了 `--token` 时，除 `GET /api/health` 外所有 `/api/*` 请求均需携带请求头 `Authorization: Bearer <token>`。
- **领域失败返回 HTTP 200 `{ ok: false, error: { code: "tool-failed", message, issues } }`**，请读取 `issues` 自修正参数重试。
- **权限/边界拒绝返回 4xx**：`401 headless-unauthorized`、`403 tool-confirmation-required`（需顶层 `confirmed: true`，不能放进 `arguments`）、`403 tool-solve-user-only`、`403 tool-requires-viewport`（依赖浏览器的视口工具在 headless 不可用）、`404 headless-ai-disabled` / `headless-ui-disabled`。

## 4. 零依赖辅助脚本（`scripts/bio_call.py`）

```bash
export BIO_URL=http://127.0.0.1:5199
export BIO_HEADLESS_TOKEN=your-secret   # 未设 token 时可省略
python3 skills/bio-headless/scripts/bio_call.py health
python3 skills/bio-headless/scripts/bio_call.py switch struct --confirm
python3 skills/bio-headless/scripts/bio_call.py session-new agent-1
python3 skills/bio-headless/scripts/bio_call.py --session agent-1 tools
python3 skills/bio-headless/scripts/bio_call.py --session agent-1 call struct.validate "{}"
python3 skills/bio-headless/scripts/bio_call.py --session agent-1 job-solve
python3 skills/bio-headless/scripts/bio_call.py job <job_id>
```

## 5. 专业领域 Skill 索引

- **结构工程（默认 138 个无头服务端工具）**：见 [`../bio-struct/SKILL.md`](../bio-struct/SKILL.md)（按需读取 `references/`，不要一次性注入全部工具）。
- **多高层结构 Addon（可选，另有 4 个工具）**：默认 `struct` profile 不包含；安装 `@building-in-one/bio-bundle-addon-struct-multistory` 后才会出现在 `GET /api/tools`。
