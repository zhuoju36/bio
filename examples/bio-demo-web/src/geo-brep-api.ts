/**
 * `/api/solid/brep/*` 的请求处理层：**纯函数 + `GeoBrepKernel`**，不碰 request / response。
 *
 * 与 `src/geo-surface-api.ts` 同一定位：HTTP 帧（读 body、写状态码）只是传输细节，
 * 真正会出错的决策是"这个 body 能不能变成一次 B-rep 编辑"、"内核错误映射成几"。
 * 把它们放在可单测的函数里，`server.ts` 只做 cad3d 门禁与读 body / 写帧；契约测试与
 * 真机冒烟看到的是同一套错误码与响应体。
 *
 * 路由（M4 三个编辑操作 + M3 收尾的曲面缝合/按平面修剪；源对象不被修改，
 * 结果统一进 `brep-N` 命名空间）：
 *
 * | 方法 + 路径 | 内核调用 |
 * |---|---|
 * | `POST /api/solid/brep` | `applyGeoBrep`（请求体**就是** `GeoBrepOp`） |
 * | `POST /api/solid/brep/tessellate` | `tessellateGeoBrep` |
 * | `POST /api/solid/brep/dispose` | `disposeGeoBrep` |
 * | `POST /api/solid/brep/sew` | `sewGeoSurfaces`（`{surfaceIds, tolerance?}`） |
 * | `POST /api/solid/brep/trim` | `trimGeoSurface`（`{surfaceId, plane}`） |
 * | `POST /api/solid/brep/trim-curves` | `trimGeoSurfaceByCurves`（`{surfaceId, cutters, keep}`） |
 * | `POST /api/solid/brep/chain` | `buildGeoSurfaceChain`（`{steps}`） |
 *
 * 校验分工：
 *
 *  1. **请求形状**（body 不是对象、缺 `brepId`）由本模块判，400
 *     `solid-invalid-parameter`（与 `/api/solid/*` 同一错误族，客户端按 code 分流）；
 *  2. **操作语义**复用 `bio-solid` 的 `parseGeoBrepOp` / `parseGeoBrepSew` /
 *     `parseGeoBrepTrim` / `parseGeoBrepTrimCurves` / `parseGeoBrepChain`。它们与
 *     worker 用的是**同一个**函数，不存在"HTTP 一套、worker 一套"的口径漂移；
 *     也让坏请求在 spawn 66 MB wasm 之前就被拒掉。解析器为
 *     worker 的 payload 写字段路径（`spec` / `spec.kind` / `spec.*`），这里重定基到
 *     请求体里的实际字段（`kind` / `body` / 其余字段本身）；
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

import { encodeMesh } from '@building-in-one/bio-geo'
import {
  brepCodecError,
  brepDataCorruptionError,
  brepRestoreInput,
  errorFromUnknown,
  httpStatusOf,
  parseGeoBrepChain,
  parseGeoBrepOp,
  parseGeoBrepSew,
  parseGeoBrepTrim,
  parseGeoBrepTrimCurves,
} from '@building-in-one/bio-solid'
import type {
  GeoBrepCodec,
  GeoBrepKernel,
  GeoBrepResult,
  GeoBrepSnapshot,
  SolidKernelError,
  TessellationLod,
  TessellationOptions,
} from '@building-in-one/bio-solid'

import { meshToJson } from './geo-shape-api.ts'
import type { GeoShapeApiResponse } from './geo-shape-api.ts'

/**
 * 一次路由判定的结果：`server.ts` 只把它写进 `json(response, status, body)`。
 *
 * 直接复用 shape/surface 路由的响应类型：三条路由的信封完全相同
 * （`{status, body}` 里放 `{ok:true,...}` / `{ok:false,error}`），没有理由再定义一份。
 */
export type GeoBrepApiResponse = GeoShapeApiResponse

/**
 * brep 路由的操作（与内核方法一一对应）。
 *
 * `apply` / `tessellate` / `dispose` 服务 M4 的实体编辑；`sew` / `trim` 是
 * M3 收尾的曲面级操作——它们不套 `GeoBrepOp`，但结果共用 `brep-N` 与
 * tessellate / dispose，所以放在同一条路由族里。
 */
