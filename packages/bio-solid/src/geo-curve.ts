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
export const GEO_CURVE_KINDS = ['circle', 'arc', 'ellipse', 'spline'] as const

/**
 * 拟合点上限。
 *
 * `GeomAPI_PointsToBSpline` 的时间/内存随点数增长，而拟合点不是控制点：
 * 上千个点既超出 UI 能拾取的量级，也会让一次请求把单线程 worker 卡住。
 * 超限直接报 400，而不是让用户等到超时（超时会杀 worker）。
 */
export const SPLINE_MAX_FIT_POINTS = 1024

/** 解析结果：成功给出规范化后的 spec，失败给出契约错误。 */
export type GeoCurveSpecParseResult =
  | { readonly ok: true; readonly spec: GeoCurveSpec }
  | { readonly ok: false; readonly error: SolidKernelError }

/** 单个标量/列表参数的解析结果（分割点、修剪区间、偏移距离共用）。 */
export type GeoCurveParametersParseResult<T> =
  | { readonly ok: true; readonly value: T }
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

  if (kind === 'spline') {
    const closed = record.closed
    if (typeof closed !== 'boolean') {
      return fail(
        solidError(
          'solid-invalid-parameter',
          'closed 必须是布尔值（开放样条写 false）',
          'spec.closed',
        ),
      )
    }
    const rawFitPoints = record.fitPoints
    if (!Array.isArray(rawFitPoints)) {
      return fail(
        solidError(
          'solid-invalid-parameter',
          'fitPoints 必须是 [x,y,z] 数组（按顺序，不含重复首点）',
          'spec.fitPoints',
        ),
      )
    }
    const minimum = closed ? 3 : 2
    if (rawFitPoints.length < minimum) {
      return fail(
        solidError(
          'solid-invalid-parameter',
          `${closed ? '闭合' : '开放'}样条至少需要 ${minimum} 个拟合点（当前 ${rawFitPoints.length}）`,
          'spec.fitPoints',
        ),
      )
    }
    if (rawFitPoints.length > SPLINE_MAX_FIT_POINTS) {
      return fail(
        solidError(
          'solid-invalid-parameter',
          `拟合点最多 ${SPLINE_MAX_FIT_POINTS} 个（当前 ${rawFitPoints.length}）；` +
            '再多的点会显著拖慢单线程内核，请先在客户端抽稀。',
          'spec.fitPoints',
        ),
      )
    }
    const fitPoints: Vec3[] = []
    for (let index = 0; index < rawFitPoints.length; index += 1) {
      const point = parseVec3(rawFitPoints[index], `spec.fitPoints[${index}]`)
      if (!point.ok) return fail(point.error)
      fitPoints.push(point.value)
    }
    // 相邻重合点会让 OCCT 的逼近矩阵退化（与三点弧"三点互不重合"同一判据）。
    for (let index = 1; index < fitPoints.length; index += 1) {
      const previous = fitPoints[index - 1]
      const current = fitPoints[index]
      if (previous !== undefined && current !== undefined && samePoint(previous, current)) {
        return fail(
          solidError(
            'solid-invalid-parameter',
            `fitPoints[${index}] 与上一点重合；重合点会让样条逼近退化`,
            `spec.fitPoints[${index}]`,
          ),
        )
      }
    }
    // 闭合样条由内核在末尾补一次首点；调用方重复给首点等于"多绕一圈"。
    if (closed) {
      const first = fitPoints[0]
      const last = fitPoints[fitPoints.length - 1]
      if (first !== undefined && last !== undefined && samePoint(first, last)) {
        return fail(
          solidError(
            'solid-invalid-parameter',
            '闭合样条的 fitPoints 不要重复首点（内核会自己闭合）',
            `spec.fitPoints[${fitPoints.length - 1}]`,
          ),
        )
      }
    }
    return { ok: true, spec: { kind: 'spline', fitPoints, closed } }
  }

  return fail(
    solidError(
      'solid-invalid-parameter',
      `未知的 curve kind：${String(kind)}（可选 ${GEO_CURVE_KINDS.join(' / ')}）`,
      'spec.kind',
    ),
  )
}

