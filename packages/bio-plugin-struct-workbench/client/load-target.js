/**
 * 荷载目标解析：把 store 的**选中对象**映射成文档层能表达的施加目标。
 *
 * 荷载页的各条施加入口（节点 / 框架 / 温度 / 应变 / 面荷载 / 面导荷载 /
 * 体块温度等）都要回答同一个问题：
 * "用户现在选中的东西，能作为这类荷载的目标吗？" 答案不能靠功能区各自猜：
 *
 *  - 节点荷载 / 强制节点位移**只锚 joint**（ADR-0057）：它们没有位置概念，
 *    目标就是 `{ joint, components }`，只接受 `targets.jointIds`。任何
 *    "构件 + 端部"的目标解析都已删除（那是 v6 没有结点实体时的妥协）。
 *  - `LineLoad` / `SurfaceLoad` 的 `member` 是一根框架 / 一个面；选中节点时
 *    可以落到"该结点所属的可施加构件"，但不能把面当成框架写进文档。
 *  - 没有构件引用的 joint（孤立结点）不进分析 IR，**没有**任何可施加的荷载
 *    入口：这里如实报"不支持"，不给假入口。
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
import {
  anchorByJointOf,
  endpointAnchorsAt,
  findDocumentNode,
  membersById,
} from './nodes.js'

// 端点锚点原语已下沉到 `nodes.js`（按文档缓存索引）；这里重新导出，现有 import 点
// （`properties.js` / `load-editor-dialog.js` / 测试）不用改。
export { endpointPointOf, endpointAnchorsAt } from './nodes.js'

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
 *  - 温度荷载：框架、面与体块——框架梯度沿截面高度、壳/板梯度沿板厚
 *    （内核 `setElementTemperature` 都接通），体块只支持均匀升温；
 *    **只导荷面**（`behavior: 'none'`）与**张拉膜**除外：前者不派生单元，
 *    后者在非线性路径下没有温度入口；三角壳的线性温度已经接通；
 *  - 框架荷载：框架；
 *  - 节点荷载 / 强制节点位移：**不是构件目标**（它们只锚 joint，见
 *    {@link resolveSelectionTargets}），本函数对它们恒返回 false；
 *  - 应变荷载：框架（标量 `eps0`）与壳 / 膜面（面内三分量 `eps`，内核
 *    `setElementInitialStrain2D`）。**纯弯板**（`behavior: 'plate'`，没有膜自由度）
 *    与**只导荷面**（`none`，不派生单元）除外：给了入口也只会派生 / 内核报错；
 * 体块（P5.1 起派生 hex8 / tet4）的节点荷载入口暂不开放：本次 UI 只做体块的
 * 查看与结果，创建 / 编辑与荷载入口归 P5.1b / P6。载入的文档里已有的体块
 * 节点荷载仍会求解（派生层支持平动分量），这里只是不提供新的施加入口。
 *
 * 第三个参数 `member` 是可选的：只传 `kind` 的旧调用点（以及"问某种 kind 收不收
 * 某类荷载"的测试）仍按种类判定；传了构件对象时，温度还要看**面的行为**
 * ——只有构件对象上有，单凭 kind 无法判断。
 *
 * @param {string | undefined} kind
 * @param {string} type
 * @param {{ corners?: readonly unknown[], joints?: readonly unknown[], surface?: { behavior?: string } } | undefined} [member]
 */
