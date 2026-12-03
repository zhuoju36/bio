/**
 * 3D **点画**的纯函数与状态机（不 import three、不碰 DOM）。
 *
 * 视口（`viewport.js`）只负责三件事：把鼠标位置算成工作平面上的世界点、
 * 把候选点投影到屏幕、把状态机返回的 `effect` 变成 HTTP 请求 / 对话框。
 * 吸附优先级、像素容差、橡皮筋几何、两次点击的合法性与取消清理都在这里，
 * 因此可以在 Node 里逐条钉住（与 `workplane.js` / `wire.js` 同一分层）。
 *
 * ## 吸附优先级
 *
 * **已有节点 > 构件端点 > 网格点**。
 *
 *  - "已有节点"= 派生 IR 的结点（构件端点已经按 `nodeKey` 合并过）+ 文档里的
 *    孤立节点（点画锚点）。点在节点上时用户想要的是"连到这个点"，而不是
 *    "在同一个位置新建一个点"；
 *  - "构件端点"= 文档构件的 `points` 首末点。它与派生结点常常重合；单独列出是
 *    为了支座工具能拿到 `(构件, i/j)`——结点本身没有成员信息；
 *  - "网格点"= 工作平面上按格距取整的落点（始终可用，不受像素容差限制）。
 *
 * 像素容差的**判定顺序**是"优先级优先、距离次之"：一个 9 px 外的节点仍然胜过
 * 1 px 外的构件端点。这与任务的优先级要求一致；两者本来就常在同一位置，
 * 真正的区别只在"节点 vs 网格点"——用户靠近节点时不会又吸附到网格上去。
 *
 * ## 为什么容差是**屏幕像素**
 *
 * 世界坐标固定容差（例如 0.1 m）在近处太小、远处太大：缩放到整栋楼时 0.1 m
 * 只有半个像素，根本吸不上；放大到一根梁端时又会把半米外的东西吸过来。
 * 10 px 是手感阈值（与线框拾取的 6/9 px 同一量级），随缩放自动换算。
 *
 * ## 橡皮筋预览
 *
 * `rubberBand(start, cursor)` 只算几何（起点、终点、长度、中点）；虚线、读数、
 * three 的 `Line` 对象都在视口里。取消时视口清空 `draw` 组，本模块不持有任何
 * 需要释放的资源——"取消后不泄漏几何对象"因此是结构性的，不靠记得 dispose。
 */

import { t } from './i18n.js'
import {
  isolatedJointsOf,
  jointPointOf,
  memberJointIds,
} from './joints.js'

/** 绘制模式（与四条建模命令的 id 对应）。 */
export const DRAW_MODES = Object.freeze({
  member: 'member',
  node: 'node',
  support: 'support',
  link: 'link',
  surface3: 'surface3',
  surface4: 'surface4',
})

/** 全部合法模式名（白名单；未知值一律忽略）。 */
export const DRAW_MODE_LIST = Object.freeze([
  'member',
  'node',
  'support',
  'link',
  'surface3',
  'surface4',
])

/**
 * 面绘制模式 → 角点个数；不是面模式返回 `undefined`。
 *
 * 三角面与四角面是**两个命令**（用户裁决：功能区要能直接点「三角形面」/
 * 「四边形面」），但它们共享同一套状态机：区别只是"最多收几个点"。
 */
export function surfacePointLimit(mode) {
  if (mode === DRAW_MODES.surface3) return 3
  if (mode === DRAW_MODES.surface4) return 4
  return undefined
}

/** 吸附容差（CSS 像素）：与视口线框拾取同一量级。 */
export const DRAW_PIXEL_TOLERANCE = 10

/** 网格吸附的基础格距（米）。楼层锁定默认 1 m 网格，视口按工作平面覆盖。 */
export const DRAW_GRID_SPACING = 1

/** 结点合并容差（米），与契约包的 `NODE_SNAP_TOLERANCE` 同值。 */
export const DRAW_NODE_TOLERANCE = 1e-6

/** 状态机的阶段。 */
export const DRAW_STAGES = Object.freeze({
  idle: 'idle',
  awaitingStart: 'awaiting-start',
  awaitingEnd: 'awaiting-end',
  confirming: 'confirming',
})

/** 吸附来源的优先级（越小越优先）。 */
const SNAP_RANK = Object.freeze({ node: 0, endpoint: 1, grid: 2 })

/** 距离比较的浮点容差（像素）。 */
const PIXEL_EPS = 1e-9

/** 三维有限坐标；畸形输入返回 `undefined`（鼠标事件里不能抛异常）。 */
export function normalizePoint(value) {
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    !value.every((component) => typeof component === 'number' && Number.isFinite(component))
  ) {
    return undefined
  }
  return [value[0], value[1], value[2]]
}

