/**
 * 投影换算（纯函数）：**透视视锥高度 ⇄ 相机距离**、**正交视锥矩形**。
 *
 * 三维视口的「透视 ↔ 轴测（正交 / 平行投影）」切换要**保持视图**：同一个
 * 观察方向、同一个 `controls.target`、屏幕上大致相同的取景。两套相机没有
 * 共同参数，只能靠下面三条公式互换：
 *
 *  - 透视相机在距离 `d` 处的**垂直视锥高度**
 *    `height = 2 * d * tan(fov / 2)`；
 *  - 反过来，已知正交相机的可见高度求等效透视距离
 *    `d = (height / 2) / tan(fov / 2)`；
 *  - 正交相机视锥：`top/bottom = ±height / 2`，`left/right = ±height * aspect / 2`
 *    （**`height` 是垂直高度**；aspect = 宽 / 高，所以左右各是 `height*aspect/2`）。
 *
 * 为什么单独一个模块：宿主（`host/viewport-host.ts`）、结构视口的 legacy 路径、
 * CAD3D 自建视口都要用同一份公式；宿主在 Node 契约测试里也要能直接断言数值，
 * 不能把换算埋进 `THREE` 相机的私有状态里。
 *
 * 本模块不 import three、不碰相机对象：输入输出都是普通数字，Node 里可直接测。
 */

/**
 * 投影模式：`perspective` 透视 / `orthographic` 轴测（正交 / 平行投影）。
 *
 * 中文界面名是「透视 / 轴测」；`orthographic` 是 three 的相机类型名，也是
 * 本仓库内部与持久化使用的稳定 id。
 */
export type ProjectionMode = 'perspective' | 'orthographic'

/** `ProjectionMode` 的运行时镜像（穷举校验用）。 */
export const PROJECTION_MODES: readonly ProjectionMode[] = [
  'perspective',
  'orthographic',
]

/** 默认投影：透视（与结构视口历史行为一致）。 */
export const DEFAULT_PROJECTION: ProjectionMode = 'perspective'

/** 任意值是否合法投影模式（类型守卫）。 */
export function isProjectionMode(value: unknown): value is ProjectionMode {
  return value === 'perspective' || value === 'orthographic'
}

/** 任意值 → 合法投影模式；非法值回落默认（透视），不抛。 */
export function normalizeProjectionMode(value: unknown): ProjectionMode {
  return isProjectionMode(value) ? value : DEFAULT_PROJECTION
}

/** 两种投影互相切换后的模式（幂等输入按"另一个"处理）。 */
export function toggleProjectionMode(value: unknown): ProjectionMode {
  return normalizeProjectionMode(value) === 'perspective' ? 'orthographic' : 'perspective'
}

/** 视场角夹到 (1, 179) 度；非法值按 45（three 默认值）处理。 */
function clampFov(fovDeg: number): number {
  if (!Number.isFinite(fovDeg)) return 45
  return Math.min(Math.max(fovDeg, 1), 179)
}

/** 有限非负数；其余按 0 处理（调用方不会被 NaN 带进相机）。 */
function nonNegative(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * 透视相机在 `distance` 处的**垂直视锥高度**：`2 * d * tan(fov / 2)`。
 *
 * 例：`fov = 45°`、`distance = 100` → `height ≈ 82.8427`。
 *
 * @param distance 相机到目标（或到被观察平面）的距离，与调用方同单位
 * @param fovDeg 垂直视场角（度）
 */
export function projectionFrustumHeight(distance: number, fovDeg: number): number {
  const d = nonNegative(distance)
  if (d === 0) return 0
  const half = (clampFov(fovDeg) * Math.PI) / 360
  return 2 * d * Math.tan(half)
}

/**
 * 已知垂直视锥高度，求等效透视距离：`(height / 2) / tan(fov / 2)`。
 *
 * 与 {@link projectionFrustumHeight} 互逆；合法输入下往返误差在 1e-15 量级。
 */
export function distanceForFrustumHeight(height: number, fovDeg: number): number {
  const h = nonNegative(height)
  if (h === 0) return 0
  const half = (clampFov(fovDeg) * Math.PI) / 360
  const tangent = Math.tan(half)
  if (!(tangent > 1e-12)) return 0
  return h / 2 / tangent
}

/** 正交相机视锥矩形（世界单位；`height` 是垂直高度）。 */
export interface OrthographicFrustum {
  readonly left: number
  readonly right: number
  /** 上边界（`+height / 2`）。 */
  readonly top: number
  /** 下边界（`-height / 2`）。 */
  readonly bottom: number
}

/**
 * 由**垂直高度** + aspect 算正交相机视锥。
 *
 * `top/bottom = ±height/2`；`left/right = ±height*aspect/2`。
 * 口径示例：`height = 100, aspect = 2` → `left/right = ±100`、
 * `top/bottom = ±50`（宽画布看到更宽的水平范围，垂直取景不变）。
 *
 * 坏输入（非有限 / ≤0）按 1 处理，避免 `NaN` 写进相机投影矩阵。
 */
export function orthographicFrustum(
  height: number,
  aspect: number,
): OrthographicFrustum {
  const h = Number.isFinite(height) && height > 0 ? height : 1
  const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : 1
  const halfHeight = h / 2
  const halfWidth = halfHeight * ratio
  return {
    left: -halfWidth,
    right: halfWidth,
    top: halfHeight,
    bottom: -halfHeight,
  }
}
