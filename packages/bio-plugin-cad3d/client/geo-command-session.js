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
import {
  MESH_EDGE_SUB_SELECTION,
  MESH_FACE_SUB_SELECTION,
  MESH_SUB_MODE_LABELS,
  MESH_VERTEX_SUB_SELECTION,
  meshSubModeOfKind,
  normalizeSubMode,
  normalizeSubSelection,
  normalizeSubSelectionList,
  subSelectionKey,
} from './geo-subobject.js'

/** 选择元数据缺省标签（命令没写 label 时的兜底）。 */
const DEFAULT_SELECTION_LABEL = '对象'
/** 子对象元数据缺省标签。 */
const DEFAULT_SUB_LABEL = '子对象'
/** 网格子对象三档 kind（子对象元数据没写 kinds 时的默认全集）。 */
const MESH_SUB_SELECTION_KINDS = Object.freeze([
  MESH_VERTEX_SUB_SELECTION,
  MESH_EDGE_SUB_SELECTION,
  MESH_FACE_SUB_SELECTION,
])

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
 *   action:string, editable:boolean, check:Function|null,
 *   subObjects:object|null}}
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
    subObjects: normalizeSubObjectSpec(source.subObjects),
  }
}

/**
 * 规范化 `selection.subObjects`（C3）：命令声明“除了/代替对象，还可以先选网格
 * 顶点 / 边 / 面”。
 *
 * 与对象元数据同一套容错口径：缺字段 / null / NaN / 负值 / max<min 只回落默认
 * 值；`kinds` 只接受三档网格子对象 kind，非法值丢弃，空数组按“三档全允许”。
 *
 * - `required:true` 表示命令**必须**在子对象通道完成（例如按选中边拆分）；
 *   缺省 false：子对象与对象两个通道都可用，用户当前在哪个模式就选什么。
 *
 * @param {unknown} spec
 * @returns {{min:number, max:number, kinds:string[]|null, label:string,
 *   action:string, required:boolean}|null}
 */
