/**
 * 网格子对象拓扑（P240/M0）：顶点 / 边 / 三角面的**只读统计与几何中心**。
 *
 * 为什么在客户端再算一遍（`bio-mesh` 已有 TS 版统计）：
 *  - 浏览器直接加载 `client/*.js`，不能 import TS 源码，也不该为了面板统计把
 *    内核 wasm 拉起来；这份纯函数只依赖解码后的 `positions/indices`，在 Node
 *    里可以直接断言；
 *  - 面板要显示“边数 / 边界边 / 非流形边”并支持**点击高亮**，高亮需要的是
 *    **边本身**（端点索引），而不只是计数；内核 `/api/mesh/measure` 只返回
 *    计数，无法支撑高亮；
 *  - 口径与 `bio-mesh` 的 `countBoundaryEdges/countNonManifoldEdges` 一致：
 *    一条无向边被 1 个三角形使用 = 边界边，被 ≥3 个使用 = 非流形边。
 *
 * 本文件不 import three、不碰 DOM；坏输入（缺字段/越界/NaN 索引）一律跳过该
 * 三角形，返回 null 或已统计到的部分，不抛异常。
 */

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isNonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0
}

function arrayLength(value) {
  return isRecord(value) && typeof value.length === 'number' ? value.length : -1
}

/** 顶点坐标；越界/非有限数返回 null。 */
export function meshVertexPosition(positions, vertexIndex) {
  const length = arrayLength(positions)
  if (length < 0 || !isNonNegativeInteger(vertexIndex)) return null
  const offset = vertexIndex * 3
  if (offset + 2 >= length) return null
  const point = [
    Number(positions[offset]),
    Number(positions[offset + 1]),
    Number(positions[offset + 2]),
  ]
  return point.every((value) => Number.isFinite(value)) ? point : null
}

/**
 * 网格拓扑：唯一无向边列表 + 计数。
 *
 * 边的 `index` 是**首次出现顺序**（按三角形、按 a-b / b-c / c-a），在文档几何
 * 不变时稳定；子对象选择保存 `edgeIndex + vertexA + vertexB`，高亮优先用端点，
 * 几何被替换时不会画到一条不存在的边上。
 *
 * @param {ArrayLike<number>} positions 扁平 xyz
 * @param {ArrayLike<number>} indices 每 3 个一三角
 * @returns {{vertexCount:number, triangleCount:number, edgeCount:number,
 *   boundaryEdgeCount:number, nonManifoldEdgeCount:number,
 *   edges:Array<{index:number, a:number, b:number, count:number}>}|null}
 */
export function buildMeshTopology(positions, indices) {
  const positionLength = arrayLength(positions)
  const indexLength = arrayLength(indices)
  if (positionLength < 0 || indexLength < 0) return null
  if (positionLength % 3 !== 0 || indexLength % 3 !== 0) return null
  const vertexCount = Math.floor(positionLength / 3)
  const edges = []
  const edgeByKey = new Map()
  let triangleCount = 0

  const addEdge = (a, b) => {
    const low = a < b ? a : b
    const high = a < b ? b : a
    if (low === high) return
    const key = `${low}:${high}`
    const existing = edgeByKey.get(key)
    if (existing !== undefined) {
      existing.count += 1
      // 朝向一致：同一条无向边在两个三角形里方向必须相反；按 `low→high`
      // 出现一次为 forward=1，两次或 0 次都说明朝向不一致（M3 水密判定用）。
      if (a === low) existing.forward += 1
      return
    }
    // `from`/`to` 只在 count===1（边界边）时用于串环；重复出现后不再有向。
    const edge = {
      index: edges.length,
      a: low,
      b: high,
      count: 1,
      forward: a === low ? 1 : 0,
      from: a,
      to: b,
    }
    edgeByKey.set(key, edge)
    edges.push(edge)
  }

  const triangleTotal = Math.floor(indexLength / 3)
  for (let triangle = 0; triangle < triangleTotal; triangle += 1) {
    const a = indices[triangle * 3]
    const b = indices[triangle * 3 + 1]
    const c = indices[triangle * 3 + 2]
    if (
      !isNonNegativeInteger(a) ||
      !isNonNegativeInteger(b) ||
      !isNonNegativeInteger(c) ||
      a >= vertexCount ||
      b >= vertexCount ||
      c >= vertexCount
    ) {
      continue
    }
    addEdge(a, b)
    addEdge(b, c)
    addEdge(c, a)
    triangleCount += 1
  }

  let boundaryEdgeCount = 0
  let nonManifoldEdgeCount = 0
  let oriented = true
  for (const edge of edges) {
    if (edge.count === 1) boundaryEdgeCount += 1
    else if (edge.count >= 3) nonManifoldEdgeCount += 1
    if (edge.count === 2 && edge.forward !== 1) oriented = false
  }
  const manifold = oriented && boundaryEdgeCount === 0 && nonManifoldEdgeCount === 0
  const watertight = manifold && edges.length > 0

  return {
    vertexCount,
    triangleCount,
    edgeCount: edges.length,
    boundaryEdgeCount,
    nonManifoldEdgeCount,
    boundaryLoopCount: countBoundaryLoops(edges),
    // M3/P250：面板“水密”一行 = 每条边恰好 2 面、朝向一致、没有边界边。
    manifold,
    watertight,
    edges,
  }
}

