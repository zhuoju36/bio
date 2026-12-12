/**
 * 顶点着色云图的数据准备（M3，[ADR-0064](../../../../docs/adr/0064-arch-scheme-sunlight-analysis.md) M3）。
 *
 * 纯函数：不碰 DOM、不 import three、不读时钟。输入是 M0 只读网格快照、每个
 * 采样点的累计日照分钟数（M2 结果）和色阶，输出"克隆出来的顶点位置 + 索引 +
 * 顶点色"三块紧凑数组，交给 `heatmap-provider.js` 建自有 `THREE.Mesh`。
 *
 * ## 为什么"采样点 → 顶点"需要一张映射
 *
 * M2 的 `vertexSamples()` 对**顶点坐标去重**（同一 body 里重复坐标只留一次）
 * 并做均匀跨步降采样。因此"每个网格顶点都恰好有一个采样点"只在
 * `stride === 1` 时成立；一旦降采样（或调用方传的是别的采样方式），就会有
 * 顶点没有直接采样值。两种补法里选**最近采样点**（`nearest`）：
 *
 * - 最近邻保持"这个点的读数就是某次真实计算的读数"，不会把不达标区域
 *   和达标区域平均成一个"看起来还行"的中间色；
 * - 三角形质心距离加权会把三块顶点的值往中间拉，等于**把不达标区域涂淡**，
 *   对"合规判定"场景是方向性错误（宁可显示得更不利，也不能变好看）。
 *
 * 代价是跨顶点颜色不连续（相邻顶点可能差一档颜色）。这是有意的：它是
 * 数据插值的近似，不是物理场，界面靠 colorbar 与"最近采样点填充"说明来
 * 交代口径。
 *
 * ## 距离索引
 *
 * 最近邻查询用一棵临时 k-d 树（只在**真的出现缺值顶点时**才建）：点数上限
 * 是 `vertexSamples` 的采样上限（默认 2 万），顶点上限 20 万，一次分析的
 * 缺值顶点通常是个位数到几百，建树 O(n log² n) + 每次查询 O(log n) 足够；
 * 不用空间哈希是因为 k-d 树在不同坐标尺度（m 与 mm 差 1000 倍）下不需要
 * 调 cell 尺寸，减少一个可调参数就少一类跑偏。
 *
 * ## 上限（"超大场景自动退回 points"）
 *
 * 顶点数 > `SUNLIGHT_MESH_VERTEX_LIMIT`（20 万）时返回 `null`：再大就换成
 * M2 的 `THREE.Points`（点数远小于顶点数），并如实报告
 * `reason: 'vertex-limit'`。20 万顶点 ≈ 40 万三角形，是浏览器单几何
 * `MeshBasicMaterial` 顶点色的舒适上限（20 万 × 3 float 位置 + 3 float 颜色
 * ≈ 4.8 MB，建几何时主线程停顿可感但可接受；再大就该走点云或服务端）。
 */

import { sunlightHeatColor, sunlightHeatRatio } from './color-scale.js'

const F32 = Float32Array
const U32 = Uint32Array

/** mesh 模式顶点数上限；超过退回 points。 */
export const SUNLIGHT_MESH_VERTEX_LIMIT = 200000

/** 最近邻填充的说明文字（面板/手册共用，避免两处措辞不一致）。 */
export const SUNLIGHT_MESH_FILL_NOTE =
  '采样不足的顶点按最近采样点填充（不做三角形质心加权，避免把不达标区域涂淡）'

function toFloat32(values) {
  if (values instanceof F32) return values
  if (!Array.isArray(values) && !ArrayBuffer.isView(values)) return null
  if (typeof values.length !== 'number') return null
  return new F32(values)
}

function toUint32(values) {
  if (values instanceof U32) return values
  if (!Array.isArray(values) && !ArrayBuffer.isView(values)) return null
  if (typeof values.length !== 'number') return null
  return new U32(values)
}

/** 坐标键（与 `sampling.js` 的去重键同口径：float32 的最短往返表示）。 */
function coordKey(x, y, z) {
  return `${x},${y},${z}`
}

/**
 * 快照网格的顶点总数（只看"有 positions"的网格；与
 * `buildMeshVertexColors` 的收集口径一致）。
 *
 * 用来在不建几何的前提下判断"要不要退回点云"——`sceneMesh()` 的快照是
 * 只读的，数一遍不产生任何 three 资源。
 *
 * @param {readonly object[]} meshes
 * @returns {number}
 */
export function countMeshVertices(meshes) {
  if (!Array.isArray(meshes)) return 0
  let total = 0
  for (const mesh of meshes) {
    const positions = mesh?.positions
    if (positions === null || positions === undefined) continue
    if (typeof positions.length !== 'number' || positions.length < 3) continue
    total += Math.floor(positions.length / 3)
  }
  return total
}

