/**
 * 屏幕空间的 **AABB 层次（BVH）**：线框拾取与点画吸附的候选粗筛。
 *
 * 为什么是屏幕空间而不是世界空间：
 *
 *  - 用户点的是"屏幕上看到的线/点"，容差本来就应该按 CSS 像素定义；
 *  - 世界空间的 BVH 一次射线要穿过整栋楼，二维屏幕上却只经过鼠标附近的
 *    几条线——同一个 2250 构件的模型，屏幕空间查询访问的节点少一到两个数量级；
 *  - 现有的 `project`（世界点 → 画布像素）已经在视口里，直接复用，不引入
 *    第二套投影口径。
 *
 * ## 本模块不 import three
 *
 * 输入是普通数组，投影函数由调用方注入；这样 Node 单测可以在没有 WebGL 的
 * 环境里用同一批随机查询把"索引结果 === 暴力结果"钉住（见 `spatial-index.test.js`）。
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
 * 更靠近相机（NDC z 更小）的；仍相同则取原始下标更小的——与旧的
 * `Raycaster.intersectObject` 按命中距离排序、相等时保持遍历顺序的行为一致。
 *
 * ## 性能契约
 *
 * `build*Index` 在**几何变化**时调用一次；`nearest*` / `queryWithin` 每次
 * 鼠标事件调用。2250 段 + 1000 次查询的基准里，查询路径必须比"每次全量投影"
 * 快 ≥ 500×（`spatial-index.test.js` 断言时间比，不断言绝对毫秒）。
 */

/** 浮点比较容差：与 `draw.js` 的 `PIXEL_EPS` 同量级，边界值算命中。 */
export const SPATIAL_EPSILON = 1e-9

/** 叶子最多放多少个 item：4 在"少量精确距离计算"与"树深"之间折中。 */
const LEAF_SIZE = 4

/** 查询栈的最大深度；平衡二叉树的深度远小于它。 */
const MAX_STACK = 64

/** 投影函数返回 `[x, y]` 或 `[x, y, z]` 或 `{x, y, z}`；其余一律视为不可见。 */
function normalizeScreen(projected) {
  if (Array.isArray(projected)) {
    const x = projected[0]
    const y = projected[1]
    const z = projected[2]
    if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined
    return [x, y, Number.isFinite(z) ? z : 0]
  }
  if (projected !== null && typeof projected === 'object') {
    const { x, y, z } = projected
    if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined
    return [x, y, Number.isFinite(z) ? z : 0]
  }
  return undefined
}

/** 安全投影：投影函数抛异常 / 返回畸形值都只意味着"这个点不可见"。 */
function projectPoint(project, point) {
  if (typeof project !== 'function') return undefined
  if (!Array.isArray(point) || point.length < 3) return undefined
  if (!Number.isFinite(point[0]) || !Number.isFinite(point[1]) || !Number.isFinite(point[2])) {
    return undefined
  }
  let projected
  try {
    projected = project(point)
  } catch {
    return undefined
  }
  return normalizeScreen(projected)
}

