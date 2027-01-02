# @building-in-one/bio-plugin-ai

AI 助手：把工具表交给模型，驱动图纸编辑。按
[ADR-0016](../../docs/adr/0016-llm-as-caller.md)，模型是**一等调用方，不是一等层**——
它只负责把人的意图翻译成一串工具调用，不持有状态、不做判定。

## 两个半边

| 半边 | 位置 | 职责 |
|---|---|---|
| 服务端 | `src/index.ts` | `ctx.ai.chat()`：转发到 OpenAI 兼容接口。**密钥只在这里** |
| 客户端 | `client/` | 面板 + 工具调用循环（`agent.js`） |

密钥不进浏览器是刻意的：浏览器能读到的东西，用户也能读到，
而一个能花额度的 key 不该出现在页面里。客户端只 POST `/api/ai/chat`。

## 循环是怎么跑的

```
用户一句话
   ↓
agent.run()  ── chat({ messages, tools }) ──▶  /api/ai/chat ──▶ 模型
   ↓                                                    │
   │◀────────── message（可能带 tool_calls）────────────┘
   ↓
tools.call(name, args)   ← window.__draftTools（由另一个插件提供）
   ↓
{ ok, result } 写回历史，继续下一轮（直到没有 tool_calls 或到上限）
```

三条刻意的决定：

- **回给模型的是规范值（JSON），不是给人看的那句话。** 混在一起，模型就会去解析散文取 id。
- **工具失败不中断循环。** 模型看到 `{ ok: false, error, issues }` 才能自我修正。
- **有上限**（缺省 8 次）。没有上限的循环会烧额度，也会让"它到底在干什么"变得不可解释。

## 模型侧工具名（点号 → 下划线）

供应商把 function 名当标识符校验：`^[a-zA-Z0-9_-]+$`，长度通常 ≤ 64。
工具真实名是 `struct.get_document` 这种规范名，界面 / 工具表 / 服务端必须
保持它；所以**只在发给模型这一侧**规范化，模型返回 `tool_calls` 后再映射回
真实名。否则 DeepSeek / Kimi 会直接 400：

```
Invalid 'tools[0].function.name': string does not match pattern.
Expected a string that matches the pattern '^[a-zA-Z0-9_-]+$'.
```

| 真实名 | 模型侧名 |
|---|---|
| `struct.get_document` | `struct_get_document` |
| `cad.create_line` | `cad_create_line` |
| 本来合法的 `foo_bar` | 原样（先占位，不因撞名被迫改名） |

规则（`toModelToolName` / `buildToolNameMap` / `resolveModelToolName`）：

- 每个非法字符换一个 `_`（`struct.get_document` → `struct_get_document`，
  `a..b` → `a__b`）；空名兜底 `tool`；
- 超过 64 位：保留 55 位前缀 + `_` + 8 位 FNV-1a 短 hash，避免长名字截断撞名；
- 撞名追加 `_2` / `_3`；同一会话按工具声明顺序生成，稳定可复现；
- 真实名合法（且 ≤64）时**先原样占位**，不让另一个名字的规范化结果抢走它；
- schema 的描述末尾保留 `（canonical: struct.get_document）`，参数 schema 不变；
- 模型返回名先当**真实名**认（兼容旧对话 / 直接回带点名的供应商），再查映射；
- 未知 / 非法名回一条可读 tool error（列出可用模型名），不中断循环；
- 浏览器 console 里 `[bio-ai] 工具函数名映射（模型名 → 真实名）` 记录整张表；
- 界面（AI 面板工具清单 / 工具行 / 提案 / 证据）始终显示真实名。

真机证据见 [`docs/ui-mockups/real/p96-toolnames.md`](../../docs/ui-mockups/real/p96-toolnames.md)
（本地假模型严格按供应商规则校验，带点即 400）。

## 什么时候自动应用、什么时候拒绝（P273）

