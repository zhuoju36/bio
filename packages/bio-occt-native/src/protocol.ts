/**
 * 原生 OCCT sidecar 的 **NDJSON 线协议**（K2）。
 *
 * ## 形态
 *
 * 一个长驻子进程，stdin/stdout 各一行一条 JSON（NDJSON）：
 *
 * ```text
 * 客户端 ──{"id":1,"method":"handshake","params":{}}──▶ sidecar
 * 客户端 ◀──{"id":1,"ok":true,"result":{…}}────────────── sidecar
 * ```
 *
 * 为什么是 NDJSON + 进程内句柄，而不是 HTTP / 本地 socket：
 *
 *  - 与 `solve-sidecar` 同一套"子进程边界"语义，原生 Rust / 远程进程可以复用；
 *  - 只走 stdio，**不监听任何端口**，默认没有网络攻击面；
 *  - 句柄（session / shape）留在 sidecar 进程内，JSON 只传几何结果，避免每次
 *    调用都把整张 B-Rep 序列化过去（K2 的最小几何够用，K3 可扩展）。
 *
 * ## 严格校验
 *
 * sidecar 是**另一个程序**的边界（将来可能被替换成别的实现），所以每条入站行
 * 都经过结构校验：畸形 JSON、未知消息、缺字段、超长行都变成可操作的
 * `NativeOcctSidecarError`，而不是让客户端读到半截对象再在别处 TypeError。
 *
 * 数值用普通 JSON number；`NaN` / `±Infinity` 在协议里**非法**（几何结果不应
 * 出现，出现即视为 sidecar 缺陷），客户端直接报协议错误。
 *
 * ## 版本
 *
 * {@link NATIVE_SIDECAR_PROTOCOL_VERSION} 是线协议版本，握手时双方必须相等；
 * 不等于就拒绝启动（K3 换协议时宁可明确失败，也不要按旧字段猜）。
 */

import { messageOf } from '@zhuoju36/bio-solid'
import type { MeshData, SolidBBox, Vec3 } from '@zhuoju36/bio-solid'

import { NativeOcctSidecarError } from './errors.ts'

/** 线协议版本（握手不一致直接失败）。 */
export const NATIVE_SIDECAR_PROTOCOL_VERSION = 1

/**
 * 单行上限（字符数）。64 M 与 `solve-sidecar` 同口径：足够放下大网格，
 * 但能挡住"对端 bug 把客户端内存吃满"。
 */
export const NATIVE_SIDECAR_MAX_LINE_CHARS = 64 * 1024 * 1024

/** 单次调用缺省超时（毫秒）。OCCT 同步计算无法协作取消，超时只能杀进程。 */
export const NATIVE_SIDECAR_DEFAULT_TIMEOUT_MS = 30_000

/** 启动 + 握手缺省超时（毫秒）。原生库加载比 wasm 快，10 秒足够。 */
export const NATIVE_SIDECAR_DEFAULT_STARTUP_TIMEOUT_MS = 10_000

/** 协议方法名（K2 最小闭环）。 */
export const NATIVE_SIDECAR_METHODS = [
  'handshake',
  'shutdown',
  'createSession',
  'disposeSession',
  'status',
  'tessellateBox',
  'tessellateSphere',
  'filletBox',
  'createBsplineSurface',
  'readSurfaceControlNet',
  'setSurfacePole',
  'rebuildFace',
] as const
export type NativeSidecarMethod = (typeof NATIVE_SIDECAR_METHODS)[number]

/** sidecar 自报能力（用于 K3 能力协商；`solidKernel=false` 表示完整契约未绑定）。 */
export interface NativeSidecarCapabilities {
  readonly status: boolean
  readonly tessellateBox: boolean
  readonly tessellateSphere: boolean
  readonly filletBox: boolean
  readonly createBsplineSurface: boolean
  readonly readSurfaceControlNet: boolean
  readonly setSurfacePole: boolean
  readonly rebuildFace: boolean
  readonly brepImport: boolean
  /** 完整 `SolidKernel` 契约是否已绑定（K2 恒 false，K3 才可能 true）。 */
  readonly solidKernel: boolean
}

