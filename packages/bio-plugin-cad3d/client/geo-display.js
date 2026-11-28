/**
 * 显示模式（M7）**纯状态机**：着色 → 线框 → 半透明 → 着色。
 *
 * 分工与边界：
 *  - 这里只给“下一个模式是什么 / 文案怎么写 / 半透明用多少透明度”，
 *    不 import three、不碰材质；材质上的 `wireframe` / `opacity` 由
 *    `geo-viewport.js` 与 `viewport.js` 按当前模式施加。
 *  - 状态机对未知值有确定行为：先归一到「着色」，因此 `nextDisplayMode('???')`
 *    返回「线框」而不是抛异常（命令/状态栏/老快照都可能给脏值）。
 *  - 新对象继承当前模式靠调用方在**创建材质时**调用同一个应用函数，不靠
 *    “新建后遍历重刷”；这里只定义口径。
 */

/** 三种显示模式（顺序即循环顺序）。 */
export const DISPLAY_MODES = Object.freeze(['shaded', 'wireframe', 'ghost'])

/** 模式 → 状态栏/按钮用中文名。 */
export const DISPLAY_MODE_LABELS = Object.freeze({
  shaded: '着色',
  wireframe: '线框',
  ghost: '半透明',
})

/**
 * 半透明（ghost）模式的统一透明度。
 *
 * 用固定值而不是“当前透明度的比例”：网格从 1 降到 0.25、面从 0.26 降下来
 * 几乎不变，固定值才能让两种对象看起来是同一档“半透明”。
 */
export const DISPLAY_GHOST_OPACITY = 0.25

/** 是否是已知显示模式。 */
export function isDisplayMode(mode) {
  return DISPLAY_MODES.includes(mode)
}

/** 未知/缺省值归一到「着色」；不抛异常。 */
export function normalizeDisplayMode(mode) {
  return isDisplayMode(mode) ? mode : 'shaded'
}

/**
 * 循环到下一个显示模式：着色 → 线框 → 半透明 → 着色。
 *
 * @param {unknown} mode
 * @returns {'shaded'|'wireframe'|'ghost'}
 */
export function nextDisplayMode(mode) {
  const index = DISPLAY_MODES.indexOf(normalizeDisplayMode(mode))
  return DISPLAY_MODES[(index + 1) % DISPLAY_MODES.length]
}

/** 模式中文名；未知值按「着色」。 */
export function displayModeLabel(mode) {
  return DISPLAY_MODE_LABELS[normalizeDisplayMode(mode)]
}

/** 状态栏文案：「显示：着色」。 */
export function formatDisplayState(mode) {
  return `显示：${displayModeLabel(mode)}`
}