/** 两个点是否落在同一个结点容差内（与派生 `nodeKey` 的逐轴量化同规则）。 */
export function sameNodeKey(a, b, tolerance = DRAW_NODE_TOLERANCE) {
  const left = normalizePoint(a)
  const right = normalizePoint(b)
  if (left === undefined || right === undefined) return false
  if (!(Number.isFinite(tolerance) && tolerance > 0)) return false
  for (let axis = 0; axis < 3; axis += 1) {
    if (Math.round(left[axis] / tolerance) !== Math.round(right[axis] / tolerance)) return false
  }
  return true
}

/** 三维距离；畸形输入返回 `NaN`（调用方用 `Number.isFinite` 挡）。 */
export function distance3(a, b) {
  const left = normalizePoint(a)
  const right = normalizePoint(b)
  if (left === undefined || right === undefined) return Number.NaN
  return Math.hypot(right[0] - left[0], right[1] - left[1], right[2] - left[2])
}

/**
 * 确认对话框里的"终点"：**没改长度就原样返回吸附到的端点**。
 *
 * 为什么这条必须单独成一个决策函数：对话框的长度输入框会预填
 * `length.toFixed(3)`（毫米级显示），若提交时一律按该字符串沿方向重算终点，
 * 一个 6.1234 m 的吸附端点会变成 6.123 m——与既有结点差 0.4 mm，
 * 大于派生结点容差（`NODE_SNAP_TOLERANCE = 1e-6 m`），于是**新建出一个重合
 * 结点**、支座也不再落在同一个分析结点上。用户从支座节点画框架到另一节点
 * 时看到的就是"节点数多了、支座没继承"。
 *
 * 因此：
 *  - `edited !== true`（用户没碰长度框）→ 直接用 `end`，保吸附精度；
 *  - 用户改了长度 → 那是有意移动终点，按 `start → end` 方向重算；
 *  - 改完又改回原值时（差值在浮点噪声内）仍按原端点处理。
 *
 * @param {{
 *   start?: unknown, end?: unknown,
 *   length?: unknown,        // 长度输入框的**原始字符串**（Number(...) 解析）
 *   edited?: boolean,        // 用户是否真的编辑过长度框
 *   tolerance?: number,      // 判定"改回原值"的浮点容差（米）
 * }} [input]
 * @returns {{ point: number[] } | { error: string }}
 */
export function resolveMemberEnd(input = {}) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const start = normalizePoint(source.start)
  const end = normalizePoint(source.end)
  if (start === undefined || end === undefined) {
    return { error: t('struct.viewport.member.zero-length') }
  }
  const current = distance3(start, end)
  if (!(current > 1e-6)) {
    return { error: t('struct.viewport.member.zero-length') }
  }
  const tolerance =
    typeof source.tolerance === 'number' &&
    Number.isFinite(source.tolerance) &&
    source.tolerance >= 0
      ? source.tolerance
      : 1e-9
  if (source.edited !== true) {
    return { point: [end[0], end[1], end[2]] }
  }
  const raw = Number(source.length)
  if (!Number.isFinite(raw) || raw <= 0) {
    return { error: t('struct.viewport.member.length-positive') }
  }
  // "改过又改回原值"：按原端点处理，别把吸附精度丢掉。
  if (Math.abs(raw - current) <= tolerance) {
    return { point: [end[0], end[1], end[2]] }
  }
  const direction = [end[0] - start[0], end[1] - start[1], end[2] - start[2]]
  const unit = direction.map((value) => value / current)
  return {
    point: [start[0] + unit[0] * raw, start[1] + unit[1] * raw, start[2] + unit[2] * raw],
  }
}

/**
 * 收集吸附候选。
 *
 * 三类来源（优先级由 `snapDrawPoint` 决定，这里只负责收集）：
 *  1. 派生 IR 结点（`nodes`，id 就是 joint id：v7 派生按 joint 身份建结点）；
 *  2. 文档孤立结点（没有被任何构件引用的 joint，持久 id）；
 *  3. 构件 **i / j 端**（v7 由 `member.joints` → `document.joints` 解析；
 *     面构件的 j 端按 v6 锚点口径取 `joints[2]`）。
 *
 * @param {{
 *   nodes?: readonly unknown[],  // 派生 IR 结点：{ id, coords }
 *   document?: object | null,    // v7 文档：{ joints, members }
 * }} source
 * @returns {{kind:'node'|'endpoint', point:number[], ref:object}[]}
 */
