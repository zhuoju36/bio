/**
 * 文档层的**派生结点**（只读视图）。
 *
 * 文档里没有"结点实体"：结点由构件控制点 / 板墙角点 / Link 端点按结点容差合并
 * 派生出来（ADR-0017 §七，`bio-struct-analysis` 的 `nodeKey`）。模型树要显示
 * "结点"组、属性面板要显示"这个结点上有几根构件"，都需要一份同样的合并结果。
 *
 * ## 为什么在这里重写一份 `nodeKey`
 *
 * 浏览器里的面板不 import 服务端包（那是另一侧的 cordis 上下文），而
 * `bio-struct-analysis` 是 TS 包、需要构建产物。这里保留一份**逐轴量化**的
 * 镜像，规则与契约包一致：`round(coord / 1e-6)` 三段拼接。
 * 规则若变化，两处一起改（模型树只用于显示，不参与派生，所以镜像漂移
 * 不会改变求解结果——但会让"结点 id"对不上，必须显式知道）。
 *
 * ## 结点 id 不是持久身份
 *
 * 结点没有文档 id，这里的 `id` 只是**本次视图里的顺序号**（按构件顺序首次出现
 * 的次序，与派生层"先到先得"的分配一致）。改构件顺序或增删构件后编号可能变化，
 * 因此它只用于界面选择，不能写进文档、结果或外部引用。
 *
 * 所有函数对畸形输入（缺字段、null、NaN、未知 kind）**不抛异常**：
 * 只读打开一份坏文档时，用户需要看到"哪块几何坏了"，而不是一个崩掉的界面。
 */

/**
 * 结点吸附容差（米）。
 *
 * 与 `bio-struct-analysis` 的 `NODE_SNAP_TOLERANCE` 一致：1 µm 远小于工程几何
 * 尺度，又足够吸收 CAD 导出的浮点尾差。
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
 * 结点合并键（逐轴量化）。
 *
 * 与契约包 `nodeKey` 同一算法；容差非法时抛错（调用方配置错误，
 * 继续算会依赖一个无意义的量化步长）。
 */
export function nodeKey(point, tolerance = NODE_SNAP_TOLERANCE) {
  if (!Number.isFinite(tolerance) || tolerance <= 0) {
    throw new Error(`结点合并容差必须是正数，实际 ${String(tolerance)}`)
  }
  return [point[0], point[1], point[2]]
    .map((value) => Math.round(value / tolerance))
    .join(',')
}

/** 构件控制点（含板墙角点）里的全部有效点；畸形点被跳过而不是让整棵树崩。 */
export function memberPoints(member) {
  const points = []
  for (const point of asArray(member?.points)) {
    const read = readPoint(point)
    if (read !== undefined) points.push(read)
  }
  for (const point of asArray(member?.corners)) {
    const read = readPoint(point)
    if (read !== undefined) points.push(read)
  }
  return points
}

/**
 * 派生结点表。
 *
 * @param {object | null | undefined} document
 * @returns {{ nodes: Array<{
 *   id: number, point: readonly [number, number, number],
 *   memberIds: number[], supportIds: number[], linkIds: number[]
 * }> }}
 */
export function deriveNodes(document) {
  const nodes = []
  const byKey = new Map()

  const nodeOf = (point) => {
    const key = nodeKey(point)
    const existing = byKey.get(key)
    if (existing !== undefined) return existing
    const node = {
      id: nodes.length + 1,
      point,
      memberIds: [],
      supportIds: [],
      linkIds: [],
    }
    byKey.set(key, node)
    nodes.push(node)
    return node
  }

  for (const member of asArray(document?.members)) {
    const memberId = finiteNumber(member?.id)
    for (const point of memberPoints(member)) {
      const node = nodeOf(point)
      if (memberId !== undefined && !node.memberIds.includes(memberId)) {
        node.memberIds.push(memberId)
      }
    }
  }

  for (const link of asArray(document?.links)) {
    const linkId = finiteNumber(link?.id)
    for (const point of asArray(link?.positions)) {
      const read = readPoint(point)
      if (read === undefined) continue
      const node = nodeOf(read)
      if (linkId !== undefined && !node.linkIds.includes(linkId)) node.linkIds.push(linkId)
    }
  }

  // 支座锚在构件端点上：把 (member, end) 落到同一个结点上，供属性/模型树显示。
  for (const support of asArray(document?.supports)) {
    const supportId = finiteNumber(support?.id)
    const memberId = finiteNumber(support?.target?.member)
    if (supportId === undefined || memberId === undefined) continue
    const member = asArray(document?.members).find(
      (candidate) => finiteNumber(candidate?.id) === memberId,
    )
    if (member === undefined) continue
    const points = asArray(member.points)
    const point = readPoint(support?.target?.end === 'j' ? points[points.length - 1] : points[0])
    if (point === undefined) continue
    const node = nodeOf(point)
    if (!node.supportIds.includes(supportId)) node.supportIds.push(supportId)
  }

  return { nodes }
}

/** 按 id 找结点；id 非有限或找不到时返回 `undefined`（界面据此显示"不在视图中"）。 */
export function findNode(nodes, id) {
  const wanted = finiteNumber(id)
  if (wanted === undefined) return undefined
  return asArray(nodes).find((node) => node.id === wanted)
}
