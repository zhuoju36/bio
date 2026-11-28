/**
 * 网格修复纯函数：焊接顶点、去退化三角形、统一朝向、压缩顶点。
 *
 * 这些函数是**可组合的纯函数**，不依赖 wasm；内核适配层负责决定调用顺序。
 * v1 的修复边界（与 roadmap M5 对齐）：
 *
 *  - **焊接**：按位置合并重复顶点（STL / 按面展开网格进布尔前必须做）；
 *  - **去退化**：删除重复索引与零面积三角形；
 *  - **朝向**：按共享边把连通分量翻成一致朝向，闭合分量再按有向体积定向到外侧；
 *  - **孔洞**：只**统计**边界边，不自动补面（补洞需要额外三角化策略，M5b）。
 */

import { computeVertexNormals, countBoundaryEdges, countNonManifoldEdges, isManifold } from './geometry.ts'
import type { MeshData } from './types.ts'

/** 焊接结果。 */
export interface WeldResult {
  readonly mesh: MeshData
  /** 被合并掉的顶点数（原顶点数 − 焊接后顶点数）。 */
  readonly mergedVertices: number
}

/** 去退化结果。 */
export interface DegenerateResult {
  readonly mesh: MeshData
  readonly removedTriangles: number
}

/** 朝向结果。 */
export interface OrientResult {
  readonly mesh: MeshData
  readonly flippedTriangles: number
  /** 非流形边导致的朝向约束冲突；为 `true` 时朝向无法完全统一。 */
  readonly consistent: boolean
}

/** 修复统计。 */
export interface RepairStats {
  readonly weldedVertices: number
  readonly removedTriangles: number
  readonly flippedTriangles: number
  readonly boundaryEdges: number
  readonly nonManifoldEdges: number
  readonly manifold: boolean
}

/** 修复结果。 */
export interface RepairMeshResult {
  readonly mesh: MeshData
  readonly stats: RepairStats
}

/** 深拷贝网格（含边线数组），避免调用方改到内核会话里的数据。 */
export function cloneMesh(mesh: MeshData): MeshData {
  return {
    positions: new Float32Array(mesh.positions),
    normals: new Float32Array(mesh.normals),
    indices: new Uint32Array(mesh.indices),
    faceOfTriangle: new Uint32Array(mesh.faceOfTriangle),
    edges: mesh.edges.map((edge) => {
      const points = new Float32Array(edge.points)
      if (edge.faceIds === undefined) return { points }
      return { points, faceIds: new Uint32Array(edge.faceIds) }
    }),
  }
}

/**
 * 按位置焊接顶点。
 *
 * `tolerance <= 0`（缺省）按 Float32 的精确值合并；`> 0` 时按网格量化合并。
 * 量化的已知边界：两个点恰好落在栅格两侧时不会合并——这是刻意选择，宁可留
 * 重复点让 `isManifold` 报出来，也不要把不同点误焊成一个。
 */
export function weldVertices(mesh: MeshData, tolerance = 0): WeldResult {
  const vertexCount = Math.floor(mesh.positions.length / 3)
  const remap = new Uint32Array(vertexCount)
  const keyToNew = new Map<string, number>()
  const newPositions: number[] = []
  const newNormals: number[] = []
  let mergedVertices = 0

  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const x = mesh.positions[vertex * 3] ?? Number.NaN
    const y = mesh.positions[vertex * 3 + 1] ?? Number.NaN
    const z = mesh.positions[vertex * 3 + 2] ?? Number.NaN
    const key = positionKey(x, y, z, tolerance)
    const existing = keyToNew.get(key)
    if (existing !== undefined) {
      remap[vertex] = existing
      mergedVertices += 1
      continue
    }
    const next = newPositions.length / 3
    keyToNew.set(key, next)
    remap[vertex] = next
    newPositions.push(x, y, z)
    newNormals.push(
      mesh.normals[vertex * 3] ?? 0,
      mesh.normals[vertex * 3 + 1] ?? 0,
      mesh.normals[vertex * 3 + 2] ?? 1,
    )
  }

  const indices = new Uint32Array(mesh.indices.length)
  for (let index = 0; index < mesh.indices.length; index += 1) {
    indices[index] = remap[mesh.indices[index] ?? 0] ?? 0
  }
  return {
    mesh: {
      positions: new Float32Array(newPositions),
      normals: new Float32Array(newNormals),
      indices,
      faceOfTriangle: new Uint32Array(mesh.faceOfTriangle),
      edges: mesh.edges,
    },
    mergedVertices,
  }
}

