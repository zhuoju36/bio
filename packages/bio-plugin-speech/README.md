# @building-in-one/bio-plugin-speech

AI 助手语音输入的**服务端语音识别（ASR）provider**。

## 边界

- 麦克风、录音、转写结果插入草稿、按钮状态属于 `bio-plugin-ai` 的输入条；
- 本插件只做 `WAV -> text`，不依赖 AI 插件，也不注册任何 UI；
- 密钥只在服务端，设置页由 `static Config` 自动生成；
- 不读取 AI 助手的密钥；语音识别与 AI 助手各自保存配置；
- 默认走 DeepSeek 语音接口；`custom` 走 OpenAI 兼容的 `/audio/transcriptions`；
- 模型/原生运行时不在本包内；当前是云端 provider，本地模型可以在同一个服务边界后增加。

## 配置（设置 → 语音识别）

| 字段 | 缺省 | 说明 |
|---|---|---|
| `provider` | `deepseek` | `deepseek`：`/v1/tools/asr`；`custom`：OpenAI 兼容 `/audio/transcriptions` |
| `baseUrl` | 空 | DeepSeek 留空默认 `https://api.deepseek.com`；custom 必须填写；默认只允许 https，本地回环需显式开关 |
| `model` | `whisper-1` | 仅 custom 使用；DeepSeek 自动识别，不需要模型 |
| `apiKey` | 空 | DeepSeek 可回退 `DEEPSEEK_API_KEY`；custom 可回退 `SPEECH_API_KEY`；密钥不会下发浏览器 |
| `timeoutSeconds` | `30` | 包含上传与等待识别的整次超时 |

本地开发若需要 `http://127.0.0.1` 的自定义 ASR 服务，部署方须显式设置
`BIO_SPEECH_ALLOW_INSECURE_BASE_URL=1`。回环与私网地址、DNS rebinding、
重定向都按 fail-closed 处理。

## 宿主接口

宿主（`examples/bio-demo-web`）通过 `ctx.speech` 取服务，并提供：

- `GET /api/ai/status` 的 `speech` 字段：`available / provider / providerLabel / reason / maxDurationSeconds / maxBytes`；
- `POST /api/ai/transcribe`：接收 **规范 WAV**（单声道、16 kHz、16-bit PCM，≥44 字节，最长 120 秒、8 MiB），返回 `{ text, durationMs?, audioSeconds }`。

音频只在内存中流转，不落盘、不写日志；上游错误只映射可读原因，不回显密钥或上游正文。

## 测试

```bash
node --test src/*.test.ts       # provider / WAV / 错误分类
node --test client/*.test.js    #（在 bio-plugin-ai 包）语音输入条与浏览器侧 WAV 编码
node docs/ui-mockups/real/voice-input-acceptance.mjs  # 真机：录音 → mock ASR → 插入草稿
```
