/**
 * 曲面规格的解析与校验（纯函数，零依赖）。
 *
 * 与 `geo-shape.ts` 同一口径：worker 收到的是 `unknown`，所有参数错误必须在
 * 进 OCCT 之前判掉并映射成 `solid-invalid-parameter`（HTTP 400），而不是让
 * `Standard_Failure` / embind `BindingError` 把"用户填错"变成 422 或 503。
 *
 * 校验矩阵（每条都带精确 `field`）：
 *
 * | 情况 | field |
 * |---|---|
 * | spec 不是对象 / kind 未知 | `spec` / `spec.kind` |
 * | 点不是 `[x,y,z]` 有限数 | `spec.points[i][j]` 等 |
 * | 多边形少于 3 点 | `spec.points` 等 |
 * | 重复首点（闭合多边形） | `spec.points[last]` 等 |
 * | 任意两点重合 / 全部共线（退化） | `spec.points[i]` 等 |
 * | planar 点不共面 | `spec.points[i]` |
 * | 拉伸向量为零 | `spec.vector` |
 * | 旋转轴方向为零 | `spec.axisDirection` |
 * | 旋转角不在 (0, 2π] | `spec.angle` |
 * | loft 截面少于 2 个 / 点数不一致 | `spec.sections` / `spec.sections[i]` |
 * | patch 边界不在 2..4 条 | `spec.boundaries` |
 * | 路径相邻点重合（零长段） | `spec.path[i]` |
 *
 * 刻意**不**做几何可行性判断（例如轮廓是否与旋转轴相交、patch 四条边界是否
 * 真的首尾相接）：这些交给 OCCT，失败时是 `solid-operation-failed`（422），
 * 而不是把"内核做不了"错报成"参数非法"。
 *
 * 按 AGENTS §3.3：面对畸形输入只返回错误，绝不抛异常。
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
import type {
  GeoSurfaceSpec,
  SolidKernelError,
  Vec3,
} from './types.ts'

/** `GeoSurfaceSpec.kind` 的取值（错误信息与解析共用）。 */
export const GEO_SURFACE_KINDS = [
  'planar',
  'extrude',
  'revolve',
  'loft',
  'sweep',
  'patch',
] as const

/** 解析结果：成功给出规范化后的 spec，失败给出契约错误。 */
export type GeoSurfaceSpecParseResult =
  | { readonly ok: true; readonly spec: GeoSurfaceSpec }
  | { readonly ok: false; readonly error: SolidKernelError }

type Parsed<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: SolidKernelError }

function invalid<T>(message: string, field: string): Parsed<T> {
  return { ok: false, error: solidError('solid-invalid-parameter', message, field) }
}

function fail(error: SolidKernelError): { readonly ok: false; readonly error: SolidKernelError } {
  return { ok: false, error }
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

/** 找第二个出现的重复点（非相邻也算：自交多边形在 OCCT 里会建出退化面）。 */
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

/**
 * 找轮廓的一个非零法线。
 *
 * 取第一个非零叉积即可：全部点共线时返回 `null`（退化成一条线，围不出面积）。
 * 注意这**不是**共面性判断，非平面折线也可能返回非零法线。
 */
function outlineNormal(points: readonly Vec3[]): Vec3 | null {
  const origin = points[0]
  if (origin === undefined) return null
  for (let index = 1; index < points.length; index += 1) {
    const second = points[index]
    if (second === undefined) continue
    const firstEdge = subtractVec3(second, origin)
    if (lengthVec3(firstEdge) === 0) continue
    for (let other = index + 1; other < points.length; other += 1) {
      const third = points[other]
      if (third === undefined) continue
      const normal = normalizeVec3(crossVec3(firstEdge, subtractVec3(third, origin)))
      if (normal !== null) return normal
    }
  }
  return null
}

/** 共面性检查（仅 planar 用）。返回错误或 `null`。 */
function planarError(points: readonly Vec3[], field: string): SolidKernelError | null {
  const normal = outlineNormal(points)
  if (normal === null) {
    return solidError(
      'solid-invalid-parameter',
      'planar 的点共线，围不出有面积的多边形',
      field,
    )
  }
  const origin = points[0]
  if (origin === undefined) {
    return solidError('solid-invalid-parameter', 'planar 至少需要 3 个点', field)
  }
  // 容差按坐标尺度取相对值：毫米级构件到公里级场地都要能用同一套判断。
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
        `planar 的点不共面（points[${index}] 偏离平面 ${offset} m，容差 ${tolerance} m）`,
        `${field}[${index}]`,
      )
    }
  }
  return null
}

