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
