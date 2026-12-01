# P320 安全修复验收（AI baseUrl / 工具策略 / 服务端防护）

- **工作树**：`/home/zhuoju36/software-automation/bio-wt/p320`，分支 `fix-p320`，基线 main `e812d8e1`
- **对应审查报告**：P0 #1（AI `baseUrl` SSRF / API Key 泄露）、P1「AI Harness 与工具边界」中的 `document-policy.js` fail-open、P1「安全与服务端」三条（本地变更接口来源校验、请求体上限、`new URL` / `headersSent`），以及 P2 #5（路由未捕获 `JSON.parse` 返回 500；`/api/system/update/restart` 未走 `shutdown`）。
- **验收脚本**：`node docs/ui-mockups/real/p320-security-acceptance.mjs`
- **验收结果**：**45/45 通过**，日志 `p320-verify-log.txt`

## 一、AI baseUrl SSRF / API Key 泄露（P0）

### 规则（全部 fail-closed）

| 输入 | 结果 |
|---|---|
| `https://api.deepseek.com` / `https://api.moonshot.cn/v1` | 允许（预设） |
| `https://example.com/v1` | 允许（公网 https） |
| `http://…`（含 `http://api.deepseek.com`） | 拒绝（`BIO_AI_ALLOW_INSECURE_BASE_URL=1` 时仅放行回环） |
| `127.0.0.1` / `localhost` / `[::1]`（http 或 https） | 默认拒绝；显式开关下放行 |
| 10/8、172.16/12、192.168/16、100.64/10、169.254/16（含 `169.254.169.254`）、0/8、组播/保留段 | 拒绝 |
| `::1`、`fe80::/10`、`fc00::/7`、`ff00::/8`、IPv4-mapped、NAT64 / 6to4 内嵌私网 | 拒绝 |
| `metadata.google.internal` 等元数据主机名 | 拒绝 |
| 解析到私网地址的公网域名 | 拒绝（发请求前 DNS 校验） |
| 3xx 重定向 | 拒绝（`redirect: 'manual'`，不把 `Authorization` 发给 Location） |

### 密钥不跟随 baseUrl

`resolveAiConnection` 以**预设 host** 为界：

- 未改 host（含同 host 不同路径）→ 仍按原规则从环境变量读 key；
- 改到非预设 host → **只认显式填写的 `apiKey`**；旧配置 / `DEEPSEEK_API_KEY` / `BIO_AI_API_KEY` 一律不继承，`configured=false`，强制重输；
- 设置保存层再加一道：AI 的 `patch` 含 `baseUrl` 且不含 `apiKey` 时自动追加 `apiKey: ''`，清掉上一次的显式 key（对应 `src/ai-settings.ts`），避免“只改地址、旧 key 跟着走”；
- `baseUrl` 非法时 `baseUrlError` 非空、`apiKey` 清空，`chat` / `chatStream` / `verify` 在发请求前拒绝；
- `/api/ai/status` 下发 `baseUrlError`（不含密钥），`/api/ai/verify` 优先报地址问题（400）。

### 已知残余（需产品决策）

- DNS 校验与实际连接之间存在理论 TOCTOU 窗口（校验后 DNS 再解析）；彻底关闭需要把 fetch 换成带自定义 `lookup` 的 socket/Agent（当前依赖没有 `undici` 直连）。当前已挡住报告中的 rebinding / 私网 / 元数据形态。
- 为兼容本地开发，显式设置 `BIO_AI_ALLOW_INSECURE_BASE_URL=1` 会放行回环 http；生产不应设置。

## 二、`document-policy.js` fail-open（P1）

`classifyToolAccess` 的判定顺序改为：

1. 求解工具（`struct.run*`）→ 拒绝；
2. `REJECT_NAME_PATTERNS`（导出 / 导入 / 存盘 / 脚本 …）→ 拒绝；
3. `SESSION_ONLY_TOOLS`（网格 / 选择 / SDF / 块编辑 …）→ 拒绝；
4. `impact` 缺失 / 未知 → 拒绝（不再按可写放行）；
5. `impact === 'read'` → 放行；
6. `irreversible` 非白名单 → 拒绝；非文档命名空间 → 拒绝。

新增会话态工具：`cad.sdf_create_primitive`、`sdf_combine`、`sdf_transform`、`sdf_set_resolution`、`sdf_set_bounds`、`sdf_select`、`sdf_delete`、`cad.open_block_definition`、`cad.cancel_block_edit`。
`cad.sdf_to_mesh` 确实写文档（一条 undo），仍按文档写放行。
只读角色（planner / reviewer）的 `filterReadOnlyTools` 也复用同一策略：声明 `read` 的 `cad.export_dxf` / 会话工具不再出现在只读工具表里。

## 三、服务端（P1 / P2）

