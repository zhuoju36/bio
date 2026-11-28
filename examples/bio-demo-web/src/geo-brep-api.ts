/**
 * `/api/solid/brep/*` 的请求处理层：**纯函数 + `GeoBrepKernel`**，不碰 request / response。
 *
 * 与 `src/geo-surface-api.ts` 同一定位：HTTP 帧（读 body、写状态码）只是传输细节，
 * 真正会出错的决策是"这个 body 能不能变成一次 B-rep 编辑"、"内核错误映射成几"。
 * 把它们放在可单测的函数里，`server.ts` 只做 cad3d 门禁与读 body / 写帧；契约测试与
 * 真机冒烟看到的是同一套错误码与响应体。
 *
 * 路由（M4，只有三个操作；源对象不被修改，结果进 `brep-N` 命名空间）：
 *
 * | 方法 + 路径 | 内核调用 |
 * |---|---|
 * | `POST /api/solid/brep` | `applyGeoBrep`（请求体**就是** `GeoBrepOp`） |
 * | `POST /api/solid/brep/tessellate` | `tessellateGeoBrep` |
 * | `POST /api/solid/brep/dispose` | `disposeGeoBrep` |
 *
 * 校验分工：
 *
 *  1. **请求形状**（body 不是对象、缺 `brepId`）由本模块判，400
 *     `solid-invalid-parameter`（与 `/api/solid/*` 同一错误族，客户端按 code 分流）；
 *  2. **op 语义**复用 `bio-solid` 的 `parseGeoBrepOp`。它与 worker 用的是**同一个**
 *     函数，不存在"HTTP 一套、worker 一套"的口径漂移；也让坏请求在 spawn 66 MB
 *     wasm 之前就被拒掉。解析器为 worker 的 `{op}` payload 写字段路径（`spec.kind`），
 *     这里重定基到请求体里的实际字段（`kind` / `body`）；
 *  3. **内核错误**（brep 不存在、wasm 不可用、OCCT 做不出几何）原样保留 `solid-*`
 *     code，状态码只由 `httpStatusOf` 决定，不按 message 猜——几何做不出来是 422，
 *     参数非法才是 400。
 *
 * 网格化参数（`chord` / `angle` / `lod`）原样透传给内核：合法性由 worker 的
 * `resolveTessellationOptions` 判（与 `/api/solid/tessellate` 同一口径），HTTP 层
 * 不抄一遍范围检查。
 *
 * 路径/方法判定也放在这里（`resolveGeoBrepRoute`），而不是留在 `server.ts`：契约要求
 * "未知 `/api/solid/brep/*`、非 POST → 404 `geo-brep-unknown-route`"，这段判定是
 * 用户可见的决策点，应该被纯单测覆盖，而不是只能靠起真机服务验证。
 */

import { errorFromUnknown, httpStatusOf, parseGeoBrepOp } from '@zhuoju36/bio-solid'
import type {
  GeoBrepKernel,
  SolidKernelError,
  TessellationLod,
  TessellationOptions,
} from '@zhuoju36/bio-solid'

import { meshToJson } from './geo-shape-api.ts'
import type { GeoShapeApiResponse } from './geo-shape-api.ts'

/**
 * 一次路由判定的结果：`server.ts` 只把它写进 `json(response, status, body)`。
 *
 * 直接复用 shape/surface 路由的响应类型：三条路由的信封完全相同
 * （`{status, body}` 里放 `{ok:true,...}` / `{ok:false,error}`），没有理由再定义一份。
 */
export type GeoBrepApiResponse = GeoShapeApiResponse

/** brep 路由的三个操作（与内核方法一一对应）。 */
export type GeoBrepAction = 'apply' | 'tessellate' | 'dispose'

/** 本路由的路径前缀（`server.ts` 与路由判定共用，避免两处字符串漂移）。 */
export const GEO_BREP_PATH = '/api/solid/brep'

/**
 * brep 服务：一个实例 = 一个内核会话（与 body / shape / surface / curve 共用同一个
 * worker 的串行通道）。
 *
 * 没有内存状态是刻意的：brep 的生命周期归内核（`disposeGeoBrep`），这里若再缓存
 * 一份 id 表，worker 崩溃重启后两边就会不一致。
 */
