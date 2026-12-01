/**
 * `/api/sdf/mesh` 的请求处理层（P245）：**纯函数 + `SdfKernel`**，不碰 request/response。
 *
 * 与 `src/mesh-api.ts` / `src/geo-brep-api.ts` 同一分层：HTTP 帧只是传输细节，
 * 真正会出错的是"这棵树能不能进内核"与"内核错误该映射成几"。`server.ts` 只做
 * cad3d 门禁、懒加载单例、读 body 与写 JSON。
 *
 * 路由：
 *
 * | 方法 + 路径 | 内核调用 |
 * |---|---|
 * | `POST /api/sdf/mesh` | `kernel.mesh(node, bounds, resolution, padding?)` |
 *
 * 与 `bio-sdf` 的契约：
 *  - 请求体字段是包内 `validateSdfMeshRequest` 的同一套（`node` / `bounds` /
 *    `resolution` / `padding`），这里**不重写校验**——唯一信任边界在包内；
 *  - 错误码（`sdf-invalid-tree` / `sdf-mesh-empty` / `sdf-mesh-timeout` /
 *    `sdf-kernel-error`）原样返回，状态码按下面的表决定；
 *  - 成功回的是 JSON 数组（浏览器直接 `Float32Array.from`），字段名与
 *    `SdfMesh` 一致（`mesh` / `cells` / `meshMs` / `minFeature` / `bounds` /
 *    `resolution` / `padding` / `key` / `cached`）。
 *
 * 为什么把 HTTP 边界码 `sdf-unavailable` 单列：wasm/worker 装载失败是部署
 * 问题（503），与"这棵树不合法"（400）/"表面不在盒里"（422）不是一类；客户端
 * 按 code 显示不同下一步。
 */

import { sdfErrorFromUnknown, validateSdfMeshRequest } from '@building-in-one/bio-sdf'
import type { SdfBounds, SdfErrorCode, SdfKernel, SdfNode } from '@building-in-one/bio-sdf'

import type { GeoShapeApiResponse } from './geo-shape-api.ts'

/** 本路由的路径前缀（`server.ts` 与路由判定共用，避免两处字符串漂移）。 */
export const SDF_PATH = '/api/sdf'

/** SDF 路由的动作（当前只有一个；保留 action 形态与其它内核路由一致）。 */
export type SdfAction = 'mesh'

/** 路由判定结果。 */
export type SdfRoute =
  | { readonly kind: 'action'; readonly action: SdfAction }
  | { readonly kind: 'response'; readonly response: GeoShapeApiResponse }

/** SDF 内核服务：请求校验 + 调用内核 + 错误映射。 */
export interface SdfService {
  mesh(body: unknown): Promise<GeoShapeApiResponse>
}

/**
 * 懒加载单例：第一次 SDF 请求才启动 worker/装载 libfive wasm。
 *
 * 装载失败**不缓存**：缺 wasm/worker 起不来是部署问题，修好后下一次请求应能
 * 重试，而不是逼运维重启进程。成功后的实例由内核自己管生命周期。
 */
export interface SdfKernelProvider {
  get(): Promise<SdfKernel>
}

