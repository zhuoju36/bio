/**
 * 曲面只读分析（S5/P258）：`POST /api/geo/surface/analyze` 的决策与计算层。
 *
 * ## 为什么是"无状态 + 直接收网格"
 *
 * 文档曲面的网格已经由 `/api/geo/surface|brep` 的 tessellate 建好并缓存在客户端
 * 曲面会话里；分析只是对**这份网格**跑只读纯函数。若让服务端按 objectId 重新
 * 建面，会出现"分析用的是另一份三角化"的口径漂移，而且分析本身不该产生内核
 * 对象。因此请求体带 `mesh`（positions/indices），服务端只算纯几何、不留状态。
 *
 * ## 口径唯一
 *
 * 所有公式来自 `@building-in-one/bio-mesh`（曲率/拔模/统计）与 `sectionMeshByPlane`
 * （断面）；本模块只做请求校验 + JSON 序列化，不写第二套数值公式。因此曲面
 * 分析的数字与网格分析（`/api/mesh/analyze`）在**同一份网格**上必然一致。
 *
 * ## 只读
 *
 * 不写文档、不产生新 id、不改网格；HTTP 层只回分析结果。客户端把它画在覆盖
 * 层/面板上，与网格分析同一套只读语义。
 *
 * ## 拒绝策略
 *
 * 形状错误（网格缺字段、索引越界、未知 kind、拉拔方向为零、断面平面非法）一律
 * 400 `geo-invalid-parameter`，不装载任何 wasm、不猜默认值；`bio-mesh` 纯函数抛
 * 出的 `mesh-*` 错误按 `httpStatusOf` 映射（400/422），message 原样保留。
 */

import {
  analyzeMeshCurvature,
  analyzeMeshDraft,
  computeMeshStatistics,
  httpStatusOf as meshHttpStatusOf,
  messageOf,
  sectionMeshByPlane,
} from '@building-in-one/bio-mesh'
import type {
  MeshAnalysisInput,
  MeshCurvatureKind,
  MeshKernelError,
  MeshSectionPlane,
  Vec3,
} from '@building-in-one/bio-mesh'
import { DEFAULT_DRAFT_TOLERANCE_DEG, MESH_CURVATURE_KINDS } from '@building-in-one/bio-mesh'

import type { GeoShapeApiResponse } from './geo-shape-api.ts'

/** 曲面分析种类（断面单独一类，因为它返回线段而不是逐顶点/逐面值）。 */
export const SURFACE_ANALYSIS_KINDS = ['curvature', 'draft', 'section', 'statistics'] as const
export type SurfaceAnalysisKind = (typeof SURFACE_ANALYSIS_KINDS)[number]

/** HTTP 请求体上限：只保护"一眼就不是曲面网格"的畸形请求。 */
export const SURFACE_ANALYSIS_MAX_VERTICES = 1_000_000
/** 三角形数上限（与顶点上限同量级，避免 indices 单独绕过）。 */
export const SURFACE_ANALYSIS_MAX_TRIANGLES = 2_000_000

/** 一次曲面分析请求（解析后）。 */
export type SurfaceAnalysisRequest =
  | {
      readonly kind: 'curvature'
      readonly mesh: MeshAnalysisInput
      readonly curvature: MeshCurvatureKind
    }
  | {
      readonly kind: 'draft'
      readonly mesh: MeshAnalysisInput
      readonly direction: Vec3
      readonly toleranceDeg: number
    }
  | {
      readonly kind: 'section'
      readonly mesh: MeshAnalysisInput
      readonly plane: MeshSectionPlane
    }
  | {
      readonly kind: 'statistics'
      readonly mesh: MeshAnalysisInput
      readonly includeInertia: boolean
    }

type Parsed<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly response: GeoShapeApiResponse }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function badRequest(message: string, field?: string): GeoShapeApiResponse {
  const error: Record<string, unknown> = { code: 'geo-invalid-parameter', message }
  if (field !== undefined) error['field'] = field
  return { status: 400, body: { ok: false, error } }
}

