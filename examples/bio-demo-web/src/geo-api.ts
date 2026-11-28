/**
 * `/api/geo/*` 的请求处理层：**纯函数 + `GeoStore`**，不碰 `request` / `response`。
 *
 * 这样拆开的原因是：HTTP 帧（读 body、状态码）只是传输细节，真正会出错的决策
 * 是"这个 body 能不能变成一个几何对象"、"删除被引用对象该回什么"。把这些放在
 * 可单测的同步函数里，`server.ts` 就只剩能力门禁与三行适配，验收脚本与单测看到
 * 的是同一套错误码与响应体。
 *
 * 本模块只做**字段形状**校验；几何有效性（端点重合、面退化、引用缺失、id 前缀）
 * 交给 `bio-geo` 的校验器与 `GeoStore` 的写闸门——那里已经有一份逐条 issue 的
 * 实现，这里再抄一遍必然漂移。
 */

import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  decodeMeshBase64,
  emptyArchDocument,
  findGeoObject,
  isSurfaceKind,
  parseArchDocument,
  resolveCurveChain,
  resolveSurfaceGeometry,
  serializeArchDocument,
} from '@zhuoju36/bio-geo'
import type {
  ArchDocument,
  GeoIssue,
  GeoLayerId,
  GeoMeshInput,
  GeoObjectDef,
  GeoObjectId,
  GeoObjectKind,
  GeoStyle,
  Vec3,
} from '@zhuoju36/bio-geo'
import { GeoStore, GeoStoreError } from '@zhuoju36/bio-geo-model'
import type { CreateLayerInput, UpdateLayerPatch, UpdateMeshPatch } from '@zhuoju36/bio-geo-model'
import {
  Bio3dmError,
  export3dm as export3dmFile,
  import3dm as import3dmFile,
} from '@zhuoju36/bio-3dm'
import type { Export3dmResult, Import3dmResult } from '@zhuoju36/bio-3dm'
import {
  errorFromUnknown,
  httpStatusOf,
  parseGeoCurveOffsetDistance,
  parseGeoCurveSpec,
  parseGeoCurveTrimRange,
} from '@zhuoju36/bio-solid'
import type { GeoCurveKernel } from '@zhuoju36/bio-solid'

/** 几何文档在 `DATA_DIR` 下的文件名（保存/打开共用，测试也按它定位）。 */
export const GEO_DOCUMENT_FILENAME = 'arch-geo.json'

export interface GeoApiResponse {
  status: number
  body: Record<string, unknown>
}

export interface GeoApiOptions {
  readonly dataDir: string
}

/**
 * `createGeoService` 的返回类型。
 *
 * `store` 暴露出来是为了让 cad3d 的后续接线（M1b 内核）能复用同一份内存文档，
 * 而不是每个请求各自 new 一个 store——撤销历史属于会话，必须跨请求累积。
 */
export interface GeoService {
  readonly store: GeoStore
  state(): GeoApiResponse
  create(body: unknown): GeoApiResponse
  /**
   * `POST /api/geo/objects/batch`：一次提交多个创建 spec，**只产生一条 undo**；
   * 任一 spec 非法/引用的对象不存在时整批回滚（零写入）。
   */
  createBatch(body: unknown): GeoApiResponse
  update(body: unknown): GeoApiResponse
  /**
   * `GET /api/geo/surface-spec?objectId=sf-1`：把文档曲面的点引用解析成与内核
   * `GeoSurfaceSpec` 结构相同的纯对象，供 UI 调 `/api/geo/surface`。
   */
  surfaceSpec(objectId: string | null): GeoApiResponse
  /**
   * `GET /api/geo/curve-spec?objectId=cv-3`：把 trimmed/offset 的来源链解成
   * 内核可直接执行的 spec + 步骤序列（base → trim → offset）。
   */
  curveSpec(objectId: string | null): GeoApiResponse
  remove(body: unknown): GeoApiResponse
  /** 新建图层（`POST /api/geo/layers`）；对象新建时归属当前层。 */
  createLayer(body: unknown): GeoApiResponse
  updateLayer(body: unknown): GeoApiResponse
  deleteLayer(body: unknown): GeoApiResponse
  setCurrentLayer(body: unknown): GeoApiResponse
  assignLayer(body: unknown): GeoApiResponse
  undo(): GeoApiResponse
  redo(): GeoApiResponse
  /** 空文档 + 清历史（`/api/geo/new`）。 */
  reset(): GeoApiResponse
  /** 原子写 `dataDir/arch-geo.json`；不改文档、不改历史。 */
  save(): GeoApiResponse
  /** 读文件、校验、`load`（清历史）。 */
  open(): GeoApiResponse
  /**
   * `POST /api/geo/import-3dm`：请求体 `{bytesBase64}`，3dm 字节 → ArchDocument，
   * **整体替换**当前文档（一条历史都不留：导入不是可撤销的编辑）。
   * 成功体 `{ok, document, history, warnings}`；坏文件 400 `geo-3dm-invalid`。
   */
  import3dm(body: unknown): GeoApiResponse
  /**
   * `POST /api/geo/export-3dm`：当前文档 → 3dm 字节。
   * 成功体 `{ok, filename, bytesBase64, warnings}`；生成失败 422
   * `geo-3dm-export-failed`（文档本身由 store 保证合法，失败只可能是编码层）。
   */
  export3dm(): GeoApiResponse
}

/** 创建请求只接受这些顶层字段；多余字段报 400，不静默忽略。 */
const CREATE_FIELDS: Readonly<Record<GeoObjectKind, readonly string[]>> = {
  point: ['kind', 'point', 'style'],
  line: ['kind', 'start', 'end', 'style'],
  polyline: ['kind', 'points', 'closed', 'style'],
  circle: ['kind', 'center', 'normal', 'radius', 'style'],
  arc: ['kind', 'start', 'through', 'end', 'style'],
  ellipse: ['kind', 'center', 'normal', 'majorRadius', 'minorRadius', 'rotation', 'style'],
  spline: ['kind', 'fitPoints', 'closed', 'style'],
  'trimmed-curve': ['kind', 'source', 'start', 'end', 'style'],
  'offset-curve': ['kind', 'source', 'distance', 'style'],
  'planar-surface': ['kind', 'origin', 'u', 'v', 'style'],
  'extrude-surface': ['kind', 'profile', 'vector', 'style'],
  'revolve-surface': ['kind', 'profile', 'axisOrigin', 'axisDirection', 'angle', 'style'],
  'loft-surface': ['kind', 'sections', 'style'],
  'sweep-surface': ['kind', 'profile', 'path', 'style'],
  'patch-surface': ['kind', 'boundaries', 'style'],
  // 网格服务端从 base64 推算计数；triangleCount/vertexCount 允许传但**不信任**。
  mesh: [
    'kind',
    'positionsBase64',
    'indicesBase64',
    'normalsBase64',
    'triangleCount',
    'vertexCount',
    'style',
  ],
}

/** 更新 patch 的字段白名单：按 kind 区分，跨类型字段一律报 400。 */
const PATCH_FIELDS: Readonly<Record<GeoObjectKind, readonly string[]>> = {
  point: ['point', 'style'],
  line: ['start', 'end', 'style'],
  polyline: ['points', 'closed', 'style'],
  circle: ['center', 'normal', 'radius', 'style'],
  arc: ['start', 'through', 'end', 'style'],
  ellipse: ['center', 'normal', 'majorRadius', 'minorRadius', 'rotation', 'style'],
  spline: ['fitPoints', 'closed', 'style'],
  // source 不在 patch 里：改来源等于换曲线且可能成环，只能删掉重建。
  'trimmed-curve': ['start', 'end', 'style'],
  'offset-curve': ['distance', 'style'],
  'planar-surface': ['origin', 'u', 'v', 'style'],
  'extrude-surface': ['profile', 'vector', 'style'],
  'revolve-surface': ['profile', 'axisOrigin', 'axisDirection', 'angle', 'style'],
  'loft-surface': ['sections', 'style'],
  'sweep-surface': ['profile', 'path', 'style'],
  'patch-surface': ['boundaries', 'style'],
  // 计数由服务端从 base64 重算，patch 不接受 triangleCount/vertexCount。
  mesh: ['positionsBase64', 'indicesBase64', 'normalsBase64', 'style'],
}

const STYLE_FIELDS = ['name', 'color', 'group', 'visible', 'locked'] as const
const STYLE_STRING_FIELDS = ['name', 'color', 'group'] as const
const STYLE_BOOLEAN_FIELDS = ['visible', 'locked'] as const

/** 图层请求的字段白名单；多余字段 400，不静默忽略。 */
const CREATE_LAYER_FIELDS = ['name', 'color', 'visible', 'locked', 'parentId', 'order'] as const
const UPDATE_LAYER_PATCH_FIELDS = [
  'name',
  'color',
  'visible',
  'locked',
  'parentId',
  'order',
] as const

const GEO_OBJECT_KINDS = [
  'point',
  'line',
  'polyline',
  'circle',
  'arc',
  'ellipse',
  'spline',
  'trimmed-curve',
  'offset-curve',
  'planar-surface',
  'extrude-surface',
  'revolve-surface',
  'loft-surface',
  'sweep-surface',
  'patch-surface',
  'mesh',
] as const

type ParseFailure = { readonly ok: false; readonly message: string; readonly field?: string }
type ParseResult<T> = { readonly ok: true; readonly value: T } | ParseFailure

