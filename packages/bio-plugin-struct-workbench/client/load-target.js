/**
 * 荷载目标解析：把 store 的**选中对象**映射成文档层能表达的施加目标。
 *
 * 三个组的五条施加入口（节点 / 框架 / 温度 / 应变 / 面荷载）都要回答同一个问题：
 * "用户现在选中的东西，能作为这类荷载的目标吗？" 答案不能靠功能区各自猜：
 *
 *  - `NodalLoad` 只锚在**构件端点**（`member + end: 'i' | 'j'`），不是任意结点；
 *    文档层的约定是同一物理结点只应有一条声明（校验器 `nodal-load-conflict`
 *    兜底），所以从节点选择映射到端点时要按 **member id 最小** 规范化。
 *  - `LineLoad` / `SurfaceLoad` 的 `member` 是一根框架 / 一个面；选中节点时
 *    可以落到"该结点所属的可施加构件"，但不能把面当成框架写进文档。
 *  - 孤立节点 `isolatedNodes` 不进分析 IR，**没有**任何可施加的荷载入口：
 *    这里如实报"不支持"，不给假入口。
 *
 * 本模块只做**纯解析**（文档 + 选中 → 目标 + 可读说明），不碰 DOM、不写文档。
 * 对话框（`load-editor-dialog.js`）与命令注册共用同一份规则，避免两处对
 * "选中面时点框架荷载"给出不同答案。
 *
 * 所有函数对畸形输入（缺字段、null、NaN、未知 kind）**不抛异常**：
 * 选中可能来自旧版视口广播，读不到就返回 `undefined` / 空目标。
 */

import { t } from './i18n.js'

import { isFrameKind, isSurfaceKind, memberKindLabel } from './labels.js'
import { deriveNodes, findNode, memberAnchorPoints, nodeKey, readPoint } from './nodes.js'

/** 合法的荷载类型（与文档层 `Load['kind']` 一致）。 */
export const LOAD_TYPE_VALUES = /** @type {const} */ (
  ['nodal', 'line', 'temperature', 'strain', 'surface', 'face-pressure', 'displacement']
)

const LOAD_TYPE_SET = new Set(LOAD_TYPE_VALUES)

/**
 * 对话框层的「跨内集中力」（P6.6）：不是文档 `Load['kind']`，而是
 * "打断构件 + 结点荷载"这一条组合命令的入口。刻意不放进
 * {@link LOAD_TYPE_VALUES}：那个集合是"文档 Load kind 闭集"，派生层按它分派；
 * 把界面施加方式混进去会让"保存一条 kind=span-point 的荷载"在类型上显得合法。
 */
export const SPAN_POINT_TYPE = 'span-point'

/** 未知类型返回 `undefined`（调用方退化为默认线荷载，不静默接受拼错的值）。 */
export function normalizeLoadType(value) {
  return LOAD_TYPE_SET.has(value) ? value : undefined
}

/**
 * 荷载类型的显示名（i18n key）。
 *
 * 用户可见名称统一为「节点荷载 / 框架荷载 / 面荷载 / 强制节点位移」：
 * `line` 在文档层仍是 `LineLoad`，但界面不再叫"线荷载"（术语与几何维度一致，
 * 见 ADR-0028）。
 */
export const LOAD_TYPE_LABELS = {
  nodal: 'workbench.load.type.nodal',
  line: 'workbench.load.type.frame',
  temperature: 'workbench.load.type.temperature',
  strain: 'workbench.load.type.strain',
  surface: 'workbench.load.type.surface',
  'face-pressure': 'workbench.load.type.face-pressure',
  displacement: 'workbench.load.type.displacement',
  [SPAN_POINT_TYPE]: 'workbench.load.type.span-point',
}

/** 类型显示名；未知类型原样返回（不显示 `undefined`）。 */
export function loadTypeLabel(type) {
  const key = LOAD_TYPE_LABELS[type]
  return key === undefined ? String(type) : t(key)
}

/** 该类型荷载在功能区里的命令标题（与 `LOAD_TYPE_LABELS` 分开：命令文案可独立调整）。 */
export const LOAD_APPLY_TITLES = {
  nodal: 'workbench.load.apply.nodal',
  line: 'workbench.load.apply.frame',
  temperature: 'workbench.load.apply.temperature',
  strain: 'workbench.load.apply.strain',
  surface: 'workbench.load.apply.surface',
  'face-pressure': 'workbench.load.apply.face-pressure',
  displacement: 'workbench.load.apply.displacement',
  [SPAN_POINT_TYPE]: 'workbench.load.apply.span-point',
}

