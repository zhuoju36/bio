/**
 * 原生 `femrs --sidecar` **协议 v2** 的编解码与校验（`docs/plans/femrs-sidecar-protocol-v2.md` §3）。
 *
 * 这一层只关心帧的形状与结果列的解码；进程生命周期与请求相关性在
 * `sidecar-v2-client.ts`，内核调用面在 `backend-native.ts`。
 *
 * v1 客户端（`sidecar-client.ts`）保持不变：两者协议不同，不混改。
 */

import type { FemrsCapabilities, FemrsCapabilityLimits } from './backend.ts'

/** 协议主版本：客户端与服务端必须一致，不做"尽量兼容"。 */
export const FEMRS_SIDECAR_V2_PROTOCOL_VERSION = 2
/** 客户端标识（写进 `hello`，仅用于诊断）。 */
export const FEMRS_SIDECAR_V2_CLIENT_NAME = 'bio-struct-solver-femrs/0.1.3'

/** 协议帧 / 结果解码错误（带稳定分类码，供后端与作业层映射）。 */
export class FemrsSidecarV2ProtocolError extends Error {
  override readonly name = 'FemrsSidecarV2ProtocolError'
  readonly code: string

  constructor(code: string, message: string, options?: { readonly cause?: unknown }) {
    super(message, options)
    this.code = code
  }
}

/** 服务端返回的 `error` 帧。 */
export class FemrsSidecarV2RemoteError extends Error {
  override readonly name = 'FemrsSidecarV2RemoteError'
  readonly code: string
  readonly opIndex: number | undefined
  readonly op: string | undefined

  constructor(error: {
    readonly code: string
    readonly message: string
    readonly opIndex?: number
    readonly op?: string
  }) {
    super(error.message)
    this.code = error.code
    this.opIndex = error.opIndex
    this.op = error.op
  }
}

/** 结果列的 dtype（当前只承诺 f64 / u32）。 */
export type FemrsV2ColumnDtype = 'f64' | 'u32'

export interface FemrsV2Column {
  readonly name: string
  readonly dtype: FemrsV2ColumnDtype
  readonly length: number
  /** 行数组的形状（如模态振型 `[numModes][nDofs]`）；扁平列缺省。 */
  readonly shape?: readonly number[]
}

export interface FemrsV2Ready {
  readonly protocolVersion: number
  readonly kernelVersion: string
  readonly pid?: number
  readonly threads?: number
  readonly sessionId?: string
  readonly capabilities: FemrsCapabilities
}

/** `result.open` 应答（solve 与 query 共用）。 */
export interface FemrsV2ResultOpen {
  readonly resultId: string
  readonly analysis?: string
  readonly kernelVersion?: string
  readonly timingMs?: number
  readonly columns: readonly FemrsV2Column[]
  readonly meta: Readonly<Record<string, unknown>>
}

/** `solve.batch` 的单项结果：普通 `result.open` 字段 + 所属 `caseId`。 */
export interface FemrsV2BatchResultOpen extends FemrsV2ResultOpen {
  readonly caseId: string
}

/** `solve.batch` 应答（一个分解、多列 RHS；逐工况返回结果句柄与列清单）。 */
export interface FemrsV2BatchOpen {
  readonly results: readonly FemrsV2BatchResultOpen[]
  readonly kernelVersion?: string
  readonly timingMs?: number
}

export interface FemrsV2DataFrame {
  readonly resultId: string
  readonly column: string
  readonly offset: number
  readonly count: number
  readonly dtype: FemrsV2ColumnDtype
  readonly encoding: string
  readonly data: string
}

/** 线协议里的一个模型操作：命名参数（由 Bio 侧从位置参数投影而来）。 */
export interface FemrsV2WireOp {
  readonly op: string
  readonly args: Readonly<Record<string, unknown>>
}

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asRecord(value: unknown, where: string): JsonRecord {
  if (!isRecord(value)) {
    throw new FemrsSidecarV2ProtocolError(
      'sidecar-protocol-invalid',
      `${where} 必须是 JSON 对象（实际 ${typeof value}）。`,
    )
  }
  return value
}

