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
  brepCodecError,
  errorFromUnknown,
  httpStatusOf,
  isSolidKernelError,
  OCCT_BREP_CODEC,
} from '@building-in-one/bio-solid'
import type {
  GeoBrepCodec,
  GeoBsplineSurfaceSpec,
  GeoSurfaceControlNet,
  GeoSurfacePoleEdit,
  GeoUntrimmedFace,
  GeoUntrimOptions,
  KernelCapabilities,
  SolidKernelError,
  Vec3,
} from '@building-in-one/bio-solid'
import type {
  NativeBrepBlendEdgeResult,
  NativeBrepBlendEdgeSpec,
  NativeBrepBlendSurfaceResult,
  NativeBrepBlendSurfaceSpec,
  NativeBrepFilletResult,
  NativeBrepFilletSpec,
  NativeBrepUntrimResult,
  NativeBrepUntrimSpec,
  NativeMatchSurfaceResult,
  NativeMatchSurfaceSpec,
  NativeMeshBrepResult,
  NativeMeshBrepSpec,
  NativeNetworkSurfaceResult,
  NativeNetworkSurfaceSpec,
} from '@building-in-one/bio-occt-native'
import { NATIVE_SIDECAR_MAX_NETWORK_CURVE_POINTS } from '@building-in-one/bio-occt-native'
import { encodeMesh } from '@building-in-one/bio-geo'

import { meshToJson } from './geo-shape-api.ts'
import type { GeoShapeApiResponse } from './geo-shape-api.ts'
import { NATIVE_BIN_ENV, NATIVE_SETUP_HINT, NativeOcctKernelFactory } from './solid-native.ts'
import type { NativeProbe, NativeProbeResult } from './solid-native.ts'

/** 原生曲面路由的基础路径（server 的前缀判定与这里共用）。 */
export const NATIVE_SURFACE_PATH = '/api/native/surface'

/**
 * 原生 MeshToNURBS 路由（P262）。
 *
 * 与 `/api/native/surface/*` 共用同一个 sidecar 内核/生命周期（一个进程内
 * 会话），但语义不同：输入是三角网格而不是控制网，输出是 BRep 快照。放在
 * 单独前缀是为了让"临时原生几何"这条边界在 URL 上就看得见。
 */
export const NATIVE_BREP_PATH = '/api/native/brep'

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
  /** 三角网格 → 多面 B-Rep（P262）。旧 sidecar 由调用方先查能力再调用。 */
  meshToBrep(spec: NativeMeshBrepSpec): Promise<NativeMeshBrepResult>
  /** 任意 B-Rep 的选定边倒圆角（P269）；旧 sidecar 由调用方先查能力。 */
  filletBrepEdges(spec: NativeBrepFilletSpec): Promise<NativeBrepFilletResult>
  /** B-Rep 单张面的反修剪（P307）；旧 sidecar 由调用方先查能力。 */
  untrimBrepFace(spec: NativeBrepUntrimSpec): Promise<NativeBrepUntrimResult>
  /** 边混接 BlendEdge（P305）；旧 sidecar 由调用方先查能力。 */
  blendBrepEdges(spec: NativeBrepBlendEdgeSpec): Promise<NativeBrepBlendEdgeResult>
  /** 面混接 Surface Blend（P305）；旧 sidecar 由调用方先查能力。 */
  blendBrepSurfaces(spec: NativeBrepBlendSurfaceSpec): Promise<NativeBrepBlendSurfaceResult>
  /** 2–4 条曲线的曲线网建面（P274 NetworkSrf）；旧 sidecar 由调用方先查能力。 */
  buildNetworkSurface(spec: NativeNetworkSurfaceSpec): Promise<NativeNetworkSurfaceResult>
  /** 两张非有理 B 样条面的边界匹配（P306 MatchSrf）；旧 sidecar 由调用方先查能力。 */
  matchSurface(spec: NativeMatchSurfaceSpec): Promise<NativeMatchSurfaceResult>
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
  /** 该构建是否声明 MeshToNURBS（P262；status 由消费方决定要不要显示入口）。 */
  readonly meshToBrep?: boolean
  /**
   * 该构建是否声明任意 B-Rep 选定边倒圆角（P269 FilletEdge）。
   *
   * 与文档后端无关：即使 `BIO_GEOMETRY_RUNTIME=wasm`，只要原生 sidecar 握手
   * 声明 `filletBrepEdges`，`brepFillet` 命令就可以用原生端点；没有 binary
   * 或旧构建时为 `false`，命令禁用并显示原因。
   */
  readonly brepFillet?: boolean
  /**
   * 该构建是否声明**面级反修剪**（P307 Untrim 面，`untrimBrepFace`）。
   *
   * 同样与文档后端无关：只要原生 sidecar 握手声明 `untrimBrepFace`，
   * `cad3d.surface.untrim-face` 就可以用原生端点；没有 binary / 旧构建时为
   * `false`，命令禁用并显示原因。能力表 `brepUntrim` 由它推导。
   */
  readonly brepUntrim?: boolean
  /** 该构建是否声明边混接 BlendEdge（P305，握手 `blendBrepEdges`）。 */
  readonly brepBlend?: boolean
  /** 该构建是否声明面混接 Surface Blend（P305，握手 `blendBrepSurfaces`）。 */
  readonly surfaceBlend?: boolean
  /**
   * 该构建是否声明曲线网建面（P274 NetworkSrf，`networkSurface`）。
   *
   * 同样与文档后端无关：只要原生 sidecar 握手声明 `networkSurface`，
   * `cad3d.surface.network-srf` 就可以用原生端点；没有 binary / 旧构建时为
   * `false`，命令禁用并显示原因。能力表 `surfaceNetwork` 由它推导。
   */
  readonly surfaceNetwork?: boolean
  /**
   * 该构建是否声明曲面匹配（P306 MatchSrf，`matchSurface`）。
   *
   * 只有两侧都是**非有理 NURBS 控制网面**、且沿边（G1/G2 还要跨边界方向）
   * 规格相同时才能精确匹配；能力不可用时命令禁用并显示原因，不做近似。
   */
  readonly surfaceMatch?: boolean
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

/**
 * B-rep 快照 import 失败（422 `solid-import-failed`）。
 *
 * 与 `/api/solid/brep/restore` 同口径：codec 缺失/不匹配、dataBase64 损坏都
 * 是"快照内容坏了"，不是请求参数语法错（那才是 400 `native-surface-invalid`）。
 */
function brepImportFailure(message: string, field?: string): GeoShapeApiResponse {
  const error: SolidKernelError = {
    code: 'solid-import-failed',
    message,
    ...(field === undefined ? {} : { field }),
  }
  return { status: httpStatusOf(error.code), body: { ok: false, error } }
}

/** 原生 B-rep 编辑的输入快照：文档层存的 `{codec, dataBase64}`。 */
export interface BrepSnapshotInput {
  readonly codec: GeoBrepCodec
  readonly dataBase64: string
}

/**
 * `{codec, dataBase64}` 校验（原生 B-rep 编辑入口共用）。
 *
 * 原生后端写出的也是 OCCT BREP 文本，所以只接受 `occt-brep@1`；geom 后端
 * 的 `geom-brep@1` 到这里必须显式 422，不把别的后端的字节交给原生 sidecar。
 */
