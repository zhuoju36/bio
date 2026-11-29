/**
 * 网格只读分析（M5 / P253）：曲率、拔模角、统计量（体积/面积/质心/惯性矩）、
 * 边界/非流形边。
 *
 * 与编辑类纯函数（`smooth.ts` / `edit.ts` / `plane.ts`）的分工：
 *
 *  - 编辑函数**产生新网格**，调用方要决定是否写文档；
 *  - 这里的函数**只读**：输入 `MeshData` 不被修改，也不产生新 meshId。分析结果
 *    可以画在视口覆盖层上、写进面板，但**永远不写文档、不占 undo**。
 *
 * 为什么放在 `bio-mesh` 而不是客户端：
 *
 *  - 口径唯一：面板、命令、HTTP 与验收脚本读同一份数字，不在浏览器里再写一套
 *    曲率/惯性矩公式；
 *  - 可在 Node 单测与 HTTP 契约测试里独立复核（例如闭合网格的角亏总和恒为
 *    4π、单位立方体绕质心惯性矩恒为 1/6），不依赖渲染。
 *
 * **近似口径（必须如实标注）**：
 *
 *  - 曲率是**离散近似**：高斯曲率用角亏 `(2π−Σθ)/A_mixed`（边界顶点用 π），
 *    平均曲率用余切 Laplace–Beltrami 的模长；A_mixed 取三角形面积的三分之一
 *    （重心面积），不是 Voronoi 面积。粗网格上单个顶点偏差可以很大，只有积分量
 *    （闭合曲面的总角亏 = 4π）与平均值可信。
 *  - 拔模角按**三角面法向**计算：`asin(n·d)`（度，正负号表示朝向），不是
 *    B-Rep 连续曲面的解析拔模角；三角化越粗，角度分布越"台阶化"。
 *  - 体积/面积是三角网格的离散积分；质心/惯性矩用四面体分解（密度 1），
 *    只有**闭合且朝向一致**的网格才代表实体。非闭合网格仍返回数字但带
 *    `warnings`，不把有向积分冒充成实体性质。
 *
 * 单位一律 SI：曲率 1/m²（高斯）、1/m（平均），拔模角度，长度/面积/体积/惯性矩
 * 分别 m / m² / m³ / kg·m²（密度 1 kg/m³）。
 */

import {
  collectEdgeUses,
  computeArea,
  computeBounds,
  computeVertexNormals,
  computeVolume,
  countBoundaryEdges,
  countNonManifoldEdges,
  checkWatertight,
  isFiniteNumber,
} from './geometry.ts'
import { meshError } from './errors.ts'
import type { MeshBounds, Vec3 } from './types.ts'

/** 曲率种类：高斯曲率（1/m²）或平均曲率（1/m）。 */
export const MESH_CURVATURE_KINDS = ['gaussian', 'mean'] as const
export type MeshCurvatureKind = (typeof MESH_CURVATURE_KINDS)[number]

/** 只读网格输入：只要坐标与索引，`MeshData` 与解码后的文档几何都满足。 */
export interface MeshAnalysisInput {
  readonly positions: ArrayLike<number>
  readonly indices: ArrayLike<number>
}

/** 一次曲率分析的结果（每个顶点一个值）。 */
export interface MeshCurvatureAnalysis {
  readonly kind: MeshCurvatureKind
  readonly vertexCount: number
  readonly triangleCount: number
  /** 每个顶点的曲率值；长度 = 顶点数。高斯 1/m²、平均 1/m。 */
  readonly values: Float32Array
  /** 参与统计的顶点值的最小值；没有有效顶点时为 0。 */
  readonly min: number
  readonly max: number
  /** 平均值（只统计有限值；平均曲率不含边界顶点，见 `boundaryVertices`）。 */
  readonly mean: number
  /** 只被 1 个三角形使用的顶点数（边界顶点）。 */
  readonly boundaryVertices: number
  /** 内部顶点数（`vertexCount − boundaryVertices`）。 */
  readonly interiorVertices: number
  /** 高斯曲率的角亏总和（闭合可定向网格应为 4π；平均曲率为 0）。 */
  readonly totalAngleDefect: number
}

