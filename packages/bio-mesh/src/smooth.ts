/**
 * 网格平滑纯函数（M2 / P248）：Laplacian 与 Taubin（λ/μ）两种均匀加权平滑。
 *
 * 与 `remesh.ts` 的分工：
 *
 *  - `remesh` 改**拓扑**（裂边/塌边/翻边）追求边长均匀；内部虽然也做切向松弛，
 *    但那只是重网格的一步，不对用户单独开放；
 *  - 本文件只动**顶点位置**、不改拓扑与三角形数，是 Rhino `Smooth` 的语义：
 *    用户看到"同一个网格变光滑了"，而不是"网格被重新剖分了"。
 *
 * 为什么用均匀 Laplacian 而不是余切权重：
 *
 *  - 余切权重在钝角三角形上会出现负权，端到端不稳定（需要额外钳制），
 *    建筑网格（大量长条三角形）恰好最容易触发；
 *  - Rhino/meshoptimizer 的默认平滑同样以均匀邻接为主；要"保形状"用 Taubin
 *    的 λ/μ 交替，而不是靠更花的权重。
 *
 * 两条可选的保护（M2 的 `preserveBoundary` / `preserveFeatures`）：
 *
 *  - **边界**：只被 1 个三角形使用的边上的顶点全部钉住——开口网格/洞口的边界
 *    不会被拉小、包围盒不收缩；关掉后边界按普通顶点移动（会缩边）。
 *  - **特征**：二面角超过 `featureAngleDeg` 的折痕边两端钉住——立方体的棱和角
 *    不会被"抹圆"。特征判定与 `remesh.ts` 的硬边口径同为 30°。
 *
 * Taubin 迭代是 **λ 步 + μ 步**（μ = −λ / (1 − 0.1λ)，经典取值）；它抑制
 * Laplacian 的低频收缩，所以同样轮数下体积更接近输入。`iterations` 对两种方法
 * 都是"轮"数（Taubin 一轮含两次半步）。
 *
 * 纯函数、零依赖：不 import wasm/three/DOM，可以在浏览器、Node 测试与 HTTP 层
 * 复用；内核适配层只负责把结果存进会话并产生新 id。
 */

import { meshError } from './errors.ts'
import {
  computeVolume,
  countBoundaryEdges,
  countNonManifoldEdges,
  isManifold,
} from './geometry.ts'
import { buildMeshData } from './io.ts'
import type { MeshData, MeshInfo, Vec3 } from './types.ts'

/** 平滑方法白名单。 */
export const MESH_SMOOTH_METHODS = ['laplacian', 'taubin'] as const
export type MeshSmoothMethod = (typeof MESH_SMOOTH_METHODS)[number]

/** 缺省方法：Laplacian（最直观，收敛快；收缩由 Taubin 解决）。 */
export const DEFAULT_SMOOTH_METHOD: MeshSmoothMethod = 'laplacian'
/** 缺省迭代轮数。 */
export const DEFAULT_SMOOTH_ITERATIONS = 10
/** 缺省步长 λ（Taubin 的 μ 由 λ 推出）。 */
export const DEFAULT_SMOOTH_FACTOR = 0.5
/** 缺省特征角：与 `remesh.ts` 的硬边阈值一致。 */
export const DEFAULT_SMOOTH_FEATURE_ANGLE = 30
/** 迭代轮数上限：防止调用方用一个巨大数字卡死内核。 */
export const MAX_SMOOTH_ITERATIONS = 100
/** Taubin 的 k 常数（经典取值 0.1，用于由 λ 推 μ）。 */
const TAUBIN_K = 0.1
/** 位移小于该值视为没有移动（Float32 存储噪声以下）。 */
const MOVE_EPSILON = 1e-12

/**
 * 平滑参数。
 *
 * 全部可选：`mesh.smooth` 不带参数时就是"Laplacian 10 轮、保边界、保特征"。
 */
