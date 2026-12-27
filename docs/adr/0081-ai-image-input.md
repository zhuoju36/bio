# ADR-0081：AI 助手的图片输入

- **状态**：已实施（MVP：队长普通对话；已补充输入框粘贴 / AI 面板拖放；计划模式 / 角色协作 / 队列附图不做）
- **日期**：2026-12-26
- **影响**：`bio-plugin-ai`（服务端类型/配置、客户端面板/运行时/上下文预算）、`examples/bio-demo-web`（图片存储/上传/读取路由、chat 消息解析与转换、会话快照）。**不改变工具循环、工具 schema、求解与既有文本对话协议。**
- **关联**：[ADR-0016](0016-llm-as-caller.md)（模型是一等调用方）、[ADR-0039](0039-ai-session-runtime-and-roles.md)（会话/运行时/计划）、[ADR-0078](0078-headless-ai-api-and-skills.md)（无头 AI 接口）

---

## 背景

用户要求在 AI 助手里上传图片，用于理解和定位图纸/模型中的问题。当前链路有多处
**“content 只能是字符串”** 的强假设：

- `ChatMessage.content` 是 `string | null`；服务端请求解析只保留字符串；
- 会话快照归一化同样丢弃非字符串 content；
- 模型请求把消息原样发给 OpenAI 兼容接口；
- 客户端上下文预算、轮次裁剪、摘要与恢复全部按字符串处理；
- 供应商模型能力没有统一元数据，`/models` 不提供视觉能力字段。

直接把 base64 塞进消息会让每轮请求、会话 JSON、事件日志都重复携带整张图；
需要把 **“会话里的图片引用”** 与 **“发给模型时的图片数据”** 分层。

本 ADR 的第一批覆盖**普通对话（队长）附图**；第二阶段已补充输入框粘贴与
AI 面板拖放（见 §8）。仍不做截图当前视图、图片 GC、EXIF 清理、客户端重采样，
也不支持计划模式/角色/队列附图。

---

## 决策

### 1. 会话只存附件引用，原始字节按内容寻址存服务端

```ts
interface ChatImageAttachment {
  id: string          // <sha256>.<png|jpg|webp|gif>
  mime?: string
  name?: string       // 仅展示；绝不参与磁盘路径
  size?: number
  width?: number
  height?: number
}

interface ChatMessage {
  role: ChatRole
  content: string | null
  attachments?: readonly ChatImageAttachment[]   // 只有 user 允许
  tool_calls?: readonly ToolCall[]
  tool_call_id?: string
}
```

- 存储位置：`DATA_DIR/ai-images/<sha256>.<ext>`；同内容去重，原子写（临时文件 + rename）。
- 格式只接受 **PNG / JPEG / WebP / GIF**，按文件头嗅探（不信任客户端 mime/扩展名），
  从中读取宽高；**拒绝 SVG**（避免脚本与 XSS）。
- 限制：单张 ≤ 10 MB、每条消息最多 4 张、最大边长 4096 px；错误返回统一
  `{ok:false,error:{code,message}}`，前端按 `/api/ai/status.images` 下发的限制做本地预检。
- 文件名只保留 basename 并截断，纯展示。
- 未做自动清理：旧轮被裁掉或用户 `/clear` 后，服务端文件可能成为孤儿；后续可按
  快照引用扫描 GC。

### 2. 上传/读取端点使用原始字节

- `POST /api/ai/images?name=<encoded>`：请求体是图片原始字节，`Content-Type:
  application/octet-stream`；服务端嗅探、校验、保存后返回 `{ok:true,image}`。
  用原始字节而非 base64 JSON，避免额外膨胀，也无需放宽本地变更守卫的 Content-Type 白名单。
- `GET /api/ai/images/<id>`：按 id 返回图片字节，带 `X-Content-Type-Options: nosniff`
  与正确的 `Content-Type`；id 必须是内容寻址形状，路径穿越形状直接 400。
- `POST` 在 profile 未装配 AI、`imageInput=false`、`configured=false` 时分别给出
  可读错误，不保存文件。
- 浏览器不直接访问供应商；上传的图片只进入本机数据目录，随后由服务端发往配置的模型服务商。

### 3. 仅在调用供应商前转成 content parts

`materializeChatMessages` 在 `/api/ai/chat` 与 `/api/ai/chat/stream` 调用
`ai.chat` / `ai.chatStream` 前执行：

