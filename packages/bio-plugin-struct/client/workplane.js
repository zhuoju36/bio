/**
 * 工作平面（Rhino 的 CPlane）：原点 + 两个正交单位轴，法向 = u × v。
 *
 * ## 为什么单独一个纯模块
 *
 * 视口在**每次鼠标移动**时都要回答两个问题："视线打在工作平面上的哪一点"、
 * "这个点的平面坐标是多少"。两者都是纯三维解析几何，不该依赖 three.js：
 * 一旦依赖，Node 里就跑不起来，验证手段只剩"打开浏览器看一眼"。
 * three 侧只保留一层薄包装——`viewport.js` 用 `Raycaster` 取射线，
 * `scene.js` 用四元数把网格摆到平面上。
 *
 * ## 单位
 *
 * 本模块**不做单位换算**：坐标、长度、`gridSpacing` 用调用方给的单位，
 * 返回同单位。仓库的界面口径是 mm（`floorWorkplane(3000)` 是 3 m 层，
 * `gridSpacing` 默认 1000 mm = 1 m），视口内部是 SI 米；换算只在
 * `viewport.js` 的 `scenePlaneOf()` 一处完成。
 *
 * ## 畸形输入
 *
 * 工厂 / 求交 / 投影一律**返回 `undefined`，不抛异常**：这些函数在鼠标事件
 * 里被调用，抛 TypeError 只会让整帧渲染挂掉，而界面需要继续可用。
 * 契约错误（非单位向量、非正交）由 Node 测试在开发期钉住。
 */

/** 单位/正交判定的容差。1e-9 相当于 1 m 上 1 nm，远小于任何工程精度。 */
const EPS = 1e-9

/**
 * 三维点/向量：恰好 3 个**有限**数字。
 *
 * 不用 `instanceof Array`：Float32Array 之类的类型化数组也应该能进来，
 * 但 `Number.isFinite` 会挡住 NaN / Infinity / 字符串混入——那才是坏数据。
 *
 * @param {unknown} value
 * @returns {value is number[]}
 */
function isVec3(value) {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    Number.isFinite(value[2])
  )
}

/** @param {number[]} a @param {number[]} b */
function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/** @param {number[]} a @param {number[]} b @returns {number[]} */
function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

/** @param {number[]} v */
function length(v) {
  return Math.hypot(v[0], v[1], v[2])
}

/**
 * 单位化；零向量返回 `undefined`（而不是 NaN 数组）。
 *
 * @param {number[]} v
 * @returns {number[]|undefined}
 */
function unitOrUndefined(v) {
  const magnitude = length(v)
  if (!(magnitude > EPS)) return undefined
  return [v[0] / magnitude, v[1] / magnitude, v[2] / magnitude]
}

/**
 * @typedef {object} Workplane
 * @property {number[]} origin 平面上的一点
 * @property {number[]} u 平面第一轴（单位向量）
 * @property {number[]} v 平面第二轴（单位向量）
 * @property {number[]} normal 法向，恒等于 `u × v`（单位向量）
 */

/**
 * 建一个工作平面；`u`、`v` 必须是单位正交向量。
 *
 * 非法输入返回 `undefined`，不抛异常（理由见文件头）。调用方要么给常量，
 * 要么先自己校验——本仓库的两个调用方（预设与 `floorWorkplane`）都合法。
 *
 * @param {number[]} origin
 * @param {number[]} u
 * @param {number[]} v
 * @returns {Workplane|undefined}
 */
export function createWorkplane(origin, u, v) {
  if (!isVec3(origin) || !isVec3(u) || !isVec3(v)) return undefined
  if (Math.abs(length(u) - 1) > EPS) return undefined
  if (Math.abs(length(v) - 1) > EPS) return undefined
  if (Math.abs(dot(u, v)) > EPS) return undefined
  const normal = unitOrUndefined(cross(u, v))
  if (normal === undefined) return undefined
  return Object.freeze({
    origin: Object.freeze([origin[0], origin[1], origin[2]]),
    u: Object.freeze([u[0], u[1], u[2]]),
    v: Object.freeze([v[0], v[1], v[2]]),
    normal: Object.freeze(normal),
  })
}