export function collectSnapCandidates(source = {}) {
  const candidates = []
  const nodes = Array.isArray(source.nodes) ? source.nodes : []
  const document = source.document !== null && typeof source.document === 'object' ? source.document : null
  const members = Array.isArray(document?.members) ? document.members : []

  for (const node of nodes) {
    if (node === null || typeof node !== 'object') continue
    const point = normalizePoint(node.coords)
    if (point === undefined) continue
    candidates.push({ kind: 'node', point, ref: { kind: 'node', id: node.id } })
  }
  for (const joint of isolatedJointsOf(document)) {
    const point = normalizePoint(joint.coords)
    if (point === undefined) continue
    candidates.push({ kind: 'node', point, ref: { kind: 'joint', jointId: joint.id } })
  }
  for (const member of members) {
    if (member === null || typeof member !== 'object') continue
    const joints = memberJointIds(member)
    if (joints.length === 0) continue
    const first = normalizePoint(jointPointOf(document, joints[0]))
    const lastIndex = member.kind === 'surface' ? 2 : joints.length - 1
    const last = normalizePoint(jointPointOf(document, joints[lastIndex]))
    if (first !== undefined) {
      candidates.push({
        kind: 'endpoint',
        point: first,
        ref: { kind: 'endpoint', memberId: member.id, end: 'i' },
      })
    }
    // 单点构件（畸形）不重复加 j 端：同一个点两个入口没有意义。
    if (last !== undefined && lastIndex !== 0) {
      candidates.push({
        kind: 'endpoint',
        point: last,
        ref: { kind: 'endpoint', memberId: member.id, end: 'j' },
      })
    }
  }
  return candidates
}

/** 投影函数返回值归一化成 `[x, y]`（接受 `{x,y}` 或数组；NaN 视为不可见）。 */
function screenOf(projected) {
  if (Array.isArray(projected) && projected.length >= 2) {
    const x = projected[0]
    const y = projected[1]
    return typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)
      ? [x, y]
      : undefined
  }
  if (projected !== null && typeof projected === 'object') {
    const { x, y } = projected
    return typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)
      ? [x, y]
      : undefined
  }
  return undefined
}

/**
 * 屏幕空间的吸附：在容差内按"优先级 → 距离"选一个候选。
 *
 * @param {{
 *   cursor: number[],                                  // 屏幕坐标 [x, y]（或 {x,y}）
 *   candidates: readonly object[],
 *   project: (point:number[]) => unknown,              // 世界点 → 屏幕点
 *   tolerancePx?: number,
 * }} options
 * @returns {{kind:string, point:number[], screen:number[], ref:object, distance:number}|undefined}
 */
export function snapToScreen({ cursor, candidates, project, tolerancePx = DRAW_PIXEL_TOLERANCE } = {}) {
  const cursorScreen = screenOf(cursor)
  if (cursorScreen === undefined || typeof project !== 'function') return undefined
  if (!Array.isArray(candidates)) return undefined
  const tolerance =
    typeof tolerancePx === 'number' && Number.isFinite(tolerancePx) && tolerancePx >= 0
      ? tolerancePx
      : DRAW_PIXEL_TOLERANCE

  let best
  let bestRank = Infinity
  let bestDistance = Infinity
  for (const candidate of candidates) {
    if (candidate === null || typeof candidate !== 'object') continue
    const point = normalizePoint(candidate.point)
    if (point === undefined) continue
    const screen = screenOf(project(point))
    if (screen === undefined) continue
    const distance = Math.hypot(screen[0] - cursorScreen[0], screen[1] - cursorScreen[1])
    if (distance > tolerance + PIXEL_EPS) continue
    const rank = SNAP_RANK[candidate.kind] ?? SNAP_RANK.grid
    // 优先级优先：节点永远赢过端点（即使端点像素距离更近）。
    if (rank < bestRank || (rank === bestRank && distance < bestDistance)) {
      best = { ...candidate, point, screen, distance }
      bestRank = rank
      bestDistance = distance
    }
  }
  return best
}

/**
 * 同 {@link snapToScreen}，但先用**屏幕索引**粗筛。
 *
 * 索引由 `bio-viewport` 的 `buildScreenPointIndex`（屏幕空间 AABB BVH） 建立：它把候选点投影到
 * 画布像素并建二维 AABB 树，`queryWithin` 只返回容差附近的候选（按下标升序）。
 * 这里对返回的少量候选重新投影并做与全量扫描**完全相同**的"优先级 → 距离"
 * 比较——排序键、严格 `<`、容差边界都复用同一套逻辑，因此结果与
 * `snapToScreen` 逐位一致（单测用同一批光标位置断言 `deepEqual`）。
 *
 * 为什么不直接用索引里缓存的屏幕坐标：重新投影的成本只落在"光标附近几条
 * 候选"上，却让返回的 `screen` / `distance` 与旧路径完全同源；一旦相机或
 * 画布尺寸变化、索引还没来得及重建，也不会把旧坐标当成新坐标返回。
 *
 * @param {{
 *   cursor: number[],
 *   index: { queryWithin: (screen: number[], tolerance: number) => readonly object[] },
 *   project: (point:number[]) => unknown,
 *   tolerancePx?: number,
 * }} options
 * @returns {object|undefined} 与 {@link snapToScreen} 同构
 */
