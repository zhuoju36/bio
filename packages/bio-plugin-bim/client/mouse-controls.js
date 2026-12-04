/**
 * BIM 视口的 Rhino 式鼠标分工（纯映射，不依赖视口宿主实例）。
 *
 * 需求来自专业软件的肌肉记忆，而不是 three.js 的默认值：
 *
 *  - **左键 = 选择**：查看器里最高频的动作是"点这个构件"，不是转相机。
 *    左键不再绑定任何相机动作后，点选/未来的框选才不会被 OrbitControls
 *    抢走（与 `bio-plugin-cad3d/client/viewport.js` 的 M7 分工一致）。
 *  - **右键拖拽 = 旋转**：Rhino / Revit 的右手习惯。
 *  - **中键拖拽 = 平移**：三键鼠标的通用约定。
 *  - **滚轮 = 缩放**：OrbitControls 默认保留（DOLLY）。
 *
 * `THREE.MOUSE` 的常量值是：ROTATE=0、DOLLY=1、PAN=2。与 `event.button`
 * 的 LEFT/MIDDLE/RIGHT（0/1/2）是**两套编号**，只是数值重叠；这里把语义
 * 写清楚，避免以后有人看到 `MIDDLE: 2` 以为是 RIGHT。
 *
 * 单独成文件是为了能在 Node 里用假 controls / 假画布断言映射，不必起 WebGL。
 */

import * as THREE from 'three'

/** 按钮语义 → OrbitControls `mouseButtons` 配置（LEFT:null = 不接管）。 */
export const RHINO_MOUSE_BUTTONS = Object.freeze({
  LEFT: null,
  MIDDLE: THREE.MOUSE.PAN,
  RIGHT: THREE.MOUSE.ROTATE,
})

/**
 * 把 Rhino 分工写进一个 OrbitControls 兼容对象，并屏蔽画布右键菜单。
 *
 * 为什么必须显式 `contextmenu.preventDefault()`：OrbitControls 只在
 * pointerdown 里调用 `preventDefault()` 阻止文本选择，**不阻止浏览器
 * 上下文菜单**；右键旋转到一半弹菜单是这块交互最常见的投诉。
 *
 * @param {{ mouseButtons?: object, screenSpacePanning?: boolean } | null} controls
 * @param {EventTarget | null} domElement 画布（或包含画布的元素）
 * @returns {() => void} 注销右键菜单拦截
 */
export function applyRhinoMouseControls(controls, domElement) {
  if (controls !== null && typeof controls === 'object') {
    controls.mouseButtons = { ...RHINO_MOUSE_BUTTONS }
    // 平移在屏幕平面内（Rhino 的 pan 不下沉到世界水平面），视角斜着看时
    // 拖拽方向与鼠标一致。
    controls.screenSpacePanning = true
  }
  const prevent = (event) => {
    event?.preventDefault?.()
  }
  if (domElement !== null && domElement !== undefined && typeof domElement.addEventListener === 'function') {
    domElement.addEventListener('contextmenu', prevent)
    return () => {
      if (typeof domElement.removeEventListener === 'function') {
        domElement.removeEventListener('contextmenu', prevent)
      }
    }
  }
  return () => {}
}
