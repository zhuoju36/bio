/**
 * `/api/geo/surface/*` 的请求处理层：**纯函数 + `GeoSurfaceKernel`**，不碰 request / response。
 *
 * 与 `src/geo-shape-api.ts` 同一定位：HTTP 帧（读 body、状态码）只是传输细节，真正
 * 会出错的决策是"这个 body 能不能变成一次曲面操作"、"内核错误该映射成几"。把它们
 * 放在可单测的函数里，`server.ts` 就只剩 cad3d 门禁与三行适配；验收脚本与单测看到
 * 的是同一套错误码与响应体。
 *
 * M3 只做构造/网格化/释放，所以路由比 shape 少（没有 update / raycast）：
 *
 * | 方法 + 路径 | 内核调用 |
 * |---|---|
 * | `POST /api/geo/surface` | `createGeoSurface`（请求体**就是** spec） |
 * | `POST /api/geo/surface/tessellate` | `tessellateGeoSurface` |
 * | `POST /api/geo/surface/dispose` | `disposeGeoSurface` |
 *
 * 校验分工与 shape 路由一致：
 *
 *  1. **请求形状**（body 不是对象、缺 `surfaceId`）由本模块判，400
 *     `geo-invalid-parameter`（与 `/api/geo` 的错误码一致，客户端按 code 就能分流）；
 *  2. **spec 语义**复用 `bio-solid` 的 `parseGeoSurfaceSpec`。它与 worker 用的是
 *     **同一个**函数，不存在"HTTP 一套、worker 一套"的口径漂移；同时让坏请求在
 *     spawn 66 MB wasm 之前就被拒掉。这类请求侧错误的 code 也统一成
 *     `geo-invalid-parameter`（内核错误才算 `solid-*`），`field` 保留校验器的下标级
 *     路径（如 `points[2]`），只把 `spec.` 前缀重定基：create 的请求体本身就是 spec；
 *  3. **内核错误**（surface 不存在、wasm 不可用、OCCT 失败）原样保留 `solid-*` code，
 *     状态码只由 `httpStatusOf` 决定，不按 message 猜。
 *
 * 网格化参数（`chord` / `angle` / `lod`）原样透传给内核：合法性由 worker 的
 * `resolveTessellationOptions` 判（与 `/api/solid/tessellate` 同一口径），HTTP 层
 * 不抄一遍范围检查。
 *
 * 路径/方法判定也放在这里（`resolveGeoSurfaceRoute`），而不是留在 `server.ts`：
 * 契约要求"未知 `/api/geo/surface/*`、非 POST → 404 `geo-surface-unknown-route`"，
 * 这段判定是用户可见的决策点，应该被纯单测覆盖，而不是只能靠起真机服务验证。
 */

import {
  errorFromUnknown,
  httpStatusOf,
  parseGeoSurfaceSpec,
} from '@building-in-one/bio-solid'
import type {
  GeoSurfaceKernel,
  GeoSurfaceSpec,
  TessellationLod,
  TessellationOptions,
} from '@building-in-one/bio-solid'

import { meshToJson } from './geo-shape-api.ts'
import type { GeoShapeApiResponse } from './geo-shape-api.ts'

/**
 * 一次路由判定的结果：`server.ts` 只把它写进 `json(response, status, body)`。
 *
 * 直接复用 shape 路由的响应类型：两条路由的信封完全相同
 * （`{status, body}` 里放 `{ok:true,...}` / `{ok:false,error}`），没有理由再定义一份。
 */
export type GeoSurfaceApiResponse = GeoShapeApiResponse

/** surface 路由的三个操作（与内核方法一一对应）。 */
export type GeoSurfaceAction = 'create' | 'tessellate' | 'dispose'

/**
 * surface 服务：一个实例 = 一个内核会话（与实体 body、shape 共用同一个 worker）。
 *
 * 没有内存状态是刻意的：surface 的生命周期归内核（`disposeGeoSurface`），这里若
 * 再缓存一份 id 表，worker 崩溃重启后两边就会不一致。
 */