/**
 * 临时 k-d 树最近邻查询（只在缺值顶点出现时构造）。
 *
 * @param {Float32Array} positions 采样点坐标（扁平 xyz）
 * @param {Float64Array} values 采样点分钟数（已过滤为有限值）
 * @param {number} count 采样点数
 * @returns {((x:number,y:number,z:number) => {minutes:number, distance:number}|null)}
 */
function createNearestSampler(positions, values, count) {
  const order = new Int32Array(count)
  for (let index = 0; index < count; index += 1) order[index] = index
  const left = new Int32Array(count)
  const right = new Int32Array(count)
  const axis = new Int8Array(count)

  function build(lo, hi, depth) {
    if (lo >= hi) return -1
    const currentAxis = depth % 3
    const slice = order.subarray(lo, hi)
    slice.sort(
      (a, b) =>
        positions[a * 3 + currentAxis] - positions[b * 3 + currentAxis] || a - b,
    )
    const mid = (lo + hi) >> 1
    const node = order[mid]
    axis[node] = currentAxis
    left[node] = build(lo, mid, depth + 1)
    right[node] = build(mid + 1, hi, depth + 1)
    return node
  }

  const root = build(0, count, 0)

  return (x, y, z) => {
    let bestSquared = Infinity
    let bestIndex = -1
    // 递归深度 O(log n)，n ≤ 2e4；用显式栈避免深递归在极端数据下爆栈。
    const stack = [root]
    while (stack.length > 0) {
      const node = stack.pop()
      if (node < 0) continue
      const base = node * 3
      const dx = positions[base] - x
      const dy = positions[base + 1] - y
      const dz = positions[base + 2] - z
      const squared = dx * dx + dy * dy + dz * dz
      if (squared < bestSquared) {
        bestSquared = squared
        bestIndex = node
      }
      const currentAxis = axis[node]
      const delta = currentAxis === 0 ? dx : currentAxis === 1 ? dy : dz
      if (delta <= 0) {
        stack.push(left[node])
        // 只有"另一侧可能更近"才需要进右子树。
        if (delta * delta < bestSquared) stack.push(right[node])
      } else {
        stack.push(right[node])
        if (delta * delta < bestSquared) stack.push(left[node])
      }
    }
    if (bestIndex < 0) return null
    return { minutes: values[bestIndex], distance: Math.sqrt(bestSquared) }
  }
}

/**
 * 网格快照 + 逐采样点分钟数 → 顶点着色几何数据。
 *
 * @param {{
 *   meshes: readonly {bodyId?:string, positions:Float32Array|number[], indices?:Uint32Array|number[]}[],
 *   positions: Float32Array|number[],       // 采样点坐标（M2 vertexSamples().positions）
 *   minutes: Float32Array|number[],         // 采样点分钟数
 *   windowMinutes: number,
 *   maxVertices?: number,
 * }} input
 * @returns {{
 *   positions: Float32Array, indices: Uint32Array, colors: Float32Array,
 *   vertexCount:number, triangleCount:number, meshCount:number,
 *   exactVertexCount:number, filledVertexCount:number,
 *   ratioMin:number, ratioMax:number, skippedMeshCount:number,
 * } | null} 顶点超限/无可用网格/无有效采样值时返回 null
 */
