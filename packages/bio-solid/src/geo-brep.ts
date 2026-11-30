/**
 * B-rep 编辑操作的解析与校验（纯函数，零依赖）。
 *
 * 与 `geo-shape.ts` / `geo-surface.ts` 同一口径：worker 收到的是跨线程的
 * `unknown`，结构非法（缺 kind / bodyId、非正半径/距离/厚度、faceIds 不是
 * 非负整数、section 两边同一个对象）必须在进 OCCT 之前判掉，映射成
 * `solid-invalid-parameter`（HTTP 400）并带精确 `field`。
 *
 * 同一模块也放曲面级操作（M3 收尾）的校验：缝合的 surface id 列表与容差、
 * 修剪的平面（原点/法向/保留侧）。它们与 `GeoBrepOp` 不是同一判别联合
 * （方法签名不同），但错误口径完全一致，所以不另开文件。
 *
 * 刻意**不**在这里判几何可行性（圆角半径是否大于构件、抽壳厚度是否穿透、
 * 平面是否真的与曲面相交）：这些只有拿到 B-Rep 才能知道，失败时是
 * `solid-operation-failed`（422），不能把"内核做不了"错报成"用户参数非法"。
 *
 * 按 AGENTS §3.3：面对畸形输入只返回错误，绝不抛异常。
 */

import { decodeBase64 } from './base64.ts'
import { solidError } from './errors.ts'
import { isFiniteNumber, lengthVec3 } from './geometry.ts'
import { SOLID_MAX_CHAIN_BREP_BYTES } from './limits.ts'
import { parseGeoSurfaceSpec } from './geo-surface.ts'
import type {
  GeoBrepChainStep,
  GeoBrepOp,
  GeoTrimCurveCutter,
  GeoTrimCurveKeep,
  GeoTrimKeepSide,
  GeoTrimPlane,
  SolidKernelError,
  Vec3,
} from './types.ts'

/** `GeoBrepOp.kind` 的取值（错误信息与解析共用）。 */
export const GEO_BREP_KINDS = [
  'fillet',
  'chamfer',
  'shell',
  'offset',
  'thicken',
  'section',
] as const

/** 解析结果：成功给出规范化后的操作，失败给出契约错误。 */
export type GeoBrepOpParseResult =
  | { readonly ok: true; readonly spec: GeoBrepOp }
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

/**
 * 会话对象 id：非空字符串。
 *
 * 不在这里查存在性——存在性属于内核状态，解析器是纯函数；worker 查不到时
 * 报 `solid-body-not-found`（404）。空白串是明显的调用方 bug，直接 400。
 */
function parseId(value: unknown, field: string): Parsed<string> {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return invalid(`${field} 必须是非空字符串`, field)
  }
  return { ok: true, value }
}

/** 非正数字段：半径 / 距离 / 厚度共用。 */
function parsePositive(value: unknown, field: string, what: string): Parsed<number> {
  if (!isFiniteNumber(value)) return invalid(`${field} 必须是有限数`, field)
  if (value <= 0) return invalid(`${what}必须大于 0（当前 ${value}）`, field)
  return { ok: true, value }
}

/**
 * 开口面编号：非负整数、不允许重复。
 *
 * 重复编号没有几何意义（同一面加进闭合面列表两次会让 OCCT 列表去重/行为
 * 不确定），按参数错误拒掉，避免"看起来成功但少开一个口"。
 */
function parseFaceIds(value: unknown): Parsed<number[]> {
  if (!Array.isArray(value)) {
    return invalid('shell.faceIds 必须是面序号数组', 'faceIds')
  }
  const faceIds: number[] = []
  const seen = new Set<number>()
  for (let index = 0; index < value.length; index += 1) {
    const current = value[index]
    if (!isFiniteNumber(current) || !Number.isInteger(current) || current < 0) {
      return invalid(
        `faceIds[${index}] 必须是非负整数（当前 ${String(current)}）`,
        `faceIds[${index}]`,
      )
    }
    if (seen.has(current)) {
      return invalid(`faceIds 不能重复（faceIds[${index}] = ${current}）`, `faceIds[${index}]`)
    }
    seen.add(current)
    faceIds.push(current)
  }
  return { ok: true, value: faceIds }
}

