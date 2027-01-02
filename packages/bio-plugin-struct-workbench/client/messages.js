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

import { registerCatalog } from '@building-in-one/bio-i18n'

/** 工作台词条：locale → key → 文案。 */
export const workbenchMessages = {
  'zh-CN': {
    // ── 功能区分组标题 ───────────────────────────────────────────────
    // 分组键是稳定 id（`group`），这里只提供显示文本；切语言由
    // `groupLabel: () => t(...)` 在渲染/refresh 时重新求值。
    'workbench.define.material': '材料',
    // ── 新建定义的默认名称 / 默认值提示 ─────────────────────────
    'workbench.default-name.material': '材料',
    'workbench.default-name.frame-section': '框架截面',
    'workbench.default-name.surface-section': '面截面',
    'workbench.default-name.cable-section': '索截面',
    'workbench.default-name.solid-section': '体块截面',
    'workbench.default-name.link-property': '连接属性',
    'workbench.default-name.time-function': '时程函数',
    'workbench.default-name.response-spectrum': '反应谱',
    'workbench.default-name.mass-source': '质量源',
    'workbench.default-name.pattern': '荷载样式',
    'workbench.default-name.case': '荷载工况',
    'workbench.default-name.combination': '荷载组合',
    'workbench.default-value.hint': '已填入默认值，请按工程实际复核。',
    'workbench.define.section': '截面',
    'workbench.define.frame-section': '框架截面',
    'workbench.define.surface-section': '面截面',
    'workbench.define.solid-section': '体块截面',
    'workbench.define.cable-section': '索截面',
    'workbench.define.case': '工况',
    'workbench.define.combination': '组合',
    'workbench.define.with-count': '{label}（{count}）',
    'workbench.model.grid': '轴网生成',
    // 荷载页按目标对象拆分的独立入口（同一对话框，类型锁定）。
    'workbench.load.apply': '施加荷载',
    'workbench.load.apply.nodal': '节点荷载',
    'workbench.load.apply.frame': '框架荷载',
    'workbench.load.apply.frameTemperature': '框架温度荷载',
    'workbench.load.apply.frameStrain': '框架应变荷载',
    'workbench.load.apply.temperature': '温度荷载',
    'workbench.load.apply.strain': '应变荷载',
    'workbench.load.apply.surface': '面荷载',
    'workbench.load.apply.surfaceTransfer': '面导荷载',
    'workbench.load.apply.surfaceTemperature': '面温度荷载',
    'workbench.load.apply.surfaceStrain': '面应变荷载',
    'workbench.load.apply.face-pressure': '实体面压力',
    'workbench.load.apply.solidTemperature': '体块温度',
    'workbench.load.apply.displacement': '强制节点位移',
    'workbench.load.apply.span-point': '跨内集中力',
    // 荷载类型的显示名（对话框只读类型行 / 错误文案共用）。
    'workbench.load.type.nodal': '节点荷载',
    'workbench.load.type.frame': '框架荷载',
    'workbench.load.type.temperature': '温度荷载',
    'workbench.load.type.strain': '应变荷载',
    'workbench.load.type.surface': '面荷载',
    'workbench.load.type.face-pressure': '实体面压力',
    'workbench.load.type.displacement': '强制节点位移',
    'workbench.load.type.span-point': '跨内集中力',

    // 刚性连接（P5.2 / ADR-0040）——模型树 / 属性面板 / 对话框。
    'workbench.rigid-link.tree-group': '刚性连接',
    'workbench.rigid-link.tree-empty': '还没有刚性连接（MPC 自由度相等约束）',
    'workbench.rigid-link.label': '刚性连接 #{id}',
    'workbench.rigid-link.detail': '{dofs} · {first} → {second}',
    'workbench.rigid-link.delete': '删除',
    'workbench.rigid-link.delete-title': '删除刚性连接 #{id}（可撤销）',
    'workbench.rigid-link.delete-confirm': '确定删除刚性连接 #{id}？删除后两端不再绑定（按铰接传力）。',
    'workbench.rigid-link.deleted': '已删除刚性连接 #{id}',
    'workbench.rigid-link.edit': '编辑刚性连接…',
    'workbench.rigid-link.missing': '刚性连接 #{id} 不在当前文档中。',
    'workbench.rigid-link.id': '编号',
    'workbench.rigid-link.name': '名称',
    'workbench.rigid-link.master': '主端（master）',
    'workbench.rigid-link.slave': '从端（slave）',
    'workbench.rigid-link.endpoint1': '端点 1（主端）',
    'workbench.rigid-link.endpoint2': '端点 2（从端）',
    'workbench.rigid-link.dofs': '绑定自由度',
    'workbench.rigid-link.dofs-auto': '自动（按端点类型：实体 3 平动 / 其他 6 自由度）',
    'workbench.rigid-link.dofs-all': '6 自由度（UX/UY/UZ/RX/RY/RZ，框架-框架刚接）',
    'workbench.rigid-link.dofs-translation': '只平动 3（UX/UY/UZ，实体-框架）',
    'workbench.rigid-link.no-dof': '没有自由度',
    'workbench.rigid-link.six-dof': '6 自由度',
    'workbench.rigid-link.three-translation': '3 平动',
    'workbench.rigid-link.custom-dof': '{count} 个自由度',
    'workbench.rigid-link.endpoints-required': '请选择两端的锚点（构件端点 / 体块顶点 / Link 端点）。',
    'workbench.rigid-link.source-of-mask': '掩码来源',
    'workbench.rigid-link.mask-explicit': '文档显式给出',
    'workbench.rigid-link.mask-auto': '自动（按端点类型）',
    'workbench.rigid-link.analysis-scope': '分析范围',
    'workbench.rigid-link.analysis-scope-value': '仅静力线性（MPC 只在单次静力线性装配里生效）',
    'workbench.rigid-link.limitation': '能力边界',
    'workbench.rigid-link.scope-note': '实体-框架只能约束平动：实体没有转动刚度，绑转动也不传递弯矩（仍等价铰接）。需要弯矩刚接请用多点运动学 MPC（θ=(u_a−u_b)/h）。',
    'workbench.case.kind.load-case': '工况',
    'workbench.case.kind.combination': '组合',
    'workbench.case.kind.combination-envelope': '组合包络',
    'workbench.case.kind.combination-on-demand': '组合',
    'workbench.case.kind.response-spectrum': '反应谱',
    'workbench.case.kind.combination-rejected': '组合（未生成：{reason}）',
    'workbench.case.kind.stage': '阶段',
    'workbench.case.selector-title': '工况 / 组合（只列已完成且有结果的工况：未完成 / 未运行的工况不在这里，请到右栏「工况树」查看状态与原因）',
    'workbench.group.file': '文件',
    'workbench.group.import': '导入',
    'workbench.group.export': '导出',
    'workbench.group.material': '材料',
    'workbench.group.section': '截面',
    'workbench.group.assign': '指定',
    // 荷载页「定义」组：荷载样式 / 工况 / 组合同组，排在最前；生成组合在组合对话框内。
    'workbench.group.load-definition': '定义',
    'workbench.group.load-edit': '编辑',
    'workbench.group.generate': '轴网',
    'workbench.group.apply': '施加',
    'workbench.group.nodal': '节点荷载',
    'workbench.group.frame': '框架荷载',
    'workbench.group.surface': '面荷载',
    'workbench.group.solid': '体块荷载',
    'workbench.group.unload': '卸载',
    'workbench.group.solve': '求解',
    'workbench.group.check': '检查',
    'workbench.group.case': '工况',
    // 对象页签的旧「视图」组名；显示类按钮与释放开关已集中到视图页签，
    // 这里保留词条给旧引用。
    'workbench.group.view': '视图',
    // 框架端部释放标记开关（需求 8）。标题不带 ✓：按下态由功能区勾选槽表达。
    'workbench.view.releases': '释放',
    'workbench.view.releases.shown': '释放标记：显示',
    'workbench.view.releases.hidden': '释放标记：隐藏',

    // ── 模型锁（Set Model Lock）：会话级，不进文档、不持久化 ──────────
    'workbench.group.edit': '编辑',
    // 撤销 / 重做（服务端权威历史；P81）。标签来自服务端响应里的 `label`：
    // `已撤销：删除构件 #5`。栈空 / 锁定是事实类提示，不是错误。
    'workbench.edit.undo': '撤销',
    'workbench.edit.redo': '重做',
    'workbench.edit.undone': '已撤销：{label}',
    'workbench.edit.redone': '已重做：{label}',
    'workbench.edit.nothing-to-undo': '没有可撤销的操作',
    'workbench.edit.nothing-to-redo': '没有可重做的操作',
    'workbench.edit.no-undo-api': '当前宿主没有提供撤销接口（POST /api/struct/undo），无法撤销。',
    'workbench.edit.no-redo-api': '当前宿主没有提供重做接口（POST /api/struct/redo），无法重做。',
    'workbench.edit.undo-failed': '撤销失败：{message}',
    'workbench.edit.redo-failed': '重做失败：{message}',
    'workbench.edit.undo-rejected': '撤销失败：服务端没有给出原因。',
    'workbench.edit.redo-rejected': '重做失败：服务端没有给出原因。',
    'workbench.lock.lock': '锁定模型',
    'workbench.lock.unlock': '解锁模型',
    // P7.14：锁的入口从「模型」页搬到状态栏。文案是**动作**（锁定/解锁），
    // 按钮本身表达状态；不再另写一条「模型已锁定…」的文字状态。
    'workbench.lock.statusbar-lock': '锁定',
    'workbench.lock.statusbar-locked': '解锁',
    'workbench.lock.statusbar-lock-title': '点击锁定模型：锁定后停用所有改文档的入口（查看、选择、求解与结果照常）。',
    'workbench.lock.statusbar-locked-title': '模型已锁定：点击解锁；有求解结果时会先确认删除结果。',
    'workbench.lock.locked-notice': '模型已锁定：编辑入口已停用，查看、选择、视图、结果与求解照常。',
    'workbench.lock.unlocked-notice': '已解锁模型：编辑入口恢复。',
    'workbench.lock.auto-unlocked': '文档已替换，模型锁已自动解除（锁只属于旧模型）。',
    'workbench.lock.blocked': '模型已锁定：解锁后才能{action}（点状态栏最左侧的「解锁」按钮）。',
    'workbench.lock.blocked-solving': '求解进行中，暂时不能{action}：等本次请求结束后再试。服务端无法中途取消。',
    // P161/P12：状态栏常驻「模型单位」项。点击弹出向上菜单，选一个组合
    // （力/长度/温度/应力一起切换）；单位符号（m / kN / kN·m）不翻译。
    'workbench.units.status': '单位：{length} · {force}',
    'workbench.units.status-title':
      '模型内部按 SI 存储（长度 m、力 N、力矩 N·m）；界面按当前单位系统显示：' +
      '长度 {length}、力 {force}、弯矩 {moment}、应力 {stress}。' +
      '点击状态栏的单位按钮选择组合，也可在「设置 → 显示 → 结果显示单位」切换；' +
      '只改显示，不改文档、不重新求解。',
    'workbench.units.menu': '选择显示单位组合',
    // P339：状态栏锁定按钮右侧的选择分类计数。无选中时显示 0，不隐藏按钮
    // （隐藏会让状态栏左右跳动，用户也看不出"计数还在，只是没有选中"）。
    'workbench.selection.status': '选中：节点 {nodes} · 框架 {frames} · 面 {surfaces} · 体块 {solids}',
    'workbench.selection.status-title':
      '当前选择的分类计数（节点 / 框架 / 面 / 体块）。隐藏的对象会被移出选择，' +
      '因此这里的数字就是"现在还能操作的对象数"。',
    'workbench.lock.action.edit': '修改模型',
    'workbench.lock.action.property-apply': '应用属性修改',
    'workbench.lock.action.table-edit': '编辑表格数据',
    'workbench.lock.action.dialog-save': '保存对话框中的修改',
    'workbench.lock.action.tree-delete': '删除对象',
    'workbench.lock.action.undo': '撤销',
    'workbench.lock.action.redo': '重做',
    'workbench.lock.action.generate': '参数化生成',
    // P73：求解成功自动锁 + 解锁前确认（有结果时删除全部结果）
    'workbench.lock.auto-locked-notice': '求解完成，模型已锁定（解锁将删除结果）。',
    'workbench.lock.unlock-lead': '以下求解结果将被删除：',
    'workbench.lock.unlock-cases': '{count} 条已完成工况：{names}',
    'workbench.lock.unlock-cases-more': '{count} 条已完成工况：{names}（另有 {hidden} 条）',
    'workbench.lock.unlock-modal': '模态分析结果（{count} 阶）',
    'workbench.lock.unlock-modal-unknown': '模态分析结果',
    'workbench.lock.unlock-buckling': '屈曲分析结果（{count} 个屈曲因子）',
    'workbench.lock.unlock-buckling-unknown': '屈曲分析结果',
    'workbench.lock.unlock-time-history': '时程结果 {count} 条：{names}',
    'workbench.lock.unlock-spectrum': '反应谱结果 {count} 条：{names}（位移 / 端力 / 反力幅值）',
    'workbench.lock.unlock-envelope': '组合包络 {count} 条：{names}（逐分量 min / max）',
    'workbench.lock.unlock-warning': '解锁会删除当前全部求解结果，且不可撤销。',
    'workbench.lock.unlock-confirm': '解锁并删除结果',
    'workbench.lock.unlock-no-facade':
      '当前宿主没有提供确认对话框（api.openDialog），无法确认"删除结果"；模型保持锁定、结果未改动。',
    'workbench.lock.unlock-dialog-failed': '确认对话框打不开：{message}；模型保持锁定。',
    'workbench.lock.unlock-no-endpoint':
      '当前宿主没有提供清空结果的接口（POST /api/struct/results/clear）；模型保持锁定、结果未改动。',
    'workbench.lock.unlock-failed': '删除结果失败，模型保持锁定：{message}',
    'workbench.lock.unlock-failed-unknown': '服务端没有给出原因。',
    'workbench.lock.results-cleared': '结果已清空，模型已解锁。',
    // P104：锁同步到服务端
    'workbench.lock.in-flight': '正在切换模型锁，请稍候…',
    'workbench.lock.invalid': '模型锁只能切换为 true / false。',
    'workbench.lock.no-endpoint':
      '当前宿主没有提供模型锁接口（POST /api/struct/lock），无法在服务端锁定模型。',
    'workbench.lock.request-failed': '模型锁同步失败，本地状态未变（以服务端为准）：{message}',
    'workbench.lock.auto-lock-failed': '求解完成，但自动锁定失败：{message}（模型当前未锁定，可手动重试）。',
    'workbench.lock.results-cleared-unlock-failed':
      '结果已清空，但解锁失败：{message}（服务端仍为锁定，请重试解锁）。',


    // ── DXF 导入（P6.1，ADR-0031）─────────────────────────────────────
    'workbench.file.importDxf': '导入 DXF',
    'workbench.file.action.importDxf': '导入 DXF',
    'workbench.dxf.title': '导入 DXF（线 → 框架 / 连接；区域 → 面）',
    'workbench.dxf.choose': '选择 .dxf 文件…',
    'workbench.dxf.no-file': '尚未选择文件',
    'workbench.dxf.file-size': '{name}（{size}）',
    'workbench.dxf.units': '图纸单位',
    'workbench.dxf.snap': '吸附容差（mm）',
    'workbench.dxf.arc-segments': '整圆分段数',
    'workbench.dxf.hint':
      '坐标按图纸单位缩放到米；端点按吸附容差合并（默认 {snap}，SAP2000 的 Auto Merge Tolerance），0 = 不吸附。' +
      '目标类型支持框架 / 连接 / 面：闭合多段线、3DFACE 与单环 HATCH 会变成三角面或四角面（n>4 三角化）；' +
      '真实 Z 取图元的 z，叠加上「标高偏移」；图纸没写单位时必须选。',
    'workbench.dxf.layers-hint':
      '图层映射：未列出的图层默认忽略；DXF 图层名不区分大小写。先选文件，再点「预览」读取图纸图层。',
    'workbench.dxf.col.layer': '图层',
    'workbench.dxf.col.entities': '图元',
    'workbench.dxf.col.target': '目标类型',
    'workbench.dxf.col.zOffset': '标高偏移 m',
    'workbench.dxf.col.section': '截面',
    'workbench.dxf.col.stiffness': '连接刚度 (N/m, N·m/rad)',
    'workbench.dxf.target.ignore': '忽略',
    'workbench.dxf.target.frame': '框架',
    'workbench.dxf.target.link': '连接',
    'workbench.dxf.target.surface': '面',
    'workbench.dxf.none': '（未指定）',
    'workbench.dxf.preview': '预览',
    'workbench.dxf.confirm': '确认导入',
    'workbench.dxf.working': '正在计算…',
    'workbench.dxf.reading': '正在读取图纸图层…',
    'workbench.dxf.inventory': '已读取 {layers} 个图层、{entities} 个图元；请设置目标类型后点「预览」。',
    'workbench.dxf.previewed': '预览完成：确认后会按这个计划写入（一步撤销）。',
    'workbench.dxf.changed': '参数或映射已修改，请重新「预览」再导入。',
    'workbench.dxf.preview-first': '请先「预览」确认计划，再确认导入。',
    'workbench.dxf.need-file': '请先选择 .dxf 文件。',
    'workbench.dxf.failed-unknown': '导入请求失败，但服务端没有给出原因。',
    'workbench.dxf.no-dialog': '当前宿主没有对话框能力，无法导入 DXF。',
    'workbench.dxf.locked': '模型已锁定：导入会改文档，请先解锁（模型 → 编辑 → 解锁模型）。',
    'workbench.dxf.units-invalid': '图纸单位 {units} 不受支持；可用值：mm / cm / m / in / ft。',
    'workbench.dxf.snap-invalid': '吸附容差必须是 ≥ 0 的有限数（毫米）；0 = 不吸附。',
    'workbench.dxf.arc-invalid': '整圆分段数必须是 1…{max} 的整数。',
    'workbench.dxf.target-invalid': '图层「{layer}」的目标类型不受支持（只能是忽略 / 框架 / 连接 / 面）。',
    'workbench.dxf.z-invalid': '图层「{layer}」的标高偏移必须是有限数（米）。',
    'workbench.dxf.units-prefilled':
      '已按图纸单位预填为 {unit}（可手动修改）。',
    'workbench.dxf.stiffness-missing': '连接层必须给 6 个刚度分量（N/m / N·m/rad），0 = 该分量不连接。',
    'workbench.dxf.stiffness-count': '刚度必须恰好 6 个数（逗号分隔）。',
    'workbench.dxf.stiffness-invalid': '刚度的每个分量都必须是有限非负数。',
    'workbench.dxf.stiffness-all-zero': '六个刚度全为 0 等于没连接：请至少给一个非零分量。',
    'workbench.dxf.stiffness-layer': '图层「{layer}」的连接刚度不可用：{reason}',
    'workbench.dxf.stiffness-title':
      'k1..k3 平动 N/m、k4..k6 转动 N·m/rad，逗号分隔（例如 0,0,1e6,0,0,0）',
    'workbench.dxf.report.summary':
      '框架 {frames} · 连接 {links} · 面 {faces}（三角 {triangles} / 四角 {quads} / 三角化 {triangulated}） · ' +
      '图元 {entities} · 跳过 {skipped} · 吸附 {snap} 对 · 重复 {duplicates}',
    'workbench.dxf.report.chord': '圆弧离散最大弦高误差：{value}',
    'workbench.dxf.report.skipped-header': '跳过明细',
    'workbench.dxf.report.notes-header': '说明',
    'workbench.dxf.report.skip-row': '{code}（{count}）：{layers} — {reason}',
    'workbench.dxf.unreadable': '无法读取所选文件（浏览器没有提供 arrayBuffer）。',
    'workbench.dxf.not-dxf': '「{name}」不是 .dxf 文件：P6.1 只导入 DXF；DWG 请先在 CAD 里另存为 DXF。',
    'workbench.dxf.empty-file': '「{name}」是空文件。',
    'workbench.dxf.no-base64': '当前环境没有 btoa，无法把文件编码成 base64。',
    'workbench.dxf.import-success':
      '已导入 DXF：{frames} 根框架 / {links} 条连接 / {faces} 块面（Ctrl+Z 一步撤销）',
    'workbench.dxf.import-success-status': '已导入 DXF：{frames} 根框架 / {links} 条连接 / {faces} 块面',

    // ── SAP2000 .s2k 导入（P7.17，ADR-0053）───────────────────────────
    'workbench.file.importS2k': '导入S2K',
    'workbench.file.action.importS2k': '导入 SAP2000',
    'workbench.s2k.title': '导入 SAP2000 (.s2k)',
    'workbench.s2k.choose': '选择 .s2k 文件…',
    'workbench.s2k.no-file': '尚未选择文件',
    'workbench.s2k.replace-warning':
      '注意：导入会整份替换当前模型（不合并、不追加）；导入成功后 Ctrl+Z 一步回到导入前的模型。',
    'workbench.s2k.hint':
      '只接受 SAP2000 导出的文本 .s2k（单位由 CurrUnits 决定，文档一律换算为 SI 米 / N）。' +
      '工况 / 组合 / 隔板 / 连接单元 / 索 / 腱 / 设计属性本期不导入，导入前会在预览里逐类列出。',
    'workbench.s2k.idle': '选择 .s2k 文件后会先做一次预览。',
    'workbench.s2k.reading': '正在读取 {name}…',
    'workbench.s2k.uploading': '正在上传并解析（35 MB 的模型可能需要数秒）…',
    'workbench.s2k.previewing': '正在解析并生成导入计划…',
    'workbench.s2k.applying': '正在导入并替换模型（可能需要数秒）…',
    'workbench.s2k.preview': '预览',
    'workbench.s2k.confirm': '确认导入（替换当前模型）',
    'workbench.s2k.previewed': '预览完成：确认后会整份替换当前模型（Ctrl+Z 可一步撤销）。',
    'workbench.s2k.preview-first': '请先「预览」确认计数与警告，再确认导入。',
    'workbench.s2k.need-file': '请先选择 .s2k 文件。',
    'workbench.s2k.failed-unknown': '导入请求失败，但服务端没有给出原因。',
    'workbench.s2k.locked':
      '模型已锁定：可以预览，但「确认导入」不可用（导入会整份替换文档）。请先解锁：模型 → 编辑 → 解锁模型。',
    'workbench.s2k.unreadable': '无法读取所选文件（浏览器没有提供 arrayBuffer）。',
    'workbench.s2k.not-s2k': '「{name}」不是 .s2k 文件；请选择 SAP2000 导出的文本 .s2k。',
    'workbench.s2k.empty-file': '「{name}」是空文件。',
    'workbench.s2k.too-large': 'S2K 文件过大：{size}，上限 {max}。',
    'workbench.s2k.file-size': '{name}（{size}）',
    'workbench.s2k.no-dialog': '当前宿主没有对话框能力，无法导入 SAP2000。',
    'workbench.s2k.no-document':
      '还没有打开工作台文档：SAP2000 导入是整份替换当前模型，请先打开一个工作区。',
    'workbench.s2k.solving-disabled': '正在计算：求解期间不能替换模型，请等它结束后再导入。',
    'workbench.s2k.import-success':
      '已导入 SAP2000 模型：{members} 个构件 / {joints} 个节点（整份替换，Ctrl+Z 一步撤销）',
    'workbench.s2k.report.counts':
      '节点 {joints} · 框架 {frames} · 面 {areas} · 材料 {materials} · 框架截面 {frameSections} · ' +
      '面截面 {surfaceSections} · 带支座的节点 {supports} · 荷载样式 {patterns} · 荷载 {loads} · 编组 {groups}',
    'workbench.s2k.report.units': '单位：{units} → 文档 SI（米 / N / Pa）',
    'workbench.s2k.report.bbox': '模型范围：{size} m',
    'workbench.s2k.report.source': '来源：{source}',
    'workbench.s2k.report.tables': '表：共 {total} 张，读取 {used} 张；缺少：{missing}',
    'workbench.s2k.report.none': '无',
    'workbench.s2k.report.warnings': '警告（{count}）',
    'workbench.s2k.report.skipped': '未导入的数据（{count} 类）',
    'workbench.s2k.report.examples': '；示例：{examples}',
    'workbench.s2k.report.notes': '说明',

    // ── DXF 导出（P6.4，ADR-0037）─────────────────────────────────────
    'workbench.file.exportDxf': '导出 DXF',
    'workbench.file.exportS2k': '导出S2K',
    'workbench.file.action.exportS2k': '导出 SAP2000',
    'workbench.file.action.exportDxf': '导出 DXF',
    'workbench.dxfExport.title': '导出 DXF（结构模型 → 二维图纸）',
    'workbench.dxfExport.scope': '导出范围',
    'workbench.dxfExport.scope.all': '全部模型',
    'workbench.dxfExport.scope.selection': '当前选中构件（{count} 根）',
    'workbench.dxfExport.scope-invalid': '导出范围 {scope} 不受支持；可用值：全部模型 / 当前选中。',
    'workbench.dxfExport.selection-empty':
      '当前没有选中构件：请先在模型树 / 视口里选中，再按"当前选中"导出。',
    'workbench.dxfExport.selection-none':
      '当前没有选中构件：范围保持"全部模型"；要按选择导出请先选中构件。',
    'workbench.dxfExport.selected': '已选中 {count} 根构件；连接只在两端都属于所选构件时导出。',
    'workbench.dxfExport.units': '坐标单位',
    'workbench.dxfExport.units-invalid': '坐标单位 {units} 不受支持；可用值：m / mm。',
    'workbench.dxfExport.layerMode': '图层划分',
    'workbench.dxfExport.layerMode.kind': '按构件类型',
    'workbench.dxfExport.layerMode.section': '按截面',
    'workbench.dxfExport.layerMode.group': '按编组',
    'workbench.dxfExport.layer-mode-invalid':
      '图层划分 {mode} 不受支持；可用值：按构件类型 / 按截面 / 按编组。',
    'workbench.dxfExport.include.links': '包含连接',
    'workbench.dxfExport.include.supports': '包含支座（点）',
    'workbench.dxfExport.include.nodes': '包含节点（点）',
    'workbench.dxfExport.hint':
      'DXF 为二维图纸：坐标为 x,y（{unit}），Z 只作为图层标高元数据。面按闭合多段线、' +
      '体块按线框导出；3DFACE / 面网格 / DWG 不在本次范围。',
    'workbench.dxfExport.export': '导出 DXF',
    'workbench.dxfExport.working': '正在导出…',
    'workbench.dxfExport.no-dialog': '当前宿主没有对话框能力，无法导出 DXF。',
    'workbench.dxfExport.failed-unknown': '导出请求失败，但服务端没有给出原因。',
    'workbench.dxfExport.bad-response': '导出响应缺少 bytesBase64 / filename，未下载任何文件。',
    'workbench.dxfExport.no-download': '当前宿主没有提供下载能力，无法保存 DXF。',
    'workbench.dxfExport.download-failed': 'DXF 已生成，但下载失败：{message}',
    'workbench.dxfExport.success': '已导出 {name}：{entities} 个图元、{layers} 个图层{skipped}。',
    'workbench.dxfExport.success-skipped': '，跳过 {count} 项',

    // ── SAP2000 .s2k 导出（P7.18，ADR-0055）────────────────────────────
    'workbench.s2kExport.title': '导出 SAP2000 (.s2k)',
    'workbench.s2kExport.units': '数值单位',
    'workbench.s2kExport.units-invalid': '数值单位 {units} 不受支持；可用值：m / mm。',
    'workbench.s2kExport.hint':
      '导出为 SAP2000 可打开的 .s2k 文本（TABLE 分块）。数值按所选单位写出，文档层仍是 SI（m / N / Pa）。',
    'workbench.s2kExport.excluded':
      '不导出：工况 / 组合、体块、Link / 刚性连接、变截面（taper）、只导荷面；' +
      '全局方向线荷载、支座弹簧 / 沉降 / 局部轴会跳过并计数（对话框下方提示，导出响应里也有明细）。',
    'workbench.s2kExport.locked': '模型已锁定：导出是只读命令，仍可导出。',
    'workbench.s2kExport.export': '导出 .s2k',
    'workbench.s2kExport.working': '正在导出…',
    'workbench.s2kExport.no-dialog': '当前宿主没有对话框能力，无法导出 SAP2000。',
    'workbench.s2kExport.no-document': '还没有打开项目文档：请先打开一个工作区，再导出 SAP2000。',
    'workbench.s2kExport.failed-unknown': '导出请求失败，但服务端没有给出原因。',
    'workbench.s2kExport.bad-response': '导出响应缺少 text / filename，未下载任何文件。',
    'workbench.s2kExport.no-download': '当前宿主没有提供下载能力，无法保存 .s2k。',
    'workbench.s2kExport.download-failed': '.s2k 已生成，但下载失败：{message}',
    'workbench.s2kExport.success': '已导出 {name}：{members} 个构件、{bytes} 字节{skipped}。',
    'workbench.s2kExport.success-skipped': '，跳过 {count} 项',
    'workbench.s2kExport.warnings': '；{count} 条警告',
    'workbench.s2kExport.exported': '已导出 {name}（{bytes} 字节）',

    // ── 文件页（11 条命令） ───────────────────────────────────────────
    'workbench.file.open': '打开',
    'workbench.file.save': '保存',
    'workbench.file.saveAs': '另存为',
    'workbench.file.recent': '最近打开',
    'workbench.file.import': '导入',
    'workbench.file.importLibrary': '库导入',
    'workbench.file.exportResults': '结果 CSV',
    'workbench.file.exportModel': '模型 CSV',
    'workbench.file.drop-unsupported': '拖放的文件不是可打开的结构项目 JSON；请使用「文件 → 打开」。',

    // ── 最近打开（M3） ────────────────────────────────────────────────
    'workbench.recent.title': '最近打开',
    'workbench.recent.hint': '共 {count} 条；点击打开，或移除单条 / 清除失效。',
    'workbench.recent.empty': '还没有最近打开的文件。打开或保存本机文件后会出现在这里。',
    'workbench.recent.invalid': '已失效',
    'workbench.recent.remove': '移除',
    'workbench.recent.clear-invalid': '清除失效',
    'workbench.recent.clear-invalid-count': '清除失效（{count}）',
    'workbench.recent.clear-all': '清空全部',
    'workbench.recent.close': '关闭',
    'workbench.recent.check-failed': '暂时无法校验路径是否失效：{message}',
    'workbench.recent.unsupported': '当前宿主不支持最近打开（缺少 api.fileIO.recent）。',
    'workbench.recent.no-dialog': '当前宿主没有对话框能力，无法显示最近打开。',
    'workbench.recent.open-failed': '打开最近文件失败：{message}',

    // ── 分析页（7 条命令） ────────────────────────────────────────────
    'workbench.analysis.solve': '求解',
    'workbench.analysis.solveCase': '运行选中工况',
    'workbench.analysis.solveCases': '运行分析',
    'workbench.analysis.solveStaged': '逐阶段求解',
    'workbench.analysis.settings': '求解设置',
    'workbench.analysis.modelCheck': '模型检查',
    'workbench.analysis.balanceCheck': '平衡校核',

    // ── 截面分析（框架页「截面」组；纯浏览器侧 M-φ / PM，不做规范验算） ──
    'workbench.section-analysis.command': '截面分析…',
    'workbench.section-analysis.hint': '按材料本构算弯矩-曲率与 PM 相关曲线（参数化，不是规范验算）',
    'workbench.section-analysis.title': '截面分析',
    'workbench.section-analysis.description':
      '选择框架截面、轴力与本构参数，计算弯矩-曲率（M-φ）与 PM 相关曲线。' +
      '结果为材料本构参数下的截面响应，不含规范承载力判定。',
    'workbench.section-analysis.section': '截面',
    'workbench.section-analysis.axial': '轴力 N',
    'workbench.section-analysis.axial-hint': '轴力单位 kN，拉正压负（受压工况填负值）。',
    'workbench.section-analysis.compute': '计算',
    'workbench.section-analysis.close': '关闭',
    'workbench.section-analysis.pending': '点「计算」生成 M-φ 曲线与 PM 相关曲线。',
    'workbench.section-analysis.computing': '正在计算…',
    'workbench.section-analysis.done': '计算完成。',
    'workbench.section-analysis.partial': '部分结果失败，见下方错误。',
    'workbench.section-analysis.failed': '计算失败。',
    'workbench.section-analysis.no-sections': '当前文档还没有框架截面，无法做截面分析。',
    'workbench.section-analysis.no-dialog': '当前宿主没有对话框能力，无法打开截面分析窗口。',
    'workbench.section-analysis.no-section': '请先选择一个框架截面。',
    'workbench.section-analysis.unknown-section': '截面 {id} 不在当前文档中。',
    'workbench.section-analysis.invalid-axial': '轴力必须是有限数（kN，拉正压负）。',
    'workbench.section-analysis.invalid-param': '材料 {material} 的本构参数里有非数值输入。',
    'workbench.section-analysis.missing-material': '缺少材料 {id}',
    'workbench.section-analysis.no-materials': '该截面没有引用任何材料。',
    'workbench.section-analysis.elastic-note': '线弹性本构没有强度参数：M-φ 可用，PM 相关曲线无定义。',
    'workbench.section-analysis.model.steel-plastic': '钢材双线性',
    'workbench.section-analysis.model.concrete-confined': '约束混凝土（Mander 简化）',
    'workbench.section-analysis.model.elastic': '线弹性',
    'workbench.section-analysis.param.fy': '屈服强度 fy',
    'workbench.section-analysis.param.fu': '抗拉极限 fu',
    'workbench.section-analysis.param.eta': '硬化比 η',
    'workbench.section-analysis.param.fc': '抗压强度 fc',
    'workbench.section-analysis.param.eps0': '峰值应变 ε0',
    'workbench.section-analysis.param.ecu': '极限压应变 εcu',
    'workbench.section-analysis.param.residual': '残余强度比 r',
    'workbench.section-analysis.unit-mpa': 'MPa',
    'workbench.section-analysis.curve-title': '弯矩-曲率（M-φ）',
    'workbench.section-analysis.pm-title': 'PM 相关曲线',
    'workbench.section-analysis.chart-x-curvature': '曲率 φ (1/m)',
    'workbench.section-analysis.chart-y-moment': '弯矩 M (kN·m)',
    'workbench.section-analysis.legend-yield': '屈服点',
    'workbench.section-analysis.legend-ultimate': '极限点',
    'workbench.section-analysis.chart-x-axial': '轴力 N (kN)',
    'workbench.section-analysis.chart-empty': '没有可画的点：请重新计算或检查截面。',
    'workbench.section-analysis.chart-degenerate': '点的取值范围退化（全部曲率或弯矩相同），无法成图。',
    'workbench.section-analysis.chart-summary': 'M-φ 曲线：峰值弯矩 {peak} kN·m，最大曲率 {curvature} 1/m',
    'workbench.section-analysis.pm-summary': 'PM 相关曲线：{count} 个点',
    'workbench.section-analysis.column-angle': '方向角',
    'workbench.section-analysis.column-axial': '轴力 N (kN)',
    'workbench.section-analysis.column-moment': '弯矩 M (kN·m)',
    'workbench.section-analysis.column-curvature': '曲率 φ (1/m)',
    'workbench.section-analysis.column-state': '状态',
    'workbench.section-analysis.state.elastic': '弹性',
    'workbench.section-analysis.state.cracked': '开裂',
    'workbench.section-analysis.state.yielding': '屈服',
    'workbench.section-analysis.state.ultimate': '极限',
    'workbench.section-analysis.summary-fibers': '纤维 {count} 根',
    'workbench.section-analysis.summary-peak': '峰值 M {moment} kN·m（φ {curvature}）',
    'workbench.section-analysis.summary-yield': '屈服 M {moment} kN·m',
    'workbench.section-analysis.summary-ultimate': '极限曲率 {curvature} 1/m',
    'workbench.section-analysis.summary-axial-range': '轴压上界 {compression} kN / 轴拉上界 {tension} kN',
    'workbench.section-analysis.geometry': 'A {area} m² · Iv {iv} m⁴ · Iw {iw} m⁴',
    'workbench.section-analysis.engine-missing':
      '截面分析引擎不可用：请先 pnpm run build 生成 bio-struct-analysis 构建产物并重启演示服务。',
    'workbench.section-analysis.curve-failed': 'M-φ 计算失败：{message}',
    'workbench.section-analysis.pm-failed': 'PM 相关曲线计算失败：{message}',
    'workbench.section-analysis.open-failed': '截面分析窗口打不开：{message}',

    // ── 定义页库入口 ──────────────────────────────────────────────────
    'workbench.library.material': '材料库',

    // ── 荷载命令（定义页：样式；荷载页：删除）与组合生成入口 ─────────
    'workbench.load.style': '荷载样式',
    'workbench.load.generate': '生成组合',
    'workbench.load.edit': '编辑荷载…',
    'workbench.load.remove': '删除荷载',

    // ── 对话框底部（平台 dialog.* 之外的补充） ─────────────────────────
    'workbench.dialog.saving': '保存中…',
    'workbench.dialog.submitting': '提交中…',
    'workbench.dialog.confirm-title': '请确认',
    'workbench.load.generate-prompt-title': '生成荷载组合',
    'workbench.load.generate-prompt-label': '组合生成器',
    'workbench.dialog.no-confirm': '宿主没有提供确认对话框（api.ui.confirm），本次操作已取消。',
    'workbench.dialog.no-confirm-close': '宿主没有提供确认对话框（api.ui.confirm），已直接关闭；未应用的修改会丢失。',
    'workbench.dialog.generate': '生成',
    'workbench.section.preview-title': '截面形状预览',
    'workbench.section.preview-placeholder': '参数不全，暂不预览',
    'workbench.section.part.lower-flange': '（下翼缘 {width}×{thickness}）',
    'workbench.section.part.rect': '矩形',
    'workbench.section.part.circle': '圆',
    'workbench.section.part.circle-tube': '圆管',
    'workbench.section.part.rect-tube': '方管',
    'workbench.section.part.box': '箱形',
    'workbench.section.part.tee': 'T 形',
    'workbench.section.part.channel': '槽钢',
    'workbench.section.part.angle': '角钢',
    'workbench.section.part.zed': 'Z 形',
    'workbench.section.part.general': '通用截面 A={area} m²',
    'workbench.section.part.rebar-layer': '{count}Φ{diameter} 钢筋层',
    'workbench.section.part.unknown-shape': '形状 {shape}',
    'workbench.section.part.solid': '体块',
    'workbench.section.part.cable-area': '索 A={area}',
    'workbench.section.part.cable-area-with-material': '索 A={area} · {material}',
    'workbench.section.composite-type': '组合',
    'workbench.section.role.concrete': '混凝土',
    'workbench.section.role.tube': '钢管',
    'workbench.section.role.steel': '型钢',
    'workbench.section.role.rebar': '钢筋',
    'workbench.label.not-in-document': '#{id}（不在文档中）',
    'workbench.properties.composite.code': '规范 {code}',
    'workbench.properties.composite.confinement': '约束 {value}',
    'workbench.properties.composite.slip': '滑移 {value}',
    'workbench.selected-results.spectrum.modes': '模态 {count} 阶',
    'workbench.selected-results.spectrum.target': '（目标 {value}）',
    'workbench.selected-results.spectrum.mass-ratio': '质量参与 {ratios}{target}',
    'workbench.selected-results.spectrum.period': '周期 {min}–{max} s',
    'workbench.selected-results.spectrum.directional': '方向系数 {factors}',
    'workbench.selection.empty': '未选中任何对象',
    'workbench.selection.member-item': '构件#{id}',
    'workbench.selection.node-item': '节点#{id}',
    'workbench.selection.members-count': '{count} 个构件',
    'workbench.selection.nodes-count': '{count} 个节点',
    'workbench.selection.summary': '已选中 {parts}',
    'workbench.stage.unknown-kind': '未知种类',
    'workbench.stage.unnamed': '未命名阶段 {index}',
    'workbench.tab.member-design': '构件设计',
    'workbench.define.missing.definitions':
      '当前宿主没有提供定义编辑接口（缺 /api/struct/definitions），请在宿主桥接定义命令。',
    'workbench.define.missing.time-function':
      '当前宿主没有提供时程函数编辑接口（缺 /api/struct/definitions/time-function），请在宿主桥接该端点。',
    'workbench.define.missing.mass-source':
      '当前宿主没有提供质量源编辑接口（缺 /api/struct/definitions/mass-source），请在宿主桥接该端点。',
    'workbench.define.missing.response-spectrum':
      '当前宿主没有提供反应谱库编辑接口（缺 /api/struct/definitions/response-spectrum），请在宿主桥接该端点。',
    'workbench.define.missing.link-property':
      '当前宿主没有提供连接属性编辑接口（缺 /api/struct/definitions/link-property），请在宿主桥接 saveLinkProperty。',
    'workbench.define.missing.solid-section':
      '当前宿主没有提供体块截面编辑接口（缺 /api/struct/definitions/solid-section），请在宿主桥接 saveSolidSection。',
    'workbench.define.missing.case':
      '当前宿主没有提供工况编辑接口（缺 /api/struct/load-cases），请在宿主桥接该端点。',
    'workbench.define.missing.combination':
      '当前宿主没有提供组合编辑接口（缺 /api/struct/load-combinations），请在宿主桥接该端点。',
    'workbench.define.missing.loads':
      '当前宿主没有提供荷载编辑接口（缺 /api/struct/loads 或 /api/struct/patterns），请在宿主桥接荷载命令。',
    'workbench.dialog.open-failed.material': '材料定义窗口打不开：{message}',
    'workbench.dialog.open-failed.time-function': '时程函数窗口打不开：{message}',
    'workbench.dialog.open-failed.mass-source': '质量源窗口打不开：{message}',
    'workbench.dialog.open-failed.response-spectrum': '反应谱库窗口打不开：{message}',
    'workbench.dialog.open-failed.link-property': '连接属性定义窗口打不开：{message}',
    'workbench.dialog.open-failed.frame-section': '框架截面定义窗口打不开：{message}',
    'workbench.dialog.open-failed.surface-section': '面截面定义窗口打不开：{message}',
    'workbench.dialog.open-failed.cable-section': '索截面定义窗口打不开：{message}',
    'workbench.dialog.open-failed.solid-section': '体块截面定义窗口打不开：{message}',
    'workbench.dialog.open-failed.case': '工况定义窗口打不开：{message}',
    'workbench.dialog.open-failed.combination': '组合定义窗口打不开：{message}',
    'workbench.dialog.open-failed.load': '荷载编辑窗口打不开：{message}',
    'workbench.warn.services-missing':
      '宿主没有 api.services（旧宿主）：结构选择服务 bio.selection.v1 未发布；面板与选择仍可使用，AI 助手读不到结构当前选择。',
    'workbench.warn.selection-service-publish-failed': '结构选择服务 {id} 发布失败：{message}',
    'workbench.warn.no-source':
      '结构工作台：未连接数据源，面板只显示等待提示。请宿主桥接 ctx.structAnalysis 与 struct/* 事件。',
    'workbench.warn.no-source-status': '结构工作台：未连接数据源',
    'workbench.warn.source-invalid': '结构工作台数据源不可用：{message}',
    'workbench.warn.tab-register-failed': '注册「构件设计」页签失败：{message}',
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
    'workbench.selected-members': "构件",
    'workbench.results-table': "结果表",
    'workbench.loads': "荷载表",
    'workbench.checks': "校验问题",
    'workbench.messages': "消息",
    'workbench.error': "错误",
    'workbench.warning': "警告",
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
    'workbench.line-load': "框架荷载",
    'workbench.area-load': "面荷载",
    'workbench.temperature-load': "温度荷载",
    'workbench.tables.solid-stress-skipped': '未恢复',
    'workbench.tables.solid-stress-skipped-note': 'hex8-tl 没有应力恢复（原因见 solidStressesSkipped），不是应力为零。',
    'workbench.face-pressure-load': "实体面压力",
    'workbench.strain-load': "应变荷载",
    'workbench.displacement-load': "强制节点位移",
    'workbench.pattern': "样式",
    'workbench.target': "目标",
    'workbench.component': "分量",
    'workbench.value': "数值",
    'workbench.actions': "操作",
    'workbench.delete': "删除",
    'workbench.no-loads-yet': "还没有荷载",
    'workbench.table': "表格",
    'workbench.frame': "框架",
    'workbench.surface': "面",
    'workbench.solid': "体块",
    'workbench.surfaceBehavior': "面行为",
    'workbench.surfaceBehavior.shell': "壳",
    'workbench.surfaceBehavior.plate': "板",
    'workbench.surfaceBehavior.membrane': "膜",
    'workbench.surfaceBehavior.tension-membrane': "张拉膜（只拉）",
    'workbench.surfaceBehavior.none': "只导荷",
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
    'workbench.frequent': "频遇组合",
    'workbench.quasi-permanent': "准永久组合",
    'workbench.accidental': "偶然组合",
    'workbench.local-u': "局部 u",
    'workbench.local-v': "局部 v",
    'workbench.local-w': "局部 w",
    'workbench.global-x': "整体 X",
    'workbench.global-y': "整体 Y",
    'workbench.global-z': "整体 Z",
    'workbench.gravity': "重力（-Z）",
    'workbench.unknown': "未知",
    'workbench.unspecified': "未指定",

    // ── 连接（Link）：模型树 / 属性面板 ─────────────────────────────
    'workbench.link.label': "连接 #{id}",
    'workbench.link.detail': "{summary} · {first} ↔ {second}",
    'workbench.link.id': "编号",
    'workbench.link.name': "名称",
    'workbench.link.endpoint1': "端点 1",
    'workbench.link.endpoint2': "端点 2",
    'workbench.link.delete': "删除",
    'workbench.link.delete-title': "删除连接 #{id}（Ctrl+Z 撤销）",
    'workbench.link.delete-confirm': "确定删除连接 #{id}？删除后可用 Ctrl+Z 撤销。",
    'workbench.link.edit-unavailable': "当前没有连接编辑器（bio-plugin-struct 未装配），无法打开连接编辑对话框。",
    'workbench.link.delete-unavailable': "当前没有连接编辑器（bio-plugin-struct 未装配），无法删除连接。",
    'workbench.link.missing': "选中的连接 #{id} 不在当前文档中（可能已被删除），请重新选择。",
    'workbench.link.beta': "β",
    'workbench.link.link-axes': "显式局部轴",
    'workbench.link.link-axes-x': "x 轴",
    'workbench.link.link-axes-y': "y 轴",
    'workbench.link.link-ground': "落地",
    'workbench.link.ground-yes': "是（1 节点，j 端接地）",
    'workbench.link.ground-label': "接地（j 端）",
    'workbench.link.property': "连接属性",
    'workbench.link.property-missing': "属性 #{id}（不在文档中）",
    'workbench.link.property-unset': "未设置（请在连接编辑中选择连接属性）",

    // ── Link 属性库（v10 / ADR-0100）显示 ─────────────────────────
    'workbench.link.property.type': "类型",
    'workbench.link.property.name': "属性名称",
    'workbench.link.property.id': "属性编号",
    'workbench.link.property.mass': "质量",
    'workbench.link.property.weight': "自重",
    'workbench.link.property.rot-inertia': "转动惯量",
    'workbench.link.property.def-length': "参考长度",
    'workbench.link.property.def-area': "参考面积",
    'workbench.link.property.p-delta': "P-Delta 参数",
    'workbench.link.property.coupled-stiffness': "耦合刚度矩阵",
    'workbench.link.property.coupled-damping': "耦合阻尼矩阵",
    'workbench.link.property.frequency-dependent': "频变属性",
    'workbench.link.property.matrix-zero': "6×6 矩阵全 0",
    'workbench.link.property.fixed': "固结",
    'workbench.link.property.nonlinear': "非线性",
    'workbench.link.property.type.linear': "线性",
    'workbench.link.property.type.coupled-linear': "耦合线性",
    'workbench.link.property.type.multi-linear-elastic': "多线性弹性",
    'workbench.link.property.type.multi-linear-plastic': "多线性塑性",
    'workbench.link.property.type.gap': "间隙",
    'workbench.link.property.type.hook': "钩",
    'workbench.link.property.type.damper': "黏滞阻尼器",
    'workbench.link.property.type.plastic-wen': "塑性（Wen）",
    'workbench.link.property.type.rubber-isolator': "橡胶隔震器",
    'workbench.link.property.type.high-damping-rubber-isolator': "高阻尼橡胶隔震器",
    'workbench.link.property.type.friction-isolator': "摩擦摆隔震器",
    'workbench.link.property.type.tc-friction-isolator': "抗拉摩擦摆隔震器",
    'workbench.link.property.hysteresis.kinematic': "随动强化",
    'workbench.link.property.hysteresis.takeda': "武田模型",
    'workbench.link.property.hysteresis.pivot': "枢轴模型",

    // ── Link 属性库对话框 / 命令 ───────────────────────────────
    'workbench.define.link-property': "属性库",
    'workbench.group.link-property': "连接属性",
    'workbench.link-property.dialog-title': "定义连接属性",
    'workbench.link-property.list-title': "连接属性库",
    'workbench.link-property.new': "+ 新建",
    'workbench.link-property.empty': "还没有连接属性；点「新建」创建第一条。",
    'workbench.link-property.name': "名称",
    'workbench.link-property.name-placeholder': "例如：隔震垫 Z 向",
    'workbench.link-property.type': "类型",
    'workbench.link-property.select-placeholder': "（不指定）",
    'workbench.link-property.directions-title': "方向属性（6 个局部自由度）",
    'workbench.link-property.direction-enabled': "启用方向",
    'workbench.link-property.effective-stiffness': "有效刚度 ke",
    'workbench.link-property.effective-damping': "有效阻尼 ce",
    'workbench.link-property.matrix-help': "6×6 对称矩阵（行主序 36 个数，可用空格 / 换行 / 逗号分隔）。",
    'workbench.link-property.frequency-help': "频变属性 JSON（steady-state 使用）；留空 = 不定义。",
    'workbench.link-property.advanced': "高级参数",
    'workbench.link-property.no-source':
      "当前宿主没有提供连接属性编辑接口（缺 /api/struct/definitions/link-property），请先在宿主桥接 saveLinkProperty。",
    'workbench.link-property.load-failed': "读取连接属性失败：{message}",
    'workbench.link-property.save-failed': "保存连接属性失败。",
    'workbench.link-property.delete-failed': "删除连接属性失败。",
    'workbench.link-property.saved': "已保存连接属性「{name}」（#{id}）",
    'workbench.link-property.deleted': "已删除连接属性「{name}」",
    'workbench.link-property.delete-confirm': "确定删除连接属性「{name}」？",
    'workbench.link-property.delete-title': "删除连接属性",
    'workbench.link-property.delete-detail': "被构件引用的属性不能删除；请先改掉引用。",
    'workbench.link-property.delete-confirm-label': "删除",
    'workbench.link-property.discard-confirm': "修改尚未应用，确定放弃？",
    'workbench.link-property.discard-title': "未应用的修改",
    'workbench.link-property.discard-detail': "放弃会丢弃本次编辑；已经保存的内容不受影响。",
    'workbench.link-property.discard-confirm-label': "放弃修改",

    // ── 模型树（左栏） ────────────────────────────────────────────────
    'workbench.tree.title': '模型',
    'workbench.tree.expand-all': '全部展开',
    'workbench.tree.collapse-all': '全部折叠',
    'workbench.tree.expand-all-title': '展开全部分组（含施工阶段等动态分组）',
    'workbench.tree.collapse-all-title': '折叠全部分组，只保留组头与计数',
    'workbench.tree.actions-empty': '模型树里没有分组，无法展开或折叠',
    'workbench.tree.panel': '模型树',
    'workbench.tree.nodes': '节点',
    'workbench.tree.members': '框架',
    'workbench.tree.slabs': '面',
    'workbench.tree.solids': '体块',
    'workbench.tree.cables': '索',
    'workbench.cable': '索',
    'workbench.tree.supports': '支座',
    'workbench.tree.constraints': '约束',
    'workbench.tree.prestress': '预应力 / 索',
    'workbench.tree.loads': '荷载',
    'workbench.tree.stages': '施工阶段',
    'workbench.tree.patterns': '样式',
    'workbench.tree.combinations': '组合',
    'workbench.tree.no-document': '尚未打开项目文档。',
    'workbench.tree.unnamed': '未命名',
    'workbench.tree.empty-nodes': '文档里没有可显示的节点（构件缺少有效控制点）。',
    'workbench.tree.empty-members': '文档里没有框架构件。',
    'workbench.tree.empty-members-stage': '当前阶段没有活动的框架构件。',
    'workbench.tree.empty-slabs': '文档里没有面构件。',
    'workbench.tree.empty-solids': '文档里没有体块。',
    'workbench.tree.empty-cables': '文档里没有索构件。',
    'workbench.tree.surface-element': '{type} · {count} 点',
    'workbench.tree.surface-corners-invalid': '{count} 个角点（面只接受 3 或 4 个）',
    'workbench.tree.solid-element': '{type} · {count} 顶点',
    'workbench.tree.solid-vertices-invalid': '顶点数 {count}（应为 4 或 8）',
    'workbench.tree.empty-slabs-stage': '当前阶段没有活动的面构件。',
    'workbench.tree.empty-supports': '文档里没有带支座的节点。',
    'workbench.tree.empty-constraints': '没有刚性楼面假定，也没有两节点连接（按柔性楼面计算）。',
    'workbench.tree.empty-prestress': '当前文档没有预应力样式。',
    'workbench.tree.empty-stages': '文档没有定义施工阶段（按一次成型分析）。',
    'workbench.tree.empty-everything': '文档里没有构件或节点。',
    'workbench.tree.empty-patterns': '没有荷载样式。',
    'workbench.tree.empty-cases': '没有荷载工况。',
    'workbench.tree.empty-combinations': '没有荷载组合。',
    'workbench.tree.stage-all': '一次成型（全部构件）',
    'workbench.tree.no-stages': '文档没有定义施工阶段',
    'workbench.tree.stage-participate': '当前 {count} 根构件都参与',
    'workbench.tree.stage-label': '阶段 {index} · {name}',
    'workbench.tree.stage-activates': '{count} 根新增构件',
    'workbench.tree.stage-group-problem': '{count} 根新增构件（{problems} 项编组无法展开）',
    'workbench.tree.stage-count': '{count} 个阶段',
    'workbench.tree.stage-active': '{active} / {total} 激活',
    'workbench.tree.rigid-diaphragm': '刚性楼面假定',
    'workbench.tree.load-only-shell': '只导荷',
    'workbench.tree.prestress-detail': '预应力样式（当前内核没有索单元，按样式编辑荷载）',
    'workbench.tree.pattern-label': '样式 #{id} · {name}',
    'workbench.tree.entity-label': '{kind} #{id} · {name}',
    'workbench.tree.summary-selection': '已选 {members} 根构件',
    'workbench.tree.summary-selection-nodes': ' / {count} 个节点',
    'workbench.tree.support-target-missing': '节点定位缺失（不在任何构件端部）',
    'workbench.tree.node-support-badge': '支座',
    'workbench.tree.node-csys-badge': '局部坐标系',
    'workbench.tree.support-target': '构件 #{member} {end} 端',
    'workbench.tree.isolated-node': '孤立节点 #{index}',
    'workbench.tree.isolated-badge': '孤立',
    'workbench.isolated.delete': '删除',
    'workbench.isolated.delete-title': '删除孤立节点 #{id}（Ctrl+Z 撤销）',
    'workbench.isolated.delete-confirm': '确定删除孤立节点 #{id}？删除后可用 Ctrl+Z 撤销。',
    'workbench.isolated.delete-unavailable': '当前没有结构视口（bio-plugin-struct 未装配），无法删除孤立节点。',
    'workbench.tree.support-with-springs': '{preset}（弹簧 {springs}）',
    'workbench.tree.support-with-dofs': '{preset}（{dofs}）',
    'workbench.tree.support-dofs': '固定 {dofs}',
    'workbench.tree.support-spring-dofs': '弹簧 {dofs}',
    'workbench.tree.support-with-dof-count': '{preset} {fixed}/6',
    'workbench.tree.support-spring-count': '+弹{count}',
    'workbench.tree.more': '显示更多（还有 {count} 个）…',
    'workbench.tree.stage-banner': '当前阶段：阶段 {index} · {name}',
    'workbench.tree.stage-banner-detail': '（{active} / {total} 构件）',
    'workbench.tree.show-all-stages': '显示全部',
    'workbench.tree.no-groups': '文档里没有分组。',
    'workbench.tree.extra-groups': '文档里另有 {count} 个分组（{kinds}）。通用树只列容器本身；成员归属与种类语义由声明该种类的特化解释。',
    'workbench.tree.stage-problem': '当前阶段 #{id} 不在当前文档中，已显示全部构件。',
    // ── 截面 / 材料（只读定义组） ────────────────────────────────────
    'workbench.tree.sections': '截面',
    'workbench.tree.frame-sections': '框架截面',
    'workbench.tree.surface-sections': '面截面',
    'workbench.tree.solid-sections': '体块截面',
    'workbench.tree.cable-sections': '索截面',
    'workbench.tree.empty-cable-sections': '文档里没有索截面。',
    'workbench.tree.empty-cable-sections-hint': '新建索截面',
    'workbench.tree.empty-solid-sections': '还没有体块截面',
    'workbench.tree.empty-solid-sections-hint': '在「体块 → 体块截面…」里新建（只有材料引用）',
    'workbench.tree.materials': '材料',
    'workbench.tree.empty-sections': '还没有定义截面',
    'workbench.tree.empty-frame-sections': '还没有框架截面',
    'workbench.tree.empty-surface-sections': '还没有面截面',
    'workbench.tree.empty-materials': '还没有定义材料',
    'workbench.tree.empty-sections-hint': '在「框架 → 框架截面…」或「面 → 面截面…」里新建',
    'workbench.tree.empty-frame-sections-hint': '在「框架 → 框架截面…」里新建',
    'workbench.tree.empty-surface-sections-hint': '在「面 → 面截面…」里新建',
    'workbench.tree.empty-materials-hint': '在「定义 → 材料…」里新建',
    'workbench.tree.definition-usage': '被 {count} 次引用',
    'workbench.tree.definition-unused': '未被引用',
    'workbench.tree.definition-title': '{label} · {usage}：{members}{more}',
    'workbench.tree.definition-title-empty': '{label} · {usage}',
    'workbench.tree.definition-member-separator': '、',
    'workbench.tree.definition-more': '等 {count} 根',
    'workbench.tree.unused-section-notice': '该截面没有被任何构件引用',
    'workbench.tree.unused-material-notice': '该材料没有被任何构件引用',
    'workbench.tree.open-definition-failed': '定义对话框打不开：{message}',

    // ── 模型树：支座预设（属性面板与树共用） ─────────────────────────
    // 分组种类不在这里登记：通用层不认识具体种类（楼层/跨/节间/阵列等由特化声明），
    // 属性面板原样显示 `kind`，需要本地化名称时由声明该种类的特化自己提供。
    'workbench.support.fixed': '固接',
    'workbench.support.pinned': '铰接',
    'workbench.support.roller': '滚动',
    'workbench.support.spring': '弹簧',
    'workbench.support.one-way': '单向',
    'workbench.support.custom': '自定义',

    // ── 属性面板（右栏） ──────────────────────────────────────────────
    'workbench.properties.title': '属性',
    'workbench.properties.panel': '属性',
    'workbench.properties.readonly-hint': '当前选中实体的只读字段',
    // ── 顶部三分类标签（P165）──────────────────────────────────────
    'workbench.properties.tabs-label': '属性分类',
    'workbench.properties.tab.geometry': '几何',
    'workbench.properties.tab.physical': '物理',
    'workbench.properties.tab.loads': '荷载',
    'workbench.properties.block.geometry-empty': '没有可显示的几何属性',
    'workbench.properties.block.physical-empty': '没有可显示的物理属性',
    'workbench.properties.loads.empty': '当前选择没有可显示的荷载',
    'workbench.properties.loads.hint': '荷载在「荷载」页编辑；这里只读显示作用于当前选择的荷载。',
    'workbench.properties.loads.cases': '工况：{cases}',
    'workbench.properties.loads.more': '还有 {count} 条未显示',
    'workbench.properties.loads.member': '构件 #{id}',
    'workbench.properties.loads.transfer': '导荷 {value}',
    'workbench.properties.loads.face-pressure': '面 {face} · q {q}',
    'workbench.properties.loads.temperature': '均匀 ΔT {value}',
    'workbench.properties.loads.temperature-gradient': '梯度 {value}',
    'workbench.properties.loads.temperature-alpha': 'α {value} 1/K',
    'workbench.properties.loads.strain': 'ε0 {value}',
    'workbench.properties.loads.strain-surface': 'εx {ex} · εy {ey} · γxy {gxy}',
    'workbench.properties.loads.pattern-label': '样式 #{id}',
    'workbench.properties.loads.default-pattern': '未指定样式',
    // ── P330：检查器内联编辑（β / 偏心 / 面行为）与荷载表「编辑」──────
    'workbench.properties.loads.edit': '编辑',
    'workbench.properties.loads.edit-title': '打开荷载编辑器修改这一条（一条编辑一条撤销）',
    'workbench.properties.loads.edit-failed': '荷载编辑器打不开：{message}',
    'workbench.properties.offsets.title': '端部偏心（局部坐标）',
    'workbench.properties.offsets.end.i': 'i 端',
    'workbench.properties.offsets.end.j': 'j 端',
    'workbench.properties.offsets.axis-x': 'u 沿轴',
    'workbench.properties.offsets.axis-y': 'v 竖向',
    'workbench.properties.offsets.axis-z': 'w 横向',
    'workbench.properties.inspector.save-failed': '保存失败，但服务端没有给出可读原因。',
    'workbench.properties.table.field': '属性',
    'workbench.properties.table.value': '值',
    'workbench.properties.multi-value': '多种',
    'workbench.properties.multi-empty': '所选实体没有共同的属性项',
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
    'workbench.properties.multi-summary-hint': '。已超过 {limit} 个对象的精确交集上限，跳过逐实体属性交集，仅显示汇总统计',
    'workbench.properties.summary.selected': '选中对象',
    'workbench.properties.summary.selected-value': '共 {count} 个（文档中 {found} 个）',
    'workbench.properties.summary.nodes': '节点',
    'workbench.properties.summary.frames': '框架',
    'workbench.properties.summary.surfaces': '面',
    'workbench.properties.summary.solids': '体块',
    'workbench.properties.summary.cables': '索',
    'workbench.properties.summary.links': '连接',
    'workbench.properties.summary.other': '其他',
    'workbench.properties.summary.distributed': '多种（{count} 种）：{items}',
    'workbench.properties.connected-members': '构件列表',
    'workbench.properties.member-item': '#{id} {kind}',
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
    // ── 构件 β / 端部偏心：局部坐标行内编辑 ─────────────────────────
    // β / mm / ° / i / j 是符号，不翻译。
    'workbench.properties.orientation.beta-hint': '绕构件自身轴转角（度；右手定则，正方向 i→j）',
    'workbench.properties.orientation.current-value': '文档中的当前值（只读）；右侧输入框是待保存的新值',
    'workbench.properties.orientation.axis-x': '沿轴 u（i→j）',
    'workbench.properties.orientation.axis-y': '截面竖向 v',
    'workbench.properties.orientation.axis-z': '截面横向 w',
    'workbench.properties.orientation.axes-hint': '局部：u 沿轴 · v 竖向 · w 横向',
    'workbench.properties.orientation.global-preview': '全局：X {x} / Y {y} / Z {z} m',
    'workbench.properties.orientation.save': '保存',
    'workbench.properties.orientation.invalid-beta': 'β 必须是度数（有限数值）；空值不会当作 0。',
    'workbench.properties.orientation.invalid-offset': '偏心 {end} 端 {axis} 必须是有限数值（mm）；空值不会当作 0。',
    'workbench.properties.orientation.nonlinear-beta': '当前为几何非线性分析（或弧长法）：β ≠ 0 会派生 Ivw ≠ 0，共旋单元不支持。请改用线性分析，或把 β 取 0。',
    'workbench.properties.orientation.nonlinear-offsets': '当前为几何非线性分析（或弧长法）：共旋单元不支持端部刚臂偏移。请在偏移点建节点，或改用线性分析。',
    'workbench.properties.orientation.nonlinear-warning': '几何非线性（或弧长法）下 β / 偏心不可用：共旋单元不支持 Ivw 耦合与端部刚臂；保存会被阻止。',
    'workbench.properties.orientation.unchanged': '没有改动。',
    'workbench.properties.orientation.saved': '已保存。',
    'workbench.properties.orientation.no-fetch': '当前环境没有 fetch，无法保存构件 β / 偏心。',
    'workbench.properties.orientation.network-error': '保存失败（网络错误）：{message}',
    'workbench.properties.orientation.http-error': '保存被拒绝（HTTP {status}），但服务端没有给出可读原因。',
    'workbench.properties.orientation.unavailable': '构件几何异常，算不出局部系：请先修正端点坐标。',
    'workbench.properties.orientation.reinterpreted': '构件几何或 β 已变化：偏心按当前局部轴重新解释（文档里的全局偏移未变）。',
    // ── 构件级细分段数（属性面板数字输入）─────────────────────────────
    'workbench.properties.segments': '细分段数',
    'workbench.properties.segments.unit': '{count} 段',
    'workbench.properties.segments.hint':
      '沿杆长等分 N 段（1 = 不细分，1–64）。中间节点与单元随之增加；端部释放 / 偏心只落首末段，中间段刚接且无偏心。',
    'workbench.properties.segments.invalid': '细分段数必须是 1–64 的整数（小数 / 负数 / 空值都不行）。',
    'workbench.properties.segments.taper':
      '该构件是变截面：变截面已按桩号自动分段，本期不支持再叠加细分段数。请先删除 taper。',
    'workbench.properties.segments.saved': '已保存。',
    // ── 变截面（属性面板几何页只读回显）───────────────────────────────
    'workbench.properties.taper': '变截面',
    'workbench.properties.taper.value':
      'i {iName} → j {jName} · {kind} · {segments} 段/区间',
    'workbench.properties.segments.unchanged': '没有改动。',
    'workbench.properties.segments.multi-different': '多个值',
    'workbench.properties.segments.multi-hint': '多选时只显示公共值，不在多选状态下编辑细分段数。',
    'workbench.properties.segments.no-fetch': '当前环境没有 fetch，无法保存细分段数。',
    'workbench.properties.segments.network-error': '保存失败（网络错误）：{message}',
    'workbench.properties.segments.http-error': '保存被拒绝（HTTP {status}），但服务端没有给出可读原因。',
    // ── 端部释放（属性面板复选框组 + 模型树"铰"标记）─────────────────
    'workbench.properties.releases.title': '端部释放',
    'workbench.properties.releases.hint':
      '勾选 = 该端不传递该分量内力（端力 0）。两端同名平动 / 扭矩 → 机构；rv / rw 两端释放是标准铰。全部取消 = 刚接。',
    'workbench.properties.releases.end-i': 'i 端',
    'workbench.properties.releases.end-j': 'j 端',
    'workbench.properties.releases.dof.du': 'du（N）',
    'workbench.properties.releases.dof.dv': 'dv（Vv）',
    'workbench.properties.releases.dof.dw': 'dw（Vw）',
    'workbench.properties.releases.dof.ru': 'ru（T）',
    'workbench.properties.releases.dof.rv': 'rv（Mv）',
    'workbench.properties.releases.dof.rw': 'rw（Mw）',
    'workbench.properties.releases.mechanism-tip': '两端同时释放会成为机构；请只释放一端',
    'workbench.properties.releases.multi-note':
      '多选：勾选 / 取消会应用到全部所选杆件；部分选中的分量显示为半选（indeterminate）。',
    'workbench.properties.releases.saved': '端部释放已保存。',
    // 多选批量改释放：N 个请求合并成**一步**历史（撤销一次全部回退）
    'workbench.properties.releases.history-many': '修改 {count} 根构件的端部释放',
    'workbench.properties.releases.no-fetch': '当前环境没有 fetch，无法保存构件端部释放。',
    'workbench.properties.releases.network-error': '保存端部释放失败（网络错误）：{message}',
    'workbench.properties.releases.http-error': '保存端部释放被拒绝（HTTP {status}），但服务端没有给出可读原因。',
    'workbench.tree.released': '铰',
    // ── 面行为（surface.behavior）编辑：属性面板下拉 ─────────────────
    'workbench.properties.surfaceBehavior.triangle':
      '这是**三角面**（3 个角点）：壳派生 shell3、板派生 plate3、膜派生 membrane3；' +
      '非线性静力 / 弧长时板 / 膜用共旋三角版（plate3-corotational / membrane3-corotational）。' +
      '倾斜面允许——内核按面法向自动生成结点局部基（结果里显示「倾斜面自动局部基」）。' +
      '纯板只接受法向压力与温度梯度、纯膜只接受面内牵引与均匀升温，共旋三角版不支持温度。' +
      '只导荷（none）不派生单元，按三角形形心划分 / 单向条带把荷载传给周边框架或角点；' +
      '张拉膜（tension-membrane）只支持四角面，三角面不提供。',
    'workbench.properties.surfaceGeometry.title': '几何（只读）',
    'workbench.properties.surfaceGeometry.shape': '三角面 · {count} 个角点',
    'workbench.properties.surfaceGeometry.shape-triangle': '三角面 · {count} 个角点',
    'workbench.properties.surfaceGeometry.shape-quad': '四角面 · {count} 个角点',
    'workbench.properties.surfaceGeometry.area': '面积：{area} m²',
    'workbench.properties.surfaceGeometry.normal': '法向：({normal})',
    'workbench.properties.surfaceGeometry.readonly':
      '三角面的几何来自图纸三角化（3DFACE / HATCH 单环 / 闭合多段线的耳切）：' +
      '要改轮廓请回 CAD 改后重导；面网格编辑器（拖点 / 细分）归 P6.3。',
    'workbench.properties.surfaceBehavior.title': '面行为',
    'workbench.properties.surfaceBehavior.hint':
      '决定这个面派生什么：壳派生 shell4（三角面派生 shell3）；板派生 plate4 / plate3（纯弯曲，非线性时用共旋 plate4-corotational / plate3-corotational）；膜派生 membrane4 / membrane3（纯面内，非线性时用共旋 membrane4-corotational / membrane3-corotational）；只导荷不派生单元、只把面荷载传给周边框架。' +
      '板 / 膜支持倾斜面（内核按面法向自动生成结点局部基，无需输入；三角面同样适用）；线性 / 模态用线性版，非线性静力 / 弧长用共旋版；屈曲 / 时程 / 施工阶段不支持。' +
      '三角面允许壳 / 板 / 膜 / 只导荷；张拉膜仍只支持四角面。',
    'workbench.properties.surfaceBehavior.save': '应用',
    'workbench.properties.surfaceBehavior.saved': '已保存面行为：{behavior}。',
    'workbench.properties.surfaceBehavior.unchanged': '与当前文档一致，没有改动。',
    'workbench.properties.surfaceBehavior.invalid':
      '面行为只能是壳 / 板 / 膜 / 张拉膜（只拉）/ 只导荷。',
    'workbench.properties.surfaceBehavior.no-fetch': '当前环境没有 fetch，无法保存面行为。',
    'workbench.properties.surfaceBehavior.http-error': '保存面行为失败（HTTP {status}），服务端没有给出可读原因。',
    'workbench.properties.surfaceBehavior.network-error': '保存面行为失败（网络错误）：{message}',
    'workbench.properties.surfaceBehavior.shell':
      '壳（shell）：派生 shell4（Q4 膜 + MITC4 弯），下一轮求解按此行为。',
    'workbench.properties.surfaceBehavior.plate-membrane':
      '板 / 膜：线性静力 / 模态派生线性 plate4 / membrane4（三角面为 plate3 / membrane3）；非线性静力 / 弧长派生共旋 plate4-corotational / membrane4-corotational（三角面为 plate3-corotational / membrane3-corotational）。' +
      '倾斜面（任意平面）由内核按面法向自动生成结点局部基；四角面翘曲不支持（三角形恒平面）。' +
      '纯板只接受法向压力与温度梯度，纯膜只接受面内牵引与均匀升温；共旋版不支持温度。' +
      '屈曲 / P-Δ / 时程 / 反应谱 / 施工阶段不支持板 / 膜（改用 shell）。支座带局部轴（axes）时不能与板 / 膜共存。',
    'workbench.properties.surfaceBehavior.inclined':
      '这个面不是轴对齐面：内核会为它的每个结点按面法向自动生成局部基（无需输入局部轴）；结果面板会显示「倾斜面自动局部基（N 个结点）」。' +
      '不要把该面的支座设成局部坐标轴（axes）——内核自动局部基与用户结点局部轴互斥。',
    'workbench.properties.surfaceBehavior.load-only':
      '只导荷（none）：不派生单元、不参与刚度；面荷载按导荷规则传给周边框架，下一轮求解按此行为。',
    'workbench.properties.surfaceBehavior.tension-membrane':
      '张拉膜（只拉，tension-membrane）：派生 tension-membrane4（4 节点、每节点 3 个平动自由度；TL 几何非线性）。' +
      '只允许**非线性静力**：线性 / 模态 / 屈曲 / P-Δ / 时程 / 弧长都显式拒绝（不按线弹膜凑合）。' +
      '预张力来自面截面的预张应变（εx / εy，负值 = 预张）——它给平膜提供横向刚度，所以能承受风压 / 自重。' +
      '只拉是**元素级**主动集：所有积分点最大主应力 ≤ 0 时整块膜松弛、膜力恒为 0；' +
      '双向拉压混合时受压方向不会单独卸掉（这是元素级近似，不是褶皱模型）。' +
      '结果只有面内 Nx / Ny / Nxy + 松弛标记，不输出弯矩 / 剪力。三角面暂不支持（只有四边形 TL 膜）。',
    'workbench.properties.surface.prestrain': '预张应变 εx / εy',
    'workbench.properties.surfaceBehavior.derivation-other':
      '当前文档不可派生，但服务端原因没有指向这个构件（可能来自其它构件）。',
    // ── 面厚度（SectionDef.params.thickness）显示与就地编辑 ─────────
    // 术语固定：面构件 / 面截面 / 厚度（不是"板厚""壳厚"——厚度属于面截面，
    // 与构件角色无关；ADR-0032）。
    'workbench.properties.thickness': '厚度',
    'workbench.properties.thickness.hint':
      '厚度属于截面定义（SectionDef.params.thickness，文档层米）：同一截面被多块面引用时，改厚度会让它们一起变。壳只用厚度：膜刚度 E·t、弯曲刚度 E·t³/(12(1−ν²))。',
    'workbench.properties.thickness.save': '应用',
    'workbench.properties.thickness.saved': '已把面截面厚度改为 {value} mm。',
    'workbench.properties.thickness.invalid': '厚度必须是正的有限数（mm）。',
    'workbench.properties.thickness.unchanged': '与当前文档一致，没有改动。',
    'workbench.properties.thickness.not-surface':
      '所引用的截面不是面截面（没有标记 kind: \'surface\'，也不是"只带厚度"的旧截面），厚度值不在这里改——请到「框架 → 框架截面…」或「面 → 面截面…」对话框，把该截面改成面截面并填厚度，或让这个面引用一个面截面。',
    'workbench.properties.thickness.section-missing':
      '这个面没有引用截面，所以没有厚度可显示 / 编辑。请先在构件上选择一个面截面（或到「面 → 面截面…」新建）。',
    'workbench.properties.thickness.no-fetch': '当前环境没有 fetch，无法保存截面厚度。',
    'workbench.properties.thickness.network-error': '保存截面厚度失败（网络错误）：{message}',
    'workbench.properties.thickness.http-error': '保存截面厚度被拒绝（HTTP {status}），服务端没有给出可读原因。',
    'workbench.properties.solid.element': '单元类型',
    'workbench.properties.cable.element': '单元类型',
    'workbench.properties.cable.analysis': '分析路径',
    'workbench.properties.cable.analysis-value': '仅非线性静力（nonlinear-static）',
    'workbench.properties.cable.prestrain': '预应变 ε0',
    'workbench.properties.cable.area': '面积 A',
    'workbench.properties.cable.axial-stiffness': '轴向刚度',
    'workbench.properties.member.element-load-only': '不派生单元（只导荷）',
    'workbench.properties.solid.vertices': '顶点数',
    'workbench.properties.solid.vertex': '顶点 {index}',
    'workbench.properties.solid.section-na': '不适用（体块无截面）',
    'workbench.properties.solid.hinged':
      '与框架共结点按**铰接**连接：实体单元没有转动自由度，框架的转角不会传给体块，不能按刚接假定。',
    'workbench.properties.solid.boundary':
      'P5.2 / P5.2b 已接通：面压力（按面编号 + q）、实体均匀温度、几何非线性（hex8-tl）、' +
      '材料非线性（hex8-j2，J2 等向硬化，应力含 εp / 塑性标记）、刚性连接（MPC，仅静力线性）。' +
      '尚未实现：hex8-tl 应力恢复（结果里显式 skipped）、tet4 非线性、几何 + 材料耦合、' +
      '随动硬化 / 损伤、应力云图 / 等值面 / 结点平均；体块创建 / 顶点编辑归 P5.1b / P6。',
    'workbench.properties.solid.material-nonlinear':
      '本模型声明了材料非线性：8 顶点体块派生 hex8-j2（J2 等向硬化弹塑性，要求材料 fy）。' +
      '框架 / 面不支持材料非线性（会显式拒绝），且 hex8-j2 只能进非线性静力 / 弧长。',
    'workbench.properties.solid.vertices-hint': '顶点坐标为只读值（米），按文档顺序显示；顶点编辑需要扩展更新接口，归 P5.1b。',

    // ── 体块诊断码（P5.1）：code 在属性/校验表里也要能读 ─────────────
    'workbench.issue.code.material-id-invalid': '材料 id 必须是字符串（如 mat-1）',
    'workbench.issue.code.material-name-invalid': '材料名称必须是非空字符串',
    'workbench.issue.code.material-kind-invalid': '材料种类不是 v8 已知种类',
    'workbench.issue.code.material-kind-unknown': '材料种类未知',
    'workbench.issue.code.material-elastic-invalid': '材料弹性常数（E / ν / ρ）非法或缺失',
    'workbench.issue.code.material-poisson-invalid': '材料泊松比非法',
    'workbench.issue.code.material-density-invalid': '材料密度非法',
    'workbench.issue.code.material-design-invalid': '材料设计强度非法',
    'workbench.issue.code.material-fy-invalid': '材料屈服强度非法',
    'workbench.issue.code.material-hardening-invalid': '材料硬化模量非法',
    'workbench.issue.code.material-hardening-without-fy': '给了硬化模量却没有 fy',
    'workbench.issue.code.material-grade-invalid': '材料牌号必须是非空字符串',
    'workbench.issue.code.material-constitutive-invalid': '材料本构参数非法',
    'workbench.issue.code.material-color-invalid': '材料颜色必须是字符串',
    'workbench.issue.code.material-duplicate': '材料 id 重复',
    'workbench.issue.code.material-missing': '引用的材料不存在',
    'workbench.issue.code.part-id-invalid': 'part id 必须是非空字符串',
    'workbench.issue.code.part-shape-invalid': 'part 形状不在 v8 支持清单里',
    'workbench.issue.code.part-polygon-unsupported': 'v8 不支持自定义轮廓（polygon）part',
    'workbench.issue.code.part-role-invalid': 'part 角色非法',
    'workbench.issue.code.part-role-material-mismatch': 'part 角色与材料种类不匹配',
    'workbench.issue.code.part-material-missing': 'part 引用的材料不存在',
    'workbench.issue.code.part-geometry-invalid': 'part 几何不成立（尺寸 / 壁厚）',
    'workbench.issue.code.part-offset-invalid': 'part 形心偏移非法',
    'workbench.issue.code.part-duplicate': 'part id 重复',
    'workbench.issue.code.part-malformed': 'part 形状不完整',
    'workbench.issue.code.part-fiber-invalid': 'part 纤维离散参数非法',
    'workbench.issue.code.part-rebar-positions-invalid': '钢筋层位置非法（数量 / 坐标）',
    'workbench.issue.code.section-id-invalid': '截面 id 必须是字符串（如 sec-1）',
    'workbench.issue.code.section-name-invalid': '截面名称必须是非空字符串',
    'workbench.issue.code.section-family-invalid': '截面族非法（frame / surface / solid）',
    'workbench.issue.code.section-kind-invalid': '截面构成非法（uniform / composite）',
    'workbench.issue.code.section-kind-mismatch': '截面构成与 parts 数量不匹配',
    'workbench.issue.code.section-duplicate': '截面 id 重复',
    'workbench.issue.code.section-parts-invalid': '截面 parts 非法',
    'workbench.issue.code.section-parts-missing': '截面缺少 parts',
    'workbench.issue.code.section-parts-count-invalid': '截面 parts 数量不合法',
    'workbench.issue.code.section-parts-too-few': '组合截面至少需要两个 part',
    'workbench.issue.code.section-parts-unexpected': '该形状不接受 parts',
    'workbench.issue.code.section-part-shape-unknown': '截面 part 形状未知',
    'workbench.issue.code.section-part-role-invalid': '截面 part 角色非法',
    'workbench.issue.code.section-part-material-missing': '截面 part 缺少材料引用',
    'workbench.issue.code.section-part-material-invalid': '截面 part 材料引用非法',
    'workbench.issue.code.section-part-params-invalid': '截面 part 参数非法',
    'workbench.issue.code.section-part-params-missing': '截面 part 缺少参数',
    'workbench.issue.code.section-part-params-unknown': '截面 part 有未知参数',
    'workbench.issue.code.section-part-offset-invalid': '截面 part 偏移非法',
    'workbench.issue.code.section-part-outline-invalid': '截面 part 轮廓非法',
    'workbench.issue.code.section-part-invalid': '截面 part 非法',
    'workbench.issue.code.section-part-nested-composite': '组合截面不允许嵌套组合 part',
    'workbench.issue.code.section-composite-meta-missing': '组合截面缺少 composite 元信息',
    'workbench.issue.code.section-composite-meta-invalid': '组合截面元信息非法',
    'workbench.issue.code.section-composite-meta-not-applicable': '均匀截面不应给 composite 元信息',
    'workbench.issue.code.section-composite-composition-invalid': '组合截面构成不满足模板要求',
    'workbench.issue.code.section-composite-params-ignored': '组合截面忽略了部分参数',
    'workbench.issue.code.section-composite-principal-angle': '组合截面的主轴转角无意义',
    'workbench.issue.code.section-reference-material-missing': '组合截面的参考材料不存在',
    'workbench.issue.code.section-thickness-missing': '面截面缺少厚度',
    'workbench.issue.code.section-thickness-invalid': '面截面厚度非法',
    'workbench.issue.code.section-outline-invalid': '截面轮廓非法',
    'workbench.issue.code.section-principal-angle-invalid': '截面主轴转角非法',
    'workbench.issue.code.section-properties-invalid': '截面显式特性非法',
    'workbench.issue.code.section-properties-h-invalid': '截面特性高度非法',
    'workbench.issue.code.section-params-missing': '截面缺少参数',
    'workbench.issue.code.section-params-invalid': '截面参数非法',
    'workbench.issue.code.section-params-unknown': '截面有未知参数',
    'workbench.issue.code.section-shape-unknown': '截面形状未知',
    'workbench.issue.code.member-section-id-invalid': '构件 sectionId 必须是字符串',
    'workbench.issue.code.member-section-missing': '构件引用的截面不存在',
    'workbench.issue.code.member-section-ignored': '该构件种类不使用 sectionId',
    'workbench.issue.code.frame-section-missing': '框架截面缺失',
    'workbench.issue.code.solid-analysis-unsupported': '当前分析类型不支持体块（P5.1 只支持线性静力 / 模态）',
    'workbench.issue.code.solid-element-analysis-unsupported': '实体单元不参与该分析类型',
    'workbench.issue.code.solid-element-load-unsupported': '实体单元不支持该荷载类型（面压力用 facePressures）',
    'workbench.issue.code.solid-linear-element-in-nonlinear': '线性实体不能进非线性（改派 hex8-tl）',
    'workbench.issue.code.solid-tet4-nonlinear-unsupported': 'tet4 没有几何非线性版本（改六面体）',
    'workbench.issue.code.solid-tet4-material-nonlinear-unsupported': 'tet4 没有材料非线性版本（改 8 顶点六面体）',
    'workbench.issue.code.solid-material-nonlinear-requires-solid': '材料非线性只支持实体（模型里没有体块）',
    'workbench.issue.code.solid-material-nonlinear-member-kind-unsupported': '材料非线性只支持实体（框架 / 面不支持）',
    'workbench.issue.code.solid-material-nonlinear-mixed-analysis': '材料非线性不能与其它分析工况共用一份模型',
    'workbench.issue.code.solid-material-nonlinear-path-unsupported': '材料非线性只支持 standard / 弧长',
    'workbench.issue.code.solid-material-nonlinear-fy-missing': '材料非线性需要材料给出 fy',
    'workbench.issue.code.solid-material-geometric-mixed': '几何与材料非线性不能混用（hex8_tl + hex8_j2）',
    'workbench.issue.code.solid-tl-j2-mixed': '几何与材料非线性实体不能混用',
    'workbench.issue.code.solid-j2-in-linear': '材料非线性实体不能进线性静力',
    'workbench.issue.code.solid-geometric-element-analysis-unsupported': '几何非线性实体不能进该分析路径',
    'workbench.issue.code.solid-temperature-unsupported': '该实体单元没有温度入口',
    'workbench.issue.code.temperature-solid-gradient-unsupported': '实体只支持均匀升温（无梯度）',
    'workbench.issue.code.solid-modal-nonlinear-model-mixed': '模态与几何非线性不能共用一份体块模型',
    'workbench.issue.code.face-pressure-face-invalid': '实体面压力：面编号必须 1–6 / 1–4',
    'workbench.issue.code.face-pressure-member-not-solid': '实体面压力只能作用于体块',
    'workbench.issue.code.face-pressure-q-invalid': '实体面压力：q 必须是有限数值（N/m²）',
    'workbench.issue.code.face-pressure-element-unsupported': '该单元没有面压力入口',
    'workbench.issue.code.face-pressure-analysis-unsupported': '该分析类型不施加面压力',
    'workbench.issue.code.face-pressure-empty': '实体面压力 q=0 无作用',
    'workbench.issue.code.rigid-link-dofs-invalid': '刚性连接自由度掩码非法',
    'workbench.issue.code.rigid-link-self-connection': '刚性连接两端落在同一节点',
    'workbench.issue.code.rigid-link-anchor-missing': '刚性连接端点不在构件 / 体块 / Link 上',
    'workbench.issue.code.rigid-link-solid-rotation-not-transferred': '实体端绑转动也不传弯矩',
    'workbench.issue.code.rigid-link-analysis-unsupported': '刚性连接只用于静力线性',
    'workbench.issue.code.mpc-analysis-unsupported': 'MPC 只用于静力线性',
    'workbench.issue.code.mpc-dofs-invalid': 'MPC 自由度非法',
    'workbench.issue.code.mpc-slave-dof-duplicate': '同一从自由度被两条 MPC 约束',
    'workbench.issue.code.solid-initial-strain-unsupported': '实体单元不支持初应变荷载',
    'workbench.issue.code.solid-prescribed-displacement-unsupported': '实体单元不支持强制位移',
    'workbench.issue.code.solid-restraint-axes-unsupported': '实体单元不支持带局部坐标轴的支座',
    'workbench.issue.code.solid-rotational-load-unsupported': '实体单元没有转动自由度，不能施加转动分量',
    'workbench.issue.code.solid-temperature-unsupported': '实体单元不支持温度荷载',
    'workbench.issue.code.solid-thermal-unsupported': '实体单元不支持热膨胀',
    'workbench.issue.code.solid-line-load-unsupported': '实体单元不支持线荷载（框架荷载）',
    'workbench.issue.code.solid-node-axes-unsupported': '实体单元结点不能使用局部坐标轴',
    'workbench.issue.code.solid-settlement-unsupported': '实体单元不支持支座沉降',
    'workbench.issue.code.solid-density-missing': '体块材料缺少密度（模态 / 自重需要）',
    'workbench.issue.code.solid-rotational-dof-auto-constrained': '实体结点没有转动刚度，转动自由度被自动约束',
    'workbench.issue.code.solid-frame-connection-hinged': '实体与框架共结点按铰接（实体无转动自由度）',
    'workbench.issue.code.member-vertices-required': '体块缺少 vertices',
    'workbench.issue.code.member-vertices-count-invalid': '体块顶点数必须是 4 或 8',
    'workbench.issue.code.member-vertices-invalid': '体块顶点必须是 3 个有限数值',
    'workbench.issue.code.member-vertices-duplicate': '体块存在重合顶点',
    'workbench.issue.code.member-vertices-degenerate': '体块几何退化（体积为零或顶点顺序错误）',
    'workbench.issue.code.member-vertices-ignored': '非体块构件带了 vertices（派生不会使用）',
    // ── 支座属性 / 局部坐标轴（ADR-0027） ─────────────────────────
    'workbench.properties.support.preset': '预设',
    'workbench.properties.support.dofs': '固定自由度',
    'workbench.properties.support.no-dofs': '无（弹簧支座）',
    'workbench.properties.support.spring-dofs': '弹簧自由度',
    'workbench.properties.support.dofs-edit': '自由度（勾选 = 固定）',
    'workbench.properties.support.dofs-hint':
      '任一手动组合会切换到「自定义」预设；同一自由度固定 + 弹簧会报冲突（弹簧在「节点弹簧」里编辑）。',
    'workbench.properties.support.dofs-apply': '应用自由度',
    'workbench.properties.support.dofs-saved': '已更新自由度',
    'workbench.properties.support.dofs-unchanged': '没有改动',
    'workbench.properties.support.dofs-empty':
      '至少勾选一个固定自由度；只做弹性约束请用「节点弹簧」。',
    'workbench.properties.support.springs': '弹簧刚度（N/m、N·m/rad）',
    'workbench.properties.node-mass': '附加质量（kg / kg·m²）',
    'workbench.properties.node-mass-none': '无',
    'workbench.properties.support.settlement': '沉降（m、rad）',
    'workbench.properties.axes.title': '局部坐标轴',
    'workbench.properties.axes.global': '跟随全局',
    'workbench.properties.axes.custom': '自定义（三行数值，4 位小数）',
    'workbench.properties.axes.invalid': '自定义（文档里的 axes 形状 / 几何非法，无法显示）',
    'workbench.properties.axes.invalid-stored': '文档里的 axes 不是合法的右手单位正交基：这里不显示方向，也不会在应用时静默沿用它；请用下面的输入重建。',
    'workbench.properties.axes.direction-label': '局部 u 方向',
    'workbench.properties.axes.direction-hint': '局部 u 轴方向（全局 X / Y / Z 分量）：归一化后自动生成右手正交的 v / w，w 尽量贴近全局 +Z。',
    'workbench.properties.axes.alpha-hint': '绕全局 Z 旋转 α（度）——快捷输入，把局部 u 轴放在水平面内 (cosα, sinα, 0)。',
    'workbench.properties.axes.generated-hint': '生成的局部轴（4 位小数；应用后写入文档）：',
    'workbench.properties.axes.invalid-direction': '局部 u 轴方向的 {axis} 分量必须是有限数值（空值不会当作 0）。',
    'workbench.properties.axes.zero-direction': '局部 u 轴方向不能是零向量：请至少填一个非零分量。',
    'workbench.properties.axes.invalid-alpha': '旋转角 α 必须是有限数值（度）；空值不会当作 0。',
    'workbench.properties.axes.invalid-draft': '输入里还有非法值：先修正方向 / α，再应用。',
    'workbench.properties.axes.apply': '应用',
    'workbench.properties.axes.clear': '清除（跟随全局）',
    'workbench.properties.axes.unchanged': '与文档当前值相同，没有写入。',
    'workbench.properties.axes.clear-noop': '当前就是跟随全局，没有需要清除的轴。',
    'workbench.properties.axes.saved': '已保存局部轴。',
    'workbench.properties.axes.cleared': '已清除局部轴：约束方向回到全局轴。',
    'workbench.properties.axes.linear-only': 'v1 仅线性静力：模态 / 屈曲 / 时程 / 非线性等会显式报错。',
    'workbench.coordinates': '坐标',
    'workbench.node-members': '关联构件',
    'workbench.node-support': '支座',
    'workbench.node-support-free': '自由节点（无支座）',
    'workbench.node-links': '关联连接',
    'workbench.order': '排序 order',
    'workbench.elevation': '标高',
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
    'workbench.solid-title': '体块 #{id}',
    'workbench.node-title': '节点 #{id}',
    'workbench.definitions.frame-section': '框架截面',
    'workbench.definitions.surface-section': '面截面',
    'workbench.definitions.frame-section-title': '定义框架截面',
    'workbench.definitions.surface-section-title': '定义面截面',
    'workbench.definitions.solid-section': '体块截面',
    'workbench.definitions.solid-section-title': '定义体块截面',
    'workbench.definitions.cable-section': '索截面',
    'workbench.definitions.cable-section-title': '定义索截面',
    'workbench.section-title': '截面 {name}',
    'workbench.material-title': '材料 {name}',
    'workbench.group-title': '分组 {name}',

    // ── 通用编组（P7.1 / ADR-0035）：显式成员集合 ───────────────────
    'workbench.group.groups': '编组',
    'workbench.group.command-create': '新建编组',
    'workbench.group.command-rename': '重命名编组',
    'workbench.group.command-delete': '删除编组',
    'workbench.group.command-assign': '加入编组',
    'workbench.group.command-unassign': '从编组移除',
    'workbench.group.select-first': '请先在模型树选中一个编组（或点击编组行过滤），再执行这个命令。',
    'workbench.group.select-members-first': '请先选中至少一个构件。',
    'workbench.group.select-objects-first': '当前没有可加入编组的选中对象：请先选中构件、连接或派生节点。',
    'workbench.group.objects.members': '{count} 个构件',
    'workbench.group.objects.links': '{count} 条连接',
    'workbench.group.objects.nodes': '{count} 个节点',
    'workbench.group.no-groups': '文档里还没有通用编组；先点「新建编组」。',
    'workbench.group.no-member-groups': '选中的构件不在任何通用编组里。',
    'workbench.group.solving-disabled': '求解进行中：文档暂时不可编辑，请等求解结束。',
    'workbench.group.save-unavailable':
      '当前宿主没有提供编组写接口（缺 /api/struct/groups），无法保存编组。',
    'workbench.group.dialog-unavailable':
      '当前宿主没有提供对话框能力（api.openDialog），无法编辑编组。',
    'workbench.group.dialog-open-failed': '编组窗口打不开：{message}',
    'workbench.group.create-title': '新建编组',
    'workbench.group.rename-title': '重命名编组',
    'workbench.group.delete-title': '删除编组',
    'workbench.group.assign-title': '加入编组',
    'workbench.group.unassign-title': '从编组移除',
    'workbench.group.create-confirm': '创建',
    'workbench.group.rename-confirm': '重命名',
    'workbench.group.delete-confirm': '删除',
    'workbench.group.assign-confirm': '加入',
    'workbench.group.unassign-confirm': '移除',
    'workbench.group.name': '名称',
    'workbench.group.name-placeholder': '例如：A 区',
    'workbench.group.target': '目标编组',
    'workbench.group.default-name': '编组 {index}',
    'workbench.group.create-lead': '将从当前选中的 {count} 个构件创建编组。',
    'workbench.group.create-lead-objects': '将从当前选择创建编组：{objects}。',
    'workbench.group.assign-lead-objects': '把当前选中的对象加入所选编组：{objects}。',
    'workbench.group.unassign-lead-objects': '把当前选中的对象从所选编组移出：{objects}；对象本身保留。',
    'workbench.group.create-lead-empty': '当前没有选中构件：会创建一个空编组，之后可再往里加。',
    'workbench.group.rename-lead': '只改名称；成员与编组类型保持不变。',
    'workbench.group.delete-lead':
      '删除编组「{name}」？组内 {count} 个构件会保留，只解除与该组的关联；这一步可以撤销。',
    'workbench.group.assign-lead': '把当前选中的 {count} 个构件加入所选编组。',
    'workbench.group.unassign-lead': '把当前选中的 {count} 个构件从所选编组移出；构件本身保留。',
    'workbench.group.name-required': '编组名不能为空。',
    // ── 编组显示颜色（P7.3）──────────────────────────────────────
    'workbench.group.color': '显示颜色',
    'workbench.group.color-none': '未设置（不参与按组着色）',
    'workbench.group.color-title': '编组颜色：{name}',
    'workbench.group.color-lead': '颜色只影响显示（模型树色块 / 视口按组着色），不影响分析与结果。',
    'workbench.group.color-hex-placeholder': '自定义 #rrggbb',
    'workbench.group.color-invalid': '颜色必须写成 6 位十六进制的 #rrggbb 形式（任意颜色）。',
    'workbench.group.color-clear': '不设颜色',
    'workbench.group.color-confirm': '保存颜色',
    'workbench.group.color-action': '选择颜色…',
    'workbench.group.color.preset.blue': '蓝',
    'workbench.group.color.preset.cyan': '青',
    'workbench.group.color.preset.green': '绿',
    'workbench.group.color.preset.amber': '琥珀',
    'workbench.group.color.preset.yellow': '黄',
    'workbench.group.color.preset.red': '红',
    'workbench.group.color.preset.purple': '紫',
    'workbench.group.color.preset.gray': '灰',
    'workbench.group.command-color': '编组颜色',
    'workbench.group.color-saved': '编组颜色已保存。',
    'workbench.group.saved': '编组已保存',
    'workbench.group.save-rejected': '编组保存被拒绝（没有给出原因）。',
    'workbench.group.save-failed': '编组保存失败：{message}',
    // 属性面板：通用编组只显示名称 / 成员数 / 类型分布 / 备注（ADR-0033 D1，
    // 不出现标高 / 层高这类特化字段）。
    'workbench.group.membership': '类型',
    'workbench.group.membership-explicit': '通用编组（显式成员）',
    'workbench.group.member-count': '成员数',
    'workbench.group.member-kinds': '成员类型分布',
    'workbench.group.member-kinds-value':
      '框架 {frame} / 面 {surface} / 体块 {solid} / 连接 {links} / 节点 {nodes}',
    'workbench.group.node-count': '节点成员',
    'workbench.group.node-count-value': '{count} 个（其中 {dangling} 悬空）',
    'workbench.group.note': '备注',
    'workbench.tree.groups': '编组',
    'workbench.tree.group-count': '{count} 个编组',
    'workbench.tree.group-members': '{count} 根',
    'workbench.tree.group-members-total':
      '{total} 个成员（构件 {members} · 连接 {links} · 节点 {nodes}）',
    'workbench.tree.empty-groups': '文档里没有通用编组 · 选中构件后点「新建编组」',
    'workbench.tree.group-missing-notice': '这个编组已不在文档中（可能已被删除），请重新选择。',
    'workbench.tree.selection-intersection-empty':
      '所选条件的交集为空：没有同时满足这些编组 / 截面 / 材料的节点或构件。',
    'workbench.tables.group-filter': '编组「{label}」（{count} 根）',
    'workbench.tables.empty-group-title': '该编组没有成员',
    'workbench.tables.empty-group-hint': '清除过滤后可看到全部构件；也可以把构件加入这个编组。',
    'workbench.count-items': '{count} 个',
    'workbench.count-roots': '{count} 根',
    'workbench.list-separator': '、',
    'workbench.material.concrete': '混凝土',
    'workbench.material.steel': '钢材',
    'workbench.material.composite': '组合',
    'workbench.material.rebar': '钢筋',
    'workbench.material.aluminum': '铝合金',
    'workbench.material.timber': '木材',
    'workbench.material.other': '其它',
    'workbench.entity-section-family.frame': '框架截面',
    'workbench.entity-section-family.surface': '面截面',
    'workbench.entity-section-family.solid': '体块截面',
    'workbench.entity-section-family.cable': '索截面',
    'workbench.properties.section-family': '截面类别',
    'workbench.properties.section-kind': '截面构成',
    'workbench.properties.section-uniform': '均匀（单 part）',
    'workbench.properties.section-composite': '组合',
    'workbench.properties.section-part': 'part {id}（{role}）',
    'workbench.properties.section-parts': '截面组成',
    'workbench.properties.section-properties': '截面特性',
    'workbench.properties.section-stiffness': '截面刚度',
    'workbench.properties.section-mass': '质量线密度',
    'workbench.properties.section-reference-material': '参考材料',
    'workbench.properties.section-composite-parameters': '组合参数',
    'workbench.properties.grade': '牌号',
    'workbench.properties.design-strength': '设计强度 {key}',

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
    'workbench.results.th-select-case':
      '当前结果里有 {count} 条时程工况：请在功能区「工况 / 组合」下拉里选择一条时程工况，' +
      '再查看它的峰值表与时间-位移曲线（不同工况的峰值不能混着看）。',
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
    'workbench.results.auto-constrained':
      '自动约束 {count} 个自由度（纯板 / 纯膜的零刚度面内 / 横向自由度，由内核隐式固定，' +
      '不是用户加的支座；它们与显式支座一样计入反力）。结点 / 分量（按模型结点顺序，' +
      '最多显示前 10 个）：{detail}',
    'workbench.results.auto-constrained-item': '结点 {node} · {component}',
    'workbench.results.auto-local-axes':
      '倾斜面自动局部基（{count} 个结点）：{nodes}。这些结点的被抑制自由度由内核按**面法向**' +
      '自动生成的局部基解释（用户无需输入），与显式支座一样计入反力。',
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
    'workbench.results.th-ground-motion': '地面运动：{dof} · {kind}{points}',
    'workbench.results.th-ground-motion-points': '（{count} 点）',
    'workbench.results.th-wave-const': '常数',
    'workbench.results.th-wave-linear': '线性',
    'workbench.results.th-wave-trig': '简谐',
    'workbench.results.th-wave-table': '表格',
    'workbench.results.th-peaks-note': '峰值表（点一行切换曲线）：dt = {dt} s，steps = {steps}，按绝对值降序最多 20 行。',
    'workbench.results.peak-column': '峰值位移 / 转角',
    'workbench.results.frequency-column': '频率 f (Hz)',
    'workbench.results.modal-title': '自振模态',
    'workbench.results.no-case-view': '没有可显示的工况结果。',
    'workbench.results.solver-meta': '求解器 {solver}',
    'workbench.results.dofs-meta': '每结点 {dofs} 自由度',

    // ── 选中构件 / 结点的结果面板（P158）────────────────────────────
    // 面板只显示唯一选中目标的结果；没有唯一目标时连旧汇总数字都不显示。
    'workbench.selected-results.no-selection': '在模型树或视口中选中一个构件或节点查看结果',
    'workbench.selected-results.multi-selection': '当前选中 {count} 个对象；请只选中一个构件或节点',
    'workbench.selected-results.ambiguous-selection': '请只保留一个构件或节点',
    'workbench.selected-results.select-case': '请先在结果页工况下拉里选择一个工况',
    'workbench.selected-results.unsupported':
      '当前是模态/屈曲/时程/施工阶段结果，单构件/节点结果面板暂只支持静力工况；' +
      '请切到静力、反应谱或组合包络工况，或使用结果表',
    'workbench.selected-results.member.title': '构件 #{id}',
    'workbench.selected-results.member.title-named': '构件 #{id} · {name}',
    'workbench.selected-results.node.title': '结点 #{id}',
    'workbench.selected-results.type': '类型',
    'workbench.selected-results.case': '工况',
    'workbench.selected-results.element': '单元',
    'workbench.selected-results.element-title': '单元 #{id}',
    'workbench.selected-results.component': '分量',
    'workbench.selected-results.value': '数值',
    'workbench.selected-results.i-end': 'i 端',
    'workbench.selected-results.j-end': 'j 端',
    'workbench.selected-results.displacements': '位移',
    'workbench.selected-results.reactions': '反力',
    'workbench.selected-results.no-end-forces':
      '该工况没有局部端力（localEndForces 缺失或形状无法识别），不按构件端力解释。',
    'workbench.selected-results.cable-axial': '索端张力 T',
    'workbench.selected-results.cable-note':
      '索只受拉：本表读取 j 端端力范数作为该端张力（拉为正，0 = 松弛）；' +
      '悬链线索沿程张力变化，真实索形由视口按内核采样绘制。',
    'workbench.selected-results.cable-slack': '松弛',
    'workbench.selected-results.no-derived-element':
      '构件 #{id} 没有派生单元（或构件→单元映射里没有它），无法读取端力。',
    'workbench.selected-results.no-map':
      '数据源没有提供构件→单元映射（memberToElements），也没有可唯一匹配的单元，' +
      '无法定位构件 #{id} 的端力。',
    'workbench.selected-results.bad-map':
      '构件→单元映射（memberToElements）形状无法识别（需要 Map），无法定位构件 #{id} 的端力。',
    'workbench.selected-results.fallback-map':
      '该结果没有构件→单元映射，按端力表里唯一同 id 的单元 #{id} 读取（回退口径）。',
    'workbench.selected-results.element-missing':
      '端力表里没有单元 #{id}（构件→单元映射与结果不一致），不显示该单元端力。',
    'workbench.selected-results.bad-length':
      '单元 #{id} 的端力长度 {length} 不是 12，不按局部 12 元组解释。',
    'workbench.selected-results.element-not-local':
      '单元 #{id} 的端力不是局部 12 元组（type/basis），不按构件端力解释。',
    'workbench.selected-results.axial-sign':
      '轴力以受拉为正：N = −local[0] = +local[6]（i 端取反、j 端保持）。',
    'workbench.selected-results.surface-note': '面构件没有局部 12 元组端力，请用结果表查看。',
    'workbench.selected-results.surface-summary': '面构件端力摘要（混合分量，仅作量级参考）',
    'workbench.selected-results.component-count': '分量数',
    'workbench.selected-results.max-abs': '最大绝对值',
    'workbench.selected-results.no-displacements':
      '该工况没有位移结果（求解器未返回数组）。',
    'workbench.selected-results.displacement-bad-shape':
      '位移数组形状无法识别，无法读取该结点结果。',
    'workbench.selected-results.displacement-length':
      '位移数组长度 {length} 不是每结点自由度 dofs={dofs} 的整数倍，无法读取该结点结果。',
    'workbench.selected-results.displacement-non-finite':
      '该结点位移含非有限值（NaN/Infinity），不给数值。',
    'workbench.selected-results.reaction-bad-shape':
      '反力数组形状无法识别，无法读取该结点反力。',
    'workbench.selected-results.reaction-length':
      '反力数组长度 {length} 不是每结点自由度 dofs={dofs} 的整数倍，无法读取该结点反力。',
    'workbench.selected-results.reaction-non-finite':
      '该结点反力含非有限值（NaN/Infinity），不给数值。',
    'workbench.selected-results.no-reaction': '该结点没有反力（非支座/被约束）。',
    'workbench.selected-results.no-reaction-result': '该结果未提供反力。',
    'workbench.selected-results.node-out-of-range':
      '结点 #{node} 超出结果范围（共 {count} 个结点），无法读取该结点结果。',
    'workbench.selected-results.bad-dofs':
      '结果的每结点自由度 dofs={dofs} 非法，无法定位结点结果。',
    'workbench.selected-results.invalid-result':
      '结果数据不完整：求解器没有返回 result。',
    'workbench.selected-results.invalid-cases':
      '结果数据不完整：求解器没有返回 cases。',
    'workbench.selected-results.case-missing':
      '结果里没有工况「{case}」；请重新选择工况或重新求解。',
    'workbench.selected-results.case-rejected':
      '工况 / 组合「{case}」未生成：{reason}',
    'workbench.selected-results.envelope-kind': '组合包络',
    'workbench.selected-results.spectrum-kind': '反应谱（幅值）',
    'workbench.selected-results.envelope-note':
      '组合包络（逐分量取最不利）：min / max 是逐分量极值，不对应单一时刻受力和变形状态；主控为绝对值较大的一支（并列取 max）。',
    'workbench.selected-results.envelope-sources': '组合来源：{list}',
    'workbench.selected-results.envelope-omission': '包络省略 {quantity}：{reason}',
    'workbench.selected-results.envelope-cell': 'min {min} / max {max} · 主控 {governing}',
    'workbench.selected-results.envelope-node-note':
      '组合包络按逐分量 min / max 显示；主控为绝对值较大的一支，不代表单一时刻状态。',
    'workbench.selected-results.envelope-invalid': '组合包络结果形状无法识别，无法读取 min / max。',
    'workbench.selected-results.envelope-no-end-forces':
      '组合包络未提供端力数据（end-forces 未恢复），不显示假零表。',
    'workbench.selected-results.envelope-no-displacements':
      '组合包络未提供位移数据（displacements 缺失），不显示假零表。',
    'workbench.selected-results.envelope-no-reactions':
      '组合包络未提供反力数据（reactions 缺失），不显示假零表。',
    'workbench.selected-results.envelope-branch-mismatch':
      '组合包络的 min / max 分支数组长度不一致，无法按分量对应。',
    'workbench.selected-results.min': 'min',
    'workbench.selected-results.max': 'max',
    'workbench.selected-results.governing': '主控',
    'workbench.selected-results.spectrum-invalid':
      '反应谱结果缺少 responseSpectrum / amplitude，无法读取幅值。',
    'workbench.selected-results.spectrum-no-end-forces':
      '反应谱未提供端力幅值（end-forces 未恢复），不显示假零表。',
    'workbench.selected-results.spectrum-no-reactions':
      '反应谱未提供反力幅值（reactions 未恢复），不显示假零表。',
    'workbench.selected-results.spectrum-amplitude-note':
      '反应谱端力是正幅值（非带符号内力）；按分量下标展示，不做截面符号换算。',
    'workbench.selected-results.spectrum-force-summary-note':
      '非局部 12 元组端力幅值只给最大绝对值摘要，不按框架端六分量解释。',
    'workbench.selected-results.spectrum-displacement-note':
      '反应谱位移为正幅值；不提供带符号变形（带符号包络请选择含反应谱的组合）。',
    'workbench.selected-results.spectrum-reactions-note':
      '反力振幅为正幅值；只列出 reactionDofs 中的有效约束 DOF。',
    'workbench.selected-results.spectrum-reaction-omitted':
      '以下约束 DOF 的反力被省略，不显示为真实反力 0：{labels}（{reason}）',
    'workbench.selected-results.spectrum-summary': '反应谱：{text}',
    'workbench.selected-results.spectrum-warning': '反应谱警告：{text}',
    'workbench.selected-results.no-cases':
      '这次结果没有任何可显示的静力工况结果；请选择静力工况或重新求解。',
    'workbench.selected-results.case-result-bad':
      '工况「{case}」的结果不是对象，无法读取端力 / 位移。',

    // ── 荷载对话框 / 荷载表（旧右栏「荷载」面板已移除，入口在功能区与底栏） ──
    'workbench.loads.load-deleted': '荷载已删除（Ctrl+Z 撤销）',
    'workbench.loads.unnamed-pattern': '未命名样式',
    'workbench.loads.edit-load': '编辑荷载',
    'workbench.loads.confirm-close': '荷载尚未应用，确定关闭？',
    'workbench.loads.new-pattern': '+ 新建样式…',
    'workbench.loads.coordinate-global': '整体',
    'workbench.loads.coordinate-joint-local': '跟随节点局部坐标系（若定义）',
    'workbench.loads.coordinate-local': '局部',
    'workbench.loads.coordinate-gravity': '重力（-Z）',
    'workbench.loads.coordinate': '坐标系',
    'workbench.loads.end-i': '起点 i',
    'workbench.loads.end-j': '终点 j',
    'workbench.loads.sign-hint-nodal': '正值为向上（+Z），向下请填负值',
    'workbench.loads.sign-hint-axis': '正值为沿坐标轴正向，向下请填负值',
    'workbench.loads.sign-hint-gravity': '正值表示向下（沿世界重力方向 -Z），不必再猜正负号',
    'workbench.loads.line-local-only': '框架荷载目前只支持局部方向：派生层无法把全局方向折算成杆件荷载。',
    'workbench.loads.type-locked': '（本入口固定类型）',
    'workbench.loads.type-locked-hint': '本按钮固定施加该类型荷载；要换类型请用「荷载」页对应的按钮（节点荷载 / 强制节点位移 / 框架荷载 / 温度荷载 / 应变荷载 / 面荷载）。',
    // ── 面荷载导荷（ADR-0077）：荷载编辑器的目标 / 分布与旧文档默认说明 ──
    'workbench.loads.transfer.target': '导荷目标',
    'workbench.loads.transfer.distribution': '导荷分布',
    'workbench.loads.transfer.distribution-placeholder': '请选择…',
    'workbench.loads.transfer.help':
      '导荷目标按**每条荷载**设置（ADR-0077）：到壳把荷载加在面自身单元；到框架按单向 / 双向分配到周边框架，单向沿面积局部 1 轴（角点 1→2），不能任意旋转；到角点按 3 / 4 个角点的一致节点力施加。只导荷虚面不能选到壳。',
    'workbench.loads.transfer.target-shell': '到壳',
    'workbench.loads.transfer.target-frames': '到框架',
    'workbench.loads.transfer.target-joints': '到角点',
    'workbench.loads.transfer.distribution-one-way': '单向',
    'workbench.loads.transfer.distribution-two-way': '双向',
    'workbench.loads.transfer.distribution-auto': '自动（旧文档兼容）',
    'workbench.loads.transfer.note-shell':
      '到壳：荷载施加在面自身的壳 / 板 / 膜单元上。只导荷虚面（surface.behavior=none）不能选到壳，这类面请改到框架或到角点。',
    'workbench.loads.transfer.note-frames':
      '到框架：按单向 / 双向分配到周边框架。单向沿面积局部 1 轴（由角点 1→2 定义，不能任意旋转）；整条边没有框架时该边的线荷载会折算成角点集中力，不静默丢载。',
    'workbench.loads.transfer.note-joints':
      '到角点：按 3 / 4 个角点的一致节点力施加，只产生三向力、不产生节点力矩；角点必须已连接到结构。',
    'workbench.loads.transfer.note-legacy':
      '这条旧文档荷载没有 transfer：当前显示的是派生默认值（只导荷面 → 到框架 + 自动，其余 → 到壳）。不改动导荷设置就保存时会保持旧默认，不写入显式字段。',
    'workbench.loads.transfer.note-auto-legacy':
      'auto 只用于旧文档兼容；新写入请显式选择单向或双向。',
    'workbench.loads.transfer.note-shell-blocked':
      '选中的面含只导荷虚面（behavior=none），不能选到壳。',
    'workbench.loads.transfer.error-target-required': '请选择导荷目标（到壳 / 到框架 / 到角点）。',
    'workbench.loads.transfer.error-distribution-required':
      '到框架导荷必须明确选择单向或双向：新写入不再使用 auto（auto 只用于旧文档兼容）。',
    'workbench.loads.transfer.error-distribution-auto':
      'auto 只用于旧文档兼容；新写入或改动导荷设置后请显式选择单向或双向。',
    'workbench.loads.transfer.error-distribution-unexpected':
      "target='{target}' 不接受导荷分布：只有到框架才分单向 / 双向。",
    'workbench.loads.transfer.error-shell-load-only':
      '选中的面含只导荷虚面（surface.behavior=none），没有壳 / 板 / 膜单元可施加：请改成到框架或到角点，或先把面改成参与刚度的行为。',
    'workbench.loads.transfer.error-malformed':
      '原荷载的 transfer 字段无法识别，请重新选择导荷目标 / 分布后再保存。',
    'workbench.loads.transfer.summary': '面荷载导荷：{parts}',
    'workbench.loads.transfer.summary-target': '{target} {count}',
    'workbench.loads.transfer.summary-frames': '{target} {count}（{distributions}）',
    'workbench.loads.transfer.summary-distribution': '{label} {count}',
    'workbench.loads.transfer.summary-malformed': '无法识别 {count}',
    'workbench.loads.transfer.summary-separator': '、',
    'workbench.tree.pattern-loads': '{count} 条荷载',
    // 温度 / 应变 / 强制位移字段（K、无量纲、m / rad；不做工程单位换算）。
    'workbench.loads.field.dt-uniform': '均匀升温 Δt',
    'workbench.loads.field.dt-gradient': '温度梯度 ΔT',
    'workbench.loads.field.alpha': '线膨胀系数 α',
    'workbench.loads.field.eps0': '初始应变 ε0',
    'workbench.loads.ignored-option': '忽略此荷载（不参与计算）',
    'workbench.loads.ignored-note':
      '勾选后该条温度 / 应变荷载不进入任何工况，派生会跳过它，并在「校验问题」中留下警告。取消勾选后重新参与计算；设计验算仍使用其余荷载的有效结果，不会因存在忽略荷载被禁用。',
    'workbench.loads.field.ux': 'ux（X 向平动）',
    'workbench.loads.field.uy': 'uy（Y 向平动）',
    'workbench.loads.field.uz': 'uz（Z 向平动）',
    'workbench.loads.field.rx': 'rx（绕 X 转动）',
    'workbench.loads.field.ry': 'ry（绕 Y 转动）',
    'workbench.loads.field.rz': 'rz（绕 Z 转动）',
    'workbench.loads.temperature-note':
      '杆件梯度 ΔT = T(局部 +z) − T(局部 −z)，正值表示 +z 侧更热；α 留空则取构件材料的 alphaT。需选择已有荷载样式，工况系数会乘到温差上。',
    'workbench.loads.temperature-note-surface':
      '面构件（壳 / 板 / 膜）的温度是面内约束应变：均匀升温 dtUniform 产生面内应力，梯度 dtGradient 沿**板厚 / 壳法向**（正值表示 +n 侧更热）。α 留空则取构件材料的 alphaT；工况系数会乘到温差上。',
    'workbench.loads.strain-note':
      'ε0 是沿杆长均匀的初始（无应力）应变，无量纲：负值 = 预张（受约束时轴力 N>0），正值 = 预压；内核按 N = −E·A·ε0（两端固定）计算。支持科学计数法（如 -5e-4）。',
    'workbench.loads.displacement-note':
      '强制节点位移是**按工况**的指定位移（不是模型级的支座沉降）：平动 m、转动 rad，沿全局坐标正方向。空 = 0，至少要填一个非零分量；同一节点同一自由度的多个来源按工况系数累加。只支持框架端点的 linear-static / p-delta；同一自由度有非零弹簧时会被拒绝。',
    'workbench.loads.temperature-required':
      '温度荷载必须给出均匀升温 dtUniform（K，可以带负号表示降温）。只需要梯度时填 0，并在 dtGradient 填梯度。',
    'workbench.loads.temperature-alpha-rule':
      '留空则取构件材料的 alphaT。α ≤ 0 在物理上不成立。',
    'workbench.loads.strain-required':
      '应变荷载必须给出均匀初始应变 ε0（无量纲，可以带负号表示预张；支持 1e-4 这样的科学计数法）。',
    'workbench.loads.strain-empty':
      '初始应变 ε0 不能为 0：这条荷载不会产生任何约束应变，请给出非零值。',
    'workbench.loads.field.eps-x': 'εx（局部 e1 面内应变）',
    'workbench.loads.field.eps-y': 'εy（局部 e2 面内应变）',
    'workbench.loads.field.eps-gamma': 'γxy（工程剪应变）',
    'workbench.loads.strain-note-surface':
      'εx / εy / γxy 是壳 / 膜单元的**面内初始（无应力）应变**，无量纲，分量在**壳单元局部轴**（e1 沿 1→2 边、e2 = e3×e1，与面荷载 / 温度同一套）。γxy 是工程剪应变；系数会乘到三个分量上。自由面只自由变形、应力为零，受约束时才有内力。支持科学计数法（如 -5e-4）。',
    'workbench.loads.strain-required-surface':
      '面应变荷载必须给出三个分量 εx / εy / γxy（无量纲，可带负号；支持 1e-4 这样的科学计数法）。',
    'workbench.loads.strain-empty-surface':
      '面应变的三个分量不能全为 0：这条荷载不会产生任何约束应变，请至少给一个非零分量。',
    'workbench.loads.strain-mixed-targets':
      '当前选择同时含框架构件与面构件：框架应变是标量 ε0、面应变是三分量 εx/εy/γxy，一条荷载表达不了两种形态。请分两次施加（先选框架、再选面）。',
    'workbench.loads.choose-target': '— 请选择目标构件 —',
    'workbench.loads.target-required': '未选择构件：请在下拉里选择目标。',
    // ── P6.5：目标来自当前选择（只读摘要 / 施加模式） ──────────────
    'workbench.loads.selection.title': '已选',
    'workbench.loads.selection.empty': '没有选中任何对象：请先在视口 / 模型树里选中构件、面或节点。',
    'workbench.loads.selection.counts': '框架 {frames}、面 {surfaces}、体块 {solids}、节点 {nodes}',
    'workbench.loads.selection.applied': '→ 本次将施加 {count} 个{type}',
    'workbench.loads.selection.targets': '{targets}',
    'workbench.loads.selection.no-targets':
      '没有兼容的选中对象：{reason}',
    'workbench.loads.mode': '施加模式',
    'workbench.loads.mode.append': '叠加（保留既有）',
    'workbench.loads.mode.replace': '覆盖（删同一样式 / 同类型 / 同目标的既有）',
    'workbench.loads.mode.replace-preview': '将覆盖 {count} 条既有荷载',
    'workbench.loads.mode.replace-none': '没有可覆盖的既有荷载（本次只新增）',
    'workbench.loads.mode.span-append-only': '跨内集中力只支持叠加（既有结点荷载没有 id，覆盖会删掉同结点上的其它分量）。',
    'workbench.loads.line.q1': 'i 端集度 q1',
    'workbench.loads.line.q2': 'j 端集度 q2',
    'workbench.loads.line.q2-hint': '留空 = 均布（与 q1 相同）',
    'workbench.loads.line.shape-uniform': '均布',
    'workbench.loads.line.shape-triangle': '三角形（起点 0）',
    'workbench.loads.line.shape-trapezoid': '梯形',
    'workbench.loads.line.resultant': '合力 L(q1+q2)/2 = {value} kN（L = {length} m）',
    'workbench.loads.line.resultant-unknown': '合力：先选中框架构件以确定杆长 L',
    'workbench.loads.line.q2-invalid': 'j 端集度 q2 必须是有限数值（kN/m）；留空表示均布。',
    'workbench.loads.line.q1-q2-zero': '两端集度都是 0：这条荷载不产生任何作用，请给出非零集度。',
    // ── P6.6：跨内集中力 ──────────────────────────────────────────
    'workbench.loads.span.position': '位置 a/L',
    'workbench.loads.span.position-hint': '0–1；0 / 1 表示端点（不打断，按端部节点荷载处理）',
    'workbench.loads.span.distance': '距 i 端',
    'workbench.loads.span.components': '分量（N / N·m，全局坐标）',
    'workbench.loads.span.preview': '将在 {point} 处打断构件 #{member}（新建一段），并在该节点施加 {components}',
    'workbench.loads.span.preview-endpoint': '位置在构件 #{member} 的 {end} 端：不打断，直接施加端部节点荷载 {components}',
    'workbench.loads.span.preview-reuse': '位置 {point} 已有节点：复用该节点（不打断），施加 {components}',
    'workbench.loads.span.preview-blocked': '构件 #{member} 不能打断：{reason}',
    'workbench.loads.span.applied': '已打断 {split} 根构件、新建 {created} 段、施加 {loads} 条节点荷载',
    'workbench.loads.span.no-position': '请给出位置 a/L（0–1）或距 i 端距离。',
    'workbench.loads.span.position-invalid': '位置 a/L 必须是 0–1 之间的有限数。',
    'workbench.loads.span.components-empty': '六个分量全为空或全零：这条集中力不产生任何作用，请至少给一个非零分量。',
    'workbench.loads.span.components-invalid': '分量 {key} 必须是有限数值（N / N·m）。',
    'workbench.loads.span.distance-invalid': '距 i 端距离必须是有限数值（m）。',
    'workbench.loads.span.split-note': '已打断构件 #{member}（新 #{newId}，打断点 {point}）',
    'workbench.loads.apply.result': '已施加 {applied} 条荷载',
    'workbench.loads.apply.result-replaced': '，覆盖 {replaced} 条',
    'workbench.loads.apply.notes': '（{notes}）',
    'workbench.loads.select.nodal-empty':
      '没有可施加节点荷载的选中对象：请选中框架 / 面构件，或选中构件端点节点（体块与孤立节点不支持）。',
    'workbench.loads.select.line-empty': '没有可施加框架荷载的选中对象：请选中框架构件。',
    'workbench.loads.select.temperature-empty':
      '没有可施加温度荷载的选中对象：请选中框架 / 面构件（或体块做均匀升温）。',
    'workbench.loads.select.temperature-frame-empty':
      '没有可施加框架温度荷载的选中对象：请选中框架构件。',
    'workbench.loads.select.temperature-surface-empty':
      '没有可施加面温度荷载的选中对象：请选中面构件。',
    'workbench.loads.select.temperature-solid-empty':
      '没有可施加体块温度的选中对象：请选中体块构件（只支持均匀升温）。',
    'workbench.loads.select.strain-empty':
      '没有可施加应变荷载的选中对象：应变荷载支持框架构件（标量 ε0）与壳 / 膜面' +
      '（面内三分量 εx/εy/γxy）。纯弯板（behavior = plate）没有膜自由度、' +
      '只导荷面（behavior = none）不派生单元，都不接受面应变。',
    'workbench.loads.select.strain-frame-empty':
      '没有可施加框架应变荷载的选中对象：请选中框架构件。',
    'workbench.loads.select.strain-surface-empty':
      '没有可施加面应变荷载的选中对象：面应变支持壳 / 膜面；纯弯板（behavior = plate）' +
      '与只导荷面（behavior = none）不派生膜单元，不接受面应变。',
    'workbench.loads.select.surface-empty': '没有可施加面荷载的选中对象：请选中面构件。',
    'workbench.loads.select.surface-shell-empty':
      '没有可施加面荷载的选中对象：请选中壳 / 板 / 膜面；只导荷面没有壳单元，' +
      '请改用「面导荷载」。',
    'workbench.loads.select.surface-transfer-empty':
      '没有可施加面导荷载的选中对象：请选中面构件（含只导荷面）。',
    'workbench.loads.select.face-pressure-empty': '没有可施加面压力的选中对象：请选中体块构件。',
    'workbench.loads.select.displacement-empty':
      '没有可施加强制节点位移的选中对象：请选中框架构件或节点。',
    'workbench.loads.select.span-point-empty': '没有可施加跨内集中力的选中对象：请选中框架构件。',
    'workbench.loads.no-compatible.nodal':
      '当前文档没有可施加节点荷载的构件：节点荷载只能锚在框架或面的端点（i/j），体块与孤立节点不支持。请先创建框架或面。',
    'workbench.loads.no-compatible.line':
      '当前文档没有可施加框架荷载的框架构件。请先在「建模」页创建框架。',
    'workbench.loads.no-compatible.temperature':
      '当前文档没有可施加温度荷载的构件：温度入口支持框架、面（壳 / 板 / 膜）与体块（仅均匀升温）。请先在「建模」页创建框架或面。',
    'workbench.loads.no-compatible.strain':
      '当前文档没有可施加应变荷载的目标：应变荷载支持框架（标量 ε0）与壳 / 膜面（面内三分量）。' +
      '纯弯板与只导荷面不支持；框架 / 壳 / 膜请先在「建模」页创建。',
    'workbench.loads.no-compatible.surface':
      '当前文档没有可施加面荷载的面构件。请先在「建模」页创建面。',
    'workbench.loads.no-compatible.displacement':
      '当前文档没有可施加强制节点位移的框架构件：位移只锚在框架端点（i/j），面 / 体块角点的自由度语义不同。请先在「建模」页创建框架。',
    'workbench.loads.target.incompatible':
      '当前选中的是{kind} #{id}，不能施加{type}；已预选第一根可施加的构件，请确认目标。',
    'workbench.loads.target.not-member':
      '当前选中的对象不是构件，不能直接施加荷载；已预选第一根可施加的构件，请确认目标。',
    'workbench.loads.target.member-missing': '选中的构件 #{id} 已不在当前文档中，请重新选择。',
    'workbench.loads.target.node-normalized':
      '节点 #{node} 由 {count} 个构件端点共享；已按文档规则（member id 最小）规范化为构件 #{member} 的 {end} 端。',
    'workbench.loads.target.node-member':
      '节点 #{node} 属于构件 #{member}；已预选该构件作为{type}的目标，请确认。',
    'workbench.loads.target.node-missing':
      '选中的节点 #{node} 已不在当前文档的派生节点里（可能构件刚被删除）：请重新选择。',
    'workbench.loads.target.node-not-endpoint':
      '节点 #{node} 是构件 {members} 的中间控制点或非端点角点：文档层节点荷载只能锚在构件首/末端点（points[0] / points[last]）。请先把构件在该节点处打断，或改选构件端点。',
    'workbench.loads.target.node-link-only':
      '节点 #{node} 只连到连接（Link）{links}，不是构件端点，不能施加节点荷载。',
    'workbench.loads.target.position-removed': '{type}没有位置概念，只能施加到节点。',
    'workbench.loads.target.node-isolated': '节点 #{node} 是孤立节点：不进分析 IR，不能施加节点荷载。',
    'workbench.loads.target.node-not-applicable':
      '节点 #{node} 只属于不能施加{type}的构件（{members}）：请改选可施加该类型荷载的构件。',
    'workbench.loads.target.isolated':
      '选中的是孤立节点 #{index}：孤立节点不进分析 IR，不能施加节点荷载（NodalLoad 只能锚在构件端点 i/j）。请选择构件 / 构件端点，或先把节点连到构件上。',
    'workbench.loads.target.link':
      '选中的是连接（Link） #{id}：连接不是构件，不能直接施加荷载；请选择它两端的构件。',
    'workbench.loads.target.support-missing':
      '选中的支座 #{id} 找不到对应的构件端点：请刷新后重选。',
    'workbench.loads.target.shared-endpoint':
      '构件 #{member} 的 {end} 端与 {count} 个构件端点共节点；按文档规则（member id 最小）规范化锚点是构件 #{canonicalMember} 的 {canonicalEnd} 端。同一节点只应有一条节点荷载声明（校验器报 nodal-load-conflict）。',
    'workbench.loads.target.shared-canonical':
      '当前目标已是该节点的规范化锚点（构件 #{member} 的 {end} 端，member id 最小）。',
    'workbench.loads.target.surface-nodal':
      '面的节点荷载锚在 points 首/末端点（四角点中的第 1 / 第 3 个）；其它两个角点在文档层无法表达。',
    'workbench.loads.pattern-empty': '该样式还没有荷载：保存后用功能区「荷载」页的「节点荷载 / 框架荷载 / 面荷载」逐条添加。',
    'workbench.loads.pattern-has-loads': '该样式有 {count} 条荷载；条目可在底栏「荷载表」查看/删除（复制样式会一起复制）。',
    'workbench.loads.self-weight': '自重系数',
    'workbench.loads.self-weight-hint': '0 或留空 = 不施加自重',
    'workbench.loads.delete-pattern': '删除样式',
    'workbench.loads.no-patterns': '文档里还没有荷载样式：先到功能区「定义」页新建样式。',

    // ── 工况树（右栏「分析」组） ──────────────────────────────────────
    // 右栏标签页用「分析」：内容仍是工况树 + 状态表，但标签名与分组/其它定义列一致。
    'workbench.case-tree.title': '分析',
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
    'workbench.case-tree.summary': '{cases} 条工况 · 已完成 {finished} / 未运行 {notRun} / 无法启动 {couldNotStart} / 未完成 {notFinished}',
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
    'workbench.case-tree.expand-node': '展开「{name}」的依赖',
    'workbench.case-tree.collapse-node': '折叠「{name}」的依赖',
    'workbench.case-tree.run': '运行此工况',
    'workbench.case-tree.running': '运行中',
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
    'workbench.tables.no-element-forces': '结果里没有该构件的单元端力（求解器未导出，或构件是面 / 体块）；内力列显示 —。',
    'workbench.tables.no-frame-forces': '结果里没有该构件的杆单元端力（求解器未导出，或构件是面 / 体块）；内力列显示 —。',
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
    'workbench.tables.definition-filter': '过滤中：{kind} {label}（{count} 根）',
    'workbench.tables.definition-filter-clear': '清除',
    'workbench.tables.definition-kind-section': '截面',
    'workbench.tables.definition-kind-material': '材料',
    'workbench.tables.empty-definition-title': '该定义下没有构件',
    'workbench.tables.empty-definition-hint': '点「清除」恢复全部构件。',
    'workbench.tables.results-stale-hint': '当前文档已变更，旧结果已失效；界面不显示旧数值，请重新计算。',
    'workbench.tables.results-unsolved-hint': '点「求解」（F5）后，这里按工况列出最大位移、位置、最大弯矩与支座反力。',
    'workbench.tables.results-invalid-hint': '求解器没有返回 cases；没有可显示的数字，请重新运行分析。',
    'workbench.tables.node-index': '结点 {index}',
    'workbench.tables.element-id': '单元 #{id}',
    'workbench.tables.moment-missing-note': '最大弯矩显示 —：结果没有逐单元端力（localEndForces），或端力表形状无法识别。',
    'workbench.tables.case-label.response-spectrum': '{name} · 反应谱（幅值）',
    'workbench.tables.case-label.envelope': '{name} · 组合包络',
    'workbench.tables.envelope-cell': 'min {min} / max {max} · 主控 {governing}',
    'workbench.tables.envelope-note':
      '组合包络（逐分量取最不利）：单元格 min / max 为两分支的极值，主控取绝对值较大的一支；不代表单一时刻受力状态。',
    'workbench.tables.envelope-invalid': '组合包络结果形状无法识别。',
    'workbench.tables.envelope-omission': '组合包络省略 {quantity}：{reason}',
    'workbench.tables.spectrum-note':
      '反应谱工况显示位移 / 端力 / 反力正幅值（不是带符号静力结果）；带符号包络请看含反应谱的组合包络。',
    'workbench.tables.spectrum-invalid': '反应谱结果缺少 responseSpectrum。',
    'workbench.tables.spectrum-no-displacement': '反应谱结果缺少 combined 位移幅值。',
    'workbench.tables.spectrum-no-amplitude': '反应谱结果缺少 amplitude（端力 / 反力幅值）。',
    'workbench.tables.spectrum-no-end-forces': '反应谱未提供端力幅值（end-forces）。',
    'workbench.tables.spectrum-no-reactions': '反应谱未提供反力幅值（reactions）。',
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
    'workbench.tables.nodal-load': '节点荷载',
    'workbench.tables.unknown-load-type': '未知类型「{kind}」',
    'workbench.tables.loads-hint': '荷载表需要当前文档；打开工作区后这里会列出全部样式下的荷载。',
    'workbench.tables.pattern-cell': '{name} #{id} · {kind}',
    'workbench.tables.member-missing': '构件 #{id}（不在文档中）',
    'workbench.tables.member-named': '构件 #{id} {kind}',
    'workbench.tables.delete-load-title': '删除这条荷载（可撤销）',
    'workbench.tables.load-description': '{pattern} #{id} 的第 {index} 条荷载',
    'workbench.tables.loads-note': '共 {count} 条荷载（{patterns} 个样式）。删除可 Ctrl+Z 撤销；逐条编辑入口已随右栏「荷载」面板移除，需改参数请删除后用「荷载」页对应的「节点荷载 / 框架荷载 / 面荷载」重加。',
    'workbench.tables.loads-empty-hint': '从功能区「荷载」页的「节点荷载 / 框架荷载 / 面荷载」开始；轴网生成时勾「面」并施加恒载也会生成荷载。',
    'workbench.tables.confirm-delete-load': '确定删除{description}？',
    'workbench.tables.delete-load-unsupported': '删除荷载需要宿主提供 saveLoad 接口（POST /api/struct/loads）；当前数据源没有升级端点。',
    'workbench.tables.delete-load-failed': '删除荷载失败，但服务端没有给出原因。',

    // ── 结果表「按分量」视图（P46） ──────────────────────────────────
    // 分量标签与结果视图的按钮同名（轴力 N / 剪力 V_v / …）；符号 N、V_v、
    // M_w 与单位 kN、kN·m、mm 是工程符号，**不进词条也不翻译**。
    'workbench.component.overview': '概览',
    'workbench.component.solid-stress': '实体应力',
    'workbench.tables.col.element': '单元 / 顶点',
    'workbench.tables.col.element-id': '单元',
    'workbench.tables.col.element-kind': '类型',
    'workbench.tables.col.solid-max': 'max σ_vM / Pa',
    'workbench.tables.col.solid-eps-p': 'max εp',
    'workbench.tables.col.solid-plastic': '塑性',
    'workbench.tables.solid-plastic-yes': '塑性',
    'workbench.tables.solid-plastic-no': '弹性',
    'workbench.tables.col.sigma-xx': 'σxx / Pa',
    'workbench.tables.col.sigma-yy': 'σyy / Pa',
    'workbench.tables.col.sigma-zz': 'σzz / Pa',
    'workbench.tables.col.tau-xy': 'τxy / Pa',
    'workbench.tables.col.tau-yz': 'τyz / Pa',
    'workbench.tables.col.tau-zx': 'τzx / Pa',
    'workbench.tables.element-invalid': '顶点数 {count}（应为 4 或 8）',
    'workbench.tables.solid-stress-note':
      'Pa，拉为正；max σ_vM 取全部积分点最大值，6 个分量为重心（参数原点）代表值。' +
      '材料非线性（hex8_j2）另给 max εp 与塑性标记（0 / 弹性表示未屈服）。',
    'workbench.tables.solid-stress-combination-note':
      '组合结果不叠加应力，只列单工况线性静力结果。',
    'workbench.tables.solid-stress-empty-title': '没有实体应力结果',
    'workbench.tables.solid-stress-empty-hint':
      '实体应力在线性静力与材料非线性（hex8_j2）的非线性静力 / 弧长结果里输出；模型没有实体单元、求解器未导出，或本次只算了组合 / 其它非静力工况时，这里没有可显示的数据。',
    'workbench.tables.solid-stress-unsolved-hint': '求解后这里按单元列出实体应力；组合结果不叠加应力。',
    'workbench.component.displacement': '位移',
    'workbench.component.axial': '轴力 N',
    'workbench.component.shear-v': '剪力 V_v',
    'workbench.component.shear-w': '剪力 V_w',
    'workbench.component.torsion': '扭矩 T',
    'workbench.component.moment-v': '弯矩 M_v',
    'workbench.component.moment-w': '弯矩 M_w',
    'workbench.tables.col.member': '构件',
    'workbench.tables.col.end': '端',
    'workbench.tables.col.value': '值',
    'workbench.tables.col.unit': '单位',
    'workbench.tables.component-unknown': '未知结果分量「{component}」',
    'workbench.tables.component-no-result': '该工况没有结果数据，无法给出分量极值。',
    'workbench.tables.component-no-end-forces': '结果里没有端力表（localEndForces），无法给出内力分量；不显示 0。',
    'workbench.tables.component-no-membrane-forces':
      '结果里没有张拉膜结果（tensionMembraneForces，只有非线性静力的张拉膜会输出），无法给出面内 Nx / Ny / Nxy；不显示 0。',
    'workbench.tables.component-no-map': '数据源未提供构件→单元映射（memberToElements），无法把单元端力归到构件。',
    'workbench.tables.component-bad-map': '构件→单元映射（memberToElements）形状无法识别（需要 Map），无法把单元端力归到构件。',
    'workbench.tables.component-no-frame-forces': '结果里没有与构件对应的杆单元端力（求解器未导出，或构件是面 / 体块）。',
    'workbench.tables.component-no-displacements': '结果里没有位移数组，无法给出位移极值；不显示 0。',
    'workbench.tables.component-no-dofs': '结果里没有每结点自由度数（dofs），无法区分平动与转角，不给位移极值。',
    'workbench.tables.component-no-translation': '位移里没有平动分量（只有转角），不给出位移极值。',
    'workbench.tables.component-unsolved-hint': '点「求解」（F5）后，这里按构件列出所选分量的极值（绝对值最大的端）。',
    'workbench.tables.component-empty-title': '没有可显示的分量结果',
    'workbench.tables.component-empty-hint': '换个分量，或先求解；空表不代表内力和位移是 0。',
    'workbench.tables.component-note': '共 {count} 行（每根构件取绝对值最大的端，按绝对值降序）。',
    'workbench.tables.component-skipped': '跳过 {count} 条畸形端力（长度不是 12 / 非有限值 / 映射缺单元）。',
    'workbench.tables.component-displacement-note': '位移是自由度结果：没有构件→自由度映射，按工况给出平动峰值（构件/端显示 —）。',

    // ── 工况对话框（新建 / 编辑） ────────────────────────────────────
    'workbench.case.type.linear-static': "线性静力",
    'workbench.case.type.nonlinear-static': "非线性静力",
    'workbench.case.type.staged-construction': "施工阶段",
    'workbench.case.type.modal': "模态",
    'workbench.case.type.response-spectrum': "反应谱",
    'workbench.case.type.buckling': "屈曲",
    'workbench.case.type.time-history': "时程",
    'workbench.case.type.moving-load': "移动荷载",
    'workbench.case.type.steady-state': "稳态",
    'workbench.case.type.psd': "功率谱密度",
    'workbench.case.type.hyperstatic': "超静定",
    'workbench.case.type.unknown': "未知类型",
    'workbench.case.type.moving-load-unimplemented': "移动荷载（未实现）",
    'workbench.case.type.steady-state-unimplemented': "稳态（未实现）",
    'workbench.case.type.psd-unimplemented': "功率谱密度（未实现）",
    'workbench.case.type.hyperstatic-unimplemented': "超静定（未实现）",
    'workbench.case.not-impl.moving-load': "未实现：需要影响线与车辆荷载定义；保存后运行分析会被显式拒绝。",
    'workbench.case.not-impl.steady-state': "未实现：需要频率扫描定义；保存后运行分析会被显式拒绝。",
    'workbench.case.not-impl.psd': "未实现：需要随机振动谱定义；保存后运行分析会被显式拒绝。",
    'workbench.case.not-impl.hyperstatic': "未实现：需要一次性加载路径上的内力重分布求解；保存后运行分析会被显式拒绝。",
    'workbench.case.not-impl.displacement-control': "未实现：需要目标位移与侧向力模式，内核当前没有对应入口。",
    'workbench.case.mass.dead-live': "恒载 + 活载",
    'workbench.case.mass.source': "质量源",
    'workbench.case.mass.default': "默认（材料密度）",
    'workbench.case.mass.legacy': "旧语义 {value}（=材料密度）",
    'workbench.case.mass.note': "旧语义 dead / dead+live 都只取材料密度质量；命名质量源才真正改变质量矩阵。",
    'workbench.case.mass.conflict': "不能同时用旧语义与命名质量源，请只保留一种。",
    'workbench.case.mass.missing': "质量源 {name} 不在当前文档中；现有质量源：{sources}。",
    'workbench.case.mass.none': "（没有定义任何质量源）",
    'workbench.case.method.eigen': "特征值",
    'workbench.case.method.ritz': "Ritz 向量",
    'workbench.case.spectrum-combination.cqc': "CQC（完全二次组合）",
    'workbench.case.spectrum-combination.srss': "SRSS（平方和开方）",
    'workbench.case.spectrum-combination.abs': "ABS（绝对值之和）",
    'workbench.case.linearity.linear': "线性（从零开始，禁止续算）",
    'workbench.case.linearity.nonlinear': "非线性（可续算）",
    'workbench.case.th-method.direct': "直接积分",
    'workbench.case.th-method.modal': "模态叠加（FNA）",
    'workbench.case.load-application.full': "全量",
    'workbench.case.load-application.incremental': "增量（相对前置末态）",
    'workbench.case.solution.standard': "标准（力控制 Newton）",
    'workbench.case.solution.p-delta': "P-Δ 二阶",
    'workbench.case.solution.arc-length': "弧长法",
    'workbench.case.solution.displacement-control': "位移控制（未实现）",
    'workbench.case.spectrum-kind.acceleration': "加速度（m/s²）",
    'workbench.case.spectrum-kind.displacement': "位移（m）",
    'workbench.case.interpolation.linear': "线性",
    'workbench.case.interpolation.log-log': "对数-对数",
    'workbench.case.series.const': "常数（a）",
    'workbench.case.series.linear': "线性（a + b·t）",
    'workbench.case.series.trig': "简谐（a·sin(2πt/b + c)）",
    'workbench.case.series.table': "表格（时间-幅值点）",
    // ── 时程函数（SAP2000 风格）──────────────────────────────────
    'workbench.define.time-function': '时程函数',
    // P313：定义页独立「反应谱」分组。平台没有"命名谱库"这种定义；
    // 谱点列 / 模态组合写在**反应谱工况**里，所以按钮打开工况对话框并把
    // 类型预设为反应谱——真实入口，不伪造一个空的定义表。
    'workbench.define.response-spectrum': '反应谱工况',
    'workbench.define.response-spectrum.hint':
      '反应谱的谱点列 / 模态工况 / 组合方式在「反应谱工况」里定义（平台没有独立命名谱库）',
    'workbench.define.mass-source': '质量源',
    'workbench.group.functions-mass': '函数与质量源',
    'workbench.tree.time-functions': '时程函数',
    'workbench.tree.mass-sources': '质量源',
    'workbench.tree.empty-time-functions': '还没有时程函数',
    'workbench.tree.empty-time-functions-hint': '在「定义 → 时程函数…」新建正弦 / 表格波形，工况按名字引用。',
    'workbench.time-function.dialog-title': '定义时程函数',
    'workbench.time-function.list-title': '时程函数',
    'workbench.time-function.new': '+ 新建',
    'workbench.time-function.name': '名称',
    'workbench.time-function.name-placeholder': '如 El-Centro-NS / 正弦 1Hz',
    'workbench.time-function.name-empty': '时程函数名称不能为空：工况按名字引用它。',
    'workbench.time-function.name-duplicate': '时程函数 {name} 已存在，请换一个名字。',
    'workbench.time-function.kind': '类型',
    'workbench.time-function.kind-invalid': '类型 {kind} 非法；可用常数 / 线性 / 简谐 / 表格。',
    'workbench.time-function.kernel-note': '类型与内核 TimeSeries 一一对应：常数 a、线性 a+b·t、简谐 a·sin(2πt/b+c)、表格按点线性插值。',
    'workbench.time-function.a': '幅值 a',
    'workbench.time-function.b': 'b（斜率 1/s / 周期 s）',
    'workbench.time-function.phase-c': '相位 c（rad）',
    'workbench.time-function.a-invalid': '幅值 a 必须是有限数。',
    'workbench.time-function.b-invalid': '斜率 b 必须是有限数（线性波形 a + b·t）。',
    'workbench.time-function.period-invalid': '简谐波形的周期 b 必须是正的有限数（s）。',
    'workbench.time-function.c-invalid': '相位 c 必须是有限数（rad）。',
    'workbench.time-function.note': '备注',
    'workbench.time-function.note-placeholder': '可选：来源 / 记录编号，只做标注',
    'workbench.time-function.note-invalid': '备注必须是字符串。',
    'workbench.time-function.preview': '曲线预览',
    'workbench.time-function.preview-caption': '预览窗口 {span} s（仅示意形状，不用于计算）',
    'workbench.time-function.empty': '还没有时程函数，点「新建」创建。',
    'workbench.time-function.list-item': '{label}（引用 {count}）',
    'workbench.time-function.new-note': '新函数：保存后才会被时程工况引用。',
    'workbench.time-function.usage': '被 {count} 处时程工况输入引用。',
    'workbench.time-function.discard': '修改尚未应用，确定丢弃？',
    'workbench.time-function.load-failed': '读取时程函数失败：{message}',
    'workbench.time-function.save-failed': '保存失败，但服务端没有给出原因。',
    'workbench.time-function.saved': '已保存时程函数 {name}（#{id}，Ctrl+Z 撤销）',
    'workbench.time-function.delete-confirm': '确定删除时程函数「{name}」？',
    'workbench.time-function.delete-failed': '删除失败，但服务端没有给出原因。',
    'workbench.time-function.deleted': '已删除时程函数 {name}（Ctrl+Z 撤销）',
    'workbench.time-function.tree-usage': '引用 {count} 处',
    // ── 时程工况：样式 + 函数（SAP2000 风格）────────────────────
    'workbench.case.th-load.caption': '时程荷载（荷载样式 + 时程函数）',
    'workbench.case.th-load.column.pattern': '荷载样式',
    'workbench.case.th-load.column.function': '时程函数',
    'workbench.case.th-load.column.scale': '系数',
    'workbench.case.th-load.add': '+ 添加一行',
    'workbench.case.th-load.delete': '删除第 {index} 行',
    'workbench.case.th-load.empty': '还没有时程荷载：添加一行「荷载样式 + 时程函数」，或启用地面加速度。',
    'workbench.case.th-load.hint': '样式必须只含节点荷载；幅值 = 荷载分量 × 函数波形 × 系数。',
    'workbench.case.th-load.choose': '— 选择 —',
    'workbench.case.th-load.not-in-doc': '{name}（不在当前文档中）',
    'workbench.case.th-load.need-patterns': '还没有荷载样式：请先在「定义 → 荷载样式…」新建只含节点荷载的样式。',
    'workbench.case.th-load.need-functions': '还没有时程函数：请先在「定义 → 时程函数…」新建波形。',
    'workbench.case.th-load.label': '时程荷载第 {index} 行',
    'workbench.case.th-load.not-object': '{label}不是对象；请删除后重新添加。',
    'workbench.case.th-load.pattern-missing': '{label}没有选择荷载样式；可选：{patterns}。',
    'workbench.case.th-load.pattern-unknown': '{label}引用的荷载样式 {pattern} 不在当前文档中；可选：{patterns}。',
    'workbench.case.th-load.pattern-kind': '{label}引用的样式 {pattern} 含 {kinds} 荷载；时程荷载暂只支持节点荷载样式。',
    'workbench.case.th-load.pattern-no-nodal': '{label}引用的样式 {pattern} 里没有节点荷载，不会产生时程外力。',
    'workbench.case.th-load.function-missing': '{label}没有选择时程函数；可选：{functions}。',
    'workbench.case.th-load.function-unknown': '{label}引用的时程函数 {function} 不在当前文档中；可选：{functions}。',
    'workbench.case.th-load.scale': '{label}的系数必须是有限的非零数（缺省 1；0 等于不施加）。',
    'workbench.case.th-loads.empty': '时程工况没有任何激励：至少添加一行「荷载样式 + 时程函数」，或启用地面加速度函数。',
    'workbench.case.input-mixed': '这个工况还带着旧版逐点定义（{count} 条时程荷载{ground}）：新旧输入不能同时保存（会被施加两次）。请先点「清除旧定义」，再使用样式 + 函数。',
    'workbench.case.input-mixed.ground': ' + 内联地面运动',
    'workbench.case.legacy.title': '旧版逐点时程输入（{count} 条）',
    'workbench.case.legacy.ground-motion': '含内联地面运动',
    'workbench.case.legacy.note': '旧字段仍可求解（兼容保留），但本窗口不再提供逐点编辑；要改用「样式 + 函数」，请先清除旧定义。',
    'workbench.case.legacy.clear': '清除旧定义…',
    'workbench.case.legacy.clear-confirm': '确定清除这个工况的旧版逐点时程定义？保存后旧波形将被删除（可 Ctrl+Z 撤销）。',
    'workbench.case.legacy.cleared': '已标记清除旧定义；保存后生效。',
    'workbench.case.gm-function.caption': '地面加速度（基底激励，一致激励）',
    'workbench.case.gm-function.enable': '启用地面加速度函数',
    'workbench.case.gm-function.direction': '方向',
    'workbench.case.gm-function.function': '时程函数',
    'workbench.case.gm-function.scale-label': '系数',
    'workbench.case.gm-function.scale': '地面加速度系数必须是有限的非零数（缺省 1）。',
    'workbench.case.gm-function.dof-invalid': '方向 {dof} 非法：只支持平动 UX / UY / UZ。',
    'workbench.case.gm-function.function-missing': '请选择时程函数；可选：{functions}。',
    'workbench.case.gm-function.function-unknown': '时程函数 {function} 不在当前文档中；可选：{functions}。',
    'workbench.time-function.tree-unused': '未被引用',
    'workbench.time-function.dialog-open-failed': '时程函数窗口打不开：{message}',
    'workbench.time-function.no-source': '时程函数：数据源没有定义编辑能力（缺 definitions / saveTimeFunction），请确认宿主已升级 /api/struct/definitions/time-function。',
    'workbench.mass-source.dialog-title': '定义质量源',
    'workbench.mass-source.list-title': '质量源',
    'workbench.mass-source.new': '新建',
    'workbench.mass-source.name': '名称',
    'workbench.mass-source.name-missing': '质量源名称不能为空。',
    'workbench.mass-source.name-reserved': '名称不能是 dead / dead+live：它们与旧版质量源字段同名，会让语义无法区分。',
    'workbench.mass-source.name-duplicate': '质量源名称已存在，请换一个名字（工况按名字引用质量源）。',
    'workbench.mass-source.self-weight': '计入材料密度',
    'workbench.mass-source.include-self-weight': '计入（材料密度质量）',
    'workbench.mass-source.exclude-self-weight': '不计入（只用样式与节点质量）',
    'workbench.mass-source.self-weight-on': '计自重',
    'workbench.mass-source.self-weight-off': '不计自重',
    'workbench.mass-source.pattern-count': '{count} 样式',
    'workbench.mass-source.patterns-caption': '荷载样式 → 质量（节点 fz 或 gravity |q|；线 / 面仅世界竖向 global-Z / gravity）',
    'workbench.mass-source.add-pattern': '+ 添加荷载样式',
    'workbench.mass-source.pattern': '样式',
    'workbench.mass-source.factor': '系数',
    'workbench.mass-source.pattern-placeholder': '（选择样式）',
    'workbench.mass-source.pattern-missing': '请选择荷载样式。',
    'workbench.mass-source.pattern-unknown': '荷载样式 {pattern} 不在当前文档中。',
    'workbench.mass-source.pattern-empty': '样式 {pattern} 没有任何荷载，转不出质量。',
    'workbench.mass-source.pattern-kind': '样式 {pattern} 里有 {kind} 荷载：质量源只支持节点荷载（分量 fz 或 gravity q），或世界竖向（global-Z / gravity）的线 / 面荷载。',
    'workbench.mass-source.pattern-direction': '样式 {pattern} 里的 {kind} 方向是 {direction}：质量源转质量只支持世界竖向（global-Z / gravity）的线 / 面荷载；local 与 global-X/Y 方向不能按 /g 折算。',
    'workbench.mass-source.factor-invalid': '系数必须是有限非负数（缺省 1）。',
    'workbench.mass-source.usage': '被 {count} 个工况引用',
    'workbench.mass-source.unused': '未被引用',
    'workbench.mass-source.empty-list': '还没有质量源，点「新建」创建。',
    'workbench.mass-source.discard': '修改尚未应用，确定关闭？',
    'workbench.mass-source.delete-confirm': '确定删除质量源「{name}」？（可 Ctrl+Z 撤销）',
    'workbench.mass-source.load-failed': '读取质量源失败：{message}',
    'workbench.mass-source.save-failed': '保存质量源失败。',
    'workbench.mass-source.delete-failed': '删除质量源失败。',
    'workbench.mass-source.saved': '已保存质量源「{name}」（id {id}）。',
    'workbench.mass-source.no-source': '质量源：数据源没有定义编辑能力（缺 definitions / saveMassSource），请确认宿主已升级 /api/struct/definitions/mass-source。',
    // ── 命名反应谱库（定义页「反应谱」）────────────────────────────────
    'workbench.case.dialog.spectrum-legacy': '该工况使用旧版内联谱：打开文档时应已自动迁移为命名谱。请到「定义 → 反应谱」确认谱库，再在这里选择一条谱。',
    'workbench.case.dialog.spectrum-none': '（尚未定义反应谱）',
    'workbench.case.dialog.spectrum-choose': '（选择一条谱）',
    'workbench.case.spec.spectrum-required': '请选择一条命名反应谱：谱数据在「定义 → 反应谱」里维护，工况只引用 spectrumId。',
    'workbench.case.spec.spectrum-none-defined': '当前文档还没有命名反应谱：请先到「定义 → 反应谱」新建一条，再回到这里选择。',
    'workbench.case.spec.spectrum-not-found': '反应谱 id {id} 已不存在；现有谱：{available}。请重新选择。',
    'workbench.response-spectrum.no-source': '反应谱：数据源没有定义编辑能力（缺 definitions / saveResponseSpectrum），请确认宿主已升级 /api/struct/definitions/response-spectrum。',
    'workbench.response-spectrum.dialog-title': '反应谱库',
    'workbench.response-spectrum.list-title': '已定义的谱',
    'workbench.response-spectrum.new': '新建',
    'workbench.response-spectrum.empty': '还没有反应谱。点「新建」建一条，再在反应谱工况里按 spectrumId 引用。',
    'workbench.response-spectrum.new-note': '新建谱：填名称、单位、阻尼与周期-谱值点列。',
    'workbench.response-spectrum.usage': '被 {count} 个反应谱工况引用。',
    'workbench.response-spectrum.name': '名称',
    'workbench.response-spectrum.name-placeholder': '如「GB 50011 中震 阻尼 5%」',
    'workbench.response-spectrum.name-required': '反应谱名称不能为空。',
    'workbench.response-spectrum.name-duplicate': '反应谱名称「{name}」已存在，请换一个（谱名是列表 / 报告里唯一的可读标识）。',
    'workbench.response-spectrum.unit': '谱值单位',
    'workbench.response-spectrum.unit.acceleration': '加速度谱（m/s²）',
    'workbench.response-spectrum.unit.displacement': '位移谱（m）',
    'workbench.response-spectrum.unit-invalid': '谱值单位只能是 m/s² 或 m。',
    'workbench.response-spectrum.damping': '阻尼比 ζ',
    'workbench.response-spectrum.damping-invalid': '阻尼比必须是 0 ≤ ζ < 1 的有限数（新的反应谱工况会用它预填）。',
    'workbench.response-spectrum.interpolation': '插值方式',
    'workbench.response-spectrum.interpolation.linear': '线性（缺省）',
    'workbench.response-spectrum.interpolation.log-log': '对数-对数（要求周期与谱值全为正）',
    'workbench.response-spectrum.description': '备注',
    'workbench.response-spectrum.description-placeholder': '只做标注，不参与计算',
    'workbench.response-spectrum.points-title': '周期 - 谱值点列（周期严格升序）',
    'workbench.response-spectrum.chart-title': '曲线（周期 - 谱值）',
    'workbench.response-spectrum.chart-empty': '暂无可绘制的点：先在上面的点列里填周期与谱值。',
    'workbench.response-spectrum.chart-invalid': '点列里没有有效的周期 / 谱值（周期 ≥ 0、谱值 ≥ 0），无法绘图。',
    'workbench.response-spectrum.chart-summary': '周期 - 谱值曲线：{count} 个点，周期 {periodMin}–{periodMax} s，谱值 0–{valueMax} {unit}',
    'workbench.response-spectrum.chart-axis-period': '周期 T (s)',
    'workbench.response-spectrum.chart-axis-value': '谱值（{unit}）',
    'workbench.response-spectrum.chart-point': 'T = {period} s，谱值 {value} {unit}',
    'workbench.response-spectrum.add-point': '添加点',
    'workbench.response-spectrum.remove-point': '删除第 {index} 个点',
    'workbench.response-spectrum.points-empty': '至少要有一个谱点。',
    'workbench.response-spectrum.period-invalid': '第 {index} 个点的周期必须是 ≥ 0 的有限数（s）。',
    'workbench.response-spectrum.period-order': '第 {index} 个点的周期必须大于前一个（{previous}），点列按周期严格升序。',
    'workbench.response-spectrum.value-invalid': '第 {index} 个点的谱值必须是有限非负数。',
    'workbench.response-spectrum.log-log-positive': 'log-log 插值要求周期与谱值都 > 0；若谱在 T=0 处有值，请改用线性插值。',
    'workbench.response-spectrum.discard': '修改尚未应用，确定放弃？',
    'workbench.response-spectrum.discard-title': '未应用的修改',
    'workbench.response-spectrum.discard-detail': '继续会丢弃当前表单里的改动。',
    'workbench.response-spectrum.discard-confirm': '丢弃修改',
    'workbench.response-spectrum.save-failed': '保存反应谱失败。',
    'workbench.response-spectrum.saved': '已保存反应谱「{name}」（id {id}）。',
    'workbench.response-spectrum.delete-confirm': '删除反应谱「{name}」？被工况引用时服务端会拒绝并点名工况。',
    'workbench.response-spectrum.delete-title': '删除反应谱',
    'workbench.response-spectrum.delete-detail': '可以用撤销恢复。',
    'workbench.response-spectrum.delete-confirm-label': '删除',
    'workbench.response-spectrum.delete-failed': '删除反应谱失败。',
    'workbench.response-spectrum.deleted': '已删除反应谱「{name}」。',
    'workbench.response-spectrum.load-failed': '读取反应谱失败：{message}',
    'workbench.mass-source.tree-empty': '还没有质量源',
    'workbench.mass-source.tree-empty-hint': '模态 / 时程 / 反应谱的「质量从哪来」在这里定义；点此新建',
    'workbench.mass-source.tree-usage': '被 {count} 个工况引用',
    'workbench.mass-source.tree-unused': '未被引用',
    'workbench.mass-source.dialog-open-failed': '质量源窗口打不开：{message}',
    'workbench.case.table.caption': "表格编辑器（t 单位 s；区间外取端点值，不线性外推）",
    'workbench.case.table.count': "{count} 点 / 上限 {max}",
    'workbench.case.table.count-over': "{count} 点 / 上限 {max}（超出，请先重采样）",
    'workbench.case.table.empty': "尚无数据点：粘贴 CSV、导入文件，或点「添加行」逐点输入。",
    'workbench.case.table.add-row': "+ 添加行",
    'workbench.case.table.delete-row': "删除第 {index} 行",
    'workbench.case.table.row-index': "#{index}",
    'workbench.case.table.time-placeholder': "t (s)",
    'workbench.case.table.value-placeholder': "a",
    'workbench.case.table.paste-placeholder': "粘贴 CSV：每行 t,a（空格 / 逗号分隔），或只有 a（按 dt 均匀生成 t）",
    'workbench.case.table.parse': "解析并填入",
    'workbench.case.table.import': "导入文件…",
    'workbench.case.table.import-hint': "支持 .csv / .txt；解析失败会保留当前表格并说明原因。",
    'workbench.case.table.import-unreadable': "无法读取文件 {name}：{error}。是不是文件被占用或没有读取权限？",
    'workbench.case.table.import-empty': "导入的文件 {name} 里没有数据点：请确认它是每行一列（a）或两列（t,a）的文本。",
    'workbench.case.table.csv-empty': "粘贴内容里没有数据点：每行写一列幅值 a 或两列 t,a；空行与 # 开头的行会被忽略。",
    'workbench.case.table.csv-columns': "CSV 第 {line} 行有 {count} 列（当前 {text}）：每行只能是 1 列（幅值 a）或 2 列（t,a）。",
    'workbench.case.table.csv-columns-mismatch': "CSV 第 {line} 行有 {count} 列，但第一行是 {expected} 列（当前 {text}）：整份表格的列数必须一致，混排通常是粘贴串行。",
    'workbench.case.table.csv-dt': "只有一列幅值 a 时，时间 t 按工况的 dt 均匀生成（0, dt, 2dt …）；当前 dt={dt} 不是 > 0 的有限数，无法生成时间列。请填 2 列 t,a，或先给出有效的时间步长 dt。",
    'workbench.case.table.csv-invalid-t': "CSV 第 {line} 行的时间 {text} 不是有限数：t 必须是可解析的实数（不允许 NaN / Infinity）。",
    'workbench.case.table.csv-invalid-a': "CSV 第 {line} 行的幅值 {text} 不是有限数：a 必须是可解析的实数（不允许 NaN / Infinity）。",
    'workbench.case.table.csv-order': "CSV 第 {line} 行的时间 t={t} 不大于上一行 {previous}：表格波形要求时间严格递增（不能逆序或重复）。请检查是否漏了表头、单位或顺序。",
    'workbench.case.table.too-few': "表格至少需要 2 个数据点（当前 {count} 个）：表格波形按 t 线性插值，单点无法定义随时间的变化。",
    'workbench.case.table.too-many': "表格有 {count} 点，超过上限 {max} 点：请先重采样（例如按等间隔 dt 降采样）再保存；截断会让分析窗内的波形静默变成别的东西。",
    'workbench.case.table.row-shape': "第 {line} 行不是 { t, a } 对象：请删除该行后重新添加。",
    'workbench.case.table.blank': "第 {line} 行没填完整：t 与 a 都必须给出（表格波形不允许空值）。",
    'workbench.case.table.invalid-t': "第 {line} 行的时间 t={text} 不是有限数：t 必须是可解析的实数（不允许 NaN / Infinity）。",
    'workbench.case.table.invalid-a': "第 {line} 行的幅值 a={text} 不是有限数：a 必须是可解析的实数（不允许 NaN / Infinity）。",
    'workbench.case.table.order': "第 {line} 行的时间 t={t} 不大于上一行 {previous}：时间必须严格递增（不能逆序或重复）。",
    'workbench.case.ground-motion.caption': "地面运动（基底加速度，m/s²）",
    'workbench.case.ground-motion.enable': "启用地面运动",
    'workbench.case.ground-motion.direction': "方向",
    'workbench.case.ground-motion.waveform': "波形",
    'workbench.case.ground-motion.amplitude': "幅值 a",
    'workbench.case.ground-motion.period': "周期 b",
    'workbench.case.ground-motion.phase': "相位 c",
    'workbench.case.ground-motion.slope': "斜率 b",
    'workbench.case.ground-motion.dof-list': "UX / UY / UZ",
    'workbench.case.ground-motion.translational-only': "方向只支持平动 UX / UY / UZ：转动地面运动没有工程含义，内核与文档层都显式拒绝。",
    'workbench.case.ground-motion.superpose': "荷载与地面运动会叠加：f_eff(t) = f_nodal(t) − M·r·a_g(t)（外力 + 惯性效应），不是二选一。",
    'workbench.case.ground-motion.density-missing': "当前模型有材料没有给出密度（density）：地面运动要乘质量矩阵，求解会报 [INVALID_MODEL]。请先补材料密度（模态 / 时程都需要它）。缺少密度的材料：{materials}。",
    'workbench.case.ground-motion.density-ok': "材料密度已给出：地面运动按 −M·r·a_g 施加惯性效应。",
    'workbench.case.ground-motion.dof-invalid': "地面运动方向 {dof} 非法：只支持平动方向 UX / UY / UZ。转动地面运动没有工程含义。",
    'workbench.case.ground-motion.kind-invalid': "地面运动波形 {kind} 非法：必须是 const / linear / trig / table。",
    'workbench.case.ground-motion.amplitude-invalid': "地面运动的幅值 a 必须是有限数，单位 **m/s²**（基底加速度，不是 N / N·m）。",
    'workbench.case.ground-motion.period-invalid': "地面运动是简谐波形，周期 b 必须是 > 0 的有限数（单位 s）；没有正周期就没有定义。",
    'workbench.case.ground-motion.slope-invalid': "地面运动的斜率 b 必须是有限数（缺省 0）。",
    'workbench.case.ground-motion.phase-invalid': "地面运动的相位 c 必须是有限数（单位 rad）。",
    'workbench.case.ground-motion.not-object': "地面运动必须是对象（{ dof, kind, a / points }）；当前值无法解释，界面按“未启用”处理。",
    'workbench.case.ground-motion.unknown-dof': "{dof}（不可识别）",
    'workbench.case.ground-motion.unknown-kind': "{kind}（不可识别）",
    'workbench.case.continue.linear-static': "线性静力从零状态开始，续算没有意义（ADR-0024 §3）。要表达\"先施工后加载\"，请用非线性静力 / 非线性直接积分时程的续算链。",
    'workbench.case.continue.linear-time-history': "线性时程从零状态开始，禁止续算（ADR-0024 §3）。要继承前置状态，请把「线性性」改成非线性（模态叠加时即 FNA）。",
    'workbench.case.continue.unsupported': "{label}没有\"从某工况末态续算\"的语义；只有非线性静力与非线性直接积分时程可以续算（ADR-0024 §3）。",
    'workbench.case.spectrum.row': "谱点列第 {index} 行应为「周期 谱值」两项（例如 0.1 2.5），当前是 {line}。",
    'workbench.case.spectrum.period': "谱点列第 {index} 行的周期必须是 ≥ 0 的有限数（单位 s）。",
    'workbench.case.spectrum.value': "谱点列第 {index} 行的谱值必须是有限非负数。",
    'workbench.case.spectrum.order': "谱点列的周期必须严格升序：第 {index} 行 {period} 不大于上一行 {previous}。乱序点列会让同一周期落在不同插值区间。",
    'workbench.case.spectrum.empty': "反应谱至少需要一个数据点（每行「周期 谱值」）。",
    'workbench.case.no-members': "（文档里还没有构件）",
    'workbench.case.time-load.label': "时程荷载第 {index} 行",
    'workbench.case.time-load.not-object': "{label}不是对象；请删除后重新添加。",
    'workbench.case.time-load.no-member': "{label}没有选择施加构件：施加点必须是**构件端点**（结点号会随增删构件变化）。可选：{available}。",
    'workbench.case.time-load.member-missing': "{label}的施加构件 #{member} 不在当前文档中；可选：{available}。",
    'workbench.case.time-load.end': "{label}的构件端部必须是 i 或 j。",
    'workbench.case.time-load.direction': "{label}的方向必须是 0–5 的整数（UX/UY/UZ/RX/RY/RZ）。",
    'workbench.case.time-load.kind': "{label}的波形必须是 const / linear / trig / table（当前 {kind}）。",
    'workbench.case.time-load.amplitude': "{label}的幅值 a 必须是有限数（N 或 N·m）；常数 / 初值 / 简谐幅值都取它。",
    'workbench.case.time-load.period': "{label}是简谐波形，周期 b 必须是 > 0 的有限数（单位 s）；简谐时程 a·sin(2πt/b + c) 没有正周期就没有定义。",
    'workbench.case.time-load.slope': "{label}的斜率 b 必须是有限数（缺省 0）。",
    'workbench.case.time-load.phase': "{label}的相位 c 必须是有限数（单位 rad）。",
    'workbench.case.stage.empty': "施工阶段序列不能为空：至少需要一个阶段。",
    'workbench.case.stage.json': "施工阶段序列不是合法 JSON：{error}",
    'workbench.case.stage.shape': "施工阶段序列必须是非空数组（每个阶段至少要有 name）。",
    'workbench.case.stage.object': "第 {index} 个阶段必须是对象（{ name, activates?, deactivates?, activateGroups?, deactivateGroups?, loads? }）。",
    'workbench.case.stage.name': "第 {index} 个阶段的 name 必须是非空字符串。",
    'workbench.case.stage.groups-malformed': "第 {index} 个阶段的 {field} 必须是显式编组 id 数组。",
    'workbench.case.stage.group-id-invalid': "第 {index} 个阶段的 {field} 含非法编组 id {value}：必须是正整数（通用编组的 id）。",
    'workbench.case.stage.group-missing': "第 {index} 个阶段的 {field} 引用了不存在的显式编组 {group}；请先在「编组」里建组，或删掉这一项。",
    'workbench.case.stage.group-not-explicit': "第 {index} 个阶段的 {field} 引用了编组 {group}（{name}），但它的 membership={membership}（缺省 = resolved，成员由特化规则派生）。施工阶段按组只接受 membership: explicit 的通用编组：特化分组的归属是派生规则（ADR-0035），不能当显式集合。",
    'workbench.case.stage.group-empty': "第 {index} 个阶段的 {field} 引用了编组 {group}（{name}），但该组没有成员：空组展开成空集，阶段会静默少激活 / 少拆除一批构件。请先给该组加构件。",
    'workbench.case.stage.group-non-2node': "第 {index} 个阶段的 {field} 引用编组 {group}（{name}），展开后含 {members} 等不支持阶段化的单元；施工阶段支持 2 节点单元（框架 / 索）与线性壳（shell3 / shell4），实体阶段化仍未支持。请改组分步只覆盖杆件 / 壳，或改用一次成型。",
    'workbench.case.stage.member-both': "第 {index} 个阶段同时激活与拆除了构件 {members}：同一阶段内的激活 / 拆除没有先后顺序，同一构件不能既装又拆。请拆成两个阶段。",
    'workbench.case.stage.members-malformed': "第 {index} 个阶段的 {field} 必须是构件 id 数组。",
    'workbench.case.stage.member-id-invalid': "第 {index} 个阶段的 {field} 含非法构件 id {value}：必须是正整数（文档层构件 id）。",
    'workbench.case.name.empty': "工况名称不能为空：工况名是结果、组合与依赖图的键。",
    'workbench.case.name.duplicate': "工况 {name} 已存在：v4 的工况按名字识别，名字必须唯一。请换一个名字。",
    'workbench.case.type.unknown-error': "工况类型 {type} 不被本程序识别。",
    'workbench.case.not-implemented': "工况类型「{label}」已声明但**尚未实现**（NOT_IMPLEMENTED）：保存后运行分析会被显式拒绝，不会静默按静力计算。请改用已实现的类型。",
    'workbench.case.load.pattern-missing': "第 {index} 条样式引用还没选样式。",
    'workbench.case.load.pattern-unknown': "荷载样式 {pattern} 不在当前文档中；请重新选择（或先建该样式）。",
    'workbench.case.load.pattern-duplicate': "样式 {pattern} 被重复引用：同一批荷载会被静默相加，请合并系数或删掉多余的一条。",
    'workbench.case.load.factor': "第 {index} 条引用的参与系数必须是有限数（不能留空）。",
    'workbench.case.load.factor-zero': "第 {index} 条引用的参与系数是 0：系数 0 等于不引用该样式，它会在结果里静默消失。要排除该样式请删除这条引用。",
    'workbench.case.load.empty': "{label}必须至少引用一个荷载样式：空工况算出来是零，却会以\"已求解\"的身份出现在结果里。",
    'workbench.case.load.selected-count': "已选 {selected} / {total} 个样式",
    'workbench.case.load.column.factor': "系数",
    'workbench.case.load.include': "参与本工况：{pattern}",
    'workbench.case.load.factor-for': "{pattern} 的参与系数",
    'workbench.case.load.unselected-pattern': "（未选择样式）",
    'workbench.case.load.no-patterns': "文档里还没有荷载样式，请先在「定义 → 荷载样式…」新建。",
    'workbench.case.initial.missing': "初始条件选了「继承前置工况」，请选择要继承的工况（或改回\"从零开始\"）。",
    'workbench.case.continue.self': "不能从自己续算：自指让这条工况永远无法确定初始状态。",
    'workbench.case.continue.missing': "继续自的工况 {target} 不在当前文档中；现有工况：{known}",
    'workbench.case.continue.wrong-type': "工况 {target} 的类型是{type}；续算要求前置工况也是非线性静力或非线性直接积分时程（线性 / 模态 / 屈曲 / 反应谱 / 施工阶段的状态不能传递，ADR-0024 §3）。",
    'workbench.case.fna.predecessor': "FNA（模态叠加时程）只能接**同一模态工况**的 FNA；前置工况 {target} 不是模态叠加时程。",
    'workbench.case.fna.modal-mismatch': "FNA 的 modalCase（{self}）必须与前置 FNA 工况的 modalCase（{predecessor}）一致：振型基底不同，状态无法传递。",
    'workbench.case.spec.num-steps': "加载步数必须是 ≥ 1 的正整数。",
    'workbench.case.spec.tolerance': "收敛容差必须是 > 0 的有限数（例如 1e-6）。",
    'workbench.case.spec.max-iterations': "迭代上限必须是 ≥ 1 的正整数。",
    'workbench.case.spec.num-modes': "模态阶数必须是 ≥ 1 的正整数。",
    'workbench.case.spec.num-modes-max': "模态阶数不能超过 {max}。",
    'workbench.case.spec.modal-tolerance': "特征值收敛容差必须为空，或为 > 0 的有限数。",
    'workbench.case.spec.modal-max-iter': "最大迭代次数必须为空，或为 1–{max} 的整数。",
    'workbench.case.spec.modal-subspace-extra': "子空间额外维数必须为空，或为 0–{max} 的整数。",
    'workbench.case.spec.buckling-modes': "屈曲阶数必须是 ≥ 1 的正整数。",
    'workbench.case.spec.buckling-modes-max': "屈曲阶数不能超过 {max}。",
    'workbench.case.spec.reference-required': "屈曲必须给参考工况：屈曲因子 = 临界荷载 ÷ 参考工况荷载。",
    'workbench.case.spec.reference-missing': "参考工况 {case} 不在当前文档中；现有工况：{known}",
    'workbench.case.spec.reference-type': "参考工况 {case} 的类型是{type}；屈曲的参考工况必须是线性静力或非线性静力（其它类型的结果不能当参考荷载）。",
    'workbench.case.spec.dt': "时间步长 dt 必须是 > 0 的有限数（单位 s）。",
    'workbench.case.spec.steps': "步数必须是 ≥ 1 的正整数（总时长 = dt × steps）。",
    'workbench.case.spec.modal-required': "模态叠加法必须指定模态工况。",
    'workbench.case.spec.modal-missing': "模态工况 {case} 不在当前文档中。",
    'workbench.case.spec.modal-type': "工况 {case} 的类型是{type}；模态叠加法要求引用一条**模态**工况。",
    'workbench.case.time-loads.empty': "时程工况既没有时间序列荷载、也没有地面运动、也没有样式引用：没有激励就解不出时程响应。请在「时间序列荷载」里添加一条（施加点 = 构件端点）、启用「地面运动」，或引用一条荷载样式。",
    'workbench.case.spec.spectrum-modal-required': "反应谱必须指定提供振型的模态工况。",
    'workbench.case.spec.spectrum-modal-type': "工况 {case} 的类型是{type}；反应谱按模态结果组合，必须引用一条**模态**工况。",
    'workbench.case.spec.damping': "模态阻尼比必须在 [0, 1) 内（例如 0.05 = 5%）。",
    'workbench.case.spec.spectrum-name': "谱函数名不能为空（kind = reference 时必须给具名谱函数）。",
    'workbench.case.known-empty': "（空）",
    'workbench.case.dialog.new-title': "新建荷载工况",
    'workbench.case.dialog.edit-title': "编辑荷载工况 · {name}",
    'workbench.case.dialog.add': "+ 添加",
    'workbench.case.dialog.initial-title': "初始条件",
    'workbench.case.dialog.initial-zero': "从零开始",
    'workbench.case.dialog.initial-continue': "继承前置工况末态",
    'workbench.case.dialog.params-title': "类型参数",
    'workbench.case.dialog.list-title': "工况（{count}）",
    'workbench.case.dialog.new': "+ 新建",
    'workbench.case.dialog.list-empty': "文档里还没有工况。",
    'workbench.case.dialog.unnamed-row': "（第 {index} 条无名称）",
    'workbench.case.dialog.choose-predecessor': "— 选择前置工况 —",
    'workbench.case.dialog.no-cases': "（文档里还没有可用工况）",
    'workbench.case.dialog.case-name-placeholder': "选择或输入工况名",
    'workbench.case.dialog.th-caption': "时间序列荷载（施加点 = 构件端点）",
    'workbench.case.dialog.choose-member': "— 选择构件 —",
    'workbench.case.dialog.member-not-in-doc': "#{id}（不在文档中）",
    'workbench.case.dialog.end-i': "i 端（起点）",
    'workbench.case.dialog.end-j': "j 端（终点）",
    'workbench.case.dialog.period-b': "周期 b (s)",
    'workbench.case.dialog.phase-c': "相位 c (rad)",
    'workbench.case.dialog.old-node': "旧结点 #{node}",
    'workbench.case.dialog.old-node-hint': "这条荷载来自旧文档（按派生结点号施加，不是构件端点）。保存时会带上这个结点号作备忘：若当前构件端点解析出的结点号与它不同，结果会提示\"映射变化\"。",
    'workbench.case.dialog.delete-th': "删除第 {index} 条时程荷载",
    'workbench.case.dialog.th-empty': "还没有时程荷载：点「+ 添加时程荷载」，选择施加构件端点、方向与波形。",
    'workbench.case.dialog.add-th': "+ 添加时程荷载",
    'workbench.case.dialog.params-linear-static': "线性静力没有专属参数：荷载与系数由下方的样式引用决定。",
    'workbench.case.dialog.num-steps': "加载步数",
    'workbench.case.dialog.tolerance': "收敛容差",
    'workbench.case.dialog.max-iterations': "迭代上限",
    'workbench.case.dialog.load-application': "荷载施加",
    'workbench.case.dialog.solution': "求解策略",
    'workbench.case.dialog.nonlinearity': "非线性类型",
    'workbench.case.dialog.nonlinearity-note': "材料非线性（J2）：仅实体 hex8 支持，派生 hex8-j2；框架 / 面不支持（会显式拒绝）。要求材料给出 fy（MPa），可为 H 指定硬化模量（缺省 0 = 理想塑性）。",
    'workbench.case.nonlinearity.geometric': "几何（大位移）",
    'workbench.case.nonlinearity.material': "材料 (J2)",
    'workbench.case.spec.material-path': "材料非线性只在「力控制 Newton（standard）」或「弧长法（arc-length）」下可用，当前求解策略是「{solution}」。",
    'workbench.case.spec.material-member-kind': "材料非线性仅支持实体（hex8-j2）：当前模型里有框架 / 面构件。请改用几何非线性或线性静力。",
    'workbench.case.spec.material-no-solid': "材料非线性仅支持实体：当前模型里没有体块构件。",
    'workbench.case.spec.material-tet4': "材料非线性只支持 8 顶点六面体（hex8-j2）：当前模型里有 4 顶点体块。",
    'workbench.case.dialog.nonlinear-note': "P-Δ / 弧长法的子参数沿用求解契约缺省值；需要改细分参数时请用工具表写入 JSON。",
    'workbench.case.dialog.num-modes': "模态阶数",
    'workbench.case.dialog.mass-source': "质量源",
    'workbench.case.dialog.method': "提取方法",
    'workbench.case.dialog.modal-tolerance': "特征值收敛容差（留空=1e-10）",
    'workbench.case.dialog.modal-max-iter': "最大迭代次数（留空=100）",
    'workbench.case.dialog.modal-subspace-extra': "子空间额外维数（留空=8）",
    'workbench.case.dialog.modal-note': "模态是整体特征值分析：它不按荷载工况给出位移结果。",
    'workbench.case.dialog.modal-convergence-note': "三项收敛参数留空时使用内核默认；密集模态可把特征值容差放宽到 1e-6~1e-8。",
    'workbench.case.dialog.buckling-modes': "屈曲阶数",
    'workbench.case.dialog.reference': "参考工况",
    'workbench.case.dialog.reference-note': "屈曲因子 = 临界荷载 ÷ 参考工况荷载。参考工况必须是线性静力或非线性静力。",
    'workbench.case.dialog.linearity': "线性性",
    'workbench.case.dialog.integration': "积分方法",
    'workbench.case.dialog.modal-case': "模态工况",
    'workbench.case.dialog.dt': "时间步长",
    'workbench.case.dialog.steps': "步数",
    'workbench.case.dialog.th-note': "施加点用**构件端点**（稳定文档实体）：结点号会随增删构件重新编号，所以不再按结点号施荷。线性时程禁止续算；非线性直接积分 / FNA 才可继承认工况末态（ADR-0024 §3）。",
    'workbench.case.dialog.spectrum-combination': "振型组合",
    'workbench.case.dialog.damping': "阻尼比",
    'workbench.case.dialog.spectrum-data': "谱数据",
    'workbench.case.dialog.spectrum-reference': "具名谱函数（reference）",
    'workbench.case.dialog.spectrum-name': "谱函数名",
    'workbench.case.dialog.interpolation': "插值方式",
    'workbench.case.dialog.spectrum-points': "谱点列（每行：周期 谱值；周期严格升序）",
    'workbench.case.dialog.spectrum-note': "本平台只认「点列 + 插值 + 量纲」，不内置规范谱；规范谱由规范插件生成后导入。",
    'workbench.case.dialog.stages': "阶段序列（JSON：每个阶段 { name, activates?, deactivates?, activateGroups?, deactivateGroups?, loads? }，数组顺序 = 施工顺序）",
    'workbench.case.dialog.stages-note': "阶段只写**增量**：activates / activateGroups = 本阶段新增激活的构件 id / 显式编组 id，deactivates / deactivateGroups = 本阶段拆除的构件 / 显式编组，loads = 本阶段新增荷载样式。编组展开在派生期完成，文档里不存展开结果。",
    'workbench.case.dialog.stages-groups': "可用显式编组（id · 名称 · 成员数）：{list}",
    'workbench.case.dialog.stages-groups-empty': "当前文档没有显式编组；要按组激活，请先在「编组」里建一个成员非空的显式编组（activateGroups / deactivateGroups 只接受 membership: explicit 的组）。",
    'workbench.case.dialog.stages-group-item': "{id} · {name} · {count} 根",
    // ── 施工阶段结构化编辑器（P7.3）─────────────────────────────────
    'workbench.stage.mode-structured': "结构编辑",
    'workbench.stage.mode-json': "JSON",
    'workbench.stage.mode-hint': "两种模式编辑的是同一份阶段序列：切到 JSON 看到的是当前结构的序列化；JSON 里有语法错误时切不回结构编辑（不覆盖已编辑的结构）。",
    'workbench.stage.add': "+ 添加阶段",
    'workbench.stage.delete': "删除阶段 {index}",
    'workbench.stage.delete-short': "删除",
    'workbench.stage.move-up': "上移阶段 {index}",
    'workbench.stage.move-up-short': "上移",
    'workbench.stage.move-down': "下移阶段 {index}",
    'workbench.stage.move-down-short': "下移",
    'workbench.stage.title': "阶段 {index}",
    'workbench.stage.name': "阶段名",
    'workbench.stage.name-placeholder': "例如：第 1 段",
    'workbench.stage.activates': "新增激活构件（手写 id）",
    'workbench.stage.deactivates': "拆除构件（手写 id）",
    'workbench.stage.activate-groups': "新增激活编组",
    'workbench.stage.deactivate-groups': "拆除编组",
    'workbench.stage.add-current': "从当前选择加入激活",
    'workbench.stage.add-current-deactivate': "从当前选择加入拆除",
    'workbench.stage.switch-back-failed': "JSON 有错误，不能切回结构编辑（结构编辑的内容未被覆盖）：{message}",
    'workbench.stage.add-current-none': "没有选中构件：先在模型树或画布选择构件，再加入本阶段。",
    'workbench.stage.add-current-done': "已把 {count} 个构件加入阶段 {index} 的激活列表。",
    'workbench.stage.group-hint': "只列显式编组（membership: explicit）：resolved（特化分组）的成员由派生规则算，不能当施工计划里的显式集合。",
    'workbench.stage.group-empty': "当前文档没有显式编组；可先手工写构件 id，或到「编组」里建一个显式编组。",
    'workbench.stage.group-option': "{id} · {name} · {count} 根",
    'workbench.stage.group-option-empty': "{id} · {name} · 空组",
    'workbench.stage.loads': "本阶段新增荷载",
    'workbench.stage.add-load': "+ 添加荷载",
    'workbench.stage.load-pattern': "荷载样式",
    'workbench.stage.load-factor': "系数",
    'workbench.stage.load-remove': "删除阶段 {index} 的第 {row} 条荷载",
    'workbench.stage.preview': "阶段活动集预览（前 {index} 阶段并集 − 已拆除）：{active} 个构件",
    'workbench.stage.preview-groups': "编组展开：{list}",
    'workbench.stage.preview-no-groups': "本阶段没有编组引用",
    'workbench.stage.default-name': "阶段 {index}",
    'workbench.stage.label': "第 {index} 个阶段",
    'workbench.stage.json-empty': "阶段 JSON 为空：施工阶段至少要有一个阶段。",
    'workbench.stage.json-invalid': "阶段 JSON 解析失败：{message}",
    'workbench.stage.json-array': "阶段 JSON 必须是数组（数组顺序 = 施工顺序），例如 [{ \"name\": \"第 1 段\" }]。",
    'workbench.stage.json-empty-array': "阶段 JSON 是空数组：施工阶段至少要有一个阶段。",
    'workbench.stage.json-object': "阶段 JSON 的第 {index} 项不是对象：每个阶段必须是 { name, activates?, … } 这样的对象。",
    'workbench.stage.name-required': "{label} 缺少阶段名：阶段名是阶段结果的键，必须非空。",
    'workbench.stage.name-duplicate': "{label} 的阶段名「{name}」与第 {first} 个阶段重复：阶段名是阶段结果的键，重名会互相覆盖。",
    'workbench.stage.member-id-invalid': "{label} 的 {field} 含非法构件 id {value}：必须是正整数（文档层构件 id）。",
    'workbench.stage.member-missing': "{label} 的 {field} 引用了不存在的构件 {member}：阶段只能按文档里真实存在的构件 id 激活 / 拆除。",
    'workbench.stage.member-both': "{label} 同时激活与拆除了构件 {members}：同一阶段内的激活 / 拆除没有先后顺序（阶段只写增量集合），同一构件不能既装又拆，请拆成两个阶段。",
    'workbench.stage.activate-deactivated': "{label} 重新激活了构件 {member}，但它在更早的阶段已被拆除：v4 的工况步不支持「拆了再装」。",
    'workbench.stage.member-duplicate': "{label} 重复激活构件 {member}（已在第 {previous} 个阶段激活）：同一构件只能激活一次。",
    'workbench.stage.deactivate-inactive': "{label} 拆除了构件 {member}，但它还没有被任何阶段激活：拆除一个不存在的刚度没有语义。",
    'workbench.stage.first-empty': "{label} 没有激活任何构件：第 1 个阶段必须有初始结构（第 2 阶段起可以是纯加载阶段）。",
    'workbench.stage.load-pattern': "{label} 的第 {index} 条荷载没有选荷载样式：增量荷载必须引用一个已存在的样式。",
    'workbench.stage.load-factor': "{label} 的第 {index} 条荷载系数非法：必须是有限数字。",
    'workbench.stage.group-problem': "{label} 的 {field} 有编组问题（{code}）：请检查引用的显式编组是否存在、是否有成员。",
    'workbench.stage.deactivate-unsupported': "注意：本阶段声明了拆除（deactivates / deactivateGroups）。文档层合法，但当前内核的分步施工入口只支持活动集单调增长（ADR-0036 D5 / P5.2 遗留）：求解会忽略拆除。需要「拆后」的结构，请单独建工况或模型。",
    'workbench.case.dialog.not-implemented': "该类型尚未实现，不能设置参数。",
    'workbench.case.dialog.inherit-note': "继承时本工况荷载是**增量**：位移 / 应力 / 内力 / 非线性历史从前置工况末态继续。",
    'workbench.case.dialog.save-failed': "保存失败，但服务端没有给出原因。",
    'workbench.case.dialog.saved': "已保存荷载工况「{name}」（Ctrl+Z 撤销）",
    'workbench.case.dialog.saved-mark': "已保存（未关闭）",
    'workbench.case.dialog.delete': "删除工况",
    'workbench.case.dialog.delete-confirm': "确定删除荷载工况「{name}」？",
    'workbench.case.dialog.delete-title': "删除荷载工况",
    'workbench.case.dialog.delete-detail': "可以用撤销恢复；仍被组合或续算链引用时服务端会拒绝并说明位置。",
    'workbench.case.dialog.deleted': "已删除荷载工况「{name}」（Ctrl+Z 撤销）",
    'workbench.case.dialog.discard': "荷载工况有未保存的修改，确定放弃修改？",
    'workbench.case.dialog.no-facade': "openCaseDialog 需要 api.openDialog：请在客户端插件 facade 上转发平台对话框能力。",
    'workbench.case.dialog.no-source': "工况：数据源没有工况编辑接口（缺 saveCase），请确认宿主已升级 /api/struct/load-cases。",

    // ── 组合对话框 ────────────────────────────────────────────────────
    'workbench.combination.kind.linear-add': "线性叠加",
    'workbench.combination.kind.envelope': "包络",
    'workbench.combination.kind.absolute-add': "绝对值叠加",
    'workbench.combination.kind.srss': "平方和开方（SRSS）",
    'workbench.combination.kind.srss-label': "平方和开方",
    'workbench.combination.kind.linear-add-hint': "按系数线性相加；不能引用非线性 / 时程工况（ADR-0024 §4）。",
    'workbench.combination.kind.envelope-hint': "取各工况的逐分量最大 / 最小值（包络）；可跨任意工况类型。",
    'workbench.combination.kind.absolute-add-hint': "按系数绝对值相加；可跨任意工况类型。",
    'workbench.combination.kind.srss-hint': "只对模态 / 反应谱结果有意义：静力结果取平方和没有物理意义。",
    'workbench.combination.category.uncategorized': "（未分类）",
    'workbench.combination.category.other': "其它",
    'workbench.combination.dialog.rule': "反应谱合成规则",
    'workbench.combination.rule.default': "默认（线性幅值和）",
    'workbench.combination.rule.linear-sum-abs': "线性幅值和（L1）",
    'workbench.combination.rule.srss': "平方和开方（SRSS）",
    'workbench.combination.rule.srss-0.85': "双向 0.85 SRSS",
    'workbench.combination.rule.hint': "含 RSA 的 linear-add 组合如何合成多来源幅值；0.85 由规则自身施加，factors 填未折减的基准系数（不要先把 0.85 乘进去），双向两个方向必须同基准。",
    'workbench.combination.rule-factor-pair': "双向 0.85 SRSS 要求两个水平方向取同一基准系数：当前 |f| 为 {first} 与 {second}。factors 是未折减的方向幅值，0.85 由规则自身施加；基准 1.4 应写 1.4 / 1.4，不要写成 1.4 / 1.19。",
    'workbench.combination.rule-unknown': "反应谱合成规则 {rule} 不被本程序识别。",
    'workbench.combination.rule-not-linear-add': "反应谱合成规则 {rule} 只用于 linear-add 组合。",
    'workbench.combination.rule-without-response-spectrum': "选择了反应谱合成规则 {rule}，但组合里没有反应谱工况。",
    'workbench.combination.rule-direction-single': "规则 {rule} 要求每个反应谱来源只含一个方向；工况 {case} 是多方向的，其 combined 是 L1 幅值和，请把方向拆成独立 RSA 工况。",
    'workbench.combination.rule-source-count': "双向 0.85 SRSS 要求恰好两个反应谱来源（一个 X、一个 Y），当前 {count} 个。",
    'workbench.combination.rule-direction-pair': "双向 0.85 SRSS 要求两个来源各为一个水平方向且一个 X、一个 Y（不能同向）。",
    'workbench.combination.name-empty': "组合名称不能为空：结果按名字索引。",
    'workbench.combination.name-taken': "工况 / 组合 {name} 已被占用：组合名在结果里与工况名共用一个索引，必须唯一。",
    'workbench.combination.kind-unknown': "叠加方式 {kind} 不被本程序识别。",
    'workbench.combination.category-unknown': "规范类别 {category} 不被本程序识别。",
    'workbench.combination.empty': "组合至少需要一个工况分项：空组合会在结果里静默消失。",
    'workbench.combination.factor-no-case': "第 {index} 个分项还没选工况。",
    'workbench.combination.factor-unknown-case': "工况 {case} 不在当前文档中；请重新选择。",
    'workbench.combination.factor-duplicate': "工况 {case} 被重复引用：组合的 factors 是\"工况名 → 系数\"的对象，同名只能有一项。",
    'workbench.combination.factor-not-finite': "第 {index} 个分项的系数必须是有限数。",
    'workbench.combination.factor-zero': "第 {index} 个分项的系数是 0：等于不参与组合，会在结果里静默消失。",
    'workbench.combination.linear-add-nonlinear': "linear-add（线性叠加）不能引用{type}工况 {case}：非线性 / 时程结果不能按系数叠加，叠加在物理上无效（ADR-0024 §4 定为 error，不是 warning）。请改用 envelope / absolute-add 取包络，或把两条工况改写成串联（continuesFrom）。",
    'workbench.combination.srss-nonmodal': "srss（平方和开方）只能引用模态 / 反应谱工况，{case} 是{type}工况；静力结果取平方和没有物理意义。请改用 linear-add / envelope，或改引用模态 / 反应谱工况。",
    'workbench.combination.rsa-only-linear-add':
      "反应谱工况 {case} 只能参与 linear-add 组合；当前组合类型是 {kind}，absolute-add / envelope / srss 引用 RSA 的语义尚未定义，已拒绝。请改用 linear-add，或移除该反应谱项。",
    'workbench.combination.dialog.new-title': "新建荷载组合",
    'workbench.combination.dialog.edit-title': "编辑荷载组合 · {name}",
    'workbench.combination.dialog.title': "定义荷载组合",
    'workbench.combination.dialog.list-title': "荷载组合（{count}）",
    'workbench.combination.dialog.list-empty': "还没有荷载组合：可点左侧「+ 新建」手动创建，或点「生成组合」自动生成。",
    'workbench.combination.dialog.delete': "删除",
    'workbench.combination.dialog.delete-confirm': "确定删除荷载组合「{name}」？",
    'workbench.combination.dialog.delete-title': "删除荷载组合",
    'workbench.combination.dialog.delete-detail': "可以用撤销恢复；仍被其他对象引用时服务端会拒绝并说明位置。",
    'workbench.combination.dialog.deleted': "已删除荷载组合「{name}」（Ctrl+Z 撤销）",
    'workbench.combination.dialog.discard': "当前组合的修改还没保存，切换会丢失。继续？",
    'workbench.combination.dialog.kind': "叠加方式",
    'workbench.combination.dialog.category': "规范类别",
    'workbench.combination.dialog.factors': "工况分项（系数）",
    'workbench.combination.dialog.no-cases': "文档里还没有荷载工况：先到「定义 → 工况…」建一条，再回来组组合。",
    'workbench.combination.dialog.delete-factor': "删除第 {index} 个分项",
    'workbench.combination.dialog.saved': "已保存荷载组合「{name}」（Ctrl+Z 撤销）",
    'workbench.combination.dialog.no-facade': "openCombinationDialog 需要 api.openDialog：请在客户端插件 facade 上转发平台对话框能力。",
    'workbench.combination.dialog.no-source': "荷载组合：数据源没有组合编辑接口（缺 saveCombination），请确认宿主已升级 /api/struct/load-combinations。",

    // ── 轴网生成对话框 ────────────────────────────────────────────────
    'workbench.generate.title': "轴网生成",
    'workbench.generate.span-count': "{axis} 向跨数",
    'workbench.generate.span-count-invalid': "{axis} 向跨数必须是 1–{max} 的整数。",
    'workbench.generate.story-count': "层数",
    'workbench.generate.story-count-invalid': "层数必须是 1–{max} 的整数。",
    'workbench.generate.span-invalid': "{axis} 向第 {index} 跨跨度必须为正（米）。",
    'workbench.generate.height-invalid': "第 {index} 层层高必须为正（米）。",
    'workbench.generate.base': '首层标高',
    'workbench.generate.base-invalid': "首层标高必须是有限数值（米）。",
    'workbench.generate.floor-dead': "楼面恒载",
    'workbench.generate.floor-dead-invalid': "楼面恒载必须为正（kN/m²，正值向下）。",
    'workbench.generate.aria-preview': "轴网预览",
    'workbench.generate.preview-invalid': "参数有误，无法预演",
    'workbench.generate.plan': "平面",
    'workbench.generate.elevation': "立面（{count} 层）",
    'workbench.generate.no-facade': "openGenerateDialog 需要 api.openDialog：请在客户端插件 facade 上转发平台对话框能力。",
    'workbench.generate.no-source': "轴网生成：结构工作台数据源没有生成能力（缺 previewGeneration / generate）。请确认宿主已升级 /api/struct 端点，并给 api.structWorkbench 接上命令客户端。",
    'workbench.generate.confirm-close': "参数未应用，确定关闭？",
    'workbench.generate.preview-title': "轴网平面",
    'workbench.generate.vertical-frame': "竖向框架",
    'workbench.generate.horizontal-frame': "水平框架",
    'workbench.generate.surface': "面",
    'workbench.generate.frame-base-fixed': "框架底端固定",
    'workbench.generate.apply-floor-dead': "施加楼面恒载",
    'workbench.generate.material': "材料",
    'workbench.generate.only-with-surfaces': "（仅勾选面时可用）",
    'workbench.generate.span-label': "第 {index} 跨",
    'workbench.generate.height-label': "第 {index} 层",
    'workbench.generate.unit-span': "跨",
    'workbench.generate.unit-storey': "层",
    'workbench.generate.section-height': "层高",
    'workbench.generate.section-content': "生成内容",
    'workbench.generate.section-defaults': "缺省定义",
    'workbench.generate.previewing': "正在预演…",
    'workbench.generate.preview-rejected': "无法预演：参数或服务端拒绝了本次生成。",
    'workbench.generate.preview-not-yet': "尚未预演",
    'workbench.generate.preview-auto-note': "参数变化后会自动预演（防抖 300 ms）。",
    'workbench.generate.summary-counts': "将生成：{nodes} 节点 / {members} 构件 / {supports} 支座 / {surfaces} 面",
    'workbench.generate.summary-creates': "将新建：{list}",
    'workbench.generate.summary-creates-none': "将新建：无（全部复用已有定义）",
    'workbench.generate.summary-note': "X {x} 跨 × Y {y} 跨 · {stories} 层",
    'workbench.generate.axis-reference': "参照：{count} 条轴线",
    'workbench.generate.generating': "生成中…",
    'workbench.generate.preview-failed': "生成预演失败，但服务端没有给出原因。",
    'workbench.generate.failed': "生成失败，但服务端没有给出原因。",
    'workbench.generate.done': "已生成 {nodes} 节点 / {members} 构件（Ctrl+Z 撤销）",

    // ── 错误与提示（文件 / 求解 / 荷载） ──────────────────────────────
    'workbench.file.action.open': "打开",
    'workbench.file.action.save': "保存",
    'workbench.file.action.saveAs': "另存为",
    'workbench.file.action.import': "导入",
    'workbench.file.action.libraryImport': "库导入",
    'workbench.file.action.exportResults': "导出结果",
    'workbench.file.action.exportModel': "导出模型",
    'workbench.file.failed': "{action}失败：{message}",
    'workbench.file.cancelled': "已取消{action}",
    'workbench.file.cancelled-status': "已取消{action}",
    'workbench.file.opening': "正在打开 {name}…",
    'workbench.file.opened': "已打开 {name}",
    'workbench.file.opened-disabled': "已打开 {name}（求解已禁用，{count} 条问题）",
    'workbench.file.opened-disabled-notify': "文档已打开，但求解已禁用：{details}",
    'workbench.file.saved-to-disk': "已保存到磁盘：{name}",
    'workbench.file.saved-to-project': "已保存到项目目录",
    'workbench.file.saved-to-project-notify': "已保存到项目目录：{path}",
    'workbench.file.workspace-save-bad-response': "保存到项目目录的响应格式不正确（缺少 saved 字段）；请检查服务端版本。",
    'workbench.file.saved': "已保存 {name}",
    'workbench.file.saved-as': "已另存为 {name}",
    'workbench.file.saved-as-not-switched': "已另存为 {name}（工作台未切换）",
    'workbench.file.saved-as-new': "已另存为新文档：{name}",
    'workbench.file.saved-as-new-blocked': "已另存为新文档：{name}（副本存在会阻止分析的问题，求解已禁用）",
    // M2：保存 / 另存为的身份与目标文案（toast 必须说出写到了哪里）。
    'workbench.file.saved-to-file-notify': "已保存到文件：{path}",
    'workbench.file.saved-to-file': "已保存：{path}",
    'workbench.file.save-no-target': "当前文档还没有保存目标：请先打开磁盘项目 / 文件，或用「另存为」选择本机路径或下载。",
    'workbench.file.save-no-target-status': "保存：没有可写回的目标",
    'workbench.file.saved-as-download': "已下载副本：{name}（下载态没有本机路径，下次「保存」仍会走项目流程或提示另存为）",
    'workbench.file.save-missing-ok': "保存接口返回了无法解释的响应（缺少 ok）",
    'workbench.file.save-as-sink-missing': "另存为需要目标：{kind:'path'} 或 {kind:'download'}",
    'workbench.file.save-as-download-bad': "另存为响应里的副本字节不是合法 base64；未下载",
    'workbench.file.saved-copy-unopened': "文件已保存，但工作台未能打开副本：{message}",
    'workbench.file.reading-document': "正在读取当前文档…",
    'workbench.file.reading-results': "正在读取求解结果工况…",
    'workbench.file.saving-as': "正在另存为 {name}…",
    'workbench.file.exported-results': "已导出结果：{name}",
    'workbench.file.exported-model': "已导出模型：{name}",
    'workbench.file.saved-to': "已保存到 {path}",
    'workbench.file.saved-path-missing': "服务端没有返回保存路径（savedPath）；这次导出可能没有写盘。",
    'workbench.file.cancelled-export': "已取消导出结果",
    'workbench.file.cancelled-library': "已取消库导入",
    'workbench.file.opened-library.material': "已打开材料库导入",
    'workbench.file.opened-library.section': "已打开截面库导入",
    'workbench.file.command-failed': "文件命令失败：{message}",
    'workbench.file.download-failed': "下载失败：{message}",
    'workbench.file.import-replaces': "导入会替换当前文档（本轮无合并）。",
    'workbench.file.unknown-error': "<无法显示的错误>",
    'workbench.file.import-replaces-notice': '导入会替换当前文档（本轮无合并）。',
    'workbench.file.description': 'BiO 工程文件',
    'workbench.file.no-issues-listed': '（服务端未列出具体问题）',
    'workbench.file.more-lines': "另有 {count} 条",
    'workbench.file.selected-file': "所选文件",
    'workbench.file.no-facade': "当前宿主没有对话框能力，无法确认「仍然保存」；已取消另存为。请先按问题清单修正文档。",
    'workbench.file.save-as-blocked-title': "另存为：文档存在问题",
    'workbench.file.export-title': "导出结果 CSV：选择工况",
    'workbench.file.export-no-facade': "当前宿主没有对话框能力，无法选择导出工况；请在地址栏直接请求 `/api/struct/export/results.csv?case=<工况名>`。",
    'workbench.file.case-label': "工况",
    'workbench.file.case-option.response-spectrum': "{name} · 反应谱（幅值）",
    'workbench.file.case-option.envelope': "{name} · 组合包络",
    'workbench.file.export-note': "共 {count} 个工况；导出的数字与界面上显示的同一份结果同源。",
    'workbench.file.export-confirm': "下载 CSV",
    'workbench.file.library-title': "库导入",
    'workbench.file.library-no-facade': "当前宿主没有对话框能力，无法选择材料库/截面库导入。",
    'workbench.file.library-note': "从库中导入材料或截面定义；导入后可在定义对话框里继续修改。",
    'workbench.file.library-material': "材料库",
    'workbench.file.library-section': "截面库",
    'workbench.file.validate-blocked': "文档校验未通过（{count} 条问题）。另存为会写出这份内容；保存后的副本可能无法求解。仍要保存吗？",
    'workbench.file.validate-ok': "文档校验通过（{count} 条提示）：{warning}",
    'workbench.file.save-anyway': "仍然保存",
    'workbench.file.open-missing-ok': "打开响应缺少 ok:true，服务端与客户端版本可能不一致；文档未确认已打开。",
    'workbench.file.validate-missing-ok': "校验响应缺少 ok 布尔值，无法判断文档是否可保存；已取消另存为。",
    'workbench.file.not-json': "{url} 的响应不是 JSON 对象，无法列出工况。",
    'workbench.file.save-unconfirmed': "保存接口没有返回结果（picker/download/cancelled），无法确认是否已写盘。",
    'workbench.file.save-unknown-result': "保存接口返回了未知结果（{mode}）",
    'workbench.file.download-fallback': "直接写盘失败（{reason}），已改为下载：{name}",
    'workbench.file.download-no-picker': "当前浏览器不支持直接写盘（showSaveFilePicker 不可用），已改为下载：{name}",
    'workbench.file.download-no-dialog': "当前环境没有可交互的保存对话框，已改为下载：{name}",
    'workbench.file.downloaded': "已改为下载 {name}",
    'workbench.file.read-text-failed': "读取文件内容失败：{message}",
    'workbench.file.read-text-empty': "读取文件内容失败：File.text() 没有返回文本。",
    'workbench.file.unnamed-json': "未命名.json",
    'workbench.file.no-document': "当前环境没有 document，无法打开文件选择器。",
    'workbench.file.no-document-download': "当前环境没有 document，无法触发下载。",
    'workbench.file.no-create-object-url': "当前环境没有 URL.createObjectURL，无法触发下载。",
    'workbench.file.no-blob': "当前环境没有 Blob，无法触发下载。",
    'workbench.file.no-fetch': "当前环境没有 fetch，无法访问文件页接口。",
    'workbench.file.picker-unavailable': "当前环境不支持文件选择（input.click 不可用）。",
    'workbench.file.invalid-json': "当前文档不是合法 JSON：{message}",
    'workbench.file.not-object': "当前文档的 JSON 不是对象（ProjectDocument 应是对象），无法另存为。",
    'workbench.file.invalid-uuid': "非法的 UUID: {uuid}",
    'workbench.analysis.solve-failed': "求解失败：{message}",
    'workbench.analysis.solve-staged-failed': "逐阶段求解失败：{message}",
    'workbench.analysis.solving': "正在求解…",
    'workbench.analysis.solving-case': "正在求解工况「{case}」…",
    'workbench.analysis.solve-ms': "求解 {ms} ms",
    'workbench.analysis.staged-solving': "正在逐阶段求解…",
    'workbench.analysis.staged-ms': "逐阶段求解 {ms} ms",
    'workbench.analysis.no-document-staged': "尚未打开项目文档，无法逐阶段求解。",
    'workbench.analysis.solve-cases-dialog-failed': "打开选择工况窗口失败：{message}",
    'workbench.analysis.case-selection-conflict':
      "一次只能选择一种工况范围：不要同时提交单工况与批量选择。",
    'workbench.analysis.invalid-case-selection':
      "批量工况选择无效：请至少选择一条工况，且工况名不能为空或重复。",
    'workbench.analysis.disabled-selecting-cases':
      "正在选择要运行的工况：请先完成或取消当前选择。",
    'workbench.run-cases.title': "选择要运行的工况",
    'workbench.run-cases.lead': "勾选本次要分析的工况；前置工况由服务端按依赖关系自动纳入。",
    'workbench.run-cases.select-all': "全选",
    'workbench.run-cases.clear': "全不选",
    'workbench.run-cases.invert': "反选",
    'workbench.run-cases.selected-count': "已选 {selected} / {total} 个可运行工况",
    'workbench.run-cases.confirm': "求解选中工况",
    'workbench.run-cases.no-document': "尚未打开项目文档，无法选择工况。",
    'workbench.run-cases.no-cases': "当前文档没有工况，无法选择求解。",
    'workbench.run-cases.dialog-unavailable':
      "当前宿主没有对话框能力，无法打开「选择工况求解」窗口。",
    'workbench.run-cases.disabled-staged':
      "施工阶段工况需使用「逐阶段求解」，不能在这里批量选择。",
    'workbench.run-cases.disabled-unimplemented': "该类型工况尚未实现，不能求解。",
    'workbench.run-cases.disabled-unknown': "未知或无效的工况类型，不能求解。",
    'workbench.run-cases.disabled-note':
      "灰色工况不可勾选：施工阶段工况请使用「逐阶段求解」，未实现类型的工况不会运行。",
    'workbench.analysis.no-stages': "当前文档没有施工阶段，未发送逐阶段求解请求。",
    'workbench.analysis.pick-case': "先选中一条工况（在工况树里点一下节点），再运行。",
    'workbench.analysis.case-missing': "工况 {case} 不在当前文档中：请刷新面板后重新选择。",
    'workbench.analysis.no-solve-entry': "当前宿主没有提供求解入口（数据源缺 source.run / source.solve）：请宿主把工作台编排服务的 run() 桥接给客户端。",

    'workbench.analysis.other-count': "其他 {count}",
    'workbench.analysis.stage-count': "{count} 个阶段",
    'workbench.analysis.no-staged-entry': "当前宿主没有提供逐阶段求解入口（数据源缺 source.runStaged / source.solveStaged）：请宿主桥接工作台编排服务的 runStaged()。",
    'workbench.analysis.no-check-entry': "当前宿主没有提供模型检查接口（数据源缺 source.check / source.documentIssues）：请宿主桥接文档校验能力。",
    'workbench.analysis.no-balance-section': "结果区里没有「整体平衡校核」分区：请确认 profile 装配了 bio-plugin-struct（它把平衡校核挂到结果面板的区域）。",
    'workbench.analysis.balance-located': "已定位到「整体平衡校核」",
    'workbench.analysis.disabled-solving': "正在求解：等当前求解结束（F5 期间也会忽略）。",
    'workbench.analysis.disabled-solving-short': "正在求解：等当前求解结束。",
    'workbench.analysis.disabled-pick-case': "先在右栏「工况树」里选中一条工况：只跑它 + 它的前置工况。",
    'workbench.analysis.disabled-analyzing': "正在分析：等当前请求结束再逐阶段求解。",
    'workbench.analysis.settings-planned': "本轮未实现；可用右上角设置抽屉。",
    'workbench.analysis.group.solve': "求解",
    'workbench.analysis.group.check': "检查",
    'workbench.analysis.model-check': "模型检查：{total} 个问题",
    'workbench.analysis.model-check-none': "模型检查：0 个问题",
    'workbench.analysis.no-check-result': "先求解：当前没有可校核的结果。",
    'workbench.analysis.check-not-returned': "模型检查没有返回问题清单（既不是数组，也没有 issues 字段）。",
    // ── 求解状态胶囊（P0 唯一常驻状态指示） ───────────────────────
    'workbench.analysis.status.idle': "尚未求解",
    'workbench.analysis.status.solving': "求解中…",
    'workbench.analysis.status.solving-case': "求解中…（工况「{case}」）",
    'workbench.analysis.status.solving-cases': "共 {count} 个工况",
    'workbench.analysis.status.ribbon-idle': "求解状态",
    'workbench.analysis.status.ribbon-solving': "求解中…",
    'workbench.analysis.status.ribbon-solving-cases': "求解中… · 共 {count} 个工况",
    'workbench.analysis.status.ribbon-done': "✓ 求解完成 · {time}",
    'workbench.analysis.status.ribbon-warning': "⚠ {count} 条警告 · {time}",
    'workbench.analysis.status.ribbon-failed': "✕ 求解失败",
    'workbench.analysis.status.ribbon-cancelled': "⊘ 求解已取消",
    'workbench.analysis.status.ribbon-stale': "结果已过期",
    'workbench.analysis.status.done': "求解完成",
    'workbench.analysis.status.done-warning': "求解完成 · {count} 条警告",
    'workbench.analysis.status.warning-meta': "{count} 条警告",
    'workbench.analysis.status.error-meta': "{count} 个错误",
    'workbench.analysis.status.failed': "求解失败",
    'workbench.analysis.status.cancelled': "求解已取消",
    'workbench.analysis.status.stale': "结果已过期",
    'workbench.analysis.status.stale-meta': "模型已修改",
    'workbench.analysis.status.stale-reason': "模型已修改，旧结果不再对应当前输入。",
    'workbench.analysis.status.disabled-solving': "正在求解：等当前请求结束。",
    'workbench.analysis.status.reveal-solving': "正在求解，请等待当前请求结束。",
    'workbench.analysis.status.reveal-stale': "结果已过期（模型已修改）：按 F5 或点「求解」重新计算。",
    'workbench.analysis.status.reveal-idle': "还没有求解结果：先点「求解」（F5）。",
    'workbench.analysis.status.reveal-failed-no-anchor': "求解失败：结果面板已打开，但没找到错误提示的位置（面板可能未挂载）；错误原文仍保存在工作台状态里。",
    'workbench.analysis.status.reveal-cancelled': "上一次求解已取消：没有产生结果，可以随时重新求解。",
    'workbench.analysis.status.reveal-issues-unavailable': "有警告，但当前宿主没有挂载底栏「校验问题」：请打开底栏表格面板。",
    'workbench.solve.dialog.title': "分析运行 — {name}",
    'workbench.solve.dialog.title-unnamed': "分析运行",
    'workbench.solve.dialog.subtitle': "求解器 {solver} · {cases} 个工况 · 开始 {time}",
    'workbench.solve.dialog.solver-pending': "待定",
    'workbench.solve.dialog.solving': "求解中…",
    'workbench.solve.dialog.solving-hint': "求解进行中，完成后自动解锁；要中途停止请点「取消求解」。",
    'workbench.solve.dialog.done': "求解完成",
    'workbench.solve.dialog.done-warning': "求解完成 · {count} 条警告",
    'workbench.solve.dialog.failed': "求解失败",
    'workbench.solve.dialog.cancel': "取消求解",
    'workbench.solve.dialog.cancelling': "正在取消求解…",
    'workbench.solve.dialog.cancelled': "求解已取消",
    'workbench.solve.dialog.cancelled-hint': "后台求解已终止，本次没有产生结果；可以随时重新求解。",
    'workbench.solve.dialog.cancelled-detail': "已取消（用时 {time}），可以重新求解。",
    'workbench.solve.dialog.cancel-failed': "取消失败：{message}。求解可能仍在进行，请稍后重试或等待结果。",
    'workbench.solve.dialog.elapsed': "耗时 {time}",
    'workbench.solve.dialog.close': "关闭",
    'workbench.solve.dialog.view-results': "查看结果",
    'workbench.solve.dialog.view-issues': "查看问题",
    'workbench.solve.dialog.copy': "复制日志",
    'workbench.solve.dialog.copy-done': "已复制 {count} 条日志。",
    'workbench.solve.dialog.copy-failed': "复制失败：{message}",
    'workbench.solve.dialog.close-blocked': "求解进行中，完成后自动解锁。",
    'workbench.solve.dialog.close-disabled': "求解进行中，不能关闭。",
    'workbench.solve.dialog.aria-log': "求解日志",
    'workbench.solve.dialog.fallback': "该宿主不支持实时日志，求解完成后显示摘要。",
    'workbench.solve.dialog.fallback-done': "求解已完成（宿主不支持实时日志）。",
    'workbench.solve.dialog.stall': "已超过 {minutes} 分钟没有收到新的求解进度；刷新页面可恢复（服务端可能会算完本次请求）。",
    'workbench.solve.dialog.reopen-unavailable': "上一次求解日志已不在本次会话中（刷新页面会清空）。",
    'workbench.load.delete-no-selection': "先通过「编辑荷载…」选中一条荷载（选中后可删除）。",
    'workbench.load.delete-no-api': "当前宿主没有提供荷载编辑接口（缺 source.saveLoad），无法删除荷载。",
    'workbench.load.delete-confirm': "确定删除荷载 #{pattern}-{index}？",
    'workbench.load.delete-failed': "删除荷载失败，但服务端没有给出原因。",
    'workbench.load.dialog-failed': "荷载编辑窗口打不开：{message}",
    'workbench.load.edit-no-api': "当前宿主没有提供编辑荷载所需的数据接口（缺 source.document），无法列出现有荷载。",
    'workbench.load.edit-dialog-failed': "编辑荷载窗口打不开：{message}",
    'workbench.load.generate-failed': "生成组合失败，但服务端没有给出原因。",
    'workbench.load.generate-title': "生成荷载组合",
    'workbench.load.generate-dialog-failed': "生成组合窗口打不开：{message}",
    'workbench.load.generated': "已生成 {added} 个组合{skipped}",
    'workbench.load.generated-skipped': "，跳过 {count} 个",
    // ── 编辑既有荷载选择器 ────────────────────────────────────────────
    'workbench.loads.pick-title': '编辑荷载',
    'workbench.loads.pick-note':
      '选择要编辑的既有荷载。勾选「忽略此荷载」后它保留在模型中但不参与计算；取消忽略后重新参与。',
    'workbench.loads.pick-empty': '当前文档没有可编辑的荷载。',
    'workbench.loads.pick-count': '条',
    'workbench.loads.pick-joint': '节点',
    'workbench.loads.pick-member': '构件',
    'workbench.loads.pick-ignored': '已忽略',
    'workbench.loads.pick-edit': '编辑',
    'workbench.load.generate-no-entry': "当前宿主没有提供组合生成入口（数据源缺 source.generateCombinations）：请宿主桥接工作台编排服务的 generateCombinations()。",
    'workbench.load.generate-no-list': "宿主没有提供组合生成器清单，请填写生成器 id（当前规范插件常用 gb50068-auto）：",
    'workbench.load.generate-no-input': "宿主没有提供组合生成器清单（source.combinationGenerators），也没有可用的输入框；无法确定用哪个生成器。",
    'workbench.load.generate-note': "共 {count} 个生成器。生成组合会写入当前文档（可 Ctrl+Z 撤销）；已存在的同名组合会跳过。",
    'workbench.undo-suffix': '（Ctrl+Z 撤销）',
    'workbench.load.generator-label': "组合生成器",

    // 三维变换（P7.9）：移动 / 旋转选中对象（数值面板）。
    // 术语按 ADR-0028 / 提示词规范：结点 = node（派生有限元结点）、节点 = joint
    // （文档坐标簇）。这里对用户说的是"节点"（joint），与"拆开共享节点"一致。
    'workbench.transform.group': '变换',
    'workbench.transform.move': '移动',
    'workbench.transform.rotate': '旋转',
    'workbench.transform.title': '移动 / 旋转选中对象',
    'workbench.transform.selection': '选中：{members} 个构件、{nodes} 个节点、{links} 条连接',
    'workbench.transform.tab.move': '移动',
    'workbench.transform.tab.rotate': '旋转',
    'workbench.transform.mode': '共享节点处理',
    'workbench.transform.mode.auto': '自动（引用该节点的对象全选 → 整块移动；部分选中 → 只改选中对象）',
    'workbench.transform.mode.linked': '联动（共享节点上的所有引用一起移动）',
    'workbench.transform.mode.detach': '强制分离（只改选中对象的引用，未选中的留在原坐标）',
    'workbench.transform.unit': '长度单位',
    'workbench.transform.unit.m': '米（m）',
    'workbench.transform.unit.mm': '毫米（mm）',
    'workbench.transform.dx': 'ΔX',
    'workbench.transform.dy': 'ΔY',
    'workbench.transform.dz': 'ΔZ',
    'workbench.transform.move-to': '移动到点（选择包围盒中心）',
    'workbench.transform.to.x': '目标 X',
    'workbench.transform.to.y': '目标 Y',
    'workbench.transform.to.z': '目标 Z',
    'workbench.transform.pivot': '旋转中心',
    'workbench.transform.pivot.bbox': '选择包围盒中心（默认）',
    'workbench.transform.pivot.origin': '全局原点',
    'workbench.transform.pivot.point': '指定点',
    'workbench.transform.pivot.x': '中心 X',
    'workbench.transform.pivot.y': '中心 Y',
    'workbench.transform.pivot.z': '中心 Z',
    'workbench.transform.axis': '旋转轴',
    'workbench.transform.axis.x': 'X 轴',
    'workbench.transform.axis.y': 'Y 轴',
    'workbench.transform.axis.z': 'Z 轴（竖直）',
    'workbench.transform.axis.custom': '自定义向量',
    'workbench.transform.axis.x-vector': '轴向量 X',
    'workbench.transform.axis.y-vector': '轴向量 Y',
    'workbench.transform.axis.z-vector': '轴向量 Z',
    'workbench.transform.axis-zero': '旋转轴不能是零向量：没有确定的旋转方向。',
    'workbench.transform.angle': '旋转角（度）',
    'workbench.transform.angle-hint': '右手定则为正；绕竖轴转平面常用 +90°。',
    'workbench.transform.apply': '应用',
    'workbench.transform.applied': '已{action} {members} 个构件（拆开 {split} 节点）；{undo}',
    'workbench.transform.apply-failed': '变换失败，但服务端没有给出原因。',
    'workbench.transform.invalid-number': '「{field}」不是有效数字。',
    'workbench.transform.dialog-hint': '一条命令 = 一步撤销。支座 / 节点荷载锚在构件端，随构件自动跟随；组的节点引用会同步重写；现有求解结果将标记过期。',
    'workbench.transform.preview.idle': '影响预览：改参数后显示。',
    'workbench.transform.preview.pending': '正在计算影响…',
    'workbench.transform.preview-failed': '影响预览失败',
    'workbench.transform.preview-unavailable': '当前宿主没有提供影响预览接口（缺 source.previewTransform），应用后仍会由服务端校验。',
    'workbench.transform.preview.base': '{action} {members} 个构件、{joints} 个节点',
    'workbench.transform.preview.split': '拆开 {count} 处共享节点',
    'workbench.transform.preview.merge': '与 {count} 个已有节点合并',
    'workbench.transform.preview.links': '移动 {count} 条连接',
    'workbench.transform.preview.groups': '重写 {count} 个组节点引用',
    'workbench.transform.preview.separator': '；',
    'workbench.transform.preview.end': '。',
    'workbench.transform.action.translate': '移动',
    'workbench.transform.action.rotate': '旋转',
    'workbench.transform.blocked': '这次变换会被拒绝：{message}',
    'workbench.transform.blocked-empty': '先在视口或模型树选中构件 / 节点 / 连接，再使用变换。',
    'workbench.transform.solving-disabled': '求解进行中：等它结束后再变换（变换会改文档，必须与求解互斥）。',
    'workbench.transform.unavailable': '当前宿主没有提供三维变换接口（缺 /api/struct/transform）。',
    'workbench.transform.dialog-unavailable': '当前宿主没有提供对话框能力（缺 api.openDialog）。',
    'workbench.transform.dialog-failed': '变换窗口打不开：{message}',
    'workbench.transform.document-failed': '读不到当前文档：{message}',
    'workbench.transform.empty-selection': '当前没有选中可变换的对象：请先选构件 / 节点 / 连接。',
    'workbench.transform.no-anchor': '选中对象没有可用的几何，算不出"移动到点"的参考中心。',
    // ── 复制 / 阵列（P7.10，ADR-0048）──────────────────────────────
    'workbench.clone.title-command': '复制',
    'workbench.clone.title': '复制选中对象',
    'workbench.clone.selection': '选中：{members} 个构件、{links} 条连接（节点随构件一起复制）',
    'workbench.clone.unit': '长度单位',
    'workbench.clone.dx': '偏移 ΔX',
    'workbench.clone.dy': '偏移 ΔY',
    'workbench.clone.dz': '偏移 ΔZ',
    'workbench.clone.move-to': '复制到点（按包围盒中心）',
    'workbench.clone.to.x': '目标 X',
    'workbench.clone.to.y': '目标 Y',
    'workbench.clone.to.z': '目标 Z',
    'workbench.clone.copy-supports': '复制节点支座 / 局部坐标系（随副本节点）',
    'workbench.clone.copy-loads': '复制引用副本构件的荷载条目',
    'workbench.clone.add-to-groups': '副本加入原编组（默认不加入）',
    'workbench.clone.apply': '复制',
    'workbench.clone.dialog-hint': '新对象获得新 id，原件不动；一条命令 = 一步撤销。',
    'workbench.clone.preview.idle': '填写偏移后显示影响预览',
    'workbench.clone.preview.pending': '正在计算影响预览…',
    'workbench.clone.preview.base': '将新建 {members} 构件、{supports} 个带支座的节点、{loads} 荷载条目',
    'workbench.clone.preview.links': '{count} 条连接',
    'workbench.clone.preview.groups': '加入 {count} 处编组',
    'workbench.clone.preview.skipped': '跳过 {count} 个锚点不在副本内的条目',
    'workbench.clone.preview.separator': '；',
    'workbench.clone.preview-unavailable': '当前宿主没有提供复制预览（缺 previewClone）。',
    'workbench.clone.preview-failed': '影响预览失败',
    'workbench.clone.blocked': '这次复制会被拒绝：{message}',
    'workbench.clone.apply-failed': '复制失败',
    'workbench.clone.applied': '已复制 {members} 个构件、{supports} 个带支座的节点、{loads} 条荷载条目',
    'workbench.clone.invalid-number': '{field} 必须是有限数值。',
    'workbench.clone.no-anchor': '选中对象没有可用的几何，算不出"复制到点"的参考中心。',
    'workbench.clone.empty-selection': '当前没有选中可复制的对象：请先选构件或连接。',
    'workbench.clone.blocked-empty': '先在视口或模型树选中构件 / 连接，再复制。',
    'workbench.clone.unavailable': '当前宿主没有提供复制接口（缺 /api/struct/clone）。',
    'workbench.clone.dialog-unavailable': '当前宿主没有提供对话框能力（缺 api.openDialog）。',
    'workbench.clone.dialog-failed': '复制窗口打不开：{message}',
    'workbench.clone.document-failed': '读不到当前文档：{message}',
    'workbench.mirror.title-command': '镜像复制',
    'workbench.mirror.title': '镜像复制选中对象',
    'workbench.mirror.selection': '选中：{members} 个构件、{links} 条连接（节点随构件一起复制）',
    'workbench.mirror.plane': '镜像平面',
    'workbench.mirror.plane.x': 'X = 0 平面（法向 +X）',
    'workbench.mirror.plane.y': 'Y = 0 平面（法向 +Y）',
    'workbench.mirror.plane.z': 'Z = 0 平面（法向 +Z）',
    'workbench.mirror.plane.custom': '自定义（点 + 法向）',
    'workbench.mirror.point.x': '平面上一点 X（m）',
    'workbench.mirror.point.y': '平面上一点 Y（m）',
    'workbench.mirror.point.z': '平面上一点 Z（m）',
    'workbench.mirror.normal.x': '法向 NX',
    'workbench.mirror.normal.y': '法向 NY',
    'workbench.mirror.normal.z': '法向 NZ',
    'workbench.mirror.plane-hint': '法向是方向向量，任意非零即可（内部归一化）；X = 0 / Y = 0 / Z = 0 直接选快捷平面。',
    'workbench.mirror.copy-supports': '复制节点支座 / 局部坐标系（随副本节点）',
    'workbench.mirror.copy-loads': '复制引用副本构件的荷载条目',
    'workbench.mirror.add-to-groups': '副本加入原编组（默认不加入）',
    'workbench.mirror.apply': '镜像复制',
    'workbench.mirror.dialog-hint':
      '镜像只是复制方式：副本拿新 id、原件不动；框架交换 i/j（端部释放 / 偏心跟着换端）、面反转角点序；实体内镜像会被拒绝。一条命令 = 一步撤销。',
    'workbench.mirror.preview.idle': '选择平面后显示影响预览',
    'workbench.mirror.preview.pending': '正在计算影响预览…',
    'workbench.mirror.preview.base': '将新建 {members} 构件、{supports} 个带支座的节点、{loads} 荷载条目',
    'workbench.mirror.preview.links': '{count} 条连接',
    'workbench.mirror.preview.groups': '加入 {count} 处编组',
    'workbench.mirror.preview.skipped': '跳过 {count} 个锚点不在副本内的条目',
    'workbench.mirror.preview.asymmetric': '{count} 个非对称截面 warning（副本仍引用原截面）',
    'workbench.mirror.preview.separator': '；',
    'workbench.mirror.preview-unavailable': '当前宿主没有提供镜像复制预览（缺 previewMirror）。',
    'workbench.mirror.preview-failed': '影响预览失败',
    'workbench.mirror.blocked': '这次镜像复制会被拒绝：{message}',
    'workbench.mirror.apply-failed': '镜像复制失败',
    'workbench.mirror.applied': '已镜像复制 {members} 个构件、{supports} 个带支座的节点、{loads} 条荷载条目',
    'workbench.mirror.invalid-number': '{field} 必须是有限数值。',
    'workbench.mirror.normal-zero': '镜像平面的法向不能是零向量：没有确定的镜像面。',
    'workbench.mirror.empty-selection': '当前没有选中可镜像复制的对象：请先选构件或连接。',
    'workbench.mirror.blocked-empty': '先在视口或模型树选中构件 / 连接，再镜像复制。',
    'workbench.mirror.unavailable': '当前宿主没有提供镜像复制接口（缺 /api/struct/mirror-copy）。',
    'workbench.mirror.dialog-unavailable': '当前宿主没有提供对话框能力（缺 api.openDialog）。',
    'workbench.mirror.dialog-failed': '镜像复制窗口打不开：{message}',
    'workbench.mirror.document-failed': '读不到当前文档：{message}',
    'workbench.array.title-command': '阵列',
    'workbench.array.title': '阵列选中构件',
    'workbench.array.selection': '选中：{members} 个构件、{links} 条连接（阵列以构件为单位）',
    'workbench.array.kind': '阵列方式',
    'workbench.array.kind.linear': '线性（方向 + 间距）',
    'workbench.array.kind.circular': '圆形（中心 + 轴 + 总角度）',
    'workbench.array.direction': '方向',
    'workbench.array.direction.x': 'X 轴',
    'workbench.array.direction.y': 'Y 轴',
    'workbench.array.direction.z': 'Z 轴',
    'workbench.array.direction.custom': '自定义',
    'workbench.array.direction.x-vector': '方向 X',
    'workbench.array.direction.y-vector': '方向 Y',
    'workbench.array.direction.z-vector': '方向 Z',
    'workbench.array.direction-zero': '方向向量不能是零向量。',
    'workbench.array.spacing': '间距（米）',
    'workbench.array.spacing-zero': '间距不能是 0：所有副本会与原件完全重合。',
    'workbench.array.center': '旋转中心',
    'workbench.array.center.x': '中心 X',
    'workbench.array.center.y': '中心 Y',
    'workbench.array.center.z': '中心 Z',
    'workbench.array.axis': '旋转轴',
    'workbench.array.axis.x': 'X 轴',
    'workbench.array.axis.y': 'Y 轴',
    'workbench.array.axis.z': 'Z 轴',
    'workbench.array.axis.custom': '自定义',
    'workbench.array.axis.x-vector': '轴 X',
    'workbench.array.axis.y-vector': '轴 Y',
    'workbench.array.axis.z-vector': '轴 Z',
    'workbench.array.axis-zero': '旋转轴不能是零向量。',
    'workbench.array.total-angle': '总角度（度）',
    'workbench.array.total-angle-zero': '总角度不能是 0：所有副本会与原件完全重合。',
    'workbench.array.count': '副本份数（不含原件）',
    'workbench.array.count-hint': '生成的副本份数，原件不计入；上限 {max}。',
    'workbench.array.count-invalid': '副本份数必须是 ≥ 1 的整数。',
    'workbench.array.count-limit': '副本份数不能超过 {max}。',
    'workbench.array.limit-hint': '圆形角度步长 = 总角度 ÷ 份数；副本份数不含原件，上限 {max}。',
    'workbench.array.copy-supports': '每份副本复制节点支座 / 局部坐标系',
    'workbench.array.copy-loads': '每份副本复制荷载条目',
    'workbench.array.apply': '阵列',
    'workbench.array.dialog-hint': '每份副本都是完整的复制（新 id）；整批一条命令 = 一步撤销。',
    'workbench.array.preview.idle': '填写参数后显示影响预览',
    'workbench.array.preview.pending': '正在计算影响预览…',
    'workbench.array.preview.base': '将新建 {copies} 份副本：{members} 构件、{supports} 个带支座的节点、{loads} 荷载条目',
    'workbench.array.preview.links': '{count} 条连接',
    'workbench.array.preview.skipped': '跳过 {count} 个锚点不在副本内的条目',
    'workbench.array.preview.separator': '；',
    'workbench.array.preview-unavailable': '当前宿主没有提供阵列预览（缺 previewArray）。',
    'workbench.array.preview-failed': '影响预览失败',
    'workbench.array.blocked': '这次阵列会被拒绝：{message}',
    'workbench.array.apply-failed': '阵列失败',
    'workbench.array.applied': '已生成 {copies} 份副本（共 {members} 个构件）',
    'workbench.array.invalid-number': '{field} 必须是有限数值。',
    'workbench.array.empty-selection': '当前没有选中可阵列的构件：请先选构件。',
    'workbench.array.blocked-empty': '先在视口或模型树选中构件，再阵列。',
    'workbench.array.unavailable': '当前宿主没有提供阵列接口（缺 /api/struct/array）。',
    'workbench.array.dialog-unavailable': '当前宿主没有提供对话框能力（缺 api.openDialog）。',
    'workbench.array.dialog-failed': '阵列窗口打不开：{message}',
    'workbench.array.document-failed': '读不到当前文档：{message}',
    // ── 「指定」页（P7.3.2 / docs/ribbon-assign-tab.md）──────────────
    'workbench.assign.group.nodes': '指定',
    'workbench.assign.group.frames': '框架',
    'workbench.assign.group.surfaces': '面',
    'workbench.assign.group.solids': '体块',
    'workbench.assign.command.node-axes': '局部坐标系',
    'workbench.assign.command.node-coordinates': '坐标',
    'workbench.assign.command.node-constraints': '支座约束',
    'workbench.assign.command.joint-spring': '节点弹簧',
    'workbench.assign.command.joint-mass': '附加质量',
    'workbench.assign.command.frame-section': '截面',
    'workbench.assign.command.releases': '释放',
    'workbench.assign.command.orientation': '局部轴',
    'workbench.assign.command.segments': '细分',
    'workbench.assign.command.taper': '变截面',
    'workbench.assign.command.reverse-connection': '反转连接',
    'workbench.assign.command.reverse-surface-axes': '反转局部轴',
    'workbench.assign.command.surface-section': '截面',
    'workbench.assign.command.solid-section': '截面',
    'workbench.assign.solidSection.title': '指定体块截面',
    'workbench.assign.command.thickness': '厚度',
    'workbench.assign.command.surface-behavior': '行为',
    'workbench.assign.command.solid-hint': '提示',
    'workbench.assign.kind.frame': '框架',
    'workbench.assign.kind.surface': '面',
    'workbench.assign.kind.solid': '体块',
    'workbench.assign.kind.member': '构件',
    'workbench.assign.kind.frame-section': '框架截面',
    'workbench.assign.kind.surface-section': '面截面',
    'workbench.assign.kind.solid-section': '体块截面',
    'workbench.assign.kind.cable-section': '索截面',
    'workbench.assign.command.cable-section': '索截面',
    'workbench.assign.command.cable-prestrain': '预应变',
    'workbench.assign.cableSection.title': '指定索截面',
    'workbench.assign.cablePrestrain.title': '指定预应变',
    'workbench.assign.cablePrestrain.action': '指定预应变',
    'workbench.assign.cablePrestrain.value': '预应变 ε0',
    'workbench.assign.cablePrestrain.hint':
      '无量纲无应力应变 ε0；负值 = 预张（如 −0.002），留空 = 0（无预应力）。',
    'workbench.assign.cablePrestrain.invalid': '预应变必须是有限数（无量纲），留空表示 0。',
    'workbench.assign.cablePrestrain.range':
      '预应变必须 > −1：无应力长度 L0·(1+ε0) 在 ε0 ≤ −1 时为 0 或负。',
    'workbench.assign.cablePrestrain.done': '已把 {count} 根索的预应变设为 {value}。',
    'workbench.assign.disabled.frame': '先选择框架构件。',
    'workbench.assign.disabled.frame-cable': '先选择框架或索构件。',
    'workbench.assign.disabled.surface': '先选择面构件。',
    'workbench.assign.disabled.solid': '先选择体块构件。',
    'workbench.assign.disabled.cable': '先选择索构件（框架与索是两类对象）。',
    'workbench.assign.disabled.node': '先选择节点。',
    'workbench.assign.disabled.node-coordinate': '先选择一个节点。',
    'workbench.assign.disabled.node-coordinate-single':
      '一次只能修改一个节点坐标：当前选了 {count} 个节点，请只保留一个。',
    'workbench.assign.disabled.node-coordinate-missing':
      '选中的节点不在当前几何里（可能已被删除，或文档刚被修改）：请重新选择。',
    'workbench.assign.empty-selection': '当前选择里没有可指定的对象。',
    'workbench.assign.unknown-kind': '未知的指定对象类型。',
    'workbench.assign.apply': '应用到选中对象',
    'workbench.assign.lead': '已选 {count} 个{kind}，将{action}。',
    'workbench.assign.selection-count': '已选 {count} 个{kind}',
    'workbench.assign.invalid': '输入不完整或非法，请先修正。',
    'workbench.assign.submitting': '正在写入…',
    'workbench.assign.failed': '服务端拒绝了本次指定，但没有给出可读原因。',
    'workbench.assign.failed-with': '指定失败：{message}',
    'workbench.assign.reverse.surface.done': '已反转 {count} 个面的局部轴。',
    'workbench.assign.reverse.connection.done': '已反转 {count} 个框架/索的连接方向。',
    'workbench.assign.reverse.failed': '反转失败：{message}',
    'workbench.assign.no-fetch': '当前环境没有 fetch，无法写文档。',
    'workbench.assign.network-error': '写入失败（网络错误）：{message}',
    'workbench.assign.http-error': '写入失败（HTTP {status}），服务端没有给出可读原因。',
    'workbench.assign.dialog-unavailable':
      '当前宿主没有对话框能力（api.openDialog 缺失），无法打开指定对话框。',
    'workbench.assign.dialog-failed': '打开指定对话框失败：{message}',

    // 节点坐标（P166）
    'workbench.assign.nodeCoordinates.title': '修改节点坐标',
    'workbench.assign.nodeCoordinates.action': '按绝对坐标移动一个节点',
    'workbench.assign.nodeCoordinates.description':
      '已选节点 #{id}（当前 X {x} m · Y {y} m · Z {z} m），将按绝对坐标移动。',
    'workbench.assign.nodeCoordinates.axis.x': 'X 坐标',
    'workbench.assign.nodeCoordinates.axis.y': 'Y 坐标',
    'workbench.assign.nodeCoordinates.axis.z': 'Z 坐标',
    'workbench.assign.nodeCoordinates.hint':
      '单位米（文档 SI）。移动一个节点会同时移动所有共享该坐标的构件端点、面角点、体块顶点、Link / 刚性连接端点与孤立节点；节点编号不变，也不会新增孤立节点。提交一次 = 一步撤销。',
    'workbench.assign.nodeCoordinates.invalid': 'X / Y / Z 必须是有限的米数（可带小数）。',
    'workbench.assign.nodeCoordinates.unchanged': '坐标没有变化，未写入文档。',
    'workbench.assign.nodeCoordinates.done':
      '节点 #{id} 已移动到 X {x} m · Y {y} m · Z {z} m（一步撤销）。',
    'workbench.assign.nodeCoordinates.missing': '当前选择没有可修改的节点（可能已不在文档里）。',

    // 变截面（P166）
    'workbench.assign.taper.title': '指定变截面',
    'workbench.assign.taper.action': '指定 i / j 端截面与插值方式',
    'workbench.assign.taper.i-section': 'i 端截面',
    'workbench.assign.taper.j-section': 'j 端截面',
    'workbench.assign.taper.kind': '插值方式',
    'workbench.assign.taper.kind.linear': '线性插值',
    'workbench.assign.taper.kind.stepped': '阶梯（取下侧桩号）',
    'workbench.assign.taper.segments': '每两桩号细分',
    'workbench.assign.taper.segments-unit': '{count} 段',
    'workbench.assign.taper.segments-unit-label': '段/区间',
    'workbench.assign.taper.segments-hint':
      '{min}–{max} 的整数（每两个桩号之间的细分份数）；缺省 {default}。',
    'workbench.assign.taper.clear': '清除变截面（回到常截面 sectionId）',
    'workbench.assign.taper.hint':
      '变截面按 at=0（i 端）与 at=1（j 端）两个桩号定义；确认后 taper 生效并**覆盖**构件当前的 sectionId（不删除该引用，校验器会提示它不生效）。',
    'workbench.assign.taper.none': '当前文档没有框架截面；请先在「定义」页新建框架截面。',
    'workbench.assign.taper.invalid-section': 'i / j 端都必须选择一个存在的框架截面。',
    'workbench.assign.taper.invalid-segments': '细分份数必须是 {min}–{max} 的整数。',
    'workbench.assign.taper.current-none': '当前：常截面 #{id}',
    'workbench.assign.taper.current-taper':
      '当前：i #{i} → j #{j} · {kind} · {segments} 段/区间',
    'workbench.assign.taper.done':
      '已对 {count} 个框架指定变截面（i #{i} → j #{j}，{kind}，{segments} 段/区间）。',
    'workbench.assign.taper.cleared': '已对 {count} 个框架清除变截面（回到常截面 sectionId）。',

    // 端部释放
    'workbench.assign.releases.title': '指定端部释放',
    'workbench.assign.releases.action': '指定两端释放',
    'workbench.assign.releases.dof': '自由度',
    'workbench.assign.releases.end-i': 'i 端',
    'workbench.assign.releases.end-j': 'j 端',
    'workbench.assign.releases.hinge-both': '两端铰接（rv + rw）',
    'workbench.assign.releases.clear': '清除全部释放',
    'workbench.assign.releases.hint':
      '勾选 = 该端释放该自由度；两端同时释放同名平动 / 扭转会构成机构，确认前会拦下。' +
      '一次确认对全部选中构件生效，可一步撤销。',
    'workbench.assign.releases.mechanism':
      '两端同时释放 {dof} 会构成机构：请只释放一端，或改用 rv / rw（标准铰）。',
    'workbench.assign.releases.done': '已对 {count} 个框架指定：{value}',
    'workbench.assign.releases.cleared': '清除释放（两端固接）',
    'workbench.assign.releases.none': '两端固接（无释放）',

    // 局部轴（β + 端部偏心）
    'workbench.assign.orientation.title': '指定局部轴',
    'workbench.assign.orientation.action': '指定 β 与端部偏心',
    'workbench.assign.orientation.beta': 'β（度）',
    'workbench.assign.orientation.end.i': 'i 端',
    'workbench.assign.orientation.end.j': 'j 端',
    'workbench.assign.orientation.hint':
      '偏心按局部 u / v / w 输入（mm）；提交时按每根构件自己的局部系换算成文档的全局偏移。',
    'workbench.assign.orientation.mixed':
      '已选多个构件：对话框回显第一根的值，确认后全部改为同一组局部值。',
    'workbench.assign.orientation.done': '已对 {count} 个框架指定 β / 端部偏心。',

    // 细分
    'workbench.assign.segments.title': '指定细分段数',
    'workbench.assign.segments.action': '指定细分段数',
    'workbench.assign.segments.value': '细分段数',
    'workbench.assign.segments.hint': '1–64 的整数；1 表示不细分。',
    'workbench.assign.segments.invalid': '细分段数必须是 {min}–{max} 的整数。',
    'workbench.assign.segments.done': '已对 {count} 个框架指定 {value} 段。',

    // 截面
    'workbench.assign.frameSection.title': '指定框架截面',
    'workbench.assign.surfaceSection.title': '指定面截面',
    'workbench.assign.section.value': '截面',
    'workbench.assign.section.hint': '只列出该构件种类可用的截面（框架 / 面各一组 id 空间）。',
    'workbench.assign.section.none': '当前文档没有可用的{kind}；请先在「定义」页新建。',
    'workbench.assign.section.invalid': '请选择一个截面。',
    'workbench.assign.section.done': '已对 {count} 个构件指定截面 #{id}。',
    'workbench.assign.section-option': '#{id} {name} {dimensions}',

    // 材料

    // 面行为
    'workbench.assign.surfaceBehavior.title': '指定面行为',
    'workbench.assign.surfaceBehavior.value': '面行为',
    'workbench.assign.surfaceBehavior.action': '指定面行为（壳 / 板 / 膜 / 只导荷）',
    'workbench.assign.surfaceBehavior.done': '已对 {count} 个面指定面行为：{behavior}。',

    // 面厚度
    'workbench.assign.thickness.title': '指定面厚度',
    'workbench.assign.thickness.action': '指定面截面厚度',
    'workbench.assign.thickness.value': '厚度',
    'workbench.assign.thickness.targets':
      '覆盖 {sections} 个面截面定义（共 {surfaces} 个面）；{skipped} 个面引用的不是面截面，会跳过。',
    'workbench.assign.thickness.none':
      '选中的面都没有可编辑的面截面厚度（引用了框架截面或没有截面）；请先在「定义」页确认截面。',
    'workbench.assign.thickness.done': '已把 {sections} 个面截面的厚度改为 {value} mm。',
    'workbench.assign.thickness.history': '指定面厚度（{count} 个截面）',

    // 支座
    'workbench.assign.support.invalid-mask': '约束组合非法（0–63 的整数掩码）。',
    'workbench.assign.support.preset.fixed': '固定',
    'workbench.assign.support.preset.pinned': '铰接',
    'workbench.assign.support.preset.roller': '滚动',
    'workbench.assign.support.preset.custom': '自定义',
    'workbench.assign.joint.none': '当前选择没有节点：先选中节点。',
    'workbench.assign.jointCsys.title': '指定节点局部坐标系',
    'workbench.assign.jointCsys.action': '指定节点局部坐标系',
    'workbench.assign.jointCsys.clear': '清除局部坐标系（跟随全局）',
    'workbench.assign.jointCsys.done': '已对 {count} 个节点指定局部坐标系。',
    'workbench.assign.jointCsys.history': '指定节点局部坐标系（{count} 个）',
    'workbench.assign.jointSupport.title': '指定节点支座',
    'workbench.assign.jointSupport.action': '指定节点支座约束',
    'workbench.assign.jointSupport.preset': '预设',
    'workbench.assign.jointSupport.clear': '清除支座（自由节点）',
    'workbench.assign.jointSupport.done': '已对 {count} 个节点指定支座。',
    'workbench.assign.jointSupport.history': '指定节点支座（{count} 个）',
    'workbench.assign.support.spring-note':
      '弹簧（{dofs}）在「节点弹簧」里编辑；本对话框只改预设 / 固定自由度。',
    'workbench.assign.support.spring-conflict':
      '自由度 {dofs} 已在「节点弹簧」里设了刚度，不能再在这里固定：请二选一（先清掉弹簧，或取消勾选）。',

    // 结点弹簧（与支座独立的指定命令）
    'workbench.assign.jointSpring.title': '指定节点弹簧',
    'workbench.assign.jointSpring.action': '指定节点弹簧刚度',
    'workbench.assign.jointSpring.hint':
      '0 或留空 = 不设弹簧；平动 N/m、转动 N·m/rad。清空全部弹簧后，只靠弹簧约束的支座会被移除（节点回到自由）。',
    'workbench.assign.jointSpring.mixed': '已选节点的弹簧刚度不一致：确认后统一为下列值。',
    'workbench.assign.jointSpring.fixed-note':
      '节点已固定 {dofs}：这些自由度不能再加弹簧；请先在「支座」里释放。',
    'workbench.assign.jointSpring.conflict':
      '自由度 {dofs} 已在「支座」里固定，不能再加弹簧：请二选一（先在「支座」里释放，或把该刚度改为 0）。',
    'workbench.assign.jointSpring.invalid': '弹簧刚度必须是 6 个有限非负数（0 / 留空 = 不设）。',
    'workbench.assign.jointSpring.noop': '该节点没有弹簧，无需清除。',
    'workbench.assign.jointSpring.done': '已更新 {count} 个节点的弹簧。',
    'workbench.assign.jointSpring.history': '指定节点弹簧（{count} 个）',
    // 节点附加质量（设备 / 水箱；与质量源分离的结点属性）
    'workbench.assign.jointMass.title': '指定节点附加质量',
    'workbench.assign.jointMass.action': '指定节点附加质量（kg / kg·m²）',
    'workbench.assign.jointMass.hint':
      '留空 / 0 = 不设该分量；6 个分量全为 0 表示清除。前三个是平动质量 kg，后三个是转动惯量 kg·m²；对所有模态 / 时程 / 反应谱工况生效。',
    'workbench.assign.jointMass.mixed': '已选节点的附加质量不一致：确认后统一为下列值。',
    'workbench.assign.jointMass.invalid': '质量 / 转动惯量必须是 6 个有限非负数（0 / 留空 = 0）。',
    'workbench.assign.jointMass.noop': '该节点没有附加质量，无需清除。',
    'workbench.assign.jointMass.done': '已更新 {count} 个节点的附加质量。',
    'workbench.assign.jointMass.history': '指定节点附加质量（{count} 个）',

    // 体块分析提示（只读）
    'workbench.assign.solid.title': '体块单元 / 分析提示',
    'workbench.assign.solid.headline': '体块单元类型由分析路径决定，不能在这里指定。',
    'workbench.assign.solid.hint.none': '没有选中体块。',
    'workbench.assign.solid.hint.body': '已选 {count} 个体块：{types}',
    'workbench.assign.solid.hint.analysis':
      'hex8 / tet4 由顶点数决定；几何非线性用 hex8-tl，材料非线性用 hex8-j2。要改单元类型请改分析工况。',

    // 属性面板只读引导（编辑入口在「指定」页）
    'workbench.properties.goto-assign': '去「指定」修改',
    'workbench.properties.goto-assign-hint':
      '属性面板只读；选择对象后到「指定」页修改截面、材料、端部释放、局部轴、细分、面行为与支座。',
    'workbench.properties.goto-assign-unavailable':
      '当前宿主没有功能区，无法切换到「指定」页。',
    'workbench.properties.releases': '端部释放',
    'workbench.properties.releases.none': '两端固接（无释放）',
    'workbench.properties.releases.value': 'i：{i}；j：{j}',
    'workbench.properties.axes': '局部坐标轴',
    'workbench.properties.axes.none': '跟随全局',
    "workbench.auto.f990b42c32": "节点 #{p0}",
    "workbench.auto.4cbd4d998a": "刚性连接：当前宿主没有提供写入口（缺 source.saveRigidLink）。",
    "workbench.auto.62da9a3502": "请确认宿主已升级 /api/struct/rigid-links。",
    "workbench.auto.6fe6b556db": "刚性连接窗口打不开：{p0}",
    "workbench.auto.f7daa3df82": "文档里可作刚性连接端点的锚点不足 2 个：请先建构件 / 体块（或 Link），",
    "workbench.auto.32226437c7": "刚性连接的两端必须落在已有节点上。",
    "workbench.auto.01cc022859": "编辑刚性连接 #{p0}",
    "workbench.auto.723f312783": "新建刚性连接",
    "workbench.auto.b91824502c": "刚性连接还没有保存，确定关闭？",
    "workbench.auto.89815dec0d": "未保存的刚性连接",
    "workbench.auto.d57c42ec45": "关闭会丢弃这次编辑；已经保存的连接不受影响。",
    "workbench.auto.42b87380f4": "放弃编辑",
    "workbench.auto.71d0eaf8bd": "两端选的是同一个节点：自连接 u = u 无作用。共用节点本来就是刚接，不需要再建刚性连接。",
    "workbench.auto.2e16bd7d97": "有一端是体块，却显式绑定了转动自由度：实体没有转动刚度，这**不会传递弯矩**，仍等价于铰接。",
    "workbench.auto.eb6d5d3e4d": "请改成「只平动 3」或「自动」。",
    "workbench.auto.69489629a1": "实体-框架的刚性连接**只能约束平动**，不产生弯矩传递（实体无转动刚度）。",
    "workbench.auto.f96560baa6": "设计假定是刚接时，弯矩需要多点运动学 MPC（θ = (u_a − u_b)/h）。",
    "workbench.auto.9326c33ca7": "未保存",
    "workbench.auto.2884b41fca": "保存失败，但服务端没有给出原因。",
    "workbench.auto.df11335a48": "刚性连接已保存",
    "workbench.auto.645697c3a9": "刚性连接编辑器不可用：当前宿主没有对话框能力。",
    "workbench.auto.db1991f5a7": "删除刚性连接",
    "workbench.auto.4ea3ed8d66": "可以用撤销恢复。",
    "workbench.auto.8b640daf84": "删除",
    "workbench.auto.b2198a2cff": "删除刚性连接需要宿主提供写入口（缺 source.saveRigidLink）；请确认宿主已升级。",
    "workbench.auto.0f5723204e": "删除失败：服务端没有给出原因。",
    "workbench.auto.8cac165fa6": "删除刚性连接失败：{p0}",
    "workbench.auto.a34c8f772a": "固结（Fixed）",
    "workbench.auto.b8e6ea4bee": "有效刚度 ke",
    "workbench.auto.2f89629cc0": "有效阻尼 ce",
    "workbench.auto.04e235f602": "非线性（Nonlinear）",
    "workbench.auto.a7533559db": "非线性刚度 k",
    "workbench.auto.a0e4c9ad31": "黏滞系数 C",
    "workbench.auto.f3402e9540": "速度指数 α",
    "workbench.auto.6d20ae26c3": "力-位移曲线（每行：位移, 力）",
    "workbench.auto.0b307875b1": "滞回模型",
    "workbench.auto.b34587c2b6": "初始开口",
    "workbench.auto.7138750671": "屈服强度 Fy",
    "workbench.auto.5da9faff6b": "屈服后刚度比 α",
    "workbench.auto.8b4cc6bb4c": "屈服指数 n",
    "workbench.auto.ad07a13eb6": "刚度退化",
    "workbench.auto.5e5249d61f": "强度退化",
    "workbench.auto.0bc71d9fb8": "摩擦摆半径 R",
    "workbench.auto.8c6d46c09f": "慢速摩擦系数 μ_slow",
    "workbench.auto.1698af168b": "快速摩擦系数 μ_fast",
    "workbench.auto.9512c43f39": "速率参数",
    "workbench.auto.b251af1578": "抗拔（Uplift）",
    "workbench.auto.25891f5779": "抗拔间隙",
    "workbench.auto.80b426fa99": "抗拉刚度",
    "workbench.auto.4999ff9fc6": "抗拉屈服强度",
    "workbench.auto.637afef354": "第 {p0} 行必须恰好有 2 个数：位移, 力。",
    "workbench.auto.67622217b8": "第 {p0} 行的位移 / 力必须是有限数。",
    "workbench.auto.1d5c69c05a": "第 {p0} 行的位移 {p1} 必须严格大于前一点 {p2}。",
    "workbench.auto.6ccd3ea3de": "6×6 矩阵必须恰好 36 个数（行主序），当前 {p0} 个。",
    "workbench.auto.5a3a3d4c38": "6×6 矩阵的每个元素都必须是有限数。",
    "workbench.auto.a27dfb256d": "6×6 矩阵必须对称：第 ({p0},{p1}) 项 {p2} ≠ ({p3},{p4}) 项 {p5}。",
    "workbench.auto.d99cf1c8d7": "连接属性副本",
    "workbench.auto.11ed043c6f": "{p0} 副本",
    "workbench.auto.0a1c13e628": "连接属性名称不能为空。",
    "workbench.auto.8eb520f45f": "连接属性名称「{p0}」已存在，请换一个名字。",
    "workbench.auto.786b543498": "连接属性类型必须是 {p0} 之一。",
    "workbench.auto.7793fbcb59": "{p0} 必须是 {p1} 个有限数。",
    "workbench.auto.a14f37d302": "{p0}：{p1} 必填且必须是非负有限数（线性分析使用有效刚度）。",
    "workbench.auto.1ce6d384c3": "{p0}：{p1} 必须是非负有限数。",
    "workbench.auto.3a4d8d7fca": "{p0}：{p1} 必须是 {p2} 之一。",
    "workbench.auto.467f496d55": "{p0}：{p1} 必须是有限数。",
    "workbench.auto.68a47d7f45": "{p0} 缺少 {p1}：{p2}",
    "workbench.auto.1cb344e70b": "{p0}类型需要非线性刚度。",
    "workbench.auto.d8f6ae5a61": "{p0}类型需要初始间隙。",
    "workbench.auto.30ae74b3f9": "黏滞阻尼器需要阻尼系数。",
    "workbench.auto.eb94fe089e": "塑性（Wen）类型需要屈服强度。",
    "workbench.auto.552911966b": "{p0}类型需要摩擦摆半径。",
    "workbench.auto.406f15541b": "{p0} 缺少摩擦系数：至少需要填写慢、快摩擦系数之一。",
    "workbench.auto.9dbaf8d2a0": "{p0} 缺少曲线：{p1}类型需要至少 2 个点的力-位移曲线。",
    "workbench.auto.37f779d083": "{p0} 的曲线只有 {p1} 个点，至少需要 2 个。",
    "workbench.auto.18f4415f47": "除 {p0} 外，连接属性至少需要一个启用的自由度。",
    "workbench.auto.afd4726529": "{p0} 需要 6×6 对称刚度矩阵（36 个数）。",
    "workbench.auto.7e491b555c": "{p0} 必须是 JSON 对象。",
    "workbench.auto.2994333898": "{p0} 不是合法 JSON：{p1}",
    "workbench.auto.acd5d21088": "{p0}类型六个方向的有效刚度全为 0（也没有固结方向）：至少给一个方向非零刚度。",
    "workbench.auto.3db0165321": "曲线：{p0} 个点",
    "workbench.auto.d7ca22ec9a": "方向 {p0}",
    "workbench.auto.cef8acc011": "{p0} 个频率（{p1} Hz）",
    "workbench.auto.4aa98c27b5": "属性 #{p0}（不在文档中）",
    "workbench.auto.16a029b2eb": "每行 `位移, 力`；位移必须严格升序（m / rad、N / N·m）。",
    "workbench.auto.27a203cc43": "表格 {p0} 点",
    "workbench.auto.0fc91fce52": "时程函数的 a 必须是有限数。",
    "workbench.auto.608dd90ebd": "时程函数的 b 必须是有限数。",
    "workbench.auto.ed5b050cfb": "时程函数曲线预览",
    "workbench.auto.136cebc3ef": "未应用的修改",
    "workbench.auto.84996bcbfb": "继续会丢弃当前表单里的改动。",
    "workbench.auto.8968277972": "丢弃修改",
    "workbench.auto.89dfaf8441": "删除时程函数",
    "workbench.auto.c0717af248": "被时程荷载引用时服务端会拒绝并说明引用位置。可以用撤销恢复。",
    "workbench.auto.a44a23939a": "{p0} · {p1} 点",
    "workbench.auto.6bbff89e66": " · 被 {p0} 个工况引用",
    "workbench.auto.3ce117d52b": "荷载组合有未保存的修改，确定关闭？",
    "workbench.auto.389bb91670": "请选择…",
    "workbench.auto.7cebe62e54": "（空）",
    "workbench.auto.5fa595a313": "（会被施加两次）；请先清除旧定义。",
    "workbench.auto.22345c8d20": "清除旧版阶段参数",
    "workbench.auto.a0b7bbec57": "清除后该工况的阶段参数按新结构重填；可以用撤销恢复。",
    "workbench.auto.8ac284da9f": "清除",
    "workbench.auto.d75947812f": "{p0} 点）",
    "workbench.auto.99d0951425": "#{p0}（{p1} 根）",
    "workbench.auto.14f0bfcbc1": "确定删除工况「{p0}」的结果？",
    "workbench.auto.9747d8f25e": "结果已过期：请重新求解以更新状态",
    "workbench.auto.cacfcc3f7f": "尚未求解",
    "workbench.auto.8140b7eeac": "结果已过期，请重新求解",
    "workbench.auto.3e33bd5e93": "结果里没有已完成的工况或组合（未完成 / 未运行的工况请到右栏「工况树」查看）",
    "workbench.auto.36448f67e8": "当前宿主没有对话框能力（api.openDialogShell / api.openDialog）：",
    "workbench.auto.8885e0db3a": "请在客户端插件 facade 上转发平台对话框能力。",
    "workbench.auto.7cb7061768": "面板 {p0} 缺少 render 函数：无法渲染任何内容。",
    "workbench.auto.12370f2198": "当前外壳不支持区域（context.region 缺失），面板声明的区域「{p0}」不可用。",
    "workbench.auto.f3cbd6bc0d": "区域「{p0}」挂载失败：{p1}",
    "workbench.auto.4c524fe511": "面板渲染失败：{p0}",
    "workbench.auto.5604fbb916": "当前宿主没有对话框能力（api.openDialogShell / api.openDialog）：无法打开截面分析窗口。",
    "workbench.auto.5cd1863c37": "截面分析对话框缺少正文宿主（handle.body）：宿主实现不完整。",
    "workbench.auto.11b9a8bdb0": "修改尚未应用，确定关闭？",
    "workbench.auto.6e4681b688": "关闭会丢弃本次编辑；已经保存的内容不受影响。",
    "workbench.auto.668fee0e66": "放弃修改",
    "workbench.auto.a3e991ac10": "新建",
    "workbench.auto.619301080a": "复制",
    "workbench.auto.56ecb50370": "未应用",
    "workbench.auto.f5777f8f08": "还没有定义，点「新建」创建。",
    "workbench.auto.a6c90176ee": "材料定义：结构工作台数据源没有定义编辑能力（缺 definitions / saveMaterial）。",
    "workbench.auto.bb5dd0f028": "请确认宿主已升级 /api/struct/definitions，并给 api.structWorkbench 接上定义命令客户端。",
    "workbench.auto.6f9099f7e0": "定义材料",
    "workbench.auto.c4da5b3b9d": "材料",
    "workbench.auto.1c512ee64a": "+ 新建",
    "workbench.auto.4f12bad981": "如 C30 / Q355",
    "workbench.auto.d025ce1103": "如 C30 / Q355 / HRB400",
    "workbench.auto.7691da423e": "留空 = 规范插件按牌号 / 材料种类查表；填写时按显式设计强度覆盖。",
    "workbench.auto.a199dc9806": "从库导入…",
    "workbench.auto.78b18085cc": "物理属性（驱动分析）",
    "workbench.auto.c7fb8a4476": "弹性模量 E",
    "workbench.auto.b829dd608c": "泊松比 ν",
    "workbench.auto.aaf5c02777": "密度 ρ",
    "workbench.auto.749c912e17": "线膨胀系数 α",
    "workbench.auto.a0fb3bf014": "温度荷载缺省取这里的 α（1/℃）。留空 = 该材料不参与温度作用。",
    "workbench.auto.35c0e02ec5": "设计强度（按材料种类显示；可选）",
    "workbench.auto.399c297a0c": "设计强度只供规范验算使用；弹性求解不读它。留空时规范插件按 grade 查表。",
    "workbench.auto.39eabc09a8": "名称",
    "workbench.auto.c30e3dcff0": "种类",
    "workbench.auto.43d3bb2fea": "牌号 grade",
    "workbench.auto.7857db6eb9": "规范牌号（C30 / Q355 / HRB400）。设计规范按它查强度设计值；留空则验算按材料种类给默认口径。",
    "workbench.auto.819aa95c75": "修改尚未应用，确定丢弃？",
    "workbench.auto.9c934c6f90": "新定义：保存后才会被截面引用。",
    "workbench.auto.682f534c3b": "被 {p0} 条截面 / 构件引用。",
    "workbench.auto.727f9f2852": "已保存材料 {p0}（Ctrl+Z 撤销）",
    "workbench.auto.312b1d1eac": "确定删除材料「{p0}」？",
    "workbench.auto.d199fd3189": "删除材料",
    "workbench.auto.5b2c3df24b": "被截面引用时服务端会拒绝并说明引用位置；可以用撤销恢复。",
    "workbench.auto.14a763979b": "删除失败，但服务端没有给出原因。",
    "workbench.auto.c38b5f7869": "已删除材料 {p0}（Ctrl+Z 撤销）",
    "workbench.auto.745c005480": "当前宿主没有提供库接口（缺 libraries / importDefinition），无法从库导入。",
    "workbench.auto.56d7246b91": "读取库清单失败。",
    "workbench.auto.d21ffdcb6e": "当前 profile 没有装配可用的材料库插件（如 @building-in-one/bio-plugin-library-cn），",
    "workbench.auto.28b79cd3dd": "所以「从库导入」没有条目可选。",
    "workbench.auto.ecc0279e06": "导入",
    "workbench.auto.01a36a9db7": "导入失败，但服务端没有给出原因。",
    "workbench.auto.bf0272b3d6": "已从库导入材料 #{p0}（Ctrl+Z 撤销）",
    "workbench.auto.0efda1de53": "正在读取定义…",
    "workbench.auto.1552353b21": "读取定义失败：{p0}",
    "workbench.auto.60e080c239": "请确认 pnpm run build 之后重启演示服务。",
    "workbench.auto.e5ff66ebd1": "截面定义：结构工作台数据源没有定义编辑能力（缺 definitions / saveSection）。",
    "workbench.auto.6aecd49979": "如 体块 A",
    "workbench.auto.3add02018f": "如 主索 φ50",
    "workbench.auto.8d507e19f3": "如 板 120",
    "workbench.auto.7ff4107151": "如 KL-1 300×600",
    "workbench.auto.7253bb6d22": "模板",
    "workbench.auto.dca101113c": "模板决定 part 的构成。uniform 模板只有一个 part；SRC / CFST 是固定组合，不能再增删 part。",
    "workbench.auto.5121b511eb": "厚度 t",
    "workbench.auto.19a3c72ce1": "壳只用厚度：膜刚度 E·t、弯曲刚度 E·t³/(12(1−ν²))。材料在下面的 part 里选。",
    "workbench.auto.229bee535e": "预张应变 εx",
    "workbench.auto.6da7069d21": "面内无应力应变（无量纲），**负值 = 预张**；留空 = 0。只对「张拉膜（只拉）」生效。",
    "workbench.auto.bf15629300": "等双轴预张 εx = εy = −ε 时单位宽度预张力 N₀ = E·t·ε/(1−ν)。",
    "workbench.auto.44a25a2dd3": "预张应变 εy",
    "workbench.auto.70d06d6d0b": "同 εx：无量纲无应力应变，负值 = 预张；留空 = 0。",
    "workbench.auto.a9188b302b": "面积 A",
    "workbench.auto.ebd336118b": "索只受轴力，A 是唯一的几何量（无 I / J）。存储仍按 m²。",
    "workbench.auto.855b1c4cb1": "v8 的截面由 parts 组成：每个 part 自己引用材料，构件只引用截面（没有构件级材料）。",
    "workbench.auto.9335dea26e": "特性预览（parts 换算截面）",
    "workbench.auto.3986c57905": "组合元数据",
    "workbench.auto.296a8ae457": "组合类型",
    "workbench.auto.2388e350d8": "类型由模板决定：SRC 型钢混凝土 / CFST 圆管或方管混凝土。本阶段不做规范验算。",
    "workbench.auto.50edbaeb9a": "参考材料",
    "workbench.auto.91f43937d7": "换算截面以它的 E 为基准；留空 = 用混凝土 part 的材料。",
    "workbench.auto.790118865d": "规范 code",
    "workbench.auto.0b566b965f": "仅作为标注保存（如 GB 50936 / JGJ 138），本阶段不据此做任何规则校验；可留空。",
    "workbench.auto.75cb320f24": "约束 confinement",
    "workbench.auto.2c576517f2": "只保存文本（如 圆钢管约束 / 方钢管约束）；留空允许，本阶段不做规范判定。",
    "workbench.auto.53ed85160d": "滑移 slip",
    "workbench.auto.6f9054f47a": "只保存文本（如 完全组合 / 滑移）；留空允许，本阶段不做规范判定。",
    "workbench.auto.624e9175ed": "parts（几何 + 材料）",
    "workbench.auto.894b06fa08": "输入单位：m；预览中的尺寸标注为 mm。",
    "workbench.auto.83ae186a4b": "特性",
    "workbench.auto.3b59a7d9eb": "面 {p0}",
    "workbench.auto.f0381791dd": "请选择材料…",
    "workbench.auto.b20b046f79": "已缺失（#{p0}）",
    "workbench.auto.776870d12e": "共 {p0} 根（{p1} 层 × 每层 {p2} 根），positions 自动生成。",
    "workbench.auto.07ea27ff23": "填写层数 / 每层根数 / 直径 / 保护层后自动生成钢筋位置。",
    "workbench.auto.9da08b9aff": "体块截面只有材料引用：E / ν / density 全部来自这块材料，没有 A/Iv/Iw。",
    "workbench.auto.def9e672e8": "索的 E / density 全部来自这块材料；截面本身只有面积 A（无 I / J）。",
    "workbench.auto.03c4fbe3d5": "面截面的 part 用这块材料；构件不再另选材料。",
    "workbench.auto.a9eb96ce8b": "角色按材料种类自动判断（{p0}）。",
    "workbench.auto.0fc9fafe42": "这个 part 的 role = {p0}（{p1}），只列出兼容的材料。",
    "workbench.auto.68ccdc3c21": "下翼缘与上翼缘相同（联动）",
    "workbench.auto.d0a359986d": "翼缘联动",
    "workbench.auto.90279d0e11": "勾选时下翼缘宽 / 厚自动等于上翼缘；取消后可分别输入（v10 腹板净高 = h − 上翼缘厚 − 下翼缘厚）。",
    "workbench.auto.654a69c5e9": "保护层从混凝土边缘量到最外排钢筋表面；层数 × 每层根数沿内缩矩形网格自动布置。",
    "workbench.auto.8175dbc585": "层数 ≥ 2（上下排钢筋）；「－ / ＋」即删 / 加一层，positions 自动重算。",
    "workbench.auto.3d67031ef2": "每层根数；层数 × 每层根数 = 总根数（positions.length = barCount）。",
    "workbench.auto.4c9e29c6a0": "纵筋直径；截面面积与惯性矩按每根钢筋的圆截面累加。",
    "workbench.auto.e4d7f11ae3": "偏置 y",
    "workbench.auto.b2966e5e66": "型钢形心相对混凝土形心的横向偏置（m，可正可负）；0 = 形心重合。",
    "workbench.auto.b4f816a945": "偏置 z",
    "workbench.auto.bbed694d4b": "型钢形心相对混凝土形心的竖向偏置（m，可正可负）；0 = 形心重合。",
    "workbench.auto.dc63f37908": "没有可用于 role={p0} 的材料；请先在「定义 → 材料」新建（种类要匹配）。",
    "workbench.auto.b02244fe6a": "体块截面",
    "workbench.auto.1947fc51cc": "索截面（材料 + 面积）",
    "workbench.auto.a27696b729": "面截面（只认厚度）",
    "workbench.auto.448d4e80d5": "参数不完整，无法计算截面特性。",
    "workbench.auto.cb00f20387": "新定义：保存后才会被构件引用。",
    "workbench.auto.2d9b7fe933": "被 {p0} 根构件引用。",
    "workbench.auto.143cea39d5": "默认（混凝土 part 的材料）",
    "workbench.auto.a9bc5b5dcd": "对话框已关闭",
    "workbench.auto.e6d32643a8": "未知原因",
    "workbench.auto.ceb8dba036": "体块截面只有材料引用，请先在宿主桥接 saveSolidSection 后再保存。",
    "workbench.auto.e174713527": "已保存，但读取定义失败：{p0}",
    "workbench.auto.9ea325a399": "已保存截面 {p0}（Ctrl+Z 撤销）",
    "workbench.auto.a1260caeac": "确定删除截面「{p0}」？",
    "workbench.auto.73651d3ab0": "删除截面",
    "workbench.auto.bfa808c6cc": "被构件引用时服务端会拒绝并说明引用位置；可以用撤销恢复。",
    "workbench.auto.f658d7ac63": "已删除，但读取定义失败：{p0}",
    "workbench.auto.a9e18759a0": "已删除截面 {p0}（Ctrl+Z 撤销）",
    "workbench.auto.8e9a49caad": "当前截面类别不支持从库导入。",
    "workbench.auto.41902b7efe": "当前 profile 没有装配可用的截面库插件（如 @building-in-one/bio-plugin-library-cn），",
    "workbench.auto.68fa7f1921": "已导入，但读取定义失败：{p0}",
    "workbench.auto.ce9cacf740": "已从库导入截面 #{p0}（Ctrl+Z 撤销）",
    "workbench.auto.5fcc2a3cb9": "新材料-副本",
    "workbench.auto.890002e9bb": "{p0}-副本",
    "workbench.auto.0d57561b62": "材料名称不能为空。",
    "workbench.auto.17c6cb1e68": "材料名称「{p0}」已存在，请换一个名字。",
    "workbench.auto.af0593d450": "材料种类必须是{p0}之一。",
    "workbench.auto.a70bc74685": "牌号必须配合材料种类填写。",
    "workbench.auto.d279f989ce": "弹性模量 E 必填（GPa，必须为正）。",
    "workbench.auto.b5002c2e4a": "弹性模量 E 必须为正（GPa），当前 {p0}。",
    "workbench.auto.ef1e0fdab1": "泊松比 ν 必填（(−1, 0.5) 内的有限数）。",
    "workbench.auto.a6994cc168": "泊松比 ν 必须在 (−1, 0.5) 之间，当前 {p0}。",
    "workbench.auto.d6b5f5f4aa": "密度 ρ 必填（kN/m³，非负；0 = 无质量 / 不自重）。",
    "workbench.auto.8dca83748d": "密度 ρ 必须是非负数（kN/m³），当前 {p0}。",
    "workbench.auto.f86fbae235": "线膨胀系数 α 必须是有限的非负数（1/℃），当前 {p0}。",
    "workbench.auto.863296192d": "{p0} 必须是有限的非负数（MPa），当前 {p1}。",
    "workbench.auto.e37a9699c5": "新截面-副本",
    "workbench.auto.257a9cbfb4": "截面名称不能为空。",
    "workbench.auto.d1cc44bb33": "截面名称「{p0}」已存在，请换一个名字。",
    "workbench.auto.8b91b4d30f": "体块截面必须选择材料（体块的 E / ν / density 全部来自它）。",
    "workbench.auto.8abc8cf49a": "材料 #{p0} 不存在，请重新选择。",
    "workbench.auto.756566ad23": "索截面必须选择材料（E / density 全部来自材料引用，索没有独立的本构参数）。",
    "workbench.auto.5113b42e80": "索截面面积必填（mm²，必须为正）。",
    "workbench.auto.13d8ccc6bb": "索截面面积必须为正（mm²），当前 {p0}。",
    "workbench.auto.acefdbef72": "面截面必须选择材料（膜刚度 E·t 与弯曲刚度 E·t³ 都要 E）。",
    "workbench.auto.7a02fe6031": "面截面厚度必填（mm，必须为正）。",
    "workbench.auto.209e445475": "面截面厚度必须为正（mm），当前 {p0}。",
    "workbench.auto.6b010fad23": "张拉膜预张力 {p0} 必须是有限数（无量纲应变，负值 = 预张）。",
    "workbench.auto.564e5cc78e": "张拉膜预张力 {p0} 必须 > −1（−1 对应零尺寸的无应力构形）。",
    "workbench.auto.bcd1c9781f": "ε={p0}（负 = 预张）",
    "workbench.auto.2f6c46a7a3": "预张应变 ε",
    "workbench.auto.14c6b56b7a": "自定义轮廓（polygon）在 v8 暂不支持：请改用矩形 / 圆 / 管 / H / T / 槽钢 / 角钢 / Z 形 / 箱形模板，或删除后重建。",
    "workbench.auto.1ef709fac1": "截面模板「{p0}」不在 v8 模板表里；请从列表里选择。",
    "workbench.auto.f884e4131c": "截面形状「{p0}」没有 v8 part 表达，不能在本对话框里编辑。",
    "workbench.auto.de6c79767c": "第 {p0} 个 part（{p1}）必须选择材料。",
    "workbench.auto.d6ceeb4eb4": "第 {p0} 个 part 的角色是 {p1}，只能引用 ",
    "workbench.auto.5941f85686": "{p0} 材料；",
    "workbench.auto.c69f2c857e": "当前材料「{p0}」是 {p1}。",
    "workbench.auto.8b934ffa2e": "{p0} 的「{p1}」必填（m）。",
    "workbench.auto.93f979bf89": "{p0} 的「{p1}」必须为正（m），当前 {p2}。",
    "workbench.auto.f9f7f45cc5": "parts 未填完整。",
    "workbench.auto.d329d35006": "{p0} 需要一块矩形混凝土 part（role=concrete）。",
    "workbench.auto.70a0b40cf4": "{p0} 需要一块 H 型钢 part（role=steel）。",
    "workbench.auto.165036d6b4": "{p0} 需要一块圆管 / 方管钢管 part（role=tube）。",
    "workbench.auto.251588b5e1": "{p0} 需要一块核心混凝土 part（role=concrete）。",
    "workbench.auto.19d8ae4d88": "型钢偏置后超出混凝土截面：翼缘半宽 {p0}",
    "workbench.auto.2669bc49a9": " + |偏置 y| {p0} 必须 ≤ 混凝土半宽 {p1}",
    "workbench.auto.b65260a85d": "（混凝土宽 {p0}）。请减小偏置或加大混凝土宽。",
    "workbench.auto.220c7959b9": "型钢偏置后超出混凝土截面：型钢半高 {p0}",
    "workbench.auto.4d928ca305": " + |偏置 z| {p0} 必须 ≤ 混凝土半高 {p1}",
    "workbench.auto.a25a460866": "（混凝土高 {p0}）。请减小偏置或加大混凝土高。",
    "workbench.auto.4c0e2249b1": "SRC 纵筋至少上下两层（当前层数 {p0}）；层数决定上下排钢筋。",
    "workbench.auto.54d10dbc27": "钢筋位置 [{p0}, {p1}] m 超出混凝土截面",
    "workbench.auto.bbdcb23910": "（宽 {p0} × 高 {p1}）；",
    "workbench.auto.a12ae426d4": "请减小根数 / 加大截面或减小保护层。",
    "workbench.auto.67298c7a47": "核心混凝土直径 Φ{p0} 超出钢管内径 ",
    "workbench.auto.671b3c46aa": "Φ{p0}（外径 {p1} − 2×壁厚 {p2}）；",
    "workbench.auto.04e159de52": "请减小核心直径或加大钢管。",
    "workbench.auto.53989c5149": "核心混凝土 {p0}×{p1} 超出方钢管内腔 ",
    "workbench.auto.36e9aaf76f": "（外轮廓 {p0}×{p1} − 2×壁厚 {p2}）；",
    "workbench.auto.15b6a740e3": "请减小核心尺寸或加大钢管。",
    "workbench.auto.a2a99a9a99": "{p0} 的钢管 / 核心混凝土形状不匹配：",
    "workbench.auto.1b89231275": "钢管是 {p0}，核心是 {p1}。",
    "workbench.auto.d1e3ee6b14": "参考材料「{p0}」不在材料清单里；请重新选择，或留空（默认用混凝土作为参考材料）。",
    "workbench.auto.08b558abc3": "圆管的壁厚 t={p0} 必须小于外径/2={p1}（否则管壁相交）。",
    "workbench.auto.5efaae32c1": "方管壁厚 t 必须小于 min(外宽, 外高)/2（否则壁板相交）。",
    "workbench.auto.dd45c17fe1": "箱形壁厚 t 必须小于 min(宽, 高)/2（否则壁板相交）。",
    "workbench.auto.937a643862": "腹板净高必须 > 0（h − 上翼缘厚 − 下翼缘厚={p0}）。",
    "workbench.auto.5acd00cb85": "上翼缘宽必须不小于腹板厚。",
    "workbench.auto.30efac0a6a": "下翼缘宽必须不小于腹板厚。",
    "workbench.auto.9d42dd520e": "腹板净高必须 > 0（{p0}={p1}）。",
    "workbench.auto.d81f98cf27": "翼缘宽必须不小于腹板厚。",
    "workbench.auto.1e17863e9e": "肢厚不能大于两条肢长。",
    "workbench.auto.44f979fc82": "钢筋层数必须是正整数。",
    "workbench.auto.79b8cddf58": "每层钢筋根数必须是正整数。",
    "workbench.auto.4b77b36769": "钢筋直径必须是正的有限数（m）。",
    "workbench.auto.eb1db59c6c": "保护层必须是正的有限数（m）。",
    "workbench.auto.6d8fff790d": "混凝土宽 / 高必须是正的有限数（m）。",
    "workbench.auto.9c70cb0f84": "保护层 c={p0} mm + 钢筋半径 {p1} mm ",
    "workbench.auto.761d4f6003": "超出混凝土半宽 {p0} / 半高 {p1} mm；",
    "workbench.auto.c09b973cf0": "请减小保护层 / 直径或加大截面。",
    "workbench.auto.343995aa7b": "换算面积 A_eq",
    "workbench.auto.b1a09d6262": "惯性矩 Iv",
    "workbench.auto.e2be058d35": "惯性矩 Iw",
    "workbench.auto.4c20ae65c8": "扭转常数 J",
    "workbench.auto.e3a1257c96": "轴向刚度 EA",
    "workbench.auto.e75f28b55a": "弯曲刚度 EIv",
    "workbench.auto.0ae32a9968": "弯曲刚度 EIw",
    "workbench.auto.8fd60914c8": "扭转刚度 GJ",
    "workbench.auto.48976d9e3b": "剪切面积 Asv",
    "workbench.auto.3d8592fb94": "剪切面积 Asw",
    "workbench.auto.d8d4c1a491": "质量线密度 ρA",
    "workbench.defs.field.fc": "\u8f74\u5fc3\u6297\u538b fc",
    "workbench.defs.field.ft": "\u8f74\u5fc3\u6297\u62c9 ft",
    "workbench.defs.field.fcu": "\u7acb\u65b9\u4f53\u6297\u538b fcu",
    "workbench.defs.field.fy": "\u5c48\u670d\u5f3a\u5ea6 fy",
    "workbench.defs.field.fu": "\u6297\u62c9\u6781\u9650 fu",
    "workbench.defs.field.ft0": "\u987a\u7eb9\u6297\u62c9 ft0",
    "workbench.defs.field.fc0": "\u987a\u7eb9\u6297\u538b fc0",
    "workbench.defs.field.fm": "\u6297\u5f2f fm",
    "workbench.defs.field.fv": "\u987a\u7eb9\u6297\u526a fv",
    "workbench.defs.field.width-b": "\u5bbd b",
    "workbench.defs.field.height-h": "\u9ad8 h",
    "workbench.defs.field.diameter-d": "\u76f4\u5f84 d",
    "workbench.defs.field.outer-D": "\u5916\u5f84 D",
    "workbench.defs.field.thickness-t": "\u58c1\u539a t",
    "workbench.defs.field.outer-width-B": "\u5916\u5bbd B",
    "workbench.defs.field.outer-height-H": "\u5916\u9ad8 H",
    "workbench.defs.field.total-height-h": "\u603b\u9ad8 h",
    "workbench.defs.field.top-flange-width-b": "\u4e0a\u7ffc\u7f18\u5bbd b",
    "workbench.defs.field.web-thickness-tw": "\u8179\u677f\u539a tw",
    "workbench.defs.field.top-flange-thickness-tf": "\u4e0a\u7ffc\u7f18\u539a tf",
    "workbench.defs.field.bottom-flange-width-bb": "\u4e0b\u7ffc\u7f18\u5bbd bb",
    "workbench.defs.field.bottom-flange-thickness-tfb": "\u4e0b\u7ffc\u7f18\u539a tfb",
    "workbench.defs.field.box-width-b": "\u5916\u5ed3\u5bbd b",
    "workbench.defs.field.box-height-h": "\u5916\u5ed3\u9ad8 h",
    "workbench.defs.field.flange-width-bf": "\u7ffc\u7f18\u5bbd bf",
    "workbench.defs.field.flange-width-b": "\u7ffc\u7f18\u5bbd b",
    "workbench.defs.field.leg-a": "\u7ad6\u80a2\u957f a",
    "workbench.defs.field.leg-b": "\u6c34\u5e73\u80a2\u957f b",
    "workbench.defs.field.leg-thickness-t": "\u80a2\u539a t",
    "workbench.defs.field.layers": "\u5c42\u6570",
    "workbench.defs.field.bar-count": "\u6bcf\u5c42\u6839\u6570",
    "workbench.defs.field.bar-diameter-d": "\u94a2\u7b4b\u76f4\u5f84 d",
    "workbench.defs.field.cover-c": "\u4fdd\u62a4\u5c42 c",
    "workbench.defs.template.rect": "\u77e9\u5f62",
    "workbench.defs.template.circle": "\u5b9e\u5fc3\u5706",
    "workbench.defs.template.circle-tube": "\u5706\u7ba1",
    "workbench.defs.template.rect-tube": "\u65b9\u7ba1",
    "workbench.defs.template.I": "H \u578b\u94a2",
    "workbench.defs.template.box": "\u7bb1\u5f62",
    "workbench.defs.template.tee": "T \u5f62",
    "workbench.defs.template.channel": "\u69fd\u94a2",
    "workbench.defs.template.angle": "\u89d2\u94a2",
    "workbench.defs.template.zed": "Z \u5f62",
    "workbench.defs.template.rebar-layer": "\u94a2\u7b4b\u5c42",
    "workbench.defs.template.SRC": "SRC \u578b\u94a2\u6df7\u51dd\u571f",
    "workbench.defs.template.CFST": "CFST \u5706\u94a2\u7ba1\u6df7\u51dd\u571f",
    "workbench.defs.template.CFST-RECT": "CFST \u65b9\u94a2\u7ba1\u6df7\u51dd\u571f",
    "workbench.defs.template.surface-rect": "\u77e9\u5f62\uff08\u677f / \u58f3\uff09",
    "workbench.defs.template.surface-circle": "\u5706\u5f62\uff08\u5706\u677f\uff09",
    "workbench.defs.surface-auto-name": "\u9762 {value}",
    "workbench.auto.2375105f2f": "未选择构件",
    "workbench.auto.9632d35b14": "构件 #{p0}（{p1}，{p2} 顶点）",
    "workbench.auto.211ee5dc5c": "构件 #{p0}（{p1} {p2}，{p3}）",
    "workbench.auto.3a50577d8b": "请选择荷载样式：它决定这组荷载进哪条工况。",
    "workbench.auto.02a51ad0fe": "荷载样式 #{p0} 不在当前文档中，请重新选择。",
    "workbench.auto.546844ae28": "请选择目标构件：荷载必须施加在某根构件上。",
    "workbench.auto.1fa99aee24": "构件 #{p0} 不在当前文档中，请重新选择。",
    "workbench.auto.b790440d35": "构件 #{p0} 是只导荷面（surface.behavior = 'none'），不派生单元；",
    "workbench.auto.4c56cec613": "温度荷载是单元级约束应变，不能在只导荷面上施加。",
    "workbench.auto.8cd5ab0a6a": "构件 #{p0} 是张拉膜（surface.behavior = 'tension-membrane'）：",
    "workbench.auto.77f9645a44": "张拉膜当前没有温度入口；请改用壳 / 板 / 膜，或勾选“忽略此荷载”。",
    "workbench.auto.9d24f13c03": "构件 #{p0} 是纯弯板（surface.behavior = 'plate'）：纯弯板没有膜自由度，",
    "workbench.auto.6e85eab5ef": "面内初始应变没有可承载的单元；请改成壳 / 膜，或勾选“忽略此荷载”。",
    "workbench.auto.ea159b1e7c": "预张力用面截面的 prestrainX / prestrainY，面内初始应变荷载当前不接到张拉膜；",
    "workbench.auto.ab77150c65": "请改用截面预张力，或勾选“忽略此荷载”。",
    "workbench.auto.1fe71b9d99": "面荷载只能施加在面构件（surface）上，构件 #{p0} 是{p1}。",
    "workbench.auto.7bc6b99150": "框架荷载只能施加在框架构件（frame）上，构件 #{p0} 是{p1}。",
    "workbench.auto.74c3fc9cf8": "温度荷载只能施加在框架构件（frame）、面构件（surface）或体块（solid）上，",
    "workbench.auto.9e5bc61d22": "构件 #{p0} 是{p1}。壳 / 板 / 膜的梯度沿板厚（壳法向），体块只支持均匀升温。",
    "workbench.auto.fef0886998": "应变荷载可用于框架构件（标量 eps0）或壳 / 膜面（面内三分量 eps），构件 #{p0} 是{p1}。",
    "workbench.auto.f3eab02362": "请改选框架 / 壳 / 膜，或勾选“忽略此荷载”。",
    "workbench.auto.e27ec7a104": "强制节点位移只能施加在框架构件（frame）的端点上，构件 #{p0} 是{p1}。",
    "workbench.auto.607fb27d6c": "壳 / 体块角点的转动自由度与 frame 的全局转角语义不同，不能混用。",
    "workbench.auto.869ce7a8ca": "节点荷载只能施加在框架或面构件上（锚在构件端点 i / j），构件 #{p0} 是{p1}。",
    "workbench.auto.f70c4e4da4": "编辑既有节点荷载 / 强制位移时找不到目标节点：原条目已没有有效的 joint id。",
    "workbench.auto.4053934bfa": "请删除后重新施加，或刷新荷载面板。",
    "workbench.auto.8d575410df": "节点荷载 / 强制位移锚在节点上，且该节点必须是构件端点；",
    "workbench.auto.9f0e6b9d1b": "强制位移还要求是框架构件端点（面角点 / 体块顶点的自由度语义不同）。",
    "workbench.auto.3c54c8a562": "请改选框架端点，或删除该条荷载。",
    "workbench.auto.6a2d93902d": "体块 #{p0} 的顶点数不是 4 / 8，无法确定面编号范围；",
    "workbench.auto.4d4a4d15fa": "请先在属性面板补齐顶点（4 → tet4 4 面，8 → hex8 6 面）。",
    "workbench.auto.d7a78bca62": "面编号必须是 1–{p0} 的整数（该体块派生 ",
    "workbench.auto.a741004d65": "{p0}，从 1 开始）；",
    "workbench.auto.9daefdc763": "当前输入 {p0} 无效。",
    "workbench.auto.e6eef029d4": "面压力集度必须是有限数（单位 kN/m²，可带负号表示沿内法向）：",
    "workbench.auto.c2aa3caa87": "当前输入 {p0} 无法解析。",
    "workbench.auto.db5321420c": "面压力集度不能为 0：这条荷载不会产生任何作用，请给出非零数值。",
    "workbench.auto.793fa6f38d": "均匀升温 dtUniform={p0} 必须是有限数值（K，可负）。",
    "workbench.auto.823b4b3558": "温度梯度 dtGradient={p0} 必须是有限数值（K，可负）；留空表示 0。",
    "workbench.auto.bdeabdf201": "线膨胀系数 alpha={p0} 必须是正的有限数（1/K）；",
    "workbench.auto.4413ddc1d5": "构件 #{p0} 的截面材料",
    "workbench.auto.32f7cf2677": "（{p0}）没有可用的线膨胀系数 α（elastic.alpha）；",
    "workbench.auto.0b2e87b131": "温度荷载必须显式填写 alpha（1/℃），否则保存后文档无法派生。",
    "workbench.auto.bef8e8af18": "请填写 alpha 或先在材料定义里补 α。",
    "workbench.auto.7cc0b98b6b": "dtUniform 与 dtGradient 都是 0：这条温度荷载不会产生任何约束应变，",
    "workbench.auto.3d273a2c58": "请给出非零升温或梯度，或不要保存。",
    "workbench.auto.a03cf2a785": "体块只支持均匀升温，温度梯度 dtGradient={p0} K 会被拒绝：",
    "workbench.auto.5eb8ec2aa3": "三维体没有唯一的\"方向 / 截面高度\"来定义梯度。请把梯度改成 0（或缺省），只保留 dtUniform。",
    "workbench.auto.ee726710ca": "面应变分量 {p0}={p1} 必须是有限数值（无量纲）。",
    "workbench.auto.2019f930a3": "初始应变 ε0={p0} 必须是有限数值（无量纲）。",
    "workbench.auto.5dac8ec437": "位移分量 {p0}={p1} 必须是有限数值（可以带负号表示方向）。",
    "workbench.auto.ce9a85a21f": "六个位移分量全为空或全零：这条荷载不产生任何作用。",
    "workbench.auto.d56963d0b1": "请至少填一个非零分量（平动 m、转动 rad），或不要保存。",
    "workbench.auto.bc060a7dbc": "数值必须是有限数（单位 {p0}，可以带负号表示方向）：",
    "workbench.auto.cb9d50f736": "节点荷载的分量不能为 0：这条荷载不会产生任何作用，请给出非零数值。",
    "workbench.auto.f7aabdb5c1": "框架荷载暂不提供局部 u（轴向均布）：当前内核只声明了横向 qv/qw（局部 v / w）。请改用局部 v / 局部 w。",
    "workbench.auto.161e749c50": "请选择坐标系与分量方向。",
    "workbench.auto.7d87661ad2": "openLoadEditorDialog 需要对话框能力（api.openDialogShell / api.openDialog）：请在客户端插件 facade 上转发平台对话框能力。",
    "workbench.auto.e7f32cdae9": "荷载编辑：结构工作台数据源没有荷载接口（缺 saveLoad）。",
    "workbench.auto.9f8205eb26": "请确认宿主已升级 /api/struct/loads，并给 api.structWorkbench 接上荷载命令客户端。",
    "workbench.auto.d14fc9bfd5": "荷载编辑窗口打不开：{p0}",
    "workbench.auto.be77739ce3": "荷载样式",
    "workbench.auto.064c623d55": "类型",
    "workbench.auto.07005677a2": "分量 / 坐标",
    "workbench.auto.97b19b581b": "分量",
    "workbench.auto.ca26a8116a": "节点荷载直接作用在节点上，没有位置 / 端部选择。分量按该节点的局部坐标系解释",
    "workbench.auto.58aff0c820": "（若定义了局部坐标系，否则全局）；重力方向恒全局。孤立节点不进分析 IR，不能施加节点荷载。",
    "workbench.auto.6cf272108d": "面编号",
    "workbench.auto.e07298b0c1": "正 q 沿该面**外法向**（拉为正）。面编号从 1 开始：hex8 1–6（ζ−/+、η−/+、ξ−/+）、",
    "workbench.auto.da14873b31": "tet4 1–4（对顶点 1–4）；顺序见 ADR-0040。",
    "workbench.auto.40d8bc5e66": "正 q 沿该面外法向（拉为正）",
    "workbench.auto.80ad2848c2": "数值",
    "workbench.auto.7ede5e90be": "分布形式",
    "workbench.auto.2c92458f87": "编辑既有荷载：目标节点 #{p0}",
    "workbench.auto.ea5b6040b5": "编辑既有荷载：目标节点已丢失（请删除后重新施加）",
    "workbench.auto.ed450f909e": "编辑既有荷载：目标构件 #{p0}（已不在文档中）",
    "workbench.auto.675c542e4e": "编辑既有荷载：{p0}",
    "workbench.auto.927ab8a317": "→ 本次将打断 {p0} 根框架并施加跨内集中力",
    "workbench.auto.3c6fec6c49": "变截面（taper）构件不能打断；请先改为常截面。",
    "workbench.auto.ed356c9237": "已按 segments={p0} 细分；请先把 segments 改回 1。",
    "workbench.auto.178f084560": "（未填分量）",
    "workbench.auto.da3d29ba55": "未命名样式",
    "workbench.auto.2ce232cca4": "编辑既有荷载时不能换样式：换样式等于删掉再建一条，会改变撤销粒度。",
    "workbench.auto.8bdacd65fa": "体块（solid）只支持**均匀升温** Δt：自由应变 ε0 = α·Δt·[1,1,1,0,0,0]，",
    "workbench.auto.0d583d0e6f": "没有沿截面高度的温度梯度（内核明确拒绝）。α 缺省取材料 alphaT。",
    "workbench.auto.1d8e559875": "编辑",
    "workbench.auto.1f28b42eb8": "当前宿主桥接层没有 applySpanPointLoad：请升级 struct-workbench-bridge.js。",
    "workbench.auto.e6cc147b99": "当前宿主桥接层没有 applyLoad：请升级 struct-workbench-bridge.js。",
    "workbench.auto.ddd61f0f47": "荷载已更新（按 Ctrl+Z 可撤销）",
    "workbench.auto.3c438205bd": "openLoadPickerDialog 需要对话框能力（api.openDialogShell / api.openDialog）。",
    "workbench.auto.0afa7142d0": "编辑荷载：结构工作台数据源没有文档接口（缺 document）。",
    "workbench.auto.e74e3c7e6b": "请确认宿主已升级 /api/struct/loads。",
    "workbench.auto.813e159085": "编辑荷载窗口打不开：{p0}",
    "workbench.auto.dee10ddc29": "openPatternDialog 需要对话框能力（api.openDialogShell / api.openDialog）。",
    "workbench.auto.83f1cc84b6": "荷载样式：数据源没有样式编辑接口（缺 savePattern），请确认宿主已升级 /api/struct/patterns。",
    "workbench.auto.e8b4e25332": "{p0}（副本）",
    "workbench.auto.adb64475d8": "定义荷载样式",
    "workbench.auto.bedd13b079": "荷载样式有未保存的修改，确定关闭？",
    "workbench.auto.d11722fe29": "自重系数",
    "workbench.auto.618a03393d": "1 = 按材料密度施加自重，0 / 留空 = 不施加",
    "workbench.auto.e3ddb4e105": "荷载样式（{p0}）",
    "workbench.auto.f31708a765": "还没有荷载样式。",
    "workbench.auto.b53139e217": "{p0} · {p1} 条",
    "workbench.auto.f5a9efbce5": "当前样式的修改还没保存，新建会丢失。继续？",
    "workbench.auto.ab5b3a8a13": "当前样式的修改还没保存，切换会丢失。继续？",
    "workbench.auto.826f17d59e": "样式名称不能为空。",
    "workbench.auto.613ef7e69a": "样式名称「{p0}」已存在，请换一个名字。",
    "workbench.auto.d82ecdb448": "自重系数必须是有限且 ≥ 0 的数值；不施加自重请留空。",
    "workbench.auto.0f0946d9b5": "已保存荷载样式「{p0}」（Ctrl+Z 撤销）",
    "workbench.auto.a566105141": "确定删除荷载样式「{p0}」？",
    "workbench.auto.55cafc8aa2": "删除荷载样式",
    "workbench.auto.7a758a8667": "可以用撤销恢复；被工况引用时服务端会拒绝并说明引用位置。",
    "workbench.auto.8fc55d4c15": "已删除荷载样式「{p0}」（Ctrl+Z 撤销）",
    "workbench.auto.9d07c8b640": "当前编辑的样式已被删除；可继续保存为新建，或点「+ 新建」。",
    "workbench.auto.fe085c4591": "没有可引用的对象。",
    "workbench.auto.d4c06657e9": "名称不能为空。",
    "workbench.auto.16e44eae0b": "至少选择一个{p0}。",
    "workbench.auto.9545d1812b": "已保存{p0}「{p1}」（Ctrl+Z 撤销）",
    "workbench.auto.40cd6166b6": "确定删除{p0}「{p1}」？",
    "workbench.auto.e483908db6": "删除{p0}",
    "workbench.auto.ce5b82e67d": "可以用撤销恢复；被引用时服务端会拒绝并说明引用位置。",
    "workbench.auto.1cc68dd570": "已删除{p0}「{p1}」（Ctrl+Z 撤销）",
    "workbench.auto.8a54bb4b2a": "荷载工况：数据源没有工况编辑接口（缺 saveCase），请确认宿主已升级 /api/struct/load-cases。",
    "workbench.auto.357d454866": "荷载工况窗口打不开：{p0}",
    "workbench.auto.ed95abe63e": "新建荷载工况",
    "workbench.auto.c7a9ffc8ca": "编辑荷载工况",
    "workbench.auto.915f95fd1c": "引用的荷载样式（系数缺省 1）",
    "workbench.auto.790315bd36": "荷载工况",
    "workbench.auto.b5e9abf05e": "荷载组合：数据源没有组合编辑接口（缺 saveCombination），请确认宿主已升级 /api/struct/load-combinations。",
    "workbench.auto.5c880f9310": "荷载组合窗口打不开：{p0}",
    "workbench.auto.11fc3cdcc2": "新建荷载组合",
    "workbench.auto.ce686d26f8": "编辑荷载组合",
    "workbench.auto.acf551dcc4": "未命名工况",
    "workbench.auto.c581574512": "引用的荷载工况（分项系数必填）",
    "workbench.auto.87fa650266": "荷载组合",
    "workbench.auto.68fd9bda7c": "文档里还没有荷载工况：先新建工况。",
    "workbench.loads.kind.prestress-disabled": "\u9884\u5e94\u529b\uff08\u5f53\u524d\u65e0\u8377\u8f7d\u673a\u5236\uff09",
    "workbench.loads.kind.moving-disabled": "\u79fb\u52a8\u8377\u8f7d\uff08\u5f53\u524d\u65e0\u8377\u8f7d\u673a\u5236\uff09",
    "workbench.loads.axis.surface-global-z": "Z\uff08\u7ad6\u5411 / \u6cd5\u5411\uff09",
    "workbench.loads.axis.surface-local-w": "\u5c40\u90e8 w\uff08\u6cd5\u5411\uff09",
    "workbench.loads.axis.line-local-v": "\u5c40\u90e8 v\uff08\u9ad8\u5411\uff0c\u7ad6\u5f2f\uff09",
    "workbench.loads.axis.line-local-w": "\u5c40\u90e8 w\uff08\u5bbd\u5411\uff0c\u4fa7\u5f2f\uff09",
    "workbench.loads.axis.line-global-z": "\u6574\u4f53 Z\uff08\u7ad6\u5411\uff09",
    "workbench.loads.axis.nodal-fz": "fz\uff08\u7ad6\u5411\u529b\uff09",
    "workbench.defs.field.flange-thickness-tf": "\u7ffc\u7f18\u539a tf",
    "workbench.defs.offset-invalid": "\u504f\u7f6e\u5fc5\u987b\u662f\u6709\u9650\u6570\uff08m\uff0c\u53ef\u6b63\u53ef\u8d1f\uff1b\u7559\u7a7a = 0\uff09\uff0c\u5f53\u524d y={y}\u3001z={z}\u3002",
    "workbench.assign.kind.node": "\u8282\u70b9",
    "workbench.assign.orientation.end.i-offset": "i \u7aef\u504f\u5fc3",
    "workbench.assign.orientation.end.j-offset": "j \u7aef\u504f\u5fc3",
    "workbench.loads.error.joint-endpoint": "\u76ee\u6807\u8282\u70b9 #{id} \u4e0d\u662f\u53ef\u65bd\u52a0{type}\u7684\u6784\u4ef6\u7aef\u70b9\uff1a",
    "workbench.loads.error.section-unspecified": "\uff08\u672a\u6307\u5b9a\uff09",
    "workbench.loads.error.section-no-material": "\u622a\u9762 {section} \u6ca1\u6709\u53ef\u89e3\u6790\u7684\u6750\u6599",
    "workbench.rigid-link.effective-mask": "\u5f53\u524d\u6709\u6548\u63a9\u7801 {mask}\uff08{labels}\uff09\uff1a",
    "workbench.rigid-link.mask-none": "\u65e0",
    "workbench.rigid-link.frame-frame-rigid": "\u6846\u67b6-\u6846\u67b6\u7684 6 \u81ea\u7531\u5ea6\u521a\u63a5\u3002",
    "workbench.case.stage-json-placeholder": "[\n  { \"name\": \"\u7b2c 1 \u6bb5\", \"activateGroups\": [12], \"loads\": [{ \"pattern\": \"\u6052\u8f7d\", \"factor\": 1 }] },\n  { \"name\": \"\u7b2c 2 \u6bb5\", \"activates\": [7], \"loads\": [] }\n]",
    "workbench.confirm.delete-link-title": "\u5220\u9664\u8fde\u63a5",
    "workbench.confirm.delete-load-title": "\u5220\u9664\u8377\u8f7d",
    "workbench.confirm.delete-isolated-title": "\u5220\u9664\u5b64\u7acb\u8282\u70b9",
    "workbench.confirm.undo-detail": "\u53ef\u4ee5\u7528\u64a4\u9500\u6062\u590d\u3002",
    "workbench.confirm.delete-label": "\u5220\u9664",
    "workbench.store.combination-name-required": "\u8ba1\u7b97\u7ec4\u5408\u9700\u8981\u975e\u7a7a\u7ec4\u5408\u540d\u3002",
    "workbench.store.combination-no-source": "\u5c1a\u672a\u8fde\u63a5\u7ed3\u6784\u6570\u636e\u6e90\uff0c\u65e0\u6cd5\u8ba1\u7b97\u7ec4\u5408\u3002",
    "workbench.store.combination-unsupported": "\u5f53\u524d\u5bbf\u4e3b\u4e0d\u652f\u6301\u8ba1\u7b97\u7ec4\u5408\uff08\u7f3a combinationResult\uff09\u3002",
    "workbench.store.source-invalid": "\u7ed3\u6784\u5de5\u4f5c\u53f0\u6570\u636e\u6e90\u65e0\u6548\uff1a\u9700\u8981\u4e00\u4e2a\u5bf9\u8c61\uff08\u81f3\u5c11\u63d0\u4f9b document()\uff09",
    "workbench.store.source-no-document": "\u7ed3\u6784\u5de5\u4f5c\u53f0\u6570\u636e\u6e90\u7f3a\u5c11 document()\uff1a\u9762\u677f\u65e0\u6cd5\u8bfb\u53d6\u5f53\u524d\u6587\u6863\u3002\u8bf7\u8ba9\u5bbf\u4e3b\u6865\u63a5 ctx.structAnalysis \u7684\u53ea\u8bfb\u9762\uff08document / result / stale / checkSpecs / runChecks\uff09\u3002",
    "workbench.defs.read-failed": "\u8bfb\u53d6\u5b9a\u4e49\u5931\u8d25\uff1a{message}",
    "workbench.defs.unknown-reason": "\u672a\u77e5\u539f\u56e0",
    "workbench.defs.shape-registry-unavailable": "\u622a\u9762\u5f62\u72b6\u6ce8\u518c\u8868\u4e0d\u53ef\u7528\uff1a{message}",
    "workbench.defs.solid-section-unavailable": "\u5f53\u524d\u5bbf\u4e3b\u6ca1\u6709\u63d0\u4f9b\u4f53\u5757\u622a\u9762\u7f16\u8f91\u63a5\u53e3\uff08\u7f3a /api/struct/definitions/solid-section\uff09\u3002",
    "workbench.link-property.number-finite": "{field} \u5fc5\u987b\u662f{kind}\u6709\u9650\u6570\u3002",
    "workbench.link-property.kind.positive": "\u6b63\u7684",
    "workbench.link-property.kind.non-negative": "\u975e\u8d1f\u7684",
  },

  'en-US': {

    // ── DXF import (P6.1, ADR-0031) ───────────────────────────────────
    'workbench.file.importDxf': 'Import DXF', // needs-review
    'workbench.file.action.importDxf': 'Import DXF', // needs-review
    'workbench.dxf.title': 'Import DXF (lines → frames / links; regions → surfaces)', // needs-review
    'workbench.dxf.choose': 'Choose a .dxf file…', // needs-review
    'workbench.dxf.no-file': 'No file selected', // needs-review
    'workbench.dxf.file-size': '{name} ({size})', // needs-review
    'workbench.dxf.units': 'Drawing units', // needs-review
    'workbench.dxf.snap': 'Snap tolerance (mm)', // needs-review
    'workbench.dxf.arc-segments': 'Circle segments', // needs-review
    'workbench.dxf.hint':
      'Coordinates are scaled to metres; endpoints merge within the snap tolerance (default {snap}, SAP2000 Auto Merge Tolerance), 0 = off. ' +
      'Targets are Frame / Link / Surface: closed polylines, 3DFACE and single-loop HATCH become triangles or quads (n>4 is triangulated); ' +
      'true Z comes from the entity and is offset by the elevation offset; a drawing without units must be given one.', // needs-review
    'workbench.dxf.layers-hint':
      'Layer mapping: unlisted layers are ignored; DXF layer names are case-insensitive. Pick a file, then click Preview to read the drawing layers.', // needs-review
    'workbench.dxf.col.layer': 'Layer', // needs-review
    'workbench.dxf.col.entities': 'Entities', // needs-review
    'workbench.dxf.col.target': 'Target', // needs-review
    'workbench.dxf.col.zOffset': 'Elevation offset m', // needs-review
    'workbench.dxf.col.section': 'Section', // needs-review
    'workbench.dxf.col.stiffness': 'Link stiffness (N/m, N·m/rad)', // needs-review
    'workbench.dxf.target.ignore': 'Ignore', // needs-review
    'workbench.dxf.target.frame': 'Frame', // needs-review
    'workbench.dxf.target.link': 'Link', // needs-review
    'workbench.dxf.target.surface': 'Surface', // needs-review
    'workbench.dxf.none': '(unspecified)', // needs-review
    'workbench.dxf.preview': 'Preview', // needs-review
    'workbench.dxf.confirm': 'Import', // needs-review
    'workbench.dxf.working': 'Working…', // needs-review
    'workbench.dxf.reading': 'Reading drawing layers…', // needs-review
    'workbench.dxf.inventory': 'Read {layers} layers / {entities} entities; set targets and click Preview.', // needs-review
    'workbench.dxf.previewed': 'Preview ready: importing writes exactly this plan (one undo step).', // needs-review
    'workbench.dxf.changed': 'Parameters or mapping changed; preview again before importing.', // needs-review
    'workbench.dxf.preview-first': 'Preview the plan before importing.', // needs-review
    'workbench.dxf.need-file': 'Choose a .dxf file first.', // needs-review
    'workbench.dxf.failed-unknown': 'The import request failed without a server message.', // needs-review
    'workbench.dxf.no-dialog': 'This host has no dialog support; DXF import is unavailable.', // needs-review
    'workbench.dxf.locked': 'Model is locked: importing changes the document. Unlock first (Model → Edit → Unlock model).', // needs-review
    'workbench.dxf.units-invalid': 'Unsupported drawing unit {units}; use mm / cm / m / in / ft.', // needs-review
    'workbench.dxf.snap-invalid': 'Snap tolerance must be a finite number ≥ 0 (millimetres); 0 = off.', // needs-review
    'workbench.dxf.arc-invalid': 'Circle segments must be an integer from 1 to {max}.', // needs-review
    'workbench.dxf.target-invalid': 'Unsupported target for layer "{layer}" (ignore / frame / link / surface).', // needs-review
    'workbench.dxf.z-invalid': 'Elevation offset for layer "{layer}" must be a finite number (metres).', // needs-review
    'workbench.dxf.units-prefilled':
      'Prefilled from the drawing units as {unit} (editable).', // needs-review
    'workbench.dxf.stiffness-missing': 'A link layer needs 6 stiffness components (N/m / N·m/rad); 0 = that component is unconnected.', // needs-review
    'workbench.dxf.stiffness-count': 'Stiffness must be exactly 6 numbers (comma separated).', // needs-review
    'workbench.dxf.stiffness-invalid': 'Every stiffness component must be a finite non-negative number.', // needs-review
    'workbench.dxf.stiffness-all-zero': 'All six stiffnesses are zero, which means no connection: give at least one non-zero component.', // needs-review
    'workbench.dxf.stiffness-layer': 'Link stiffness for layer "{layer}" is invalid: {reason}', // needs-review
    'workbench.dxf.stiffness-title':
      'k1..k3 translation N/m, k4..k6 rotation N·m/rad, comma separated (e.g. 0,0,1e6,0,0,0)', // needs-review
    'workbench.dxf.report.summary':
      'Frames {frames} · Links {links} · Surfaces {faces} (triangles {triangles} / quads {quads} / triangulated {triangulated}) · ' +
      'Entities {entities} · Skipped {skipped} · Snapped {snap} · Duplicates {duplicates}', // needs-review
    'workbench.dxf.report.chord': 'Max chord error of arc discretisation: {value}', // needs-review
    'workbench.dxf.report.skipped-header': 'Skipped', // needs-review
    'workbench.dxf.report.notes-header': 'Notes', // needs-review
    'workbench.dxf.report.skip-row': '{code} ({count}): {layers} — {reason}', // needs-review
    'workbench.dxf.unreadable': 'Cannot read the selected file (no arrayBuffer available).', // needs-review
    'workbench.dxf.not-dxf': '"{name}" is not a .dxf file: P6.1 imports DXF only; save DWG as DXF first.', // needs-review
    'workbench.dxf.empty-file': '"{name}" is empty.', // needs-review
    'workbench.dxf.no-base64': 'No btoa in this environment; cannot encode the file as base64.', // needs-review
    'workbench.dxf.import-success':
      'DXF imported: {frames} frames / {links} links / {faces} surfaces (Ctrl+Z undoes it in one step)', // needs-review
    'workbench.dxf.import-success-status': 'DXF imported: {frames} frames / {links} links / {faces} surfaces', // needs-review

    // ── SAP2000 .s2k import (P7.17, ADR-0053) ─────────────────────────
    'workbench.file.importS2k': 'Import S2K', // needs-review
    'workbench.file.action.importS2k': 'Import SAP2000', // needs-review
    'workbench.s2k.title': 'Import SAP2000 (.s2k)', // needs-review
    'workbench.s2k.choose': 'Choose a .s2k file…', // needs-review
    'workbench.s2k.no-file': 'No file selected', // needs-review
    'workbench.s2k.replace-warning':
      'Note: importing replaces the whole current model (no merge, no append); after a successful import Ctrl+Z restores the pre-import model in one step.', // needs-review
    'workbench.s2k.hint':
      'Accepts SAP2000 text .s2k files only (units come from CurrUnits; the document is converted to SI metres / newtons). ' +
      'Load cases, combinations, diaphragms, link elements, cables, tendons and design data are not imported; the preview lists them by category.', // needs-review
    'workbench.s2k.idle': 'Choosing a .s2k file runs a preview first.', // needs-review
    'workbench.s2k.reading': 'Reading {name}…', // needs-review
    'workbench.s2k.uploading': 'Uploading and parsing (a 35 MB model may take several seconds)…', // needs-review
    'workbench.s2k.previewing': 'Parsing and building the import plan…', // needs-review
    'workbench.s2k.applying': 'Importing and replacing the model (may take several seconds)…', // needs-review
    'workbench.s2k.preview': 'Preview', // needs-review
    'workbench.s2k.confirm': 'Import (replace current model)', // needs-review
    'workbench.s2k.previewed': 'Preview ready: confirming replaces the whole current model (Ctrl+Z undoes it in one step).', // needs-review
    'workbench.s2k.preview-first': 'Preview the counts and warnings before importing.', // needs-review
    'workbench.s2k.need-file': 'Choose a .s2k file first.', // needs-review
    'workbench.s2k.failed-unknown': 'The import request failed without a server message.', // needs-review
    'workbench.s2k.locked':
      'Model is locked: preview works, but "Import" is unavailable because it replaces the document. Unlock first: Model → Edit → Unlock model.', // needs-review
    'workbench.s2k.unreadable': 'Cannot read the selected file (no arrayBuffer available).', // needs-review
    'workbench.s2k.not-s2k': '"{name}" is not a .s2k file; choose the text .s2k exported by SAP2000.', // needs-review
    'workbench.s2k.empty-file': '"{name}" is empty.', // needs-review
    'workbench.s2k.too-large': 'S2K file too large: {size}, limit {max}.', // needs-review
    'workbench.s2k.file-size': '{name} ({size})', // needs-review
    'workbench.s2k.no-dialog': 'This host has no dialog support; SAP2000 import is unavailable.', // needs-review
    'workbench.s2k.no-document':
      'No workbench document is open: SAP2000 import replaces the current model, so open a workspace first.', // needs-review
    'workbench.s2k.solving-disabled': 'A solve is running; the model cannot be replaced until it finishes.', // needs-review
    'workbench.s2k.import-success':
      'SAP2000 model imported: {members} members / {joints} joints (whole-document replacement, Ctrl+Z undoes one step)', // needs-review
    'workbench.s2k.report.counts':
      'Joints {joints} · Frames {frames} · Surfaces {areas} · Materials {materials} · Frame sections {frameSections} · ' +
      'Surface sections {surfaceSections} · Joints with supports {supports} · Load patterns {patterns} · Loads {loads} · Groups {groups}', // needs-review
    'workbench.s2k.report.units': 'Units: {units} → document SI (m / N / Pa)', // needs-review
    'workbench.s2k.report.bbox': 'Model extents: {size} m', // needs-review
    'workbench.s2k.report.source': 'Source: {source}', // needs-review
    'workbench.s2k.report.tables': 'Tables: {total} total, {used} read; missing: {missing}', // needs-review
    'workbench.s2k.report.none': 'none', // needs-review
    'workbench.s2k.report.warnings': 'Warnings ({count})', // needs-review
    'workbench.s2k.report.skipped': 'Not imported ({count} categories)', // needs-review
    'workbench.s2k.report.examples': '; examples: {examples}', // needs-review
    'workbench.s2k.report.notes': 'Notes', // needs-review

    // ── DXF export (P6.4, ADR-0037) ───────────────────────────────────
    'workbench.file.exportDxf': 'Export DXF', // needs-review
    'workbench.file.exportS2k': 'Export S2K', // needs-review
    'workbench.file.action.exportS2k': 'Export SAP2000', // needs-review
    'workbench.file.action.exportDxf': 'Export DXF', // needs-review
    'workbench.dxfExport.title': 'Export DXF (structural model → 2D drawing)', // needs-review
    'workbench.dxfExport.scope': 'Export scope', // needs-review
    'workbench.dxfExport.scope.all': 'Whole model', // needs-review
    'workbench.dxfExport.scope.selection': 'Selected members ({count})', // needs-review
    'workbench.dxfExport.scope-invalid': 'Unsupported export scope {scope}; use whole model / selection.', // needs-review
    'workbench.dxfExport.selection-empty':
      'No member is selected: select members in the model tree or viewport first.', // needs-review
    'workbench.dxfExport.selection-none':
      'No member is selected: scope stays "whole model"; select members to export a selection.', // needs-review
    'workbench.dxfExport.selected':
      'Selected {count} members; links are exported only when both ends belong to the selection.', // needs-review
    'workbench.dxfExport.units': 'Coordinate units', // needs-review
    'workbench.dxfExport.units-invalid': 'Unsupported units {units}; use m / mm.', // needs-review
    'workbench.dxfExport.layerMode': 'Layer split', // needs-review
    'workbench.dxfExport.layerMode.kind': 'By member kind', // needs-review
    'workbench.dxfExport.layerMode.section': 'By section', // needs-review
    'workbench.dxfExport.layerMode.group': 'By group', // needs-review
    'workbench.dxfExport.layer-mode-invalid':
      'Unsupported layer split {mode}; use kind / section / group.', // needs-review
    'workbench.dxfExport.include.links': 'Include links', // needs-review
    'workbench.dxfExport.include.supports': 'Include supports (points)', // needs-review
    'workbench.dxfExport.include.nodes': 'Include nodes (points)', // needs-review
    'workbench.dxfExport.hint':
      'DXF is 2D: coordinates are x,y ({unit}); Z is reported as layer elevation metadata only. ' +
      'Surfaces become closed polylines and solids wireframes; 3DFACE / face meshes / DWG are out of scope.', // needs-review
    'workbench.dxfExport.export': 'Export DXF', // needs-review
    'workbench.dxfExport.working': 'Exporting…', // needs-review
    'workbench.dxfExport.no-dialog': 'This host has no dialog support; DXF export is unavailable.', // needs-review
    'workbench.dxfExport.failed-unknown': 'The export request failed without a server message.', // needs-review
    'workbench.dxfExport.bad-response': 'Export response lacks bytesBase64 / filename; nothing was downloaded.', // needs-review
    'workbench.dxfExport.no-download': 'This host provides no download capability; the DXF cannot be saved.', // needs-review
    'workbench.dxfExport.download-failed': 'DXF generated, but the download failed: {message}', // needs-review
    'workbench.dxfExport.success': 'Exported {name}: {entities} entities, {layers} layers{skipped}.', // needs-review
    'workbench.dxfExport.success-skipped': ', {count} skipped', // needs-review

    // ── SAP2000 .s2k export (P7.18, ADR-0055) ─────────────────────────
    'workbench.s2kExport.title': 'Export SAP2000 (.s2k)', // needs-review
    'workbench.s2kExport.units': 'Numeric units', // needs-review
    'workbench.s2kExport.units-invalid': 'Unsupported units {units}; use m / mm.', // needs-review
    'workbench.s2kExport.hint':
      'Writes a SAP2000-readable .s2k text (TABLE blocks). Numbers use the chosen units; ' +
      'the document stays SI (m / N / Pa).', // needs-review
    'workbench.s2kExport.excluded':
      'Not exported: load cases / combinations, solids, links / rigid links, tapers, load-only surfaces; ' +
      'global-direction line loads and support springs / settlements / local axes are skipped and counted.', // needs-review
    'workbench.s2kExport.locked': 'The model is locked: export is read-only and still available.', // needs-review
    'workbench.s2kExport.export': 'Export .s2k', // needs-review
    'workbench.s2kExport.working': 'Exporting…', // needs-review
    'workbench.s2kExport.no-dialog': 'This host has no dialog capability, so SAP2000 export is unavailable.', // needs-review
    'workbench.s2kExport.no-document': 'No project document is open: open a workspace before exporting SAP2000.', // needs-review
    'workbench.s2kExport.failed-unknown': 'The export request failed without a server message.', // needs-review
    'workbench.s2kExport.bad-response': 'The export response has no text / filename; nothing was downloaded.', // needs-review
    'workbench.s2kExport.no-download': 'This host provides no download capability, so the .s2k cannot be saved.', // needs-review
    'workbench.s2kExport.download-failed': 'The .s2k was generated but the download failed: {message}', // needs-review
    'workbench.s2kExport.success': 'Exported {name}: {members} members, {bytes} bytes{skipped}.', // needs-review
    'workbench.s2kExport.success-skipped': ', {count} skipped', // needs-review
    'workbench.s2kExport.warnings': '; {count} warnings', // needs-review
    'workbench.s2kExport.exported': 'Exported {name} ({bytes} bytes)', // needs-review

    'workbench.define.material': 'Materials', // needs-review
    'workbench.default-name.material': 'Material', // needs-review
    'workbench.default-name.frame-section': 'Frame section', // needs-review
    'workbench.default-name.surface-section': 'Surface section', // needs-review
    'workbench.default-name.cable-section': 'Cable section', // needs-review
    'workbench.default-name.solid-section': 'Solid section', // needs-review
    'workbench.default-name.link-property': 'Link property', // needs-review
    'workbench.default-name.time-function': 'Time function', // needs-review
    'workbench.default-name.response-spectrum': 'Response spectrum', // needs-review
    'workbench.default-name.mass-source': 'Mass source', // needs-review
    'workbench.default-name.pattern': 'Load pattern', // needs-review
    'workbench.default-name.case': 'Load case', // needs-review
    'workbench.default-name.combination': 'Load combination', // needs-review
    'workbench.default-value.hint':
      'Defaults have been filled in; review them for your project.', // needs-review
    'workbench.define.section': 'Sections', // needs-review
    'workbench.define.frame-section': 'Frame sections', // needs-review
    'workbench.define.surface-section': 'Surface sections', // needs-review
    'workbench.define.solid-section': 'Solid sections', // needs-review
    'workbench.define.cable-section': 'Cable sections', // needs-review
    'workbench.define.case': 'Load cases', // needs-review
    'workbench.define.combination': 'Load combinations', // needs-review
    'workbench.define.with-count': '{label} ({count})', // needs-review
    'workbench.model.grid': 'Grid generation', // needs-review
    'workbench.load.apply': 'Apply loads', // needs-review
    'workbench.load.apply.nodal': 'Nodal load', // needs-review
    'workbench.load.apply.frame': 'Frame load', // needs-review
    'workbench.load.apply.frameTemperature': 'Frame temperature load', // needs-review
    'workbench.load.apply.frameStrain': 'Frame strain load', // needs-review
    'workbench.load.apply.temperature': 'Temperature load', // needs-review
    'workbench.load.apply.strain': 'Strain load', // needs-review
    'workbench.load.apply.surface': 'Surface load', // needs-review
    'workbench.load.apply.surfaceTransfer': 'Surface load transfer', // needs-review
    'workbench.load.apply.surfaceTemperature': 'Surface temperature load', // needs-review
    'workbench.load.apply.surfaceStrain': 'Surface strain load', // needs-review
    'workbench.load.apply.face-pressure': 'Solid face pressure', // needs-review
    'workbench.load.apply.solidTemperature': 'Solid temperature', // needs-review
    'workbench.load.apply.displacement': 'Prescribed nodal displacement', // needs-review
    'workbench.load.apply.span-point': 'Span point load', // needs-review
    'workbench.load.type.nodal': 'Nodal load', // needs-review
    'workbench.load.type.frame': 'Frame load', // needs-review
    'workbench.load.type.temperature': 'Temperature load', // needs-review
    'workbench.load.type.strain': 'Strain load', // needs-review
    'workbench.load.type.surface': 'Surface load', // needs-review
    'workbench.load.type.face-pressure': 'Solid face pressure', // needs-review
    'workbench.load.type.displacement': 'Prescribed nodal displacement', // needs-review
    'workbench.load.type.span-point': 'Span point load', // needs-review

    'workbench.rigid-link.tree-group': 'Rigid links', // needs-review
    'workbench.rigid-link.tree-empty': 'No rigid links (MPC equal-DOF constraints)', // needs-review
    'workbench.rigid-link.label': 'Rigid link #{id}', // needs-review
    'workbench.rigid-link.detail': '{dofs} · {first} → {second}', // needs-review
    'workbench.rigid-link.delete': 'Delete', // needs-review
    'workbench.rigid-link.delete-title': 'Delete rigid link #{id} (undoable)', // needs-review
    'workbench.rigid-link.delete-confirm': 'Delete rigid link #{id}? The two ends stop being tied (they will act as a hinge).', // needs-review
    'workbench.rigid-link.deleted': 'Deleted rigid link #{id}', // needs-review
    'workbench.rigid-link.edit': 'Edit rigid link…', // needs-review
    'workbench.rigid-link.missing': 'Rigid link #{id} is not in the current document.', // needs-review
    'workbench.rigid-link.id': 'Id', // needs-review
    'workbench.rigid-link.name': 'Name', // needs-review
    'workbench.rigid-link.master': 'Master', // needs-review
    'workbench.rigid-link.slave': 'Slave', // needs-review
    'workbench.rigid-link.endpoint1': 'Endpoint 1 (master)', // needs-review
    'workbench.rigid-link.endpoint2': 'Endpoint 2 (slave)', // needs-review
    'workbench.rigid-link.dofs': 'Bound DOFs', // needs-review
    'workbench.rigid-link.dofs-auto': 'Auto (solid: 3 translations / others: 6 DOFs)', // needs-review
    'workbench.rigid-link.dofs-all': '6 DOFs (UX/UY/UZ/RX/RY/RZ, frame-frame rigid)', // needs-review
    'workbench.rigid-link.dofs-translation': 'Translations only (UX/UY/UZ, solid-frame)', // needs-review
    'workbench.rigid-link.no-dof': 'No DOFs', // needs-review
    'workbench.rigid-link.six-dof': '6 DOFs', // needs-review
    'workbench.rigid-link.three-translation': '3 translations', // needs-review
    'workbench.rigid-link.custom-dof': '{count} DOFs', // needs-review
    'workbench.rigid-link.endpoints-required': 'Choose both anchors (member end / solid vertex / link end).', // needs-review
    'workbench.rigid-link.source-of-mask': 'Mask source', // needs-review
    'workbench.rigid-link.mask-explicit': 'Explicit in document', // needs-review
    'workbench.rigid-link.mask-auto': 'Auto (by endpoint type)', // needs-review
    'workbench.rigid-link.analysis-scope': 'Analysis scope', // needs-review
    'workbench.rigid-link.analysis-scope-value': 'Linear static only (MPC works only in a one-shot linear assembly)', // needs-review
    'workbench.rigid-link.limitation': 'Limitation', // needs-review
    'workbench.rigid-link.scope-note': 'Solid-frame ties can only constrain translations: solids have no rotational stiffness, so binding rotations does not transfer moment (still a hinge). For moment-rigid connection use multi-point kinematics θ=(u_a−u_b)/h.', // needs-review
    'workbench.case.kind.load-case': 'Case', // needs-review
    'workbench.case.kind.combination': 'Combination', // needs-review
    'workbench.case.kind.combination-envelope': 'Combination envelope', // needs-review
    'workbench.case.kind.combination-on-demand': 'Combination', // needs-review
    'workbench.case.kind.response-spectrum': 'Response spectrum', // needs-review
    'workbench.case.kind.combination-rejected': 'Combination (not produced: {reason})', // needs-review
    'workbench.case.kind.stage': 'Stage', // needs-review
    'workbench.case.selector-title': 'Case / combination (only cases that are finished and have results are listed; unfinished / unrun cases are not here — check the Case tree panel for their status and reason)', // needs-review
    'workbench.group.file': 'File', // needs-review
    'workbench.group.import': 'Import', // needs-review
    'workbench.group.export': 'Export', // needs-review
    'workbench.group.material': 'Materials', // needs-review
    'workbench.group.section': 'Sections', // needs-review
    'workbench.group.assign': 'Assign', // needs-review
    'workbench.group.load-definition': 'Definition', // needs-review
    'workbench.group.load-edit': 'Edit', // needs-review
    'workbench.group.generate': 'Grid', // needs-review
    'workbench.group.apply': 'Apply', // needs-review
    'workbench.group.nodal': 'Nodal loads', // needs-review
    'workbench.group.frame': 'Frame loads', // needs-review
    'workbench.group.surface': 'Surface loads', // needs-review
    'workbench.group.solid': 'Solid loads', // needs-review
    'workbench.group.unload': 'Unload', // needs-review
    'workbench.group.solve': 'Solve', // needs-review
    'workbench.group.check': 'Check', // needs-review
    'workbench.group.case': 'Cases', // needs-review
    'workbench.group.view': 'View', // needs-review
    'workbench.view.releases': 'Releases', // needs-review
    'workbench.view.releases.shown': 'Release markers: shown', // needs-review
    'workbench.view.releases.hidden': 'Release markers: hidden', // needs-review

    'workbench.group.edit': 'Edit', // needs-review
    'workbench.edit.undo': 'Undo', // needs-review
    'workbench.edit.redo': 'Redo', // needs-review
    'workbench.edit.undone': 'Undone: {label}', // needs-review
    'workbench.edit.redone': 'Redone: {label}', // needs-review
    'workbench.edit.nothing-to-undo': 'Nothing to undo', // needs-review
    'workbench.edit.nothing-to-redo': 'Nothing to redo', // needs-review
    'workbench.edit.no-undo-api': 'This host does not expose an undo endpoint (POST /api/struct/undo), so undo is unavailable.', // needs-review
    'workbench.edit.no-redo-api': 'This host does not expose a redo endpoint (POST /api/struct/redo), so redo is unavailable.', // needs-review
    'workbench.edit.undo-failed': 'Undo failed: {message}', // needs-review
    'workbench.edit.redo-failed': 'Redo failed: {message}', // needs-review
    'workbench.edit.undo-rejected': 'Undo failed: the server gave no reason.', // needs-review
    'workbench.edit.redo-rejected': 'Redo failed: the server gave no reason.', // needs-review
    'workbench.lock.lock': 'Lock model', // needs-review
    'workbench.lock.unlock': 'Unlock model', // needs-review
    'workbench.lock.statusbar-lock': 'Lock', // needs-review
    'workbench.lock.statusbar-locked': 'Unlock', // needs-review
    'workbench.lock.statusbar-lock-title': 'Click to lock the model: disables every document-editing entry (view, selection, solving and results keep working).', // needs-review
    'workbench.lock.statusbar-locked-title': 'Model locked: click Unlock; if results exist you will be asked to confirm deleting them.', // needs-review
    'workbench.lock.locked-notice': 'Model locked: editing entries are disabled; view, selection, views, results and solving still work.', // needs-review
    'workbench.lock.unlocked-notice': 'Model unlocked: editing entries are restored.', // needs-review
    'workbench.lock.auto-unlocked': 'The document was replaced, so the model lock was released automatically (a lock belongs to one model).', // needs-review
    'workbench.lock.blocked': 'Model is locked: unlock to {action} (click “Unlock” at the far left of the status bar).', // needs-review
    'workbench.lock.blocked-solving': 'Solving is in progress; cannot {action} until this request finishes. The server cannot cancel mid-run.', // needs-review
    'workbench.units.status': 'Units: {length} · {force}', // needs-review
    'workbench.units.status-title':
      'The model is stored in SI (length m, force N, moment N·m); the UI shows length in {length}, force in {force}, ' +
      'moment in {moment} and stress in {stress}. Click the units button in the status bar to choose a combination, ' +
      'or switch it in Settings → Display → Result units; this only changes the display, not the document, ' +
      'and does not re-solve.', // needs-review
    'workbench.units.menu': 'Choose display unit combination', // needs-review
    'workbench.selection.status': 'Selected: nodes {nodes} · frames {frames} · surfaces {surfaces} · solids {solids}', // needs-review
    'workbench.selection.status-title':
      'Counts of the current selection by category (nodes / frames / surfaces / solids). Hidden objects are removed from the selection, so these are the objects you can still act on.', // needs-review
    'workbench.lock.action.edit': 'modify the model', // needs-review
    'workbench.lock.action.property-apply': 'apply property changes', // needs-review
    'workbench.lock.action.table-edit': 'edit table data', // needs-review
    'workbench.lock.action.dialog-save': 'save changes in the dialog', // needs-review
    'workbench.lock.action.tree-delete': 'delete objects', // needs-review
    'workbench.lock.action.undo': 'undo', // needs-review
    'workbench.lock.action.redo': 'redo', // needs-review
    'workbench.lock.action.generate': 'generate the model', // needs-review
    'workbench.lock.auto-locked-notice': 'Solve complete: the model is locked (unlocking will delete results).', // needs-review
    'workbench.lock.unlock-lead': 'The following analysis results will be deleted:', // needs-review
    'workbench.lock.unlock-cases': '{count} completed case(s): {names}', // needs-review
    'workbench.lock.unlock-cases-more': '{count} completed case(s): {names} (and {hidden} more)', // needs-review
    'workbench.lock.unlock-modal': 'Modal analysis result ({count} mode(s))', // needs-review
    'workbench.lock.unlock-modal-unknown': 'Modal analysis result', // needs-review
    'workbench.lock.unlock-buckling': 'Buckling analysis result ({count} buckling factor(s))', // needs-review
    'workbench.lock.unlock-buckling-unknown': 'Buckling analysis result', // needs-review
    'workbench.lock.unlock-time-history': '{count} time-history result(s): {names}', // needs-review
    'workbench.lock.unlock-spectrum': '{count} response-spectrum result(s): {names} (displacement / end-force / reaction amplitudes)', // needs-review
    'workbench.lock.unlock-envelope': '{count} combination envelope(s): {names} (component-wise min / max)', // needs-review
    'workbench.lock.unlock-warning': 'Unlocking deletes all current analysis results. This cannot be undone.', // needs-review
    'workbench.lock.unlock-confirm': 'Unlock and delete results', // needs-review
    'workbench.lock.unlock-no-facade': 'This host provides no confirmation dialog (api.openDialog), so "delete results" cannot be confirmed; the model stays locked and results are unchanged.', // needs-review
    'workbench.lock.unlock-dialog-failed': 'The confirmation dialog could not open: {message}; the model stays locked.', // needs-review
    'workbench.lock.unlock-no-endpoint': 'This host provides no clear-results endpoint (POST /api/struct/results/clear); the model stays locked and results are unchanged.', // needs-review
    'workbench.lock.unlock-failed': 'Deleting results failed; the model stays locked: {message}', // needs-review
    'workbench.lock.unlock-failed-unknown': 'The server gave no reason.', // needs-review
    'workbench.lock.results-cleared': 'Results cleared; the model is unlocked.', // needs-review
    'workbench.lock.in-flight': 'Changing the model lock; please wait…', // needs-review
    'workbench.lock.invalid': 'The model lock can only be switched to true / false.', // needs-review
    'workbench.lock.no-endpoint': 'This host provides no model-lock endpoint (POST /api/struct/lock); the model cannot be locked on the server.', // needs-review
    'workbench.lock.request-failed': 'Model lock sync failed; the local state is unchanged (the server is authoritative): {message}', // needs-review
    'workbench.lock.auto-lock-failed': 'Solve complete, but automatic locking failed: {message} (the model is currently unlocked; retry manually).', // needs-review
    'workbench.lock.results-cleared-unlock-failed': 'Results were cleared, but unlocking failed: {message} (the server is still locked; retry unlocking).', // needs-review

    'workbench.file.open': 'Open', // needs-review
    'workbench.file.save': 'Save', // needs-review
    'workbench.file.saveAs': 'Save as', // needs-review
    'workbench.file.recent': 'Recent', // needs-review
    'workbench.file.import': 'Import', // needs-review
    'workbench.file.importLibrary': 'Import from library', // needs-review
    'workbench.file.exportResults': 'Results CSV', // needs-review
    'workbench.file.exportModel': 'Model CSV', // needs-review
    'workbench.file.drop-unsupported': 'The dropped file is not a structural project JSON that can be opened; use File → Open.', // needs-review

    'workbench.recent.title': 'Recent files', // needs-review
    'workbench.recent.hint': '{count} entries; click to open, or remove one / clear missing entries.', // needs-review
    'workbench.recent.empty': 'No recent files yet. Files opened or saved on this machine will appear here.', // needs-review
    'workbench.recent.invalid': 'Missing', // needs-review
    'workbench.recent.remove': 'Remove', // needs-review
    'workbench.recent.clear-invalid': 'Clear missing', // needs-review
    'workbench.recent.clear-invalid-count': 'Clear missing ({count})', // needs-review
    'workbench.recent.clear-all': 'Clear all', // needs-review
    'workbench.recent.close': 'Close', // needs-review
    'workbench.recent.check-failed': 'Could not check which paths are missing: {message}', // needs-review
    'workbench.recent.unsupported': 'This host does not support recent files (missing api.fileIO.recent).', // needs-review
    'workbench.recent.no-dialog': 'This host has no dialog capability; recent files cannot be shown.', // needs-review
    'workbench.recent.open-failed': 'Could not open the recent file: {message}', // needs-review

    'workbench.analysis.solve': 'Solve', // needs-review
    'workbench.analysis.solveCase': 'Run selected case', // needs-review
    'workbench.analysis.solveCases': 'Run Analysis', // needs-review
    'workbench.analysis.solveStaged': 'Staged solve', // needs-review
    'workbench.analysis.settings': 'Solve settings…', // needs-review
    'workbench.analysis.modelCheck': 'Model check', // needs-review
    'workbench.analysis.balanceCheck': 'Balance check', // needs-review

    'workbench.section-analysis.command': 'Section analysis…', // needs-review
    'workbench.section-analysis.hint': 'Moment-curvature and PM interaction from material constitutive laws (parametric, not a code check)', // needs-review
    'workbench.section-analysis.title': 'Section analysis', // needs-review
    'workbench.section-analysis.description':
      'Pick a frame section, axial force and constitutive parameters to compute the moment-curvature (M-φ) and PM interaction curves. Results are section responses under the given constitutive parameters, without code-based capacity checks.', // needs-review
    'workbench.section-analysis.section': 'Section', // needs-review
    'workbench.section-analysis.axial': 'Axial force N', // needs-review
    'workbench.section-analysis.axial-hint': 'Axial force in kN, tension positive (enter a negative value for compression).', // needs-review
    'workbench.section-analysis.compute': 'Compute', // needs-review
    'workbench.section-analysis.close': 'Close', // needs-review
    'workbench.section-analysis.pending': 'Press Compute to generate the M-φ and PM curves.', // needs-review
    'workbench.section-analysis.computing': 'Computing…', // needs-review
    'workbench.section-analysis.done': 'Done.', // needs-review
    'workbench.section-analysis.partial': 'Some results failed; see the error below.', // needs-review
    'workbench.section-analysis.failed': 'Computation failed.', // needs-review
    'workbench.section-analysis.no-sections': 'The current document has no frame sections; section analysis needs at least one.', // needs-review
    'workbench.section-analysis.no-dialog': 'The host provides no dialog capability, so the section analysis window cannot open.', // needs-review
    'workbench.section-analysis.no-section': 'Select a frame section first.', // needs-review
    'workbench.section-analysis.unknown-section': 'Section {id} is not in the current document.', // needs-review
    'workbench.section-analysis.invalid-axial': 'Axial force must be a finite number (kN, tension positive).', // needs-review
    'workbench.section-analysis.invalid-param': 'Material {material} has a non-numeric constitutive parameter.', // needs-review
    'workbench.section-analysis.missing-material': 'Missing material {id}', // needs-review
    'workbench.section-analysis.no-materials': 'This section references no material.', // needs-review
    'workbench.section-analysis.elastic-note': 'The elastic law has no strength parameters: M-φ works, the PM interaction is undefined.', // needs-review
    'workbench.section-analysis.model.steel-plastic': 'Bilinear steel', // needs-review
    'workbench.section-analysis.model.concrete-confined': 'Confined concrete (Mander simplified)', // needs-review
    'workbench.section-analysis.model.elastic': 'Linear elastic', // needs-review
    'workbench.section-analysis.param.fy': 'Yield strength fy', // needs-review
    'workbench.section-analysis.param.fu': 'Ultimate strength fu', // needs-review
    'workbench.section-analysis.param.eta': 'Hardening ratio η', // needs-review
    'workbench.section-analysis.param.fc': 'Compressive strength fc', // needs-review
    'workbench.section-analysis.param.eps0': 'Peak strain ε0', // needs-review
    'workbench.section-analysis.param.ecu': 'Ultimate compressive strain εcu', // needs-review
    'workbench.section-analysis.param.residual': 'Residual strength ratio r', // needs-review
    'workbench.section-analysis.unit-mpa': 'MPa', // needs-review
    'workbench.section-analysis.curve-title': 'Moment-curvature (M-φ)', // needs-review
    'workbench.section-analysis.pm-title': 'PM interaction', // needs-review
    'workbench.section-analysis.chart-x-curvature': 'Curvature φ (1/m)', // needs-review
    'workbench.section-analysis.chart-y-moment': 'Moment M (kN·m)', // needs-review
    'workbench.section-analysis.legend-yield': 'Yield point', // needs-review
    'workbench.section-analysis.legend-ultimate': 'Ultimate point', // needs-review
    'workbench.section-analysis.chart-x-axial': 'Axial force N (kN)', // needs-review
    'workbench.section-analysis.chart-empty': 'Nothing to plot: compute again or check the section.', // needs-review
    'workbench.section-analysis.chart-degenerate': 'The point range is degenerate (all curvatures or moments equal); cannot plot.', // needs-review
    'workbench.section-analysis.chart-summary': 'M-φ curve: peak moment {peak} kN·m, max curvature {curvature} 1/m', // needs-review
    'workbench.section-analysis.pm-summary': 'PM interaction: {count} points', // needs-review
    'workbench.section-analysis.column-angle': 'Direction', // needs-review
    'workbench.section-analysis.column-axial': 'N (kN)', // needs-review
    'workbench.section-analysis.column-moment': 'M (kN·m)', // needs-review
    'workbench.section-analysis.column-curvature': 'φ (1/m)', // needs-review
    'workbench.section-analysis.column-state': 'State', // needs-review
    'workbench.section-analysis.state.elastic': 'Elastic', // needs-review
    'workbench.section-analysis.state.cracked': 'Cracked', // needs-review
    'workbench.section-analysis.state.yielding': 'Yielding', // needs-review
    'workbench.section-analysis.state.ultimate': 'Ultimate', // needs-review
    'workbench.section-analysis.summary-fibers': '{count} fibers', // needs-review
    'workbench.section-analysis.summary-peak': 'peak M {moment} kN·m (φ {curvature})', // needs-review
    'workbench.section-analysis.summary-yield': 'yield M {moment} kN·m', // needs-review
    'workbench.section-analysis.summary-ultimate': 'ultimate curvature {curvature} 1/m', // needs-review
    'workbench.section-analysis.summary-axial-range': 'compression upper bound {compression} kN / tension upper bound {tension} kN', // needs-review
    'workbench.section-analysis.geometry': 'A {area} m² · Iv {iv} m⁴ · Iw {iw} m⁴', // needs-review
    'workbench.section-analysis.engine-missing':
      'Section analysis engine unavailable: run pnpm run build to build bio-struct-analysis and restart the demo server.', // needs-review
    'workbench.section-analysis.curve-failed': 'M-φ computation failed: {message}', // needs-review
    'workbench.section-analysis.pm-failed': 'PM interaction computation failed: {message}', // needs-review
    'workbench.section-analysis.open-failed': 'Cannot open the section analysis window: {message}', // needs-review

    'workbench.library.material': 'Material library', // needs-review

    'workbench.load.style': 'Load pattern…', // needs-review
    'workbench.load.generate': 'Generate combinations', // needs-review
    'workbench.load.edit': 'Edit load…', // needs-review
    'workbench.load.remove': 'Delete loads', // needs-review

    'workbench.dialog.saving': 'Saving…', // needs-review
    'workbench.dialog.submitting': 'Submitting…', // needs-review
    'workbench.dialog.confirm-title': 'Please confirm', // needs-review
    'workbench.load.generate-prompt-title': 'Generate load combinations', // needs-review
    'workbench.load.generate-prompt-label': 'Combination generator', // needs-review
    'workbench.dialog.no-confirm': 'The host provides no confirmation dialog (api.ui.confirm); the action was cancelled.', // needs-review
    'workbench.dialog.no-confirm-close': 'The host provides no confirmation dialog (api.ui.confirm); the window was closed and unsaved edits were discarded.', // needs-review
    'workbench.dialog.generate': 'Generate', // needs-review
    'workbench.section.preview-title': 'Section shape preview', // needs-review
    'workbench.section.preview-placeholder': 'Incomplete parameters — no preview', // needs-review
    'workbench.section.part.lower-flange': ' (lower flange {width}×{thickness})',
    'workbench.section.part.rect': 'Rect',
    'workbench.section.part.circle': 'Circle',
    'workbench.section.part.circle-tube': 'Circular tube',
    'workbench.section.part.rect-tube': 'Square tube',
    'workbench.section.part.box': 'Box',
    'workbench.section.part.tee': 'Tee',
    'workbench.section.part.channel': 'Channel',
    'workbench.section.part.angle': 'Angle',
    'workbench.section.part.zed': 'Zed',
    'workbench.section.part.general': 'General section A={area} m²',
    'workbench.section.part.rebar-layer': '{count}Φ{diameter} rebar layer',
    'workbench.section.part.unknown-shape': 'Shape {shape}',
    'workbench.section.part.solid': 'Solid',
    'workbench.section.part.cable-area': 'Cable A={area}',
    'workbench.section.part.cable-area-with-material': 'Cable A={area} · {material}',
    'workbench.section.composite-type': 'Composite',
    'workbench.section.role.concrete': 'Concrete',
    'workbench.section.role.tube': 'Steel tube',
    'workbench.section.role.steel': 'Steel section',
    'workbench.section.role.rebar': 'Rebar',
    'workbench.label.not-in-document': '#{id} (not in document)',
    'workbench.properties.composite.code': 'Code {code}',
    'workbench.properties.composite.confinement': 'Confinement {value}',
    'workbench.properties.composite.slip': 'Slip {value}',
    'workbench.selected-results.spectrum.modes': 'Modes {count}',
    'workbench.selected-results.spectrum.target': ' (target {value})',
    'workbench.selected-results.spectrum.mass-ratio': 'Mass participation {ratios}{target}',
    'workbench.selected-results.spectrum.period': 'Period {min}–{max} s',
    'workbench.selected-results.spectrum.directional': 'Directional factors {factors}',
    'workbench.selection.empty': 'Nothing selected',
    'workbench.selection.member-item': 'Member #{id}',
    'workbench.selection.node-item': 'Joint #{id}',
    'workbench.selection.members-count': '{count} members',
    'workbench.selection.nodes-count': '{count} joints',
    'workbench.selection.summary': 'Selected {parts}',
    'workbench.stage.unknown-kind': 'Unknown kind',
    'workbench.stage.unnamed': 'Unnamed stage {index}',
    'workbench.tab.member-design': 'Member design',
    'workbench.define.missing.definitions':
      'This host does not expose definition editing (missing /api/struct/definitions); bridge the definition commands in the host.',
    'workbench.define.missing.time-function':
      'This host does not expose time-function editing (missing /api/struct/definitions/time-function); bridge that endpoint in the host.',
    'workbench.define.missing.mass-source':
      'This host does not expose mass-source editing (missing /api/struct/definitions/mass-source); bridge that endpoint in the host.',
    'workbench.define.missing.response-spectrum':
      'This host does not expose response-spectrum editing (missing /api/struct/definitions/response-spectrum); bridge that endpoint in the host.',
    'workbench.define.missing.link-property':
      'This host does not expose Link property editing (missing /api/struct/definitions/link-property); bridge saveLinkProperty in the host.',
    'workbench.define.missing.solid-section':
      'This host does not expose solid-section editing (missing /api/struct/definitions/solid-section); bridge saveSolidSection in the host.',
    'workbench.define.missing.case':
      'This host does not expose load-case editing (missing /api/struct/load-cases); bridge that endpoint in the host.',
    'workbench.define.missing.combination':
      'This host does not expose combination editing (missing /api/struct/load-combinations); bridge that endpoint in the host.',
    'workbench.define.missing.loads':
      'This host does not expose load editing (missing /api/struct/loads or /api/struct/patterns); bridge the load commands in the host.',
    'workbench.dialog.open-failed.material': 'Cannot open the material definition window: {message}',
    'workbench.dialog.open-failed.time-function': 'Cannot open the time-function window: {message}',
    'workbench.dialog.open-failed.mass-source': 'Cannot open the mass-source window: {message}',
    'workbench.dialog.open-failed.response-spectrum': 'Cannot open the response-spectrum library window: {message}',
    'workbench.dialog.open-failed.link-property': 'Cannot open the Link property definition window: {message}',
    'workbench.dialog.open-failed.frame-section': 'Cannot open the frame section definition window: {message}',
    'workbench.dialog.open-failed.surface-section': 'Cannot open the surface section definition window: {message}',
    'workbench.dialog.open-failed.cable-section': 'Cannot open the cable section definition window: {message}',
    'workbench.dialog.open-failed.solid-section': 'Cannot open the solid section definition window: {message}',
    'workbench.dialog.open-failed.case': 'Cannot open the load-case definition window: {message}',
    'workbench.dialog.open-failed.combination': 'Cannot open the combination definition window: {message}',
    'workbench.dialog.open-failed.load': 'Cannot open the load editor window: {message}',
    'workbench.warn.services-missing':
      'The host has no api.services (old host): the structural selection service bio.selection.v1 was not published. Panels and selection still work, but the AI assistant cannot read the current structural selection.',
    'workbench.warn.selection-service-publish-failed': 'Failed to publish the structural selection service {id}: {message}',
    'workbench.warn.no-source':
      'Structural workbench: no data source connected; panels show only a waiting hint. Bridge ctx.structAnalysis and struct/* events in the host.',
    'workbench.warn.no-source-status': 'Structural workbench: no data source',
    'workbench.warn.source-invalid': 'The structural workbench data source is unavailable: {message}',
    'workbench.warn.tab-register-failed': 'Failed to register the “Member design” tab: {message}',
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
    'workbench.selected-members': "Members", // needs-review
    'workbench.results-table': "Results table", // needs-review
    'workbench.loads': "Loads", // needs-review
    'workbench.checks': "Checks", // needs-review
    'workbench.messages': "Messages", // needs-review
    'workbench.error': "Error", // needs-review
    'workbench.warning': "Warning", // needs-review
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
    'workbench.line-load': "Frame load", // needs-review
    'workbench.area-load': "Surface load", // needs-review
    'workbench.temperature-load': "Temperature load", // needs-review
    'workbench.tables.solid-stress-skipped': 'Not recovered', // needs-review
    'workbench.tables.solid-stress-skipped-note': 'Stress recovery for hex8-tl (geometrically nonlinear solids) is not implemented in the kernel: these rows have **no** stress result, not zero stress (see solidStressesSkipped in the result API).', // needs-review
    'workbench.face-pressure-load': "Solid face pressure", // needs-review
    'workbench.strain-load': "Strain load", // needs-review
    'workbench.displacement-load': "Prescribed displacement", // needs-review
    'workbench.pattern': "Pattern", // needs-review
    'workbench.target': "Target", // needs-review
    'workbench.component': "Component", // needs-review
    'workbench.value': "Value", // needs-review
    'workbench.actions': "Actions", // needs-review
    'workbench.delete': "Delete", // needs-review
    'workbench.no-loads-yet': "No loads yet", // needs-review
    'workbench.table': "Table", // needs-review
    'workbench.frame': "Frame", // needs-review
    'workbench.surface': "Surface", // needs-review
    'workbench.solid': "Solid", // needs-review
    'workbench.surfaceBehavior': "Surface behavior", // needs-review
    'workbench.surfaceBehavior.shell': "Shell", // needs-review
    'workbench.surfaceBehavior.plate': "Plate", // needs-review
    'workbench.surfaceBehavior.membrane': "Membrane", // needs-review
    'workbench.surfaceBehavior.tension-membrane': "Tension membrane (tension only)", // needs-review
    'workbench.surfaceBehavior.none': "Loads only", // needs-review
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
    'workbench.frequent': "Frequent", // needs-review
    'workbench.quasi-permanent': "Quasi-permanent", // needs-review
    'workbench.accidental': "Accidental", // needs-review
    'workbench.local-u': "Local u", // needs-review
    'workbench.local-v': "Local v", // needs-review
    'workbench.local-w': "Local w", // needs-review
    'workbench.global-x': "Global X", // needs-review
    'workbench.global-y': "Global Y", // needs-review
    'workbench.global-z': "Global Z", // needs-review
    'workbench.gravity': "Gravity (-Z)", // needs-review
    'workbench.unknown': "Unknown", // needs-review
    'workbench.unspecified': "Unspecified", // needs-review

    'workbench.link.label': "Link #{id}", // needs-review
    'workbench.link.detail': "{summary} · {first} ↔ {second}", // needs-review
    'workbench.link.id': "ID", // needs-review
    'workbench.link.name': "Name", // needs-review
    'workbench.link.endpoint1': "Endpoint 1", // needs-review
    'workbench.link.endpoint2': "Endpoint 2", // needs-review
    'workbench.link.delete': "Delete", // needs-review
    'workbench.link.delete-title': "Delete link #{id} (Ctrl+Z to undo)", // needs-review
    'workbench.link.delete-confirm': "Delete link #{id}? You can undo it with Ctrl+Z.", // needs-review
    'workbench.link.edit-unavailable': "No link editor is available (bio-plugin-struct is not assembled); cannot open the link edit dialog.", // needs-review
    'workbench.link.delete-unavailable': "No link editor is available (bio-plugin-struct is not assembled); cannot delete the link.", // needs-review
    'workbench.link.missing': "Selected link #{id} is not in the current document (it may have been deleted); select it again.", // needs-review
    'workbench.link.beta': "β", // needs-review
    'workbench.link.link-axes': "Explicit local axes", // needs-review
    'workbench.link.link-axes-x': "x axis", // needs-review
    'workbench.link.link-axes-y': "y axis", // needs-review
    'workbench.link.link-ground': "Grounded", // needs-review
    'workbench.link.ground-yes': "Yes (1 joint, j end grounded)", // needs-review
    'workbench.link.ground-label': "Grounded (j end)", // needs-review
    'workbench.link.property': "Link property", // needs-review
    'workbench.link.property-missing': "Property #{id} (not in document)", // needs-review
    'workbench.link.property-unset': "Not set (choose a Link property in the link editor)", // needs-review
    'workbench.link.property.type': "Type", // needs-review
    'workbench.link.property.name': "Property name", // needs-review
    'workbench.link.property.id': "Property ID", // needs-review
    'workbench.link.property.mass': "Mass", // needs-review
    'workbench.link.property.weight': "Weight", // needs-review
    'workbench.link.property.rot-inertia': "Rotational inertia", // needs-review
    'workbench.link.property.def-length': "Reference length", // needs-review
    'workbench.link.property.def-area': "Reference area", // needs-review
    'workbench.link.property.p-delta': "P-Delta parameters", // needs-review
    'workbench.link.property.coupled-stiffness': "Coupled stiffness matrix", // needs-review
    'workbench.link.property.coupled-damping': "Coupled damping matrix", // needs-review
    'workbench.link.property.frequency-dependent': "Frequency-dependent properties", // needs-review
    'workbench.link.property.matrix-zero': "6×6 matrix is all zeros", // needs-review
    'workbench.link.property.fixed': "Fixed", // needs-review
    'workbench.link.property.nonlinear': "Nonlinear", // needs-review
    'workbench.link.property.type.linear': "Linear", // needs-review
    'workbench.link.property.type.coupled-linear': "Coupled linear", // needs-review
    'workbench.link.property.type.multi-linear-elastic': "Multi-linear elastic", // needs-review
    'workbench.link.property.type.multi-linear-plastic': "Multi-linear plastic", // needs-review
    'workbench.link.property.type.gap': "Gap", // needs-review
    'workbench.link.property.type.hook': "Hook", // needs-review
    'workbench.link.property.type.damper': "Damper", // needs-review
    'workbench.link.property.type.plastic-wen': "Plastic (Wen)", // needs-review
    'workbench.link.property.type.rubber-isolator': "Rubber isolator", // needs-review
    'workbench.link.property.type.high-damping-rubber-isolator': "High-damping rubber isolator", // needs-review
    'workbench.link.property.type.friction-isolator': "Friction isolator", // needs-review
    'workbench.link.property.type.tc-friction-isolator': "T/C friction isolator", // needs-review
    'workbench.link.property.hysteresis.kinematic': "Kinematic hardening",
    'workbench.link.property.hysteresis.takeda': "Takeda model",
    'workbench.link.property.hysteresis.pivot': "Pivot model",
    'workbench.define.link-property': "Properties", // needs-review
    'workbench.group.link-property': "Link properties", // needs-review
    'workbench.link-property.dialog-title': "Define Link property", // needs-review
    'workbench.link-property.list-title': "Link properties", // needs-review
    'workbench.link-property.new': "+ New", // needs-review
    'workbench.link-property.empty': "No Link properties yet; click New to create the first one.", // needs-review
    'workbench.link-property.name': "Name", // needs-review
    'workbench.link-property.name-placeholder': "e.g. Isolator Z", // needs-review
    'workbench.link-property.type': "Type", // needs-review
    'workbench.link-property.select-placeholder': "(not specified)", // needs-review
    'workbench.link-property.directions-title': "Directional properties (6 local DOFs)", // needs-review
    'workbench.link-property.direction-enabled': "Enable direction", // needs-review
    'workbench.link-property.effective-stiffness': "Effective stiffness ke", // needs-review
    'workbench.link-property.effective-damping': "Effective damping ce", // needs-review
    'workbench.link-property.matrix-help': "6×6 symmetric matrix (36 row-major numbers; spaces / newlines / commas allowed).", // needs-review
    'workbench.link-property.frequency-help': "Frequency-dependent properties JSON (used by steady-state); empty = not defined.", // needs-review
    'workbench.link-property.advanced': "Advanced parameters",
    'workbench.link-property.no-source': "The host does not provide Link property editing (missing /api/struct/definitions/link-property); bridge saveLinkProperty first.", // needs-review
    'workbench.link-property.load-failed': "Failed to load Link properties: {message}", // needs-review
    'workbench.link-property.save-failed': "Failed to save the Link property.", // needs-review
    'workbench.link-property.delete-failed': "Failed to delete the Link property.", // needs-review
    'workbench.link-property.saved': "Saved Link property \"{name}\" (#{id})", // needs-review
    'workbench.link-property.deleted': "Deleted Link property \"{name}\"", // needs-review
    'workbench.link-property.delete-confirm': "Delete Link property \"{name}\"?", // needs-review
    'workbench.link-property.delete-title': "Delete Link property", // needs-review
    'workbench.link-property.delete-detail': "A property referenced by a member cannot be deleted; update the reference first.", // needs-review
    'workbench.link-property.delete-confirm-label': "Delete", // needs-review
    'workbench.link-property.discard-confirm': "Changes are not applied; discard them?", // needs-review
    'workbench.link-property.discard-title': "Unapplied changes", // needs-review
    'workbench.link-property.discard-detail': "Discarding drops this edit; already saved content is unaffected.", // needs-review
    'workbench.link-property.discard-confirm-label': "Discard", // needs-review

    'workbench.tree.title': 'Model', // needs-review
    'workbench.tree.expand-all': 'Expand all', // needs-review
    'workbench.tree.collapse-all': 'Collapse all', // needs-review
    'workbench.tree.expand-all-title': 'Expand every group (including dynamic groups such as construction stages)', // needs-review
    'workbench.tree.collapse-all-title': 'Collapse every group, leaving only headers and counts', // needs-review
    'workbench.tree.actions-empty': 'The model tree has no groups to expand or collapse', // needs-review
    'workbench.tree.panel': 'Model tree', // needs-review
    'workbench.tree.nodes': 'Nodes', // needs-review
    'workbench.tree.members': 'Frames', // needs-review
    'workbench.tree.slabs': 'Surfaces', // needs-review
    'workbench.tree.solids': 'Solids', // needs-review
    'workbench.tree.cables': 'Cables', // needs-review
    'workbench.cable': 'Cable', // needs-review
    'workbench.tree.supports': 'Supports', // needs-review
    'workbench.tree.constraints': 'Constraints', // needs-review
    'workbench.tree.prestress': 'Prestress / Cables', // needs-review
    'workbench.tree.loads': 'Loads', // needs-review
    'workbench.tree.stages': 'Construction stages', // needs-review
    'workbench.tree.patterns': 'Patterns', // needs-review
    'workbench.tree.combinations': 'Combinations', // needs-review
    'workbench.tree.no-document': 'No project document is open.', // needs-review
    'workbench.tree.unnamed': 'Unnamed', // needs-review
    'workbench.tree.empty-nodes': 'No displayable nodes in the document (members lack valid control points).', // needs-review
    'workbench.tree.empty-members': 'No frame members in the document.', // needs-review
    'workbench.tree.empty-members-stage': 'No active frame members in the current stage.', // needs-review
    'workbench.tree.empty-slabs': 'No surface members in the document.', // needs-review
    'workbench.tree.empty-solids': 'No solids in the document.', // needs-review
    'workbench.tree.empty-cables': 'No cable members in the document.', // needs-review
    'workbench.tree.surface-element': '{type} · {count} corners', // needs-review
    'workbench.tree.surface-corners-invalid': '{count} corners (a surface accepts 3 or 4)', // needs-review
    'workbench.tree.solid-element': '{type} · {count} vertices', // needs-review
    'workbench.tree.solid-vertices-invalid': 'vertex count {count} (expected 4 or 8)', // needs-review
    'workbench.tree.empty-slabs-stage': 'No active surface members in the current stage.', // needs-review
    'workbench.tree.empty-supports': 'No joints with supports in the document.', // needs-review
    'workbench.tree.empty-constraints': 'No rigid floor assumption and no two-node links (calculated as a flexible floor).', // needs-review
    'workbench.tree.empty-prestress': 'The current document has no prestress patterns.', // needs-review
    'workbench.tree.empty-stages': 'The document defines no construction stages (analysed in a single pass).', // needs-review
    'workbench.tree.empty-everything': 'No members or nodes in the document.', // needs-review
    'workbench.tree.empty-patterns': 'No load patterns.', // needs-review
    'workbench.tree.empty-cases': 'No load cases.', // needs-review
    'workbench.tree.empty-combinations': 'No load combinations.', // needs-review
    'workbench.tree.stage-all': 'Single pass (all members)', // needs-review
    'workbench.tree.no-stages': 'The document defines no construction stages', // needs-review
    'workbench.tree.stage-participate': 'All {count} members participate', // needs-review
    'workbench.tree.stage-label': 'Stage {index} · {name}', // needs-review
    'workbench.tree.stage-activates': '{count} newly activated members', // needs-review
    'workbench.tree.stage-group-problem': '{count} newly activated members ({problems} groups cannot be expanded)', // needs-review
    'workbench.tree.stage-count': '{count} stages', // needs-review
    'workbench.tree.stage-active': '{active} / {total} active', // needs-review
    'workbench.tree.rigid-diaphragm': 'Rigid diaphragm', // needs-review
    'workbench.tree.load-only-shell': 'Loads only', // needs-review
    'workbench.tree.prestress-detail': 'Prestress pattern (the kernel has no cable element; edit loads by pattern)', // needs-review
    'workbench.tree.pattern-label': 'Pattern #{id} · {name}', // needs-review
    'workbench.tree.entity-label': '{kind} #{id} · {name}', // needs-review
    'workbench.tree.summary-selection': '{members} members selected', // needs-review
    'workbench.tree.summary-selection-nodes': ' / {count} nodes', // needs-review
    'workbench.tree.support-target-missing': 'Joint location missing (not at any member end)', // needs-review
    'workbench.tree.node-support-badge': 'Support', // needs-review
    'workbench.tree.node-csys-badge': 'Local axes', // needs-review
    'workbench.tree.support-target': 'Member #{member} {end} end', // needs-review
    'workbench.tree.isolated-node': 'Isolated node #{index}', // needs-review
    'workbench.tree.isolated-badge': 'Isolated', // needs-review
    'workbench.isolated.delete': 'Delete', // needs-review
    'workbench.isolated.delete-title': 'Delete isolated node #{id} (Ctrl+Z to undo)', // needs-review
    'workbench.isolated.delete-confirm': 'Delete isolated node #{id}? You can undo it with Ctrl+Z.', // needs-review
    'workbench.isolated.delete-unavailable': 'No structural viewport is available (bio-plugin-struct is not assembled); cannot delete the isolated node.', // needs-review
    'workbench.tree.support-with-springs': '{preset} (springs {springs})', // needs-review
    'workbench.tree.support-with-dofs': '{preset} ({dofs})', // needs-review
    'workbench.tree.support-dofs': 'Fixed {dofs}', // needs-review
    'workbench.tree.support-spring-dofs': 'Springs {dofs}', // needs-review
    'workbench.tree.support-with-dof-count': '{preset} {fixed}/6', // needs-review
    'workbench.tree.support-spring-count': '+{count} spring', // needs-review
    'workbench.tree.more': 'Show more ({count} remaining)…', // needs-review
    'workbench.tree.stage-banner': 'Current stage: stage {index} · {name}', // needs-review
    'workbench.tree.stage-banner-detail': ' ({active} / {total} members)', // needs-review
    'workbench.tree.show-all-stages': 'Show all', // needs-review
    'workbench.tree.no-groups': 'No groups in the document.', // needs-review
    'workbench.tree.extra-groups': 'The document has {count} other groups ({kinds}). The generic tree lists only the containers; membership and kind semantics belong to the specialisation that declares them.', // needs-review
    'workbench.tree.stage-problem': 'Current stage #{id} is not in the current document; showing all members.', // needs-review
    'workbench.tree.sections': 'Sections', // needs-review
    'workbench.tree.frame-sections': 'Frame sections', // needs-review
    'workbench.tree.surface-sections': 'Surface sections', // needs-review
    'workbench.tree.solid-sections': 'Solid sections', // needs-review
    'workbench.tree.cable-sections': 'Cable sections', // needs-review
    'workbench.tree.empty-cable-sections': 'No cable sections in the document.', // needs-review
    'workbench.tree.empty-cable-sections-hint': 'New cable section', // needs-review
    'workbench.tree.empty-solid-sections': 'No solid sections yet', // needs-review
    'workbench.tree.empty-solid-sections-hint': 'Create one in Solid > Solid section… (material reference only)', // needs-review
    'workbench.tree.materials': 'Materials', // needs-review
    'workbench.tree.empty-sections': 'No sections defined yet', // needs-review
    'workbench.tree.empty-frame-sections': 'No frame sections defined yet', // needs-review
    'workbench.tree.empty-surface-sections': 'No surface sections defined yet', // needs-review
    'workbench.tree.empty-materials': 'No materials defined yet', // needs-review
    'workbench.tree.empty-sections-hint': 'Create one in Frames → Frame sections… or Surfaces → Surface sections…', // needs-review
    'workbench.tree.empty-frame-sections-hint': 'Create one in Frames → Frame sections…', // needs-review
    'workbench.tree.empty-surface-sections-hint': 'Create one in Surfaces → Surface sections…', // needs-review
    'workbench.tree.empty-materials-hint': 'Create one in Define → Material…', // needs-review
    'workbench.tree.definition-usage': 'Referenced {count} times', // needs-review
    'workbench.tree.definition-unused': 'Not referenced', // needs-review
    'workbench.tree.definition-title': '{label} · {usage}: {members}{more}', // needs-review
    'workbench.tree.definition-title-empty': '{label} · {usage}', // needs-review
    'workbench.tree.definition-member-separator': ', ', // needs-review
    'workbench.tree.definition-more': 'and {count} more', // needs-review
    'workbench.tree.unused-section-notice': 'This section is not referenced by any member', // needs-review
    'workbench.tree.unused-material-notice': 'This material is not referenced by any member', // needs-review
    'workbench.tree.open-definition-failed': 'Cannot open the definition dialog: {message}', // needs-review

    'workbench.support.fixed': 'Fixed', // needs-review
    'workbench.support.pinned': 'Pinned', // needs-review
    'workbench.support.roller': 'Roller', // needs-review
    'workbench.support.spring': 'Spring', // needs-review
    'workbench.support.one-way': 'One-way', // needs-review
    'workbench.support.custom': 'Custom', // needs-review

    'workbench.properties.title': 'Properties', // needs-review
    'workbench.properties.panel': 'Properties', // needs-review
    'workbench.properties.readonly-hint': 'Read-only fields of the selected entity', // needs-review
    'workbench.properties.tabs-label': 'Property categories', // needs-review
    'workbench.properties.tab.geometry': 'Geometry', // needs-review
    'workbench.properties.tab.physical': 'Physical', // needs-review
    'workbench.properties.tab.loads': 'Loads', // needs-review
    'workbench.properties.block.geometry-empty': 'No geometry properties to show', // needs-review
    'workbench.properties.block.physical-empty': 'No physical properties to show', // needs-review
    'workbench.properties.loads.empty': 'No loads to show for the current selection', // needs-review
    'workbench.properties.loads.hint': 'Edit loads on the Loads tab; this panel only shows the loads acting on the current selection.', // needs-review
    'workbench.properties.loads.cases': 'Load cases: {cases}', // needs-review
    'workbench.properties.loads.more': '{count} more not shown', // needs-review
    'workbench.properties.loads.member': 'Member #{id}', // needs-review
    'workbench.properties.loads.transfer': 'Transfer {value}', // needs-review
    'workbench.properties.loads.face-pressure': 'Face {face} · q {q}', // needs-review
    'workbench.properties.loads.temperature': 'Uniform ΔT {value}', // needs-review
    'workbench.properties.loads.temperature-gradient': 'Gradient {value}', // needs-review
    'workbench.properties.loads.temperature-alpha': 'α {value} 1/K', // needs-review
    'workbench.properties.loads.strain': 'ε0 {value}', // needs-review
    'workbench.properties.loads.strain-surface': 'εx {ex} · εy {ey} · γxy {gxy}', // needs-review
    'workbench.properties.loads.pattern-label': 'Pattern #{id}', // needs-review
    'workbench.properties.loads.default-pattern': 'Unspecified pattern', // needs-review
    'workbench.properties.loads.edit': 'Edit', // needs-review
    'workbench.properties.loads.edit-title': 'Open the load editor for this entry (one edit, one undo)', // needs-review
    'workbench.properties.loads.edit-failed': 'The load editor could not open: {message}', // needs-review
    'workbench.properties.offsets.title': 'End offsets (local axes)', // needs-review
    'workbench.properties.offsets.end.i': 'end i', // needs-review
    'workbench.properties.offsets.end.j': 'end j', // needs-review
    'workbench.properties.offsets.axis-x': 'u axial', // needs-review
    'workbench.properties.offsets.axis-y': 'v vertical', // needs-review
    'workbench.properties.offsets.axis-z': 'w transverse', // needs-review
    'workbench.properties.inspector.save-failed': 'Saving failed and the server gave no readable reason.', // needs-review
    'workbench.properties.table.field': 'Property', // needs-review
    'workbench.properties.table.value': 'Value', // needs-review
    'workbench.properties.multi-value': 'Multiple', // needs-review
    'workbench.properties.multi-empty': 'The selected entities have no common properties', // needs-review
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
    'workbench.properties.multi-summary-hint': '. Selection exceeds the exact-intersection limit of {limit} objects, so per-entity properties were skipped and only summary statistics are shown', // needs-review
    'workbench.properties.summary.selected': 'Selected', // needs-review
    'workbench.properties.summary.selected-value': '{count} selected ({found} in document)', // needs-review
    'workbench.properties.summary.nodes': 'Nodes', // needs-review
    'workbench.properties.summary.frames': 'Frames', // needs-review
    'workbench.properties.summary.surfaces': 'Surfaces', // needs-review
    'workbench.properties.summary.solids': 'Solids', // needs-review
    'workbench.properties.summary.cables': 'Cables', // needs-review
    'workbench.properties.summary.links': 'Links', // needs-review
    'workbench.properties.summary.other': 'Other', // needs-review
    'workbench.properties.summary.distributed': 'Multiple ({count} kinds): {items}', // needs-review
    'workbench.properties.connected-members': 'Connected members', // needs-review
    'workbench.properties.member-item': '#{id} {kind}', // needs-review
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
    // ── member β / end offsets: local-coordinate inline editing ──────
    'workbench.properties.orientation.beta-hint': 'Rotation about the member axis (degrees; right-hand rule, positive i→j)', // needs-review
    'workbench.properties.orientation.current-value': 'Current value in the document (read-only); the input on the right is the draft to save', // needs-review
    'workbench.properties.orientation.axis-x': 'Axis u (i→j)', // needs-review
    'workbench.properties.orientation.axis-y': 'Section vertical v', // needs-review
    'workbench.properties.orientation.axis-z': 'Section transverse w', // needs-review
    'workbench.properties.orientation.axes-hint': 'Local: u axial · v vertical · w transverse', // needs-review
    'workbench.properties.orientation.global-preview': 'Global: X {x} / Y {y} / Z {z} m', // needs-review
    'workbench.properties.orientation.save': 'Save', // needs-review
    'workbench.properties.orientation.invalid-beta': 'β must be a number in degrees; a blank value is not treated as 0.', // needs-review
    'workbench.properties.orientation.invalid-offset': 'Offset end {end} {axis} must be a finite number (mm); a blank value is not treated as 0.', // needs-review
    'workbench.properties.orientation.nonlinear-beta': 'The current analysis is geometrically nonlinear (or arc-length): β ≠ 0 derives Ivw ≠ 0, which corotational elements do not support. Use linear analysis or set β to 0.', // needs-review
    'workbench.properties.orientation.nonlinear-offsets': 'The current analysis is geometrically nonlinear (or arc-length): corotational elements do not support end rigid offsets. Place a node at the offset point, or use linear analysis.', // needs-review
    'workbench.properties.orientation.nonlinear-warning': 'β / offsets are unavailable under geometrically nonlinear (or arc-length) analysis: corotational elements do not support Ivw coupling or end rigid offsets; saving is blocked.', // needs-review
    'workbench.properties.orientation.unchanged': 'No changes.', // needs-review
    'workbench.properties.orientation.saved': 'Saved.', // needs-review
    'workbench.properties.orientation.no-fetch': 'This environment has no fetch, so the member β / offsets cannot be saved.', // needs-review
    'workbench.properties.orientation.network-error': 'Save failed (network error): {message}', // needs-review
    'workbench.properties.orientation.http-error': 'Save was rejected (HTTP {status}), but the server gave no readable reason.', // needs-review
    'workbench.properties.orientation.unavailable': 'Invalid member geometry: the local frame cannot be computed. Fix the endpoint coordinates first.', // needs-review
    'workbench.properties.orientation.reinterpreted': 'Member geometry or β has changed: the offsets are reinterpreted in the current local axes (the global offsets in the document are unchanged).', // needs-review
    // ── Member-level subdivision count (property numeric input) ────────
    'workbench.properties.segments': 'Subdivision segments', // needs-review
    'workbench.properties.segments.unit': '{count} segments', // needs-review
    'workbench.properties.segments.hint':
      'Split the member into N equal segments along its length (1 = no subdivision, 1–64). Intermediate nodes and elements increase; end releases / offsets stay on the first and last segment only.', // needs-review
    'workbench.properties.segments.invalid': 'Subdivision segments must be an integer from 1 to 64 (decimals, negatives and blanks are rejected).', // needs-review
    'workbench.properties.segments.taper':
      'This member is tapered: the taper already subdivides it by stations, so adding subdivision segments is not supported yet. Remove the taper first.', // needs-review
    'workbench.properties.segments.saved': 'Saved.', // needs-review
    // ── Variable section (read-only geometry row) ──────────────────────
    'workbench.properties.taper': 'Variable section', // needs-review
    'workbench.properties.taper.value':
      'i {iName} → j {jName} · {kind} · {segments} segments/interval', // needs-review
    'workbench.properties.segments.unchanged': 'No changes.', // needs-review
    'workbench.properties.segments.multi-different': 'Multiple values', // needs-review
    'workbench.properties.segments.multi-hint': 'With multiple members selected only the common value is shown; editing is disabled.', // needs-review
    'workbench.properties.segments.no-fetch': 'This environment has no fetch, so the subdivision segments cannot be saved.', // needs-review
    'workbench.properties.segments.network-error': 'Save failed (network error): {message}', // needs-review
    'workbench.properties.segments.http-error': 'Save was rejected (HTTP {status}), but the server gave no readable reason.', // needs-review
    // ── End releases (property checkboxes + tree hinge marker) ─────────
    'workbench.properties.releases.title': 'End releases', // needs-review
    'workbench.properties.releases.hint':
      'Checked = this end transfers no force in that DOF (end force 0). Same translation / torsion at both ends = mechanism; rv / rw at both ends = standard hinge. Clearing all = rigid.', // needs-review
    'workbench.properties.releases.end-i': 'End i', // needs-review
    'workbench.properties.releases.end-j': 'End j', // needs-review
    'workbench.properties.releases.dof.du': 'du (N)', // needs-review
    'workbench.properties.releases.dof.dv': 'dv (Vv)', // needs-review
    'workbench.properties.releases.dof.dw': 'dw (Vw)', // needs-review
    'workbench.properties.releases.dof.ru': 'ru (T)', // needs-review
    'workbench.properties.releases.dof.rv': 'rv (Mv)', // needs-review
    'workbench.properties.releases.dof.rw': 'rw (Mw)', // needs-review
    'workbench.properties.releases.mechanism-tip': 'Releasing both ends would form a mechanism; release only one end', // needs-review
    'workbench.properties.releases.multi-note':
      'Multi-selection: checks apply to every selected member; partially released DOFs show as indeterminate.', // needs-review
    'workbench.properties.releases.saved': 'End releases saved.', // needs-review
    'workbench.properties.releases.history-many': 'Modify end releases of {count} members', // needs-review
    'workbench.properties.releases.no-fetch': 'This environment has no fetch, so member end releases cannot be saved.', // needs-review
    'workbench.properties.releases.network-error': 'Saving end releases failed (network error): {message}', // needs-review
    'workbench.properties.releases.http-error': 'Saving end releases was rejected (HTTP {status}), but the server gave no readable reason.', // needs-review
    'workbench.tree.released': 'hinge', // needs-review
    // ── Surface behaviour editor (surface.behavior) ──────────────────
    'workbench.properties.surfaceBehavior.triangle':
      'This is a **triangle surface** (3 corners): shell derives shell3, plate derives plate3, membrane derives membrane3; ' +
      'nonlinear static / arc-length uses the corotational triangle variants (plate3-corotational / membrane3-corotational). ' +
      'Inclined planes are allowed — the kernel generates nodal local bases from the surface normal (the results show "inclined-surface automatic local bases"). ' +
      'A pure plate accepts normal pressure and temperature gradient only; a pure membrane accepts in-plane traction and uniform temperature only; the corotational triangle variants do not support temperature. ' +
      'Loads-only (none) derives no element and transfers loads to surrounding frames or corners by triangle-centroid two-way distribution or by one-way strips; ' +
      'tension membranes still require a quad surface, so that option is not offered for triangles.', // needs-review
    'workbench.properties.surfaceGeometry.title': 'Geometry (read-only)', // needs-review
    'workbench.properties.surfaceGeometry.shape': 'Triangle surface · {count} corners', // needs-review
    'workbench.properties.surfaceGeometry.shape-triangle': 'Triangle surface · {count} corners', // needs-review
    'workbench.properties.surfaceGeometry.shape-quad': 'Quad surface · {count} corners', // needs-review
    'workbench.properties.surfaceGeometry.area': 'Area: {area} m²', // needs-review
    'workbench.properties.surfaceGeometry.normal': 'Normal: ({normal})', // needs-review
    'workbench.properties.surfaceGeometry.readonly':
      'The triangle geometry comes from drawing triangulation (3DFACE / single-loop HATCH / ear-clipped closed polyline): ' +
      'change the outline in CAD and re-import; the surface mesh editor belongs to P6.3.', // needs-review
    'workbench.properties.surfaceBehavior.title': 'Surface behaviour', // needs-review
    'workbench.properties.surfaceBehavior.hint':
      'Decides what this surface derives: shell derives shell4 (triangle surfaces derive shell3); plate derives plate4 / plate3 (pure bending, corotational plate4-corotational / plate3-corotational for nonlinear); membrane derives membrane4 / membrane3 (pure in-plane, corotational membrane4-corotational / membrane3-corotational for nonlinear); loads-only derives no element and only transfers surface loads to the surrounding frames. Plate / membrane support inclined planes (the kernel generates nodal local bases automatically; triangle surfaces included); linear / modal use the linear variants, nonlinear static / arc-length use the corotational variants; buckling / time history / staged construction are not supported. Triangle surfaces allow shell / plate / membrane / loads-only; tension membranes remain quad-only.', // needs-review
    'workbench.properties.surfaceBehavior.save': 'Apply', // needs-review
    'workbench.properties.surfaceBehavior.saved': 'Surface behaviour saved: {behavior}.', // needs-review
    'workbench.properties.surfaceBehavior.unchanged': 'Already matches the document; nothing changed.', // needs-review
    'workbench.properties.surfaceBehavior.invalid': 'Surface behaviour must be shell / plate / membrane / tension membrane (tension only) / loads only.', // needs-review
    'workbench.properties.surfaceBehavior.no-fetch': 'No fetch in this environment; cannot save the surface behaviour.', // needs-review
    'workbench.properties.surfaceBehavior.http-error': 'Saving the surface behaviour failed (HTTP {status}) and the server gave no readable reason.', // needs-review
    'workbench.properties.surfaceBehavior.network-error': 'Saving the surface behaviour failed (network error): {message}', // needs-review
    'workbench.properties.surfaceBehavior.shell':
      'Shell: derives shell4 (Q4 membrane + MITC4 bending); the next solve uses this behaviour.', // needs-review
    'workbench.properties.surfaceBehavior.plate-membrane':
      'Plate / membrane: linear static / modal derives linear plate4 / membrane4 (plate3 / membrane3 on triangle surfaces); nonlinear static / arc-length derives corotational plate4-corotational / membrane4-corotational (plate3-corotational / membrane3-corotational on triangle surfaces). Inclined planes (any plane) get automatic nodal local bases from the kernel; warped quads are not supported (triangles are always planar). Pure plate accepts normal pressure and temperature gradient only; pure membrane accepts in-plane traction and uniform temperature only; the corotational variants do not support temperature. Buckling / P-Delta / time history / response spectrum / staged construction are not supported (use shell). Supports with local axes cannot coexist with plate / membrane.', // needs-review
    'workbench.properties.surfaceBehavior.inclined':
      'This surface is not axis-aligned: the kernel generates a local basis for each of its nodes from the surface normal (no local axes input needed); the results panel shows "inclined-surface automatic local bases (N nodes)". Do not give its supports local axes (axes) — kernel automatic bases and user nodal axes are mutually exclusive.', // needs-review
    'workbench.properties.surfaceBehavior.load-only':
      'Loads only (none): derives no element and contributes no stiffness; surface loads are transferred to the surrounding frames by the load-distribution rules, and the next solve uses this behaviour.', // needs-review
    'workbench.properties.surfaceBehavior.tension-membrane':
      'Tension membrane (tension only): derives tension-membrane4 (4 nodes, 3 translations per node; total-Lagrangian geometric nonlinearity). Only nonlinear static is allowed: linear / modal / buckling / P-Delta / time history / arc-length are rejected explicitly. Prestress comes from the surface section prestrain (ex / ey, negative = pretension) and gives a flat membrane its transverse stiffness, so it can carry wind pressure and self weight. Tension-only is an element-level active set: when every Gauss point has a non-positive maximum principal stress the whole element goes slack and its membrane forces are zero; in mixed tension/compression the compressive direction is not relieved separately (element-level approximation, not a wrinkle model). Results are in-plane Nx / Ny / Nxy plus a slack flag; no bending moments or shears. Triangle surfaces are not supported yet (quadrilateral TL membrane only).', // needs-review
    'workbench.properties.surface.prestrain': 'Prestrain ex / ey', // needs-review
    'workbench.properties.surfaceBehavior.derivation-other':
      'The document cannot be derived, but the server reason does not point at this member (it may come from another member).', // needs-review
    // ── Surface thickness (SectionDef.params.thickness) ─────────────
    'workbench.properties.thickness': 'Thickness', // needs-review
    'workbench.properties.thickness.hint':
      'Thickness belongs to the section definition (SectionDef.params.thickness, metres in the document): when several surfaces share the section, editing it changes all of them. A shell uses only the thickness: membrane stiffness E·t, bending stiffness E·t³/(12(1−ν²)).', // needs-review
    'workbench.properties.thickness.save': 'Apply', // needs-review
    'workbench.properties.thickness.saved': 'Surface-section thickness changed to {value} mm.', // needs-review
    'workbench.properties.thickness.invalid': 'Thickness must be a positive finite number (mm).', // needs-review
    'workbench.properties.thickness.unchanged': 'Already matches the document; nothing changed.', // needs-review
    'workbench.properties.thickness.not-surface':
      'The referenced section is not a surface section (no kind: \'surface\' and not a legacy thickness-only section), so the thickness is not edited here — open Frames → Frame sections… or Surfaces → Surface sections…, mark that section as a surface section and give it a thickness, or point this surface at a surface section.', // needs-review
    'workbench.properties.thickness.section-missing':
      'This surface has no section reference, so there is no thickness to show or edit. Pick a surface section for the member (or create one in Surfaces → Surface sections…).', // needs-review
    'workbench.properties.thickness.no-fetch': 'No fetch in this environment; cannot save the section thickness.', // needs-review
    'workbench.properties.thickness.network-error': 'Saving the section thickness failed (network error): {message}', // needs-review
    'workbench.properties.thickness.http-error': 'Saving the section thickness was rejected (HTTP {status}), but the server gave no readable reason.', // needs-review
    'workbench.properties.solid.element': 'Element type', // needs-review
    'workbench.properties.cable.element': 'Element type', // needs-review
    'workbench.properties.cable.analysis': 'Analysis path', // needs-review
    'workbench.properties.cable.analysis-value': 'Nonlinear static only (nonlinear-static)', // needs-review
    'workbench.properties.cable.prestrain': 'Prestrain ε0', // needs-review
    'workbench.properties.cable.area': 'Area A', // needs-review
    'workbench.properties.cable.axial-stiffness': 'Axial stiffness', // needs-review
    'workbench.properties.member.element-load-only': 'No element (loads only)', // needs-review
    'workbench.properties.solid.vertices': 'Vertex count', // needs-review
    'workbench.properties.solid.vertex': 'Vertex {index}', // needs-review
    'workbench.properties.solid.section-na': 'Not applicable (solids have no section)', // needs-review
    'workbench.properties.solid.hinged':
      'Shared nodes with frames are **hinged**: solid elements have no rotational DOFs, so a frame rotation is not transferred to the solid. Do not assume a rigid connection.', // needs-review
    'workbench.properties.solid.boundary':
      'P5.2 / P5.2b shipped: face pressure (face id + q), uniform solid temperature, geometrically nonlinear hex8-tl, material nonlinearity (hex8-j2, J2 isotropic hardening; stress includes εp and a plastic flag), rigid links (MPC, linear static only). Not yet: hex8-tl stress recovery (explicit skipped), tet4 nonlinearity, geometric + material coupling, kinematic hardening / damage, stress contours / node averaging; solid creation / vertex editing is P5.1b / P6.', // needs-review
    'workbench.properties.solid.material-nonlinear':
      'This model declares material nonlinearity: 8-vertex solids derive hex8-j2 (J2 isotropic hardening plasticity; the material needs fy). Frames / surfaces do not support material nonlinearity (explicitly rejected), and hex8-j2 only runs in nonlinear-static / arc-length.', // needs-review
    'workbench.properties.solid.vertices-hint': 'Vertex coordinates are read-only (metres), in document order; vertex editing needs an update-API extension and belongs to P5.1b.', // needs-review

    // ── Solid diagnostic codes (P5.1) ───────────────────────────────
    'workbench.issue.code.material-id-invalid': 'Material id must be a string (e.g. mat-1)', // needs-review
    'workbench.issue.code.material-name-invalid': 'Material name must be a non-empty string', // needs-review
    'workbench.issue.code.material-kind-invalid': 'Material kind is not a v8 kind', // needs-review
    'workbench.issue.code.material-kind-unknown': 'Material kind is unknown', // needs-review
    'workbench.issue.code.material-elastic-invalid': 'Material elastic constants (E / nu / density) are invalid or missing', // needs-review
    'workbench.issue.code.material-poisson-invalid': 'Material Poisson ratio is invalid', // needs-review
    'workbench.issue.code.material-density-invalid': 'Material density is invalid', // needs-review
    'workbench.issue.code.material-design-invalid': 'Material design strength is invalid', // needs-review
    'workbench.issue.code.material-fy-invalid': 'Material yield strength is invalid', // needs-review
    'workbench.issue.code.material-hardening-invalid': 'Material hardening modulus is invalid', // needs-review
    'workbench.issue.code.material-hardening-without-fy': 'Hardening modulus given without fy', // needs-review
    'workbench.issue.code.material-grade-invalid': 'Material grade must be a non-empty string', // needs-review
    'workbench.issue.code.material-constitutive-invalid': 'Material constitutive parameters are invalid', // needs-review
    'workbench.issue.code.material-color-invalid': 'Material color must be a string', // needs-review
    'workbench.issue.code.material-duplicate': 'Material id is duplicated', // needs-review
    'workbench.issue.code.material-missing': 'Referenced material does not exist', // needs-review
    'workbench.issue.code.part-id-invalid': 'Part id must be a non-empty string', // needs-review
    'workbench.issue.code.part-shape-invalid': 'Part shape is not supported by v8', // needs-review
    'workbench.issue.code.part-polygon-unsupported': 'v8 does not support polygon parts', // needs-review
    'workbench.issue.code.part-role-invalid': 'Part role is invalid', // needs-review
    'workbench.issue.code.part-role-material-mismatch': 'Part role does not match the material kind', // needs-review
    'workbench.issue.code.part-material-missing': 'Part material reference does not exist', // needs-review
    'workbench.issue.code.part-geometry-invalid': 'Part geometry is invalid (size / wall thickness)', // needs-review
    'workbench.issue.code.part-offset-invalid': 'Part centroid offset is invalid', // needs-review
    'workbench.issue.code.part-duplicate': 'Part id is duplicated', // needs-review
    'workbench.issue.code.part-malformed': 'Part shape is incomplete', // needs-review
    'workbench.issue.code.part-fiber-invalid': 'Part fiber discretization is invalid', // needs-review
    'workbench.issue.code.part-rebar-positions-invalid': 'Rebar layer positions are invalid (count / coordinates)', // needs-review
    'workbench.issue.code.section-id-invalid': 'Section id must be a string (e.g. sec-1)', // needs-review
    'workbench.issue.code.section-name-invalid': 'Section name must be a non-empty string', // needs-review
    'workbench.issue.code.section-family-invalid': 'Section family is invalid (frame / surface / solid)', // needs-review
    'workbench.issue.code.section-kind-invalid': 'Section kind is invalid (uniform / composite)', // needs-review
    'workbench.issue.code.section-kind-mismatch': 'Section kind does not match its parts count', // needs-review
    'workbench.issue.code.section-duplicate': 'Section id is duplicated', // needs-review
    'workbench.issue.code.section-parts-invalid': 'Section parts are invalid', // needs-review
    'workbench.issue.code.section-parts-missing': 'Section has no parts', // needs-review
    'workbench.issue.code.section-parts-count-invalid': 'Section parts count is invalid', // needs-review
    'workbench.issue.code.section-parts-too-few': 'A composite section needs at least two parts', // needs-review
    'workbench.issue.code.section-parts-unexpected': 'This shape does not accept parts', // needs-review
    'workbench.issue.code.section-part-shape-unknown': 'Section part shape is unknown', // needs-review
    'workbench.issue.code.section-part-role-invalid': 'Section part role is invalid', // needs-review
    'workbench.issue.code.section-part-material-missing': 'Section part has no material reference', // needs-review
    'workbench.issue.code.section-part-material-invalid': 'Section part material reference is invalid', // needs-review
    'workbench.issue.code.section-part-params-invalid': 'Section part parameters are invalid', // needs-review
    'workbench.issue.code.section-part-params-missing': 'Section part parameters are missing', // needs-review
    'workbench.issue.code.section-part-params-unknown': 'Section part has unknown parameters', // needs-review
    'workbench.issue.code.section-part-offset-invalid': 'Section part offset is invalid', // needs-review
    'workbench.issue.code.section-part-outline-invalid': 'Section part outline is invalid', // needs-review
    'workbench.issue.code.section-part-invalid': 'Section part is invalid', // needs-review
    'workbench.issue.code.section-part-nested-composite': 'Nested composite parts are not allowed', // needs-review
    'workbench.issue.code.section-composite-meta-missing': 'Composite section has no composite metadata', // needs-review
    'workbench.issue.code.section-composite-meta-invalid': 'Composite section metadata is invalid', // needs-review
    'workbench.issue.code.section-composite-meta-not-applicable': 'A uniform section should not carry composite metadata', // needs-review
    'workbench.issue.code.section-composite-composition-invalid': 'Composite section composition does not match the template', // needs-review
    'workbench.issue.code.section-composite-params-ignored': 'Composite section ignored some parameters', // needs-review
    'workbench.issue.code.section-composite-principal-angle': 'Principal angle is meaningless for a composite section', // needs-review
    'workbench.issue.code.section-reference-material-missing': 'Composite reference material does not exist', // needs-review
    'workbench.issue.code.section-thickness-missing': 'Surface section has no thickness', // needs-review
    'workbench.issue.code.section-thickness-invalid': 'Surface section thickness is invalid', // needs-review
    'workbench.issue.code.section-outline-invalid': 'Section outline is invalid', // needs-review
    'workbench.issue.code.section-principal-angle-invalid': 'Section principal angle is invalid', // needs-review
    'workbench.issue.code.section-properties-invalid': 'Explicit section properties are invalid', // needs-review
    'workbench.issue.code.section-properties-h-invalid': 'Explicit section height is invalid', // needs-review
    'workbench.issue.code.section-params-missing': 'Section parameters are missing', // needs-review
    'workbench.issue.code.section-params-invalid': 'Section parameters are invalid', // needs-review
    'workbench.issue.code.section-params-unknown': 'Section has unknown parameters', // needs-review
    'workbench.issue.code.section-shape-unknown': 'Section shape is unknown', // needs-review
    'workbench.issue.code.member-section-id-invalid': 'Member sectionId must be a string', // needs-review
    'workbench.issue.code.member-section-missing': 'Member section does not exist', // needs-review
    'workbench.issue.code.member-section-ignored': 'This member kind does not use sectionId', // needs-review
    'workbench.issue.code.frame-section-missing': 'Frame section is missing', // needs-review
    'workbench.issue.code.solid-analysis-unsupported': 'This analysis type does not support solids (P5.1: linear static / modal only)', // needs-review
    'workbench.issue.code.solid-element-analysis-unsupported': 'Solid elements do not take part in this analysis type', // needs-review
    'workbench.issue.code.solid-element-load-unsupported': 'Solid elements do not support this load type (use facePressures for face pressure)', // needs-review
    'workbench.issue.code.solid-linear-element-in-nonlinear': 'Linear solids cannot enter nonlinear analysis (use hex8-tl)', // needs-review
    'workbench.issue.code.solid-tet4-nonlinear-unsupported': 'tet4 has no geometrically nonlinear version (use hex8)', // needs-review
    'workbench.issue.code.solid-tet4-material-nonlinear-unsupported': 'tet4 has no material nonlinear version (use an 8-vertex hexahedron)', // needs-review
    'workbench.issue.code.solid-material-nonlinear-requires-solid': 'Material nonlinearity supports solids only (the model has no solid members)', // needs-review
    'workbench.issue.code.solid-material-nonlinear-member-kind-unsupported': 'Material nonlinearity supports solids only (frames / surfaces are not supported)', // needs-review
    'workbench.issue.code.solid-material-nonlinear-mixed-analysis': 'Material nonlinearity cannot share a model with other analysis cases', // needs-review
    'workbench.issue.code.solid-material-nonlinear-path-unsupported': 'Material nonlinearity supports standard / arc-length only', // needs-review
    'workbench.issue.code.solid-material-nonlinear-fy-missing': 'Material nonlinearity requires the material to define fy', // needs-review
    'workbench.issue.code.solid-material-geometric-mixed': 'Geometric and material nonlinearity cannot be mixed (hex8_tl + hex8_j2)', // needs-review
    'workbench.issue.code.solid-tl-j2-mixed': 'Geometrically and materially nonlinear solids cannot be mixed', // needs-review
    'workbench.issue.code.solid-j2-in-linear': 'Materially nonlinear solids cannot enter linear static', // needs-review
    'workbench.issue.code.solid-geometric-element-analysis-unsupported': 'Geometrically nonlinear solids cannot enter this analysis path', // needs-review
    'workbench.issue.code.solid-temperature-unsupported': 'This solid element has no temperature entry', // needs-review
    'workbench.issue.code.temperature-solid-gradient-unsupported': 'Solids only support uniform temperature (no gradient)', // needs-review
    'workbench.issue.code.solid-modal-nonlinear-model-mixed': 'Modal and geometrically nonlinear cases cannot share one solid model', // needs-review
    'workbench.issue.code.face-pressure-face-invalid': 'Face pressure: face id must be 1-6 / 1-4', // needs-review
    'workbench.issue.code.face-pressure-member-not-solid': 'Face pressure only applies to solid members', // needs-review
    'workbench.issue.code.face-pressure-q-invalid': 'Face pressure: q must be a finite number (N/m2)', // needs-review
    'workbench.issue.code.face-pressure-element-unsupported': 'This element has no face-pressure entry', // needs-review
    'workbench.issue.code.face-pressure-analysis-unsupported': 'This analysis type does not apply face pressure', // needs-review
    'workbench.issue.code.face-pressure-empty': 'Face pressure q=0 has no effect', // needs-review
    'workbench.issue.code.rigid-link-dofs-invalid': 'Rigid link DOF mask is invalid', // needs-review
    'workbench.issue.code.rigid-link-self-connection': 'Rigid link endpoints fall on the same node', // needs-review
    'workbench.issue.code.rigid-link-anchor-missing': 'Rigid link endpoint is not on a member / solid / link', // needs-review
    'workbench.issue.code.rigid-link-solid-rotation-not-transferred': 'Binding rotations at a solid end does not transfer moment', // needs-review
    'workbench.issue.code.rigid-link-analysis-unsupported': 'Rigid links are only for linear static', // needs-review
    'workbench.issue.code.mpc-analysis-unsupported': 'MPC is only for linear static', // needs-review
    'workbench.issue.code.mpc-dofs-invalid': 'MPC DOFs are invalid', // needs-review
    'workbench.issue.code.mpc-slave-dof-duplicate': 'One slave DOF is constrained by two MPCs', // needs-review
    'workbench.issue.code.solid-initial-strain-unsupported': 'Solid elements do not support initial strain loads', // needs-review
    'workbench.issue.code.solid-prescribed-displacement-unsupported': 'Solid elements do not support prescribed displacements', // needs-review
    'workbench.issue.code.solid-restraint-axes-unsupported': 'Solid elements do not support supports with local axes', // needs-review
    'workbench.issue.code.solid-rotational-load-unsupported': 'Solid elements have no rotational DOFs; rotational components cannot be applied', // needs-review
    'workbench.issue.code.solid-temperature-unsupported': 'Solid elements do not support temperature loads', // needs-review
    'workbench.issue.code.solid-thermal-unsupported': 'Solid elements do not support thermal expansion', // needs-review
    'workbench.issue.code.solid-line-load-unsupported': 'Solid elements do not support line (frame) loads', // needs-review
    'workbench.issue.code.solid-node-axes-unsupported': 'Solid-element nodes cannot use local axes', // needs-review
    'workbench.issue.code.solid-settlement-unsupported': 'Solid elements do not support support settlement', // needs-review
    'workbench.issue.code.solid-density-missing': 'The solid material has no density (needed for modal / self-weight)', // needs-review
    'workbench.issue.code.solid-rotational-dof-auto-constrained': 'Solid nodes have no rotational stiffness; rotational DOFs are auto-constrained', // needs-review
    'workbench.issue.code.solid-frame-connection-hinged': 'A shared solid-frame node is hinged (solids have no rotational DOFs)', // needs-review
    'workbench.issue.code.member-vertices-required': 'The solid is missing vertices', // needs-review
    'workbench.issue.code.member-vertices-count-invalid': 'A solid must have exactly 4 or 8 vertices', // needs-review
    'workbench.issue.code.member-vertices-invalid': 'Each solid vertex must be three finite numbers', // needs-review
    'workbench.issue.code.member-vertices-duplicate': 'The solid has duplicate vertices', // needs-review
    'workbench.issue.code.member-vertices-degenerate': 'The solid geometry is degenerate (zero volume or wrong vertex order)', // needs-review
    'workbench.issue.code.member-vertices-ignored': 'A non-solid member carries vertices (ignored by derivation)', // needs-review
    // ── Support properties / local axes (ADR-0027) ──────────────────
    'workbench.properties.support.preset': 'Preset', // needs-review
    'workbench.properties.support.dofs': 'Fixed DOFs', // needs-review
    'workbench.properties.support.no-dofs': 'None (spring support)', // needs-review
    'workbench.properties.support.spring-dofs': 'Spring DOFs', // needs-review
    'workbench.properties.support.dofs-edit': 'DOFs (checked = fixed)', // needs-review
    'workbench.properties.support.dofs-hint':
      'Any manual combination switches the preset to Custom; fixing and springing the same DOF is reported as a conflict (springs are edited in "Joint springs").', // needs-review
    'workbench.properties.support.dofs-apply': 'Apply DOFs', // needs-review
    'workbench.properties.support.dofs-saved': 'DOFs updated', // needs-review
    'workbench.properties.support.dofs-unchanged': 'No change', // needs-review
    'workbench.properties.support.dofs-empty':
      'Check at least one fixed DOF; for spring-only restraint use "Joint springs".', // needs-review
    'workbench.properties.support.springs': 'Spring stiffness (N/m, N·m/rad)', // needs-review
    'workbench.properties.node-mass': 'Added mass (kg / kg·m²)', // needs-review
    'workbench.properties.node-mass-none': 'None', // needs-review
    'workbench.properties.support.settlement': 'Settlement (m, rad)', // needs-review
    'workbench.properties.axes.title': 'Local axes', // needs-review
    'workbench.properties.axes.global': 'Follow global', // needs-review
    'workbench.properties.axes.custom': 'Custom (three rows, 4 decimals)', // needs-review
    'workbench.properties.axes.invalid': 'Custom (the document axes shape / geometry is invalid and cannot be displayed)', // needs-review
    'workbench.properties.axes.invalid-stored': 'The document axes are not a valid right-handed orthonormal basis: directions are not displayed, and they are never silently reused on apply. Rebuild them with the inputs below.', // needs-review
    'workbench.properties.axes.direction-label': 'Local u', // needs-review
    'workbench.properties.axes.direction-hint': 'Local u direction (global X / Y / Z components): v / w are generated as a right-handed orthonormal basis, keeping w as close to global +Z as possible.', // needs-review
    'workbench.properties.axes.alpha-hint': 'Rotate α (degrees) about global Z — a shortcut that puts local u in the horizontal plane at (cosα, sinα, 0).', // needs-review
    'workbench.properties.axes.generated-hint': 'Generated local axes (4 decimals; written to the document on apply):', // needs-review
    'workbench.properties.axes.invalid-direction': 'The {axis} component of the local u direction must be a finite number (an empty value is not treated as 0).', // needs-review
    'workbench.properties.axes.zero-direction': 'The local u direction cannot be the zero vector: enter at least one non-zero component.', // needs-review
    'workbench.properties.axes.invalid-alpha': 'The rotation angle α must be a finite number (degrees); an empty value is not treated as 0.', // needs-review
    'workbench.properties.axes.invalid-draft': 'The inputs still contain invalid values: fix the direction / α before applying.', // needs-review
    'workbench.properties.axes.apply': 'Apply', // needs-review
    'workbench.properties.axes.clear': 'Clear (follow global)', // needs-review
    'workbench.properties.axes.unchanged': 'Same as the current document value; nothing was written.', // needs-review
    'workbench.properties.axes.clear-noop': 'Already following global axes; there is nothing to clear.', // needs-review
    'workbench.properties.axes.saved': 'Local axes saved.', // needs-review
    'workbench.properties.axes.cleared': 'Local axes cleared: constraint directions return to the global axes.', // needs-review
    'workbench.properties.axes.linear-only': 'v1 is linear static only: modal / buckling / time-history / nonlinear analyses report an explicit error.', // needs-review
    'workbench.coordinates': 'Coordinates', // needs-review
    'workbench.node-members': 'Connected members', // needs-review
    'workbench.node-support': 'Support', // needs-review
    'workbench.node-support-free': 'Free node (no support)', // needs-review
    'workbench.node-links': 'Connected links', // needs-review
    'workbench.order': 'Sort order', // needs-review
    'workbench.elevation': 'Elevation', // needs-review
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
    'workbench.solid-title': 'Solid #{id}', // needs-review
    'workbench.node-title': 'Node #{id}', // needs-review
    'workbench.definitions.frame-section': 'Frame sections', // needs-review
    'workbench.definitions.surface-section': 'Surface sections', // needs-review
    'workbench.definitions.frame-section-title': 'Define frame section', // needs-review
    'workbench.definitions.surface-section-title': 'Define surface section', // needs-review
    'workbench.definitions.solid-section': 'Solid sections', // needs-review
    'workbench.definitions.solid-section-title': 'Define solid section', // needs-review
    'workbench.definitions.cable-section': 'Cable sections', // needs-review
    'workbench.definitions.cable-section-title': 'Define cable section', // needs-review
    'workbench.section-title': 'Section {name}', // needs-review
    'workbench.material-title': 'Material {name}', // needs-review
    'workbench.group-title': 'Group {name}', // needs-review

    // ── Generic explicit groups (P7.1 / ADR-0035) ──────────────────
    'workbench.group.groups': 'Groups', // needs-review
    'workbench.group.command-create': 'New group', // needs-review
    'workbench.group.command-rename': 'Rename group', // needs-review
    'workbench.group.command-delete': 'Delete group', // needs-review
    'workbench.group.command-assign': 'Add to group', // needs-review
    'workbench.group.command-unassign': 'Remove from group', // needs-review
    'workbench.group.select-first': 'Select a group in the model tree first (or click a group row to filter), then run this command.', // needs-review
    'workbench.group.select-members-first': 'Select at least one member first.', // needs-review
    'workbench.group.select-objects-first':
      'Nothing selected that can be added to a group: select members, links or derived nodes first.', // needs-review
    'workbench.group.objects.members': '{count} members', // needs-review
    'workbench.group.objects.links': '{count} links', // needs-review
    'workbench.group.objects.nodes': '{count} nodes', // needs-review
    'workbench.group.no-groups': 'This document has no generic groups yet; click "New group" first.', // needs-review
    'workbench.group.no-member-groups': 'The selected members are not in any generic group.', // needs-review
    'workbench.group.solving-disabled': 'A solve is running: the document cannot be edited until it finishes.', // needs-review
    'workbench.group.save-unavailable': 'This host does not provide the group write API (/api/struct/groups), so groups cannot be saved.', // needs-review
    'workbench.group.dialog-unavailable': 'This host does not provide dialogs (api.openDialog), so groups cannot be edited.', // needs-review
    'workbench.group.dialog-open-failed': 'Cannot open the group dialog: {message}', // needs-review
    'workbench.group.create-title': 'New group', // needs-review
    'workbench.group.rename-title': 'Rename group', // needs-review
    'workbench.group.delete-title': 'Delete group', // needs-review
    'workbench.group.assign-title': 'Add to group', // needs-review
    'workbench.group.unassign-title': 'Remove from group', // needs-review
    'workbench.group.create-confirm': 'Create', // needs-review
    'workbench.group.rename-confirm': 'Rename', // needs-review
    'workbench.group.delete-confirm': 'Delete', // needs-review
    'workbench.group.assign-confirm': 'Add', // needs-review
    'workbench.group.unassign-confirm': 'Remove', // needs-review
    'workbench.group.name': 'Name', // needs-review
    'workbench.group.name-placeholder': 'e.g. Zone A', // needs-review
    'workbench.group.target': 'Target group', // needs-review
    'workbench.group.default-name': 'Group {index}', // needs-review
    'workbench.group.create-lead': 'Create a group from the {count} selected members.', // needs-review
    'workbench.group.create-lead-objects': 'Create a group from the current selection: {objects}.', // needs-review
    'workbench.group.assign-lead-objects': 'Add the selected objects to the chosen group: {objects}.', // needs-review
    'workbench.group.unassign-lead-objects':
      'Remove the selected objects from the chosen group: {objects}; the objects themselves are kept.', // needs-review
    'workbench.group.create-lead-empty': 'No members are selected: an empty group will be created and can be filled later.', // needs-review
    'workbench.group.rename-lead': 'Only the name changes; members and the group type stay as they are.', // needs-review
    'workbench.group.delete-lead': 'Delete group "{name}"? Its {count} members are kept; only the association is removed. This can be undone.', // needs-review
    'workbench.group.assign-lead': 'Add the {count} selected members to the chosen group.', // needs-review
    'workbench.group.unassign-lead': 'Remove the {count} selected members from the chosen group; the members themselves are kept.', // needs-review
    'workbench.group.name-required': 'The group name cannot be empty.', // needs-review
    // ── Group display color / batch assignment (P7.3) ───────────────
    'workbench.group.color': 'Display color', // needs-review
    'workbench.group.color-none': 'Not set (not used for coloring)', // needs-review
    'workbench.group.color-title': 'Group color: {name}', // needs-review
    'workbench.group.color-lead': 'Color only affects display (tree swatch / color by group in the viewport), not analysis or results.', // needs-review
    'workbench.group.color-hex-placeholder': 'custom #rrggbb', // needs-review
    'workbench.group.color-invalid': 'Color must be 6 hex digits as #rrggbb.', // needs-review
    'workbench.group.color-clear': 'No color', // needs-review
    'workbench.group.color-confirm': 'Save color', // needs-review
    'workbench.group.color-action': 'Choose color…', // needs-review
    'workbench.group.color.preset.blue': 'Blue', // needs-review
    'workbench.group.color.preset.cyan': 'Cyan', // needs-review
    'workbench.group.color.preset.green': 'Green', // needs-review
    'workbench.group.color.preset.amber': 'Amber', // needs-review
    'workbench.group.color.preset.yellow': 'Yellow', // needs-review
    'workbench.group.color.preset.red': 'Red', // needs-review
    'workbench.group.color.preset.purple': 'Purple', // needs-review
    'workbench.group.color.preset.gray': 'Gray', // needs-review
    'workbench.group.command-color': 'Group color', // needs-review
    'workbench.group.color-saved': 'Group color saved.', // needs-review
    'workbench.group.saved': 'Group saved', // needs-review
    'workbench.group.save-rejected': 'The group save was rejected without a reason.', // needs-review
    'workbench.group.save-failed': 'Saving the group failed: {message}', // needs-review
    'workbench.group.membership': 'Type', // needs-review
    'workbench.group.membership-explicit': 'Generic group (explicit members)', // needs-review
    'workbench.group.member-count': 'Member count', // needs-review
    'workbench.group.member-kinds': 'Member types', // needs-review
    'workbench.group.member-kinds-value':
      'Frames {frame} / Surfaces {surface} / Solids {solid} / Links {links} / Nodes {nodes}', // needs-review
    'workbench.group.node-count': 'Node members', // needs-review
    'workbench.group.node-count-value': '{count} ({dangling} dangling)', // needs-review
    'workbench.group.note': 'Note', // needs-review
    'workbench.tree.groups': 'Groups', // needs-review
    'workbench.tree.group-count': '{count} groups', // needs-review
    'workbench.tree.group-members': '{count} members', // needs-review
    'workbench.tree.group-members-total':
      '{total} members (members {members} · links {links} · nodes {nodes})', // needs-review
    'workbench.tree.empty-groups': 'No generic groups in this document · select members and click "New group"', // needs-review
    'workbench.tree.group-missing-notice': 'This group is no longer in the document (it may have been deleted); select it again.', // needs-review
    'workbench.tree.selection-intersection-empty':
      'The selected groups / sections / materials have no nodes or members in common.', // needs-review
    'workbench.tables.group-filter': 'Group "{label}" ({count} members)', // needs-review
    'workbench.tables.empty-group-title': 'This group has no members', // needs-review
    'workbench.tables.empty-group-hint': 'Clear the filter to see all members, or add members to this group.', // needs-review
    'workbench.count-items': '{count}', // needs-review
    'workbench.count-roots': '{count}', // needs-review
    'workbench.list-separator': ', ', // needs-review
    'workbench.material.concrete': 'Concrete', // needs-review
    'workbench.material.steel': 'Steel', // needs-review
    'workbench.material.composite': 'Composite', // needs-review
    'workbench.material.rebar': 'Rebar', // needs-review
    'workbench.material.aluminum': 'Aluminum', // needs-review
    'workbench.material.timber': 'Timber', // needs-review
    'workbench.material.other': 'Other', // needs-review
    'workbench.entity-section-family.frame': 'Frame section', // needs-review
    'workbench.entity-section-family.surface': 'Surface section', // needs-review
    'workbench.entity-section-family.solid': 'Solid section', // needs-review
    'workbench.entity-section-family.cable': 'Cable section', // needs-review
    'workbench.properties.section-family': 'Section family', // needs-review
    'workbench.properties.section-kind': 'Composition', // needs-review
    'workbench.properties.section-uniform': 'Uniform (single part)', // needs-review
    'workbench.properties.section-composite': 'Composite', // needs-review
    'workbench.properties.section-part': 'part {id} ({role})', // needs-review
    'workbench.properties.section-parts': 'Parts', // needs-review
    'workbench.properties.section-properties': 'Section properties', // needs-review
    'workbench.properties.section-stiffness': 'Section stiffness', // needs-review
    'workbench.properties.section-mass': 'Mass per length', // needs-review
    'workbench.properties.section-reference-material': 'Reference material', // needs-review
    'workbench.properties.section-composite-parameters': 'Composite parameters', // needs-review
    'workbench.properties.grade': 'Grade', // needs-review
    'workbench.properties.design-strength': 'Design strength {key}', // needs-review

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
    'workbench.results.th-select-case':
      'This result has {count} time-history cases: pick one in the "Case / Combination" ribbon dropdown to see its peak table and time-displacement curve (peaks from different cases must not be mixed).', // needs-review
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
    'workbench.results.auto-constrained':
      'Auto-constrained {count} DOF (zero-stiffness in-plane / transverse DOF of pure plate / membrane surfaces, fixed implicitly by the kernel, not user supports; they produce reactions like explicit supports). Node / component (model node order, first 10 at most): {detail}', // needs-review
    'workbench.results.auto-constrained-item': 'node {node} · {component}', // needs-review
    'workbench.results.auto-local-axes':
      'Inclined-surface automatic local bases ({count} nodes): {nodes}. Suppressed DOFs at these nodes are interpreted in local bases generated automatically by the kernel from the surface normal (no user input), and they produce reactions like explicit supports.', // needs-review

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
    'workbench.results.th-ground-motion': 'Ground motion: {dof} · {kind}{points}', // needs-review
    'workbench.results.th-ground-motion-points': ' ({count} points)', // needs-review
    'workbench.results.th-wave-const': 'constant', // needs-review
    'workbench.results.th-wave-linear': 'linear', // needs-review
    'workbench.results.th-wave-trig': 'harmonic', // needs-review
    'workbench.results.th-wave-table': 'table', // needs-review
    'workbench.results.th-peaks-note': 'Peak table (click a row to switch curves): dt = {dt} s, steps = {steps}, up to 20 rows in descending absolute value.', // needs-review
    'workbench.results.peak-column': 'Peak displacement / rotation', // needs-review
    'workbench.results.frequency-column': 'Frequency f (Hz)', // needs-review
    'workbench.results.modal-title': 'Natural modes', // needs-review
    'workbench.results.no-case-view': 'No case results to display.', // needs-review
    'workbench.results.solver-meta': 'Solver {solver}', // needs-review
    'workbench.results.dofs-meta': '{dofs} DOFs per node', // needs-review

    'workbench.selected-results.no-selection':
      'Select one member or node in the model tree or viewport to see its results',
    'workbench.selected-results.multi-selection':
      '{count} objects selected; select exactly one member or node',
    'workbench.selected-results.ambiguous-selection': 'Keep only one member or node selected',
    'workbench.selected-results.select-case': 'Choose a case in the results case dropdown first',
    'workbench.selected-results.unsupported':
      'The current result is modal/buckling/time-history/staged analysis; the single-member/node panel supports static cases, response-spectrum results and combination envelopes. Switch to one of those or use the result table.',
    'workbench.selected-results.member.title': 'Member #{id}',
    'workbench.selected-results.member.title-named': 'Member #{id} · {name}',
    'workbench.selected-results.node.title': 'Node #{id}',
    'workbench.selected-results.type': 'Type',
    'workbench.selected-results.case': 'Case',
    'workbench.selected-results.element': 'Element',
    'workbench.selected-results.element-title': 'Element #{id}',
    'workbench.selected-results.component': 'Component',
    'workbench.selected-results.value': 'Value',
    'workbench.selected-results.i-end': 'i-end',
    'workbench.selected-results.j-end': 'j-end',
    'workbench.selected-results.displacements': 'Displacements',
    'workbench.selected-results.reactions': 'Reactions',
    'workbench.selected-results.no-end-forces':
      'This case has no local end forces (localEndForces missing or unrecognisable); member end forces are not interpreted.',
    'workbench.selected-results.cable-axial': 'Cable end tension T', // needs-review
    'workbench.selected-results.cable-note':
      'Cables carry tension only: this table reads the j-end force magnitude as the end tension ' +
      '(tension positive, 0 = slack). Tension varies along a catenary cable; the viewport draws ' +
      'the true shape from kernel sampling.', // needs-review
    'workbench.selected-results.cable-slack': 'slack', // needs-review
    'workbench.selected-results.no-derived-element':
      'Member #{id} has no derived element (or is absent from the member→element map); end forces are unavailable.',
    'workbench.selected-results.no-map':
      'The data source provides no member→element map (memberToElements) and no unique element match; the end forces of member #{id} cannot be located.',
    'workbench.selected-results.bad-map':
      'The member→element map (memberToElements) shape is unrecognised (a Map is required); the end forces of member #{id} cannot be located.',
    'workbench.selected-results.fallback-map':
      'This result has no member→element map; the single element with the same id (#{id}) is used as a fallback, which is a legacy convention.',
    'workbench.selected-results.element-missing':
      'Element #{id} is absent from the end-force table (the member→element map and the result disagree); its end forces are hidden.',
    'workbench.selected-results.bad-length':
      'Element #{id} has {length} end-force values instead of 12; it is not interpreted as a local 12-tuple.',
    'workbench.selected-results.element-not-local':
      'Element #{id} end forces are not a local 12-tuple (type/basis); they are not interpreted as member end forces.',
    'workbench.selected-results.axial-sign':
      'Axial force is positive in tension: N = −local[0] = +local[6] (sign flipped at the i-end, kept at the j-end).',
    'workbench.selected-results.surface-note':
      'Surface members have no local 12-tuple end forces; use the result table.',
    'workbench.selected-results.surface-summary':
      'Surface end-force summary (mixed components, magnitude only)',
    'workbench.selected-results.component-count': 'Components',
    'workbench.selected-results.max-abs': 'Max abs',
    'workbench.selected-results.no-displacements':
      'This case has no displacements (the solver returned no array).',
    'workbench.selected-results.displacement-bad-shape':
      'The displacement array shape is unrecognisable; this node result cannot be read.',
    'workbench.selected-results.displacement-length':
      'Displacement array length {length} is not a multiple of dofs={dofs} per node; this node result cannot be read.',
    'workbench.selected-results.displacement-non-finite':
      'This node displacement contains non-finite values (NaN/Infinity); no numbers are shown.',
    'workbench.selected-results.reaction-bad-shape':
      'The reaction array shape is unrecognisable; this node reaction cannot be read.',
    'workbench.selected-results.reaction-length':
      'Reaction array length {length} is not a multiple of dofs={dofs} per node; this node reaction cannot be read.',
    'workbench.selected-results.reaction-non-finite':
      'This node reaction contains non-finite values (NaN/Infinity); no numbers are shown.',
    'workbench.selected-results.no-reaction':
      'This node has no reaction (not a support / not restrained).',
    'workbench.selected-results.no-reaction-result': 'This result provides no reactions.',
    'workbench.selected-results.node-out-of-range':
      'Node #{node} is outside the result range ({count} nodes); this node result cannot be read.',
    'workbench.selected-results.bad-dofs':
      'The result has an invalid dofs={dofs} per node; node results cannot be located.',
    'workbench.selected-results.invalid-result':
      'Incomplete result data: the solver returned no result object.',
    'workbench.selected-results.invalid-cases':
      'Incomplete result data: the solver returned no cases.',
    'workbench.selected-results.case-missing':
      'Case "{case}" is not in the result; choose another case or solve again.',
    'workbench.selected-results.case-rejected':
      'Case / combination "{case}" was not produced: {reason}',
    'workbench.selected-results.envelope-kind': 'Combination envelope',
    'workbench.selected-results.spectrum-kind': 'Response spectrum (amplitudes)',
    'workbench.selected-results.envelope-note':
      'Combination envelope (component-wise worst case): min / max are per-component extremes and do not correspond to a single time of loading or deformation; governing is the branch with the larger absolute value (ties go to max).',
    'workbench.selected-results.envelope-sources': 'Combination sources: {list}',
    'workbench.selected-results.envelope-omission': 'Envelope omission {quantity}: {reason}',
    'workbench.selected-results.envelope-cell': 'min {min} / max {max} · governing {governing}',
    'workbench.selected-results.envelope-node-note':
      'Combination envelope shown as component-wise min / max; governing is the branch with the larger absolute value and does not represent a single time.',
    'workbench.selected-results.envelope-invalid': 'Combination envelope shape is unrecognised; min / max cannot be read.',
    'workbench.selected-results.envelope-no-end-forces':
      'The combination envelope has no end forces (end-forces not recovered); no fake zero table is shown.',
    'workbench.selected-results.envelope-no-displacements':
      'The combination envelope has no displacements (displacements missing); no fake zero table is shown.',
    'workbench.selected-results.envelope-no-reactions':
      'The combination envelope has no reactions (reactions missing); no fake zero table is shown.',
    'workbench.selected-results.envelope-branch-mismatch':
      'The min / max branches of the combination envelope have different array lengths and cannot be paired component-wise.',
    'workbench.selected-results.min': 'min',
    'workbench.selected-results.max': 'max',
    'workbench.selected-results.governing': 'Governing',
    'workbench.selected-results.spectrum-invalid':
      'The response-spectrum result lacks responseSpectrum / amplitude; amplitudes cannot be read.',
    'workbench.selected-results.spectrum-no-end-forces':
      'The response-spectrum result has no end-force amplitudes (end-forces not recovered); no fake zero table is shown.',
    'workbench.selected-results.spectrum-no-reactions':
      'The response-spectrum result has no reaction amplitudes (reactions not recovered); no fake zero table is shown.',
    'workbench.selected-results.spectrum-amplitude-note':
      'Response-spectrum end forces are positive amplitudes (not signed internal forces); shown by component index with no section sign conversion.',
    'workbench.selected-results.spectrum-force-summary-note':
      'Non-local-12-tuple end-force amplitudes only show a max-absolute summary, not beam-end components.',
    'workbench.selected-results.spectrum-displacement-note':
      'Response-spectrum displacements are positive amplitudes; no signed deformation is provided (choose a combination containing the spectrum for signed envelopes).',
    'workbench.selected-results.spectrum-reactions-note':
      'Reaction amplitudes are positive; only valid restrained DOFs in reactionDofs are listed.',
    'workbench.selected-results.spectrum-reaction-omitted':
      'Reactions omitted for these restrained DOFs (not real zero reactions): {labels} ({reason})',
    'workbench.selected-results.spectrum-summary': 'Response spectrum: {text}',
    'workbench.selected-results.spectrum-warning': 'Response-spectrum warning: {text}',
    'workbench.selected-results.no-cases':
      'This result has no displayable static case results; choose a static case or solve again.',
    'workbench.selected-results.case-result-bad':
      'The result of case "{case}" is not an object; end forces / displacements cannot be read.',

    'workbench.loads.load-deleted': 'Load deleted (Ctrl+Z to undo)', // needs-review
    'workbench.loads.unnamed-pattern': 'Unnamed pattern', // needs-review
    'workbench.loads.edit-load': 'Edit load', // needs-review
    'workbench.loads.confirm-close': 'The load has not been applied yet. Close anyway?', // needs-review
    'workbench.loads.new-pattern': '+ New pattern…', // needs-review
    'workbench.loads.coordinate-global': 'Global', // needs-review
    'workbench.loads.coordinate-joint-local': 'Follow the joint local axes (when defined)', // needs-review
    'workbench.loads.coordinate-local': 'Local', // needs-review
    'workbench.loads.coordinate-gravity': 'Gravity (-Z)', // needs-review
    'workbench.loads.coordinate': 'Coordinate system', // needs-review
    'workbench.loads.end-i': 'Start i', // needs-review
    'workbench.loads.end-j': 'End j', // needs-review
    'workbench.loads.sign-hint-nodal': 'Positive values point up (+Z); enter a negative value for downward loads', // needs-review
    'workbench.loads.sign-hint-axis': 'Positive values follow the positive coordinate axis; enter a negative value for downward loads', // needs-review
    'workbench.loads.sign-hint-gravity': 'Positive values point downward along world gravity (-Z); no sign guessing needed', // needs-review
    'workbench.loads.line-local-only': 'Frame loads currently support local directions only: the derive layer cannot convert a global direction into a member load.', // needs-review
    'workbench.loads.type-locked': ' (type fixed for this entry)', // needs-review
    'workbench.loads.type-locked-hint': 'This button always applies this load type; to change the type use the corresponding button on the Loads tab (Nodal load / Prescribed nodal displacement / Frame load / Temperature load / Strain load / Surface load).', // needs-review
    // ── Surface load transfer (ADR-0077): load editor target / distribution and legacy defaults ──
    'workbench.loads.transfer.target': 'Transfer target', // needs-review
    'workbench.loads.transfer.distribution': 'Transfer distribution', // needs-review
    'workbench.loads.transfer.distribution-placeholder': 'Choose…', // needs-review
    'workbench.loads.transfer.help':
      'The transfer target is set **per load** (ADR-0077): to shell applies the load to the surface\u2019s own element; to frames distributes one-way / two-way to surrounding frames, with one-way along area local axis 1 (corners 1\u21922) and no arbitrary rotation; to joints applies consistent nodal forces to the 3 / 4 corners. A load-only surface cannot use the shell target.', // needs-review
    'workbench.loads.transfer.target-shell': 'To shell', // needs-review
    'workbench.loads.transfer.target-frames': 'To frames', // needs-review
    'workbench.loads.transfer.target-joints': 'To joints', // needs-review
    'workbench.loads.transfer.distribution-one-way': 'One-way', // needs-review
    'workbench.loads.transfer.distribution-two-way': 'Two-way', // needs-review
    'workbench.loads.transfer.distribution-auto': 'Auto (legacy document compatibility)', // needs-review
    'workbench.loads.transfer.note-shell':
      'To shell: the load acts on the surface\u2019s own shell / plate / membrane element. A load-only surface (surface.behavior=none) cannot use the shell target; choose frames or joints for such a surface.', // needs-review
    'workbench.loads.transfer.note-frames':
      'To frames: distribute one-way or two-way to surrounding frames. One-way follows area local axis 1 (defined by corners 1\u21922 and cannot be rotated arbitrarily); when a whole edge has no frame, that edge\u2019s line load is converted into corner point forces instead of being dropped silently.', // needs-review
    'workbench.loads.transfer.note-joints':
      'To joints: apply consistent nodal forces to the 3 / 4 corners. Only translational forces are produced, with no joint moments; corners must be connected to the structure.', // needs-review
    'workbench.loads.transfer.note-legacy':
      'This legacy load has no transfer field: the values shown are the derive defaults (load-only surface \u2192 frames + auto, others \u2192 shell). Saving without changing transfer keeps the legacy default and writes no explicit field.', // needs-review
    'workbench.loads.transfer.note-auto-legacy':
      'auto is for legacy document compatibility only; new writes must choose one-way or two-way explicitly.', // needs-review
    'workbench.loads.transfer.note-shell-blocked':
      'The selection contains a load-only surface (behavior=none), which cannot use the shell target.', // needs-review
    'workbench.loads.transfer.error-target-required': 'Choose a transfer target (shell / frames / joints).', // needs-review
    'workbench.loads.transfer.error-distribution-required':
      'Frame transfer requires an explicit one-way or two-way distribution: new writes no longer use auto (auto is legacy-only).', // needs-review
    'workbench.loads.transfer.error-distribution-auto':
      'auto is for legacy document compatibility only; choose one-way or two-way explicitly for a new write or after changing the transfer settings.', // needs-review
    'workbench.loads.transfer.error-distribution-unexpected':
      "target='{target}' does not accept a transfer distribution: only frame transfer is split one-way / two-way.", // needs-review
    'workbench.loads.transfer.error-shell-load-only':
      'The selection contains a load-only surface (surface.behavior=none) with no shell / plate / membrane element: use frames or joints, or first change the surface to a stiffness-bearing behavior.', // needs-review
    'workbench.loads.transfer.error-malformed':
      'The load\u2019s original transfer field cannot be interpreted; choose the transfer target / distribution again before saving.', // needs-review
    'workbench.loads.transfer.summary': 'Surface load transfer: {parts}', // needs-review
    'workbench.loads.transfer.summary-target': '{target} {count}', // needs-review
    'workbench.loads.transfer.summary-frames': '{target} {count} ({distributions})', // needs-review
    'workbench.loads.transfer.summary-distribution': '{label} {count}', // needs-review
    'workbench.loads.transfer.summary-malformed': 'unrecognized {count}', // needs-review
    'workbench.loads.transfer.summary-separator': ', ', // needs-review
    'workbench.tree.pattern-loads': '{count} load(s)', // needs-review
    'workbench.loads.field.dt-uniform': 'Uniform temperature rise Δt', // needs-review
    'workbench.loads.field.dt-gradient': 'Temperature gradient ΔT', // needs-review
    'workbench.loads.field.alpha': 'Thermal expansion coefficient α', // needs-review
    'workbench.loads.field.eps0': 'Initial strain ε0', // needs-review
    'workbench.loads.ignored-option': 'Ignore this load (do not calculate)', // needs-review
    'workbench.loads.ignored-note':
      'When checked, this temperature / strain load does not enter any case: derivation skips it and leaves a warning in Checks. Uncheck to include it again. Member design still runs on the remaining effective results and is not disabled because ignored loads exist.', // needs-review
    'workbench.loads.field.ux': 'ux (translation X)', // needs-review
    'workbench.loads.field.uy': 'uy (translation Y)', // needs-review
    'workbench.loads.field.uz': 'uz (translation Z)', // needs-review
    'workbench.loads.field.rx': 'rx (rotation X)', // needs-review
    'workbench.loads.field.ry': 'ry (rotation Y)', // needs-review
    'workbench.loads.field.rz': 'rz (rotation Z)', // needs-review
    'workbench.loads.temperature-note':
      'Member gradient ΔT = T(local +z) − T(local −z); a positive value means the +z side is hotter. Leave α empty to use the member material alphaT. A load style is required, and the case factor multiplies the temperature difference.', // needs-review
    'workbench.loads.temperature-note-surface':
      'For surface members (shell / plate / membrane) temperature is an in-plane constrained strain: uniform dtUniform produces in-plane stress, while the gradient dtGradient acts through the plate thickness / shell normal (positive = the +n side is hotter). Leave α empty to use the member material alphaT; the case factor multiplies the temperature difference.', // needs-review
    'workbench.loads.strain-note':
      'ε0 is the uniform initial (stress-free) strain along the member, dimensionless: negative = pre-tension (axial force N>0 when restrained), positive = pre-compression; the kernel uses N = −E·A·ε0 for a member fixed at both ends. Scientific notation is supported (e.g. -5e-4).', // needs-review
    'workbench.loads.displacement-note':
      'Prescribed nodal displacement is a per-case specified displacement (not a model-level support settlement): translations in m, rotations in rad, along global positive directions. Empty = 0; at least one non-zero component is required. Multiple sources at the same node/DOF add linearly with the case factor. Only frame endpoints in linear-static / p-delta are supported; a non-zero spring on the same DOF is rejected.', // needs-review
    'workbench.loads.temperature-required':
      'A temperature load must give a uniform temperature rise dtUniform (K; negative = cooling). If only a gradient acts, enter 0 here and fill dtGradient.', // needs-review
    'workbench.loads.temperature-alpha-rule':
      'Leave empty to use the member material alphaT. α ≤ 0 is physically invalid.', // needs-review
    'workbench.loads.strain-required':
      'A strain load must give a uniform initial strain ε0 (dimensionless; negative = pre-tension; scientific notation such as 1e-4 is supported).', // needs-review
    'workbench.loads.strain-empty':
      'Initial strain ε0 must not be 0: it produces no constraint strain; enter a non-zero value.', // needs-review
    'workbench.loads.field.eps-x': 'εx (in-plane strain along local e1)', // needs-review
    'workbench.loads.field.eps-y': 'εy (in-plane strain along local e2)', // needs-review
    'workbench.loads.field.eps-gamma': 'γxy (engineering shear strain)', // needs-review
    'workbench.loads.strain-note-surface':
      'εx / εy / γxy are the in-plane initial (stress-free) strains of a shell / membrane, dimensionless, in the shell element local axes (e1 along edge 1→2, e2 = e3×e1, the same frame as surface loads / temperature). γxy is the engineering shear strain; the factor multiplies all three components. A free surface deforms freely with zero stress; internal force appears only when restrained. Scientific notation is supported (e.g. -5e-4).', // needs-review
    'workbench.loads.strain-required-surface':
      'A surface strain load must give all three components εx / εy / γxy (dimensionless, negative allowed; scientific notation such as 1e-4 is supported).', // needs-review
    'workbench.loads.strain-empty-surface':
      'The three surface strain components must not all be 0: the load produces no constraint strain; give at least one non-zero component.', // needs-review
    'workbench.loads.strain-mixed-targets':
      'The selection contains both frame members and surfaces: a frame strain is scalar ε0 while a surface strain is the triplet εx/εy/γxy, which one load cannot express. Apply twice (frames first, then surfaces).', // needs-review
    'workbench.loads.choose-target': '— Select a target member —', // needs-review
    'workbench.loads.target-required': 'No member selected: choose a target in the list.', // needs-review
    'workbench.loads.selection.title': 'Selected', // needs-review
    'workbench.loads.selection.empty':
      'Nothing is selected: select members, surfaces or joints in the viewport / model tree first.', // needs-review
    'workbench.loads.selection.counts':
      'frames {frames}, surfaces {surfaces}, solids {solids}, joints {nodes}', // needs-review
    'workbench.loads.selection.applied': '→ apply {count} × {type}', // needs-review
    'workbench.loads.selection.targets': '{targets}', // needs-review
    'workbench.loads.selection.no-targets': 'No compatible selection: {reason}', // needs-review
    'workbench.loads.mode': 'Apply mode', // needs-review
    'workbench.loads.mode.append': 'Append (keep existing)', // needs-review
    'workbench.loads.mode.replace': 'Replace (same pattern / kind / target)', // needs-review
    'workbench.loads.mode.replace-preview': 'Will replace {count} existing load(s)', // needs-review
    'workbench.loads.mode.replace-none': 'No existing load to replace (this run only appends)', // needs-review
    'workbench.loads.mode.span-append-only':
      'Span point loads only support append (existing nodal loads have no id; replace would delete other components on the same node).', // needs-review
    'workbench.loads.line.q1': 'q1 at end i', // needs-review
    'workbench.loads.line.q2': 'q2 at end j', // needs-review
    'workbench.loads.line.q2-hint': 'Empty = uniform (same as q1)', // needs-review
    'workbench.loads.line.shape-uniform': 'Uniform', // needs-review
    'workbench.loads.line.shape-triangle': 'Triangular (zero at i)', // needs-review
    'workbench.loads.line.shape-trapezoid': 'Trapezoidal', // needs-review
    'workbench.loads.line.resultant': 'Resultant L(q1+q2)/2 = {value} kN (L = {length} m)', // needs-review
    'workbench.loads.line.resultant-unknown': 'Resultant: select a frame member first to know L', // needs-review
    'workbench.loads.line.q2-invalid': 'q2 at end j must be a finite number (kN/m); empty means uniform.', // needs-review
    'workbench.loads.line.q1-q2-zero': 'Both end intensities are 0: the load does nothing; enter a non-zero intensity.', // needs-review
    'workbench.loads.span.position': 'Position a/L', // needs-review
    'workbench.loads.span.position-hint': '0–1; 0 / 1 means an endpoint (no split, end nodal load)', // needs-review
    'workbench.loads.span.distance': 'Distance from i', // needs-review
    'workbench.loads.span.components': 'Components (N / N·m, global)', // needs-review
    'workbench.loads.span.preview':
      'Will split member #{member} at {point} (new segment) and apply {components} at that node', // needs-review
    'workbench.loads.span.preview-endpoint':
      'Position is end {end} of member #{member}: no split, apply end nodal load {components}', // needs-review
    'workbench.loads.span.preview-reuse':
      'Position {point} already has a node: reuse it (no split), apply {components}', // needs-review
    'workbench.loads.span.preview-blocked': 'Member #{member} cannot be split: {reason}', // needs-review
    'workbench.loads.span.applied':
      'Split {split} member(s), created {created} segment(s), applied {loads} nodal load(s)', // needs-review
    'workbench.loads.span.no-position': 'Enter position a/L (0–1) or distance from end i.', // needs-review
    'workbench.loads.span.position-invalid': 'Position a/L must be a finite number between 0 and 1.', // needs-review
    'workbench.loads.span.components-empty':
      'All six components are empty/zero: this point load does nothing; enter at least one non-zero component.', // needs-review
    'workbench.loads.span.components-invalid': 'Component {key} must be a finite number (N / N·m).', // needs-review
    'workbench.loads.span.distance-invalid': 'Distance from end i must be a finite number (m).', // needs-review
    'workbench.loads.span.split-note': 'Split member #{member} (new #{newId}, at {point})', // needs-review
    'workbench.loads.apply.result': 'Applied {applied} load(s)', // needs-review
    'workbench.loads.apply.result-replaced': ', replaced {replaced}', // needs-review
    'workbench.loads.apply.notes': ' ({notes})', // needs-review
    'workbench.loads.select.nodal-empty':
      'No selected object can take a nodal load: select frame / surface members, or a member end joint (solids and isolated nodes are not supported).', // needs-review
    'workbench.loads.select.line-empty': 'No selected object can take a frame load: select frame members.', // needs-review
    'workbench.loads.select.temperature-empty':
      'No selected object can take a temperature load: select frame / surface members (or a solid for uniform heating).', // needs-review
    'workbench.loads.select.temperature-frame-empty':
      'No selected object can take a frame temperature load: select frame members.', // needs-review
    'workbench.loads.select.temperature-surface-empty':
      'No selected object can take a surface temperature load: select surface members.', // needs-review
    'workbench.loads.select.temperature-solid-empty':
      'No selected object can take a solid temperature: select solid members (uniform heating only).', // needs-review
    'workbench.loads.select.strain-empty':
      'No selected object can take a strain load: strain loads support frame members (scalar ε0) and shell / membrane surfaces (in-plane εx/εy/γxy). Pure plates (behavior = plate) have no membrane DOFs and load-only surfaces (behavior = none) derive no elements, so neither accepts surface strain.', // needs-review
    'workbench.loads.select.strain-frame-empty':
      'No selected object can take a frame strain load: select frame members.', // needs-review
    'workbench.loads.select.strain-surface-empty':
      'No selected object can take a surface strain load: shell / membrane surfaces only; pure plates (behavior = plate) and load-only surfaces (behavior = none) derive no membrane elements and do not accept surface strain.', // needs-review
    'workbench.loads.select.surface-empty': 'No selected object can take a surface load: select surface members.', // needs-review
    'workbench.loads.select.surface-shell-empty':
      'No selected object can take a surface load: select shell / plate / membrane surfaces; load-only surfaces have no shell element, so use Surface load transfer instead.', // needs-review
    'workbench.loads.select.surface-transfer-empty':
      'No selected object can take a surface load transfer: select surface members (including load-only surfaces).', // needs-review
    'workbench.loads.select.face-pressure-empty': 'No selected object can take a face pressure: select solid members.', // needs-review
    'workbench.loads.select.displacement-empty':
      'No selected object can take a prescribed displacement: select frame members or joints.', // needs-review
    'workbench.loads.select.span-point-empty':
      'No selected object can take a span point load: select frame members.', // needs-review
    'workbench.loads.no-compatible.nodal':
      'This document has no member that can take a nodal load: nodal loads can only anchor at frame or surface endpoints (i/j); solids and isolated nodes are not supported. Create a frame or surface first.', // needs-review
    'workbench.loads.no-compatible.line':
      'This document has no frame member that can take a frame load. Create a frame on the Model tab first.', // needs-review
    'workbench.loads.no-compatible.temperature':
      'This document has no member that can take a temperature load: the temperature entry supports frames, surfaces (shell / plate / membrane) and solids (uniform heating only). Create a frame or surface on the Model tab first.', // needs-review
    'workbench.loads.no-compatible.strain':
      'No target in this document can take a strain load: strain loads support frames (scalar ε0) and shell / membrane surfaces (in-plane triplet). Pure plates and load-only surfaces are not supported; create frames / shells / membranes on the Model tab first.', // needs-review
    'workbench.loads.no-compatible.surface':
      'This document has no surface member that can take a surface load. Create a surface on the Model tab first.', // needs-review
    'workbench.loads.no-compatible.displacement':
      'This document has no frame member that can take a prescribed nodal displacement: displacements are anchored at frame endpoints (i/j), and surface/solid corner DOFs have different semantics. Create a frame on the Model tab first.', // needs-review
    'workbench.loads.target.incompatible':
      'The current selection is {kind} #{id}, which cannot take a {type}; the first applicable member has been preselected — please confirm the target.', // needs-review
    'workbench.loads.target.not-member':
      'The current selection is not a member, so it cannot take a load directly; the first applicable member has been preselected — please confirm the target.', // needs-review
    'workbench.loads.target.member-missing': 'Selected member #{id} is no longer in this document; select again.', // needs-review
    'workbench.loads.target.node-normalized':
      'Node #{node} is shared by {count} member endpoints; it has been normalized to member #{member}, {end} end (smallest member id, per the document rule).', // needs-review
    'workbench.loads.target.node-member':
      'Node #{node} belongs to member #{member}; that member has been preselected as the {type} target — please confirm.', // needs-review
    'workbench.loads.target.node-missing':
      'Selected node #{node} is no longer among the derived nodes of this document (a member may just have been deleted); select again.', // needs-review
    'workbench.loads.target.node-not-endpoint':
      'Node #{node} is an interior control point or a non-end corner of member {members}: a document-level nodal load can only anchor at the first/last control point (points[0] / points[last]). Split the member at that node first, or choose a member endpoint.', // needs-review
    'workbench.loads.target.node-link-only':
      'Node #{node} is connected only to link(s) {links}, not to a member endpoint, so it cannot take a nodal load.', // needs-review
    'workbench.loads.target.position-removed': '{type} has no position concept; it can only be applied to joints.', // needs-review
    'workbench.loads.target.node-isolated': 'Joint #{node} is isolated: it does not enter the analysis IR and cannot take a nodal load.', // needs-review
    'workbench.loads.target.node-not-applicable':
      'Node #{node} belongs only to members that cannot take a {type} ({members}); choose an applicable member.', // needs-review
    'workbench.loads.target.isolated':
      'The selection is isolated node #{index}: isolated nodes never enter the analysis IR, so they cannot take a nodal load (NodalLoad can only anchor at member endpoints i/j). Select a member / member endpoint, or connect the node to a member first.', // needs-review
    'workbench.loads.target.link':
      'The selection is link #{id}: a link is not a member and cannot take a load directly; select a member at either of its ends.', // needs-review
    'workbench.loads.target.support-missing':
      'Selected support #{id} has no corresponding member endpoint; refresh and select again.', // needs-review
    'workbench.loads.target.shared-endpoint':
      'The {end} end of member #{member} shares a node with {count} member endpoints; per the document rule (smallest member id) the canonical anchor is member #{canonicalMember}, {canonicalEnd} end. A node should have only one nodal-load declaration (the validator reports nodal-load-conflict).', // needs-review
    'workbench.loads.target.shared-canonical':
      'The current target is already the canonical anchor for this node (member #{member}, {end} end — smallest member id).', // needs-review
    'workbench.loads.target.surface-nodal':
      'A nodal load on a surface anchors at the first/last points[0] / points[last] (the 1st / 3rd of the four corners); the other two corners cannot be expressed at the document layer.', // needs-review
    'workbench.loads.pattern-empty': 'This pattern has no loads yet: save it, then add loads one by one with Nodal load / Frame load / Surface load on the ribbon Loads tab.', // needs-review
    'workbench.loads.pattern-has-loads': 'This pattern has {count} load(s); view or delete them in the bottom load table (copying the pattern copies them too).', // needs-review
    'workbench.loads.self-weight': 'Self-weight factor', // needs-review
    'workbench.loads.self-weight-hint': '0 or blank = no self-weight', // needs-review
    'workbench.loads.delete-pattern': 'Delete pattern', // needs-review
    'workbench.loads.no-patterns': 'No load patterns yet: create one on the ribbon Definitions tab.', // needs-review

    'workbench.case-tree.title': 'Analysis', // needs-review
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
    'workbench.case-tree.summary': '{cases} cases · finished {finished} / not run {notRun} / cannot start {couldNotStart} / not finished {notFinished}', // needs-review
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
    'workbench.case-tree.expand-node': 'Expand dependencies of {name}', // needs-review
    'workbench.case-tree.collapse-node': 'Collapse dependencies of {name}', // needs-review
    'workbench.case-tree.run': 'Run this case', // needs-review
    'workbench.case-tree.running': 'Running', // needs-review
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
    'workbench.tables.no-element-forces': 'The result has no element end forces for this member (not exported by the solver, or the member is a surface / solid); the internal-force column shows —.', // needs-review
    'workbench.tables.no-frame-forces': 'The result has no frame-element end forces for this member (not exported by the solver, or the member is a surface / solid); the internal-force column shows —.', // needs-review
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
    'workbench.tables.definition-filter': 'Filtering: {kind} {label} ({count} members)', // needs-review
    'workbench.tables.definition-filter-clear': 'Clear', // needs-review
    'workbench.tables.definition-kind-section': 'Section', // needs-review
    'workbench.tables.definition-kind-material': 'Material', // needs-review
    'workbench.tables.empty-definition-title': 'No members use this definition', // needs-review
    'workbench.tables.empty-definition-hint': 'Click "Clear" to show all members.', // needs-review
    'workbench.tables.results-stale-hint': 'The document changed and the old result is stale; the UI shows no old values, recalculate.', // needs-review
    'workbench.tables.results-unsolved-hint': 'After clicking "Solve" (F5), maximum displacement, location, maximum bending moment and support reactions are listed per case here.', // needs-review
    'workbench.tables.results-invalid-hint': 'The solver returned no cases; no numbers to display, run the analysis again.', // needs-review
    'workbench.tables.node-index': 'Node {index}', // needs-review
    'workbench.tables.element-id': 'Element #{id}', // needs-review
    'workbench.tables.moment-missing-note': 'Maximum bending moment shows —: the result has no per-element end forces (localEndForces), or the end-force table shape is unrecognised.', // needs-review
    'workbench.tables.case-label.response-spectrum': '{name} · response spectrum (amplitudes)', // needs-review
    'workbench.tables.case-label.envelope': '{name} · combination envelope', // needs-review
    'workbench.tables.envelope-cell': 'min {min} / max {max} · governing {governing}', // needs-review
    'workbench.tables.envelope-note':
      'Combination envelope (component-wise worst case): the cell min / max are the branch extremes and governing is the larger absolute value; it does not represent a single loading state.', // needs-review
    'workbench.tables.envelope-invalid': 'Combination envelope shape is unrecognised.', // needs-review
    'workbench.tables.envelope-omission': 'Combination envelope omission {quantity}: {reason}', // needs-review
    'workbench.tables.spectrum-note':
      'Response-spectrum cases show positive displacement / end-force / reaction amplitudes (not signed static results); for signed envelopes pick a combination envelope containing the spectrum.', // needs-review
    'workbench.tables.spectrum-invalid': 'The response-spectrum result lacks responseSpectrum.', // needs-review
    'workbench.tables.spectrum-no-displacement': 'The response-spectrum result lacks the combined displacement amplitude.', // needs-review
    'workbench.tables.spectrum-no-amplitude': 'The response-spectrum result lacks amplitude (end-force / reaction amplitudes).', // needs-review
    'workbench.tables.spectrum-no-end-forces': 'The response-spectrum result has no end-force amplitudes (end-forces).', // needs-review
    'workbench.tables.spectrum-no-reactions': 'The response-spectrum result has no reaction amplitudes (reactions).', // needs-review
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
    'workbench.tables.loads-note': '{count} loads ({patterns} patterns). Deletion is undoable with Ctrl+Z. The per-load editor was removed with the right-hand Loads panel; to change a load, delete it and apply it again with the corresponding Nodal load / Frame load / Surface load button on the Loads tab.', // needs-review
    'workbench.tables.loads-empty-hint': 'Start with Nodal load / Frame load / Surface load on the ribbon Loads tab; checking "Surface" and applying a dead load in grid generation also creates loads.', // needs-review
    'workbench.tables.confirm-delete-load': 'Delete {description}?', // needs-review
    'workbench.tables.delete-load-unsupported': 'Deleting a load requires the host to provide the saveLoad interface (POST /api/struct/loads); the current data source has no upgrade endpoint.', // needs-review
    'workbench.tables.delete-load-failed': 'Failed to delete the load, but the server gave no reason.', // needs-review

    // Result table "by component" view (P46). Symbols (N / V_v / M_w) and units
    // (kN / kN·m / mm) are engineering notation and stay untranslated.
    'workbench.component.overview': 'Overview', // needs-review
    'workbench.component.solid-stress': 'Solid stress', // needs-review
    'workbench.tables.col.element': 'Element / vertices', // needs-review
    'workbench.tables.col.element-id': 'Element', // needs-review
    'workbench.tables.col.element-kind': 'Type', // needs-review
    'workbench.tables.col.solid-max': 'max σ_vM / Pa', // needs-review
    'workbench.tables.col.solid-eps-p': 'max εp', // needs-review
    'workbench.tables.col.solid-plastic': 'Plastic', // needs-review
    'workbench.tables.solid-plastic-yes': 'Plastic', // needs-review
    'workbench.tables.solid-plastic-no': 'Elastic', // needs-review
    'workbench.tables.col.sigma-xx': 'σxx / Pa', // needs-review
    'workbench.tables.col.sigma-yy': 'σyy / Pa', // needs-review
    'workbench.tables.col.sigma-zz': 'σzz / Pa', // needs-review
    'workbench.tables.col.tau-xy': 'τxy / Pa', // needs-review
    'workbench.tables.col.tau-yz': 'τyz / Pa', // needs-review
    'workbench.tables.col.tau-zx': 'τzx / Pa', // needs-review
    'workbench.tables.element-invalid': 'vertex count {count} (expected 4 or 8)', // needs-review
    'workbench.tables.solid-stress-note':
      'Pa, tension positive; max σ_vM is the maximum over all integration points; the six components are the centroid (parametric origin) representatives. Material nonlinearity (hex8_j2) also reports max εp and a plastic flag (0 / elastic means no yielding).', // needs-review
    'workbench.tables.solid-stress-combination-note':
      'Combination results do not superpose stress; linear-static case results only.', // needs-review
    'workbench.tables.solid-stress-empty-title': 'No solid stress results', // needs-review
    'workbench.tables.solid-stress-empty-hint':
      'Solid stress is exported for linear-static results and for material-nonlinear (hex8_j2) nonlinear-static / arc-length results; when the model has no solids, the solver did not export it, or only combinations / other non-static cases were solved, there is nothing to show here.', // needs-review
    'workbench.tables.solid-stress-unsolved-hint': 'After solving, solid stress is listed per element here; combination results do not superpose stress.', // needs-review
    'workbench.component.displacement': 'Displacement', // needs-review
    'workbench.component.axial': 'Axial N', // needs-review
    'workbench.component.shear-v': 'Shear V_v', // needs-review
    'workbench.component.shear-w': 'Shear V_w', // needs-review
    'workbench.component.torsion': 'Torsion T', // needs-review
    'workbench.component.moment-v': 'Bending M_v', // needs-review
    'workbench.component.moment-w': 'Bending M_w', // needs-review
    'workbench.tables.col.member': 'Member', // needs-review
    'workbench.tables.col.end': 'End', // needs-review
    'workbench.tables.col.value': 'Value', // needs-review
    'workbench.tables.col.unit': 'Unit', // needs-review
    'workbench.tables.component-unknown': 'Unknown result component "{component}".', // needs-review
    'workbench.tables.component-no-result': 'This case has no result data, so component extremes cannot be given.', // needs-review
    'workbench.tables.component-no-end-forces': 'The result has no end-force table (localEndForces), so internal-force components are not available; 0 is not shown instead.', // needs-review
    'workbench.tables.component-no-membrane-forces':
      'The result has no tension-membrane results (tensionMembraneForces; only nonlinear-static tension membranes produce them), so in-plane Nx / Ny / Nxy are not available; 0 is not shown instead.', // needs-review
    'workbench.tables.component-no-map': 'The data source provides no member→element map (memberToElements), so element end forces cannot be attributed to members.', // needs-review
    'workbench.tables.component-bad-map': 'The member→element map (memberToElements) shape is unrecognised (a Map is required), so element end forces cannot be attributed to members.', // needs-review
    'workbench.tables.component-no-frame-forces': 'The result has no frame-element end forces for the members (not exported by the solver, or the members are surfaces / solids).', // needs-review
    'workbench.tables.component-no-displacements': 'The result has no displacement array, so displacement extremes cannot be given; 0 is not shown instead.', // needs-review
    'workbench.tables.component-no-dofs': 'The result has no degrees of freedom per node (dofs), so translation cannot be told apart from rotation; displacement extremes are not given.', // needs-review
    'workbench.tables.component-no-translation': 'The displacement array has no translational components (rotation only), so displacement extremes are not given.', // needs-review
    'workbench.tables.component-unsolved-hint': 'Click "Solve" (F5); this table then lists the selected component\'s extreme per member (largest end by absolute value).', // needs-review
    'workbench.tables.component-empty-title': 'No component results to show', // needs-review
    'workbench.tables.component-empty-hint': 'Pick another component, or solve first; an empty table does not mean the internal forces and displacements are 0.', // needs-review
    'workbench.tables.component-note': '{count} rows (largest end per member by absolute value, sorted descending).', // needs-review
    'workbench.tables.component-skipped': 'Skipped {count} malformed end-force segments (length is not 12 / non-finite values / element missing from the map).', // needs-review
    'workbench.tables.component-displacement-note': 'Displacement is a nodal quantity: with no member→node map, the translational peak is given per case (member/end show —).', // needs-review

    'workbench.case.type.linear-static': "Linear static", // needs-review
    'workbench.case.type.nonlinear-static': "Nonlinear static", // needs-review
    'workbench.case.type.staged-construction': "Staged construction", // needs-review
    'workbench.case.type.modal': "Modal", // needs-review
    'workbench.case.type.response-spectrum': "Response spectrum", // needs-review
    'workbench.case.type.buckling': "Buckling", // needs-review
    'workbench.case.type.time-history': "Time history", // needs-review
    'workbench.case.type.moving-load': "Moving load", // needs-review
    'workbench.case.type.steady-state': "Steady state", // needs-review
    'workbench.case.type.psd': "Power spectral density", // needs-review
    'workbench.case.type.hyperstatic': "Hyperstatic", // needs-review
    'workbench.case.type.unknown': "Unknown type", // needs-review
    'workbench.case.type.moving-load-unimplemented': "Moving load (not implemented)", // needs-review
    'workbench.case.type.steady-state-unimplemented': "Steady state (not implemented)", // needs-review
    'workbench.case.type.psd-unimplemented': "Power spectral density (not implemented)", // needs-review
    'workbench.case.type.hyperstatic-unimplemented': "Hyperstatic (not implemented)", // needs-review
    'workbench.case.not-impl.moving-load': "Not implemented: requires influence lines and vehicle-load definitions; after saving, running the analysis is refused explicitly.", // needs-review
    'workbench.case.not-impl.steady-state': "Not implemented: requires a frequency-sweep definition; after saving, running the analysis is refused explicitly.", // needs-review
    'workbench.case.not-impl.psd': "Not implemented: requires a random-vibration spectrum definition; after saving, running the analysis is refused explicitly.", // needs-review
    'workbench.case.not-impl.hyperstatic': "Not implemented: requires internal-force redistribution along a one-shot load path; after saving, running the analysis is refused explicitly.", // needs-review
    'workbench.case.not-impl.displacement-control': "Not implemented: requires a target displacement and a lateral-force pattern; the kernel has no entry for it yet.", // needs-review
    'workbench.case.mass.dead-live': "Dead + live", // needs-review
    'workbench.case.mass.source': "Mass source",
    'workbench.case.mass.default': "Default (material density)",
    'workbench.case.mass.legacy': "Legacy {value} (= density)",
    'workbench.case.mass.note': "Legacy dead / dead+live both mean material-density mass; only named sources change the mass matrix.",
    'workbench.case.mass.conflict': "Legacy and named mass sources cannot be combined; keep only one.",
    'workbench.case.mass.missing': "Mass source {name} is not in the current document; available: {sources}.",
    'workbench.case.mass.none': "(no mass sources defined)",
    'workbench.case.method.eigen': "Eigenvalue", // needs-review
    'workbench.case.method.ritz': "Ritz vectors", // needs-review
    'workbench.case.spectrum-combination.cqc': "CQC (complete quadratic combination)", // needs-review
    'workbench.case.spectrum-combination.srss': "SRSS (square root of sum of squares)", // needs-review
    'workbench.case.spectrum-combination.abs': "ABS (sum of absolute values)", // needs-review
    'workbench.case.linearity.linear': "Linear (from zero state; continuation forbidden)", // needs-review
    'workbench.case.linearity.nonlinear': "Nonlinear (continuation allowed)", // needs-review
    'workbench.case.th-method.direct': "Direct integration", // needs-review
    'workbench.case.th-method.modal': "Mode superposition (FNA)", // needs-review
    'workbench.case.load-application.full': "Full", // needs-review
    'workbench.case.load-application.incremental': "Incremental (relative to predecessor end state)", // needs-review
    'workbench.case.solution.standard': "Standard (force-controlled Newton)", // needs-review
    'workbench.case.solution.p-delta': "P-Δ second order", // needs-review
    'workbench.case.solution.arc-length': "Arc-length", // needs-review
    'workbench.case.solution.displacement-control': "Displacement control (not implemented)", // needs-review
    'workbench.case.spectrum-kind.acceleration': "Acceleration (m/s²)", // needs-review
    'workbench.case.spectrum-kind.displacement': "Displacement (m)", // needs-review
    'workbench.case.interpolation.linear': "Linear", // needs-review
    'workbench.case.interpolation.log-log': "Log-log", // needs-review
    'workbench.case.series.const': "Constant (a)", // needs-review
    'workbench.case.series.linear': "Linear (a + b·t)", // needs-review
    'workbench.case.series.trig': "Harmonic (a·sin(2πt/b + c))", // needs-review
    'workbench.case.series.table': "Table (time–amplitude points)", // needs-review
    // ── Time functions (SAP2000 style) ──────────────────────────
    'workbench.define.time-function': 'Time functions',
    'workbench.define.mass-source': 'Mass sources',
    'workbench.define.response-spectrum': 'Response-spectrum case', // needs-review
    'workbench.define.response-spectrum.hint':
      'Spectrum points / modal case / combination are defined in a response-spectrum load case (the platform has no separate named spectrum library).', // needs-review
    'workbench.group.functions-mass': 'Functions & mass',
    'workbench.tree.time-functions': 'Time functions',
    'workbench.tree.mass-sources': 'Mass sources',
    'workbench.tree.empty-time-functions': 'No time functions yet',
    'workbench.tree.empty-time-functions-hint': 'Create sine / table waveforms under "Define → Time functions…"; cases reference them by name.',
    'workbench.time-function.dialog-title': 'Define time function',
    'workbench.time-function.list-title': 'Time functions',
    'workbench.time-function.new': '+ New',
    'workbench.time-function.name': 'Name',
    'workbench.time-function.name-placeholder': 'e.g. El-Centro-NS / Sine 1Hz',
    'workbench.time-function.name-empty': 'The time-function name cannot be empty: cases reference it by name.',
    'workbench.time-function.name-duplicate': 'Time function {name} already exists; choose another name.',
    'workbench.time-function.kind': 'Type',
    'workbench.time-function.kind-invalid': 'Type {kind} is invalid; use constant / linear / sine / table.',
    'workbench.time-function.kernel-note': 'Types map one-to-one to the kernel TimeSeries: constant a, linear a+b·t, sine a·sin(2πt/b+c), table interpolated linearly between points.',
    'workbench.time-function.a': 'Amplitude a',
    'workbench.time-function.b': 'b (slope 1/s / period s)',
    'workbench.time-function.phase-c': 'Phase c (rad)',
    'workbench.time-function.a-invalid': 'Amplitude a must be finite.',
    'workbench.time-function.b-invalid': 'Slope b must be finite (linear waveform a + b·t).',
    'workbench.time-function.period-invalid': 'The period b of a sine waveform must be a positive finite number (s).',
    'workbench.time-function.c-invalid': 'Phase c must be finite (rad).',
    'workbench.time-function.note': 'Note',
    'workbench.time-function.note-placeholder': 'Optional: source / record id, annotation only',
    'workbench.time-function.note-invalid': 'Note must be a string.',
    'workbench.time-function.preview': 'Curve preview',
    'workbench.time-function.preview-caption': 'Preview window {span} s (shape only, not used in analysis)',
    'workbench.time-function.empty': 'No time functions yet. Click "New" to create one.',
    'workbench.time-function.list-item': '{label} ({count} references)',
    'workbench.time-function.new-note': 'New function: referenced only after saving.',
    'workbench.time-function.usage': 'Referenced by {count} time-history inputs.',
    'workbench.time-function.discard': 'Changes are not applied yet. Discard them?',
    'workbench.time-function.load-failed': 'Failed to load time functions: {message}',
    'workbench.time-function.save-failed': 'Save failed, but the server gave no reason.',
    'workbench.time-function.saved': 'Saved time function {name} (#{id}, Ctrl+Z to undo)',
    'workbench.time-function.delete-confirm': 'Delete time function "{name}"?',
    'workbench.time-function.delete-failed': 'Delete failed, but the server gave no reason.',
    'workbench.time-function.deleted': 'Deleted time function {name} (Ctrl+Z to undo)',
    'workbench.time-function.tree-usage': '{count} references',
    // ── Time-history case: pattern + function (SAP2000 style) ───
    'workbench.case.th-load.caption': 'Time-history loads (load pattern + time function)',
    'workbench.case.th-load.column.pattern': 'Load pattern',
    'workbench.case.th-load.column.function': 'Time function',
    'workbench.case.th-load.column.scale': 'Factor',
    'workbench.case.th-load.add': '+ Add row',
    'workbench.case.th-load.delete': 'Delete row {index}',
    'workbench.case.th-load.empty': 'No time-history loads yet: add a "load pattern + time function" row, or enable ground acceleration.',
    'workbench.case.th-load.hint': 'The pattern must contain nodal loads only; amplitude = load component × function waveform × factor.',
    'workbench.case.th-load.label': 'Time-history load row {index}',
    'workbench.case.th-load.choose': '— choose —',
    'workbench.case.th-load.not-in-doc': '{name} (not in current document)',
    'workbench.case.th-load.need-patterns': 'No load patterns yet: create a nodal-load-only pattern under "Define → Load styles…".',
    'workbench.case.th-load.need-functions': 'No time functions yet: create a waveform under "Define → Time functions…".',
    'workbench.case.th-load.not-object': '{label} is not an object; delete it and add a new row.',
    'workbench.case.th-load.pattern-missing': '{label} has no load pattern selected; available: {patterns}.',
    'workbench.case.th-load.pattern-unknown': '{label} references load pattern {pattern}, which is not in the current document; available: {patterns}.',
    'workbench.case.th-load.pattern-kind': '{label} references pattern {pattern}, which contains {kinds} loads; time-history loads currently support nodal-load patterns only.',
    'workbench.case.th-load.pattern-no-nodal': '{label} references pattern {pattern}, which has no nodal loads and therefore produces no time-history force.',
    'workbench.case.th-load.function-missing': '{label} has no time function selected; available: {functions}.',
    'workbench.case.th-load.function-unknown': '{label} references time function {function}, which is not in the current document; available: {functions}.',
    'workbench.case.th-load.scale': 'The factor of {label} must be a finite non-zero number (default 1; 0 means not applied).',
    'workbench.case.th-loads.empty': 'The time-history case has no excitation: add at least one "load pattern + time function" row, or enable a ground-acceleration function.',
    'workbench.case.input-mixed': 'This case still carries the legacy point-by-point definition ({count} time-history loads{ground}): legacy and new inputs cannot be saved together (they would be applied twice). Clear the legacy definition first, then use patterns + functions.',
    'workbench.case.input-mixed.ground': ' + inline ground motion',
    'workbench.case.legacy.title': 'Legacy point-by-point time-history input ({count} loads)',
    'workbench.case.legacy.ground-motion': 'includes inline ground motion',
    'workbench.case.legacy.note': 'The legacy fields remain solvable (kept for compatibility), but this dialog no longer offers point-by-point editing. To switch to "pattern + function", clear the legacy definition first.',
    'workbench.case.legacy.clear': 'Clear legacy definition…',
    'workbench.case.legacy.clear-confirm': 'Clear the legacy point-by-point time-history definition of this case? After saving, the old waveform is deleted (Ctrl+Z to undo).',
    'workbench.case.legacy.cleared': 'Legacy definition marked for removal; it takes effect on save.',
    'workbench.case.gm-function.caption': 'Ground acceleration (base excitation, uniform)',
    'workbench.case.gm-function.enable': 'Enable ground-acceleration function',
    'workbench.case.gm-function.direction': 'Direction',
    'workbench.case.gm-function.function': 'Time function',
    'workbench.case.gm-function.scale-label': 'Factor',
    'workbench.case.gm-function.scale': 'The ground-acceleration factor must be a finite non-zero number (default 1).',
    'workbench.case.gm-function.dof-invalid': 'Direction {dof} is invalid: only translational UX / UY / UZ are supported.',
    'workbench.case.gm-function.function-missing': 'Select a time function; available: {functions}.',
    'workbench.case.gm-function.function-unknown': 'Time function {function} is not in the current document; available: {functions}.',
    'workbench.time-function.tree-unused': 'Not referenced',
    'workbench.time-function.dialog-open-failed': 'The time-function dialog could not open: {message}',
    'workbench.time-function.no-source': 'Time functions: the data source lacks definition editing (missing definitions / saveTimeFunction); make sure the host upgraded /api/struct/definitions/time-function.',
    'workbench.mass-source.dialog-title': 'Define mass source',
    'workbench.mass-source.list-title': 'Mass sources',
    'workbench.mass-source.new': 'New',
    'workbench.mass-source.name': 'Name',
    'workbench.mass-source.name-missing': 'Mass source name is required.',
    'workbench.mass-source.name-reserved': 'The name cannot be dead / dead+live: it collides with the legacy mass-source field.',
    'workbench.mass-source.name-duplicate': 'A mass source with this name already exists; cases reference it by name.',
    'workbench.mass-source.self-weight': 'Include material density',
    'workbench.mass-source.include-self-weight': 'Include (density mass)',
    'workbench.mass-source.exclude-self-weight': 'Exclude (patterns and joint mass only)',
    'workbench.mass-source.self-weight-on': 'self-weight on',
    'workbench.mass-source.self-weight-off': 'self-weight off',
    'workbench.mass-source.pattern-count': '{count} patterns',
    'workbench.mass-source.patterns-caption': 'Load patterns -> mass (nodal fz or gravity |q|; line / surface only vertical global-Z / gravity)',
    'workbench.mass-source.add-pattern': '+ Add load pattern',
    'workbench.mass-source.pattern': 'Pattern',
    'workbench.mass-source.factor': 'Factor',
    'workbench.mass-source.pattern-placeholder': '(choose a pattern)',
    'workbench.mass-source.pattern-missing': 'Choose a load pattern.',
    'workbench.mass-source.pattern-unknown': 'Load pattern {pattern} is not in the current document.',
    'workbench.mass-source.pattern-empty': 'Pattern {pattern} has no loads, so it cannot produce mass.',
    'workbench.mass-source.pattern-kind': 'Pattern {pattern} contains {kind} loads; only nodal loads (components fz or gravity q) and global-Z / gravity (vertical) line / surface loads are supported.',
    'workbench.mass-source.pattern-direction': 'Pattern {pattern} has a {kind} in direction {direction}; mass conversion only supports vertical (global-Z / gravity) line / surface loads. local and global-X/Y directions cannot be converted by /g.',
    'workbench.mass-source.factor-invalid': 'Factor must be a finite non-negative number (default 1).',
    'workbench.mass-source.usage': 'Referenced by {count} cases',
    'workbench.mass-source.unused': 'Not referenced',
    'workbench.mass-source.empty-list': 'No mass sources yet; click New.',
    'workbench.mass-source.discard': 'Changes are not applied. Close anyway?',
    'workbench.mass-source.delete-confirm': 'Delete mass source "{name}"? (Ctrl+Z to undo)',
    'workbench.mass-source.load-failed': 'Failed to read mass sources: {message}',
    'workbench.mass-source.save-failed': 'Failed to save the mass source.',
    'workbench.mass-source.delete-failed': 'Failed to delete the mass source.',
    'workbench.mass-source.saved': 'Saved mass source "{name}" (id {id}).',
    'workbench.mass-source.no-source': 'Mass sources: the data source lacks definition editing (missing definitions / saveMassSource); make sure the host upgraded /api/struct/definitions/mass-source.',
    // ── Named response spectrum library ──────────────────────────────
    'workbench.case.dialog.spectrum-legacy': 'This case uses a legacy inline spectrum; opening the document should have migrated it to a named spectrum. Check the response spectrum library, then select one here.', // needs-review
    'workbench.case.dialog.spectrum-none': '(no response spectrum defined)', // needs-review
    'workbench.case.dialog.spectrum-choose': '(select a spectrum)', // needs-review
    'workbench.case.spec.spectrum-required': 'Select a named response spectrum: spectral data lives in the response spectrum library and cases only reference spectrumId.', // needs-review
    'workbench.case.spec.spectrum-none-defined': 'The document has no named response spectrum yet: create one in the response spectrum library first, then select it here.', // needs-review
    'workbench.case.spec.spectrum-not-found': 'Response spectrum id {id} no longer exists; existing spectra: {available}. Select again.', // needs-review
    'workbench.response-spectrum.no-source': 'Response spectra: the data source lacks definition editing (missing definitions / saveResponseSpectrum); make sure the host upgraded /api/struct/definitions/response-spectrum.', // needs-review
    'workbench.response-spectrum.dialog-title': 'Response spectrum library', // needs-review
    'workbench.response-spectrum.list-title': 'Defined spectra', // needs-review
    'workbench.response-spectrum.new': 'New', // needs-review
    'workbench.response-spectrum.empty': 'No response spectra yet. Click New to add one, then reference it by spectrumId in a response-spectrum case.', // needs-review
    'workbench.response-spectrum.new-note': 'New spectrum: enter a name, unit, damping and period-value points.', // needs-review
    'workbench.response-spectrum.usage': 'Referenced by {count} response-spectrum cases.', // needs-review
    'workbench.response-spectrum.name': 'Name', // needs-review
    'workbench.response-spectrum.name-placeholder': 'e.g. GB 50011 design earthquake, 5% damping', // needs-review
    'workbench.response-spectrum.name-required': 'The response spectrum name is required.', // needs-review
    'workbench.response-spectrum.name-duplicate': 'The response spectrum name "{name}" already exists; choose another (the name is the readable identifier in lists and reports).', // needs-review
    'workbench.response-spectrum.unit': 'Spectral value unit', // needs-review
    'workbench.response-spectrum.unit.acceleration': 'Acceleration spectrum (m/s²)', // needs-review
    'workbench.response-spectrum.unit.displacement': 'Displacement spectrum (m)', // needs-review
    'workbench.response-spectrum.unit-invalid': 'The spectral value unit must be m/s² or m.', // needs-review
    'workbench.response-spectrum.damping': 'Damping ratio ζ', // needs-review
    'workbench.response-spectrum.damping-invalid': 'The damping ratio must be a finite number with 0 ≤ ζ < 1 (new response-spectrum cases prefill it).', // needs-review
    'workbench.response-spectrum.interpolation': 'Interpolation', // needs-review
    'workbench.response-spectrum.interpolation.linear': 'Linear (default)', // needs-review
    'workbench.response-spectrum.interpolation.log-log': 'Log-log (periods and values must be positive)', // needs-review
    'workbench.response-spectrum.description': 'Note', // needs-review
    'workbench.response-spectrum.description-placeholder': 'Annotation only; not used in analysis', // needs-review
    'workbench.response-spectrum.points-title': 'Period - value points (periods strictly increasing)', // needs-review
    'workbench.response-spectrum.chart-title': 'Curve (period - spectral value)', // needs-review
    'workbench.response-spectrum.chart-empty': 'Nothing to plot yet: fill periods and spectral values in the point list above.', // needs-review
    'workbench.response-spectrum.chart-invalid': 'No valid period / spectral value in the point list (period ≥ 0, value ≥ 0); cannot draw the curve.', // needs-review
    'workbench.response-spectrum.chart-summary': 'Period - spectral value curve: {count} points, period {periodMin}–{periodMax} s, value 0–{valueMax} {unit}', // needs-review
    'workbench.response-spectrum.chart-axis-period': 'Period T (s)', // needs-review
    'workbench.response-spectrum.chart-axis-value': 'Spectral value ({unit})', // needs-review
    'workbench.response-spectrum.chart-point': 'T = {period} s, value {value} {unit}', // needs-review
    'workbench.response-spectrum.add-point': 'Add point', // needs-review
    'workbench.response-spectrum.remove-point': 'Delete point {index}', // needs-review
    'workbench.response-spectrum.points-empty': 'At least one spectral point is required.', // needs-review
    'workbench.response-spectrum.period-invalid': 'Point {index}: the period must be a finite number ≥ 0 (s).', // needs-review
    'workbench.response-spectrum.period-order': 'Point {index}: the period must be greater than the previous one ({previous}); points are sorted by strictly increasing period.', // needs-review
    'workbench.response-spectrum.value-invalid': 'Point {index}: the spectral value must be a finite non-negative number.', // needs-review
    'workbench.response-spectrum.log-log-positive': 'Log-log interpolation requires periods and values > 0; if the spectrum has a value at T=0, use linear interpolation.', // needs-review
    'workbench.response-spectrum.discard': 'Discard the unapplied changes?', // needs-review
    'workbench.response-spectrum.discard-title': 'Unapplied changes', // needs-review
    'workbench.response-spectrum.discard-detail': 'Continuing discards the edits in the current form.', // needs-review
    'workbench.response-spectrum.discard-confirm': 'Discard changes', // needs-review
    'workbench.response-spectrum.save-failed': 'Failed to save the response spectrum.', // needs-review
    'workbench.response-spectrum.saved': 'Saved response spectrum "{name}" (id {id}).', // needs-review
    'workbench.response-spectrum.delete-confirm': 'Delete the response spectrum "{name}"? The server refuses while cases reference it and names those cases.', // needs-review
    'workbench.response-spectrum.delete-title': 'Delete response spectrum', // needs-review
    'workbench.response-spectrum.delete-detail': 'You can undo this.', // needs-review
    'workbench.response-spectrum.delete-confirm-label': 'Delete', // needs-review
    'workbench.response-spectrum.delete-failed': 'Failed to delete the response spectrum.', // needs-review
    'workbench.response-spectrum.deleted': 'Deleted response spectrum "{name}".', // needs-review
    'workbench.response-spectrum.load-failed': 'Failed to load response spectra: {message}', // needs-review
    'workbench.mass-source.tree-empty': 'No mass sources yet',
    'workbench.mass-source.tree-empty-hint': 'Define where modal / time-history / response-spectrum mass comes from; click to create',
    'workbench.mass-source.tree-usage': 'Referenced by {count} cases',
    'workbench.mass-source.tree-unused': 'Not referenced',
    'workbench.mass-source.dialog-open-failed': 'Mass source dialog failed to open: {message}',
    'workbench.case.table.caption': "Table editor (t in s; values outside the range clamp to the end points, no linear extrapolation)", // needs-review
    'workbench.case.table.count': "{count} points / limit {max}", // needs-review
    'workbench.case.table.count-over': "{count} points / limit {max} (over the limit, resample first)", // needs-review
    'workbench.case.table.empty': "No data points yet: paste CSV, import a file, or click \"Add row\" to enter points one by one.", // needs-review
    'workbench.case.table.add-row': "+ Add row", // needs-review
    'workbench.case.table.delete-row': "Delete row {index}", // needs-review
    'workbench.case.table.row-index': "#{index}", // needs-review
    'workbench.case.table.time-placeholder': "t (s)", // needs-review
    'workbench.case.table.value-placeholder': "a", // needs-review
    'workbench.case.table.paste-placeholder': "Paste CSV: one row per line as t,a (space / comma separated), or a alone (t is generated uniformly from dt)", // needs-review
    'workbench.case.table.parse': "Parse and fill", // needs-review
    'workbench.case.table.import': "Import file…", // needs-review
    'workbench.case.table.import-hint': "Supports .csv / .txt; if parsing fails the current table is kept and the reason is shown.", // needs-review
    'workbench.case.table.import-unreadable': "Cannot read file {name}: {error}. Is it locked or missing read permission?", // needs-review
    'workbench.case.table.import-empty': "The imported file {name} has no data points: confirm it is text with one column (a) or two columns (t,a) per line.", // needs-review
    'workbench.case.table.csv-empty': "No data points in the pasted text: write one amplitude a per line or two columns t,a; blank lines and lines starting with # are ignored.", // needs-review
    'workbench.case.table.csv-columns': "CSV line {line} has {count} columns (currently {text}): each line must have 1 column (amplitude a) or 2 columns (t,a).", // needs-review
    'workbench.case.table.csv-columns-mismatch': "CSV line {line} has {count} columns but the first line has {expected} (currently {text}): the whole table must use the same column count; mixing usually means a bad paste.", // needs-review
    'workbench.case.table.csv-dt': "With only one amplitude column, time t is generated uniformly from the case dt (0, dt, 2dt …); the current dt={dt} is not a finite number > 0, so the time column cannot be generated. Provide two columns t,a, or a valid time step dt.", // needs-review
    'workbench.case.table.csv-invalid-t': "CSV line {line} time {text} is not finite: t must be a parseable real number (NaN / Infinity are rejected).", // needs-review
    'workbench.case.table.csv-invalid-a': "CSV line {line} amplitude {text} is not finite: a must be a parseable real number (NaN / Infinity are rejected).", // needs-review
    'workbench.case.table.csv-order': "CSV line {line} time t={t} is not greater than the previous {previous}: table waveforms require strictly increasing time (no reversal or duplicates). Check for a missing header, unit or row order.", // needs-review
    'workbench.case.table.too-few': "A table needs at least 2 data points (currently {count}): the waveform is interpolated linearly in t, so a single point cannot define change over time.", // needs-review
    'workbench.case.table.too-many': "The table has {count} points, over the limit of {max}: resample first (e.g. downsample at a uniform dt); truncation would silently change the waveform inside the analysis window.", // needs-review
    'workbench.case.table.row-shape': "Row {line} is not a { t, a } object: delete it and add it again.", // needs-review
    'workbench.case.table.blank': "Row {line} is incomplete: both t and a are required (table waveforms have no blank values).", // needs-review
    'workbench.case.table.invalid-t': "Row {line} time t={text} is not finite: t must be a parseable real number (NaN / Infinity are rejected).", // needs-review
    'workbench.case.table.invalid-a': "Row {line} amplitude a={text} is not finite: a must be a parseable real number (NaN / Infinity are rejected).", // needs-review
    'workbench.case.table.order': "Row {line} time t={t} is not greater than the previous {previous}: time must be strictly increasing (no reversal or duplicates).", // needs-review
    'workbench.case.ground-motion.caption': "Ground motion (base acceleration, m/s²)", // needs-review
    'workbench.case.ground-motion.enable': "Enable ground motion", // needs-review
    'workbench.case.ground-motion.direction': "Direction", // needs-review
    'workbench.case.ground-motion.waveform': "Waveform", // needs-review
    'workbench.case.ground-motion.amplitude': "Amplitude a", // needs-review
    'workbench.case.ground-motion.period': "Period b", // needs-review
    'workbench.case.ground-motion.phase': "Phase c", // needs-review
    'workbench.case.ground-motion.slope': "Slope b", // needs-review
    'workbench.case.ground-motion.dof-list': "UX / UY / UZ", // needs-review
    'workbench.case.ground-motion.translational-only': "Only translational directions UX / UY / UZ are supported: rotational ground motion has no engineering meaning and is rejected by both the kernel and the document layer.", // needs-review
    'workbench.case.ground-motion.superpose': "Loads and ground motion superimpose: f_eff(t) = f_nodal(t) − M·r·a_g(t) (external force + inertia), not an either/or choice.", // needs-review
    'workbench.case.ground-motion.density-missing': "The model has materials without a density: ground motion multiplies the mass matrix and the solve will report [INVALID_MODEL]. Add material density first (modal and time-history analyses both need it). Materials missing density: {materials}.", // needs-review
    'workbench.case.ground-motion.density-ok': "Material density is available: ground motion applies the inertia effect as −M·r·a_g.", // needs-review
    'workbench.case.ground-motion.dof-invalid': "Ground-motion direction {dof} is invalid: only translational directions UX / UY / UZ are supported. Rotational ground motion has no engineering meaning.", // needs-review
    'workbench.case.ground-motion.kind-invalid': "Ground-motion waveform {kind} is invalid: it must be const / linear / trig / table.", // needs-review
    'workbench.case.ground-motion.amplitude-invalid': "The ground-motion amplitude a must be finite, in **m/s²** (base acceleration, not N / N·m).", // needs-review
    'workbench.case.ground-motion.period-invalid': "The ground motion is harmonic, so the period b must be a finite number > 0 (unit s); it is undefined without a positive period.", // needs-review
    'workbench.case.ground-motion.slope-invalid': "The ground-motion slope b must be finite (default 0).", // needs-review
    'workbench.case.ground-motion.phase-invalid': "The ground-motion phase c must be finite (unit rad).", // needs-review
    'workbench.case.ground-motion.not-object': "Ground motion must be an object ({ dof, kind, a / points }); the current value cannot be interpreted, so the UI treats it as not enabled.", // needs-review
    'workbench.case.ground-motion.unknown-dof': "{dof} (unrecognized)", // needs-review
    'workbench.case.ground-motion.unknown-kind': "{kind} (unrecognized)", // needs-review
    'workbench.case.continue.linear-static': "A linear-static case starts from the zero state, so continuation is meaningless (ADR-0024 §3). To express \"construct first, load later\", use a continuation chain of nonlinear-static or nonlinear direct-integration time-history cases.", // needs-review
    'workbench.case.continue.linear-time-history': "A linear time-history case starts from the zero state; continuation is forbidden (ADR-0024 §3). To inherit the predecessor state, change \"Linearity\" to nonlinear (FNA for mode superposition).", // needs-review
    'workbench.case.continue.unsupported': "{label} has no \"continue from another case's end state\" semantics; only nonlinear-static and nonlinear direct-integration time-history cases can continue (ADR-0024 §3).", // needs-review
    'workbench.case.spectrum.row': "Spectrum point row {index} must be two items \"period value\" (e.g. 0.1 2.5); it is currently {line}.", // needs-review
    'workbench.case.spectrum.period': "The period in spectrum point row {index} must be a finite number ≥ 0 (unit s).", // needs-review
    'workbench.case.spectrum.value': "The spectral value in spectrum point row {index} must be a finite non-negative number.", // needs-review
    'workbench.case.spectrum.order': "Spectrum periods must be strictly increasing: row {index} has {period}, not greater than the previous {previous}. An out-of-order list puts the same period in different interpolation intervals.", // needs-review
    'workbench.case.spectrum.empty': "A response spectrum needs at least one data point (each row \"period value\").", // needs-review
    'workbench.case.no-members': "(no members in the document yet)", // needs-review
    'workbench.case.time-load.label': "Time-load row {index}", // needs-review
    'workbench.case.time-load.not-object': "{label} is not an object; delete it and add it again.", // needs-review
    'workbench.case.time-load.no-member': "{label} has no target member: the load point must be a **member end** (node numbers change as members are added or removed). Available: {available}.", // needs-review
    'workbench.case.time-load.member-missing': "The target member #{member} of {label} is not in the current document; available: {available}.", // needs-review
    'workbench.case.time-load.end': "The member end of {label} must be i or j.", // needs-review
    'workbench.case.time-load.direction': "The direction of {label} must be an integer 0–5 (UX/UY/UZ/RX/RY/RZ).", // needs-review
    'workbench.case.time-load.kind': "The waveform of {label} must be const / linear / trig / table (currently {kind}).", // needs-review
    'workbench.case.time-load.amplitude': "The amplitude a of {label} must be finite (N or N·m); it is used as the constant value / initial value / harmonic amplitude.", // needs-review
    'workbench.case.time-load.period': "{label} is harmonic, so the period b must be a finite number > 0 (unit s); a·sin(2πt/b + c) is undefined without a positive period.", // needs-review
    'workbench.case.time-load.slope': "The slope b of {label} must be finite (default 0).", // needs-review
    'workbench.case.time-load.phase': "The phase c of {label} must be finite (unit rad).", // needs-review
    'workbench.case.stage.empty': "The construction-stage sequence cannot be empty: at least one stage is required.", // needs-review
    'workbench.case.stage.json': "The construction-stage sequence is not valid JSON: {error}", // needs-review
    'workbench.case.stage.shape': "The construction-stage sequence must be a non-empty array (each stage needs at least a name).", // needs-review
    'workbench.case.stage.object': "Stage {index} must be an object ({ name, activates?, deactivates?, activateGroups?, deactivateGroups?, loads? }).", // needs-review
    'workbench.case.stage.name': "The name of stage {index} must be a non-empty string.", // needs-review
    'workbench.case.stage.groups-malformed': "The {field} of stage {index} must be an array of explicit group ids.", // needs-review
    'workbench.case.stage.group-id-invalid': "The {field} of stage {index} contains an invalid group id {value}: a positive integer (the id of a general group) is required.", // needs-review
    'workbench.case.stage.group-missing': "The {field} of stage {index} references a nonexistent explicit group {group}; create the group first, or remove this entry.", // needs-review
    'workbench.case.stage.group-not-explicit': "The {field} of stage {index} references group {group} ({name}), but its membership={membership} (default resolved: membership is derived by specialization rules). Staged construction by group accepts only membership: explicit general groups; the membership of a specialization group is a derivation rule (ADR-0035) and cannot serve as an explicit set.", // needs-review
    'workbench.case.stage.group-empty': "The {field} of stage {index} references group {group} ({name}), but the group has no members: an empty group expands to an empty set and the stage would silently activate / deactivate nothing. Add members to the group first.", // needs-review
    'workbench.case.stage.group-non-2node': "The {field} of stage {index} references group {group} ({name}), which expands to elements that cannot be staged, such as {members}. Staged construction supports two-node elements (frame / cable) and linear shells (shell3 / shell4); solid staging is still unsupported. Split the groups so each stage covers only bars / shells, or use single-pass analysis.", // needs-review
    'workbench.case.stage.member-both': "Stage {index} both activates and deactivates members {members}: activation and deactivation within one stage have no ordering, so a member cannot be both installed and removed. Split it into two stages.", // needs-review
    'workbench.case.stage.members-malformed': "The {field} of stage {index} must be an array of member ids.", // needs-review
    'workbench.case.stage.member-id-invalid': "The {field} of stage {index} contains an invalid member id {value}: a positive integer (document member id) is required.", // needs-review
    'workbench.case.name.empty': "The case name cannot be empty: it is the key for results, combinations and the dependency graph.", // needs-review
    'workbench.case.name.duplicate': "Case {name} already exists: v4 identifies cases by name, so names must be unique. Choose another name.", // needs-review
    'workbench.case.type.unknown-error': "Case type {type} is not recognised by this program.", // needs-review
    'workbench.case.not-implemented': "Case type \"{label}\" is declared but **not implemented** (NOT_IMPLEMENTED): after saving, running the analysis is refused explicitly rather than silently treated as static. Use an implemented type.", // needs-review
    'workbench.case.load.pattern-missing': "Pattern reference {index} has no pattern selected yet.", // needs-review
    'workbench.case.load.pattern-unknown': "Load pattern {pattern} is not in the current document; select it again (or create the pattern first).", // needs-review
    'workbench.case.load.pattern-duplicate': "Pattern {pattern} is referenced more than once: the loads would be silently summed; merge the factors or delete the extra entry.", // needs-review
    'workbench.case.load.factor': "The factor of reference {index} must be a finite number (it cannot be blank).", // needs-review
    'workbench.case.load.factor-zero': "The factor of reference {index} is 0: a zero factor equals not referencing the pattern, which would silently vanish from the results. To exclude the pattern, delete this reference.", // needs-review
    'workbench.case.load.empty': "{label} must reference at least one load pattern: an empty case computes zero yet appears in the results as \"solved\".", // needs-review
    'workbench.case.load.selected-count': "{selected} of {total} patterns selected", // needs-review
    'workbench.case.load.column.factor': "Factor", // needs-review
    'workbench.case.load.include': "Include in this case: {pattern}", // needs-review
    'workbench.case.load.factor-for': "Factor for {pattern}", // needs-review
    'workbench.case.load.unselected-pattern': "(no pattern selected)", // needs-review
    'workbench.case.load.no-patterns': "No load patterns yet; create one under \"Define → Load Patterns…\" first.", // needs-review
    'workbench.case.initial.missing': "The initial condition is \"inherit predecessor\", so choose the case to inherit (or switch back to \"from zero\").", // needs-review
    'workbench.case.continue.self': "A case cannot continue from itself: self-reference makes the initial state indeterminate forever.", // needs-review
    'workbench.case.continue.missing': "The predecessor case {target} is not in the current document; existing cases: {known}", // needs-review
    'workbench.case.continue.wrong-type': "Case {target} has type {type}; continuation requires the predecessor to be nonlinear-static or nonlinear direct-integration time-history (linear / modal / buckling / response-spectrum / staged-construction states cannot be transferred, ADR-0024 §3).", // needs-review
    'workbench.case.fna.predecessor': "FNA (mode-superposition time history) can only follow the FNA of the **same modal case**; predecessor {target} is not a mode-superposition time history.", // needs-review
    'workbench.case.fna.modal-mismatch': "The FNA modalCase ({self}) must match the predecessor FNA case's modalCase ({predecessor}): with a different mode basis the state cannot be transferred.", // needs-review
    'workbench.case.spec.num-steps': "The load-step count must be an integer ≥ 1.", // needs-review
    'workbench.case.spec.tolerance': "The convergence tolerance must be a finite number > 0 (e.g. 1e-6).", // needs-review
    'workbench.case.spec.max-iterations': "The iteration cap must be an integer ≥ 1.", // needs-review
    'workbench.case.spec.num-modes': "The mode count must be an integer ≥ 1.", // needs-review
    'workbench.case.spec.num-modes-max': "The mode count cannot exceed {max}.", // needs-review
    'workbench.case.spec.modal-tolerance': "The eigenvalue convergence tolerance must be blank or a finite number > 0.", // needs-review
    'workbench.case.spec.modal-max-iter': "The maximum iteration count must be blank or an integer from 1 to {max}.", // needs-review
    'workbench.case.spec.modal-subspace-extra': "The subspace extra dimension must be blank or an integer from 0 to {max}.", // needs-review
    'workbench.case.spec.buckling-modes': "The buckling mode count must be an integer ≥ 1.", // needs-review
    'workbench.case.spec.buckling-modes-max': "The buckling mode count cannot exceed {max}.", // needs-review
    'workbench.case.spec.reference-required': "Buckling requires a reference case: buckling factor = critical load ÷ load in the reference case.", // needs-review
    'workbench.case.spec.reference-missing': "Reference case {case} is not in the current document; existing cases: {known}", // needs-review
    'workbench.case.spec.reference-type': "Reference case {case} has type {type}; the buckling reference case must be linear-static or nonlinear-static (results of other types cannot serve as reference loads).", // needs-review
    'workbench.case.spec.dt': "The time step dt must be a finite number > 0 (unit s).", // needs-review
    'workbench.case.spec.steps': "The step count must be an integer ≥ 1 (total time = dt × steps).", // needs-review
    'workbench.case.spec.modal-required': "The mode-superposition method must name a modal case.", // needs-review
    'workbench.case.spec.modal-missing': "Modal case {case} is not in the current document.", // needs-review
    'workbench.case.spec.modal-type': "Case {case} has type {type}; mode superposition requires a **modal** case.", // needs-review
    'workbench.case.time-loads.empty': "The time-history case has no time-series loads, no ground motion and no pattern references: without excitation no time-history response can be solved. Add one under \"Time-series loads\" (load point = member end), enable \"Ground motion\", or reference a load pattern.", // needs-review
    'workbench.case.spec.spectrum-modal-required': "The response spectrum must name the modal case that provides the mode shapes.", // needs-review
    'workbench.case.spec.spectrum-modal-type': "Case {case} has type {type}; the response spectrum combines modal results and must reference a **modal** case.", // needs-review
    'workbench.case.spec.damping': "The modal damping ratio must be within [0, 1) (e.g. 0.05 = 5%).", // needs-review
    'workbench.case.spec.spectrum-name': "The spectrum function name cannot be empty (kind = reference requires a named spectrum function).", // needs-review
    'workbench.case.known-empty': "(empty)", // needs-review
    'workbench.case.dialog.new-title': "New load case", // needs-review
    'workbench.case.dialog.edit-title': "Edit load case · {name}", // needs-review
    'workbench.case.dialog.add': "+ Add", // needs-review
    'workbench.case.dialog.initial-title': "Initial condition", // needs-review
    'workbench.case.dialog.initial-zero': "From zero", // needs-review
    'workbench.case.dialog.initial-continue': "Inherit predecessor end state", // needs-review
    'workbench.case.dialog.params-title': "Type parameters", // needs-review
    'workbench.case.dialog.list-title': "Cases ({count})", // needs-review
    'workbench.case.dialog.new': "+ New", // needs-review
    'workbench.case.dialog.list-empty': "No cases in the document yet.", // needs-review
    'workbench.case.dialog.unnamed-row': "(row {index} has no name)", // needs-review
    'workbench.case.dialog.choose-predecessor': "— Choose predecessor case —", // needs-review
    'workbench.case.dialog.no-cases': "(no available cases in the document yet)", // needs-review
    'workbench.case.dialog.case-name-placeholder': "Choose or type a case name", // needs-review
    'workbench.case.dialog.th-caption': "Time-series loads (load point = member end)", // needs-review
    'workbench.case.dialog.choose-member': "— Choose member —", // needs-review
    'workbench.case.dialog.member-not-in-doc': "#{id} (not in document)", // needs-review
    'workbench.case.dialog.end-i': "End i (start)", // needs-review
    'workbench.case.dialog.end-j': "End j (end)", // needs-review
    'workbench.case.dialog.period-b': "Period b (s)", // needs-review
    'workbench.case.dialog.phase-c': "Phase c (rad)", // needs-review
    'workbench.case.dialog.old-node': "Old node #{node}", // needs-review
    'workbench.case.dialog.old-node-hint': "This load comes from an old document (applied by derived node number, not a member end). Saving keeps this node number as a memo: if the node number resolved from the current member end differs, the result reports a \"mapping change\".", // needs-review
    'workbench.case.dialog.delete-th': "Delete time-load row {index}", // needs-review
    'workbench.case.dialog.th-empty': "No time-series loads yet: click \"+ Add time-load\" and choose the member end, direction and waveform.", // needs-review
    'workbench.case.dialog.add-th': "+ Add time-load", // needs-review
    'workbench.case.dialog.params-linear-static': "Linear static has no type-specific parameters: loads and factors come from the pattern references below.", // needs-review
    'workbench.case.dialog.num-steps': "Load steps", // needs-review
    'workbench.case.dialog.tolerance': "Convergence tolerance", // needs-review
    'workbench.case.dialog.max-iterations': "Iteration cap", // needs-review
    'workbench.case.dialog.load-application': "Load application", // needs-review
    'workbench.case.dialog.solution': "Solution strategy", // needs-review
    'workbench.case.dialog.nonlinearity': "Nonlinearity type", // needs-review
    'workbench.case.dialog.nonlinearity-note': "Material nonlinearity (J2): solids with 8 vertices only, derived as hex8-j2; frames / surfaces are not supported and are rejected explicitly. The material needs fy (MPa) and may set the hardening modulus H (default 0 = perfectly plastic).", // needs-review
    'workbench.case.nonlinearity.geometric': "Geometric (large displacement)", // needs-review
    'workbench.case.nonlinearity.material': "Material (J2)", // needs-review
    'workbench.case.spec.material-path': "Material nonlinearity is available only with force-controlled Newton (standard) or arc-length; the current solution strategy is {solution}.", // needs-review
    'workbench.case.spec.material-member-kind': "Material nonlinearity supports solids only (hex8-j2): the model contains frame / surface members. Use geometric nonlinearity or linear static instead.", // needs-review
    'workbench.case.spec.material-no-solid': "Material nonlinearity supports solids only: the current model has no solid members.", // needs-review
    'workbench.case.spec.material-tet4': "Material nonlinearity supports 8-vertex hexahedra only (hex8-j2): the model contains 4-vertex solids.", // needs-review
    'workbench.case.dialog.nonlinear-note': "P-Δ / arc-length sub-parameters follow the solve-contract defaults; to change them, write JSON through the tool table.", // needs-review
    'workbench.case.dialog.num-modes': "Mode count", // needs-review
    'workbench.case.dialog.mass-source': "Mass source", // needs-review
    'workbench.case.dialog.method': "Extraction method", // needs-review
    'workbench.case.dialog.modal-tolerance': "Eigenvalue convergence tolerance (blank=1e-10)", // needs-review
    'workbench.case.dialog.modal-max-iter': "Maximum iterations (blank=100)", // needs-review
    'workbench.case.dialog.modal-subspace-extra': "Subspace extra dimension (blank=8)", // needs-review
    'workbench.case.dialog.modal-note': "Modal is a global eigenvalue analysis: it does not produce displacement results per load case.", // needs-review
    'workbench.case.dialog.modal-convergence-note': "Leave a convergence field blank to use the kernel default; for densely spaced modes the eigenvalue tolerance can be relaxed to 1e-6–1e-8.", // needs-review
    'workbench.case.dialog.buckling-modes': "Buckling mode count", // needs-review
    'workbench.case.dialog.reference': "Reference case", // needs-review
    'workbench.case.dialog.reference-note': "Buckling factor = critical load ÷ load in the reference case. The reference case must be linear-static or nonlinear-static.", // needs-review
    'workbench.case.dialog.linearity': "Linearity", // needs-review
    'workbench.case.dialog.integration': "Integration method", // needs-review
    'workbench.case.dialog.modal-case': "Modal case", // needs-review
    'workbench.case.dialog.dt': "Time step", // needs-review
    'workbench.case.dialog.steps': "Steps", // needs-review
    'workbench.case.dialog.th-note': "Load points use **member ends** (stable document entities): node numbers are renumbered as members are added or removed, so loads are no longer applied by node number. Linear time history forbids continuation; only nonlinear direct integration / FNA can inherit the predecessor end state (ADR-0024 §3).", // needs-review
    'workbench.case.dialog.spectrum-combination': "Mode combination", // needs-review
    'workbench.case.dialog.damping': "Damping ratio", // needs-review
    'workbench.case.dialog.spectrum-data': "Spectrum data", // needs-review
    'workbench.case.dialog.spectrum-reference': "Named spectrum function (reference)", // needs-review
    'workbench.case.dialog.spectrum-name': "Spectrum function name", // needs-review
    'workbench.case.dialog.interpolation': "Interpolation", // needs-review
    'workbench.case.dialog.spectrum-points': "Spectrum points (each row: period value; periods strictly increasing)", // needs-review
    'workbench.case.dialog.spectrum-note': "This platform only understands \"point list + interpolation + dimension\" and has no built-in code spectrum; code spectra are generated by code plugins and imported.", // needs-review
    'workbench.case.dialog.stages': "Stage sequence (JSON: each stage { name, activates?, deactivates?, activateGroups?, deactivateGroups?, loads? }, array order = construction order)", // needs-review
    'workbench.case.dialog.stages-note': "Stages carry **increments** only: activates / activateGroups = member ids / explicit group ids newly activated in this stage, deactivates / deactivateGroups = members / explicit groups removed in this stage, loads = load patterns newly added in this stage. Group expansion happens during derivation; the document never stores the expanded result.", // needs-review
    'workbench.case.dialog.stages-groups': "Available explicit groups (id · name · member count): {list}", // needs-review
    'workbench.case.dialog.stages-groups-empty': "The current document has no explicit groups. To activate by group, create a non-empty explicit group under Groups first (activateGroups / deactivateGroups accept only membership: explicit groups).", // needs-review
    'workbench.case.dialog.stages-group-item': "{id} · {name} · {count} members", // needs-review
    // ── Structured stage editor (P7.3) ───────────────────────────────
    'workbench.stage.mode-structured': "Structured", // needs-review
    'workbench.stage.mode-json': "JSON", // needs-review
    'workbench.stage.mode-hint': "Both modes edit the same stage sequence: switching to JSON shows the current sequence serialized; if the JSON has a syntax error you cannot switch back to the structured editor (your structured edits are not overwritten).", // needs-review
    'workbench.stage.add': "+ Add stage", // needs-review
    'workbench.stage.delete': "Delete stage {index}", // needs-review
    'workbench.stage.delete-short': "Delete", // needs-review
    'workbench.stage.move-up': "Move stage {index} up", // needs-review
    'workbench.stage.move-up-short': "Up", // needs-review
    'workbench.stage.move-down': "Move stage {index} down", // needs-review
    'workbench.stage.move-down-short': "Down", // needs-review
    'workbench.stage.title': "Stage {index}", // needs-review
    'workbench.stage.name': "Stage name", // needs-review
    'workbench.stage.name-placeholder': "e.g. Segment 1", // needs-review
    'workbench.stage.activates': "Activate members (explicit ids)", // needs-review
    'workbench.stage.deactivates': "Deactivate members (explicit ids)", // needs-review
    'workbench.stage.activate-groups': "Activate groups", // needs-review
    'workbench.stage.deactivate-groups': "Deactivate groups", // needs-review
    'workbench.stage.add-current': "Add current selection to activation", // needs-review
    'workbench.stage.add-current-deactivate': "Add current selection to deactivation", // needs-review
    'workbench.stage.switch-back-failed': "The JSON has errors, so it cannot switch back to the structured editor (your structured edits were not overwritten): {message}", // needs-review
    'workbench.stage.add-current-none': "No members selected: select members in the model tree or viewport first, then add them to this stage.", // needs-review
    'workbench.stage.add-current-done': "Added {count} members to stage {index} activation.", // needs-review
    'workbench.stage.group-hint': "Only explicit groups are listed (membership: explicit): resolved (specialization) groups derive their members from rules and cannot be an explicit staged set.", // needs-review
    'workbench.stage.group-empty': "This document has no explicit groups; type member ids manually, or create an explicit group under Groups.", // needs-review
    'workbench.stage.group-option': "{id} · {name} · {count} members", // needs-review
    'workbench.stage.group-option-empty': "{id} · {name} · empty", // needs-review
    'workbench.stage.loads': "Loads added in this stage", // needs-review
    'workbench.stage.add-load': "+ Add load", // needs-review
    'workbench.stage.load-pattern': "Load pattern", // needs-review
    'workbench.stage.load-factor': "Factor", // needs-review
    'workbench.stage.load-remove': "Delete load {row} of stage {index}", // needs-review
    'workbench.stage.preview': "Stage active set preview (union of the first {index} stages minus deactivated): {active} members", // needs-review
    'workbench.stage.preview-groups': "Group expansion: {list}", // needs-review
    'workbench.stage.preview-no-groups': "No group references in this stage", // needs-review
    'workbench.stage.default-name': "Stage {index}", // needs-review
    'workbench.stage.label': "Stage {index}", // needs-review
    'workbench.stage.json-empty': "Stage JSON is empty: staged construction needs at least one stage.", // needs-review
    'workbench.stage.json-invalid': "Stage JSON failed to parse: {message}", // needs-review
    'workbench.stage.json-array': "Stage JSON must be an array (array order = construction order), e.g. [{ \"name\": \"Segment 1\" }].", // needs-review
    'workbench.stage.json-empty-array': "Stage JSON is an empty array: staged construction needs at least one stage.", // needs-review
    'workbench.stage.json-object': "Item {index} of the stage JSON is not an object: each stage must be an object such as { name, activates?, … }.", // needs-review
    'workbench.stage.name-required': "{label} has no stage name: the stage name is the result key and must be non-empty.", // needs-review
    'workbench.stage.name-duplicate': "{label} uses stage name \"{name}\", which duplicates stage {first}: the stage name is the result key and duplicates overwrite each other.", // needs-review
    'workbench.stage.member-id-invalid': "The {field} of {label} contains an invalid member id {value}: it must be a positive integer (document member id).", // needs-review
    'workbench.stage.member-missing': "The {field} of {label} references member {member}, which does not exist: stages can only activate / deactivate member ids that exist in the document.", // needs-review
    'workbench.stage.member-both': "{label} both activates and deactivates members {members}: activation and deactivation in one stage have no ordering (a stage is an incremental set), so the same member cannot be added and removed at once. Split them into two stages.", // needs-review
    'workbench.stage.activate-deactivated': "{label} reactivates member {member}, which was deactivated in an earlier stage: v4 case steps do not support remove-then-reinstall.", // needs-review
    'workbench.stage.member-duplicate': "{label} activates member {member} again (already activated in stage {previous}): each member can be activated only once.", // needs-review
    'workbench.stage.deactivate-inactive': "{label} deactivates member {member}, which no stage has activated yet: removing stiffness that does not exist has no meaning.", // needs-review
    'workbench.stage.first-empty': "{label} activates no members: the first stage needs the initial structure (stages after that may be load-only).", // needs-review
    'workbench.stage.load-pattern': "Load {index} of {label} has no load pattern: incremental loads must reference an existing pattern.", // needs-review
    'workbench.stage.load-factor': "Load {index} of {label} has an invalid factor: it must be a finite number.", // needs-review
    'workbench.stage.group-problem': "The {field} of {label} has a group problem ({code}): check that the referenced explicit group exists and has members.", // needs-review
    'workbench.stage.deactivate-unsupported': "Note: this stage declares deactivation (deactivates / deactivateGroups). That is legal in the document, but the kernel staged entry currently supports only a monotonically growing active set (ADR-0036 D5 / P5.2 follow-up): solving ignores deactivation. Build the post-removal structure as a separate case or model.", // needs-review
    'workbench.case.dialog.not-implemented': "This type is not implemented; parameters cannot be set.", // needs-review
    'workbench.case.dialog.inherit-note': "When continuing, this case's loads are **incremental**: displacement / stress / internal forces / nonlinear history continue from the predecessor end state.", // needs-review
    'workbench.case.dialog.save-failed': "Save failed, but the server gave no reason.", // needs-review
    'workbench.case.dialog.saved': "Saved load case \"{name}\" (Ctrl+Z to undo)", // needs-review
    'workbench.case.dialog.saved-mark': "Saved (not closed)", // needs-review
    'workbench.case.dialog.delete': "删除工况",
    'workbench.case.dialog.delete-confirm': "确定删除荷载工况「{name}」？",
    'workbench.case.dialog.delete-title': "删除荷载工况",
    'workbench.case.dialog.delete-detail': "可以用撤销恢复；仍被组合或续算链引用时服务端会拒绝并说明位置。",
    'workbench.case.dialog.deleted': "已删除荷载工况「{name}」（Ctrl+Z 撤销）",
    'workbench.case.dialog.delete': "Delete case", // needs-review
    'workbench.case.dialog.delete-confirm': "Delete load case \"{name}\"?", // needs-review
    'workbench.case.dialog.delete-title': "Delete load case", // needs-review
    'workbench.case.dialog.delete-detail': "Undo can restore it; the server rejects deletion while combinations or continuation chains reference it.", // needs-review
    'workbench.case.dialog.deleted': "Deleted load case \"{name}\" (Ctrl+Z to undo)", // needs-review
    'workbench.case.dialog.discard': "Discard unsaved changes to this load case?",
    'workbench.case.dialog.no-facade': "openCaseDialog needs api.openDialog: forward the platform dialog capability on the client plugin facade.", // needs-review
    'workbench.case.dialog.no-source': "Case: the data source has no case-edit interface (saveCase missing); make sure the host upgraded /api/struct/load-cases.", // needs-review

    'workbench.combination.kind.linear-add': "Linear superposition", // needs-review
    'workbench.combination.kind.envelope': "Envelope", // needs-review
    'workbench.combination.kind.absolute-add': "Absolute-value superposition", // needs-review
    'workbench.combination.kind.srss': "Square root of sum of squares (SRSS)", // needs-review
    'workbench.combination.kind.srss-label': "Square root of sum of squares", // needs-review
    'workbench.combination.kind.linear-add-hint': "Linear addition by factor; cannot reference nonlinear / time-history cases (ADR-0024 §4).", // needs-review
    'workbench.combination.kind.envelope-hint': "Per-component maximum / minimum over cases (envelope); may span any case type.", // needs-review
    'workbench.combination.kind.absolute-add-hint': "Addition by absolute factor; may span any case type.", // needs-review
    'workbench.combination.kind.srss-hint': "Meaningful only for modal / response-spectrum results: a square root of sums of static results has no physical meaning.", // needs-review
    'workbench.combination.category.uncategorized': "(uncategorized)", // needs-review
    'workbench.combination.category.other': "Other", // needs-review
    'workbench.combination.dialog.rule': "Response-spectrum combination rule", // needs-review
    'workbench.combination.rule.default': "Default (linear sum of magnitudes)", // needs-review
    'workbench.combination.rule.linear-sum-abs': "Linear sum of magnitudes (L1)", // needs-review
    'workbench.combination.rule.srss': "Square root of sum of squares (SRSS)", // needs-review
    'workbench.combination.rule.srss-0.85': "Bidirectional 0.85 SRSS", // needs-review
    'workbench.combination.rule.hint': "How a linear-add combination with RSA sources combines magnitudes; 0.85 is applied by the rule itself, so factors are unreduced base coefficients (do not pre-multiply 0.85), and both horizontal directions must share one base coefficient.", // needs-review
    'workbench.combination.rule-factor-pair': "Bidirectional 0.85 SRSS requires the same base coefficient in both horizontal directions: |f| is {first} and {second}. Factors are unreduced direction magnitudes and 0.85 is applied by the rule; a base 1.4 should be written 1.4 / 1.4, not 1.4 / 1.19.", // needs-review
    'workbench.combination.rule-unknown': "Response-spectrum combination rule {rule} is not recognised by this program.", // needs-review
    'workbench.combination.rule-not-linear-add': "Response-spectrum combination rule {rule} applies only to linear-add combinations.", // needs-review
    'workbench.combination.rule-without-response-spectrum': "Response-spectrum combination rule {rule} is set, but this combination has no response-spectrum case.", // needs-review
    'workbench.combination.rule-direction-single': "Rule {rule} requires every response-spectrum source to contain one direction only; case {case} has several directions and its combined is an L1 sum, so split the directions into separate RSA cases.", // needs-review
    'workbench.combination.rule-source-count': "Bidirectional 0.85 SRSS requires exactly two response-spectrum sources (one X, one Y); got {count}.", // needs-review
    'workbench.combination.rule-direction-pair': "Bidirectional 0.85 SRSS requires one horizontal direction per source, one X and one Y (they must differ).", // needs-review
    'workbench.combination.name-empty': "The combination name cannot be empty: results are indexed by name.", // needs-review
    'workbench.combination.name-taken': "Case / combination {name} is already taken: combination names share one index with case names in the results, so they must be unique.", // needs-review
    'workbench.combination.kind-unknown': "Combination kind {kind} is not recognised by this program.", // needs-review
    'workbench.combination.category-unknown': "Code category {category} is not recognised by this program.", // needs-review
    'workbench.combination.empty': "A combination needs at least one case factor: an empty combination silently vanishes from the results.", // needs-review
    'workbench.combination.factor-no-case': "Factor {index} has no case selected yet.", // needs-review
    'workbench.combination.factor-unknown-case': "Case {case} is not in the current document; select it again.", // needs-review
    'workbench.combination.factor-duplicate': "Case {case} is referenced more than once: the factors object maps case name → factor, so a name can appear only once.", // needs-review
    'workbench.combination.factor-not-finite': "The factor of item {index} must be a finite number.", // needs-review
    'workbench.combination.factor-zero': "The factor of item {index} is 0: it does not participate in the combination and silently vanishes from the results.", // needs-review
    'workbench.combination.linear-add-nonlinear': "linear-add (linear superposition) cannot reference a {type} case {case}: nonlinear / time-history results cannot be added by factor, and the addition is physically invalid (ADR-0024 §4 makes it an error, not a warning). Use envelope / absolute-add, or rewrite the two cases as a chain (continuesFrom).", // needs-review
    'workbench.combination.srss-nonmodal': "srss (square root of sum of squares) can only reference modal / response-spectrum cases; {case} is a {type} case, and a square root of sums of static results has no physical meaning. Use linear-add / envelope, or reference modal / response-spectrum cases.", // needs-review
    'workbench.combination.rsa-only-linear-add':
      "Response-spectrum case {case} can only participate in linear-add combinations; the current kind is {kind}, and the semantics of absolute-add / envelope / srss referencing RSA are not defined, so it is rejected. Use linear-add or remove the response-spectrum item.", // needs-review
    'workbench.combination.dialog.new-title': "New load combination", // needs-review
    'workbench.combination.dialog.edit-title': "Edit load combination · {name}", // needs-review
    'workbench.combination.dialog.title': "Define load combination", // needs-review
    'workbench.combination.dialog.list-title': "Load combinations ({count})", // needs-review
    'workbench.combination.dialog.list-empty': "No load combinations yet: use \"+ New\" on the left, or click \"Generate combinations\" to create them automatically.", // needs-review
    'workbench.combination.dialog.delete': "Delete", // needs-review
    'workbench.combination.dialog.delete-confirm': "Delete load combination \"{name}\"?", // needs-review
    'workbench.combination.dialog.delete-title': "Delete load combination", // needs-review
    'workbench.combination.dialog.delete-detail': "Undo can restore it; the server rejects deletion while references remain and names the location.", // needs-review
    'workbench.combination.dialog.deleted': "Deleted load combination \"{name}\" (Ctrl+Z to undo)", // needs-review
    'workbench.combination.dialog.discard': "This combination has unsaved changes; switching discards them. Continue?", // needs-review
    'workbench.combination.dialog.kind': "Combination kind", // needs-review
    'workbench.combination.dialog.category': "Code category", // needs-review
    'workbench.combination.dialog.factors': "Case factors (factor)", // needs-review
    'workbench.combination.dialog.no-cases': "No load cases in the document yet: create one under \"Definitions → Case…\" first, then come back to build the combination.", // needs-review
    'workbench.combination.dialog.delete-factor': "Delete factor {index}", // needs-review
    'workbench.combination.dialog.saved': "Saved load combination \"{name}\" (Ctrl+Z to undo)", // needs-review
    'workbench.combination.dialog.no-facade': "openCombinationDialog needs api.openDialog: forward the platform dialog capability on the client plugin facade.", // needs-review
    'workbench.combination.dialog.no-source': "Combination: the data source has no combination-edit interface (saveCombination missing); make sure the host upgraded /api/struct/load-combinations.", // needs-review

    'workbench.generate.title': "Grid generation", // needs-review
    'workbench.generate.span-count': "{axis}-direction span count", // needs-review
    'workbench.generate.span-count-invalid': "The {axis}-direction span count must be an integer from 1 to {max}.", // needs-review
    'workbench.generate.story-count': "Storey count", // needs-review
    'workbench.generate.story-count-invalid': "The storey count must be an integer from 1 to {max}.", // needs-review
    'workbench.generate.span-invalid': "The span of {axis}-direction bay {index} must be positive (m).", // needs-review
    'workbench.generate.height-invalid': "The storey height of storey {index} must be positive (m).", // needs-review
    'workbench.generate.base': "Base elevation", // needs-review
    'workbench.generate.base-invalid': "The base elevation must be a finite number (m).", // needs-review
    'workbench.generate.floor-dead': "Floor dead load", // needs-review
    'workbench.generate.floor-dead-invalid': "The floor dead load must be positive (kN/m², positive downwards).", // needs-review
    'workbench.generate.aria-preview': "Grid preview", // needs-review
    'workbench.generate.preview-invalid': "Invalid parameters; cannot preview", // needs-review
    'workbench.generate.plan': "Plan", // needs-review
    'workbench.generate.elevation': "Elevation ({count} storeys)", // needs-review
    'workbench.generate.no-facade': "openGenerateDialog needs api.openDialog: forward the platform dialog capability on the client plugin facade.", // needs-review
    'workbench.generate.no-source': "Grid generation: the struct-workbench data source has no generation capability (previewGeneration / generate missing). Make sure the host upgraded the /api/struct endpoints and wired a command client into api.structWorkbench.", // needs-review
    'workbench.generate.confirm-close': "Parameters are not applied. Close anyway?", // needs-review
    'workbench.generate.preview-title': "Grid plan", // needs-review
    'workbench.generate.vertical-frame': "Vertical frame", // needs-review
    'workbench.generate.horizontal-frame': "Horizontal frame", // needs-review
    'workbench.generate.surface': "Surface", // needs-review
    'workbench.generate.frame-base-fixed': "Frame bases fixed", // needs-review
    'workbench.generate.apply-floor-dead': "Apply floor dead load", // needs-review
    'workbench.generate.material': "Material", // needs-review
    'workbench.generate.only-with-surfaces': "(available only when Surface is checked)", // needs-review
    'workbench.generate.span-label': "Bay {index}", // needs-review
    'workbench.generate.height-label': "Storey {index}", // needs-review
    'workbench.generate.unit-span': "spans", // needs-review
    'workbench.generate.unit-storey': "storeys", // needs-review
    'workbench.generate.section-height': "Storey heights", // needs-review
    'workbench.generate.section-content': "Generation content", // needs-review
    'workbench.generate.section-defaults': "Default definitions", // needs-review
    'workbench.generate.previewing': "Previewing…", // needs-review
    'workbench.generate.preview-rejected': "Cannot preview: the parameters or the server rejected this generation.", // needs-review
    'workbench.generate.preview-not-yet': "Not previewed yet", // needs-review
    'workbench.generate.preview-auto-note': "Preview updates automatically when parameters change (300 ms debounce).", // needs-review
    'workbench.generate.summary-counts': "Will generate: {nodes} nodes / {members} members / {supports} supports / {surfaces} surfaces", // needs-review
    'workbench.generate.summary-creates': "Will create: {list}", // needs-review
    'workbench.generate.summary-creates-none': "Will create: none (all reuse existing definitions)", // needs-review
    'workbench.generate.summary-note': "X {x} spans × Y {y} spans · {stories} storeys", // needs-review
    'workbench.generate.axis-reference': "Reference: {count} axis line(s)", // needs-review
    'workbench.generate.generating': "Generating…", // needs-review
    'workbench.generate.preview-failed': "Preview failed, but the server gave no reason.", // needs-review
    'workbench.generate.failed': "Generation failed, but the server gave no reason.", // needs-review
    'workbench.generate.done': "Generated {nodes} nodes / {members} members (Ctrl+Z to undo)", // needs-review

    'workbench.file.action.open': "Open", // needs-review
    'workbench.file.action.save': "Save", // needs-review
    'workbench.file.action.saveAs': "Save as", // needs-review
    'workbench.file.action.import': "Import", // needs-review
    'workbench.file.action.libraryImport': "Import from library", // needs-review
    'workbench.file.action.exportResults': "Export results", // needs-review
    'workbench.file.action.exportModel': "Export model", // needs-review
    'workbench.file.failed': "{action} failed: {message}", // needs-review
    'workbench.file.cancelled': "{action} cancelled", // needs-review
    'workbench.file.cancelled-status': "{action} cancelled", // needs-review
    'workbench.file.opening': "Opening {name}…", // needs-review
    'workbench.file.opened': "Opened {name}", // needs-review
    'workbench.file.opened-disabled': "Opened {name} (solving disabled, {count} issues)", // needs-review
    'workbench.file.opened-disabled-notify': "Document opened, but solving is disabled: {details}", // needs-review
    'workbench.file.saved-to-disk': "Saved to disk: {name}", // needs-review
    'workbench.file.saved-to-project': "Saved to the project folder", // needs-review
    'workbench.file.saved-to-project-notify': "Saved to the project folder: {path}", // needs-review
    'workbench.file.workspace-save-bad-response': "The save-to-project response is malformed (missing the saved field); check the server version.", // needs-review
    'workbench.file.saved': "Saved {name}", // needs-review
    'workbench.file.saved-as': "Saved as {name}", // needs-review
    'workbench.file.saved-as-not-switched': "Saved as {name} (the workbench did not switch)", // needs-review
    'workbench.file.saved-as-new': "Saved as a new document: {name}", // needs-review
    'workbench.file.saved-as-new-blocked': "Saved as a new document: {name} (the copy has issues that block analysis; solving disabled)", // needs-review
    'workbench.file.saved-to-file-notify': "Saved to file: {path}", // needs-review
    'workbench.file.saved-to-file': "Saved: {path}", // needs-review
    'workbench.file.save-no-target': "This document has no save target yet: open a disk project / file first, or use Save As to choose a local path or download.", // needs-review
    'workbench.file.save-no-target-status': "Save: no writable target", // needs-review
    'workbench.file.saved-as-download': "Downloaded a copy: {name} (a download has no local path; the next Save still uses the project flow or asks for Save As)", // needs-review
    'workbench.file.save-missing-ok': "The save endpoint returned an unreadable response (missing ok)", // needs-review
    'workbench.file.save-as-sink-missing': "Save As needs a target: {kind:'path'} or {kind:'download'}", // needs-review
    'workbench.file.save-as-download-bad': "The copy bytes in the Save As response are not valid base64; nothing was downloaded", // needs-review
    'workbench.file.saved-copy-unopened': "File saved, but the workbench could not open the copy: {message}", // needs-review
    'workbench.file.reading-document': "Reading the current document…", // needs-review
    'workbench.file.reading-results': "Reading result cases…", // needs-review
    'workbench.file.saving-as': "Saving as {name}…", // needs-review
    'workbench.file.exported-results': "Exported results: {name}", // needs-review
    'workbench.file.exported-model': "Exported model: {name}", // needs-review
    'workbench.file.saved-to': "Saved to {path}", // needs-review
    'workbench.file.saved-path-missing': "The server returned no saved path (savedPath); this export may not have been written.", // needs-review
    'workbench.file.cancelled-export': "Export cancelled", // needs-review
    'workbench.file.cancelled-library': "Library import cancelled", // needs-review
    'workbench.file.opened-library.material': "Material library import opened", // needs-review
    'workbench.file.opened-library.section': "Section library import opened", // needs-review
    'workbench.file.command-failed': "File command failed: {message}", // needs-review
    'workbench.file.download-failed': "Download failed: {message}", // needs-review
    'workbench.file.import-replaces': "Import replaces the current document (no merging in this round).", // needs-review
    'workbench.file.unknown-error': "<error cannot be displayed>", // needs-review
    'workbench.file.import-replaces-notice': 'Import replaces the current document (no merging in this round).', // needs-review
    'workbench.file.description': 'BiO project file', // needs-review
    'workbench.file.no-issues-listed': '(the server listed no specific issues)', // needs-review
    'workbench.file.more-lines': "{count} more", // needs-review
    'workbench.file.selected-file': "the selected file", // needs-review
    'workbench.file.no-facade': "The host provides no dialog capability, so \"Save anyway\" cannot be confirmed; save-as cancelled. Fix the document according to the issue list first.", // needs-review
    'workbench.file.save-as-blocked-title': "Save as: the document has problems", // needs-review
    'workbench.file.export-title': "Export results CSV: choose a case", // needs-review
    'workbench.file.export-no-facade': "The host provides no dialog capability, so the export case cannot be chosen; request `/api/struct/export/results.csv?case=<case name>` directly in the address bar.", // needs-review
    'workbench.file.case-label': "Case", // needs-review
    'workbench.file.case-option.response-spectrum': "{name} · response spectrum (amplitudes)", // needs-review
    'workbench.file.case-option.envelope': "{name} · combination envelope", // needs-review
    'workbench.file.export-note': "{count} cases; the exported numbers come from the same result as the UI.", // needs-review
    'workbench.file.export-confirm': "Download CSV", // needs-review
    'workbench.file.library-title': "Library import", // needs-review
    'workbench.file.library-no-facade': "The host provides no dialog capability, so the material/section library import cannot be chosen.", // needs-review
    'workbench.file.library-note': "Import material or section definitions from a library; after import you can keep editing them in the definitions dialog.", // needs-review
    'workbench.file.library-material': "Material library", // needs-review
    'workbench.file.library-section': "Section library", // needs-review
    'workbench.file.validate-blocked': "Document validation failed ({count} issues). Save-as writes this content; the saved copy may not be solvable. Save anyway?", // needs-review
    'workbench.file.validate-ok': "Document validation passed ({count} hints): {warning}", // needs-review
    'workbench.file.save-anyway': "Save anyway", // needs-review
    'workbench.file.open-missing-ok': "The open response lacks ok:true; server and client versions may differ, and the document is not confirmed open.", // needs-review
    'workbench.file.validate-missing-ok': "The validation response lacks an ok boolean, so it cannot be decided whether the document is savable; save-as cancelled.", // needs-review
    'workbench.file.not-json': "The response from {url} is not a JSON object; cases cannot be listed.", // needs-review
    'workbench.file.save-unconfirmed': "The save interface returned no result (picker/download/cancelled), so it cannot be confirmed whether the file was written.", // needs-review
    'workbench.file.save-unknown-result': "The save interface returned an unknown result ({mode})", // needs-review
    'workbench.file.download-fallback': "Direct write failed ({reason}); downloaded instead: {name}", // needs-review
    'workbench.file.download-no-picker': "This browser does not support direct writing (showSaveFilePicker unavailable); downloaded instead: {name}", // needs-review
    'workbench.file.download-no-dialog': "This environment has no interactive save dialog; downloaded instead: {name}", // needs-review
    'workbench.file.downloaded': "Downloaded instead: {name}", // needs-review
    'workbench.file.read-text-failed': "Failed to read the file content: {message}", // needs-review
    'workbench.file.read-text-empty': "Failed to read the file content: File.text() returned no text.", // needs-review
    'workbench.file.unnamed-json': "unnamed.json", // needs-review
    'workbench.file.no-document': "This environment has no document, so the file picker cannot be opened.", // needs-review
    'workbench.file.no-document-download': "This environment has no document, so the download cannot be triggered.", // needs-review
    'workbench.file.no-create-object-url': "This environment has no URL.createObjectURL, so the download cannot be triggered.", // needs-review
    'workbench.file.no-blob': "This environment has no Blob, so the download cannot be triggered.", // needs-review
    'workbench.file.no-fetch': "This environment has no fetch, so the file-page API cannot be accessed.", // needs-review
    'workbench.file.picker-unavailable': "This environment does not support file selection (input.click unavailable).", // needs-review
    'workbench.file.invalid-json': "The current document is not valid JSON: {message}", // needs-review
    'workbench.file.not-object': "The document JSON is not an object (ProjectDocument must be an object); cannot save as.", // needs-review
    'workbench.file.invalid-uuid': "Invalid UUID: {uuid}", // needs-review
    'workbench.analysis.solve-failed': "Solve failed: {message}", // needs-review
    'workbench.analysis.solve-staged-failed': "Staged solve failed: {message}", // needs-review
    'workbench.analysis.solving': "Solving…", // needs-review
    'workbench.analysis.solving-case': "Solving case \"{case}\"…", // needs-review
    'workbench.analysis.solve-ms': "Solved in {ms} ms", // needs-review
    'workbench.analysis.staged-solving': "Solving stage by stage…", // needs-review
    'workbench.analysis.staged-ms': "Staged solve {ms} ms", // needs-review
    'workbench.analysis.no-document-staged': "No project document is open; cannot solve stage by stage.", // needs-review
    'workbench.analysis.solve-cases-dialog-failed': "Cannot open the case selection window: {message}", // needs-review
    'workbench.analysis.case-selection-conflict':
      "Only one case range can be requested at a time: do not send a single case and a batch selection together.", // needs-review
    'workbench.analysis.invalid-case-selection':
      "Invalid case selection: choose at least one case, and case names must be non-empty and unique.", // needs-review
    'workbench.analysis.disabled-selecting-cases':
      "Selecting cases to run: finish or cancel the current selection first.", // needs-review
    'workbench.run-cases.title': "Select Cases to Run", // needs-review
    'workbench.run-cases.lead':
      "Check the cases to analyze; prerequisite cases are added automatically by the server.", // needs-review
    'workbench.run-cases.select-all': "Select all", // needs-review
    'workbench.run-cases.clear': "Select none",
    'workbench.run-cases.invert': "Invert selection",
    'workbench.run-cases.selected-count': "{selected} of {total} runnable cases selected", // needs-review
    'workbench.run-cases.confirm': "Run selected cases", // needs-review
    'workbench.run-cases.no-document': "No project document is open; cannot choose cases.", // needs-review
    'workbench.run-cases.no-cases': "The current document has no load cases to choose from.", // needs-review
    'workbench.run-cases.dialog-unavailable':
      "This host has no dialog capability, so the Select Cases to Run window cannot be opened.", // needs-review
    'workbench.run-cases.disabled-staged':
      "Staged-construction cases must use Staged solve and cannot be selected for a batch run here.", // needs-review
    'workbench.run-cases.disabled-unimplemented':
      "This case type is not implemented yet and cannot be solved.", // needs-review
    'workbench.run-cases.disabled-unknown': "Unknown or invalid case type; cannot solve.", // needs-review
    'workbench.run-cases.disabled-note':
      "Greyed-out cases cannot be checked: use Staged solve for staged-construction cases; unimplemented case types are not run.", // needs-review
    'workbench.analysis.no-stages': "The current document has no construction stages; no staged solve was sent.", // needs-review
    'workbench.analysis.pick-case': "Select a case first (click a node in the case tree), then run.", // needs-review
    'workbench.analysis.case-missing': "Case {case} is not in the current document; refresh the panel and select it again.", // needs-review
    'workbench.analysis.no-solve-entry': "The host provides no solve entry (source.run / source.solve missing): bridge the workbench orchestrator run() to the client.", // needs-review

    'workbench.analysis.other-count': "Other {count}", // needs-review
    'workbench.analysis.stage-count': "{count} stages", // needs-review
    'workbench.analysis.no-staged-entry': "The host provides no staged-solve entry (source.runStaged / source.solveStaged missing): bridge the workbench orchestrator runStaged().", // needs-review
    'workbench.analysis.no-check-entry': "The host provides no model-check interface (source.check / source.documentIssues missing): bridge the document validation capability.", // needs-review
    'workbench.analysis.no-balance-section': "There is no \"Global equilibrium check\" section in the results area: make sure the profile assembles bio-plugin-struct (it mounts the balance check into the results panel region).", // needs-review
    'workbench.analysis.balance-located': "Jumped to \"Global equilibrium check\"", // needs-review
    'workbench.analysis.disabled-solving': "Solving: wait for the current solve to finish (F5 is ignored meanwhile).", // needs-review
    'workbench.analysis.disabled-solving-short': "Solving: wait for the current solve to finish.", // needs-review
    'workbench.analysis.disabled-pick-case': "Select a case in the right-hand case tree first: only it plus its prerequisites are run.", // needs-review
    'workbench.analysis.disabled-analyzing': "Analysing: wait for the current request before solving stage by stage.", // needs-review
    'workbench.analysis.settings-planned': "Not implemented this round; use the settings drawer in the top-right corner.", // needs-review
    'workbench.analysis.group.solve': "Solve", // needs-review
    'workbench.analysis.group.check': "Checks", // needs-review
    'workbench.analysis.model-check': "Model check: {total} issues", // needs-review
    'workbench.analysis.model-check-none': "Model check: 0 issues", // needs-review
    'workbench.analysis.no-check-result': "Solve first: there is no result to check.", // needs-review
    'workbench.analysis.check-not-returned': "The model check returned no issue list (neither an array nor an issues field).", // needs-review
    'workbench.analysis.status.idle': "Not solved", // needs-review
    'workbench.analysis.status.solving': "Solving…", // needs-review
    'workbench.analysis.status.solving-case': "Solving… (case \"{case}\")", // needs-review
    'workbench.analysis.status.solving-cases': "{count} cases", // needs-review
    'workbench.analysis.status.ribbon-idle': "Solve status", // needs-review
    'workbench.analysis.status.ribbon-solving': "Solving…", // needs-review
    'workbench.analysis.status.ribbon-solving-cases': "Solving… · {count} cases", // needs-review
    'workbench.analysis.status.ribbon-done': "✓ Solved · {time}", // needs-review
    'workbench.analysis.status.ribbon-warning': "⚠ {count} warning(s) · {time}", // needs-review
    'workbench.analysis.status.ribbon-failed': "✕ Solve failed", // needs-review
    'workbench.analysis.status.ribbon-cancelled': "⊘ Solve cancelled", // needs-review
    'workbench.analysis.status.ribbon-stale': "Results out of date", // needs-review
    'workbench.analysis.status.done': "Solved", // needs-review
    'workbench.analysis.status.done-warning': "Solved · {count} warning(s)", // needs-review
    'workbench.analysis.status.warning-meta': "{count} warning(s)", // needs-review
    'workbench.analysis.status.error-meta': "{count} error(s)", // needs-review
    'workbench.analysis.status.failed': "Solve failed", // needs-review
    'workbench.analysis.status.cancelled': "Solve cancelled", // needs-review
    'workbench.analysis.status.stale': "Results out of date", // needs-review
    'workbench.analysis.status.stale-meta': "Model changed", // needs-review
    'workbench.analysis.status.stale-reason': "The model changed; old results no longer match the current input.", // needs-review
    'workbench.analysis.status.disabled-solving': "Solving: wait for the current request to finish.", // needs-review
    'workbench.analysis.status.reveal-solving': "Solving; wait for the current request to finish.", // needs-review
    'workbench.analysis.status.reveal-stale': "Results are out of date (model changed): press F5 or click Solve to recompute.", // needs-review
    'workbench.analysis.status.reveal-idle': "No results yet: click Solve (F5) first.", // needs-review
    'workbench.analysis.status.reveal-failed-no-anchor': "Solve failed: the results panel is open but the error anchor was not found (the panel may not be mounted); the original message is still kept in the workbench state.", // needs-review
    'workbench.analysis.status.reveal-cancelled': "The last solve was cancelled: it produced no results; you can run the analysis again at any time.", // needs-review
    'workbench.analysis.status.reveal-issues-unavailable': "There are warnings, but this host has not mounted the bottom Checks tab: open the bottom tables panel.", // needs-review
    'workbench.solve.dialog.title': "Run Analysis — {name}", // needs-review
    'workbench.solve.dialog.title-unnamed': "Run Analysis", // needs-review
    'workbench.solve.dialog.subtitle': "Solver {solver} · {cases} cases · started {time}", // needs-review
    'workbench.solve.dialog.solver-pending': "pending", // needs-review
    'workbench.solve.dialog.solving': "Solving…", // needs-review
    'workbench.solve.dialog.solving-hint': "Solving is in progress; the model unlocks when it finishes. To stop mid-run, click Cancel solve.", // needs-review
    'workbench.solve.dialog.done': "Solve complete", // needs-review
    'workbench.solve.dialog.done-warning': "Solve complete · {count} warnings", // needs-review
    'workbench.solve.dialog.failed': "Solve failed", // needs-review
    'workbench.solve.dialog.cancel': "Cancel solve", // needs-review
    'workbench.solve.dialog.cancelling': "Cancelling solve…", // needs-review
    'workbench.solve.dialog.cancelled': "Solve cancelled", // needs-review
    'workbench.solve.dialog.cancelled-hint': "The background solve was terminated and produced no results; you can run the analysis again at any time.", // needs-review
    'workbench.solve.dialog.cancelled-detail': "Cancelled (elapsed {time}); you can run the analysis again.", // needs-review
    'workbench.solve.dialog.cancel-failed': "Cancel failed: {message}. The solve may still be running; try again shortly or wait for the result.", // needs-review
    'workbench.solve.dialog.elapsed': "Elapsed {time}", // needs-review
    'workbench.solve.dialog.close': "Close", // needs-review
    'workbench.solve.dialog.view-results': "View results", // needs-review
    'workbench.solve.dialog.view-issues': "View issues", // needs-review
    'workbench.solve.dialog.copy': "Copy log", // needs-review
    'workbench.solve.dialog.copy-done': "Copied {count} log entries.", // needs-review
    'workbench.solve.dialog.copy-failed': "Copy failed: {message}", // needs-review
    'workbench.solve.dialog.close-blocked': "Solving is in progress; the model unlocks when it finishes.", // needs-review
    'workbench.solve.dialog.close-disabled': "Cannot close while solving.", // needs-review
    'workbench.solve.dialog.aria-log': "Solve log", // needs-review
    'workbench.solve.dialog.fallback': "This host does not support live logs; the summary is shown when the solve finishes.", // needs-review
    'workbench.solve.dialog.fallback-done': "Solve complete (this host does not support live logs).", // needs-review
    'workbench.solve.dialog.stall': "No new solve progress for over {minutes} minutes; refresh the page to recover (the server may still finish this request).", // needs-review
    'workbench.solve.dialog.reopen-unavailable': "The last solve log is no longer in this session (a page refresh clears it).", // needs-review
    'workbench.load.delete-no-selection': "Select a load through Edit load… first; it can then be deleted.", // needs-review
    'workbench.load.delete-no-api': "The host provides no load-edit interface (source.saveLoad missing); cannot delete the load.", // needs-review
    'workbench.load.delete-confirm': "Delete load #{pattern}-{index}?", // needs-review
    'workbench.load.delete-failed': "Failed to delete the load, but the server gave no reason.", // needs-review
    'workbench.load.dialog-failed': "Cannot open the load editor: {message}", // needs-review
    'workbench.load.edit-no-api': "The host does not expose the data interface required to list existing loads (source.document missing).", // needs-review
    'workbench.load.edit-dialog-failed': "Cannot open the Edit load window: {message}", // needs-review
    'workbench.load.generate-failed': "Failed to generate combinations, but the server gave no reason.", // needs-review
    'workbench.load.generate-title': "Generate load combinations", // needs-review
    'workbench.load.generate-dialog-failed': "Cannot open the combination generator: {message}", // needs-review
    'workbench.load.generated': "Generated {added} combinations{skipped}", // needs-review
    'workbench.load.generated-skipped': " ({count} skipped)", // needs-review
    'workbench.loads.pick-title': 'Edit load', // needs-review
    'workbench.loads.pick-note':
      'Choose an existing load to edit. When “Ignore this load” is checked it stays in the model but does not participate in calculation; uncheck to include it again.', // needs-review
    'workbench.loads.pick-empty': 'The current document has no loads to edit.', // needs-review
    'workbench.loads.pick-count': 'load(s)', // needs-review
    'workbench.loads.pick-joint': 'Joint', // needs-review
    'workbench.loads.pick-member': 'Member', // needs-review
    'workbench.loads.pick-ignored': 'ignored', // needs-review
    'workbench.loads.pick-edit': 'Edit', // needs-review
    'workbench.load.generate-no-entry': "The host provides no combination-generation entry (source.generateCombinations missing): bridge the workbench orchestrator generateCombinations().", // needs-review
    'workbench.load.generate-no-list': "The host provides no combination-generator list; enter a generator id (the current code plugin commonly uses gb50068-auto):", // needs-review
    'workbench.load.generate-no-input': "The host provides neither a combination-generator list (source.combinationGenerators) nor an input box; cannot decide which generator to use.", // needs-review
    'workbench.load.generate-note': "{count} generators. Generating combinations writes to the current document (Ctrl+Z to undo); existing combinations with the same name are skipped.", // needs-review
    'workbench.undo-suffix': " (Ctrl+Z to undo)", // needs-review
    'workbench.load.generator-label': "Combination generator", // needs-review

    // 3D transform (P7.9): move / rotate the selection (numeric panel).
    'workbench.transform.group': 'Transform', // needs-review
    'workbench.transform.move': 'Move', // needs-review
    'workbench.transform.rotate': 'Rotate', // needs-review
    'workbench.transform.title': 'Move / rotate selection', // needs-review
    'workbench.transform.selection': 'Selected: {members} members, {nodes} nodes, {links} links', // needs-review
    'workbench.transform.tab.move': 'Move', // needs-review
    'workbench.transform.tab.rotate': 'Rotate', // needs-review
    'workbench.transform.mode': 'Shared nodes', // needs-review
    'workbench.transform.mode.auto': 'Automatic (all objects on a node selected → move as a block; partial → only the selection)', // needs-review
    'workbench.transform.mode.linked': 'Linked (every reference on a shared node moves together)', // needs-review
    'workbench.transform.mode.detach': 'Force detach (only the selected objects move; the rest stay)', // needs-review
    'workbench.transform.unit': 'Length unit', // needs-review
    'workbench.transform.unit.m': 'Meter (m)', // needs-review
    'workbench.transform.unit.mm': 'Millimeter (mm)', // needs-review
    'workbench.transform.dx': 'ΔX', // needs-review
    'workbench.transform.dy': 'ΔY', // needs-review
    'workbench.transform.dz': 'ΔZ', // needs-review
    'workbench.transform.move-to': 'Move to point (selection bounding-box center)', // needs-review
    'workbench.transform.to.x': 'Target X', // needs-review
    'workbench.transform.to.y': 'Target Y', // needs-review
    'workbench.transform.to.z': 'Target Z', // needs-review
    'workbench.transform.pivot': 'Rotation center', // needs-review
    'workbench.transform.pivot.bbox': 'Selection bounding-box center (default)', // needs-review
    'workbench.transform.pivot.origin': 'Global origin', // needs-review
    'workbench.transform.pivot.point': 'Specified point', // needs-review
    'workbench.transform.pivot.x': 'Center X', // needs-review
    'workbench.transform.pivot.y': 'Center Y', // needs-review
    'workbench.transform.pivot.z': 'Center Z', // needs-review
    'workbench.transform.axis': 'Rotation axis', // needs-review
    'workbench.transform.axis.x': 'X axis', // needs-review
    'workbench.transform.axis.y': 'Y axis', // needs-review
    'workbench.transform.axis.z': 'Z axis (vertical)', // needs-review
    'workbench.transform.axis.custom': 'Custom vector', // needs-review
    'workbench.transform.axis.x-vector': 'Axis vector X', // needs-review
    'workbench.transform.axis.y-vector': 'Axis vector Y', // needs-review
    'workbench.transform.axis.z-vector': 'Axis vector Z', // needs-review
    'workbench.transform.axis-zero': 'The rotation axis must not be a zero vector.', // needs-review
    'workbench.transform.angle': 'Angle (degrees)', // needs-review
    'workbench.transform.angle-hint': 'Positive is counter-clockwise (right-hand rule); +90° is common for rotating a plan about the vertical axis.', // needs-review
    'workbench.transform.apply': 'Apply', // needs-review
    'workbench.transform.applied': '{action}d {members} members ({split} nodes split); {undo}', // needs-review
    'workbench.transform.apply-failed': 'The transform failed, but the server gave no reason.', // needs-review
    'workbench.transform.invalid-number': '"{field}" is not a valid number.', // needs-review
    'workbench.transform.dialog-hint': 'One command = one undo step. Supports and nodal loads are anchored to member ends and follow automatically; group node references are rewritten; existing results become stale.', // needs-review
    'workbench.transform.preview.idle': 'Impact preview: shown after you change a value.', // needs-review
    'workbench.transform.preview.pending': 'Computing impact…', // needs-review
    'workbench.transform.preview-failed': 'Impact preview failed', // needs-review
    'workbench.transform.preview-unavailable': 'This host provides no impact preview (source.previewTransform missing); the server still validates on apply.', // needs-review
    'workbench.transform.preview.base': '{action} {members} members, {joints} nodes', // needs-review
    'workbench.transform.preview.split': 'split {count} shared nodes', // needs-review
    'workbench.transform.preview.merge': 'merge with {count} existing nodes', // needs-review
    'workbench.transform.preview.links': '{count} links move', // needs-review
    'workbench.transform.preview.groups': 'rewrite {count} group node references', // needs-review
    'workbench.transform.preview.separator': '; ', // needs-review
    'workbench.transform.preview.end': '.', // needs-review
    'workbench.transform.action.translate': 'Move', // needs-review
    'workbench.transform.action.rotate': 'Rotate', // needs-review
    'workbench.transform.blocked': 'This transform would be rejected: {message}', // needs-review
    'workbench.transform.blocked-empty': 'Select members / nodes / links in the viewport or model tree first.', // needs-review
    'workbench.transform.solving-disabled': 'Solving is in progress; wait for it to finish (a transform edits the document and must not overlap a solve).', // needs-review
    'workbench.transform.unavailable': 'This host provides no 3D transform interface (/api/struct/transform missing).', // needs-review
    'workbench.transform.dialog-unavailable': 'This host provides no dialog capability (api.openDialog missing).', // needs-review
    'workbench.transform.dialog-failed': 'Cannot open the transform dialog: {message}', // needs-review
    'workbench.transform.document-failed': 'Cannot read the current document: {message}', // needs-review
    'workbench.transform.empty-selection': 'Nothing selected to transform: select members / nodes / links first.', // needs-review
    'workbench.transform.no-anchor': 'The selection has no usable geometry, so the "move to point" center cannot be computed.', // needs-review
    // ── Copy / array (P7.10, ADR-0048) ─────────────────────────────
    'workbench.clone.title-command': 'Copy', // needs-review
    'workbench.clone.title': 'Copy selected objects', // needs-review
    'workbench.clone.selection': 'Selected: {members} members, {links} links (nodes are copied with their members)', // needs-review
    'workbench.clone.unit': 'Length unit', // needs-review
    'workbench.clone.dx': 'Offset ΔX', // needs-review
    'workbench.clone.dy': 'Offset ΔY', // needs-review
    'workbench.clone.dz': 'Offset ΔZ', // needs-review
    'workbench.clone.move-to': 'Copy to point (by bounding-box centre)', // needs-review
    'workbench.clone.to.x': 'Target X', // needs-review
    'workbench.clone.to.y': 'Target Y', // needs-review
    'workbench.clone.to.z': 'Target Z', // needs-review
    'workbench.clone.copy-supports': 'Copy joint supports / local axes (with copied nodes)', // needs-review
    'workbench.clone.copy-loads': 'Copy load entries that reference the copied members', // needs-review
    'workbench.clone.add-to-groups': 'Add copies to the original groups (off by default)', // needs-review
    'workbench.clone.apply': 'Copy', // needs-review
    'workbench.clone.dialog-hint': 'Copies get new ids; originals stay untouched; one command = one undo step.', // needs-review
    'workbench.clone.preview.idle': 'Enter an offset to see the impact preview', // needs-review
    'workbench.clone.preview.pending': 'Computing impact preview…', // needs-review
    'workbench.clone.preview.base': 'Will create {members} members, {supports} joints with supports, {loads} load entries', // needs-review
    'workbench.clone.preview.links': '{count} links', // needs-review
    'workbench.clone.preview.groups': 'join {count} group memberships', // needs-review
    'workbench.clone.preview.skipped': 'skip {count} entries whose anchor lies outside the copy set', // needs-review
    'workbench.clone.preview.separator': '; ', // needs-review
    'workbench.clone.preview-unavailable': 'This host provides no clone preview (previewClone missing).', // needs-review
    'workbench.clone.preview-failed': 'Impact preview failed', // needs-review
    'workbench.clone.blocked': 'This copy would be rejected: {message}', // needs-review
    'workbench.clone.apply-failed': 'Copy failed', // needs-review
    'workbench.clone.applied': 'Copied {members} members, {supports} joints with supports, {loads} load entries', // needs-review
    'workbench.clone.invalid-number': '{field} must be a finite number.', // needs-review
    'workbench.clone.no-anchor': 'The selection has no usable geometry, so the "copy to point" centre cannot be computed.', // needs-review
    'workbench.clone.empty-selection': 'Nothing selected to copy: select members or links first.', // needs-review
    'workbench.clone.blocked-empty': 'Select members / links in the viewport or model tree first.', // needs-review
    'workbench.clone.unavailable': 'This host provides no clone interface (/api/struct/clone missing).', // needs-review
    'workbench.clone.dialog-unavailable': 'This host provides no dialog capability (api.openDialog missing).', // needs-review
    'workbench.clone.dialog-failed': 'Cannot open the copy dialog: {message}', // needs-review
    'workbench.clone.document-failed': 'Cannot read the current document: {message}', // needs-review
    'workbench.mirror.title-command': 'Mirror copy…', // needs-review
    'workbench.mirror.title': 'Mirror-copy selected objects', // needs-review
    'workbench.mirror.selection': 'Selected: {members} members, {links} links (nodes are copied with their members)', // needs-review
    'workbench.mirror.plane': 'Mirror plane', // needs-review
    'workbench.mirror.plane.x': 'Plane X = 0 (normal +X)', // needs-review
    'workbench.mirror.plane.y': 'Plane Y = 0 (normal +Y)', // needs-review
    'workbench.mirror.plane.z': 'Plane Z = 0 (normal +Z)', // needs-review
    'workbench.mirror.plane.custom': 'Custom (point + normal)', // needs-review
    'workbench.mirror.point.x': 'Point on plane X (m)', // needs-review
    'workbench.mirror.point.y': 'Point on plane Y (m)', // needs-review
    'workbench.mirror.point.z': 'Point on plane Z (m)', // needs-review
    'workbench.mirror.normal.x': 'Normal NX', // needs-review
    'workbench.mirror.normal.y': 'Normal NY', // needs-review
    'workbench.mirror.normal.z': 'Normal NZ', // needs-review
    'workbench.mirror.plane-hint': 'The normal is a direction vector; any non-zero vector is normalised internally. Use the X = 0 / Y = 0 / Z = 0 presets when they fit.', // needs-review
    'workbench.mirror.copy-supports': 'Copy joint supports / local axes (with copied nodes)', // needs-review
    'workbench.mirror.copy-loads': 'Copy load entries that reference the copied members', // needs-review
    'workbench.mirror.add-to-groups': 'Add copies to the original groups (off by default)', // needs-review
    'workbench.mirror.apply': 'Mirror copy', // needs-review
    'workbench.mirror.dialog-hint': 'A mirror copy is still a copy: copies get new ids and originals stay untouched. Frames swap i/j (end releases and offsets follow), surfaces reverse the corner order, and solid members are rejected. One command = one undo step.', // needs-review
    'workbench.mirror.preview.idle': 'Choose a plane to see the impact preview', // needs-review
    'workbench.mirror.preview.pending': 'Computing impact preview…', // needs-review
    'workbench.mirror.preview.base': 'Will create {members} members, {supports} joints with supports, {loads} load entries', // needs-review
    'workbench.mirror.preview.links': '{count} links', // needs-review
    'workbench.mirror.preview.groups': 'join {count} group memberships', // needs-review
    'workbench.mirror.preview.skipped': 'skip {count} entries whose anchor lies outside the copy set', // needs-review
    'workbench.mirror.preview.asymmetric': '{count} asymmetric-section warnings (copies keep the original section)', // needs-review
    'workbench.mirror.preview.separator': '; ', // needs-review
    'workbench.mirror.preview-unavailable': 'This host provides no mirror-copy preview (previewMirror missing).', // needs-review
    'workbench.mirror.preview-failed': 'Impact preview failed', // needs-review
    'workbench.mirror.blocked': 'This mirror copy would be rejected: {message}', // needs-review
    'workbench.mirror.apply-failed': 'Mirror copy failed', // needs-review
    'workbench.mirror.applied': 'Mirror-copied {members} members, {supports} joints with supports, {loads} load entries', // needs-review
    'workbench.mirror.invalid-number': '{field} must be a finite number.', // needs-review
    'workbench.mirror.normal-zero': 'The mirror-plane normal must not be the zero vector: the plane would be undefined.', // needs-review
    'workbench.mirror.empty-selection': 'Nothing selected to mirror-copy: select members or links first.', // needs-review
    'workbench.mirror.blocked-empty': 'Select members / links in the viewport or model tree first.', // needs-review
    'workbench.mirror.unavailable': 'This host provides no mirror-copy interface (/api/struct/mirror-copy missing).', // needs-review
    'workbench.mirror.dialog-unavailable': 'This host provides no dialog capability (api.openDialog missing).', // needs-review
    'workbench.mirror.dialog-failed': 'Cannot open the mirror-copy dialog: {message}', // needs-review
    'workbench.mirror.document-failed': 'Cannot read the current document: {message}', // needs-review
    'workbench.array.title-command': 'Array', // needs-review
    'workbench.array.title': 'Array selected members', // needs-review
    'workbench.array.selection': 'Selected: {members} members, {links} links (arrays operate on members)', // needs-review
    'workbench.array.kind': 'Array type', // needs-review
    'workbench.array.kind.linear': 'Linear (direction + spacing)', // needs-review
    'workbench.array.kind.circular': 'Circular (centre + axis + total angle)', // needs-review
    'workbench.array.direction': 'Direction', // needs-review
    'workbench.array.direction.x': 'X axis', // needs-review
    'workbench.array.direction.y': 'Y axis', // needs-review
    'workbench.array.direction.z': 'Z axis', // needs-review
    'workbench.array.direction.custom': 'Custom', // needs-review
    'workbench.array.direction.x-vector': 'Direction X', // needs-review
    'workbench.array.direction.y-vector': 'Direction Y', // needs-review
    'workbench.array.direction.z-vector': 'Direction Z', // needs-review
    'workbench.array.direction-zero': 'The direction vector cannot be zero.', // needs-review
    'workbench.array.spacing': 'Spacing (m)', // needs-review
    'workbench.array.spacing-zero': 'Spacing cannot be 0: every copy would coincide with the original.', // needs-review
    'workbench.array.center': 'Centre of rotation', // needs-review
    'workbench.array.center.x': 'Centre X', // needs-review
    'workbench.array.center.y': 'Centre Y', // needs-review
    'workbench.array.center.z': 'Centre Z', // needs-review
    'workbench.array.axis': 'Rotation axis', // needs-review
    'workbench.array.axis.x': 'X axis', // needs-review
    'workbench.array.axis.y': 'Y axis', // needs-review
    'workbench.array.axis.z': 'Z axis', // needs-review
    'workbench.array.axis.custom': 'Custom', // needs-review
    'workbench.array.axis.x-vector': 'Axis X', // needs-review
    'workbench.array.axis.y-vector': 'Axis Y', // needs-review
    'workbench.array.axis.z-vector': 'Axis Z', // needs-review
    'workbench.array.axis-zero': 'The rotation axis cannot be zero.', // needs-review
    'workbench.array.total-angle': 'Total angle (deg)', // needs-review
    'workbench.array.total-angle-zero': 'Total angle cannot be 0: every copy would coincide with the original.', // needs-review
    'workbench.array.count': 'Number of copies (excluding the original)', // needs-review
    'workbench.array.count-hint': 'Copies to generate; the original is not counted; limit {max}.', // needs-review
    'workbench.array.count-invalid': 'The number of copies must be an integer ≥ 1.', // needs-review
    'workbench.array.count-limit': 'The number of copies cannot exceed {max}.', // needs-review
    'workbench.array.limit-hint': 'Circular step = total angle ÷ copies; copies exclude the original; limit {max}.', // needs-review
    'workbench.array.copy-supports': 'Copy joint supports / local axes for every instance', // needs-review
    'workbench.array.copy-loads': 'Copy load entries for every instance', // needs-review
    'workbench.array.apply': 'Array', // needs-review
    'workbench.array.dialog-hint': 'Each instance is a full copy with new ids; the whole batch is one undo step.', // needs-review
    'workbench.array.preview.idle': 'Fill in the parameters to see the impact preview', // needs-review
    'workbench.array.preview.pending': 'Computing impact preview…', // needs-review
    'workbench.array.preview.base': 'Will create {copies} copies: {members} members, {supports} joints with supports, {loads} load entries', // needs-review
    'workbench.array.preview.links': '{count} links', // needs-review
    'workbench.array.preview.skipped': 'skip {count} entries whose anchor lies outside the copy set', // needs-review
    'workbench.array.preview.separator': '; ', // needs-review
    'workbench.array.preview-unavailable': 'This host provides no array preview (previewArray missing).', // needs-review
    'workbench.array.preview-failed': 'Impact preview failed', // needs-review
    'workbench.array.blocked': 'This array would be rejected: {message}', // needs-review
    'workbench.array.apply-failed': 'Array failed', // needs-review
    'workbench.array.applied': 'Created {copies} copies ({members} members in total)', // needs-review
    'workbench.array.invalid-number': '{field} must be a finite number.', // needs-review
    'workbench.array.empty-selection': 'Nothing selected to array: select members first.', // needs-review
    'workbench.array.blocked-empty': 'Select members in the viewport or model tree first.', // needs-review
    'workbench.array.unavailable': 'This host provides no array interface (/api/struct/array missing).', // needs-review
    'workbench.array.dialog-unavailable': 'This host provides no dialog capability (api.openDialog missing).', // needs-review
    'workbench.array.dialog-failed': 'Cannot open the array dialog: {message}', // needs-review
    'workbench.array.document-failed': 'Cannot read the current document: {message}', // needs-review

    // ── Assign tab (P7.3.2 / docs/ribbon-assign-tab.md) ──────────────
    'workbench.assign.group.nodes': 'Assign', // needs-review
    'workbench.assign.group.frames': 'Frames', // needs-review
    'workbench.assign.group.surfaces': 'Areas', // needs-review
    'workbench.assign.group.solids': 'Solids', // needs-review
    'workbench.assign.command.node-axes': 'Local axes', // needs-review
    'workbench.assign.command.node-coordinates': 'Coordinates', // needs-review
    'workbench.assign.command.node-constraints': 'Restraints…', // needs-review
    'workbench.assign.command.joint-spring': 'Joint springs', // needs-review
    'workbench.assign.command.joint-mass': 'Added mass', // needs-review
    'workbench.assign.command.frame-section': 'Section', // needs-review
    'workbench.assign.command.releases': 'Releases', // needs-review
    'workbench.assign.command.orientation': 'Local axes', // needs-review
    'workbench.assign.command.segments': 'Segments', // needs-review
    'workbench.assign.command.taper': 'Variable section…', // needs-review
    'workbench.assign.command.reverse-connection': 'Reverse connection', // needs-review
    'workbench.assign.command.reverse-surface-axes': 'Reverse local axes', // needs-review
    'workbench.assign.command.surface-section': 'Area section…', // needs-review
    'workbench.assign.command.solid-section': 'Section', // needs-review
    'workbench.assign.solidSection.title': 'Assign solid section', // needs-review
    'workbench.assign.command.thickness': 'Thickness', // needs-review
    'workbench.assign.command.surface-behavior': 'Area behaviour…', // needs-review
    'workbench.assign.command.solid-hint': 'Element / analysis note', // needs-review
    'workbench.assign.kind.frame': 'frames', // needs-review
    'workbench.assign.kind.surface': 'areas', // needs-review
    'workbench.assign.kind.solid': 'solids', // needs-review
    'workbench.assign.kind.member': 'members', // needs-review
    'workbench.assign.kind.frame-section': 'frame section', // needs-review
    'workbench.assign.kind.surface-section': 'area section', // needs-review
    'workbench.assign.kind.solid-section': 'solid section', // needs-review
    'workbench.assign.kind.cable-section': 'cable section', // needs-review
    'workbench.assign.command.cable-section': 'Cable section', // needs-review
    'workbench.assign.command.cable-prestrain': 'Prestrain', // needs-review
    'workbench.assign.cableSection.title': 'Assign cable section', // needs-review
    'workbench.assign.cablePrestrain.title': 'Assign prestrain', // needs-review
    'workbench.assign.cablePrestrain.action': 'Assign prestrain', // needs-review
    'workbench.assign.cablePrestrain.value': 'Prestrain ε0', // needs-review
    'workbench.assign.cablePrestrain.hint':
      'Dimensionless initial strain ε0; negative = pretension (e.g. -0.002), blank = 0.', // needs-review
    'workbench.assign.cablePrestrain.invalid': 'Prestrain must be a finite dimensionless number; blank means 0.', // needs-review
    'workbench.assign.cablePrestrain.range':
      'Prestrain must be > -1: the unstressed length L0*(1+ε0) would be zero or negative.', // needs-review
    'workbench.assign.cablePrestrain.done': 'Set prestrain of {count} cables to {value}.', // needs-review
    'workbench.assign.disabled.frame': 'Select frame members (beams / columns / braces) first.', // needs-review
    'workbench.assign.disabled.frame-cable': 'Select frame or cable members first.', // needs-review
    'workbench.assign.disabled.surface': 'Select area members (slabs / walls) first.', // needs-review
    'workbench.assign.disabled.solid': 'Select solid members first.', // needs-review
    'workbench.assign.disabled.cable': 'Select cable members first (frames and cables are different objects).', // needs-review
    'workbench.assign.disabled.node': 'Select nodes first.', // needs-review
    'workbench.assign.disabled.node-coordinate': 'Select one node first.', // needs-review
    'workbench.assign.disabled.node-coordinate-single':
      'Only one node coordinate can be edited at a time: {count} nodes are selected; keep exactly one.', // needs-review
    'workbench.assign.disabled.node-coordinate-missing':
      'The selected node is not in the current geometry (deleted, or the document just changed); select it again.', // needs-review
    'workbench.assign.empty-selection': 'The current selection has no assignable object.', // needs-review
    'workbench.assign.unknown-kind': 'Unknown assignment object type.', // needs-review
    'workbench.assign.apply': 'Apply to selection', // needs-review
    'workbench.assign.lead': '{count} {kind} selected; this will {action}.', // needs-review
    'workbench.assign.selection-count': '{count} {kind} selected', // needs-review
    'workbench.assign.invalid': 'The input is incomplete or invalid; fix it first.', // needs-review
    'workbench.assign.submitting': 'Writing…', // needs-review
    'workbench.assign.failed': 'The server rejected this assignment without a readable reason.', // needs-review
    'workbench.assign.failed-with': 'Assignment failed: {message}', // needs-review
    'workbench.assign.reverse.surface.done': 'Reversed local axes of {count} areas.', // needs-review
    'workbench.assign.reverse.connection.done': 'Reversed connection direction of {count} frames/cables.', // needs-review
    'workbench.assign.reverse.failed': 'Reverse failed: {message}', // needs-review
    'workbench.assign.no-fetch': 'This host has no fetch; the document cannot be written.', // needs-review
    'workbench.assign.network-error': 'Write failed (network error): {message}', // needs-review
    'workbench.assign.http-error': 'Write failed (HTTP {status}) with no readable server reason.', // needs-review
    'workbench.assign.dialog-unavailable':
      'This host provides no dialog capability (api.openDialog missing); the assign dialog cannot open.', // needs-review
    'workbench.assign.dialog-failed': 'Cannot open the assign dialog: {message}', // needs-review

    // Node coordinates (P166)
    'workbench.assign.nodeCoordinates.title': 'Edit node coordinates', // needs-review
    'workbench.assign.nodeCoordinates.action': 'move one node by absolute coordinates', // needs-review
    'workbench.assign.nodeCoordinates.description':
      'Node #{id} selected (currently X {x} m · Y {y} m · Z {z} m); it will move by absolute coordinates.', // needs-review
    'workbench.assign.nodeCoordinates.axis.x': 'X coordinate', // needs-review
    'workbench.assign.nodeCoordinates.axis.y': 'Y coordinate', // needs-review
    'workbench.assign.nodeCoordinates.axis.z': 'Z coordinate', // needs-review
    'workbench.assign.nodeCoordinates.hint':
      'Units are metres (document SI). Moving one node moves every member endpoint, area corner, solid vertex, link / rigid-link endpoint and isolated node at that coordinate; node numbering is unchanged and no isolated node is added. One confirmation = one undo step.', // needs-review
    'workbench.assign.nodeCoordinates.invalid': 'X / Y / Z must be finite metre values (decimals allowed).', // needs-review
    'workbench.assign.nodeCoordinates.unchanged': 'Coordinates unchanged; nothing was written.', // needs-review
    'workbench.assign.nodeCoordinates.done':
      'Node #{id} moved to X {x} m · Y {y} m · Z {z} m (one undo step).', // needs-review
    'workbench.assign.nodeCoordinates.missing':
      'No editable node in the current selection (it may no longer be in the document).', // needs-review

    // Variable section (P166)
    'workbench.assign.taper.title': 'Assign variable section', // needs-review
    'workbench.assign.taper.action': 'assign i / j end sections and interpolation', // needs-review
    'workbench.assign.taper.i-section': 'End i section', // needs-review
    'workbench.assign.taper.j-section': 'End j section', // needs-review
    'workbench.assign.taper.kind': 'Interpolation', // needs-review
    'workbench.assign.taper.kind.linear': 'Linear', // needs-review
    'workbench.assign.taper.kind.stepped': 'Stepped (lower station)', // needs-review
    'workbench.assign.taper.segments': 'Segments per station interval', // needs-review
    'workbench.assign.taper.segments-unit': '{count} segments', // needs-review
    'workbench.assign.taper.segments-unit-label': 'segments/interval', // needs-review
    'workbench.assign.taper.segments-hint':
      'Integer {min}–{max} (subdivisions between two stations); default {default}.', // needs-review
    'workbench.assign.taper.clear': 'Clear variable section (back to constant sectionId)', // needs-review
    'workbench.assign.taper.hint':
      'The variable section is defined by stations at=0 (end i) and at=1 (end j); taper takes precedence over the member sectionId (the reference is kept but ignored, and the validator warns).', // needs-review
    'workbench.assign.taper.none':
      'This document has no frame sections; create one in the Define tab first.', // needs-review
    'workbench.assign.taper.invalid-section': 'Both i and j must select an existing frame section.', // needs-review
    'workbench.assign.taper.invalid-segments': 'Segments must be an integer {min}–{max}.', // needs-review
    'workbench.assign.taper.current-none': 'Current: constant section #{id}', // needs-review
    'workbench.assign.taper.current-taper':
      'Current: i #{i} → j #{j} · {kind} · {segments} segments/interval', // needs-review
    'workbench.assign.taper.done':
      'Assigned variable section on {count} frames (i #{i} → j #{j}, {kind}, {segments} segments/interval).', // needs-review
    'workbench.assign.taper.cleared':
      'Cleared the variable section on {count} frames (back to constant sectionId).', // needs-review

    // End releases
    'workbench.assign.releases.title': 'Assign end releases', // needs-review
    'workbench.assign.releases.action': 'assign releases at both ends', // needs-review
    'workbench.assign.releases.dof': 'DOF', // needs-review
    'workbench.assign.releases.end-i': 'End i', // needs-review
    'workbench.assign.releases.end-j': 'End j', // needs-review
    'workbench.assign.releases.hinge-both': 'Hinge both ends (rv + rw)', // needs-review
    'workbench.assign.releases.clear': 'Clear all releases', // needs-review
    'workbench.assign.releases.hint':
      'Checked = release that DOF at that end. Releasing the same translation / torsion at both ends creates a mechanism and is blocked before submission. One confirmation applies to every selected member and is one undo step.', // needs-review
    'workbench.assign.releases.mechanism':
      'Releasing {dof} at both ends creates a mechanism: release only one end, or use rv / rw (a standard hinge).', // needs-review
    'workbench.assign.releases.done': 'Assigned releases on {count} frames: {value}', // needs-review
    'workbench.assign.releases.cleared': 'cleared (fixed at both ends)', // needs-review
    'workbench.assign.releases.none': 'Fixed at both ends (no release)', // needs-review

    // Local axes (beta + end offsets)
    'workbench.assign.orientation.title': 'Assign local axes', // needs-review
    'workbench.assign.orientation.action': 'assign beta and end offsets', // needs-review
    'workbench.assign.orientation.beta': 'Beta (deg)', // needs-review
    'workbench.assign.orientation.end.i': 'End i', // needs-review
    'workbench.assign.orientation.end.j': 'End j', // needs-review
    'workbench.assign.orientation.hint':
      'Offsets are entered in local u / v / w (mm); on submit each member converts them to global offsets using its own local frame.', // needs-review
    'workbench.assign.orientation.mixed':
      'Multiple members selected: the dialog shows the first member values; confirming sets the same local values on all.', // needs-review
    'workbench.assign.orientation.done': 'Assigned beta / end offsets on {count} frames.', // needs-review

    // Segments
    'workbench.assign.segments.title': 'Assign segments', // needs-review
    'workbench.assign.segments.action': 'assign the number of segments', // needs-review
    'workbench.assign.segments.value': 'Segments', // needs-review
    'workbench.assign.segments.hint': 'Integer 1–64; 1 means no subdivision.', // needs-review
    'workbench.assign.segments.invalid': 'Segments must be an integer from {min} to {max}.', // needs-review
    'workbench.assign.segments.done': 'Assigned {value} segments on {count} frames.', // needs-review

    // Section
    'workbench.assign.frameSection.title': 'Assign frame section', // needs-review
    'workbench.assign.surfaceSection.title': 'Assign area section', // needs-review
    'workbench.assign.section.value': 'Section', // needs-review
    'workbench.assign.section.hint': 'Only sections usable by this member kind are listed (frame / area have separate id spaces).', // needs-review
    'workbench.assign.section.none': 'The document has no usable {kind}; create one in the Define tab first.', // needs-review
    'workbench.assign.section.invalid': 'Select a section.', // needs-review
    'workbench.assign.section.done': 'Assigned section #{id} to {count} members.', // needs-review
    'workbench.assign.section-option': '#{id} {name} {dimensions}', // needs-review

    // Material

    // Area behaviour
    'workbench.assign.surfaceBehavior.title': 'Assign area behaviour', // needs-review
    'workbench.assign.surfaceBehavior.value': 'Area behaviour', // needs-review
    'workbench.assign.surfaceBehavior.action': 'assign area behaviour (shell / plate / membrane / loads only)', // needs-review
    'workbench.assign.surfaceBehavior.done': 'Assigned area behaviour {behavior} to {count} areas.', // needs-review

    // Area thickness
    'workbench.assign.thickness.title': 'Assign area thickness', // needs-review
    'workbench.assign.thickness.action': 'assign the area-section thickness', // needs-review
    'workbench.assign.thickness.value': 'Thickness', // needs-review
    'workbench.assign.thickness.targets':
      'Covers {sections} area-section definitions ({surfaces} areas); {skipped} areas do not reference an area section and are skipped.', // needs-review
    'workbench.assign.thickness.none':
      'None of the selected areas has an editable area-section thickness (no section or a frame section); check the section in the Define tab.', // needs-review
    'workbench.assign.thickness.done': 'Set the thickness of {sections} area sections to {value} mm.', // needs-review
    'workbench.assign.thickness.history': 'Assign area thickness ({count} sections)', // needs-review

    // Supports
    'workbench.assign.joint.none': 'The selection has no nodes: select nodes first.', // needs-review
    'workbench.assign.support.invalid-mask': 'Invalid restraint combination (integer mask 0–63).', // needs-review
    'workbench.assign.support.preset.fixed': 'Fixed', // needs-review
    'workbench.assign.support.preset.pinned': 'Pinned', // needs-review
    'workbench.assign.support.preset.roller': 'Roller', // needs-review
    'workbench.assign.support.preset.custom': 'Custom', // needs-review
    'workbench.assign.jointCsys.title': 'Assign joint local axes', // needs-review
    'workbench.assign.jointCsys.action': 'assign joint local axes', // needs-review
    'workbench.assign.jointCsys.clear': 'Clear local axes (follow global)', // needs-review
    'workbench.assign.jointCsys.done': 'Assigned local axes on {count} joints.', // needs-review
    'workbench.assign.jointCsys.history': 'Assign joint local axes ({count})', // needs-review
    'workbench.assign.jointSupport.title': 'Assign joint supports', // needs-review
    'workbench.assign.jointSupport.action': 'assign joint support restraints', // needs-review
    'workbench.assign.jointSupport.preset': 'Preset', // needs-review
    'workbench.assign.jointSupport.clear': 'Clear support (free joint)', // needs-review
    'workbench.assign.jointSupport.done': 'Assigned supports on {count} joints.', // needs-review
    'workbench.assign.jointSupport.history': 'Assign joint supports ({count})', // needs-review
    'workbench.assign.support.spring-note':
      'Springs ({dofs}) are edited in "Joint springs"; this dialog only changes the preset / fixed DOFs.', // needs-review
    'workbench.assign.support.spring-conflict':
      'DOF {dofs} already has a spring in "Joint springs" and cannot be fixed here: clear the spring first, or uncheck it.', // needs-review

    // Joint springs (a separate assign command from supports)
    'workbench.assign.jointSpring.title': 'Assign joint springs', // needs-review
    'workbench.assign.jointSpring.action': 'assign joint spring stiffness', // needs-review
    'workbench.assign.jointSpring.hint':
      '0 or blank = no spring; translation N/m, rotation N·m/rad. Clearing every spring removes a support that only had springs (the node becomes free).', // needs-review
    'workbench.assign.jointSpring.mixed':
      'Selected joints have different spring stiffness; confirming unifies them to the values below.', // needs-review
    'workbench.assign.jointSpring.fixed-note':
      'The node is fixed in {dofs}: no spring can be added there; release it in "Supports" first.', // needs-review
    'workbench.assign.jointSpring.conflict':
      'DOF {dofs} is fixed in "Supports"; a spring cannot be added there: release it first, or set that stiffness to 0.', // needs-review
    'workbench.assign.jointSpring.invalid':
      'Spring stiffness must be six finite non-negative numbers (0 / blank = none).', // needs-review
    'workbench.assign.jointSpring.noop': 'This joint has no springs; nothing to clear.', // needs-review
    'workbench.assign.jointSpring.done': 'Updated springs on {count} joints.', // needs-review
    'workbench.assign.jointSpring.history': 'Assign joint springs ({count})', // needs-review
    'workbench.assign.jointMass.title': 'Assign joint added mass', // needs-review
    'workbench.assign.jointMass.action': 'assign joint added mass (kg / kg·m²)', // needs-review
    'workbench.assign.jointMass.hint':
      'Blank / 0 = leave that component unset; all six zero clears the property. First three are translational mass in kg, last three rotational inertia in kg·m²; applies to every modal / time-history / response-spectrum case.', // needs-review
    'workbench.assign.jointMass.mixed': 'Selected joints have different added masses; confirming unifies them to the values below.', // needs-review
    'workbench.assign.jointMass.invalid': 'Mass / rotational inertia must be six finite non-negative numbers (0 / blank = 0).', // needs-review
    'workbench.assign.jointMass.noop': 'This joint has no added mass; nothing to clear.', // needs-review
    'workbench.assign.jointMass.done': 'Updated added mass on {count} joints.', // needs-review
    'workbench.assign.jointMass.history': 'Assign joint added mass ({count})', // needs-review

    // Solid analysis note (read-only)
    'workbench.assign.solid.title': 'Solid element / analysis note', // needs-review
    'workbench.assign.solid.headline': 'The solid element type is decided by the analysis path and cannot be assigned here.', // needs-review
    'workbench.assign.solid.hint.none': 'No solid is selected.', // needs-review
    'workbench.assign.solid.hint.body': '{count} solids selected: {types}', // needs-review
    'workbench.assign.solid.hint.analysis':
      'hex8 / tet4 follow the vertex count; geometric nonlinearity uses hex8-tl, material nonlinearity uses hex8-j2. Change the load case to change the element type.', // needs-review

    // Read-only properties guidance (editing moved to Assign)
    'workbench.properties.goto-assign': 'Edit in Assign', // needs-review
    'workbench.properties.goto-assign-hint':
      'The properties panel is read-only. Select objects and edit sections, materials, end releases, local axes, segments, area behaviour and supports in the Assign tab.', // needs-review
    'workbench.properties.goto-assign-unavailable':
      'This host has no ribbon, so the Assign tab cannot be activated.', // needs-review
    'workbench.properties.releases': 'End releases', // needs-review
    'workbench.properties.releases.none': 'Fixed at both ends (no release)', // needs-review
    'workbench.properties.releases.value': 'i: {i}; j: {j}', // needs-review
    'workbench.properties.axes': 'Local axes', // needs-review
    'workbench.properties.axes.none': 'Follow global', // needs-review

    "workbench.auto.f990b42c32": "Joint #{p0}",
    "workbench.auto.4cbd4d998a": "Rigid link: this host provides no write entry (missing source.saveRigidLink).",
    "workbench.auto.62da9a3502": "Confirm the host is upgraded with /api/struct/rigid-links.",
    "workbench.auto.6fe6b556db": "Cannot open the rigid link window: {p0}",
    "workbench.auto.f7daa3df82": "The document has fewer than 2 anchors usable as rigid-link endpoints: create members / solids (or a Link) first;",
    "workbench.auto.32226437c7": "both ends of a rigid link must land on existing joints.",
    "workbench.auto.01cc022859": "Edit rigid link #{p0}",
    "workbench.auto.723f312783": "New rigid link",
    "workbench.auto.b91824502c": "The rigid link has not been saved. Close anyway?",
    "workbench.auto.89815dec0d": "Unsaved rigid link",
    "workbench.auto.d57c42ec45": "Closing discards this edit; already saved links are unaffected.",
    "workbench.auto.42b87380f4": "Discard edit",
    "workbench.auto.71d0eaf8bd": "Both ends select the same node: a self-connection u = u has no effect. A shared node is already rigidly connected, so no rigid link is needed.",
    "workbench.auto.2e16bd7d97": "One end is a solid but explicitly binds rotational DOFs: solids have no rotational stiffness, so this **does not transfer bending moments** and remains equivalent to a pinned joint.",
    "workbench.auto.eb6d5d3e4d": "Change it to “Translation only (3)” or “Automatic”.",
    "workbench.auto.69489629a1": "A solid–frame rigid link **can constrain translations only** and does not transfer bending moments (solids have no rotational stiffness).",
    "workbench.auto.f96560baa6": "When the design assumes a rigid connection, transferring moments requires a multi-point kinematic MPC (θ = (u_a − u_b)/h).",
    "workbench.auto.9326c33ca7": "Unsaved",
    "workbench.auto.2884b41fca": "Save failed, but the server gave no reason.",
    "workbench.auto.df11335a48": "Rigid link saved",
    "workbench.auto.645697c3a9": "The rigid link editor is unavailable: this host has no dialog capability.",
    "workbench.auto.db1991f5a7": "Delete rigid link",
    "workbench.auto.4ea3ed8d66": "You can undo this.",
    "workbench.auto.8b640daf84": "Remove",
    "workbench.auto.b2198a2cff": "Deleting a rigid link requires a host write entry (missing source.saveRigidLink); confirm the host is upgraded.",
    "workbench.auto.0f5723204e": "Delete failed: the server gave no reason.",
    "workbench.auto.8cac165fa6": "Failed to delete the rigid link: {p0}",
    "workbench.auto.a34c8f772a": "Fixed",
    "workbench.auto.b8e6ea4bee": "Effective stiffness ke",
    "workbench.auto.2f89629cc0": "Effective damping ce",
    "workbench.auto.04e235f602": "Nonlinear",
    "workbench.auto.a7533559db": "Nonlinear stiffness k",
    "workbench.auto.a0e4c9ad31": "Damping coefficient C",
    "workbench.auto.f3402e9540": "Velocity exponent α",
    "workbench.auto.6d20ae26c3": "Force–displacement curve (one line: displacement, force)",
    "workbench.auto.0b307875b1": "Hysteresis model",
    "workbench.auto.b34587c2b6": "Initial gap",
    "workbench.auto.7138750671": "Yield strength Fy",
    "workbench.auto.5da9faff6b": "Post-yield stiffness ratio α",
    "workbench.auto.8b4cc6bb4c": "Yield exponent n",
    "workbench.auto.ad07a13eb6": "Stiffness degradation",
    "workbench.auto.5e5249d61f": "Strength degradation",
    "workbench.auto.0bc71d9fb8": "Friction pendulum radius R",
    "workbench.auto.8c6d46c09f": "Slow friction coefficient μ_slow",
    "workbench.auto.1698af168b": "Fast friction coefficient μ_fast",
    "workbench.auto.9512c43f39": "Rate parameter",
    "workbench.auto.b251af1578": "Uplift",
    "workbench.auto.25891f5779": "Uplift gap",
    "workbench.auto.80b426fa99": "Tension stiffness",
    "workbench.auto.4999ff9fc6": "Tension yield strength",
    "workbench.auto.637afef354": "Line {p0} must contain exactly 2 numbers: displacement, force.",
    "workbench.auto.67622217b8": "Displacement / force on line {p0} must be finite numbers.",
    "workbench.auto.1d5c69c05a": "Displacement {p1} on line {p0} must be strictly greater than the previous point {p2}.",
    "workbench.auto.6ccd3ea3de": "The 6×6 matrix must contain exactly 36 numbers (row-major); got {p0}.",
    "workbench.auto.5a3a3d4c38": "Every element of the 6×6 matrix must be a finite number.",
    "workbench.auto.a27dfb256d": "The 6×6 matrix must be symmetric: entry ({p0},{p1}) {p2} ≠ entry ({p3},{p4}) {p5}.",
    "workbench.auto.d99cf1c8d7": "Link property copy",
    "workbench.auto.11ed043c6f": "{p0} copy",
    "workbench.auto.0a1c13e628": "The Link property name cannot be empty.",
    "workbench.auto.8eb520f45f": "Link property name “{p0}” already exists; choose another name.",
    "workbench.auto.786b543498": "The Link property type must be one of {p0}.",
    "workbench.auto.7793fbcb59": "{p0} must be {p1} finite numbers.",
    "workbench.auto.a14f37d302": "{p0}: {p1} is required and must be a non-negative finite number (effective stiffness for linear analysis).",
    "workbench.auto.1ce6d384c3": "{p0}: {p1} must be a non-negative finite number.",
    "workbench.auto.3a4d8d7fca": "{p0}: {p1} must be one of {p2}.",
    "workbench.auto.467f496d55": "{p0}: {p1} must be a finite number.",
    "workbench.auto.68a47d7f45": "{p0} is missing {p1}: {p2}",
    "workbench.auto.1cb344e70b": "The {p0} type requires a nonlinear stiffness.",
    "workbench.auto.d8f6ae5a61": "The {p0} type requires an initial gap opening.",
    "workbench.auto.30ae74b3f9": "The viscous damper requires a damping coefficient.",
    "workbench.auto.eb94fe089e": "The plastic-Wen type requires yield strength.",
    "workbench.auto.552911966b": "The {p0} type requires a friction pendulum radius.",
    "workbench.auto.406f15541b": "{p0} is missing friction coefficients: enter at least one of the slow/fast coefficients.",
    "workbench.auto.9dbaf8d2a0": "{p0} is missing a curve: the {p1} type requires a force–displacement curve with at least 2 points.",
    "workbench.auto.37f779d083": "The curve for {p0} has only {p1} points; at least 2 are required.",
    "workbench.auto.18f4415f47": "Except for {p0}, a link property needs at least one enabled DOF.",
    "workbench.auto.afd4726529": "The {p0} type requires a 6×6 symmetric stiffness matrix (36 numbers).",
    "workbench.auto.7e491b555c": "{p0} must be a JSON object.",
    "workbench.auto.2994333898": "{p0} is not valid JSON: {p1}",
    "workbench.auto.acd5d21088": "All six effective stiffness values for the {p0} type are 0 (and no DOF is fixed): provide a non-zero stiffness for at least one direction.",
    "workbench.auto.3db0165321": "Curve: {p0} points",
    "workbench.auto.d7ca22ec9a": "Direction {p0}",
    "workbench.auto.cef8acc011": "{p0} frequencies ({p1} Hz)",
    "workbench.auto.4aa98c27b5": "Property #{p0} (not in document)",
    "workbench.auto.16a029b2eb": "One line per entry: `displacement, force`; displacement must be strictly increasing (m / rad, N / N·m).",
    "workbench.auto.27a203cc43": "Table {p0} points",
    "workbench.auto.0fc91fce52": "The time function a must be a finite number.",
    "workbench.auto.608dd90ebd": "The time function b must be a finite number.",
    "workbench.auto.ed5b050cfb": "Time-function curve preview",
    "workbench.auto.136cebc3ef": "Unapplied changes",
    "workbench.auto.84996bcbfb": "Continuing discards the edits in the current form.",
    "workbench.auto.8968277972": "Discard changes",
    "workbench.auto.89dfaf8441": "Delete time function",
    "workbench.auto.c0717af248": "The server rejects deletion when a time-history load references it and reports where. Undo is available.",
    "workbench.auto.a44a23939a": "{p0} · {p1} points",
    "workbench.auto.6bbff89e66": " · referenced by {p0} cases",
    "workbench.auto.3ce117d52b": "The Load combination has unsaved changes. Close anyway?",
    "workbench.auto.389bb91670": "Choose…",
    "workbench.auto.7cebe62e54": "(empty)",
    "workbench.auto.5fa595a313": "(it would be applied twice); clear the old definition first.",
    "workbench.auto.22345c8d20": "Clear legacy stage parameters",
    "workbench.auto.a0b7bbec57": "After clearing, the case stage parameters refill from the new structure; this can be undone.",
    "workbench.auto.8ac284da9f": "Clear",
    "workbench.auto.d75947812f": "{p0} points)",
    "workbench.auto.99d0951425": "#{p0} ({p1} members)",
    "workbench.auto.14f0bfcbc1": "Delete the results of case “{p0}”?",
    "workbench.auto.9747d8f25e": "Results are stale: solve again to update the status",
    "workbench.auto.cacfcc3f7f": "Not solved",
    "workbench.auto.8140b7eeac": "Results are stale; solve again",
    "workbench.auto.3e33bd5e93": "No completed case or combination in the results (incomplete / unrun cases are in the “Case tree” panel on the right)",
    "workbench.auto.36448f67e8": "This host has no dialog capability (api.openDialogShell / api.openDialog):",
    "workbench.auto.8885e0db3a": "forward the platform dialog capability on the client plugin facade.",
    "workbench.auto.7cb7061768": "Panel {p0} lacks a render function, so nothing can be rendered.",
    "workbench.auto.12370f2198": "This shell does not support regions (context.region missing); the panel-declared region “{p0}” is unavailable.",
    "workbench.auto.f3cbd6bc0d": "Failed to mount region “{p0}”: {p1}",
    "workbench.auto.4c524fe511": "Panel render failed: {p0}",
    "workbench.auto.5604fbb916": "This host has no dialog capability (api.openDialogShell / api.openDialog): the section analysis window cannot open.",
    "workbench.auto.5cd1863c37": "The section analysis dialog is missing its body host (handle.body): the host implementation is incomplete.",
    "workbench.auto.11b9a8bdb0": "Changes are not applied. Close anyway?",
    "workbench.auto.6e4681b688": "Closing discards this edit; already saved content is unaffected.",
    "workbench.auto.668fee0e66": "Discard",
    "workbench.auto.a3e991ac10": "New",
    "workbench.auto.619301080a": "Copy",
    "workbench.auto.56ecb50370": "Unapplied",
    "workbench.auto.f5777f8f08": "No definitions yet. Click “New” to create one.",
    "workbench.auto.a6c90176ee": "Material definition: the structural workbench data source has no definition-editing capability (missing definitions / saveMaterial).",
    "workbench.auto.bb5dd0f028": "Confirm the host is upgraded with /api/struct/definitions and that api.structWorkbench exposes the definition command client.",
    "workbench.auto.6f9099f7e0": "Define material",
    "workbench.auto.c4da5b3b9d": "Material",
    "workbench.auto.1c512ee64a": "+ New",
    "workbench.auto.4f12bad981": "e.g. C30 / Q355",
    "workbench.auto.d025ce1103": "e.g. C30 / Q355 / HRB400",
    "workbench.auto.7691da423e": "Leave empty to let the code-check plugin look up by grade / material kind; a value overrides the design strength explicitly.",
    "workbench.auto.a199dc9806": "Import from library…",
    "workbench.auto.78b18085cc": "Physical properties (drive analysis)",
    "workbench.auto.c7fb8a4476": "Elastic modulus E",
    "workbench.auto.b829dd608c": "Poisson's ratio ν",
    "workbench.auto.aaf5c02777": "Density ρ",
    "workbench.auto.749c912e17": "Thermal expansion coefficient α",
    "workbench.auto.a0fb3bf014": "Temperature loads use this α by default (1/°C). Leave empty if the material does not participate in thermal actions.",
    "workbench.auto.35c0e02ec5": "Design strengths (shown by material kind; optional)",
    "workbench.auto.399c297a0c": "Design strengths are used only by code checks; elastic analysis does not read them. When empty, the code-check plugin looks up by grade.",
    "workbench.auto.39eabc09a8": "Name",
    "workbench.auto.c30e3dcff0": "Kind",
    "workbench.auto.43d3bb2fea": "Grade",
    "workbench.auto.7857db6eb9": "Standard grade (C30 / Q355 / HRB400). Design codes look up design strength from it; when empty, checks use the default for the material kind.",
    "workbench.auto.819aa95c75": "Changes are not applied yet. Discard them?",
    "workbench.auto.9c934c6f90": "New definition: it can only be referenced by sections after saving.",
    "workbench.auto.682f534c3b": "Referenced by {p0} sections / members.",
    "workbench.auto.727f9f2852": "Saved material {p0} (Ctrl+Z to undo)",
    "workbench.auto.312b1d1eac": "Delete material “{p0}”?",
    "workbench.auto.d199fd3189": "Delete material",
    "workbench.auto.5b2c3df24b": "The server rejects deletion while sections reference it and reports where; undo is available.",
    "workbench.auto.14a763979b": "Delete failed, but the server gave no reason.",
    "workbench.auto.c38b5f7869": "Deleted material {p0} (Ctrl+Z to undo)",
    "workbench.auto.745c005480": "This host does not provide the library API (missing libraries / importDefinition); import from a library is unavailable.",
    "workbench.auto.56d7246b91": "Failed to read the library list.",
    "workbench.auto.d21ffdcb6e": "This profile has no usable material library plugin (such as @building-in-one/bio-plugin-library-cn),",
    "workbench.auto.28b79cd3dd": "so “Import from library” has no entries.",
    "workbench.auto.ecc0279e06": "Import",
    "workbench.auto.01a36a9db7": "Import failed, but the server gave no reason.",
    "workbench.auto.bf0272b3d6": "Imported material #{p0} from the library (Ctrl+Z to undo)",
    "workbench.auto.0efda1de53": "Reading definitions…",
    "workbench.auto.1552353b21": "Failed to read definitions: {p0}",
    "workbench.auto.60e080c239": "Confirm you ran pnpm run build and restarted the demo server.",
    "workbench.auto.e5ff66ebd1": "Section definition: the structural workbench data source has no definition-editing capability (missing definitions / saveSection).",
    "workbench.auto.6aecd49979": "e.g. Solid A",
    "workbench.auto.3add02018f": "e.g. Main cable φ50",
    "workbench.auto.8d507e19f3": "e.g. Slab 120",
    "workbench.auto.7ff4107151": "e.g. KL-1 300×600",
    "workbench.auto.7253bb6d22": "Template",
    "workbench.auto.dca101113c": "The template determines the part composition. A uniform template has one part; SRC / CFST are fixed composites and parts cannot be added or removed.",
    "workbench.auto.5121b511eb": "Thickness t",
    "workbench.auto.19a3c72ce1": "Shells use thickness only: membrane stiffness E·t and bending stiffness E·t³/(12(1−ν²)). Select the material in the part below.",
    "workbench.auto.229bee535e": "Prestrain εx",
    "workbench.auto.6da7069d21": "In-plane stress-free strain (dimensionless); **negative = pretension**; empty = 0. Applies only to “Tension membrane (tension only)”.",
    "workbench.auto.bf15629300": "For equal biaxial pretension εx = εy = −ε the unit-width pretension is N₀ = E·t·ε/(1−ν).",
    "workbench.auto.44a25a2dd3": "Prestrain εy",
    "workbench.auto.70d06d6d0b": "Same as εx: dimensionless stress-free strain, negative = pretension; empty = 0.",
    "workbench.auto.a9188b302b": "Area A",
    "workbench.auto.ebd336118b": "Cables carry axial force only; A is the only geometric quantity (no I / J). Storage remains in m².",
    "workbench.auto.855b1c4cb1": "In v8 a section consists of parts: each part references its own material, and members reference only the section (no member-level material).",
    "workbench.auto.9335dea26e": "Property preview (parts transformed section)",
    "workbench.auto.3986c57905": "Composite metadata",
    "workbench.auto.296a8ae457": "Composite type",
    "workbench.auto.2388e350d8": "The type is determined by the template: SRC steel-reinforced concrete / CFST circular or rectangular concrete-filled tube. No code checks are performed at this stage.",
    "workbench.auto.50edbaeb9a": "Reference material",
    "workbench.auto.91f43937d7": "The transformed section uses its E as the reference; empty = use the concrete part's material.",
    "workbench.auto.790118865d": "Code",
    "workbench.auto.0b566b965f": "Saved as an annotation only (e.g. GB 50936 / JGJ 138); no code checks use it at this stage; may be empty.",
    "workbench.auto.75cb320f24": "Confinement",
    "workbench.auto.2c576517f2": "Text only (e.g. circular tube confinement / rectangular tube confinement); may be empty; no code checks at this stage.",
    "workbench.auto.53ed85160d": "Slip",
    "workbench.auto.6f9054f47a": "Text only (e.g. full composite / slip); may be empty; no code checks at this stage.",
    "workbench.auto.624e9175ed": "Parts (geometry + material)",
    "workbench.auto.894b06fa08": "Input units: m; dimensions in the preview are labelled in mm.",
    "workbench.auto.83ae186a4b": "Properties",
    "workbench.auto.3b59a7d9eb": "Surface {p0}",
    "workbench.auto.f0381791dd": "Select a material…",
    "workbench.auto.b20b046f79": "Missing (#{p0})",
    "workbench.auto.776870d12e": "Total {p0} bars ({p1} layers × {p2} per layer); positions are generated automatically.",
    "workbench.auto.07ea27ff23": "Enter layers / bars per layer / diameter / cover to generate rebar positions automatically.",
    "workbench.auto.9da08b9aff": "A solid section references material only: E / ν / density all come from that material; there is no A/Iv/Iw.",
    "workbench.auto.def9e672e8": "The cable's E / density all come from this material; the section itself has only area A (no I / J).",
    "workbench.auto.03c4fbe3d5": "The parts of a surface section use this material; members no longer select material separately.",
    "workbench.auto.a9eb96ce8b": "The role is inferred from the material kind ({p0}).",
    "workbench.auto.0fc9fafe42": "This part's role is {p0} ({p1}); only compatible materials are listed.",
    "workbench.auto.68ccdc3c21": "Bottom flange matches top flange (linked)",
    "workbench.auto.d0a359986d": "Flange link",
    "workbench.auto.90279d0e11": "When checked, the bottom flange width / thickness automatically equals the top flange; uncheck to enter them separately (v10 web clear height = h − top flange thickness − bottom flange thickness).",
    "workbench.auto.654a69c5e9": "Cover is measured from the concrete edge to the outermost rebar surface; layers × bars per layer are laid out automatically on an inset rectangular grid.",
    "workbench.auto.8175dbc585": "Layers ≥ 2 (top and bottom rows); “− / +” removes / adds a layer, and positions are recomputed automatically.",
    "workbench.auto.3d67031ef2": "Bars per layer; layers × bars per layer = total bars (positions.length = barCount).",
    "workbench.auto.4c9e29c6a0": "Longitudinal bar diameter; section area and second moment are accumulated from each rebar's circle.",
    "workbench.auto.e4d7f11ae3": "Offset y",
    "workbench.auto.b2966e5e66": "Horizontal offset of the steel centroid from the concrete centroid (m, may be positive or negative); 0 = coincident centroids.",
    "workbench.auto.b4f816a945": "Offset z",
    "workbench.auto.bbed694d4b": "Vertical offset of the steel centroid from the concrete centroid (m, may be positive or negative); 0 = coincident centroids.",
    "workbench.auto.dc63f37908": "No material is available for role={p0}; create one first under “Define → Materials” (the kind must match).",
    "workbench.auto.b02244fe6a": "Solid sections",
    "workbench.auto.1947fc51cc": "Cable section (material + area)",
    "workbench.auto.a27696b729": "Surface section (thickness only)",
    "workbench.auto.448d4e80d5": "Parameters are incomplete; section properties cannot be computed.",
    "workbench.auto.cb00f20387": "New definition: it can only be referenced by members after saving.",
    "workbench.auto.2d9b7fe933": "Referenced by {p0} members.",
    "workbench.auto.143cea39d5": "Default (the concrete part's material)",
    "workbench.auto.a9bc5b5dcd": "The dialog is closed",
    "workbench.auto.e6d32643a8": "Unknown reason",
    "workbench.auto.ceb8dba036": "A solid section references material only; bridge saveSolidSection in the host before saving.",
    "workbench.auto.e174713527": "Saved, but reading definitions failed: {p0}",
    "workbench.auto.9ea325a399": "Saved section {p0} (Ctrl+Z to undo)",
    "workbench.auto.a1260caeac": "Delete section “{p0}”?",
    "workbench.auto.73651d3ab0": "Delete section",
    "workbench.auto.bfa808c6cc": "The server rejects deletion while members reference it and reports where; undo is available.",
    "workbench.auto.f658d7ac63": "Deleted, but reading definitions failed: {p0}",
    "workbench.auto.a9e18759a0": "Deleted section {p0} (Ctrl+Z to undo)",
    "workbench.auto.8e9a49caad": "This section category does not support library import.",
    "workbench.auto.41902b7efe": "This profile has no usable section library plugin (such as @building-in-one/bio-plugin-library-cn),",
    "workbench.auto.68fa7f1921": "Imported, but reading definitions failed: {p0}",
    "workbench.auto.ce9cacf740": "Imported section #{p0} from the library (Ctrl+Z to undo)",
    "workbench.auto.5fcc2a3cb9": "New material copy",
    "workbench.auto.890002e9bb": "{p0} copy",
    "workbench.auto.0d57561b62": "The material name cannot be empty.",
    "workbench.auto.17c6cb1e68": "Material name “{p0}” already exists; choose another name.",
    "workbench.auto.af0593d450": "The material kind must be one of {p0}.",
    "workbench.auto.a70bc74685": "A grade can only be given together with a material kind.",
    "workbench.auto.d279f989ce": "Elastic modulus E is required (GPa, must be positive).",
    "workbench.auto.b5002c2e4a": "Elastic modulus E must be positive (GPa); current value {p0}.",
    "workbench.auto.ef1e0fdab1": "Poisson's ratio ν is required (a finite number in (−1, 0.5)).",
    "workbench.auto.a6994cc168": "Poisson's ratio ν must be between (−1, 0.5); current value {p0}.",
    "workbench.auto.d6b5f5f4aa": "Density ρ is required (kN/m³, non-negative; 0 = massless / no self-weight).",
    "workbench.auto.8dca83748d": "Density ρ must be a non-negative number (kN/m³); current value {p0}.",
    "workbench.auto.f86fbae235": "Thermal expansion coefficient α must be a finite non-negative number (1/°C); current value {p0}.",
    "workbench.auto.863296192d": "{p0} must be a finite non-negative number (MPa); current value {p1}.",
    "workbench.auto.e37a9699c5": "New section copy",
    "workbench.auto.257a9cbfb4": "The section name cannot be empty.",
    "workbench.auto.d1cc44bb33": "Section name “{p0}” already exists; choose another name.",
    "workbench.auto.8b91b4d30f": "A solid section must select a material (the solid's E / ν / density all come from it).",
    "workbench.auto.8abc8cf49a": "Material #{p0} does not exist; select another one.",
    "workbench.auto.756566ad23": "A cable section must select a material (E / density all come from the material reference; a cable has no independent constitutive parameters).",
    "workbench.auto.5113b42e80": "Cable section area is required (mm², must be positive).",
    "workbench.auto.13d8ccc6bb": "Cable section area must be positive (mm²); current value {p0}.",
    "workbench.auto.acefdbef72": "A surface section must select a material (both membrane stiffness E·t and bending stiffness E·t³ require E).",
    "workbench.auto.7a02fe6031": "Surface section thickness is required (mm, must be positive).",
    "workbench.auto.209e445475": "Surface section thickness must be positive (mm); current value {p0}.",
    "workbench.auto.6b010fad23": "Tension-membrane prestrain {p0} must be a finite number (dimensionless strain; negative = pretension).",
    "workbench.auto.564e5cc78e": "Tension-membrane prestrain {p0} must be > −1 (−1 corresponds to a zero-size stress-free configuration).",
    "workbench.auto.bcd1c9781f": "ε={p0} (negative = pretension)",
    "workbench.auto.2f6c46a7a3": "Prestrain ε",
    "workbench.auto.14c6b56b7a": "Custom contour (polygon) is not supported in v8: use a rectangle / circle / tube / H / T / channel / angle / Z / box template instead, or delete and recreate.",
    "workbench.auto.1ef709fac1": "Section template “{p0}” is not in the v8 template table; select one from the list.",
    "workbench.auto.f884e4131c": "Section shape “{p0}” has no v8 part representation and cannot be edited in this dialog.",
    "workbench.auto.de6c79767c": "Part {p0} ({p1}) must select a material.",
    "workbench.auto.d6ceeb4eb4": "Part {p0} has role {p1}; it may reference only ",
    "workbench.auto.5941f85686": "{p0} materials;",
    "workbench.auto.c69f2c857e": "The current material “{p0}” is {p1}.",
    "workbench.auto.8b934ffa2e": "{p0}: “{p1}” is required (m).",
    "workbench.auto.93f979bf89": "{p0}: “{p1}” must be positive (m); current value {p2}.",
    "workbench.auto.f9f7f45cc5": "Parts are incomplete.",
    "workbench.auto.d329d35006": "{p0} requires a rectangular concrete part (role=concrete).",
    "workbench.auto.70a0b40cf4": "{p0} requires an H steel part (role=steel).",
    "workbench.auto.165036d6b4": "{p0} requires a circular / rectangular tube steel part (role=tube).",
    "workbench.auto.251588b5e1": "{p0} requires a core concrete part (role=concrete).",
    "workbench.auto.19d8ae4d88": "The offset steel section extends beyond the concrete section: flange half-width {p0}",
    "workbench.auto.2669bc49a9": " + |offset y| {p0} must be ≤ concrete half-width {p1}",
    "workbench.auto.b65260a85d": "(concrete width {p0}). Reduce the offset or increase the concrete width.",
    "workbench.auto.220c7959b9": "The offset steel section extends beyond the concrete section: steel half-height {p0}",
    "workbench.auto.4d928ca305": " + |offset z| {p0} must be ≤ concrete half-height {p1}",
    "workbench.auto.a25a460866": "(concrete height {p0}). Reduce the offset or increase the concrete height.",
    "workbench.auto.4c0e2249b1": "An SRC section needs at least top and bottom rebar layers (currently {p0} layers); layers determine the two rows.",
    "workbench.auto.54d10dbc27": "Rebar position [{p0}, {p1}] m is outside the concrete section",
    "workbench.auto.bbdcb23910": "(width {p0} × height {p1});",
    "workbench.auto.a12ae426d4": "reduce the bar count, enlarge the section, or reduce the cover.",
    "workbench.auto.67298c7a47": "Core concrete diameter Φ{p0} exceeds the steel tube inner diameter ",
    "workbench.auto.671b3c46aa": "Φ{p0} (outer diameter {p1} − 2×wall thickness {p2});",
    "workbench.auto.04e159de52": "reduce the core diameter or enlarge the steel tube.",
    "workbench.auto.53989c5149": "Core concrete {p0}×{p1} exceeds the rectangular tube cavity ",
    "workbench.auto.36e9aaf76f": "(outer contour {p0}×{p1} − 2×wall thickness {p2});",
    "workbench.auto.15b6a740e3": "reduce the core size or enlarge the steel tube.",
    "workbench.auto.a2a99a9a99": "The steel tube / core concrete shapes of {p0} do not match:",
    "workbench.auto.1b89231275": "the tube is {p0} and the core is {p1}.",
    "workbench.auto.d1e3ee6b14": "Reference material “{p0}” is not in the material list; select another one, or leave empty (concrete is used as the reference material by default).",
    "workbench.auto.08b558abc3": "The circular tube wall thickness t={p0} must be less than outer diameter/2={p1} (otherwise the walls intersect).",
    "workbench.auto.5efaae32c1": "The rectangular tube wall thickness t must be less than min(outer width, outer height)/2 (otherwise the walls intersect).",
    "workbench.auto.dd45c17fe1": "The box wall thickness t must be less than min(width, height)/2 (otherwise the walls intersect).",
    "workbench.auto.937a643862": "The web clear height must be > 0 (h − top flange thickness − bottom flange thickness={p0}).",
    "workbench.auto.5acd00cb85": "The top flange width must not be less than the web thickness.",
    "workbench.auto.30efac0a6a": "The bottom flange width must not be less than the web thickness.",
    "workbench.auto.9d42dd520e": "The web clear height must be > 0 ({p0}={p1}).",
    "workbench.auto.d81f98cf27": "The flange width must not be less than the web thickness.",
    "workbench.auto.1e17863e9e": "The leg thickness cannot exceed either leg length.",
    "workbench.auto.44f979fc82": "The number of rebar layers must be a positive integer.",
    "workbench.auto.79b8cddf58": "The number of bars per layer must be a positive integer.",
    "workbench.auto.4b77b36769": "The rebar diameter must be a positive finite number (m).",
    "workbench.auto.eb1db59c6c": "The cover must be a positive finite number (m).",
    "workbench.auto.6d8fff790d": "The concrete width / height must be positive finite numbers (m).",
    "workbench.auto.9c70cb0f84": "Cover c={p0} mm + rebar radius {p1} mm ",
    "workbench.auto.761d4f6003": "exceeds the concrete half-width {p0} / half-height {p1} mm;",
    "workbench.auto.c09b973cf0": "reduce the cover / diameter or enlarge the section.",
    "workbench.auto.343995aa7b": "Transformed area A_eq",
    "workbench.auto.b1a09d6262": "Second moment Iv",
    "workbench.auto.e2be058d35": "Second moment Iw",
    "workbench.auto.4c20ae65c8": "Torsion constant J",
    "workbench.auto.e3a1257c96": "Axial stiffness EA",
    "workbench.auto.e75f28b55a": "Bending stiffness EIv",
    "workbench.auto.0ae32a9968": "Bending stiffness EIw",
    "workbench.auto.8fd60914c8": "Torsional stiffness GJ",
    "workbench.auto.48976d9e3b": "Shear area Asv",
    "workbench.auto.3d8592fb94": "Shear area Asw",
    "workbench.auto.d8d4c1a491": "Mass per unit length ρA",
    "workbench.defs.field.fc": "Axial compressive strength fc",
    "workbench.defs.field.ft": "Axial tensile strength ft",
    "workbench.defs.field.fcu": "Cube compressive strength fcu",
    "workbench.defs.field.fy": "Yield strength fy",
    "workbench.defs.field.fu": "Ultimate tensile strength fu",
    "workbench.defs.field.ft0": "Tensile strength parallel to grain ft0",
    "workbench.defs.field.fc0": "Compressive strength parallel to grain fc0",
    "workbench.defs.field.fm": "Bending strength fm",
    "workbench.defs.field.fv": "Shear strength parallel to grain fv",
    "workbench.defs.field.width-b": "Width b",
    "workbench.defs.field.height-h": "Height h",
    "workbench.defs.field.diameter-d": "Diameter d",
    "workbench.defs.field.outer-D": "Outer diameter D",
    "workbench.defs.field.thickness-t": "Wall thickness t",
    "workbench.defs.field.outer-width-B": "Outer width B",
    "workbench.defs.field.outer-height-H": "Outer height H",
    "workbench.defs.field.total-height-h": "Overall height h",
    "workbench.defs.field.top-flange-width-b": "Top flange width b",
    "workbench.defs.field.web-thickness-tw": "Web thickness tw",
    "workbench.defs.field.top-flange-thickness-tf": "Top flange thickness tf",
    "workbench.defs.field.bottom-flange-width-bb": "Bottom flange width bb",
    "workbench.defs.field.bottom-flange-thickness-tfb": "Bottom flange thickness tfb",
    "workbench.defs.field.box-width-b": "Outside width b",
    "workbench.defs.field.box-height-h": "Outside height h",
    "workbench.defs.field.flange-width-bf": "Flange width bf",
    "workbench.defs.field.flange-width-b": "Flange width b",
    "workbench.defs.field.leg-a": "Vertical leg length a",
    "workbench.defs.field.leg-b": "Horizontal leg length b",
    "workbench.defs.field.leg-thickness-t": "Leg thickness t",
    "workbench.defs.field.layers": "Layers",
    "workbench.defs.field.bar-count": "Bars per layer",
    "workbench.defs.field.bar-diameter-d": "Rebar diameter d",
    "workbench.defs.field.cover-c": "Cover c",
    "workbench.defs.template.rect": "Rectangle",
    "workbench.defs.template.circle": "Solid circle",
    "workbench.defs.template.circle-tube": "Circular tube",
    "workbench.defs.template.rect-tube": "Square tube",
    "workbench.defs.template.I": "H-section",
    "workbench.defs.template.box": "Box",
    "workbench.defs.template.tee": "Tee",
    "workbench.defs.template.channel": "Channel",
    "workbench.defs.template.angle": "Angle",
    "workbench.defs.template.zed": "Zed",
    "workbench.defs.template.rebar-layer": "Rebar layer",
    "workbench.defs.template.SRC": "SRC steel-reinforced concrete",
    "workbench.defs.template.CFST": "CFST circular tube concrete",
    "workbench.defs.template.CFST-RECT": "CFST rectangular tube concrete",
    "workbench.defs.template.surface-rect": "Rectangle (plate / shell)",
    "workbench.defs.template.surface-circle": "Circle (circular plate)",
    "workbench.defs.surface-auto-name": "Surface {value}",
    "workbench.auto.2375105f2f": "No member selected",
    "workbench.auto.9632d35b14": "Member #{p0} ({p1}, {p2} vertices)",
    "workbench.auto.211ee5dc5c": "Member #{p0} ({p1} {p2}, {p3})",
    "workbench.auto.3a50577d8b": "Select a load pattern: it determines which case this load group enters.",
    "workbench.auto.02a51ad0fe": "Load pattern #{p0} is not in the current document; select another one.",
    "workbench.auto.546844ae28": "Select a target member: the load must act on a member.",
    "workbench.auto.1fa99aee24": "Member #{p0} is not in the current document; select another one.",
    "workbench.auto.b790440d35": "Member #{p0} is a load-transfer-only surface (surface.behavior = 'none') and derives no elements;",
    "workbench.auto.4c56cec613": "temperature loads are element-level initial strains and cannot be applied to a load-transfer-only surface.",
    "workbench.auto.8cd5ab0a6a": "Member #{p0} is a tension membrane (surface.behavior = 'tension-membrane'):",
    "workbench.auto.77f9645a44": "tension membranes have no temperature input yet; use a shell / plate / membrane, or check “Ignore this load”.",
    "workbench.auto.9d24f13c03": "Member #{p0} is a pure plate (surface.behavior = 'plate'): pure plates have no membrane DOFs,",
    "workbench.auto.6e85eab5ef": "so in-plane initial strain has no element to act on; change it to a shell / membrane, or check “Ignore this load”.",
    "workbench.auto.ea159b1e7c": "Use the surface section's prestrainX / prestrainY for pretension; in-plane initial strain loads are not connected to tension membranes yet;",
    "workbench.auto.ab77150c65": "use section pretension instead, or check “Ignore this load”.",
    "workbench.auto.1fe71b9d99": "Surface loads can only be applied to surface members; member #{p0} is {p1}.",
    "workbench.auto.7bc6b99150": "Frame loads can only be applied to frame members; member #{p0} is {p1}.",
    "workbench.auto.74c3fc9cf8": "Temperature loads can only be applied to frame members, surface members or solids;",
    "workbench.auto.9e5bc61d22": "member #{p0} is {p1}. Shell / plate / membrane gradients act through the slab thickness (shell normal); solids support uniform heating only.",
    "workbench.auto.fef0886998": "Strain loads apply to frame members (scalar eps0) or shell / membrane surfaces (three in-plane components eps); member #{p0} is {p1}.",
    "workbench.auto.f3eab02362": "Select a frame / shell / membrane, or check “Ignore this load”.",
    "workbench.auto.e27ec7a104": "Prescribed joint displacement can only be applied to the ends of frame members; member #{p0} is {p1}.",
    "workbench.auto.607fb27d6c": "Rotational DOFs at shell / solid corners have different semantics from frame global rotations and cannot be mixed.",
    "workbench.auto.869ce7a8ca": "Nodal loads can only be applied to frame or surface members (anchored at member ends i / j); member #{p0} is {p1}.",
    "workbench.auto.f70c4e4da4": "Cannot find the target joint while editing an existing nodal load / prescribed displacement: the original entry no longer has a valid joint id.",
    "workbench.auto.4053934bfa": "Delete it and apply again, or refresh the load panel.",
    "workbench.auto.8d575410df": "Nodal loads / prescribed displacements are anchored at joints, and the joint must be a member end;",
    "workbench.auto.9f0e6b9d1b": "prescribed displacement additionally requires a frame member end (shell corners / solid vertices have different DOF semantics).",
    "workbench.auto.3c54c8a562": "Select a frame end, or delete this load.",
    "workbench.auto.6a2d93902d": "Solid #{p0} has a vertex count other than 4 / 8, so the face index range cannot be determined;",
    "workbench.auto.4d4a4d15fa": "complete the vertices in the properties panel first (4 → tet4 has 4 faces, 8 → hex8 has 6 faces).",
    "workbench.auto.d7a78bca62": "The face index must be an integer from 1–{p0} (this solid derives ",
    "workbench.auto.a741004d65": "{p0}, starting at 1);",
    "workbench.auto.9daefdc763": "the current input {p0} is invalid.",
    "workbench.auto.e6eef029d4": "The face pressure intensity must be a finite number (kN/m²; negative means inward normal):",
    "workbench.auto.c2aa3caa87": "the current input {p0} cannot be parsed.",
    "workbench.auto.db5321420c": "The face pressure intensity cannot be 0: this load would have no effect; enter a non-zero value.",
    "workbench.auto.793fa6f38d": "Uniform temperature rise dtUniform={p0} must be a finite number (K, may be negative).",
    "workbench.auto.823b4b3558": "Temperature gradient dtGradient={p0} must be a finite number (K, may be negative); empty means 0.",
    "workbench.auto.bdeabdf201": "Thermal expansion coefficient alpha={p0} must be a positive finite number (1/K);",
    "workbench.auto.4413ddc1d5": "the section material of member #{p0}",
    "workbench.auto.32f7cf2677": "({p0}) has no usable thermal expansion coefficient α (elastic.alpha);",
    "workbench.auto.0b2e87b131": "temperature loads require an explicit alpha (1/°C); otherwise the saved document cannot derive them.",
    "workbench.auto.bef8e8af18": "Enter alpha or add α in the material definition first.",
    "workbench.auto.7cc0b98b6b": "dtUniform and dtGradient are both 0: this temperature load produces no constrained strain;",
    "workbench.auto.3d273a2c58": "enter a non-zero temperature rise or gradient, or do not save.",
    "workbench.auto.a03cf2a785": "Solids support uniform heating only; temperature gradient dtGradient={p0} K would be rejected:",
    "workbench.auto.5eb8ec2aa3": "a 3D solid has no unique \"direction / section height\" to define a gradient. Set the gradient to 0 (or omit it) and keep only dtUniform.",
    "workbench.auto.ee726710ca": "Surface strain component {p0}={p1} must be a finite number (dimensionless).",
    "workbench.auto.2019f930a3": "Initial strain ε0={p0} must be a finite number (dimensionless).",
    "workbench.auto.5dac8ec437": "Displacement component {p0}={p1} must be a finite number (negative indicates direction).",
    "workbench.auto.ce9a85a21f": "All six displacement components are empty or zero: this load has no effect.",
    "workbench.auto.d56963d0b1": "Enter at least one non-zero component (translation m, rotation rad), or do not save.",
    "workbench.auto.bc060a7dbc": "The value must be a finite number (unit {p0}; negative indicates direction):",
    "workbench.auto.cb9d50f736": "Nodal load components cannot be 0: this load would have no effect; enter a non-zero value.",
    "workbench.auto.f7aabdb5c1": "Frame loads do not yet support local u (uniform axial load): the current kernel declares only transverse qv/qw (local v / w). Use local v / local w instead.",
    "workbench.auto.161e749c50": "Select a coordinate system and component direction.",
    "workbench.auto.7d87661ad2": "openLoadEditorDialog requires dialog capability (api.openDialogShell / api.openDialog): forward the platform dialog capability on the client plugin facade.",
    "workbench.auto.e7f32cdae9": "Load editor: the structural workbench data source has no load API (missing saveLoad).",
    "workbench.auto.9f8205eb26": "Confirm the host is upgraded with /api/struct/loads and that api.structWorkbench exposes the load command client.",
    "workbench.auto.d14fc9bfd5": "Cannot open the load editor window: {p0}",
    "workbench.auto.be77739ce3": "Load pattern…",
    "workbench.auto.064c623d55": "Type",
    "workbench.auto.07005677a2": "Components / coordinates",
    "workbench.auto.97b19b581b": "Component",
    "workbench.auto.ca26a8116a": "Nodal loads act directly on joints and have no location / end selection. Components are interpreted in the joint's local coordinate system",
    "workbench.auto.58aff0c820": "(if defined, otherwise global); gravity is always global. Isolated joints do not enter the analysis IR and cannot take nodal loads.",
    "workbench.auto.6cf272108d": "Face index",
    "workbench.auto.e07298b0c1": "Positive q follows the face **outward normal** (tension positive). Face indices start at 1: hex8 1–6 (ζ−/+, η−/+, ξ−/+),",
    "workbench.auto.da14873b31": "tet4 1–4 (opposite vertices 1–4); see ADR-0040 for the order.",
    "workbench.auto.40d8bc5e66": "Positive q follows the face outward normal (tension positive)",
    "workbench.auto.80ad2848c2": "Value",
    "workbench.auto.7ede5e90be": "Distribution form",
    "workbench.auto.2c92458f87": "Editing existing load: target joint #{p0}",
    "workbench.auto.ea5b6040b5": "Editing existing load: the target joint is missing (delete and reapply)",
    "workbench.auto.ed450f909e": "Editing existing load: target member #{p0} (no longer in the document)",
    "workbench.auto.675c542e4e": "Editing existing load: {p0}",
    "workbench.auto.927ab8a317": "→ this will split {p0} frames and apply a span point load",
    "workbench.auto.3c6fec6c49": "A tapered member cannot be split; change it to a uniform section first.",
    "workbench.auto.ed356c9237": "Already subdivided with segments={p0}; set segments back to 1 first.",
    "workbench.auto.178f084560": "(components not filled)",
    "workbench.auto.da3d29ba55": "Unnamed pattern",
    "workbench.auto.2ce232cca4": "The load pattern cannot be changed while editing an existing load: changing it is equivalent to deleting and creating again, which changes the undo granularity.",
    "workbench.auto.8bdacd65fa": "Solids support **uniform temperature change** Δt only: free strain ε0 = α·Δt·[1,1,1,0,0,0],",
    "workbench.auto.0d583d0e6f": "with no temperature gradient through the section height (explicitly rejected by the kernel). α defaults to the material's alphaT.",
    "workbench.auto.1d8e559875": "Edit",
    "workbench.auto.1f28b42eb8": "The current host bridge has no applySpanPointLoad: upgrade struct-workbench-bridge.js.",
    "workbench.auto.e6cc147b99": "The current host bridge has no applyLoad: upgrade struct-workbench-bridge.js.",
    "workbench.auto.ddd61f0f47": "Load updated (Ctrl+Z to undo)",
    "workbench.auto.3c438205bd": "openLoadPickerDialog requires dialog capability (api.openDialogShell / api.openDialog).",
    "workbench.auto.0afa7142d0": "Edit load: the structural workbench data source has no document API (missing document).",
    "workbench.auto.e74e3c7e6b": "Confirm the host is upgraded with /api/struct/loads.",
    "workbench.auto.813e159085": "Cannot open the load editor window: {p0}",
    "workbench.auto.dee10ddc29": "openPatternDialog requires dialog capability (api.openDialogShell / api.openDialog).",
    "workbench.auto.83f1cc84b6": "Load pattern: the data source has no pattern-editing API (missing savePattern); confirm the host is upgraded with /api/struct/patterns.",
    "workbench.auto.e8b4e25332": "{p0} (copy)",
    "workbench.auto.adb64475d8": "Define load pattern",
    "workbench.auto.bedd13b079": "The load pattern has unsaved changes. Close anyway?",
    "workbench.auto.d11722fe29": "Self-weight factor",
    "workbench.auto.618a03393d": "1 = apply self-weight from material density; 0 / empty = do not apply",
    "workbench.auto.e3ddb4e105": "Load patterns ({p0})",
    "workbench.auto.f31708a765": "No load patterns yet.",
    "workbench.auto.b53139e217": "{p0} · {p1} items",
    "workbench.auto.f5a9efbce5": "The current pattern has unsaved changes; creating a new one will discard them. Continue?",
    "workbench.auto.ab5b3a8a13": "The current pattern has unsaved changes; switching will discard them. Continue?",
    "workbench.auto.826f17d59e": "The pattern name cannot be empty.",
    "workbench.auto.613ef7e69a": "Pattern name “{p0}” already exists; choose another name.",
    "workbench.auto.d82ecdb448": "The self-weight factor must be a finite number ≥ 0; leave empty to apply no self-weight.",
    "workbench.auto.0f0946d9b5": "Saved load pattern “{p0}” (Ctrl+Z to undo)",
    "workbench.auto.a566105141": "Delete load pattern “{p0}”?",
    "workbench.auto.55cafc8aa2": "Delete load pattern",
    "workbench.auto.7a758a8667": "Undo is available; if a case references it, the server rejects deletion and reports where.",
    "workbench.auto.8fc55d4c15": "Deleted load pattern “{p0}” (Ctrl+Z to undo)",
    "workbench.auto.9d07c8b640": "The pattern being edited was deleted; you can still save it as a new one, or click “+ New”.",
    "workbench.auto.fe085c4591": "There are no objects to reference.",
    "workbench.auto.d4c06657e9": "The name cannot be empty.",
    "workbench.auto.16e44eae0b": "Select at least one {p0}.",
    "workbench.auto.9545d1812b": "Saved {p0} “{p1}” (Ctrl+Z to undo)",
    "workbench.auto.40cd6166b6": "Delete {p0} “{p1}”?",
    "workbench.auto.e483908db6": "Delete {p0}",
    "workbench.auto.ce5b82e67d": "Undo is available; if it is referenced, the server rejects deletion and reports where.",
    "workbench.auto.1cc68dd570": "Deleted {p0} “{p1}” (Ctrl+Z to undo)",
    "workbench.auto.8a54bb4b2a": "Load case: the data source has no case-editing API (missing saveCase); confirm the host is upgraded with /api/struct/load-cases.",
    "workbench.auto.357d454866": "Cannot open the load case window: {p0}",
    "workbench.auto.ed95abe63e": "New load case",
    "workbench.auto.c7a9ffc8ca": "Edit load case",
    "workbench.auto.915f95fd1c": "Referenced load patterns (factor defaults to 1)",
    "workbench.auto.790315bd36": "Load case",
    "workbench.auto.b5e9abf05e": "Combination: the data source has no combination-edit interface (saveCombination missing); make sure the host upgraded /api/struct/load-combinations.",
    "workbench.auto.5c880f9310": "Cannot open the load combination window: {p0}",
    "workbench.auto.11fc3cdcc2": "New load combination",
    "workbench.auto.ce686d26f8": "Edit load combination",
    "workbench.auto.acf551dcc4": "Unnamed case",
    "workbench.auto.c581574512": "Referenced load cases (partial factors required)",
    "workbench.auto.87fa650266": "Load combination",
    "workbench.auto.68fd9bda7c": "No load cases in the document yet: create a case first.",
    "workbench.loads.kind.prestress-disabled": "Prestress (no load mechanism yet)",
    "workbench.loads.kind.moving-disabled": "Moving load (no load mechanism yet)",
    "workbench.loads.axis.surface-global-z": "Z (vertical / normal)",
    "workbench.loads.axis.surface-local-w": "Local w (normal)",
    "workbench.loads.axis.line-local-v": "Local v (height, vertical bending)",
    "workbench.loads.axis.line-local-w": "Local w (width, lateral bending)",
    "workbench.loads.axis.line-global-z": "Global Z (vertical)",
    "workbench.loads.axis.nodal-fz": "fz (vertical force)",
    "workbench.defs.field.flange-thickness-tf": "Flange thickness tf",
    "workbench.defs.offset-invalid": "The offset must be finite numbers (m, may be positive or negative; empty = 0); current y={y}, z={z}.",
    "workbench.assign.kind.node": "joints",
    "workbench.assign.orientation.end.i-offset": "End i offset",
    "workbench.assign.orientation.end.j-offset": "End j offset",
    "workbench.loads.error.joint-endpoint": "Target joint #{id} is not a member end that can take {type}:",
    "workbench.loads.error.section-unspecified": "(unspecified)",
    "workbench.loads.error.section-no-material": "Section {section} has no resolvable material",
    "workbench.rigid-link.effective-mask": "Current effective mask {mask} ({labels}):",
    "workbench.rigid-link.mask-none": "none",
    "workbench.rigid-link.frame-frame-rigid": "frame\u2013frame 6-DOF rigid connection.",
    "workbench.case.stage-json-placeholder": "[\n  { \"name\": \"Stage 1\", \"activateGroups\": [12], \"loads\": [{ \"pattern\": \"Dead\", \"factor\": 1 }] },\n  { \"name\": \"Stage 2\", \"activates\": [7], \"loads\": [] }\n]",
    "workbench.confirm.delete-link-title": "Delete link",
    "workbench.confirm.delete-load-title": "Delete load",
    "workbench.confirm.delete-isolated-title": "Delete isolated node",
    "workbench.confirm.undo-detail": "You can undo this with Ctrl+Z.",
    "workbench.confirm.delete-label": "Delete",
    "workbench.store.combination-name-required": "Computing a combination requires a non-empty combination name.",
    "workbench.store.combination-no-source": "No structural data source is connected; the combination cannot be computed.",
    "workbench.store.combination-unsupported": "This host does not support combination results (missing combinationResult).",
    "workbench.store.source-invalid": "The structural workbench data source is invalid: an object providing at least document() is required.",
    "workbench.store.source-no-document": "The structural workbench data source lacks document(): panels cannot read the current document. Bridge the read-only side of ctx.structAnalysis (document / result / stale / checkSpecs / runChecks) in the host.",
    "workbench.defs.read-failed": "Failed to read definitions: {message}",
    "workbench.defs.unknown-reason": "unknown reason",
    "workbench.defs.shape-registry-unavailable": "Section shape registry unavailable: {message}",
    "workbench.defs.solid-section-unavailable": "This host does not provide the solid-section editing API (missing /api/struct/definitions/solid-section).",
    "workbench.link-property.number-finite": "{field} must be a {kind} finite number.",
    "workbench.link-property.kind.positive": "positive",
    "workbench.link-property.kind.non-negative": "non-negative",
  },
}

registerCatalog('workbench', workbenchMessages)

export default workbenchMessages
