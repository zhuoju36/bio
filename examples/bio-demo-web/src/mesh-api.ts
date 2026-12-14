/**
 * `/api/mesh/*` 的请求处理层：**纯函数 + `MeshKernel`**，不碰 request / response。
 *
 * 与 `src/geo-brep-api.ts` / `src/geo-surface-api.ts` 同一定位：HTTP 帧只是传输细节，
 * 真正会出错的决策是"这份网格能不能进内核"、"内核错误该映射成几"。放在可单测的
 * 函数里，`server.ts` 只做 cad3d 门禁、懒加载单例与读 body / 写帧。
 *
 * 路由（M5a；所有产网格的操作都返回**新** `meshId`，源网格保留）：
 *
 * | 方法 + 路径 | 内核调用 |
 * |---|---|
 * | `POST /api/mesh` | `createMesh`（base64 或 positions/indices 数组） |
 * | `POST /api/mesh/boolean` | `boolean(op, a, b)`（`a`/`b` 是 meshId；M3 起带水密统计） |
 * | `POST /api/mesh/split` | `split(meshId, plane, {cap})`（M3 平面切成两侧） |
 * | `POST /api/mesh/trim` | `trim(meshId, {mode:'plane'\|'boundary',...})`（M3 平面/边界修剪） |
 * | `POST /api/mesh/join` | `join(meshIds, {tolerance})`（M3 多网格拼接/焊接） |
 * | `POST /api/mesh/extract-edges` | `extractEdges(meshId, {boundary,feature,angleDeg})`（M3 只读） |
 * | `POST /api/mesh/simplify` | `simplify(meshId, options)`（M2 按比例或**目标面数**减面） |
 * | `POST /api/mesh/smooth` | `smooth(meshId, options)`（M2 Laplacian / Taubin 平滑） |
 * | `POST /api/mesh/remesh` | `remesh(meshId, options)`（M5c/M2 各向同性，按边长或目标面数） |
 * | `POST /api/mesh/repair` | `repair(meshId)` |
 * | `POST /api/mesh/weld` | `weld(meshId, {tolerance, angleDeg})`（M1 按角度焊接） |
 * | `POST /api/mesh/unweld` | `unweld(meshId, {mode, angleDeg, edges})`（M1 拆分） |
 * | `POST /api/mesh/cleanup` | `cleanup(meshId)`（M1 删退化/重复面） |
 * | `POST /api/mesh/normals` | `normals(meshId, mode)`（M1 unify / flip） |
 * | `POST /api/mesh/fill-holes` | `fillHoles(meshId, {maxBoundaryEdges})`（M1 补小洞） |
 * | `POST /api/mesh/boundary` | `boundary(meshId)`（M1 边界边/边界环，只读） |
 * | `POST /api/mesh/analyze` | `analyze` 分析：曲率/拔模/统计/边（M5，只读） |
 * | `POST /api/mesh/measure` | `measure(meshId)` |
 * | `POST /api/mesh/export` | `exportMesh(meshId, format)` → base64 |
 * | `POST /api/mesh/import` | `importMesh(format, bytes)` |
 * | `POST /api/mesh/read` | `readMesh(meshId)`（M5b UI 渲染用） |
 * | `POST /api/mesh/dispose` | `disposeMesh(meshId)` |
 *
 * 校验分工：
 *
 *  1. **请求形状**（body 不是对象、缺 `meshId`、网格三件套缺一、未知 `op`/`format`）
 *     由本模块判，错误族统一是 `mesh-*`；内核不存在 mesh 报 `mesh-not-found`（404）；
 *  2. **结构合法性**只用 `bio-mesh` 的纯函数与内核的同一套校验器：
 *     `buildMeshData` 判长度/索引/有限数，`kernel.createMesh` 再过一遍
 *     `validateMeshData`——不存在"HTTP 一套、内核一套"的口径漂移；
 *  3. **内核错误**原样保留 `mesh-*` code，状态码只由 `bio-mesh` 的 `httpStatusOf`
 *     决定。`mesh-unavailable`（wasm 装载失败，503）与 `mesh-too-large`（413）是
 *     **HTTP 边界**才有的两个码，不在内核契约里：前者是部署/装载问题，后者是传输
 *     上限（与 P176 的 `GEO_MESH_MAX_BYTES` 同一个 16 MB）。
 *
 * 单网格上限：positions + indices + normals 解码后合计 ≤ 16 MB（与 P176 文档层一致）。
 * base64 先按字符数估解码后字节，超限不再解码；数组输入按 `length × 4` 计。
 *
 * wasm 装载：内核由调用方注入（`server.ts` 传 `createManifoldMeshKernel` 的懒加载
 * 单例，测试传假内核 / 已装载的真内核）。装载失败不缓存，修好部署后下一次请求可重试。
 */

import { isRecord } from '@building-in-one/bio-core'
import { decodeBase64, encodeBase64 } from '@building-in-one/bio-solid'
import {
  DEFAULT_DRAFT_TOLERANCE_DEG,
  MAX_FILL_EDGES,
  MESH_BOOLEAN_OPS,
  MESH_CURVATURE_KINDS,
  MESH_FORMATS,
  MESH_KEEP_SIDES,
  MESH_NORMAL_MODES,
  MESH_SMOOTH_METHODS,
  MESH_UNWELD_MODES,
  analyzeMeshCurvature,
  analyzeMeshDraft,
  analyzeMeshEdges,
  buildMeshData,
  computeMeshStatistics,
  triangulateQuadMesh,
  errorFromUnknown,
  httpStatusOf,
  messageOf,
} from '@building-in-one/bio-mesh'
import type {
  AutoRemesherQuadRemeshResult,
  FillHolesOptions,
  MeshBooleanOp,
  MeshCurvatureKind,
  MeshData,
  MeshEdgeExtractionOptions,
  MeshFormat,
  MeshId,
  MeshKeepSide,
  MeshKernel,
  MeshNormalMode,
  MeshPlane,
  MeshSmoothMethod,
  MeshSplitOptions,
  MeshTrimOptions,
  MeshUnweldMode,
  QuadMeshData,
  RemeshOptions,
  SimplifyOptions,
  SmoothOptions,
  UnweldOptions,
  Vec3,
  WeldOptions,
} from '@building-in-one/bio-mesh'
import { GEO_MESH_MAX_BYTES, decodeMeshBase64 } from '@building-in-one/bio-geo'

import { meshToJson } from './geo-shape-api.ts'
import type { GeoShapeApiResponse } from './geo-shape-api.ts'
import { apiBadRequest, apiSuccess } from './http-reply.ts'
import type { QuadRemeshBackendProvider } from './quadremesh-wasm.ts'

/**
 * 一次路由判定的结果：`server.ts` 只把它写进 `json(response, status, body)`。
 *
 * 直接复用 shape 路由的响应类型：所有内核路由的信封相同
 * （`{status, body}` 里放 `{ok:true,...}` / `{ok:false,error}`）。
 */
export type MeshApiResponse = GeoShapeApiResponse

/** 本路由的路径前缀（`server.ts` 与路由判定共用，避免两处字符串漂移）。 */
export const MESH_PATH = '/api/mesh'

/** 网格路由的动作（与内核方法一一对应；`export` / `import` 是 URL 段，不是标识符）。 */
export type MeshAction =
  | 'create'
  | 'boolean'
  | 'split'
  | 'trim'
  | 'join'
  | 'extract-edges'
  | 'simplify'
  | 'smooth'
  | 'remesh'
  | 'quadremesh'
  | 'repair'
  | 'weld'
  | 'unweld'
  | 'cleanup'
  | 'normals'
  | 'fill-holes'
  | 'boundary'
  | 'analyze'
  | 'measure'
  | 'export'
  | 'import'
  | 'read'
  | 'dispose'

/**
 * 懒加载单例：第一次网格请求才装载 wasm。
 *
 * 装载失败**不缓存**：缺包/缺 wasm 是部署问题，修好后重新请求即可；缓存失败会让
 * 运维必须重启进程。成功后所有请求共享同一个内核（网格 id 才有意义）。
 */
export interface MeshKernelProvider {
  get(): Promise<MeshKernel>
}

/** 把"创建内核"的函数包成懒加载单例（`server.ts` 传真实工厂；测试可传假内核）。 */
export function createLazyMeshKernel(load: () => Promise<MeshKernel>): MeshKernelProvider {
  let pending: Promise<MeshKernel> | undefined
  return {
    get(): Promise<MeshKernel> {
      if (pending === undefined) {
        const attempt = load().catch((error: unknown) => {
          // 只清掉自己这一次的失败，避免把随后一次成功装载的 promise 覆盖掉。
          if (pending === attempt) pending = undefined
          throw error
        })
        pending = attempt
      }
      return pending
    },
  }
}

