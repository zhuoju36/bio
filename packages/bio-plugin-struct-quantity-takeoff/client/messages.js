/**
 * 工程量统计客户端词条（命名空间 `struct-quantity-takeoff`）。
 *
 * 中文是源，英文为同义译文；`t()` 由平台 i18n 统一提供（缺失回退中文）。
 * 先注册词条再导出 `t`，保证插件模块加载时词条已可用。
 */
import { registerCatalog } from '@building-in-one/bio-i18n'

export const quantityTakeoffMessages = {
  'zh-CN': {
    'quantityTakeoff.tab': '工程量',
    'quantityTakeoff.tab.empty.title': '工程量',
    'quantityTakeoff.tab.empty.hint': '当前宿主没有可用的工程量统计命令。',
    'quantityTakeoff.group': '工程量',
    'quantityTakeoff.command.title': '工程量统计…',
    'quantityTakeoff.command.hint':
      '按所选编组只读统计构件内外表面积、体积、重量与质量，可导出 CSV；不写回项目文档',
    'quantityTakeoff.command.disabled.no-document':
      '没有可用的项目文档：请先打开或新建一个结构项目。',
    'quantityTakeoff.command.disabled.no-source':
      '当前宿主没有结构工作台数据源（api.structWorkbench），无法读取当前项目文档。',

    'quantityTakeoff.dialog.title': '工程量统计',
    'quantityTakeoff.dialog.scope':
      '工程量由当前模型只读派生，不写回项目文档；按所选组统计构件内外表面积、体积、重量与质量。组合截面暂不计算内外表面积；杆件/索不含端面，相邻构件接触面不扣除。',
    'quantityTakeoff.dialog.loading': '正在读取当前模型并派生工程量…',
    'quantityTakeoff.dialog.loaded':
      '已从当前模型派生：{members} 个构件 / {skipped} 项未统计或警告',
    'quantityTakeoff.dialog.empty':
      '当前组没有可统计的构件；可切换为“全部构件”，或查看下方“未统计 / 警告”。',
    'quantityTakeoff.dialog.no-dialog':
      '当前宿主没有对话框能力（openDialogShell / openDialog），无法打开工程量统计窗口。',
    'quantityTakeoff.dialog.error': '读取工程量统计失败：{reason}',
    'quantityTakeoff.dialog.group-reset': '所选组 #{id} 已不存在，已自动切换为“全部构件”。',
    'quantityTakeoff.dialog.no-fetch': '宿主没有 fetch；无法发送工程量统计请求。',
    'quantityTakeoff.dialog.export-failed': '导出 CSV 失败：{reason}',
    'quantityTakeoff.dialog.exporting': '正在导出 CSV…',
    'quantityTakeoff.dialog.exported': '已导出 {name}',
    'quantityTakeoff.dialog.export-cancelled': '已取消导出。',
    'quantityTakeoff.dialog.no-data': '还没有工程量统计数据；请先刷新。',
    'quantityTakeoff.dialog.view-summary': '按组汇总',
    'quantityTakeoff.dialog.view-details': '按构件明细',
    'quantityTakeoff.dialog.refresh': '刷新',
    'quantityTakeoff.dialog.export': '导出 CSV',
    'quantityTakeoff.dialog.filter.group': '组',
    'quantityTakeoff.dialog.filter.all': '全部构件',
    'quantityTakeoff.dialog.totals.title': '当前范围合计',
    'quantityTakeoff.dialog.totals.members': '构件数',
    'quantityTakeoff.dialog.totals.outer': '外表面积 (m²)',
    'quantityTakeoff.dialog.totals.inner': '内表面积 (m²)',
    'quantityTakeoff.dialog.totals.volume': '体积 (m³)',
    'quantityTakeoff.dialog.totals.weight': '重量 (kN)',
    'quantityTakeoff.dialog.totals.mass': '质量 (t)',
    'quantityTakeoff.dialog.totals.incomplete': '含不可用项，合计不完整',
    'quantityTakeoff.dialog.skipped-title': '未统计 / 警告（{count}）',
    'quantityTakeoff.dialog.skipped-empty': '没有未统计或警告项。',
    'quantityTakeoff.dialog.skipped-more': '…还有 {count} 项未列出',
    'quantityTakeoff.dialog.selected': '已在视口中选中 {count} 个构件。',
    'quantityTakeoff.dialog.viewport-missing': '宿主没有提供视口选择通道，无法联动选择构件。',
    'quantityTakeoff.dialog.no-members': '该组没有可联动的构件。',

    'quantityTakeoff.meta.units':
      '单位：长度 m；面积 m²；体积 m³；重量 kN；质量 t；重度 kN/m³（重量 = 体积 × 重度，质量 = 重量 ÷ 9.80665）',
    'quantityTakeoff.meta.source':
      '文档：{name} · revision {revision} · hash {hash} · 生成于 {generatedAt}',
    'quantityTakeoff.meta.revision-unavailable': '不可用',
    'quantityTakeoff.meta.excluded': '未纳入：{items}',

    'quantityTakeoff.col.group': '组',
    'quantityTakeoff.col.members': '构件数',
    'quantityTakeoff.col.outer-area': '外表面积 (m²)',
    'quantityTakeoff.col.inner-area': '内表面积 (m²)',
    'quantityTakeoff.col.volume': '体积 (m³)',
    'quantityTakeoff.col.weight': '重量 (kN)',
    'quantityTakeoff.col.mass': '质量 (t)',
    'quantityTakeoff.col.member': '构件',
    'quantityTakeoff.col.member-kind': '类型',
    'quantityTakeoff.col.section': '截面 / 材料',
    'quantityTakeoff.col.length': '长度 (m)',
    'quantityTakeoff.col.groups': '组',
    'quantityTakeoff.value.unavailable': '不可用',
    'quantityTakeoff.value.empty': '—',
    'quantityTakeoff.kind.frame': '框架',
    'quantityTakeoff.kind.surface': '面',
    'quantityTakeoff.kind.solid': '体块',
    'quantityTakeoff.kind.cable': '索',
  },
  'en-US': {
    'quantityTakeoff.tab': 'Quantities',
    'quantityTakeoff.tab.empty.title': 'Quantities',
    'quantityTakeoff.tab.empty.hint': 'This host has no quantity takeoff command available.',
    'quantityTakeoff.group': 'Quantities',
    'quantityTakeoff.command.title': 'Quantity takeoff…',
    'quantityTakeoff.command.hint':
      'Read-only quantities for the selected group: inner/outer surface areas, volume, weight and mass, with CSV export; never writes the project document.',
    'quantityTakeoff.command.disabled.no-document':
      'No project document is available: open or create a structural project first.',
    'quantityTakeoff.command.disabled.no-source':
      'This host has no struct workbench data source (api.structWorkbench); the current project document cannot be read.',

    'quantityTakeoff.dialog.title': 'Quantity takeoff',
    'quantityTakeoff.dialog.scope':
      'Quantities are derived from the current model and never written back. Inner/outer surface areas, volume, weight and mass are grouped by the selected group. Composite-section surface areas are unavailable for now; member end caps and contact faces between adjacent members are not deducted.',
    'quantityTakeoff.dialog.loading': 'Reading the current model and deriving quantities…',
    'quantityTakeoff.dialog.loaded': 'Derived from the current model: {members} members / {skipped} skipped or warnings',
    'quantityTakeoff.dialog.empty':
      'No quantifiable member in the current group; switch to “All members” or inspect the skipped / warnings below.',
    'quantityTakeoff.dialog.no-dialog':
      'This host has no dialog capability (openDialogShell / openDialog); the quantity takeoff window cannot open.',
    'quantityTakeoff.dialog.error': 'Failed to read quantities: {reason}',
    'quantityTakeoff.dialog.group-reset':
      'Selected group #{id} no longer exists; switched to “All members”.',
    'quantityTakeoff.dialog.no-fetch':
      'This host has no fetch implementation; cannot send quantity takeoff request.',
    'quantityTakeoff.dialog.export-failed': 'CSV export failed: {reason}',
    'quantityTakeoff.dialog.exporting': 'Exporting CSV…',
    'quantityTakeoff.dialog.exported': 'Exported {name}',
    'quantityTakeoff.dialog.export-cancelled': 'Export cancelled.',
    'quantityTakeoff.dialog.no-data': 'No quantity data yet; refresh first.',
    'quantityTakeoff.dialog.view-summary': 'By group',
    'quantityTakeoff.dialog.view-details': 'By member',
    'quantityTakeoff.dialog.refresh': 'Refresh',
    'quantityTakeoff.dialog.export': 'Export CSV',
    'quantityTakeoff.dialog.filter.group': 'Group',
    'quantityTakeoff.dialog.filter.all': 'All members',
    'quantityTakeoff.dialog.totals.title': 'Totals for current scope',
    'quantityTakeoff.dialog.totals.members': 'Members',
    'quantityTakeoff.dialog.totals.outer': 'Outer area (m²)',
    'quantityTakeoff.dialog.totals.inner': 'Inner area (m²)',
    'quantityTakeoff.dialog.totals.volume': 'Volume (m³)',
    'quantityTakeoff.dialog.totals.weight': 'Weight (kN)',
    'quantityTakeoff.dialog.totals.mass': 'Mass (t)',
    'quantityTakeoff.dialog.totals.incomplete': 'Includes unavailable items; totals are incomplete',
    'quantityTakeoff.dialog.skipped-title': 'Skipped / warnings ({count})',
    'quantityTakeoff.dialog.skipped-empty': 'No skipped items or warnings.',
    'quantityTakeoff.dialog.skipped-more': '… {count} more not listed',
    'quantityTakeoff.dialog.selected': 'Selected {count} members in the viewport.',
    'quantityTakeoff.dialog.viewport-missing': 'This host has no viewport selection channel; cannot select members.',
    'quantityTakeoff.dialog.no-members': 'This group has no members to select.',

    'quantityTakeoff.meta.units':
      'Units: length m; area m²; volume m³; weight kN; mass t; density kN/m³ (weight = volume × density, mass = weight ÷ 9.80665)',
    'quantityTakeoff.meta.source':
      'Document: {name} · revision {revision} · hash {hash} · generated {generatedAt}',
    'quantityTakeoff.meta.revision-unavailable': 'unavailable',
    'quantityTakeoff.meta.excluded': 'Excluded: {items}',

    'quantityTakeoff.col.group': 'Group',
    'quantityTakeoff.col.members': 'Members',
    'quantityTakeoff.col.outer-area': 'Outer area (m²)',
    'quantityTakeoff.col.inner-area': 'Inner area (m²)',
    'quantityTakeoff.col.volume': 'Volume (m³)',
    'quantityTakeoff.col.weight': 'Weight (kN)',
    'quantityTakeoff.col.mass': 'Mass (t)',
    'quantityTakeoff.col.member': 'Member',
    'quantityTakeoff.col.member-kind': 'Type',
    'quantityTakeoff.col.section': 'Section / material',
    'quantityTakeoff.col.length': 'Length (m)',
    'quantityTakeoff.col.groups': 'Groups',
    'quantityTakeoff.value.unavailable': 'unavailable',
    'quantityTakeoff.value.empty': '—',
    'quantityTakeoff.kind.frame': 'Frame',
    'quantityTakeoff.kind.surface': 'Surface',
    'quantityTakeoff.kind.solid': 'Solid',
    'quantityTakeoff.kind.cable': 'Cable',
  },
}

registerCatalog('struct-quantity-takeoff', quantityTakeoffMessages)
