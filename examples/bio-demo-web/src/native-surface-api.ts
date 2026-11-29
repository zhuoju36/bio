/**
 * 原生曲面控制网服务（S5/P258）：`/api/native/surface/*` 的决策与生命周期层。
 *
 * ## 为什么单独一条路由，而不是并进 `/api/geo/surface/*`
 *
 * 文档曲面的内核（wasm）**没有**控制网：`GeoSurfaceSpec` 只表达解析构造
 * （拉伸/旋转/放样/扫掠/补丁），`surfaceControlNet` 在 wasm 后端恒为 false。
 * 控制网属于原生 sidecar 的 `GeoSurfaceControlNetKernel`（K3），它的曲面是
 * sidecar session 里的 `B-spline surface`，不是文档对象。因此：
 *
 *  - 本路由**无文档状态**：客户端用控制网建一张临时 B 样条曲面、读极点、改
 *    一个极点、重建未修剪面，结果画在视口覆盖层上，不写文档/不占 undo；
 *  - 与 `BIO_GEOMETRY_RUNTIME` 无关：文档后端可以是 wasm，控制网仍走原生
 *    sidecar（ADR-0054「wasm 优先、native 按需」）。是否可用只取决于
 *    `BIO_OCCT_NATIVE_BIN` 是否指向一个握手成功、且声明了控制网能力的
 *    sidecar。
 *
 * ## 无 binary 时"明确原因"，不伪造
 *
 * 没有 binary / 握手失败 / 该构建未声明控制网 → 每个操作都回 503
 * `geometry-native-unavailable`，message 是可直接展示的原因（含 `BIO_OCCT_NATIVE_BIN`
 * 与构建指引），**不返回空控制网、不返回默认网格**。`GET /status` 是可查询的
 * 可用性视图（200 + `{available:false, reason}`），UI 用它把命令禁用并显示原因。
 *
 * ## 生命周期
 *
 * 内核懒创建（第一次需要它的操作才 spawn），进程内复用。`close` 释放 session
 * 与进程；之后的操作用一个新内核（客户端点"关闭控制网"会调它）。探针结果缓存
 * 到进程结束：binary 路径不会在运行期变化，重复 probe 只会反复 spawn。
 */

import { existsSync as nodeExistsSync } from 'node:fs'

import {
  errorFromUnknown,
  httpStatusOf,
  isSolidKernelError,
} from '@zhuoju36/bio-solid'
import type {
  GeoBsplineSurfaceSpec,
  GeoSurfaceControlNet,
  GeoSurfacePoleEdit,
  GeoUntrimmedFace,
  GeoUntrimOptions,
  KernelCapabilities,
  SolidKernelError,
  Vec3,
} from '@zhuoju36/bio-solid'

import { meshToJson } from './geo-shape-api.ts'
import type { GeoShapeApiResponse } from './geo-shape-api.ts'
import { NATIVE_BIN_ENV, NATIVE_SETUP_HINT, NativeOcctKernelFactory } from './solid-native.ts'
import type { NativeProbe, NativeProbeResult } from './solid-native.ts'

/** 原生曲面路由的基础路径（server 的前缀判定与这里共用）。 */
export const NATIVE_SURFACE_PATH = '/api/native/surface'

/** 本服务真正用到的内核面（`NativeOcctKernel` 结构满足它；测试注入假内核）。 */
export interface NativeSurfaceKernel {
  readonly capabilities: KernelCapabilities
  createGeoBsplineSurface(spec: GeoBsplineSurfaceSpec): Promise<GeoSurfaceControlNet>
  readGeoSurfaceControlNet(surfaceId: string): Promise<GeoSurfaceControlNet>
  setGeoSurfacePole(
    surfaceId: string,
    edit: GeoSurfacePoleEdit,
  ): Promise<GeoSurfaceControlNet>
  untrimGeoSurface(
    surfaceId: string,
    options?: GeoUntrimOptions,
  ): Promise<GeoUntrimmedFace>
  close(): Promise<void>
}

/** 控制网的可用性视图（`GET /api/native/surface/status` 的成功体）。 */
export interface NativeSurfaceAvailability {
  /** 是否可用（二进制存在 + 握手成功 + 构建声明控制网能力）。 */
  readonly available: boolean
  /** 不可用时的原因（可直接展示）；可用时不出现。 */
  readonly reason?: string
  /** 可用的 sidecar 路径（只用于诊断；成功时给出）。 */
  readonly binPath?: string
  /** sidecar 自报 OCCT 版本（可用时）。 */
  readonly occtVersion?: string
  /** 能力表（与 `/api/solid/status` 的 features 同口径）。 */
  readonly capabilities?: KernelCapabilities
}

