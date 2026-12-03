/**
 * 荷载 / 荷载样式的**编辑端点**：与 HTTP 无关的纯函数。
 *
 * 界面此前只能**看**荷载（样式 → 工况 → 组合），造荷载的唯一途径是轴网生成时
 * 勾"楼板 + 恒载"；给已有模型补一条风荷载必须重跑生成器。本文件把那份能力做成
 * 三个可测试的函数，HTTP 层只负责解析请求体、把 `{ ok:false, error }` 翻成 400
 * （见 `examples/bio-demo-web/server.ts`）：
 *
 * ```
 * GET  /api/struct/loads           → loadsSnapshot()
 * POST /api/struct/loads           → loadsRequest()   { action:'add'|'update'|'remove', patternId, loadIndex?, load? }
 * POST /api/struct/patterns        → patternRequest() { action:'create'|'update'|'remove', patternId?, pattern? }
 * ```
 *
 * ## 为什么全部走 `edit()`
 *
 * 荷载是文档的一部分：改完要能 Ctrl+Z 撤销、要触发 `struct/document-changed`
 * （画布与面板据此重建、失效结果），还要与求解互斥。服务面的 `edit()` 是唯一
 * 同时满足这三条的入口（ADR-0017 §一：编辑不自动重算）。这里**不**直接拿 store
 * 写文档，否则撤销栈与失效通知都会绕过。
 *
 * ## 下标就是身份
 *
 * 文档层的荷载没有全局 id（`LoadPattern.loads` 是数组），所以 `update` / `remove`
 * 都按 `loadIndex` 寻址；`add` 只追加到末尾、返回新下标。删除会让后面的条目前移，
 * 客户端**不要缓存下标**（对话框每次从当前快照取）。
 *
 * ## 校验分工
 *
 * - **请求信封**（action / patternId / loadIndex / load 是不是对象）在这里校验，
 *   错误直接指出字段（`action` / `patternId` / `loadIndex` / `load`）；
 * - **荷载语义**（目标构件存在、方向可识别、数值有限、分量不全零）交给
 *   `StructModelStore.assertLoad` / `addLoad` / `updateLoad`——界面与 HTTP 必须
 *   共用同一套守卫，绝不能出现"界面上被拦、工具表能写进去"的两套标准；
 * - **样式语义**（名称非空、自重系数 ≥ 0）由 `addPattern` / `updatePattern` 负责。
 *
 * 错误消息统一是中文可操作的；`field` 指到具体位置（`load.components.fz`、
 * `pattern.name`、`loadIndex`），客户端据此把红框打在对应输入框上。
 */

import {
  COMBINATION_CATEGORIES,
  COMBINATION_KINDS,
  isCombinationCategory,
  LOAD_CASE_KINDS,
  memberAnchorPoints,
  nodeKey,
  StructSpecializationRegistry,
  validateProjectDocument,
  validateProjectDocumentV7,
} from '@building-in-one/bio-struct-analysis'
import type {
  CombinationCategory,
  CombinationKind,
  DocumentIssue,
  DocumentLoadCase,
  Load,
  LoadCaseKind,
  LoadPattern,
  LoadPatternV7,
  LoadV7,
  MemberEnd,
  Point3,
  ProjectDocument,
  ProjectDocumentV7,
  StagedConstructionStage,
} from '@building-in-one/bio-struct-analysis'
import type { SplitMemberResult, StructModelStore } from '@building-in-one/bio-struct-model'

/**
 * 本模块**真正用到**的服务面（`ctx.structAnalysis` 与测试替身都满足）。
 *
 * 与 `definitions.ts` 同一个理由：端点只关心"读文档 / 走一次可撤销编辑"两件事，
 * 依赖整张服务面会让测试必须伪造三十个用不到的方法。
 */
export interface LoadService {
  /** 当前文档（深副本）。未打开时抛可操作错误。 */
  document(): ProjectDocument
  /**
   * 当前文档的 **v7 形状**（joints 一等实体）。v7 荷载端点直接读写它，
   * 不经过 v6 换算；旧宿主可以没有这个方法（新形状请求会显式报
   * `capability-missing`，不静默退回按坐标猜身份）。
   */
  documentV7?(): ProjectDocumentV7
  /** 一次可撤销编辑；回调里抛错时不吞异常（`edit` 的 finally 仍会发事件）。 */
  edit(mutate: (store: StructModelStore) => void): void
}

/** 荷载编辑动作。 */
export type LoadAction = 'add' | 'update' | 'remove'

/** 样式编辑动作。 */
export type PatternAction = 'create' | 'update' | 'remove'

/**
 * 一条可操作错误。
 *
 * `field` 是**客户端定位输入框**用的路径：只给一句"参数不合法"等于让用户
 * 自己猜是哪一格。
 */
export interface LoadError {
  readonly code: string
  readonly message: string
  readonly field: string
}

/** `GET /api/struct/loads` 的载荷。 */
export interface LoadsSnapshot {
  /**
   * 全部荷载样式（含 `loads` 与 `selfWeightMultiplier`）。
   *
   * 原样返回文档字段而不是另造一层摘要：客户端右栏与"荷载表"要显示每条荷载的
   * 目标/分量/数值，摘要里漏一个字段就得再发一次请求。
   */
  readonly patterns: readonly LoadPatternV7[]
}

/** 一次荷载编辑的结果。 */
export type LoadMutation =
  | {
      readonly ok: true
      readonly action: LoadAction
      readonly patternId: number
      /** `add` 返回新下标；`update` / `remove` 回显目标下标。 */
      readonly loadIndex: number
    }
  | { readonly ok: false; readonly error: LoadError }

/** 一次样式编辑的结果。 */
export type PatternMutation =
  | {
      readonly ok: true
      readonly action: PatternAction
      readonly patternId: number
    }
  | { readonly ok: false; readonly error: LoadError }

/* ────────────────────────────── 小工具 ────────────────────────────── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

/** 正整数 id；`0` / 负数 / 小数 / 非数一律不是合法实体 id。 */
function isEntityId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

/** 非负整数下标（0 合法：荷载数组是从 0 开始的）。 */
function isLoadIndexValue(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

/** 安全地把未知值写进错误消息（不依赖可能抛错的 ToPrimitive）。 */
function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (typeof value === 'number') return String(value)
  if (typeof value === 'string') return JSON.stringify(value)
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用 / 被破坏的 toJSON
  }
  return `<${typeof value}>`
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 数值的可读文本（保留 6 位有效数字；坐标 / 集度在提示里够用，不显示浮点尾巴）。 */
function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value)
  return String(Number(value.toPrecision(6)))
}

function fail(code: string, message: string, field: string): { readonly ok: false; readonly error: LoadError } {
  return { ok: false, error: { code, message, field } }
}

/** 读当前文档；未打开时给出可操作错误。 */
function currentDocument(
  service: LoadService,
):
  | { readonly ok: true; readonly document: ProjectDocument }
  | { readonly ok: false; readonly error: LoadError } {
  try {
    return { ok: true, document: service.document() }
  } catch (error) {
    return fail(
      'document-missing',
      `还没有打开项目文档，无法编辑荷载：${messageOf(error)}。` +
        '请先在演示页打开一个工作区（或调用 POST /api/struct/open）。',
      'document',
    )
  }
}

/* ─────────────────────────── 错误定位 ─────────────────────────── */

/**
 * 从 store 的错误消息里**推断字段路径**。
 *
 * 为什么不让 store 直接抛带 `field` 的错误：store 是文档层，它的消息要能作为
 * 独立文本被 CLI / 日志直接阅读，绑定 HTTP 的字段语义会把两种契约焊死。
 * 这里按消息里出现的**唯一可定位标记**（分量名、`q=`、`direction=`…）映射回
 * 请求体路径；推断不出来的退回 `load`——仍然比"参数不合法"可操作。
 */
export function fieldOfLoadMessage(message: string, fallback = 'load'): string {
  const component = /components\.([a-z]{2})/.exec(message)
  if (component !== null) return `${fallback}.components.${component[1]}`
  if (message.includes('集度 q=')) return `${fallback}.q`
  if (message.includes('方向 direction=')) return `${fallback}.direction`
  if (message.includes('端部 end=')) return `${fallback}.end`
  if (message.includes('joint') || message.includes('结点荷载锚定') || message.includes('结点编号')) {
    return `${fallback}.joint`
  }
  if (message.includes('dtUniform')) return `${fallback}.dtUniform`
  if (message.includes('dtGradient')) return `${fallback}.dtGradient`
  if (message.includes('alpha=')) return `${fallback}.alpha`
  // 面应变：定位到 eps 数组（界面按第一个越界分量标红）。
  if (message.includes('eps 第') || message.includes('eps=')) return `${fallback}.eps`
  // 应变荷载：消息里是 `eps0=…` 或“初始应变 eps0 是 0”。
  if (message.includes('eps0')) return `${fallback}.eps0`
  if (message.includes('构件 #') || message.includes('构件引用 member=')) {
    return `${fallback}.member`
  }
  if (message.includes('荷载种类 kind=')) return `${fallback}.kind`
  // 下标越界没有"分量名"可抓，但它是请求体里的 `loadIndex` 写错了。
  if (message.includes('越界')) return 'loadIndex'
  return fallback
}

/** 从 store 的错误消息里推断错误码（只为让客户端按码区分，不改变消息）。 */
function codeOfLoadMessage(message: string): string {
  if (message.includes('荷载样式 #')) return 'pattern-missing'
  if (message.includes('越界')) return 'load-index-invalid'
  if (message.includes('不存在')) return 'load-target-missing'
  return 'load-invalid'
}

/* ─────────────────────────── 快照 ─────────────────────────── */

/** 读一次荷载快照（全部样式 + 各自的荷载）。 */
export function loadsSnapshot(service: LoadService): LoadsSnapshot {
  // 显示 / 编辑都按 v7：结点荷载锚 joint id。旧宿主没有 v7 出口时才退回
  // v6 投影（那条路只会出现在未升级的宿主上，Phase 8 删除）。
  if (typeof service.documentV7 === 'function') {
    return { patterns: service.documentV7().patterns }
  }
  const document = service.document()
  return { patterns: document.patterns as unknown as readonly LoadPatternV7[] }
}

/* ─────────────────────────── 荷载条目 ─────────────────────────── */

/** 解析请求信封里的 `load`；结构问题在这里先拦，语义交给 store。 */
function readLoadPayload(
  raw: unknown,
): { readonly ok: true; readonly load: Load } | { readonly ok: false; readonly error: LoadError } {
  if (!isRecord(raw)) {
    return fail(
      'load-invalid',
      `缺少 load 对象（实际 ${describeValue(raw)}）：请求体应形如 ` +
        '{"action":"add","patternId":10,"load":{"kind":"line","member":1,' +
        '"direction":"local-z","q":-10000}}。',
      'load',
    )
  }
  // 运行时 JSON 只是"形状像"，字段的数值/引用合法性由 store.assertLoad 校验。
  // 这里断言是因为 URL 请求体不受 TS 约束，而 Load 的字段校验集中在 store。
  return { ok: true, load: raw as unknown as Load }
}

/** 一条荷载编辑请求（add / update / remove / apply / apply-span-point）。 */
export function loadsRequest(
  service: LoadService,
  payload: unknown,
): LoadMutation | LoadApplyResult | SpanPointApplyResult {
  if (!isRecord(payload)) {
    return fail('request-invalid', '请求体必须是 JSON 对象。', 'body')
  }
  const action = payload['action']
  // 按当前选择施加（P6.5）与跨内集中力（P6.6）与 add/update/remove 同一条端点：
  // 它们都是"一次文档编辑"，HTTP 层只负责锁定 / 求解互斥与历史记账。
  if (action === 'apply') return loadApplyRequest(service, payload)
  if (action === 'apply-span-point') return spanPointApplyRequest(service, payload)
  if (action !== 'add' && action !== 'update' && action !== 'remove') {
    return fail(
      'action-invalid',
      `action=${describeValue(action)} 不受支持；可用值：add / update / remove / apply / apply-span-point。`,
      'action',
    )
  }
  const patternId = payload['patternId']
  if (!isEntityId(patternId)) {
    return fail(
      'pattern-invalid',
      `patternId=${describeValue(patternId)} 不是正整数：荷载挂在某个样式上，` +
        '请先选样式（GET /api/struct/loads 里有 id）。',
      'patternId',
    )
  }

  let loadIndex = 0
  if (action === 'update' || action === 'remove') {
    const rawIndex = payload['loadIndex']
    if (!isLoadIndexValue(rawIndex)) {
      return fail(
        'load-index-invalid',
        `loadIndex=${describeValue(rawIndex)} 不是非负整数：荷载没有全局 id，` +
          '按它在样式 loads 数组里的位置（从 0 开始）指定。',
        'loadIndex',
      )
    }
    loadIndex = rawIndex
  }

  let load: Load | undefined
  if (action !== 'remove') {
    const parsed = readLoadPayload(payload['load'])
    if (!parsed.ok) return parsed
    load = parsed.load
  }

  const current = currentDocument(service)
  if (!current.ok) return current
  const pattern = current.document.patterns.find((candidate) => candidate.id === patternId)
  if (pattern === undefined) {
    return fail(
      'pattern-missing',
      `荷载样式 #${String(patternId)} 不存在：请先在「分析」段新建样式，或改用已有样式编号。`,
      'patternId',
    )
  }
  // v7：结点荷载 / 强制节点位移锚 **joint**（持久身份），不再用 `{member,end}`。
  // 请求体里出现 `joint` 就走 v7 store 方法；旧的 member/end 请求保持原路径，
  // 由下一任务统一删除。
  const rawLoadEntry = payload['load']
  const jointAnchored =
    isRecord(rawLoadEntry) &&
    (rawLoadEntry['kind'] === 'nodal' || rawLoadEntry['kind'] === 'displacement') &&
    rawLoadEntry['joint'] !== undefined
  if (jointAnchored && action !== 'remove') {
    const joint = rawLoadEntry['joint']
    if (typeof joint !== 'number' || !Number.isInteger(joint) || joint <= 0) {
      return fail(
        'load-joint-invalid',
        `${rawLoadEntry['kind'] === 'nodal' ? '结点荷载' : '强制节点位移'}的 joint=${describeValue(joint)} ` +
          '不是正整数结点编号：v7 的结点荷载锚在 joint 上（{ joint, components }），' +
          '请使用 GET /api/struct/joints 返回的编号。',
        'load.joint',
      )
    }
    const v7 = currentDocumentV7Load(service)
    if (!v7.ok) return v7
    try {
      if (action === 'add') {
        let createdIndex = -1
        service.edit((store) => {
          createdIndex = store.addLoadV7(patternId, rawLoadEntry as unknown as LoadV7)
        })
        return { ok: true, action: 'add', patternId, loadIndex: createdIndex }
      }
      service.edit((store) => {
        store.updateLoadV7(patternId, loadIndex, rawLoadEntry as unknown as LoadV7)
      })
      return { ok: true, action: 'update', patternId, loadIndex }
    } catch (error) {
      const message = messageOf(error)
      return fail(codeOfLoadMessage(message), message, fieldOfLoadMessage(message))
    }
  }
  if (action === 'add' && load !== undefined) {
    // 请求体里带的 loadIndex 在 add 上没有意义：追加只发生在末尾，下标由 store 返回。
    let createdIndex = -1
    try {
      service.edit((store) => {
        createdIndex = store.addLoad(patternId, load)
      })
    } catch (error) {
      const message = messageOf(error)
      return fail(codeOfLoadMessage(message), message, fieldOfLoadMessage(message))
    }
    return { ok: true, action: 'add', patternId, loadIndex: createdIndex }
  }
  if (action === 'update' && load !== undefined) {
    try {
      service.edit((store) => {
        store.updateLoad(patternId, loadIndex, load)
      })
    } catch (error) {
      const message = messageOf(error)
      return fail(codeOfLoadMessage(message), message, fieldOfLoadMessage(message))
    }
    return { ok: true, action: 'update', patternId, loadIndex }
  }
  try {
    service.edit((store) => {
      store.removeLoad(patternId, loadIndex)
    })
  } catch (error) {
    const message = messageOf(error)
    return fail(codeOfLoadMessage(message), message, fieldOfLoadMessage(message))
  }
  return { ok: true, action: 'remove', patternId, loadIndex }
}