function requireString(record: JsonRecord, key: string, where: string): string {
  const value = record[key]
  if (typeof value !== 'string' || value.length === 0) {
    throw new FemrsSidecarV2ProtocolError(
      'sidecar-protocol-invalid',
      `${where}.${key} 必须是非空字符串。`,
    )
  }
  return value
}

function optionalString(record: JsonRecord, key: string, where: string): string | undefined {
  const value = record[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    throw new FemrsSidecarV2ProtocolError(
      'sidecar-protocol-invalid',
      `${where}.${key} 必须是字符串。`,
    )
  }
  return value
}

function requireFiniteNumber(record: JsonRecord, key: string, where: string): number {
  const value = record[key]
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new FemrsSidecarV2ProtocolError(
      'sidecar-protocol-invalid',
      `${where}.${key} 必须是有限数。`,
    )
  }
  return value
}

function stringArray(value: unknown, where: string): readonly string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new FemrsSidecarV2ProtocolError(
      'sidecar-protocol-invalid',
      `${where} 必须是字符串数组。`,
    )
  }
  return value as readonly string[]
}

/** 校验并规范化握手 `capabilities`；缺字段 / 错类型直接拒绝（不静默当空）。 */
export function normalizeFemrsV2Capabilities(raw: unknown): FemrsCapabilities {
  const record = asRecord(raw, 'ready.capabilities')
  const analysis = stringArray(record['analysis'], 'ready.capabilities.analysis')
  const elements = stringArray(record['elements'], 'ready.capabilities.elements')
  const features = stringArray(record['features'], 'ready.capabilities.features')
  const rawLimits = record['limits']
  let limits: FemrsCapabilityLimits | undefined
  if (rawLimits !== undefined && rawLimits !== null) {
    const limitRecord = asRecord(rawLimits, 'ready.capabilities.limits')
    const parsed: {
      ndfMax?: number
      maxOpsPerChunk?: number
      maxBatchOpsPerCase?: number
      maxResults?: number
      maxResultValuesPerRead?: number
    } = {}
    for (const key of [
      'ndfMax',
      'maxOpsPerChunk',
      'maxBatchOpsPerCase',
      'maxResults',
      'maxResultValuesPerRead',
    ] as const) {
      const value = limitRecord[key]
      if (value === undefined || value === null) continue
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
        throw new FemrsSidecarV2ProtocolError(
          'sidecar-protocol-invalid',
          `ready.capabilities.limits.${key} 必须是正整数。`,
        )
      }
      parsed[key] = value
    }
    if (Object.keys(parsed).length > 0) limits = parsed
  }
  return {
    analysis: [...analysis],
    elements: [...elements],
    features: [...features],
    ...(limits === undefined ? {} : { limits }),
  }
}