/** sidecar 自报资源上限（客户端据此给出可读错误，不靠猜）。 */
export interface NativeSidecarLimits {
  readonly maxSessions: number
  readonly maxShapesPerSession: number
  readonly maxLineChars: number
  readonly maxTriangles: number
}

/** 握手结果。 */
export interface NativeSidecarHandshake {
  readonly protocolVersion: number
  /** OCCT 构建标识，例如 `7.9.1`。 */
  readonly occtVersion: string
  /** sidecar 进程 pid（诊断 / 测试）。 */
  readonly pid: number
  /** 编译器 / 构建信息（可选，写进溯源）。 */
  readonly build?: string
  readonly capabilities: NativeSidecarCapabilities
  readonly limits: NativeSidecarLimits
}

/** sidecar 运行状态（`status` 方法）。 */
export interface NativeSidecarStatus {
  readonly occtVersion: string
  readonly uptimeMs: number
  readonly sessions: number
  readonly shapes: number
}

/** sidecar 线协议里的网格（数组；客户端转成 TypedArray）。 */
export interface NativeWireMesh {
  readonly positions: readonly number[]
  readonly normals: readonly number[]
  readonly indices: readonly number[]
  readonly faceOfTriangle: readonly number[]
}

/** 网格 + 包围盒 + 精确面积/体积（`tessellateBox` 等方法的返回）。 */
export interface NativeTessellation {
  readonly shapeId: string
  readonly faceCount: number
  readonly triangleCount: number
  readonly mesh: MeshData
  readonly bounds: SolidBBox
  readonly area: number
  readonly volume?: number
}

/** 未修剪面重建结果（`rebuildFace`）。 */
export interface NativeFaceResult extends NativeTessellation {
  readonly faceId: string
}

/**
 * B 样条曲面的控制网（`readSurfaceControlNet` / `setSurfacePole` 的返回）。
 *
 * `poles[u][v]` 的 u/v 是 **0 基**下标，与 OCCT 的 1 基数组不同——协议层面
 * 统一 0 基，K3 映射到 `GeoSurfaceKernel` 时不用再让调用方换算。
 */
export interface NativeControlNet {
  readonly surfaceId: string
  readonly degreeU: number
  readonly degreeV: number
  /** `poles[u][v]`；u 行数 >= degreeU+1，v 列数 >= degreeV+1。 */
  readonly poles: readonly (readonly Vec3[])[]
  /** 有理曲面的权值；非有理为 `null`。 */
  readonly weights: readonly (readonly number[])[] | null
  readonly rational: boolean
  readonly knotsU: readonly number[]
  readonly knotsV: readonly number[]
  readonly multiplicitiesU: readonly number[]
  readonly multiplicitiesV: readonly number[]
  readonly periodic: boolean
}

/** `createBsplineSurface` 的返回。 */
export interface NativeSurfaceResult {
  readonly surfaceId: string
  readonly controlNet: NativeControlNet
}

/* ─────────────────────────── 请求/响应 ─────────────────────────── */

/** 客户端 → sidecar 的请求行。 */
export interface NativeSidecarRequest {
  readonly id: number
  readonly method: NativeSidecarMethod
  readonly params: Record<string, unknown>
}

/** sidecar → 客户端的成功响应。 */
export interface NativeSidecarOkResponse {
  readonly id: number
  readonly ok: true
  readonly result: unknown
}

/** sidecar → 客户端的失败响应。`code` 是稳定英文标识，`message` 中文原文。 */
export interface NativeSidecarErrorResponse {
  readonly id: number
  readonly ok: false
  readonly error: { readonly code: string; readonly message: string }
}

export type NativeSidecarResponse = NativeSidecarOkResponse | NativeSidecarErrorResponse

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function protocolError(message: string): NativeOcctSidecarError {
  return new NativeOcctSidecarError('sidecar-protocol-invalid', message)
}

function requireRecord(value: unknown, what: string): Record<string, unknown> {
  if (!isRecord(value)) throw protocolError(`${what} 必须是 JSON 对象（收到 ${describe(value)}）。`)
  return value
}

function requireString(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw protocolError(`${what} 必须是非空字符串（收到 ${describe(value)}）。`)
  }
  return value
}

function requireBoolean(value: unknown, what: string): boolean {
  if (typeof value !== 'boolean') {
    throw protocolError(`${what} 必须是布尔值（收到 ${describe(value)}）。`)
  }
  return value
}