/* ─────────────── 按当前选择施加 / 跨内集中力（P6.5 / P6.6） ─────────────── */

/**
 * 施加模式（P6.5 §2）。
 *
 * - `append`：在目标对象上新增荷载条目，保留既有（默认）；
 * - `replace`：先删除**本样式内、同一 load kind、同一目标对象**上的既有条目，
 *   再新增。别的样式、别的类型、别的目标一律不动。
 *
 * 跨内集中力（P6.6）v1 **只支持 append**：既有结点荷载没有 id，无法稳健识别
 * "哪条是上次的跨内集中力"，覆盖会把用户在同一个结点上手加的分量一起删掉。
 */
export type LoadApplyMode = 'append' | 'replace'

/** 一个被跳过 / 拒绝的目标（`target` 是请求体里的可读引用，`reason` 说明原因）。 */
export interface ApplyTargetSkip {
  readonly target: string
  readonly reason: string
}

/** `POST /api/struct/loads { action:'apply' }` 的载荷（P6.5）。 */
export interface LoadApplyResult {
  readonly ok: true
  readonly action: 'apply'
  readonly mode: LoadApplyMode
  /** 新写入的荷载条目数（= 兼容目标数）。 */
  readonly applied: number
  /** `replace` 模式删掉的既有条目数；`append` 恒为 0。 */
  readonly replaced: number
  readonly skipped: readonly ApplyTargetSkip[]
  readonly notes: readonly string[]
}

/** 跨内集中力的计数（P6.6）：打断了几根、新建了几段、复用了几处既有节点。 */
export interface SpanPointCounts {
  readonly targets: number
  readonly split: number
  readonly created: number
  readonly reused: number
  readonly loads: number
}

/** `POST /api/struct/loads { action:'apply-span-point' }` 的载荷（P6.6）。 */
export interface SpanPointApplyResult {
  readonly ok: true
  readonly action: 'apply-span-point'
  readonly patternId: number
  readonly applied: number
  readonly counts: SpanPointCounts
  /** 本次打断的构件（原 id / 新 id / 打断点），供界面显示"新 #17"。 */
  readonly splits: readonly SplitMemberResult[]
  readonly skipped: readonly ApplyTargetSkip[]
  readonly notes: readonly string[]
}

/** 结点荷载 / 强制位移的六个分量名（与文档层 `components` 同序）。 */
const NODAL_COMPONENT_KEYS = ['fx', 'fy', 'fz', 'mx', 'my', 'mz'] as const

/**
 * 构件是否接受某类荷载（与客户端 `load-target.js` 同一份判定）。
 *
 * 温度接受框架 / 面 / 体块：内核 `setElementTemperature` 对 frame3d、线性
 * shell4 / plate / membrane 都有温度状态量，体块走 `setSolidTemperature`
 * （仅均匀升温）。**只导荷面**（`behavior: 'none'`，不派生单元）与**三角壳**
 * （内核 `NOT_IMPLEMENTED`）不算温度目标：派生会显式失败，服务端不把它们
 * 当成"可施加"再让写入后的文档报错。应变接受框架（标量 eps0）与壳 / 膜面
 * （面内三分量 eps，内核 `setElementInitialStrain2D`）；纯弯板与只导荷面不算目标。
 */
function memberAcceptsLoadKind(
  member:
    | {
        readonly kind?: string
        readonly surface?: { readonly behavior?: string }
        readonly corners?: readonly unknown[]
        /** v7 形状：面的角点在 `joints` 上（服务端只做兼容读取）。 */
        readonly joints?: readonly unknown[]
      }
    | undefined,
  loadKind: string,
): boolean {
  const memberKind = member?.kind
  if (loadKind === 'surface') return memberKind === 'surface'
  if (loadKind === 'face-pressure') return memberKind === 'solid'
  if (loadKind === 'temperature') {
    if (memberKind === 'frame' || memberKind === 'solid') return true
    if (memberKind !== 'surface') return false
    if (member?.surface?.behavior === 'none') return false
    const corners = Array.isArray(member?.corners)
      ? member.corners
      : Array.isArray(member?.joints)
        ? member.joints
        : undefined
    return corners === undefined || corners.length !== 3
  }
  if (loadKind === 'strain') {
    // 应变荷载两种形态：frame 收标量 eps0；面收面内三分量 eps。
    // 纯弯板（plate）没有膜自由度、只导荷面（none）不派生单元——都不算可用目标，
    // 由服务端在这里拒绝，而不是写入后让派生 / 内核报错。
    if (memberKind === 'frame') return true
    if (memberKind !== 'surface') return false
    const behavior = member?.surface?.behavior
    return behavior !== 'plate' && behavior !== 'none'
  }
  if (loadKind === 'line' || loadKind === 'displacement') {
    return memberKind === 'frame'
  }
  // nodal：框架与面都锚在构件端点（面取 corners[0] / corners[2]）。
  return memberKind === 'frame' || memberKind === 'surface'
}

/** 某个坐标上的全部构件端点锚点（`{ memberId, end }`），按 member id 升序、i 在先。 */
function endpointAnchorsAt(
  document: ProjectDocument,
  point: Point3,
): readonly { readonly memberId: number; readonly end: MemberEnd }[] {
  const key = nodeKey(point)
  const anchors: { memberId: number; end: MemberEnd }[] = []
  for (const member of document.members) {
    const controlPoints = memberAnchorPoints(member)
    if (controlPoints === undefined || controlPoints.length === 0) continue
    const first = controlPoints[0]
    const last = controlPoints[controlPoints.length - 1]
    if (first !== undefined && nodeKey(first) === key) anchors.push({ memberId: member.id, end: 'i' })
    if (last !== undefined && nodeKey(last) === key) anchors.push({ memberId: member.id, end: 'j' })
  }
  anchors.sort((left, right) => {
    if (left.memberId !== right.memberId) return left.memberId - right.memberId
    return left.end === right.end ? 0 : left.end === 'i' ? -1 : 1
  })
  return anchors
}

/**
 * 坐标上的**规范锚点**：在"该类型荷载可施加"的端点里取 member id 最小、i 优先。
 *
 * 与客户端 `resolveNodeAnchor` / 文档层 `NodalLoad` 注释同一条规则：
 * 同一物理结点只应有一条声明，编辑器 / 工具 / 服务端必须选出同一个。
 */
function canonicalEndpointAt(
  document: ProjectDocument,
  point: Point3,
  loadKind: string,
): { readonly memberId: number; readonly end: MemberEnd } | undefined {
  for (const anchor of endpointAnchorsAt(document, point)) {
    const member = document.members.find((candidate) => candidate.id === anchor.memberId)
    if (member === undefined) continue
    if (memberAcceptsLoadKind(member, loadKind)) return anchor
  }
  return undefined
}

/** 坐标是否是孤立节点（孤立节点不进分析 IR，结点荷载必须显式拒绝）。 */
function isolatedNodeAt(document: ProjectDocument, point: Point3): boolean {
  const key = nodeKey(point)
  const nodes = document.isolatedNodes ?? []
  return nodes.some((candidate) => nodeKey(candidate) === key)
}

/** 3 数坐标；畸形返回 `undefined`（调用方按"跳过并说明"处理）。 */
function readPoint3(value: unknown): Point3 | undefined {
  if (!Array.isArray(value) || value.length !== 3) return undefined
  const [x, y, z] = value
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof z !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z)
  ) {
    return undefined
  }
  return [x, y, z]
}

/** 解析 `targets`：memberIds / surfaceIds / joints。畸形项进入 `skipped`。 */
function readApplyTargets(
  raw: unknown,
  skipped: ApplyTargetSkip[],
): {
  readonly memberIds: readonly number[]
  readonly surfaceIds: readonly number[]
  readonly joints: readonly Point3[]
  readonly jointIds: readonly number[]
  /** 请求体是否**显式**给了 `jointIds`（给了就按 v7 路径处理，即使数组为空）。 */
  readonly hasJointIds: boolean
} {
  const record = isRecord(raw) ? raw : {}
  if (!isRecord(raw)) {
    skipped.push({
      target: 'targets',
      reason: `缺少 targets 对象（实际 ${describeValue(raw)}）：需要 { memberIds, surfaceIds, jointIds }。`,
    })
  }
  const memberIds: number[] = []
  const surfaceIds: number[] = []
  const joints: Point3[] = []
  const jointIds: number[] = []
  const readIds = (value: unknown, field: string, into: number[]): void => {
    if (value === undefined) return
    if (!Array.isArray(value)) {
      skipped.push({
        target: field,
        reason: `${field} 必须是 id 数组（实际 ${describeValue(value)}）。`,
      })
      return
    }
    for (const item of value) {
      if (typeof item === 'number' && Number.isInteger(item) && item > 0) into.push(item)
      else skipped.push({ target: `${field} 中的 ${describeValue(item)}`, reason: '不是正整数构件 id。' })
    }
  }
  readIds(record['memberIds'], 'memberIds', memberIds)
  readIds(record['surfaceIds'], 'surfaceIds', surfaceIds)
  const rawJoints = record['joints']
  if (rawJoints !== undefined) {
    if (!Array.isArray(rawJoints)) {
      skipped.push({
        target: 'joints',
        reason: `joints 必须是坐标数组（实际 ${describeValue(rawJoints)}）。`,
      })
    } else {
      for (const item of rawJoints) {
        const point = readPoint3(item)
        if (point === undefined) {
          skipped.push({
            target: `joints 中的 ${describeValue(item)}`,
            reason: '必须是 3 个有限数（米，全局坐标）。',
          })
          continue
        }
        joints.push(point)
      }
    }
  }
  // v7：`jointIds` 是 joint id（持久身份），与旧的 `joints` 坐标并存。
  // 旧客户端继续送坐标（按坐标簇找规范锚点）；新客户端只送 id，不再按坐标猜身份。
  if (record['jointIds'] !== undefined) {
    if (!Array.isArray(record['jointIds'])) {
      skipped.push({
        target: 'jointIds',
        reason: `jointIds 必须是结点 id 数组（实际 ${describeValue(record['jointIds'])}）。`,
      })
    } else {
      for (const item of record['jointIds']) {
        if (typeof item === 'number' && Number.isInteger(item) && item > 0) jointIds.push(item)
        else {
          skipped.push({
            target: `jointIds 中的 ${describeValue(item)}`,
            reason: '不是正整数结点编号。',
          })
        }
      }
    }
  }
  // 只有**非空** jointIds 才走 v7 路径：line / surface / temperature 等仍锚构件，
  // 新客户端对它们会发 `jointIds: []`（保持形状一致），不能让空数组把请求
  // 误判成"按 joint 施加"。
  return { memberIds, surfaceIds, joints, jointIds, hasJointIds: jointIds.length > 0 }
}

/** 一条解析完成、可施加的目标。 */
interface ApplyTarget {
  /** replace 的去重键：同类荷载在同一目标对象上只保留一组。 */
  readonly key: string
  readonly memberId: number
  readonly end?: MemberEnd
  readonly label: string
}

/** 目标去重键：结点荷载按解析后的锚点（member + end），其余按构件。 */
function targetKeyOf(memberId: number, end: MemberEnd | undefined): string {
  return end === undefined ? `member:${String(memberId)}` : `member:${String(memberId)}:end:${end}`
}

