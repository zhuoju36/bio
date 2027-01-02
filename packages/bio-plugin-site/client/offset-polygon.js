/**
 * 二维多边形的**几何内核**：内缩（用地红线 → 退界控制线）、简单性判定、
 * 点在多边形内（射线法）的纯函数（ADR-0065 M1）。
 *
 * 本文件不碰 DOM、不碰 three、不发请求：浏览器面板与 Node 测试跑同一份实现。
 * 输入输出都是 `[x, y]` 数组（文档单位 mm；函数本身不做单位假设，数值按输入）。
 *
 * ## 内缩算法口径
 *
 * **内缩方向**：先由 shoelace 有向面积判定环的方向（CCW `+1` / CW `-1`）。
 * 每条有向边的**内法向**：
 *
 * ```text
 * CCW：内部在边左侧 → n = (-dy, dx)
 * CW ：内部在边右侧 → n = ( dy, -dx)
 * ```
 *
 * 每条边沿内法向平移自己的退距 `w_i`，得到该边的偏移直线；相邻两条偏移直线
 * 求交（miter join）得到新顶点。因此"退距 = 红线向内缩进的垂直距离"，
 * 输入恒为正数（负数不是"外扩"，外扩请调用方自己反向处理，本函数明确拒绝）。
 *
 * **miter 截断**：miter 顶点到原顶点的距离 `|M - V| = w / sin(θ/2)`（θ 为内角）。
 * 当它超过 `miterLimit × max(w_prev, w_i)`（默认 `miterLimit = 8`）时，把该顶点
 * **沿角平分线截断**到 `limit` 处（miter-clip，等价于 SVG `stroke-miterlimit`
 * 的截断语义）：不产生长尖刺、环仍然闭合，并且截断一律进 `warnings`。
 * 代价要写清：截断点不在两条偏移线上，所以尖角附近的退界线**比严格退距更靠外**
 * （少退了一点），这是"宁可少退也不自交"的取舍。
 *
 * **输出校验**（失败返回 `{ok:false, reason}`，绝不返回坏几何）：
 *
 *  1. 有效顶点 ≥ 3（去重后）；
 *  2. 有向面积非零、符号与输入一致（方向不变）；
 *  3. 面积严格小于输入面积（内缩必须变小）；
 *  4. 简单多边形：所有非相邻边两两做段相交检测（O(n²)，n 一般 < 200），
 *     尖角/窄边导致的真实世界自交在这里被挡住；
 *  5. 未截断的顶点必须在**红线内部且离边界 ≥ 最小退距**——这条挡住
 *     "退距量超过红线内切尺寸、偏移线在中心交叉后反而绕出一个反向小环"
 *     （例如 1000×1000 的红线退 600：面积/方向/简单性全都看着正常，
 *     但那个环其实不是任何合法退界线）。截断点只检"在红线内部"。
 *
 * ## 退距规则（`rules`）
 *
 * ```js
 * offsetPolygon2d(points, {
 *   default: 100,                 // 默认退距（mm，正数）
 *   bySide: { east: 100, 南: 200, 'edge-4': 300 },  // 按方向 / 按边序号
 *   byEdge: { 1: 120, 'edge-3': 80 },               // 按边序号（1 基）
 *   miterLimit: 8,                // miter 截断阈值（默认 8）
 * })
 * ```
 *
 * - 边序号 **1 基**，按输入点序（第 1 条边 = 点 1 → 点 2）。
 * - 方向键取该边**外法向**的主轴：`east`(+X) / `west`(-X) / `north`(+Y) /
 *   `south`(-Y)；也接受中文 `东/西/北/南`。非轴对齐的斜边按主轴归类。
 * - 优先级：`byEdge[i]` > `bySide['edge-i']` > `bySide[side]` > `default`；
 *   某条边一条规则都匹配不到时整体失败（列出是第几条边、哪个方向），
 *   不做"默认 0"——少配一条退距线就是错的规划线。
 * - 键的写法只允许这三种（方向名 / `edge-N` / 纯数字）；未知键直接失败，
 *   避免 `bySide: { eastn: 100 }` 这种拼写错误变成"没生效但没人发现"。
 */

import { t } from './i18n.js'
/** 输入环去重用的绝对容差（mm；只用来合并"同一个点写了两遍"）。 */
const INPUT_EPSILON = 1e-9

