/**
 * 自动成面：把选中的框架构件看成无向图的边，找 3 / 4 条边的简单环，
 * 取出每个环的端点作为候选面角点。纯函数，不依赖 three / DOM，便于单测。
 *
 * 口径：
 *  - 只看选中的 `kind:'frame'` 构件；面 / 索 / 实体的构件不参与；
 *  - 同一对节点之间有多根框架时按**一条拓扑边**处理，避免同一张面被重复生成；
 *  - 环按节点编号去重。四角面的顶点按几何周边顺序排列（而不是 DFS 的访问
 *    顺序），避免把“蝴蝶结”顺序交给服务端报自交；三角面的三顶点顺序任取
 *    都等价，仍按节点编号排序以得到确定结果；
 *  - 退化环（三点共线 / 四点共线或面积为零）直接过滤，不进入“生成”列表。
 *
 * 返回值里的 `jointIds` 保留节点身份，创建面时直接传 `member.joints`，
 * 因此自动成面会复用原框架的节点，不会另建一套坐标重合的新节点。
 */

import { plateAxes } from './geometry.js'

/** 面积下限的相对口径，与 `surface-quality.ts` 的 `1e-12 × 最长边²` 同量级。 */
const DEGENERATE_AREA_RELATIVE_TOLERANCE = 1e-12

/** 建模平面度容差：与 `surface-quality.ts` 的 `SURFACE_MODELING_PLANARITY_TOLERANCE` 同值。 */
const SURFACE_MODELING_PLANARITY_TOLERANCE = 5e-10

/**
 * 判定"严格垂直于 XY 平面"的阈值。
 *
 * 几何计算总会有浮点误差：一面竖直墙的法向 z 分量可能是 1e-16，而不是数学上的
 * 0。这里与 `plateAxes` 判断"法向竖直"的 `hw > 1e-12` 同量级，避免把竖直面误送进
 * "w 与 +Z 夹角 > 90°"的分支。
 */
const AUTO_SURFACE_VERTICAL_TOLERANCE = 1e-12

/** @param {unknown} value */
function isPoint(value) {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((component) => typeof component === 'number' && Number.isFinite(component))
  )
}

/** @param {unknown} value */
function normalizePoint(value) {
  return isPoint(value) ? [value[0], value[1], value[2]] : undefined
}

function cross(left, right) {
  return [
    left[1] * right[2] - left[2] * right[1],
    left[2] * right[0] - left[0] * right[2],
    left[0] * right[1] - left[1] * right[0],
  ]
}

function dot(left, right) {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2]
}

function lengthOf(vector) {
  return Math.hypot(vector[0], vector[1], vector[2])
}

function subtract(left, right) {
  return [left[0] - right[0], left[1] - right[1], left[2] - right[2]]
}

function normalize(vector) {
  const length = lengthOf(vector)
  if (!(length > 0)) return undefined
  return [vector[0] / length, vector[1] / length, vector[2] / length]
}

/** 折线（含闭合）的 2×面积向量；Newell 法对非共面四边形也能给出平均法向。 */
function polygonAreaVector(points) {
  const vector = [0, 0, 0]
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    const next = points[(index + 1) % points.length]
    vector[0] += (current[1] - next[1]) * (current[2] + next[2])
    vector[1] += (current[2] - next[2]) * (current[0] + next[0])
    vector[2] += (current[0] - next[0]) * (current[1] + next[1])
  }
  return vector
}

function maxEdgeLength(points) {
  let longest = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    const next = points[(index + 1) % points.length]
    longest = Math.max(longest, lengthOf(subtract(current, next)))
  }
  return longest
}

/** 面积为零 / 共线 / 长度为零的环画不成面；与服务端一样相对最长边判退化。 */
function hasSurfaceArea(points) {
  const longest = maxEdgeLength(points)
  if (!(longest > 0)) return false
  const doubleArea = lengthOf(polygonAreaVector(points))
  return Number.isFinite(doubleArea) && doubleArea > DEGENERATE_AREA_RELATIVE_TOLERANCE * longest * longest
}

/** 节点集合键（与顶点顺序无关），用于查重已有面 / 重复候选。 */
function faceNodeKey(jointIds) {
  return [...jointIds].sort((left, right) => left - right).join(',')
}