function positionKey(x: number, y: number, z: number, tolerance: number): string {
  if (!Number.isFinite(tolerance) || tolerance <= 0) return `${x}|${y}|${z}`
  return `${Math.round(x / tolerance)}|${Math.round(y / tolerance)}|${Math.round(z / tolerance)}`
}

/**
 * 删除退化三角形。
 *
 * 判据（任一满足即删）：
 *  - 三个顶点下标有重复；
 *  - 面积 `<= minArea`（缺省 0，只删严格零面积）。
 *
 * 注意：**先焊接再去退化**。未焊接的按面展开网格里重复位置不是重复索引，
 * 面积也不为 0，本函数不会误删。
 */
export function removeDegenerateTriangles(mesh: MeshData, minArea = 0): DegenerateResult {
  const threshold = Number.isFinite(minArea) && minArea > 0 ? minArea : 0
  const keptIndices: number[] = []
  const keptFaces: number[] = []
  const triangleCount = Math.floor(mesh.indices.length / 3)
  let removedTriangles = 0

  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const ia = mesh.indices[triangle * 3] ?? 0
    const ib = mesh.indices[triangle * 3 + 1] ?? 0
    const ic = mesh.indices[triangle * 3 + 2] ?? 0
    if (ia === ib || ib === ic || ia === ic) {
      removedTriangles += 1
      continue
    }
    if (triangleArea(mesh.positions, ia, ib, ic) <= threshold) {
      removedTriangles += 1
      continue
    }
    keptIndices.push(ia, ib, ic)
    keptFaces.push(mesh.faceOfTriangle[triangle] ?? 0)
  }

  return {
    mesh: {
      positions: mesh.positions,
      normals: mesh.normals,
      indices: new Uint32Array(keptIndices),
      faceOfTriangle: new Uint32Array(keptFaces),
      edges: mesh.edges,
    },
    removedTriangles,
  }
}

function triangleArea(positions: Float32Array, ia: number, ib: number, ic: number): number {
  const ax = positions[ia * 3]
  const ay = positions[ia * 3 + 1]
  const az = positions[ia * 3 + 2]
  const bx = positions[ib * 3]
  const by = positions[ib * 3 + 1]
  const bz = positions[ib * 3 + 2]
  const cx = positions[ic * 3]
  const cy = positions[ic * 3 + 1]
  const cz = positions[ic * 3 + 2]
  if (
    ax === undefined ||
    ay === undefined ||
    az === undefined ||
    bx === undefined ||
    by === undefined ||
    bz === undefined ||
    cx === undefined ||
    cy === undefined ||
    cz === undefined
  ) {
    return 0
  }
  const ux = bx - ax
  const uy = by - ay
  const uz = bz - az
  const vx = cx - ax
  const vy = cy - ay
  const vz = cz - az
  return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2
}

/**
 * 统一三角形朝向，并把闭合分量翻到外侧。
 *
 * 步骤：
 *  1. 用共享边建三角形邻接（只处理恰好 2 个面的边）；同一有向边出现两次
 *     表示两个面朝向相反，BFS 时据此决定是否翻转邻居；
 *  2. 每个连通分量按有向体积定向：闭合分量体积为负则整体翻转；
 *  3. 非流形边（3+ 面）不建立邻接，返回 `consistent=false`。
 *
 * 开放分量（有边界边）不按体积定向——有向体积对开放网格没有意义。
 */
