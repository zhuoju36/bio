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
    case 'text':
      if (p.length < 2) return Infinity
      return Math.hypot(x - p[0], y - p[1])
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

// ───────────────────────────── 圆角 / 倒角 ─────────────────────────────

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

// ───────────────────────────── 镜像 ─────────────────────────────

/**
 * 点关于一条直线的镜像。
 *
 * @param axis 由两点给出的镜像轴；两点重合时原样返回
 */
export function mirrorPoint(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1
  const dy = y2 - y1
  const lengthSq = dx * dx + dy * dy
  if (lengthSq < 1e-24) return [px, py]
  const t = ((px - x1) * dx + (py - y1) * dy) / lengthSq
  const footX = x1 + t * dx
  const footY = y1 + t * dy
  return [2 * footX - px, 2 * footY - py]
}

/**
 * 图元关于一条直线的镜像，返回可直接交给 `addEntities` 的输入。
 *
 * 注意圆弧：镜像会**翻转方向**，因此起止角要交换——
 * `[2φ - end, 2φ - start]`，否则弧会跑到圆上的另一侧。
 *
 * @returns `{ kind, layer, points, text? }`，`other` 图元返回 `null`
 */
export function mirrorEntity(entity, x1, y1, x2, y2) {
  const p = entity.points ?? []
  const axisAngle = Math.atan2(y2 - y1, x2 - x1)
  const reflectPairs = () => {
    const out = []
    for (let index = 0; index + 1 < p.length; index += 2) {
      out.push(...mirrorPoint(p[index], p[index + 1], x1, y1, x2, y2))
    }
    return out
  }

  switch (entity.kind) {
    case 'line':
    case 'polyline':
      return { kind: entity.kind, layer: entity.layer, points: reflectPairs() }
    case 'circle':
    case 'point':
    case 'text': {
      const [cx, cy] = mirrorPoint(p[0], p[1], x1, y1, x2, y2)
      const points = entity.kind === 'circle' ? [cx, cy, p[2]] : [cx, cy]
      return {
        kind: entity.kind,
        layer: entity.layer,
        points,
        ...(entity.text !== undefined ? { text: entity.text } : {}),
      }
    }
    case 'arc': {
      const [cx, cy] = mirrorPoint(p[0], p[1], x1, y1, x2, y2)
      return {
        kind: 'arc',
        layer: entity.layer,
        points: [
          cx,
          cy,
          p[2],
          normalizeAngle(2 * axisAngle - p[4]),
          normalizeAngle(2 * axisAngle - p[3]),
        ],
      }
    }
    default:
      return null
  }
}

// ───────────────────────────── 旋转 / 缩放 ─────────────────────────────

/** 点绕基点旋转（逆时针为正）。 */
export function rotatePoint(px, py, cx, cy, angle) {
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const dx = px - cx
  const dy = py - cy
  return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos]
}

/**
 * 图元绕基点旋转，返回可直接交给 `addEntities` 的输入。
 *
 * 圆弧的起止角同加 `angle`；圆的半径不变。
 *
 * @returns `{ kind, layer, points, text? }`，`other` 图元返回 `null`
 */
export function rotateEntity(entity, cx, cy, angle) {
  const p = entity.points ?? []
  const pairs = () => {
    const out = []
    for (let index = 0; index + 1 < p.length; index += 2) {
      out.push(...rotatePoint(p[index], p[index + 1], cx, cy, angle))
    }
    return out
  }

  switch (entity.kind) {
    case 'line':
    case 'polyline':
      return { kind: entity.kind, layer: entity.layer, points: pairs() }
    case 'circle':
    case 'point':
    case 'text': {
      const [x, y] = rotatePoint(p[0], p[1], cx, cy, angle)
      const points = entity.kind === 'circle' ? [x, y, p[2]] : [x, y]
      return {
        kind: entity.kind,
        layer: entity.layer,
        points,
        ...(entity.text !== undefined ? { text: entity.text } : {}),
      }
    }
    case 'arc': {
      const [x, y] = rotatePoint(p[0], p[1], cx, cy, angle)
      return {
        kind: 'arc',
        layer: entity.layer,
        points: [x, y, p[2], normalizeAngle(p[3] + angle), normalizeAngle(p[4] + angle)],
      }
    }
    default:
      return null
  }
}

/** 点关于基点缩放。 */
export function scalePoint(px, py, cx, cy, factor) {
  return [cx + (px - cx) * factor, cy + (py - cy) * factor]
}

/**
 * 图元关于基点缩放，返回可直接交给 `addEntities` 的输入。
 *
 * 圆弧半径跟着缩放（角度不变）；`factor` 必须为正——
 * 负数会镜像，那是 MIRROR 的语义，不该混进来。
 *
 * @returns `{ kind, layer, points, text? }`，`other` 或非法 `factor` 返回 `null`
 */
export function scaleEntity(entity, cx, cy, factor) {
  if (!Number.isFinite(factor) || factor <= 0) return null
  const p = entity.points ?? []
  const pairs = () => {
    const out = []
    for (let index = 0; index + 1 < p.length; index += 2) {
      out.push(...scalePoint(p[index], p[index + 1], cx, cy, factor))
    }
    return out
  }

  switch (entity.kind) {
    case 'line':
    case 'polyline':
      return { kind: entity.kind, layer: entity.layer, points: pairs() }
    case 'circle':
    case 'point':
    case 'text': {
      const [x, y] = scalePoint(p[0], p[1], cx, cy, factor)
      const points = entity.kind === 'circle' ? [x, y, p[2] * factor] : [x, y]
      return {
        kind: entity.kind,
        layer: entity.layer,
        points,
        ...(entity.text !== undefined ? { text: entity.text } : {}),
      }
    }
    case 'arc': {
      const [x, y] = scalePoint(p[0], p[1], cx, cy, factor)
      return { kind: 'arc', layer: entity.layer, points: [x, y, p[2] * factor, p[3], p[4]] }
    }
    default:
      return null
  }
}

// ───────────────────────────── 定数 / 定距等分 ─────────────────────────────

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
