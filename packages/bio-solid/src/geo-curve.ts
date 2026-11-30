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
import type {
  GeoCurveDivideRequest,
  GeoCurvePoleEdit,
  GeoCurveSpec,
  GeoCurveWeightEdit,
  GeoNurbsCurveSpec,
  SolidKernelError,
  Vec3,
} from './types.ts'

/**
 * `GeoCurveSpec.kind` 的取值（错误信息与解析共用）。
 *
 * **不含 `nurbs`**：NURBS 不是 `GeoCurveSpec` 的一个分支，而是独立的
 * `createGeoNurbsCurve(GeoNurbsCurveSpec)`；把它塞进这个列表会让
 * `parseGeoCurveSpec` 的错误提示引导调用方用错接口。
 */
export const GEO_CURVE_KINDS = ['circle', 'arc', 'ellipse', 'spline'] as const

/**
 * 拟合点上限。
 *
 * `GeomAPI_PointsToBSpline` 的时间/内存随点数增长，而拟合点不是控制点：
 * 上千个点既超出 UI 能拾取的量级，也会让一次请求把单线程 worker 卡住。
 * 超限直接报 400，而不是让用户等到超时（超时会杀 worker）。
 */
export const SPLINE_MAX_FIT_POINTS = 1024

/**
 * NURBS 曲线的最大次数。
 *
 * 这是 OCCT `Geom_BSplineCurve::MaxDegree()` 的值（25），超过它构造器会抛
 * `Standard_ConstructionError`。提前判掉，避免把"次数太大"报成 422 的
 * 内核失败，用户也看不出是哪个字段错了。
 */
export const NURBS_MAX_DEGREE = 25

/** 解析结果：成功给出规范化后的 spec，失败给出契约错误。 */
export type GeoCurveSpecParseResult =
  | { readonly ok: true; readonly spec: GeoCurveSpec }
  | { readonly ok: false; readonly error: SolidKernelError }

/** 单个标量/列表参数的解析结果（分割点、修剪区间、偏移距离共用）。 */
export type GeoCurveParametersParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: SolidKernelError }

/** NURBS spec 的解析结果（与 {@link GeoCurveSpecParseResult} 分开：spec 类型不同）。 */
export type GeoNurbsCurveSpecParseResult =
  | { readonly ok: true; readonly spec: GeoNurbsCurveSpec }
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

/** 等分请求的上限（段数/点数）：防止一次创建十万个点把界面拖垮。 */
export const GEO_CURVE_DIVIDE_MAX_SEGMENTS = 10000

/** 等分解析结果（与其它曲线参数解析同口径：失败是值，不抛异常）。 */
export type GeoCurveDivideParseResult =
  | { readonly ok: true; readonly request: GeoCurveDivideRequest }
  | { readonly ok: false; readonly error: SolidKernelError }

/**
 * 解析 `divideGeoCurve` 的请求：`{segments}` 与 `{distance}` **恰好一个**。
 *
 * 两套等分语义不能同时生效：同时给会让调用方以为“既按段又按距”都生效。
 * 段数必须是 ≥2 的整数（1 段=整条曲线，Rhino 也拒绝）；间距必须是有限正数。
 */
