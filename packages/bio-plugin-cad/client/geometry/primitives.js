/**
 * 几何工具。
 *
 * 全是纯函数，因此可以被 Node 的单元测试覆盖——
 * 绘图工具最容易错的地方（弧的圆心、角度区间、中点）都在这里。
 */
import { dimensionBounds, dimensionDistance } from '../dimensions.js'
import { distanceToTextEntity, hasKnownTextHeight, textEntityBounds } from '../text-layout.js'

/** 两点距离。 */
export function distance(x1, y1, x2, y2) {
  return Math.hypot(x2 - x1, y2 - y1)
}

/** 点到线段的距离。 */
export function distanceToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1
  const dy = y2 - y1
  const lengthSq = dx * dx + dy * dy
  if (lengthSq < 1e-12) return Math.hypot(px - x1, py - y1)
  let t = ((px - x1) * dx + (py - y1) * dy) / lengthSq
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy))
}

/** 线段中点。 */
export function midpoint(x1, y1, x2, y2) {
  return [(x1 + x2) / 2, (y1 + y2) / 2]
}

/** 归一化角度到 [0, 2π)。 */
export function normalizeAngle(angle) {
  const twoPi = Math.PI * 2
  return ((angle % twoPi) + twoPi) % twoPi
}

/**
 * 点到线段的投影：返回参数 `t`（夹到 [0, 1]）与投影点。
 *
 * 打断要用它把点击位置换算成"在线段上的位置"——只返回距离是不够的。
 */
export function projectPointOnSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1
  const dy = y2 - y1
  const lengthSq = dx * dx + dy * dy
  if (lengthSq < 1e-24) return { t: 0, x: x1, y: y1 }
  const raw = ((px - x1) * dx + (py - y1) * dy) / lengthSq
  const t = Math.max(0, Math.min(1, raw))
  return { t, x: x1 + t * dx, y: y1 + t * dy }
}

/** 交点去重容差（世界坐标）。相邻线段共享端点会重复报同一点。 */
const POINT_EPS = 1e-6

/**
 * 线段 × 线段求交。
 *
 * @returns `{ x, y, t, u }`，`t` / `u` 为交点在两条线段上的参数（0..1）；
 *   `null` = 不相交，或共线**重叠**（有无穷多交点，不给出"唯一交点"）。
 *   端点恰好接触算相交——两条首尾相接的共线线段也是 1 个交点。
 */
export function segmentIntersection(ax, ay, bx, by, cx, cy, dx, dy) {
  const rX = bx - ax
  const rY = by - ay
  const sX = dx - cx
  const sY = dy - cy
  const lenR = Math.hypot(rX, rY)
  const lenS = Math.hypot(sX, sY)
  if (lenR < 1e-12 || lenS < 1e-12) return null

  const denom = rX * sY - rY * sX
  // 相对判据：长线段与短线段相交时，用绝对阈值会把小夹角误判成平行
  if (Math.abs(denom) <= 1e-12 * lenR * lenS) {
    // 平行。共线且只在一个点相接时仍有**唯一**交点（首尾相接的两段线很常见），
    // 重叠成一整段则有无穷多交点，不给出"唯一交点"。
    const acX = cx - ax
    const acY = cy - ay
    if (Math.abs(acX * rY - acY * rX) > 1e-9 * lenR * Math.max(1, Math.hypot(acX, acY))) return null

    const tC = (acX * rX + acY * rY) / (lenR * lenR)
    const tD = ((dx - ax) * rX + (dy - ay) * rY) / (lenR * lenR)
    const lo = Math.max(0, Math.min(tC, tD))
    const hi = Math.min(1, Math.max(tC, tD))
    if (hi - lo > 1e-9) return null
    if (hi < lo - 1e-9) return null

    const t = (lo + hi) / 2
    const x = ax + t * rX
    const y = ay + t * rY
    const u = ((x - cx) * sX + (y - cy) * sY) / (lenS * lenS)
    return { x, y, t, u: Math.max(0, Math.min(1, u)) }
  }

  const t = ((cx - ax) * sY - (cy - ay) * sX) / denom
  const u = ((cx - ax) * rY - (cy - ay) * rX) / denom
  const eps = 1e-9
  if (t < -eps || t > 1 + eps || u < -eps || u > 1 + eps) return null

  return {
    x: ax + t * rX,
    y: ay + t * rY,
    t: Math.max(0, Math.min(1, t)),
    u: Math.max(0, Math.min(1, u)),
  }
}

/**
 * 线段 × 圆求交。
 *
 * @returns `{ x, y, t }[]`，`t` 为线段上的参数；无交点返回空数组，相切返回 1 个。
 */
