/**
 * 模型树面板：楼层（`kind === 'storey'` 的分组）+ 构件按层分组 + 未分组构件。
 *
 * ## 成员归属从哪来（一个刻意的回退）
 *
 * 按 ADR-0017 §三，成员归属**不存**，由特化插件的 `GroupKindSpec.resolve()`
 * 在查询时算。浏览器里的面板拿不到服务端的特化注册表，所以正确的数据来源是
 * 宿主把 `resolve()` 的结果桥接进来（`store.setGroupMembersResolver(fn)`）。
 *
 * 没有宿主解析器时，本文件**只对 `storey` 做一次几何回退**：按构件最低控制点
 * 标高落在 `[elevation, elevation + height)` 带内归层——与
 * `bio-plugin-struct-multistory/src/storey.ts` 的规则一致（1 mm 容差、
 * 半开区间、零高度层按标高带）。这是**只读显示的镜像**，不是第二份权威：
 * 规则若变化，这里要同步；能拿到宿主解析器时绝不使用回退。
 *
 * 其他分组种类（`span` / `panel` / …）不认识就不猜：显式列成"未解析的分组，
 * 本 profile 未提供该 kind 的解析器"，而不是把成员悄悄塞进"未分组"。
 */

import { createPanel } from './panel.js'
import { store as defaultStore } from './store.js'
import {
  HEADING_STYLE,
  LIST_STYLE,
  NOTE_STYLE,
  SUBHEADING_STYLE,
} from './styles.js'
import { toDisplayElevation } from './units.js'
import { h } from './vdom.js'

/**
 * 楼层标高容差（米）。
 *
 * 与特化插件一致取 1 mm：楼层标高是工程值（3.5995 / 3.600），不是结点坐标的
 * 浮点尾差；用 1 µm 会把差 0.5 mm 的两根梁分到不同层。
 */
const STOREY_ELEVATION_TOLERANCE = 1e-3

/** 构件种类显示名。未知种类原样显示，不猜。 */
const MEMBER_KIND_LABELS = {
  beam: '梁',
  column: '柱',
  brace: '支撑',
  wall: '墙',
  slab: '板',
  foundation: '基础',
  truss: '桁架杆',
}

/** 分组种类显示名。 */
const GROUP_KIND_LABELS = {
  storey: '楼层',
  span: '跨',
  panel: '节间',
  array: '阵列',
}

function labelFor(map, kind) {
  return map[kind] ?? String(kind)
}

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * 读出楼层几何（层底标高、层高），畸形属性返回 `undefined` 而不是抛异常。
 *
 * `attributes` 的解释权归特化插件（ADR-0017 §三）；核心与界面只负责显示。
 * 用户可能正只读打开一份坏文档，属性缺失/字符串/NaN 不该让模型树崩掉。
 */
export function storeyGeometry(group) {
  const attributes = group?.attributes ?? {}
  const elevation = finiteNumber(attributes['elevation'])
  const height = finiteNumber(attributes['height'])
  if (elevation === undefined || height === undefined || height < 0) return undefined
  return { elevation, height }
}

/** 构件的最低控制点标高（米）；没有有限 z 坐标时返回 `undefined`。 */
export function lowestControlPointElevation(member) {
  const points = asArray(member?.points)
  let lowest
  for (const point of points) {
    const z = Array.isArray(point) ? point[2] : undefined
    if (!Number.isFinite(z)) continue
    if (lowest === undefined || z < lowest) lowest = z
  }
  return lowest
}

/**
 * 标高是否落在楼层带内（与 multistory 的 `storeyBandContains` 同语义）。
 *
 * 上界减容差是刻意的：楼面上的梁归**下方楼层**（该楼面是下一层的层底），
 * 相邻两层不能同时包含同一根梁。
 */
export function storeyBandContains(elevation, height, z) {
  if (!Number.isFinite(elevation) || !Number.isFinite(height) || !Number.isFinite(z)) return false
  if (height < 0) return false
  const tolerance = STOREY_ELEVATION_TOLERANCE
  if (height === 0) return Math.abs(z - elevation) <= tolerance
  return z >= elevation - tolerance && z < elevation + height - tolerance
}

/**
 * 按几何推断某层的构件 id（仅 `storey` 的回退路径）。
 *
 * 返回 `undefined` 表示"这层属性坏了、推不出来"——调用方据此把分组列为未解析，
 * 而不是把它当成"这层没有构件"（后者会让构件错误地出现在"未分组"里）。
 */
export function inferStoreyMemberIds(group, members) {
  const geometry = storeyGeometry(group)
  if (geometry === undefined) return undefined
  const ids = []
  for (const member of members) {
    const z = lowestControlPointElevation(member)
    if (z === undefined) continue
    if (storeyBandContains(geometry.elevation, geometry.height, z)) ids.push(member.id)
  }
  return ids
}

