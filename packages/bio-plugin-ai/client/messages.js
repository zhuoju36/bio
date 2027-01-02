/**
 * AI 助手插件的客户端词条（命名空间 `ai`）。
 *
 * 覆盖常驻输入条、会话抽屉、计划面板、Python 沙箱卡、工具合并层与运行时会话
 * 事件等用户可见文案；模型侧系统提示词与内部诊断日志仍留在各模块里。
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
    'ai.model.selector-aria': '选择模型与思考强度（当前：{label}）',
    'ai.model.menu-aria': '模型与思考强度',
    'ai.model.row-model': '模型',
    'ai.model.row-effort': '思考强度',
    'ai.model.default': '模型默认',
    'ai.model.follow-settings': '跟随设置默认',
    'ai.model.search-placeholder': '搜索模型',
    'ai.model.search-clear': '清除搜索',
    'ai.model.empty': '没有可选的模型',
    'ai.model.search-empty': '没有匹配的模型',
    'ai.model.loading': '正在加载模型目录…',
    'ai.model.retry': '重试',
    'ai.model.catalog-failed': '模型目录加载失败：{message}',
    'ai.model.catalog-failed-unknown': '模型目录读取失败',
    'ai.model.catalog-invalid': '模型目录格式不正确',
    'ai.model.catalog-mismatch': '模型目录与当前服务商不一致，请重试',
    'ai.model.no-fetch': '当前环境无法读取模型目录',
    'ai.model.current-missing': '当前模型 {model} 不在目录中，可选择其它模型',
    'ai.model.no-reasoning': '当前模型没有可选的思考强度',
    'ai.model.save-failed': '保存失败：{message}',
    'ai.model.save-failed-unknown': '未知错误',
    'ai.model.save-unavailable': '当前宿主不支持切换模型',
    'ai.model.session-unavailable': '无法建立会话，模型选择未保存',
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

    // ── 面板外壳 / 斜杠命令 ───────────────────────────────────────────
    'ai.panel.title': 'AI 助手',
    'ai.badge.running.text': '运行中',
    'ai.badge.running.title': 'AI 正在回复',
    'ai.badge.unread.text': '未读',
    'ai.badge.unread.title': 'AI 有新内容，点开查看',
    'ai.badge.error.text': '错误',
    'ai.slash.aria': '斜杠命令',
    'ai.slash.plan.label': '计划模式',
    'ai.slash.plan.description': '切换计划模式：先产出计划并审批',
    'ai.slash.steer.label': '入队模式',
    'ai.slash.steer.description': '切换下一条入队指令的投递方式',
    'ai.slash.stop.label': '停止',
    'ai.slash.stop.description': '停止当前 turn（已执行的写不回滚）',
    'ai.slash.clear.label': '清空',
    'ai.slash.clear.description': '清空当前会话（对话与队列）',
    'ai.slash.compact.label': '压缩上下文',
    'ai.slash.compact.description': '按当前上下文预算压缩（保留最近 2 轮）',
    'ai.slash.help.label': '帮助',
    'ai.slash.help.description': '列出所有斜杠命令与键盘用法',
    'ai.slash.current': '（当前：{value}）',
    'ai.slash.stop-idle': '当前没有运行中的 turn',
    'ai.legal-note': '/显示斜杠命令，AI输出可能错误，需人工复核；对话与图片会发送给模型提供方',
    'ai.context.meter-title': '上下文占用估算（字符口径：system + 保存中的历史；不是 tokenizer）',
    'ai.avatar.user': '我',
    'ai.list.separator': '、',
    'ai.list.semicolon': '；',

    // ── 计划卡与协作 ─────────────────────────────────────────────────
    'ai.plan.aria': '计划待审批',
    'ai.plan.title': '计划',
    'ai.plan.status.proposed': '待审批',
    'ai.plan.status.returned': '已退回',
    'ai.plan.status.approved': '已批准',
    'ai.plan.status.running': '执行中',
    'ai.plan.status.paused': '已暂停',
    'ai.plan.status.halted': '已停止',
    'ai.plan.status.escalated': '需裁决',
    'ai.plan.status.done': '已完成',
    'ai.plan.goal-placeholder': '计划目标',
    'ai.plan.approve': '批准并执行',
    'ai.plan.return': '退回',
    'ai.plan.resume': '继续',
    'ai.plan.revise': '按退回原因重生成',
    'ai.plan.exit': '退出协作',
    'ai.plan.return-reason-placeholder': '退回原因（必填：说明要改哪一条）',
    'ai.plan.review.invalid': 'reviewer 复核：无法判定（{error}）',
    'ai.plan.review.invalid-fallback': '输出不是 verdict JSON',
    'ai.plan.review.head': 'reviewer 复核：{verdict}{findings}',
    'ai.plan.review.round': '结果复核 第 {round} 轮：{verdict}{findings}',
    'ai.plan.deps-placeholder': '依赖（逗号分隔）',
    'ai.plan.writes': '写',
    'ai.plan.tools-placeholder': '工具（逗号分隔）',
    'ai.plan.acceptance-placeholder': '验收（分号分隔）',
    'ai.plan.issue': '{field}：{message}',
    'ai.plan.issue-fallback': '问题',
    'ai.plan.return-reason-required': '退回计划必须写原因：说明要改哪一条、改成什么。',
    'ai.plan.return-failed': '退回失败',
    'ai.plan.resume-failed': '恢复失败',
    'ai.plan.stop-notice': '计划已停止（halted）。未启动任务保持 pending，可以「继续」或「退出协作」。',
    'ai.plan.approved-notice': '计划已批准，开始执行（写任务串行，写入自动应用，可用 undo 撤销）。',
    'ai.plan.paused-notice': '计划已暂停：{reason}',
    'ai.plan.escalated-notice': '计划升级，需要你裁决：{reason}',
    'ai.plan.done': '计划已完成。',
    'ai.plan.returned-notice': '计划已退回：{reason}',
    'ai.plan.resumed-notice': '计划已恢复，从未完成的任务继续。',
    'ai.plan.waiting-bar': '计划待审批',
    'ai.plan.paused-bar': '计划已暂停',
    'ai.plan.escalated-bar': '计划需裁决',
    'ai.plan.repair-notice': '复核第 {round} 轮未通过，已生成修复任务 {taskId} 交 modeler。',
    'ai.plan.status-line': '计划{status}{reason}',
    'ai.plan.reason-suffix': '：{reason}',
    'ai.plan.invalid': '计划没有通过校验',
    'ai.plan.parse-failed': '计划解析失败',

    // ── 角色 / 复核 / 邮箱 ──────────────────────────────────────────
    'ai.role.planner': '规划者',
    'ai.role.modeler': '建模者',
    'ai.role.reviewer': '复核者',
    'ai.role.planner.description': '只读工具；把复杂请求拆成可执行计划（不执行任何写入）。',
    'ai.role.modeler.description': '全部工具；按计划任务执行，写入自动应用且必须可 undo（只改文档层）。',
    'ai.role.reviewer.description': '只读工具；独立复核计划与结果，输出 verdict + findings。',
    'ai.role.start': '{label}（{role}）开始',
    'ai.role.task': '{label}（{role}）· {taskId}',
    'ai.steer.prefix': '（用户中途补充）{text}',
    'ai.task.line': '{taskId} {label}：{status}{note}',
    'ai.task.note-suffix': '（{note}）',
    'ai.mailbox.line': '邮箱 {from} → {to}（{kind}）：{summary}',
    'ai.review.round': '第 {round} 轮',
    'ai.review.head': '复核 {round}：{verdict}',
    'ai.review.undetermined': '无法判定',

    // ── 输入提示 / 队列 / 发送 ───────────────────────────────────────
    'ai.hint.input': 'Enter 发送；输入 / 打开命令；计划模式{plan}；入队模式{queue}',
    'ai.hint.plan-on': '已开启',
    'ai.hint.plan-off': '关闭',
    'ai.hint.queue-steer': '下一步注入',
    'ai.hint.queue-followup': '结束后发送',
    'ai.queue.summary': '排队 {count} 条（{steer} 条下步注入 / {followup} 条结束后发送）',
    'ai.queue.mode.steer': '下步注入',
    'ai.queue.mode.followup': '结束后发送',
    'ai.queue.move-top': '置顶',
    'ai.queue.remove': '删除',
    'ai.queue.busy-plan': '计划正在审批或执行中，等这一轮结束再发送。',
    'ai.queue.busy-generic': 'AI 正在处理，等当前这一轮结束再发送。',
    'ai.project.switching': '正在切换工作区，请稍候再发送。',
    'ai.project.switch-busy': '当前会话尚未收尾，暂时不能切换工作区，请稍后再试。',
    'ai.control.with-images': '控制指令（如 stop / 取消）不能附带图片，请先移除图片或清空输入框后重试。',
    'ai.send.busy-plan-approval': '当前有计划正在审批或执行，请稍后再发送。',
    'ai.send.control-with-images': '控制指令不能附带图片，请先移除图片。',

    // ── 斜杠命令执行反馈 ─────────────────────────────────────────────
    'ai.notice.plan-on':
      '计划模式已开启：下一条指令先产出只读计划并审批；批准后执行，写入自动应用（仍可用 undo 撤销）。',
    'ai.notice.plan-off': '计划模式已关闭：下一条指令直接执行。',
    'ai.notice.steer-on': '入队模式：下一步注入（运行中提交将在下一个 step 边界注入）。',
    'ai.notice.steer-off': '入队模式：结束后发送（运行中提交将在当前 turn 结束后作为新 turn 发送）。',
    'ai.notice.no-running': '当前没有运行中的 turn。',
    'ai.notice.unknown-command': '未知命令：{name}。输入 /help 查看可用命令。',
    'ai.clear.compacting': '上下文压缩尚未完成，先等它结束再清空。',
    'ai.clear.running': '运行中不能清空会话；先输入 /stop。',
    'ai.compact.busy-compacting': '已有上下文压缩在进行，等它完成。',
    'ai.compact.busy-running': '运行中不能压缩上下文；先输入 /stop。',
    'ai.compact.empty': '当前没有可压缩的对话历史（0 轮）。',
    'ai.compact.failed': '压缩失败：{message}；上下文未改变。',
    'ai.compact.noop':
      '无需压缩：当前历史 {chars} 字符（估算 {tokens} tokens）未超过 {budget} 字符预算，保留 {kept} 轮。',
    'ai.compact.tool-note': '，另有 {count} 条工具结果按 8192 字符预算裁剪',
    'ai.compact.semantic-note': '（已生成语义摘要）',
    'ai.compact.success':
      '已压缩上下文：{before} → {after} 字符（估算 {beforeTokens} → {afterTokens} tokens）；保留最近 {kept} 轮，压缩 {dropped} 轮（{beforeMessages} → {afterMessages} 条消息）{toolNote}{semanticNote}。会话快照已同步：刷新后只恢复保留的轮次。',
    'ai.help.commands': '可用命令：{commands}。',
    'ai.help.usage':
      '输入 / 打开下拉，↑↓ 选择，Enter 执行，Esc 只关下拉；运行中按 Esc 停止（已执行的写不回滚）。',

    // ── 撤销 / 运行时事件 ────────────────────────────────────────────
    'ai.undo.expired': '撤销本轮（已过期）',
    'ai.undo.expired-title': '之后又开始了新的 turn，这一轮不能再从这里撤销；请用 Ctrl+Z 手动撤销。',
    'ai.undo.button': '撤销本轮',
    'ai.undo.button-steps': '撤销本轮 ({count} 步)',
    'ai.undo.done': '已撤销本轮 {count} 步修改。',
    'ai.undo.stale-fallback': '撤销入口已过期。',
    'ai.undo.reverted': '撤销本轮（已回退）',
    'ai.undo.failed-fallback': '撤销本轮修改失败。',
    'ai.event.write-undo-missing': '写操作没有产生 undo，无法撤销。',
    'ai.event.context-overflow':
      '上下文超出模型窗口，已自动收紧压缩（{before} → {after} 字符）并重试。',
    'ai.event.ai-done': 'AI 已完成：{summary}',
    'ai.event.not-modified': '本轮未修改文档。',
    'ai.event.stopped': '已停止。',
    'ai.event.stopped-bar': '已停止',
    'ai.event.no-tasks': '当前没有运行中的任务。',
    'ai.event.interrupted': '上次 turn 被中断（刷新 / 关闭页面或进程重启）；消息与计划已从服务端恢复。',
    'ai.event.error-fallback': 'AI 出错',

    // ── Python 沙箱卡片 ──────────────────────────────────────────────
    'ai.python.batch-title': 'Python 批量建模',
    'ai.python.calc-title': 'Python 计算',
    'ai.python.sandbox-unavailable': 'Python 沙箱未就绪',
    'ai.python.batch-failed': 'Python 批量建模失败',
    'ai.python.calc-failed': 'Python 计算失败',
    'ai.python.copy': '复制脚本',
    'ai.python.copied': '已复制',
    'ai.python.copy-failed': '复制失败',
    'ai.python.details-title': '点击展开 / 折叠详情',
    'ai.python.exec-failed': 'Python 沙箱执行失败',
    'ai.python.traceback': '查看异常堆栈',
    'ai.python.rejected-ops': '查看被拒绝操作（{count}）',
    'ai.python.source': '查看源码',
    'ai.python.truncated': '提示：输出超过 8 KB 上限，已截断。',
    'ai.python.applied-count': '已应用 {applied} / {total} 条写操作',
    'ai.python.applied-count-no-total': '已应用 {applied} 条写操作',
    'ai.python.rejected-count': '被拒绝 {count} 条',
    'ai.python.rolled-back': '已回滚',
    'ai.python.batch-prefix': '批量建模：{summary}',

    // ── 上下文占用 / 图片占位 ────────────────────────────────────────
    'ai.context.measured': '；最近实测 {tokens} prompt tokens',
    'ai.context.cache': '（KV-Cache 命中 {tokens}，{percent}%）',
    'ai.context.compact-hint': '（建议输入 /compact 压缩）',
    'ai.context.budget-tokens':
      '最大上下文 {budgetTokens} tokens（按 4 字符 ≈ 1 token 估算为 {budgetChars} 字符预算）',
    'ai.context.budget-chars': '预算 {budgetChars} 字符',
    'ai.context.main':
      '上下文占用 {chars} 字符（system {system} + 历史 {history}），{budget}；约 {tokens} tokens（按 4 字符 ≈ 1 token 估算，不是 tokenizer）{measured}。历史为保存中的未裁剪长度；发请求时按预算按轮裁剪，/compact 可主动压缩。',
    'ai.context.unavailable': '上下文占用暂不可用',
    'ai.image.placeholder': '图',

    // ── 文档 diff / 类型标签 ─────────────────────────────────────────
    'ai.document.kind.point': '点',
    'ai.document.kind.line': '直线',
    'ai.document.kind.polyline': '折线',
    'ai.document.kind.circle': '圆',
    'ai.document.kind.arc': '圆弧',
    'ai.document.kind.ellipse': '椭圆',
    'ai.document.kind.spline': '样条',
    'ai.document.kind.trimmed-curve': '修剪曲线',
    'ai.document.kind.offset-curve': '偏移曲线',
    'ai.document.kind.nurbs-curve': 'NURBS 曲线',
    'ai.document.kind.planar-surface': '平面',
    'ai.document.kind.extrude-surface': '拉伸面',
    'ai.document.kind.revolve-surface': '旋转面',
    'ai.document.kind.loft-surface': '放样面',
    'ai.document.kind.sweep-surface': '扫掠面',
    'ai.document.kind.patch-surface': '嵌补面',
    'ai.document.kind.trimmed-surface': '修剪面',
    'ai.document.kind.joined-surface': '缝合面',
    'ai.document.kind.offset-surface': '偏移面',
    'ai.document.kind.shell-surface': '壳面',
    'ai.document.kind.polysurface': '多重曲面',
    'ai.document.kind.mesh': '网格',
    'ai.document.kind.linear-dimension': '尺寸标注',
    'ai.document.kind.text': '文字',
    'ai.document.kind.leader': '引线',
    'ai.document.kind.level': '标高',
    'ai.document.kind.block-definition': '块定义',
    'ai.document.kind.block-instance': '块实例',
    'ai.document.kind.layer': '图层',
    'ai.document.unknown-kind': '未知对象',
    'ai.document.diff.created': '已创建：{items}',
    'ai.document.diff.modified': '已修改：{items}',
    'ai.document.diff.deleted': '已删除：{items}',
    'ai.document.diff.none': '本轮未修改文档。',
    'ai.document.diff.undo': '；可用 undo 撤销。',
    'ai.document.diff.no-undo': '。',
    'ai.document.brief': '对象 {count}{details} · 图层 {layers}',
    'ai.document.brief-details': '（{items}）',
    'ai.document.undo.nothing': '上一轮没有可撤销的修改。',
    'ai.document.undo.depth-changed': '本轮之后文档历史已发生变化，请使用 Ctrl+Z 手动撤销。',
    'ai.document.undo.no-executor': '当前文档未暴露 undo 入口，请按 Ctrl+Z 手动撤销。',
    'ai.document.undo.failed': '撤销失败',
    'ai.document.undo.depth-mismatch':
      '预期回退到历史深度 {expected}，实际为 {actual}；请检查文档状态。',

    // ── 计划校验 / 解析 ──────────────────────────────────────────────
    'ai.plan.default-task-title': '任务 {index}',
    'ai.plan.parse.no-json':
      '模型回复里没有找到计划 JSON。计划必须是一个对象（goal / assumptions / risks / tasks / budget），可以放在 markdown 的 json 代码围栏里；请重新生成，或在回复里补一个合法 JSON。',
    'ai.plan.parse.not-plan':
      '模型回复里的 JSON 不是计划对象（没有 goal / tasks；顶层字段：{keys}）。请让它按计划 JSON 契约重新输出。',
    'ai.plan.parse.empty-keys': '空',
    'ai.plan.validation.goal-missing': '计划缺少目标（goal）：用一句话说清这次要做什么。',
    'ai.plan.validation.tasks-empty': '计划至少要有一条任务。',
    'ai.plan.validation.task-id-missing': '任务缺少 id。',
    'ai.plan.validation.task-id-duplicate': '任务 id {id} 重复。',
    'ai.plan.validation.task-title-missing': '任务缺少标题。',
    'ai.plan.validation.task-objective-missing': '任务缺少目标（objective）。',
    'ai.plan.validation.task-assignee-invalid': 'assignee 只能是 planner / modeler / reviewer。',
    'ai.plan.validation.task-readonly-role': '{role} 是只读角色，不能有写任务。',
    'ai.plan.validation.task-planner-not-executable':
      'planner 只产出计划、不执行任务：把这条改派给 modeler（独立复核由 reviewer 在计划完成后自动执行，不需要单列）。',
    'ai.plan.validation.task-write-acceptance': '写任务必须有验收标准（acceptance）。',
    'ai.plan.validation.task-tool-unknown': '计划引用了不存在的工具 {tool}。',
    'ai.plan.validation.task-role-tool': '{role} 只能使用只读工具，{tool} 是 {impact}。',
    'ai.plan.validation.task-dep-self': '任务 {taskId} 依赖自己。',
    'ai.plan.validation.task-dep-missing': '任务 {taskId} 依赖的 {dependency} 不存在。',
    'ai.plan.validation.task-dep-cycle': '任务依赖成环：{cycle}。',

    // ── Markdown 渲染 ────────────────────────────────────────────────
    'ai.markdown.copy': '复制',
    'ai.markdown.copy-code': '复制代码',
    'ai.markdown.copy-failed': '复制失败',
    'ai.markdown.copy-failed-hint': '复制失败：当前环境不允许写入剪贴板',
    'ai.markdown.copied': '已复制',
    'ai.markdown.copied-hint': '已复制到剪贴板',
    'ai.markdown.task-done': '已完成',
    'ai.markdown.task-todo': '未完成',

    // ── 上下文预算 / 图片 / 语音 / 会话 / 规则客户端 ─────────────────
    'ai.context-budget.not-array': '历史不是数组，未做任何修改',
    'ai.image.invalid-file': '没有选择有效的图片文件。',
    'ai.image.error.too-large-file': '单张图片不能超过 {mb} MB。',
    'ai.image.upload.http-failed': '上传图片失败（HTTP {status}）。',
    'ai.image.upload.unsupported': '当前环境不支持图片上传。',
    'ai.image.upload.network': '上传图片失败：网络或代理不可达。',
    'ai.image.upload.incomplete': '服务端返回的图片信息不完整。',
    'ai.voice.error.empty-recording': '没有录到声音（录音数据为空）',
    'ai.voice.error.decode': '录音解码失败',
    'ai.voice.error.no-speech': '没有录到声音',
    'ai.voice.error.not-started': '麦克风尚未开始录音',
    'ai.voice.error.unsupported': '当前浏览器不支持语音录音',
    'ai.voice.error.already-started': '录音已开始',
    'ai.voice.error.cancelled': '录音已取消',
    'ai.voice.error.recording-failed': '录音失败',
    'ai.voice.error.finishing': '录音正在结束',
    'ai.session.no-fetch': '当前环境没有 fetch',
    'ai.session.http-error': '会话接口返回 {status}',
    'ai.session.invalid-response': '当前会话接口返回了无法识别的响应',
    'ai.session.none': '还没有会话',
    'ai.session.switched': '会话已切换',
    'ai.rules.http-error': '规则接口返回 {status}',
    'ai.rules.network-error': '网络错误',
    'ai.rules.invalid-response': '规则响应格式不合法（缺少 rules 数组）',

    // ── 运行时流水 / 会话事件 ────────────────────────────────────────
    'ai.runtime.write-undo-missing.no-undo':
      '写操作 {name} 没有产生 undo：文档可能被绕过 store 修改，无法撤销。',
    'ai.runtime.write-undo-missing.multiple':
      '写操作 {name} 一次产生了 {delta} 条 undo（应为 1 条）。',
    'ai.runtime.session-note.captain-start': '队长开始一轮对话',
    'ai.runtime.session-note.turn-failed': 'turn 失败：{message}',
    'ai.runtime.session-note.context-overflow':
      '上下文超限自动压缩重试（第 {attempt} 次）：{before} → {after} 字符。',
    'ai.runtime.steer-prefix': '（中途补充，上一轮已结束）{text}',
    'ai.runtime.session-note.plan-parse-failed': '计划解析失败：{error}',
    'ai.runtime.plan-propose-failed-unavailable': '计划提交失败（会话不可用）',
    'ai.runtime.revise.running': '当前仍在运行，先停止再重生成计划。',
    'ai.runtime.revise.plan-busy': '计划正在批准/执行，等这一轮结束再重生成。',
    'ai.runtime.revise.not-returned': '只有已退回的计划才能按原因重生成。',
    'ai.runtime.revise.no-reason': '计划没有退回原因：先退回并写明要改什么。',
    'ai.runtime.revise.text': '按退回原因重生成计划：{reason}',
    'ai.runtime.stopped': '已停止',
    'ai.runtime.approve.running': '当前仍在运行，先停止再批准计划。',
    'ai.runtime.approve.plan-busy': '计划正在批准或执行中，请等这一轮结束。',
    'ai.runtime.stopped-plan-not-run': '已停止，计划未执行。',
    'ai.runtime.plan.propose-failed': '计划提交失败',
    'ai.runtime.plan.approve-failed': '计划批准失败',
    'ai.runtime.return.reason-required': '退回计划必须写原因',
    'ai.runtime.return.failed': '退回失败（会话不可用）',
    'ai.runtime.plan.none-executable': '没有可执行的计划',
    'ai.runtime.plan.budget-steps': '已达到计划预算（{steps} 步）',
    'ai.runtime.plan.budget-minutes': '已达到计划预算（{minutes} 分钟）',
    'ai.runtime.stop-reason.user': '用户停止',
    'ai.runtime.plan.task-failed': '任务失败',
    'ai.runtime.plan.blocked': '有任务的依赖无法满足（前置任务失败或被阻塞）',
    'ai.runtime.plan.no-claimable': '计划还有未完成任务，但没有可调度的任务',
    'ai.runtime.task.attempt': '第 {attempt} 次尝试',
    'ai.runtime.task.stopped': '已停止，恢复后可重试',
    'ai.runtime.review.task-failed': '复核任务 {taskId} 未通过：{problem}',
    'ai.runtime.task.model-incomplete': '模型没有完成这个任务',
    'ai.runtime.task.failed': '任务 {taskId} 失败：{reason}',
    'ai.runtime.task.retry-incomplete': '任务重试后仍未完成',
    'ai.runtime.review.skipped': '计划里没有 modeler 任务，没有实现可复核。',
    'ai.runtime.review.undetermined': '复核输出无法判定：{error}',
    'ai.runtime.review.rejected': '复核拒绝：{problems}',
    'ai.runtime.review.directional': '方向性错误',
    'ai.runtime.review.rounds-failed': '复核 {rounds} 轮仍未通过：{problems}',
    'ai.runtime.review.rounds-failed-no-findings': '复核 {rounds} 轮仍未通过',
    'ai.runtime.review.repair-task': 'reviewer 提出的修复任务',
    'ai.runtime.repair.failed': '修复任务失败：{message}',
    'ai.runtime.repair.model-incomplete': '模型没有完成修复',
    'ai.runtime.plan.escalated-note': '计划升级（需用户裁决）：{reason}',
    'ai.runtime.plan.done-summary': '计划已完成：{goal}；任务 {count} 项，复核通过。',
    'ai.runtime.control-noop': '当前没有运行中的任务。',
    'ai.runtime.stop.done-writes':
      '已停止；此前 {writes} 项修改已生效（不会自动回滚，可用撤销恢复）。',
    'ai.runtime.stop.done-clean': '已停止；本次没有修改模型。',
    'ai.runtime.plan.none-resumable': '没有可恢复的计划',
    'ai.runtime.busy.running': '当前仍在运行',
    'ai.runtime.resume.failed': '恢复失败（会话不可用）',
    'ai.runtime.stopped-plan-not-resumed': '已停止，计划未恢复。',
    'ai.runtime.plan.exit-note': '用户退出协作（计划不再调度）',
    'ai.runtime.compact.note':
      '用户手动压缩上下文（P273 预算）：{before} → {after} 字符，保留最近 {kept} 轮、压缩 {dropped} 轮。',
    'ai.runtime.compact.busy': '已有上下文压缩在进行，等它完成。',
    'ai.runtime.undo.busy': '运行中不能撤销本轮修改；先停止当前任务。',
    'ai.runtime.undo.none': '上一轮没有可撤销的修改。',
    'ai.runtime.undo.stale': '这个撤销入口已过期：之后又开始了新的 turn，请只撤销最近一轮。',
    'ai.runtime.undo.done': '上一轮修改已撤销。',
    'ai.runtime.undo.partial-note': '撤销本轮只完成 {undone} 步，剩余 {remaining} 步未回退：{message}',
    'ai.runtime.undo.failed': '撤销失败',
    'ai.runtime.undo.partial-result': '已回退 {undone} 步，剩余 {remaining} 步未回退：{message}',
    'ai.runtime.undo.done-note': '已撤销本轮 AI 修改（{steps} 步）',
    'ai.tools.solve-blocked': '已拒绝：{reason} 本次没有执行求解。',
    'ai.stream.aborted': '请求已停止',
    'ai.stream.error.aborted': '已停止，不会自动重试。',
    'ai.stream.error.timeout': '这是连接超时，不是你点了停止；可稍后重试。',
    'ai.stream.error.rate-limit': '服务商限流（HTTP 429）；已按 Retry-After/指数退避重试，仍失败请稍后再试。',
    'ai.stream.error.server': '服务商暂时不可用（HTTP 5xx）；已重试，仍失败请稍后再试。',
    'ai.stream.error.auth': 'API Key 无效或无权限；请在设置里检查 Key。',
    'ai.stream.error.network': '网络或代理不可达；检查网络后重试。',
    'ai.stream.error.http': '请检查接口地址与请求参数。',
    'ai.stream.bad-line': 'AI 流返回了不是 JSON 的一行：{text}',
    'ai.stream.http-fallback': 'AI 代理返回 {status}',
    'ai.stream.no-body': 'AI 代理没有返回流式响应体：请确认服务端已升级到 /api/ai/chat/stream。',
    'ai.stream.event-error': 'AI 流返回错误',
    'ai.stream.no-done': 'AI 流结束了但没有 done 事件：无法判断这一步是否完成。',
    'ai.stream.no-fetch': '当前环境没有 fetch，无法调用 AI 代理',
    'ai.no-tools.agent':
      '当前 profile 没有可调用的工具：AI 不能替你改模型，也不会假装能算。请先给当前专业接入工具插件。',
    'ai.panel.no-fetch-transcribe': '当前环境没有 fetch，无法调用语音识别代理',
    'ai.panel.transcribe-http': '语音识别失败（HTTP {status}）',
    'ai.panel.transcribe-empty': '语音识别没有返回文本。',
    'ai.runtime.stop-reason.switch-workspace': '切换工作区',
    'ai.tools.workspace-switched': '已切换工作区：旧工作区的工具调用已取消，本次没有执行。',
    'ai.reason.image-disabled': '「图片输入」已在设置中关闭。',
    'ai.reason.image-key-required': '配置模型 API Key 后才能上传图片。',
    'ai.reason.speech-key-deepseek':
      '未配置语音识别 API Key：请在 设置 → 语音识别 填写，或设置 DEEPSEEK_API_KEY 环境变量。',
    'ai.reason.speech-key-speech':
      '未配置语音识别 API Key：请在 设置 → 语音识别 填写，或设置 SPEECH_API_KEY 环境变量。',
    'ai.reason.invalid-base-url': '接口地址不可用：{reason}',
    'ai.reason.profile-missing-speech': '当前 profile（{profile}）没有装配语音识别插件。',
    'ai.reason.profile-missing-ai': '当前 profile（{profile}）没有装配 AI 插件。',
    'ai.reason.permission-no-disk':
      '没有打开磁盘项目；AI 保持默认 L1 安全编辑。项目权限只适用于磁盘项目。',
    'ai.reason.permission-fixture':
      '演示夹具不是磁盘项目，不支持项目级权限；AI 保持默认 L1 安全编辑。',
    'ai.reason.permission-no-project': '没有打开磁盘项目；AI 保持默认 L1 安全编辑。',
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
    'ai.model.selector-aria': 'Choose model and thinking effort (current: {label})', // needs-review
    'ai.model.menu-aria': 'Model and thinking effort', // needs-review
    'ai.model.row-model': 'Model', // needs-review
    'ai.model.row-effort': 'Thinking effort', // needs-review
    'ai.model.default': 'Model default', // needs-review
    'ai.model.follow-settings': 'Follow settings default', // needs-review
    'ai.model.search-placeholder': 'Search models', // needs-review
    'ai.model.search-clear': 'Clear search', // needs-review
    'ai.model.empty': 'No models available', // needs-review
    'ai.model.search-empty': 'No matching models', // needs-review
    'ai.model.loading': 'Loading model catalog…', // needs-review
    'ai.model.retry': 'Retry', // needs-review
    'ai.model.catalog-failed': 'Could not load model catalog: {message}', // needs-review
    'ai.model.catalog-failed-unknown': 'Could not read model catalog', // needs-review
    'ai.model.catalog-invalid': 'The model catalog response is malformed', // needs-review
    'ai.model.catalog-mismatch': 'The model catalog does not match the current provider; retry', // needs-review
    'ai.model.no-fetch': 'Model catalog is unavailable in this environment', // needs-review
    'ai.model.current-missing': 'Current model {model} is not in the catalog; choose another', // needs-review
    'ai.model.no-reasoning': 'This model offers no thinking-effort levels', // needs-review
    'ai.model.save-failed': 'Could not save: {message}', // needs-review
    'ai.model.save-failed-unknown': 'Unknown error', // needs-review
    'ai.model.save-unavailable': 'This host does not support switching models', // needs-review
    'ai.model.session-unavailable': 'Could not create a session; the model was not saved', // needs-review
    'ai.state.thinking': 'Thinking…', // needs-review
    'ai.state.tool': 'Running tool…', // needs-review
    'ai.state.processing': 'Processing…', // needs-review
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

    // ── Panel chrome / slash commands ───────────────────────────────
    'ai.panel.title': 'AI assistant',
    'ai.badge.running.text': 'Running',
    'ai.badge.running.title': 'AI is replying',
    'ai.badge.unread.text': 'Unread',
    'ai.badge.unread.title': 'New AI content; click to view',
    'ai.badge.error.text': 'Error',
    'ai.slash.aria': 'Slash commands',
    'ai.slash.plan.label': 'Plan mode',
    'ai.slash.plan.description': 'Toggle plan mode: produce a plan first, then approve it',
    'ai.slash.steer.label': 'Queue mode',
    'ai.slash.steer.description': 'Choose how the next queued instruction is delivered',
    'ai.slash.stop.label': 'Stop',
    'ai.slash.stop.description': 'Stop the current turn (completed writes are not rolled back)',
    'ai.slash.clear.label': 'Clear',
    'ai.slash.clear.description': 'Clear the current conversation (messages and queue)',
    'ai.slash.compact.label': 'Compact context',
    'ai.slash.compact.description': 'Compact to the current context budget (keep the last 2 turns)',
    'ai.slash.help.label': 'Help',
    'ai.slash.help.description': 'List all slash commands and keyboard usage',
    'ai.slash.current': ' (current: {value})',
    'ai.slash.stop-idle': 'No turn is running',
    'ai.legal-note':
      '/ shows slash commands. AI output may be wrong and needs human review; conversations and images are sent to the model provider',
    'ai.context.meter-title':
      'Estimated context usage (characters: system + saved history; not a tokenizer)',
    'ai.avatar.user': 'Me',
    'ai.list.separator': ', ',
    'ai.list.semicolon': '; ',

    // ── Plan card and collaboration ─────────────────────────────────
    'ai.plan.aria': 'Plan awaiting approval',
    'ai.plan.title': 'Plan',
    'ai.plan.status.proposed': 'Awaiting approval',
    'ai.plan.status.returned': 'Returned',
    'ai.plan.status.approved': 'Approved',
    'ai.plan.status.running': 'Running',
    'ai.plan.status.paused': 'Paused',
    'ai.plan.status.halted': 'Stopped',
    'ai.plan.status.escalated': 'Needs decision',
    'ai.plan.status.done': 'Done',
    'ai.plan.goal-placeholder': 'Plan goal',
    'ai.plan.approve': 'Approve and run',
    'ai.plan.return': 'Return',
    'ai.plan.resume': 'Resume',
    'ai.plan.revise': 'Regenerate from return reason',
    'ai.plan.exit': 'Exit collaboration',
    'ai.plan.return-reason-placeholder': 'Return reason (required: say which item to change)',
    'ai.plan.review.invalid': 'Reviewer review: undetermined ({error})',
    'ai.plan.review.invalid-fallback': 'output is not verdict JSON',
    'ai.plan.review.head': 'Reviewer review: {verdict}{findings}',
    'ai.plan.review.round': 'Result review round {round}: {verdict}{findings}',
    'ai.plan.deps-placeholder': 'Dependencies (comma-separated)',
    'ai.plan.writes': 'Write',
    'ai.plan.tools-placeholder': 'Tools (comma-separated)',
    'ai.plan.acceptance-placeholder': 'Acceptance (semicolon-separated)',
    'ai.plan.issue': '{field}: {message}',
    'ai.plan.issue-fallback': 'Issue',
    'ai.plan.return-reason-required': 'Returning a plan requires a reason: say what to change and how.',
    'ai.plan.return-failed': 'Return failed',
    'ai.plan.resume-failed': 'Resume failed',
    'ai.plan.stop-notice':
      'Plan stopped (halted). Unstarted tasks stay pending; you can Resume or Exit collaboration.',
    'ai.plan.approved-notice':
      'Plan approved and started (writes run serially, apply automatically, and can be undone).',
    'ai.plan.paused-notice': 'Plan paused: {reason}',
    'ai.plan.escalated-notice': 'Plan escalated for your decision: {reason}',
    'ai.plan.done': 'Plan completed.',
    'ai.plan.returned-notice': 'Plan returned: {reason}',
    'ai.plan.resumed-notice': 'Plan resumed from its unfinished tasks.',
    'ai.plan.waiting-bar': 'Plan awaiting approval',
    'ai.plan.paused-bar': 'Plan paused',
    'ai.plan.escalated-bar': 'Plan needs a decision',
    'ai.plan.repair-notice':
      'Review round {round} did not pass; created repair task {taskId} for the modeler.',
    'ai.plan.status-line': 'Plan {status}{reason}',
    'ai.plan.reason-suffix': ': {reason}',
    'ai.plan.invalid': 'Plan did not pass validation',
    'ai.plan.parse-failed': 'Plan parsing failed',

    // ── Roles / reviews / mailbox ───────────────────────────────────
    'ai.role.planner': 'Planner',
    'ai.role.modeler': 'Modeler',
    'ai.role.reviewer': 'Reviewer',
    'ai.role.planner.description':
      'Read-only tools; breaks complex requests into an executable plan (no writes).',
    'ai.role.modeler.description':
      'All tools; executes plan tasks, applying undoable writes to the document layer only.',
    'ai.role.reviewer.description':
      'Read-only tools; independently reviews the plan and results, returning a verdict and findings.',
    'ai.role.start': '{label} ({role}) started',
    'ai.role.task': '{label} ({role}) · {taskId}',
    'ai.steer.prefix': '(user follow-up) {text}',
    'ai.task.line': '{taskId} {label}: {status}{note}',
    'ai.task.note-suffix': ' ({note})',
    'ai.mailbox.line': 'Mailbox {from} → {to} ({kind}): {summary}',
    'ai.review.round': 'round {round}',
    'ai.review.head': 'Review {round}: {verdict}',
    'ai.review.undetermined': 'undetermined',

    // ── Input hints / queue / send ──────────────────────────────────
    'ai.hint.input':
      'Enter to send; type / for commands; plan mode {plan}; queue mode {queue}',
    'ai.hint.plan-on': 'on',
    'ai.hint.plan-off': 'off',
    'ai.hint.queue-steer': 'inject next step',
    'ai.hint.queue-followup': 'send after this turn',
    'ai.queue.summary':
      '{count} queued ({steer} injected next step / {followup} sent after this turn)',
    'ai.queue.mode.steer': 'Inject next step',
    'ai.queue.mode.followup': 'Send after this turn',
    'ai.queue.move-top': 'Move to top',
    'ai.queue.remove': 'Remove',
    'ai.queue.busy-plan': 'A plan is awaiting approval or running; send again after this round.',
    'ai.queue.busy-generic': 'The AI is busy; send again after the current round.',
    'ai.project.switching': 'Switching workspaces; wait a moment before sending.',
    'ai.project.switch-busy':
      'The current conversation has not finished yet; cannot switch workspaces. Try again shortly.',
    'ai.control.with-images':
      'Control commands (such as stop or cancel) cannot include images. Remove the images or clear the input and try again.',
    'ai.send.busy-plan-approval':
      'A plan is awaiting approval or running; send again shortly.',
    'ai.send.control-with-images': 'Control commands cannot include images; remove the images first.',

    // ── Slash command feedback ──────────────────────────────────────
    'ai.notice.plan-on':
      'Plan mode on: the next instruction produces a read-only plan for approval; after approval writes apply automatically (and can still be undone).',
    'ai.notice.plan-off': 'Plan mode off: the next instruction runs directly.',
    'ai.notice.steer-on':
      'Queue mode: inject next step (submissions while running are injected at the next step boundary).',
    'ai.notice.steer-off':
      'Queue mode: send after this turn (submissions while running are sent as a new turn once the current turn ends).',
    'ai.notice.no-running': 'No turn is running.',
    'ai.notice.unknown-command': 'Unknown command: {name}. Type /help to see available commands.',
    'ai.clear.compacting': 'Context compaction is still running; wait for it before clearing.',
    'ai.clear.running': 'Cannot clear while running; type /stop first.',
    'ai.compact.busy-compacting': 'Context compaction is already running; wait for it to finish.',
    'ai.compact.busy-running': 'Cannot compact while running; type /stop first.',
    'ai.compact.empty': 'No conversation history to compact (0 turns).',
    'ai.compact.failed': 'Compaction failed: {message}; context unchanged.',
    'ai.compact.noop':
      'No compaction needed: current history is {chars} characters (~{tokens} tokens), within the {budget}-character budget; keeping {kept} turns.',
    'ai.compact.tool-note':
      '; {count} additional tool results were trimmed to the 8192-character budget',
    'ai.compact.semantic-note': ' (semantic summary generated)',
    'ai.compact.success':
      'Context compacted: {before} → {after} characters (~{beforeTokens} → {afterTokens} tokens); kept the last {kept} turns and compacted {dropped} turns ({beforeMessages} → {afterMessages} messages){toolNote}{semanticNote}. Session snapshot synced: refresh restores only the kept turns.',
    'ai.help.commands': 'Available commands: {commands}.',
    'ai.help.usage':
      'Type / to open the menu, ↑↓ to select, Enter to run, Esc to close the menu only; press Esc while running to stop (completed writes are not rolled back).',

    // ── Undo / runtime events ───────────────────────────────────────
    'ai.undo.expired': 'Undo this turn (expired)',
    'ai.undo.expired-title':
      'A newer turn has started, so this turn can no longer be undone here; use Ctrl+Z to undo manually.',
    'ai.undo.button': 'Undo this turn',
    'ai.undo.button-steps': 'Undo this turn ({count} steps)',
    'ai.undo.done': 'Undid {count} modifications from this turn.',
    'ai.undo.stale-fallback': 'The undo entry has expired.',
    'ai.undo.reverted': 'Undo this turn (reverted)',
    'ai.undo.failed-fallback': 'Failed to undo this turn.',
    'ai.event.write-undo-missing':
      'The write produced no undo entry, so it cannot be undone.',
    'ai.event.context-overflow':
      'Context exceeded the model window; automatically compacted more aggressively ({before} → {after} characters) and retried.',
    'ai.event.ai-done': 'AI finished: {summary}',
    'ai.event.not-modified': 'No document changes this turn.',
    'ai.event.stopped': 'Stopped.',
    'ai.event.stopped-bar': 'Stopped',
    'ai.event.no-tasks': 'No task is currently running.',
    'ai.event.interrupted':
      'The previous turn was interrupted (refresh, page close, or process restart); messages and plan were restored from the server.',
    'ai.event.error-fallback': 'AI error',

    // ── Python sandbox card ─────────────────────────────────────────
    'ai.python.batch-title': 'Python batch modeling',
    'ai.python.calc-title': 'Python computation',
    'ai.python.sandbox-unavailable': 'Python sandbox not ready',
    'ai.python.batch-failed': 'Python batch modeling failed',
    'ai.python.calc-failed': 'Python computation failed',
    'ai.python.copy': 'Copy script',
    'ai.python.copied': 'Copied',
    'ai.python.copy-failed': 'Copy failed',
    'ai.python.details-title': 'Click to expand / collapse details',
    'ai.python.exec-failed': 'Python sandbox execution failed',
    'ai.python.traceback': 'View traceback',
    'ai.python.rejected-ops': 'View rejected operations ({count})',
    'ai.python.source': 'View source',
    'ai.python.truncated': 'Note: output exceeded the 8 KB limit and was truncated.',
    'ai.python.applied-count': 'Applied {applied} / {total} write operations',
    'ai.python.applied-count-no-total': 'Applied {applied} write operations',
    'ai.python.rejected-count': '{count} rejected',
    'ai.python.rolled-back': 'Rolled back',
    'ai.python.batch-prefix': 'Batch modeling: {summary}',

    // ── Context usage / image placeholder ───────────────────────────
    'ai.context.measured': '; last measured {tokens} prompt tokens',
    'ai.context.cache': ' (KV-cache hit {tokens}, {percent}%)',
    'ai.context.compact-hint': ' (/compact recommended)',
    'ai.context.budget-tokens':
      'max context {budgetTokens} tokens (estimated as {budgetChars}-character budget at 4 chars ≈ 1 token)',
    'ai.context.budget-chars': 'budget {budgetChars} characters',
    'ai.context.main':
      'Context usage {chars} characters (system {system} + history {history}), {budget}; about {tokens} tokens (estimated at 4 chars ≈ 1 token, not a tokenizer){measured}. History uses the saved untrimmed length; requests are trimmed by turn to the budget, and /compact compacts on demand.',
    'ai.context.unavailable': 'Context usage unavailable',
    'ai.image.placeholder': 'IMG',

    // ── Document diff / kind labels ─────────────────────────────────
    'ai.document.kind.point': 'Point',
    'ai.document.kind.line': 'Line',
    'ai.document.kind.polyline': 'Polyline',
    'ai.document.kind.circle': 'Circle',
    'ai.document.kind.arc': 'Arc',
    'ai.document.kind.ellipse': 'Ellipse',
    'ai.document.kind.spline': 'Spline',
    'ai.document.kind.trimmed-curve': 'Trimmed curve',
    'ai.document.kind.offset-curve': 'Offset curve',
    'ai.document.kind.nurbs-curve': 'NURBS curve',
    'ai.document.kind.planar-surface': 'Planar surface',
    'ai.document.kind.extrude-surface': 'Extruded surface',
    'ai.document.kind.revolve-surface': 'Revolved surface',
    'ai.document.kind.loft-surface': 'Lofted surface',
    'ai.document.kind.sweep-surface': 'Swept surface',
    'ai.document.kind.patch-surface': 'Patch surface',
    'ai.document.kind.trimmed-surface': 'Trimmed surface',
    'ai.document.kind.joined-surface': 'Joined surface',
    'ai.document.kind.offset-surface': 'Offset surface',
    'ai.document.kind.shell-surface': 'Shell surface',
    'ai.document.kind.polysurface': 'Polysurface',
    'ai.document.kind.mesh': 'Mesh',
    'ai.document.kind.linear-dimension': 'Linear dimension',
    'ai.document.kind.text': 'Text',
    'ai.document.kind.leader': 'Leader',
    'ai.document.kind.level': 'Level',
    'ai.document.kind.block-definition': 'Block definition',
    'ai.document.kind.block-instance': 'Block instance',
    'ai.document.kind.layer': 'Layer',
    'ai.document.unknown-kind': 'Unknown object',
    'ai.document.diff.created': 'Created: {items}',
    'ai.document.diff.modified': 'Modified: {items}',
    'ai.document.diff.deleted': 'Deleted: {items}',
    'ai.document.diff.none': 'No document changes this turn.',
    'ai.document.diff.undo': '; can be undone with undo.',
    'ai.document.diff.no-undo': '.',
    'ai.document.brief': 'Objects {count}{details} · layers {layers}',
    'ai.document.brief-details': ' ({items})',
    'ai.document.undo.nothing': 'There are no modifications from the last turn to undo.',
    'ai.document.undo.depth-changed':
      'Document history changed after this turn; use Ctrl+Z to undo manually.',
    'ai.document.undo.no-executor':
      'The current document exposes no undo entry; use Ctrl+Z to undo manually.',
    'ai.document.undo.failed': 'Undo failed',
    'ai.document.undo.depth-mismatch':
      'Expected to revert to history depth {expected}, but got {actual}; check the document state.',

    // ── Plan validation / parsing ───────────────────────────────────
    'ai.plan.default-task-title': 'Task {index}',
    'ai.plan.parse.no-json':
      'No plan JSON was found in the model reply. A plan must be an object (goal / assumptions / risks / tasks / budget), optionally in a markdown json fence; regenerate it or add valid JSON to the reply.',
    'ai.plan.parse.not-plan':
      'The JSON in the model reply is not a plan object (no goal / tasks; top-level fields: {keys}). Ask it to output the plan JSON contract.',
    'ai.plan.parse.empty-keys': 'empty',
    'ai.plan.validation.goal-missing':
      'The plan is missing a goal: state in one sentence what this turn should do.',
    'ai.plan.validation.tasks-empty': 'The plan needs at least one task.',
    'ai.plan.validation.task-id-missing': 'Task is missing an id.',
    'ai.plan.validation.task-id-duplicate': 'Task id {id} is duplicated.',
    'ai.plan.validation.task-title-missing': 'Task is missing a title.',
    'ai.plan.validation.task-objective-missing': 'Task is missing an objective.',
    'ai.plan.validation.task-assignee-invalid':
      'assignee must be one of planner / modeler / reviewer.',
    'ai.plan.validation.task-readonly-role': '{role} is a read-only role and cannot own a write task.',
    'ai.plan.validation.task-planner-not-executable':
      'The planner only produces plans and does not run tasks: reassign this task to the modeler (the reviewer independently reviews after the plan finishes; no separate task is needed).',
    'ai.plan.validation.task-write-acceptance':
      'Write tasks must have acceptance criteria.',
    'ai.plan.validation.task-tool-unknown': 'The plan references a nonexistent tool {tool}.',
    'ai.plan.validation.task-role-tool':
      '{role} may use only read-only tools; {tool} is {impact}.',
    'ai.plan.validation.task-dep-self': 'Task {taskId} depends on itself.',
    'ai.plan.validation.task-dep-missing':
      'Task {taskId} depends on {dependency}, which does not exist.',
    'ai.plan.validation.task-dep-cycle': 'Task dependencies form a cycle: {cycle}.',

    // ── Markdown rendering ──────────────────────────────────────────
    'ai.markdown.copy': 'Copy',
    'ai.markdown.copy-code': 'Copy code',
    'ai.markdown.copy-failed': 'Copy failed',
    'ai.markdown.copy-failed-hint': 'Copy failed: clipboard writes are not allowed here',
    'ai.markdown.copied': 'Copied',
    'ai.markdown.copied-hint': 'Copied to clipboard',
    'ai.markdown.task-done': 'Completed',
    'ai.markdown.task-todo': 'Not completed',

    // ── Context budget / images / voice / session / rules clients ───
    'ai.context-budget.not-array': 'History is not an array; nothing was changed',
    'ai.image.invalid-file': 'No valid image file was selected.',
    'ai.image.error.too-large-file': 'Each image must be at most {mb} MB.',
    'ai.image.upload.http-failed': 'Image upload failed (HTTP {status}).',
    'ai.image.upload.unsupported': 'Image upload is not supported in this environment.',
    'ai.image.upload.network': 'Image upload failed: the network or proxy is unreachable.',
    'ai.image.upload.incomplete': 'The server returned incomplete image information.',
    'ai.voice.error.empty-recording': 'No audio was recorded (recording data is empty)',
    'ai.voice.error.decode': 'Could not decode the recording',
    'ai.voice.error.no-speech': 'No audio was recorded',
    'ai.voice.error.not-started': 'The microphone has not started recording',
    'ai.voice.error.unsupported': 'This browser does not support voice recording',
    'ai.voice.error.already-started': 'Recording has already started',
    'ai.voice.error.cancelled': 'Recording was cancelled',
    'ai.voice.error.recording-failed': 'Recording failed',
    'ai.voice.error.finishing': 'Recording is finishing',
    'ai.session.no-fetch': 'fetch is unavailable in this environment',
    'ai.session.http-error': 'Session API returned {status}',
    'ai.session.invalid-response': 'The session API returned an unrecognized response',
    'ai.session.none': 'No session yet',
    'ai.session.switched': 'The session has switched',
    'ai.rules.http-error': 'Rules API returned {status}',
    'ai.rules.network-error': 'network error',
    'ai.rules.invalid-response': 'Invalid rules response (missing rules array)',

    // ── Runtime trace / session events ──────────────────────────────
    'ai.runtime.write-undo-missing.no-undo':
      'Write operation {name} produced no undo entry: the document may have been modified outside the store, so it cannot be undone.',
    'ai.runtime.write-undo-missing.multiple':
      'Write operation {name} produced {delta} undo entries at once (expected 1).',
    'ai.runtime.session-note.captain-start': 'Captain started a conversation turn',
    'ai.runtime.session-note.turn-failed': 'Turn failed: {message}',
    'ai.runtime.session-note.context-overflow':
      'Context overflow auto-compaction retry (attempt {attempt}): {before} → {after} characters.',
    'ai.runtime.steer-prefix': '(interjected mid-turn, after the previous turn ended) {text}',
    'ai.runtime.session-note.plan-parse-failed': 'Plan parsing failed: {error}',
    'ai.runtime.plan-propose-failed-unavailable':
      'Submitting the plan failed (session unavailable)',
    'ai.runtime.revise.running':
      'Still running; stop first before regenerating the plan.',
    'ai.runtime.revise.plan-busy':
      'The plan is being approved or executed; regenerate after this round ends.',
    'ai.runtime.revise.not-returned':
      'Only a returned plan can be regenerated from its return reason.',
    'ai.runtime.revise.no-reason':
      'The plan has no return reason: return it and state what to change first.',
    'ai.runtime.revise.text': 'Regenerate the plan from the return reason: {reason}',
    'ai.runtime.stopped': 'Stopped',
    'ai.runtime.approve.running': 'Still running; stop first before approving the plan.',
    'ai.runtime.approve.plan-busy':
      'The plan is being approved or executed; wait for this round to end.',
    'ai.runtime.stopped-plan-not-run': 'Stopped; the plan was not executed.',
    'ai.runtime.plan.propose-failed': 'Submitting the plan failed',
    'ai.runtime.plan.approve-failed': 'Approving the plan failed',
    'ai.runtime.return.reason-required': 'Returning a plan requires a reason',
    'ai.runtime.return.failed': 'Return failed (session unavailable)',
    'ai.runtime.plan.none-executable': 'No executable plan',
    'ai.runtime.plan.budget-steps': 'Reached the plan budget ({steps} steps)',
    'ai.runtime.plan.budget-minutes': 'Reached the plan budget ({minutes} minutes)',
    'ai.runtime.stop-reason.user': 'Stopped by user',
    'ai.runtime.plan.task-failed': 'Task failed',
    'ai.runtime.plan.blocked':
      'A task has unmet dependencies (an upstream task failed or was blocked)',
    'ai.runtime.plan.no-claimable':
      'The plan still has unfinished tasks, but none are schedulable',
    'ai.runtime.task.attempt': 'Attempt {attempt}',
    'ai.runtime.task.stopped': 'Stopped; retryable after resume',
    'ai.runtime.review.task-failed': 'Review task {taskId} did not pass: {problem}',
    'ai.runtime.task.model-incomplete': 'The model did not finish this task',
    'ai.runtime.task.failed': 'Task {taskId} failed: {reason}',
    'ai.runtime.task.retry-incomplete': 'The task is still incomplete after retrying',
    'ai.runtime.review.skipped':
      'The plan has no modeler tasks, so there is no implementation to review.',
    'ai.runtime.review.undetermined': 'Review output is undetermined: {error}',
    'ai.runtime.review.rejected': 'Review rejected: {problems}',
    'ai.runtime.review.directional': 'fundamental direction error',
    'ai.runtime.review.rounds-failed':
      'Review did not pass after {rounds} rounds: {problems}',
    'ai.runtime.review.rounds-failed-no-findings':
      'Review did not pass after {rounds} rounds',
    'ai.runtime.review.repair-task': 'Repair task proposed by the reviewer',
    'ai.runtime.repair.failed': 'Repair task failed: {message}',
    'ai.runtime.repair.model-incomplete': 'The model did not finish the repair',
    'ai.runtime.plan.escalated-note': 'Plan escalated for user decision: {reason}',
    'ai.runtime.plan.done-summary':
      'Plan completed: {goal}; {count} tasks, review passed.',
    'ai.runtime.control-noop': 'No task is currently running.',
    'ai.runtime.stop.done-writes':
      'Stopped; {writes} earlier modifications remain applied (not rolled back automatically; undo can restore them).',
    'ai.runtime.stop.done-clean': 'Stopped; the model was not modified.',
    'ai.runtime.plan.none-resumable': 'No resumable plan',
    'ai.runtime.busy.running': 'Still running',
    'ai.runtime.resume.failed': 'Resume failed (session unavailable)',
    'ai.runtime.stopped-plan-not-resumed': 'Stopped; the plan was not resumed.',
    'ai.runtime.plan.exit-note': 'User exited collaboration (the plan is no longer scheduled)',
    'ai.runtime.compact.note':
      'User manually compacted context (P273 budget): {before} → {after} characters, kept the last {kept} turns and compacted {dropped} turns.',
    'ai.runtime.compact.busy': 'Context compaction is already running; wait for it to finish.',
    'ai.runtime.undo.busy': 'Cannot undo this turn while running; stop the current task first.',
    'ai.runtime.undo.none': 'There are no modifications from the last turn to undo.',
    'ai.runtime.undo.stale':
      'This undo entry expired: a newer turn has started, so only the most recent turn can be undone.',
    'ai.runtime.undo.done': 'The last turn was already undone.',
    'ai.runtime.undo.partial-note':
      'Undo completed only {undone} steps; {remaining} steps remain: {message}',
    'ai.runtime.undo.failed': 'Undo failed',
    'ai.runtime.undo.partial-result':
      'Reverted {undone} steps; {remaining} steps remain: {message}',
    'ai.runtime.undo.done-note': 'Undid this turn’s AI modifications ({steps} steps)',
    'ai.tools.solve-blocked':
      'Rejected: {reason} Solving was not executed this time.',
    'ai.stream.aborted': 'Request stopped',
    'ai.stream.error.aborted': 'Stopped; it will not retry automatically.',
    'ai.stream.error.timeout':
      'This was a connection timeout, not your Stop click; retry later.',
    'ai.stream.error.rate-limit':
      'The provider rate-limited the request (HTTP 429); retried with Retry-After/exponential backoff, still failing — try again later.',
    'ai.stream.error.server':
      'The provider is temporarily unavailable (HTTP 5xx); retried, still failing — try again later.',
    'ai.stream.error.auth':
      'The API key is invalid or lacks permission; check the key in Settings.',
    'ai.stream.error.network':
      'The network or proxy is unreachable; check the network and retry.',
    'ai.stream.error.http': 'Check the endpoint URL and request parameters.',
    'ai.stream.bad-line': 'The AI stream returned a line that is not JSON: {text}',
    'ai.stream.http-fallback': 'AI proxy returned {status}',
    'ai.stream.no-body':
      'The AI proxy returned no streaming response body: confirm the server supports /api/ai/chat/stream.',
    'ai.stream.event-error': 'The AI stream returned an error',
    'ai.stream.no-done':
      'The AI stream ended without a done event; cannot determine whether this step completed.',
    'ai.stream.no-fetch': 'fetch is unavailable in this environment; cannot call the AI proxy',
    'ai.no-tools.agent':
      'No tools are available for the current profile: the AI cannot change the model for you and will not pretend to compute anything. Connect a tool plugin for this discipline first.',
    'ai.panel.no-fetch-transcribe':
      'fetch is unavailable in this environment; cannot call the speech recognition proxy',
    'ai.panel.transcribe-http': 'Speech recognition failed (HTTP {status})',
    'ai.panel.transcribe-empty': 'Speech recognition returned no text.',
    'ai.runtime.stop-reason.switch-workspace': 'Switching workspaces',
    'ai.tools.workspace-switched':
      'The workspace switched: tool calls from the old workspace were cancelled and nothing ran.',
    'ai.reason.image-disabled': 'Image input is disabled in Settings.',
    'ai.reason.image-key-required':
      'Configure a model API Key before uploading images.',
    'ai.reason.speech-key-deepseek':
      'Speech recognition API Key not configured: enter it in Settings → Speech recognition or set the DEEPSEEK_API_KEY environment variable.',
    'ai.reason.speech-key-speech':
      'Speech recognition API Key not configured: enter it in Settings → Speech recognition or set the SPEECH_API_KEY environment variable.',
    'ai.reason.invalid-base-url': 'Endpoint unavailable: {reason}',
    'ai.reason.profile-missing-speech':
      'The current profile ({profile}) does not include the speech recognition plugin.',
    'ai.reason.profile-missing-ai':
      'The current profile ({profile}) does not include the AI plugin.',
    'ai.reason.permission-no-disk':
      'No disk project is open; AI stays in the default L1 safe-edit mode. Project permissions apply only to disk projects.',
    'ai.reason.permission-fixture':
      'The demo fixture is not a disk project, so project-level permissions are unavailable; AI stays in the default L1 safe-edit mode.',
    'ai.reason.permission-no-project':
      'No disk project is open; AI stays in the default L1 safe-edit mode.',
  },
}

registerCatalog('ai', aiMessages)

export default aiMessages
