/**
 * 网格编辑纯函数（M1 / P246）：按角度焊接、按角度/选中边拆分、清理重复与退化
 * 面、统一/翻转法向、补小洞、边界边/边界环提取。
 *
 * 与 `repair.ts` 的分工：
 *
 *  - `repair` 是**进内核之前**的规范化（精确焊接 + 去退化 + 定向），目标是让
 *    布尔/减面拿到"能用"的输入，不改变用户看到的设计意图；
 *  - 本文件是**用户显式命令**的实现（Weld / Unweld / Cleanup / FillHoles），
 *    允许改变拓扑与顶点数，但每一步都对参数做显式校验，失败抛出结构化
 *    `mesh-invalid-parameter`（HTTP 400），不静默降级。
 *
 * 纯函数、零依赖：不 import wasm/three/DOM，可以在浏览器、Node 测试与 HTTP
 * 层复用；内核适配层只负责把结果存进会话并产生新 id。
 *
 * 口径约定：
 *
 *  - 角度一律是**度**，二面角/法向夹角用无向夹角（0 = 共面，180 = 对折）；
 *  - 焊接按"同一位置 + 顶点法向夹角 ≤ 容差"分组，180 退化成经典 Weld；
 *  - 拆分沿"非切割边"把三角形并成连通分量，再按分量复制顶点：只有切割边集
 *    真正分开了表面才会产生重复点（单条内部边在闭合曲面上拆不开是几何事实，
 *    不伪造裂缝）；
 *  - 补洞用"边界环中心扇形"：每个洞新增 1 个顶点、n 个三角形，稳定且不会像
 *    耳切法那样在凹多边形上自交；超过 `maxBoundaryEdges` 的洞不补；
 *  - 所有输出都经 `buildMeshData` 重算面积加权顶点法线，调用方不需要自己补。
 */

import { meshError } from './errors.ts'
import {
  computeTriangleArea,
  computeVertexNormals,
  countBoundaryEdges,
  countNonManifoldEdges,
  isManifold,
} from './geometry.ts'
import { buildMeshData } from './io.ts'
import { compactMesh, orientTriangles } from './repair.ts'
import type {
  FillHolesOptions,
  MeshBoundary,
  MeshData,
  MeshEditStats,
  MeshNormalMode,
  UnweldOptions,
  Vec3,
  WeldOptions,
} from './types.ts'

/** 焊接缺省角度：180° = 合并全部重合点（经典 Weld）。 */
export const DEFAULT_WELD_ANGLE = 180

/** 拆分缺省角度：30° 是常见的"硬边"阈值。 */
export const DEFAULT_UNWELD_ANGLE = 30

/** 补洞缺省边界环上限。 */
export const DEFAULT_FILL_MAX_EDGES = 64

/** 补洞上限的硬上界：再大就不再是"小洞"，应走重网格/手动补面。 */
export const MAX_FILL_EDGES = 4096

/** 一次编辑的公共结果（纯函数层）。 */
export interface MeshEditOutcome {
  readonly mesh: MeshData
  readonly stats: MeshEditStats
}

/** 清理结果：与公共结果同形，额外保留"去重前后"的计数供日志使用。 */
export interface CleanupOutcome extends MeshEditOutcome {
  readonly inputTriangles: number
  readonly outputTriangles: number
}

/** 补洞结果：附带每个边界环的长度（诊断用）。 */
export interface FillHolesOutcome extends MeshEditOutcome {
  readonly holes: readonly { readonly loop: readonly number[]; readonly filled: boolean }[]
}

/* ─────────────────────────── 参数校验 ─────────────────────────── */

interface WeldSettings {
  readonly tolerance: number
  readonly angleDeg: number
}

function readWeldSettings(options: WeldOptions | undefined): WeldSettings {
  const tolerance = options?.tolerance ?? 0
  if (!Number.isFinite(tolerance) || tolerance < 0) {
    throw meshError(
      'mesh-invalid-parameter',
      `焊接容差必须是非负有限数（当前 ${String(tolerance)}）`,
      'tolerance',
    )
  }
  const angleDeg = options?.angleDeg ?? DEFAULT_WELD_ANGLE
  assertAngle(angleDeg, '焊接角度', 'angleDeg')
  return { tolerance, angleDeg }
}