/** 既有荷载条目的目标键（与 {@link targetKeyOf} 同口径，用于 replace 的删除范围）。 */
function existingLoadTargetKey(load: Load): string {
  if (load.kind === 'nodal' || load.kind === 'displacement') {
    return targetKeyOf(load.member, load.end)
  }
  return targetKeyOf(load.member, undefined)
}

/** 按目标实例化荷载（服务端的 member / end 由目标决定，不接受请求体里的 member）。 */
function instantiateLoad(load: Load, target: ApplyTarget): Load {
  const member = target.memberId
  switch (load.kind) {
    case 'nodal': {
      if (target.end === undefined) {
        throw new Error(
          `结点荷载施加到构件 #${String(member)} 时缺少端部 i / j：` +
            '请给出端部，或改选节点（服务端按坐标簇解析规范锚点）。',
        )
      }
      return { ...load, member, end: target.end }
    }
    case 'displacement': {
      if (target.end === undefined) {
        throw new Error(
          `强制节点位移施加到构件 #${String(member)} 时缺少端部 i / j：请给出端部。`,
        )
      }
      return { ...load, member, end: target.end }
    }
    case 'line':
      return { ...load, member }
    case 'surface':
      return { ...load, member }
    case 'temperature':
      return { ...load, member }
    case 'strain':
      return { ...load, member }
    case 'face-pressure':
      return { ...load, member }
  }
}

/** 荷载 kind 是否只锚在构件端点上（决定目标解析与 replace 键）。 */
function isEndAnchoredKind(kind: string): boolean {
  return kind === 'nodal' || kind === 'displacement'
}

/** 读 v7 文档（v7 荷载端点专用；旧宿主缺出口时给可操作错误，不静默退回）。 */
function currentDocumentV7Load(
  service: LoadService,
):
  | { readonly ok: true; readonly document: ProjectDocumentV7 }
  | { readonly ok: false; readonly error: LoadError } {
  if (typeof service.documentV7 !== 'function') {
    return fail(
      'capability-missing',
      '当前宿主没有提供 v7 文档出口（documentV7）：按 joint 编辑荷载需要直接读写 v7 文档，' +
        '不能退回 v6 换算（那会按坐标猜结点身份）。请升级结构工作台插件。',
      'document',
    )
  }
  try {
    return { ok: true, document: service.documentV7() }
  } catch (error) {
    return fail(
      'document-missing',
      `还没有打开项目文档，无法编辑荷载：${messageOf(error)}。`,
      'document',
    )
  }
}

/** v7 文档编辑后的"新增 error"清单（与 v6 `newDocumentErrors` 同一口径）。 */
function newDocumentErrorsV7(
  before: ProjectDocumentV7,
  after: ProjectDocumentV7,
): readonly DocumentIssue[] {
  const keyOf = (issue: DocumentIssue): string =>
    `${issue.code}\u0000${issue.subject === undefined ? '' : String(issue.subject)}`
  const beforeCounts = new Map<string, number>()
  for (const issue of validateProjectDocumentV7(before).issues) {
    if (issue.severity !== 'error') continue
    const key = keyOf(issue)
    beforeCounts.set(key, (beforeCounts.get(key) ?? 0) + 1)
  }
  const added: DocumentIssue[] = []
  const seen = new Map<string, number>()
  for (const issue of validateProjectDocumentV7(after).issues) {
    if (issue.severity !== 'error') continue
    const key = keyOf(issue)
    const index = seen.get(key) ?? 0
    seen.set(key, index + 1)
    if (index < (beforeCounts.get(key) ?? 0)) continue
    added.push(issue)
  }
  return added
}

/** 荷载种类是否按 v7 joint 锚定（结点荷载 / 强制节点位移）。 */
function isJointAnchoredKind(kind: string): boolean {
  return kind === 'nodal' || kind === 'displacement'
}

/**
 * `targets.jointIds` 的 v7 施加路径：按 joint id 直接落 `{kind, joint, …}`。
 *
 * 与 v6 `joints` 坐标路径的差别只有"怎么找到目标"：v7 的 joint 是持久身份，
 * 不需要按坐标簇找规范锚点，也不会因为同坐标拆分结点而锚错对象。
 * `replace` 的删除范围按 `joint` 比对；写入 `removeLoadV7` + `addLoadV7`
 * 在同一个事务里提交（一步撤销），失败整体回滚。
 */
function jointTargetsApplyRequest(
  service: LoadService,
  patternId: number,
  load: Load,
  kind: string,
  mode: LoadApplyMode,
  targets: { readonly memberIds: readonly number[]; readonly surfaceIds: readonly number[]; readonly jointIds: readonly number[] },
  skipped: ApplyTargetSkip[],
  notes: string[],
): LoadApplyResult | { readonly ok: false; readonly error: LoadError } {
  if (!isJointAnchoredKind(kind)) {
    return fail(
      'load-no-targets',
      `jointIds 只支持结点荷载 / 强制节点位移；${kind} 荷载请选构件或面（线 / 面 / 温度 / 应变 / 面压力仍锚构件）。`,
      'targets',
    )
  }
  const current = currentDocumentV7Load(service)
  if (!current.ok) return current
  const document = current.document
  const pattern = document.patterns.find((candidate) => candidate.id === patternId)
  if (pattern === undefined) {
    return fail(
      'pattern-missing',
      `荷载样式 #${String(patternId)} 不存在：请先刷新荷载面板（GET /api/struct/loads）。`,
      'patternId',
    )
  }
  const jointById = new Map(document.joints.map((joint) => [joint.id, joint] as const))
  const memberById = new Map(document.members.map((member) => [member.id, member] as const))
  const resolved: { readonly key: string; readonly jointId: number; readonly label: string }[] = []
  const seen = new Set<string>()
  const addTarget = (jointId: number, label: string): void => {
    const key = `joint:${String(jointId)}`
    if (seen.has(key)) return
    seen.add(key)
    resolved.push({ key, jointId, label })
  }
  for (const jointId of targets.jointIds) {
    if (!jointById.has(jointId)) {
      skipped.push({ target: `结点 #${String(jointId)}`, reason: '不在当前文档中。' })
      continue
    }
    addTarget(jointId, `结点 #${String(jointId)}`)
  }
  // 构件 / 面目标也能落到 joint：v7 的端部就是 `joints[0]` / `joints[last]`。
  // 新客户端对结点荷载直接送 jointIds；这里保留这条兼容路径，避免"选中框架
  // 施加节点荷载"在切 joint 后失效。
  const rawEnd = isRecord(load) ? load['end'] : undefined
  const requestedEnd = rawEnd === 'j' ? 'j' : rawEnd === 'i' ? 'i' : undefined
  for (const memberId of [...targets.memberIds, ...targets.surfaceIds]) {
    const member = memberById.get(memberId)
    if (member === undefined) {
      skipped.push({ target: `构件 #${String(memberId)}`, reason: '不在当前文档中。' })
      continue
    }
    if (requestedEnd === undefined) {
      skipped.push({
        target: `构件 #${String(memberId)}`,
        reason: `${kind === 'nodal' ? '结点荷载' : '强制节点位移'}必须指明端部 i / j（跨内位置请用「跨内集中力」）。`,
      })
      continue
    }
    const jointId =
      requestedEnd === 'i' ? member.joints[0] : member.joints[member.joints.length - 1]
    if (jointId === undefined) {
      skipped.push({ target: `构件 #${String(memberId)}`, reason: '没有可锚定的端部结点。' })
      continue
    }
    addTarget(jointId, `构件 #${String(memberId)} 的 ${requestedEnd} 端`)
  }
  if (resolved.length === 0) {
    return fail(
      'load-no-targets',
      '没有可施加的目标：' +
        (skipped.length === 0
          ? '当前选择为空，或所有目标都与该荷载类型不兼容。请先选中节点 / 构件。'
          : skipped.map((entry) => `${entry.target}：${entry.reason}`).join('；')),
      'targets',
    )
  }
  const {
    member: _member,
    end: _end,
    ...loadRest
  } = load as Load & { readonly member?: number; readonly end?: MemberEnd }
  void _member
  void _end
  const newLoads: LoadV7[] = resolved.map((target) => ({
    ...loadRest,
    joint: target.jointId,
  }) as unknown as LoadV7)
  const removedIndexes: number[] = []
  if (mode === 'replace') {
    const wanted = new Set(resolved.map((target) => target.key))
    pattern.loads.forEach((existing, index) => {
      if (existing.kind !== kind) return
      const jointId = isRecord(existing) && typeof existing['joint'] === 'number' ? existing['joint'] : undefined
      if (jointId === undefined) return
      if (wanted.has(`joint:${String(jointId)}`)) removedIndexes.push(index)
    })
  }
  const removed = new Set(removedIndexes)
  const nextLoads: LoadV7[] = [
    ...pattern.loads.filter((_entry, index) => !removed.has(index)),
    ...newLoads,
  ]
  const candidate: ProjectDocumentV7 = {
    ...document,
    patterns: document.patterns.map((candidatePattern) =>
      candidatePattern.id === patternId
        ? ({ ...candidatePattern, loads: nextLoads } as LoadPatternV7)
        : candidatePattern,
    ),
  }
  const addedErrors = newDocumentErrorsV7(document, candidate)
  if (addedErrors.length > 0) {
    return documentErrorsToFailure(addedErrors, 'load-invalid', 'load')
  }
  try {
    service.edit((store) => {
      store.transaction(
        mode === 'replace'
          ? `覆盖 ${String(removedIndexes.length)} 条并施加 ${String(newLoads.length)} 个荷载`
          : `施加 ${String(newLoads.length)} 个荷载`,
        () => {
          for (const index of [...removedIndexes].sort((left, right) => right - left)) {
            store.removeLoadV7(patternId, index)
          }
          for (const next of newLoads) store.addLoadV7(patternId, next)
        },
      )
    })
  } catch (error) {
    const message = messageOf(error)
    return fail(codeOfLoadMessage(message), message, fieldOfLoadMessage(message))
  }
  if (notes.length > 0) {
    // 保持接口形状：notes 由调用方收集，这里不额外追加。
  }
  return {
    ok: true,
    action: 'apply',
    mode,
    applied: newLoads.length,
    replaced: removedIndexes.length,
    skipped,
    notes,
  }
}

/**
 * `action:'apply'`：把一条荷载施加到**当前选择解析出的目标**上（P6.5）。
 *
 * 目标解析（与设计文档 §1 一致）：
 *  - `memberIds` / `surfaceIds`：直接按构件 id，逐目标检查种类兼容；
 *  - `joints`：按坐标簇找**规范锚点**（最低构件 id、i 优先），只能承载
 *    结点荷载 / 强制位移；孤立节点显式拒绝（不进分析 IR）。
 *
 * 一条命令 = 一步撤销：`replace` 的删除 + 新增在同一个 `store.transaction` 里
 * 提交，失败整体回滚；写之前先用 `validateProjectDocument` 比较"新增 error"。
 */
