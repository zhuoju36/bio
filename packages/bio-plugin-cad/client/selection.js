/**
 * 框选的几何判定（AutoCAD 语义）。
 *
 * AutoCAD 的框选有**两个方向、两种语义**，这是它与多数软件最不一样的地方：
 *
 * | 拖拽方向 | 名称 | 选中条件 | 视觉 |
 * |---|---|---|---|
 * | 从左往右 | **窗口**（Window） | 图元**完全落在**框内 | 蓝底 |
 * | 从右往左 | **交叉**（Crossing） | 图元**碰到或穿过**框 | 绿底 |
 *
 * 这条规则经常被做错成"框到就选"或"全包才选"，用户会立刻感觉不对。
 * 因此这里全程是纯函数，可被单元测试钉死。
 */
import { dimensionPieces } from './dimensions.js'
import { arcPolyline, rectangleCorners } from './geometry.js'
import { hasKnownTextHeight, textEntityCorners } from './text-layout.js'

/** 由拖拽的两个角点归一化出矩形。 */
export function rectFromPoints(ax, ay, bx, by) {
  return {
    minX: Math.min(ax, bx),
    minY: Math.min(ay, by),
    maxX: Math.max(ax, bx),
    maxY: Math.max(ay, by),
  }
}

/** 框选类型：从左往右是窗口，从右往左是交叉。 */
export function selectionMode(startX, endX) {
  return endX >= startX ? 'window' : 'crossing'
}

/** 点是否在矩形内（含边界）。 */
export function rectContainsPoint(rect, x, y) {
  return x >= rect.minX && x <= rect.maxX && y >= rect.minY && y <= rect.maxY
}

/** 一个矩形是否完全落在另一个矩形内。 */
export function rectContainsRect(outer, inner) {
  return (
    inner.minX >= outer.minX &&
    inner.maxX <= outer.maxX &&
    inner.minY >= outer.minY &&
    inner.maxY <= outer.maxY
  )
}

/** 两个矩形是否相交（含相切）。 */
export function rectIntersectsRect(a, b) {
  return !(a.maxX < b.minX || a.minX > b.maxX || a.maxY < b.minY || a.minY > b.maxY)
}

/**
 * 线段是否与矩形相交（Liang–Barsky 裁剪）。
 *
 * 端点在框内、线段穿过框、线段完全在框内——都算相交。
 */
