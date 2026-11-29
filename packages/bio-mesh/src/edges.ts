/**
 * 网格边线提取纯函数（M3/P250 ExtractEdges）。
 *
 * 提取两类线：
 *
 *  - **边界线**：只被 1 个三角形使用的边（开放边/洞边/切口边）；
 *  - **特征线**：恰好 2 个面、两个面法向夹角超过阈值的边（折痕/尖角）。
 *
 * 输出是**世界坐标折线**而不是顶点下标：上层要直接建文档 polyline（曲线没有
 * 网格顶点索引的概念），也让验收脚本能脱离内核校验坐标。`closed` 表示首尾相接
 * （边界环），开放链（例如立方体 8 个三度顶点之间的折痕）按"走到岔路就断"的
 * 规则切成多条，不硬凑成一条自交折线。
 */

import { meshError } from './errors.ts'
import { collectEdgeUses } from './geometry.ts'
import type {
  MeshData,
  MeshEdgeExtraction,
  MeshEdgeExtractionOptions,
  MeshEdgeLine,
  Vec3,
} from './types.ts'

/** 特征角缺省阈值：与 Unweld 的硬边判定同口径（度）。 */
export const DEFAULT_FEATURE_ANGLE = 30

interface Segment {
  readonly a: number
  readonly b: number
  readonly kind: 'boundary' | 'feature'
}

function readOptions(options?: MeshEdgeExtractionOptions): {
  readonly boundary: boolean
  readonly feature: boolean
  readonly angleDeg: number
} {
  const boundary = options?.boundary ?? true
  const feature = options?.feature ?? true
  if (typeof boundary !== 'boolean' || typeof feature !== 'boolean') {
    throw meshError(
      'mesh-invalid-parameter',
      'boundary / feature 必须是布尔值',
      typeof boundary !== 'boolean' ? 'boundary' : 'feature',
    )
  }
  if (!boundary && !feature) {
    throw meshError(
      'mesh-invalid-parameter',
      'boundary 与 feature 至少一个为 true（否则没有边可提取）',
      'boundary',
    )
  }
  const angleDeg = options?.angleDeg ?? DEFAULT_FEATURE_ANGLE
  if (
    typeof angleDeg !== 'number' ||
    !Number.isFinite(angleDeg) ||
    angleDeg <= 0 ||
    angleDeg > 180
  ) {
    throw meshError(
      'mesh-invalid-parameter',
      `angleDeg 必须在 (0, 180] 度内（当前 ${String(angleDeg)}）`,
      'angleDeg',
    )
  }
  return { boundary, feature, angleDeg }
}

/** 三角形单位法向；退化三角形返回 `null`（不参与特征判定）。 */
function faceNormal(mesh: MeshData, triangle: number): Vec3 | null {
  const ia = mesh.indices[triangle * 3] ?? 0
  const ib = mesh.indices[triangle * 3 + 1] ?? 0
  const ic = mesh.indices[triangle * 3 + 2] ?? 0
  const ax = mesh.positions[ia * 3] ?? 0
  const ay = mesh.positions[ia * 3 + 1] ?? 0
  const az = mesh.positions[ia * 3 + 2] ?? 0
  const abx = (mesh.positions[ib * 3] ?? 0) - ax
  const aby = (mesh.positions[ib * 3 + 1] ?? 0) - ay
  const abz = (mesh.positions[ib * 3 + 2] ?? 0) - az
  const acx = (mesh.positions[ic * 3] ?? 0) - ax
  const acy = (mesh.positions[ic * 3 + 1] ?? 0) - ay
  const acz = (mesh.positions[ic * 3 + 2] ?? 0) - az
  const nx = aby * acz - abz * acy
  const ny = abz * acx - abx * acz
  const nz = abx * acy - aby * acx
  const length = Math.hypot(nx, ny, nz)
  if (!Number.isFinite(length) || length <= 0) return null
  return [nx / length, ny / length, nz / length]
}

function angleBetweenDegrees(first: Vec3 | null, second: Vec3 | null): number {
  if (first === null || second === null) return 0
  const dot = first[0] * second[0] + first[1] * second[1] + first[2] * second[2]
  const clamped = Math.min(1, Math.max(-1, dot))
  return (Math.acos(clamped) * 180) / Math.PI
}

