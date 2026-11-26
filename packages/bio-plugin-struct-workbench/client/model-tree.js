/**
 * 模型树面板（左栏）：按设计稿分十组，每组可折叠、带计数徽标。
 *
 * ```
 * 材料 / 截面 / 节点 / 构件 / 板·墙 / 支座 / 约束 / 预应力·索 /
 * 荷载（样式→工况→组合）/ 施工阶段
 * ```
 *
 * 「材料 / 截面」是**只读定义组**：行不可编辑/删除（编辑仍在功能区「定义」
 * 对话框），点击行选中引用它的构件并过滤底栏构件表——回答"某个截面被哪些
 * 构件用"。它们放在**最前**（材料在截面之前：定义截面要先选材料），因为其余
 * 实体都引用这两类定义，读起来是"先定义、后实例"；节点/构件/板墙紧随其后，
 * 支座/约束等独立实体再往后。
 *
 * ## 10 万构件：拍平 + 虚拟化 + 懒加载（B4）
 *
 * 树是嵌套的，先拍平成行数组（{@link flattenModelTree}）再交给虚拟列表：
 * 组头行**永远在扁平数组里**、不受懒加载限制（条目被截断时组头仍显示真实
 * 计数）；列表组超过 500 条时只拍前 500 条，末尾一行「显示更多（还有 N 个）…」，
 * 点一次追加 500。行 DOM 只保留 `可见行 + 2×overscan` 个，滚动时原地复用。
 *
 * 组头行也参与虚拟化（滚动时会离开窗口）：左栏高度有限，把 10 个组头全部
 * 固定在顶部会挤掉真正需要滚动的条目区。这是任务允许的两种实现之一
 * （"把组头行放在扁平数组里参与虚拟化"）。
 *
 * 为什么**不再按楼层分组**：设计稿左栏是"按对象类型找东西"的导航（用户点
 * 构件看属性、点阶段看活动集），楼层层级属于"分组"这一特化概念，
 * 由 `bio-plugin-struct-multistory` 的服务端 `resolve()` 决定、并按 ADR-0017 §三
 * **不存进文档**。浏览器拿不到那份注册表时按标高回退会造出第二套权威
 * （规则一变，树与真实分组就分叉）。所以 v2 的树只列文档里**确有的实体**，
 * 不再替特化插件解释"哪根构件属于哪一层"。
 *
 * 施工阶段是例外：`documentStages` 是文档里的显式数据（ADR-0022），
 * 阶段活动集 = 前 k 阶段 `activates` 的并集（见 `stages.js`，不是本阶段增量）。
 * 点阶段只改**视图**：树/底栏构件表过滤到活动集，不求解、不改文档。
 *
 * 结点是派生产物（文档没有结点实体），由 `nodes.js` 按结点容差合并；
 * 结点 id 只是本次视图的顺序号，不是持久身份。
 */

import { t } from './i18n.js'
import {
  materialDefinitionLabel,
  memberLabel,
  isSurfaceKind,
  labelFor,
  memberKindTone,
  sectionDefinitionLabel,
  sectionLabel,
} from './labels.js'
import { createLazyArray } from './lazy-array.js'
import {
  supportDofNamesOfMask,
  supportDofSummary,
  supportFixedMaskOf,
} from './support-display.js'
import { usageCount } from './definitions-model.js'
import {
  loadSectionShapesFromVendor,
  openMaterialDialog,
  openSectionDialog,
} from './definitions-dialog.js'
import {
  linkTreeDetail,
  linkTreeLabel,
  requestLinkDelete,
  requestLinkEdit,
} from './link-model.js'
import { requestIsolatedNodeDelete, requestSupportDelete } from './object-actions.js'
import { createPanel } from './panel.js'
import { deriveNodes, readPoint } from './nodes.js'
import { hasMemberReleases } from './releases.js'
import { activeMemberIdSet, readStages } from './stages.js'
import { store as defaultStore } from './store.js'
import { openMassSourceDialog, massSourceRowLabel } from './mass-source-dialog.js'
import { openTimeFunctionDialog, timeFunctionRowLabel } from './time-function-dialog.js'
import { HEADING_STYLE, NOTE_STYLE } from './styles.js'
import { toDisplayAngle, toDisplayPoint } from './units.js'
import { h } from './vdom.js'
import { createVirtualList } from './virtual-list.js'

/**
 * 默认折叠的分组：只有「构件」默认展开。
 *
 * 节点（17 个）必须默认折叠：左栏高度有限，展开后会把构件/荷载/施工阶段
 * 全挤到看不见的底部。节点标题上的计数已经说明有多少个，需要时点开即可。
 * 施工阶段是**动态**的（见 {@link isCollapsedByDefault}）：有阶段时默认展开。
 */
export const DEFAULT_COLLAPSED = [
  'nodes',
  'slabs',
  'supports',
  'constraints',
  'prestress',
  'loads',
  'stages',
]

/**
 * 某一组在用户没手动开关过时是否折叠。
 *
 * 施工阶段是唯一按内容变化的组：文档定义了阶段就默认展开——分阶段工作区的
 * 第一件事就是切阶段，把它折起来等于把关键入口藏起来。没有阶段时仍折叠，
 * 因为展开只剩一条"一次成型"。
 *
 * @param {{key?:string, count?:number}} group
 * @returns {boolean}
 */
export function isCollapsedByDefault(group) {
  if (group?.key === 'stages') return (group?.count ?? 0) === 0
  return typeof group?.key === 'string' && DEFAULT_COLLAPSED.includes(group.key)
}

const GROUP_KIND_LABELS = {
  storey: 'workbench.group.storey',
  span: 'workbench.group.span',
  panel: 'workbench.group.panel',
  array: 'workbench.group.array',
}

const SUPPORT_PRESET_LABELS = {
  fixed: 'workbench.support.fixed',
  pinned: 'workbench.support.pinned',
  roller: 'workbench.support.roller',
  spring: 'workbench.support.spring',
  'one-way': 'workbench.support.one-way',
  custom: 'workbench.support.custom',
}

const LOAD_CASE_KIND_LABELS = {
  dead: 'workbench.dead',
  live: 'workbench.live',
  wind: 'workbench.wind',
  snow: 'workbench.snow',
  seismic: 'workbench.seismic',
  temperature: 'workbench.temperature',
  prestress: 'workbench.prestress',
  moving: 'workbench.moving-load',
}

