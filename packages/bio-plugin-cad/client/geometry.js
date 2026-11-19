/**
 * 几何工具。
 *
 * 全是纯函数，因此可以被 Node 的单元测试覆盖——
 * 绘图工具最容易错的地方（弧的圆心、角度区间、中点）都在这里。
 */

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
