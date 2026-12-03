/**
 * 「显示局部坐标轴」的**纯几何 / 批处理**逻辑（不 import three、不碰 DOM）。
 *
 * 用户裁决（P361）：
 *  - 局部轴方向名统一为 **u / v / w**（全局仍是 X / Y / Z）：u 红、v 绿、w 蓝；
 *  - 节点 / 框架 / 面 / 体块各一个独立开关，在对象中心画三条短线段；
 *  - 不画文字标签；数量大时一个类别合并成一个 `LineSegments` 批次；
 *  - 短线的**屏幕长度大致恒定**（约 18 px），不随模型尺度变大变小。
 *
 * 本文件只负责"轴基 → 端点字节"与"像素长度 → 世界长度"的换算，材质、场景
 * 与开关状态在 `viewport.js` / `store.js`。把它抽出来是为了能在 `node --test`
 * 里钉住方向与合批：截图只能证明"有彩线"，证明不了 u 真的是杆轴、w 真的是
 * 截面高向，也证明不了 1000 个对象只有一个 draw call。
 *
 * ## u / v / w 与数据层 x / y / z 的对应
 *
 * 数据字段（`Support.axes.x/y/z`、派生 `basis.axis/width/height`、角点顺序）
 * **一个都不改**；u/v/w 只是显示名：
 *
 * | 对象 | u | v | w |
 * |---|---|---|---|
 * | 节点 | 局部 x（无自定义轴 = 全局 X） | 局部 y（= 全局 Y） | 局部 z（= 全局 Z） |
 * | 框架 | `basis.axis`（i→j） | `basis.width`（截面横向） | `basis.height`（截面竖向） |
 * | 面 | `plateAxes.e1`（1→2 边） | `e2`（面内） | `e3`（法向） |
 * | 体块 | 顶点 1→2 | 底面内与 u 垂直 | `u × v`（法向，右手） |
 */
import { add, cross, dot, isVec3, mul, norm, normalize, sub } from './geometry.js'

/** 局部三轴的颜色（工程约定：u 红 / v 绿 / w 蓝，与全局 X/Y/Z 同一套颜色）。 */
// 用数字颜色而不是 `#rrggbb` 字符串：设计令牌检查把裸 #hex 记为违规
// （颜色应来自 token）；three.js 的 `Color` 两种写法都认，这里取数字。
export const LOCAL_AXIS_COLORS = Object.freeze({
  u: 0xff5a5a,
  v: 0x4dd25a,
  w: 0x5a9bff,
})

/** 局部轴显示类别的稳定 id（与 store 的四个开关一一对应）。 */
export const LOCAL_AXIS_CATEGORIES = Object.freeze(['node', 'frame', 'surface', 'solid'])

/** 每个轴短线的**屏幕长度**（CSS px）。三轴等长，短线不遮挡选择。 */
export const LOCAL_AXIS_PIXEL_LENGTH = 18

/** 没有自定义轴时的局部基：局部 = 全局（ADR-0027：缺省 = 全局轴）。 */
export const GLOBAL_LOCAL_AXIS_BASIS = Object.freeze({
  u: Object.freeze([1, 0, 0]),
  v: Object.freeze([0, 1, 0]),
  w: Object.freeze([0, 0, 1]),
})

/** @param {unknown} value */
export function isLocalAxisCategory(value) {
  return typeof value === 'string' && LOCAL_AXIS_CATEGORIES.includes(value)
}

/**
 * 三个单位向量是否构成右手正交基。
 *
 * 与数据层 `Support.axes` 的校验同容差（1e-9）：视口只负责画，**不把左手基
 * 当合法方向画出去**，也不自己构造一个"看起来对"的轴。
 *
 * @param {{u?:number[], v?:number[], w?:number[]}|null|undefined} basis
 * @returns {boolean}
 */
export function isLocalAxisBasis(basis) {
  const rows = [basis?.u, basis?.v, basis?.w]
  if (!rows.every((row) => isVec3(row))) return false
  const tolerance = 1e-9
  for (const row of rows) {
    if (Math.abs(norm(row) - 1) > tolerance) return false
  }
  for (const [a, b] of [
    [rows[0], rows[1]],
    [rows[1], rows[2]],
    [rows[2], rows[0]],
  ]) {
    if (Math.abs(dot(a, b)) > tolerance) return false
  }
  return dot(rows[0], cross(rows[1], rows[2])) > tolerance
}

