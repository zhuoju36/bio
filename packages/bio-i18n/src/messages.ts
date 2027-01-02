/**
 * 平台外壳的**第一批**内置词条。
 *
 * ## 收录范围
 *
 * 只收平台外壳自己渲染的固定文案：功能区选项卡、对话框按钮、求解状态、
 * 三栏标题、文件命令。**插件词条一个都不收**——插件由各自的 catalog 注册
 * （下一轮接线时做），这里提前搬进来会让插件文案与平台文案的归属变模糊，
 * 也是并行开发最容易冲突的地方。
 *
 * ## 中文是源，英文是机翻
 *
 * zh-CN 的取值来自现有 UI 里**实际在用**的字符串，不是重新翻译：
 *  - 选项卡：`packages/bio-ui/src/ribbon.ts` 的 `PLATFORM_RIBBON_TABS`；
 *  - 三栏标题：`packages/bio-ui/src/shell.ts` 的 `SLOT_LABELS`；
 *  - 文件命令：工作台 `client/file-commands.js` 的按钮标签；
 *  - 状态/按钮：结果面板与对话框里的既有用词。
 *
 * en-US 全部是机翻，逐条带 `// needs-review` 注释。选逐条注释而不是集中
 * 一张清单：集中清单会在新增词条时忘了登记，逐条注释跟 key 在同一个对象里，
 * 删改词条时不会漏；代价是以后接翻译平台时要写个小脚本把它们捞出来。
 *
 * ## 已知限制
 *
 *  - 不做复数（见 `format.ts` 文件头）：`Warnings` 目前是固定复数形式；
 *  - 词条不含占位符：这批都是固定标签。带数量的句子在接线时进插件词条，
 *    或后续以 `{count}` 形式补进这里。
 */

import type { Locale, Message } from './types.ts'

/**
 * 词条表：locale → key → 词条。
 *
 * `as const` 让 key 在类型层面可见（下一轮可用于给 `t()` 加 key 约束），
 * `satisfies` 保证每个 locale 都存在、值都是 string。
 */