/** 创建规格：字段与 `GeoStore` 的 create* 参数一一对应。 */
type CreateSpec =
  | { readonly kind: 'point'; readonly point: Vec3; readonly style?: GeoStyle }
  | {
      readonly kind: 'line'
      readonly start: GeoObjectId
      readonly end: GeoObjectId
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'polyline'
      readonly points: readonly GeoObjectId[]
      readonly closed: boolean
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'circle'
      readonly center: GeoObjectId
      readonly normal: Vec3
      readonly radius: number
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'arc'
      readonly start: GeoObjectId
      readonly through: GeoObjectId
      readonly end: GeoObjectId
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'ellipse'
      readonly center: GeoObjectId
      readonly normal: Vec3
      readonly majorRadius: number
      readonly minorRadius: number
      readonly rotation: number
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'spline'
      readonly fitPoints: readonly GeoObjectId[]
      readonly closed: boolean
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'trimmed-curve'
      readonly source: GeoObjectId
      readonly start: number
      readonly end: number
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'offset-curve'
      readonly source: GeoObjectId
      readonly distance: number
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'planar-surface'
      readonly origin: GeoObjectId
      readonly u: GeoObjectId
      readonly v: GeoObjectId
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'extrude-surface'
      readonly profile: readonly GeoObjectId[]
      readonly vector: Vec3
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'revolve-surface'
      readonly profile: readonly GeoObjectId[]
      readonly axisOrigin: Vec3
      readonly axisDirection: Vec3
      readonly angle: number
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'loft-surface'
      readonly sections: readonly (readonly GeoObjectId[])[]
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'sweep-surface'
      readonly profile: readonly GeoObjectId[]
      readonly path: readonly GeoObjectId[]
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'patch-surface'
      readonly boundaries: readonly (readonly GeoObjectId[])[]
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'mesh'
      readonly positions: Float32Array
      readonly indices: Uint32Array
      readonly normals?: Float32Array
      readonly style?: GeoStyle
    }

/** 更新补丁的中间形态：先按字段类型收齐，再按对象 kind 分派给 store。 */
interface UpdatePatch {
  point?: Vec3
  start?: GeoObjectId
  through?: GeoObjectId
  end?: GeoObjectId
  points?: readonly GeoObjectId[]
  closed?: boolean
  center?: GeoObjectId
  normal?: Vec3
  radius?: number
  majorRadius?: number
  minorRadius?: number
  rotation?: number
  fitPoints?: readonly GeoObjectId[]
  /**
   * trimmed-curve 的区间端点。不能沿用 `start`/`end`：line/arc 的同名字段是
   * 点引用（string），合并进同一个 patch 包会让类型收窄变成运行期猜测。
   */
  trimStart?: number
  trimEnd?: number
  /** offset-curve 的带符号距离（米，正 = 外扩）。 */
  offsetDistance?: number
  origin?: GeoObjectId
  u?: GeoObjectId
  v?: GeoObjectId
  profile?: readonly GeoObjectId[]
  vector?: Vec3
  axisOrigin?: Vec3
  axisDirection?: Vec3
  angle?: number
  sections?: readonly (readonly GeoObjectId[])[]
  path?: readonly GeoObjectId[]
  boundaries?: readonly (readonly GeoObjectId[])[]
  /** 网格的 base64 补丁：省略 = 不改；服务端合并现有字节后交给 store 重编码。 */
  positionsBase64?: string
  indicesBase64?: string
  normalsBase64?: string
  style?: GeoStyle
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isVec3(value: unknown): value is Vec3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
  )
}

function isGeoObjectKind(value: unknown): value is GeoObjectKind {
  return typeof value === 'string' && GEO_OBJECT_KINDS.some((kind) => kind === value)
}

function fail(message: string, field?: string): ParseFailure {
  const failure: { ok: false; message: string; field?: string } = { ok: false, message }
  if (field !== undefined) failure.field = field
  return failure
}

function okay<T>(value: T): ParseResult<T> {
  return { ok: true, value }
}

/** 字段白名单：返回第一个多余字段名（`exactOptionalPropertyTypes` 下不能靠展开吞掉）。 */
function firstUnknownKey(
  value: Record<string, unknown>,
  allowed: readonly string[],
): string | undefined {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) return key
  }
  return undefined
}

function parseId(value: unknown, field: string): ParseResult<GeoObjectId> {
  if (value === undefined) return fail(`缺少 ${field}（几何对象 id）`, field)
  if (typeof value !== 'string' || value === '') {
    return fail(`${field} 必须是非空字符串 id`, field)
  }
  return okay(value)
}

function parseVec3(value: unknown, field: string): ParseResult<Vec3> {
  if (value === undefined) return fail(`缺少 ${field}（三个有限数字组成的坐标）`, field)
  if (!isVec3(value)) {
    return fail(`${field} 必须是三个有限数字组成的数组 [x, y, z]`, field)
  }
  return okay(value)
}

/**
 * 数字字段：这里只判“是不是有限数字”，**不判几何有效性**。
 * 半径 ≤ 容差、长短轴写反、法向为零都交给 `bio-geo` 校验器 → 422 带 issues，
 * HTTP 层若先入为主地报 400，错误码就会和 store 的写闸门分叉。
 */
function parseNumber(value: unknown, field: string): ParseResult<number> {
  if (value === undefined) return fail(`缺少 ${field}（有限数字）`, field)
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fail(`${field} 必须是有限数字`, field)
  }
  return okay(value)
}

function parseIdArray(value: unknown, field: string): ParseResult<readonly GeoObjectId[]> {
  if (value === undefined) return fail(`缺少 ${field}（点引用数组）`, field)
  if (!Array.isArray(value)) return fail(`${field} 必须是点引用数组`, field)
  const items: readonly unknown[] = value
  const ids: GeoObjectId[] = []
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    if (typeof item !== 'string' || item === '') {
      return fail(`${field}[${index}] 必须是非空字符串 id`, `${field}[${index}]`)
    }
    ids.push(item)
  }
  return okay(ids)
}

/**
 * 二维点引用数组（放样截面 / patch 边界）：外层与每个内层都是 id 数组。
 *
 * 每行的 id 形状与 `parseIdArray` 同一口径；行数/每行点数（≥2 截面、≥3 点、
 * 恰好 4 条边界）属于几何契约，交给 `bio-geo` 校验器 → 422，HTTP 层不重复判断。
 */
function parseIdMatrix(
  value: unknown,
  field: string,
): ParseResult<readonly (readonly GeoObjectId[])[]> {
  if (value === undefined) return fail(`缺少 ${field}（点引用数组的数组）`, field)
  if (!Array.isArray(value)) return fail(`${field} 必须是点引用数组的数组`, field)
  const items: readonly unknown[] = value
  const rows: GeoObjectId[][] = []
  for (let index = 0; index < items.length; index += 1) {
    const row = parseIdArray(items[index], `${field}[${index}]`)
    if (!row.ok) return row
    rows.push([...row.value])
  }
  return okay(rows)
}

function parseLayerId(value: unknown, field: string): ParseResult<GeoLayerId> {
  if (value === undefined) return fail(`缺少 ${field}（图层 id）`, field)
  if (typeof value !== 'string' || value === '') {
    return fail(`${field} 必须是非空字符串 id`, field)
  }
  return okay(value)
}

function parseObjectIdArray(value: unknown, field: string): ParseResult<readonly GeoObjectId[]> {
  if (value === undefined) return fail(`缺少 ${field}（对象 id 数组）`, field)
  if (!Array.isArray(value)) return fail(`${field} 必须是对象 id 数组`, field)
  const items: readonly unknown[] = value
  const ids: GeoObjectId[] = []
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    if (typeof item !== 'string' || item === '') {
      return fail(`${field}[${index}] 必须是非空字符串 id`, `${field}[${index}]`)
    }
    ids.push(item)
  }
  return okay(ids)
}

/**
 * 图层字段的“形状”校验：只判类型，名称规则/颜色格式/order 是否整数交给
 * `bio-geo` 校验器（失败会映射成 400 的 `geo-layer-invalid`），避免两处规则漂移。
 */
function parseLayerName(value: unknown, field: string): ParseResult<string> {
  if (typeof value !== 'string' || value === '') {
    return fail(`${field} 必须是非空字符串（1–64 字符）`, field)
  }
  return okay(value)
}

function parseOptionalLayerString(
  value: unknown,
  field: string,
): ParseResult<string | undefined> {
  if (value === undefined) return okay(undefined)
  if (typeof value !== 'string' || value === '') {
    return fail(`${field} 必须是非空字符串`, field)
  }
  return okay(value)
}

function parseOptionalLayerBoolean(
  value: unknown,
  field: string,
): ParseResult<boolean | undefined> {
  if (value === undefined) return okay(undefined)
  if (typeof value !== 'boolean') return fail(`${field} 必须是布尔值`, field)
  return okay(value)
}

function parseOptionalLayerOrder(value: unknown, field: string): ParseResult<number | undefined> {
  if (value === undefined) return okay(undefined)
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fail(`${field} 必须是有限整数`, field)
  }
  return okay(value)
}

/**
 * 样式：允许整体缺省；给了就逐字段校验。
 *
 * 未知样式字段报 400 而不是丢弃：静默丢弃会让客户端以为"改名成功了"，
 * 而服务端根本没存。
 */
function parseStyle(value: unknown, field: string): ParseResult<GeoStyle | undefined> {
  if (value === undefined) return okay(undefined)
  if (!isRecord(value)) return fail(`${field} 必须是对象`, field)
  const unknownKey = firstUnknownKey(value, STYLE_FIELDS)
  if (unknownKey !== undefined) {
    return fail(`${field} 含未知字段 ${unknownKey}；只接受 ${STYLE_FIELDS.join(', ')}`, `${field}.${unknownKey}`)
  }
  const style: GeoStyle = {}
  for (const key of STYLE_STRING_FIELDS) {
    const entry = value[key]
    if (entry === undefined) continue
    if (typeof entry !== 'string') return fail(`${field}.${key} 必须是字符串`, `${field}.${key}`)
    style[key] = entry
  }
  for (const key of STYLE_BOOLEAN_FIELDS) {
    const entry = value[key]
    if (entry === undefined) continue
    if (typeof entry !== 'boolean') return fail(`${field}.${key} 必须是布尔值`, `${field}.${key}`)
    style[key] = entry
  }
  return okay(Object.keys(style).length === 0 ? undefined : style)
}

