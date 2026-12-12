/**
 * AI 助手插件的客户端词条（命名空间 `ai`）。
 *
 * 本轮（R4）只收**常驻输入条**上的可见文案：输入框占位、`/ 指令` 提示、
 * “没有可调用的工具”与选中数量 chip。抽屉里的对话/提案/上下文面板文案
 * 仍留在 `panel.js`，留给 AI 插件自己的 i18n 轮次——那一批与提示词、工具名
 * 强耦合，不能只靠机翻。
 *
 * 中文是源（与接线前逐字一致）；英文机翻并标 `needs-review`。
 */

import { registerCatalog } from '@building-in-one/bio-i18n'

export const aiMessages = {
  'zh-CN': {
    'ai.input-placeholder': '用自然语言操作…',
    'ai.input-aria': '用自然语言操作模型',
    'ai.slash-hint': '/ 指令',
    'ai.stop': '停止',
    'ai.stop-aria': '停止当前 turn（也可按 Esc）',
    'ai.no-tools': '没有可调用的工具',
    'ai.selected-members': '选中 {count} 构件',
    // 面板状态（设置保存后由 bio:settings-changed 即时重读）
    'ai.status.unconfigured': '未配置 API Key（设置 → AI 助手）',
    'ai.status.unconfigured-hint':
      '在设置 → AI 助手中填写 API Key，或设置 DEEPSEEK_API_KEY / MOONSHOT_API_KEY 环境变量',
    'ai.status.proxy-unavailable': 'AI 代理不可用',
    'ai.status.read-failed': '无法读取 AI 状态',
    'ai.model.label': '{provider} · {model}',
    'ai.model.fallback': '模型：{model}',
    'ai.model.unknown': '未知',
    // 折叠输入条的状态区（不展开抽屉也要看到"在跑 / 完成 / 失败 / 未读"）
    'ai.state.thinking': '思考中…',
    'ai.state.tool': '执行工具…',
    'ai.state.processing': '处理中…',
    'ai.state.executing': '执行中…',
    'ai.state.done': '✓ 已完成',
    'ai.state.failed': '✕ 失败',
    'ai.state.waiting': '等待确认',
    'ai.state.unread': '有新消息，点击展开会话',
    // 模型只调工具、没写正文时的完成标记（不伪造模型回复）
    'ai.done.tools': '✓ 已完成（{count} 个工具调用）',
    'ai.done.plain': '✓ 已完成',
    // 发送前发现未配置：不发注定失败的请求，直接给可操作的下一步
    'ai.send.unconfigured': 'AI 未配置：请到 设置 → AI 助手 填 API Key。',
    'ai.send.unconfigured-hint':
      '在设置 → AI 助手中填写 API Key，或设置 DEEPSEEK_API_KEY / MOONSHOT_API_KEY 环境变量；保存后无需刷新页面。',
    'ai.send.open-settings': '去设置',
    // 设置页 AI 分区的「服务端真实状态」条与「测试连接」按钮
    'ai.settings.status-loading': '正在读取服务端状态…',
    'ai.settings.status-failed': '无法读取服务端状态：{error}',
    'ai.settings.saved-prefix': '已保存 · ',
    'ai.settings.configured': '服务端已读到 API Key（{providerModel}）',
    'ai.settings.unconfigured': '未检测到 API Key（设置 DEEPSEEK_API_KEY / MOONSHOT_API_KEY，或在此填写）',
    'ai.settings.test': '测试连接',
    'ai.settings.testing': '测试中…',
    'ai.settings.test-disabled': '未配置 API Key，无法测试连接：先在「API Key」里填写，或设置环境变量。',
    'ai.settings.test-ok': '连接成功 · {ms} ms · 模型 {model} 可用',
    'ai.settings.test-ok-unlisted':
      '连接成功 · {ms} ms · 但模型 {model} 不在可用列表（服务端返回 {count} 个模型）',
    'ai.settings.test-failed': '连接失败 · {error}',
    // 本轮上下文里的模型锁（P104；只显示，不控制）
    'ai.context.lock': '模型锁',
    'ai.context.locked': '已锁定',
    'ai.context.unlocked': '未锁定',
    // 合并工具表（tools.js）与工具清单展示（panel.js）
    'ai.tools.head': '可调用工具（客户端 {client} · 服务端 {server}）',
    'ai.tools.head-plain': '可调用工具（同一套界面 API）',
    'ai.tools.loading': '服务端工具清单加载中…',
    'ai.tools.source-client': '客户端',
    'ai.tools.source-server': '服务端',
    'ai.tools.http-suffix': '（HTTP {status}）',
    'ai.tools.http-status': '工具网关返回 HTTP {status}',
    'ai.tools.conflict':
      '客户端与服务端存在同名工具：{tools}；已保留客户端实现，服务端同名项未加入列表。',
    'ai.tools.no-fetch-list':
      '当前环境没有 fetch：只能调用客户端工具（CAD），服务端结构工具不可用。',
    'ai.tools.list-failed': '服务端工具清单加载失败：{error}。客户端工具仍可用。',
    'ai.tools.list-invalid': '服务端工具清单格式不对（缺 tools 数组）；只保留客户端工具。',
    'ai.tools.no-fetch-call': '当前环境没有 fetch，无法调用服务端工具',
    'ai.tools.call-failed': '调用服务端工具失败：{error}',
    'ai.tools.call-failed-short': '服务端工具执行失败',
    'ai.tools.unknown-empty': '工具不存在：{name}（当前没有可调用的工具）',
    'ai.tools.unknown': '工具不存在：{name}。可用：{available}',
    // 网关对写盘 / 覆盖文件类操作的 403（tool-confirmation-required）在面板里
    // 是「二次确认」的提示语，不是失败文案：不要把这句写成"出错了"。
    'ai.confirm.irreversible': '这个操作会写盘 / 覆盖文件，不可撤销：确认后才会执行。',
    'ai.tools.client-registry-unavailable': '客户端工具表不可用：{name}',
    'ai.tools.legacy-unavailable': '客户端工具表不可用：{name}（没有 window.__draftTools）',
    // ── 模型侧工具名规范化（P96） ─────────────────────────────────────
    // 供应商只接受 ^[a-zA-Z0-9_-]+$；这些文案同时出现在系统提示词、
    // 模型可读的 tool error 与调试日志里。
    'ai.prompt.tool-names':
      '7. 工具函数名只含字母、数字、下划线、连字符：真实名里的点号已换成下划线（struct.get_document 发成 struct_get_document）。工具描述末尾的 canonical 才是界面上的真实名；调用工具时用函数名。',
    'ai.tool-name.available': '可用工具（模型名）：{tools}',
    'ai.tool-name.invalid':
      '工具名「{name}」不合法：模型侧函数名只能包含字母、数字、下划线、连字符；点号要写成下划线（这里应写成「{suggested}」）。{available}',
    'ai.tool-name.unknown': '未知工具「{name}」。{available}',
    'ai.tool-name.mapping-log': '[bio-ai] 工具函数名映射（模型名 → 真实名）',
    'ai.tool-args.invalid-json': '工具参数不是合法 JSON，请只输出一个 JSON 对象',
  },
  'en-US': {
    'ai.input-placeholder': 'Describe it in natural language…', // needs-review
    'ai.input-aria': 'Operate the model in natural language', // needs-review
    'ai.slash-hint': '/ commands', // needs-review
    'ai.no-tools': 'No tools available', // needs-review
    'ai.selected-members': '{count} members selected', // needs-review
    'ai.status.unconfigured': 'API key not configured (Settings → AI assistant)', // needs-review
    'ai.status.unconfigured-hint':
      'Set the API key in Settings → AI assistant, or set DEEPSEEK_API_KEY / MOONSHOT_API_KEY', // needs-review
    'ai.status.proxy-unavailable': 'AI proxy unavailable', // needs-review
    'ai.status.read-failed': 'Could not read AI status', // needs-review
    'ai.model.label': '{provider} · {model}', // needs-review
    'ai.model.fallback': 'Model: {model}', // needs-review
    'ai.model.unknown': 'unknown', // needs-review
    'ai.state.thinking': 'Thinking…', // needs-review
    'ai.state.tool': 'Running tool…', // needs-review
    'ai.state.executing': 'Applying…', // needs-review
    'ai.state.done': '✓ Done', // needs-review
    'ai.state.failed': '✕ Failed', // needs-review
    'ai.state.waiting': 'Awaiting confirmation', // needs-review
    'ai.state.unread': 'New message; click to open the conversation', // needs-review
    'ai.done.tools': '✓ Done ({count} tool calls)', // needs-review
    'ai.done.plain': '✓ Done', // needs-review
    'ai.send.unconfigured': 'AI is not configured: add an API key in Settings → AI assistant.', // needs-review
    'ai.send.unconfigured-hint':
      'Enter the API key under Settings → AI assistant, or set DEEPSEEK_API_KEY / MOONSHOT_API_KEY; no page refresh needed after saving.', // needs-review
    'ai.send.open-settings': 'Open settings', // needs-review
    'ai.settings.status-loading': 'Reading server status…', // needs-review
    'ai.settings.status-failed': 'Could not read server status: {error}', // needs-review
    'ai.settings.saved-prefix': 'Saved · ', // needs-review
    'ai.settings.configured': 'Server has read the API key ({providerModel})', // needs-review
    'ai.settings.unconfigured':
      'No API key detected (set DEEPSEEK_API_KEY / MOONSHOT_API_KEY, or enter one here)', // needs-review
    'ai.settings.test': 'Test connection', // needs-review
    'ai.settings.testing': 'Testing…', // needs-review
    'ai.settings.test-disabled': 'No API key configured; cannot test. Enter one under "API Key" or set the env var.', // needs-review
    'ai.settings.test-ok': 'Connected · {ms} ms · model {model} available', // needs-review
    'ai.settings.test-ok-unlisted':
      'Connected · {ms} ms · but model {model} is not in the available list ({count} models returned)', // needs-review
    'ai.settings.test-failed': 'Connection failed · {error}', // needs-review
    'ai.context.lock': 'Model lock', // needs-review
    'ai.context.locked': 'Locked', // needs-review
    'ai.context.unlocked': 'Unlocked', // needs-review
    'ai.tools.head': 'Available tools (client {client} · server {server})', // needs-review
    'ai.tools.head-plain': 'Available tools (same UI API)', // needs-review
    'ai.tools.loading': 'Loading server tool list…', // needs-review
    'ai.tools.source-client': 'client', // needs-review
    'ai.tools.source-server': 'server', // needs-review
    'ai.tools.http-suffix': ' (HTTP {status})', // needs-review
    'ai.tools.http-status': 'Tool gateway returned HTTP {status}', // needs-review
    'ai.tools.conflict':
      'Tools exist on both sides: {tools}; kept the client implementation and skipped the server duplicate.', // needs-review
    'ai.tools.no-fetch-list':
      'fetch is unavailable: only client tools (CAD) are callable; server struct tools are unavailable.', // needs-review
    'ai.tools.list-failed':
      'Could not load the server tool list: {error}. Client tools remain available.', // needs-review
    'ai.tools.list-invalid':
      'Server tool list is malformed (missing tools array); only client tools are available.', // needs-review
    'ai.tools.no-fetch-call': 'fetch is unavailable; cannot call server tools', // needs-review
    'ai.tools.call-failed': 'Server tool call failed: {error}', // needs-review
    'ai.tools.call-failed-short': 'Server tool execution failed', // needs-review
    'ai.tools.unknown-empty': 'Unknown tool: {name} (no tools are callable)', // needs-review
    'ai.tools.unknown': 'Unknown tool: {name}. Available: {available}', // needs-review
    'ai.confirm.irreversible':
      'This operation writes to disk / overwrites files and cannot be undone. It runs only after you confirm.', // needs-review
    'ai.tools.client-registry-unavailable': 'Client tool registry unavailable: {name}', // needs-review
    'ai.tools.legacy-unavailable':
      'Client tool registry unavailable: {name} (no window.__draftTools)', // needs-review
    // ── 模型侧工具名规范化（P96） ─────────────────────────────────────
    'ai.prompt.tool-names':
      '7. Tool function names contain only letters, digits, underscores and hyphens: dots in canonical names are replaced by underscores (struct.get_document is sent as struct_get_document). The canonical name at the end of the description is what the UI shows; call tools by function name.', // needs-review
    'ai.tool-name.available': 'Available tools (model names): {tools}', // needs-review
    'ai.tool-name.invalid':
      'Invalid tool name "{name}": model-side function names may contain only letters, digits, underscores and hyphens; dots must be written as underscores (use "{suggested}" here). {available}', // needs-review
    'ai.tool-name.unknown': 'Unknown tool "{name}". {available}', // needs-review
    'ai.tool-name.mapping-log': '[bio-ai] tool function name mapping (model name → canonical name)', // needs-review
    'ai.tool-args.invalid-json':
      'Tool arguments are not valid JSON; output a single JSON object.', // needs-review
  },
}

registerCatalog('ai', aiMessages)

export default aiMessages
