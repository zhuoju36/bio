/**
 * 本地 **Node sidecar** 的线协议（P164 阶段 A）。
 *
 * ## 形态
 *
 * 一个子进程只处理**一次**求解。stdin 收一行请求，stdout 按 NDJSON 回消息：
 *
 * ```text
 * 主进程 ──solve.request（一行 JSON）──▶ sidecar: stdin
 * sidecar ──ready / log / result / error（每行一条 JSON）──▶ 主进程: stdout
 * ```
 *
 * 为什么是 NDJSON 而不是复用 `worker_threads`：这一层的目标是证明"求解可以在
 * 主进程之外执行，并替换成原生 / 远程后端"。一行一条消息、只依赖标准输入输出，
 * 原生 Rust 进程与远程任务服务都能直接实现同一套语义（见
 * `docs/roadmap-solve-backends.md`）。
 *
 * ## 严格校验与大小上限
 *
 * 子进程是**另一个程序**的边界：不能假设它一定按协议说话。所有入站行都经过
 * {@link parseSolveSidecarLine} 的结构校验；畸形行变成可操作的
 * `sidecar-protocol-invalid`，而不是让主进程读到半截对象再在别处 TypeError。
 * 单行大小另有上限（防止一方 bug 把对端内存吃满）。
 *
 * ## Float64Array 怎么过 JSON
 *
 * `AnalysisRun.result` 里有大量 `Float64Array` / `Uint32Array`（位移、反力、端力
 * 表、模态振型、时程历史）。`JSON.stringify` 会把 TypedArray 变成 `{"0":…}` 对象，
 * 读回来既不是数组也不是 TypedArray，下游 `Array.from` / `instanceof` 全部失真。
 *
 * 本协议在**传输边界**用一种显式标记编码：
 *
 * ```json
 * { "$bioTypedArray": "Float64Array", "values": [0.1, 0.2] }
 * ```
 *
 * 数值里的 `NaN` / `±Infinity` / `-0` 也单独标记（JSON 会把它们变成 `null` / `0`，
 * 而 `-0` 与 `NaN` 在工程结果里都可能真实出现）。解码按标记还原具体的
 * TypedArray 构造器，保证 sidecar 与 worker 的 `AnalysisRun` **逐位同形**。
 * 请求方向的文档是纯 JSON（`ProjectDocument` 不含 TypedArray），不走这套编解码。
 */

import type { AnalysisRun, SolveLogEntry } from '@building-in-one/bio-plugin-struct-workbench'

import type { SolveWorkerInput } from './solve-worker-protocol.ts'
import { parseSolveWorkerInput } from './solve-worker-protocol.ts'
import type { SolveNativeStatus } from './solve-worker-protocol.ts'

/** 请求行的 `type`（与响应消息的 `type` 同一命名空间）。 */
export const SOLVE_SIDECAR_REQUEST_TYPE = 'solve.request'

/** 找不到 sidecar 入口脚本（spawn `ENOENT`）。 */
export const SOLVE_SIDECAR_MISSING = 'sidecar-missing'
/** 子进程启动失败：spawn 报错，或还没发出 `ready` 就退出。 */
export const SOLVE_SIDECAR_START_FAILED = 'sidecar-start-failed'
/** 子进程在 `ready` 之后意外退出（崩溃 / 被外部杀掉），没有 result/error。 */
export const SOLVE_SIDECAR_CRASHED = 'sidecar-crashed'
/** 子进程输出不符合 NDJSON 协议（非 JSON、未知 type、字段缺失、超长行）。 */
export const SOLVE_SIDECAR_PROTOCOL_INVALID = 'sidecar-protocol-invalid'

/**
 * 单行上限（字符数）。超过就按协议错误处理。
 *
 * 64 M 字符足够放下网架级别的 8.8 MB 结果与更大的模型；上限存在的意义是
 * "对端出了 bug 时不要无限涨内存"，不是限制正常模型。
 */
