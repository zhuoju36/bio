/**
 * 文档层的**结点视图**（只读）——v7 起结点是一等实体。
 *
 * v6 的结点是派生产物：构件控制点按结点容差合并出来的"坐标簇"，文档里没有
 * 身份。v7 把 `joints` 提升为一等实体（`id` 文档内唯一、删除不复用），构件
 * 只存 `members[].joints` 引用，支座 / 结点荷载 / 编组 / 刚性连接都按 joint id
 * 引用。因此这里**不再做坐标容差合并**，也不再给结点另发一套顺序号：
 * 结点列表 = `document.joints`，结点 id = joint id。
 *
 * ## 这里做什么、不做什么
 *
 * 面板要的不是"文档里有哪些 joint"这一条，而是"这个 joint 上挂了什么"：
 * 归属构件 / 支座 / 连接。这些是**由引用反向汇总**出来的只读视图，不是第二份
 * 结点表：id / 坐标都直接取 `document.joints`，面板显示与文档是同一份事实。
 *
 * 构件端点的 `i` / `j` 仍按 **v6 锚点口径**取 joint：
 *  - frame / solid / link：`joints[0]` 与 `joints[last]`；
 *  - surface：`joints[0]` 与 `joints[2]`（v6 的 `points` 就是 `corners[0]` /
 *    `corners[2]`，三角面 / 四角面同一条公式）。
 *
 * 为什么面不能用 `joints[last]`：本阶段编辑端点仍收 v6 形状（`{member,end}`），
 * 服务端会把 `end:'j'` 解释成 v6 的 `points[last]`（= corners[2]）。若显示层
 * 按 corners[last] 归一化，用户点的角点与服务端实际落点会差一个角点——那是最
 * 难发现的一类"看起来施加成功"的静默错误。
 *
 * 所有函数对畸形输入（缺字段、null、NaN、未知 kind）**不抛异常**：
 * 只读打开一份坏文档时，用户需要看到"哪块几何坏了"，而不是一个崩掉的界面。
 */

/**
 * 结点吸附容差（米）。
 *
 * 结点列表不再做容差合并（v7 的 joint 是实体）；这个常量只剩两个用途：
 *  - `nodeKey` 把坐标折叠成可比较的键（刚性连接对话框的锚点去重、按坐标找
 *    joint）；
 *  - 与服务端 `NODE_SNAP_TOLERANCE` 同一口径，避免两处"同一个点"的定义漂移。
 */
export const NODE_SNAP_TOLERANCE = 1e-6

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 读一个三维点；不是三个有限数时返回 `undefined`（调用方跳过，不猜坐标）。 */
export function readPoint(point) {
  if (!Array.isArray(point) || point.length < 3) return undefined
  const x = finiteNumber(point[0])
  const y = finiteNumber(point[1])
  const z = finiteNumber(point[2])
  if (x === undefined || y === undefined || z === undefined) return undefined
  return [x, y, z]
}

/**
 * 坐标合并键（逐轴量化）。
 *
 * 与契约包 `nodeKey` 同一算法；容差非法时抛错（调用方配置错误，继续算会依赖
 * 一个无意义的量化步长）。
 */
export function nodeKey(point, tolerance = NODE_SNAP_TOLERANCE) {
  if (!Number.isFinite(tolerance) || tolerance <= 0) {
    throw new Error(`结点合并容差必须是正数，实际 ${String(tolerance)}`)
  }
  return [point[0], point[1], point[2]]
    .map((value) => Math.round(value / tolerance))
    .join(',')
}

/** 构件声明的 joint id（正整数；畸形条目丢弃，不猜）。 */
export function memberJointIds(member) {
  const ids = []
  for (const raw of asArray(member?.joints)) {
    const id = finiteNumber(raw)
    if (id === undefined || !Number.isInteger(id) || id <= 0) continue
    ids.push(id)
  }
  return ids
}

/**
 * 构件 **i / j 端**对应的 joint id（v6 锚点口径，见文件头）。
 *
 * 返回 `[i, j]`；几何不足两个 joint 时返回 `undefined`（调用方报"读不到"，
 * 不要用同一个 id 顶上，那会让荷载锚在一个两端相同的退化构件上）。
 */
export function memberEndJointIds(member) {
  const joints = memberJointIds(member)
  if (joints.length < 2) return undefined
  if (member?.kind === 'surface') {
    // v6 的 `points` = `[corners[0], corners[2]]`（三角面 / 四角面一致）。
    const last = joints[2]
    if (last === undefined) return undefined
    const first = joints[0]
    return first === undefined ? undefined : [first, last]
  }
  const first = joints[0]
  const last = joints[joints.length - 1]
  if (first === undefined || last === undefined) return undefined
  return [first, last]
}

