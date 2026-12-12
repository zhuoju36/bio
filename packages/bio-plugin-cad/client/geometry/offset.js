/**
 * 二维偏移几何纯函数（M2 OFFSET 支持）。
 *
 * 支持线段、圆、圆弧、多段线；保证零 DOM 依赖与稳定退化返回 `null`。
 */
import { distance } from './primitives.js'

const EPS = 1e-9

function lineIntersection2D(ax, ay, dx1, dy1, bx, by, dx2, dy2) {
  const denom = dx1 * dy2 - dy1 * dx2
  if (Math.abs(denom) <= 1e-9) return null
  const t = ((bx - ax) * dy2 - (by - ay) * dx2) / denom
  return [ax + t * dx1, ay + t * dy1]
}

function pointSideNormal(ax, ay, bx, by, sidePoint) {
  const dx = bx - ax
  const dy = by - ay
  const len = Math.hypot(dx, dy)
  if (len <= EPS) return null
  const nx = -dy / len
  const ny = dx / len
  const dot = (sidePoint.x - ax) * nx + (sidePoint.y - ay) * ny
  const sign = dot >= 0 ? 1 : -1
  return [nx * sign, ny * sign]
}

function closestSegmentIndex(points, closed, sidePoint) {
  const count = points.length / 2
  const segCount = closed ? count - 1 : count - 1
  let bestIndex = 0
  let bestDist = Infinity
  for (let i = 0; i < segCount; i++) {
    const ax = points[i * 2]
    const ay = points[i * 2 + 1]
    const bx = points[(i + 1) * 2]
    const by = points[(i + 1) * 2 + 1]
    const dx = bx - ax
    const dy = by - ay
    const lenSq = dx * dx + dy * dy
    const t = lenSq <= 1e-12
      ? 0
      : Math.max(0, Math.min(1, ((sidePoint.x - ax) * dx + (sidePoint.y - ay) * dy) / lenSq))
    const px = ax + t * dx
    const py = ay + t * dy
    const d = Math.hypot(sidePoint.x - px, sidePoint.y - py)
    if (d < bestDist) {
      bestDist = d
      bestIndex = i
    }
  }
  return bestIndex
}

/**
 * 计算点到图元的垂直/径向距离，供 OFFSET [T 通过点] 模式使用。
 *
 * @param {object} entity
 * @param {{ x: number, y: number }} point
 * @returns {number | null}
 */
export function offsetDistanceToPoint(entity, point) {
  if (!entity || !Array.isArray(entity.points) || !point) return null
  const p = entity.points
  if (entity.kind === 'line' && p.length >= 4) {
    const [x1, y1, x2, y2] = p
    const len = distance(x1, y1, x2, y2)
    if (len <= EPS) return null
    const area = Math.abs((x2 - x1) * (y1 - point.y) - (x1 - point.x) * (y2 - y1))
    const d = area / len
    return d > EPS ? d : null
  }
  if ((entity.kind === 'circle' || entity.kind === 'arc') && p.length >= 3) {
    const d = Math.abs(Math.hypot(point.x - p[0], point.y - p[1]) - p[2])
    return d > EPS ? d : null
  }
  if (entity.kind === 'polyline' && p.length >= 4) {
    const closed = p.length >= 6 && distance(p[0], p[1], p[p.length - 2], p[p.length - 1]) < 1e-6
    const idx = closestSegmentIndex(p, closed, point)
    const ax = p[idx * 2]
    const ay = p[idx * 2 + 1]
    const bx = p[(idx + 1) * 2]
    const by = p[(idx + 1) * 2 + 1]
    const len = distance(ax, ay, bx, by)
    if (len <= EPS) return null
    const d = Math.abs((bx - ax) * (ay - point.y) - (ax - point.x) * (by - ay)) / len
    return d > EPS ? d : null
  }
  return null
}

/**
 * 沿指定参考点一侧偏移图元 `distance`，返回新图元定义或 `null`。
 *
 * @param {object} entity
 * @param {number} dist
 * @param {{ x: number, y: number }} sidePoint
 * @returns {{ kind: string, layer: string, points: number[] } | null}
 */
