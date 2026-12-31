/**
 * 结构事件 → 浏览器的桥。
 *
 * 编排服务在 `ctx.structAnalysis` 里发出两条**文档级**事件
 * （`struct/document-changed` / `struct/result-changed`，见 ADR-0017 §一）。
 * 客户端 `store.applyEvent` 只把事件当成"变了"的通知：收到后**重新读快照**
 * （`client/store.js` 的注释已写明"载荷不带完整文档"）。
 *
 * 所以这里刻意**不**把完整 `AnalysisRun` 塞进事件：
 *
 *  - `Float64Array` 在 JSON 里会变成 `{"0":…}`，事件通道和快照通道会得到
 *    两种不同的数组形状，读错一个下标就是静默的错位；
 *  - 一次求解的位移/反力可能几百 KB，SSE 每次推一遍没有必要（客户端会拉快照）。
 *
 * 事件载荷只保留**可判定身份与新鲜度**的元数据；完整数据走
 * `GET /api/struct/state`。两条通道共用同一份 {@link serializeAnalysisRun}，
 * 不需要第二套序列化规则。
 *
 * ## 为什么要有 Hub，而不是直接在 SSE 里调用 `ctx.on`
 *
 * SSE 有多个浏览器连接、`ctx.on` 只有一个监听器；Hub 负责扇出，并让
 * "一个连接写失败"不影响其他连接（与客户端 store 的订阅者隔离同策略）。
 * 单测可以直接向 Hub 投递事件，不需要起 HTTP 服务。
 */

import type { DocumentIssue } from '@building-in-one/bio-struct-analysis'
import type {
  StructDocumentChangedPayload,
  StructResultChangedPayload,
} from '@building-in-one/bio-plugin-struct-workbench'

/**
 * 三条事件名。
 *
 * 前两条与 `STRUCT_EVENTS`、客户端 `store.js` 同名。`lockChanged` 是**会话级**
 * 事件：锁不是文档内容，服务端插件（`StructEvents`）也不发它——由本桥在
 * `POST /api/struct/lock` 成功、以及打开/替换文档释放锁时直接投递给 Hub。
 */
export const STRUCT_EVENT_NAMES = {
  documentChanged: 'struct/document-changed',
  resultChanged: 'struct/result-changed',
  lockChanged: 'struct/lock-changed',
} as const satisfies Record<string, string>

/** 事件名联合类型。 */
export type StructEventName = (typeof STRUCT_EVENT_NAMES)[keyof typeof STRUCT_EVENT_NAMES]

/**
 * `struct/document-changed` 的浏览器载荷。
 *
 * `invalidated` 是**自上次成功求解/打开文档以来累积**的失效面（`member:12`、
 * `result` 等）。它的价值是给未来增量更新用；当前客户端收到事件后仍会重读快照。
 *
 * `issues` 是这次打开/编辑**之后**的文档问题（error + warning）。它必须在事件里：
 * 文档被改到非法状态时，用户看到的顺序否则会是"编辑成功 → 计算失败 → 存不下来"，
 * 中间的因果完全隐形。客户端可以不消费它，但传输层不能扣下。
 *
 * `analysisBlocked` 是打开时的**分析禁令**（`editable` 宽松打开且当时有内容层
 * error）。它**必填**：事件里缺了这个字段，客户端就分不清"可算"与"只能编辑"，
 * 而这两种状态的界面行为完全相反。未知一律按 `true`（见
 * {@link parseDocumentChanged}）——把"不知道"当成"可算"是最危险的一种猜测。
 */
export interface SerializedDocumentChangedPayload {
  readonly invalidated: readonly string[]
  readonly issues: readonly DocumentIssue[]
  readonly analysisBlocked: boolean
  /**
   * 服务端明确判定“本次没有改 3D 几何输入”时为 `false`；缺省 = 保守按几何
   * 可能变化处理。只透传服务端给的布尔值，不在传输层改口径。
   */
  readonly geometryChanged?: boolean
}

/**
 * `struct/result-changed` 的浏览器载荷：**只给身份与新鲜度，不给数组**。
 *
 * 客户端拿 `inputHash` 与快照里的 run 对账即可发现"事件与快照不同源"，
 * 不需要在这里重复传几百 KB 的位移。
 */
export interface SerializedResultChangedPayload {
  readonly inputHash: string
  readonly solverId: string
  readonly dofs: number
  readonly elapsedMs: number
  /**
   * 求解完成时刻；用于客户端识别"事件对应的就是手上这份结果"，
   * 避免为同一次求解再做一次整份快照重读。旧宿主可能没有这个字段。
   */
  readonly ranAt?: string
}