export const SOLVE_SIDECAR_MAX_LINE_CHARS = 64 * 1024 * 1024

/** 主进程 → sidecar 的请求。 */
export interface SolveSidecarRequest extends SolveWorkerInput {
  readonly type: typeof SOLVE_SIDECAR_REQUEST_TYPE
  /** 主进程生成的 solveId（当前响应消息不回传，用于日志与诊断对齐）。 */
  readonly id: string
}

/** sidecar → 主进程的消息。 */
export type SolveSidecarMessage =
  /** 内核已加载、环境已就绪；`loadMs` 是子进程内的启动耗时。 */
  | {
      readonly type: 'ready'
      readonly loadMs: number
      /** 原生后端握手状态（含 PID，供主进程强制终止时兜底清理）。 */
      readonly native?: SolveNativeStatus
    }
  /** 一条求解日志（与 `service.run({onLog})` 的条目同形）。 */
  | { readonly type: 'log'; readonly entry: SolveLogEntry }
  /**
   * 原生后端会话状态更新（sidecar 超时自动重启后 PID / session 变化）。
   *
   * 与 worker 的 `native-status` 同义；主进程据此更新 `record.nativePid`
   * 与宿主诊断，不能只依赖 `ready` 的首次握手快照。
   */
  | { readonly type: 'native-status'; readonly native: SolveNativeStatus }
  /** 一次完整求解的 `AnalysisRun`（TypedArray 已由本模块编解码）。 */
  | { readonly type: 'result'; readonly run: AnalysisRun }
  /** 可操作失败；`code` 是稳定英文标识，`message` 是中文原文。 */
  | { readonly type: 'error'; readonly code: string; readonly message: string }

const TYPED_ARRAY_MARKER = '$bioTypedArray'
const NUMBER_MARKER = '$bioNumber'

const TYPED_ARRAY_NAMES = [
  'Float64Array',
  'Float32Array',
  'Uint32Array',
  'Int32Array',
  'Uint16Array',
  'Int16Array',
  'Uint8Array',
  'Int8Array',
  'Uint8ClampedArray',
] as const

type TypedArrayName = (typeof TYPED_ARRAY_NAMES)[number]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 任意异常 → 一行可读文本（`String` 对畸形对象可能抛，这里不冒险）。 */
export function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

function isTypedArrayName(value: string): value is TypedArrayName {
  return (TYPED_ARRAY_NAMES as readonly string[]).includes(value)
}

/** 把 TypedArray 编成带标记的普通对象（`JSON.stringify` 的 replacer）。 */
function encodeValue(_key: string, value: unknown): unknown {
  if (typeof value === 'number') {
    // JSON 没有 NaN / Infinity；-0 会被写成 0。结果数组里这三种都可能出现，
    // 静默改写会让 sidecar 与 worker 的数值不再逐位一致。
    if (Number.isNaN(value)) return { [NUMBER_MARKER]: 'NaN' }
    if (value === Number.POSITIVE_INFINITY) return { [NUMBER_MARKER]: 'Infinity' }
    if (value === Number.NEGATIVE_INFINITY) return { [NUMBER_MARKER]: '-Infinity' }
    if (Object.is(value, -0)) return { [NUMBER_MARKER]: '-0' }
    return value
  }
  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
    const name = value.constructor.name
    if (!isTypedArrayName(name)) {
      throw new Error(
        `sidecar 协议无法编码类型化数组 ${name}：只支持 ${TYPED_ARRAY_NAMES.join('、')}。` +
          '如果求解结果新增了别的数组类型，请同步扩展 solve-sidecar-protocol.ts 的编解码。',
      )
    }
    // ArrayBuffer.isView 已收窄到 ArrayBufferView；数值 TypedArray 都可按
    // ArrayLike<number> 读（BigInt 数组不在支持清单里，上面已拒绝）。
    const numbers = Array.from(value as unknown as ArrayLike<number>)
    return { [TYPED_ARRAY_MARKER]: name, values: numbers }
  }
  return value
}

