/**
 * 工作台客户端的共享视图状态。
 *
 * 五个面板不互相引用，只订阅这里；与后端组合式架构同构：
 * **共享的是数据与事件，不是实现**。
 *
 * 面板现在是五个（模型树 / 属性 / 荷载 / 结果 / 底栏表格），机制不变。
 *
 * ## 数据从哪来
 *
 * 浏览器里的面板**不 import 服务端插件**（那是另一侧的 cordis 上下文）。
 * 宿主（profile 装配根 / Web 壳）负责把编排服务的只读面与两条事件桥接到这里，
 * 形状与 `ctx.structAnalysis` 对齐：
 *
 * ```js
 * {
 *   document(): ProjectDocument,          // 当前文档（服务端返回深副本）
 *   result(): AnalysisRun | undefined,    // 与当前输入绑定的结果
 *   readonly stale: boolean,              // 结果是否已过期
 *   readonly analysisBlocked: boolean,    // 是否只能编辑、不能分析（可选）
 *   checkSpecs(): readonly CheckSpec[],   // 已登记的验算规格
 *   runChecks(): readonly CheckResult[],  // 对最近一次结果跑验算
 *   documentIssues(): readonly DocumentIssue[], // 文档校验问题（可选）
 *   warnings(): readonly DerivedWarning[],      // 派生 warning（可选；如悬空端点）
 *   memberToElements(): Map<number, readonly number[]>, // 构件 → 派生单元（可选）
 *   nodeOrder(): readonly number[],             // 分析结点 id 按结果数组顺序（可选）
 *   on(event, handler): () => void,       // 订阅两条 struct/* 事件（可选）
 * }
 * ```
 *
 * `documentIssues` / `warnings` / `memberToElements` 是**可选**的桥接扩展：
 *  - `documentIssues` 供底栏"校验问题"标签使用；`/api/struct/state` 快照里
 *    同名字段也可以（`source.documentIssues` 是函数、getter 或数组都接受）。
 *    **读不到 = `undefined`（"不知道"），不补空数组**——空数组会被显示成
 *    "文档没有问题"。
 *  - `warnings` 是**派生** warning（服务端单一口径，`/api/struct/state.warnings`）。
 *    属性面板显示 `link-dangling-endpoint` 只读这一份，客户端不再按文档几何
 *    重算（两份规则必然漂移）；同样 `undefined` = 读不到，不是"没有悬空端点"。
 *  - `memberToElements` 把结果里的 `localEndForces`（单元 id）映射回文档构件 id。没有它时
 *    构件表的内力列显示 `—`；**绝不按"单元 id 恰好等于构件 id"去猜**，
 *    那会在细分/变截面构件上把别人的内力写到这一行。
 *  - `nodeOrder` 把稀疏的分析结点 id 映射到结果数组下标。没有它时，旧宿主
 *    只能退回 `id - 1` 的兼容约定；新宿主必须下发，否则右栏会误报选中结点越界。
 *
 * `analysisBlocked` 是**决策字段**（打开时判定"能不能求解/验算"），不是展示字段。
 * 它读取失败、缺失或不是布尔时一律按 `true`：把"不知道"当成"可算"会让界面在
 * 坏文档上放行求解（ADR-0017 §一）。客户端**不得**用 `documentIssues` 里的
 * error 数量自行推断可算性——那份清单是展示口径（当前 profile 的特化注册表），
 * 与打开判定（打开时刻的宿主特化注册表快照）可能因后装/卸载特化或编辑而不同，
 * 两者只能读同一个决策字段。
 *
 * 宿主通过 `api.structWorkbench`（可选扩展）或 `globalThis.__BIO_STRUCT_WORKBENCH__`
 * 交给插件。**没有数据源时面板显示等待提示，不假装有数据**。
 *
 * `on` 是可选：事件桥可能由宿主自己调用 {@link WorkbenchStore.applyEvent} 投递
 * （例如 SSE / WebSocket / 同进程 mock）。两条路径走同一套处理。
 *
 * ## 为什么过期时要把检查结果一起清掉
 *
 * 判据是**拿某次求解的位移/内力算出来的**。结果一过期，旧判据的"通过"
 * 就与用户眼前的模型对不上；只把数值区标灰、却留着旧判据，等于换个地方
 * 继续展示过期结论。因此 `stale` 一为真，`checks` 就清空。
 */

import { announceInfo } from './announce.js'
import { documentNodesOf } from './nodes.js'
import { t } from './i18n.js'

import {
  analysisStatusEquals,
  countIssueSeverities,
  emptyAnalysisStatus,
  runCaseTotals,
} from './analysis-status.js'
import {
  DOCUMENT_OPENED_EVENT,
  DOCUMENT_REPLACED_EVENT,
  LOCK_CHANGED_EVENT,
} from './model-lock.js'
import { hasResultEntries } from './result-presence.js'
import { inactiveMemberIds, readStages } from './stages.js'

/**
 * 结构事件名。
 *
 * 前两条与服务端 `STRUCT_EVENTS` 同名；`lockChanged` 是**会话级**事件（锁不是
 * 文档内容），由宿主 `struct/events` 桥在服务端锁变化时推送，载荷
 * `{ locked, at }`。客户端不 import 服务端包，事件名在这里再写一次。
 */
export const STRUCT_EVENTS = {
  documentChanged: 'struct/document-changed',
  resultChanged: 'struct/result-changed',
  lockChanged: 'struct/lock-changed',
}

/**
 * 工作台 → 视口：请求在视口里选中一组对象（`detail = { kind, id, members }`）。
 *
 * 为什么需要反向通道：视口只从自己的 `store.selection` 读"当前选中"，而树/表
 * 点击原来只改工作台 store。于是树里点了「梁 #2」、再到画布右键「删除构件」，
 * 视口仍认为没有选中——用户看到的是"树里选中却删不掉"。补这条事件后，视口
 * 落地选择并照常回播 `bio:struct-selection-changed`，两边读同一份选中。
 *
 * `members` / `nodes` 是集合形态：定义行一次选中引用它的 N 根构件，模型树
 * Ctrl 多选同时可能有构件与节点；单对象选择保持旧载荷形状
 * （`detail = { kind, id }`）。空集合（两者都是 []）用于"取消最后一个多选项
 * 后同步清空画布选择"。
 *
 * 只对**几何选择**派发：材料/截面/工况不是视口能表示的对象，派发只会把画布
 * 选择误清掉（视口按未知 kind 忽略）。
 */
export const VIEWPORT_SELECT_EVENT = 'bio:struct-select-request'

/**
 * 工作台 → 视口：**编组选中**时高亮它的连接成员与节点成员（P7.4）。
 *
 * 为什么需要单独一条事件：视口的"选择"语义只有构件 / 结点 / 连接 / 支座
 * （`selectedLink` 一次一个），而编组可以同时含多条连接与多个按坐标引用的
 * 节点。把它们塞进 `bio:struct-select-request` 会与"当前选中"混为一谈——
 * 用户点的是编组，属性面板显示的是组，画布却把组里第一条连接当成主选中。
 * 这条事件只表达**高亮集合**（`linkIds` / `jointIds` / `memberIds`），
 * 不改变视口的选择状态；视口没装时无人接收，工作台自己的树/属性照常工作。
 */
export const GROUP_HIGHLIGHT_EVENT = 'bio:struct-group-highlight'

// 支座没有独立身份（ADR-0057）：视口不再广播支座选择，选中支座就是选中结点。
const VIEWPORT_SELECT_KINDS = new Set(['member', 'node', 'link'])

/** 规范化正整数 id；非法返回 `undefined`（不抛异常，跨包边界不信任输入）。 */
function positiveId(value) {
  const id = Number(value)
  return Number.isInteger(id) && id > 0 ? id : undefined
}

/** v8 的定义 id 是字符串（`mat-1` / `sec-1`）；空串 / 非字符串返回 `undefined`。 */
function definitionIdOf(value) {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/**
 * 派发"请视口选中这些对象"。
 *
 * 畸形载荷不发：跨包边界不信任输入，也不回退成"清空"（那会让点一下材料行
 * 把画布已有选中抹掉）。视口插件没装配时事件无人接收，返回 false——调用方
 * 不需要为"没装视口"额外分支，工作台自己的 `state.selection` 已经生效。
 *
 * @param {{kind?: unknown, id?: unknown, members?: unknown, nodes?: unknown} | null | undefined} selection
 * @param {Window|undefined|null} targetWindow
 * @returns {boolean} 是否真的派发
 */
export function requestViewportSelection(
  selection,
  targetWindow = typeof globalThis === 'object' ? globalThis.window : undefined,
) {
  if (selection === null || typeof selection !== 'object') return false
  if (
    targetWindow === null ||
    targetWindow === undefined ||
    typeof targetWindow.dispatchEvent !== 'function' ||
    typeof CustomEvent !== 'function'
  ) {
    return false
  }
  const hasMembers = Array.isArray(selection.members)
  const hasNodes = Array.isArray(selection.nodes)
  const kind = typeof selection.kind === 'string' ? selection.kind : undefined
  let detail
  if (hasMembers || hasNodes) {
    // 集合形态：kind 可以缺省（清空多选），给了就必须是视口认识的几何类型。
    if (kind !== undefined && !VIEWPORT_SELECT_KINDS.has(kind)) return false
    const id = selection.id === undefined ? undefined : positiveId(selection.id)
    if (selection.id !== undefined && id === undefined) return false
    const members = hasMembers
      ? selection.members.map(positiveId).filter((value) => value !== undefined)
      : undefined
    const nodes = hasNodes
      ? selection.nodes.map(positiveId).filter((value) => value !== undefined)
      : undefined
    detail = {
      ...(kind === undefined ? {} : { kind }),
      ...(id === undefined ? {} : { id }),
      ...(members === undefined ? {} : { members }),
      ...(nodes === undefined ? {} : { nodes }),
    }
  } else {
    // 单对象：保持旧载荷形状（旧视口读到只多一个不认识的字段，不会误判）。
    if (kind === undefined || !VIEWPORT_SELECT_KINDS.has(kind)) return false
    const id = positiveId(selection.id)
    if (id === undefined) return false
    detail = { kind, id }
  }
  try {
    targetWindow.dispatchEvent(new CustomEvent(VIEWPORT_SELECT_EVENT, { detail }))
    return true
  } catch (error) {
    // 派发失败不影响本地选中：属性/树已经按本 store 更新，最多画布晚一拍。
    console.warn('[bio-workbench-client] 选择请求派发失败', error)
    return false
  }
}

/**
 * 派发"高亮这个编组的成员"（只影响绘制，不改变选择）。
 *
 * `null` / 空载荷 = 清除上一次的编组高亮（用户改选别的对象时必须清，否则
 * 画布会继续亮着上一组）。
 *
 * @param {{ members?: Iterable<number>, links?: Iterable<number>,
 *           jointIds?: Iterable<number> } | null | undefined} detail
 * @param {Window|undefined|null} targetWindow
 * @returns {boolean} 是否真的派发
 */
export function requestGroupHighlight(
  detail,
  targetWindow = typeof globalThis === 'object' ? globalThis.window : undefined,
) {
  if (
    targetWindow === null ||
    targetWindow === undefined ||
    typeof targetWindow.dispatchEvent !== 'function' ||
    typeof CustomEvent !== 'function'
  ) {
    return false
  }
  const source = detail !== null && typeof detail === 'object' ? detail : {}
  const normalizeIds = (value) => {
    if (value === null || value === undefined || typeof value !== 'object') return []
    const ids = []
    for (const raw of value) {
      const id = positiveId(raw)
      if (id !== undefined && !ids.includes(id)) ids.push(id)
    }
    return ids
  }
  try {
    targetWindow.dispatchEvent(
      new CustomEvent(GROUP_HIGHLIGHT_EVENT, {
        detail: {
          members: normalizeIds(source.members),
          links: normalizeIds(source.links),
          jointIds: normalizeIds(source.jointIds),
        },
      }),
    )
    return true
  } catch (error) {
    console.warn('[bio-workbench-client] 编组高亮派发失败', error)
    return false
  }
}

/**
 * 「当前施工阶段变了」→ 视口的构件幽灵集合。
 *
 * 为什么用窗口事件：当前阶段是**工作台的视图状态**，只有本 store 知道；
 * 视口的 `inactiveMemberIds` 在 `bio-plugin-struct` 的 store 里。两个客户端
 * 插件互不依赖（换 profile 时可能只装一个），窗口事件是该仓库已有的跨包
 * 通道（见 `bio:document-replaced`）。事件里带**算好的构件 id**，视口不做
 * 阶段语义解释（前 k 阶段并集只写在 `stages.js` 一处）。
 */
export const STAGE_INACTIVE_EVENT = 'bio:struct-stage-inactive-members'

/**
 * 读一个"可能是 getter、也可能是函数"的布尔状态。
 *
 * 服务面用 `readonly stale: boolean`；替身源可能写成函数。
 * 任何异常都折成 `true`（宁可显示"过期"，也不要误信旧结果）。
 */
function readStale(source) {
  try {
    const value = typeof source.stale === 'function' ? source.stale() : source.stale
    return value === true
  } catch {
    return true
  }
}

/**
 * 读"当前能不能分析"这个决策字段。
 *
 * 数据源可能写成 getter（浏览器桥接适配器）或函数（服务面形状），两种都接；
 * 读不到 / 抛错 / 非布尔一律 `true`（fail-closed）。与 `readStale` 同一个理由：
 * 状态未知时唯一安全的结论是"别算"。
 */
function readAnalysisBlocked(source) {
  try {
    // 只读一次：getter 可能有副作用，`typeof` 再取一次会触发两遍。
    const raw = source.analysisBlocked
    const value = typeof raw === 'function' ? raw() : raw
    return value === false ? false : true
  } catch {
    return true
  }
}

/**
 * 读**撤销 / 重做历史状态**（服务端权威，客户端只读）。
 *
 * 数据源可能是浏览器桥接的 getter（快照里 `history` 字段）或服务面函数；
 * 读不到 / 抛错 / 形状不对一律按"两栈都空"：按钮必须禁用，而不是亮着一个
 * 点了会 409 的"撤销"。只有明确的 `true` 才算能。
 */
function readHistory(source) {
  try {
    const raw = source.history
    const value = typeof raw === 'function' ? raw() : raw
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return emptyHistoryState()
    }
    const label = (candidate) =>
      typeof candidate === 'string' && candidate.trim() !== '' ? candidate.trim() : undefined
    const undoLabel = label(value.undoLabel)
    const redoLabel = label(value.redoLabel)
    return {
      canUndo: value.canUndo === true,
      canRedo: value.canRedo === true,
      ...(undoLabel === undefined ? {} : { undoLabel }),
      ...(redoLabel === undefined ? {} : { redoLabel }),
      undoSteps: Number.isInteger(value.undoSteps) && value.undoSteps >= 0 ? value.undoSteps : 0,
      redoSteps: Number.isInteger(value.redoSteps) && value.redoSteps >= 0 ? value.redoSteps : 0,
    }
  } catch {
    return emptyHistoryState()
  }
}

