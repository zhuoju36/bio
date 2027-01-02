/**
 * 建筑基底投影并集（ADR-0067 M0 §2："处理裙房/塔楼垂直投影重叠去重，
 * 避免简单把每层面积乱加"）。
 *
 * 本文件不碰 DOM、不碰 three、不发请求：浏览器面板（M1）与 Node 测试跑同一份
 * 实现。输入输出都是**纯毫米**的二维多边形，Z 一律忽略（投影到 XY 平面）。
 *
 * ## 两级保真（结果里显式标注，不伪造精确度）
 *
 * | 输入 | 方法 | `exact` | 面积 |
 * |---|---|---|---|
 * | 全部为**正交多边形**（每条边平行 X 或 Y） | `rectilinear-sweep` | `true` | 精确并集 |
 * | 只要有一个非正交多边形 | `grid-sampling` | `false` | 网格采样估算 |
 *
 * **正交精确并集**：把所有顶点的 Y 坐标做坐标压缩，得到若干水平条带；每个条带
 * 内，用"水平线（条带中线）与多边形边求交 → 交点排序 → 两两配对"得到该条带里
 * 每个多边形覆盖的 X 区间，再对这些区间做并集（合并重叠），宽度 × 条带高即为
 * 该条带的并集面积。条带数 O(n)、每条带扫 O(n) 条边，总复杂度 **O(n²)**（n 为
 * 总顶点数，ADR 口径 n < 200 完全够用）。正交多边形在条带中线处不会与水平边
 * 重合，因此没有退化求交；裙房内落两座塔楼时区间自然合并，重叠只算一次。
 *
 * **非正交降级**：取全部顶点的包围盒，按 `resolution × resolution`（默认
 * 200 × 200）个单元格，用单元格中心做奇偶射线法判定是否落在任一多边形内，
 * 面积 = 命中单元格数 × 单元格面积。它**永远**返回 `exact: false`，并带上实际
 * `resolution`，调用方必须把结果当估算值展示。
 *
 * ## 退化与空输入
 *
 * - 空输入（`[]`）是合法的"没有基底"：`{ ok:true, exact:true, area:0 }`；
 * - 多边形少于 3 个点、含非有限坐标、去重后不足 3 个不同点、面积为 0 →
 *   `{ ok:false, reason }`（整单失败，不静默丢弃某个基底）；
 * - 不做自交合法性校验（M0 的输入来自已校验的体块/红线；自交多边形不是本层
 *   该猜的东西）。
 */

import { t } from '../i18n.js'
/** 坐标去重 / 正交判定的绝对容差（mm）：1e-6 mm = 1 nm。 */
const EPSILON = 1e-6

/** 判定"零面积"的绝对阈值（mm²）：小于 1 nm² 视为退化。 */
const ZERO_AREA = 1e-6

/** 非正交多边形的默认采样分辨率：200 × 200。 */
export const DEFAULT_SAMPLING_RESOLUTION = 200

/** 正交精确并集的方法名（结果口径字段）。 */
export const RECTILINEAR_METHOD = 'rectilinear-sweep'

/** 非正交降级的方法名（结果口径字段）。 */
export const SAMPLING_METHOD = 'grid-sampling'

/**
 * 二维多边形面积（shoelace，取绝对值；mm²）。
 *
 * 退化输入（非数组 / 少于 3 点 / 非有限坐标）返回 0，不抛异常：调用方要的是
 * "这个轮廓有没有面积"，而不是一个 NaN 传播进汇总。
 */
export function polygonArea2d(points) {
  if (!Array.isArray(points) || points.length < 3) return 0
  let twice = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    const next = points[(index + 1) % points.length]
    if (!Array.isArray(current) || !Array.isArray(next)) return 0
    const x1 = current[0]
    const y1 = current[1]
    const x2 = next[0]
    const y2 = next[1]
    if (
      !Number.isFinite(x1) ||
      !Number.isFinite(y1) ||
      !Number.isFinite(x2) ||
      !Number.isFinite(y2)
    ) {
      return 0
    }
    twice += x1 * y2 - x2 * y1
  }
  if (!Number.isFinite(twice)) return 0
  return Math.abs(twice) / 2
}

/**
 * 是否为正交多边形：**每一条边**（含闭合边）都平行于 X 或 Y。
 *
 * 退化输入（少于 3 点 / 非有限坐标）返回 `false`——"不构成多边形"不等于
 * "正交多边形"。
 */
export function isRectilinear(points, epsilon = EPSILON) {
  if (!Array.isArray(points) || points.length < 3) return false
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    const next = points[(index + 1) % points.length]
    if (!Array.isArray(current) || !Array.isArray(next)) return false
    const dx = Math.abs(next[0] - current[0])
    const dy = Math.abs(next[1] - current[1])
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return false
    if (dx > epsilon && dy > epsilon) return false
  }
  return true
}

