/**
 * 网格几何纯函数：包围盒、面积、有向体积、法线与流形判定。
 *
 * 这些函数不依赖内核，所以能在浏览器、单测与验收脚本里复用，也用来**独立复核**
 * 内核返回的数字（"内核说体积 0.5"要能被纯函数再算一遍）。
 *
 * 数值约定：
 * - 坐标单位米；体积/面积是离散三角网格上的值，不是 B-Rep 精确积分；
 * - 退化三角形面积 0、体积贡献 0，不产生 NaN；
 * - `computeVolume` 是**有向**体积：只有"闭合 + 朝向一致 + 外向"的网格才等于
 *   实体体积；调用方要实体体积时先做 `isManifold` 判断。
 */

import type { MeshBounds, MeshWatertightCheck, Vec3 } from './types.ts'

/** 判断有限数（排除 NaN / ±Infinity）。 */
export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * 扁平坐标数组的包围盒。
 *
 * 空数组 / 长度不是 3 的倍数 / 含非有限数时返回 `null`——静默返回全 0 盒会让
 * 调用方把"没数据"当成"原点处一个点"。
 */
export function computeBounds(mesh: {
  readonly positions: ArrayLike<number>
}): MeshBounds | null {
  const points = mesh.positions
  if (points.length === 0 || points.length % 3 !== 0) return null
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (let index = 0; index < points.length; index += 3) {
    const x = points[index]
    const y = points[index + 1]
    const z = points[index + 2]
    if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) return null
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
}

/** 三角形面积；索引非法 / 非有限坐标时按 0 处理（不抛）。 */
export function computeTriangleArea(
  positions: ArrayLike<number>,
  ia: number,
  ib: number,
  ic: number,
): number {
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
    !isFiniteNumber(ax) ||
    !isFiniteNumber(ay) ||
    !isFiniteNumber(az) ||
    !isFiniteNumber(bx) ||
    !isFiniteNumber(by) ||
    !isFiniteNumber(bz) ||
    !isFiniteNumber(cx) ||
    !isFiniteNumber(cy) ||
    !isFiniteNumber(cz)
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

/** 表面积（平方米）。 */
export function computeArea(mesh: {
  readonly positions: ArrayLike<number>
  readonly indices: ArrayLike<number>
}): number {
  let area = 0
  const triangleCount = Math.floor(mesh.indices.length / 3)
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const ia = mesh.indices[triangle * 3]
    const ib = mesh.indices[triangle * 3 + 1]
    const ic = mesh.indices[triangle * 3 + 2]
    if (ia === undefined || ib === undefined || ic === undefined) continue
    area += computeTriangleArea(mesh.positions, ia, ib, ic)
  }
  return area
}

/**
 * 有向体积（立方米）：`Σ a · (b × c) / 6`。
 *
 * 闭合且外向的网格为正；朝内为负。非闭合网格的值没有几何意义，调用方应先
 * `isManifold`。索引越界 / 非有限坐标按 0 贡献处理（不抛）。
 */
export function computeVolume(mesh: {
  readonly positions: ArrayLike<number>
  readonly indices: ArrayLike<number>
}): number {
  let volume = 0
  const triangleCount = Math.floor(mesh.indices.length / 3)
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const ia = mesh.indices[triangle * 3]
    const ib = mesh.indices[triangle * 3 + 1]
    const ic = mesh.indices[triangle * 3 + 2]
    if (ia === undefined || ib === undefined || ic === undefined) continue
    const ax = mesh.positions[ia * 3]
    const ay = mesh.positions[ia * 3 + 1]
    const az = mesh.positions[ia * 3 + 2]
    const bx = mesh.positions[ib * 3]
    const by = mesh.positions[ib * 3 + 1]
    const bz = mesh.positions[ib * 3 + 2]
    const cx = mesh.positions[ic * 3]
    const cy = mesh.positions[ic * 3 + 1]
    const cz = mesh.positions[ic * 3 + 2]
    if (
      !isFiniteNumber(ax) ||
      !isFiniteNumber(ay) ||
      !isFiniteNumber(az) ||
      !isFiniteNumber(bx) ||
      !isFiniteNumber(by) ||
      !isFiniteNumber(bz) ||
      !isFiniteNumber(cx) ||
      !isFiniteNumber(cy) ||
      !isFiniteNumber(cz)
    ) {
      continue
    }
    volume +=
      ax * (by * cz - bz * cy) -
      ay * (bx * cz - bz * cx) +
      az * (bx * cy - by * cx)
  }
  return volume / 6
}