function requireInteger(value: unknown, what: string, min: number, max?: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
    throw protocolError(`${what} 必须是 >= ${min} 的整数（收到 ${describe(value)}）。`)
  }
  if (max !== undefined && value > max) {
    throw protocolError(`${what} 必须 <= ${max}（收到 ${value}）。`)
  }
  return value
}

function requireFinite(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw protocolError(`${what} 必须是有限数值（收到 ${describe(value)}）。`)
  }
  return value
}

function requireNumberArray(value: unknown, what: string): number[] {
  if (!Array.isArray(value)) {
    throw protocolError(`${what} 必须是数值数组（收到 ${describe(value)}）。`)
  }
  const numbers: number[] = []
  for (let index = 0; index < value.length; index += 1) {
    numbers.push(requireFinite(value[index], `${what}[${index}]`))
  }
  return numbers
}

function requireVec3(value: unknown, what: string): Vec3 {
  const numbers = requireNumberArray(value, what)
  const [x, y, z] = numbers
  if (numbers.length !== 3 || x === undefined || y === undefined || z === undefined) {
    throw protocolError(`${what} 必须是 3 个有限数值（收到长度 ${numbers.length}）。`)
  }
  return [x, y, z]
}

function describe(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return `数组（长度 ${value.length}）`
  return typeof value
}

/* ─────────────────────────── 编码 ─────────────────────────── */

/** 编码一行请求（含换行符）。 */
export function encodeRequestLine(
  id: number,
  method: NativeSidecarMethod,
  params: Record<string, unknown> = {},
): string {
  return `${JSON.stringify({ id, method, params })}\n`
}

/** 编码一行响应（含换行符）。sidecar 的 C++ 端也遵守同一格式。 */
export function encodeResponseLine(response: NativeSidecarResponse): string {
  return `${JSON.stringify(response)}\n`
}

/* ─────────────────────────── 解析请求（测试替身/未来 Node 实现用） ─────────────────────────── */

/** 解析一行请求；畸形输入抛 `sidecar-protocol-invalid`。 */
export function parseRequestLine(
  line: string,
  maxChars: number = NATIVE_SIDECAR_MAX_LINE_CHARS,
): NativeSidecarRequest {
  const text = stripLine(line)
  assertLineSize(text, maxChars)
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    throw protocolError(
      `sidecar 请求不是合法 JSON：${messageOf(error)}。该行前 160 字符：${text.slice(0, 160)}`,
    )
  }
  const record = requireRecord(value, 'sidecar 请求')
  const id = requireInteger(record['id'], '请求 id', 1)
  const method = record['method']
  if (typeof method !== 'string' || !(NATIVE_SIDECAR_METHODS as readonly string[]).includes(method)) {
    throw protocolError(
      `sidecar 请求 method 未知：${describe(method)}（可选 ${NATIVE_SIDECAR_METHODS.join(' / ')}）。`,
    )
  }
  const params = record['params'] ?? {}
  if (!isRecord(params)) throw protocolError('sidecar 请求 params 必须是 JSON 对象。')
  return { id, method: method as NativeSidecarMethod, params }
}

/* ─────────────────────────── 解析响应 ─────────────────────────── */

/** 解析一行响应；畸形/未知/超长都抛 `sidecar-protocol-invalid`。 */
export function parseResponseLine(
  line: string,
  maxChars: number = NATIVE_SIDECAR_MAX_LINE_CHARS,
): NativeSidecarResponse {
  const text = stripLine(line)
  if (text === '') {
    throw protocolError(
      'sidecar 输出了空行：NDJSON 一行一条消息；日志必须写 stderr（stdout 只走协议）。',
    )
  }
  assertLineSize(text, maxChars)
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    throw protocolError(
      `sidecar 输出的不是合法 NDJSON：${messageOf(error)}。该行前 160 字符：${text.slice(0, 160)}`,
    )
  }
  const record = requireRecord(value, 'sidecar 响应')
  const id = requireInteger(record['id'], '响应 id', 1)
  const ok = record['ok']
  if (ok === true) {
    return { id, ok: true, result: record['result'] }
  }
  if (ok === false) {
    const error = requireRecord(record['error'], '响应 error')
    return {
      id,
      ok: false,
      error: {
        code: requireString(error['code'], '响应 error.code'),
        message: requireString(error['message'], '响应 error.message'),
      },
    }
  }
  throw protocolError(`sidecar 响应 ok 必须是 true / false（收到 ${describe(ok)}）。`)
}