/**
 * 三个预设平面。
 *
 * 法向被任务钉死为 +Z / +Y / +X，因此 **u、v 的取向由 `u × v = normal` 反推**，
 * 而不是随便选两个世界轴：
 *
 * | 预设 | 用途 | u | v | u × v |
 * |---|---|---|---|---|
 * | `worldXY` | 平面图（俯视） | +X | +Y | +Z |
 * | `worldXZ` | 立面（从 +Y 看） | −X | +Z | +Y |
 * | `worldYZ` | 侧立面（从 +X 看） | +Y | +Z | +X |
 *
 * `worldXZ` 的 u 取 −X 不是笔误：从 +Y 俯看 XZ 平面时，屏幕右方是 −X、
 * 上方是 +Z，右手基必须是 `(−X, +Z, +Y)`。若硬取 `u=+X, v=+Z`，
 * `u × v = −Y`，法向就与任务要求的 +Y 相反。
 */
export const WORKPLANE_PRESETS = Object.freeze({
  worldXY: createWorkplane([0, 0, 0], [1, 0, 0], [0, 1, 0]),
  worldXZ: createWorkplane([0, 0, 0], [-1, 0, 0], [0, 0, 1]),
  worldYZ: createWorkplane([0, 0, 0], [0, 1, 0], [0, 0, 1]),
})

/**
 * 射线与平面求交：`origin3 + t · direction3` 落在平面上时的点。
 *
 * `direction3` **不必是单位向量**：`distance` 统一换算成沿射线的**长度**
 * （与输入同单位），这样视口拿到的深度不随 three 是否归一化而变。
 *
 * 以下情况返回 `undefined`：
 * - 方向为零、或视线与平面平行（`|n · d̂| < 1e-9`）；
 * - 交点在射线**背后**（`t < 0`）；
 * - 输入畸形（NaN / 非 3 维 / 平面缺字段）。
 *
 * 不返回 NaN 点：调用方拿到 `undefined` 就知道"这一次没有落点"。
 *
 * @param {number[]} origin3
 * @param {number[]} direction3
 * @param {{origin:number[], normal:number[]}} plane
 * @returns {{point:number[], distance:number}|undefined}
 */
export function intersectRay(origin3, direction3, plane) {
  if (!isVec3(origin3) || !isVec3(direction3)) return undefined
  if (plane === null || typeof plane !== 'object') return undefined
  if (!isVec3(plane.origin) || !isVec3(plane.normal)) return undefined

  const directionLength = length(direction3)
  if (!(directionLength > EPS)) return undefined
  // 法向先归一化：判"平行"用的必须是余弦，而不是依赖调用方给的单位法向。
  const normal = unitOrUndefined(plane.normal)
  if (normal === undefined) return undefined

  const denominator = dot(normal, direction3)
  const cosine = denominator / directionLength
  if (Math.abs(cosine) < EPS) return undefined

  const toPlane = [
    plane.origin[0] - origin3[0],
    plane.origin[1] - origin3[1],
    plane.origin[2] - origin3[2],
  ]
  const t = dot(normal, toPlane) / denominator
  let distance = t * directionLength
  // `t < 0` 才是"背后"；浮点噪声（-1e-17）不能把正好落在平面上的点判掉。
  if (distance < -EPS) return undefined
  if (distance < 0) distance = 0

  const point = [
    origin3[0] + direction3[0] * t,
    origin3[1] + direction3[1] * t,
    origin3[2] + direction3[2] * t,
  ]
  if (!isVec3(point)) return undefined
  return { point: Object.freeze(point), distance }
}

/**
 * 把世界点投影到平面坐标 `(a, b)`：`point ≈ origin + a·u + b·v + 法向分量`。
 *
 * 这是**正投影**：点在平面外时，法向分量被丢掉（得到平面上最近的点）。
 * 因此"世界点 → 平面坐标 → 世界点"的往返只对**平面上**的点误差为 0。
 *
 * @param {number[]} point
 * @param {{origin:number[], u:number[], v:number[]}} plane
 * @returns {{a:number, b:number}|undefined}
 */
export function projectToPlane(point, plane) {
  if (!isVec3(point)) return undefined
  if (plane === null || typeof plane !== 'object') return undefined
  if (!isVec3(plane.origin) || !isVec3(plane.u) || !isVec3(plane.v)) return undefined
  const offset = [point[0] - plane.origin[0], point[1] - plane.origin[1], point[2] - plane.origin[2]]
  return { a: dot(offset, plane.u), b: dot(offset, plane.v) }
}