/** 校验 `ready` 帧（握手与 `ping` 之外的会话信息共用）。 */
export function parseFemrsV2Ready(frame: unknown): FemrsV2Ready {
  const record = asRecord(frame, 'ready')
  if (record['type'] !== 'ready') {
    throw new FemrsSidecarV2ProtocolError(
      'sidecar-protocol-invalid',
      `期望 ready 帧，实际 type=${String(record['type'])}。`,
    )
  }
  const protocolVersion = record['protocolVersion']
  if (typeof protocolVersion !== 'number' || !Number.isInteger(protocolVersion)) {
    throw new FemrsSidecarV2ProtocolError(
      'sidecar-protocol-invalid',
      `ready.protocolVersion 必须是整数（实际 ${String(protocolVersion)}）。`,
    )
  }
  if (protocolVersion !== FEMRS_SIDECAR_V2_PROTOCOL_VERSION) {
    throw new FemrsSidecarV2ProtocolError(
      'sidecar-version-mismatch',
      `femrs sidecar 协议版本不匹配：客户端要求 ${FEMRS_SIDECAR_V2_PROTOCOL_VERSION}，` +
        `服务端报告 ${String(protocolVersion)}。v1 → v2 是破坏性变更，客户端与服务端必须一起升级。`,
    )
  }
  const kernelVersion = requireString(record, 'kernelVersion', 'ready')
  const capabilities = normalizeFemrsV2Capabilities(record['capabilities'])
  const pid = record['pid']
  const threads = record['threads']
  const sessionId = optionalString(record, 'sessionId', 'ready')
  return {
    protocolVersion,
    kernelVersion,
    capabilities,
    ...(typeof pid === 'number' && Number.isFinite(pid) ? { pid } : {}),
    ...(typeof threads === 'number' && Number.isFinite(threads) ? { threads } : {}),
    ...(sessionId === undefined ? {} : { sessionId }),
  }
}

/** 解析 `error` 帧（致命 / 非致命由 `code` 决定；这里只做形状校验）。 */
export function parseFemrsV2Error(
  frame: unknown,
): FemrsSidecarV2RemoteError {
  const record = asRecord(frame, 'error')
  if (record['type'] !== 'error') {
    throw new FemrsSidecarV2ProtocolError(
      'sidecar-protocol-invalid',
      `期望 error 帧，实际 type=${String(record['type'])}。`,
    )
  }
  const code = typeof record['code'] === 'string' ? record['code'] : 'unknown_error'
  const message =
    typeof record['message'] === 'string'
      ? record['message']
      : typeof record['error'] === 'string'
        ? record['error']
        : 'femrs sidecar 返回了没有 message 的错误帧'
  const opIndex = record['opIndex']
  const op = record['op']
  return new FemrsSidecarV2RemoteError({
    code,
    message,
    ...(typeof opIndex === 'number' && Number.isFinite(opIndex) ? { opIndex } : {}),
    ...(typeof op === 'string' ? { op } : {}),
  })
}

/** 解析 `result.open` 应答。 */
export function parseFemrsV2ResultOpen(frame: unknown): FemrsV2ResultOpen {
  const record = asRecord(frame, 'result.open')
  if (record['type'] !== 'result.open') {
    throw new FemrsSidecarV2ProtocolError(
      'sidecar-protocol-invalid',
      `期望 result.open 帧，实际 type=${String(record['type'])}。`,
    )
  }
  const resultId = requireString(record, 'resultId', 'result.open')
  const rawColumns = record['columns']
  if (!Array.isArray(rawColumns)) {
    throw new FemrsSidecarV2ProtocolError(
      'sidecar-protocol-invalid',
      'result.open.columns 必须是数组。',
    )
  }
  const columns: FemrsV2Column[] = rawColumns.map((entry, index) => {
    const column = asRecord(entry, `result.open.columns[${index}]`)
    const name = requireString(column, 'name', `result.open.columns[${index}]`)
    const dtype = column['dtype']
    if (dtype !== 'f64' && dtype !== 'u32') {
      throw new FemrsSidecarV2ProtocolError(
        'sidecar-protocol-invalid',
        `result.open.columns[${index}].dtype=${String(dtype)} 不受支持（只承诺 f64 / u32）。`,
      )
    }
    const length = column['length']
    if (typeof length !== 'number' || !Number.isInteger(length) || length < 0) {
      throw new FemrsSidecarV2ProtocolError(
        'sidecar-protocol-invalid',
        `result.open.columns[${index}].length 必须是非负整数。`,
      )
    }
    const rawShape = column['shape']
    let shape: readonly number[] | undefined
    if (rawShape !== undefined) {
      if (
        !Array.isArray(rawShape) ||
        rawShape.some((dim) => typeof dim !== 'number' || !Number.isInteger(dim) || dim < 0)
      ) {
        throw new FemrsSidecarV2ProtocolError(
          'sidecar-protocol-invalid',
          `result.open.columns[${index}].shape 必须是非负整数数组。`,
        )
      }
      shape = [...(rawShape as number[])]
    }
    return { name, dtype, length, ...(shape === undefined ? {} : { shape }) }
  })
  const analysis = optionalString(record, 'analysis', 'result.open')
  const kernelVersion = optionalString(record, 'kernelVersion', 'result.open')
  const timingMs = record['timingMs']
  return {
    resultId,
    columns,
    meta: isRecord(record['meta']) ? record['meta'] : {},
    ...(analysis === undefined ? {} : { analysis }),
    ...(kernelVersion === undefined ? {} : { kernelVersion }),
    ...(typeof timingMs === 'number' && Number.isFinite(timingMs) ? { timingMs } : {}),
  }
}

