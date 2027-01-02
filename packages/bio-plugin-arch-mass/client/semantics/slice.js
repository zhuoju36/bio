/**
 * 水平剖切内核：把只读三角网格快照按标高切成闭合轮廓环并求**精确平面面积**
 * （ADR-0066 M0）。
 *
 * 本文件不碰 DOM、不碰 three、不发请求：浏览器面板（M1）与 Node 测试跑同一份
 * 实现。输入是 `api.viewport.sceneMesh()`（ADR-0065 M0）的单体网格：
 *
 * ```js
 * { positions: Float32Array, indices: Uint32Array } // 世界坐标，mm，Z-up
 * ```
 *
 * ## 算法口径（M0 冻结）
 *
 * 1. **逐三角形与平面 Z=z 求交**：把三个顶点到平面的有符号距离分类为
 *    `上 / 下 / 共面`（容差 `tolerance`，默认 **1e-6 mm**）。
 *    - 三个顶点都共面 → 该三角面躺在切片平面内，**跳过**（它不对应"横穿"，
 *      面积由相邻非共面三角面在平面内的边闭合出来，跳过可避免重复计数）；
 *    - 一条边两端共面 → 这条边就是交线（"顶点共面时用边与平面求交"）；
 *    - 一个顶点共面 → 交点就是该顶点（只产生一个点时没有线段）；
 *    - 两端异号 → 线性插值求交点；
 *    - 两端同号 → 无交点。
 * 2. **线段定向**：用三角形绕序算出外向法向 `n`，切片平面的水平方向
 *    `d = k × n = (-n_y, n_x)`（`k` 为 +Z）。把线段两端按 `d` 排序，于是
 *    外环一律 **CCW**、洞一律 **CW**——与"从 +Z 俯视"的直觉一致。
 * 3. **链环**：端点按 `tolerance` 容差量化合并（3×3 邻格搜索），再沿定向线段
 *    首尾相接。走到分叉点时选"转角最小"的下一段（确定性）。回到起点即闭环；
 *    走不通即开链——**开链不猜**：整单返回
 *    `{ ok:false, reason:'切片未形成闭合环', openChainCount }`。
 * 4. **面积**：每个环取 shoelace 有符号面积；按嵌套深度（奇偶）判定外环/洞，
 *    再与方向符号交叉校验（网格整体绕序反了也能识别）。面积 = 外环 − 洞，
 *    单位 **mm²**，另给 `areaM2 = area / 1e6`。
 * 5. **退化输入**：空网格 / 平面与网格无交集 → `{ ok:true, area:0 }`（明确
 *    选择"合法空结果"而不是失败）；非有限坐标、索引越界、长度非 3 的倍数 →
 *    `{ ok:false, reason }`。退化三角形（面积 ≈ 0）跳过并记 warning。
 *
 * ## 复杂度
 *
 * 设三角形数 `T`、切片线段数 `S`、闭环数 `L`、环上顶点总数 `V`。
 * 求交与端点合并 **O(T + S)**，链环 **O(S)**（分叉点按候选数线性扫描），
 * 嵌套判定 **O(L²·V)**（L 通常 < 10，V 为轮廓点数）。内存 **O(T + S)**。
 *
 * ## 已知取舍
 *
 * - 只做**纯 double 运算**，不做有理数/精确谓词；容差固定 1e-6 mm，足以吸收
 *   double 与 Float32 输入的舍入误差（1 nm 远小于任何有意义的建筑尺寸）。
 * - 切片平面**正好**穿过一个水平面时，该水平面本身被跳过；截面由相邻侧面在
 *   平面内的边闭合（对闭合体块等价于"取该标高截面"，已在单测中用立方体
 *   z=0 与 z=6000 钉住）。
 */

import { t } from '../i18n.js'
import { normalizeLevelTable } from './level-table.js'

/** 端点合并 / 交点分类的默认绝对容差（mm）：1e-6 mm = 1 nm。 */
export const DEFAULT_TOLERANCE = 1e-6

/** 逐层切片的默认采样位置：层底 + height × 0.5（层中）。 */
export const DEFAULT_SAMPLE_RATIO = 0.5