/** 楼层排序：先 `order`，再 `elevation`，最后 id（`order` 只出现在一边时优先有 order 的）。 */
function compareStoreyEntries(left, right) {
  const leftOrder = finiteNumber(left.group?.order)
  const rightOrder = finiteNumber(right.group?.order)
  if (leftOrder !== undefined && rightOrder !== undefined && leftOrder !== rightOrder) {
    return leftOrder - rightOrder
  }
  if (leftOrder !== undefined && rightOrder === undefined) return -1
  if (leftOrder === undefined && rightOrder !== undefined) return 1

  const leftElevation = left.geometry?.elevation
  const rightElevation = right.geometry?.elevation
  if (
    leftElevation !== undefined &&
    rightElevation !== undefined &&
    leftElevation !== rightElevation
  ) {
    return leftElevation - rightElevation
  }
  if (leftElevation !== undefined && rightElevation === undefined) return -1
  if (leftElevation === undefined && rightElevation !== undefined) return 1

  return (finiteNumber(left.group?.id) ?? 0) - (finiteNumber(right.group?.id) ?? 0)
}

/** 分组排序：楼层按 order/elevation 排在前，其他分组保持文档顺序排在后。 */
function compareGroups(left, right) {
  const leftStorey = left.group?.kind === 'storey'
  const rightStorey = right.group?.kind === 'storey'
  if (leftStorey && rightStorey) return compareStoreyEntries(left, right)
  if (leftStorey) return -1
  if (rightStorey) return 1
  return 0
}

function memberLabel(member) {
  const id = finiteNumber(member?.id) ?? '?'
  const kind = labelFor(MEMBER_KIND_LABELS, member?.kind)
  const name = typeof member?.name === 'string' && member.name.length > 0 ? member.name : undefined
  return name === undefined ? `#${id} ${kind}` : `#${id} ${name} · ${kind}`
}

/**
 * 纯函数：把视图状态算成模型树。
 *
 * @param {{ document: object | null, documentError?: string | null,
 *           resolveGroup?: ((group: object) => readonly number[] | undefined) | null,
 *           selection?: { kind: string, id: number } | null }} view
 */
export function buildModelTree(view) {
  const document = view?.document
  if (document === null || document === undefined) {
    return {
      empty: true,
      message: view?.documentError ?? '尚未打开项目文档。',
      summary: '',
      entries: [],
      unresolved: [],
      ungrouped: [],
    }
  }

  const members = asArray(document.members)
  const groups = asArray(document.groups)
  const memberById = new Map()
  for (const member of members) {
    const id = finiteNumber(member?.id)
    if (id !== undefined) memberById.set(id, member)
  }

  const resolveGroup = typeof view?.resolveGroup === 'function' ? view.resolveGroup : undefined
  const entries = []
  const unresolved = []
  const assigned = new Set()

  for (const group of groups) {
    const groupId = finiteNumber(group?.id)
    const kind = group?.kind
    let resolvedIds
    let problem

    if (resolveGroup !== undefined) {
      try {
        resolvedIds = resolveGroup(group)
      } catch (error) {
        resolvedIds = undefined
        problem = `宿主的分组解析器对「${String(group?.name ?? groupId)}」抛错：${
          error instanceof Error ? error.message : String(error)
        }`
      }
      if (resolvedIds !== undefined && !Array.isArray(resolvedIds)) {
        resolvedIds = undefined
        problem = '宿主的分组解析器没有返回 id 数组，无法列出成员。'
      }
    }

    if (resolvedIds === undefined && problem === undefined) {
      if (kind === 'storey') {
        resolvedIds = inferStoreyMemberIds(group, members)
        if (resolvedIds === undefined) {
          problem = '楼层属性无效（缺少 elevation/height 或不是有限数值），无法列出成员。'
        }
      } else {
        problem = `本 profile 未提供 ${String(kind)} 分组种类的解析器，无法列出成员。`
      }
    }

    if (resolvedIds === undefined) {
      unresolved.push({ group, problem: problem ?? '无法解析成员。' })
      continue
    }

    const memberIds = []
    const seen = new Set()
    for (const rawId of resolvedIds) {
      const id = finiteNumber(rawId)
      if (id === undefined || seen.has(id) || !memberById.has(id)) continue
      seen.add(id)
      memberIds.push(id)
      assigned.add(id)
    }

    entries.push({
      group,
      geometry: kind === 'storey' ? storeyGeometry(group) : undefined,
      memberIds,
      members: memberIds.map((id) => memberById.get(id)),
    })
  }

  entries.sort(compareGroups)

  const ungroupedIds = []
  for (const member of members) {
    const id = finiteNumber(member?.id)
    if (id !== undefined && !assigned.has(id)) ungroupedIds.push(id)
  }

  const storeyCount = entries.filter((entry) => entry.group?.kind === 'storey').length
  const summaryParts = [
    `共 ${members.length} 根构件`,
    `${groups.length} 个分组（${storeyCount} 层）`,
    `${ungroupedIds.length} 根未分组`,
  ]
  if (unresolved.length > 0) summaryParts.push(`${unresolved.length} 个分组未解析`)

  return {
    empty: false,
    message: members.length === 0 && groups.length === 0 ? '文档里没有构件或分组。' : '',
    summary: summaryParts.join(' · '),
    entries,
    unresolved,
    ungrouped: ungroupedIds.map((id) => memberById.get(id)),
  }
}