export function loadApplyRequest(
  service: LoadService,
  payload: Record<string, unknown>,
): LoadApplyResult | { readonly ok: false; readonly error: LoadError } {
  const patternId = payload['patternId']
  if (!isEntityId(patternId)) {
    return fail(
      'pattern-invalid',
      `patternId=${describeValue(patternId)} 不是正整数：荷载挂在某个样式上，请先选样式。`,
      'patternId',
    )
  }
  const mode: LoadApplyMode =
    payload['mode'] === 'replace' ? 'replace' : payload['mode'] === 'append' || payload['mode'] === undefined ? 'append' : 'append'
  if (payload['mode'] !== undefined && payload['mode'] !== 'append' && payload['mode'] !== 'replace') {
    return fail(
      'mode-invalid',
      `mode=${describeValue(payload['mode'])} 不受支持；可用值：append（叠加，默认）/ replace（覆盖）。`,
      'mode',
    )
  }
  const parsedLoad = readLoadPayload(payload['load'])
  if (!parsedLoad.ok) return parsedLoad
  const load = parsedLoad.load
  const kind = typeof load.kind === 'string' ? load.kind : ''
  if (!['nodal', 'line', 'surface', 'temperature', 'strain', 'face-pressure', 'displacement'].includes(kind)) {
    return fail(
      'load-invalid',
      `荷载种类 kind=${describeValue(load.kind)} 不被识别：可用值：nodal / line / surface / ` +
        'temperature / strain / face-pressure / displacement。',
      'load.kind',
    )
  }

  const current = currentDocument(service)
  if (!current.ok) return current
  const pattern = current.document.patterns.find((candidate) => candidate.id === patternId)
  if (pattern === undefined) {
    return fail(
      'pattern-missing',
      `荷载样式 #${String(patternId)} 不存在：请先刷新荷载面板（GET /api/struct/loads）。`,
      'patternId',
    )
  }

  const skipped: ApplyTargetSkip[] = []
  const notes: string[] = []
  const targets = readApplyTargets(payload['targets'], skipped)
  // 新客户端用 `targets.jointIds` 按持久身份提交（joint id），不再送坐标。
  if (targets.hasJointIds) {
    return jointTargetsApplyRequest(
      service,
      patternId,
      load,
      kind,
      mode,
      targets,
      skipped,
      notes,
    )
  }
  const resolved: ApplyTarget[] = []
  const seen = new Set<string>()
  const addTarget = (target: ApplyTarget): void => {
    if (seen.has(target.key)) return
    seen.add(target.key)
    resolved.push(target)
  }

  // 构件 / 面目标：合并去重后逐个检查种类。
  for (const memberId of [...targets.memberIds, ...targets.surfaceIds]) {
    const member = current.document.members.find((candidate) => candidate.id === memberId)
    if (member === undefined) {
      skipped.push({ target: `构件 #${String(memberId)}`, reason: '不在当前文档中。' })
      continue
    }
    if (!memberAcceptsLoadKind(member, kind)) {
      skipped.push({
        target: `构件 #${String(memberId)}`,
        reason: `${member.kind} 构件不接受 ${kind} 荷载。`,
      })
      continue
    }
    const end = isEndAnchoredKind(kind) ? readEnd(load) : undefined
    if (isEndAnchoredKind(kind) && end === undefined) {
      skipped.push({
        target: `构件 #${String(memberId)}`,
        reason: `${
          kind === 'nodal' ? '结点荷载' : '强制节点位移'
        }必须指明端部 i / j（跨内位置请用「跨内集中力」）。`,
      })
      continue
    }
    addTarget({
      key: targetKeyOf(memberId, end),
      memberId,
      ...(end === undefined ? {} : { end }),
      label: `构件 #${String(memberId)}`,
    })
  }

  // 节点目标：只能承载结点荷载 / 强制位移，按坐标簇解析规范锚点。
  for (const point of targets.joints) {
    const label = `节点 (${point.map((value) => formatNumber(value)).join(', ')})`
    if (!isEndAnchoredKind(kind)) {
      skipped.push({
        target: label,
        reason: `节点选择只支持结点荷载 / 强制节点位移；${kind} 荷载请选构件或面。`,
      })
      continue
    }
    const anchors = endpointAnchorsAt(current.document, point)
    const canonical = canonicalEndpointAt(current.document, point, kind)
    if (canonical === undefined) {
      skipped.push({
        target: label,
        reason: isolatedNodeAt(current.document, point)
          ? '孤立节点不进分析 IR，不能施加结点荷载；请在构件端点施加。'
          : '该坐标上没有可作为锚点的构件端点（结点荷载锚在构件端 i / j）。',
      })
      continue
    }
    if (anchors.length > 1) {
      notes.push(
        `${label} 有 ${String(anchors.length)} 个构件端，荷载锚在构件 #${String(canonical.memberId)} ` +
          `的 ${canonical.end} 端（最低构件 id、i 优先）。`,
      )
    }
    addTarget({
      key: targetKeyOf(canonical.memberId, canonical.end),
      memberId: canonical.memberId,
      end: canonical.end,
      label,
    })
  }

  if (resolved.length === 0) {
    return fail(
      'load-no-targets',
      '没有可施加的目标：' +
        (skipped.length === 0
          ? '当前选择为空，或所有目标都与该荷载类型不兼容。请先选中构件 / 面 / 节点。'
          : skipped.map((entry) => `${entry.target}：${entry.reason}`).join('；')),
      'targets',
    )
  }

  const newLoads: Load[] = []
  for (const target of resolved) {
    try {
      newLoads.push(instantiateLoad(load, target))
    } catch (error) {
      return fail('load-invalid', messageOf(error), 'load')
    }
  }

  // replace 删除范围：同一 pattern、同一 kind、同一目标对象（结点荷载按解析后的锚点）。
  const removeIndexes: number[] = []
  if (mode === 'replace') {
    const targetKeys = new Set(resolved.map((target) => target.key))
    pattern.loads.forEach((existing, index) => {
      if (existing.kind !== kind) return
      if (!targetKeys.has(existingLoadTargetKey(existing))) return
      removeIndexes.push(index)
    })
  }
  const removed = new Set(removeIndexes)
  const nextLoads = [...pattern.loads.filter((_load, index) => !removed.has(index)), ...newLoads]

  // 写前预检：候选文档不允许**新增** error（坏文档仍允许修）。
  const candidate: ProjectDocument = {
    ...current.document,
    patterns: current.document.patterns.map((candidatePattern) =>
      candidatePattern.id === patternId ? { ...candidatePattern, loads: nextLoads } : candidatePattern,
    ),
  }
  const added = newDocumentErrors(current.document, candidate)
  if (added.length > 0) return documentErrorsToFailure(added, 'load-invalid', 'load')

  try {
    service.edit((store) => {
      store.transaction(
        mode === 'replace'
          ? `覆盖 ${String(removeIndexes.length)} 条并施加 ${String(newLoads.length)} 个荷载`
          : `施加 ${String(newLoads.length)} 个荷载`,
        () => {
          // 倒序删除：下标来自同一份文档，正序删会让后面的条目整体前移。
          for (const index of [...removeIndexes].sort((left, right) => right - left)) {
            store.removeLoad(patternId, index)
          }
          for (const next of newLoads) store.addLoad(patternId, next)
        },
      )
    })
  } catch (error) {
    const message = messageOf(error)
    return fail(codeOfLoadMessage(message), message, fieldOfLoadMessage(message))
  }

  return {
    ok: true,
    action: 'apply',
    mode,
    applied: newLoads.length,
    replaced: removeIndexes.length,
    skipped,
    notes,
  }
}

/** 读请求体里 `load.end`（只接受 i / j；其余按"没给"处理）。 */
function readEnd(load: Load): MemberEnd | undefined {
  if (load.kind !== 'nodal' && load.kind !== 'displacement') return undefined
  return load.end === 'i' || load.end === 'j' ? load.end : undefined
}

/**
 * `action:'apply-span-point'`：在构件跨内施加**集中力**（P6.6 产品变通）。
 *
 * 内核 `frame3d` 没有单元内点荷载，所以在荷载位置**自动打断**构件、再用既有
 * 结点荷载表达。打断与荷载在同一个事务里提交：失败整体回滚，一步撤销。
 *
 * - 位置正好在端点（结点容差内）→ 不打断，直接按该端节点荷载处理；
 * - 该坐标已有结点（相邻构件端点 / 之前已打断）→ **复用**规范锚点、不再打断；
 * - 变截面 / `segments > 1` / 非框架构件 / 位置越界 → 整批显式拒绝（不部分写入）。
 *
 * 只支持叠加（`replace` 会被拒绝）：既有结点荷载没有 id，无法稳健识别
 * "上一次的跨内集中力"，覆盖会顺手删掉用户在同一结点手加的分量。
 */
export function spanPointApplyRequest(
  service: LoadService,
  payload: Record<string, unknown>,
): SpanPointApplyResult | { readonly ok: false; readonly error: LoadError } {
  const patternId = payload['patternId']
  if (!isEntityId(patternId)) {
    return fail(
      'pattern-invalid',
      `patternId=${describeValue(patternId)} 不是正整数：跨内集中力也要挂在某个荷载样式上。`,
      'patternId',
    )
  }
  if (payload['mode'] === 'replace') {
    return fail(
      'mode-invalid',
      '跨内集中力只支持叠加（append）：既有结点荷载没有 id，覆盖会删掉同一结点上手加的其它分量。' +
        '请先删除旧荷载再施加。',
      'mode',
    )
  }
  const rawMembers = payload['memberIds']
  if (!Array.isArray(rawMembers) || rawMembers.length === 0) {
    return fail(
      'member-invalid',
      `memberIds=${describeValue(rawMembers)} 必须是非空的构件 id 数组：跨内集中力的目标来自当前选择。`,
      'memberIds',
    )
  }
  const memberIds: number[] = []
  const seen = new Set<number>()
  for (const item of rawMembers) {
    if (typeof item !== 'number' || !Number.isInteger(item) || item <= 0) {
      return fail(
        'member-invalid',
        `memberIds 含非正整数 ${describeValue(item)}：请给出构件 id 数组。`,
        'memberIds',
      )
    }
    if (seen.has(item)) continue
    seen.add(item)
    memberIds.push(item)
  }
  const at = payload['at']
  if (typeof at !== 'number' || !Number.isFinite(at) || at < 0 || at > 1) {
    return fail(
      'position-invalid',
      `at=${describeValue(at)} 必须是 0–1 之间的有限数（i→j 的比例）：0 / 1 表示端点，` +
        '端点请直接用端部结点荷载。',
      'at',
    )
  }
  const rawComponents = payload['components']
  if (!isRecord(rawComponents)) {
    return fail(
      'load-invalid',
      `components=${describeValue(rawComponents)} 必须是对象：{ fx?, fy?, fz?, mx?, my?, mz? }（N / N·m）。`,
      'components',
    )
  }
  const components: Record<string, number> = {}
  let hasNonZero = false
  for (const key of NODAL_COMPONENT_KEYS) {
    const value = rawComponents[key]
    if (value === undefined) continue
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return fail(
        'load-invalid',
        `分量 components.${key}=${describeValue(value)} 不是有限数值：NaN / Infinity 会污染求解。`,
        `components.${key}`,
      )
    }
    if (value === 0) continue
    components[key] = value
    hasNonZero = true
  }
  if (!hasNonZero) {
    return fail(
      'load-invalid',
      '六个分量全为空或全零：这条集中力不产生任何作用。请至少给一个非零分量。',
      'components',
    )
  }

  const current = currentDocument(service)
  if (!current.ok) return current
  const pattern = current.document.patterns.find((candidate) => candidate.id === patternId)
  if (pattern === undefined) {
    return fail(
      'pattern-missing',
      `荷载样式 #${String(patternId)} 不存在：请先刷新荷载面板（GET /api/struct/loads）。`,
      'patternId',
    )
  }

  // ── 写前逐目标校验：非框架 / 变截面 / 细分 / 缺失一律整批拒绝 ──
  for (const memberId of memberIds) {
    const member = current.document.members.find((candidate) => candidate.id === memberId)
    if (member === undefined) {
      return fail('member-invalid', `构件 #${String(memberId)} 不在当前文档中。`, 'memberIds')
    }
    if (member.kind !== 'frame') {
      return fail(
        'member-invalid',
        `构件 #${String(memberId)} 是 ${member.kind} 构件：跨内集中力只对框架（frame）有"位置"语义。`,
        'memberIds',
      )
    }
    if (member.taper !== undefined) {
      return fail(
        'member-invalid',
        `构件 #${String(memberId)} 是变截面构件（taper）：跨内集中力需要在荷载位置打断，` +
          '变截面构件请先删除变截面定义（改为常截面）再施加。',
        'memberIds',
      )
    }
    if (member.segments !== undefined && member.segments > 1) {
      return fail(
        'member-invalid',
        `构件 #${String(memberId)} 已按 segments=${String(member.segments)} 细分：` +
          '跨内集中力会再打断一次，两套分段机制叠加会让段数无法解释。请先把 segments 改回 1。',
        'memberIds',
      )
    }
    const controlPoints = memberAnchorPoints(member)
    if (controlPoints === undefined || controlPoints.length !== 2) {
      return fail(
        'member-invalid',
        `构件 #${String(memberId)} 的控制点不是恰好 2 个，无法按比例定位跨内位置。`,
        'memberIds',
      )
    }
  }

  const splits: SplitMemberResult[] = []
  const notes: string[] = []
  let applied = 0
  let reused = 0
  try {
    service.edit((store) => {
      store.transaction(
        `跨内集中力（${String(memberIds.length)} 个构件）`,
        () => {
          for (const memberId of memberIds) {
            const member = store.get(memberId)
            if (member === undefined) continue
            const controlPoints = memberAnchorPoints(member)
            if (controlPoints === undefined || controlPoints.length !== 2) continue
            const start = controlPoints[0]!
            const finish = controlPoints[1]!
            const point: Point3 = [
              start[0] + (finish[0] - start[0]) * at,
              start[1] + (finish[1] - start[1]) * at,
              start[2] + (finish[2] - start[2]) * at,
            ]
            const atStart = nodeKey(point) === nodeKey(start)
            const atFinish = nodeKey(point) === nodeKey(finish)
            const pointLabel = `构件 #${String(memberId)} 的 ${atStart ? 'i' : atFinish ? 'j' : `${formatNumber(at)}L`} 处`
            let anchor: { readonly memberId: number; readonly end: MemberEnd } | undefined
            if (atStart || atFinish) {
              // 端点：不打断，直接按端部节点荷载处理（设计文档 §1）。
              anchor = canonicalEndpointAt(store.snapshot(), point, 'nodal')
              if (anchor === undefined) {
                throw new Error(
                  `${pointLabel} 没有可作为结点荷载锚点的构件端点。`,
                )
              }
              // 端点：节点本来就在（构件端），不再新建节点，计入"复用"。
              reused += 1
            } else {
              const existing = endpointAnchorsAt(store.snapshot(), point)
              if (existing.length > 0) {
                // 已有结点（相邻构件端点 / 之前打断过）：复用规范锚点，不再打断。
                anchor = canonicalEndpointAt(store.snapshot(), point, 'nodal')
                if (anchor === undefined) {
                  throw new Error(
                    `${pointLabel} 已有结点，但该结点的构件都不接受结点荷载。`,
                  )
                }
                const targetMember = store.get(memberId)
                const targetPoints = targetMember === undefined ? undefined : memberAnchorPoints(targetMember)
                const isTargetEndpoint =
                  targetPoints !== undefined &&
                  targetPoints.some((candidate) => nodeKey(candidate) === nodeKey(point))
                if (!isTargetEndpoint) {
                  notes.push(
                    `${pointLabel} 已有结点，按设计复用该结点（不打断）：` +
                      `荷载锚在构件 #${String(anchor.memberId)} 的 ${anchor.end} 端。` +
                      '注意该位置不是目标构件的端部，集中力由共享该结点的构件承担。',
                  )
                }
                reused += 1
              } else {
                const split = store.splitMember(memberId, at)
                splits.push(split)
                anchor = canonicalEndpointAt(store.snapshot(), split.point, 'nodal') ?? {
                  memberId,
                  end: 'j',
                }
                notes.push(
                  `在 ${formatPoint(split.point)} 处打断构件 #${String(memberId)}：` +
                    `新建 #${String(split.newMemberId)}，荷载锚在构件 #${String(anchor.memberId)} 的 ${anchor.end} 端。`,
                )
              }
            }
            store.addLoad(patternId, {
              kind: 'nodal',
              member: anchor.memberId,
              end: anchor.end,
              components: { ...components },
            })
            applied += 1
          }
          // 事务内校验：本次编辑新增了文档 error 就抛错整体回滚（不留下半完成的分段）。
          const after = store.snapshot()
          const added = newDocumentErrors(current.document, after)
          if (added.length > 0) {
            throw new LoadFieldError(
              added.map((issue) => issue.message).join('\n'),
              fieldOfDocumentIssue(added[0]!),
            )
          }
        },
      )
    })
  } catch (error) {
    const message = messageOf(error)
    const field = error instanceof LoadFieldError ? error.field : 'memberIds'
    return fail(codeOfLoadMessage(message), message, field)
  }

  return {
    ok: true,
    action: 'apply-span-point',
    patternId,
    applied,
    counts: {
      targets: memberIds.length,
      split: splits.length,
      created: splits.length,
      reused,
      loads: applied,
    },
    splits,
    skipped: [],
    notes,
  }
}