export function normalizeSubObjectSpec(spec) {
  if (!isRecord(spec)) return null
  const minRaw = Number(spec.min)
  const min = Number.isFinite(minRaw) && minRaw >= 1 ? Math.floor(minRaw) : 1
  const maxRaw = Number(spec.max)
  let max =
    Number.isFinite(maxRaw) && maxRaw >= min ? Math.floor(maxRaw) : Number.POSITIVE_INFINITY
  if (maxRaw === 0) max = Number.POSITIVE_INFINITY
  const kinds = Array.isArray(spec.kinds)
    ? spec.kinds.filter((kind) => MESH_SUB_SELECTION_KINDS.includes(kind))
    : []
  return {
    min,
    max,
    kinds: kinds.length === 0 ? null : [...new Set(kinds)],
    label: isNonEmptyString(spec.label) ? spec.label : DEFAULT_SUB_LABEL,
    action: isNonEmptyString(spec.action) ? spec.action : '编辑',
    required: spec.required === true,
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

/** 子对象数量要求的短语（与对象同一口径）。 */
export function formatSubObjectRequirement(subSpec) {
  const normalized = normalizeSubObjectSpec(subSpec)
  if (normalized === null) return '至少 1 个'
  if (normalized.max === Number.POSITIVE_INFINITY) return `至少 ${normalized.min} 个`
  if (normalized.max === normalized.min) return `需 ${normalized.min} 个`
  return `需 ${normalized.min}–${normalized.max} 个`
}

/** 子对象选择按档位计数：`{vertex, edge, face, total}`。 */
export function subObjectCounts(selections) {
  const counts = { vertex: 0, edge: 0, face: 0, total: 0 }
  for (const selection of normalizeSubSelectionList(selections)) {
    const mode = meshSubModeOfKind(selection.kind)
    if (mode === null) continue
    counts[mode] += 1
    counts.total += 1
  }
  return counts
}

/** 「顶点 2、边 1」这样的档位明细；没有选择返回空串。 */
export function formatSubObjectCounts(selections) {
  const counts = subObjectCounts(selections)
  const parts = []
  for (const mode of ['vertex', 'edge', 'face']) {
    if (counts[mode] > 0) parts.push(`${MESH_SUB_MODE_LABELS[mode]} ${counts[mode]}`)
  }
  return parts.join('、')
}

/** 子对象 kind → 中文档位名；未知 kind 返回「子对象」。 */
export function subObjectKindLabel(kind) {
  const mode = meshSubModeOfKind(kind)
  return mode === null ? DEFAULT_SUB_LABEL : MESH_SUB_MODE_LABELS[mode]
}

/**
 * 单个子对象候选是否可用于命令：归属网格存在 / 可见 / 未锁定 / kind 允许。
 *
 * 与对象闸门分开：子对象的编辑性看的是**所属网格**（隐藏/锁定网格上的面也不该
 * 被选中），而不是子对象自己（它没有独立 style）。
 *
 * @returns {string|null}
 */
export function subObjectObjectReason(state, selection, spec) {
  const normalizedSpec = normalizeSelectionSpec(spec)
  const normalized = normalizeSubSelection(selection)
  if (normalized === null) return '子对象数据不完整，请重新选择。'
  const object = findObject(state?.document, normalized.objectId)
  if (object === undefined || object === null) {
    return `选中的 ${normalized.objectId} 已不存在，请重新选择。`
  }
  if (object.kind !== 'mesh') {
    return `选中的 ${normalized.objectId} 不是网格，不能选择网格子对象。`
  }
  const subSpec = normalizedSpec.subObjects
  if (subSpec === null) return `当前命令不接受${DEFAULT_SUB_LABEL}选择。`
  if (subSpec.kinds !== null && !subSpec.kinds.includes(normalized.kind)) {
    return (
      `选中的是网格${subObjectKindLabel(normalized.kind)}，` +
      `当前命令只接受${subSpec.kinds.map(subObjectKindLabel).join(' / ')}；请重新选择。`
    )
  }
  const style = effectiveGeoStyle(state?.document, object)
  if (style.visible !== true) {
    return `网格 ${normalized.objectId} 已隐藏，不能选择它的${subObjectKindLabel(normalized.kind)}。`
  }
  if (style.locked === true) {
    return `网格 ${normalized.objectId} 在锁定图层上，不能选择它的${subObjectKindLabel(normalized.kind)}。`
  }
  return null
}

/**
 * “当前子对象选择是否满足命令要求”：满足返回 null，否则返回可操作原因。
 *
 * @param {object} state 几何会话快照
 * @param {unknown} selections 子选择列表
 * @param {unknown} spec 命令的 `selection` 元数据
 */
export function subObjectSpecReason(state, selections, spec) {
  const normalizedSpec = normalizeSelectionSpec(spec)
  const subSpec = normalizedSpec.subObjects
  if (subSpec === null) return null
  const list = normalizeSubSelectionList(selections)
  if (list.length === 0) return `请选择${subSpec.label}。`
  if (list.length < subSpec.min) {
    return (
      `至少选择 ${subSpec.min} 个${subSpec.label}` +
      `（当前 ${list.length} 个）。`
    )
  }
  if (list.length > subSpec.max) {
    return (
      `最多选择 ${subSpec.max} 个${subSpec.label}` +
      `（当前 ${list.length} 个）。`
    )
  }
  for (const selection of list) {
    const reason = subObjectObjectReason(state, selection, normalizedSpec)
    if (reason !== null) return reason
  }
  return null
}

/**
 * 预选直接执行的统一判定（C3）：有子对象候选时按子对象的要求判断，否则按对象。
 *
 * 命令包装、Enter 完成、Esc 恢复三处都走这一份，避免“预选可用、进会话却不合格”。
 */
export function selectionCandidateReason(state, ids, subSelections, spec) {
  const normalizedSpec = normalizeSelectionSpec(spec)
  const list = normalizeSubSelectionList(subSelections)
  if (normalizedSpec.subObjects !== null && list.length > 0) {
    return subObjectSpecReason(state, list, normalizedSpec)
  }
  // required 命令不吃“预选了一个网格”这条捷径：必须先在子对象通道选中边/面，
  // 否则命令会悄悄退化成另一种语义（例如拆分退化成按角度）。
  if (normalizedSpec.subObjects !== null && normalizedSpec.subObjects.required) {
    return `请选择${normalizedSpec.subObjects.label}（可点提示行的档位 chips 切换）。`
  }
  return selectionSpecReason(state, ids, normalizedSpec)
}

/**
 * 子对象通道的 dock 提示行文案：带档位计数与可切换的三档。
 *
 * @param {unknown} spec
 * @param {unknown} selections 子选择列表
 * @param {{title?:string, error?:string, subMode?:string}} [options]
 */
export function subSelectionPromptText(spec, selections, options = {}) {
  const normalized = normalizeSelectionSpec(spec)
  const subSpec = normalized.subObjects ?? normalizeSubObjectSpec({})
  const title = typeof options.title === 'string' && options.title !== '' ? options.title : ''
  const prefix = title === '' ? '' : `${title}：`
  const error = typeof options.error === 'string' ? options.error : ''
  if (error !== '') return `${prefix}${error}`
  const list = normalizeSubSelectionList(selections)
  const detail = formatSubObjectCounts(list)
  const selected =
    list.length === 0 ? '已选 0 个' : `已选 ${list.length} 个（${detail}）`
  const subMode = normalizeSubMode(options.subMode)
  const modeText = subMode === null ? '' : `${MESH_SUB_MODE_LABELS[subMode]}·`
  return (
    `${prefix}请选择${subSpec.label}` +
    `（${formatSubObjectRequirement(subSpec)}，${modeText}${selected}）— ` +
    '点选/框选，Shift 加选、Ctrl 减选；Enter 完成，Esc 取消'
  )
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
 * @param {() => object} [options.getSubSelection] 子对象状态快照
 *   （`{mode, subMode, selections}`，C3 子对象通道用）
 * @param {(selections:object[]) => void} [options.setSubSelection] 写回子对象状态
 *   （客户端临时状态，不写文档；视口高亮随之刷新）
 * @param {(mode:string) => void} [options.setSubMode] 切档（vertex/edge/face）
 * @param {(on:boolean) => void} [options.setSubObjectMode] 开关子对象模式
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
  const getSubSelection =
    typeof options.getSubSelection === 'function'
      ? options.getSubSelection
      : () => ({ mode: false, subMode: 'face', selections: [] })
  const setSubSelection =
    typeof options.setSubSelection === 'function' ? options.setSubSelection : () => {}
  const applySubMode =
    typeof options.setSubMode === 'function' ? options.setSubMode : () => {}
  const setSubObjectMode =
    typeof options.setSubObjectMode === 'function' ? options.setSubObjectMode : () => {}

  let active = false
  let commandId = null
  let title = ''
  let spec = normalizeSelectionSpec(null)
  /** 完成时调用的原命令动作（删除/隐藏/移动点）。 */
  let executor = null
  /** 进入选择阶段前的选择：Esc 取消时恢复它（只改选择，零写入）。 */
  let originalIds = []
  let ids = []
  /** 子对象通道（C3）：与 `ids` 互斥，同一时刻只有一种候选。 */
  let subSelections = []
  /** 进入前子对象状态：Esc 恢复（模式/档位/选择都还原）。 */
  let originalSubSelections = []
  let originalSubMode = 'face'
  let originalSubObjectMode = false
  /** 会话为 `subObjects.required` 临时打开子对象模式：结束时要还回去。 */
  let forcedSubObjectMode = false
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

  function subSnapshot() {
    try {
      const value = getSubSelection()
      return value !== null && typeof value === 'object' ? value : {}
    } catch {
      return {}
    }
  }

  function currentSubMode() {
    const value = normalizeSubMode(subSnapshot().subMode)
    return value ?? 'face'
  }

  function subChannelActive() {
    return spec.subObjects !== null && (subSelections.length > 0 || subSnapshot().mode === true)
  }

  function writeSubSelection(next) {
    const list = normalizeSubSelectionList(next)
    subSelections = list
    try {
      setSubSelection(list.map((selection) => ({ ...selection })))
    } catch {
      // 视口/状态未挂载（Node 测试）：高亮只是反馈。
    }
    return list
  }

  function clearSubChannel() {
    if (subSelections.length === 0) return
    writeSubSelection([])
  }

  function setHint(text) {
    try {
      viewport()?.setHint?.(typeof text === 'string' ? text : '')
    } catch {
      // 视口未挂载（Node 测试）：提示只是反馈，不参与状态。
    }
  }

  function promptOptions() {
    const result = []
    // C3：命令允许子对象时，选择阶段直接给「顶点 / 边 / 面」档位选项（点一下
    // 就切入子对象通道并切档），用户不必先退出命令再找子对象模式开关。
    if (spec.subObjects !== null) {
      const allowed = spec.subObjects.kinds ?? MESH_SUB_SELECTION_KINDS
      const active = currentSubMode()
      for (const mode of ['vertex', 'edge', 'face']) {
        const kind = MESH_SUB_SELECTION_KINDS[['vertex', 'edge', 'face'].indexOf(mode)]
        if (!allowed.includes(kind)) continue
        result.push({
          label: MESH_SUB_MODE_LABELS[mode],
          value: '',
          active: active === mode && subSnapshot().mode === true,
          title: `切换到${MESH_SUB_MODE_LABELS[mode]}子对象选择（已选候选清空）`,
          run: () => switchSubMode(mode),
        })
      }
    }
    result.push(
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
    )
    return result
  }

  function updatePrompt(nextError = '') {
    error = typeof nextError === 'string' ? nextError : ''
    if (subChannelActive()) {
      promptText = subSelectionPromptText(spec, subSelections, {
        title,
        error,
        subMode: currentSubMode(),
      })
    } else {
      promptText = selectionPromptText(spec, ids.length, { title, error })
    }
    try {
      setDockPrompt({ text: promptText, options: promptOptions() })
    } catch {
      // dock 未挂载（Node 测试）。
    }
    if (subChannelActive()) {
      setHint(
        error !== ''
          ? error
          : `已选 ${subSelections.length} 个${spec.subObjects?.label ?? '子对象'}（` +
              `${formatSubObjectCounts(subSelections) || '无'}）；` +
              'Shift 加选、Ctrl 减选；Enter 完成 / Esc 取消',
      )
    } else {
      setHint(
        error !== ''
          ? error
          : `已选 ${ids.length} 个${spec.label}；Shift 加选、Ctrl 减选；Enter 完成 / Esc 取消`,
      )
    }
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

  /** 把子选择写回会话/视口，并把所属网格同步进对象选择（属性面板/Gumball 用）。 */
  function applySubSelections(next) {
    const list = writeSubSelection(next)
    const owners = []
    for (const selection of list) {
      if (!owners.includes(selection.objectId)) owners.push(selection.objectId)
    }
    ids = owners
    setSelection(ids)
    updatePrompt('')
    refresh()
    return {
      ok: true,
      active: true,
      ids: [...owners],
      count: list.length,
      subCount: list.length,
      subSelections: list.map((selection) => ({ ...selection })),
      counts: subObjectCounts(list),
    }
  }

  /**
   * 切换到某个网格子对象档位（P235 提示行 chips 的「顶点 / 边 / 面」）。
   *
   * 切档会清空当前子选择（子对象状态机本身也这样）；对象候选同时清空，保证
   * “同一时刻只有一种候选”，Enter 时不必猜用户想执行哪一种。
   */
  function switchSubMode(mode) {
    if (!active) return { ok: false, active: false }
    const normalized = normalizeSubMode(mode)
    if (normalized === null) return failPrompt(`未知子对象档位「${String(mode)}」。`)
    const subSpec = spec.subObjects
    if (subSpec === null) return failPrompt(`「${title}」不支持子对象选择。`)
    const kind = MESH_SUB_SELECTION_KINDS[['vertex', 'edge', 'face'].indexOf(normalized)]
    if (subSpec.kinds !== null && !subSpec.kinds.includes(kind)) {
      return failPrompt(
        `「${title}」只接受${subSpec.kinds.map(subObjectKindLabel).join(' / ')}，` +
          `不能切换到${MESH_SUB_MODE_LABELS[normalized]}。`,
      )
    }
    try {
      setSubObjectMode(true)
      applySubMode(normalized)
    } catch {
      // 未挂载子对象状态（Node 测试）：只更新会话档位提示。
    }
    ids = []
    setSelection([])
    writeSubSelection([])
    updatePrompt('')
    refresh()
    return { ok: true, active: true, subMode: normalized, subCount: 0 }
  }

  function failPrompt(message) {
    const text = typeof message === 'string' && message !== '' ? message : '当前选择不符合命令要求。'
    updatePrompt(text)
    say(text, 'warn')
    return { ok: false, active: true, ids: [...ids], message: text }
  }

  /** Esc/取消：恢复进入前的子对象模式、档位与选择（只是客户端状态，不写文档）。 */
  function restoreSubState() {
    try {
      setSubObjectMode(originalSubObjectMode === true)
      if (originalSubObjectMode === true) {
        applySubMode(originalSubMode)
        writeSubSelection(originalSubSelections)
      } else {
        writeSubSelection([])
      }
    } catch {
      // 未挂载子对象状态（Node 测试）。
    }
    subSelections = originalSubSelections.map((selection) => ({ ...selection }))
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
      restoreSubState()
    }
    forcedSubObjectMode = false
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
    const subState = subSnapshot()
    originalSubSelections = normalizeSubSelectionList(subState.selections)
    originalSubMode = normalizeSubMode(subState.subMode) ?? 'face'
    originalSubObjectMode = subState.mode === true
    subSelections =
      spec.subObjects !== null && originalSubObjectMode
        ? originalSubSelections.map((selection) => ({ ...selection }))
        : []
    forcedSubObjectMode = false
    // 命令要求子对象、但当前不在子对象模式：临时打开并切到命令允许的第一档，
    // 否则用户进入会话后点网格只会选到整个对象，命令永远无法完成。
    if (spec.subObjects !== null && spec.subObjects.required && originalSubObjectMode !== true) {
      const allowed = spec.subObjects.kinds ?? MESH_SUB_SELECTION_KINDS
      const mode = meshSubModeOfKind(allowed[0]) ?? originalSubMode
      try {
        setSubObjectMode(true)
        applySubMode(mode)
      } catch {
        // 未挂载子对象状态（Node 测试）。
      }
      forcedSubObjectMode = true
      subSelections = []
    }
    active = true
    busy = false
    error = ''
    listen(true)
    // 进入时选择非空但不合格（例如选中圆去执行「移动点」）：直接把原因写在
    // 提示行，用户不必按一次 Enter 才知道要重选。子对象通道优先。
    let initialReason = ''
    if (subSelections.length > 0) {
      initialReason = subObjectSpecReason(state, subSelections, spec) ?? ''
    } else if (ids.length > 0 && spec.subObjects?.required !== true) {
      initialReason = selectionSpecReason(state, ids, spec) ?? ''
    }
    updatePrompt(initialReason)
    refresh()
    return {
      ok: true,
      awaitSelection: true,
      stage: 'awaitSelection',
      commandId,
      title,
      count: subSelections.length > 0 ? subSelections.length : ids.length,
      subCount: subSelections.length,
      subMode: currentSubMode(),
      channel: subChannelActive() ? 'sub' : 'object',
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
    // 只接受子对象的命令（例如「按选中边拆分」）：对象候选一律拒绝并说明。
    if (
      spec.subObjects?.required === true &&
      hit !== null &&
      hit !== undefined &&
      hit.id !== undefined
    ) {
      return failPrompt(
        `「${title}」只接受${spec.subObjects.label}；请点选网格或按提示切换子对象档位。`,
      )
    }
    const list = Array.isArray(candidates)
      ? normalizeSelectionIds(candidates)
      : isNonEmptyString(hit?.id)
        ? [hit.id]
        : []
    if (list.length === 0) {
      // 空白处点击：无修饰键 = 清空候选；Shift/Ctrl 点空白保持现状（与对象选择一致）。
      if (subtractive || additive) {
        return {
          ok: true,
          active: true,
          ids: [...ids],
          subCount: subSelections.length,
          unchanged: true,
        }
      }
      clearSubChannel()
      return applyIds([])
    }
    const invalid = selectionSpecReason(getState(), list, spec)
    // 数量下限不阻止“先选着”，只拦“类型不对/已不存在/不可编辑”。
    if (invalid !== null && !/^请选择|^至少选择/.test(invalid)) {
      return failPrompt(invalid)
    }
    // 对象与子对象两个通道互斥：选了对象就清掉子对象候选（否则 Enter 不知道执行哪种）。
    clearSubChannel()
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
    // 对象框选同样清掉子对象候选：两个通道互斥。
    clearSubChannel()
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
   * 子对象点选（C3）：视口已经把屏幕命中解析成 `{objectId, kind, ...}`，这里
   * 做**命令级**校验（网格存在/可见/未锁定/该命令允许的档位），再按 Ctrl 切换、
   * Shift 追加、无修饰替换的口径维护候选。
   *
   * @param {object} selection 规范化前的子选择
   * @param {{additive?:boolean, append?:boolean}} [modifiers]
   * @returns {object}
   */
  function handleSubPick(selection, modifiers = {}) {
    if (!active) return { ok: false, active: false }
    if (busy) return { ok: false, busy: true }
    const subSpec = spec.subObjects
    if (subSpec === null) {
      return failPrompt(`「${title}」不支持子对象选择；请直接点选${spec.label}。`)
    }
    const normalized = normalizeSubSelection(selection)
    if (normalized === null) return failPrompt('子对象数据不完整，请重新选择。')
    const reason = subObjectObjectReason(getState(), normalized, spec)
    if (reason !== null) return failPrompt(reason)
    const subtractive = modifiers?.additive === true
    const additive = modifiers?.append === true
    const key = subSelectionKey(normalized)
    const exists = subSelections.some((entry) => subSelectionKey(entry) === key)
    const before = subSelections.length
    let next
    if (subtractive) {
      if (!exists) {
        return {
          ok: true,
          active: true,
          unchanged: true,
          subCount: subSelections.length,
          counts: subObjectCounts(subSelections),
        }
      }
      next = subSelections.filter((entry) => subSelectionKey(entry) !== key)
    } else if (additive) {
      next = exists ? [...subSelections] : [...subSelections, normalized]
    } else if (exists && subSelections.length === 1) {
      // P200/P240 语义：无修饰再点唯一已选项 = 取消。
      next = []
    } else {
      next = [normalized]
    }
    if (next.length > subSpec.max) {
      return failPrompt(`最多选择 ${subSpec.max} 个${subSpec.label}（当前 ${next.length} 个）。`)
    }
    const applied = applySubSelections(next)
    return {
      ...applied,
      added: !exists,
      toggledOff: exists && applied.subCount < before,
      kind: normalized.kind,
    }
  }

  /**
   * 子对象框选（C3）：逐项过“所属网格 + 档位”闸门，非法项排除并报数，再按
   * 替换 / Shift 追加 / Ctrl 减选合并。
   *
   * @param {object[]} list 视口在屏幕矩形内命中的子对象
   * @param {{additive?:boolean, append?:boolean}} [modifiers]
   * @param {'window'|'crossing'} [mode]
   */
  function handleSubBox(list, modifiers = {}, mode = 'window') {
    if (!active) return { ok: false, active: false }
    if (busy) return { ok: false, busy: true }
    const subSpec = spec.subObjects
    if (subSpec === null) {
      return failPrompt(`「${title}」不支持子对象选择；请直接框选${spec.label}。`)
    }
    const state = getState()
    const input = normalizeSubSelectionList(list)
    const kept = []
    let firstInvalid = ''
    for (const selection of input) {
      const reason = subObjectObjectReason(state, selection, spec)
      if (reason === null) kept.push(selection)
      else if (firstInvalid === '') firstInvalid = reason
    }
    const excluded = input.length - kept.length
    if (input.length > 0 && kept.length === 0) {
      return failPrompt(firstInvalid === '' ? `框选里没有${subSpec.label}。` : firstInvalid)
    }
    const subtractive = modifiers?.additive === true
    const additive = modifiers?.append === true
    const next = subtractive
      ? subSelections.filter(
          (entry) => !kept.some((selection) => subSelectionKey(selection) === subSelectionKey(entry)),
        )
      : additive
        ? (() => {
            const merged = [...subSelections]
            const keys = new Set(merged.map((entry) => subSelectionKey(entry)))
            for (const selection of kept) {
              const key = subSelectionKey(selection)
              if (keys.has(key)) continue
              keys.add(key)
              merged.push(selection)
            }
            return merged
          })()
        : [...kept]
    if (next.length > subSpec.max) {
      return failPrompt(`最多选择 ${subSpec.max} 个${subSpec.label}（当前 ${next.length} 个）。`)
    }
    const applied = applySubSelections(next)
    return {
      ...applied,
      mode: mode === 'crossing' ? 'crossing' : 'window',
      kept: kept.map((selection) => ({ ...selection })),
      excluded,
    }
  }

  /**
   * 完成选择并执行原命令：校验数量/类型 → 写回选择 → 调原动作。
   *
   * 原动作可能返回 Promise（服务端写入）；这里**不 await**，只把它交给 dock
   * 的 pending 机制，保证「命令运行中」徽标覆盖真正的写事务。
   *
   * C3：子对象候选优先。子对象会先写回 `geoSession` 的客户端子选择状态，再把
   * 所属网格写回对象选择；原动作（删除/按边拆分…）仍走原有写入路径。
   */
  function completeSelection() {
    if (!active) return { ok: false, active: false }
    if (busy) return { ok: false, busy: true }
    const state = getState()
    const subSpec = spec.subObjects
    if (subSpec !== null && subSelections.length > 0) {
      const reason = subObjectSpecReason(state, subSelections, spec)
      if (reason !== null) return failPrompt(reason)
      busy = true
      const chosen = subSelections.map((selection) => ({ ...selection }))
      const counts = subObjectCounts(chosen)
      const owners = []
      for (const selection of chosen) {
        if (!owners.includes(selection.objectId)) owners.push(selection.objectId)
      }
      // 先写回选择（客户端状态），原动作通过 `meshEditSelection()`/子选择读到它。
      writeSubSelection(chosen)
      ids = owners
      setSelection(owners)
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
      const output =
        `已选择 ${chosen.length} 个${subSpec.label}` +
        `（${formatSubObjectCounts(chosen) || '子对象'}），执行「${actionTitle}」。`
      return {
        ok: true,
        active: false,
        ids: owners,
        subSelections: chosen,
        subCount: chosen.length,
        counts,
        output,
        close: false,
        executed: false,
        pending: thenable(result) ? Promise.resolve(result) : null,
      }
    }
    if (subSpec !== null && subSpec.required === true) {
      return failPrompt(`请选择${subSpec.label}（可点提示行的「顶点 / 边 / 面」切换档位）。`)
    }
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
    const counts = subObjectCounts(subSelections)
    return {
      active,
      commandId,
      title,
      stage: active ? 'awaitSelection' : 'idle',
      ids: [...ids],
      originalIds: [...originalIds],
      count: subSelections.length > 0 ? subSelections.length : ids.length,
      label: spec.label,
      min: spec.min,
      max: spec.max === Number.POSITIVE_INFINITY ? null : spec.max,
      editable: spec.editable,
      channel: subChannelActive() ? 'sub' : 'object',
      subSelections: subSelections.map((selection) => ({ ...selection })),
      subCount: subSelections.length,
      subCounts: counts,
      subMode: currentSubMode(),
      subLabel: spec.subObjects?.label ?? null,
      subMin: spec.subObjects?.min ?? null,
      subMax:
        spec.subObjects === null || spec.subObjects.max === Number.POSITIVE_INFINITY
          ? null
          : spec.subObjects.max,
      subKinds: spec.subObjects?.kinds === null || spec.subObjects === null
        ? null
        : [...spec.subObjects.kinds],
      subRequired: spec.subObjects?.required === true,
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
    handleSubPick,
    handleSubBox,
    switchSubMode,
    complete: completeSelection,
    cancel,
    submitInput,
    isActive,
    state,
    dispose,
  }
}