/**
 * 边界边首尾相连的封闭环数（面板“边界环”一行）。
 *
 * 与 `bio-mesh` 的 `extractBoundary` 同一套串环规则：只用只被 1 个三角形使用的
 * 有向边，沿 `to → from` 找下一条；串不回起点的开链（非流形边界）不计入环数，
 * 但仍计入 `boundaryEdgeCount`——两个数字合起来告诉用户"边界有多碎"。
 */
function countBoundaryLoops(edges) {
  const outgoing = new Map()
  const boundary = []
  for (const edge of edges) {
    if (edge.count !== 1) continue
    const index = boundary.length
    boundary.push({ from: edge.from, to: edge.to })
    const list = outgoing.get(edge.from)
    if (list === undefined) outgoing.set(edge.from, [index])
    else list.push(index)
  }
  const used = new Uint8Array(boundary.length)
  let loops = 0
  for (let seed = 0; seed < boundary.length; seed += 1) {
    if (used[seed] === 1) continue
    const first = boundary[seed]
    const start = first.from
    let current = seed
    let closed = false
    while (current !== undefined && used[current] === 0) {
      used[current] = 1
      const edge = boundary[current]
      if (edge.to === start) {
        closed = true
        break
      }
      const candidates = outgoing.get(edge.to) ?? []
      current = candidates.find((candidate) => used[candidate] === 0)
    }
    if (closed) loops += 1
  }
  return loops
}

/** 按顶点对查边索引：三角形边（可能没有 edgeIndex）→ 拓扑稳定索引。 */
export function topologyEdgeIndex(topology, a, b) {
  if (!isRecord(topology) || !Array.isArray(topology.edges)) return undefined
  if (!isNonNegativeInteger(a) || !isNonNegativeInteger(b)) return undefined
  const low = a < b ? a : b
  const high = a < b ? b : a
  for (const edge of topology.edges) {
    if (edge.a === low && edge.b === high) return edge.index
  }
  return undefined
}

/** 单条边的两个端点坐标；坏索引返回 null。 */
export function meshEdgePositions(positions, edge) {
  if (!isRecord(edge)) return null
  const a = meshVertexPosition(positions, edge.a)
  const b = meshVertexPosition(positions, edge.b)
  if (a === null || b === null) return null
  return { a, b }
}

/** 单条边中点（边框选的“边中心”口径）。 */
export function meshEdgeMidpoint(positions, edge) {
  const ends = meshEdgePositions(positions, edge)
  if (ends === null) return null
  return [
    (ends.a[0] + ends.b[0]) / 2,
    (ends.a[1] + ends.b[1]) / 2,
    (ends.a[2] + ends.b[2]) / 2,
  ]
}

