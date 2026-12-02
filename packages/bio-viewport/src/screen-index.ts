/**
 * 屏幕空间的 **AABB 层次（BVH）**：点选/框选/hover 的候选粗筛。
 *
 * 为什么是屏幕空间而不是世界空间：
 *
 *  - 用户点的是"屏幕上看到的线/点"，容差本来就应该按 CSS 像素定义；
 *  - 世界空间的 BVH 一次射线要穿过整栋楼，二维屏幕上却只经过鼠标附近的
 *    几条线——同一个上万构件的模型，屏幕空间查询访问的节点少一到两个数量级；
 *  - 投影口径由调用方注入（通常复用视口同一条"世界点 → 画布像素"的换算），
 *    内核不引入第二套。
 *
 * ## 本模块不 import three
 *
 * 输入是普通数组，投影函数由调用方注入；Node 单测可以在没有 WebGL 的环境里
 * 用同一批随机查询把"索引结果 === 暴力结果"钉住（见 `screen-index.test.ts`）。
 *
 * ## 树的结构
 *
 * 构建分两步，都是 O(n log n)：
 *
 *  1. 按屏幕坐标算 **Morton 码**排序一次（空间相邻的盒子在数组里也相邻）；
 *  2. 对有序数组递归二分，节点只记录子区间与包围盒。
 *
 * 节点存成**扁平的类型化索引数组**而不是对象图：查询是每次 mousemove 都跑的
 * 热路径，避免每层递归分配对象、也避免 `node.left` 这类属性访问的间接开销。
 * 叶子最多 4 个盒子，鼠标附近几条线才进入精确距离计算。
 *
 * ## 阈值 / tie-break
 *
 * `maxDistance` 是**画布 CSS 像素**。候选按
 * `(屏幕距离 → 深度 z → 原始下标)` 排序：屏幕距离最近的赢；完全等距时取
 * 更靠近相机（NDC z 更小）的；仍相同则取原始下标更小的——与旧
 * `Raycaster.intersectObject` 按命中距离排序、相等时保持遍历顺序的行为一致。
 *
 * ## 性能契约
 *
 * `build*Index` 在**几何变化**时调用一次；`queryWithin` / `nearest` 每次
 * 鼠标事件调用。2250 段 + 1000 次查询的基准里，查询路径必须比"每次全量投影"
 * 快 ≥ 100×（`screen-index.test.ts` 断言时间比，不断言绝对毫秒）。
 */

/** 浮点比较容差：与拾取阈值的像素量级同一口径，边界值算命中。 */
export const SPATIAL_EPSILON = 1e-9

/** 叶子最多放多少个 item：4 在"少量精确距离计算"与"树深"之间折中。 */
const LEAF_SIZE = 4

/** 查询栈的最大深度；平衡二叉树的深度远小于它。 */
const MAX_STACK = 64

/** 投影函数：世界点 → `[x, y]` / `[x, y, z]` / `{x, y, z}`；其余视为不可见。 */
export type ScreenProject = (point: readonly number[]) => unknown

/** 投影后的屏幕坐标；第三位是深度（NDC z），用于等距 tie-break。 */
export type ScreenProjected = readonly [number, number, number]

interface ScreenBoxBounds {
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
  readonly index: number
}

/** 扁平 AABB 树（类型化数组）。 */
interface AabbTree {
  readonly minX: Float64Array
  readonly minY: Float64Array
  readonly maxX: Float64Array
  readonly maxY: Float64Array
  readonly left: Int32Array
  readonly right: Int32Array
  readonly start: Int32Array
  readonly count: Int32Array
  readonly items: Int32Array
  readonly root: number
  readonly size: number
}

/** 一次点索引查询的命中。 */
export interface ScreenPointHit<Item> {
  readonly index: number
  readonly item: Item
  /** 投影后的屏幕坐标（`[x, y]`；点的深度在 `z`）。 */
  readonly screen: readonly number[]
  readonly distance: number
  readonly z: number
}

/** 一次线段索引查询的命中。 */
export interface ScreenSegmentHit<Item> {
  readonly index: number
  readonly distanceSq: number
  readonly distance: number
  /** 线段上离光标最近的点（`[x, y]`）。 */
  readonly screen: readonly number[]
  readonly z: number
  readonly segment: Item
}

