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
    'ai.send': '发送',
    'ai.send-aria': '发送当前输入（也可按 Enter）',
    'ai.voice.button': '语音',
    'ai.voice.start-aria': '开始语音输入',
    'ai.voice.stop': '结束',
    'ai.voice.stop-aria': '结束录音并转写',
    'ai.voice.hint': '语音输入',
    'ai.voice.recording-hint': '正在录音，点击结束',
    'ai.voice.requesting': '正在请求麦克风…',
    'ai.voice.transcribing-button': '转写',
    'ai.voice.transcribing': '正在转写…',
    'ai.voice.checking': '正在检查语音识别…',
    'ai.voice.unsupported': '当前环境不支持语音录音',
    'ai.voice.unavailable': '语音识别不可用',
    'ai.voice.busy': 'AI 正在回复，结束后可使用语音输入',
    'ai.voice.empty': '没有识别到文字',
    'ai.voice.cancelled': '已取消语音输入',
    'ai.voice.error.permission': '麦克风权限被拒绝，请在浏览器或系统设置中允许访问。',
    'ai.voice.error.no-device': '没有找到可用的麦克风。',
    'ai.voice.error.busy': '麦克风被占用或无法读取。',
    'ai.voice.error.failed': '语音输入失败：{message}',
    // 图片输入（MVP：普通对话；发送时才上传，会话只存附件引用）
    'ai.image.button': '图片',
    'ai.image.add-aria': '添加图片（也支持拖入或粘贴，会发送给模型提供方）',
    'ai.image.checking': '正在检查图片输入能力…',
    'ai.image.unavailable': '图片输入不可用',
    'ai.image.plan-mode': '计划模式暂不支持图片；关闭计划模式后再试。',
    'ai.image.busy': '运行中暂不支持发送图片；等本轮结束后再发（图片不会入队）。',
    'ai.image.voice-busy': '语音输入期间不能选择图片。',
    'ai.image.max-count': '每条消息最多 {count} 张图片。',
    'ai.image.pending-title': '待发送图片 {count}/{max}',
    'ai.image.remove': '移除',
    'ai.image.remove-aria': '移除图片 {name}',
    'ai.image.alt': '图片',
    'ai.image.open-aria': '查看图片 {name}',
    'ai.image.error.type': '只支持 PNG / JPEG / WebP / GIF 图片。',
    'ai.image.error.empty': '图片文件为空。',
    'ai.image.error.too-large': '图片超过单张上限（{mb} MB）。',
    'ai.image.uploading': '正在上传图片…',
    'ai.image.upload-failed': '图片上传失败：{message}',
    'ai.image.upload-failed-unknown': '未知错误',
    'ai.image.drop-failed': '无法读取拖放的图片，请重新拖入。',
    'ai.image.preview-close': '关闭',
    'ai.no-tools': '没有可调用的工具',
    'ai.selected-members': '选中 {count} 构件',
    // 面板状态（设置保存后由 bio:settings-changed 即时重读）
    'ai.status.unconfigured': '未配置 API Key（设置 → AI 助手）',
    'ai.status.unconfigured-hint':
      '请在 设置 → AI 助手 中填写 API Key',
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
      '请在 设置 → AI 助手 中填写 API Key；保存后无需刷新页面。',
    'ai.send.open-settings': '去设置',
    // 设置页 AI 分区的「服务端真实状态」条与「测试连接」按钮
    'ai.settings.status-loading': '正在读取服务端状态…',
    'ai.settings.status-failed': '无法读取服务端状态：{error}',
    'ai.settings.saved-prefix': '已保存 · ',
    'ai.settings.configured': '服务端已读到 API Key（{providerModel}）',
    'ai.settings.unconfigured': '未检测到 API Key，请在下方填写。',
    'ai.settings.test': '测试连接',
    'ai.settings.testing': '测试中…',
    'ai.settings.test-disabled': '未配置 API Key，无法测试连接：请先在下方填写。',
    'ai.settings.test-ok': '连接成功 · {ms} ms · 模型 {model} 可用',
    'ai.settings.test-ok-unlisted':
      '连接成功 · {ms} ms · 但模型 {model} 不在可用列表（服务端返回 {count} 个模型）',
    'ai.settings.test-failed': '连接失败 · {error}',
    // 合并工具表（tools.js）与工具清单展示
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
    // ── 项目权限（ADR-0084） ───────────────────────────────────────────
    'ai.permission.settings.title': 'AI 项目权限',
    'ai.permission.settings.description':
      '按当前项目设置 AI 能做什么；工作区只是上层容器，不单独授权。',
    'ai.permission.level-label': '当前项目权限',
    'ai.permission.level-read': 'L0 只读',
    'ai.permission.level-edit': 'L1 安全编辑（默认）',
    'ai.permission.level-project': 'L2 项目受控',
    'ai.permission.chip-read': '只读',
    'ai.permission.chip-edit': '安全编辑',
    'ai.permission.chip-project': '项目受控',
    'ai.permission.chip-title': '项目权限：{level} · 项目：{project}',
    'ai.permission.menu-aria': '选择当前项目的 AI 权限',
    'ai.permission.level-read-hint':
      '只读当前文档、结果与选择；不写文档、不操作项目文件、不发起求解。',
    'ai.permission.level-edit-hint':
      '可撤销的文档编辑自动应用；不读写项目文件、不保存、不发起求解。',
    'ai.permission.level-project-hint':
      '项目文件、导入导出/保存与求解每次执行前都会在对话里请你审批；不开放跨项目、shell、网络或 L3。',
    'ai.permission.project-current': '当前项目：{project}',
    'ai.permission.no-project':
      '当前没有打开的磁盘项目。打开项目后可在这里设置 AI 权限；AI 保持默认 L1 安全编辑。',
    'ai.permission.fixture':
      '当前工作区是演示夹具，不是磁盘项目；不支持 L2，AI 保持默认 L1。',
    'ai.permission.loading': '正在读取权限…',
    'ai.permission.saving': '正在保存…',
    'ai.permission.scope-note':
      '授权只绑定当前项目并保存在宿主本机，不写入项目文件；切换项目不会继承。',
    'ai.permission.l3-note': 'L3 完全访问只在开发者模式提供，不在普通设置页。',
    'ai.permission.load-failed': '读取 AI 项目权限失败。',
    'ai.permission.load-failed-detail': '读取 AI 项目权限失败：{error}',
    'ai.permission.load-invalid': '宿主返回了无法识别的 AI 项目权限状态。',
    'ai.permission.saving-unavailable': 'AI 项目权限已经不可用（面板或插件已关闭）。',
    'ai.permission.level-invalid': '未知的 AI 项目权限级别。',
    'ai.permission.project-only':
      '只有磁盘项目可以设置 AI 项目权限；夹具与未归档会话保持默认 L1。',
    'ai.permission.save-no-fetch': '当前环境无法访问宿主，不能保存 AI 项目权限。',
    'ai.permission.save-failed': '保存 AI 项目权限失败。',
    'ai.permission.save-failed-detail': '保存 AI 项目权限失败：{error}',
    'ai.permission.save-invalid': '宿主返回了无法识别的 AI 项目权限状态，未能确认保存。',
    'ai.permission.confirm-title': '允许 AI 执行项目操作',
    'ai.permission.confirm-message':
      'AI 请求执行 {tool}（项目：{project}）。仅本次生效，是否允许？',
    'ai.permission.confirm-project-fallback': '当前项目',
    'ai.permission.confirm-args': '参数：{args}',
    'ai.permission.confirm-note': '需要逐次确认；允许后只执行这一次，拒绝则不执行。',
    'ai.permission.confirm-allow': '允许一次',
    'ai.permission.confirm-deny': '拒绝',
    'ai.permission.approval-waiting': '等待审批',
    'ai.permission.approval-aria': '项目操作审批',
    'ai.permission.approval-warning': '此操作会写盘或覆盖文件，不能撤销。',
    'ai.permission.decision-allow': '已允许本次项目操作：{tool}',
    'ai.permission.decision-deny': '已拒绝本次项目操作：{tool}',
  },
  'en-US': {
    'ai.input-placeholder': 'Describe it in natural language…', // needs-review
    'ai.input-aria': 'Operate the model in natural language', // needs-review
    'ai.slash-hint': '/ commands', // needs-review
    'ai.stop': 'Stop', // needs-review
    'ai.stop-aria': 'Stop the current turn (or press Esc)', // needs-review
    'ai.send': 'Send', // needs-review
    'ai.send-aria': 'Send the current input (or press Enter)', // needs-review
    'ai.voice.button': 'Voice', // needs-review
    'ai.voice.start-aria': 'Start voice input', // needs-review
    'ai.voice.stop': 'End', // needs-review
    'ai.voice.stop-aria': 'Stop recording and transcribe', // needs-review
    'ai.voice.hint': 'Voice input', // needs-review
    'ai.voice.recording-hint': 'Recording — click to stop', // needs-review
    'ai.voice.requesting': 'Requesting microphone…', // needs-review
    'ai.voice.transcribing-button': 'ASR', // needs-review
    'ai.voice.transcribing': 'Transcribing…', // needs-review
    'ai.voice.checking': 'Checking speech recognition…', // needs-review
    'ai.voice.unsupported': 'Voice recording is not supported in this environment', // needs-review
    'ai.voice.unavailable': 'Speech recognition unavailable', // needs-review
    'ai.voice.busy': 'AI is responding; voice input will be available when it finishes', // needs-review
    'ai.voice.empty': 'No speech recognized', // needs-review
    'ai.voice.cancelled': 'Voice input cancelled', // needs-review
    'ai.voice.error.permission':
      'Microphone permission denied. Allow access in the browser or system settings.', // needs-review
    'ai.voice.error.no-device': 'No microphone found.', // needs-review
    'ai.voice.error.busy': 'The microphone is busy or unreadable.', // needs-review
    'ai.voice.error.failed': 'Voice input failed: {message}', // needs-review
    // Image input (MVP: regular conversation; upload at send time, references only)
    'ai.image.button': 'Image', // needs-review
    'ai.image.add-aria':
      'Add images (drag in or paste too; sent to the model provider)', // needs-review
    'ai.image.checking': 'Checking image input capability…', // needs-review
    'ai.image.unavailable': 'Image input unavailable', // needs-review
    'ai.image.plan-mode':
      'Images are not supported in plan mode; turn plan mode off and try again.', // needs-review
    'ai.image.busy':
      'Images cannot be sent while AI is running; wait for this turn to finish (images are not queued).', // needs-review
    'ai.image.voice-busy': 'Images cannot be selected during voice input.', // needs-review
    'ai.image.max-count': 'At most {count} images per message.', // needs-review
    'ai.image.pending-title': 'Images to send {count}/{max}', // needs-review
    'ai.image.remove': 'Remove', // needs-review
    'ai.image.remove-aria': 'Remove image {name}', // needs-review
    'ai.image.alt': 'Image', // needs-review
    'ai.image.open-aria': 'View image {name}', // needs-review
    'ai.image.error.type': 'Only PNG / JPEG / WebP / GIF images are supported.', // needs-review
    'ai.image.error.empty': 'The image file is empty.', // needs-review
    'ai.image.error.too-large': 'Image exceeds the size limit ({mb} MB).', // needs-review
    'ai.image.uploading': 'Uploading images…', // needs-review
    'ai.image.upload-failed': 'Image upload failed: {message}', // needs-review
    'ai.image.upload-failed-unknown': 'Unknown error', // needs-review
    'ai.image.drop-failed': 'Could not read the dropped images; please drop them again.', // needs-review
    'ai.image.preview-close': 'Close', // needs-review
    'ai.no-tools': 'No tools available', // needs-review
    'ai.selected-members': '{count} members selected', // needs-review
    'ai.status.unconfigured': 'API key not configured (Settings → AI assistant)', // needs-review
    'ai.status.unconfigured-hint':
      'Set the API key in Settings → AI assistant', // needs-review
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
      'Enter the API key under Settings → AI assistant; no page refresh needed after saving.', // needs-review
    'ai.send.open-settings': 'Open settings', // needs-review
    'ai.settings.status-loading': 'Reading server status…', // needs-review
    'ai.settings.status-failed': 'Could not read server status: {error}', // needs-review
    'ai.settings.saved-prefix': 'Saved · ', // needs-review
    'ai.settings.configured': 'Server has read the API key ({providerModel})', // needs-review
    'ai.settings.unconfigured':
      'No API key detected; enter one below.', // needs-review
    'ai.settings.test': 'Test connection', // needs-review
    'ai.settings.testing': 'Testing…', // needs-review
    'ai.settings.test-disabled': 'No API key configured; cannot test. Enter one below.', // needs-review
    'ai.settings.test-ok': 'Connected · {ms} ms · model {model} available', // needs-review
    'ai.settings.test-ok-unlisted':
      'Connected · {ms} ms · but model {model} is not in the available list ({count} models returned)', // needs-review
    'ai.settings.test-failed': 'Connection failed · {error}', // needs-review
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
    // ── Project permissions (ADR-0084) ─────────────────────────────
    'ai.permission.settings.title': 'AI project permissions', // needs-review
    'ai.permission.settings.description':
      'Set what the AI may do for the current project. A workspace is only a container; it is not granted separately.', // needs-review
    'ai.permission.level-label': 'Current project permission', // needs-review
    'ai.permission.level-read': 'L0 Read-only', // needs-review
    'ai.permission.level-edit': 'L1 Safe edit (default)', // needs-review
    'ai.permission.level-project': 'L2 Project-controlled', // needs-review
    'ai.permission.chip-read': 'Read only', // needs-review
    'ai.permission.chip-edit': 'Safe edit', // needs-review
    'ai.permission.chip-project': 'Project controlled', // needs-review
    'ai.permission.chip-title': 'Project permission: {level} · project: {project}', // needs-review
    'ai.permission.menu-aria': 'Choose AI permission for the current project', // needs-review
    'ai.permission.level-read-hint':
      'Read the current document, results and selection only; no document writes, project files or solving.', // needs-review
    'ai.permission.level-edit-hint':
      'Undoable document edits apply automatically; no project file access, saves or solving.', // needs-review
    'ai.permission.level-project-hint':
      'Project files, import/export/save and solving ask for your approval in the conversation every time; no cross-project, shell, network or L3.', // needs-review
    'ai.permission.project-current': 'Current project: {project}', // needs-review
    'ai.permission.no-project':
      'No disk project is open. Open a project to configure AI permissions here; the AI stays at the default L1 safe edit.', // needs-review
    'ai.permission.fixture':
      'The current workspace is a demo fixture, not a disk project. L2 is unavailable; the AI stays at the default L1.', // needs-review
    'ai.permission.loading': 'Reading permission…', // needs-review
    'ai.permission.saving': 'Saving…', // needs-review
    'ai.permission.scope-note':
      'The grant is bound to the current project and stored on this host, not in project files. Switching projects does not inherit it.', // needs-review
    'ai.permission.l3-note':
      'L3 full access is available only in developer mode, not in the normal settings page.', // needs-review
    'ai.permission.load-failed': 'Could not read AI project permission.', // needs-review
    'ai.permission.load-failed-detail': 'Could not read AI project permission: {error}', // needs-review
    'ai.permission.load-invalid': 'The host returned an unrecognized AI project permission state.', // needs-review
    'ai.permission.saving-unavailable': 'AI project permissions are no longer available (the panel or plugin is closed).', // needs-review
    'ai.permission.level-invalid': 'Unknown AI project permission level.', // needs-review
    'ai.permission.project-only':
      'Only disk projects can set AI project permissions; fixtures and unfiled sessions stay at default L1.', // needs-review
    'ai.permission.save-no-fetch': 'The host is unreachable; AI project permission cannot be saved.', // needs-review
    'ai.permission.save-failed': 'Could not save AI project permission.', // needs-review
    'ai.permission.save-failed-detail': 'Could not save AI project permission: {error}', // needs-review
    'ai.permission.save-invalid':
      'The host returned an unrecognized AI project permission state; the save could not be confirmed.', // needs-review
    'ai.permission.confirm-title': 'Allow AI project operation', // needs-review
    'ai.permission.confirm-message':
      'The AI requests {tool} (project: {project}). This applies only to this call. Allow it?', // needs-review
    'ai.permission.confirm-project-fallback': 'current project', // needs-review
    'ai.permission.confirm-args': 'Arguments: {args}', // needs-review
    'ai.permission.confirm-note':
      'Confirmation is required every time; allowing runs only this call, denying runs nothing.', // needs-review
    'ai.permission.confirm-allow': 'Allow once', // needs-review
    'ai.permission.confirm-deny': 'Deny', // needs-review
    'ai.permission.approval-waiting': 'Waiting for approval', // needs-review
    'ai.permission.approval-aria': 'Project operation approval', // needs-review
    'ai.permission.approval-warning': 'This operation writes to disk or overwrites files and cannot be undone.', // needs-review
    'ai.permission.decision-allow': 'Allowed this project operation: {tool}', // needs-review
    'ai.permission.decision-deny': 'Denied this project operation: {tool}', // needs-review
  },
}

registerCatalog('ai', aiMessages)

export default aiMessages