/** 坐标的可读文本（米，3 位小数；预览与 notes 共用）。 */
function formatPoint(point: Point3): string {
  return `(${point.map((value) => formatNumber(value)).join(', ')})`
}

/** 荷载样式 / 工况 / 组合的编辑端点（下一节）。 */


/** 解析 `pattern` 对象；只做形状与样式字段校验，`loads` 逐条交给 store。 */
function readPatternDefinition(
  raw: unknown,
):
  | { readonly ok: true; readonly definition: Omit<LoadPattern, 'id'>; readonly loads: readonly Load[] }
  | { readonly ok: false; readonly error: LoadError } {
  if (!isRecord(raw)) {
    return {
      ok: false,
      error: {
        code: 'pattern-invalid',
        message:
          `缺少 pattern 对象（实际 ${describeValue(raw)}）：请求体应形如 ` +
          '{"action":"create","pattern":{"name":"风载","kind":"wind","loads":[...]}}。',
        field: 'pattern',
      },
    }
  }
  const name = raw['name']
  if (!isNonEmptyString(name)) {
    return {
      ok: false,
      error: {
        code: 'pattern-invalid',
        message: `荷载样式的名称必须是非空字符串（实际 ${describeValue(name)}）。`,
        field: 'pattern.name',
      },
    }
  }
  const kind = raw['kind']
  if (typeof kind !== 'string' || kind.trim() === '') {
    return {
      ok: false,
      error: {
        code: 'pattern-invalid',
        message:
          `荷载样式的种类 kind 必须是非空字符串（实际 ${describeValue(kind)}）；` +
          `可用值：${LOAD_CASE_KINDS.join(' / ')}。`,
        field: 'pattern.kind',
      },
    }
  }
  // store 刻意不拦未知 kind（校验器只报 warning，新版本写入的枚举不该让编辑失败），
  // 这里沿用同一决策：非空字符串就放行，未知枚举由校验器提示。
  const multiplier = raw['selfWeightMultiplier']
  if (
    multiplier !== undefined &&
    (typeof multiplier !== 'number' || !Number.isFinite(multiplier) || multiplier < 0)
  ) {
    return {
      ok: false,
      error: {
        code: 'pattern-invalid',
        message:
          `自重系数 selfWeightMultiplier=${describeValue(multiplier)} 必须是有限且 ≥ 0 的数值；` +
          '负值会让自重反向，NaN / Infinity 会让整条工况失去意义。不施加自重请省略该字段。',
        field: 'pattern.selfWeightMultiplier',
      },
    }
  }
  const loads = raw['loads']
  if (!Array.isArray(loads)) {
    return {
      ok: false,
      error: {
        code: 'pattern-invalid',
        message:
          `荷载样式的 loads 必须是数组（实际 ${describeValue(loads)}）；` +
          '空数组表示该样式暂时没有荷载。',
        field: 'pattern.loads',
      },
    }
  }
  return {
    ok: true,
    definition: {
      name: name.trim(),
      kind: kind as LoadCaseKind,
      ...(multiplier === undefined ? {} : { selfWeightMultiplier: multiplier }),
      loads: loads as readonly Load[],
    },
    loads: loads as readonly Load[],
  }
}

/** 在一次编辑里逐条走 store 的荷载入口守卫；错误带上 `pattern.loads[i]` 前缀。 */
function assertPatternLoads(store: StructModelStore, loads: readonly Load[]): void {
  for (let index = 0; index < loads.length; index += 1) {
    const load = loads[index]
    if (load === undefined) {
      throw new Error(`pattern.loads[${index}] 是空位：数组里不允许出现空洞，请删除该位置。`)
    }
    try {
      store.assertLoad(load)
    } catch (error) {
      const message = messageOf(error)
      const field = fieldOfLoadMessage(message, `pattern.loads[${index}]`)
      throw new LoadFieldError(message, field)
    }
  }
}

/** 带 `field` 的内部错误：把 store 的消息原样带出、只附加定位路径。 */
class LoadFieldError extends Error {
  readonly field: string
  constructor(message: string, field: string) {
    super(message)
    this.field = field
  }
}

/* ─────────────────── 工况 / 组合的候选文档校验 ─────────────────── */

/**
 * 把"这次编辑新增的文档 error"当作拒绝理由（ADR-0024 §3：校验前置）。
 *
 * ## 为什么不在这里重写一套规则
 *
 * 工况的合法性（`spec` 各字段范围、`referenceCase` / `modalCase` 是否存在、
 * 续算对是否允许、组合 `linear-add` 是否引用了非线性…）已经由
 * `validateProjectDocument` 一处定义。端点在写入口再抄一份，两套规则迟早给出
 * 不同答案：界面上能存、工具表能写、校验器却在下次打开时报错。
 *
 * ## 为什么比较"新增"而不是"有没有 error"
 *
 * 只读打开的坏文档本来就带 error；用户仍然必须能编辑（哪怕只删掉一条坏工况）。
 * 所以比较**编辑前后**的 error 多重集（`code + subject`），只有本次编辑新增的
 * error 才拒绝。`subject` 不用 `message`：校验消息里带 `loadCases[3]` 这类下标，
 * 插入一条就会整体后移，会误判成"新增错误"。
 */
function newDocumentErrors(
  before: ProjectDocument,
  after: ProjectDocument,
): readonly DocumentIssue[] {
  const registries = { specializations: new StructSpecializationRegistry() }
  const keyOf = (issue: DocumentIssue): string =>
    `${issue.code}\u0000${issue.subject === undefined ? '' : String(issue.subject)}`

  const beforeCounts = new Map<string, number>()
  for (const issue of validateProjectDocument(before, registries).issues) {
    if (issue.severity !== 'error') continue
    const key = keyOf(issue)
    beforeCounts.set(key, (beforeCounts.get(key) ?? 0) + 1)
  }

  const added: DocumentIssue[] = []
  const seen = new Map<string, number>()
  for (const issue of validateProjectDocument(after, registries).issues) {
    if (issue.severity !== 'error') continue
    const key = keyOf(issue)
    const index = seen.get(key) ?? 0
    seen.set(key, index + 1)
    // 编辑前已有同样多条 → 不是本次编辑造成的，放行。
    if (index < (beforeCounts.get(key) ?? 0)) continue
    added.push(issue)
  }
  return added
}

/** 校验错误 → 请求体字段路径（客户端据此把红框打在对应控件上）。 */
function fieldOfDocumentIssue(issue: DocumentIssue): string {
  switch (issue.code) {
    case 'case-loads-empty':
    case 'case-pattern-missing':
    case 'case-pattern-duplicate':
    case 'case-pattern-factor-invalid':
    case 'case-patterns-in-time-history':
      return 'case.loads'
    case 'case-continues-from-self':
    case 'case-continues-from-missing':
    case 'case-continues-from-not-allowed':
    case 'case-continues-from-linear-time-history':
    case 'case-continues-from-type-incompatible':
    case 'case-continues-from-fna-mismatch':
    case 'case-continues-from-cycle':
      return 'case.continuesFrom'
    case 'combination-case-missing':
    case 'combination-factor-invalid':
    case 'combination-factors-empty':
    case 'combination-factors-malformed':
      return 'combination.factors'
    case 'combination-kind-unknown':
      return 'combination.kind'
    case 'combination-linear-add-nonlinear':
    case 'combination-srss-non-conservative':
      return 'combination.kind'
    default:
      return issue.code.startsWith('combination-')
        ? 'combination'
        : issue.code.startsWith('case-')
          ? 'case.spec'
          : 'case'
  }
}

/** 把新增的 doc error 折成一条可操作错误；`fallbackField` 用于没有映射的情况。 */
function documentErrorsToFailure(
  issues: readonly DocumentIssue[],
  code: string,
  fallbackField: string,
): { readonly ok: false; readonly error: LoadError } {
  const first = issues[0]
  const message =
    issues.length === 1
      ? (first?.message ?? '文档校验拒绝了这次编辑，但没有给出原因。')
      : '文档校验拒绝了这次编辑（' +
        String(issues.length) +
        ' 项问题）：\n' +
        issues.map((issue) => `- ${issue.message}`).join('\n')
  return fail(code, message, first === undefined ? fallbackField : fieldOfDocumentIssue(first))
}

/** 一条样式编辑请求。 */
export function patternRequest(service: LoadService, payload: unknown): PatternMutation {
  if (!isRecord(payload)) {
    return fail('request-invalid', '请求体必须是 JSON 对象。', 'body')
  }
  const action = payload['action']
  if (action !== 'create' && action !== 'update' && action !== 'remove') {
    return fail(
      'action-invalid',
      `action=${describeValue(action)} 不受支持；可用值：create / update / remove。`,
      'action',
    )
  }

  const current = currentDocument(service)
  if (!current.ok) return current

  if (action === 'create') {
    const parsed = readPatternDefinition(payload['pattern'])
    if (!parsed.ok) return parsed
    let createdId = 0
    try {
      service.edit((store) => {
        assertPatternLoads(store, parsed.loads)
        createdId = store.addPattern(parsed.definition)
      })
    } catch (error) {
      const message = messageOf(error)
      if (error instanceof LoadFieldError) {
        return fail(codeOfLoadMessage(message), message, error.field)
      }
      return fail(patternErrorCode(message), message, patternErrorField(message))
    }
    return { ok: true, action: 'create', patternId: createdId }
  }

  const patternId = payload['patternId']
  if (!isEntityId(patternId)) {
    return fail(
      'pattern-invalid',
      `patternId=${describeValue(patternId)} 不是正整数：update / remove 必须指明样式编号。`,
      'patternId',
    )
  }
  if (current.document.patterns.every((candidate) => candidate.id !== patternId)) {
    return fail(
      'pattern-missing',
      `荷载样式 #${String(patternId)} 不存在：请先刷新荷载面板（GET /api/struct/loads）。`,
      'patternId',
    )
  }

  if (action === 'update') {
    const parsed = readPatternDefinition(payload['pattern'])
    if (!parsed.ok) return parsed
    try {
      service.edit((store) => {
        assertPatternLoads(store, parsed.loads)
        store.updatePattern(patternId, parsed.definition)
      })
    } catch (error) {
      const message = messageOf(error)
      if (error instanceof LoadFieldError) {
        return fail(codeOfLoadMessage(message), message, error.field)
      }
      return fail(patternErrorCode(message), message, patternErrorField(message))
    }
    return { ok: true, action: 'update', patternId }
  }

  // remove：store 自带"仍被工况引用就拒绝"的保护，消息里已列出引用数与工况名。
  try {
    service.edit((store) => {
      store.removePattern(patternId)
    })
  } catch (error) {
    const message = messageOf(error)
    return fail(patternErrorCode(message), message, patternErrorField(message))
  }
  return { ok: true, action: 'remove', patternId }
}

/** 样式编辑的错误码：被工况引用是一类独立的、客户端要能识别的情况。 */
function patternErrorCode(message: string): string {
  if (message.includes('仍被') && message.includes('引用')) return 'pattern-in-use'
  if (message.includes('不存在')) return 'pattern-missing'
  return 'pattern-invalid'
}

function patternErrorField(message: string): string {
  if (message.includes('缺少名字')) return 'pattern.name'
  if (message.includes('selfWeightMultiplier')) return 'pattern.selfWeightMultiplier'
  // 被工况引用时错的是"选了哪个样式"，不是请求体里的 pattern 内容。
  if (message.includes('仍被') && message.includes('引用')) return 'patternId'
  return 'pattern'
}

/* ─────────────────────────── 荷载工况 / 组合 ─────────────────────────── */

/**
 * 工况 / 组合的编辑端点（v4：按**名字**寻址，没有实体 id）。
 *
 * 任务书只列了 `/api/struct/loads` 与 `/api/struct/patterns`，但右栏"分析"段的
 * 工况/组合行同样要能新建 / 编辑 / 删除。没有写入口，那两个按钮就只能是摆设——
 * 所以按同一分层补两条端点，纯函数留在本文件：
 *
 * ```
 * POST /api/struct/load-cases        → caseRequest()        { action, caseName?, loadCase? }
 * POST /api/struct/load-combinations → combinationRequest() { action, combinationName?, combination? }
 * ```
 *
 * v4 的工况自带分析类型（`type`）与专属参数（`spec`）。本端点只服务"荷载工况"
 * 这一类编辑（新建默认 `linear-static`）；模态 / 时程 / 反应谱等类型的对话框
 * 属于 P3，调用方可以把 `type` / `spec` 原样传进来，由校验器负责判合法性。
 */

/** 工况编辑动作（与样式同形）。 */
export type CaseAction = 'create' | 'update' | 'remove'

/** 组合编辑动作（与样式同形）。 */
export type CombinationAction = 'create' | 'update' | 'remove'

/** 一次工况编辑的结果。 */
export type CaseMutation =
  | { readonly ok: true; readonly action: CaseAction; readonly caseName: string }
  | { readonly ok: false; readonly error: LoadError }

