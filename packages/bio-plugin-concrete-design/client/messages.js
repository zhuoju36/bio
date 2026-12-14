/** 混凝土客户端与服务端共享的枚举/标签（只放展示常量，不放公式）。 */

export const CONCRETE_PLUGIN_ID = 'bio-plugin-concrete-design'
export const CONCRETE_TAB_ID = 'concrete'

export const STRUCTURAL_SYSTEMS = ['框架', '框架-剪力墙', '其他']
export const SEISMIC_CATEGORIES = ['甲类', '乙类', '丙类', '丁类']
export const SEISMIC_GRADES = ['一级', '二级', '三级', '四级', '非抗震']
export const CONCRETE_GRADES = ['C20', 'C25', 'C30', 'C35', 'C40', 'C45', 'C50', 'C55', 'C60']
export const REBAR_GRADES = ['HPB300', 'HRB400', 'HRB500']

export const RESULT_TABS = Object.freeze(['governing', 'table', 'cloud', 'system'])
export const CONCRETE_CHANGED_EVENT = 'bio:concrete-changed'

/** 三层继承字段来源的中文标签。 */
export function designSourceLabel(source) {
  if (source === 'override') return '构件覆盖'
  if (source === 'group') return '设计组'
  return '首选项'
}