/** joint id → joint（按文档身份缓存；同 id 保留第一个）。 */
const jointsByIdCache = new WeakMap()

/**
 * 结点 id 索引：`Map<number, joint>`，按文档身份缓存。
 *
 * 语义与 `document.joints.find((joint) => joint.id === id)` 一致：同 id 保留
 * 第一个；只收正整数 id（v7 的 joint id 契约）。
 *
 * @param {object | null | undefined} document
 * @returns {Map<number, object>}
 */
export function jointsById(document) {
  if (document !== null && typeof document === 'object') {
    const cached = jointsByIdCache.get(document)
    if (cached !== undefined) return cached
  }
  const index = new Map()
  for (const joint of asArray(document?.joints)) {
    if (joint === null || typeof joint !== 'object') continue
    const id = finiteNumber(joint.id)
    if (id === undefined || !Number.isInteger(id) || id <= 0) continue
    if (index.has(id)) continue
    index.set(id, joint)
  }
  if (document !== null && typeof document === 'object') jointsByIdCache.set(document, index)
  return index
}

/** 按 id 取 joint；id 非有限或找不到时返回 `undefined`。 */
export function findJoint(document, id) {
  const wanted = finiteNumber(id)
  if (wanted === undefined) return undefined
  return jointsById(document).get(wanted)
}

/** joint 坐标；找不到 / 坐标非法时返回 `undefined`（不猜 `[0,0,0]`）。 */
export function jointPointOf(document, id) {
  const joint = findJoint(document, id)
  return joint === undefined ? undefined : readPoint(joint.coords)
}

/** 构件 id → 构件（按文档身份缓存；同 id 保留第一个）。 */
const membersByIdCache = new WeakMap()

/**
 * 构件 id 索引：`Map<number, member>`，按文档身份缓存。
 *
 * 语义与 `document.members.find((candidate) => candidate?.id === id)` 一致：
 * **同 id 保留第一个**；只收有限的正整数 id（字符串 / NaN / 0 / 负数跳过），
 * 因为文档层的实体 id 契约就是正整数。
 *
 * @param {object | null | undefined} document
 * @returns {Map<number, object>}
 */
export function membersById(document) {
  if (document !== null && typeof document === 'object') {
    const cached = membersByIdCache.get(document)
    if (cached !== undefined) return cached
  }
  const index = new Map()
  for (const member of asArray(document?.members)) {
    const id = finiteNumber(member?.id)
    if (id === undefined || !Number.isInteger(id) || id <= 0) continue
    if (index.has(id)) continue
    index.set(id, member)
  }
  if (document !== null && typeof document === 'object') membersByIdCache.set(document, index)
  return index
}

/**
 * 构件端点坐标（`i` / `j`）；读不到返回 `undefined`。
 *
 * 几何唯一来源是 `document.joints`：构件只存 id。`end` 非法值按 `i` 处理——
 * 与 v6 时期 `end === 'j' ? ... : ...` 的容忍度一致，不新增一种失败。
 *
 * @param {object | null | undefined} document
 * @param {object | null | undefined} member
 * @param {'i' | 'j'} end
 * @returns {readonly number[] | undefined}
 */
export function endpointPointOf(document, member, end) {
  const ends = memberEndJointIds(member)
  if (ends === undefined) return undefined
  const jointId = end === 'j' ? ends[1] : ends[0]
  return jointPointOf(document, jointId)
}

/** 构件两端坐标（`[i, j]`，v6 锚点口径）；读不到返回 `undefined`。 */
export function memberEndpointPoints(document, member) {
  const start = endpointPointOf(document, member, 'i')
  const finish = endpointPointOf(document, member, 'j')
  if (start === undefined || finish === undefined) return undefined
  return [start, finish]
}

/** 端点锚点的排序规则：member id 升序，同 id 时 `i` 在前。 */
function compareAnchors(left, right) {
  if (left.member.id !== right.member.id) return left.member.id - right.member.id
  return left.end === right.end ? 0 : left.end === 'i' ? -1 : 1
}

/** 每个 joint 上的**全部**端点锚（`{member, end}`），按 member id 升序。 */
const anchorsByJointCache = new WeakMap()

/**
 * joint id → 该 joint 上的全部 `(member, end)` 端点锚。
 *
 * 只收能作为 v6 锚点的构件（frame / surface / solid）——link 在 v6 是独立实体，
 * 不能承载支座或结点荷载；v7 的 `kind:'link'` 同样排除。
 *
 * 每份文档只建一次索引：模型树 / 属性 / 荷载目标 / 编组高亮都在查同一张表。
 * 端点按 `memberEndJointIds` 的 v6 口径归一（见文件头）。
 *
 * @param {object | null | undefined} document
 * @returns {Map<number, Array<{ member: object, end: 'i' | 'j' }>>}
 */