/** 命令标题；未知类型退回通用「施加荷载」。 */
export function loadApplyTitle(type) {
  const key = LOAD_APPLY_TITLES[type]
  return key === undefined ? t('workbench.load.apply') : t(key)
}

/**
 * 构件种类是否适合该荷载类型。
 *
 *  - 面荷载：面（含 `behavior: 'none'` 的只导荷面）；
 *  - 框架荷载 / 温度荷载 / 应变荷载 / 强制节点位移：框架
 *    （温度梯度与初应变都沿杆系单元定义；强制位移只碰 frame 端点的全局
 *    平动 / 转动自由度，壳的角点自由度语义不同）；
 *  - 节点荷载：框架与面（锚在构件端点；面取 `points[0]` / `points[last]`）。
 * 体块（P5.1 起派生 hex8 / tet4）的节点荷载入口暂不开放：本次 UI 只做体块的
 * 查看与结果，创建 / 编辑与荷载入口归 P5.1b / P6。载入的文档里已有的体块
 * 节点荷载仍会求解（派生层支持平动分量），这里只是不提供新的施加入口。
 */
export function memberAcceptsLoad(kind, type) {
  if (type === 'surface') return isSurfaceKind(kind)
  // P5.2：实体面压力只作用于体块（solid）。它按**面编号**定方向，与壳的
  // 方向投影是两套语义，所以不能落到框架 / 面上。
  if (type === 'face-pressure') return kind === 'solid'
  // P5.2：温度荷载也接受体块（**均匀升温**，`setSolidTemperature`）；梯度对
  // 实体没有定义，对话框按目标类型隐藏梯度行。
  if (type === 'temperature') return isFrameKind(kind) || kind === 'solid'
  if (type === 'line' || type === 'strain' || type === 'displacement') {
    return isFrameKind(kind)
  }
  return isFrameKind(kind) || isSurfaceKind(kind)
}

/** 该类型可选的构件（文档顺序）。 */
export function compatibleMembers(document, type) {
  const members = Array.isArray(document?.members) ? document.members : []
  return members.filter((member) => memberAcceptsLoad(member?.kind, type))
}

/**
 * 构件端点坐标（`i` = 第一个锚点，`j` = 最后一个锚点）；读不到返回 undefined。
 *
 * 走 `memberAnchorPoints`（与派生层同一规则）：体块的 `points` 可以省略，锚点
 * 回退到 `vertices[0]` / `vertices[last]`。直接读 `member.points` 会让缺
 * `points` 的体块在这里静默变成"没有端点"。
 */
export function endpointPointOf(member, end) {
  const anchors = memberAnchorPoints(member)
  if (anchors === undefined || anchors.length === 0) return undefined
  return readPoint(end === 'j' ? anchors[anchors.length - 1] : anchors[0])
}

/**
 * 某个物理结点上的**全部** `(member, end)` 锚点，按 member id 升序。
 *
 * 排序规则就是文档层的规范化规则（`NodalLoad` 注释：UI / 工具在结点施荷时
 * 应选 `member id` 最小的那个端点）。同 id 不会出现两次（构件 id 唯一）；
 * 零长度构件的 i/j 坐标相同，两个锚点会同时出现，按 i 在前。
 */
export function endpointAnchorsAt(document, point) {
  const wanted = readPoint(point)
  if (wanted === undefined) return []
  let key
  try {
    key = nodeKey(wanted)
  } catch {
    return []
  }
  const members = Array.isArray(document?.members) ? document.members : []
  const anchors = []
  for (const member of members) {
    const id = member?.id
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) continue
    for (const end of /** @type {const} */ (['i', 'j'])) {
      const endpoint = endpointPointOf(member, end)
      if (endpoint === undefined) continue
      if (nodeKey(endpoint) !== key) continue
      anchors.push({ member, end })
    }
  }
  anchors.sort((left, right) => {
    if (left.member.id !== right.member.id) return left.member.id - right.member.id
    return left.end === right.end ? 0 : left.end === 'i' ? -1 : 1
  })
  return anchors
}