/** 输出环去重容差：小于 1e-6 mm（1 nm）的相邻点没有几何意义。 */
const OUTPUT_EPSILON = 1e-6

/** 两条单位方向向量平行的判定阈值（叉积 = sin(夹角)）。 */
const PARALLEL_EPSILON = 1e-12

/** 默认 miter 截断阈值：miter 长度 > 8 × 退距时沿角平分线截断。 */
export const DEFAULT_MITER_LIMIT = 8

/** 点在多边形边界上的判定容差（mm）——落在边界上的点算"内部"。 */
export const BOUNDARY_TOLERANCE = 1e-6

/** 方向键（外法向主轴）；顺序固定，供 UI 生成逐边输入框。 */
export const COMPASS_SIDES = Object.freeze(['east', 'south', 'west', 'north'])

/** 方向键的中文/别名 → 规范键。 */
const SIDE_ALIASES = Object.freeze({
  east: 'east',
  东: 'east',
  south: 'south',
  南: 'south',
  west: 'west',
  西: 'west',
  north: 'north',
  北: 'north',
})

/** 方向键 → 当前语言标签。 */
export function sideLabel(side) {
  switch (side) {
    case 'east':
      return t('site.east')
    case 'south':
      return t('site.south')
    case 'west':
      return t('site.west')
    case 'north':
      return t('site.north')
    default:
      return String(side)
  }
}

/** 方向键 → 当前语言标签映射（通过 getter 动态求值，避免模块加载时冻结语言）。 */
export const SIDE_LABELS = Object.freeze({
  get east() {
    return t('site.east')
  },
  get south() {
    return t('site.south')
  },
  get west() {
    return t('site.west')
  },
  get north() {
    return t('site.north')
  },
})

/** 闭包失败结果。 */
function fail(reason) {
  return { ok: false, reason }
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPoint(value) {
  return Array.isArray(value) && value.length >= 2 && isFiniteNumber(value[0]) && isFiniteNumber(value[1])
}

function distance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1])
}

/**
 * 有向面积（shoelace，CCW 为正，忽略首尾重复点）。
 *
 * 参数非法 / 点数不足 / 坐标非有限 → 0（与 `site-context.js` 的 `polygonArea2d`
 * 同一口径，但这里保留符号）。
 */
export function signedArea2d(points) {
  if (!Array.isArray(points) || points.length < 3) return 0
  let sum = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    const next = points[(index + 1) % points.length]
    if (!isPoint(current) || !isPoint(next)) return 0
    sum += current[0] * next[1] - next[0] * current[1]
  }
  return sum / 2
}

/** 环的方向：`1` = CCW，`-1` = CW，`0` = 退化（面积为 0 / 非法）。 */
export function polygonOrientation(points) {
  const area = signedArea2d(points)
  if (area > 0) return 1
  if (area < 0) return -1
  return 0
}

/** 去掉连续重复点与重复末点（与 `site-context.js` 的 `cleanRing` 同口径）。 */
function cleanRing(points) {
  const cleaned = []
  for (const point of points) {
    const previous = cleaned.at(-1)
    if (previous !== undefined && distance(previous, point) <= INPUT_EPSILON) continue
    cleaned.push([point[0], point[1]])
  }
  const first = cleaned[0]
  const last = cleaned.at(-1)
  if (first !== undefined && last !== undefined && cleaned.length > 1 && distance(first, last) <= INPUT_EPSILON) {
    cleaned.pop()
  }
  return cleaned
}

/** 二维叉积（标量）：正 = 逆时针。 */
function cross2(ax, ay, bx, by) {
  return ax * by - ay * bx
}

/** 点是否在线段 `a-b` 的轴对齐包围盒内（含容差）。 */
function withinBox(a, b, point, tolerance) {
  return (
    point[0] >= Math.min(a[0], b[0]) - tolerance &&
    point[0] <= Math.max(a[0], b[0]) + tolerance &&
    point[1] >= Math.min(a[1], b[1]) - tolerance &&
    point[1] <= Math.max(a[1], b[1]) + tolerance
  )
}

/**
 * 两段线段是否相交（含端点接触与共线重叠）。
 *
 * `tolerance` 是**叉积**的容差（面积量纲）：调用方按多边形尺度传
 * `1e-12 × extent²`，避免"1e5 mm 的坐标上浮点噪声被当成相交"。
 *
 * @returns {boolean}
 */