export interface SmoothOptions {
  /** `laplacian`（缺省）或 `taubin`。 */
  readonly method?: MeshSmoothMethod
  /** 迭代轮数（1..100）；缺省 10。 */
  readonly iterations?: number
  /** 步长 λ，`(0, 1]`；缺省 0.5。Taubin 的 μ 由它推出。 */
  readonly factor?: number
  /** 是否钉住边界顶点；缺省 true。 */
  readonly preserveBoundary?: boolean
  /** 是否钉住折痕/尖角顶点；缺省 true。 */
  readonly preserveFeatures?: boolean
  /** 特征角（度），`(0, 180]`；缺省 30。 */
  readonly featureAngleDeg?: number
}

/**
 * 平滑统计（M2）。
 *
 * 平滑不改拓扑，所以这里不重复报边界边/流形（沿用输入值即可）；报的是"动了多少、
 * 钉住了谁、体积怎么变"——用户据此判断一次平滑是否过头。
 */
export interface MeshSmoothStats {
  readonly method: MeshSmoothMethod
  readonly iterations: number
  readonly factor: number
  /** 真正发生位移的顶点数。 */
  readonly movedVertices: number
  /** 因 `preserveBoundary` 被钉住的边界顶点数（0 = 边界可动）。 */
  readonly pinnedBoundaryVertices: number
  /** 因 `preserveFeatures` 被钉住的折痕/尖角顶点数（与边界类别可能重叠）。 */
  readonly pinnedFeatureVertices: number
  /** 最大顶点位移（米）。 */
  readonly maxDisplacement: number
  /** 平滑前的有向体积绝对值（非流形为 0）。 */
  readonly volumeBefore: number
  /** 平滑后的有向体积绝对值（非流形为 0）。 */
  readonly volumeAfter: number
  /** 平滑后的边界边数（拓扑不变，供面板同口径刷新）。 */
  readonly boundaryEdges: number
  /** 平滑后的非流形边数。 */
  readonly nonManifoldEdges: number
  /** 平滑后是否流形（拓扑不变，沿用输入判定）。 */
  readonly manifold: boolean
}

/** 一次平滑的结果（纯函数层）。 */
export interface MeshSmoothOutcome {
  readonly mesh: MeshData
  readonly stats: MeshSmoothStats
}

/** 一次平滑的内核结果：新 meshId + 概要 + 统计。源网格保留。 */
export interface MeshSmoothResult {
  readonly meshId: string
  readonly info: MeshInfo
  readonly stats: MeshSmoothStats
}

interface SmoothSettings {
  readonly method: MeshSmoothMethod
  readonly iterations: number
  readonly factor: number
  readonly preserveBoundary: boolean
  readonly preserveFeatures: boolean
  readonly featureAngleDeg: number
}

function vertexCountOf(mesh: MeshData): number {
  return Math.floor(mesh.positions.length / 3)
}

function triangleCountOf(mesh: MeshData): number {
  return Math.floor(mesh.indices.length / 3)
}