/**
 * 解析并校验一个未知值。
 *
 * 返回的操作只含白名单字段，可选字段只在调用方真的给了时才出现（与
 * `exactOptionalPropertyTypes` 的语义一致）。调用方可以直接送进 OCCT。
 */
export function parseGeoBrepOp(value: unknown): GeoBrepOpParseResult {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return fail(solidError('solid-invalid-parameter', 'brep op 必须是对象且带 kind', 'spec'))
  }
  const record = value as Record<string, unknown>
  const kind = record.kind
  if (kind === 'fillet') {
    const bodyId = parseId(record.bodyId, 'bodyId')
    if (!bodyId.ok) return fail(bodyId.error)
    const radius = parsePositive(record.radius, 'radius', 'radius ')
    if (!radius.ok) return fail(radius.error)
    return { ok: true, spec: { kind: 'fillet', bodyId: bodyId.value, radius: radius.value } }
  }
  if (kind === 'chamfer') {
    const bodyId = parseId(record.bodyId, 'bodyId')
    if (!bodyId.ok) return fail(bodyId.error)
    const distance = parsePositive(record.distance, 'distance', 'distance ')
    if (!distance.ok) return fail(distance.error)
    return {
      ok: true,
      spec: { kind: 'chamfer', bodyId: bodyId.value, distance: distance.value },
    }
  }
  if (kind === 'shell') {
    const bodyId = parseId(record.bodyId, 'bodyId')
    if (!bodyId.ok) return fail(bodyId.error)
    const thickness = parsePositive(record.thickness, 'thickness', 'thickness ')
    if (!thickness.ok) return fail(thickness.error)
    if (record.faceIds === undefined) {
      return {
        ok: true,
        spec: { kind: 'shell', bodyId: bodyId.value, thickness: thickness.value },
      }
    }
    const faceIds = parseFaceIds(record.faceIds)
    if (!faceIds.ok) return fail(faceIds.error)
    return {
      ok: true,
      spec: {
        kind: 'shell',
        bodyId: bodyId.value,
        thickness: thickness.value,
        faceIds: faceIds.value,
      },
    }
  }
  if (kind === 'offset') {
    const bodyId = parseId(record.bodyId, 'bodyId')
    if (!bodyId.ok) return fail(bodyId.error)
    const distance = parsePositive(record.distance, 'distance', 'distance ')
    if (!distance.ok) return fail(distance.error)
    return { ok: true, spec: { kind: 'offset', bodyId: bodyId.value, distance: distance.value } }
  }
  if (kind === 'thicken') {
    const bodyId = parseId(record.bodyId, 'bodyId')
    if (!bodyId.ok) return fail(bodyId.error)
    const thickness = parsePositive(record.thickness, 'thickness', 'thickness ')
    if (!thickness.ok) return fail(thickness.error)
    return {
      ok: true,
      spec: { kind: 'thicken', bodyId: bodyId.value, thickness: thickness.value },
    }
  }
  if (kind === 'section') {
    const bodyId = parseId(record.bodyId, 'bodyId')
    if (!bodyId.ok) return fail(bodyId.error)
    const otherBodyId = parseId(record.otherBodyId, 'otherBodyId')
    if (!otherBodyId.ok) return fail(otherBodyId.error)
    if (otherBodyId.value === bodyId.value) {
      return fail(
        solidError(
          'solid-invalid-parameter',
          'section 的两个对象不能相同（自己和自己求交恒为空）',
          'otherBodyId',
        ),
      )
    }
    return {
      ok: true,
      spec: { kind: 'section', bodyId: bodyId.value, otherBodyId: otherBodyId.value },
    }
  }
  return fail(
    solidError(
      'solid-invalid-parameter',
      `未知的 brep op kind：${String(kind)}（可选 ${GEO_BREP_KINDS.join(' / ')}）`,
      'spec.kind',
    ),
  )
}