export function segmentsIntersect(a, b, c, d, tolerance = 0) {
  if (!isPoint(a) || !isPoint(b) || !isPoint(c) || !isPoint(d)) return false
  const sign = (value) => (value > tolerance ? 1 : value < -tolerance ? -1 : 0)
  const d1 = cross2(b[0] - a[0], b[1] - a[1], c[0] - a[0], c[1] - a[1])
  const d2 = cross2(b[0] - a[0], b[1] - a[1], d[0] - a[0], d[1] - a[1])
  const d3 = cross2(d[0] - c[0], d[1] - c[1], a[0] - c[0], a[1] - c[1])
  const d4 = cross2(d[0] - c[0], d[1] - c[1], b[0] - c[0], b[1] - c[1])
  const s1 = sign(d1)
  const s2 = sign(d2)
  const s3 = sign(d3)
  const s4 = sign(d4)
  if (s1 * s2 < 0 && s3 * s4 < 0) return true
  if (s1 === 0 && withinBox(a, b, c, tolerance)) return true
  if (s2 === 0 && withinBox(a, b, d, tolerance)) return true
  if (s3 === 0 && withinBox(c, d, a, tolerance)) return true
  if (s4 === 0 && withinBox(c, d, b, tolerance)) return true
  return false
}

/**
 * 简单多边形判定（O(n²)）：非相邻边两两不相交。
 *
 * 相邻边共享端点当然"相交"，按**边序号**跳过，不按坐标跳过——所以"两个不相邻
 * 顶点恰好重合"（自接触）仍会被判成自交，这正是我们要拒绝的。
 */
export function isSimplePolygon2d(points, tolerance = 0) {
  if (!Array.isArray(points) || points.length < 3) return false
  const count = points.length
  for (let i = 0; i < count; i += 1) {
    const a = points[i]
    const b = points[(i + 1) % count]
    if (!isPoint(a) || !isPoint(b)) return false
    for (let j = i + 1; j < count; j += 1) {
      if (j === i || (i + 1) % count === j || (j + 1) % count === i) continue
      const c = points[j]
      const d = points[(j + 1) % count]
      if (!isPoint(c) || !isPoint(d)) return false
      if (segmentsIntersect(a, b, c, d, tolerance)) return false
    }
  }
  return true
}

/** 点到线段 `a-b` 的距离（二维）。 */
export function distanceToSegment(x, y, a, b) {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const lengthSquared = dx * dx + dy * dy
  if (!(lengthSquared > 0)) return Math.hypot(x - a[0], y - a[1])
  let t = ((x - a[0]) * dx + (y - a[1]) * dy) / lengthSquared
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(x - (a[0] + dx * t), y - (a[1] + dy * t))
}

/**
 * 点到闭合多边形**边界**的最短距离（mm）。
 *
 * @param {number} x
 * @param {number} y
 * @param {readonly (readonly number[])[]} polygon
 * @returns {number}
 */
export function distanceToPolygonBoundary(x, y, polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3) return 0
  let best = Infinity
  for (let index = 0; index < polygon.length; index += 1) {
    const a = polygon[index]
    const b = polygon[(index + 1) % polygon.length]
    if (!isPoint(a) || !isPoint(b)) continue
    const value = distanceToSegment(x, y, a, b)
    if (value < best) best = value
  }
  return Number.isFinite(best) ? best : 0
}

/**
 * 点是否在多边形**内部或边界上**（射线法 + 边界容差）。
 *
 * 边界归属为"内部"是刻意的：贴线不算超界（任务口径），否则用户把体块精确
 * 摆在退界线上就会被红框警告。
 *
 * @param {number} x
 * @param {number} y
 * @param {readonly (readonly number[])[]} polygon 闭合环 `[x, y]`（不重复首点）
 * @param {number} [tolerance] 边界容差（mm）
 * @returns {boolean}
 */
