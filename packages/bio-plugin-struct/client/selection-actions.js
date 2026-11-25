/**
 * 选择 → 右键菜单项 / 删除动作的**纯函数**。
 *
 * 为什么单独一个模块：菜单在 `viewport.js` 的挂载闭包里（DOM、相机、HTTP 都在
 * 那里），但"选中什么该给哪些项、Delete 键该走哪条删除器"是决策点，必须能在
 * `node --test` 里逐条钉住。这里只读文档数据，不碰 DOM、不发请求。
 *
 * ## 板/墙不是独立实体
 *
 * 本仓库的「板 / 墙」就是 `DocumentMember` 的两个 `kind`（`slab` / `wall`），
 * 没有 `DocumentPlate`。所以：
 *  - 删除板/墙与删除构件走**同一条** `POST /api/struct/members {action:'remove'}`；
 *  - 菜单仍分两个动作，因为用户看到的对象不同、确认文案也该不同；服务端不必
 *    新增端点。
 *
 * ## 为什么菜单要按选择动态生成
 *
 * 静态菜单会让用户对着板右键看到「删除构件」——点了要么没反应、要么删错对象。
 * 这里把"选中集合"先归类，再只给出对当前对象合法的动作；未选中时给一条
 * 可读的提示项（而不是空菜单，空菜单看起来像界面坏了）。
 */

/**
 * 工作台 → 视口：请求删除一个支座 / 一个孤立节点。
 *
 * 与 `bio:struct-link-delete` 同一约定：HTTP 写入口在视口插件，工作台树行只
 * 派发意图并读 `detail.handled`（没装视口时如实提示"删不了"，不假装成功）。
 */
export const SUPPORT_DELETE_EVENT = 'bio:struct-support-delete'
export const ISOLATED_NODE_DELETE_EVENT = 'bio:struct-isolated-node-delete'

/** 菜单/删除动作的稳定 id（不翻译；文案由词条表决定）。 */
export const SELECTION_ACTIONS = Object.freeze({
  deleteMembers: 'delete-members',
  deleteShells: 'delete-shells',
  releaseSupports: 'release-supports',
  deleteLink: 'delete-link',
  deleteIsolated: 'delete-isolated',
  none: 'none',
})

/**
 * 规范选择载荷（视口 store 是唯一写入口，这里只读它的四个字段）。
 *
 * @param {{
 *   selectionRef?: {kind?: unknown, id?: unknown} | null,
 *   selectedMembers?: readonly unknown[],
 *   selectedNodes?: readonly unknown[],
 *   selectedLink?: unknown,
 *   selectedSupport?: unknown,
 *   selectedIsolatedNode?: unknown,
 * }} store
 */
export function readSelection(store) {
  const ref = store?.selectionRef
  const kind = ref !== null && typeof ref === 'object' && typeof ref.kind === 'string'
    ? ref.kind
    : null
  return {
    refKind: kind,
    refId: Number(ref?.id),
    memberIds: positiveIds(store?.selectedMembers),
    nodeIds: positiveIds(store?.selectedNodes),
    linkId: positiveId(store?.selectedLink),
    supportId: positiveId(store?.selectedSupport),
    // 孤立节点下标 0 合法：与 id 的正整数规则分开。
    isolatedIndex: nonNegativeIndex(store?.selectedIsolatedNode),
  }
}

function positiveId(value) {
  const id = Number(value)
  return Number.isInteger(id) && id > 0 ? id : null
}