export function snapToScreenIndexed({ cursor, index, project, tolerancePx = DRAW_PIXEL_TOLERANCE } = {}) {
  const cursorScreen = screenOf(cursor)
  if (cursorScreen === undefined) return undefined
  if (index === null || typeof index !== 'object' || typeof index.queryWithin !== 'function') {
    return undefined
  }
  const tolerance =
    typeof tolerancePx === 'number' && Number.isFinite(tolerancePx) && tolerancePx >= 0
      ? tolerancePx
      : DRAW_PIXEL_TOLERANCE

  if (typeof project !== 'function') return undefined
  let hits
  try {
    hits = index.queryWithin(cursorScreen, tolerance)
  } catch {
    // 索引实现是注入的：它抛异常时退回"没有候选"而不是让 mousemove 崩掉。
    return undefined
  }
  if (!Array.isArray(hits) || hits.length === 0) return undefined

  let best
  let bestRank = Infinity
  let bestDistance = Infinity
  for (const hit of hits) {
    if (hit === null || typeof hit !== 'object') continue
    const candidate = hit.item
    if (candidate === null || typeof candidate !== 'object') continue
    const point = normalizePoint(candidate.point)
    if (point === undefined) continue
    const screen = screenOf(project(point))
    if (screen === undefined) continue
    const distance = Math.hypot(screen[0] - cursorScreen[0], screen[1] - cursorScreen[1])
    if (distance > tolerance + PIXEL_EPS) continue
    const rank = SNAP_RANK[candidate.kind] ?? SNAP_RANK.grid
    if (rank < bestRank || (rank === bestRank && distance < bestDistance)) {
      best = { ...candidate, point, screen, distance }
      bestRank = rank
      bestDistance = distance
    }
  }
  return best
}

/**
 * 工作平面上的网格吸附：把落点投影到平面坐标，按 `spacing` 取整再还原世界点。
 *
 * @param {{origin:number[], u:number[], v:number[]}} plane
 * @param {number[]} point 工作平面上的世界点（米）
 * @param {number} [spacing=1] 格距（米）
 * @returns {number[]|undefined}
 */
export function snapToGrid(plane, point, spacing = DRAW_GRID_SPACING) {
  const world = normalizePoint(point)
  if (world === undefined) return undefined
  if (plane === null || typeof plane !== 'object') return undefined
  const origin = normalizePoint(plane.origin)
  const u = normalizePoint(plane.u)
  const v = normalizePoint(plane.v)
  if (origin === undefined || u === undefined || v === undefined) return undefined
  const step =
    typeof spacing === 'number' && Number.isFinite(spacing) && spacing > 0
      ? spacing
      : DRAW_GRID_SPACING

  const offset = [world[0] - origin[0], world[1] - origin[1], world[2] - origin[2]]
  const a = offset[0] * u[0] + offset[1] * u[1] + offset[2] * u[2]
  const b = offset[0] * v[0] + offset[1] * v[1] + offset[2] * v[2]
  const snappedA = Math.round(a / step) * step
  const snappedB = Math.round(b / step) * step
  return [
    origin[0] + snappedA * u[0] + snappedB * v[0],
    origin[1] + snappedA * u[1] + snappedB * v[1],
    origin[2] + snappedA * u[2] + snappedB * v[2],
  ]
}

/**
 * 一次鼠标位置的总吸附：先在屏幕容差内找节点/端点，都没有才落到网格点。
 *
 * @param {{
 *   cursor: number[],                     // 屏幕坐标
 *   candidates: readonly object[],
 *   project: (point:number[]) => unknown,
 *   planePoint?: number[],                // 光标在工作平面上的世界点（米）
 *   plane?: object,                       // 工作平面（scene 口径，米）
 *   gridSpacing?: number,
 *   tolerancePx?: number,
 *   projectGrid?: boolean,                // 网格点是否也要屏幕投影（默认 true）
 * }} options
 * @returns {{kind:'node'|'endpoint'|'grid', point:number[], screen?:number[], ref?:object, distance?:number}|undefined}
 */