export function pointInPolygon2d(x, y, polygon, tolerance = BOUNDARY_TOLERANCE) {
  if (!isFiniteNumber(x) || !isFiniteNumber(y)) return false
  if (!Array.isArray(polygon) || polygon.length < 3) return false
  for (let index = 0; index < polygon.length; index += 1) {
    const a = polygon[index]
    const b = polygon[(index + 1) % polygon.length]
    if (!isPoint(a) || !isPoint(b)) return false
    if (distanceToSegment(x, y, a, b) <= tolerance) return true
  }
  let inside = false
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
    const current = polygon[index]
    const before = polygon[previous]
    if (!isPoint(current) || !isPoint(before)) return false
    const [xi, yi] = current
    const [xj, yj] = before
    if (yi > y !== yj > y) {
      const xCross = ((xj - xi) * (y - yi)) / (yj - yi) + xi
      if (x < xCross) inside = !inside
    }
  }
  return inside
}

/** 多边形 X/Y 包围盒。 */
function boundsOf(points) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const point of points) {
    if (point[0] < minX) minX = point[0]
    if (point[1] < minY) minY = point[1]
    if (point[0] > maxX) maxX = point[0]
    if (point[1] > maxY) maxY = point[1]
  }
  return { minX, minY, maxX, maxY }
}

/** 两条直线 `p + t·dirP` 与 `q + s·dirQ` 的交点；平行返回 `null`。 */
function lineIntersection(p, dirP, q, dirQ) {
  const denominator = cross2(dirP[0], dirP[1], dirQ[0], dirQ[1])
  if (Math.abs(denominator) <= PARALLEL_EPSILON) return null
  const deltaX = q[0] - p[0]
  const deltaY = q[1] - p[1]
  const t = cross2(deltaX, deltaY, dirQ[0], dirQ[1]) / denominator
  return [p[0] + dirP[0] * t, p[1] + dirP[1] * t]
}

/**
 * 每条边的**外侧方向**（按外法向主轴归类）：`east` / `south` / `west` / `north`。
 *
 * @param {readonly number[][]} points
 * @param {1|-1} orientation
 * @returns {string[]}
 */
export function classifyEdgeSides(points, orientation) {
  const count = points.length
  const sides = []
  for (let index = 0; index < count; index += 1) {
    const start = points[index]
    const end = points[(index + 1) % count]
    const dx = end[0] - start[0]
    const dy = end[1] - start[1]
    const length = Math.hypot(dx, dy)
    if (!(length > 0)) {
      sides.push('east')
      continue
    }
    const dirX = dx / length
    const dirY = dy / length
    // 内法向 → 外法向取反。
    const inward = orientation === 1 ? [-dirY, dirX] : [dirY, -dirX]
    const outwardX = -inward[0]
    const outwardY = -inward[1]
    if (Math.abs(outwardX) >= Math.abs(outwardY)) {
      sides.push(outwardX >= 0 ? 'east' : 'west')
    } else {
      sides.push(outwardY >= 0 ? 'north' : 'south')
    }
  }
  return sides
}

/** `edge-N` / `N` 形式的键 → 1 基边序号；不是边序号返回 `undefined`。 */
function edgeIndexFromKey(key) {
  const text = String(key).trim()
  const match = /^edge-?(\d+)$/i.exec(text)
  if (match !== null) {
    const index = Number(match[1])
    return Number.isInteger(index) && index >= 1 ? index : undefined
  }
  if (/^\d+$/.test(text)) {
    const index = Number(text)
    return Number.isInteger(index) && index >= 1 ? index : undefined
  }
  return undefined
}

/** 方向名（英/中）→ 规范键；不是方向返回 `undefined`。 */
function sideFromKey(key) {
  return SIDE_ALIASES[String(key).trim().toLowerCase()]
}

/** 校验一条退距值；非法时返回可读 reason（键的原文带上，便于改配置）。 */
function distanceEntry(key, value, field) {
  if (!isFiniteNumber(value)) return { ok: false, reason: t('site.0-1-must-be-a-finite-number-mm', { 0: field, 1: key }) }
  if (!(value > 0)) return { ok: false, reason: t('site.0-1-must-be-greater-than-0-mm-setbacks-do-not', { 0: field, 1: key }) }
  return { ok: true, value }
}