/**
 * 网格服务：一个实例 = 一个内核会话。
 *
 * 内核由 {@link MeshKernelProvider} 提供，服务本身不缓存 mesh id：网格生命周期归
 * 内核（`disposeMesh`），HTTP 层再存一份会在内核重建后失配。
 */
export interface MeshService {
  create(body: unknown): Promise<MeshApiResponse>
  boolean(body: unknown): Promise<MeshApiResponse>
  split(body: unknown): Promise<MeshApiResponse>
  trim(body: unknown): Promise<MeshApiResponse>
  join(body: unknown): Promise<MeshApiResponse>
  extractEdges(body: unknown): Promise<MeshApiResponse>
  simplify(body: unknown): Promise<MeshApiResponse>
  smooth(body: unknown): Promise<MeshApiResponse>
  remesh(body: unknown): Promise<MeshApiResponse>
  quadremesh(body: unknown): Promise<MeshApiResponse>
  repair(body: unknown): Promise<MeshApiResponse>
  weld(body: unknown): Promise<MeshApiResponse>
  unweld(body: unknown): Promise<MeshApiResponse>
  cleanup(body: unknown): Promise<MeshApiResponse>
  normals(body: unknown): Promise<MeshApiResponse>
  fillHoles(body: unknown): Promise<MeshApiResponse>
  boundary(body: unknown): Promise<MeshApiResponse>
  analyze(body: unknown): Promise<MeshApiResponse>
  measure(body: unknown): Promise<MeshApiResponse>
  exportMesh(body: unknown): Promise<MeshApiResponse>
  importMesh(body: unknown): Promise<MeshApiResponse>
  read(body: unknown): Promise<MeshApiResponse>
  dispose(body: unknown): Promise<MeshApiResponse>
}

type Parsed<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly response: MeshApiResponse }

function badRequest(message: string, field?: string): MeshApiResponse {
  return apiBadRequest('mesh-invalid-parameter', message, field)
}

const success = apiSuccess

/**
 * 内核错误 → HTTP 帧。
 *
 * 非契约异常（wasm 之外的裸 `Error`、字符串）统一收敛成 `mesh-operation-failed`
 * （422）：请求本身合法，失败在服务端。
 */
function kernelFailure(error: unknown): MeshApiResponse {
  const failure = errorFromUnknown(error, 'mesh-operation-failed', '网格操作失败')
  return { status: httpStatusOf(failure.code), body: { ok: false, error: failure } }
}

/** 16 MB 上限（解码后字节）→ 413。HTTP 边界码，不在 `MESH_ERROR_CODES` 里。 */
function tooLarge(bytes: number): MeshApiResponse {
  return {
    status: 413,
    body: {
      ok: false,
      error: {
        code: 'mesh-too-large',
        message:
          `网格解码后 ${bytes} 字节超过单网格上限 ${GEO_MESH_MAX_BYTES} 字节` +
          '（positions + indices + normals；请减面或拆成多个网格）。',
      },
    },
  }
}

/**
 * 内核不可用 → 503。
 *
 * 只用于 {@link MeshKernelProvider.get} 失败（wasm 装载失败/缺包）；内核方法自己抛的
 * 错误仍走 {@link kernelFailure}——不能把"请求坏了"伪装成"部署坏了"。
 */
function unavailable(error: unknown): MeshApiResponse {
  const detail = errorFromUnknown(error, 'mesh-operation-failed', '网格内核不可用').message
  return {
    status: 503,
    body: {
      ok: false,
      error: { code: 'mesh-unavailable', message: `网格内核不可用：${detail}` },
    },
  }
}

/**
 * 网格三件套 → `MeshData`。
 *
 * 两种输入形态二选一：base64（浏览器/文档）或普通数字数组（脚本/测试）。
 * 同时给两种会报 400 而不是静默取一种——否则调用方无法知道哪份数据被忽略了。
 */
function parseMeshInput(body: Record<string, unknown>): Parsed<MeshData> {
  const hasBase64 =
    body['positionsBase64'] !== undefined ||
    body['indicesBase64'] !== undefined ||
    body['normalsBase64'] !== undefined
  const hasArrays =
    body['positions'] !== undefined ||
    body['indices'] !== undefined ||
    body['normals'] !== undefined
  if (hasBase64 && hasArrays) {
    return {
      ok: false,
      response: badRequest(
        '网格只接受一种形态：positionsBase64 / indicesBase64（可带 normalsBase64），' +
          '或 positions / indices / normals 数字数组',
        'positionsBase64',
      ),
    }
  }
  if (hasBase64) return parseBase64Mesh(body)
  if (hasArrays) return parseArrayMesh(body)
  return {
    ok: false,
    response: badRequest(
      '缺少网格数据：positionsBase64 + indicesBase64，或 positions + indices 数字数组',
      'positionsBase64',
    ),
  }
}

/**
 * base64 字符数 → 解码后字节的上界（`n × 3 / 4`）。
 *
 * 只用于**解码前**的 413 判断：非法 padding 等细节由 `decodeMeshBase64` 判。上取整
 * 多算 3 字节无所谓——真正的上限在解码后再按 `byteLength` 精确判一次。
 */
function approximateDecodedBytes(parts: readonly (string | undefined)[]): number {
  let total = 0
  for (const part of parts) {
    if (part === undefined) continue
    total += Math.ceil((part.length * 3) / 4)
  }
  return total
}

function parseBase64Mesh(body: Record<string, unknown>): Parsed<MeshData> {
  const positionsBase64 = body['positionsBase64']
  if (typeof positionsBase64 !== 'string') {
    return {
      ok: false,
      response: badRequest('缺少 positionsBase64（Float32Array 小端字节的 base64）', 'positionsBase64'),
    }
  }
  const indicesBase64 = body['indicesBase64']
  if (typeof indicesBase64 !== 'string') {
    return {
      ok: false,
      response: badRequest('缺少 indicesBase64（Uint32Array 小端字节的 base64）', 'indicesBase64'),
    }
  }
  const normalsBase64 = body['normalsBase64']
  if (normalsBase64 !== undefined && typeof normalsBase64 !== 'string') {
    return {
      ok: false,
      response: badRequest('normalsBase64 必须是 base64 字符串', 'normalsBase64'),
    }
  }
  const approximate = approximateDecodedBytes([positionsBase64, indicesBase64, normalsBase64])
  if (approximate > GEO_MESH_MAX_BYTES) return { ok: false, response: tooLarge(approximate) }

  const decoded =
    normalsBase64 === undefined
      ? decodeMeshBase64(positionsBase64, indicesBase64)
      : decodeMeshBase64(positionsBase64, indicesBase64, normalsBase64)
  if (decoded === undefined) {
    return {
      ok: false,
      response: badRequest(
        'positionsBase64 / indicesBase64 / normalsBase64 不是合法 base64，' +
          '或解码后字节长度不是 4 的倍数',
        'positionsBase64',
      ),
    }
  }
  const totalBytes =
    decoded.positions.byteLength +
    decoded.indices.byteLength +
    (decoded.normals?.byteLength ?? 0)
  if (totalBytes > GEO_MESH_MAX_BYTES) return { ok: false, response: tooLarge(totalBytes) }

  try {
    const base = buildMeshData(decoded.positions, decoded.indices)
    if (decoded.normals === undefined) return { ok: true, value: base }
    if (decoded.normals.length !== decoded.positions.length) {
      return {
        ok: false,
        response: badRequest(
          `normals 长度 ${decoded.normals.length} ≠ positions 长度 ${decoded.positions.length}`,
          'normalsBase64',
        ),
      }
    }
    return { ok: true, value: { ...base, normals: decoded.normals } }
  } catch (error) {
    // buildMeshData 以 `mesh-invalid-parameter` 拒绝（长度/越界/非有限数），映射 400。
    return { ok: false, response: kernelFailure(error) }
  }
}

function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'number')
}

function parseArrayMesh(body: Record<string, unknown>): Parsed<MeshData> {
  const positions = body['positions']
  if (!isNumberArray(positions)) {
    return {
      ok: false,
      response: badRequest('positions 必须是数字数组（每 3 个数一个顶点，单位米）', 'positions'),
    }
  }
  const indices = body['indices']
  if (!isNumberArray(indices)) {
    return {
      ok: false,
      response: badRequest('indices 必须是数字数组（每 3 个数一个三角形）', 'indices'),
    }
  }
  const normals = body['normals']
  if (normals !== undefined && !isNumberArray(normals)) {
    return {
      ok: false,
      response: badRequest('normals 必须是数字数组', 'normals'),
    }
  }
  const bytes =
    positions.length * 4 + indices.length * 4 + (normals === undefined ? 0 : normals.length * 4)
  if (bytes > GEO_MESH_MAX_BYTES) return { ok: false, response: tooLarge(bytes) }
  if (normals !== undefined && normals.length !== positions.length) {
    return {
      ok: false,
      response: badRequest(
        `normals 长度 ${normals.length} ≠ positions 长度 ${positions.length}`,
        'normals',
      ),
    }
  }
  try {
    const base = buildMeshData(positions, indices)
    return {
      ok: true,
      value: normals === undefined ? base : { ...base, normals: Float32Array.from(normals) },
    }
  } catch (error) {
    return { ok: false, response: kernelFailure(error) }
  }
}

