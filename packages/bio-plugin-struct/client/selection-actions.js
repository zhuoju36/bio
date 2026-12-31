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

import { memberPointList, referencedJointIdsOf } from './joints.js'

/**
 * 工作台 → 视口：请求删除一个**孤立节点**。
 *
 * 与 `bio:struct-link-delete` 同一约定：HTTP 写入口在视口插件，工作台树行只
 * 派发意图并读 `detail.handled`（没装视口时如实提示"删不了"，不假装成功）。
 *
 * 支座没有删除事件（ADR-0057）：支座是结点属性，删结点即删支座；清支座走
 * 结点属性对话框，不经过视口选择。
 */
export const ISOLATED_JOINT_DELETE_EVENT = 'bio:struct-isolated-joint-delete'

/** 菜单/删除动作的稳定 id（不翻译；文案由词条表决定）。 */
export const SELECTION_ACTIONS = Object.freeze({
  deleteMembers: 'delete-members',
  deleteShells: 'delete-shells',
  deleteLink: 'delete-link',
  deleteIsolated: 'delete-isolated',
  deleteAxes: 'delete-axes',
  selectMemberEndpoints: 'select-member-endpoints',
  invertSelection: 'invert-selection',
  isolateSelection: 'isolate-selection',
  hideSelected: 'hide-selected',
  showAll: 'show-all',
  none: 'none',
})

/**
 * 规范选择载荷（视口 store 是唯一写入口，这里只读它的四个字段）。
 *
 * 孤立节点不再单独一份状态：v7 的 joint 有持久 id，选中它就是 `nodeIds`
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
 * 选中构件的端部节点（joint id；按文档顺序去重）。
 *
 * 构件的 `joints` 就是它的拓扑端点；面 / 体块的角点也一并算入。Link 是连接，
 * 不走"构件端点"入口；隐藏节点、已选节点由调用方过滤。
 */
function memberEndpointIds(document, memberIds) {
  const wanted = new Set(memberIds)
  const ids = []
  const seen = new Set()
  for (const member of asArray(document?.members)) {
    const id = positiveId(member?.id)
    if (id === null || !wanted.has(id) || member?.kind === 'link') continue
    for (const raw of asArray(member?.joints)) {
      const jointId = positiveId(raw)
      if (jointId === null || seen.has(jointId)) continue
      seen.add(jointId)
      ids.push(jointId)
    }
  }
  return ids
}

/**
 * 选中集合归类。
 *
 * 结点选择里可能同时含派生结点（构件端点）与孤立节点：只有**没有被任何
 * 构件引用**的 joint 才能直接删除；派生结点不是文档实体，删除入口给原因。
 *
 * @returns {{
 *   kind: 'none'|'members'|'nodes'|'link',
 *   memberIds: number[], frameIds: number[], shellIds: number[],
 *   nodeIds: number[], isolatedJointIds: number[],
 *   linkId: number|null,
 * }}
 */
