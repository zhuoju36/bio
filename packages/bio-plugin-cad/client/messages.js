/**
 * CAD 客户端词条（命名空间 `cad`）。
 *
 * 只收本任务新增/迁移到外壳功能区的文案：CAD 页签标题、按钮禁用原因、
 * "视口尚未就绪"等。原有绘图命令的 label/hint 仍在 `commands.js`（它们
 * 是 AutoCAD 术语，后续按面板整体接线时再搬，不在这里重复造一份）。
 *
 * 中文是源；英文暂时缺省，`translate` 的既定降级是缺英文回退中文，不会出现
 * key。CAD 界面目前只交付中文，等界面文案稳定后再补机翻。
 */

import { registerCatalog } from '@building-in-one/bio-i18n'

/** CAD 客户端词条：locale → key → 文案。 */
export const cadMessages = {
  'zh-CN': {
    // 功能区页签
    'cad.ribbon.tab.start': '绘图',
    'cad.ribbon.tab.annotate': '注释',
    'cad.ribbon.tab.layout': '布局',
    'cad.ribbon.tab.manage': '管理',
    // 视口未挂载 / 命令不可用
    'cad.ribbon.viewport-not-ready': '图纸视口尚未就绪：请先打开一张图纸再使用 CAD 命令',
    'cad.ribbon.need-selection': '请先选中对象',
    'cad.ribbon.undo.empty': '没有可撤销的操作',
    'cad.ribbon.redo.empty': '没有可重做的操作',
    'cad.ribbon.explode.need-polyline': '请先选中多段线',
    // 装配期配置错误（开发者可见，但要可操作）
    'cad.ribbon.error.viewport-of': 'CAD 功能区需要 viewportOf 函数（返回当前视口或 null）',
    'cad.ribbon.error.notify': 'CAD 功能区需要 notify 函数（显示"视口尚未就绪"等可读错误）',
    'cad.ribbon.error.host': '当前宿主没有功能区 API（registerRibbonTab/registerRibbonCommand），CAD 命令仅能通过快捷键与右键菜单使用',
  },
}

registerCatalog('cad', cadMessages)

export default cadMessages