/** 一次组合编辑的结果。 */
export type CombinationMutation =
  | { readonly ok: true; readonly action: CombinationAction; readonly combinationName: string }
  | { readonly ok: false; readonly error: LoadError }

/** 解析一条样式引用：`{ pattern: 样式名, factor? }`。 */
function readCaseLoadRef(
  raw: unknown,
  index: number,
): { readonly ok: true; readonly ref: { pattern: string; factor?: number } } | { readonly ok: false; readonly error: LoadError } {
  const field = `case.loads[${index}]`
  if (!isRecord(raw)) {
    return fail('case-invalid', `${field} 必须是对象（{ pattern: 样式名, factor? }）。`, field)
  }
  const pattern = raw['pattern']
  if (!isNonEmptyString(pattern)) {
    return fail(
      'case-invalid',
      `${field}.pattern=${describeValue(pattern)} 必须是荷载样式名（v4 按名字引用，不能用 id）。`,
      `${field}.pattern`,
    )
  }
  const factor = raw['factor']
  if (factor !== undefined && (typeof factor !== 'number' || !Number.isFinite(factor))) {
    return fail(
      'case-invalid',
      `${field}.factor=${describeValue(factor)} 必须是有限数值；` +
        'NaN / Infinity 会污染整条工况。',
      `${field}.factor`,
    )
  }
  return { ok: true, ref: { pattern: pattern.trim(), ...(factor === undefined ? {} : { factor }) } }
}

/** 解析工况定义（名称 + 类型 + 专属参数 + 样式引用 + 初始条件）。 */
function readCaseDefinition(
  raw: unknown,
):
  | {
      readonly ok: true
      readonly definition: {
        name: string
        type?: string
        spec?: unknown
        loads?: readonly { pattern: string; factor?: number }[]
        continuesFrom?: string
      }
    }
  | { readonly ok: false; readonly error: LoadError } {
  if (!isRecord(raw)) {
    return fail(
      'case-invalid',
      `缺少 loadCase 对象（实际 ${describeValue(raw)}）：请求体应形如 ` +
        '{"action":"create","loadCase":{"name":"风载","loads":[{"pattern":"风载","factor":1}]}}。',
      'case',
    )
  }
  const name = raw['name']
  if (!isNonEmptyString(name)) {
    return fail(
      'case-invalid',
      `荷载工况的名称必须是非空字符串（实际 ${describeValue(name)}）。`,
      'case.name',
    )
  }
  const rawType = raw['type']
  if (rawType !== undefined && !isNonEmptyString(rawType)) {
    return fail('case-invalid', `荷载工况的 type 必须是字符串（实际 ${describeValue(rawType)}）。`, 'case.type')
  }
  // 注意：`type` / `spec` 缺省时**不填默认值**——更新路径要保留已有工况的类型，
  // 否则"只改荷载"会把一条时程工况静默改回线性静力。
  const rawSpec = raw['spec']
  const rawLoads = raw['loads']
  let loads: { pattern: string; factor?: number }[] | undefined
  if (rawLoads !== undefined) {
    if (!Array.isArray(rawLoads)) {
      return fail('case-invalid', '荷载工况的 loads 必须是数组。', 'case.loads')
    }
    loads = []
    for (let index = 0; index < rawLoads.length; index += 1) {
      const parsed = readCaseLoadRef(rawLoads[index], index)
      if (!parsed.ok) return parsed
      loads.push(parsed.ref)
    }
  }
  const continuesFrom = raw['continuesFrom']
  if (continuesFrom !== undefined && !isNonEmptyString(continuesFrom)) {
    return fail(
      'case-invalid',
      `荷载工况的 continuesFrom 必须是非空工况名（实际 ${describeValue(continuesFrom)}），或整个省略（= 从零）。`,
      'case.continuesFrom',
    )
  }
  return {
    ok: true,
    definition: {
      name: name.trim(),
      ...(rawType === undefined ? {} : { type: rawType }),
      ...(rawSpec === undefined ? {} : { spec: rawSpec }),
      ...(loads === undefined ? {} : { loads }),
      ...(continuesFrom === undefined ? {} : { continuesFrom: continuesFrom.trim() }),
    },
  }
}

/** 一条工况编辑请求。 */
export function caseRequest(service: LoadService, payload: unknown): CaseMutation {
  if (!isRecord(payload)) return fail('request-invalid', '请求体必须是 JSON 对象。', 'body')
  const action = payload['action']
  if (action !== 'create' && action !== 'update' && action !== 'remove') {
    return fail(
      'action-invalid',
      `action=${describeValue(action)} 不受支持；可用值：create / update / remove。`,
      'action',
    )
  }
  const current = currentDocument(service)
  if (!current.ok) return current

  if (action === 'create') {
    const parsed = readCaseDefinition(payload['loadCase'])
    if (!parsed.ok) return parsed
    // 断言说明：`readCaseDefinition` 只保证 name/loads 的形状与取值范围，
    // type/spec 仍是"未知字符串 + 未知对象"（具体类型的参数由校验器逐项检查）。
    // 断言只表示"把已读到的载荷装回 DocumentLoadCase"，不假装 spec 已经验过。
    const definition = {
      type: 'linear-static',
      spec: { type: 'linear-static' },
      ...parsed.definition,
    } as unknown as DocumentLoadCase
    // 校验前置：候选文档不允许引入新的 error（样式悬空、参考工况不存在、
    // 阶数不是正整数、续算类型不合法……全部由 validateProjectDocument 判定）。
    const added = newDocumentErrors(current.document, {
      ...current.document,
      loadCases: [...current.document.loadCases, definition],
    })
    if (added.length > 0) return documentErrorsToFailure(added, 'case-invalid', 'case')
    try {
      let created = definition.name
      service.edit((store) => {
        store.addCase(definition)
        created = definition.name
      })
      return { ok: true, action: 'create', caseName: created }
    } catch (error) {
      const message = messageOf(error)
      return fail('case-invalid', message, caseErrorField(message))
    }
  }

  const caseName = payload['caseName']
  if (!isNonEmptyString(caseName)) {
    return fail(
      'case-invalid',
      `caseName=${describeValue(caseName)} 必须是非空工况名：update / remove 必须指明工况。`,
      'caseName',
    )
  }
  const existing = current.document.loadCases.find((candidate) => candidate.name === caseName)
  if (existing === undefined) {
    return fail('case-missing', `荷载工况 ${JSON.stringify(caseName)} 不存在。`, 'caseName')
  }
  if (action === 'update') {
    const parsed = readCaseDefinition(payload['loadCase'])
    if (!parsed.ok) return parsed
    if (parsed.definition.name !== caseName) {
      return fail(
        'case-invalid',
        `不支持直接改工况名（${JSON.stringify(caseName)} → ${JSON.stringify(parsed.definition.name)}）：` +
          '工况名是组合 / 续算链 / 结果的键，改名必须同时改所有引用。' +
          '请新建一条工况、把引用改过去，再删除旧工况。',
        'case.name',
      )
    }
    // 整体替换必须**保留**请求体没覆盖的字段：工况的类型 / spec / 荷载引用 /
    // 初始条件。只写 name + loads 会把类型静默改回 linear-static——用户只是改了
    // 荷载，却把一条时程工况变成了静力工况。
    const next: DocumentLoadCase = {
      ...existing,
      name: parsed.definition.name,
      type: (parsed.definition.type ?? existing.type) as DocumentLoadCase['type'],
      spec: (parsed.definition.spec ?? existing.spec) as DocumentLoadCase['spec'],
      ...(parsed.definition.loads === undefined
        ? existing.loads === undefined
          ? {}
          : { loads: existing.loads }
        : { loads: parsed.definition.loads }),
      ...(parsed.definition.continuesFrom === undefined
        ? existing.continuesFrom === undefined
          ? {}
          : { continuesFrom: existing.continuesFrom }
        : { continuesFrom: parsed.definition.continuesFrom }),
    } as DocumentLoadCase
    // 同 create：只在候选文档**新增** error 时拒绝（坏文档仍允许修）。
    const added = newDocumentErrors(current.document, {
      ...current.document,
      loadCases: current.document.loadCases.map((candidate) =>
        candidate.name === caseName ? next : candidate,
      ),
    })
    if (added.length > 0) return documentErrorsToFailure(added, 'case-invalid', 'case')
    try {
      let updated = next.name
      service.edit((store) => {
        // updateCase 按旧名字定位；改名由 store 显式拒绝（工况名是引用键）。
        store.updateCase(caseName, { ...next, name: caseName } as DocumentLoadCase)
        updated = next.name
      })
      return { ok: true, action: 'update', caseName: updated }
    } catch (error) {
      const message = messageOf(error)
      return fail('case-invalid', message, caseErrorField(message))
    }
  }
  try {
    service.edit((store) => {
      store.removeCase(caseName)
    })
  } catch (error) {
    const message = messageOf(error)
    const code = message.includes('仍被') && message.includes('引用') ? 'case-in-use' : 'case-invalid'
    return fail(code, message, code === 'case-in-use' ? 'caseName' : caseErrorField(message))
  }
  return { ok: true, action: 'remove', caseName }
}

/** store 的工况错误 → 请求体字段。 */
function caseErrorField(message: string): string {
  if (message.includes('不存在的荷载样式')) return 'case.loads'
  if (message.includes('参与系数')) return 'case.loads'
  if (message.includes('重复引用')) return 'case.loads'
  if (message.includes('loads 不能为空')) return 'case.loads'
  if (message.includes('必须至少引用一个')) return 'case.loads'
  return 'case'
}

/* ─────────────────────────── 施工阶段（阶段序列编辑） ─────────────────────────── */

/**
 * 施工阶段的**编辑端点**（与荷载 / 工况同一分层，HTTP 无关的纯函数）。
 *
 * ```
 * POST /api/struct/stages { action:'add'|'update'|'remove', caseName?, stageName?, stage? }
 * ```
 *
 * ## 为什么需要这个端点
 *
 * 施工阶段是 `staged-construction` 工况的 `spec.stages`（ADR-0024 §1），此前
 * **只有**工况对话框整条替换 `spec` 这一条写入口：AI 想加一个阶段，必须先读整条
 * 工况、再回写完整阶段序列，任何一处抄错都会静默改坏别的阶段。本端点只回答
 * "改第几个阶段"，与编组端点同一粒度。
 *
 * ## 一条命令 = 一步撤销 / 失败零写入
 *
 * 先用 {@link validateProjectDocument} 检查**候选文档**，只有本次编辑**新增**的
 * error 才拒绝；拒绝时 `store.updateCase` / `store.addCase` 根本不会被调用，
 * 文档与撤销栈都不变。校验复用文档校验器而不是在端点里重抄规则：
 * 未知组 / `resolved` 组 / 空组 / 含连接或节点引用的组、构件不存在、跨阶段重复
 * 激活、阶段重名、首阶段为空……都在 `validateProjectDocument` 里。
 *
 * ## 阶段用**名字**寻址
 *
 * 阶段没有实体 id；名字是阶段结果的键（同一工况内唯一）。`update` / `remove`
 * 因此按 `stageName` 定位，改名走 `stage.name`；重名由校验器显式拒绝。
 * 一条 `staged-construction` 工况的阶段序列是唯一缓存槽，文档里出现多条时
 * 与派生同一口径**显式拒绝**，不偷偷改第一条。
 */

/** 阶段编辑动作。 */
export type StageAction = 'add' | 'update' | 'remove'

/** 一条阶段定义（add 的 `stage` / update 的 `stage` 补丁）。 */
interface StageDefinition {
  readonly name: string
  readonly activates?: readonly number[]
  readonly deactivates?: readonly number[]
  readonly activateGroups?: readonly number[]
  readonly deactivateGroups?: readonly number[]
  readonly loads?: readonly { readonly pattern: string; readonly factor?: number }[]
}

/** 一次阶段编辑的结果。 */
export type StageMutation =
  | {
      readonly ok: true
      readonly action: StageAction
      readonly caseName: string
      readonly stageName: string
      /** 编辑后的阶段下标（0 基）；`remove` 返回被删掉的下标。 */
      readonly stageIndex: number
      /** 编辑后的阶段总数。 */
      readonly stageCount: number
      readonly activates: readonly number[]
      readonly deactivates: readonly number[]
      readonly activateGroups: readonly number[]
      readonly deactivateGroups: readonly number[]
      /** 该阶段引用的荷载样式条数。 */
      readonly loadCount: number
      /** add 且文档原先没有施工阶段工况时，是否顺带创建了这条工况。 */
      readonly createdCase: boolean
      readonly notes: readonly string[]
    }
  | { readonly ok: false; readonly error: LoadError }

/**
 * 锁定态拒绝阶段编辑的**唯一文案**（HTTP 层用 422，与编组端点同一约定）。
 *
 * 与编组一样：请求本身完全合法，只是会话当前不可写；文案必须给出解锁路径，
 * 脚本据此区分"参数写坏"与"模型锁"。
 */
export function stageLockedError(): {
  readonly code: 'model-locked'
  readonly message: string
  readonly field: 'document'
} {
  return {
    code: 'model-locked',
    message:
      '模型已锁定：解锁后才能新增 / 修改 / 删除施工阶段。' +
      '请在「模型」页解锁（有结果时会先确认删除结果）；查看与求解不受影响。',
    field: 'document',
  }
}

/** `stage` 允许的键：与 {@link StagedConstructionStage} 一一对应，未知键显式拒绝。 */
const STAGE_FIELDS = [
  'name',
  'activates',
  'deactivates',
  'activateGroups',
  'deactivateGroups',
  'loads',
] as const

