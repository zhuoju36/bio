/**
 * 文档的构造、解析与克隆。解析只在**全量校验通过**后返回深拷贝：
 * 存储层和内核都依赖“拿到的文档一定合法”这个前提，因此这里不做静默修复。
 */

import type { ArchDocument, GeoObjectDef, GeoStyle, Vec3 } from './types.ts'
import { hasGeoErrors, validateArchDocument } from './validation.ts'
import type { GeoIssue } from './validation.ts'

/** 米制默认容差：1e-6 m = 1 μm，远小于建筑构件精度、又能躲开浮点噪声。 */
const DEFAULT_TOLERANCE = 1e-6

export function emptyArchDocument(): ArchDocument {
  return {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: DEFAULT_TOLERANCE,
    objects: [],
    counters: { point: 0, curve: 0, surface: 0 },
  }
}

/**
 * 用校验器做类型守卫。校验器只看结构，因此“无 error”与 `ArchDocument`
 * 的字段约束等价；这样就不需要在解析路径里写 `as ArchDocument`。
 */
export function isArchDocument(value: unknown): value is ArchDocument {
  return !hasGeoErrors(validateArchDocument(value))
}

export function parseArchDocument(
  value: unknown,
): { ok: true; document: ArchDocument } | { ok: false; issues: GeoIssue[] } {
  const issues = validateArchDocument(value)
  if (hasGeoErrors(issues)) return { ok: false, issues }
  if (!isArchDocument(value)) {
    // 理论上不可达；保留兜底是为了不在类型守卫失效时把坏数据放进来。
    return {
      ok: false,
      issues: [
        { code: 'geo-document-invalid', message: '文档结构不是 ArchDocument', severity: 'error' },
      ],
    }
  }
  return { ok: true, document: cloneArchDocument(value) }
}

function cloneStyle(style: GeoStyle): GeoStyle {
  const cloned: GeoStyle = {}
  // 逐字段复制：undefined 的可选字段不落键，避免空对象污染序列化结果。
  if (style.name !== undefined) cloned.name = style.name
  if (style.color !== undefined) cloned.color = style.color
  if (style.visible !== undefined) cloned.visible = style.visible
  if (style.locked !== undefined) cloned.locked = style.locked
  if (style.group !== undefined) cloned.group = style.group
  return cloned
}

function cloneObject(object: GeoObjectDef): GeoObjectDef {
  const style = object.style === undefined ? undefined : cloneStyle(object.style)
  switch (object.kind) {
    case 'point': {
      const point: Vec3 = [object.point[0], object.point[1], object.point[2]]
      return style === undefined
        ? { kind: 'point', id: object.id, point }
        : { kind: 'point', id: object.id, point, style }
    }
    case 'line':
      return style === undefined
        ? { kind: 'line', id: object.id, start: object.start, end: object.end }
        : { kind: 'line', id: object.id, start: object.start, end: object.end, style }
    case 'polyline':
      return style === undefined
        ? { kind: 'polyline', id: object.id, points: [...object.points], closed: object.closed }
        : {
            kind: 'polyline',
            id: object.id,
            points: [...object.points],
            closed: object.closed,
            style,
          }
    case 'circle': {
      const normal: Vec3 = [object.normal[0], object.normal[1], object.normal[2]]
      return style === undefined
        ? {
            kind: 'circle',
            id: object.id,
            center: object.center,
            normal,
            radius: object.radius,
          }
        : {
            kind: 'circle',
            id: object.id,
            center: object.center,
            normal,
            radius: object.radius,
            style,
          }
    }
    case 'arc':
      return style === undefined
        ? {
            kind: 'arc',
            id: object.id,
            start: object.start,
            through: object.through,
            end: object.end,
          }
        : {
            kind: 'arc',
            id: object.id,
            start: object.start,
            through: object.through,
            end: object.end,
            style,
          }
    case 'ellipse': {
      const normal: Vec3 = [object.normal[0], object.normal[1], object.normal[2]]
      return style === undefined
        ? {
            kind: 'ellipse',
            id: object.id,
            center: object.center,
            normal,
            majorRadius: object.majorRadius,
            minorRadius: object.minorRadius,
            rotation: object.rotation,
          }
        : {
            kind: 'ellipse',
            id: object.id,
            center: object.center,
            normal,
            majorRadius: object.majorRadius,
            minorRadius: object.minorRadius,
            rotation: object.rotation,
            style,
          }
    }
    case 'spline':
      return style === undefined
        ? {
            kind: 'spline',
            id: object.id,
            fitPoints: [...object.fitPoints],
            closed: object.closed,
          }
        : {
            kind: 'spline',
            id: object.id,
            fitPoints: [...object.fitPoints],
            closed: object.closed,
            style,
          }
    case 'planar-surface':
      return style === undefined
        ? { kind: 'planar-surface', id: object.id, origin: object.origin, u: object.u, v: object.v }
        : {
            kind: 'planar-surface',
            id: object.id,
            origin: object.origin,
            u: object.u,
            v: object.v,
            style,
          }
  }
}

/**
 * 深拷贝。存储层的历史快照也走这里：保留可选字段的“有无”语义，
 * 且不会像 JSON 往返那样把 `Infinity` / `NaN` 悄悄变成 `null`。
 */
export function cloneArchDocument(document: ArchDocument): ArchDocument {
  return {
    format: document.format,
    version: document.version,
    units: document.units,
    tolerance: document.tolerance,
    objects: document.objects.map(cloneObject),
    counters: {
      point: document.counters.point,
      curve: document.counters.curve,
      surface: document.counters.surface,
    },
  }
}

export function serializeArchDocument(document: ArchDocument): string {
  return JSON.stringify(document, null, 2)
}

export function documentStats(document: ArchDocument): {
  points: number
  curves: number
  surfaces: number
  objects: number
} {
  let points = 0
  let curves = 0
  let surfaces = 0
  for (const object of document.objects) {
    if (object.kind === 'point') points += 1
    else if (object.kind === 'planar-surface') surfaces += 1
    else curves += 1
  }
  return { points, curves, surfaces, objects: document.objects.length }
}