function parseBrepSnapshotInput(
  value: Record<string, unknown>,
  label: string,
  maxBytes: number,
): Parsed<BrepSnapshotInput> {
  const codecError = brepCodecError(value['codec'], OCCT_BREP_CODEC)
  if (codecError !== undefined) {
    return {
      ok: false,
      response: brepImportFailure(codecError.message, 'codec'),
    }
  }
  const dataBase64 = value['dataBase64']
  if (typeof dataBase64 !== 'string' || dataBase64 === '') {
    return {
      ok: false,
      response: brepImportFailure(
        `快照数据损坏：dataBase64 必须是非空字符串（${label} 的 B-Rep 字节）`,
        'dataBase64',
      ),
    }
  }
  if (dataBase64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(dataBase64)) {
    return {
      ok: false,
      response: brepImportFailure('快照数据损坏：dataBase64 不是合法 base64', 'dataBase64'),
    }
  }
  const decodedLength = Buffer.from(dataBase64, 'base64').length
  if (decodedLength === 0) {
    return {
      ok: false,
      response: brepImportFailure('快照数据损坏：dataBase64 解码后为空字节', 'dataBase64'),
    }
  }
  if (decodedLength > maxBytes) {
    return {
      ok: false,
      response: brepImportFailure(
        `快照数据损坏/超限：B-Rep 字节 ${String(decodedLength)} B 超过${label}上限 ${String(maxBytes)} B`,
        'dataBase64',
      ),
    }
  }
  return { ok: true, value: { codec: OCCT_BREP_CODEC, dataBase64 } }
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

/**
 * MeshToNURBS 请求：flat positions/indices + 可选合并/容差/弦高。
 *
 * 这里只做形状校验（数值有限、下标整数且在范围内、长度是 3 的倍数）；三角数
 * 上限与退化三角形由 sidecar 判（同一套错误码），HTTP 层不抄第二份阈值。
 */
export function parseMeshBrepRequest(value: unknown): Parsed<NativeMeshBrepSpec> {
  if (!isRecord(value)) return { ok: false, response: badRequest('请求体必须是 JSON 对象', 'body') }
  const positionsRaw = value['positions']
  const indicesRaw = value['indices']
  if (!Array.isArray(positionsRaw) || positionsRaw.length < 9 || positionsRaw.length % 3 !== 0) {
    return {
      ok: false,
      response: badRequest(
        'positions 必须是长度 >= 9 且为 3 的倍数的数组（flat xyz）',
        'positions',
      ),
    }
  }
  const positions: number[] = []
  for (let index = 0; index < positionsRaw.length; index += 1) {
    const entry = positionsRaw[index]
    if (typeof entry !== 'number' || !Number.isFinite(entry)) {
      return {
        ok: false,
        response: badRequest(`positions[${String(index)}] 必须是有限数值`, `positions[${String(index)}]`),
      }
    }
    positions.push(entry)
  }
  if (!Array.isArray(indicesRaw) || indicesRaw.length < 3 || indicesRaw.length % 3 !== 0) {
    return {
      ok: false,
      response: badRequest(
        'indices 必须是长度 >= 3 且为 3 的倍数的数组（flat 三角下标）',
        'indices',
      ),
    }
  }
  const vertexCount = positions.length / 3
  const indices: number[] = []
  for (let index = 0; index < indicesRaw.length; index += 1) {
    const entry = indicesRaw[index]
    if (typeof entry !== 'number' || !Number.isInteger(entry) || entry < 0) {
      return {
        ok: false,
        response: badRequest(`indices[${String(index)}] 必须是 >= 0 的整数`, `indices[${String(index)}]`),
      }
    }
    if (entry >= vertexCount) {
      return {
        ok: false,
        response: badRequest(
          `indices[${String(index)}]=${String(entry)} 越界（顶点数 ${String(vertexCount)}）`,
          `indices[${String(index)}]`,
        ),
      }
    }
    indices.push(entry)
  }
  const request: {
    positions: number[]
    indices: number[]
    mergeCoplanar?: boolean
    tolerance?: number
    deflection?: number
  } = { positions, indices }
  if (value['mergeCoplanar'] !== undefined) {
    if (typeof value['mergeCoplanar'] !== 'boolean') {
      return {
        ok: false,
        response: badRequest('mergeCoplanar 必须是布尔值', 'mergeCoplanar'),
      }
    }
    request.mergeCoplanar = value['mergeCoplanar']
  }
  for (const field of ['tolerance', 'deflection'] as const) {
    const raw = value[field]
    if (raw === undefined || raw === null) continue
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
      return {
        ok: false,
        response: badRequest(`${field} 必须是正有限数（米）`, field),
      }
    }
    if (field === 'tolerance' && raw > 1) {
      return { ok: false, response: badRequest('tolerance 过大（> 1 m），请检查单位', 'tolerance') }
    }
    request[field] = raw
  }
  return { ok: true, value: request }
}

/** 多面 B-Rep 结果 → HTTP JSON：字节回到 base64，折线摊平成数组。 */
export function meshBrepToJson(result: NativeMeshBrepResult): Record<string, unknown> {
  return {
    shapeId: result.shapeId,
    brep: {
      codec: result.codec,
      dataBase64: Buffer.from(result.bytes).toString('base64'),
    },
    byteLength: result.byteLength,
    inputTriangleCount: result.inputTriangleCount,
    mergeCoplanar: result.mergeCoplanar,
    faceCount: result.faceCount,
    edgeCount: result.edgeCount,
    vertexCount: result.vertexCount,
    solid: result.solid,
    closed: result.closed,
    freeEdgeCount: result.freeEdgeCount,
    nonManifoldEdgeCount: result.nonManifoldEdgeCount,
    valid: result.valid,
    windingNormalized: result.windingNormalized,
    area: result.area,
    ...(result.volume === undefined ? {} : { volume: result.volume }),
    bounds: result.bounds,
    mesh: meshToJson(result.mesh),
    topology: {
      solid: result.topology.solid,
      faceAreas: result.topology.faceAreas,
      edges: result.topology.edges.map((edge) => ({
        points: Array.from(edge.points),
        faceIndices: Array.from(edge.faceIndices),
      })),
    },
  }
}

/**
 * 边圆角请求（P269）：BRep 字节 + 半径 + 边号/全选。
 *
 * 只做 HTTP 形状校验（base64、半径范围、边索引/几何选择器/全选三者恰好
 * 一个）；几何可行性（边是否恰好 2 相邻面、半径是否过大）由 sidecar 的
 * OCCT 判定并把可操作原文透出。
 */
export interface ParsedBrepFilletRequest {
  readonly snapshot: BrepSnapshotInput
  readonly radius: number
  readonly edgeIndices?: readonly number[]
  /** 几何边选择器：`{points: Vec3[], tolerance?}`（跨内核稳定）。 */
  readonly edgeSelectors?: readonly {
    readonly points: readonly Vec3[]
    readonly tolerance?: number
  }[]
  readonly selectAll?: boolean
  readonly deflection?: number
}

/** 与 sidecar `kMaxBrepEditBytes` 同值：16 MiB 解码后上限。 */
const NATIVE_BREP_EDIT_MAX_BYTES = 16 * 1024 * 1024

export function parseBrepFilletRequest(value: unknown): Parsed<ParsedBrepFilletRequest> {
  if (!isRecord(value)) return { ok: false, response: badRequest('请求体必须是 JSON 对象', 'body') }
  const snapshot = parseBrepSnapshotInput(value, '边圆角', NATIVE_BREP_EDIT_MAX_BYTES)
  if (!snapshot.ok) return snapshot
  const radius = value['radius']
  if (typeof radius !== 'number' || !Number.isFinite(radius) || radius <= 0) {
    return { ok: false, response: badRequest('radius 必须是正有限数（米）', 'radius') }
  }
  if (radius > 1.0e3) {
    return { ok: false, response: badRequest('radius 过大（> 1000 m），请检查单位', 'radius') }
  }

  let selectAll: boolean | undefined
  if (value['selectAll'] !== undefined && value['selectAll'] !== null) {
    if (typeof value['selectAll'] !== 'boolean') {
      return { ok: false, response: badRequest('selectAll 必须是布尔值', 'selectAll') }
    }
    selectAll = value['selectAll']
  }
  let edgeIndices: number[] | undefined
  if (value['edgeIndices'] !== undefined && value['edgeIndices'] !== null) {
    const raw = value['edgeIndices']
    if (!Array.isArray(raw) || raw.length === 0) {
      return {
        ok: false,
        response: badRequest('edgeIndices 必须是非空的 0 基边号数组', 'edgeIndices'),
      }
    }
    const seen = new Set<number>()
    edgeIndices = []
    for (let index = 0; index < raw.length; index += 1) {
      const entry = raw[index]
      if (typeof entry !== 'number' || !Number.isInteger(entry) || entry < 0) {
        return {
          ok: false,
          response: badRequest(
            `edgeIndices[${String(index)}] 必须是 >= 0 的整数`,
            `edgeIndices[${String(index)}]`,
          ),
        }
      }
      if (seen.has(entry)) {
        return {
          ok: false,
          response: badRequest(
            `edgeIndices[${String(index)}]=${String(entry)} 重复；同一条边只能选一次`,
            `edgeIndices[${String(index)}]`,
          ),
        }
      }
      seen.add(entry)
      edgeIndices.push(entry)
    }
  }
  let edgeSelectors: { points: Vec3[]; tolerance?: number }[] | undefined
  if (value['edgeSelectors'] !== undefined && value['edgeSelectors'] !== null) {
    const raw = value['edgeSelectors']
    if (!Array.isArray(raw) || raw.length === 0) {
      return {
        ok: false,
        response: badRequest('edgeSelectors 必须是非空数组', 'edgeSelectors'),
      }
    }
    edgeSelectors = []
    for (let index = 0; index < raw.length; index += 1) {
      const selector = raw[index]
      if (!isRecord(selector) || !Array.isArray(selector['points']) || selector['points'].length < 2) {
        return {
          ok: false,
          response: badRequest(
            `edgeSelectors[${String(index)}].points 至少需要 2 个 Vec3`,
            `edgeSelectors[${String(index)}].points`,
          ),
        }
      }
      const points: Vec3[] = []
      for (let pointIndex = 0; pointIndex < selector['points'].length; pointIndex += 1) {
        const point = selector['points'][pointIndex]
        if (
          !Array.isArray(point) ||
          point.length !== 3 ||
          !point.every((entry: number) => typeof entry === 'number' && Number.isFinite(entry))
        ) {
          return {
            ok: false,
            response: badRequest(
              `edgeSelectors[${String(index)}].points[${String(pointIndex)}] 必须是 3 个有限数`,
              `edgeSelectors[${String(index)}].points[${String(pointIndex)}]`,
            ),
          }
        }
        points.push([point[0] ?? 0, point[1] ?? 0, point[2] ?? 0])
      }
      const tolerance = selector['tolerance']
      if (tolerance !== undefined && tolerance !== null) {
        if (
          typeof tolerance !== 'number' ||
          !Number.isFinite(tolerance) ||
          tolerance <= 0 ||
          tolerance > 1
        ) {
          return {
            ok: false,
            response: badRequest(
              `edgeSelectors[${String(index)}].tolerance 必须在 (0, 1] 米内`,
              `edgeSelectors[${String(index)}].tolerance`,
            ),
          }
        }
        edgeSelectors.push({ points, tolerance })
      } else {
        edgeSelectors.push({ points })
      }
    }
  }
  const modes =
    (edgeIndices === undefined ? 0 : 1) +
    (edgeSelectors === undefined ? 0 : 1) +
    (selectAll === true ? 1 : 0)
  if (modes !== 1) {
    return {
      ok: false,
      response: badRequest(
        'edgeIndices（非空）、edgeSelectors（非空）与 selectAll=true 必须恰好给一个',
        edgeIndices !== undefined ? 'edgeSelectors' : 'edgeIndices',
      ),
    }
  }

  let deflection: number | undefined
  if (value['deflection'] !== undefined && value['deflection'] !== null) {
    const raw = value['deflection']
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
      return { ok: false, response: badRequest('deflection 必须是正有限数（米）', 'deflection') }
    }
    deflection = raw
  }

  return {
    ok: true,
    value: {
      snapshot: snapshot.value,
      radius,
      ...(edgeIndices === undefined ? {} : { edgeIndices }),
      ...(edgeSelectors === undefined ? {} : { edgeSelectors }),
      ...(selectAll === undefined ? {} : { selectAll }),
      ...(deflection === undefined ? {} : { deflection }),
    },
  }
}