export function snapDrawPoint({
  cursor,
  candidates,
  project,
  planePoint,
  plane,
  gridSpacing = DRAW_GRID_SPACING,
  tolerancePx = DRAW_PIXEL_TOLERANCE,
  projectGrid = true,
  screenIndex,
} = {}) {
  const hit =
    screenIndex === undefined || screenIndex === null
      ? snapToScreen({ cursor, candidates, project, tolerancePx })
      : snapToScreenIndexed({ cursor, index: screenIndex, project, tolerancePx })
  if (hit !== undefined) return hit

  const gridPoint = snapToGrid(plane, planePoint, gridSpacing)
  if (gridPoint === undefined) return undefined
  const screen =
    projectGrid && typeof project === 'function' ? screenOf(project(gridPoint)) : undefined
  return {
    kind: 'grid',
    point: gridPoint,
    ...(screen === undefined ? {} : { screen }),
  }
}

/**
 * 橡皮筋几何：起点 → 终点。
 *
 * @returns {{from:number[], to:number[], length:number, mid:number[], direction:number[]}|undefined}
 *   任一端畸形、或长度 0 时返回 `undefined`（不画一条零长度的虚线）。
 */
export function rubberBand(start, end) {
  const from = normalizePoint(start)
  const to = normalizePoint(end)
  if (from === undefined || to === undefined) return undefined
  const length = distance3(from, to)
  if (!(length > DRAW_NODE_TOLERANCE)) return undefined
  return {
    from,
    to,
    length,
    mid: [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2, (from[2] + to[2]) / 2],
    direction: [(to[0] - from[0]) / length, (to[1] - from[1]) / length, (to[2] - from[2]) / length],
  }
}

/** 长度读数：米、三位小数（与工作平面标高的界面口径一致）。 */
export function formatLength(length) {
  if (typeof length !== 'number' || !Number.isFinite(length) || length < 0) return '—'
  return `${length.toFixed(3)} m`
}

/* ─────────────────────────── 状态机 ─────────────────────────── */

/** 空闲态（模块级冻结模板；每次返回新对象，状态不可变）。 */
export function createDrawState() {
  return {
    mode: null,
    stage: DRAW_STAGES.idle,
    /** 构件 / 连接的起点（`awaiting-end` / `confirming` 时存在）。 */
    start: null,
    /** 面绘制已收的角点（沿周边顺序；`awaiting-start` 时为空数组）。 */
    points: [],
    /**
     * 起点的吸附引用（`{kind:'node',id}` / `{kind:'endpoint',…}` / `{kind:'joint',jointId}`）。
     *
     * 连接对话框要显示"端点 1：节点 #12"，所以不能只留坐标——坐标反查不出
     * 用户当时吸到的是节点、构件端还是网格点。
     */
    startRef: null,
    /** 最近一次吸附结果（含 kind / point / screen / ref）。 */
    cursor: null,
    /** 最近一次失败的可操作消息（成功或移动后清空）。 */
    error: null,
  }
}

function isMode(mode) {
  return typeof mode === 'string' && DRAW_MODE_LIST.includes(mode)
}

/** 进入绘制态；同模式再次调用返回**退出**（功能区按"再次点击 = 退出"设计）。 */
export function toggleDrawMode(state, mode) {
  if (!isMode(mode)) return { state, changed: false }
  if (state !== null && typeof state === 'object' && state.mode === mode) {
    return { state: createDrawState(), changed: true }
  }
  return {
    state: {
      mode,
      stage: DRAW_STAGES.awaitingStart,
      start: null,
      points: [],
      startRef: null,
      cursor: null,
      error: null,
    },
    changed: true,
  }
}

/** 退出绘制态（Esc / 右键 / 成功创建构件后）。幂等。 */
export function exitDrawMode() {
  return createDrawState()
}

/** 鼠标移动：记录吸附结果，并清掉上一次错误（用户已经在继续操作）。 */
export function moveDrawCursor(state, snap) {
  if (state === null || typeof state !== 'object' || state.mode === null) return state
  return { ...state, cursor: snap ?? null, error: null }
}

/**
 * 鼠标左键点击的一次状态转换。
 *
 * @returns {{state:object, effect:object}}
 *   `effect.type`：
 *   - `'start-member'`：构件起点已确定，进入等终点；
 *   - `'confirm-member'`：两点已确定，视口应弹参数对话框；
 *   - `'create-node'`：视口应立即 POST 一个孤立节点；
 *   - `'pick-support'`：视口应解析端点所属构件并弹支座对话框；
 *   - `'reject'`：这一次点击不合法（`effect.message` 是给提示条的原话）。
 */