/** 点索引：候选点按投影结果建树。 */
export interface ScreenPointIndex<Item> {
  readonly count: number
  queryWithin(screen: readonly number[], maxDistance: number): ScreenPointHit<Item>[]
  nearest(screen: readonly number[], maxDistance: number): ScreenPointHit<Item> | null
}

/** 线段索引：线段端点投影后建树。 */
export interface ScreenSegmentIndex<Item> {
  readonly count: number
  queryWithin(screen: readonly number[], maxDistance: number): ScreenSegmentHit<Item>[]
  nearest(screen: readonly number[], maxDistance: number): ScreenSegmentHit<Item> | null
}

/** 全量扫描（对拍/诊断用）的命中；线段额外带 `segment`。 */
export interface BruteForceHit<Item> {
  readonly index: number
  readonly distanceSq: number
  readonly distance: number
  readonly screen: readonly number[]
  readonly z: number
  readonly item?: Item
  readonly segment?: Item
}

/** 全量扫描的图元类型。 */
export type BruteForceKind = 'segment' | 'point'

/** 投影函数返回 `[x, y]` 或 `[x, y, z]` 或 `{x, y, z}`；其余一律视为不可见。 */
function normalizeScreen(projected: unknown): ScreenProjected | undefined {
  if (Array.isArray(projected)) {
    const x = Number(projected[0])
    const y = Number(projected[1])
    const z = Number(projected[2])
    if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined
    return [x, y, Number.isFinite(z) ? z : 0]
  }
  if (projected !== null && typeof projected === 'object') {
    const { x, y, z } = projected as { readonly x?: unknown; readonly y?: unknown; readonly z?: unknown }
    const nx = Number(x)
    const ny = Number(y)
    const nz = Number(z)
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return undefined
    return [nx, ny, Number.isFinite(nz) ? nz : 0]
  }
  return undefined
}

/** 安全投影：投影函数抛异常 / 返回畸形值都只意味着"这个点不可见"。 */
function projectPoint(project: ScreenProject, point: unknown): ScreenProjected | undefined {
  if (typeof project !== 'function') return undefined
  if (!Array.isArray(point) || point.length < 3) return undefined
  if (!Number.isFinite(point[0]) || !Number.isFinite(point[1]) || !Number.isFinite(point[2])) {
    return undefined
  }
  let projected: unknown
  try {
    projected = project(point)
  } catch {
    return undefined
  }
  return normalizeScreen(projected)
}

/** Morton 码：把二维坐标量化到 16 位后按位交错（空间局部性排序用）。 */
function mortonCode(x: number, y: number): number {
  const qx = Math.max(0, Math.min(65535, Math.round(x)))
  const qy = Math.max(0, Math.min(65535, Math.round(y)))
  let code = 0
  for (let bit = 0; bit < 16; bit += 1) {
    code |= ((qx >> bit) & 1) << (2 * bit)
    code |= ((qy >> bit) & 1) << (2 * bit + 1)
  }
  return code >>> 0
}

/** 二维点到线段的最近点 + 平方距离。 */
function closestOnSegment(
  px: number,
  py: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): { readonly x: number; readonly y: number; readonly distanceSq: number } {
  const dx = x1 - x0
  const dy = y1 - y0
  const lengthSq = dx * dx + dy * dy
  let t = lengthSq > 0 ? ((px - x0) * dx + (py - y0) * dy) / lengthSq : 0
  if (t < 0) t = 0
  else if (t > 1) t = 1
  const qx = x0 + t * dx
  const qy = y0 + t * dy
  const ex = px - qx
  const ey = py - qy
  return { x: qx, y: qy, distanceSq: ex * ex + ey * ey }
}