/** 文档里已经存在的面构件节点集（自动成面不能重复生成同一张面）。 */
function existingSurfaceNodeSets(document) {
  const sets = new Set()
  const members = Array.isArray(document?.members) ? document.members : []
  for (const member of members) {
    if (member === null || typeof member !== 'object') continue
    if (member.kind !== 'surface') continue
    const joints = Array.isArray(member.joints) ? member.joints : []
    if (joints.length < 3) continue
    sets.add(faceNodeKey(joints))
  }
  return sets
}

/**
 * 四角面平面度（与 `surface-quality.ts` / 内核同式）：
 * `e1 = normalize(p2−p1)`、`e3 = normalize((p3−p1)×(p4−p2))`，
 * `|e1·e3| ≤ 5e-10` 才算共面。
 */
function isCoplanarQuad(points) {
  if (!Array.isArray(points) || points.length !== 4) return true
  const [p1, p2, p3, p4] = points
  const edge = subtract(p2, p1)
  const edgeLength = lengthOf(edge)
  if (!(edgeLength > 0)) return false
  const e1 = [edge[0] / edgeLength, edge[1] / edgeLength, edge[2] / edgeLength]
  const normal = cross(subtract(p3, p1), subtract(p4, p2))
  const normalLength = lengthOf(normal)
  if (!(normalLength > 0)) return false
  const e3 = [normal[0] / normalLength, normal[1] / normalLength, normal[2] / normalLength]
  return Math.abs(dot(e1, e3)) <= SURFACE_MODELING_PLANARITY_TOLERANCE
}