/**
 * 派生结点 → 节点荷载 / 强制节点位移的规范化锚点。
 *
 * `type` 只用于筛选"该类型可施加的构件"：结点荷载接受框架与面，
 * 强制节点位移只接受框架（与 `memberAcceptsLoad` 同一份判定）。
 *
 * @param {object | null | undefined} document
 * @param {number} nodeId
 * @param {'nodal' | 'displacement'} [type]
 * @returns {{
 *   ok: true,
 *   node: object,
 *   anchors: Array<{ member: object, end: 'i' | 'j' }>,
 *   memberId: number,
 *   end: 'i' | 'j',
 * } | {
 *   ok: false,
 *   reason: 'node-missing' | 'not-an-endpoint' | 'not-loadable' | 'link-only',
 *   node: object | undefined,
 *   nodeId: number,
 *   memberIds: number[],
 *   linkIds: number[],
 * }}
 */
export function resolveNodeAnchor(document, nodeId, type = 'nodal') {
  const wanted = Number(nodeId)
  if (!Number.isInteger(wanted) || wanted < 0) {
    return { ok: false, reason: 'node-missing', node: undefined, nodeId: wanted, memberIds: [], linkIds: [] }
  }
  const node = findNode(deriveNodes(document).nodes, wanted)
  if (node === undefined) {
    return { ok: false, reason: 'node-missing', node: undefined, nodeId: wanted, memberIds: [], linkIds: [] }
  }
  const allAnchors = endpointAnchorsAt(document, node.point)
  const anchors = allAnchors.filter((anchor) => memberAcceptsLoad(anchor.member.kind, type))
  const memberIds = Array.isArray(node.memberIds) ? node.memberIds : []
  const linkIds = Array.isArray(node.linkIds) ? node.linkIds : []
  if (anchors.length > 0) {
    const first = anchors[0]
    return { ok: true, node, anchors, memberId: first.member.id, end: first.end }
  }
  if (allAnchors.length > 0) {
    return { ok: false, reason: 'not-loadable', node, nodeId: wanted, memberIds, linkIds }
  }
  if (memberIds.length > 0) {
    // 结点由构件控制点派生，但不是首/末端点（多段构件的中间点、或面的
    // corners[1] / corners[3]）。文档层 NodalLoad 没有更强的锚点表达。
    return { ok: false, reason: 'not-an-endpoint', node, nodeId: wanted, memberIds, linkIds }
  }
  return { ok: false, reason: 'link-only', node, nodeId: wanted, memberIds, linkIds }
}

/** 构件 id 列表 → 可读文本（`#1、#3`），畸形项跳过。 */
function memberIdsText(memberIds) {
  const ids = (Array.isArray(memberIds) ? memberIds : []).filter(
    (id) => typeof id === 'number' && Number.isInteger(id) && id > 0,
  )
  return ids.length === 0 ? '' : ids.map((id) => `#${String(id)}`).join('、')
}

/** 选中对象 → `{ kind, id }`；畸形选中返回 `undefined`（当作"没有选中"）。 */
export function readSelection(selection) {
  if (selection === null || typeof selection !== 'object') return undefined
  const kind = typeof selection.kind === 'string' ? selection.kind : undefined
  if (kind === undefined) return undefined
  const id = Number(selection.id)
  if (!Number.isInteger(id) || id < 0) return undefined
  return { kind, id }
}

/**
 * 选中对象 → 施加目标（+ 可读说明）。
 *
 * @param {object | null | undefined} document
 * @param {{ kind?: string, id?: number } | null | undefined} selection
 * @param {'nodal' | 'line' | 'temperature' | 'strain' | 'surface' | 'displacement'} type
 * @returns {{
 *   memberId: number | '',
 *   end: 'i' | 'j',
 *   note: string,
 *   problem: string,
 * }}
 */
