/**
 * **v7 文档几何**的只读换算：构件 → joint id → 坐标。
 *
 * 为什么要单独一个模块：v6 时代构件的几何直接挂在 `members[].points /
 * corners / vertices` 上，视口、荷载显示、吸附、编组着色都能就地读到坐标；
 * v7 把这些字段全部删掉，几何唯一来源变成 `document.joints`（构件只存
 * `joints: number[]` 引用）。如果每个调用点各写一次"遍历 joints 表找 id"，
 * 迟早出现两处对"面构件的 j 端是 `joints[2]` 还是 `joints[last]`"各执一词。
 *
 * 本模块只做**纯换算**，不发请求、不碰 DOM，畸形输入一律返回 `undefined`
 * 或空数组（只读打开一份坏文档时，界面要显示"这里读不到几何"，而不是崩）。
 *
 * 面构件的 `j` 端仍是 v6 锚点口径 `joints[2]`（三角面 / 四角面一致）：
 * 支座 / 结点荷载 / 显示层都必须与编辑端点的锚点规则一致，否则用户点的
 * 角点与服务端实际落点会差一个角点。
 */

/** 结点吸附容差（米）：与文档层 `NODE_SNAP_TOLERANCE` 同一口径。 */
export const JOINT_SNAP_TOLERANCE = 1e-6

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 读一个三维点；不是三个有限数时返回 `undefined`（不猜坐标）。 */
export function readJointPoint(point) {
  if (!Array.isArray(point) || point.length < 3) return undefined
  const x = finiteNumber(point[0])
  const y = finiteNumber(point[1])
  const z = finiteNumber(point[2])
  if (x === undefined || y === undefined || z === undefined) return undefined
  return [x, y, z]
}

/** v7 构件的 joint id（正整数；畸形条目丢弃，不猜）。 */
export function memberJointIds(member) {
  const ids = []
  for (const raw of asArray(member?.joints)) {
    const id = finiteNumber(raw)
    if (id === undefined || !Number.isInteger(id) || id <= 0) continue
    ids.push(id)
  }
  return ids
}

/** `document.joints` → `Map<id, joint>`（按文档对象身份缓存）。 */
const jointsByIdCache = new WeakMap()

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

/** 按 id 取 joint 坐标；找不到 / 坐标非法时返回 `undefined`（不猜 `[0,0,0]`）。 */
export function jointPointOf(document, id) {
  const wanted = finiteNumber(id)
  if (wanted === undefined) return undefined
  const joint = jointsById(document).get(wanted)
  return joint === undefined ? undefined : readJointPoint(joint.coords)
}

/**
 * 构件的全部控制点坐标（沿 `member.joints` 顺序）。
 *
 * 这是 v7 里"构件的 points / corners / vertices"的唯一替代：调用方不要再
 * 读文档构件的那些字段（它们已从类型里删除）。读不到的 joint 直接跳过，
 * 保持其余点的相对顺序。
 *
 * @returns {number[][]}
 */
export function memberPointList(document, member) {
  const points = []
  for (const jointId of memberJointIds(member)) {
    const point = jointPointOf(document, jointId)
    if (point !== undefined) points.push(point)
  }
  return points
}

/**
 * 构件 **i / j 端**坐标（v6 锚点口径）。
 *
 * 面构件的 `j` 端是 `joints[2]`（不是最后一个角点），与支座 / 结点荷载 /
 * 显示层的归一化规则一致。几何不足两点时返回 `undefined`。
 *
 * @returns {{ i: number[], j: number[] } | undefined}
 */
export function memberEndPointsOf(document, member) {
  const joints = memberJointIds(member)
  if (joints.length < 2) return undefined
  const i = jointPointOf(document, joints[0])
  const jId = member?.kind === 'surface' ? joints[2] : joints[joints.length - 1]
  const j = jointPointOf(document, jId)
  if (i === undefined || j === undefined) return undefined
  return { i, j }
}

/**
 * 某个 joint 是否被任何构件引用（含 `interiorJoints`）。
 *
 * 没有被引用的 joint 就是 v7 的"孤立节点"（点画锚点）：它不进入派生 IR，
 * 但文档里有持久 id，可以选中、移动、删除。
 */
export function referencedJointIdsOf(document) {
  const referenced = new Set()
  const collect = (member) => {
    for (const id of memberJointIds(member)) referenced.add(id)
    for (const raw of asArray(member?.interiorJoints)) {
      const id = finiteNumber(raw)
      if (id !== undefined && Number.isInteger(id) && id > 0) referenced.add(id)
    }
  }
  for (const member of asArray(document?.members)) {
    if (member !== null && typeof member === 'object') collect(member)
  }
  return referenced
}

/**
 * 孤立结点（无构件引用的 joint）列表，按 joint id 升序。
 *
 * 不是第二份结点表：id / 坐标都直接取 `document.joints`，只做"有没有被
 * 构件引用"的筛选。坐标坏掉的 joint 不进列表（画一个没有坐标的点只会误导）。
 *
 * @returns {{ id: number, coords: number[] }[]}
 */
