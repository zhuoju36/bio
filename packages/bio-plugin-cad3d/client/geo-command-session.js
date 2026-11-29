/**
 * 命令选择会话（P242 C0 + P249 C1）：`awaitSelection` 交互阶段 + 统一的选择元数据。
 *
 * 背景：P200 以来「删除 / 隐藏 / 隔离 / 移动点」靠命令表的 `enabled()` 拦无选择。
 * 这符合“按钮不可点”的旧习惯，却不符合 Rhino/AutoCAD 的命令语义——命令本身
 * 先启动，再在命令行提示“选择要删除的对象”。结果是：用户必须先选对象、再找
 * 按钮，命令入口与选择入口被强行绑定。
 *
 * 本模块把“选择”从**可用性**里拆出来：
 *  - 命令表用 `selection` 描述“这条命令需要什么对象”（类型 / 数量 / 是否可编辑 /
 *    可选的对象属性 `check`），不再把它写进 `enabled`；
 *  - 命令执行时若当前选择已满足 → 直接跑原动作（预选直接执行）；
 *  - 否则进入 `awaitSelection` 会话：点选 / 框选 / Shift 加 / Ctrl 减，
 *    Enter 完成、Esc 取消；Esc 只恢复原选择，不写文档（零写入）；
 *  - 完成时把选中 id 写回会话选择，再调用原动作——原动作（删除/隐藏/隔离/
 *    移动/编组/移层…）的语义与“一条 undo”都不改，命令层只多了一段选择前置。
 *
 * 分工：本文件是**纯状态机 + 纯校验**，不 import three/DOM；视口点击、dock 提示
 * 与 `geoSession` 都通过注入接口拿到，因此可以在 Node 里直接断言决策点。
 */

import { GEO_KIND_LABELS, effectiveGeoStyle, findObject } from './geo-model.js'

/** 选择元数据缺省标签（命令没写 label 时的兜底）。 */
const DEFAULT_SELECTION_LABEL = '对象'

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value !== ''
}

/** id 列表规范化：只留非空字符串，去重并保持首次出现顺序。 */
export function normalizeSelectionIds(ids) {
  if (!Array.isArray(ids)) return []
  const seen = new Set()
  const result = []
  for (const id of ids) {
    if (typeof id !== 'string' || id === '' || seen.has(id)) continue
    seen.add(id)
    result.push(id)
  }
  return result
}

/**
 * 规范化命令的 `selection` 元数据。
 *
 * 对畸形输入（缺字段 / null / NaN / 负数 / max<min）只回落默认值，不抛异常：
 * 命令表是插件自己的常量，但验收脚本/宿主可能传半份对象，选择阶段不该 TypeError。
 *
 * C1 追加可选的 `check(state, object)`：类型 / 数量 / 可编辑描述不了的**对象属性**
 * 闸门（编组要求“对象真的有组”、变换要求“不是标注对象”）由命令自己给一句
 * 可操作原因。非函数一律按“没有 check”处理，选择阶段不会因为半份元数据
 * 抛 TypeError。
 *
 * @param {unknown} spec
 * @returns {{min:number, max:number, kinds:string[]|null, label:string,
 *   action:string, editable:boolean, check:Function|null}}
 */
export function normalizeSelectionSpec(spec) {
  const source = isRecord(spec) ? spec : {}
  const minRaw = Number(source.min)
  const min = Number.isFinite(minRaw) && minRaw >= 1 ? Math.floor(minRaw) : 1
  const maxRaw = Number(source.max)
  let max =
    Number.isFinite(maxRaw) && maxRaw >= min ? Math.floor(maxRaw) : Number.POSITIVE_INFINITY
  if (maxRaw === 0) max = Number.POSITIVE_INFINITY
  const kinds = Array.isArray(source.kinds)
    ? source.kinds.filter((kind) => isNonEmptyString(kind))
    : []
  return {
    min,
    max,
    kinds: kinds.length === 0 ? null : [...new Set(kinds)],
    label: isNonEmptyString(source.label) ? source.label : DEFAULT_SELECTION_LABEL,
    action: isNonEmptyString(source.action) ? source.action : '编辑',
    editable: source.editable !== false,
    check: typeof source.check === 'function' ? source.check : null,
  }
}

