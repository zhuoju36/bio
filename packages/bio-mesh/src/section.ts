/**
 * 平面断面（截面轮廓）纯函数（S5/P258）。
 *
 * 语义：给定三角网格与一张平面，求**平面与网格的交线**（每条三角形最多
 * 贡献一条线段）。这与 `plane.ts` 的切割/修剪不同：
 *
 *  - 切割产出两个**新网格**（要三角化切口、可选封口）；
 *  - 断面产出**线段集合**（不产生网格、不改输入），用于"剖切轮廓长度/闭合环"
 *    这类只读分析。
 *
 * 为什么不复用 `splitMeshByPlane`：它为了三角化两侧会做顶点焊接与封口，
 * 切口边只作为中间量；把"交线"从切割结果反推会依赖三角化细节，且在
 * `cap:false` 时切口边并不可靠。断面只需要边-面求交，直接算更短也更稳。
 *
 * 三个口径：
 *
 *  1. **每条三角形最多一段**：平面切三角形就是一条线段；共面三角形（整个
 *     三角形躺在平面上）不产线段，只计数（`coplanarTriangles`），否则一个
 *     平面会把共面面的所有边都算进轮廓。
 *  2. **容差随包围盒缩放**：顶点到平面的距离判定用包围盒对角线的 `1e-9`
 *     （米）。1 mm 级零件与 100 m 模型都不会因为用固定 1e-9 把顶点判到错误
 *     一侧。
 *  3. **只报事实**：返回线段数、去重后点数、总长度、闭合环数/开放链数。
 *     "闭合环"按线段端点邻接（每个点度数 2 = 闭合）判定，不假设网格水密。
 *
 * 单位：坐标米，长度米。零依赖（不 import three/wasm/DOM）。
 */

import { meshError } from './errors.ts'
import type { MeshAnalysisInput } from './analysis.ts'
import type { MeshBounds, Vec3 } from './types.ts'

/** 断面平面（法向不必归一，内部会归一；零法向拒绝）。 */
export interface MeshSectionPlane {
  readonly origin: Vec3
  readonly normal: Vec3
}

/** 一次断面分析的结果。 */
export interface MeshSectionResult {
  /** 归一化后的平面（法向单位长度）。 */
  readonly plane: MeshSectionPlane
  /** 线段数（每条线段两个端点，坐标按 x0,y0,z0,x1,y1,z1 扁平排列）。 */
  readonly segmentCount: number
  /** 去重后的交点数量。 */
  readonly pointCount: number
  /** 所有线段长度之和（米）。 */
  readonly totalLength: number
  /** 扁平线段坐标：每 6 个数一段。 */
  readonly segments: Float32Array
  /**
   * 闭合环数量：一个连通分量里所有交点度数都是 2。
   * 圆柱/球被切一刀得到 1 个闭合环；开放面片的切口通常是开放链。
   */
  readonly closedLoopCount: number
  /** 开放链数量（端点度数不等于 2 的连通分量）。 */
  readonly openChainCount: number
  /** 完全落在平面上的三角形数量（不产线段，只计数）。 */
  readonly coplanarTriangles: number
  /** 断面线段包围盒；没有线段时为 `null`。 */
  readonly bounds: MeshBounds | null
}

const EPSILON = 1e-12

function isFiniteVec3(value: unknown): value is Vec3 {
  if (!Array.isArray(value) || value.length !== 3) return false
  return value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
}

/**
 * 读取并归一化断面平面；畸形输入抛 `mesh-invalid-parameter`（HTTP 400）。
 *
 * 与 `plane.ts` 的 `readMeshPlane` 同口径（origin 有限、normal 非零），
 * 但这里重新写一份是为了不让断面依赖切割模块的内部类型（切割的
 * `PlaneFrame` 不导出）。**口径必须一致**：两处都用"origin 有限 + normal
 * 非零 + 单位化"。
 */