/** 开链失败时固定使用的 reason（调用方 / 测试可直接匹配）。 */
export const OPEN_CHAIN_REASON = t('archmass.the-slice-did-not-form-a-closed-loop')

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function isArrayLike(value) {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof value.length === 'number' &&
    Number.isInteger(value.length) &&
    value.length >= 0
  )
}

/**
 * 校验并复制网格输入；失败返回可读 reason，不抛异常。
 *
 * 语义层其它模块（立面面积 / 体形系数）复用同一口径：索引越界、长度不是 3 的
 * 倍数、非有限坐标都在这里一次拒绝，不在各算法里各写一套。
 */
export function readMeshData(mesh) {
  return readMesh(mesh)
}

/** 校验并复制网格输入；失败返回可读 reason，不抛异常。 */
function readMesh(mesh) {
  if (!isRecord(mesh)) {
    return { ok: false, reason: t('archmass.mesh-must-be-an-object') }
  }
  const positions = mesh.positions
  if (!isArrayLike(positions)) {
    return { ok: false, reason: t('archmass.mesh-positions-is-missing-or-unreadable') }
  }
  if (positions.length % 3 !== 0) {
    return { ok: false, reason: t('archmass.mesh-positions-length-must-be-a-multiple-of-3') }
  }
  const indices = mesh.indices
  if (!isArrayLike(indices)) {
    return { ok: false, reason: t('archmass.mesh-indices-is-missing-or-unreadable') }
  }
  if (indices.length % 3 !== 0) {
    return { ok: false, reason: t('archmass.mesh-indices-length-must-be-a-multiple-of-3') }
  }

  const vertexCount = positions.length / 3
  const copiedPositions = new Float64Array(positions.length)
  for (let i = 0; i < positions.length; i += 1) {
    const value = Number(positions[i])
    if (!Number.isFinite(value)) {
      return { ok: false, reason: t('archmass.mesh-positions-0-is-not-a-finite-number', { 0: i }) }
    }
    copiedPositions[i] = value
  }

  const copiedIndices = new Uint32Array(indices.length)
  for (let i = 0; i < indices.length; i += 1) {
    const value = Number(indices[i])
    if (!Number.isInteger(value) || value < 0 || value >= vertexCount) {
      return { ok: false, reason: t('archmass.mesh-indices-0-is-not-a-valid-vertex-index', { 0: i }) }
    }
    copiedIndices[i] = value
  }

  return { ok: true, positions: copiedPositions, indices: copiedIndices }
}

/** 读取容差选项：非法值回退默认，保证切片永远可执行。 */
function readTolerance(options) {
  if (isRecord(options) && isFiniteNumber(options.tolerance) && options.tolerance > 0) {
    return options.tolerance
  }
  return DEFAULT_TOLERANCE
}

/**
 * 端点合并器：把相距 ≤ tolerance 的点吸附成同一个拓扑端点。
 * 量化到 `tolerance` 网格并检查 3×3 邻格，避免"点落在格子边界两侧"漏合并。
 */
class PointRegistry {
  constructor(tolerance) {
    this.tolerance = tolerance
    /** @type {Map<string, number[]>} 量化格 → 点索引列表 */
    this.cells = new Map()
    /** @type {Array<[number, number]>} */
    this.points = []
  }

  /** @returns {number} 合并后的点索引 */
  add(x, y) {
    const tolerance = this.tolerance
    const cellX = Math.round(x / tolerance)
    const cellY = Math.round(y / tolerance)
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        const bucket = this.cells.get(`${cellX + dx},${cellY + dy}`)
        if (bucket === undefined) continue
        for (const index of bucket) {
          const point = this.points[index]
          if (Math.abs(point[0] - x) <= tolerance && Math.abs(point[1] - y) <= tolerance) {
            return index
          }
        }
      }
    }
    const index = this.points.length
    this.points.push([x, y])
    const key = `${cellX},${cellY}`
    const bucket = this.cells.get(key)
    if (bucket === undefined) this.cells.set(key, [index])
    else bucket.push(index)
    return index
  }
}

/**
 * 单个三角形与 Z=z 平面的交线段。
 *
 * @returns {{segment:{x0:number,y0:number,x1:number,y1:number}|null, degenerate:boolean, coplanar:boolean}}
 */
