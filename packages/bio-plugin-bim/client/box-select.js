/**
 * BIM 框选的**纯二维判定**（不 import three / DOM）。
 *
 * ## 为什么不是直接复用共享层 `selectInBox`
 *
 * `bio-viewport` 的 `selectInBox` 契约是"**数字 id** 的结点/线段"，而 BIM 的
 * 选中键是 IFC expressID 的**十进制字符串**（`"40"`），图元是"一个构件的三维
 * AABB 投影后的 8 个角点"。直接套用会同时撞两件事：
 *
 *  - id 类型：共享函数用 `Number(id) > 0` 过滤，字符串 `"40"` 虽能转换，但
 *    一旦出现非数字键就会静默漏选；
 *  - 语义：共享函数对点只做"任意一点在框内"，而窗口选择要求"**所有**角点都
 *    在框内"，交叉选择还要求"矩形落在投影轮廓内部"也算相交。
 *
 * 所以这里实现**等价语义**的纯函数（窗口=完全包含 / 交叉=碰到就选），
 * 但按 BIM 的 8 角 AABB 与字符串 id 建模；共享层保持不动。判定本身仍然只做
 * 标量比较，不逐三角形——候选是每个 chunk 的 AABB，边数固定为 12。
 *
 * ## 输入口径
 *
 * 调用方（视口面板）负责把世界坐标 AABB 的 8 个角点投影成**画布局部像素**
 * （与 `normalizeScreenBox` 同一个坐标系）。相机背后的点投影为 `null`：
 *
 *  - 窗口选择：只要有一个角点无效，就不能断言"完全在框内" → 不选；
 *  - 交叉选择：只拿有效角点参与判定，并禁用"矩形在 AABB 内"的包含判据
 *    （无效角点会让包围盒失真）。
 *
 * 面对畸形输入一律返回空结果，**不抛异常**：一次框选不能因为一条坏构件白屏。
 */

/** 8 个角点的索引顺序（只用于生成角点，边表见 `BOX_EDGES`）。 */
const CORNER_SIGNS = Object.freeze([
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
])

/**
 * AABB 的 12 条边（角点下标对）。
 *
 * 交叉选择必须把**竖直边**也算进去：俯视时一个构件的上下两个面投影可能都在
 * 框外，但竖直棱穿过框——只测"相邻角点"（底面/顶面环）会漏选细高柱。
 */
const BOX_EDGES = Object.freeze([
  [0, 1], [1, 2], [2, 3], [3, 0],
  [4, 5], [5, 6], [6, 7], [7, 4],
  [0, 4], [1, 5], [2, 6], [3, 7],
])

/** 是否为有限数二元组（`[x, y]`）。 */
function isScreenPoint(value) {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    Number.isFinite(Number(value[0])) &&
    Number.isFinite(Number(value[1]))
  )
}

/** 有限数三元组（`[x, y, z]`）。 */
function isVec3(value) {
  return (
    Array.isArray(value) &&
    value.length >= 3 &&
    Number.isFinite(Number(value[0])) &&
    Number.isFinite(Number(value[1])) &&
    Number.isFinite(Number(value[2]))
  )
}

/**
 * 世界 AABB → 8 个角点（顺序固定，供投影后与 `BOX_EDGES` 对齐）。
 *
 * 非法输入返回空数组，而不是抛错或返回半套角点：少一个角点会让"窗口选择"
 * 的完全包含判定误判为真。
 */
export function boxCorners(min, max) {
  if (!isVec3(min) || !isVec3(max)) return []
  const corners = []
  for (const [sx, sy, sz] of CORNER_SIGNS) {
    corners.push([
      Number(sx === 0 ? min[0] : max[0]),
      Number(sy === 0 ? min[1] : max[1]),
      Number(sz === 0 ? min[2] : max[2]),
    ])
  }
  return corners
}

/**
 * 两个屏幕点 → 规范化闭区间矩形（允许反向拖拽）。
 *
 * @returns {{left:number,top:number,right:number,bottom:number}|null}
 */
export function normalizeScreenBox(start, end) {
  if (start === null || start === undefined || end === null || end === undefined) return null
  const x0 = Number(start.x)
  const y0 = Number(start.y)
  const x1 = Number(end.x)
  const y1 = Number(end.y)
  if (![x0, y0, x1, y1].every(Number.isFinite)) return null
  return {
    left: Math.min(x0, x1),
    top: Math.min(y0, y1),
    right: Math.max(x0, x1),
    bottom: Math.max(y0, y1),
  }
}

/**
 * 拖拽方向 → 框选语义（Rhino / AutoCAD 约定）：
 *
 *  - **左 → 右**：`window`，完全包含才选；
 *  - **右 → 左**：`crossing`，碰到就选。
 *
 * 水平位移为 0（纯上下拖）时按 window：更保守，不会因为手抖方向就多选。
 */
export function boxSelectMode(startX, endX) {
  const from = Number(startX)
  const to = Number(endX)
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 'window'
  return to < from ? 'crossing' : 'window'
}

/** 屏幕点是否落在闭区间矩形内（含边界）。 */
export function pointInScreenBox(point, box) {
  if (box === null || box === undefined) return false
  if (!isScreenPoint(point)) return false
  const x = Number(point[0])
  const y = Number(point[1])
  return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom
}

/**
 * 线段与矩形是否相交（Liang–Barsky）。
 *
 * 先做轴对齐包围盒粗筛：绝大多数构件边完全在框外，四次标量比较就能跳过，
 * 只有少数候选进入参数化裁剪。整段在框内也算相交（t0=0、t1=1）。
 */
