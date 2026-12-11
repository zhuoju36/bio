/**
 * geom 后端的曲线 / 曲面 / 形状子内核（`GeoCurveKernel` / `GeoSurfaceKernel` /
 * `GeoShapeKernel` 的 `geom-sidecar --model` 实现）。
 *
 * ## 分层
 *
 * 与 `GeomRustKernel` 的 body 路径一致：**一个 `GeomModelSession` = 一条 NDJSON
 * 串行队列**。三个子内核都只拿到同一个会话实例（由 `GeomRustKernel` 注入），
 * 不自己 spawn 进程、不绕过队列——sidecar 的 id 表是进程内单线程状态，绕过
 * 队列会让"哪条响应对应哪个请求"失去对位依据。
 *
 * 本模块只做**字段翻译**：
 * - sidecar 的 `id` → 契约的 `curveId` / `surfaceId` / `shapeId`；
 * - `curve.divide` 的 `points[{point,parameter}]` 原样保留（参数已经是 `[0,1]`，
 *   适配层**不再换算**，协议文档 §2 明确由 sidecar 归一）；
 * - `curve.split` / `curve.trim` 的 `parameterRange` 原样透出（相对源曲线）；
 * - 网格响应 → `MeshData`（TypedArray 布局与 wasm/native 相同）；
 * - 错误码由 `session.ts` 的 `mapSidecarErrorCode` 统一翻译，这里不重复映射。
 *
 * 结点编辑（`insertGeoCurveKnot` / `removeGeoCurveKnot`）都绑定到 sidecar 的
 * `curve.*_knot`：请求原样下发，响应里的完整控制点 `cp` + `info` 组成契约的
 * `GeoCurveKnotEditResult`。删除失败（含 sidecar 的保形失败）时 sidecar 不改
 * 表项，同一 `curveId` 的原曲线保持可用。
 *
 * 射线拾取已绑定（协议 §9）：`raycastGeoShape` → `shape.raycast`，`hit` 直接
 * 映射 `GeoShapeRayHit{faceId←face, point, distance, normal}`；线状 shape 回
 * `null`（sidecar 口径），零方向向量抛 `solid-invalid-parameter`（wasm 口径）。
 *
 * 返回的 `solid-body-not-found` 由 sidecar 的 `*-not-found` 翻译而来，`field`
 * 分别是 `curveId` / `surfaceId` / `shapeId`。
 */

import { isFiniteNumber, resolveTessellationOptions, solidError, validateMesh } from '@building-in-one/bio-solid'
import type {
  GeoCurveControlPoints,
  GeoCurveDivision,
  GeoCurveDivideRequest,
  GeoCurveId,
  GeoCurveInfo,
  GeoCurveIntersection,
  GeoCurveKernel,
  GeoCurveKind,
  GeoCurveKnotEditResult,
  GeoCurvePoleEdit,
  GeoCurveProjection,
  GeoCurveSegment,
  GeoCurveSelfIntersectKernel,
  GeoCurveSelfIntersectPoint,
  GeoCurveSpec,
  GeoCurveTessellation,
  GeoCurveTessellationOptions,
  GeoCurveWeightEdit,
  GeoNurbsCurveSpec,
  GeoShapeId,
  GeoShapeInfo,
  GeoShapeKernel,
  GeoShapeRayHit,
  GeoShapeSpec,
  GeoShapeTessellation,
  GeoSurfaceId,
  GeoSurfaceInfo,
  GeoSurfaceKernel,
  GeoSurfaceSpec,
  GeoSurfaceTessellation,
  GeoBrepChainStep,
  GeoBrepCodec,
  GeoBrepEdgeInfo,
  GeoBrepKernel,
  GeoBrepOp,
  GeoBrepResult,
  GeoBrepResultKind,
  GeoBrepSnapshot,
  GeoBrepTopology,
  GeoTrimCurveCutter,
  GeoTrimCurveKeep,
  GeoTrimPlane,
  MeshData,
  SolidBBox,
  SolidRay,
  TessellationOptions,
  Vec3,
} from '@building-in-one/bio-solid'

import {
  GEO_CURVE_KINDS,
  GEO_SHAPE_KINDS,
  GEO_SURFACE_KINDS,
  brepSnapshotImportError,
  encodeBase64,
} from '@building-in-one/bio-solid'

import {
  flattenTriples,
  protocolError,
  readMesh,
  readRayHit,
  requireBooleanField,
  requireBounds,
  requireIntegerField,
  requireKind,
  requireNumberArray,
  requireNumberField,
  requireNumberTriples,
  requireOptionalNumberField,
  requireStringField,
  requireTriple,
} from './protocol.ts'
import type { GeomModelResponse, GeomModelSession } from './session.ts'

/**
 * 曲线 info 的合法 `kind`：解析曲线的四种 + NURBS。
 *
 * `GEO_CURVE_KINDS` 是**建曲线 spec** 的取值（不含 nurbs，NURBS 走
 * `curve.nurbs_create`）；响应里的 kind 还要包含 `nurbs`。
 */
const GEO_CURVE_INFO_KINDS: readonly GeoCurveKind[] = [...GEO_CURVE_KINDS, 'nurbs']

/** 网格结果附带的面数（surface / shape 的响应字段）。 */
function requireFaceCount(response: GeomModelResponse): number {
  return requireIntegerField(response, 'faceCount')
}

function validateGeometryMesh(mesh: MeshData, faceCount: number): void {
  const issues = validateMesh(mesh, faceCount)
  if (issues.length === 0) return
  const first = issues[0]
  throw solidError(
    'solid-invalid-mesh',
    `geom-sidecar 网格结构不自洽：${first?.message ?? '未知问题'}`,
    first?.field,
  )
}

/** 用调用方给的面数读网格（body 的 `tessellate` 响应不带 `faceCount`）。 */
function readMeshWithFaceCount(
  response: GeomModelResponse,
  faceCount: number,
): MeshData {
  const mesh = readMesh(response)
  validateGeometryMesh(mesh, faceCount)
  return mesh
}

/* ─────────────────────────── 曲线 ─────────────────────────── */