function orientation2d(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

function onSegment2d(a, b, q, epsilon) {
  return (
    q[0] >= Math.min(a[0], b[0]) - epsilon &&
    q[0] <= Math.max(a[0], b[0]) + epsilon &&
    q[1] >= Math.min(a[1], b[1]) - epsilon &&
    q[1] <= Math.max(a[1], b[1]) + epsilon
  )
}

function segmentsIntersect2d(a, b, c, d, lengthEpsilon, crossEpsilon) {
  const o1 = orientation2d(a, b, c)
  const o2 = orientation2d(a, b, d)
  const o3 = orientation2d(c, d, a)
  const o4 = orientation2d(c, d, b)
  if (o1 * o2 < 0 && o3 * o4 < 0) return true
  if (Math.abs(o1) <= crossEpsilon && onSegment2d(a, b, c, lengthEpsilon)) return true
  if (Math.abs(o2) <= crossEpsilon && onSegment2d(a, b, d, lengthEpsilon)) return true
  if (Math.abs(o3) <= crossEpsilon && onSegment2d(c, d, a, lengthEpsilon)) return true
  if (Math.abs(o4) <= crossEpsilon && onSegment2d(c, d, b, lengthEpsilon)) return true
  return false
}

/**
 * 四边形按当前顶点顺序是否自交（蝴蝶结）。
 *
 * 投影到稳健法向的主平面，检查两条非相邻边；与 `surface-quality.ts`
 * `selfIntersects` 同一做法，容差按最长边缩放。
 */
function quadSelfIntersects(points, normal) {
  if (!Array.isArray(points) || points.length !== 4) return false
  if (normal === undefined) return false
  const normalLength = lengthOf(normal)
  if (!(normalLength > 0)) return false
  const abs = [Math.abs(normal[0]), Math.abs(normal[1]), Math.abs(normal[2])]
  const drop = abs[0] >= abs[1] && abs[0] >= abs[2] ? 0 : abs[1] >= abs[2] ? 1 : 2
  const axisA = drop === 0 ? 1 : 0
  const axisB = drop === 2 ? 1 : 2
  const projected = points.map((point) => [point[axisA], point[axisB]])
  const longest = maxEdgeLength(points)
  const lengthEpsilon = 1e-12 * longest
  const crossEpsilon = 1e-12 * longest * longest
  for (let i = 0; i < 4; i += 1) {
    const a1 = projected[i]
    const a2 = projected[(i + 1) % 4]
    for (let j = i + 1; j < 4; j += 1) {
      if (j === i + 1 || (i === 0 && j === 3)) continue
      const b1 = projected[j]
      const b2 = projected[(j + 1) % 4]
      if (segmentsIntersect2d(a1, a2, b1, b2, lengthEpsilon, crossEpsilon)) return true
    }
  }
  return false
}

/**
 * 取四点所在平面的一个确定法向。
 *
 * 从四个三点组合里选面积最大者；面积并列时按三个节点 id 的字典序选第一个，
 * 这样同一组四个节点无论由哪个 DFS 环先发现，排序结果都一致。法向只用
 * 排序后的三点叉积，不依赖传入环的绕向。
 */
function bestFitNormal(entries) {
  let best
  for (let first = 0; first < entries.length; first += 1) {
    for (let second = first + 1; second < entries.length; second += 1) {
      for (let third = second + 1; third < entries.length; third += 1) {
        const a = entries[first].point
        const b = entries[second].point
        const c = entries[third].point
        const normal = cross(subtract(b, a), subtract(c, a))
        const area = lengthOf(normal)
        if (best === undefined || area > best.area + 1e-15) {
          best = { area, normal, ids: [entries[first].id, entries[second].id, entries[third].id] }
        } else if (Math.abs(area - best.area) <= 1e-15) {
          const ids = [entries[first].id, entries[second].id, entries[third].id]
          const current = best.ids
          if (
            ids[0] < current[0] ||
            (ids[0] === current[0] && (ids[1] < current[1] || (ids[1] === current[1] && ids[2] < current[2])))
          ) {
            best = { area, normal, ids }
          }
        }
      }
    }
  }
  if (best === undefined || !(best.area > 0)) return undefined
  return best.normal
}

/**
 * 四角面按平面上的极角排序；返回从最小节点 id 开始的周边顺序。
 * 没有法向（四点共线）时返回 `undefined`，由调用方跳过。
 */
function orderQuadVertices(entries) {
  const sortedEntries = [...entries].sort((left, right) => left.id - right.id)
  const normal = bestFitNormal(sortedEntries)
  if (normal === undefined) return undefined
  const unitNormal = normalize(normal)
  if (unitNormal === undefined) return undefined

  // 优先保留简单环的拓扑序：DFS 找到的环本身不自交时就是合法周边顺序，
  // 直接按最小节点旋转输出。凹四边形的质心可能落在面外，按质心极角排序
  // 会把合法环错误连线（蝴蝶结）；只有拓扑序自交时才退回极角排序。
  const startIndex = entries.findIndex((entry) => entry.id === sortedEntries[0].id)
  const rotated =
    startIndex <= 0 ? [...entries] : [...entries.slice(startIndex), ...entries.slice(0, startIndex)]
  if (!quadSelfIntersects(rotated.map((entry) => entry.point), normal)) {
    return rotated.map((entry) => entry.id)
  }

  // 选一个与法向最不平行的参考轴构造平面基（避免叉积退化）。
  const axes = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ]
  const reference = axes.reduce((bestAxis, axis) =>
    Math.abs(dot(axis, unitNormal)) < Math.abs(dot(bestAxis, unitNormal)) ? axis : bestAxis,
  )
  const u = normalize(cross(unitNormal, reference))
  if (u === undefined) return undefined
  const v = normalize(cross(unitNormal, u))
  if (v === undefined) return undefined

  const centroid = sortedEntries.reduce(
    (sum, entry) => [
      sum[0] + entry.point[0] / sortedEntries.length,
      sum[1] + entry.point[1] / sortedEntries.length,
      sum[2] + entry.point[2] / sortedEntries.length,
    ],
    [0, 0, 0],
  )
  const ordered = sortedEntries
    .map((entry) => {
      const relative = subtract(entry.point, centroid)
      const x = dot(relative, u)
      const y = dot(relative, v)
      return { ...entry, angle: Math.atan2(y, x) }
    })
    .sort((left, right) => {
      if (Math.abs(left.angle - right.angle) > 1e-12) return left.angle - right.angle
      return left.id - right.id
    })
  const angularStart = ordered.findIndex((entry) => entry.id === sortedEntries[0].id)
  const angularRotated =
    angularStart <= 0
      ? ordered
      : [...ordered.slice(angularStart), ...ordered.slice(0, angularStart)]
  return angularRotated.map((entry) => entry.id)
}