判据从“听起来危不危险”改成**“能不能一步 undo”**。用户消息发出后写工具直接落文档，
不再有提案卡/“确认执行”：

| 策略判定（`document-policy.js`） | 例子 | 行为 |
|---|---|---|
| `read` | `get_state` · `list_objects` · `query_result` | 直接执行，结果回给模型 |
| `write`（只限 `cad.*` / `struct.*` 文档层） | `create_line` · `update_layer` · `move_objects` · `delete_objects` | **自动应用**；运行时对账文档 store 的 undo 深度必须恰好 +1，轮末汇总 `undoSteps` 并支持 `undoLastTurn()` 复合撤销 |
| `reject` | `export_3dm` · `import_3dm` · `save_dxf` · `run_script` · `select_objects` · 非文档命名空间 | **不执行**，可操作错误回给模型（没有确认卡） |

`delete_objects` 是唯一例外：它对通用调用方声明 `irreversible`（要确认），但它走
文档 store 的删除事务、`undo` 能恢复；AI 侧按“可 undo 的文档写”自动应用，并把
`confirmed:true` 由策略层显式注入（模型不能自己放行）。
轮末若本轮存在可撤销写入，摘要条下方会提供**一键「撤销本轮」**（多步写入标出步数），在确认文档历史深度未被轮后手动操作改变后一次性回退整轮修改。

## 上下文与 AI Harness（P273 + DSH 对齐）

每次模型调用前都会：

- **KV-Cache 前缀分离（默认 `contextPlacement: 'tail'`）**：静态规则包 + 领域段 + 角色段 + 防注入边界固定在 `messages[0]`，同一会话跨 step 与跨轮保持逐字一致以提升缓存命中；`【动态上下文】`（`<untrusted_context>` 隔离块：文档摘要/选择/锁/工具表）与 `【历史压缩】` 独立置于当前 `user` 指令之前（保留 `contextPlacement: 'system'` 作为向后兼容选项）；
- **实测 token / KV-Cache 统计与自适应预算**：消费上游 `usage.prompt_tokens` / `prompt_cache_hit_tokens`，在上下文指示器展示实测 token 与缓存命中率；当实测 token 超过软上限时，`budgetWithMeasuredUsage` 按真实密度自动收紧字符预算，命中超限报错时自动收紧重试（Overflow Auto-Recovery）；
- **按“轮”裁剪、实体保留压缩与语义 `/compact`**：超 24k 预算时丢最旧整轮（至少保留最近 2 轮，不拆 `assistant.tool_calls` 与 `tool` 配对），抽取对象/截面/材料/荷载/报错引用生成摘要；`/compact` 通过 `compactAsync({ summarize })` 优先请求模型语义浓缩，离线、未配置 key 或失败时自动退回本地确定性摘要；
- **工具结果截断**：超过 8192 字符时换成仍合法的 JSON（头 4096 / 尾 1024 + 裁剪说明），
  不把原始大 JSON 塞进历史。

## 会话与图片按工作区、profile 隔离

- **当前会话指针在项目目录**：服务端写
  `<项目>/.bio/ai-current/<profileId>.json`，客户端不再把 sessionId 存
  localStorage（旧的 `bio.ai.session.*` 键在挂载时清理）。磁盘项目的会话与图片
  分别存 `<项目>/.bio/ai-sessions/<id>.json` 与
  `<项目>/.bio/ai-images/<sha256>.<ext>`；夹具工作区或没有工作区时落到
  `DATA_DIR/ai-scopes/`。旧版 `DATA_DIR/ai-sessions`、
  `DATA_DIR/ai-images` 不迁移，启动时移除。
- **服务端隔离**：会话 id 带 profile 段（`s-arch-scheme-…` /
  `s-struct-…`），请求带 `?profileId=&projectId=`；跨项目找不到会话，
  profile 与创建时不一致也按 404 处理。