/** 按标记还具体的 TypedArray；未知标记 / 非数值项直接报协议错误。 */
function decodeTypedArray(name: unknown, values: unknown): Float64Array | Float32Array | Uint32Array | Int32Array | Uint16Array | Int16Array | Uint8Array | Int8Array | Uint8ClampedArray {
  if (typeof name !== 'string' || !isTypedArrayName(name)) {
    throw new Error(
      `sidecar 结果里出现未知的类型化数组标记「${String(name)}」：` +
        `只支持 ${TYPED_ARRAY_NAMES.join('、')}。请升级主进程与 sidecar 到同一版本。`,
    )
  }
  if (!Array.isArray(values) || !values.every((entry) => typeof entry === 'number')) {
    throw new Error(
      `sidecar 结果的类型化数组 ${name} 缺少数值数组 values：` +
        '协议要求 { $bioTypedArray, values: number[] }。',
    )
  }
  const numbers = values as readonly number[]
  switch (name) {
    case 'Float64Array':
      return Float64Array.from(numbers)
    case 'Float32Array':
      return Float32Array.from(numbers)
    case 'Uint32Array':
      return Uint32Array.from(numbers)
    case 'Int32Array':
      return Int32Array.from(numbers)
    case 'Uint16Array':
      return Uint16Array.from(numbers)
    case 'Int16Array':
      return Int16Array.from(numbers)
    case 'Uint8Array':
      return Uint8Array.from(numbers)
    case 'Int8Array':
      return Int8Array.from(numbers)
    case 'Uint8ClampedArray':
      return Uint8ClampedArray.from(numbers)
  }
}

/** `JSON.parse` 的 reviver：把标记还原成 TypedArray / 特殊数值。 */
function decodeValue(_key: string, value: unknown): unknown {
  if (!isRecord(value)) return value
  if (TYPED_ARRAY_MARKER in value) {
    return decodeTypedArray(value[TYPED_ARRAY_MARKER], value['values'])
  }
  const marker = value[NUMBER_MARKER]
  if (typeof marker === 'string' && Object.keys(value).length === 1) {
    switch (marker) {
      case 'NaN':
        return Number.NaN
      case 'Infinity':
        return Number.POSITIVE_INFINITY
      case '-Infinity':
        return Number.NEGATIVE_INFINITY
      case '-0':
        return -0
      default:
        throw new Error(
          `sidecar 协议不认识的特殊数值标记「${marker}」：` +
            '只支持 NaN / Infinity / -Infinity / -0（大小写与符号必须完全一致）。',
        )
    }
  }
  return value
}

/** 一行请求（含换行符），直接写进子进程 stdin。 */
export function encodeSolveSidecarRequest(input: SolveWorkerInput, id: string): string {
  const request: SolveSidecarRequest = {
    type: SOLVE_SIDECAR_REQUEST_TYPE,
    id,
    document: input.document,
    workspaceId: input.workspaceId,
    ...(input.caseName === undefined ? {} : { caseName: input.caseName }),
    ...(input.caseNames === undefined ? {} : { caseNames: input.caseNames }),
    ...(input.femrsModule === undefined ? {} : { femrsModule: input.femrsModule }),
    ...(input.femrsSidecarBin === undefined ? {} : { femrsSidecarBin: input.femrsSidecarBin }),
    specializationIds: input.specializationIds,
    ...(input.specializations === undefined ? {} : { specializations: input.specializations }),
  }
  return JSON.stringify(request)
}

/** 一条响应消息（含换行符），直接写进子进程 stdout。 */
export function encodeSolveMessage(message: SolveSidecarMessage): string {
  const text = JSON.stringify(message, encodeValue)
  if (text === undefined) {
    throw new Error('sidecar 消息无法序列化成 JSON：请检查消息里是否混入了函数 / Symbol。')
  }
  return `${text}\n`
}