/** 三角形三个顶点；越界/坏索引返回 null。 */
export function meshTrianglePositions(positions, indices, triangleIndex) {
  const indexLength = arrayLength(indices)
  if (indexLength < 0 || !isNonNegativeInteger(triangleIndex)) return null
  const start = triangleIndex * 3
  if (start + 2 >= indexLength) return null
  const a = meshVertexPosition(positions, indices[start])
  const b = meshVertexPosition(positions, indices[start + 1])
  const c = meshVertexPosition(positions, indices[start + 2])
  if (a === null || b === null || c === null) return null
  return [a, b, c]
}

/** 三角形重心（面框选的“面中心”口径）。 */
export function meshTriangleCentroid(positions, indices, triangleIndex) {
  const vertices = meshTrianglePositions(positions, indices, triangleIndex)
  if (vertices === null) return null
  return [
    (vertices[0][0] + vertices[1][0] + vertices[2][0]) / 3,
    (vertices[0][1] + vertices[1][1] + vertices[2][1]) / 3,
    (vertices[0][2] + vertices[1][2] + vertices[2][2]) / 3,
  ]
}

/** 点 `point` 到线段 a-b 的最近点；退化线段返回 a。 */
export function closestPointOnSegment(point, a, b) {
  if (!Array.isArray(point) || !Array.isArray(a) || !Array.isArray(b)) return null
  if (point.length < 3 || a.length < 3 || b.length < 3) return null
  const abx = b[0] - a[0]
  const aby = b[1] - a[1]
  const abz = b[2] - a[2]
  const lengthSq = abx * abx + aby * aby + abz * abz
  if (!(lengthSq > 0)) return [a[0], a[1], a[2]]
  let t = ((point[0] - a[0]) * abx + (point[1] - a[1]) * aby + (point[2] - a[2]) * abz) / lengthSq
  t = t < 0 ? 0 : t > 1 ? 1 : t
  return [a[0] + abx * t, a[1] + aby * t, a[2] + abz * t]
}

/**
 * 距离 `point` 最近的网格顶点。
 *
 * @returns {{vertexIndex:number, point:number[], distance:number}|null}
 */
export function nearestMeshVertex(positions, point) {
  if (!Array.isArray(point) || point.length < 3) return null
  const length = arrayLength(positions)
  if (length < 0) return null
  const vertexCount = Math.floor(length / 3)
  let best = null
  for (let index = 0; index < vertexCount; index += 1) {
    const vertex = meshVertexPosition(positions, index)
    if (vertex === null) continue
    const distance = Math.hypot(
      vertex[0] - point[0],
      vertex[1] - point[1],
      vertex[2] - point[2],
    )
    if (!Number.isFinite(distance)) continue
    if (best === null || distance < best.distance) {
      best = { vertexIndex: index, point: vertex, distance }
    }
  }
  return best
}

/**
 * 距离 `point` 最近的网格边（点到线段距离）。
 *
 * @returns {{edgeIndex:number, edge:object, point:number[], distance:number}|null}
 */
export function nearestMeshEdge(positions, topology, point) {
  if (!isRecord(topology) || !Array.isArray(topology.edges)) return null
  if (!Array.isArray(point) || point.length < 3) return null
  let best = null
  for (const edge of topology.edges) {
    const ends = meshEdgePositions(positions, edge)
    if (ends === null) continue
    const closest = closestPointOnSegment(point, ends.a, ends.b)
    if (closest === null) continue
    const distance = Math.hypot(
      closest[0] - point[0],
      closest[1] - point[1],
      closest[2] - point[2],
    )
    if (!Number.isFinite(distance)) continue
    if (best === null || distance < best.distance) {
      best = { edgeIndex: edge.index, edge, point: closest, distance }
    }
  }
  return best
}

/** 子对象类型的显示名（状态栏/面板/命令共用）。 */
export const MESH_SUB_KIND_LABELS = Object.freeze({
  vertex: '顶点',
  edge: '边',
  face: '面',
})

/** 子对象 kind → 显示名；未知返回空串。 */
export function meshSubKindLabel(kind) {
  return MESH_SUB_KIND_LABELS[kind] ?? ''
}