/* ───────────── 曲面级 B-rep 操作（M3 收尾）：缝合 / 修剪 ───────────── */

/**
 * 缝合的校验后形态。
 *
 * `tolerance` 只在调用方真的给出时出现（与 `exactOptionalPropertyTypes`
 * 一致）；缺省值由 worker 填 OCCT 默认的 1e-6 m。
 */
export interface GeoBrepSewSpec {
  readonly surfaceIds: readonly string[]
  readonly tolerance?: number
}

/** 修剪的校验后形态。 */
export interface GeoBrepTrimSpec {
  readonly surfaceId: string
  readonly plane: GeoTrimPlane
}

/** 按闭合曲线修剪的校验后形态。 */
export interface GeoBrepTrimCurvesSpec {
  readonly surfaceId: string
  readonly cutters: readonly GeoTrimCurveCutter[]
  readonly keep: GeoTrimCurveKeep
}

/** 曲面重建链的校验后形态。 */
export interface GeoBrepChainSpec {
  readonly steps: readonly GeoBrepChainStep[]
}

/** 缝合参数解析结果。 */
export type GeoBrepSewParseResult =
  | { readonly ok: true; readonly spec: GeoBrepSewSpec }
  | { readonly ok: false; readonly error: SolidKernelError }

/** 修剪参数解析结果。 */
export type GeoBrepTrimParseResult =
  | { readonly ok: true; readonly spec: GeoBrepTrimSpec }
  | { readonly ok: false; readonly error: SolidKernelError }

/** 按曲线修剪参数解析结果。 */
export type GeoBrepTrimCurvesParseResult =
  | { readonly ok: true; readonly spec: GeoBrepTrimCurvesSpec }
  | { readonly ok: false; readonly error: SolidKernelError }

/** 曲面重建链参数解析结果。 */
export type GeoBrepChainParseResult =
  | { readonly ok: true; readonly spec: GeoBrepChainSpec }
  | { readonly ok: false; readonly error: SolidKernelError }

/** 三维点/向量：恰好 3 个有限数。 */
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

/**
 * 缝合的 surface id 列表：≥ 2 个、非空、不重复。
 *
 * 重复 id 没有几何意义（同一张面加两次会让 OCCT 的缝合结果不确定），按
 * 参数错误拒掉，避免"看起来成功但只缝了一张面"。少于 2 个同理：缝合的
 * 语义就是"把多张面接起来"，1 张面应该直接复用源曲面。
 */
function parseSewSurfaceIds(value: unknown): Parsed<readonly string[]> {
  if (!Array.isArray(value)) {
    return invalid('surfaceIds 必须是 surface id 数组', 'surfaceIds')
  }
  if (value.length < 2) {
    return invalid(
      `缝合至少需要 2 个曲面（当前 ${value.length} 个）；单张面请直接复用源曲面`,
      'surfaceIds',
    )
  }
  const surfaceIds: string[] = []
  const seen = new Set<string>()
  for (let index = 0; index < value.length; index += 1) {
    const current = value[index]
    if (typeof current !== 'string' || current.trim().length === 0) {
      return invalid(
        `surfaceIds[${index}] 必须是非空字符串（当前 ${String(current)}）`,
        `surfaceIds[${index}]`,
      )
    }
    if (seen.has(current)) {
      return invalid(
        `surfaceIds 不能重复（surfaceIds[${index}] = ${current}）`,
        `surfaceIds[${index}]`,
      )
    }
    seen.add(current)
    surfaceIds.push(current)
  }
  return { ok: true, value: surfaceIds }
}