function success(extra: Record<string, unknown>): GeoShapeApiResponse {
  return { status: 200, body: { ok: true, ...extra } }
}

/**
 * `mesh` 字段 → 只读网格输入。
 *
 * 只接受普通数组（JSON 里没有 TypedArray）。索引必须是整数且在顶点范围内：
 * 越界索引在 `bio-mesh` 里会被跳过，但在 HTTP 边界静默跳过会掩盖客户端 bug，
 * 所以这里显式 400。
 */
function parseMeshInput(value: unknown): Parsed<MeshAnalysisInput> {
  if (!isRecord(value)) {
    return { ok: false, response: badRequest('mesh 必须是 {positions, indices} 对象', 'mesh') }
  }
  const positions = value['positions']
  const indices = value['indices']
  if (!Array.isArray(positions) || positions.length === 0) {
    return {
      ok: false,
      response: badRequest('mesh.positions 必须是非空数字数组（每 3 个一个顶点）', 'mesh.positions'),
    }
  }
  if (positions.length % 3 !== 0) {
    return {
      ok: false,
      response: badRequest('mesh.positions 长度必须是 3 的倍数', 'mesh.positions'),
    }
  }
  const vertexCount = positions.length / 3
  if (vertexCount > SURFACE_ANALYSIS_MAX_VERTICES) {
    return {
      ok: false,
      response: badRequest(
        `网格顶点数 ${vertexCount} 超过上限 ${SURFACE_ANALYSIS_MAX_VERTICES}；请降低网格精度后重试`,
        'mesh.positions',
      ),
    }
  }
  for (let index = 0; index < positions.length; index += 1) {
    const entry = positions[index]
    if (typeof entry !== 'number' || !Number.isFinite(entry)) {
      return {
        ok: false,
        response: badRequest(
          `mesh.positions[${String(index)}] 必须是有限数值（收到 ${messageOf(entry)}）`,
          `mesh.positions[${String(index)}]`,
        ),
      }
    }
  }
  if (!Array.isArray(indices) || indices.length === 0) {
    return {
      ok: false,
      response: badRequest('mesh.indices 必须是非空整数数组（每 3 个一个三角形）', 'mesh.indices'),
    }
  }
  if (indices.length % 3 !== 0) {
    return { ok: false, response: badRequest('mesh.indices 长度必须是 3 的倍数', 'mesh.indices') }
  }
  const triangleCount = indices.length / 3
  if (triangleCount > SURFACE_ANALYSIS_MAX_TRIANGLES) {
    return {
      ok: false,
      response: badRequest(
        `网格三角形数 ${triangleCount} 超过上限 ${SURFACE_ANALYSIS_MAX_TRIANGLES}；请降低网格精度后重试`,
        'mesh.indices',
      ),
    }
  }
  for (let index = 0; index < indices.length; index += 1) {
    const entry = indices[index]
    if (typeof entry !== 'number' || !Number.isInteger(entry) || entry < 0) {
      return {
        ok: false,
        response: badRequest(
          `mesh.indices[${String(index)}] 必须是非负整数（收到 ${messageOf(entry)}）`,
          `mesh.indices[${String(index)}]`,
        ),
      }
    }
    if (entry >= vertexCount) {
      return {
        ok: false,
        response: badRequest(
          `mesh.indices[${String(index)}] = ${entry} 越界（顶点数 ${vertexCount}）`,
          `mesh.indices[${String(index)}]`,
        ),
      }
    }
  }
  return {
    ok: true,
    value: {
      positions: positions as number[],
      indices: indices as number[],
    },
  }
}

function parseVec3(value: unknown, field: string): Parsed<Vec3> {
  if (!Array.isArray(value) || value.length !== 3) {
    return { ok: false, response: badRequest(`${field} 必须是 3 个有限数值`, field) }
  }
  const [x, y, z] = value
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof z !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z)
  ) {
    return { ok: false, response: badRequest(`${field} 必须是 3 个有限数值`, field) }
  }
  return { ok: true, value: [x, y, z] }
}