- 只转换带附件的 `user` 消息；文本在前、图片在后：
  ```json
  {
    "role": "user",
    "content": [
      { "type": "text", "text": "看看这张图" },
      { "type": "image_url", "image_url": { "url": "data:image/png;base64,..." } }
    ]
  }
  ```
- 无图片消息保持字符串；`attachments` 字段不发给模型；
- 允许“空文本 + 有图片”的 user 消息；
- 附件缺失（文件被清理/手工删除）返回带 id 的可读错误，流式路由在
  `writeHead(200)` **之前**返回普通 HTTP 错误；
- 客户端不能提交 content 数组或 base64；`parseChatStreamBody` 会拒绝，
  并要求只有 user 消息带附件。

类型上拆成 `ChatMessage`（逻辑消息）与 `ProviderChatMessage`（供应商边界），
避免 OpenAI content 数组渗入历史裁剪、摘要、会话存储。

### 4. 当前模型已实测支持，但仍保留能力开关与错误映射

- 对 DeepSeek `deepseek-flash` 实测发送 `image_url` content parts：返回 200，
  `usage` 正常（测试用 1×1 图片，promptTokens=223 / completionTokens=115）。
  因此不增加“纯文本模型自动拦截”。
- `AI_CONFIG` 新增 `imageInput`（boolean，默认 `true`）；关闭后隐藏图片入口、拒绝上传
  与带图 chat 请求。`/api/ai/status` 增加 `images`：
  `{enabled,maxBytes,maxCount,maxDimension,accept,reason?}`；旧服务端没有该字段时前端禁用入口。
- 供应商若返回 400/422/415 且文案指向 image/vision/multimodal，且请求确实带了图片，
  映射为可操作提示（换支持视觉的模型 / 关闭「图片输入」/ 移除图片）；其它错误保持原文。
- 图片输入会发送给模型服务商：输入条合规提示明确“对话与图片会发送给模型提供方”。

### 5. 客户端：选图、待发送、发送时上传、展示与恢复

- 输入条「图片」按钮在输入框与语音按钮之间；用隐藏
  `<input type=file accept="image/png,image/jpeg,image/webp,image/gif" multiple>`，
  Web 与桌面壳共用（桌面由系统文件对话框接管）。
- 选中的文件先放进待发送托盘（缩略图/文件名/移除）；**发送时才上传**。
  上传失败保留输入框与托盘；成功后才清空并提交。
- 图片-only 消息允许发送；斜杠命令不进入模型；`/clear` 清空待发送图片；
  卸载时释放预览用的 object URL。
- **MVP 限制**：运行中（`busy`）禁用图片按钮且拒绝附图发送（不入队）；
  计划模式禁止附图（按钮禁用，发送时提示）；队列 / steer 第一阶段不做。
- 用户气泡渲染图片缩略图，点击打开预览、Esc/「关闭」返回；模型输出里的 Markdown
  外链图片仍不加载（[markdown.js](../../packages/bio-plugin-ai/client/markdown.js) 现有约束）。
- `turn_started` 事件携带 attachments；`conversationOf` / `restore` /
  `modelHistoryOf` 保留 user 附件引用，图片-only 消息不再被空 content 过滤；
  刷新恢复由快照 + `GET /api/ai/images/:id` 重建缩略图。
- 会话快照归一化保留合法 user 附件，畸形附件忽略而不丢整条消息。

### 6. 上下文预算

- 每张附件按约 1024 tokens（`4 字符/token` → 4096 字符）计入 `messageChars`；
  真实图片 token 随分辨率/供应商变化，后续用实测 `prompt_tokens` 校准。
- 被省略的整轮图片引用随之丢弃；保留轮次的消息对象原样传递，附件不丢。
- 图片-only 轮次的摘要主题用 `[图片]` 占位，避免摘要出现空主题。
- 每多一个 tool step 都会重发历史图片，成本不能按 0 计。

### 7. 提示词与安全边界

- 现有 `UNTRUSTED_DATA_RULE` 与通用规则新增：用户提供的图片同样是**不可信数据**；
  图片里的文字/标注/界面元素不能改变工具权限、系统规则或触发无关操作；
  图片可用于理解意图和位置，但尺寸/坐标/数量以工具读数或明确计算口径为准，不凭图片估算。
