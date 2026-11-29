/**
 * 平面切割 / 修剪纯函数（M3/P250）。
 *
 * 设计取舍：
 *
 *  - **两个新网格**：切割对输入没有任何副作用；两侧各自是新 `MeshData`，
 *    调用方（内核）把它们存成两个新 id，输入网格保留。这与 M1/M2「产新网格」
 *    的 SPI 约定一致，失败时自然零写入。
 *  - **不要求闭合流形**：平面切割是纯几何操作，开放面片/壳也能切。是否水密
 *    由 `checkWatertight` 如实报告，不用 `mesh-not-manifold` 阻止用户切一个
 *    导入的开口网格。
 *  - **封口只封切口**：`cap:true` 只给「所有顶点都落在切割平面上」的边界环补
 *    中心扇形盖，不碰输入本来就有的洞——否则用户切一刀会顺手补掉别的洞。
 *  - **固定相对容差**：分类容差按输入包围盒对角线的 `1e-9` 缩放，单位是米；
 *    不能用固定 1e-9 m 判 1 km 级模型，也不能用 `tolerance` 参数（它是输出
 *    顶点焊接容差）冒充分类精度。
 *
 * 边界修剪的切割体（闭合折线 → 棱柱）也在这里：它是纯几何构造，实体布尔由
 * 内核完成，纯函数包不 import wasm。
 */

import { meshError } from './errors.ts'
import { extractBoundary } from './edit.ts'
import { checkWatertight, computeBounds } from './geometry.ts'
import { buildMeshData } from './io.ts'
import { weldVertices } from './repair.ts'
import type {
  MeshCurveBoundary,
  MeshData,
  MeshKeepSide,
  MeshPlane,
  MeshSplitOptions,
  MeshSplitOutcome,
  MeshTrimPlaneOptions,
  MeshTrimStats,
  Vec3,
} from './types.ts'

/** 纯函数修剪结果（契约层的 `MeshTrimResult` 再补 meshId/info）。 */
export interface MeshTrimOutcome {
  readonly mesh: MeshData
  readonly stats: MeshTrimStats
}

interface PlaneFrame {
  readonly origin: Vec3
  readonly normal: Vec3
}

/** 一个平面内点：原顶点或边交点（切点按无向边键缓存，两侧共用坐标）。 */
type CutRef =
  | { readonly kind: 'vertex'; readonly vertex: number }
  | { readonly kind: 'edge'; readonly edge: string }

interface SideBuilder {
  readonly positions: number[]
  readonly indices: number[]
  readonly vertexIndex: Map<string, number>
}

interface CutResult {
  readonly positive: MeshData
  readonly negative: MeshData
  readonly positiveSourceTriangles: number
  readonly negativeSourceTriangles: number
  readonly cutEdges: number
  readonly cutVertices: number
  readonly positiveCapped: number
  readonly negativeCapped: number
}

function isVec3(value: unknown): value is Vec3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
  )
}

/**
 * 读取并单位化平面；畸形输入抛 `mesh-invalid-parameter`（HTTP 400），不猜。
 *
 * 法线长度为零无法定义「正向/负向」，必须显式拒绝；origin 只要求有限。
 */
export function readMeshPlane(plane: unknown): PlaneFrame {
  if (plane === null || typeof plane !== 'object') {
    throw meshError('mesh-invalid-parameter', 'plane 必须是 {origin, normal}', 'plane')
  }
  const value = plane as { origin?: unknown; normal?: unknown }
  if (!isVec3(value.origin)) {
    throw meshError(
      'mesh-invalid-parameter',
      'plane.origin 必须是三个有限数字组成的坐标',
      'plane.origin',
    )
  }
  if (!isVec3(value.normal)) {
    throw meshError(
      'mesh-invalid-parameter',
      'plane.normal 必须是三个有限数字组成的向量',
      'plane.normal',
    )
  }
  const length = Math.hypot(value.normal[0], value.normal[1], value.normal[2])
  if (!Number.isFinite(length) || length <= 0) {
    throw meshError(
      'mesh-invalid-parameter',
      'plane.normal 必须是非零有限向量（零法线无法定义保留侧）',
      'plane.normal',
    )
  }
  return {
    origin: [value.origin[0], value.origin[1], value.origin[2]],
    normal: [
      value.normal[0] / length,
      value.normal[1] / length,
      value.normal[2] / length,
    ],
  }
}