/** 归一化 `bySide`：方向键或 `edge-N`。 */
function normalizeBySide(value) {
  const bySide = new Map()
  const bySideEdge = new Map()
  if (value === undefined) return { ok: true, bySide, bySideEdge }
  if (!isRecord(value)) return fail(t('site.setback-rule-byside-must-be-an-object-direction'))
  for (const key of Object.keys(value)) {
    const entry = distanceEntry(key, value[key], 'bySide')
    if (!entry.ok) return entry
    const edgeIndex = edgeIndexFromKey(key)
    if (edgeIndex !== undefined) {
      if (bySideEdge.has(edgeIndex)) return fail(t('site.the-setback-for-edge-0-is-given-twice-in-byside', { 0: edgeIndex }))
      bySideEdge.set(edgeIndex, entry.value)
      continue
    }
    const side = sideFromKey(key)
    if (side === undefined) {
      return fail(t('site.unknown-setback-direction-byside-0-use-east', { 0: key }))
    }
    if (bySide.has(side)) return fail(t('site.the-setback-for-direction-0-is-given-twice-in', { 0: side }))
    bySide.set(side, entry.value)
  }
  return { ok: true, bySide, bySideEdge }
}

/** 归一化 `byEdge`：只接受 1 基边序号。 */
function normalizeByEdge(value) {
  const byEdge = new Map()
  if (value === undefined) return { ok: true, byEdge }
  if (!isRecord(value)) return fail(t('site.setback-rule-byedge-must-be-an-object-edge'))
  for (const key of Object.keys(value)) {
    const entry = distanceEntry(key, value[key], 'byEdge')
    if (!entry.ok) return entry
    const edgeIndex = edgeIndexFromKey(key)
    if (edgeIndex === undefined) return fail(t('site.byedge-key-0-is-not-an-edge-index-use-1-2-or', { 0: key }))
    if (byEdge.has(edgeIndex)) return fail(t('site.the-setback-for-edge-0-is-given-twice-in-byedge', { 0: edgeIndex }))
    byEdge.set(edgeIndex, entry.value)
  }
  return { ok: true, byEdge }
}

/** 解析每条边的退距与 miterLimit。 */
function resolveDistances(points, rules) {
  if (rules !== undefined && rules !== null && !isRecord(rules)) {
    return fail(t('site.the-setback-rule-must-be-an-object-default'))
  }
  const record = isRecord(rules) ? rules : {}
  const allowed = new Set(['default', 'bySide', 'byEdge', 'miterLimit'])
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      return fail(t('site.unknown-setback-field-0-use-default-byside', { 0: key }))
    }
  }

  let defaultDistance
  if (record.default !== undefined) {
    const entry = distanceEntry('default', record.default, 'default')
    if (!entry.ok) return entry
    defaultDistance = entry.value
  }
  const miterLimit = record.miterLimit === undefined ? DEFAULT_MITER_LIMIT : record.miterLimit
  if (!isFiniteNumber(miterLimit) || !(miterLimit > 0)) {
    return fail(t('site.miterlimit-must-be-a-finite-positive-number'))
  }

  const sideRules = normalizeBySide(record.bySide)
  if (!sideRules.ok) return sideRules
  const edgeRules = normalizeByEdge(record.byEdge)
  if (!edgeRules.ok) return edgeRules

  if (
    defaultDistance === undefined &&
    sideRules.bySide.size === 0 &&
    sideRules.bySideEdge.size === 0 &&
    edgeRules.byEdge.size === 0
  ) {
    return fail(t('site.missing-setback-rule-provide-a-default-a'))
  }

  const orientation = polygonOrientation(points)
  const sides = classifyEdgeSides(points, orientation === 0 ? 1 : orientation)
  const distances = []
  for (let index = 0; index < points.length; index += 1) {
    const edgeIndex = index + 1
    const side = sides[index]
    let distance = edgeRules.byEdge.get(edgeIndex)
    if (distance === undefined) distance = sideRules.bySideEdge.get(edgeIndex)
    if (distance === undefined) distance = sideRules.bySide.get(side)
    if (distance === undefined) distance = defaultDistance
    if (distance === undefined) {
      return fail(
        t('site.edge-0-1-side-has-no-setback-provide-default-or', { 0: edgeIndex, 1: SIDE_LABELS[side] ?? side }),
      )
    }
    distances.push(distance)
  }
  return { ok: true, distances, sides, miterLimit }
}

