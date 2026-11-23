/**
 * 模型树面板（左栏）：按设计稿分八组，每组可折叠、带计数徽标。
 *
 * ```
 * 结点 / 构件 / 板·墙 / 支座 / 约束 / 预应力·索 / 荷载（样式→工况→组合）/ 施工阶段
 * ```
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

import { memberLabel, isShellKind, labelFor, sectionLabel } from './labels.js'
import { createPanel } from './panel.js'
import { deriveNodes } from './nodes.js'
import { activeMemberIdSet, readStages } from './stages.js'
import { store as defaultStore } from './store.js'
import { HEADING_STYLE, LIST_STYLE, NOTE_STYLE } from './styles.js'
import { toDisplayAngle, toDisplayPoint } from './units.js'
import { h } from './vdom.js'

/**
 * 默认折叠的分组：只有「构件」默认展开。
 *
 * 结点（17 个）必须默认折叠：左栏高度有限，展开后会把构件/荷载/施工阶段
 * 全挤到看不见的底部。结点标题上的计数已经说明有多少个，需要时点开即可。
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
  storey: '楼层',
  span: '跨',
  panel: '节间',
  array: '阵列',
}

const SUPPORT_PRESET_LABELS = {
  fixed: '固接',
  pinned: '铰接',
  roller: '滚动',
  spring: '弹簧',
  'one-way': '单向',
}

const LOAD_CASE_KIND_LABELS = {
  dead: '恒载',
  live: '活载',
  wind: '风载',
  snow: '雪载',
  seismic: '地震',
  temperature: '温度',
  prestress: '预应力',
  moving: '移动荷载',
}

const LOAD_COMBINATION_KIND_LABELS = {
  fundamental: '基本组合',
  characteristic: '标准组合',
  'quasi-permanent': '准永久组合',
  accidental: '偶然组合',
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
  return label === '未指定' ? undefined : label
}

/** 支座目标的可读写法：`构件 #3 j 端`。 */
function supportTargetText(support) {
  const member = finiteNumber(support?.target?.member)
  const end = support?.target?.end
  if (member === undefined) return '目标缺失'
  return `构件 #${String(member)} ${typeof end === 'string' ? end : '?'} 端`
}

/** 支座预设 + 弹簧的可读写法。 */
function supportPresetText(support) {
  const preset = labelFor(SUPPORT_PRESET_LABELS, support?.preset)
  const springs = asArray(support?.springs).filter((value) => finiteNumber(value) !== undefined)
  if (springs.length === 0) return preset
  return `${preset}（弹簧 ${springs.join(' / ')}）`
}

/** β 显示：文档缺省 0。 */
function betaText(member) {
  if (member?.beta === undefined) return undefined
  return toDisplayAngle(member.beta)
}

/**
 * 纯函数：视图状态 → 模型树数据。
 *
 * @param {{ document: object | null, documentError?: string | null,
 *           selection?: { kind: string, id: number } | null,
 *           currentStageId?: number | null }} view
 */
