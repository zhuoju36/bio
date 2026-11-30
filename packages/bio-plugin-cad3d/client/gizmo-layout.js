/**
 * 三维坐标轴 gizmo 的**落点纯函数**（无 three / 无 DOM）。
 *
 * ## 为什么单独一份
 *
 * gizmo 用 `renderer.setViewport/setScissor` 画在主画布的第二个小视口里。
 * WebGL 视口坐标原点在**左下角**，而用户看到的是**左上角**；两种坐标 +
 * 边距 + 画布尺寸的换算只要写错一次，就会出现"坐标轴跑到右上/左下"或
 * "被裁掉一半"。把它抽成纯函数：
 *
 *  - `viewport.js` 只把返回的 `webgl` 写进 three；
 *  - Node 单测直接断言 `css.left/top < 画面 25%`、`webgl` 与 CSS 互为镜像，
 *    不需要 WebGL/three。
 *
 * ## 与结构视图一致
 *
 * 需求要求三维建模视图的坐标轴与结构设计视图"同尺寸/边距/配色"。尺寸 92px、
 * 边距 14px 与 `bio-plugin-struct/client/gizmo-layout.js` 完全一致；配色在
 * `geo-gizmo.js` 里同样是 X 红 / Y 绿 / Z 蓝。这里**不 import** 结构包的实现：
 * cad3d 是基础 CAD 插件，反向依赖结构插件会把两个专业捆在一起。
 *
 * ## 退化
 *
 * 画布小于 gizmo 尺寸时把边长收到画布内，坐标仍非负；坏输入（NaN /
 * Infinity / 负数 / 缺字段）一律回退到默认值，绝不把 NaN 写进 `setViewport`。
 */

/** gizmo 边长（CSS px）。 */
export const GIZMO_SIZE = 92
/** gizmo 到画布上/左缘的边距（CSS px；与结构视图一致）。 */
export const GIZMO_MARGIN = 14

/** 有限数兜底：缺字段 / NaN / Infinity 回退默认值。 */
function finiteOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** 非负数夹紧。 */
function nonNegative(value) {
  return value > 0 ? value : 0
}

/**
 * 计算 gizmo 的 CSS 左上角矩形与 WebGL 视口参数。
 *
 * @param {{width?: number, height?: number, size?: number, margin?: number}} [input]
 *   主画布 CSS 尺寸与可选覆盖；坏值按默认/0 处理，不抛异常。
 * @returns {{
 *   css: {left: number, top: number, right: number, bottom: number, size: number},
 *   webgl: {x: number, y: number, width: number, height: number},
 * }} `css` 是用户看到的左上角矩形（验收用）；`webgl` 是 three 的
 *   `setViewport/setScissor` 参数（原点左下）。全部 ≥ 0。
 */
export function gizmoLayout(input) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const width = nonNegative(finiteOr(source.width, 0))
  const height = nonNegative(finiteOr(source.height, 0))
  const size = nonNegative(Math.min(finiteOr(source.size, GIZMO_SIZE), width, height))
  const margin = nonNegative(finiteOr(source.margin, GIZMO_MARGIN))

  // 先贴左上，再在极小画布上把方块收回画布内（margin 可能大于可用空间）。
  const left = Math.min(margin, Math.max(0, width - size))
  const top = Math.min(margin, Math.max(0, height - size))
  return {
    css: { left, top, right: left + size, bottom: top + size, size },
    // WebGL 的 y 从底边算；Math.max 兜住 margin 大于画布高度的退化。
    webgl: { x: left, y: Math.max(0, height - top - size), width: size, height: size },
  }
}