/** 边混接请求（P305）：BRep 字节 + 边选择 + 连续性 + 常量/两端/变半径。 */
export interface ParsedBrepBlendEdgeRequest {
  readonly snapshot: BrepSnapshotInput
  readonly continuity: 'G1' | 'G2'
  readonly radius?: number
  readonly radiusLaw?:
    | { readonly type: 'two-radii'; readonly startRadius: number; readonly endRadius: number }
    | {
        readonly type: 'variable'
        readonly points: readonly { readonly t: number; readonly radius: number }[]
      }
  readonly edgeIndices?: readonly number[]
  readonly edgeSelectors?: readonly {
    readonly points: readonly Vec3[]
    readonly tolerance?: number
  }[]
  readonly selectAll?: boolean
  readonly angularTolerance?: number
  readonly deflection?: number
}

/** 面混接请求（P305）：BRep 字节 + 恰好 2 条开放边界边 + G0/G1 + 输出面/壳。 */
export interface ParsedBrepBlendSurfaceRequest {
  readonly snapshot: BrepSnapshotInput
  readonly continuity: 'G0' | 'G1'
  readonly output: 'face' | 'shell'
  readonly edgeIndices?: readonly number[]
  readonly edgeSelectors?: readonly {
    readonly points: readonly Vec3[]
    readonly tolerance?: number
  }[]
  readonly tolerance?: number
  readonly deflection?: number
}

/** 解析合法的 base64 BRep 字节（与 FilletEdge 同口径：16 MiB 上限）。 */
function parseBrepBytesBase64(
  value: Record<string, unknown>,
  label: string,
): Parsed<BrepSnapshotInput> {
  return parseBrepSnapshotInput(value, label, NATIVE_BREP_EDIT_MAX_BYTES)
}

/** 解析边选择（edgeIndices / edgeSelectors / selectAll 恰好一个）。 */
function parseBrepEdgeSelection(
  value: Record<string, unknown>,
  allowSelectAll: boolean,
): Parsed<{
  edgeIndices?: readonly number[]
  edgeSelectors?: readonly { points: readonly Vec3[]; tolerance?: number }[]
  selectAll?: boolean
}> {
  let selectAll: boolean | undefined
  if (value['selectAll'] !== undefined && value['selectAll'] !== null) {
    if (typeof value['selectAll'] !== 'boolean') {
      return { ok: false, response: badRequest('selectAll 必须是布尔值', 'selectAll') }
    }
    selectAll = value['selectAll']
  }
  let edgeIndices: number[] | undefined
  if (value['edgeIndices'] !== undefined && value['edgeIndices'] !== null) {
    const raw = value['edgeIndices']
    if (!Array.isArray(raw) || raw.length === 0) {
      return {
        ok: false,
        response: badRequest('edgeIndices 必须是非空的 0 基边号数组', 'edgeIndices'),
      }
    }
    const seen = new Set<number>()
    edgeIndices = []
    for (let index = 0; index < raw.length; index += 1) {
      const entry = raw[index]
      if (typeof entry !== 'number' || !Number.isInteger(entry) || entry < 0) {
        return {
          ok: false,
          response: badRequest(
            `edgeIndices[${String(index)}] 必须是 >= 0 的整数`,
            `edgeIndices[${String(index)}]`,
          ),
        }
      }
      if (seen.has(entry)) {
        return {
          ok: false,
          response: badRequest(
            `edgeIndices[${String(index)}]=${String(entry)} 重复；同一条边只能选一次`,
            `edgeIndices[${String(index)}]`,
          ),
        }
      }
      seen.add(entry)
      edgeIndices.push(entry)
    }
  }
  let edgeSelectors: { points: Vec3[]; tolerance?: number }[] | undefined
  if (value['edgeSelectors'] !== undefined && value['edgeSelectors'] !== null) {
    const raw = value['edgeSelectors']
    if (!Array.isArray(raw) || raw.length === 0) {
      return {
        ok: false,
        response: badRequest('edgeSelectors 必须是非空数组', 'edgeSelectors'),
      }
    }
    edgeSelectors = []
    for (let index = 0; index < raw.length; index += 1) {
      const selector = raw[index]
      if (!isRecord(selector) || !Array.isArray(selector['points']) || selector['points'].length < 2) {
        return {
          ok: false,
          response: badRequest(
            `edgeSelectors[${String(index)}].points 至少需要 2 个 Vec3`,
            `edgeSelectors[${String(index)}].points`,
          ),
        }
      }
      const points: Vec3[] = []
      for (let pointIndex = 0; pointIndex < selector['points'].length; pointIndex += 1) {
        const point = readFiniteVec3(selector['points'][pointIndex])
        if (point === null) {
          return {
            ok: false,
            response: badRequest(
              `edgeSelectors[${String(index)}].points[${String(pointIndex)}] 必须是 3 个有限数`,
              `edgeSelectors[${String(index)}].points[${String(pointIndex)}]`,
            ),
          }
        }
        points.push(point)
      }
      const tolerance = selector['tolerance']
      if (tolerance !== undefined && tolerance !== null) {
        if (
          typeof tolerance !== 'number' ||
          !Number.isFinite(tolerance) ||
          tolerance <= 0 ||
          tolerance > 1
        ) {
          return {
            ok: false,
            response: badRequest(
              `edgeSelectors[${String(index)}].tolerance 必须在 (0, 1] 米内`,
              `edgeSelectors[${String(index)}].tolerance`,
            ),
          }
        }
        edgeSelectors.push({ points, tolerance })
      } else {
        edgeSelectors.push({ points })
      }
    }
  }
  const modes =
    (edgeIndices === undefined ? 0 : 1) +
    (edgeSelectors === undefined ? 0 : 1) +
    (selectAll === true ? 1 : 0)
  if (modes !== 1) {
    return {
      ok: false,
      response: badRequest(
        allowSelectAll
          ? 'edgeIndices（非空）、edgeSelectors（非空）与 selectAll=true 必须恰好给一个'
          : 'edgeIndices（非空）或 edgeSelectors（非空）必须恰好给一个（面混接不接受 selectAll）',
        edgeIndices !== undefined ? 'edgeSelectors' : 'edgeIndices',
      ),
    }
  }
  return {
    ok: true,
    value: {
      ...(edgeIndices === undefined ? {} : { edgeIndices }),
      ...(edgeSelectors === undefined ? {} : { edgeSelectors }),
      ...(selectAll === undefined ? {} : { selectAll }),
    },
  }
}

/**
 * 边混接请求（P305）：HTTP 层只判形状；闭合边两端半径/G2 可行性由 sidecar
 * 的 OCCT 判定并把原文透出。
 */