/** `meshId`：非空字符串。存在性由内核查（不存在报 `mesh-not-found` → 404）。 */
function parseMeshId(body: Record<string, unknown>, field = 'meshId'): Parsed<string> {
  const value = body[field]
  if (typeof value !== 'string' || value.length === 0) {
    return {
      ok: false,
      response: badRequest(`缺少 ${field}（网格是非空字符串 id，例如 mesh-0）`, field),
    }
  }
  return { ok: true, value }
}

/** 布尔运算：先按白名单收窄，未知 op 回 400（而不是让内核做一次无意义调用）。 */
function parseBooleanOp(body: Record<string, unknown>): Parsed<MeshBooleanOp> {
  const value = body['op']
  if (typeof value !== 'string' || !(MESH_BOOLEAN_OPS as readonly string[]).includes(value)) {
    return {
      ok: false,
      response: badRequest(
        `op 必须是 ${MESH_BOOLEAN_OPS.join(' / ')} 之一（实际是 ${String(value)}）`,
        'op',
      ),
    }
  }
  // 断言安全的理由：上面已按 MESH_BOOLEAN_OPS 白名单收窄。
  return { ok: true, value: value as MeshBooleanOp }
}

/* ─────────────────────── M3/P250：切割 / 修剪 / 合并 / 边线 ─────────────────────── */

/** 三个有限数字组成的坐标/向量；缺字段与坏形状都给精确 field。 */
function parseVec3Field(value: unknown, field: string): Parsed<MeshPlane['origin']> {
  if (value === undefined) {
    return { ok: false, response: badRequest(`缺少 ${field}（三个有限数字组成的数组）`, field) }
  }
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    !value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
  ) {
    return {
      ok: false,
      response: badRequest(`${field} 必须是三个有限数字组成的数组 [x, y, z]`, field),
    }
  }
  return { ok: true, value: [value[0], value[1], value[2]] }
}

/**
 * 切割/修剪平面：`{origin, normal}`。
 *
 * 零法线在 HTTP 边界就拒绝（400）：它无法定义保留侧，内核纯函数也会拒绝，
 * 但坏请求不该先装载 wasm。单位化交给内核（HTTP 不复制数值逻辑）。
 */
function parsePlane(body: Record<string, unknown>, field = 'plane'): Parsed<MeshPlane> {
  const raw = body[field]
  if (raw === undefined) {
    return { ok: false, response: badRequest(`缺少 ${field}（origin + normal）`, field) }
  }
  if (!isRecord(raw)) {
    return { ok: false, response: badRequest(`${field} 必须是 {origin, normal} 对象`, field) }
  }
  const origin = parseVec3Field(raw['origin'], `${field}.origin`)
  if (!origin.ok) return origin
  const normal = parseVec3Field(raw['normal'], `${field}.normal`)
  if (!normal.ok) return normal
  const length = Math.hypot(normal.value[0], normal.value[1], normal.value[2])
  if (!(length > 0)) {
    return {
      ok: false,
      response: badRequest(`${field}.normal 必须是非零向量（零法线无法定义保留侧）`, `${field}.normal`),
    }
  }
  return { ok: true, value: { origin: origin.value, normal: normal.value } }
}

/** 可选非负有限数（米）。缺省合法；给错形状/负值 400。 */
function parseOptionalTolerance(
  body: Record<string, unknown>,
  field = 'tolerance',
): Parsed<number | undefined> {
  const value = body[field]
  if (value === undefined) return { ok: true, value: undefined }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return {
      ok: false,
      response: badRequest(`${field} 必须是非负有限数（米，0 = 只合并完全重合点）`, field),
    }
  }
  return { ok: true, value }
}

/** 可选布尔开关；缺省合法。 */
function parseOptionalBoolean(
  body: Record<string, unknown>,
  field: string,
): Parsed<boolean | undefined> {
  const value = body[field]
  if (value === undefined) return { ok: true, value: undefined }
  if (typeof value !== 'boolean') {
    return { ok: false, response: badRequest(`${field} 必须是布尔值`, field) }
  }
  return { ok: true, value }
}

/** 平面修剪保留侧白名单。 */
function parseKeepSide(body: Record<string, unknown>): Parsed<MeshKeepSide | undefined> {
  const value = body['keepSide']
  if (value === undefined) return { ok: true, value: undefined }
  if (typeof value !== 'string' || !(MESH_KEEP_SIDES as readonly string[]).includes(value)) {
    return {
      ok: false,
      response: badRequest(
        `keepSide 必须是 ${MESH_KEEP_SIDES.join(' / ')} 之一（实际是 ${String(value)}）`,
        'keepSide',
      ),
    }
  }
  return { ok: true, value: value as MeshKeepSide }
}

/** 平面切割参数：`cap` / `tolerance` 都是可选的。 */
function parseSplitOptions(body: Record<string, unknown>): Parsed<MeshSplitOptions> {
  const cap = parseOptionalBoolean(body, 'cap')
  if (!cap.ok) return cap
  const tolerance = parseOptionalTolerance(body)
  if (!tolerance.ok) return tolerance
  const options: { cap?: boolean; tolerance?: number } = {}
  if (cap.value !== undefined) options.cap = cap.value
  if (tolerance.value !== undefined) options.tolerance = tolerance.value
  return { ok: true, value: options }
}

/** 修剪参数：`mode` 缺省 plane；plane 模式要 plane，boundary 模式要闭合折线。 */
function parseTrimOptions(body: Record<string, unknown>): Parsed<MeshTrimOptions> {
  const rawMode = body['mode'] === undefined ? 'plane' : body['mode']
  if (rawMode !== 'plane' && rawMode !== 'boundary') {
    return {
      ok: false,
      response: badRequest(
        `mode 必须是 plane / boundary 之一（实际是 ${String(rawMode)}）`,
        'mode',
      ),
    }
  }
  if (rawMode === 'plane') {
    if (body['boundary'] !== undefined) {
      return {
        ok: false,
        response: badRequest(
          'plane 模式不接受 boundary；按边界修剪请给 mode:"boundary"',
          'boundary',
        ),
      }
    }
    const plane = parsePlane(body)
    if (!plane.ok) return plane
    const keepSide = parseKeepSide(body)
    if (!keepSide.ok) return keepSide
    const cap = parseOptionalBoolean(body, 'cap')
    if (!cap.ok) return cap
    const tolerance = parseOptionalTolerance(body)
    if (!tolerance.ok) return tolerance
    const options: {
      mode: 'plane'
      plane: MeshPlane
      keepSide?: MeshKeepSide
      cap?: boolean
      tolerance?: number
    } = { mode: 'plane', plane: plane.value }
    if (keepSide.value !== undefined) options.keepSide = keepSide.value
    if (cap.value !== undefined) options.cap = cap.value
    if (tolerance.value !== undefined) options.tolerance = tolerance.value
    return { ok: true, value: options }
  }
  if (body['plane'] !== undefined) {
    return {
      ok: false,
      response: badRequest(
        'boundary 模式不接受 plane；按平面修剪请给 mode:"plane"',
        'plane',
      ),
    }
  }
  const raw = body['boundary']
  if (!isRecord(raw)) {
    return {
      ok: false,
      response: badRequest(
        'boundary 模式需要 boundary:{points:[[x,y,z],...], closed:true}',
        'boundary',
      ),
    }
  }
  const points = raw['points']
  if (!Array.isArray(points) || points.length < 3) {
    return {
      ok: false,
      response: badRequest('boundary.points 至少需要 3 个点', 'boundary.points'),
    }
  }
  const parsedPoints: MeshPlane['origin'][] = []
  for (let index = 0; index < points.length; index += 1) {
    const point = parseVec3Field(points[index], `boundary.points[${index}]`)
    if (!point.ok) return point
    parsedPoints.push(point.value)
  }
  if (raw['closed'] !== true) {
    return {
      ok: false,
      response: badRequest('按边界修剪需要闭合折线（closed:true）', 'boundary.closed'),
    }
  }
  const keepInside = parseOptionalBoolean(body, 'keepInside')
  if (!keepInside.ok) return keepInside
  const options: {
    mode: 'boundary'
    boundary: { points: MeshPlane['origin'][]; closed: boolean }
    keepInside?: boolean
  } = {
    mode: 'boundary',
    boundary: { points: parsedPoints, closed: true },
  }
  if (keepInside.value !== undefined) options.keepInside = keepInside.value
  return { ok: true, value: options }
}