export function segmentIntersectsRect(x1, y1, x2, y2, rect) {
  if (rectContainsPoint(rect, x1, y1) || rectContainsPoint(rect, x2, y2)) return true

  const dx = x2 - x1
  const dy = y2 - y1
  let t0 = 0
  let t1 = 1

  const clip = (p, q) => {
    if (Math.abs(p) < 1e-12) return q >= 0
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

  if (!clip(-dx, x1 - rect.minX)) return false
  if (!clip(dx, rect.maxX - x1)) return false
  if (!clip(-dy, y1 - rect.minY)) return false
  if (!clip(dy, rect.maxY - y1)) return false
  return t0 <= t1
}

/** 一组显示 piece 的全部特征点（DIMENSION / INSERT 用）。 */
function piecePoints(pieces) {
  const points = []
  for (const piece of pieces) {
    const p = piece.points ?? []
    for (let index = 0; index + 1 < p.length; index += 2) points.push([p[index], p[index + 1]])
  }
  return points
}

/** 一组显示 piece 的全部线段（圆/弧先离散）。 */
function pieceSegments(pieces) {
  const segments = []
  for (const piece of pieces) segments.push(...toPolylines(piece))
  return segments
}

/** DIMENSION / INSERT 的显示 piece（其余 kind 返回 null）。 */
function displayPieces(entity) {
  if (entity.kind === 'dimension') return dimensionPieces(entity)
  if (entity.kind === 'insert') return entity.preview ?? []
  return null
}

/** 取图元用于判定的一组折线段（圆、弧先离散）。 */
function toPolylines(entity) {
  const pieces = displayPieces(entity)
  if (pieces !== null) return pieceSegments(pieces)
  const p = entity.points ?? []
  if (entity.kind === 'line') {
    return p.length >= 4 ? [[p[0], p[1], p[2], p[3]]] : []
  }
  if (entity.kind === 'polyline') {
    const segments = []
    for (let i = 0; i + 3 < p.length; i += 2) {
      segments.push([p[i], p[i + 1], p[i + 2], p[i + 3]])
    }
    return segments
  }
  if (entity.kind === 'arc') {
    if (p.length < 5) return []
    const points = arcPolyline(p[0], p[1], p[2], p[3], p[4], 48)
    const segments = []
    for (let i = 0; i + 3 < points.length; i += 2) {
      segments.push([points[i], points[i + 1], points[i + 2], points[i + 3]])
    }
    return segments
  }
  if (entity.kind === 'circle') {
    if (p.length < 3) return []
    const points = arcPolyline(p[0], p[1], p[2], 0, Math.PI * 2, 64)
    const segments = []
    for (let i = 0; i + 3 < points.length; i += 2) {
      segments.push([points[i], points[i + 1], points[i + 2], points[i + 3]])
    }
    return segments
  }
  // 点与文字：没有线段，按"点"处理
  return []
}

/** 图元的所有特征点（用于"完全落在框内"的判定与包围盒）。 */
export function entityPoints(entity) {
  const pieces = displayPieces(entity)
  if (pieces !== null) return piecePoints(pieces)
  const p = entity.points ?? []
  if (entity.kind === 'circle' || entity.kind === 'arc') {
    if (p.length < 3) return []
    const flat =
      entity.kind === 'circle'
        ? arcPolyline(p[0], p[1], p[2], 0, Math.PI * 2, 64)
        : arcPolyline(p[0], p[1], p[2], p[3], p[4], 48)
    const points = []
    for (let i = 0; i + 1 < flat.length; i += 2) points.push([flat[i], flat[i + 1]])
    return points
  }
  if (entity.kind === 'line' || entity.kind === 'polyline') {
    const points = []
    for (let i = 0; i + 1 < p.length; i += 2) points.push([p[i], p[i + 1]])
    return points
  }
  if (entity.kind === 'point') {
    return p.length >= 2 ? [[p[0], p[1]]] : []
  }
  // 文字：特征点是**真实文字块**的四角（对齐点 / 多行 / 旋转都算进去）。
  // 没有逐图元字高时退回插入点（旧口径），不凭空造 300 的方块。
  if (entity.kind === 'text' || entity.kind === 'mtext') {
    if (p.length < 2) return []
    return hasKnownTextHeight(entity) ? textEntityCorners(entity) : [[p[0], p[1]]]
  }
  return []
}

/** 图元的二维包围盒。 */
export function entityRect(entity) {
  const points = entityPoints(entity)
  if (points.length === 0) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [x, y] of points) {
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  return { minX, minY, maxX, maxY }
}

/**
 * **窗口选择**：图元必须完全落在框内。
 *
 * 用特征点 + 包围盒双重判定：点全在框内还不够（圆/弧的曲率部分可能越界），
 * 所以再要求包围盒也完全在内。
 */
export function entityWithinRect(entity, rect) {
  const box = entityRect(entity)
  if (box === null) return false
  if (!rectContainsRect(rect, box)) return false
  return entityPoints(entity).every(([x, y]) => rectContainsPoint(rect, x, y))
}

/**
 * **交叉选择**：图元只要与框接触或穿过就算。
 *
 * 顺序很重要：先用包围盒快速排除，再逐段做真实求交——
 * 只比包围盒会把"框在图元包围盒内但没碰到线"的情况错选进来。
 */
export function entityCrossesRect(entity, rect) {
  const box = entityRect(entity)
  if (box === null) return false
  if (!rectIntersectsRect(box, rect)) return false

  // 点：落在框内即可
  if (entity.kind === 'point') {
    return rectContainsPoint(rect, entity.points[0], entity.points[1])
  }
  // 文字：按**文字块矩形**判定（多行/对齐后的范围，已含旋转）。
  if (entity.kind === 'text' || entity.kind === 'mtext') {
    return true
  }

  for (const [x1, y1, x2, y2] of toPolylines(entity)) {
    if (segmentIntersectsRect(x1, y1, x2, y2, rect)) return true
  }
  return false
}

/**
 * 按框选类型筛出图元 id。
 *
 * @param mode `'window'` 全包，`'crossing'` 碰到
 */
export function selectInRect(entities, rect, mode) {
  const test = mode === 'window' ? entityWithinRect : entityCrossesRect
  return entities.filter((entity) => test(entity, rect)).map((entity) => entity.id)
}

/** 矩形四角的屏幕坐标（供预览绘制）。 */
export function rectCorners(rect) {
  return rectangleCorners(rect.minX, rect.minY, rect.maxX, rect.maxY)
}