export function memberAcceptsLoad(kind, type, member) {
  // 面荷载只作用于面（`behavior: 'none'` 的只导荷面也收：它按周边导荷）。
  if (type === 'surface') return isSurfaceKind(kind)
  // P5.2：实体面压力只作用于体块（solid）。它按**面编号**定方向，与壳的
  // 方向投影是两套语义，所以不能落到框架 / 面上。
  if (type === 'face-pressure') return kind === 'solid'
  // 温度荷载接受框架、面与体块：内核 `setElementTemperature` 对 frame3d、线性
  // shell4 / plate / membrane 都有温度状态量（shell 的梯度沿板厚），体块走
  // `setSolidTemperature`（只有均匀升温）。
  if (type === 'temperature') {
    if (isFrameKind(kind) || kind === 'solid') return true
    if (!isSurfaceKind(kind)) return false
    // 只导荷面不派生单元：温度是单元级约束应变，没有承载它的单元，
    // 派生会报 temperature-member-not-derived。这里就不算作可用目标。
    if (member?.surface?.behavior === 'none') return false
    // 张拉膜（P4-B）：内核 tension_membrane4 的温度入口显式 NOT_IMPLEMENTED
    // （TL 下温度自由应变的客观性未实现），不给假入口。
    if (member?.surface?.behavior === 'tension-membrane') return false
    // 三角面（shell3 / plate3 / membrane3）的线性温度能力已经接通；不再按角点数
    // 提前拦截。真正不支持的纯板 / 纯膜分量（均匀 / 梯度）由派生层按单元类型判断。
    // 没有构件对象（旧调用点）时按种类接受：无法判断行为 / 角点数，
    // 交给派生层在拿到真实构件后显式拒绝。
    return true
  }
  // 应变荷载两种形态：框架收标量 eps0；壳 / 膜收面内三分量 eps。纯弯板没有
  // 膜自由度（内核 setElementInitialStrain2D 显式拒绝），只导荷面不派生单元，
  // 都不提供入口——UI 会置灰并说明，而不是让用户点了再看到派生失败。
  if (type === 'strain') {
    if (isFrameKind(kind)) return true
    if (!isSurfaceKind(kind)) return false
    const behavior = member?.surface?.behavior
    // 张拉膜的预张力是**面截面属性**（prestrainX / prestrainY），不是按工况
    // 施加的应变荷载；内核虽有 setElementInitialStrain2D，但适配层没有把
    // 应变荷载接到张拉膜（两者会互相覆盖）。不给假入口。
    return behavior !== 'plate' && behavior !== 'none' && behavior !== 'tension-membrane'
  }
  if (type === 'line') {
    return isFrameKind(kind)
  }
  // 节点荷载 / 强制节点位移只锚 joint：它们不是"构件上的荷载"，
  // 目标解析走 `jointIds` 分支（见 resolveSelectionTargets）。
  return false
}

/** 该类型可选的构件（文档顺序）。 */
export function compatibleMembers(document, type) {
  const members = Array.isArray(document?.members) ? document.members : []
  return members.filter((member) => memberAcceptsLoad(member?.kind, type, member))
}

/**
 * 选中 id 列表 → 构件列表，**保持输入顺序**，重复 id 保留重复项。
 *
 * 旧写法 `ids.map((id) => members.find(...))` 在"选中成百上千构件"时是
 * O(选中 × 构件)：10 万构件 × 1000 选中 = 1 亿次比较，对话框每次 refresh 都跑。
 * 走 `membersById` 的 Map 后是 O(选中)。
 *
 * 语义与 `Array.prototype.find` 逐位一致：同 id 取文档里**第一个**；缺失、
 * 非正整数、字符串 / NaN id 跳过（不抛异常）。
 *
 * @param {object | null | undefined} document
 * @param {readonly unknown[] | null | undefined} ids
 * @returns {object[]}
 */
export function membersOfSelection(document, ids) {
  const byId = membersById(document)
  const members = []
  for (const id of Array.isArray(ids) ? ids : []) {
    const member = byId.get(id)
    if (member !== undefined) members.push(member)
  }
  return members
}

/**
 * 结点能否作为节点荷载 / 强制节点位移的目标。
 *
 * ADR-0057：这两种荷载只锚 **joint id**，没有"构件 + 端部"的位置概念。可施加
 * 的判据与服务端一致：joint 存在、并且是某根构件的端点（孤立结点 / 纯内部
 * 连接点不进分析 IR 的端点约束，施加了也不会作用到结构上）。
 *
 * @param {object | null | undefined} document
 * @param {number} nodeId
 * @param {'nodal' | 'displacement'} [type] 强制位移只碰框架端点的自由度
 * @returns {{
 *   ok: true,
 *   node: object,
 *   nodeId: number,
 * } | {
 *   ok: false,
 *   reason: 'node-missing' | 'not-an-endpoint' | 'not-loadable' | 'link-only' | 'isolated',
 *   node: object | undefined,
 *   nodeId: number,
 *   memberIds: number[],
 *   linkIds: number[],
 * }}
 */
