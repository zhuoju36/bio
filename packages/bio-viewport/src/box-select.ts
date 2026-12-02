/**
 * 框选的**纯二维几何**：屏幕矩形 × 投影后的点/线段。
 *
 * 为什么单独一层：把世界坐标投影到屏幕需要相机与 three，而"线段和矩形是否
 * 相交、窗口/交叉分别怎么算"是纯粹的二维几何。后者出错只会表现为"框到了
 * 不该框的构件"——截图看不出来，只能靠单测钉住。所以本文件**不 import
 * three、不碰 DOM**，只认屏幕像素坐标（CSS px）。
 *
 * ## 两种选择语义（Rhino / AutoCAD 的方向约定）
 *
 *  - `window`（左→右）：**完全包含**才选。结点必须落在矩形内；构件（线段）
 *    必须两端都在矩形内（板是多条边，要求每条边都在内）。
 *  - `crossing`（右→左）：**碰到就选**。结点落在矩形内或边界上；构件只要与
 *    矩形相交（穿入、端点在内、整段在内）就选。
 *
 * 结点在两模式下一致：矩形是闭区间，边界上的点算"内"。
 *
 * ## 线段-矩形相交用 Liang–Barsky
 *
 * 参数化裁剪 `P(t) = a + t·(b-a)`，对四条边求可行区间 `[t0,t1]`；区间非空即
 * 相交。相比 Cohen–Sutherland 不需要编码表，退化情况（零宽/零高矩形、退化成
 * 点的线段、水平/竖直线段）都能由同一套 `p=0` 分支自然处理。
 *
 * 面对畸形输入（缺坐标、NaN、Infinity、`null`）一律返回 `false` / 空结果，
 * **不抛异常**：视口不能因为一条坏构件整屏白掉。
 */

/** 两种框选语义；缺省/未知值按 `window`（更保守：不多选）。 */
export type BoxSelectMode = 'window' | 'crossing'

/** 运行时镜像，给验收/诊断做穷举校验。 */
export const BOX_SELECT_MODES: readonly BoxSelectMode[] = ['window', 'crossing']

/** 缺省框选语义。 */
export const DEFAULT_BOX_SELECT_MODE: BoxSelectMode = 'window'

/** `value` 是否是合法框选语义。 */
export function isBoxSelectMode(value: unknown): value is BoxSelectMode {
  return value === 'window' || value === 'crossing'
}

/** 规范化后的闭区间矩形：`left <= right`、`top <= bottom`，单位 CSS px。 */
export interface ScreenBox {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

/** 屏幕坐标点（只取前两维；第三维深度在这里不参与判定）。 */
export type ScreenPoint2 = readonly [number, number]

/** 框选输入里的一个结点（`point` 按 `unknown` 接收，便于吞掉坏数据）。 */
export interface BoxActorNode<Id extends number = number> {
  readonly id: Id
  readonly point: unknown
}

/** 框选输入里的一条线段（同一 id 可以出现多次：板的四条边）。 */
export interface BoxActorSegment<Id extends number = number> {
  readonly id: Id
  readonly a: unknown
  readonly b: unknown
}

/** 一批屏幕空间图元：结点与线段。 */
export interface BoxActors<Id extends number = number> {
  readonly nodes?: readonly BoxActorNode<Id>[]
  readonly segments?: readonly BoxActorSegment<Id>[]
}

/** 框选结果：结点 id 与线段 id（各自按输入顺序去重）。 */
export interface BoxSelection<Id extends number = number> {
  readonly points: readonly Id[]
  readonly segments: readonly Id[]
}

/** 有限数二元组（`[x, y]`）→ 新数组；否则 `null`。 */
function vec2(value: unknown): ScreenPoint2 | null {
  if (!Array.isArray(value) || value.length < 2) return null
  const x = Number(value[0])
  const y = Number(value[1])
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  return [x, y]
}

/** 有限正整数 id；缺失/NaN/非正数统一成 `null`（框选不选"编号 0"的东西）。 */
function idOf(value: unknown): number | null {
  const id = Number(value)
  return Number.isInteger(id) && id > 0 ? id : null
}

/**
 * 两个屏幕点 → 规范化的闭区间矩形（左上 / 右下，允许反向拖拽）。
 *
 * @param start 起点（`{x, y}` 或 undefined）
 * @param end 终点
 * @returns 非有限坐标返回 `null`（调用方据此不选任何东西）
 */
export function normalizeBox(
  start: { readonly x: number; readonly y: number } | null | undefined,
  end: { readonly x: number; readonly y: number } | null | undefined,
): ScreenBox | null {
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
 */
export function pointInBox(point: unknown, box: ScreenBox | null | undefined): boolean {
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
export function segmentInsideBox(
  a: unknown,
  b: unknown,
  box: ScreenBox | null | undefined,
): boolean {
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
 */
export function segmentIntersectsBox(
  a: unknown,
  b: unknown,
  box: ScreenBox | null | undefined,
): boolean {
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
    if (pi === undefined || qi === undefined) continue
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
 * 一批"屏幕空间图元"里挑出被框中的结点与线段 id。
 *
 * @param actors 结点是单个投影点；线段是构件/板轮廓的一段（板 = 4 条边，
 *   用同一个 id 重复出现）。
 * @param box 规范化矩形；`null` 返回空结果。
 * @param mode `'window'`（完全包含，默认）/ `'crossing'`（碰到就选）
 * @returns 顺序 = 输入顺序，已按 id 去重；非法 id 忽略。
 */
export function selectInBox<Id extends number = number>(
  actors: BoxActors<Id> | null | undefined,
  box: ScreenBox | null | undefined,
  mode: unknown,
): BoxSelection<Id> {
  const points: Id[] = []
  const segments: Id[] = []
  if (box === null || box === undefined) return { points, segments }
  const source = actors !== null && actors !== undefined ? actors : {}
  const crossing = mode === 'crossing'

  const nodes = Array.isArray(source.nodes) ? source.nodes : []
  const seenNodes = new Set<number>()
  for (const node of nodes) {
    const id = idOf(node?.id)
    if (id === null || seenNodes.has(id)) continue
    if (!pointInBox(node?.point, box)) continue
    seenNodes.add(id)
    points.push(id as Id)
  }

  // 同一构件的多条线段（板的四条边）必须一起判定：
  //  - window：所有边都在内（等价于所有角点在內）；
  //  - crossing：任意一条边相交即选中。
  const byId = new Map<number, { a: ScreenPoint2; b: ScreenPoint2 }[]>()
  const order: number[] = []
  const sourceSegments = Array.isArray(source.segments) ? source.segments : []
  for (const segment of sourceSegments) {
    const id = idOf(segment?.id)
    if (id === null) continue
    const a = vec2(segment?.a)
    const b = vec2(segment?.b)
    if (a === null || b === null) continue
    let edges = byId.get(id)
    if (edges === undefined) {
      edges = []
      byId.set(id, edges)
      order.push(id)
    }
    edges.push({ a, b })
  }

  for (const id of order) {
    const edges = byId.get(id) ?? []
    const selected = crossing
      ? edges.some((edge) => segmentIntersectsBox(edge.a, edge.b, box))
      : edges.every((edge) => segmentInsideBox(edge.a, edge.b, box))
    if (selected) segments.push(id as Id)
  }

  return { points, segments }
}