export function orientTriangles(mesh: MeshData): OrientResult {
  const triangleCount = Math.floor(mesh.indices.length / 3)
  const indices = new Uint32Array(mesh.indices)
  const edgeMap = new Map<string, { triangle: number; forward: boolean }[]>()

  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const ia = indices[triangle * 3] ?? 0
    const ib = indices[triangle * 3 + 1] ?? 0
    const ic = indices[triangle * 3 + 2] ?? 0
    addEdgeUse(edgeMap, ia, ib, triangle)
    addEdgeUse(edgeMap, ib, ic, triangle)
    addEdgeUse(edgeMap, ic, ia, triangle)
  }

  /** 邻接关系：`翻转邻居 = 当前翻转 XOR sameDirection`。 */
  const adjacency: { triangle: number; sameDirection: boolean }[][] = Array.from(
    { length: triangleCount },
    () => [],
  )
  let consistent = true
  for (const uses of edgeMap.values()) {
    if (uses.length === 2) {
      const first = uses[0]
      const second = uses[1]
      if (first === undefined || second === undefined) continue
      adjacency[first.triangle]?.push({
        triangle: second.triangle,
        sameDirection: first.forward === second.forward,
      })
      adjacency[second.triangle]?.push({
        triangle: first.triangle,
        sameDirection: first.forward === second.forward,
      })
    } else if (uses.length > 2) {
      consistent = false
    }
  }

  // 0 = 未访问，1 = 保持，2 = 翻转。
  const state = new Uint8Array(triangleCount)
  const components: number[][] = []

  for (let seed = 0; seed < triangleCount; seed += 1) {
    if (state[seed] !== 0) continue
    const component: number[] = []
    state[seed] = 1
    const queue = [seed]
    while (queue.length > 0) {
      const current = queue.pop()
      if (current === undefined) continue
      component.push(current)
      const currentState = state[current] ?? 1
      for (const neighbour of adjacency[current] ?? []) {
        const expected = neighbour.sameDirection
          ? currentState === 1
            ? 2
            : 1
          : currentState
        const existing = state[neighbour.triangle] ?? 0
        if (existing === 0) {
          state[neighbour.triangle] = expected
          queue.push(neighbour.triangle)
        } else if (existing !== expected) {
          consistent = false
        }
      }
    }
    components.push(component)
  }

  let flippedTriangles = 0

  // 先按邻接约束翻转。
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    if ((state[triangle] ?? 1) === 2) {
      swapTriangle(indices, triangle)
      flippedTriangles += 1
    }
  }

  // 闭合分量按有向体积定向到外侧。
  for (const component of components) {
    if (!isClosedComponent(indices, edgeMap, component)) continue
    let volume = 0
    for (const triangle of component) {
      volume += signedTriangleVolume(mesh.positions, indices, triangle)
    }
    if (Number.isFinite(volume) && volume < 0) {
      for (const triangle of component) {
        swapTriangle(indices, triangle)
        flippedTriangles += 1
      }
    }
  }

  return {
    mesh: {
      positions: mesh.positions,
      normals: computeVertexNormals(mesh.positions, indices),
      indices,
      faceOfTriangle: new Uint32Array(mesh.faceOfTriangle),
      edges: mesh.edges,
    },
    flippedTriangles,
    consistent,
  }
}

function addEdgeUse(
  edgeMap: Map<string, { triangle: number; forward: boolean }[]>,
  from: number,
  to: number,
  triangle: number,
): void {
  if (from === to) return
  const key = from < to ? `${from}:${to}` : `${to}:${from}`
  const uses = edgeMap.get(key) ?? []
  uses.push({ triangle, forward: from < to })
  edgeMap.set(key, uses)
}

function swapTriangle(indices: Uint32Array, triangle: number): void {
  const first = indices[triangle * 3 + 1]
  const second = indices[triangle * 3 + 2]
  if (first === undefined || second === undefined) return
  indices[triangle * 3 + 1] = second
  indices[triangle * 3 + 2] = first
}

