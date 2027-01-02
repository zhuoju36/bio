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
  MESH_SUB_MODE_LABELS,
  SUB_SELECTION_KINDS,
  isPolySurfaceSubKind,
  meshSubModeOfKind,
  normalizeSubMode,
  normalizeSubSelection,
  normalizeSubSelectionList,
  subSelectionKey,
  subSelectionKindForMode,
} from './geo-subobject.js'
import { t } from './i18n.js'

/** 选择元数据缺省标签（命令没写 label 时的兜底）。 */
const DEFAULT_SELECTION_LABEL = t('cad3d.panel.object')
/** 子对象元数据缺省标签。 */
const DEFAULT_SUB_LABEL = t('cad3d.index.sub-object')
/** 子对象三档/五 kind 的默认全集（命令没写 kinds 时网格三档；见 normalizeSubObjectSpec）。 */
const DEFAULT_SUB_SELECTION_KINDS = Object.freeze([
  'mesh-vertex',
  'mesh-edge',
  'mesh-face',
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
 *   checkGroup:Function|null, subObjects:object|null}}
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
    action: isNonEmptyString(source.action) ? source.action : t('cad3d.panel.edit'),
    editable: source.editable !== false,
    check: typeof source.check === 'function' ? source.check : null,
    checkGroup: typeof source.checkGroup === 'function' ? source.checkGroup : null,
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
    ? spec.kinds.filter((kind) => SUB_SELECTION_KINDS.includes(kind))
    : []
  return {
    min,
    max,
    kinds: kinds.length === 0 ? null : [...new Set(kinds)],
    label: isNonEmptyString(spec.label) ? spec.label : DEFAULT_SUB_LABEL,
    action: isNonEmptyString(spec.action) ? spec.action : t('cad3d.panel.edit'),
    required: spec.required === true,
  }
}