export function resolveLoadTarget(document, selection, type) {
  const compatible = compatibleMembers(document, type)
  const fallbackId = compatible[0]?.id ?? ''
  const target = { memberId: fallbackId, end: /** @type {'i' | 'j'} */ ('i'), note: '', problem: '' }
  const members = Array.isArray(document?.members) ? document.members : []
  const read = readSelection(selection)
  if (read === undefined) return target

  if (read.kind === 'isolated-node') {
    // 孤立节点不进分析 IR：不预填任何构件，避免"看起来施加成功"。
    target.memberId = ''
    target.problem = t('workbench.loads.target.isolated', { index: String(read.id + 1) })
    return target
  }

  if (read.kind === 'member') {
    const member = members.find((candidate) => candidate?.id === read.id)
    if (member === undefined) {
      target.problem = t('workbench.loads.target.member-missing', { id: String(read.id) })
      return target
    }
    if (!memberAcceptsLoad(member.kind, type)) {
      target.note = t('workbench.loads.target.incompatible', {
        kind: memberKindLabel(member),
        id: String(read.id),
        type: loadTypeLabel(type),
      })
      return target
    }
    target.memberId = read.id
    return target
  }

  if (read.kind === 'node') {
    // 结点荷载与强制节点位移都锚在构件端点：同一套规范化（member id 最小、
    // i 优先）与同一套"孤立节点不能施加"的说明。
    if (type === 'nodal' || type === 'displacement') {
      const anchor = resolveNodeAnchor(document, read.id, type)
      if (!anchor.ok) {
        target.memberId = ''
        target.problem = nodeProblemText(anchor)
        return target
      }
      target.memberId = anchor.memberId
      target.end = anchor.end
      if (anchor.anchors.length > 1) {
        target.note = t('workbench.loads.target.node-normalized', {
          node: String(read.id),
          count: String(anchor.anchors.length),
          member: String(anchor.memberId),
          end: t(endLabelKey(anchor.end)),
        })
      }
      return target
    }
    // 框架 / 面荷载：结点所属的可施加构件（member id 最小）作为目标。
    const resolved = resolveNodeMember(document, read.id, type)
    if (resolved === undefined) {
      target.memberId = ''
      const node = findNode(deriveNodes(document).nodes, read.id)
      if (node === undefined) {
        target.problem = t('workbench.loads.target.node-missing', { node: String(read.id) })
      } else if (!Array.isArray(node.memberIds) || node.memberIds.length === 0) {
        target.problem = t('workbench.loads.target.node-link-only', {
          node: String(read.id),
          links: memberIdsText(node.linkIds),
        })
      } else {
        target.problem = t('workbench.loads.target.node-not-applicable', {
          node: String(read.id),
          members: memberIdsText(node.memberIds),
          type: loadTypeLabel(type),
        })
      }
      return target
    }
    target.memberId = resolved.memberId
    target.note = t('workbench.loads.target.node-member', {
      node: String(read.id),
      member: String(resolved.memberId),
      type: loadTypeLabel(type),
    })
    return target
  }

  if (read.kind === 'support') {
    const supports = Array.isArray(document?.supports) ? document.supports : []
    const support = supports.find((candidate) => candidate?.id === read.id)
    const supportTarget = support?.target
    const memberId = Number(supportTarget?.member)
    const member = members.find((candidate) => candidate?.id === memberId)
    if (member === undefined) {
      target.problem = t('workbench.loads.target.support-missing', { id: String(read.id) })
      return target
    }
    if (!memberAcceptsLoad(member.kind, type)) {
      target.note = t('workbench.loads.target.incompatible', {
        kind: memberKindLabel(member),
        id: String(memberId),
        type: loadTypeLabel(type),
      })
      return target
    }
    target.memberId = memberId
    if (type === 'nodal' || type === 'displacement') {
      target.end = supportTarget?.end === 'j' ? 'j' : 'i'
    }
    return target
  }

  if (read.kind === 'link') {
    target.memberId = ''
    target.problem = t('workbench.loads.target.link', { id: String(read.id) })
    return target
  }

  // 截面 / 材料 / 荷载行等：不是几何对象，但也不必清空目标——预选第一根
  // 可施加构件并说清"选中对象不是构件"，用户按提示确认即可。
  target.note = t('workbench.loads.target.not-member')
  return target
}

/** 结点所属的、该类型可施加的构件（member id 最小）；找不到返回 undefined。 */
export function resolveNodeMember(document, nodeId, type) {
  const wanted = Number(nodeId)
  if (!Number.isInteger(wanted) || wanted < 0) return undefined
  const node = findNode(deriveNodes(document).nodes, wanted)
  if (node === undefined) return undefined
  const memberIds = (Array.isArray(node.memberIds) ? node.memberIds : [])
    .filter((id) => typeof id === 'number' && Number.isInteger(id) && id > 0)
    .sort((left, right) => left - right)
  const members = Array.isArray(document?.members) ? document.members : []
  for (const id of memberIds) {
    const member = members.find((candidate) => candidate?.id === id)
    if (member !== undefined && memberAcceptsLoad(member.kind, type)) {
      return { memberId: id, member, node }
    }
  }
  return undefined
}