export function anchorsByJointOf(document) {
  if (document !== null && typeof document === 'object') {
    const cached = anchorsByJointCache.get(document)
    if (cached !== undefined) return cached
  }
  const byJoint = new Map()
  for (const member of asArray(document?.members)) {
    const id = finiteNumber(member?.id)
    if (id === undefined || !Number.isInteger(id) || id <= 0) continue
    if (member?.kind === 'link') continue
    const ends = memberEndJointIds(member)
    if (ends === undefined) continue
    for (const end of /** @type {const} */ (['i', 'j'])) {
      const jointId = end === 'j' ? ends[1] : ends[0]
      const list = byJoint.get(jointId)
      const anchor = { member, end }
      if (list === undefined) byJoint.set(jointId, [anchor])
      else list.push(anchor)
    }
  }
  for (const list of byJoint.values()) list.sort(compareAnchors)
  if (document !== null && typeof document === 'object') anchorsByJointCache.set(document, byJoint)
  return byJoint
}

/**
 * 某个 joint 上的**全部** `(member, end)` 端点锚，按 member id 升序。
 *
 * 排序规则就是文档层的规范化规则（`NodalLoad` 注释：UI / 工具在结点施荷时
 * 应选 `member id` 最小的那个端点）；零长度构件的 i/j 落在同一个 joint 上，
 * 两个锚点会同时出现，按 i 在前。
 *
 * 与 v6 的差别：不再按坐标容差找结点，直接按 **joint 身份**查。同 id 的
 * joint 只有一个，锚点归属因此是确定的。
 *
 * @param {object | null | undefined} document
 * @param {number} jointId
 * @returns {Array<{ member: object, end: 'i' | 'j' }>}
 */
export function endpointAnchorsAt(document, jointId) {
  const wanted = finiteNumber(jointId)
  if (wanted === undefined) return []
  // 返回副本：调用方会排序 / 截断，不能污染按文档缓存的索引。
  return [...(anchorsByJointOf(document).get(wanted) ?? [])]
}

/** joint → 归一化锚（member id 最小、`i` 优先）；支座 / 荷载显示用。 */
const anchorByJointCache = new WeakMap()

/**
 * 每个 joint 的**归一化**端点锚（`{memberId, end}`），与 v6 的 `toV6View`
 * `considerAnchor` 同一规则：member id 最小、`i` 优先。
 *
 * 支座在 v7 直接锚 joint；但显示 / 编辑端点仍要回答"这是哪根构件的哪一端"，
 * 本表就是那个唯一映射。
 *
 * @param {object | null | undefined} document
 * @returns {Map<number, { memberId: number, end: 'i' | 'j' }>}
 */
export function anchorByJointOf(document) {
  if (document !== null && typeof document === 'object') {
    const cached = anchorByJointCache.get(document)
    if (cached !== undefined) return cached
  }
  const result = new Map()
  for (const [jointId, anchors] of anchorsByJointOf(document)) {
    const first = anchors[0]
    if (first === undefined) continue
    result.set(jointId, { memberId: first.member.id, end: first.end })
  }
  if (document !== null && typeof document === 'object') anchorByJointCache.set(document, result)
  return result
}

/** 结点视图 + 查询索引（内部实现）。 */
function buildNodeIndex(document) {
  const joints = jointsById(document)
  const nodes = []
  const byId = new Map()
  for (const [id, joint] of joints) {
    const point = readPoint(joint.coords)
    // 坐标坏掉的 joint 不进视图：面板显示一个没有坐标的结点只会误导。
    if (point === undefined) continue
    const node = { id, point, memberIds: [], supportIds: [], linkIds: [] }
    nodes.push(node)
    byId.set(id, node)
  }

  const addMemberRef = (jointId, memberId) => {
    const node = byId.get(jointId)
    if (node === undefined) return
    if (!node.memberIds.includes(memberId)) node.memberIds.push(memberId)
  }
  for (const member of asArray(document?.members)) {
    const memberId = finiteNumber(member?.id)
    if (memberId === undefined || !Number.isInteger(memberId) || memberId <= 0) continue
    if (member?.kind === 'link') {
      for (const jointId of memberJointIds(member)) {
        const node = byId.get(jointId)
        if (node === undefined) continue
        if (!node.linkIds.includes(memberId)) node.linkIds.push(memberId)
      }
      continue
    }
    // 端点 + 内部连接点都算"这根构件引用该 joint"：T 形接头同时属于被穿过
    // 的构件与分支构件，孤立的判定必须按引用而不是按"是不是端点"。
    for (const jointId of memberJointIds(member)) addMemberRef(jointId, memberId)
    for (const raw of asArray(member?.interiorJoints)) {
      const jointId = finiteNumber(raw)
      if (jointId === undefined) continue
      addMemberRef(jointId, memberId)
    }
  }

  for (const support of asArray(document?.supports)) {
    const supportId = finiteNumber(support?.id)
    const jointId = finiteNumber(support?.joint)
    if (supportId === undefined || jointId === undefined) continue
    const node = byId.get(jointId)
    if (node === undefined) continue
    if (!node.supportIds.includes(supportId)) node.supportIds.push(supportId)
  }

  return { nodes, byId }
}

