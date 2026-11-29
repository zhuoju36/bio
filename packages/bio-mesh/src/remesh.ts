/**
 * 各向同性三角重网格（M5c，Botsch–Kobbelt 风格）。
 *
 * 输入一个三角网格，输出**边长接近目标值**、三角形形状接近等边的同拓扑网格。
 * 它是纯函数、零依赖，不碰内核；`bio-mesh-manifold` 只负责把它接到会话里。
 *
 * 一轮迭代（每次 split → collapse → flip → relax → project）解决一件事：
 *
 *  1. **split**：边长 > 4/3·target 的边在中点一分为二。中点落在原边上，因此闭合
 *     实体的体积在细分阶段不漂移；
 *  2. **collapse**：边长 < 4/5·target 的边合并。必须同时满足**链接条件**
 *     （公共邻居恰好是边两侧三角形的对顶点，否则会合并成非流形）、**不翻转**
 *     （合并前后三角形法向点积 > 0）与**价数区间**（内部 3..12，边界 2..12），
 *     并且一次 sweep 里每个顶点最多参与一次，避免链式塌缩过度减边；
 *     边界边**始终不塌缩**；
 *  3. **flip**：只翻内部边，按"四个顶点的价数离目标（内部 6、边界 4）的总偏差
 *     是否下降"决定，且新对角线不能已存在，防止重复面；
 *  4. **relax**：Laplacian 切向松弛。内部顶点只沿切平面移动（去掉法向分量），
 *     边界顶点（`preserveBoundary=true`）只沿边界折线移动且**拐角钉住**——否则
 *     矩形边界会被切角、包围盒收缩。二面角 > 30° 的折痕/尖角顶点也钉住，否则
 *     立方体的棱会被"抹圆"、体积偏小；
 *  5. **project**：把顶点投影回**原始网格**的最近点（均匀网格加速），抵消松弛
 *     带来的形状漂移。边界顶点投影到原始边界折线，而不是整个曲面，避免被拉离
 *     边界。
 *
 * 为什么不用 meshoptimizer/manifold 的重网格：
 *  - `meshoptimizer.simplify` 只做减面、不保证边长均匀；
 *  - `manifold.simplify` 只接受绝对容差，命不中目标边长；
 *  - 重网格是**纯拓扑/几何**操作，放在纯函数包里能被测试与 HTTP/UI 独立复用，
 *    也不需要为了它装载 530 KiB wasm。
 *
 * 边界：不产生四边面/混合面（不要求 quad），不做 SubD，不做体素重网格。
 */

import { meshError } from './errors.ts'
import {
  collectEdgeUses,
  computeArea,
  computeBounds,
  computeVertexNormals,
  computeVolume,
  countNonManifoldEdges,
  isManifold,
} from './geometry.ts'
import { buildMeshData } from './io.ts'
import { compactMesh, repairMesh } from './repair.ts'
import { validateMeshData } from './validate.ts'
import type { MeshData, Vec3 } from './types.ts'

/** 重网格参数。 */
export interface RemeshOptions {
  /**
   * 目标边长（米）。缺省 = 当前输入的平均边长；与 `targetTriangleCount` 互斥。
   */
  readonly targetEdgeLength?: number
  /**
   * 目标三角数（绝对数量，≥1）。与 `targetEdgeLength` 互斥。
   *
   * 按各向同性三角化的面积关系换算目标边长：
   * `面积 ≈ N·(√3/4)·L²` → `L = √(4·面积/(√3·N))`。三角形不会正好等边，
   * 所以这是**目标**不是保证：实际面数偏差超过 20% 会写进 `warnings`。
   */
  readonly targetTriangleCount?: number
  /** 迭代轮数（1..100）；缺省 5。 */
  readonly iterations?: number
  /**
   * 是否保持边界；缺省 true。
   *
   * `true`：边界顶点只沿原始边界折线滑动、拐角钉住；`false`：按普通顶点做切向
   * 松弛（边界可能漂移）。**边界边本身在两种模式下都不塌缩**（塌缩边界边会
   * 让洞口形状失控）。
   */
  readonly preserveBoundary?: boolean
  /** 是否把顶点投影回原网格；缺省 true。 */
  readonly projectToSurface?: boolean
  /** 安全上限：输出三角数不允许超过它；缺省 2_000_000。 */
  readonly maxTriangles?: number
}

/** 重网格结果。 */
export interface RemeshResult {
  readonly mesh: MeshData
  /** 实际使用的目标边长（未指定时等于输入平均边长）。 */
  readonly targetEdgeLength: number
  /** 请求的目标面数；按边长重网格时为 `null`。 */
  readonly targetTriangleCount: number | null
  /** 输入网格的三角形数（修复之前，便于对比）。 */
  readonly inputTriangles: number
  readonly outputTriangles: number
  /** 配置的迭代轮数（结果字段回显，便于溯源）。 */
  readonly iterations: number
  /** 非致命提示（自动修复、体积误差超限等）；可读、可直接展示。 */
  readonly warnings: string[]
}

/** 缺省迭代轮数。 */
const DEFAULT_ITERATIONS = 5

/** 迭代轮数上限：防止调用方用一个巨大数字卡死内核。 */
const MAX_ITERATIONS = 100

/** 缺省三角数安全上限。 */
const DEFAULT_MAX_TRIANGLES = 2_000_000

/** 长边阈值：> 4/3·target 触发 split。 */
const SPLIT_RATIO = 4 / 3

/** 短边阈值：< 4/5·target 触发 collapse。 */
const COLLAPSE_RATIO = 4 / 5

/** 切向松弛步长；0.5 在收敛速度与稳定性之间折中。 */
const RELAXATION_FACTOR = 0.5

/** 塌缩后允许的最大价数：阻止把 64 边圆盘中心并进环顶点这类"价数爆炸"。 */
const MAX_VALENCE = 12

/** 边界拐角判定：内角小于 150° 视为拐角并钉住。 */
const CORNER_COS = Math.cos((150 * Math.PI) / 180)

/**
 * 硬边判定：一圈面法向之间的最大夹角超过该值时，顶点视为硬边/尖角上的点。
 *
 * 这类顶点在切向松弛里必须钉住，否则立方体角点会沿相邻面"滑走"，投影回最近点
 * 也救不回来（最近点是平面上的另一个点），最终把角削掉、体积偏小。
 */
const FEATURE_ANGLE_COS = Math.cos((30 * Math.PI) / 180)

/** 顶点特征类别：0 = 光滑点，1 = 折痕点，2 = 尖角点。 */
const SMOOTH_VERTEX = 0
const CREASE_VERTEX = 1
const CORNER_VERTEX = 2

/** 体积相对误差超过该值时给出警告（不是错误：粗分辨率下离散体积必然偏小）。 */
const VOLUME_WARNING_THRESHOLD = 0.01

/** 目标面数偏差超过该值时给出警告（20%：换算公式不是精确的等边剖分）。 */
const FACE_COUNT_WARNING_THRESHOLD = 0.2

/** 单个三角形在网格索引里最多跨多少格（每轴），防止超长三角形撑爆索引。 */
const MAX_CELLS_PER_TRIANGLE_AXIS = 32

/** 投影搜索的最大环数；顶点本来就在曲面附近，正常 1~2 环即可命中。 */
const MAX_PROJECTION_RINGS = 64

/** 解析后的参数（targetEdgeLength 仍可能缺省，需要先算平均边长）。 */
interface ResolvedSettings {
  readonly targetEdgeLength: number | undefined
  readonly targetTriangleCount: number | undefined
  readonly iterations: number
  readonly preserveBoundary: boolean
  readonly projectToSurface: boolean
  readonly maxTriangles: number
}

/** 拓扑里的无向边。 */
interface RemeshEdge {
  /** `min:max`；同时用于 Map 键与确定性排序。 */
  readonly key: string
  readonly a: number
  readonly b: number
  readonly length: number
  /** 使用该边的三角形数。 */
  readonly faceCount: number
}

/**
 * 各向同性三角重网格。
 *
 * 输入非法（结构不合法、空网格、参数越界、非流形边）与安全上限超限都会以
 * {@link MeshKernelError} 抛出（`mesh-invalid-parameter` / `mesh-not-manifold` /
 * `mesh-operation-failed`），**不静默降级**；可容忍的问题写进 `warnings`。
 */