export function segmentIntersectsScreenBox(a, b, box) {
  if (box === null || box === undefined) return false
  if (!isScreenPoint(a) || !isScreenPoint(b)) return false
  const ax = Number(a[0])
  const ay = Number(a[1])
  const bx = Number(b[0])
  const by = Number(b[1])
  if (Math.max(ax, bx) < box.left || Math.min(ax, bx) > box.right) return false
  if (Math.max(ay, by) < box.top || Math.min(ay, by) > box.bottom) return false
  const dx = bx - ax
  const dy = by - ay
  const p = [-dx, dx, -dy, dy]
  const q = [ax - box.left, box.right - ax, ay - box.top, box.bottom - ay]
  let t0 = 0
  let t1 = 1
  for (let index = 0; index < 4; index += 1) {
    const pi = p[index]
    const qi = q[index]
    if (pi === 0) {
      if (qi < 0) return false
      continue
    }
    const ratio = qi / pi
    if (pi < 0) {
      if (ratio > t1) return false
      if (ratio > t0) t0 = ratio
    } else {
      if (ratio < t0) return false
      if (ratio < t1) t1 = ratio
    }
  }
  return true
}

/** 有效角点的屏幕 AABB；没有有效角点返回 null。 */
function projectedBounds(points) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const point of points) {
    if (!isScreenPoint(point)) continue
    const x = Number(point[0])
    const y = Number(point[1])
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  if (!(minX <= maxX) || !(minY <= maxY)) return null
  return { minX, minY, maxX, maxY }
}

/** 矩形是否完全落在屏幕 AABB 内（交叉选择的"框在轮廓里"判据）。 */
function boxInsideBounds(box, bounds) {
  return (
    bounds.minX <= box.left &&
    bounds.maxX >= box.right &&
    bounds.minY <= box.top &&
    bounds.maxY >= box.bottom
  )
}

/**
 * 一批**逐 chunk**候选 AABB 里挑出被框中的构件 id。
 *
 * 同一个构件可能有多条候选（服务端把它拆成多个 chunk）。判定按构件的全部
 * chunk 聚合，而不是先合并包围盒：
 *
 *  - 窗口选择：**所有** chunk 都完全在框内才算选中（少一个都不行）；
 *  - 交叉选择：**任意** chunk 与框相交就算选中。
 *
 * 为什么不先合并成一个大 AABB：两个 chunk 之间可能有空隙，合并后的包围盒
 * 会让"框只压在空隙上"也选中构件（交叉选择的假阳性）。逐 chunk 聚合的
 * 代价只是多几次 8 角投影，换来更接近真实几何的判定。
 *
 * @param {Array<{id: string, points: Array<readonly number[]|null>}>} candidates
 *   每个候选是 `{ id, points }`；`points` 是 8 个已投影角点（相机背后为 null）。
 *   同一 id 可以出现多次（多个 chunk）。
 * @param {{left:number,top:number,right:number,bottom:number}|null} box 规范化矩形
 * @param {'window'|'crossing'|unknown} mode 框选语义
 * @returns {string[]} 按构件首次出现顺序去重后的 id
 */
export function selectElementsInBox(candidates, box, mode) {
  const selected = []
  if (box === null || box === undefined) return selected
  const list = Array.isArray(candidates) ? candidates : []
  const crossing = mode === 'crossing'
  /** 构件首次出现顺序（输出顺序）。 */
  const order = []
  const seen = new Set()
  /** 已定论：crossing = 至少一个 chunk 命中；window = 至少一个 chunk 不满足。 */
  const hit = new Set()
  const miss = new Set()

  for (const candidate of list) {
    if (candidate === null || typeof candidate !== 'object') continue
    const id = typeof candidate.id === 'string' ? candidate.id : ''
    if (id === '') continue
    if (!seen.has(id)) {
      seen.add(id)
      order.push(id)
    }
    // 该构件已经有结论，后面的 chunk 不必再算。
    if (crossing ? hit.has(id) : miss.has(id)) continue

    const points = Array.isArray(candidate.points) ? candidate.points : []
    const bounds = projectedBounds(points)
    if (bounds === null) {
      // 没有任何有效角点：不能断言"完全包含"；交叉选择则本 chunk 无贡献。
      if (!crossing) miss.add(id)
      continue
    }

    if (!crossing) {
      // 窗口选择：8 个角点必须全部有效且都在框内。缺一个就不能说"完全包含"。
      if (points.length !== 8 || !points.every((point) => pointInScreenBox(point, box))) {
        miss.add(id)
      }
      continue
    }

    // 交叉选择：角点落在框内、任一条棱与框相交、或整个框落在投影 AABB 内
    // （大构件把矩形完全包住时，矩形内部与它重叠却没有任何角点/棱穿过）。
    let intersects = points.some((point) => pointInScreenBox(point, box))
    if (!intersects) {
      for (const [from, to] of BOX_EDGES) {
        if (!segmentIntersectsScreenBox(points[from], points[to], box)) continue
        intersects = true
        break
      }
    }
    if (!intersects && points.length === 8 && points.every((point) => isScreenPoint(point))) {
      intersects = boxInsideBounds(box, bounds)
    }
    if (intersects) hit.add(id)
  }

  for (const id of order) {
    const isSelected = crossing ? hit.has(id) : !miss.has(id)
    if (isSelected) selected.push(id)
  }
  return selected
}