export function lineCircleIntersections(x1, y1, x2, y2, cx, cy, r) {
  const dx = x2 - x1
  const dy = y2 - y1
  const a = dx * dx + dy * dy
  if (a < 1e-24) return []

  const fx = x1 - cx
  const fy = y1 - cy
  const b = 2 * (fx * dx + fy * dy)
  const c = fx * fx + fy * fy - r * r
  const disc = b * b - 4 * a * c
  // 判别式的量纲是长度的四次方，容差必须跟着放大
  const tolerance = 1e-12 * Math.max(1, a) * Math.max(1, r * r)
  if (disc < -tolerance) return []

  const root = Math.sqrt(Math.max(0, disc))
  const candidates = root < 1e-12 ? [-b / (2 * a)] : [(-b - root) / (2 * a), (-b + root) / (2 * a)]

  const out = []
  for (const raw of candidates) {
    if (raw < -1e-9 || raw > 1 + 1e-9) continue
    const t = Math.max(0, Math.min(1, raw))
    const x = x1 + t * dx
    const y = y1 + t * dy
    if (out.some((point) => Math.hypot(point.x - x, point.y - y) <= POINT_EPS)) continue
    out.push({ x, y, t })
  }
  return out
}

/**
 * 圆 × 圆求交。
 *
 * 同心（含完全重合）没有孤立交点，返回空数组；外切/内切返回 1 个。
 */
export function circleCircleIntersections(cx1, cy1, r1, cx2, cy2, r2) {
  const dx = cx2 - cx1
  const dy = cy2 - cy1
  const d = Math.hypot(dx, dy)
  if (d < 1e-12) return []
  if (d > r1 + r2 + 1e-9) return []
  if (d < Math.abs(r1 - r2) - 1e-9) return []

  // 交点在连心线上的投影距离
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d)
  const h = Math.sqrt(Math.max(0, r1 * r1 - a * a))
  const mx = cx1 + (a * dx) / d
  const my = cy1 + (a * dy) / d
  if (h < 1e-9) return [{ x: mx, y: my }]

  const ox = (-dy / d) * h
  const oy = (dx / d) * h
  return [
    { x: mx + ox, y: my + oy },
    { x: mx - ox, y: my - oy },
  ]
}

/**
 * 图元到某点的距离（世界坐标；用于命中测试与交点捕捉的候选筛选）。
 *
 * 放在几何模块里而不是编辑器里：打断、捕捉、选择都要用同一套判定，
 * 各写一份必然会漂移。
 */
export function distanceToEntity(entity, x, y) {
  const p = entity.points ?? []
  switch (entity.kind) {
    case 'line':
      if (p.length < 4) return Infinity
      return distanceToSegment(x, y, p[0], p[1], p[2], p[3])
    case 'circle':
      if (p.length < 3) return Infinity
      return Math.abs(Math.hypot(x - p[0], y - p[1]) - p[2])
    case 'arc': {
      if (p.length < 5) return Infinity
      const radius = p[2]
      const distance = Math.hypot(x - p[0], y - p[1])
      const inRange = angleInArcRange(Math.atan2(y - p[1], x - p[0]), p[3], p[4])
      return inRange ? Math.abs(distance - radius) : Math.hypot(distance - radius, radius)
    }
    case 'polyline': {
      if (p.length < 4) return Infinity
      let best = Infinity
      for (let i = 0; i + 3 < p.length; i += 2) {
        best = Math.min(best, distanceToSegment(x, y, p[i], p[i + 1], p[i + 2], p[i + 3]))
      }
      return best
    }
    case 'point':
      if (p.length < 2) return Infinity
      return Math.hypot(x - p[0], y - p[1])
    case 'text':
    case 'mtext': {
      if (p.length < 2) return Infinity
      // 没有逐图元字高时不臆造 300 的缺省值：按插入点距离（旧口径）。
      // 真实 DXF 的 TEXT / MTEXT 都有 40 组码，正常都能按文字块命中。
      if (!hasKnownTextHeight(entity)) return Math.hypot(x - p[0], y - p[1])
      // 文字按真实文字块命中：点在图块内距离为 0，落在对齐点之外仍可选中。
      return distanceToTextEntity(entity, x, y)
    }
    case 'dimension':
      // DIMENSION 没有 `points`：命中距离由展开后的显示几何给出。
      return dimensionDistance(entity, x, y)
    case 'insert': {
      // INSERT 的显示几何是块定义展开（preview 由视口维护）。
      let best = Infinity
      for (const piece of entity.preview ?? []) {
        best = Math.min(best, distanceToEntity(piece, x, y))
      }
      return best
    }
    default:
      return Infinity
  }
}

/**
 * 由三点求圆弧（AutoCAD 的三点弧：起点、终点、弧上一点）。
 *
 * @returns `{ cx, cy, r, startAngle, endAngle, counterClockwise }` 或 `null`（三点共线）
 */