type Parsed<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly response: GeoShapeApiResponse }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function badRequest(message: string, field?: string): GeoShapeApiResponse {
  const error: Record<string, unknown> = { code: 'native-surface-invalid', message }
  if (field !== undefined) error['field'] = field
  return { status: 400, body: { ok: false, error } }
}

function unavailableResponse(reason: string): GeoShapeApiResponse {
  return {
    status: 503,
    body: {
      ok: false,
      error: { code: 'geometry-native-unavailable', message: reason },
    },
  }
}

function success(extra: Record<string, unknown>): GeoShapeApiResponse {
  return { status: 200, body: { ok: true, ...extra } }
}

function failureResponse(error: unknown): GeoShapeApiResponse {
  const failure: SolidKernelError = isSolidKernelError(error)
    ? error
    : errorFromUnknown(error, 'solid-operation-failed', '原生曲面操作失败')
  return { status: httpStatusOf(failure.code), body: { ok: false, error: failure } }
}

/**
 * 控制网 spec 校验：`poles` 是 `u` 行 × `v` 列，两轴都至少 2 个极点。
 *
 * 度数缺省与 `bio-solid` 契约一致（`min(3, 行数-1)` / `min(3, 列数-1)`）；
 * 给出时必须 `1 <= degree <= 该轴极点数-1`。权值必须与极点同形且全为正
 * （非正权值会让 OCCT 的有理曲面退化）。
 */
export function parseBsplineSurfaceSpec(value: unknown): Parsed<GeoBsplineSurfaceSpec> {
  if (!isRecord(value)) return { ok: false, response: badRequest('请求体必须是 JSON 对象', 'body') }
  const poles = value['poles']
  if (!Array.isArray(poles) || poles.length < 2) {
    return {
      ok: false,
      response: badRequest('poles 必须是至少 2 行的二维数组（poles[u][v]）', 'poles'),
    }
  }
  const rows: Vec3[][] = []
  let columns = -1
  for (let u = 0; u < poles.length; u += 1) {
    const row = poles[u]
    if (!Array.isArray(row) || row.length < 2) {
      return {
        ok: false,
        response: badRequest(
          `poles[${String(u)}] 必须是至少 2 个极点的数组（poles[u][v]）`,
          `poles[${String(u)}]`,
        ),
      }
    }
    if (columns === -1) columns = row.length
    else if (row.length !== columns) {
      return {
        ok: false,
        response: badRequest(
          `poles 每行列数必须一致（第 0 行 ${columns} 列，第 ${u} 行 ${row.length} 列）`,
          `poles[${String(u)}]`,
        ),
      }
    }
    const parsedRow: Vec3[] = []
    for (let v = 0; v < row.length; v += 1) {
      const point = row[v]
      if (!Array.isArray(point) || point.length !== 3) {
        return {
          ok: false,
          response: badRequest(
            `poles[${String(u)}][${String(v)}] 必须是 [x, y, z]`,
            `poles[${String(u)}][${String(v)}]`,
          ),
        }
      }
      const [x, y, z] = point
      if (
        typeof x !== 'number' ||
        typeof y !== 'number' ||
        typeof z !== 'number' ||
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        !Number.isFinite(z)
      ) {
        return {
          ok: false,
          response: badRequest(
            `poles[${String(u)}][${String(v)}] 必须是 3 个有限数值`,
            `poles[${String(u)}][${String(v)}]`,
          ),
        }
      }
      parsedRow.push([x, y, z])
    }
    rows.push(parsedRow)
  }

  const spec: {
    poles: Vec3[][]
    weights?: number[][]
    degreeU?: number
    degreeV?: number
  } = { poles: rows }

  const weights = value['weights']
  if (weights !== undefined) {
    if (!Array.isArray(weights) || weights.length !== rows.length) {
      return {
        ok: false,
        response: badRequest('weights 必须与 poles 同形（行数一致）', 'weights'),
      }
    }
    const parsedWeights: number[][] = []
    for (let u = 0; u < weights.length; u += 1) {
      const row = weights[u]
      if (!Array.isArray(row) || row.length !== (rows[u]?.length ?? -1)) {
        return {
          ok: false,
          response: badRequest(
            `weights[${String(u)}] 必须与 poles[${String(u)}] 等长`,
            `weights[${String(u)}]`,
          ),
        }
      }
      const parsedRow: number[] = []
      for (let v = 0; v < row.length; v += 1) {
        const entry = row[v]
        if (typeof entry !== 'number' || !Number.isFinite(entry) || entry <= 0) {
          return {
            ok: false,
            response: badRequest(
              `weights[${String(u)}][${String(v)}] 必须是正有限数（有理曲面权值必须 > 0）`,
              `weights[${String(u)}][${String(v)}]`,
            ),
          }
        }
        parsedRow.push(entry)
      }
      parsedWeights.push(parsedRow)
    }
    spec.weights = parsedWeights
  }

  for (const [field, axis] of [
    ['degreeU', rows.length],
    ['degreeV', columns],
  ] as const) {
    const raw = value[field]
    if (raw === undefined) continue
    if (
      typeof raw !== 'number' ||
      !Number.isInteger(raw) ||
      raw < 1 ||
      raw > axis - 1
    ) {
      return {
        ok: false,
        response: badRequest(`${field} 必须是 1..${axis - 1} 的整数`, field),
      }
    }
    spec[field] = raw
  }

  return { ok: true, value: spec }
}

