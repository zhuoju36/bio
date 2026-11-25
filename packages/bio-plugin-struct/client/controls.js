/**
 * 视口相机控制（OrbitControls）的**纯参数**：不 import three、不碰 DOM。
 *
 * 为什么单独一层：`enableDamping` 是用户裁决的行为（三维鼠标操作不要阻尼、
 * 松手即停），但视口依赖 three 与 `/vendor/jsm/**`，Node 测试 import 不了；
 * 把"是否阻尼"收进纯函数，单测才能钉住这个决策点，而不是只靠截图。
 *
 * 阻尼关掉后**缩放不需要另做平滑**：OrbitControls 的滚轮/拖拽缩放只改内部
 * `_scale`，在 `update()` 里一次性乘到半径上并立刻复位（`_scale = 1`），
 * 阻尼只衰减旋转增量与平移偏移，从不平滑缩放步长。所以 `zoomSpeed` 保持
 * 既有值 0.9 即可（见 `docs/ui-mockups/real/p53-acceptance.md` 的实测）。
 */

/** 滚轮缩放速度（既有值；关阻尼不改变它）。 */
export const VIEWPORT_ZOOM_SPEED = 0.9

/**
 * 视口 OrbitControls 的初始化参数。
 *
 * - `enableDamping: false`：用户要求"三维鼠标操作不要有阻尼"，松手即停；
 * - `screenSpacePanning: true`：平移沿屏幕平面（既有手感，保持不变）；
 * - `zoomSpeed`：既有值，关阻尼不影响缩放离散步长。
 *
 * @returns {{enableDamping: boolean, screenSpacePanning: boolean, zoomSpeed: number}}
 */
export function createViewportControlsOptions() {
  return {
    enableDamping: false,
    screenSpacePanning: true,
    zoomSpeed: VIEWPORT_ZOOM_SPEED,
  }
}