function kindLabel(kind) {
  return GEO_KIND_LABELS[kind] ?? (typeof kind === 'string' && kind !== '' ? kind : '对象')
}

/**
 * 单个候选 id 是否满足元数据（存在 / 类型 / 可编辑 / 命令自定义属性），返回可操作
 * 原因或 null。
 *
 * 与 {@link selectionSpecReason} 分开是因为点选/框选要**逐个**筛候选：框选里
 * 混进一个圆，不应该让整次框选失败，只把它排除并报数。
 *
 * @param {object} state 几何会话快照
 * @param {unknown} id
 * @param {unknown} spec
 * @returns {string|null}
 */
export function selectionObjectReason(state, id, spec) {
  const normalized = normalizeSelectionSpec(spec)
  if (typeof id !== 'string' || id === '') return '选择里出现了空的 id。'
  const object = findObject(state?.document, id)
  if (object === undefined || object === null) {
    return `选中的 ${id} 已不存在，请重新选择。`
  }
  if (normalized.kinds !== null && !normalized.kinds.includes(object.kind)) {
    return (
      `选中的 ${id} 是${kindLabel(object.kind)}，不是${normalized.label}；` +
      `请重新选择${normalized.label}。`
    )
  }
  if (normalized.editable) {
    const style = effectiveGeoStyle(state?.document, object)
    if (style.visible !== true) return `选中的 ${id} 已隐藏，不能${normalized.action}。`
    if (style.locked === true) {
      return `选中的 ${id} 在锁定图层上，不能${normalized.action}。`
    }
  }
  if (normalized.check !== null) {
    let custom = null
    try {
      custom = normalized.check(state, object)
    } catch {
      // 命令的判断函数坏掉时不能把会话卡死：按“不符合”处理并给可操作原因。
      custom = `选中的 ${id} 无法校验，请重新选择${normalized.label}。`
    }
    if (typeof custom === 'string' && custom !== '') return custom
  }
  return null
}

/**
 * “当前选择是否满足命令要求”：满足返回 null，否则返回**可操作**的中文原因。
 *
 * 这是 `awaitSelection` 与预选直接执行共用的一份判定：命令执行前用它决定走
 * 哪条路，Enter 完成时再用它做最后一道闸门——两处口径不能分叉。
 *
 * @param {object} state 几何会话快照
 * @param {unknown} ids 候选选择（按选择顺序）
 * @param {unknown} spec 命令的 `selection` 元数据
 * @returns {string|null}
 */
export function selectionSpecReason(state, ids, spec) {
  const normalized = normalizeSelectionSpec(spec)
  const list = normalizeSelectionIds(ids)
  if (list.length === 0) return `请选择${normalized.label}。`
  if (list.length < normalized.min) {
    return (
      `至少选择 ${normalized.min} 个${normalized.label}` +
      `（当前 ${list.length} 个）。`
    )
  }
  if (list.length > normalized.max) {
    return (
      `最多选择 ${normalized.max} 个${normalized.label}` +
      `（当前 ${list.length} 个）。`
    )
  }
  for (const id of list) {
    const reason = selectionObjectReason(state, id, normalized)
    if (reason !== null) return reason
  }
  return null
}

/** 数量要求的短语：`至少 1 个` / `需 1 个` / `需 2–3 个`。 */
export function formatSelectionRequirement(spec) {
  const normalized = normalizeSelectionSpec(spec)
  if (normalized.max === Number.POSITIVE_INFINITY) return `至少 ${normalized.min} 个`
  if (normalized.max === normalized.min) return `需 ${normalized.min} 个`
  return `需 ${normalized.min}–${normalized.max} 个`
}

