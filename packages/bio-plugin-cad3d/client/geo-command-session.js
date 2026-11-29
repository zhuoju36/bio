/**
 * 命令选择会话（P242 C0 + P249 C1 + P254 C2）：`awaitSelection` 交互阶段 + 统一的选择元数据。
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
 *  - 否则进入 `awaitSelection` 会话：点选 / 框选、Shift 加 / Ctrl 减，
 *    Enter 完成、Esc 取消；Esc 只恢复原选择，不写文档（零写入）；
 *  - 完成时把选中 id 写回会话选择，再调用原动作——原动作的语义与“一条 undo”
 *    都不改，命令层只多了一段选择前置。
 *
 * ## C2：多组 / 有序选择
 *
 * 布尔、按曲线修剪这类命令要**先选第一组、再选第二组**；放样/扫掠这类命令
 * 的**选择顺序有语义**。C2 把 `selection` 扩展成“选择计划”：
 *
 * ```js
 * selection: [
 *   { label: '网格（第一组）', kinds: ['mesh'], min: 1, max: 1 },
 *   { label: '网格（第二组）', kinds: ['mesh'], min: 1, max: 1 },
 * ]
 * ```
 *
 * - 单个对象（旧口径）仍是一条隐式步骤，C0/C1 的所有行为逐字保留；
 * - 多步时 Enter 是“确认本组并进入下一组”，最后一组 Enter 才执行原动作；
 * - Esc 在第二组起是“回退上一组”，回到第 1 组再按 Esc 才是取消（零写入）；
 * - 预选优先：当前选择能按步骤拆成合法的各组 → 不进入选择阶段，直接执行；
 *   只能满足前面几步时从第一个不满足的步骤开始，已满足的组保留为已确认；
 * - 顺序保留：组内保持点选/框选/预选的先后（放样截面、扫掠轨道/轮廓、
 *   布尔 a/b 都读这份顺序）；
 * - 不同组不能选同一个对象（布尔/修剪的“第一组/第二组”是互斥输入）。
 *
 * 子对象（面/边/顶点）选择是**另一套会话**（`geo-subobject.js`）。本模块只
 * 读取快照、绝不清空它：命令选择阶段结束时，用户已有的子对象选择仍然可作为
 * 命令输入（例如网格编辑按选中边拆分）。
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
 * 规范化命令的 `selection` 元数据（单组）。
 *
 * 对畸形输入（缺字段 / null / NaN / 负数 / max<min）只回落默认值，不抛异常：
 * 命令表是插件自己的常量，但验收脚本/宿主可能传半份对象，选择阶段不该 TypeError。
 *
 * C1 追加可选的 `check(state, object)`：类型 / 数量 / 可编辑描述不了的**对象属性**
 * 闸门（编组要求“对象真的有组”、变换要求“不是标注对象”）由命令自己给一句
 * 可操作原因。非函数一律按“没有 check”处理，选择阶段不会因为半份元数据
 * 抛 TypeError。
 *
 * C2 追加可选的 `checkGroup(state, ids)`：**整组**属性（扫掠必须是 1 闭合 +
 * 1 开放、放样截面点数一致）由命令给一句原因；与 `check` 一样，非函数按未提供
 * 处理，抛异常时回落成可操作原因。
 *
 * @param {unknown} spec
 * @returns {{min:number, max:number, kinds:string[]|null, label:string,
 *   action:string, editable:boolean, check:Function|null,
 *   checkGroup:Function|null}}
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
    checkGroup: typeof source.checkGroup === 'function' ? source.checkGroup : null,
  }
}

/**
 * 规范化“选择计划”：一条命令可能要求一组对象（旧口径），也可能要求**多组**
 * 有序输入（布尔第一组/第二组、按曲线修剪的曲面+切割曲线）。
 *
 * 接受三种写法，全部归一到 `{steps: 规范化 spec[]}`：
 *  - `selection: {label, kinds, min, ...}` —— 单步（C0/C1 旧口径）；
 *  - `selection: [{...}, {...}]` —— 多步（C2 新口径）；
 *  - `selection: {steps: [{...}, {...}]}`（`groups` 同义）—— 显式多步。
 *
 * 空数组 / 畸形输入回落成“任意对象 ≥1”的单步，保证会话永远不会进入
 * 0 步的不可完成状态。
 *
 * @param {unknown} selection
 * @returns {{steps:object[], grouped:boolean, ordered:boolean, subobjects:string[]}}
 */