/** 结点视图按**文档对象身份**缓存（与旧的派生结点缓存同一理由）。 */
const nodeIndexCache = new WeakMap()

function cachedNodeIndex(document) {
  if (document === null || typeof document !== 'object') {
    const { nodes, byId } = buildNodeIndex(document)
    return { result: { nodes }, byId }
  }
  const cached = nodeIndexCache.get(document)
  if (cached !== undefined) return cached
  const { nodes, byId } = buildNodeIndex(document)
  const entry = { result: { nodes }, byId }
  nodeIndexCache.set(document, entry)
  return entry
}

/**
 * 结点视图：`document.joints` 的每个 joint + 它挂了哪些构件 / 支座 / 连接。
 *
 * 返回值按文档身份缓存；调用方只读（面板不会改结点表）。
 *
 * @param {object | null | undefined} document
 * @returns {{ nodes: Array<{
 *   id: number, point: readonly [number, number, number],
 *   memberIds: number[], supportIds: number[], linkIds: number[]
 * }> }}
 */
export function documentNodesOf(document) {
  return cachedNodeIndex(document).result
}

/**
 * 坐标 → joint id（按 `nodeKey` 容差；只给"已知一个物理点、要问它是不是
 * 某个 joint"的查询用，例如刚性连接对话框按坐标回填）。
 *
 * 这不是结点列表的派生：结点列表本身直接用 `document.joints`。
 *
 * @param {object | null | undefined} document
 * @param {readonly number[] | null | undefined} point
 * @returns {number | undefined}
 */
export function jointIdAtPoint(document, point) {
  const wanted = readPoint(point)
  if (wanted === undefined) return undefined
  let key
  try {
    key = nodeKey(wanted)
  } catch {
    return undefined
  }
  for (const node of documentNodesOf(document).nodes) {
    try {
      if (nodeKey(node.point) === key) return node.id
    } catch {
      // 单个坏结点不影响整张表：继续找。
    }
  }
  return undefined
}

/**
 * **孤立结点**的 v6 序号：`jointId → isolatedNodes[index]`。
 *
 * 为什么还需要这个序号：本阶段编辑端点仍是 v6 形状，视口删除孤立结点走
 * `POST /api/struct/nodes { action:'remove', index }`，下标对应 v6 的
 * `isolatedNodes`。`toV6View` 把"没有任何构件（含 link / interiorJoints）引用"
 * 的 joint 投影成 `isolatedNodes`，并按坐标 `(x, y, z)` 排序；这里复刻同一
 * 顺序，让"文档里的 joint"与"编辑端点的 index"能对上。
 *
 * 这是**编辑换算**，不是显示概念：显示用的结点列表仍然是 `document.joints`，
 * 面板不再有 `isolatedNodes` 这个实体（无构件引用的 joint 就是孤立结点）。
 *
 * @param {object | null | undefined} document
 * @returns {Map<number, number>} joint id → v6 isolatedNodes 下标
 */
export function isolatedJointIndexesOf(document) {
  const isolated = documentNodesOf(document).nodes.filter(
    (node) => node.memberIds.length === 0 && node.linkIds.length === 0,
  )
  isolated.sort(
    (left, right) =>
      left.point[0] - right.point[0] ||
      left.point[1] - right.point[1] ||
      left.point[2] - right.point[2],
  )
  const indexById = new Map()
  for (const [index, node] of isolated.entries()) indexById.set(node.id, index)
  return indexById
}

/** 按 id 找结点；id 非有限或找不到时返回 `undefined`（界面据此显示"不在视图中"）。 */
export function findNode(nodes, id) {
  const wanted = finiteNumber(id)
  if (wanted === undefined) return undefined
  return asArray(nodes).find((node) => node.id === wanted)
}
