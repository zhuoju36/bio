/**
 * `/api/geo/shape/*` 的请求处理层：**纯函数 + `GeoShapeKernel`**，不碰 request / response。
 *
 * 与 `src/geo-api.ts` 同一定位：HTTP 帧（读 body、状态码）只是传输细节，真正会出错的
 * 决策是"这个 body 能不能变成一次 shape 操作"、"内核错误该映射成几"。把它们放在可单测
 * 的函数里，`server.ts` 就只剩 cad3d 门禁与三行适配，验收脚本与单测看到的是同一套
 * 错误码与响应体。
 *
 * 校验分工（与 `/api/solid/*` 的"worker 是唯一校验点"不同）：
 *
 *  1. **请求形状**（body 不是对象、缺 `shapeId` / `ray`）由本模块判，400
 *     `geo-invalid-parameter`（与 `/api/geo` 的错误码一致，客户端按 code 就能分流）；
 *  2. **spec 语义**复用 `bio-solid` 的 `parseGeoShapeSpec`。它与 worker 用的是**同一个**
 *     函数，不存在"HTTP 一套、worker 一套"的口径漂移；同时让坏请求在 spawn 66 MB wasm
 *     之前就被拒掉。这类请求侧错误的 code 也统一成 `geo-invalid-parameter`（内核错误
 *     才算 `solid-*`），`field` 保留校验器的下标级路径（如 `points[2]`），只把 `spec.`
 *     前缀重定基到本路由的实际字段：create 的请求体本身就是 spec，update 的 spec 在
 *     `shape` 键下；
 *  3. **内核错误**（shape 不存在、wasm 不可用、OCCT 失败）原样保留 `solid-*` code，
 *     状态码只由 `httpStatusOf` 决定，不按 message 猜。
 *
 * 网格化参数（`chord` / `angle` / `lod`）原样透传给内核：合法性由 worker 的
 * `resolveTessellationOptions` 判（与 `/api/solid/tessellate` 同一口径），HTTP 层不抄
 * 一遍范围检查。
 */

import {
  errorFromUnknown,
  httpStatusOf,
  isVec3,
  parseGeoShapeSpec,
} from '@building-in-one/bio-solid'
import type {
  GeoShapeKernel,
  GeoShapeRayHit,
  GeoShapeSpec,
  MeshData,
  SolidRay,
  TessellationLod,
  TessellationOptions,
} from '@building-in-one/bio-solid'

/** 一次路由判定的结果：`server.ts` 只把它写进 `json(response, status, body)`。 */
export interface GeoShapeApiResponse {
  status: number
  body: Record<string, unknown>
}

/** 网格的 HTTP 形态：TypedArray 全部摊成普通数组（JSON 不能表达 TypedArray）。 */
export interface MeshJson {
  positions: number[]
  normals: number[]
  indices: number[]
  faceOfTriangle: number[]
  edges: { points: number[]; faceIds?: number[] }[]
}

/**
 * shape 路由的五个操作。
 *
 * 返回 `{status, body}` 而不是直接写响应：单测可以不启动 HTTP 服务就断言状态码与
 * 错误信封；`server.ts` 的适配层也就不会出现第二套错误码。
 */
export interface GeoShapeService {
  create(body: unknown): Promise<GeoShapeApiResponse>
  update(body: unknown): Promise<GeoShapeApiResponse>
  tessellate(body: unknown): Promise<GeoShapeApiResponse>
  ray(body: unknown): Promise<GeoShapeApiResponse>
  dispose(body: unknown): Promise<GeoShapeApiResponse>
}

/** 校验失败：`message` 可操作，`field` 指到具体字段（有的话）。 */
type Problem = {
  readonly ok: false
  readonly message: string
  readonly field?: string
}

type Parsed<T> = { readonly ok: true; readonly value: T } | Problem

function problem(message: string, field?: string): Problem {
  return field === undefined ? { ok: false, message } : { ok: false, message, field }
}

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
 * 内核错误 → HTTP 帧。
 *
 * 非契约异常（worker 之外的裸 `Error`、字符串）统一收敛成 `solid-operation-failed`
 * （422）：请求本身是合法的，失败在服务端，不该伪装成 400。
 */
