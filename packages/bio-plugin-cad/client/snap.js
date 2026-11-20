/**
 * 对象捕捉（OSNAP）。
 *
 * 捕捉类型（与 AutoCAD 对应）：
 * - **端点**（方框）、**中点**（三角）、**交点**（叉）
 * - **圆心**（圆）、**象限点**（菱形）
 * - **垂足**、**切点**（需要"从哪个点出发"，即上一个已放置点）
 * - **最近点**（兜底：其他类型都没命中时才考虑）
 *
 * 优先级：精确点（端点/中点/圆心/象限/交点）优先，其次垂足/切点，
 * 最后才是最近点。**最近点默认关闭**——它几乎总能命中，
 * 开着会让人分不清"是捕捉还是手点"。
 *
 * 捕捉要能整体关掉（F3）：关掉之后绘图必须精确落在光标处。
 */
import {
  angleInArcRange,
  arcEndpoints,
  arcMidpoint,
  distance,
  midpoint,
  normalizeAngle,
  projectPointOnSegment,
} from './geometry.js'
import { findIntersectionSnap } from './intersect.js'

/** 捕捉类型。 */
export const SnapType = {
  endpoint: 'endpoint',
  midpoint: 'midpoint',
  center: 'center',
  quadrant: 'quadrant',
  intersection: 'intersection',
  perpendicular: 'perpendicular',
  tangent: 'tangent',
  nearest: 'nearest',
}

/** 默认开关。 */
export const DEFAULT_SNAP_OPTIONS = {
  endpoint: true,
  midpoint: true,
  center: true,
  quadrant: true,
  intersection: true,
  perpendicular: true,
  tangent: true,
  nearest: false,
}

/** 圆的四个象限角。 */
const QUADRANT_ANGLES = [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]

/** 圆/弧上的象限点（弧只保留跨度内的）。 */
function quadrantPoints(cx, cy, r, startAngle, endAngle) {
  const out = []
  for (const angle of QUADRANT_ANGLES) {
    if (startAngle !== undefined && !angleInArcRange(angle, startAngle, endAngle)) continue
    out.push([cx + r * Math.cos(angle), cy + r * Math.sin(angle)])
  }
  return out
}

/** 圆/弧上"从 from 看去"的径向点（垂足）。 */
function radialPoints(cx, cy, r, from, startAngle, endAngle) {
  const length = Math.hypot(from.x - cx, from.y - cy)
  if (length < 1e-9) return []
  const ux = (from.x - cx) / length
  const uy = (from.y - cy) / length
  const out = []
  for (const sign of [1, -1]) {
    const x = cx + sign * r * ux
    const y = cy + sign * r * uy
    if (startAngle !== undefined) {
      const angle = normalizeAngle(Math.atan2(y - cy, x - cx))
      if (!angleInArcRange(angle, startAngle, endAngle)) continue
    }
    out.push([x, y])
  }
  return out
}

/** 从 from 到圆/弧的切点（from 在圆外才有）。 */
function tangentPoints(cx, cy, r, from, startAngle, endAngle) {
  const length = Math.hypot(from.x - cx, from.y - cy)
  if (length <= r + 1e-9) return []
  const base = Math.atan2(from.y - cy, from.x - cx)
  const spread = Math.acos(r / length)
  const out = []
  for (const angle of [base + spread, base - spread]) {
    const x = cx + r * Math.cos(angle)
    const y = cy + r * Math.sin(angle)
    if (startAngle !== undefined) {
      const normalized = normalizeAngle(angle)
      if (!angleInArcRange(normalized, startAngle, endAngle)) continue
    }
    out.push([x, y])
  }
  return out
}