/** 极点编辑校验：u/v 非负整数（边界由内核按实际控制网再判），point 为有限 Vec3。 */
export function parsePoleEdit(value: unknown): Parsed<GeoSurfacePoleEdit & { surfaceId: string }> {
  if (!isRecord(value)) return { ok: false, response: badRequest('请求体必须是 JSON 对象', 'body') }
  const surfaceId = value['surfaceId']
  if (typeof surfaceId !== 'string' || surfaceId === '') {
    return { ok: false, response: badRequest('需要非空 surfaceId（native surface-N）', 'surfaceId') }
  }
  const rawU = value['u']
  const rawV = value['v']
  if (typeof rawU !== 'number' || !Number.isInteger(rawU) || rawU < 0) {
    return { ok: false, response: badRequest('u 必须是非负整数（0 基极点行）', 'u') }
  }
  if (typeof rawV !== 'number' || !Number.isInteger(rawV) || rawV < 0) {
    return { ok: false, response: badRequest('v 必须是非负整数（0 基极点列）', 'v') }
  }
  const point = readFiniteVec3(value['point'])
  if (point === null) {
    return { ok: false, response: badRequest('point 必须是 3 个有限数值 [x, y, z]', 'point') }
  }
  return { ok: true, value: { surfaceId, u: rawU, v: rawV, point } }
}

/** `[x, y, z]` 有限数值 → Vec3；否则 null（调用方给可读 400）。 */
function readFiniteVec3(value: unknown): Vec3 | null {
  if (!Array.isArray(value) || value.length !== 3) return null
  const [x, y, z] = value
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof z !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z)
  ) {
    return null
  }
  return [x, y, z]
}

/** untrim 请求：surfaceId + 可选 tolerance / tessellation.lod。 */
export interface UntrimRequest {
  readonly surfaceId: string
  readonly tolerance?: number
  readonly tessellation?: { readonly lod: 'coarse' | 'medium' | 'fine' }
}

export function parseUntrimRequest(value: unknown): Parsed<UntrimRequest> {
  if (!isRecord(value)) return { ok: false, response: badRequest('请求体必须是 JSON 对象', 'body') }
  const surfaceId = value['surfaceId']
  if (typeof surfaceId !== 'string' || surfaceId === '') {
    return { ok: false, response: badRequest('需要非空 surfaceId（native surface-N）', 'surfaceId') }
  }
  const rawTolerance = value['tolerance']
  if (rawTolerance !== undefined) {
    if (typeof rawTolerance !== 'number' || !Number.isFinite(rawTolerance) || rawTolerance <= 0) {
      return {
        ok: false,
        response: badRequest('tolerance 必须是正有限数（米）', 'tolerance'),
      }
    }
  }
  const rawTessellation = value['tessellation']
  let tessellation: { lod: 'coarse' | 'medium' | 'fine' } | undefined
  if (rawTessellation !== undefined) {
    if (!isRecord(rawTessellation)) {
      return { ok: false, response: badRequest('tessellation 必须是对象 {lod?...}', 'tessellation') }
    }
    const lod = rawTessellation['lod']
    if (lod !== undefined) {
      if (lod !== 'coarse' && lod !== 'medium' && lod !== 'fine') {
        return {
          ok: false,
          response: badRequest(
            'tessellation.lod 必须是 coarse / medium / fine',
            'tessellation.lod',
          ),
        }
      }
      tessellation = { lod }
    }
  }
  return {
    ok: true,
    value: {
      surfaceId,
      ...(rawTolerance === undefined ? {} : { tolerance: rawTolerance }),
      ...(tessellation === undefined ? {} : { tessellation }),
    },
  }
}