export type GeoBrepAction =
  | 'apply'
  | 'tessellate'
  | 'dispose'
  | 'sew'
  | 'trim'
  | 'trim-curves'
  | 'chain'
  | 'snapshot'
  | 'extract-face'
  | 'extract-faces'
  | 'split'
  | 'restore'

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
  /** 曲面缝合：`{surfaceIds, tolerance?}` → `sewGeoSurfaces`。 */
  sew(body: unknown): Promise<GeoBrepApiResponse>
  /** 按平面修剪曲面：`{surfaceId, plane}` → `trimGeoSurface`。 */
  trim(body: unknown): Promise<GeoBrepApiResponse>
  /** 按闭合边界修剪曲面：`{surfaceId, cutters, keep}` → `trimGeoSurfaceByCurves`。 */
  trimCurves(body: unknown): Promise<GeoBrepApiResponse>
  /** 重放曲面重建链：`{steps}` → `buildGeoSurfaceChain`。 */
  chain(body: unknown): Promise<GeoBrepApiResponse>
  /** 捕获多重曲面快照：`{brepId}` 或 `{surfaceId}` → BRep/拓扑/网格（P259）。 */
  snapshot(body: unknown): Promise<GeoBrepApiResponse>
  /**
   * 提取一张面（P261 ExtractSrf）：`{bytesBase64, faceId}` → 单面快照。
   *
   * 服务端自己 restore → captureGeoBrepFace → dispose（临时 `brep-N` 不留在
   * 结果列表里），响应形状与 `/snapshot` 相同，客户端直接当 polysurface 创建
   * payload 用。
   */
  extractFace(body: unknown): Promise<GeoBrepApiResponse>
  /**
   * 提取**一组面**（P266 面级 Split 的组成步骤）：`{bytesBase64, faceIds, splitAt?}`。
   *
   * 与 `extractFace` 同一条 restore → captureGeoBrepFaces → dispose 路径，区别
   * 只是一次取多张面（缝成一个壳再快照）。响应仍与 `/snapshot` 同形。
   */
  extractFaces(body: unknown): Promise<GeoBrepApiResponse>
  /**
   * 面级分割：`{bytesBase64, faceGroups}` → 每组的快照（一组一个对象）。
   *
   * 一次 restore 覆盖全部分组、最后统一 dispose：分成 N 份而不是让客户端
   * 对每组各调一次，避免同一份 B-Rep 被读 N 次（几十张面时差一个数量级）。
   * `parts[i].faceIds` 原样回显该组请求的面号（升序），客户端据此记录
   * `editHistory`。组数、重叠、越界都在参数层拒绝（400）。
   */
  splitFaces(body: unknown): Promise<GeoBrepApiResponse>
  /** 从快照还原：`{codec, dataBase64}` → 新 `brep-N`（P259）。 */
  restore(body: unknown): Promise<GeoBrepApiResponse>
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
/** Float32 扁平坐标 → Vec3[]（快照拓扑的边折线；HTTP 只接受 JSON 数组）。 */
function pointArray(points: Float32Array): number[][] {
  const result: number[][] = []
  for (let index = 0; index + 2 < points.length; index += 3) {
    result.push([points[index] ?? 0, points[index + 1] ?? 0, points[index + 2] ?? 0])
  }
  return result
}

/** 快照 → `polysurface` 创建 payload 的几何部分（客户端原样转发给 /api/geo/objects）。 */
function snapshotPayload(snapshot: {
  readonly codec: GeoBrepCodec
  readonly data: Uint8Array
  readonly topology: {
    readonly solid: boolean
    readonly faceAreas: readonly number[]
    readonly faceTriangleCounts: readonly number[]
    readonly edges: readonly {
      readonly points: Float32Array
      readonly faceIndices: Uint32Array
    }[]
  }
  readonly mesh: {
    readonly positions: Float32Array
    readonly normals: Float32Array
    readonly indices: Uint32Array
  }
  readonly area: number
  readonly bounds: { readonly min: readonly number[]; readonly max: readonly number[] }
  readonly valid: boolean
  readonly faceCount: number
  readonly edgeCount: number
  readonly vertexCount: number
}): Record<string, unknown> {
  const encoded = encodeMesh(snapshot.mesh.positions, snapshot.mesh.indices, snapshot.mesh.normals)
  return {
    // 文档层存 `{codec, dataBase64}`：谁写的 + 字节本身。读取方先看 codec 再读，
    // 不做"没有 codec 就当 occt"的隐式约定。
    brep: {
      codec: snapshot.codec,
      dataBase64: Buffer.from(snapshot.data).toString('base64'),
    },
    topology: {
      solid: snapshot.topology.solid,
      faces: snapshot.topology.faceAreas.map((area, index) => {
        const triangleCount = snapshot.topology.faceTriangleCounts[index]
        return triangleCount === undefined ? { area } : { area, triangleCount }
      }),
      edges: snapshot.topology.edges.map((edge) => ({
        points: pointArray(edge.points),
        faceIndices: Array.from(edge.faceIndices),
      })),
    },
    mesh: encoded,
    area: snapshot.area,
    bounds: snapshot.bounds,
    valid: snapshot.valid,
    faceCount: snapshot.faceCount,
    edgeCount: snapshot.edgeCount,
    vertexCount: snapshot.vertexCount,
  }
}