/** 缝合容差：可选；给出时必须有限且 > 0（米）。 */
function parseSewTolerance(value: unknown): Parsed<number | undefined> {
  if (value === undefined) return { ok: true, value: undefined }
  if (!isFiniteNumber(value)) {
    return invalid('tolerance 必须是有限数（米）', 'tolerance')
  }
  if (value <= 0) {
    return invalid(`tolerance 必须大于 0（当前 ${value}）；缺省为 OCCT 的 1e-6 m`, 'tolerance')
  }
  return { ok: true, value }
}

/**
 * 解析缝合参数（`{ surfaceIds, tolerance? }`）。
 *
 * 只校验结构；id 是否存在、这些面能不能缝成壳，由 worker 拿到 B-Rep 后判断。
 */
export function parseGeoBrepSew(value: unknown): GeoBrepSewParseResult {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return fail(
      solidError('solid-invalid-parameter', '缝合参数必须是对象且带 surfaceIds', 'spec'),
    )
  }
  const record = value as Record<string, unknown>
  const surfaceIds = parseSewSurfaceIds(record.surfaceIds)
  if (!surfaceIds.ok) return fail(surfaceIds.error)
  const tolerance = parseSewTolerance(record.tolerance)
  if (!tolerance.ok) return fail(tolerance.error)
  if (tolerance.value === undefined) {
    return { ok: true, spec: { surfaceIds: surfaceIds.value } }
  }
  return { ok: true, spec: { surfaceIds: surfaceIds.value, tolerance: tolerance.value } }
}

/** 保留侧：只接受契约里的两个枚举值（大小写/近义词都拒）。 */
function parseKeepSide(value: unknown): Parsed<GeoTrimKeepSide> {
  if (value === 'positive' || value === 'negative') {
    return { ok: true, value }
  }
  return invalid(
    `plane.keepSide 必须是 'positive' 或 'negative'（当前 ${String(value)}）`,
    'plane.keepSide',
  )
}

/**
 * 解析修剪参数（`{ surfaceId, plane: { origin, normal, keepSide } }`）。
 *
 * 零法向是**参数错误**而不是内核失败：没有裁切方向就没有"保留侧"的定义，
 * 不能替调用方猜一个。平面是否与曲面相交留给 OCCT（不相交且保留侧为空 → 422）。
 */
export function parseGeoBrepTrim(value: unknown): GeoBrepTrimParseResult {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return fail(
      solidError('solid-invalid-parameter', '修剪参数必须是对象且带 surfaceId / plane', 'spec'),
    )
  }
  const record = value as Record<string, unknown>
  const surfaceId = parseId(record.surfaceId, 'surfaceId')
  if (!surfaceId.ok) return fail(surfaceId.error)
  const planeRaw = record.plane
  if (planeRaw === null || typeof planeRaw !== 'object' || Array.isArray(planeRaw)) {
    return fail(solidError('solid-invalid-parameter', 'plane 必须是对象', 'plane'))
  }
  const planeRecord = planeRaw as Record<string, unknown>
  const origin = parseVec3(planeRecord.origin, 'plane.origin')
  if (!origin.ok) return fail(origin.error)
  const normal = parseVec3(planeRecord.normal, 'plane.normal')
  if (!normal.ok) return fail(normal.error)
  if (lengthVec3(normal.value) === 0) {
    return fail(
      solidError(
        'solid-invalid-parameter',
        'plane.normal 不能是零向量（裁切方向未定义）',
        'plane.normal',
      ),
    )
  }
  const keepSide = parseKeepSide(planeRecord.keepSide)
  if (!keepSide.ok) return fail(keepSide.error)
  return {
    ok: true,
    spec: {
      surfaceId: surfaceId.value,
      plane: { origin: origin.value, normal: normal.value, keepSide: keepSide.value },
    },
  }
}

/** 按闭合曲线修剪的保留侧：只接受契约里的 inside/outside。 */
function parseTrimCurveKeep(value: unknown): Parsed<GeoTrimCurveKeep> {
  if (value === 'inside' || value === 'outside') return { ok: true, value }
  return invalid(
    `keep 必须是 'inside' 或 'outside'（当前 ${String(value)}）`,
    'keep',
  )
}

