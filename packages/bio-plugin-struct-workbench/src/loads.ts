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

import { LOAD_CASE_KINDS } from '@zhuoju36/bio-struct-analysis'
import type { Load, LoadCaseKind, LoadPattern, ProjectDocument } from '@zhuoju36/bio-struct-analysis'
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
