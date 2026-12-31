/**
 * 结构插件的客户端词条。
 *
 * ## 为什么在插件里注册，而不是塞进 bio-i18n
 *
 * 平台词条（选项卡/对话框按钮/状态栏）属于外壳；"弯矩 M_y""逐阶段求解"
 * 属于结构专业。插件自己的 catalog 由插件注册，平台包才不会变成所有专业
 * 文案的垃圾场；插件卸载/换 profile 时这批词条也只影响该插件。
 *
 * ## 命名空间 `struct`
 *
 * `registerCatalog('struct', …)` 的命名空间只负责归属与合并；key 全局扁平
 * （见 bio-i18n 的 catalog.ts）。本文件是 **key 的唯一来源**：其它模块只
 * `import { t } from './i18n.js'`，不要在调用点再拼 key 字面量。
 *
 * ## 中文是源，英文机翻
 *
 * zh-CN 的取值与接线前的界面文案逐字一致（切换默认语言不改变现有观感）；
 * en-US 全部是机翻，逐条带 `// needs-review`，等专业译者复核——结构术语
 * （弯矩/剪力/轴力/振型）机翻错一个词就会误导工程师，不能当最终质量。
 *
 * ## 单位符号不翻译
 *
 * `M_y` / `V_z` / `kN·m` 是符号不是单词：英文词条保留同样的符号（例如
 * `Bending M_y`），只翻前面的名词。`|u|`、`φ` 同理。
 *
 * ## 已知限制
 *
 * - 复数：`{count} issues` / `{count} 个提示` 用同一形式，未做复数规则；
 * - 只收**功能区命令标题**与少数状态文案；面板内部的长句仍留在原文件，
 *   后续按面板逐个接线，避免这一轮把 1500 条文案一次性搬进来。
 */

import { registerCatalog } from '@building-in-one/bio-i18n'

