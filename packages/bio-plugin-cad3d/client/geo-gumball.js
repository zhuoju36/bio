/**
 * Gumball 第二版（P195）的纯函数层：手柄优先级、Tab 轴循环、拖拽数值解析、
 * 旋转角/缩放比例的射线几何。
 *
 * 该模块**不 import three、不碰 DOM**：视口只把 three 的 Ray 降成
 * `{origin:[x,y,z], direction:[x,y,z]}` 再传进来，Node 单测因此可以直接构造
 * 射线断言角度/比例，不需要相机或 WebGL。
 *
 * 为什么优先级按 `kind` 而不是按射线距离：Gumball 保持屏幕常量尺寸时，
 * 缩放方块必然在箭头更外、旋转环与箭头在屏幕上交叠。射线距离由相机姿态决定，
 * 用户点到的位置才是意图；按「缩放 > 平移 > 旋转 > 中心」固定优先级才能让
 * 越靠外（越难误触）的手柄稳定胜出。
 */

/** 可操作的三个世界轴（屏幕中心方块用 `screen` 表示）。 */
export const GUMBALL_AXES = Object.freeze(['x', 'y', 'z'])

/** 手柄的三种拖拽语义。 */
export const GUMBALL_KINDS = Object.freeze(['translate', 'rotate', 'scale'])

/** 缩放比例的硬边界（与 Gumball 拖拽/数值输入共用，避免 0 或负比例把几何翻面）。 */
export const GUMBALL_SCALE_MIN = 0.05
export const GUMBALL_SCALE_MAX = 20

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 三维数组 → 纯数组（只读契约，不改入参）；坏值 null。 */
function vec3(value) {
  if (!Array.isArray(value) || value.length < 3) return null
  if (!isFiniteNumber(value[0]) || !isFiniteNumber(value[1]) || !isFiniteNumber(value[2])) {
    return null
  }
  return [value[0], value[1], value[2]]
}