/** 阶段数组字段（id 列表）的读取；非数组 / 非正整数在这里给出字段级错误。 */
function readStageIdList(
  raw: unknown,
  field: 'activates' | 'deactivates' | 'activateGroups' | 'deactivateGroups',
): { readonly ok: true; readonly ids: readonly number[] | undefined } | { readonly ok: false; readonly error: LoadError } {
  if (raw === undefined) return { ok: true, ids: undefined }
  if (!Array.isArray(raw)) {
    return fail(
      'stage-field-invalid',
      `stage.${field} 必须是正整数数组（实际 ${describeValue(raw)}）。` +
        '空数组 = 清空该字段；省略 = 保持原值。',
      `stage.${field}`,
    )
  }
  for (const [index, value] of raw.entries()) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
      const label =
        field === 'activateGroups' || field === 'deactivateGroups' ? '编组 id' : '构件 id'
      return fail(
        'stage-field-invalid',
        `stage.${field}[${index}]=${describeValue(value)} 必须是正整数的${label}。` +
          '阶段只按文档里真实存在的 id 引用；名字请先查 struct.list_groups。',
        `stage.${field}`,
      )
    }
  }
  // 断言说明：上面逐项校验了"正整数"，数组元素类型因此可安全收窄为 number。
  return { ok: true, ids: raw as readonly number[] }
}

/** 阶段定义 / 补丁的解析。`update` 允许只给要改的键，缺键由调用方保留原值。 */
function readStageDefinition(
  raw: unknown,
  mode: 'add' | 'update',
  previous?: StagedConstructionStage,
):
  | { readonly ok: true; readonly definition: StageDefinition }
  | { readonly ok: false; readonly error: LoadError } {
  if (!isRecord(raw)) {
    return fail(
      'stage-invalid',
      `缺少 stage 对象（实际 ${describeValue(raw)}）：请形如 ` +
        '{"name":"第 1 阶段","activates":[1,2],"activateGroups":[3],"loads":[{"pattern":"恒载","factor":1}]}。',
      'stage',
    )
  }
  const unknownKeys = Object.keys(raw).filter(
    (key) => !(STAGE_FIELDS as readonly string[]).includes(key),
  )
  if (unknownKeys.length > 0) {
    return fail(
      'stage-invalid',
      `stage 含未知字段 ${unknownKeys.map((key) => JSON.stringify(key)).join('、')}；` +
        `只接受 ${STAGE_FIELDS.join(' / ')}。`,
      'stage',
    )
  }
  const rawName = raw['name']
  const name = rawName === undefined ? previous?.name : rawName
  if (typeof name !== 'string' || name.trim() === '') {
    return fail(
      'stage-name-invalid',
      mode === 'add'
        ? `stage.name 必须是非空字符串（实际 ${describeValue(name)}）；阶段名是阶段结果的键。`
        : `stage.name=${describeValue(name)} 非法：改名必须是非空字符串；省略 = 不改名。`,
      'stage.name',
    )
  }
  const activates = readStageIdList(raw['activates'], 'activates')
  if (!activates.ok) return activates
  const deactivates = readStageIdList(raw['deactivates'], 'deactivates')
  if (!deactivates.ok) return deactivates
  const activateGroups = readStageIdList(raw['activateGroups'], 'activateGroups')
  if (!activateGroups.ok) return activateGroups
  const deactivateGroups = readStageIdList(raw['deactivateGroups'], 'deactivateGroups')
  if (!deactivateGroups.ok) return deactivateGroups

  let loads: StageDefinition['loads']
  const rawLoads = raw['loads']
  if (rawLoads !== undefined) {
    if (!Array.isArray(rawLoads)) {
      return fail(
        'stage-field-invalid',
        `stage.loads 必须是荷载样式引用数组（实际 ${describeValue(rawLoads)}）；空数组 = 清空本阶段荷载引用。`,
        'stage.loads',
      )
    }
    const refs: { pattern: string; factor?: number }[] = []
    for (const [index, entry] of rawLoads.entries()) {
      const parsed = readCaseLoadRef(entry, index)
      if (!parsed.ok) {
        return fail(parsed.error.code, parsed.error.message.replace('case.loads', 'stage.loads'), 'stage.loads')
      }
      refs.push(parsed.ref)
    }
    loads = refs
  }

  return {
    ok: true,
    definition: {
      name: name.trim(),
      ...(activates.ids === undefined ? {} : { activates: activates.ids }),
      ...(deactivates.ids === undefined ? {} : { deactivates: deactivates.ids }),
      ...(activateGroups.ids === undefined ? {} : { activateGroups: activateGroups.ids }),
      ...(deactivateGroups.ids === undefined ? {} : { deactivateGroups: deactivateGroups.ids }),
      ...(loads === undefined ? {} : { loads }),
    },
  }
}

/** 当前文档里的一条施工阶段工况（含规范化后的阶段序列）。 */
interface StagedCaseRef {
  readonly name: string
  readonly stages: readonly StagedConstructionStage[]
  readonly loadCase: DocumentLoadCase
}

/**
 * 读出全部 `staged-construction` 工况。
 *
 * `spec.stages` 不是数组时显式失败：静默当空数组再写回去，会把一条坏工况
 * "修"成只剩本次新增的阶段，丢掉用户原来的阶段序列。
 */
function stagedCaseRefs(
  document: ProjectDocument,
):
  | { readonly ok: true; readonly cases: readonly StagedCaseRef[] }
  | { readonly ok: false; readonly error: LoadError } {
  const cases: StagedCaseRef[] = []
  // 畸形文档（`loadCases` 不是数组）按"没有阶段工况"处理：本函数负责把可编辑的
  // 部分改好，不在读清单时抛 TypeError；真正的坏形状由文档校验器报。
  const loadCases: readonly DocumentLoadCase[] = Array.isArray(document.loadCases)
    ? document.loadCases
    : []
  for (const loadCase of loadCases) {
    if (loadCase.type !== 'staged-construction') continue
    const spec: unknown = loadCase.spec
    if (!isRecord(spec)) {
      return fail(
        'case-invalid',
        `施工阶段工况 ${JSON.stringify(loadCase.name)} 的 spec 不是对象（实际 ${describeValue(spec)}）；` +
          '文档已损坏，请先在工况对话框修复。',
        'caseName',
      )
    }
    const rawStages: unknown = spec['stages']
    if (!Array.isArray(rawStages)) {
      return fail(
        'case-invalid',
        `施工阶段工况 ${JSON.stringify(loadCase.name)} 的 spec.stages 必须是数组（实际 ${describeValue(rawStages)}）；` +
          '文档已损坏，请先在工况对话框修复。',
        'caseName',
      )
    }
    // 断言说明：这里只把已确认是数组的阶段序列收窄成契约类型；每个阶段的字段
    // 形状由 validateProjectDocument 在写入口前检查（本端点不重写第二套规则）。
    cases.push({
      name: loadCase.name,
      stages: rawStages as readonly StagedConstructionStage[],
      loadCase,
    })
  }
  return { ok: true, cases }
}

/** 选择目标施工阶段工况；`caseName` 省略时只在唯一一条时自动选中。 */
function resolveStagedCase(
  document: ProjectDocument,
  requestedCaseName: string | undefined,
):
  | { readonly ok: true; readonly stagedCase: StagedCaseRef | undefined }
  | { readonly ok: false; readonly error: LoadError } {
  const refs = stagedCaseRefs(document)
  if (!refs.ok) return refs
  const loadCases: readonly DocumentLoadCase[] = Array.isArray(document.loadCases)
    ? document.loadCases
    : []
  if (requestedCaseName !== undefined) {
    const loadCase = loadCases.find((candidate) => candidate.name === requestedCaseName)
    if (loadCase === undefined) {
      return fail(
        'case-missing',
        `荷载工况 ${JSON.stringify(requestedCaseName)} 不存在。` +
          `可用施工阶段工况：${refs.cases.map((item) => JSON.stringify(item.name)).join('、') || '（没有）'}。`,
        'caseName',
      )
    }
    if (loadCase.type !== 'staged-construction') {
      return fail(
        'case-not-staged',
        `荷载工况 ${JSON.stringify(requestedCaseName)} 的类型是 ${JSON.stringify(loadCase.type)}，不是施工阶段（staged-construction）。` +
          '阶段只能加在施工阶段工况上；其它类型的 spec 不包含阶段序列。',
        'caseName',
      )
    }
    const stagedCase = refs.cases.find((candidate) => candidate.name === requestedCaseName)
    if (stagedCase === undefined) {
      return fail(
        'case-invalid',
        `施工阶段工况 ${JSON.stringify(requestedCaseName)} 的 spec.stages 读不出来；请先在工况对话框修复。`,
        'caseName',
      )
    }
    return { ok: true, stagedCase }
  }
  if (refs.cases.length === 0) return { ok: true, stagedCase: undefined }
  if (refs.cases.length > 1) {
    return fail(
      'staged-multiple-cases',
      `文档有 ${refs.cases.length} 条施工阶段工况（${refs.cases
        .map((item) => JSON.stringify(item.name))
        .join('、')}）；一次阶段化运行只能对应一条阶段序列（阶段末状态是唯一的缓存槽）。` +
        '请用 caseName 指定改哪一条，并把其余合并 / 删除。',
      'caseName',
    )
  }
  return { ok: true, stagedCase: refs.cases[0] }
}

/** 用新的阶段序列替换一条施工阶段工况的 spec。 */
function withStageSpec(
  document: ProjectDocument,
  caseName: string,
  stages: readonly StagedConstructionStage[],
): ProjectDocument {
  const loadCases: readonly DocumentLoadCase[] = Array.isArray(document.loadCases)
    ? document.loadCases
    : []
  return {
    ...document,
    loadCases: loadCases.map((loadCase) =>
      loadCase.name === caseName
        ? // 断言说明：Only 这条被替换的工况原本就是 `staged-construction`（调用方已
          // 由 resolveStagedCase 确认）；spec 的其余键（当前只有 type）保持不变。
          ({ ...loadCase, spec: { type: 'staged-construction', stages } } as DocumentLoadCase)
        : loadCase,
    ),
  }
}

/** 把新增的阶段 / 工况 error 折成一条可操作错误；`stage-*` 指到 stage 字段。 */
function stageErrorsToFailure(issues: readonly DocumentIssue[]): { readonly ok: false; readonly error: LoadError } {
  const first = issues[0]
  const message =
    issues.length === 1
      ? first === undefined
        ? '文档校验拒绝了这次阶段编辑，但没有给出原因。'
        : `${first.message}（${first.code}）`
      : '文档校验拒绝了这次阶段编辑（' +
        String(issues.length) +
        ' 项问题）：\n' +
        issues.map((issue) => `- [${issue.code}] ${issue.message}`).join('\n')
  const field =
    first === undefined
      ? 'stage'
      : first.code.startsWith('stage-')
        ? 'stage'
        : fieldOfDocumentIssue(first)
  return fail('stage-invalid', message, field)
}

/** 阶段成功结果的公共投影。 */
function stageSuccess(
  action: StageAction,
  caseName: string,
  stages: readonly StagedConstructionStage[],
  stageIndex: number,
  createdCase: boolean,
  notes: readonly string[],
): StageMutation {
  const stage = stages[stageIndex]
  return {
    ok: true,
    action,
    caseName,
    stageName: stage?.name ?? '',
    stageIndex,
    stageCount: stages.length,
    activates: stage?.activates ?? [],
    deactivates: stage?.deactivates ?? [],
    activateGroups: stage?.activateGroups ?? [],
    deactivateGroups: stage?.deactivateGroups ?? [],
    loadCount: stage?.loads?.length ?? 0,
    createdCase,
    notes,
  }
}

