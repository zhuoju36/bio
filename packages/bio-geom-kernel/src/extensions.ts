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
  MeshData,
  SolidRay,
  TessellationOptions,
  Vec3,
} from '@building-in-one/bio-solid'

import { GEO_CURVE_KINDS, GEO_SHAPE_KINDS, GEO_SURFACE_KINDS } from '@building-in-one/bio-solid'

import {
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
 * `GeoCurveKernel` 的 geom 实现。
 *
 * 无本地 id 表：曲线 id 由 sidecar 分配并持久化在它的会话里；本层只把请求
 * 原样发过去。进程崩溃后 sidecar 表丢失，旧 id 会得到 `curve-not-found`
 * （契约语义：会话对象随进程消失）。
 */
export class GeomCurveKernel implements GeoCurveKernel {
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