export function parseBrepBlendEdgeRequest(
  value: unknown,
): Parsed<ParsedBrepBlendEdgeRequest> {
  if (!isRecord(value)) return { ok: false, response: badRequest('请求体必须是 JSON 对象', 'body') }
  const bytes = parseBrepBytesBase64(value, '边混接')
  if (!bytes.ok) return bytes
  const continuity = value['continuity'] ?? 'G1'
  if (continuity !== 'G1' && continuity !== 'G2') {
    return {
      ok: false,
      response: badRequest('continuity 只支持 G1 / G2（G2 指 fillet 曲面内部 C2）', 'continuity'),
    }
  }
  const hasRadius = value['radius'] !== undefined && value['radius'] !== null
  const hasLaw = value['radiusLaw'] !== undefined && value['radiusLaw'] !== null
  if (hasRadius === hasLaw) {
    return {
      ok: false,
      response: badRequest('radius（常量）与 radiusLaw（两端不同/变半径）必须恰好给一个', 'radius'),
    }
  }
  let radius: number | undefined
  let radiusLaw: ParsedBrepBlendEdgeRequest['radiusLaw']
  if (hasRadius) {
    const raw = value['radius']
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
      return { ok: false, response: badRequest('radius 必须是正有限数（米）', 'radius') }
    }
    if (raw > 1.0e3) {
      return { ok: false, response: badRequest('radius 过大（> 1000 m），请检查单位', 'radius') }
    }
    radius = raw
  } else {
    const law = value['radiusLaw']
    if (!isRecord(law)) {
      return { ok: false, response: badRequest('radiusLaw 必须是对象', 'radiusLaw') }
    }
    const type = law['type']
    if (type === 'two-radii') {
      const startRadius = law['startRadius']
      const endRadius = law['endRadius']
      if (
        typeof startRadius !== 'number' ||
        !Number.isFinite(startRadius) ||
        startRadius <= 0 ||
        startRadius > 1.0e3
      ) {
        return {
          ok: false,
          response: badRequest(
            'radiusLaw.startRadius 必须是 (0, 1000] 米内的正有限数',
            'radiusLaw.startRadius',
          ),
        }
      }
      if (
        typeof endRadius !== 'number' ||
        !Number.isFinite(endRadius) ||
        endRadius <= 0 ||
        endRadius > 1.0e3
      ) {
        return {
          ok: false,
          response: badRequest(
            'radiusLaw.endRadius 必须是 (0, 1000] 米内的正有限数',
            'radiusLaw.endRadius',
          ),
        }
      }
      radiusLaw = { type: 'two-radii', startRadius, endRadius }
    } else if (type === 'variable') {
      const rawPoints = law['points']
      if (!Array.isArray(rawPoints) || rawPoints.length < 2) {
        return {
          ok: false,
          response: badRequest('radiusLaw.points 至少需要 2 个 {t, radius}', 'radiusLaw.points'),
        }
      }
      if (rawPoints.length > 64) {
        return {
          ok: false,
          response: badRequest('radiusLaw.points 最多 64 个控制点', 'radiusLaw.points'),
        }
      }
      const points: { t: number; radius: number }[] = []
      for (let index = 0; index < rawPoints.length; index += 1) {
        const point = rawPoints[index]
        if (!isRecord(point)) {
          return {
            ok: false,
            response: badRequest(
              `radiusLaw.points[${String(index)}] 必须是 {t, radius}`,
              `radiusLaw.points[${String(index)}]`,
            ),
          }
        }
        const t = point['t']
        const r = point['radius']
        if (
          typeof t !== 'number' ||
          !Number.isFinite(t) ||
          t < 0 ||
          t > 1 ||
          typeof r !== 'number' ||
          !Number.isFinite(r) ||
          r <= 0
        ) {
          return {
            ok: false,
            response: badRequest(
              `radiusLaw.points[${String(index)}] 的 t 必须在 [0,1]、radius 必须 > 0`,
              `radiusLaw.points[${String(index)}]`,
            ),
          }
        }
        points.push({ t, radius: r })
      }
      radiusLaw = { type: 'variable', points }
    } else {
      return {
        ok: false,
        response: badRequest('radiusLaw.type 只支持 two-radii / variable', 'radiusLaw.type'),
      }
    }
  }
  const selection = parseBrepEdgeSelection(value, true)
  if (!selection.ok) return selection
  let angularTolerance: number | undefined
  if (value['angularTolerance'] !== undefined && value['angularTolerance'] !== null) {
    const raw = value['angularTolerance']
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0 || raw > 1) {
      return {
        ok: false,
        response: badRequest('angularTolerance 必须在 (0, 1] rad 内', 'angularTolerance'),
      }
    }
    angularTolerance = raw
  }
  let deflection: number | undefined
  if (value['deflection'] !== undefined && value['deflection'] !== null) {
    const raw = value['deflection']
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
      return { ok: false, response: badRequest('deflection 必须是正有限数（米）', 'deflection') }
    }
    deflection = raw
  }
  return {
    ok: true,
    value: {
      snapshot: bytes.value,
      continuity,
      ...(radius === undefined ? {} : { radius }),
      ...(radiusLaw === undefined ? {} : { radiusLaw }),
      ...selection.value,
      ...(angularTolerance === undefined ? {} : { angularTolerance }),
      ...(deflection === undefined ? {} : { deflection }),
    },
  }
}

/** 面混接请求（P305）：G0/G1 + 恰好 2 条开放边界边；G2 明确拒绝。 */
export function parseBrepBlendSurfaceRequest(
  value: unknown,
): Parsed<ParsedBrepBlendSurfaceRequest> {
  if (!isRecord(value)) return { ok: false, response: badRequest('请求体必须是 JSON 对象', 'body') }
  const bytes = parseBrepBytesBase64(value, '面混接')
  if (!bytes.ok) return bytes
  const continuity = value['continuity'] ?? 'G0'
  if (continuity !== 'G0' && continuity !== 'G1') {
    return {
      ok: false,
      response: badRequest(
        'continuity 只支持 G0 / G1；G2 面混接明确不支持（没有验证过曲率误差）',
        'continuity',
      ),
    }
  }
  const output = value['output'] ?? 'shell'
  if (output !== 'face' && output !== 'shell') {
    return {
      ok: false,
      response: badRequest('output 只支持 "face" 或 "shell"', 'output'),
    }
  }
  const selection = parseBrepEdgeSelection(value, false)
  if (!selection.ok) return selection
  if (selection.value.edgeIndices !== undefined && selection.value.edgeIndices.length !== 2) {
    return {
      ok: false,
      response: badRequest(
        `面混接需要恰好 2 条边界边（收到 ${String(selection.value.edgeIndices.length)} 条）`,
        'edgeIndices',
      ),
    }
  }
  if (selection.value.edgeSelectors !== undefined && selection.value.edgeSelectors.length !== 2) {
    return {
      ok: false,
      response: badRequest(
        `面混接需要恰好 2 个边选择器（收到 ${String(selection.value.edgeSelectors.length)} 个）`,
        'edgeSelectors',
      ),
    }
  }
  let tolerance: number | undefined
  if (value['tolerance'] !== undefined && value['tolerance'] !== null) {
    const raw = value['tolerance']
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0 || raw > 1) {
      return {
        ok: false,
        response: badRequest('tolerance 必须在 (0, 1] 米内', 'tolerance'),
      }
    }
    tolerance = raw
  }
  let deflection: number | undefined
  if (value['deflection'] !== undefined && value['deflection'] !== null) {
    const raw = value['deflection']
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
      return { ok: false, response: badRequest('deflection 必须是正有限数（米）', 'deflection') }
    }
    deflection = raw
  }
  return {
    ok: true,
    value: {
      snapshot: bytes.value,
      continuity,
      output,
      ...selection.value,
      ...(tolerance === undefined ? {} : { tolerance }),
      ...(deflection === undefined ? {} : { deflection }),
    },
  }
}

/**
 * 面级反修剪请求（P307）：BRep 字节 + 0 基面号 + 可选缝合容差/弦高。
 *
 * 只做 HTTP 形状校验；"这张面是不是 B 样条面/是否已经未修剪/结果是否有效"
 * 是几何事实，由 sidecar 的 OCCT 判定并把可操作原文透出（422）。
 */
export interface ParsedBrepUntrimRequest {
  readonly snapshot: BrepSnapshotInput
  readonly faceId: number
  readonly tolerance?: number
  readonly deflection?: number
}