/** 拔模角缺省容差（度）：|角| ≤ 容差算竖直面，|角| ≥ 90−容差算水平面。 */
export const DEFAULT_DRAFT_TOLERANCE_DEG = 0.5

/** 一次拔模角分析的结果（每个三角面一个值）。 */
export interface MeshDraftAnalysis {
  readonly direction: Vec3
  readonly faceCount: number
  /** 每个三角面的拔模角（度，−90..90；负值 = 倒扣/背向拉拔方向）。 */
  readonly values: Float32Array
  readonly min: number
  readonly max: number
  readonly mean: number
  /** 倒扣面数（拔模角 < 0）。 */
  readonly undercutFaces: number
  /** 竖直面数（|角| ≤ toleranceDeg）。 */
  readonly verticalFaces: number
  /** 水平面数（|角| ≥ 90 − toleranceDeg）。 */
  readonly horizontalFaces: number
  /** 退化三角形数（法向长度为 0，角按 0 计，不静默丢面）。 */
  readonly degenerateFaces: number
  readonly toleranceDeg: number
}

/** 惯性矩分量（绕质心，密度 1 kg/m³，单位 kg·m²）。 */
export interface MeshInertia {
  readonly xx: number
  readonly yy: number
  readonly zz: number
  /** 惯性积（对称张量的非对角分量，含负号惯例：Ixy = −∫xy dV）。 */
  readonly xy: number
  readonly xz: number
  readonly yz: number
}

/** 质量属性（密度 1；只有闭合网格代表实体）。 */
export interface MeshMassProperties {
  /** 质量 = |有向体积|（密度 1 kg/m³）。 */
  readonly mass: number
  /** 体积质心；体积为 0 时为 `null`。 */
  readonly centroid: Vec3 | null
  /** 绕质心的惯性矩；未请求或体积为 0 时为 `null`。 */
  readonly inertia: MeshInertia | null
  /** `manifold && boundaryEdges===0 && nonManifoldEdges===0`。 */
  readonly watertight: boolean
}

/** 一次网格统计的结果。 */
export interface MeshStatistics {
  readonly vertexCount: number
  readonly triangleCount: number
  readonly edgeCount: number
  readonly boundaryEdges: number
  readonly nonManifoldEdges: number
  /** 表面积（m²）。 */
  readonly area: number
  /** **有向**体积（m³）；闭合外向为正、朝内为负。 */
  readonly volume: number
  /** |有向体积|（m³）；非闭合网格没有实体含义。 */
  readonly absVolume: number
  readonly bounds: MeshBounds | null
  /** 面积加权的表面质心（m）；面积为 0 时为 `null`。 */
  readonly areaCentroid: Vec3 | null
  /** 质量属性（`includeInertia:false` 时 `inertia` 为 `null`）。 */
  readonly massProperties: MeshMassProperties
  /** 非致命提示（非闭合/朝内/退化等）；空数组表示没有。 */
  readonly warnings: readonly string[]
}

/** 一次边界/非流形边分析的结果。 */
export interface MeshEdgeAnalysis {
  readonly boundaryEdges: number
  readonly nonManifoldEdges: number
  /** 边界边线段（世界坐标，扁平 xyz，每两个点一段）；未请求时为 `null`。 */
  readonly boundarySegments: Float32Array | null
  /** 非流形边线段（世界坐标，扁平 xyz）；未请求时为 `null`。 */
  readonly nonManifoldSegments: Float32Array | null
}

const EPSILON = 1e-12
const RAD_TO_DEG = 180 / Math.PI

function readVertex(positions: ArrayLike<number>, index: number): Vec3 | null {
  const x = positions[index * 3]
  const y = positions[index * 3 + 1]
  const z = positions[index * 3 + 2]
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) return null
  return [x, y, z]
}

function clampUnit(value: number): number {
  if (value > 1) return 1
  if (value < -1) return -1
  return value
}