/** 折线上最近的点（逐段投影，取最近的）。 */
function nearestOnPolyline(points, x, y) {
  let best = null
  let bestDistance = Infinity
  for (let i = 0; i + 3 < points.length; i += 2) {
    const projected = projectPointOnSegment(
      x,
      y,
      points[i],
      points[i + 1],
      points[i + 2],
      points[i + 3],
    )
    const d = distance(x, y, projected.x, projected.y)
    if (d < bestDistance) {
      best = { x: projected.x, y: projected.y }
      bestDistance = d
    }
  }
  return best
}

/** 图元上离 (x, y) 最近的点（最近点捕捉）。 */
function nearestPointOn(entity, x, y) {
  const p = entity.points
  switch (entity.kind) {
    case 'line': {
      if (p.length < 4) return null
      const projected = projectPointOnSegment(x, y, p[0], p[1], p[2], p[3])
      return { x: projected.x, y: projected.y }
    }
    case 'polyline':
      return p.length >= 4 ? nearestOnPolyline(p, x, y) : null
    case 'circle': {
      const length = Math.hypot(x - p[0], y - p[1])
      if (length < 1e-9) return null
      return {
        x: p[0] + (p[2] * (x - p[0])) / length,
        y: p[1] + (p[2] * (y - p[1])) / length,
      }
    }
    case 'arc': {
      const angle = normalizeAngle(Math.atan2(y - p[1], x - p[0]))
      if (angleInArcRange(angle, p[3], p[4])) {
        return { x: p[0] + p[2] * Math.cos(angle), y: p[1] + p[2] * Math.sin(angle) }
      }
      const endpoints = arcEndpoints(p[0], p[1], p[2], p[3], p[4])
      const [startX, startY] = endpoints[0]
      const [endX, endY] = endpoints[1]
      return distance(x, y, startX, startY) <= distance(x, y, endX, endY)
        ? { x: startX, y: startY }
        : { x: endX, y: endY }
    }
    case 'point':
    case 'text':
      return p.length >= 2 ? { x: p[0], y: p[1] } : null
    default:
      return null
  }
}

/**
 * 收集一个图元的"精确"捕捉点：端点 / 中点 / 圆心 / 象限点。
 *
 * @returns `{ x, y, type, entityId }` 列表
 */
export function collectSnapPoints(entity) {
  const p = entity.points
  const out = []
  const id = entity.id

  switch (entity.kind) {
    case 'line': {
      if (p.length < 4) break
      out.push({ x: p[0], y: p[1], type: SnapType.endpoint, entityId: id })
      out.push({ x: p[2], y: p[3], type: SnapType.endpoint, entityId: id })
      const [mx, my] = midpoint(p[0], p[1], p[2], p[3])
      out.push({ x: mx, y: my, type: SnapType.midpoint, entityId: id })
      break
    }
    case 'polyline': {
      if (p.length < 4) break
      for (let i = 0; i + 1 < p.length; i += 2) {
        out.push({ x: p[i], y: p[i + 1], type: SnapType.endpoint, entityId: id })
      }
      for (let i = 0; i + 3 < p.length; i += 2) {
        const [mx, my] = midpoint(p[i], p[i + 1], p[i + 2], p[i + 3])
        out.push({ x: mx, y: my, type: SnapType.midpoint, entityId: id })
      }
      break
    }
    case 'arc': {
      if (p.length < 5) break
      for (const [x, y] of arcEndpoints(p[0], p[1], p[2], p[3], p[4])) {
        out.push({ x, y, type: SnapType.endpoint, entityId: id })
      }
      const [mx, my] = arcMidpoint(p[0], p[1], p[2], p[3], p[4])
      out.push({ x: mx, y: my, type: SnapType.midpoint, entityId: id })
      out.push({ x: p[0], y: p[1], type: SnapType.center, entityId: id })
      for (const [x, y] of quadrantPoints(p[0], p[1], p[2], p[3], p[4])) {
        out.push({ x, y, type: SnapType.quadrant, entityId: id })
      }
      break
    }
    case 'circle': {
      if (p.length < 3) break
      out.push({ x: p[0], y: p[1], type: SnapType.center, entityId: id })
      for (const [x, y] of quadrantPoints(p[0], p[1], p[2])) {
        out.push({ x, y, type: SnapType.quadrant, entityId: id })
      }
      break
    }
    case 'point': {
      if (p.length < 2) break
      out.push({ x: p[0], y: p[1], type: SnapType.endpoint, entityId: id })
      break
    }
    default:
      break
  }
  return out
}