function renderMemberItem(member, view, selected) {
  return h(
    'li',
    {
      class: `bio-model-tree-member${selected ? ' is-selected' : ''}`,
      style:
        'padding:3px 6px;border-radius:4px;cursor:pointer;background:' +
        (selected ? '#1d4a63' : 'transparent') +
        ';border:1px solid ' +
        (selected ? '#4cc2ff' : 'transparent'),
      dataset: { memberId: String(member?.id ?? '') },
      onClick:
        typeof view?.onSelect === 'function'
          ? () => view.onSelect({ kind: 'member', id: member.id })
          : undefined,
    },
    memberLabel(member),
  )
}

function renderGroupEntry(entry, view) {
  const group = entry.group
  const kindLabel = labelFor(GROUP_KIND_LABELS, group?.kind)
  const id = finiteNumber(group?.id) ?? '?'
  const headerText =
    group?.kind === 'storey'
      ? `${String(group?.name ?? '未命名楼层')} · ${kindLabel} #${id}`
      : `${String(group?.name ?? '未命名分组')} · ${kindLabel} #${id}`

  const detailParts = []
  if (entry.geometry !== undefined) {
    detailParts.push(`标高 ${toDisplayElevation(entry.geometry.elevation)}`)
    detailParts.push(`层高 ${toDisplayElevation(entry.geometry.height)}`)
  }
  detailParts.push(`${entry.members.length} 根构件`)

  const selectedId =
    view?.selection?.kind === 'member' && Number.isFinite(view.selection.id)
      ? view.selection.id
      : undefined

  return h(
    'section',
    { class: 'bio-model-tree-group', dataset: { groupId: String(id) } },
    h('h4', { style: SUBHEADING_STYLE }, headerText),
    h('p', { style: NOTE_STYLE }, detailParts.join(' · ')),
    entry.members.length === 0
      ? h('p', { style: NOTE_STYLE }, '本层没有构件。')
      : h(
          'ul',
          { style: LIST_STYLE },
          ...entry.members.map((member) =>
            renderMemberItem(member, view, selectedId !== undefined && member?.id === selectedId),
          ),
        ),
  )
}

function renderUnresolved(unresolved) {
  return h(
    'section',
    { class: 'bio-model-tree-unresolved' },
    h('h4', { style: SUBHEADING_STYLE }, `未解析的分组（${unresolved.length}）`),
    h(
      'ul',
      { style: LIST_STYLE },
      ...unresolved.map((item) =>
        h(
          'li',
          { style: NOTE_STYLE },
          `「${String(item.group?.name ?? '未命名分组')}」` +
            `（${labelFor(GROUP_KIND_LABELS, item.group?.kind)} #${String(item.group?.id ?? '?')}）：` +
            item.problem,
        ),
      ),
    ),
  )
}

function renderUngrouped(model, view) {
  const caveat =
    model.unresolved.length === 0
      ? ''
      : `（另有 ${model.unresolved.length} 个分组未解析，其中的构件可能也在这里）`
  return h(
    'section',
    { class: 'bio-model-tree-ungrouped' },
    h('h4', { style: SUBHEADING_STYLE }, `未分组构件（${model.ungrouped.length}）${caveat}`),
    h(
      'ul',
      { style: LIST_STYLE },
      ...model.ungrouped.map((member) => {
        const selected =
          view?.selection?.kind === 'member' && view.selection.id === member?.id
        return renderMemberItem(member, view, selected)
      }),
    ),
  )
}

/**
 * 纯函数：视图状态 → 模型树 vnode。
 *
 * 不读全局 `document`、不发请求、不改状态；`onSelect` 只声明"点了要通知谁"。
 */
export function renderModelTree(view) {
  const model = buildModelTree(view)
  if (model.empty) {
    return h(
      'section',
      { class: 'bio-model-tree' },
      h('h3', { style: HEADING_STYLE }, '模型树'),
      h('p', { style: NOTE_STYLE }, model.message),
    )
  }

  return h(
    'section',
    { class: 'bio-model-tree' },
    h('h3', { style: HEADING_STYLE }, '模型树'),
    h('p', { style: NOTE_STYLE }, model.summary),
    ...(model.message === '' ? [] : [h('p', { style: NOTE_STYLE }, model.message)]),
    ...model.entries.map((entry) => renderGroupEntry(entry, view)),
    ...(model.unresolved.length === 0 ? [] : [renderUnresolved(model.unresolved)]),
    ...(model.ungrouped.length === 0 ? [] : [renderUngrouped(model, view)]),
  )
}

/**
 * 造一个绑定指定 store 的模型树面板（测试用；生产用下面绑单例的那个）。
 */
export function createModelTreePanel(store) {
  return createPanel({
    id: 'struct-workbench-model-tree',
    title: '模型树',
    slot: 'main',
    order: 10,
    icon: '▤',
    store,
    render: renderModelTree,
  })
}

/** 客户端插件注册的模型树面板（主屏槽位）。 */
export const modelTreePanel = createModelTreePanel(defaultStore)