/** 三角面单位法向；退化面返回 `null`。 */
function triangleNormal(
  positions: ArrayLike<number>,
  ia: number,
  ib: number,
  ic: number,
): Vec3 | null {
  const a = readVertex(positions, ia)
  const b = readVertex(positions, ib)
  const c = readVertex(positions, ic)
  if (a === null || b === null || c === null) return null
  const ux = b[0] - a[0]
  const uy = b[1] - a[1]
  const uz = b[2] - a[2]
  const vx = c[0] - a[0]
  const vy = c[1] - a[1]
  const vz = c[2] - a[2]
  const nx = uy * vz - uz * vy
  const ny = uz * vx - ux * vz
  const nz = ux * vy - uy * vx
  const length = Math.hypot(nx, ny, nz)
  if (!(length > EPSILON)) return null
  return [nx / length, ny / length, nz / length]
}

/** 三角形面积（与几何模块同口径，但避免重复读 9 次坐标）。 */
function triangleArea(
  positions: ArrayLike<number>,
  ia: number,
  ib: number,
  ic: number,
): number {
  const a = readVertex(positions, ia)
  const b = readVertex(positions, ib)
  const c = readVertex(positions, ic)
  if (a === null || b === null || c === null) return 0
  const ux = b[0] - a[0]
  const uy = b[1] - a[1]
  const uz = b[2] - a[2]
  const vx = c[0] - a[0]
  const vy = c[1] - a[1]
  const vz = c[2] - a[2]
  return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2
}

/** 有限值的 min/max/mean；没有任何有限值时全部 0。 */
function summarize(values: ArrayLike<number>, predicate?: (index: number) => boolean): {
  min: number
  max: number
  mean: number
  count: number
} {
  let min = Infinity
  let max = -Infinity
  let sum = 0
  let count = 0
  for (let index = 0; index < values.length; index += 1) {
    if (predicate !== undefined && !predicate(index)) continue
    const value = values[index]
    if (!isFiniteNumber(value)) continue
    min = Math.min(min, value)
    max = Math.max(max, value)
    sum += value
    count += 1
  }
  return count === 0
    ? { min: 0, max: 0, mean: 0, count: 0 }
    : { min, max, mean: sum / count, count }
}

/** 边界顶点集合：只被 1 个三角形使用的边的两个端点。 */
function boundaryVertexSet(mesh: MeshAnalysisInput): Set<number> {
  const boundary = new Set<number>()
  for (const [key, use] of collectEdgeUses(mesh)) {
    if (key.startsWith('self:') || use.count !== 1) continue
    const [a, b] = key.split(':')
    boundary.add(Number(a))
    boundary.add(Number(b))
  }
  return boundary
}

/**
 * 高斯曲率（离散近似）：`K = (fullAngle − Σθ_v) / A_mixed`。
 *
 * - 内部顶点 `fullAngle = 2π`，边界顶点 `fullAngle = π`（把边界当作一条光滑边）；
 * - `A_mixed` 取相邻三角形面积的三分之一之和（重心面积，Barycentric）；
 * - 闭合可定向网格的总角亏恒为 `4π·(1−genus)`，与三角化无关——这是本近似最
 *   可靠的部分，验收用它当不变量。
 */
function gaussianCurvature(
  mesh: MeshAnalysisInput,
  angleSums: Float64Array,
  mixedAreas: Float64Array,
  boundary: Set<number>,
): { values: Float32Array; totalAngleDefect: number } {
  const vertexCount = Math.floor(mesh.positions.length / 3)
  const values = new Float32Array(vertexCount)
  let totalAngleDefect = 0
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const fullAngle = boundary.has(vertex) ? Math.PI : Math.PI * 2
    const defect = fullAngle - (angleSums[vertex] ?? 0)
    totalAngleDefect += defect
    const area = mixedAreas[vertex] ?? 0
    values[vertex] = area > EPSILON ? defect / area : 0
  }
  return { values, totalAngleDefect }
}

/**
 * 平均曲率（离散近似，带符号）：余切 Laplace–Beltrami `Δp` 的模长一半。
 *
 * `H = −(Δp · n) / 2`（`n` 为面积加权顶点法向），外向球面为正。边界顶点缺少
 * 半邻域，余切权重不可靠：值记为 0，并在统计里排除（`boundaryVertices` 上报
 * 数量，不假装它精确）。
 *
 * 余切权重可能在钝角三角形上为负（与 `smooth.ts` 的均匀权重不同）——曲率计算
 * 必须保留它们才符合 Laplace–Beltrami 离散；出现负权时以 `warnings` 告知调用方。
 */