export interface GeoBrepService {
  apply(body: unknown): Promise<GeoBrepApiResponse>
  tessellate(body: unknown): Promise<GeoBrepApiResponse>
  dispose(body: unknown): Promise<GeoBrepApiResponse>
}

type Parsed<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly response: GeoBrepApiResponse }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 请求侧参数错误：与 `/api/solid/*` 同族（`solid-invalid-parameter` → 400）。 */
function badRequest(message: string, field?: string): GeoBrepApiResponse {
  const error: SolidKernelError = {
    code: 'solid-invalid-parameter',
    message,
    ...(field === undefined ? {} : { field }),
  }
  return { status: httpStatusOf(error.code), body: { ok: false, error } }
}

function success(extra: Record<string, unknown>): GeoBrepApiResponse {
  return { status: 200, body: { ok: true, ...extra } }
}

/**
 * 内核错误 → HTTP 帧。
 *
 * 非契约异常（worker 之外的裸 `Error`、字符串）统一收敛成 `solid-operation-failed`
 * （422）：请求本身是合法的，失败在服务端，不该伪装成 400。
 */
function kernelFailure(error: unknown): GeoBrepApiResponse {
  const failure = errorFromUnknown(error, 'solid-operation-failed', 'brep 操作失败')
  return { status: httpStatusOf(failure.code), body: { ok: false, error: failure } }
}

/**
 * 解析器字段路径 → 本路由请求体里的实际字段。
 *
 * `parseGeoBrepOp` 面向 worker 的 `{op}` payload：整个 op 在 `spec` 键下，未知 kind
 * 报 `spec.kind`。HTTP 上请求体**就是** op，原样透出会指到一个不存在的 `spec` 键。
 */
function rebaseField(field: string | undefined): string | undefined {
  if (field === undefined) return undefined
  if (field === 'spec') return 'body'
  if (field === 'spec.kind') return 'kind'
  if (!field.startsWith('spec.')) return field
  return field.slice('spec.'.length)
}

/** 解析失败 → 400 帧（code 由解析器给，仍是 `solid-invalid-parameter`）。 */
function parseFailure(error: SolidKernelError): GeoBrepApiResponse {
  const field = rebaseField(error.field)
  const rebased: SolidKernelError = field === undefined ? error : { ...error, field }
  return { status: httpStatusOf(rebased.code), body: { ok: false, error: rebased } }
}

/** `brepId`：非空字符串。存在性由内核查（不存在报 `solid-body-not-found` → 404）。 */
function parseBrepId(body: Record<string, unknown>): Parsed<string> {
  const value = body['brepId']
  if (typeof value !== 'string' || value.length === 0) {
    return {
      ok: false,
      response: badRequest('缺少 brepId（brep 是非空字符串 id，例如 brep-1）', 'brepId'),
    }
  }
  return { ok: true, value }
}

/**
 * 可选网格化参数：只判断"给没给 / 是不是对象"，不判断范围（见文件头）。
 *
 * 断言安全的理由：值会原样交给内核的 `resolveTessellationOptions`，它会把非有限
 * `chord`、越界 `angle`、未知 `lod` 全部拒成 `solid-invalid-parameter`（400）；
 * HTTP 层只负责穿过静态类型，不复制那份范围规则。
 */
function parseTessellationOptions(
  body: Record<string, unknown>,
): Parsed<TessellationOptions | undefined> {
  const value = body['options']
  if (value === undefined) return { ok: true, value: undefined }
  if (!isRecord(value)) {
    return { ok: false, response: badRequest('options 必须是对象', 'options') }
  }
  const options: { chord?: number; angle?: number; lod?: TessellationLod } = {}
  const chord = value['chord']
  if (chord !== undefined) options.chord = chord as number
  const angle = value['angle']
  if (angle !== undefined) options.angle = angle as number
  const lod = value['lod']
  if (lod !== undefined) options.lod = lod as TessellationLod
  return { ok: true, value: Object.keys(options).length === 0 ? undefined : options }
}

/**
 * 构造 brep 服务。
 *
 * 与 shape/surface 路由一样：内核实例由调用方注入（`server.ts` 传同一个
 * `SolidKernelClient`），测试传实现 `GeoBrepKernel` 的假内核即可，不加载 wasm。
 */
