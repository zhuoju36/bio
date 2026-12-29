/**
 * 求解 worker 的**消息协议**（P9）。
 *
 * 一个 worker 只处理**一次**求解，方向只有两条：
 *
 * ```
 * 主线程 ──workerData──▶ worker：一次求解的全部输入（已解析好的文档）
 * worker ──parentPort──▶ 主线程：ready / log / result / error
 * ```
 *
 * ## 为什么输入是"已解析好的文档"而不是 workspace 名
 *
 * 文档归属与"工作台当前文档"只有主线程知道（`DocumentSession` + 活动 profile 的
 * 工作台），worker 里再实现一遍解析会得出第二套"要算哪份模型"的答案。
 * 所以主线程先用与 `/api/state` 同一条解析把文档定下来，worker 只负责
 * `open(document)` + `run()`；`sections` 已经在装配时换算进文档，不再单独传。
 *
 * ## 为什么 `result` 直接回 `AnalysisRun` 而不是 JSON 字符串
 *
 * `worker_threads` 的 `postMessage` 走结构化克隆：`Float64Array` / 普通对象都能
 * 原样过线，不需要在 worker 里先 `JSON.stringify` 再在主线程 `JSON.parse`。
 * 那一步会把类型化数组退化成普通对象，正是响应序列化要避免的形态。
 */

import type { ProjectDocumentV8, StructSpecialization } from '@building-in-one/bio-struct-analysis'
import type { AnalysisRun, SolveLogEntry } from '@building-in-one/bio-plugin-struct-workbench'
import type { ValueSpec } from '@building-in-one/bio-sdk'

/**
 * 分组的属性声明（`ValueSpec` 的纯数据形态；ADR-0085）。
 *
 * worker 不 import 特化插件代码，只靠这份元数据重建文档校验所需的
 * `GroupKindSpec.attributes`。`resolve()` 在 worker 里是空函数：`check()`
 * 与派生只读元数据，从不调用成员解析（ADR-0017 §一§四不变量）。
 */
export interface SerializedGroupKindValidation {
  readonly kind: string
  readonly label: string
  readonly attributes: Readonly<Record<string, ValueSpec>>
}

/** 特化的纯数据描述符：worker / sidecar 与主线程保持同一份校验元数据。 */
export interface SerializedStructSpecialization {
  readonly id: string
  readonly label: string
  readonly groupKinds?: readonly SerializedGroupKindValidation[]
}

/**
 * 从运行中的特化描述符提取可过线的纯数据。
 *
 * 字段是显式挑出来的，而不是 `JSON.parse(JSON.stringify(spec))`：后者会把
 * `resolve()` / `propose()` 的函数与其它实现细节偷偷带上，边界两侧的
 * 形状就不再是"只传校验元数据"。
 */
export function serializeStructSpecialization(
  spec: StructSpecialization,
): SerializedStructSpecialization {
  return {
    id: spec.id,
    label: spec.label,
    ...(spec.groupKinds === undefined
      ? {}
      : {
          groupKinds: spec.groupKinds.map((groupKind) => ({
            kind: groupKind.kind,
            label: groupKind.label,
            attributes: groupKind.attributes,
          })),
        }),
  }
}