export function parseGeoCurveDivideRequest(value: unknown): GeoCurveDivideParseResult {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return fail(
      solidError(
        'solid-invalid-parameter',
        '等分请求必须是对象 {segments} 或 {distance}',
        'request',
      ),
    )
  }
  const record = value as Record<string, unknown>
  const hasSegments = record['segments'] !== undefined
  const hasDistance = record['distance'] !== undefined
  if (hasSegments === hasDistance) {
    return fail(
      solidError(
        'solid-invalid-parameter',
        'segments 与 distance 必须且只能给一个（定数等分或定距等分）',
        hasSegments ? 'distance' : 'segments',
      ),
    )
  }
  if (hasSegments) {
    const segments = record['segments']
    if (!isFiniteNumber(segments) || !Number.isInteger(segments)) {
      return fail(
        solidError(
          'solid-invalid-parameter',
          `segments 必须是整数（段数，当前 ${String(segments)}）`,
          'segments',
        ),
      )
    }
    if (segments < 2) {
      return fail(
        solidError(
          'solid-invalid-parameter',
          `segments 至少为 2（当前 ${segments}）；1 段就是整条曲线，不需要等分`,
          'segments',
        ),
      )
    }
    if (segments > GEO_CURVE_DIVIDE_MAX_SEGMENTS) {
      return fail(
        solidError(
          'solid-invalid-parameter',
          `segments 最多 ${GEO_CURVE_DIVIDE_MAX_SEGMENTS}（当前 ${segments}）`,
          'segments',
        ),
      )
    }
    return { ok: true, request: { segments } }
  }
  const distance = record['distance']
  if (!isFiniteNumber(distance)) {
    return fail(
      solidError('solid-invalid-parameter', 'distance 必须是有限数（米）', 'distance'),
    )
  }
  if (!(distance > 0)) {
    return fail(
      solidError(
        'solid-invalid-parameter',
        `distance 必须大于 0（当前 ${String(distance)}）`,
        'distance',
      ),
    )
  }
  return { ok: true, request: { distance } }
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

/* ─────────────── 真 NURBS 控制点曲线（阶段 B） ─────────────── */

/** 整数下限校验（指数、重数、极点下标共用）。 */
function parseIntegerAtLeast(
  value: unknown,
  field: string,
  minimum: number,
  what: string,
): Parsed<number> {
  if (!isFiniteNumber(value) || !Number.isInteger(value)) {
    return invalid(`${field} 必须是整数（${what}，当前 ${String(value)}）`, field)
  }
  if (value < minimum) {
    return invalid(`${field} 至少为 ${minimum}（${what}，当前 ${value}）`, field)
  }
  return { ok: true, value }
}

/** 有限数数组（knots 用；顺序性由调用方按曲线类型判）。 */
function parseFiniteArray(value: unknown, field: string, minimumLength: number): Parsed<number[]> {
  if (!Array.isArray(value)) {
    return invalid(`${field} 必须是有限数数组`, field)
  }
  if (value.length < minimumLength) {
    return invalid(`${field} 至少需要 ${minimumLength} 项（当前 ${value.length}）`, field)
  }
  const numbers: number[] = []
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index]
    if (!isFiniteNumber(item)) {
      return invalid(`${field}[${index}] 必须是有限数`, `${field}[${index}]`)
    }
    numbers.push(item)
  }
  return { ok: true, value: numbers }
}

/**
 * 解析并校验 {@link GeoNurbsCurveSpec}。
 *
 * 结构/数值问题全部在这里判成 `solid-invalid-parameter`（HTTP 400），不交给
 * OCCT 抛裸异常：OCCT 的构造错误只有一句 `Geom_BSplineCurve`，指不出是
 * degree、poles 还是 mults 错了。与 `parseGeoCurveSpec` 一样，本函数面对
 * 畸形输入只返回错误，**绝不抛异常**。
 */