/** 读 `curve.create` / `curve.set_poles` 等响应里的 info 字段。 */
function curveInfoOf(response: GeomModelResponse, fallbackId?: string): GeoCurveInfo {
  const id = response['id']
  const curveId = typeof id === 'string' && id !== '' ? id : fallbackId
  if (curveId === undefined) throw protocolError('缺少曲线 id', 'curveId')
  return {
    curveId,
    kind: requireKind(response, GEO_CURVE_INFO_KINDS),
    length: requireNumberField(response, 'length'),
    bounds: requireBounds(response),
  }
}

function requireParameterRange(response: GeomModelResponse): readonly [number, number] {
  const value = response['parameterRange']
  if (!Array.isArray(value) || value.length !== 2) {
    throw protocolError('parameterRange 必须是长度为 2 的数组', 'parameterRange')
  }
  const start = value[0]
  const end = value[1]
  if (!isFiniteNumber(start) || !isFiniteNumber(end)) {
    throw protocolError('parameterRange 必须是两个有限数', 'parameterRange')
  }
  return [start, end]
}

/** `curve.split` / `curve.trim` 的段：info + 相对源曲线的归一化区间。 */
function curveSegmentOf(response: GeomModelResponse): GeoCurveSegment {
  return { ...curveInfoOf(response), parameterRange: requireParameterRange(response) }
}

function readControlPoints(value: unknown): GeoCurveControlPoints {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw protocolError('cp 必须是对象或 null', 'cp')
  }
  const cp = value as GeomModelResponse
  const weights = cp['weights']
  return {
    degree: requireIntegerField(cp, 'degree'),
    rational: requireBooleanField(cp, 'rational'),
    periodic: requireBooleanField(cp, 'periodic'),
    poles: requireNumberTriples(cp, 'poles'),
    // 非有理曲线的 `weights` 是 `null`（不是空数组），原样保留。
    weights: weights === null ? null : requireNumberArray(cp, 'weights'),
    knots: requireNumberArray(cp, 'knots'),
    multiplicities: requireIntegerFieldArray(cp, 'multiplicities'),
  }
}

/** `multiplicities` 是非负整数数组（0 可能出现在周期表示里，不做正数限制）。 */
function requireIntegerFieldArray(response: GeomModelResponse, field: string): number[] {
  const values = requireNumberArray(response, field)
  for (const value of values) {
    if (!Number.isInteger(value) || value < 0) {
      throw protocolError(`${field} 必须是非负整数数组`, field)
    }
  }
  return values
}

function readProjection(value: unknown): GeoCurveProjection {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw protocolError('projection 必须是对象或 null', 'projection')
  }
  const projection = value as GeomModelResponse
  return {
    point: requireTriple(projection['point'], 'projection.point'),
    distance: requireNumberField(projection, 'distance'),
    parameter: requireNumberField(projection, 'parameter'),
  }
}

/**
 * 自交请求响应里的一条点。
 *
 * 与交点/投影一样逐字段校验：`point` 必须是 3 个有限数、两个参数有限、
 * `transverse` 是布尔；坏形状按协议异常拒绝，不把 NaN 参数交给上层。
 * `parameterA < parameterB` 由内核保证（P5 口径），适配层不重排、不改写。
 */
function readSelfIntersectPoint(value: unknown, index: number): GeoCurveSelfIntersectPoint {
  const field = `points[${index}]`
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw protocolError(`${field} 必须是对象`, field)
  }
  const record = value as GeomModelResponse
  const parameterA = record['parameterA']
  const parameterB = record['parameterB']
  const transverse = record['transverse']
  if (!isFiniteNumber(parameterA)) throw protocolError(`${field}.parameterA 必须是有限数`, `${field}.parameterA`)
  if (!isFiniteNumber(parameterB)) throw protocolError(`${field}.parameterB 必须是有限数`, `${field}.parameterB`)
  if (typeof transverse !== 'boolean') {
    throw protocolError(`${field}.transverse 必须是布尔值`, `${field}.transverse`)
  }
  return {
    point: requireTriple(record['point'], `${field}.point`),
    parameterA,
    parameterB,
    transverse,
  }
}

/**
 * `GeoCurveKernel` + `GeoCurveSelfIntersectKernel` 的 geom 实现。
 *
 * 无本地 id 表：曲线 id 由 sidecar 分配并持久化在它的会话里；本层只把请求
 * 原样发过去。进程崩溃后 sidecar 表丢失，旧 id 会得到 `curve-not-found`
 * （契约语义：会话对象随进程消失）。
 *
 * 自交检测（P5，协议 §12）是**可选能力**：能力位
 * `capabilities.curveSelfIntersect` 由 `geomKernelCapabilities` 报 true。
 * 错误码由会话层（`mapSidecarErrorCode`）统一翻译：`curve-not-found` →
 * `solid-body-not-found`（field `curveId`）、`invalid-parameter` →
 * `solid-invalid-parameter`、其它 → `solid-operation-failed`；`warnings`
 * 原样透传，不吞。
 */
export class GeomCurveKernel implements GeoCurveKernel, GeoCurveSelfIntersectKernel {
  readonly #session: GeomModelSession

  constructor(session: GeomModelSession) {
    this.#session = session
  }

  async createGeoCurve(spec: GeoCurveSpec): Promise<GeoCurveInfo> {
    const response = await this.#session.request({ op: 'curve.create', spec })
    return curveInfoOf(response)
  }

  async createGeoNurbsCurve(spec: GeoNurbsCurveSpec): Promise<GeoCurveInfo> {
    const response = await this.#session.request({ op: 'curve.nurbs_create', spec })
    return curveInfoOf(response)
  }

  async readGeoCurveControlPoints(
    curveId: GeoCurveId,
  ): Promise<GeoCurveControlPoints | null> {
    const response = await this.#session.request({ op: 'curve.control_points', id: curveId })
    const cp = response['cp']
    // 圆 / 弧 / 椭圆 / split-trim 段没有自有控制点：null 是正常契约结果。
    if (cp === null) return null
    return readControlPoints(cp)
  }