/**
 * 枚举长度为 3 / 4 的简单环；每个环只从最小节点出发，并排除反向重复。
 * 邻接表按节点 id 排序，保证结果顺序确定。
 */
function findCycles(adjacency, edgeCount) {
  // 从 start 走 `edgeCount - 1` 条边后，再用最后一条边闭合成环。
  const targetDepth = edgeCount - 1
  const vertices = [...adjacency.keys()].sort((left, right) => left - right)
  const cycles = []
  for (const start of vertices) {
    const path = [start]
    const visited = new Set([start])
    const walk = (current, depth) => {
      if (depth === targetDepth) {
        const neighbors = adjacency.get(current)
        if (
          neighbors !== undefined &&
          neighbors.includes(start) &&
          path[1] < path[path.length - 1]
        ) {
          cycles.push([...path])
        }
        return
      }
      for (const next of adjacency.get(current) ?? []) {
        if (next <= start || visited.has(next)) continue
        visited.add(next)
        path.push(next)
        walk(next, depth + 1)
        path.pop()
        visited.delete(next)
      }
    }
    walk(start, 0)
  }
  return cycles
}

/** 把选中构件解析成“节点 id ↔ 坐标”与唯一的无向边。 */
function buildFrameGraph(document, selectedMemberIds) {
  const joints = new Map()
  const sourceJoints = Array.isArray(document?.joints) ? document.joints : []
  for (const joint of sourceJoints) {
    if (joint === null || typeof joint !== 'object') continue
    const id = joint.id
    const point = normalizePoint(joint.coords)
    if (!Number.isFinite(id) || point === undefined || joints.has(id)) continue
    joints.set(id, point)
  }

  const selected =
    selectedMemberIds instanceof Set
      ? selectedMemberIds
      : selectedMemberIds !== null &&
          selectedMemberIds !== undefined &&
          typeof selectedMemberIds[Symbol.iterator] === 'function'
        ? new Set(selectedMemberIds)
        : new Set()
  const members = Array.isArray(document?.members) ? document.members : []
  const adjacency = new Map()
  const seenEdges = new Set()
  let frameCount = 0
  const ensureVertex = (id) => {
    if (!adjacency.has(id)) adjacency.set(id, [])
    return id
  }
  for (const member of members) {
    if (member === null || typeof member !== 'object' || !selected.has(member.id)) continue
    if (member.kind !== 'frame') continue
    const endpoints = Array.isArray(member.joints) ? member.joints : []
    if (endpoints.length !== 2) continue
    const [left, right] = endpoints
    if (left === right || !joints.has(left) || !joints.has(right)) continue
    frameCount += 1
    const low = Math.min(left, right)
    const high = Math.max(left, right)
    const edgeKey = `${low}:${high}`
    if (seenEdges.has(edgeKey)) continue
    seenEdges.add(edgeKey)
    ensureVertex(low)
    ensureVertex(high)
    adjacency.get(low).push(high)
    adjacency.get(high).push(low)
  }
  for (const [vertex, neighbors] of adjacency) {
    neighbors.sort((left, right) => left - right)
    // 图是简单图；这里仍去重，避免外部传入重复边时产生重复遍历。
    adjacency.set(vertex, [...new Set(neighbors)])
  }
  return { joints, adjacency, frameCount, edgeCount: seenEdges.size }
}

/**
 * 选出可作为面的候选环。
 *
 * @param {{joints?: unknown, members?: unknown}} document 当前结构文档（v8）
 * @param {Iterable<number>|Set<number>} selectedMemberIds 当前选择集里的构件 id
 * @returns {{
 *   selectedFrameCount: number,
 *   edgeCount: number,
 *   candidates: Array<{shape:'triangle'|'quad', jointIds:number[], points:number[][]}>,
 * }}
 */