function meanCurvature(
  mesh: MeshAnalysisInput,
  triangleCount: number,
  mixedAreas: Float64Array,
  boundary: Set<number>,
): { values: Float32Array; usedNegativeWeights: boolean } {
  const vertexCount = Math.floor(mesh.positions.length / 3)
  const values = new Float32Array(vertexCount)
  if (vertexCount === 0) return { values, usedNegativeWeights: false }

  // 每个顶点的 Laplace 向量：Σ_j w_ij (p_j − p_i)；w 是边对角余切之和。
  const laplacian = new Float64Array(vertexCount * 3)
  let usedNegativeWeights = false

  const addCotangent = (from: number, to: number, cotangent: number): void => {
    if (!Number.isFinite(cotangent)) return
    if (cotangent < 0) usedNegativeWeights = true
    const ax = mesh.positions[from * 3] ?? 0
    const ay = mesh.positions[from * 3 + 1] ?? 0
    const az = mesh.positions[from * 3 + 2] ?? 0
    const bx = mesh.positions[to * 3] ?? 0
    const by = mesh.positions[to * 3 + 1] ?? 0
    const bz = mesh.positions[to * 3 + 2] ?? 0
    laplacian[from * 3] = (laplacian[from * 3] ?? 0) + cotangent * (bx - ax)
    laplacian[from * 3 + 1] = (laplacian[from * 3 + 1] ?? 0) + cotangent * (by - ay)
    laplacian[from * 3 + 2] = (laplacian[from * 3 + 2] ?? 0) + cotangent * (bz - az)
  }

  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const ia = mesh.indices[triangle * 3]
    const ib = mesh.indices[triangle * 3 + 1]
    const ic = mesh.indices[triangle * 3 + 2]
    if (ia === undefined || ib === undefined || ic === undefined) continue
    const a = readVertex(mesh.positions, ia)
    const b = readVertex(mesh.positions, ib)
    const c = readVertex(mesh.positions, ic)
    if (a === null || b === null || c === null) continue
    const area = triangleArea(mesh.positions, ia, ib, ic)
    if (!(area > EPSILON)) continue
    const cot = (p: Vec3, q: Vec3, r: Vec3): number => {
      const ux = q[0] - p[0]
      const uy = q[1] - p[1]
      const uz = q[2] - p[2]
      const vx = r[0] - p[0]
      const vy = r[1] - p[1]
      const vz = r[2] - p[2]
      const cross = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
      if (!(cross > EPSILON)) return 0
      return (ux * vx + uy * vy + uz * vz) / cross
    }
    const cotA = cot(a, b, c)
    const cotB = cot(b, c, a)
    const cotC = cot(c, a, b)
    // 边 (b,c) 对顶点 a 的权重是 cotA，贡献到 a 的 Laplace 向量。
    addCotangent(ia, ib, cotC)
    addCotangent(ia, ic, cotB)
    addCotangent(ib, ia, cotC)
    addCotangent(ib, ic, cotA)
    addCotangent(ic, ia, cotB)
    addCotangent(ic, ib, cotA)
  }

  const normals = computeVertexNormals(mesh.positions, mesh.indices)
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    if (boundary.has(vertex)) {
      values[vertex] = 0
      continue
    }
    const area = mixedAreas[vertex] ?? 0
    if (!(area > EPSILON)) continue
    const lx = (laplacian[vertex * 3] ?? 0) / (2 * area)
    const ly = (laplacian[vertex * 3 + 1] ?? 0) / (2 * area)
    const lz = (laplacian[vertex * 3 + 2] ?? 0) / (2 * area)
    const nx = normals[vertex * 3] ?? 0
    const ny = normals[vertex * 3 + 1] ?? 0
    const nz = normals[vertex * 3 + 2] ?? 0
    values[vertex] = -0.5 * (lx * nx + ly * ny + lz * nz)
  }
  return { values, usedNegativeWeights }
}