export function readSectionPlane(plane: unknown): MeshSectionPlane {
  if (plane === null || typeof plane !== 'object') {
    throw meshError('mesh-invalid-parameter', 'plane 必须是 {origin, normal}', 'plane')
  }
  const value = plane as { origin?: unknown; normal?: unknown }
  if (!isFiniteVec3(value.origin)) {
    throw meshError(
      'mesh-invalid-parameter',
      'plane.origin 必须是三个有限数字组成的坐标',
      'plane.origin',
    )
  }
  if (!isFiniteVec3(value.normal)) {
    throw meshError(
      'mesh-invalid-parameter',
      'plane.normal 必须是三个有限数字组成的向量',
      'plane.normal',
    )
  }
  const length = Math.hypot(value.normal[0], value.normal[1], value.normal[2])
  if (!Number.isFinite(length) || length <= EPSILON) {
    throw meshError(
      'mesh-invalid-parameter',
      'plane.normal 必须是非零有限向量（零法线无法定义断面）',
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

interface PointUnion {
  readonly points: number[]
  readonly keys: Map<string, number>
}

/**
 * 交点去重：同一位置（容差内）只存一次。
 *
 * 用 `round(value / tolerance)` 量化成整数键而不是逐点比较：断面可能几万段，
 * O(n²) 去重会让大模型的剖切分析卡住。量化在容差边界上可能把两个相距
 * 0.6·tolerance 的点合并或分开，这是可接受的——它只影响"连通分量"的计数，
 * 不影响总长度（线段本身仍由三角形输出）。
 */
function pointKey(position: readonly [number, number, number], tolerance: number): string {
  return `${Math.round(position[0] / tolerance)},${Math.round(position[1] / tolerance)},${Math.round(position[2] / tolerance)}`
}

function addPoint(
  store: PointUnion,
  position: readonly [number, number, number],
  tolerance: number,
): number {
  const key = pointKey(position, tolerance)
  const existing = store.keys.get(key)
  if (existing !== undefined) return existing
  const index = store.points.length / 3
  store.points.push(position[0], position[1], position[2])
  store.keys.set(key, index)
  return index
}

/**
 * 平面断面：求平面与三角网格的交线。
 *
 * @param mesh 只读网格输入（`positions` 扁平坐标 + `indices` 三索引一组）
 * @param plane `{origin, normal}`；法向不必归一
 * @returns 线段/长度/闭合环计数；没有交线时 `segmentCount = 0`
 */
export function sectionMeshByPlane(
  mesh: MeshAnalysisInput,
  plane: unknown,
): MeshSectionResult {
  const frame = readSectionPlane(plane)
  const positions = mesh.positions
  const indices = mesh.indices
  const vertexCount = Math.floor(positions.length / 3)
  const triangleCount = Math.floor(indices.length / 3)

  // 容差随包围盒缩放；空/退化网格退回到 1e-9 m（不改变"没有交线"的结论）。
  let diagonal = 0
  if (vertexCount > 0) {
    let minX = Infinity
    let minY = Infinity
    let minZ = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    let maxZ = -Infinity
    for (let vertex = 0; vertex < vertexCount; vertex += 1) {
      const x = positions[vertex * 3]
      const y = positions[vertex * 3 + 1]
      const z = positions[vertex * 3 + 2]
      if (
        typeof x !== 'number' ||
        typeof y !== 'number' ||
        typeof z !== 'number' ||
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        !Number.isFinite(z)
      ) {
        continue
      }
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (z < minZ) minZ = z
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
      if (z > maxZ) maxZ = z
    }
    if (Number.isFinite(minX) && Number.isFinite(maxX)) {
      diagonal = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ)
    }
  }
  const tolerance = diagonal > 0 ? Math.max(diagonal * 1e-9, 1e-12) : 1e-9

  const distanceToPlane = (vertex: number): number => {
    const x = positions[vertex * 3]
    const y = positions[vertex * 3 + 1]
    const z = positions[vertex * 3 + 2]
    if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number') return NaN
    return (
      (x - frame.origin[0]) * frame.normal[0] +
      (y - frame.origin[1]) * frame.normal[1] +
      (z - frame.origin[2]) * frame.normal[2]
    )
  }

  const store: PointUnion = { points: [], keys: new Map() }
  /** 线段端点（store 里的索引），每 2 个一段。 */
  const segmentEnds: number[] = []
  let coplanarTriangles = 0

  /** 三角形内边 (a,b) 与平面的交点；无交点返回 null。 */
  const edgePoint = (
    a: number,
    b: number,
    da: number,
    db: number,
  ): readonly [number, number, number] | null => {
    const ax = positions[a * 3]
    const ay = positions[a * 3 + 1]
    const az = positions[a * 3 + 2]
    const bx = positions[b * 3]
    const by = positions[b * 3 + 1]
    const bz = positions[b * 3 + 2]
    if (
      typeof ax !== 'number' ||
      typeof ay !== 'number' ||
      typeof az !== 'number' ||
      typeof bx !== 'number' ||
      typeof by !== 'number' ||
      typeof bz !== 'number' ||
      !Number.isFinite(da) ||
      !Number.isFinite(db)
    ) {
      return null
    }
    const aOnPlane = Math.abs(da) <= tolerance
    const bOnPlane = Math.abs(db) <= tolerance
    if (aOnPlane && bOnPlane) return null
    if (aOnPlane) return [ax, ay, az]
    if (bOnPlane) return [bx, by, bz]
    if (da * db > 0) return null
    const t = da / (da - db)
    if (!Number.isFinite(t) || t < 0 || t > 1) return null
    return [ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t]
  }

  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const ia = indices[triangle * 3]
    const ib = indices[triangle * 3 + 1]
    const ic = indices[triangle * 3 + 2]
    if (ia === undefined || ib === undefined || ic === undefined) continue
    if (ia < 0 || ib < 0 || ic < 0 || ia >= vertexCount || ib >= vertexCount || ic >= vertexCount) {
      continue
    }
    const da = distanceToPlane(ia)
    const db = distanceToPlane(ib)
    const dc = distanceToPlane(ic)
    if (!Number.isFinite(da) || !Number.isFinite(db) || !Number.isFinite(dc)) continue
    const onPlane = [Math.abs(da), Math.abs(db), Math.abs(dc)].map(
      (value) => value <= tolerance,
    )
    if (onPlane[0] && onPlane[1] && onPlane[2]) {
      coplanarTriangles += 1
      continue
    }

    // 三条边各自求交 → 去重后应得 2 个点；顶点共面时也可能得 2 个（一条边
    // 整个落在平面上 → 两个端点共面，得到 2 点；这仍是"三角形内的一条线段"）。
    const raw: (readonly [number, number, number])[] = []
    const edgeAB = edgePoint(ia, ib, da, db)
    if (edgeAB !== null) raw.push(edgeAB)
    const edgeBC = edgePoint(ib, ic, db, dc)
    if (edgeBC !== null) raw.push(edgeBC)
    const edgeCA = edgePoint(ic, ia, dc, da)
    if (edgeCA !== null) raw.push(edgeCA)
    if (raw.length < 2) continue

    // 去重（容差内）后挑距离最远的两个点：一条边共面时 raw 可能是 3 个
    // 共线点，最长的一对就是这条边。
    const unique: { index: number; point: readonly [number, number, number] }[] = []
    for (const point of raw) {
      const key = pointKey(point, tolerance)
      if (unique.some((entry) => pointKey(entry.point, tolerance) === key)) continue
      unique.push({ index: -1, point })
    }
    if (unique.length < 2) continue
    let bestA = 0
    let bestB = 1
    let bestDistance = -1
    for (let i = 0; i < unique.length; i += 1) {
      const first = unique[i]
      if (first === undefined) continue
      for (let j = i + 1; j < unique.length; j += 1) {
        const second = unique[j]
        if (second === undefined) continue
        const distance = Math.hypot(
          first.point[0] - second.point[0],
          first.point[1] - second.point[1],
          first.point[2] - second.point[2],
        )
        if (distance > bestDistance) {
          bestDistance = distance
          bestA = i
          bestB = j
        }
      }
    }
    // 长度为零的"交线"（退化为一个点）不是断面。
    if (!(bestDistance > tolerance)) continue
    const segmentA = unique[bestA]
    const segmentB = unique[bestB]
    if (segmentA === undefined || segmentB === undefined) continue
    segmentEnds.push(
      addPoint(store, segmentA.point, tolerance),
      addPoint(store, segmentB.point, tolerance),
    )
  }

  const segmentCount = segmentEnds.length / 2
  const segments = new Float32Array(segmentCount * 6)
  let totalLength = 0
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (let segment = 0; segment < segmentCount; segment += 1) {
    const a = segmentEnds[segment * 2]
    const b = segmentEnds[segment * 2 + 1]
    if (a === undefined || b === undefined) continue
    const ax = store.points[a * 3] ?? 0
    const ay = store.points[a * 3 + 1] ?? 0
    const az = store.points[a * 3 + 2] ?? 0
    const bx = store.points[b * 3] ?? 0
    const by = store.points[b * 3 + 1] ?? 0
    const bz = store.points[b * 3 + 2] ?? 0
    segments[segment * 6] = ax
    segments[segment * 6 + 1] = ay
    segments[segment * 6 + 2] = az
    segments[segment * 6 + 3] = bx
    segments[segment * 6 + 4] = by
    segments[segment * 6 + 5] = bz
    totalLength += Math.hypot(bx - ax, by - ay, bz - az)
    for (const [x, y, z] of [
      [ax, ay, az],
      [bx, by, bz],
    ] as const) {
      if (x < min[0]) min[0] = x
      if (y < min[1]) min[1] = y
      if (z < min[2]) min[2] = z
      if (x > max[0]) max[0] = x
      if (y > max[1]) max[1] = y
      if (z > max[2]) max[2] = z
    }
  }

  // 连通分量：端点邻接表 → 逐段游走，按"分量内所有点度数是否都是 2"分环/链。
  const adjacency = new Map<number, number[]>()
  for (let segment = 0; segment < segmentCount; segment += 1) {
    const a = segmentEnds[segment * 2]
    const b = segmentEnds[segment * 2 + 1]
    if (a === undefined || b === undefined) continue
    adjacency.set(a, [...(adjacency.get(a) ?? []), segment])
    adjacency.set(b, [...(adjacency.get(b) ?? []), segment])
  }
  const visited = new Uint8Array(segmentCount)
  let closedLoopCount = 0
  let openChainCount = 0
  for (let seed = 0; seed < segmentCount; seed += 1) {
    if (visited[seed] === 1) continue
    const stack = [seed]
    visited[seed] = 1
    const componentPoints = new Set<number>()
    const componentSegments = [seed]
    while (stack.length > 0) {
      const segment = stack.pop()
      if (segment === undefined) break
      for (const end of [segmentEnds[segment * 2], segmentEnds[segment * 2 + 1]]) {
        if (end === undefined) continue
        componentPoints.add(end)
        for (const next of adjacency.get(end) ?? []) {
          if (visited[next] === 1) continue
          visited[next] = 1
          componentSegments.push(next)
          stack.push(next)
        }
      }
    }
    let allDegreeTwo = true
    for (const point of componentPoints) {
      if ((adjacency.get(point) ?? []).length !== 2) {
        allDegreeTwo = false
        break
      }
    }
    if (allDegreeTwo) closedLoopCount += 1
    else openChainCount += 1
  }

  const result: MeshSectionResult = {
    plane: frame,
    segmentCount,
    pointCount: store.points.length / 3,
    totalLength,
    segments,
    closedLoopCount,
    openChainCount,
    coplanarTriangles,
    bounds:
      segmentCount === 0
        ? null
        : {
            min: [min[0], min[1], min[2]],
            max: [max[0], max[1], max[2]],
          },
  }
  return result
}