export function isolatedJointsOf(document) {
  const referenced = referencedJointIdsOf(document)
  const isolated = []
  for (const [id, joint] of jointsById(document)) {
    if (referenced.has(id)) continue
    const coords = readJointPoint(joint.coords)
    if (coords === undefined) continue
    isolated.push({ id, coords })
  }
  isolated.sort((left, right) => left.id - right.id)
  return isolated
}

/** joint id 是否被构件引用；id 非法 / 不在文档里返回 false。 */
export function jointIsReferenced(document, id) {
  const wanted = finiteNumber(id)
  if (wanted === undefined) return false
  if (!jointsById(document).has(wanted)) return false
  return referencedJointIdsOf(document).has(wanted)
}

/** 坐标 → joint id（1 µm 容差；`document.joints` 里没有时返回 `undefined`）。 */
export function jointIdAtPoint(document, point) {
  const wanted = readJointPoint(point)
  if (wanted === undefined) return undefined
  const quantize = (value) => Math.round(value / JOINT_SNAP_TOLERANCE)
  const key = `${quantize(wanted[0])},${quantize(wanted[1])},${quantize(wanted[2])}`
  for (const [id, joint] of jointsById(document)) {
    const coords = readJointPoint(joint.coords)
    if (coords === undefined) continue
    if (`${quantize(coords[0])},${quantize(coords[1])},${quantize(coords[2])}` === key) return id
  }
  return undefined
}

/**
 * v7 连接（`members[].kind === 'link'`）→ 绘制线段。
 *
 * v6 的独立 `document.links` 已取消；连接与构件同构，两端是 joint id。
 * 这里只给坐标；刚度 / 名称仍由调用方从成员对象上读。
 *
 * @returns {{ id: number, from: number[], to: number[], groupIds: number[] }[]}
 */
export function linkSegmentsOf(document) {
  const segments = []
  for (const member of asArray(document?.members)) {
    if (member === null || typeof member !== 'object' || member.kind !== 'link') continue
    const id = finiteNumber(member.id)
    if (id === undefined || !Number.isInteger(id) || id <= 0) continue
    const points = memberPointList(document, member)
    const from = points[0]
    const to = points[points.length - 1]
    if (from === undefined || to === undefined) continue
    const groupIds = asArray(member.groupIds)
      .map((value) => finiteNumber(value))
      .filter((value) => value !== undefined)
    segments.push({ id, from, to, groupIds })
  }
  return segments
}

/** v7 支座锚定的 joint id；畸形返回 `undefined`。 */
export function supportJointOf(support) {
  const joint = finiteNumber(support?.joint)
  return joint !== undefined && Number.isInteger(joint) && joint > 0 ? joint : undefined
}

/**
 * 一根构件引用的全部 joint id，**含内部连接点**（支座归属 / 删除守卫用）。
 *
 * @returns {Set<number>}
 */
export function memberJointIdSet(member) {
  const ids = new Set(memberJointIds(member))
  for (const raw of asArray(member?.interiorJoints)) {
    const id = finiteNumber(raw)
    if (id !== undefined && Number.isInteger(id) && id > 0) ids.add(id)
  }
  return ids
}

/* ─────────────────────────── 编辑请求体（纯函数） ───────────────────────
 *
 * v7 的结点编辑只有三条 HTTP 语义；把 URL / method / body 收在这里，客户端
 * 单测就能直接断言"没有退回 v6 的 points / member-end"。视口只负责发送，
 * 不再各自拼请求体。
 */

/** 建点：`POST /api/struct/joints { coords:[[x,y,z]] }`（服务端返回持久 id）。 */
export function createJointRequest(point) {
  const coords = readJointPoint(point)
  if (coords === undefined) {
    throw new Error('建节点需要 3 个有限数坐标（米）。')
  }
  return { url: '/api/struct/joints', method: 'POST', body: { coords: [coords] } }
}

/** 按 id 移动：`PATCH /api/struct/joints/:id { coords }`。 */
export function moveJointRequest(jointId, coords) {
  const id = finiteNumber(jointId)
  const point = readJointPoint(coords)
  if (id === undefined || !Number.isInteger(id) || id <= 0 || point === undefined) {
    throw new Error('移动节点需要正整数 joint id 与 3 个有限数坐标（米）。')
  }
  return { url: `/api/struct/joints/${String(id)}`, method: 'PATCH', body: { coords: point } }
}

/** 删除孤立结点：`DELETE /api/struct/joints/:id`（仍有引用时服务端 409）。 */
export function deleteJointRequest(jointId) {
  const id = finiteNumber(jointId)
  if (id === undefined || !Number.isInteger(id) || id <= 0) {
    throw new Error('删除节点需要正整数 joint id。')
  }
  return { url: `/api/struct/joints/${String(id)}`, method: 'DELETE', body: {} }
}