/**
 * 闭合修剪边界：一个闭合多边形点列，≥3 点、不重复首点、坐标有限。
 *
 * 首尾重合的输入（调用方把闭合点写了两遍）按同一口径去掉末点，而不是报错：
 * 文档层 `closedCurvePoints` 的约定就是"不重复首点"，HTTP 调用方多写一个
 * 首点不影响几何。去重后不足 3 点仍是参数错误。
 */
function parseTrimCurveCutter(value: unknown, field: string): Parsed<GeoTrimCurveCutter> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return invalid(`${field} 必须是 {points:[...]} 对象`, field)
  }
  const record = value as Record<string, unknown>
  const raw = record.points
  if (!Array.isArray(raw)) {
    return invalid(`${field}.points 必须是点数组`, `${field}.points`)
  }
  const points: Vec3[] = []
  for (let index = 0; index < raw.length; index += 1) {
    const point = parseVec3(raw[index], `${field}.points[${index}]`)
    if (!point.ok) return point
    points.push(point.value)
  }
  const first = points[0]
  const last = points[points.length - 1]
  if (
    first !== undefined &&
    last !== undefined &&
    first[0] === last[0] &&
    first[1] === last[1] &&
    first[2] === last[2] &&
    points.length > 3
  ) {
    points.pop()
  }
  if (points.length < 3) {
    return invalid(
      `${field}.points 至少需要 3 个不重复的点（当前 ${points.length} 个）`,
      `${field}.points`,
    )
  }
  return { ok: true, value: { points } }
}

/** 修剪边界数组：≥1 条；逐条按 {@link parseTrimCurveCutter} 校验。 */
function parseTrimCurveCutters(value: unknown): Parsed<readonly GeoTrimCurveCutter[]> {
  if (!Array.isArray(value)) {
    return invalid('cutters 必须是闭合边界数组', 'cutters')
  }
  if (value.length === 0) {
    return invalid('按曲线修剪至少需要 1 条闭合边界', 'cutters')
  }
  const cutters: GeoTrimCurveCutter[] = []
  for (let index = 0; index < value.length; index += 1) {
    const parsed = parseTrimCurveCutter(value[index], `cutters[${index}]`)
    if (!parsed.ok) return parsed
    cutters.push(parsed.value)
  }
  return { ok: true, value: cutters }
}

/**
 * 解析按闭合曲线修剪参数（`{surfaceId, cutters, keep}`）。
 *
 * 只校验结构（点列/保留侧）；边界是否共面、是否真的与曲面相交由 worker 拿到
 * B-Rep 后判断——前者是几何可行性，失败时是 422 而不是 400。
 */
export function parseGeoBrepTrimCurves(value: unknown): GeoBrepTrimCurvesParseResult {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return fail(
      solidError(
        'solid-invalid-parameter',
        '按曲线修剪参数必须是对象且带 surfaceId / cutters / keep',
        'spec',
      ),
    )
  }
  const record = value as Record<string, unknown>
  const surfaceId = parseId(record.surfaceId, 'surfaceId')
  if (!surfaceId.ok) return fail(surfaceId.error)
  const cutters = parseTrimCurveCutters(record.cutters)
  if (!cutters.ok) return fail(cutters.error)
  const keep = parseTrimCurveKeep(record.keep)
  if (!keep.ok) return fail(keep.error)
  return {
    ok: true,
    spec: { surfaceId: surfaceId.value, cutters: cutters.value, keep: keep.value },
  }
}

/**
 * 解析曲面重建链（`{steps}`）。
 *
 * 除了逐步结构，还在纯函数里**模拟一遍栈**：`surface`/`brep` 压栈、`trim`/
 * `offset`/`shell`/`flip` 弹 1 压 1、`sew` 弹 `sourceCount` 压 1。`brep`
 * （P266）是"以持久化多重曲面字节作底"的链首步骤，只允许出现在第 0 步。这样"sew 之前没建够面"
 * "trim 没有来源"之类注定重放失败的链在 HTTP 400 就被拒掉，而不是 spawn wasm
 * 之后才报内核错误。链尾必须是 trim/sew/offset/shell/flip（只有基础曲面的
 * 对象请走 `/api/geo/surface`）。
 */