function stripLine(line: string): string {
  return line.replace(/\r$/, '')
}

function assertLineSize(text: string, maxChars: number): void {
  if (text.length <= maxChars) return
  throw protocolError(
    `sidecar 单行超过 ${maxChars} 字符上限：` +
      '本次调用没有结果。若网格确实很大，请降低细分或改走 wasm 后端。',
  )
}

/* ─────────────────────────── 结果校验 ─────────────────────────── */

function parseCapabilities(value: unknown): NativeSidecarCapabilities {
  const record = requireRecord(value, '握手 capabilities')
  const keys = [
    'status',
    'tessellateBox',
    'tessellateSphere',
    'filletBox',
    'createBsplineSurface',
    'readSurfaceControlNet',
    'setSurfacePole',
    'rebuildFace',
    'brepImport',
    'solidKernel',
  ] as const
  const result: Record<string, boolean> = {}
  for (const key of keys) {
    result[key] = requireBoolean(record[key], `握手 capabilities.${key}`)
  }
  // 断言说明：keys 与 NativeSidecarCapabilities 的字段逐一对应；逐项校验后形状已确定。
  return result as unknown as NativeSidecarCapabilities
}

function parseLimits(value: unknown): NativeSidecarLimits {
  const record = requireRecord(value, '握手 limits')
  return {
    maxSessions: requireInteger(record['maxSessions'], 'limits.maxSessions', 1),
    maxShapesPerSession: requireInteger(
      record['maxShapesPerSession'],
      'limits.maxShapesPerSession',
      1,
    ),
    maxLineChars: requireInteger(record['maxLineChars'], 'limits.maxLineChars', 1),
    maxTriangles: requireInteger(record['maxTriangles'], 'limits.maxTriangles', 1),
  }
}

/** 校验握手结果；协议版本不等直接失败（不按旧字段猜）。 */
export function parseHandshakeResult(value: unknown): NativeSidecarHandshake {
  const record = requireRecord(value, '握手结果')
  const protocolVersion = requireInteger(
    record['protocolVersion'],
    '握手 protocolVersion',
    1,
  )
  if (protocolVersion !== NATIVE_SIDECAR_PROTOCOL_VERSION) {
    throw protocolError(
      `sidecar 协议版本 ${protocolVersion} 与客户端 ${NATIVE_SIDECAR_PROTOCOL_VERSION} 不一致；` +
        '请升级 sidecar 或客户端到同一版本。',
    )
  }
  const build = record['build']
  if (build !== undefined && (typeof build !== 'string' || build.length === 0)) {
    throw protocolError('握手 build 给出时必须是字符串。')
  }
  return {
    protocolVersion,
    occtVersion: requireString(record['occtVersion'], '握手 occtVersion'),
    pid: requireInteger(record['pid'], '握手 pid', 1),
    ...(build === undefined ? {} : { build }),
    capabilities: parseCapabilities(record['capabilities']),
    limits: parseLimits(record['limits']),
  }
}

/** 校验 `status` 结果。 */
export function parseStatusResult(value: unknown): NativeSidecarStatus {
  const record = requireRecord(value, 'status 结果')
  return {
    occtVersion: requireString(record['occtVersion'], 'status.occtVersion'),
    uptimeMs: requireFinite(record['uptimeMs'], 'status.uptimeMs'),
    sessions: requireInteger(record['sessions'], 'status.sessions', 0),
    shapes: requireInteger(record['shapes'], 'status.shapes', 0),
  }
}

/** 校验 `createSession` 结果。 */
export function parseSessionResult(value: unknown): string {
  const record = requireRecord(value, 'createSession 结果')
  return requireString(record['sessionId'], 'createSession.sessionId')
}

/** 校验 `disposeSession` 结果。 */
export function parseDisposedResult(value: unknown, what: string): boolean {
  const record = requireRecord(value, `${what} 结果`)
  return requireBoolean(record['disposed'], `${what}.disposed`)
}

