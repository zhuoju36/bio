//! 圆角与倒角：从角点出发求切点、圆心与弧。
//! 依赖 `primitives.js` 的角度工具。

import { normalizeAngle } from './primitives.js'

/**
 * 两条直线所在直线的交点，以及各自的"远端点"。
 *
 * 圆角与倒角共用这套角点框架：先求角点，再决定每条线保留哪一侧、
 * 切点从角点往两边走多远。
 *
 * @returns `{ corner, farA, farB, uA, uB, theta }`；平行或重合返回 `null`
 */
function cornerFrame(a1, a2, b1, b2) {
  const rX = a2.x - a1.x
  const rY = a2.y - a1.y
  const sX = b2.x - b1.x
  const sY = b2.y - b1.y
  const lenR = Math.hypot(rX, rY)
  const lenS = Math.hypot(sX, sY)
  if (lenR < 1e-12 || lenS < 1e-12) return null
  const denom = rX * sY - rY * sX
  if (Math.abs(denom) <= 1e-12 * lenR * lenS) return null

  const acX = b1.x - a1.x
  const acY = b1.y - a1.y
  const t = (acX * sY - acY * sX) / denom
  const corner = { x: a1.x + t * rX, y: a1.y + t * rY }

  const pickFar = (p1, p2) => {
    const d1 = Math.hypot(p1.x - corner.x, p1.y - corner.y)
    const d2 = Math.hypot(p2.x - corner.x, p2.y - corner.y)
    return d1 >= d2 ? { far: p1, length: d1 } : { far: p2, length: d2 }
  }
  const farA = pickFar(a1, a2)
  const farB = pickFar(b1, b2)
  if (farA.length < 1e-9 || farB.length < 1e-9) return null

  const uA = { x: (farA.far.x - corner.x) / farA.length, y: (farA.far.y - corner.y) / farA.length }
  const uB = { x: (farB.far.x - corner.x) / farB.length, y: (farB.far.y - corner.y) / farB.length }
  const dot = Math.max(-1, Math.min(1, uA.x * uB.x + uA.y * uB.y))
  const theta = Math.acos(dot)
  // 共线（θ≈0）与反向（θ≈π）都没有唯一的内角
  if (theta < 1e-6 || theta > Math.PI - 1e-6) return null

  return { corner, farA, farB, uA, uB, theta }
}

/**
 * 两条直线之间的圆角（FILLET）。
 *
 * 半径 0 时只给出角点（两条线收到角点，不产生弧）。
 *
 * @returns
 *   `{ corner, endA, endB, tangentA, tangentB, arc }`
 *   `arc` 为 `{ cx, cy, r, startAngle, endAngle }`，半径 0 时为 `null`；
 *   平行、切点超出线段可延伸范围时返回 `null`。
 */
export function filletLines(a1, a2, b1, b2, radius) {
  const frame = cornerFrame(a1, a2, b1, b2)
  if (frame === null) return null
  const { corner, farA, farB, uA, uB, theta } = frame

  if (radius <= 1e-9) {
    return { corner, endA: farA.far, endB: farB.far, tangentA: corner, tangentB: corner, arc: null }
  }

  const half = theta / 2
  // 圆心到两条线的距离都是 radius；切点距角点为 R/tan(θ/2)
  const tangentDistance = radius / Math.tan(half)
  if (tangentDistance > farA.length + 1e-9 || tangentDistance > farB.length + 1e-9) return null

  const tangentA = {
    x: corner.x + uA.x * tangentDistance,
    y: corner.y + uA.y * tangentDistance,
  }
  const tangentB = {
    x: corner.x + uB.x * tangentDistance,
    y: corner.y + uB.y * tangentDistance,
  }

  const bisector = { x: uA.x + uB.x, y: uA.y + uB.y }
  const bisectorLength = Math.hypot(bisector.x, bisector.y)
  if (bisectorLength < 1e-12) return null
  const centerDistance = radius / Math.sin(half)
  const center = {
    x: corner.x + (bisector.x / bisectorLength) * centerDistance,
    y: corner.y + (bisector.y / bisectorLength) * centerDistance,
  }

  // 圆角弧是两条切线之间的**短弧**（圆心角 π - θ）
  let startAngle = Math.atan2(tangentA.y - center.y, tangentA.x - center.x)
  let endAngle = Math.atan2(tangentB.y - center.y, tangentB.x - center.x)
  if (normalizeAngle(endAngle - startAngle) > Math.PI) {
    ;[startAngle, endAngle] = [endAngle, startAngle]
  }

  return {
    corner,
    endA: farA.far,
    endB: farB.far,
    tangentA,
    tangentB,
    arc: { cx: center.x, cy: center.y, r: radius, startAngle, endAngle },
  }
}

/**
 * 两条直线之间的倒角（CHAMFER）：两条边各退 `distanceA` / `distanceB` 后用直线相连。
 *
 * @returns `{ corner, endA, endB, tangentA, tangentB }`；平行或距离超出线段时返回 `null`
 */
export function chamferLines(a1, a2, b1, b2, distanceA, distanceB = distanceA) {
  const frame = cornerFrame(a1, a2, b1, b2)
  if (frame === null) return null
  const { corner, farA, farB, uA, uB } = frame

  if (distanceA > farA.length + 1e-9 || distanceB > farB.length + 1e-9) return null
  const offsetA = Math.max(0, distanceA)
  const offsetB = Math.max(0, distanceB)

  return {
    corner,
    endA: farA.far,
    endB: farB.far,
    tangentA: { x: corner.x + uA.x * offsetA, y: corner.y + uA.y * offsetA },
    tangentB: { x: corner.x + uB.x * offsetB, y: corner.y + uB.y * offsetB },
  }
}