/**
 * 解析请求体：`kind` 决定其余字段；缺省值在这里定（与网格分析同口径）。
 *
 * 缺省：`curvature` = `gaussian`；`draft` 拉拔 +Z、容差 0.5°；
 * `statistics` 带惯性矩；`section` 没有缺省平面（必须显式给，
 * "随便拿一个平面切"不是可解释的行为）。
 */
export function parseSurfaceAnalysisRequest(body: unknown): Parsed<SurfaceAnalysisRequest> {
  if (!isRecord(body)) {
    return {
      ok: false,
      response: badRequest('请求体必须是 JSON 对象 {kind, mesh, …}', 'body'),
    }
  }
  const mesh = parseMeshInput(body['mesh'])
  if (!mesh.ok) return mesh
  const kind = body['kind']
  if (!(SURFACE_ANALYSIS_KINDS as readonly string[]).includes(String(kind))) {
    return {
      ok: false,
      response: badRequest(
        `kind 必须是 ${SURFACE_ANALYSIS_KINDS.join(' / ')} 之一（实际是 ${String(kind)}）`,
        'kind',
      ),
    }
  }
  if (kind === 'curvature') {
    const raw = body['curvature']
    if (raw === undefined) {
      return { ok: true, value: { kind: 'curvature', mesh: mesh.value, curvature: 'gaussian' } }
    }
    if (typeof raw !== 'string' || !(MESH_CURVATURE_KINDS as readonly string[]).includes(raw)) {
      return {
        ok: false,
        response: badRequest(
          `curvature 必须是 ${MESH_CURVATURE_KINDS.join(' / ')} 之一（实际是 ${String(raw)}）`,
          'curvature',
        ),
      }
    }
    return {
      ok: true,
      value: { kind: 'curvature', mesh: mesh.value, curvature: raw as MeshCurvatureKind },
    }
  }
  if (kind === 'draft') {
    let direction: Vec3 = [0, 0, 1]
    if (body['direction'] !== undefined) {
      const parsed = parseVec3(body['direction'], 'direction')
      if (!parsed.ok) return parsed
      const [dx, dy, dz] = parsed.value
      if (!(Math.hypot(dx, dy, dz) > 0)) {
        return {
          ok: false,
          response: badRequest('direction 必须是非零向量（零向量无法定义拉拔方向）', 'direction'),
        }
      }
      direction = [dx, dy, dz]
    }
    let toleranceDeg = DEFAULT_DRAFT_TOLERANCE_DEG
    if (body['toleranceDeg'] !== undefined) {
      const raw = body['toleranceDeg']
      if (
        typeof raw !== 'number' ||
        !Number.isFinite(raw) ||
        raw < 0 ||
        raw > 90
      ) {
        return {
          ok: false,
          response: badRequest('toleranceDeg 必须是 0..90 的有限数（度）', 'toleranceDeg'),
        }
      }
      toleranceDeg = raw
    }
    return {
      ok: true,
      value: { kind: 'draft', mesh: mesh.value, direction, toleranceDeg },
    }
  }
  if (kind === 'section') {
    const plane = body['plane']
    if (!isRecord(plane)) {
      return {
        ok: false,
        response: badRequest('section 需要 plane: {origin, normal}', 'plane'),
      }
    }
    const origin = parseVec3(plane['origin'], 'plane.origin')
    if (!origin.ok) return origin
    const normal = parseVec3(plane['normal'], 'plane.normal')
    if (!normal.ok) return normal
    const [nx, ny, nz] = normal.value
    if (!(Math.hypot(nx, ny, nz) > 0)) {
      return {
        ok: false,
        response: badRequest('plane.normal 必须是非零向量（零法线无法定义断面）', 'plane.normal'),
      }
    }
    return {
      ok: true,
      value: {
        kind: 'section',
        mesh: mesh.value,
        plane: { origin: origin.value, normal: normal.value },
      },
    }
  }
  const raw = body['includeInertia']
  if (raw !== undefined && typeof raw !== 'boolean') {
    return { ok: false, response: badRequest('includeInertia 必须是布尔值', 'includeInertia') }
  }
  return {
    ok: true,
    value: { kind: 'statistics', mesh: mesh.value, includeInertia: raw !== false },
  }
}