function triangleSlice(positions, indices, triangle, z, tolerance) {
  const ia = indices[triangle * 3]
  const ib = indices[triangle * 3 + 1]
  const ic = indices[triangle * 3 + 2]
  const ax = positions[ia * 3]
  const ay = positions[ia * 3 + 1]
  const az = positions[ia * 3 + 2]
  const bx = positions[ib * 3]
  const by = positions[ib * 3 + 1]
  const bz = positions[ib * 3 + 2]
  const cx = positions[ic * 3]
  const cy = positions[ic * 3 + 1]
  const cz = positions[ic * 3 + 2]

  const da = az - z
  const db = bz - z
  const dc = cz - z
  const sa = da > tolerance ? 1 : da < -tolerance ? -1 : 0
  const sb = db > tolerance ? 1 : db < -tolerance ? -1 : 0
  const sc = dc > tolerance ? 1 : dc < -tolerance ? -1 : 0

  if (sa === 0 && sb === 0 && sc === 0) {
    return { segment: null, degenerate: false, coplanar: true }
  }
  if (sa === sb && sb === sc) {
    return { segment: null, degenerate: false, coplanar: false }
  }

  // 外向法向 n = (b-a) × (c-a)；切片方向 d = k × n = (-n_y, n_x)。
  const ux = bx - ax
  const uy = by - ay
  const uz = bz - az
  const vx = cx - ax
  const vy = cy - ay
  const vz = cz - az
  const nx = uy * vz - uz * vy
  const ny = uz * vx - ux * vz
  const nz = ux * vy - uy * vx
  const normalLength = Math.sqrt(nx * nx + ny * ny + nz * nz)
  const scaleSquared = Math.max(
    ux * ux + uy * uy + uz * uz,
    vx * vx + vy * vy + vz * vz,
    (cx - bx) * (cx - bx) + (cy - by) * (cy - by) + (cz - bz) * (cz - bz),
  )
  if (!(normalLength > 1e-12 * scaleSquared)) {
    return { segment: null, degenerate: true, coplanar: false }
  }
  const directionX = -ny
  const directionY = nx

  /** @type {Array<[number, number]>} */
  const points = []
  const addPoint = (x, y) => {
    for (const point of points) {
      if (Math.abs(point[0] - x) <= tolerance && Math.abs(point[1] - y) <= tolerance) return
    }
    points.push([x, y])
  }

  const considerEdge = (x0, y0, d0, s0, x1, y1, d1, s1) => {
    if (s0 === 0 && s1 === 0) {
      // 整条边躺在切片平面内：它本身就是交线。
      addPoint(x0, y0)
      addPoint(x1, y1)
      return
    }
    if (s0 === 0) {
      addPoint(x0, y0)
      return
    }
    if (s1 === 0) {
      addPoint(x1, y1)
      return
    }
    if (s0 !== s1) {
      const t = d0 / (d0 - d1)
      addPoint(x0 + t * (x1 - x0), y0 + t * (y1 - y0))
    }
  }

  considerEdge(ax, ay, da, sa, bx, by, db, sb)
  considerEdge(bx, by, db, sb, cx, cy, dc, sc)
  considerEdge(cx, cy, dc, sc, ax, ay, da, sa)

  if (points.length === 0) {
    return { segment: null, degenerate: false, coplanar: false }
  }
  if (points.length === 1) {
    // 平面只擦过顶点/边端点：没有线段。
    return { segment: null, degenerate: false, coplanar: false }
  }

  let first = points[0]
  let second = points[1]
  if (points.length > 2) {
    // 容差内理论上最多 2 个不同点；出现第 3 个说明几何近乎退化，
    // 取相距最远的两点，保证仍是一条确定的线段。
    let bestDistance = -1
    for (let i = 0; i < points.length; i += 1) {
      for (let j = i + 1; j < points.length; j += 1) {
        const dx = points[i][0] - points[j][0]
        const dy = points[i][1] - points[j][1]
        const distance = dx * dx + dy * dy
        if (distance > bestDistance) {
          bestDistance = distance
          first = points[i]
          second = points[j]
        }
      }
    }
  }

  // 按 d 定向：外环 CCW、洞 CW。
  const along = (second[0] - first[0]) * directionX + (second[1] - first[1]) * directionY
  if (along < 0) {
    const swap = first
    first = second
    second = swap
  }

  return {
    segment: { x0: first[0], y0: first[1], x1: second[0], y1: second[1] },
    degenerate: false,
    coplanar: false,
  }
}