export function remeshMesh(mesh: MeshData, options?: RemeshOptions): RemeshResult {
  const issues = validateMeshData(mesh)
  const firstIssue = issues[0]
  if (firstIssue !== undefined) {
    throw meshError('mesh-invalid-parameter', firstIssue.message, firstIssue.field)
  }
  const inputTriangles = mesh.indices.length / 3
  if (inputTriangles === 0) {
    throw meshError('mesh-invalid-parameter', '空网格（0 个三角形）无法重网格', 'mesh.indices')
  }
  const settings = resolveSettings(options)

  // 先说清楚"输入坏了什么"：焊接/去退化/统一朝向是重网格的前置条件，
  // 但修复结果要如实报告，避免调用方以为输入本来就是干净的。
  const repaired = repairMesh(mesh)
  if (repaired.mesh.indices.length === 0) {
    throw meshError(
      'mesh-invalid-parameter',
      '输入网格修复后没有有效三角形（全是重复顶点/零面积），无法重网格',
      'mesh.indices',
    )
  }
  const nonManifoldEdges = countNonManifoldEdges(repaired.mesh)
  if (nonManifoldEdges > 0) {
    throw meshError(
      'mesh-not-manifold',
      `输入网格有 ${nonManifoldEdges} 条非流形边（被 3 个及以上三角形使用）；请先修复或删除问题面再重网格`,
      'mesh',
    )
  }
  const topology = new RemeshTopology(repaired.mesh)
  const initialEdges = topology.edges()
  const averageEdgeLength = averageOf(initialEdges)
  // 目标面数 → 目标边长：各向同性三角化下 面积 ≈ N·(√3/4)·L²。
  // 换算用的是**修复后**网格的面积，因为修复会扔掉退化三角形（面积本来就不计）。
  const targetEdgeLength =
    settings.targetEdgeLength ??
    (settings.targetTriangleCount === undefined
      ? averageEdgeLength
      : edgeLengthForTriangleCount(repaired.mesh, settings.targetTriangleCount))
  if (targetEdgeLength === undefined || !Number.isFinite(targetEdgeLength) || targetEdgeLength <= 0) {
    throw meshError(
      'mesh-invalid-parameter',
      '无法确定目标边长：输入网格没有有效边，请显式给 targetEdgeLength',
      'targetEdgeLength',
    )
  }
  if (inputTriangles > settings.maxTriangles) {
    throw meshError(
      'mesh-operation-failed',
      `输入 ${inputTriangles} 个三角形已超过 maxTriangles ${settings.maxTriangles}`,
      'maxTriangles',
    )
  }

  const warnings: string[] = []
  if (
    repaired.stats.weldedVertices > 0 ||
    repaired.stats.removedTriangles > 0 ||
    repaired.stats.flippedTriangles > 0
  ) {
    warnings.push(
      `输入网格自动修复：焊接 ${repaired.stats.weldedVertices} 个重复顶点、删除 ${repaired.stats.removedTriangles} 个退化三角形、统一 ${repaired.stats.flippedTriangles} 个三角形朝向`,
    )
  }

  const inputClosed = isManifold(repaired.mesh)
  const inputVolume = inputClosed ? Math.abs(computeVolume(repaired.mesh)) : 0
  const surfaceProjector = settings.projectToSurface ? new SurfaceProjector(repaired.mesh) : null
  const boundaryProjector =
    settings.projectToSurface && settings.preserveBoundary
      ? new BoundaryProjector(repaired.mesh)
      : null

  for (let iteration = 0; iteration < settings.iterations; iteration += 1) {
    splitLongEdges(topology, targetEdgeLength, settings.maxTriangles)
    collapseShortEdges(topology, targetEdgeLength, settings.preserveBoundary)
    flipEdges(topology)
    relaxTangential(topology, settings.preserveBoundary)
    if (surfaceProjector !== null) {
      projectVertices(topology, surfaceProjector, boundaryProjector, settings.preserveBoundary)
    }
  }

  const finalMesh = compactMesh(buildMeshData(topology.toPositions(), topology.toIndices()))
  if (finalMesh.indices.length === 0) {
    throw meshError('mesh-operation-failed', '重网格结果没有有效三角形', 'mesh')
  }
  // 闭合输入必须仍然是闭合流形：这是算法内部不变量，破了就是实现错误，
  // 不能把坏网格交给上层（布尔/减面/渲染都会二次失败）。
  if (inputClosed && !isManifold(finalMesh)) {
    throw meshError(
      'mesh-operation-failed',
      '重网格内部不变量失败：闭合输入产生了非流形/开放结果',
      'mesh',
    )
  }
  if (inputClosed) {
    const outputVolume = Math.abs(computeVolume(finalMesh))
    const relativeError = Math.abs(outputVolume - inputVolume) / Math.max(inputVolume, 1e-12)
    if (relativeError > VOLUME_WARNING_THRESHOLD) {
      warnings.push(
        `闭合实体体积相对误差 ${(relativeError * 100).toFixed(2)}% 超过 1%：目标边长 ${formatNumber(targetEdgeLength)} m 相对模型曲率过粗（离散折面内接会偏小），需要更高分辨率时请减小 targetEdgeLength`,
      )
    }
  }
  const outputTriangles = finalMesh.indices.length / 3
  if (settings.targetTriangleCount !== undefined) {
    const relative = Math.abs(outputTriangles - settings.targetTriangleCount) / settings.targetTriangleCount
    if (relative > FACE_COUNT_WARNING_THRESHOLD) {
      warnings.push(
        `目标面数 ${settings.targetTriangleCount}，实际 ${outputTriangles}（偏差 ${(relative * 100).toFixed(1)}%）：` +
          `目标面数按各向同性三角化的面积关系换算成边长 ${formatNumber(targetEdgeLength)} m，` +
          '弯曲表面/边界处无法正好等边；需要精确面数请改用 ReduceMesh。',
      )
    }
  }

  return {
    mesh: finalMesh,
    targetEdgeLength,
    targetTriangleCount: settings.targetTriangleCount ?? null,
    inputTriangles,
    outputTriangles,
    iterations: settings.iterations,
    warnings,
  }
}

/** 参数校验与缺省值（不碰网格）。 */
function resolveSettings(options: RemeshOptions | undefined): ResolvedSettings {
  const raw = options ?? {}
  const targetEdgeLength = raw.targetEdgeLength
  if (
    targetEdgeLength !== undefined &&
    (typeof targetEdgeLength !== 'number' ||
      !Number.isFinite(targetEdgeLength) ||
      targetEdgeLength <= 0)
  ) {
    throw meshError(
      'mesh-invalid-parameter',
      `targetEdgeLength 必须是有限正数（当前 ${String(targetEdgeLength)}）`,
      'targetEdgeLength',
    )
  }
  const targetTriangleCount = raw.targetTriangleCount
  if (
    targetTriangleCount !== undefined &&
    (typeof targetTriangleCount !== 'number' ||
      !Number.isInteger(targetTriangleCount) ||
      targetTriangleCount < 1)
  ) {
    throw meshError(
      'mesh-invalid-parameter',
      `targetTriangleCount 必须是正整数（当前 ${String(targetTriangleCount)}）`,
      'targetTriangleCount',
    )
  }
  if (targetEdgeLength !== undefined && targetTriangleCount !== undefined) {
    throw meshError(
      'mesh-invalid-parameter',
      'targetEdgeLength 与 targetTriangleCount 只能给一个（按边长或按面数）',
      'targetTriangleCount',
    )
  }
  const iterations = raw.iterations ?? DEFAULT_ITERATIONS
  if (
    typeof iterations !== 'number' ||
    !Number.isInteger(iterations) ||
    iterations < 1 ||
    iterations > MAX_ITERATIONS
  ) {
    throw meshError(
      'mesh-invalid-parameter',
      `iterations 必须是 1..${MAX_ITERATIONS} 的整数（当前 ${String(iterations)}）`,
      'iterations',
    )
  }
  const preserveBoundary = raw.preserveBoundary ?? true
  if (typeof preserveBoundary !== 'boolean') {
    throw meshError('mesh-invalid-parameter', 'preserveBoundary 必须是布尔值', 'preserveBoundary')
  }
  const projectToSurface = raw.projectToSurface ?? true
  if (typeof projectToSurface !== 'boolean') {
    throw meshError('mesh-invalid-parameter', 'projectToSurface 必须是布尔值', 'projectToSurface')
  }
  const maxTriangles = raw.maxTriangles ?? DEFAULT_MAX_TRIANGLES
  if (
    typeof maxTriangles !== 'number' ||
    !Number.isInteger(maxTriangles) ||
    maxTriangles < 1
  ) {
    throw meshError(
      'mesh-invalid-parameter',
      `maxTriangles 必须是正整数（当前 ${String(maxTriangles)}）`,
      'maxTriangles',
    )
  }
  return {
    targetEdgeLength: typeof targetEdgeLength === 'number' ? targetEdgeLength : undefined,
    targetTriangleCount:
      typeof targetTriangleCount === 'number' ? targetTriangleCount : undefined,
    iterations,
    preserveBoundary,
    projectToSurface,
    maxTriangles,
  }
}