/**
 * 曲率分析：高斯（`gaussian`，1/m²）或平均（`mean`，1/m）。
 *
 * 只读、不抛参数错误（调用方已经拿到合法 `MeshData`）；空网格返回长度 0 的
 * `values` 与 0 统计，不制造 NaN。
 */
export function analyzeMeshCurvature(
  mesh: MeshAnalysisInput,
  kind: MeshCurvatureKind = 'gaussian',
): MeshCurvatureAnalysis {
  if (!(MESH_CURVATURE_KINDS as readonly string[]).includes(kind)) {
    throw meshError(
      'mesh-invalid-parameter',
      `曲率种类必须是 ${MESH_CURVATURE_KINDS.join(' / ')}（实际是 ${String(kind)}）`,
      'curvature',
    )
  }
  const vertexCount = Math.floor(mesh.positions.length / 3)
  const triangleCount = Math.floor(mesh.indices.length / 3)
  const boundary = boundaryVertexSet(mesh)
  const angleSums = new Float64Array(vertexCount)
  const mixedAreas = new Float64Array(vertexCount)

  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const ia = mesh.indices[triangle * 3]
    const ib = mesh.indices[triangle * 3 + 1]
    const ic = mesh.indices[triangle * 3 + 2]
    if (ia === undefined || ib === undefined || ic === undefined) continue
    const area = triangleArea(mesh.positions, ia, ib, ic)
    for (const index of [ia, ib, ic]) {
      mixedAreas[index] = (mixedAreas[index] ?? 0) + area / 3
    }
    const a = readVertex(mesh.positions, ia)
    const b = readVertex(mesh.positions, ib)
    const c = readVertex(mesh.positions, ic)
    if (a === null || b === null || c === null) continue
    const angleAt = (p: Vec3, q: Vec3, r: Vec3): number => {
      const ux = q[0] - p[0]
      const uy = q[1] - p[1]
      const uz = q[2] - p[2]
      const vx = r[0] - p[0]
      const vy = r[1] - p[1]
      const vz = r[2] - p[2]
      const lu = Math.hypot(ux, uy, uz)
      const lv = Math.hypot(vx, vy, vz)
      if (!(lu > EPSILON) || !(lv > EPSILON)) return 0
      return Math.acos(clampUnit((ux * vx + uy * vy + uz * vz) / (lu * lv)))
    }
    angleSums[ia] = (angleSums[ia] ?? 0) + angleAt(a, b, c)
    angleSums[ib] = (angleSums[ib] ?? 0) + angleAt(b, c, a)
    angleSums[ic] = (angleSums[ic] ?? 0) + angleAt(c, a, b)
  }

  if (kind === 'gaussian') {
    const result = gaussianCurvature(mesh, angleSums, mixedAreas, boundary)
    const stats = summarize(result.values)
    return {
      kind,
      vertexCount,
      triangleCount,
      values: result.values,
      min: stats.min,
      max: stats.max,
      mean: stats.mean,
      boundaryVertices: boundary.size,
      interiorVertices: vertexCount - boundary.size,
      totalAngleDefect: result.totalAngleDefect,
    }
  }

  const result = meanCurvature(mesh, triangleCount, mixedAreas, boundary)
  const stats = summarize(result.values, (index) => !boundary.has(index))
  return {
    kind,
    vertexCount,
    triangleCount,
    values: result.values,
    min: stats.min,
    max: stats.max,
    mean: stats.mean,
    boundaryVertices: boundary.size,
    interiorVertices: vertexCount - boundary.size,
    totalAngleDefect: 0,
  }
}

/** 拔模角的符号口径：`asin(n·d)` 转角度；`n` 是三角形法向（随绕向）。 */
function draftAngleOf(normal: Vec3, direction: Vec3): number {
  const dot =
    normal[0] * direction[0] + normal[1] * direction[1] + normal[2] * direction[2]
  return Math.asin(clampUnit(dot)) * RAD_TO_DEG
}

