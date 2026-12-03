/**
 * 文档层的**派生结点**（只读视图）。
 *
 * 文档里没有"结点实体"：结点由构件控制点 / 板墙角点 / Link 端点按结点容差合并
 * 派生出来（ADR-0017 §七，`bio-struct-analysis` 的 `nodeKey`）。模型树要显示
 * "节点"组、属性面板要显示"这个节点上有几根构件"，都需要一份同样的合并结果。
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

/**
 * 构件端部锚点（`i` / `j`）：**镜像契约包** `bio-struct-analysis` 的
 * `memberAnchorPoints`。
 *
 * 为什么需要镜像：浏览器里的面板不 import 服务端 TS 包（见文件头 `nodeKey` 的
 * 同一理由），而 P5.1 起体块的 `points` 可以省略——几何来源是 `vertices`。
 * 若界面继续直接读 `member.points`，缺 `points` 的体块在属性 / 支座 / 荷载
 * 目标 / 视图拾取里会表现为"没有端点"，而不是回退到 `vertices[0]` /
 * `vertices[last]`。规则与契约包逐行一致：
 *
 *  - 显式给了非空 `points` → 以 `points` 为准（校验器负责核对它与首末顶点重合）；
 *  - 否则只有 `kind === 'solid'` 才回退到 `vertices[0]` / `vertices[last]`；
 *  - 回退点必须能读成三维有限数，否则返回 `undefined`（调用方报"读不到"）。
 *
 * 返回原数组引用（`points` 的情况）是刻意的：调用方只读，复制会在大模型上多一遍
 * 分配；`vertices` 情况返回新数组，只含首末两点。
 */
export function memberAnchorPoints(member) {
  if (Array.isArray(member?.points) && member.points.length > 0) return member.points
  if (member?.kind !== 'solid') return undefined
  const vertices = asArray(member?.vertices)
  if (vertices.length === 0) return undefined
  const first = readPoint(vertices[0])
  const last = readPoint(vertices[vertices.length - 1])
  if (first === undefined || last === undefined) return undefined
  return [first, last]
}

/**
 * 构件控制点（含板墙角点、体块全部顶点）里的全部有效点；畸形点被跳过而不是让
 * 整棵树崩。
 *
 * 体块的顶点是**真实的分析结点**（不像 `points` 只是端部锚点），所以每个顶点
 * 都要参与结点合并；漏掉它们会让模型树的"节点"组与派生 IR 对不上。
 */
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
  if (member?.kind === 'solid') {
    for (const point of asArray(member?.vertices)) {
      const read = readPoint(point)
      if (read !== undefined) points.push(read)
    }
  }
  return points
}

/**
 * 派生结点表 + 合并键索引（内部实现）。
 *
 * `byKey` 就是合并循环里**本来就在维护**的 `Map<nodeKey, node>`：直接返回，
 * 不额外遍历。端点锚点查询据此把"每次全表扫一遍"降成"只扫该结点上的构件"。
 *
 * @param {object | null | undefined} document
 * @returns {{ nodes: Array<{
 *   id: number, point: readonly [number, number, number],
 *   memberIds: number[], supportIds: number[], linkIds: number[]
 * }>, byKey: Map<string, {
 *   id: number, point: readonly [number, number, number],
 *   memberIds: number[], supportIds: number[], linkIds: number[]
 * }> }}
 */
function deriveNodeIndex(document) {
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
    // 体块可以没有 `points`：支座锚点同样走 `memberAnchorPoints` 的回退，
    // 否则"缺 points 的体块"在结点表里会看不到自己的支座。
    const anchors = memberAnchorPoints(member)
    const point = readPoint(
      anchors === undefined
        ? undefined
        : support?.target?.end === 'j'
          ? anchors[anchors.length - 1]
          : anchors[0],
    )
    if (point === undefined) continue
    const node = nodeOf(point)
    if (!node.supportIds.includes(supportId)) node.supportIds.push(supportId)
  }

  return { nodes, byKey }
}

/**
 * 派生结点表（公开形状：`{ nodes }`；`byKey` 是查询用的内部索引，不外泄）。
 *
 * @param {object | null | undefined} document
 * @returns {{ nodes: Array<{
 *   id: number, point: readonly [number, number, number],
 *   memberIds: number[], supportIds: number[], linkIds: number[]
 * }> }}
 */
export function deriveNodes(document) {
  return { nodes: deriveNodeIndex(document).nodes }
}
/**
 * 派生结点按**文档对象身份**缓存（P2 性能）。
 *
 * 模型树每次重绘、属性面板每次刷新都会问同一份文档要结点；`deriveNodes` 要遍历
 * 全部构件/支座/Link 并按容差合并，10 万构件时是几百毫秒。宿主每次文档变更返回
 * **新的深副本**（store 的 `document()`），旧文档对象被整体替换，所以按对象身份
 * 缓存即可随快照自然失效，不需要版本号，也不会读到大模型上"改了一半"的共享数组。
 *
 * 缓存条目同时保存公开结果（`result`）与查询索引（`byKey`），两者出自同一次
 * 遍历：端点锚点查询不需要再建第二张表。
 *
 * 非对象输入（`null` / `undefined`）不缓存，直接交给 `deriveNodeIndex` 处理：
 * 畸形输入按本文件头的约定不抛异常。
 */
const derivedNodesCache = new WeakMap()

/**
 * 取（必要时建立）一份文档的派生结点缓存条目。
 *
 * @param {object | null | undefined} document
 * @returns {{ result: { nodes: Array<object> }, byKey: Map<string, object> }}
 */