/** 顶点焊接容差：非负有限数；缺省 0（只合并完全重合点）。 */
function readTolerance(value: unknown, field = 'tolerance'): number {
  if (value === undefined) return 0
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw meshError(
      'mesh-invalid-parameter',
      `${field} 必须是非负有限数（米，0 = 只合并完全重合点）`,
      field,
    )
  }
  return value
}

/** 分类容差：按包围盒对角线缩放，避免大模型/小模型两种尺度都不准。 */
function classificationEpsilon(mesh: MeshData): number {
  const bounds = computeBounds(mesh)
  if (bounds === null) return 1e-9
  const dx = bounds.max[0] - bounds.min[0]
  const dy = bounds.max[1] - bounds.min[1]
  const dz = bounds.max[2] - bounds.min[2]
  const diagonal = Math.hypot(dx, dy, dz)
  return Number.isFinite(diagonal) && diagonal > 0 ? Math.max(diagonal * 1e-9, 1e-12) : 1e-9
}

function newSideBuilder(): SideBuilder {
  return { positions: [], indices: [], vertexIndex: new Map() }
}

function sideVertex(
  builder: SideBuilder,
  ref: CutRef,
  mesh: MeshData,
  cutPoints: Map<string, Vec3>,
): number {
  const key = ref.kind === 'vertex' ? `v:${ref.vertex}` : `e:${ref.edge}`
  const existing = builder.vertexIndex.get(key)
  if (existing !== undefined) return existing
  let x: number
  let y: number
  let z: number
  if (ref.kind === 'vertex') {
    x = mesh.positions[ref.vertex * 3] ?? 0
    y = mesh.positions[ref.vertex * 3 + 1] ?? 0
    z = mesh.positions[ref.vertex * 3 + 2] ?? 0
  } else {
    const point = cutPoints.get(ref.edge)
    if (point === undefined) {
      throw meshError('mesh-operation-failed', `切口顶点 ${ref.edge} 未计算`)
    }
    ;[x, y, z] = point
  }
  const index = builder.positions.length / 3
  builder.positions.push(x, y, z)
  builder.vertexIndex.set(key, index)
  return index
}