/**
 * 拔模角分析：面法向与拉拔方向的夹角（度）。
 *
 * 口径（与 Rhino 的 DraftAngleAnalysis 语义对齐、符号更明确）：
 *  - 竖直面（法向与拉拔方向垂直）拔模角 0°；
 *  - 与拉拔方向同向的水平面 +90°，背向 −90°；
 *  - **负值 = 倒扣**（脱模方向相反），不是"0 到 90 折叠"。
 *
 * 输入 `direction` 不必单位化（内部会归一化）；零向量/非有限数报
 * `mesh-invalid-parameter` + `direction`，不静默取默认方向。
 */
export function analyzeMeshDraft(
  mesh: MeshAnalysisInput,
  direction: Vec3,
  toleranceDeg = DEFAULT_DRAFT_TOLERANCE_DEG,
): MeshDraftAnalysis {
  const length = Math.hypot(direction[0], direction[1], direction[2])
  if (!isFiniteNumber(length) || !(length > EPSILON)) {
    throw meshError('mesh-invalid-parameter', '拔模方向必须是非零向量', 'direction')
  }
  if (!isFiniteNumber(toleranceDeg) || toleranceDeg < 0 || toleranceDeg > 90) {
    throw meshError(
      'mesh-invalid-parameter',
      '拔模角容差必须在 0..90° 之间',
      'toleranceDeg',
    )
  }
  const unit: Vec3 = [direction[0] / length, direction[1] / length, direction[2] / length]
  const triangleCount = Math.floor(mesh.indices.length / 3)
  const values = new Float32Array(triangleCount)
  let undercutFaces = 0
  let verticalFaces = 0
  let horizontalFaces = 0
  let degenerateFaces = 0
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const ia = mesh.indices[triangle * 3]
    const ib = mesh.indices[triangle * 3 + 1]
    const ic = mesh.indices[triangle * 3 + 2]
    if (ia === undefined || ib === undefined || ic === undefined) continue
    const normal = triangleNormal(mesh.positions, ia, ib, ic)
    if (normal === null) {
      degenerateFaces += 1
      values[triangle] = 0
      continue
    }
    const angle = draftAngleOf(normal, unit)
    values[triangle] = angle
    if (angle < 0) undercutFaces += 1
    if (Math.abs(angle) <= toleranceDeg) verticalFaces += 1
    if (Math.abs(angle) >= 90 - toleranceDeg) horizontalFaces += 1
  }
  const stats = summarize(values)
  return {
    direction: unit,
    faceCount: triangleCount,
    values,
    min: stats.min,
    max: stats.max,
    mean: stats.mean,
    undercutFaces,
    verticalFaces,
    horizontalFaces,
    degenerateFaces,
    toleranceDeg,
  }
}

/**
 * 网格统计：计数、面积、有向体积、包围盒、面积质心，可选的体积质心与惯性矩。
 *
 * 惯性矩用**四面体分解**：把每个三角形与参考点（包围盒中心）组成四面体，
 * 累加带符号的体积、一阶矩与二阶矩，再平移到质心。参考点取包围盒中心而不是
 * 原点，避免远离原点的网格在大数上做小差值（精度更好）。
 *
 * 只有 `watertight=true` 时结果才代表实体；其余情况照算（用户可能想看有向
 * 积分），但在 `warnings` 里说清楚。
 */