function parseBounds(value: unknown): SolidBBox {
  const record = requireRecord(value, 'bounds')
  return {
    min: requireVec3(record['min'], 'bounds.min'),
    max: requireVec3(record['max'], 'bounds.max'),
  }
}

function parseWireMesh(value: unknown, faceCount: number, maxTriangles: number): MeshData {
  const record = requireRecord(value, 'mesh')
  const positions = requireNumberArray(record['positions'], 'mesh.positions')
  if (positions.length % 3 !== 0) {
    throw protocolError(`mesh.positions 长度必须是 3 的倍数（收到 ${positions.length}）。`)
  }
  const normals = requireNumberArray(record['normals'], 'mesh.normals')
  if (normals.length !== positions.length) {
    throw protocolError(
      `mesh.normals 长度必须等于 positions（${normals.length} ≠ ${positions.length}）。`,
    )
  }
  const indices = requireNumberArray(record['indices'], 'mesh.indices')
  if (indices.length % 3 !== 0) {
    throw protocolError(`mesh.indices 长度必须是 3 的倍数（收到 ${indices.length}）。`)
  }
  const faceOfTriangle = requireNumberArray(record['faceOfTriangle'], 'mesh.faceOfTriangle')
  const triangleCount = indices.length / 3
  if (triangleCount > maxTriangles) {
    throw protocolError(
      `sidecar 返回 ${triangleCount} 个三角形，超过上限 ${maxTriangles}；` +
        '请降低细分或改走 wasm 后端。',
    )
  }
  if (faceOfTriangle.length !== triangleCount) {
    throw protocolError(
      `mesh.faceOfTriangle 长度必须等于三角形数（${faceOfTriangle.length} ≠ ${triangleCount}）。`,
    )
  }
  for (const index of indices) {
    if (!Number.isInteger(index) || index < 0 || index >= positions.length / 3) {
      throw protocolError(
        `mesh.indices 含非法顶点下标 ${index}（顶点数 ${positions.length / 3}）。`,
      )
    }
  }
  for (const face of faceOfTriangle) {
    if (!Number.isInteger(face) || face < 0 || face >= faceCount) {
      throw protocolError(`mesh.faceOfTriangle 含非法 faceId ${face}（faceCount=${faceCount}）。`)
    }
  }
  return {
    positions: Float32Array.from(positions),
    normals: Float32Array.from(normals),
    indices: Uint32Array.from(indices),
    faceOfTriangle: Uint32Array.from(faceOfTriangle),
    edges: [],
  }
}

/**
 * 校验网格化结果并转成 TypedArray。
 *
 * `maxTriangles` 由握手 limits 提供；这里给缺省值是为了单测能直接调。
 */
export function parseTessellationResult(
  value: unknown,
  maxTriangles = 5_000_000,
): NativeTessellation {
  const record = requireRecord(value, '网格化结果')
  const faceCount = requireInteger(record['faceCount'], 'faceCount', 0)
  const triangleCount = requireInteger(record['triangleCount'], 'triangleCount', 0)
  const mesh = parseWireMesh(record['mesh'], faceCount, maxTriangles)
  if (triangleCount !== mesh.indices.length / 3) {
    throw protocolError(
      `triangleCount ${triangleCount} 与 mesh.indices 不一致（${mesh.indices.length / 3}）。`,
    )
  }
  const area = requireFinite(record['area'], 'area')
  if (area < 0) throw protocolError(`area 不能为负（收到 ${area}）。`)
  const volume = record['volume']
  return {
    shapeId: requireString(record['shapeId'], 'shapeId'),
    faceCount,
    triangleCount,
    mesh,
    bounds: parseBounds(record['bounds']),
    area,
    ...(volume === undefined
      ? {}
      : { volume: requireNonNegativeFinite(volume, 'volume') }),
  }
}

function requireNonNegativeFinite(value: unknown, what: string): number {
  const number = requireFinite(value, what)
  if (number < 0) throw protocolError(`${what} 不能为负（收到 ${number}）。`)
  return number
}

/** 校验未修剪面重建结果。 */
export function parseFaceResult(value: unknown, maxTriangles = 5_000_000): NativeFaceResult {
  const record = requireRecord(value, 'rebuildFace 结果')
  return {
    ...parseTessellationResult(record, maxTriangles),
    faceId: requireString(record['faceId'], 'rebuildFace.faceId'),
  }
}