  async setGeoCurvePoles(
    curveId: GeoCurveId,
    edits: readonly GeoCurvePoleEdit[],
  ): Promise<GeoCurveInfo> {
    const response = await this.#session.request({
      op: 'curve.set_poles',
      id: curveId,
      edits: edits.map((edit) => ({ index: edit.index, point: edit.point })),
    })
    return curveInfoOf(response, curveId)
  }

  async setGeoCurveWeights(
    curveId: GeoCurveId,
    edits: readonly GeoCurveWeightEdit[],
  ): Promise<GeoCurveInfo> {
    const response = await this.#session.request({
      op: 'curve.set_weights',
      id: curveId,
      edits: edits.map((edit) => ({ index: edit.index, weight: edit.weight })),
    })
    return curveInfoOf(response, curveId)
  }

  async insertGeoCurveKnot(
    curveId: GeoCurveId,
    u: number,
    times?: number,
  ): Promise<GeoCurveKnotEditResult> {
    const response = await this.#session.request({
      op: 'curve.insert_knot',
      id: curveId,
      u,
      ...(times === undefined ? {} : { times }),
    })
    const cp = readControlPoints(response['cp'])
    const infoValue = response['info']
    if (infoValue === null || typeof infoValue !== 'object' || Array.isArray(infoValue)) {
      throw protocolError('缺少 info 对象', 'info')
    }
    return { ...cp, info: curveInfoOf(infoValue as GeomModelResponse, curveId) }
  }

  async removeGeoCurveKnot(
    curveId: GeoCurveId,
    index: number,
    times?: number,
  ): Promise<GeoCurveKnotEditResult> {
    const response = await this.#session.request({
      op: 'curve.remove_knot',
      id: curveId,
      index,
      ...(times === undefined ? {} : { times }),
    })
    const cp = readControlPoints(response['cp'])
    const infoValue = response['info']
    if (infoValue === null || typeof infoValue !== 'object' || Array.isArray(infoValue)) {
      throw protocolError('缺少 info 对象', 'info')
    }
    return { ...cp, info: curveInfoOf(infoValue as GeomModelResponse, curveId) }
  }

  async disposeGeoCurve(curveId: GeoCurveId): Promise<boolean> {
    const response = await this.#session.request({ op: 'curve.dispose', id: curveId })
    // 幂等：不存在的 id 也回 200，`freed:false`。
    return requireBooleanField(response, 'freed')
  }

  async tessellateGeoCurve(
    curveId: GeoCurveId,
    options?: GeoCurveTessellationOptions,
  ): Promise<GeoCurveTessellation> {
    const response = await this.#session.request({
      op: 'curve.tessellate',
      id: curveId,
      ...(options === undefined ? {} : { options }),
    })
    return {
      points: requireNumberTriples(response, 'points'),
      closed: requireBooleanField(response, 'closed'),
      length: requireNumberField(response, 'length'),
    }
  }

  async projectPointToGeoCurve(
    curveId: GeoCurveId,
    point: Vec3,
  ): Promise<GeoCurveProjection | null> {
    const response = await this.#session.request({ op: 'curve.project', id: curveId, point })
    const projection = response['projection']
    // 最近点不唯一/退化：null 是正常契约结果，不是错误。
    if (projection === null) return null
    return readProjection(projection)
  }

  async intersectGeoCurves(a: GeoCurveId, b: GeoCurveId): Promise<GeoCurveIntersection[]> {
    const response = await this.#session.request({ op: 'curve.intersect', a, b })
    const value = response['intersections']
    if (!Array.isArray(value)) throw protocolError('intersections 必须是数组', 'intersections')
    return value.map((item: unknown, index: number) => {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        throw protocolError(`intersections[${index}] 必须是对象`, `intersections[${index}]`)
      }
      const intersection = item as GeomModelResponse
      return {
        point: requireTriple(intersection['point'], `intersections[${index}].point`),
        parameterA: requireNumberField(intersection, 'parameterA'),
        parameterB: requireNumberField(intersection, 'parameterB'),
        separation: requireNumberField(intersection, 'separation'),
      }
    })
  }

  async selfIntersectGeoCurve(
    curveId: GeoCurveId,
    options?: { tolerance?: number },
  ): Promise<{
    points: readonly GeoCurveSelfIntersectPoint[]
    warnings: readonly string[]
  }> {
    const response = await this.#session.request({
      op: 'curve.self_intersect',
      id: curveId,
      ...(options?.tolerance === undefined ? {} : { tolerance: options.tolerance }),
    })
    const value = response['points']
    if (!Array.isArray(value)) throw protocolError('points 必须是数组', 'points')
    const points = value.map((item: unknown, index: number) =>
      readSelfIntersectPoint(item, index),
    )
    // warnings 是后端的诊断原文（相切/重合/降级）：只校验形状，不改写、不丢弃。
    const rawWarnings = response['warnings']
    if (rawWarnings === undefined || rawWarnings === null) return { points, warnings: [] }
    if (!Array.isArray(rawWarnings)) throw protocolError('warnings 必须是数组', 'warnings')
    const warnings = rawWarnings.map((warning: unknown, index: number) => {
      if (typeof warning !== 'string') {
        throw protocolError(`warnings[${index}] 必须是字符串`, `warnings[${index}]`)
      }
      return warning
    })
    return { points, warnings }
  }

  async divideGeoCurve(
    curveId: GeoCurveId,
    request: GeoCurveDivideRequest,
  ): Promise<GeoCurveDivision> {
    // 恰一个字段由契约类型表达；这里只负责把它原样下发，让 sidecar 校验。
    const fields: Record<string, unknown> =
      'segments' in request ? { segments: request.segments } : { distance: request.distance }
    const response = await this.#session.request({ op: 'curve.divide', id: curveId, ...fields })
    const value = response['points']
    if (!Array.isArray(value)) throw protocolError('points 必须是数组', 'points')
    const points = value.map((item: unknown, index: number) => {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        throw protocolError(`points[${index}] 必须是对象`, `points[${index}]`)
      }
      const entry = item as GeomModelResponse
      return {
        point: requireTriple(entry['point'], `points[${index}].point`),
        parameter: requireNumberField(entry, 'parameter'),
      }
    })
    return {
      points,
      segments: requireNumberField(response, 'segments'),
      length: requireNumberField(response, 'length'),
      remainder: requireNumberField(response, 'remainder'),
      closed: requireBooleanField(response, 'closed'),
    }
  }

  async splitGeoCurve(
    curveId: GeoCurveId,
    parameters: readonly number[],
  ): Promise<GeoCurveSegment[]> {
    const response = await this.#session.request({
      op: 'curve.split',
      id: curveId,
      parameters: [...parameters],
    })
    const value = response['segments']
    if (!Array.isArray(value)) throw protocolError('segments 必须是数组', 'segments')
    return value.map((item: unknown, index: number) => {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        throw protocolError(`segments[${index}] 必须是对象`, `segments[${index}]`)
      }
      return curveSegmentOf(item as GeomModelResponse)
    })
  }

  async trimGeoCurve(
    curveId: GeoCurveId,
    start: number,
    end: number,
  ): Promise<GeoCurveSegment> {
    const response = await this.#session.request({
      op: 'curve.trim',
      id: curveId,
      start,
      end,
    })
    const value = response['segment']
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw protocolError('缺少 segment 对象', 'segment')
    }
    return curveSegmentOf(value as GeomModelResponse)
  }

  async offsetGeoCurve(curveId: GeoCurveId, distance: number): Promise<GeoCurveInfo> {
    const response = await this.#session.request({
      op: 'curve.offset',
      id: curveId,
      distance,
    })
    return curveInfoOf(response)
  }
}