export function resolveNodeTarget(document, nodeId, type = 'nodal') {
  const wanted = Number(nodeId)
  if (!Number.isInteger(wanted) || wanted < 0) {
    return { ok: false, reason: 'node-missing', node: undefined, nodeId: wanted, memberIds: [], linkIds: [] }
  }
  const node = findDocumentNode(document, wanted)
  if (node === undefined) {
    return { ok: false, reason: 'node-missing', node: undefined, nodeId: wanted, memberIds: [], linkIds: [] }
  }
  // v7 按 joint **身份**找锚点：同一个坐标只属于一个 joint，不再做容差合并。
  const anchors = endpointAnchorsAt(document, node.id)
  const memberIds = Array.isArray(node.memberIds) ? node.memberIds : []
  const linkIds = Array.isArray(node.linkIds) ? node.linkIds : []
  if (anchors.length > 0) {
    // 强制位移只作用于 frame 端点的全局自由度；面角点 / 体块顶点的自由度语义不同。
    if (type === 'displacement' && !anchors.some((anchor) => isFrameKind(anchor.member.kind))) {
      return { ok: false, reason: 'not-loadable', node, nodeId: node.id, memberIds, linkIds }
    }
    return { ok: true, node, nodeId: node.id }
  }
  if (memberIds.length > 0) {
    // 结点由构件控制点派生，但不是首/末端点（多段构件的中间点、或面的
    // corners[1] / corners[3]）：服务端只接受构件端点上的 joint。
    return { ok: false, reason: 'not-an-endpoint', node, nodeId: node.id, memberIds, linkIds }
  }
  if (linkIds.length > 0) {
    return { ok: false, reason: 'link-only', node, nodeId: node.id, memberIds, linkIds }
  }
  return { ok: false, reason: 'isolated', node, nodeId: node.id, memberIds, linkIds }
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
 * - 节点荷载 / 强制位移：返回 `jointId`（结点目标），**没有位置字段**；
 *   选中构件时明确提示"节点荷载没有位置概念，只能施加到结点"。
 * - 其余荷载：返回 `memberId`（构件 / 面目标）。
 *
 * @param {object | null | undefined} document
 * @param {{ kind?: string, id?: number } | null | undefined} selection
 * @param {'nodal' | 'line' | 'temperature' | 'strain' | 'surface' | 'displacement'} type
 * @returns {{
 *   memberId: number | '',
 *   jointId: number | '',
 *   note: string,
 *   problem: string,
 * }}
 */
export function resolveLoadTarget(document, selection, type) {
  const nodeAnchored = type === 'nodal' || type === 'displacement'
  const compatible = compatibleMembers(document, type)
  const fallbackId = compatible[0]?.id ?? ''
  const target = {
    memberId: /** @type {number | ''} */ (fallbackId),
    jointId: /** @type {number | ''} */ (''),
    note: '',
    problem: '',
  }
  const read = readSelection(selection)
  if (read === undefined) return target

  if (read.kind === 'member') {
    // 节点荷载 / 强制位移没有位置概念：选中构件不构成目标。
    if (nodeAnchored) {
      target.memberId = ''
      target.problem = t('workbench.loads.target.position-removed', {
        type: loadTypeLabel(type),
      })
      return target
    }
    const member = membersById(document).get(read.id)
    if (member === undefined) {
      target.problem = t('workbench.loads.target.member-missing', { id: String(read.id) })
      return target
    }
    if (!memberAcceptsLoad(member.kind, type, member)) {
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
    // 节点荷载 / 强制位移：目标就是 joint id，选中结点即目标。
    if (nodeAnchored) {
      const resolved = resolveNodeTarget(document, read.id, type)
      if (!resolved.ok) {
        target.memberId = ''
        target.jointId = ''
        target.problem = nodeProblemText(resolved)
        return target
      }
      target.jointId = read.id
      return target
    }
    // 框架 / 面荷载：结点所属的可施加构件（member id 最小）作为目标。
    const resolved = resolveNodeMember(document, read.id, type)
    if (resolved === undefined) {
      target.memberId = ''
      const node = findDocumentNode(document, read.id)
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
  const node = findDocumentNode(document, wanted)
  if (node === undefined) return undefined
  const memberIds = (Array.isArray(node.memberIds) ? node.memberIds : [])
    .filter((id) => typeof id === 'number' && Number.isInteger(id) && id > 0)
    .sort((left, right) => left - right)
  for (const id of memberIds) {
    const member = membersById(document).get(id)
    if (member !== undefined && memberAcceptsLoad(member.kind, type, member)) {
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
  if (problem.reason === 'isolated') {
    return t('workbench.loads.target.node-isolated', {
      node: String(problem.nodeId ?? '?'),
    })
  }
  if (problem.reason === 'not-loadable') {
    return t('workbench.loads.target.node-not-applicable', {
      node: String(problem.nodeId ?? '?'),
      members: memberIdsText(problem.memberIds),
      type: loadTypeLabel('displacement'),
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
  const memberIds = Array.isArray(selectionSet?.members) ? selectionSet.members : []
  for (const id of memberIds) {
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) continue
    const member = membersById(document).get(id)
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
 * @param {{ targetScope?: 'frame' | 'surface' | 'solid', surfaceTransferMode?: 'shell' | 'frames-or-joints' }} [options]
 *        Ribbon 入口的目标范围 / 面导荷模式；编辑既有荷载时不传。
 * @returns {{
 *   targets: { memberIds: number[], surfaceIds: number[], jointIds: number[] },
 *   counts: { frames: number, surfaces: number, solids: number, nodes: number, unknown: number },
 *   compatible: number,
 *   skipped: number,
 *   skippedReasons: string[],
 *   notes: string[],
 *   isolated: number,
 *   reason: string,
 * }}
 */
export function resolveSelectionTargets(document, selectionSet, type, options = {}) {
  const counts = countSelection(document, selectionSet)
  const nodeAnchored = type === 'nodal' || type === 'displacement'
  const targets = { memberIds: [], surfaceIds: [], jointIds: [] }
  /** joint id 去重（同一结点被重复选中时只算一个目标；Set O(1)，保持首次出现顺序）。 */
  const jointIdSet = new Set()
  const pushJoint = (jointId) => {
    if (!Number.isInteger(jointId) || jointId <= 0) return
    if (jointIdSet.has(jointId)) return
    jointIdSet.add(jointId)
    targets.jointIds.push(jointId)
  }
  const skippedReasons = []
  const notes = []
  let compatible = 0
  let skipped = 0
  let isolated = 0
  const memberIds = Array.isArray(selectionSet?.members) ? selectionSet.members : []
  for (const id of memberIds) {
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) continue
    const member = membersById(document).get(id)
    if (member === undefined) {
      skipped += 1
      skippedReasons.push(t('workbench.loads.target.member-missing', { id: String(id) }))
      continue
    }
    // 节点荷载 / 强制位移没有位置概念（ADR-0057）：选中构件不是目标，
    // 如实计入跳过并且**不改锚**——静默换算成构件端点会让用户以为荷载
    // 落在某根杆的端部，而实际身份是结点。
    if (nodeAnchored) {
      skipped += 1
      skippedReasons.push(
        t('workbench.loads.target.position-removed', { type: loadTypeLabel(type) }),
      )
      continue
    }
    // 跨内集中力只作用于框架（要沿杆长打断）；其它类型按种类兼容性判定。
    const accepts = selectionMemberAccepts(member, type, options)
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
  const nodeIds = Array.isArray(selectionSet?.nodes) ? selectionSet.nodes : []
  if (nodeAnchored) {
    // 节点荷载 / 强制位移：只接受结点，目标就是 joint id（持久身份）。
    for (const nodeId of nodeIds) {
      if (typeof nodeId !== 'number' || !Number.isInteger(nodeId) || nodeId < 0) continue
      const resolved = resolveNodeTarget(document, nodeId, type)
      if (!resolved.ok) {
        skipped += 1
        if (resolved.reason === 'isolated' || resolved.reason === 'link-only') isolated += 1
        skippedReasons.push(nodeProblemText(resolved))
        continue
      }
      pushJoint(nodeId)
      compatible += 1
    }
  } else if (type === SPAN_POINT_TYPE) {
    // 跨内集中力不接受"节点"目标：它描述的是构件跨内位置，不是既有节点。
    for (const nodeId of nodeIds) {
      if (typeof nodeId !== 'number' || !Number.isInteger(nodeId) || nodeId < 0) continue
      skipped += 1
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
        : noCompatibleSelectionText(type, options)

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

/**
 * 选中对象里对某类型荷载**兼容的目标数**（命令 `enabled` 用的轻量路径）。
 *
 * 与 `resolveSelectionTargets(...).compatible` **结果完全相同**，但只数数：
 * 不构建 `skippedReasons` / `notes` 文案（全选 15 万对象时逐条形如
 * "构件 #x 不兼容…"的翻译与字符串拼接要几秒），也不建 targets 数组。命令
 * `enabled()` 每次功能区刷新都问一遍；按钮只需要 0 / >0。
 *
 * 语义对照（与 `resolveSelectionTargets` 同一条规则）：
 *  - 节点荷载 / 强制位移：只数能解析为可施加 joint 的选中结点（重复选中按
 *    出现次数计——与原函数 `compatible += 1` 一致），构件一律不计；
 *  - 其它类型（含跨内集中力）：只数兼容构件，结点选择不计入 compatible
 *    （原函数把结点计入 skipped）；
 *  - 畸形 id 跳过，不抛异常。
 *
 * @param {object | null | undefined} document
 * @param {{members?: readonly unknown[], nodes?: readonly unknown[]} | null | undefined} selectionSet
 * @param {string} type
 * @param {{ targetScope?: 'frame' | 'surface' | 'solid', surfaceTransferMode?: 'shell' | 'frames-or-joints' }} [options]
 * @returns {number}
 */
export function countCompatibleSelection(document, selectionSet, type, options = {}) {
  const nodeAnchored = type === 'nodal' || type === 'displacement'
  if (nodeAnchored) {
    // 构件选择对节点荷载不是目标（原函数计入 skipped，compatible 不变）。
    const nodeIds = Array.isArray(selectionSet?.nodes) ? selectionSet.nodes : []
    let compatible = 0
    for (const nodeId of nodeIds) {
      if (typeof nodeId !== 'number' || !Number.isInteger(nodeId) || nodeId < 0) continue
      if (resolveNodeTarget(document, nodeId, type).ok) compatible += 1
    }
    return compatible
  }
  // 跨内集中力与其它荷载只认构件；结点选择对 compatible 计数没有贡献。
  const memberIds = Array.isArray(selectionSet?.members) ? selectionSet.members : []
  const byId = membersById(document)
  let compatible = 0
  for (const id of memberIds) {
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) continue
    const member = byId.get(id)
    if (member === undefined) continue
    if (selectionMemberAccepts(member, type, options)) compatible += 1
  }
  return compatible
}

/** 构件是否是该荷载类型的兼容目标（`resolveSelectionTargets` 与计数路径共用）。 */
function selectionMemberAccepts(member, type, options = {}) {
  if (type === SPAN_POINT_TYPE) {
    return member.kind === 'frame' && scopeMatches(member, options.targetScope)
  }
  return memberAcceptsScopedLoad(member, type, options)
}

function scopeMatches(member, targetScope) {
  return targetScope === undefined || member?.kind === targetScope
}

/**
 * 按目标类别 / 面导荷模式过滤后的“构件可施加”判定。
 *
 * 文档层 `temperature` / `strain` 同时支持框架、面和体块；Ribbon 现在按目标
 * 拆成独立入口，因此同一个类型在命令层还要带 `targetScope`：
 *  - `frame`：框架温度 / 应变；
 *  - `surface`：面温度 / 面应变；
 *  - `solid`：体块温度（只均匀升温）。
 *
 * `surfaceTransferMode` 只影响 `surface` 荷载的新建入口：
 *  - `shell`：面自身壳 / 板 / 膜；只导荷（none）没有壳单元，不可选；
 *  - `frames-or-joints`：导到周边框架 / 角点，任何面都可选（含只导荷面）。
 * 编辑既有荷载不传这些选项，按原规则显示完整目标。
 */
export function memberAcceptsScopedLoad(member, type, options = {}) {
  if (member === null || member === undefined) return false
  if (!scopeMatches(member, options.targetScope)) return false
  if (type === 'surface') {
    if (options.surfaceTransferMode === 'shell') {
      return isSurfaceKind(member.kind) && member?.surface?.behavior !== 'none'
    }
    if (options.surfaceTransferMode === 'frames-or-joints') {
      return isSurfaceKind(member.kind)
    }
  }
  return memberAcceptsLoad(member.kind, type, member)
}

/** "没有兼容对象"的可操作说明（按类型分支，和 old 单目标提示同一套文案）。 */
export function noCompatibleSelectionText(type, options = {}) {
  if (type === 'surface' && options.surfaceTransferMode === 'shell') {
    return t('workbench.loads.select.surface-shell-empty')
  }
  if (type === 'surface' && options.surfaceTransferMode === 'frames-or-joints') {
    return t('workbench.loads.select.surface-transfer-empty')
  }
  if (type === 'temperature') {
    if (options.targetScope === 'frame') return t('workbench.loads.select.temperature-frame-empty')
    if (options.targetScope === 'surface') return t('workbench.loads.select.temperature-surface-empty')
    if (options.targetScope === 'solid') return t('workbench.loads.select.temperature-solid-empty')
  }
  if (type === 'strain') {
    if (options.targetScope === 'frame') return t('workbench.loads.select.strain-frame-empty')
    if (options.targetScope === 'surface') return t('workbench.loads.select.strain-surface-empty')
  }
  if (type === SPAN_POINT_TYPE) return t('workbench.loads.select.span-point-empty')
  if (type === 'surface') return t('workbench.loads.select.surface-empty')
  if (type === 'line') return t('workbench.loads.select.line-empty')
  if (type === 'temperature') return t('workbench.loads.select.temperature-empty')
  if (type === 'strain') return t('workbench.loads.select.strain-empty')
  if (type === 'displacement') return t('workbench.loads.select.displacement-empty')
  if (type === 'face-pressure') return t('workbench.loads.select.face-pressure-empty')
  return t('workbench.loads.select.nodal-empty')
}
