/**
 * 几何曲线规格的解析与校验（纯函数，零依赖）。
 *
 * 与 `parseGeoShapeSpec` 同一口径：worker 收到的是跨线程的 `unknown`，
 * 结构非法（缺字段 / NaN / 零法向 / 非正半径 / 三点共线）必须在进 OCCT 之前
 * 判掉，映射成 `solid-invalid-parameter`（HTTP 400）并带上 `field`。
 *
 * 交给 OCCT 去抛 `Standard_Failure` 的问题：错误信息对用户不可操作，且会让
 * "参数错"被误判成 422。本函数面对畸形输入只返回错误，**绝不抛异常**。
 */

import { solidError } from './errors.ts'
import {
  crossVec3,
  isFiniteNumber,
  lengthVec3,
  normalizeVec3,
  subtractVec3,
} from './geometry.ts'
import type { GeoCurveSpec, SolidKernelError, Vec3 } from './types.ts'

/** `GeoCurveSpec.kind` 的取值（错误信息与解析共用）。 */
export const GEO_CURVE_KINDS = ['circle', 'arc', 'ellipse'] as const

/** 解析结果：成功给出规范化后的 spec，失败给出契约错误。 */
export type GeoCurveSpecParseResult =
  | { readonly ok: true; readonly spec: GeoCurveSpec }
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

/** 非零向量；零向量在 OCCT 里会变成无方向轴，必须在这里拒掉。 */
function parseNormal(value: unknown, field: string): Parsed<Vec3> {
  const parsed = parseVec3(value, field)
  if (!parsed.ok) return parsed
  if (normalizeVec3(parsed.value) === null) {
    return invalid(`${field} 不能是零向量（法向决定曲线所在平面）`, field)
  }
  return parsed
}

function parsePositive(value: unknown, field: string, what: string): Parsed<number> {
  if (!isFiniteNumber(value)) return invalid(`${field} 必须是有限数`, field)
  if (value <= 0) return invalid(`${what}必须大于 0（当前 ${value}）`, field)
  return { ok: true, value }
}

function samePoint(a: Vec3, b: Vec3): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2]
}

/**
 * 三点弧的几何合法性：三点互不重合，且不共线。
 *
 * 判共线用**相对**判据 `|u × v| <= 1e-9·|u|·|v|`（即夹角正弦 <= 1e-9），
 * 这样毫米级构件和公里级场地用同一个阈值，不会被坐标量级影响。
 */
function arcPointsError(start: Vec3, through: Vec3, end: Vec3): SolidKernelError | null {
  if (samePoint(start, through) || samePoint(through, end) || samePoint(start, end)) {
    return solidError(
      'solid-invalid-parameter',
      '三点弧的三个点必须互不重合（重合点围不出圆弧）',
      'spec.through',
    )
  }
  const firstEdge = subtractVec3(through, start)
  const secondEdge = subtractVec3(end, start)
  const crossLength = lengthVec3(crossVec3(firstEdge, secondEdge))
  const scale = lengthVec3(firstEdge) * lengthVec3(secondEdge)
  if (!Number.isFinite(crossLength) || crossLength <= 1e-9 * scale) {
    return solidError(
      'solid-invalid-parameter',
      '三点弧的三个点共线，围不出圆弧',
      'spec.through',
    )
  }
  return null
}

function fail(error: SolidKernelError): { readonly ok: false; readonly error: SolidKernelError } {
  return { ok: false, error }
}

/**
 * 解析并校验一个未知值。
 *
 * 返回的 spec 只含白名单字段（去掉多余字段），数字是有限数，`normal` 已归一化
 * ——worker 可以直接送进 OCCT，不必再判一遍。
 */
export function parseGeoCurveSpec(value: unknown): GeoCurveSpecParseResult {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return fail(
      solidError('solid-invalid-parameter', 'curve spec 必须是对象且带 kind', 'spec'),
    )
  }
  const record = value as Record<string, unknown>
  const kind = record.kind

  if (kind === 'circle') {
    const center = parseVec3(record.center, 'spec.center')
    if (!center.ok) return fail(center.error)
    const normal = parseNormal(record.normal, 'spec.normal')
    if (!normal.ok) return fail(normal.error)
    const radius = parsePositive(record.radius, 'spec.radius', '圆半径')
    if (!radius.ok) return fail(radius.error)
    // parseNormal 已保证非零，这里只是让类型收窄。
    const normalized = normalizeVec3(normal.value)
    if (normalized === null) {
      return fail(solidError('solid-invalid-parameter', 'spec.normal 不能是零向量', 'spec.normal'))
    }
    return {
      ok: true,
      spec: { kind: 'circle', center: center.value, normal: normalized, radius: radius.value },
    }
  }

  if (kind === 'arc') {
    const start = parseVec3(record.start, 'spec.start')
    if (!start.ok) return fail(start.error)
    const through = parseVec3(record.through, 'spec.through')
    if (!through.ok) return fail(through.error)
    const end = parseVec3(record.end, 'spec.end')
    if (!end.ok) return fail(end.error)
    const geometryError = arcPointsError(start.value, through.value, end.value)
    if (geometryError !== null) return fail(geometryError)
    return {
      ok: true,
      spec: { kind: 'arc', start: start.value, through: through.value, end: end.value },
    }
  }

  if (kind === 'ellipse') {
    const center = parseVec3(record.center, 'spec.center')
    if (!center.ok) return fail(center.error)
    const normal = parseNormal(record.normal, 'spec.normal')
    if (!normal.ok) return fail(normal.error)
    const majorRadius = parsePositive(record.majorRadius, 'spec.majorRadius', '长半轴')
    if (!majorRadius.ok) return fail(majorRadius.error)
    const minorRadius = parsePositive(record.minorRadius, 'spec.minorRadius', '短半轴')
    if (!minorRadius.ok) return fail(minorRadius.error)
    if (majorRadius.value < minorRadius.value) {
      return fail(
        solidError(
          'solid-invalid-parameter',
          `长半轴 ${majorRadius.value} 不能小于短半轴 ${minorRadius.value}（OCCT 的 gp_Elips 要求 MajorRadius ≥ MinorRadius）`,
          'spec.majorRadius',
        ),
      )
    }
    if (!isFiniteNumber(record.rotation)) {
      return fail(
        solidError('solid-invalid-parameter', 'rotation 必须是有限数（弧度）', 'spec.rotation'),
      )
    }
    // parseNormal 已保证非零，这里只是让类型收窄。
    const normalized = normalizeVec3(normal.value)
    if (normalized === null) {
      return fail(solidError('solid-invalid-parameter', 'spec.normal 不能是零向量', 'spec.normal'))
    }
    return {
      ok: true,
      spec: {
        kind: 'ellipse',
        center: center.value,
        normal: normalized,
        majorRadius: majorRadius.value,
        minorRadius: minorRadius.value,
        rotation: record.rotation,
      },
    }
  }

  return fail(
    solidError(
      'solid-invalid-parameter',
      `未知的 curve kind：${String(kind)}（可选 ${GEO_CURVE_KINDS.join(' / ')}）`,
      'spec.kind',
    ),
  )
}