/** 服务构造选项。 */
export interface GeoBrepServiceOptions {
  /**
   * 当前后端写出的快照 codec（`restore` / `extract*` / `split` 的入参校验用）。
   *
   * 缺省 `occt-brep@1`（wasm / native）；geom 后端必须传 `geom-brep@1`，否则
   * 刚从 `/snapshot` 捕获的 geom 快照会在 HTTP 层就被当成跨后端快照拒成 422。
   */
  readonly backendCodec?: GeoBrepCodec | readonly GeoBrepCodec[]
}

/** 构造 brep 服务。`backendCodec` 决定 restore 接受的快照来源。 */
export function createGeoBrepService(
  kernel: GeoBrepKernel,
  options: GeoBrepServiceOptions = {},
): GeoBrepService {
  const backendCodec: GeoBrepCodec | readonly GeoBrepCodec[] =
    options.backendCodec ?? 'occt-brep@1'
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
      return success({
        mesh: meshToJson(result.mesh),
        faceCount: result.faceCount,
        seamCount: result.seamCount ?? 0,
      })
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

  /**
   * 曲面缝合（M3 收尾）：`{surfaceIds, tolerance?}`。
   *
   * 与 apply 同一定位：语义校验复用 `parseGeoBrepSew`（worker 用的同一个解析器），
   * 不在这里抄一遍"≥2 个、不重复、容差 > 0"；id 是否存在、能不能缝成壳由内核查。
   */
  async function sew(body: unknown): Promise<GeoBrepApiResponse> {
    const parsed = parseGeoBrepSew(body)
    if (!parsed.ok) return parseFailure(parsed.error)
    try {
      const result =
        parsed.spec.tolerance === undefined
          ? await kernel.sewGeoSurfaces(parsed.spec.surfaceIds)
          : await kernel.sewGeoSurfaces(parsed.spec.surfaceIds, parsed.spec.tolerance)
      return success({ result })
    } catch (error) {
      return kernelFailure(error)
    }
  }

  /**
   * 按平面修剪曲面（M3 收尾）：`{surfaceId, plane:{origin,normal,keepSide}}`。
   *
   * 零法向/未知 keepSide 属于参数错误（解析器给 400），平面裁不到东西才是几何
   * 失败（内核 422 原文透出）；HTTP 层不替内核猜结果。
   */
  async function trim(body: unknown): Promise<GeoBrepApiResponse> {
    const parsed = parseGeoBrepTrim(body)
    if (!parsed.ok) return parseFailure(parsed.error)
    try {
      const result = await kernel.trimGeoSurface(parsed.spec.surfaceId, parsed.spec.plane)
      return success({ result })
    } catch (error) {
      return kernelFailure(error)
    }
  }

  /**
   * 按闭合边界修剪（S3）：`{surfaceId, cutters:[{points}], keep}`。
   *
   * 与按平面修剪同一套参数/内核错误口径；边界是否共面、是否与曲面相交由
   * 内核判（422 原文透出）。
   */
  async function trimCurves(body: unknown): Promise<GeoBrepApiResponse> {
    const parsed = parseGeoBrepTrimCurves(body)
    if (!parsed.ok) return parseFailure(parsed.error)
    try {
      const result = await kernel.trimGeoSurfaceByCurves(
        parsed.spec.surfaceId,
        parsed.spec.cutters,
        parsed.spec.keep,
      )
      return success({ result })
    } catch (error) {
      return kernelFailure(error)
    }
  }

  /**
   * 重放曲面重建链（S3）：`{steps}` → 一个最终 `brep-N`。
   *
   * trimmed/joined 的显示与面积都走这里；中间形状由内核在单次调用内释放，
   * HTTP 层不持有半成品 id。
   */
  async function chain(body: unknown): Promise<GeoBrepApiResponse> {
    const parsed = parseGeoBrepChain(body)
    if (!parsed.ok) return parseFailure(parsed.error)
    try {
      return success({ result: await kernel.buildGeoSurfaceChain(parsed.spec.steps) })
    } catch (error) {
      return kernelFailure(error)
    }
  }

  /**
   * 捕获多重曲面快照（P259）：`{brepId}` 或 `{surfaceId}` 二选一。
   *
   * 响应同时给出 BRep base64、face/edge 拓扑与 base64 显示网格，客户端可以
   * 直接把它作为 `POST /api/geo/objects` 的 `polysurface` 创建 payload。
   */
  async function snapshot(body: unknown): Promise<GeoBrepApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const brepId = body['brepId']
    const surfaceId = body['surfaceId']
    if ((typeof brepId === 'string') === (typeof surfaceId === 'string')) {
      return badRequest(
        'snapshot 需要 brepId 或 surfaceId 恰好一个（两个都给/都不给无法确定来源）',
        typeof brepId === 'string' ? 'surfaceId' : 'brepId',
      )
    }
    try {
      const captured =
        typeof brepId === 'string' && brepId !== ''
          ? await kernel.captureGeoBrep(brepId)
          : await kernel.captureGeoSurface(String(surfaceId))
      return success(snapshotPayload(captured))
    } catch (error) {
      return kernelFailure(error)
    }
  }

  /** 从快照还原（P259）：`{codec, dataBase64}` → 新 `brep-N`。 */
  async function restore(body: unknown): Promise<GeoBrepApiResponse> {
    const decoded = readBrepSnapshot(body, backendCodec)
    if (!decoded.ok) return decoded.response
    try {
      return success({ result: await kernel.restoreGeoBrep(restoreInput(decoded.value)) })
    } catch (error) {
      return kernelFailure(error)
    }
  }

  /**
   * 提取一张面（P261 ExtractSrf）：`{bytesBase64, faceId}` → 单面快照。
   *
   * 内部三步都用同一个串行内核通道：restore 出临时 brep-N → 捕获指定面 →
   * 无论捕获成败都 dispose 临时结果。临时 id 不返回给客户端，避免调用方以为
   * 结果列表里多了一个可显示对象。
   */
  async function extractFace(body: unknown): Promise<GeoBrepApiResponse> {
    const decoded = readBrepSnapshot(body, backendCodec)
    if (!decoded.ok) return decoded.response
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const faceId = body['faceId']
    if (typeof faceId !== 'number' || !Number.isInteger(faceId) || faceId < 0) {
      return badRequest('faceId 必须是非负整数（0 基面号）', 'faceId')
    }
    let restored: GeoBrepResult
    try {
      restored = await kernel.restoreGeoBrep(restoreInput(decoded.value))
    } catch (error) {
      return kernelFailure(error)
    }
    try {
      return success(snapshotPayload(await kernel.captureGeoBrepFace(restored.brepId, faceId)))
    } catch (error) {
      return kernelFailure(error)
    } finally {
      // 临时 brep-N 必须释放；dispose 失败不改变响应（worker 重启会清空它）。
      try {
        await kernel.disposeGeoBrep(restored.brepId)
      } catch {
        // 同上。
      }
    }
  }

  /** `faceIds` 解析：非空、每项非负整数、不重复。 */
  function readFaceIds(value: unknown, field: string): Parsed<readonly number[]> {
    if (!Array.isArray(value) || value.length === 0) {
      return {
        ok: false,
        response: badRequest(`${field} 必须是非空面号数组（0 基，来自 /snapshot 拓扑）`, field),
      }
    }
    const seen = new Set<number>()
    const ids: number[] = []
    for (const item of value) {
      if (typeof item !== 'number' || !Number.isInteger(item) || item < 0) {
        return {
          ok: false,
          response: badRequest(`${field} 的每一项都必须是非负整数（当前 ${String(item)}）`, field),
        }
      }
      if (seen.has(item)) {
        return { ok: false, response: badRequest(`${field} 不能重复（${item} 出现了两次）`, field) }
      }
      seen.add(item)
      ids.push(item)
    }
    return { ok: true, value: [...ids].sort((left, right) => left - right) }
  }

  /** restore → 捕获 → dispose 的公共骨架（临时 brep-N 不出现在响应里）。 */
  async function withRestoredBrep<T>(
    body: unknown,
    run: (brepId: string) => Promise<T>,
  ): Promise<Parsed<T>> {
    const decoded = readBrepSnapshot(body, backendCodec)
    if (!decoded.ok) return decoded
    let restored: GeoBrepResult
    try {
      restored = await kernel.restoreGeoBrep(restoreInput(decoded.value))
    } catch (error) {
      const failure = kernelFailure(error)
      return { ok: false, response: failure }
    }
    try {
      return { ok: true, value: await run(restored.brepId) }
    } catch (error) {
      return { ok: false, response: kernelFailure(error) }
    } finally {
      try {
        await kernel.disposeGeoBrep(restored.brepId)
      } catch {
        // dispose 失败不改变响应：worker 重启会清空 id 表。
      }
    }
  }

  /**
   * 提取一组面（P266）：`{bytesBase64, faceIds}` → 缝合后的快照。
   *
   * 为什么不是 N 次 `extract-face`：多张面作为**一个壳**提取才有意义（共边合并、
   * 边相邻面正确）；逐面提取得到的是 N 个单面对象，那正是 ExtractSrf 与
   * Explode 的语义，不是"分割的一块"。
   */
  async function extractFaces(body: unknown): Promise<GeoBrepApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const faceIds = readFaceIds(body['faceIds'], 'faceIds')
    if (!faceIds.ok) return faceIds.response
    const captured = await withRestoredBrep(body, (brepId) =>
      kernel.captureGeoBrepFaces(brepId, faceIds.value),
    )
    if (!captured.ok) return captured.response
    return success(snapshotPayload(captured.value))
  }

  /**
   * 面级分割（P266）：`{bytesBase64, faceGroups}` → `{parts:[{faceIds, snapshot}]}`。
   *
   * 契约：每组必须非空、互不重叠；组之间**不必**覆盖全部面（"炸开一部分"是
   * 合法用法）。越界与重叠在 `captureGeoBrepFaces` / 参数层拒绝。分割出来的
   * 每一组都走同一条"缝合再快照"路径，所以结果里组内共边是合并的。
   */
  async function splitFaces(body: unknown): Promise<GeoBrepApiResponse> {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const groupsValue = body['faceGroups']
    if (!Array.isArray(groupsValue) || groupsValue.length === 0) {
      return badRequest('faceGroups 必须是非空数组（每组是一组面号）', 'faceGroups')
    }
    const groups: (readonly number[])[] = []
    for (let index = 0; index < groupsValue.length; index += 1) {
      const group = readFaceIds(groupsValue[index], `faceGroups[${index}]`)
      if (!group.ok) return group.response
      groups.push(group.value)
    }
    const seen = new Set<number>()
    for (let index = 0; index < groups.length; index += 1) {
      const group = groups[index] ?? []
      for (const faceId of group) {
        if (seen.has(faceId)) {
          return badRequest(
            `faceGroups 之间不能重叠：面 ${faceId} 在多个组里出现（第 ${index} 组）`,
            `faceGroups[${index}]`,
          )
        }
        seen.add(faceId)
      }
    }
    const split = await withRestoredBrep(body, async (brepId) => {
      const parts: { faceIds: readonly number[]; snapshot: Record<string, unknown> }[] = []
      for (const group of groups) {
        const captured = await kernel.captureGeoBrepFaces(brepId, group)
        parts.push({ faceIds: group, snapshot: snapshotPayload(captured) })
      }
      return parts
    })
    if (!split.ok) return split.response
    return success({ parts: split.value })
  }

  return {
    apply,
    tessellate,
    dispose,
    sew,
    trim,
    trimCurves,
    chain,
    snapshot,
    extractFace,
    extractFaces,
    splitFaces,
    restore,
  }
}