export function clickDraw(state, snap) {
  if (state === null || typeof state !== 'object' || state.mode === null) {
    return { state, effect: { type: 'none' } }
  }
  if (snap === undefined || snap === null || normalizePoint(snap.point) === undefined) {
    return {
      state: { ...state, error: t('struct.draw.no-snap') },
      effect: { type: 'reject', message: t('struct.draw.no-snap-short') },
    }
  }
  const point = normalizePoint(snap.point)
  if (point === undefined) {
    return { state, effect: { type: 'none' } }
  }

  if (surfacePointLimit(state.mode) !== undefined) {
    return clickSurfaceDraw(state, snap, point)
  }

  if (state.mode === DRAW_MODES.node) {
    return {
      state: { ...state, cursor: snap, error: null },
      effect: { type: 'create-node', point },
    }
  }

  if (state.mode === DRAW_MODES.support) {
    const ref = snap.ref
    if (ref !== undefined && ref !== null && ref.kind === 'joint') {
      const message = t('struct.draw.isolated-support')
      return {
        state: { ...state, cursor: snap, error: message },
        effect: { type: 'reject', message },
      }
    }
    // 网格点没有构件可锚 → 明确拒绝，而不是弹一个空对话框。
    if (snap.kind === 'grid') {
      const message = t('struct.draw.support-on-end')
      return {
        state: { ...state, cursor: snap, error: message },
        effect: { type: 'reject', message },
      }
    }
    return {
      state: { ...state, cursor: snap, error: null },
      effect: { type: 'pick-support', point, ref: snap.ref },
    }
  }

  // 连接（Link）：同样两步点选，但**允许**两端落在同一节点。
  //
  // 文档层用坐标表达端点（没有结点实体），同坐标的两端在派生时合并成同一个
  // 分析结点、刚度贡献为零。这是文档层能表达的"零长度半刚性"边界（见
  // derive.ts 的 link-self-connection），拒绝保存会让"先建再挪"走不通；
  // 界面在对话框里明确提示，而不是替用户拒绝。
  if (state.mode === DRAW_MODES.link) {
    if (state.start === null) {
      return {
        state: {
          ...state,
          start: point,
          startRef: snap.ref ?? null,
          stage: DRAW_STAGES.awaitingEnd,
          cursor: snap,
          error: null,
        },
        effect: { type: 'start-link', point, ref: snap.ref },
      }
    }
    const sameNode = sameNodeKey(state.start, point)
    return {
      state: {
        ...state,
        cursor: snap,
        stage: DRAW_STAGES.confirming,
        error: null,
      },
      effect: {
        type: 'confirm-link',
        start: state.start,
        startRef: state.startRef,
        end: point,
        endRef: snap.ref,
        sameNode,
      },
    }
  }

  // 构件：两步点选。
  if (state.start === null) {
    return {
      state: {
        ...state,
        start: point,
        stage: DRAW_STAGES.awaitingEnd,
        cursor: snap,
        error: null,
      },
      effect: { type: 'start-member', point },
    }
  }

  if (sameNodeKey(state.start, point)) {
    const message = t('struct.draw.zero-length')
    return {
      state: { ...state, cursor: snap, error: message },
      effect: { type: 'reject', message },
    }
  }

  return {
    state: {
      ...state,
      cursor: snap,
      stage: DRAW_STAGES.confirming,
      error: null,
    },
    effect: { type: 'confirm-member', start: state.start, end: point },
  }
}

/**
 * 面绘制：收一个角点。
 *
 * 3 点模式收满 3 个、4 点模式收满 4 个即进入 `confirming` 并弹参数对话框；
 * 四角面在只点了 3 个点时可以按 **Enter** 提前完成成三角面（见
 * {@link completeSurfaceDraw}）——"3 点自动成三角、4 点成四边"是用户手感的
 * 核心，所以不逼用户为三角面另选一个命令。
 *
 * 重复点直接拒绝：两个角点落在同一结点会让派生单元退化，等到服务端报错会让
 * 用户以为"预览明明有形状"；这里在落点当时就给出可操作消息。
 */
function clickSurfaceDraw(state, snap, point) {
  const limit = surfacePointLimit(state.mode)
  const points = Array.isArray(state.points) ? [...state.points] : []
  if (limit === undefined) return { state, effect: { type: 'none' } }
  if (points.length >= limit) {
    // 状态机已进入 confirming 时视口不会再调用；这里防御性忽略，不写坏状态。
    return { state, effect: { type: 'none' } }
  }
  if (points.some((existing) => sameNodeKey(existing, point))) {
    const message = t('struct.draw.surface-duplicate')
    return {
      state: { ...state, cursor: snap, error: message },
      effect: { type: 'reject', message },
    }
  }
  const next = [...points, point]
  if (next.length === limit) {
    return {
      state: {
        ...state,
        points: next,
        cursor: snap,
        stage: DRAW_STAGES.confirming,
        error: null,
      },
      effect: { type: 'confirm-surface', points: next },
    }
  }
  return {
    state: {
      ...state,
      points: next,
      cursor: snap,
      stage: DRAW_STAGES.awaitingEnd,
      error: null,
    },
    effect: { type: 'add-surface-point', point, points: next },
  }
}