/** 去掉输出环里的连续重复点与重复末点（保留"截断点"标记）。 */
function dedupeRing(ring) {
  const cleaned = []
  for (const entry of ring) {
    const previous = cleaned.at(-1)
    if (previous !== undefined && distance(previous.point, entry.point) <= OUTPUT_EPSILON) {
      if (entry.clipped) previous.clipped = true
      continue
    }
    cleaned.push({ point: entry.point, clipped: entry.clipped })
  }
  const first = cleaned[0]
  const last = cleaned.at(-1)
  if (first !== undefined && last !== undefined && cleaned.length > 1 && distance(first.point, last.point) <= OUTPUT_EPSILON) {
    if (last.clipped) first.clipped = true
    cleaned.pop()
  }
  return cleaned
}

/** 两条单位方向向量的转角（度，CCW 为正）。 */
function turnDegrees(previousDir, currentDir) {
  const cross = cross2(previousDir[0], previousDir[1], currentDir[0], currentDir[1])
  const dot = previousDir[0] * currentDir[0] + previousDir[1] * currentDir[1]
  return (Math.atan2(cross, dot) * 180) / Math.PI
}

/**
 * 把闭合多边形**向内**偏移（退距），返回退界线环。
 *
 * @param {readonly (readonly number[])[]} points 闭合环 `[x, y]`（不重复首点；重复首点容错）
 * @param {{default?:number, bySide?:Record<string, number>, byEdge?:Record<string|number, number>, miterLimit?:number}} [rules]
 * @returns {{
 *   ok:true,
 *   points:number[][],
 *   distances:number[],
 *   sides:string[],
 *   area:number,
 *   inputArea:number,
 *   orientation:1|-1,
 *   miterLimit:number,
 *   warnings: {kind:string, edge:number, side:string, message:string, miterLength?:number, limit?:number, interiorAngleDeg?:number, clippedDistance?:number}[],
 * } | {ok:false, reason:string}}
 */