/** 需要"上一个点"的捕捉：垂足 / 切点。 */
function dynamicSnapPoints(entity, from) {
  const p = entity.points
  const out = []
  if (entity.kind === 'line' && p.length >= 4) {
    const projected = projectPointOnSegment(from.x, from.y, p[0], p[1], p[2], p[3])
    out.push({ x: projected.x, y: projected.y, type: SnapType.perpendicular, entityId: entity.id })
  } else if (entity.kind === 'polyline' && p.length >= 4) {
    for (let i = 0; i + 3 < p.length; i += 2) {
      const projected = projectPointOnSegment(
        from.x,
        from.y,
        p[i],
        p[i + 1],
        p[i + 2],
        p[i + 3],
      )
      out.push({ x: projected.x, y: projected.y, type: SnapType.perpendicular, entityId: entity.id })
    }
  } else if (entity.kind === 'circle' || entity.kind === 'arc') {
    const isArc = entity.kind === 'arc'
    const startAngle = isArc ? p[3] : undefined
    const endAngle = isArc ? p[4] : undefined
    for (const [x, y] of radialPoints(p[0], p[1], p[2], from, startAngle, endAngle)) {
      out.push({ x, y, type: SnapType.perpendicular, entityId: entity.id })
    }
    for (const [x, y] of tangentPoints(p[0], p[1], p[2], from, startAngle, endAngle)) {
      out.push({ x, y, type: SnapType.tangent, entityId: entity.id })
    }
  }
  return out
}

/**
 * 在光标附近找捕捉点。
 *
 * @param entities 可见图元
 * @param x 光标世界坐标
 * @param y 光标世界坐标
 * @param tolerance 世界坐标容差（由屏幕像素换算）
 * @param options 捕捉开关
 * @param from 上一个已放置点（垂足/切点用），可为 `null`
 * @returns 最近的捕捉点，或 `null`
 */
export function findSnap(entities, x, y, tolerance, options = DEFAULT_SNAP_OPTIONS, from = null) {
  let best = null
  let bestDistance = tolerance
  const consider = (candidate) => {
    if (options[candidate.type] !== true) return
    const d = distance(x, y, candidate.x, candidate.y)
    if (d <= bestDistance) {
      bestDistance = d
      best = candidate
    }
  }

  // 第一档：精确点
  for (const entity of entities) {
    for (const candidate of collectSnapPoints(entity)) consider(candidate)
  }
  if (best === null && options[SnapType.intersection] === true) {
    const snap = findIntersectionSnap(entities, x, y, tolerance)
    if (snap !== null) return snap
  }

  // 第二档：垂足 / 切点（需要上一个点）
  if (best === null && from !== null) {
    for (const entity of entities) {
      for (const candidate of dynamicSnapPoints(entity, from)) consider(candidate)
    }
  }

  // 第三档：最近点（默认关）
  if (best === null && options[SnapType.nearest] === true) {
    for (const entity of entities) {
      const point = nearestPointOn(entity, x, y)
      if (point === null) continue
      consider({ x: point.x, y: point.y, type: SnapType.nearest, entityId: entity.id })
    }
  }

  return best
}

/**
 * 解析输入点：优先捕捉点，否则用原始坐标。
 *
 * 绘图工具只调这个函数——"捕捉是否生效"不该散落在每个工具里。
 */
export function resolvePoint(entities, x, y, tolerance, options, from = null) {
  const snap = findSnap(entities, x, y, tolerance, options, from)
  return snap === null
    ? { x, y, snap: null }
    : { x: snap.x, y: snap.y, snap }
}