/** 结点无法作为荷载目标时的可操作说明（按原因分支，不堆一句通用错误）。 */
function nodeProblemText(problem) {
  if (problem.reason === 'node-missing') {
    return t('workbench.loads.target.node-missing', { node: String(problem.nodeId ?? '?') })
  }
  if (problem.reason === 'not-loadable') {
    return t('workbench.loads.target.node-solid', {
      node: String(problem.nodeId ?? '?'),
      members: memberIdsText(problem.memberIds),
    })
  }
  if (problem.reason === 'not-an-endpoint') {
    return t('workbench.loads.target.node-not-endpoint', {
      node: String(problem.nodeId ?? '?'),
      members: memberIdsText(problem.memberIds),
    })
  }
  return t('workbench.loads.target.node-link-only', {
    node: String(problem.nodeId ?? '?'),
    links: memberIdsText(problem.linkIds),
  })
}

/** `i` / `j` 的 i18n key（`end` 非法时按 `i`，不显示 undefined）。 */
export function endLabelKey(end) {
  return end === 'j' ? 'workbench.loads.end-j' : 'workbench.loads.end-i'
}

/* ─────────────── P6.5：目标来自"当前选择"（快照） ─────────────── */

/** 选择快照里可成为荷载目标的构件种类 → 计数键。 */
const SELECTION_KIND_KEYS = {
  frame: 'frames',
  surface: 'surfaces',
  solid: 'solids',
}

/**
 * 选中对象的只读计数（摘要用）：`{ frames, surfaces, solids, nodes, unknown }`。
 *
 * `unknown` 统计"选中了但文档里找不到"的构件 id——把它吞掉会让"已选 3"
 * 与"本次施加 2"对不上，用户无法判断丢的是哪一个。
 */
export function countSelection(document, selectionSet) {
  const counts = { frames: 0, surfaces: 0, solids: 0, nodes: 0, unknown: 0 }
  const members = Array.isArray(document?.members) ? document.members : []
  const memberIds = Array.isArray(selectionSet?.members) ? selectionSet.members : []
  for (const id of memberIds) {
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) continue
    const member = members.find((candidate) => candidate?.id === id)
    const key = SELECTION_KIND_KEYS[member?.kind]
    if (key === undefined) {
      counts.unknown += 1
      continue
    }
    counts[key] += 1
  }
  const nodeIds = Array.isArray(selectionSet?.nodes) ? selectionSet.nodes : []
  for (const id of nodeIds) {
    if (typeof id === 'number' && Number.isInteger(id) && id >= 0) counts.nodes += 1
  }
  return counts
}

/**
 * 选择快照 → `apply` 请求的 `targets`（P6.5 §1）。
 *
 * | 选择 | 解析 |
 * |---|---|
 * | 框架 | 线 / 温度 / 应变 / 强制位移 / 结点荷载（端部由对话框的「位置」决定） |
 * | 面 | 面荷载 / 面温度 / 面压力（体块也接受均匀温度） |
 * | 节点 joint | 结点荷载 / 强制位移：按坐标簇送坐标，服务端解析**规范锚点** |
 * | 体块 | 均匀温度 / 面压力 |
 *
 * 不兼容的对象**跳过并计数**（`skipped`），孤立节点在选择阶段就识别出来
 * （`isolated`），由对话框给一句可操作的拒绝理由，而不是假装"施加成功"。
 *
 * 返回值对畸形输入不抛异常：选择可能来自旧版视口广播，读不到就当没选。
 *
 * @param {object | null | undefined} document
 * @param {{members?: readonly number[], nodes?: readonly number[]} | null | undefined} selectionSet
 * @param {string} type 文档荷载类型（`nodal` / `line` / …）或 {@link SPAN_POINT_TYPE}
 * @returns {{
 *   targets: { memberIds: number[], surfaceIds: number[], joints: number[][] },
 *   counts: { frames: number, surfaces: number, solids: number, nodes: number, unknown: number },
 *   compatible: number,
 *   skipped: number,
 *   skippedReasons: string[],
 *   notes: string[],
 *   isolated: number,
 *   reason: string,
 * }}
 */
