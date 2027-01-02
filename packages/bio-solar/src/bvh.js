/**
 * 三角形 BVH 与射线求交（M2，[ADR-0064](../../../../docs/adr/0064-arch-scheme-sunlight-analysis.md) §4）。
 *
 * ## 为什么自己写、不引第三方
 *
 * ADR-0064 §4 的阶段 1 要求"纯前端 WebWorker + 三角网格 BVH"，且 §后果 要求
 * 引入第三方（如 `three-mesh-bvh`）前先核验许可证。M2 的规模（10k 采样点 ×
 * 几十个时刻）用**静态中位分裂 BVH** 已经足够，自己写能顺带把"与暴力遍历
 * 结果一致"变成可执行测试（见 `client/test/bvh.test.js`），不必把一个渲染库
 * 拉进分析链路。
 *
 * ## 输入：只读三角网格快照（M0 契约）
 *
 * 直接吃 `SceneMeshSnapshot.meshes`（`{bodyId, positions, indices}`），
 * 世界坐标、与快照 `lengthUnit` 同单位，**不做任何单位换算**（ADR-0064 §3）。
 * 也可以接受裸数组（`snapshot.meshes`），便于 worker 消息与测试复用。
 *
 * 集合口径：
 *  - 索引越界 → 抛 `TypeError`（快照坏了不能静默少算三角形）；
 *  - 顶点坐标非有限 → 跳过该三角形并计入 `skippedTriangles`（NaN 不能把
 *    AABB 污染成整棵树都"可能命中"）；
 *  - 退化三角形（面积 0）**保留**：它们不会命中（Möller–Trumbore 的
 *    `det≈0` 分支），但保留在树里才能让"BVH 与暴力遍历一致"覆盖到退化输入。
 *
 * ## 建树：中位分裂（median split）
 *
 * 对每个节点：取该范围三角形**质心**包围盒最长轴，按质心排序后对半分。
 * 叶子容量默认 8。复杂度 `O(n log² n)`（每层排序），对 10⁴–10⁵ 三角形足够；
 * 相比 SAH，中位分裂实现短、平衡性好、可验证（不引启发式的近似）。
 *
 * 节点存 SoA 定长数组（`bounds` 6 数/节点、`left`/`right`/`start`/`count`），
 * 三角形顶点也用一份扁平 `Float64Array`（9 数/三角形）。**全部用 double**：
 * 快照是 float32，但射线求交的 `t` 与包围盒比较在 double 下做，避免
 * `t` 在 float32 上被"同一个距离算出两个值"。
 *
 * ## 射线口径（M2 的验收基准）
 *
 * - 方向向量**必须是单位向量**（太阳方向由 `sun-path.directionFromAltAz`
 *   给出，本身是单位向量）。距离因此就是世界距离；本模块不替你归一化
 *   （每次求交都归一化会白白多算 `sqrt`，也掩盖调用方口径错误）；
 * - Möller–Trumbore（[Möller & Trumbore 1997]）**不做背面剔除**：遮挡体
 *   方向无所谓，双面都算遮挡；
 * - 平行判定 `|det| < 1e-12`（退化为"射线与三角形平面平行"）；
 * - 只接受 `t > minT` 且 `t <= maxDistance` 的命中；`minT` 默认 0；
 * - **自遮挡**由调用方用 epsilon 偏移射线起点解决（见 `accumulate.js`：
 *   起点沿射线方向偏移 `epsilon = 1e-6` 世界单位）。本模块只保证 `t>0`；
 * - 空树（0 三角形）任何射线都返回 `Infinity`，不抛错——"场景没有遮挡体"
 *   是合法输入，不是错误；
 * - `maxDistance` 默认 `Infinity`（太阳在无穷远，只需要"这条射线上有没有
 *   东西"）。
 *
 * ## 与暴力遍历的关系
 *
 * `bruteForceFirstHit()` 是同一份三角形数据上的**参考实现**：它遍历全部
 * 三角形、用同一个 Möller–Trumbore，只是不建树。测试在随机三角形集合上
 * 比 `|t_bvh − t_brute| ≤ 1e-9`，把"树没漏、剪枝没剪错"钉死；生产链路
 * 只走 BVH。
 */