/** 请求方（主线程）交给 worker 的全部输入。 */
export interface SolveWorkerInput {
  /**
   * 已经按请求归一好的 **v8 文档**（版本门、截面覆写、会话归属都已在主线程完成）。
   *
   * v7 是求解链路唯一消费的文档形状：显式提交的 v4 / v5 / v6 文档在主线程经
   * `normalizeOpenDocument` 迁移，worker 不再需要 v6 视图。运行时仍会复核形状，
   * 见 {@link parseSolveWorkerInput}。
   */
  readonly document: ProjectDocumentV8
  /** 工作区 id：只用于日志（worker 不再解析工作区）。 */
  readonly workspaceId: string
  /** 只解这一条工况；缺省 = 全部工况（口径与 `run()` 一致）。 */
  readonly caseName?: string
  /** 批量选择要解的工况；与 `caseName` 二选一，缺省 = 全部工况。 */
  readonly caseNames?: readonly string[]
  /** femrs 的 Node 目标 WASM 产物路径（可选：已提供原生 femrsSidecarBin 时可省略，ADR-0080）。 */
  readonly femrsModule?: string
  /**
   * 原生 femrs sidecar 二进制路径（`femrs --sidecar-v2`）；缺省 / 空 = 不启用
   * 原生后端（只走 WASM）。主线程按插件配置 / `FEMRS_SIDECAR_BIN` / 默认安装
   * 目录解析；求解宿主据此接入 `FemrsNativeBackend`。
   */
  readonly femrsSidecarBin?: string
  /**
   * 主线程当前装配的**特化 id**（如 `['multistory']`）。
   *
   * 不是装饰：`check()` 用特化注册表判定分组种类与项目声明，worker 少装一个
   * 特化就会多出 `group-kind-unknown` / `specialization-missing` warning，
   * 与主线程的结论不再一致。worker 启动时逐项核对，缺任何一个都**显式失败**
   * （{@link SOLVE_WORKER_SPECIALIZATION_MISSING}），而不是静默降级。
   */
  readonly specializationIds: readonly string[]
  /**
   * 与 {@link specializationIds} 并行的**纯数据特化描述符**（ADR-0085）。
   *
   * 主线程在求解前从 `ctx.structSpecializations.list()` 实时提取；worker 用它们
   * 重建 `StructSpecialization`（含 groupKinds 属性声明），使 `check()` 与主线程
   * 完全一致，而不必在 worker 里静态 import 任何特化插件。
   */
  readonly specializations?: readonly SerializedStructSpecialization[]
}

/** worker → 主线程的消息。 */
export type SolveWorkerMessage =
  /** 内核已加载、环境已就绪（用于测量启动开销；不转发给客户端）。 */
  | {
      readonly type: 'ready'
      readonly loadMs: number
      /** 原生后端握手状态（含 PID，供主线程强制终止时兜底清理子进程）。 */
      readonly native?: SolveNativeStatus
    }
  /** 一条求解日志（与 `service.run({onLog})` 的条目同形）。 */
  | { readonly type: 'log'; readonly entry: SolveLogEntry }
  /**
   * 原生后端会话状态更新（sidecar 超时自动重启后 PID / session 变化）。
   *
   * 主线程据此更新 `record.nativePid` 与宿主诊断状态；不能只依赖 `ready`
   * 里的首次握手快照，否则强制清理会去杀已经退出的旧 pid。
   */
  | { readonly type: 'native-status'; readonly native: SolveNativeStatus }
  /** 一次完整求解的 `AnalysisRun`（结构化克隆）。 */
  | { readonly type: 'result'; readonly run: AnalysisRun }
  /** 宿主收到主线程的 `shutdown` 请求并已关闭原生子进程（取消 / 收起前握手）。 */
  | { readonly type: 'shutdown-ack' }
  /** 可操作失败；`code` 是稳定英文标识，`message` 是中文原文。 */
  | { readonly type: 'error'; readonly code: string; readonly message: string }

/** 缺 femrs 内核 / 内核不可加载（启动失败；消息必须说清怎么补）。 */
export const SOLVE_WORKER_WASM_MISSING = 'wasm-missing'
/** `workerData` 形状不对（编程错误：主线程与本 worker 版本不一致）。 */
export const SOLVE_WORKER_INPUT_INVALID = 'worker-input-invalid'
/** worker 少装了主线程有的特化（等价性无法保证）。 */
export const SOLVE_WORKER_SPECIALIZATION_MISSING = 'worker-specialization-missing'
/** `open()` 拒绝：文档不自洽 / 版本不受支持等。 */
export const SOLVE_WORKER_DOCUMENT_INVALID = 'document-invalid'
/** `run()` 失败：检查 / 派生 / IR 校验 / 选求解器 / 求解器报错。 */
export const SOLVE_WORKER_SOLVE_FAILED = 'solve-failed'