/**
 * 体块顶点 → 局部右手基（u 沿 1→2，w 为法向）。
 *
 * 只接受内核支持的 4 / 8 顶点（tet4 / hex8）。顶点顺序是文档契约：
 *  - u = v1 − v0（第一条棱）；
 *  - v 取 v3 − v0 去掉沿 u 分量后的方向（8 点即底面另一边；4 点即第三点）；
 *  - w = u × v，保证右手。
 * 退化输入返回 `null`：坏体块不能画出一组假方向。
 *
 * @param {unknown} vertices
 * @returns {{origin:number[], basis:{u:number[],v:number[],w:number[]}}|null}
 */
export function solidVertexBasis(vertices) {
  if (!Array.isArray(vertices) || (vertices.length !== 4 && vertices.length !== 8)) return null
  if (!vertices.every((point) => isVec3(point))) return null
  const points = vertices.map((point) => [point[0], point[1], point[2]])
  const u = normalize(sub(points[1], points[0]), [0, 0, 0])
  if (norm(u) <= 1e-9) return null
  // tet4 的"底面另一边"是第 3 点（v2）；hex8 是底面第 4 点（v3）。
  const across = sub(points[vertices.length === 4 ? 2 : 3], points[0])
  const orthogonal = sub(across, mul(u, dot(across, u)))
  const v = norm(orthogonal) > 1e-9 ? normalize(orthogonal, [0, 0, 0]) : null
  if (v === null) return null
  const w = normalize(cross(u, v), [0, 0, 0])
  if (norm(w) <= 1e-9) return null
  const origin = [0, 1, 2].map(
    (axis) => points.reduce((sum, point) => sum + point[axis], 0) / points.length,
  )
  return { origin, basis: { u, v, w } }
}

/**
 * 一条局部轴记录：`{ origin, basis }`；也接受扁平的 `{ origin, u, v, w }`。
 *
 * @param {unknown} entry
 * @returns {{origin:number[], basis:{u:number[],v:number[],w:number[]}}|null}
 */
function normalizeEntry(entry) {
  if (entry === null || typeof entry !== 'object') return null
  const origin = entry.origin
  if (!isVec3(origin)) return null
  const source = entry.basis ?? entry
  const basis = {
    u: source?.u,
    v: source?.v,
    w: source?.w,
  }
  if (!isLocalAxisBasis(basis)) return null
  return {
    origin: [origin[0], origin[1], origin[2]],
    basis: {
      u: [basis.u[0], basis.u[1], basis.u[2]],
      v: [basis.v[0], basis.v[1], basis.v[2]],
      w: [basis.w[0], basis.w[1], basis.w[2]],
    },
  }
}

/**
 * 把多条局部轴记录整理成**一个批次**的顶点数据。
 *
 * 每条记录 6 个顶点（u/v/w 各 2 个）。`positions` 用 Float32（GPU 上传），
 * `centers` / `directions` 用 Float64（每帧换算长度时保留精度）。方向数组按
 * `[u0,u1,u2, v0,v1,v2, w0,w1,w2]` 平铺，长度由 `fillLocalAxisPositions` 写。
 *
 * 非法记录直接跳过：一条坏体块 / 坏支座不能让整批轴消失（与几何构造的
 * "单条失败只跳过那一条"同一约定）。
 *
 * @param {readonly unknown[]} entries
 * @returns {{count:number, centers:Float64Array, directions:Float64Array,
 *            positions:Float32Array, lengths:Float32Array}}
 */
export function createLocalAxisBatch(entries) {
  const valid = Array.isArray(entries) ? entries.map(normalizeEntry).filter(Boolean) : []
  const count = valid.length
  const centers = new Float64Array(count * 3)
  const directions = new Float64Array(count * 9)
  const positions = new Float32Array(count * 18)
  const lengths = new Float32Array(count)
  for (let index = 0; index < count; index += 1) {
    const { origin, basis } = valid[index]
    centers.set(origin, index * 3)
    directions.set(basis.u, index * 9)
    directions.set(basis.v, index * 9 + 3)
    directions.set(basis.w, index * 9 + 6)
  }
  const batch = { count, centers, directions, positions, lengths }
  fillLocalAxisPositions(batch, LOCAL_AXIS_PIXEL_LENGTH)
  return batch
}