export function findAutoSurfaceCandidates(document, selectedMemberIds) {
  const { joints, adjacency, frameCount, edgeCount } = buildFrameGraph(
    document,
    selectedMemberIds,
  )
  const triangles = findCycles(adjacency, 3)
  const quads = findCycles(adjacency, 4)
  const candidates = []
  const seenFaces = new Set()
  const existingSurfaces = existingSurfaceNodeSets(document)

  for (const cycle of triangles) {
    const jointIds = [...cycle].sort((left, right) => left - right)
    if (existingSurfaces.has(faceNodeKey(jointIds))) continue
    const points = jointIds.map((id) => joints.get(id))
    if (!hasSurfaceArea(points)) continue
    const key = `3:${jointIds.join(',')}`
    if (seenFaces.has(key)) continue
    seenFaces.add(key)
    candidates.push({
      shape: 'triangle',
      jointIds,
      points: points.map((point) => [...point]),
    })
  }

  for (const cycle of quads) {
    if (existingSurfaces.has(faceNodeKey(cycle))) continue
    const entries = cycle.map((id) => ({ id, point: joints.get(id) }))
    const jointIds = orderQuadVertices(entries)
    if (jointIds === undefined) continue
    const points = jointIds.map((id) => joints.get(id))
    // 建模入口必须能过 `surface-quality.ts` 的平面度与自交判定；否则一次
    // `batch-create` 会被整批拒绝（一张坏面连累全部候选）。
    if (!isCoplanarQuad(points)) continue
    const normal = bestFitNormal([...entries].sort((left, right) => left.id - right.id))
    if (normal === undefined || quadSelfIntersects(points, normal)) continue
    if (!hasSurfaceArea(points)) continue
    // 同一组四个节点可能有多个 4 环（含对角线时尤其明显）；最终生成的是同一张
    // 几何面，按节点集合去重，不让用户拿到叠在一起的重复面。
    const key = `4:${[...jointIds].sort((left, right) => left - right).join(',')}`
    if (seenFaces.has(key)) continue
    seenFaces.add(key)
    candidates.push({
      shape: 'quad',
      jointIds,
      points: points.map((point) => [...point]),
    })
  }

  candidates.sort((left, right) => {
    if (left.jointIds.length !== right.jointIds.length) {
      return left.jointIds.length - right.jointIds.length
    }
    for (let index = 0; index < left.jointIds.length; index += 1) {
      if (left.jointIds[index] !== right.jointIds[index]) {
        return left.jointIds[index] - right.jointIds[index]
      }
    }
    return 0
  })

  return {
    selectedFrameCount: frameCount,
    edgeCount,
    candidates,
  }
}

/**
 * 自动成面候选里，哪些面创建后需要反转局部轴。
 *
 * 规则（与用户裁决一致）：
 *  - 非竖直面：局部轴 w 与 +Z 的夹角 > 90°（`w_z < 0`）时反转，使 w 朝上；
 *  - 严格垂直于 XY 平面（`|w_z| <= 1e-12`）：w 为水平方向，反转使 `w_x >= 0`，
 *    即尽可能朝 +X；
 *  - 竖直面的 `w_x` 恰好为 0（法向沿 ±Y）时，两个方向与 X 的夹角都是 90°；
 *    这里按字面保持原绕序，不额外引入未指定的 Y 方向偏好。
 *
 * 检查用的是与视口 / 内核相同的 `plateAxes`，因此它算出的 w 就是面创建后的局部轴。
 * 返回候选索引（而不是 id）；调用方在拿到批量生成返回的 ids 后按同一下标映射。
 *
 * @param {ReadonlyArray<{points?: unknown}>} candidates
 * @param {number} [tolerance]
 * @returns {number[]}
 */
export function autoSurfaceReversalIndices(
  candidates,
  tolerance = AUTO_SURFACE_VERTICAL_TOLERANCE,
) {
  if (!Array.isArray(candidates)) return []
  const epsilon =
    typeof tolerance === 'number' && Number.isFinite(tolerance) && tolerance >= 0
      ? tolerance
      : AUTO_SURFACE_VERTICAL_TOLERANCE
  const indices = []
  for (let index = 0; index < candidates.length; index += 1) {
    const points = candidates[index]?.points
    if (!Array.isArray(points)) continue
    const axes = plateAxes(points)
    if (axes === null) continue
    const [wx, , wz] = axes.w
    const vertical = Math.abs(wz) <= epsilon
    const needsReverse = vertical ? wx < -epsilon : wz < -epsilon
    if (needsReverse) indices.push(index)
  }
  return indices
}