export function parseGeoNurbsCurveSpec(value: unknown): GeoNurbsCurveSpecParseResult {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return fail(
      solidError(
        'solid-invalid-parameter',
        'NURBS curve spec 必须是对象（degree/poles/knots/multiplicities/periodic）',
        'spec',
      ),
    )
  }
  const record = value as Record<string, unknown>

  const degree = parseIntegerAtLeast(record.degree, 'spec.degree', 1, '曲线次数')
  if (!degree.ok) return fail(degree.error)
  if (degree.value > NURBS_MAX_DEGREE) {
    return fail(
      solidError(
        'solid-invalid-parameter',
        `spec.degree 不能超过 ${NURBS_MAX_DEGREE}（OCCT 的 MaxDegree，当前 ${degree.value}）`,
        'spec.degree',
      ),
    )
  }

  if (!Array.isArray(record.poles)) {
    return fail(
      solidError('solid-invalid-parameter', 'spec.poles 必须是 [x,y,z] 数组', 'spec.poles'),
    )
  }
  if (record.poles.length < degree.value + 1) {
    return fail(
      solidError(
        'solid-invalid-parameter',
        `spec.poles 至少要有 degree + 1 = ${degree.value + 1} 个控制点（当前 ${record.poles.length}）`,
        'spec.poles',
      ),
    )
  }
  const poles: Vec3[] = []
  for (let index = 0; index < record.poles.length; index += 1) {
    const point = parseVec3(record.poles[index], `spec.poles[${index}]`)
    if (!point.ok) return fail(point.error)
    poles.push(point.value)
  }

  const periodic = record.periodic
  if (typeof periodic !== 'boolean') {
    return fail(
      solidError(
        'solid-invalid-parameter',
        'spec.periodic 必须是布尔值（周期曲线写 true；不能猜）',
        'spec.periodic',
      ),
    )
  }

  const knots = parseFiniteArray(record.knots, 'spec.knots', 2)
  if (!knots.ok) return fail(knots.error)
  for (let index = 1; index < knots.value.length; index += 1) {
    const previous = knots.value[index - 1]
    const current = knots.value[index]
    if (previous !== undefined && current !== undefined && !(current > previous)) {
      return fail(
        solidError(
          'solid-invalid-parameter',
          `spec.knots 必须严格升序：knots[${index}]=${current} 不大于 knots[${index - 1}]=${previous}`,
          `spec.knots[${index}]`,
        ),
      )
    }
  }

  if (!Array.isArray(record.multiplicities)) {
    return fail(
      solidError(
        'solid-invalid-parameter',
        'spec.multiplicities 必须是整数数组（与 knots 等长）',
        'spec.multiplicities',
      ),
    )
  }
  if (record.multiplicities.length !== knots.value.length) {
    return fail(
      solidError(
        'solid-invalid-parameter',
        `spec.multiplicities 必须与 spec.knots 等长（knots ${knots.value.length}，` +
          `mults ${record.multiplicities.length}）`,
        'spec.multiplicities',
      ),
    )
  }
  const multiplicities: number[] = []
  for (let index = 0; index < record.multiplicities.length; index += 1) {
    const multiplicity = parseIntegerAtLeast(
      record.multiplicities[index],
      `spec.multiplicities[${index}]`,
      1,
      '节点重数',
    )
    if (!multiplicity.ok) return fail(multiplicity.error)
    multiplicities.push(multiplicity.value)
  }

  // 重数上限按 OCCT 的 BSplCLib::NbPoles 口径：
  // - 周期：首尾必须相等且都 <= degree（内部也 <= degree）；
  // - 非周期：首尾 <= degree+1，内部 <= degree。内部给 degree+1 时
  //   OCCT 直接判 NbPoles=0，会抛裸异常，这里先报 400。
  const lastIndex = multiplicities.length - 1
  for (let index = 0; index < multiplicities.length; index += 1) {
    const multiplicity = multiplicities[index]
    if (multiplicity === undefined) continue
    const isEnd = index === 0 || index === lastIndex
    const limit = !periodic && isEnd ? degree.value + 1 : degree.value
    if (multiplicity > limit) {
      return fail(
        solidError(
          'solid-invalid-parameter',
          `spec.multiplicities[${index}] = ${multiplicity} 超过上限 ${limit}（` +
            `${isEnd ? '首尾' : '内部'}节点重数${periodic ? '不得超过 degree' : isEnd ? '不得超过 degree + 1' : '不得超过 degree'}）`,
          `spec.multiplicities[${index}]`,
        ),
      )
    }
  }

  let totalMultiplicity = 0
  for (const multiplicity of multiplicities) totalMultiplicity += multiplicity
  if (periodic) {
    const first = multiplicities[0]
    const last = multiplicities[multiplicities.length - 1]
    if (first === undefined || last === undefined) {
      return fail(
        solidError('solid-invalid-parameter', 'spec.multiplicities 不能为空', 'spec.multiplicities'),
      )
    }
    if (first !== last) {
      return fail(
        solidError(
          'solid-invalid-parameter',
          `周期曲线的首尾节点重数必须相等（首 ${first}，尾 ${last}）：OCCT 把首尾节点视为同一个`,
          `spec.multiplicities[${multiplicities.length - 1}]`,
        ),
      )
    }
    // OCCT 的 BSplCLib::NbPoles(Periodic=true) = sum(mults) - mults[0]。
    if (totalMultiplicity - first !== poles.length) {
      return fail(
        solidError(
          'solid-invalid-parameter',
          `周期 NURBS 的极点/重数不匹配：sum(mults) - mults[0] 应等于 poles（${poles.length}），` +
            `当前 sum=${totalMultiplicity}、mults[0]=${first}（差 ${totalMultiplicity - first - poles.length}）`,
          'spec.multiplicities',
        ),
      )
    }
  } else if (totalMultiplicity !== poles.length + degree.value + 1) {
    return fail(
      solidError(
        'solid-invalid-parameter',
        `非周期 NURBS 的极点/重数不匹配：sum(mults) 应等于 poles + degree + 1 = ` +
          `${poles.length + degree.value + 1}（当前 ${totalMultiplicity}）`,
        'spec.multiplicities',
      ),
    )
  }

  let weights: number[] | undefined
  if (record.weights !== undefined) {
    if (!Array.isArray(record.weights)) {
      return fail(
        solidError(
          'solid-invalid-parameter',
          'spec.weights 必须是正数数组（不给 = 非有理曲线）',
          'spec.weights',
        ),
      )
    }
    if (record.weights.length !== poles.length) {
      return fail(
        solidError(
          'solid-invalid-parameter',
          `spec.weights 必须与 spec.poles 等长（poles ${poles.length}，weights ${record.weights.length}）`,
          'spec.weights',
        ),
      )
    }
    weights = []
    for (let index = 0; index < record.weights.length; index += 1) {
      const weight = parsePositive(
        record.weights[index],
        `spec.weights[${index}]`,
        '权值',
      )
      if (!weight.ok) return fail(weight.error)
      weights.push(weight.value)
    }
  }

  const spec: GeoNurbsCurveSpec =
    weights === undefined
      ? {
          degree: degree.value,
          poles,
          knots: knots.value,
          multiplicities,
          periodic,
        }
      : {
          degree: degree.value,
          poles,
          weights,
          knots: knots.value,
          multiplicities,
          periodic,
        }
  return { ok: true, spec }
}