/**
 * 两个简单多边形是否有**正面积重叠**（贴边/共点不算重叠）。
 *
 * 判定口径：
 *
 * 1. AABB 粗测（分离 → 直接 `false`）；
 * 2. 两者都是**正交多边形**时，用本文件的正交并集引擎比较面积：
 *    `並集面积 < areaA + areaB` ⇔ 有正面积重叠。这是精确判定（不是 AABB，
 *    也不是只对凸多边形成立的分离轴：两个 L 形可以 AABB 相交而内部不相交）；
 * 3. 任一方非正交时退回**保守粗判**（顶点包含或边段相交）。它会把"共边相邻"
 *    也判成相交，因此 M0 只承诺正交多边形的精确性，非正交场景不要依赖它做
 *    去重决策。
 *
 * 退化/非法输入返回 `false`（不抛异常；并集引擎会在此之前给出可读的
 * `{ ok:false, reason }`）。
 */
export function polygonsOverlap(a, b) {
  const normalizedA = normalizePolygon(a, t('metrics.polygon-a'))
  const normalizedB = normalizePolygon(b, t('metrics.polygon-b'))
  if (normalizedA.ok !== true || normalizedB.ok !== true) return false
  const polygonA = normalizedA.points
  const polygonB = normalizedB.points

  const boxA = boundsOf(polygonA)
  const boxB = boundsOf(polygonB)
  if (!boundsIntersect(boxA, boxB)) return false

  if (isRectilinear(polygonA) && isRectilinear(polygonB)) {
    const areaA = polygonArea2d(polygonA)
    const areaB = polygonArea2d(polygonB)
    const union = unionFootprints([
      { id: 'a', polygon: polygonA },
      { id: 'b', polygon: polygonB },
    ])
    if (union.ok !== true) return false
    // 两个算法各自求和，浮点尾差按相对容差吸收；真正的重叠一定远大于它。
    const tolerance = 1e-9 * Math.max(1, areaA + areaB)
    return union.area < areaA + areaB - tolerance
  }

  return coarseOverlap(polygonA, polygonB)
}

/**
 * 计算若干建筑基底投影的并集面积（mm²）。
 *
 * @param {readonly { id: string, polygon: readonly [number, number][] }[]} footprints
 * @param {{ resolution?: number }} [options] 非正交降级的采样分辨率（默认 200）
 * @returns
 *   | { ok: true, exact: true, area: number, method: 'rectilinear-sweep' }
 *   | { ok: true, exact: false, area: number, method: 'grid-sampling', resolution: number }
 *   | { ok: false, reason: string }
 *
 * 空输入返回 `{ ok:true, exact:true, area:0 }`；坏输入整单失败并指出基底 id。
 */
export function unionFootprints(footprints, options = {}) {
  if (!Array.isArray(footprints)) {
    return { ok: false, reason: t('metrics.footprints-must-be-an-array-of-id-polygon') }
  }
  const settings = options !== null && typeof options === 'object' ? options : {}

  const polygons = []
  for (let index = 0; index < footprints.length; index += 1) {
    const footprint = footprints[index]
    if (footprint === null || typeof footprint !== 'object' || Array.isArray(footprint)) {
      return { ok: false, reason: t('metrics.footprint-0-is-not-an-id-polygon-object', { 0: index + 1 }) }
    }
    const id =
      typeof footprint.id === 'string' && footprint.id !== '' ? footprint.id : `#${index + 1}`
    const normalized = normalizePolygon(footprint.polygon, t('metrics.footprint-0', { 0: id }))
    if (normalized.ok !== true) return normalized
    polygons.push(normalized.points)
  }

  if (polygons.length === 0) {
    return { ok: true, exact: true, area: 0, method: RECTILINEAR_METHOD }
  }

  if (polygons.every((polygon) => isRectilinear(polygon))) {
    return {
      ok: true,
      exact: true,
      area: rectilinearUnionArea(polygons),
      method: RECTILINEAR_METHOD,
    }
  }

  const resolution =
    settings.resolution === undefined ? DEFAULT_SAMPLING_RESOLUTION : settings.resolution
  if (!Number.isInteger(resolution) || resolution < 2) {
    return {
      ok: false,
      reason: t('metrics.options-resolution-must-be-an-integer-2-got-0', { 0: String(resolution) }),
    }
  }
  return {
    ok: true,
    exact: false,
    area: gridUnionArea(polygons, resolution),
    method: SAMPLING_METHOD,
    resolution,
  }
}

/* ── 内部实现 ─────────────────────────────────────────────────────── */