function positiveIds(value) {
  if (!Array.isArray(value)) return []
  const ids = []
  const seen = new Set()
  for (const item of value) {
    const id = positiveId(item)
    if (id === null || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

function nonNegativeIndex(value) {
  // `Number(null) === 0`：孤立节点下标 0 是合法值，所以必须先显式排除
  // null/undefined/空串，否则"没选中"会被读成"选中了下标 0 的节点"。
  if (value === null || value === undefined || value === '') return null
  const index = Number(value)
  return Number.isInteger(index) && index >= 0 ? index : null
}

function asArray(value) {
  return Array.isArray(value) ? value : []
}

/** 文档里的构件按 kind 分成板墙 / 杆件；文档读不到时全部按杆件处理。 */
function shellKindSet(document) {
  const shells = new Set()
  for (const member of asArray(document?.members)) {
    const id = positiveId(member?.id)
    if (id === null) continue
    if (member?.kind === 'wall' || member?.kind === 'slab') shells.add(id)
  }
  return shells
}

/** 支座锚在构件端点上：选中构件时这些支座可以被「释放约束…」删掉。 */
export function supportsOnMembers(document, memberIds) {
  const wanted = new Set(positiveIds(memberIds))
  if (wanted.size === 0) return []
  const ids = []
  for (const support of asArray(document?.supports)) {
    const id = positiveId(support?.id)
    const member = positiveId(support?.target?.member)
    if (id === null || member === null || !wanted.has(member)) continue
    ids.push(id)
  }
  return ids
}

/**
 * 选中集合归类。
 *
 * @returns {{
 *   kind: 'none'|'members'|'nodes'|'support'|'link'|'isolated-node',
 *   memberIds: number[], frameIds: number[], shellIds: number[],
 *   nodeIds: number[], linkId: number|null, supportId: number|null,
 *   isolatedIndex: number|null, attachedSupportIds: number[],
 * }}
 */
export function summarizeSelection(selection, document) {
  const shells = shellKindSet(document)
  const memberIds = selection.memberIds
  const frameIds = []
  const shellIds = []
  for (const id of memberIds) {
    // 文档读不到/构件不在文档里时按杆件处理：删除端点本来就是同一个，
    // 菜单文案保守写「构件」比替用户猜成板更安全。
    if (shells.has(id)) shellIds.push(id)
    else frameIds.push(id)
  }
  const attachedSupportIds = supportsOnMembers(document, memberIds)
  let kind = 'none'
  if (selection.supportId !== null) kind = 'support'
  else if (selection.linkId !== null) kind = 'link'
  else if (selection.isolatedIndex !== null) kind = 'isolated-node'
  else if (memberIds.length > 0) kind = 'members'
  else if (selection.nodeIds.length > 0) kind = 'nodes'
  return {
    kind,
    memberIds,
    frameIds,
    shellIds,
    nodeIds: selection.nodeIds,
    linkId: selection.linkId,
    supportId: selection.supportId,
    isolatedIndex: selection.isolatedIndex,
    attachedSupportIds,
  }
}

/**
 * 右键菜单项（按当前选择动态生成，**不含**任何占位项）。
 *
 * 返回 `{action, labelKey, enabled}`：`labelKey` 是词条 key，调用方在渲染时
 * 取词（切语言后不会留旧词）；`enabled:false` 只用于"没有可删对象"的说明项。
 */
export function contextMenuFor(summary) {
  if (summary.kind === 'support') {
    return [{ action: SELECTION_ACTIONS.releaseSupports, labelKey: 'struct.viewport.menu.release', enabled: true }]
  }
  if (summary.kind === 'link') {
    return [{ action: SELECTION_ACTIONS.deleteLink, labelKey: 'struct.viewport.menu.delete-link', enabled: true }]
  }
  if (summary.kind === 'isolated-node') {
    return [{ action: SELECTION_ACTIONS.deleteIsolated, labelKey: 'struct.viewport.menu.delete-isolated', enabled: true }]
  }
  if (summary.kind === 'members') {
    const items = []
    if (summary.frameIds.length > 0) {
      items.push({ action: SELECTION_ACTIONS.deleteMembers, labelKey: 'struct.viewport.menu.delete-member', enabled: true })
    }
    if (summary.shellIds.length > 0) {
      items.push({ action: SELECTION_ACTIONS.deleteShells, labelKey: 'struct.viewport.menu.delete-shell', enabled: true })
    }
    // 选中构件时始终给「释放约束…」：用户按的是画布，但想删的可能是这根
    // 构件端点的支座；没有支座时点击给明确提示（不隐藏入口）。
    items.push({ action: SELECTION_ACTIONS.releaseSupports, labelKey: 'struct.viewport.menu.release', enabled: true })
    return items
  }
  if (summary.kind === 'nodes') {
    // 派生结点不是文档实体：删它只能通过删相邻构件/板。直接说清原因，
    // 不给一个点了只会报错的「删除节点」。
    return [{ action: SELECTION_ACTIONS.none, labelKey: 'struct.viewport.menu.derived-node', enabled: false }]
  }
  return [{ action: SELECTION_ACTIONS.none, labelKey: 'struct.viewport.menu.none', enabled: false }]
}

/**
 * Delete / Backspace 要执行的删除操作（有序；空数组 = 没有可删对象）。
 *
 * 与菜单分开：菜单要给"释放约束"这类额外入口，Delete 键只删**当前选中的
 * 对象本身**。删构件时若它还被支座/荷载引用，服务端会拒绝并给原文——这里
 * 不替用户顺手释放，避免一次按键造成多处不可预期的修改。
 */
export function deleteOperationsFor(summary) {
  if (summary.kind === 'support') {
    return [{ action: SELECTION_ACTIONS.releaseSupports, ids: [summary.supportId] }]
  }
  if (summary.kind === 'link') {
    return [{ action: SELECTION_ACTIONS.deleteLink, ids: [summary.linkId] }]
  }
  if (summary.kind === 'isolated-node') {
    return [{ action: SELECTION_ACTIONS.deleteIsolated, indexes: [summary.isolatedIndex] }]
  }
  if (summary.kind === 'members') {
    const operations = []
    if (summary.frameIds.length > 0) {
      operations.push({ action: SELECTION_ACTIONS.deleteMembers, ids: [...summary.frameIds] })
    }
    if (summary.shellIds.length > 0) {
      operations.push({ action: SELECTION_ACTIONS.deleteShells, ids: [...summary.shellIds] })
    }
    return operations
  }
  return []
}

/**
 * 板/墙角点（删除后的连通性检查用）。
 *
 * @returns {number[][]} 只含三个有限数的点；畸形角点被跳过。
 */
export function shellCornersOf(document, ids) {
  const wanted = new Set(positiveIds(ids))
  const corners = []
  for (const member of asArray(document?.members)) {
    const id = positiveId(member?.id)
    if (id === null || !wanted.has(id)) continue
    for (const corner of asArray(member?.corners)) {
      if (!Array.isArray(corner) || corner.length < 3) continue
      const point = [Number(corner[0]), Number(corner[1]), Number(corner[2])]
      if (!point.every((value) => Number.isFinite(value))) continue
      corners.push(point)
    }
  }
  return corners
}