/** 编辑项必须是对象（`edits` 共用的结构检查）。 */
function parseEditRecord(value: unknown, field: string): Parsed<Record<string, unknown>> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return invalid(`${field} 必须是对象（index + point/weight）`, field)
  }
  return { ok: true, value: value as Record<string, unknown> }
}

/**
 * 解析 {@link GeoCurveKernel.setGeoCurvePoles} 的 `edits`。
 *
 * 只判"结构 + 非负整数下标 + 点合法"；下标上界依赖曲线的实际极点数，
 * 由 worker 在读到极点表之后判（错误 field 仍是 `edits[i].index`）。
 * 空数组被拒：没有编辑却重建一条曲线只会白改 id 的几何，不如让调用方知道。
 */
export function parseGeoCurvePoleEdits(
  value: unknown,
): GeoCurveParametersParseResult<readonly GeoCurvePoleEdit[]> {
  if (!Array.isArray(value) || value.length === 0) {
    return fail(
      solidError(
        'solid-invalid-parameter',
        'edits 必须是非空数组（每项 {index, point}；不改任何极点请直接使用原 curveId）',
        'edits',
      ),
    )
  }
  const edits: GeoCurvePoleEdit[] = []
  for (let index = 0; index < value.length; index += 1) {
    const record = parseEditRecord(value[index], `edits[${index}]`)
    if (!record.ok) return fail(record.error)
    const poleIndex = parseIntegerAtLeast(
      record.value.index,
      `edits[${index}].index`,
      0,
      '极点下标（0 基）',
    )
    if (!poleIndex.ok) return fail(poleIndex.error)
    const point = parseVec3(record.value.point, `edits[${index}].point`)
    if (!point.ok) return fail(point.error)
    edits.push({ index: poleIndex.value, point: point.value })
  }
  return { ok: true, value: edits }
}

