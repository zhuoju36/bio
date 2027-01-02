/**
 * 宿主外壳自己的词条（法律声明、文件对话框、拖放、专业切换、启动/求解提示）。
 *
 * 单独成模块是为了能在 Node 测试里直接校验中英成对；app.js 有 DOM 依赖，
 * 不能在测试里 import。
 */
import { registerCatalog } from '@building-in-one/bio-i18n'

export const HOST_MESSAGES = {
  'zh-CN': {
    'host.legal.title': '法律声明',
    'host.legal.description': '工程辅助软件的使用边界与责任说明',
    'host.legal.open-failed': '打开法律声明失败：{message}',
    'host.legal.version': '版本 {version}',
    'host.legal.close': '关闭',
    'host.legal.status': '法律声明',
    'host.legal.status-title': '查看法律声明（免责声明、AI 与导出合规提示）',
    'host.legal.warranty.heading': '无担保',
    'host.legal.warranty.p1':
      '本软件按“现状”提供，不附带任何明示或默示担保，包括但不限于适销性、特定用途适用性与不侵权担保。',
    'host.legal.warranty.p2':
      '计算结果、规范验算与导出文件都可能因模型、参数、版本或环境差异而不准确；请在采用前自行验证。',
    'host.legal.review.heading': '不用于施工图审查、签字与验收',
    'host.legal.review.p1':
      '本软件是工程辅助工具，不得用于施工图审查、签字或工程验收，也不替代注册工程师的判断与法定签章。',
    'host.legal.engineer.heading': '结果必须由注册工程师复核',
    'host.legal.engineer.p1':
      '结构计算、规范验算、AI 输出与导出文件均可能存在错误或遗漏，必须由具备相应资格的注册工程师独立复核后方可用于工程。',
    'host.legal.ai.heading': 'AI 助手与数据发送',
    'host.legal.ai.p1':
      'AI 输出可能出错，需人工复核；对话内容会发送给模型提供方（如 DeepSeek 等）用于生成回答。',
    'host.legal.ai.p2':
      '请勿在对话中提交依法或依合同不得外传的数据；AI 生成的提案仍需用户在界面上确认后才会写入。',
    'host.legal.data.heading': '项目数据与第三方许可',
    'host.legal.data.p1': '用户对项目数据的合法性、准确性以及上传、导出行为负责。',
    'host.legal.data.p2':
      '本软件以 MIT OR Apache-2.0 双许可分发；完整免责声明见 DISCLAIMER.md，第三方组件的许可与版权声明见 NOTICE 与 THIRD_PARTY_LICENSES.md。',
    'host.file.no-document': '当前环境没有 document，无法选择文件。',
    'host.file.no-picker': '当前环境不支持文件选择框。',
    'host.file.pick-title': '选择文件',
    'host.file.pick-path-title': '选择本机文件',
    'host.file.local-path-label': '本机路径（绝对路径）',
    'host.file.path-placeholder': '/允许根/子目录/图纸.dxf',
    'host.file.cancel': '取消',
    'host.file.upload': '上传文件',
    'host.file.open': '打开',
    'host.file.path-required': '请输入本机文件的绝对路径。',
    'host.file.no-download-document': '当前环境没有 document，无法下载文件。',
    'host.file.no-blob': '当前环境没有 Blob，无法下载文件。',
    'host.file.no-object-url': '当前环境没有 URL.createObjectURL，无法下载文件。',
    'host.file.save-title': '保存导出文件',
    'host.file.name-line': '文件名：{name}',
    'host.file.name-line-mime': '文件名：{name}（{mime}）',
    'host.file.save-label': '保存到本机路径（绝对路径）',
    'host.file.save-placeholder': '/允许根/子目录/{name}',
    'host.file.download': '下载',
    'host.file.save-to-path': '保存到本机路径',
    'host.file.save-path-required': '请输入保存到本机路径的绝对路径，或点「下载」。',
    'host.file.check-failed': '路径校验失败（HTTP {status}）。',
    'host.file.dir-title': '选择工作区目录',
    'host.file.dir-label': '工作区目录（绝对路径）',
    'host.file.choose': '选择',
    'host.file.dir-required': '请输入目录的绝对路径。',
    'host.drop.overlay': '松开以打开文件',
    'host.drop.read-failed': '读取拖放文件失败：{message}',
    'host.drop.dispatch-failed': '分发拖放文件失败：{message}',
    'host.drop.unsupported':
      '拖放的文件「{name}」当前工作台不支持打开；请使用「文件 → 打开」。',
    'host.drop.unnamed': '未命名',
    'host.ribbon.new-project': '新建',
    'host.ribbon.group-file': '文件',
    'host.ribbon.group-system': '系统',
    'host.update.available': '可更新 v{latest}',
    'host.update.title':
      '发现 BiO 新版本 v{latest}，点击打开「设置 → 版本与更新」',
    'host.notify.settings-load-failed': '读取插件设置失败：{message}',
    'host.workspace.previous-failed':
      '上次打开的工作区 {workspaceId} 已无法打开：{reason}。记录已清除，回退到默认工作区。',
    'host.workspace.list-load-failed': '读取工作区列表失败：{message}',
    'host.workspace.snapshot-load-failed': '结构工作台首屏快照读取失败：{message}',
    'host.banner.close': '关闭提示',
    'host.shortcut.f5-bind-failed': 'F5 求解快捷键未绑定：{message}',
    'host.shortcut.f5-bad-export':
      'F5 求解快捷键未绑定：shortcuts.js 没有导出预期的接口。',
    'host.shortcut.no-solve-command':
      '功能区里没有「运行分析」命令：请确认结构工作台客户端插件已加载。',
    'host.shortcut.file-bind-failed': '文件快捷键未绑定：{message}',
    'host.shortcut.file-bad-export': '文件快捷键未绑定：shortcuts.js 没有导出预期的接口。',
    'host.shortcut.no-command':
      '功能区里没有命令 {commandId}：请确认结构工作台客户端插件已加载。',
    'host.profile.unsaved-confirm':
      '切换将关闭当前项目，未保存修改会丢失。\n\n确定切换到所选专业吗？',
    'host.profile.open-failed': '打开「切换专业」失败：{message}',
    'host.profile.title': '切换专业',
    'host.profile.description':
      '切换专业会重新装配服务端插件，并整页重载界面。当前打开的项目会关闭；未保存的修改会丢失。',
    'host.profile.confirm-detail': '切换后界面会按新专业重新装配；未保存的文档改动会丢失。',
    'host.profile.confirm-ok': '放弃修改并切换',
    'host.profile.confirm-cancel': '留在当前专业',
    'host.profile.cancelled': '已取消切换：当前专业与项目保持不变。',
    'host.profile.switching': '正在切换…',
    'host.profile.request-failed': '切换请求失败：{message}',
    'host.profile.failed-title': '切换专业失败',
    'host.profile.failed-detail': '当前专业与项目保持不变。检查服务端日志或网络后重试。',
    'host.profile.http-failed': '切换失败（HTTP {status}）',
    'host.profile.failed-detail-simple': '当前专业与项目保持不变。',
    'host.profile.success': '切换成功，正在重新加载…',
    'host.profile.current': '当前正在使用的专业',
    'host.profile.switch-to': '切换到 {name}',
    'host.profile.cancel': '取消',
    'host.profile.command-title': '切换 Bundle',
    'host.profile.command-disabled': '正在切换专业，页面即将重新加载…',
    'host.profile.group-system': '系统',
    'host.profile.read-failed': '读取 profile 失败（HTTP {status}）',
    'host.status.unsaved': '● 未保存',
    'host.startup.workspace-failed':
      '上次打开的工作区 {workspaceId} 打不开：{reason}。记录已清除，请重新打开工作区。',
    'host.startup.workspace-unknown': '未知原因',
    'host.startup.workspace-banner':
      '上次打开的工作区 {workspaceId} 打不开（{reason}）；记录已清除，请从右侧「工作区」重新打开一个项目。',
    'host.startup.workspace-banner-failure':
      '上次打开的工作区 {workspaceId} 已无法打开（{reason}）；记录已清除。',
    'host.startup.workspace-banner-no-fallback':
      '当前没有可打开的工作区，请检查工作区配置。',
    'host.startup.workspace-banner-fallback':
      '已回退到默认工作区 {fallback}，请从右侧「工作区」重新选择。',
    'host.plugin.client-load-failed': '客户端插件 {id} 加载失败：{reason}',
    'host.plugin.load-banner': '{count} 个客户端插件加载失败：{items}',
    'host.plugin.load-item': '{id}（{reason}）',
    'host.plugin.assemble-failed': '插件装配失败 {id}：{reason}',
    'host.plugin.degraded': '插件降级 {id}：缺 {missing}',
    'host.panel.missing': '当前 profile 没有面板 {panelId}',
    'host.startup.failed': '启动失败：{message}',
    'host.solve.request-failed': '求解请求失败：{message}',
    'host.solve.http-failed': '求解失败（HTTP {status}）',
    'host.solve.missing-cases':
      '求解响应缺少 cases 每工况结果对象，视口无法落地结果：服务端与客户端版本可能不一致。',
    'host.solve.stream-missing-cases':
      '求解流结果缺少 cases 每工况结果对象，视口无法落地结果：服务端与客户端版本可能不一致。',
    'host.solve.staged-request-failed': '逐阶段求解请求失败：{message}',
    'host.solve.staged-http-failed': '逐阶段求解失败（HTTP {status}）',
    'host.solve.staged-missing-cases':
      '逐阶段求解响应缺少 cases 每工况结果对象，视口无法落地阶段结果：服务端与客户端版本可能不一致。',
  },
  'en-US': {
    'host.legal.title': 'Legal notice',
    'host.legal.description': 'Scope of use and liability for this engineering support software',
    'host.legal.open-failed': 'Failed to open the legal notice: {message}',
    'host.legal.version': 'Version {version}',
    'host.legal.close': 'Close',
    'host.legal.status': 'Legal notice',
    'host.legal.status-title': 'View the legal notice (disclaimers, AI and export compliance)',
    'host.legal.warranty.heading': 'No warranty',
    'host.legal.warranty.p1':
      'This software is provided “as is”, without any express or implied warranty, including but not limited to warranties of merchantability, fitness for a particular purpose and non-infringement.',
    'host.legal.warranty.p2':
      'Calculation results, code checks and exported files may be inaccurate because of differences in models, parameters, versions or environments; verify them yourself before use.',
    'host.legal.review.heading': 'Not for construction drawing review, signing or acceptance',
    'host.legal.review.p1':
      'This software is an engineering aid. It must not be used for construction drawing review, signing or project acceptance, and does not replace the judgement or statutory seal of a registered engineer.',
    'host.legal.engineer.heading': 'Results must be reviewed by a registered engineer',
    'host.legal.engineer.p1':
      'Structural calculations, code checks, AI output and exported files may contain errors or omissions and must be independently reviewed by a suitably qualified registered engineer before engineering use.',
    'host.legal.ai.heading': 'AI assistant and data transmission',
    'host.legal.ai.p1':
      'AI output may be wrong and requires human review. Conversation content is sent to the model provider (such as DeepSeek) to generate answers.',
    'host.legal.ai.p2':
      'Do not submit data that may not be disclosed under law or contract. AI-generated proposals are written only after the user confirms them in the interface.',
    'host.legal.data.heading': 'Project data and third-party licenses',
    'host.legal.data.p1':
      'You are responsible for the legality and accuracy of project data and for any upload or export you perform.',
    'host.legal.data.p2':
      'This software is distributed under the MIT OR Apache-2.0 dual license; see DISCLAIMER.md for the full disclaimer and NOTICE and THIRD_PARTY_LICENSES.md for third-party notices and copyright information.',
    'host.file.no-document': 'This environment has no document object; cannot choose a file.',
    'host.file.no-picker': 'This environment has no file picker.',
    'host.file.pick-title': 'Choose a file',
    'host.file.pick-path-title': 'Choose a local file',
    'host.file.local-path-label': 'Local path (absolute)',
    'host.file.path-placeholder': '/allowed-root/subfolder/drawing.dxf',
    'host.file.cancel': 'Cancel',
    'host.file.upload': 'Upload file',
    'host.file.open': 'Open',
    'host.file.path-required': 'Enter the absolute path of a local file.',
    'host.file.no-download-document':
      'This environment has no document object; cannot download a file.',
    'host.file.no-blob': 'This environment has no Blob; cannot download a file.',
    'host.file.no-object-url':
      'This environment has no URL.createObjectURL; cannot download a file.',
    'host.file.save-title': 'Save exported file',
    'host.file.name-line': 'File name: {name}',
    'host.file.name-line-mime': 'File name: {name} ({mime})',
    'host.file.save-label': 'Save to local path (absolute)',
    'host.file.save-placeholder': '/allowed-root/subfolder/{name}',
    'host.file.download': 'Download',
    'host.file.save-to-path': 'Save to local path',
    'host.file.save-path-required':
      'Enter an absolute local path, or click "Download".',
    'host.file.check-failed': 'Path check failed (HTTP {status}).',
    'host.file.dir-title': 'Choose a workspace folder',
    'host.file.dir-label': 'Workspace folder (absolute)',
    'host.file.choose': 'Choose',
    'host.file.dir-required': 'Enter the absolute path of a folder.',
    'host.drop.overlay': 'Drop to open file',
    'host.drop.read-failed': 'Failed to read the dropped file: {message}',
    'host.drop.dispatch-failed': 'Failed to dispatch the dropped file: {message}',
    'host.drop.unsupported':
      'The current workbench cannot open the dropped file "{name}"; use File → Open instead.',
    'host.drop.unnamed': 'unnamed',
    'host.ribbon.new-project': 'New',
    'host.ribbon.group-file': 'File',
    'host.ribbon.group-system': 'System',
    'host.update.available': 'Update available: v{latest}',
    'host.update.title':
      'BiO v{latest} is available; click to open Settings → Version & Updates',
    'host.notify.settings-load-failed': 'Failed to load plugin settings: {message}',
    'host.workspace.previous-failed':
      'The previously open workspace {workspaceId} can no longer be opened: {reason}. The record was cleared and the default workspace was used.',
    'host.workspace.list-load-failed': 'Failed to load the workspace list: {message}',
    'host.workspace.snapshot-load-failed':
      'Failed to read the struct workbench initial snapshot: {message}',
    'host.banner.close': 'Dismiss notification',
    'host.shortcut.f5-bind-failed': 'F5 solve shortcut is not bound: {message}',
    'host.shortcut.f5-bad-export':
      'F5 solve shortcut is not bound: shortcuts.js does not export the expected interface.',
    'host.shortcut.no-solve-command':
      'The ribbon has no "Run Analysis" command; make sure the struct workbench client plugin is loaded.', // needs-review
    'host.shortcut.file-bind-failed': 'File shortcut is not bound: {message}',
    'host.shortcut.file-bad-export':
      'File shortcut is not bound: shortcuts.js does not export the expected interface.',
    'host.shortcut.no-command':
      'The ribbon has no command {commandId}; make sure the struct workbench client plugin is loaded.',
    'host.profile.unsaved-confirm':
      'Switching closes the current project and discards unsaved changes.\n\nSwitch to the selected discipline?',
    'host.profile.open-failed': 'Failed to open "Switch discipline": {message}',
    'host.profile.title': 'Switch discipline',
    'host.profile.description':
      'Switching reassembles the server plugins and reloads the whole interface. The open project is closed and unsaved changes are lost.',
    'host.profile.confirm-detail':
      'The interface will be reassembled for the new discipline; unsaved document changes will be lost.',
    'host.profile.confirm-ok': 'Discard changes and switch',
    'host.profile.confirm-cancel': 'Stay in the current discipline',
    'host.profile.cancelled': 'Switch cancelled: the current discipline and project are unchanged.',
    'host.profile.switching': 'Switching…',
    'host.profile.request-failed': 'Switch request failed: {message}',
    'host.profile.failed-title': 'Failed to switch discipline',
    'host.profile.failed-detail':
      'The current discipline and project are unchanged. Check the server log or network and try again.',
    'host.profile.http-failed': 'Switch failed (HTTP {status})',
    'host.profile.failed-detail-simple': 'The current discipline and project are unchanged.',
    'host.profile.success': 'Switch succeeded; reloading…',
    'host.profile.current': 'Current discipline',
    'host.profile.switch-to': 'Switch to {name}',
    'host.profile.cancel': 'Cancel',
    'host.profile.command-title': 'Switch workbench',
    'host.profile.command-disabled': 'Switching discipline; the page will reload shortly…',
    'host.profile.group-system': 'System',
    'host.profile.read-failed': 'Failed to load the profile (HTTP {status})',
    'host.status.unsaved': '● Unsaved',
    'host.startup.workspace-failed':
      'The previously open workspace {workspaceId} cannot be opened: {reason}. The record was cleared; open a workspace again.',
    'host.startup.workspace-unknown': 'unknown reason',
    'host.startup.workspace-banner':
      'The previously open workspace {workspaceId} cannot be opened ({reason}); the record was cleared. Reopen a project from Workspaces on the right.',
    'host.startup.workspace-banner-failure':
      'The previously open workspace {workspaceId} can no longer be opened ({reason}); the record was cleared.',
    'host.startup.workspace-banner-no-fallback':
      'There is no workspace to open; check the workspace configuration.',
    'host.startup.workspace-banner-fallback':
      'Fell back to the default workspace {fallback}; choose another from Workspaces on the right.',
    'host.plugin.client-load-failed': 'Client plugin {id} failed to load: {reason}',
    'host.plugin.load-banner': '{count} client plugins failed to load: {items}',
    'host.plugin.load-item': '{id} ({reason})',
    'host.plugin.assemble-failed': 'Plugin assembly failed for {id}: {reason}',
    'host.plugin.degraded': 'Plugin {id} degraded: missing {missing}',
    'host.panel.missing': 'The current profile has no panel {panelId}',
    'host.startup.failed': 'Startup failed: {message}',
    'host.solve.request-failed': 'Solve request failed: {message}',
    'host.solve.http-failed': 'Solve failed (HTTP {status})',
    'host.solve.missing-cases':
      'The solve response lacks the cases object for per-case results, so the viewport cannot display them: the server and client versions may be out of sync.',
    'host.solve.stream-missing-cases':
      'The solve stream result lacks the cases object for per-case results, so the viewport cannot display them: the server and client versions may be out of sync.',
    'host.solve.staged-request-failed': 'Staged solve request failed: {message}',
    'host.solve.staged-http-failed': 'Staged solve failed (HTTP {status})',
    'host.solve.staged-missing-cases':
      'The staged solve response lacks the cases object for per-case results, so the viewport cannot display the staged results: the server and client versions may be out of sync.',
  },
}

registerCatalog('demo-host', HOST_MESSAGES)