/**
 * 面绘制按 **Enter**：用当前已收的 3（或 4）个点进入参数确认。
 *
 * 四角面命令下只点了 3 个点时 Enter = 完成三角面；这是"3 点自动成三角"的
 * 显式入口。不足 3 点给出可操作提示而不是静默无反应。
 */
export function completeSurfaceDraw(state) {
  if (state === null || typeof state !== 'object') {
    return { state, effect: { type: 'none' } }
  }
  const limit = surfacePointLimit(state.mode)
  if (limit === undefined) return { state, effect: { type: 'none' } }
  if (state.stage === DRAW_STAGES.confirming) return { state, effect: { type: 'none' } }
  const points = Array.isArray(state.points) ? state.points : []
  if (points.length < 3) {
    const message = t('struct.draw.surface-need-three')
    return {
      state: { ...state, error: message },
      effect: { type: 'reject', message },
    }
  }
  return {
    state: { ...state, stage: DRAW_STAGES.confirming, error: null },
    effect: { type: 'confirm-surface', points: [...points] },
  }
}

/**
 * 面绘制的实时轮廓：已收角点 + 当前光标点（未确认时）。
 *
 * 返回**闭合**的多边形点列（视口用 `LineLoop` 画）与当前面积；没有角点时
 * 返回 `undefined`。面积在光标阶段只是预览（四边形按 Newell 法向 / 2 算），
 * 与服务端同一算法，读数不会"先看 12 m²、建完变 10 m²"。
 */
export function surfaceDrawPreview(state) {
  if (state === null || typeof state !== 'object') return undefined
  if (surfacePointLimit(state.mode) === undefined) return undefined
  const points = Array.isArray(state.points) ? [...state.points] : []
  if (points.length === 0) return undefined
  if (state.cursor !== null && state.cursor !== undefined) {
    const cursor = normalizePoint(state.cursor.point)
    if (cursor !== undefined && !points.some((point) => sameNodeKey(point, cursor))) {
      points.push(cursor)
    }
  }
  if (points.length < 2) return undefined
  return {
    points,
    closed: true,
    area: polygonArea(points),
    count: points.length,
  }
}

/** 三维多边形面积（Newell 法向模长 / 2）；点数 < 3 时为 0。 */
function polygonArea(points) {
  if (points.length < 3) return 0
  const origin = points[0]
  let nx = 0
  let ny = 0
  let nz = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    const next = points[(index + 1) % points.length]
    const ax = current[0] - origin[0]
    const ay = current[1] - origin[1]
    const az = current[2] - origin[2]
    const bx = next[0] - origin[0]
    const by = next[1] - origin[1]
    const bz = next[2] - origin[2]
    nx += ay * bz - az * by
    ny += az * bx - ax * bz
    nz += ax * by - ay * bx
  }
  return Math.hypot(nx, ny, nz) / 2
}

/** 失败（HTTP 拒绝 / 参数非法）：留在绘制态并保留已点的点，只记错误消息。 */
export function failDraw(state, message) {
  if (state === null || typeof state !== 'object') return state
  const text =
    typeof message === 'string' && message.trim() !== '' ? message.trim() : t('struct.draw.failed')
  return { ...state, error: text }
}

/** 确认对话框被取消：回到"等终点"（构件 / 连接）或"等点"（其它），不丢起点。 */
export function dismissDrawDialog(state) {
  if (state === null || typeof state !== 'object') return state
  if (surfacePointLimit(state.mode) !== undefined) {
    // 面绘制取消对话框 = 回到"继续点/按 Enter"，已点角点不丢（Esc 才整体取消）。
    return { ...state, stage: DRAW_STAGES.awaitingEnd, error: null }
  }
  if (
    (state.mode === DRAW_MODES.member || state.mode === DRAW_MODES.link) &&
    state.start !== null
  ) {
    return { ...state, stage: DRAW_STAGES.awaitingEnd, error: null }
  }
  return { ...state, stage: DRAW_STAGES.awaitingStart, error: null }
}

/** 构件参数对话框打开时是否允许移动光标更新橡皮筋（不该移动）。 */
export function isConfirming(state) {
  return state !== null && typeof state === 'object' && state.stage === DRAW_STAGES.confirming
}

/** 当前绘制态对应的橡皮筋（构件 / 连接模式且已有起点时存在）。 */
export function drawPreview(state) {
  if (state === null || typeof state !== 'object') return undefined
  if (state.mode !== DRAW_MODES.member && state.mode !== DRAW_MODES.link) return undefined
  if (state.start === null || state.cursor === null) return undefined
  return rubberBand(state.start, state.cursor.point)
}

/**
 * 提示条文案（HUD 下方那条 `prompt.command`）。
 *
 * @returns {{message:string, hint:string}|undefined} idle 返回 `undefined`（提示条收起）
 */