export function buildModelTree(view) {
  const document = view?.document
  if (document === null || document === undefined) {
    return {
      empty: true,
      message: view?.documentError ?? '尚未打开项目文档。',
      summary: '',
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
      stageProblem = `当前阶段 #${String(requestedStageId)} 不在当前文档中，已显示全部构件。`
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
  const visibleMembers = members.filter(memberVisible)
  const frameMembers = visibleMembers.filter((member) => !isShellKind(member?.kind))
  const shellMembers = visibleMembers.filter((member) => isShellKind(member?.kind))

  // ── 结点 ────────────────────────────────────────────────────
  const derivedNodes = deriveNodes(document).nodes
  const visibleNodes =
    activeIds === null
      ? derivedNodes
      : derivedNodes.filter((node) => node.memberIds.some((id) => activeIds.has(id)))
  const nodeItems = visibleNodes.map((node) => ({
    kind: 'node',
    id: node.id,
    label: `#${String(node.id)}`,
    detail: toDisplayPoint(node.point),
    badge: node.supportIds.length > 0 ? '支座' : undefined,
    selected: isSelected('node', node.id),
  }))

  // ── 构件 / 板墙 ─────────────────────────────────────────────
  const memberItem = (member) => {
    const id = finiteNumber(member?.id)
    const detailParts = []
    const beta = betaText(member)
    if (beta !== undefined) detailParts.push(`β ${beta}`)
    const behavior = member?.behavior
    if (behavior === 'load-only') detailParts.push('虚面（只导荷）')
    return {
      kind: 'member',
      id: id ?? 0,
      label: memberLabel(member),
      detail: detailParts.length === 0 ? undefined : detailParts.join(' · '),
      badge: memberBadge(document, member),
      selected: id !== undefined && isSelected('member', id),
    }
  }
  const memberItems = frameMembers.map(memberItem)
  const shellItems = shellMembers.map(memberItem)

  // ── 支座 ────────────────────────────────────────────────────
  const supports = asArray(document.supports).filter((support) => {
    if (activeIds === null) return true
    const memberId = finiteNumber(support?.target?.member)
    return memberId !== undefined && activeIds.has(memberId)
  })
  const supportItems = supports.map((support) => ({
    kind: 'support',
    id: finiteNumber(support?.id) ?? 0,
    label: `#${String(finiteNumber(support?.id) ?? '?')} ${supportPresetText(support)}`,
    detail: supportTargetText(support),
    selected: false,
  }))

  // ── 约束（刚性楼板假定 + 两结点 Link） ───────────────────────
  const rigidDiaphragm = document?.analysisConfig?.assumptions?.rigidDiaphragm === true
  const links = asArray(document.links)
  const constraintItems = [
    ...(rigidDiaphragm
      ? [
          {
            kind: 'info',
            id: 0,
            label: '刚性楼板假定',
            detail: 'analysisConfig.assumptions.rigidDiaphragm = true',
            selected: false,
          },
        ]
      : []),
    ...links.map((link) => ({
      kind: 'info',
      id: finiteNumber(link?.id) ?? 0,
      label: `连接 #${String(finiteNumber(link?.id) ?? '?')}${textOf(link?.name) === undefined ? '' : ` · ${textOf(link?.name)}`}`,
      detail: '两结点线性连接（Link）',
      selected: false,
    })),
  ]

  // ── 预应力 / 索 ─────────────────────────────────────────────
  const prestressPatterns = asArray(document.patterns).filter(
    (pattern) => pattern?.kind === 'prestress',
  )
  const prestressItems = prestressPatterns.map((pattern) => ({
    kind: 'info',
    id: finiteNumber(pattern?.id) ?? 0,
    label: `样式 #${String(finiteNumber(pattern?.id) ?? '?')} · ${textOf(pattern?.name) ?? '未命名'}`,
    detail: '预应力样式（当前内核没有索单元，按样式编辑荷载）',
    selected: false,
  }))

  // ── 荷载：样式 → 工况 → 组合 ─────────────────────────────────
  const patterns = asArray(document.patterns)
  const loadCases = asArray(document.loadCases)
  const loadCombinations = asArray(document.loadCombinations)
  const namedItem = (kindLabel, entity) => ({
    kind: 'info',
    id: finiteNumber(entity?.id) ?? 0,
    label: `${kindLabel} #${String(finiteNumber(entity?.id) ?? '?')} · ${textOf(entity?.name) ?? '未命名'}`,
    selected: false,
  })
  const loadChildren = [
    {
      key: 'patterns',
      label: '样式',
      count: patterns.length,
      items: patterns.map((pattern) =>
        namedItem(labelFor(LOAD_CASE_KIND_LABELS, pattern?.kind), pattern),
      ),
      empty: '没有荷载样式。',
    },
    {
      key: 'loadCases',
      label: '工况',
      count: loadCases.length,
      items: loadCases.map((loadCase) => namedItem('工况', loadCase)),
      empty: '没有荷载工况。',
    },
    {
      key: 'loadCombinations',
      label: '组合',
      count: loadCombinations.length,
      items: loadCombinations.map((combination) =>
        namedItem(labelFor(LOAD_COMBINATION_KIND_LABELS, combination?.kind), combination),
      ),
      empty: '没有荷载组合。',
    },
  ]

  // ── 施工阶段 ────────────────────────────────────────────────
  const stages = readStages(document)
  const stageItems = [
    {
      kind: 'stage-all',
      id: 0,
      label: '一次成型（全部构件）',
      detail: stages.length === 0 ? '文档没有定义施工阶段' : `当前 ${members.length} 根构件都参与`,
      selected: stage === null && stageProblem === null,
    },
    ...stages.map((entry) => ({
      kind: 'stage',
      id: entry.id ?? 0,
      label: `阶段 ${entry.index + 1} · ${entry.name}`,
      detail: `${entry.activates.length} 根新增构件`,
      selectable: entry.id !== undefined,
      selected: stage !== null && stage.id === entry.id,
    })),
  ]

  const groups = [
    {
      key: 'nodes',
      label: '结点',
      count: nodeItems.length,
      items: nodeItems,
      empty: '文档里没有可显示的结点（构件缺少有效控制点）。',
      selectable: true,
    },
    {
      key: 'members',
      label: '构件',
      count: memberItems.length,
      countLabel:
        stage === null
          ? undefined
          : `${stage.activeCount} / ${stage.totalCount} 激活`,
      items: memberItems,
      empty:
        stage === null ? '文档里没有杆系构件。' : '当前阶段没有活动的杆系构件。',
      selectable: true,
    },
    {
      key: 'slabs',
      label: '板 / 墙',
      count: shellItems.length,
      items: shellItems,
      empty: stage === null ? '文档里没有板或墙。' : '当前阶段没有活动的板或墙。',
      selectable: true,
    },
    {
      key: 'supports',
      label: '支座',
      count: supportItems.length,
      items: supportItems,
      empty: '文档里没有支座。',
    },
    {
      key: 'constraints',
      label: '约束',
      count: constraintItems.length,
      items: constraintItems,
      empty: '没有刚性楼板假定，也没有两结点连接（按柔性楼板计算）。',
    },
    {
      key: 'prestress',
      label: '预应力 / 索',
      count: prestressItems.length,
      items: prestressItems,
      empty: '当前文档没有预应力样式。',
    },
    {
      key: 'loads',
      label: '荷载',
      count: patterns.length + loadCases.length + loadCombinations.length,
      children: loadChildren,
    },
    {
      key: 'stages',
      label: '施工阶段',
      count: stages.length,
      // 阶段是这个工作区的关键：标题写「3 个阶段」比裸计数 3 更清楚。
      countLabel: stages.length > 0 ? `${stages.length} 个阶段` : undefined,
      items: stageItems,
      empty: '文档没有定义施工阶段（按一次成型分析）。',
    },
  ]

  const summaryParts = [
    `共 ${members.length} 根构件`,
    `${derivedNodes.length} 个结点`,
    `${asArray(document.supports).length} 个支座`,
  ]
  if (stages.length > 0) summaryParts.push(`${stages.length} 个施工阶段`)
  if (stage !== null) {
    summaryParts.push(`阶段 ${stage.index + 1} 活动 ${stage.activeCount} 根`)
  }

  return {
    empty: false,
    message:
      members.length === 0 && derivedNodes.length === 0 && asArray(document.supports).length === 0
        ? '文档里没有构件、结点或支座。'
        : '',
    summary: summaryParts.join(' · '),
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

// ── 渲染 ──────────────────────────────────────────────────────

const ROW_STYLE =
  'display:flex;align-items:center;gap:6px;min-height:24px;padding:3px 10px;' +
  'font-size:12.5px;line-height:1.4;border-radius:0;color:#c3cfdb'
const SELECTED_STYLE = ';background:#17384a;box-shadow:inset 2px 0 0 #4cc2ff;color:#eaf6ff'
const BADGE_STYLE = 'margin-left:auto;color:#7d8b9a;font-size:11px;white-space:nowrap'
const DETAIL_STYLE = 'color:#7d8b9a;font-size:11px;white-space:nowrap'

function rowStyle(selected) {
  return ROW_STYLE + (selected ? SELECTED_STYLE : '')
}

function renderBadge(badge) {
  return badge === undefined ? null : h('span', { style: BADGE_STYLE }, badge)
}

/**
 * 分组标题右侧的徽标文本。
 *
 * 只显示**有内容**的计数：折叠状态下 `板 / 墙 0`、`支座 0` 这一串零会白占
 * 左栏宽度。`countLabel` 优先（施工阶段用 `3 个阶段`，构件的阶段筛选用
 * `3 / 4 激活`），它本身就是"有内容"的表达。
 */
function groupBadge(group) {
  if (typeof group?.countLabel === 'string' && group.countLabel.length > 0) {
    return group.countLabel
  }
  const count = group?.count
  return typeof count === 'number' && count > 0 ? String(count) : undefined
}

function renderTreeItem(item, view) {
  // 只有结点/构件行是可选的；支座、约束、荷载等行点不出属性（不假装可点）。
  const selectable = item.kind === 'node' || item.kind === 'member'
  const onClick =
    selectable && typeof view?.onSelect === 'function'
      ? () => {
          if (item.kind === 'node') view.onSelect({ kind: 'node', id: item.id })
          else view.onSelect({ kind: 'member', id: item.id })
        }
      : undefined
  return h(
    'li',
    {
      class: `bio-tree-item${item.selected ? ' is-selected' : ''}`,
      style: rowStyle(item.selected) + ';padding-left:26px' + (onClick === undefined ? '' : ';cursor:pointer'),
      dataset: { itemKind: item.kind, itemId: String(item.id) },
      onClick,
    },
    item.label,
    item.detail === undefined ? null : h('span', { style: DETAIL_STYLE }, item.detail),
    renderBadge(item.badge),
  )
}

function renderStageItem(item, view) {
  const onClick =
    typeof view?.onStageChange === 'function'
      ? () => {
          if (item.kind === 'stage-all') view.onStageChange(null)
          else if (item.kind === 'stage' && item.selectable !== false) view.onStageChange(item.id)
        }
      : undefined
  return h(
    'li',
    {
      class: `bio-tree-stage${item.selected ? ' is-active' : ''}`,
      style:
        rowStyle(item.selected) +
        ';padding-left:26px' +
        (onClick === undefined ? '' : ';cursor:pointer'),
      dataset: { itemKind: item.kind, itemId: String(item.id) },
      onClick,
    },
    item.label,
    item.detail === undefined ? null : h('span', { style: DETAIL_STYLE }, item.detail),
  )
}

function renderGroupChildren(group, view) {
  return h(
    'div',
    null,
    ...group.children.map((child) => {
      const items =
        child.items.length === 0
          ? [h('li', { style: NOTE_STYLE + ';padding-left:44px' }, child.empty)]
          : child.items.map((item) =>
              h(
                'li',
                {
                  style: rowStyle(false) + ';padding-left:44px',
                  class: 'bio-tree-item',
                  dataset: { itemKind: item.kind, itemId: String(item.id) },
                },
                item.label,
              ),
            )
      return h(
        'div',
        null,
        h(
          'div',
          { style: NOTE_STYLE + ';padding:4px 10px 0 26px;color:#9fb0c0' },
          `${child.label}（${child.count}）`,
        ),
        h('ul', { style: LIST_STYLE }, ...items),
      )
    }),
  )
}

/** 纯函数：视图状态 → 模型树 vnode。 */
export function renderModelTree(view) {
  const model = buildModelTree(view)
  if (model.empty) {
    return h(
      'section',
      { class: 'bio-model-tree' },
      h('h3', { style: HEADING_STYLE }, '模型'),
      h('p', { style: NOTE_STYLE }, model.message),
    )
  }

  // 传整组而不是 key：施工阶段是否默认展开取决于它有没有内容。
  const collapsed = (group) => view?.ui?.isCollapsed?.(group) === true

  return h(
    'section',
    { class: 'bio-model-tree' },
    h('h3', { style: HEADING_STYLE }, '模型'),
    h('p', { style: NOTE_STYLE }, model.summary),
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
              'background:#17384a;color:#bfe6ff;font-size:11.5px;display:flex;gap:8px;align-items:center',
          },
          `当前阶段：阶段 ${model.stage.index + 1} · ${model.stage.name}` +
            `（${model.stage.activeCount} / ${model.stage.totalCount} 构件）`,
          h(
            'span',
            {
              style: 'margin-left:auto;cursor:pointer;text-decoration:underline dotted',
              onClick: () => view?.onStageChange?.(null),
              dataset: { action: 'show-all-stages' },
            },
            '显示全部',
          ),
        ),
    ...model.groups.map((group) => {
      const isCollapsed = collapsed(group)
      return h(
        'section',
        { class: 'bio-tree-group', dataset: { groupKey: group.key } },
        h(
          'div',
          {
            class: 'bio-tree-group-header',
            style: rowStyle(false) + ';cursor:pointer',
            dataset: { groupHeader: group.key },
            onClick: () => view?.ui?.toggleGroup?.(group),
          },
          h('span', { style: 'width:12px;color:#7d8b9a;font-size:10px' }, isCollapsed ? '▸' : '▾'),
          group.label,
          renderBadge(groupBadge(group)),
        ),
        isCollapsed
          ? null
          : group.children !== undefined
            ? renderGroupChildren(group, view)
            : h(
                'ul',
                { style: LIST_STYLE },
                group.items.length === 0
                  ? [h('li', { style: NOTE_STYLE + ';padding-left:26px' }, group.empty)]
                  : group.items.map((item) =>
                      item.kind === 'stage' || item.kind === 'stage-all'
                        ? renderStageItem(item, view)
                        : renderTreeItem(item, view),
                    ),
              ),
      )
    }),
    h(
      'p',
      { style: NOTE_STYLE },
      model.groupCount === 0
        ? '文档里没有分组（楼层/跨由特化插件解释，树不再按楼层分）。'
        : `文档里另有 ${model.groupCount} 个分组（${model.groupKinds.join(' / ')}），` +
            '成员归属由特化插件在查询时算，树只列实体本身。',
    ),
  )
}

/**
 * 面板自己的折叠状态：只重画这一个面板，不广播给别的面板。
 *
 * 只记**用户手动切换过**的组（key → 折叠?），没动过的组每次按
 * {@link isCollapsedByDefault} 算——施工阶段是否展开要跟着文档内容走。
 *
 * 重置时机：换工作区。文档 `guid` 是跨重画的稳定身份，编辑（guid 不变）
 * 不该丢掉用户已经打开的组；切到另一份文档（guid 变了）则回到默认，
 * 否则 A 工作区手动展开的结点组会在 B 工作区里莫名其妙地展开。
 *
 * @param {() => void} repaint
 * @param {ReturnType<typeof import('./store.js').createWorkbenchStore>} [store]
 */
function createModelTreeUi(repaint, store) {
  const overrides = new Map()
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
  }
}

/** 造一个绑定指定 store 的模型树面板（测试用）。 */
export function createModelTreePanel(store) {
  return createPanel({
    id: 'struct-workbench.model-tree',
    title: '模型树',
    slot: 'left',
    order: 10,
    icon: '▤',
    store,
    render: renderModelTree,
    createUi: createModelTreeUi,
  })
}

/** 客户端插件注册的模型树面板（左栏槽位）。 */
export const modelTreePanel = createModelTreePanel(defaultStore)