/** 解析请求行；畸形输入抛可操作错误（HTTP 层会转成 `sidecar-protocol-invalid`）。 */
export function parseSolveSidecarRequestLine(line: string): SolveSidecarRequest {
  const text = line.replace(/\r$/, '').trim()
  if (text === '') {
    throw new Error(
      'solve-sidecar 收到的请求是空行：stdin 第一行必须是 {type:"solve.request", …} 的 JSON。',
    )
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    throw new Error(
      `solve-sidecar 收到的请求不是合法 JSON：${messageOf(error)}。` +
        `请求原文前 160 字符：${text.slice(0, 160)}`,
    )
  }
  return parseSolveSidecarRequest(value)
}

/** 结构校验请求；字段含义与 `SolveWorkerInput` 完全一致。 */
export function parseSolveSidecarRequest(value: unknown): SolveSidecarRequest {
  if (!isRecord(value)) {
    throw new Error(
      'solve-sidecar 请求必须是 JSON 对象（含 type / id / document / workspaceId / femrsModule / specializationIds）。',
    )
  }
  if (value['type'] !== SOLVE_SIDECAR_REQUEST_TYPE) {
    throw new Error(
      `solve-sidecar 请求的 type 必须是「${SOLVE_SIDECAR_REQUEST_TYPE}」，` +
        `收到的是「${String(value['type'])}」。`,
    )
  }
  const id = value['id']
  if (typeof id !== 'string' || id === '') {
    throw new Error(
      'solve-sidecar 请求缺少 id（非空字符串）：主进程用它把日志与本次求解对齐。',
    )
  }
  // 复用 worker 的输入校验，避免两种后端的文档 / 工况 / 特化校验各写一套。
  const input = parseSolveWorkerInput(
    {
      document: value['document'],
      workspaceId: value['workspaceId'],
      ...(value['caseName'] === undefined ? {} : { caseName: value['caseName'] }),
      ...(value['caseNames'] === undefined ? {} : { caseNames: value['caseNames'] }),
      ...(value['femrsModule'] === undefined ? {} : { femrsModule: value['femrsModule'] }),
      ...(value['femrsSidecarBin'] === undefined
        ? {}
        : { femrsSidecarBin: value['femrsSidecarBin'] }),
      specializationIds: value['specializationIds'],
      ...(value['specializations'] === undefined
        ? {}
        : { specializations: value['specializations'] }),
    },
    '求解 sidecar',
  )
  return { type: SOLVE_SIDECAR_REQUEST_TYPE, id, ...input }
}

/** 严格校验 `AnalysisRun` 的**下游必需**骨架（解析后仍按运行时数据对待）。 */
function parseRun(value: unknown): AnalysisRun {
  if (!isRecord(value)) {
    throw new Error('sidecar 结果消息缺少 run 对象：result 行必须是 {type:"result", run}。')
  }
  for (const field of ['solverId', 'inputHash', 'derivedFingerprint', 'ranAt'] as const) {
    const raw = value[field]
    if (typeof raw !== 'string' || raw === '') {
      throw new Error(`sidecar 结果的 run.${field} 必须是非空字符串（收到 ${String(raw)}）。`)
    }
  }
  const dofs = value['dofs']
  if (typeof dofs !== 'number' || !Number.isInteger(dofs) || dofs <= 0) {
    throw new Error(`sidecar 结果的 run.dofs 必须是正整数（收到 ${String(dofs)}）。`)
  }
  const elapsedMs = value['elapsedMs']
  if (typeof elapsedMs !== 'number' || !Number.isFinite(elapsedMs) || elapsedMs < 0) {
    throw new Error(`sidecar 结果的 run.elapsedMs 必须是非负有限数（收到 ${String(elapsedMs)}）。`)
  }
  const result = value['result']
  if (!isRecord(result)) {
    throw new Error('sidecar 结果的 run.result 必须是对象（含 cases / combinations / provenance）。')
  }
  for (const field of ['cases', 'combinations', 'statuses', 'problems', 'provenance'] as const) {
    if (!isRecord(result[field])) {
      throw new Error(`sidecar 结果的 run.result.${field} 必须是对象（收到 ${String(result[field])}）。`)
    }
  }
  // 断言说明：上面已逐项校验下游实际读取的字段；`AnalysisRun` 的其余字段是
  // 可选元数据（warnings / caseName …），协议不为它们补假值，缺省即"没有"。
  return value as unknown as AnalysisRun
}