/**
 * 平面坐标 `(a, b)` → 世界点（`projectToPlane` 的逆，平面上严格往返）。
 *
 * 单独导出是因为视口"把网格中心放到平面上"也要用它；让视口自己写
 * `origin + a·u + b·v` 就等于把同一公式抄了两份。
 *
 * @param {{origin:number[], u:number[], v:number[]}} plane
 * @param {number} a
 * @param {number} b
 * @returns {number[]|undefined}
 */
export function pointOnPlane(plane, a, b) {
  if (plane === null || typeof plane !== 'object') return undefined
  if (!isVec3(plane.origin) || !isVec3(plane.u) || !isVec3(plane.v)) return undefined
  if (!Number.isFinite(a) || !Number.isFinite(b)) return undefined
  return Object.freeze([
    plane.origin[0] + a * plane.u[0] + b * plane.v[0],
    plane.origin[1] + a * plane.u[1] + b * plane.v[1],
    plane.origin[2] + a * plane.u[2] + b * plane.v[2],
  ])
}

/**
 * 工作平面网格的布局：以 `spacing` 为基本格，模型太大时按 1→2→5→10… 加粗，
 * 让网格保持"看得清又不糊成一片"。
 *
 * 单位随调用方（视口用米）：`span` 是模型在平面里的跨度，`spacing` 是格距。
 * 返回值同样用该单位：`half` 是网格半边长，`cell` 是实际格距。
 *
 * 为什么不直接复用 `niceGridSize`：那个是给"永远水平的地面"按 20 格
 * 推的，不保证格距是 1 m；楼层锁定要的是**1 m 一格**（`gridSpacing` 的
 * 默认 1000 mm），只在模型过大时才按整数倍放粗。
 *
 * @param {number} span 模型在平面里的最大跨度
 * @param {number} spacing 基本格距（米），来自 `floorWorkplane` 的 mm/1000
 * @param {number} [maxDivisions=60] 半边长最多多少格（控制顶点数）
 * @returns {{cell:number, half:number, divisions:number}}
 */
export function workplaneGridLayout(span, spacing, maxDivisions = 60) {
  const base = Number.isFinite(spacing) && spacing > 0 ? spacing : 1
  const limit = Number.isFinite(maxDivisions) && maxDivisions >= 4 ? Math.floor(maxDivisions) : 60
  const modelSpan = Number.isFinite(span) && span > 0 ? span : base * 8
  // 目标半边长取模型半跨的 0.8 倍（整张网格约为模型跨度 1.6 倍），
  // 边缘才不会正好切在构件上。
  const target = Math.max(modelSpan * 0.8, base * 4)
  const factors = [2, 2.5, 2]
  let cell = base
  let guard = 0
  while (target / cell > limit && guard < 64) {
    cell *= factors[guard % factors.length]
    guard += 1
  }
  const divisions = Math.min(Math.max(Math.ceil(target / cell), 4), limit)
  return { cell, half: divisions * cell, divisions }
}

/**
 * 楼层锁定：世界 XY 平面在给定 Z 处的实例。
 *
 * 多带两件**只用于显示**的元数据：
 * - `floorZ`：Z 坐标（调用方把它当楼层标高，避免再传一遍）；
 * - `gridSpacing`：网格间距，默认 **1000 mm（1 m）**，可传。
 *
 * 数学部分完全复用 `createWorkplane`，所以 `normal` 仍然是 `u × v = +Z`。
 *
 * @param {number} z 标高（与调用方同单位；仓库界面口径是 mm）
 * @param {number} [gridSpacing=1000] 网格间距（同上单位）
 * @returns {(Workplane & {floorZ:number, gridSpacing:number})|undefined}
 */
export function floorWorkplane(z, gridSpacing = 1000) {
  if (!Number.isFinite(z)) return undefined
  if (!Number.isFinite(gridSpacing) || gridSpacing <= 0) return undefined
  const plane = createWorkplane([0, 0, z], [1, 0, 0], [0, 1, 0])
  if (plane === undefined) return undefined
  return Object.freeze({ ...plane, floorZ: z, gridSpacing })
}
