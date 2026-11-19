/**
 * 图元求交与交点捕捉。
 *
 * 求交是**两个用途共用的底层能力**：
 *
 *  - **交点捕捉**：光标落在两条线的交叉处时，把点吸到精确交点上；
 *  - **打断**：在交点处把线断开（见 `editor.js` 的 `breakAt` / `breakBetween`）。
 *
 * 图元先被拆成"基元"（线段 / 圆 / 弧）再两两求交——
 * 这样多段线、圆弧的求交不需要各自特判，只有三种组合。
 *
 * 全是纯函数：`entities` 是 `{ kind, points, id }` 的数组，不碰 DOM、不碰编辑器状态。
 */
import {
  angleInArcRange,
  circleCircleIntersections,
  distanceToEntity,
  lineCircleIntersections,
  segmentIntersection,
} from './geometry.js'

/** 交点去重容差（世界坐标）。 */
const POINT_EPS = 1e-6

/**
 * 把图元拆成求交用的基元。
 *
 * `point` / `text` / `other` 没有可求交的几何，返回空数组——
 * 它们本来就不该产生交点。
 */
export function primitivesOf(entity) {
  const p = entity.points ?? []
  switch (entity.kind) {
    case 'line':
      return p.length >= 4 ? [{ type: 'segment', x1: p[0], y1: p[1], x2: p[2], y2: p[3] }] : []
    case 'polyline': {
      const out = []
      for (let i = 0; i + 3 < p.length; i += 2) {
        out.push({ type: 'segment', x1: p[i], y1: p[i + 1], x2: p[i + 2], y2: p[i + 3] })
      }
      return out
    }
    case 'circle':
      return p.length >= 3 ? [{ type: 'circle', cx: p[0], cy: p[1], r: p[2] }] : []
    case 'arc':
      return p.length >= 5
        ? [{ type: 'arc', cx: p[0], cy: p[1], r: p[2], startAngle: p[3], endAngle: p[4] }]
        : []
    default:
      return []
  }
}

/** 点是否落在圆/弧基元上（弧还要在角度区间内）。 */
function pointOnCurve(curve, point) {
  if (curve.type === 'circle') return true
  const angle = Math.atan2(point.y - curve.cy, point.x - curve.cx)
  return angleInArcRange(angle, curve.startAngle, curve.endAngle)
}

/** 线段 × 曲线（圆/弧）。 */
function segmentCurveIntersections(segment, curve) {
  const hits = lineCircleIntersections(
    segment.x1,
    segment.y1,
    segment.x2,
    segment.y2,
    curve.cx,
    curve.cy,
    curve.r,
  )
  return curve.type === 'circle' ? hits : hits.filter((point) => pointOnCurve(curve, point))
}

/** 两个基元求交。 */
function primitiveIntersections(a, b) {
  if (a.type === 'segment' && b.type === 'segment') {
    const hit = segmentIntersection(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1, b.x2, b.y2)
    return hit === null ? [] : [{ x: hit.x, y: hit.y }]
  }
  if (a.type === 'segment') return segmentCurveIntersections(a, b)
  if (b.type === 'segment') return segmentCurveIntersections(b, a)

  // 圆 / 弧之间
  return circleCircleIntersections(a.cx, a.cy, a.r, b.cx, b.cy, b.r).filter(
    (point) => pointOnCurve(a, point) && pointOnCurve(b, point),
  )
}

/**
 * 两个图元的交点（去重）。
 *
 * @returns `{ x, y }[]`
 */
export function entityIntersections(a, b) {
  const out = []
  for (const pa of primitivesOf(a)) {
    for (const pb of primitivesOf(b)) {
      for (const point of primitiveIntersections(pa, pb)) {
        const duplicated = out.some(
          (existing) => Math.hypot(existing.x - point.x, existing.y - point.y) <= POINT_EPS,
        )
        if (!duplicated) out.push({ x: point.x, y: point.y })
      }
    }
  }
  return out
}

/**
 * 一组图元两两求交。
 *
 * @returns `{ x, y, a, b }[]`，`a` / `b` 是参与求交的图元 id（便于打断时定位）
 */
export function intersectionsAmong(entities) {
  const out = []
  for (let i = 0; i < entities.length; i++) {
    for (let j = i + 1; j < entities.length; j++) {
      for (const point of entityIntersections(entities[i], entities[j])) {
        out.push({ x: point.x, y: point.y, a: entities[i].id, b: entities[j].id })
      }
    }
  }
  return out
}