/** 从盒子数组建扁平 AABB BVH；空输入返回 `null`。 */
function buildAabbTree(boxes: readonly ScreenBoxBounds[]): AabbTree | null {
  const total = boxes.length
  if (total === 0) return null
  const order = new Int32Array(total)
  const codes = new Float64Array(total)
  for (let index = 0; index < total; index += 1) {
    const box = boxes[index]
    if (box === undefined) continue
    order[index] = index
    codes[index] = mortonCode((box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2)
  }
  order.sort((a, b) => (codes[a] ?? 0) - (codes[b] ?? 0))

  // 满二叉树节点数 ≤ 2n-1；多留一个根的位置，便于用 -1 表示空。
  const capacity = total * 2 + 1
  const minX = new Float64Array(capacity)
  const minY = new Float64Array(capacity)
  const maxX = new Float64Array(capacity)
  const maxY = new Float64Array(capacity)
  const left = new Int32Array(capacity)
  const right = new Int32Array(capacity)
  const start = new Int32Array(capacity)
  const count = new Int32Array(capacity)
  let size = 0

  const makeNode = (from: number, to: number): number => {
    const node = size
    size += 1
    let boxMinX = Infinity
    let boxMinY = Infinity
    let boxMaxX = -Infinity
    let boxMaxY = -Infinity
    for (let cursor = from; cursor < to; cursor += 1) {
      const box = boxes[order[cursor] ?? -1]
      if (box === undefined) continue
      if (box.minX < boxMinX) boxMinX = box.minX
      if (box.minY < boxMinY) boxMinY = box.minY
      if (box.maxX > boxMaxX) boxMaxX = box.maxX
      if (box.maxY > boxMaxY) boxMaxY = box.maxY
    }
    minX[node] = boxMinX
    minY[node] = boxMinY
    maxX[node] = boxMaxX
    maxY[node] = boxMaxY
    left[node] = -1
    right[node] = -1
    start[node] = from
    count[node] = to - from
    if (to - from > LEAF_SIZE) {
      const mid = from + ((to - from) >> 1)
      left[node] = makeNode(from, mid)
      right[node] = makeNode(mid, to)
    }
    return node
  }
  const root = makeNode(0, total)

  return { minX, minY, maxX, maxY, left, right, start, count, items: order, root, size }
}

/** 线段输入：至少含 `from` / `to`（世界点），其余字段原样带回。 */
export interface ScreenSegmentInput {
  readonly from: unknown
  readonly to: unknown
}

/** 点输入：至少含 `point`（世界点），其余字段原样带回。 */
export interface ScreenPointInput {
  readonly point: unknown
}

/**
 * 线段索引：输入线段端点，投影后建 AABB 树。
 *
 * @param segments 构件 / 板轮廓段（世界坐标数组）
 * @param project 世界点 → `[x,y,z]`（z 用于等距 tie-break）
 */
export function buildScreenSegmentIndex<Item extends ScreenSegmentInput>(
  segments: readonly Item[],
  project: ScreenProject,
): ScreenSegmentIndex<Item> {
  const list = Array.isArray(segments) ? segments : []
  const entries: Item[] = []
  const endpoints: number[] = []
  const boxes: ScreenBoxBounds[] = []
  for (const segment of list) {
    if (segment === null || typeof segment !== 'object') continue
    const from = projectPoint(project, segment.from)
    const to = projectPoint(project, segment.to)
    if (from === undefined || to === undefined) continue
    const index = entries.length
    entries.push(segment)
    endpoints.push(from[0], from[1], to[0], to[1], (from[2] + to[2]) / 2)
    boxes.push({
      minX: Math.min(from[0], to[0]),
      minY: Math.min(from[1], to[1]),
      maxX: Math.max(from[0], to[0]),
      maxY: Math.max(from[1], to[1]),
      index,
    })
  }
  const tree = buildAabbTree(boxes)
  const stack = new Int32Array(MAX_STACK)

  const radiusOf = (maxDistance: number): number =>
    Number.isFinite(maxDistance) && maxDistance >= 0 ? maxDistance : 0

  const queryWithin = (
    screen: readonly number[],
    maxDistance: number,
  ): ScreenSegmentHit<Item>[] => {
    if (!Array.isArray(screen) || screen.length < 2 || tree === null) return []
    const px = screen[0] ?? 0
    const py = screen[1] ?? 0
    const radius = radiusOf(maxDistance)
    const radiusSq = radius * radius
    const hits: ScreenSegmentHit<Item>[] = []
    let top = 0
    stack[top] = tree.root
    top += 1
    while (top > 0) {
      top -= 1
      const node = stack[top] ?? 0
      const minX = tree.minX[node] ?? 0
      const minY = tree.minY[node] ?? 0
      const maxX = tree.maxX[node] ?? 0
      const maxY = tree.maxY[node] ?? 0
      const boxDx = px < minX ? minX - px : px > maxX ? px - maxX : 0
      const boxDy = py < minY ? minY - py : py > maxY ? py - maxY : 0
      if (boxDx * boxDx + boxDy * boxDy > radiusSq) continue
      if ((tree.left[node] ?? -1) === -1) {
        const from = tree.start[node] ?? 0
        const to = from + (tree.count[node] ?? 0)
        for (let cursor = from; cursor < to; cursor += 1) {
          const index = tree.items[cursor] ?? 0
          const offset = index * 5
          const x0 = endpoints[offset] ?? 0
          const y0 = endpoints[offset + 1] ?? 0
          const x1 = endpoints[offset + 2] ?? 0
          const y1 = endpoints[offset + 3] ?? 0
          const vx = x1 - x0
          const vy = y1 - y0
          const lengthSq = vx * vx + vy * vy
          let t = lengthSq > 0 ? ((px - x0) * vx + (py - y0) * vy) / lengthSq : 0
          if (t < 0) t = 0
          else if (t > 1) t = 1
          const qx = x0 + t * vx
          const qy = y0 + t * vy
          const ex = px - qx
          const ey = py - qy
          const distanceSq = ex * ex + ey * ey
          const limit = radius + SPATIAL_EPSILON
          if (distanceSq > limit * limit) continue
          const entry = entries[index]
          if (entry === undefined) continue
          hits.push({
            index,
            distanceSq,
            distance: Math.sqrt(distanceSq),
            screen: [qx, qy],
            z: endpoints[offset + 4] ?? 0,
            segment: entry,
          })
        }
        continue
      }
      const rightNode = tree.right[node] ?? -1
      if (rightNode !== -1) {
        stack[top] = rightNode
        top += 1
      }
      const leftNode = tree.left[node] ?? -1
      if (leftNode !== -1) {
        stack[top] = leftNode
        top += 1
      }
    }
    // 原始下标升序：调用方按这个顺序做严格 `<` 比较，等距时先出现的赢。
    hits.sort((a, b) => a.index - b.index)
    return hits
  }

  const nearest = (
    screen: readonly number[],
    maxDistance: number,
  ): ScreenSegmentHit<Item> | null => {
    if (!Array.isArray(screen) || screen.length < 2 || tree === null) return null
    const px = screen[0] ?? 0
    const py = screen[1] ?? 0
    const radius = radiusOf(maxDistance)
    const radiusSq = radius * radius
    let best: ScreenSegmentHit<Item> | null = null
    let bestIndex = -1
    let bestDistanceSq = Infinity
    let bestZ = Infinity
    let top = 0
    stack[top] = tree.root
    top += 1
    while (top > 0) {
      top -= 1
      const node = stack[top] ?? 0
      const minX = tree.minX[node] ?? 0
      const minY = tree.minY[node] ?? 0
      const maxX = tree.maxX[node] ?? 0
      const maxY = tree.maxY[node] ?? 0
      const boxDx = px < minX ? minX - px : px > maxX ? px - maxX : 0
      const boxDy = py < minY ? minY - py : py > maxY ? py - maxY : 0
      if (boxDx * boxDx + boxDy * boxDy > radiusSq) continue
      if ((tree.left[node] ?? -1) === -1) {
        const from = tree.start[node] ?? 0
        const to = from + (tree.count[node] ?? 0)
        for (let cursor = from; cursor < to; cursor += 1) {
          const index = tree.items[cursor] ?? 0
          const offset = index * 5
          const x0 = endpoints[offset] ?? 0
          const y0 = endpoints[offset + 1] ?? 0
          const x1 = endpoints[offset + 2] ?? 0
          const y1 = endpoints[offset + 3] ?? 0
          const vx = x1 - x0
          const vy = y1 - y0
          const lengthSq = vx * vx + vy * vy
          let t = lengthSq > 0 ? ((px - x0) * vx + (py - y0) * vy) / lengthSq : 0
          if (t < 0) t = 0
          else if (t > 1) t = 1
          const qx = x0 + t * vx
          const qy = y0 + t * vy
          const ex = px - qx
          const ey = py - qy
          const distanceSq = ex * ex + ey * ey
          const limit = radius + SPATIAL_EPSILON
          if (distanceSq > limit * limit) continue
          const z = endpoints[offset + 4] ?? 0
          // 深度优先：与旧 `Raycaster.intersectObject` 的命中排序一致（它按
          // 沿射线的距离升序），屏幕距离只在同一深度时作为次级判据。
          if (
            z < bestZ - SPATIAL_EPSILON ||
            (Math.abs(z - bestZ) <= SPATIAL_EPSILON &&
              (distanceSq < bestDistanceSq - SPATIAL_EPSILON ||
                (Math.abs(distanceSq - bestDistanceSq) <= SPATIAL_EPSILON &&
                  (bestIndex === -1 || index < bestIndex))))
          ) {
            const entry = entries[index]
            if (entry === undefined) continue
            bestIndex = index
            bestDistanceSq = distanceSq
            bestZ = z
            best = {
              index,
              distanceSq,
              distance: Math.sqrt(distanceSq),
              screen: [qx, qy],
              z,
              segment: entry,
            }
          }
        }
        continue
      }
      const rightNode = tree.right[node] ?? -1
      if (rightNode !== -1) {
        stack[top] = rightNode
        top += 1
      }
      const leftNode = tree.left[node] ?? -1
      if (leftNode !== -1) {
        stack[top] = leftNode
        top += 1
      }
    }
    return best
  }

  return { count: entries.length, queryWithin, nearest }
}

/**
 * 点索引：候选点投影后建 AABB 树。
 *
 * `queryWithin` 返回**按下标升序**的候选结果，调用方按原顺序做
 * "优先级 → 距离"比较即可得到与全量扫描逐位一致的结果（等距时先出现的赢）。
 */
export function buildScreenPointIndex<Item extends ScreenPointInput>(
  items: readonly Item[],
  project: ScreenProject,
): ScreenPointIndex<Item> {
  const list = Array.isArray(items) ? items : []
  const entries: Item[] = []
  const projected: ScreenProjected[] = []
  const boxes: ScreenBoxBounds[] = []
  for (const item of list) {
    if (item === null || typeof item !== 'object') continue
    const screen = projectPoint(project, item.point)
    if (screen === undefined) continue
    const index = entries.length
    entries.push(item)
    projected.push(screen)
    boxes.push({ minX: screen[0], minY: screen[1], maxX: screen[0], maxY: screen[1], index })
  }
  const tree = buildAabbTree(boxes)
  const stack = new Int32Array(MAX_STACK)

  const radiusOf = (maxDistance: number): number =>
    Number.isFinite(maxDistance) && maxDistance >= 0 ? maxDistance : 0

  const queryWithin = (
    screen: readonly number[],
    maxDistance: number,
  ): ScreenPointHit<Item>[] => {
    if (!Array.isArray(screen) || screen.length < 2 || tree === null) return []
    const px = screen[0] ?? 0
    const py = screen[1] ?? 0
    const radius = radiusOf(maxDistance)
    const radiusSq = radius * radius
    const hits: ScreenPointHit<Item>[] = []
    let top = 0
    stack[top] = tree.root
    top += 1
    while (top > 0) {
      top -= 1
      const node = stack[top] ?? 0
      const minX = tree.minX[node] ?? 0
      const minY = tree.minY[node] ?? 0
      const maxX = tree.maxX[node] ?? 0
      const maxY = tree.maxY[node] ?? 0
      const dx = px < minX ? minX - px : px > maxX ? px - maxX : 0
      const dy = py < minY ? minY - py : py > maxY ? py - maxY : 0
      if (dx * dx + dy * dy > radiusSq) continue
      if ((tree.left[node] ?? -1) === -1) {
        const from = tree.start[node] ?? 0
        const to = from + (tree.count[node] ?? 0)
        for (let cursor = from; cursor < to; cursor += 1) {
          const index = tree.items[cursor] ?? 0
          const point = projected[index]
          const item = entries[index]
          if (point === undefined || item === undefined) continue
          const ex = point[0] - px
          const ey = point[1] - py
          const distance = Math.sqrt(ex * ex + ey * ey)
          if (distance > radius + SPATIAL_EPSILON) continue
          hits.push({ index, item, screen: point, distance, z: point[2] })
        }
        continue
      }
      const rightNode = tree.right[node] ?? -1
      if (rightNode !== -1) {
        stack[top] = rightNode
        top += 1
      }
      const leftNode = tree.left[node] ?? -1
      if (leftNode !== -1) {
        stack[top] = leftNode
        top += 1
      }
    }
    // 等距时"原始下标更小"优先：与查看/吸附的严格 `<` 比较一致。
    hits.sort((a, b) => a.index - b.index)
    return hits
  }

  const nearest = (
    screen: readonly number[],
    maxDistance: number,
  ): ScreenPointHit<Item> | null => {
    const hits = queryWithin(screen, maxDistance)
    const first = hits[0]
    if (first === undefined) return null
    let best = first
    for (let index = 1; index < hits.length; index += 1) {
      const candidate = hits[index]
      if (candidate === undefined) continue
      // 点同样按"离相机更近"优先（旧 Points 拾取也是按沿射线的距离排序）。
      if (candidate.z < best.z - SPATIAL_EPSILON) {
        best = candidate
        continue
      }
      if (Math.abs(candidate.z - best.z) <= SPATIAL_EPSILON) {
        if (candidate.distance < best.distance - SPATIAL_EPSILON) best = candidate
        else if (
          Math.abs(candidate.distance - best.distance) <= SPATIAL_EPSILON &&
          candidate.index < best.index
        ) {
          best = candidate
        }
      }
    }
    return best
  }

  return { count: entries.length, queryWithin, nearest }
}

/**
 * 老式的**全量扫描**：无索引，每次都投影全部线段/点。
 *
 * 只用于单测对拍（以及诊断），生产路径不要调用。实现刻意保持"朴素"：
 * 与改动前 `Raycaster.intersectObject` 一样，每次查询重新投影所有端点。
 */
export function bruteForceNearest<Item>(
  items: readonly Item[],
  project: ScreenProject,
  cursor: readonly number[],
  maxDistance: number,
  kind: BruteForceKind,
): BruteForceHit<Item> | null {
  const list = Array.isArray(items) ? items : []
  const radius =
    Number.isFinite(maxDistance) && maxDistance >= 0 ? maxDistance : 0
  const cx = cursor[0] ?? 0
  const cy = cursor[1] ?? 0
  let best: BruteForceHit<Item> | null = null
  for (let index = 0; index < list.length; index += 1) {
    const item = list[index]
    if (item === null || typeof item !== 'object') continue
    const record = item as { readonly from?: unknown; readonly to?: unknown; readonly point?: unknown }
    if (kind === 'segment') {
      const from = projectPoint(project, record.from)
      const to = projectPoint(project, record.to)
      if (from === undefined || to === undefined) continue
      const closest = closestOnSegment(cx, cy, from[0], from[1], to[0], to[1])
      const distance = Math.sqrt(closest.distanceSq)
      if (distance > radius + SPATIAL_EPSILON) continue
      const candidate: BruteForceHit<Item> = {
        index,
        distanceSq: closest.distanceSq,
        distance,
        screen: [closest.x, closest.y],
        z: (from[2] + to[2]) / 2,
        segment: item,
      }
      if (
        best === null ||
        candidate.z < best.z - SPATIAL_EPSILON ||
        (Math.abs(candidate.z - best.z) <= SPATIAL_EPSILON &&
          (candidate.distanceSq < best.distanceSq - SPATIAL_EPSILON ||
            (Math.abs(candidate.distanceSq - best.distanceSq) <= SPATIAL_EPSILON &&
              index < best.index)))
      ) {
        best = candidate
      }
    } else {
      const point = projectPoint(project, record.point)
      if (point === undefined) continue
      const distance = Math.hypot(point[0] - cx, point[1] - cy)
      if (distance > radius + SPATIAL_EPSILON) continue
      const candidate: BruteForceHit<Item> = {
        index,
        distanceSq: distance * distance,
        distance,
        screen: point,
        z: point[2],
        item,
      }
      if (
        best === null ||
        point[2] < best.z - SPATIAL_EPSILON ||
        (Math.abs(point[2] - best.z) <= SPATIAL_EPSILON &&
          (distance < best.distance - SPATIAL_EPSILON ||
            (Math.abs(distance - best.distance) <= SPATIAL_EPSILON && index < best.index)))
      ) {
        best = candidate
      }
    }
  }
  return best
}
