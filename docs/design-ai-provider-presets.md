# 设计记录：AI 助手多大模型服务商预设扩展

- **状态**：待实施记录（Plan Draft）
- **目标模块**：`packages/bio-plugin-ai`、`examples/bio-demo-web`
- **现状基线**：`packages/bio-plugin-ai/src/index.ts` 中 `PROVIDER_PRESETS` 目前仅包含 `deepseek` 与 `kimi`，底层通过 OpenAI 兼容接口（`POST {baseUrl}/chat/completions` 流式 Tool Calling）与 `GET {baseUrl}/models` 连接校验通信。

---

## 1. 拟增补的服务商预设清单（约 8–9 个主流 + 通用兜底）

### 1.1 第一批（零底层协议改动，复用现有 OpenAI 兼容链路）

| 区域 | 服务商 ID | 显示名 | 默认 `baseUrl` | 密钥环境变量 | 说明 |
|---|---|---|---|---|---|
| 中国 | `deepseek`（已有） | DeepSeek | `https://api.deepseek.com` | `DEEPSEEK_API_KEY` | 现有默认 |
| 中国 | `kimi`（已有） | Kimi（Moonshot） | `https://api.moonshot.cn/v1` | `MOONSHOT_API_KEY`, `KIMI_API_KEY` | 现有预设 |
| 中国 | `qwen` | 通义千问（阿里云百炼） | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `DASHSCOPE_API_KEY` | 兼容 `/models` 与 Function Calling |
| 中国 | `glm` | 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` | `ZHIPU_API_KEY`, `BIGMODEL_API_KEY` | 原生兼容 OpenAI `/v4` 与 Tool Calling |
| 中国 | `doubao`（可选） | 火山方舟（豆包） | `https://ark.cn-beijing.volces.com/api/v3` | `ARK_API_KEY` | 模型栏常填接入点 `ep-...` 或官方 Model ID |
| 美国 | `openai` | OpenAI | `https://api.openai.com/v1` | `OPENAI_API_KEY` | OpenAI 协议标准参考实现 |
| 美国 | `gemini` | Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | `GEMINI_API_KEY` | 走官方 OpenAI 兼容端点 |
| 聚合 | `openrouter` | OpenRouter | `https://openrouter.ai/api/v1` | `OPENROUTER_API_KEY` | 单一 Key 可调度 Claude / GPT / Gemini 等多模型 |
| 美国 | `xai`（可选） | xAI (Grok) | `https://api.x.ai/v1` | `XAI_API_KEY` | 原生 OpenAI 兼容 |
| 通用 | `custom` | 自定义（OpenAI 兼容 / Ollama / vLLM） | 空（由用户填写） | 仅配置内 Key 或 `BIO_AI_API_KEY` | 避免改用自定义网关或本地 `127.0.0.1` 时误继承其它服务商环境变量 Key |

### 1.2 第二批（原生 Anthropic Claude 协议适配）

- **目标**：直连 `https://api.anthropic.com`（`ANTHROPIC_API_KEY`）。
- **改动点**：在 `bio-plugin-ai` 增加轻量 `protocol: 'openai' | 'anthropic'` 分支：
  - 鉴权头改用 `x-api-key` + `anthropic-version`；
  - 适配 `/v1/messages` 请求/流式响应与 `tool_use` / `tool_result` 格式；
  - 结合 `bio-plugin-ai` 现有的静态系统提示词冻结分段，接入 Anthropic Prompt Caching（`cache_control`）以降低多轮工具循环输入成本。

---

## 2. 实施前必须核对的工程检查项

1. **逐家实测长工具表兼容性**：验证各服务商在 250+ 工具 Schema 下的 `tool_calls` 流式分片、`usage` 统计及 `GET /models` 探测表现；
2. **默认模型 ID 时效性核对**：实施代码时对照各服务商当期官方 API 文档核实默认 `model` 字段，同时保留“用户留空走预设、手填即覆盖”的设计；
3. **安全基线不变**：保持 [base-url.ts](../packages/bio-plugin-ai/src/base-url.ts) 的 `https://` 与私网 SSRF 校验，本地 Ollama / vLLM 仍需显式启用 `BIO_AI_ALLOW_INSECURE_BASE_URL=1`。
