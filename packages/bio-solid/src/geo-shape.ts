/**
 * 几何 shape 规格的解析与校验（纯函数，零依赖）。
 *
 * 存在的理由：worker 收到的是 `unknown`（跨 worker 边界），而 `GeoShapeSpec`
 * 的非法值分成两类——
 *
 *  1. **结构非法**：缺字段 / NaN / 点数不够 / 零长边 / 重复点；
 *  2. **几何非法**：face 的点不共面。
 *
 * 两类都必须在进 OCCT 之前判掉，并映射成 `solid-invalid-parameter`（HTTP 400）。
 * 交给 `BRepBuilderAPI_MakeFace` 去抛异常的问题：wasm 侧是 `Standard_Failure`
 * 或裸值，错误信息对用户不可操作，而且会让"参数错"被误判成 422。
 *
 * 按 AGENTS §3.3：本函数面对畸形输入只返回错误，**绝不抛异常**；`field`
 * 指向具体字段（例如 `spec.points[2]`），前端可以直接高亮。
 */

import { solidError } from './errors.ts'
import {
  crossVec3,
  dotVec3,
  isFiniteNumber,
  lengthVec3,
  normalizeVec3,
  subtractVec3,
} from './geometry.ts'
import type { GeoShapeSpec, SolidKernelError, Vec3 } from './types.ts'

/** `GeoShapeSpec.kind` 的取值（错误信息与解析共用）。 */
export const GEO_SHAPE_KINDS = ['vertex', 'edge', 'polyline', 'face'] as const

/** 解析结果：成功给出规范化后的 spec，失败给出契约错误。 */
export type GeoShapeSpecParseResult =
  | { readonly ok: true; readonly spec: GeoShapeSpec }
  | { readonly ok: false; readonly error: SolidKernelError }

type Parsed<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: SolidKernelError }

function invalid<T>(message: string, field: string): Parsed<T> {
  return { ok: false, error: solidError('solid-invalid-parameter', message, field) }
}

function parseVec3(value: unknown, field: string): Parsed<Vec3> {
  if (!Array.isArray(value) || value.length !== 3) {
    return invalid(`${field} 必须是 [x,y,z] 三个有限数`, field)
  }
  const x = value[0]
  const y = value[1]
  const z = value[2]
  if (!isFiniteNumber(x)) return invalid(`${field}[0] 必须是有限数`, `${field}[0]`)
  if (!isFiniteNumber(y)) return invalid(`${field}[1] 必须是有限数`, `${field}[1]`)
  if (!isFiniteNumber(z)) return invalid(`${field}[2] 必须是有限数`, `${field}[2]`)
  return { ok: true, value: [x, y, z] }
}

function parsePoints(value: unknown, field: string, minimum: number): Parsed<readonly Vec3[]> {
  if (!Array.isArray(value)) return invalid(`${field} 必须是点数组`, field)
  if (value.length < minimum) {
    return invalid(`${field} 至少需要 ${minimum} 个点（当前 ${value.length} 个）`, field)
  }
  const points: Vec3[] = []
  for (let index = 0; index < value.length; index += 1) {
    const parsed = parseVec3(value[index], `${field}[${index}]`)
    if (!parsed.ok) return parsed
    points.push(parsed.value)
  }
  return { ok: true, value: points }
}

function samePoint(a: Vec3, b: Vec3): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2]
}

/**
 * 找第二个出现的重复点。
 *
 * 0 长度线段在 OCCT 里可能建出退化边而不是立刻报错，随后网格化/线性属性
 * 才给出无意义数字（0 或 NaN）。在这里直接拒掉，错误能指到具体下标。
 */
function findDuplicate(points: readonly Vec3[]): number | null {
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index]
    if (point === undefined) continue
    for (let other = index + 1; other < points.length; other += 1) {
      const candidate = points[other]
      if (candidate !== undefined && samePoint(point, candidate)) return other
    }
  }
  return null
}