/** 合并请求：至少 2 个互不相同的非空 meshId。 */
function parseJoinIds(body: Record<string, unknown>): Parsed<readonly MeshId[]> {
  const value = body['meshIds']
  if (!Array.isArray(value) || value.length < 2) {
    return {
      ok: false,
      response: badRequest(
        `meshIds 至少需要 2 个网格 id（实际是 ${Array.isArray(value) ? value.length : 0} 个）`,
        'meshIds',
      ),
    }
  }
  const ids: MeshId[] = []
  const seen = new Set<string>()
  for (let index = 0; index < value.length; index += 1) {
    const id = value[index]
    if (typeof id !== 'string' || id === '') {
      return {
        ok: false,
        response: badRequest(`meshIds[${index}] 必须是非空字符串`, `meshIds[${index}]`),
      }
    }
    if (seen.has(id)) {
      return {
        ok: false,
        response: badRequest(`meshIds 里重复出现 ${id}`, 'meshIds'),
      }
    }
    seen.add(id)
    ids.push(id)
  }
  return { ok: true, value: ids }
}

/** 边线提取参数：两个开关 + 特征角（0,180]。 */
function parseEdgeOptions(body: Record<string, unknown>): Parsed<MeshEdgeExtractionOptions> {
  const boundary = parseOptionalBoolean(body, 'boundary')
  if (!boundary.ok) return boundary
  const feature = parseOptionalBoolean(body, 'feature')
  if (!feature.ok) return feature
  if (boundary.value === false && feature.value === false) {
    return {
      ok: false,
      response: badRequest('boundary 与 feature 至少一个为 true（否则没有边可提取）', 'boundary'),
    }
  }
  const angleDeg = body['angleDeg']
  const options: { boundary?: boolean; feature?: boolean; angleDeg?: number } = {}
  if (boundary.value !== undefined) options.boundary = boundary.value
  if (feature.value !== undefined) options.feature = feature.value
  if (angleDeg !== undefined) {
    if (
      typeof angleDeg !== 'number' ||
      !Number.isFinite(angleDeg) ||
      angleDeg <= 0 ||
      angleDeg > 180
    ) {
      return {
        ok: false,
        response: badRequest(
          `angleDeg 必须在 (0, 180] 度内（实际是 ${String(angleDeg)}）`,
          'angleDeg',
        ),
      }
    }
    options.angleDeg = angleDeg
  }
  return { ok: true, value: options }
}

/** 交换格式：先按白名单收窄，未知格式回 400 `mesh-unsupported-format`。 */
function parseFormat(body: Record<string, unknown>): Parsed<MeshFormat> {
  const value = body['format']
  if (typeof value !== 'string' || !(MESH_FORMATS as readonly string[]).includes(value)) {
    return {
      ok: false,
      response: {
        status: 400,
        body: {
          ok: false,
          error: {
            code: 'mesh-unsupported-format',
            message: `不支持的网格格式：${String(value)}；可选 ${MESH_FORMATS.join(' / ')}`,
            field: 'format',
          },
        },
      },
    }
  }
  // 断言安全的理由：上面已按 MESH_FORMATS 白名单收窄。
  return { ok: true, value: value as MeshFormat }
}

/**
 * 减面参数：`targetRatio` / `targetTriangleCount` / `targetError` 只做**类型**
 * 检查，范围交给内核（比例 `(0,1]`、面数正整数由 `ManifoldMeshKernel.simplify`
 * 判，HTTP 层不抄）。
 *
 * 两个目标（比例与面数）同时给会报 400——与 `parseMeshInput` 的"只接受一种
 * 形态"同一原则：静默取一种会让调用方不知道哪份目标被忽略了。三个都不给时补
 * `targetRatio=0.5`（HTTP 契约把参数都标成可选，最常见用法就是"减半"）。
 */
function parseSimplifyOptions(body: Record<string, unknown>): Parsed<SimplifyOptions> {
  const options: {
    targetRatio?: number
    targetTriangleCount?: number
    targetError?: number
  } = {}
  const ratio = body['targetRatio']
  if (ratio !== undefined) {
    if (typeof ratio !== 'number' || !Number.isFinite(ratio)) {
      return { ok: false, response: badRequest('targetRatio 必须是有限数', 'targetRatio') }
    }
    options.targetRatio = ratio
  }
  const targetTriangleCount = body['targetTriangleCount']
  if (targetTriangleCount !== undefined) {
    if (
      typeof targetTriangleCount !== 'number' ||
      !Number.isInteger(targetTriangleCount) ||
      targetTriangleCount < 1
    ) {
      return {
        ok: false,
        response: badRequest(
          `targetTriangleCount 必须是正整数（实际是 ${String(targetTriangleCount)}）`,
          'targetTriangleCount',
        ),
      }
    }
    options.targetTriangleCount = targetTriangleCount
  }
  if (options.targetRatio !== undefined && options.targetTriangleCount !== undefined) {
    return {
      ok: false,
      response: badRequest(
        'targetRatio 与 targetTriangleCount 只能给一个（按百分比或按面数）',
        'targetTriangleCount',
      ),
    }
  }
  const error = body['targetError']
  if (error !== undefined) {
    if (typeof error !== 'number' || !Number.isFinite(error)) {
      return { ok: false, response: badRequest('targetError 必须是有限数', 'targetError') }
    }
    options.targetError = error
  }
  if (
    options.targetRatio === undefined &&
    options.targetTriangleCount === undefined &&
    options.targetError === undefined
  ) {
    options.targetRatio = 0.5
  }
  return { ok: true, value: options }
}

/* ─────────────────── M2 平滑参数（P248） ─────────────────── */

/**
 * 平滑参数：与 `bio-mesh` 的 `smoothMesh` 同一口径。
 *
 * 在 HTTP 边界先判一次，坏请求连 wasm 都不装载；缺省值不在这里填——内核
 * `readSettings` 是唯一真源，两处都写一份缺省会漂移。
 */
function parseSmoothOptions(body: Record<string, unknown>): Parsed<SmoothOptions> {
  const options: {
    method?: MeshSmoothMethod
    iterations?: number
    factor?: number
    preserveBoundary?: boolean
    preserveFeatures?: boolean
    featureAngleDeg?: number
  } = {}
  const method = body['method']
  if (method !== undefined) {
    if (typeof method !== 'string' || !(MESH_SMOOTH_METHODS as readonly string[]).includes(method)) {
      return {
        ok: false,
        response: badRequest(
          `method 必须是 ${MESH_SMOOTH_METHODS.join(' / ')} 之一（实际是 ${String(method)}）`,
          'method',
        ),
      }
    }
    options.method = method as MeshSmoothMethod
  }
  const iterations = body['iterations']
  if (iterations !== undefined) {
    if (
      typeof iterations !== 'number' ||
      !Number.isInteger(iterations) ||
      iterations < 1 ||
      iterations > 100
    ) {
      return {
        ok: false,
        response: badRequest(
          `iterations 必须是 1..100 的整数（实际是 ${String(iterations)}）`,
          'iterations',
        ),
      }
    }
    options.iterations = iterations
  }
  const factor = body['factor']
  if (factor !== undefined) {
    if (typeof factor !== 'number' || !Number.isFinite(factor) || factor <= 0 || factor > 1) {
      return {
        ok: false,
        response: badRequest(
          `factor 必须在 (0, 1] 内（实际是 ${String(factor)}）`,
          'factor',
        ),
      }
    }
    options.factor = factor
  }
  for (const key of ['preserveBoundary', 'preserveFeatures'] as const) {
    const value = body[key]
    if (value === undefined) continue
    if (typeof value !== 'boolean') {
      return {
        ok: false,
        response: badRequest(`${key} 必须是布尔值`, key),
      }
    }
    options[key] = value
  }
  const featureAngleDeg = body['featureAngleDeg']
  if (featureAngleDeg !== undefined) {
    if (
      typeof featureAngleDeg !== 'number' ||
      !Number.isFinite(featureAngleDeg) ||
      featureAngleDeg <= 0 ||
      featureAngleDeg > 180
    ) {
      return {
        ok: false,
        response: badRequest(
          `featureAngleDeg 必须在 (0, 180] 度内（实际是 ${String(featureAngleDeg)}）`,
          'featureAngleDeg',
        ),
      }
    }
    options.featureAngleDeg = featureAngleDeg
  }
  return { ok: true, value: options }
}

/** 重网格参数的可变形态（对外的 `RemeshOptions` 是只读的，构造时先攒成可变对象）。 */
interface MutableRemeshOptions {
  targetEdgeLength?: number
  targetTriangleCount?: number
  iterations?: number
  preserveBoundary?: boolean
  projectToSurface?: boolean
  maxTriangles?: number
}

/**
 * 重网格参数：在 HTTP 边界把**全部**约束判完（有限正数 / 1..100 整数 / 布尔 /
 * 正整数），不合法直接 400，连 wasm 都不装载。
 *
 * 内核 `remeshMesh` 会再判一遍（它也要服务非 HTTP 调用方）；这里再判不是重复
 * 实现，而是把"请求参数"的外部契约钉在入口：错误消息里直接带上限，客户端不必
 * 先请求内核才知道 `iterations` 最大是 100。两处口径必须一致，改契约时一起改。
 */
