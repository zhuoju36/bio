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

import { registerCatalog } from '@zhuoju36/bio-i18n'

/** 结构插件词条：locale → key → 文案。 */
export const structMessages = {
  'zh-CN': {
    // ── 显示模式 ──────────────────────────────────────────────────────
    'struct.display.wire': '点线',
    'struct.display.solid': '实体',
    'struct.display.title': '显示模式：{mode}',

    // ── 视图页 ────────────────────────────────────────────────────────
    'struct.view.showLoads': '显示荷载',
    'struct.view.showLabels': '显示标签',
    'struct.view.showSupports': '显示支座',
    'struct.view.grid': '网格',
    'struct.view.perspective': '透视',
    'struct.view.elevation': '立面',
    'struct.view.plan': '平面',
    'struct.view.zoomFit': '缩放到全部',
    'struct.view.workplane': '工作平面：{label}',

    // ── 建模页 ────────────────────────────────────────────────────────
    'struct.model.member': '构件',
    'struct.model.node': '节点',
    'struct.model.support': '支座',
    'struct.model.drawing': '绘制中',

    // ── 连接（Link）：点画命令 + 刚度对话框 ──────────────────────────
    'struct.model.link': '连接',
    'struct.link.prompt.start': '点取连接端点 1（Esc / 右键取消）',
    'struct.link.prompt.end': '点取连接端点 2（Esc / 右键取消）',
    'struct.link.prompt.snap': '吸附：节点 > 构件端点 > 网格',
    'struct.link.prompt.stiffness': '填写 6 个对角刚度（0 = 该方向不连接）',
    'struct.prompt.cancel': '取消 Esc',
    'struct.prompt.retry': '重试',
    'struct.link.dialog.new': '连接 #新建',
    'struct.link.dialog.edit': '连接 #{id}',
    'struct.link.dialog.name': '名称（可选）',
    'struct.link.endpoint': '端点 {index}：{target} {point}',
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
    'struct.link.error.saveFailed': '保存连接失败：{reason}',
    'struct.link.error.deleteFailed': '删除连接失败：{reason}',
    'struct.link.created': '已创建连接 #{id}（已退出绘制态）',
    'struct.link.updated': '已更新连接 #{id}',
    'struct.link.deleted': '已删除连接 #{id}（Ctrl+Z 撤销）',
    'struct.link.dangling':
      '连接 #{linkId} 的端点 {end} {point} 只被这条连接引用，没有其它构件或支座提供刚度——求解会因 MATRIX_SINGULAR 失败。请让该端点连到构件/板，或改掉这条连接，或给这个点加一个支座。',

    // ── 结果页 ────────────────────────────────────────────────────────
    'struct.result.deformation': '变形',
    'struct.result.modeShape': '振型',
    'struct.result.stress': '应力',
    'struct.result.order': '阶次',
    'struct.result.table': '结果表',
    'struct.result.report': '报告…',
    // 内力视图：单位符号（M_y / V_z / N / T）不翻译
    'struct.result.momentY': '弯矩 M_y',
    'struct.result.momentZ': '弯矩 M_z',
    'struct.result.shearY': '剪力 V_y',
    'struct.result.shearZ': '剪力 V_z',
    'struct.result.axial': '轴力 N',
    'struct.result.torsion': '扭矩 T',
  },
  'en-US': {
    'struct.display.wire': 'Wireframe', // needs-review
    'struct.display.solid': 'Solid', // needs-review
    'struct.display.title': 'Display: {mode}', // needs-review

    'struct.view.showLoads': 'Show loads', // needs-review
    'struct.view.showLabels': 'Show labels', // needs-review
    'struct.view.showSupports': 'Show supports', // needs-review
    'struct.view.grid': 'Grid', // needs-review
    'struct.view.perspective': 'Perspective', // needs-review
    'struct.view.elevation': 'Elevation', // needs-review
    'struct.view.plan': 'Plan', // needs-review
    'struct.view.zoomFit': 'Zoom to fit', // needs-review
    'struct.view.workplane': 'Work plane: {label}', // needs-review

    'struct.model.member': 'Member', // needs-review
    'struct.model.node': 'Joint', // needs-review
    'struct.model.support': 'Support', // needs-review
    'struct.model.drawing': 'Drawing', // needs-review

    'struct.model.link': 'Link', // needs-review
    'struct.link.prompt.start': 'Pick link endpoint 1 (Esc / right-click to cancel)', // needs-review
    'struct.link.prompt.end': 'Pick link endpoint 2 (Esc / right-click to cancel)', // needs-review
    'struct.link.prompt.snap': 'Snap: joint > member end > grid', // needs-review
    'struct.link.prompt.stiffness': 'Set the 6 diagonal stiffness values (0 = not connected)', // needs-review
    'struct.prompt.cancel': 'Cancel Esc', // needs-review
    'struct.prompt.retry': 'Retry', // needs-review
    'struct.link.dialog.new': 'Link #new', // needs-review
    'struct.link.dialog.edit': 'Link #{id}', // needs-review
    'struct.link.dialog.name': 'Name (optional)', // needs-review
    'struct.link.endpoint': 'Endpoint {index}: {target} {point}', // needs-review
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
    'struct.link.error.saveFailed': 'Failed to save link: {reason}', // needs-review
    'struct.link.error.deleteFailed': 'Failed to delete link: {reason}', // needs-review
    'struct.link.created': 'Created link #{id} (drawing mode exited)', // needs-review
    'struct.link.updated': 'Updated link #{id}', // needs-review
    'struct.link.deleted': 'Deleted link #{id} (Ctrl+Z to undo)', // needs-review
    'struct.link.dangling':
      'Link #{linkId} endpoint {end} {point} is referenced only by this link and no member or support provides stiffness — the solve will fail with MATRIX_SINGULAR. Connect the endpoint to a member/slab, change the link, or add a support at this point.', // needs-review

    'struct.result.deformation': 'Deformed', // needs-review
    'struct.result.modeShape': 'Mode shape', // needs-review
    'struct.result.stress': 'Stress', // needs-review
    'struct.result.order': 'Mode', // needs-review
    'struct.result.table': 'Results table', // needs-review
    'struct.result.report': 'Report…', // needs-review
    'struct.result.momentY': 'Bending M_y', // needs-review
    'struct.result.momentZ': 'Bending M_z', // needs-review
    'struct.result.shearY': 'Shear V_y', // needs-review
    'struct.result.shearZ': 'Shear V_z', // needs-review
    'struct.result.axial': 'Axial N', // needs-review
    'struct.result.torsion': 'Torsion T', // needs-review
  },
}

registerCatalog('struct', structMessages)

export default structMessages