/** 把无向线段串成折线：先走端点（开链），再走剩下的环/岔路。 */
function chainSegments(segments: readonly Segment[]): number[][] {
  const adjacency = new Map<number, number[]>()
  const add = (vertex: number, edge: number): void => {
    const list = adjacency.get(vertex)
    if (list === undefined) adjacency.set(vertex, [edge])
    else list.push(edge)
  }
  for (let edge = 0; edge < segments.length; edge += 1) {
    const segment = segments[edge]
    if (segment === undefined) continue
    add(segment.a, edge)
    add(segment.b, edge)
  }
  const used = new Uint8Array(segments.length)
  const chains: number[][] = []
  const walk = (start: number, startEdge: number): number[] => {
    const points = [start]
    let current = start
    let edge: number | undefined = startEdge
    while (edge !== undefined && used[edge] !== 1) {
      used[edge] = 1
      const segment = segments[edge]
      if (segment === undefined) break
      current = segment.a === current ? segment.b : segment.a
      points.push(current)
      edge = (adjacency.get(current) ?? []).find((candidate) => used[candidate] !== 1)
    }
    return points
  }
  // 先取端点（度数 1），让开链从真正的端点开始，而不是从中间某条边开始。
  for (const [vertex, edges] of adjacency) {
    if (edges.length % 2 === 0) continue
    for (const edge of edges) {
      if (used[edge] === 1) continue
      chains.push(walk(vertex, edge))
    }
  }
  // 剩下的是环或全岔路连接的图（如立方体折痕每个顶点度数 3）：从任意未用边
  // 起走，走到没有未用边为止。交叉点处断开是刻意的，不硬凑自交折线。
  for (let edge = 0; edge < segments.length; edge += 1) {
    if (used[edge] === 1) continue
    const segment = segments[edge]
    if (segment === undefined) continue
    chains.push(walk(segment.a, edge))
  }
  return chains
}

function pointOf(mesh: MeshData, vertex: number): Vec3 {
  return [
    mesh.positions[vertex * 3] ?? 0,
    mesh.positions[vertex * 3 + 1] ?? 0,
    mesh.positions[vertex * 3 + 2] ?? 0,
  ]
}

/** 顶点链 → 边线；闭环去掉重复的尾点并标记 `closed`。 */
function toLine(mesh: MeshData, chain: readonly number[], kind: 'boundary' | 'feature'): MeshEdgeLine | null {
  if (chain.length < 2) return null
  const closed = chain.length >= 4 && chain[0] === chain[chain.length - 1]
  const vertices = closed ? chain.slice(0, -1) : chain
  if (vertices.length < 2) return null
  return {
    kind,
    closed,
    points: vertices.map((vertex) => pointOf(mesh, vertex)),
  }
}

/**
 * 提取边界线 / 特征线（世界坐标折线）。
 *
 * 参数：
 *  - `boundary`（缺省 true）提边界边；
 *  - `feature`（缺省 true）提二面角超过 `angleDeg`（缺省 30°）的折痕边；
 *  - 两个都关没有意义，报 `mesh-invalid-parameter`。
 *
 * 只读：不产生新网格、不改输入。
 */
export function extractEdgeLines(
  mesh: MeshData,
  options?: MeshEdgeExtractionOptions,
): MeshEdgeExtraction {
  const settings = readOptions(options)
  const uses = collectEdgeUses(mesh)
  const segmentList: Segment[] = []
  let boundaryEdges = 0
  let featureEdges = 0
  const faceNormals = new Map<number, Vec3 | null>()
  const normalOf = (triangle: number): Vec3 | null => {
    const cached = faceNormals.get(triangle)
    if (cached !== undefined) return cached
    const normal = faceNormal(mesh, triangle)
    faceNormals.set(triangle, normal)
    return normal
  }

  for (const [key, use] of uses) {
    if (key.startsWith('self:')) continue
    const separator = key.indexOf(':')
    if (separator < 0) continue
    const a = Number.parseInt(key.slice(0, separator), 10)
    const b = Number.parseInt(key.slice(separator + 1), 10)
    if (!Number.isInteger(a) || !Number.isInteger(b)) continue
    if (use.count === 1) {
      boundaryEdges += 1
      if (settings.boundary) segmentList.push({ a, b, kind: 'boundary' })
      continue
    }
    if (use.count !== 2) continue
    const first = use.triangles[0]
    const second = use.triangles[1]
    if (first === undefined || second === undefined) continue
    if (angleBetweenDegrees(normalOf(first), normalOf(second)) <= settings.angleDeg) continue
    featureEdges += 1
    if (settings.feature) segmentList.push({ a, b, kind: 'feature' })
  }

  // 边界与特征分开串线：同一条几何边不可能同时属于两类，但混在一起串会让
  // 边界环因为特征边的岔路而断掉。
  const lines: MeshEdgeLine[] = []
  for (const kind of ['boundary', 'feature'] as const) {
    const segments = segmentList.filter((segment) => segment.kind === kind)
    if (segments.length === 0) continue
    for (const chain of chainSegments(segments)) {
      const line = toLine(mesh, chain, kind)
      if (line !== null) lines.push(line)
    }
  }
  return { boundaryEdges, featureEdges, lines }
}