/** 校验原生后端状态消息；字段缺失/类型错按协议错误处理。 */
function parseNativeStatus(value: unknown, where = 'ready.native'): SolveNativeStatus {
  if (!isRecord(value)) {
    throw new Error(`sidecar 的 ${where} 必须是对象或省略。`)
  }
  const configured = value['configured']
  const binaryPath = value['binaryPath']
  const ready = value['ready']
  const pid = value['pid']
  const protocolVersion = value['protocolVersion']
  const kernelVersion = value['kernelVersion']
  const sessionId = value['sessionId']
  const capabilities = value['capabilities']
  const error = value['error']
  const errorCode = value['errorCode']
  if (typeof configured !== 'boolean' || typeof ready !== 'boolean') {
    throw new Error(`sidecar 的 ${where}.configured / ready 必须是布尔值。`)
  }
  if (binaryPath !== null && typeof binaryPath !== 'string') {
    throw new Error(`sidecar 的 ${where}.binaryPath 必须是字符串或 null。`)
  }
  if (pid !== null && (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0)) {
    throw new Error(`sidecar 的 ${where}.pid 必须是正整数或 null。`)
  }
  if (
    protocolVersion !== null &&
    (typeof protocolVersion !== 'number' || !Number.isInteger(protocolVersion))
  ) {
    throw new Error(`sidecar 的 ${where}.protocolVersion 必须是整数或 null。`)
  }
  if (kernelVersion !== null && typeof kernelVersion !== 'string') {
    throw new Error(`sidecar 的 ${where}.kernelVersion 必须是字符串或 null。`)
  }
  if (sessionId !== null && typeof sessionId !== 'string') {
    throw new Error(`sidecar 的 ${where}.sessionId 必须是字符串或 null。`)
  }
  if (error !== null && typeof error !== 'string') {
    throw new Error(`sidecar 的 ${where}.error 必须是字符串或 null。`)
  }
  if (errorCode !== null && typeof errorCode !== 'string') {
    throw new Error(`sidecar 的 ${where}.errorCode 必须是字符串或 null。`)
  }
  let parsedCapabilities: SolveNativeStatus['capabilities'] = null
  if (capabilities !== null) {
    if (!isRecord(capabilities)) {
      throw new Error(`sidecar 的 ${where}.capabilities 必须是对象或 null。`)
    }
    const lists: Record<'analysis' | 'elements' | 'features', readonly string[]> = {
      analysis: [],
      elements: [],
      features: [],
    }
    for (const key of ['analysis', 'elements', 'features'] as const) {
      const list = capabilities[key]
      if (!Array.isArray(list) || list.some((entry) => typeof entry !== 'string')) {
        throw new Error(`sidecar 的 ${where}.capabilities.${key} 必须是字符串数组。`)
      }
      lists[key] = list as readonly string[]
    }
    parsedCapabilities = lists
  }
  return {
    configured,
    binaryPath,
    ready,
    pid,
    protocolVersion,
    kernelVersion,
    sessionId,
    capabilities: parsedCapabilities,
    error,
    errorCode,
  }
}