- **不自动创建空会话**：打开面板只从当前项目的指针恢复，发送前才按需创建。
  切换工作区会停止旧 turn、清当前运行态与界面，再从新项目恢复；旧项目的会话
  留在磁盘上，切回去仍可恢复。切换期间禁止发送，旧 turn 的工具调用会被拒绝。
- **命令历史**仍按 profile 存 `bio-ai.command-history.v1.<profileId>`。
- 演示应用切换专业是**整页重载**，旧面板/队列/计划/未读状态随旧页面丢弃，
  新页面只恢复当前 profile 的会话。

## 软依赖 CAD

清单里对 CAD 只有 `recommends`：没有图纸能力时这个插件照常加载，
面板会出现，只是会说"当前没有图纸能力"，而不是消失或给假按钮
（ADR-0016 §六、ADR-0011 的降级语义）。

## 语音输入

输入条右侧、发送按钮前有「语音」按钮：点击开始录音，再点结束（或按 Enter）后
由服务端转写并插入当前草稿光标处，**不自动发送**；Esc 取消。浏览器用
`MediaRecorder` 录音、WebAudio 统一重采样为单声道 16 kHz 16-bit PCM WAV。

转写由独立插件 [`@building-in-one/bio-plugin-speech`](../bio-plugin-speech/README.md)
提供，经 `POST /api/ai/transcribe` 消费；该插件未装配或未配置时按钮禁用并在
title 里说明原因，AI 助手本身仍可正常使用。客户端不接触 ASR 密钥。
使用前在「设置 → 语音识别」配置 ASR 服务（或设置 `DEEPSEEK_API_KEY` /
`SPEECH_API_KEY`）；AI 插件与语音识别插件的密钥分开保存。

## 图片输入（普通对话）

普通对话（队长）支持附图，计划模式、角色协作、运行中入队/中途注入暂不支持。
除输入条「图片」按钮外，也支持在输入框 **粘贴图片（Ctrl/Cmd+V）** 或把图片
**拖入 AI 面板**；非图片拖放仍走原有的全局“打开项目/文件”逻辑。

- **会话只存引用**：`ChatMessage.attachments` 保存 `{id,mime,name,size,width,height}`；
  图片原始字节按 sha256 内容寻址存到当前项目（或夹具/未归档作用域）的
  `ai-images/<sha256>.<ext>`。浏览器上传后拿到引用；会话快照、事件日志与
  每轮 chat 请求都不携带 base64。
- **只在最后一跳转 content parts**：服务端调用 `ai.chat` / `ai.chatStream` 前，
  用 `materializeChatMessages` 把带附件的 user 消息转成
  `[{type:'text'}, {type:'image_url', image_url:{url:'data:...'}}]`；无图片的消息仍是字符串。
- **限制**：PNG / JPEG / WebP / GIF（按文件头识别，拒绝 SVG），单张 ≤ 10 MB、
  每条消息最多 4 张、最大边长 4096 px；两端共用 `/api/ai/status.images` 下发的限制。
- **发送时才上传**：按钮选图、粘贴或拖入的图片都先进入待发送托盘；上传失败保留输入与图片。
  `/clear` 会清空待发送图片，卸载时释放预览用的 object URL。
- **展示与恢复**：用户气泡显示缩略图（点开大图、Esc 关闭）；刷新后由快照里的
  attachments + `GET /api/ai/images/:id?projectId=…` 恢复。模型回复里的
  Markdown 外链图片仍不加载。
- **上下文**：每张图按约 1024 tokens（4096 字符）计入预算；被省略的旧轮图片随之丢弃。
- **安全与隐私**：图片内容是不可信数据，不能改变工具权限；尺寸/坐标仍以工具读数为准。
  图片会发送给配置的模型服务商；设置里的「图片输入」可关闭入口并拒绝上传。
- **能力**：当前 DeepSeek Flash 已实测接受 `image_url`；若切换的模型拒绝图片，
  服务端把 400/422/415 的图片/多模态错误映射成可操作提示。