/** 未修剪面 → JSON（网格摊平；与 `/api/geo/surface/tessellate` 同口径）。 */
export function untrimmedFaceToJson(face: GeoUntrimmedFace): Record<string, unknown> {
  return {
    surfaceId: face.surfaceId,
    faceId: face.faceId,
    faceCount: face.faceCount,
    triangleCount: face.triangleCount,
    area: face.area,
    bounds: face.bounds,
    mesh: meshToJson(face.mesh),
  }
}

/**
 * 构造原生曲面服务。
 *
 * @param options.env 环境变量来源（测试注入，不读宿主机）
 * @param options.openKernel 注入"打开最小内核"（测试用；缺省真的 spawn sidecar）
 * @param options.probe 注入握手（测试用；缺省真的 spawn + handshake）
 * @param options.exists 文件存在判断（测试注入）
 */
export interface NativeSurfaceServiceOptions {
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly openKernel?: (binPath: string) => Promise<NativeSurfaceKernel>
  readonly probe?: NativeProbe
  readonly exists?: (path: string) => boolean
}

/** 探针结果（与 `solid-native.ts` 共用同一份类型，避免两处漂移）。 */
export type NativeSurfaceProbeResult = NativeProbeResult

/** 服务接口：`server.ts` 只做 action 分发与写帧。 */
export interface NativeSurfaceService {
  /** 可用性视图（不抛；不可用是值）。 */
  status(): Promise<NativeSurfaceAvailability>
  create(body: unknown): Promise<GeoShapeApiResponse>
  read(body: unknown): Promise<GeoShapeApiResponse>
  pole(body: unknown): Promise<GeoShapeApiResponse>
  untrim(body: unknown): Promise<GeoShapeApiResponse>
  close(): Promise<GeoShapeApiResponse>
}

