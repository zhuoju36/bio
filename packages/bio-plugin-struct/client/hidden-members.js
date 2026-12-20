/**
 * 「哪些构件当前不可见 / 不可选」的**纯函数口径**（P339）。
 *
 * ## 两个来源
 *
 *  1. **用户显式隐藏**：`store.hiddenMemberIds`（`H` / 隐藏选中 / 显示全部），
 *     本来只覆盖构件；
 *  2. **整类显示模式**：框架「隐藏」、面「隐藏」、体块「隐藏」——它们不是
 *     逐构件集合，但语义上同样"看不见"。
 *
 * 视口画什么、点选/框选能碰到什么、模型树能否选中、命令选择是否作用，都必须
 * 读同一份并集；否则就会出现"看不见但能选中 / 看不见却被删除"。
 *
 * 本模块不直接 import three / DOM / i18n：`node --test` 可直接测（id 集合的
 * 规范化/并集与模型树隐藏判定复用 `bio-viewport` 的纯逻辑）。
 */

// Phase 2：id 集合的规范化与"并集"唯一实现在 `bio-viewport` 的
// `hidden-filter`（`normalizeIdSet` / `combineIdSets`）；领域侧只保留
// "哪些构件属于被隐藏的类别"这条领域规则。
import { combineIdSets, isSelectionHidden } from '@building-in-one/bio-viewport'

/** 文档构件 → 分类（`surface` / `solid` / `frame`）。 */
export function memberCategoryOfRecord(member, documentMember) {
  const docKind = documentMember !== null && typeof documentMember === 'object'
    ? documentMember.kind
    : undefined
  if (docKind === 'solid') return 'solid'
  if (docKind === 'surface') return 'surface'
  const type = typeof member?.type === 'string' ? member.type : ''
  if (
    type.startsWith('shell') ||
    type.startsWith('plate') ||
    type.startsWith('membrane') ||
    type.startsWith('tension-membrane')
  ) {
    return 'surface'
  }
  return 'frame'
}

/**
 * 按**整类显示模式**被藏掉的构件 id 并集。
 *
 * `geometry` 提供构件行（同一块板可能有多个 shell 单元行，按 id 去重）；
 * `document` 提供 `kind`（几何行不一定带）。没有几何时返回空集合：不拿文档
 * 的 id 列表去猜"画了哪些"，那是另一条通道。
 *
 * @param {{
 *   document?: unknown,
 *   geometry?: unknown,
 *   displayMode?: unknown,
 *   surfaceDisplayMode?: unknown,
 *   solidDisplayMode?: unknown,
 * }} [state]
 * @returns {Set<number>}
 */
export function hiddenCategoryMemberIds(state = {}) {
  const hidden = new Set()
  const frameHidden = state.displayMode === 'hidden'
  const surfaceHidden = state.surfaceDisplayMode === 'hidden'
  const solidHidden = state.solidDisplayMode === 'hidden'
  if (!frameHidden && !surfaceHidden && !solidHidden) return hidden
  const document = state.document
  const members = Array.isArray(document?.members) ? document.members : []
  const docById = new Map()
  for (const member of members) {
    if (member === null || typeof member !== 'object') continue
    if (typeof member.id === 'number' && Number.isInteger(member.id) && member.id > 0) {
      docById.set(member.id, member)
    }
  }
  const rows = Array.isArray(state.geometry?.members) ? state.geometry.members : []
  for (const row of rows) {
    if (row === null || typeof row !== 'object') continue
    const id = row.id
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) continue
    const category = memberCategoryOfRecord(row, docById.get(id))
    if (category === 'surface' && surfaceHidden) hidden.add(id)
    else if (category === 'solid' && solidHidden) hidden.add(id)
    else if (category === 'frame' && frameHidden) hidden.add(id)
  }
  return hidden
}

/**
 * 显式隐藏 ∪ 整类隐藏。
 *
 * @param {unknown} hidden `store.hiddenMemberIds`
 * @param {Parameters<typeof hiddenCategoryMemberIds>[0]} state
 * @returns {Set<number>}
 */
export function combinedHiddenMemberIds(hidden, state = {}) {
  return combineIdSets(hidden, hiddenCategoryMemberIds(state))
}

/**
 * 选择目标是否已被隐藏（模型树 / 命令选择用）。
 *
 * 结点有逐结点隐藏集合 `hiddenNodes`（视口 `hiddenJointIds` 的镜像），
 * 整类 `showNodes === false` 时也不可选。v7 连接与构件共用 `hiddenMembers`
 * 的逐对象隐藏口径；支座 / 编组不在这条口径里。
 *
 * @param {{kind?: unknown, id?: unknown}|null|undefined} selection
 * @param {{hiddenMembers?: unknown, hiddenNodes?: unknown, showNodes?: unknown}} visibility
 */
export function selectionTargetHidden(selection, visibility = {}) {
  // 判定口径在内核（与点选/框选共用同一个 `isSelectionHidden`）。
  return isSelectionHidden(selection, visibility)
}