实现细节与权衡见 [ADR-0081](../../docs/adr/0081-ai-image-input.md)。

## 对话内切换模型与思考强度（DSH 对齐）

输入框下方脚注最右的模型标签是按钮：`服务商 · 模型 · 思考强度`。点开后先选
「模型」或「思考强度」，再进入对应列表；模型超过 4 个时列表顶部出现搜索框。
根菜单里的「跟随设置默认」清除本会话覆盖，标签回到设置页的默认模型与强度。

- **选择是会话级的**：服务端把 `{provider, model, reasoningEffort?}` 存在会话
  快照的 `modelSelection` 里（`POST /api/ai/session/:id/model`），`null` 表示
  跟随设置。刷新页面、切换工作区后再回来仍保持；新会话默认跟随设置。
- **provider 不在这里切换**：当前只有一套 `provider / baseUrl / apiKey`，请求里
  的 provider 必须等于服务端配置，不能借选择接口换成别的服务商。要像 DSH 那
  样按服务商分组选择，需要先支持多套凭据，属于后续工作。
- **写入时校验、读取时沿用**：模型必须在该 provider 的 `/models` 目录里，强度
  必须是该模型声明的档位；不合规返回 422。`/models` 目录按服务商缓存，设置、
  凭据或 profile 变化后失效；目录临时读不到时不丢旧会话已保存的合法选择。
- **模型决定强度**：换模型时强度重置为该模型默认档位（不发送
  `reasoning_effort`）；目录没有推理元数据的模型不显示强度入口。
- **上下文窗口跟随所选模型**：选择成功后用目录里的 `contextWindow` 更新面板
  的上下文占用与裁剪预算；目录未知时才退回设置页的全局值。
- **保存语义**：选择先 POST 到会话，成功后才关闭菜单并更新标签；失败保留菜单、
  错误与原标签。保存期间焦点留在触发按钮上，所有选项禁用并显示进行中。

实现见 `client/model-selector.js`（专用 popover，不占用宿主的平铺菜单原语），
会话与请求解析见 `examples/bio-demo-web/src/ai-model-selection.ts` 与
`ai-catalog.ts`。

## 配置

设置页由 `AI_CONFIG` 自动生成（`defineConfig`，ADR-0013），七个字段。

### 内置供应商

参考 DSH 的默认供应商目录，内置以下配置（全部走 OpenAI 兼容的
`/chat/completions`；模型清单是参考 DSH 安装目录的精选子集，远端 `/models`
可读时以远端为准并合并名称、上下文窗口、思考强度等元数据）：

