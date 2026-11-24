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
    'workbench.link.detail': "{summary} · {first} ↔ {second}",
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

    // ── 模型树（左栏） ────────────────────────────────────────────────
    'workbench.tree.title': '模型',
    'workbench.tree.panel': '模型树',
    'workbench.tree.nodes': '节点',
    'workbench.tree.members': '构件',
    'workbench.tree.slabs': '板 / 墙',
    'workbench.tree.supports': '支座',
    'workbench.tree.constraints': '约束',
    'workbench.tree.prestress': '预应力 / 索',
    'workbench.tree.loads': '荷载',
    'workbench.tree.stages': '施工阶段',
    'workbench.tree.patterns': '样式',
    'workbench.tree.cases': '工况',
    'workbench.tree.combinations': '组合',
    'workbench.tree.no-document': '尚未打开项目文档。',
    'workbench.tree.unnamed': '未命名',
    'workbench.tree.empty-nodes': '文档里没有可显示的节点（构件缺少有效控制点）。',
    'workbench.tree.empty-members': '文档里没有杆系构件。',
    'workbench.tree.empty-members-stage': '当前阶段没有活动的杆系构件。',
    'workbench.tree.empty-slabs': '文档里没有板或墙。',
    'workbench.tree.empty-slabs-stage': '当前阶段没有活动的板或墙。',
    'workbench.tree.empty-supports': '文档里没有支座。',
    'workbench.tree.empty-constraints': '没有刚性楼板假定，也没有两结点连接（按柔性楼板计算）。',
    'workbench.tree.empty-prestress': '当前文档没有预应力样式。',
    'workbench.tree.empty-stages': '文档没有定义施工阶段（按一次成型分析）。',
    'workbench.tree.empty-everything': '文档里没有构件、节点或支座。',
    'workbench.tree.empty-patterns': '没有荷载样式。',
    'workbench.tree.empty-cases': '没有荷载工况。',
    'workbench.tree.empty-combinations': '没有荷载组合。',
    'workbench.tree.stage-all': '一次成型（全部构件）',
    'workbench.tree.no-stages': '文档没有定义施工阶段',
    'workbench.tree.stage-participate': '当前 {count} 根构件都参与',
    'workbench.tree.stage-label': '阶段 {index} · {name}',
    'workbench.tree.stage-activates': '{count} 根新增构件',
    'workbench.tree.stage-count': '{count} 个阶段',
    'workbench.tree.stage-active': '{active} / {total} 激活',
    'workbench.tree.stage-summary': '阶段 {index} 活动 {count} 根',
    'workbench.tree.rigid-diaphragm': '刚性楼板假定',
    'workbench.tree.load-only-shell': '虚面（只导荷）',
    'workbench.tree.prestress-detail': '预应力样式（当前内核没有索单元，按样式编辑荷载）',
    'workbench.tree.pattern-label': '样式 #{id} · {name}',
    'workbench.tree.entity-label': '{kind} #{id} · {name}',
    'workbench.tree.summary-members': '共 {count} 根构件',
    'workbench.tree.summary-nodes': '{count} 个节点',
    'workbench.tree.summary-supports': '{count} 个支座',
    'workbench.tree.summary-stages': '{count} 个施工阶段',
    'workbench.tree.summary-selection': '已选 {members} 根构件',
    'workbench.tree.summary-selection-nodes': ' / {count} 个节点',
    'workbench.tree.support-target-missing': '目标缺失',
    'workbench.tree.support-target': '构件 #{member} {end} 端',
    'workbench.tree.support-with-springs': '{preset}（弹簧 {springs}）',
    'workbench.tree.more': '显示更多（还有 {count} 个）…',
    'workbench.tree.stage-banner': '当前阶段：阶段 {index} · {name}',
    'workbench.tree.stage-banner-detail': '（{active} / {total} 构件）',
    'workbench.tree.show-all-stages': '显示全部',
    'workbench.tree.no-groups': '文档里没有分组（楼层/跨由特化插件解释，树不再按楼层分）。',
    'workbench.tree.extra-groups': '文档里另有 {count} 个分组（{kinds}），成员归属由特化插件在查询时算，树只列实体本身。',
    'workbench.tree.stage-problem': '当前阶段 #{id} 不在当前文档中，已显示全部构件。',

    // ── 模型树：分组种类 / 支座预设（属性面板与树共用） ──────────────
    'workbench.group.storey': '楼层',
    'workbench.group.span': '跨',
    'workbench.group.panel': '节间',
    'workbench.group.array': '阵列',
    'workbench.support.fixed': '固接',
    'workbench.support.pinned': '铰接',
    'workbench.support.roller': '滚动',
    'workbench.support.spring': '弹簧',
    'workbench.support.one-way': '单向',

    // ── 属性面板（右栏） ──────────────────────────────────────────────
    'workbench.properties.title': '属性',
    'workbench.properties.panel': '属性',
    'workbench.properties.readonly-hint': '当前选中实体的只读字段',
    'workbench.properties.no-document': '尚未打开项目文档，无法显示属性。',
    'workbench.properties.no-selection': '未选中实体：在模型树中点击构件，或选择截面/材料。',
    'workbench.properties.member-missing': '选中的构件 #{id} 不在当前文档中（可能已被删除），请重新选择。',
    'workbench.properties.node-missing': '选中的节点 #{id} 不在当前文档的节点视图中（几何可能已变），请重新选择。',
    'workbench.properties.section-missing': '选中的截面 #{id} 不在当前文档中（可能已被删除），请重新选择。',
    'workbench.properties.material-missing': '选中的材料 #{id} 不在当前文档中（可能已被删除），请重新选择。',
    'workbench.properties.group-missing': '选中的分组 #{id} 不在当前文档中（可能已被删除），请重新选择。',
    'workbench.properties.unknown-selection': '未知的选中类型「{kind}」：界面只认识 member / section / material / group / node。',
    'workbench.properties.selected-members': '已选 {members} 个构件',
    'workbench.properties.selected-nodes': '（{nodes} 个节点）',
    'workbench.properties.selection-hint': '。要看单根的全部字段，请在模型树或构件表里点它。',
    'workbench.properties.selection-title': '已选 {count} 个（{members} 构件 / {nodes} 节点）',
    'workbench.properties.connected-members': '构件列表',
    'workbench.properties.member-item': '#{id} {kind}',
    'workbench.properties.more': '更多属性',
    'workbench.properties.collapse-more': '收起更多属性',
    'workbench.properties.more-count': '更多属性…（{count} 项）',
    'workbench.name': '名称',
    'workbench.kind': '种类',
    'workbench.not-given': '未给出',
    'workbench.entity': '实体',
    'workbench.shape': '形状',
    'workbench.dimensions': '尺寸',
    'workbench.source': '来源',
    'workbench.section-source': '截面来源',
    'workbench.material-source': '材料来源',
    'workbench.elastic-modulus': '弹性模量 E',
    'workbench.density': '密度',
    'workbench.poisson-ratio': '泊松比 ν',
    'workbench.thermal-expansion': '线膨胀系数 αT',
    'workbench.offset': '偏心',
    'workbench.behavior': '行为',
    'workbench.coordinates': '坐标',
    'workbench.node-members': '关联构件',
    'workbench.node-supports': '关联支座',
    'workbench.node-links': '关联连接',
    'workbench.order': '排序 order',
    'workbench.elevation': '标高',
    'workbench.storey-height': '层高',
    'workbench.common-section': '共同截面',
    'workbench.common-material': '共同材料',
    'workbench.not-in-document': '（不在文档中）',
    'workbench.unnamed-section': '未命名截面',
    'workbench.unnamed-material': '未命名材料',
    'workbench.inconsistent-sections': '不一致（多根构件引用不同截面）',
    'workbench.inconsistent-materials': '不一致（多根构件引用不同材料）',
    'workbench.unknown-shape': '未知',
    'workbench.manual-origin': '手工填写（未记录来源）',
    'workbench.manual-origin-note': '手工填写（{note}）',
    'workbench.manual-origin-short': '手工填写',
    'workbench.unknown-library': '未知库',
    'workbench.unknown-version': '版本未知',
    'workbench.library-origin': '库 {library} {version} · 条目 {entry}',
    'workbench.unknown-origin': '未知来源（{kind}）',
    'workbench.dimensions-missing': '未给出尺寸',
    'workbench.rect-dimensions': '宽 {width} × 高 {height}',
    'workbench.entity-member': '构件 #{id}',
    'workbench.entity-node': '节点 #{id}',
    'workbench.entity-section': '截面 #{id}',
    'workbench.entity-material': '材料 #{id}',
    'workbench.entity-group': '分组 #{id}',
    'workbench.member-title': '构件 #{id}',
    'workbench.node-title': '节点 #{id}',
    'workbench.section-title': '截面 {name}',
    'workbench.material-title': '材料 {name}',
    'workbench.group-title': '分组 {name}',
    'workbench.count-items': '{count} 个',
    'workbench.count-roots': '{count} 根',
    'workbench.list-separator': '、',
    'workbench.behavior.structural': '参与刚度',
    'workbench.behavior.load-only': '虚面（只导荷，不参与刚度）',
    'workbench.material.concrete': '混凝土',
    'workbench.material.steel': '钢',
    'workbench.material.composite': '组合',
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
    'workbench.link.detail': "{summary} · {first} ↔ {second}", // needs-review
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

    'workbench.tree.title': 'Model', // needs-review
    'workbench.tree.panel': 'Model tree', // needs-review
    'workbench.tree.nodes': 'Nodes', // needs-review
    'workbench.tree.members': 'Members', // needs-review
    'workbench.tree.slabs': 'Slabs / Walls', // needs-review
    'workbench.tree.supports': 'Supports', // needs-review
    'workbench.tree.constraints': 'Constraints', // needs-review
    'workbench.tree.prestress': 'Prestress / Cables', // needs-review
    'workbench.tree.loads': 'Loads', // needs-review
    'workbench.tree.stages': 'Construction stages', // needs-review
    'workbench.tree.patterns': 'Patterns', // needs-review
    'workbench.tree.cases': 'Cases', // needs-review
    'workbench.tree.combinations': 'Combinations', // needs-review
    'workbench.tree.no-document': 'No project document is open.', // needs-review
    'workbench.tree.unnamed': 'Unnamed', // needs-review
    'workbench.tree.empty-nodes': 'No displayable nodes in the document (members lack valid control points).', // needs-review
    'workbench.tree.empty-members': 'No frame members in the document.', // needs-review
    'workbench.tree.empty-members-stage': 'No active frame members in the current stage.', // needs-review
    'workbench.tree.empty-slabs': 'No slabs or walls in the document.', // needs-review
    'workbench.tree.empty-slabs-stage': 'No active slabs or walls in the current stage.', // needs-review
    'workbench.tree.empty-supports': 'No supports in the document.', // needs-review
    'workbench.tree.empty-constraints': 'No rigid diaphragm and no two-node links (calculated as a flexible floor).', // needs-review
    'workbench.tree.empty-prestress': 'The current document has no prestress patterns.', // needs-review
    'workbench.tree.empty-stages': 'The document defines no construction stages (analysed in a single pass).', // needs-review
    'workbench.tree.empty-everything': 'No members, nodes or supports in the document.', // needs-review
    'workbench.tree.empty-patterns': 'No load patterns.', // needs-review
    'workbench.tree.empty-cases': 'No load cases.', // needs-review
    'workbench.tree.empty-combinations': 'No load combinations.', // needs-review
    'workbench.tree.stage-all': 'Single pass (all members)', // needs-review
    'workbench.tree.no-stages': 'The document defines no construction stages', // needs-review
    'workbench.tree.stage-participate': 'All {count} members participate', // needs-review
    'workbench.tree.stage-label': 'Stage {index} · {name}', // needs-review
    'workbench.tree.stage-activates': '{count} newly activated members', // needs-review
    'workbench.tree.stage-count': '{count} stages', // needs-review
    'workbench.tree.stage-active': '{active} / {total} active', // needs-review
    'workbench.tree.stage-summary': 'Stage {index} active {count}', // needs-review
    'workbench.tree.rigid-diaphragm': 'Rigid diaphragm', // needs-review
    'workbench.tree.load-only-shell': 'Virtual surface (loads only)', // needs-review
    'workbench.tree.prestress-detail': 'Prestress pattern (the kernel has no cable element; edit loads by pattern)', // needs-review
    'workbench.tree.pattern-label': 'Pattern #{id} · {name}', // needs-review
    'workbench.tree.entity-label': '{kind} #{id} · {name}', // needs-review
    'workbench.tree.summary-members': '{count} members', // needs-review
    'workbench.tree.summary-nodes': '{count} nodes', // needs-review
    'workbench.tree.summary-supports': '{count} supports', // needs-review
    'workbench.tree.summary-stages': '{count} construction stages', // needs-review
    'workbench.tree.summary-selection': '{members} members selected', // needs-review
    'workbench.tree.summary-selection-nodes': ' / {count} nodes', // needs-review
    'workbench.tree.support-target-missing': 'Target missing', // needs-review
    'workbench.tree.support-target': 'Member #{member} {end} end', // needs-review
    'workbench.tree.support-with-springs': '{preset} (springs {springs})', // needs-review
    'workbench.tree.more': 'Show more ({count} remaining)…', // needs-review
    'workbench.tree.stage-banner': 'Current stage: stage {index} · {name}', // needs-review
    'workbench.tree.stage-banner-detail': ' ({active} / {total} members)', // needs-review
    'workbench.tree.show-all-stages': 'Show all', // needs-review
    'workbench.tree.no-groups': 'No groups in the document (storeys/spans are interpreted by specialisation plugins; the tree no longer splits by storey).', // needs-review
    'workbench.tree.extra-groups': 'The document has {count} other groups ({kinds}); membership is computed by specialisation plugins at query time, the tree only lists entities.', // needs-review
    'workbench.tree.stage-problem': 'Current stage #{id} is not in the current document; showing all members.', // needs-review

    'workbench.group.storey': 'Storey', // needs-review
    'workbench.group.span': 'Span', // needs-review
    'workbench.group.panel': 'Panel', // needs-review
    'workbench.group.array': 'Array', // needs-review
    'workbench.support.fixed': 'Fixed', // needs-review
    'workbench.support.pinned': 'Pinned', // needs-review
    'workbench.support.roller': 'Roller', // needs-review
    'workbench.support.spring': 'Spring', // needs-review
    'workbench.support.one-way': 'One-way', // needs-review

    'workbench.properties.title': 'Properties', // needs-review
    'workbench.properties.panel': 'Properties', // needs-review
    'workbench.properties.readonly-hint': 'Read-only fields of the selected entity', // needs-review
    'workbench.properties.no-document': 'No project document is open; cannot show properties.', // needs-review
    'workbench.properties.no-selection': 'Nothing selected: click a member in the model tree, or select a section/material.', // needs-review
    'workbench.properties.member-missing': 'Selected member #{id} is not in the current document (it may have been deleted); select it again.', // needs-review
    'workbench.properties.node-missing': 'Selected node #{id} is not in the current node view (the geometry may have changed); select it again.', // needs-review
    'workbench.properties.section-missing': 'Selected section #{id} is not in the current document (it may have been deleted); select it again.', // needs-review
    'workbench.properties.material-missing': 'Selected material #{id} is not in the current document (it may have been deleted); select it again.', // needs-review
    'workbench.properties.group-missing': 'Selected group #{id} is not in the current document (it may have been deleted); select it again.', // needs-review
    'workbench.properties.unknown-selection': 'Unknown selection kind "{kind}": the UI only knows member / section / material / group / node.', // needs-review
    'workbench.properties.selected-members': '{members} members selected', // needs-review
    'workbench.properties.selected-nodes': ' ({nodes} nodes)', // needs-review
    'workbench.properties.selection-hint': '. To see all fields of a single member, click it in the model tree or the member table.', // needs-review
    'workbench.properties.selection-title': '{count} selected ({members} members / {nodes} nodes)', // needs-review
    'workbench.properties.connected-members': 'Connected members', // needs-review
    'workbench.properties.member-item': '#{id} {kind}', // needs-review
    'workbench.properties.more': 'More properties', // needs-review
    'workbench.properties.collapse-more': 'Collapse more properties', // needs-review
    'workbench.properties.more-count': 'More properties… ({count})', // needs-review
    'workbench.name': 'Name', // needs-review
    'workbench.kind': 'Kind', // needs-review
    'workbench.not-given': 'Not given', // needs-review
    'workbench.entity': 'Entity', // needs-review
    'workbench.shape': 'Shape', // needs-review
    'workbench.dimensions': 'Dimensions', // needs-review
    'workbench.source': 'Source', // needs-review
    'workbench.section-source': 'Section source', // needs-review
    'workbench.material-source': 'Material source', // needs-review
    'workbench.elastic-modulus': 'Elastic modulus E', // needs-review
    'workbench.density': 'Density', // needs-review
    'workbench.poisson-ratio': "Poisson's ratio ν", // needs-review
    'workbench.thermal-expansion': 'Thermal expansion coefficient αT', // needs-review
    'workbench.offset': 'Offset', // needs-review
    'workbench.behavior': 'Behavior', // needs-review
    'workbench.coordinates': 'Coordinates', // needs-review
    'workbench.node-members': 'Connected members', // needs-review
    'workbench.node-supports': 'Connected supports', // needs-review
    'workbench.node-links': 'Connected links', // needs-review
    'workbench.order': 'Sort order', // needs-review
    'workbench.elevation': 'Elevation', // needs-review
    'workbench.storey-height': 'Storey height', // needs-review
    'workbench.common-section': 'Common section', // needs-review
    'workbench.common-material': 'Common material', // needs-review
    'workbench.not-in-document': ' (not in document)', // needs-review
    'workbench.unnamed-section': 'Unnamed section', // needs-review
    'workbench.unnamed-material': 'Unnamed material', // needs-review
    'workbench.inconsistent-sections': 'Inconsistent (members reference different sections)', // needs-review
    'workbench.inconsistent-materials': 'Inconsistent (members reference different materials)', // needs-review
    'workbench.unknown-shape': 'Unknown', // needs-review
    'workbench.manual-origin': 'Manual entry (source not recorded)', // needs-review
    'workbench.manual-origin-note': 'Manual entry ({note})', // needs-review
    'workbench.manual-origin-short': 'Manual entry', // needs-review
    'workbench.unknown-library': 'Unknown library', // needs-review
    'workbench.unknown-version': 'Unknown version', // needs-review
    'workbench.library-origin': 'Library {library} {version} · entry {entry}', // needs-review
    'workbench.unknown-origin': 'Unknown source ({kind})', // needs-review
    'workbench.dimensions-missing': 'No dimensions given', // needs-review
    'workbench.rect-dimensions': 'Width {width} × depth {height}', // needs-review
    'workbench.entity-member': 'Member #{id}', // needs-review
    'workbench.entity-node': 'Node #{id}', // needs-review
    'workbench.entity-section': 'Section #{id}', // needs-review
    'workbench.entity-material': 'Material #{id}', // needs-review
    'workbench.entity-group': 'Group #{id}', // needs-review
    'workbench.member-title': 'Member #{id}', // needs-review
    'workbench.node-title': 'Node #{id}', // needs-review
    'workbench.section-title': 'Section {name}', // needs-review
    'workbench.material-title': 'Material {name}', // needs-review
    'workbench.group-title': 'Group {name}', // needs-review
    'workbench.count-items': '{count}', // needs-review
    'workbench.count-roots': '{count}', // needs-review
    'workbench.list-separator': ', ', // needs-review
    'workbench.behavior.structural': 'Contributes stiffness', // needs-review
    'workbench.behavior.load-only': 'Virtual surface (loads only, no stiffness)', // needs-review
    'workbench.material.concrete': 'Concrete', // needs-review
    'workbench.material.steel': 'Steel', // needs-review
    'workbench.material.composite': 'Composite', // needs-review
  },
}

registerCatalog('workbench', workbenchMessages)

export default workbenchMessages