function assertAngle(value: number, label: string, field: string): void {
  if (!Number.isFinite(value) || value <= 0 || value > 180) {
    throw meshError(
      'mesh-invalid-parameter',
      `${label}必须在 (0, 180] 度内（当前 ${String(value)}）`,
      field,
    )
  }
}

interface UnweldSettings {
  readonly mode: 'angle' | 'edges'
  readonly angleDeg: number
  readonly edgeKeys: ReadonlySet<string>
}

function normalizeEdgeKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`
}

function readUnweldSettings(
  mesh: MeshData,
  options: UnweldOptions | undefined,
): UnweldSettings {
  const mode = options?.mode ?? 'angle'
  if (mode !== 'angle' && mode !== 'edges') {
    throw meshError(
      'mesh-invalid-parameter',
      `未知拆分模式「${String(mode)}」；只支持 angle / edges`,
      'mode',
    )
  }
  const vertexCount = Math.floor(mesh.positions.length / 3)
  const rawAngle = options?.angleDeg ?? DEFAULT_UNWELD_ANGLE
  const edgeKeys = new Set<string>()
  const edges = options?.edges
  if (mode === 'edges') {
    if (!Array.isArray(edges) || edges.length === 0) {
      throw meshError(
        'mesh-invalid-parameter',
        '按选中边拆分需要至少一条边（edges 不能为空）',
        'edges',
      )
    }
    for (let index = 0; index < edges.length; index += 1) {
      const edge = edges[index]
      if (!Array.isArray(edge) || edge.length !== 2) {
        throw meshError(
          'mesh-invalid-parameter',
          `edges[${index}] 必须是 [顶点A, 顶点B]`,
          `edges[${index}]`,
        )
      }
      const a = edge[0]
      const b = edge[1]
      for (const [corner, vertex] of [
        ['a', a],
        ['b', b],
      ] as const) {
        if (
          typeof vertex !== 'number' ||
          !Number.isInteger(vertex) ||
          vertex < 0 ||
          vertex >= vertexCount
        ) {
          throw meshError(
            'mesh-invalid-parameter',
            `edges[${index}].${corner} = ${String(vertex)} 不是合法顶点下标（顶点数 ${vertexCount}）`,
            `edges[${index}]`,
          )
        }
      }
      // 类型收窄：上面的循环已确认两者都是合法数字。
      edgeKeys.add(normalizeEdgeKey(a as number, b as number))
    }
  }
  assertAngle(rawAngle, '拆分角度', 'angleDeg')
  return { mode, angleDeg: rawAngle, edgeKeys }
}

function readFillSettings(options: FillHolesOptions | undefined): number {
  const max = options?.maxBoundaryEdges ?? DEFAULT_FILL_MAX_EDGES
  if (!Number.isInteger(max) || max < 3 || max > MAX_FILL_EDGES) {
    throw meshError(
      'mesh-invalid-parameter',
      `边界环上限必须是 3..${MAX_FILL_EDGES} 的整数（当前 ${String(max)}）`,
      'maxBoundaryEdges',
    )
  }
  return max
}

/* ─────────────────────────── 公共小工具 ─────────────────────────── */

function vertexCountOf(mesh: MeshData): number {
  return Math.floor(mesh.positions.length / 3)
}

function triangleCountOf(mesh: MeshData): number {
  return Math.floor(mesh.indices.length / 3)
}

function readPosition(mesh: MeshData, vertex: number): Vec3 {
  return [
    mesh.positions[vertex * 3] ?? 0,
    mesh.positions[vertex * 3 + 1] ?? 0,
    mesh.positions[vertex * 3 + 2] ?? 0,
  ]
}

/** 单位化；零向量返回 null（调用方跳过该面，不伪造方向）。 */
function normalized(x: number, y: number, z: number): Vec3 | null {
  const length = Math.hypot(x, y, z)
  if (!(length > 0) || !Number.isFinite(length)) return null
  return [x / length, y / length, z / length]
}

/** 两个单位向量的无向夹角（度）；任一向量退化时返回 0（视为共面）。 */
function angleBetweenDegrees(a: Vec3 | null, b: Vec3 | null): number {
  if (a === null || b === null) return 0
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const clamped = dot < -1 ? -1 : dot > 1 ? 1 : dot
  return (Math.acos(clamped) * 180) / Math.PI
}

/** 每个三角形一个单位法向；退化面为 null。 */
function faceNormals(mesh: MeshData): (Vec3 | null)[] {
  const normals: (Vec3 | null)[] = []
  for (let triangle = 0; triangle < triangleCountOf(mesh); triangle += 1) {
    const ia = mesh.indices[triangle * 3] ?? 0
    const ib = mesh.indices[triangle * 3 + 1] ?? 0
    const ic = mesh.indices[triangle * 3 + 2] ?? 0
    const a = readPosition(mesh, ia)
    const b = readPosition(mesh, ib)
    const c = readPosition(mesh, ic)
    normals.push(
      normalized(
        (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]),
        (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]),
        (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]),
      ),
    )
  }
  return normals
}

function statsOf(mesh: MeshData, patch: Partial<MeshEditStats>): MeshEditStats {
  return {
    weldedVertices: 0,
    unweldedVertices: 0,
    removedVertices: 0,
    removedTriangles: 0,
    duplicateTriangles: 0,
    flippedTriangles: 0,
    filledHoles: 0,
    skippedHoles: 0,
    addedTriangles: 0,
    boundaryEdges: countBoundaryEdges(mesh),
    nonManifoldEdges: countNonManifoldEdges(mesh),
    manifold: isManifold(mesh),
    ...patch,
  }
}

/** 位置键：容差 0 用精确文本（Float32 值），否则按栅格量化。 */
function positionKey(point: Vec3, tolerance: number): string {
  if (!(tolerance > 0)) return `${point[0]}|${point[1]}|${point[2]}`
  return `${Math.round(point[0] / tolerance)}|${Math.round(point[1] / tolerance)}|${Math.round(point[2] / tolerance)}`
}

/* ─────────────────────────── 焊接（按角度） ─────────────────────────── */

/**
 * 按角度焊接重合顶点。
 *
 * 先把顶点按位置分桶（容差内同桶），再在桶内按**顶点法向**聚类：法向夹角
 * ≤ `angleDeg` 的点并成一个，否则保留分离。`angleDeg = 180` 时退化成经典
 * Weld（位置容差内全部合并），`30` 则保住立方体/折痕的硬边。
 *
 * 合并后的位置取桶内平均（容差 > 0 时减少栅格抖动），法向在最后统一用
 * `buildMeshData` 重算，避免"合并后还挂着旧朝向"。
 */
export function weldMeshByAngle(mesh: MeshData, options?: WeldOptions): MeshEditOutcome {
  const settings = readWeldSettings(options)
  const vertexCount = vertexCountOf(mesh)
  const normals = computeVertexNormals(mesh.positions, mesh.indices)
  const buckets = new Map<string, number[]>()
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const key = positionKey(readPosition(mesh, vertex), settings.tolerance)
    const group = buckets.get(key)
    if (group === undefined) buckets.set(key, [vertex])
    else group.push(vertex)
  }

  const remap = new Uint32Array(vertexCount)
  const positions: number[] = []
  let groupCount = 0
  for (const members of buckets.values()) {
    /** 每个焊接组一个代表法向（成员法向的平均，单位化后继续比较）。 */
    const groups: { members: number[]; normalSum: [number, number, number] }[] = []
    for (const vertex of members) {
      const normal: Vec3 = [
        normals[vertex * 3] ?? 0,
        normals[vertex * 3 + 1] ?? 0,
        normals[vertex * 3 + 2] ?? 0,
      ]
      const unit = normalized(normal[0], normal[1], normal[2])
      let target: (typeof groups)[number] | undefined
      for (const group of groups) {
        const representative = normalized(
          group.normalSum[0],
          group.normalSum[1],
          group.normalSum[2],
        )
        if (angleBetweenDegrees(representative, unit) <= settings.angleDeg) {
          target = group
          break
        }
      }
      if (target === undefined) {
        groups.push({
          members: [vertex],
          normalSum: [normal[0], normal[1], normal[2]],
        })
      } else {
        target.members.push(vertex)
        target.normalSum[0] += normal[0]
        target.normalSum[1] += normal[1]
        target.normalSum[2] += normal[2]
      }
    }
    for (const group of groups) {
      const next = groupCount
      groupCount += 1
      let x = 0
      let y = 0
      let z = 0
      for (const vertex of group.members) {
        const point = readPosition(mesh, vertex)
        x += point[0]
        y += point[1]
        z += point[2]
        remap[vertex] = next
      }
      const divisor = group.members.length
      positions.push(x / divisor, y / divisor, z / divisor)
    }
  }

  const indices = new Uint32Array(mesh.indices.length)
  for (let index = 0; index < mesh.indices.length; index += 1) {
    indices[index] = remap[mesh.indices[index] ?? 0] ?? 0
  }
  const welded = compactMesh(
    buildMeshData(new Float32Array(positions), indices),
  )
  return {
    mesh: welded,
    stats: statsOf(welded, { weldedVertices: vertexCount - groupCount }),
  }
}

/* ─────────────────────────── 拆分（角度 / 选中边） ─────────────────────────── */

/**
 * 沿"非切割边"把三角形并成连通分量，再按分量复制顶点。
 *
 * 这是 Unweld 的统一内核：角度模式把二面角超阈值的边当切割边，边模式只把
 * 用户选中的边当切割边。只有切割边集真正把表面分成两块时才会复制顶点——
 * 单条内部边在闭合曲面上拆不开（复制端点必然连带拆掉相邻边），我们不伪造
 * 一条非流形裂缝。
 */
interface SplitInput {
  readonly mesh: MeshData
  readonly cutEdge: (a: number, b: number) => boolean
}

interface SplitOutcome {
  readonly mesh: MeshData
  /** 因拆分新增的顶点数（每个被拆开的原顶点贡献 组数-1）。 */
  readonly duplicatedVertices: number
}

function splitVertices(input: SplitInput): SplitOutcome {
  const { mesh } = input
  const triangleCount = triangleCountOf(mesh)
  if (triangleCount === 0) {
    return { mesh, duplicatedVertices: 0 }
  }
  /** 无向边键 → 端点 + 使用它的三角形。 */
  const edges = new Map<string, { a: number; b: number; triangles: number[] }>()
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const ia = mesh.indices[triangle * 3] ?? 0
    const ib = mesh.indices[triangle * 3 + 1] ?? 0
    const ic = mesh.indices[triangle * 3 + 2] ?? 0
    for (const [from, to] of [
      [ia, ib],
      [ib, ic],
      [ic, ia],
    ] as const) {
      if (from === to) continue
      const key = normalizeEdgeKey(from, to)
      const entry = edges.get(key)
      if (entry === undefined) {
        edges.set(key, {
          a: from < to ? from : to,
          b: from < to ? to : from,
          triangles: [triangle],
        })
      } else {
        entry.triangles.push(triangle)
      }
    }
  }

  const parent = new Int32Array(triangleCount)
  for (let triangle = 0; triangle < triangleCount; triangle += 1) parent[triangle] = triangle
  const find = (triangle: number): number => {
    let current = triangle
    while (parent[current] !== current) {
      const next = parent[current] ?? current
      if (next === current) break
      parent[current] = parent[next] ?? next
      current = parent[current] ?? next
    }
    return parent[current] ?? current
  }
  const union = (first: number, second: number): void => {
    const rootA = find(first)
    const rootB = find(second)
    if (rootA !== rootB) parent[rootB] = rootA
  }
  // 切割边不建立邻接；边界边（1 面）与非流形边（3+ 面）天然不并。
  for (const entry of edges.values()) {
    if (entry.triangles.length !== 2) continue
    const first = entry.triangles[0]
    const second = entry.triangles[1]
    if (first === undefined || second === undefined) continue
    if (input.cutEdge(entry.a, entry.b)) continue
    union(first, second)
  }

  /** 原顶点 → 分量根 → 新顶点下标。 */
  const copiesByVertex = new Map<number, Map<number, number>>()
  const positions: number[] = []
  const indices = new Uint32Array(mesh.indices.length)
  let duplicatedVertices = 0
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const root = find(triangle)
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = mesh.indices[triangle * 3 + corner] ?? 0
      const copies = copiesByVertex.get(vertex) ?? new Map<number, number>()
      let copy = copies.get(root)
      if (copy === undefined) {
        copy = positions.length / 3
        copies.set(root, copy)
        positions.push(
          mesh.positions[vertex * 3] ?? 0,
          mesh.positions[vertex * 3 + 1] ?? 0,
          mesh.positions[vertex * 3 + 2] ?? 0,
        )
        if (copies.size > 1) duplicatedVertices += 1
        copiesByVertex.set(vertex, copies)
      }
      indices[triangle * 3 + corner] = copy
    }
  }

  return {
    mesh: buildMeshData(new Float32Array(positions), indices, mesh.faceOfTriangle),
    duplicatedVertices,
  }
}

/** 按二面角拆分：二面角 > `angleDeg` 的边全部拆开。 */
export function unweldMeshByAngle(mesh: MeshData, angleDeg?: number): MeshEditOutcome {
  const settings = readUnweldSettings(mesh, {
    mode: 'angle',
    ...(angleDeg === undefined ? {} : { angleDeg }),
  })
  const normals = faceNormals(mesh)
  // 先一次扫边表算出"哪些边超阈值"，再交给 splitVertices；不能把逐三角形
  // 扫描塞进 cutEdge 谓词里（那会退化成 O(E·T) 的大网格平方复杂度）。
  const cutKeys = collectCutKeys(
    mesh,
    (first, second) =>
      angleBetweenDegrees(normals[first] ?? null, normals[second] ?? null) > settings.angleDeg,
  )
  const result = splitVertices({
    mesh,
    cutEdge: (a, b) => cutKeys.has(normalizeEdgeKey(a, b)),
  })
  return {
    mesh: result.mesh,
    stats: statsOf(result.mesh, { unweldedVertices: result.duplicatedVertices }),
  }
}

/** 按选中边拆分；`edges` 必须非空且下标合法。 */
export function unweldMeshEdges(
  mesh: MeshData,
  edges: readonly (readonly [number, number])[],
): MeshEditOutcome {
  const settings = readUnweldSettings(mesh, { mode: 'edges', edges })
  const result = splitVertices({
    mesh,
    cutEdge: (a, b) => settings.edgeKeys.has(normalizeEdgeKey(a, b)),
  })
  return {
    mesh: result.mesh,
    stats: statsOf(result.mesh, { unweldedVertices: result.duplicatedVertices }),
  }
}

/** 一次扫边表收集"切割边"的键；`isCut` 只在恰好 2 面的边上调用。 */
function collectCutKeys(
  mesh: MeshData,
  isCut: (firstTriangle: number, secondTriangle: number) => boolean,
): Set<string> {
  const edges = new Map<string, number[]>()
  for (let triangle = 0; triangle < triangleCountOf(mesh); triangle += 1) {
    const ia = mesh.indices[triangle * 3] ?? 0
    const ib = mesh.indices[triangle * 3 + 1] ?? 0
    const ic = mesh.indices[triangle * 3 + 2] ?? 0
    for (const [from, to] of [
      [ia, ib],
      [ib, ic],
      [ic, ia],
    ] as const) {
      if (from === to) continue
      const key = normalizeEdgeKey(from, to)
      const list = edges.get(key)
      if (list === undefined) edges.set(key, [triangle])
      else list.push(triangle)
    }
  }
  const cutKeys = new Set<string>()
  for (const [key, triangles] of edges) {
    if (triangles.length !== 2) continue
    const first = triangles[0]
    const second = triangles[1]
    if (first === undefined || second === undefined) continue
    if (isCut(first, second)) cutKeys.add(key)
  }
  return cutKeys
}

/* ─────────────────────────── 清理 / 法向 ─────────────────────────── */

/**
 * 清理：删除退化三角形（重复顶点或零面积）与重复面（顶点集合相同，忽略绕序），
 * 压缩孤立顶点，重算法向。
 *
 * 不焊接、不翻面：那是 Weld 与 Unify 的职责；Cleanup 只做"确定是垃圾"的删除，
 * 这样用户可以放心地只清垃圾而不改变设计意图。
 */
export function cleanupMesh(mesh: MeshData): CleanupOutcome {
  const inputTriangles = triangleCountOf(mesh)
  const keptIndices: number[] = []
  const keptFaces: number[] = []
  const seen = new Set<string>()
  let degenerate = 0
  let duplicate = 0
  for (let triangle = 0; triangle < inputTriangles; triangle += 1) {
    const ia = mesh.indices[triangle * 3] ?? 0
    const ib = mesh.indices[triangle * 3 + 1] ?? 0
    const ic = mesh.indices[triangle * 3 + 2] ?? 0
    if (ia === ib || ib === ic || ia === ic) {
      degenerate += 1
      continue
    }
    if (computeTriangleArea(mesh.positions, ia, ib, ic) <= 0) {
      degenerate += 1
      continue
    }
    const key = [ia, ib, ic].sort((first, second) => first - second).join(':')
    if (seen.has(key)) {
      duplicate += 1
      continue
    }
    seen.add(key)
    keptIndices.push(ia, ib, ic)
    keptFaces.push(mesh.faceOfTriangle[triangle] ?? 0)
  }
  const beforeVertices = vertexCountOf(mesh)
  const cleaned = compactMesh(
    buildMeshData(new Float32Array(mesh.positions), new Uint32Array(keptIndices), new Uint32Array(keptFaces)),
  )
  const afterVertices = vertexCountOf(cleaned)
  return {
    mesh: cleaned,
    stats: statsOf(cleaned, {
      removedTriangles: degenerate + duplicate,
      duplicateTriangles: duplicate,
      removedVertices: Math.max(0, beforeVertices - afterVertices),
    }),
    inputTriangles,
    outputTriangles: triangleCountOf(cleaned),
  }
}

/** 整体翻转法向：交换每个三角形的后两个顶点（绕序反转），重算法向。 */
export function flipMeshNormals(mesh: MeshData): MeshEditOutcome {
  const indices = new Uint32Array(mesh.indices)
  const triangleCount = triangleCountOf(mesh)
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const second = indices[triangle * 3 + 1]
    const third = indices[triangle * 3 + 2]
    if (second === undefined || third === undefined) continue
    indices[triangle * 3 + 1] = third
    indices[triangle * 3 + 2] = second
  }
  const flipped = buildMeshData(mesh.positions, indices, mesh.faceOfTriangle)
  return {
    // 直接复用原位置数组（buildMeshData 会拷贝成 Float32Array，不会共享可变内存）。
    mesh: flipped,
    stats: statsOf(flipped, { flippedTriangles: triangleCount }),
  }
}

/** 统一法向：按共享边把每个连通分量翻成一致朝向，闭合分量再按体积定向到外侧。 */
export function unifyMeshNormals(mesh: MeshData): MeshEditOutcome {
  const oriented = orientTriangles(mesh)
  return {
    mesh: oriented.mesh,
    stats: statsOf(oriented.mesh, { flippedTriangles: oriented.flippedTriangles }),
  }
}

/** 法向命令的统一入口；`mode` 未知时抛 400。 */
export function editMeshNormals(mesh: MeshData, mode: MeshNormalMode): MeshEditOutcome {
  if (mode === 'unify') return unifyMeshNormals(mesh)
  if (mode === 'flip') return flipMeshNormals(mesh)
  throw meshError(
    'mesh-invalid-parameter',
    `未知法向模式「${String(mode)}」；只支持 unify / flip`,
    'mode',
  )
}

/* ─────────────────────────── 边界 / 补洞 ─────────────────────────── */

/**
 * 边界边与边界环。
 *
 * 用有向边串环：一条只被 1 个三角形使用的有向边 `from → to`，下一条应该是
 * `to → *`。同一条无向边出现两次（正常内部边）就不进边界表。非流形边界
 * （一个顶点有多个出边）无法唯一串环：该分支的环会被丢弃，但边仍出现在
 * `edges` 里，保证"边界边数量"始终与 `countBoundaryEdges` 一致。
 */
export function extractBoundary(mesh: MeshData): MeshBoundary {
  const entries = new Map<
    string,
    { a: number; b: number; count: number; from: number; to: number }
  >()
  for (let triangle = 0; triangle < triangleCountOf(mesh); triangle += 1) {
    const ia = mesh.indices[triangle * 3] ?? 0
    const ib = mesh.indices[triangle * 3 + 1] ?? 0
    const ic = mesh.indices[triangle * 3 + 2] ?? 0
    for (const [from, to] of [
      [ia, ib],
      [ib, ic],
      [ic, ia],
    ] as const) {
      if (from === to) continue
      const key = normalizeEdgeKey(from, to)
      const entry = entries.get(key)
      if (entry === undefined) {
        entries.set(key, {
          a: from < to ? from : to,
          b: from < to ? to : from,
          count: 1,
          from,
          to,
        })
      } else {
        entry.count += 1
      }
    }
  }

  const edges: [number, number][] = []
  const directed: { from: number; to: number }[] = []
  for (const entry of entries.values()) {
    if (entry.count !== 1) continue
    edges.push([entry.a, entry.b])
    directed.push({ from: entry.from, to: entry.to })
  }

  const outgoing = new Map<number, number[]>()
  for (let index = 0; index < directed.length; index += 1) {
    const edge = directed[index]
    if (edge === undefined) continue
    const list = outgoing.get(edge.from)
    if (list === undefined) outgoing.set(edge.from, [index])
    else list.push(index)
  }
  const used = new Uint8Array(directed.length)
  const loops: number[][] = []
  for (let seed = 0; seed < directed.length; seed += 1) {
    if (used[seed] === 1) continue
    const first = directed[seed]
    if (first === undefined) continue
    const start = first.from
    const loop: number[] = [start]
    let current: number | undefined = seed
    let closed = false
    while (current !== undefined) {
      if (used[current] === 1) break
      used[current] = 1
      const edge: { from: number; to: number } | undefined = directed[current]
      if (edge === undefined) break
      if (edge.to === start) {
        closed = true
        break
      }
      loop.push(edge.to)
      const candidates: number[] = outgoing.get(edge.to) ?? []
      current = candidates.find((candidate: number) => used[candidate] === 0)
    }
    if (closed && loop.length >= 3) loops.push(loop)
  }

  return { boundaryEdges: edges.length, edges, loops }
}

/**
 * 补小洞：每个边界环新增 1 个中心点、按环顺序补 n 个三角形。
 *
 * 三角形绕序取 `(to, from, center)`，使新三角形沿边界边的方向与原有面**相反**，
 * 补完后该边恰好被 2 个面使用、朝向一致——补出来的面才能让网格重新满足
 * `isManifold`。超过 `maxBoundaryEdges` 的环跳过并计入 `skippedHoles`。
 */
export function fillMeshHoles(mesh: MeshData, options?: FillHolesOptions): FillHolesOutcome {
  const maxEdges = readFillSettings(options)
  const boundary = extractBoundary(mesh)
  const holes: { loop: readonly number[]; filled: boolean }[] = []
  const positions: number[] = Array.from(mesh.positions)
  const indices: number[] = Array.from(mesh.indices)
  let filledHoles = 0
  let skippedHoles = 0
  let addedTriangles = 0
  for (const loop of boundary.loops) {
    if (loop.length > maxEdges) {
      skippedHoles += 1
      holes.push({ loop, filled: false })
      continue
    }
    const center = positions.length / 3
    let x = 0
    let y = 0
    let z = 0
    for (const vertex of loop) {
      x += mesh.positions[vertex * 3] ?? 0
      y += mesh.positions[vertex * 3 + 1] ?? 0
      z += mesh.positions[vertex * 3 + 2] ?? 0
    }
    positions.push(x / loop.length, y / loop.length, z / loop.length)
    for (let index = 0; index < loop.length; index += 1) {
      const from = loop[index] ?? 0
      const to = loop[(index + 1) % loop.length] ?? 0
      // 边界有向边是 from→to；补面用 to→from，朝向与相邻面相反。
      indices.push(to, from, center)
    }
    filledHoles += 1
    addedTriangles += loop.length
    holes.push({ loop, filled: true })
  }

  if (filledHoles === 0) {
    // 没有可补的洞：不改几何，但统计照常报告（remaining 边界边/环数）。
    return {
      mesh,
      stats: statsOf(mesh, { skippedHoles }),
      holes,
    }
  }

  const faceOfTriangle = new Uint32Array(indices.length / 3)
  const inputTriangles = triangleCountOf(mesh)
  for (let triangle = 0; triangle < inputTriangles; triangle += 1) {
    faceOfTriangle[triangle] = mesh.faceOfTriangle[triangle] ?? 0
  }
  const filled = buildMeshData(new Float32Array(positions), new Uint32Array(indices), faceOfTriangle)
  return {
    mesh: filled,
    stats: statsOf(filled, {
      filledHoles,
      skippedHoles,
      addedTriangles,
    }),
    holes,
  }
}