/**
 * 解析 `solve.batch` 应答。
 *
 * 服务端把每个工况的结果表示成 `result.open` 帧（含 `caseId`）并放在
 * `results` 数组里；这里复用单结果解析器校验每一列，避免批量路径悄悄放宽
 * 协议校验。缺少 `caseId`、顺序 / 数量不符由调用方按请求的 case 再核对。
 */
export function parseFemrsV2BatchOpen(frame: unknown): FemrsV2BatchOpen {
  const record = asRecord(frame, 'results.open')
  if (record['type'] !== 'results.open') {
    throw new FemrsSidecarV2ProtocolError(
      'sidecar-protocol-invalid',
      `期望 results.open 帧，实际 type=${String(record['type'])}。`,
    )
  }
  const rawResults = record['results']
  if (!Array.isArray(rawResults)) {
    throw new FemrsSidecarV2ProtocolError(
      'sidecar-protocol-invalid',
      'results.open.results 必须是数组。',
    )
  }
  const results = rawResults.map((entry, index) => {
    const where = `results.open.results[${index}]`
    const entryRecord = asRecord(entry, where)
    const caseId = requireString(entryRecord, 'caseId', where)
    return { ...parseFemrsV2ResultOpen(entry), caseId }
  })
  const kernelVersion = optionalString(record, 'kernelVersion', 'results.open')
  const timingMs = record['timingMs']
  return {
    results,
    ...(kernelVersion === undefined ? {} : { kernelVersion }),
    ...(typeof timingMs === 'number' && Number.isFinite(timingMs) ? { timingMs } : {}),
  }
}

/** 解析 `result.data` 应答。 */
export function parseFemrsV2Data(frame: unknown): FemrsV2DataFrame {
  const record = asRecord(frame, 'result.data')
  if (record['type'] !== 'result.data') {
    throw new FemrsSidecarV2ProtocolError(
      'sidecar-protocol-invalid',
      `期望 result.data 帧，实际 type=${String(record['type'])}。`,
    )
  }
  const resultId = requireString(record, 'resultId', 'result.data')
  const column = requireString(record, 'column', 'result.data')
  const offset = requireFiniteNumber(record, 'offset', 'result.data')
  const count = requireFiniteNumber(record, 'count', 'result.data')
  const dtype = record['dtype']
  if (dtype !== 'f64' && dtype !== 'u32') {
    throw new FemrsSidecarV2ProtocolError(
      'sidecar-protocol-invalid',
      `result.data.dtype=${String(dtype)} 不受支持（只承诺 f64 / u32）。`,
    )
  }
  const encoding = requireString(record, 'encoding', 'result.data')
  const data = record['data']
  if (typeof data !== 'string') {
    throw new FemrsSidecarV2ProtocolError(
      'sidecar-protocol-invalid',
      'result.data.data 必须是 base64 字符串。',
    )
  }
  return {
    resultId,
    column,
    offset,
    count,
    dtype,
    encoding,
    data,
  }
}