function isClosedComponent(
  indices: Uint32Array,
  edgeMap: Map<string, { triangle: number; forward: boolean }[]>,
  component: readonly number[],
): boolean {
  const inComponent = new Set(component)
  let closed = true
  for (let triangle = 0; triangle < indices.length / 3; triangle += 1) {
    if (!inComponent.has(triangle)) continue
    const ia = indices[triangle * 3] ?? 0
    const ib = indices[triangle * 3 + 1] ?? 0
    const ic = indices[triangle * 3 + 2] ?? 0
    for (const [from, to] of [
      [ia, ib],
      [ib, ic],
      [ic, ia],
    ] as const) {
      if (from === to) {
        closed = false
        continue
      }
      const key = from < to ? `${from}:${to}` : `${to}:${from}`
      const uses = edgeMap.get(key)
      if (uses === undefined || uses.length !== 2) closed = false
    }
  }
  return closed
}

function signedTriangleVolume(
  positions: Float32Array,
  indices: Uint32Array,
  triangle: number,
): number {
  const ia = indices[triangle * 3] ?? 0
  const ib = indices[triangle * 3 + 1] ?? 0
  const ic = indices[triangle * 3 + 2] ?? 0
  const ax = positions[ia * 3]
  const ay = positions[ia * 3 + 1]
  const az = positions[ia * 3 + 2]
  const bx = positions[ib * 3]
  const by = positions[ib * 3 + 1]
  const bz = positions[ib * 3 + 2]
  const cx = positions[ic * 3]
  const cy = positions[ic * 3 + 1]
  const cz = positions[ic * 3 + 2]
  if (
    ax === undefined ||
    ay === undefined ||
    az === undefined ||
    bx === undefined ||
    by === undefined ||
    bz === undefined ||
    cx === undefined ||
    cy === undefined ||
    cz === undefined
  ) {
    return 0
  }
  return (
    ax * (by * cz - bz * cy) -
    ay * (bx * cz - bz * cx) +
    az * (bx * cy - by * cx)
  ) / 6
}

/**
 * 压缩顶点：删除未被三角形引用的顶点，并重映射索引。
 *
 * 减面/布尔之后顶点数组里常有大量孤立点；不压缩会让 `vertexCount` 与显存
 * 占用虚高。`edges` 是独立折线，不随压缩重映射。
 */
export function compactMesh(mesh: MeshData): MeshData {
  const vertexCount = Math.floor(mesh.positions.length / 3)
  const used = new Int32Array(vertexCount).fill(-1)
  for (let index = 0; index < mesh.indices.length; index += 1) {
    const vertex = mesh.indices[index]
    if (vertex !== undefined && vertex < vertexCount) used[vertex] = 0
  }
  const positions: number[] = []
  const normals: number[] = []
  const remap = new Int32Array(vertexCount).fill(-1)
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    if (used[vertex] === -1) continue
    const next = positions.length / 3
    remap[vertex] = next
    positions.push(
      mesh.positions[vertex * 3] ?? 0,
      mesh.positions[vertex * 3 + 1] ?? 0,
      mesh.positions[vertex * 3 + 2] ?? 0,
    )
    normals.push(
      mesh.normals[vertex * 3] ?? 0,
      mesh.normals[vertex * 3 + 1] ?? 0,
      mesh.normals[vertex * 3 + 2] ?? 1,
    )
  }
  const indices = new Uint32Array(mesh.indices.length)
  for (let index = 0; index < mesh.indices.length; index += 1) {
    indices[index] = remap[mesh.indices[index] ?? 0] ?? 0
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices,
    faceOfTriangle: new Uint32Array(mesh.faceOfTriangle),
    edges: mesh.edges,
  }
}

/**
 * 一次修复：焊接 → 去退化 → 统一朝向 → 统计边界/非流形边。
 *
 * 返回值是新网格，源网格不变。孔洞不补（只报 `boundaryEdges`）。
 */
export function repairMesh(mesh: MeshData): RepairMeshResult {
  const welded = weldVertices(mesh)
  const deduped = removeDegenerateTriangles(welded.mesh)
  const oriented = orientTriangles(deduped.mesh)
  return {
    mesh: oriented.mesh,
    stats: {
      weldedVertices: welded.mergedVertices,
      removedTriangles: deduped.removedTriangles,
      flippedTriangles: oriented.flippedTriangles,
      boundaryEdges: countBoundaryEdges(oriented.mesh),
      nonManifoldEdges: countNonManifoldEdges(oriented.mesh),
      manifold: isManifold(oriented.mesh),
    },
  }
}
