/**
 * 三维视图投影（透视 ⇄ 轴测 / 正交）的**纯逻辑**（Node 可单测）。
 *
 * 为什么不写在 `viewport.js` 里：视口依赖 three 与 `/vendor/jsm/**`，Node 测试
 * import 不了；把"保持视图的换算 + 相机对象写入"抽成只依赖 `bio-viewport`
 * 纯函数（`camera-projection.ts`）的模块，才能直接断言：
 *
 *  - 切换后相机类型（`isPerspectiveCamera` / `isOrthographicCamera`）；
 *  - 观察方向 `(position - target)` 的单位向量不变（点积 > 0.9999999）；
 *  - `target` 不变；
 *  - ortho → persp 的距离按 `(frustumHeight/2) / tan(fov/2)` 回算；
 *  - `requestRender` 被调用（切换后必须重画一帧）。
 *
 * 宿主路径（`viewportHost !== null`）直接调 `host.setProjection()`，本模块只
 * 服务 **legacy 路径**（无宿主时自己建的两个相机）以及单测；两条路径的换算
 * 公式来自同一个 `bio-viewport` 纯函数模块，不会各写一份。
 *
 * 相机对象只要求"结构化"的最小接口（`position` / `up` / `near` / `far` /
 * `zoom` / `updateProjectionMatrix()`），不 import three，测试用普通对象替身。
 */

import {
  distanceForFrustumHeight,
  isProjectionMode,
  normalizeProjectionMode,
  orthographicFrustum,
  projectionFrustumHeight,
  toggleProjectionMode,
} from '@building-in-one/bio-viewport'

/** 合法投影模式（稳定 id；中文界面名是「透视 / 轴测」）。 */
export const PROJECTION_MODES = Object.freeze(['perspective', 'orthographic'])

/** 默认投影：透视（与结构视口历史行为一致）。 */
export const DEFAULT_PROJECTION = 'perspective'

/** 相机与目标重合时的兜底观察方向（与宿主 fit 一致）。 */
const FALLBACK_DIRECTION = Object.freeze({ x: 0.75, y: -0.85, z: 0.6 })

export { isProjectionMode }

/** 任意值 → 合法模式；非法值回落默认（透视）。 */
export function normalizeProjection(value) {
  return normalizeProjectionMode(value)
}

/** 两种投影互相切换（幂等输入按"另一个"处理）。 */
export function nextProjection(value) {
  return toggleProjectionMode(value)
}

/**
 * 投影模式的界面名词条 key（`perspective` → 透视 / `orthographic` → 轴测）。
 *
 * 标题、toast、快捷键回执共用同一份 key，避免三处各写一遍中文字符串。
 */
export function projectionLabelKey(value) {
  return normalizeProjection(value) === 'orthographic'
    ? 'struct.view.projection.orthographic'
    : 'struct.view.projection.perspective'
}

/**
 * 校验投影模式；非法值抛 `TypeError`（与宿主 `setProjection` 同一口径）。
 *
 * @param {unknown} value
 * @returns {'perspective'|'orthographic'}
 */
export function requireProjection(value) {
  if (!isProjectionMode(value)) {
    throw new TypeError(
      `未知投影模式：${JSON.stringify(value)}；可用：perspective / orthographic`,
    )
  }
  return value
}

/** @param {number} value @param {number} fallback */
function finiteOr(value, fallback) {
  return Number.isFinite(value) ? value : fallback
}

/** 读 `{x,y,z}`（也接受三元数组）；坏值按 0。 */
function readVector(value) {
  if (Array.isArray(value)) {
    return {
      x: finiteOr(Number(value[0]), 0),
      y: finiteOr(Number(value[1]), 0),
      z: finiteOr(Number(value[2]), 0),
    }
  }
  if (value !== null && typeof value === 'object') {
    return {
      x: finiteOr(Number(value.x), 0),
      y: finiteOr(Number(value.y), 0),
      z: finiteOr(Number(value.z), 0),
    }
  }
  return { x: 0, y: 0, z: 0 }
}

/** 写 `{x,y,z}`：有 `set()` 用 `set()`（three 向量），否则逐字段赋值。 */
function writeVector(target, x, y, z) {
  if (target === null || target === undefined) return
  if (typeof target.set === 'function') {
    target.set(x, y, z)
    return
  }
  target.x = x
  target.y = y
  target.z = z
}