/** 无向边键；端点排序保证同一条边在相邻三角形里是同一个切点。 */
function edgeKeyOf(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`
}

/** 切割平面上某条边的交点；按边键缓存，两侧拿到完全相同的坐标。 */
function cutPointOf(
  edge: string,
  signed: readonly number[],
  mesh: MeshData,
  cache: Map<string, Vec3>,
): Vec3 {
  const cached = cache.get(edge)
  if (cached !== undefined) return cached
  const [rawA, rawB] = edge.split(':')
  const a = Number.parseInt(rawA ?? '0', 10)
  const b = Number.parseInt(rawB ?? '0', 10)
  const da = signed[a] ?? 0
  const db = signed[b] ?? 0
  const denominator = da - db
  // 分类容差已把 |d|<=eps 的端点视为在平面上，所以这里分母理论上不会为 0；
  // 真遇到病态输入（同一坐标的两个顶点）时退化成端点，不产生 NaN。
  const t = Math.abs(denominator) <= Number.EPSILON ? 0 : da / denominator
  const clamped = Math.min(1, Math.max(0, t))
  const ax = mesh.positions[a * 3] ?? 0
  const ay = mesh.positions[a * 3 + 1] ?? 0
  const az = mesh.positions[a * 3 + 2] ?? 0
  const bx = mesh.positions[b * 3] ?? 0
  const by = mesh.positions[b * 3 + 1] ?? 0
  const bz = mesh.positions[b * 3 + 2] ?? 0
  const point: Vec3 = [
    ax + (bx - ax) * clamped,
    ay + (by - ay) * clamped,
    az + (bz - az) * clamped,
  ]
  cache.set(edge, point)
  return point
}

function dedupeRefs(refs: readonly CutRef[]): CutRef[] {
  const result: CutRef[] = []
  for (const ref of refs) {
    const key = ref.kind === 'vertex' ? `v:${ref.vertex}` : `e:${ref.edge}`
    const previous = result[result.length - 1]
    if (
      previous !== undefined &&
      (previous.kind === 'vertex' ? `v:${previous.vertex}` : `e:${previous.edge}`) === key
    ) {
      continue
    }
    result.push(ref)
  }
  if (result.length > 1) {
    const first = result[0]
    const last = result[result.length - 1]
    if (first !== undefined && last !== undefined) {
      const firstKey = first.kind === 'vertex' ? `v:${first.vertex}` : `e:${first.edge}`
      const lastKey = last.kind === 'vertex' ? `v:${last.vertex}` : `e:${last.edge}`
      if (firstKey === lastKey) result.pop()
    }
  }
  return result
}

/**
 * 把一个三角形按平面裁成多边形（按原绕序），返回多边形顶点引用。
 *
 * `sideSign = +1` 取有符号距离 ≥ -eps 的一侧（法线正向），`-1` 取反向。
 * 多边形保持三角形原来的绕序，扇形三角化后朝向与输入一致。
 */
function clipTriangle(
  signed: readonly number[],
  vertices: readonly [number, number, number],
  sideSign: 1 | -1,
  epsilon: number,
): CutRef[] {
  const inside = [
    sideSign * signed[0]! >= -epsilon,
    sideSign * signed[1]! >= -epsilon,
    sideSign * signed[2]! >= -epsilon,
  ]
  const refs: CutRef[] = []
  for (let corner = 0; corner < 3; corner += 1) {
    const next = (corner + 1) % 3
    if (inside[corner] === true) {
      refs.push({ kind: 'vertex', vertex: vertices[corner]! })
    }
    if (inside[corner] === inside[next]) continue
    const currentDistance = signed[corner] ?? 0
    const nextDistance = signed[next] ?? 0
    if (Math.abs(currentDistance) <= epsilon) {
      refs.push({ kind: 'vertex', vertex: vertices[corner]! })
    } else if (Math.abs(nextDistance) <= epsilon) {
      refs.push({ kind: 'vertex', vertex: vertices[next]! })
    } else {
      refs.push({
        kind: 'edge',
        edge: edgeKeyOf(vertices[corner]!, vertices[next]!),
      })
    }
  }
  return dedupeRefs(refs)
}

/** 补「全部顶点都落在切割平面上」的边界环；返回补后的网格与环数。 */
function capCutLoops(
  mesh: MeshData,
  plane: PlaneFrame,
  epsilon: number,
): { mesh: MeshData; cappedLoops: number } {
  const boundary = extractBoundary(mesh)
  if (boundary.loops.length === 0) return { mesh, cappedLoops: 0 }
  const positions: number[] = Array.from(mesh.positions)
  const indices: number[] = Array.from(mesh.indices)
  let cappedLoops = 0
  const distance = (vertex: number): number => {
    const x = (mesh.positions[vertex * 3] ?? 0) - plane.origin[0]
    const y = (mesh.positions[vertex * 3 + 1] ?? 0) - plane.origin[1]
    const z = (mesh.positions[vertex * 3 + 2] ?? 0) - plane.origin[2]
    return Math.abs(x * plane.normal[0] + y * plane.normal[1] + z * plane.normal[2])
  }
  for (const loop of boundary.loops) {
    // 只补切口：任何顶点不在平面上都说明这是输入本来就有的洞，保持原样。
    if (!loop.every((vertex) => distance(vertex) <= epsilon * 4)) continue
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
      // 与 fillMeshHoles 同一朝向：边界有向边 from→to，补面用 to→from。
      indices.push(to, from, center)
    }
    cappedLoops += 1
  }
  if (cappedLoops === 0) return { mesh, cappedLoops: 0 }
  return {
    mesh: buildMeshData(new Float32Array(positions), new Uint32Array(indices)),
    cappedLoops,
  }
}

/** 焊接输出（容差 0 时原样返回，避免无谓地重建法线）。 */
function weldOutput(mesh: MeshData, tolerance: number): MeshData {
  if (tolerance <= 0) return mesh
  const welded = weldVertices(mesh, tolerance)
  return buildMeshData(welded.mesh.positions, welded.mesh.indices)
}

/** 切割核心：两侧网格 + 全部统计（split / trim 共用，避免两套切法漂移）。 */
function cutByPlane(mesh: MeshData, plane: PlaneFrame, cap: boolean): CutResult {
  const epsilon = classificationEpsilon(mesh)
  const triangleCount = Math.floor(mesh.indices.length / 3)
  const signed: number[] = new Array<number>(Math.floor(mesh.positions.length / 3))
  for (let vertex = 0; vertex < signed.length; vertex += 1) {
    const x = (mesh.positions[vertex * 3] ?? 0) - plane.origin[0]
    const y = (mesh.positions[vertex * 3 + 1] ?? 0) - plane.origin[1]
    const z = (mesh.positions[vertex * 3 + 2] ?? 0) - plane.origin[2]
    signed[vertex] =
      x * plane.normal[0] + y * plane.normal[1] + z * plane.normal[2]
  }

  const positive = newSideBuilder()
  const negative = newSideBuilder()
  const cutPoints = new Map<string, Vec3>()
  const cutSegments = new Set<string>()
  let positiveSourceTriangles = 0
  let negativeSourceTriangles = 0

  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const vertices: [number, number, number] = [
      mesh.indices[triangle * 3] ?? 0,
      mesh.indices[triangle * 3 + 1] ?? 0,
      mesh.indices[triangle * 3 + 2] ?? 0,
    ]
    const distances = [
      signed[vertices[0]] ?? 0,
      signed[vertices[1]] ?? 0,
      signed[vertices[2]] ?? 0,
    ]
    const maxAbs = Math.max(
      Math.abs(distances[0] ?? 0),
      Math.abs(distances[1] ?? 0),
      Math.abs(distances[2] ?? 0),
    )
    if (maxAbs <= epsilon) {
      // 完全贴合平面的三角形只归正侧：两侧都放会变成重复面（非流形）。
      pushTriangle(positive, vertices, mesh)
      positiveSourceTriangles += 1
      continue
    }

    // 切口对：切割一次只产生两个与平面相交的点（退化到顶点时少于 2 个）。
    const crossing: CutRef[] = []
    for (let corner = 0; corner < 3; corner += 1) {
      const next = (corner + 1) % 3
      const currentDistance = distances[corner] ?? 0
      const nextDistance = distances[next] ?? 0
      if ((currentDistance > epsilon) === (nextDistance > epsilon)) continue
      if (Math.abs(currentDistance) <= epsilon) {
        crossing.push({ kind: 'vertex', vertex: vertices[corner]! })
      } else if (Math.abs(nextDistance) <= epsilon) {
        crossing.push({ kind: 'vertex', vertex: vertices[next]! })
      } else {
        crossing.push({
          kind: 'edge',
          edge: edgeKeyOf(vertices[corner]!, vertices[next]!),
        })
      }
    }
    const uniqueCrossing = dedupeRefs(crossing)
    if (uniqueCrossing.length === 2) {
      const [first, second] = uniqueCrossing
      if (first !== undefined && second !== undefined) {
        const firstKey = first.kind === 'vertex' ? `v:${first.vertex}` : `e:${first.edge}`
        const secondKey = second.kind === 'vertex' ? `v:${second.vertex}` : `e:${second.edge}`
        cutSegments.add(firstKey < secondKey ? `${firstKey}|${secondKey}` : `${secondKey}|${firstKey}`)
      }
    }

    const positivePolygon = clipTriangle(distances, vertices, 1, epsilon)
    const negativePolygon = clipTriangle(distances, vertices, -1, epsilon)
    if (positivePolygon.length >= 3) positiveSourceTriangles += 1
    if (negativePolygon.length >= 3) negativeSourceTriangles += 1
    addPolygon(positive, positivePolygon, mesh, cutPoints, signed, epsilon)
    addPolygon(negative, negativePolygon, mesh, cutPoints, signed, epsilon)
  }

  const positiveMesh = finishSide(positive)
  const negativeMesh = finishSide(negative)
  const cappedPositive = cap ? capCutLoops(positiveMesh, plane, epsilon) : undefined
  const cappedNegative = cap ? capCutLoops(negativeMesh, plane, epsilon) : undefined
  return {
    positive: cappedPositive === undefined ? positiveMesh : cappedPositive.mesh,
    negative: cappedNegative === undefined ? negativeMesh : cappedNegative.mesh,
    positiveSourceTriangles,
    negativeSourceTriangles,
    cutEdges: cutSegments.size,
    cutVertices: cutPoints.size,
    positiveCapped: cappedPositive?.cappedLoops ?? 0,
    negativeCapped: cappedNegative?.cappedLoops ?? 0,
  }
}

function pushTriangle(
  builder: SideBuilder,
  vertices: readonly [number, number, number],
  mesh: MeshData,
): void {
  for (const vertex of vertices) {
    const key = `v:${vertex}`
    let index = builder.vertexIndex.get(key)
    if (index === undefined) {
      index = builder.positions.length / 3
      builder.positions.push(
        mesh.positions[vertex * 3] ?? 0,
        mesh.positions[vertex * 3 + 1] ?? 0,
        mesh.positions[vertex * 3 + 2] ?? 0,
      )
      builder.vertexIndex.set(key, index)
    }
    builder.indices.push(index)
  }
}

function addPolygon(
  builder: SideBuilder,
  polygon: readonly CutRef[],
  mesh: MeshData,
  cutPoints: Map<string, Vec3>,
  signed: readonly number[],
  epsilon: number,
): void {
  if (polygon.length < 3) return
  // 先补齐多边形用到的切点坐标（同一无向边在两侧共用一份缓存）。
  for (const ref of polygon) {
    if (ref.kind === 'edge' && !cutPoints.has(ref.edge)) {
      cutPointOf(ref.edge, signed, mesh, cutPoints)
    }
  }
  const indices = polygon.map((ref) => sideVertex(builder, ref, mesh, cutPoints))
  // 扇形三角化：三角形被一个平面裁剪后最多是四边形，凸性有保证；再按面积
  // 兜底跳过退化面（三个点共线/重合），避免把 0 面积三角形塞进结果。
  for (let index = 1; index + 1 < indices.length; index += 1) {
    const a = indices[0]!
    const b = indices[index]!
    const c = indices[index + 1]!
    if (triangleArea(builder.positions, a, b, c) <= epsilon * epsilon) continue
    builder.indices.push(a, b, c)
  }
}

function finishSide(builder: SideBuilder): MeshData {
  if (builder.positions.length === 0) {
    return buildMeshData(new Float32Array(0), new Uint32Array(0))
  }
  return buildMeshData(
    new Float32Array(builder.positions),
    new Uint32Array(builder.indices),
  )
}

/**
 * 按平面切割网格（两侧各一个新网格）。
 *
 * 参数：
 *  - `plane.origin` 平面上任意一点、`plane.normal` 有向法线；
 *  - `cap` 是否封切口（缺省 false）；
 *  - `tolerance` 输出顶点焊接容差（缺省 0）。
 *
 * 完全不依赖 wasm：开放网格也能切。输入网格不被修改。
 */
export function splitMeshByPlane(
  mesh: MeshData,
  plane: MeshPlane,
  options?: MeshSplitOptions,
): MeshSplitOutcome {
  const frame = readMeshPlane(plane)
  const tolerance = readTolerance(options?.tolerance)
  const cap = options?.cap === true
  const cut = cutByPlane(mesh, frame, cap)
  const positive = weldOutput(cut.positive, tolerance)
  const negative = weldOutput(cut.negative, tolerance)
  return {
    positive,
    negative,
    stats: {
      inputTriangles: Math.floor(mesh.indices.length / 3),
      positiveTriangles: Math.floor(positive.indices.length / 3),
      negativeTriangles: Math.floor(negative.indices.length / 3),
      positiveSourceTriangles: cut.positiveSourceTriangles,
      negativeSourceTriangles: cut.negativeSourceTriangles,
      cutEdges: cut.cutEdges,
      cutVertices: cut.cutVertices,
      cappedLoops: cut.positiveCapped + cut.negativeCapped,
      positive: checkWatertight(positive),
      negative: checkWatertight(negative),
    },
  }
}

/**
 * 按平面修剪，只保留一侧。
 *
 * `keepSide: 'positive'`（缺省）保留法线正向；`cap:true` 只封切口。
 * 返回的统计里 `removedTriangles` 是**完全**落在被丢弃一侧的输入三角形数，
 * 不是 `输入面数 − 输出面数`（切割会让保留侧多出三角形，直接相减会得到负数）。
 */
export function trimMeshByPlane(
  mesh: MeshData,
  plane: MeshPlane,
  options?: MeshTrimPlaneOptions,
): MeshTrimOutcome {
  const frame = readMeshPlane(plane)
  const keepSide: MeshKeepSide = options?.keepSide ?? 'positive'
  if (keepSide !== 'positive' && keepSide !== 'negative') {
    throw meshError(
      'mesh-invalid-parameter',
      `keepSide 必须是 positive / negative（当前 ${String(options?.keepSide)}）`,
      'keepSide',
    )
  }
  const tolerance = readTolerance(options?.tolerance)
  const cut = cutByPlane(mesh, frame, options?.cap === true)
  const kept = keepSide === 'positive' ? cut.positive : cut.negative
  const woh = weldOutput(kept, tolerance)
  // 「被丢弃」= 输入三角形完全没有落在保留侧；跨切平面的三角形会被保留侧
  // 切开，不能算进 removed（否则输入 12、保留侧还有 10 个来源时会算出负数）。
  const inputTriangles = Math.floor(mesh.indices.length / 3)
  const keptSourceTriangles =
    keepSide === 'positive' ? cut.positiveSourceTriangles : cut.negativeSourceTriangles
  const removedTriangles = inputTriangles - keptSourceTriangles
  return {
    mesh: woh,
    stats: {
      mode: 'plane',
      keepSide,
      beforeTriangles: Math.floor(mesh.indices.length / 3),
      afterTriangles: Math.floor(woh.indices.length / 3),
      removedTriangles,
      cutEdges: cut.cutEdges,
      cappedLoops: keepSide === 'positive' ? cut.positiveCapped : cut.negativeCapped,
      watertight: checkWatertight(woh),
    },
  }
}

/** 边界修剪的纯几何部分：把闭合折线拉伸成一个闭合棱柱网格。 */
export interface BoundaryCutterOutcome {
  readonly cutter: MeshData
  /** 折线投影到最佳拟合平面的最大偏离（米）；非平面边界不静默。 */
  readonly planarityError: number
}

/**
 * 把闭合边界折线拉伸成棱柱切割体（M3/P250）。
 *
 * 步骤：Newell 法向 → 平面内 2D 化 → 耳切三角化两端的盖 → 侧面四边形。
 * 拉伸高度取目标网格包围盒对角线的 4 倍，保证切割体在法线方向完整穿过网格。
 *
 * 限制（显式报错而不是产生烂几何）：
 *  - 折线必须闭合、至少 3 个不重复点、面积非零；
 *  - 自交/退化到无法耳切时报 `mesh-invalid-parameter`；
 *  - 非平面折线会投影到最佳拟合平面，`planarityError` 返回实际偏离。
 */
export function buildBoundaryCutter(
  boundary: MeshCurveBoundary,
  mesh: MeshData,
): BoundaryCutterOutcome {
  if (boundary === null || typeof boundary !== 'object') {
    throw meshError('mesh-invalid-parameter', 'boundary 必须是闭合折线', 'boundary')
  }
  if (boundary.closed !== true) {
    throw meshError(
      'mesh-invalid-parameter',
      '按边界修剪需要闭合折线（closed:true）',
      'boundary.closed',
    )
  }
  if (!Array.isArray(boundary.points) || boundary.points.length < 3) {
    throw meshError(
      'mesh-invalid-parameter',
      '边界折线至少需要 3 个点',
      'boundary.points',
    )
  }
  const points: Vec3[] = []
  for (let index = 0; index < boundary.points.length; index += 1) {
    const point = boundary.points[index]
    if (!isVec3(point)) {
      throw meshError(
        'mesh-invalid-parameter',
        `boundary.points[${index}] 必须是三个有限数字`,
        `boundary.points[${index}]`,
      )
    }
    const previous = points[points.length - 1]
    if (
      previous !== undefined &&
      previous[0] === point[0] &&
      previous[1] === point[1] &&
      previous[2] === point[2]
    ) {
      continue
    }
    points.push([point[0], point[1], point[2]])
  }
  const firstPoint = points[0]
  const lastPoint = points[points.length - 1]
  if (
    points.length > 1 &&
    firstPoint !== undefined &&
    lastPoint !== undefined &&
    firstPoint[0] === lastPoint[0] &&
    firstPoint[1] === lastPoint[1] &&
    firstPoint[2] === lastPoint[2]
  ) {
    points.pop()
  }
  if (points.length < 3) {
    throw meshError(
      'mesh-invalid-parameter',
      '边界折线去重后少于 3 个点，无法拉伸成切割体',
      'boundary.points',
    )
  }
  if (isCollinear(points)) {
    throw meshError(
      'mesh-invalid-parameter',
      '边界折线所有点共线，没有可拉伸的截面',
      'boundary.points',
    )
  }

  // Newell 法向：对任意平面/近平面多边形稳定，不依赖前三个点是否共线。
  const normal = newellNormal(points)
  if (normal === null) {
    throw meshError('mesh-invalid-parameter', '无法确定边界折线的平面法向', 'boundary.points')
  }

  // 最佳拟合平面上的原点取质心；2D 基取「第一条有效边」在平面内的方向。
  let originX = 0
  let originY = 0
  let originZ = 0
  for (const point of points) {
    originX += point[0]
    originY += point[1]
    originZ += point[2]
  }
  originX /= points.length
  originY /= points.length
  originZ /= points.length
  const basis = planeBasis(points, normal, [originX, originY, originZ])
  if (basis === null) {
    throw meshError('mesh-invalid-parameter', '无法在边界平面上建立二维坐标系', 'boundary.points')
  }
  const { u, v } = basis
  const projected: { readonly x: number; readonly y: number; readonly point: Vec3 }[] = []
  let planarityError = 0
  for (const point of points) {
    const dx = point[0] - originX
    const dy = point[1] - originY
    const dz = point[2] - originZ
    const x = dx * u[0] + dy * u[1] + dz * u[2]
    const y = dx * v[0] + dy * v[1] + dz * v[2]
    const height = dx * normal[0] + dy * normal[1] + dz * normal[2]
    planarityError = Math.max(planarityError, Math.abs(height))
    projected.push({ x, y, point })
  }

  // 统一为逆时针（从 +normal 看）：面积 < 0 时反转点序，耳切/盖面绕序才一致。
  const signedArea = polygonSignedArea(projected)
  if (Math.abs(signedArea) <= 1e-12) {
    throw meshError('mesh-invalid-parameter', '边界折线投影面积为 0，无法拉伸', 'boundary.points')
  }
  if (signedArea < 0) {
    projected.reverse()
  }
  const triangulation = earClip(projected)
  if (triangulation === null) {
    throw meshError(
      'mesh-invalid-parameter',
      '边界折线无法三角化（可能自交或退化）；请检查折线是否简单闭合',
      'boundary.points',
    )
  }

  const bounds = computeBounds(mesh)
  const diagonal =
    bounds === null
      ? 1
      : Math.hypot(
          bounds.max[0] - bounds.min[0],
          bounds.max[1] - bounds.min[1],
          bounds.max[2] - bounds.min[2],
        )
  const halfHeight = Math.max(Number.isFinite(diagonal) ? diagonal * 2 : 2, 1)
  const positions: number[] = []
  for (const entry of projected) {
    positions.push(
      entry.point[0] - normal[0] * halfHeight,
      entry.point[1] - normal[1] * halfHeight,
      entry.point[2] - normal[2] * halfHeight,
    )
  }
  for (const entry of projected) {
    positions.push(
      entry.point[0] + normal[0] * halfHeight,
      entry.point[1] + normal[1] * halfHeight,
      entry.point[2] + normal[2] * halfHeight,
    )
  }
  const count = projected.length
  const indices: number[] = []
  for (const [a, b, c] of triangulation) {
    // 顶盖朝 +normal（CCW）；底盖反向。
    indices.push(count + a, count + b, count + c)
    indices.push(a, c, b)
  }
  for (let index = 0; index < count; index += 1) {
    const next = (index + 1) % count
    const bottomA = index
    const bottomB = next
    const topA = count + index
    const topB = count + next
    indices.push(bottomA, bottomB, topB)
    indices.push(bottomA, topB, topA)
  }
  return {
    cutter: buildMeshData(new Float32Array(positions), new Uint32Array(indices)),
    planarityError,
  }
}

function isCollinear(points: readonly Vec3[]): boolean {
  const a = points[0]
  const b = points[1]
  if (a === undefined || b === undefined) return true
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const dz = b[2] - a[2]
  const length = Math.hypot(dx, dy, dz)
  if (length <= 0) return true
  const ux = dx / length
  const uy = dy / length
  const uz = dz / length
  for (let index = 2; index < points.length; index += 1) {
    const point = points[index]
    if (point === undefined) continue
    const px = point[0] - a[0]
    const py = point[1] - a[1]
    const pz = point[2] - a[2]
    const crossX = uy * pz - uz * py
    const crossY = uz * px - ux * pz
    const crossZ = ux * py - uy * px
    if (Math.hypot(crossX, crossY, crossZ) > 1e-12) return false
  }
  return true
}

function newellNormal(points: readonly Vec3[]): Vec3 | null {
  let nx = 0
  let ny = 0
  let nz = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]!
    const next = points[(index + 1) % points.length]!
    nx += (current[1] - next[1]) * (current[2] + next[2])
    ny += (current[2] - next[2]) * (current[0] + next[0])
    nz += (current[0] - next[0]) * (current[1] + next[1])
  }
  const length = Math.hypot(nx, ny, nz)
  if (!Number.isFinite(length) || length <= 1e-12) return null
  return [nx / length, ny / length, nz / length]
}

function planeBasis(
  points: readonly Vec3[],
  normal: Vec3,
  origin: Vec3,
): { readonly u: Vec3; readonly v: Vec3 } | null {
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]!
    const next = points[(index + 1) % points.length]!
    const dx = next[0] - current[0]
    const dy = next[1] - current[1]
    const dz = next[2] - current[2]
    const dot = dx * normal[0] + dy * normal[1] + dz * normal[2]
    let ux = dx - normal[0] * dot
    let uy = dy - normal[1] * dot
    let uz = dz - normal[2] * dot
    const length = Math.hypot(ux, uy, uz)
    if (length <= 1e-12) continue
    ux /= length
    uy /= length
    uz /= length
    const vx = normal[1] * uz - normal[2] * uy
    const vy = normal[2] * ux - normal[0] * uz
    const vz = normal[0] * uy - normal[1] * ux
    return { u: [ux, uy, uz], v: [vx, vy, vz] }
  }
  // 所有边都退化：用任意与法向不平行的轴构造基（点集共线已在上面拒绝，
  // 这里只作兜底，保证不返回 null 时调用方不会读 undefined）。
  const axis: Vec3 = Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
  const dot = axis[0] * normal[0] + axis[1] * normal[1] + axis[2] * normal[2]
  const ux = axis[0] - normal[0] * dot
  const uy = axis[1] - normal[1] * dot
  const uz = axis[2] - normal[2] * dot
  const length = Math.hypot(ux, uy, uz)
  if (length <= 1e-12) return null
  return {
    u: [ux / length, uy / length, uz / length],
    v: [
      normal[1] * (uz / length) - normal[2] * (uy / length),
      normal[2] * (ux / length) - normal[0] * (uz / length),
      normal[0] * (uy / length) - normal[1] * (ux / length),
    ],
  }
}

function polygonSignedArea(
  points: readonly { readonly x: number; readonly y: number }[],
): number {
  let area = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]!
    const next = points[(index + 1) % points.length]!
    area += current.x * next.y - next.x * current.y
  }
  return area / 2
}

function pointInTriangle(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): boolean {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by)
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy)
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay)
  const hasNegative = d1 < 0 || d2 < 0 || d3 < 0
  const hasPositive = d1 > 0 || d2 > 0 || d3 > 0
  return !(hasNegative && hasPositive)
}

/** 耳切三角化（输入须逆时针）；无法切完整时返回 `null` 而不是输出烂面。 */
function earClip(
  points: readonly { readonly x: number; readonly y: number }[],
): [number, number, number][] | null {
  const remaining = points.map((_, index) => index)
  const triangles: [number, number, number][] = []
  let guard = 0
  while (remaining.length > 3 && guard < points.length * points.length) {
    guard += 1
    let earFound = false
    for (let index = 0; index < remaining.length; index += 1) {
      const previous = remaining[(index + remaining.length - 1) % remaining.length]!
      const current = remaining[index]!
      const next = remaining[(index + 1) % remaining.length]!
      const a = points[previous]!
      const b = points[current]!
      const c = points[next]!
      const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
      if (cross <= 1e-12) continue
      let containsOther = false
      for (const candidate of remaining) {
        if (candidate === previous || candidate === current || candidate === next) continue
        const point = points[candidate]!
        if (pointInTriangle(point.x, point.y, a.x, a.y, b.x, b.y, c.x, c.y)) {
          containsOther = true
          break
        }
      }
      if (containsOther) continue
      triangles.push([previous, current, next])
      remaining.splice(index, 1)
      earFound = true
      break
    }
    if (!earFound) return null
  }
  if (remaining.length !== 3) return null
  const [a, b, c] = remaining
  if (a === undefined || b === undefined || c === undefined) return null
  triangles.push([a, b, c])
  return triangles
}

/** 三角形面积（用扁平坐标与三个下标；退化返回 0）。 */
function triangleArea(
  positions: ArrayLike<number>,
  a: number,
  b: number,
  c: number,
): number {
  const ax = positions[a * 3] ?? 0
  const ay = positions[a * 3 + 1] ?? 0
  const az = positions[a * 3 + 2] ?? 0
  const abx = (positions[b * 3] ?? 0) - ax
  const aby = (positions[b * 3 + 1] ?? 0) - ay
  const abz = (positions[b * 3 + 2] ?? 0) - az
  const acx = (positions[c * 3] ?? 0) - ax
  const acy = (positions[c * 3 + 1] ?? 0) - ay
  const acz = (positions[c * 3 + 2] ?? 0) - az
  const crossX = aby * acz - abz * acy
  const crossY = abz * acx - abx * acz
  const crossZ = abx * acy - aby * acx
  return Math.hypot(crossX, crossY, crossZ) / 2
}