export function parseFemrsV2ResultId(frame: unknown, expectedType: string): string {
  const record = asRecord(frame, expectedType)
  if (record['type'] !== expectedType) {
    throw new FemrsSidecarV2ProtocolError(
      'sidecar-protocol-invalid',
      `期望 ${expectedType} 帧，实际 type=${String(record['type'])}。`,
    )
  }
  if (expectedType === 'result.released') {
    return typeof record['resultId'] === 'string' ? record['resultId'] : ''
  }
  if (expectedType === 'model.released') {
    return typeof record['modelId'] === 'string' ? record['modelId'] : ''
  }
  return ''
}

/** f64 结果列：小端 IEEE-754 位模式 base64（保留 NaN / ±Infinity / -0 的位模式）。 */
export function encodeF64Base64(values: Float64Array): string {
  const buffer = Buffer.alloc(values.length * 8)
  for (let index = 0; index < values.length; index += 1) {
    buffer.writeDoubleLE(values[index]!, index * 8)
  }
  return buffer.toString('base64')
}

export function decodeF64Base64(text: string): Float64Array {
  const buffer = Buffer.from(text, 'base64')
  if (buffer.length % 8 !== 0) {
    throw new FemrsSidecarV2ProtocolError(
      'sidecar-protocol-invalid',
      `f64 base64 数据长度 ${buffer.length} 不是 8 的倍数。`,
    )
  }
  const values = new Float64Array(buffer.length / 8)
  for (let index = 0; index < values.length; index += 1) {
    values[index] = buffer.readDoubleLE(index * 8)
  }
  return values
}

/** u32 结果列：小端 base64。 */
export function encodeU32Base64(values: Uint32Array): string {
  const buffer = Buffer.alloc(values.length * 4)
  for (let index = 0; index < values.length; index += 1) {
    buffer.writeUInt32LE(values[index]!, index * 4)
  }
  return buffer.toString('base64')
}

export function decodeU32Base64(text: string): Uint32Array {
  const buffer = Buffer.from(text, 'base64')
  if (buffer.length % 4 !== 0) {
    throw new FemrsSidecarV2ProtocolError(
      'sidecar-protocol-invalid',
      `u32 base64 数据长度 ${buffer.length} 不是 4 的倍数。`,
    )
  }
  const values = new Uint32Array(buffer.length / 4)
  for (let index = 0; index < values.length; index += 1) {
    values[index] = buffer.readUInt32LE(index * 4)
  }
  return values
}

/**
 * 按 `result.data` 的 `dtype` / `encoding` 解码并校验 `count`。
 *
 * 不静默截断 / 补 0：长度不符直接报协议错误。
 */
export function decodeFemrsV2ColumnData(
  frame: FemrsV2DataFrame,
  expectedDtype: FemrsV2ColumnDtype,
): Float64Array | Uint32Array {
  if (frame.dtype !== expectedDtype) {
    throw new FemrsSidecarV2ProtocolError(
      'sidecar-protocol-invalid',
      `结果列 ${frame.column} 的 dtype=${frame.dtype}，期望 ${expectedDtype}。`,
    )
  }
  const expectedEncoding = frame.dtype === 'f64' ? 'f64le-base64' : 'u32le-base64'
  if (frame.encoding !== expectedEncoding) {
    throw new FemrsSidecarV2ProtocolError(
      'sidecar-protocol-invalid',
      `结果列 ${frame.column} 的 encoding=${frame.encoding}，期望 ${expectedEncoding}。`,
    )
  }
  const values =
    frame.dtype === 'f64' ? decodeF64Base64(frame.data) : decodeU32Base64(frame.data)
  if (values.length !== frame.count) {
    throw new FemrsSidecarV2ProtocolError(
      'sidecar-protocol-invalid',
      `结果列 ${frame.column} 的 ${frame.encoding} 数据长度 ${values.length} 与 count=${frame.count} 不符。`,
    )
  }
  return values
}
