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

/** 屋面轮廓与孔洞的预计算包围盒，用于加速 `rectInSurface` 判定。 */
export interface PvSurfaceBounds {
  readonly outlineBox: PvRect2
  readonly holeBoxes: readonly PvRect2[]
}

export function computeRingBounds(ring: readonly PvPoint2[]): PvRect2 {
  if (ring.length === 0) return { x0: 0, y0: 0, x1: 0, y1: 0 }
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (let index = 0; index < ring.length; index += 1) {
    const point = ring[index]!
    if (point[0] < x0) x0 = point[0]
    if (point[0] > x1) x1 = point[0]
    if (point[1] < y0) y0 = point[1]
    if (point[1] > y1) y1 = point[1]
  }
  return { x0, y0, x1, y1 }
}

export function computeSurfaceBounds(
  outline: readonly PvPoint2[],
  holes: readonly (readonly PvPoint2[])[],
): PvSurfaceBounds {
  return {
    outlineBox: computeRingBounds(outline),
    holeBoxes: holes.map((hole) => computeRingBounds(hole)),
  }
}

export function rectsOverlapStrict(a: PvRect2, b: PvRect2, eps = 1e-6): boolean {
  return (
    a.x0 < b.x1 - eps &&
    a.x1 > b.x0 + eps &&
    a.y0 < b.y1 - eps &&
    a.y1 > b.y0 + eps
  )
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
  if (!Number.isFinite(length) || !(length > 1e-12)) return [0, 0, 1]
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
  if (
    Math.max(a[0], b[0]) < Math.min(c[0], d[0]) - 1e-6 ||
    Math.max(c[0], d[0]) < Math.min(a[0], b[0]) - 1e-6 ||
    Math.max(a[1], b[1]) < Math.min(c[1], d[1]) - 1e-6 ||
    Math.max(c[1], d[1]) < Math.min(a[1], b[1]) - 1e-6
  ) {
    return false
  }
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

/** Liang–Barsky 裁剪：线段是否与开矩形 `(x0, x1) × (y0, y1)` 相交；仅贴边或触角不算。 */
function segmentIntersectsOpenRect(a: PvPoint2, b: PvPoint2, rect: PvRect2): boolean {
  const epsX = Math.min(1e-6, (rect.x1 - rect.x0) * 1e-6)
  const epsY = Math.min(1e-6, (rect.y1 - rect.y0) * 1e-6)
  if (
    Math.max(a[0], b[0]) <= rect.x0 + epsX ||
    Math.min(a[0], b[0]) >= rect.x1 - epsX ||
    Math.max(a[1], b[1]) <= rect.y0 + epsY ||
    Math.min(a[1], b[1]) >= rect.y1 - epsY
  ) {
    return false
  }

  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  let t0 = 0
  let t1 = 1

  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q > 0
    const r = q / p
    if (p < 0) {
      if (r > t1) return false
      if (r > t0) t0 = r
    } else {
      if (r < t0) return false
      if (r < t1) t1 = r
    }
    return true
  }

  if (
    !clip(-dx, a[0] - rect.x0) ||
    !clip(dx, rect.x1 - a[0]) ||
    !clip(-dy, a[1] - rect.y0) ||
    !clip(dy, rect.y1 - a[1])
  ) {
    return false
  }
  if (!(t0 < t1) || t1 - t0 <= 1e-12) return false

  const tm = (t0 + t1) / 2
  const mx = a[0] + tm * dx
  const my = a[1] + tm * dy
  return mx > rect.x0 + epsX && mx < rect.x1 - epsX && my > rect.y0 + epsY && my < rect.y1 - epsY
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

/** 点是否严格位于闭合多边形内部（不含边界）。 */
function pointInRingStrict(point: PvPoint2, ring: readonly PvPoint2[]): boolean {
  if (ring.length < 3) return false
  let inside = false
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
    const a = ring[previous]!
    const b = ring[index]!
    if (onSegment(point, a, b)) return false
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

/** 闭合环是否为无零长边、无自相交、无 180° 折返的简单多边形。 */
export function isSimplePolygon2d(ring: readonly PvPoint2[]): boolean {
  const n = ring.length
  if (n < 3) return false
  const lengths = new Array<number>(n)
  for (let index = 0; index < n; index += 1) {
    const a = ring[index]!
    const b = ring[(index + 1) % n]!
    if (
      !Number.isFinite(a[0]) ||
      !Number.isFinite(a[1]) ||
      !Number.isFinite(b[0]) ||
      !Number.isFinite(b[1])
    ) {
      return false
    }
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (!Number.isFinite(len) || len <= 1e-6) return false
    lengths[index] = len
  }

  for (let index = 0; index < n; index += 1) {
    const a = ring[index]!
    const b = ring[(index + 1) % n]!
    const c = ring[(index + 2) % n]!
    const ux = b[0] - a[0]
    const uy = b[1] - a[1]
    const vx = c[0] - b[0]
    const vy = c[1] - b[1]
    const cross = ux * vy - uy * vx
    const dot = ux * vx + uy * vy
    const scale = lengths[index]! * lengths[(index + 1) % n]!
    if (Math.abs(cross) <= 1e-9 * scale && dot < 0) return false
  }

  for (let i = 0; i < n; i += 1) {
    const a = ring[i]!
    const b = ring[(i + 1) % n]!
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue
      const c = ring[j]!
      const d = ring[(j + 1) % n]!
      if (segmentsIntersect(a, b, c, d)) return false
    }
  }
  return true
}

/** 孔洞是否完全严格位于外轮廓内部（不越界、不与外轮廓边相交或贴边）。 */
export function holeInOutline(
  hole: readonly PvPoint2[],
  outline: readonly PvPoint2[],
): boolean {
  if (hole.length < 3 || outline.length < 3) return false
  const holeBox = computeRingBounds(hole)
  const outlineBox = computeRingBounds(outline)
  if (
    holeBox.x0 <= outlineBox.x0 + 1e-6 ||
    holeBox.x1 >= outlineBox.x1 - 1e-6 ||
    holeBox.y0 <= outlineBox.y0 + 1e-6 ||
    holeBox.y1 >= outlineBox.y1 - 1e-6
  ) {
    return false
  }
  for (let index = 0; index < hole.length; index += 1) {
    if (!pointInRingStrict(hole[index]!, outline)) return false
  }
  for (let i = 0; i < hole.length; i += 1) {
    const hA = hole[i]!
    const hB = hole[(i + 1) % hole.length]!
    for (let j = 0; j < outline.length; j += 1) {
      const oA = outline[j]!
      const oB = outline[(j + 1) % outline.length]!
      if (segmentsIntersect(hA, hB, oA, oB)) return false
    }
  }
  return true
}

/** 两个孔洞是否重叠、相交、触边或相互嵌套。 */
export function holesOverlap(
  a: readonly PvPoint2[],
  b: readonly PvPoint2[],
): boolean {
  if (a.length < 3 || b.length < 3) return false
  const boxA = computeRingBounds(a)
  const boxB = computeRingBounds(b)
  if (
    boxA.x1 < boxB.x0 - 1e-6 ||
    boxA.x0 > boxB.x1 + 1e-6 ||
    boxA.y1 < boxB.y0 - 1e-6 ||
    boxA.y0 > boxB.y1 + 1e-6
  ) {
    return false
  }
  for (let i = 0; i < a.length; i += 1) {
    const a1 = a[i]!
    const a2 = a[(i + 1) % a.length]!
    for (let j = 0; j < b.length; j += 1) {
      const b1 = b[j]!
      const b2 = b[(j + 1) % b.length]!
      if (segmentsIntersect(a1, a2, b1, b2)) return true
    }
  }
  return pointInRing(a[0]!, b) || pointInRing(b[0]!, a)
}

export function rectInSurface(
  rect: PvRect2,
  outline: readonly PvPoint2[],
  holes: readonly (readonly PvPoint2[])[],
  bounds?: PvSurfaceBounds,
): boolean {
  if (
    !Number.isFinite(rect.x0) ||
    !Number.isFinite(rect.y0) ||
    !Number.isFinite(rect.x1) ||
    !Number.isFinite(rect.y1) ||
    rect.x1 <= rect.x0 ||
    rect.y1 <= rect.y0
  ) {
    return false
  }

  const outlineBox = bounds?.outlineBox ?? computeRingBounds(outline)
  if (
    rect.x0 < outlineBox.x0 - 1e-6 ||
    rect.x1 > outlineBox.x1 + 1e-6 ||
    rect.y0 < outlineBox.y0 - 1e-6 ||
    rect.y1 > outlineBox.y1 + 1e-6
  ) {
    return false
  }

  const samples: readonly PvPoint2[] = [
    [rect.x0, rect.y0],
    [rect.x1, rect.y0],
    [rect.x1, rect.y1],
    [rect.x0, rect.y1],
    [(rect.x0 + rect.x1) / 2, (rect.y0 + rect.y1) / 2],
  ]
  for (let index = 0; index < samples.length; index += 1) {
    if (!pointInRing(samples[index]!, outline)) return false
  }

  const holeBoxes = bounds?.holeBoxes
  for (let holeIndex = 0; holeIndex < holes.length; holeIndex += 1) {
    const hole = holes[holeIndex]!
    const holeBox = holeBoxes?.[holeIndex] ?? computeRingBounds(hole)
    if (
      rect.x1 < holeBox.x0 - 1e-6 ||
      rect.x0 > holeBox.x1 + 1e-6 ||
      rect.y1 < holeBox.y0 - 1e-6 ||
      rect.y0 > holeBox.y1 + 1e-6
    ) {
      continue
    }
    for (let index = 0; index < samples.length; index += 1) {
      if (pointInRing(samples[index]!, hole)) return false
    }
    if (rectsOverlapStrict(rect, holeBox, 1e-6)) {
      for (let index = 0; index < hole.length; index += 1) {
        const a = hole[index]!
        const b = hole[(index + 1) % hole.length]!
        if (pointInRect(a, rect, true) || segmentIntersectsOpenRect(a, b, rect)) {
          return false
        }
      }
    }
  }

  // 凹轮廓（U 形、V 形缺口等）或入凹顶点穿透开矩形内部时拒绝；仅沿边贴合允许。
  for (let index = 0; index < outline.length; index += 1) {
    const a = outline[index]!
    const b = outline[(index + 1) % outline.length]!
    if (pointInRect(a, rect, true) || segmentIntersectsOpenRect(a, b, rect)) {
      return false
    }
  }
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