/**
 * 闭合多边形校验：≥3 点、不重复首点、无重合点、不退化（共线）。
 *
 * `planar` 额外查共面；其它 kind 的轮廓只要求"围得出面积"，因为旋转/扫掠
 * 的轮廓即使轻微非平面，OCCT 也能先按平面面近似或直接建 wire。
 */
function parsePolygon(
  value: unknown,
  field: string,
  options: { readonly coplanar: boolean } = { coplanar: false },
): Parsed<readonly Vec3[]> {
  const points = parsePoints(value, field, 3)
  if (!points.ok) return points
  const last = points.value[points.value.length - 1]
  const first = points.value[0]
  if (first !== undefined && last !== undefined && samePoint(first, last)) {
    return invalid(
      `闭合多边形不需要重复首点；内核会自动补闭合段`,
      `${field}[${points.value.length - 1}]`,
    )
  }
  const duplicate = findDuplicate(points.value)
  if (duplicate !== null) {
    return invalid(
      `多边形的点不能重复（${field}[${duplicate}] 与前面的点重合）`,
      `${field}[${duplicate}]`,
    )
  }
  if (outlineNormal(points.value) === null) {
    return invalid('多边形的点共线，围不出有面积的多边形', field)
  }
  if (options.coplanar) {
    const error = planarError(points.value, field)
    if (error !== null) return fail(error)
  }
  return { ok: true, value: points.value }
}

/** 路径折线：≥2 点、相邻点不重合（零长段会让扫掠失败）。 */
function parsePath(value: unknown, field: string): Parsed<readonly Vec3[]> {
  const points = parsePoints(value, field, 2)
  if (!points.ok) return points
  for (let index = 1; index < points.value.length; index += 1) {
    const previous = points.value[index - 1]
    const current = points.value[index]
    if (previous !== undefined && current !== undefined && samePoint(previous, current)) {
      return invalid(
        `路径相邻点不能重合（${field}[${index}] 与前一点相同，会得到零长段）`,
        `${field}[${index}]`,
      )
    }
  }
  return { ok: true, value: points.value }
}

/** 旋转角：有限且落在 (0, 2π]。 */
function parseAngle(value: unknown): Parsed<number> {
  if (!isFiniteNumber(value)) {
    return invalid('angle 必须是有限数（弧度）', 'spec.angle')
  }
  const twoPi = 2 * Math.PI
  if (value <= 0 || value > twoPi) {
    return invalid(
      `angle 必须在 (0, 2π] 内（当前 ${value} rad；360° = ${twoPi}）`,
      'spec.angle',
    )
  }
  return { ok: true, value }
}

/**
 * 解析并校验一个未知值。
 *
 * 返回的 spec 只含白名单字段，点是不重复的副本；调用方可以直接送进 OCCT。
 */