/** Morton 码：把二维坐标量化到 16 位后按位交错（空间局部性排序用）。 */
function mortonCode(x, y) {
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
function closestOnSegment(px, py, x0, y0, x1, y1) {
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

/**
 * 从盒子数组建扁平 AABB BVH。
 *
 * @param {readonly {minX:number,minY:number,maxX:number,maxY:number,index:number}[]} boxes
 * @returns {{
 *   minX:Float64Array, minY:Float64Array, maxX:Float64Array, maxY:Float64Array,
 *   left:Int32Array, right:Int32Array, start:Int32Array, count:Int32Array,
 *   items:Int32Array, root:number, size:number,
 * }|null}
 */
function buildAabbTree(boxes) {
  if (!Array.isArray(boxes) || boxes.length === 0) return null
  const total = boxes.length
  const order = new Int32Array(total)
  const codes = new Float64Array(total)
  for (let index = 0; index < total; index += 1) {
    const box = boxes[index]
    order[index] = index
    codes[index] = mortonCode((box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2)
  }
  order.sort((a, b) => codes[a] - codes[b])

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

  const makeNode = (from, to) => {
    const node = size
    size += 1
    let boxMinX = Infinity
    let boxMinY = Infinity
    let boxMaxX = -Infinity
    let boxMaxY = -Infinity
    for (let cursor = from; cursor < to; cursor += 1) {
      const box = boxes[order[cursor]]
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

/**
 * 线段索引：输入线段端点，投影后建 AABB 树。
 *
 * @param {readonly {from:number[], to:number[]}[]} segments 构件 / 板轮廓段
 * @param {(point:number[]) => unknown} project 世界点 → `[x,y,z]`（z 用于等距 tie-break）
 * @returns {{
 *   count:number,
 *   nearest:(screen:number[], maxDistance:number) => ({index:number, distance:number, screen:number[], z:number, segment:object}|null)
 * }}
 */
export function buildScreenSegmentIndex(segments, project) {
  const list = Array.isArray(segments) ? segments : []
  const entries = []
  const endpoints = []
  const boxes = []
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

  const queryWithin = (screen, maxDistance) => {
    if (!Array.isArray(screen) || screen.length < 2 || tree === null) return []
    const px = screen[0]
    const py = screen[1]
    const radius =
      typeof maxDistance === 'number' && Number.isFinite(maxDistance) && maxDistance >= 0
        ? maxDistance
        : 0
    const radiusSq = radius * radius
    const hits = []
    let top = 0
    stack[top] = tree.root
    top += 1
    while (top > 0) {
      top -= 1
      const node = stack[top]
      const boxDx = px < tree.minX[node] ? tree.minX[node] - px : px > tree.maxX[node] ? px - tree.maxX[node] : 0
      const boxDy = py < tree.minY[node] ? tree.minY[node] - py : py > tree.maxY[node] ? py - tree.maxY[node] : 0
      if (boxDx * boxDx + boxDy * boxDy > radiusSq) continue
      if (tree.left[node] === -1) {
        const from = tree.start[node]
        const to = from + tree.count[node]
        for (let cursor = from; cursor < to; cursor += 1) {
          const index = tree.items[cursor]
          const offset = index * 5
          const x0 = endpoints[offset]
          const y0 = endpoints[offset + 1]
          const x1 = endpoints[offset + 2]
          const y1 = endpoints[offset + 3]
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
          hits.push({
            index,
            distanceSq,
            distance: Math.sqrt(distanceSq),
            screen: [qx, qy],
            z: endpoints[offset + 4],
            segment: entries[index],
          })
        }
        continue
      }
      if (tree.right[node] !== -1) {
        stack[top] = tree.right[node]
        top += 1
      }
      if (tree.left[node] !== -1) {
        stack[top] = tree.left[node]
        top += 1
      }
    }
    // 原始下标升序：调用方按这个顺序做严格 `<` 比较，等距时先出现的赢。
    hits.sort((a, b) => a.index - b.index)
    return hits
  }

  const nearest = (screen, maxDistance) => {
    if (!Array.isArray(screen) || screen.length < 2 || tree === null) return null
    const px = screen[0]
    const py = screen[1]
    const radius =
      typeof maxDistance === 'number' && Number.isFinite(maxDistance) && maxDistance >= 0
        ? maxDistance
        : 0
    const radiusSq = radius * radius
    let bestIndex = -1
    let bestDistanceSq = Infinity
    let bestZ = Infinity
    let bestDistance = Infinity
    let bestClosestX = 0
    let bestClosestY = 0
    let top = 0
    stack[top] = tree.root
    top += 1
    while (top > 0) {
      top -= 1
      const node = stack[top]
      const boxDx = px < tree.minX[node] ? tree.minX[node] - px : px > tree.maxX[node] ? px - tree.maxX[node] : 0
      const boxDy = py < tree.minY[node] ? tree.minY[node] - py : py > tree.maxY[node] ? py - tree.maxY[node] : 0
      if (boxDx * boxDx + boxDy * boxDy > radiusSq) continue
      if (tree.left[node] === -1) {
        const from = tree.start[node]
        const to = from + tree.count[node]
        for (let cursor = from; cursor < to; cursor += 1) {
          const index = tree.items[cursor]
          const offset = index * 5
          const x0 = endpoints[offset]
          const y0 = endpoints[offset + 1]
          const x1 = endpoints[offset + 2]
          const y1 = endpoints[offset + 3]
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
          const z = endpoints[offset + 4]
          // 深度优先：与旧 `Raycaster.intersectObject` 的命中排序一致（它按
          // 沿射线的距离升序），屏幕距离只在同一深度时作为次级判据。
          if (
            z < bestZ - SPATIAL_EPSILON ||
            (Math.abs(z - bestZ) <= SPATIAL_EPSILON &&
              (distanceSq < bestDistanceSq - SPATIAL_EPSILON ||
                (Math.abs(distanceSq - bestDistanceSq) <= SPATIAL_EPSILON &&
                  (bestIndex === -1 || index < bestIndex))))
          ) {
            bestIndex = index
            bestDistanceSq = distanceSq
            bestDistance = Math.sqrt(distanceSq)
            bestZ = z
            bestClosestX = qx
            bestClosestY = qy
          }
        }
        continue
      }
      if (tree.right[node] !== -1) {
        stack[top] = tree.right[node]
        top += 1
      }
      if (tree.left[node] !== -1) {
        stack[top] = tree.left[node]
        top += 1
      }
    }
    if (bestIndex === -1) return null
    return {
      index: bestIndex,
      distance: bestDistance,
      screen: [bestClosestX, bestClosestY],
      z: bestZ,
      segment: entries[bestIndex],
    }
  }

  return { count: entries.length, queryWithin, nearest }
}

/**
 * 点索引：候选点投影后建 AABB 树。
 *
 * `queryWithin` 返回**按下标升序**的候选结果，调用方按原顺序做
 * "优先级 → 距离"比较即可得到与全量扫描逐位一致的结果（等距时先出现的赢）。
 *
 * @param {readonly {point:number[]}[]} items 至少含 `point`；其余字段原样带回
 * @param {(point:number[]) => unknown} project
 * @returns {{
 *   count:number,
 *   queryWithin:(screen:number[], maxDistance:number) => {index:number, item:object, screen:number[], distance:number, z:number}[],
 *   nearest:(screen:number[], maxDistance:number) => ({index:number, item:object, screen:number[], distance:number, z:number}|null)
 * }}
 */
export function buildScreenPointIndex(items, project) {
  const list = Array.isArray(items) ? items : []
  const entries = []
  const projected = []
  const boxes = []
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

  const queryWithin = (screen, maxDistance) => {
    if (!Array.isArray(screen) || screen.length < 2 || tree === null) return []
    const px = screen[0]
    const py = screen[1]
    const radius =
      typeof maxDistance === 'number' && Number.isFinite(maxDistance) && maxDistance >= 0
        ? maxDistance
        : 0
    const radiusSq = radius * radius
    const hits = []
    let top = 0
    stack[top] = tree.root
    top += 1
    while (top > 0) {
      top -= 1
      const node = stack[top]
      const dx = px < tree.minX[node] ? tree.minX[node] - px : px > tree.maxX[node] ? px - tree.maxX[node] : 0
      const dy = py < tree.minY[node] ? tree.minY[node] - py : py > tree.maxY[node] ? py - tree.maxY[node] : 0
      if (dx * dx + dy * dy > radiusSq) continue
      if (tree.left[node] === -1) {
        const from = tree.start[node]
        const to = from + tree.count[node]
        for (let cursor = from; cursor < to; cursor += 1) {
          const index = tree.items[cursor]
          const point = projected[index]
          const ex = point[0] - px
          const ey = point[1] - py
          const distance = Math.sqrt(ex * ex + ey * ey)
          if (distance > radius + SPATIAL_EPSILON) continue
          hits.push({ index, item: entries[index], screen: point, distance, z: point[2] })
        }
        continue
      }
      if (tree.right[node] !== -1) {
        stack[top] = tree.right[node]
        top += 1
      }
      if (tree.left[node] !== -1) {
        stack[top] = tree.left[node]
        top += 1
      }
    }
    // 等距时"原始下标更小"优先：与 `snapToScreen` 的严格 `<` 比较一致。
    hits.sort((a, b) => a.index - b.index)
    return hits
  }

  const nearest = (screen, maxDistance) => {
    const hits = queryWithin(screen, maxDistance)
    if (hits.length === 0) return null
    let best = hits[0]
    for (let index = 1; index < hits.length; index += 1) {
      const candidate = hits[index]
      // 节点同样按"离相机更近"优先（旧 Points 拾取也是按沿射线的距离排序）。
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
 *
 * @param {readonly object[]} items 线段（`{from,to}`）或点（`{point}` / `{coords}`）
 * @param {(point:number[]) => unknown} project
 * @param {number[]} cursor
 * @param {number} maxDistance
 * @param {'segment'|'point'} kind
 * @returns {object|null} 与索引路径同构的 `{index, distance, screen, z}`（线段额外带 `segment`）
 */
export function bruteForceNearest(items, project, cursor, maxDistance, kind) {
  const list = Array.isArray(items) ? items : []
  const radius =
    typeof maxDistance === 'number' && Number.isFinite(maxDistance) && maxDistance >= 0
      ? maxDistance
      : 0
  let best = null
  for (let index = 0; index < list.length; index += 1) {
    const item = list[index]
    if (item === null || typeof item !== 'object') continue
    if (kind === 'segment') {
      const from = projectPoint(project, item.from)
      const to = projectPoint(project, item.to)
      if (from === undefined || to === undefined) continue
      const closest = closestOnSegment(cursor[0], cursor[1], from[0], from[1], to[0], to[1])
      const distance = Math.sqrt(closest.distanceSq)
      if (distance > radius + SPATIAL_EPSILON) continue
      const candidate = {
        index,
        distanceSq: closest.distanceSq,
        distance,
        screen: [closest.x, closest.y],
        z: (from[2] + to[2]) / 2,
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
      const point = projectPoint(project, item.point ?? item.coords)
      if (point === undefined) continue
      const distance = Math.hypot(point[0] - cursor[0], point[1] - cursor[1])
      if (distance > radius + SPATIAL_EPSILON) continue
      if (
        best === null ||
        point[2] < best.z - SPATIAL_EPSILON ||
        (Math.abs(point[2] - best.z) <= SPATIAL_EPSILON &&
          (distance < best.distance - SPATIAL_EPSILON ||
            (Math.abs(distance - best.distance) <= SPATIAL_EPSILON && index < best.index)))
      ) {
        best = { index, distance, screen: point, z: point[2] }
      }
    }
  }
  if (best === null) return null
  if (kind === 'segment') best.segment = list[best.index]
  return best
}