/** 历史状态的 fail-closed 默认值。 */
export function emptyHistoryState() {
  return { canUndo: false, canRedo: false, undoSteps: 0, redoSteps: 0 }
}

/** 把任意异常折成可显示的一行文本。 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 消息表只保留最近这么多条：事件是"刚发生了什么"，不是审计日志。 */
const MAX_EVENTS = 50

/**
 * 读文档校验问题。
 *
 * 数据源可能是"函数 / getter / 数组"三种形态（服务面方法、浏览器桥接属性、
 * 手工夹具）。**任何异常或形态不认识都返回 `undefined`**：`undefined` 表示
 * "读不到"，与空数组（"文档没有问题"）是两件不同的事。
 */
function readDocumentIssues(source) {
  for (const key of ['documentIssues', 'issues']) {
    let raw
    try {
      raw = source[key]
    } catch {
      return undefined
    }
    if (raw === undefined || raw === null) continue
    try {
      const value = typeof raw === 'function' ? raw() : raw
      if (Array.isArray(value)) return value
    } catch {
      return undefined
    }
  }
  return undefined
}

/**
 * 读**派生 warning**（`link-dangling-endpoint` 等）。
 *
 * 与 `readDocumentIssues` 同一套形态约定（函数 / getter / 数组），但**只**
 * 认 `warnings` 这个键：文档校验问题不能冒充派生 warning——两者是不同口径
 * （悬空 Link 的文档完全自洽）。
 *
 * 只保留形状可用（`code` 是字符串）的条目；`undefined` = 数据源没提供
 * （旧宿主 / 派生失败），**不是**空数组（"派生了、没有 warning"）。
 */
function readDerivedWarnings(source) {
  let raw
  try {
    raw = source.warnings
  } catch {
    return undefined
  }
  if (raw === undefined || raw === null) return undefined
  try {
    const value = typeof raw === 'function' ? raw() : raw
    if (!Array.isArray(value)) return undefined
    return value.filter(
      (warning) =>
        warning !== null &&
        typeof warning === 'object' &&
        typeof warning.code === 'string' &&
        typeof warning.message === 'string',
    )
  } catch {
    return undefined
  }
}

/**
 * 读派生失败原因（服务端原文）。
 *
 * 支持函数 / getter / 字符串三种形态（与 `warnings` 同一套约定）；不是非空
 * 字符串一律 `null`——"没有失败"与"读不到"在这里都不该被面板当成错误原文。
 */
function readDerivationError(source) {
  let raw
  try {
    raw = source.derivationError
  } catch {
    return null
  }
  if (raw === undefined || raw === null) return null
  try {
    const value = typeof raw === 'function' ? raw() : raw
    return typeof value === 'string' && value.length > 0 ? value : null
  } catch {
    return null
  }
}

/**
 * 把"构件 → 派生单元"的桥接值规范成 `Map<number, number[]>`。
 *
 * 接受 `Map` / 普通对象 / `[memberId, elementIds][]` 三种形态；无法识别的值
 * 一律 `undefined`（构件表据此显示 `—`，**不按 id 相等去猜**）。
 */
function normalizeMemberToElements(value) {
  if (value instanceof Map) {
    const map = new Map()
    for (const [rawMember, rawElements] of value) {
      const memberId = typeof rawMember === 'number' && Number.isFinite(rawMember) ? rawMember : undefined
      if (memberId === undefined || !Array.isArray(rawElements)) continue
      const elements = rawElements.filter(
        (element) => typeof element === 'number' && Number.isFinite(element),
      )
      if (elements.length > 0) map.set(memberId, elements)
    }
    return map.size === 0 ? undefined : map
  }

  if (Array.isArray(value)) {
    const entries = []
    for (const entry of value) {
      if (Array.isArray(entry) && entry.length === 2) entries.push([entry[0], entry[1]])
    }
    if (entries.length === 0) return undefined
    return normalizeMemberToElements(new Map(entries))
  }

  if (typeof value === 'object' && value !== null) {
    const map = new Map()
    for (const [key, rawElements] of Object.entries(value)) {
      const memberId = Number(key)
      if (!Number.isFinite(memberId) || !Array.isArray(rawElements)) continue
      const elements = rawElements.filter(
        (element) => typeof element === 'number' && Number.isFinite(element),
      )
      if (elements.length > 0) map.set(memberId, elements)
    }
    return map.size === 0 ? undefined : map
  }

  return undefined
}

/** 读"构件 → 单元"映射；读不到返回 `undefined`，不抛异常。 */
function readMemberToElements(source) {
  try {
    const raw = source.memberToElements
    const value = typeof raw === 'function' ? raw() : raw
    return normalizeMemberToElements(value)
  } catch {
    return undefined
  }
}

/**
 * 结果数组顺序的结点 id 列表。
 *
 * 只在**整个数组**都是唯一正整数时采纳：位置就是结果下标，丢掉/重排任何
 * 一项都会把用户选中的结点读到别人的位移上。形状不对按"读不到"处理，让
 * 旧路径的兼容回退继续工作。
 */
function normalizeNodeOrder(value) {
  if (!Array.isArray(value)) return undefined
  const order = []
  const seen = new Set()
  for (const raw of value) {
    if (!Number.isSafeInteger(raw) || raw <= 0 || seen.has(raw)) return undefined
    seen.add(raw)
    order.push(raw)
  }
  return order
}

/** 读"结果数组顺序的结点 id"；读不到返回 `undefined`，不抛异常。 */
function readNodeOrder(source) {
  try {
    const raw = source.nodeOrder
    const value = typeof raw === 'function' ? raw() : raw
    return normalizeNodeOrder(value)
  } catch {
    return undefined
  }
}

/** 当前阶段 id 只接受有限数字；其余一律"不分阶段"。 */
function normalizeStageId(stageId) {
  return typeof stageId === 'number' && Number.isFinite(stageId) ? stageId : null
}