/** restore 只读取快照的 `codec` + `data`；HTTP body 不带拓扑/网格。 */
export interface BrepRestoreInput {
  readonly codec: GeoBrepCodec
  readonly data: Uint8Array
}

/**
 * `{codec, dataBase64}` → 还原输入。
 *
 * - 缺 codec / 未知 codec → 422 `solid-import-failed`（"旧快照不做隐式迁移"，
 *   不按 occt-brep 兜底）；
 * - base64 非法/空字节 → 422 `solid-import-failed`（快照数据损坏），不再报
 *   400 参数错误：请求形状是对的，坏的是快照内容。
 *
 * 字节能不能读出几何由内核 restore 判（同样是 422，message 区分"数据损坏"与
 * "几何非法"）；HTTP 层不猜 BREP 文本格式。
 */
function readBrepSnapshot(
  body: unknown,
  backendCodec: GeoBrepCodec | readonly GeoBrepCodec[],
):
  | { readonly ok: true; readonly value: BrepRestoreInput }
  | { readonly ok: false; readonly response: GeoBrepApiResponse } {
  if (!isRecord(body)) {
    return { ok: false, response: badRequest('请求体必须是 JSON 对象', 'body') }
  }
  const codecError = brepCodecError(body['codec'], backendCodec)
  if (codecError !== undefined) {
    return { ok: false, response: failureFrame(codecError) }
  }
  const codec = body['codec'] as GeoBrepCodec
  const text = body['dataBase64']
  if (typeof text !== 'string' || text.length === 0) {
    return {
      ok: false,
      response: failureFrame(brepDataCorruptionError('dataBase64 必须是非空字符串')),
    }
  }
  let bytes: Uint8Array
  try {
    bytes = Uint8Array.from(Buffer.from(text, 'base64'))
  } catch {
    return {
      ok: false,
      response: failureFrame(brepDataCorruptionError('dataBase64 不是合法 base64')),
    }
  }
  if (bytes.length === 0) {
    return {
      ok: false,
      response: failureFrame(brepDataCorruptionError('dataBase64 解码后为空')),
    }
  }
  return { ok: true, value: { codec, data: bytes } }
}