function parseMeshGeometry(body: Record<string, unknown>): ParseResult<GeoMeshInput> {
  const positionsBase64 = body['positionsBase64']
  if (typeof positionsBase64 !== 'string') {
    return fail('缺少 positionsBase64（Float32Array 小端字节的 base64）', 'positionsBase64')
  }
  const indicesBase64 = body['indicesBase64']
  if (typeof indicesBase64 !== 'string') {
    return fail('缺少 indicesBase64（Uint32Array 小端字节的 base64）', 'indicesBase64')
  }
  const normalsBase64 = body['normalsBase64']
  if (normalsBase64 !== undefined && typeof normalsBase64 !== 'string') {
    return fail('normalsBase64 必须是 base64 字符串', 'normalsBase64')
  }
  /*
   * 计数（triangleCount / vertexCount）即使传了也**不用**：长度由解码后的数组
   * 决定，写闸门再校验一次。客户端给错计数只会误导，服务端不应把它当输入。
   */
  const decoded =
    normalsBase64 === undefined
      ? decodeMeshBase64(positionsBase64, indicesBase64)
      : decodeMeshBase64(positionsBase64, indicesBase64, normalsBase64)
  if (decoded === undefined) {
    return fail(
      'positionsBase64 / indicesBase64 / normalsBase64 不是合法 base64，' +
        '或解码后字节长度不是 4 的倍数',
      'positionsBase64',
    )
  }
  return okay(decoded)
}

function parseCreateBody(body: unknown): ParseResult<CreateSpec> {
  if (!isRecord(body)) return fail('请求体必须是 JSON 对象', 'body')
  // 明确拒绝而不是忽略：客户端若传 layerId，说明它期待“直接建到某层”，
  // 但契约是“新对象进当前层”。静默忽略会让它以为生效了。
  if (body['layerId'] !== undefined) {
    return fail(
      '创建对象一律进入当前图层（currentLayerId），不接受 layerId；' +
        '改图层归属请用 POST /api/geo/layers/assign',
      'layerId',
    )
  }
  const kindValue = body['kind']
  if (!isGeoObjectKind(kindValue)) {
    return fail(
      `kind 必须是 point / line / polyline / circle / arc / ellipse / spline / ` +
        `trimmed-curve / offset-curve / planar-surface / extrude-surface / ` +
        `revolve-surface / loft-surface / sweep-surface / patch-surface / mesh，实际是 ${String(kindValue)}`,
      'kind',
    )
  }
  const kind = kindValue
  const unknownKey = firstUnknownKey(body, CREATE_FIELDS[kind])
  if (unknownKey !== undefined) {
    return fail(
      `创建 ${kind} 不接受字段 ${unknownKey}；只接受 ${CREATE_FIELDS[kind].join(', ')}`,
      unknownKey,
    )
  }
  const styleResult = parseStyle(body['style'], 'style')
  if (!styleResult.ok) return styleResult
  const style = styleResult.value

  switch (kind) {
    case 'point': {
      const point = parseVec3(body['point'], 'point')
      if (!point.ok) return point
      return okay(
        style === undefined
          ? { kind, point: point.value }
          : { kind, point: point.value, style },
      )
    }
    case 'line': {
      const start = parseId(body['start'], 'start')
      if (!start.ok) return start
      const end = parseId(body['end'], 'end')
      if (!end.ok) return end
      return okay(
        style === undefined
          ? { kind, start: start.value, end: end.value }
          : { kind, start: start.value, end: end.value, style },
      )
    }
    case 'polyline': {
      const points = parseIdArray(body['points'], 'points')
      if (!points.ok) return points
      const closedValue = body['closed']
      if (closedValue !== undefined && typeof closedValue !== 'boolean') {
        return fail('closed 必须是布尔值', 'closed')
      }
      const closed = closedValue === true
      return okay(
        style === undefined
          ? { kind, points: points.value, closed }
          : { kind, points: points.value, closed, style },
      )
    }
    case 'circle': {
      const center = parseId(body['center'], 'center')
      if (!center.ok) return center
      const normal = parseVec3(body['normal'], 'normal')
      if (!normal.ok) return normal
      const radius = parseNumber(body['radius'], 'radius')
      if (!radius.ok) return radius
      return okay(
        style === undefined
          ? { kind, center: center.value, normal: normal.value, radius: radius.value }
          : { kind, center: center.value, normal: normal.value, radius: radius.value, style },
      )
    }
    case 'arc': {
      const start = parseId(body['start'], 'start')
      if (!start.ok) return start
      const through = parseId(body['through'], 'through')
      if (!through.ok) return through
      const end = parseId(body['end'], 'end')
      if (!end.ok) return end
      return okay(
        style === undefined
          ? { kind, start: start.value, through: through.value, end: end.value }
          : { kind, start: start.value, through: through.value, end: end.value, style },
      )
    }
    case 'ellipse': {
      const center = parseId(body['center'], 'center')
      if (!center.ok) return center
      const normal = parseVec3(body['normal'], 'normal')
      if (!normal.ok) return normal
      const majorRadius = parseNumber(body['majorRadius'], 'majorRadius')
      if (!majorRadius.ok) return majorRadius
      const minorRadius = parseNumber(body['minorRadius'], 'minorRadius')
      if (!minorRadius.ok) return minorRadius
      const rotationValue = body['rotation']
      if (
        rotationValue !== undefined &&
        (typeof rotationValue !== 'number' || !Number.isFinite(rotationValue))
      ) {
        return fail('rotation 必须是有限数字（绕法向的弧度）', 'rotation')
      }
      const rotation = rotationValue === undefined ? 0 : rotationValue
      return okay(
        style === undefined
          ? {
              kind,
              center: center.value,
              normal: normal.value,
              majorRadius: majorRadius.value,
              minorRadius: minorRadius.value,
              rotation,
            }
          : {
              kind,
              center: center.value,
              normal: normal.value,
              majorRadius: majorRadius.value,
              minorRadius: minorRadius.value,
              rotation,
              style,
            },
      )
    }
    case 'spline': {
      const fitPoints = parseIdArray(body['fitPoints'], 'fitPoints')
      if (!fitPoints.ok) return fitPoints
      const closedValue = body['closed']
      if (closedValue !== undefined && typeof closedValue !== 'boolean') {
        return fail('closed 必须是布尔值', 'closed')
      }
      const closed = closedValue === true
      return okay(
        style === undefined
          ? { kind, fitPoints: fitPoints.value, closed }
          : { kind, fitPoints: fitPoints.value, closed, style },
      )
    }
    case 'trimmed-curve': {
      const source = parseId(body['source'], 'source')
      if (!source.ok) return source
      // 只判“是不是有限数字”；[0,1] 与 start<end 属于内核/文档契约，交给
      // bio-geo 校验器 → 422 带新错误码，避免 HTTP 与写闸门两套判据。
      const start = parseNumber(body['start'], 'start')
      if (!start.ok) return start
      const end = parseNumber(body['end'], 'end')
      if (!end.ok) return end
      return okay(
        style === undefined
          ? { kind, source: source.value, start: start.value, end: end.value }
          : { kind, source: source.value, start: start.value, end: end.value, style },
      )
    }
    case 'offset-curve': {
      const source = parseId(body['source'], 'source')
      if (!source.ok) return source
      const distance = parseNumber(body['distance'], 'distance')
      if (!distance.ok) return distance
      return okay(
        style === undefined
          ? { kind, source: source.value, distance: distance.value }
          : { kind, source: source.value, distance: distance.value, style },
      )
    }
    case 'planar-surface': {
      const origin = parseId(body['origin'], 'origin')
      if (!origin.ok) return origin
      const u = parseId(body['u'], 'u')
      if (!u.ok) return u
      const v = parseId(body['v'], 'v')
      if (!v.ok) return v
      return okay(
        style === undefined
          ? { kind, origin: origin.value, u: u.value, v: v.value }
          : { kind, origin: origin.value, u: u.value, v: v.value, style },
      )
    }
    case 'extrude-surface': {
      const profile = parseIdArray(body['profile'], 'profile')
      if (!profile.ok) return profile
      const vector = parseVec3(body['vector'], 'vector')
      if (!vector.ok) return vector
      return okay(
        style === undefined
          ? { kind, profile: profile.value, vector: vector.value }
          : { kind, profile: profile.value, vector: vector.value, style },
      )
    }
    case 'revolve-surface': {
      const profile = parseIdArray(body['profile'], 'profile')
      if (!profile.ok) return profile
      const axisOrigin = parseVec3(body['axisOrigin'], 'axisOrigin')
      if (!axisOrigin.ok) return axisOrigin
      const axisDirection = parseVec3(body['axisDirection'], 'axisDirection')
      if (!axisDirection.ok) return axisDirection
      const angle = parseNumber(body['angle'], 'angle')
      if (!angle.ok) return angle
      return okay(
        style === undefined
          ? {
              kind,
              profile: profile.value,
              axisOrigin: axisOrigin.value,
              axisDirection: axisDirection.value,
              angle: angle.value,
            }
          : {
              kind,
              profile: profile.value,
              axisOrigin: axisOrigin.value,
              axisDirection: axisDirection.value,
              angle: angle.value,
              style,
            },
      )
    }
    case 'loft-surface': {
      const sections = parseIdMatrix(body['sections'], 'sections')
      if (!sections.ok) return sections
      return okay(
        style === undefined
          ? { kind, sections: sections.value }
          : { kind, sections: sections.value, style },
      )
    }
    case 'sweep-surface': {
      const profile = parseIdArray(body['profile'], 'profile')
      if (!profile.ok) return profile
      const path = parseIdArray(body['path'], 'path')
      if (!path.ok) return path
      return okay(
        style === undefined
          ? { kind, profile: profile.value, path: path.value }
          : { kind, profile: profile.value, path: path.value, style },
      )
    }
    case 'patch-surface': {
      const boundaries = parseIdMatrix(body['boundaries'], 'boundaries')
      if (!boundaries.ok) return boundaries
      return okay(
        style === undefined
          ? { kind, boundaries: boundaries.value }
          : { kind, boundaries: boundaries.value, style },
      )
    }
    case 'mesh': {
      const mesh = parseMeshGeometry(body)
      if (!mesh.ok) return mesh
      const decoded = mesh.value
      return okay(
        style === undefined
          ? {
              kind,
              positions: decoded.positions,
              indices: decoded.indices,
              ...(decoded.normals === undefined ? {} : { normals: decoded.normals }),
            }
          : {
              kind,
              positions: decoded.positions,
              indices: decoded.indices,
              ...(decoded.normals === undefined ? {} : { normals: decoded.normals }),
              style,
            },
      )
    }
  }
}

