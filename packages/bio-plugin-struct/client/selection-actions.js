/**
 * 选择 → 右键菜单项 / 删除动作的**纯函数**。
 *
 * 为什么单独一个模块：菜单在 `viewport.js` 的挂载闭包里（DOM、相机、HTTP 都在
 * 那里），但"选中什么该给哪些项、Delete 键该走哪条删除器"是决策点，必须能在
 * `node --test` 里逐条钉住。这里只读文档数据，不碰 DOM、不发请求。
 *
 * ## 板/墙不是独立实体
 *
 * 本仓库的「面」就是 `DocumentMember` 的 `kind: 'surface'`（可带 `surface.behavior`），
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

import { jointIsReferenced, memberPointList } from './joints.js'

/**
 * 工作台 → 视口：请求删除一个**孤立节点**。
 *
 * 与 `bio:struct-link-delete` 同一约定：HTTP 写入口在视口插件，工作台树行只
 * 派发意图并读 `detail.handled`（没装视口时如实提示"删不了"，不假装成功）。
 *
 * 支座没有删除事件（ADR-0057）：支座是结点属性，删结点即删支座；清支座走
 * 结点属性对话框，不经过视口选择。
 */
export const ISOLATED_NODE_DELETE_EVENT = 'bio:struct-isolated-node-delete'

/** 菜单/删除动作的稳定 id（不翻译；文案由词条表决定）。 */
export const SELECTION_ACTIONS = Object.freeze({
  deleteMembers: 'delete-members',
  deleteShells: 'delete-shells',
  deleteLink: 'delete-link',
  deleteIsolated: 'delete-isolated',
  deleteAxes: 'delete-axes',
  none: 'none',
})

/**
 * 规范选择载荷（视口 store 是唯一写入口，这里只读它的四个字段）。
 *
 * 孤立结点不再单独一份状态：v7 的 joint 有持久 id，选中它就是 `nodeIds`
 * 里的一项；"是不是孤立"由读取方按文档引用判断（见 `summarizeSelection`）。
 *
 * @param {{
 *   selectionRef?: {kind?: unknown, id?: unknown} | null,
 *   selectedMembers?: readonly unknown[],
 *   selectedNodes?: readonly unknown[],
 *   selectedLink?: unknown,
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
    axisIds: positiveIds(store?.selectedAxisIds),
    linkId: positiveId(store?.selectedLink),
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

function asArray(value) {
  return Array.isArray(value) ? value : []
}

/** 文档里的构件按维度分成面 / 框架；文档读不到时全部按框架处理。 */
function shellKindSet(document) {
  const shells = new Set()
  for (const member of asArray(document?.members)) {
    const id = positiveId(member?.id)
    if (id === null) continue
    if (member?.kind === 'surface') shells.add(id)
  }
  return shells
}

/**
 * 选中集合归类。
 *
 * 结点选择里可能同时含派生结点（构件端点）与孤立结点：只有**没有被任何
 * 构件引用**的 joint 才能直接删除；派生结点不是文档实体，删除入口给原因。
 *
 * @returns {{
 *   kind: 'none'|'members'|'nodes'|'link',
 *   memberIds: number[], frameIds: number[], shellIds: number[],
 *   nodeIds: number[], isolatedNodeIds: number[],
 *   linkId: number|null,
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
  const nodeIds = selection.nodeIds
  const axisIds = Array.isArray(selection.axisIds) ? selection.axisIds : []
  const isolatedNodeIds = nodeIds.filter((id) => !jointIsReferenced(document, id))
  let kind = 'none'
  if (selection.linkId !== null) kind = 'link'
  else if (memberIds.length > 0) kind = 'members'
  else if (nodeIds.length > 0) kind = 'nodes'
  else if (axisIds.length > 0) kind = 'axes'
  return {
    kind,
    memberIds,
    frameIds,
    shellIds,
    nodeIds,
    isolatedNodeIds,
    axisIds,
    linkId: selection.linkId,
  }
}

/**
 * 右键菜单项（按当前选择动态生成，**不含**任何占位项）。
 *
 * 返回 `{action, labelKey, enabled}`：`labelKey` 是词条 key，调用方在渲染时
 * 取词（切语言后不会留旧词）；`enabled:false` 只用于"没有可删对象"的说明项。
 */
export function contextMenuFor(summary) {
  if (summary.kind === 'link') {
    return [{ action: SELECTION_ACTIONS.deleteLink, labelKey: 'struct.viewport.menu.delete-link', enabled: true }]
  }
  if (summary.kind === 'members') {
    const items = []
    if (summary.frameIds.length > 0) {
      items.push({ action: SELECTION_ACTIONS.deleteMembers, labelKey: 'struct.viewport.menu.delete-member', enabled: true })
    }
    if (summary.shellIds.length > 0) {
      items.push({ action: SELECTION_ACTIONS.deleteShells, labelKey: 'struct.viewport.menu.delete-surface', enabled: true })
    }
    if (summary.isolatedNodeIds.length > 0) {
      items.push({ action: SELECTION_ACTIONS.deleteIsolated, labelKey: 'struct.viewport.menu.delete-isolated', enabled: true })
    }
    return items
  }
  if (summary.kind === 'nodes') {
    // 孤立结点（无构件引用）可以按 joint id 删除；派生结点不是文档实体，
    // 删它只能通过删相邻构件/板。直接说清原因，不给一个点了只会报错的项。
    if (summary.isolatedNodeIds.length > 0) {
      return [{ action: SELECTION_ACTIONS.deleteIsolated, labelKey: 'struct.viewport.menu.delete-isolated', enabled: true }]
    }
    return [{ action: SELECTION_ACTIONS.none, labelKey: 'struct.viewport.menu.derived-node', enabled: false }]
  }
  if (summary.kind === 'axes' && summary.axisIds.length > 0) {
    return [{ action: SELECTION_ACTIONS.deleteAxes, labelKey: 'struct.viewport.menu.delete-axis', enabled: true }]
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
  if (summary.kind === 'link') {
    return [{ action: SELECTION_ACTIONS.deleteLink, ids: [summary.linkId] }]
  }
  if (summary.kind === 'members') {
    const operations = []
    if (summary.frameIds.length > 0) {
      operations.push({ action: SELECTION_ACTIONS.deleteMembers, ids: [...summary.frameIds] })
    }
    if (summary.shellIds.length > 0) {
      operations.push({ action: SELECTION_ACTIONS.deleteShells, ids: [...summary.shellIds] })
    }
    if (summary.isolatedNodeIds.length > 0) {
      operations.push({ action: SELECTION_ACTIONS.deleteIsolated, ids: [...summary.isolatedNodeIds] })
    }
    return operations
  }
  if (summary.kind === 'nodes' && summary.isolatedNodeIds.length > 0) {
    return [{ action: SELECTION_ACTIONS.deleteIsolated, ids: [...summary.isolatedNodeIds] }]
  }
  if (summary.kind === 'axes' && summary.axisIds.length > 0) {
    return [{ action: SELECTION_ACTIONS.deleteAxes, ids: [...summary.axisIds] }]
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
    // v7：面的角点 = `member.joints` 指向的 joint 坐标；杆件 / 体块没有"角点"。
    if (member?.kind !== 'surface') continue
    for (const point of memberPointList(document, member)) corners.push(point)
  }
  return corners
}