### 请求体上限（流式，不信任 Content-Length）

- 新增 `src/body-limit.ts`：逐块累计，默认 **32 MiB**，`BIO_MAX_BODY_BYTES` 可覆盖；
- DXF / S2K / Solid 路由继续使用自己的更大上限（DXF/S2K 由 `MAX_DXF_BYTES` / `MAX_S2K_BYTES` 推导，并显式传给 `readBody(request, limit)`）；
- 超限 → `413 {error:{code:'request-body-too-large'}}`；chunked、谎报 Content-Length 同样截断（验收覆盖）。

### 本地变更接口来源守卫

- 新增 `src/local-request-guard.ts`；所有变更类（POST/PUT/PATCH/DELETE）`/api/*` 在路由前统一校验：
  - `Host` 必须是 `127.0.0.1` / `localhost` / `[::1]`（DNS rebinding → 403）；
  - `Origin` 必须是回环来源，`null` / 非 http(s) 拒绝；
  - `Sec-Fetch-Site` 只接受 `same-origin` / `none`；
  - 浏览器请求带 body 必须是 `application/json` / `application/octet-stream`（跨站 no-cors 简单类型 → 415）；
  - 不带 `Origin` / `Sec-Fetch-Site` 的 curl / 本机脚本继续可用（不再强制 Content-Type）。
- 覆盖报告点名的 `/api/system/update/restart`、`/api/profile/switch`、`/api/plugins/toggle`、`/api/tools/call`、`/api/workspace/roots`、`/api/settings/update` 等全部变更端点。

### URL / headersSent / JSON.parse

- `new URL(...)` 移入 `try`：畸形 Host → `400 invalid-request-url`，不再产生未处理拒绝；
- `json()` 走 `writeJsonResponse`：`headersSent` 后不再 `writeHead(500)`（避免 `ERR_HTTP_HEADERS_SENT`）；
- 路由层请求体 JSON 统一走 `readJsonBody()`：空 body = `{}`，坏 JSON → `400 invalid-json`。
  本树实际清点：**9 处** handler 级未捕获 `JSON.parse`（审查报告记 11 处，按 `e812d8e1` 本树逐行核对为 9 处），已全部收口；验收覆盖 12 条坏 JSON 路由（含 `/api/draft/*`、`/api/settings/*`、`/api/tools/call`、`/api/ai/chat`、`/api/struct/import-*`）。
- `/api/system/update/restart` 现在先 `shutdown()` + `server.closeAllConnections()` 再退出，且跨站请求被 403 拦下。

### 日志

- 全局 catch 只记录错误 `message`，不打印请求头 / body；AI 状态、verify 不回显 key；验收断言 `/api/ai/status` 全文不含 `sk-`。

## 四、验证

```bash
pnpm run build
pnpm run typecheck
pnpm run check:styles
node --test packages/bio-plugin-ai/src/*.test.ts
node --test packages/bio-plugin-ai/client/*.test.js packages/bio-plugin-ai/client/test/*.test.js
node --test examples/bio-demo-web/src/*.test.ts
node docs/ui-mockups/real/p320-security-acceptance.mjs   # 45/45
node docs/ui-mockups/real/p235-acceptance.mjs
node docs/ui-mockups/real/p273-acceptance.mjs
node docs/ui-mockups/real/p296-acceptance.mjs
```

回归结果见 `p235-verify-log.txt` / `p273-verify-log.txt` / `p296-verify-log.txt`。

### 回归脚本的两处基线修正（不是产品回归）

1. `p273`：断言 `!systemText.includes('【动态上下文】')` 会误伤领域段正文——`arch-domain.js` / `struct-domain.js` 本身就会*提到*“每次回答前先读【动态上下文】”。改为只判动态**区块**（`【动态上下文】\n<untrusted_context>`）不进入静态 system 前缀；修正后 **92/92 PASS**。
2. `p296`：P318 起钢结构对话框迁到 `bio-ui` 的 `DialogShell`（根 class `bio-steel-dialog-shell`），旧断言还在找 `.bio-steel-dialog` / `.bio-steel-foot`，点击后必然超时。更新为 shell 根选择器 + 作用域内 `getByRole('button')`；这是对齐现有 UI 的测试修正。

## 五、未修 / 需产品决策

- 本任务只覆盖审查报告里的安全项；P0 #2–#6（femrs 委托、钢结构缓存、抗震宽厚比、OCCT sidecar、glTF DAG）与 P1 其它条目不在本工作树范围内。
- 代理环境：校验针对最终请求 URL，并拒绝 3xx；不主动读取 `HTTPS_PROXY`（Node fetch 默认不读），因此代理不是绕过面；若要支持企业代理需显式实现并重复校验。
- 本地开发回环 http 只能通过环境变量显式开启；是否长期保留该开关需产品确认。