export function parseBrepUntrimRequest(value: unknown): Parsed<ParsedBrepUntrimRequest> {
  if (!isRecord(value)) return { ok: false, response: badRequest('请求体必须是 JSON 对象', 'body') }
  const snapshot = parseBrepSnapshotInput(value, '面级反修剪', NATIVE_BREP_EDIT_MAX_BYTES)
  if (!snapshot.ok) return snapshot
  const faceId = value['faceId']
  if (typeof faceId !== 'number' || !Number.isInteger(faceId) || faceId < 0) {
    return {
      ok: false,
      response: badRequest('faceId 必须是 >= 0 的整数（0 基面号）', 'faceId'),
    }
  }
  let tolerance: number | undefined
  if (value['tolerance'] !== undefined && value['tolerance'] !== null) {
    const raw = value['tolerance']
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0 || raw > 1) {
      return {
        ok: false,
        response: badRequest('tolerance 必须在 (0, 1] 米内（缝合容差）', 'tolerance'),
      }
    }
    tolerance = raw
  }
  let deflection: number | undefined
  if (value['deflection'] !== undefined && value['deflection'] !== null) {
    const raw = value['deflection']
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
      return { ok: false, response: badRequest('deflection 必须是正有限数（米）', 'deflection') }
    }
    deflection = raw
  }
  return {
    ok: true,
    value: {
      snapshot: snapshot.value,
      faceId,
      ...(tolerance === undefined ? {} : { tolerance }),
      ...(deflection === undefined ? {} : { deflection }),
    },
  }
}

/** 曲线网建面请求（P274）：2–4 条折线 + 可选 U 分组/容差/弦高。
 *
 * 只做 HTTP 层形状校验；"端点接不接、是否单闭环、面是否有效"是几何事实，
 * 由 sidecar 的 OCCT 判定并返回 422 —— 这里不复制闭环算法，避免两套判断漂移。
 */
export function parseNetworkSurfaceRequest(
  value: unknown,
): Parsed<NativeNetworkSurfaceSpec> {
  if (!isRecord(value)) return { ok: false, response: badRequest('请求体必须是 JSON 对象', 'body') }
  const rawCurves = value['curves']
  if (!Array.isArray(rawCurves)) {
    return { ok: false, response: badRequest('curves 必须是 2–4 条折线的数组', 'curves') }
  }
  if (rawCurves.length < 2 || rawCurves.length > 4) {
    return {
      ok: false,
      response: badRequest(`curves 必须是 2–4 条曲线（收到 ${rawCurves.length} 条）`, 'curves'),
    }
  }
  const curves: Vec3[][] = []
  for (let index = 0; index < rawCurves.length; index += 1) {
    const rawCurve = rawCurves[index]
    if (!Array.isArray(rawCurve) || rawCurve.length < 2) {
      return {
        ok: false,
        response: badRequest(
          `curves[${String(index)}] 至少需要 2 个点`,
          `curves[${String(index)}]`,
        ),
      }
    }
    if (rawCurve.length > NATIVE_SIDECAR_MAX_NETWORK_CURVE_POINTS) {
      return {
        ok: false,
        response: badRequest(
          `curves[${String(index)}] 有 ${String(rawCurve.length)} 个点，超过单条曲线上限 ` +
            `${String(NATIVE_SIDECAR_MAX_NETWORK_CURVE_POINTS)}`,
          `curves[${String(index)}]`,
        ),
      }
    }
    const points: Vec3[] = []
    for (let pointIndex = 0; pointIndex < rawCurve.length; pointIndex += 1) {
      const point = readFiniteVec3(rawCurve[pointIndex])
      if (point === null) {
        return {
          ok: false,
          response: badRequest(
            `curves[${String(index)}][${String(pointIndex)}] 必须是 3 个有限数值 [x, y, z]`,
            `curves[${String(index)}][${String(pointIndex)}]`,
          ),
        }
      }
      points.push(point)
    }
    curves.push(points)
  }

  const spec: {
    curves: Vec3[][]
    uCount?: number
    tolerance?: number
    deflection?: number
  } = { curves }

  const uCountRaw = value['uCount']
  if (uCountRaw !== undefined && uCountRaw !== null) {
    if (typeof uCountRaw !== 'number' || !Number.isInteger(uCountRaw)) {
      return { ok: false, response: badRequest('uCount 必须是整数（U 方向曲线数）', 'uCount') }
    }
    const min = rawCurves.length === 2 ? 2 : 1
    const max = rawCurves.length === 2 ? 2 : rawCurves.length - 1
    if (uCountRaw < min || uCountRaw > max) {
      return {
        ok: false,
        response: badRequest(
          `uCount 对 ${String(rawCurves.length)} 条曲线必须是 ${String(min)}..${String(max)}` +
            '（4 条时给 2 表示 2×2 曲线网）',
          'uCount',
        ),
      }
    }
    spec.uCount = uCountRaw
  }

  for (const field of ['tolerance', 'deflection'] as const) {
    const raw = value[field]
    if (raw === undefined || raw === null) continue
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
      return {
        ok: false,
        response: badRequest(`${field} 必须是正有限数（米）`, field),
      }
    }
    if (field === 'tolerance' && raw > 1) {
      return { ok: false, response: badRequest('tolerance 过大（> 1 m），请检查单位', 'tolerance') }
    }
    spec[field] = raw
  }
  return { ok: true, value: spec }
}

/**
 * 曲面匹配请求（P306 MatchSrf）：两侧控制网 + 边界侧 + 连续级别。
 *
 * 只做 HTTP 层形状校验；"两侧规格是否相同、能不能精确匹配"是几何事实，由
 * sidecar 用 OCCT 判定并返回 422 —— 这里不复制规格判断，避免两处漂移。
 * 明确拒绝 `weights`：精确匹配要求非有理控制网（有理权值会改变极点与边界
 * 控制点的对应关系）。
 */
export function parseMatchSurfaceRequest(value: unknown): Parsed<NativeMatchSurfaceSpec> {
  if (!isRecord(value)) return { ok: false, response: badRequest('请求体必须是 JSON 对象', 'body') }
  const parseNet = (
    raw: unknown,
    label: 'source' | 'target',
  ): { poles: Vec3[][]; degreeU: number; degreeV: number } | GeoShapeApiResponse => {
    if (!isRecord(raw)) {
      return badRequest(`${label} 必须是 {poles, degreeU, degreeV} 控制网对象`, label)
    }
    if (raw['weights'] !== undefined && raw['weights'] !== null) {
      return badRequest(
        `${label}.weights 不支持：精确匹配只接受非有理 B 样条控制网（有理权值无法精确复制边界）`,
        `${label}.weights`,
      )
    }
    const rawPoles = raw['poles']
    if (!Array.isArray(rawPoles) || rawPoles.length < 2) {
      return badRequest(`${label}.poles 必须是至少 2 行的二维 Vec3 数组`, `${label}.poles`)
    }
    const rows = rawPoles.length
    if (rows > 64) {
      return badRequest(`${label}.poles 行数 ${String(rows)} 超过 64`, `${label}.poles`)
    }
    const poles: Vec3[][] = []
    let columns = -1
    for (let u = 0; u < rows; u += 1) {
      const row = rawPoles[u]
      if (!Array.isArray(row) || row.length < 2) {
        return badRequest(
          `${label}.poles[${String(u)}] 必须是至少 2 列的 Vec3 数组`,
          `${label}.poles[${String(u)}]`,
        )
      }
      if (row.length > 64) {
        return badRequest(
          `${label}.poles[${String(u)}] 列数 ${String(row.length)} 超过 64`,
          `${label}.poles[${String(u)}]`,
        )
      }
      if (columns === -1) columns = row.length
      else if (row.length !== columns) {
        return badRequest(
          `${label}.poles 不是矩形网格（第 ${String(u)} 行 ${String(row.length)} 列，期望 ${String(columns)} 列）`,
          `${label}.poles`,
        )
      }
      const parsedRow: Vec3[] = []
      for (let v = 0; v < row.length; v += 1) {
        const point = readFiniteVec3(row[v])
        if (point === null) {
          return badRequest(
            `${label}.poles[${String(u)}][${String(v)}] 必须是 3 个有限数值 [x, y, z]`,
            `${label}.poles[${String(u)}][${String(v)}]`,
          )
        }
        parsedRow.push(point)
      }
      poles.push(parsedRow)
    }
    const degreeU = raw['degreeU']
    const degreeV = raw['degreeV']
    if (
      typeof degreeU !== 'number' ||
      !Number.isInteger(degreeU) ||
      degreeU < 1 ||
      degreeU > 25 ||
      rows < degreeU + 1
    ) {
      return badRequest(
        `${label}.degreeU 必须是 1..25 的整数且小于极点行数（收到 ${String(degreeU)}）`,
        `${label}.degreeU`,
      )
    }
    if (
      typeof degreeV !== 'number' ||
      !Number.isInteger(degreeV) ||
      degreeV < 1 ||
      degreeV > 25 ||
      columns < degreeV + 1
    ) {
      return badRequest(
        `${label}.degreeV 必须是 1..25 的整数且小于极点列数（收到 ${String(degreeV)}）`,
        `${label}.degreeV`,
      )
    }
    return { poles, degreeU, degreeV }
  }
  const source = parseNet(value['source'], 'source')
  if ('status' in source) return { ok: false, response: source }
  const target = parseNet(value['target'], 'target')
  if ('status' in target) return { ok: false, response: target }

  const sideOf = (
    raw: unknown,
    field: 'sourceSide' | 'targetSide',
  ): 'u0' | 'u1' | 'v0' | 'v1' | GeoShapeApiResponse => {
    if (raw !== 'u0' && raw !== 'u1' && raw !== 'v0' && raw !== 'v1') {
      return badRequest(`${field} 必须是 u0/u1/v0/v1（自然边界等参曲线）`, field)
    }
    return raw
  }
  const sourceSide = sideOf(value['sourceSide'], 'sourceSide')
  if (typeof sourceSide !== 'string') return { ok: false, response: sourceSide }
  const targetSide = sideOf(value['targetSide'], 'targetSide')
  if (typeof targetSide !== 'string') return { ok: false, response: targetSide }

  const continuity = value['continuity']
  if (continuity !== 'G0' && continuity !== 'G1' && continuity !== 'G2') {
    return {
      ok: false,
      response: badRequest(
        'continuity 必须是 G0/G1/G2（G2 只在两侧跨边界规格相同时可精确匹配）',
        'continuity',
      ),
    }
  }

  const spec: {
    source: { poles: Vec3[][]; degreeU: number; degreeV: number }
    target: { poles: Vec3[][]; degreeU: number; degreeV: number }
    sourceSide: 'u0' | 'u1' | 'v0' | 'v1'
    targetSide: 'u0' | 'u1' | 'v0' | 'v1'
    continuity: 'G0' | 'G1' | 'G2'
    samples?: number
    deflection?: number
  } = { source, target, sourceSide, targetSide, continuity }

  const samples = value['samples']
  if (samples !== undefined && samples !== null) {
    if (typeof samples !== 'number' || !Number.isInteger(samples) || samples < 5 || samples > 201) {
      return {
        ok: false,
        response: badRequest('samples 必须是 5..201 的整数（匹配边实测采样数）', 'samples'),
      }
    }
    spec.samples = samples
  }
  const deflection = value['deflection']
  if (deflection !== undefined && deflection !== null) {
    if (typeof deflection !== 'number' || !Number.isFinite(deflection) || deflection <= 0) {
      return { ok: false, response: badRequest('deflection 必须是正有限数（米）', 'deflection') }
    }
    spec.deflection = deflection
  }
  return { ok: true, value: spec }
}

