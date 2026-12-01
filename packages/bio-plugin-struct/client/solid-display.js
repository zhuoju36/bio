/**
 * 体块（`kind: 'solid'`，8 顶点体块）的**独立显示开关**。
 *
 * 为什么体块要独立于「框架显示」：体块是三维实体、框架是线状构件，两者在
 * 视图里回答的问题不同（"看框架线"和"看混凝土块"）。把它们绑在同一个模式上，
 * 用户想"隐藏框架但留着体块"或反过来都无法表达。
 *
 * 本模块不 import three：视口把 `solidDisplayPath()` 用在两处——基础几何
 * 构建与结果层（变形 / 内力 / 应力云图）的可见性过滤，保证"隐藏体块"时
 * **不会只隐藏模型、留下结果线**。
 */

/** 允许的体块显示模式；顺序即菜单里的顺序（显示在前）。 */
export const SOLID_DISPLAY_MODES = Object.freeze(['show', 'hidden'])

/** 默认显示（与引入该开关之前一致）。 */
export const DEFAULT_SOLID_DISPLAY_MODE = 'show'

/** `value` 是否是合法体块显示模式。 */
export function isSolidDisplayMode(value) {
  return value === 'show' || value === 'hidden'
}

/**
 * 体块模式 → 构建路径。非法值按默认 `show` 处理（宁可多画，不要因为一条
 * 坏偏好把模型藏掉）。
 *
 * @param {unknown} mode
 * @returns {'show'|'hidden'}
 */
export function solidDisplayPath(mode) {
  return mode === 'hidden' ? 'hidden' : 'show'
}