/** 面积加权顶点法线（单位向量）。孤立顶点退回 `[0,0,1]`，保证法线非零。 */
export function computeVertexNormals(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
): Float32Array {
  const vertexCount = Math.floor(positions.length / 3)
  const normals = new Float32Array(vertexCount * 3)
  const triangleCount = Math.floor(indices.length / 3)
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const ia = indices[triangle * 3]
    const ib = indices[triangle * 3 + 1]
    const ic = indices[triangle * 3 + 2]
    if (ia === undefined || ib === undefined || ic === undefined) continue
    const a = readVertex(positions, ia)
    const b = readVertex(positions, ib)
    const c = readVertex(positions, ic)
    if (a === null || b === null || c === null) continue
    const [ax, ay, az] = a
    const [bx, by, bz] = b
    const [cx, cy, cz] = c
    const ux = bx - ax
    const uy = by - ay
    const uz = bz - az
    const vx = cx - ax
    const vy = cy - ay
    const vz = cz - az
    // 不归一化叉积：面积越大权重越高，曲面法线更稳定。
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    for (const index of [ia, ib, ic]) {
      normals[index * 3] = (normals[index * 3] ?? 0) + nx
      normals[index * 3 + 1] = (normals[index * 3 + 1] ?? 0) + ny
      normals[index * 3 + 2] = (normals[index * 3 + 2] ?? 0) + nz
    }
  }
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const x = normals[vertex * 3] ?? 0
    const y = normals[vertex * 3 + 1] ?? 0
    const z = normals[vertex * 3 + 2] ?? 0
    const length = Math.hypot(x, y, z)
    if (length > 0 && Number.isFinite(length)) {
      normals[vertex * 3] = x / length
      normals[vertex * 3 + 1] = y / length
      normals[vertex * 3 + 2] = z / length
    } else {
      normals[vertex * 3 + 2] = 1
    }
  }
  return normals
}

/** 一条无向边的使用情况。 */
export interface EdgeUse {
  /** 被多少个三角形使用。 */
  readonly count: number
  /** 方向与 `(min, max)` 一致的三角形数；一致定向的闭合网格每个边为 1。 */
  readonly forward: number
  /** 使用该边的三角形下标（升序）。 */
  readonly triangles: readonly number[]
}

/**
 * 收集无向边的使用情况（键是排序后的顶点对）。
 *
 * 退化三角形（任两个顶点相同）会产生自环边，调用方应先去退化；
 * 这里保留自环，让 `isManifold` 能把它判成非流形。
 */
export function collectEdgeUses(mesh: {
  readonly indices: ArrayLike<number>
}): Map<string, EdgeUse> {
  const uses = new Map<string, { count: number; forward: number; triangles: number[] }>()
  const triangleCount = Math.floor(mesh.indices.length / 3)
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const ia = mesh.indices[triangle * 3]
    const ib = mesh.indices[triangle * 3 + 1]
    const ic = mesh.indices[triangle * 3 + 2]
    if (ia === undefined || ib === undefined || ic === undefined) continue
    addDirected(uses, ia, ib, triangle)
    addDirected(uses, ib, ic, triangle)
    addDirected(uses, ic, ia, triangle)
  }
  const result = new Map<string, EdgeUse>()
  for (const [key, value] of uses) {
    result.set(key, {
      count: value.count,
      forward: value.forward,
      triangles: value.triangles,
    })
  }
  return result
}