export interface GeoSurfaceService {
  create(body: unknown): Promise<GeoSurfaceApiResponse>
  tessellate(body: unknown): Promise<GeoSurfaceApiResponse>
  dispose(body: unknown): Promise<GeoSurfaceApiResponse>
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

function badRequest(message: string, field?: string): GeoSurfaceApiResponse {
  const error: Record<string, unknown> = { code: 'geo-invalid-parameter', message }
  if (field !== undefined) error['field'] = field
  return { status: 400, body: { ok: false, error } }
}

function success(extra: Record<string, unknown>): GeoSurfaceApiResponse {
  return { status: 200, body: { ok: true, ...extra } }
}

/**
 * 内核错误 → HTTP 帧。
 *
 * 非契约异常（worker 之外的裸 `Error`、字符串）统一收敛成 `solid-operation-failed`
 * （422）：请求本身是合法的，失败在服务端，不该伪装成 400。
 */
function kernelFailure(error: unknown): GeoSurfaceApiResponse {
  const failure = errorFromUnknown(error, 'solid-operation-failed', 'surface 操作失败')
  return { status: httpStatusOf(failure.code), body: { ok: false, error: failure } }
}

/**
 * 把校验器的字段路径重定基到本路由的实际字段名。
 *
 * `parseGeoSurfaceSpec` 面向 worker 的 `{spec}` payload，字段一律以 `spec.` 开头；
 * create 的请求体**就是** spec，原样透出 `spec.points[1]` 会让客户端去请求体里找
 * 一个不存在的 `spec` 键。
 */
function rebaseSpecField(field: string | undefined): string | undefined {
  if (field === undefined) return undefined
  if (field === 'spec') return 'body'
  if (!field.startsWith('spec.')) return field
  return field.slice('spec.'.length)
}

/** spec 校验：复用 worker 的同一个解析器，只把错误路径换个前缀。 */
function parseSpec(value: unknown): Parsed<GeoSurfaceSpec> {
  const parsed = parseGeoSurfaceSpec(value)
  if (parsed.ok) return { ok: true, value: parsed.spec }
  return problem(parsed.error.message, rebaseSpecField(parsed.error.field))
}

function parseSurfaceId(body: Record<string, unknown>): Parsed<string> {
  const value = body['surfaceId']
  if (typeof value !== 'string' || value.length === 0) {
    return problem('缺少 surfaceId（surface 是非空字符串 id，例如 surface-1）', 'surfaceId')
  }
  return { ok: true, value }
}

/**
 * 可选网格化参数：只判断"给没给"，不判断范围（见文件头）。
 *
 * 断言安全的理由：值会原样交给内核的 `resolveTessellationOptions`，它会把非有限
 * `chord`、越界 `angle`、未知 `lod` 全部拒成 `solid-invalid-parameter`（400）；
 * HTTP 层只负责穿过静态类型，不复制那份范围规则。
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
 * 构造 surface 服务。
 *
 * 网格的 TypedArray → JSON 数组走 `geo-shape-api.ts` 的 `meshToJson`（实体、shape、
 * surface 三条 tessellate 路由共用一份，避免某天加了 `edges.faceIds` 转换而另一份忘掉）。
 */
export function createGeoSurfaceService(kernel: GeoSurfaceKernel): GeoSurfaceService {
  async function create(body: unknown): Promise<GeoSurfaceApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象（surface spec）', 'body')
    const spec = parseSpec(body)
    if (!spec.ok) return badRequest(spec.message, spec.field)
    try {
      return success({ surface: await kernel.createGeoSurface(spec.value) })
    } catch (error) {
      return kernelFailure(error)
    }
  }