const F64 = Float64Array
const U32 = Uint32Array
const I32 = Int32Array

/** 叶子容量默认值：8 个三角形/叶（L1 缓存友好，树也够浅）。 */
export const BVH_DEFAULT_LEAF_SIZE = 8

/** 叶子容量上限：超过说明调用方把树退化成线性表了，直接报错。 */
export const BVH_MAX_LEAF_SIZE = 64

/** 平行判定阈值（Möller–Trumbore 的性能行列式）。 */
const PARALLEL_EPSILON = 1e-12

/** 质感方向为零向量时视为"射线不动"，直接不命中。 */
const TINY = 1e-300

function assertFiniteNumber(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${name} 必须是有限数（收到 ${String(value)}）。`)
  }
  return value
}

/** `maxDistance` 允许 `Infinity`（太阳在无穷远），其余非法值一律抛错。 */
function assertMaxDistance(value) {
  if (typeof value !== 'number' || Number.isNaN(value) || value < 0) {
    throw new TypeError(`maxDistance 必须是 ≥ 0 的数（收到 ${String(value)}）。`)
  }
  return value
}

/** 把 `ArrayLike<number>`（含普通数组、Float32Array…）复制成 double 扁平数组。 */
function toFlatFloat64(values, name) {
  if (values === null || values === undefined) return new F64(0)
  if (typeof values.length !== 'number') {
    throw new TypeError(`${name} 必须是可索引的数值序列（Float32Array/数组）。`)
  }
  const out = new F64(values.length)
  for (let index = 0; index < values.length; index += 1) out[index] = values[index]
  return out
}

/**
 * 把快照/裸网格数组摊平成"三角形集合"。
 *
 * @param {readonly object[] | {meshes?: readonly object[]} | null | undefined} input
 * @returns {{
 *   triangles: Float64Array,
 *   triangleBody: Uint32Array,
 *   bodyIds: string[],
 *   triangleCount: number,
 *   skippedTriangles: number,
 * }}
 */
export function collectTriangles(input) {
  const meshes = Array.isArray(input)
    ? input
    : input !== null && typeof input === 'object' && Array.isArray(input.meshes)
      ? input.meshes
      : null
  if (meshes === null) {
    throw new TypeError(
      'BVH 需要 mesh 数组或 { meshes } 快照（SceneMeshSnapshot.meshes）。',
    )
  }

  /** 先数一遍，避免反复扩容（大网格下 push 到普通数组也可以，但定长更稳）。 */
  let availableTriangles = 0
  const bodyIds = []
  for (const mesh of meshes) {
    const bodyId = mesh?.bodyId
    bodyIds.push(bodyId === undefined || bodyId === null ? '' : String(bodyId))
    const positions = mesh?.positions
    const indices = mesh?.indices
    if (positions === undefined || positions === null) {
      if (indices !== undefined && indices !== null && indices.length > 0) {
        throw new TypeError(`mesh(${bodyIds[bodyIds.length - 1]}) 有索引但没有 positions。`)
      }
      continue
    }
    if (indices === undefined || indices === null) continue
    if (indices.length % 3 !== 0) {
      throw new TypeError(
        `mesh(${bodyIds[bodyIds.length - 1]}) 的 indices 长度必须是 3 的倍数（收到 ${indices.length}）。`,
      )
    }
    availableTriangles += indices.length / 3
  }

  const triangles = new F64(availableTriangles * 9)
  const triangleBody = new U32(availableTriangles)
  let triangleCount = 0
  let skippedTriangles = 0

  for (let meshIndex = 0; meshIndex < meshes.length; meshIndex += 1) {
    const mesh = meshes[meshIndex]
    const positions = mesh?.positions
    const indices = mesh?.indices
    if (positions === undefined || positions === null || indices === undefined || indices === null) {
      continue
    }
    const vertexCount = Math.floor(positions.length / 3)
    for (let offset = 0; offset + 2 < indices.length; offset += 3) {
      const ia = indices[offset]
      const ib = indices[offset + 1]
      const ic = indices[offset + 2]
      if (
        !Number.isInteger(ia) ||
        !Number.isInteger(ib) ||
        !Number.isInteger(ic) ||
        ia < 0 ||
        ib < 0 ||
        ic < 0 ||
        ia >= vertexCount ||
        ib >= vertexCount ||
        ic >= vertexCount
      ) {
        throw new RangeError(
          `mesh(${bodyIds[meshIndex]}) 的三角形索引越界：` +
            `[${ia}, ${ib}, ${ic}] 而顶点数只有 ${vertexCount}。`,
        )
      }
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
        !Number.isFinite(ax) ||
        !Number.isFinite(ay) ||
        !Number.isFinite(az) ||
        !Number.isFinite(bx) ||
        !Number.isFinite(by) ||
        !Number.isFinite(bz) ||
        !Number.isFinite(cx) ||
        !Number.isFinite(cy) ||
        !Number.isFinite(cz)
      ) {
        skippedTriangles += 1
        continue
      }
      const base = triangleCount * 9
      triangles[base] = ax
      triangles[base + 1] = ay
      triangles[base + 2] = az
      triangles[base + 3] = bx
      triangles[base + 4] = by
      triangles[base + 5] = bz
      triangles[base + 6] = cx
      triangles[base + 7] = cy
      triangles[base + 8] = cz
      triangleBody[triangleCount] = meshIndex
      triangleCount += 1
    }
  }

  return {
    triangles:
      triangleCount === availableTriangles
        ? triangles
        : triangles.subarray(0, triangleCount * 9),
    triangleBody:
      triangleCount === availableTriangles
        ? triangleBody
        : triangleBody.subarray(0, triangleCount),
    bodyIds,
    triangleCount,
    skippedTriangles,
  }
}

/**
 * 一个节点的进入距离（AABB slab 法）。
 *
 * `maxT` 是当前最近命中距离：节点 slab 的进入距离已经超过它就没必要进。
 * 方向分量为 0（严格说是 `|d| < TINY`）时退化成"起点在不在 slab 内"，
 * 不能走 `1/0 = Infinity` 的乘法路径（0 × Infinity = NaN）。
 */
function nodeEntryDistance(bounds, node, ox, oy, oz, dx, dy, dz, maxT) {
  const base = node * 6
  let tmin = 0
  let tmax = maxT

  if (dx > TINY || dx < -TINY) {
    const inverse = 1 / dx
    let t1 = (bounds[base] - ox) * inverse
    let t2 = (bounds[base + 3] - ox) * inverse
    if (t1 > t2) {
      const swap = t1
      t1 = t2
      t2 = swap
    }
    if (t1 > tmin) tmin = t1
    if (t2 < tmax) tmax = t2
    if (tmin > tmax) return Infinity
  } else if (ox < bounds[base] || ox > bounds[base + 3]) {
    return Infinity
  }

  if (dy > TINY || dy < -TINY) {
    const inverse = 1 / dy
    let t1 = (bounds[base + 1] - oy) * inverse
    let t2 = (bounds[base + 4] - oy) * inverse
    if (t1 > t2) {
      const swap = t1
      t1 = t2
      t2 = swap
    }
    if (t1 > tmin) tmin = t1
    if (t2 < tmax) tmax = t2
    if (tmin > tmax) return Infinity
  } else if (oy < bounds[base + 1] || oy > bounds[base + 4]) {
    return Infinity
  }

  if (dz > TINY || dz < -TINY) {
    const inverse = 1 / dz
    let t1 = (bounds[base + 2] - oz) * inverse
    let t2 = (bounds[base + 5] - oz) * inverse
    if (t1 > t2) {
      const swap = t1
      t1 = t2
      t2 = swap
    }
    if (t1 > tmin) tmin = t1
    if (t2 < tmax) tmax = t2
    if (tmin > tmax) return Infinity
  } else if (oz < bounds[base + 2] || oz > bounds[base + 5]) {
    return Infinity
  }

  return tmin
}

/**
 * 射线 × 三角形（Möller–Trumbore，双面）。
 *
 * @returns {number} `t`（沿单位方向的世界距离），不命中返回 `Infinity`。
 */
export function intersectTriangle(
  ox,
  oy,
  oz,
  dx,
  dy,
  dz,
  ax,
  ay,
  az,
  bx,
  by,
  bz,
  cx,
  cy,
  cz,
  maxT,
) {
  const edge1x = bx - ax
  const edge1y = by - ay
  const edge1z = bz - az
  const edge2x = cx - ax
  const edge2y = cy - ay
  const edge2z = cz - az
  const px = dy * edge2z - dz * edge2y
  const py = dz * edge2x - dx * edge2z
  const pz = dx * edge2y - dy * edge2x
  const determinant = edge1x * px + edge1y * py + edge1z * pz
  if (determinant > -PARALLEL_EPSILON && determinant < PARALLEL_EPSILON) return Infinity
  const inverseDeterminant = 1 / determinant
  const sx = ox - ax
  const sy = oy - ay
  const sz = oz - az
  const u = (sx * px + sy * py + sz * pz) * inverseDeterminant
  if (u < 0 || u > 1) return Infinity
  const qx = sy * edge1z - sz * edge1y
  const qy = sz * edge1x - sx * edge1z
  const qz = sx * edge1y - sy * edge1x
  const v = (dx * qx + dy * qy + dz * qz) * inverseDeterminant
  if (v < 0 || u + v > 1) return Infinity
  const t = (edge2x * qx + edge2y * qy + edge2z * qz) * inverseDeterminant
  return t > 0 && t <= maxT ? t : Infinity
}

/**
 * 建静态中位分裂 BVH。
 *
 * @param {readonly object[] | {meshes?: readonly object[]}} input
 * @param {{leafSize?: number}} [options]
 */
export function buildTriangleBvh(input, options = {}) {
  const leafSizeRaw = options.leafSize === undefined ? BVH_DEFAULT_LEAF_SIZE : options.leafSize
  if (!Number.isInteger(leafSizeRaw) || leafSizeRaw < 1 || leafSizeRaw > BVH_MAX_LEAF_SIZE) {
    throw new RangeError(
      `leafSize 必须是 1…${BVH_MAX_LEAF_SIZE} 的整数（收到 ${String(options.leafSize)}）。`,
    )
  }
  const leafSize = leafSizeRaw
  const startedAt = nowMs()

  const set = collectTriangles(input)
  const triangleCount = set.triangleCount
  const triangles = set.triangles
  const triangleBody = set.triangleBody

  const triBounds = new F64(triangleCount * 6)
  const centroids = new F64(triangleCount * 3)
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const base = triangle * 9
    const ax = triangles[base]
    const ay = triangles[base + 1]
    const az = triangles[base + 2]
    const bx = triangles[base + 3]
    const by = triangles[base + 4]
    const bz = triangles[base + 5]
    const cx = triangles[base + 6]
    const cy = triangles[base + 7]
    const cz = triangles[base + 8]
    const out = triangle * 6
    triBounds[out] = Math.min(ax, bx, cx)
    triBounds[out + 1] = Math.min(ay, by, cy)
    triBounds[out + 2] = Math.min(az, bz, cz)
    triBounds[out + 3] = Math.max(ax, bx, cx)
    triBounds[out + 4] = Math.max(ay, by, cy)
    triBounds[out + 5] = Math.max(az, bz, cz)
    const centroid = triangle * 3
    centroids[centroid] = (ax + bx + cx) / 3
    centroids[centroid + 1] = (ay + by + cy) / 3
    centroids[centroid + 2] = (az + bz + cz) / 3
  }

  const order = new U32(triangleCount)
  for (let triangle = 0; triangle < triangleCount; triangle += 1) order[triangle] = triangle

  /** 节点 SoA：先 push 到普通数组，最后一次性转定长数组（树只建一次）。 */
  const nodeBounds = []
  const nodeLeft = []
  const nodeRight = []
  const nodeStart = []
  const nodeCount = []
  let leafCount = 0

  function createNode() {
    const node = nodeLeft.length
    nodeLeft.push(-1)
    nodeRight.push(-1)
    nodeStart.push(0)
    nodeCount.push(0)
    for (let index = 0; index < 6; index += 1) nodeBounds.push(0)
    return node
  }

  function writeNodeBounds(node, start, end) {
    const out = node * 6
    let minX = Infinity
    let minY = Infinity
    let minZ = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    let maxZ = -Infinity
    for (let index = start; index < end; index += 1) {
      const boundsBase = order[index] * 6
      if (triBounds[boundsBase] < minX) minX = triBounds[boundsBase]
      if (triBounds[boundsBase + 1] < minY) minY = triBounds[boundsBase + 1]
      if (triBounds[boundsBase + 2] < minZ) minZ = triBounds[boundsBase + 2]
      if (triBounds[boundsBase + 3] > maxX) maxX = triBounds[boundsBase + 3]
      if (triBounds[boundsBase + 4] > maxY) maxY = triBounds[boundsBase + 4]
      if (triBounds[boundsBase + 5] > maxZ) maxZ = triBounds[boundsBase + 5]
    }
    nodeBounds[out] = minX
    nodeBounds[out + 1] = minY
    nodeBounds[out + 2] = minZ
    nodeBounds[out + 3] = maxX
    nodeBounds[out + 4] = maxY
    nodeBounds[out + 5] = maxZ
  }

  let maxDepth = 0

  /**
   * 递归建树。
   *
   * 返回 `{ node, depth }`；`depth` 用于给遍历栈定容量。递归深度 =
   * `log2(n / leafSize)`（中位分裂保证左右子范围几乎相等），10⁶ 三角形也
   * 只有 ~17 层，不会爆栈。
   */
  function buildRange(start, end, depth) {
    const node = createNode()
    if (depth > maxDepth) maxDepth = depth
    const count = end - start
    writeNodeBounds(node, start, end)
    if (count <= leafSize) {
      nodeStart[node] = start
      nodeCount[node] = count
      leafCount += 1
      return node
    }

    // 质心包围盒最长轴：中位分裂的经典轴选择。
    let minX = Infinity
    let minY = Infinity
    let minZ = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    let maxZ = -Infinity
    for (let index = start; index < end; index += 1) {
      const centroid = order[index] * 3
      const x = centroids[centroid]
      const y = centroids[centroid + 1]
      const z = centroids[centroid + 2]
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (z < minZ) minZ = z
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
      if (z > maxZ) maxZ = z
    }
    const extentX = maxX - minX
    const extentY = maxY - minY
    const extentZ = maxZ - minZ
    const axis = extentX >= extentY && extentX >= extentZ ? 0 : extentY >= extentZ ? 1 : 2
    // 子视图上的 sort 原地排底层缓冲区（`order` 的 [start, end) 段）。
    const axisOffset = axis
    order
      .subarray(start, end)
      .sort((left, right) => centroids[left * 3 + axisOffset] - centroids[right * 3 + axisOffset])
    const middle = (start + end) >> 1
    const leftNode = buildRange(start, middle, depth + 1)
    const rightNode = buildRange(middle, end, depth + 1)
    nodeLeft[node] = leftNode
    nodeRight[node] = rightNode
    return node
  }

  if (triangleCount > 0) buildRange(0, triangleCount, 0)

  const nodeCountTotal = nodeLeft.length
  const bvh = {
    /** 三角形集合（`bruteForceFirstHit` 与诊断用；只读约定）。 */
    triangles: set,
    /** 三角形顶点扁平数组（9 数/三角形，世界坐标、快照单位）。 */
    trianglePositions: triangles,
    /** 三角形 → bodyId 下标。 */
    triangleBody,
    bounds: new F64(nodeBounds),
    left: new I32(nodeLeft),
    right: new I32(nodeRight),
    start: new U32(nodeStart),
    count: new U32(nodeCount),
    triangleOrder: order,
    leafSize,
    root: triangleCount > 0 ? 0 : -1,
    maxDepth,
    /** 每个 body 的 id（顺序 = meshes 顺序）。 */
    bodyIds: set.bodyIds,
    skippedTriangles: set.skippedTriangles,
    buildMs: 0,
    /** 遍历栈容量：DFS 同时最多压 `maxDepth + 1` 个节点，留一倍冗余。 */
    stackCapacity: maxDepth * 2 + 8,
    firstHitDistance(origin, direction, maxDistance) {
      return firstHitDistance(bvh, origin, direction, maxDistance)
    },
    firstHit(origin, direction, maxDistance) {
      return firstHit(bvh, origin, direction, maxDistance)
    },
    stats() {
      return {
        triangleCount,
        nodeCount: nodeCountTotal,
        leafCount,
        depth: maxDepth,
        leafSize,
        bodyCount: set.bodyIds.length,
        skippedTriangles: set.skippedTriangles,
        buildMs: bvh.buildMs,
      }
    },
  }
  bvh.buildMs = nowMs() - startedAt
  return bvh
}

/**
 * 直接对三角形集合做暴力求交（参考实现；不建树）。
 *
 * 与 BVH 共用同一个 Möller–Trumbore，所以"两者结果一致"只可能被树/剪枝
 * 写错打破——这正是 `bvh.test.js` 要证明的。
 *
 * @param {ReturnType<typeof collectTriangles>} set
 * @param {number[] | Float32Array | Float64Array} origin
 * @param {number[] | Float32Array | Float64Array} direction
 * @param {number} [maxDistance]
 * @param {{minT?: number, out?: Float64Array|number[]}} [options] `out[0]=t`、`out[1]=三角形下标`
 * @returns {number} 最近命中距离；不命中 `Infinity`
 */
export function bruteForceFirstHit(set, origin, direction, maxDistance = Infinity, options = {}) {
  const ox = assertFiniteNumber(origin?.[0], 'origin[0]')
  const oy = assertFiniteNumber(origin?.[1], 'origin[1]')
  const oz = assertFiniteNumber(origin?.[2], 'origin[2]')
  const dx = assertFiniteNumber(direction?.[0], 'direction[0]')
  const dy = assertFiniteNumber(direction?.[1], 'direction[1]')
  const dz = assertFiniteNumber(direction?.[2], 'direction[2]')
  const maxT = maxDistance === undefined ? Infinity : assertMaxDistance(maxDistance)
  const minT = options.minT === undefined ? 0 : assertFiniteNumber(options.minT, 'minT')
  const out = options.out ?? null
  const triangles = set.triangles
  const count = set.triangleCount
  let closest = maxT
  let closestTriangle = -1
  for (let triangle = 0; triangle < count; triangle += 1) {
    const base = triangle * 9
    const t = intersectTriangle(
      ox,
      oy,
      oz,
      dx,
      dy,
      dz,
      triangles[base],
      triangles[base + 1],
      triangles[base + 2],
      triangles[base + 3],
      triangles[base + 4],
      triangles[base + 5],
      triangles[base + 6],
      triangles[base + 7],
      triangles[base + 8],
      closest,
    )
    if (t > minT && t <= closest) {
      closest = t
      closestTriangle = triangle
    }
  }
  if (out !== null) {
    out[0] = closestTriangle === -1 ? Infinity : closest
    out[1] = closestTriangle
  }
  return closestTriangle === -1 ? Infinity : closest
}

/**
 * 射线求交的**热路径**（数字参数版，不分配对象）。
 *
 * @param {ReturnType<typeof buildTriangleBvh>} bvh
 * @param {number} ox @param {number} oy @param {number} oz 起点（世界坐标）
 * @param {number} dx @param {number} dy @param {number} dz 单位方向
 * @param {number} [maxDistance]
 * @param {number} [minT]
 * @param {Float64Array|number[]} [out] `out[0]=t`、`out[1]=三角形下标`
 * @returns {number} 最近命中距离；不命中 `Infinity`
 */
export function intersectRay(bvh, ox, oy, oz, dx, dy, dz, maxDistance = Infinity, minT = 0, out = null) {
  if (bvh === null || typeof bvh !== 'object') {
    throw new TypeError('intersectRay 需要 buildTriangleBvh() 的返回值。')
  }
  const triangleCount = bvh.triangles.triangleCount
  if (triangleCount === 0) {
    if (out !== null) {
      out[0] = Infinity
      out[1] = -1
    }
    return Infinity
  }
  const bounds = bvh.bounds
  const left = bvh.left
  const right = bvh.right
  const leafStart = bvh.start
  const leafCount = bvh.count
  const order = bvh.triangleOrder
  const triangles = bvh.trianglePositions
  const stack = bvh.stackCapacity >= 8 ? new I32(bvh.stackCapacity) : new I32(8)
  let stackPointer = 0
  let closest = maxDistance
  let closestTriangle = -1
  stack[stackPointer] = bvh.root
  stackPointer += 1

  while (stackPointer > 0) {
    stackPointer -= 1
    const node = stack[stackPointer]
    if (node < 0) continue
    const entry = nodeEntryDistance(bounds, node, ox, oy, oz, dx, dy, dz, closest)
    if (entry === Infinity || entry > closest) continue
    if (left[node] === -1) {
      const start = leafStart[node]
      const end = start + leafCount[node]
      for (let index = start; index < end; index += 1) {
        const triangleIndex = order[index]
        const base = triangleIndex * 9
        const t = intersectTriangle(
          ox,
          oy,
          oz,
          dx,
          dy,
          dz,
          triangles[base],
          triangles[base + 1],
          triangles[base + 2],
          triangles[base + 3],
          triangles[base + 4],
          triangles[base + 5],
          triangles[base + 6],
          triangles[base + 7],
          triangles[base + 8],
          closest,
        )
        if (t > minT && t <= closest) {
          closest = t
          closestTriangle = triangleIndex
        }
      }
    } else {
      // 两个子节点都压栈；进入距离排序与否不影响正确性（只影响命中顺序），
      // 最近命中由 `closest` 剪枝保证。
      stack[stackPointer] = left[node]
      stackPointer += 1
      stack[stackPointer] = right[node]
      stackPointer += 1
    }
  }

  if (out !== null) {
    out[0] = closestTriangle === -1 ? Infinity : closest
    out[1] = closestTriangle
  }
  return closestTriangle === -1 ? Infinity : closest
}

/**
 * 射线与场景的最近命中距离。
 *
 * @param {ReturnType<typeof buildTriangleBvh>} bvh
 * @param {number[] | Float32Array | Float64Array} origin 世界坐标
 * @param {number[] | Float32Array | Float64Array} direction 单位方向
 * @param {number} [maxDistance]
 * @param {{minT?: number, out?: Float64Array|number[]}} [options]
 * @returns {number} 距离；不命中 `Infinity`
 */
export function firstHitDistance(bvh, origin, direction, maxDistance = Infinity, options = {}) {
  const ox = assertFiniteNumber(origin?.[0], 'origin[0]')
  const oy = assertFiniteNumber(origin?.[1], 'origin[1]')
  const oz = assertFiniteNumber(origin?.[2], 'origin[2]')
  const dx = assertFiniteNumber(direction?.[0], 'direction[0]')
  const dy = assertFiniteNumber(direction?.[1], 'direction[1]')
  const dz = assertFiniteNumber(direction?.[2], 'direction[2]')
  const maxT = maxDistance === undefined ? Infinity : assertMaxDistance(maxDistance)
  const minT = options.minT === undefined ? 0 : assertFiniteNumber(options.minT, 'minT')
  return intersectRay(bvh, ox, oy, oz, dx, dy, dz, maxT, minT, options.out ?? null)
}

/**
 * 射线最近命中（带三角形与 bodyId）。
 *
 * @returns {{distance:number, triangleIndex:number, bodyId:string}|null}
 */
export function firstHit(bvh, origin, direction, maxDistance = Infinity) {
  const out = new F64(2)
  const distance = firstHitDistance(bvh, origin, direction, maxDistance, { out })
  if (distance === Infinity) return null
  const triangleIndex = out[1]
  const bodyIndex = bvh.triangleBody[triangleIndex]
  return {
    distance,
    triangleIndex,
    bodyId: bvh.bodyIds[bodyIndex] ?? '',
  }
}

function nowMs() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now()
  }
  return Date.now()
}