function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function subtract(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function multiply(vector, factor) {
  return [vector[0] * factor, vector[1] * factor, vector[2] * factor]
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function length(vector) {
  return Math.hypot(vector[0], vector[1], vector[2])
}

function normalize(vector) {
  const size = length(vector)
  if (!(size > 1e-12)) return null
  return [vector[0] / size, vector[1] / size, vector[2] / size]
}

/** 轴名 → 世界单位向量；未知轴 null。 */
export function axisUnitVector(axis) {
  if (axis === 'x') return [1, 0, 0]
  if (axis === 'y') return [0, 1, 0]
  if (axis === 'z') return [0, 0, 1]
  return null
}

/* ───────────────────────── 手柄拾取优先级 ───────────────────────── */

/** 平移箭头、旋转环、缩放手柄、中心方块（screen）的固定优先级。 */
const HANDLE_PRIORITY = Object.freeze({
  scale: 0,
  translate: 1,
  rotate: 2,
  screen: 3,
})

function priorityOf(axis, kind) {
  if (axis === 'screen') return HANDLE_PRIORITY.screen
  return HANDLE_PRIORITY[kind] ?? Number.POSITIVE_INFINITY
}

/**
 * 从一组射线命中里按 Gumball 优先级选一个手柄。
 *
 * @param {Array<{axis:string, kind:string, distance?:number}>} hits
 * @returns {{axis:string, kind:string}|null}
 */
export function chooseGumballHandle(hits) {
  if (!Array.isArray(hits)) return null
  let best = null
  let bestPriority = Number.POSITIVE_INFINITY
  let bestDistance = Number.POSITIVE_INFINITY
  for (const hit of hits) {
    if (hit === null || typeof hit !== 'object') continue
    const axis = hit.axis
    const kind = hit.kind
    if (axis !== 'screen' && !GUMBALL_AXES.includes(axis)) continue
    if (!GUMBALL_KINDS.includes(kind)) continue
    // 中心方块只有平移语义；旋转环/缩放手柄一定是三轴之一。
    if (axis === 'screen' && kind !== 'translate') continue
    const priority = priorityOf(axis, kind)
    if (!Number.isFinite(priority)) continue
    const distance = isFiniteNumber(hit.distance) ? hit.distance : Number.POSITIVE_INFINITY
    if (priority < bestPriority || (priority === bestPriority && distance < bestDistance)) {
      best = { axis, kind }
      bestPriority = priority
      bestDistance = distance
    }
  }
  return best
}

/* ───────────────────────── 拖拽数值输入 ───────────────────────── */

/**
 * 解析拖拽中键入的数字（接受 `-`、小数点、前后空格）。
 *
 * 只接受普通十进制：`1e3`/`Infinity`/`1.2.3` 这类输入返回 null，让视口保持
 * 输入态并提示“请输入有效数字”，而不是偷偷把 `1e3` 当 1000 提交。
 *
 * @param {string} text
 * @returns {number|null}
 */
export function parseDragNumber(text) {
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (trimmed === '' || trimmed === '-' || trimmed === '.' || trimmed === '-.') return null
  if (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return null
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : null
}

/**
 * Tab 的轴锁定循环：X → Y → Z → 取消。
 *
 * `current` 为 null 时先锁 X；在 `z` 上再按一次回到 null（取消锁定），这样
 * 用户不需要记“再按哪个键解锁”，也不会被永久锁在某个轴上。
 *
 * @param {string|null|undefined} current
 * @returns {'x'|'y'|'z'|null}
 */
export function axisFromTabCycle(current) {
  if (current === null || current === undefined) return 'x'
  if (current === 'x') return 'y'
  if (current === 'y') return 'z'
  if (current === 'z') return null
  return 'x'
}

/**
 * 拖拽方向最近的世界轴（中心方块第一次按 Tab 时用）。
 *
 * 取与视线方向夹角最大的轴：用户正在屏幕上拖屏幕平面，最“横”的那根轴
 * 通常是移动最明显、也最符合直觉的锁定目标。零向量/坏值回退 `x`。
 *
 * @param {readonly number[]} direction
 * @returns {'x'|'y'|'z'}
 */
export function nearestAxisToDirection(direction) {
  const vector = vec3(direction)
  if (vector === null) return 'x'
  const unit = normalize(vector)
  if (unit === null) return 'x'
  let best = 'x'
  let bestValue = Math.abs(unit[0])
  if (Math.abs(unit[1]) > bestValue) {
    best = 'y'
    bestValue = Math.abs(unit[1])
  }
  if (Math.abs(unit[2]) > bestValue) best = 'z'
  return best
}

/* ───────────────────────── 射线几何 ───────────────────────── */

function normalizeRay(ray) {
  if (ray === null || typeof ray !== 'object') return null
  const origin = vec3(ray.origin)
  const direction = vec3(ray.direction)
  if (origin === null || direction === null) return null
  const unit = normalize(direction)
  if (unit === null) return null
  return { origin, direction: unit }
}

/**
 * 射线与「过 point、法向 normal」的平面交点；平行或擦边返回 null。
 *
 * @param {{origin:number[], direction:number[]}} ray
 * @param {readonly number[]} point
 * @param {readonly number[]} normal
 * @returns {number[]|null}
 */
export function intersectRayPlane(ray, point, normal) {
  const line = normalizeRay(ray)
  const originPoint = vec3(point)
  const planeNormal = vec3(normal)
  if (line === null || originPoint === null || planeNormal === null) return null
  const unitNormal = normalize(planeNormal)
  if (unitNormal === null) return null
  const denominator = dot(line.direction, unitNormal)
  if (Math.abs(denominator) < 1e-9) return null
  const distance = dot(subtract(originPoint, line.origin), unitNormal) / denominator
  if (!Number.isFinite(distance)) return null
  return add(line.origin, multiply(line.direction, distance))
}

/**
 * 射线与「过 center、方向 axis」直线的最近点参数 t（axis 为单位向量）。
 *
 * 解 min |center + t·axis − (origin + s·dir)|²；轴与视线平行时无唯一解，返回
 * null（拖拽停住而不是乱飞）。与视口原来的内部实现同式，抽到这里以便单测。
 *
 * @param {{origin:number[], direction:number[]}} ray
 * @param {readonly number[]} center
 * @param {readonly number[]} axis
 * @returns {number|null}
 */
export function axisParameterFromRay(ray, center, axis) {
  const line = normalizeRay(ray)
  const centerPoint = vec3(center)
  const unitAxis = vec3(axis) === null ? null : normalize(vec3(axis))
  if (line === null || centerPoint === null || unitAxis === null) return null
  const w0 = subtract(centerPoint, line.origin)
  const b = dot(unitAxis, line.direction)
  const d = dot(unitAxis, w0)
  const e = dot(line.direction, w0)
  const denominator = 1 - b * b
  if (Math.abs(denominator) < 1e-9) return null
  const value = (b * e - d) / denominator
  return Number.isFinite(value) ? value : null
}

/**
 * 射线打到「过 center、法向 axis」的平面后，相对 `reference` 的右手角。
 *
 * 约定：`reference` 是平面内的一条参考方向（从 center 指向按下点），调用方在
 * 按下时保存它；拖动时同一个轴/同一个 reference 算出的角差就是有符号旋转角。
 * 轴、参考方向、命中点任一退化都返回 null。
 *
 * @param {{origin:number[], direction:number[]}} ray
 * @param {readonly number[]} center
 * @param {readonly number[]} axis
 * @param {readonly number[]} reference
 * @returns {number|null} 弧度，范围 (-π, π]
 */
export function angleFromRay(ray, center, axis, reference) {
  const centerPoint = vec3(center)
  const unitAxis = vec3(axis) === null ? null : normalize(vec3(axis))
  const referenceVector = vec3(reference)
  if (centerPoint === null || unitAxis === null || referenceVector === null) return null
  // 参考方向投到旋转平面内：允许调用方直接传“按下点 − center”，即使它带一点
  // 法向分量也按投影处理，不因浮点噪声返回 null。
  const projectedReference = normalize(
    subtract(referenceVector, multiply(unitAxis, dot(referenceVector, unitAxis))),
  )
  if (projectedReference === null) return null
  const point = intersectRayPlane(ray, centerPoint, unitAxis)
  if (point === null) return null
  const radial = subtract(point, centerPoint)
  if (length(radial) < 1e-9) return null
  const perpendicular = cross(unitAxis, projectedReference)
  return Math.atan2(dot(radial, perpendicular), dot(radial, projectedReference))
}

/**
 * 拖轴缩放手柄：射线在轴上的投影距离 / 起始距离 = 比例。
 *
 * 取绝对值再 clamp：用户把指针拖到中心另一侧时几何不应翻面；0.05/20 的硬
 * 边界防止一次拖拽把坐标炸到不可恢复。起始距离接近 0（点到了轴上）时返回
 * null——没有可用的参考长度，调用方回退到屏幕常量半径。
 *
 * @param {{origin:number[], direction:number[]}} ray
 * @param {readonly number[]} center
 * @param {readonly number[]} axis
 * @param {number} startDistance 按下时的 |t|（世界米）
 * @param {{min?:number, max?:number, base?:number}} [options]
 * @returns {number|null}
 */
export function scaleFromRay(ray, center, axis, startDistance, options = {}) {
  const start = isFiniteNumber(startDistance) ? Math.abs(startDistance) : 0
  if (!(start > 1e-9)) return null
  const parameter = axisParameterFromRay(ray, center, axis)
  if (parameter === null) return null
  const min = isFiniteNumber(options.min) ? options.min : GUMBALL_SCALE_MIN
  const max = isFiniteNumber(options.max) ? options.max : GUMBALL_SCALE_MAX
  const base = isFiniteNumber(options.base) ? options.base : 1
  const ratio = Math.abs(parameter) / start
  if (!Number.isFinite(ratio)) return null
  return Math.min(max, Math.max(min, base * ratio))
}

/** 把比例夹到硬边界内（视口在轴切换后复用同一个 base 时调用）。 */
export function clampScaleFactor(value, min = GUMBALL_SCALE_MIN, max = GUMBALL_SCALE_MAX) {
  if (!isFiniteNumber(value)) return 1
  return Math.min(max, Math.max(min, value))
}