/**
 * 跑一次分析并序列化成 JSON。
 *
 * `values` 是 `Float32Array`：JSON 没有类型化数组，直接序列化会变成
 * `{"0":…}` 对象，所以逐项转普通数组（与网格分析同一处理）。
 */
export function runSurfaceAnalysis(request: SurfaceAnalysisRequest): Record<string, unknown> {
  if (request.kind === 'curvature') {
    const analysis = analyzeMeshCurvature(request.mesh, request.curvature)
    return {
      kind: 'curvature',
      curvature: analysis.kind,
      vertexCount: analysis.vertexCount,
      triangleCount: analysis.triangleCount,
      values: Array.from(analysis.values),
      min: analysis.min,
      max: analysis.max,
      mean: analysis.mean,
      boundaryVertices: analysis.boundaryVertices,
      interiorVertices: analysis.interiorVertices,
      totalAngleDefect: analysis.totalAngleDefect,
    }
  }
  if (request.kind === 'draft') {
    const analysis = analyzeMeshDraft(request.mesh, request.direction, request.toleranceDeg)
    return {
      kind: 'draft',
      direction: analysis.direction,
      faceCount: analysis.faceCount,
      values: Array.from(analysis.values),
      min: analysis.min,
      max: analysis.max,
      mean: analysis.mean,
      undercutFaces: analysis.undercutFaces,
      verticalFaces: analysis.verticalFaces,
      horizontalFaces: analysis.horizontalFaces,
      degenerateFaces: analysis.degenerateFaces,
      toleranceDeg: analysis.toleranceDeg,
    }
  }
  if (request.kind === 'section') {
    const analysis = sectionMeshByPlane(request.mesh, request.plane)
    return {
      kind: 'section',
      plane: analysis.plane,
      segmentCount: analysis.segmentCount,
      pointCount: analysis.pointCount,
      totalLength: analysis.totalLength,
      segments: Array.from(analysis.segments),
      closedLoopCount: analysis.closedLoopCount,
      openChainCount: analysis.openChainCount,
      coplanarTriangles: analysis.coplanarTriangles,
      bounds: analysis.bounds,
    }
  }
  const analysis = computeMeshStatistics(request.mesh, {
    includeInertia: request.includeInertia,
  })
  return { kind: 'statistics', ...analysis }
}

/** 纯函数错误 → HTTP 帧（`bio-mesh` 的错误码映射由它自己决定）。 */
export function analysisFailure(error: unknown): GeoShapeApiResponse {
  if (
    error !== null &&
    typeof error === 'object' &&
    typeof (error as MeshKernelError).code === 'string' &&
    typeof (error as MeshKernelError).message === 'string'
  ) {
    const failure = error as MeshKernelError
    return { status: meshHttpStatusOf(failure.code), body: { ok: false, error: failure } }
  }
  return {
    status: 422,
    body: {
      ok: false,
      error: {
        code: 'mesh-operation-failed',
        message: `曲面分析失败：${messageOf(error)}`,
      },
    },
  }
}

/**
 * HTTP 适配：`POST /api/geo/surface/analyze` 的完整决策。
 *
 * `server.ts` 只需 `json(response, result.status, result.body)`。
 */
export function surfaceAnalysisResponse(body: unknown): GeoShapeApiResponse {
  const parsed = parseSurfaceAnalysisRequest(body)
  if (!parsed.ok) return parsed.response
  try {
    return success({ analysis: runSurfaceAnalysis(parsed.value) })
  } catch (error) {
    return analysisFailure(error)
  }
}