/**
 * 还原输入 → `GeoBrepSnapshot`：`restoreGeoBrep` 的契约收整个快照，但还原只
 * 读取 `codec`/`data`；HTTP 请求没有文档里的拓扑/网格，也不该为还原重复传。
 * 用 `bio-solid` 的 `brepRestoreInput` 构造还原用的最小快照。
 */
function restoreInput(snapshot: BrepRestoreInput): GeoBrepSnapshot {
  return brepRestoreInput(snapshot.codec, snapshot.data)
}

/** 契约错误 → HTTP 帧（`httpStatusOf` 决定状态码）。 */
function failureFrame(error: SolidKernelError): GeoBrepApiResponse {
  return { status: httpStatusOf(error.code), body: { ok: false, error } }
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

const ROUTES_HINT =
  '只提供 POST /api/solid/brep、/tessellate、/dispose、/sew、/trim、/trim-curves、/chain、' +
  '/snapshot、/extract-face、/extract-faces、/split、/restore'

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
    if (
      action === 'tessellate' ||
      action === 'dispose' ||
      action === 'sew' ||
      action === 'trim' ||
      action === 'trim-curves' ||
      action === 'chain' ||
      action === 'snapshot' ||
      action === 'extract-face' ||
      action === 'extract-faces' ||
      action === 'split' ||
      action === 'restore'
    ) {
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
 * 与 `resolveGeoBrepRoute` 双保险：路由层只放行已知 action，这里仍对未知 action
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
    case 'sew':
      return service.sew(body)
    case 'trim':
      return service.trim(body)
    case 'trim-curves':
      return service.trimCurves(body)
    case 'chain':
      return service.chain(body)
    case 'snapshot':
      return service.snapshot(body)
    case 'extract-face':
      return service.extractFace(body)
    case 'extract-faces':
      return service.extractFaces(body)
    case 'split':
      return service.splitFaces(body)
    case 'restore':
      return service.restore(body)
    default:
      return unknownRoute(`未知的 brep 操作：${action}。${ROUTES_HINT}。`)
  }
}
