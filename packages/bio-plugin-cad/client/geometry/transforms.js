//! 变换：镜像、旋转、缩放。
//! 依赖 `primitives.js` 的角度工具。

import { normalizeAngle } from './primitives.js'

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

/**
 * 平移一个图元。
 *
 * 圆 / 弧的 `points` 后面跟着半径与角度，不能按 x、y 交替平移
 * （那样会把半径和角度也加上位移）。
 *
 * TEXT 的 `alignmentPoint`（对齐点）也是世界坐标，必须跟着走——只挪插入点
 * 会让"居中文字"移动后仍画在旧位置（看起来像没动）。
 */
export function translateEntity(entity, dx, dy) {
  const points = [...entity.points]
  let moved
  if (entity.kind === 'circle' || entity.kind === 'arc') {
    const [cx, cy, ...rest] = points
    moved = { ...entity, points: [cx + dx, cy + dy, ...rest] }
  } else {
    moved = {
      ...entity,
      points: points.map((value, index) => value + (index % 2 === 0 ? dx : dy)),
    }
  }
  if (
    entity.kind === 'text' &&
    Array.isArray(entity.alignmentPoint) &&
    entity.alignmentPoint.length >= 2
  ) {
    const [ax, ay, az] = entity.alignmentPoint
    moved.alignmentPoint = [ax + dx, ay + dy, Number.isFinite(az) ? az : 0]
  }
  return moved
}
