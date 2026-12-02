/**
 * 状态栏「选中数量」常驻项（P339）：节点 / 框架 / 面 / 体块分别计数。
 *
 * ## 为什么单独一条、且放在 `leading` 区
 *
 * 用户要求它出现在**左下角锁定按钮旁**：锁定项是 `leading: true`、`order: 10`
 * （见 `model-lock.js`），这里用 `order: 11` 排在它右边。普通状态项（求解 /
 * 单位）在另一个容器里，互不挤占；状态文本（"求解 12 ms" / "已保存"）也不会
 * 因为它被顶掉——它只占自己的按钮。
 *
 * ## 计数口径
 *
 * - **节点**：视口广播的 `selectionSet.nodes`，只算正整数 id；
 * - **框架 / 面 / 体块**：`selectionSet.members` 按文档 `members[].kind` 分类
 *   （`frame` / `surface` / `solid`）。文档里找不到的 id 不猜种类、不计数——
 *   它可能是切换工作区前的旧选择，猜一个类只会让数字对不上。
 *
 * 隐藏对象的选中会被视口插件在隐藏时立即清掉（P339），因此这里不需要再
 * 过滤一次；如果将来有别的写入路径留下隐藏 id，计数应与"可操作选择"一致，
 * 仍以 store 的 `selectionSet` 为准。
 *
 * 纯函数 `selectionCounts()` 单独导出，Node 测试不碰 DOM / 外壳。
 */

import { t } from './i18n.js'
import { isFrameKind, isSurfaceKind } from './labels.js'

/** 稳定 id：验收脚本/选择器按它定位，不能随文案变。 */
export const SELECTION_STATUS_ITEM_ID = 'struct-workbench.selection'

/**
 * 选择集合 → 四类计数。
 *
 * @param {{members?: unknown, nodes?: unknown}|null|undefined} selectionSet
 * @param {unknown} document 当前文档（读 `members[].kind`）
 * @returns {{nodes: number, frames: number, surfaces: number, solids: number}}
 */
export function selectionCounts(selectionSet, document) {
  const counts = { nodes: 0, frames: 0, surfaces: 0, solids: 0 }
  // 集合语义：同一个 id 出现两次仍只算一个对象（跨包广播可能来自旧版本，
  // 这里不假设调用方已经去重）。
  const seenNodes = new Set()
  const nodes = Array.isArray(selectionSet?.nodes) ? selectionSet.nodes : []
  for (const id of nodes) {
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) continue
    if (seenNodes.has(id)) continue
    seenNodes.add(id)
    counts.nodes += 1
  }
  const members = Array.isArray(document?.members) ? document.members : []
  const kindById = new Map()
  for (const member of members) {
    if (member === null || typeof member !== 'object') continue
    if (typeof member.id !== 'number' || !Number.isInteger(member.id) || member.id <= 0) continue
    if (typeof member.kind === 'string') kindById.set(member.id, member.kind)
  }
  const selected = Array.isArray(selectionSet?.members) ? selectionSet.members : []
  const seenMembers = new Set()
  for (const id of selected) {
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) continue
    if (seenMembers.has(id)) continue
    seenMembers.add(id)
    const kind = kindById.get(id)
    if (isSurfaceKind(kind)) counts.surfaces += 1
    else if (kind === 'solid') counts.solids += 1
    else if (isFrameKind(kind)) counts.frames += 1
  }
  return counts
}

/**
 * 造状态栏选中数量项。
 *
 * 文案是函数：切语言与每次 `update()` 都会重算；外壳的注册器会按 order 把它
 * 插在锁定项之后。`tone: 'muted'` 与单位项同口径——它是说明，不是警告。
 *
 * @param {{store: {state?: object}}} options
 * @returns {object} `bio-ui` 的 StatusItem
 */
export function createSelectionStatusItem({ store } = {}) {
  if (store === null || typeof store !== 'object') {
    throw new Error('createSelectionStatusItem 需要工作台 store（读 selectionSet / document）')
  }
  return {
    id: SELECTION_STATUS_ITEM_ID,
    commandId: SELECTION_STATUS_ITEM_ID,
    // 与模型锁同处左下角 leading 区；order 11 = 紧挨在锁定按钮（10）右侧。
    leading: true,
    text: () =>
      t('workbench.selection.status', selectionCounts(store.state?.selectionSet, store.state?.document)),
    title: () => t('workbench.selection.status-title'),
    tone: () => 'muted',
    order: 11,
  }
}