export function normalizeSelectionPlan(selection) {
  let source = []
  if (Array.isArray(selection)) {
    source = selection
  } else if (isRecord(selection) && Array.isArray(selection.steps)) {
    source = selection.steps
  } else if (isRecord(selection) && Array.isArray(selection.groups)) {
    source = selection.groups
  } else if (isRecord(selection)) {
    source = [selection]
  }
  const specs = source.map((entry) => normalizeSelectionSpec(entry))
  const steps = specs.length === 0 ? [normalizeSelectionSpec(null)] : specs
  const subobjects =
    isRecord(selection) && Array.isArray(selection.subobjects)
      ? [...new Set(selection.subobjects.filter((kind) => isNonEmptyString(kind)))]
      : []
  return {
    steps,
    grouped: steps.length > 1,
    // 顺序在所有命令里都保留；`ordered` 是给 UI/测试的显式标记。
    ordered: true,
    subobjects,
  }
}

function kindLabel(kind) {
  return GEO_KIND_LABELS[kind] ?? (typeof kind === 'string' && kind !== '' ? kind : '对象')
}

/**
 * 单个候选 id 是否满足元数据（存在 / 类型 / 可编辑 / 命令自定义属性），返回可操作
 * 原因或 null。
 *
 * 与 {@link selectionStepIssue} 分开是因为点选/框选要**逐个**筛候选：框选里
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
 * 一步选择的问题（数量 / 类型 / 可编辑 / 组级属性）。
 *
 * `kind` 区分“只是还没选够”（`count`，不打断进入会话）与“选错了”
 * （`object`，进入会话时优先把用户带到出错的那一步）。这个区分只影响
 * `start()` 从哪一组开始，不影响完成闸门。
 *
 * @param {object} state 几何会话快照
 * @param {unknown} ids
 * @param {unknown} spec
 * @returns {{reason:string, kind:'count'|'object'}|null}
 */
