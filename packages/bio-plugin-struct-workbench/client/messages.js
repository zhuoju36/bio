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

    // ── 结果面板（右栏） ──────────────────────────────────────────────
    'workbench.results.problem.no-array': '该工况没有{label}结果（求解器未返回数组）。',
    'workbench.results.problem.bad-shape': '{label}数组形状无法识别，不给出最大值。',
    'workbench.results.problem.empty': '{label}数组为空，不给出最大值。',
    'workbench.results.problem.bad-dofs': '结果的每结点自由度 dofs={dofs} 非法，无法把{label}分量分成平动/转动。',
    'workbench.results.problem.misaligned': '{label}数组长度 {length} 不是每结点自由度 dofs={dofs} 的整数倍，按下标归类会错位，因此不给出最大值。',
    'workbench.results.problem.non-finite': '{label}数组含 {count} 个非有限值（NaN/Infinity），结果本身不可信，不给出最大值。',
    'workbench.results.problem.no-finite': '{label}数组没有可用的有限数值。',
    'workbench.results.target.group': '分组 #{id}',
    'workbench.results.target.group-named': '{name} #{id}',
    'workbench.results.target.member': '构件 #{id}',
    'workbench.results.target.member-named': '{name} #{id}',
    'workbench.unnamed-group': '未命名分组',
    'workbench.unnamed-member': '未命名构件',
    'workbench.results.component-index': '（分量下标 {index}）',
    'workbench.results.component-node': '（结点 {node} · {component}）',
    'workbench.results.verdict.pass': '通过',
    'workbench.results.verdict.fail': '不通过',
    'workbench.results.no-criterion': '（未给出判据说明）',
    'workbench.results.modal.bad-shape': '求解器返回的 modal 不是对象：无法读取频率 / 振型，请重新求解或升级内核。',
    'workbench.results.modal.empty': '没有可显示的模态结果。',
    'workbench.results.frequencies-missing': '内核没有返回固有频率（modal.frequencies 缺省）：这一份结果里没有频率 / 周期可显示。',
    'workbench.results.frequencies-empty': '内核返回的固有频率数组为空：无法显示任何阶次，这不等于"频率为 0"。',
    'workbench.results.mass-missing': '内核没有返回振型参与质量（modal.massParticipation 缺省）：X / Y / Z 列显示「—」，不补 0（"没返回"与"参与质量为零"是两件事）。',
    'workbench.results.modes-omitted-reason': '振型未随结果传输：{reason}',
    'workbench.results.modes-omitted': '振型未随结果传输（数据过大）。',
    'workbench.results.modes-missing': '内核没有返回振型向量（modal.modes 缺省）：波形图不可用，频率表不受影响。',
    'workbench.results.modal-unconverged': '本次模态求解未收敛（converged=false）：频率可用于判断量级，但不是可信的最终解。',
    'workbench.results.frequencies-empty-view': '没有可显示的固有频率：内核没有返回 modal.frequencies。',
    'workbench.results.buckling.bad-shape': '求解器返回的 buckling 不是对象：无法读取屈曲因子，请重新求解或升级内核。',
    'workbench.results.buckling.empty': '没有可显示的屈曲结果。',
    'workbench.results.factors-missing': '内核没有返回屈曲因子（buckling.factors 缺省）：没有阶次可显示。',
    'workbench.results.factors-empty': '内核返回的屈曲因子数组为空：不能据此认为"没有屈曲风险"。',
    'workbench.results.reference-missing': '参考工况未登记：求解器没有返回参考工况名，屈曲因子对应的荷载请按本次求解的约定理解，不要假定是文档里的第一条工况。',
    'workbench.results.reference-case': '参考工况：{case}（屈曲因子 = 临界荷载 ÷ 该工况荷载）。',
    'workbench.results.buckling-note': '屈曲结果不含参考工况的构件轴力，因此不显示"临界荷载 = 因子 × 轴力"；需要临界荷载时请用因子乘以该工况下对应构件的轴力。',
    'workbench.results.buckling-modes-omitted-reason': '屈曲模态未随结果传输：{reason}',
    'workbench.results.buckling-modes-omitted': '屈曲模态未随结果传输（数据过大）。',
    'workbench.results.factors-empty-view': '没有可显示的屈曲因子：内核没有返回 buckling.factors。',
    'workbench.results.th-case-problem': '工况「{name}」（{status}）没有产出结果：{message}',
    'workbench.results.th-stale': '当前结果没有时程数据：这条时程工况没有产出结果（原因见上）。',
    'workbench.results.th-none': '当前结果没有时程数据：先建时程工况并求解。',
    'workbench.results.read-error': ' 读取结果失败：{error}',
    'workbench.results.unsolved-detail': '点「求解」（F5）后这里显示结果。',
    'workbench.results.expired-reason': ' 原因：{error}',
    'workbench.results.expired-detail': '模型已改，点「求解」（F5）重算。界面不显示任何旧数值，也不显示由旧结果算出的规范判据。',
    'workbench.results.no-result': '结果数据不完整：求解器没有返回 result。',
    'workbench.results.no-cases': '结果数据不完整：求解器没有返回 cases。',
    'workbench.results.reanalyze': '没有可显示的数字；请重新运行分析。',
    'workbench.results.no-case-results': '求解器没有返回任何工况结果；不能据此认为"没有位移/反力"。',
    'workbench.results.only-case': '本次只求解工况「{case}」；其余工况与组合未包含在这份结果里。',
    'workbench.results.combination-skipped': '荷载组合「{name}」已跳过：{reason}',
    'workbench.results.reason-unspecified': '未说明原因',
    'workbench.results.checks-error': '规范验算未执行：{error}',
    'workbench.results.checks-unconfigured': '未配置规范验算：当前 profile 没有登记任何验算规格，因此不能得出"通过"结论。请装配规范插件后重试。',
    'workbench.results.checks-none': '没有执行任何规范验算：已登记 {count} 条规格，但没有产出判据——无法判断，不等于通过。',
    'workbench.results.checks-all-skipped': '全部跳过——无法判断，不等于通过',
    'workbench.results.checks-fail': '不通过：{fail} 项判据不满足（共 {total} 项：{pass} 通过、{fail} 不通过、{skipped} 跳过）。',
    'workbench.results.checks-pass': '通过：{total} 项判据全部通过。',
    'workbench.results.checks-pass-skipped': '通过：{total} 项判据中 {pass} 项通过、{skipped} 项跳过（跳过不等于通过）。',
    'workbench.results.solve-failed': '求解失败（服务端原文）：{error}',
    'workbench.results.case-title': '工况「{name}」',
    'workbench.results.no-rotation': '本结果每结点 {dofs} 个自由度，没有转动自由度；不补 0。',
    'workbench.results.check-target': '目标：{name}',
    'workbench.results.check-case': '工况：{name}',
    'workbench.results.check-demand': '作用 {value}',
    'workbench.results.check-capacity': '抗力 {value}',
    'workbench.results.check-verdict': '结论：{verdict}',
    'workbench.results.skip-reason': '跳过原因：{reason}',
    'workbench.results.code-version': '规范：{version}',
    'workbench.results.checks-counts': '{total} 项判据：{pass} 通过、{fail} 不通过、{skipped} 跳过',
    'workbench.results.curve-title': '在曲线上显示这个自由度的时间过程',
    'workbench.results.curve-unavailable': '时间-位移曲线不可用：结果里没有该自由度的整条位移历史（见下方说明）。',
    'workbench.results.curve-caption': '时间-位移曲线：{location}（{axis}）',
    'workbench.results.th-title': '时程结果（工况「{case}」）',
    'workbench.results.th-peaks-note': '峰值表（点一行切换曲线）：dt = {dt} s，steps = {steps}，按绝对值降序最多 20 行。',
    'workbench.results.peak-column': '峰值位移 / 转角',
    'workbench.results.frequency-column': '频率 f (Hz)',
    'workbench.results.modal-title': '自振模态',
    'workbench.results.no-case-view': '没有可显示的工况结果。',
    'workbench.results.solver-meta': '求解器 {solver}',
    'workbench.results.dofs-meta': '每结点 {dofs} 自由度',
    'workbench.results.hash-meta': '输入哈希 {hash}',

    // ── 荷载面板（右栏「分析」组） ────────────────────────────────────
    'workbench.loads.empty-entry': '空荷载条目',
    'workbench.loads.point-target': '构件 #{member} {end} 端',
    'workbench.loads.no-component': '无分量',
    'workbench.loads.line-target': '构件 #{member} · {direction} · ',
    'workbench.loads.unknown-kind': '未知荷载类型「{kind}」',
    'workbench.loads.no-document': '尚未打开项目文档，无法显示荷载。',
    'workbench.loads.summary': '{patterns} 个样式 · {cases} 个工况 · {combinations} 个组合',
    'workbench.loads.require-source': '{feature}需要宿主提供 {method} 接口；当前数据源没有升级端点，编辑按钮不可用。',
    'workbench.loads.confirm-delete': '确定删除{label}？',
    'workbench.loads.delete-load-failed': '删除荷载失败，但服务端没有给出原因。',
    'workbench.loads.delete-pattern-failed': '删除荷载样式失败，但服务端没有给出原因。',
    'workbench.loads.delete-case-failed': '删除荷载工况失败，但服务端没有给出原因。',
    'workbench.loads.delete-combination-failed': '删除荷载组合失败，但服务端没有给出原因。',
    'workbench.loads.load-deleted': '荷载已删除（Ctrl+Z 撤销）',
    'workbench.loads.deleted': '已删除{label}（Ctrl+Z 撤销）',
    'workbench.loads.pattern-label': '荷载样式「{name}」',
    'workbench.loads.case-label': '荷载工况「{name}」',
    'workbench.loads.combination-label': '荷载组合「{name}」',
    'workbench.loads.unnamed-pattern': '未命名样式',
    'workbench.loads.unnamed-case': '未命名工况',
    'workbench.loads.unnamed-combination': '未命名组合',
    'workbench.loads.no-dialog': '当前宿主没有提供对话框能力（api.openDialog），无法打开荷载编辑窗口。',
    'workbench.loads.dialog-failed': '荷载编辑窗口打不开：{message}',
    'workbench.loads.pattern-heading': '{name} · {kind} #{id}',
    'workbench.loads.load-count': '{count} 条荷载',
    'workbench.loads.self-weight': '自重系数 {value}',
    'workbench.loads.new-pattern': '+ 新建样式',
    'workbench.loads.copy-pattern': '复制样式',
    'workbench.loads.delete-pattern': '删除样式',
    'workbench.loads.new-case': '+ 新建工况',
    'workbench.loads.new-combination': '+ 新建组合',
    'workbench.loads.edit': '编辑',
    'workbench.loads.pattern-empty': '该样式还没有荷载。点该样式行的「编辑」入口或使用功能区「施加荷载」添加一条。',
    'workbench.loads.not-referenced': '未被任何工况引用。',
    'workbench.loads.reused-by': '被 {count} 个工况引用：',
    'workbench.loads.pattern-ref': '{name} ×{factor}',
    'workbench.loads.case-heading': '{name} #{id}',
    'workbench.loads.reference-count': '引用 {count} 个荷载样式',
    'workbench.loads.pattern-missing': '样式 #{id}（不在文档中）',
    'workbench.loads.pattern-named': '{name} #{id}',
    'workbench.loads.combination-heading': '{name} · {kind} #{id}',
    'workbench.loads.case-count': '{count} 个工况',
    'workbench.loads.case-missing': '工况 #{id}（不在文档中）',
    'workbench.loads.case-named': '{name} #{id}',
    'workbench.loads.no-data': '还没有荷载数据：先建一个荷载样式，再建工况和组合。',
    'workbench.loads.section-patterns': '① 荷载样式（{count}）',
    'workbench.loads.section-cases': '② 荷载工况（{count}）',
    'workbench.loads.section-combinations': '③ 荷载组合（{count}）',
    'workbench.loads.empty-patterns': '没有荷载样式。点「+ 新建样式」创建，再用「施加荷载」给它加一条荷载。',
    'workbench.loads.empty-cases': '没有荷载工况。点「新建工况」选择它要引用哪些样式。',
    'workbench.loads.empty-combinations': '没有荷载组合。点「新建组合」给工况分项系数。',

    // ── 工况树（右栏「分析」组） ──────────────────────────────────────
    'workbench.case-tree.title': '工况树',
    'workbench.case-tree.status.finished': '已完成',
    'workbench.case-tree.status.not-run': '未运行',
    'workbench.case-tree.status.could-not-start': '无法启动',
    'workbench.case-tree.status.not-finished': '未完成',
    'workbench.case-tree.status.running': '计算中',
    'workbench.case-tree.title.finished': '已完成：结果可用',
    'workbench.case-tree.title.not-run': '未运行：还没有结果（点「运行此工况」或「求解」）',
    'workbench.case-tree.title.running': '计算中',
    'workbench.case-tree.title.unknown': '没有可解释的原因（不是完成状态，但没有 problems 记录）',
    'workbench.case-tree.dep.continuesFrom': '续算自',
    'workbench.case-tree.dep.combination': '引用',
    'workbench.case-tree.dep.modalCase': '模态工况',
    'workbench.case-tree.dep.referenceCase': '参考工况',
    'workbench.case-tree.dep.fromCase': '承接',
    'workbench.case-tree.dep.reason': '{reason}：',
    'workbench.case-tree.no-document': '尚未打开项目文档，无法显示工况树。',
    'workbench.case-tree.unknown-type': '未知类型',
    'workbench.case-tree.combination-pending': '组合还没有结果：分项工况未全部完成，或还没有求解。',
    'workbench.case-tree.summary': '{cases} 条工况 · {combinations} 条组合 · 已完成 {finished} / 未运行 {notRun} / 无法启动 {couldNotStart} / 未完成 {notFinished}',
    'workbench.case-tree.delete-result-unsupported': '删除结果需要宿主提供 deleteCaseResult 接口（/api/struct/case-results）；当前数据源没有升级端点，无法删除单条工况结果。',
    'workbench.case-tree.delete-result-failed': '删除结果失败，但服务端没有给出原因。',
    'workbench.case-tree.result-deleted': '已删除工况「{name}」的结果（依赖它的下游已级联失效）',
    'workbench.case-tree.confirm-delete-case': '确定删除荷载工况「{name}」？仍被组合 / 续算链引用时服务端会拒绝。',
    'workbench.case-tree.delete-case-unsupported': '删除工况需要宿主提供 saveCase 接口；当前数据源没有升级端点。',
    'workbench.case-tree.delete-case-failed': '删除工况失败，但服务端没有给出原因。',
    'workbench.case-tree.case-deleted': '已删除荷载工况「{name}」（Ctrl+Z 撤销）',
    'workbench.case-tree.confirm-delete-combination': '确定删除荷载组合「{name}」？',
    'workbench.case-tree.delete-combination-unsupported': '删除组合需要宿主提供 saveCombination 接口；当前数据源没有升级端点。',
    'workbench.case-tree.delete-combination-failed': '删除组合失败，但服务端没有给出原因。',
    'workbench.case-tree.combination-deleted': '已删除荷载组合「{name}」（Ctrl+Z 撤销）',
    'workbench.case-tree.no-dialog': '当前宿主没有提供对话框能力（api.openDialog），无法编辑工况。',
    'workbench.case-tree.dialog-failed': '工况窗口打不开：{message}',
    'workbench.case-tree.dep-missing': '不存在',
    'workbench.case-tree.dep-missing-title': '依赖的工况 {name} 不在文档中',
    'workbench.case-tree.run': '运行此工况',
    'workbench.case-tree.run-hint': '运行这条工况，并把它的前置工况一起纳入（ADR-0024 §2）',
    'workbench.case-tree.no-run-handler': '没有收到「运行此工况」的处理方：请确认客户端插件已装配 analysis-commands。',
    'workbench.case-tree.delete-result': '删除结果',
    'workbench.case-tree.delete-result-hint': '删除这条工况的结果，并级联失效依赖它的下游结果（ADR-0024 §2 规则 4）',
    'workbench.case-tree.delete-case': '删除工况',
    'workbench.case-tree.delete-case-hint': '删除这条工况；仍被组合 / 续算链引用时会被服务端拒绝',
    'workbench.case-tree.delete-combination': '删除组合',
    'workbench.case-tree.delete-combination-hint': '删除这条组合',
    'workbench.case-tree.empty': '文档里还没有工况或组合：点「定义 → 工况…」新建。',
    'workbench.case-tree.footer': '状态：已完成 / 未运行 / 无法启动 / 未完成；右键节点可运行、删结果、删工况。',

    // ── 时程结果（峰值表 / 曲线） ────────────────────────────────────
    'workbench.th.location': '结点 {node} · {name}',
    'workbench.th.axis-displacement': '位移 (mm)',
    'workbench.th.axis-rotation': '转角 (rad)',
    'workbench.th.bad-shape': '求解器返回的 timeHistory 不是对象：无法读取峰值 / 位移历史，请重新求解或升级内核。',
    'workbench.th.empty': '没有可显示的时程结果。',
    'workbench.th.unnamed-case': '（未登记工况名）',
    'workbench.th.dt-invalid': '时程结果的 dt 不是正的有限数：无法给出时间轴。',
    'workbench.th.steps-invalid': '时程结果的 steps 不是 ≥ 1 的整数：无法给出时间轴。',
    'workbench.th.no-peak': '时程结果缺少逐自由度峰值（peak.displacements）：没有可显示的峰值表。',
    'workbench.th.peak-non-finite': '峰值的第 {index} 个分量不是有限数：该自由度不参与峰值表。',
    'workbench.th.dof-unexplained': '分量 #{index}（dofs={dofs} 无法解释，按位移显示）',
    'workbench.th.top-note': '峰值表只列绝对值最大的 {top} 个自由度（共 {count} 个）；其余自由度峰值同样在结果里，需要时请用工具表 / 后处理读取。',
    'workbench.th.truncated': '位移历史因体积限制未随结果下发：只能显示峰值表，时间曲线不可用。',
    'workbench.th.no-history': '结果里没有位移历史（displacements 缺省）：峰值表可用，时间-位移曲线不可用。需要曲线请确认求解器导出了整条历史，且结果未被体积保护裁剪。',
    'workbench.th.bad-dofs': '结果的每结点自由度 dofs={dofs} 非法：峰值位置按"分量 #i"显示，坐标轴按位移（mm）画，不代表它真的是平动。',
    'workbench.th.misaligned': '峰值分量数 {count} 不是每结点自由度 dofs={dofs} 的整数倍："结点/自由度"标签可能错位，请以全局自由度编号（#i）为准。',
    'workbench.th.empty-peaks': '没有可显示的峰值：求解器没有返回逐自由度峰值摘要。',
    'workbench.th.caption-unavailable': '时间-位移曲线不可用：没有选中自由度或结果缺少位移历史。',
    'workbench.th.caption': '横轴 t (s)：0 – {max} s（{frames} 帧，dt = {dt} s）｜纵轴：{axis}｜全局自由度 #{dof}',

    // ── 底栏表格（构件 / 结果 / 荷载 / 校验问题 / 消息） ──────────────
    'workbench.tables.offsets-length': '端力表的 offsets 长度 {offsets} 与单元数 {elements} 不匹配，不给出内力。',
    'workbench.tables.offsets-out-of-range': '端力表第 {index} 段的 offsets 越界，不给出内力。',
    'workbench.tables.non-finite': '端力表含 {count} 个非有限值（NaN/Infinity），结果不可信，不给出内力。',
    'workbench.tables.no-map': '数据源未提供构件→单元映射（memberToElements），无法把单元端力归到构件；内力列显示 —。',
    'workbench.tables.bad-map': '构件→单元映射（memberToElements）形状无法识别（需要 Map）；内力列显示 —。',
    'workbench.tables.no-element-forces': '结果里没有该构件的单元端力（求解器未导出，或构件是板/墙）；内力列显示 —。',
    'workbench.tables.no-frame-forces': '结果里没有该构件的杆单元端力（求解器未导出，或构件是板/墙）；内力列显示 —。',
    'workbench.tables.stage-missing': '当前阶段 #{id} 不在文档中（阶段可能已被删除），已显示全部构件。',
    'workbench.tables.member-hint': '打开一份结构文档后，构件表会列出编号、类型、截面、材料、β、长度与状态；内力在结果表。',
    'workbench.tables.status-unknown': '数据源未提供校验问题（documentIssues），无法判断构件状态。',
    'workbench.tables.status-errors': '错误 {count}',
    'workbench.tables.status-errors-title': '{count} 条 error 级校验问题（筛选出 code 以 member- 开头、subject 为本构件的问题）',
    'workbench.tables.status-warnings': '提示 {count}',
    'workbench.tables.status-warnings-title': '{count} 条 warning 级校验问题',
    'workbench.tables.status-ok-title': '没有针对本构件的校验问题',
    'workbench.tables.selection-suffix': '：表格高亮主选中一行。',
    'workbench.tables.status-missing-note': '状态列显示 —：数据源未提供校验问题（documentIssues），没有清单不等于"没有问题"。',
    'workbench.tables.empty-stage-title': '当前阶段没有活动构件',
    'workbench.tables.empty-stage-hint': '切回「一次成型（全部构件）」，或在阶段里加入构件后再看。',
    'workbench.tables.empty-members-hint': '在画布中创建构件后，这里会出现每一根构件的几何与属性；内力在结果表。',
    'workbench.tables.results-stale-hint': '当前文档已变更，旧结果与它绑定的输入哈希不再一致；界面不显示旧数值，请重新计算。',
    'workbench.tables.results-unsolved-hint': '点「求解」（F5）后，这里按工况列出最大位移、位置、最大弯矩与支座反力。',
    'workbench.tables.results-invalid-hint': '求解器没有返回 cases；没有可显示的数字，请重新运行分析。',
    'workbench.tables.node-index': '结点 {index}',
    'workbench.tables.element-id': '单元 #{id}',
    'workbench.tables.moment-missing-note': '最大弯矩显示 —：结果没有逐单元端力（localEndForces），或端力表形状无法识别。',
    'workbench.tables.location-note': '位置按求解结果中的结点序号（不是模型树编号）；最大弯矩位置为单元号。',
    'workbench.tables.no-case-title': '求解器没有返回工况结果',
    'workbench.tables.no-case-hint': '不能据此认为"没有位移/反力"；请检查荷载工况后重新计算。',
    'workbench.tables.issues-hint': '打开文档后，这里列出 `/api/struct/state` 的 issues（code / severity / message）。',
    'workbench.tables.issues-missing-hint': '当前数据源没有提供 `/api/struct/state` 的 issues 清单。没有清单不等于"没有问题"；若刚打开的是坏文档，请先看状态栏与求解禁令（analysisBlocked）。',
    'workbench.tables.severity-error-title': 'error：会阻止求解/校验',
    'workbench.tables.severity-warning-title': 'warning：降级提示，不阻止打开',
    'workbench.tables.no-code': '（未给出 code）',
    'workbench.tables.no-message': '（未给出 message）',
    'workbench.tables.issues-summary': '共 {errors} 条错误、{warnings} 条警告（点击带可关联对象的行会选中它；error 红色、warning 黄色）。',
    'workbench.tables.issues-empty-hint': '当前文档的校验清单为空。注意：这不代表"可以分析"——可算性看打开时的判定，不看这份清单。',
    'workbench.tables.document-changed': '文档已变更',
    'workbench.tables.document-changed-count': '文档已变更（{count} 项失效）',
    'workbench.tables.messages-note': '最近 {count} 条（最多保留 50 条）。事件来自 /api/struct/events（SSE），只记录 struct/* 两条。',
    'workbench.tables.messages-empty-title': '还没有收到结构事件',
    'workbench.tables.messages-empty-hint': '文档与结果变更经 `/api/struct/events`（SSE）推送后，会出现在这里（最多 50 条）。若事件流不可用，请检查宿主的事件桥接。',
    'workbench.tables.nodal-load': '结点荷载',
    'workbench.tables.unknown-load-type': '未知类型「{kind}」',
    'workbench.tables.loads-hint': '荷载表需要当前文档；打开工作区后这里会列出全部样式下的荷载。',
    'workbench.tables.pattern-cell': '{name} #{id} · {kind}',
    'workbench.tables.member-missing': '构件 #{id}（不在文档中）',
    'workbench.tables.member-named': '构件 #{id} {kind}',
    'workbench.tables.delete-load-title': '删除这条荷载（可撤销）',
    'workbench.tables.load-description': '{pattern} #{id} 的第 {index} 条荷载',
    'workbench.tables.loads-note': '共 {count} 条荷载（{patterns} 个样式）。删除可 Ctrl+Z 撤销；编辑请到右栏「分析」段点该条荷载的「编辑」。',
    'workbench.tables.loads-empty-hint': '在右栏「分析」段新建样式并施加荷载，或从功能区「荷载 → 施加荷载」开始；轴网生成时勾「楼板 + 恒载」也会生成荷载。',
    'workbench.tables.confirm-delete-load': '确定删除{description}？',
    'workbench.tables.delete-load-unsupported': '删除荷载需要宿主提供 saveLoad 接口（POST /api/struct/loads）；当前数据源没有升级端点。',
    'workbench.tables.delete-load-failed': '删除荷载失败，但服务端没有给出原因。',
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

    'workbench.results.problem.no-array': 'The case has no {label} results (the solver returned no array).', // needs-review
    'workbench.results.problem.bad-shape': 'The {label} array shape is unrecognised; no maximum is given.', // needs-review
    'workbench.results.problem.empty': 'The {label} array is empty; no maximum is given.', // needs-review
    'workbench.results.problem.bad-dofs': 'The per-node DOF count dofs={dofs} is invalid; the {label} components cannot be split into translation/rotation.', // needs-review
    'workbench.results.problem.misaligned': 'The {label} array length {length} is not a multiple of the per-node DOF count dofs={dofs}; indexing would be misaligned, so no maximum is given.', // needs-review
    'workbench.results.problem.non-finite': 'The {label} array contains {count} non-finite values (NaN/Infinity); the results themselves are untrustworthy, so no maximum is given.', // needs-review
    'workbench.results.problem.no-finite': 'The {label} array has no usable finite values.', // needs-review
    'workbench.results.target.group': 'Group #{id}', // needs-review
    'workbench.results.target.group-named': '{name} #{id}', // needs-review
    'workbench.results.target.member': 'Member #{id}', // needs-review
    'workbench.results.target.member-named': '{name} #{id}', // needs-review
    'workbench.unnamed-group': 'Unnamed group', // needs-review
    'workbench.unnamed-member': 'Unnamed member', // needs-review
    'workbench.results.component-index': ' (component index {index})', // needs-review
    'workbench.results.component-node': ' (node {node} · {component})', // needs-review
    'workbench.results.verdict.pass': 'Pass', // needs-review
    'workbench.results.verdict.fail': 'Fail', // needs-review
    'workbench.results.no-criterion': '(no criterion given)', // needs-review
    'workbench.results.modal.bad-shape': 'The solver returned a non-object modal: frequencies/mode shapes cannot be read; solve again or upgrade the kernel.', // needs-review
    'workbench.results.modal.empty': 'No modal results to display.', // needs-review
    'workbench.results.frequencies-missing': 'The kernel returned no natural frequencies (modal.frequencies missing): this result has no frequency/period to display.', // needs-review
    'workbench.results.frequencies-empty': 'The kernel returned an empty natural-frequency array: no modes can be shown, which does not mean "frequency is 0".', // needs-review
    'workbench.results.mass-missing': 'The kernel returned no modal mass participation (modal.massParticipation missing): the X / Y / Z columns show "—" instead of 0 ("not returned" and "zero participation" are different things).', // needs-review
    'workbench.results.modes-omitted-reason': 'Mode shapes were not transferred with the result: {reason}', // needs-review
    'workbench.results.modes-omitted': 'Mode shapes were not transferred with the result (data too large).', // needs-review
    'workbench.results.modes-missing': 'The kernel returned no mode-shape vectors (modal.modes missing): the waveform is unavailable; the frequency table is unaffected.', // needs-review
    'workbench.results.modal-unconverged': 'This modal solve did not converge (converged=false): the frequencies indicate magnitude but are not a trustworthy final solution.', // needs-review
    'workbench.results.frequencies-empty-view': 'No natural frequencies to display: the kernel returned no modal.frequencies.', // needs-review
    'workbench.results.buckling.bad-shape': 'The solver returned a non-object buckling result: buckling factors cannot be read; solve again or upgrade the kernel.', // needs-review
    'workbench.results.buckling.empty': 'No buckling results to display.', // needs-review
    'workbench.results.factors-missing': 'The kernel returned no buckling factors (buckling.factors missing): no modes to display.', // needs-review
    'workbench.results.factors-empty': 'The kernel returned an empty buckling-factor array: this does not mean "no buckling risk".', // needs-review
    'workbench.results.reference-missing': 'Reference case not recorded: the solver returned no reference case name; interpret the loads corresponding to the buckling factors under this solve, do not assume the first case in the document.', // needs-review
    'workbench.results.reference-case': 'Reference case: {case} (buckling factor = critical load ÷ load in that case).', // needs-review
    'workbench.results.buckling-note': 'The buckling result does not contain member axial forces under the reference case, so "critical load = factor × axial force" is not shown; for the critical load, multiply the factor by the axial force of the corresponding member under that case.', // needs-review
    'workbench.results.buckling-modes-omitted-reason': 'Buckling modes were not transferred with the result: {reason}', // needs-review
    'workbench.results.buckling-modes-omitted': 'Buckling modes were not transferred with the result (data too large).', // needs-review
    'workbench.results.factors-empty-view': 'No buckling factors to display: the kernel returned no buckling.factors.', // needs-review
    'workbench.results.th-case-problem': 'Case "{name}" ({status}) produced no results: {message}', // needs-review
    'workbench.results.th-stale': 'The current result has no time-history data: this time-history case produced no results (reason above).', // needs-review
    'workbench.results.th-none': 'The current result has no time-history data: create a time-history case and solve first.', // needs-review
    'workbench.results.read-error': ' Failed to read results: {error}', // needs-review
    'workbench.results.unsolved-detail': 'Results appear here after you click "Solve" (F5).', // needs-review
    'workbench.results.expired-reason': ' Reason: {error}', // needs-review
    'workbench.results.expired-detail': 'The model changed; click "Solve" (F5) to recalculate. The UI shows no old numbers and no code checks derived from old results.', // needs-review
    'workbench.results.no-result': 'Incomplete result data: the solver returned no result.', // needs-review
    'workbench.results.no-cases': 'Incomplete result data: the solver returned no cases.', // needs-review
    'workbench.results.reanalyze': 'No numbers to display; run the analysis again.', // needs-review
    'workbench.results.no-case-results': 'The solver returned no case results; this does not mean "no displacement/reaction".', // needs-review
    'workbench.results.only-case': 'Only case "{case}" was solved; other cases and combinations are not included in this result.', // needs-review
    'workbench.results.combination-skipped': 'Load combination "{name}" was skipped: {reason}', // needs-review
    'workbench.results.reason-unspecified': 'reason not given', // needs-review
    'workbench.results.checks-error': 'Code checks were not run: {error}', // needs-review
    'workbench.results.checks-unconfigured': 'No code checks configured: the current profile registers no check specification, so no "pass" conclusion can be drawn. Assemble the code-check plugin and retry.', // needs-review
    'workbench.results.checks-none': 'No code checks were run: {count} specifications registered but no criterion produced — cannot judge, which is not a pass.', // needs-review
    'workbench.results.checks-all-skipped': 'All skipped — cannot judge, which is not a pass', // needs-review
    'workbench.results.checks-fail': 'Fail: {fail} criteria not met (of {total}: {pass} passed, {fail} failed, {skipped} skipped).', // needs-review
    'workbench.results.checks-pass': 'Pass: all {total} criteria passed.', // needs-review
    'workbench.results.checks-pass-skipped': 'Pass: of {total} criteria, {pass} passed and {skipped} were skipped (skipped is not a pass).', // needs-review
    'workbench.results.solve-failed': 'Solve failed (server text): {error}', // needs-review
    'workbench.results.case-title': 'Case "{name}"', // needs-review
    'workbench.results.no-rotation': 'This result has {dofs} DOFs per node with no rotational DOFs; no zeros are filled in.', // needs-review
    'workbench.results.check-target': 'Target: {name}', // needs-review
    'workbench.results.check-case': 'Case: {name}', // needs-review
    'workbench.results.check-demand': 'Demand {value}', // needs-review
    'workbench.results.check-capacity': 'Capacity {value}', // needs-review
    'workbench.results.check-verdict': 'Verdict: {verdict}', // needs-review
    'workbench.results.skip-reason': 'Skip reason: {reason}', // needs-review
    'workbench.results.code-version': 'Code: {version}', // needs-review
    'workbench.results.checks-counts': '{total} criteria: {pass} passed, {fail} failed, {skipped} skipped', // needs-review
    'workbench.results.curve-title': 'Show the time history of this DOF on the curve', // needs-review
    'workbench.results.curve-unavailable': 'Time-displacement curve unavailable: the result has no full displacement history for this DOF (see notes below).', // needs-review
    'workbench.results.curve-caption': 'Time-displacement curve: {location} ({axis})', // needs-review
    'workbench.results.th-title': 'Time-history results (case "{case}")', // needs-review
    'workbench.results.th-peaks-note': 'Peak table (click a row to switch curves): dt = {dt} s, steps = {steps}, up to 20 rows in descending absolute value.', // needs-review
    'workbench.results.peak-column': 'Peak displacement / rotation', // needs-review
    'workbench.results.frequency-column': 'Frequency f (Hz)', // needs-review
    'workbench.results.modal-title': 'Natural modes', // needs-review
    'workbench.results.no-case-view': 'No case results to display.', // needs-review
    'workbench.results.solver-meta': 'Solver {solver}', // needs-review
    'workbench.results.dofs-meta': '{dofs} DOFs per node', // needs-review
    'workbench.results.hash-meta': 'Input hash {hash}', // needs-review

    'workbench.loads.empty-entry': 'Empty load entry', // needs-review
    'workbench.loads.point-target': 'Member #{member} {end} end', // needs-review
    'workbench.loads.no-component': 'no components', // needs-review
    'workbench.loads.line-target': 'Member #{member} · {direction} · ', // needs-review
    'workbench.loads.unknown-kind': 'Unknown load kind "{kind}"', // needs-review
    'workbench.loads.no-document': 'No project document is open; cannot show loads.', // needs-review
    'workbench.loads.summary': '{patterns} patterns · {cases} cases · {combinations} combinations', // needs-review
    'workbench.loads.require-source': '{feature} requires the host to provide the {method} interface; the current data source has no upgrade endpoint, so the edit button is unavailable.', // needs-review
    'workbench.loads.confirm-delete': 'Delete {label}?', // needs-review
    'workbench.loads.delete-load-failed': 'Failed to delete the load, but the server gave no reason.', // needs-review
    'workbench.loads.delete-pattern-failed': 'Failed to delete the load pattern, but the server gave no reason.', // needs-review
    'workbench.loads.delete-case-failed': 'Failed to delete the load case, but the server gave no reason.', // needs-review
    'workbench.loads.delete-combination-failed': 'Failed to delete the load combination, but the server gave no reason.', // needs-review
    'workbench.loads.load-deleted': 'Load deleted (Ctrl+Z to undo)', // needs-review
    'workbench.loads.deleted': 'Deleted {label} (Ctrl+Z to undo)', // needs-review
    'workbench.loads.pattern-label': 'Load pattern "{name}"', // needs-review
    'workbench.loads.case-label': 'Load case "{name}"', // needs-review
    'workbench.loads.combination-label': 'Load combination "{name}"', // needs-review
    'workbench.loads.unnamed-pattern': 'Unnamed pattern', // needs-review
    'workbench.loads.unnamed-case': 'Unnamed case', // needs-review
    'workbench.loads.unnamed-combination': 'Unnamed combination', // needs-review
    'workbench.loads.no-dialog': 'The host provides no dialog capability (api.openDialog); cannot open the load editor.', // needs-review
    'workbench.loads.dialog-failed': 'Cannot open the load editor: {message}', // needs-review
    'workbench.loads.pattern-heading': '{name} · {kind} #{id}', // needs-review
    'workbench.loads.load-count': '{count} loads', // needs-review
    'workbench.loads.self-weight': 'Self-weight factor {value}', // needs-review
    'workbench.loads.new-pattern': '+ New pattern', // needs-review
    'workbench.loads.copy-pattern': 'Copy pattern', // needs-review
    'workbench.loads.delete-pattern': 'Delete pattern', // needs-review
    'workbench.loads.new-case': '+ New case', // needs-review
    'workbench.loads.new-combination': '+ New combination', // needs-review
    'workbench.loads.edit': 'Edit', // needs-review
    'workbench.loads.pattern-empty': 'This pattern has no loads yet. Use the edit entry on the pattern row or the ribbon "Apply load" command to add one.', // needs-review
    'workbench.loads.not-referenced': 'Not referenced by any case.', // needs-review
    'workbench.loads.reused-by': 'Referenced by {count} cases:', // needs-review
    'workbench.loads.pattern-ref': '{name} ×{factor}', // needs-review
    'workbench.loads.case-heading': '{name} #{id}', // needs-review
    'workbench.loads.reference-count': 'References {count} load patterns', // needs-review
    'workbench.loads.pattern-missing': 'Pattern #{id} (not in document)', // needs-review
    'workbench.loads.pattern-named': '{name} #{id}', // needs-review
    'workbench.loads.combination-heading': '{name} · {kind} #{id}', // needs-review
    'workbench.loads.case-count': '{count} cases', // needs-review
    'workbench.loads.case-missing': 'Case #{id} (not in document)', // needs-review
    'workbench.loads.case-named': '{name} #{id}', // needs-review
    'workbench.loads.no-data': 'No load data yet: create a load pattern first, then cases and combinations.', // needs-review
    'workbench.loads.section-patterns': '① Load patterns ({count})', // needs-review
    'workbench.loads.section-cases': '② Load cases ({count})', // needs-review
    'workbench.loads.section-combinations': '③ Load combinations ({count})', // needs-review
    'workbench.loads.empty-patterns': 'No load patterns. Click "+ New pattern", then use "Apply load" to add one.', // needs-review
    'workbench.loads.empty-cases': 'No load cases. Click "New case" and choose which patterns it references.', // needs-review
    'workbench.loads.empty-combinations': 'No load combinations. Click "New combination" to assign factors to cases.', // needs-review

    'workbench.case-tree.title': 'Case tree', // needs-review
    'workbench.case-tree.status.finished': 'Finished', // needs-review
    'workbench.case-tree.status.not-run': 'Not run', // needs-review
    'workbench.case-tree.status.could-not-start': 'Cannot start', // needs-review
    'workbench.case-tree.status.not-finished': 'Not finished', // needs-review
    'workbench.case-tree.status.running': 'Running', // needs-review
    'workbench.case-tree.title.finished': 'Finished: results available', // needs-review
    'workbench.case-tree.title.not-run': 'Not run: no results yet (click "Run this case" or "Solve")', // needs-review
    'workbench.case-tree.title.running': 'Running', // needs-review
    'workbench.case-tree.title.unknown': 'No explainable reason (not finished, but no problems recorded)', // needs-review
    'workbench.case-tree.dep.continuesFrom': 'Continues from', // needs-review
    'workbench.case-tree.dep.combination': 'Referenced by', // needs-review
    'workbench.case-tree.dep.modalCase': 'Modal case', // needs-review
    'workbench.case-tree.dep.referenceCase': 'Reference case', // needs-review
    'workbench.case-tree.dep.fromCase': 'Inherits from', // needs-review
    'workbench.case-tree.dep.reason': '{reason}:', // needs-review
    'workbench.case-tree.no-document': 'No project document is open; cannot show the case tree.', // needs-review
    'workbench.case-tree.unknown-type': 'Unknown type', // needs-review
    'workbench.case-tree.combination-pending': 'The combination has no results yet: not all component cases finished, or nothing has been solved.', // needs-review
    'workbench.case-tree.summary': '{cases} cases · {combinations} combinations · finished {finished} / not run {notRun} / cannot start {couldNotStart} / not finished {notFinished}', // needs-review
    'workbench.case-tree.delete-result-unsupported': 'Deleting results requires the host to provide the deleteCaseResult interface (/api/struct/case-results); the current data source has no upgrade endpoint, so a single case result cannot be deleted.', // needs-review
    'workbench.case-tree.delete-result-failed': 'Failed to delete the result, but the server gave no reason.', // needs-review
    'workbench.case-tree.result-deleted': 'Deleted the results of case "{name}" (downstream dependants were invalidated)', // needs-review
    'workbench.case-tree.confirm-delete-case': 'Delete load case "{name}"? The server will refuse while it is still referenced by combinations or a continue chain.', // needs-review
    'workbench.case-tree.delete-case-unsupported': 'Deleting a case requires the host to provide the saveCase interface; the current data source has no upgrade endpoint.', // needs-review
    'workbench.case-tree.delete-case-failed': 'Failed to delete the case, but the server gave no reason.', // needs-review
    'workbench.case-tree.case-deleted': 'Deleted load case "{name}" (Ctrl+Z to undo)', // needs-review
    'workbench.case-tree.confirm-delete-combination': 'Delete load combination "{name}"?', // needs-review
    'workbench.case-tree.delete-combination-unsupported': 'Deleting a combination requires the host to provide the saveCombination interface; the current data source has no upgrade endpoint.', // needs-review
    'workbench.case-tree.delete-combination-failed': 'Failed to delete the combination, but the server gave no reason.', // needs-review
    'workbench.case-tree.combination-deleted': 'Deleted load combination "{name}" (Ctrl+Z to undo)', // needs-review
    'workbench.case-tree.no-dialog': 'The host provides no dialog capability (api.openDialog); cannot edit the case.', // needs-review
    'workbench.case-tree.dialog-failed': 'Cannot open the case window: {message}', // needs-review
    'workbench.case-tree.dep-missing': 'Missing', // needs-review
    'workbench.case-tree.dep-missing-title': 'The dependency case {name} is not in the document', // needs-review
    'workbench.case-tree.run': 'Run this case', // needs-review
    'workbench.case-tree.run-hint': 'Run this case together with its prerequisite cases (ADR-0024 §2)', // needs-review
    'workbench.case-tree.no-run-handler': 'No handler for "Run this case": make sure the analysis-commands client plugin is assembled.', // needs-review
    'workbench.case-tree.delete-result': 'Delete result', // needs-review
    'workbench.case-tree.delete-result-hint': 'Delete this case result and invalidate downstream results that depend on it (ADR-0024 §2 rule 4)', // needs-review
    'workbench.case-tree.delete-case': 'Delete case', // needs-review
    'workbench.case-tree.delete-case-hint': 'Delete this case; the server refuses while combinations or a continue chain reference it', // needs-review
    'workbench.case-tree.delete-combination': 'Delete combination', // needs-review
    'workbench.case-tree.delete-combination-hint': 'Delete this combination', // needs-review
    'workbench.case-tree.empty': 'No cases or combinations in the document yet: use "Definitions → Case…" to create one.', // needs-review
    'workbench.case-tree.footer': 'Status: finished / not run / cannot start / not finished; right-click a node to run, delete results or delete the case.', // needs-review

    'workbench.th.location': 'Node {node} · {name}', // needs-review
    'workbench.th.axis-displacement': 'Displacement (mm)', // needs-review
    'workbench.th.axis-rotation': 'Rotation (rad)', // needs-review
    'workbench.th.bad-shape': 'The solver returned a non-object timeHistory: peaks/displacement history cannot be read; solve again or upgrade the kernel.', // needs-review
    'workbench.th.empty': 'No time-history results to display.', // needs-review
    'workbench.th.unnamed-case': '(no case name recorded)', // needs-review
    'workbench.th.dt-invalid': 'The time-history dt is not a positive finite number: no time axis can be given.', // needs-review
    'workbench.th.steps-invalid': 'The time-history steps is not an integer ≥ 1: no time axis can be given.', // needs-review
    'workbench.th.no-peak': 'The time-history result lacks per-DOF peaks (peak.displacements): no peak table to display.', // needs-review
    'workbench.th.peak-non-finite': 'Peak component {index} is not finite: this DOF is left out of the peak table.', // needs-review
    'workbench.th.dof-unexplained': 'Component #{index} (dofs={dofs} cannot be interpreted; shown as displacement)', // needs-review
    'workbench.th.top-note': 'The peak table lists only the {top} DOFs with the largest absolute values (of {count}); the others are also in the result — use the tool table / post-processing when needed.', // needs-review
    'workbench.th.truncated': 'The displacement history was not transferred because of the size limit: only the peak table can be shown; the time curve is unavailable.', // needs-review
    'workbench.th.no-history': 'The result has no displacement history (displacements missing): the peak table works but the time-displacement curve is unavailable. For the curve, make sure the solver exported the full history and that the result was not trimmed by the size guard.', // needs-review
    'workbench.th.bad-dofs': 'The per-node DOF count dofs={dofs} is invalid: peak locations are shown as "component #i" and the axis is drawn as displacement (mm), which does not mean it is really translation.', // needs-review
    'workbench.th.misaligned': 'The peak component count {count} is not a multiple of the per-node DOF count dofs={dofs}: the "node/DOF" labels may be misaligned; use the global DOF number (#i).', // needs-review
    'workbench.th.empty-peaks': 'No peaks to display: the solver returned no per-DOF peak summary.', // needs-review
    'workbench.th.caption-unavailable': 'Time-displacement curve unavailable: no DOF selected or the result lacks the displacement history.', // needs-review
    'workbench.th.caption': 'X axis t (s): 0 – {max} s ({frames} frames, dt = {dt} s) | Y axis: {axis} | global DOF #{dof}', // needs-review

    'workbench.tables.offsets-length': 'The end-force table offsets length {offsets} does not match the element count {elements}; internal forces are not given.', // needs-review
    'workbench.tables.offsets-out-of-range': 'The offsets of end-force segment {index} are out of range; internal forces are not given.', // needs-review
    'workbench.tables.non-finite': 'The end-force table contains {count} non-finite values (NaN/Infinity); the result is untrustworthy, so internal forces are not given.', // needs-review
    'workbench.tables.no-map': 'The data source provides no member→element map (memberToElements), so element end forces cannot be attributed to members; the internal-force column shows —.', // needs-review
    'workbench.tables.bad-map': 'The member→element map (memberToElements) shape is unrecognised (a Map is required); the internal-force column shows —.', // needs-review
    'workbench.tables.no-element-forces': 'The result has no element end forces for this member (not exported by the solver, or the member is a slab/wall); the internal-force column shows —.', // needs-review
    'workbench.tables.no-frame-forces': 'The result has no frame-element end forces for this member (not exported by the solver, or the member is a slab/wall); the internal-force column shows —.', // needs-review
    'workbench.tables.stage-missing': 'Current stage #{id} is not in the document (it may have been deleted); showing all members.', // needs-review
    'workbench.tables.member-hint': 'After opening a structural document, the member table lists id, type, section, material, β, length and status; internal forces are in the result table.', // needs-review
    'workbench.tables.status-unknown': 'The data source provides no check issues (documentIssues), so member status cannot be judged.', // needs-review
    'workbench.tables.status-errors': 'Error {count}', // needs-review
    'workbench.tables.status-errors-title': '{count} error-level check issues (code starting with member-, subject is this member)', // needs-review
    'workbench.tables.status-warnings': 'Warning {count}', // needs-review
    'workbench.tables.status-warnings-title': '{count} warning-level check issues', // needs-review
    'workbench.tables.status-ok-title': 'No check issues for this member', // needs-review
    'workbench.tables.selection-suffix': ': the table highlights the primary selected row.', // needs-review
    'workbench.tables.status-missing-note': 'The status column shows —: the data source provides no check issues (documentIssues); no list does not mean "no problems".', // needs-review
    'workbench.tables.empty-stage-title': 'No active members in the current stage', // needs-review
    'workbench.tables.empty-stage-hint': 'Switch back to "Single pass (all members)", or add members to the stage and look again.', // needs-review
    'workbench.tables.empty-members-hint': 'After creating members on the canvas, each member geometry and its properties will appear here; internal forces are in the result table.', // needs-review
    'workbench.tables.results-stale-hint': 'The document changed and the old result no longer matches its input hash; the UI shows no old values, recalculate.', // needs-review
    'workbench.tables.results-unsolved-hint': 'After clicking "Solve" (F5), maximum displacement, location, maximum bending moment and support reactions are listed per case here.', // needs-review
    'workbench.tables.results-invalid-hint': 'The solver returned no cases; no numbers to display, run the analysis again.', // needs-review
    'workbench.tables.node-index': 'Node {index}', // needs-review
    'workbench.tables.element-id': 'Element #{id}', // needs-review
    'workbench.tables.moment-missing-note': 'Maximum bending moment shows —: the result has no per-element end forces (localEndForces), or the end-force table shape is unrecognised.', // needs-review
    'workbench.tables.location-note': 'Locations are node indices from the solve result (not model-tree ids); the maximum-moment location is an element number.', // needs-review
    'workbench.tables.no-case-title': 'The solver returned no case results', // needs-review
    'workbench.tables.no-case-hint': 'This does not mean "no displacement/reaction"; check the load cases and recalculate.', // needs-review
    'workbench.tables.issues-hint': 'After opening a document, this lists the `/api/struct/state` issues (code / severity / message).', // needs-review
    'workbench.tables.issues-missing-hint': 'The current data source provides no `/api/struct/state` issue list. No list does not mean "no problems"; if you just opened a broken document, check the status bar and the solve block (analysisBlocked) first.', // needs-review
    'workbench.tables.severity-error-title': 'error: blocks solving/checks', // needs-review
    'workbench.tables.severity-warning-title': 'warning: degraded notice, does not block opening', // needs-review
    'workbench.tables.no-code': '(no code given)', // needs-review
    'workbench.tables.no-message': '(no message given)', // needs-review
    'workbench.tables.issues-summary': '{errors} errors, {warnings} warnings (clicking a row with a linkable object selects it; error red, warning yellow).', // needs-review
    'workbench.tables.issues-empty-hint': 'The document check list is empty. Note: this does not mean "safe to analyse" — solvability is decided at open time, not by this list.', // needs-review
    'workbench.tables.document-changed': 'Document changed', // needs-review
    'workbench.tables.document-changed-count': 'Document changed ({count} items invalidated)', // needs-review
    'workbench.tables.messages-note': 'Latest {count} (at most 50 kept). Events come from /api/struct/events (SSE); only the two struct/* events are recorded.', // needs-review
    'workbench.tables.messages-empty-title': 'No structural events received yet', // needs-review
    'workbench.tables.messages-empty-hint': 'Document and result changes pushed through `/api/struct/events` (SSE) appear here (at most 50). If the event stream is unavailable, check the host event bridge.', // needs-review
    'workbench.tables.nodal-load': 'Nodal load', // needs-review
    'workbench.tables.unknown-load-type': 'Unknown type "{kind}"', // needs-review
    'workbench.tables.loads-hint': 'The load table needs the current document; after opening a workspace it lists loads under all patterns.', // needs-review
    'workbench.tables.pattern-cell': '{name} #{id} · {kind}', // needs-review
    'workbench.tables.member-missing': 'Member #{id} (not in document)', // needs-review
    'workbench.tables.member-named': 'Member #{id} {kind}', // needs-review
    'workbench.tables.delete-load-title': 'Delete this load (undoable)', // needs-review
    'workbench.tables.load-description': 'load {index} of {pattern} #{id}', // needs-review
    'workbench.tables.loads-note': '{count} loads ({patterns} patterns). Deletion is undoable with Ctrl+Z; to edit, use the "Edit" entry of that load in the right-hand Analysis section.', // needs-review
    'workbench.tables.loads-empty-hint': 'Create a pattern and apply loads in the right-hand Analysis section, or start from the ribbon "Loads → Apply load"; checking "Slab + dead load" in grid generation also creates loads.', // needs-review
    'workbench.tables.confirm-delete-load': 'Delete {description}?', // needs-review
    'workbench.tables.delete-load-unsupported': 'Deleting a load requires the host to provide the saveLoad interface (POST /api/struct/loads); the current data source has no upgrade endpoint.', // needs-review
    'workbench.tables.delete-load-failed': 'Failed to delete the load, but the server gave no reason.', // needs-review
  },
}

registerCatalog('workbench', workbenchMessages)

export default workbenchMessages