/* ─────────────────────────── 曲面 ─────────────────────────── */

function surfaceInfoOf(response: GeomModelResponse): GeoSurfaceInfo {
  return {
    surfaceId: requireStringField(response, 'id'),
    kind: requireKind(response, GEO_SURFACE_KINDS),
    area: requireNumberField(response, 'area'),
    bounds: requireBounds(response),
    faceCount: requireFaceCount(response),
  }
}

/**
 * `GeoSurfaceKernel` 的 geom 实现。
 *
 * `patch` 的 2 条边界走直纹面，3–4 条走 sidecar 的 Coons 填充面
 * （`geom_ops::patch_surface`）；两种情形都回同一 `GeoSurfaceInfo`。
 * 边界参数类错误（`patch.boundaries` / `patch.points` / `patch.closed`）
 * 由 sidecar 报 `invalid-parameter`，会话层翻成 `solid-invalid-parameter`；
 * 退化/拓扑失败报 `operation-failed` → `solid-operation-failed`。
 */
export class GeomSurfaceKernel implements GeoSurfaceKernel {
  readonly #session: GeomModelSession

  constructor(session: GeomModelSession) {
    this.#session = session
  }

  async createGeoSurface(spec: GeoSurfaceSpec): Promise<GeoSurfaceInfo> {
    const response = await this.#session.request({ op: 'surface.create', spec })
    return surfaceInfoOf(response)
  }

  async tessellateGeoSurface(
    surfaceId: GeoSurfaceId,
    options?: TessellationOptions,
  ): Promise<GeoSurfaceTessellation> {
    const resolved = resolveTessellationOptions(options)
    if (!resolved.ok) throw resolved.error
    const response = await this.#session.request({
      op: 'surface.tessellate',
      id: surfaceId,
      options: { chord: resolved.value.chord },
      flat: true,
    })
    const mesh = readMesh(response)
    const faceCount = requireFaceCount(response)
    validateGeometryMesh(mesh, faceCount)
    const seamCount = requireOptionalNumberField(response, 'seamCount')
    if (seamCount !== undefined && (!Number.isInteger(seamCount) || seamCount < 0)) {
      throw protocolError('seamCount 必须是非负整数', 'seamCount')
    }
    return {
      mesh,
      faceCount,
      ...(seamCount === undefined ? {} : { seamCount }),
    }
  }

  async disposeGeoSurface(surfaceId: GeoSurfaceId): Promise<boolean> {
    const response = await this.#session.request({ op: 'surface.dispose', id: surfaceId })
    return requireBooleanField(response, 'freed')
  }
}

/* ─────────────────────────── 形状 ─────────────────────────── */

function shapeInfoOf(response: GeomModelResponse): GeoShapeInfo {
  const length = requireOptionalNumberField(response, 'length')
  const area = requireOptionalNumberField(response, 'area')
  return {
    shapeId: requireStringField(response, 'id'),
    kind: requireKind(response, GEO_SHAPE_KINDS),
    bounds: requireBounds(response),
    faceCount: requireFaceCount(response),
    ...(length === undefined ? {} : { length }),
    ...(area === undefined ? {} : { area }),
  }
}

/**
 * 请求里的射线：`origin` / `direction` 必须是 3 个有限数。
 *
 * 零方向向量**抛 `solid-invalid-parameter`**，不是返回 `null`——与 wasm /
 * native 的 `assertQuerySpec` 同口径。sidecar 也会拒绝（`invalid-parameter`），
 * 这里先挡一次是为了不把参数错误拖到 41–55 ms 的冷启动之后，且三个后端的
 * 错误码/field 保持一致。`direction` 不必归一（协议 §9：sidecar 负责归一）。
 */
function requireRayRequest(ray: SolidRay): { readonly origin: Vec3; readonly direction: Vec3 } {
  const origin = requireRayVector(ray.origin, 'ray.origin')
  const direction = requireRayVector(ray.direction, 'ray.direction')
  if (Math.hypot(direction[0], direction[1], direction[2]) <= 0) {
    throw solidError(
      'solid-invalid-parameter',
      'ray.direction 不能是零向量',
      'ray.direction',
    )
  }
  return { origin, direction }
}

function requireRayVector(value: Vec3, field: string): Vec3 {
  if (!Array.isArray(value) || value.length !== 3 || value.some((item) => !isFiniteNumber(item))) {
    throw solidError('solid-invalid-parameter', `${field} 必须是长度 3 的有限数值数组`, field)
  }
  return [value[0], value[1], value[2]]
}