export function selectionStepIssue(state, ids, spec) {
  const normalized = normalizeSelectionSpec(spec)
  const list = normalizeSelectionIds(ids)
  if (list.length === 0) {
    return { reason: `请选择${normalized.label}。`, kind: 'count' }
  }
  if (list.length < normalized.min) {
    return {
      reason:
        `至少选择 ${normalized.min} 个${normalized.label}` +
        `（当前 ${list.length} 个）。`,
      kind: 'count',
    }
  }
  if (list.length > normalized.max) {
    return {
      reason:
        `最多选择 ${normalized.max} 个${normalized.label}` +
        `（当前 ${list.length} 个）。`,
      kind: 'count',
    }
  }
  for (const id of list) {
    const reason = selectionObjectReason(state, id, normalized)
    if (reason !== null) return { reason, kind: 'object' }
  }
  if (normalized.checkGroup !== null) {
    let custom = null
    try {
      custom = normalized.checkGroup(state, list)
    } catch {
      custom = `选中的${normalized.label}无法校验，请重新选择。`
    }
    if (typeof custom === 'string' && custom !== '') return { reason: custom, kind: 'object' }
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
  const issue = selectionStepIssue(state, ids, spec)
  return issue === null ? null : issue.reason
}

/**
 * 把一份选择按“选择计划”的顺序拆成各组。
 *
 * 规则（确定性、保序）：
 *  - 依次看每个 id，放进**第一个**“类型允许且未达上限”的步骤；
 *  - 组内保持原始顺序（放样截面/扫掠轨道/布尔 a/b 的顺序语义都在这里）；
 *  - 哪一步都放不进去的 id 进 `unmatched`（类型不对、对象已删除、或所有
 *    匹配步骤都已满）。`unmatched` 不静默丢弃，完成闸门会报原因。
 *
 * 类型闸门只看 `kinds`（不看 `check`/可编辑）：这样“选了一条开放曲线去
 * 修剪”会落到“切割曲线”那一步并由 `check` 报错，而不是变成无归属的
 * 神秘 id。
 *
 * @param {object} state
 * @param {unknown} ids
 * @param {unknown} selection
 * @returns {{plan:object, groups:string[][], unmatched:string[]}}
 */
export function allocateSelectionGroups(state, ids, selection) {
  const plan = normalizeSelectionPlan(selection)
  const list = normalizeSelectionIds(ids)
  const groups = plan.steps.map(() => [])
  const unmatched = []
  for (const id of list) {
    const object = findObject(state?.document, id)
    let placed = false
    if (object !== undefined && object !== null) {
      for (let index = 0; index < plan.steps.length; index += 1) {
        const step = plan.steps[index]
        if (groups[index].length >= step.max) continue
        if (step.kinds !== null && !step.kinds.includes(object.kind)) continue
        groups[index].push(id)
        placed = true
        break
      }
    }
    if (!placed) unmatched.push(id)
  }
  return { plan, groups, unmatched }
}

function unmatchedReason(state, id) {
  const object = findObject(state?.document, id)
  if (object === undefined || object === null) {
    return `选中的 ${id} 已不存在，请重新选择。`
  }
  return `选中的 ${id} 是${kindLabel(object.kind)}，不能用于本命令；请重新选择。`
}

function groupPrefix(index, stepCount) {
  return stepCount > 1 ? `第 ${index + 1}/${stepCount} 组：` : ''
}

/**
 * 多组计划的整体判定：满足返回 null，否则返回带组号的可操作原因。
 *
 * 单步计划直接委托 {@link selectionSpecReason}，保证 C0/C1 文案逐字不变。
 *
 * @param {object} state
 * @param {unknown} ids
 * @param {unknown} selection
 * @returns {string|null}
 */
export function selectionPlanReason(state, ids, selection) {
  const plan = normalizeSelectionPlan(selection)
  if (plan.steps.length === 1) return selectionSpecReason(state, ids, plan.steps[0])
  const { groups, unmatched } = allocateSelectionGroups(state, ids, plan)
  // 先把“已经分到组里但类型/属性不对”的原因报出来：这比“还没选够”更可行动。
  for (let index = 0; index < plan.steps.length; index += 1) {
    const issue = selectionStepIssue(state, groups[index], plan.steps[index])
    if (issue !== null && issue.kind !== 'count') {
      return `${groupPrefix(index, plan.steps.length)}${issue.reason}`
    }
  }
  if (unmatched.length > 0) {
    return unmatchedReason(state, unmatched[0])
  }
  for (let index = 0; index < plan.steps.length; index += 1) {
    const issue = selectionStepIssue(state, groups[index], plan.steps[index])
    if (issue !== null) {
      return `${groupPrefix(index, plan.steps.length)}${issue.reason}`
    }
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
 * 多组时带“第 x/y 组”与“Enter 确认本组，Esc 回退”；单组文案与 C1 逐字一致，
 * 既有验收不需要改。
 *
 * @param {unknown} spec
 * @param {number} count
 * @param {{title?:string, error?:string, stepIndex?:number, stepCount?:number,
 *   subobjectCount?:number}} [options]
 */
export function selectionPromptText(spec, count, options = {}) {
  const normalized = normalizeSelectionSpec(spec)
  const title = typeof options.title === 'string' && options.title !== '' ? options.title : ''
  const prefix = title === '' ? '' : `${title}：`
  const error = typeof options.error === 'string' ? options.error : ''
  if (error !== '') return `${prefix}${error}`
  const total = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0
  const stepCount =
    Number.isFinite(options.stepCount) && options.stepCount > 1 ? Math.floor(options.stepCount) : 1
  const stepIndex = Number.isFinite(options.stepIndex)
    ? Math.max(0, Math.min(Math.floor(options.stepIndex), stepCount - 1))
    : 0
  const stepText = stepCount > 1 ? `第 ${stepIndex + 1}/${stepCount} 组；` : ''
  const keyHint =
    stepCount > 1
      ? '点选/框选，Shift 加选、Ctrl 减选；Enter 确认本组，Esc 回退（第 1 组时取消）'
      : '点选/框选，Shift 加选、Ctrl 减选；Enter 完成，Esc 取消'
  const subobjectCount =
    Number.isFinite(options.subobjectCount) && options.subobjectCount > 0
      ? Math.floor(options.subobjectCount)
      : 0
  const subobjectText = subobjectCount > 0 ? `；保留当前 ${subobjectCount} 个子对象选择` : ''
  return (
    `${prefix}请选择${normalized.label}` +
    `（${stepText}${formatSelectionRequirement(normalized)}，已选 ${total} 个）— ` +
    `${keyHint}${subobjectText}`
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
 * @param {() => object|null} [options.getSubSelection] 子对象选择快照（只读，绝不清空）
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
  const getSubSelection =
    typeof options.getSubSelection === 'function' ? options.getSubSelection : () => null
  const say = typeof options.notify === 'function' ? options.notify : () => {}
  const refresh = typeof options.refresh === 'function' ? options.refresh : () => {}

  let active = false
  let commandId = null
  let title = ''
  let plan = normalizeSelectionPlan(null)
  let stepIndex = 0
  /** 每一组已确认的候选；`groups[stepIndex]` 在执行中被当前 `ids` 覆盖。 */
  let groups = []
  /** 完成时调用的原命令动作（删除/隐藏/移动点/布尔/放样…）。 */
  let executor = null
  /** 进入选择阶段前的选择：Esc 取消时恢复它（只改选择，零写入）。 */
  let originalIds = []
  let ids = []
  /** 进入选择阶段前的子对象选择（只读快照；整个会话期间绝不清空）。 */
  let subSelections = []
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

  function currentStep() {
    return plan.steps[stepIndex] ?? normalizeSelectionSpec(null)
  }

  function setHint(text) {
    try {
      viewport()?.setHint?.(typeof text === 'string' ? text : '')
    } catch {
      // 视口未挂载（Node 测试）：提示只是反馈，不参与状态。
    }
  }

  function snapshotSubSelections() {
    try {
      const snapshot = getSubSelection()
      const selections = Array.isArray(snapshot?.selections) ? snapshot.selections : []
      return selections.filter((entry) => isRecord(entry)).map((entry) => ({ ...entry }))
    } catch {
      // 子对象会话未挂载/坏掉：按“没有子选择”处理，绝不阻塞命令选择。
      return []
    }
  }

  function promptOptions() {
    const optionsList = [
      {
        label: '完成 Enter',
        value: '',
        title:
          plan.steps.length > 1
            ? '确认本组选择；最后一组确认后执行命令'
            : '用当前选择执行命令（至少满足数量要求）',
        run: () => completeSelection(),
      },
    ]
    if (stepIndex > 0) {
      optionsList.push({
        label: '回退 Esc',
        value: '',
        title: '回到上一组重新选择（不写文档）',
        run: () => previousStep(),
      })
    } else {
      optionsList.push({
        label: '取消 Esc',
        value: '',
        title: '取消本次选择，不写文档，恢复进入前的选择',
        run: () => cancel(),
      })
    }
    return optionsList
  }

  function updatePrompt(nextError = '') {
    error = typeof nextError === 'string' ? nextError : ''
    promptText = selectionPromptText(currentStep(), ids.length, {
      title,
      error,
      stepIndex,
      stepCount: plan.steps.length,
      subobjectCount: subSelections.length,
    })
    try {
      setDockPrompt({ text: promptText, options: promptOptions() })
    } catch {
      // dock 未挂载（Node 测试）。
    }
    const stepText = plan.steps.length > 1 ? `（第 ${stepIndex + 1}/${plan.steps.length} 组）` : ''
    setHint(
      error !== ''
        ? error
        : `已选 ${ids.length} 个${currentStep().label}${stepText}；` +
          'Shift 加选、Ctrl 减选；Enter 完成 / Esc 取消',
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
      // C2：多组时 Esc 先回退上一组；第 1 组 / 单组时直接取消（零写入）。
      previousStep()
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

  /** 该 id 是否已经被前面某一组确认过（C2：不同组不能选同一个对象）。 */
  function previousGroupOf(id) {
    for (let index = 0; index < stepIndex; index += 1) {
      if (groups[index].includes(id)) return index
    }
    return -1
  }

  /** 多组完成前的互斥检查：同一对象不能出现在两组里。 */
  function duplicateGroupReason(list) {
    const seen = new Map()
    for (let index = 0; index < list.length; index += 1) {
      for (const id of list[index]) {
        if (seen.has(id)) {
          return (
            `第 ${seen.get(id) + 1} 组与第 ${index + 1} 组不能选同一个对象（${id}）；` +
            '请为两组选择不同对象。'
          )
        }
        seen.set(id, index)
      }
    }
    return null
  }

  /**
   * 进入选择阶段。
   *
   * 调用方（`index.js` 的命令包装）只在当前选择**不满足**时调用；这里仍会再
   * 检查忙/未加载，避免命令行绕过 `enabled()` 后进入一个不可能完成的状态。
   *
   * C2：先按计划把当前选择拆组，能确认的前几组直接算已确认；从第一个不满足
   * 的步骤开始，用户不用把已经选好的第一组再选一遍。
   *
   * @param {{commandId:string, title?:string, spec?:unknown, plan?:unknown,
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
    plan = normalizeSelectionPlan(request.plan ?? request.spec)
    executor = typeof request.run === 'function' ? request.run : null
    originalIds = normalizeSelectionIds(getSelectedIds())
    // C2：子对象选择只读取、不清空——命令结束后它仍能作为原动作的输入。
    subSelections = snapshotSubSelections()
    const allocation = allocateSelectionGroups(state, originalIds, plan)
    groups = allocation.groups.map((group) => [...group])
    // 从第一个有问题的步骤开始；都满足但有多余 id 时停在第 1 步并报原因。
    let startIndex = 0
    for (let index = 0; index < plan.steps.length; index += 1) {
      if (selectionStepIssue(state, groups[index], plan.steps[index]) !== null) {
        startIndex = index
        break
      }
    }
    stepIndex = startIndex
    ids = [...groups[startIndex]]
    for (const id of allocation.unmatched) {
      if (!ids.includes(id)) ids.push(id)
    }
    active = true
    busy = false
    error = ''
    listen(true)
    // 进入时选择非空但不合格（例如选中圆去执行「移动点」/ 第一组选了开放曲线）：
    // 直接把原因写在提示行，用户不必按一次 Enter 才知道要重选。
    const initialReason =
      ids.length === 0
        ? ''
        : (selectionStepIssue(state, ids, currentStep())?.reason ?? '')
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
      step: stepIndex + 1,
      stepCount: plan.steps.length,
      grouped: plan.grouped,
      groups: groups.map((group) => [...group]),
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
      return failPrompt(`对象 ${String(hit.id ?? '')} 所在图层已锁定，不能${currentStep().action}。`)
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
    // C2：前面组已选过的对象不能在本组重复选择（布尔/修剪的两组是互斥输入）。
    if (!subtractive) {
      const duplicate = list.find((id) => previousGroupOf(id) >= 0)
      if (duplicate !== undefined) {
        return failPrompt(
          `第 ${previousGroupOf(duplicate) + 1} 组已经选中了 ${duplicate}；` +
            '请为两组选择不同对象。',
        )
      }
    }
    const invalid = selectionSpecReason(getState(), list, currentStep())
    // 数量下限不阻止“先选着”，只拦“类型不对/已不存在/不可编辑/组级属性不符”。
    if (invalid !== null && !/^请选择|^至少选择/.test(invalid)) {
      return failPrompt(invalid)
    }
    const next = subtractive
      ? ids.filter((id) => !list.includes(id))
      : additive
        ? [...ids, ...list.filter((id) => !ids.includes(id))]
        : [...list]
    if (next.length > currentStep().max) {
      return failPrompt(
        `最多选择 ${currentStep().max} 个${currentStep().label}（当前 ${next.length} 个）。`,
      )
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
      const reason = selectionObjectReason(state, id, currentStep())
      if (reason === null) kept.push(id)
      else if (firstInvalid === '') firstInvalid = reason
    }
    const excluded = input.length - kept.length
    if (input.length > 0 && kept.length === 0) {
      return failPrompt(firstInvalid === '' ? `框选里没有${currentStep().label}。` : firstInvalid)
    }
    const currentStepSpec = currentStep()
    // 组级 check 只在数量已够时判：框选到 1 条不应因为“还没选够”被整体拒绝。
    if (
      currentStepSpec.checkGroup !== null &&
      kept.length >= currentStepSpec.min &&
      kept.length > 0
    ) {
      const groupReason = selectionSpecReason(state, kept, currentStepSpec)
      if (groupReason !== null) return failPrompt(groupReason)
    }
    const subtractive = modifiers?.additive === true
    const additive = modifiers?.append === true
    if (!subtractive) {
      const duplicate = kept.find((id) => previousGroupOf(id) >= 0)
      if (duplicate !== undefined) {
        return failPrompt(
          `第 ${previousGroupOf(duplicate) + 1} 组已经选中了 ${duplicate}；` +
            '请为两组选择不同对象。',
        )
      }
    }
    const next = subtractive
      ? ids.filter((id) => !kept.includes(id))
      : additive
        ? [...ids, ...kept.filter((id) => !ids.includes(id))]
        : [...kept]
    if (next.length > currentStepSpec.max) {
      return failPrompt(
        `最多选择 ${currentStepSpec.max} 个${currentStepSpec.label}（当前 ${next.length} 个）。`,
      )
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
   * 完成当前组（Enter）：
   *  - 单组：校验后执行原动作；
   *  - 多组且不是最后一组：确认本组 → 进入下一组（不写文档）；
   *  - 多组且是最后一组：校验所有组（含跨组互斥）→ 写回全部选择 → 执行一次。
   */
  function completeSelection() {
    if (!active) return { ok: false, active: false }
    if (busy) return { ok: false, busy: true }
    const state = getState()
    const issue = selectionStepIssue(state, ids, currentStep())
    if (issue !== null) return failPrompt(issue.reason)
    groups[stepIndex] = [...ids]
    if (stepIndex < plan.steps.length - 1) {
      stepIndex += 1
      ids = [...groups[stepIndex]]
      setSelection(ids)
      updatePrompt('')
      refresh()
      return {
        ok: true,
        active: true,
        step: stepIndex + 1,
        stepCount: plan.steps.length,
        ids: [...ids],
        count: ids.length,
        output:
          `第 ${stepIndex} 组已确认；请选择第 ${stepIndex + 1} 组` +
          `（${currentStep().label}）。`,
        close: false,
        executed: false,
      }
    }
    const duplicate = duplicateGroupReason(groups)
    if (duplicate !== null) return failPrompt(duplicate)
    for (let index = 0; index < plan.steps.length; index += 1) {
      const groupIssue = selectionStepIssue(state, groups[index], plan.steps[index])
      if (groupIssue !== null) {
        return failPrompt(`${groupPrefix(index, plan.steps.length)}${groupIssue.reason}`)
      }
    }
    busy = true
    const chosen = groups.flat()
    const run = executor
    const actionTitle = title
    finish({ restore: false })
    // 原动作读的是会话选择：多组必须先写回**全部**组，再跑一次动作。
    setSelection(chosen)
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
    const output =
      plan.steps.length > 1
        ? `已按 ${plan.steps.length} 组选择 ${chosen.length} 个对象，执行「${actionTitle}」。`
        : `已选择 ${chosen.length} 个${currentStep().label}，执行「${actionTitle}」。`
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
   * 回退：多组时把当前候选写回本组、退回上一组（不写文档）；第 1 组时等价取消。
   *
   * @returns {object|boolean} 回退成功返回会话结果对象；已在第 1 组返回 cancel()。
   */
  function previousStep() {
    if (!active) return false
    if (busy) return false
    if (stepIndex === 0) return cancel()
    groups[stepIndex] = [...ids]
    stepIndex -= 1
    ids = [...groups[stepIndex]]
    setSelection(ids)
    updatePrompt('')
    refresh()
    return {
      ok: true,
      active: true,
      back: true,
      step: stepIndex + 1,
      stepCount: plan.steps.length,
      ids: [...ids],
      count: ids.length,
      output: `已回到第 ${stepIndex + 1} 组（${currentStep().label}）。`,
      close: false,
      executed: false,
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
   * 空 Enter = 完成当前组；x/esc/cancel/取消 = 取消整个会话；b/back/上一组 =
   * 回退一组；e/enter/完成 = 完成。其它文本视为“用户想输入下一条命令”：静默
   * 取消本会话后交回，避免把 `line` 之类误解释成选择参数。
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
    if (['b', 'back', '上一组', '回退'].includes(lower)) {
      const backed = previousStep()
      if (backed !== false) {
        if (typeof backed === 'object' && backed !== null) return { ...backed, pending: null }
        return {
          ok: true,
          output: '已取消选择（未写入文档）。',
          close: false,
          executed: false,
          pending: null,
        }
      }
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
    const step = currentStep()
    return {
      active,
      commandId,
      title,
      stage: active ? 'awaitSelection' : 'idle',
      ids: [...ids],
      originalIds: [...originalIds],
      count: ids.length,
      label: step.label,
      min: step.min,
      max: step.max === Number.POSITIVE_INFINITY ? null : step.max,
      editable: step.editable,
      step: stepIndex + 1,
      stepCount: plan.steps.length,
      grouped: plan.steps.length > 1,
      ordered: plan.ordered,
      groups: groups.map((group) => [...group]),
      // 子对象选择是只读快照：命令选择阶段不会清空/改写它。
      subobjectCount: subSelections.length,
      subSelections: subSelections.map((entry) => ({ ...entry })),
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
    previous: previousStep,
    cancel,
    submitInput,
    isActive,
    state,
    dispose,
  }
}