export function drawPrompt(state) {
  if (state === null || typeof state !== 'object' || state.mode === null) return undefined
  const surfaceLimit = surfacePointLimit(state.mode)
  if (surfaceLimit !== undefined) {
    const points = Array.isArray(state.points) ? state.points : []
    const slot = points.length + 1
    if (state.stage === DRAW_STAGES.confirming) {
      return {
        message: t('struct.draw.prompt.surface-confirm'),
        hint: t('struct.draw.prompt.surface-confirm-hint'),
      }
    }
    if (points.length === 0) {
      return {
        message: t('struct.draw.prompt.surface-start', { count: String(surfaceLimit) }),
        hint: t(surfaceLimit === 3
          ? 'struct.draw.prompt.surface-hint-triangle'
          : 'struct.draw.prompt.surface-hint-quad'),
      }
    }
    return {
      message: t('struct.draw.prompt.surface-next', {
        picked: String(points.length),
        slot: String(Math.min(slot, surfaceLimit)),
        count: String(surfaceLimit),
      }),
      hint: t(surfaceLimit === 4 && points.length === 3
        ? 'struct.draw.prompt.surface-enter-triangle'
        : 'struct.draw.prompt.surface-enter-hint'),
    }
  }
  if (state.mode === DRAW_MODES.link) {
    // 任务书给的两步文案逐字保留：第一步提示吸附优先级，第二步确认刚度。
    if (state.start === null) {
      return {
        message: t('struct.link.prompt.start'),
        hint: t('struct.link.prompt.snap'),
      }
    }
    if (state.stage === DRAW_STAGES.confirming) {
      return { message: t('struct.link.prompt.stiffness'), hint: t('struct.link.prompt.snap') }
    }
    return {
      message: t('struct.link.prompt.end'),
      hint: t('struct.link.prompt.snap'),
    }
  }
  if (state.mode === DRAW_MODES.node) {
    return {
      message: t('struct.draw.prompt.node'),
      hint: t('struct.draw.prompt.node-hint'),
    }
  }
  if (state.mode === DRAW_MODES.support) {
    return {
      message: t('struct.draw.prompt.support'),
      hint: t('struct.draw.prompt.support-hint'),
    }
  }
  if (state.start === null) {
    return {
      message: t('struct.draw.prompt.start'),
      hint: t('struct.draw.prompt.start-hint'),
    }
  }
  if (state.stage === DRAW_STAGES.confirming) {
    return { message: t('struct.draw.prompt.confirm'), hint: t('struct.draw.prompt.confirm-hint') }
  }
  const length = state.cursor === null ? undefined : distance3(state.start, state.cursor.point)
  return {
    message: t('struct.draw.prompt.end'),
    hint:
      Number.isFinite(length) && length > DRAW_NODE_TOLERANCE
        ? t('struct.draw.prompt.length', { length: formatLength(length) })
        : t('struct.draw.prompt.end-hint'),
  }
}

/**
 * 功能区按钮标题：当前正在该模式绘制时显示 `✓ 绘制中`。
 *
 * @param {string} mode
 * @param {object} state
 */
export function drawCommandTitle(mode, state) {
  const active = state !== null && typeof state === 'object' && state.mode === mode
  if (!active) {
    if (mode === DRAW_MODES.member) return t('struct.model.member')
    if (mode === DRAW_MODES.node) return t('struct.model.node')
    if (mode === DRAW_MODES.link) return t('struct.model.link')
    if (mode === DRAW_MODES.surface3) return t('struct.model.surface-triangle')
    if (mode === DRAW_MODES.surface4) return t('struct.model.surface-quad')
    return t('struct.model.support')
  }
  // 连接命令按任务要求显示「✓ 连接」（激活态直接点名工具，用户在对话框前
  // 就能确认自己进的是哪一个）；构件/节点/支座沿用既有的「✓ 绘制中」约定。
  if (mode === DRAW_MODES.link) return `✓ ${t('struct.model.link')}`
  return `✓ ${t('struct.model.drawing')}`
}

/**
 * 绘制态对 OrbitControls 的**唯一**约定：左键归绘制、旋转由状态恢复。
 *
 * 返回 `null` 表示"不接管左键"（未绘制）；否则返回应写入
 * `controls.mouseButtons.LEFT` 的值。视口在进入时保存原值、退出时恢复，
 * 而不是硬编码成 `ROTATE`——`Shift + 左键 = 平移` 的临时改写必须被尊重。
 *
 * @param {object} state
 * @returns {null|false} `false` = 显式禁用左键（three 的 OrbitControls 约定）
 */
export function leftButtonOverride(state) {
  return state !== null && typeof state === 'object' && state.mode !== null ? false : null
}