/**
 * `struct/lock-changed` 的浏览器载荷。
 *
 * 只带锁值与时间戳：客户端据此更新界面镜像，**不需要**为改一次锁重读整份
 * 快照（文档没变）。`at` 是服务端时间（ISO 8601），用于日志/排查"谁先谁后"；
 * 客户端不得用它做业务判定。
 */
export interface SerializedLockChangedPayload {
  readonly locked: boolean
  readonly at: string
}

/** 一条待推送的事件。`event` 同时是 SSE 的 `event:` 字段。 */
export interface StructBridgeEvent {
  readonly event: StructEventName
  readonly data:
    | SerializedDocumentChangedPayload
    | SerializedResultChangedPayload
    | SerializedLockChangedPayload
}

/**
 * 文档问题 → JSON 安全的形状。
 *
 * `DocumentIssue` 本来就是普通数据，但事件可能来自外部上下文（测试、其它宿主），
 * 运行时形状不受类型系统约束。这里逐条检查必要字段：形状不对的条目**不能**
 * 伪造成一条像样的问题（`code` 为空会被下游当成稳定错误码），只能丢弃——
 * 丢弃发生在 JSON 边界，宿主侧的 `workbench` 只会产出合规条目。
 */
export function serializeDocumentIssues(value: unknown): readonly DocumentIssue[] {
  if (!Array.isArray(value)) return []
  const issues: DocumentIssue[] = []
  for (const candidate of value) {
    if (typeof candidate !== 'object' || candidate === null) continue
    const record = candidate as Record<string, unknown>
    const code = record['code']
    const message = record['message']
    const severity = record['severity']
    if (typeof code !== 'string' || typeof message !== 'string') continue
    if (severity !== 'error' && severity !== 'warning') continue
    const subject = record['subject']
    issues.push({
      code,
      message,
      severity,
      ...(typeof subject === 'string' || typeof subject === 'number' ? { subject } : {}),
    })
  }
  return issues
}

/** 把宿主事件载荷折成 JSON 安全、可经 SSE 传输的形状。 */
export function serializeDocumentChanged(
  payload: StructDocumentChangedPayload,
): SerializedDocumentChangedPayload {
  // 对畸形载荷也给出数组：下游 `Array.isArray` 的判断不该由传输层制造 false。
  const invalidated = Array.isArray(payload?.invalidated) ? payload.invalidated : []
  return {
    invalidated: [...invalidated],
    issues: serializeDocumentIssues(payload?.issues),
    // 只有宿主明确说 `false` 才转发 `false`。载荷来自运行时边界，测试、其它宿主
    // 或旧版本都可能没有这个字段；缺字段 = "不知道能不能分析"，按 `true` 处理，
    // 让界面禁用求解按钮，而不是把一个坏文档当成可算的（fail-closed）。
    analysisBlocked: payload?.analysisBlocked === false ? false : true,
    ...(typeof payload?.geometryChanged === 'boolean'
      ? { geometryChanged: payload.geometryChanged }
      : {}),
  }
}

/**
 * 把浏览器侧收到的 `struct/document-changed` 载荷折回强类型形状。
 *
 * 序列化在宿主侧，解析在消费侧（浏览器适配器、测试），两边必须对同一份 JSON
 * 得出同一个判定。这个函数是**唯一的解析口径**，避免每个消费者各写一遍
 * `payload.analysisBlocked ?? false`——那个缺省值会把"未知"变成"可算"。
 *
 * fail-closed：`analysisBlocked` 缺失、为 `null`、是字符串或任何非 `false` 的值，
 * 一律归为 `true`。这不是"宽容解析"：解析失败时唯一安全的结论是"不能算"。
 * `invalidated` / `issues` 的形状坏了只丢对应条目（它们是展示信息），
 * 唯独分析禁令不能猜。
 */
export function parseDocumentChanged(data: unknown): SerializedDocumentChangedPayload {
  if (typeof data !== 'object' || data === null) {
    // 不是对象就没有任何可信字段；空数组 + true 是唯一不会误导界面的形状。
    return { invalidated: [], issues: [], analysisBlocked: true }
  }
  const record = data as Record<string, unknown>
  const invalidated = record['invalidated']
  return {
    invalidated: Array.isArray(invalidated)
      ? invalidated.filter((name): name is string => typeof name === 'string')
      : [],
    issues: serializeDocumentIssues(record['issues']),
    analysisBlocked: record['analysisBlocked'] === false ? false : true,
    ...(typeof record['geometryChanged'] === 'boolean'
      ? { geometryChanged: record['geometryChanged'] }
      : {}),
  }
}

/** 把宿主结果事件折成元数据（不含 `Float64Array`）。 */
export function serializeResultChanged(
  payload: StructResultChangedPayload,
): SerializedResultChangedPayload {
  const run = payload.run
  return {
    inputHash: run.inputHash,
    solverId: run.solverId,
    dofs: run.dofs,
    elapsedMs: run.elapsedMs,
    ...(typeof run.ranAt === 'string' && run.ranAt !== '' ? { ranAt: run.ranAt } : {}),
  }
}

