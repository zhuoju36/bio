/**
 * 3D 视口框选的**纯几何判定**：屏幕矩形 × 投影后的点/线段。
 *
 * 为什么单独一层：视口要拿相机把世界坐标投影到屏幕，那部分必须 import three；
 * 而"线段和矩形是否相交、窗口/交叉分别怎么算"是纯粹的二维几何，出了错只会
 * 表现为"框到了不该框的构件"——截图看不出来，只能靠单测钉住。所以这里
 * 只认**屏幕像素坐标**（CSS px），不 import three、不碰 DOM。
 *
 * ## 两种选择语义（Rhino / AutoCAD 的方向约定）
 *
 *  - `window`（左→右，蓝实线）：**完全包含**才选。结点必须落在矩形内；
 *    构件（线段）必须两端都在矩形内（板是多条边，要求每条边都在内）。
 *  - `crossing`（右→左，绿虚线）：**碰到就选**。结点落在矩形内或边界上；
 *    构件只要与矩形相交（穿入、端点在内、整段在内）就选。
 *
 * 结点在两模式下一致：矩形是闭区间，边界上的点算"内"。这符合用户在
 * 屏幕上看到的"框住那个点"。
 *
 * ## 线段-矩形相交用 Liang–Barsky
 *
 * 参数化裁剪 `P(t) = a + t·(b-a)`，对四条边求可行区间 `[t0,t1]`；
 * 区间非空即相交。相比 Cohen–Sutherland 不需要编码表，退化情况（零宽/零高
 * 矩形、退化成点的线段、水平/竖直线段）都能由同一套 `p=0` 分支自然处理。
 *
 * 面对畸形输入（缺坐标、NaN、Infinity、`null`）一律返回 `false` / 空结果，
 * **不抛异常**：视口不能因为一条坏构件整屏白掉（与 `geometry.js` 的契约一致）。
 */

/** 有限数二元组（`[x, y]`）→ 新数组；否则 `null`。 */
function vec2(value) {
  if (!Array.isArray(value) || value.length < 2) return null
  const x = Number(value[0])
  const y = Number(value[1])
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  return [x, y]
}

/** 有限数字 id；缺失/NaN/非正数统一成 `null`（框选不选"编号 0"的东西）。 */
function idOf(value) {
  const id = Number(value)
  return Number.isInteger(id) && id > 0 ? id : null
}

/**
 * 两个屏幕点 → 规范化的闭区间矩形（左上 / 右下，允许反向拖拽）。
 *
 * @param {{x:number, y:number}|null|undefined} start
 * @param {{x:number, y:number}|null|undefined} end
 * @returns {{left:number, top:number, right:number, bottom:number}|null}
 *   非有限坐标返回 `null`（调用方据此不选任何东西）
 */
export function normalizeBox(start, end) {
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
 * 屏幕点是否落在矩形内（**含边界**，闭区间）。
 *
 * 零面积矩形（只有横向拖或只点了一下）退化为"点是否正好落在线上"，
 * 这正是 crossing 语义想要的严格性。
 *
 * @param {number[]} point `[x, y]`
 * @param {{left:number, top:number, right:number, bottom:number}|null} box
 */
export function pointInBox(point, box) {
  if (box === null || box === undefined) return false
  const p = vec2(point)
  if (p === null) return false
  return p[0] >= box.left && p[0] <= box.right && p[1] >= box.top && p[1] <= box.bottom
}

/**
 * 线段是否**完全**在矩形内（窗口选择的构件判据）。
 *
 * 两端都在闭矩形内 ⇔ 整条线段在内（矩形是凸集）。退化成点时两端相同，
 * 等价于 `pointInBox`。
 */
export function segmentInsideBox(a, b, box) {
  return pointInBox(a, box) && pointInBox(b, box)
}

/**
 * 线段与矩形是否相交（交叉选择的构件判据）；整段在内也算相交。
 *
 * Liang–Barsky 参数化裁剪：
 *
 * ```
 * p = [-dx, dx, -dy, dy]
 * q = [a.x - left, right - a.x, a.y - top, bottom - a.y]
 * ```
 *
 * `p[i] === 0` = 线段平行于该边，此时 `q[i] >= 0` 才可能相交；否则求
 * `t = q/p` 收窄 `[t0, t1]`，区间变空即不相交。
 *
 * @param {number[]} a 线段起点 `[x, y]`
 * @param {number[]} b 线段终点 `[x, y]`
 * @param {{left:number, top:number, right:number, bottom:number}|null} box
 */
export function segmentIntersectsBox(a, b, box) {
  if (box === null || box === undefined) return false
  const start = vec2(a)
  const end = vec2(b)
  if (start === null || end === null) return false
  const dx = end[0] - start[0]
  const dy = end[1] - start[1]
  const p = [-dx, dx, -dy, dy]
  const q = [
    start[0] - box.left,
    box.right - start[0],
    start[1] - box.top,
    box.bottom - start[1],
  ]
  let t0 = 0
  let t1 = 1
  for (let index = 0; index < 4; index += 1) {
    const pi = p[index]
    const qi = q[index]
    if (pi === 0) {
      // 平行于该边：完全在边界外侧才不可能相交。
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

/**
 * 一批"屏幕空间图元"里挑出被框中的构件与结点。
 *
 * @param {{
 *   nodes?: readonly {id:number, point:number[]}[],
 *   segments?: readonly {id:number, a:number[], b:number[]}[],
 * }} actors
 *   结点是单个投影点；构件是一条或多条线段（板 = 4 条边，用同一个 id 重复出现）。
 * @param {{left:number, top:number, right:number, bottom:number}|null} box
 * @param {unknown} mode `'window'`（完全包含，默认）/ `'crossing'`（碰到就选）
 * @returns {{members: number[], nodes: number[]}}
 *   顺序 = 输入顺序，已按 id 去重；非法 id 忽略。
 */
export function selectInBox(actors, box, mode) {
  const result = { members: [], nodes: [] }
  if (box === null || box === undefined) return result
  const source = actors !== null && typeof actors === 'object' ? actors : {}
  const crossing = mode === 'crossing'

  const nodes = Array.isArray(source.nodes) ? source.nodes : []
  const seenNodes = new Set()
  for (const node of nodes) {
    const id = idOf(node?.id)
    if (id === null || seenNodes.has(id)) continue
    if (!pointInBox(node?.point, box)) continue
    seenNodes.add(id)
    result.nodes.push(id)
  }

  // 同一构件的多条线段（板的四条边）必须一起判定：
  //  - window：所有边都在内（等价于所有角点在內）；
  //  - crossing：任意一条边相交即选中。
  const segments = Array.isArray(source.segments) ? source.segments : []
  /** @type {Map<number, {a:number[], b:number[]}[]>} */
  const byMember = new Map()
  const order = []
  for (const segment of segments) {
    const id = idOf(segment?.id)
    if (id === null) continue
    const a = vec2(segment?.a)
    const b = vec2(segment?.b)
    if (a === null || b === null) continue
    if (!byMember.has(id)) {
      byMember.set(id, [])
      order.push(id)
    }
    byMember.get(id).push({ a, b })
  }

  for (const id of order) {
    const edges = byMember.get(id)
    const selected = crossing
      ? edges.some((edge) => segmentIntersectsBox(edge.a, edge.b, box))
      : edges.every((edge) => segmentInsideBox(edge.a, edge.b, box))
    if (selected) result.members.push(id)
  }

  return result
}
