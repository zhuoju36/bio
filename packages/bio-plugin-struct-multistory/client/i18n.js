/**
 * 多高层客户端词条（命名空间 `struct-multistory`）。
 *
 * 中文是源，英文为同义译文；`t()` 由平台 i18n 统一提供（缺失回退中文）。
 * 先注册词条再导出 `t`，保证插件模块加载时词条已可用。
 */

import { registerCatalog } from '@building-in-one/bio-i18n'

/** 词条：locale → key → 文案。 */
export const multistoryMessages = {
  'zh-CN': {
    'multistory.tab': '多高层',
    'multistory.tab.empty.title': '暂无可用多高层命令',
    'multistory.tab.empty.hint': '当前宿主没有功能区命令 API；多高层对话框仍可能被直接调用。',
    'multistory.group.storeys': '楼层编组',
    'multistory.group.metrics': '楼层指标',
    'multistory.command.assign.title': '指定楼层…',
    'multistory.command.assign.hint':
      '把已有显式编组指定为楼层编组：勾选/取消、批量编辑标高/层高/塔号，可一键按 Z 范围推算',
    'multistory.command.propose.title': '自动划层…',
    'multistory.command.propose.hint':
      '按当前模型节点 Z 标高聚类生成楼层方案预览（可调容差/塔号/命名），确认后批量创建显式楼层编组',
    'multistory.command.table.title': '楼层表',
    'multistory.command.table.hint':
      '按塔号与标高查看已指定楼层；点击可在 3D 视口高亮该层成员，或编辑/取消指定',
    'multistory.command.metrics.title': '楼层指标表…',
    'multistory.command.metrics.hint':
      '按工况/组合查看逐层构件数、位移、位移比、层间位移角与跳过原因，并一键导出 CSV',

    'multistory.common.loading': '正在读取当前结构项目…',
    'multistory.common.close': '关闭',
    'multistory.common.refresh': '刷新',
    'multistory.common.apply': '应用',
    'multistory.common.preview': '预览方案',
    'multistory.common.no-dialog':
      '当前宿主没有对话框能力（openDialogShell / openDialog），无法打开多高层对话框。',
    'multistory.common.no-document': '当前没有打开的结构文档；请先在结构工作台打开或新建项目。',
    'multistory.common.error': '操作失败：{reason}',
    'multistory.common.read-failed': '读取多高层数据失败：{reason}',
    'multistory.common.write-failed': '写入失败：{reason}',

    'multistory.assign.title': '指定楼层',
    'multistory.assign.description':
      '勾选要指定为楼层编组的显式编组并填写层底标高 / 层高；取消勾选会删除 attributes.storey，保留组名、成员与颜色。',
    'multistory.assign.col.assigned': '指定',
    'multistory.assign.col.name': '编组',
    'multistory.assign.col.members': '成员 / 节点',
    'multistory.assign.col.range': 'Z 范围 (m)',
    'multistory.assign.col.elevation': '层底标高 (m)',
    'multistory.assign.col.height': '层高 (m)',
    'multistory.assign.col.tower': '塔号',
    'multistory.assign.col.order': '层序',
    'multistory.assign.suggest': '按 Z 范围推算',
    'multistory.assign.empty': '当前项目没有显式编组；请先在「模型」/编组命令里创建显式编组。',
    'multistory.assign.tips': '提示：纯楼面编组推算出的层高为 0，请手工填写层高。',
    'multistory.assign.applied': '已更新 {count} 个楼层编组。',
    'multistory.assign.no-changes': '没有需要提交的变更。',
    'multistory.assign.invalid-number': '{name} 的标高/层高不是合法有限数值（层高需 >= 0）。',

    'multistory.propose.title': '自动划层',
    'multistory.propose.description':
      '按当前模型构件控制点 Z 标高聚类生成显式楼层编组方案；标签页可调容差、塔号与命名。应用前请先预览。',
    'multistory.propose.tolerance': '容差 (m)',
    'multistory.propose.tower': '塔号（留空 = 默认单塔）',
    'multistory.propose.prefix': '命名前缀（可选）',
    'multistory.propose.col.name': '新编组名',
    'multistory.propose.col.elevation': '层底标高 (m)',
    'multistory.propose.col.height': '层高 (m)',
    'multistory.propose.col.members': '构件数',
    'multistory.propose.col.nodes': '节点数',
    'multistory.propose.empty': '没有可生成的楼层方案（模型没有构件控制点）。',
    'multistory.propose.previewed': '已生成 {count} 个楼层方案预览。',
    'multistory.propose.applied': '已创建 {count} 个显式楼层编组（可一步撤销）。',
    'multistory.propose.preview-required': '请先点击「预览方案」确认结果，再应用。',

    'multistory.table.title': '楼层表',
    'multistory.table.description': '已指定楼层按塔号与标高排序；点击某层可在 3D 视口高亮其成员。',
    'multistory.table.col.tower': '塔号',
    'multistory.table.col.name': '楼层',
    'multistory.table.col.elevation': '标高 (m)',
    'multistory.table.col.height': '层高 (m)',
    'multistory.table.col.members': '构件 / 节点',
    'multistory.table.col.actions': '操作',
    'multistory.table.highlight': '高亮',
    'multistory.table.edit': '编辑',
    'multistory.table.clear': '取消指定',
    'multistory.table.highlighted':
      '已在视口高亮「{name}」的 {members} 个构件 / {links} 个连接 / {nodes} 个节点。',
    'multistory.table.viewport-missing': '宿主没有提供视口高亮通道；已选中该层成员（若有）。',
    'multistory.table.empty': '当前还没有指定任何楼层编组。',
    'multistory.table.cleared': '已取消「{name}」的楼层指定（原编组保留）。',

    'multistory.metrics.title': '楼层指标表',
    'multistory.metrics.description':
      '按工况/组合逐层展示构件数、最大/平均水平位移、位移比、层间位移角与 1/θ，以及跳过原因。',
    'multistory.metrics.case': '工况 / 组合',
    'multistory.metrics.export': '导出 CSV',
    'multistory.metrics.col.floor': '楼层',
    'multistory.metrics.col.members': '构件',
    'multistory.metrics.col.height': '层高 (m)',
    'multistory.metrics.col.max-disp': '最大位移 (m)',
    'multistory.metrics.col.avg-disp': '平均位移 (m)',
    'multistory.metrics.col.ratio': '位移比',
    'multistory.metrics.col.direction': 'X/Y 分向',
    'multistory.metrics.col.drift': '层间位移角',
    'multistory.metrics.col.angle': '1/θ',
    'multistory.metrics.col.skipped': '跳过原因',
    'multistory.metrics.direction.stats':
      '{label} 分向：最大 {max} / 平均 {avg} / 比值 {ratio}',
    'multistory.metrics.empty': '当前没有楼层编组或没有求解结果；请先指定楼层并完成一次求解（由用户点击求解）。',
    'multistory.metrics.stale': '求解结果已过期：以下数值来自旧结果，请重新求解后再看。',
    'multistory.metrics.loading-csv': '正在导出 CSV…',
    'multistory.metrics.exported': '已导出 {name}',
    'multistory.metrics.export-failed': '导出 CSV 失败：{reason}',
  },
  'en-US': {
    'multistory.tab': 'Multistory',
    'multistory.tab.empty.title': 'No multistory commands available',
    'multistory.tab.empty.hint': 'This host has no ribbon command API; multistory dialogs may still be opened directly.',
    'multistory.group.storeys': 'Storeys',
    'multistory.group.metrics': 'Storey metrics',
    'multistory.command.assign.title': 'Assign storeys…',
    'multistory.command.assign.hint':
      'Assign existing explicit groups as floor groups: toggle, batch-edit elevation/height/tower, or infer from Z range.',
    'multistory.command.propose.title': 'Propose storeys…',
    'multistory.command.propose.hint':
      'Cluster model node Z elevations into a storey proposal (tolerance/tower/naming), then create explicit floor groups.',
    'multistory.command.table.title': 'Storey table',
    'multistory.command.table.hint':
      'View assigned storeys sorted by tower and elevation; highlight members in the 3D viewport, edit, or clear assignment.',
    'multistory.command.metrics.title': 'Storey metrics…',
    'multistory.command.metrics.hint':
      'Per case/combination: member count, displacements, displacement ratio, drift ratio and skip reasons; export CSV.',

    'multistory.common.loading': 'Reading the current structural project…',
    'multistory.common.close': 'Close',
    'multistory.common.refresh': 'Refresh',
    'multistory.common.apply': 'Apply',
    'multistory.common.preview': 'Preview',
    'multistory.common.no-dialog':
      'This host has no dialog capability (openDialogShell / openDialog); the multistory dialog cannot open.',
    'multistory.common.no-document': 'No structural document is open; open or create a project first.',
    'multistory.common.error': 'Failed: {reason}',
    'multistory.common.read-failed': 'Failed to read multistory data: {reason}',
    'multistory.common.write-failed': 'Write failed: {reason}',

    'multistory.assign.title': 'Assign storeys',
    'multistory.assign.description':
      'Check explicit groups to assign as floor groups and fill elevation/height. Unchecking removes attributes.storey but keeps name, members and color.',
    'multistory.assign.col.assigned': 'Assign',
    'multistory.assign.col.name': 'Group',
    'multistory.assign.col.members': 'Members / nodes',
    'multistory.assign.col.range': 'Z range (m)',
    'multistory.assign.col.elevation': 'Elevation (m)',
    'multistory.assign.col.height': 'Height (m)',
    'multistory.assign.col.tower': 'Tower',
    'multistory.assign.col.order': 'Order',
    'multistory.assign.suggest': 'Infer from Z range',
    'multistory.assign.empty': 'This project has no explicit groups; create one first.',
    'multistory.assign.tips': 'Tip: a floor-only group infers height 0; enter the storey height manually.',
    'multistory.assign.applied': 'Updated {count} storey groups.',
    'multistory.assign.no-changes': 'No changes to submit.',
    'multistory.assign.invalid-number': '{name}: elevation/height is not a finite number (height must be >= 0).',

    'multistory.propose.title': 'Propose storeys',
    'multistory.propose.description':
      'Cluster model member control-point Z elevations into explicit floor groups. Adjust tolerance, tower and naming, preview first, then apply.',
    'multistory.propose.tolerance': 'Tolerance (m)',
    'multistory.propose.tower': 'Tower (empty = default single tower)',
    'multistory.propose.prefix': 'Name prefix (optional)',
    'multistory.propose.col.name': 'New group name',
    'multistory.propose.col.elevation': 'Elevation (m)',
    'multistory.propose.col.height': 'Height (m)',
    'multistory.propose.col.members': 'Members',
    'multistory.propose.col.nodes': 'Nodes',
    'multistory.propose.empty': 'Nothing to propose (the model has no member control points).',
    'multistory.propose.previewed': 'Previewed {count} storey proposals.',
    'multistory.propose.applied': 'Created {count} explicit storey groups (one undo step).',
    'multistory.propose.preview-required': 'Preview first, then apply.',

    'multistory.table.title': 'Storey table',
    'multistory.table.description':
      'Assigned storeys sorted by tower and elevation; clicking a row highlights its members in the 3D viewport.',
    'multistory.table.col.tower': 'Tower',
    'multistory.table.col.name': 'Storey',
    'multistory.table.col.elevation': 'Elevation (m)',
    'multistory.table.col.height': 'Height (m)',
    'multistory.table.col.members': 'Members / nodes',
    'multistory.table.col.actions': 'Actions',
    'multistory.table.highlight': 'Highlight',
    'multistory.table.edit': 'Edit',
    'multistory.table.clear': 'Clear',
    'multistory.table.highlighted':
      'Highlighted {members} members / {links} links / {nodes} nodes of "{name}" in the viewport.',
    'multistory.table.viewport-missing': 'This host has no viewport highlight channel; members were selected if possible.',
    'multistory.table.empty': 'No storey group has been assigned yet.',
    'multistory.table.cleared': 'Cleared the storey assignment of "{name}" (group kept).',

    'multistory.metrics.title': 'Storey metrics table',
    'multistory.metrics.description':
      'Per case/combination: member count, max/avg displacement, displacement ratio, drift ratio and 1/θ, plus skip reasons.',
    'multistory.metrics.case': 'Case / combination',
    'multistory.metrics.export': 'Export CSV',
    'multistory.metrics.col.floor': 'Storey',
    'multistory.metrics.col.members': 'Members',
    'multistory.metrics.col.height': 'Height (m)',
    'multistory.metrics.col.max-disp': 'Max disp. (m)',
    'multistory.metrics.col.avg-disp': 'Avg disp. (m)',
    'multistory.metrics.col.ratio': 'Disp. ratio',
    'multistory.metrics.col.direction': 'X/Y components',
    'multistory.metrics.col.drift': 'Drift ratio',
    'multistory.metrics.col.angle': '1/θ',
    'multistory.metrics.col.skipped': 'Skipped reason',
    'multistory.metrics.direction.stats':
      '{label}: max {max} / avg {avg} / ratio {ratio}',
    'multistory.metrics.empty': 'No storey groups or no solve result; assign storeys and run a solve (by the user) first.',
    'multistory.metrics.stale': 'The solve result is stale; values below come from an old result — solve again.',
    'multistory.metrics.loading-csv': 'Exporting CSV…',
    'multistory.metrics.exported': 'Exported {name}',
    'multistory.metrics.export-failed': 'CSV export failed: {reason}',
  },
}

registerCatalog('struct-multistory', multistoryMessages)

export { getLocale, setLocale, subscribeLocale, t } from '@building-in-one/bio-i18n'