/** 校验/归一化一个多边形环；返回 `{ ok:true, points }` 或 `{ ok:false, reason }`。 */
function normalizePolygon(polygon, label) {
  if (!Array.isArray(polygon)) {
    return { ok: false, reason: t('metrics.0-polygon-must-be-an-x-y-array', { 0: label }) }
  }
  if (polygon.length < 3) {
    return {
      ok: false,
      reason: t('metrics.0-polygon-has-only-1-points-at-least-3-are', { 0: label, 1: polygon.length }),
    }
  }
  const points = []
  for (let index = 0; index < polygon.length; index += 1) {
    const point = polygon[index]
    if (!Array.isArray(point) || point.length < 2) {
      return { ok: false, reason: t('metrics.0-polygon-1-is-not-x-y', { 0: label, 1: index }) }
    }
    const x = point[0]
    const y = point[1]
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return { ok: false, reason: t('metrics.0-polygon-1-contains-non-finite-coordinates', { 0: label, 1: index }) }
    }
    const last = points[points.length - 1]
    if (
      last !== undefined &&
      Math.abs(x - last[0]) <= EPSILON &&
      Math.abs(y - last[1]) <= EPSILON
    ) {
      continue
    }
    points.push([x, y])
  }
  // 首尾重合是常见写法：去掉尾部重复点，不把它当成一条零长边。
  while (points.length > 1) {
    const first = points[0]
    const last = points[points.length - 1]
    if (
      Math.abs(first[0] - last[0]) <= EPSILON &&
      Math.abs(first[1] - last[1]) <= EPSILON
    ) {
      points.pop()
    } else {
      break
    }
  }
  if (points.length < 3) {
    return {
      ok: false,
      reason: t('metrics.0-after-removing-duplicates-only-1-distinct', { 0: label, 1: points.length }),
    }
  }
  if (polygonArea2d(points) <= ZERO_AREA) {
    return { ok: false, reason: t('metrics.0-area-is-0-collinear-points-or-degenerate', { 0: label }) }
  }
  return { ok: true, points }
}

/** 正交多边形的精确并集面积：Y 坐标压缩 + 每条带求 X 区间并集。 */
function rectilinearUnionArea(polygons) {
  const ys = []
  for (const polygon of polygons) {
    for (const point of polygon) ys.push(point[1])
  }
  ys.sort((a, b) => a - b)
  const cuts = []
  for (const y of ys) {
    const last = cuts[cuts.length - 1]
    if (last === undefined || y - last > EPSILON) cuts.push(y)
  }

  let area = 0
  for (let index = 0; index + 1 < cuts.length; index += 1) {
    const low = cuts[index]
    const high = cuts[index + 1]
    const height = high - low
    if (height <= 0) continue
    const middle = (low + high) / 2

    const intervals = []
    for (const polygon of polygons) {
      const xs = []
      for (let edge = 0; edge < polygon.length; edge += 1) {
        const current = polygon[edge]
        const next = polygon[(edge + 1) % polygon.length]
        const y1 = current[1]
        const y2 = next[1]
        if ((y1 <= middle && y2 > middle) || (y2 <= middle && y1 > middle)) {
          xs.push(current[0] + ((middle - y1) * (next[0] - current[0])) / (y2 - y1))
        }
      }
      // 闭合多边形与一条不过顶点的水平线相交，交点数必为偶数（奇偶规则）。
      xs.sort((a, b) => a - b)
      for (let pair = 0; pair + 1 < xs.length; pair += 2) {
        intervals.push([xs[pair], xs[pair + 1]])
      }
    }

    area += mergeIntervalWidth(intervals) * height
  }
  return area
}

/** 合并 X 区间并返回总宽度（区间可重叠、可首尾相接）。 */
function mergeIntervalWidth(intervals) {
  if (intervals.length === 0) return 0
  intervals.sort((a, b) => a[0] - b[0])
  let width = 0
  let start = intervals[0][0]
  let end = intervals[0][1]
  for (let index = 1; index < intervals.length; index += 1) {
    const [nextStart, nextEnd] = intervals[index]
    if (nextStart > end + EPSILON) {
      width += end - start
      start = nextStart
      end = nextEnd
    } else if (nextEnd > end) {
      end = nextEnd
    }
  }
  return width + (end - start)
}