function readSettings(options: SmoothOptions | undefined): SmoothSettings {
  const raw = options ?? {}
  const method = raw.method ?? DEFAULT_SMOOTH_METHOD
  if (!(MESH_SMOOTH_METHODS as readonly string[]).includes(method)) {
    throw meshError(
      'mesh-invalid-parameter',
      `未知平滑方法「${String(method)}」；只支持 ${MESH_SMOOTH_METHODS.join(' / ')}`,
      'method',
    )
  }
  const iterations = raw.iterations ?? DEFAULT_SMOOTH_ITERATIONS
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_SMOOTH_ITERATIONS) {
    throw meshError(
      'mesh-invalid-parameter',
      `iterations 必须是 1..${MAX_SMOOTH_ITERATIONS} 的整数（当前 ${String(iterations)}）`,
      'iterations',
    )
  }
  const factor = raw.factor ?? DEFAULT_SMOOTH_FACTOR
  if (typeof factor !== 'number' || !Number.isFinite(factor) || factor <= 0 || factor > 1) {
    throw meshError(
      'mesh-invalid-parameter',
      `factor 必须在 (0, 1] 内（当前 ${String(factor)}）`,
      'factor',
    )
  }
  const preserveBoundary = raw.preserveBoundary ?? true
  if (typeof preserveBoundary !== 'boolean') {
    throw meshError(
      'mesh-invalid-parameter',
      'preserveBoundary 必须是布尔值',
      'preserveBoundary',
    )
  }
  const preserveFeatures = raw.preserveFeatures ?? true
  if (typeof preserveFeatures !== 'boolean') {
    throw meshError(
      'mesh-invalid-parameter',
      'preserveFeatures 必须是布尔值',
      'preserveFeatures',
    )
  }
  const featureAngleDeg = raw.featureAngleDeg ?? DEFAULT_SMOOTH_FEATURE_ANGLE
  if (
    typeof featureAngleDeg !== 'number' ||
    !Number.isFinite(featureAngleDeg) ||
    featureAngleDeg <= 0 ||
    featureAngleDeg > 180
  ) {
    throw meshError(
      'mesh-invalid-parameter',
      `featureAngleDeg 必须在 (0, 180] 度内（当前 ${String(featureAngleDeg)}）`,
      'featureAngleDeg',
    )
  }
  return { method, iterations, factor, preserveBoundary, preserveFeatures, featureAngleDeg }
}

/** 每个顶点的一组邻居（去重，保持首次出现顺序）与边界/特征标记。 */
interface Adjacency {
  readonly neighbors: readonly (readonly number[])[]
  readonly boundaryVertices: readonly number[]
  readonly featureVertices: readonly number[]
}

function readPosition(positions: ArrayLike<number>, vertex: number): Vec3 {
  return [positions[vertex * 3] ?? 0, positions[vertex * 3 + 1] ?? 0, positions[vertex * 3 + 2] ?? 0]
}

function normalized(x: number, y: number, z: number): Vec3 | null {
  const length = Math.hypot(x, y, z)
  if (!(length > 0) || !Number.isFinite(length)) return null
  return [x / length, y / length, z / length]
}

/** 单位面法向；退化三角形返回 null。 */
function faceNormal(mesh: MeshData, triangle: number): Vec3 | null {
  const ia = mesh.indices[triangle * 3] ?? 0
  const ib = mesh.indices[triangle * 3 + 1] ?? 0
  const ic = mesh.indices[triangle * 3 + 2] ?? 0
  const a = readPosition(mesh.positions, ia)
  const b = readPosition(mesh.positions, ib)
  const c = readPosition(mesh.positions, ic)
  return normalized(
    (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]),
    (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]),
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]),
  )
}

/**
 * 邻接表 + 边界/特征顶点。
 *
 * 边表一次扫三角形建好：被 1 个面使用 = 边界；恰好 2 个面且法向夹角超过特征角
 * = 折痕。索引越界的三角形在这里跳过，最终 `buildMeshData` 会以可操作的
 * `mesh-invalid-parameter` 报出来，不在平滑里猜数据。
 */
