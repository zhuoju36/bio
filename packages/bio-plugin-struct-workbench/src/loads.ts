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
  StructSpecializationRegistry,
  validateProjectDocument,
} from '@zhuoju36/bio-struct-analysis'
import type {
  CombinationCategory,
  CombinationKind,
  DocumentIssue,
  DocumentLoadCase,
  Load,
  LoadCaseKind,
  LoadPattern,
  ProjectDocument,
} from '@zhuoju36/bio-struct-analysis'
import type { StructModelStore } from '@zhuoju36/bio-struct-model'

/**
 * 本模块**真正用到**的服务面（`ctx.structAnalysis` 与测试替身都满足）。
 *
 * 与 `definitions.ts` 同一个理由：端点只关心"读文档 / 走一次可撤销编辑"两件事，
 * 依赖整张服务面会让测试必须伪造三十个用不到的方法。
 */
export interface LoadService {
  /** 当前文档（深副本）。未打开时抛可操作错误。 */
  document(): ProjectDocument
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
  readonly patterns: readonly LoadPattern[]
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
  if (message.includes('dtUniform')) return `${fallback}.dtUniform`
  if (message.includes('dtGradient')) return `${fallback}.dtGradient`
  if (message.includes('alpha=')) return `${fallback}.alpha`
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
  const document = service.document()
  return { patterns: document.patterns }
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

/** 一条荷载编辑请求。 */
export function loadsRequest(service: LoadService, payload: unknown): LoadMutation {
  if (!isRecord(payload)) {
    return fail('request-invalid', '请求体必须是 JSON 对象。', 'body')
  }
  const action = payload['action']
  if (action !== 'add' && action !== 'update' && action !== 'remove') {
    return fail(
      'action-invalid',
      `action=${describeValue(action)} 不受支持；可用值：add / update / remove。`,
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

/* ─────────────────────────── 荷载样式 ─────────────────────────── */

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
