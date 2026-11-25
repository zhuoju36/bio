# P73 验收：AI 插件 LLM provider 设置（DeepSeek / Kimi）

- 分支：`feat-ai-provider`
- 基线：`9b3fa32`
- 工作目录：`/home/zhuoju36/software-automation/bio-wt/ai-provider`
- 验收时间：2026-11-25
- 演示地址：`http://127.0.0.1:5173/`（Playwright Chromium 真机）
- 实现提交：
  - `9b56200` provider 配置契约 + 连接解析（`PROVIDER_PRESETS` / `resolveAiConnection`）
  - `8a91d69` `/api/ai/status` 增加 provider/providerLabel，面板显示「服务商 · 模型」
  - `8bf0c30` README 配置表 + DeepSeek/Kimi 配置示例
  - `bf20f92` 服务商解析 10 条 + 面板状态栏 1 条测试

## 1. 目标与裁决

按官方最新文档对齐 DeepSeek 与 Kimi（Moonshot）的端点、默认模型与 API Key
环境变量，并让设置页能选服务商；不实际调用真实 LLM，验收用 curl/status 与
假 fetch 单测。

## 2. 最终 provider 预设（附文档出处）

| 服务商 | OpenAI 兼容 base_url | 默认模型 | 其他可选模型 | 密钥环境变量 |
|---|---|---|---|---|
| DeepSeek | `https://api.deepseek.com` | `deepseek-flash`（= DeepSeek-V4.1-Flash-1017） | `deepseek-v4-pro` | `DEEPSEEK_API_KEY` |
| Kimi | `https://api.moonshot.cn/v1` | `kimi-k3.1-pro` | `kimi-k3.1-pro-highspeed`、`kimi-k3` | `MOONSHOT_API_KEY`（也接受 `KIMI_API_KEY`） |

文档出处（2026-11-25 抓取）：

- DeepSeek：<https://api-docs.deepseek.com/zh-cn/index.html> —— base_url
  `https://api.deepseek.com`，模型 `deepseek-flash` / `deepseek-v4-pro`，
  curl 示例使用 `DEEPSEEK_API_KEY`；`thinking` / `reasoning_effort` 是该页
  请求体参数（本轮不暴露，见遗留）。
- Kimi 快速开始：<https://platform.kimi.com/docs/get-api-key> ——
  OpenAI SDK 示例 `base_url="https://api.moonshot.cn/v1"`，模型
  `kimi-k3.1-pro`，环境变量 `MOONSHOT_API_KEY`。
- Kimi API 概述：<https://platform.kimi.com/docs/api/overview> ——
  服务地址 `https://api.moonshot.cn`，OpenAI 兼容 base_url
  `https://api.moonshot.cn/v1`，鉴权 `Authorization: Bearer $MOONSHOT_API_KEY`。
- Kimi 模型列表：<https://platform.kimi.com/docs/models> ——
  `kimi-k3.1-pro`、`kimi-k3.1-pro-highspeed`、`kimi-k3`。
- Kimi Codex 接入文档：<https://platform.kimi.com/docs/guide/codex-kimi> ——
  仍用 `https://api.moonshot.cn/v1`，但把 Codex 侧环境变量写成
  `KIMI_API_KEY`。因此插件接受两者，按文档优先 `MOONSHOT_API_KEY`。

**关于 coding 端点**：任务描述里提到的
`https://api.kimi.com/coding/v1` + `KIMI_API_KEY` **没有出现在本轮抓取的
platform.kimi.com 公开文档**中；当前文档给出的通用 API 是
`https://api.moonshot.cn/v1`。因此本轮不把 coding 端点做成第三预设，
需要时直接在「接口地址」显式填写（显式值优先）。

## 3. 解析顺序（`resolveAiConnection(config, env)`）

1. `provider`：只认 `kimi`，其余（缺省 / 未知 / 大小写不符）一律按 `deepseek`
   ——未配置时保持旧行为。
2. `baseUrl`：显式值优先（去掉尾部 `/`）；留空用服务商预设。
3. `model`：显式值优先；留空用服务商预设。
4. `apiKey`：`config.apiKey` → 服务商环境变量
   （DeepSeek `DEEPSEEK_API_KEY`；Kimi `MOONSHOT_API_KEY`，再 `KIMI_API_KEY`）
   → 最终兜底 `BIO_AI_API_KEY`。
5. 缺 key 的 `/api/ai/chat` 错误按服务商点名环境变量，例如：
   - DeepSeek：`缺少模型 API Key：… DEEPSEEK_API_KEY … BIO_AI_API_KEY`
   - Kimi：`缺少模型 API Key：… MOONSHOT_API_KEY 或 KIMI_API_KEY … BIO_AI_API_KEY`

## 4. `/api/ai/status` 新形状

```jsonc
// 装了 AI 插件
{
  "configured": true,
  "provider": "deepseek",        // 新增
  "providerLabel": "DeepSeek",   // 新增（面板显示名）
  "model": "deepseek-flash"
}

// 当前 profile 没装 AI 插件
{
  "configured": false,
  "provider": null,
  "providerLabel": null,
  "model": null,
  "reason": "当前 profile（…）没有装配 AI 插件。"
}
```