function kernelFailure(error: unknown): GeoShapeApiResponse {
  const failure = errorFromUnknown(error, 'solid-operation-failed', 'shape 操作失败')
  return { status: httpStatusOf(failure.code), body: { ok: false, error: failure } }
}

/**
 * 把校验器的字段路径重定基到本路由的实际字段名。
 *
 * `parseGeoShapeSpec` 面向 worker 的 `{spec}` payload，字段一律以 `spec.` 开头；
 * 但 HTTP 上 create 的请求体**就是** spec，update 的 spec 在 `shape` 键下。
 * 原样透出 `spec.points[1]` 会让客户端去请求体里找一个不存在的 `spec` 键。
 */
function rebaseSpecField(field: string | undefined, prefix: 'shape' | null): string | undefined {
  if (field === undefined) return undefined
  if (field === 'spec') return prefix ?? 'body'
  if (!field.startsWith('spec.')) return field
  const rest = field.slice('spec.'.length)
  return prefix === null ? rest : `${prefix}.${rest}`
}

function parseShapeId(body: Record<string, unknown>): Parsed<string> {
  const value = body['shapeId']
  if (typeof value !== 'string' || value.length === 0) {
    return problem('缺少 shapeId（shape 是非空字符串 id，例如 shape-1）', 'shapeId')
  }
  return { ok: true, value }
}

/** spec 校验：复用 worker 的同一个解析器，只把错误路径换个前缀。 */
function parseSpec(value: unknown, prefix: 'shape' | null): Parsed<GeoShapeSpec> {
  const parsed = parseGeoShapeSpec(value)
  if (parsed.ok) return { ok: true, value: parsed.spec }
  return problem(parsed.error.message, rebaseSpecField(parsed.error.field, prefix))
}

function parseRay(value: unknown): Parsed<SolidRay> {
  if (!isRecord(value)) {
    return problem('缺少 ray（{ origin: [x,y,z], direction: [x,y,z] }）', 'ray')
  }
  const origin = value['origin']
  const direction = value['direction']
  if (!isVec3(origin)) {
    return problem('ray.origin 必须是 [x,y,z] 三个有限数', 'ray.origin')
  }
  if (!isVec3(direction)) {
    return problem('ray.direction 必须是 [x,y,z] 三个有限数', 'ray.direction')
  }
  // 零方向向量不在这里判：那是几何语义，内核按 `solid-invalid-parameter` 回 400。
  return { ok: true, value: { origin, direction } }
}

/**
 * 可选网格化参数：只判断"给没给"，不判断范围（见文件头）。
 *
 * 断言安全的理由：值会原样交给内核的 `resolveTessellationOptions`，它会把非有限
 * `chord`、越界 `angle`、未知 `lod` 全部拒成 `solid-invalid-parameter`（400）；HTTP 层
 * 只负责穿过静态类型，不复制那份范围规则。
 */
function tessellationOptions(body: Record<string, unknown>): TessellationOptions | undefined {
  const options: { chord?: number; angle?: number; lod?: TessellationLod } = {}
  const chord = body['chord']
  if (chord !== undefined) options.chord = chord as number
  const angle = body['angle']
  if (angle !== undefined) options.angle = angle as number
  const lod = body['lod']
  if (lod !== undefined) options.lod = lod as TessellationLod
  return Object.keys(options).length === 0 ? undefined : options
}

/**
 * 网格的 TypedArray → JSON 数组（HTTP 边界；worker 内部保持 TypedArray）。
 *
 * 放在本模块而不是各路由里，是因为 `/api/solid/tessellate` 与
 * `/api/geo/shape/tessellate` 的响应网格形状完全相同；两份 `Array.from` 迟早漂移
 * （例如某天给 `edges.faceIds` 加了转换、另一份忘了）。
 */