export function offsetEntityGeometry(entity, dist, sidePoint) {
  if (!entity || !Array.isArray(entity.points) || !Number.isFinite(dist) || dist <= EPS || !sidePoint) {
    return null
  }
  const p = entity.points
  const layer = entity.layer ?? '0'

  if (entity.kind === 'line' && p.length >= 4) {
    const normal = pointSideNormal(p[0], p[1], p[2], p[3], sidePoint)
    if (normal === null) return null
    const [nx, ny] = normal
    return {
      kind: 'line',
      layer,
      points: [p[0] + nx * dist, p[1] + ny * dist, p[2] + nx * dist, p[3] + ny * dist],
    }
  }

  if (entity.kind === 'circle' && p.length >= 3) {
    const [cx, cy, r] = p
    const sideDist = Math.hypot(sidePoint.x - cx, sidePoint.y - cy)
    const nextR = sideDist >= r ? r + dist : r - dist
    if (nextR <= EPS) return null
    return { kind: 'circle', layer, points: [cx, cy, nextR] }
  }

  if (entity.kind === 'arc' && p.length >= 5) {
    const [cx, cy, r, startAngle, endAngle] = p
    const sideDist = Math.hypot(sidePoint.x - cx, sidePoint.y - cy)
    const nextR = sideDist >= r ? r + dist : r - dist
    if (nextR <= EPS) return null
    return { kind: 'arc', layer, points: [cx, cy, nextR, startAngle, endAngle] }
  }

  if (entity.kind === 'polyline' && p.length >= 4) {
    const closed = p.length >= 6 && distance(p[0], p[1], p[p.length - 2], p[p.length - 1]) < 1e-6
    const refIdx = closestSegmentIndex(p, closed, sidePoint)
    const refNormal = pointSideNormal(
      p[refIdx * 2],
      p[refIdx * 2 + 1],
      p[(refIdx + 1) * 2],
      p[(refIdx + 1) * 2 + 1],
      sidePoint,
    )
    if (refNormal === null) return null

    // 确定整条折线统一偏移朝向（相对于折线局部左法线 +1 或 -1）
    const rdx = p[(refIdx + 1) * 2] - p[refIdx * 2]
    const rdy = p[(refIdx + 1) * 2 + 1] - p[refIdx * 2 + 1]
    const rLen = Math.hypot(rdx, rdy)
    const leftX = -rdy / rLen
    const leftY = rdx / rLen
    const orientation = refNormal[0] * leftX + refNormal[1] * leftY >= 0 ? 1 : -1

    const vertexCount = p.length / 2
    const segCount = vertexCount - 1
    const offsetSegs = []
    for (let i = 0; i < segCount; i++) {
      const ax = p[i * 2]
      const ay = p[i * 2 + 1]
      const bx = p[(i + 1) * 2]
      const by = p[(i + 1) * 2 + 1]
      const dx = bx - ax
      const dy = by - ay
      const len = Math.hypot(dx, dy)
      if (len <= EPS) continue
      const nx = (-dy / len) * orientation * dist
      const ny = (dx / len) * orientation * dist
      offsetSegs.push({
        ax: ax + nx,
        ay: ay + ny,
        bx: bx + nx,
        by: by + ny,
        dx,
        dy,
      })
    }
    if (offsetSegs.length === 0) return null

    const out = []
    if (closed && offsetSegs.length >= 2) {
      const first =
        lineIntersection2D(
          offsetSegs[offsetSegs.length - 1].ax,
          offsetSegs[offsetSegs.length - 1].ay,
          offsetSegs[offsetSegs.length - 1].dx,
          offsetSegs[offsetSegs.length - 1].dy,
          offsetSegs[0].ax,
          offsetSegs[0].ay,
          offsetSegs[0].dx,
          offsetSegs[0].dy,
        ) ?? [offsetSegs[0].ax, offsetSegs[0].ay]
      out.push(first[0], first[1])
      for (let i = 0; i < offsetSegs.length - 1; i++) {
        const s1 = offsetSegs[i]
        const s2 = offsetSegs[i + 1]
        const hit = lineIntersection2D(s1.ax, s1.ay, s1.dx, s1.dy, s2.ax, s2.ay, s2.dx, s2.dy)
        if (hit !== null) out.push(hit[0], hit[1])
        else out.push(s1.bx, s1.by)
      }
      out.push(first[0], first[1])
    } else {
      out.push(offsetSegs[0].ax, offsetSegs[0].ay)
      for (let i = 0; i < offsetSegs.length - 1; i++) {
        const s1 = offsetSegs[i]
        const s2 = offsetSegs[i + 1]
        const hit = lineIntersection2D(s1.ax, s1.ay, s1.dx, s1.dy, s2.ax, s2.ay, s2.dx, s2.dy)
        if (hit !== null) out.push(hit[0], hit[1])
        else out.push(s1.bx, s1.by)
      }
      const last = offsetSegs[offsetSegs.length - 1]
      out.push(last.bx, last.by)
    }
    return { kind: 'polyline', layer, points: out }
  }

  return null
}