/**
 * 交点捕捉。
 *
 * 全图两两求交是 O(n²)：上千个图元时每次鼠标移动都算一遍是不可接受的。
 * 但**能点到的交点必然是光标附近两条线的交点**——所以先按"图元到光标的距离"
 * 取最近的几个候选，再只在候选之间两两求交。
 *
 * @param tolerance 世界坐标容差（由屏幕像素换算）
 * @param maxCandidates 参与求交的候选图元上限
 * @returns `{ x, y, type: 'intersection' }` 或 `null`
 */
export function findIntersectionSnap(entities, x, y, tolerance, maxCandidates = 4) {
  // 交点在容差内 → 两条线到光标的距离都不会超过 2 倍容差；留 4 倍足够宽松
  const candidates = entities
    .map((entity) => ({ entity, distance: distanceToEntity(entity, x, y) }))
    .filter((candidate) => candidate.distance <= tolerance * 4)
    .sort((left, right) => left.distance - right.distance)
    .slice(0, maxCandidates)
    .map((candidate) => candidate.entity)

  if (candidates.length < 2) return null

  let best = null
  let bestDistance = tolerance
  for (const point of intersectionsAmong(candidates)) {
    const distance = Math.hypot(x - point.x, y - point.y)
    if (distance <= bestDistance) {
      bestDistance = distance
      best = { x: point.x, y: point.y, type: 'intersection' }
    }
  }
  return best
}

/**
 * 射线 × 单个基元求交（只返回射线**正方向**上的交点）。
 *
 * @param origin 射线起点
 * @param direction 方向向量（不必单位化）
 * @returns `{ t, x, y }[]`，`t` 是沿方向向量的参数（> 0）
 */
function rayPrimitive(origin, direction, primitive) {
  const [rX, rY] = [direction.x, direction.y]
  const lengthR = Math.hypot(rX, rY)
  if (lengthR < 1e-12) return []

  if (primitive.type === 'segment') {
    const sX = primitive.x2 - primitive.x1
    const sY = primitive.y2 - primitive.y1
    const lengthS = Math.hypot(sX, sY)
    if (lengthS < 1e-12) return []

    const denom = rX * sY - rY * sX
    // 平行/共线时没有唯一交点：延伸不能"接上一条重合的线"
    if (Math.abs(denom) <= 1e-12 * lengthR * lengthS) return []

    const acX = primitive.x1 - origin.x
    const acY = primitive.y1 - origin.y
    const t = (acX * sY - acY * sX) / denom
    const u = (acX * rY - acY * rX) / denom
    if (t <= 1e-9 || u < -1e-9 || u > 1 + 1e-9) return []
    return [{ t, x: origin.x + t * rX, y: origin.y + t * rY }]
  }

  // 圆 / 弧：|origin + t·dir - center|² = r²
  const fx = origin.x - primitive.cx
  const fy = origin.y - primitive.cy
  const a = rX * rX + rY * rY
  const b = 2 * (fx * rX + fy * rY)
  const c = fx * fx + fy * fy - primitive.r * primitive.r
  const disc = b * b - 4 * a * c
  if (disc < 0) return []

  const root = Math.sqrt(disc)
  const candidates = root < 1e-12 ? [-b / (2 * a)] : [(-b - root) / (2 * a), (-b + root) / (2 * a)]
  const out = []
  for (const t of candidates) {
    if (t <= 1e-9) continue
    const point = { t, x: origin.x + t * rX, y: origin.y + t * rY }
    if (primitive.type === 'arc' && !pointOnCurve(primitive, point)) continue
    out.push(point)
  }
  return out
}

/**
 * 射线与图元的交点，按距离由近到远排序。
 *
 * 延伸用它找"沿这个方向最近的边界"——求交与延伸共用同一套基元拆分，
 * 因此多段线、圆、弧都不需要各自特判。
 */
export function rayIntersections(origin, direction, entity) {
  const out = []
  for (const primitive of primitivesOf(entity)) {
    for (const hit of rayPrimitive(origin, direction, primitive)) {
      if (out.some((existing) => Math.hypot(existing.x - hit.x, existing.y - hit.y) <= POINT_EPS)) {
        continue
      }
      out.push(hit)
    }
  }
  return out.sort((left, right) => left.t - right.t)
}