/** 二维 shoelace 有符号面积（CCW 为正）。 */
function signedArea(polygon) {
  let twice = 0
  for (let i = 0; i < polygon.length; i += 1) {
    const current = polygon[i]
    const next = polygon[(i + 1) % polygon.length]
    twice += current[0] * next[1] - next[0] * current[1]
  }
  return twice / 2
}

/** 射线法点在多边形内（严格内部；边界不保证）。 */
function pointInPolygon(x, y, polygon) {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const xi = polygon[i][0]
    const yi = polygon[i][1]
    const xj = polygon[j][0]
    const yj = polygon[j][1]
    const crosses = yi > y !== yj > y
    if (crosses && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside
    }
  }
  return inside
}

/**
 * 在多个候选后继线段中选"转角最小"的一段：与入射方向夹角最小者。
 * 只在分叉（非流形）时走到这里；闭合流形的每个端点入度出度都是 1。
 */
function chooseStraightest(candidates, segments, registry, previousNode, node) {
  const previous = registry.points[previousNode]
  const current = registry.points[node]
  const incomingX = current[0] - previous[0]
  const incomingY = current[1] - previous[1]
  let best = candidates[0]
  let bestCos = -Infinity
  for (const candidate of candidates) {
    const target = registry.points[segments[candidate].b]
    const outgoingX = target[0] - current[0]
    const outgoingY = target[1] - current[1]
    const length = Math.hypot(incomingX, incomingY) * Math.hypot(outgoingX, outgoingY)
    const cosine = length === 0 ? -Infinity : (incomingX * outgoingX + incomingY * outgoingY) / length
    if (cosine > bestCos) {
      bestCos = cosine
      best = candidate
    }
  }
  return best
}

/**
 * 对**一个**三角网格在标高 `z` 处做水平剖切并求面积。
 *
 * @param {{positions: ArrayLike<number>, indices: ArrayLike<number>}} mesh
 *   世界坐标（mm，Z-up）三角网格；隐藏对象由调用方先过滤（`sceneMesh()` 已过滤）。
 * @param {number} z 切片标高（mm）。
 * @param {{tolerance?:number}} [options]
 * @returns {{ok:true, area:number, areaM2:number, loops:number[][][], segments:number,
 *   outerLoopCount:number, holeCount:number, warnings?:string[]}
 *   | {ok:false, reason:string, openChainCount?:number, segments?:number}}
 */