  async function tessellate(body: unknown): Promise<GeoSurfaceApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const surfaceId = parseSurfaceId(body)
    if (!surfaceId.ok) return badRequest(surfaceId.message, surfaceId.field)
    try {
      const result = await kernel.tessellateGeoSurface(
        surfaceId.value,
        tessellationOptions(body),
      )
      return success({
        mesh: meshToJson(result.mesh),
        faceCount: result.faceCount,
        seamCount: result.seamCount ?? 0,
      })
    } catch (error) {
      return kernelFailure(error)
    }
  }

  async function dispose(body: unknown): Promise<GeoSurfaceApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const surfaceId = parseSurfaceId(body)
    if (!surfaceId.ok) return badRequest(surfaceId.message, surfaceId.field)
    try {
      // 不存在时内核返回 false：dispose 是幂等的，"已经没了"不是错误。
      // 契约要求 `disposed:boolean`，所以这里回 200 而不是像不存在 surface 的
      // tessellate 那样 404。
      return success({ disposed: await kernel.disposeGeoSurface(surfaceId.value) })
    } catch (error) {
      return kernelFailure(error)
    }
  }

  return { create, tessellate, dispose }
}

/** surface 路由的基础路径（`server.ts` 的前缀判定与这里共用同一常量语义）。 */
const SURFACE_PATH = '/api/geo/surface'

function unknownRoute(message: string): GeoSurfaceApiResponse {
  return {
    status: 404,
    body: {
      ok: false,
      error: { code: 'geo-surface-unknown-route', message },
    },
  }
}

/**
 * 路径 + 方法 → 要执行的动作，或一个现成的 404。
 *
 * 放在本模块（而不是 `server.ts` 的 if/switch）是为了让"非 POST / 未知子路径回
 * 404 `geo-surface-unknown-route`"也能被纯单测覆盖；`server.ts` 只负责把结果写帧。
 * `server.ts` 只在本前缀内调用它，但这里仍保守处理不匹配的路径——宁可回 404，
 * 也不要把别的 `/api/geo/*` 请求误当 create。
 */
export type GeoSurfaceRoute =
  | { readonly kind: 'action'; readonly action: GeoSurfaceAction }
  | { readonly kind: 'response'; readonly response: GeoSurfaceApiResponse }

export function resolveGeoSurfaceRoute(method: string, pathname: string): GeoSurfaceRoute {
  if (method !== 'POST') {
    return {
      kind: 'response',
      response: unknownRoute(
        `接口不存在：${method} ${pathname}。` +
          'surface 路由只接受 POST /api/geo/surface、/tessellate、/dispose。',
      ),
    }
  }
  if (pathname === SURFACE_PATH) {
    // 契约：POST /api/geo/surface 的请求体**直接是** GeoSurfaceSpec（没有 action 包装）。
    return { kind: 'action', action: 'create' }
  }
  if (pathname.startsWith(`${SURFACE_PATH}/`)) {
    const action = pathname.slice(`${SURFACE_PATH}/`.length)
    if (action === 'tessellate' || action === 'dispose') {
      return { kind: 'action', action }
    }
    return {
      kind: 'response',
      response: unknownRoute(
        `未知的 surface 操作：${action}。` +
          '只提供 POST /api/geo/surface、/tessellate、/dispose。',
      ),
    }
  }
  return {
    kind: 'response',
    response: unknownRoute(`接口不存在：${method} ${pathname}。`),
  }
}

/**
 * action 名 → service 方法。
 *
 * 与 `resolveGeoSurfaceRoute` 双保险：路由层只放行三个已知 action，这里仍对未知
 * action 回 404，便于直接调用 dispatch 的测试 / 未来新增路由时复用同一套错误码。
 */
export async function dispatchGeoSurfaceAction(
  service: GeoSurfaceService,
  action: string,
  body: unknown,
): Promise<GeoSurfaceApiResponse> {
  switch (action) {
    case 'create':
      return service.create(body)
    case 'tessellate':
      return service.tessellate(body)
    case 'dispose':
      return service.dispose(body)
    default:
      return unknownRoute(
        `未知的 surface 操作：${action}。` +
          '只提供 POST /api/geo/surface、/tessellate、/dispose。',
      )
  }
}