function addDirected(
  uses: Map<string, { count: number; forward: number; triangles: number[] }>,
  from: number,
  to: number,
  triangle: number,
): void {
  if (from === to) {
    // 自环边单独判非流形；这里给一个不会被正常边命中的键。
    const key = `self:${from}`
    const entry = uses.get(key) ?? { count: 0, forward: 0, triangles: [] }
    entry.count += 1
    entry.triangles.push(triangle)
    uses.set(key, entry)
    return
  }
  const key = from < to ? `${from}:${to}` : `${to}:${from}`
  const entry = uses.get(key) ?? { count: 0, forward: 0, triangles: [] }
  entry.count += 1
  if (from < to) entry.forward += 1
  entry.triangles.push(triangle)
  uses.set(key, entry)
}

/**
 * 流形判定：每条边恰好 2 个面，且两个面**朝向相反**（一条有向边只出现一次）。
 *
 * 注意它**不检查**顶点邻域是否是一个圆盘（非流形顶点），也不检查自交；
 * M5a 的布尔/减面只需要"闭合可定向"这一层，manifold-3d 会拒绝更复杂的输入。
 */
export function isManifold(mesh: {
  readonly indices: ArrayLike<number>
}): boolean {
  for (const [key, use] of collectEdgeUses(mesh)) {
    if (key.startsWith('self:')) return false
    if (use.count !== 2) return false
    if (use.forward !== 1) return false
  }
  return true
}

/** 边界边（只被 1 个三角形使用）的数量。 */
export function countBoundaryEdges(mesh: { readonly indices: ArrayLike<number> }): number {
  let count = 0
  for (const [key, use] of collectEdgeUses(mesh)) {
    if (!key.startsWith('self:') && use.count === 1) count += 1
  }
  return count
}

/** 非流形边（被 3 个及以上三角形使用，或自环）的数量。 */
export function countNonManifoldEdges(mesh: { readonly indices: ArrayLike<number> }): number {
  let count = 0
  for (const [key, use] of collectEdgeUses(mesh)) {
    if (key.startsWith('self:') || use.count > 2) count += 1
  }
  return count
}

/**
 * 水密检查（M3/P250）：边使用统计 + 流形判定的**一次**扫描快照。
 *
 * 与分别调 `isManifold` / `countBoundaryEdges` / `countNonManifoldEdges` 同口径，
 * 但只遍历一遍边表；布尔/切割/裁剪的结果都要连续报告这组数字，单独跑三遍
 * 在大网格上没有必要。
 */
export function checkWatertight(mesh: {
  readonly indices: ArrayLike<number>
}): MeshWatertightCheck {
  let boundaryEdges = 0
  let nonManifoldEdges = 0
  let oriented = true
  for (const [key, use] of collectEdgeUses(mesh)) {
    if (key.startsWith('self:')) {
      nonManifoldEdges += 1
      continue
    }
    if (use.count === 1) boundaryEdges += 1
    else if (use.count > 2) nonManifoldEdges += 1
    // 两个面必须朝向相反：同一有向边只出现一次（forward 计数为 1）。
    if (use.count === 2 && use.forward !== 1) oriented = false
  }
  const manifold = oriented && boundaryEdges === 0 && nonManifoldEdges === 0
  return {
    manifold,
    boundaryEdges,
    nonManifoldEdges,
    watertight: manifold && boundaryEdges === 0 && nonManifoldEdges === 0,
  }
}

/** 读第 `index` 个顶点；越界 / 非有限返回 `null`。 */
export function readVertex(positions: ArrayLike<number>, index: number): Vec3 | null {
  const x = positions[index * 3]
  const y = positions[index * 3 + 1]
  const z = positions[index * 3 + 2]
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) return null
  return [x, y, z]
}

/** 网格的包围盒中心（空网格返回 `null`）。 */
export function computeCenter(mesh: {
  readonly positions: ArrayLike<number>
}): Vec3 | null {
  const bounds = computeBounds(mesh)
  if (bounds === null) return null
  return [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2,
  ]
}