/** 归一化参数：有限数且落在闭区间 `[0,1]`。 */
function parseUnitParameter(value: unknown, field: string): Parsed<number> {
  if (!isFiniteNumber(value)) return invalid(`${field} 必须是有限数`, field)
  if (value < 0 || value > 1) {
    return invalid(`${field} 必须落在 [0,1]（归一化参数，当前 ${value}）`, field)
  }
  return { ok: true, value }
}

/**
 * 解析 `splitGeoCurve` 的内部分割点。
 *
 * 规则：非空、每项落在 `(0,1)`、**严格升序**。升序不是风格问题——段是按
 * 相邻两个分割点构造的，乱序会让后面构造出 `U1 > U2` 的空段或方向翻转的段。
 */
export function parseGeoCurveSplitParameters(
  value: unknown,
): GeoCurveParametersParseResult<readonly number[]> {
  if (!Array.isArray(value)) {
    return fail(
      solidError(
        'solid-invalid-parameter',
        'parameters 必须是归一化分割点数组（至少 1 个）',
        'parameters',
      ),
    )
  }
  if (value.length === 0) {
    return fail(
      solidError(
        'solid-invalid-parameter',
        'parameters 至少要有 1 个内部分割点（切 2 段）；要取整条曲线请直接使用源 curveId',
        'parameters',
      ),
    )
  }
  const parameters: number[] = []
  let previous = 0
  for (let index = 0; index < value.length; index += 1) {
    const parsed = parseUnitParameter(value[index], `parameters[${index}]`)
    if (!parsed.ok) return fail(parsed.error)
    if (!(parsed.value > 0 && parsed.value < 1)) {
      return fail(
        solidError(
          'solid-invalid-parameter',
          `parameters[${index}] 必须是 (0,1) 的内部点（0 与 1 是曲线端点）`,
          `parameters[${index}]`,
        ),
      )
    }
    if (!(parsed.value > previous)) {
      return fail(
        solidError(
          'solid-invalid-parameter',
          `parameters 必须严格升序：parameters[${index}]=${parsed.value} 不大于前一项 ${previous}`,
          `parameters[${index}]`,
        ),
      )
    }
    previous = parsed.value
    parameters.push(parsed.value)
  }
  return { ok: true, value: parameters }
}

/**
 * 解析 `trimGeoCurve` 的归一化区间。
 *
 * 允许 `start = 0` / `end = 1`（整段或贴端点的段），但必须 `start < end`。
 */
export function parseGeoCurveTrimRange(
  start: unknown,
  end: unknown,
): GeoCurveParametersParseResult<{ readonly start: number; readonly end: number }> {
  const from = parseUnitParameter(start, 'start')
  if (!from.ok) return fail(from.error)
  const to = parseUnitParameter(end, 'end')
  if (!to.ok) return fail(to.error)
  if (!(to.value > from.value)) {
    return fail(
      solidError(
        'solid-invalid-parameter',
        `end 必须大于 start（当前 start=${from.value}, end=${to.value}）`,
        'end',
      ),
    )
  }
  return { ok: true, value: { start: from.value, end: to.value } }
}

/**
 * 解析 `offsetGeoCurve` 的偏移距离。
 *
 * 0 被拒：零偏移在几何上就是源曲线，静默返回一份新 id 会让调用方以为
 * 偏移生效了（尤其是 UI 把 0 当成"没填"时）。
 */
export function parseGeoCurveOffsetDistance(
  value: unknown,
): GeoCurveParametersParseResult<number> {
  if (!isFiniteNumber(value)) {
    return fail(solidError('solid-invalid-parameter', 'distance 必须是有限数（米）', 'distance'))
  }
  if (value === 0) {
    return fail(
      solidError(
        'solid-invalid-parameter',
        'distance 不能为 0（零偏移就是源曲线）；请给非零距离或直接用源 curveId',
        'distance',
      ),
    )
  }
  return { ok: true, value }
}