/** 结构插件词条：locale → key → 文案。 */
export const structMessages = {
  'zh-CN': {
    // ── 功能区分组标题 ───────────────────────────────────────────────
    // 分组键是稳定 id（`group`），这里只提供显示文本；切语言由
    // `groupLabel: () => t(...)` 在渲染/refresh 时重新求值。
    'struct.panel.viewport': '结构视口',
    // P313：分组名改为「框架构件」（与「面构件」并列，不再用"框架与面"，
    // 后者会让人以为这组同时管面）。
    'struct.group.members': '框架构件',
    'struct.group.draw': '绘制',
    'struct.group.surface-members': '面构件',
    // 组 id 保持 `nodes-supports`（稳定 id，见 bio-ui ribbon：切语言组数不变）；
    // 支座改为「指定」入口后该组只剩「节点」，显示名随之收敛。
    'struct.group.nodes-supports': '节点',
    'struct.group.deformation': '变形与模态',
    'struct.group.internal-force': '框架内力',
    'struct.group.stress': '面应力',
    'struct.group.frameStress': '框架应力',
    // P326 跨包结果云图：组名由基础侧统一写，provider 只提供 label。
    'struct.group.resultColor': '结果云图',
    'struct.group.output': '输出',
    'struct.group.display': '显示',
    // 对象捕捉（2026-12-05）：建模页的「捕捉」小按钮组。
    'struct.group.snap': '捕捉',
    // 视图页签对象视图组名直接用 ribbon.tab.nodes / frames / surfaces / solids
    // （节点 / 框架与索 / 面 / 体块）；下面这些历史组名保留给旧引用。
    'struct.group.color': '着色',
    'struct.group.point': '点显示',
    'struct.group.frame': '框架显示',
    'struct.group.surface': '面显示',
    'struct.group.view': '视图',
    'struct.group.workplane': '工作平面',
    'struct.workplane.hint.xy': '世界 XY（俯视，Z 标高不变）',
    'struct.workplane.hint.yz': '世界 YZ（侧立面）',
    'struct.workplane.hint.zx': '世界 XZ（立面，即 ZX 平面）',

    // ── 显示模式 ──────────────────────────────────────────────────────
    'struct.display.wire': '点线',
    'struct.display.solid': '实体',
    'struct.display.hidden': '隐藏',
    'struct.display.title': '显示模式：{mode}',
    // P313：「框架显示」组的三个互斥按钮（线 / 实体 / 隐藏）。按钮文字短，
    // 状态由恒定 1em 的勾选槽表达；toast 用完整句子。
    'struct.view.frame.wire': '线',
    'struct.view.frame.solid': '实体',
    'struct.view.frame.hidden': '隐藏',
    'struct.view.frame.toast': '框架显示：{mode}',
    'struct.view.noun.frame': '框架',
    // P313：「点显示」组：显示 / 隐藏结点。
    'struct.view.points.show': '显示',
    'struct.view.points.hide': '隐藏',
    'struct.view.points.toast': '点显示：{mode}',
    'struct.view.noun.points': '节点',

    // ── 面显示模式（P157；与框架的显示模式互不影响；P14 加半透）────
    'struct.surface.wire': '线框',
    'struct.surface.translucent': '半透',
    'struct.surface.filled': '填充',
    'struct.surface.solid': '实体',
    'struct.surface.hidden': '隐藏',
    'struct.surface.title': '面显示：{mode}',

    // ── 视图页 ────────────────────────────────────────────────────────
    'struct.view.showLoads': '显示荷载',
    'struct.view.showLabels': '显示标签',
    'struct.view.showSupports': '显示支座',
    'struct.view.grid': '网格',
    // 按组着色（P7.3）：标题是开关名，on/off 是提示条回执。
    'struct.view.colorByGroup': '按组着色',
    'struct.view.colorByGroup.on': '已按编组颜色着色（未分组构件用默认色）',
    'struct.view.colorByGroup.off': '已恢复默认着色',
    // P153：非结果视图的着色方式（原始模型才生效；结果视图有自己的色阶）。
    'struct.view.colorMode.default': '默认（按框架/面）',
    // P313：Ribbon「着色」组四个按钮；文案与要求逐字一致（按类型 / 按组）。
    'struct.view.colorMode.material': '按材料',
    'struct.view.colorMode.section': '按截面',
    'struct.view.colorMode.type': '按类型',
    'struct.view.colorMode.group': '按组',
    'struct.view.colorMode.toast': '着色方式：{mode}',
    'struct.view.perspective': '透视',
    'struct.view.elevation': '立面',
    'struct.view.plan': '平面',
    // 投影（透视 / 轴测）：一个按钮循环切换，标题直接写当前模式。
    'struct.view.projection': '投影',
    'struct.view.projection.perspective': '透视',
    'struct.view.projection.orthographic': '轴测',
    'struct.view.projection.title': '投影：{mode}',
    'struct.view.projection.toast': '投影：{mode}',
    'struct.view.projection.hint': '在透视与轴测（正交 / 平行投影）之间切换，保持观察方向与目标点',
    'struct.view.projection.not-mounted': '投影未切换（视口尚未挂载）',
    'struct.view.screenshot': '截图',
    'struct.view.screenshot.hint':
      '保存当前三维视图为 PNG（含当前视角、结果图例/提示等视口叠加层；不含右侧面板与功能区）',
    'struct.view.screenshot.done': '截图已保存：{filename}',
    'struct.view.screenshot.doneBasic': '截图已保存（仅三维画面，叠加层降级）：{filename}',
    'struct.view.screenshot.failed': '截图失败：{reason}',
    'struct.view.screenshot.not-mounted': '截图失败：三维视图尚未挂载',
    'struct.view.zoomFit': '缩放到全部',
    'struct.view.workplane': '工作平面：{label}',
    'struct.view.workplane.not-mounted': '工作平面未切换（视口尚未挂载）',
    // 视图页命令的完成回执（顶部 toast；都不需要下一步操作）。
    'struct.view.displayMode.toast': '已切换到{mode}显示',
    'struct.view.surfaceMode.toast': '面显示：{mode}',
    'struct.group.solid': '体块显示',
    'struct.solid.show': '显示',
    'struct.solid.hidden': '隐藏',
    'struct.view.solidMode.toast': '体块显示：{mode}',

    // ── 局部坐标轴显示（P361）─────────────────────────────────────────
    // 四个开关各在自己对应对象的「显示」组里；标题统一为「局部轴」——页签
    // 本身已经说明对象，标题再写"节点/框架/面/体块"只是重复。勾选态由按钮
    // 的恒定 1em 勾选槽表达。u 红 / v 绿 / w 蓝与全局 X/Y/Z 同一套颜色，
    // 但方向按各自对象的局部基。**不写文字标签**，方向说明只进 tooltip。
    'struct.view.localAxes.node': '局部轴',
    'struct.view.localAxes.frame': '局部轴',
    'struct.view.localAxes.surface': '局部轴',
    'struct.view.localAxes.solid': '局部轴',
    'struct.view.noun.nodeLocalAxes': '节点局部轴',
    'struct.view.noun.frameLocalAxes': '框架局部轴',
    'struct.view.noun.surfaceLocalAxes': '面局部轴',
    'struct.view.noun.solidLocalAxes': '体块局部轴',
    'struct.view.localAxes.node.hint':
      '在 u/v/w 方向显示三色短线（u 红 / v 绿 / w 蓝）；没有自定义局部轴时按全局 X/Y/Z',
    'struct.view.localAxes.frame.hint':
      '在 u/v/w 方向显示三色短线（u 沿轴 i→j、v 截面横向、w 截面竖向）',
    'struct.view.localAxes.surface.hint':
      '在 u/v/w 方向显示三色短线（u 沿 1→2 边、v 面内、w 法向）',
    'struct.view.localAxes.solid.hint':
      '在 u/v/w 方向显示三色短线（u 沿顶点 1→2、v 底面内、w 法向）',
    'struct.view.perspective.done': '已切换到透视视图',
    'struct.view.elevation.done': '已切换到立面视图',
    'struct.view.plan.done': '已切换到平面视图',
    'struct.view.no-model': '没有可显示的模型',
    'struct.view.zoomFit.done': '已缩放到全部',
    'struct.view.no-zoom': '没有可缩放的模型',
    // 显示开关的信息回执：动词 + 名词分开，中英各自组句（不要拼半句英文）。
    'struct.view.toggle.shown': '已显示{label}',
    'struct.view.toggle.hidden': '已隐藏{label}',
    'struct.view.noun.loads': '荷载',
    'struct.view.noun.labels': '标签',
    'struct.view.noun.supports': '支座',
    'struct.view.noun.releases': '端部释放标记',
    'struct.view.noun.grid': '网格',
    // ADR-0070 M1：轴线全局显示开关（本地偏好，不进文档 / 撤销）。
    'struct.view.axes': '轴线',
    'struct.view.axes.hint': '显示文档轴线；全局开关与逐轴显隐、隐藏选中叠加，不进文档 / 撤销',
    'struct.view.noun.axes': '轴线',
    'struct.view.noun.gravity': '自重',
    'struct.view.noun.undeformed': '原始',
    // 对象捕捉（2026-12-05）：捕捉开关 / 类型开关的回执名词。用户能选中、
    // 能画的点是「节点」，不是有限元侧的「结点」。
    'struct.view.noun.snap': '对象捕捉',
    'struct.view.noun.snapEndpoint': '端点捕捉',
    'struct.view.noun.snapIntersection': '交点捕捉',
    'struct.view.noun.snapNode': '节点捕捉',
    'struct.view.noun.snapQuadrant': '象限捕捉',
    'struct.view.noun.snapCenter': '圆心捕捉',
    'struct.view.noun.snapMidpoint': '中点捕捉',
    'struct.view.noun.snapGrid': '网格捕捉',
    // 建模页「捕捉」组：总开关 + 网格 + 三类几何 + 半径下拉。
    'struct.model.snap': '捕捉',
    'struct.model.snap.enabled': '已开启对象捕捉（半径 {radius} px）',
    'struct.model.snap.disabled': '已关闭对象捕捉：恢复直接拾取',
    'struct.model.snap.grid': '网格',
    'struct.model.snap.endpoint': '端点',
    'struct.model.snap.intersection': '交点',
    'struct.model.snap.node': '节点',
    'struct.model.snap.quadrant': '象限点',
    'struct.model.snap.center': '圆心',
    'struct.model.snap.midpoint': '中点',
    'struct.model.snap.radius': '半径：{radius} px',
    'struct.model.snap.kinds': '捕捉类型',
    'struct.model.snap.radiusLabel': '半径',
    'struct.model.snap.radiusChanged': '捕捉半径：{radius} px',

    // ── 轴线导入（DXF / DWG）──────────────────────────────────────────
    'struct.group.axes': '轴网',
    'struct.group.references': '参照',
    'struct.axesImport.command': '导入轴网',
    'struct.axesImport.title': '导入轴网',
    'struct.axesImport.description': '从 DXF / DWG 图纸导入轴线：按图层与类型过滤，确认前先预览。',
    'struct.axesImport.file': '图纸文件',
    'struct.axesImport.choose': '选择 .dxf / .dwg 文件…',
    'struct.axesImport.parsing': '正在解析图纸…',
    'struct.axesImport.parseFailed': '解析失败：{message}',
    'struct.axesImport.fileInfo': '{format} · {count} 个图元 · 图层 {layers}',
    'struct.axesImport.unitScale': '单位（1 个图纸单位 = ? 米）',
    'struct.axesImport.unitSuggestion': '已按图纸单位预填：1 图纸单位 = {scale} 米（可手动修改）',
    'struct.axesImport.unitMissing': '图纸未声明单位：缺省按 1（米）处理，请确认。',
    'struct.axesImport.layers': '图层',
    'struct.axesImport.kinds': '类型',
    'struct.axesImport.skipOther': '将跳过 {count} 个其它类型：{detail}',
    'struct.axesImport.preview': '将创建 {created} 条轴线 / 跳过 {skipped} 个图元',
    'struct.axesImport.previewDetail': '跳过明细：{detail}',
    'struct.axesImport.otherKind': '其它（含 ellipse / spline，契约未支持）',
    'struct.axesImport.confirm': '导入',
    'struct.axesImport.importing': '正在导入…',
    'struct.axesImport.done': '已导入 {created} 条轴线（跳过 {skipped} 个图元）',
    'struct.axesImport.failed': '导入失败：{message}',
    'struct.axesImport.unitInvalid': 'unitScale 必须是大于 0 的有限数。',
    'struct.axesImport.noFacade': '当前宿主没有对话框能力（api.openDialogShell / api.openDialog），无法导入轴网。',
    'struct.axesImport.noFile': '请先选择一个 .dxf / .dwg 文件。',
    'struct.axesImport.noImport': '请先解析图纸并确认选项。',
    'struct.axesImport.noStore': '轴线已导入，但当前宿主没有状态刷新入口：请重新打开工作区查看。',
    'struct.axesImport.opened': '已打开导入轴网窗口',
    'struct.axesImport.openFailed': '导入轴网窗口打不开：{message}',
    // ── 参照（DXF / DWG 只读显示层）────────────────────────────────
    'struct.references.import': '导入参照',
    'struct.references.manage': '参照管理',
    'struct.references.toggle': '显示参照',
    'struct.references.hint.import': '导入 DXF / DWG 作为只读参照（链接外部文件，或复制到项目）',
    'struct.references.hint.manage': '列出参照：显示 / 隐藏、改颜色、删除、查看缺失文件',
    'struct.references.hint.toggle': '显示 / 隐藏全部参照（只是显示层，不影响结构模型）',
    'struct.references.disabled.noWorkspace': '请先打开一个工作区再管理参照。',
    'struct.references.shown': '已显示参照',
    'struct.references.hidden': '已隐藏参照',
    'struct.references.importTitle': '导入参照',
    'struct.references.importDescription': '把 DXF / DWG 作为只读参照叠加在结构三维视口的 XY 平面：不写入结构模型，不参与派生与求解。',
    'struct.references.importWarnings': '参照已导入，但有 {count} 条告警：{detail}',
    'struct.references.mode': '文件来源',
    'struct.references.modeLink': '链接（保留外部路径）',
    'struct.references.modeBind': '绑定（复制到项目）',
    'struct.references.modeLinkHint': '链接模式保存外部文件的绝对路径，只接受允许根内的本机路径；文件移走后参照会显示缺失。',
    'struct.references.modeBindHint': '绑定模式把文件复制到项目的 references-files/ 目录，保存相对路径；项目可以整体搬走。',
    'struct.references.file': '参照文件',
    'struct.references.choose': '选择 .dxf / .dwg 文件…',
    'struct.references.noFile': '没有选中可用的 .dxf / .dwg 文件。',
    'struct.references.linkNeedsPath': '链接模式需要本机路径：当前没有开放本机文件选择，请改用「绑定（复制到项目）」或上传文件。',
    'struct.references.name': '显示名（可选）',
    'struct.references.unitScale': '单位（1 图纸单位 = ? 米，留空时按图纸单位换算）',
    'struct.references.unitScalePlaceholder': '自动（按图纸单位）',
    'struct.references.origin': '原点 x,y,z（米）',
    'struct.references.rotation': '旋转（度，绕世界 Z 轴）',
    'struct.references.color': '显示颜色',
    'struct.references.visible': '导入后显示',
    'struct.references.confirm': '导入参照',
    'struct.references.importing': '正在导入参照…',
    'struct.references.imported': '已导入参照「{name}」（{segments} 条线段）',
    'struct.references.failed': '导入参照失败：{message}',
    'struct.references.invalidUnit': '单位比例必须大于 0 且是有限数。',
    'struct.references.invalidOrigin': '原点必须是 3 个逗号分隔的有限数（x,y,z）。',
    'struct.references.invalidRotation': '旋转角度必须是有限数（度）。',
    'struct.references.invalidColor': '颜色必须是 #rrggbb。',
    'struct.references.noSource': '请先选择参照文件。',
    'struct.references.pickFailed': '选择文件失败：{message}',
    'struct.references.noFacade': '当前宿主没有对话框能力（api.openDialogShell / api.openDialog），无法管理参照。',
    'struct.references.openFailed': '参照窗口打不开：{message}',
    'struct.references.manageTitle': '参照管理',
    'struct.references.manageDescription': '参照是只读显示层：显示 / 隐藏、改颜色或删除只改参照清单，不改结构模型。',
    'struct.references.loading': '正在读取参照清单…',
    'struct.references.loadFailed': '读取参照清单失败：{message}',
    'struct.references.empty': '当前工作区还没有参照。可用「导入参照」添加 DXF / DWG。',
    'struct.references.reload': '重新加载',
    'struct.references.delete': '删除',
    'struct.references.deleteTitle': '删除参照',
    'struct.references.deleteMessage': '确定删除参照「{name}」？',
    'struct.references.deleteDetail': '只删除参照清单（绑定模式会同时删除项目里的副本文件）；不影响结构模型。',
    'struct.references.deleteUnavailable': '当前宿主没有确认对话框能力，无法删除参照。',
    'struct.references.deleteFailed': '删除参照失败：{message}',
    'struct.references.deleted': '已删除参照「{name}」',
    'struct.references.updateFailed': '修改参照失败：{message}',
    'struct.references.updated': '参照已更新',
    'struct.references.refreshFailed': '刷新参照失败：{message}',
    'struct.references.missing': '文件缺失',
    'struct.references.sessionOnly': '仅本会话（不持久化）',
    'struct.references.sessionOnlyBanner': '当前是内存工作台：参照只保留在本会话，刷新或重启后不会保留。',
    'struct.references.geometryError': '无法解析',
    'struct.references.warnings': '告警',
    'struct.references.busy': '参照操作正在进行，请稍候。',
    'struct.references.scanning': '正在解析图纸并生成预览…',
    'struct.references.scanFailed': '预览失败：{message}',
    'struct.references.noScan': '请先选择文件并等待预览成功。',
    'struct.references.layers': '图层',
    'struct.references.layersRequired': '至少要选择一个图层。',
    'struct.references.layerColorMode': '按图层颜色',
    'struct.references.invalidColorMode': '颜色模式只能是「按图层颜色」或「自定义颜色」。',
    'struct.references.transformEmpty': '没有可应用的变换。',
    'struct.references.unitScaleShort': '单位',
    'struct.references.originShort': '原点',
    'struct.references.rotationShort': '旋转（度）',
    'struct.references.applyTransform': '应用变换',
    'struct.references.reloadItem': '重新解析',
    'struct.references.reloading': '正在重新读取 / 解析参照…',
    'struct.references.reloaded': '已重新解析参照「{name}」（{segments} 条线段）',
    'struct.references.reloadFailed': '重新解析失败：{message}',
    'struct.references.scanInfo': '{format} · 顶层图元 {entities} 个 · 线段 {segments} 条 · 文字 {texts} 条',
    'struct.references.scanUnit': '图纸单位建议：1 图纸单位 = {scale} 米',
    'struct.references.scanUnitMissing': '图纸未声明单位：缺省按 1（米）处理，请确认。',
    'struct.references.scanKinds': '图元类型：{detail}',
    'struct.references.layerSummary': '图元 {entities} · 线段 {segments} · 文字 {texts}',
    'struct.references.scanSummary': '已选 {layers} 个图层：线段 {segments} 条 · 文字 {texts} 条',
    // ── Ribbon「轴网」组：绘制 / 编辑 / 删除（本任务新增）─────────────
    'struct.axes.line': '直线轴线',
    'struct.axes.polyline': '折线轴线',
    'struct.axes.arc': '圆弧轴线',
    'struct.axes.edit': '编辑轴网',
    'struct.axes.delete': '删除轴网',
    // 批次增强：变换命令（点选 / 框选轴线后使用；一次批量 PATCH = 一条 undo）。
    'struct.axes.move': '移动轴线',
    'struct.axes.rotate': '旋转轴线',
    'struct.axes.mirror': '镜像轴线',
    'struct.axes.hint.import': '从 DXF / DWG 图纸导入轴线（按图层与类型过滤）',
    'struct.axes.hint.line': '输入 AX：在画布上点起点、终点',
    'struct.axes.hint.polyline': '输入 AXP：连续点顶点，Enter 完成或点「闭合」',
    'struct.axes.hint.arc': '输入 AXA：点圆心、起点、终点（或输入半径与角度）',
    'struct.axes.hint.edit': '修改轴线的名称、可见性或曲线参数（一条撤销步）',
    'struct.axes.hint.delete': '输入 AXD：确认后删除选中轴线；没有选中时可输入「全部」',
    'struct.axes.hint.move': '先选择轴线，再输入 AXMOVE：指定基点与第二点（一条撤销步）',
    'struct.axes.hint.rotate': '先选择轴线，再输入 AXROTATE：指定基点与角度（度，绕 Z 逆时针）',
    'struct.axes.hint.mirror': '先选择轴线，再输入 AXMIRROR：指定世界 XY 平面内的镜像线两点',
    'struct.axes.disabled.noDocument': '请先打开一个工作区',
    'struct.axes.disabled.drawing': '正在绘制中：先按 Esc 结束当前命令',
    'struct.axes.disabled.noCommandService':
      '当前宿主未装配命令层（bio-plugin-command）：无法发送 AX / AXP / AXA / AXD',
    'struct.axes.disabled.noProvider': '结构命令 provider 尚未注册：无法发送命令',
    'struct.axes.runFailed': '命令执行失败',
    // 编辑轴网对话框
    'struct.axesEdit.title': '编辑轴网',
    'struct.axesEdit.description':
      '选择一条轴线，修改名称、可见性或曲线参数；保存 / 删除各写入一条撤销步。',
    'struct.axesEdit.listTitle': '轴线（{count}）',
    'struct.axesEdit.item': '#{id} · {name} · {kind} · {visibility}',
    'struct.axesEdit.unnamed': '未命名',
    'struct.axesEdit.shown': '可见',
    'struct.axesEdit.hidden': '隐藏',
    'struct.axesEdit.loading': '正在读取轴线…',
    'struct.axesEdit.loaded': '共 {count} 条轴线',
    'struct.axesEdit.loadFailed': '读取轴线失败：{message}',
    'struct.axesEdit.empty': '当前文档没有轴线。可先「轴网生成」「绘制轴网」或「导入轴网」。',
    'struct.axesEdit.selectPrompt': '在左侧选择一条轴线。',
    'struct.axesEdit.name': '名称',
    'struct.axesEdit.nameHint': '可空；只用于显示与溯源',
    'struct.axesEdit.visible': '可见',
    'struct.axesEdit.start': '起点 (x, y, z)',
    'struct.axesEdit.end': '终点 (x, y, z)',
    'struct.axesEdit.center': '圆心 (x, y, z)',
    'struct.axesEdit.radius': '半径 (m)',
    'struct.axesEdit.startAngle': '起始角（度）',
    'struct.axesEdit.endAngle': '终止角（度）',
    'struct.axesEdit.angleHint': '界面用度，文档存弧度（保存时换算）。',
    'struct.axesEdit.normalFixed': '法向固定 [0, 0, 1]（只读）',
    'struct.axesEdit.normalPreserved': '法向 [{x}, {y}, {z}]（只读，保存时原样保留）',
    'struct.axesEdit.vertices': '顶点（每行 x, y, z）',
    'struct.axesEdit.verticesHint': '至少 2 个顶点；首点不需要重复写闭合点',
    'struct.axesEdit.closed': '闭合',
    'struct.axesEdit.majorRadius': '长半轴 (m)',
    'struct.axesEdit.minorRadius': '短半轴 (m)',
    'struct.axesEdit.rotation': '绕法向旋转（度）',
    'struct.axesEdit.readonlyHint':
      'NURBS / 复合曲线请在命令行创建或导入，界面上暂不支持参数编辑。',
    'struct.axesEdit.readonlyJson': '曲线 JSON（只读）',
    'struct.axesEdit.save': '保存',
    'struct.axesEdit.saving': '正在保存…',
    'struct.axesEdit.saved': '已保存轴线 #{id}',
    'struct.axesEdit.noChanges': '没有需要保存的改动',
    'struct.axesEdit.saveFailed': '保存失败：{message}',
    'struct.axesEdit.delete': '删除此轴线',
    'struct.axesEdit.deleting': '正在删除…',
    'struct.axesEdit.deleteTitle': '删除轴线',
    'struct.axesEdit.deleteMessage': '确定删除轴线 #{id}？',
    'struct.axesEdit.deleteDetail':
      '可撤销（一条撤销步）；轴线不级联构件 / 节点，已删除的编号不会复用。',
    'struct.axesEdit.deleted': '已删除轴线 #{id}',
    'struct.axesEdit.deleteFailed': '删除失败：{message}',
    'struct.axesEdit.deleteUnavailable': '当前宿主没有确认对话框（api.ui.confirm），无法删除轴线。',
    'struct.axesEdit.refreshFailed': '状态刷新失败：{message}',
    'struct.axesEdit.noFacade':
      '当前宿主没有对话框能力（api.openDialogShell / api.openDialog），无法编辑轴网。',
    'struct.axesEdit.openFailed': '编辑轴网窗口打不开：{message}',
    'struct.axesEdit.noFetch': '当前环境没有 fetch',
    // ADR-0070 M3：struct.axis_* 客户端 AI 工具
    'struct.axisAi.noDocument': '结构工作台尚未打开文档：请先打开一个工作区，再调用轴线工具。',
    'struct.axisAi.noFetch': '当前环境没有 fetch，无法读写轴线。',
    'struct.axisAi.badArgs': '参数有误：{issues}',
    'struct.axisAi.listFailed': '读取轴线失败，但服务端没有给出原因。',
    'struct.axisAi.createFailed': '创建轴线失败，但服务端没有给出原因。',
    'struct.axisAi.updateFailed': '修改轴线失败，但服务端没有给出原因。',
    'struct.axisAi.deleteFailed': '删除轴线失败，但服务端没有给出原因。',
    'struct.axisAi.axesRequired': '至少需要 1 条轴线（axes 不能是空数组）。',
    'struct.axisAi.patchEmpty': 'patch 不能为空：至少给 name / curve / visible 之一。',
    'struct.axisAi.idInvalid': '轴线 id 必须是正整数。',
    'struct.axesEdit.noAxis': '没有可编辑的轴线。',
    'struct.axesEdit.numberLabel': '数值',
    'struct.axesEdit.pointLabel': '坐标',
    'struct.axesEdit.vertexLabel': '第 {line} 行',
    'struct.axesEdit.invalidNumber': '{label}必须是有限数字。',
    'struct.axesEdit.invalidPoint': '{label}必须是 3 个用逗号分隔的有限数字（x, y, z）。',
    'struct.axesEdit.invalidVertex': '第 {line} 行顶点不合法：必须是 3 个用逗号分隔的有限数字（x, y, z）。',
    'struct.axesEdit.polylineMinPoints': '折线至少需要 2 个顶点。',
    'struct.axesEdit.radiusPositive': '半径必须是大于 0 的有限数。',
    'struct.axesEdit.ellipseRadiusPositive': '长半轴 / 短半轴必须是大于 0 的有限数。',
    'struct.axesEdit.ellipseRadii': '长半轴不能小于短半轴。',
    'struct.axesEdit.kind.line': '直线',
    'struct.axesEdit.kind.arc': '圆弧',
    'struct.axesEdit.kind.polyline': '折线',
    'struct.axesEdit.kind.ellipse': '椭圆',
    'struct.axesEdit.kind.nurbs-curve': 'NURBS 曲线',
    'struct.axesEdit.kind.polycurve': '复合曲线',
    // 状态栏按钮（捕捉入口）：只显示开关，细节在上拉菜单里。
    'struct.status.snap.on': '捕捉 开',
    'struct.status.snap.off': '捕捉 关',
    'struct.status.snap.title': '对象捕捉：点击打开选项（开关 / 网格 / 类型 / 半径）',
    // P304：视图页大按钮「还原视图」（F4）——清附加显示、回原始结构（相机不动）。
    'struct.view.reset': '还原视图',
    'struct.view.reset.hint': '清除荷载 / 变形 / 内力图 / 云图 / 振型 / 屈曲 / 时程，回到原始结构（F4）',
    'struct.view.reset.done': '已还原视图：只剩原始结构',
    'struct.view.reset.no-model': '没有可还原的模型',
    // ── 荷载页「显示荷载」组（P304）─────────────────────────────────
    // 三个独立开关 + 样式 / 方向下拉；视图页不再有总开关。
    'struct.load.display.group': '显示荷载',
    'struct.load.display.point': '显示点荷载',
    'struct.load.display.frame': '显示框架荷载',
    'struct.load.display.surface': '显示面荷载',
    'struct.load.display.noun.point': '点荷载',
    'struct.load.display.noun.frame': '框架荷载',
    'struct.load.display.noun.surface': '面荷载',
    'struct.load.display.pattern': '选择样式：{pattern}',
    'struct.load.display.pattern-all': '全部样式',
    'struct.load.display.pattern-none': '（无样式）',
    'struct.load.display.pattern.toast': '荷载样式：{pattern}',
    'struct.load.display.pattern.no-document': '尚未读取结构工作台文档',
    'struct.load.display.pattern.empty': '文档里没有荷载样式',
    'struct.load.display.direction-title': '方向',
    'struct.load.display.direction.toast': '荷载方向过滤：{direction}',
    'struct.load.display.direction.all': '全部方向',
    'struct.load.display.direction.gravity': '重力',
    'struct.load.display.direction.global': '全局轴',
    'struct.load.display.direction.local': '局部轴',

    // 显示/隐藏选中构件（瞬态视图状态；命令、HUD、快捷键共用这批文案）
    'struct.view.invert': '反选',
    'struct.view.invert.done': '已反选：选中 {count} 个构件',
    'struct.view.invert.why': '没有可反选的可见构件',
    'struct.view.isolate': '隔离选中',
    'struct.view.isolate.done': '已隔离选中：只显示 {count} 个对象',
    'struct.view.isolate.why': '请先选中要隔离的构件、节点、连接或轴线',
    'struct.view.hideSelected': '隐藏选中',
    'struct.view.showSelected': '显示上次隐藏',
    'struct.view.showAll': '显示全部',
    'struct.view.hideShow.no-selection': '请先在画布或模型树里选中构件、节点、连接或轴线',
    'struct.view.hideSelected.why': '选中的构件已全部隐藏',
    'struct.view.hideSelected.done': '已隐藏 {count} 个构件',
    'struct.view.hideSelected.linksDone': '已隐藏 {count} 个连接',
    'struct.view.hideSelectedNodes.why': '选中的节点已全部隐藏',
    'struct.view.hideSelectedNodes.done': '已隐藏 {count} 个节点',
    'struct.view.showSelected.why': '没有上次隐藏的对象',
    'struct.view.showSelected.done': '已显示上次隐藏的 {count} 个对象',
    'struct.view.showSelectedNodes.why': '选中的节点没有被隐藏',
    'struct.view.showSelectedNodes.done': '已显示 {count} 个节点',
    'struct.view.showAll.why': '没有已隐藏的构件、节点或轴线',
    'struct.view.showAll.done': '已显示全部构件（{count} 个）',
    'struct.view.showAll.nodesDone': '已显示全部节点（{count} 个）',
    // 轴线走**视图状态**口径（与构件同一套 hiddenAxisIds）：
    'struct.view.hideAxes.why': '选中的轴线已全部隐藏',
    'struct.view.hideAxes.done': '已隐藏 {count} 条轴线',
    'struct.view.showAxes.why': '选中的轴线没有被隐藏',
    'struct.view.showAxes.done': '已显示 {count} 条轴线',
    'struct.view.showAll.axesDone': '已显示全部轴线（{count} 条）',

    // ── 建模页 ────────────────────────────────────────────────────────
    'struct.model.member': '框架',
    'struct.model.cable': '索',
    'struct.model.node': '节点',
    'struct.model.surface-triangle': '三角形面',
    'struct.model.surface-quad': '四边形面',
    'struct.model.surface-auto': '自动成面',
    'struct.model.drawing': '绘制中',

    // ── 模型锁（消费工作台的会话级锁；视口只保留镜像） ────────────────
    'struct.lock.blocked': '模型已锁定：解锁后才能{action}（点状态栏最左侧的「解锁」按钮）。',
    'struct.lock.action.draw': '绘制构件/节点/面',
    'struct.lock.action.delete': '删除对象',
    'struct.lock.action.drag': '拖动/移动对象',
    'struct.lock.action.duplicate': '复制对象',
    'struct.lock.action.link': '创建或编辑连接',
    'struct.lock.action.isolate': '创建孤立节点',

    // ── 连接（Link）：点画命令 + 刚度对话框 ──────────────────────────
    'struct.model.link': '连接',
    'struct.link.prompt.start': '点取连接端点 1（Esc / 右键取消）',
    'struct.link.prompt.end': '点取连接端点 2（Esc / 右键取消）',
    'struct.link.prompt.snap': '吸附：端点 > 节点 > 中点 > 网格',
    'struct.link.prompt.stiffness': '正在创建连接…',
    'struct.prompt.cancel': '取消 Esc',
    'struct.prompt.retry': '重试',
    'struct.link.dialog.new': '连接 #新建',
    'struct.link.dialog.edit': '连接 #{id}',
    'struct.link.dialog.properties': '连接属性',
    'struct.link.dialog.name': '名称（可选）',
    'struct.link.field.joint1': '端点 1（joint id）',
    'struct.link.field.joint2': '端点 2（joint id）',
    'struct.link.field.beta': 'Link Angle β（°）',
    'struct.link.field.property': 'Link 属性',
    'struct.link.field.axes': '显式局部轴（零长 / 落地 Link）',
    'struct.link.field.ground': '落地（1 节点，j 端接地）',
    'struct.link.field.property-none': '（无：使用六刚度简写）',
    'struct.link.field.property-missing': '已缺失（#{id}）',
    'struct.link.note.property': '引用 Link 属性时忽略六刚度简写；属性在「Link 属性」对话框中维护。',
    'struct.link.panel.hint': '依次点两个端点创建连接；Esc 或关闭浮窗退出绘制',
    'struct.link.endpoint': '端点 {index}：{target} {point}',
    'struct.link.endpoint.grounded': '端点 2：接地（j 端）',
    'struct.link.endpoint.node': '节点 #{id}',
    'struct.link.endpoint.isolated': '孤立节点',
    'struct.link.endpoint.member': '构件 #{id} {end} 端',
    'struct.link.endpoint.grid': '网格点',
    'struct.link.endpoint.free': '自由点',
    'struct.link.field.translation': '平动刚度',
    'struct.link.field.rotation': '转动刚度',
    'struct.link.note.zero': '0 = 该方向不连接；全 0 不能保存',
    'struct.link.note.self': '同节点自连接：刚度贡献为零',
    'struct.link.summary.none': '不连接',
    'struct.link.error.nonfinite':
      '刚度 {axis} = {value} 不是有限数：NaN / Infinity 会让整体刚度矩阵变成 NaN 或无穷；请改成有限非负数（0 = 该分量不连接）。',
    'struct.link.error.negative':
      '刚度 {axis} 不能为负（实际 {value}）：负刚度会让结构自激失稳，6 个分量必须 ≥ 0。',
    'struct.link.error.allZero':
      '6 个刚度全是 0：这条连接不连接任何自由度（等于没建）。请至少给一个非零分量。',
    'struct.link.error.count': '刚度必须恰好是 6 个数（UX / UY / UZ / RX / RY / RZ）。',
    'struct.link.error.positions': '连接端点坐标缺失或非法：需要两个三维有限点（米）。',
    'struct.link.error.idInvalid': '连接 id 必须是正整数。',
    'struct.link.error.beta': 'Link Angle β 必须是有限数（度）。',
    'struct.link.error.axes': '显式局部轴 x / y 必须是 3 个有限数（方向向量）；全部留空表示不提供。',
    'struct.link.error.axes-zero': '显式局部轴 x / y 必须是非零方向向量。',
    'struct.link.error.axes-parallel': '显式局部轴 x 与 y 不能平行（无法确定 z = x × y）。',
    'struct.link.error.groundJoints': '落地 Link 只能有 1 个 joint（j 端接地）。',
    'struct.link.error.joints': '端点 joint id 必须是正整数；落地 Link 只需端点 1。',
    'struct.link.error.stiffness-required': '未引用 Link 属性时必须给出 6 个刚度。',
    'struct.link.error.property-invalid': 'Link 属性 id 必须是非空字符串或 null（清除引用）。',
    'struct.link.error.saveFailed': '保存连接失败：{reason}',
    'struct.link.error.deleteFailed': '删除连接失败：{reason}',
    'struct.link.created': '已创建连接 #{id}（继续绘制；Esc 或关闭浮窗结束）',
    'struct.link.updated': '已更新连接 #{id}',
    'struct.link.deleted': '已删除连接 #{id}（Ctrl+Z 撤销）',

    // ── 结果页 ────────────────────────────────────────────────────────
    'struct.result.none': '原始',
    'struct.result.deformation': '变形',
    // 切到需要结果的视图但没有结果时的小 toast：不懒求解，只指路。
    'struct.result.need-solve': '暂无结果：请先在「分析」页点求解',
    'struct.result.stress': '应力',
    // 框架应力（P148）：按钮 + 分量下拉 + 禁用原因（只在框架应力视图可用）。
    'struct.frameStress.component.axial': '轴向应力',
    'struct.frameStress.component.shearV': 'v 向剪应力',
    'struct.frameStress.component.shearW': 'w 向剪应力',
    'struct.frameStress.component.vonMises': '冯米斯应力',
    // 统一下拉「阶次 / 步」（用户 2026-12-05 二次裁决）：变形族与振型族共用
    // 一条下拉，选项 label 自带族前缀，让“步”与“阶”一眼可分。
    'struct.result.orderStep': '阶次 / 步',
    'struct.result.option.deformationFinal': '变形（终态）',
    'struct.result.option.deformationStep': '变形 第 {n} 步 · t = {t} s',
    'struct.result.option.mode': '振型 第 {n} 阶',
    'struct.result.option.modeHz': '振型 第 {n} 阶 · {f} Hz',
    'struct.result.option.bucklingMode': '屈曲模态 第 {n} 阶',
    'struct.result.option.bucklingModeFactor': '屈曲模态 第 {n} 阶 · λ = {factor}',
    'struct.result.option.nonlinearStep': '荷载步 第 {n} 步 · λ = {factor}',
    'struct.result.option.nonlinearStepNoFactor': '荷载步 第 {n} 步',
    // ADR-0075：反应谱只有正幅值；含 RSA 的组合是逐分量 min/max 包络。
    'struct.result.option.spectrumAmplitude': '幅值 / 包络',
    'struct.result.option.envelope': '包络（逐分量取最不利）',
    'struct.result.reason.response-spectrum-no-deformation':
      '反应谱工况只有正幅值（位移 / 端力 / 反力），不提供带符号变形；带符号包络请选择含反应谱的组合工况',
    'struct.result.reason.response-spectrum-no-stress':
      '反应谱工况不提供应力 / 冯米斯应力（只提供位移、端力、反力幅值）',
    'struct.result.reason.envelope-no-stress':
      '组合包络（含反应谱）不提供应力 / 冯米斯应力（按分量 min/max 使用）',
    'struct.result.stress-unavailable': '当前结果类型不提供应力 / 冯米斯应力',
    // 变形视图的「原始构形」开关（默认关，与统一下拉同组）。
    'struct.result.undeformed': '显示原始',
    'struct.result.undeformed.shown': '已显示原始',
    'struct.result.undeformed.hidden': '已隐藏原始，只看变形图',
    'struct.result.stepToast.time': '第 {n} 步（t = {t} s）',
    'struct.result.stepToast.nonlinear': '第 {n} 荷载步（λ = {factor}）',
    'struct.result.table': '结果表',
    'struct.result.report': '报告',
    // 内力视图：单位符号（M_y / V_z / N / T）不翻译
    'struct.result.momentV': '弯矩 M_v',
    'struct.result.momentW': '弯矩 M_w',
    'struct.result.shearV': '剪力 V_v',
    'struct.result.shearW': '剪力 V_w',
    'struct.result.axial': '轴力 N',
    'struct.result.torsion': '扭矩 T',
    'struct.result.color.toast': '结果云图：{label}',
    // 设置分区「结果视图」下拉的选项文案（与功能区按钮不同：多一句解释）
    'struct.settings.resultView.none': '原始（不显示结果）',
    'struct.settings.resultView.frameStress': '框架应力（按截面应力分量着色）',
    // P326 跨包结果云图：可用的提供者由其它插件注册（例如钢结构 D/C）。
    'struct.settings.resultView.resultColor': '结果云图（按插件提供的构件结果着色）',
    // 设置行说明：只解释这一项影响什么，不重复标题
    'struct.settings.title': '显示',
    'struct.settings.description': '只影响本地视图，不改变模型。',
    'struct.settings.mode': '显示模式（快捷键 M）',
    'struct.settings.modeTitle':
      'M 在点线 / 实体之间切换；隐藏需在功能区「框架显示」里显式选择。切显示不改变荷载/标签/支座开关。',
    'struct.settings.mode.wire': '点线（默认，适合大模型）',
    'struct.settings.mode.solid': '实体（按真实截面尺寸）',
    'struct.settings.mode.hidden': '隐藏（不画框架，只留节点/面）',
    'struct.settings.modeHelp': '点线更轻；实体按真实截面尺寸绘制。',
    'struct.settings.surfaceMode': '面显示',
    'struct.settings.surfaceModeTitle':
      '线框只画轮廓；半透画半透明平面；填充画不透明平面（不显示厚度）；实体按面厚度挤出；隐藏不画面，数据仍在。',
    'struct.settings.surfaceModeHelp': '线框只画轮廓；半透画半透明平面（能看见背后的框架）；填充画不透明平面（不显示厚度，变形图按位移着色）；实体按板厚挤出；隐藏不画面，数据与模型树保留。',
    'struct.settings.unitSystem': '结果显示单位',
    'struct.settings.unitSystemHelp':
      '所有结果表 / 内力图与变形 / 云图色标 / 荷载数值 / 钢结构结果都按这个组合换算。',
    'struct.settings.unitSystemOption': '{label}（力 {force}，长度 {length}，应力 {stress}）',
    'struct.settings.unitSystemToast':
      '结果显示单位：{label}（力 {force}，长度 {length}，应力 {stress}，弯矩 {moment}）',
    'struct.settings.unitSystemTitle':
      'SAP2000 式单位系统组合：力 / 长度 / 温度一起切换；应力、弯矩、线荷载、面荷载自动派生。只改显示，不改文档（文档固定 SI），也不需要重新求解。',
    'struct.settings.grid': '显示工作平面网格',
    'struct.settings.gridHelp': '在工作平面上显示网格，便于点画时捕捉。',
    'struct.settings.undeformed': '显示原始（与变形图叠加）',
    'struct.settings.undeformedHelp': '把原始叠在变形图上，便于比较。',
    'struct.settings.loads': '显示荷载箭头（集中力 / 均布 / 面荷载）',
    'struct.settings.loadsHelp': '显示集中力 / 均布 / 面荷载的方向箭头。',
    'struct.settings.labels': '显示信息标签（集中力数值等）',
    'struct.settings.labelsHelp': '在箭头旁显示集中力数值等信息。',
    'struct.settings.supports': '显示支座符号',
    'struct.settings.supportsHelp': '在支座节点显示约束符号。',
    'struct.settings.releases': '显示端部释放标记',
    'struct.settings.releasesHelp': '在框架有释放的端部显示绿色圆锥（尖端与杆端重合，锥底朝杆内；不区分释放了哪个自由度）。',
    'struct.settings.gravity': '显示自重箭头（体积力，按相对重量）',
    'struct.settings.gravityHelp': '按相对重量显示自重箭头（体积力）。',
    'struct.settings.resultView': '结果视图',
    'struct.settings.colorByGroupHelp':
      '用显式编组的显示颜色给构件着色（未分组用默认色）。只在原始视图生效；结果视图保留自己的色阶。',
    // P153：着色方式下拉。材料 / 截面没有持久颜色字段，按 id 生成；分组优先用
    // 组属性里的颜色，没有时也生成确定性颜色。
    'struct.settings.colorMode': '着色方式',
    'struct.settings.colorModeHelp':
      '只在原始视图生效，切换不重新求解。材料 / 截面按 id 生成确定性颜色（定义上若将来有 color 字段则优先）；分组优先用组属性颜色。结果视图保留自己的色阶。',
    'struct.color.material-fallback': '材料 #{id}',
    'struct.color.frame-section-fallback': '框架截面 #{id}',
    'struct.color.surface-section-fallback': '面截面 #{id}',
    'struct.color.frame-section-name': '框架截面：{name}',
    'struct.color.surface-section-name': '面截面：{name}',
    'struct.color.solid-section-name': '体块截面：{name}',
    'struct.color.solid-section-fallback': '体块截面 #{id}',
    'struct.color.type.frame': '框架构件',
    'struct.color.type.vertical': '竖向构件',
    'struct.color.type.horizontal': '水平构件',
    'struct.color.type.diagonal': '斜向构件',
    'struct.color.type.surface': '面构件',
    'struct.color.type.solid': '体块',
    'struct.color.type.link': '连接',
    'struct.settings.resultViewHelp': '只切换显示，不重新求解。',
    // 设置「显示」分区：对象捕捉（2026-12-05）。默认开、网格关、半径 10 px。
    'struct.settings.snap': '对象捕捉',
    'struct.settings.snapHelp':
      '鼠标靠近节点 / 构件端点 / 构件中点 / 轴线端点 / 轴线中点 / 圆心 / 象限点 / 轴线交点时显示标记；点选时优先选中节点，绘制时用捕捉点作为输入点。',
    'struct.settings.snapEnabled': '开启对象捕捉',
    'struct.settings.snapEnabledHelp': '关闭后恢复原来的射线拾取，也不显示捕捉标记。',
    'struct.settings.snapGrid': '吸附到网格',
    'struct.settings.snapGridHelp':
      '开启后绘制落点按网格间距取整；关闭时用光标在工作平面上的原始落点（与 CAD3D 同一口径）。',
    'struct.settings.snapGridSpacing': '网格间距',
    'struct.settings.snapGridSpacingHelp': '只影响捕捉取整，不改变工作平面网格的显示密度。',
    'struct.settings.snapGridSpacingToast': '网格间距：{spacing} m',
    'struct.settings.snapRadius': '捕捉半径',
    'struct.settings.snapRadiusHelp': '屏幕像素半径（5–30）：缩放后手感不变。',
    'struct.settings.snapRadiusToast': '捕捉半径：{radius} px',
    'struct.settings.snapKindsHelp':
      '关掉的类型不再生成标记与吸附点；轴线交点按采样折线近似（标记带「≈」），构件交点尚未实现。',

    // ── 3D 点画：提示条 / 拒绝原因 ────────────────────────────────────
    'struct.draw.no-snap': "没有捕捉到工作平面上的点：请把光标移到网格或构件上，或旋转视角",
    'struct.draw.no-snap-short': "没有捕捉到工作平面上的点",
    'struct.draw.zero-length': "终点与起点重合（长度 0）：请点另一个位置",
    'struct.draw.surface-duplicate': "这个角点与已点的角点落在同一位置（节点容差内）：请点另一个位置",
    'struct.draw.surface-need-three': "面构件至少需要 3 个角点：请继续点取，或按 Esc 取消",
    'struct.draw.surface-behavior-triangle': "三角面不能使用张拉膜（tension-membrane）；请改为壳 / 板 / 膜 / 只导荷，或继续点第 4 个角点",
    'struct.draw.failed': "操作失败",
    'struct.draw.prompt.node': "点取孤立节点位置（Esc / 右键取消）",
    'struct.draw.prompt.node-hint': "孤立节点只作绘图锚点：不参与分析；连上构件后可到「指定」里给它加支座",
    'struct.draw.prompt.start': "点取构件起点（Esc / 右键取消）",
    'struct.draw.prompt.cable-start': "点取索的起点（Esc / 右键取消）",
    'struct.draw.prompt.start-hint': "吸附优先级：端点 > 节点 > 中点 > 网格",
    'struct.draw.prompt.confirm': "正在创建构件…",
    'struct.draw.prompt.confirm-hint': "等待服务端返回",
    'struct.draw.prompt.end': "点取构件终点（Esc / 右键取消）",
    'struct.draw.prompt.end-hint': "移动光标预览长度",
    'struct.draw.prompt.length': "长度 {length}",
    'struct.draw.prompt.surface-start': "点取第 1 个角点（这个面最多 {count} 个角点；Esc 取消）",
    'struct.draw.prompt.surface-hint-triangle': "依次点 3 个角点，自动成三角面",
    'struct.draw.prompt.surface-hint-quad': "点 3 个角点后按 Enter 成三角面，或再点第 4 个成四角面",
    'struct.draw.prompt.surface-next': "已点 {picked} / {count} 个角点：点取第 {slot} 个角点",
    'struct.draw.prompt.surface-enter-triangle': "已点 3 个角点：Enter 完成三角面，或继续点第 4 个成四角面",
    'struct.draw.prompt.surface-enter-hint': "Enter 完成面（Esc 取消）",
    'struct.draw.prompt.surface-confirm': "正在创建面构件…",
    'struct.draw.prompt.surface-confirm-hint': "等待服务端返回",

    // ── 视口：点画对话框 / 提示条 / 图例 ──────────────────────────────
    'struct.viewport.not-mounted': "视口尚未挂载，无法开始绘制",
    'struct.viewport.view.deformation': "变形",
    'struct.viewport.view.stress': "应力 / 利用率",
    'struct.viewport.view.none': "原始",
    'struct.viewport.workplane.title': "工作平面上的世界坐标",
    'struct.viewport.axesToggle': "轴网",
    'struct.viewport.axesToggle.show': "显示轴网",
    'struct.viewport.axesToggle.hide': "隐藏轴网",
    'struct.viewport.axesToggle.shown': "已显示轴网",
    'struct.viewport.axesToggle.hidden': "已隐藏轴网",
    'struct.viewport.workplane.xz': "世界 XZ（立面）",
    'struct.viewport.workplane.yz': "世界 YZ（侧立面）",
    'struct.viewport.workplane.xy': "世界 XY（Z = {z}）",
    'struct.viewport.cursor.parallel': "视线与工作平面平行，旋转视角",
    'struct.viewport.member.dialog-title': "新建框架",
    'struct.viewport.cable.dialog-title': "新建索",
    'struct.viewport.member.kind-frame': "框架",
    'struct.viewport.member.kind-cable': "索",
    'struct.viewport.field.type': "类型",
    'struct.viewport.field.section': "截面",
    'struct.viewport.field.material': "材料",
    'struct.viewport.field.prestrain': "预应变 ε0",
    'struct.viewport.field.length': "长度（m）",
    'struct.viewport.member.prestrain-invalid': "预应变 ε0 必须是有限数且 > −1（负值 = 预张）。",
    'struct.viewport.member.no-defs': "当前文档缺少截面定义：请先在「框架与索 → 截面」新建，再回来确定。",
    'struct.viewport.member.no-document': "结构文档尚未载入，无法创建构件",
    'struct.viewport.member.length-positive': "长度必须是正数（米）",
    'struct.viewport.member.zero-length': "起点与终点重合，无法确定方向",
    'struct.viewport.member.select-defs': "请选择截面与材料（当前文档缺定义时需先到「编辑」页新建）",
    'struct.viewport.member.create-failed': "创建框架失败：{message}",
    'struct.viewport.member.created-id': "已创建框架 #{id}（继续绘制；Esc 或关闭浮窗结束）",
    'struct.viewport.member.created': "已创建框架（继续绘制）",
    'struct.viewport.cable.create-failed': "创建索失败：{message}",
    'struct.viewport.cable.created-id': "已创建索 #{id}（继续绘制；Esc 或关闭浮窗结束）",
    'struct.viewport.cable.created': "已创建索（继续绘制）",
    'struct.viewport.surface.dialog-title': "新建面构件",
    'struct.viewport.surface.shape': "{count} 个角点",
    'struct.viewport.surface.area': "面积 {area} m²",
    'struct.viewport.surface.section': "面截面",
    'struct.viewport.surface.material': "材料",
    'struct.viewport.surface.behavior': "面行为",
    'struct.viewport.surface.name': "名称（可选）",
    'struct.viewport.surface.behavior-shell': "壳（shell）",
    'struct.viewport.surface.behavior-plate': "板（plate）",
    'struct.viewport.surface.behavior-membrane': "膜（membrane）",
    'struct.viewport.surface.behavior-tension-membrane': "张拉膜（只拉，tension-membrane）",
    'struct.viewport.surface.behavior-none': "只导荷（none）",
    'struct.viewport.surface.no-document': "结构文档尚未载入，无法创建面构件",
    'struct.viewport.surface.no-defs': "当前文档缺少面截面定义：请先到「编辑」页新建，再回来继续。",
    'struct.viewport.surface.select-defs': "请选择面截面（当前文档缺定义时需先到「编辑」页新建）",
    'struct.viewport.surface.create-failed': "创建面构件失败：{message}",
    'struct.viewport.surface.created-id': "已创建面构件 #{id}（继续绘制；Esc 或关闭浮窗结束）",
    'struct.viewport.surface.created': "已创建面构件（继续绘制）",
    'struct.viewport.surface.readout': "面积 {area} m² · {count} 个角点",
    'struct.viewport.auto-surface.dialog-title': "自动成面",
    'struct.viewport.auto-surface.summary': "已选 {members} 根框架，识别到 {total} 个面（三角形 {triangles}、四边形 {quads}）",
    'struct.viewport.auto-surface.generate': "生成",
    'struct.viewport.auto-surface.generating': "正在批量生成 {total} 个面…",
    'struct.viewport.auto-surface.history-label': "自动成面 {count} 个面",
    'struct.viewport.auto-surface.created': "已批量生成 {count} 个面（三角形 {triangles}、四边形 {quads}）",
    'struct.viewport.auto-surface.created-reversed': "已批量生成 {count} 个面（三角形 {triangles}、四边形 {quads}），其中 {reversed} 个已自动反转局部轴",
    'struct.viewport.auto-surface.reverse-failed': "已生成 {count} 个面，但自动反转局部轴失败：{message}",
    'struct.viewport.auto-surface.failed': "自动成面失败：{message}",
    'struct.viewport.auto-surface.no-document': "结构文档尚未载入，无法自动成面",
    'struct.viewport.auto-surface.no-selection': "请先选中框架构件，再使用自动成面",
    'struct.viewport.auto-surface.need-frames': "请至少选中 3 根框架构件",
    'struct.viewport.auto-surface.no-cycles': "所选框架构件未围成三角形或四边形环",
    'struct.viewport.auto-surface.unavailable': "当前环境不支持自动成面",
    'struct.viewport.auto-surface.name-hint': "名称会用于本次生成的全部 {count} 个面；留空则不写名称",
    'struct.viewport.support.legend-title': "支座自由度",
    'struct.viewport.support.legend-translation': "箭头=平动固定",
    'struct.viewport.support.legend-rotation': "环=转动固定",
    'struct.viewport.support.legend-spring': "锯齿=弹簧",
    'struct.viewport.node.create-failed': "创建孤立节点失败：{message}",
    'struct.viewport.node.created': "已创建孤立节点 ({coords})；继续点击可再加，Esc 退出",
    'struct.viewport.request-failed': "请求失败（服务端没有给出原因）",
    'struct.viewport.network-failed': "网络请求失败：{message}",
    'struct.viewport.done': "操作完成",
    'struct.viewport.unknown-draw-mode': "未知绘制模式：{mode}",
    'struct.viewport.no-document': "文档尚未载入：请先打开一个工作区，等结构快照到达后再绘制",
    'struct.viewport.draw-not-changed': "绘制模式未切换",
    'struct.viewport.draw-exited': "已退出绘制态",
    'struct.viewport.draw-entered': "已进入绘制态（Esc 取消）",
    'struct.viewport.delete-none': "没有选中构件可删除：先在画布上点选或框选",
    'struct.viewport.delete-done': "已删除 {count} 个构件",
    // 批量释放支座仍是 N 个请求共用 historyGroup（服务端记一步）；批量删除
    // 已改走一条 batch-remove 事务（P358），不再用 historyGroup。
    'struct.viewport.delete-nothing': "没有选中可删除的对象：先在画布上点选或框选",
    'struct.viewport.delete-surface-none': "没有选中面可删除：先在画布上点选或框选",
    'struct.viewport.delete-surface-done': "已删除 {count} 块面",
    'struct.viewport.delete-axes-done': "已删除 {count} 条轴线",
    'struct.viewport.delete-surface-dangling': "删除面后，{count} 条连接的端点不再被任何构件 / 面引用（删除已执行，未阻止）：\n{list}",
    'struct.viewport.delete-link-done': "已删除连接 #{id}（Ctrl+Z 撤销）",
    'struct.viewport.delete-isolated-done': "已删除孤立节点 #{id}（Ctrl+Z 撤销）",
    'struct.viewport.delete-isolated-batch-done': "已删除 {count} 个孤立节点（Ctrl+Z 撤销）",

    // ── 删除（含引用）的确认与明细（P52）──────────────────────────────
    // 有引用时先弹确认框列出"会一并删掉什么"；确认后用同一条级联命令删除。
    // 每条引用一行，按「荷载 / 时程荷载 / 支座」的顺序分组。
    'struct.viewport.delete-ref-pattern-load': "荷载：{pattern} · {kind}",
    'struct.viewport.delete-ref-time-series': "荷载：时程荷载（工况 {case}，第 {index} 条，自由度 {dof}）",

    'struct.viewport.delete-kind.member': "框架",
    'struct.viewport.delete-kind.surface': "面",
    'struct.viewport.delete-confirm-title-one': "删除{kind} {label}，会一并删除 {count} 处引用（单步撤销可全部恢复）：",
    'struct.viewport.delete-confirm-title-many': "删除 {members} 个{kind}，会一并删除 {count} 处引用（Ctrl+Z 一次撤销全部）：",
    'struct.viewport.delete-confirm-note-unreferenced': "另有 {count} 个无引用的{kind}会直接删除。",
    'struct.viewport.delete-cancelled': "已取消删除，文档未改动",
    'struct.viewport.delete-refs-failed': "无法读取删除前要一并删除的引用清单：\n{list}\n为避免误删，未做任何写入。",
    'struct.viewport.delete-rollback': "批量删除失败，整批已回滚（{count} 个对象一个都没删）：\n{list}",
    'struct.viewport.delete-done-cascade': "已删除 {count} 个构件（含 {references} 处引用）",
    'struct.viewport.delete-surface-done-cascade': "已删除 {count} 块面（含 {references} 处引用）",
    'struct.load.kind.nodal': "结点荷载",
    'struct.load.kind.line': "线荷载",
    'struct.load.kind.surface': "面荷载",
    'struct.load.kind.temperature': "温度荷载",
    'struct.load.kind.unknown': "种类为 {kind} 的荷载",
    'struct.viewport.box.window': "窗口选择",
    'struct.viewport.box.crossing': "交叉选择",
    'struct.viewport.box.selected': "{mode} · 选中 {parts}",
    'struct.viewport.box.selectedAxes': '{mode} · 选中 {count} 条轴线',
    'struct.viewport.selection.members': "{count} 个构件",
    'struct.viewport.selection.nodes': "{count} 个节点",
    'struct.viewport.selection.summary': "已选 {parts}",
    // 隐藏数量与"选中了隐藏构件"的提示：HUD 常驻显示，`show-all` 后消失。
    'struct.viewport.hidden.summary': "已隐藏 {count} 个构件",
    'struct.viewport.hidden.selected': "其中 {count} 个不可见但仍可编辑",
    'struct.viewport.menu.select-endpoints': "选择构件端点",
    'struct.viewport.select-endpoints-done': "已选择 {count} 个构件端点",
    'struct.viewport.select-endpoints-none': "选中的构件端点都已在选择集中",
    'struct.viewport.menu.delete-member': "删除框架",
    'struct.viewport.menu.delete-surface': "删除面",
    'struct.viewport.menu.delete-link': "删除连接",
    'struct.viewport.menu.delete-isolated': "删除孤立节点",
    'struct.viewport.menu.delete-axis': "删除轴线",
    'struct.viewport.menu.none': "未选中对象：先在画布上点选或框选",
    'struct.viewport.menu.derived-node': "该节点由构件或面派生，不能单独删除；删除相邻的构件或面即可",
    // ── 变形着色（色标 + 数据异常提示） ──────────────────────────────
    // 这些是"用户会读到"的数值说明，必须随语言切换；色标标题/退化说明在
    // `deformation-contour.js` 里通过 `t()` 求值。视口 HUD 不再写变形云图的
    // 描述性长说明（用户要求），只保留数据异常提示与右侧色标。
    // 选项文案由「结果」页「着色」下拉（order 14）与色标共用；局部三向暂不
    // 出现（当前文档没有结点局部轴实体，见 view-commands.js 的注释）。
    'struct.contour.menu.magnitude': '位移矢量长度',
    'struct.contour.menu.ux': '全局 Ux',
    'struct.contour.menu.uy': '全局 Uy',
    'struct.contour.menu.uz': '全局 Uz',
    'struct.contour.title.magnitude': '位移矢量长度 |u| ({unit})',
    'struct.contour.title.ux': '位移 全局 Ux ({unit})',
    'struct.contour.title.uy': '位移 全局 Uy ({unit})',
    'struct.contour.title.uz': '位移 全局 Uz ({unit})',
    'struct.contour.component.title': '振型 φ（主方向分量）（归一化）',
    'struct.contour.degenerate.magnitude': '位移全为 0',
    'struct.contour.degenerate.component': '振型主方向分量全为 0',
    'struct.contour.degenerate.symmetric': '{symbol} 全为 0',
    'struct.contour.max': '最大 {value}',
    'struct.viewport.deformation.no-values': '变形云图：无法从位移数组取结点{symbol}（自由度或长度不合法），本条只画橙色变形线、不做数值着色',
    // P313：荷载箭头按量值着色后的右缘色条（相对量值；见 viewport 注释）。
    'struct.viewport.loadLegend.title': '荷载量值（各类归一）',
    'struct.viewport.loadLegend.point': '点 {value}',
    'struct.viewport.loadLegend.line': '线 {value}',
    'struct.viewport.loadLegend.surface': '面 {value}',
    'struct.viewport.loadLegend.gravity': '自重按相对重量',
    'struct.viewport.stress.title': '利用率 / 应力',
    'struct.viewport.stress.title-unit': '利用率 / 应力 ({unit})',
    // 框架应力云图：标题/脚注写清口径；空态/错误不画假云图。
    'struct.viewport.frameStress.title': '框架应力 · {component} ({unit})',
    'struct.viewport.frameStress.note':
      '框架截面平均剪应力 |V|/A_s，不含扭转与翼缘局部剪应力；文档单位 Pa，按当前单位系统显示为 {unit}',
    'struct.viewport.frameStress.degenerate': '当前分量全为 0',
    'struct.viewport.frameStress.loading': '框架应力：正在读取…',
    'struct.viewport.frameStress.empty': '框架应力：当前工况没有可显示的框架应力数据',
    'struct.viewport.frameStress.error': '框架应力：{message}',
    'struct.viewport.frameStress.no-members':
      '框架应力：模型里没有可着色的框架构件（跳过 {skipped} 个单元）',
    // ADR-0075：含 RSA 的组合包络用 governing 支显示，不能冒充单一时刻受力状态。
    'struct.viewport.envelope.deformation-note':
      '组合包络（逐分量取最不利）— 不代表单一时刻受力状态',
    'struct.viewport.envelope.force-note':
      '内力图按组合包络 governing 支绘制（逐分量取最不利），不代表单一时刻受力状态',
    'struct.viewport.spectrum.no-deformation':
      '反应谱工况只有正幅值，不显示缩放变形；带符号包络请选择含反应谱的组合工况',
    'struct.viewport.spectrum.no-force-diagram':
      '反应谱工况只提供端力幅值表，不画带符号内力图；幅值见结果面板 / 结果表',
    // ── 通用结果云图（P326；由其它插件注册 provider）──────────────────
    'struct.viewport.resultColor.no-provider':
      '结果云图：没有已注册的结果提供者（启用对应插件后这里会出现按钮）',
    'struct.viewport.resultColor.empty': '结果云图：{label} 暂无可用的结果',
    'struct.viewport.resultColor.degenerate': '当前结果没有可着色的范围（所有构件为同一数值）',
    'struct.viewport.resultColor.surfaces': '面 / 体块不参与按构件的结果云图（只按框架构件着色）',
    'struct.viewport.resultColor.hover': '构件 #{member} · {label} {value}{detail}',
    'struct.viewport.resultColor.hover-none': '构件 #{member}：该构件没有结果值',
    'struct.viewport.resultColor.selected': '选中构件 #{member} · {label} {value}{detail}',
    'struct.viewport.resultColor.station': '站 {station}',
    'struct.viewport.mode.legend-title': '振型（归一化）· 按 {symbol} 着色',
    'struct.viewport.mode.positive': '正',
    'struct.viewport.mode.negative': '负',
    'struct.viewport.mode.note': '第 {order} 阶 · {hz} · 归一化幅度，无量纲',
    'struct.viewport.buckling.legend-title': '屈曲模态（归一化）· 按 {symbol} 着色',
    'struct.viewport.buckling.note': '第 {order} 阶 · λ = {factor} · 归一化幅度，无量纲',

    // ── 结果页「变形与模态」：放大 / 着色（P72） ──────────────────────
    'struct.result.scaleMode.auto': '自适应（自动计算）',
    'struct.result.scaleMode.custom': '用户指定：×{scale}',
    'struct.result.scaleMode.title.auto': '放大：自适应 ×{scale}',
    'struct.result.scaleMode.title.custom': '放大：×{scale}（用户指定）',
    'struct.result.scaleMode.disabled': '放大只作用于变形视图；振型按最大幅值归一化',
    'struct.result.scaleMode.autoToast': '变形放大：自适应',
    'struct.result.scaleMode.applied': '变形放大：×{scale}（用户指定）',
    'struct.result.scaleMode.no-dialog': '当前宿主没有提供对话框入口，无法指定变形放大倍数',
    'struct.result.scaleMode.dialog.title': '指定变形放大倍数',
    'struct.result.scaleMode.dialog.label': '放大倍数（1 = 真实位移）',
    'struct.result.scaleMode.dialog.hint': '自适应按包围盒对角线的 8% 与最大位移自动计算；输入 1 表示真实比例。',
    'struct.result.scaleMode.dialog.invalid': '请输入大于 0 的有限数',
    'struct.result.contour.title': '着色：{label}',
    'struct.result.contour.toast': '着色：{label}',
    'struct.result.contour.disabled': '着色只作用于变形与振型',

    'struct.viewport.loading': "正在加载模型…",
    'struct.viewport.legend.original': "原始",
    'struct.viewport.legend.group-title': "按组着色",
    'struct.viewport.legend.group-ungrouped': "未分组按默认色",
    'struct.viewport.legend.group-none': "没有编组设色：在编组的属性里选择颜色",
    'struct.viewport.legend.group-more': "另有 {count} 个编组",
    // P153：非结果视图的着色图例（每种模式一个标题；分组沿用旧标题）。
    'struct.viewport.legend.color-title.material': "按材料着色",
    'struct.viewport.legend.color-title.section': "按截面着色",
    'struct.viewport.legend.color-title.type': "按对象类型着色",
    'struct.viewport.legend.color-none': "当前着色方式没有可着色的对象",
    'struct.viewport.legend.color-more': "另有 {count} 项",
    'struct.viewport.legend.color-unmatched.material': "未指定材料的构件按默认色（{count} 根）",
    'struct.viewport.legend.color-unmatched.section': "未指定截面的构件按默认色（{count} 根）",
    'struct.viewport.legend.color-unmatched.type': "未识别类型的构件按默认色（{count} 根）",
    'struct.viewport.legend.color-unmatched.group': "未分组按默认色（{count} 根）",
    'struct.viewport.legend.deformation': "变形 · {scaleText} · 按 {symbol} 着色",
    'struct.viewport.legend.scale.auto': "放大 ×{scale}（自适应）",
    'struct.viewport.legend.scale.real': "放大 ×1（真实比例）",
    'struct.viewport.legend.scale.custom': "放大 ×{scale}（用户指定）",
    'struct.viewport.legend.mode': "振型（第 {order} 阶{extra}，按最大幅值归一化，按 {symbol} 着色）",
    'struct.viewport.legend.frequency': " · f = {hz} Hz",
    'struct.viewport.length-readout': "长度 {length}",
    'struct.viewport.rebuild-warning': "视口重建异常：{message}",
  },
  'en-US': {
    'struct.panel.viewport': 'Structural viewport', // needs-review
    'struct.group.members': 'Frame members', // needs-review
    'struct.group.draw': 'Draw', // needs-review
    'struct.group.surface-members': 'Surface members', // needs-review
    'struct.group.nodes-supports': 'Nodes', // needs-review
    'struct.group.deformation': 'Deformation & Modes', // needs-review
    'struct.group.internal-force': 'Frame internal forces', // needs-review
    'struct.group.stress': 'Surface stress', // needs-review
    'struct.group.frameStress': 'Frame stress', // needs-review
    'struct.group.resultColor': 'Result contour', // needs-review
    'struct.group.output': 'Output', // needs-review
    'struct.group.display': 'Display', // needs-review
    'struct.group.snap': 'Snap', // needs-review
    'struct.group.color': 'Coloring', // needs-review
    'struct.group.point': 'Point display', // needs-review
    'struct.group.frame': 'Frame display', // needs-review
    'struct.group.surface': 'Surface display', // needs-review
    'struct.group.view': 'View', // needs-review
    'struct.group.workplane': 'Work plane', // needs-review
    'struct.workplane.hint.xy': 'World XY (plan)', // needs-review
    'struct.workplane.hint.yz': 'World YZ (side elevation)', // needs-review
    'struct.workplane.hint.zx': 'World XZ (elevation; ZX plane)', // needs-review

    'struct.display.wire': 'Wireframe', // needs-review
    'struct.display.solid': 'Solid', // needs-review
    'struct.display.hidden': 'Hidden', // needs-review
    'struct.display.title': 'Display: {mode}', // needs-review
    'struct.view.frame.wire': 'Wire', // needs-review
    'struct.view.frame.solid': 'Solid', // needs-review
    'struct.view.frame.hidden': 'Hidden', // needs-review
    'struct.view.frame.toast': 'Frame display: {mode}', // needs-review
    'struct.view.noun.frame': 'frame', // needs-review
    'struct.view.points.show': 'Show', // needs-review
    'struct.view.points.hide': 'Hide', // needs-review
    'struct.view.points.toast': 'Point display: {mode}', // needs-review
    'struct.view.noun.points': 'points', // needs-review

    'struct.surface.wire': 'Wireframe', // needs-review
    'struct.surface.translucent': 'Translucent', // needs-review
    'struct.surface.filled': 'Filled', // needs-review
    'struct.surface.solid': 'Solid', // needs-review
    'struct.surface.hidden': 'Hidden', // needs-review
    'struct.surface.title': 'Surface display: {mode}', // needs-review

    'struct.view.showLoads': 'Show loads', // needs-review
    'struct.view.showLabels': 'Show labels', // needs-review
    'struct.view.showSupports': 'Show supports', // needs-review
    'struct.view.grid': 'Grid', // needs-review
    'struct.view.colorByGroup': 'Color by group', // needs-review
    'struct.view.colorByGroup.on': 'Coloring by group colors (members without a group keep the default color)', // needs-review
    'struct.view.colorByGroup.off': 'Restored the default coloring', // needs-review
    'struct.view.colorMode.default': 'Default (frame/surface)', // needs-review
    'struct.view.colorMode.material': 'By material', // needs-review
    'struct.view.colorMode.section': 'By section', // needs-review
    'struct.view.colorMode.type': 'By type', // needs-review
    'struct.view.colorMode.group': 'By group', // needs-review
    'struct.view.colorMode.toast': 'Colouring: {mode}', // needs-review
    'struct.view.perspective': 'Perspective', // needs-review
    'struct.view.elevation': 'Elevation', // needs-review
    'struct.view.plan': 'Plan', // needs-review
    'struct.view.projection': 'Projection', // needs-review
    'struct.view.projection.perspective': 'Perspective', // needs-review
    'struct.view.projection.orthographic': 'Orthographic', // needs-review
    'struct.view.projection.title': 'Projection: {mode}', // needs-review
    'struct.view.projection.toast': 'Projection: {mode}', // needs-review
    'struct.view.projection.hint': 'Switch between perspective and orthographic (parallel) projection while keeping the view direction and target', // needs-review
    'struct.view.projection.not-mounted': 'Projection unchanged (viewport is not mounted)', // needs-review
    'struct.view.screenshot': 'Screenshot', // needs-review
    'struct.view.screenshot.hint':
      'Save the current 3D view as PNG (camera, result legend/overlays included; side panel and ribbon excluded)', // needs-review
    'struct.view.screenshot.done': 'Screenshot saved: {filename}', // needs-review
    'struct.view.screenshot.doneBasic': 'Screenshot saved (3D canvas only; overlays unavailable): {filename}', // needs-review
    'struct.view.screenshot.failed': 'Screenshot failed: {reason}', // needs-review
    'struct.view.screenshot.not-mounted': 'Screenshot failed: 3D viewport is not mounted', // needs-review
    'struct.view.zoomFit': 'Zoom to fit', // needs-review
    'struct.view.workplane': 'Work plane: {label}', // needs-review
    'struct.view.workplane.not-mounted': 'Work plane unchanged (viewport is not mounted)', // needs-review
    'struct.view.displayMode.toast': 'Switched to {mode} display', // needs-review
    'struct.view.surfaceMode.toast': 'Surface display: {mode}', // needs-review
    'struct.group.solid': 'Solid display', // needs-review
    'struct.solid.show': 'Show', // needs-review
    'struct.solid.hidden': 'Hide', // needs-review
    'struct.view.solidMode.toast': 'Solid display: {mode}', // needs-review

    // P361: local coordinate axes display (u red / v green / w blue).
    // The tab already names the object; the title only says "local axes".
    'struct.view.localAxes.node': 'Local axes', // needs-review
    'struct.view.localAxes.frame': 'Local axes', // needs-review
    'struct.view.localAxes.surface': 'Local axes', // needs-review
    'struct.view.localAxes.solid': 'Local axes', // needs-review
    'struct.view.noun.nodeLocalAxes': 'node local axes', // needs-review
    'struct.view.noun.frameLocalAxes': 'frame local axes', // needs-review
    'struct.view.noun.surfaceLocalAxes': 'surface local axes', // needs-review
    'struct.view.noun.solidLocalAxes': 'solid local axes', // needs-review
    'struct.view.localAxes.node.hint':
      'Show u/v/w short lines (u red / v green / w blue); with no custom local axes they follow global X/Y/Z', // needs-review
    'struct.view.localAxes.frame.hint':
      'Show u/v/w short lines (u along i→j, v transverse, w vertical)', // needs-review
    'struct.view.localAxes.surface.hint':
      'Show u/v/w short lines (u along edge 1→2, v in-plane, w normal)', // needs-review
    'struct.view.localAxes.solid.hint':
      'Show u/v/w short lines (u along vertices 1→2, v in the base, w normal)', // needs-review
    'struct.view.perspective.done': 'Switched to perspective view', // needs-review
    'struct.view.elevation.done': 'Switched to elevation view', // needs-review
    'struct.view.plan.done': 'Switched to plan view', // needs-review
    'struct.view.no-model': 'No model to display', // needs-review
    'struct.view.zoomFit.done': 'Zoomed to fit', // needs-review
    'struct.view.no-zoom': 'No model to zoom to', // needs-review
    'struct.view.toggle.shown': 'Showing {label}', // needs-review
    'struct.view.toggle.hidden': 'Hiding {label}', // needs-review
    'struct.view.noun.loads': 'loads', // needs-review
    'struct.view.noun.labels': 'labels', // needs-review
    'struct.view.noun.supports': 'supports', // needs-review
    'struct.view.noun.releases': 'end releases', // needs-review
    'struct.view.noun.grid': 'grid', // needs-review
    'struct.view.axes': 'Axes', // needs-review
    'struct.view.axes.hint': 'Show document axis lines; combines with per-axis visibility and hide-selected, not saved in the document or undo', // needs-review
    'struct.view.noun.axes': 'axes', // needs-review
    'struct.view.noun.gravity': 'self-weight', // needs-review
    'struct.view.noun.undeformed': 'original', // needs-review
    'struct.view.noun.snap': 'object snap', // needs-review
    'struct.view.noun.snapEndpoint': 'endpoint snap', // needs-review
    'struct.view.noun.snapIntersection': 'intersection snap', // needs-review
    'struct.view.noun.snapNode': 'node snap', // needs-review
    'struct.view.noun.snapQuadrant': 'quadrant snap', // needs-review
    'struct.view.noun.snapCenter': 'center snap', // needs-review
    'struct.view.noun.snapMidpoint': 'midpoint snap', // needs-review
    'struct.view.noun.snapGrid': 'grid snap', // needs-review
    'struct.model.snap': 'Snap', // needs-review
    'struct.model.snap.enabled': 'Object snap on (radius {radius} px)', // needs-review
    'struct.model.snap.disabled': 'Object snap off: direct picking restored', // needs-review
    'struct.model.snap.grid': 'Grid', // needs-review
    'struct.model.snap.endpoint': 'Endpoint', // needs-review
    'struct.model.snap.intersection': 'Intersection', // needs-review
    'struct.model.snap.node': 'Node', // needs-review
    'struct.model.snap.quadrant': 'Quadrant', // needs-review
    'struct.model.snap.center': 'Center', // needs-review
    'struct.model.snap.midpoint': 'Midpoint', // needs-review
    'struct.model.snap.radius': 'Radius: {radius} px', // needs-review
    'struct.model.snap.kinds': 'Snap kinds', // needs-review
    'struct.model.snap.radiusLabel': 'Radius', // needs-review
    'struct.model.snap.radiusChanged': 'Snap radius: {radius} px', // needs-review
    'struct.status.snap.on': 'Snap on', // needs-review
    'struct.status.snap.off': 'Snap off', // needs-review
    'struct.status.snap.title': 'Object snap: click to open options (on/off, grid, kinds, radius)', // needs-review
    'struct.view.reset': 'Reset view', // needs-review
    'struct.view.reset.hint': 'Clear loads, deformation, force diagrams, contours, modes, buckling and time history; back to the original structure (F4)', // needs-review
    'struct.view.reset.done': 'View reset: original structure only', // needs-review
    'struct.view.reset.no-model': 'No model to reset', // needs-review
    // ── Loads page "Show loads" group (P304) ─────────────────────
    'struct.load.display.group': 'Show loads', // needs-review
    'struct.load.display.point': 'Show point loads', // needs-review
    'struct.load.display.frame': 'Show frame loads', // needs-review
    'struct.load.display.surface': 'Show surface loads', // needs-review
    'struct.load.display.noun.point': 'point loads', // needs-review
    'struct.load.display.noun.frame': 'frame loads', // needs-review
    'struct.load.display.noun.surface': 'surface loads', // needs-review
    'struct.load.display.pattern': 'Pattern: {pattern}', // needs-review
    'struct.load.display.pattern-all': 'All patterns', // needs-review
    'struct.load.display.pattern-none': '(no pattern)', // needs-review
    'struct.load.display.pattern.toast': 'Load pattern: {pattern}', // needs-review
    'struct.load.display.pattern.no-document': 'Structural workbench document not loaded', // needs-review
    'struct.load.display.pattern.empty': 'The document has no load patterns', // needs-review
    'struct.load.display.direction-title': 'Direction', // needs-review
    'struct.load.display.direction.toast': 'Load direction filter: {direction}', // needs-review
    'struct.load.display.direction.all': 'All directions', // needs-review
    'struct.load.display.direction.gravity': 'Gravity', // needs-review
    'struct.load.display.direction.global': 'Global axes', // needs-review
    'struct.load.display.direction.local': 'Local axes', // needs-review
    'struct.view.hideSelected': 'Hide selected', // needs-review
    'struct.view.invert': 'Invert selection', // needs-review
    'struct.view.invert.done': 'Inverted selection: {count} member(s) selected', // needs-review
    'struct.view.invert.why': 'There are no visible members to invert', // needs-review
    'struct.view.isolate': 'Isolate selected', // needs-review
    'struct.view.isolate.done': 'Isolated selection: showing only {count} object(s)', // needs-review
    'struct.view.isolate.why': 'Select members, nodes, a link or axes to isolate first', // needs-review
    'struct.view.showSelected': 'Show last hidden', // needs-review
    'struct.view.showAll': 'Show all', // needs-review
    'struct.view.hideShow.no-selection': 'Select members, nodes, links or axis lines on the canvas or in the model tree first', // needs-review
    'struct.view.hideSelected.why': 'All selected members are already hidden', // needs-review
    'struct.view.hideSelected.done': 'Hidden {count} member(s)', // needs-review
    'struct.view.hideSelected.linksDone': 'Hidden {count} link(s)', // needs-review
    'struct.view.hideSelectedNodes.why': 'All selected nodes are already hidden', // needs-review
    'struct.view.hideSelectedNodes.done': 'Hidden {count} node(s)', // needs-review
    'struct.view.showSelectedNodes.why': 'None of the selected nodes are hidden', // needs-review
    'struct.view.showSelectedNodes.done': 'Showing {count} node(s)', // needs-review
    'struct.view.hideAxes.why': 'All selected axis lines are already hidden', // needs-review
    'struct.view.hideAxes.done': 'Hidden {count} axis line(s)', // needs-review
    'struct.view.showAxes.why': 'None of the selected axis lines are hidden', // needs-review
    'struct.view.showAxes.done': 'Shown {count} axis line(s)', // needs-review
    'struct.view.showAll.axesDone': 'Shown all axis lines ({count})', // needs-review
    'struct.view.showSelected.why': 'There is no previously hidden selection to show', // needs-review
    'struct.view.showSelected.done': 'Showing {count} previously hidden object(s)', // needs-review
    'struct.view.showAll.why': 'There are no hidden members, nodes or axis lines', // needs-review
    'struct.view.showAll.done': 'Showing all members ({count})', // needs-review
    'struct.view.showAll.nodesDone': 'Showing all nodes ({count})', // needs-review

    'struct.model.member': 'Frame', // needs-review
    'struct.model.cable': 'Cable', // needs-review
    'struct.model.node': 'Joint', // needs-review
    'struct.model.surface-triangle': 'Triangle surface', // needs-review
    'struct.model.surface-quad': 'Quad surface', // needs-review
    'struct.model.surface-auto': 'Auto surfaces', // needs-review
    'struct.model.drawing': 'Drawing', // needs-review

    'struct.lock.blocked': 'Model is locked: unlock to {action} (click “Unlock” at the far left of the status bar).', // needs-review
    'struct.lock.action.draw': 'draw members/joints/supports', // needs-review
    'struct.lock.action.delete': 'delete objects', // needs-review
    'struct.lock.action.drag': 'drag/move objects', // needs-review
    'struct.lock.action.duplicate': 'duplicate objects', // needs-review
    'struct.lock.action.link': 'create or edit links', // needs-review
    'struct.lock.action.isolate': 'create an isolated joint', // needs-review

    'struct.model.link': 'Link', // needs-review
    'struct.link.prompt.start': 'Pick link endpoint 1 (Esc / right-click to cancel)', // needs-review
    'struct.link.prompt.end': 'Pick link endpoint 2 (Esc / right-click to cancel)', // needs-review
    'struct.link.prompt.snap': 'Snap: endpoint > node > midpoint > grid', // needs-review
    'struct.link.prompt.stiffness': 'Creating link…', // needs-review
    'struct.prompt.cancel': 'Cancel Esc', // needs-review
    'struct.prompt.retry': 'Retry', // needs-review
    'struct.link.dialog.new': 'Link #new', // needs-review
    'struct.link.dialog.edit': 'Link #{id}', // needs-review
    'struct.link.dialog.properties': 'Link properties', // needs-review
    'struct.link.dialog.name': 'Name (optional)', // needs-review
    'struct.link.field.joint1': 'Endpoint 1 (joint id)', // needs-review
    'struct.link.field.joint2': 'Endpoint 2 (joint id)', // needs-review
    'struct.link.field.beta': 'Link Angle β (°)', // needs-review
    'struct.link.field.property': 'Link property', // needs-review
    'struct.link.field.axes': 'Explicit local axes (zero-length / grounded link)', // needs-review
    'struct.link.field.ground': 'Grounded (1 joint, j end grounded)', // needs-review
    'struct.link.field.property-none': '(none: use 6-stiffness shorthand)', // needs-review
    'struct.link.field.property-missing': 'Missing (#{id})', // needs-review
    'struct.link.note.property': 'Six-stiffness shorthand is ignored when a Link property is referenced; edit properties in the "Link property" dialog.', // needs-review
    'struct.link.panel.hint': 'Pick two endpoints to create a link; Esc or close the panel to stop drawing', // needs-review
    'struct.link.endpoint': 'Endpoint {index}: {target} {point}', // needs-review
    'struct.link.endpoint.grounded': 'Endpoint 2: grounded (j end)', // needs-review
    'struct.link.endpoint.node': 'Joint #{id}', // needs-review
    'struct.link.endpoint.isolated': 'Isolated point', // needs-review
    'struct.link.endpoint.member': 'Member #{id} {end} end', // needs-review
    'struct.link.endpoint.grid': 'Grid point', // needs-review
    'struct.link.endpoint.free': 'Free point', // needs-review
    'struct.link.field.translation': 'Translation stiffness', // needs-review
    'struct.link.field.rotation': 'Rotation stiffness', // needs-review
    'struct.link.note.zero': '0 = not connected in that direction; all zeros cannot be saved', // needs-review
    'struct.link.note.self': 'Self-connection at the same joint: stiffness contribution is zero', // needs-review
    'struct.link.summary.none': 'Not connected', // needs-review
    'struct.link.error.nonfinite':
      'Stiffness {axis} = {value} is not a finite number: NaN / Infinity makes the global stiffness matrix NaN or infinite; use a finite non-negative value (0 = component not connected).', // needs-review
    'struct.link.error.negative':
      'Stiffness {axis} cannot be negative (actual {value}): a negative stiffness drives self-excited instability; all 6 components must be ≥ 0.', // needs-review
    'struct.link.error.allZero':
      'All 6 stiffness values are 0: this link connects no degree of freedom (the same as not building it). Give at least one non-zero component.', // needs-review
    'struct.link.error.count': 'Stiffness must be exactly 6 numbers (UX / UY / UZ / RX / RY / RZ).', // needs-review
    'struct.link.error.positions':
      'Link endpoint positions are missing or invalid: two finite 3D points (m) are required.', // needs-review
    'struct.link.error.idInvalid': 'Link id must be a positive integer.', // needs-review
    'struct.link.error.beta': 'Link Angle β must be a finite number (degrees).', // needs-review
    'struct.link.error.axes': 'Explicit local axes x / y must each be 3 finite direction components; leave all empty to omit.', // needs-review
    'struct.link.error.axes-zero': 'Explicit local axes x / y must be non-zero direction vectors.', // needs-review
    'struct.link.error.axes-parallel': 'Explicit local axes x and y must not be parallel (z = x × y is undefined).', // needs-review
    'struct.link.error.groundJoints': 'A grounded link has exactly 1 joint (j end grounded).', // needs-review
    'struct.link.error.joints': 'Endpoint joint ids must be positive integers; a grounded link needs endpoint 1 only.', // needs-review
    'struct.link.error.stiffness-required': 'Six stiffness values are required when no Link property is referenced.', // needs-review
    'struct.link.error.property-invalid': 'Link property id must be a non-empty string or null (clear reference).', // needs-review
    'struct.link.error.saveFailed': 'Failed to save link: {reason}', // needs-review
    'struct.link.error.deleteFailed': 'Failed to delete link: {reason}', // needs-review
    'struct.link.created': 'Created link #{id} (keep drawing; Esc or close the panel to finish)', // needs-review
    'struct.link.updated': 'Updated link #{id}', // needs-review
    'struct.link.deleted': 'Deleted link #{id} (Ctrl+Z to undo)', // needs-review

    'struct.result.none': 'Original', // needs-review
    'struct.result.deformation': 'Deformed', // needs-review
    'struct.result.need-solve': 'No results yet: run the solve from the Analysis tab first', // needs-review
    'struct.result.stress': 'Stress', // needs-review
    'struct.frameStress.component.axial': 'Axial stress', // needs-review
    'struct.frameStress.component.shearV': 'Shear stress in v', // needs-review
    'struct.frameStress.component.shearW': 'Shear stress in w', // needs-review
    'struct.frameStress.component.vonMises': 'von Mises stress', // needs-review
    'struct.result.orderStep': 'Mode / step', // needs-review
    'struct.result.option.deformationFinal': 'Deformed (final state)', // needs-review
    'struct.result.option.deformationStep': 'Deformed step {n} · t = {t} s', // needs-review
    'struct.result.option.mode': 'Mode shape {n}', // needs-review
    'struct.result.option.modeHz': 'Mode shape {n} · {f} Hz', // needs-review
    'struct.result.option.bucklingMode': 'Buckling mode {n}', // needs-review
    'struct.result.option.bucklingModeFactor': 'Buckling mode {n} · λ = {factor}', // needs-review
    'struct.result.option.nonlinearStep': 'Load step {n} · λ = {factor}', // needs-review
    'struct.result.option.nonlinearStepNoFactor': 'Load step {n}', // needs-review
    'struct.result.option.spectrumAmplitude': 'Amplitude / envelope', // needs-review
    'struct.result.option.envelope': 'Envelope (component-wise worst case)', // needs-review
    'struct.result.reason.response-spectrum-no-deformation':
      'Response-spectrum cases only provide positive amplitudes (displacement / end forces / reactions) and no signed deformation; choose a combination containing the spectrum for signed envelopes', // needs-review
    'struct.result.reason.response-spectrum-no-stress':
      'Response-spectrum cases do not provide stress / von Mises stress (only displacement, end-force and reaction amplitudes)', // needs-review
    'struct.result.reason.envelope-no-stress':
      'Combination envelopes (containing a response spectrum) do not provide stress / von Mises stress (use component min / max)', // needs-review
    'struct.result.stress-unavailable': 'Stress / von Mises stress is not available for this result type', // needs-review
    'struct.result.undeformed': 'Show original', // needs-review
    'struct.result.undeformed.shown': 'Original shown', // needs-review
    'struct.result.undeformed.hidden': 'Original hidden (deformed only)', // needs-review
    'struct.result.stepToast.time': 'Step {n} (t = {t} s)', // needs-review
    'struct.result.stepToast.nonlinear': 'Load step {n} (λ = {factor})', // needs-review
    'struct.result.table': 'Results table', // needs-review
    'struct.result.report': 'Report', // needs-review
    'struct.result.momentV': 'Bending M_v', // needs-review
    'struct.result.momentW': 'Bending M_w', // needs-review
    'struct.result.shearV': 'Shear V_v', // needs-review
    'struct.result.shearW': 'Shear V_w', // needs-review
    'struct.result.axial': 'Axial N', // needs-review
    'struct.result.torsion': 'Torsion T', // needs-review
    'struct.settings.resultView.none': 'Original (no results)', // needs-review
    'struct.settings.resultView.frameStress': 'Frame stress (coloured by section stress component)', // needs-review
    'struct.result.color.toast': 'Result contour: {label}', // needs-review
    'struct.settings.resultView.resultColor':
      'Result contour (coloured by a plugin-provided member result)', // needs-review
    'struct.settings.title': 'Display',
    'struct.settings.description': 'Affects local display only; does not modify the model.',
    'struct.settings.mode': 'Display mode (shortcut M)',
    'struct.settings.modeTitle':
      'Press M to toggle between wireframe and solid; select Hidden explicitly from the Frame Display ribbon menu. Does not change load, label, or support toggles.',
    'struct.settings.mode.wire': 'Wireframe (default, fast for large models)',
    'struct.settings.mode.solid': 'Solid (actual section dimensions)',
    'struct.settings.mode.hidden': 'Hidden (hide frames; keep nodes and surfaces)',
    'struct.settings.modeHelp': 'Wireframe is lighter; solid draws real section sizes.', // needs-review
    'struct.settings.surfaceMode': 'Surface display', // needs-review
    'struct.settings.surfaceModeTitle':
      'Wireframe draws outlines only; translucent draws semi-transparent faces; filled draws opaque faces without thickness; solid extrudes thickness; hidden hides surfaces while keeping data.',
    'struct.settings.surfaceModeHelp': 'Wireframe draws outlines only; translucent draws semi-transparent flat faces (the frame behind stays visible); filled draws opaque flat faces (no thickness, displacement-coloured in deformation views); solid extrudes the slab thickness; hidden draws nothing while keeping the data and model tree.', // needs-review
    'struct.settings.unitSystem': 'Result display units',
    'struct.settings.unitSystemHelp':
      'All result tables, force and deformation plots, contours, load values, and steel design results convert to this unit system.',
    'struct.settings.unitSystemOption': '{label} (force {force}, length {length}, stress {stress})',
    'struct.settings.unitSystemToast':
      'Display units: {label} (force {force}, length {length}, stress {stress}, moment {moment})',
    'struct.settings.unitSystemTitle':
      'SAP2000-style unit preset: switches force, length, and temperature together while deriving stress, moment, and line/surface loads. Display only; document stays in SI without re-solving.',
    'struct.settings.grid': 'Show work-plane grid',
    'struct.settings.gridHelp': 'Show the work-plane grid for picking and snapping.', // needs-review
    'struct.settings.undeformed': 'Show undeformed overlay',
    'struct.settings.undeformedHelp': 'Overlay the original on the deformation plot.', // needs-review
    'struct.settings.loads': 'Show load arrows (point / line / surface)',
    'struct.settings.loadsHelp': 'Show arrows for point, distributed and surface loads.', // needs-review
    'struct.settings.labels': 'Show value labels (load magnitudes, etc.)',
    'struct.settings.labelsHelp': 'Show load magnitudes beside the arrows.', // needs-review
    'struct.settings.supports': 'Show support symbols',
    'struct.settings.supportsHelp': 'Show restraint symbols at supported nodes.', // needs-review
    'struct.settings.releases': 'Show frame release indicators',
    'struct.settings.releasesHelp': 'Show a green cone with its tip on each frame end that has a release; the cone opens into the member (the released degree of freedom is not distinguished).', // needs-review
    'struct.settings.gravity': 'Show self-weight arrows (relative body force)',
    'struct.settings.gravityHelp': 'Show self-weight arrows (body force) by relative weight.', // needs-review
    'struct.settings.resultView': 'Result view',
    'struct.settings.colorByGroupHelp': 'Color members by the display color of their explicit group (ungrouped members keep the default color). Only applies to the original view; result views keep their own color scales.', // needs-review
    'struct.settings.colorMode': 'Colouring', // needs-review
    'struct.settings.colorModeHelp': 'Applies to the original view only and never re-solves. Materials and sections get deterministic colours from their ids (a future valid colour field on the definition wins); groups prefer their display colour. Result views keep their own colour scales.', // needs-review
    'struct.color.material-fallback': 'Material #{id}', // needs-review
    'struct.color.frame-section-fallback': 'Frame section #{id}', // needs-review
    'struct.color.surface-section-fallback': 'Surface section #{id}', // needs-review
    'struct.color.frame-section-name': 'Frame section: {name}', // needs-review
    'struct.color.surface-section-name': 'Surface section: {name}', // needs-review
    'struct.color.solid-section-name': 'Solid section: {name}', // needs-review
    'struct.color.solid-section-fallback': 'Solid section #{id}', // needs-review
    'struct.color.type.frame': 'Frame members', // needs-review
    'struct.color.type.vertical': 'Vertical members', // needs-review
    'struct.color.type.horizontal': 'Horizontal members', // needs-review
    'struct.color.type.diagonal': 'Diagonal members', // needs-review
    'struct.color.type.surface': 'Surface members', // needs-review
    'struct.color.type.solid': 'Solids', // needs-review
    'struct.color.type.link': 'Links', // needs-review
    'struct.settings.resultViewHelp': 'Changes the view only; it does not re-solve.', // needs-review
    'struct.settings.snap': 'Object snap', // needs-review
    'struct.settings.snapHelp':
      'Shows a marker near nodes / member endpoints / member midpoints / axis endpoints / axis midpoints / centers / quadrants / axis intersections; clicking selects the node, drawing uses the snapped point.', // needs-review
    'struct.settings.snapEnabled': 'Enable object snap', // needs-review
    'struct.settings.snapEnabledHelp':
      'When off, direct ray picking is restored and no snap marker is shown.', // needs-review
    'struct.settings.snapGrid': 'Snap to grid', // needs-review
    'struct.settings.snapGridHelp':
      'When on, drawing points are rounded to the grid; when off, the raw work-plane hit is used (same as CAD3D).', // needs-review
    'struct.settings.snapGridSpacing': 'Grid spacing', // needs-review
    'struct.settings.snapGridSpacingHelp':
      'Affects snap rounding only, not the work-plane grid display density.', // needs-review
    'struct.settings.snapGridSpacingToast': 'Grid spacing: {spacing} m', // needs-review
    'struct.settings.snapRadius': 'Snap radius', // needs-review
    'struct.settings.snapRadiusHelp': 'Screen-space radius in pixels (5–30), so the feel does not change with zoom.', // needs-review
    'struct.settings.snapRadiusToast': 'Snap radius: {radius} px', // needs-review
    'struct.settings.snapKindsHelp':
      'Disabled types produce no marker or snap point. Axis intersections are sampled-polyline approximations (marker shows ≈); member intersection snap is not implemented yet.', // needs-review

    'struct.draw.no-snap': "No point on the work plane was snapped: move the cursor onto the grid or a member, or rotate the view", // needs-review
    'struct.draw.no-snap-short': "No point on the work plane was snapped", // needs-review
    'struct.draw.zero-length': "The end coincides with the start (zero length): click another position", // needs-review
    'struct.draw.surface-duplicate': "This corner coincides with an already picked corner (within the node tolerance): pick another position", // needs-review
    'struct.draw.surface-need-three': "A surface needs at least 3 corners: keep picking, or press Esc to cancel", // needs-review
    'struct.draw.surface-behavior-triangle': "A triangular surface cannot use tension-membrane; choose shell / plate / membrane / loads-only, or pick a 4th corner", // needs-review
    'struct.draw.failed': "Operation failed", // needs-review
    'struct.draw.prompt.node': "Pick the isolated node position (Esc / right-click to cancel)", // needs-review
    'struct.draw.prompt.node-hint': "An isolated node is only a drawing anchor: it takes no part in analysis, and a support can be added only after a member connects to it", // needs-review
    'struct.draw.prompt.start': "Pick the member start (Esc / right-click to cancel)", // needs-review
    'struct.draw.prompt.cable-start': "Pick the cable start (Esc / right-click to cancel)", // needs-review
    'struct.draw.prompt.start-hint': "Snap priority: endpoint > node > midpoint > grid", // needs-review
    'struct.draw.prompt.confirm': "Creating member…", // needs-review
    'struct.draw.prompt.confirm-hint': "Waiting for the server", // needs-review
    'struct.draw.prompt.end': "Pick the member end point (Esc / right-click to cancel)", // needs-review
    'struct.draw.prompt.end-hint': "Move the cursor to preview the length", // needs-review
    'struct.draw.prompt.length': "Length {length}", // needs-review
    'struct.draw.prompt.surface-start': "Pick corner 1 (this surface accepts at most {count} corners; Esc cancels)", // needs-review
    'struct.draw.prompt.surface-hint-triangle': "Pick 3 corners in order; they form a triangle automatically", // needs-review
    'struct.draw.prompt.surface-hint-quad': "After 3 corners press Enter for a triangle, or pick a 4th for a quad", // needs-review
    'struct.draw.prompt.surface-next': "Picked {picked} / {count} corners: pick corner {slot}", // needs-review
    'struct.draw.prompt.surface-enter-triangle': "3 corners picked: Enter finishes a triangle, or pick a 4th for a quad", // needs-review
    'struct.draw.prompt.surface-enter-hint': "Enter finishes the surface (Esc cancels)", // needs-review
    'struct.draw.prompt.surface-confirm': "Creating surface member…", // needs-review
    'struct.draw.prompt.surface-confirm-hint': "Waiting for the server", // needs-review

    'struct.viewport.not-mounted': "The viewport is not mounted; drawing cannot start", // needs-review
    'struct.viewport.view.deformation': "Deformed", // needs-review
    'struct.viewport.view.stress': "Stress / utilization", // needs-review
    'struct.viewport.view.none': "Original", // needs-review
    'struct.viewport.workplane.title': "World coordinates on the work plane", // needs-review
    'struct.viewport.axesToggle': "Axis grid", // needs-review
    'struct.viewport.axesToggle.show': "Show axis grid", // needs-review
    'struct.viewport.axesToggle.hide': "Hide axis grid", // needs-review
    'struct.viewport.axesToggle.shown': "Axis grid shown", // needs-review
    'struct.viewport.axesToggle.hidden': "Axis grid hidden", // needs-review
    'struct.viewport.workplane.xz': "World XZ (elevation)", // needs-review
    'struct.viewport.workplane.yz': "World YZ (side elevation)", // needs-review
    'struct.viewport.workplane.xy': "World XY (Z = {z})", // needs-review
    'struct.viewport.cursor.parallel': "The view direction is parallel to the work plane; rotate the view", // needs-review
    'struct.viewport.member.dialog-title': "New frame", // needs-review
    'struct.viewport.cable.dialog-title': "New cable",
    'struct.viewport.member.kind-frame': "Frame", // needs-review
    'struct.viewport.member.kind-cable': "Cable", // needs-review
    'struct.viewport.field.type': "Type", // needs-review
    'struct.viewport.field.section': "Section", // needs-review
    'struct.viewport.field.material': "Material", // needs-review
    'struct.viewport.field.prestrain': "Prestrain ε0",
    'struct.viewport.field.length': "Length (m)", // needs-review
    'struct.viewport.member.prestrain-invalid': "Prestrain ε0 must be a finite number > −1 (negative = pretension).",
    'struct.viewport.member.no-defs': "The current document lacks section or material definitions: create them on the Definitions tab first, then come back to confirm.", // needs-review
    'struct.viewport.member.no-document': "The structural document is not loaded; cannot create a member", // needs-review
    'struct.viewport.member.length-positive': "The length must be positive (m)", // needs-review
    'struct.viewport.member.zero-length': "The start and end coincide; the direction is indeterminate", // needs-review
    'struct.viewport.member.select-defs': "Select a section and material (if the document lacks definitions, create them on the Definitions tab first)", // needs-review
    'struct.viewport.member.create-failed': "Failed to create the frame: {message}", // needs-review
    'struct.viewport.member.created-id': "Created frame #{id} (keep drawing; Esc or close the panel to finish)", // needs-review
    'struct.viewport.member.created': "Frame created (keep drawing)", // needs-review
    'struct.viewport.cable.create-failed': "Failed to create the cable: {message}",
    'struct.viewport.cable.created-id': "Created cable #{id} (keep drawing; Esc or close the panel to finish)",
    'struct.viewport.cable.created': "Cable created (keep drawing)",
    'struct.viewport.surface.dialog-title': "New surface member", // needs-review
    'struct.viewport.surface.shape': "{count} corners", // needs-review
    'struct.viewport.surface.area': "Area {area} m²", // needs-review
    'struct.viewport.surface.section': "Surface section", // needs-review
    'struct.viewport.surface.material': "Material", // needs-review
    'struct.viewport.surface.behavior': "Surface behavior", // needs-review
    'struct.viewport.surface.name': "Name (optional)", // needs-review
    'struct.viewport.surface.behavior-shell': "Shell (shell)", // needs-review
    'struct.viewport.surface.behavior-plate': "Plate (plate)", // needs-review
    'struct.viewport.surface.behavior-membrane': "Membrane (membrane)", // needs-review
    'struct.viewport.surface.behavior-tension-membrane': "Tension membrane (tension only)", // needs-review
    'struct.viewport.surface.behavior-none': "Load-only (none)", // needs-review
    'struct.viewport.surface.no-document': "The structural document is not loaded; cannot create a surface member", // needs-review
    'struct.viewport.surface.no-defs': "The current document lacks surface section definitions: create them on the Definitions tab first, then come back.", // needs-review
    'struct.viewport.surface.select-defs': "Select a surface section (if the document lacks definitions, create them on the Definitions tab first)", // needs-review
    'struct.viewport.surface.create-failed': "Failed to create the surface member: {message}", // needs-review
    'struct.viewport.surface.created-id': "Created surface member #{id} (keep drawing; Esc or close the panel to finish)", // needs-review
    'struct.viewport.surface.created': "Surface member created (keep drawing)", // needs-review
    'struct.viewport.surface.readout': "Area {area} m² · {count} corners", // needs-review
    'struct.viewport.auto-surface.dialog-title': "Auto surfaces", // needs-review
    'struct.viewport.auto-surface.summary': "Selected {members} frames; found {total} faces (triangles {triangles}, quads {quads})", // needs-review
    'struct.viewport.auto-surface.generate': "Generate", // needs-review
    'struct.viewport.auto-surface.generating': "Batch generating {total} faces…", // needs-review
    'struct.viewport.auto-surface.history-label': "Auto surfaces: {count} faces", // needs-review
    'struct.viewport.auto-surface.created': "Batch-generated {count} faces (triangles {triangles}, quads {quads})", // needs-review
    'struct.viewport.auto-surface.created-reversed': "Batch-generated {count} faces (triangles {triangles}, quads {quads}); {reversed} had their local axes auto-reversed", // needs-review
    'struct.viewport.auto-surface.reverse-failed': "Generated {count} faces, but auto-reversing local axes failed: {message}", // needs-review
    'struct.viewport.auto-surface.failed': "Auto surfaces failed: {message}", // needs-review
    'struct.viewport.auto-surface.no-document': "The structural document is not loaded; cannot generate auto surfaces", // needs-review
    'struct.viewport.auto-surface.no-selection': "Select frame members first, then run Auto surfaces", // needs-review
    'struct.viewport.auto-surface.need-frames': "Select at least 3 frame members", // needs-review
    'struct.viewport.auto-surface.no-cycles': "The selected frame members do not form any triangle or quad cycle", // needs-review
    'struct.viewport.auto-surface.unavailable': "Auto surfaces are not available in this environment", // needs-review
    'struct.viewport.auto-surface.name-hint': "The name applies to all {count} faces generated this time; leave it empty to omit names", // needs-review
    'struct.viewport.support.legend-title': "Support DOFs", // needs-review
    'struct.viewport.support.legend-translation': "arrow = translation fixed", // needs-review
    'struct.viewport.support.legend-rotation': "ring = rotation fixed", // needs-review
    'struct.viewport.support.legend-spring': "zigzag = spring", // needs-review
    'struct.viewport.node.create-failed': "Failed to create the isolated node: {message}", // needs-review
    'struct.viewport.node.created': "Created isolated node ({coords}); keep clicking to add more, Esc to exit", // needs-review
    'struct.viewport.request-failed': "Request failed (the server gave no reason)", // needs-review
    'struct.viewport.network-failed': "Network request failed: {message}", // needs-review
    'struct.viewport.done': "Operation completed", // needs-review
    'struct.viewport.unknown-draw-mode': "Unknown drawing mode: {mode}", // needs-review
    'struct.viewport.no-document': "The document is not loaded: open a workspace and wait for the structural snapshot before drawing", // needs-review
    'struct.viewport.draw-not-changed': "Drawing mode was not changed", // needs-review
    'struct.viewport.draw-exited': "Exited drawing mode", // needs-review
    'struct.viewport.draw-entered': "Drawing mode entered (Esc to cancel)", // needs-review
    'struct.viewport.delete-none': "No member selected to delete: click or box-select on the canvas first", // needs-review
    'struct.viewport.delete-done': "Deleted {count} members", // needs-review
    'struct.viewport.delete-nothing': "Nothing selected to delete: click or box-select on the canvas first", // needs-review
    'struct.viewport.delete-surface-none': "No surface selected to delete: click or box-select on the canvas first", // needs-review
    'struct.viewport.delete-surface-done': "Deleted {count} surfaces", // needs-review
    'struct.viewport.delete-axes-done': "Deleted {count} axis lines", // needs-review
    'struct.viewport.delete-surface-dangling': "After deleting the surface, {count} link endpoints are no longer referenced by any member / surface (deletion was applied, not blocked):\n{list}", // needs-review
    'struct.viewport.delete-link-done': "Deleted link #{id} (Ctrl+Z to undo)", // needs-review
    'struct.viewport.delete-isolated-done': "Deleted isolated node #{id} (Ctrl+Z to undo)", // needs-review
    'struct.viewport.delete-isolated-batch-done': "Deleted {count} isolated nodes (Ctrl+Z to undo)", // needs-review

    // Delete-with-references confirmation: list what will be removed together, then delete. // needs-review
    'struct.viewport.delete-ref-pattern-load': "Load: {pattern} · {kind}", // needs-review
    'struct.viewport.delete-ref-time-series': "Load: time-series load (case {case}, item {index}, DOF {dof})", // needs-review
    'struct.viewport.delete-kind.member': "frame", // needs-review
    'struct.viewport.delete-kind.surface': "surface", // needs-review
    'struct.viewport.delete-confirm-title-one': "Deleting {kind} {label} will also delete {count} reference(s) (a single undo restores everything):", // needs-review
    'struct.viewport.delete-confirm-title-many': "Deleting {members} {kind} will also delete {count} reference(s) (Ctrl+Z undoes the whole batch):", // needs-review
    'struct.viewport.delete-confirm-note-unreferenced': "{count} unreferenced {kind} will be deleted directly as well.", // needs-review
    'struct.viewport.delete-cancelled': "Deletion cancelled; the document was not changed", // needs-review
    'struct.viewport.delete-refs-failed': "Cannot read the reference list that would be deleted together:\n{list}\nNothing was written, to avoid deleting the wrong things.", // needs-review
    'struct.viewport.delete-rollback': "Batch delete failed; the whole batch was rolled back (none of the {count} objects were deleted):\n{list}", // needs-review
    'struct.viewport.delete-done-cascade': "Deleted {count} members ({references} reference(s) removed too)", // needs-review
    'struct.viewport.delete-surface-done-cascade': "Deleted {count} surfaces ({references} reference(s) removed too)", // needs-review
    'struct.load.kind.nodal': "Nodal load", // needs-review
    'struct.load.kind.line': "Line load", // needs-review
    'struct.load.kind.surface': "Surface load", // needs-review
    'struct.load.kind.temperature': "Temperature load", // needs-review
    'struct.load.kind.unknown': "Load of kind {kind}", // needs-review
    'struct.viewport.box.window': "Window selection", // needs-review
    'struct.viewport.box.crossing': "Crossing selection", // needs-review
    'struct.viewport.box.selected': "{mode} · selected {parts}", // needs-review
    'struct.viewport.box.selectedAxes': '{mode} · selected {count} axis line(s)', // needs-review
    'struct.viewport.selection.members': "{count} members", // needs-review
    'struct.viewport.selection.nodes': "{count} nodes", // needs-review
    'struct.viewport.selection.summary': "{parts} selected", // needs-review
    'struct.viewport.hidden.summary': "{count} hidden member(s)", // needs-review
    'struct.viewport.hidden.selected': "{count} of them invisible but still editable", // needs-review
    'struct.viewport.menu.select-endpoints': "Select member endpoints", // needs-review
    'struct.viewport.select-endpoints-done': "Selected {count} member endpoint(s)", // needs-review
    'struct.viewport.select-endpoints-none': "All selected member endpoints are already selected", // needs-review
    'struct.viewport.menu.delete-member': "Delete frame", // needs-review
    'struct.viewport.menu.delete-surface': "Delete surface", // needs-review
    'struct.viewport.menu.delete-link': "Delete link", // needs-review
    'struct.viewport.menu.delete-isolated': "Delete isolated node", // needs-review
    'struct.viewport.menu.delete-axis': "Delete axis", // needs-review
    'struct.viewport.menu.none': "Nothing selected: click or box-select on the canvas first", // needs-review
    'struct.viewport.menu.derived-node': "This node is derived from members or surfaces and cannot be deleted alone; delete an adjacent member or surface instead", // needs-review
    // ── Deformation contour (colour bar + viewport HUD description) ──
    'struct.contour.menu.magnitude': 'Displacement vector magnitude', // needs-review
    'struct.contour.menu.ux': 'Global Ux', // needs-review
    'struct.contour.menu.uy': 'Global Uy', // needs-review
    'struct.contour.menu.uz': 'Global Uz', // needs-review
    'struct.contour.title.magnitude': 'Displacement vector |u| ({unit})', // needs-review
    'struct.contour.title.ux': 'Displacement global Ux ({unit})', // needs-review
    'struct.contour.title.uy': 'Displacement global Uy ({unit})', // needs-review
    'struct.contour.title.uz': 'Displacement global Uz ({unit})', // needs-review
    'struct.contour.component.title': 'Mode shape φ (principal component) (normalized)', // needs-review
    'struct.contour.degenerate.magnitude': 'Displacement is all zero', // needs-review
    'struct.contour.degenerate.component': 'The mode-shape principal component is all zero', // needs-review
    'struct.contour.degenerate.symmetric': '{symbol} is all zero', // needs-review
    'struct.contour.max': 'Max {value}', // needs-review
    'struct.viewport.deformation.no-values': 'Deformed contour: cannot read nodal {symbol} from the displacement array (invalid DOFs or length); only the orange deformation lines are drawn, without value colouring', // needs-review
    'struct.viewport.loadLegend.title': 'Load magnitude (normalized per type)', // needs-review
    'struct.viewport.loadLegend.point': 'Point {value}', // needs-review
    'struct.viewport.loadLegend.line': 'Line {value}', // needs-review
    'struct.viewport.loadLegend.surface': 'Surface {value}', // needs-review
    'struct.viewport.loadLegend.gravity': 'Self-weight by relative weight', // needs-review
    'struct.viewport.stress.title': 'Utilization / stress', // needs-review
    'struct.viewport.stress.title-unit': 'Utilization / stress ({unit})',
    'struct.viewport.frameStress.title': 'Frame stress · {component} ({unit})', // needs-review
    'struct.viewport.frameStress.note': 'Frame-section average shear |V|/A_s; torsion and local flange shear excluded; stored in Pa, shown in {unit}', // needs-review
    'struct.viewport.frameStress.degenerate': 'The current component is all zero', // needs-review
    'struct.viewport.frameStress.loading': 'Frame stress: loading…', // needs-review
    'struct.viewport.frameStress.empty': 'Frame stress: no frame-stress data for the current case', // needs-review
    'struct.viewport.frameStress.error': 'Frame stress: {message}', // needs-review
    'struct.viewport.frameStress.no-members': 'Frame stress: no colour-able frame members in the model ({skipped} elements skipped)', // needs-review
    'struct.viewport.envelope.deformation-note':
      'Combination envelope (component-wise worst case) — does not represent a single time of loading', // needs-review
    'struct.viewport.envelope.force-note':
      'Internal-force diagram drawn from the governing branch of the combination envelope (component-wise worst case); it does not represent a single time of loading', // needs-review
    'struct.viewport.spectrum.no-deformation':
      'Response-spectrum cases only have positive amplitudes; no scaled deformation is shown. Choose a combination containing the spectrum for signed envelopes', // needs-review
    'struct.viewport.spectrum.no-force-diagram':
      'Response-spectrum cases only provide end-force amplitude tables, not signed internal-force diagrams; see the results panel / table for amplitudes', // needs-review
    'struct.viewport.resultColor.no-provider':
      'Result contour: no result provider is registered (enable the matching plugin)', // needs-review
    'struct.viewport.resultColor.empty': 'Result contour: {label} has no available result', // needs-review
    'struct.viewport.resultColor.degenerate':
      'The current result has no colour range (every member has the same value)', // needs-review
    'struct.viewport.resultColor.surfaces':
      'Surfaces and solids are not part of a per-member result contour (frame members only)', // needs-review
    'struct.viewport.resultColor.hover': 'Member #{member} · {label} {value}{detail}', // needs-review
    'struct.viewport.resultColor.hover-none': 'Member #{member}: no result value', // needs-review
    'struct.viewport.resultColor.selected': 'Selected member #{member} · {label} {value}{detail}', // needs-review
    'struct.viewport.resultColor.station': 'station {station}', // needs-review
    'struct.viewport.mode.legend-title': 'Mode shape (normalized) · coloured by {symbol}', // needs-review
    'struct.viewport.mode.positive': 'Positive', // needs-review
    'struct.viewport.mode.negative': 'Negative', // needs-review
    'struct.viewport.mode.note': 'Mode {order} · {hz} · normalized amplitude, dimensionless', // needs-review
    'struct.viewport.buckling.legend-title': 'Buckling mode (normalized) · coloured by {symbol}', // needs-review
    'struct.viewport.buckling.note': 'Mode {order} · λ = {factor} · normalized amplitude, dimensionless', // needs-review

    // ── Result ribbon: deformation scale / contour (P72) ─────────────
    'struct.result.scaleMode.auto': 'Auto (computed)', // needs-review
    'struct.result.scaleMode.custom': 'User-specified: ×{scale}', // needs-review
    'struct.result.scaleMode.title.auto': 'Scale: auto ×{scale}', // needs-review
    'struct.result.scaleMode.title.custom': 'Scale: ×{scale} (user-specified)', // needs-review
    'struct.result.scaleMode.disabled': 'Scale applies to the deformation view only; mode shapes are normalized to the maximum amplitude', // needs-review
    'struct.result.scaleMode.autoToast': 'Deformation scale: auto', // needs-review
    'struct.result.scaleMode.applied': 'Deformation scale: ×{scale} (user-specified)', // needs-review
    'struct.result.scaleMode.no-dialog': 'This host provides no dialog entry, so the deformation scale cannot be specified', // needs-review
    'struct.result.scaleMode.dialog.title': 'Specify deformation scale', // needs-review
    'struct.result.scaleMode.dialog.label': 'Scale factor (1 = true displacement)', // needs-review
    'struct.result.scaleMode.dialog.hint': 'Auto uses 8% of the bounding-box diagonal divided by the maximum displacement; 1 shows the true displacement.', // needs-review
    'struct.result.scaleMode.dialog.invalid': 'Enter a finite number greater than 0', // needs-review
    'struct.result.contour.title': 'Colour by: {label}', // needs-review
    'struct.result.contour.toast': 'Colour by: {label}', // needs-review
    'struct.result.contour.disabled': 'Colouring applies to deformation and mode shapes only', // needs-review

    'struct.viewport.loading': "Loading model…", // needs-review
    'struct.viewport.legend.original': "Original", // needs-review
    'struct.viewport.legend.group-title': "Color by group", // needs-review
    'struct.viewport.legend.group-ungrouped': "Ungrouped members use the default color", // needs-review
    'struct.viewport.legend.group-none': "No group has a color yet: choose one in the group properties", // needs-review
    'struct.viewport.legend.group-more': "{count} more groups", // needs-review
    'struct.viewport.legend.color-title.material': "Colored by material", // needs-review
    'struct.viewport.legend.color-title.section': "Colored by section", // needs-review
    'struct.viewport.legend.color-title.type': "Colored by object type", // needs-review
    'struct.viewport.legend.color-none': "No objects to color in the current colouring mode", // needs-review
    'struct.viewport.legend.color-more': "{count} more items", // needs-review
    'struct.viewport.legend.color-unmatched.material': "Members without a material use the default color ({count})", // needs-review
    'struct.viewport.legend.color-unmatched.section': "Members without a section use the default color ({count})", // needs-review
    'struct.viewport.legend.color-unmatched.type': "Members with an unknown type use the default color ({count})", // needs-review
    'struct.viewport.legend.color-unmatched.group': "Ungrouped members use the default color ({count})", // needs-review
    'struct.viewport.legend.deformation': 'Deformed · {scaleText} · coloured by {symbol}', // needs-review
    'struct.viewport.legend.scale.auto': 'scale ×{scale} (auto)', // needs-review
    'struct.viewport.legend.scale.real': 'scale ×1 (true scale)', // needs-review
    'struct.viewport.legend.scale.custom': 'scale ×{scale} (user-specified)', // needs-review
    'struct.viewport.legend.mode': "Mode shape (mode {order}{extra}, normalized to the maximum amplitude, coloured by {symbol})", // needs-review
    'struct.viewport.legend.frequency': " · f = {hz} Hz", // needs-review
    'struct.viewport.length-readout': "Length {length}", // needs-review
    'struct.viewport.rebuild-warning': "Viewport rebuild error: {message}", // needs-review

    // ── Axis import (DXF / DWG) ──────────────────────────────────────
    'struct.group.axes': 'Axes', // needs-review
    'struct.group.references': 'References', // needs-review
    'struct.axesImport.command': 'Import axes', // needs-review
    'struct.axesImport.title': 'Import axes', // needs-review
    'struct.axesImport.description': 'Import axes from a DXF / DWG drawing: filter by layer and type, preview before applying.', // needs-review
    'struct.axesImport.file': 'Drawing file', // needs-review
    'struct.axesImport.choose': 'Choose a .dxf / .dwg file…', // needs-review
    'struct.axesImport.parsing': 'Parsing drawing…', // needs-review
    'struct.axesImport.parseFailed': 'Parse failed: {message}', // needs-review
    'struct.axesImport.fileInfo': '{format} · {count} entities · layers {layers}', // needs-review
    'struct.axesImport.unitScale': 'Units (1 drawing unit = ? m)', // needs-review
    'struct.axesImport.unitSuggestion': 'Prefilled from the drawing units: 1 drawing unit = {scale} m (editable)', // needs-review
    'struct.axesImport.unitMissing': 'The drawing declares no units: defaulting to 1 (metre). Please confirm.', // needs-review
    'struct.axesImport.layers': 'Layers', // needs-review
    'struct.axesImport.kinds': 'Types', // needs-review
    'struct.axesImport.skipOther': '{count} other types will be skipped: {detail}', // needs-review
    'struct.axesImport.preview': 'Will create {created} axes / skip {skipped} entities', // needs-review
    'struct.axesImport.previewDetail': 'Skipped: {detail}', // needs-review
    'struct.axesImport.otherKind': 'Other (incl. ellipse / spline, unsupported by the contract)', // needs-review
    'struct.axesImport.confirm': 'Import', // needs-review
    'struct.axesImport.importing': 'Importing…', // needs-review
    'struct.axesImport.done': 'Imported {created} axes ({skipped} entities skipped)', // needs-review
    'struct.axesImport.failed': 'Import failed: {message}', // needs-review
    'struct.axesImport.unitInvalid': 'unitScale must be a finite number greater than 0.', // needs-review
    'struct.axesImport.noFacade': 'This host provides no dialog entry (api.openDialogShell / api.openDialog), so axes cannot be imported.', // needs-review
    'struct.axesImport.noFile': 'Choose a .dxf / .dwg file first.', // needs-review
    'struct.axesImport.noImport': 'Parse the drawing and confirm the options first.', // needs-review
    'struct.axesImport.noStore': 'Axes were imported, but this host has no state refresh entry: reopen the workspace to see them.', // needs-review
    'struct.axesImport.opened': 'Axes import dialog opened', // needs-review
    'struct.axesImport.openFailed': 'Cannot open the axes import dialog: {message}', // needs-review
    // References (DXF / DWG read-only display layer).
    'struct.references.import': 'Import reference', // needs-review
    'struct.references.manage': 'Manage references', // needs-review
    'struct.references.toggle': 'Show references', // needs-review
    'struct.references.hint.import': 'Import DXF / DWG as a read-only reference (link a file or copy it into the project)', // needs-review
    'struct.references.hint.manage': 'List references: show / hide, change colour, delete, inspect missing files', // needs-review
    'struct.references.hint.toggle': 'Show / hide every reference (display layer only, never changes the structural model)', // needs-review
    'struct.references.disabled.noWorkspace': 'Open a workspace before managing references.', // needs-review
    'struct.references.shown': 'References shown', // needs-review
    'struct.references.hidden': 'References hidden', // needs-review
    'struct.references.importTitle': 'Import reference', // needs-review
    'struct.references.importDescription': 'Overlay a DXF / DWG as a read-only reference on the structural viewport XY plane: it is not written into the structural model and takes no part in derivation or solving.', // needs-review
    'struct.references.importWarnings': 'Reference imported with {count} warning(s): {detail}', // needs-review
    'struct.references.mode': 'File source', // needs-review
    'struct.references.modeLink': 'Link (keep external path)', // needs-review
    'struct.references.modeBind': 'Bind (copy into project)', // needs-review
    'struct.references.modeLinkHint': 'Link mode stores the absolute path of an external file and only accepts local paths inside the allowed roots; the reference turns missing if the file moves.', // needs-review
    'struct.references.modeBindHint': 'Bind mode copies the file into the project references-files/ directory and stores a relative path, so the project can be moved as a whole.', // needs-review
    'struct.references.file': 'Reference file', // needs-review
    'struct.references.choose': 'Choose a .dxf / .dwg file…', // needs-review
    'struct.references.noFile': 'No usable .dxf / .dwg file selected.', // needs-review
    'struct.references.linkNeedsPath': 'Link mode needs a local path: local file selection is unavailable here, so use "Bind (copy into project)" or upload the file.', // needs-review
    'struct.references.name': 'Display name (optional)', // needs-review
    'struct.references.unitScale': 'Units (1 drawing unit = ? m; blank uses the drawing units)', // needs-review
    'struct.references.unitScalePlaceholder': 'Automatic (drawing units)', // needs-review
    'struct.references.origin': 'Origin x,y,z (m)', // needs-review
    'struct.references.rotation': 'Rotation (degrees about world Z)', // needs-review
    'struct.references.color': 'Display colour', // needs-review
    'struct.references.visible': 'Show after import', // needs-review
    'struct.references.confirm': 'Import reference', // needs-review
    'struct.references.importing': 'Importing reference…', // needs-review
    'struct.references.imported': 'Imported reference "{name}" ({segments} segments)', // needs-review
    'struct.references.failed': 'Reference import failed: {message}', // needs-review
    'struct.references.invalidUnit': 'Unit scale must be a finite number greater than 0.', // needs-review
    'struct.references.invalidOrigin': 'Origin must be three comma-separated finite numbers (x,y,z).', // needs-review
    'struct.references.invalidRotation': 'Rotation must be a finite number of degrees.', // needs-review
    'struct.references.invalidColor': 'Colour must be #rrggbb.', // needs-review
    'struct.references.noSource': 'Choose a reference file first.', // needs-review
    'struct.references.pickFailed': 'File selection failed: {message}', // needs-review
    'struct.references.noFacade': 'This host provides no dialog entry (api.openDialogShell / api.openDialog), so references cannot be managed.', // needs-review
    'struct.references.openFailed': 'Cannot open the reference dialog: {message}', // needs-review
    'struct.references.manageTitle': 'Manage references', // needs-review
    'struct.references.manageDescription': 'References are a read-only display layer: showing / hiding, recolouring or deleting only changes the reference list, never the structural model.', // needs-review
    'struct.references.loading': 'Loading references…', // needs-review
    'struct.references.loadFailed': 'Loading references failed: {message}', // needs-review
    'struct.references.empty': 'This workspace has no references yet. Use "Import reference" to add a DXF / DWG.', // needs-review
    'struct.references.reload': 'Reload', // needs-review
    'struct.references.delete': 'Delete', // needs-review
    'struct.references.deleteTitle': 'Delete reference', // needs-review
    'struct.references.deleteMessage': 'Delete reference "{name}"?', // needs-review
    'struct.references.deleteDetail': 'Only the reference list is changed (bind mode also deletes the copy in the project); the structural model is untouched.', // needs-review
    'struct.references.deleteUnavailable': 'This host has no confirmation dialog, so references cannot be deleted.', // needs-review
    'struct.references.deleteFailed': 'Deleting the reference failed: {message}', // needs-review
    'struct.references.deleted': 'Deleted reference "{name}"', // needs-review
    'struct.references.updateFailed': 'Updating the reference failed: {message}', // needs-review
    'struct.references.updated': 'Reference updated', // needs-review
    'struct.references.refreshFailed': 'Refreshing references failed: {message}', // needs-review
    'struct.references.missing': 'File missing', // needs-review
    'struct.references.sessionOnly': 'This session only (not persisted)', // needs-review
    'struct.references.sessionOnlyBanner': 'This is an in-memory workspace: references stay in this session and are not kept after reload or restart.', // needs-review
    'struct.references.geometryError': 'Cannot parse', // needs-review
    'struct.references.warnings': 'Warnings', // needs-review
    'struct.references.busy': 'A reference operation is in progress; please wait.', // needs-review
    'struct.references.scanning': 'Parsing the drawing and building the preview…', // needs-review
    'struct.references.scanFailed': 'Preview failed: {message}', // needs-review
    'struct.references.noScan': 'Choose a file and wait for the preview to succeed first.', // needs-review
    'struct.references.layers': 'Layers', // needs-review
    'struct.references.layersRequired': 'Select at least one layer.', // needs-review
    'struct.references.layerColorMode': 'Use layer colours', // needs-review
    'struct.references.invalidColorMode': 'Colour mode must be layer colours or a custom colour.', // needs-review
    'struct.references.transformEmpty': 'There is no transform to apply.', // needs-review
    'struct.references.unitScaleShort': 'Units', // needs-review
    'struct.references.originShort': 'Origin', // needs-review
    'struct.references.rotationShort': 'Rotation (deg)', // needs-review
    'struct.references.applyTransform': 'Apply transform', // needs-review
    'struct.references.reloadItem': 'Reparse', // needs-review
    'struct.references.reloading': 'Re-reading / parsing the reference…', // needs-review
    'struct.references.reloaded': 'Reparsed reference "{name}" ({segments} segments)', // needs-review
    'struct.references.reloadFailed': 'Reparse failed: {message}', // needs-review
    'struct.references.scanInfo': '{format} · {entities} top-level entities · {segments} segments · {texts} texts', // needs-review
    'struct.references.scanUnit': 'Suggested drawing units: 1 drawing unit = {scale} m', // needs-review
    'struct.references.scanUnitMissing': 'The drawing declares no units: defaulting to 1 (metre). Please confirm.', // needs-review
    'struct.references.scanKinds': 'Entity types: {detail}', // needs-review
    'struct.references.layerSummary': '{entities} entities · {segments} segments · {texts} texts', // needs-review
    'struct.references.scanSummary': '{layers} layer(s) selected: {segments} segments · {texts} texts', // needs-review
    // Ribbon "Axes" group: draw / edit / delete (this task).
    'struct.axes.line': 'Line axis', // needs-review
    'struct.axes.polyline': 'Polyline axis', // needs-review
    'struct.axes.arc': 'Arc axis', // needs-review
    'struct.axes.edit': 'Edit axes', // needs-review
    'struct.axes.delete': 'Delete axes', // needs-review
    'struct.axes.move': 'Move axes', // needs-review
    'struct.axes.rotate': 'Rotate axes', // needs-review
    'struct.axes.mirror': 'Mirror axes', // needs-review
    'struct.axes.hint.move': 'Select axes, type AXMOVE: pick a base point and a second point (one undo step)', // needs-review
    'struct.axes.hint.rotate': 'Select axes, type AXROTATE: pick a base point and an angle in degrees (counter-clockwise about Z)', // needs-review
    'struct.axes.hint.mirror': 'Select axes, type AXMIRROR: pick two points on the mirror line in the world XY plane', // needs-review
    'struct.axes.hint.import': 'Import axes from a DXF / DWG drawing (filter by layer and type)', // needs-review
    'struct.axes.hint.line': 'Type AX, then pick the start and end points on the canvas', // needs-review
    'struct.axes.hint.polyline': 'Type AXP: pick vertices, press Enter to finish or choose Close', // needs-review
    'struct.axes.hint.arc': 'Type AXA: pick the centre, start and end (or type radius and angles)', // needs-review
    'struct.axes.hint.edit': 'Edit the axis name, visibility or curve parameters (one undo step)', // needs-review
    'struct.axes.hint.delete': 'Type AXD: confirm to delete the selected axes; type All when nothing is selected', // needs-review
    'struct.axes.disabled.noDocument': 'Open a workspace first', // needs-review
    'struct.axes.disabled.drawing': 'Drawing in progress: press Esc to end the current command', // needs-review
    'struct.axes.disabled.noCommandService':
      'This host has no command layer (bio-plugin-command): cannot send AX / AXP / AXA / AXD', // needs-review
    'struct.axes.disabled.noProvider': 'The struct command provider is not registered yet: cannot send commands', // needs-review
    'struct.axes.runFailed': 'Command failed', // needs-review
    // Axes edit dialog
    'struct.axesEdit.title': 'Edit axes', // needs-review
    'struct.axesEdit.description':
      'Select an axis and edit its name, visibility or curve parameters; save / delete each records one undo step.', // needs-review
    'struct.axesEdit.listTitle': 'Axes ({count})', // needs-review
    'struct.axesEdit.item': '#{id} · {name} · {kind} · {visibility}', // needs-review
    'struct.axesEdit.unnamed': 'unnamed', // needs-review
    'struct.axesEdit.shown': 'shown', // needs-review
    'struct.axesEdit.hidden': 'hidden', // needs-review
    'struct.axesEdit.loading': 'Loading axes…', // needs-review
    'struct.axesEdit.loaded': '{count} axes', // needs-review
    'struct.axesEdit.loadFailed': 'Cannot load axes: {message}', // needs-review
    'struct.axesEdit.empty': 'This document has no axes yet. Use Generate axes, Draw axes or Import axes first.', // needs-review
    'struct.axesEdit.selectPrompt': 'Select an axis on the left.', // needs-review
    'struct.axesEdit.name': 'Name', // needs-review
    'struct.axesEdit.nameHint': 'Optional; used for display and traceability only', // needs-review
    'struct.axesEdit.visible': 'Visible', // needs-review
    'struct.axesEdit.start': 'Start (x, y, z)', // needs-review
    'struct.axesEdit.end': 'End (x, y, z)', // needs-review
    'struct.axesEdit.center': 'Centre (x, y, z)', // needs-review
    'struct.axesEdit.radius': 'Radius (m)', // needs-review
    'struct.axesEdit.startAngle': 'Start angle (deg)', // needs-review
    'struct.axesEdit.endAngle': 'End angle (deg)', // needs-review
    'struct.axesEdit.angleHint': 'The UI uses degrees; the document stores radians (converted on save).', // needs-review
    'struct.axesEdit.normalFixed': 'Normal fixed at [0, 0, 1] (read-only)', // needs-review
    'struct.axesEdit.normalPreserved': 'Normal [{x}, {y}, {z}] (read-only, preserved on save)', // needs-review
    'struct.axesEdit.vertices': 'Vertices (one x, y, z per line)', // needs-review
    'struct.axesEdit.verticesHint': 'At least 2 vertices; do not repeat the first point to close', // needs-review
    'struct.axesEdit.closed': 'Closed', // needs-review
    'struct.axesEdit.majorRadius': 'Major radius (m)', // needs-review
    'struct.axesEdit.minorRadius': 'Minor radius (m)', // needs-review
    'struct.axesEdit.rotation': 'Rotation about the normal (deg)', // needs-review
    'struct.axesEdit.readonlyHint':
      'Create or import NURBS / polycurves from the command line; parameter editing is not supported here yet.', // needs-review
    'struct.axesEdit.readonlyJson': 'Curve JSON (read-only)', // needs-review
    'struct.axesEdit.save': 'Save', // needs-review
    'struct.axesEdit.saving': 'Saving…', // needs-review
    'struct.axesEdit.saved': 'Saved axis #{id}', // needs-review
    'struct.axesEdit.noChanges': 'No changes to save', // needs-review
    'struct.axesEdit.saveFailed': 'Save failed: {message}', // needs-review
    'struct.axesEdit.delete': 'Delete this axis', // needs-review
    'struct.axesEdit.deleting': 'Deleting…', // needs-review
    'struct.axesEdit.deleteTitle': 'Delete axis', // needs-review
    'struct.axesEdit.deleteMessage': 'Delete axis #{id}?', // needs-review
    'struct.axesEdit.deleteDetail':
      'Undoable (one undo step); axes do not cascade to members / joints, and deleted ids are not reused.', // needs-review
    'struct.axesEdit.deleted': 'Deleted axis #{id}', // needs-review
    'struct.axesEdit.deleteFailed': 'Delete failed: {message}', // needs-review
    'struct.axesEdit.deleteUnavailable': 'This host has no confirmation dialog (api.ui.confirm), so axes cannot be deleted.', // needs-review
    'struct.axesEdit.refreshFailed': 'State refresh failed: {message}', // needs-review
    'struct.axesEdit.noFacade':
      'This host provides no dialog entry (api.openDialogShell / api.openDialog), so axes cannot be edited.', // needs-review
    'struct.axesEdit.openFailed': 'Cannot open the axes edit dialog: {message}', // needs-review
    'struct.axesEdit.noFetch': 'This environment has no fetch', // needs-review
    // ADR-0070 M3: struct.axis_* client AI tools
    'struct.axisAi.noDocument': 'The struct workbench has no open document: open a workspace before calling axis tools.', // needs-review
    'struct.axisAi.noFetch': 'This environment has no fetch; axis read/write is unavailable.', // needs-review
    'struct.axisAi.badArgs': 'Invalid arguments: {issues}', // needs-review
    'struct.axisAi.listFailed': 'Reading axes failed without a server-side reason.', // needs-review
    'struct.axisAi.createFailed': 'Creating axes failed without a server-side reason.', // needs-review
    'struct.axisAi.updateFailed': 'Updating the axis failed without a server-side reason.', // needs-review
    'struct.axisAi.deleteFailed': 'Deleting the axis failed without a server-side reason.', // needs-review
    'struct.axisAi.axesRequired': 'At least one axis is required (axes must not be an empty array).', // needs-review
    'struct.axisAi.patchEmpty': 'patch must not be empty: provide at least one of name / curve / visible.', // needs-review
    'struct.axisAi.idInvalid': 'The axis id must be a positive integer.', // needs-review
    'struct.axesEdit.noAxis': 'No axis to edit.', // needs-review
    'struct.axesEdit.numberLabel': 'Value', // needs-review
    'struct.axesEdit.pointLabel': 'Coordinate', // needs-review
    'struct.axesEdit.vertexLabel': 'line {line}', // needs-review
    'struct.axesEdit.invalidNumber': '{label} must be a finite number.', // needs-review
    'struct.axesEdit.invalidPoint': '{label} must be three comma-separated finite numbers (x, y, z).', // needs-review
    'struct.axesEdit.invalidVertex': 'Vertex on line {line} is invalid: expected three comma-separated finite numbers (x, y, z).', // needs-review
    'struct.axesEdit.polylineMinPoints': 'A polyline needs at least 2 vertices.', // needs-review
    'struct.axesEdit.radiusPositive': 'Radius must be a finite number greater than 0.', // needs-review
    'struct.axesEdit.ellipseRadiusPositive': 'Major / minor radius must be finite numbers greater than 0.', // needs-review
    'struct.axesEdit.ellipseRadii': 'The major radius cannot be smaller than the minor radius.', // needs-review
    'struct.axesEdit.kind.line': 'line', // needs-review
    'struct.axesEdit.kind.arc': 'arc', // needs-review
    'struct.axesEdit.kind.polyline': 'polyline', // needs-review
    'struct.axesEdit.kind.ellipse': 'ellipse', // needs-review
    'struct.axesEdit.kind.nurbs-curve': 'NURBS curve', // needs-review
    'struct.axesEdit.kind.polycurve': 'polycurve', // needs-review
  },
}

registerCatalog('struct', structMessages)

export default structMessages