/**
 * 批量创建请求体：`{objects:[spec...]}`，每个 spec 与 `POST /api/geo/objects`
 * 完全同形（含 style；`layerId` 仍按“新对象进当前层”拒绝）。
 *
 * 先整批解析、再一次性写入：任何一条形状非法都在这里回 400，`GeoStore` 连
 * 不可变副本都不会构造；形状合法但几何/引用不合法时由写闸门的全量校验回 422。
 * 两条路径都保证**零写入**，不会出现“前几条成功、后几条失败”的半批。
 */
function parseBatchBody(body: unknown): ParseResult<readonly CreateSpec[]> {
  if (!isRecord(body)) return fail('请求体必须是 JSON 对象', 'body')
  const unknownKey = firstUnknownKey(body, ['objects'])
  if (unknownKey !== undefined) {
    return fail(`批量创建不接受字段 ${unknownKey}；只接受 objects`, unknownKey)
  }
  const objects = body['objects']
  if (!Array.isArray(objects)) {
    return fail('objects 必须是创建规格数组', 'objects')
  }
  if (objects.length === 0) {
    return fail('objects 不能是空数组（没有对象可创建）', 'objects')
  }
  const specs: CreateSpec[] = []
  for (let index = 0; index < objects.length; index += 1) {
    const parsed = parseCreateBody(objects[index])
    if (!parsed.ok) {
      // 字段路径重定基到数组位置：客户端能直接定位到 objects[2].radius，
      // 而不是拿到一个看起来像单条创建的错误。
      const prefix = `objects[${index}]`
      return fail(
        `${prefix}：${parsed.message}`,
        parsed.field === undefined ? prefix : `${prefix}.${parsed.field}`,
      )
    }
    specs.push(parsed.value)
  }
  return okay(specs)
}

function parseUpdatePatchFields(
  kind: GeoObjectKind,
  value: Record<string, unknown>,
): ParseResult<UpdatePatch> {
  const patch: UpdatePatch = {}
  switch (kind) {
    case 'point': {
      if (value['point'] !== undefined) {
        const point = parseVec3(value['point'], 'patch.point')
        if (!point.ok) return point
        patch.point = point.value
      }
      break
    }
    case 'line': {
      if (value['start'] !== undefined) {
        const start = parseId(value['start'], 'patch.start')
        if (!start.ok) return start
        patch.start = start.value
      }
      if (value['end'] !== undefined) {
        const end = parseId(value['end'], 'patch.end')
        if (!end.ok) return end
        patch.end = end.value
      }
      break
    }
    case 'polyline': {
      if (value['points'] !== undefined) {
        const points = parseIdArray(value['points'], 'patch.points')
        if (!points.ok) return points
        patch.points = points.value
      }
      if (value['closed'] !== undefined) {
        if (typeof value['closed'] !== 'boolean') {
          return fail('patch.closed 必须是布尔值', 'patch.closed')
        }
        patch.closed = value['closed']
      }
      break
    }
    case 'circle': {
      if (value['center'] !== undefined) {
        const center = parseId(value['center'], 'patch.center')
        if (!center.ok) return center
        patch.center = center.value
      }
      if (value['normal'] !== undefined) {
        const normal = parseVec3(value['normal'], 'patch.normal')
        if (!normal.ok) return normal
        patch.normal = normal.value
      }
      if (value['radius'] !== undefined) {
        const radius = parseNumber(value['radius'], 'patch.radius')
        if (!radius.ok) return radius
        patch.radius = radius.value
      }
      break
    }
    case 'arc': {
      for (const field of ['start', 'through', 'end'] as const) {
        if (value[field] === undefined) continue
        const ref = parseId(value[field], `patch.${field}`)
        if (!ref.ok) return ref
        patch[field] = ref.value
      }
      break
    }
    case 'ellipse': {
      if (value['center'] !== undefined) {
        const center = parseId(value['center'], 'patch.center')
        if (!center.ok) return center
        patch.center = center.value
      }
      if (value['normal'] !== undefined) {
        const normal = parseVec3(value['normal'], 'patch.normal')
        if (!normal.ok) return normal
        patch.normal = normal.value
      }
      for (const field of ['majorRadius', 'minorRadius', 'rotation'] as const) {
        if (value[field] === undefined) continue
        const number = parseNumber(value[field], `patch.${field}`)
        if (!number.ok) return number
        patch[field] = number.value
      }
      break
    }
    case 'spline': {
      if (value['fitPoints'] !== undefined) {
        const fitPoints = parseIdArray(value['fitPoints'], 'patch.fitPoints')
        if (!fitPoints.ok) return fitPoints
        patch.fitPoints = fitPoints.value
      }
      if (value['closed'] !== undefined) {
        if (typeof value['closed'] !== 'boolean') {
          return fail('patch.closed 必须是布尔值', 'patch.closed')
        }
        patch.closed = value['closed']
      }
      break
    }
    case 'trimmed-curve': {
      for (const [field, key] of [
        ['start', 'trimStart'],
        ['end', 'trimEnd'],
      ] as const) {
        if (value[field] === undefined) continue
        const number = parseNumber(value[field], `patch.${field}`)
        if (!number.ok) return number
        patch[key] = number.value
      }
      break
    }
    case 'offset-curve': {
      if (value['distance'] !== undefined) {
        const distance = parseNumber(value['distance'], 'patch.distance')
        if (!distance.ok) return distance
        patch.offsetDistance = distance.value
      }
      break
    }
    case 'planar-surface': {
      for (const field of ['origin', 'u', 'v'] as const) {
        if (value[field] === undefined) continue
        const ref = parseId(value[field], `patch.${field}`)
        if (!ref.ok) return ref
        patch[field] = ref.value
      }
      break
    }
    case 'extrude-surface': {
      if (value['profile'] !== undefined) {
        const profile = parseIdArray(value['profile'], 'patch.profile')
        if (!profile.ok) return profile
        patch.profile = profile.value
      }
      if (value['vector'] !== undefined) {
        const vector = parseVec3(value['vector'], 'patch.vector')
        if (!vector.ok) return vector
        patch.vector = vector.value
      }
      break
    }
    case 'revolve-surface': {
      if (value['profile'] !== undefined) {
        const profile = parseIdArray(value['profile'], 'patch.profile')
        if (!profile.ok) return profile
        patch.profile = profile.value
      }
      for (const field of ['axisOrigin', 'axisDirection'] as const) {
        if (value[field] === undefined) continue
        const vector = parseVec3(value[field], `patch.${field}`)
        if (!vector.ok) return vector
        patch[field] = vector.value
      }
      if (value['angle'] !== undefined) {
        const angle = parseNumber(value['angle'], 'patch.angle')
        if (!angle.ok) return angle
        patch.angle = angle.value
      }
      break
    }
    case 'loft-surface': {
      if (value['sections'] !== undefined) {
        const sections = parseIdMatrix(value['sections'], 'patch.sections')
        if (!sections.ok) return sections
        patch.sections = sections.value
      }
      break
    }
    case 'sweep-surface': {
      for (const field of ['profile', 'path'] as const) {
        if (value[field] === undefined) continue
        const refs = parseIdArray(value[field], `patch.${field}`)
        if (!refs.ok) return refs
        patch[field] = refs.value
      }
      break
    }
    case 'patch-surface': {
      if (value['boundaries'] !== undefined) {
        const boundaries = parseIdMatrix(value['boundaries'], 'patch.boundaries')
        if (!boundaries.ok) return boundaries
        patch.boundaries = boundaries.value
      }
      break
    }
    case 'mesh': {
      for (const field of ['positionsBase64', 'indicesBase64', 'normalsBase64'] as const) {
        if (value[field] === undefined) continue
        if (typeof value[field] !== 'string') {
          return fail(`patch.${field} 必须是 base64 字符串`, `patch.${field}`)
        }
        patch[field] = value[field]
      }
      break
    }
  }
  const style = parseStyle(value['style'], 'patch.style')
  if (!style.ok) return style
  if (style.value !== undefined) patch.style = style.value
  return okay(patch)
}