/** 网格采样并集面积：单元格中心落在任一多边形内即计入。 */
function gridUnionArea(polygons, resolution) {
  const boxes = polygons.map(boundsOf)
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const box of boxes) {
    if (box.minX < minX) minX = box.minX
    if (box.minY < minY) minY = box.minY
    if (box.maxX > maxX) maxX = box.maxX
    if (box.maxY > maxY) maxY = box.maxY
  }
  const stepX = (maxX - minX) / resolution
  const stepY = (maxY - minY) / resolution
  if (!(stepX > 0) || !(stepY > 0)) return 0

  let hits = 0
  for (let column = 0; column < resolution; column += 1) {
    const x = minX + (column + 0.5) * stepX
    for (let row = 0; row < resolution; row += 1) {
      const y = minY + (row + 0.5) * stepY
      for (let index = 0; index < polygons.length; index += 1) {
        const box = boxes[index]
        if (x < box.minX || x > box.maxX || y < box.minY || y > box.maxY) continue
        if (pointInPolygon(x, y, polygons[index])) {
          hits += 1
          break
        }
      }
    }
  }
  return hits * stepX * stepY
}

/** 奇偶射线法；落在边界上算"内部"（采样中心极少正好压线，但语义要确定）。 */
function pointInPolygon(x, y, polygon) {
  let inside = false
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
    const xi = polygon[index][0]
    const yi = polygon[index][1]
    const xj = polygon[previous][0]
    const yj = polygon[previous][1]
    if (pointOnSegment(x, y, xi, yi, xj, yj)) return true
    const crosses =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi
    if (crosses) inside = !inside
  }
  return inside
}

/** 点是否落在线段上（含端点；容差按线段长度缩放）。 */
function pointOnSegment(x, y, x1, y1, x2, y2) {
  const cross = (x - x1) * (y2 - y1) - (y - y1) * (x2 - x1)
  const length = Math.hypot(x2 - x1, y2 - y1)
  if (Math.abs(cross) > EPSILON * Math.max(1, length)) return false
  return (
    x >= Math.min(x1, x2) - EPSILON &&
    x <= Math.max(x1, x2) + EPSILON &&
    y >= Math.min(y1, y2) - EPSILON &&
    y <= Math.max(y1, y2) + EPSILON
  )
}

/** 多边形包围盒。 */
function boundsOf(polygon) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const point of polygon) {
    if (point[0] < minX) minX = point[0]
    if (point[0] > maxX) maxX = point[0]
    if (point[1] < minY) minY = point[1]
    if (point[1] > maxY) maxY = point[1]
  }
  return { minX, minY, maxX, maxY }
}

/** AABB 是否有交集（贴边算相交，交给后续精确判定）。 */
function boundsIntersect(a, b) {
  return a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY
}

/**
 * 非正交多边形的保守相交判定：顶点包含或边段相交。
 *
 * 明确写清局限：共边相邻也会被判为相交；只作为 `polygonsOverlap` 在非正交
 * 输入上的兜底，不进入并集面积计算。
 */
function coarseOverlap(polygonA, polygonB) {
  for (const point of polygonA) {
    if (pointInPolygon(point[0], point[1], polygonB)) return true
  }
  for (const point of polygonB) {
    if (pointInPolygon(point[0], point[1], polygonA)) return true
  }
  for (let i = 0; i < polygonA.length; i += 1) {
    const a1 = polygonA[i]
    const a2 = polygonA[(i + 1) % polygonA.length]
    for (let j = 0; j < polygonB.length; j += 1) {
      const b1 = polygonB[j]
      const b2 = polygonB[(j + 1) % polygonB.length]
      if (segmentsIntersect(a1, a2, b1, b2)) return true
    }
  }
  return false
}

/** 线段是否有公共点（含共线重叠；端点接触算相交）。 */
function segmentsIntersect(a1, a2, b1, b2) {
  const d1 = orientation(b1, b2, a1)
  const d2 = orientation(b1, b2, a2)
  const d3 = orientation(a1, a2, b1)
  const d4 = orientation(a1, a2, b2)
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true
  }
  if (Math.abs(d1) <= EPSILON && onSegment(a1[0], a1[1], b1[0], b1[1], b2[0], b2[1])) {
    return true
  }
  if (Math.abs(d2) <= EPSILON && onSegment(a2[0], a2[1], b1[0], b1[1], b2[0], b2[1])) {
    return true
  }
  if (Math.abs(d3) <= EPSILON && onSegment(b1[0], b1[1], a1[0], a1[1], a2[0], a2[1])) {
    return true
  }
  if (Math.abs(d4) <= EPSILON && onSegment(b2[0], b2[1], a1[0], a1[1], a2[0], a2[1])) {
    return true
  }
  return false
}

/** 叉积定向（>0 左侧，<0 右侧，=0 共线）。 */
function orientation(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

/** 点 c 是否在线段 ab 上（已由调用方判共线）。 */
function onSegment(ax, ay, bx, by, cx, cy) {
  return (
    cx >= Math.min(ax, bx) - EPSILON &&
    cx <= Math.max(ax, bx) + EPSILON &&
    cy >= Math.min(ay, by) - EPSILON &&
    cy <= Math.max(ay, by) + EPSILON
  )
}