export function computeMeshStatistics(
  mesh: MeshAnalysisInput,
  options: { readonly includeInertia?: boolean } = {},
): MeshStatistics {
  const vertexCount = Math.floor(mesh.positions.length / 3)
  const triangleCount = Math.floor(mesh.indices.length / 3)
  const area = computeArea(mesh)
  const volume = computeVolume(mesh)
  const bounds = computeBounds(mesh)
  const check = checkWatertight(mesh)
  // 与客户端 `buildMeshTopology` 同口径：边数不计自环（自环只计入非流形边）。
  let edgeCount = 0
  for (const key of collectEdgeUses(mesh).keys()) {
    if (!key.startsWith('self:')) edgeCount += 1
  }

  // 面积质心：Σ area·(a+b+c)/3 / Σ area。
  let areaWeight = 0
  let cx = 0
  let cy = 0
  let cz = 0
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const ia = mesh.indices[triangle * 3]
    const ib = mesh.indices[triangle * 3 + 1]
    const ic = mesh.indices[triangle * 3 + 2]
    if (ia === undefined || ib === undefined || ic === undefined) continue
    const a = readVertex(mesh.positions, ia)
    const b = readVertex(mesh.positions, ib)
    const c = readVertex(mesh.positions, ic)
    if (a === null || b === null || c === null) continue
    const triangleWeight = triangleArea(mesh.positions, ia, ib, ic)
    if (!(triangleWeight > 0)) continue
    areaWeight += triangleWeight
    cx += triangleWeight * (a[0] + b[0] + c[0]) / 3
    cy += triangleWeight * (a[1] + b[1] + c[1]) / 3
    cz += triangleWeight * (a[2] + b[2] + c[2]) / 3
  }
  const areaCentroid: Vec3 | null =
    areaWeight > EPSILON ? [cx / areaWeight, cy / areaWeight, cz / areaWeight] : null

  const warnings: string[] = []
  if (!check.watertight) {
    warnings.push(
      '非闭合/非流形网格：体积与惯性矩是有向积分，不代表实体（边界边 ' +
        `${check.boundaryEdges}、非流形边 ${check.nonManifoldEdges}）`,
    )
  }
  if (volume < 0) warnings.push('有向体积为负：网格朝向朝内（可先统一法向）')
  if (triangleCount === 0) warnings.push('网格没有三角形')

  const includeInertia = options.includeInertia === true
  let massProperties: MeshMassProperties = {
    mass: Math.abs(volume),
    centroid: null,
    inertia: null,
    watertight: check.watertight,
  }
  if (volume !== 0) {
    const reference = bounds === null
      ? ([0, 0, 0] as Vec3)
      : ([
          (bounds.min[0] + bounds.max[0]) / 2,
          (bounds.min[1] + bounds.max[1]) / 2,
          (bounds.min[2] + bounds.max[2]) / 2,
        ] as Vec3)
    // 一阶矩 ∫(x−ref) dV 与二阶矩 ∫(x−ref)(x−ref)^T dV（带符号体积）。
    let m0 = 0
    let mx = 0
    let my = 0
    let mz = 0
    let sxx = 0
    let sxy = 0
    let sxz = 0
    let syy = 0
    let syz = 0
    let szz = 0
    for (let triangle = 0; triangle < triangleCount; triangle += 1) {
      const ia = mesh.indices[triangle * 3]
      const ib = mesh.indices[triangle * 3 + 1]
      const ic = mesh.indices[triangle * 3 + 2]
      if (ia === undefined || ib === undefined || ic === undefined) continue
      const a = readVertex(mesh.positions, ia)
      const b = readVertex(mesh.positions, ib)
      const c = readVertex(mesh.positions, ic)
      if (a === null || b === null || c === null) continue
      const ax = a[0] - reference[0]
      const ay = a[1] - reference[1]
      const az = a[2] - reference[2]
      const bx = b[0] - reference[0]
      const by = b[1] - reference[1]
      const bz = b[2] - reference[2]
      const cx2 = c[0] - reference[0]
      const cy2 = c[1] - reference[1]
      const cz2 = c[2] - reference[2]
      // 四面体 (0, a, b, c) 的带符号体积。
      const v = (ax * (by * cz2 - bz * cy2) - ay * (bx * cz2 - bz * cx2) + az * (bx * cy2 - by * cx2)) / 6
      if (!Number.isFinite(v) || v === 0) continue
      m0 += v
      mx += v * (ax + bx + cx2) / 4
      my += v * (ay + by + cy2) / 4
      mz += v * (az + bz + cz2) / 4
      // 二阶矩：V/20 · (Σ v_i v_i^T + (Σ v_i)(Σ v_i)^T)。
      const sumX = ax + bx + cx2
      const sumY = ay + by + cy2
      const sumZ = az + bz + cz2
      const factor = v / 20
      sxx += factor * (ax * ax + bx * bx + cx2 * cx2 + sumX * sumX)
      syy += factor * (ay * ay + by * by + cy2 * cy2 + sumY * sumY)
      szz += factor * (az * az + bz * bz + cz2 * cz2 + sumZ * sumZ)
      sxy += factor * (ax * ay + bx * by + cx2 * cy2 + sumX * sumY)
      sxz += factor * (ax * az + bx * bz + cx2 * cz2 + sumX * sumZ)
      syz += factor * (ay * az + by * bz + cy2 * cz2 + sumY * sumZ)
    }
    if (Math.abs(m0) > EPSILON) {
      const centroid: Vec3 = [reference[0] + mx / m0, reference[1] + my / m0, reference[2] + mz / m0]
      massProperties = {
        mass: Math.abs(m0),
        centroid,
        inertia: includeInertia
          ? inertiaAboutCentroid({ sxx, sxy, sxz, syy, syz, szz }, m0, [mx / m0, my / m0, mz / m0])
          : null,
        watertight: check.watertight,
      }
    }
  }

  return {
    vertexCount,
    triangleCount,
    edgeCount,
    boundaryEdges: check.boundaryEdges,
    nonManifoldEdges: check.nonManifoldEdges,
    area,
    volume,
    absVolume: Math.abs(volume),
    bounds,
    areaCentroid,
    massProperties,
    warnings,
  }
}