/**
 * 曲面匹配结果 → 客户端可消费的快照（P306）。
 *
 * 与曲线网快照同口径（BRep base64 + 网格 + 拓扑），额外带**匹配后的极点**、
 * 方向映射与实测偏差：客户端用极点做一条 update 写回文档，偏差用于如实通知
 * "匹配到了什么程度"，不靠假设。
 */
export function matchSurfaceSnapshotJson(
  result: NativeMatchSurfaceResult,
): Record<string, unknown> {
  const encoded = encodeMesh(result.mesh.positions, result.mesh.indices, result.mesh.normals)
  return {
    shapeId: result.shapeId,
    brep: {
      codec: result.codec,
      dataBase64: Buffer.from(result.bytes).toString('base64'),
    },
    byteLength: result.byteLength,
    topology: {
      solid: false,
      faces: result.topology.faceAreas.map((area, index) => ({
        area,
        triangleCount: result.topology.faceTriangleCounts[index] ?? 0,
      })),
      edges: result.topology.edges.map((edge) => ({
        points: vec3Array(edge.points),
        faceIndices: Array.from(edge.faceIndices),
      })),
    },
    mesh: encoded,
    area: result.area,
    bounds: result.bounds,
    valid: result.valid,
    faceCount: result.faceCount,
    edgeCount: result.edgeCount,
    vertexCount: result.vertexCount,
    solid: false,
    surfaceType: result.surfaceType,
    degreeU: result.degreeU,
    degreeV: result.degreeV,
    poles: result.poles.map((row) => row.map((point) => [point[0], point[1], point[2]])),
    sourceSide: result.sourceSide,
    targetSide: result.targetSide,
    continuity: result.continuity,
    orientation: result.orientation,
    changed: result.changed,
    deviation: {
      samples: result.deviation.samples,
      maxPosition: result.deviation.maxPosition,
      maxNormalAngleDeg: result.deviation.maxNormalAngleDeg,
      maxCurvatureDelta: result.deviation.maxCurvatureDelta,
      positionTolerance: result.deviation.positionTolerance,
      angleToleranceDeg: result.deviation.angleToleranceDeg,
      curvatureTolerance: result.deviation.curvatureTolerance,
    },
    matchedEdge: { points: result.matchedEdge.map((point) => [point[0], point[1], point[2]]) },
    targetEdge: { points: result.targetEdge.map((point) => [point[0], point[1], point[2]]) },
  }
}

/** Float32 扁平坐标 → Vec3[]（polysurface 拓扑的边折线口径）。 */
function vec3Array(points: Float32Array): number[][] {  const result: number[][] = []
  for (let index = 0; index + 2 < points.length; index += 3) {
    result.push([points[index] ?? 0, points[index + 1] ?? 0, points[index + 2] ?? 0])
  }
  return result
}

/**
 * 边圆角结果 → `polysurface` 几何部分（P269）。
 *
 * 形状与 `/api/solid/brep/snapshot` 的响应一致：客户端收到后**不经转换**
 * 就能交给 `POST /api/geo/polysurfaces/recapture` 写回同一个对象（一条 undo）。
 * 网格用 base64 typed-array（与 P259 的 `mesh` 口径一致），不是数字数组。
 */
export function brepFilletSnapshotJson(result: NativeBrepFilletResult): Record<string, unknown> {
  return {
    ...brepEditSnapshotBase(result),
    selectedEdgeCount: result.selectedEdgeCount,
    radius: result.radius,
  }
}

/** 边混接结果 → `polysurface` 几何部分（P305；与 FilletEdge 快照同形 + 连续/半径规律）。 */
export function brepBlendEdgeSnapshotJson(
  result: NativeBrepBlendEdgeResult,
): Record<string, unknown> {
  return {
    ...brepEditSnapshotBase(result),
    shapeId: result.shapeId,
    selectedEdgeCount: result.selectedEdgeCount,
    continuity: result.continuity,
    angularTolerance: result.angularTolerance,
    radiusMode: result.radiusMode,
    ...(result.radius === undefined ? {} : { radius: result.radius }),
    ...(result.startRadius === undefined ? {} : { startRadius: result.startRadius }),
    ...(result.endRadius === undefined ? {} : { endRadius: result.endRadius }),
    ...(result.radiusLaw === undefined ? {} : { radiusLaw: result.radiusLaw }),
  }
}

/**
 * 面混接结果 → 可写回 `polysurface` 的文档快照（P305）。
 *
 * `output="face"` 时 `solid=false`；`shell` 缝合闭合时可能是 solid（有体积）。
 * `g0Error`/`g1Error` 是 OCCT 实测误差，前端如实展示，不把"名义 G1"当保证。
 */
export function brepBlendSurfaceSnapshotJson(
  result: NativeBrepBlendSurfaceResult,
): Record<string, unknown> {
  return {
    ...brepEditSnapshotBase(result),
    shapeId: result.shapeId,
    continuity: result.continuity,
    output: result.output,
    blendFaceCount: result.blendFaceCount,
    g0Error: result.g0Error,
    g1Error: result.g1Error,
    sewn: result.sewn,
    boundaryEdgeCount: result.boundaryEdgeCount,
    sourceFaceCount: result.sourceFaceCount,
    tolerance: result.tolerance,
  }
}

/** B-Rep 编辑快照的公共部分（FilletEdge / BlendEdge / Surface Blend 共用）。 */
function brepEditSnapshotBase(
  result:
    | NativeBrepFilletResult
    | NativeBrepBlendEdgeResult
    | NativeBrepBlendSurfaceResult,
): Record<string, unknown> {
  const encoded = encodeMesh(result.mesh.positions, result.mesh.indices, result.mesh.normals)
  return {
    brep: {
      codec: result.codec,
      dataBase64: Buffer.from(result.bytes).toString('base64'),
    },
    byteLength: result.byteLength,
    topology: {
      solid: result.solid,
      faces: result.topology.faceAreas.map((area, index) => ({
        area,
        triangleCount: result.topology.faceTriangleCounts[index] ?? 0,
      })),
      edges: result.topology.edges.map((edge) => ({
        points: vec3Array(edge.points),
        faceIndices: Array.from(edge.faceIndices),
      })),
    },
    mesh: encoded,
    area: result.area,
    ...(result.volume === undefined ? {} : { volume: result.volume }),
    bounds: result.bounds,
    valid: result.valid,
    faceCount: result.faceCount,
    edgeCount: result.edgeCount,
    vertexCount: result.vertexCount,
    solid: result.solid,
  }
}