/** 409 的引用者摘要：客户端列表只用到 id/kind/name，不必回传整个对象定义。 */
function referrerSummary(object: GeoObjectDef): Record<string, unknown> {
  const summary: Record<string, unknown> = { id: object.id, kind: object.kind }
  if (object.style?.name !== undefined) summary['name'] = object.style.name
  return summary
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function badRequest(message: string, field?: string): GeoApiResponse {
  const error: Record<string, unknown> = { code: 'geo-invalid-parameter', message }
  if (field !== undefined) error['field'] = field
  return { status: 400, body: { ok: false, error } }
}

/**
 * 3dm 交换的硬失败：`geo-3dm-invalid`（400）。
 *
 * 与 `geo-invalid-parameter` 区分开：客户端按 code 分流，"这个文件不是 3dm/
 * 已损坏"要给用户换文件的操作入口（重新选文件），而不是让他去改请求字段。
 */
function threeDmInvalid(message: string, field?: string): GeoApiResponse {
  const error: Record<string, unknown> = { code: 'geo-3dm-invalid', message }
  if (field !== undefined) error['field'] = field
  return { status: 400, body: { ok: false, error } }
}

/**
 * 存储层错误 → HTTP 状态。图层码按“客户端能不能自己修”分档：
 * 404 引用不存在（含 layer-not-found）；400 字段/命名/父环错误（改参数可修）；
 * 409 与文档状态冲突（最后一层、当前层、层上还有对象）；422 其余文档问题。
 */
function statusOfStoreError(code: GeoStoreError['code']): number {
  switch (code) {
    case 'geo-not-found':
    case 'geo-layer-not-found':
      return 404
    case 'geo-layer-invalid':
    case 'geo-layer-name-duplicate':
    case 'geo-layer-cycle':
      return 400
    case 'geo-in-use':
    case 'geo-layer-last':
    case 'geo-layer-current':
    case 'geo-layer-in-use':
      return 409
    default:
      return 422
  }
}

function storeErrorResponse(error: unknown): GeoApiResponse {
  if (!(error instanceof GeoStoreError)) throw error
  const detail: Record<string, unknown> = { code: error.code, message: error.message }
  if (error.issues !== undefined) detail['issues'] = error.issues
  if (error.referrers !== undefined) {
    detail['referrers'] = error.referrers.map(referrerSummary)
  }
  // 图层冲突/引用错误要带“是哪一层、有哪些对象”，客户端才能直接给操作入口。
  if (error.layerId !== undefined) detail['layerId'] = error.layerId
  if (error.objectIds !== undefined) detail['objectIds'] = error.objectIds
  return { status: statusOfStoreError(error.code), body: { ok: false, error: detail } }
}

function openFailed(path: string, message: string, issues?: readonly GeoIssue[]): GeoApiResponse {
  const error: Record<string, unknown> = {
    code: 'geo-open-failed',
    message: `打开几何文档失败：${path}；${message}`,
  }
  if (issues !== undefined) error['issues'] = issues
  return { status: 422, body: { ok: false, error } }
}

/**
 * 构造几何服务：一个实例 = 一份内存文档 + 一条撤销历史 + `dataDir`。
 *
 * 保存/打开用**同步** fs：文档很小（对象层，不含网格），同步写让"写临时文件 →
 * rename"在同一轮事件循环里完成，不会与并发的另一个保存交错；同时让单测不必
 * 引入轮询等待。
 */
export function createGeoService(options: GeoApiOptions): GeoService {
  const store = new GeoStore()
  const documentPath = join(options.dataDir, GEO_DOCUMENT_FILENAME)

  /** 成功响应统一携带文档与历史：客户端据一份响应就能重画，不需要二次 GET。 */
  function snapshot(): Record<string, unknown> {
    return { document: store.document, history: store.history }
  }

  function state(): GeoApiResponse {
    return { status: 200, body: { ok: true, ...snapshot() } }
  }

  function createFromSpec(spec: CreateSpec): GeoObjectId {
    switch (spec.kind) {
      case 'point':
        return store.createPoint(spec.point, spec.style)
      case 'line':
        return store.createLine(spec.start, spec.end, spec.style)
      case 'polyline':
        return store.createPolyline(spec.points, spec.closed, spec.style)
      case 'circle':
        return store.createCircle(spec.center, spec.normal, spec.radius, spec.style)
      case 'arc':
        return store.createArc(spec.start, spec.through, spec.end, spec.style)
      case 'ellipse':
        return store.createEllipse(
          spec.center,
          spec.normal,
          spec.majorRadius,
          spec.minorRadius,
          spec.rotation,
          spec.style,
        )
      case 'spline':
        return store.createSpline(spec.fitPoints, spec.closed, spec.style)
      case 'trimmed-curve':
        return store.createTrimmedCurve(spec.source, spec.start, spec.end, spec.style)
      case 'offset-curve':
        return store.createOffsetCurve(spec.source, spec.distance, spec.style)
      case 'planar-surface':
        return store.createPlanarSurface(spec.origin, spec.u, spec.v, spec.style)
      case 'extrude-surface':
        return store.createExtrudeSurface(spec.profile, spec.vector, spec.style)
      case 'revolve-surface':
        return store.createRevolveSurface(
          spec.profile,
          spec.axisOrigin,
          spec.axisDirection,
          spec.angle,
          spec.style,
        )
      case 'loft-surface':
        return store.createLoftSurface(spec.sections, spec.style)
      case 'sweep-surface':
        return store.createSweepSurface(spec.profile, spec.path, spec.style)
      case 'patch-surface':
        return store.createPatchSurface(spec.boundaries, spec.style)
      case 'mesh':
        return store.createMesh(
          {
            positions: spec.positions,
            indices: spec.indices,
            ...(spec.normals === undefined ? {} : { normals: spec.normals }),
          },
          spec.style,
        )
    }
  }

  function create(body: unknown): GeoApiResponse {
    const parsed = parseCreateBody(body)
    if (!parsed.ok) return badRequest(parsed.message, parsed.field)
    try {
      const id = createFromSpec(parsed.value)
      return { status: 200, body: { ok: true, ...snapshot(), id } }
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  /**
   * 批量创建（P174）：响应体是 `{ok, ids, document, history}`——`ids` 与请求
   * `objects` 顺序一一对应，客户端据此选中第一段/全部交点。
   *
   * 与单条创建共用 `parseCreateBody`，不维护第二套字段白名单；写入走
   * `GeoStore.createObjects`，它内部只 push 一条历史。
   */
  function createBatch(body: unknown): GeoApiResponse {
    const parsed = parseBatchBody(body)
    if (!parsed.ok) return badRequest(parsed.message, parsed.field)
    try {
      const ids = store.createObjects(parsed.value)
      return { status: 200, body: { ok: true, ...snapshot(), ids } }
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  function update(body: unknown): GeoApiResponse {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const unknownKey = firstUnknownKey(body, ['id', 'patch'])
    if (unknownKey !== undefined) {
      return badRequest(`更新请求不接受字段 ${unknownKey}；只接受 id, patch`, unknownKey)
    }
    const id = parseId(body['id'], 'id')
    if (!id.ok) return badRequest(id.message, id.field)
    const patchValue = body['patch']
    if (!isRecord(patchValue)) return badRequest('patch 必须是对象', 'patch')
    // 明确拒绝而不是忽略：客户端若试图改 id/kind，说明它按错误的契约在写入。
    if (patchValue['id'] !== undefined || patchValue['kind'] !== undefined) {
      return badRequest('patch 不允许修改 id 或 kind', 'patch')
    }
    // 图层归属是独立写操作（一条 undo），不能混进对象 patch。
    if (patchValue['layerId'] !== undefined) {
      return badRequest(
        'patch 不接受 layerId；改图层归属请用 POST /api/geo/layers/assign',
        'patch.layerId',
      )
    }

    const document: ArchDocument = store.document
    const object = findGeoObject(document, id.value)
    if (object === undefined) {
      return storeErrorResponse(
        new GeoStoreError('geo-not-found', `未找到几何对象 ${id.value}`),
      )
    }
    const unknownPatchKey = firstUnknownKey(patchValue, PATCH_FIELDS[object.kind])
    if (unknownPatchKey !== undefined) {
      return badRequest(
        `${object.kind} 的 patch 不接受字段 ${unknownPatchKey}；只接受 ${PATCH_FIELDS[object.kind].join(', ')}`,
        `patch.${unknownPatchKey}`,
      )
    }
    const parsed = parseUpdatePatchFields(object.kind, patchValue)
    if (!parsed.ok) return badRequest(parsed.message, parsed.field)
    const patch = parsed.value

    try {
      switch (object.kind) {
        case 'point': {
          const target: { point?: Vec3; style?: Partial<GeoStyle> } = {}
          if (patch.point !== undefined) target.point = patch.point
          if (patch.style !== undefined) target.style = patch.style
          store.updatePoint(object.id, target)
          break
        }
        case 'line': {
          const target: {
            start?: GeoObjectId
            end?: GeoObjectId
            style?: Partial<GeoStyle>
          } = {}
          if (patch.start !== undefined) target.start = patch.start
          if (patch.end !== undefined) target.end = patch.end
          if (patch.style !== undefined) target.style = patch.style
          store.updateLine(object.id, target)
          break
        }
        case 'polyline': {
          const target: {
            points?: readonly GeoObjectId[]
            closed?: boolean
            style?: Partial<GeoStyle>
          } = {}
          if (patch.points !== undefined) target.points = patch.points
          if (patch.closed !== undefined) target.closed = patch.closed
          if (patch.style !== undefined) target.style = patch.style
          store.updatePolyline(object.id, target)
          break
        }
        case 'circle': {
          const target: {
            center?: GeoObjectId
            normal?: Vec3
            radius?: number
            style?: Partial<GeoStyle>
          } = {}
          if (patch.center !== undefined) target.center = patch.center
          if (patch.normal !== undefined) target.normal = patch.normal
          if (patch.radius !== undefined) target.radius = patch.radius
          if (patch.style !== undefined) target.style = patch.style
          store.updateCircle(object.id, target)
          break
        }
        case 'arc': {
          const target: {
            start?: GeoObjectId
            through?: GeoObjectId
            end?: GeoObjectId
            style?: Partial<GeoStyle>
          } = {}
          if (patch.start !== undefined) target.start = patch.start
          if (patch.through !== undefined) target.through = patch.through
          if (patch.end !== undefined) target.end = patch.end
          if (patch.style !== undefined) target.style = patch.style
          store.updateArc(object.id, target)
          break
        }
        case 'ellipse': {
          const target: {
            center?: GeoObjectId
            normal?: Vec3
            majorRadius?: number
            minorRadius?: number
            rotation?: number
            style?: Partial<GeoStyle>
          } = {}
          if (patch.center !== undefined) target.center = patch.center
          if (patch.normal !== undefined) target.normal = patch.normal
          if (patch.majorRadius !== undefined) target.majorRadius = patch.majorRadius
          if (patch.minorRadius !== undefined) target.minorRadius = patch.minorRadius
          if (patch.rotation !== undefined) target.rotation = patch.rotation
          if (patch.style !== undefined) target.style = patch.style
          store.updateEllipse(object.id, target)
          break
        }
        case 'spline': {
          const target: {
            fitPoints?: readonly GeoObjectId[]
            closed?: boolean
            style?: Partial<GeoStyle>
          } = {}
          if (patch.fitPoints !== undefined) target.fitPoints = patch.fitPoints
          if (patch.closed !== undefined) target.closed = patch.closed
          if (patch.style !== undefined) target.style = patch.style
          store.updateSpline(object.id, target)
          break
        }
        case 'trimmed-curve': {
          const target: { start?: number; end?: number; style?: Partial<GeoStyle> } = {}
          if (patch.trimStart !== undefined) target.start = patch.trimStart
          if (patch.trimEnd !== undefined) target.end = patch.trimEnd
          if (patch.style !== undefined) target.style = patch.style
          store.updateTrimmedCurve(object.id, target)
          break
        }
        case 'offset-curve': {
          const target: { distance?: number; style?: Partial<GeoStyle> } = {}
          if (patch.offsetDistance !== undefined) target.distance = patch.offsetDistance
          if (patch.style !== undefined) target.style = patch.style
          store.updateOffsetCurve(object.id, target)
          break
        }
        case 'planar-surface': {
          const target: {
            origin?: GeoObjectId
            u?: GeoObjectId
            v?: GeoObjectId
            style?: Partial<GeoStyle>
          } = {}
          if (patch.origin !== undefined) target.origin = patch.origin
          if (patch.u !== undefined) target.u = patch.u
          if (patch.v !== undefined) target.v = patch.v
          if (patch.style !== undefined) target.style = patch.style
          store.updatePlanarSurface(object.id, target)
          break
        }
        case 'extrude-surface': {
          const target: {
            profile?: readonly GeoObjectId[]
            vector?: Vec3
            style?: Partial<GeoStyle>
          } = {}
          if (patch.profile !== undefined) target.profile = patch.profile
          if (patch.vector !== undefined) target.vector = patch.vector
          if (patch.style !== undefined) target.style = patch.style
          store.updateExtrudeSurface(object.id, target)
          break
        }
        case 'revolve-surface': {
          const target: {
            profile?: readonly GeoObjectId[]
            axisOrigin?: Vec3
            axisDirection?: Vec3
            angle?: number
            style?: Partial<GeoStyle>
          } = {}
          if (patch.profile !== undefined) target.profile = patch.profile
          if (patch.axisOrigin !== undefined) target.axisOrigin = patch.axisOrigin
          if (patch.axisDirection !== undefined) target.axisDirection = patch.axisDirection
          if (patch.angle !== undefined) target.angle = patch.angle
          if (patch.style !== undefined) target.style = patch.style
          store.updateRevolveSurface(object.id, target)
          break
        }
        case 'loft-surface': {
          const target: {
            sections?: readonly (readonly GeoObjectId[])[]
            style?: Partial<GeoStyle>
          } = {}
          if (patch.sections !== undefined) target.sections = patch.sections
          if (patch.style !== undefined) target.style = patch.style
          store.updateLoftSurface(object.id, target)
          break
        }
        case 'sweep-surface': {
          const target: {
            profile?: readonly GeoObjectId[]
            path?: readonly GeoObjectId[]
            style?: Partial<GeoStyle>
          } = {}
          if (patch.profile !== undefined) target.profile = patch.profile
          if (patch.path !== undefined) target.path = patch.path
          if (patch.style !== undefined) target.style = patch.style
          store.updateSweepSurface(object.id, target)
          break
        }
        case 'patch-surface': {
          const target: {
            boundaries?: readonly (readonly GeoObjectId[])[]
            style?: Partial<GeoStyle>
          } = {}
          if (patch.boundaries !== undefined) target.boundaries = patch.boundaries
          if (patch.style !== undefined) target.style = patch.style
          store.updatePatchSurface(object.id, target)
          break
        }
        case 'mesh': {
          /*
           * 补丁可能只给一部分 base64：positions/indices 先与现有文档合并成完整
           * 两份再解码，交给 store 重编码；这样“只换 indices”也基于原 positions。
           * normals 只解码补丁显式给出的那份（合并语义交给 store）。
           */
          const geometryChanged =
            patch.positionsBase64 !== undefined ||
            patch.indicesBase64 !== undefined ||
            patch.normalsBase64 !== undefined
          const target: UpdateMeshPatch = {}
          if (geometryChanged) {
            const positionsBase64 = patch.positionsBase64 ?? object.positionsBase64
            const indicesBase64 = patch.indicesBase64 ?? object.indicesBase64
            /*
             * 只解码**补丁里显式给了**的 normals：没给就交给 store 的合并语义
             * （顶点数不变保留原法向、变了自动丢弃）。若在这里把旧 normals 也
             * 塞进 decoded，store 会以为调用方明确要求保留旧法向，改顶点数时
             * 反而变成一次 422。
             */
            const decoded =
              patch.normalsBase64 === undefined
                ? decodeMeshBase64(positionsBase64, indicesBase64)
                : decodeMeshBase64(positionsBase64, indicesBase64, patch.normalsBase64)
            if (decoded === undefined) {
              return badRequest(
                '网格 base64 无法解码，或解码后字节长度不是 4 的倍数',
                'patch.positionsBase64',
              )
            }
            target.positions = decoded.positions
            target.indices = decoded.indices
            if (decoded.normals !== undefined) target.normals = decoded.normals
          }
          if (patch.style !== undefined) target.style = patch.style
          store.updateMesh(object.id, target)
          break
        }
      }
    } catch (error) {
      return storeErrorResponse(error)
    }
    return { status: 200, body: { ok: true, ...snapshot() } }
  }

  /**
   * 曲面文档对象 → 内核 spec。
   *
   * 只做映射，不调内核、不创建曲面：UI 先拿这份 spec 再 `POST /api/geo/surface`，
   * 两条路由的输入形状完全一致。未知对象 404；存在但不是曲面 400（请求参数
   * objectId 指错了类型，客户端改一个 id 就能修）。
   */
  function surfaceSpec(objectId: string | null): GeoApiResponse {
    if (objectId === null || objectId === '') {
      return badRequest('缺少 objectId 查询参数（形如 sf-1）', 'objectId')
    }
    const document = store.document
    const object = findGeoObject(document, objectId)
    if (object === undefined) {
      return storeErrorResponse(
        new GeoStoreError('geo-not-found', `未找到几何对象 ${objectId}`),
      )
    }
    if (!isSurfaceKind(object.kind)) {
      return badRequest(
        `几何对象 ${objectId} 是 ${object.kind}，不是曲面；surface-spec 只解析曲面对象`,
        'objectId',
      )
    }
    const spec = resolveSurfaceGeometry(document, object)
    if (spec === undefined) {
      return {
        status: 422,
        body: {
          ok: false,
          error: {
            code: 'geo-invalid-document',
            message: `曲面 ${objectId} 的引用点不完整，无法解析为内核 spec`,
          },
        },
      }
    }
    return { status: 200, body: { ok: true, objectId, spec } }
  }

  /**
   * 曲线链 spec（P173）：只读解析来源链，不调内核、不产对象。
   *
   * 成功体是 `{ok, objectId, steps}`：`steps[0]` 一定是 base 曲线坐标，后面按
   * 从内到外的顺序是 trim/offset；UI 依次调 `createGeoCurve` → `trimGeoCurve` /
   * `offsetGeoCurve` 即可得到内核曲线。缺参 400、未知对象 404；链不可解
   * （line/polyline、坏引用）400，message 直接透出中文原因，客户端能提示改法。
   */
  function curveSpec(objectId: string | null): GeoApiResponse {
    if (objectId === null || objectId === '') {
      return badRequest('缺少 objectId 查询参数（形如 cv-3）', 'objectId')
    }
    const document = store.document
    const object = findGeoObject(document, objectId)
    if (object === undefined) {
      return storeErrorResponse(
        new GeoStoreError('geo-not-found', `未找到几何对象 ${objectId}`),
      )
    }
    const resolved = resolveCurveChain(document, objectId)
    if (!resolved.ok) {
      return badRequest(`几何对象 ${objectId} 不能生成 curve spec：${resolved.reason}`, 'objectId')
    }
    return { status: 200, body: { ok: true, objectId, steps: resolved.steps } }
  }

  function remove(body: unknown): GeoApiResponse {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const unknownKey = firstUnknownKey(body, ['id', 'force'])
    if (unknownKey !== undefined) {
      return badRequest(`删除请求不接受字段 ${unknownKey}；只接受 id, force`, unknownKey)
    }
    const id = parseId(body['id'], 'id')
    if (!id.ok) return badRequest(id.message, id.field)
    const forceValue = body['force']
    if (forceValue !== undefined && typeof forceValue !== 'boolean') {
      return badRequest('force 必须是布尔值', 'force')
    }
    try {
      const result = store.deleteObject(id.value, forceValue === true ? { force: true } : {})
      return {
        status: 200,
        body: { ok: true, ...snapshot(), deleted: result.deleted },
      }
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  // ─────────────────────────── 图层路由 ───────────────────────────

  function createLayer(body: unknown): GeoApiResponse {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const unknownKey = firstUnknownKey(body, CREATE_LAYER_FIELDS)
    if (unknownKey !== undefined) {
      return badRequest(
        `创建图层不接受字段 ${unknownKey}；只接受 ${CREATE_LAYER_FIELDS.join(', ')}`,
        unknownKey,
      )
    }
    const name = parseLayerName(body['name'], 'name')
    if (!name.ok) return badRequest(name.message, name.field)
    const color = parseOptionalLayerString(body['color'], 'color')
    if (!color.ok) return badRequest(color.message, color.field)
    const visible = parseOptionalLayerBoolean(body['visible'], 'visible')
    if (!visible.ok) return badRequest(visible.message, visible.field)
    const locked = parseOptionalLayerBoolean(body['locked'], 'locked')
    if (!locked.ok) return badRequest(locked.message, locked.field)
    const parentId = parseOptionalLayerString(body['parentId'], 'parentId')
    if (!parentId.ok) return badRequest(parentId.message, parentId.field)
    const order = parseOptionalLayerOrder(body['order'], 'order')
    if (!order.ok) return badRequest(order.message, order.field)

    const input: CreateLayerInput = { name: name.value }
    if (color.value !== undefined) input.color = color.value
    if (visible.value !== undefined) input.visible = visible.value
    if (locked.value !== undefined) input.locked = locked.value
    if (parentId.value !== undefined) input.parentId = parentId.value
    if (order.value !== undefined) input.order = order.value
    try {
      const id = store.createLayer(input)
      return { status: 200, body: { ok: true, ...snapshot(), id } }
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  function updateLayer(body: unknown): GeoApiResponse {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const unknownKey = firstUnknownKey(body, ['id', 'patch'])
    if (unknownKey !== undefined) {
      return badRequest(`更新图层不接受字段 ${unknownKey}；只接受 id, patch`, unknownKey)
    }
    const id = parseLayerId(body['id'], 'id')
    if (!id.ok) return badRequest(id.message, id.field)
    const patchValue = body['patch']
    if (!isRecord(patchValue)) return badRequest('patch 必须是对象', 'patch')
    const unknownPatchKey = firstUnknownKey(patchValue, UPDATE_LAYER_PATCH_FIELDS)
    if (unknownPatchKey !== undefined) {
      return badRequest(
        `图层 patch 不接受字段 ${unknownPatchKey}；只接受 ${UPDATE_LAYER_PATCH_FIELDS.join(', ')}`,
        `patch.${unknownPatchKey}`,
      )
    }
    const patch: UpdateLayerPatch = {}
    if (patchValue['name'] !== undefined) {
      const name = parseLayerName(patchValue['name'], 'patch.name')
      if (!name.ok) return badRequest(name.message, name.field)
      patch.name = name.value
    }
    for (const field of ['color', 'parentId'] as const) {
      if (patchValue[field] === undefined) continue
      const value = parseOptionalLayerString(patchValue[field], `patch.${field}`)
      if (!value.ok) return badRequest(value.message, value.field)
      if (value.value !== undefined) patch[field] = value.value
    }
    for (const field of ['visible', 'locked'] as const) {
      if (patchValue[field] === undefined) continue
      const value = parseOptionalLayerBoolean(patchValue[field], `patch.${field}`)
      if (!value.ok) return badRequest(value.message, value.field)
      if (value.value !== undefined) patch[field] = value.value
    }
    if (patchValue['order'] !== undefined) {
      const order = parseOptionalLayerOrder(patchValue['order'], 'patch.order')
      if (!order.ok) return badRequest(order.message, order.field)
      if (order.value !== undefined) patch.order = order.value
    }
    try {
      store.updateLayer(id.value, patch)
      return { status: 200, body: { ok: true, ...snapshot() } }
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  function deleteLayer(body: unknown): GeoApiResponse {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const unknownKey = firstUnknownKey(body, ['id', 'moveTo'])
    if (unknownKey !== undefined) {
      return badRequest(`删除图层不接受字段 ${unknownKey}；只接受 id, moveTo`, unknownKey)
    }
    const id = parseLayerId(body['id'], 'id')
    if (!id.ok) return badRequest(id.message, id.field)
    const moveTo = parseOptionalLayerString(body['moveTo'], 'moveTo')
    if (!moveTo.ok) return badRequest(moveTo.message, moveTo.field)
    try {
      const result = store.deleteLayer(
        id.value,
        moveTo.value === undefined ? undefined : { moveTo: moveTo.value },
      )
      return {
        status: 200,
        body: { ok: true, ...snapshot(), deleted: result.deleted, moved: result.moved },
      }
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  function setCurrentLayer(body: unknown): GeoApiResponse {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const unknownKey = firstUnknownKey(body, ['id'])
    if (unknownKey !== undefined) {
      return badRequest(`切换当前图层不接受字段 ${unknownKey}；只接受 id`, unknownKey)
    }
    const id = parseLayerId(body['id'], 'id')
    if (!id.ok) return badRequest(id.message, id.field)
    try {
      store.setCurrentLayer(id.value)
      return { status: 200, body: { ok: true, ...snapshot() } }
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  function assignLayer(body: unknown): GeoApiResponse {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const unknownKey = firstUnknownKey(body, ['ids', 'layerId'])
    if (unknownKey !== undefined) {
      return badRequest(`对象改图层不接受字段 ${unknownKey}；只接受 ids, layerId`, unknownKey)
    }
    const ids = parseObjectIdArray(body['ids'], 'ids')
    if (!ids.ok) return badRequest(ids.message, ids.field)
    const layerId = parseLayerId(body['layerId'], 'layerId')
    if (!layerId.ok) return badRequest(layerId.message, layerId.field)
    try {
      const assigned = store.assignLayer(ids.value, layerId.value)
      return { status: 200, body: { ok: true, ...snapshot(), ids: assigned } }
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  function undo(): GeoApiResponse {
    store.undo()
    return { status: 200, body: { ok: true, ...snapshot() } }
  }

  function redo(): GeoApiResponse {
    store.redo()
    return { status: 200, body: { ok: true, ...snapshot() } }
  }

  function reset(): GeoApiResponse {
    try {
      // `load` 校验后替换并清空两个历史栈；空文档必然合法，因此这里不会失败。
      store.load(emptyArchDocument())
    } catch (error) {
      return storeErrorResponse(error)
    }
    return { status: 200, body: { ok: true, ...snapshot() } }
  }

  function save(): GeoApiResponse {
    const tempPath =
      `${documentPath}.${process.pid}-${Date.now()}-` +
      `${Math.floor(Math.random() * 1_000_000)}.tmp`
    try {
      mkdirSync(options.dataDir, { recursive: true })
      // 先写同目录临时文件再 rename：同分区 rename 是原子的，进程被杀也不会
      // 留下"写了一半"的 arch-geo.json（残留的只会是 .tmp）。
      writeFileSync(tempPath, serializeArchDocument(store.document), 'utf8')
      renameSync(tempPath, documentPath)
    } catch (error) {
      try {
        unlinkSync(tempPath)
      } catch {
        // 临时文件可能根本没创建；清理失败不改变主错误。
      }
      return {
        status: 422,
        body: {
          ok: false,
          error: {
            code: 'geo-save-failed',
            message: `保存几何文档失败：${documentPath}；原始错误：${errorMessageOf(error)}`,
          },
        },
      }
    }
    return {
      status: 200,
      body: {
        ok: true,
        ...snapshot(),
        path: documentPath,
        savedAt: new Date().toISOString(),
      },
    }
  }

  function open(): GeoApiResponse {
    let text: string
    try {
      text = readFileSync(documentPath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return {
          status: 404,
          body: {
            ok: false,
            error: {
              code: 'geo-not-found',
              message: `几何文档不存在：${documentPath}（请先保存）`,
            },
          },
        }
      }
      return openFailed(documentPath, `读取失败：${errorMessageOf(error)}`)
    }

    let value: unknown
    try {
      value = JSON.parse(text)
    } catch (error) {
      return openFailed(documentPath, `文件不是合法 JSON：${errorMessageOf(error)}`, [
        {
          code: 'geo-document-invalid',
          message: `arch-geo.json 不是合法 JSON：${errorMessageOf(error)}`,
          severity: 'error',
        },
      ])
    }

    const parsed = parseArchDocument(value)
    if (!parsed.ok) {
      const errors = parsed.issues.filter((issue) => issue.severity === 'error').length
      return openFailed(documentPath, `文档校验未通过（${errors} 项错误）`, parsed.issues)
    }
    try {
      store.load(parsed.document)
    } catch (error) {
      if (error instanceof GeoStoreError) {
        return openFailed(documentPath, `载入失败：${error.message}`, error.issues)
      }
      return openFailed(documentPath, `载入失败：${errorMessageOf(error)}`)
    }
    return { status: 200, body: { ok: true, ...snapshot() } }
  }

  /* ───────────────────── 3dm 交换（M6/P183） ───────────────────── */

  /**
   * `POST /api/geo/import-3dm`：请求体 `{bytesBase64}`。
   *
   * 顺序是“先完整解析 → 再整体替换”：`import3dm` 自己会校验生成的文档，
   * `store.replaceDocument` 再校验一次并把历史重置为空。任一步失败都不碰
   * 当前文档与历史——用户不会遇到“导入失败但文档已经被清了一半”。
   *
   * 非 cad3d profile 的 503 在 `server.ts` 的能力门禁里先于本函数返回，
   * 这里不考虑插件装配。
   */
  function import3dm(body: unknown): GeoApiResponse {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const unknownKey = firstUnknownKey(body, ['bytesBase64'])
    if (unknownKey !== undefined) {
      return badRequest(`导入 3dm 不接受字段 ${unknownKey}；只接受 bytesBase64`, unknownKey)
    }
    const bytesBase64 = body['bytesBase64']
    if (typeof bytesBase64 !== 'string' || bytesBase64.trim() === '') {
      return badRequest('缺少 bytesBase64（3dm 文件字节的 base64）', 'bytesBase64')
    }
    // base64 形状不在这儿判：解出来的字节最终要过 rhino3dm，非法/截断的
    // base64 得到的字节会让 import3dm 抛 bio-3dm-invalid，与“坏文件”同一出口。
    const bytes = new Uint8Array(Buffer.from(bytesBase64, 'base64'))
    let imported: Import3dmResult
    try {
      imported = import3dmFile(bytes)
    } catch (error) {
      return threeDmInvalid(
        error instanceof Bio3dmError ? error.message : `导入 3dm 失败：${errorMessageOf(error)}`,
        'bytesBase64',
      )
    }
    try {
      store.replaceDocument(imported.document)
    } catch (error) {
      // import3dm 已校验过一次，走到这里说明替换阶段仍拒绝：对用户而言仍是
      // “这个文件不能用”，归入同一错误码，客户端只需换一个文件。
      return threeDmInvalid(`3dm 导入结果无法写入当前文档：${errorMessageOf(error)}`)
    }
    return { status: 200, body: { ok: true, ...snapshot(), warnings: imported.warnings } }
  }

  /**
   * `POST /api/geo/export-3dm`：当前文档 → 3dm 字节（base64）。
   *
   * 文档合法性由 store 的写闸门保证，理论上导出失败只可能是编码层；这类
   * 失败不是客户端的参数问题，用 422 `geo-3dm-export-failed` 而不是 400。
   */
  function export3dm(): GeoApiResponse {
    let exported: Export3dmResult
    try {
      exported = export3dmFile(store.document)
    } catch (error) {
      return {
        status: 422,
        body: {
          ok: false,
          error: {
            code: 'geo-3dm-export-failed',
            message:
              error instanceof Bio3dmError
                ? error.message
                : `导出 3dm 失败：${errorMessageOf(error)}`,
          },
        },
      }
    }
    return {
      status: 200,
      body: {
        ok: true,
        filename: 'model.3dm',
        bytesBase64: Buffer.from(exported.bytes).toString('base64'),
        warnings: exported.warnings,
      },
    }
  }

  return {
    store,
    state,
    create,
    createBatch,
    update,
    surfaceSpec,
    curveSpec,
    remove,
    createLayer,
    updateLayer,
    deleteLayer,
    setCurrentLayer,
    assignLayer,
    undo,
    redo,
    reset,
    save,
    open,
    import3dm,
    export3dm,
  }
}


/* ─────────────────── 曲线内核桥（P174/M2b） ───────────────────
 *
 * 文档层的 trimmed/offset 只是“源 + 参数”；求交必须在内核里执行。浏览器不直接
 * 碰 OCCT，所以这里把 `GeoCurveKernel` 的五个方法映射成 HTTP：
 *
 * | 方法 + 路径 | 内核调用 |
 * |---|---|
 * | `POST /api/geo/curve` | `createGeoCurve`（请求体就是 GeoCurveSpec） |
 * | `POST /api/geo/curve/trim` | `trimGeoCurve` |
 * | `POST /api/geo/curve/offset` | `offsetGeoCurve` |
 * | `POST /api/geo/curve/intersect` | `intersectGeoCurves` |
 * | `POST /api/geo/curve/dispose` | `disposeGeoCurve` |
 *
 * 与 surface 路由同一定位：请求形状错误回 400 `geo-invalid-parameter`（客户端
 * 按 code 分流），spec/参数语义复用 `bio-solid` 的解析器（与 worker 同一份），
 * 内核错误（503/422）原样保留 `solid-*` code 与 message，不伪造结果。
 */

/** 请求形状/参数错误：400 `geo-invalid-parameter`（与文档路由同一错误码）。 */
function curveBadRequest(message: string, field?: string): GeoApiResponse {
  const error: Record<string, unknown> = { code: 'geo-invalid-parameter', message }
  if (field !== undefined) error['field'] = field
  return { status: 400, body: { ok: false, error } }
}

/** 内核错误 → HTTP 帧：code 决定状态码（503/422…），message 原样透出。 */
function curveKernelFailure(error: unknown): GeoApiResponse {
  const failure = errorFromUnknown(error, 'solid-operation-failed', '曲线内核操作失败')
  return { status: httpStatusOf(failure.code), body: { ok: false, error: failure } }
}

/**
 * 解析器给的是 worker 的 payload 路径（`spec.center`）；本路由的请求体**就是**
 * spec，原样透出会让客户端去 body 里找一个不存在的 `spec` 键。
 */
function rebaseCurveSpecField(field: string | undefined): string | undefined {
  if (field === undefined) return undefined
  if (field === 'spec') return 'body'
  return field.startsWith('spec.') ? field.slice('spec.'.length) : field
}

/** 非空字符串 id（curveId / a / b 共用）。 */
function readCurveId(value: unknown, field: string): ParseResult<string> {
  if (typeof value !== 'string' || value === '') {
    return fail(`${field} 必须是非空字符串的曲线 id（例如 curve-1）`, field)
  }
  return okay(value)
}

/** 曲线内核服务：一个实例 = 一个 `GeoCurveKernel`（与实体/shape/曲面共用 worker）。 */
export interface GeoCurveService {
  create(body: unknown): Promise<GeoApiResponse>
  trim(body: unknown): Promise<GeoApiResponse>
  offset(body: unknown): Promise<GeoApiResponse>
  intersect(body: unknown): Promise<GeoApiResponse>
  dispose(body: unknown): Promise<GeoApiResponse>
}

/**
 * 构造曲线内核服务。
 *
 * 不在客户端做“这条曲线能不能求交”的预判：`curve-spec` 已经把文档链解成内核
 * 可执行的步骤，内核才是唯一知道样条/直线能不能参与求交的地方；预判只会制造
 * 第二套口径。
 */
export function createGeoCurveService(kernel: GeoCurveKernel): GeoCurveService {
  async function create(body: unknown): Promise<GeoApiResponse> {
    if (!isRecord(body)) return curveBadRequest('请求体必须是 JSON 对象（GeoCurveSpec）', 'body')
    const parsed = parseGeoCurveSpec(body)
    if (!parsed.ok) {
      return curveBadRequest(parsed.error.message, rebaseCurveSpecField(parsed.error.field))
    }
    try {
      return { status: 200, body: { ok: true, curve: await kernel.createGeoCurve(parsed.spec) } }
    } catch (error) {
      return curveKernelFailure(error)
    }
  }

  async function trim(body: unknown): Promise<GeoApiResponse> {
    if (!isRecord(body)) return curveBadRequest('请求体必须是 JSON 对象', 'body')
    const curveId = readCurveId(body['curveId'], 'curveId')
    if (!curveId.ok) return curveBadRequest(curveId.message, curveId.field)
    const range = parseGeoCurveTrimRange(body['start'], body['end'])
    if (!range.ok) return curveBadRequest(range.error.message, range.error.field)
    try {
      const segment = await kernel.trimGeoCurve(curveId.value, range.value.start, range.value.end)
      return { status: 200, body: { ok: true, segment } }
    } catch (error) {
      return curveKernelFailure(error)
    }
  }

  async function offset(body: unknown): Promise<GeoApiResponse> {
    if (!isRecord(body)) return curveBadRequest('请求体必须是 JSON 对象', 'body')
    const curveId = readCurveId(body['curveId'], 'curveId')
    if (!curveId.ok) return curveBadRequest(curveId.message, curveId.field)
    const distance = parseGeoCurveOffsetDistance(body['distance'])
    if (!distance.ok) return curveBadRequest(distance.error.message, distance.error.field)
    try {
      const curve = await kernel.offsetGeoCurve(curveId.value, distance.value)
      return { status: 200, body: { ok: true, curve } }
    } catch (error) {
      return curveKernelFailure(error)
    }
  }

  async function intersect(body: unknown): Promise<GeoApiResponse> {
    if (!isRecord(body)) return curveBadRequest('请求体必须是 JSON 对象', 'body')
    const a = readCurveId(body['a'], 'a')
    if (!a.ok) return curveBadRequest(a.message, a.field)
    const b = readCurveId(body['b'], 'b')
    if (!b.ok) return curveBadRequest(b.message, b.field)
    try {
      const intersections = await kernel.intersectGeoCurves(a.value, b.value)
      return { status: 200, body: { ok: true, intersections } }
    } catch (error) {
      return curveKernelFailure(error)
    }
  }

  async function dispose(body: unknown): Promise<GeoApiResponse> {
    if (!isRecord(body)) return curveBadRequest('请求体必须是 JSON 对象', 'body')
    const curveId = readCurveId(body['curveId'], 'curveId')
    if (!curveId.ok) return curveBadRequest(curveId.message, curveId.field)
    try {
      // 与曲面一致：不存在时返回 false，dispose 幂等，不是错误。
      return { status: 200, body: { ok: true, disposed: await kernel.disposeGeoCurve(curveId.value) } }
    } catch (error) {
      return curveKernelFailure(error)
    }
  }

  return { create, trim, offset, intersect, dispose }
}

/** 曲线内核路由的基础路径。 */
const CURVE_PATH = '/api/geo/curve'

function curveUnknownRoute(message: string): GeoApiResponse {
  return {
    status: 404,
    body: { ok: false, error: { code: 'geo-curve-unknown-route', message } },
  }
}

export type GeoCurveAction = 'create' | 'trim' | 'offset' | 'intersect' | 'dispose'

export type GeoCurveRoute =
  | { readonly kind: 'action'; readonly action: GeoCurveAction }
  | { readonly kind: 'response'; readonly response: GeoApiResponse }

/**
 * 路径 + 方法 → 动作或 404。
 *
 * 必须与 `GET /api/geo/curve-spec` 区分开：后者是**文档层只读查询**，路径不是
 * `CURVE_PATH + '/'` 前缀，因此不会落进本路由。
 */
export function resolveGeoCurveRoute(method: string, pathname: string): GeoCurveRoute {
  if (method !== 'POST') {
    return {
      kind: 'response',
      response: curveUnknownRoute(
        `接口不存在：${method} ${pathname}。` +
          '曲线内核路由只接受 POST /api/geo/curve、/trim、/offset、/intersect、/dispose。',
      ),
    }
  }
  if (pathname === CURVE_PATH) return { kind: 'action', action: 'create' }
  if (pathname.startsWith(`${CURVE_PATH}/`)) {
    const action = pathname.slice(`${CURVE_PATH}/`.length)
    if (action === 'trim' || action === 'offset' || action === 'intersect' || action === 'dispose') {
      return { kind: 'action', action }
    }
    return {
      kind: 'response',
      response: curveUnknownRoute(
        `未知的曲线内核操作：${action}。只提供 POST /api/geo/curve、/trim、/offset、/intersect、/dispose。`,
      ),
    }
  }
  return {
    kind: 'response',
    response: curveUnknownRoute(`接口不存在：${method} ${pathname}。`),
  }
}

/** action 名 → service 方法；未知 action 回 404（与 `resolveGeoCurveRoute` 双保险）。 */
export async function dispatchGeoCurveAction(
  service: GeoCurveService,
  action: string,
  body: unknown,
): Promise<GeoApiResponse> {
  switch (action) {
    case 'create':
      return service.create(body)
    case 'trim':
      return service.trim(body)
    case 'offset':
      return service.offset(body)
    case 'intersect':
      return service.intersect(body)
    case 'dispose':
      return service.dispose(body)
    default:
      return curveUnknownRoute(
        `未知的曲线内核操作：${action}。只提供 POST /api/geo/curve、/trim、/offset、/intersect、/dispose。`,
      )
  }
}