/** 把"创建内核"的函数包成懒加载单例（server 传真实工厂；测试传假内核）。 */
export function createLazySdfKernel(load: () => Promise<SdfKernel>): SdfKernelProvider {
  let pending: Promise<SdfKernel> | undefined
  return {
    get(): Promise<SdfKernel> {
      if (pending === undefined) {
        const attempt = load().catch((error: unknown) => {
          // 只清掉自己这一次的失败，避免覆盖随后一次成功装载的 promise。
          if (pending === attempt) pending = undefined
          throw error
        })
        pending = attempt
      }
      return pending
    },
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function success(extra: Record<string, unknown>): GeoShapeApiResponse {
  return { status: 200, body: { ok: true, ...extra } }
}

/** 内核错误码 → HTTP 状态码（README 的错误码表是唯一来源）。 */
export function sdfHttpStatus(code: SdfErrorCode): number {
  switch (code) {
    case 'sdf-invalid-tree':
      return 400
    case 'sdf-mesh-empty':
      return 422
    case 'sdf-mesh-timeout':
      return 504
    case 'sdf-kernel-error':
      return 503
    default:
      return 500
  }
}

function badRequest(message: string, field?: string): GeoShapeApiResponse {
  return {
    status: 400,
    body: {
      ok: false,
      error: {
        code: 'sdf-invalid-tree',
        message,
        ...(field === undefined ? {} : { field }),
      },
    },
  }
}

/** 内核不可用（worker/wasm 装载失败）→ 503；只用于 provider 失败。 */
function unavailable(error: unknown): GeoShapeApiResponse {
  const detail = sdfErrorFromUnknown(error, 'sdf-kernel-error', 'SDF 内核不可用').message
  return {
    status: 503,
    body: {
      ok: false,
      error: { code: 'sdf-unavailable', message: `SDF 内核不可用：${detail}` },
    },
  }
}

/**
 * 内核错误 → HTTP 帧。
 *
 * 非契约异常（裸 `Error`、字符串）收敛成 `sdf-kernel-error`（503）：请求本身
 * 可能合法，失败在服务端；不能把内核崩溃伪装成 400。
 */
function kernelFailure(error: unknown): GeoShapeApiResponse {
  const failure = sdfErrorFromUnknown(error, 'sdf-kernel-error', 'SDF 网格生成失败')
  return {
    status: sdfHttpStatus(failure.code),
    body: {
      ok: false,
      error: {
        code: failure.code,
        message: failure.message,
        ...(failure.field === undefined ? {} : { field: failure.field }),
      },
    },
  }
}

/**
 * 请求体 → 内核调用。字段校验全部交给 `validateSdfMeshRequest`：
 * 返回第一条问题作为 message/field（与包内错误码口径一致）。
 */
function parseMeshRequest(body: unknown): {
  readonly ok: true
  readonly node: SdfNode
  readonly bounds: SdfBounds
  readonly resolution: number
  readonly padding: number | undefined
} | { readonly ok: false; readonly response: GeoShapeApiResponse } {
  const issues = validateSdfMeshRequest(body)
  if (issues.length > 0) {
    const first = issues[0]
    return {
      ok: false,
      response: badRequest(first?.message ?? 'SDF 请求不合法。', first?.path),
    }
  }
  if (!isRecord(body)) {
    // validateSdfMeshRequest 已覆盖非对象；这里只为 TypeScript 收窄。
    return { ok: false, response: badRequest('SDF 请求必须是 JSON 对象。', 'body') }
  }
  // 断言安全的理由：上面已用包内校验器确认 node/bounds/resolution/padding 的
  // 形状与取值范围；这里只做 unknown → 契约类型的收窄，没有第二套校验。
  const node = body['node'] as SdfNode
  const bounds = body['bounds'] as SdfBounds
  const resolution = body['resolution'] as number
  const padding = body['padding']
  return {
    ok: true,
    node,
    bounds,
    resolution,
    padding: typeof padding === 'number' ? padding : undefined,
  }
}

/** 构造 SDF 服务：一个实例 = 一个懒加载内核。 */
export function createSdfService(provider: SdfKernelProvider): SdfService {
  async function mesh(body: unknown): Promise<GeoShapeApiResponse> {
    const parsed = parseMeshRequest(body)
    if (parsed.ok !== true) return parsed.response
    let kernel: SdfKernel
    try {
      kernel = await provider.get()
    } catch (error) {
      return unavailable(error)
    }
    try {
      const result = await kernel.mesh(parsed.node, parsed.bounds, parsed.resolution, parsed.padding)
      return success({
        mesh: {
          positions: Array.from(result.mesh.positions),
          indices: Array.from(result.mesh.indices),
          ...(result.mesh.normals === undefined
            ? {}
            : { normals: Array.from(result.mesh.normals) }),
        },
        cells: result.cells,
        meshMs: result.meshMs,
        vertexCount: result.vertexCount,
        triangleCount: result.triangleCount,
        minFeature: result.minFeature,
        bounds: { min: [...result.bounds.min], max: [...result.bounds.max] },
        resolution: result.resolution,
        padding: result.padding,
        key: result.key,
        cached: result.cached,
      })
    } catch (error) {
      return kernelFailure(error)
    }
  }
  return { mesh }
}

const ROUTES_HINT = '只支持 POST /api/sdf/mesh'

function unknownRoute(message: string): GeoShapeApiResponse {
  return {
    status: 404,
    body: { ok: false, error: { code: 'sdf-route-not-found', message } },
  }
}

/** 路由判定（非 POST / 未知子路径回可读 404，而不是落到后面的通用 404）。 */
export function resolveSdfRoute(method: string, pathname: string): SdfRoute {
  if (method !== 'POST') {
    return {
      kind: 'response',
      response: unknownRoute(`接口不存在：${method} ${pathname}。SDF 路由${ROUTES_HINT}。`),
    }
  }
  if (pathname === `${SDF_PATH}/mesh`) return { kind: 'action', action: 'mesh' }
  return {
    kind: 'response',
    response: unknownRoute(`接口不存在：${method} ${pathname}。SDF 路由${ROUTES_HINT}。`),
  }
}

/** action 名 → service 方法（直接调用 dispatch 时也回 404，不静默）。 */
export async function dispatchSdfAction(
  service: SdfService,
  action: string,
  body: unknown,
): Promise<GeoShapeApiResponse> {
  switch (action) {
    case 'mesh':
      return service.mesh(body)
    default:
      return unknownRoute(`未知的 SDF 操作：${action}。SDF 路由${ROUTES_HINT}。`)
  }
}