export function createGeoBrepService(kernel: GeoBrepKernel): GeoBrepService {
  async function apply(body: unknown): Promise<GeoBrepApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象（GeoBrepOp）', 'body')
    const parsed = parseGeoBrepOp(body)
    if (!parsed.ok) return parseFailure(parsed.error)
    try {
      return success({ result: await kernel.applyGeoBrep(parsed.spec) })
    } catch (error) {
      return kernelFailure(error)
    }
  }

  async function tessellate(body: unknown): Promise<GeoBrepApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const brepId = parseBrepId(body)
    if (!brepId.ok) return brepId.response
    const options = parseTessellationOptions(body)
    if (!options.ok) return options.response
    try {
      const result = await kernel.tessellateGeoBrep(brepId.value, options.value)
      return success({ mesh: meshToJson(result.mesh), faceCount: result.faceCount })
    } catch (error) {
      return kernelFailure(error)
    }
  }

  async function dispose(body: unknown): Promise<GeoBrepApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const brepId = parseBrepId(body)
    if (!brepId.ok) return brepId.response
    try {
      // 不存在时内核返回 false：dispose 是幂等的，"已经没了"不是错误。
      // 契约要求 `disposed:boolean`，所以这里回 200 而不是像 body 路由那样 404。
      return success({ disposed: await kernel.disposeGeoBrep(brepId.value) })
    } catch (error) {
      return kernelFailure(error)
    }
  }

  return { apply, tessellate, dispose }
}

/** 未知路径/操作/方法：统一 404 `geo-brep-unknown-route`。 */
function unknownRoute(message: string): GeoBrepApiResponse {
  return {
    status: 404,
    body: { ok: false, error: { code: 'geo-brep-unknown-route', message } },
  }
}

/** 路由判定结果：动作交给 `dispatchGeoBrepAction`，响应直接写帧。 */
export type GeoBrepRoute =
  | { readonly kind: 'action'; readonly action: GeoBrepAction }
  | { readonly kind: 'response'; readonly response: GeoBrepApiResponse }

const ROUTES_HINT = '只提供 POST /api/solid/brep、/tessellate、/dispose'

/**
 * 判定 `POST /api/solid/brep[...]`。
 *
 * 非 POST 也算未知路由：B-rep 编辑有副作用（产生新会话对象），不允许用 GET 触发；
 * 与 `/api/geo/surface/*` 的口径一致。
 */
export function resolveGeoBrepRoute(method: string, pathname: string): GeoBrepRoute {
  if (method !== 'POST') {
    return {
      kind: 'response',
      response: unknownRoute(`接口不存在：${method} ${pathname}。brep 路由${ROUTES_HINT}。`),
    }
  }
  if (pathname === GEO_BREP_PATH) {
    // 契约：POST /api/solid/brep 的请求体**直接是** GeoBrepOp（没有 action 包装）。
    return { kind: 'action', action: 'apply' }
  }
  if (pathname.startsWith(`${GEO_BREP_PATH}/`)) {
    const action = pathname.slice(`${GEO_BREP_PATH}/`.length)
    if (action === 'tessellate' || action === 'dispose') {
      return { kind: 'action', action }
    }
    return {
      kind: 'response',
      response: unknownRoute(`未知的 brep 操作：${action}。${ROUTES_HINT}。`),
    }
  }
  return {
    kind: 'response',
    response: unknownRoute(`接口不存在：${method} ${pathname}。brep 路由${ROUTES_HINT}。`),
  }
}

/**
 * action 名 → service 方法。
 *
 * 与 `resolveGeoBrepRoute` 双保险：路由层只放行三个已知 action，这里仍对未知 action
 * 回 404，便于直接调用 dispatch 的测试 / 未来新增路由时复用同一套错误码。
 */
export async function dispatchGeoBrepAction(
  service: GeoBrepService,
  action: string,
  body: unknown,
): Promise<GeoBrepApiResponse> {
  switch (action) {
    case 'apply':
      return service.apply(body)
    case 'tessellate':
      return service.tessellate(body)
    case 'dispose':
      return service.dispose(body)
    default:
      return unknownRoute(`未知的 brep 操作：${action}。${ROUTES_HINT}。`)
  }
}