面板有 key 时显示「服务商 · 模型」（如 `DeepSeek · deepseek-flash`、
`Kimi · kimi-k3.1-pro`）；未配置 key 仍显示「未配置 API Key」；旧状态缺
`provider` 字段时退回「模型：…」。

## 5. 真机验收结果（35 项全部通过）

完整日志见 [p73-ai-provider-log.txt](p73-ai-provider-log.txt)，脚本
[p73-acceptance.mjs](p73-acceptance.mjs)。演示服务使用隔离数据目录
`/tmp/p73-bio-data`，不影响用户的 `~/.bio`。

### 5.1 设置页契约

![设置页](p73-ai-provider-settings.png)

- 「服务商」是下拉，选项 `deepseek` / `kimi`，默认 `deepseek`，有说明
  「决定下面接口地址 / 模型 / 密钥环境变量的默认值…」；
- 「接口地址」「模型」「API Key」三个字段默认空串，各自显示说明；
- 接口地址说明同时列出 DeepSeek `https://api.deepseek.com` 与 Kimi
  `https://api.moonshot.cn/v1`；模型说明列出 `deepseek-flash` 与
  `kimi-k3.1-pro`。

### 5.2 存盘后 status（curl 断言）

| 操作 | curl `/api/ai/status` 结果 |
|---|---|
| 初始（无 key） | `{"configured":false,"provider":"deepseek","providerLabel":"DeepSeek","model":"deepseek-flash"}` |
| 设置里填假 key（仅让 configured=true，不调真实 LLM） | `{"configured":true,...,"model":"deepseek-flash"}` |
| 显式填 `model=demo-model` | `model":"demo-model"`（显式覆盖） |
| 切 provider 到 kimi（显式 model 未清空） | `{"provider":"kimi","providerLabel":"Kimi","model":"demo-model"}` |
| 清空显式 model | `{"provider":"kimi","providerLabel":"Kimi","model":"kimi-k3.1-pro"}` |
| 切回 deepseek | `{"provider":"deepseek","providerLabel":"DeepSeek","model":"deepseek-flash"}` |

切换 provider 后，设置页里已填的「接口地址」「模型」「API Key」**原样保留**
（字段独立）：验收中先填 `https://example.invalid/v1` / `demo-model`，
切到 kimi 后三格值不变；再清空覆盖才落到 Kimi 默认模型。设置保存即时生效
（服务端热更新，不需要重启）。

### 5.3 AI 面板

![AI 面板](p73-ai-provider-panel.png)

面板抽屉头显示 `DeepSeek · deepseek-flash`；切到 kimi 并重新加载页面后显示
`Kimi · kimi-k3.1-pro`。验收全程浏览器控制台 0 错误。

## 6. 验证命令与结果

| 命令 | 结果 |
|---|---|
| `pnpm run build` | 通过 |
| `pnpm test` | 通过：4 组共 3846 项，**3823 pass / 23 skipped / 0 fail** |
| `node --test packages/bio-plugin-ai/src/*.test.ts` | **17 pass / 0 fail**（既有 7 + 新增 10） |
| `node --test packages/bio-plugin-ai/test/*.test.js` | **17 pass / 0 fail**（工具循环，既有断言未放宽） |
| `node --test packages/bio-plugin-ai/client/test/*.test.js` | **10 pass / 0 fail**（既有 9 + 新增状态栏 1） |
| `pnpm run typecheck` | 通过（21 个 tsconfig.test.json + 各包 `tsc --noEmit`） |
| `node scripts/i18n-coverage.mjs` | **61.0%**（1575 / 2581；新增说明在服务端 `AI_CONFIG`，不在 client 扫描口径内） |
| `node docs/ui-mockups/real/p73-acceptance.mjs` | **35 项，通过 35，失败 0**；控制台 0 错误 |

## 7. 遗留 / 已知限制

1. **coding 端点未作为第三预设**：`https://api.kimi.com/coding/v1` 未在
   当前 platform.kimi.com 公开文档中出现，不猜测；需要时用「接口地址」显式
   填写。若官方后续明确该端点，再加第三预设并补环境变量。
2. **面板状态在设置保存后需要刷新页面才更新**：服务端与
   `/api/ai/status` 是即时生效的（curl 已证明），但面板在挂载时读一次状态；
   验收里切 provider 后重新加载页面才看到抽屉头变化。若要求"不刷新立即变"，
   需要宿主补一个设置变更事件给面板订阅（本轮未改宿主契约）。
3. **DeepSeek 的 `thinking` / `reasoning_effort` 未暴露**：当前插件只转发
   `messages` + `tools`，不替用户选推理强度；要支持需在 `ChatRequest` 上
   增加显式参数并在面板提供入口。
4. **已保存旧默认值的实例不会自动迁移**：如果用户以前在设置里保存过
   `model: deepseek-chat` / 显式 `baseUrl`，显式值仍然优先；需要清空该字段
   （或恢复默认）才会使用新的 `deepseek-flash` 预设。本轮不做静默改写。
5. 验收用假 key `sk-p73-dummy-not-used` 只为显示 `configured: true` 与
   「服务商 · 模型」，**没有发起任何真实 LLM 请求**，也没有伪造 API 响应。