export function createNativeSurfaceService(
  options: NativeSurfaceServiceOptions = {},
): NativeSurfaceService {
  const env = options.env ?? process.env
  const exists = options.exists ?? ((path: string) => defaultExists(path))
  const binPathRaw = env[NATIVE_BIN_ENV]
  const binPath =
    binPathRaw === undefined || binPathRaw.trim() === '' ? undefined : binPathRaw.trim()

  const factory = new NativeOcctKernelFactory({
    binPath: binPath ?? '',
    ...(options.probe === undefined ? {} : { probe: options.probe }),
    ...(options.exists === undefined ? {} : { exists: options.exists }),
  })
  /** 内核（懒创建）；null = 还没打开。 */
  let kernel: NativeSurfaceKernel | null = null
  let kernelPromise: Promise<NativeSurfaceKernel> | null = null
  /** 探针结果缓存：binary 路径不会在运行期变化，重复探测只会反复 spawn。 */
  let probeCache: Promise<NativeSurfaceAvailability> | null = null

  function missingBinReason(): string {
    return (
      `原生曲面需要 OCCT sidecar：${NATIVE_BIN_ENV} 未设置（当前进程环境里没有可用的 sidecar 路径）。` +
      `${NATIVE_SETUP_HINT}`
    )
  }

  function checkBinary(): string | null {
    if (binPath === undefined) return missingBinReason()
    if (!exists(binPath)) {
      return `${NATIVE_BIN_ENV}=${binPath} 不存在；${NATIVE_SETUP_HINT}`
    }
    return null
  }

  async function probeOnce(): Promise<NativeSurfaceAvailability> {
    const missing = checkBinary()
    if (missing !== null) return { available: false, reason: missing }
    const target = binPath
    if (target === undefined) return { available: false, reason: missingBinReason() }
    const result = await factory.probe()
    if (!result.ok) {
      return {
        available: false,
        reason:
          `原生 OCCT sidecar 握手失败（${NATIVE_BIN_ENV}=${target}）：` +
          `${result.reason ?? '原因未知'}。${NATIVE_SETUP_HINT}`,
      }
    }
    const caps = result.capabilities
    const controlNet =
      caps?.createBsplineSurface === true &&
      caps?.readSurfaceControlNet === true &&
      caps?.setSurfacePole === true
    if (!controlNet) {
      return {
        available: false,
        reason:
          `native sidecar（${target}）握手成功，但该构建未声明控制网能力` +
          '（createBsplineSurface / readSurfaceControlNet / setSurfacePole 需要同时为 true）；' +
          '换一个 K3 构建，或继续用 wasm 的解析曲面。',
      }
    }
    return {
      available: true,
      binPath: target,
      ...(result.occtVersion === undefined ? {} : { occtVersion: result.occtVersion }),
    }
  }

  async function availability(): Promise<NativeSurfaceAvailability> {
    if (probeCache === null) probeCache = probeOnce()
    return probeCache
  }

  async function requireKernel(): Promise<
    { readonly ok: true; readonly kernel: NativeSurfaceKernel } | { readonly ok: false; readonly reason: string }
  > {
    const state = await availability()
    if (!state.available) return { ok: false, reason: state.reason ?? '原生曲面不可用（原因未知）。' }
    if (kernel !== null) return { ok: true, kernel }
    if (kernelPromise === null) {
      const target = state.binPath
      if (target === undefined) {
        return { ok: false, reason: missingBinReason() }
      }
      kernelPromise = (async () => {
        const opened =
          options.openKernel !== undefined
            ? await options.openKernel(target)
            : await factory.create()
        kernel = opened
        return opened
      })()
      kernelPromise.catch(() => {
        kernelPromise = null
      })
    }
    try {
      const opened = await kernelPromise
      return { ok: true, kernel: opened }
    } catch (error) {
      kernelPromise = null
      const failure = errorFromUnknown(error, 'geometry-native-unavailable', '打开原生曲面内核失败')
      return {
        ok: false,
        reason:
          `原生 OCCT sidecar 握手成功，但打开最小内核失败：${failure.message}。` +
          NATIVE_SETUP_HINT,
      }
    }
  }

  async function withKernel(
    run: (kernel: NativeSurfaceKernel) => Promise<GeoShapeApiResponse>,
  ): Promise<GeoShapeApiResponse> {
    const state = await requireKernel()
    if (!state.ok) return unavailableResponse(state.reason)
    try {
      return await run(state.kernel)
    } catch (error) {
      return failureResponse(error)
    }
  }

  async function status(): Promise<NativeSurfaceAvailability> {
    return availability()
  }

  async function create(body: unknown): Promise<GeoShapeApiResponse> {
    const spec = parseBsplineSurfaceSpec(body)
    if (!spec.ok) return spec.response
    return withKernel(async (active) => {
      const net = await active.createGeoBsplineSurface(spec.value)
      const face = await active.untrimGeoSurface(net.surfaceId, {
        tessellation: { lod: 'medium' },
      })
      return success({ controlNet: net, face: untrimmedFaceToJson(face) })
    })
  }

  async function read(body: unknown): Promise<GeoShapeApiResponse> {
    const surfaceId = isRecord(body) ? body['surfaceId'] : undefined
    if (typeof surfaceId !== 'string' || surfaceId === '') {
      return badRequest('需要非空 surfaceId（native surface-N）', 'surfaceId')
    }
    return withKernel(async (active) => {
      const controlNet = await active.readGeoSurfaceControlNet(surfaceId)
      return success({ controlNet })
    })
  }

  async function pole(body: unknown): Promise<GeoShapeApiResponse> {
    const edit = parsePoleEdit(body)
    if (!edit.ok) return edit.response
    return withKernel(async (active) => {
      const { surfaceId, u, v, point } = edit.value
      const net = await active.setGeoSurfacePole(surfaceId, { u, v, point })
      // 改极点后必须重建未修剪面：客户端要同时更新控制网与网格显示，
      // 只回控制网会让画面停在旧曲面（"改了但没重建"正是要避免的错觉）。
      const face = await active.untrimGeoSurface(net.surfaceId, {
        tessellation: { lod: 'medium' },
      })
      return success({ controlNet: net, face: untrimmedFaceToJson(face) })
    })
  }

  async function untrim(body: unknown): Promise<GeoShapeApiResponse> {
    const request = parseUntrimRequest(body)
    if (!request.ok) return request.response
    return withKernel(async (active) => {
      const face = await active.untrimGeoSurface(request.value.surfaceId, {
        ...(request.value.tolerance === undefined
          ? {}
          : { tolerance: request.value.tolerance }),
        ...(request.value.tessellation === undefined
          ? {}
          : { tessellation: request.value.tessellation }),
      })
      return success({ face: untrimmedFaceToJson(face) })
    })
  }

  async function close(): Promise<GeoShapeApiResponse> {
    const active = kernel
    kernel = null
    kernelPromise = null
    if (active === null) return success({ closed: false })
    try {
      await active.close()
      return success({ closed: true })
    } catch (error) {
      // close 是幂等收尾：失败也不该让客户端以为内核还活着。
      const failure = errorFromUnknown(error, 'solid-operation-failed', '关闭原生曲面内核失败')
      return success({ closed: true, warning: failure.message })
    }
  }

  return { status, create, read, pole, untrim, close }
}

/** 文件存在判断（默认实现单独抽出，便于测试注入）。 */
function defaultExists(path: string): boolean {
  // 本文件只在 demo 服务端使用（server.ts），不进客户端模块图。
  return nodeExistsSync(path)
}
