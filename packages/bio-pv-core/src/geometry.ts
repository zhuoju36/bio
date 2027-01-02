import type {
  PvArrayBlock,
  PvModuleSpec,
  PvPlane,
  PvPoint2,
  PvVec3,
} from './types.ts'

/** 组件在屋面平面内占地的二维矩形（mm）。 */
export interface PvRect2 {
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
}

export function moduleSizeMm(
  spec: Pick<PvModuleSpec, 'widthMm' | 'heightMm'>,
  orientation: PvArrayBlock['orientation'],
): { readonly width: number; readonly height: number } {
  return orientation === 'landscape'
    ? { width: spec.heightMm, height: spec.widthMm }
    : { width: spec.widthMm, height: spec.heightMm }
}

export function moduleRect2d(
  array: Pick<PvArrayBlock, 'origin' | 'orientation' | 'columnGapMm' | 'rowGapMm'>,
  spec: Pick<PvModuleSpec, 'widthMm' | 'heightMm'>,
  row: number,
  column: number,
): PvRect2 {
  const size = moduleSizeMm(spec, array.orientation)
  const x0 = array.origin[0] + column * (size.width + array.columnGapMm)
  const y0 = array.origin[1] + row * (size.height + array.rowGapMm)
  return { x0, y0, x1: x0 + size.width, y1: y0 + size.height }
}

export function planePoint(plane: PvPlane, point: PvPoint2): PvVec3 {
  return [
    plane.origin[0] + plane.u[0] * point[0] + plane.v[0] * point[1],
    plane.origin[1] + plane.u[1] * point[0] + plane.v[1] * point[1],
    plane.origin[2] + plane.u[2] * point[0] + plane.v[2] * point[1],
  ]
}

export function planeNormal(plane: PvPlane): PvVec3 {
  const x = plane.u[1] * plane.v[2] - plane.u[2] * plane.v[1]
  const y = plane.u[2] * plane.v[0] - plane.u[0] * plane.v[2]
  const z = plane.u[0] * plane.v[1] - plane.u[1] * plane.v[0]
  const length = Math.hypot(x, y, z)
  if (!(length > 1e-12)) return [0, 0, 1]
  return [x / length, y / length, z / length]
}

function onSegment(point: PvPoint2, a: PvPoint2, b: PvPoint2): boolean {
  const cross = (point[0] - a[0]) * (b[1] - a[1]) - (point[1] - a[1]) * (b[0] - a[0])
  if (Math.abs(cross) > 1e-6 * Math.max(1, Math.hypot(b[0] - a[0], b[1] - a[1]))) return false
  return (
    point[0] >= Math.min(a[0], b[0]) - 1e-9 &&
    point[0] <= Math.max(a[0], b[0]) + 1e-9 &&
    point[1] >= Math.min(a[1], b[1]) - 1e-9 &&
    point[1] <= Math.max(a[1], b[1]) + 1e-9
  )
}

function pointInRect(point: PvPoint2, rect: PvRect2, strict = false): boolean {
  if (strict) {
    return (
      point[0] > rect.x0 && point[0] < rect.x1 && point[1] > rect.y0 && point[1] < rect.y1
    )
  }
  return (
    point[0] >= rect.x0 && point[0] <= rect.x1 && point[1] >= rect.y0 && point[1] <= rect.y1
  )
}

function segmentsIntersect(a: PvPoint2, b: PvPoint2, c: PvPoint2, d: PvPoint2): boolean {
  const cross = (p: PvPoint2, q: PvPoint2, r: PvPoint2): number =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
  const d1 = cross(a, b, c)
  const d2 = cross(a, b, d)
  const d3 = cross(c, d, a)
  const d4 = cross(c, d, b)
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true
  }
  return onSegment(c, a, b) || onSegment(d, a, b) || onSegment(a, c, d) || onSegment(b, c, d)
}

/** 点是否在闭合多边形内或边界上（奇偶射线法）。 */
export function pointInRing(point: PvPoint2, ring: readonly PvPoint2[]): boolean {
  if (ring.length < 3) return false
  let inside = false
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
    const a = ring[previous]!
    const b = ring[index]!
    if (onSegment(point, a, b)) return true
    const intersects =
      (a[1] > point[1]) !== (b[1] > point[1]) &&
      point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0]
    if (intersects) inside = !inside
  }
  return inside
}

/** 点是否在屋面轮廓内且不在孔洞里；边界视为轮廓内。 */
export function pointInSurface(
  point: PvPoint2,
  outline: readonly PvPoint2[],
  holes: readonly (readonly PvPoint2[])[],
): boolean {
  if (!pointInRing(point, outline)) return false
  return !holes.some((hole) => pointInRing(point, hole))
}

export function rectInSurface(
  rect: PvRect2,
  outline: readonly PvPoint2[],
  holes: readonly (readonly PvPoint2[])[],
): boolean {
  const corners: readonly PvPoint2[] = [
    [rect.x0, rect.y0],
    [rect.x1, rect.y0],
    [rect.x1, rect.y1],
    [rect.x0, rect.y1],
  ]
  if (!corners.every((corner) => pointInSurface(corner, outline, holes))) return false

  const rectEdges: readonly (readonly [PvPoint2, PvPoint2])[] = [
    [corners[0]!, corners[1]!],
    [corners[1]!, corners[2]!],
    [corners[2]!, corners[3]!],
    [corners[3]!, corners[0]!],
  ]
  for (const hole of holes) {
    for (const point of hole) {
      if (pointInRect(point, rect)) return false
    }
    for (let index = 0; index < hole.length; index += 1) {
      const a = hole[index]!
      const b = hole[(index + 1) % hole.length]!
      for (const edge of rectEdges) {
        if (segmentsIntersect(a, b, edge[0], edge[1])) return false
      }
    }
  }
  // 凹轮廓的入凹顶点落在组件矩形内部时，四角可能还在轮廓内；必须额外拒绝。
  if (outline.some((point) => pointInRect(point, rect, true))) return false
  return true
}

export function polygonArea2d(points: readonly PvPoint2[]): number {
  if (points.length < 3) return 0
  let twice = 0
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index]!
    const b = points[(index + 1) % points.length]!
    twice += a[0] * b[1] - b[0] * a[1]
  }
  return Math.abs(twice) / 2
}
