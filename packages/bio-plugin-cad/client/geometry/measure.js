//! 测量与等分：弧长、定数等分、定距等分。
//! 依赖 `primitives.js` 的角度工具。

import { normalizeAngle } from './primitives.js'

/** 圆弧的跨度（与 `arcPolyline` 同一约定：起止角重合按整圆）。 */
function arcLengthSpan(startAngle, endAngle) {
  const span = normalizeAngle(endAngle - startAngle)
  return span < 1e-9 ? Math.PI * 2 : span
}

/** 图元的弧长；不支持的图元返回 0。 */
export function entityLength(entity) {
  const p = entity.points ?? []
  switch (entity.kind) {
    case 'line':
      return p.length >= 4 ? Math.hypot(p[2] - p[0], p[3] - p[1]) : 0
    case 'polyline': {
      let total = 0
      for (let i = 0; i + 3 < p.length; i += 2) {
        total += Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1])
      }
      return total
    }
    case 'arc':
      return p.length >= 5 ? p[2] * arcLengthSpan(p[3], p[4]) : 0
    case 'circle':
      return p.length >= 3 ? Math.PI * 2 * p[2] : 0
    default:
      return 0
  }
}

/** 沿图元走 `distance` 弧长后的点；落在两端之外返回 `null`。 */
function pointAtDistance(entity, distance) {
  const p = entity.points
  if (distance <= 1e-12) return null

  if (entity.kind === 'line') {
    const length = Math.hypot(p[2] - p[0], p[3] - p[1])
    if (distance >= length - 1e-9) return null
    const t = distance / length
    return [p[0] + (p[2] - p[0]) * t, p[1] + (p[3] - p[1]) * t]
  }
  if (entity.kind === 'polyline') {
    let walked = 0
    for (let i = 0; i + 3 < p.length; i += 2) {
      const segment = Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1])
      if (walked + segment >= distance - 1e-9) {
        const t = segment < 1e-12 ? 0 : (distance - walked) / segment
        return [p[i] + (p[i + 2] - p[i]) * t, p[i + 1] + (p[i + 3] - p[i + 1]) * t]
      }
      walked += segment
    }
    return null
  }
  if (entity.kind === 'arc') {
    const span = arcLengthSpan(p[3], p[4])
    if (distance >= p[2] * span - 1e-9) return null
    const angle = p[3] + distance / p[2]
    return [p[0] + p[2] * Math.cos(angle), p[1] + p[2] * Math.sin(angle)]
  }
  if (entity.kind === 'circle') {
    const circumference = Math.PI * 2 * p[2]
    if (distance >= circumference - 1e-9) return null
    const angle = distance / p[2]
    return [p[0] + p[2] * Math.cos(angle), p[1] + p[2] * Math.sin(angle)]
  }
  return null
}

/**
 * 定数等分（DIVIDE）的点位。
 *
 * 开放图元给 N-1 个内部分点；**圆是闭合的**，给 N 个点（首点落在 0°）。
 */
export function dividePositions(entity, segments) {
  const count = Math.max(2, Math.floor(segments))
  const p = entity.points ?? []
  if (entity.kind === 'circle' && p.length >= 3) {
    const out = []
    for (let index = 0; index < count; index++) {
      const angle = (Math.PI * 2 * index) / count
      out.push([p[0] + p[2] * Math.cos(angle), p[1] + p[2] * Math.sin(angle)])
    }
    return out
  }

  const length = entityLength(entity)
  if (!(length > 0)) return []
  const out = []
  for (let index = 1; index < count; index++) {
    const point = pointAtDistance(entity, (length * index) / count)
    if (point !== null) out.push(point)
  }
  return out
}

/**
 * 定距等分（MEASURE）的点位：从起点每走 `distance` 放一个点。
 *
 * 圆从 0° 开始量。
 */
export function measurePositions(entity, distance) {
  if (!(distance > 1e-9)) return []
  const length = entityLength(entity)
  if (!(length > 0)) return []
  const out = []
  for (let offset = distance; offset < length - 1e-9; offset += distance) {
    const point = pointAtDistance(entity, offset)
    if (point !== null) out.push(point)
  }
  return out
}