/** 取消：worker 被 terminate；主线程把在途请求翻译成这个稳定 code。 */
export const SOLVE_CANCELLED = 'solve-cancelled'
/** 超时：超过 {@link SOLVE_WORKER_TIMEOUT_MS} 仍未结束，worker 被 terminate。 */
export const SOLVE_TIMEOUT = 'solve-timeout'
/** worker 进程异常退出（没有发出 result/error）。 */
export const SOLVE_WORKER_CRASHED = 'worker-crashed'
/** worker 启动失败（`error` 事件：脚本加载不了等）。 */
export const SOLVE_WORKER_START_FAILED = 'worker-start-failed'

/** 原生后端能力摘要（协议 v2 握手；只用于诊断展示，不是能力判定来源）。 */
export interface SolveNativeCapabilitySummary {
  readonly analysis: readonly string[]
  readonly elements: readonly string[]
  readonly features: readonly string[]
}

/** 原生 femrs sidecar 后端状态（宿主 → 主线程；`/api/solver/sidecar` 诊断）。 */
export interface SolveNativeStatus {
  /** 是否配置了原生二进制（false = 只用 WASM）。 */
  readonly configured: boolean
  readonly binaryPath: string | null
  /** 协议 v2 握手是否成功。 */
  readonly ready: boolean
  /** 原生子进程 PID（握手成功时）；强制终止宿主时用它兜底清理。 */
  readonly pid: number | null
  readonly protocolVersion: number | null
  readonly kernelVersion: string | null
  readonly sessionId: string | null
  readonly capabilities: SolveNativeCapabilitySummary | null
  /** 握手失败原因（`auto` 会回退 WASM，并在 provenance 记录）。 */
  readonly error: string | null
  readonly errorCode: string | null
}

/** 整批求解超时的环境变量入口（毫秒）。 */
export const SOLVE_WORKER_TIMEOUT_ENV = 'BIO_SOLVE_WORKER_TIMEOUT_MS'
/** 未配置 / 配置非法时的整批求解超时（10 分钟）。 */
export const SOLVE_WORKER_DEFAULT_TIMEOUT_MS = 10 * 60 * 1000
/** Node `setTimeout` 可接受的最大延迟；更大的值会被当成 1ms，等于立刻超时。 */
const MAX_TIMER_DELAY_MS = 2_147_483_647

/**
 * 解析整批求解超时（毫秒）。
 *
 * 缺省 / 空串 / 非有限数 / 小于 1 一律回退默认 10 分钟；超过 Node 计时器上限时
 * 钳到上限。必须显式处理非法值：`Number('abc')` 是 NaN，传给 `setTimeout` 会
 * 按 0ms 处理，等于整批求解立刻超时，而不是"不设超时"。
 */
export function parseSolveWorkerTimeoutMs(
  raw: string | undefined,
  fallbackMs = SOLVE_WORKER_DEFAULT_TIMEOUT_MS,
): number {
  if (raw === undefined) return fallbackMs
  const trimmed = raw.trim()
  if (trimmed === '') return fallbackMs
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed) || parsed < 1) return fallbackMs
  return Math.min(Math.floor(parsed), MAX_TIMER_DELAY_MS)
}

/**
 * 一次求解的最长墙钟时间（默认 10 分钟，可由 `BIO_SOLVE_WORKER_TIMEOUT_MS` 覆盖）。
 *
 * 为什么不是"无限等"：worker 里的 WASM 求解不会自己看 clock，卡住（病态模型 /
 * 内核 bug）时主线程的取消是唯一出口。超时只终止 worker，不改任何结果语义；
 * 大模型（网架 / 大跨度）在验收里以分钟计，10 分钟留足余量。
 *
 * 环境变量在模块加载时读取一次：主线程与 sidecar runner 都从这里取默认值。
 */
export const SOLVE_WORKER_TIMEOUT_MS = parseSolveWorkerTimeoutMs(
  process.env[SOLVE_WORKER_TIMEOUT_ENV],
)

/**
 * 运行时复核求解输入（worker 的 `workerData` / sidecar 的 JSON 请求）。
 *
 * @param subject 错误消息里怎么称呼求解环境（`求解 worker` / `求解 sidecar`）。
 *   两种后端共用同一份形状校验，避免出现"sidecar 漏校验了 caseName"这类漂移。
 */