/**
 * 把锁事件折成浏览器载荷。
 *
 * 服务端唯一的写入点是 `DocumentSession.setLocked()`（布尔），这里仍然防御
 * 运行时畸形值：`locked` 缺失/非布尔时**抛错**，由调用方跳过本次推送。
 * 不能默认 false（会把"不知道"变成"已解锁"，客户端据此放开编辑入口），
 * 也不能默认 true（会误锁）。事件通道断一次比推送一个假状态安全。
 * `at` 缺失时补当前时间（它只是诊断字段，不影响判定）。
 */
export function serializeLockChanged(payload: {
  readonly locked: boolean
  readonly at?: string
}): SerializedLockChangedPayload {
  if (typeof payload?.locked !== 'boolean') {
    throw new Error('struct/lock-changed 载荷缺少布尔 locked：拒绝推送一个无法判定的锁状态')
  }
  return {
    locked: payload.locked,
    at:
      typeof payload.at === 'string' && payload.at !== ''
        ? payload.at
        : new Date().toISOString(),
  }
}

/**
 * 把浏览器侧收到的 `struct/lock-changed` 折回强类型形状。
 *
 * 畸形载荷返回 `null`（调用方忽略、保持旧状态）：`locked` 不是布尔就没有可信
 * 的锁状态，**不能**默认 false（会悄悄解锁界面）也不能默认 true（会误锁）。
 * 下一次 `/api/struct/state` 校准会给出服务端真相。
 */
export function parseLockChanged(data: unknown): SerializedLockChangedPayload | null {
  if (typeof data !== 'object' || data === null) return null
  const record = data as Record<string, unknown>
  if (typeof record['locked'] !== 'boolean') return null
  return {
    locked: record['locked'],
    at: typeof record['at'] === 'string' ? record['at'] : '',
  }
}

/**
 * 事件扇出。
 *
 * 监听器抛错只影响它自己：一个断开的 SSE 连接不该让其他浏览器收不到更新。
 */
export class StructEventHub {
  readonly #listeners = new Set<(event: StructBridgeEvent) => void>()

  /** 订阅，返回解除函数。 */
  subscribe(listener: (event: StructBridgeEvent) => void): () => void {
    if (typeof listener !== 'function') {
      throw new Error('StructEventHub.subscribe 需要一个函数监听器')
    }
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  /** 向所有订阅者投递。返回实际送达的监听器数（测试与诊断用）。 */
  publish(event: StructBridgeEvent): number {
    let delivered = 0
    for (const listener of [...this.#listeners]) {
      try {
        listener(event)
        delivered += 1
      } catch (error) {
        console.error('[bio-demo] 结构事件订阅者执行失败', error)
      }
    }
    return delivered
  }

  /** 当前订阅者数量。 */
  get size(): number {
    return this.#listeners.size
  }

  /** 断开全部订阅（服务关闭时用）。 */
  close(): void {
    this.#listeners.clear()
  }
}

/**
 * 把 Cordis 上下文里的两条结构事件接到 Hub 上。
 *
 * 只要求 `on`：服务端用 `host.ctx`，单测可以用最小的假对象；
 * 返回值解除两条订阅。
 */
export interface StructEventSource {
  on(
    event: 'struct/document-changed',
    listener: (payload: StructDocumentChangedPayload) => void,
  ): () => unknown
  on(
    event: 'struct/result-changed',
    listener: (payload: StructResultChangedPayload) => void,
  ): () => unknown
}

/** 接两条事件；返回解除函数（进程退出 / 测试清理用）。 */
export function bridgeStructEvents(source: StructEventSource, hub: StructEventHub): () => void {
  /**
   * 事件监听器在 `ctx.emit` 的调用栈里执行：序列化万一抛错，不能让
   * "求解已经成功、只是推送失败"变成一次求解失败。所以这里兜住并如实记录，
   * 连接下次重连时会用快照补齐。
   */
  const safely = (publish: () => void): void => {
    try {
      publish()
    } catch (error) {
      console.error('[bio-demo] 结构事件序列化失败：本次推送跳过', error)
    }
  }

  const offDocument = source.on(STRUCT_EVENT_NAMES.documentChanged, (payload) => {
    safely(() =>
      hub.publish({
        event: STRUCT_EVENT_NAMES.documentChanged,
        data: serializeDocumentChanged(payload),
      }),
    )
  })
  const offResult = source.on(STRUCT_EVENT_NAMES.resultChanged, (payload) => {
    safely(() =>
      hub.publish({
        event: STRUCT_EVENT_NAMES.resultChanged,
        data: serializeResultChanged(payload),
      }),
    )
  })
  return () => {
    offDocument()
    offResult()
  }
}