/** 任意输入 → 正整数 id 数组（去重、保持顺序、坏 id 丢弃）。 */
function normalizeSelectionIds(value) {
  const ids = []
  if (value === null || value === undefined || typeof value !== 'object') return ids
  if (!(Symbol.iterator in value)) return ids
  const seen = new Set()
  for (const item of value) {
    const id = Number(item)
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

/**
 * 两个 id 数组是否逐项相等（顺序敏感）。与视口 `sameIdList` 同一语义：
 * 选择集合的顺序是"最后加入的在后"，顺序变了主选中就变了，不能当同一次。
 */
function sameIdSequence(left, right) {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

/**
 * 主选中是否相同。`null` 与 `null` 相等；`kind` 与 `id` 一起比（两者分属不同
 * 命名空间，id 相同而 kind 不同就是不同的选中）。
 */
function sameSelection(left, right) {
  if (left === null || left === undefined) return right === null || right === undefined
  if (right === null || right === undefined) return false
  return left.kind === right.kind && left.id === right.id
}

/** 单选对象 → 集合形态（树/表点击走这条路，保持与视口广播同构）。 */
function selectionSetOf(selection) {
  const kind = typeof selection?.kind === 'string' ? selection.kind : null
  const id = Number(selection?.id)
  if (!Number.isInteger(id) || id <= 0) return { members: [], nodes: [] }
  if (kind === 'node') return { members: [], nodes: [id] }
  // 连接不是构件：不能塞进 members（构件表/属性摘要会把它当成一根构件）。
  if (kind === 'link') return { members: [], nodes: [] }
  return { members: [id], nodes: [] }
}

/**
 * 显式编组的成员索引：`groupId → { members, links }`，按**文档身份**缓存。
 *
 * 成员关系只存在 `DocumentMember.groupIds` 一侧；旧实现 `groupMembers(id)`
 * 每次调用都扫全部 `document.members`。功能区一次刷新会对每个显式编组各问
 * 一遍（「移出编组」enabled / 属性 / 模型树），34 个编组 × 8 万构件就是上百万
 * 次遍历。文档快照在编辑/载入后整体替换（`setDocument` / `refresh`），索引
 * 因此按文档对象身份缓存，和 `nodes.js` 的结点视图同一策略。
 *
 * 顺序与旧实现一致：按构件在文档中的顺序、同组同 id 只收一次（首个）。
 * 这里只建"候选"索引；组本身是否存在 / 是否 explicit 仍由调用方按
 * `explicitGroupById` 判断。
 *
 * @returns {Map<number, { members: number[], links: number[] }>}
 */
const groupMembershipCache = new WeakMap()
function groupMembershipIndex(document) {
  if (document !== null && typeof document === 'object') {
    const cached = groupMembershipCache.get(document)
    if (cached !== undefined) return cached
  }
  const byGroup = new Map()
  const entryFor = (groupId) => {
    let entry = byGroup.get(groupId)
    if (entry === undefined) {
      entry = { members: [], links: [], seenMembers: new Set(), seenLinks: new Set() }
      byGroup.set(groupId, entry)
    }
    return entry
  }
  for (const member of Array.isArray(document?.members) ? document.members : []) {
    if (member === null || typeof member !== 'object') continue
    const memberId = positiveId(member.id)
    if (memberId === undefined) continue
    if (!Array.isArray(member.groupIds)) continue
    const isLink = member.kind === 'link'
    for (const raw of member.groupIds) {
      const groupId = positiveId(raw)
      if (groupId === undefined) continue
      const entry = entryFor(groupId)
      if (isLink) {
        if (entry.seenLinks.has(memberId)) continue
        entry.seenLinks.add(memberId)
        entry.links.push(memberId)
      } else {
        if (entry.seenMembers.has(memberId)) continue
        entry.seenMembers.add(memberId)
        entry.members.push(memberId)
      }
    }
  }
  const index = new Map()
  for (const [groupId, entry] of byGroup) {
    index.set(groupId, { members: entry.members, links: entry.links })
  }
  if (document !== null && typeof document === 'object') groupMembershipCache.set(document, index)
  return index
}

/** 创建一个视图状态容器。测试可以各建一个，客户端模块用文件末尾的单例。 */
export function createWorkbenchStore(options = {}) {
  const listeners = new Set()
  const sourceDisposers = []
  /**
   * 派发模型锁事件的窗口。测试可注入替身；浏览器缺省用全局 window。
   * 没有 window（Node 测试/服务端渲染）时锁状态照常生效，只是没有别的插件
   * 可通知——与 `publishStageInactive` 同一条约定。
   */
  const targetWindow =
    options.targetWindow ??
    (typeof globalThis === 'object' ? globalThis.window : undefined)

  let source = null
  let connected = false
  let groupMembersResolver = null
  /** 宿主 facade：面板里的编辑按钮要 `openDialog` / `notify`，见 `setApi`。 */
  let api = null
  /**
   * 上一次广播给视口的"阶段 + 文档身份"。
   *
   * 用身份而不是每次重算：`refresh()` 在每条事件上都会跑，但阶段集合只在
   * 换文档 / 换阶段 / 编辑阶段定义时才变。100 000 构件的差集不必每秒重算。
   */
  let lastStageInactiveKey = null
  /** 正在进行中的 usage 请求与"期间又收到刷新"的脏标记（见 scheduleDefinitionUsage）。 */
  let usageRequest = null
  let usageDirty = false
  /**
   * 进行中的锁切换请求（`null` = 空闲）。
   *
   * 防连点与"失败不改状态"都靠它：请求在途时第二个调用直接得到 `lock-in-flight`
   * 错误，而不是发第二次 POST。
   */
  let lockRequest = null

  const state = {
    connected,
    /**
     * 模型锁（会话级、不进文档、不持久化在**文档**里）。
     *
     * P104 起**客户端与服务端同一把锁**：`locked` 是服务端 `DocumentSession.locked`
     * 的本地镜像，只有两种写入路径——{@link requestLock} 成功后的服务端回执，
     * 以及从快照/SSE 同步（刷新页面、切工作区、AI/脚本改锁）。视口插件通过
     * `bio:struct-lock-changed` 维护自己的镜像，不 import 本 store。
     *
     * 刷新页面不再"解锁"：首屏 `refresh()` 从 `/api/struct/state.locked` 静默
     * 校准（不发事件、不回写服务端）。锁不随文档保存，但随**服务端会话**存活。
     */
    locked: false,
    /**
     * 锁切换请求进行中（防连点）。
     *
     * 与 `locked` 分开：请求完成前 `locked` 保持旧值（失败时不改状态），界面
     * 只能凭这个字段禁按钮/显示"进行中"。功能区命令的 `enabled()` 读它。
     */
    lockPending: false,
    /** 当前文档；`null` = 尚未打开。 */
    document: null,
    /**
     * 当前选中的实体：
     * `{ kind: 'member' | 'section' | 'material' | 'group' | 'node' | 'link', id }`。
     */
    selection: null,
    /**
     * 视口多选集合：`{ members: number[], nodes: number[] }`。
     *
     * 结构视口通过窗口事件 `bio:struct-selection-changed` 广播；树/表/属性
     * 据此显示"已选 N 个"。`selection` 仍是**主选中**（最后加入的那个），
     * 既有面板不用改就能继续工作。
     */
    selectionSet: { members: [], nodes: [] },
    /**
     * 视口发来的**可见性镜像**（P339）：`{ hiddenMembers, hiddenNodes, showNodes }`。
     *
     * 隐藏集合与整类显示模式只存在于视口 store；模型树 / 表格 / 命令这里是
     * 第二份消费者。没有这条镜像时，树里仍能选中"画布上已隐藏"的对象，删除 /
     * 指定命令就会作用到看不见的构件上。只读；写入口只有视口广播。
     */
    viewportVisibility: { hiddenMembers: [], hiddenNodes: [], showNodes: true },
    /**
     * 当前选中的**工况名**（工况树与「运行选中工况」共用），`null` = 未选中。
     *
     * 放在 store 而不是工况树面板自己的界面状态里：功能区命令与工况树是两个
     * 模块，选中的工况必须让两边读到同一个值。
     */
    caseSelection: null,
    /**
     * 结果页「工况 / 组合」下拉当前选中的名字（`struct.result.case`），`null` = 未选中。
     *
     * 与 `caseSelection`（工况树选中）分开：树选中回答"要编辑 / 运行哪条工况"，
     * 而这里回答"结果面板正在看哪条结果"。两条时程工况时，结果面板必须跟着
     * 下拉切换，不能按"结果里第一条"随便挑（P47）。由 `case-commands.js` 写入，
     * 结果面板只读。
     */
    resultCase: null,
    /**
     * 当前选中的**荷载条目**：`{ kind: 'load', patternId, loadIndex }`，`null` = 未选中。
     *
     * 为什么和 `selection` 分开：点一条荷载时，用户同时想看到"它作用在哪个构件"，
     * 所以 `selection` 仍是那个构件（属性/模型树跟着走），荷载本身只记在这里。
     * 把两者塞进同一个字段会让"选中荷载"变成"取消选中构件"，右栏属性直接空白。
     * Ribbon 的「删除荷载」命令读这个字段（见 `load-commands.js`）。
     */
    loadSelection: null,
    /**
     * 当前施工阶段 id；`null` = 一次成型（全部构件）。
     *
     * 施工阶段是**视图状态**，不改文档、不进结果哈希：它只决定模型树/构件表
     * 显示哪些构件（前 k 阶段并集，见 `stages.js`）。切换阶段不触发求解。
     */
    currentStageId: null,
    /**
     * 截面/材料定义的使用计数快照（`GET /api/struct/definitions` 的 `usage`）。
     *
     * `undefined` = **尚未到达 / 读不到**（模型树先显示"未被引用"，数据到达后
     * 重画）。为什么不按构件现算就当没有：服务端 `definitionUsage()` 是唯一
     * 口径（与「定义」对话框同源），客户端再算一份必然在"改定义/删构件"时漂移；
     * 点击时需要的构件 id 仍从文档现取（见 `selectDefinition`），不依赖快照。
     */
    definitionsUsage: undefined,
    /**
     * 「按截面/材料过滤」的单选兼容字段：
     * `{ kind: 'section' | 'material', id }`，`null` = 当前不是恰好单选一条定义。
     *
     * 完整过滤集合在 `definitionFilters`（见下）；多选时本字段为 `null`。
     * 与 `selectionSet` 分开：清除过滤不该把"选了哪 N 根"一起清掉（画布仍
     * 高亮），而选中集合变化（框选/点构件）也不该悄悄改掉用户显式设的过滤。
     */
    definitionFilter: null,
    /**
     * 「按通用编组过滤」的单选兼容字段：`{ id }`，`null` = 当前不是恰好单选
     * 一个编组（或多选）。完整过滤集合在 `groupFilters`（见下）。
     */
    groupFilter: null,
    /**
     * 模型树多选过滤的完整集合（Ctrl/⌘ 点编组 / 截面 / 材料行）。
     *
     * `groupFilters` 是编组 id 数组、`definitionFilters` 是
     * `{ kind: 'section' | 'material', id }` 数组，均按用户点选顺序保存。
     * 单选时旧的 `groupFilter` / `definitionFilter` 继续同步（兼容既有消费者）；
     * 多选时它们为 `null`，由这两个数组表达。选择集取所选条件的交集：
     * 编组约束成员与节点（连接只进入组高亮），截面/材料只约束成员
     * （属性行没有节点成员）。清除过滤只撤过滤，不动当前选择。
     */
    groupFilters: [],
    definitionFilters: [],
    /** 最近一次成功结果；`undefined` = 没有可显示的结果。 */
    run: undefined,
    /** 结果是否过期（`run` 存在但输入哈希对不上，或源自己这么说）。 */
    stale: false,
    /**
     * 当前文档是否"只能编辑、不能分析"（工作台打开时的判定）。
     *
     * 初始 `true` 是刻意的 fail-closed：还没读到任何数据源时，界面不应假设
     * 可以求解。`refresh()` 用源的 `analysisBlocked` 覆盖它；源缺这个字段
     * （旧版宿主 / 手工夹具）时保持 `true`。
     */
    analysisBlocked: true,
    /**
     * 撤销 / 重做历史状态（服务端权威，客户端只读）。
     *
     * 功能区「编辑」组与 Ctrl+Z / Ctrl+Y 的 enabled 都读这里。初始 fail-closed
     * （两栈都空）：还没读到快照时按钮禁用，点下去也不会有 409 空请求。
     */
    history: emptyHistoryState(),
    /** 规范验算判据；`undefined` = 未执行 / 不可用。 */
    checks: undefined,
    /** 已登记的验算规格（用来区分"没装规范插件"与"全跳过"）。 */
    checkSpecs: undefined,
    /** 验算无法执行时的可操作原因。 */
    checksError: null,
    /** 读文档失败的原因。 */
    documentError: null,
    /** 读结果失败的原因。 */
    resultError: null,
    /**
     * 上一次**求解请求**的服务端错误原文；`null` = 没有失败。
     *
     * 与 `resultError` 分开：后者是"读结果失败"，这里是"求解本身抛错"。
     * 求解抛错时不会有新 run，若只弹一条通知，面板仍停在"尚未求解"——
     * 用户回头就看不到错误原文了（通知会被下一条盖掉）。
     */
    solveError: null,
    /**
     * 求解的**持久状态模型**（底栏胶囊 / 功能区按钮 / 结果 banner 共用）。
     *
     * 为什么不复用 `solveError`：它只说明"上一次请求抛错"，而用户要一眼区分
     * 求解中 / 完成 / 有警告 / 失败 / 结果过期。只靠一条会被覆盖的状态栏
     * 文本，切换面板后就再也找不回来。
     *
     * 状态迁移只走本文件的 `beginSolve` / `completeSolve` / `failSolve` /
     * `markAnalysisStale` / `resetAnalysisStatus`，面板不得各自改。
     */
    analysisStatus: emptyAnalysisStatus(),
    /** 文档校验问题；`undefined` = 数据源未提供（**不是**"没有问题"）。 */
    documentIssues: undefined,
    /**
     * 派生 warning（`link-dangling-endpoint` 等）；`undefined` = 数据源未提供
     * （**不是**"没有悬空端点"）。属性面板只从这里读，不再按文档几何重算。
     */
    warnings: undefined,
    /**
     * 派生失败的原因（服务端原文）；`null` = 派生成功 / 未尝试。
     *
     * `plate` / `membrane` / `solid` 在 P1 是派生层 fail-closed，文档校验器
     * 不报这些码；属性面板按这里显示真实原因，不写死"未实现"。
     */
    derivationError: null,
    /** 构件 id → 派生单元 id；`undefined` = 数据源未提供（内力列显示破折号）。 */
    memberToElements: undefined,
    /** 分析结点 id 按结果数组顺序；`undefined` = 数据源未提供（旧宿主回退 id - 1）。 */
    nodeOrder: undefined,
    /** 最近 50 条结构事件（底栏"消息"标签用，新的在后）。 */
    events: [],
    /** 最近一次 `struct/document-changed` 的失效面。 */
    invalidated: [],
    /** 最近一次处理的事件名（测试与状态栏用）。 */
    lastEvent: null,
  }

  function emit() {
    for (const listener of [...listeners]) {
      try {
        listener(state)
      } catch (error) {
        // 一个订阅者炸了不该让其余面板一起白屏（与 bio-plugin-struct/client/store.js 同策略）。
        console.error('[bio-workbench-client] 面板订阅者执行失败', error)
      }
    }
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') throw new Error('subscribe 需要函数')
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  /* ─────────────── 求解状态（持久状态机，P0） ─────────────── */

  /**
   * 写入下一份状态；返回是否真的变了。
   *
   * **不在这里 emit**：状态迁移经常发生在 `refresh()` / `applyEvent()` 内部，
   * 由调用方统一 emit 一次，避免面板在一次事件里重画两遍。功能区按钮的
   * enabled/标题依赖状态，所以写入成功后要 refresh（可选宿主能力）。
   *
   * 同一状态重复写入返回 false 且不刷新——"同一状态不重复通知"由这里保证。
   */
  function writeAnalysisStatus(next) {
    if (analysisStatusEquals(state.analysisStatus, next)) return false
    state.analysisStatus = next
    try {
      api?.shell?.ribbon?.refresh?.()
    } catch (error) {
      // 功能区是可选能力：没有它只是按钮态不更新，不影响状态本身。
      console.warn('[bio-workbench-client] 求解状态变化后刷新功能区失败', error)
    }
    return true
  }

  /** 公开迁移：写状态 + 通知订阅者。 */
  function commitAnalysisStatus(next) {
    const changed = writeAnalysisStatus(next)
    if (changed) emit()
    return changed
  }

  /** 当前文档校验问题的计数；`issuesKnown` 区分"0 条"与"读不到"。 */
  function issueCounts() {
    const issues = state.documentIssues
    const counts = countIssueSeverities(issues)
    return {
      warnings: counts.warning,
      errors: counts.error,
      issuesKnown: Array.isArray(issues),
    }
  }

  /** 从当前结果里取工况总数（P0 没有逐工况进度，成功时完成数 = 总数）。 */
  function caseTotals() {
    const totals = runCaseTotals(state.run)
    return {
      totalCases: Number.isInteger(totals.totalCases) ? totals.totalCases : null,
      completedCases: Number.isInteger(totals.completedCases) ? totals.completedCases : null,
    }
  }

  /**
   * 求解开始：进入 `solving`，清掉上一条错误与旧计数。
   *
   * 记录 `startedAt` 是为了失败/取消时也能说出"试了多久"；不确定进度条
   * 不需要它，但结果面板的 banner 需要。
   *
   * @param {{ totalCases?: number, caseName?: string }} [options]
   * @returns {boolean} 状态是否真的变了
   */
  function beginSolve(options = {}) {
    const totalCases =
      typeof options.totalCases === 'number' &&
      Number.isInteger(options.totalCases) &&
      options.totalCases >= 0
        ? options.totalCases
        : null
    const caseName =
      typeof options.caseName === 'string' && options.caseName !== ''
        ? options.caseName
        : null
    return commitAnalysisStatus({
      ...emptyAnalysisStatus(),
      phase: 'solving',
      startedAt: Date.now(),
      totalCases,
      completedCases: 0,
      caseName,
      updatedAt: Date.now(),
    })
  }

  /**
   * 求解成功：进入 `done`；有 warning 仍是 done（警告计数单独展示）。
   *
   * @param {{ elapsedMs?: number, totalCases?: number, completedCases?: number,
   *   warnings?: number, errors?: number, issuesKnown?: boolean }} [outcome]
   */
  function completeSolve(outcome = {}) {
    const counts = issueCounts()
    const totals = caseTotals()
    const current = state.analysisStatus
    const elapsedMs =
      typeof outcome.elapsedMs === 'number' && Number.isFinite(outcome.elapsedMs)
        ? outcome.elapsedMs
        : (typeof current.elapsedMs === 'number' ? current.elapsedMs : null)
    return commitAnalysisStatus({
      ...current,
      phase: 'done',
      startedAt: current.startedAt,
      elapsedMs,
      totalCases:
        Number.isInteger(outcome.totalCases) ? outcome.totalCases : totals.totalCases,
      completedCases:
        Number.isInteger(outcome.completedCases)
          ? outcome.completedCases
          : totals.completedCases,
      warnings: Number.isInteger(outcome.warnings) ? outcome.warnings : counts.warnings,
      errors: Number.isInteger(outcome.errors) ? outcome.errors : counts.errors,
      issuesKnown:
        typeof outcome.issuesKnown === 'boolean' ? outcome.issuesKnown : counts.issuesKnown,
      message: null,
      caseName: current.caseName,
      updatedAt: Date.now(),
    })
  }

  /**
   * 求解失败：进入 `failed`，**保留服务端原文**。
   *
   * @param {unknown} message 服务端消息（不改写）
   * @param {{ elapsedMs?: number, warnings?: number, errors?: number,
   *   issuesKnown?: boolean }} [outcome]
   */
  function failSolve(message, outcome = {}) {
    const text = typeof message === 'string' && message.length > 0 ? message : null
    const counts = issueCounts()
    const current = state.analysisStatus
    const elapsedMs =
      typeof outcome.elapsedMs === 'number' && Number.isFinite(outcome.elapsedMs)
        ? outcome.elapsedMs
        : null
    return commitAnalysisStatus({
      ...current,
      phase: 'failed',
      elapsedMs,
      warnings: Number.isInteger(outcome.warnings) ? outcome.warnings : counts.warnings,
      errors: Number.isInteger(outcome.errors) ? outcome.errors : counts.errors,
      issuesKnown:
        typeof outcome.issuesKnown === 'boolean' ? outcome.issuesKnown : counts.issuesKnown,
      message: text,
      completedCases: null,
      updatedAt: Date.now(),
    })
  }

  /**
   * 求解**已取消**（用户主动停止）：进入 `cancelled`，不是失败。
   *
   * 为什么单独一个阶段而不是复用 `failed`：取消没有错误原文、没有错误计数，
   * 结果面板不该把它当"求解失败"展示；胶囊与结果 banner 要能说"已取消/已停止"，
   * 并且界面必须解除阻塞（可以立刻重新求解）。
   *
   * @param {{ elapsedMs?: number }} [outcome]
   */
  function cancelSolve(outcome = {}) {
    const current = state.analysisStatus
    const elapsedMs =
      typeof outcome.elapsedMs === 'number' && Number.isFinite(outcome.elapsedMs)
        ? outcome.elapsedMs
        : null
    return commitAnalysisStatus({
      ...current,
      phase: 'cancelled',
      elapsedMs,
      message: null,
      completedCases: null,
      updatedAt: Date.now(),
    })
  }

  /**
   * 文档变了：**仅在已有结果时**进入 `stale`。
   *
   * 没有结果时文档编辑只是"还没算过"，把它标成过期会让用户以为算过又坏了。
   * 求解中途收到文档事件不改状态：当前请求会给出它自己的成功/失败结论。
   *
   * @param {string} [reason] 过期原因（默认用词条）
   * @returns {boolean} 状态是否真的变了
   */
  function markStaleInternal(reason, options = {}) {
    // `force`：文档事件已经证明"刚才有过结果"，即使同一次 refresh 把 run 清掉了
    // （服务端在编辑后让结果失效），也要让胶囊停在 stale，而不是误报"尚未求解"。
    const force = options.force === true
    if (!force && (state.run === undefined || state.run === null)) return false
    const current = state.analysisStatus
    if (current.phase === 'solving') return false
    const message =
      typeof reason === 'string' && reason.length > 0
        ? reason
        : t('workbench.analysis.status.stale-reason')
    return writeAnalysisStatus({
      ...current,
      phase: 'stale',
      elapsedMs: null,
      completedCases: null,
      warnings: 0,
      errors: 0,
      issuesKnown: false,
      message,
      updatedAt: Date.now(),
    })
  }

  /** 公开迁移：文档变化时把已有结果标成过期（写状态 + 通知订阅者）。 */
  function markAnalysisStale(reason) {
    const changed = markStaleInternal(reason)
    if (changed) emit()
    return changed
  }

  /** 新文档 / 切换工作区：回到 idle，并清掉上一条求解错误。 */
  function resetAnalysisStatus() {
    state.solveError = null
    return commitAnalysisStatus({
      ...emptyAnalysisStatus(),
      updatedAt: Date.now(),
    })
  }

  /**
   * `refresh()` 之后用快照校准状态。
   *
   * 只做**不需要用户操作就能知道**的迁移：
   *  - 快照说过期 → stale（仅当有结果，且不在求解中）；
   *  - 有可用结果且状态还是 idle（打开已有结果的会话）→ done；
   *  - 结果没了而状态停在 done/stale → 回到 idle；
   *  - done 状态下文档问题计数变了 → 更新 warnings/errors。
   *
   * **不覆盖 `failed`**：失败原文与"用户还没处理"的语义只有下一次求解/换文档
   * 才该消失。
   */
  function reconcileAnalysisStatusFromSnapshot() {
    const current = state.analysisStatus
    if (current.phase === 'solving') return
    const hasRun = state.run !== undefined && state.run !== null

    if (!hasRun) {
      if (current.phase === 'done' || current.phase === 'stale') {
        writeAnalysisStatus({ ...emptyAnalysisStatus(), updatedAt: Date.now() })
      }
      return
    }

    if (state.stale === true) {
      if (current.phase !== 'stale') {
        writeAnalysisStatus({
          ...current,
          phase: 'stale',
          elapsedMs: null,
          completedCases: null,
          warnings: 0,
          errors: 0,
          issuesKnown: false,
          message: t('workbench.analysis.status.stale-reason'),
          updatedAt: Date.now(),
        })
      }
      return
    }

    if (current.phase === 'idle') {
      const counts = issueCounts()
      const totals = caseTotals()
      writeAnalysisStatus({
        ...current,
        phase: 'done',
        elapsedMs:
          typeof state.run?.elapsedMs === 'number' ? state.run.elapsedMs : null,
        totalCases: totals.totalCases,
        completedCases: totals.completedCases,
        warnings: counts.warnings,
        errors: counts.errors,
        issuesKnown: counts.issuesKnown,
        message: null,
        updatedAt: Date.now(),
      })
      return
    }

    if (current.phase === 'done') {
      const counts = issueCounts()
      if (
        current.warnings !== counts.warnings ||
        current.errors !== counts.errors ||
        current.issuesKnown !== counts.issuesKnown
      ) {
        writeAnalysisStatus({ ...current, ...counts, updatedAt: Date.now() })
      }
    }
  }

  /**
   * 重新从数据源读取。
   *
   * 每一步单独 try：`document()` 成功而 `runChecks()` 失败时（例如结果过期）
   * 仍应能显示模型树，并如实给出验算失败原因。
   */
  function refresh() {
    if (source === null) return

    state.documentError = null
    try {
      state.document = typeof source.document === 'function' ? source.document() : null
    } catch (error) {
      state.document = null
      state.documentError = messageOf(error)
    }

    state.resultError = null
    try {
      state.run = typeof source.result === 'function' ? source.result() : undefined
    } catch (error) {
      state.run = undefined
      state.resultError = messageOf(error)
    }

    state.stale = readStale(source)

    // 校验问题与"构件 → 单元"是可选桥接：读不到就是 undefined（不知道），
    // 不补空数组/空映射，否则界面会把"没提供"显示成"没有问题/没有内力"。
    state.documentIssues = readDocumentIssues(source)
    state.memberToElements = readMemberToElements(source)
    state.nodeOrder = readNodeOrder(source)
    // 派生 warning 与文档校验问题分开读：前者是"能不能算"的诊断，后者是
    // "文档自不自洽"。读不到保持 `undefined`，面板不会把它当成"没有"。
    state.warnings = readDerivedWarnings(source)
    state.derivationError = readDerivationError(source)

    // 换文档后当前阶段可能已经不存在（阶段 id 全换/文档重开）：回到一次成型，
    // 而不是让"阶段 #7"悄悄过滤掉所有构件。
    reconcileCurrentStage()
    // 定义被删/换文档时，指向它的"按定义过滤"也要清掉，否则底栏会一直只
    // 显示一个已经不存在的截面引用的 0 行（看着像"构件都没了"）。
    reconcileDefinitionFilter()
    reconcileGroupFilter()
    // 阶段集合（文档 / 当前阶段）可能变了：把幽灵构件集合推给视口。
    publishStageInactive()
    // 定义使用计数与文档分开取（`GET /api/struct/definitions` 的 usage 是
    // 服务端唯一口径）。异步：到达前模型树先画"未被引用"，到了再重画。
    void scheduleDefinitionUsage()

    // 决策字段单独读、单独 fail-closed：它不能从 `documentIssues` 推。
    // 快照是权威来源；刷新页面后靠它恢复"只能编辑"（事件流可能已经断了）。
    state.analysisBlocked = readAnalysisBlocked(source)

    // 历史状态随每次 refresh 重读：撤销 / 重做成功后桥接层已经 reload 过快照，
    // 这里只需把新的两栈状态取回来——按钮 enabled 与提示文案都依赖它。
    state.history = readHistory(source)

    // 锁状态以服务端快照为准（刷新页面 / 切工作区 / AI 或脚本改锁后的校准）。
    // **静默**：只改本地值，不派发 `bio:struct-lock-changed`——快照同步不是一次
    // "锁切换动作"，更不能用它反过来触发写服务端（会形成"读→写→读"的回环）。
    // 功能区标题/图标的刷新由 registrar 订阅 store 变更完成（见 model-lock.js）。
    syncLockFromSource()

    state.checkSpecs = undefined
    if (typeof source.checkSpecs === 'function') {
      try {
        state.checkSpecs = source.checkSpecs()
      } catch {
        // 规格表读不到不影响模型与结果；按"未配置"处理，不编造通过。
        state.checkSpecs = undefined
      }
    }

    state.checks = undefined
    state.checksError = null
    if (state.run !== undefined && !state.stale && typeof source.runChecks === 'function') {
      try {
        state.checks = source.runChecks()
      } catch (error) {
        // 没有结果 / 结果过期时验算会拒绝——这是**正常装配状态**，不是崩溃。
        state.checksError = messageOf(error)
      }
    }

    // 快照是"打开已有结果的会话 / 结果被清空 / 页面刷新"的权威来源：
    // 用它校准胶囊状态，但不覆盖 failed（失败原文只由下一次求解/换文档清）。
    reconcileAnalysisStatusFromSnapshot()
  }

  /**
   * 从数据源快照校准锁状态（**静默**）。
   *
   * 只有数据源明确给出布尔 `locked` 才采纳：拿不到（旧宿主 / 夹具源）时保持
   * 原有本地状态，不把"不知道"当成"未锁定"。请求进行中不采纳——此时服务端
   * 值可能还是上一个动作的，等回执更可靠。
   *
   * 不派发 `bio:struct-lock-changed`：这条事件表示"发生了一次锁切换"，会被
   * 视口与宿主当作动作回声；快照同步只是校准，静默改值即可。
   *
   * @returns {boolean} 本地锁状态是否真的变了
   */
  function syncLockFromSource() {
    if (source === null || state.lockPending === true) return false
    let next
    try {
      next = source.locked
    } catch {
      return false
    }
    if (typeof next !== 'boolean' || state.locked === next) return false
    state.locked = next
    return true
  }

  /**
   * 把模型锁切到 `locked`：**先写服务端，成功后才改本地**。
   *
   * 所有锁变更入口（手动按钮、求解后自动锁、宿主命令）都走这里：
   *
   *  1. 参数不是布尔 → 拒绝（不猜）；
   *  2. 已有请求在途 → 拒绝并给"正在切换"文案（防连点；界面另由 `lockPending`
   *     禁用按钮）；
   *  3. 数据源没有 `requestLock`（宿主没桥接 `POST /api/struct/lock`）→ 明确
   *     失败，**不**退回"只改本地"——那正是 P104 要消灭的假锁；
   *  4. `POST` 成功 → 用服务端回执的 `locked`（权威值）更新本地并发一次
   *     `bio:struct-lock-changed`；
   *  5. 失败 → 本地状态不动，原样返回服务端 `error.message` 给调用方提示。
   *
   * @param {boolean} locked
   * @returns {Promise<{ok: boolean, locked?: boolean, changed?: boolean,
   *   error?: {code: string, message: string}}>}
   */
  async function requestLock(locked) {
    if (typeof locked !== 'boolean') {
      return {
        ok: false,
        error: { code: 'lock-invalid', message: t('workbench.lock.invalid') },
      }
    }
    if (lockRequest !== null) {
      return {
        ok: false,
        error: { code: 'lock-in-flight', message: t('workbench.lock.in-flight') },
      }
    }
    const request =
      source !== null && typeof source.requestLock === 'function' ? source.requestLock : undefined
    if (request === undefined) {
      return {
        ok: false,
        error: { code: 'lock-endpoint-missing', message: t('workbench.lock.no-endpoint') },
      }
    }

    state.lockPending = true
    emit()
    const task = (async () => {
      try {
        return await Reflect.apply(request, source, [locked])
      } catch (error) {
        return { ok: false, error: { code: 'lock-request-failed', message: messageOf(error) } }
      }
    })()
    lockRequest = task
    let response
    try {
      response = await task
    } finally {
      lockRequest = null
      state.lockPending = false
    }

    if (response !== null && typeof response === 'object' && response.ok === true) {
      // 服务端回执是唯一权威：它可能与请求值不同（例如另一客户端刚好抢先切换）。
      const next = typeof response.locked === 'boolean' ? response.locked : locked
      setLocked(next)
      // `lockPending` 的变化也要重画（按钮 enabled() 读它）。
      emit()
      return { ok: true, locked: next, changed: response.changed === true }
    }

    emit()
    const error = response?.error
    return {
      ok: false,
      error: {
        code:
          typeof error?.code === 'string' && error.code !== ''
            ? error.code
            : 'lock-request-failed',
        message:
          typeof error?.message === 'string' && error.message !== ''
            ? error.message
            : t('workbench.lock.unlock-failed-unknown'),
      },
    }
  }

  /**
   * 求解成功后的自动锁（幂等）：同样先 `POST /api/struct/lock`。
   *
   * 失败必须说出来：用户以为"算完就锁上了"，实际服务端没锁，AI / 脚本还能改
   * 模型——这比不锁更危险。因此失败给一条 error 提示，且本地保持未锁定。
   *
   * @returns {Promise<boolean>} 是否真的锁上了
   */
  async function lockAfterSolve() {
    if (state.locked === true || state.lockPending === true) return false
    const result = await requestLock(true)
    if (result.ok !== true) {
      try {
        api?.notify?.(
          t('workbench.lock.auto-lock-failed', { message: result.error?.message ?? '' }),
          'error',
        )
      } catch {
        // 提示通道不可用：失败本身已经由返回值表达。
      }
      return false
    }
    // 服务端回执不是"已锁"时以服务端为准（例如另一客户端同时解锁），不假提示。
    if (result.locked !== true) return false
    try {
      // 自动锁是"求解完成"的信息回执：顶部 toast（见 announce.js），不占右下角。
      // 不写状态栏文字：锁状态由状态栏最左侧的按钮（变红为「解锁」）表达。
      announceInfo(api, t('workbench.lock.auto-locked-notice'), targetWindow)
      api?.shell?.ribbon?.refresh?.()
    } catch (error) {
      // 提示/刷新是可选宿主能力：锁本身已经生效。
      console.warn('[bio-workbench-client] 自动锁后的界面刷新失败', error)
    }
    return true
  }

  /**
   * 求解成功 → 自动锁定（P73，传统结构软件语义）。
   *
   * 只认 `struct/result-changed` 事件：编排层**只在成功求解后**发它（失败不发），
   * 所以"有没有这个事件"就是成功与否的唯一判据。不按"快照里有 run 就锁"
   * 在 `refresh()` 里做——那样 casetree 等直接 connect 一份带结果的夹具也会被锁，
   * 而且会把"打开一份已有结果的旧会话"误当成本次求解。
   *
   * 事件到达时快照已经由宿主/桥接层重读过（F5 甚至先 `reload()` 再收到 SSE），
   * 因此这里读 `state.run` 是安全的；仍然要求 `stale !== false` 且结果非空，
   * 做到"证明不了有结果就不锁"。
   */

  function disconnect() {
    for (const dispose of sourceDisposers.splice(0)) {
      try {
        dispose()
      } catch (error) {
        console.error('[bio-workbench-client] 解除事件订阅失败', error)
      }
    }
    source = null
    state.connected = false
    // 换数据源后旧 usage 不再可信；到达中的请求由 `scheduleDefinitionUsage`
    // 里的 `source === current` 检查丢弃，不会把旧源的计数画到新源上。
    state.definitionsUsage = undefined
    clearTreeFilterState()
  }

  /**
   * 绑定数据源并订阅两条事件。
   *
   * 返回解除函数；重复 `connect` 会先解除旧的，避免一个面板收到两份通知。
   */
  function connect(nextSource) {
    if (
      nextSource === null ||
      (typeof nextSource !== 'object' && typeof nextSource !== 'function')
    ) {
      throw new Error('结构工作台数据源无效：需要一个对象（至少提供 document()）')
    }
    if (typeof nextSource.document !== 'function') {
      throw new Error(
        '结构工作台数据源缺少 document()：面板无法读取当前文档。' +
          '请让宿主桥接 ctx.structAnalysis 的只读面（document / result / stale / checkSpecs / runChecks）。',
      )
    }

    disconnect()
    source = nextSource
    state.connected = true

    if (typeof nextSource.on === 'function') {
      for (const event of [
        STRUCT_EVENTS.documentChanged,
        STRUCT_EVENTS.resultChanged,
        // 会话级锁事件：AI 工具 / HTTP 脚本改锁后，界面无需刷新就跟着变。
        STRUCT_EVENTS.lockChanged,
      ]) {
        try {
          const dispose = nextSource.on(event, (payload) => applyEvent(event, payload))
          if (typeof dispose === 'function') sourceDisposers.push(dispose)
        } catch (error) {
          // 订阅失败不影响首屏（refresh 仍能读到当前状态），但如实记录：
          // 没有订阅就没有后续更新，用户会看到"界面不刷新"。
          console.error(`[bio-workbench-client] 订阅 ${event} 失败`, error)
        }
      }
    }

    refresh()
    emit()
    return () => {
      // 只解除自己那一次连接：重复 connect 后旧 disposer 不能把新数据源关掉。
      if (source !== nextSource) return
      disconnect()
      emit()
    }
  }

  /** 测试 / 宿主直接换文档（不经过服务面）。 */
  function setDocument(document) {
    state.document = document ?? null
    state.documentError = null
    // 换文档 = 换了一份输入：上一次求解的结论（无论成功/失败/过期）都对应旧模型。
    // 底栏胶囊因此回到 idle；求解错误原文也一起清掉（结果面板不该再显示旧错误）。
    writeAnalysisStatus({ ...emptyAnalysisStatus(), updatedAt: Date.now() })
    state.solveError = null
    reconcileCurrentStage()
    reconcileDefinitionFilter()
    reconcileGroupFilter()
    publishStageInactive()
    emit()
  }

  /**
   * 测试 / 宿主直接设置结果与验算。
   *
   * `stale` 为真时**同时清掉判据**：过期结果与由它算出的判据必须一起消失。
   *
   * 这里也校准胶囊：宿主/测试直接塞一份结果时，胶囊应显示 done（过期则 stale），
   * 而不是停在 idle——面板看到的状态与结果必须一致。
   */
  function setResult(run, options = {}) {
    state.run = run
    state.stale = options.stale === true
    state.checks = state.stale ? undefined : options.checks
    state.checkSpecs = options.checkSpecs
    state.checksError = state.stale ? null : (options.checksError ?? null)
    if (run !== undefined && run !== null) {
      if (state.stale) {
        if (state.analysisStatus.phase !== 'solving') {
          writeAnalysisStatus({
            ...state.analysisStatus,
            phase: 'stale',
            elapsedMs: null,
            warnings: 0,
            errors: 0,
            issuesKnown: false,
            message: t('workbench.analysis.status.stale-reason'),
            updatedAt: Date.now(),
          })
        }
      } else if (state.analysisStatus.phase !== 'solving') {
        const counts = issueCounts()
        const totals = caseTotals()
        writeAnalysisStatus({
          ...state.analysisStatus,
          phase: 'done',
          elapsedMs: typeof run.elapsedMs === 'number' ? run.elapsedMs : null,
          totalCases: totals.totalCases,
          completedCases: totals.completedCases,
          ...counts,
          message: null,
          updatedAt: Date.now(),
        })
      }
    } else if (
      state.analysisStatus.phase === 'done' ||
      state.analysisStatus.phase === 'stale'
    ) {
      writeAnalysisStatus({ ...emptyAnalysisStatus(), updatedAt: Date.now() })
    }
    emit()
  }

  /** 只更新验算（结果没变时用）。 */
  function setChecks(checks, checkSpecs, checksError = null) {
    if (state.stale) {
      state.checks = undefined
      state.checksError = null
      emit()
      return
    }
    state.checks = checks
    state.checkSpecs = checkSpecs
    state.checksError = checksError
    emit()
  }

  /** 当前隐藏构件 id 集合（视口镜像的本地投影）。 */
  function hiddenMemberSet() {
    return new Set(state.viewportVisibility.hiddenMembers)
  }

  /** 当前隐藏节点（joint）id 集合。 */
  function hiddenNodeSet() {
    return new Set(state.viewportVisibility.hiddenNodes)
  }

  /** 选择目标是否被隐藏（结点：点显示关闭或逐节点隐藏都不可选）。 */
  function selectionHidden(selection) {
    const kind = typeof selection?.kind === 'string' ? selection.kind : ''
    if (kind === 'node') {
      if (state.viewportVisibility.showNodes === false) return true
      const id = positiveId(selection?.id)
      return id === undefined ? false : hiddenNodeSet().has(id)
    }
    if (kind !== 'member' && kind !== 'link') return false
    const id = positiveId(selection?.id)
    return id === undefined ? false : hiddenMemberSet().has(id)
  }

  /** 过滤掉隐藏构件（模型树/表格/编组都可能持有隐藏前的 id）。 */
  function visibleMembers(ids) {
    const hidden = hiddenMemberSet()
    return ids.filter((id) => !hidden.has(id))
  }

  function visibleNodes(ids) {
    if (state.viewportVisibility.showNodes === false) return []
    const hidden = hiddenNodeSet()
    return ids.filter((id) => !hidden.has(id))
  }

  /**
   * 接收视口可见性广播（P339）。
   *
   * 先裁剪选择集合，再 emit：树/表在收到这一帧时看到的已经是"不可见对象
   * 不在选中里"，不会先亮一下再消失。
   */
  function applyViewportVisibility(detail) {
    const source = detail !== null && typeof detail === 'object' ? detail : {}
    const hiddenMembers = normalizeSelectionIds(source.hiddenMembers)
    const hiddenNodes = normalizeSelectionIds(source.hiddenNodes)
    const showNodes = source.showNodes !== false
    const previous = state.viewportVisibility
    const sameMembers =
      previous.hiddenMembers.length === hiddenMembers.length &&
      previous.hiddenMembers.every((id, index) => id === hiddenMembers[index])
    const sameNodes =
      previous.hiddenNodes.length === hiddenNodes.length &&
      previous.hiddenNodes.every((id, index) => id === hiddenNodes[index])
    if (sameMembers && sameNodes && previous.showNodes === showNodes) return false
    state.viewportVisibility = { hiddenMembers, hiddenNodes, showNodes }
    const hidden = new Set(hiddenMembers)
    const hiddenNodeIds = new Set(hiddenNodes)
    const members = state.selectionSet.members.filter((id) => !hidden.has(id))
    const nodes = showNodes
      ? state.selectionSet.nodes.filter((id) => !hiddenNodeIds.has(id))
      : []
    const linkedId = state.selection?.kind === 'link' ? positiveId(state.selection.id) : undefined
    const linkHidden = linkedId !== undefined && hidden.has(linkedId)
    const changed =
      members.length !== state.selectionSet.members.length ||
      nodes.length !== state.selectionSet.nodes.length ||
      linkHidden
    if (changed) {
      state.selectionSet = { members, nodes }
      if (state.selection?.kind === 'member') {
        const id = positiveId(state.selection.id)
        if (id !== undefined && hidden.has(id)) {
          state.selection =
            members.length > 0 ? { kind: 'member', id: members.at(-1) } : null
        }
      } else if (state.selection?.kind === 'link') {
        const id = positiveId(state.selection.id)
        if (id !== undefined && hidden.has(id)) state.selection = null
      } else if (state.selection?.kind === 'node') {
        const id = positiveId(state.selection.id)
        if (!showNodes || (id !== undefined && hiddenNodeIds.has(id))) {
          state.selection =
            nodes.length > 0 ? { kind: 'node', id: nodes.at(-1) } : null
        }
      }
    }
    emit()
    return true
  }

  /**
   * Ctrl/Cmd 多选切换（模型树）：构件 / 结点在当前集合里加/减一项。
   *
   * 集合顺序与视口 `selectMany` 一致——最后加入的在尾部，主选中取"最后一个
   * 构件，没有构件时取最后一个结点"；所以工作台与视口回播能逐项对齐。
   * 取消最后一个选中项时发送空集合，清掉画布选择。
   */
  function toggleGeometrySelection(selection) {
    const kind = typeof selection?.kind === 'string' ? selection.kind : undefined
    if (kind !== 'member' && kind !== 'node') return false
    if (selectionHidden(selection)) return false
    const id = positiveId(selection.id)
    if (id === undefined) return false
    const members = visibleMembers(normalizeSelectionIds(state.selectionSet?.members))
    const nodes = visibleNodes(normalizeSelectionIds(state.selectionSet?.nodes))
    const target = kind === 'member' ? members : nodes
    const at = target.indexOf(id)
    if (at >= 0) target.splice(at, 1)
    else target.push(id)

    state.selectionSet = { members, nodes }
    // 与普通树点击同一口径：离开"按定义 / 按编组过滤"的上下文。
    clearTreeFilterState()
    const primaryMember = members.at(-1)
    const primaryNode = nodes.at(-1)
    state.selection =
      primaryMember !== undefined
        ? { kind: 'member', id: primaryMember }
        : primaryNode !== undefined
          ? { kind: 'node', id: primaryNode }
          : null
    requestViewportSelection({
      ...(state.selection === null
        ? {}
        : { kind: state.selection.kind, id: state.selection.id }),
      members,
      nodes,
    })
    requestGroupHighlight(null)
    emit()
    return true
  }

  /** 选择实体（界面状态，不是文档编辑；不会触发 document-changed）。 */
  function select(selection, options = {}) {
    if (options?.toggle === true) return toggleGeometrySelection(selection)
    // P339：隐藏对象不可选中——模型树/表格点它等于没点，而不是"选中一个
    // 看不见的构件"再让删除/指定作用上去。
    if (selectionHidden(selection)) return false
    state.selection = selection ?? null
    // 树/表点击是单选：同步集合，避免还显示上一次框选的规模。
    state.selectionSet = selectionSetOf(state.selection)
    // 离开"按定义 / 按编组过滤"的上下文：用户点的是某根构件，底栏不该继续只显示
    // 上一个截面或编组引用的那 N 行（否则会以为点中的构件不在表里）。
    clearTreeFilterState()
    // 树里选中的是几何对象时，同步给视口：画布高亮与右键/Delete 删除读的是
    // 视口那份选择（见 `VIEWPORT_SELECT_EVENT`）。材料/截面不是几何对象，
    // `requestViewportSelection` 会拒绝，不会误清画布选择。
    requestViewportSelection(state.selection)
    // 离开编组选中：清掉画布上的编组高亮（连接线 / 节点标记），否则会一直亮。
    if (state.selection?.kind !== 'group') requestGroupHighlight(null)
    emit()
    return true
  }

  /**
   * 接收结构视口广播的多选集合（`bio:struct-selection-changed`）。
   *
   * 主选中取"最后加入的构件，没有构件时取最后一个结点"——与结构插件的
   * `store.selectMany` 同一规则，两边不会对"属性面板该显示谁"各执一词。
   * 坏载荷收敛成空集合（不抛异常：广播是跨包边界，发方可能来自旧版本）。
   *
   * ## 一次点击不去重时面板会重绘两轮
   *
   * 工作台 `select()` 先 `emit()`，再派发 `bio:struct-select` → 视口写回
   * `store.selectMany` → 广播 `bio:struct-selection-changed` → 这里。第二轮的
   * members / nodes / 主选中与第一轮**完全相同**，再 `emit()` 就是纯冗余
   * （10 万构件时每次都是整组面板重绘）。所以先算目标值，两项都与当前状态
   * 逐项相等时直接返回 `false`，不写 state、不 emit。
   *
   * @param {{members?: Iterable<number>, nodes?: Iterable<number>,
   *          links?: Iterable<number>} | null | undefined} detail
   * @returns {boolean} 是否真的改动了状态（`false` = 重复回播，已忽略）
   */
  function setViewportSelection(detail) {
    const source = detail !== null && typeof detail === 'object' ? detail : {}
    // 视口在隐藏后会立即广播"选择已裁剪"；这里是跨包边界的第二道保险：
    // 旧版本视口 / 迟到的事件不能把隐藏 id 写回工作台选择。
    const members = visibleMembers(normalizeSelectionIds(source.members))
    const nodes = visibleNodes(normalizeSelectionIds(source.nodes))
    // 视口新增的可选字段：旧版视口的广播没有它们，按"没有"处理。
    // 支座选择已删除（ADR-0057）：支座是结点属性，选中它就是选中结点。
    const links = normalizeSelectionIds(source.links)
    // 点编组行会先写 `selection.kind='group'`，再请求视口选中成员；视口回播
    // `bio:struct-selection-changed` 时若把主选中改回"最后一根构件"，属性面板
    // 就从"编组"跳成"构件"——用户点的是组，看到的却是某根梁。这里做一次对齐：
    // **回播的成员 / 节点集合恰好等于当前编组**时保留编组选中。
    const currentSelection = state.selection
    const currentGroup =
      currentSelection?.kind === 'group' ? explicitGroupById(currentSelection.id) : undefined
    // 编组选中只把**可见**成员发给视口；回播也必须按同一份可见集合比较，
    // 否则用户隐藏了组内某根构件时会把"编组选中"误降级成某根构件的选中，
    // 随后点空白只清了构件选择，编组的节点 / 连接高亮却留了下来。
    const groupMembersNow =
      currentGroup === undefined ? [] : visibleMembers(groupMembers(positiveId(currentGroup.id)))
    const groupNodesNow =
      currentGroup === undefined ? [] : visibleNodes(groupJointIds(positiveId(currentGroup.id)))
    const sameMembers =
      members.length === groupMembersNow.length &&
      members.every((id) => groupMembersNow.includes(id))
    const sameNodes =
      nodes.length === groupNodesNow.length && nodes.every((id) => groupNodesNow.includes(id))
    const keepGroup =
      currentGroup !== undefined &&
      members.length + nodes.length > 0 &&
      sameMembers &&
      sameNodes
    const primaryMember = members.at(-1)
    const primaryNode = nodes.at(-1)
    const primaryLink = links.at(-1)
    let nextSelection = null
    if (keepGroup && currentGroup !== undefined && positiveId(currentGroup.id) !== undefined) {
      nextSelection = { kind: 'group', id: positiveId(currentGroup.id) }
    } else if (primaryMember !== undefined) nextSelection = { kind: 'member', id: primaryMember }
    else if (primaryNode !== undefined) nextSelection = { kind: 'node', id: primaryNode }
    else if (primaryLink !== undefined) nextSelection = { kind: 'link', id: primaryLink }
    // 第二轮回播：集合与主选中都和当前相同 → 不写 state、不 emit。`keepGroup`
    // 保留下来的 group 与当前主选中相同，也在这里被判定为"无变化"。
    const selectionChanged = !(
      sameIdSequence(state.selectionSet.members, members) &&
      sameIdSequence(state.selectionSet.nodes, nodes) &&
      sameSelection(state.selection, nextSelection)
    )
    // 清空/改选视口选择时，编组的连接与节点成员也在视口侧高亮。它们不进入
    // selectedMembers/Nodes，因此不会随广播自动消失；必须在离开编组选中时
    // 明确清一次，否则点空白取消选择后节点标记仍挂在画布上。多选编组时主
    // 选中是交集里的构件（不是 group），但 `groupFilters` 仍让高亮生效，
    // 所以判据还要看过滤集合，否则多选编组的高亮不会随视口改选而清除。
    const groupHighlighted =
      state.selection?.kind === 'group' ||
      (Array.isArray(state.groupFilters) && state.groupFilters.length > 0)
    if (groupHighlighted && nextSelection?.kind !== 'group' && selectionChanged) {
      requestGroupHighlight(null)
    }
    if (!selectionChanged) return false
    state.selectionSet = { members, nodes }
    state.selection = nextSelection
    emit()
    return true
  }

  /* ─────────────── 定义（材料/截面）使用情况与过滤 ─────────────── */

  /**
   * 文档里引用某个定义的构件 id（按文档顺序、去重）。
   *
   * 为什么现算而不读 `definitionsUsage`：usage 只给**计数**，点击要的是
   * "选中哪些构件"；从 `members[].sectionId/materialId` 取 id 是文档层的
   * 引用关系，与派生/求解无关。定义不存在时返回空数组（不抛异常）。
   */
  function definitionMembers(kind, id) {
    const wanted = kind === 'section' ? definitionIdOf(id) : definitionIdOf(id)
    const document = state.document
    const members = Array.isArray(document?.members) ? document.members : []
    if (wanted === undefined) return []
    /** 材料 → 引用它的截面 id（v8：构件没有 materialId）。 */
    const sectionIdsForMaterial = () => {
      const ids = new Set()
      const sections = [
        ...(Array.isArray(document?.frameSections) ? document.frameSections : []),
        ...(Array.isArray(document?.surfaceSections) ? document.surfaceSections : []),
        ...(Array.isArray(document?.solidSections) ? document.solidSections : []),
        ...(Array.isArray(document?.cableSections) ? document.cableSections : []),
      ]
      for (const section of sections) {
        const referenced =
          section?.family === 'solid' || section?.family === 'cable'
            ? section.materialId === wanted
            : Array.isArray(section?.parts) &&
              section.parts.some((part) => part?.materialId === wanted)
        if (referenced) ids.add(String(section.id))
      }
      return ids
    }
    const sectionIds = kind === 'material' ? sectionIdsForMaterial() : new Set([wanted])
    const ids = []
    const seen = new Set()
    for (const member of members) {
      const sectionId = definitionIdOf(member?.sectionId)
      if (sectionId === undefined || !sectionIds.has(sectionId)) continue
      const memberId = positiveId(member?.id)
      if (memberId === undefined || seen.has(memberId)) continue
      seen.add(memberId)
      ids.push(memberId)
    }
    return ids
  }

  /* ────────────── 模型树多选过滤：编组 / 定义 → 节点构件交集 ────────────── */

  /** 规范化一组编组过滤 id：正整数、去重、保留用户点选顺序。 */
  function normalizeGroupFilterList(source) {
    const list = []
    for (const raw of Array.isArray(source) ? source : []) {
      const id = positiveId(raw)
      if (id === undefined || list.includes(id)) continue
      list.push(id)
    }
    return list
  }

  /** 规范化一组定义过滤：`{ kind: 'section'|'material', id }`，按 kind + id 去重。 */
  function normalizeDefinitionFilterList(source) {
    const list = []
    for (const raw of Array.isArray(source) ? source : []) {
      if (raw === null || typeof raw !== 'object') continue
      const kind = raw.kind
      if (kind !== 'section' && kind !== 'material') continue
      const id = definitionIdOf(raw.id)
      if (id === undefined) continue
      if (list.some((entry) => entry.kind === kind && String(entry.id) === String(id))) continue
      list.push({ kind, id })
    }
    return list
  }

  function normalizedGroupFilters() {
    return normalizeGroupFilterList(state.groupFilters)
  }

  function normalizedDefinitionFilters() {
    return normalizeDefinitionFilterList(state.definitionFilters)
  }

  /** 定义是否仍在当前文档；截面包含 cableSections（与构件 kind 的截面族一致）。 */
  function definitionExists(kind, id) {
    const wanted = definitionIdOf(id)
    if (wanted === undefined) return false
    const document = state.document
    const definitions =
      kind === 'section'
        ? [
            ...(Array.isArray(document?.frameSections) ? document.frameSections : []),
            ...(Array.isArray(document?.surfaceSections) ? document.surfaceSections : []),
            ...(Array.isArray(document?.solidSections) ? document.solidSections : []),
            ...(Array.isArray(document?.cableSections) ? document.cableSections : []),
          ]
        : document?.materials
    return (
      Array.isArray(definitions) &&
      definitions.some((definition) => definitionIdOf(definition?.id) === wanted)
    )
  }

  /**
   * 把完整过滤数组写进 state，并同步旧单选字段。
   *
   * 旧 `groupFilter` / `definitionFilter` 只在“恰好一个条件”时非空：老消费者
   * 仍能读懂单选；多选时由 `groupFilters` / `definitionFilters` 表达，避免它们
   * 把多选误读成某一个单选过滤。
   */
  function syncLegacyTreeFilters() {
    const groups = normalizedGroupFilters()
    const definitions = normalizedDefinitionFilters()
    state.groupFilters = groups
    state.definitionFilters = definitions
    const total = groups.length + definitions.length
    state.groupFilter = total === 1 && groups.length === 1 ? { id: groups[0] } : null
    state.definitionFilter = total === 1 && definitions.length === 1 ? definitions[0] : null
  }

  /** 清空模型树的所有过滤条件（不触碰选择集；调用方决定是否清选择）。 */
  function clearTreeFilterState() {
    state.groupFilters = []
    state.definitionFilters = []
    state.groupFilter = null
    state.definitionFilter = null
  }

  /** 一个编组条件能提供的成员 / 节点 / 连接（可见性过滤与其他选择入口同口径）。 */
  function groupCriteriaSnapshot(id) {
    return {
      members: visibleMembers(groupMembers(id)),
      nodes: visibleNodes(groupJointIds(id)),
      links: groupLinks(id),
    }
  }

  /** 截面 / 材料条件只约束构件；它们没有独立的节点 / 连接成员。 */
  function definitionCriteriaSnapshot(filter) {
    return {
      members: visibleMembers(definitionMembers(filter.kind, filter.id)),
      nodes: [],
      links: [],
    }
  }

  /** 保持第一项顺序的 id 交集（各项已去重）。 */
  function intersectIds(lists) {
    if (!Array.isArray(lists) || lists.length === 0) return []
    const rest = lists.slice(1).map((list) => new Set(list))
    return lists[0].filter((id) => rest.every((set) => set.has(id)))
  }

  /**
   * 应用模型树所选条件（编组 + 定义），并写出最终选择集。
   *
   *  - 单个编组：选中编组成员 + 节点成员（旧的 groupFilter 仍同步），主选中
   *    仍是编组；连接走组高亮。
   *  - 单个定义：只选引用它的构件（与原 `selectDefinition` 一致）。
   *  - 多个条件：成员 = 所有条件成员集合的交集；节点 / 连接 = 编组条件的
   *    交集（截面 / 材料没有节点 / 连接成员，不把编组节点误清掉）；主选中取
   *    交集中最后一个成员，否则最后一个节点。
   *
   * @returns {{ ok: true, count: number }} count = 选中成员 + 节点数
   */
  function applyTreeFilters(groups, definitions) {
    const groupIds = normalizeGroupFilterList(groups).filter(
      (id) => explicitGroupById(id) !== undefined,
    )
    const definitionList = normalizeDefinitionFilterList(definitions).filter((filter) =>
      definitionExists(filter.kind, filter.id),
    )
    state.groupFilters = groupIds
    state.definitionFilters = definitionList
    syncLegacyTreeFilters()
    const total = groupIds.length + definitionList.length
    if (total === 0) {
      clearTreeFilterState()
      state.selection = null
      state.selectionSet = { members: [], nodes: [] }
      emit()
      requestViewportSelection({ members: [], nodes: [] })
      requestGroupHighlight(null)
      return { ok: true, count: 0 }
    }

    const groupSnapshots = groupIds.map(groupCriteriaSnapshot)
    if (total === 1 && groupIds.length === 1) {
      const snapshot = groupSnapshots[0]
      state.selection = { kind: 'group', id: groupIds[0] }
      state.selectionSet = { members: snapshot.members, nodes: snapshot.nodes }
      emit()
      if (snapshot.members.length > 0 || snapshot.nodes.length > 0) {
        requestViewportSelection({
          kind: snapshot.members.length > 0 ? 'member' : 'node',
          id: snapshot.members.length > 0 ? snapshot.members.at(-1) : snapshot.nodes.at(-1),
          ...(snapshot.members.length > 0 ? { members: snapshot.members } : {}),
          ...(snapshot.nodes.length > 0 ? { nodes: snapshot.nodes } : {}),
        })
      }
      requestGroupHighlight({
        members: snapshot.members,
        links: snapshot.links,
        jointIds: snapshot.nodes,
      })
      return { ok: true, count: snapshot.members.length + snapshot.nodes.length }
    }

    if (total === 1) {
      const snapshot = definitionCriteriaSnapshot(definitionList[0])
      const primary = snapshot.members.at(-1)
      state.selection = primary === undefined ? null : { kind: 'member', id: primary }
      state.selectionSet = { members: snapshot.members, nodes: [] }
      emit()
      if (primary !== undefined) {
        requestViewportSelection({
          kind: 'member',
          id: primary,
          members: snapshot.members,
        })
      }
      requestGroupHighlight(null)
      return { ok: true, count: snapshot.members.length }
    }

    const definitionSnapshots = definitionList.map(definitionCriteriaSnapshot)
    const members = intersectIds([...groupSnapshots, ...definitionSnapshots].map((entry) => entry.members))
    const nodes =
      groupSnapshots.length === 0 ? [] : intersectIds(groupSnapshots.map((entry) => entry.nodes))
    const links =
      groupSnapshots.length === 0 ? [] : intersectIds(groupSnapshots.map((entry) => entry.links))
    const primaryMember = members.at(-1)
    const primaryNode = nodes.at(-1)
    state.selection =
      primaryMember !== undefined
        ? { kind: 'member', id: primaryMember }
        : primaryNode !== undefined
          ? { kind: 'node', id: primaryNode }
          : null
    state.selectionSet = { members, nodes }
    if (members.length === 0 && nodes.length === 0) {
      api?.notify?.(t('workbench.tree.selection-intersection-empty'), 'info')
    }
    emit()
    requestViewportSelection({
      ...(state.selection === null
        ? {}
        : { kind: state.selection.kind, id: state.selection.id }),
      // 空交集也要发空集合，让画布明确清掉旧选择；非空时只在对应类型非空
      // 才带字段，保持与旧 `selectDefinition` 载荷形状一致（nodes 省略 = 清空）。
      ...(members.length > 0 ? { members } : {}),
      ...(nodes.length > 0 ? { nodes } : {}),
      ...(members.length === 0 && nodes.length === 0 ? { members: [], nodes: [] } : {}),
    })
    if (groupSnapshots.length > 0) {
      requestGroupHighlight({ members, links, jointIds: nodes })
    } else {
      requestGroupHighlight(null)
    }
    return { ok: true, count: members.length + nodes.length }
  }

  /** 定义被删除/换文档后清掉指向它的过滤态（与 `reconcileCurrentStage` 同理）。 */
  function reconcileDefinitionFilter() {
    const definitions = normalizedDefinitionFilters()
    state.definitionFilters = definitions.filter((filter) =>
      definitionExists(filter.kind, filter.id),
    )
    // 同步旧单选字段，并保证定义被删 / 换文档后不会留下幽灵过滤。
    syncLegacyTreeFilters()
  }

  /** 只收非负有限计数；键必须是字符串 id（服务端 JSON 的键只能是字符串）。 */
  function normalizeUsageTable(value) {
    const table = {}
    if (value === null || typeof value !== 'object') return table
    for (const [key, raw] of Object.entries(value)) {
      if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) continue
      table[key] = Math.trunc(raw)
    }
    return table
  }

  /** 把 `source.definitions()` 的返回值写成 usage 快照；形状不认识时不写。 */
  function applyUsageSnapshot(result) {
    // HTTP 桥返回 `{ ok, definitions }`；手工夹具可能直接给 snapshot。
    const snapshot = result?.definitions ?? result
    const usage = snapshot?.usage
    if (usage === null || typeof usage !== 'object') return false
    state.definitionsUsage = {
      materials: normalizeUsageTable(usage.materials),
      frameSections: normalizeUsageTable(usage.frameSections),
      surfaceSections: normalizeUsageTable(usage.surfaceSections),
      solidSections: normalizeUsageTable(usage.solidSections),
      cableSections: normalizeUsageTable(usage.cableSections),
    }
    return true
  }

  /**
   * 拉一次定义使用计数（异步）。
   *
   * 为什么串行 + 脏标记：文档事件会连续触发 `refresh()`，并发多个请求只会
   * 让后到的旧响应覆盖新响应。一次只飞一个；期间的请求合并成"结束后再来
   * 一次"。失败保留旧快照（`undefined` 表示还没读到，模型树按"未被引用"画）。
   *
   * @returns {Promise<boolean>} 是否拿到了可用的 usage
   */
  function scheduleDefinitionUsage() {
    const current = source
    if (current === null || typeof current.definitions !== 'function') {
      return Promise.resolve(false)
    }
    if (usageRequest !== null) {
      usageDirty = true
      return usageRequest
    }
    usageDirty = false
    usageRequest = (async () => {
      let applied = false
      try {
        const result = await current.definitions()
        // 请求飞行期间换了数据源：这份快照属于旧源，丢弃。
        if (source === current) {
          if (result?.ok !== false) applied = applyUsageSnapshot(result)
        }
      } catch (error) {
        // 读不到 usage 不影响树/表：组仍列定义，副标题先按"未被引用"。
        console.warn('[bio-workbench-client] 读取定义使用计数失败', error)
      }
      usageRequest = null
      emit()
      if (usageDirty) {
        usageDirty = false
        return scheduleDefinitionUsage()
      }
      return applied
    })()
    return usageRequest
  }

  /**
   * 点一条定义行（材料/截面）→ 选中引用它的全部构件 + 构件表过滤。
   *
   * 0 引用时**什么都不改**（不清空当前选择、不改过滤），只给一条提示：
   * "点了一下没反应"会被读成坏了，而清空选择会丢掉用户正在看的东西。
   *
   * @param {'section'|'material'} kind
   * @param {number} id
   * @returns {{ ok: boolean, count: number }}
   */
  function selectDefinition(kind, id, options = {}) {
    if (kind !== 'section' && kind !== 'material') return { ok: false, count: 0 }
    const wanted = definitionIdOf(id)
    if (wanted === undefined) return { ok: false, count: 0 }
    const toggle = options?.toggle === true
    const definitions = normalizedDefinitionFilters()
    const existing = definitions.findIndex(
      (entry) => entry.kind === kind && String(entry.id) === String(wanted),
    )
    // Ctrl/⌘ 取消已选定义：即使它此刻引用数为 0 也允许移除。
    if (toggle && existing >= 0) {
      definitions.splice(existing, 1)
      return applyTreeFilters(normalizedGroupFilters(), definitions)
    }
    const members = visibleMembers(definitionMembers(kind, wanted))
    if (members.length === 0) {
      api?.notify?.(
        t(
          kind === 'section'
            ? 'workbench.tree.unused-section-notice'
            : 'workbench.tree.unused-material-notice',
        ),
        'info',
      )
      return { ok: false, count: 0 }
    }
    if (toggle) {
      definitions.push({ kind, id: wanted })
      return applyTreeFilters(normalizedGroupFilters(), definitions)
    }
    return applyTreeFilters([], [{ kind, id: wanted }])
  }

  /** 清除"按定义过滤"；选择集合保留（画布仍高亮那 N 根）。 */
  function clearDefinitionFilter() {
    if (normalizedDefinitionFilters().length === 0) return false
    state.definitionFilters = []
    syncLegacyTreeFilters()
    emit()
    return true
  }

  /* ─────────────── 通用编组（显式选择集）与过滤 ─────────────── */

  /** 按 id 找通用编组（`membership: 'explicit'`）；resolved / 不存在返回 undefined。 */
  function explicitGroupById(id) {
    const wanted = positiveId(id)
    if (wanted === undefined) return undefined
    const groups = Array.isArray(state.document?.groups) ? state.document.groups : []
    const group = groups.find((candidate) => positiveId(candidate?.id) === wanted)
    return group?.membership === 'explicit' ? group : undefined
  }

  /**
   * 某个通用编组的成员 id（按文档顺序、去重）。
   *
   * 成员关系只有一份真相：`DocumentMember.groupIds`。组不存在 / 不是显式编组
   * 时返回空数组（不抛异常：跨版本文档里可能是特化分组）。
   */
  function groupMembers(id) {
    const wanted = positiveId(id)
    if (wanted === undefined || explicitGroupById(wanted) === undefined) return []
    // v7 的 Link 也在 members 里，但它是"连接成员"，由 groupLinks 单独计数。
    // 成员索引按文档身份缓存（见 groupMembershipIndex），返回副本：调用方可以
    // 排序 / 截断，不会污染缓存。
    const entry = groupMembershipIndex(state.document).get(wanted)
    return entry === undefined ? [] : [...entry.members]
  }

  /**
   * 某个通用编组的**连接**成员（按文档顺序、去重）。
   *
   * 与 `groupMembers` 同构：成员关系只存连接一侧（`DocumentLink.groupIds`），
   * 组不存在 / 不是显式编组时返回空数组（不抛异常）。
   */
  function groupLinks(id) {
    const wanted = positiveId(id)
    if (wanted === undefined || explicitGroupById(wanted) === undefined) return []
    // v7 把 Link 并入 `members`（`kind: 'link'`），成员关系仍存在对象侧 `groupIds`。
    const entry = groupMembershipIndex(state.document).get(wanted)
    return entry === undefined ? [] : [...entry.links]
  }

  /**
   * 某个通用编组的**节点成员**（v7 就是 `group.jointIds`）。
   *
   * 高亮事件跨包传 joint id，视口自己从 `document.joints` 取坐标：
   * 同坐标两个身份（splitJoint 之后）不会被高亮到错误的对象上。引用不存在
   * 的 joint 直接跳过（校验器报 `group-joint-missing`），界面不因一条坏数据
   * 整组不显示。
   */
  function groupJointIds(id) {
    const wanted = positiveId(id)
    if (wanted === undefined) return []
    const group = explicitGroupById(wanted)
    if (group === undefined) return []
    const ids = []
    for (const raw of Array.isArray(group.jointIds) ? group.jointIds : []) {
      const joint = positiveId(raw)
      if (joint === undefined || ids.includes(joint)) continue
      ids.push(joint)
    }
    return ids
  }

  /** 分类计数（树行 / 属性面板的"成员总数 = 构件 + 连接 + 节点"同一口径）。 */
  function groupReferenceCounts(id) {
    const members = groupMembers(id)
    const links = groupLinks(id)
    // 计数读 `group.jointIds`（文档里的真实成员关系），与高亮通道同一来源。
    const group = explicitGroupById(id)
    const nodes = group === undefined ? [] : Array.isArray(group.jointIds) ? group.jointIds : []
    return { members: members.length, links: links.length, nodes: nodes.length }
  }

  /** 编组被删除 / 换文档后清掉指向它的过滤态。 */
  function reconcileGroupFilter() {
    state.groupFilters = normalizedGroupFilters().filter(
      (id) => explicitGroupById(id) !== undefined,
    )
    syncLegacyTreeFilters()
  }

  /**
   * 点模型树的编组行 → 选中该编组 + 它的成员与节点成员。
   *
   * 与 `selectDefinition` 同一模式（0 成员不报错，空编组也要能选中看属性）：
   *  - `selection.kind = 'group'` 让属性面板显示组信息（名称/成员数/类型分布）；
   *  - `selectionSet.members` / `selectionSet.nodes` 让画布高亮全部构件与节点
   *    成员——后续隐藏 / 批量操作读的是这份集合，而不是逐根点选；
   *  - `groupFilter`（多选时为 `groupFilters`）让底栏只显示这组成员。
   *
   * Ctrl/⌘ 点击时切换过滤集合：多条件的选择集取相关节点 / 构件的交集。
   * 空编组不派发视口选择事件：那会把画布已有选中误清掉。
   *
   * @param {number} id
   * @param {{ toggle?: boolean }} [options]
   * @returns {{ ok: boolean, count: number }}
   */
  function selectGroup(id, options = {}) {
    const group = explicitGroupById(id)
    if (group === undefined) {
      api?.notify?.(t('workbench.tree.group-missing-notice'), 'info')
      return { ok: false, count: 0 }
    }
    const wanted = positiveId(group.id)
    if (wanted === undefined) return { ok: false, count: 0 }
    if (options?.toggle === true) {
      const groups = normalizedGroupFilters()
      const at = groups.indexOf(wanted)
      if (at >= 0) groups.splice(at, 1)
      else groups.push(wanted)
      return applyTreeFilters(groups, normalizedDefinitionFilters())
    }
    return applyTreeFilters([wanted], [])
  }

  /** 清除"按编组过滤"；选择集合保留（画布仍高亮那 N 根）。 */
  function clearGroupFilter() {
    if (normalizedGroupFilters().length === 0) return false
    state.groupFilters = []
    syncLegacyTreeFilters()
    emit()
    return true
  }

  /** 测试/宿主直接写 usage 快照；`null` 回到"尚未到达"。 */
  function setDefinitionsUsage(usage) {
    if (usage === null || usage === undefined) {
      state.definitionsUsage = undefined
    } else if (typeof usage === 'object') {
      state.definitionsUsage = {
        materials: normalizeUsageTable(usage.materials),
        frameSections: normalizeUsageTable(usage.frameSections),
        surfaceSections: normalizeUsageTable(usage.surfaceSections),
        solidSections: normalizeUsageTable(usage.solidSections),
        cableSections: normalizeUsageTable(usage.cableSections),
      }
    }
    emit()
  }

  /**
   * 选中一条工况（工况树点击 / 「运行选中工况」用）。
   *
   * 只改界面状态：不打开对话框、不求解、不发事件。畸形值（非字符串 / 空串）
   * 不写坏状态；`null` 显式清除选中。
   */
  function selectCase(name) {
    if (name === null || name === undefined) {
      if (state.caseSelection === null) return
      state.caseSelection = null
      emit()
      return
    }
    if (typeof name !== 'string' || name === '') return
    if (state.caseSelection === name) return
    state.caseSelection = name
    emit()
  }

  /**
   * 记录结果页下拉当前选中的工况 / 组合名（`struct.result.case`）。
   *
   * 只改界面状态：不求解、不改文档、不广播。`null` 显式清除选中；非字符串 /
   * 空串不写坏状态（脚本传入过期名字时不应把面板切到不存在的工况）。
   */
  function setResultCase(name) {
    if (name === null || name === undefined) {
      if (state.resultCase === null) return
      state.resultCase = null
      emit()
      return
    }
    if (typeof name !== 'string' || name === '') return
    if (state.resultCase === name) return
    state.resultCase = name
    emit()
  }

  /**
   * 按需取一条组合结果（不重新求解、不重读整份快照）。
   *
   * 数据源把结果合并进本地快照后，这里 refresh 一次让结果面板/表格看到它；
   * 视口插件另由 `bio:struct-combination-result` 窗口事件接收同一份结果。
   */
  async function loadCombinationResult(name) {
    if (typeof name !== 'string' || name === '') {
      throw new Error('按需计算组合需要非空组合名。')
    }
    if (source === null) {
      throw new Error('尚未连接结构数据源，无法按需计算组合。')
    }
    if (typeof source.combinationResult !== 'function') {
      throw new Error('当前宿主不支持按需计算组合（缺 combinationResult）。')
    }
    const result = await source.combinationResult(name)
    refresh()
    return result
  }

  /**
   * 选中一条荷载（界面状态）。
   *
   * 畸形输入**不写坏状态**：`loadIndex` 必须是自然数（`-1` 会让删除命令删掉
   * 最后一条），`patternId` 必须是有限数字；不认识的值直接忽略，调用方
   * （右栏/表格）继续用旧选中，不会出现"高亮在这一行、删除删的是另一行"。
   */
  function selectLoad(selection) {
    if (selection === null || selection === undefined) {
      state.loadSelection = null
      emit()
      return
    }
    const patternId = normalizeStageId(selection.patternId ?? selection.id)
    const loadIndex = normalizeStageId(selection.loadIndex)
    if (patternId === null || loadIndex === null) return
    if (!Number.isInteger(loadIndex) || loadIndex < 0) return
    state.loadSelection = { kind: 'load', patternId, loadIndex }
    emit()
  }

  /**
   * 切换"当前施工阶段"视图。
   *
   * 只改视图状态：不打开文档、不求解、不发事件。`null` / 非有限数字回到一次成型。
   * 传入文档里不存在的阶段 id 时**保留它**（界面会如实显示"该阶段不在当前文档中"），
   * 而不是悄悄吞掉——默默回到"全部构件"会让人以为阶段筛选生效了。
   */
  function setCurrentStage(stageId) {
    const next = normalizeStageId(stageId)
    if (state.currentStageId === next) return
    state.currentStageId = next
    // 当前阶段变了：即使文档没换也要重算幽灵集合（force 跳过身份键）。
    publishStageInactive(true)
    emit()
  }

  /**
   * 记录 / 清除上一次求解请求的错误原文（客户端命令层调用）。
   *
   * 传空串 / null / 非字符串 → 清除。**不改写消息**：服务端说"时程工况使用
   * method='modal'……"就原样存下来，让结果面板能持续显示它。
   */
  function setSolveError(message) {
    const next = typeof message === 'string' && message.length > 0 ? message : null
    if (state.solveError === next) return
    state.solveError = next
    if (next === null) {
      // 成功求解清掉错误时，状态已由 completeSolve 写成 done；只有停在 failed
      // 的旧状态（例如命令层没走 completeSolve）才回 idle，不覆盖 done/stale。
      if (state.analysisStatus.phase === 'failed') {
        writeAnalysisStatus({ ...emptyAnalysisStatus(), updatedAt: Date.now() })
      }
    } else if (
      state.analysisStatus.phase !== 'failed' ||
      state.analysisStatus.message !== next
    ) {
      // 命令层会先调 failSolve（带耗时）；这里兜底直接写 solveError 的调用方，
      // 原文不改写。两者写同一份状态，重复调用不会重复通知。
      writeAnalysisStatus({
        ...state.analysisStatus,
        phase: 'failed',
        message: next,
        updatedAt: Date.now(),
      })
    }
    emit()
  }

  /** 换文档后当前阶段若已不存在就回到一次成型（避免空筛选）。 */
  function reconcileCurrentStage() {
    if (state.currentStageId === null) return
    const stages = readStages(state.document)
    if (!stages.some((stage) => stage.id === state.currentStageId)) {
      state.currentStageId = null
    }
  }

  /**
   * 把"当前阶段下未激活的构件"广播给视口（施工阶段幽灵）。
   *
   * 文档身份用 `guid + nextId + 阶段数` 做键：换文档一定变；改阶段定义时
   * `nextId` 可能不变，但阶段数/当前阶段会变——真正需要重算的是这三者。
   * 没有 window（Node 测试 / 服务端渲染）时静默跳过：状态已在 store 里，
   * 只是没有视口可通知。
   *
   * @param {boolean} force 强制重算（阶段 id 变化后调用；键可能相同）
   */
  function publishStageInactive(force = false) {
    const document = state.document
    const stageId = state.currentStageId
    const stageCount = readStages(document).length
    const documentKey =
      document === null || document === undefined
        ? 'none'
        : `${String(document.guid ?? '?')}/${String(document.nextId ?? '?')}/${String(stageCount)}`
    const key = `${stageId === null ? 'all' : String(stageId)}|${documentKey}`
    if (!force && key === lastStageInactiveKey) return
    lastStageInactiveKey = key

    if (
      typeof window !== 'object' ||
      window === null ||
      typeof window.dispatchEvent !== 'function'
    ) {
      return
    }
    const ids = stageId === null ? [] : inactiveMemberIds(document, stageId)
    try {
      const event =
        typeof CustomEvent === 'function'
          ? new CustomEvent(STAGE_INACTIVE_EVENT, {
              detail: { stageId, inactiveMemberIds: ids },
            })
          : new Event(STAGE_INACTIVE_EVENT)
      if (typeof CustomEvent !== 'function') {
        // 老环境没有 CustomEvent：detail 挂不上，监听方会按"清除幽灵"处理。
        event.detail = { stageId, inactiveMemberIds: ids }
      }
      window.dispatchEvent(event)
    } catch (error) {
      console.warn('[bio-workbench-client] 广播施工阶段构件集合失败', error)
    }
  }

  /**
   * 派发锁状态变化（工作台 → 视口）。
   *
   * 没有 window / 没有 CustomEvent 时静默跳过：状态已经写进 store，只是没有
   * 视口可通知。派发失败不抛——锁定本身已经生效。
   *
   * @param {boolean} locked
   * @returns {boolean} 是否真的派发
   */
  function dispatchLockChanged(locked) {
    if (
      targetWindow === null ||
      targetWindow === undefined ||
      typeof targetWindow.dispatchEvent !== 'function'
    ) {
      return false
    }
    try {
      const detail = { locked }
      const event =
        typeof CustomEvent === 'function'
          ? new CustomEvent(LOCK_CHANGED_EVENT, { detail })
          : new Event(LOCK_CHANGED_EVENT)
      if (typeof CustomEvent !== 'function') event.detail = detail
      targetWindow.dispatchEvent(event)
      return true
    } catch (error) {
      console.warn('[bio-workbench-client] 广播模型锁状态失败', error)
      return false
    }
  }

  /**
   * 切换模型锁。**只有布尔值**会被接受；同值重复调用不派发、不通知
   * （幂等：功能区可能因重注册而重复触发）。
   *
   * @param {unknown} value
   * @returns {boolean} 状态是否真的变了
   */
  function setLocked(value) {
    if (typeof value !== 'boolean') return false
    if (state.locked === value) return false
    state.locked = value
    dispatchLockChanged(value)
    emit()
    return true
  }

  /**
   * 文档被整份替换（打开 / 导入 / 新建 / 生成 / 撤销）→ 校准锁。
   *
   * 锁属于**旧模型**：服务端在成功打开/替换文档的同一个 observer 里释放锁
   * （`releaseLockAfterDocumentReplaced`），客户端通常已经通过快照/SSE 看到
   * false。这里先按快照静默校准；宿主若没有服务端锁字段（旧桥 / 夹具源），
   * 退回本地解锁，保持 P73 的界面语义。
   *
   * 解锁必须说出来——静默解锁同样让人困惑。只有"这次事件真的把锁从有变无"
   * 才提示；快照已先一步同步时不重复提示。
   */
  function handleDocumentReplaced() {
    if (state.locked !== true) return false
    const serverHasLock = source !== null && typeof source.locked === 'boolean'
    if (serverHasLock) {
      if (!syncLockFromSource()) return false
    } else {
      setLocked(false)
    }
    try {
      // 换文档后的自动解锁同样是信息回执：顶部 toast（没有下一步）。
      announceInfo(api, t('workbench.lock.auto-unlocked'), targetWindow)
    } catch {
      // 提示通道不可用：解锁本身已经生效。
    }
    return true
  }

  // 两条事件都表示"换了一份模型"：宿主打开/生成/撤销广播 replaced，文件页
  // 打开/导入/另存为广播 opened。刷新页面不会触发，锁也就此留在旧页面。
  for (const eventName of [DOCUMENT_REPLACED_EVENT, DOCUMENT_OPENED_EVENT]) {
    targetWindow?.addEventListener?.(eventName, handleDocumentReplaced)
  }

  // P339：视口隐藏集合 / 整类显示模式变化时同步镜像，并裁剪已选中的隐藏对象。
  targetWindow?.addEventListener?.('bio:struct-visibility-changed', (event) => {
    applyViewportVisibility(event?.detail)
  })

  /** 记一条事件到消息表（只保留最近 `MAX_EVENTS` 条）。 */
  function recordEvent(event, extra = {}) {
    state.events = [
      ...state.events.slice(-(MAX_EVENTS - 1)),
      { event, at: Date.now(), ...extra },
    ]
  }

  /** 由宿主提供特化插件的 `GroupKindSpec.resolve()` 结果（可选，保留兼容）。 */
  function setGroupMembersResolver(resolver) {
    groupMembersResolver = typeof resolver === 'function' ? resolver : null
    emit()
  }

  /**
   * 投递一条结构事件。
   *
   * 有数据源时**重新读源**（事件只是"变了"的通知，载荷不带完整文档）；
   * 没有数据源时用载荷与本地状态推进，供手工夹具与测试使用。
   */
  function applyEvent(event, payload) {
    if (event === STRUCT_EVENTS.documentChanged) {
      state.lastEvent = event
      state.invalidated = Array.isArray(payload?.invalidated) ? [...payload.invalidated] : []
      // 文档已变：上一条求解错误对应的是旧输入，留着会让人以为新模型也坏了。
      state.solveError = null
      recordEvent(event, { invalidatedCount: state.invalidated.length })
      // 事件载荷里的分析禁令同样 fail-closed：缺字段 / null / 非 false → true。
      // 有数据源时下面的 refresh() 会用快照覆盖它（快照才是刷新页面后的真相，
      // 也避免"事件与快照不同源"时信错一边）；没有源时这是唯一信息。
      // 不要在这里数 `payload.issues` 的 error——那是展示口径，与打开判定不同源。
      state.analysisBlocked = payload?.analysisBlocked === false ? false : true
      // 先记住"编辑前有没有结果"：服务端可能在编辑后直接让 run 失效，refresh()
      // 之后就读不到了，但用户视角仍应是"结果已过期"而不是"尚未求解"。
      const hadResult = state.run !== undefined && state.run !== null
      if (source !== null) {
        refresh()
      }
      // 文档变了：已有结果一律立即切到 stale（不依赖数据源是否已把 stale
      // 翻成 true——事件到达时用户眼前的模型已经变了）。没有结果时，上一条
      // 失败原文对应的是旧输入，也一起回到 idle；**不覆盖求解中**的状态，
      // 让当前请求给出自己的结论。
      const hasResult = state.run !== undefined && state.run !== null
      //
      // 例外：首屏读取/切换工作区后，桥接层会补发一条 `invalidated: []` 的
      // document-changed 来通知面板重画（见 struct-workbench-bridge.js 的
      // ensureStarted / reload）。这不是一次文档编辑：刷新后的快照若已经
      // 带着当前文档的有效结果，不能凭旧状态或新读到的结果把 stale 强行置真，
      // 否则「结果」页签会被永久禁用。只有确实报告了失效项，或无数据源时
      // 才沿用原来的事件级兜底。
      const hasInvalidated = state.invalidated.length > 0
      if ((hasInvalidated || source === null) && (hadResult || hasResult)) {
        state.stale = true
        state.checks = undefined
        state.checksError = null
        markStaleInternal(undefined, { force: true })
      } else if (state.analysisStatus.phase === 'failed') {
        writeAnalysisStatus({ ...emptyAnalysisStatus(), updatedAt: Date.now() })
      }
      emit()
      return
    }

    if (event === STRUCT_EVENTS.resultChanged) {
      state.lastEvent = event
      recordEvent(event)
      if (payload?.run !== undefined) {
        state.run = payload.run
        state.stale = false
        // 新结果与旧判据不再对应；有源时下面会重跑验算。
        state.checks = undefined
        state.checksError = null
      }
      if (source !== null) refresh()
      // 成功求解才会发这条事件 → 有可用结果就自动锁定（幂等）。
      if (state.locked !== true && state.stale !== true && hasResultEntries(state.run)) {
        lockAfterSolve()
      }
      // 结果事件就是"有一次求解成功"的权威信号（可能是另一个客户端触发的）。
      // 胶囊从 solving/failed/idle 都收口到 done；stale 的结果不算（没有新结果）。
      if (
        state.run !== undefined &&
        state.run !== null &&
        state.stale !== true &&
        state.analysisStatus.phase !== 'solving'
      ) {
        const counts = issueCounts()
        const totals = caseTotals()
        writeAnalysisStatus({
          ...state.analysisStatus,
          phase: 'done',
          elapsedMs:
            typeof state.run.elapsedMs === 'number' ? state.run.elapsedMs : null,
          totalCases: totals.totalCases,
          completedCases: totals.completedCases,
          ...counts,
          message: null,
          updatedAt: Date.now(),
        })
      }
      emit()
      return
    }

    if (event === STRUCT_EVENTS.lockChanged) {
      state.lastEvent = event
      const locked = payload?.locked
      // 畸形载荷不改状态：跨包/网络边界不信任输入，等下一次快照校准。
      // 这里**不** refresh 快照（桥已经重读过；即使没有，锁也不需要整份快照）。
      if (typeof locked !== 'boolean') return
      recordEvent(event, { locked })
      // setLocked 只在值真的变化时派发 `bio:struct-lock-changed` 并 emit；
      // 这次变化来自服务端（AI / 脚本），界面与视口按同一套路径更新。
      setLocked(locked)
      return
    }

    // 不认识的平台事件一律忽略：客户端插件只订阅结构领域的三条。
  }

  return {
    get state() {
      return state
    },
    /**
     * 决策字段的直读出口（`state.analysisBlocked` 的同值快捷方式）。
     *
     * 页面据此禁用"求解 / 验算"，**不要**用 `state.documentIssues` 里的 error
     * 自己数：展示口径与打开判定可能不同，两套判断迟早分叉。
     */
    get analysisBlocked() {
      return state.analysisBlocked
    },
    /**
     * 是否正在求解（`analysisStatus.phase === 'solving'` 的直读出口）。
     *
     * 给写入口的守卫用（`canEditModel` / 命令层）：服务端求解期间会拒绝
     * `edit()`，客户端在同一时刻也不该发出写请求。**不是**持久锁：求解结束
     * 由 `completeSolve` / `failSolve` 写回，页面刷新后由快照重新校准。
     */
    get solving() {
      return state.analysisStatus?.phase === 'solving'
    },
    get groupMembersResolver() {
      return groupMembersResolver
    },
    /**
     * 当前数据源（面板里的编辑按钮要调 `saveLoad` / `reload`）。
     *
     * 只读出口：数据源的连接/断开仍由 `connect()` / `disconnect()` 管理，
     * 调用方拿到它只应调用方法，不应改它的属性。
     */
    get source() {
      return source
    },
    /**
     * 宿主 facade 的只读引用。
     *
     * 面板本身只拿到 store 快照（`render(view)`），但"编辑 / 删除"按钮需要
     * `openDialog` 与 `notify`。与其让每个面板各自猜一个全局变量，不如在
     * `apply(api)` 时显式注入；没有注入时面板降级为"只读 + 说明原因"。
     */
    get api() {
      return api
    },
    setApi(next) {
      api = next ?? null
      emit()
    },
    subscribe,
    /**
     * 强制重画（不重读数据源）。
     *
     * 用途只有一个：界面语言切换。面板文案在渲染时读 `t()`，但面板不订阅
     * locale；这里发一次通知让所有面板用新语言重画，避免"功能区已英文、
     * 模型树/属性面板还是中文"的半截状态。
     */
    repaint() {
      emit()
    },
    connect,
    disconnect,
    refresh,
    setDocument,
    setResult,
    setChecks,
    setSolveError,
    /** 求解状态机（底栏/功能区胶囊与后续模态共用这一份状态）。 */
    beginSolve,
    completeSolve,
    failSolve,
    cancelSolve,
    markAnalysisStale,
    resetAnalysisStatus,
    select,
    setViewportSelection,
    /** 视口可见性广播的接收器（窗口事件或宿主直接调用）。 */
    applyViewportVisibility,
    /** 点截面/材料定义行：选中引用它的构件 + 设置构件表过滤（见 selectDefinition）。 */
    selectDefinition,
    clearDefinitionFilter,
    /** 点编组行：选中编组 + 选中成员 + 构件表过滤（见 selectGroup）。 */
    selectGroup,
    clearGroupFilter,
    /** 某个通用编组的成员 id（属性面板/模型树计数共用同一口径）。 */
    groupMembers,
    groupLinks,
    groupJointIds,
    groupReferenceCounts,
    /** 异步重取定义使用计数；返回是否拿到可用快照（测试与宿主可 await）。 */
    refreshDefinitionUsage: scheduleDefinitionUsage,
    setDefinitionsUsage,
    selectLoad,
    selectCase,
    setResultCase,
    loadCombinationResult,
    setCurrentStage,
    /**
     * 同步模型锁到服务端（手动按钮 / 自动锁 / 宿主命令的唯一入口）。
     *
     * 成功后才改 `state.locked`；失败返回 `{ok:false,error}` 且本地不变。
     * 见 {@link requestLock} 的完整契约。
     */
    requestLock,
    /** 从数据源快照静默校准锁（`refresh()` 内部调用；返回是否真的变了）。 */
    syncLockFromSource,
    /** 切换模型锁的**纯本地**写入口；只在服务端回执/快照/SSE 之后使用。 */
    setLocked,
    /**
     * 求解成功后的自动锁（幂等）。
     *
     * 逐阶段求解**没有** `struct/result-changed`（阶段结果是另一个缓存槽，事件
     * 载荷类型不同，见 workbench 的 `runStaged` 注释），所以那条路径由分析命令
     * 在成功后显式调这里；一次性求解走 `applyEvent(result-changed)` 自动完成。
     */
    lockAfterSolve,
    setGroupMembersResolver,
    applyEvent,
  }
}

/**
 * 客户端插件默认使用的那一份。
 *
 * 面板描述符默认绑定它；测试用 `createWorkbenchStore()` 各建一份，
 * 避免用例之间通过单例串味。
 */
export const store = createWorkbenchStore()