/**
 * dock 提示行文案（与视口窄条共用同一句话，避免两处提示漂移）。
 *
 * @param {unknown} spec
 * @param {number} count
 * @param {{title?:string, error?:string}} [options]
 */
export function selectionPromptText(spec, count, options = {}) {
  const normalized = normalizeSelectionSpec(spec)
  const title = typeof options.title === 'string' && options.title !== '' ? options.title : ''
  const prefix = title === '' ? '' : `${title}：`
  const error = typeof options.error === 'string' ? options.error : ''
  if (error !== '') return `${prefix}${error}`
  const total = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0
  return (
    `${prefix}请选择${normalized.label}` +
    `（${formatSelectionRequirement(normalized)}，已选 ${total} 个）— ` +
    '点选/框选，Shift 加选、Ctrl 减选；Enter 完成，Esc 取消'
  )
}

/** 焦点在输入框/对话框里时，键盘属于文本编辑，选择快捷键不抢。 */
function isEditableTarget(target) {
  if (target === null || target === undefined || typeof target !== 'object') return false
  if (typeof target.closest === 'function') {
    try {
      return target.closest('input, textarea, select, [contenteditable="true"], .bio-dialog') !== null
    } catch {
      return false
    }
  }
  const tag = typeof target.tagName === 'string' ? target.tagName.toLowerCase() : ''
  return tag === 'input' || tag === 'textarea' || tag === 'select'
}

function thenable(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof value.then === 'function'
  )
}

/**
 * 创建选择会话状态机。
 *
 * @param {object} options
 * @param {() => object} options.getState 几何会话快照
 * @param {() => string[]} options.getSelectedIds 当前选择（进入时保存，Esc 恢复）
 * @param {(ids:string[]) => void} options.setSelection 写回会话选择（不写文档）
 * @param {(prompt:object) => void} [options.setPrompt] dock 提示/选项（P235 setPrompt）
 * @param {() => void} [options.clearPrompt] 清除 dock 提示
 * @param {() => object|null} [options.getViewport] 视口覆盖层（只用 setHint）
 * @param {(message:string, kind?:string) => void} [options.notify]
 * @param {() => void} [options.refresh] 功能区/面板刷新
 */