function parseRemeshOptions(body: Record<string, unknown>): Parsed<RemeshOptions> {
  const options: MutableRemeshOptions = {}

  const targetEdgeLength = body['targetEdgeLength']
  if (targetEdgeLength !== undefined) {
    if (
      typeof targetEdgeLength !== 'number' ||
      !Number.isFinite(targetEdgeLength) ||
      targetEdgeLength <= 0
    ) {
      return {
        ok: false,
        response: badRequest(
          `targetEdgeLength 必须是有限正数（实际是 ${String(targetEdgeLength)}）`,
          'targetEdgeLength',
        ),
      }
    }
    options.targetEdgeLength = targetEdgeLength
  }

  const targetTriangleCount = body['targetTriangleCount']
  if (targetTriangleCount !== undefined) {
    if (
      typeof targetTriangleCount !== 'number' ||
      !Number.isInteger(targetTriangleCount) ||
      targetTriangleCount < 1
    ) {
      return {
        ok: false,
        response: badRequest(
          `targetTriangleCount 必须是正整数（实际是 ${String(targetTriangleCount)}）`,
          'targetTriangleCount',
        ),
      }
    }
    options.targetTriangleCount = targetTriangleCount
  }
  if (options.targetEdgeLength !== undefined && options.targetTriangleCount !== undefined) {
    return {
      ok: false,
      response: badRequest(
        'targetEdgeLength 与 targetTriangleCount 只能给一个（按边长或按面数）',
        'targetTriangleCount',
      ),
    }
  }

  const iterations = body['iterations']
  if (iterations !== undefined) {
    if (
      typeof iterations !== 'number' ||
      !Number.isInteger(iterations) ||
      iterations < 1 ||
      iterations > 100
    ) {
      return {
        ok: false,
        response: badRequest(
          `iterations 必须是 1..100 的整数（实际是 ${String(iterations)}）`,
          'iterations',
        ),
      }
    }
    options.iterations = iterations
  }

  const preserveBoundary = body['preserveBoundary']
  if (preserveBoundary !== undefined) {
    if (typeof preserveBoundary !== 'boolean') {
      return {
        ok: false,
        response: badRequest('preserveBoundary 必须是布尔值', 'preserveBoundary'),
      }
    }
    options.preserveBoundary = preserveBoundary
  }

  const projectToSurface = body['projectToSurface']
  if (projectToSurface !== undefined) {
    if (typeof projectToSurface !== 'boolean') {
      return {
        ok: false,
        response: badRequest('projectToSurface 必须是布尔值', 'projectToSurface'),
      }
    }
    options.projectToSurface = projectToSurface
  }

  const maxTriangles = body['maxTriangles']
  if (maxTriangles !== undefined) {
    if (typeof maxTriangles !== 'number' || !Number.isInteger(maxTriangles) || maxTriangles < 1) {
      return {
        ok: false,
        response: badRequest(
          `maxTriangles 必须是正整数（实际是 ${String(maxTriangles)}）`,
          'maxTriangles',
        ),
      }
    }
    options.maxTriangles = maxTriangles
  }

  return { ok: true, value: options }
}

/* ─────────────────── 四边重网格参数（P288/M4c） ─────────────────── */

/** `/api/mesh/quadremesh` 的请求参数。 */
export interface QuadRemeshRequest {
  /** 主参数：目标边长（米，> 0）。 */
  readonly targetEdgeLength: number
  /** 可选的“目标面数”——**仅供提示/对照**，不参与规划、不承诺。 */
  readonly targetQuadCount: number | null
}

/**
 * 解析四边重网格参数。
 *
 * 与 `QuadRemeshOptions` 的契约差异：`targetEdgeLength` 是**必填**主参数；
 * `targetQuadCount` 只是提示（响应里回 hint 偏差），不能与边长互换——用户决策
 * 已明确“不承诺目标面数”，后端规划只认边长。
 */
function parseQuadRemeshOptions(
  body: Record<string, unknown>,
): Parsed<QuadRemeshRequest> {
  const targetEdgeLength = body['targetEdgeLength']
  if (
    typeof targetEdgeLength !== 'number' ||
    !Number.isFinite(targetEdgeLength) ||
    targetEdgeLength <= 0
  ) {
    return {
      ok: false,
      response: badRequest(
        `targetEdgeLength 必须是有限正数（米；实际是 ${String(targetEdgeLength)}）`,
        'targetEdgeLength',
      ),
    }
  }
  const hint = body['targetQuadCount']
  if (hint !== undefined && hint !== null) {
    if (typeof hint !== 'number' || !Number.isInteger(hint) || hint < 1) {
      return {
        ok: false,
        response: badRequest(
          `targetQuadCount 必须是 ≥1 的整数（仅提示；实际是 ${String(hint)}）`,
          'targetQuadCount',
        ),
      }
    }
    return { ok: true, value: { targetEdgeLength, targetQuadCount: hint } }
  }
  return { ok: true, value: { targetEdgeLength, targetQuadCount: null } }
}

/** Uint32 → 小端字节（四边拓扑 base64 用；与文档层同一端序）。 */
function encodeUint32LE(values: Uint32Array): Uint8Array {
  const bytes = new Uint8Array(values.length * 4)
  const view = new DataView(bytes.buffer)
  for (let index = 0; index < values.length; index += 1) {
    view.setUint32(index * 4, values[index] ?? 0, true)
  }
  return bytes
}

/** 四边网格 → HTTP 响应的 `quad` 字段（base64 + 由数组长度重算的计数）。 */
function quadToJson(mesh: QuadMeshData): {
  faceOffsetsBase64: string
  faceVerticesBase64: string
  faceCount: number
  quadCount: number
} {
  const faceCount = Math.max(0, mesh.faceOffsets.length - 1)
  let quadCount = 0
  for (let face = 0; face < faceCount; face += 1) {
    const start = mesh.faceOffsets[face] ?? 0
    const end = mesh.faceOffsets[face + 1] ?? start
    if (end - start === 4) quadCount += 1
  }
  return {
    faceOffsetsBase64: encodeBase64(encodeUint32LE(mesh.faceOffsets)),
    faceVerticesBase64: encodeBase64(encodeUint32LE(mesh.faceVertices)),
    faceCount,
    quadCount,
  }
}

function triCacheHashHex(indices: Uint32Array): string {
  const bytes = new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength)
  let hash = 0xcbf29ce484222325n
  const prime = 0x0100000001b3n
  const mask = 0xffffffffffffffffn
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= BigInt(bytes[i] ?? 0)
    hash = (hash * prime) & mask
  }
  return hash.toString(16).padStart(16, '0')
}

function polyToJson(
  mesh: QuadMeshData,
  indices: Uint32Array,
): {
  faceOffsetsBase64: string
  faceVerticesBase64: string
  faceCount: number
  quadCount: number
  nGonCount: number
  triCacheHash: string
} {
  const base = quadToJson(mesh)
  let nGonCount = 0
  for (let face = 0; face < base.faceCount; face += 1) {
    const start = mesh.faceOffsets[face] ?? 0
    const end = mesh.faceOffsets[face + 1] ?? start
    if (end - start >= 5) nGonCount += 1
  }
  return {
    ...base,
    nGonCount,
    triCacheHash: triCacheHashHex(indices),
  }
}

/** 四边重网格能力不可用（503）：缺 wasm/装载失败，明确禁用而不是伪造结果。 */
function quadRemeshUnavailable(message: string): MeshApiResponse {
  return {
    status: 503,
    body: { ok: false, error: { code: 'mesh-unavailable', message } },
  }
}

/* ─────────────────── M1 编辑参数（P246） ─────────────────── */

/**
 * 焊接参数：`tolerance` 非负有限数、`angleDeg` 在 `(0, 180]`。
 *
 * 与 `bio-mesh` 的 `weldMeshByAngle` 同一口径；HTTP 先判一次是为了让坏请求
 * 连 wasm 都不装载（400 在 `mesh-invalid-parameter` 族里带 field）。
 */
function parseWeldOptions(body: Record<string, unknown>): Parsed<WeldOptions> {
  const options: { tolerance?: number; angleDeg?: number } = {}
  const tolerance = body['tolerance']
  if (tolerance !== undefined) {
    if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance < 0) {
      return {
        ok: false,
        response: badRequest(`tolerance 必须是非负有限数（实际是 ${String(tolerance)}）`, 'tolerance'),
      }
    }
    options.tolerance = tolerance
  }
  const angleDeg = body['angleDeg']
  if (angleDeg !== undefined) {
    if (
      typeof angleDeg !== 'number' ||
      !Number.isFinite(angleDeg) ||
      angleDeg <= 0 ||
      angleDeg > 180
    ) {
      return {
        ok: false,
        response: badRequest(
          `angleDeg 必须在 (0, 180] 度内（实际是 ${String(angleDeg)}）`,
          'angleDeg',
        ),
      }
    }
    options.angleDeg = angleDeg
  }
  return { ok: true, value: options }
}