export function sliceMeshAtZ(mesh, z, options) {
  if (!isFiniteNumber(z)) {
    return { ok: false, reason: t('archmass.slice-elevation-z-must-be-a-finite-number-mm') }
  }
  const read = readMesh(mesh)
  if (!read.ok) return { ok: false, reason: read.reason }

  const tolerance = readTolerance(options)
  const positions = read.positions
  const indices = read.indices
  const triangleCount = indices.length / 3

  /** @type {string[]} */
  const warnings = []
  let coplanarTriangles = 0
  let degenerateTriangles = 0

  const registry = new PointRegistry(tolerance)
  /** @type {Array<{a:number,b:number}>} */
  const segments = []
  const seenSegments = new Set()
  let duplicateSegments = 0

  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const result = triangleSlice(positions, indices, triangle, z, tolerance)
    if (result.coplanar) {
      coplanarTriangles += 1
      continue
    }
    if (result.degenerate) {
      degenerateTriangles += 1
      continue
    }
    if (result.segment === null) continue
    const segment = result.segment
    const a = registry.add(segment.x0, segment.y0)
    const b = registry.add(segment.x1, segment.y1)
    if (a === b) continue
    const key = a < b ? `${a}:${b}` : `${b}:${a}`
    if (seenSegments.has(key)) {
      duplicateSegments += 1
      continue
    }
    seenSegments.add(key)
    segments.push({ a, b })
  }

  if (coplanarTriangles > 0) {
    warnings.push(t('archmass.the-slice-plane-is-coplanar-with-0-triangles', { 0: coplanarTriangles }))
  }
  if (degenerateTriangles > 0) {
    warnings.push(t('archmass.skipped-0-degenerate-triangles-area-0', { 0: degenerateTriangles }))
  }
  if (duplicateSegments > 0) {
    warnings.push(t('archmass.merged-0-duplicate-slice-segments', { 0: duplicateSegments }))
  }

  if (segments.length === 0) {
    const empty = {
      ok: true,
      area: 0,
      areaM2: 0,
      loops: [],
      segments: 0,
      outerLoopCount: 0,
      holeCount: 0,
    }
    if (warnings.length > 0) empty.warnings = warnings
    return empty
  }

  /** @type {Map<number, number[]>} 点 → 以它为起点的线段索引 */
  const outgoing = new Map()
  for (let index = 0; index < segments.length; index += 1) {
    const from = segments[index].a
    const bucket = outgoing.get(from)
    if (bucket === undefined) outgoing.set(from, [index])
    else bucket.push(index)
  }

  const visited = new Uint8Array(segments.length)
  /** @type {number[][]} */
  const loopPaths = []
  let openChainCount = 0

  for (let start = 0; start < segments.length; start += 1) {
    if (visited[start] === 1) continue
    visited[start] = 1
    const startNode = segments[start].a
    let node = segments[start].b
    const path = [startNode, node]
    let closed = false

    while (true) {
      if (node === startNode) {
        closed = true
        break
      }
      const bucket = outgoing.get(node)
      if (bucket === undefined) break
      /** @type {number[]} */
      const candidates = []
      for (const candidate of bucket) {
        if (visited[candidate] === 0) candidates.push(candidate)
      }
      if (candidates.length === 0) break
      const next =
        candidates.length === 1
          ? candidates[0]
          : chooseStraightest(
              candidates,
              segments,
              registry,
              path[path.length - 2],
              node,
            )
      visited[next] = 1
      node = segments[next].b
      path.push(node)
    }

    if (closed) {
      path.pop() // 去掉与起点重复的末点
      if (path.length >= 3) loopPaths.push(path)
      else warnings.push(t('archmass.dropped-a-degenerate-loop-0-vertices', { 0: path.length }))
    } else {
      openChainCount += 1
    }
  }

  if (openChainCount > 0) {
    return {
      ok: false,
      reason: OPEN_CHAIN_REASON,
      openChainCount,
      segments: segments.length,
    }
  }

  /** @type {number[][][]} */
  const loops = loopPaths.map((path) => path.map((index) => registry.points[index].slice()))
  const signedAreas = loops.map((loop) => signedArea(loop))

  // 嵌套深度：环 A 的代表点落在环 B 内 → B 比 A 深一层。外环深度为偶数。
  const depths = loops.map((loop, loopIndex) => {
    const [x, y] = loop[0]
    let depth = 0
    for (let other = 0; other < loops.length; other += 1) {
      if (other !== loopIndex && pointInPolygon(x, y, loops[other])) depth += 1
    }
    return depth
  })

  let directionConsistent = true
  let invertedWinding = true
  for (let index = 0; index < loops.length; index += 1) {
    const expected = depths[index] % 2 === 0 ? 1 : -1
    const sign = signedAreas[index] > 0 ? 1 : signedAreas[index] < 0 ? -1 : 0
    if (sign !== expected) directionConsistent = false
    if (sign !== -expected) invertedWinding = false
  }

  let area
  if (directionConsistent) {
    // 正常绕序：外环 CCW(+)、洞 CW(-)，直接有符号求和。
    area = signedAreas.reduce((sum, value) => sum + value, 0)
  } else if (invertedWinding) {
    // 整个网格绕序反了：所有环符号取反，绝对值仍是正确面积。
    area = -signedAreas.reduce((sum, value) => sum + value, 0)
  } else {
    // 方向与嵌套矛盾（非流形/绕序混杂）：按嵌套深度兜底，并明确告警。
    area = signedAreas.reduce(
      (sum, value, index) => sum + (depths[index] % 2 === 0 ? Math.abs(value) : -Math.abs(value)),
      0,
    )
    warnings.push(t('archmass.slice-loop-orientation-and-nesting-disagreed'))
  }
  // 上面三条路径都应得到非负面积；只剩浮点尾差可能给出极小负数。
  if (area < 0) area = 0

  const outerLoopCount = depths.reduce((sum, depth) => sum + (depth % 2 === 0 ? 1 : 0), 0)
  const holeCount = loops.length - outerLoopCount
  const result = {
    ok: true,
    area,
    areaM2: area / 1e6,
    loops,
    segments: segments.length,
    outerLoopCount,
    holeCount,
  }
  if (warnings.length > 0) result.warnings = warnings
  return result
}