function cachedNodeIndex(document) {
  if (document === null || typeof document !== 'object') {
    const { nodes, byKey } = deriveNodeIndex(document)
    return { result: { nodes }, byKey }
  }
  const cached = derivedNodesCache.get(document)
  if (cached !== undefined) return cached
  const { nodes, byKey } = deriveNodeIndex(document)
  const entry = { result: { nodes }, byKey }
  derivedNodesCache.set(document, entry)
  return entry
}

/**
 * 按文档身份缓存 `deriveNodes(document)` 的结果；同一份文档只派生一次。
 *
 * 返回值与 `deriveNodes` 完全一致；调用方只读（面板不会改结点表）。
 *
 * @param {object | null | undefined} document
 * @returns {{ nodes: Array<object> }}
 */
export function derivedNodesOf(document) {
  return cachedNodeIndex(document).result
}

/**
 * 结点合并键 → 结点（与 `derivedNodesOf` 读同一份缓存条目，不额外遍历）。
 *
 * 只给"已知一个物理点、要问它上面挂了什么"的查询用（端点锚点）。返回的 Map
 * 只读：结点表在文档对象存活期间不变。
 *
 * @param {object | null | undefined} document
 * @returns {Map<string, object>}
 */
export function nodesByKeyOf(document) {
  return cachedNodeIndex(document).byKey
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
 * 构件端点坐标（`i` = 第一个锚点，`j` = 最后一个锚点）；读不到返回 `undefined`。
 *
 * 走 `memberAnchorPoints`（与派生层同一规则）：体块的 `points` 可以省略，锚点
 * 回退到 `vertices[0]` / `vertices[last]`。直接读 `member.points` 会让缺
 * `points` 的体块在荷载目标里静默变成"没有端点"。
 *
 * @param {object | null | undefined} member
 * @param {'i' | 'j'} end
 * @returns {readonly number[] | undefined}
 */
export function endpointPointOf(member, end) {
  const anchors = memberAnchorPoints(member)
  if (anchors === undefined || anchors.length === 0) return undefined
  return readPoint(end === 'j' ? anchors[anchors.length - 1] : anchors[0])
}

/** 端点锚点的排序规则：member id 升序，同 id 时 `i` 在前。 */
function compareAnchors(left, right) {
  if (left.member.id !== right.member.id) return left.member.id - right.member.id
  return left.end === right.end ? 0 : left.end === 'i' ? -1 : 1
}

/**
 * 某个物理结点上的**全部** `(member, end)` 锚点，按 member id 升序。
 *
 * 排序规则就是文档层的规范化规则（`NodalLoad` 注释：UI / 工具在结点施荷时
 * 应选 `member id` 最小的那个端点）；零长度构件的 i/j 坐标相同，两个锚点会
 * 同时出现，按 i 在前。
 *
 * ## 为什么不再全表扫
 *
 * 旧实现每次查询都遍历 10 万构件重算端点，首次约 480 ms；而 `deriveNodeIndex`
 * 为了建结点表**已经**遍历过同样的构件、维护了 `Map<nodeKey, node>`，每个结点
 * 的 `memberIds` 正好是"挂在这个物理点上的构件"。这里直接查那张索引：
 * `nodeKey(point)` → `byKey.get(key)` → 只扫该结点上的构件，单点查询
 * O(该结点上的构件数)。
 *
 * ## 为什么"构件的 i/j 端点一定是派生结点"
 *
 * `memberAnchorPoints` 的两种来源都被 `memberPoints` 覆盖：显式 `points` 原样
 * 参与合并；缺 `points` 的体块回退到 `vertices[0]` / `vertices[last]`，而体块的
 * 全部 `vertices` 也参与合并。所以端点的 `nodeKey` 一定能在这张表里查到，
 * 不需要保留任何全表回退路径。
 *
 * 返回**新数组**（每次查询都新建）：调用方排序 / 截断不会污染任何缓存。非法
 * point 或 `nodeKey` 抛错（容差非法）时返回 `[]`，不抛异常；结点上某个构件的
 * 端点读不到坐标（畸形 `points`）时跳过它，也不抛异常。
 *
 * @param {object | null | undefined} document
 * @param {readonly number[] | null | undefined} point
 * @returns {Array<{ member: object, end: 'i' | 'j' }>}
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
  const node = nodesByKeyOf(document).get(key)
  if (node === undefined) return []
  const memberById = membersById(document)
  const anchors = []
  for (const memberId of node.memberIds) {
    // 旧实现只收正整数 id 的构件；派生结点表按"有限数"收 id，这里再收一次口，
    // 0 / 负数 / 字符串 / 小数 id 不参与（与 `membersById` 的契约一致）。
    if (!Number.isInteger(memberId) || memberId <= 0) continue
    const member = memberById.get(memberId)
    if (member === undefined) continue
    for (const end of /** @type {const} */ (['i', 'j'])) {
      const endpoint = endpointPointOf(member, end)
      if (endpoint === undefined) continue
      if (nodeKey(endpoint) !== key) continue
      anchors.push({ member, end })
    }
  }
  // `memberIds` 是"首次出现"的文档顺序，不是 id 顺序：这里统一排序，输出与
  // 旧的"全表扫描后再 sort"逐项一致。
  anchors.sort(compareAnchors)
  return anchors
}

/** 按 id 找结点；id 非有限或找不到时返回 `undefined`（界面据此显示"不在视图中"）。 */
export function findNode(nodes, id) {
  const wanted = finiteNumber(id)
  if (wanted === undefined) return undefined
  return asArray(nodes).find((node) => node.id === wanted)
}