/** 共面性检查：返回错误或 `null`（合法）。 */
function planarError(points: readonly Vec3[]): SolidKernelError | null {
  const origin = points[0]
  const second = points[1]
  if (origin === undefined || second === undefined) {
    return solidError('solid-invalid-parameter', 'face 至少需要 3 个点', 'spec.points')
  }
  const firstEdge = subtractVec3(second, origin)
  let normal: Vec3 | null = null
  for (let index = 2; index < points.length; index += 1) {
    const point = points[index]
    if (point === undefined) continue
    normal = normalizeVec3(crossVec3(firstEdge, subtractVec3(point, origin)))
    if (normal !== null) break
  }
  if (normal === null) {
    return solidError(
      'solid-invalid-parameter',
      'face 的点共线，围不出有面积的多边形',
      'spec.points',
    )
  }
  // 坐标量级可能从毫米级构件到公里级场地，所以容差按坐标尺度取相对值；
  // 绝对值 1e-9 m 对 1e6 量级的坐标会把合法共面判成不共面。
  let scale = 1
  for (const point of points) {
    for (const component of point) {
      const magnitude = Math.abs(component)
      if (magnitude > scale) scale = magnitude
    }
  }
  const tolerance = 1e-9 * scale
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index]
    if (point === undefined) continue
    const offset = Math.abs(dotVec3(normal, subtractVec3(point, origin)))
    if (!Number.isFinite(offset) || offset > tolerance) {
      return solidError(
        'solid-invalid-parameter',
        `face 的点不共面（points[${index}] 偏离平面 ${offset} m，容差 ${tolerance} m）`,
        `spec.points[${index}]`,
      )
    }
  }
  return null
}

function fail(error: SolidKernelError): { readonly ok: false; readonly error: SolidKernelError } {
  return { ok: false, error }
}

/**
 * 解析并校验一个未知值。
 *
 * 返回的 spec 只含白名单字段（去掉多余字段），数字是有限数，点是不重复的
 * 副本；调用方可以直接送进 OCCT，不必再判一遍。
 */
export function parseGeoShapeSpec(value: unknown): GeoShapeSpecParseResult {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return fail(solidError('solid-invalid-parameter', 'shape spec 必须是对象且带 kind', 'spec'))
  }
  const record = value as Record<string, unknown>
  const kind = record.kind
  if (kind === 'vertex') {
    const point = parseVec3(record.point, 'spec.point')
    if (!point.ok) return fail(point.error)
    return { ok: true, spec: { kind: 'vertex', point: point.value } }
  }
  if (kind === 'edge') {
    const start = parseVec3(record.start, 'spec.start')
    if (!start.ok) return fail(start.error)
    const end = parseVec3(record.end, 'spec.end')
    if (!end.ok) return fail(end.error)
    if (lengthVec3(subtractVec3(end.value, start.value)) === 0) {
      return fail(
        solidError('solid-invalid-parameter', 'edge 的起点与终点不能重合（零长边）', 'spec.end'),
      )
    }
    return { ok: true, spec: { kind: 'edge', start: start.value, end: end.value } }
  }
  if (kind === 'polyline') {
    const closed = record.closed
    if (typeof closed !== 'boolean') {
      return fail(solidError('solid-invalid-parameter', 'polyline.closed 必须是布尔值', 'spec.closed'))
    }
    // M1a 只要求开放线 2 点；M1b 收紧闭合线：2 点闭合会退化成一条重复边。
    const points = parsePoints(record.points, 'spec.points', closed ? 3 : 2)
    if (!points.ok) return fail(points.error)
    const last = points.value[points.value.length - 1]
    const first = points.value[0]
    if (closed && first !== undefined && last !== undefined && samePoint(first, last)) {
      return fail(
        solidError(
          'solid-invalid-parameter',
          '闭合 polyline 不需要重复首点；内核会自动补闭合段',
          `spec.points[${points.value.length - 1}]`,
        ),
      )
    }
    const duplicate = findDuplicate(points.value)
    if (duplicate !== null) {
      return fail(
        solidError(
          'solid-invalid-parameter',
          `polyline 的点不能重复（points[${duplicate}] 与前面的点重合）`,
          `spec.points[${duplicate}]`,
        ),
      )
    }
    return { ok: true, spec: { kind: 'polyline', points: points.value, closed } }
  }
  if (kind === 'face') {
    const points = parsePoints(record.points, 'spec.points', 3)
    if (!points.ok) return fail(points.error)
    const first = points.value[0]
    const last = points.value[points.value.length - 1]
    if (first !== undefined && last !== undefined && samePoint(first, last)) {
      return fail(
        solidError(
          'solid-invalid-parameter',
          'face 不需要重复首点；多边形本来就按闭合处理',
          `spec.points[${points.value.length - 1}]`,
        ),
      )
    }
    const duplicate = findDuplicate(points.value)
    if (duplicate !== null) {
      return fail(
        solidError(
          'solid-invalid-parameter',
          `face 的点不能重复（points[${duplicate}] 与前面的点重合）`,
          `spec.points[${duplicate}]`,
        ),
      )
    }
    const error = planarError(points.value)
    if (error !== null) return fail(error)
    return { ok: true, spec: { kind: 'face', points: points.value } }
  }
  return fail(
    solidError(
      'solid-invalid-parameter',
      `未知的 shape kind：${String(kind)}（可选 ${GEO_SHAPE_KINDS.join(' / ')}）`,
      'spec.kind',
    ),
  )
}