/** 一条施工阶段编辑请求。 */
export function stageRequest(service: LoadService, payload: unknown): StageMutation {
  if (!isRecord(payload)) return fail('request-invalid', '请求体必须是 JSON 对象。', 'body')
  const action = payload['action']
  if (action !== 'add' && action !== 'update' && action !== 'remove') {
    return fail(
      'action-invalid',
      `action=${describeValue(action)} 不受支持；可用值：add / update / remove。`,
      'action',
    )
  }
  const current = currentDocument(service)
  if (!current.ok) return current
  const document = current.document

  const rawCaseName = payload['caseName']
  if (rawCaseName !== undefined && !isNonEmptyString(rawCaseName)) {
    return fail(
      'case-invalid',
      `caseName=${describeValue(rawCaseName)} 必须是非空工况名（或省略：文档里只有一条施工阶段工况时自动选中）。`,
      'caseName',
    )
  }
  const caseName = typeof rawCaseName === 'string' ? rawCaseName.trim() : undefined

  if (action === 'add') {
    const parsed = readStageDefinition(payload['stage'], 'add')
    if (!parsed.ok) return parsed
    const resolved = resolveStagedCase(document, caseName)
    if (!resolved.ok) return resolved
    const stagedCase = resolved.stagedCase
    const stage: StagedConstructionStage = {
      ...parsed.definition,
    } as StagedConstructionStage

    if (stagedCase === undefined) {
      // 文档还没有施工阶段工况：add 顺带创建一条，阶段就是这个序列的第一项。
      const newCaseName = caseName ?? '施工阶段'
      const existingCases: readonly DocumentLoadCase[] = Array.isArray(document.loadCases)
        ? document.loadCases
        : []
      if (existingCases.some((candidate) => candidate.name === newCaseName)) {
        return fail(
          'case-invalid',
          `工况名 ${JSON.stringify(newCaseName)} 已存在但不是施工阶段工况；` +
            '请用 caseName 指定一个新的工况名，或先把那条工况改造成 staged-construction。',
          'caseName',
        )
      }
      const definition = {
        name: newCaseName,
        type: 'staged-construction',
        spec: { type: 'staged-construction', stages: [stage] },
      } as DocumentLoadCase
      const added = newDocumentErrors(document, {
        ...document,
        loadCases: [...existingCases, definition],
      })
      if (added.length > 0) return stageErrorsToFailure(added)
      try {
        service.edit((store) => {
          store.addCase(definition)
        })
      } catch (error) {
        const message = messageOf(error)
        return fail('stage-invalid', message, caseErrorField(message))
      }
      return stageSuccess('add', newCaseName, [stage], 0, true, [
        `已新建施工阶段工况「${newCaseName}」并写入第 1 个阶段「${stage.name}」` +
          '（一条命令 = 一步撤销）',
      ])
    }

    for (const [index, existing] of stagedCase.stages.entries()) {
      if (existing?.name === stage.name) {
        return fail(
          'stage-name-duplicate',
          `施工阶段工况 ${JSON.stringify(stagedCase.name)} 已有同名阶段 ${JSON.stringify(stage.name)}` +
            `（第 ${index + 1} 个）；阶段名是阶段结果的键，必须唯一。` +
            '要改已有阶段请用 update（stageName + stage.name），不要重复 add。',
          'stage.name',
        )
      }
    }
    const nextStages = [...stagedCase.stages, stage]
    const candidate = withStageSpec(document, stagedCase.name, nextStages)
    const added = newDocumentErrors(document, candidate)
    if (added.length > 0) return stageErrorsToFailure(added)
    try {
      service.edit((store) => {
        store.updateCase(
          stagedCase.name,
          // 断言说明：existing 由 stagedCaseRefs 确认是 staged-construction；只替换 spec。
          { ...stagedCase.loadCase, spec: { type: 'staged-construction', stages: nextStages } } as DocumentLoadCase,
        )
      })
    } catch (error) {
      return fail('stage-invalid', messageOf(error), 'stage')
    }
    return stageSuccess('add', stagedCase.name, nextStages, nextStages.length - 1, false, [
      `已在施工阶段工况「${stagedCase.name}」末尾新增阶段「${stage.name}」` +
        `（共 ${nextStages.length} 个阶段；一条命令 = 一步撤销）`,
    ])
  }

  const rawStageName = payload['stageName']
  if (!isNonEmptyString(rawStageName)) {
    return fail(
      'stage-name-invalid',
      `stageName=${describeValue(rawStageName)} 必须是非空阶段名：update / remove 必须指明阶段。` +
        '阶段名可用 struct.list_groups 查到。',
      'stageName',
    )
  }
  const stageName = rawStageName.trim()
  const resolved = resolveStagedCase(document, caseName)
  if (!resolved.ok) return resolved
  const stagedCase = resolved.stagedCase
  if (stagedCase === undefined) {
    return fail(
      'case-not-staged',
      '当前文档没有施工阶段工况（staged-construction）：没有可修改 / 删除的阶段。' +
        '请先用 struct.add_stage 新建一条施工阶段工况。',
      'caseName',
    )
  }
  const indexes: number[] = []
  for (const [index, stage] of stagedCase.stages.entries()) {
    if (stage?.name === stageName) indexes.push(index)
  }
  const matched = indexes[0]
  if (matched === undefined) {
    const available = stagedCase.stages
      .map((stage, index) => `${index + 1}. ${JSON.stringify(stage?.name ?? '')}`)
      .join('、')
    return fail(
      'stage-missing',
      `施工阶段工况 ${JSON.stringify(stagedCase.name)} 里没有名为 ${JSON.stringify(stageName)} 的阶段。` +
        `现有阶段：${available || '（没有）'}。`,
      'stageName',
    )
  }
  if (indexes.length > 1) {
    return fail(
      'stage-name-duplicate',
      `施工阶段工况 ${JSON.stringify(stagedCase.name)} 里有 ${indexes.length} 个同名阶段 ${JSON.stringify(stageName)}；` +
        '无法确定改哪一个。阶段重名是文档错误，请先在工况对话框改名。',
      'stageName',
    )
  }
  const previous = stagedCase.stages[matched]
  if (previous === undefined) {
    return fail('stage-missing', `阶段 ${JSON.stringify(stageName)} 读不出来；请刷新后重试。`, 'stageName')
  }

  if (action === 'remove') {
    if (stagedCase.stages.length === 1) {
      return fail(
        'stage-last-cannot-remove',
        `施工阶段工况 ${JSON.stringify(stagedCase.name)} 只剩阶段 ${JSON.stringify(stageName)}；` +
          '删掉它会让阶段序列为空（staged-empty，派生会显式拒绝）。' +
          '要取消阶段化，请删除整条施工阶段工况（工况对话框），而不是删最后一个阶段。',
        'stageName',
      )
    }
    const nextStages = stagedCase.stages.filter((_stage, index) => index !== matched)
    const candidate = withStageSpec(document, stagedCase.name, nextStages)
    const added = newDocumentErrors(document, candidate)
    if (added.length > 0) return stageErrorsToFailure(added)
    try {
      service.edit((store) => {
        store.updateCase(
          stagedCase.name,
          { ...stagedCase.loadCase, spec: { type: 'staged-construction', stages: nextStages } } as DocumentLoadCase,
        )
      })
    } catch (error) {
      return fail('stage-invalid', messageOf(error), 'stage')
    }
    return {
      ok: true,
      action: 'remove',
      caseName: stagedCase.name,
      stageName,
      stageIndex: matched,
      stageCount: nextStages.length,
      activates: previous.activates ?? [],
      deactivates: previous.deactivates ?? [],
      activateGroups: previous.activateGroups ?? [],
      deactivateGroups: previous.deactivateGroups ?? [],
      loadCount: previous.loads?.length ?? 0,
      createdCase: false,
      notes: [
        `已从施工阶段工况「${stagedCase.name}」删除阶段「${stageName}」` +
          `（剩 ${nextStages.length} 个阶段；一条命令 = 一步撤销）`,
      ],
    }
  }

  // update：缺键保持原值（补丁语义），数组 / loads 一旦给出就是完整替换。
  const parsed = readStageDefinition(payload['stage'], 'update', previous)
  if (!parsed.ok) return parsed
  const merged = { ...previous } as Record<string, unknown>
  merged['name'] = parsed.definition.name
  for (const key of ['activates', 'deactivates', 'activateGroups', 'deactivateGroups', 'loads'] as const) {
    const value = parsed.definition[key]
    if (value !== undefined) merged[key] = value
  }
  // 断言说明：merged 的每个字段来自"已确认形状的补丁"或原阶段；语义合法性
  // 由下方候选文档校验判定，不在端点里重复规则。
  const nextStage = merged as unknown as StagedConstructionStage
  for (const [index, existing] of stagedCase.stages.entries()) {
    if (index !== matched && existing?.name === nextStage.name) {
      return fail(
        'stage-name-duplicate',
        `改名失败：施工阶段工况 ${JSON.stringify(stagedCase.name)} 的第 ${index + 1} 个阶段已经叫 ` +
          `${JSON.stringify(nextStage.name)}；阶段名必须唯一。`,
        'stage.name',
      )
    }
  }
  const nextStages = stagedCase.stages.map((stage, index) => (index === matched ? nextStage : stage))
  const candidate = withStageSpec(document, stagedCase.name, nextStages)
  const added = newDocumentErrors(document, candidate)
  if (added.length > 0) return stageErrorsToFailure(added)
  try {
    service.edit((store) => {
      store.updateCase(
        stagedCase.name,
        { ...stagedCase.loadCase, spec: { type: 'staged-construction', stages: nextStages } } as DocumentLoadCase,
      )
    })
  } catch (error) {
    return fail('stage-invalid', messageOf(error), 'stage')
  }
  return stageSuccess('update', stagedCase.name, nextStages, matched, false, [
    `已修改施工阶段工况「${stagedCase.name}」的阶段「${nextStage.name}」` +
      '（一条命令 = 一步撤销）',
  ])
}

/** 解析组合定义（名称 + 数学种类 + 规范类别 + 工况系数对象）。 */
function readCombinationDefinition(
  raw: unknown,
):
  | {
      readonly ok: true
      readonly definition: {
        name: string
        kind: CombinationKind
        category?: CombinationCategory
        factors: Readonly<Record<string, number>>
      }
    }
  | { readonly ok: false; readonly error: LoadError } {
  if (!isRecord(raw)) {
    return fail(
      'combination-invalid',
      `缺少 combination 对象（实际 ${describeValue(raw)}）：请求体应形如 ` +
        '{"action":"create","combination":{"name":"基本组合","kind":"linear-add",' +
        '"factors":{"恒载":1.2,"风载":1.4}}}。',
      'combination',
    )
  }
  const name = raw['name']
  if (!isNonEmptyString(name)) {
    return fail(
      'combination-invalid',
      `荷载组合的名称必须是非空字符串（实际 ${describeValue(name)}）。`,
      'combination.name',
    )
  }
  const kind = raw['kind']
  if (typeof kind !== 'string' || !(COMBINATION_KINDS as readonly string[]).includes(kind)) {
    return fail(
      'combination-invalid',
      `荷载组合的种类 kind=${describeValue(kind)} 不受支持；` +
        `可用值：${COMBINATION_KINDS.join(' / ')}（v4 的种类是数学种类，不是规范的"基本 / 标准"分类）。`,
      'combination.kind',
    )
  }
  // 规范类别是 P3 新增的**可选**字段（缺省 = 未分类，不猜成 other）。
  // 给了就必须是已登记的值：规范插件按它分派条文，自由文本会变成互不认识的类别。
  const rawCategory = raw['category']
  if (rawCategory !== undefined && !isCombinationCategory(rawCategory)) {
    return fail(
      'combination-invalid',
      `荷载组合的规范类别 category=${describeValue(rawCategory)} 不受支持；` +
        `可用值：${COMBINATION_CATEGORIES.join(' / ')}。` +
        '不声明类别请省略该字段（= 未分类），不要写空字符串。',
      'combination.category',
    )
  }
  const factors = raw['factors']
  if (!isRecord(factors)) {
    return fail(
      'combination-invalid',
      '荷载组合的 factors 必须是"工况名 → 系数"的对象（例如 {"恒载": 1.2, "风载": 1.4}）。',
      'combination.factors',
    )
  }
  const entries = Object.entries(factors)
  if (entries.length === 0) {
    return fail(
      'combination-invalid',
      '荷载组合必须至少有一个工况分项（factors 不能为空）。',
      'combination.factors',
    )
  }
  const parsedFactors: Record<string, number> = {}
  for (const [caseName, factor] of entries) {
    const field = `combination.factors[${JSON.stringify(caseName)}]`
    if (caseName.trim().length === 0) {
      return fail('combination-invalid', 'combination.factors 含空工况名。', field)
    }
    if (typeof factor !== 'number' || !Number.isFinite(factor)) {
      return fail(
        'combination-invalid',
        `${field}=${describeValue(factor)} 必须是有限数值。`,
        field,
      )
    }
    parsedFactors[caseName] = factor
  }
  return {
    ok: true,
    definition: {
      name: name.trim(),
      kind: kind as CombinationKind,
      ...(rawCategory === undefined ? {} : { category: rawCategory }),
      factors: parsedFactors,
    },
  }
}

/** 一条组合编辑请求。 */
export function combinationRequest(service: LoadService, payload: unknown): CombinationMutation {
  if (!isRecord(payload)) return fail('request-invalid', '请求体必须是 JSON 对象。', 'body')
  const action = payload['action']
  if (action !== 'create' && action !== 'update' && action !== 'remove') {
    return fail(
      'action-invalid',
      `action=${describeValue(action)} 不受支持；可用值：create / update / remove。`,
      'action',
    )
  }
  const current = currentDocument(service)
  if (!current.ok) return current
  if (action === 'create') {
    const parsed = readCombinationDefinition(payload['combination'])
    if (!parsed.ok) return parsed
    // 校验前置：`linear-add` 引用非线性 / 时程工况是 **error**（ADR-0024 §4），
    // 由 validateProjectDocument 判定；这里只比较是否**新增**了 error。
    const added = newDocumentErrors(current.document, {
      ...current.document,
      loadCombinations: [...current.document.loadCombinations, parsed.definition],
    })
    if (added.length > 0) return documentErrorsToFailure(added, 'combination-invalid', 'combination')
    try {
      service.edit((store) => {
        store.addCombination(parsed.definition)
      })
    } catch (error) {
      return fail('combination-invalid', messageOf(error), 'combination')
    }
    return { ok: true, action: 'create', combinationName: parsed.definition.name }
  }
  const combinationName = payload['combinationName']
  if (!isNonEmptyString(combinationName)) {
    return fail(
      'combination-invalid',
      `combinationName=${describeValue(combinationName)} 必须是非空组合名：update / remove 必须指明组合。`,
      'combinationName',
    )
  }
  if (
    current.document.loadCombinations.every(
      (candidate) => candidate.name !== combinationName,
    )
  ) {
    return fail(
      'combination-missing',
      `荷载组合 ${JSON.stringify(combinationName)} 不存在。`,
      'combinationName',
    )
  }
  if (action === 'update') {
    const parsed = readCombinationDefinition(payload['combination'])
    if (!parsed.ok) return parsed
    const added = newDocumentErrors(current.document, {
      ...current.document,
      loadCombinations: current.document.loadCombinations.map((candidate) =>
        candidate.name === combinationName ? parsed.definition : candidate,
      ),
    })
    if (added.length > 0) return documentErrorsToFailure(added, 'combination-invalid', 'combination')
    try {
      service.edit((store) => {
        store.updateCombination(combinationName, parsed.definition)
      })
    } catch (error) {
      return fail('combination-invalid', messageOf(error), 'combination')
    }
    return { ok: true, action: 'update', combinationName: parsed.definition.name }
  }
  try {
    service.edit((store) => {
      store.removeCombination(combinationName)
    })
  } catch (error) {
    return fail('combination-invalid', messageOf(error), 'combination')
  }
  return { ok: true, action: 'remove', combinationName }
}