export function parseGeoBrepChain(value: unknown): GeoBrepChainParseResult {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return fail(solidError('solid-invalid-parameter', '重建链参数必须是对象且带 steps', 'spec'))
  }
  const record = value as Record<string, unknown>
  const raw = record.steps
  if (!Array.isArray(raw) || raw.length === 0) {
    return fail(
      solidError('solid-invalid-parameter', 'steps 必须是非空数组', 'steps'),
    )
  }
  const steps: GeoBrepChainStep[] = []
  let depth = 0
  let lastKind: string | undefined
  for (let index = 0; index < raw.length; index += 1) {
    const stepRaw = raw[index]
    if (stepRaw === null || typeof stepRaw !== 'object' || Array.isArray(stepRaw)) {
      return fail(
        solidError('solid-invalid-parameter', `steps[${index}] 必须是对象`, `steps[${index}]`),
      )
    }
    const step = stepRaw as Record<string, unknown>
    const type = step.type
    if (type === 'surface') {
      const parsed = parseGeoSurfaceSpec(step.spec)
      if (!parsed.ok) {
        return fail(
          solidError(
            parsed.error.code,
            `steps[${index}].spec：${parsed.error.message}`,
            parsed.error.field === undefined
              ? `steps[${index}].spec`
              : `steps[${index}].${parsed.error.field}`,
          ),
        )
      }
      steps.push({ type: 'surface', spec: parsed.spec })
      depth += 1
      lastKind = type
      continue
    }
    if (type === 'brep') {
      const bytesBase64 = step.bytesBase64
      if (typeof bytesBase64 !== 'string' || bytesBase64.length === 0) {
        return fail(
          solidError(
            'solid-invalid-parameter',
            `steps[${index}].bytesBase64 必须是非空字符串（多重曲面 B-Rep 字节的 base64）`,
            `steps[${index}].bytesBase64`,
          ),
        )
      }
      let decoded: Uint8Array
      try {
        decoded = decodeBase64(bytesBase64, `steps[${index}].bytesBase64`)
      } catch (error) {
        // decodeBase64 抛的是 solid-invalid-parameter，带上链内位置再抛。
        const message = error instanceof Error ? error.message : String(error)
        return fail(
          solidError(
            'solid-invalid-parameter',
            `steps[${index}].bytesBase64 不是合法 base64：${message}`,
            `steps[${index}].bytesBase64`,
          ),
        )
      }
      if (decoded.byteLength > SOLID_MAX_CHAIN_BREP_BYTES) {
        return fail(
          solidError(
            'solid-invalid-parameter',
            `steps[${index}].bytesBase64 解码后 ${decoded.byteLength} 字节，超过重建链上限 ` +
              `${SOLID_MAX_CHAIN_BREP_BYTES}；多重曲面 B-Rep 已在文档层限制在 8 MB`,
            `steps[${index}].bytesBase64`,
          ),
        )
      }
      if (depth !== 0) {
        return fail(
          solidError(
            'solid-invalid-parameter',
            `steps[${index}] 是 brep 底步骤，必须出现在链首（当前链上已有 ${depth} 个结果）`,
            `steps[${index}].type`,
          ),
        )
      }
      steps.push({ type: 'brep', bytesBase64 })
      depth += 1
      lastKind = type
      continue
    }
    if (type === 'trim') {
      const cutters = parseTrimCurveCutters(step.cutters)
      if (!cutters.ok) {
        if (cutters.error.field === undefined) return fail(cutters.error)
        return fail({
          ...cutters.error,
          field: `steps[${index}].${cutters.error.field}`,
        })
      }
      const keep = parseTrimCurveKeep(step.keep)
      if (!keep.ok) {
        return fail({ ...keep.error, field: `steps[${index}].keep` })
      }
      if (depth < 1) {
        return fail(
          solidError(
            'solid-invalid-parameter',
            `steps[${index}] 是 trim，但链上还没有可修剪的曲面`,
            `steps[${index}].type`,
          ),
        )
      }
      steps.push({ type: 'trim', keep: keep.value, cutters: cutters.value })
      lastKind = type
      continue
    }
    if (type === 'offset') {
      const distance = step.distance
      if (typeof distance !== 'number' || !Number.isFinite(distance) || distance === 0) {
        return fail(
          solidError(
            'solid-invalid-parameter',
            `steps[${index}].distance 必须是非零有限数（正 = 沿源曲面法向）`,
            `steps[${index}].distance`,
          ),
        )
      }
      if (depth < 1) {
        return fail(
          solidError(
            'solid-invalid-parameter',
            `steps[${index}] 是 offset，但链上还没有可偏移的曲面`,
            `steps[${index}].type`,
          ),
        )
      }
      steps.push({ type: 'offset', distance })
      lastKind = type
      continue
    }
    if (type === 'shell') {
      const thickness = step.thickness
      if (typeof thickness !== 'number' || !Number.isFinite(thickness) || thickness <= 0) {
        return fail(
          solidError(
            'solid-invalid-parameter',
            `steps[${index}].thickness 必须是大于 0 的有限数`,
            `steps[${index}].thickness`,
          ),
        )
      }
      if (depth < 1) {
        return fail(
          solidError(
            'solid-invalid-parameter',
            `steps[${index}] 是 shell，但链上还没有可加厚的曲面`,
            `steps[${index}].type`,
          ),
        )
      }
      steps.push({ type: 'shell', thickness })
      lastKind = type
      continue
    }
    if (type === 'flip') {
      if (depth < 1) {
        return fail(
          solidError(
            'solid-invalid-parameter',
            `steps[${index}] 是 flip，但链上还没有可翻转的曲面`,
            `steps[${index}].type`,
          ),
        )
      }
      steps.push({ type: 'flip' })
      lastKind = type
      continue
    }
    if (type === 'sew') {
      const sourceCount = step.sourceCount
      if (
        typeof sourceCount !== 'number' ||
        !Number.isInteger(sourceCount) ||
        sourceCount < 2
      ) {
        return fail(
          solidError(
            'solid-invalid-parameter',
            `steps[${index}].sourceCount 必须是 ≥2 的整数（当前 ${String(sourceCount)}）`,
            `steps[${index}].sourceCount`,
          ),
        )
      }
      if (depth < sourceCount) {
        return fail(
          solidError(
            'solid-invalid-parameter',
            `steps[${index}] 要缝合 ${sourceCount} 个曲面，但链上只有 ${depth} 个`,
            `steps[${index}].sourceCount`,
          ),
        )
      }
      steps.push({ type: 'sew', sourceCount })
      depth = depth - sourceCount + 1
      lastKind = type
      continue
    }
    return fail(
      solidError(
        'solid-invalid-parameter',
        `steps[${index}].type 必须是 surface / brep / trim / sew / offset / shell / flip（当前 ${String(type)}）`,
        `steps[${index}].type`,
      ),
    )
  }
  if (depth !== 1) {
    return fail(
      solidError(
        'solid-invalid-parameter',
        `重建链必须只留下 1 个结果（当前 ${depth} 个）；多余的 surface 步骤请合并到对应 sew 步骤`,
        'steps',
      ),
    )
  }
  if (
    lastKind !== 'trim' &&
    lastKind !== 'sew' &&
    lastKind !== 'offset' &&
    lastKind !== 'shell' &&
    lastKind !== 'flip'
  ) {
    return fail(
      solidError(
        'solid-invalid-parameter',
        '重建链必须以 trim/sew/offset/shell/flip 结尾；只有基础曲面的对象请用 /api/geo/surface',
        'steps',
      ),
    )
  }
  return { ok: true, spec: { steps } }
}