export function createGeoCommandSelection(options = {}) {
  const getState =
    typeof options.getState === 'function' ? options.getState : () => ({})
  const getSelectedIds =
    typeof options.getSelectedIds === 'function' ? options.getSelectedIds : () => []
  const setSelection =
    typeof options.setSelection === 'function' ? options.setSelection : () => {}
  const setDockPrompt =
    typeof options.setPrompt === 'function' ? options.setPrompt : () => {}
  const clearDockPrompt =
    typeof options.clearPrompt === 'function' ? options.clearPrompt : () => {}
  const getViewport =
    typeof options.getViewport === 'function' ? options.getViewport : () => null
  const say = typeof options.notify === 'function' ? options.notify : () => {}
  const refresh = typeof options.refresh === 'function' ? options.refresh : () => {}

  let active = false
  let commandId = null
  let title = ''
  let spec = normalizeSelectionSpec(null)
  /** 完成时调用的原命令动作（删除/隐藏/移动点）。 */
  let executor = null
  /** 进入选择阶段前的选择：Esc 取消时恢复它（只改选择，零写入）。 */
  let originalIds = []
  let ids = []
  let error = ''
  let busy = false
  let listening = false
  let promptText = ''

  function viewport() {
    try {
      return getViewport()
    } catch {
      return null
    }
  }

  function isActive() {
    return active === true
  }

  function setHint(text) {
    try {
      viewport()?.setHint?.(typeof text === 'string' ? text : '')
    } catch {
      // 视口未挂载（Node 测试）：提示只是反馈，不参与状态。
    }
  }

  function promptOptions() {
    return [
      {
        label: '完成 Enter',
        value: '',
        title: '用当前选择执行命令（至少满足数量要求）',
        run: () => completeSelection(),
      },
      {
        label: '取消 Esc',
        value: '',
        title: '取消本次选择，不写文档，恢复进入前的选择',
        run: () => cancel(),
      },
    ]
  }

  function updatePrompt(nextError = '') {
    error = typeof nextError === 'string' ? nextError : ''
    promptText = selectionPromptText(spec, ids.length, { title, error })
    try {
      setDockPrompt({ text: promptText, options: promptOptions() })
    } catch {
      // dock 未挂载（Node 测试）。
    }
    setHint(
      error !== ''
        ? error
        : `已选 ${ids.length} 个${spec.label}；Shift 加选、Ctrl 减选；Enter 完成 / Esc 取消`,
    )
  }

  function listen(on) {
    try {
      if (on === true && listening !== true) {
        listening = true
        // **捕获阶段**：命令等待选择时，Esc/Enter 属于当前命令。AI 面板在
        // document 冒泡阶段会 preventDefault 并收起抽屉（dock 模式下抽屉
        // 一直“可见”），冒泡阶段再收键会被它挡掉（P242 实测）。
        globalThis.addEventListener?.('keydown', onGlobalKeyDown, true)
      } else if (on !== true && listening === true) {
        listening = false
        globalThis.removeEventListener?.('keydown', onGlobalKeyDown, true)
      }
    } catch {
      // Node 测试/无全局键盘：dock 仍能提交 Enter/Esc。
    }
  }

  /** 视口里按 Enter/Esc 时焦点通常在 canvas/body，只能靠全局监听收键。 */
  function onGlobalKeyDown(event) {
    if (!active) return
    if (event?.defaultPrevented === true) return
    if (isEditableTarget(event?.target)) return
    if (event.key === 'Escape') {
      event.preventDefault?.()
      event.stopPropagation?.()
      cancel()
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault?.()
      event.stopPropagation?.()
      completeSelection()
    }
  }

  function applyIds(next) {
    ids = normalizeSelectionIds(next)
    setSelection(ids)
    updatePrompt('')
    refresh()
    return { ok: true, active: true, ids: [...ids], count: ids.length }
  }

  function failPrompt(message) {
    const text = typeof message === 'string' && message !== '' ? message : '当前选择不符合命令要求。'
    updatePrompt(text)
    say(text, 'warn')
    return { ok: false, active: true, ids: [...ids], message: text }
  }

  /** 结束会话（完成/取消共用）：清键盘、清 dock 提示、清视口提示。 */
  function finish({ restore }) {
    active = false
    busy = false
    listen(false)
    try {
      clearDockPrompt()
    } catch {
      // dock 未挂载。
    }
    setHint('')
    error = ''
    promptText = ''
    if (restore === true) {
      ids = normalizeSelectionIds(originalIds)
      setSelection(ids)
    }
  }

  /**
   * 进入选择阶段。
   *
   * 调用方（`index.js` 的命令包装）只在当前选择**不满足**时调用；这里仍会再
   * 检查忙/未加载，避免命令行绕过 `enabled()` 后进入一个不可能完成的状态。
   *
   * @param {{commandId:string, title?:string, spec:unknown,
   *   run:() => object|Promise<object>}} request
   */
  function start(request = {}) {
    if (active) finish({ restore: true })
    const state = getState()
    if (state?.busy === true) {
      return { ok: false, message: '正在执行几何操作，请稍候。' }
    }
    if (state?.loaded !== true) {
      const reason =
        typeof state?.lastError === 'string' && state.lastError !== ''
          ? state.lastError
          : '几何文档尚未加载。'
      return { ok: false, message: reason }
    }
    if (!isNonEmptyString(request.commandId)) {
      return { ok: false, message: '命令选择会话缺少命令 id。' }
    }
    commandId = request.commandId
    title = isNonEmptyString(request.title) ? request.title : request.commandId
    spec = normalizeSelectionSpec(request.spec)
    executor = typeof request.run === 'function' ? request.run : null
    originalIds = normalizeSelectionIds(getSelectedIds())
    ids = [...originalIds]
    active = true
    busy = false
    error = ''
    listen(true)
    // 进入时选择非空但不合格（例如选中圆去执行「移动点」）：直接把原因写在
    // 提示行，用户不必按一次 Enter 才知道要重选。
    const initialReason = ids.length === 0 ? '' : (selectionSpecReason(state, ids, spec) ?? '')
    updatePrompt(initialReason)
    refresh()
    return {
      ok: true,
      awaitSelection: true,
      stage: 'awaitSelection',
      commandId,
      title,
      count: ids.length,
      prompt: promptText,
    }
  }

  /**
   * 点选（视口单击）：`candidates` 是调用方按“整组展开 + 过滤器”解析好的 id。
   *
   * @param {{id?:string, kind?:string, locked?:boolean}|null} hit
   * @param {{additive?:boolean, append?:boolean}} [modifiers]
   *   `additive` = Ctrl/⌘（减选）；`append` = Shift（加选）。
   * @param {string[]|null} [candidates]
   */
  function handlePick(hit, modifiers = {}, candidates = null) {
    if (!active) return { ok: false, active: false }
    if (busy) return { ok: false, busy: true }
    const subtractive = modifiers?.additive === true
    const additive = modifiers?.append === true
    if (hit !== null && hit !== undefined && hit.locked === true) {
      return failPrompt(`对象 ${String(hit.id ?? '')} 所在图层已锁定，不能${spec.action}。`)
    }
    const list = Array.isArray(candidates)
      ? normalizeSelectionIds(candidates)
      : isNonEmptyString(hit?.id)
        ? [hit.id]
        : []
    if (list.length === 0) {
      // 空白处点击：无修饰键 = 清空候选；Shift/Ctrl 点空白保持现状（与对象选择一致）。
      if (subtractive || additive) return { ok: true, active: true, ids: [...ids], unchanged: true }
      return applyIds([])
    }
    const invalid = selectionSpecReason(getState(), list, spec)
    // 数量下限不阻止“先选着”，只拦“类型不对/已不存在/不可编辑”。
    if (invalid !== null && !/^请选择|^至少选择/.test(invalid)) {
      return failPrompt(invalid)
    }
    const next = subtractive
      ? ids.filter((id) => !list.includes(id))
      : additive
        ? [...ids, ...list.filter((id) => !ids.includes(id))]
        : [...list]
    if (next.length > spec.max) {
      return failPrompt(`最多选择 ${spec.max} 个${spec.label}（当前 ${next.length} 个）。`)
    }
    return applyIds(next)
  }

  /**
   * 框选：逐个候选过类型/可编辑闸门，混入的非法对象排除并报数，不让整次框选失败。
   *
   * @param {string[]} list 视口命中并过完编组/过滤器的 id
   * @param {{additive?:boolean, append?:boolean}} [modifiers]
   * @param {'window'|'crossing'} [mode]
   */
  function handleBox(list, modifiers = {}, mode = 'window') {
    if (!active) return { ok: false, active: false }
    if (busy) return { ok: false, busy: true }
    const input = normalizeSelectionIds(list)
    const state = getState()
    const kept = []
    let firstInvalid = ''
    for (const id of input) {
      const reason = selectionObjectReason(state, id, spec)
      if (reason === null) kept.push(id)
      else if (firstInvalid === '') firstInvalid = reason
    }
    const excluded = input.length - kept.length
    if (input.length > 0 && kept.length === 0) {
      return failPrompt(firstInvalid === '' ? `框选里没有${spec.label}。` : firstInvalid)
    }
    const subtractive = modifiers?.additive === true
    const additive = modifiers?.append === true
    const next = subtractive
      ? ids.filter((id) => !kept.includes(id))
      : additive
        ? [...ids, ...kept.filter((id) => !ids.includes(id))]
        : [...kept]
    if (next.length > spec.max) {
      return failPrompt(`最多选择 ${spec.max} 个${spec.label}（当前 ${next.length} 个）。`)
    }
    const applied = applyIds(next)
    return {
      ...applied,
      mode: mode === 'crossing' ? 'crossing' : 'window',
      kept: [...kept],
      excluded,
    }
  }

  /**
   * 完成选择并执行原命令：校验数量/类型 → 写回选择 → 调原动作。
   *
   * 原动作可能返回 Promise（服务端写入）；这里**不 await**，只把它交给 dock
   * 的 pending 机制，保证「命令运行中」徽标覆盖真正的写事务。
   */
  function completeSelection() {
    if (!active) return { ok: false, active: false }
    if (busy) return { ok: false, busy: true }
    const state = getState()
    const reason = selectionSpecReason(state, ids, spec)
    if (reason !== null) return failPrompt(reason)
    busy = true
    const chosen = [...ids]
    const run = executor
    const actionTitle = title
    finish({ restore: false })
    let result = { ok: true }
    try {
      result = run === null ? result : run()
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure)
      say(message, 'error')
      refresh()
      return { ok: false, active: false, message }
    }
    refresh()
    const output = `已选择 ${chosen.length} 个${spec.label}，执行「${actionTitle}」。`
    return {
      ok: true,
      active: false,
      ids: chosen,
      output,
      close: false,
      executed: false,
      pending: thenable(result) ? Promise.resolve(result) : null,
    }
  }

  /**
   * 取消：恢复进入前的选择并清提示。**不写文档**——这是“Esc 零写入”的实现点。
   *
   * @param {{silent?:boolean}} [cancelOptions]
   */
  function cancel(cancelOptions = {}) {
    if (!active) return false
    const label = title
    finish({ restore: true })
    refresh()
    if (cancelOptions?.silent !== true) {
      say(`已取消「${label}」选择（未写入文档）。`, 'info')
    }
    return true
  }

  /**
   * dock/命令行输入接管。返回 null = 不是选择阶段的控制输入，交回命令解析。
   *
   * 空 Enter = 完成；x/esc/cancel/取消 = 取消；e/enter/完成 = 完成。其它文本
   * 视为“用户想输入下一条命令”：静默取消本会话后交回，避免把 `line` 之类
   * 误解释成选择参数。
   *
   * @param {unknown} text
   */
  function submitInput(text) {
    if (!active) return null
    const raw = typeof text === 'string' ? text.trim() : ''
    if (raw === '') return completeSelection()
    const lower = raw.toLowerCase()
    if (['x', 'esc', 'cancel', '取消', '退出'].includes(lower)) {
      cancel()
      return {
        ok: true,
        output: '已取消选择（未写入文档）。',
        close: false,
        executed: false,
        pending: null,
      }
    }
    if (['e', 'enter', 'finish', 'ok', '完成', '结束', '确定'].includes(lower)) {
      return completeSelection()
    }
    cancel({ silent: true })
    return null
  }

  function state() {
    return {
      active,
      commandId,
      title,
      stage: active ? 'awaitSelection' : 'idle',
      ids: [...ids],
      originalIds: [...originalIds],
      count: ids.length,
      label: spec.label,
      min: spec.min,
      max: spec.max === Number.POSITIVE_INFINITY ? null : spec.max,
      editable: spec.editable,
      prompt: promptText,
      error,
      busy,
    }
  }

  function dispose() {
    if (active) finish({ restore: true })
    listen(false)
  }

  return {
    start,
    handlePick,
    handleBox,
    complete: completeSelection,
    cancel,
    submitInput,
    isActive,
    state,
    dispose,
  }
}