function buildAdjacency(mesh: MeshData, featureAngleDeg: number): Adjacency {
  const vertexCount = vertexCountOf(mesh)
  const neighborSets: Set<number>[] = Array.from({ length: vertexCount }, () => new Set<number>())
  const edges = new Map<string, { a: number; b: number; faces: number[] }>()
  const faceCount = triangleCountOf(mesh)
  const normals: (Vec3 | null)[] = []
  for (let triangle = 0; triangle < faceCount; triangle += 1) {
    normals.push(faceNormal(mesh, triangle))
    const ia = mesh.indices[triangle * 3] ?? 0
    const ib = mesh.indices[triangle * 3 + 1] ?? 0
    const ic = mesh.indices[triangle * 3 + 2] ?? 0
    for (const [from, to] of [
      [ia, ib],
      [ib, ic],
      [ic, ia],
    ] as const) {
      if (
        !Number.isInteger(from) ||
        !Number.isInteger(to) ||
        from < 0 ||
        to < 0 ||
        from >= vertexCount ||
        to >= vertexCount ||
        from === to
      ) {
        continue
      }
      neighborSets[from]?.add(to)
      neighborSets[to]?.add(from)
      const key = from < to ? `${from}:${to}` : `${to}:${from}`
      const entry = edges.get(key)
      if (entry === undefined) {
        edges.set(key, { a: from < to ? from : to, b: from < to ? to : from, faces: [triangle] })
      } else {
        entry.faces.push(triangle)
      }
    }
  }

  const boundary = new Set<number>()
  const feature = new Set<number>()
  const cosThreshold = Math.cos((featureAngleDeg * Math.PI) / 180)
  for (const entry of edges.values()) {
    if (entry.faces.length === 1) {
      boundary.add(entry.a)
      boundary.add(entry.b)
      continue
    }
    if (entry.faces.length !== 2) continue
    const first = entry.faces[0]
    const second = entry.faces[1]
    if (first === undefined || second === undefined) continue
    const left = normals[first] ?? null
    const right = normals[second] ?? null
    if (left === null || right === null) continue
    // 二面角 = 面法向夹角的补角方向不重要：法向夹角大 ⇔ 折痕明显。
    const dot = left[0] * right[0] + left[1] * right[1] + left[2] * right[2]
    const clamped = dot < -1 ? -1 : dot > 1 ? 1 : dot
    if (clamped < cosThreshold) {
      feature.add(entry.a)
      feature.add(entry.b)
    }
  }

  const neighbors = neighborSets.map((set) => [...set])
  return {
    neighbors,
    boundaryVertices: [...boundary],
    featureVertices: [...feature],
  }
}

/**
 * 一步均匀 Laplacian：每个可动顶点朝邻居平均位置移动 `weight` 倍。
 *
 * 用 Jacobi（先算全部新位置再一起提交）而不是就地更新：就地更新会让结果依赖
 * 顶点遍历顺序，同一网格换个三角形顺序就得到不同数字，验收无法稳定断言。
 */
function laplacianStep(
  positions: Float64Array,
  movable: readonly number[],
  neighbors: readonly (readonly number[])[],
  weight: number,
): void {
  const next = new Float64Array(positions.length)
  next.set(positions)
  for (const vertex of movable) {
    const list = neighbors[vertex] ?? []
    if (list.length === 0) continue
    let x = 0
    let y = 0
    let z = 0
    for (const neighbor of list) {
      x += positions[neighbor * 3] ?? 0
      y += positions[neighbor * 3 + 1] ?? 0
      z += positions[neighbor * 3 + 2] ?? 0
    }
    const divisor = list.length
    next[vertex * 3] = (positions[vertex * 3] ?? 0) + weight * (x / divisor - (positions[vertex * 3] ?? 0))
    next[vertex * 3 + 1] =
      (positions[vertex * 3 + 1] ?? 0) + weight * (y / divisor - (positions[vertex * 3 + 1] ?? 0))
    next[vertex * 3 + 2] =
      (positions[vertex * 3 + 2] ?? 0) + weight * (z / divisor - (positions[vertex * 3 + 2] ?? 0))
  }
  positions.set(next)
}

/** Taubin 的 μ：由 λ 推出，保证 λ 步的低频收缩被 μ 步抵消。 */
function taubinMu(factor: number): number {
  return -factor / (1 - TAUBIN_K * factor)
}

/**
 * 平滑网格：只改顶点位置，不改索引/三角形数/`faceOfTriangle`。
 *
 * 输出经 `buildMeshData` 重算面积加权顶点法向；调用方不需要自己补。
 */
