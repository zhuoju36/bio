/**
 * BIM 视口右键菜单的视图动作清单。
 *
 * 顺序与结构三维视口 `bio-plugin-struct/client/selection-actions.js` 的
 * `viewMenuFor()` 保持一致：反选 → 隔离选中 → 隐藏选中。结构菜单在这三项
 * 之后还有「显示全部」；BIM 本轮按需求只列这三项，仍可通过功能区「显示全部」
 * 恢复。
 *
 * 纯定义放在单独文件里，菜单 DOM 接线在 `viewport-panel.js`，这样 Node 单测
 * 能直接钉住顺序和词条 key，不需要 WebGL。
 */

export const BIM_VIEW_MENU_ITEMS = Object.freeze([
  Object.freeze({ action: 'invert-selection', labelKey: 'selection.menu.invert' }),
  Object.freeze({ action: 'isolate-selection', labelKey: 'selection.menu.isolate' }),
  Object.freeze({ action: 'hide-selected', labelKey: 'selection.menu.hideSelected' }),
])

/**
 * 返回菜单项的浅拷贝；调用方只读展示，不共享可变数组。
 *
 * @returns {{ action: string, labelKey: string }[]}
 */
export function viewMenuFor() {
  return BIM_VIEW_MENU_ITEMS.map((item) => ({ ...item }))
}