function parseNumberGrid(value: unknown, what: string): number[][] {
  if (!Array.isArray(value)) throw protocolError(`${what} 必须是二维数组。`)
  return value.map((row, index) => requireNumberArray(row, `${what}[${index}]`))
}

function parseVecGrid(value: unknown, what: string): Vec3[][] {
  if (!Array.isArray(value)) throw protocolError(`${what} 必须是二维数组（poles[u][v]）。`)
  return value.map((row, index) => {
    if (!Array.isArray(row)) throw protocolError(`${what}[${index}] 必须是 Vec3 数组。`)
    return row.map((point, column) => requireVec3(point, `${what}[${index}][${column}]`))
  })
}

/** 校验控制网（行数/列数一致，权值形状与极点一致）。 */
export function parseControlNet(value: unknown): NativeControlNet {
  const record = requireRecord(value, '控制网')
  const degreeU = requireInteger(record['degreeU'], 'controlNet.degreeU', 1, 25)
  const degreeV = requireInteger(record['degreeV'], 'controlNet.degreeV', 1, 25)
  const poles = parseVecGrid(record['poles'], 'controlNet.poles')
  if (poles.length < degreeU + 1) {
    throw protocolError(
      `controlNet.poles 行数 ${poles.length} 少于 degreeU+1（${degreeU + 1}）。`,
    )
  }
  const columns = poles[0]?.length ?? 0
  if (columns < degreeV + 1) {
    throw protocolError(
      `controlNet.poles 列数 ${columns} 少于 degreeV+1（${degreeV + 1}）。`,
    )
  }
  for (let u = 1; u < poles.length; u += 1) {
    if ((poles[u]?.length ?? 0) !== columns) {
      throw protocolError(`controlNet.poles 第 ${u} 行列数不一致（应为 ${columns}）。`)
    }
  }
  const weightsRaw = record['weights']
  let weights: number[][] | null = null
  if (weightsRaw !== null) {
    const grid = parseNumberGrid(weightsRaw, 'controlNet.weights')
    if (grid.length !== poles.length) {
      throw protocolError('controlNet.weights 行数必须等于 poles 行数。')
    }
    for (let u = 0; u < grid.length; u += 1) {
      if ((grid[u]?.length ?? 0) !== columns) {
        throw protocolError(`controlNet.weights 第 ${u} 行列数不一致（应为 ${columns}）。`)
      }
      for (const weight of grid[u] ?? []) {
        if (!(weight > 0)) throw protocolError(`controlNet.weights 必须 > 0（收到 ${weight}）。`)
      }
    }
    weights = grid
  }
  const knotsU = requireNumberArray(record['knotsU'], 'controlNet.knotsU')
  const knotsV = requireNumberArray(record['knotsV'], 'controlNet.knotsV')
  const multiplicitiesU = requireNumberArray(
    record['multiplicitiesU'],
    'controlNet.multiplicitiesU',
  ).map((item) => requireInteger(item, 'controlNet.multiplicitiesU 项', 1))
  const multiplicitiesV = requireNumberArray(
    record['multiplicitiesV'],
    'controlNet.multiplicitiesV',
  ).map((item) => requireInteger(item, 'controlNet.multiplicitiesV 项', 1))
  if (knotsU.length !== multiplicitiesU.length || knotsV.length !== multiplicitiesV.length) {
    throw protocolError('controlNet 的 knots 与 multiplicities 长度必须一一对应。')
  }
  return {
    surfaceId: requireString(record['surfaceId'], 'controlNet.surfaceId'),
    degreeU,
    degreeV,
    poles,
    weights,
    rational: requireBoolean(record['rational'], 'controlNet.rational'),
    knotsU,
    knotsV,
    multiplicitiesU,
    multiplicitiesV,
    periodic: requireBoolean(record['periodic'], 'controlNet.periodic'),
  }
}

/** 校验 `createBsplineSurface` 结果。 */
export function parseSurfaceResult(value: unknown): NativeSurfaceResult {
  const record = requireRecord(value, 'createBsplineSurface 结果')
  return {
    surfaceId: requireString(record['surfaceId'], 'createBsplineSurface.surfaceId'),
    controlNet: parseControlNet(record['controlNet']),
  }
}