/**
 * 面级反修剪结果 → 可写回 `polysurface` 的文档快照（P307）。
 *
 * 形状与 `brepFilletSnapshotJson` / `/api/solid/brep/snapshot` 对齐：客户端
 * 收到后**不经转换**就能交给 `POST /api/geo/polysurfaces/recapture` 写回
 * 同一个对象（一条 undo）。额外带出目标面号、替换前后面积、自然 UV 界与
 * 壳开闭状态，通知/验收能如实回答"换的是哪张面、自然域到哪、壳是否开放"。
 */
export function brepUntrimSnapshotJson(
  result: NativeBrepUntrimResult,
): Record<string, unknown> {
  const encoded = encodeMesh(result.mesh.positions, result.mesh.indices, result.mesh.normals)
  return {
    shapeId: result.shapeId,
    brep: {
      codec: result.codec,
      dataBase64: Buffer.from(result.bytes).toString('base64'),
    },
    byteLength: result.byteLength,
    topology: {
      solid: result.solid,
      faces: result.topology.faceAreas.map((area, index) => ({
        area,
        triangleCount: result.topology.faceTriangleCounts[index] ?? 0,
      })),
      edges: result.topology.edges.map((edge) => ({
        points: vec3Array(edge.points),
        faceIndices: Array.from(edge.faceIndices),
      })),
    },
    mesh: encoded,
    area: result.area,
    bounds: result.bounds,
    valid: result.valid,
    faceCount: result.faceCount,
    edgeCount: result.edgeCount,
    vertexCount: result.vertexCount,
    solid: result.solid,
    faceId: result.faceId,
    previousFaceArea: result.previousFaceArea,
    newFaceArea: result.newFaceArea,
    naturalBounds: result.naturalBounds,
    surfaceType: result.surfaceType,
    degreeU: result.degreeU,
    degreeV: result.degreeV,
    closed: result.closed,
    freeEdgeCount: result.freeEdgeCount,
    nonManifoldEdgeCount: result.nonManifoldEdgeCount,
    sewTolerance: result.sewTolerance,
    sewApplied: result.sewApplied,
  }
}

/**
 * 曲线网建面结果 → 可写回 `polysurface` 的文档快照（P274）。
 *
 * 形状与 `brepFilletSnapshotJson` / `/api/solid/brep/snapshot` 对齐：客户端
 * 直接把它当新 `polysurface` 的几何部分入库（一条 undo）。曲线网建的是一张
 * 面，所以 `solid` 恒 false、没有体积；`mode`/分组/次数一并带出，通知与面板
 * 能如实回答"这张面是 2×2 曲线网还是 3/4 边填充"。
 */