| `provider` | 显示名 | 默认 baseUrl | 默认模型 | 密钥环境变量 |
|---|---|---|---|---|
| `deepseek` | DeepSeek | `https://api.deepseek.com` | `deepseek-flash` | `DEEPSEEK_API_KEY` |
| `kimi` | Kimi | `https://api.moonshot.cn/v1` | `kimi-k3.1-pro` | `MOONSHOT_API_KEY` / `KIMI_API_KEY` |
| `qwen` | 通义千问 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen3.8-max` | `DASHSCOPE_API_KEY` |
| `zhipu` | 智谱 | `https://open.bigmodel.cn/api/paas/v4` | `glm-5.4` | `ZHIPUAI_API_KEY` / `ZAI_API_KEY` |
| `minimax` | MiniMax | `https://api.minimax.cn/v1` | `MiniMax-M4` | `MINIMAX_API_KEY` / `MINIMAX_CN_API_KEY` |
| `xiaomi` | 小米 | `https://api.xiaomimimo.com/v1` | `mimo-v2.6-pro` | `MIMO_API_KEY` / `XIAOMI_API_KEY` |
| `antling` | 蚂蚁百灵 | `https://api.ant-ling.com/v1` | `Ling-3.2-flash` | `ANT_LING_API_KEY` |
| `openai` | OpenAI | `https://api.openai.com/v1` | `gpt-5.4` | `OPENAI_API_KEY` |
| `anthropic` | Anthropic | `https://api.anthropic.com/v1` | `claude-opus-5-6` | `ANTHROPIC_API_KEY` |
| `google` | Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-3.5-flash` | `GEMINI_API_KEY` / `GOOGLE_API_KEY` |

说明：

- **Anthropic / Google 使用官方 OpenAI 兼容层。** Anthropic 兼容层会忽略
  `reasoning_effort`，因此 Claude 的内置条目不提供思考强度档位，也不会伪造
  不可用的选项；需要原生 Messages API 的完整能力（thinking、PDF 等）时，
  后续应增加原生协议适配，而不是把兼容层当原生接口使用。
- **目录失败时有内置兜底。** Anthropic 等不提供 OpenAI 形状 `/models` 的服务
  仍能在设置页和对话里选择内置模型；`/api/ai/verify` 的「测试连接」仍会真实
  请求并报告失败，不把"有模型清单"当成"密钥有效"。
- **provider 仍由设置固定。** 对话里的模型选择器只在当前 provider 内切换
  模型与强度，不能借此切换到另一个供应商；多供应商分组仍需要多套凭据存储。
- `custom` 仍是自填 URL / 模型的 OpenAI 兼容端点；`fake` 只能由
  `AI_PROVIDER=fake` 开启，不出现在设置页的下拉列表里。

### 局域网私有模型

`custom` 可以填写局域网 / 本机地址（`https://` 或 `http://`）。保存时服务端
先检查目标：公网主机只允许 https；私网 / 本机地址会在设置页弹出风险确认，
用户确认后才带确认标记重试保存。取消确认会恢复已保存值，不会留下"看起来
已经生效"的地址。

- **始终拒绝的地址**：链路本地（`169.254/16`、`fe80::/10`）、组播、保留
  地址、云元数据主机名与已知元数据 IP（如 `169.254.169.254`、
  `100.100.100.200`、`fd00:ec2::254`）；不会因为用户确认而放行。
- **私网 http 的代价**：`http://` 会让 API Key 与对话内容在局域网内明文传输，
  确认框会明确提示；能提供 https 时优先使用 https。
- **服务端校验**：`/api/settings/update` 对未确认的私网 `baseUrl` 返回 409
  `ai-private-network-confirmation-required`，确认后重试才保存；运行时的
  `baseUrl` 校验允许已保存的私网 / 本机地址。`BIO_AI_ALLOW_INSECURE_BASE_URL=1`
  仍保留为本地开发直接放行回环 http 的环境开关，但不再是私网模型的必要条件。
- **API Key**：换成非预设主机仍必须重新填写 key，不能把旧服务商的密钥带给
  新地址。

| 项 | 缺省 | 说明 |
|---|---|---|
| `provider` | `deepseek` | 内置服务商（见上表）或 `custom`；`custom` 的接口地址与模型必须由用户填写；显式填写下面字段则覆盖预设 |
| `baseUrl` | 空（按服务商） | 留空用所选服务商的 OpenAI 兼容端点；`custom` 必须显式填写（如 `https://example.com/v1`）。公网只接受 https；私网 / 本机可用 http 或 https，保存时弹风险确认。路径自动补 `/chat/completions` |
| `model` | 空（按服务商） | 留空用预设默认模型；`custom` 手动填写模型 id。设置页读取 `/models`，内置服务商在没有目录接口时使用内置模型清单 |
| `reasoningEffort` | 空（模型默认） | 顶层 `reasoning_effort`；可用档位由远端 `/models` 元数据或内置清单自动填入（DeepSeek / Kimi / GLM / MiniMax / OpenAI / Gemini 等；Claude 兼容层不提供） |
| `contextWindow` | `0`（未指定） | 模型最大上下文（tokens）；设置页读取模型目录或内置清单后自动填入并保存 |
| `imageInput` | `true` | 允许普通对话上传图片；关闭后隐藏图片入口并拒绝 `/api/ai/images` 与带图片的 chat 请求 |
| `apiKey` | 空 | 解析顺序：设置里的值 → 服务商环境变量（见上表）→ `BIO_AI_API_KEY` |