/**
 * `GeoShapeKernel` 的 geom 实现。
 *
 * 线状 shape（vertex/edge/polyline）的网格化结果是**0 三角形 + edges 折线**，
 * 与 wasm/native 同口径；`raycastGeoShape` 走 `shape.raycast`（协议 §9），只有
 * face 类 shape 会命中，线状 shape 由 sidecar 统一回 `hit:null`。
 */
export class GeomShapeKernel implements GeoShapeKernel {
  readonly #session: GeomModelSession

  constructor(session: GeomModelSession) {
    this.#session = session
  }

  async createGeoShape(spec: GeoShapeSpec): Promise<GeoShapeInfo> {
    const response = await this.#session.request({ op: 'shape.create', spec })
    return shapeInfoOf(response)
  }

  async updateGeoShape(shapeId: GeoShapeId, spec: GeoShapeSpec): Promise<GeoShapeInfo> {
    const response = await this.#session.request({ op: 'shape.update', id: shapeId, spec })
    return shapeInfoOf(response)
  }

  async tessellateGeoShape(
    shapeId: GeoShapeId,
    options?: TessellationOptions,
  ): Promise<GeoShapeTessellation> {
    const resolved = resolveTessellationOptions(options)
    if (!resolved.ok) throw resolved.error
    const response = await this.#session.request({
      op: 'shape.tessellate',
      id: shapeId,
      options: { chord: resolved.value.chord },
      flat: true,
    })
    const mesh = readMesh(response)
    const faceCount = requireFaceCount(response)
    validateGeometryMesh(mesh, faceCount)
    return { mesh, faceCount }
  }

  async raycastGeoShape(shapeId: GeoShapeId, ray: SolidRay): Promise<GeoShapeRayHit | null> {
    const request = requireRayRequest(ray)
    const response = await this.#session.request({
      op: 'shape.raycast',
      id: shapeId,
      origin: request.origin,
      direction: request.direction,
    })
    return readRayHit(response)
  }

  async disposeGeoShape(shapeId: GeoShapeId): Promise<boolean> {
    const response = await this.#session.request({ op: 'shape.dispose', id: shapeId })
    return requireBooleanField(response, 'freed')
  }
}

/* ─────────────────────── B-rep 编辑 / 快照（协议 §10、§11） ─────────────────────── */

/**
 * geom 后端写出的快照 codec（v2 为结构化 JSON `data`，兼容读取 v1 字符串载荷）。
 */
const GEOM_BREP_CODEC: GeoBrepCodec = 'geom-brep@2'
const LEGACY_GEOM_BREP_CODEC: GeoBrepCodec = 'geom-brep@1'
const GEOM_BREP_READABLE_CODECS: readonly GeoBrepCodec[] = [
  GEOM_BREP_CODEC,
  LEGACY_GEOM_BREP_CODEC,
]

/**
 * 响应里的 `kind` 合法取值。
 *
 * 前六种来自 `brep.apply`，`sew` / `trim` / `flip` 来自曲面级操作与重建链，
 * `polysurface` 来自 `brep.restore`。`pyramidal` 之类不在这里的取值一律按
 * 协议异常拒绝，不拿调用方的 op 冒充结果种类。
 */
const GEO_BREP_RESULT_KINDS: readonly GeoBrepResultKind[] = [
  'fillet',
  'chamfer',
  'shell',
  'offset',
  'thicken',
  'section',
  'sew',
  'trim',
  'flip',
  'polysurface',
]

/** 可选非负整数字段（`requestedEdges` / `filletedEdges` 等计数）。 */
function requireOptionalIntegerField(
  response: GeomModelResponse,
  field: string,
): number | undefined {
  const value = requireOptionalNumberField(response, field)
  if (value === undefined) return undefined
  if (!Number.isInteger(value) || value < 0) {
    throw protocolError(`${field} 必须是非负整数`, field)
  }
  return value
}

/**
 * 结果告警（`GeoBrepResult.warnings`）：sidecar 明说"与请求不完全一致"时
 * **不能静默丢弃**。
 *
 * 三个来源：
 *  1. `note`：sidecar 对差异的原文解释（圆角/倒角只做了极大不相邻边集、
 *     缝合退化成复合体等）；
 *  2. `requestedEdges !== filletedEdges`：sidecar 没给 note 时的派生态，
 *     文案与契约示例一致（"仅对 N/M 条边倒圆角"）；
 *  3. `sewn:false`：缝合没有缝成水密壳（结果可用，但不是壳）。
 *
 * 同一个事实只产生一条告警：有 note 时 note 已经解释差异，不再叠加派生态；
 * `sewn:false` 也只在没有 note 时补一条。
 */
function brepWarningsOf(response: GeomModelResponse): string[] {
  const warnings: string[] = []
  const note = response['note']
  if (note !== undefined && note !== null) {
    if (typeof note !== 'string' || note === '') {
      throw protocolError('note 必须是非空字符串', 'note')
    }
    warnings.push(note)
  }
  const requested = requireOptionalIntegerField(response, 'requestedEdges')
  const completed = requireOptionalIntegerField(response, 'filletedEdges')
  if (
    warnings.length === 0 &&
    requested !== undefined &&
    completed !== undefined &&
    requested !== completed
  ) {
    warnings.push(`仅对 ${completed}/${requested} 条边倒圆角`)
  }
  const sewn = response['sewn']
  if (sewn !== undefined && typeof sewn !== 'boolean') {
    throw protocolError('sewn 必须是布尔值', 'sewn')
  }
  if (sewn === false && warnings.length === 0) {
    warnings.push(
      '缝合未得到水密壳（sewn:false）：开放输入按复合体返回，共享边未焊接，faceCount/valid 如实报告',
    )
  }
  return warnings
}

/** `brep.apply` / `brep.sew` / `brep.trim*` / `brep.chain` / `brep.restore` 的结果。 */
function brepResultOf(response: GeomModelResponse): GeoBrepResult {
  const volume = requireOptionalNumberField(response, 'volume')
  const warnings = brepWarningsOf(response)
  return {
    brepId: requireStringField(response, 'id'),
    kind: requireKind(response, GEO_BREP_RESULT_KINDS),
    ...(volume === undefined ? {} : { volume }),
    area: requireNumberField(response, 'area'),
    bounds: requireBounds(response),
    faceCount: requireIntegerField(response, 'faceCount'),
    valid: requireBooleanField(response, 'valid'),
    ...(warnings.length === 0 ? {} : { warnings }),
  }
}

