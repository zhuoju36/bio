/**
 * 模型树面板（左栏）：按设计稿分八组，每组可折叠、带计数徽标。
 *
 * ```
 * 节点 / 构件 / 板·墙 / 支座 / 约束 / 预应力·索 / 荷载（样式→工况→组合）/ 施工阶段
 * ```
 *
 * ## 10 万构件：拍平 + 虚拟化 + 懒加载（B4）
 *
 * 树是嵌套的，先拍平成行数组（{@link flattenModelTree}）再交给虚拟列表：
 * 组头行**永远在扁平数组里**、不受懒加载限制（条目被截断时组头仍显示真实
 * 计数）；列表组超过 500 条时只拍前 500 条，末尾一行「显示更多（还有 N 个）…」，
 * 点一次追加 500。行 DOM 只保留 `可见行 + 2×overscan` 个，滚动时原地复用。
 *
 * 组头行也参与虚拟化（滚动时会离开窗口）：左栏高度有限，把 8 个组头全部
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
import { memberLabel, isShellKind, labelFor, sectionLabel } from './labels.js'
import { createLazyArray } from './lazy-array.js'
import {
  linkTreeDetail,
  linkTreeLabel,
  requestLinkDelete,
  requestLinkEdit,
} from './link-model.js'
import { createPanel } from './panel.js'
import { deriveNodes } from './nodes.js'
import { activeMemberIdSet, readStages } from './stages.js'
import { store as defaultStore } from './store.js'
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
  // 不分阶段时不复制 10 万项数组；杆件/板墙一次遍历分开（三次 filter 会多复制两遍）。
  const visibleMembers = activeIds === null ? members : members.filter(memberVisible)
  const frameMembers = []
  const shellMembers = []
  for (const member of visibleMembers) {
    if (isShellKind(member?.kind)) shellMembers.push(member)
    else frameMembers.push(member)
  }

  // ── 节点 ────────────────────────────────────────────────────
  const derivedNodes = deriveNodes(document).nodes
  const visibleNodes =
    activeIds === null
      ? derivedNodes
      : derivedNodes.filter((node) => node.memberIds.some((id) => activeIds.has(id)))
  // 惰性数组：10 万结点/构件只在真正显示（或遍历）时构造条目对象。
  // 组行/计数只读 `length`，展开时扁平化也只取前 500 个（见 flattenModelTree）。
  const nodeItems = createLazyArray(visibleNodes.length, (index) => {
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
  const memberItems = createLazyArray(frameMembers.length, (index) => memberItem(frameMembers[index]))
  const shellItems = createLazyArray(shellMembers.length, (index) => memberItem(shellMembers[index]))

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
      label: '节点',
      count: nodeItems.length,
      items: nodeItems,
      empty: '文档里没有可显示的节点（构件缺少有效控制点）。',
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
    `${derivedNodes.length} 个节点`,
    `${asArray(document.supports).length} 个支座`,
  ]
  if (stages.length > 0) summaryParts.push(`${stages.length} 个施工阶段`)
  if (stage !== null) {
    summaryParts.push(`阶段 ${stage.index + 1} 活动 ${stage.activeCount} 根`)
  }
  // 多选规模（视口框选 / Shift 追加后）：树只高亮主选中一行，但"选了多少"
  // 必须在这里说出来，否则用户会以为框选只选了一根。
  const selectedMemberCount = Array.isArray(view?.selectionSet?.members)
    ? view.selectionSet.members.length
    : 0
  const selectedNodeCount = Array.isArray(view?.selectionSet?.nodes)
    ? view.selectionSet.nodes.length
    : 0
  if (selectedMemberCount + selectedNodeCount > 1) {
    summaryParts.push(
      `已选 ${selectedMemberCount} 根构件` +
        (selectedNodeCount > 0 ? ` / ${selectedNodeCount} 个节点` : ''),
    )
  }

  return {
    empty: false,
    message:
      members.length === 0 && derivedNodes.length === 0 && asArray(document.supports).length === 0
        ? '文档里没有构件、节点或支座。'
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
 * 8 个组头行**永远**进入扁平数组（折叠时也保留，只是不带条目），且**不受
 * 500 条懒加载限制影响**——它们是导航骨架，条目被截断时组头仍显示真实计数。
 * 组头本身也参与虚拟化（滚动时和普通行一样离开窗口）：左栏高度有限，
 * 把 8 个组头固定在顶部会挤掉真正可滚的条目区。这是本任务允许的两种实现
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
      rows.push({ kind: 'note', text: group.empty, depth: 1 })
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
 */
function applyRowBox(element, depth) {
  const style = element.style
  style.display = 'flex'
  style.alignItems = 'center'
  style.gap = '6px'
  style.boxSizing = 'border-box'
  style.overflow = 'hidden'
  style.whiteSpace = 'nowrap'
  style.fontSize = '12.5px'
  style.lineHeight = '1.4'
  style.padding = depth === 0 ? '3px 10px' : depth === 1 ? '3px 10px 3px 26px' : '3px 10px 3px 44px'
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
  'action',
  'group',
  'treeKind',
]

function clearRowDataset(element) {
  for (const key of TREE_DATASET_KEYS) delete element.dataset[key]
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
  if (row.kind !== 'item') return
  const item = row.item
  if (item === null || item === undefined) return
  if (item.kind === 'stage' || item.kind === 'stage-all') {
    if (typeof view?.onStageChange !== 'function') return
    if (item.kind === 'stage-all') view.onStageChange(null)
    else if (item.selectable !== false) view.onStageChange(item.id)
    return
  }
  if (typeof view?.onSelect !== 'function') return
  if (item.kind === 'node') view.onSelect({ kind: 'node', id: item.id })
  else if (item.kind === 'member') view.onSelect({ kind: 'member', id: item.id })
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
      style.fontSize = '11.5px'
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
      return element
    }

    if (model.kind === 'more') {
      element.className = 'bio-tree-row bio-tree-more'
      element.dataset.action = 'show-more'
      element.dataset.group = model.groupKey
      style.cursor = 'pointer'
      style.color = '#4cc2ff'
      arrow.style.display = 'none'
      label.textContent = `显示更多（还有 ${formatCount(model.remaining)} 个）…`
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
      : item.kind === 'node' || item.kind === 'member' || item.kind === 'link'
    element.className = `bio-tree-row bio-tree-item${isStage ? ' bio-tree-stage' : ''}`
    element.dataset.itemKind = item.kind
    element.dataset.itemId = String(item.id)
    if (selectable) style.cursor = 'pointer'
    if (item.selected === true) {
      element.className += isStage ? ' is-active' : ' is-selected'
      style.background = '#17384a'
      style.boxShadow = 'inset 2px 0 0 #4cc2ff'
      style.color = '#eaf6ff'
    }
    arrow.style.display = 'none'
    label.textContent = typeof item.label === 'string' ? item.label : ''
    if (item.detail !== undefined) detail.textContent = item.detail
    if (item.badge !== undefined) badge.textContent = item.badge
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
      h('h3', { style: HEADING_STYLE }, '模型'),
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
              'background:#17384a;color:#bfe6ff;font-size:11.5px;display:flex;gap:8px;align-items:center;flex:none',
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
        ? '文档里没有分组（楼层/跨由特化插件解释，树不再按楼层分）。'
        : `文档里另有 ${model.groupCount} 个分组（${model.groupKinds.join(' / ')}），` +
            '成员归属由特化插件在查询时算，树只列实体本身。',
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
    title: '模型树',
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