const LOAD_COMBINATION_KIND_LABELS = {
  fundamental: 'workbench.fundamental',
  characteristic: 'workbench.characteristic',
  'quasi-permanent': 'workbench.quasi-permanent',
  accidental: 'workbench.accidental',
}

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function textOf(value) {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** 构件行右侧的截面短标签；`undefined` 表示不显示徽标。 */
function memberBadge(document, member) {
  const label = sectionLabel(document, member)
  return label === t('workbench.unspecified') ? undefined : label
}

/** 支座目标的可读写法：`构件 #3 j 端`。 */
function supportTargetText(support) {
  const member = finiteNumber(support?.target?.member)
  const end = support?.target?.end
  if (member === undefined) return t('workbench.tree.support-target-missing')
  return t('workbench.tree.support-target', {
    member: String(member),
    end: typeof end === 'string' ? end : '?',
  })
}

/**
 * 支座预设 + **自由度数量**的可读写法。
 *
 * 旧实现只显示预设名（"固定 / 铰接"），自定义组合完全看不出来。树列很窄
 * （约 200px），逐个列 `UX UY UZ RX RY RZ` 会被省略号截掉，等于没显示；所以
 * 行内用**数量**（`1/6 + 弹簧 1`），完整自由度清单放到行的 `title`（悬停可读）
 * 与属性面板。任务允许 `固定 3/6 + 弹簧 1` 这种口径。
 */
function supportPresetText(support) {
  const preset = labelFor(SUPPORT_PRESET_LABELS, support?.preset)
  const fixedCount = supportDofNamesOfMask(supportFixedMaskOf(support)).length
  // 弹簧数不进行内文案：窄列里再长就被省略号吃掉，反而连固定数也看不见。
  // 完整自由度 + 弹簧清单在行的 `title`（悬停）与属性面板里。
  return t('workbench.tree.support-with-dof-count', {
    preset,
    fixed: String(fixedCount),
  })
}

/** β 显示：文档缺省 0。 */
function betaText(member) {
  if (member?.beta === undefined) return undefined
  return toDisplayAngle(member.beta)
}

/** 引用数的显示：`被 N 根引用` / 未被引用（N=0）。 */
function definitionUsageText(count) {
  return count === 0
    ? t('workbench.tree.definition-unused')
    : t('workbench.tree.definition-usage', { count })
}

/**
 * 每个定义被哪些构件引用（只留前 5 个构件的标签）。
 *
 * 为什么单独建索引：悬停提示要列"哪几根"，但 10 万构件时不能对每个定义都
 * 扫一遍。一次遍历同时填截面/材料两张表，每个定义最多存 5 条标签；
 * 计数仍以服务端 `usage` 为准（这里只负责"提示里列谁"）。
 */
function createReferenceIndex(members) {
  const sections = new Map()
  const materials = new Map()
  const add = (table, definitionId, member) => {
    const id = finiteNumber(definitionId)
    if (id === undefined) return
    const entry = table.get(id) ?? []
    if (entry.length < 5) entry.push(memberLabel(member))
    table.set(id, entry)
  }
  for (const member of asArray(members)) {
    add(sections, member?.sectionId, member)
    add(materials, member?.materialId, member)
  }
  return { sections, materials }
}

/**
 * 定义行的 `title`：`400×400 · 被 2 根引用：柱 #1、柱 #4`，超过 5 个写
 * `等 N 根`。零引用时只写使用状态（没有可列的构件）。
 */
function definitionTitle(label, count, labels) {
  const usage = definitionUsageText(count)
  if (count === 0 || labels.length === 0) {
    return t('workbench.tree.definition-title-empty', { label, usage })
  }
  return t('workbench.tree.definition-title', {
    label,
    usage,
    members: labels.join(t('workbench.tree.definition-member-separator')),
    more:
      count > labels.length
        ? ` ${t('workbench.tree.definition-more', { count })}`
        : '',
  })
}

/**
 * 空定义组的提示：文案 + "去定义对话框新建"的入口。
 *
 * 树本身不提供新建/编辑（定义只能在「定义」里改），但空组不能只留一句
 * "没有"——把入口指到对话框，用户才知道下一步去哪。有 `openDefinition`
 * 时才渲染成可点击；没有 facade 的嵌入式装配里仍是一行说明。
 */
function emptyDefinitionGroup(emptyKey, hintKey, definitionKind, canOpen) {
  return {
    text: `${t(emptyKey)} · ${t(hintKey)}`,
    action: canOpen ? { kind: 'open-definition', definition: definitionKind } : undefined,
  }
}

/**
 * 纯函数：视图状态 → 模型树数据。
 *
 * @param {{ document: object | null, documentError?: string | null,
 *           selection?: { kind: string, id: number } | null,
 *           currentStageId?: number | null,
 *           definitionsUsage?: object,
 *           definitionFilter?: { kind: string, id: number } | null }} view
 */
export function buildModelTree(view) {
  const document = view?.document
  if (document === null || document === undefined) {
    return {
      empty: true,
      message: view?.documentError ?? t('workbench.tree.no-document'),
      stage: null,
      stageProblem: null,
      groups: [],
    }
  }

  const members = asArray(document.members)
  const selection = view?.selection
  const selectionKind = typeof selection?.kind === 'string' ? selection.kind : undefined
  const selectionId = finiteNumber(selection?.id)
  const isSelected = (kind, id) =>
    selectionKind === kind && selectionId !== undefined && selectionId === id

  // 当前施工阶段：活动集 = 前 k 阶段并集；阶段不存在时回到"全部构件"并说明。
  let stage = null
  let stageProblem = null
  let activeIds = null
  const requestedStageId = view?.currentStageId
  if (requestedStageId !== null && requestedStageId !== undefined) {
    const active = activeMemberIdSet(document, requestedStageId)
    if (active === null) {
      stageProblem = t('workbench.tree.stage-problem', { id: String(requestedStageId) })
    } else {
      activeIds = active.memberIds
      const activeMembers = members.filter((member) => {
        const id = finiteNumber(member?.id)
        return id !== undefined && activeIds.has(id)
      })
      stage = {
        id: active.stage.id,
        index: active.stage.index,
        name: active.stage.name,
        activeCount: activeMembers.length,
        totalCount: members.length,
      }
    }
  }

  const memberVisible = (member) => {
    if (activeIds === null) return true
    const id = finiteNumber(member?.id)
    return id !== undefined && activeIds.has(id)
  }
  // 不分阶段时不复制 10 万项数组；杆件/板墙一次遍历分开（三次 filter 会多复制两遍）。
  const visibleMembers = activeIds === null ? members : members.filter(memberVisible)
  const frameMembers = []
  const shellMembers = []
  const solidMembers = []
  for (const member of visibleMembers) {
    if (isSurfaceKind(member?.kind)) shellMembers.push(member)
    else if (member?.kind === 'solid') solidMembers.push(member)
    else frameMembers.push(member)
  }

  // ── 节点 ────────────────────────────────────────────────────
  const derivedNodes = deriveNodes(document).nodes
  const visibleNodes =
    activeIds === null
      ? derivedNodes
      : derivedNodes.filter((node) => node.memberIds.some((id) => activeIds.has(id)))
  // 孤立节点（`document.isolatedNodes`）没有持久 id，按下标标识；它们不属于
  // 派生结点表（不连构件），但用户能创建就必须能在同一组里看到并删除。
  const isolatedNodes = asArray(document.isolatedNodes)

  // 惰性数组：10 万结点/构件只在真正显示（或遍历）时构造条目对象。
  // 组行/计数只读 `length`，展开时扁平化也只取前 500 个（见 flattenModelTree）。
  // 先派生结点、后孤立节点：派生结点是结构本身，孤立节点是待连的锚点。
  const nodeItems = createLazyArray(visibleNodes.length + isolatedNodes.length, (index) => {
    if (index >= visibleNodes.length) {
      const isolatedIndex = index - visibleNodes.length
      const point = isolatedNodes[isolatedIndex]
      const coords = Array.isArray(point) ? readPoint(point) : undefined
      return {
        kind: 'isolated',
        // `id` 只用做行身份；删除走 `index`（下标 0 合法）。
        id: isolatedIndex,
        index: isolatedIndex,
        label: t('workbench.tree.isolated-node', { index: isolatedIndex + 1 }),
        detail: coords === undefined ? undefined : toDisplayPoint(coords),
        badge: t('workbench.tree.isolated-badge'),
        selected: isSelected('isolated-node', isolatedIndex),
      }
    }
    const node = visibleNodes[index]
    return {
      kind: 'node',
      id: node.id,
      label: `#${String(node.id)}`,
      detail: toDisplayPoint(node.point),
      badge: node.supportIds.length > 0 ? '支座' : undefined,
      selected: isSelected('node', node.id),
    }
  })

  // ── 构件 / 板墙 ─────────────────────────────────────────────
  const memberItem = (member) => {
    const id = finiteNumber(member?.id)
    const detailParts = []
    const beta = betaText(member)
    if (beta !== undefined) detailParts.push(`β ${beta}`)
    // 端部释放的"铰"标记：与属性面板同一份规范化（未知分量 / 空数组不算），
    // 只写进已有的 detail 单行，不新增行、不改行高。
    if (hasMemberReleases(member)) detailParts.push(t('workbench.tree.released'))
    // 只导荷的面（surface.behavior = 'none'）：不派生单元，标出来避免误以为它参与刚度。
    if (member?.kind === 'surface' && member?.surface?.behavior === 'none') {
      detailParts.push(t('workbench.tree.load-only-shell'))
    }
    return {
      kind: 'member',
      id: id ?? 0,
      label: memberLabel(member),
      detail: detailParts.length === 0 ? undefined : detailParts.join(' · '),
      badge: memberBadge(document, member),
      // 维度 / 面行为的分类色（行标签左边线；不新增行高）。
      tone: memberKindTone(member),
      memberKind: member?.kind,
      surfaceBehavior:
        member?.kind === 'surface'
          ? typeof member?.surface?.behavior === 'string'
            ? member.surface.behavior
            : 'shell'
          : undefined,
      selected: id !== undefined && isSelected('member', id),
    }
  }
  const memberItems = createLazyArray(frameMembers.length, (index) => memberItem(frameMembers[index]))
  const shellItems = createLazyArray(shellMembers.length, (index) => memberItem(shellMembers[index]))
  // 体块 P1 fail-closed：仍然出现在树里（用户能看见、能编辑），只是不能求解。
  const solidItems = createLazyArray(solidMembers.length, (index) => memberItem(solidMembers[index]))

  // ── 截面 / 材料（**只读**定义，回答"这个截面被哪些构件用"） ──────
  //
  // 这两组列的是文档里的定义实体（`document.sections/materials`），不是派生
  // 出来的东西；行不可编辑/删除——编辑入口仍在功能区「定义」对话框。
  // 引用计数以服务端 usage 为准（`GET /api/struct/definitions`）；还没读到时
  // 先显示"未被引用"，到达后 store 重画（组不会消失）。
  const definitionReferences = createReferenceIndex(members)
  const usage = view?.definitionsUsage
  const activeDefinitionFilter =
    view?.definitionFilter !== null && typeof view?.definitionFilter === 'object'
      ? view.definitionFilter
      : null
  const isFilteredDefinition = (kind, id) =>
    activeDefinitionFilter?.kind === kind &&
    finiteNumber(activeDefinitionFilter?.id) === id
  const definitionItemsOf = (kind) => {
    const definitions = kind === 'section' ? asArray(document.sections) : asArray(document.materials)
    const references =
      kind === 'section' ? definitionReferences.sections : definitionReferences.materials
    // 惰性数组：与构件/节点组同一条虚拟列表路径；定义通常只有几个，但形状
    // 统一后不会再有人为"这组是不是数组"写特判。
    return createLazyArray(definitions.length, (index) => {
      const definition = definitions[index]
      const id = finiteNumber(definition?.id) ?? 0
      const label =
        kind === 'section'
          ? sectionDefinitionLabel(document, id)
          : materialDefinitionLabel(document, id)
      const count = usageCount(usage, kind, id)
      return {
        kind,
        id,
        label,
        detail: definitionUsageText(count),
        // 悬停提示列前 5 个引用构件（构件标签复用 memberLabel）。
        title: definitionTitle(label, count, references.get(id) ?? []),
        selected: isFilteredDefinition(kind, id),
        // 只读行：可点击选中，但没有编辑/删除动作（`action` span 保持隐藏）。
        selectable: true,
      }
    })
  }
  const sectionItems = definitionItemsOf('section')
  const materialItems = definitionItemsOf('material')
  const canOpenDefinitions = typeof view?.api?.openDialog === 'function'
  const sectionEmpty = emptyDefinitionGroup(
    'workbench.tree.empty-sections',
    'workbench.tree.empty-sections-hint',
    'section',
    canOpenDefinitions,
  )
  const materialEmpty = emptyDefinitionGroup(
    'workbench.tree.empty-materials',
    'workbench.tree.empty-materials-hint',
    'material',
    canOpenDefinitions,
  )

  // ── 时程函数（SAP2000 风格的可复用波形）──────────────────────────
  // 与材料 / 截面不同，时程函数**不参与构件引用**：引用它的是时程工况的
  // 新式输入（timeHistoryLoads[].function / groundMotionFunction.function）。
  // 行可点击直接打开函数对话框（编辑 / 看引用数都在那里）。
  const timeFunctions = asArray(document.timeFunctions)
  const timeFunctionUsage = view?.definitionsUsage
  const timeFunctionItems = createLazyArray(timeFunctions.length, (index) => {
    const timeFunction = timeFunctions[index]
    const id = finiteNumber(timeFunction?.id) ?? 0
    const count = usageCount(timeFunctionUsage, 'time-function', id)
    return {
      kind: 'time-function',
      id,
      label: timeFunctionRowLabel(timeFunction),
      detail:
        count > 0
          ? t('workbench.time-function.tree-usage', { count })
          : t('workbench.time-function.tree-unused'),
      timeFunction,
      selected: false,
      selectable: true,
    }
  })
  const timeFunctionEmpty = {
    text: t('workbench.tree.empty-time-functions') + ' · ' + t('workbench.tree.empty-time-functions-hint'),
    action: canOpenDefinitions ? { kind: 'open-time-function' } : undefined,
  }

  // ── 质量源（模态 / 时程 / 反应谱的质量从哪来）────────────────────
  // 与材料 / 截面不同，质量源**不参与构件引用**：引用它的是工况的
  // `spec.massSourceName`。行可点击直接打开对话框（编辑 / 看引用数都在那里）。
  const massSources = asArray(document.massSources)
  const massSourceUsage = view?.definitionsUsage
  const massSourceItems = createLazyArray(massSources.length, (index) => {
    const massSource = massSources[index]
    const id = finiteNumber(massSource?.id) ?? 0
    const count = usageCount(massSourceUsage, 'mass-source', id)
    return {
      kind: 'mass-source',
      id,
      label: massSourceRowLabel(massSource),
      detail:
        count > 0
          ? t('workbench.mass-source.tree-usage', { count })
          : t('workbench.mass-source.tree-unused'),
      massSource,
      selected: false,
      selectable: true,
    }
  })
  const massSourceEmpty = {
    text:
      t('workbench.mass-source.tree-empty') +
      ' · ' +
      t('workbench.mass-source.tree-empty-hint'),
    action: canOpenDefinitions ? { kind: 'open-mass-source' } : undefined,
  }

  // ── 支座 ────────────────────────────────────────────────────
  const supports = asArray(document.supports).filter((support) => {
    if (activeIds === null) return true
    const memberId = finiteNumber(support?.target?.member)
    return memberId !== undefined && activeIds.has(memberId)
  })
  const supportItems = supports.map((support) => {
    const id = finiteNumber(support?.id) ?? 0
    return {
      kind: 'support',
      id,
      label: `#${String(finiteNumber(support?.id) ?? '?')} ${supportPresetText(support)}`,
      title: supportDofSummary(support, t),
      detail: supportTargetText(support),
      // 行右侧的「删除」与连接行同一套样式/二次确认；点行本身也能选中，
      // 让画布右键菜单给出「释放约束…」。
      support,
      selected: isSelected('support', id),
    }
  })

  // ── 约束（刚性楼板假定 + 两结点 Link） ───────────────────────
  const rigidDiaphragm = document?.analysisConfig?.assumptions?.rigidDiaphragm === true
  const links = asArray(document.links)
  const constraintItems = [
    ...(rigidDiaphragm
      ? [
          {
            kind: 'info',
            id: 0,
            label: t('workbench.tree.rigid-diaphragm'),
            detail: 'analysisConfig.assumptions.rigidDiaphragm = true',
            selected: false,
          },
        ]
      : []),
    ...links.map((link) => {
      const id = finiteNumber(link?.id) ?? 0
      const name = textOf(link?.name)
      return {
        // `kind: 'link'` 与 info 区分：行可选中、可编辑、右侧带删除动作。
        kind: 'link',
        id,
        label: `${linkTreeLabel(link)}${name === undefined ? '' : ` · ${name}`}`,
        detail: linkTreeDetail(link),
        selected: isSelected('link', id),
        // 行本身不带编辑/删除逻辑：点击时把这条 Link 原样交给事件（跨包只传值）。
        link,
      }
    }),
  ]

  // ── 预应力 / 索 ─────────────────────────────────────────────
  const prestressPatterns = asArray(document.patterns).filter(
    (pattern) => pattern?.kind === 'prestress',
  )
  const prestressItems = prestressPatterns.map((pattern) => ({
    kind: 'info',
    id: finiteNumber(pattern?.id) ?? 0,
    label: t('workbench.tree.pattern-label', {
      id: String(finiteNumber(pattern?.id) ?? '?'),
      name: textOf(pattern?.name) ?? t('workbench.tree.unnamed'),
    }),
    detail: t('workbench.tree.prestress-detail'),
    selected: false,
  }))

  // ── 荷载：样式 → 工况 → 组合 ─────────────────────────────────
  const patterns = asArray(document.patterns)
  const loadCases = asArray(document.loadCases)
  const loadCombinations = asArray(document.loadCombinations)
  const namedItem = (kindLabel, entity) => ({
    kind: 'info',
    id: finiteNumber(entity?.id) ?? 0,
    label: t('workbench.tree.entity-label', {
      kind: kindLabel,
      id: String(finiteNumber(entity?.id) ?? '?'),
      name: textOf(entity?.name) ?? t('workbench.tree.unnamed'),
    }),
    selected: false,
  })
  const loadChildren = [
    {
      key: 'patterns',
      label: t('workbench.pattern'),
      count: patterns.length,
      items: patterns.map((pattern) =>
        namedItem(labelFor(LOAD_CASE_KIND_LABELS, pattern?.kind), pattern),
      ),
      empty: t('workbench.tree.empty-patterns'),
    },
    {
      key: 'loadCases',
      label: t('workbench.case'),
      count: loadCases.length,
      items: loadCases.map((loadCase) => namedItem(t('workbench.case'), loadCase)),
      empty: t('workbench.tree.empty-cases'),
    },
    {
      key: 'loadCombinations',
      label: t('workbench.tree.combinations'),
      count: loadCombinations.length,
      items: loadCombinations.map((combination) =>
        namedItem(labelFor(LOAD_COMBINATION_KIND_LABELS, combination?.kind), combination),
      ),
      empty: t('workbench.tree.empty-combinations'),
    },
  ]

  // ── 施工阶段 ────────────────────────────────────────────────
  const stages = readStages(document)
  const stageItems = [
    {
      kind: 'stage-all',
      id: 0,
      label: t('workbench.tree.stage-all'),
      detail:
        stages.length === 0
          ? t('workbench.tree.no-stages')
          : t('workbench.tree.stage-participate', { count: members.length }),
      selected: stage === null && stageProblem === null,
    },
    ...stages.map((entry) => ({
      kind: 'stage',
      id: entry.id ?? 0,
      label: t('workbench.tree.stage-label', { index: entry.index + 1, name: entry.name }),
      detail: t('workbench.tree.stage-activates', { count: entry.activates.length }),
      selectable: entry.id !== undefined,
      selected: stage !== null && stage.id === entry.id,
    })),
  ]

  const groups = [
    {
      key: 'materials',
      label: t('workbench.tree.materials'),
      count: materialItems.length,
      items: materialItems,
      empty: materialEmpty.text,
      emptyAction: materialEmpty.action,
      // 材料/截面默认展开：定义通常只有几个，折起来就看不出"哪个截面被几根
      // 引用"，而这两组存在的唯一目的就是回答这个。
      selectable: true,
    },
    {
      key: 'sections',
      label: t('workbench.tree.sections'),
      count: sectionItems.length,
      items: sectionItems,
      empty: sectionEmpty.text,
      emptyAction: sectionEmpty.action,
      selectable: true,
    },
    {
      key: 'time-functions',
      label: t('workbench.tree.time-functions'),
      count: timeFunctionItems.length,
      items: timeFunctionItems,
      empty: timeFunctionEmpty.text,
      emptyAction: timeFunctionEmpty.action,
      selectable: true,
    },
    {
      key: 'mass-sources',
      label: t('workbench.tree.mass-sources'),
      count: massSourceItems.length,
      items: massSourceItems,
      empty: massSourceEmpty.text,
      emptyAction: massSourceEmpty.action,
      selectable: true,
    },
    {
      key: 'nodes',
      label: t('workbench.tree.nodes'),
      count: nodeItems.length,
      items: nodeItems,
      empty: t('workbench.tree.empty-nodes'),
      selectable: true,
    },
    {
      key: 'members',
      label: t('workbench.tree.members'),
      count: memberItems.length,
      countLabel:
        stage === null
          ? undefined
          : t('workbench.tree.stage-active', {
              active: stage.activeCount,
              total: stage.totalCount,
            }),
      items: memberItems,
      empty:
        stage === null
          ? t('workbench.tree.empty-members')
          : t('workbench.tree.empty-members-stage'),
      selectable: true,
    },
    {
      key: 'slabs',
      label: t('workbench.tree.slabs'),
      count: shellItems.length,
      items: shellItems,
      empty:
        stage === null
          ? t('workbench.tree.empty-slabs')
          : t('workbench.tree.empty-slabs-stage'),
      selectable: true,
    },
    {
      key: 'solids',
      label: t('workbench.tree.solids'),
      count: solidItems.length,
      items: solidItems,
      empty: t('workbench.tree.empty-solids'),
      selectable: true,
    },
    {
      key: 'supports',
      label: t('workbench.tree.supports'),
      count: supportItems.length,
      items: supportItems,
      empty: t('workbench.tree.empty-supports'),
    },
    {
      key: 'constraints',
      label: t('workbench.tree.constraints'),
      count: constraintItems.length,
      items: constraintItems,
      empty: t('workbench.tree.empty-constraints'),
    },
    {
      key: 'prestress',
      label: t('workbench.tree.prestress'),
      count: prestressItems.length,
      items: prestressItems,
      empty: t('workbench.tree.empty-prestress'),
    },
    {
      key: 'loads',
      label: t('workbench.tree.loads'),
      count: patterns.length + loadCases.length + loadCombinations.length,
      children: loadChildren,
    },
    {
      key: 'stages',
      label: t('workbench.tree.stages'),
      count: stages.length,
      // 阶段是这个工作区的关键：标题写「3 个阶段」比裸计数 3 更清楚。
      countLabel: stages.length > 0 ? t('workbench.tree.stage-count', { count: stages.length }) : undefined,
      items: stageItems,
      empty: t('workbench.tree.empty-stages'),
    },
  ]

  return {
    empty: false,
    message:
      members.length === 0 && derivedNodes.length === 0 && asArray(document.supports).length === 0
        ? t('workbench.tree.empty-everything')
        : '',
    stage,
    stageProblem,
    groups,
    // 供测试/诊断：分组种类（楼层/跨/…）只在文档里，树不再解释成员归属。
    groupCount: asArray(document.groups).length,
    groupKinds: [
      ...new Set(asArray(document.groups).map((group) => labelFor(GROUP_KIND_LABELS, group?.kind))),
    ],
  }
}

// ── 扁平化（虚拟列表的数据侧） ───────────────────────────────

/** 树行高：与下面 applyRowBox 的 24px 一致（虚拟列表按它算窗口）。 */
export const TREE_ROW_HEIGHT = 24
/** 上下缓冲行数。 */
export const TREE_OVERSCAN = 6
/** 列表组默认只显示前 500 个（10 万构件不能一次铺满 DOM）。 */
export const TREE_LIST_LIMIT = 500
/** 点「显示更多」每次追加的条数。 */
export const TREE_LIST_LIMIT_STEP = 500
/** Node 替身没有布局时的兜底视口高度；真实面板由 flex 给出确定高度。 */
const TREE_FALLBACK_VIEWPORT = 480

/**
 * 分组标题右侧的徽标文本。
 *
 * 只显示**有内容**的计数：折叠状态下 `板 / 墙 0`、`支座 0` 这一串零会白占
 * 左栏宽度。`countLabel` 优先（施工阶段用 `3 个阶段`，构件的阶段筛选用
 * `3 / 4 激活`），它本身就是"有内容"的表达。
 */
function groupBadgeText(group) {
  if (typeof group?.countLabel === 'string' && group.countLabel.length > 0) {
    return group.countLabel
  }
  const count = group?.count
  return typeof count === 'number' && count > 0 ? String(count) : undefined
}

/**
 * 纯函数：把嵌套的模型树拍平成"行"数组（虚拟列表的数据源）。
 *
 * ## 为什么先拍平
 *
 * 虚拟列表只认 `index → 一行`。树是嵌套的（分组 → 子标题 → 条目），
 * 先拍平成行数组，虚拟化就退化成"渲染数组的一段"。
 *
 * ## 组行（`group-header`）的取舍
 *
 * 10 个组头行**永远**进入扁平数组（折叠时也保留，只是不带条目），且**不受
 * 500 条懒加载限制影响**——它们是导航骨架，条目被截断时组头仍显示真实计数。
 * 组头本身也参与虚拟化（滚动时和普通行一样离开窗口）：左栏高度有限，
 * 把 10 个组头固定在顶部会挤掉真正可滚的条目区。这是本任务允许的两种实现
 * 之一（"把组头行放在扁平数组里参与虚拟化"）。
 *
 * ## 懒加载
 *
 * 列表组（构件/板墙/节点…）超过 `limitFor(group)`（默认 500）时只拍前
 * `limit` 条，末尾加一行 `more`（「显示更多（还有 N 个）…」）。点它由
 * `createModelTreeUi.showMore` 把上限 +500 并重画——**不会一次建 10 万行**。
 *
 * ## 结果行种类
 *
 * | kind | 含义 |
 * |---|---|
 * | `group-header` | 组头（含折叠箭头与计数徽标） |
 * | `child-header` | 荷载组下的"样式/工况/组合"子标题 |
 * | `item` | 节点/构件/板墙/支座/约束/预应力/荷载条目/施工阶段 |
 * | `note` | 空组说明（"文档里没有支座"） |
 * | `more` | 懒加载的"显示更多" |
 *
 * @param {object} model `buildModelTree` 的返回值
 * @param {{ isCollapsed?: (group: object) => boolean,
 *           limitFor?: (group: object) => number }} [options]
 * @returns {Array<object>}
 */
export function flattenModelTree(model, options = {}) {
  const groups = Array.isArray(model?.groups) ? model.groups : []
  const isCollapsed = typeof options.isCollapsed === 'function' ? options.isCollapsed : () => false
  const limitFor = typeof options.limitFor === 'function' ? options.limitFor : () => TREE_LIST_LIMIT
  const rows = []

  for (const group of groups) {
    const collapsed = isCollapsed(group) === true
    rows.push({
      kind: 'group-header',
      groupKey: group.key,
      label: group.label,
      badge: groupBadgeText(group),
      collapsed,
      group,
    })
    if (collapsed) continue

    if (Array.isArray(group.children)) {
      for (const child of group.children) {
        rows.push({
          kind: 'child-header',
          groupKey: group.key,
          childKey: child.key,
          label: child.label,
          count: child.count,
          depth: 1,
        })
        const items = Array.isArray(child.items) ? child.items : []
        if (items.length === 0) {
          rows.push({ kind: 'note', text: child.empty, depth: 2 })
          continue
        }
        for (const item of items) {
          rows.push({ kind: 'item', groupKey: group.key, depth: 2, item })
        }
      }
      continue
    }

    const items = group.items
    const total = items === null || items === undefined ? 0 : items.length
    if (total === 0) {
      rows.push({
        kind: 'note',
        groupKey: group.key,
        text: group.empty,
        depth: 1,
        // 空定义组可以点进「定义 → 截面/材料…」新建（动作是可选元数据，
        // 渲染时仍按普通说明行显示，只是光标变成可点）。
        action: group.emptyAction,
      })
      continue
    }
    const rawLimit = Number(limitFor(group))
    const limit = Number.isFinite(rawLimit) && rawLimit >= 0 ? Math.trunc(rawLimit) : TREE_LIST_LIMIT
    const shown = Math.min(total, limit)
    for (let index = 0; index < shown; index += 1) {
      rows.push({ kind: 'item', groupKey: group.key, depth: 1, item: items[index] })
    }
    if (shown < total) {
      rows.push({
        kind: 'more',
        groupKey: group.key,
        depth: 1,
        shown,
        total,
        remaining: total - shown,
      })
    }
  }
  return rows
}

// ── 渲染（行 DOM 由虚拟列表按可见窗口创建） ───────────────────

/** 行内五个 span 的角色固定：箭头 / 标签 / 细节 / 徽标 / 行内动作（复用节点时只改内容）。 */
const ROW_SPAN_COUNT = 5

function ensureRowSpans(element, ownerDocument) {
  let spans = element.children
  while (spans.length < ROW_SPAN_COUNT) {
    element.append(ownerDocument.createElement('span'))
    spans = element.children
  }
  return spans
}

/**
 * 行样式：只设**本行需要**的属性，绝不 `style.cssText = ...`。
 *
 * 虚拟列表会往同一个元素上写 `position/top/height`；用 cssText 会把它们清掉，
 * 行就叠到 (0,0) 上。逐属性写还有一个好处：复用行时不用先清空。
 *
 * 字号 12px：与功能区小按钮标题（`.bio-shell-ribbon-button.is-small` 12px）
 * 对齐，树行不会再比 ribbon 文字重。缩进 10 / 34 / 56px：一层子项比组头多
 * 24px，展开后子行与组标题一眼分得开（16px 时两者容易混）。
 *
 * 导出只为单测能直接断言字号/缩进（行工厂内联在虚拟列表回调里，不好单独取行）。
 */
export function applyRowBox(element, depth) {
  const style = element.style
  style.display = 'flex'
  style.alignItems = 'center'
  style.gap = '6px'
  style.boxSizing = 'border-box'
  style.overflow = 'hidden'
  style.whiteSpace = 'nowrap'
  style.fontSize = '12px'
  style.lineHeight = '1.4'
  style.padding =
    depth === 0 ? '3px 10px' : depth === 1 ? '3px 10px 3px 34px' : '3px 10px 3px 56px'
}

function resetSpan(span) {
  span.textContent = ''
  span.style.display = ''
  span.style.color = ''
  span.style.fontSize = ''
  span.style.fontWeight = ''
  span.style.flex = ''
  span.style.width = ''
  span.style.minWidth = ''
  span.style.overflow = ''
  span.style.textOverflow = ''
  span.style.whiteSpace = ''
  span.style.marginLeft = ''
  span.style.textDecoration = ''
  span.style.borderLeft = ''
  span.style.paddingLeft = ''
}

/** 四位以上按三位一组加空格（「还有 99 500 个」比 99500 好读）。 */
function formatCount(value) {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
}

const TREE_DATASET_KEYS = [
  'groupHeader',
  'groupChild',
  'itemKind',
  'itemId',
  'memberKind',
  'surfaceBehavior',
  'action',
  'group',
  'treeKind',
]

function clearRowDataset(element) {
  for (const key of TREE_DATASET_KEYS) delete element.dataset[key]
}

/** 打开「定义 → 截面…/材料…」（树的空组提示用；编辑入口不在这里新建）。 */
function openDefinitionDialog(kind, view) {
  const api = view?.api
  if (api === null || typeof api !== 'object' || typeof api.openDialog !== 'function') {
    return false
  }
  try {
    if (kind === 'material') openMaterialDialog(api, { source: view?.source })
    else openSectionDialog(api, { source: view?.source, shapes: loadSectionShapesFromVendor })
    return true
  } catch (error) {
    api.notify?.(
      t('workbench.tree.open-definition-failed', {
        message: error instanceof Error ? error.message : String(error),
      }),
      'error',
    )
    return false
  }
}

/**
 * 打开时程函数对话框（模型树行 / 空组提示共用）。
 *
 * 与定义对话框同一入口；失败只提示，不让树的点击把面板带崩。
 */
function openTimeFunctionTreeDialog(view, timeFunction) {
  const api = view?.api
  if (api === null || typeof api !== 'object' || typeof api.openDialog !== 'function') {
    return false
  }
  try {
    openTimeFunctionDialog(api, {
      source: view?.source,
      ...(timeFunction === undefined ? {} : { timeFunction }),
      onSaved: () => view?.ui?.refresh?.(),
    })
    return true
  } catch (error) {
    api.notify?.(
      t('workbench.time-function.dialog-open-failed', {
        message: error instanceof Error ? error.message : String(error),
      }),
      'error',
    )
    return false
  }
}

/**
 * 打开质量源对话框（模型树行 / 空组提示共用）。
 *
 * 与定义 / 时程函数同一入口；失败只提示，不让树的点击把面板带崩。
 */
function openMassSourceTreeDialog(view, massSource) {
  const api = view?.api
  if (api === null || typeof api !== 'object' || typeof api.openDialog !== 'function') {
    return false
  }
  try {
    openMassSourceDialog(api, {
      source: view?.source,
      ...(massSource === undefined ? {} : { massSource }),
      onSaved: () => view?.ui?.refresh?.(),
    })
    return true
  } catch (error) {
    api.notify?.(
      t('workbench.mass-source.dialog-open-failed', {
        message: error instanceof Error ? error.message : String(error),
      }),
      'error',
    )
    return false
  }
}

/** 一行的点击语义：组头折叠、条目选中/切阶段、"显示更多"追加。 */
function handleTreeRowClick(row, view) {
  if (row === undefined) return
  if (row.kind === 'group-header') {
    view?.ui?.toggleGroup?.(row.group)
    return
  }
  if (row.kind === 'more') {
    view?.ui?.showMore?.(row.groupKey)
    return
  }
  if (row.kind === 'note') {
    // 空定义组的说明行可点：直接打开对应的「定义」对话框（树不提供编辑入口，
    // 但仍要把"去哪新建"变成一次点击）。
    if (row.action?.kind === 'open-definition') {
      openDefinitionDialog(row.action.definition, view)
    } else if (row.action?.kind === 'open-time-function') {
      openTimeFunctionTreeDialog(view, undefined)
    } else if (row.action?.kind === 'open-mass-source') {
      openMassSourceTreeDialog(view, undefined)
    }
    return
  }
  if (row.kind !== 'item') return
  const item = row.item
  if (item === null || item === undefined) return
  if (item.kind === 'stage' || item.kind === 'stage-all') {
    if (typeof view?.onStageChange !== 'function') return
    if (item.kind === 'stage-all') view.onStageChange(null)
    else if (item.selectable !== false) view.onStageChange(item.id)
    return
  }
  if (item.kind === 'time-function') {
    openTimeFunctionTreeDialog(view, item.timeFunction)
    return
  }
  if (item.kind === 'mass-source') {
    openMassSourceTreeDialog(view, item.massSource)
    return
  }
  if (item.kind === 'section' || item.kind === 'material') {
    // 只读定义行：点击不打开编辑窗口，而是选中引用它的构件并过滤构件表
    // （编辑仍在「定义 → 截面…/材料…」）。
    view?.onDefinitionSelect?.({ kind: item.kind, id: item.id })
    return
  }
  if (typeof view?.onSelect !== 'function') return
  if (item.kind === 'node') view.onSelect({ kind: 'node', id: item.id })
  else if (item.kind === 'isolated') view.onSelect({ kind: 'isolated-node', id: item.index })
  else if (item.kind === 'member') view.onSelect({ kind: 'member', id: item.id })
  else if (item.kind === 'support') view.onSelect({ kind: 'support', id: item.id })
  else if (item.kind === 'link') {
    // 先选中（属性面板显示这条连接），再打开同一个刚度对话框（编辑模式）。
    view.onSelect({ kind: 'link', id: item.id })
    requestLinkEdit(view, item.link ?? { id: item.id })
  }
}

/**
 * 行工厂：首次建一个 div + 4 个 span；之后收到 reuse 就改文字/样式并返回
 * 同一个节点（虚拟列表据此保持 `可见行 + 2×overscan` 个 DOM 行）。
 */
function createTreeRowFactory(ownerDocument, rows, view) {
  return (index, reuse) => {
    const model = rows[index]
    let element = reuse
    if (element === undefined) {
      element = ownerDocument.createElement('div')
      element.className = 'bio-tree-row'
      element.addEventListener('click', (event) => {
        const at = Number(element.dataset.index)
        const row = rows[at]
        const target = event?.target
        const action =
          target !== null && typeof target === 'object' ? target.dataset?.action : undefined
        if (action === 'delete-link' && row?.kind === 'item' && row.item?.kind === 'link') {
          // 删除是行内动作：不能同时触发"打开编辑对话框"。
          event.stopPropagation()
          requestLinkDelete(view, row.item.link ?? { id: row.item.id })
          return
        }
        if (action === 'delete-support' && row?.kind === 'item' && row.item?.kind === 'support') {
          event.stopPropagation()
          requestSupportDelete(view, row.item.support ?? { id: row.item.id })
          return
        }
        if (action === 'delete-isolated' && row?.kind === 'item' && row.item?.kind === 'isolated') {
          event.stopPropagation()
          requestIsolatedNodeDelete(view, row.item)
          return
        }
        handleTreeRowClick(row, view)
      })
    }
    const spans = ensureRowSpans(element, ownerDocument)
    for (const span of spans) resetSpan(span)
    clearRowDataset(element)

    const depth = typeof model?.depth === 'number' ? model.depth : 0
    applyRowBox(element, depth)
    const style = element.style
    style.background = ''
    style.boxShadow = ''
    style.color = '#c3cfdb'
    style.cursor = ''
    style.fontWeight = ''
    // 复用行时清掉上一行的悬停提示（连接行会写完整标题/副标题）。
    element.removeAttribute('title')

    const arrow = spans[0]
    const label = spans[1]
    const detail = spans[2]
    const badge = spans[3]
    const action = spans[4]

    label.style.flex = '0 1 auto'
    label.style.minWidth = '0'
    label.style.overflow = 'hidden'
    label.style.textOverflow = 'ellipsis'

    arrow.style.flex = 'none'
    arrow.style.width = '12px'
    arrow.style.color = '#7d8b9a'
    arrow.style.fontSize = '10px'

    detail.style.flex = 'none'
    detail.style.color = '#7d8b9a'
    detail.style.fontSize = '11px'

    badge.style.flex = 'none'
    badge.style.marginLeft = 'auto'
    badge.style.color = '#7d8b9a'
    badge.style.fontSize = '11px'

    action.style.display = 'none'
    action.style.flex = 'none'
    action.style.marginLeft = '4px'
    action.style.fontSize = '11px'
    action.style.cursor = 'pointer'
    action.textContent = ''
    delete action.dataset.action
    delete action.dataset.itemId

    if (model === undefined) {
      element.dataset.treeKind = 'unknown'
      return element
    }

    element.dataset.treeKind = model.kind
    element.className = 'bio-tree-row'

    if (model.kind === 'group-header') {
      element.className = 'bio-tree-row bio-tree-group-header'
      element.dataset.groupHeader = model.groupKey
      style.cursor = 'pointer'
      style.color = '#d6e2ee'
      style.fontWeight = '500'
      arrow.style.display = ''
      arrow.textContent = model.collapsed ? '▸' : '▾'
      label.textContent = model.label
      if (model.badge !== undefined) badge.textContent = model.badge
      return element
    }

    if (model.kind === 'child-header') {
      element.className = 'bio-tree-row bio-tree-child-header'
      element.dataset.groupChild = model.childKey
      style.color = '#9fb0c0'
      style.fontSize = '11px'
      arrow.style.display = 'none'
      label.textContent = `${model.label}（${String(model.count)}）`
      return element
    }

    if (model.kind === 'note') {
      element.className = 'bio-tree-row bio-tree-note'
      style.color = '#7d8b9a'
      style.fontSize = '11px'
      arrow.style.display = 'none'
      label.textContent = model.text
      // 空定义组的说明行可点进「定义」对话框（没有动作时仍是普通说明）。
      if (model.action !== undefined) {
        style.cursor = 'pointer'
        label.style.textDecoration = 'underline dotted'
        element.dataset.action = String(model.action.kind ?? '')
      }
      return element
    }

    if (model.kind === 'more') {
      element.className = 'bio-tree-row bio-tree-more'
      element.dataset.action = 'show-more'
      element.dataset.group = model.groupKey
      style.cursor = 'pointer'
      style.color = '#4cc2ff'
      arrow.style.display = 'none'
      label.textContent = t('workbench.tree.more', { count: formatCount(model.remaining) })
      return element
    }

    // 普通条目（节点/构件/板墙/支座/约束/预应力/荷载/施工阶段）。
    const item = model.item
    if (item === null || item === undefined) {
      element.className = 'bio-tree-row bio-tree-note'
      arrow.style.display = 'none'
      return element
    }
    const isStage = item.kind === 'stage' || item.kind === 'stage-all'
    const selectable = isStage
      ? typeof view?.onStageChange === 'function'
      : item.kind === 'node' ||
        item.kind === 'member' ||
        item.kind === 'link' ||
        item.kind === 'support' ||
        item.kind === 'isolated'
        // 截面/材料行只读但可点击（选中引用它的构件），没有编辑/删除动作。
        item.kind === 'section' ||
        item.kind === 'material'
    element.className = `bio-tree-row bio-tree-item${isStage ? ' bio-tree-stage' : ''}`
    element.dataset.itemKind = item.kind
    element.dataset.itemId = String(item.id)
    if (typeof item.memberKind === 'string') element.dataset.memberKind = item.memberKind
    if (typeof item.surfaceBehavior === 'string') {
      element.dataset.surfaceBehavior = item.surfaceBehavior
    }
    if (selectable) style.cursor = 'pointer'
    if (item.selected === true) {
      element.className += isStage ? ' is-active' : ' is-selected'
      style.background = '#17384a'
      style.boxShadow = 'inset 2px 0 0 #4cc2ff'
      style.color = '#eaf6ff'
    }
    arrow.style.display = 'none'
    label.textContent = typeof item.label === 'string' ? item.label : ''
    // 维度分类色：只加一条左边线，字号 / 行高 / 缩进都不变。
    if (typeof item.tone === 'string' && item.tone !== '') {
      label.style.borderLeft = `2px solid ${item.tone}`
      label.style.paddingLeft = '4px'
    }
    if (item.detail !== undefined) detail.textContent = item.detail
    if (item.badge !== undefined) badge.textContent = item.badge
    // 定义行的悬停提示（完整引用构件清单）由 buildModelTree 预先拼好。
    if (typeof item.title === 'string' && item.title !== '') element.title = item.title
    if (item.kind === 'section' || item.kind === 'material') {
      // 定义名/尺寸**不缩**（英文副标题比中文长，默认 flex 会把 `400×400`
      // 压成 `400×…`）；让副标题吃掉剩余宽度，放不下时省略，完整内容在 title。
      label.style.flex = '0 0 auto'
      detail.style.flex = '1 1 auto'
      detail.style.minWidth = '0'
      detail.style.overflow = 'hidden'
      detail.style.textOverflow = 'ellipsis'
      // 没有计数徽标：隐藏它，右侧弹性位让给副标题。
      badge.style.display = 'none'
    }
    if (item.kind === 'link') {
      // 连接条目信息量最大（编号/名称/两端坐标/刚度摘要），默认 248px 左栏
      // 放不下：标签保持完整、副标题可压缩，完整内容另放进 title 悬停提示。
      // 删除动作始终在最右，不被长副标题挤走。
      label.style.flex = '0 0 auto'
      detail.style.flex = '1 1 auto'
      detail.style.minWidth = '0'
      detail.style.overflow = 'hidden'
      detail.style.textOverflow = 'ellipsis'
      // 空徽标默认有 `margin-left:auto`，会把副标题挤到一个字宽；连接行没有
      // 徽标，让删除动作去占这个右侧弹性位。
      badge.style.display = 'none'
      action.style.display = ''
      // 副标题自己 flex:1 吃掉剩余宽度，删除动作自然贴右；不要再给 action
      // `margin-left:auto`，否则它会先把剩余空间占掉，副标题只剩一个词。
      action.style.marginLeft = '4px'
      action.style.color = '#ff9a9a'
      action.textContent = t('workbench.link.delete')
      action.dataset.action = 'delete-link'
      action.dataset.itemId = String(item.id)
      action.title = t('workbench.link.delete-title', { id: String(item.id) })
      element.title = `${label.textContent} · ${item.detail ?? ''}`
    } else if (item.kind === 'support') {
      // 与连接行同一套行内删除样式：始终贴右、红色、悬停说明可撤销。
      badge.style.display = 'none'
      action.style.display = ''
      action.style.color = '#ff9a9a'
      action.textContent = t('workbench.support.delete')
      action.dataset.action = 'delete-support'
      action.dataset.itemId = String(item.id)
      action.title = t('workbench.support.delete-title', { id: String(item.id) })
      element.title = `${label.textContent}${item.detail === undefined ? '' : ` · ${item.detail}`}`
    } else if (item.kind === 'isolated') {
      badge.style.display = 'none'
      action.style.display = ''
      action.style.color = '#ff9a9a'
      action.textContent = t('workbench.isolated.delete')
      action.dataset.action = 'delete-isolated'
      action.dataset.itemId = String(item.index)
      action.title = t('workbench.isolated.delete-title', { index: String(item.index + 1) })
      element.title = `${label.textContent}${item.detail === undefined ? '' : ` · ${item.detail}`}`
    }
    return element
  }
}

/** 纯函数：视图状态 → 模型树 vnode。 */
export function renderModelTree(view) {
  const model = buildModelTree(view)
  if (model.empty) {
    return h(
      'section',
      { class: 'bio-model-tree' },
      h('h3', { style: HEADING_STYLE }, t('workbench.tree.title')),
      h('p', { style: NOTE_STYLE }, model.message),
    )
  }

  // 传整组而不是 key：施工阶段是否默认展开取决于它有没有内容。
  const collapsed = (group) => view?.ui?.isCollapsed?.(group) === true
  const rows = flattenModelTree(model, {
    isCollapsed: collapsed,
    limitFor: (group) => view?.ui?.limitFor?.(group?.key) ?? TREE_LIST_LIMIT,
  })

  return h(
    'section',
    {
      class: 'bio-model-tree',
      // 左栏高度由外壳的 .bio-slot-body 决定；这里接一条确定高度的 flex 链，
      // 下面的滚动区才有上界（否则占位高度会把它撑到 count×rowHeight）。
      style: 'display:flex;flex-direction:column;height:100%;min-height:0;flex:1 1 auto',
    },
    h('h3', { style: HEADING_STYLE }, t('workbench.tree.title')),
    model.message === '' ? null : h('p', { style: NOTE_STYLE }, model.message),
    model.stageProblem === null ? null : h('p', { style: NOTE_STYLE }, model.stageProblem),
    model.stage === null
      ? null
      : h(
          'div',
          {
            class: 'bio-tree-stage-banner',
            style:
              'margin:6px 10px;padding:5px 8px;border:1px solid #2a6a8c;border-radius:4px;' +
              'background:#17384a;color:#bfe6ff;font-size:11.5px;display:flex;gap:8px;align-items:center;flex:none',
          },
          t('workbench.tree.stage-banner', {
            index: model.stage.index + 1,
            name: model.stage.name,
          }) +
            t('workbench.tree.stage-banner-detail', {
              active: model.stage.activeCount,
              total: model.stage.totalCount,
            }),
          h(
            'span',
            {
              style: 'margin-left:auto;cursor:pointer;text-decoration:underline dotted',
              onClick: () => view?.onStageChange?.(null),
              dataset: { action: 'show-all-stages' },
            },
            t('workbench.tree.show-all-stages'),
          ),
        ),
    h('div', {
      class: 'bio-tree-scroll',
      style: 'flex:1 1 auto;min-height:0;overflow:auto',
      dataset: { treeScroll: '1' },
      ref: (element) => view?.ui?.mountTree?.(element, rows, view),
    }),
    h(
      'p',
      { style: NOTE_STYLE + ';flex:none' },
      model.groupCount === 0
        ? t('workbench.tree.no-groups')
        : t('workbench.tree.extra-groups', {
            count: model.groupCount,
            kinds: model.groupKinds.join(' / '),
          }),
    ),
  )
}

/**
 * 面板自己的折叠/懒加载/滚动状态：只重画这一个面板，不广播给别的面板。
 *
 * 只记**用户手动切换过**的组（key → 折叠?）与列表组的加载上限（key → limit），
 * 没动过的组每次按 {@link isCollapsedByDefault} 算——施工阶段是否展开要跟着
 * 文档内容走。
 *
 * 重置时机：换工作区。文档 `guid` 是跨重画的稳定身份，编辑（guid 不变）
 * 不该丢掉用户已经打开的组或已加载的 500 条；切到另一份文档（guid 变了）
 * 则回到默认，否则 A 工作区展开的节点组/加载的 1000 条会在 B 工作区里
 * 莫名其妙地出现。
 *
 * @param {() => void} repaint
 * @param {ReturnType<typeof import('./store.js').createWorkbenchStore>} [store]
 */
function createModelTreeUi(repaint, store) {
  const overrides = new Map()
  const limits = new Map()
  const scrollTops = new Map()
  let currentList = null
  let identityInitialized = false
  let lastIdentity = null

  const documentIdentity = () => {
    const document = store?.state?.document
    if (document === null || document === undefined) return null
    return typeof document.guid === 'string' && document.guid.length > 0
      ? document.guid
      : document
  }

  /** 换工作区时清空手动状态；同一文档（含编辑）保留。 */
  const syncDocument = () => {
    const identity = documentIdentity()
    if (!identityInitialized || identity !== lastIdentity) {
      identityInitialized = true
      lastIdentity = identity
      overrides.clear()
      limits.clear()
      scrollTops.set('tree', 0)
    }
  }

  const collapsedNow = (group) => {
    const key = typeof group === 'string' ? group : group?.key
    if (typeof key !== 'string') return false
    if (overrides.has(key)) return overrides.get(key)
    return typeof group === 'string'
      ? DEFAULT_COLLAPSED.includes(group)
      : isCollapsedByDefault(group)
  }

  const destroyCurrent = () => {
    if (currentList === null) return
    try {
      currentList.destroy()
    } catch (error) {
      console.error('[bio-workbench-client] 模型树虚拟列表销毁失败', error)
    }
    currentList = null
  }

  return {
    isCollapsed(group) {
      syncDocument()
      return collapsedNow(group)
    },
    toggleGroup(group) {
      const key = typeof group === 'string' ? group : group?.key
      if (typeof key !== 'string') return
      syncDocument()
      overrides.set(key, !collapsedNow(group))
      repaint()
    },
    /** 某个列表组当前显示多少条（默认 500）。 */
    limitFor(groupKey) {
      syncDocument()
      if (typeof groupKey !== 'string') return TREE_LIST_LIMIT
      return limits.get(groupKey) ?? TREE_LIST_LIMIT
    },
    /** 「显示更多」：上限 +500 后重画。 */
    showMore(groupKey) {
      if (typeof groupKey !== 'string') return
      syncDocument()
      const current = limits.get(groupKey) ?? TREE_LIST_LIMIT
      limits.set(groupKey, current + TREE_LIST_LIMIT_STEP)
      repaint()
    },
    /** 诊断/测试用：当前虚拟列表（重绘后会被替换）。 */
    get list() {
      return currentList
    },
    mountTree(host, rows, view) {
      destroyCurrent()
      if (host === null || host === undefined) return
      const ownerDocument = host.ownerDocument
        ?? (typeof globalThis.document === 'object' ? globalThis.document : undefined)
      if (ownerDocument === undefined) return
      const list = createVirtualList({
        scrollHost: host,
        rowHeight: TREE_ROW_HEIGHT,
        overscan: TREE_OVERSCAN,
        renderRow: createTreeRowFactory(ownerDocument, rows, view),
        fallbackViewportHeight: TREE_FALLBACK_VIEWPORT,
        onScroll(scrollTop) {
          scrollTops.set('tree', scrollTop)
        },
      })
      currentList = list
      list.setCount(rows.length)
      const saved = scrollTops.get('tree') ?? 0
      if (saved > 0) list.scrollToIndex(Math.floor(saved / TREE_ROW_HEIGHT))
    },
    dispose() {
      destroyCurrent()
    },
  }
}

/** 造一个绑定指定 store 的模型树面板（测试用）。 */
export function createModelTreePanel(store) {
  return createPanel({
    id: 'struct-workbench.model-tree',
    title: () => t('workbench.tree.panel'),
    slot: 'left',
    order: 10,
    icon: '▤',
    // 左栏槽位高度确定；pad/body 接成 flex 链，内部滚动区才有上界。
    padStyle: 'height:100%;min-height:0;display:flex;flex-direction:column;box-sizing:border-box',
    bodyStyle: 'display:flex;flex-direction:column;flex:1 1 auto;min-height:0',
    store,
    render: renderModelTree,
    createUi: createModelTreeUi,
  })
}

/** 客户端插件注册的模型树面板（左栏槽位）。 */
export const modelTreePanel = createModelTreePanel(defaultStore)