/** 快照拓扑里的一条边：点列摊平 + 相邻面索引。 */
function readBrepEdgeInfo(value: unknown, field: string): GeoBrepEdgeInfo {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw protocolError(`${field} 必须是对象`, field)
  }
  const record = value as GeomModelResponse
  const points = flattenTriples(requireNumberTriples(record, 'points'))
  const raw = record['faceIndices']
  if (!Array.isArray(raw)) {
    throw protocolError(`${field}.faceIndices 必须是数组`, `${field}.faceIndices`)
  }
  const faceIndices = new Uint32Array(raw.length)
  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index]
    if (!isFiniteNumber(item) || !Number.isInteger(item) || item < 0) {
      throw protocolError(
        `${field}.faceIndices[${index}] 必须是非负整数`,
        `${field}.faceIndices`,
      )
    }
    faceIndices[index] = item
  }
  return { points, faceIndices }
}

/** 快照拓扑摘要（`brep.capture` 响应的 `topology` 字段）。 */
function readBrepTopology(response: GeomModelResponse): GeoBrepTopology {
  const value = response['topology']
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw protocolError('缺少 topology 对象', 'topology')
  }
  const record = value as GeomModelResponse
  const solid = requireBooleanField(record, 'solid')
  const faceAreas = requireNumberArray(record, 'faceAreas')
  const triangleCounts = requireNumberArray(record, 'faceTriangleCounts')
  if (triangleCounts.length !== faceAreas.length) {
    throw protocolError(
      `topology.faceTriangleCounts 长度 ${triangleCounts.length} 与 faceAreas 长度 ${faceAreas.length} 不一致`,
      'topology.faceTriangleCounts',
    )
  }
  for (const [index, count] of triangleCounts.entries()) {
    if (!Number.isInteger(count) || count < 0) {
      throw protocolError(
        `topology.faceTriangleCounts[${index}] 必须是非负整数`,
        'topology.faceTriangleCounts',
      )
    }
  }
  const rawEdges = record['edges']
  if (!Array.isArray(rawEdges)) {
    throw protocolError('topology.edges 必须是数组', 'topology.edges')
  }
  const edges = rawEdges.map((item, index) =>
    readBrepEdgeInfo(item, `topology.edges[${index}]`),
  )
  return { solid, faceAreas, faceTriangleCounts: triangleCounts, edges }
}

/** 快照响应里除网格之外的部分（网格要另外走一次 tessellate）。 */
interface BrepCapturePayload {
  readonly codec: GeoBrepCodec
  readonly data: string
  readonly topology: GeoBrepTopology
  readonly area: number
  readonly bounds: SolidBBox
  readonly valid: boolean
  readonly faceCount: number
  readonly edgeCount: number
  readonly vertexCount: number
}

/** `brep.capture` / `brep.capture_faces` 响应 → 快照载荷。 */
function capturePayloadOf(response: GeomModelResponse): BrepCapturePayload {
  const codec = requireStringField(response, 'codec')
  if (codec !== GEOM_BREP_CODEC && codec !== LEGACY_GEOM_BREP_CODEC) {
    throw protocolError(
      `brep.capture 返回 codec=${codec}，期望 ${GEOM_BREP_CODEC} / ${LEGACY_GEOM_BREP_CODEC}`,
      'codec',
    )
  }
  const rawData = response['data']
  let data: string
  if (typeof rawData === 'string' && rawData.length > 0) {
    data = rawData
  } else if (rawData !== null && typeof rawData === 'object' && !Array.isArray(rawData)) {
    data = JSON.stringify(rawData)
  } else {
    throw protocolError('data 必须是 JSON 对象或非空字符串', 'data')
  }
  return {
    codec,
    data,
    topology: readBrepTopology(response),
    area: requireNumberField(response, 'area'),
    bounds: requireBounds(response),
    valid: requireBooleanField(response, 'valid'),
    faceCount: requireIntegerField(response, 'faceCount'),
    edgeCount: requireIntegerField(response, 'edgeCount'),
    vertexCount: requireIntegerField(response, 'vertexCount'),
  }
}

/** 载荷 + 网格 → 契约快照（`data` 是 JSON 文本，契约要字节）。 */
function snapshotOf(
  payload: BrepCapturePayload,
  mesh: MeshData,
  meshFaceCount: number,
): GeoBrepSnapshot {
  validateGeometryMesh(mesh, meshFaceCount)
  // 快照的 `mesh` 契约要求"已含边折线"：body 的 `tessellate` 响应不带 `edges`，
  // 而快照拓扑摘要里有（同一条边折线、同一套面号）。只在网格没有边时补，
  // `brep.tessellate` / `surface.tessellate` 自己给边的路径保持原样。
  const withEdges: MeshData =
    mesh.edges.length === 0 && payload.topology.edges.length > 0
      ? {
          ...mesh,
          edges: payload.topology.edges.map((edge) => ({
            points: edge.points,
            faceIds: edge.faceIndices,
          })),
        }
      : mesh
  return {
    codec: payload.codec,
    data: new TextEncoder().encode(payload.data),
    topology: payload.topology,
    mesh: withEdges,
    area: payload.area,
    bounds: payload.bounds,
    valid: payload.valid,
    faceCount: payload.faceCount,
    edgeCount: payload.edgeCount,
    vertexCount: payload.vertexCount,
  }
}