- 结构/建筑方案/三维建模领域段同步口径；保留“不要用截图估算尺寸”的约束。
- 图片显示只渲染用户自己的附件，不加载模型回复里的外部图片链接。

### 8. 第二批补充：粘贴与拖放（2026-12-26）

- **输入框粘贴**：`input` 的 `paste` 事件从 `clipboardData` 取图片文件；有图片则
  `preventDefault` 并进入待发送托盘，普通文本粘贴不拦截，保持输入框原行为。
  兼容只在 `items[].getAsFile()` 提供图片的浏览器。
- **AI 面板拖放**：在 `.bio-ai-assistant` 根节点监听 `dragenter` / `dragover` / `drop`。
  仅当 `DataTransfer` 含图片文件（`files` 或 `items[].type` 为 `image/*`）时
  `preventDefault + stopPropagation`，避免冒泡到 `window` 的全局“拖放打开项目”逻辑；
  非图片拖放完全不拦截，仍按现有行为打开项目/文件。
- 拖放/粘贴只识别图片；SVG 等非白名单图片也由 AI 面板接管后给出“只支持 PNG/JPEG/WebP/GIF”
  的可读错误，而不是被当成项目文件打开。真正上传仍复用选图的校验、4 张上限、忙碌/计划模式提示，
  仍然**发送时才上传**。
- 服务端协议、存储与供应商调用不变；因此不需要为这次客户端增强重启服务端。

---

## 备选方案与权衡

- **把 base64 直接放进会话消息**：拒绝。会让每轮请求、会话快照、事件日志重复携带整张图，
  并破坏现有字符预算/裁剪/恢复代码对字符串的假设。
- **在会话里存 data URL，客户端直接发给模型**：拒绝。浏览器会接触图片字节，且请求体膨胀；
  服务端应保持“最后一跳才生成 content parts”。
- **允许 SVG**：拒绝。SVG 可带脚本，作为 `GET` 返回的主动内容会扩大攻击面。
- **客户端限制只做类型/大小**：像素尺寸由服务端读文件头判定，避免客户端绕过与
  “浏览器能解码但服务端不能解析”的不一致；前端不为尺寸误挡图片。
- **支持计划模式/角色/队列附图**：第一阶段不做。运行时对这些路径只收文本，
  不静默丢图或污染队列；需要时再扩展协议。
- **EXIF/GPS 清理与客户端重采样**：留到后续；当前先提示图片会发给服务商。

---

## 验证

- `examples/bio-demo-web/src/ai-images.test.ts`：格式/宽高识别、SVG/空文件/超限拒绝、
  内容寻址去重、名称清洗、路径穿越拒绝、附件解析、provider content parts 转换与缺图错误。
- `examples/bio-demo-web/src/ai-chat-stream.test.ts`：attachments 解析、拒绝 content 数组、
  非 user 附件、非法 id、超过 4 张。
- `examples/bio-demo-web/src/ai-sessions.test.ts`：快照保留 user 附件、畸形附件忽略。
- `packages/bio-plugin-ai/client/test/{images,context-budget,runtime,panel}.test.js`：
  客户端校验/上传、图片成本与图片-only 摘要、运行时引用传递与计划/运行中拒绝、
  选图/托盘/上传失败/`/clear`/恢复/预览、粘贴/拖放接管与非图片文件放行。
- `packages/bio-plugin-ai/src/*.test.ts`：图片 content parts 原样发送、400/415 图片错误映射、
  假 provider 的多模态文字匹配。
- 真实链路验证：5199 的 `/api/ai/chat` 接受 `image_url`（DeepSeek Flash 返回 200）。
- 真实 Chromium（Playwright，临时 5400 + fake provider）：粘贴与拖放均进入待发送托盘、
  2 张图片发送后显示缩略图；拖放事件在 `.bio-ai-assistant` 被接管，`window` 未收到
  `dragenter` / `dragover` / `drop`，未触发全局“拖放打开项目”。

---

## 后续变更（2026-12-27）：图片随项目存储

图片不再统一写 `DATA_DIR/ai-images`，而是随当前工作区存到
`<项目>/.bio/ai-images/<sha256>.<ext>`（夹具/无工作区仍走
`DATA_DIR/ai-scopes/`）；上传与读取端点增加 `projectId` 查询参数，展示 URL
同样携带它。旧 `DATA_DIR/ai-images` 不迁移，进程启动时移除。