/** 拆分模式白名单收窄；未知模式回 400 而不是让内核做一次无意义调用。 */
function parseUnweldMode(value: unknown): MeshUnweldMode | null {
  if (typeof value !== 'string') return null
  return (MESH_UNWELD_MODES as readonly string[]).includes(value)
    ? (value as MeshUnweldMode)
    : null
}

/**
 * 拆分参数：`mode` 缺省 angle；angle 模式接受 `angleDeg`；edges 模式必须
 * 给至少一条合法顶点对。边下标是否越界由内核的纯函数判（那里知道顶点数），
 * 这里只挡形状问题。
 */
function parseUnweldOptions(body: Record<string, unknown>): Parsed<UnweldOptions> {
  const rawMode = body['mode'] === undefined ? 'angle' : body['mode']
  const mode = parseUnweldMode(rawMode)
  if (mode === null) {
    return {
      ok: false,
      response: badRequest(
        `mode 必须是 ${MESH_UNWELD_MODES.join(' / ')} 之一（实际是 ${String(rawMode)}）`,
        'mode',
      ),
    }
  }
  const options: { mode: MeshUnweldMode; angleDeg?: number; edges?: [number, number][] } = { mode }
  const angleDeg = body['angleDeg']
  if (angleDeg !== undefined) {
    if (
      typeof angleDeg !== 'number' ||
      !Number.isFinite(angleDeg) ||
      angleDeg <= 0 ||
      angleDeg > 180
    ) {
      return {
        ok: false,
        response: badRequest(
          `angleDeg 必须在 (0, 180] 度内（实际是 ${String(angleDeg)}）`,
          'angleDeg',
        ),
      }
    }
    options.angleDeg = angleDeg
  }
  if (mode === 'edges') {
    const edges = body['edges']
    if (!Array.isArray(edges) || edges.length === 0) {
      return {
        ok: false,
        response: badRequest('按选中边拆分需要至少一条边（edges 不能为空）', 'edges'),
      }
    }
    const parsedEdges: [number, number][] = []
    for (let index = 0; index < edges.length; index += 1) {
      const edge = edges[index]
      if (!Array.isArray(edge) || edge.length !== 2) {
        return {
          ok: false,
          response: badRequest(
            `edges[${index}] 必须是 [顶点A, 顶点B] 两个整数`,
            `edges[${index}]`,
          ),
        }
      }
      const a = edge[0]
      const b = edge[1]
      if (
        typeof a !== 'number' ||
        typeof b !== 'number' ||
        !Number.isInteger(a) ||
        !Number.isInteger(b) ||
        a < 0 ||
        b < 0
      ) {
        return {
          ok: false,
          response: badRequest(
            `edges[${index}] 必须是两个非负整数顶点下标`,
            `edges[${index}]`,
          ),
        }
      }
      parsedEdges.push([a, b])
    }
    options.edges = parsedEdges
  }
  return { ok: true, value: options }
}

/** 补洞参数：`maxBoundaryEdges` 是 3..MAX_FILL_EDGES 的整数。 */
function parseFillHolesOptions(body: Record<string, unknown>): Parsed<FillHolesOptions> {
  const options: { maxBoundaryEdges?: number } = {}
  const max = body['maxBoundaryEdges']
  if (max !== undefined) {
    if (typeof max !== 'number' || !Number.isInteger(max) || max < 3 || max > MAX_FILL_EDGES) {
      return {
        ok: false,
        response: badRequest(
          `maxBoundaryEdges 必须是 3..${MAX_FILL_EDGES} 的整数（实际是 ${String(max)}）`,
          'maxBoundaryEdges',
        ),
      }
    }
    options.maxBoundaryEdges = max
  }
  return { ok: true, value: options }
}

/** 法向模式：unify / flip 白名单。 */
function parseNormalMode(body: Record<string, unknown>): Parsed<MeshNormalMode> {
  const value = body['mode']
  if (typeof value !== 'string' || !(MESH_NORMAL_MODES as readonly string[]).includes(value)) {
    return {
      ok: false,
      response: badRequest(
        `mode 必须是 ${MESH_NORMAL_MODES.join(' / ')} 之一（实际是 ${String(value)}）`,
        'mode',
      ),
    }
  }
  return { ok: true, value: value as MeshNormalMode }
}

/**
 * 编辑路由的响应：`{ok, info, stats}`；meshId 在 info 里。
 *
 * M1 编辑与 M2 减面/平滑/重建的 stats 形状不同（`MeshEditStats` /
 * `MeshReduceStats` / `MeshSmoothStats` / `MeshRebuildStats`），HTTP 信封一致，
 * 由客户端按 op 解释——这里只透传，不按 op 拆字段。
 */
/* ─────────────────── M5/P253：只读分析（曲率/拔模/统计/边） ─────────────────── */

/**
 * 分析请求：`kind` 决定其余字段。与编辑路由不同，分析**只读**——服务只
 * `readMesh` 后跑 `bio-mesh` 纯函数，不产生新 meshId、不改会话。
 */
type MeshAnalysisRequest =
  | { readonly kind: 'curvature'; readonly curvature: MeshCurvatureKind }
  | { readonly kind: 'draft'; readonly direction: Vec3; readonly toleranceDeg: number }
  | { readonly kind: 'statistics'; readonly includeInertia: boolean }
  | { readonly kind: 'edges'; readonly includeSegments: boolean }

/**
 * 解析分析请求。
 *
 * 缺省值写在这里而不是内核：`curvature` 缺省 `gaussian`、`draft` 缺省 `+Z` 拉拔、
 * `statistics` 缺省带惯性矩、`edges` 缺省不带线段——客户端与脚本都能只给 kind。
 * 坏形状在 HTTP 边界 400（不装载 wasm），内核纯函数还会再判一次参数。
 */