export function smoothMesh(mesh: MeshData, options?: SmoothOptions): MeshSmoothOutcome {
  const settings = readSettings(options)
  const vertexCount = vertexCountOf(mesh)
  const triangleCount = triangleCountOf(mesh)
  const manifoldBefore = isManifold(mesh)
  const volumeBefore = manifoldBefore ? Math.abs(computeVolume(mesh)) : 0

  if (triangleCount === 0 || vertexCount === 0) {
    // 空网格没有可平滑的东西：不报错（Cleanup 也允许空网格），如实返回零统计。
    const empty = buildMeshData(mesh.positions, mesh.indices, mesh.faceOfTriangle)
    return {
      mesh: empty,
      stats: {
        method: settings.method,
        iterations: settings.iterations,
        factor: settings.factor,
        movedVertices: 0,
        pinnedBoundaryVertices: 0,
        pinnedFeatureVertices: 0,
        maxDisplacement: 0,
        volumeBefore,
        volumeAfter: manifoldBefore ? Math.abs(computeVolume(empty)) : 0,
        boundaryEdges: countBoundaryEdges(empty),
        nonManifoldEdges: countNonManifoldEdges(empty),
        manifold: isManifold(empty),
      },
    }
  }

  const adjacency = buildAdjacency(mesh, settings.featureAngleDeg)
  const pinned = new Uint8Array(vertexCount)
  const pinnedBoundary: number[] = []
  const pinnedFeature: number[] = []
  if (settings.preserveBoundary) {
    for (const vertex of adjacency.boundaryVertices) {
      if (pinned[vertex] === 1) continue
      pinned[vertex] = 1
      pinnedBoundary.push(vertex)
    }
  }
  if (settings.preserveFeatures) {
    for (const vertex of adjacency.featureVertices) {
      if (pinned[vertex] === 1) continue
      pinned[vertex] = 1
      pinnedFeature.push(vertex)
    }
  }

  const movable: number[] = []
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    if (pinned[vertex] === 1) continue
    if ((adjacency.neighbors[vertex] ?? []).length === 0) continue
    movable.push(vertex)
  }

  const positions = new Float64Array(mesh.positions.length)
  for (let index = 0; index < mesh.positions.length; index += 1) {
    positions[index] = mesh.positions[index] ?? 0
  }
  const original = new Float64Array(positions)

  if (movable.length > 0) {
    const mu = taubinMu(settings.factor)
    for (let iteration = 0; iteration < settings.iterations; iteration += 1) {
      laplacianStep(positions, movable, adjacency.neighbors, settings.factor)
      if (settings.method === 'taubin') {
        laplacianStep(positions, movable, adjacency.neighbors, mu)
      }
    }
  }

  let movedVertices = 0
  let maxDisplacement = 0
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const dx = (positions[vertex * 3] ?? 0) - (original[vertex * 3] ?? 0)
    const dy = (positions[vertex * 3 + 1] ?? 0) - (original[vertex * 3 + 1] ?? 0)
    const dz = (positions[vertex * 3 + 2] ?? 0) - (original[vertex * 3 + 2] ?? 0)
    const distance = Math.hypot(dx, dy, dz)
    if (distance > MOVE_EPSILON) movedVertices += 1
    if (distance > maxDisplacement) maxDisplacement = distance
  }

  const smoothed = buildMeshData(
    new Float32Array(positions),
    mesh.indices,
    mesh.faceOfTriangle,
  )
  const manifoldAfter = isManifold(smoothed)
  return {
    mesh: smoothed,
    stats: {
      method: settings.method,
      iterations: settings.iterations,
      factor: settings.factor,
      movedVertices,
      pinnedBoundaryVertices: pinnedBoundary.length,
      pinnedFeatureVertices: pinnedFeature.length,
      maxDisplacement,
      volumeBefore,
      volumeAfter: manifoldAfter ? Math.abs(computeVolume(smoothed)) : 0,
      boundaryEdges: countBoundaryEdges(smoothed),
      nonManifoldEdges: countNonManifoldEdges(smoothed),
      manifold: manifoldAfter,
    },
  }
}