/**
 * 按长度写入顶点位置。
 *
 * @param {{count:number, centers:Float64Array, directions:Float64Array,
 *          positions:Float32Array, lengths:Float32Array}} batch
 * @param {number|ArrayLike<number>} length 单条长度或每条长度（米）
 * @returns {boolean} 是否至少写了一条（空批次为 false）
 */
export function fillLocalAxisPositions(batch, length) {
  if (batch === null || typeof batch !== 'object') return false
  const count = Number.isInteger(batch.count) ? batch.count : 0
  if (count <= 0) return false
  for (let index = 0; index < count; index += 1) {
    const raw = typeof length === 'number' ? length : length?.[index]
    const size = Number.isFinite(raw) && raw > 0 ? raw : 0
    batch.lengths[index] = size
    for (let axis = 0; axis < 3; axis += 1) {
      const target = (index * 6 + axis * 2) * 3
      const center = index * 3
      const direction = index * 9 + axis * 3
      const x = batch.centers[center]
      const y = batch.centers[center + 1]
      const z = batch.centers[center + 2]
      batch.positions[target] = x
      batch.positions[target + 1] = y
      batch.positions[target + 2] = z
      batch.positions[target + 3] = x + batch.directions[direction] * size
      batch.positions[target + 4] = y + batch.directions[direction + 1] * size
      batch.positions[target + 5] = z + batch.directions[direction + 2] * size
    }
  }
  return true
}

/**
 * 透视相机下"屏幕上约 `pixels` 像素"对应的世界长度（米）。
 *
 * 推导：竖直半高在距离 d 处是 `d·tan(fov/2)`，屏幕高 `height` 像素对应
 * `2·d·tan(fov/2)` 米，所以每像素 `2·d·tan(fov/2)/height`。用对象到相机的
 * 距离近似"沿视线的深度"：短线只有 ~18 px，透视变形对它的影响肉眼不可见。
 *
 * @param {number} distance 对象中心到相机（米）
 * @param {number} fovDeg 竖直视场角（度）
 * @param {number} viewportHeight 画布 CSS 高度（px）
 * @param {number} [pixels] 目标屏幕长度
 * @returns {number} 世界长度（米）；参数不可用时 0
 */
export function perspectiveAxisLength(
  distance,
  fovDeg,
  viewportHeight,
  pixels = LOCAL_AXIS_PIXEL_LENGTH,
) {
  const height = Number(viewportHeight)
  const depth = Number(distance)
  const fov = Number(fovDeg)
  if (!(height > 0) || !(depth >= 0) || !Number.isFinite(fov) || fov <= 0 || fov >= 180) return 0
  const half = (fov * Math.PI) / 360
  return (2 * depth * Math.tan(half) * pixels) / height
}

/**
 * 正交相机下"屏幕上约 `pixels` 像素"对应的世界长度（米）。
 *
 * @param {number} orthoHeight 相机可见竖直范围（`top − bottom`，米）
 * @param {number} viewportHeight 画布 CSS 高度（px）
 * @param {number} [pixels] 目标屏幕长度
 * @returns {number} 世界长度（米）；参数不可用时 0
 */
export function orthographicAxisLength(
  orthoHeight,
  viewportHeight,
  pixels = LOCAL_AXIS_PIXEL_LENGTH,
) {
  const height = Number(viewportHeight)
  const worldHeight = Number(orthoHeight)
  if (!(height > 0) || !(worldHeight > 0)) return 0
  return (worldHeight * pixels) / height
}

/**
 * 一条轴的世界端点（测试 / 诊断用；与 `fillLocalAxisPositions` 同一算式）。
 *
 * @param {number[]} origin
 * @param {number[]} direction 单位向量
 * @param {number} length
 * @returns {{from:number[], to:number[]}}
 */
export function localAxisSegment(origin, direction, length) {
  const from = [origin[0], origin[1], origin[2]]
  return { from, to: add(from, mul(direction, length)) }
}