export function buildMeshVertexColors(input) {
  if (input === null || typeof input !== 'object') {
    throw new TypeError('buildMeshVertexColors 需要一个对象参数。')
  }
  const maxVertices =
    Number.isInteger(input.maxVertices) && input.maxVertices > 0
      ? input.maxVertices
      : SUNLIGHT_MESH_VERTEX_LIMIT
  const windowMinutes = input.windowMinutes
  if (typeof windowMinutes !== 'number' || !Number.isFinite(windowMinutes) || windowMinutes <= 0) {
    return null
  }
  const meshes = input.meshes
  if (!Array.isArray(meshes) || meshes.length === 0) return null
  const samplePositions = toFloat32(input.positions)
  const sampleMinutes = toFloat32(input.minutes)
  if (
    samplePositions === null ||
    sampleMinutes === null ||
    samplePositions.length !== sampleMinutes.length * 3
  ) {
    return null
  }

  /* 1) 采样点表：坐标 → 分钟数（只收有限值）。 */
  const sampleCount = sampleMinutes.length
  const exact = new Map()
  const validPositions = new F32(sampleCount * 3)
  const validMinutes = new Float64Array(sampleCount)
  let validCount = 0
  for (let index = 0; index < sampleCount; index += 1) {
    const minutes = sampleMinutes[index]
    if (!Number.isFinite(minutes)) continue
    const base = index * 3
    const x = samplePositions[base]
    const y = samplePositions[base + 1]
    const z = samplePositions[base + 2]
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
    exact.set(coordKey(x, y, z), minutes)
    const out = validCount * 3
    validPositions[out] = x
    validPositions[out + 1] = y
    validPositions[out + 2] = z
    validMinutes[validCount] = minutes
    validCount += 1
  }
  if (validCount === 0) return null

  /* 2) 先数顶点：超限直接放弃（不半建几何）。 */
  const collected = []
  let vertexCount = 0
  let skippedMeshCount = 0
  for (const mesh of meshes) {
    const meshPositions = toFloat32(mesh?.positions)
    if (meshPositions === null || meshPositions.length < 3) {
      skippedMeshCount += 1
      continue
    }
    const count = Math.floor(meshPositions.length / 3)
    if (vertexCount + count > maxVertices) return null
    // 非有限坐标的顶点无法着色：整条 mesh 模式放弃（退回 points），
    // 不给它编一个兜底色——那会让"没有数据"看起来像"数据"。
    for (let offset = 0; offset < count * 3; offset += 1) {
      if (!Number.isFinite(meshPositions[offset])) return null
    }
    vertexCount += count
    collected.push({ mesh, meshPositions, count })
  }
  if (vertexCount === 0) return null

  /* 3) 索引：有就复制，没有就按顺序三角化。 */
  const positions = new F32(vertexCount * 3)
  const colors = new F32(vertexCount * 3)
  const indexParts = []
  let triangleCount = 0
  let vertexBase = 0
  let sourceBase = 0
  let nearby = null
  let exactVertexCount = 0
  let filledVertexCount = 0
  let ratioMin = Infinity
  let ratioMax = -Infinity

  for (const entry of collected) {
    positions.set(entry.meshPositions.subarray(0, entry.count * 3), sourceBase)
    const meshIndices = toUint32(entry.mesh?.indices)
    if (meshIndices !== null && meshIndices.length >= 3) {
      const usable = meshIndices.length - (meshIndices.length % 3)
      // 索引越界的三角形**丢掉**而不是把越界顶点夹到 0：夹紧会画出
      // 一堆挤在同一个顶点上的假三角形，比少画几个面更难排查。
      const kept = []
      for (let index = 0; index < usable; index += 3) {
        const a = meshIndices[index]
        const b = meshIndices[index + 1]
        const c = meshIndices[index + 2]
        if (a >= entry.count || b >= entry.count || c >= entry.count) continue
        kept.push(vertexBase + a, vertexBase + b, vertexBase + c)
      }
      if (kept.length > 0) {
        indexParts.push(U32.from(kept))
        triangleCount += kept.length / 3
      }
    } else {
      const usable = entry.count - (entry.count % 3)
      const part = new U32(usable)
      for (let index = 0; index < usable; index += 1) part[index] = vertexBase + index
      indexParts.push(part)
      triangleCount += usable / 3
    }

    for (let local = 0; local < entry.count; local += 1) {
      const from = local * 3
      const to = (vertexBase + local) * 3
      const x = entry.meshPositions[from]
      const y = entry.meshPositions[from + 1]
      const z = entry.meshPositions[from + 2]
      let minutes = exact.get(coordKey(x, y, z))
      if (minutes === undefined) {
        // 缺值 → 最近采样点（只在第一次缺值时建 k-d 树）。
        if (nearby === null) {
          nearby = createNearestSampler(validPositions, validMinutes, validCount)
        }
        const found = Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)
          ? nearby(x, y, z)
          : null
        if (found === null) {
          // 正常路径不会到这里（采样点表非空且顶点坐标已校验为有限）；
          // 真到了说明采样点表与网格完全对不上，整体放弃而不是画一团黑。
          return null
        }
        minutes = found.minutes
        filledVertexCount += 1
      } else {
        exactVertexCount += 1
      }
      const ratio = sunlightHeatRatio(minutes, windowMinutes)
      if (ratio === null) continue
      const color = sunlightHeatColor(minutes, windowMinutes)
      if (color === null) continue
      colors[to] = color[0]
      colors[to + 1] = color[1]
      colors[to + 2] = color[2]
      if (ratio < ratioMin) ratioMin = ratio
      if (ratio > ratioMax) ratioMax = ratio
    }
    vertexBase += entry.count
    sourceBase += entry.count * 3
  }

  /* 4) 合并索引。 */
  const indices = new U32(triangleCount * 3)
  let offset = 0
  for (const part of indexParts) {
    indices.set(part, offset)
    offset += part.length
  }

  return {
    positions,
    indices,
    colors,
    vertexCount,
    triangleCount,
    meshCount: collected.length,
    exactVertexCount,
    filledVertexCount,
    ratioMin: Number.isFinite(ratioMin) ? ratioMin : 0,
    ratioMax: Number.isFinite(ratioMax) ? ratioMax : 0,
    skippedMeshCount,
  }
}
