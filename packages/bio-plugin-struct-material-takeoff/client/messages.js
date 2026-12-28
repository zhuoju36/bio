/**
 * 材料统计客户端词条（命名空间 `struct-material-takeoff`）。
 *
 * 中文是源，英文为同义译文；`t()` 由平台 i18n 统一提供（缺失回退中文）。
 * 先注册词条再导出 `t`，保证插件模块加载时词条已可用。
 */
import { registerCatalog } from '@building-in-one/bio-i18n'

export const materialTakeoffMessages = {
  'zh-CN': {
    'materialTakeoff.group': '材料',
    'materialTakeoff.command.title': '材料统计…',
    'materialTakeoff.command.hint':
      '从当前模型只读派生材料汇总/明细（体积/质量），查看未统计项并导出 CSV；不写回项目文档',
    'materialTakeoff.command.disabled.no-document':
      '没有可用的项目文档：请先打开或新建一个结构项目。',
    'materialTakeoff.command.disabled.no-source':
      '当前宿主没有结构工作台数据源（api.structWorkbench），无法读取当前项目文档。',

    'materialTakeoff.dialog.title': '材料统计',
    'materialTakeoff.dialog.scope':
      '材料表由当前模型派生，不写回项目文档；首版不含钢筋配料、模板、连接件 / 节点板、螺栓 / 焊缝与造价。',
    'materialTakeoff.dialog.loading': '正在读取当前模型并派生材料统计…',
    'materialTakeoff.dialog.loaded':
      '已从当前模型派生：{members} 个构件 / {details} 条明细 / {skipped} 项未统计或警告',
    'materialTakeoff.dialog.empty':
      '当前过滤条件下没有可统计的材料；可清除筛选，或查看下方「未统计 / 警告」了解缺什么。',
    'materialTakeoff.dialog.no-dialog':
      '当前宿主没有对话框能力（openDialogShell / openDialog），无法打开材料统计窗口。',
    'materialTakeoff.dialog.error': '读取材料统计失败：{reason}',
    'materialTakeoff.dialog.export-failed': '导出 CSV 失败：{reason}',
    'materialTakeoff.dialog.exporting': '正在导出 CSV…',
    'materialTakeoff.dialog.exported': '已导出 {name}',
    'materialTakeoff.dialog.export-cancelled': '已取消导出。',
    'materialTakeoff.dialog.no-data': '还没有材料统计数据；请先刷新。',
    'materialTakeoff.dialog.view-summary': '按材料汇总',
    'materialTakeoff.dialog.view-details': '按构件明细',
    'materialTakeoff.dialog.refresh': '刷新',
    'materialTakeoff.dialog.export': '导出 CSV',
    'materialTakeoff.dialog.filter.member-kind': '构件种类',
    'materialTakeoff.dialog.filter.material-kind': '材料种类',
    'materialTakeoff.dialog.filter.section': '截面',
    'materialTakeoff.dialog.filter.group': '组',
    'materialTakeoff.dialog.filter.all': '全部',
    'materialTakeoff.dialog.skipped-title': '未统计 / 警告（{count}）',
    'materialTakeoff.dialog.skipped-empty': '没有未统计或警告项。',
    'materialTakeoff.dialog.skipped-more': '…还有 {count} 项未列出',
    'materialTakeoff.dialog.selected': '已在视口中选中 {count} 个构件。',
    'materialTakeoff.dialog.viewport-missing': '宿主没有提供视口选择通道，无法联动选择构件。',
    'materialTakeoff.dialog.no-members': '该材料行没有可联动的构件明细。',

    'materialTakeoff.meta.units':
      '单位：长度 m；面积 m²；体积 m³；质量 t；重度 kN/m³（质量 = 体积 × 重度 ÷ 9.80665）',
    'materialTakeoff.meta.source':
      '文档：{name} · revision {revision} · hash {hash} · 生成于 {generatedAt}',
    'materialTakeoff.meta.revision-unavailable': '不可用',
    'materialTakeoff.meta.excluded': '未纳入：{items}',

    'materialTakeoff.col.material': '材料',
    'materialTakeoff.col.material-kind': '种类',
    'materialTakeoff.col.volume': '体积 (m³)',
    'materialTakeoff.col.mass': '质量 (t)',
    'materialTakeoff.col.members': '贡献构件数',
    'materialTakeoff.col.member': '构件',
    'materialTakeoff.col.member-kind': '类型',
    'materialTakeoff.col.section': '截面 / 规格',
    'materialTakeoff.col.length': '长度 (m)',
    'materialTakeoff.col.area': '面积 (m²)',
    'materialTakeoff.col.groups': '组',
    'materialTakeoff.value.unavailable': '不可用',
    'materialTakeoff.kind.frame': '框架',
    'materialTakeoff.kind.surface': '面',
    'materialTakeoff.kind.solid': '体块',
    'materialTakeoff.kind.cable': '索',
    'materialTakeoff.material-kind.concrete': '混凝土',
    'materialTakeoff.material-kind.steel': '钢材',
    'materialTakeoff.material-kind.rebar': '钢筋',
    'materialTakeoff.material-kind.aluminum': '铝合金',
    'materialTakeoff.material-kind.timber': '木材',
    'materialTakeoff.material-kind.other': '其他',
  },
  'en-US': {
    'materialTakeoff.group': 'Materials',
    'materialTakeoff.command.title': 'Material takeoff…',
    'materialTakeoff.command.hint':
      'Read-only takeoff of modeled materials from the current model (volume/mass), with skipped items and CSV export; never writes the project document.',
    'materialTakeoff.command.disabled.no-document':
      'No project document is available: open or create a structural project first.',
    'materialTakeoff.command.disabled.no-source':
      'This host has no struct workbench data source (api.structWorkbench); the current project document cannot be read.',

    'materialTakeoff.dialog.title': 'Material takeoff',
    'materialTakeoff.dialog.scope':
      'The takeoff is derived from the current model and never written back to the project document. This first version excludes rebar schedules, formwork, connections / gusset plates, bolts / welds and cost.',
    'materialTakeoff.dialog.loading': 'Reading the current model and deriving the material takeoff…',
    'materialTakeoff.dialog.loaded':
      'Derived from the current model: {members} members / {details} detail rows / {skipped} skipped or warnings',
    'materialTakeoff.dialog.empty':
      'No material matches the current filters; clear the filters or inspect the skipped / warnings below.',
    'materialTakeoff.dialog.no-dialog':
      'This host has no dialog capability (openDialogShell / openDialog); the material takeoff window cannot open.',
    'materialTakeoff.dialog.error': 'Failed to read the material takeoff: {reason}',
    'materialTakeoff.dialog.export-failed': 'CSV export failed: {reason}',
    'materialTakeoff.dialog.exporting': 'Exporting CSV…',
    'materialTakeoff.dialog.exported': 'Exported {name}',
    'materialTakeoff.dialog.export-cancelled': 'Export cancelled.',
    'materialTakeoff.dialog.no-data': 'No takeoff data yet; refresh first.',
    'materialTakeoff.dialog.view-summary': 'By material',
    'materialTakeoff.dialog.view-details': 'By member',
    'materialTakeoff.dialog.refresh': 'Refresh',
    'materialTakeoff.dialog.export': 'Export CSV',
    'materialTakeoff.dialog.filter.member-kind': 'Member kind',
    'materialTakeoff.dialog.filter.material-kind': 'Material kind',
    'materialTakeoff.dialog.filter.section': 'Section',
    'materialTakeoff.dialog.filter.group': 'Group',
    'materialTakeoff.dialog.filter.all': 'All',
    'materialTakeoff.dialog.skipped-title': 'Skipped / warnings ({count})',
    'materialTakeoff.dialog.skipped-empty': 'No skipped items or warnings.',
    'materialTakeoff.dialog.skipped-more': '… {count} more not listed',
    'materialTakeoff.dialog.selected': 'Selected {count} members in the viewport.',
    'materialTakeoff.dialog.viewport-missing': 'This host has no viewport selection channel; cannot select members.',
    'materialTakeoff.dialog.no-members': 'This material row has no linked member details.',

    'materialTakeoff.meta.units':
      'Units: length m; area m²; volume m³; mass t; density kN/m³ (mass = volume × density ÷ 9.80665)',
    'materialTakeoff.meta.source':
      'Document: {name} · revision {revision} · hash {hash} · generated {generatedAt}',
    'materialTakeoff.meta.revision-unavailable': 'unavailable',
    'materialTakeoff.meta.excluded': 'Excluded: {items}',

    'materialTakeoff.col.material': 'Material',
    'materialTakeoff.col.material-kind': 'Kind',
    'materialTakeoff.col.volume': 'Volume (m³)',
    'materialTakeoff.col.mass': 'Mass (t)',
    'materialTakeoff.col.members': 'Contributing members',
    'materialTakeoff.col.member': 'Member',
    'materialTakeoff.col.member-kind': 'Type',
    'materialTakeoff.col.section': 'Section / spec',
    'materialTakeoff.col.length': 'Length (m)',
    'materialTakeoff.col.area': 'Area (m²)',
    'materialTakeoff.col.groups': 'Groups',
    'materialTakeoff.value.unavailable': 'unavailable',
    'materialTakeoff.kind.frame': 'Frame',
    'materialTakeoff.kind.surface': 'Surface',
    'materialTakeoff.kind.solid': 'Solid',
    'materialTakeoff.kind.cable': 'Cable',
    'materialTakeoff.material-kind.concrete': 'Concrete',
    'materialTakeoff.material-kind.steel': 'Steel',
    'materialTakeoff.material-kind.rebar': 'Rebar',
    'materialTakeoff.material-kind.aluminum': 'Aluminum',
    'materialTakeoff.material-kind.timber': 'Timber',
    'materialTakeoff.material-kind.other': 'Other',
  },
}

registerCatalog('struct-material-takeoff', materialTakeoffMessages)
