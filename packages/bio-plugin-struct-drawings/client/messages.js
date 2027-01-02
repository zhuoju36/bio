/**
 * 结构制图插件的客户端词条（命名空间 `struct-drawings`）。
 *
 * 中文是源（与界面设计一致），英文为同义译文。单位符号与图面固定工程文案
 * （如比例/日期）不在这里翻译——图纸本身固定为中文工程图。
 */

import { registerCatalog } from '@building-in-one/bio-i18n'

/** 词条：locale → key → 文案。 */
export const drawingsMessages = {
  'zh-CN': {
    'drawings.tab': '绘图',
    'drawings.command.title': '结构体系构成图…',
    'drawings.command.hint':
      '按显式编组分层轴测绘制结构体系构成图（中心线/真实截面外轮廓），可选图纸规格/方向导出 SVG/DXF/PNG（只读当前项目，不写文档）',
    'drawings.command.threeView.title': '结构三视图…',
    'drawings.command.threeView.hint':
      '选择显式编组，生成主视图、左视图、俯视图和轴测图，按 2×2 排列，可选图纸规格/方向导出 SVG/DXF/PNG（只读当前项目，不写文档）',
    'drawings.group.composition': '体系构成',
    'drawings.group.threeView': '三视图',
    'drawings.empty.title': '暂无可用绘图命令',
    'drawings.empty.hint': '当前宿主没有功能区命令 API；结构制图命令可能不可用。',

    'drawings.dialog.title': '结构体系构成图',
    'drawings.threeView.dialog.title': '结构三视图',
    'drawings.threeView.preview-alt': '结构三视图预览',
    'drawings.threeView.group-hint':
      '默认不选；选择一个或多个显式编组，三视图与轴测图会显示它们的合并结果；重叠构件只绘制一次。',
    'drawings.threeView.view-title': '视图与表达',
    'drawings.threeView.view-hint':
      '自动生成主视图、左视图、俯视图和轴测图，按 2×2 排列：主视图左上、左视图右上、俯视图左下、轴测图右下。',
    'drawings.threeView.error.no-dialog':
      '当前宿主没有对话框能力（openDialogShell / openDialog），无法打开结构三视图。',
    'drawings.dialog.group-section': '编组（仅显式编组）',
    'drawings.dialog.group-hint':
      '默认不选；按勾选顺序自下而上组成 A/B/C… 层序。重叠构件归属层序靠下的编组，不会重复绘制。',
    'drawings.dialog.group-total': '模型共 {count} 个构件',
    'drawings.dialog.group-count': '{total} 个构件 · 框架 {frame}',
    'drawings.dialog.group-nonframe': '跳过 {count} 个非框架',
    'drawings.dialog.group-disabled': '无框架构件',
    'drawings.dialog.loading-groups': '正在读取编组…',
    'drawings.dialog.empty-groups': '当前项目没有显式编组。',
    'drawings.dialog.empty-frame-groups': '当前项目的显式编组没有框架构件（本版本只绘制框架）。',
    'drawings.dialog.selected-title': '层序（自下而上）',
    'drawings.dialog.selected-empty': '未选择编组',
    'drawings.dialog.selected-hint': '列表自下而上；A 为最下层。上下移动调整层序。',
    'drawings.dialog.move-up': '上移',
    'drawings.dialog.move-down': '下移',
    'drawings.dialog.remove': '移除',

    'drawings.dialog.view-title': '视角与表达',
    'drawings.dialog.expression': '表达方式',
    'drawings.dialog.expression.centerline': '中心线',
    'drawings.dialog.expression.outline': '真实截面外轮廓',
    'drawings.dialog.expression-hint':
      '外轮廓按 12 条盒体棱线投影、未消隐；模型没有绕杆轴转角，按水平/竖向局部轴取方。',
    'drawings.dialog.azimuth': '方位角 (°)',
    'drawings.dialog.elevation': '俯角 (°)',
    'drawings.dialog.spacing': '层间间距 (m)',
    'drawings.dialog.view-hint':
      '默认方位角 40° 可避开 45° 网格重叠；俯角 35.3° 为正交轴测。层间位移为制图表达，不代表真实标高或安装顺序。',
    'drawings.dialog.preset.recommended': '推荐 40°',
    'drawings.dialog.preset.isometric': '等轴测 45°',

    'drawings.dialog.sheet-title': '图面信息',
    'drawings.dialog.title-label': '图名',
    'drawings.dialog.number-label': '图号',
    'drawings.dialog.date-label': '日期',
    'drawings.dialog.png-dpi': 'PNG 分辨率',
    'drawings.dialog.page-size': '图纸规格',
    'drawings.dialog.orientation': '图纸方向',
    'drawings.dialog.orientation.portrait': '竖版',
    'drawings.dialog.orientation.landscape': '横版',
    'drawings.dialog.page-hint': '{size} {orientation} · {width} × {height} mm',
    'drawings.dialog.drawn-by': '绘制',
    'drawings.dialog.drawn-by-value': 'BiO 自动生成',
    'drawings.dialog.sheet-hint':
      '导出型工具：每次打开读取当前项目，不写项目文档、不保存图定义；编组选择每次默认全部不选。',

    'drawings.dialog.generate': '生成预览',
    'drawings.dialog.export.dxf': '导出 DXF',
    'drawings.dialog.export.png': '导出 PNG',
    'drawings.dialog.export.svg': '导出 SVG',
    'drawings.dialog.close': '关闭',

    'drawings.dialog.status.loading': '正在读取当前结构项目…',
    'drawings.dialog.status.ready': '已读取；请选择编组。',
    'drawings.dialog.status.generating': '正在生成图纸…',
    'drawings.dialog.status.generated': '预览已生成。',
    'drawings.dialog.status.stale': '参数已修改，导出时会自动重新生成。',
    'drawings.dialog.status.exporting-png': '正在生成 PNG（{dpi} dpi）…',
    'drawings.dialog.status.exported': '已导出 {name}',
    'drawings.dialog.loading-preview': '正在读取当前结构项目…',
    'drawings.dialog.empty-preview': '请选择编组并点击「生成预览」。',
    'drawings.dialog.preview-alt': '结构体系构成图预览',

    'drawings.dialog.error.title': '生成失败',
    'drawings.dialog.error.no-document':
      '当前没有打开的结构项目。请先在结构工作台打开或新建项目。',
    'drawings.dialog.error.no-fetch': '当前运行环境没有 fetch，无法读取结构项目。',
    'drawings.dialog.error.no-selection': '请至少选择一个编组。',
    'drawings.dialog.error.no-groups': '当前项目没有显式编组。',
    'drawings.dialog.error.no-frame-groups': '当前项目的显式编组没有框架构件（本版本只绘制框架）。',
    'drawings.dialog.error.azimuth': '方位角应在 0–360°。',
    'drawings.dialog.error.elevation': '俯角应在 0–89°。',
    'drawings.dialog.error.spacing': '层间间距应在 0–1000 m。',
    'drawings.dialog.error.no-dialog':
      '当前宿主没有对话框能力（openDialogShell / openDialog），无法打开结构体系构成图。',
    'drawings.dialog.error.download': '导出失败：{reason}',
    'drawings.dialog.error.png': '生成 PNG 失败：{reason}',
    'drawings.dialog.error.read': '读取当前结构项目失败：{message}',
    'drawings.dialog.error.document-invalid':
      '文档格式无法识别（缺少 joints / members / groups）。',
    'drawings.dialog.diagnostics': '生成提示',
    'drawings.dialog.summary':
      '已绘制 {groups} 个编组、{members} 根构件；中心线总长 {length}；跳过非框架 {nonFrame} 根，重叠去重 {duplicates} 根。',
    'drawings.dialog.busy': '正在处理…',
    'drawings.dialog.diagnostics-more': '…（另有 {count} 条）',
    'drawings.dialog.error.png-no-data': '没有生成 PNG 数据',
    'drawings.composition.project-untitled': '未命名项目',
    'drawings.composition.group-untitled': '未命名编组',
    'drawings.composition.section-undefined': '未定义截面',
    'drawings.composition.overlap-default-label': '层序靠下的编组',
    'drawings.composition.overlap-first-selected-label': '先选中的编组',
    'drawings.composition.diagnostic.missing-group': '编组 {id} 不存在，已跳过。',
    'drawings.composition.diagnostic.not-explicit':
      '编组「{name}」不是显式编组，已跳过（只列显式编组）。',
    'drawings.composition.diagnostic.empty-group':
      '编组「{name}」没有可绘制的框架构件{detail}，已跳过。',
    'drawings.composition.empty-detail.non-frame': '（{count} 个非框架构件已跳过）',
    'drawings.composition.empty-detail.duplicate':
      '（{count} 个框架构件均已在前面的编组中绘制）',
    'drawings.composition.empty-detail.invalid': '（{count} 个构件缺少有效端点）',
    'drawings.composition.empty-detail.no-members': '（没有构件）',
    'drawings.composition.diagnostic.non-frame':
      '编组「{name}」含 {count} 个非框架构件（{kinds}），已跳过；本版本只绘制框架。',
    'drawings.composition.kinds-unknown': '未知',
    'drawings.composition.diagnostic.overlap':
      '编组「{name}」有 {count} 个构件已归属{owner}，已去重。',
    'drawings.composition.diagnostic.invalid-members':
      '编组「{name}」有 {count} 个框架构件缺少有效端点，已跳过{examples}。',
    'drawings.composition.diagnostic.invalid-members-examples': '（如 {ids}）',
    'drawings.composition.error.no-drawable-frames': '没有可绘制的框架构件。',
    'drawings.composition.error.no-selection': '请至少选择一个编组。',
    'drawings.composition.error.no-document': '当前没有可用的结构项目文档。',
    'drawings.download.empty': '没有可下载的文件内容。',
    'drawings.download.no-blob': '当前宿主没有 Blob / URL / document，无法触发下载',
    'drawings.download.no-dom':
      '当前宿主没有 DOM（document.createElement 不可用），无法触发下载。',
    'drawings.download.no-object-url': '当前宿主没有 URL.createObjectURL，无法触发下载。',
    'drawings.download.failed': '触发下载失败：{reason}',
    'drawings.png.empty-svg': '没有可渲染的 SVG 内容。',
    'drawings.png.no-dom': '当前宿主没有 DOM，无法用 canvas 生成 PNG。',
    'drawings.png.no-image': '当前宿主没有 Image，无法把 SVG 画到 canvas。',
    'drawings.png.no-blob': '当前宿主没有 Blob，无法生成 PNG 文件。',
    'drawings.png.no-context': '当前宿主没有 canvas 2D 上下文，无法生成 PNG。',
    'drawings.png.decode-failed':
      '浏览器无法解码结构体系构成图 SVG（可能缺少字体或 SVG 过大）。',
    'drawings.png.no-to-blob': '当前宿主 canvas 不支持 toBlob，无法生成 PNG。',
    'drawings.png.no-data': 'canvas 没有生成 PNG 数据。',
    'drawings.warn.ribbon-tab-unavailable':
      '宿主没有 api.registerRibbonTab（旧宿主）：「绘图」页签未注册；结构制图命令仍可能被直接调用。',
    'drawings.warn.ribbon-command-unavailable':
      '宿主没有 api.registerRibbonCommand（旧宿主）：结构制图命令未注册。',
  },
  'en-US': {
    'drawings.tab': 'Drawings',
    'drawings.command.title': 'Structural System Composition…',
    'drawings.command.hint':
      'Draw an exploded axonometric composition from explicit groups (centerlines or true section outlines), choose paper size/orientation, and export SVG/DXF/PNG. Read-only; never writes the project.',
    'drawings.command.threeView.title': 'Structural Three-View…',
    'drawings.command.threeView.hint':
      'Select explicit groups, generate front, left, top, and axonometric views in a 2×2 layout, choose paper size/orientation, and export SVG/DXF/PNG. Read-only; never writes the project.',
    'drawings.group.composition': 'Composition',
    'drawings.group.threeView': 'Three-View',
    'drawings.empty.title': 'No drawing commands available',
    'drawings.empty.hint': 'This host has no ribbon command API; the composition command may be unavailable.',

    'drawings.dialog.title': 'Structural System Composition',
    'drawings.threeView.dialog.title': 'Structural Three-View',
    'drawings.threeView.preview-alt': 'Structural three-view preview',
    'drawings.threeView.group-hint':
      'Nothing is selected by default. Select one or more explicit groups; all views show their combined geometry, with shared members drawn once.',
    'drawings.threeView.view-title': 'Views & expression',
    'drawings.threeView.view-hint':
      'Generates front, left, top, and axonometric views in a 2×2 grid: front top-left, left top-right, top bottom-left, and axonometric bottom-right.',
    'drawings.threeView.error.no-dialog':
      'This host has no dialog capability (openDialogShell / openDialog), so the structural three-view dialog cannot open.',
    'drawings.dialog.group-section': 'Groups (explicit only)',
    'drawings.dialog.group-hint':
      'Nothing is selected by default. The checked order becomes the bottom-to-top layer order A/B/C… Shared members belong to the lower group and are drawn once.',
    'drawings.dialog.group-total': '{count} members in the model',
    'drawings.dialog.group-count': '{total} members · {frame} frame',
    'drawings.dialog.group-nonframe': '{count} non-frame skipped',
    'drawings.dialog.group-disabled': 'No frame members',
    'drawings.dialog.loading-groups': 'Loading groups…',
    'drawings.dialog.empty-groups': 'This project has no explicit groups.',
    'drawings.dialog.empty-frame-groups': 'The explicit groups have no frame members (this version draws frames only).',
    'drawings.dialog.selected-title': 'Layer order (bottom → top)',
    'drawings.dialog.selected-empty': 'No groups selected',
    'drawings.dialog.selected-hint': 'The list reads bottom to top; A is the lowest layer. Move up/down to reorder.',
    'drawings.dialog.move-up': 'Up',
    'drawings.dialog.move-down': 'Down',
    'drawings.dialog.remove': 'Remove',

    'drawings.dialog.view-title': 'View and representation',
    'drawings.dialog.expression': 'Representation',
    'drawings.dialog.expression.centerline': 'Centerlines',
    'drawings.dialog.expression.outline': 'True section outlines',
    'drawings.dialog.expression-hint':
      'Outlines project 12 box edges with no hidden-line removal. The model has no twist angle, so local horizontal/vertical axes are used.',
    'drawings.dialog.azimuth': 'Azimuth (°)',
    'drawings.dialog.elevation': 'Elevation (°)',
    'drawings.dialog.spacing': 'Layer spacing (m)',
    'drawings.dialog.view-hint':
      'The default 40° azimuth avoids the 45° grid overlap; 35.3° elevation gives an axonometric view. Exploded spacing is a drafting convention, not real elevation or erection order.',
    'drawings.dialog.preset.recommended': 'Recommended 40°',
    'drawings.dialog.preset.isometric': 'Isometric 45°',

    'drawings.dialog.sheet-title': 'Sheet information',
    'drawings.dialog.title-label': 'Drawing title',
    'drawings.dialog.number-label': 'Drawing no.',
    'drawings.dialog.date-label': 'Date',
    'drawings.dialog.png-dpi': 'PNG resolution',
    'drawings.dialog.page-size': 'Paper size',
    'drawings.dialog.orientation': 'Orientation',
    'drawings.dialog.orientation.portrait': 'Portrait',
    'drawings.dialog.orientation.landscape': 'Landscape',
    'drawings.dialog.page-hint': '{size} {orientation} · {width} × {height} mm',
    'drawings.dialog.drawn-by': 'Drawn by',
    'drawings.dialog.drawn-by-value': 'Auto-generated by BiO',
    'drawings.dialog.sheet-hint':
      'Export-only tool: each open reads the current project, never writes document fields and does not store drawing definitions. Group selection starts empty every time.',

    'drawings.dialog.generate': 'Generate preview',
    'drawings.dialog.export.dxf': 'Export DXF',
    'drawings.dialog.export.png': 'Export PNG',
    'drawings.dialog.export.svg': 'Export SVG',
    'drawings.dialog.close': 'Close',

    'drawings.dialog.status.loading': 'Loading the current structural project…',
    'drawings.dialog.status.ready': 'Loaded. Select groups to draw.',
    'drawings.dialog.status.generating': 'Generating drawing…',
    'drawings.dialog.status.generated': 'Preview generated.',
    'drawings.dialog.status.stale': 'Parameters changed; export will regenerate automatically.',
    'drawings.dialog.status.exporting-png': 'Generating PNG ({dpi} dpi)…',
    'drawings.dialog.status.exported': 'Exported {name}',
    'drawings.dialog.loading-preview': 'Loading the current structural project…',
    'drawings.dialog.empty-preview': 'Select groups and click “Generate preview”.',
    'drawings.dialog.preview-alt': 'Structural system composition preview',

    'drawings.dialog.error.title': 'Generation failed',
    'drawings.dialog.error.no-document':
      'No structural project is open. Open or create one in the structural workbench first.',
    'drawings.dialog.error.no-fetch': 'This environment has no fetch; the project cannot be read.',
    'drawings.dialog.error.no-selection': 'Select at least one group.',
    'drawings.dialog.error.no-groups': 'This project has no explicit groups.',
    'drawings.dialog.error.no-frame-groups': 'The explicit groups have no frame members (this version draws frames only).',
    'drawings.dialog.error.azimuth': 'Azimuth must be between 0° and 360°.',
    'drawings.dialog.error.elevation': 'Elevation must be between 0° and 89°.',
    'drawings.dialog.error.spacing': 'Layer spacing must be between 0 and 1000 m.',
    'drawings.dialog.error.no-dialog':
      'This host has no dialog API (openDialogShell / openDialog); the composition window cannot open.',
    'drawings.dialog.error.download': 'Export failed: {reason}',
    'drawings.dialog.error.png': 'PNG generation failed: {reason}',
    'drawings.dialog.error.read': 'Failed to read the structural project: {message}',
    'drawings.dialog.error.document-invalid':
      'Unrecognized document shape (missing joints / members / groups).',
    'drawings.dialog.diagnostics': 'Generation notes',
    'drawings.dialog.summary':
      'Drew {groups} groups and {members} members; centerline length {length}; skipped {nonFrame} non-frame, removed {duplicates} overlapping members.',
    'drawings.dialog.busy': 'Working…',
    'drawings.dialog.diagnostics-more': '… ({count} more)',
    'drawings.dialog.error.png-no-data': 'no PNG data was generated',
    'drawings.composition.project-untitled': 'Untitled project',
    'drawings.composition.group-untitled': 'Untitled group',
    'drawings.composition.section-undefined': 'Undefined section',
    'drawings.composition.overlap-default-label': 'the lower group',
    'drawings.composition.overlap-first-selected-label': 'the first selected group',
    'drawings.composition.diagnostic.missing-group': 'Group {id} does not exist; skipped.',
    'drawings.composition.diagnostic.not-explicit':
      'Group "{name}" is not explicit; skipped (only explicit groups are listed).',
    'drawings.composition.diagnostic.empty-group':
      'Group "{name}" has no drawable frame members{detail}; skipped.',
    'drawings.composition.empty-detail.non-frame': ' ({count} non-frame members skipped)',
    'drawings.composition.empty-detail.duplicate':
      ' ({count} frame members were already drawn in earlier groups)',
    'drawings.composition.empty-detail.invalid': ' ({count} members lack valid endpoints)',
    'drawings.composition.empty-detail.no-members': ' (no members)',
    'drawings.composition.diagnostic.non-frame':
      'Group "{name}" contains {count} non-frame members ({kinds}); skipped. This version draws frames only.',
    'drawings.composition.kinds-unknown': 'unknown',
    'drawings.composition.diagnostic.overlap':
      'Group "{name}" has {count} members assigned to {owner}; duplicates removed.',
    'drawings.composition.diagnostic.invalid-members':
      'Group "{name}" has {count} frame members lacking valid endpoints; skipped{examples}.',
    'drawings.composition.diagnostic.invalid-members-examples': ' (e.g. {ids})',
    'drawings.composition.error.no-drawable-frames': 'There are no drawable frame members.',
    'drawings.composition.error.no-selection': 'Select at least one group.',
    'drawings.composition.error.no-document': 'No structural project document is available.',
    'drawings.download.empty': 'There is no file content to download.',
    'drawings.download.no-blob': 'This host has no Blob / URL / document; the download cannot be started',
    'drawings.download.no-dom':
      'This host has no DOM (document.createElement unavailable); the download cannot be started.',
    'drawings.download.no-object-url': 'This host has no URL.createObjectURL; the download cannot be started.',
    'drawings.download.failed': 'Failed to start the download: {reason}',
    'drawings.png.empty-svg': 'There is no SVG content to render.',
    'drawings.png.no-dom': 'This host has no DOM; PNG cannot be generated with canvas.',
    'drawings.png.no-image': 'This host has no Image; the SVG cannot be drawn to canvas.',
    'drawings.png.no-blob': 'This host has no Blob; the PNG file cannot be generated.',
    'drawings.png.no-context': 'This host has no canvas 2D context; PNG cannot be generated.',
    'drawings.png.decode-failed':
      'The browser cannot decode the composition SVG (fonts may be missing or the SVG may be too large).',
    'drawings.png.no-to-blob': 'This host canvas does not support toBlob; PNG cannot be generated.',
    'drawings.png.no-data': 'The canvas did not produce PNG data.',
    'drawings.warn.ribbon-tab-unavailable':
      'The host has no api.registerRibbonTab (old host): the Drawings tab is not registered, though drawing commands can still be invoked directly.',
    'drawings.warn.ribbon-command-unavailable':
      'The host has no api.registerRibbonCommand (old host): the drawing commands are not registered.',
  },
}

registerCatalog('struct-drawings', drawingsMessages)