export function arcFromThreePoints(x1, y1, x2, y2, x3, y3) {
  // 三个点：p1 起点，p2 终点，p3 弧上一点
  const d = 2 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2))
  if (Math.abs(d) < 1e-12) return null

  const s1 = x1 * x1 + y1 * y1
  const s2 = x2 * x2 + y2 * y2
  const s3 = x3 * x3 + y3 * y3
  const cx = (s1 * (y2 - y3) + s2 * (y3 - y1) + s3 * (y1 - y2)) / d
  const cy = (s1 * (x3 - x2) + s2 * (x1 - x3) + s3 * (x2 - x1)) / d
  const r = Math.hypot(x1 - cx, y1 - cy)

  const a1 = Math.atan2(y1 - cy, x1 - cx)
  const a2 = Math.atan2(y2 - cy, x2 - cx)
  const a3 = Math.atan2(y3 - cy, x3 - cx)

  // 从起点逆时针扫到终点，若扫描区间包含第三点则取逆时针，否则取顺时针
  const ccwSpan = normalizeAngle(a2 - a1)
  const ccwToPoint = normalizeAngle(a3 - a1)
  const counterClockwise = ccwToPoint <= ccwSpan

  return {
    cx,
    cy,
    r,
    // 统一存成 [起点角, 终点角]，用 counterClockwise 表达方向
    startAngle: counterClockwise ? a1 : a2,
    endAngle: counterClockwise ? a2 : a1,
    counterClockwise,
  }
}

/**
 * 把圆弧按步长离散成折线，用于命中测试与预览。
 *
 * @param segments 至少两段
 */
export function arcPolyline(cx, cy, r, startAngle, endAngle, segments = 32) {
  const span = normalizeAngle(endAngle - startAngle) || Math.PI * 2
  const steps = Math.max(2, segments)
  const points = []
  for (let i = 0; i <= steps; i++) {
    const angle = startAngle + (span * i) / steps
    points.push(cx + r * Math.cos(angle), cy + r * Math.sin(angle))
  }
  return points
}

/** 圆弧的端点（起点与终点）。 */
export function arcEndpoints(cx, cy, r, startAngle, endAngle) {
  return [
    [cx + r * Math.cos(startAngle), cy + r * Math.sin(startAngle)],
    [cx + r * Math.cos(endAngle), cy + r * Math.sin(endAngle)],
  ]
}

/** 圆弧的中点（弧长中点）。 */
export function arcMidpoint(cx, cy, r, startAngle, endAngle) {
  const span = normalizeAngle(endAngle - startAngle) || Math.PI * 2
  const angle = startAngle + span / 2
  return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)]
}

/** 矩形四角（从第一个点走到第二个点的对角）。 */
export function rectangleCorners(x1, y1, x2, y2) {
  const minX = Math.min(x1, x2)
  const maxX = Math.max(x1, x2)
  const minY = Math.min(y1, y2)
  const maxY = Math.max(y1, y2)
  return [
    [minX, minY],
    [maxX, minY],
    [maxX, maxY],
    [minX, maxY],
  ]
}

/** 角度是否落在 [startAngle, endAngle]（按 ARC 的存储约定）。 */
export function angleInArcRange(angle, startAngle, endAngle) {
  const from = normalizeAngle(startAngle)
  const to = normalizeAngle(endAngle)
  const value = normalizeAngle(angle)
  // 用归一化后的跨度判断是否跨 0
  const span = normalizeAngle(to - from)
  const offset = normalizeAngle(value - from)
  return offset <= span || span < 1e-9
}

/**
 * 单个图元的包围盒（世界坐标）；没有可算几何时返回 `null`。
 *
 * 圆/弧按半径外扩。这份逻辑原先只长在视口的"缩放到全图"里，
 * 工具调用方按范围查图元时也要用，因此收上来做唯一实现。
 *
 * @returns `{ minX, minY, maxX, maxY } | null`
 */
export function entityBounds(entity) {
  if (entity.kind === 'dimension') return dimensionBounds(entity)
  if (entity.kind === 'insert') {
    return boundsOfPieces(entity.preview ?? [])
  }
  const points = entity.points ?? []
  // 文字：按真实对齐点 / 多行范围 / 旋转算包围盒（不再只取插入点）。
  // 没有逐图元字高时退回插入点（旧口径），不凭空造一个 300 的方块。
  if (entity.kind === 'text' || entity.kind === 'mtext') {
    if (points.length < 2) return null
    if (!hasKnownTextHeight(entity)) {
      return { minX: points[0], minY: points[1], maxX: points[0], maxY: points[1] }
    }
    return textEntityBounds(entity)
  }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let seen = false

  if (entity.kind === 'circle' || entity.kind === 'arc') {
    const cx = points[0] ?? 0
    const cy = points[1] ?? 0
    const radius = points[2] ?? 0
    return { minX: cx - radius, minY: cy - radius, maxX: cx + radius, maxY: cy + radius }
  }

  for (let index = 0; index + 1 < points.length; index += 2) {
    const x = points[index]
    const y = points[index + 1]
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
    seen = true
  }
  return seen ? { minX, minY, maxX, maxY } : null
}


/** 一组显示 piece 的合并包围盒（块插入用）。 */
function boundsOfPieces(pieces) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let seen = false
  for (const piece of pieces) {
    const bounds = entityBounds(piece)
    if (bounds === null) continue
    minX = Math.min(minX, bounds.minX)
    minY = Math.min(minY, bounds.minY)
    maxX = Math.max(maxX, bounds.maxX)
    maxY = Math.max(maxY, bounds.maxY)
    seen = true
  }
  return seen ? { minX, minY, maxX, maxY } : null
}