export function resolveSelectionTargets(document, selectionSet, type) {
  const counts = countSelection(document, selectionSet)
  const targets = { memberIds: [], surfaceIds: [], joints: [] }
  const skippedReasons = []
  const notes = []
  let compatible = 0
  let skipped = 0
  let isolated = 0
  const members = Array.isArray(document?.members) ? document.members : []
  const memberIds = Array.isArray(selectionSet?.members) ? selectionSet.members : []
  for (const id of memberIds) {
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) continue
    const member = members.find((candidate) => candidate?.id === id)
    if (member === undefined) {
      skipped += 1
      skippedReasons.push(t('workbench.loads.target.member-missing', { id: String(id) }))
      continue
    }
    // 跨内集中力只作用于框架（要沿杆长打断）；其它类型按种类兼容性判定。
    const accepts =
      type === SPAN_POINT_TYPE
        ? member.kind === 'frame'
        : memberAcceptsLoad(member.kind, type)
    if (!accepts) {
      skipped += 1
      skippedReasons.push(
        t('workbench.loads.target.incompatible', {
          kind: memberKindLabel(member),
          id: String(id),
          type: loadTypeLabel(type),
        }),
      )
      continue
    }
    if (member.kind === 'surface') targets.surfaceIds.push(id)
    else targets.memberIds.push(id)
    compatible += 1
  }
  // 节点只在"结点荷载 / 强制位移"下有意义：按坐标簇送坐标，服务端规范化。
  const nodeIds = Array.isArray(selectionSet?.nodes) ? selectionSet.nodes : []
  if (type === 'nodal' || type === 'displacement' || type === SPAN_POINT_TYPE) {
    for (const nodeId of nodeIds) {
      if (typeof nodeId !== 'number' || !Number.isInteger(nodeId) || nodeId < 0) continue
      if (type === SPAN_POINT_TYPE) {
        // 跨内集中力不接受"节点"目标：它描述的是构件跨内位置，不是既有节点。
        skipped += 1
        continue
      }
      const anchor = resolveNodeAnchor(document, nodeId, type)
      if (!anchor.ok) {
        skipped += 1
        if (anchor.reason === 'link-only') isolated += 1
        skippedReasons.push(nodeProblemText(anchor))
        continue
      }
      targets.joints.push([...anchor.node.point])
      compatible += 1
      if (anchor.anchors.length > 1) {
        notes.push(
          t('workbench.loads.target.node-normalized', {
            node: String(nodeId),
            count: String(anchor.anchors.length),
            member: String(anchor.memberId),
            end: t(endLabelKey(anchor.end)),
          }),
        )
      }
    }
  } else if (counts.nodes > 0) {
    // 节点选择对线 / 面 / 温度没有可用锚点：如实计入跳过。
    skipped += counts.nodes
    skippedReasons.push(
      t('workbench.loads.target.node-not-applicable', {
        node: '选中节点',
        members: '—',
        type: loadTypeLabel(type),
      }),
    )
  }

  const reason =
    compatible > 0
      ? ''
      : type === SPAN_POINT_TYPE
        ? t('workbench.loads.select.span-point-empty')
        : noCompatibleSelectionText(type)

  return {
    targets,
    counts,
    compatible,
    skipped,
    skippedReasons,
    notes,
    isolated,
    reason,
  }
}

/** "没有兼容对象"的可操作说明（按类型分支，和 old 单目标提示同一套文案）。 */
export function noCompatibleSelectionText(type) {
  if (type === SPAN_POINT_TYPE) return t('workbench.loads.select.span-point-empty')
  if (type === 'surface') return t('workbench.loads.select.surface-empty')
  if (type === 'line') return t('workbench.loads.select.line-empty')
  if (type === 'temperature') return t('workbench.loads.select.temperature-empty')
  if (type === 'strain') return t('workbench.loads.select.strain-empty')
  if (type === 'displacement') return t('workbench.loads.select.displacement-empty')
  if (type === 'face-pressure') return t('workbench.loads.select.face-pressure-empty')
  return t('workbench.loads.select.nodal-empty')
}