export function parseSolveWorkerInput(value: unknown, subject = '求解 worker'): SolveWorkerInput {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(
      `${subject} 收到的输入不是对象：主线程与求解入口的版本不一致？` +
        '请重启演示服务；若仍失败，检查 server.ts 里启动求解后端的入参。',
    )
  }
  const record = value as Record<string, unknown>
  const document = record['document']
  if (typeof document !== 'object' || document === null || Array.isArray(document)) {
    throw new Error(
      `${subject} 没有收到文档（document 不是对象）：` +
        '主线程必须先解析出要算的文档再启动求解。',
    )
  }
  const workspaceId = record['workspaceId']
  if (typeof workspaceId !== 'string' || workspaceId === '') {
    throw new Error(`${subject} 没有收到 workspaceId（非空字符串）：无法把日志归到某个工作区。`)
  }
  const rawModule = record['femrsModule']
  let femrsModule: string | undefined
  if (rawModule !== undefined && rawModule !== null) {
    if (typeof rawModule !== 'string') {
      throw new Error(`${subject} 收到的 femrsModule 必须是字符串或省略。`)
    }
    if (rawModule.trim() !== '') femrsModule = rawModule
  }
  const rawSidecar = record['femrsSidecarBin']
  let femrsSidecarBin: string | undefined
  if (rawSidecar !== undefined && rawSidecar !== null) {
    if (typeof rawSidecar !== 'string') {
      throw new Error(`${subject} 收到的 femrsSidecarBin 必须是字符串或省略。`)
    }
    if (rawSidecar.trim() !== '') femrsSidecarBin = rawSidecar
  }
  if (femrsModule === undefined && femrsSidecarBin === undefined) {
    throw new Error(
      `${subject} 没有收到 femrsModule 或 femrsSidecarBin：主线程应至少传入原生 sidecar 二进制路径或 femrs.js 绝对路径。`,
    )
  }
  const caseName = record['caseName']
  if (caseName !== undefined && (typeof caseName !== 'string' || caseName === '')) {
    throw new Error(`${subject} 收到的 caseName 必须是非空字符串或省略（当前是空串/非字符串）。`)
  }
  const rawCaseNames = record['caseNames']
  let caseNames: string[] | undefined
  if (rawCaseNames !== undefined) {
    if (caseName !== undefined) {
      throw new Error(`${subject} 不能同时收到 caseName 和 caseNames：请只选择一种工况范围。`)
    }
    if (!Array.isArray(rawCaseNames) || rawCaseNames.length === 0) {
      throw new Error(`${subject} 收到的 caseNames 必须是非空字符串数组或省略。`)
    }
    const seen = new Set<string>()
    caseNames = []
    for (const name of rawCaseNames as readonly unknown[]) {
      if (typeof name !== 'string' || name === '') {
        throw new Error(`${subject} 收到的 caseNames 里有非字符串/空串项。`)
      }
      if (seen.has(name)) {
        throw new Error(`${subject} 收到的 caseNames 里有重复工况：${JSON.stringify(name)}。`)
      }
      seen.add(name)
      caseNames.push(name)
    }
  }
  const rawIds = record['specializationIds']
  if (!Array.isArray(rawIds)) {
    throw new Error(
      `${subject} 收到的 specializationIds 必须是字符串数组：` +
        '它用来核对求解环境的特化注册表与主线程一致。',
    )
  }
  const specializationIds: string[] = []
  for (const id of rawIds as readonly unknown[]) {
    if (typeof id !== 'string' || id === '') {
      throw new Error(
        `${subject} 收到的 specializationIds 里有非字符串/空串项：` +
          '它应该是主线程特化注册表的 id 列表。',
      )
    }
    specializationIds.push(id)
  }
  const specializations = parseSerializedSpecializations(record['specializations'], subject)
  return {
    // 运行时已复核是对象；类型断言只为让 `open()` 的签名接受它。
    // 安全性：这份值就是主线程 `normalizeOpenDocument` 的产物（v7）经结构化克隆
    // 过线，不是用户直接构造的任意 JSON（`/api/solve` 的原始 document 已在主线程
    // 过版本门并迁移）。
    document: document as ProjectDocumentV8,
    workspaceId,
    ...(caseName === undefined ? {} : { caseName }),
    ...(caseNames === undefined ? {} : { caseNames }),
    ...(femrsModule === undefined ? {} : { femrsModule }),
    ...(femrsSidecarBin === undefined ? {} : { femrsSidecarBin }),
    specializationIds,
    ...(specializations === undefined ? {} : { specializations }),
  }
}