function parseAnalysisRequest(body: Record<string, unknown>): Parsed<MeshAnalysisRequest> {
  const kind = body['kind']
  if (kind === 'curvature') {
    const value = body['curvature']
    if (value === undefined) {
      return { ok: true, value: { kind: 'curvature', curvature: 'gaussian' } }
    }
    if (typeof value !== 'string' || !(MESH_CURVATURE_KINDS as readonly string[]).includes(value)) {
      return {
        ok: false,
        response: badRequest(
          `curvature 必须是 ${MESH_CURVATURE_KINDS.join(' / ')} 之一（实际是 ${String(value)}）`,
          'curvature',
        ),
      }
    }
    return { ok: true, value: { kind: 'curvature', curvature: value as MeshCurvatureKind } }
  }
  if (kind === 'draft') {
    let direction: Vec3 = [0, 0, 1]
    const rawDirection = body['direction']
    if (rawDirection !== undefined) {
      const parsed = parseVec3Field(rawDirection, 'direction')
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
    const rawTolerance = body['toleranceDeg']
    let toleranceDeg = DEFAULT_DRAFT_TOLERANCE_DEG
    if (rawTolerance !== undefined) {
      if (
        typeof rawTolerance !== 'number' ||
        !Number.isFinite(rawTolerance) ||
        rawTolerance < 0 ||
        rawTolerance > 90
      ) {
        return {
          ok: false,
          response: badRequest('toleranceDeg 必须是 0..90 的有限数（度）', 'toleranceDeg'),
        }
      }
      toleranceDeg = rawTolerance
    }
    return { ok: true, value: { kind: 'draft', direction, toleranceDeg } }
  }
  if (kind === 'statistics') {
    const raw = body['includeInertia']
    if (raw !== undefined && typeof raw !== 'boolean') {
      return { ok: false, response: badRequest('includeInertia 必须是布尔值', 'includeInertia') }
    }
    return { ok: true, value: { kind: 'statistics', includeInertia: raw !== false } }
  }
  if (kind === 'edges') {
    const raw = body['includeSegments']
    if (raw !== undefined && typeof raw !== 'boolean') {
      return { ok: false, response: badRequest('includeSegments 必须是布尔值', 'includeSegments') }
    }
    return { ok: true, value: { kind: 'edges', includeSegments: raw === true } }
  }
  return {
    ok: false,
    response: badRequest(
      `kind 必须是 curvature / draft / statistics / edges 之一（实际是 ${String(kind)}）`,
      'kind',
    ),
  }
}

/**
 * 分析结果 → JSON。
 *
 * `values` 是 `Float32Array`：JSON 没有类型化数组，直接序列化会变成 `{"0":…}`
 * 对象。这里显式转普通数组（客户端按数组画颜色/统计）。
 */
function analysisToJson(request: MeshAnalysisRequest, mesh: MeshData): Record<string, unknown> {
  if (request.kind === 'curvature') {
    const analysis = analyzeMeshCurvature(mesh, request.curvature)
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
    const analysis = analyzeMeshDraft(mesh, request.direction, request.toleranceDeg)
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
  if (request.kind === 'statistics') {
    const analysis = computeMeshStatistics(mesh, { includeInertia: request.includeInertia })
    return { kind: 'statistics', ...analysis }
  }
  const analysis = analyzeMeshEdges(mesh, { includeSegments: request.includeSegments })
  return {
    kind: 'edges',
    boundaryEdges: analysis.boundaryEdges,
    nonManifoldEdges: analysis.nonManifoldEdges,
    boundarySegments:
      analysis.boundarySegments === null ? null : Array.from(analysis.boundarySegments),
    nonManifoldSegments:
      analysis.nonManifoldSegments === null ? null : Array.from(analysis.nonManifoldSegments),
  }
}

function editSuccess(result: {
  readonly info: unknown
  readonly stats: unknown
}): MeshApiResponse {
  return success({ info: result.info, stats: result.stats })
}

/** base64 → 字节；坏 base64 在网格族里回 400 `mesh-invalid-parameter`。 */
function decodeBytes(value: unknown, field: string): Parsed<Uint8Array> {
  if (typeof value !== 'string' || value.length === 0) {
    return { ok: false, response: badRequest(`缺少 ${field}（原始文件字节的 base64）`, field) }
  }
  // 先按字符数估解码后大小，避免为超大请求先分配字节。
  if (Math.ceil((value.length * 3) / 4) > GEO_MESH_MAX_BYTES) {
    return { ok: false, response: tooLarge(Math.ceil((value.length * 3) / 4)) }
  }
  try {
    // `bio-solid` 的严格解码会以 `solid-*` 抛错；网格路由对外必须统一成 `mesh-*`
    // 族（否则客户端按 code 分流会把"网格字节坏了"当成实体内核错误），所以在
    // 这里转成 400 `mesh-invalid-parameter`，message 保留解码器原文。
    return { ok: true, value: decodeBase64(value, field) }
  } catch (error) {
    return { ok: false, response: badRequest(`${field} 不是合法 base64：${messageOf(error)}`, field) }
  }
}

/**
 * 构造网格服务。
 *
 * `provider` 决定 wasm 何时装载：HTTP 层只在**校验通过之后**才 `get()`，所以坏请求
 * 永远不会触发 66 MB / wasm 的启动。
 */
export function createMeshService(
  provider: MeshKernelProvider,
  quadRemesh?: QuadRemeshBackendProvider,
): MeshService {
  async function withKernel(
    run: (kernel: MeshKernel) => Promise<MeshApiResponse>,
  ): Promise<MeshApiResponse> {
    let kernel: MeshKernel
    try {
      kernel = await provider.get()
    } catch (error) {
      return unavailable(error)
    }
    try {
      return await run(kernel)
    } catch (error) {
      return kernelFailure(error)
    }
  }

  async function create(body: unknown): Promise<MeshApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const parsed = parseMeshInput(body)
    if (!parsed.ok) return parsed.response
    const mesh = parsed.value
    return withKernel(async (kernel) => success({ info: await kernel.createMesh(mesh) }))
  }

  async function boolean(body: unknown): Promise<MeshApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const op = parseBooleanOp(body)
    if (!op.ok) return op.response
    const a = parseMeshId(body, 'a')
    if (!a.ok) return a.response
    const b = parseMeshId(body, 'b')
    if (!b.ok) return b.response
    const meshOp = op.value
    return withKernel(async (kernel) => {
      const result = await kernel.boolean(meshOp, a.value, b.value)
      return success({ info: result.info, stats: result.stats })
    })
  }

  /** 平面切割：`{meshId, plane, cap?, tolerance?}` → 两个新网格（输入保留）。 */
  async function split(body: unknown): Promise<MeshApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const meshId = parseMeshId(body)
    if (!meshId.ok) return meshId.response
    const plane = parsePlane(body)
    if (!plane.ok) return plane.response
    const options = parseSplitOptions(body)
    if (!options.ok) return options.response
    return withKernel(async (kernel) => {
      const result = await kernel.split(meshId.value, plane.value, options.value)
      return success({
        positive: result.positive,
        negative: result.negative,
        stats: result.stats,
      })
    })
  }

  /** 修剪：平面模式或闭合边界模式；结果替换原对象的决定在客户端。 */
  async function trim(body: unknown): Promise<MeshApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const meshId = parseMeshId(body)
    if (!meshId.ok) return meshId.response
    const options = parseTrimOptions(body)
    if (!options.ok) return options.response
    return withKernel(async (kernel) => {
      const result = await kernel.trim(meshId.value, options.value)
      return success({ info: result.info, stats: result.stats })
    })
  }

  /** 多网格合并（Join/Weld）：输入保留，返回新网格 + 焊接/水密统计。 */
  async function join(body: unknown): Promise<MeshApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const ids = parseJoinIds(body)
    if (!ids.ok) return ids.response
    const tolerance = parseOptionalTolerance(body)
    if (!tolerance.ok) return tolerance.response
    const options: { tolerance?: number } = {}
    if (tolerance.value !== undefined) options.tolerance = tolerance.value
    return withKernel(async (kernel) => {
      const result = await kernel.join(ids.value, options)
      return success({ info: result.info, stats: result.stats })
    })
  }

  /** 只读提取边界/特征边线。 */
  async function extractEdges(body: unknown): Promise<MeshApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const meshId = parseMeshId(body)
    if (!meshId.ok) return meshId.response
    const options = parseEdgeOptions(body)
    if (!options.ok) return options.response
    return withKernel(async (kernel) =>
      success({ edges: await kernel.extractEdges(meshId.value, options.value) }),
    )
  }

  async function simplify(body: unknown): Promise<MeshApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const meshId = parseMeshId(body)
    if (!meshId.ok) return meshId.response
    const options = parseSimplifyOptions(body)
    if (!options.ok) return options.response
    const target = options.value
    return withKernel(async (kernel) =>
      editSuccess(await kernel.simplify(meshId.value, target)),
    )
  }

  async function smooth(body: unknown): Promise<MeshApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const meshId = parseMeshId(body)
    if (!meshId.ok) return meshId.response
    const options = parseSmoothOptions(body)
    if (!options.ok) return options.response
    return withKernel(async (kernel) =>
      editSuccess(await kernel.smooth(meshId.value, options.value)),
    )
  }

  async function remesh(body: unknown): Promise<MeshApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const meshId = parseMeshId(body)
    if (!meshId.ok) return meshId.response
    const options = parseRemeshOptions(body)
    if (!options.ok) return options.response
    const target = options.value
    return withKernel(async (kernel) =>
      editSuccess(await kernel.remesh(meshId.value, target)),
    )
  }

  /**
   * 四边重网格：读内核三角网格 → AutoRemesher wasm → 写回一个**新**内核网格
   * （三角化显示网格）+ 文档层的 `quad` 拓扑元数据 + 质量报告。
   *
   * 为什么服务端三角化：文档/渲染层仍然只认三角 `indices`，`quad` 只是附属
   * 元数据；服务端返回两者，客户端一次 update 写文档（一条 undo）。
   *
   * 失败语义：wasm 未部署 → 503 `mesh-unavailable`（禁用，不伪造）；闸门/后端/
   * 超时 → 内核错误族（400/422），**不创建内核网格、不写文档**。
   */
  async function quadremesh(body: unknown): Promise<MeshApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const meshId = parseMeshId(body)
    if (!meshId.ok) return meshId.response
    const request = parseQuadRemeshOptions(body)
    if (!request.ok) return request.response
    if (quadRemesh === undefined) {
      return quadRemeshUnavailable(
        '四边形重网格未启用：宿主没有注入 AutoRemesher wasm 后端',
      )
    }
    const backend = await quadRemesh.get()
    if (backend === null) {
      return quadRemeshUnavailable(
        quadRemesh.unavailableReason() ??
          '四边形重网格已禁用：未找到 AutoRemesher wasm 产物',
      )
    }
    return withKernel(async (kernel) => {
      const mesh = await kernel.readMesh(meshId.value)
      const result: AutoRemesherQuadRemeshResult = await backend.remesh(mesh, {
        targetEdgeLength: request.value.targetEdgeLength,
      })
      // 只有三角渲染网格进内核；四边拓扑随响应回客户端写文档。
      const display = triangulateQuadMesh(result.quadMesh)
      const info = await kernel.createMesh(display)
      const hint = request.value.targetQuadCount
      const stats: Record<string, unknown> = {
        targetEdgeLength: result.targetEdgeLength,
        targetQuadCount: result.targetQuadCount,
        inputTriangles: Math.floor(mesh.indices.length / 3),
        quadCount: result.stats.quadCount,
        quadRatio: result.quality.quadRatio,
        boundaryEdges: result.stats.boundaryEdges,
        nonManifoldEdges: result.stats.nonManifoldEdges,
        watertight: result.stats.watertight,
        elapsedMs: result.quality.elapsedMs,
        warnings: result.warnings,
      }
      if (hint !== null) {
        stats.hintTargetQuadCount = hint
        stats.hintDeviation = Math.abs(result.stats.quadCount - hint) / hint
      }
      const quad = quadToJson(result.quadMesh)
      const poly = polyToJson(result.quadMesh, display.indices)
      return success({
        info,
        quad,
        poly,
        quality: result.quality,
        stats,
      })
    })
  }

  async function repair(body: unknown): Promise<MeshApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const meshId = parseMeshId(body)
    if (!meshId.ok) return meshId.response
    return withKernel(async (kernel) => success({ result: await kernel.repair(meshId.value) }))
  }

  async function weld(body: unknown): Promise<MeshApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const meshId = parseMeshId(body)
    if (!meshId.ok) return meshId.response
    const options = parseWeldOptions(body)
    if (!options.ok) return options.response
    return withKernel(async (kernel) =>
      editSuccess(await kernel.weld(meshId.value, options.value)),
    )
  }

  async function unweld(body: unknown): Promise<MeshApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const meshId = parseMeshId(body)
    if (!meshId.ok) return meshId.response
    const options = parseUnweldOptions(body)
    if (!options.ok) return options.response
    return withKernel(async (kernel) =>
      editSuccess(await kernel.unweld(meshId.value, options.value)),
    )
  }

  async function cleanup(body: unknown): Promise<MeshApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const meshId = parseMeshId(body)
    if (!meshId.ok) return meshId.response
    return withKernel(async (kernel) => editSuccess(await kernel.cleanup(meshId.value)))
  }

  async function normals(body: unknown): Promise<MeshApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const meshId = parseMeshId(body)
    if (!meshId.ok) return meshId.response
    const mode = parseNormalMode(body)
    if (!mode.ok) return mode.response
    return withKernel(async (kernel) =>
      editSuccess(await kernel.normals(meshId.value, mode.value)),
    )
  }

  async function fillHoles(body: unknown): Promise<MeshApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const meshId = parseMeshId(body)
    if (!meshId.ok) return meshId.response
    const options = parseFillHolesOptions(body)
    if (!options.ok) return options.response
    return withKernel(async (kernel) =>
      editSuccess(await kernel.fillHoles(meshId.value, options.value)),
    )
  }

  async function boundary(body: unknown): Promise<MeshApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const meshId = parseMeshId(body)
    if (!meshId.ok) return meshId.response
    return withKernel(async (kernel) => success({ boundary: await kernel.boundary(meshId.value) }))
  }

  /** 只读分析：读内核网格 → `bio-mesh` 纯函数（不产新网格、不改会话）。 */
  async function analyze(body: unknown): Promise<MeshApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const meshId = parseMeshId(body)
    if (!meshId.ok) return meshId.response
    const request = parseAnalysisRequest(body)
    if (!request.ok) return request.response
    return withKernel(async (kernel) => {
      const mesh = await kernel.readMesh(meshId.value)
      return success({ analysis: analysisToJson(request.value, mesh) })
    })
  }

  async function measure(body: unknown): Promise<MeshApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const meshId = parseMeshId(body)
    if (!meshId.ok) return meshId.response
    return withKernel(async (kernel) => success({ measure: await kernel.measure(meshId.value) }))
  }

  async function exportMesh(body: unknown): Promise<MeshApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const meshId = parseMeshId(body)
    if (!meshId.ok) return meshId.response
    const format = parseFormat(body)
    if (!format.ok) return format.response
    return withKernel(async (kernel) => {
      const result = await kernel.exportMesh(meshId.value, format.value)
      return success({ filename: result.filename, bytesBase64: encodeBase64(result.bytes) })
    })
  }

  async function importMesh(body: unknown): Promise<MeshApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const format = parseFormat(body)
    if (!format.ok) return format.response
    const bytes = decodeBytes(body['bytesBase64'], 'bytesBase64')
    if (!bytes.ok) return bytes.response
    return withKernel(async (kernel) => success({ info: await kernel.importMesh(format.value, bytes.value) }))
  }

  async function read(body: unknown): Promise<MeshApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const meshId = parseMeshId(body)
    if (!meshId.ok) return meshId.response
    return withKernel(async (kernel) => success({ mesh: meshToJson(await kernel.readMesh(meshId.value)) }))
  }

  async function dispose(body: unknown): Promise<MeshApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const meshId = parseMeshId(body)
    if (!meshId.ok) return meshId.response
    return withKernel(async (kernel) => success({ disposed: await kernel.disposeMesh(meshId.value) }))
  }

  return {
    create,
    boolean,
    split,
    trim,
    join,
    extractEdges,
    simplify,
    smooth,
    remesh,
    quadremesh,
    repair,
    weld,
    unweld,
    cleanup,
    normals,
    fillHoles,
    boundary,
    analyze,
    measure,
    exportMesh,
    importMesh,
    read,
    dispose,
  }
}