export function summarizeSelection(selection, document, options = {}) {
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
  // 一次扫完构件引用集合：逐 id 调 `jointIsReferenced` 会为每个节点重扫全部
  // 构件（批量删除几千个孤立节点时是 O(节点 × 构件)）。
  let isolatedJointIds = []
  if (nodeIds.length > 0) {
    const referenced = referencedJointIdsOf(document)
    isolatedJointIds = nodeIds.filter((id) => !referenced.has(id))
  }
  const showNodes = options?.showNodes !== false
  const hiddenNodeIds =
    options?.hiddenNodes instanceof Set
      ? positiveIds([...options.hiddenNodes])
      : positiveIds(options?.hiddenNodes)
  const hiddenNodeSet = new Set(hiddenNodeIds)
  const selectedNodeSet = new Set(nodeIds)
  const pendingEndpointIds = showNodes
    ? memberEndpointIds(document, memberIds).filter(
        (id) => !selectedNodeSet.has(id) && !hiddenNodeSet.has(id),
      )
    : []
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
    pendingEndpointIds,
    isolatedJointIds,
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
    const items = [
      {
        action: SELECTION_ACTIONS.selectMemberEndpoints,
        labelKey: 'struct.viewport.menu.select-endpoints',
        // 选中构件就允许点；端点都已入选择集时，动作给一条“都已在选择集中”
        // 的回执，而不是把菜单项变灰（用户会以为功能不可用）。
        enabled: true,
      },
    ]
    if (summary.frameIds.length > 0) {
      items.push({ action: SELECTION_ACTIONS.deleteMembers, labelKey: 'struct.viewport.menu.delete-member', enabled: true })
    }
    if (summary.shellIds.length > 0) {
      items.push({ action: SELECTION_ACTIONS.deleteShells, labelKey: 'struct.viewport.menu.delete-surface', enabled: true })
    }
    if (summary.isolatedJointIds.length > 0) {
      items.push({ action: SELECTION_ACTIONS.deleteIsolated, labelKey: 'struct.viewport.menu.delete-isolated', enabled: true })
    }
    return items
  }
  if (summary.kind === 'nodes') {
    // 孤立节点（无构件引用）可以按 joint id 删除；派生结点不是文档实体，
    // 删它只能通过删相邻构件/板。直接说清原因，不给一个点了只会报错的项。
    if (summary.isolatedJointIds.length > 0) {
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
 * 右键菜单里的视图动作：反选、隐藏选中、显示全部。
 *
 * 这三项与当前选中对象无关，但和选中对象一样都从画布右键进入；具体能否
 * 执行由动作自身给出可读回执（没选中 / 没有可反选对象 / 没有隐藏对象）。
 * 因此这里始终给出可用项，不把"现在能不能点"藏成菜单项消失。
 */
export function viewMenuFor() {
  return [
    {
      action: SELECTION_ACTIONS.invertSelection,
      labelKey: 'struct.view.invert',
      enabled: true,
    },
    {
      action: SELECTION_ACTIONS.isolateSelection,
      labelKey: 'struct.view.isolate',
      enabled: true,
    },
    {
      action: SELECTION_ACTIONS.hideSelected,
      labelKey: 'struct.view.hideSelected',
      enabled: true,
    },
    {
      action: SELECTION_ACTIONS.showAll,
      labelKey: 'struct.view.showAll',
      enabled: true,
    },
  ]
}

/**
 * 隔离选中：保留选中构件 / 连接，其余构件全部进入隐藏集合。
 *
 * 与反选不同，隔离会显式保留连接的选择：用户右键一条连接时也能"只看这根"。
 * 返回完整的新隐藏集合；`kept` 是保留下来的选中对象数，用于回执与"没有选中"
 * 的判断。结点单独走 {@link isolateVisibleNodes}，轴线由调用方按同一口径处理。
 */
export function isolateVisibleMembers(document, selected, selectedLink) {
  const selectedSet = new Set(positiveIds(selected))
  const link = positiveId(selectedLink)
  const hidden = []
  let kept = 0
  for (const member of asArray(document?.members)) {
    const id = positiveId(member?.id)
    if (id === null) continue
    const selectedNow =
      member?.kind === 'link' ? link === id : selectedSet.has(id)
    if (selectedNow) kept += 1
    else hidden.push(id)
  }
  return { hidden, kept }
}

/**
 * 隔离选中时的结点隐藏集合：保留选中的 joint，其余全部隐藏。
 *
 * 与构件隔离同一语义：选中哪个就只看哪个；没有选择结点时所有结点都隐藏，
 * 此时仍由构件线 / 选中高亮提供反馈。返回完整隐藏集合与保留下来的结点数。
 */
export function isolateVisibleNodes(document, selectedNodes) {
  const selectedSet = new Set(positiveIds(selectedNodes))
  const hidden = []
  let kept = 0
  for (const joint of asArray(document?.joints)) {
    const id = positiveId(joint?.id)
    if (id === null) continue
    if (selectedSet.has(id)) kept += 1
    else hidden.push(id)
  }
  return { hidden, kept }
}

/**
 * 反选当前可见构件的选择集合。
 *
 * - 宇宙：文档里**可见的构件**（排除连接；由 `hidden` 排除显式隐藏 / 整类隐藏）；
 * - 结果：宇宙中不在当前选中集合里的构件，保持文档顺序；
 * - 没有可见构件时 `visibleCount = 0`，调用方给"不可反选"的原因。
 *
 * 只反选构件，不反选结点 / 连接 / 轴线：这三类有各自的选中通道，右键视图动作
 * 的隐藏 / 显示也只作用于构件（与 H / Shift+H 同一口径）。
 */
export function invertVisibleMembers(document, selected, hidden) {
  const selectedSet = new Set(positiveIds(selected))
  const hiddenSet = hidden instanceof Set ? hidden : new Set(positiveIds(hidden))
  const next = []
  let visibleCount = 0
  for (const member of asArray(document?.members)) {
    if (member?.kind === 'link') continue
    const id = positiveId(member?.id)
    if (id === null || hiddenSet.has(id)) continue
    visibleCount += 1
    if (!selectedSet.has(id)) next.push(id)
  }
  return { next, visibleCount }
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
    if (summary.isolatedJointIds.length > 0) {
      operations.push({ action: SELECTION_ACTIONS.deleteIsolated, ids: [...summary.isolatedJointIds] })
    }
    return operations
  }
  if (summary.kind === 'nodes' && summary.isolatedJointIds.length > 0) {
    return [{ action: SELECTION_ACTIONS.deleteIsolated, ids: [...summary.isolatedJointIds] }]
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