export const PLATFORM_MESSAGES = {
  'zh-CN': {
    // ── 功能区选项卡（PLATFORM_RIBBON_TABS） ──────────────────────────
    'ribbon.tab.file': '开始',
    'ribbon.tab.model': '建模',
    'ribbon.tab.define': '定义',
    // P349：按对象拆出的五个页签（旧「指定」页的命令迁入）。
    'ribbon.tab.nodes': '节点',
    'ribbon.tab.frames': '框架与索',
    'ribbon.tab.surfaces': '面',
    'ribbon.tab.solids': '体块',
    'ribbon.tab.links': '连接',
    'ribbon.tab.assign': '指定',
    'ribbon.tab.load': '荷载',
    'ribbon.tab.analyze': '分析',
    'ribbon.tab.result': '结果',
    'ribbon.tab.view': '视图',
    'ribbon.tab.tools': '工具',

    // ── 对话框底部按钮 ────────────────────────────────────────────────
    'dialog.ok': '确定',
    'dialog.cancel': '取消',
    'dialog.apply': '应用',

    // ── 求解状态（结果面板/状态栏） ────────────────────────────────────
    'status.notSolved': '尚未求解',
    'status.solved': '已求解',
    // 状态栏实际用词是「只能编辑」（见 examples 的 describeWorkbenchStatus）；
    // R1 表里的「仅编辑」只是同义占位，接线时以界面实际用词为准。
    'status.editOnly': '只能编辑',
    'status.warnings': '警告',
    // 撤销/重做在锁定态被拦时的提示（不是状态栏常驻文字：锁由状态栏最左按钮表达）。
    'status.modelLocked': '模型已锁定：解锁后才能撤销/重做（点状态栏最左侧「解锁」）。',
    // 撤销 / 重做（宿主快捷键与功能区共用：标签来自服务端历史步）
    'status.undo': '撤销',
    'status.redo': '重做',
    'status.undo.done': '已撤销：{label}',
    'status.redo.done': '已重做：{label}',
    'status.undoFailed': '撤销失败：{message}',
    'status.redoFailed': '重做失败：{message}',

    // ── 三栏标题（SLOT_LABELS） ────────────────────────────────────────
    'panel.left': '左栏',
    'panel.right': '右栏',
    'panel.bottom': '底栏',
    // 平台功能区面板的标题（top 槽位；外壳不画标签栏，保留给辅助技术/诊断）
    'panel.ribbon': '功能区',

    // ── 文件命令（工作台 file-commands） ───────────────────────────────
    'file.open': '打开',
    'file.save': '保存',
    'file.saveAs': '另存为',
    'file.import': '导入',
    'file.export': '导出',

    // ── 设置 / 外壳控件 / 状态栏补充 ──────────────────────────────────
    'settings.title': '设置',
    'settings.immediate': '设置即时生效',
    'settings.done': '完成',
    'settings.nav': '设置导航',
    'settings.group.interface': '界面',
    'settings.group.model': '模型与单位',
    'settings.group.plugins': '插件设置',
    'settings.group.pluginManagement': '插件管理',
    'settings.group.project': '项目',
    'settings.language': '界面语言',
    'settings.language.description': '切换后立即生效，并随其它界面设置一起记住。',
    'settings.language.hint': '语言只影响界面文案，不改变文档里的数据与单位。',
    'settings.theme': '主题',
    'settings.theme.description': '深色、浅色或跟随系统；只影响界面配色。',
    'settings.theme.hint': '3D 视口保持原有配色；切换立即生效并记住。',
    'settings.theme.dark': '深色',
    'settings.theme.light': '浅色',
    'settings.theme.system': '跟随系统',
    'theme.changed': '主题已切换为{name}',
    'settings.empty': '尚无设置项。',
    'workspace.none': '无工作区',
    'status.ready': '就绪',
    'status.issueCount': '⚠ {count} 个提示',
    'status.issueUnknown': '⚠ 提示未知',
    'status.derived': '派生 {fingerprint}',
    'status.solveMs': '求解 {ms} ms',
    'dialog.close': '关闭（Esc）',
    'panel.collapse': '收起{label}',
    'panel.toggleTitle': '显示/隐藏{label}',
    'panel.resizeBottom': '拖动调整底栏高度',
    'panel.resizeWidth': '拖动调整栏宽',
    'panel.resizeSection': '拖动调整分区高度（双击恢复默认）',
    'ribbon.expand': '展开功能区（Ctrl+F1）',
    'ribbon.collapse': '折叠功能区（Ctrl+F1）',
    'ai.placeholder': '用自然语言操作…',
  },
  'en-US': {
    // 功能区选项卡
    'ribbon.tab.file': 'File', // needs-review
    'ribbon.tab.model': 'Model', // needs-review
    'ribbon.tab.define': 'Define', // needs-review
    // P349：按对象拆出的五个页签。
    'ribbon.tab.nodes': 'Nodes', // needs-review
    'ribbon.tab.frames': 'Frames & Cables', // needs-review
    'ribbon.tab.surfaces': 'Surfaces', // needs-review
    'ribbon.tab.solids': 'Solids', // needs-review
    'ribbon.tab.links': 'Links', // needs-review
    'ribbon.tab.assign': 'Assign', // needs-review
    'ribbon.tab.load': 'Loads', // needs-review
    'ribbon.tab.analyze': 'Analysis', // needs-review
    'ribbon.tab.result': 'Results', // needs-review
    'ribbon.tab.view': 'View', // needs-review
    'ribbon.tab.tools': 'Tools', // needs-review

    // 对话框底部按钮
    'dialog.ok': 'OK', // needs-review
    'dialog.cancel': 'Cancel', // needs-review
    'dialog.apply': 'Apply', // needs-review

    // 求解状态
    'status.notSolved': 'Not solved', // needs-review
    'status.solved': 'Solved', // needs-review
    'status.editOnly': 'Edit only', // needs-review
    'status.warnings': 'Warnings', // needs-review
    'status.modelLocked': 'Model locked: unlock before undo/redo (click “Unlock” at the far left of the status bar).', // needs-review
    'status.undo': 'Undo', // needs-review
    'status.redo': 'Redo', // needs-review
    'status.undo.done': 'Undone: {label}', // needs-review
    'status.redo.done': 'Redone: {label}', // needs-review
    'status.undoFailed': 'Undo failed: {message}', // needs-review
    'status.redoFailed': 'Redo failed: {message}', // needs-review

    // 三栏标题
    'panel.left': 'Left panel', // needs-review
    'panel.right': 'Right panel', // needs-review
    'panel.bottom': 'Bottom panel', // needs-review
    'panel.ribbon': 'Ribbon', // needs-review

    // 文件命令
    'file.open': 'Open', // needs-review
    'file.save': 'Save', // needs-review
    'file.saveAs': 'Save as', // needs-review
    'file.import': 'Import', // needs-review
    'file.export': 'Export', // needs-review

    // ── 设置 / 外壳控件 / 状态栏补充 ──────────────────────────────────
    'settings.title': 'Settings', // needs-review
    'settings.immediate': 'Settings apply immediately', // needs-review
    'settings.done': 'Done', // needs-review
    'settings.nav': 'Settings navigation', // needs-review
    'settings.group.interface': 'Interface', // needs-review
    'settings.group.model': 'Model & units', // needs-review
    'settings.group.plugins': 'Plugin settings', // needs-review
    'settings.group.pluginManagement': 'Plugin management', // needs-review
    'settings.group.project': 'Project', // needs-review
    'settings.language': 'Language', // needs-review
    'settings.language.description': 'Applies immediately and is remembered with other interface settings.', // needs-review
    'settings.language.hint': 'Language only changes interface text; document data and units are unchanged.', // needs-review
    'settings.theme': 'Theme', // needs-review
    'settings.theme.description': 'Dark, light, or follow the system; affects interface colors only.', // needs-review
    'settings.theme.hint': 'The 3D viewport keeps its colors; the change applies immediately and is remembered.', // needs-review
    'settings.theme.dark': 'Dark', // needs-review
    'settings.theme.light': 'Light', // needs-review
    'settings.theme.system': 'Follow system', // needs-review
    'theme.changed': 'Theme switched to {name}', // needs-review
    'settings.empty': 'No settings yet.', // needs-review
    'workspace.none': 'No workspace', // needs-review
    'status.ready': 'Ready', // needs-review
    'status.issueCount': '⚠ {count} issues', // needs-review
    'status.issueUnknown': '⚠ issue count unknown', // needs-review
    'status.derived': 'Derived {fingerprint}', // needs-review
    'status.solveMs': 'Solved in {ms} ms', // needs-review
    'dialog.close': 'Close (Esc)', // needs-review
    'panel.collapse': 'Collapse {label}', // needs-review
    'panel.toggleTitle': 'Show/hide {label}', // needs-review
    'panel.resizeBottom': 'Drag to resize the bottom panel', // needs-review
    'panel.resizeWidth': 'Drag to resize the panel', // needs-review
    'panel.resizeSection': 'Drag to resize the section (double-click to reset)', // needs-review
    'ribbon.expand': 'Expand ribbon (Ctrl+F1)', // needs-review
    'ribbon.collapse': 'Collapse ribbon (Ctrl+F1)', // needs-review
    'ai.placeholder': 'Describe it in natural language…', // needs-review
  },
} as const satisfies Record<Locale, Record<string, Message>>