function kindLabel(kind) {
  return GEO_KIND_LABELS[kind] ?? (typeof kind === 'string' && kind !== '' ? kind : t('cad3d.panel.object'))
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
  if (typeof id !== 'string' || id === '') return t('cad3d.commandsession.an-empty-id-appeared-in-the-selection')
  const object = findObject(state?.document, id)
  if (object === undefined || object === null) {
    return t('cad3d.commandsession.selected-p0-no-longer-exists-select-again', { p0: id })
  }
  if (normalized.kinds !== null && !normalized.kinds.includes(object.kind)) {
    return (
      t('cad3d.commandsession.selected-p0-is-p1-not-p2', { p0: id, p1: kindLabel(object.kind), p2: normalized.label }) +
      t('cad3d.commandsession.select-p0-again', { p0: normalized.label })
    )
  }
  if (normalized.editable) {
    const style = effectiveGeoStyle(state?.document, object)
    if (style.visible !== true) return t('cad3d.commandsession.selected-p0-is-hidden-cannot-p1', { p0: id, p1: normalized.action })
    if (style.locked === true) {
      return t('cad3d.commandsession.selected-p0-is-on-a-locked-layer-cannot-p1', { p0: id, p1: normalized.action })
    }
  }
  if (normalized.check !== null) {
    let custom = null
    try {
      custom = normalized.check(state, object)
    } catch {
      // 命令的判断函数坏掉时不能把会话卡死：按“不符合”处理并给可操作原因。
      custom = t('cad3d.commandsession.selected-p0-could-not-be-validated-select-p1', { p0: id, p1: normalized.label })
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
  if (list.length === 0) return t('cad3d.commandsession.select-p0', { p0: normalized.label })
  if (list.length < normalized.min) {
    return (
      t('cad3d.commandsession.select-at-least-p0-p1', { p0: normalized.min, p1: normalized.label }) +
      t('cad3d.commandsession.currently-p0', { p0: list.length })
    )
  }
  if (list.length > normalized.max) {
    return (
      t('cad3d.commandsession.select-at-most-p0-p1', { p0: normalized.max, p1: normalized.label }) +
      t('cad3d.commandsession.currently-p0', { p0: list.length })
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
  if (normalized.max === Number.POSITIVE_INFINITY) return t('cad3d.commandsession.at-least-p0', { p0: normalized.min })
  if (normalized.max === normalized.min) return t('cad3d.commandsession.p0-required', { p0: normalized.min })
  return t('cad3d.commandsession.p0-p1-required', { p0: normalized.min, p1: normalized.max })
}

/** 子对象数量要求的短语（与对象同一口径）。 */
export function formatSubObjectRequirement(subSpec) {
  const normalized = normalizeSubObjectSpec(subSpec)
  if (normalized === null) return t('cad3d.commandsession.at-least-1')
  if (normalized.max === Number.POSITIVE_INFINITY) return t('cad3d.commandsession.at-least-p0', { p0: normalized.min })
  if (normalized.max === normalized.min) return t('cad3d.commandsession.p0-required', { p0: normalized.min })
  return t('cad3d.commandsession.p0-p1-required', { p0: normalized.min, p1: normalized.max })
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
  if (normalized === null) return t('cad3d.commandsession.sub-object-data-is-incomplete-select-again')
  const object = findObject(state?.document, normalized.objectId)
  if (object === undefined || object === null) {
    return t('cad3d.commandsession.selected-p0-no-longer-exists-select-again', { p0: normalized.objectId })
  }
  // P261：子对象家族由 kind 决定（poly-* 属于多重曲面，mesh-* 属于网格）。
  // 只按对象是否存在/可见/锁定来判断会把“多重曲面面”塞进网格命令。
  const family = isPolySurfaceSubKind(normalized.kind) ? 'polysurface' : 'mesh'
  const familyLabel = family === 'polysurface' ? t('cad3d.panel.polysurface') : t('cad3d.ribbon.tab.mesh')
  if (object.kind !== family) {
    return t('cad3d.commandsession.selected-p0-is-not-p1-its-p2-cannot-be-selected', { p0: normalized.objectId, p1: familyLabel, p2: subObjectKindLabel(normalized.kind) })
  }
  const subSpec = normalizedSpec.subObjects
  if (subSpec === null) return t('cad3d.commandsession.the-current-command-does-not-accept-p0-selection', { p0: DEFAULT_SUB_LABEL })
  if (subSpec.kinds !== null && !subSpec.kinds.includes(normalized.kind)) {
    return (
      t('cad3d.commandsession.the-selection-is-a-p1-of-p0', { p0: familyLabel, p1: subObjectKindLabel(normalized.kind) }) +
      t('cad3d.commandsession.the-current-command-accepts-only-p0-select-again', { p0: subSpec.kinds.map(subObjectKindLabel).join(' / ') })
    )
  }
  const style = effectiveGeoStyle(state?.document, object)
  if (style.visible !== true) {
    return t('cad3d.commandsession.p0-p1-is-hidden-its-p2-cannot-be-selected', { p0: familyLabel, p1: normalized.objectId, p2: subObjectKindLabel(normalized.kind) })
  }
  if (style.locked === true) {
    return t('cad3d.commandsession.p0-p1-is-on-a-locked-layer-its-p2-cannot-be', { p0: familyLabel, p1: normalized.objectId, p2: subObjectKindLabel(normalized.kind) })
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
  if (list.length === 0) return t('cad3d.commandsession.select-p0', { p0: subSpec.label })
  if (list.length < subSpec.min) {
    return (
      t('cad3d.commandsession.select-at-least-p0-p1', { p0: subSpec.min, p1: subSpec.label }) +
      t('cad3d.commandsession.currently-p0', { p0: list.length })
    )
  }
  if (list.length > subSpec.max) {
    return (
      t('cad3d.commandsession.select-at-most-p0-p1', { p0: subSpec.max, p1: subSpec.label }) +
      t('cad3d.commandsession.currently-p0', { p0: list.length })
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
    return t('cad3d.commandsession.select-p0-click-the-mode-chips-in-the-prompt', { p0: normalizedSpec.subObjects.label })
  }
  return selectionSpecReason(state, ids, normalizedSpec)
}

/**
 * 规范化“选择计划”（P254/C2）：一条命令可能要求一组对象（旧口径），也可能要求
 * **多组**有序输入（布尔第一组/第二组、按曲线修剪的曲面+切割曲线）。
 *
 * 接受三种写法，全部归一到 `{steps: 规范化 spec[]}`：
 *  - `selection: {label, kinds, min, subObjects, ...}` —— 单步（C0/C1/C3 旧口径）；
 *  - `selection: [{...}, {...}]` —— 多步（C2 新口径）；
 *  - `selection: {steps: [{...}, {...}]}`（`groups` 同义）—— 显式多步。
 *
 * 空数组 / 畸形输入回落成“任意对象 ≥1”的单步，保证会话永远不会进入 0 步的
 * 不可完成状态。
 *
 * **C2 + C3 边界（C4 显式化）**：子对象通道只在**单步计划**生效。多步计划里
 * 若某一步声明了 `subObjects`，规范化时丢弃这份能力（step 的 `subObjects` 置
 * null）：多组的“确认本组 → 下一组”与子对象的“有候选就执行”是两套完成语义，
 * 混在一起会出现“第 1 组选完面就执行命令、第 2 组永远问不到”的半吊子状态。
 * 需要子对象输入的命令（删除、按边拆分、网格编辑…）都是单步，不受影响；将来
 * 真要有“多组 + 子对象”的命令，必须先在会话层补 per-group 子对象快照。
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
  const rawSteps = specs.length === 0 ? [normalizeSelectionSpec(null)] : specs
  const steps =
    rawSteps.length > 1
      ? rawSteps.map((step) =>
          step.subObjects === null ? step : { ...step, subObjects: null },
        )
      : rawSteps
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

/**
 * 一步对象选择的问题（数量 / 类型 / 可编辑 / 组级属性）。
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
    return { reason: t('cad3d.commandsession.select-p0', { p0: normalized.label }), kind: 'count' }
  }
  if (list.length < normalized.min) {
    return {
      reason:
        t('cad3d.commandsession.select-at-least-p0-p1', { p0: normalized.min, p1: normalized.label }) +
        t('cad3d.commandsession.currently-p0', { p0: list.length }),
      kind: 'count',
    }
  }
  if (list.length > normalized.max) {
    return {
      reason:
        t('cad3d.commandsession.select-at-most-p0-p1', { p0: normalized.max, p1: normalized.label }) +
        t('cad3d.commandsession.currently-p0', { p0: list.length }),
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
      custom = t('cad3d.commandsession.selected-p0-could-not-be-validated-select-again', { p0: normalized.label })
    }
    if (typeof custom === 'string' && custom !== '') return { reason: custom, kind: 'object' }
  }
  return null
}

/**
 * 把一份选择按“选择计划”的顺序拆成各组（P254/C2）。
 *
 * 规则（确定性、保序）：
 *  - 依次看每个 id，放进**第一个**“类型允许且未达上限”的步骤；
 *  - 组内保持原始顺序（放样截面/扫掠轨道/布尔 a/b 的顺序语义都在这里）；
 *  - 哪一步都放不进去的 id 进 `unmatched`（类型不对、对象已删除、或所有
 *    匹配步骤都已满）。`unmatched` 不静默丢弃，完成闸门会报原因。
 *
 * 类型闸门只看 `kinds`（不看 `check`/可编辑/子对象）：这样“选了一条开放曲线
 * 去修剪”会落到“切割曲线”那一步并由 `check` 报错，而不是变成无归属的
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

function unmatchedPlanReason(state, id) {
  const object = findObject(state?.document, id)
  if (object === undefined || object === null) {
    return t('cad3d.commandsession.selected-p0-no-longer-exists-select-again', { p0: id })
  }
  return t('cad3d.commandsession.selected-p0-is-p1-and-cannot-be-used-for-this', { p0: id, p1: kindLabel(object.kind) })
}

function planGroupPrefix(index, stepCount) {
  return stepCount > 1 ? t('cad3d.commandsession.group-p0-p1', { p0: index + 1, p1: stepCount }) : ''
}

/**
 * 多组计划的整体判定：满足返回 null，否则返回带组号的可操作原因。
 *
 * 单步计划直接委托 {@link selectionSpecReason}，保证 C0/C1 文案逐字不变。
 * 组内已有对象但类型/属性不对的原因优先于“还没选够”，这样用户先看到该改的
 * 哪一个。跨组重复对象由会话在完成闸门另判（拆组本身不会重复）。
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
  for (let index = 0; index < plan.steps.length; index += 1) {
    const issue = selectionStepIssue(state, groups[index], plan.steps[index])
    if (issue !== null && issue.kind !== 'count') {
      return `${planGroupPrefix(index, plan.steps.length)}${issue.reason}`
    }
  }
  if (unmatched.length > 0) {
    return unmatchedPlanReason(state, unmatched[0])
  }
  for (let index = 0; index < plan.steps.length; index += 1) {
    const issue = selectionStepIssue(state, groups[index], plan.steps[index])
    if (issue !== null) {
      return `${planGroupPrefix(index, plan.steps.length)}${issue.reason}`
    }
  }
  return null
}

/**
 * C2 + C3 的统一预选判定：单步计划保留子对象通道（C3），多步计划走组判定（C2）。
 *
 * 命令包装、Enter 完成、Esc 恢复共用这一份，避免两套口径分叉。
 *
 * @param {object} state
 * @param {unknown} ids 对象候选
 * @param {unknown} subSelections 子对象候选
 * @param {unknown} selection 选择元数据（单 spec / 多步计划）
 */
export function selectionPlanCandidateReason(state, ids, subSelections, selection) {
  const plan = normalizeSelectionPlan(selection)
  if (plan.steps.length === 1) {
    return selectionCandidateReason(state, ids, subSelections, plan.steps[0])
  }
  return selectionPlanReason(state, ids, plan)
}

/**
 * 预选里**逐个非法**的候选（C4）：类型不对 / 不存在 / 不可编辑 / 命令 `check`
 * 拒绝 / 多组时哪一步都放不进去。返回 `[{id, reason, group}]`，顺序 = 候选顺序。
 *
 * 与 {@link selectionPlanReason} 分开：后者只给一句整体原因（用于提示行），这里
 * 要的是“哪些 id 可以被忽略”，供提示行的「忽略无效项 / Select 重选」做可操作
 * 处理。组级 `checkGroup` 的属性说不清是哪一个 id 的错，不列进本清单——它仍由
 * Enter 闸门 / 入会话首报原因呈现，用户可整体重选。
 *
 * @param {object} state 几何会话快照
 * @param {unknown} ids 候选选择（按选择顺序）
 * @param {unknown} selection 选择元数据（单 spec / 多步计划）
 * @returns {{id:string, reason:string, group:number|null}[]}
 */
export function invalidSelectionEntries(state, ids, selection) {
  const plan = normalizeSelectionPlan(selection)
  const list = normalizeSelectionIds(ids)
  const entries = []
  if (plan.steps.length === 1) {
    for (const id of list) {
      const reason = selectionObjectReason(state, id, plan.steps[0])
      if (reason !== null) entries.push({ id, reason, group: 0 })
    }
    return entries
  }
  const { groups, unmatched } = allocateSelectionGroups(state, list, plan)
  for (let index = 0; index < groups.length; index += 1) {
    for (const id of groups[index]) {
      const reason = selectionObjectReason(state, id, plan.steps[index])
      if (reason !== null) entries.push({ id, reason, group: index })
    }
  }
  for (const id of unmatched) {
    entries.push({ id, reason: unmatchedPlanReason(state, id), group: null })
  }
  return entries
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
    list.length === 0 ? t('cad3d.commandsession.n-0-selected') : t('cad3d.commandsession.p0-selected-p1', { p0: list.length, p1: detail })
  const subMode = normalizeSubMode(options.subMode)
  const modeText = subMode === null ? '' : `${MESH_SUB_MODE_LABELS[subMode]}·`
  return (
    t('cad3d.commandsession.p0-select-p1', { p0: prefix, p1: subSpec.label }) +
    `（${formatSubObjectRequirement(subSpec)}，${modeText}${selected}）— ` +
    t('cad3d.commandsession.click-window-select-shift-adds-ctrl-removes')
  )
}

/**
 * dock 提示行文案（与视口窄条共用同一句话，避免两处提示漂移）。
 *
 * 多组时带“第 x/y 组”与“Enter 确认本组，Esc 回退”；单组文案与 C1 逐字一致，
 * 既有验收不需要改。`subobjectCount` 用于“命令不吃子对象、但用户已有子选择”
 * 的只读保留提示（C2）。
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
  const stepText = stepCount > 1 ? t('cad3d.commandsession.group-p0-p1-2', { p0: stepIndex + 1, p1: stepCount }) : ''
  const keyHint =
    stepCount > 1
      ? t('cad3d.commandsession.click-window-select-shift-adds-ctrl-removes-2')
      : t('cad3d.commandsession.click-window-select-shift-adds-ctrl-removes')
  const subobjectCount =
    Number.isFinite(options.subobjectCount) && options.subobjectCount > 0
      ? Math.floor(options.subobjectCount)
      : 0
  const subobjectText = subobjectCount > 0 ? t('cad3d.commandsession.keep-the-current-p0-sub-object-selections', { p0: subobjectCount }) : ''
  return (
    t('cad3d.commandsession.p0-select-p1', { p0: prefix, p1: normalized.label }) +
    t('cad3d.commandsession.p0-p1-p2-selected', { p0: stepText, p1: formatSelectionRequirement(normalized), p2: total }) +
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
 * @param {(message:string, kind?:string) => void} [options.notify]
 * @param {() => void} [options.refresh] 功能区/面板刷新
 * @param {() => object} [options.getSubSelection] 子对象状态快照
 *   （`{mode, subMode, selections}`，C3 子对象通道用）
 * @param {(selections:object[]) => void} [options.setSubSelection] 写回子对象状态
 *   （客户端临时状态，不写文档；视口高亮随之刷新）
 * @param {(mode:string) => void} [options.setSubMode] 切档（vertex/edge/face）
 * @param {(on:boolean) => void} [options.setSubObjectMode] 开关子对象模式
 * @param {(kind:string, text:string) => boolean} [options.record] 往命令历史追加
 *   一条选择阶段记录（C4：进入/推进/回退/忽略/重选/撤回/失败/完成/取消）
 * @param {() => (boolean|void)} [options.openDock] 进入选择阶段时把底部 dock 切到
 *   「命令」标签（P302 起提示/选项/输入只在命令标签里；不切过去用户点了命令
 *   却看不到任何提示）。与 P289 曲面命令启动自动切标签同一口径。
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
  const recordEvent = typeof options.record === 'function' ? options.record : () => false
  const openDock = typeof options.openDock === 'function' ? options.openDock : () => false

  let active = false
  let commandId = null
  let title = ''
  /** 当前步骤的 selection spec（多组时随 `stepIndex` 切换）。 */
  let spec = normalizeSelectionSpec(null)
  /** C2：多组/有序选择计划以及已确认的组。 */
  let plan = normalizeSelectionPlan(null)
  let stepIndex = 0
  let groups = []
  /** 完成时调用的原命令动作（删除/隐藏/移动点）。 */
  let executor = null
  /** 进入选择阶段前的选择：Esc 取消时恢复它（只改选择，零写入）。 */
  let originalIds = []
  let ids = []
  /** 子对象通道（C3）：与 `ids` 互斥，同一时刻只有一种候选。 */
  let subSelections = []
  /** 进入前子对象状态：Esc 恢复（模式/档位/选择都还原）。 */
  let originalSubSelections = []
  /** C2：不吃子对象的命令也保留子选择快照，提示行/状态可读、清理逻辑不误删。 */
  let preservedSubSelections = []
  let originalSubMode = 'face'
  let originalSubObjectMode = false
  /** 会话为 `subObjects.required` 临时打开子对象模式：结束时要还回去。 */
  let forcedSubObjectMode = false
  let error = ''
  let busy = false
  let listening = false
  let promptText = ''
  /** C4：上一条写进命令历史的文本（同一句话不重复刷屏）。 */
  let lastHistoryText = ''

  /** C4：历史记录（dock 命令历史）。record 未注入/抛错都不影响选择本身。 */
  function noteHistory(kind, text) {
    const value = typeof text === 'string' ? text.trim() : ''
    if (value === '' || value === lastHistoryText) return false
    lastHistoryText = value
    try {
      return recordEvent(kind, value) === true
    } catch {
      return false
    }
  }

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

  function syncStepSpec() {
    spec = currentStep()
    return spec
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
      const allowed = spec.subObjects.kinds ?? DEFAULT_SUB_SELECTION_KINDS
      const active = currentSubMode()
      for (const mode of ['vertex', 'edge', 'face']) {
        // 按命令允许的 kind 找这一档（poly-face 与 mesh-face 都显示「面」）。
        const kind = subSelectionKindForMode(allowed, mode)
        if (kind === null || !allowed.includes(kind)) continue
        result.push({
          label: MESH_SUB_MODE_LABELS[mode],
          value: '',
          active: active === mode && subSnapshot().mode === true,
          title: t('cad3d.commandsession.switch-to-p0-sub-object-selection-existing', { p0: MESH_SUB_MODE_LABELS[mode] }),
          run: () => switchSubMode(mode),
        })
      }
    }
    result.push({
      label: t('cad3d.commandsession.finish-enter'),
      value: '',
      title:
        plan.steps.length > 1
          ? t('cad3d.commandsession.confirm-this-group-s-selection-the-command-runs')
          : t('cad3d.commandsession.run-the-command-with-the-current-selection'),
      run: () => completeSelection(),
    })
    // C4：预选里有非法项时，给两个可操作出口——「忽略无效项」把这个 id 从
    // 候选里去掉（其余顺序不变），「Select 重选」清空本组候选重新点选。
    const invalid = invalidEntries()
    if (invalid.length > 0) {
      result.push({
        label: t('cad3d.commandsession.ignore-invalid-items-p0', { p0: invalid.length }),
        value: '',
        title: t('cad3d.commandsession.remove-p0-invalid-preselect-objects-from-the', { p0: invalid.length }),
        run: () => ignoreInvalid(),
      })
    }
    // C4：命令内 Select 选项（Rhino 口径）：本组已有候选时，一键清空并重选；
    // 与命令行 `select` / `sel` / `选择` / `重选` 同义。没有候选时没有“再选一次”
    // 的意义，不显示，避免提示行噪音。
    if (invalid.length > 0 || ids.length > 0 || subSelections.length > 0) {
      result.push({
        label: t('cad3d.commandsession.reselect'),
        value: '',
        title: t('cad3d.commandsession.clear-this-group-s-candidates-and-select-again'),
        run: () => reselect(),
      })
    }
    if (stepIndex > 0) {
      result.push({
        label: t('cad3d.commandsession.back-esc'),
        value: '',
        title: t('cad3d.commandsession.return-to-the-previous-group-and-select-again'),
        run: () => previousStep(),
      })
    } else {
      result.push({
        label: t('cad3d.commandsession.cancel-esc'),
        value: '',
        title: t('cad3d.commandsession.cancel-this-selection-write-nothing-and-restore'),
        run: () => cancel(),
      })
    }
    return result
  }

  /** C4：当前候选里的非法预选（按候选顺序）；子对象通道用子对象自己的判定。 */
  function invalidEntries() {
    if (!active) return []
    if (subChannelActive()) return []
    if (ids.length === 0) return []
    const state = getState()
    return invalidSelectionEntries(state, ids, plan)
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
      promptText = selectionPromptText(spec, ids.length, {
        title,
        error,
        stepIndex,
        stepCount: plan.steps.length,
        subobjectCount: spec.subObjects === null ? preservedSubSelections.length : 0,
      })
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
          : t('cad3d.commandsession.p0-p1-selected', { p0: subSelections.length, p1: spec.subObjects?.label ?? t('cad3d.index.sub-object') }) +
              `${formatSubObjectCounts(subSelections) || t('cad3d.commandsession.none')}）；` +
              t('cad3d.commandsession.shift-adds-ctrl-removes-enter-finishes-esc'),
      )
    } else {
      const stepText = plan.steps.length > 1 ? t('cad3d.commandsession.group-p0-p1-3', { p0: stepIndex + 1, p1: plan.steps.length }) : ''
      setHint(
        error !== ''
          ? error
          : t('cad3d.commandsession.p0-p1-selected-p2', { p0: ids.length, p1: spec.label, p2: stepText }) +
              t('cad3d.commandsession.shift-adds-ctrl-removes-enter-finishes-esc'),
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

  /** 视口里按 Enter/Esc/Backspace 时焦点通常在 canvas/body，只能靠全局监听收键。 */
  function onGlobalKeyDown(event) {
    if (!active) return
    if (event?.defaultPrevented === true) return
    if (isEditableTarget(event?.target)) return
    if (event.key === 'Escape') {
      event.preventDefault?.()
      event.stopPropagation?.()
      // C2：多组时 Esc 先回退上一组；第 1 组 / 单组时取消（零写入）。
      previousStep()
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault?.()
      event.stopPropagation?.()
      completeSelection()
      return
    }
    // C4：Backspace 撤回最后一个候选（只改客户端选择，不写文档）。没有候选时
    // 不吞键，交回浏览器/绘制会话的默认行为。
    if (event.key === 'Backspace' && backspace() === true) {
      event.preventDefault?.()
      event.stopPropagation?.()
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
    if (normalized === null) return failPrompt(t('cad3d.commandsession.unknown-sub-object-mode-p0', { p0: String(mode) }))
    const subSpec = spec.subObjects
    if (subSpec === null) return failPrompt(t('cad3d.commandsession.p0-does-not-support-sub-object-selection', { p0: title }))
    const kind = subSelectionKindForMode(subSpec.kinds ?? DEFAULT_SUB_SELECTION_KINDS, normalized)
    if (subSpec.kinds !== null && !subSpec.kinds.includes(kind)) {
      return failPrompt(
        t('cad3d.commandsession.p0-accepts-only-p1', { p0: title, p1: subSpec.kinds.map(subObjectKindLabel).join(' / ') }) +
          t('cad3d.commandsession.cannot-switch-to-p0', { p0: MESH_SUB_MODE_LABELS[normalized] }),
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
    noteHistory('info', t('cad3d.commandsession.switched-to-p0-sub-object-selection-candidates', { p0: MESH_SUB_MODE_LABELS[normalized] }))
    return { ok: true, active: true, subMode: normalized, subCount: 0 }
  }

  function failPrompt(message) {
    const text = typeof message === 'string' && message !== '' ? message : t('cad3d.commandsession.the-current-selection-does-not-meet-the-command')
    updatePrompt(text)
    say(text, 'warn')
    noteHistory('hint', t('cad3d.commandsession.p0-selection-failed-p1', { p0: title, p1: text }))
    return { ok: false, active: true, ids: [...ids], message: text }
  }

  /**
   * 非法预选的「忽略无效项」（C4）：把每个非法 id 从候选里去掉（组内顺序不变），
   * 只改客户端选择、不写文档；剩下的候选是否合格仍由 Enter 闸门判定。
   *
   * 这是“可操作处理”的一半：用户不想为了一两个选错的对象把整批重选一遍时，
   * 一键剔除即可；另一半是 {@link reselect}（Select 选项，整体重选）。
   *
   * @param {{history?:boolean}} [actionOptions]
   * @returns {object}
   */
  function ignoreInvalid(actionOptions = {}) {
    if (!active) return { ok: false, active: false }
    if (busy) return { ok: false, busy: true }
    const entries = invalidEntries()
    if (entries.length === 0) {
      const message = t('cad3d.commandsession.there-are-no-invalid-candidates-to-ignore')
      say(message, 'info')
      return { ok: false, active: true, ids: [...ids], message }
    }
    const drop = new Set(entries.map((entry) => entry.id))
    ids = ids.filter((id) => !drop.has(id))
    for (let index = 0; index < groups.length; index += 1) {
      groups[index] = groups[index].filter((id) => !drop.has(id))
    }
    setSelection(ids)
    updatePrompt('')
    refresh()
    const detail = entries.map((entry) => `${entry.id}（${entry.reason}）`).join('；')
    const output =
      t('cad3d.commandsession.ignored-p0-invalid-preselections-p1', { p0: entries.length, p1: detail }) +
      t('cad3d.commandsession.p0-candidates-remain-order-unchanged', { p0: ids.length })
    if (actionOptions?.history !== false) noteHistory('info', output)
    return {
      ok: true,
      active: true,
      ignored: entries.map((entry) => entry.id),
      ids: [...ids],
      count: ids.length,
      output,
      close: false,
      executed: false,
    }
  }

  /**
   * 命令内 Select 选项（C4）：清空本组候选并重新选择。
   *
   * 只清**当前组**：多组计划里已确认的前一组保留（与 Esc 回退不同，重选不
   * 改变组号）；不写文档，不动进入前的选择快照（Esc 仍能整体恢复）。
   *
   * @param {{history?:boolean}} [actionOptions]
   * @returns {object}
   */
  function reselect(actionOptions = {}) {
    if (!active) return { ok: false, active: false }
    if (busy) return { ok: false, busy: true }
    const previous = subSelections.length > 0 ? subSelections.length : ids.length
    ids = []
    if (groups[stepIndex] !== undefined) groups[stepIndex] = []
    setSelection([])
    if (subSelections.length > 0) writeSubSelection([])
    updatePrompt('')
    refresh()
    const stepText = plan.steps.length > 1 ? t('cad3d.commandsession.group-p0-p1-4', { p0: stepIndex + 1, p1: plan.steps.length }) : t('cad3d.commandsession.this-group')
    const output =
      t('cad3d.commandsession.reselected-select-p0-candidates-cleared', { p0: stepText }) +
      (previous > 0 ? t('cad3d.commandsession.was-p0', { p0: previous }) : '') +
      t('cad3d.commandsession.click-window-select-again')
    if (actionOptions?.history !== false) noteHistory('info', output)
    return {
      ok: true,
      active: true,
      reselected: true,
      ids: [],
      count: 0,
      step: stepIndex + 1,
      stepCount: plan.steps.length,
      output,
      close: false,
      executed: false,
    }
  }

  /**
   * 选择阶段 Backspace（C4）：撤回**最后一个**候选（对象或子对象通道，LIFO）。
   *
   * 只改会话候选与客户端选择，不写文档；候选为空时返回 false，让调用方把
   * Backspace 交回默认行为（绘制会话 / 输入框）。
   *
   * @returns {boolean}
   */
  function backspace() {
    if (!active || busy) return false
    if (subSelections.length > 0) {
      const removed = subSelections[subSelections.length - 1]
      const rest = subSelections.slice(0, -1)
      applySubSelections(rest)
      noteHistory(
        'info',
        t('cad3d.commandsession.removed-the-last-sub-object-candidate-p0', { p0: subObjectKindLabel(removed.kind) }) +
          t('cad3d.commandsession.p0-p1-remaining', { p0: removed.objectId, p1: rest.length }),
      )
      return true
    }
    if (ids.length > 0) {
      const removed = ids[ids.length - 1]
      applyIds(ids.slice(0, -1))
      noteHistory('info', t('cad3d.commandsession.removed-the-last-candidate-p0-p1-remaining', { p0: removed, p1: ids.length }))
      return true
    }
    if (active) say(t('cad3d.commandsession.there-are-no-candidates-to-remove-in-this'), 'info')
    return false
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
            t('cad3d.commandsession.groups-p0-and-p1-cannot-select-the-same-object', { p0: seen.get(id) + 1, p1: index + 1, p2: id }) +
            t('cad3d.commandsession.choose-different-objects-for-the-two-groups')
          )
        }
        seen.set(id, index)
      }
    }
    return null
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
      return { ok: false, message: t('cad3d.commandsession.a-geometry-operation-is-running-please-wait') }
    }
    if (state?.loaded !== true) {
      const reason =
        typeof state?.lastError === 'string' && state.lastError !== ''
          ? state.lastError
          : t('cad3d.controlpoints.the-geometry-document-is-not-loaded-yet')
      return { ok: false, message: reason }
    }
    if (!isNonEmptyString(request.commandId)) {
      return { ok: false, message: t('cad3d.commandsession.the-command-selection-session-is-missing-a') }
    }
    commandId = request.commandId
    title = isNonEmptyString(request.title) ? request.title : request.commandId
    plan = normalizeSelectionPlan(request.plan ?? request.spec)
    stepIndex = 0
    syncStepSpec()
    executor = typeof request.run === 'function' ? request.run : null
    originalIds = normalizeSelectionIds(getSelectedIds())
    const subState = subSnapshot()
    originalSubSelections = normalizeSubSelectionList(subState.selections)
    preservedSubSelections = originalSubSelections.map((selection) => ({ ...selection }))
    originalSubMode = normalizeSubMode(subState.subMode) ?? 'face'
    originalSubObjectMode = subState.mode === true
    subSelections =
      spec.subObjects !== null && originalSubObjectMode
        ? originalSubSelections.map((selection) => ({ ...selection }))
        : []
    forcedSubObjectMode = false
    // C2：先按计划把当前选择拆组；能确认的前几组保留为已确认，从第一个不满足
    // 的步骤开始，用户不必把已经选好的第一组再选一遍。
    const allocation = allocateSelectionGroups(state, originalIds, plan)
    groups = allocation.groups.map((group) => [...group])
    let startIndex = 0
    for (let index = 0; index < plan.steps.length; index += 1) {
      if (selectionStepIssue(state, groups[index], plan.steps[index]) !== null) {
        startIndex = index
        break
      }
    }
    stepIndex = startIndex
    syncStepSpec()
    ids = [...groups[startIndex]]
    for (const id of allocation.unmatched) {
      if (!ids.includes(id)) ids.push(id)
    }
    // 命令要求子对象、但当前不在子对象模式：临时打开并切到命令允许的第一档，
    // 否则用户进入会话后点网格只会选到整个对象，命令永远无法完成。
    if (spec.subObjects !== null && spec.subObjects.required && originalSubObjectMode !== true) {
      const allowed = spec.subObjects.kinds ?? DEFAULT_SUB_SELECTION_KINDS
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
    // P302/P309：提示/选项/输入都在底部 dock 的「命令」标签里。先切过去再写
    // 提示，否则从功能区启动的选择命令会把提示写进看不见的 AI 标签。
    try {
      openDock()
    } catch {
      // dock 未挂载（Node 测试）：选择会话本身照常工作。
    }
    listen(true)
    // 进入时选择非空但不合格（例如选中圆去执行「移动点」）：直接把原因写在
    // 提示行，用户不必按一次 Enter 才知道要重选。子对象通道优先。
    let initialReason = ''
    if (subSelections.length > 0) {
      initialReason = subObjectSpecReason(state, subSelections, spec) ?? ''
    } else if (ids.length > 0 && spec.subObjects?.required !== true) {
      initialReason =
        (plan.steps.length > 1
          ? selectionStepIssue(state, ids, spec)?.reason
          : selectionSpecReason(state, ids, spec)) ?? ''
    }
    updatePrompt(initialReason)
    refresh()
    // C4：会话一进入就写一条命令历史，用户事后能看出“命令启动后停在选择阶段、
    // 当时要求什么/预选里哪几个不合格”，而不是只有最后一条执行结果。
    lastHistoryText = ''
    const stepText = plan.steps.length > 1 ? t('cad3d.commandsession.group-p0-p1-2', { p0: stepIndex + 1, p1: plan.steps.length }) : ''
    const channelText =
      subSelections.length > 0
        ? t('cad3d.commandsession.p0-p1', { p0: subSelections.length, p1: spec.subObjects?.label ?? t('cad3d.index.sub-object') })
        : t('cad3d.commandsession.preselected-p0', { p0: ids.length })
    noteHistory(
      'info',
      t('cad3d.commandsession.p0-entered-the-selection-phase-p1-p2', { p0: title, p1: stepText, p2: channelText }) +
        (initialReason === '' ? t('cad3d.commandsession.click-or-window-select') : `；${initialReason}`),
    )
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
      return failPrompt(t('cad3d.commandsession.object-p0-s-layer-is-locked-cannot-p1', { p0: String(hit.id ?? ''), p1: spec.action }))
    }
    // 只接受子对象的命令（例如「按选中边拆分」）：对象候选一律拒绝并说明。
    if (
      spec.subObjects?.required === true &&
      hit !== null &&
      hit !== undefined &&
      hit.id !== undefined
    ) {
      return failPrompt(
        t('cad3d.commandsession.p0-accepts-only-p1-click-a-mesh-polysurface-sub', { p0: title, p1: spec.subObjects.label }),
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
    // C2：前面组已选过的对象不能在本组重复选择（布尔/修剪的两组是互斥输入）。
    if (!subtractive) {
      const duplicate = list.find((id) => previousGroupOf(id) >= 0)
      if (duplicate !== undefined) {
        return failPrompt(
          t('cad3d.commandsession.group-p0-already-selected-p1', { p0: previousGroupOf(duplicate) + 1, p1: duplicate }) +
            t('cad3d.commandsession.choose-different-objects-for-the-two-groups'),
        )
      }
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
      return failPrompt(t('cad3d.commandsession.select-at-most-p0-p1-currently-p2', { p0: spec.max, p1: spec.label, p2: next.length }))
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
      return failPrompt(firstInvalid === '' ? t('cad3d.commandsession.the-window-selection-contains-no-p0', { p0: spec.label }) : firstInvalid)
    }
    const subtractive = modifiers?.additive === true
    const additive = modifiers?.append === true
    // C2：框选不能把前面组的对象再选进本组。
    if (!subtractive) {
      const duplicate = kept.find((id) => previousGroupOf(id) >= 0)
      if (duplicate !== undefined) {
        return failPrompt(
          t('cad3d.commandsession.group-p0-already-selected-p1', { p0: previousGroupOf(duplicate) + 1, p1: duplicate }) +
            t('cad3d.commandsession.choose-different-objects-for-the-two-groups'),
        )
      }
    }
    // 组级 check 只在数量已够时判：框选到 1 条不应因为“还没选够”被整体拒绝。
    if (spec.checkGroup !== null && kept.length >= spec.min && kept.length > 0) {
      const groupReason = selectionSpecReason(state, kept, spec)
      if (groupReason !== null) return failPrompt(groupReason)
    }
    // 对象框选同样清掉子对象候选：两个通道互斥。
    clearSubChannel()
    const next = subtractive
      ? ids.filter((id) => !kept.includes(id))
      : additive
        ? [...ids, ...kept.filter((id) => !ids.includes(id))]
        : [...kept]
    if (next.length > spec.max) {
      return failPrompt(t('cad3d.commandsession.select-at-most-p0-p1-currently-p2', { p0: spec.max, p1: spec.label, p2: next.length }))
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
      return failPrompt(t('cad3d.commandsession.p0-does-not-support-sub-object-selection-click', { p0: title, p1: spec.label }))
    }
    const normalized = normalizeSubSelection(selection)
    if (normalized === null) return failPrompt(t('cad3d.commandsession.sub-object-data-is-incomplete-select-again'))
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
      return failPrompt(t('cad3d.commandsession.select-at-most-p0-p1-currently-p2', { p0: subSpec.max, p1: subSpec.label, p2: next.length }))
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
      return failPrompt(t('cad3d.commandsession.p0-does-not-support-sub-object-selection-window', { p0: title, p1: spec.label }))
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
      return failPrompt(firstInvalid === '' ? t('cad3d.commandsession.the-window-selection-contains-no-p0', { p0: subSpec.label }) : firstInvalid)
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
      return failPrompt(t('cad3d.commandsession.select-at-most-p0-p1-currently-p2', { p0: subSpec.max, p1: subSpec.label, p2: next.length }))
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
  function completeSelection(actionOptions = {}) {
    if (!active) return { ok: false, active: false }
    if (busy) return { ok: false, busy: true }
    const history = actionOptions?.history !== false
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
        t('cad3d.commandsession.p0-p1-selected-2', { p0: chosen.length, p1: subSpec.label }) +
        t('cad3d.commandsession.p0-running-p1', { p0: formatSubObjectCounts(chosen) || t('cad3d.index.sub-object'), p1: actionTitle })
      if (history) noteHistory('info', output)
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
      return failPrompt(t('cad3d.commandsession.select-p0-click-the-vertex-edge-face-chips-in', { p0: subSpec.label }))
    }
    // C2：对象通道按“当前组”校验；不是最后一组时只确认并推进，不写文档。
    const issue = selectionStepIssue(state, ids, spec)
    if (issue !== null) return failPrompt(issue.reason)
    groups[stepIndex] = [...ids]
    if (stepIndex < plan.steps.length - 1) {
      stepIndex += 1
      syncStepSpec()
      ids = [...groups[stepIndex]]
      setSelection(ids)
      updatePrompt('')
      refresh()
      const output =
        t('cad3d.commandsession.group-p0-confirmed-select-group-p1', { p0: stepIndex, p1: stepIndex + 1 }) +
        `（${spec.label}）。`
      if (history) noteHistory('info', output)
      return {
        ok: true,
        active: true,
        step: stepIndex + 1,
        stepCount: plan.steps.length,
        ids: [...ids],
        count: ids.length,
        output,
        close: false,
        executed: false,
      }
    }
    const duplicate = duplicateGroupReason(groups)
    if (duplicate !== null) return failPrompt(duplicate)
    for (let index = 0; index < plan.steps.length; index += 1) {
      const groupIssue = selectionStepIssue(state, groups[index], plan.steps[index])
      if (groupIssue !== null) {
        return failPrompt(`${planGroupPrefix(index, plan.steps.length)}${groupIssue.reason}`)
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
        ? t('cad3d.commandsession.selected-p1-objects-in-p0-groups-running-p2', { p0: plan.steps.length, p1: chosen.length, p2: actionTitle })
        : t('cad3d.commandsession.selected-p0-p1-running-p2', { p0: chosen.length, p1: spec.label, p2: actionTitle })
    if (history) noteHistory('info', output)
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
   * 回退（C2）：多组时把当前候选写回本组、退回上一组（不写文档）；第 1 组时
   * 等价取消。
   *
   * @returns {object|boolean} 回退成功返回会话结果对象；第 1 组返回 cancel()。
   */
  function previousStep(actionOptions = {}) {
    if (!active) return false
    if (busy) return false
    if (stepIndex === 0) return cancel(actionOptions)
    groups[stepIndex] = [...ids]
    stepIndex -= 1
    syncStepSpec()
    ids = [...groups[stepIndex]]
    setSelection(ids)
    updatePrompt('')
    refresh()
    const backOutput = t('cad3d.commandsession.returned-to-group-p0-p1', { p0: stepIndex + 1, p1: spec.label })
    if (actionOptions?.history !== false) noteHistory('info', backOutput)
    return {
      ok: true,
      active: true,
      back: true,
      step: stepIndex + 1,
      stepCount: plan.steps.length,
      ids: [...ids],
      count: ids.length,
      output: backOutput,
      close: false,
      executed: false,
    }
  }

  /**
   * 取消：恢复进入前的选择并清提示。**不写文档**——这是“Esc 零写入”的实现点。
   *
   * @param {{silent?:boolean, history?:boolean}} [cancelOptions]
   */
  function cancel(cancelOptions = {}) {
    if (!active) return false
    const label = title
    finish({ restore: true })
    refresh()
    if (cancelOptions?.silent !== true) {
      say(t('cad3d.commandsession.canceled-the-p0-selection-document-not-written', { p0: label }), 'info')
    }
    if (cancelOptions?.history !== false) {
      noteHistory('info', t('cad3d.commandsession.canceled-the-p0-selection-document-not-written-2', { p0: label }))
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
    // dock 会把它拿到的 output 也写进历史；这里统一 `history:false`，避免同一条
    // 记录出现两次（会话自己的 record 负责 chips/键盘路径）。
    if (raw === '') return completeSelection({ history: false })
    const lower = raw.toLowerCase()
    if (['x', 'esc', 'cancel', t('cad3d.dialog.cancel'), t('cad3d.commandsession.exit')].includes(lower)) {
      cancel({ history: false })
      return {
        ok: true,
        output: t('cad3d.commandsession.selection-canceled-document-not-written'),
        close: false,
        executed: false,
        pending: null,
      }
    }
    if (['b', 'back', t('cad3d.commandsession.previous-group'), t('cad3d.commandsession.back')].includes(lower)) {
      const backed = previousStep({ history: false })
      if (typeof backed === 'object' && backed !== null) return { ...backed, pending: null }
      return {
        ok: true,
        output: t('cad3d.commandsession.selection-canceled-document-not-written'),
        close: false,
        executed: false,
        pending: null,
      }
    }
    if (['e', 'enter', 'finish', 'ok', t('cad3d.panel.done'), t('cad3d.commandsession.finish'), t('cad3d.commandsession.ok')].includes(lower)) {
      return completeSelection({ history: false })
    }
    // C4：非法预选的忽略 / 命令内 Select 重选（与提示行 chips 同义）。
    if (['ignore', t('cad3d.commandsession.ignore'), t('cad3d.commandsession.ignore-invalid-items'), t('cad3d.commandsession.ignore-invalid')].includes(lower)) {
      return { ...ignoreInvalid({ history: false }), pending: null }
    }
    if (['select', 'sel', t('cad3d.ribbon.group.select'), t('cad3d.commandsession.reselect-2'), t('cad3d.commandsession.select-again')].includes(lower)) {
      return { ...reselect({ history: false }), pending: null }
    }
    cancel({ silent: true, history: false })
    return null
  }

  function state() {
    // C2：不吃子对象的命令仍把进入前的子选择作为只读快照暴露（验收/提示用）；
    // C3 子对象通道命令则暴露真正的候选。
    const visibleSubSelections =
      spec.subObjects === null ? preservedSubSelections : subSelections
    const counts = subObjectCounts(visibleSubSelections)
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
      step: stepIndex + 1,
      stepCount: plan.steps.length,
      grouped: plan.grouped,
      ordered: plan.ordered,
      groups: groups.map((group) => [...group]),
      channel: subChannelActive() ? 'sub' : 'object',
      subSelections: visibleSubSelections.map((selection) => ({ ...selection })),
      subCount: visibleSubSelections.length,
      subCounts: counts,
      subobjectCount: visibleSubSelections.length,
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
      // C4：预选里逐个非法/可忽略的候选（提示行 chips 的依据）。
      invalid: invalidEntries().map((entry) => ({ ...entry })),
      canIgnore: invalidEntries().length > 0,
      invalidCount: invalidEntries().length,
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
    previous: previousStep,
    cancel,
    submitInput,
    // C4：选择阶段收尾动作（dock/全局键盘/验收直接驱动）。
    backspace,
    reselect,
    ignoreInvalid,
    isActive,
    state,
    dispose,
  }
}