export function parseGeoSurfaceSpec(value: unknown): GeoSurfaceSpecParseResult {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return fail(solidError('solid-invalid-parameter', 'surface spec 必须是对象且带 kind', 'spec'))
  }
  const record = value as Record<string, unknown>
  const kind = record.kind
  if (kind === 'planar') {
    const points = parsePolygon(record.points, 'spec.points', { coplanar: true })
    if (!points.ok) return fail(points.error)
    return { ok: true, spec: { kind: 'planar', points: points.value } }
  }
  if (kind === 'extrude') {
    const profile = parsePolygon(record.profile, 'spec.profile')
    if (!profile.ok) return fail(profile.error)
    const vector = parseVec3(record.vector, 'spec.vector')
    if (!vector.ok) return fail(vector.error)
    if (lengthVec3(vector.value) === 0) {
      return fail(
        solidError('solid-invalid-parameter', 'extrude.vector 不能是零向量', 'spec.vector'),
      )
    }
    return { ok: true, spec: { kind: 'extrude', profile: profile.value, vector: vector.value } }
  }
  if (kind === 'revolve') {
    const profile = parsePolygon(record.profile, 'spec.profile')
    if (!profile.ok) return fail(profile.error)
    const axisOrigin = parseVec3(record.axisOrigin, 'spec.axisOrigin')
    if (!axisOrigin.ok) return fail(axisOrigin.error)
    const axisDirection = parseVec3(record.axisDirection, 'spec.axisDirection')
    if (!axisDirection.ok) return fail(axisDirection.error)
    if (normalizeVec3(axisDirection.value) === null) {
      return fail(
        solidError(
          'solid-invalid-parameter',
          'revolve.axisDirection 不能是零向量',
          'spec.axisDirection',
        ),
      )
    }
    const angle = parseAngle(record.angle)
    if (!angle.ok) return fail(angle.error)
    return {
      ok: true,
      spec: {
        kind: 'revolve',
        profile: profile.value,
        axisOrigin: axisOrigin.value,
        axisDirection: axisDirection.value,
        angle: angle.value,
      },
    }
  }
  if (kind === 'loft') {
    const sectionsRaw = record.sections
    if (!Array.isArray(sectionsRaw)) {
      return fail(solidError('solid-invalid-parameter', 'loft.sections 必须是截面数组', 'spec.sections'))
    }
    if (sectionsRaw.length < 2) {
      return fail(
        solidError(
          'solid-invalid-parameter',
          `loft 至少需要 2 个截面（当前 ${sectionsRaw.length} 个）`,
          'spec.sections',
        ),
      )
    }
    const sections: Vec3[][] = []
    for (let index = 0; index < sectionsRaw.length; index += 1) {
      const section = parsePolygon(sectionsRaw[index], `spec.sections[${index}]`)
      if (!section.ok) return fail(section.error)
      sections.push([...section.value])
    }
    const expected = sections[0]?.length ?? 0
    for (let index = 1; index < sections.length; index += 1) {
      const section = sections[index]
      if (section === undefined) continue
      if (section.length !== expected) {
        return fail(
          solidError(
            'solid-invalid-parameter',
            `loft 各截面点数必须一致（第 0 个截面 ${expected} 点，` +
              `第 ${index} 个截面 ${section.length} 点）`,
            `spec.sections[${index}]`,
          ),
        )
      }
    }
    return { ok: true, spec: { kind: 'loft', sections } }
  }
  if (kind === 'sweep') {
    const profile = parsePolygon(record.profile, 'spec.profile')
    if (!profile.ok) return fail(profile.error)
    const path = parsePath(record.path, 'spec.path')
    if (!path.ok) return fail(path.error)
    return { ok: true, spec: { kind: 'sweep', profile: profile.value, path: path.value } }
  }
  if (kind === 'patch') {
    const boundariesRaw = record.boundaries
    if (!Array.isArray(boundariesRaw)) {
      return fail(
        solidError('solid-invalid-parameter', 'patch.boundaries 必须是边界折线数组', 'spec.boundaries'),
      )
    }
    if (boundariesRaw.length < 2 || boundariesRaw.length > 4) {
      return fail(
        solidError(
          'solid-invalid-parameter',
          `patch 需要 2–4 条边界折线（当前 ${boundariesRaw.length} 条）；2 条建直纹面，3–4 条建填充面`,
          'spec.boundaries',
        ),
      )
    }
    const boundaries: Vec3[][] = []
    for (let index = 0; index < boundariesRaw.length; index += 1) {
      const field = `spec.boundaries[${index}]`
      const boundary = parsePoints(boundariesRaw[index], field, 2)
      if (!boundary.ok) return fail(boundary.error)
      const first = boundary.value[0]
      const last = boundary.value[boundary.value.length - 1]
      if (first !== undefined && last !== undefined && samePoint(first, last)) {
        return fail(
          solidError(
            'solid-invalid-parameter',
            `patch 的单条边界折线不能自身闭合（${field} 首尾点相同）`,
            field,
          ),
        )
      }
      for (let point = 1; point < boundary.value.length; point += 1) {
        const previous = boundary.value[point - 1]
        const current = boundary.value[point]
        if (previous !== undefined && current !== undefined && samePoint(previous, current)) {
          return fail(
            solidError(
              'solid-invalid-parameter',
              `边界折线相邻点不能重合（${field}[${point}] 与前一点相同）`,
              `${field}[${point}]`,
            ),
          )
        }
      }
      boundaries.push([...boundary.value])
    }
    return { ok: true, spec: { kind: 'patch', boundaries } }
  }
  return fail(
    solidError(
      'solid-invalid-parameter',
      `未知的 surface kind：${String(kind)}（可选 ${GEO_SURFACE_KINDS.join(' / ')}）`,
      'spec.kind',
    ),
  )
}