export function meshToJson(mesh: MeshData): MeshJson {
  return {
    positions: Array.from(mesh.positions),
    normals: Array.from(mesh.normals),
    indices: Array.from(mesh.indices),
    faceOfTriangle: Array.from(mesh.faceOfTriangle),
    edges: mesh.edges.map((edge) => ({
      points: Array.from(edge.points),
      ...(edge.faceIds === undefined ? {} : { faceIds: Array.from(edge.faceIds) }),
    })),
  }
}

/**
 * 构造 shape 服务：一个实例 = 一个内核会话（与实体 body 共用同一个 worker）。
 *
 * 没有内存状态是刻意的：shape 的生命周期归内核（`disposeGeoShape`），这里若再缓存
 * 一份 id 表，worker 崩溃重启后两边就会不一致。
 */
export function createGeoShapeService(kernel: GeoShapeKernel): GeoShapeService {
  async function create(body: unknown): Promise<GeoShapeApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象（shape spec）', 'body')
    const spec = parseSpec(body, null)
    if (!spec.ok) return badRequest(spec.message, spec.field)
    try {
      return success({ shape: await kernel.createGeoShape(spec.value) })
    } catch (error) {
      return kernelFailure(error)
    }
  }

  async function update(body: unknown): Promise<GeoShapeApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const shapeId = parseShapeId(body)
    if (!shapeId.ok) return badRequest(shapeId.message, shapeId.field)
    const spec = parseSpec(body['shape'], 'shape')
    if (!spec.ok) return badRequest(spec.message, spec.field)
    try {
      return success({ shape: await kernel.updateGeoShape(shapeId.value, spec.value) })
    } catch (error) {
      return kernelFailure(error)
    }
  }

  async function tessellate(body: unknown): Promise<GeoShapeApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const shapeId = parseShapeId(body)
    if (!shapeId.ok) return badRequest(shapeId.message, shapeId.field)
    try {
      const result = await kernel.tessellateGeoShape(shapeId.value, tessellationOptions(body))
      return success({ mesh: meshToJson(result.mesh), faceCount: result.faceCount })
    } catch (error) {
      return kernelFailure(error)
    }
  }

  async function ray(body: unknown): Promise<GeoShapeApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const shapeId = parseShapeId(body)
    if (!shapeId.ok) return badRequest(shapeId.message, shapeId.field)
    const rayValue = parseRay(body['ray'])
    if (!rayValue.ok) return badRequest(rayValue.message, rayValue.field)
    try {
      const hit: GeoShapeRayHit | null = await kernel.raycastGeoShape(
        shapeId.value,
        rayValue.value,
      )
      return success({ hit })
    } catch (error) {
      return kernelFailure(error)
    }
  }

  async function dispose(body: unknown): Promise<GeoShapeApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const shapeId = parseShapeId(body)
    if (!shapeId.ok) return badRequest(shapeId.message, shapeId.field)
    try {
      // 不存在时内核返回 false：dispose 是幂等的，"已经没了"不是错误。
      // 契约要求 `disposed:boolean`，所以这里回 200 而不是像 body 路由那样 404。
      return success({ disposed: await kernel.disposeGeoShape(shapeId.value) })
    } catch (error) {
      return kernelFailure(error)
    }
  }

  return { create, update, tessellate, ray, dispose }
}

/**
 * action 名 → service 方法。
 *
 * 放在本模块（而不是 `server.ts` 的 switch）是为了让"未知操作回 404
 * `geo-shape-unknown-route`"也能被纯单测覆盖；`server.ts` 只负责从 URL 切出 action。
 */
export async function dispatchGeoShapeAction(
  service: GeoShapeService,
  action: string,
  body: unknown,
): Promise<GeoShapeApiResponse> {
  switch (action) {
    case 'create':
      return service.create(body)
    case 'update':
      return service.update(body)
    case 'tessellate':
      return service.tessellate(body)
    case 'ray':
      return service.ray(body)
    case 'dispose':
      return service.dispose(body)
    default:
      return {
        status: 404,
        body: {
          ok: false,
          error: {
            code: 'geo-shape-unknown-route',
            message:
              `未知的 shape 操作：${action}。` +
              '只提供 create、update、tessellate、ray、dispose。',
          },
        },
      }
  }
}