/**
 * 逐层切片：对层表里每层取 **层底 + height × sampleRatio**（默认 0.5 = 层中）
 * 的标高切片，返回逐层面积明细。
 *
 * - `options.enableLevels === false`，或 `options.building?.enableLevels === false`
 *   → 该建筑跳过，返回 `[]`（M0 只做纯逻辑，不在这里读文档/对象）；
 * - `options.sampleRatio` 夹在 `[0, 1]`：`0` = 层底，`1` = 层顶（正好落在层顶
 *   水平面上时按"跳过共面三角面、由相邻侧面闭合"的口径求面积）；
 * - 层表非法时返回 `[]`（调用方应先用 `normalizeLevelTable` 校验并提示用户）。
 *
 * @param {object} mesh 见 `sliceMeshAtZ`。
 * @param {unknown} levelTable 标高表原始对象（内部会校验）。
 * @param {{sampleRatio?:number, tolerance?:number, enableLevels?:boolean, building?:object}} [options]
 * @returns {Array<{levelId:string, name:string, elevation:number, height:number,
 *   sampleZ:number, area:number, areaM2:number, ok:boolean, loops?:number[][][],
 *   reason?:string, warnings?:string[]}>}
 *   `loops` 是每个切片环的顶点表（`[x, y]`，mm），供 M1 视口叠加直接画楼板线；
 *   切片失败时省略。
 */
export function sliceMeshLevels(mesh, levelTable, options) {
  if (isRecord(options) && options.enableLevels === false) return []
  if (isRecord(options) && isRecord(options.building) && options.building.enableLevels === false) {
    return []
  }
  const normalized = normalizeLevelTable(levelTable)
  if (!normalized.ok) return []

  const rawRatio = isRecord(options) ? options.sampleRatio : undefined
  const sampleRatio = isFiniteNumber(rawRatio)
    ? Math.min(1, Math.max(0, rawRatio))
    : DEFAULT_SAMPLE_RATIO

  return normalized.value.levels.map((level) => {
    const sampleZ = level.elevation + level.height * sampleRatio
    const slice = sliceMeshAtZ(mesh, sampleZ, options)
    const item = {
      levelId: level.id,
      name: level.name,
      elevation: level.elevation,
      height: level.height,
      sampleZ,
      area: slice.ok ? slice.area : 0,
      areaM2: slice.ok ? slice.areaM2 : 0,
      ok: slice.ok,
    }
    if (slice.ok) item.loops = slice.loops
    if (!slice.ok) item.reason = slice.reason
    if (slice.warnings !== undefined) item.warnings = slice.warnings
    return item
  })
}

/**
 * 网格的 Z 范围（mm）。无效 / 空网格 → `null`（不编造 0 高度）。
 *
 * @returns {{minZ:number, maxZ:number}|null}
 */
export function meshSliceRange(mesh) {
  if (!isRecord(mesh)) return null
  const positions = mesh.positions
  if (!isArrayLike(positions) || positions.length === 0 || positions.length % 3 !== 0) {
    return null
  }
  let minZ = Infinity
  let maxZ = -Infinity
  for (let i = 2; i < positions.length; i += 3) {
    const z = Number(positions[i])
    if (!Number.isFinite(z)) return null
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }
  if (!Number.isFinite(minZ) || !Number.isFinite(maxZ)) return null
  return { minZ, maxZ }
}