function parseLogEntry(value: unknown): SolveLogEntry {
  if (!isRecord(value)) {
    throw new Error('sidecar 的 log 消息缺少 entry 对象：协议是 {type:"log", entry}。')
  }
  const at = value['at']
  const level = value['level']
  const scope = value['scope']
  const message = value['message']
  if (typeof at !== 'string' || at === '') {
    throw new Error('sidecar 日志 entry.at 必须是非空 ISO 时间字符串。')
  }
  if (level !== 'info' && level !== 'warn' && level !== 'error') {
    throw new Error(`sidecar 日志 entry.level 只能是 info / warn / error（收到 ${String(level)}）。`)
  }
  if (typeof scope !== 'string' || scope === '') {
    throw new Error('sidecar 日志 entry.scope 必须是非空字符串（如 run / model / case:恒载）。')
  }
  if (typeof message !== 'string') {
    throw new Error('sidecar 日志 entry.message 必须是字符串。')
  }
  return { at, level, scope, message }
}

/** 结构校验一条响应消息。 */
export function parseSolveMessage(value: unknown): SolveSidecarMessage {
  if (!isRecord(value)) {
    throw new Error('sidecar 输出的每条消息必须是 JSON 对象（NDJSON，一行一条）。')
  }
  const type = value['type']
  switch (type) {
    case 'ready': {
      const loadMs = value['loadMs']
      if (typeof loadMs !== 'number' || !Number.isFinite(loadMs) || loadMs < 0) {
        throw new Error(`sidecar 的 ready.loadMs 必须是非负有限数（收到 ${String(loadMs)}）。`)
      }
      const native = value['native']
      return {
        type: 'ready',
        loadMs,
        ...(native === undefined ? {} : { native: parseNativeStatus(native) }),
      }
    }
    case 'log':
      return { type: 'log', entry: parseLogEntry(value['entry']) }
    case 'native-status':
      return {
        type: 'native-status',
        native: parseNativeStatus(value['native'], 'native-status.native'),
      }
    case 'result':
      return { type: 'result', run: parseRun(value['run']) }
    case 'error': {
      const code = value['code']
      const message = value['message']
      if (typeof code !== 'string' || code === '') {
        throw new Error('sidecar 的 error.code 必须是非空字符串（稳定英文标识）。')
      }
      if (typeof message !== 'string' || message === '') {
        throw new Error('sidecar 的 error.message 必须是非空中文原文：失败必须可操作。')
      }
      return { type: 'error', code, message }
    }
    default:
      throw new Error(
        `sidecar 输出了未知消息类型「${String(type)}」：只允许 ready / log / native-status / result / error。` +
          '如果这是依赖里的 console.log，请改到 stderr（stdout 只走协议）。',
      )
  }
}

/** 校验单行大小；`maxChars` 可注入，便于用很小的上限覆盖这条判定。 */
export function assertSolveSidecarLineSize(
  line: string,
  maxChars: number = SOLVE_SIDECAR_MAX_LINE_CHARS,
): void {
  if (line.length <= maxChars) return
  throw new Error(
    `sidecar 输出单行超过 ${maxChars} 字符上限：` +
      '本次求解没有拿到结果。若模型确实很大，请暂时改用 SOLVE_RUNTIME=worker 或拆分模型。',
  )
}

/** 解析 stdout 的一行；畸形 / 超长 / 未知消息都抛可操作错误。 */
export function parseSolveSidecarLine(line: string): SolveSidecarMessage {
  const text = line.replace(/\r$/, '')
  if (text.trim() === '') {
    throw new Error(
      'sidecar 输出了空行：NDJSON 一行一条消息，不允许多余空行（日志必须走 log 消息或 stderr）。',
    )
  }
  assertSolveSidecarLineSize(text)
  let value: unknown
  try {
    value = JSON.parse(text, decodeValue)
  } catch (error) {
    throw new Error(
      `sidecar 输出的不是合法 NDJSON：${messageOf(error)}。` +
        `该行前 160 字符：${text.slice(0, 160)}`,
    )
  }
  try {
    return parseSolveMessage(value)
  } catch (error) {
    throw new Error(
      `${messageOf(error)}该行前 160 字符：${text.slice(0, 160)}`,
    )
  }
}