/** 解析 {@link GeoCurveKernel.setGeoCurveWeights} 的 `edits`（权值必须 > 0）。 */
export function parseGeoCurveWeightEdits(
  value: unknown,
): GeoCurveParametersParseResult<readonly GeoCurveWeightEdit[]> {
  if (!Array.isArray(value) || value.length === 0) {
    return fail(
      solidError(
        'solid-invalid-parameter',
        'edits 必须是非空数组（每项 {index, weight}；不改任何权值请直接使用原 curveId）',
        'edits',
      ),
    )
  }
  const edits: GeoCurveWeightEdit[] = []
  for (let index = 0; index < value.length; index += 1) {
    const record = parseEditRecord(value[index], `edits[${index}]`)
    if (!record.ok) return fail(record.error)
    const poleIndex = parseIntegerAtLeast(
      record.value.index,
      `edits[${index}].index`,
      0,
      '极点下标（0 基）',
    )
    if (!poleIndex.ok) return fail(poleIndex.error)
    const weight = parsePositive(record.value.weight, `edits[${index}].weight`, '权值')
    if (!weight.ok) return fail(weight.error)
    edits.push({ index: poleIndex.value, weight: weight.value })
  }
  return { ok: true, value: edits }
}

/* ─────────────── 节点插入/删除（P218） ─────────────── */

/** 插入节点的解析结果：`u` 是曲线参数（不是归一化参数），`times` 已补默认 1。 */
export interface GeoCurveKnotInsertParameters {
  readonly u: number
  readonly times: number
}

/** 删除节点的解析结果：`index` 是 1 基 distinct 节点下标，`times` 已补默认 1。 */
export interface GeoCurveKnotRemovalParameters {
  readonly index: number
  readonly times: number
}

/**
 * `times` 的通用校验：缺省 = 1，给了就必须是正整数。
 *
 * 上限是曲线的 `degree`（OCCT 的节点重数结构），依赖实际曲线数据，由 worker
 * 读到 degree 之后再判——这里拿不到，也不该凭空猜一个 25 当上限。
 */
function parseKnotEditTimes(value: unknown): Parsed<number> {
  if (value === undefined) return { ok: true, value: 1 }
  if (!isFiniteNumber(value) || !Number.isInteger(value)) {
    return invalid('times 必须是整数（1..degree；缺省 1）', 'times')
  }
  if (value < 1) return invalid(`times 至少为 1（当前 ${value}）`, 'times')
  return { ok: true, value }
}

/**
 * 解析 {@link GeoCurveKernel.insertGeoCurveKnot} 的 `(u, times)`。
 *
 * 这里只判"有限数 / 正整数"；`u` 是否落在节点区间内、`times` 是否超过 degree
 * 都依赖曲线的实际 knots/degree，由 worker 读到控制点之后再判（错误仍归到
 * `u` / `times`，不把可定位的字段错误混成内核失败）。
 */
export function parseGeoCurveKnotInsert(
  u: unknown,
  times: unknown,
): GeoCurveParametersParseResult<GeoCurveKnotInsertParameters> {
  if (!isFiniteNumber(u)) {
    return fail(
      solidError(
        'solid-invalid-parameter',
        'u 必须是有限数（曲线参数，不是归一化参数）',
        'u',
      ),
    )
  }
  const parsedTimes = parseKnotEditTimes(times)
  if (!parsedTimes.ok) return fail(parsedTimes.error)
  return { ok: true, value: { u, times: parsedTimes.value } }
}

/**
 * 解析 {@link GeoCurveKernel.removeGeoCurveKnot} 的 `(index, times)`。
 *
 * `index` 的上界（`1..NbKnots`）与"是不是首尾节点"同样依赖实际曲线数据，
 * 由 worker 判；这里只保证 1 基正整数下标，以及 `times` 是正整数。
 */
export function parseGeoCurveKnotRemoval(
  index: unknown,
  times: unknown,
): GeoCurveParametersParseResult<GeoCurveKnotRemovalParameters> {
  const parsedIndex = parseIntegerAtLeast(
    index,
    'index',
    1,
    '节点下标（1 基，按 distinct 节点计）',
  )
  if (!parsedIndex.ok) return fail(parsedIndex.error)
  const parsedTimes = parseKnotEditTimes(times)
  if (!parsedTimes.ok) return fail(parsedTimes.error)
  return { ok: true, value: { index: parsedIndex.value, times: parsedTimes.value } }
}