/** 边集合的平均长度；没有边时返回 `undefined`。 */
function averageOf(edges: readonly RemeshEdge[]): number | undefined {
  if (edges.length === 0) return undefined
  let total = 0
  for (const edge of edges) total += edge.length
  return total / edges.length
}

/**
 * 目标面数 → 目标边长：`L = √(4·面积/(√3·N))`。
 *
 * 零面积网格（所有三角形退化）无法换算，返回 `undefined`，由调用方按
 * "无法确定目标边长"报 400——不拿一个拍出来的数字继续跑。
 */
function edgeLengthForTriangleCount(mesh: MeshData, triangleCount: number): number | undefined {
  const area = computeArea(mesh)
  if (!(area > 0) || !Number.isFinite(area)) return undefined
  return Math.sqrt((4 * area) / (Math.sqrt(3) * triangleCount))
}

/* ───────────────────────────── 拓扑 ───────────────────────────── */

/** 无向边的键（顶点对排序，`min:max`）。 */
function edgeKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`
}

/**
 * 可变三角拓扑：顶点坐标 + 三角形 + 边/顶点的面邻接。
 *
 * 为什么要自己维护邻接而不是每一步重扫三角形：split/collapse/flip 每一步都要
 * 反复问"这条边两侧是谁""这个顶点周围有哪些面"。每轮重扫是 O(T)，而一次迭代
 * 里可能发生 O(T) 次塌缩，重扫会退化成 O(T²)。这里用 Map 做增量维护，单步
 * 代价只与局部价数相关。
 *
 * 已删除三角形保留占位（顶点全 -1），新三角形追加在末尾——三角形下标在删除后
 * 不变，调用方持有的快照不会串位。
 */
class RemeshTopology {
  readonly positions: number[] = []
  private readonly faces: number[] = []
  private readonly edgeFaces = new Map<string, Set<number>>()
  private readonly vertexFaces = new Map<number, Set<number>>()
  private alive = 0

  constructor(mesh: MeshData) {
    for (let index = 0; index < mesh.positions.length; index += 1) {
      this.positions.push(mesh.positions[index] ?? 0)
    }
    const triangleCount = mesh.indices.length / 3
    for (let triangle = 0; triangle < triangleCount; triangle += 1) {
      this.addFace(
        mesh.indices[triangle * 3] ?? 0,
        mesh.indices[triangle * 3 + 1] ?? 0,
        mesh.indices[triangle * 3 + 2] ?? 0,
      )
    }
  }

  /** 仍存活的三角形数。 */
  get triangleCount(): number {
    return this.alive
  }

  /** 三角形槽位数（含已删除的占位），遍历全部面时要用它。 */
  get faceSlotCount(): number {
    return this.faces.length / 3
  }

  addVertex(x: number, y: number, z: number): number {
    const vertex = this.positions.length / 3
    this.positions.push(x, y, z)
    return vertex
  }

  addFace(a: number, b: number, c: number): number {
    const triangle = this.faces.length / 3
    this.faces.push(a, b, c)
    this.alive += 1
    this.attachFace(triangle, [a, b, c])
    return triangle
  }

  removeFace(triangle: number): void {
    const verts = this.faceOf(triangle)
    if (verts === null) return
    this.detachFace(triangle, verts)
    const base = triangle * 3
    this.faces[base] = -1
    this.faces[base + 1] = -1
    this.faces[base + 2] = -1
    this.alive -= 1
  }

  /** 把面 `triangle` 里的顶点 `from` 改写成 `to`，同时维护邻接。 */
  replaceVertex(triangle: number, from: number, to: number): void {
    const verts = this.faceOf(triangle)
    if (verts === null || !verts.includes(from)) return
    this.detachFace(triangle, verts)
    const next: [number, number, number] = [
      verts[0] === from ? to : verts[0],
      verts[1] === from ? to : verts[1],
      verts[2] === from ? to : verts[2],
    ]
    const base = triangle * 3
    this.faces[base] = next[0]
    this.faces[base + 1] = next[1]
    this.faces[base + 2] = next[2]
    this.attachFace(triangle, next)
  }

  setPosition(vertex: number, x: number, y: number, z: number): void {
    this.positions[vertex * 3] = x
    this.positions[vertex * 3 + 1] = y
    this.positions[vertex * 3 + 2] = z
  }

  positionOf(vertex: number): Vec3 {
    return [
      this.positions[vertex * 3] ?? 0,
      this.positions[vertex * 3 + 1] ?? 0,
      this.positions[vertex * 3 + 2] ?? 0,
    ]
  }

  faceOf(triangle: number): [number, number, number] | null {
    const base = triangle * 3
    const a = this.faces[base]
    const b = this.faces[base + 1]
    const c = this.faces[base + 2]
    if (a === undefined || b === undefined || c === undefined) return null
    if (a < 0 || b < 0 || c < 0) return null
    return [a, b, c]
  }

  isAliveVertex(vertex: number): boolean {
    return (this.vertexFaces.get(vertex)?.size ?? 0) > 0
  }

  vertexFacesOf(vertex: number): Set<number> | undefined {
    return this.vertexFaces.get(vertex)
  }

  edgeFacesOf(key: string): Set<number> | undefined {
    return this.edgeFaces.get(key)
  }

  hasEdge(a: number, b: number): boolean {
    return this.edgeFaces.has(edgeKey(a, b))
  }

  /** 面的第三个顶点（面含 `a`、`b` 时）；否则 `null`。 */
  oppositeVertex(triangle: number, a: number, b: number): number | null {
    const verts = this.faceOf(triangle)
    if (verts === null) return null
    for (const vertex of verts) {
      if (vertex !== a && vertex !== b) return vertex
    }
    return null
  }

  /** 顶点一圈邻居（唯一）。 */
  neighbors(vertex: number): Set<number> {
    const result = new Set<number>()
    const faces = this.vertexFaces.get(vertex)
    if (faces === undefined) return result
    for (const triangle of faces) {
      const verts = this.faceOf(triangle)
      if (verts === null) continue
      for (const other of verts) {
        if (other !== vertex) result.add(other)
      }
    }
    return result
  }

  /** 边界顶点：邻接至少一条只被 1 个面使用的边。 */
  boundaryVertexSet(): Set<number> {
    const boundary = new Set<number>()
    const triangleCount = this.faces.length / 3
    for (let triangle = 0; triangle < triangleCount; triangle += 1) {
      const verts = this.faceOf(triangle)
      if (verts === null) continue
      for (let corner = 0; corner < 3; corner += 1) {
        const from = verts[corner] ?? 0
        const to = verts[(corner + 1) % 3] ?? 0
        if (from === to) continue
        const uses = this.edgeFaces.get(edgeKey(from, to))
        if (uses !== undefined && uses.size === 1) {
          boundary.add(from)
          boundary.add(to)
        }
      }
    }
    return boundary
  }

  /** 顶点的边界邻居（只经边界边相连）；用于沿边界松弛。 */
  boundaryNeighbours(vertex: number): number[] {
    const result = new Set<number>()
    const faces = this.vertexFaces.get(vertex)
    if (faces === undefined) return []
    for (const triangle of faces) {
      const verts = this.faceOf(triangle)
      if (verts === null) continue
      for (let corner = 0; corner < 3; corner += 1) {
        const from = verts[corner] ?? 0
        const to = verts[(corner + 1) % 3] ?? 0
        if (from === to) continue
        if (from !== vertex && to !== vertex) continue
        const uses = this.edgeFaces.get(edgeKey(from, to))
        if (uses !== undefined && uses.size === 1) {
          result.add(from === vertex ? to : from)
        }
      }
    }
    return [...result]
  }

  /** 当前所有无向边（按三角形下标顺序生成，保证确定性）。 */
  edges(): RemeshEdge[] {
    const edges: RemeshEdge[] = []
    const seen = new Set<string>()
    const triangleCount = this.faces.length / 3
    for (let triangle = 0; triangle < triangleCount; triangle += 1) {
      const verts = this.faceOf(triangle)
      if (verts === null) continue
      for (let corner = 0; corner < 3; corner += 1) {
        const first = verts[corner] ?? 0
        const second = verts[(corner + 1) % 3] ?? 0
        if (first === second) continue
        const key = edgeKey(first, second)
        if (seen.has(key)) continue
        seen.add(key)
        const a = Math.min(first, second)
        const b = Math.max(first, second)
        edges.push({
          key,
          a,
          b,
          length: this.distance(a, b),
          faceCount: this.edgeFaces.get(key)?.size ?? 0,
        })
      }
    }
    return edges
  }

  toIndices(): Uint32Array {
    const indices: number[] = []
    const triangleCount = this.faces.length / 3
    for (let triangle = 0; triangle < triangleCount; triangle += 1) {
      const verts = this.faceOf(triangle)
      if (verts === null) continue
      indices.push(verts[0], verts[1], verts[2])
    }
    return new Uint32Array(indices)
  }

  toPositions(): Float32Array {
    return new Float32Array(this.positions)
  }

  private distance(a: number, b: number): number {
    const ax = this.positions[a * 3] ?? 0
    const ay = this.positions[a * 3 + 1] ?? 0
    const az = this.positions[a * 3 + 2] ?? 0
    const bx = this.positions[b * 3] ?? 0
    const by = this.positions[b * 3 + 1] ?? 0
    const bz = this.positions[b * 3 + 2] ?? 0
    return Math.hypot(bx - ax, by - ay, bz - az)
  }

  private attachFace(triangle: number, verts: readonly [number, number, number]): void {
    for (let corner = 0; corner < 3; corner += 1) {
      const from = verts[corner] ?? 0
      const to = verts[(corner + 1) % 3] ?? 0
      if (from === to) continue
      const key = edgeKey(from, to)
      let uses = this.edgeFaces.get(key)
      if (uses === undefined) {
        uses = new Set<number>()
        this.edgeFaces.set(key, uses)
      }
      uses.add(triangle)
    }
    for (const vertex of verts) {
      let faces = this.vertexFaces.get(vertex)
      if (faces === undefined) {
        faces = new Set<number>()
        this.vertexFaces.set(vertex, faces)
      }
      faces.add(triangle)
    }
  }

  private detachFace(triangle: number, verts: readonly [number, number, number]): void {
    for (let corner = 0; corner < 3; corner += 1) {
      const from = verts[corner] ?? 0
      const to = verts[(corner + 1) % 3] ?? 0
      if (from === to) continue
      const key = edgeKey(from, to)
      const uses = this.edgeFaces.get(key)
      if (uses !== undefined) {
        uses.delete(triangle)
        if (uses.size === 0) this.edgeFaces.delete(key)
      }
    }
    for (const vertex of verts) {
      const faces = this.vertexFaces.get(vertex)
      if (faces !== undefined) {
        faces.delete(triangle)
        if (faces.size === 0) this.vertexFaces.delete(vertex)
      }
    }
  }
}

/* ─────────────────────────── split ─────────────────────────── */

/** 把长边中点插进去；每个原始长边只处理一次，共享边两侧拿到同一个中点。 */
function splitLongEdges(
  topology: RemeshTopology,
  targetEdgeLength: number,
  maxTriangles: number,
): void {
  const longEdges = topology.edges().filter((edge) => edge.length > SPLIT_RATIO * targetEdgeLength)
  for (const edge of longEdges) {
    const uses = topology.edgeFacesOf(edge.key)
    if (uses === undefined) continue
    // 先拍快照：拆分过程中边表会变化，但这条边两侧的面在循环里仍然是活的。
    const faces = [...uses]
    if (faces.length === 0) continue
    const a = edge.a
    const b = edge.b
    const pa = topology.positionOf(a)
    const pb = topology.positionOf(b)
    const midpoint = topology.addVertex(
      (pa[0] + pb[0]) / 2,
      (pa[1] + pb[1]) / 2,
      (pa[2] + pb[2]) / 2,
    )
    for (const triangle of faces) {
      const verts = topology.faceOf(triangle)
      if (verts === null) continue
      const split = splitTriangleByEdge(verts, a, b, midpoint)
      if (split === null) continue
      if (topology.triangleCount + 1 > maxTriangles) {
        throw meshError(
          'mesh-operation-failed',
          `重网格细分将超过 maxTriangles ${maxTriangles}；请提高上限或增大 targetEdgeLength`,
          'maxTriangles',
        )
      }
      topology.removeFace(triangle)
      topology.addFace(split[0][0], split[0][1], split[0][2])
      topology.addFace(split[1][0], split[1][1], split[1][2])
    }
  }
}

/**
 * 按一条有向边把三角形一分为二。
 *
 * 返回的两块严格保持原绕向：若面里出现有向边 `u→v`（`{u,v}` 即目标边），
 * 第三点是 `w`，那么两块是 `(u, m, w)` 与 `(m, v, w)`。
 */
function splitTriangleByEdge(
  verts: readonly [number, number, number],
  a: number,
  b: number,
  midpoint: number,
): readonly [readonly [number, number, number], readonly [number, number, number]] | null {
  const [x, y, z] = verts
  const candidates: readonly [number, number, number][] = [
    [x, y, z],
    [y, z, x],
    [z, x, y],
  ]
  for (const [first, second, third] of candidates) {
    if ((first === a && second === b) || (first === b && second === a)) {
      return [
        [first, midpoint, third],
        [midpoint, second, third],
      ]
    }
  }
  return null
}

/* ─────────────────────────── collapse ─────────────────────────── */

/**
 * 合并短边。
 *
 * 先按长度升序、再按键排序，让同输入的结果完全可复现。每个候选在**当前**
 * 拓扑上重新检查（前面的塌缩可能已经让它失效）。
 */
function collapseShortEdges(
  topology: RemeshTopology,
  targetEdgeLength: number,
  preserveBoundary: boolean,
): void {
  const shortEdges = topology
    .edges()
    .filter((edge) => edge.length < COLLAPSE_RATIO * targetEdgeLength)
  shortEdges.sort(
    (left, right) => left.length - right.length || left.key.localeCompare(right.key),
  )
  // 边界/特征集在这一轮开始时统计一次；允许处理边界（preserveBoundary=false）时，
  // 后续塌缩可能改变边界归属，属于已知的近似（不影响流形性）。
  const boundary = topology.boundaryVertexSet()
  const features = classifyFeatures(topology)
  // 一次 sweep 里每个顶点最多参与一次合并：否则塌缩会"链式"连锁
  // （一个顶点吸收多个邻居），边界/折痕多边形会被过度减边，体积掉得比目标多。
  const touched = new Set<number>()
  for (const edge of shortEdges) {
    const uses = topology.edgeFacesOf(edge.key)
    // 边界边（1 个面）一律不塌缩：会把边界顶点并掉、洞口形状不可控。
    if (uses === undefined || uses.size !== 2) continue
    const a = edge.a
    const b = edge.b
    if (touched.has(a) || touched.has(b)) continue
    if (!topology.isAliveVertex(a) || !topology.isAliveVertex(b)) continue
    if (preserveBoundary && (boundary.has(a) || boundary.has(b))) continue
    const faces = [...uses]
    const firstFace = faces[0]
    const secondFace = faces[1]
    if (firstFace === undefined || secondFace === undefined) continue
    const oppositeFirst = topology.oppositeVertex(firstFace, a, b)
    const oppositeSecond = topology.oppositeVertex(secondFace, a, b)
    if (oppositeFirst === null || oppositeSecond === null) continue

    const kindA = features.kinds.get(a) ?? SMOOTH_VERTEX
    const kindB = features.kinds.get(b) ?? SMOOTH_VERTEX
    // 尖角点不参与合并：立方体的 8 个角一旦被并掉，投影会落到面上，体积就回不来。
    if (kindA === CORNER_VERTEX || kindB === CORNER_VERTEX) continue

    const neighboursA = topology.neighbors(a)
    const neighboursB = topology.neighbors(b)
    let common = 0
    for (const vertex of neighboursA) {
      if (neighboursB.has(vertex)) common += 1
    }
    // 链接条件：公共邻居必须恰好是两个对顶点，否则塌缩后会出现非流形边/重复面。
    if (common !== 2) continue
    if (!neighboursA.has(oppositeSecond) || !neighboursB.has(oppositeFirst)) continue

    const newValence = neighboursA.size + neighboursB.size - common - 2
    const minValence = boundary.has(a) || boundary.has(b) ? 2 : 3
    if (newValence < minValence || newValence > MAX_VALENCE) continue

    // 合并后的落点必须尊重特征：光滑点对用中点，折痕点保持自己的位置。
    // 若所有情况都用中点，立方体的棱/角会被削掉——投影回最近点也救不回来
    // （最近点是平面上的另一个点），闭合实体体积会明显偏小。
    const pa = topology.positionOf(a)
    const pb = topology.positionOf(b)
    let target: Vec3
    if (kindA === SMOOTH_VERTEX && kindB === SMOOTH_VERTEX) {
      target = [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, (pa[2] + pb[2]) / 2]
    } else if (kindA === kindB) {
      // 两个折痕点：只有共享同一条特征边（同一条棱/边界）才允许合并，
      // 跨折痕合并会把凸起"磨平"。
      if (!features.edges.has(edge.key)) continue
      target = pa
    } else if (kindA > kindB) {
      target = pa
    } else {
      target = pb
    }

    const removed = new Set<number>([firstFace, secondFace])
    if (!survivesMove(topology, a, target[0], target[1], target[2], removed)) continue
    if (!survivesMove(topology, b, target[0], target[1], target[2], removed)) continue

    touched.add(a)
    touched.add(b)
    topology.setPosition(a, target[0], target[1], target[2])
    const remainingFaces = [...(topology.vertexFacesOf(b) ?? [])]
    for (const triangle of remainingFaces) {
      if (removed.has(triangle)) continue
      topology.replaceVertex(triangle, b, a)
    }
    for (const triangle of removed) topology.removeFace(triangle)
  }
}

/**
 * 把顶点 `vertex` 移到 `(nx, ny, nz)` 后，它周围（不含即将删除的）三角形
 * 是否会翻转/退化。
 *
 * 判据是保守的：新法向与旧法向点积必须 > 0，新面积不能比旧面积小 6 个数量级。
 * 布尔"非零面积"不够——共线/共面的细长三角形面积会趋近 0，投影后会抖成折痕。
 */
function survivesMove(
  topology: RemeshTopology,
  vertex: number,
  nx: number,
  ny: number,
  nz: number,
  removed: ReadonlySet<number>,
): boolean {
  const faces = topology.vertexFacesOf(vertex)
  if (faces === undefined) return false
  const movedPoint = (corner: number): Vec3 =>
    corner === vertex ? [nx, ny, nz] : topology.positionOf(corner)
  for (const triangle of faces) {
    if (removed.has(triangle)) continue
    const verts = topology.faceOf(triangle)
    if (verts === null) continue
    const [ia, ib, ic] = verts
    const oldA = topology.positionOf(ia)
    const oldB = topology.positionOf(ib)
    const oldC = topology.positionOf(ic)
    const newA = movedPoint(ia)
    const newB = movedPoint(ib)
    const newC = movedPoint(ic)
    const oldNormal = cross(
      oldB[0] - oldA[0],
      oldB[1] - oldA[1],
      oldB[2] - oldA[2],
      oldC[0] - oldA[0],
      oldC[1] - oldA[1],
      oldC[2] - oldA[2],
    )
    const newNormal = cross(
      newB[0] - newA[0],
      newB[1] - newA[1],
      newB[2] - newA[2],
      newC[0] - newA[0],
      newC[1] - newA[1],
      newC[2] - newA[2],
    )
    const oldLength = Math.hypot(oldNormal[0], oldNormal[1], oldNormal[2])
    const newLength = Math.hypot(newNormal[0], newNormal[1], newNormal[2])
    if (!(newLength > oldLength * 1e-6)) return false
    const dot =
      oldNormal[0] * newNormal[0] + oldNormal[1] * newNormal[1] + oldNormal[2] * newNormal[2]
    if (!(dot > 0)) return false
  }
  return true
}

/* ─────────────────────────── flip ─────────────────────────── */

/**
 * 翻边让价数更接近理想值（内部 6、边界 4）。
 *
 * 只翻内部边；新对角线必须原本不存在（否则会翻出重复面）；只在总偏差**严格
 * 下降**时翻，避免在等值状态来回振荡。
 */
function flipEdges(topology: RemeshTopology): void {
  const boundary = topology.boundaryVertexSet()
  const candidates = topology
    .edges()
    .filter((edge) => edge.faceCount === 2)
    .sort((left, right) => left.key.localeCompare(right.key))
  for (const edge of candidates) {
    const uses = topology.edgeFacesOf(edge.key)
    if (uses === undefined || uses.size !== 2) continue
    const faces = [...uses]
    const firstFace = faces[0]
    const secondFace = faces[1]
    if (firstFace === undefined || secondFace === undefined) continue
    const firstVerts = topology.faceOf(firstFace)
    const secondVerts = topology.faceOf(secondFace)
    if (firstVerts === null || secondVerts === null) continue
    const directed = directedEdge(firstVerts, edge.a, edge.b)
    if (directed === null) continue
    const u = directed[0]
    const v = directed[1]
    const c = directed[2]
    const d = topology.oppositeVertex(secondFace, edge.a, edge.b)
    if (d === null || c === d) continue
    // 新对角线 c-d 已存在时翻转会产生重复面。
    if (topology.hasEdge(c, d)) continue

    const valenceU = topology.neighbors(u).size
    const valenceV = topology.neighbors(v).size
    const valenceC = topology.neighbors(c).size
    const valenceD = topology.neighbors(d).size
    const targetOf = (vertex: number): number => (boundary.has(vertex) ? 4 : 6)
    const before =
      Math.abs(valenceU - targetOf(u)) +
      Math.abs(valenceV - targetOf(v)) +
      Math.abs(valenceC - targetOf(c)) +
      Math.abs(valenceD - targetOf(d))
    const after =
      Math.abs(valenceU - 1 - targetOf(u)) +
      Math.abs(valenceV - 1 - targetOf(v)) +
      Math.abs(valenceC + 1 - targetOf(c)) +
      Math.abs(valenceD + 1 - targetOf(d))
    if (after >= before) continue

    const pa = topology.positionOf(u)
    const pb = topology.positionOf(v)
    const pc = topology.positionOf(c)
    const pd = topology.positionOf(d)
    const oldNormal = cross(
      pb[0] - pa[0],
      pb[1] - pa[1],
      pb[2] - pa[2],
      pc[0] - pa[0],
      pc[1] - pa[1],
      pc[2] - pa[2],
    )
    const secondOldNormal = cross(
      pa[0] - pb[0],
      pa[1] - pb[1],
      pa[2] - pb[2],
      pd[0] - pb[0],
      pd[1] - pb[1],
      pd[2] - pb[2],
    )
    const reference: [number, number, number] = [
      oldNormal[0] + secondOldNormal[0],
      oldNormal[1] + secondOldNormal[1],
      oldNormal[2] + secondOldNormal[2],
    ]
    const newFirst = cross(
      pd[0] - pa[0],
      pd[1] - pa[1],
      pd[2] - pa[2],
      pc[0] - pa[0],
      pc[1] - pa[1],
      pc[2] - pa[2],
    )
    const newSecond = cross(
      pc[0] - pd[0],
      pc[1] - pd[1],
      pc[2] - pd[2],
      pb[0] - pd[0],
      pb[1] - pd[1],
      pb[2] - pd[2],
    )
    const oldScale = Math.max(
      Math.hypot(oldNormal[0], oldNormal[1], oldNormal[2]),
      Math.hypot(secondOldNormal[0], secondOldNormal[1], secondOldNormal[2]),
    )
    if (!isAcceptableFlip(newFirst, reference, oldScale)) continue
    if (!isAcceptableFlip(newSecond, reference, oldScale)) continue

    topology.removeFace(firstFace)
    topology.removeFace(secondFace)
    topology.addFace(u, d, c)
    topology.addFace(d, v, c)
  }
}

/** 新三角面相对参考法向不翻转、面积不退化。 */
function isAcceptableFlip(
  normal: readonly [number, number, number],
  reference: readonly [number, number, number],
  oldScale: number,
): boolean {
  const length = Math.hypot(normal[0], normal[1], normal[2])
  if (!(length > oldScale * 1e-6)) return false
  const dot = normal[0] * reference[0] + normal[1] * reference[1] + normal[2] * reference[2]
  return dot > 0
}

/** 面里出现的有向边（`a→b` 或 `b→a`）：返回 `[起点, 终点, 第三点]`。 */
function directedEdge(
  verts: readonly [number, number, number],
  a: number,
  b: number,
): [number, number, number] | null {
  const [x, y, z] = verts
  const rotations: readonly [number, number, number][] = [
    [x, y, z],
    [y, z, x],
    [z, x, y],
  ]
  for (const [first, second, third] of rotations) {
    if ((first === a && second === b) || (first === b && second === a)) {
      return [first, second, third]
    }
  }
  return null
}

/* ─────────────────────────── relax ─────────────────────────── */

/**
 * 切向 Laplacian 松弛：Jacobian 更新（先算完再统一写回），避免顶点顺序影响结果。
 *
 * 边界顶点只在边界折线上移动；两个边界邻居夹角 < 150° 的顶点视为拐角，钉住
 * 不动——矩形/立方体开口的边界靠这条规则才不会被"抹圆"。
 */
function relaxTangential(topology: RemeshTopology, preserveBoundary: boolean): void {
  const vertexCount = topology.positions.length / 3
  const normals = computeVertexNormals(topology.toPositions(), topology.toIndices())
  const boundary = topology.boundaryVertexSet()
  const features = classifyFeatures(topology).kinds
  const updates: number[] = []
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    if (!topology.isAliveVertex(vertex)) continue
    const position = topology.positionOf(vertex)
    if (preserveBoundary && boundary.has(vertex)) {
      const boundaryNeighbours = topology.boundaryNeighbours(vertex)
      if (boundaryNeighbours.length !== 2) continue
      const first = topology.positionOf(boundaryNeighbours[0] ?? 0)
      const second = topology.positionOf(boundaryNeighbours[1] ?? 0)
      if (isCorner(position, first, second)) continue
      const segmentX = second[0] - first[0]
      const segmentY = second[1] - first[1]
      const segmentZ = second[2] - first[2]
      const segmentLength = Math.hypot(segmentX, segmentY, segmentZ)
      if (!(segmentLength > 0)) continue
      const midX = (first[0] + second[0]) / 2
      const midY = (first[1] + second[1]) / 2
      const midZ = (first[2] + second[2]) / 2
      const displacementX = midX - position[0]
      const displacementY = midY - position[1]
      const displacementZ = midZ - position[2]
      // 只保留沿边界切向的分量：边界点不离开边界折线。
      const along =
        (displacementX * segmentX + displacementY * segmentY + displacementZ * segmentZ) /
        (segmentLength * segmentLength)
      const stepX = segmentX * along * RELAXATION_FACTOR
      const stepY = segmentY * along * RELAXATION_FACTOR
      const stepZ = segmentZ * along * RELAXATION_FACTOR
      pushUpdate(updates, vertex, position[0] + stepX, position[1] + stepY, position[2] + stepZ)
      continue
    }
    // 硬边/尖角上的顶点只允许沿特征线移动；这里直接钉住（投影已经保证位置）。
    if (features.has(vertex)) continue
    const neighbours = topology.neighbors(vertex)
    if (neighbours.size < 3) continue
    let sumX = 0
    let sumY = 0
    let sumZ = 0
    for (const neighbour of neighbours) {
      const point = topology.positionOf(neighbour)
      sumX += point[0]
      sumY += point[1]
      sumZ += point[2]
    }
    const count = neighbours.size
    const dx = sumX / count - position[0]
    const dy = sumY / count - position[1]
    const dz = sumZ / count - position[2]
    const nx = normals[vertex * 3] ?? 0
    const ny = normals[vertex * 3 + 1] ?? 0
    const nz = normals[vertex * 3 + 2] ?? 0
    const normalComponent = dx * nx + dy * ny + dz * nz
    const tx = dx - nx * normalComponent
    const ty = dy - ny * normalComponent
    const tz = dz - nz * normalComponent
    pushUpdate(
      updates,
      vertex,
      position[0] + tx * RELAXATION_FACTOR,
      position[1] + ty * RELAXATION_FACTOR,
      position[2] + tz * RELAXATION_FACTOR,
    )
  }
  for (let index = 0; index < updates.length; index += 4) {
    topology.setPosition(
      updates[index] ?? 0,
      updates[index + 1] ?? 0,
      updates[index + 2] ?? 0,
      updates[index + 3] ?? 0,
    )
  }
}

/**
 * 顶点/边特征分类（按当前几何计算，每轮迭代重新算一次）。
 *
 * - 顶点：把一圈面法向按 30° 阈值聚类，1 类 = 光滑、2 类 = 折痕、≥3 类 = 尖角；
 * - 边：两侧面法向夹角 > 30°（或本身就是边界边）= 特征边。
 *
 * 这两类信息只用于约束**合并落点与松弛方向**，不参与拓扑合法性判定。
 */
interface FeatureInfo {
  readonly kinds: Map<number, number>
  readonly edges: Set<string>
}

function classifyFeatures(topology: RemeshTopology): FeatureInfo {
  // 第一遍：面法向，顺手按顶点聚合（每个面法向只算一次）。
  const faceNormals: (readonly [number, number, number] | null)[] = []
  const normalsByVertex = new Map<number, (readonly [number, number, number])[]>()
  const faceSlots = topology.faceSlotCount
  for (let triangle = 0; triangle < faceSlots; triangle += 1) {
    const verts = topology.faceOf(triangle)
    if (verts === null) {
      faceNormals.push(null)
      continue
    }
    const [ia, ib, ic] = verts
    const a = topology.positionOf(ia)
    const b = topology.positionOf(ib)
    const c = topology.positionOf(ic)
    const normal = cross(
      b[0] - a[0],
      b[1] - a[1],
      b[2] - a[2],
      c[0] - a[0],
      c[1] - a[1],
      c[2] - a[2],
    )
    const length = Math.hypot(normal[0], normal[1], normal[2])
    if (!(length > 0)) {
      faceNormals.push(null)
      continue
    }
    const unit: readonly [number, number, number] = [
      normal[0] / length,
      normal[1] / length,
      normal[2] / length,
    ]
    faceNormals.push(unit)
    for (const vertex of verts) {
      let list = normalsByVertex.get(vertex)
      if (list === undefined) {
        list = []
        normalsByVertex.set(vertex, list)
      }
      list.push(unit)
    }
  }

  const kinds = new Map<number, number>()
  for (const [vertex, normals] of normalsByVertex) {
    const clusters: (readonly [number, number, number])[] = []
    for (const normal of normals) {
      let matched = false
      for (const representative of clusters) {
        const dot =
          normal[0] * representative[0] +
          normal[1] * representative[1] +
          normal[2] * representative[2]
        if (dot >= FEATURE_ANGLE_COS) {
          matched = true
          break
        }
      }
      if (!matched) clusters.push(normal)
    }
    kinds.set(
      vertex,
      clusters.length >= 3
        ? CORNER_VERTEX
        : clusters.length === 2
          ? CREASE_VERTEX
          : SMOOTH_VERTEX,
    )
  }

  // 第二遍：特征边。边界边没有两侧面，按边界处理（也算特征边）。
  const edges = new Set<string>()
  for (const edge of topology.edges()) {
    if (edge.faceCount === 1 || edge.faceCount > 2) {
      edges.add(edge.key)
      continue
    }
    const uses = topology.edgeFacesOf(edge.key)
    if (uses === undefined) continue
    const faceIds = [...uses]
    const firstFace = faceIds[0]
    const secondFace = faceIds[1]
    if (firstFace === undefined || secondFace === undefined) continue
    const firstNormal = faceNormals[firstFace]
    const secondNormal = faceNormals[secondFace]
    if (firstNormal === null || firstNormal === undefined) continue
    if (secondNormal === null || secondNormal === undefined) continue
    const dot =
      firstNormal[0] * secondNormal[0] +
      firstNormal[1] * secondNormal[1] +
      firstNormal[2] * secondNormal[2]
    if (dot < FEATURE_ANGLE_COS) edges.add(edge.key)
  }
  return { kinds, edges }
}

/** 边界拐角：两个边界邻居方向的内角 < 150°（直边 = 180°，不算拐角）。 */
function isCorner(position: Vec3, first: Vec3, second: Vec3): boolean {
  const ux = first[0] - position[0]
  const uy = first[1] - position[1]
  const uz = first[2] - position[2]
  const vx = second[0] - position[0]
  const vy = second[1] - position[1]
  const vz = second[2] - position[2]
  const uLength = Math.hypot(ux, uy, uz)
  const vLength = Math.hypot(vx, vy, vz)
  if (!(uLength > 0) || !(vLength > 0)) return true
  const cos = (ux * vx + uy * vy + uz * vz) / (uLength * vLength)
  return cos > CORNER_COS
}

function pushUpdate(
  updates: number[],
  vertex: number,
  x: number,
  y: number,
  z: number,
): void {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return
  updates.push(vertex, x, y, z)
}

/* ─────────────────────────── project ─────────────────────────── */

/** 把顶点投影回原始网格（边界顶点投到原始边界折线）。 */
function projectVertices(
  topology: RemeshTopology,
  surface: SurfaceProjector,
  boundarySegments: BoundaryProjector | null,
  preserveBoundary: boolean,
): void {
  const vertexCount = topology.positions.length / 3
  const boundary = boundarySegments === null ? null : topology.boundaryVertexSet()
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    if (!topology.isAliveVertex(vertex)) continue
    const position = topology.positionOf(vertex)
    const projected =
      preserveBoundary && boundary !== null && boundarySegments !== null && boundary.has(vertex)
        ? boundarySegments.project(position[0], position[1], position[2])
        : surface.project(position[0], position[1], position[2])
    if (projected === null) continue
    topology.setPosition(vertex, projected[0], projected[1], projected[2])
  }
}

/**
 * 原网格最近点查询（均匀网格加速）。
 *
 * 格子尺寸同时受两个约束：
 *  - 平均每个三角形跨少量格子（`包围盒对角线 / √T`）；
 *  - 单个超长三角形每轴最多跨 {@link MAX_CELLS_PER_TRIANGLE_AXIS} 格，避免
 *    "一个大三角形 + 很多小三角形"把索引撑爆。
 *
 * 查询按 Chebyshev 环扩张：处理完第 r 环后，剩下的环至少离查询点 `r·cellSize`，
 * 所以当当前最近距离 ≤ `r·cellSize` 时即可停止——结果与暴力最近点一致。
 */
class SurfaceProjector {
  private readonly positions: Float32Array
  private readonly indices: Uint32Array
  private readonly origin: Vec3
  private readonly cellSize: number
  private readonly cells = new Map<string, number[]>()
  private readonly ringLimit: number

  constructor(mesh: MeshData) {
    this.positions = mesh.positions
    this.indices = mesh.indices
    const bounds = computeBounds(mesh)
    const min: Vec3 = bounds?.min ?? [0, 0, 0]
    const max: Vec3 = bounds?.max ?? [0, 0, 0]
    this.origin = min
    const extentX = max[0] - min[0]
    const extentY = max[1] - min[1]
    const extentZ = max[2] - min[2]
    const maxExtent = Math.max(extentX, extentY, extentZ)
    const triangleCount = Math.max(1, Math.floor(mesh.indices.length / 3))
    const averageGrid = maxExtent / Math.max(8, Math.ceil(Math.sqrt(triangleCount)))
    const longTriangleGrid = maxTriangleExtent(mesh) / MAX_CELLS_PER_TRIANGLE_AXIS
    this.cellSize = Math.max(averageGrid, longTriangleGrid, 1e-9)
    this.indexTriangles()
    const maxCell = Math.max(
      Math.ceil(extentX / this.cellSize),
      Math.ceil(extentY / this.cellSize),
      Math.ceil(extentZ / this.cellSize),
    )
    this.ringLimit = Math.min(MAX_PROJECTION_RINGS, maxCell + 1)
  }

  /** 返回最近点；网格为空时返回 `null`。 */
  project(x: number, y: number, z: number): Vec3 | null {
    if (this.indices.length === 0) return null
    const originX = this.origin[0]
    const originY = this.origin[1]
    const originZ = this.origin[2]
    const cellX = Math.floor((x - originX) / this.cellSize)
    const cellY = Math.floor((y - originY) / this.cellSize)
    const cellZ = Math.floor((z - originZ) / this.cellSize)
    let bestSquared = Number.POSITIVE_INFINITY
    let bestX = x
    let bestY = y
    let bestZ = z
    for (let ring = 0; ring <= this.ringLimit; ring += 1) {
      this.visitRing(cellX, cellY, cellZ, ring, (triangles) => {
        for (const triangle of triangles) {
          const closest = this.closestPointOnTriangle(triangle, x, y, z)
          if (closest === null) continue
          const dx = closest[0] - x
          const dy = closest[1] - y
          const dz = closest[2] - z
          const squared = dx * dx + dy * dy + dz * dz
          if (squared < bestSquared) {
            bestSquared = squared
            bestX = closest[0]
            bestY = closest[1]
            bestZ = closest[2]
          }
        }
      })
      if (bestSquared === Number.POSITIVE_INFINITY) continue
      if (bestSquared === 0) break
      // 处理完第 r 环后，未访问的环至少距查询点 r·cellSize。
      if (ring >= 1 && bestSquared <= (ring * this.cellSize) ** 2) break
    }
    if (bestSquared === Number.POSITIVE_INFINITY) return null
    return [bestX, bestY, bestZ]
  }

  private indexTriangles(): void {
    const triangleCount = Math.floor(this.indices.length / 3)
    for (let triangle = 0; triangle < triangleCount; triangle += 1) {
      const ia = this.indices[triangle * 3] ?? 0
      const ib = this.indices[triangle * 3 + 1] ?? 0
      const ic = this.indices[triangle * 3 + 2] ?? 0
      const ax = this.positions[ia * 3] ?? 0
      const ay = this.positions[ia * 3 + 1] ?? 0
      const az = this.positions[ia * 3 + 2] ?? 0
      const bx = this.positions[ib * 3] ?? 0
      const by = this.positions[ib * 3 + 1] ?? 0
      const bz = this.positions[ib * 3 + 2] ?? 0
      const cx = this.positions[ic * 3] ?? 0
      const cy = this.positions[ic * 3 + 1] ?? 0
      const cz = this.positions[ic * 3 + 2] ?? 0
      const minX = Math.floor((Math.min(ax, bx, cx) - this.origin[0]) / this.cellSize)
      const minY = Math.floor((Math.min(ay, by, cy) - this.origin[1]) / this.cellSize)
      const minZ = Math.floor((Math.min(az, bz, cz) - this.origin[2]) / this.cellSize)
      const maxX = Math.floor((Math.max(ax, bx, cx) - this.origin[0]) / this.cellSize)
      const maxY = Math.floor((Math.max(ay, by, cy) - this.origin[1]) / this.cellSize)
      const maxZ = Math.floor((Math.max(az, bz, cz) - this.origin[2]) / this.cellSize)
      for (let gx = minX; gx <= maxX; gx += 1) {
        for (let gy = minY; gy <= maxY; gy += 1) {
          for (let gz = minZ; gz <= maxZ; gz += 1) {
            const key = `${gx},${gy},${gz}`
            let bucket = this.cells.get(key)
            if (bucket === undefined) {
              bucket = []
              this.cells.set(key, bucket)
            }
            bucket.push(triangle)
          }
        }
      }
    }
  }

  /** 遍历第 `ring` 层格子（按确定顺序，便于复现）。 */
  private visitRing(
    cellX: number,
    cellY: number,
    cellZ: number,
    ring: number,
    visit: (triangles: readonly number[]) => void,
  ): void {
    if (ring === 0) {
      const bucket = this.cells.get(`${cellX},${cellY},${cellZ}`)
      if (bucket !== undefined) visit(bucket)
      return
    }
    const visitCell = (gx: number, gy: number, gz: number): void => {
      const bucket = this.cells.get(`${gx},${gy},${gz}`)
      if (bucket !== undefined) visit(bucket)
    }
    for (let dx = -ring; dx <= ring; dx += 1) {
      for (let dy = -ring; dy <= ring; dy += 1) {
        visitCell(cellX + dx, cellY + dy, cellZ + ring)
        visitCell(cellX + dx, cellY + dy, cellZ - ring)
      }
    }
    for (let dz = -ring + 1; dz <= ring - 1; dz += 1) {
      for (let dx = -ring; dx <= ring; dx += 1) {
        visitCell(cellX + dx, cellY + ring, cellZ + dz)
        visitCell(cellX + dx, cellY - ring, cellZ + dz)
      }
    }
    for (let dz = -ring + 1; dz <= ring - 1; dz += 1) {
      for (let dy = -ring + 1; dy <= ring - 1; dy += 1) {
        visitCell(cellX + ring, cellY + dy, cellZ + dz)
        visitCell(cellX - ring, cellY + dy, cellZ + dz)
      }
    }
  }

  /** 三角形上的最近点（Ericson 的 barycentric 区域判定）。 */
  private closestPointOnTriangle(triangle: number, x: number, y: number, z: number): Vec3 | null {
    const ia = this.indices[triangle * 3] ?? 0
    const ib = this.indices[triangle * 3 + 1] ?? 0
    const ic = this.indices[triangle * 3 + 2] ?? 0
    const ax = this.positions[ia * 3] ?? 0
    const ay = this.positions[ia * 3 + 1] ?? 0
    const az = this.positions[ia * 3 + 2] ?? 0
    const bx = this.positions[ib * 3] ?? 0
    const by = this.positions[ib * 3 + 1] ?? 0
    const bz = this.positions[ib * 3 + 2] ?? 0
    const cx = this.positions[ic * 3] ?? 0
    const cy = this.positions[ic * 3 + 1] ?? 0
    const cz = this.positions[ic * 3 + 2] ?? 0
    const abX = bx - ax
    const abY = by - ay
    const abZ = bz - az
    const acX = cx - ax
    const acY = cy - ay
    const acZ = cz - az
    const apX = x - ax
    const apY = y - ay
    const apZ = z - az
    const d1 = abX * apX + abY * apY + abZ * apZ
    const d2 = acX * apX + acY * apY + acZ * apZ
    if (d1 <= 0 && d2 <= 0) return [ax, ay, az]
    const bpX = x - bx
    const bpY = y - by
    const bpZ = z - bz
    const d3 = abX * bpX + abY * bpY + abZ * bpZ
    const d4 = acX * bpX + acY * bpY + acZ * bpZ
    if (d3 >= 0 && d4 <= d3) return [bx, by, bz]
    const vc = d1 * d4 - d3 * d2
    if (vc <= 0 && d1 >= 0 && d3 <= 0) {
      const t = d1 / (d1 - d3)
      return [ax + abX * t, ay + abY * t, az + abZ * t]
    }
    const cpX = x - cx
    const cpY = y - cy
    const cpZ = z - cz
    const d5 = abX * cpX + abY * cpY + abZ * cpZ
    const d6 = acX * cpX + acY * cpY + acZ * cpZ
    if (d6 >= 0 && d5 <= d6) return [cx, cy, cz]
    const vb = d5 * d2 - d1 * d6
    if (vb <= 0 && d2 >= 0 && d6 <= 0) {
      const t = d2 / (d2 - d6)
      return [ax + acX * t, ay + acY * t, az + acZ * t]
    }
    const va = d3 * d6 - d5 * d4
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
      const t = (d4 - d3) / (d4 - d3 + (d5 - d6))
      return [bx + (cx - bx) * t, by + (cy - by) * t, bz + (cz - bz) * t]
    }
    const denominator = va + vb + vc
    if (!(Math.abs(denominator) > 1e-30)) {
      // 退化三角形（面积≈0）：退回"三个顶点里最近的那个"，不产生 NaN。
      return nearestVertex(ax, ay, az, bx, by, bz, cx, cy, cz, x, y, z)
    }
    const v = vb / denominator
    const w = vc / denominator
    return [ax + abX * v + acX * w, ay + abY * v + acY * w, az + abZ * v + acZ * w]
  }
}

/** 三角形 AABB 的最长轴跨度。 */
function maxTriangleExtent(mesh: MeshData): number {
  let longest = 0
  const triangleCount = Math.floor(mesh.indices.length / 3)
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const ia = mesh.indices[triangle * 3] ?? 0
    const ib = mesh.indices[triangle * 3 + 1] ?? 0
    const ic = mesh.indices[triangle * 3 + 2] ?? 0
    const ax = mesh.positions[ia * 3] ?? 0
    const ay = mesh.positions[ia * 3 + 1] ?? 0
    const az = mesh.positions[ia * 3 + 2] ?? 0
    const bx = mesh.positions[ib * 3] ?? 0
    const by = mesh.positions[ib * 3 + 1] ?? 0
    const bz = mesh.positions[ib * 3 + 2] ?? 0
    const cx = mesh.positions[ic * 3] ?? 0
    const cy = mesh.positions[ic * 3 + 1] ?? 0
    const cz = mesh.positions[ic * 3 + 2] ?? 0
    const extent = Math.max(
      Math.max(ax, bx, cx) - Math.min(ax, bx, cx),
      Math.max(ay, by, cy) - Math.min(ay, by, cy),
      Math.max(az, bz, cz) - Math.min(az, bz, cz),
    )
    if (extent > longest) longest = extent
  }
  return longest
}

function nearestVertex(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
  x: number,
  y: number,
  z: number,
): Vec3 {
  const da = (ax - x) ** 2 + (ay - y) ** 2 + (az - z) ** 2
  const db = (bx - x) ** 2 + (by - y) ** 2 + (bz - z) ** 2
  const dc = (cx - x) ** 2 + (cy - y) ** 2 + (cz - z) ** 2
  if (da <= db && da <= dc) return [ax, ay, az]
  if (db <= dc) return [bx, by, bz]
  return [cx, cy, cz]
}

/**
 * 原始边界折线最近点（边界顶点专用）。
 *
 * 边界边数量通常远小于三角形数（O(√T) 量级），直接线性扫描足够；这样做也避免
 * 为边界再建一套索引，代码量与出错面都小。
 */
class BoundaryProjector {
  private readonly segments: Float32Array

  constructor(mesh: MeshData) {
    const segmentValues: number[] = []
    for (const [key, use] of collectEdgeUses(mesh)) {
      if (key.startsWith('self:') || use.count !== 1) continue
      const separator = key.indexOf(':')
      if (separator < 0) continue
      const a = Number.parseInt(key.slice(0, separator), 10)
      const b = Number.parseInt(key.slice(separator + 1), 10)
      if (!Number.isInteger(a) || !Number.isInteger(b)) continue
      segmentValues.push(
        mesh.positions[a * 3] ?? 0,
        mesh.positions[a * 3 + 1] ?? 0,
        mesh.positions[a * 3 + 2] ?? 0,
        mesh.positions[b * 3] ?? 0,
        mesh.positions[b * 3 + 1] ?? 0,
        mesh.positions[b * 3 + 2] ?? 0,
      )
    }
    this.segments = new Float32Array(segmentValues)
  }

  /** 边界折线上的最近点；没有边界时返回 `null`。 */
  project(x: number, y: number, z: number): Vec3 | null {
    if (this.segments.length === 0) return null
    let bestSquared = Number.POSITIVE_INFINITY
    let bestX = x
    let bestY = y
    let bestZ = z
    for (let index = 0; index < this.segments.length; index += 6) {
      const ax = this.segments[index] ?? 0
      const ay = this.segments[index + 1] ?? 0
      const az = this.segments[index + 2] ?? 0
      const bx = this.segments[index + 3] ?? 0
      const by = this.segments[index + 4] ?? 0
      const bz = this.segments[index + 5] ?? 0
      const abX = bx - ax
      const abY = by - ay
      const abZ = bz - az
      const lengthSquared = abX * abX + abY * abY + abZ * abZ
      let t = 0
      if (lengthSquared > 0) {
        t = ((x - ax) * abX + (y - ay) * abY + (z - az) * abZ) / lengthSquared
        if (t < 0) t = 0
        if (t > 1) t = 1
      }
      const px = ax + abX * t
      const py = ay + abY * t
      const pz = az + abZ * t
      const dx = px - x
      const dy = py - y
      const dz = pz - z
      const squared = dx * dx + dy * dy + dz * dz
      if (squared < bestSquared) {
        bestSquared = squared
        bestX = px
        bestY = py
        bestZ = pz
      }
    }
    return [bestX, bestY, bestZ]
  }
}

/* ─────────────────────────── 小工具 ─────────────────────────── */

function cross(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): [number, number, number] {
  return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx]
}

function formatNumber(value: number): string {
  return Number(value.toFixed(6)).toString()
}