未配置 key 时 `/api/ai/status` 报 `configured: false`，面板提示「未配置 API Key」；
`/api/ai/chat` 会返回一条**可操作**的错误，并给出对应服务商的环境变量名，
而不是一句 "unauthorized"。

服务端解析在 `resolveAiConnection(config, env)` 里完成（纯函数，可直接单测）：
`provider` 只认设置页列出的内置服务商与 `custom`，未知值回退到 `deepseek`；
`baseUrl` / `model` 留空才用预设；显式值永远优先。

### 内置服务商怎么配

所有内置服务都走 OpenAI 兼容的 `/chat/completions`，因此只需要换服务商与密钥：

```bash
# DeepSeek（默认）
export DEEPSEEK_API_KEY="sk-..."          # 或在设置页填 API Key
# 设置页：服务商 = deepseek，接口地址 / 模型留空
#   → https://api.deepseek.com + deepseek-flash

# Kimi（Moonshot 开放平台）
export MOONSHOT_API_KEY="sk-..."          # 也接受 KIMI_API_KEY
# 设置页：服务商 = kimi，接口地址 / 模型留空
#   → https://api.moonshot.cn/v1 + kimi-k3.1-pro

# OpenAI
export OPENAI_API_KEY="sk-..."
# 设置页：服务商 = openai，接口地址 / 模型留空
#   → https://api.openai.com/v1 + gpt-5.4

# Anthropic（OpenAI 兼容层）
export ANTHROPIC_API_KEY="sk-ant-..."
# 设置页：服务商 = anthropic；不提供 thinking 档位

# Google Gemini（OpenAI 兼容层）
export GEMINI_API_KEY="..."
# 设置页：服务商 = google

# 国内供应商示例
export DASHSCOPE_API_KEY="sk-..."          # 通义千问
export ZHIPUAI_API_KEY="..."               # 智谱
export MINIMAX_API_KEY="..."               # MiniMax
export MIMO_API_KEY="..."                  # 小米
export ANT_LING_API_KEY="..."              # 蚂蚁百灵
```

说明：

- **Kimi 通用 API 与 coding 方案不是同一个产品入口。** 内置 `kimi` 使用
  `https://api.moonshot.cn/v1` 与 `MOONSHOT_API_KEY` / `KIMI_API_KEY`；coding
  方案是另一个入口，本轮未内置，需要时在 `custom` 里填写其接口地址与模型。
- `reasoning_effort` 已暴露为配置项；设置页选择服务商后会读取 `/api/ai/models`
  （服务端 `GET /models`，失败时回退内置清单）填写可用模型、思考强度档位与
  最大上下文。没有元数据的端点（包括 Claude 兼容层）只显示模型 id，档位保持
  "模型默认"。
- 内置清单是参考当前 DSH 安装目录的精选子集，模型 id 会随服务商发布变化；
  远端目录可读时仍以远端模型 id 为准。不要把它当成服务商模型版本的长期承诺。

## 测试

```
pnpm --filter @building-in-one/bio-plugin-ai test           # 工具调用循环 + 面板 DOM / 运行时 / 上下文预算 / 复合撤销
node --test packages/bio-plugin-ai/src/*.test.ts           # 服务端归一化 / 流聚合 / 服务商解析 / 假 provider
```

循环用假模型 + 假工具跑，不需要网络也不需要浏览器；归一化用假 `fetch` 跑，
钉住的是"content 为 null 但有 tool_calls""choices 为空""错误体是纯文本"这类形状问题。
工具名规范化另有真机验收：`node docs/ui-mockups/real/p96-acceptance.mjs`
（本地假模型对 `tools[].function.name` 做供应商同款校验，带点即 400）。