/**
 * 复核并复制 `specializations` 描述符（ADR-0085）。
 *
 * 缺省 / `null` = 没有传描述符（主线程特化列表为空）。畸形项立刻给可操作
 * 错误，而不是让 worker 构造 `StructSpecialization` 时在 `attributes` 上崩掉。
 */
function parseSerializedSpecializations(
  raw: unknown,
  subject: string,
): SerializedStructSpecialization[] | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!Array.isArray(raw)) {
    throw new Error(
      `${subject} 收到的 specializations 必须是数组（或省略）：` +
        '它应该是主线程特化注册表的纯数据描述符列表。',
    )
  }
  const result: SerializedStructSpecialization[] = []
  for (const item of raw as readonly unknown[]) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new Error(`${subject} 收到的 specializations 里有非对象项。`)
    }
    const record = item as Record<string, unknown>
    const id = record['id']
    if (typeof id !== 'string' || id === '') {
      throw new Error(`${subject} 收到的 specializations 里有缺少 id 的项。`)
    }
    const label = record['label']
    if (typeof label !== 'string') {
      throw new Error(`${subject} 收到的特化 ${id} 缺少字符串 label。`)
    }
    const rawGroupKinds = record['groupKinds']
    let groupKinds: SerializedGroupKindValidation[] | undefined
    if (rawGroupKinds !== undefined) {
      if (!Array.isArray(rawGroupKinds)) {
        throw new Error(`${subject} 收到的特化 ${id} 的 groupKinds 必须是数组或省略。`)
      }
      groupKinds = []
      for (const rawKind of rawGroupKinds as readonly unknown[]) {
        if (typeof rawKind !== 'object' || rawKind === null || Array.isArray(rawKind)) {
          throw new Error(`${subject} 收到的特化 ${id} 的 groupKinds 里有非对象项。`)
        }
        const kindRecord = rawKind as Record<string, unknown>
        const kind = kindRecord['kind']
        const kindLabel = kindRecord['label']
        const attributes = kindRecord['attributes']
        if (typeof kind !== 'string' || kind === '') {
          throw new Error(`${subject} 收到的特化 ${id} 的 groupKind 缺少 kind。`)
        }
        if (typeof kindLabel !== 'string') {
          throw new Error(`${subject} 收到的特化 ${id} 的分组种类 ${kind} 缺少 label。`)
        }
        if (typeof attributes !== 'object' || attributes === null || Array.isArray(attributes)) {
          throw new Error(
            `${subject} 收到的特化 ${id} 的分组种类 ${kind} 的 attributes 必须是对象。`,
          )
        }
        const parsedAttributes: Record<string, ValueSpec> = {}
        for (const [attributeKey, attributeSpec] of Object.entries(
          attributes as Record<string, unknown>,
        )) {
          parsedAttributes[attributeKey] = parseSerializedValueSpec(
            attributeSpec,
            subject,
            `特化 ${id} 的分组种类 ${kind} 的 attributes.${attributeKey}`,
          )
        }
        groupKinds.push({
          kind,
          label: kindLabel,
          attributes: parsedAttributes,
        })
      }
    }
    result.push({
      id,
      label,
      ...(groupKinds === undefined ? {} : { groupKinds }),
    })
  }
  return result
}

/**
 * 校验并复制一个 `ValueSpec`（ADR-0085）。
 *
 * worker 的文档校验器会按 `GroupKindSpec.attributes` 逐个 `validateValue`；
 * 只在协议边界检查外层是对象不够（`{ elevation: null }` 会一路穿到校验器）。
 * 这里递归拒绝缺 type / 未知 type / 错误枚举或子结构，错误消息带完整字段路径。
 */