/** 两点距离。 */
function distanceBetween(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

/**
 * 切换后的相机摆放（纯数据，不写相机）。
 *
 * @param {'perspective'|'orthographic'} mode 目标投影
 * @param {{position:object, top?:number, bottom?:number, zoom?:number}} camera 当前相机
 * @param {object} target `controls.target`
 * @param {{fov:number}} perspectiveCamera 透视相机（提供 fov）
 * @returns {{position:{x:number,y:number,z:number}, target:{x:number,y:number,z:number},
 *            direction:{x:number,y:number,z:number}, distance:number, frustumHeight:number}}
 */
export function projectionView(mode, camera, target, perspectiveCamera) {
  const nextMode = requireProjection(mode)
  const center = readVector(target)
  const position = readVector(camera?.position)
  const direction = {
    x: position.x - center.x,
    y: position.y - center.y,
    z: position.z - center.z,
  }
  let length = Math.hypot(direction.x, direction.y, direction.z)
  if (!(length > 1e-12)) {
    direction.x = FALLBACK_DIRECTION.x
    direction.y = FALLBACK_DIRECTION.y
    direction.z = FALLBACK_DIRECTION.z
    length = Math.hypot(direction.x, direction.y, direction.z)
  }
  direction.x /= length
  direction.y /= length
  direction.z /= length

  const fov = finiteOr(Number(perspectiveCamera?.fov), 45)
  if (nextMode === 'orthographic') {
    // persp → ortho：距离不变（position 不动），把透视视锥高度写成正交高度。
    const distance = distanceBetween(position, center)
    return {
      position: {
        x: center.x + direction.x * distance,
        y: center.y + direction.y * distance,
        z: center.z + direction.z * distance,
      },
      target: center,
      direction,
      distance,
      frustumHeight: projectionFrustumHeight(distance, fov),
    }
  }

  // ortho → persp：可见高度 = (top - bottom) / zoom；距离按同一 fov 回算。
  const top = finiteOr(Number(camera?.top), 1)
  const bottom = finiteOr(Number(camera?.bottom), -1)
  const zoom = finiteOr(Number(camera?.zoom), 1)
  const visibleHeight = Math.abs(top - bottom) / (zoom > 0 ? zoom : 1)
  const distance = distanceForFrustumHeight(visibleHeight, fov)
  return {
    position: {
      x: center.x + direction.x * distance,
      y: center.y + direction.y * distance,
      z: center.z + direction.z * distance,
    },
    target: center,
    direction,
    distance,
    frustumHeight: visibleHeight,
  }
}

/**
 * 惰性创建轴测相机所需的参数（legacy 路径）。
 *
 * 公式与宿主 `ensureOrthographicCamera()` 一致：距离取当前透视相机到
 * `controls.target`，`height = 2 * distance * tan(fov/2)`，`near/far` 沿用
 * 透视相机，`up` 一致，`zoom = 1`。
 *
 * @param {{perspectiveCamera:object, target:object, aspect?:number}} options
 */
export function orthographicCameraParameters({ perspectiveCamera, target, aspect = 1 }) {
  const position = readVector(perspectiveCamera?.position)
  const center = readVector(target)
  const distance = Math.max(distanceBetween(position, center), 1e-9)
  const height = projectionFrustumHeight(distance, finiteOr(Number(perspectiveCamera?.fov), 45))
  const frustum = orthographicFrustum(height, aspect)
  const up = readVector(perspectiveCamera?.up ?? { x: 0, y: 0, z: 1 })
  return {
    left: frustum.left,
    right: frustum.right,
    top: frustum.top,
    bottom: frustum.bottom,
    near: finiteOr(Number(perspectiveCamera?.near), 0.1),
    far: finiteOr(Number(perspectiveCamera?.far), 500),
    position: { x: position.x, y: position.y, z: position.z },
    up: { x: up.x, y: up.y, z: up.z },
    zoom: 1,
  }
}

/**
 * 把当前相机切换到目标投影（legacy 路径；宿主持有相同的逻辑）。
 *
 * 保持视图：方向、target 与屏幕取景不变；同步 `up` / `near` / `far`；
 * 目标相机 `zoom` 归 1；写入后调用 `updateProjectionMatrix()`，最后请求重绘。
 *
 * @param {{
 *   mode: 'perspective'|'orthographic',
 *   camera: object,
 *   perspectiveCamera: object,
 *   orthographicCamera?: object|null,
 *   target: object,
 *   aspect?: number,
 *   requestRender?: () => void,
 * }} options
 * @returns {{camera: object, changed: boolean, view: ReturnType<typeof projectionView>}}
 */
export function applyProjection({
  mode,
  camera,
  perspectiveCamera,
  orthographicCamera = null,
  target,
  aspect = 1,
  requestRender,
}) {
  const nextMode = requireProjection(mode)
  const next = nextMode === 'perspective' ? perspectiveCamera : orthographicCamera
  if (next === null || next === undefined || typeof next !== 'object') {
    throw new TypeError('切换投影缺少目标相机：轴测相机需要先创建。')
  }
  if (camera === next) {
    // 幂等：同一模式不重复写相机，但调用方仍可能希望补一帧（初始化时）。
    requestRender?.()
    return {
      camera: next,
      changed: false,
      view: projectionView(nextMode, camera, target, perspectiveCamera),
    }
  }

  const view = projectionView(nextMode, camera, target, perspectiveCamera)
  writeVector(next.position, view.position.x, view.position.y, view.position.z)
  // up 跟当前相机一致：平面 / 立面预设可能改过 up，切投影时不能把画面转个滚。
  const up = readVector(camera?.up)
  writeVector(next.up, up.x, up.y, up.z)
  if (Number.isFinite(Number(camera?.near))) next.near = Number(camera.near)
  if (Number.isFinite(Number(camera?.far))) next.far = Number(camera.far)
  next.zoom = 1
  if (nextMode === 'orthographic') {
    const frustum = orthographicFrustum(view.frustumHeight, aspect)
    next.left = frustum.left
    next.right = frustum.right
    next.top = frustum.top
    next.bottom = frustum.bottom
  }
  next.updateProjectionMatrix()
  requestRender?.()
  return { camera: next, changed: true, view }
}