/** 未知路径/操作/方法：统一 404 `mesh-unknown-route`。 */
function unknownRoute(message: string): MeshApiResponse {
  return {
    status: 404,
    body: { ok: false, error: { code: 'mesh-unknown-route', message } },
  }
}

/** 路由判定结果：动作交给 `dispatchMeshAction`，响应直接写帧。 */
export type MeshRoute =
  | { readonly kind: 'action'; readonly action: MeshAction }
  | { readonly kind: 'response'; readonly response: MeshApiResponse }

const ROUTES: readonly MeshAction[] = [
  'boolean',
  'split',
  'trim',
  'join',
  'extract-edges',
  'simplify',
  'smooth',
  'remesh',
  'quadremesh',
  'repair',
  'weld',
  'unweld',
  'cleanup',
  'normals',
  'fill-holes',
  'boundary',
  'analyze',
  'measure',
  'export',
  'import',
  'read',
  'dispose',
]

const ROUTES_HINT =
  '只提供 POST /api/mesh、/boolean、/split、/trim、/join、/extract-edges、/simplify、' +
  '/smooth、/remesh、/quadremesh、/repair、/weld、/unweld、/cleanup、/normals、' +
  '/fill-holes、/boundary、/analyze、/measure、/export、/import、/read、/dispose'

/** 判定 `POST /api/mesh[...]`；非 POST 与未知子路径都回 404。 */
export function resolveMeshRoute(method: string, pathname: string): MeshRoute {
  if (method !== 'POST') {
    return {
      kind: 'response',
      response: unknownRoute(`接口不存在：${method} ${pathname}。网格路由${ROUTES_HINT}。`),
    }
  }
  if (pathname === MESH_PATH) return { kind: 'action', action: 'create' }
  if (pathname.startsWith(`${MESH_PATH}/`)) {
    const action = pathname.slice(`${MESH_PATH}/`.length)
    // `ROUTES` 是动作白名单；includes 对 unknown 的收窄靠 as（下方注释）。
    if ((ROUTES as readonly string[]).includes(action)) {
      return { kind: 'action', action: action as MeshAction }
    }
    return {
      kind: 'response',
      response: unknownRoute(`未知的网格操作：${action}。${ROUTES_HINT}。`),
    }
  }
  return {
    kind: 'response',
    response: unknownRoute(`接口不存在：${method} ${pathname}。网格路由${ROUTES_HINT}。`),
  }
}

/** action 名 → service 方法（与 `resolveMeshRoute` 双保险，直接调用 dispatch 也回 404）。 */
export async function dispatchMeshAction(
  service: MeshService,
  action: string,
  body: unknown,
): Promise<MeshApiResponse> {
  switch (action) {
    case 'create':
      return service.create(body)
    case 'boolean':
      return service.boolean(body)
    case 'split':
      return service.split(body)
    case 'trim':
      return service.trim(body)
    case 'join':
      return service.join(body)
    case 'extract-edges':
      return service.extractEdges(body)
    case 'simplify':
      return service.simplify(body)
    case 'smooth':
      return service.smooth(body)
    case 'remesh':
      return service.remesh(body)
    case 'quadremesh':
      return service.quadremesh(body)
    case 'repair':
      return service.repair(body)
    case 'weld':
      return service.weld(body)
    case 'unweld':
      return service.unweld(body)
    case 'cleanup':
      return service.cleanup(body)
    case 'normals':
      return service.normals(body)
    case 'fill-holes':
      return service.fillHoles(body)
    case 'boundary':
      return service.boundary(body)
    case 'analyze':
      return service.analyze(body)
    case 'measure':
      return service.measure(body)
    case 'export':
      return service.exportMesh(body)
    case 'import':
      return service.importMesh(body)
    case 'read':
      return service.read(body)
    case 'dispose':
      return service.dispose(body)
    default:
      return unknownRoute(`未知的网格操作：${action}。${ROUTES_HINT}。`)
  }
}
