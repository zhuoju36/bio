/**
 * 结构工作台的客户端词条（命名空间 `workbench`）。
 *
 * 与 `bio-plugin-struct/client/messages.js` 同样的约定：中文是源（逐字沿用
 * 接线前的界面文案），英文是机翻并逐条 `needs-review`；单位符号不翻译。
 *
 * 这一轮先收**功能区命令标题**与**对话框底部按钮**（确定/取消/应用等，
 * 后者复用平台的 `dialog.*` 词条，不在这里重复）。面板内的长句（属性表头、
 * 结果表标签、错误说明）留给后续按面板接线。
 */

import { registerCatalog } from '@zhuoju36/bio-i18n'

/** 工作台词条：locale → key → 文案。 */
export const workbenchMessages = {
  'zh-CN': {
    // ── 文件页（7 条命令） ────────────────────────────────────────────
    'workbench.file.open': '打开…',
    'workbench.file.save': '保存',
    'workbench.file.saveAs': '另存为…',
    'workbench.file.import': '导入…',
    'workbench.file.importLibrary': '库导入…',
    'workbench.file.exportResults': '结果 CSV',
    'workbench.file.exportModel': '模型 CSV',

    // ── 分析页（6 条命令） ────────────────────────────────────────────
    'workbench.analysis.solve': '求解',
    'workbench.analysis.solveCase': '运行选中工况',
    'workbench.analysis.solveStaged': '逐阶段求解',
    'workbench.analysis.settings': '求解设置…',
    'workbench.analysis.modelCheck': '模型检查',
    'workbench.analysis.balanceCheck': '平衡校核',

    // ── 定义页库入口 ──────────────────────────────────────────────────
    'workbench.library.material': '材料库…',
    'workbench.library.section': '截面库…',

    // ── 荷载页 ────────────────────────────────────────────────────────
    'workbench.load.style': '荷载样式…',
    'workbench.load.case': '工况…',
    'workbench.load.combination': '组合…',
    'workbench.load.generate': '生成组合',
    'workbench.load.remove': '删除荷载',

    // ── 对话框底部（平台 dialog.* 之外的补充） ─────────────────────────
    'workbench.dialog.saving': '保存中…',
    'workbench.dialog.submitting': '提交中…',
    'workbench.dialog.generate': '生成',
    'workbench.results-expired': "结果已过期",
    'workbench.displacement': "位移",
    'workbench.reaction': "反力",
    'workbench.skipped': "跳过",
    'workbench.unknown-check': "（未知验算）",
    'workbench.incomplete': "未完成",
    'workbench.not-solved': "尚未求解",
    'workbench.unknown-solver': "（未知求解器）",
    'workbench.results': "结果",
    'workbench.max-translation': "平动最大值",
    'workbench.max-rotation': "转动最大值",
    'workbench.max-reaction-translation': "最大反力（平动）",
    'workbench.max-reaction-rotation': "最大反力（转动）",
    'workbench.code-checks': "规范验算",
    'workbench.dof': "自由度",
    'workbench.location': "位置",
    'workbench.time-history-results': "时程结果",
    'workbench.mode': "阶次",
    'workbench.period-t-s': "周期 T (s)",
    'workbench.mass-participation-x': "参与质量比 X",
    'workbench.mass-participation-y': "参与质量比 Y",
    'workbench.mass-participation-z': "参与质量比 Z",
    'workbench.buckling-factor': "屈曲因子",
    'workbench.elastic-buckling': "弹性屈曲",
    'workbench.members': "构件表",
    'workbench.results-table': "结果表",
    'workbench.loads': "荷载表",
    'workbench.checks': "校验问题",
    'workbench.messages': "消息",
    'workbench.error': "错误",
    'workbench.warning': "警告",
    'workbench.internal-force-columns-show': "内力列显示 —。",
    'workbench.id': "编号",
    'workbench.type': "类型",
    'workbench.section': "截面",
    'workbench.material': "材料",
    'workbench.status': "状态",
    'workbench.no-project-document-open': "尚未打开项目文档",
    'workbench.no-members-in-the-document': "文档里没有构件",
    'workbench.case': "工况",
    'workbench.max-displacement': "最大位移",
    'workbench.max-bending-moment': "最大弯矩",
    'workbench.support-reactions': "支座反力",
    'workbench.incomplete-result-data': "结果数据不完整",
    'workbench.severity': "级别",
    'workbench.code': "代码",
    'workbench.description': "说明",
    'workbench.object': "对象",
    'workbench.cannot-read-check-issues': "无法读取校验问题",
    'workbench.no-check-issues': "没有校验问题",
    'workbench.results-updated': "结果已更新",
    'workbench.unknown-event': "（未知事件）",
    'workbench.time': "时间",
    'workbench.event': "事件",
    'workbench.empty-load-entries': "空荷载条目",
    'workbench.line-load': "线荷载",
    'workbench.area-load': "面荷载",
    'workbench.temperature-load': "温度荷载",
    'workbench.pattern': "样式",
    'workbench.target': "目标",
    'workbench.component': "分量",
    'workbench.value': "数值",
    'workbench.actions': "操作",
    'workbench.delete': "删除",
    'workbench.no-loads-yet': "还没有荷载",
    'workbench.table': "表格",
    'workbench.beam': "梁",
    'workbench.column': "柱",
    'workbench.brace': "支撑",
    'workbench.wall': "墙",
    'workbench.slab': "板",
    'workbench.foundation': "基础",
    'workbench.truss': "桁架杆",
    'workbench.dead': "恒载",
    'workbench.live': "活载",
    'workbench.wind': "风载",
    'workbench.snow': "雪载",
    'workbench.seismic': "地震",
    'workbench.temperature': "温度",
    'workbench.prestress': "预应力",
    'workbench.moving-load': "移动荷载",
    'workbench.fundamental': "基本组合",
    'workbench.characteristic': "标准组合",
    'workbench.quasi-permanent': "准永久组合",
    'workbench.accidental': "偶然组合",
    'workbench.local-x': "局部 X",
    'workbench.local-y': "局部 Y",
    'workbench.local-z': "局部 Z",
    'workbench.global-x': "整体 X",
    'workbench.global-y': "整体 Y",
    'workbench.global-z': "整体 Z",
    'workbench.unknown': "未知",
    'workbench.unspecified': "未指定",

    // ── 连接（Link）：模型树 / 属性面板 ─────────────────────────────
    'workbench.link.label': "连接 #{id}",
    'workbench.link.detail': "两端 {first} ↔ {second} · {summary}",
    'workbench.link.no-stiffness': "刚度全为 0（不连接）",
    'workbench.link.not-connected': "不连接",
    'workbench.link.id': "编号",
    'workbench.link.name': "名称",
    'workbench.link.endpoint1': "端点 1",
    'workbench.link.endpoint2': "端点 2",
    'workbench.link.stiffness': "刚度",
    'workbench.link.translation': "平动",
    'workbench.link.rotation': "转动",
    'workbench.link.edit-stiffness': "编辑刚度…",
    'workbench.link.delete': "删除",
    'workbench.link.delete-title': "删除连接 #{id}（Ctrl+Z 撤销）",
    'workbench.link.delete-confirm': "确定删除连接 #{id}？删除后可用 Ctrl+Z 撤销。",
    'workbench.link.edit-unavailable': "当前没有连接编辑器（bio-plugin-struct 未装配），无法打开刚度对话框。",
    'workbench.link.delete-unavailable': "当前没有连接编辑器（bio-plugin-struct 未装配），无法删除连接。",
    'workbench.link.missing': "选中的连接 #{id} 不在当前文档中（可能已被删除），请重新选择。",
    'workbench.link.dangling': "连接 #{linkId} 的端点 {end} {point} 只被这条连接引用，没有其它构件或支座提供刚度——求解会因 MATRIX_SINGULAR 失败。请让该端点连到构件/板，或改掉这条连接，或给这个点加一个支座。",
    'workbench.link.warning': "连接警告",
  },
  'en-US': {
    'workbench.file.open': 'Open…', // needs-review
    'workbench.file.save': 'Save', // needs-review
    'workbench.file.saveAs': 'Save as…', // needs-review
    'workbench.file.import': 'Import…', // needs-review
    'workbench.file.importLibrary': 'Import from library…', // needs-review
    'workbench.file.exportResults': 'Results CSV', // needs-review
    'workbench.file.exportModel': 'Model CSV', // needs-review

    'workbench.analysis.solve': 'Solve', // needs-review
    'workbench.analysis.solveCase': 'Run selected case', // needs-review
    'workbench.analysis.solveStaged': 'Staged solve', // needs-review
    'workbench.analysis.settings': 'Solve settings…', // needs-review
    'workbench.analysis.modelCheck': 'Model check', // needs-review
    'workbench.analysis.balanceCheck': 'Balance check', // needs-review

    'workbench.library.material': 'Material library…', // needs-review
    'workbench.library.section': 'Section library…', // needs-review

    'workbench.load.style': 'Load pattern…', // needs-review
    'workbench.load.case': 'Load case…', // needs-review
    'workbench.load.combination': 'Combination…', // needs-review
    'workbench.load.generate': 'Generate combinations', // needs-review
    'workbench.load.remove': 'Delete loads', // needs-review

    'workbench.dialog.saving': 'Saving…', // needs-review
    'workbench.dialog.submitting': 'Submitting…', // needs-review
    'workbench.dialog.generate': 'Generate', // needs-review
    'workbench.results-expired': "Results expired", // needs-review
    'workbench.displacement': "Displacement", // needs-review
    'workbench.reaction': "Reaction", // needs-review
    'workbench.skipped': "Skipped", // needs-review
    'workbench.unknown-check': "(Unknown check)", // needs-review
    'workbench.incomplete': "Incomplete", // needs-review
    'workbench.not-solved': "Not solved", // needs-review
    'workbench.unknown-solver': "(Unknown solver)", // needs-review
    'workbench.results': "Results", // needs-review
    'workbench.max-translation': "Max translation", // needs-review
    'workbench.max-rotation': "Max rotation", // needs-review
    'workbench.max-reaction-translation': "Max reaction (translation)", // needs-review
    'workbench.max-reaction-rotation': "Max reaction (rotation)", // needs-review
    'workbench.code-checks': "Code checks", // needs-review
    'workbench.dof': "DOF", // needs-review
    'workbench.location': "Location", // needs-review
    'workbench.time-history-results': "Time-history results", // needs-review
    'workbench.mode': "Mode", // needs-review
    'workbench.period-t-s': "Period T (s)", // needs-review
    'workbench.mass-participation-x': "Mass participation X", // needs-review
    'workbench.mass-participation-y': "Mass participation Y", // needs-review
    'workbench.mass-participation-z': "Mass participation Z", // needs-review
    'workbench.buckling-factor': "Buckling factor", // needs-review
    'workbench.elastic-buckling': "Elastic buckling", // needs-review
    'workbench.members': "Members", // needs-review
    'workbench.results-table': "Results table", // needs-review
    'workbench.loads': "Loads", // needs-review
    'workbench.checks': "Checks", // needs-review
    'workbench.messages': "Messages", // needs-review
    'workbench.error': "Error", // needs-review
    'workbench.warning': "Warning", // needs-review
    'workbench.internal-force-columns-show': "Internal force columns show —.", // needs-review
    'workbench.id': "ID", // needs-review
    'workbench.type': "Type", // needs-review
    'workbench.section': "Section", // needs-review
    'workbench.material': "Material", // needs-review
    'workbench.status': "Status", // needs-review
    'workbench.no-project-document-open': "No project document open", // needs-review
    'workbench.no-members-in-the-document': "No members in the document", // needs-review
    'workbench.case': "Case", // needs-review
    'workbench.max-displacement': "Max displacement", // needs-review
    'workbench.max-bending-moment': "Max bending moment", // needs-review
    'workbench.support-reactions': "Support reactions", // needs-review
    'workbench.incomplete-result-data': "Incomplete result data", // needs-review
    'workbench.severity': "Severity", // needs-review
    'workbench.code': "Code", // needs-review
    'workbench.description': "Description", // needs-review
    'workbench.object': "Object", // needs-review
    'workbench.cannot-read-check-issues': "Cannot read check issues", // needs-review
    'workbench.no-check-issues': "No check issues", // needs-review
    'workbench.results-updated': "Results updated", // needs-review
    'workbench.unknown-event': "(Unknown event)", // needs-review
    'workbench.time': "Time", // needs-review
    'workbench.event': "Event", // needs-review
    'workbench.empty-load-entries': "Empty load entries", // needs-review
    'workbench.line-load': "Line load", // needs-review
    'workbench.area-load': "Area load", // needs-review
    'workbench.temperature-load': "Temperature load", // needs-review
    'workbench.pattern': "Pattern", // needs-review
    'workbench.target': "Target", // needs-review
    'workbench.component': "Component", // needs-review
    'workbench.value': "Value", // needs-review
    'workbench.actions': "Actions", // needs-review
    'workbench.delete': "Delete", // needs-review
    'workbench.no-loads-yet': "No loads yet", // needs-review
    'workbench.table': "Table", // needs-review
    'workbench.beam': "Beam", // needs-review
    'workbench.column': "Column", // needs-review
    'workbench.brace': "Brace", // needs-review
    'workbench.wall': "Wall", // needs-review
    'workbench.slab': "Slab", // needs-review
    'workbench.foundation': "Foundation", // needs-review
    'workbench.truss': "Truss", // needs-review
    'workbench.dead': "Dead", // needs-review
    'workbench.live': "Live", // needs-review
    'workbench.wind': "Wind", // needs-review
    'workbench.snow': "Snow", // needs-review
    'workbench.seismic': "Seismic", // needs-review
    'workbench.temperature': "Temperature", // needs-review
    'workbench.prestress': "Prestress", // needs-review
    'workbench.moving-load': "Moving load", // needs-review
    'workbench.fundamental': "Fundamental", // needs-review
    'workbench.characteristic': "Characteristic", // needs-review
    'workbench.quasi-permanent': "Quasi-permanent", // needs-review
    'workbench.accidental': "Accidental", // needs-review
    'workbench.local-x': "Local X", // needs-review
    'workbench.local-y': "Local Y", // needs-review
    'workbench.local-z': "Local Z", // needs-review
    'workbench.global-x': "Global X", // needs-review
    'workbench.global-y': "Global Y", // needs-review
    'workbench.global-z': "Global Z", // needs-review
    'workbench.unknown': "Unknown", // needs-review
    'workbench.unspecified': "Unspecified", // needs-review

    'workbench.link.label': "Link #{id}", // needs-review
    'workbench.link.detail': "Ends {first} ↔ {second} · {summary}", // needs-review
    'workbench.link.no-stiffness': "All stiffness values are 0 (not connected)", // needs-review
    'workbench.link.not-connected': "Not connected", // needs-review
    'workbench.link.id': "ID", // needs-review
    'workbench.link.name': "Name", // needs-review
    'workbench.link.endpoint1': "Endpoint 1", // needs-review
    'workbench.link.endpoint2': "Endpoint 2", // needs-review
    'workbench.link.stiffness': "Stiffness", // needs-review
    'workbench.link.translation': "Translation", // needs-review
    'workbench.link.rotation': "Rotation", // needs-review
    'workbench.link.edit-stiffness': "Edit stiffness…", // needs-review
    'workbench.link.delete': "Delete", // needs-review
    'workbench.link.delete-title': "Delete link #{id} (Ctrl+Z to undo)", // needs-review
    'workbench.link.delete-confirm': "Delete link #{id}? You can undo it with Ctrl+Z.", // needs-review
    'workbench.link.edit-unavailable': "No link editor is available (bio-plugin-struct is not assembled); cannot open the stiffness dialog.", // needs-review
    'workbench.link.delete-unavailable': "No link editor is available (bio-plugin-struct is not assembled); cannot delete the link.", // needs-review
    'workbench.link.missing': "Selected link #{id} is not in the current document (it may have been deleted); select it again.", // needs-review
    'workbench.link.dangling': "Link #{linkId} endpoint {end} {point} is referenced only by this link and no member or support provides stiffness — the solve will fail with MATRIX_SINGULAR. Connect the endpoint to a member/slab, change the link, or add a support at this point.", // needs-review
    'workbench.link.warning': "Link warning", // needs-review
  },
}

registerCatalog('workbench', workbenchMessages)

export default workbenchMessages