function parseSerializedValueSpec(
  raw: unknown,
  subject: string,
  path: string,
): ValueSpec {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${subject} 收到的 ${path} 不是合法的 ValueSpec 对象。`)
  }
  const record = raw as Record<string, unknown>
  const type = record['type']
  if (
    type !== 'string' &&
    type !== 'number' &&
    type !== 'boolean' &&
    type !== 'array' &&
    type !== 'object'
  ) {
    throw new Error(
      `${subject} 收到的 ${path}.type=${JSON.stringify(type)} 不受支持；` +
        'ValueSpec.type 只接受 string / number / boolean / array / object。',
    )
  }
  const description = record['description']
  if (description !== undefined && typeof description !== 'string') {
    throw new Error(`${subject} 收到的 ${path}.description 必须是字符串。`)
  }
  const required = record['required']
  if (required !== undefined && typeof required !== 'boolean') {
    throw new Error(`${subject} 收到的 ${path}.required 必须是布尔值。`)
  }
  const common = {
    ...(description === undefined ? {} : { description }),
    ...(required === undefined ? {} : { required }),
  }
  if (type === 'string') {
    const rawEnum = record['enum']
    if (
      rawEnum !== undefined &&
      (!Array.isArray(rawEnum) ||
        rawEnum.some((item) => typeof item !== 'string' || item === ''))
    ) {
      throw new Error(`${subject} 收到的 ${path}.enum 必须是非空字符串数组。`)
    }
    return {
      type,
      ...common,
      ...(rawEnum === undefined ? {} : { enum: rawEnum as readonly string[] }),
    }
  }
  if (type === 'number') {
    const rawEnum = record['enum']
    if (
      rawEnum !== undefined &&
      (!Array.isArray(rawEnum) ||
        rawEnum.some((item) => typeof item !== 'number' || !Number.isFinite(item)))
    ) {
      throw new Error(`${subject} 收到的 ${path}.enum 必须是有限数值数组。`)
    }
    const integer = record['integer']
    if (integer !== undefined && typeof integer !== 'boolean') {
      throw new Error(`${subject} 收到的 ${path}.integer 必须是布尔值。`)
    }
    const minimum = record['minimum']
    if (minimum !== undefined && (typeof minimum !== 'number' || !Number.isFinite(minimum))) {
      throw new Error(`${subject} 收到的 ${path}.minimum 必须是有限数值。`)
    }
    const maximum = record['maximum']
    if (maximum !== undefined && (typeof maximum !== 'number' || !Number.isFinite(maximum))) {
      throw new Error(`${subject} 收到的 ${path}.maximum 必须是有限数值。`)
    }
    return {
      type,
      ...common,
      ...(integer === undefined ? {} : { integer }),
      ...(minimum === undefined ? {} : { minimum }),
      ...(maximum === undefined ? {} : { maximum }),
      ...(rawEnum === undefined ? {} : { enum: rawEnum as readonly number[] }),
    }
  }
  if (type === 'boolean') return { type, ...common }
  if (type === 'array') {
    return {
      type,
      ...common,
      items: parseSerializedValueSpec(record['items'], subject, `${path}.items`),
    }
  }
  const rawProperties = record['properties']
  if (
    typeof rawProperties !== 'object' ||
    rawProperties === null ||
    Array.isArray(rawProperties)
  ) {
    throw new Error(`${subject} 收到的 ${path}.properties 必须是对象。`)
  }
  const properties: Record<string, ValueSpec> = {}
  for (const [propertyKey, propertySpec] of Object.entries(
    rawProperties as Record<string, unknown>,
  )) {
    properties[propertyKey] = parseSerializedValueSpec(
      propertySpec,
      subject,
      `${path}.properties.${propertyKey}`,
    )
  }
  const additionalProperties = record['additionalProperties']
  if (additionalProperties !== undefined && typeof additionalProperties !== 'boolean') {
    throw new Error(`${subject} 收到的 ${path}.additionalProperties 必须是布尔值。`)
  }
  return {
    type: 'object',
    ...common,
    properties,
    ...(additionalProperties === undefined ? {} : { additionalProperties }),
  }
}