/**
 * 二阶矩矩阵 → 绕质心的惯性矩张量。
 *
 * `S` 是相对参考点的二阶矩矩阵；平移到质心：`S_c = S − m·c c^T`，再取
 * `I = trace(S_c)·E − S_c`。带符号体积朝内时 `S`、`m` 同时变号，惯性矩乘
 * `sign(m)` 还原为正（质量取 |m|）。
 */
function inertiaAboutCentroid(
  s: { sxx: number; sxy: number; sxz: number; syy: number; syz: number; szz: number },
  mass: number,
  centroid: Vec3,
): MeshInertia {
  const [cx, cy, cz] = centroid
  const sxx = s.sxx - mass * cx * cx
  const syy = s.syy - mass * cy * cy
  const szz = s.szz - mass * cz * cz
  const sxy = s.sxy - mass * cx * cy
  const sxz = s.sxz - mass * cx * cz
  const syz = s.syz - mass * cy * cz
  const trace = sxx + syy + szz
  const sign = mass < 0 ? -1 : 1
  // 密度 1、质量 |m|：带符号二阶矩乘 sign 还原为正惯性矩。
  return {
    xx: sign * (trace - sxx),
    yy: sign * (trace - syy),
    zz: sign * (trace - szz),
    xy: sign * -sxy,
    xz: sign * -sxz,
    yz: sign * -syz,
  }
}

/**
 * 边界/非流形边分析（只读）。
 *
 * 口径与 `countBoundaryEdges` / `countNonManifoldEdges` 完全一致：只被 1 个
 * 三角形使用 = 边界边；被 3 个及以上使用（或自环）= 非流形边。`includeSegments`
 * 为 true 时额外返回世界坐标线段（供视口直接画，不必再建拓扑）。
 */
export function analyzeMeshEdges(
  mesh: MeshAnalysisInput,
  options: { readonly includeSegments?: boolean } = {},
): MeshEdgeAnalysis {
  const includeSegments = options.includeSegments === true
  const boundary: number[] = []
  const nonManifold: number[] = []
  for (const [key, use] of collectEdgeUses(mesh)) {
    const isBoundary = !key.startsWith('self:') && use.count === 1
    const isNonManifold = key.startsWith('self:') || use.count > 2
    if (!isBoundary && !isNonManifold) continue
    if (!includeSegments || key.startsWith('self:')) {
      // 自环没有两个不同端点，无法画线段；计数照样计入非流形。
      continue
    }
    const [aText, bText] = key.split(':')
    const ia = Number(aText)
    const ib = Number(bText)
    const a = readVertex(mesh.positions, ia)
    const b = readVertex(mesh.positions, ib)
    if (a === null || b === null) continue
    const target = isBoundary ? boundary : nonManifold
    target.push(a[0], a[1], a[2], b[0], b[1], b[2])
  }
  return {
    boundaryEdges: countBoundaryEdges(mesh),
    nonManifoldEdges: countNonManifoldEdges(mesh),
    boundarySegments: includeSegments ? Float32Array.from(boundary) : null,
    nonManifoldSegments: includeSegments ? Float32Array.from(nonManifold) : null,
  }
}