/** `GeoBrepOp` → `brep.apply` 请求字段（白名单，不夹带调用方多余字段）。 */
function applyRequestFields(op: GeoBrepOp): Record<string, unknown> {
  const base = { id: op.bodyId, kind: op.kind }
  switch (op.kind) {
    case 'fillet':
      return { ...base, radius: op.radius }
    case 'chamfer':
      return { ...base, distance: op.distance }
    case 'shell':
      return {
        ...base,
        thickness: op.thickness,
        ...(op.faceIds === undefined ? {} : { faceIds: [...op.faceIds] }),
      }
    case 'offset':
      return { ...base, distance: op.distance }
    case 'thicken':
      return { ...base, thickness: op.thickness }
    case 'section':
      return { ...base, otherBodyId: op.otherBodyId }
  }
  // 类型上不可达；运行时调用方绕过类型时明确拒绝，而不是发一条没有 kind 的请求。
  const unknown = op as { readonly kind: unknown }
  throw solidError(
    'solid-invalid-parameter',
    `未知的 brep op kind：${String(unknown.kind)}`,
    'kind',
  )
}

function parseJsonObjectText(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text)
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // 非 JSON 对象（例如损坏快照测试），保留原始字符串交由服务端校验报错。
  }
  return undefined
}

/**
 * 链上 `brep` 底步骤的载荷：v2 优先传结构化 `data` 对象，否则透传 `dataBase64`。
 */
function chainBrepPayload(step: GeoBrepChainStep): Record<string, unknown> {
  if (step.type !== 'brep') {
    throw solidError('solid-invalid-parameter', '只有 brep 底步骤需要字节', 'steps')
  }
  const raw = step as unknown as {
    readonly dataBase64?: unknown
    readonly data?: unknown
  }
  if (raw.data !== null && typeof raw.data === 'object' && !(raw.data instanceof Uint8Array) && !Array.isArray(raw.data)) {
    return { type: step.type, codec: step.codec, data: raw.data }
  }
  let base64: string
  let text: string | undefined
  if (typeof raw.dataBase64 === 'string') {
    base64 = raw.dataBase64
    if (step.codec === GEOM_BREP_CODEC) {
      text = Buffer.from(base64, 'base64').toString('utf8')
    }
  } else if (raw.data instanceof Uint8Array) {
    base64 = encodeBase64(raw.data)
    if (step.codec === GEOM_BREP_CODEC) {
      text = new TextDecoder().decode(raw.data)
    }
  } else {
    throw solidError(
      'solid-invalid-parameter',
      'brep 底步骤缺少 dataBase64（或 Uint8Array 的 data）',
      'steps.dataBase64',
    )
  }
  if (text !== undefined) {
    const parsed = parseJsonObjectText(text)
    if (parsed !== undefined) {
      return { type: step.type, codec: step.codec, data: parsed }
    }
  }
  return { type: step.type, codec: step.codec, dataBase64: base64 }
}

/** `GeoBrepChainStep` → `brep.chain` 的步骤对象（字段名与协议 §11 一致）。 */
function chainStepFields(step: GeoBrepChainStep): Record<string, unknown> {
  switch (step.type) {
    case 'surface':
      return { type: step.type, spec: step.spec }
    case 'brep':
      return chainBrepPayload(step)
    case 'trim':
      return {
        type: step.type,
        keep: step.keep,
        cutters: step.cutters.map((cutter: GeoTrimCurveCutter) => ({
          points: cutter.points.map((point: Vec3) => [point[0], point[1], point[2]]),
        })),
      }
    case 'sew':
      return { type: step.type, sourceCount: step.sourceCount }
    case 'offset':
      return { type: step.type, distance: step.distance }
    case 'shell':
      return { type: step.type, thickness: step.thickness }
    case 'flip':
      return { type: step.type }
  }
  const unknown = step as { readonly type: unknown }
  throw solidError(
    'solid-invalid-parameter',
    `未知的链步骤类型：${String(unknown.type)}`,
    'steps.type',
  )
}

/**
 * `GeoBrepKernel` 的 geom 实现（协议 §10 快照 + §11 编辑 op）。
 *
 * 与 curve/surface/shape 共用同一个 `GeomModelSession`：`brep-N` 是 sidecar 进程内
 * 的独立 id 命名空间，绕过串行队列会让"哪条响应对应哪个请求"失去对位依据。
 *
 * `section`（bio 的"两实体交线"）走独立入口 `brep.section`（协议 §12）：结果是
 * 只含边/顶点的 Brep（`faceCount=0`、`area=0`、`volume` 缺席、`valid` 为内核
 * `Brep::validate` 的真实结果），不冒充实体，也不返回近似的截面面片。
 *
 * 快照的 `mesh` 不重复实现：`brep.capture` 只回 codec/字节/拓扑（协议 §10），
 * 显示网格另走既有 `brep.tessellate`（源是 `surface-N` 时走
 * `surface.tessellate`）。`capture_faces` 的结果不注册 `brep-N`，所以面级捕获
 * 先临时 `brep.restore` 一份再 tessellate，拿到网格后立即 dispose（源不变）。
 *
 * 结果与请求不完全一致时（部分圆角/非水密缝合），sidecar 的 `note` 与计数会进
 * `GeoBrepResult.warnings`，不静默丢弃。
 */
export class GeomBrepKernel implements GeoBrepKernel {
  readonly #session: GeomModelSession

  constructor(session: GeomModelSession) {
    this.#session = session
  }