export function networkSurfaceSnapshotJson(
  result: NativeNetworkSurfaceResult,
): Record<string, unknown> {
  const encoded = encodeMesh(result.mesh.positions, result.mesh.indices, result.mesh.normals)
  return {
    shapeId: result.shapeId,
    brep: {
      codec: result.codec,
      dataBase64: Buffer.from(result.bytes).toString('base64'),
    },
    byteLength: result.byteLength,
    topology: {
      solid: false,
      faces: result.topology.faceAreas.map((area, index) => ({
        area,
        triangleCount: result.topology.faceTriangleCounts[index] ?? 0,
      })),
      edges: result.topology.edges.map((edge) => ({
        points: vec3Array(edge.points),
        faceIndices: Array.from(edge.faceIndices),
      })),
    },
    mesh: encoded,
    area: result.area,
    bounds: result.bounds,
    valid: result.valid,
    faceCount: result.faceCount,
    edgeCount: result.edgeCount,
    vertexCount: result.vertexCount,
    solid: false,
    curveCount: result.curveCount,
    uCurveCount: result.uCurveCount,
    vCurveCount: result.vCurveCount,
    mode: result.mode,
    closed: result.closed,
    surfaceType: result.surfaceType,
    degreeU: result.degreeU,
    degreeV: result.degreeV,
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
 * @param options.sharedKernel 复用主内核实例（当后端已是 `NativeOcctKernel` 时避免重复 spawn sidecar）
 * @param options.openKernel 注入"打开最小内核"（测试用；缺省真的 spawn sidecar）
 * @param options.probe 注入握手（测试用；缺省真的 spawn + handshake）
 * @param options.exists 文件存在判断（测试注入）
 */
export interface NativeSurfaceServiceOptions {
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly sharedKernel?: NativeSurfaceKernel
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
  /** 三角网格 → 多面 B-Rep（P262）；无 binary 时 503 + 可读原因。 */
  meshToBrep(body: unknown): Promise<GeoShapeApiResponse>
  /** 任意 B-Rep 的选定边倒圆角（P269）；无 binary 时 503 + 可读原因。 */
  filletEdges(body: unknown): Promise<GeoShapeApiResponse>
  /** B-Rep 单张面的反修剪（P307）；无 binary 时 503 + 可读原因。 */
  untrimFace(body: unknown): Promise<GeoShapeApiResponse>
  /** 边混接 BlendEdge（P305）；无 binary 时 503 + 可读原因。 */
  blendEdges(body: unknown): Promise<GeoShapeApiResponse>
  /** 面混接 Surface Blend（P305）；无 binary 时 503 + 可读原因。 */
  blendSurfaces(body: unknown): Promise<GeoShapeApiResponse>
  /** 2–4 条曲线的曲线网建面（P274 NetworkSrf）；无 binary 时 503 + 可读原因。 */
  networkSurface(body: unknown): Promise<GeoShapeApiResponse>
  /** 两张非有理 B 样条面的边界匹配（P306 MatchSrf）；无 binary 时 503 + 可读原因。 */
  matchSurface(body: unknown): Promise<GeoShapeApiResponse>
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
    // 不可用也显式回 `brepFillet:false` / `meshToBrep:false` / `surfaceNetwork:false`：
    // 命令层不用区分"字段缺失"与"能力为 false"，统一按 false 禁用。
    const missing = checkBinary()
    if (missing !== null) {
      return {
        available: false,
        brepFillet: false,
        brepUntrim: false,
        brepBlend: false,
        surfaceBlend: false,
        meshToBrep: false,
        surfaceNetwork: false,
        surfaceMatch: false,
        reason: missing,
      }
    }
    const target = binPath
    if (target === undefined) {
      return {
        available: false,
        brepFillet: false,
        brepUntrim: false,
        brepBlend: false,
        surfaceBlend: false,
        meshToBrep: false,
        surfaceNetwork: false,
        surfaceMatch: false,
        reason: missingBinReason(),
      }
    }
    const result = await factory.probe()
    if (!result.ok) {
      return {
        available: false,
        brepFillet: false,
        brepUntrim: false,
        brepBlend: false,
        surfaceBlend: false,
        meshToBrep: false,
        surfaceNetwork: false,
        surfaceMatch: false,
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
    const meshToBrep = caps?.meshToBrep === true
    // P269：边圆角是 native-only 的 B-rep 编辑；只有握手明确声明才报可用，
    // 不让"binary 存在"被误读成"能圆角"。
    const brepFillet = caps?.filletBrepEdges === true
    // P307：面级反修剪也是 native-only；只有握手声明 untrimBrepFace 才让
    // `cad3d.surface.untrim-face` 可用。
    const brepUntrim = caps?.untrimBrepFace === true
    // P305：边混接/面混接同样是 native-only；只有握手明确声明才报可用。
    const brepBlend = caps?.blendBrepEdges === true
    const surfaceBlend = caps?.blendBrepSurfaces === true
    // P274：曲线网建面同样是 native-only；握手声明 networkSurface 才绑定
    // 能力表 surfaceNetwork，并允许 cad3d.surface.network-srf 发请求。
    const surfaceNetwork = caps?.networkSurface === true
    // P306：曲面匹配（MatchSrf）是 native-only 能力；只有握手声明 matchSurface
    // 才允许 /match 发请求。两侧必须是可精确匹配的非有理控制网面。
    const surfaceMatch = caps?.matchSurface === true
    if (
      !controlNet &&
      !meshToBrep &&
      !brepFillet &&
      !brepUntrim &&
      !brepBlend &&
      !surfaceBlend &&
      !surfaceNetwork &&
      !surfaceMatch
    ) {
      return {
        available: false,
        brepFillet: false,
        brepUntrim: false,
        brepBlend: false,
        surfaceBlend: false,
        meshToBrep: false,
        surfaceNetwork: false,
        surfaceMatch: false,
        reason:
          `native sidecar（${target}）握手成功，但该构建未声明控制网能力` +
          '（createBsplineSurface / readSurfaceControlNet / setSurfacePole 需要同时为 true），' +
          '也未声明 meshToBrep（P262 MeshToNURBS）、filletBrepEdges（P269 边圆角）、' +
          'untrimBrepFace（P307 面级反修剪）、blendBrepEdges/blendBrepSurfaces（P305 ' +
          '边/面混接）、networkSurface（P274 曲线网建面）或 matchSurface（P306 ' +
          '曲面匹配）；换一个 K3/K4 构建，或继续用 wasm 的解析曲面。',
      }
    }
    return {
      available: true,
      binPath: target,
      ...(result.occtVersion === undefined ? {} : { occtVersion: result.occtVersion }),
      meshToBrep,
      brepFillet,
      brepUntrim,
      brepBlend,
      surfaceBlend,
      surfaceNetwork,
      surfaceMatch,
    }
  }

  async function availability(): Promise<NativeSurfaceAvailability> {
    if (probeCache === null) probeCache = probeOnce()
    return probeCache
  }

  async function requireKernel(): Promise<
    { readonly ok: true; readonly kernel: NativeSurfaceKernel } | { readonly ok: false; readonly reason: string }
  > {
    if (options.sharedKernel !== undefined) {
      kernel = options.sharedKernel
      return { ok: true, kernel }
    }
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
    if (active === null || active === options.sharedKernel) return success({ closed: false })
    try {
      await active.close()
      return success({ closed: true })
    } catch (error) {
      // close 是幂等收尾：失败也不该让客户端以为内核还活着。
      const failure = errorFromUnknown(error, 'solid-operation-failed', '关闭原生曲面内核失败')
      return success({ closed: true, warning: failure.message })
    }
  }

  async function meshToBrep(body: unknown): Promise<GeoShapeApiResponse> {
    const request = parseMeshBrepRequest(body)
    if (!request.ok) return request.response
    return withKernel(async (active) => {
      const result = await active.meshToBrep(request.value)
      return success({ meshToBrep: meshBrepToJson(result) })
    })
  }

  /**
   * 任意 B-Rep 的选定边倒圆角（P269）。
   *
   * 与 meshToBrep 一样是"原生临时几何"入口：输入是已持久化 BRep 的字节，
   * 输出是完整快照；服务端**不写文档**，客户端拿到 `snapshot` 后自己走
   * `polysurfaces/recapture`（一条 undo，失败保留原对象）。
   */
  async function filletEdges(body: unknown): Promise<GeoShapeApiResponse> {
    const request = parseBrepFilletRequest(body)
    if (!request.ok) return request.response
    return withKernel(async (active) => {
      const result = await active.filletBrepEdges({
        bytes: Buffer.from(request.value.snapshot.dataBase64, 'base64'),
        radius: request.value.radius,
        ...(request.value.edgeIndices === undefined
          ? {}
          : { edgeIndices: request.value.edgeIndices }),
        ...(request.value.edgeSelectors === undefined
          ? {}
          : { edgeSelectors: request.value.edgeSelectors }),
        ...(request.value.selectAll === undefined ? {} : { selectAll: request.value.selectAll }),
        ...(request.value.deflection === undefined
          ? {}
          : { deflection: request.value.deflection }),
      })
      return success({ snapshot: brepFilletSnapshotJson(result) })
    })
  }

  /**
   * B-Rep 单张面的反修剪（P307）。
   *
   * 与 filletEdges 一样是"原生临时几何"入口：输入是已持久化 BRep 的字节 +
   * 0 基面号，输出是完整快照；服务端**不写文档**，客户端拿到 `snapshot` 后
   * 自己走 `polysurfaces/recapture`（一条 undo，失败保留原对象）。非 B 样条
   * 面/已未修剪/结果无效由 sidecar 返回可操作 422 原文，HTTP 层不改写。
   */
  async function untrimFace(body: unknown): Promise<GeoShapeApiResponse> {
    const request = parseBrepUntrimRequest(body)
    if (!request.ok) return request.response
    return withKernel(async (active) => {
      const result = await active.untrimBrepFace({
        bytes: Buffer.from(request.value.snapshot.dataBase64, 'base64'),
        faceId: request.value.faceId,
        ...(request.value.tolerance === undefined
          ? {}
          : { tolerance: request.value.tolerance }),
        ...(request.value.deflection === undefined
          ? {}
          : { deflection: request.value.deflection }),
      })
      return success({ snapshot: brepUntrimSnapshotJson(result) })
    })
  }

  /**
   * 边混接 BlendEdge（P305）。
   *
   * 与 filletEdges 同一契约：服务端**不写文档**，只把原生快照返回给客户端
   * （客户端自己 recapture，一条 undo）。连续性/半径规律由 sidecar 的真实
   * OCCT 调用决定；G2 不可行、闭合边给两端半径等失败都是 422 原文。
   */
  async function blendEdges(body: unknown): Promise<GeoShapeApiResponse> {
    const request = parseBrepBlendEdgeRequest(body)
    if (!request.ok) return request.response
    return withKernel(async (active) => {
      const result = await active.blendBrepEdges({
        bytes: Buffer.from(request.value.snapshot.dataBase64, 'base64'),
        continuity: request.value.continuity,
        ...(request.value.radius === undefined ? {} : { radius: request.value.radius }),
        ...(request.value.radiusLaw === undefined
          ? {}
          : { radiusLaw: request.value.radiusLaw }),
        ...(request.value.edgeIndices === undefined
          ? {}
          : { edgeIndices: request.value.edgeIndices }),
        ...(request.value.edgeSelectors === undefined
          ? {}
          : { edgeSelectors: request.value.edgeSelectors }),
        ...(request.value.selectAll === undefined ? {} : { selectAll: request.value.selectAll }),
        ...(request.value.angularTolerance === undefined
          ? {}
          : { angularTolerance: request.value.angularTolerance }),
        ...(request.value.deflection === undefined
          ? {}
          : { deflection: request.value.deflection }),
      })
      return success({ snapshot: brepBlendEdgeSnapshotJson(result) })
    })
  }

  /**
   * 面混接 Surface Blend（P305）。
   *
   * 服务端不写文档：输出 `face`（只返回混接面）或 `shell`（与输入缝合，
   * 闭合时可能是 solid）。G1 未达相切阈值时 sidecar 返回 422（含实测角误差），
   * HTTP 层不改写、不降级为 G0。
   */
  async function blendSurfaces(body: unknown): Promise<GeoShapeApiResponse> {
    const request = parseBrepBlendSurfaceRequest(body)
    if (!request.ok) return request.response
    return withKernel(async (active) => {
      const result = await active.blendBrepSurfaces({
        bytes: Buffer.from(request.value.snapshot.dataBase64, 'base64'),
        continuity: request.value.continuity,
        output: request.value.output,
        ...(request.value.edgeIndices === undefined
          ? {}
          : { edgeIndices: request.value.edgeIndices }),
        ...(request.value.edgeSelectors === undefined
          ? {}
          : { edgeSelectors: request.value.edgeSelectors }),
        ...(request.value.tolerance === undefined
          ? {}
          : { tolerance: request.value.tolerance }),
        ...(request.value.deflection === undefined
          ? {}
          : { deflection: request.value.deflection }),
      })
      return success({ snapshot: brepBlendSurfaceSnapshotJson(result) })
    })
  }

  /**
   * 2–4 条曲线的曲线网建面（P274 NetworkSrf）。
   *
   * 与 filletEdges 一样是"原生临时几何"入口：输入是曲线折线，输出是 BRep
   * 快照；服务端**不写文档**，客户端拿到 `snapshot` 后自己建成 `polysurface`
   * （一条 undo，失败不产生对象）。3/4 条端点不接/分叉/成面无效由 sidecar
   * 返回可操作 422 原文，HTTP 层不改写。
   */
  async function networkSurface(body: unknown): Promise<GeoShapeApiResponse> {
    const request = parseNetworkSurfaceRequest(body)
    if (!request.ok) return request.response
    return withKernel(async (active) => {
      const result = await active.buildNetworkSurface(request.value)
      return success({ snapshot: networkSurfaceSnapshotJson(result) })
    })
  }

  /**
   * 两张非有理 B 样条面的边界匹配（P306 MatchSrf）。
   *
   * 与 networkSurface 一样是"原生临时几何"入口：服务端**不写文档**；返回
   * 匹配后的极点、BRep 快照与实测偏差，客户端拿到后自己更新源曲面文档对象
   * （一条 undo）。两侧规格不匹配/无法精确匹配由 sidecar 返回可操作 422 原文。
   */
  async function matchSurface(body: unknown): Promise<GeoShapeApiResponse> {
    const request = parseMatchSurfaceRequest(body)
    if (!request.ok) return request.response
    return withKernel(async (active) => {
      const result = await active.matchSurface(request.value)
      return success({ snapshot: matchSurfaceSnapshotJson(result) })
    })
  }

  return {
    status,
    create,
    read,
    pole,
    untrim,
    meshToBrep,
    filletEdges,
    untrimFace,
    blendEdges,
    blendSurfaces,
    networkSurface,
    matchSurface,
    close,
  }
}

/** 文件存在判断（默认实现单独抽出，便于测试注入）。 */
function defaultExists(path: string): boolean {
  // 本文件只在 demo 服务端使用（server.ts），不进客户端模块图。
  return nodeExistsSync(path)
}
