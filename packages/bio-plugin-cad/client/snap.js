/**
 * 对象捕捉（OSNAP）。
 *
 * 三类：**端点**（AutoCAD 画方框）、**中点**（画三角）、**交点**（画叉）。
 * 交点捕捉把两条线的交叉处吸到精确坐标——这是打断/修剪的前提，
 * 手点的"交点"永远差一点。
 *
 * 捕捉优先于自由输入：光标附近有捕捉点时，取捕捉点而不是原始坐标。
 * 但**捕捉要能关**——关掉之后绘图必须精确落在光标处，
 * 否则用户会得到"差一点"的线而不知道为什么。
 *
 * 优先级：端点 / 中点 > 交点。刻意不做"谁离得近谁赢"——
 * AutoCAD 的捕捉也是按类型定优先级，这样结果可预期。
 */
import { arcEndpoints, arcMidpoint, distance, midpoint } from './geometry.js'
import { findIntersectionSnap } from './intersect.js'

/** 捕捉类型。 */
export const SnapType = {
  endpoint: 'endpoint',
  midpoint: 'midpoint',
  intersection: 'intersection',
}

/** 默认开关。 */
export const DEFAULT_SNAP_OPTIONS = {
  endpoint: true,
  midpoint: true,
  intersection: true,
}

/**
 * 收集一个图元的所有可捕捉点。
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
      break
    }
    case 'point': {
      if (p.length < 2) break
      out.push({ x: p[0], y: p[1], type: SnapType.endpoint, entityId: id })
      break
    }
    default:
      // 圆没有端点/中点概念（象限点是另一类捕捉）
      break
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
 * @returns 最近的捕捉点，或 `null`
 */
export function findSnap(entities, x, y, tolerance, options = DEFAULT_SNAP_OPTIONS) {
  let best = null
  let bestDistance = tolerance

  for (const entity of entities) {
    for (const candidate of collectSnapPoints(entity)) {
      if (options[candidate.type] !== true) continue
      const d = distance(x, y, candidate.x, candidate.y)
      if (d <= bestDistance) {
        bestDistance = d
        best = candidate
      }
    }
  }
  // 端点/中点没命中才退到交点：交点判定要两两求交，能不算就先不算
  if (best === null && options[SnapType.intersection] === true) {
    return findIntersectionSnap(entities, x, y, tolerance)
  }
  return best
}

/**
 * 解析输入点：优先捕捉点，否则用原始坐标。
 *
 * 绘图工具只调这个函数——"捕捉是否生效"不该散落在每个工具里。
 */
export function resolvePoint(entities, x, y, tolerance, options) {
  const snap = findSnap(entities, x, y, tolerance, options)
  return snap === null
    ? { x, y, snap: null }
    : { x: snap.x, y: snap.y, snap }
}