export function offsetPolygon2d(points, rules = {}) {
  if (!Array.isArray(points)) return fail(t('site.points-must-be-an-array-of-closed-polyline'))
  for (let index = 0; index < points.length; index += 1) {
    if (!isPoint(points[index])) return fail(t('site.points-0-must-be-finite-coordinates-x-y', { 0: index }))
  }
  const cleaned = cleanRing(points)
  if (cleaned.length < 3) {
    return fail(t('site.a-setback-needs-at-least-3-distinct-vertices', { 0: cleaned.length }))
  }

  const inputArea = signedArea2d(cleaned)
  if (!(Math.abs(inputArea) > 0)) {
    return fail(t('site.the-polygon-has-zero-area-degenerate-collinear'))
  }
  const orientation = inputArea > 0 ? 1 : -1

  const bounds = boundsOf(cleaned)
  const extent = Math.hypot(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY)
  // 叉积容差按多边形尺度缩放：1e-12 × 对角线²（mm 口径下 100 m 用地 ≈ 1e-2 mm²）。
  const tolerance = 1e-12 * Math.max(1, extent * extent)
  if (!isSimplePolygon2d(cleaned, tolerance)) {
    return fail(t('site.the-polygon-self-intersects-or-two-non-adjacent'))
  }

  const resolved = resolveDistances(cleaned, rules)
  if (!resolved.ok) return resolved

  /** 每条边的单位方向、内法向、退距、外侧方向。 */
  const edges = []
  for (let index = 0; index < cleaned.length; index += 1) {
    const start = cleaned[index]
    const end = cleaned[(index + 1) % cleaned.length]
    const dx = end[0] - start[0]
    const dy = end[1] - start[1]
    const length = Math.hypot(dx, dy)
    if (!(length > 0)) return fail(t('site.edge-0-has-zero-length-adjacent-vertices', { 0: index + 1 }))
    const dir = [dx / length, dy / length]
    // 内法向：CCW 内部在左侧，CW 内部在右侧。
    const normal = orientation === 1 ? [-dir[1], dir[0]] : [dir[1], -dir[0]]
    edges.push({ dir, normal, distance: resolved.distances[index], side: resolved.sides[index] })
  }

  /** @type {{point:number[], clipped:boolean}[]} */
  const ring = []
  const warnings = []
  for (let index = 0; index < cleaned.length; index += 1) {
    const previous = edges[(index - 1 + edges.length) % edges.length]
    const current = edges[index]
    const vertex = cleaned[index]
    const footPrevious = [
      vertex[0] + previous.normal[0] * previous.distance,
      vertex[1] + previous.normal[1] * previous.distance,
    ]
    const footCurrent = [
      vertex[0] + current.normal[0] * current.distance,
      vertex[1] + current.normal[1] * current.distance,
    ]
    const maxDistance = Math.max(previous.distance, current.distance)
    const limit = resolved.miterLimit * maxDistance
    const miter = lineIntersection(footPrevious, previous.dir, footCurrent, current.dir)
    if (miter === null) {
      // 相邻边共线（同向或反向）：偏移直线平行，没有唯一 miter。
      if (distance(footPrevious, footCurrent) <= OUTPUT_EPSILON) {
        ring.push({ point: footCurrent, clipped: false })
      } else {
        ring.push({ point: footPrevious, clipped: false }, { point: footCurrent, clipped: false })
        warnings.push({
          kind: 'parallel-join',
          edge: index + 1,
          side: current.side,
          message: t('site.edge-0-is-collinear-with-the-previous-edge-and', { 0: index + 1 }),
        })
      }
      continue
    }
    const miterLength = distance(vertex, miter)
    if (miterLength > limit) {
      // 尖角：沿角平分线截断到 limit（miter-clip），并如实报告。
      const ratio = limit / miterLength
      const clippedPoint = [
        vertex[0] + (miter[0] - vertex[0]) * ratio,
        vertex[1] + (miter[1] - vertex[1]) * ratio,
      ]
      const turn = turnDegrees(previous.dir, current.dir)
      const interiorAngleDeg = orientation === 1 ? 180 - turn : 180 + turn
      ring.push({ point: clippedPoint, clipped: true })
      warnings.push({
        kind: 'miter-truncated',
        edge: index + 1,
        side: current.side,
        interiorAngleDeg,
        miterLength,
        limit,
        clippedDistance: limit,
        message:
          t('site.the-interior-angle-at-edge-0-is-about-1', { 0: index + 1, 1: interiorAngleDeg.toFixed(1) }) +
          t('site.the-miter-length-0-mm-exceeds-the-limit-1-mm', { 0: miterLength.toFixed(1), 1: limit.toFixed(1) }) +
          t('site.truncated-to-0-mm-along-the-angle-bisector', { 0: limit.toFixed(1) }),
      })
      continue
    }
    ring.push({ point: miter, clipped: false })
  }

  const output = dedupeRing(ring)
  if (output.length < 3) {
    return fail(t('site.the-polygon-degenerated-after-the-setback-fewer'))
  }

  const outputArea = signedArea2d(output.map((entry) => entry.point))
  if (!(Math.abs(outputArea) > 0)) {
    return fail(t('site.the-polygon-area-is-zero-after-the-setback'))
  }
  if ((outputArea > 0 ? 1 : -1) !== orientation) {
    return fail(t('site.the-polygon-reversed-orientation-after-the'))
  }
  const outputPoints = output.map((entry) => entry.point)
  if (!(Math.abs(outputArea) < Math.abs(inputArea))) {
    return fail(t('site.the-area-did-not-decrease-after-the-setback'))
  }
  if (!isSimplePolygon2d(outputPoints, tolerance)) {
    return fail(t('site.the-polygon-self-intersects-after-the-setback'))
  }

  // 越界/反转检测：未截断的顶点必须仍在红线内部、且离边界不小于最小退距。
  // （1000×1000 退 600 那类“偏移线在中心交叉后绕出反向小环”就是在这里被挡住的。）
  const minDistance = Math.min(...resolved.distances)
  const distanceTolerance = Math.max(OUTPUT_EPSILON, minDistance * 1e-9)
  for (const entry of output) {
    const [x, y] = entry.point
    if (!pointInPolygon2d(x, y, cleaned, distanceTolerance)) {
      return fail(
        t('site.the-polygon-extends-outside-the-boundary-after'),
      )
    }
    if (entry.clipped) continue
    if (distanceToPolygonBoundary(x, y, cleaned) < minDistance - distanceTolerance) {
      return fail(
        t('site.the-setback-exceeds-the-boundary-s-inscribed') +
          t('site.reduce-the-setback-or-fix-the-boundary-first'),
      )
    }
  }

  return {
    ok: true,
    points: outputPoints,
    distances: [...resolved.distances],
    sides: [...resolved.sides],
    area: Math.abs(outputArea),
    inputArea: Math.abs(inputArea),
    orientation,
    miterLimit: resolved.miterLimit,
    warnings,
  }
}