  async applyGeoBrep(op: GeoBrepOp): Promise<GeoBrepResult> {
    // `section` 是 bio 的"两实体交线"，geom 侧有独立入口 `brep.section`
    // （协议 §12）：结果只含边/顶点，`faceCount=0`、`area=0`、`valid` 由内核
    // `Brep::validate` 判定；`volume` 缺席。其余 kind 仍走统一的 `brep.apply`。
    if (op.kind === 'section') {
      const response = await this.#session.request({
        op: 'brep.section',
        a: op.bodyId,
        b: op.otherBodyId,
      })
      return brepResultOf(response)
    }
    const response = await this.#session.request({
      op: 'brep.apply',
      ...applyRequestFields(op),
    })
    return brepResultOf(response)
  }

  async sewGeoSurfaces(
    surfaceIds: readonly GeoSurfaceId[],
    tolerance?: number,
  ): Promise<GeoBrepResult> {
    const response = await this.#session.request({
      op: 'brep.sew',
      surfaces: [...surfaceIds],
      ...(tolerance === undefined ? {} : { tolerance }),
    })
    return brepResultOf(response)
  }

  async trimGeoSurface(
    surfaceId: GeoSurfaceId,
    plane: GeoTrimPlane,
  ): Promise<GeoBrepResult> {
    const response = await this.#session.request({
      op: 'brep.trim',
      surface: surfaceId,
      plane: {
        origin: plane.origin,
        normal: plane.normal,
        keepSide: plane.keepSide,
      },
    })
    return brepResultOf(response)
  }

  async trimGeoSurfaceByCurves(
    surfaceId: GeoSurfaceId,
    cutters: readonly GeoTrimCurveCutter[],
    keep: GeoTrimCurveKeep,
  ): Promise<GeoBrepResult> {
    const response = await this.#session.request({
      op: 'brep.trim_by_curves',
      surface: surfaceId,
      cutters: cutters.map((cutter) => ({
        points: cutter.points.map((point) => [point[0], point[1], point[2]]),
      })),
      keep,
    })
    return brepResultOf(response)
  }

  async buildGeoSurfaceChain(steps: readonly GeoBrepChainStep[]): Promise<GeoBrepResult> {
    const response = await this.#session.request({
      op: 'brep.chain',
      steps: steps.map(chainStepFields),
    })
    return brepResultOf(response)
  }

  async captureGeoBrep(brepId: string): Promise<GeoBrepSnapshot> {
    const payload = capturePayloadOf(
      await this.#session.request({ op: 'brep.capture', id: brepId }),
    )
    // 网格另走一次 tessellate（按源 id 的命名空间分派）；源对象不被修改。
    const mesh = await this.#meshOfSource(brepId, payload.faceCount)
    return snapshotOf(payload, mesh, payload.faceCount)
  }

  async captureGeoSurface(surfaceId: GeoSurfaceId): Promise<GeoBrepSnapshot> {
    // 协议 §10 的 `brep.capture` 也接受 `surface-N`（并行任务）；网格走
    // `surface.tessellate`，与 `captureGeoBrep` 的 brep.tessellate 对应。
    const payload = capturePayloadOf(
      await this.#session.request({ op: 'brep.capture', id: surfaceId }),
    )
    const mesh = await this.#meshOfSource(surfaceId, payload.faceCount)
    return snapshotOf(payload, mesh, payload.faceCount)
  }

  async captureGeoBrepFace(brepId: string, faceId: number): Promise<GeoBrepSnapshot> {
    const payload = capturePayloadOf(
      await this.#session.request({
        op: 'brep.capture_faces',
        id: brepId,
        faces: [faceId],
      }),
    )
    return this.#snapshotMeshOf(payload)
  }

  async captureGeoBrepFaces(
    brepId: string,
    faceIds: readonly number[],
  ): Promise<GeoBrepSnapshot> {
    const payload = capturePayloadOf(
      await this.#session.request({
        op: 'brep.capture_faces',
        id: brepId,
        faces: [...faceIds],
      }),
    )
    return this.#snapshotMeshOf(payload)
  }

  async restoreGeoBrep(snapshot: GeoBrepSnapshot): Promise<GeoBrepResult> {
    // 先判 codec + data 形状：跨后端复用文档时给显式 422，不把别人的字节喂给
    // geom（文案与 wasm/native 共用 `bio-solid` 的纯函数）。
    const failure = brepSnapshotImportError(snapshot, GEOM_BREP_READABLE_CODECS)
    if (failure !== undefined) throw failure
    const text = new TextDecoder().decode(snapshot.data)
    const data: unknown = parseJsonObjectText(text) ?? text
    const response = await this.#session.request({
      op: 'brep.restore',
      codec: snapshot.codec,
      data,
    })
    return brepResultOf(response)
  }

  async tessellateGeoBrep(
    brepId: string,
    options?: TessellationOptions,
  ): Promise<GeoSurfaceTessellation> {
    const resolved = resolveTessellationOptions(options)
    if (!resolved.ok) throw resolved.error
    const response = await this.#session.request({
      op: 'brep.tessellate',
      id: brepId,
      options: { chord: resolved.value.chord },
      flat: true,
    })
    const mesh = readMesh(response)
    const faceCount = requireFaceCount(response)
    validateGeometryMesh(mesh, faceCount)
    const seamCount = requireOptionalNumberField(response, 'seamCount')
    if (seamCount !== undefined && (!Number.isInteger(seamCount) || seamCount < 0)) {
      throw protocolError('seamCount 必须是非负整数', 'seamCount')
    }
    return { mesh, faceCount, ...(seamCount === undefined ? {} : { seamCount }) }
  }

  async disposeGeoBrep(brepId: string): Promise<boolean> {
    const response = await this.#session.request({ op: 'brep.dispose', id: brepId })
    return requireBooleanField(response, 'freed')
  }

  /**
   * `capture_faces` 结果的显示网格。
   *
   * 该 op 只返回快照载荷、不注册 `brep-N`，所以没有可直接 tessellate 的 id。
   * 临时 restore 一份（codec 已经过 `capturePayloadOf` 校验）、tessellate 后
   * 无论成功失败都 dispose；源 brep 从未被修改。
   */
  async #snapshotMeshOf(payload: BrepCapturePayload): Promise<GeoBrepSnapshot> {
    const data: unknown = parseJsonObjectText(payload.data) ?? payload.data
    const restored = await this.#session.request({
      op: 'brep.restore',
      codec: payload.codec,
      data,
    })
    const id = requireStringField(restored, 'id')
    try {
      const mesh = await this.#meshOfSource(id, payload.faceCount)
      return snapshotOf(payload, mesh, payload.faceCount)
    } finally {
      await this.#session.request({ op: 'brep.dispose', id }).catch(() => undefined)
    }
  }

  /**
   * 按源 id 取显示网格：Phase 1 统一走 `tessellate`（带 `flat: true` 零重拍与
   * `includeEdges: true`），仍用 capture 响应的 `faceCount` 校验网格。
   */
  async #meshOfSource(id: string, faceCount: number): Promise<MeshData> {
    const response = await this.#session.request({
      op: 'tessellate',
      id,
      flat: true,
      includeEdges: true,
    })
    return readMeshWithFaceCount(response, faceCount)
  }
}
