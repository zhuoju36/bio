import { t } from './i18n.js'
/**
 * 轴线绘制的**纯状态机 + 文本坐标解析**（ADR-0070 M2，不 import three / DOM）。
 *
 * 分层与 `draw.js` 一致：视口（`viewport.js`）只负责"鼠标像素 → 工作平面世界点"、
 * 把状态机返回的 `effect` 变成一次 HTTP 写入，以及提示条/橡皮筋；本模块只保留
 * 与渲染无关的决策点：
 *
 *  - 三种 Rhino 式点序：直线（2 点）、多段线（连续点 + 闭合）、圆弧
 *    （圆心 → 半径 → 起始角 → 终止角，或**三点弧**：起点 → 弧上一点 → 终点）；
 *  - 合法性：相邻点重合、圆弧半径为 0、角度点与圆心重合、三点共线一律
 *    **在落点当时**拒绝并给出可操作原因（等服务端 422 会把用户已经点的步骤白费）；
 *  - 点 → `GeoCurveShape`（`line` / `polyline` / `arc`），圆弧角度用弧度、
 *    法向固定 `[0,0,1]`（与 M0/M1 的文档/采样口径一致）；
 *  - 文本坐标解析：绝对 `x,y` / `x,y,z`、相对 `@dx,dy`、极坐标 `距离<角度`、
 *    有方向时的直接距离。
 *
 * ## 圆弧的两种变体
 *
 * 默认仍是 M2 的确定性四步（圆心 / 半径 / 起止角）；`variant === 'three-point'`
 * 时改为三点弧（起点 / 弧上一点 / 终点），由 {@link threePointArcCurve} 求外接圆
 * 并选择**能经过第二点**的起止角方向。两种点序共用同一个状态机，视口不需要按
 * 变体各写一份鼠标逻辑。命令 `AXA` 默认四步，输入 `3P` / `三点弧`（或点提示条
 * 的「三点弧」）在**落第一个点之前**切换。
 *
 * ## 为什么不在这里发请求
 *
 * `addPoint` / `finish` / `close` 只产出 `effect.type === 'commit'` 与曲线对象；
 * POST 由命令 provider 做（**一次命令只发一次 POST**），失败时调用
 * `failAxisDraw` 保留已输入点，重试不会写半条。这使状态机可以在 Node 里逐条
 * 钉住，也让"失败保留点"是结构性的而不是靠记得清状态。
 */

/** 三种绘制形态（也是命令 `AX` / `AXP` / `AXA` 的映射目标）。 */
export const AXIS_DRAW_MODES = Object.freeze({
  line: 'axis-line',
  polyline: 'axis-polyline',
  arc: 'axis-arc',
})

/**
 * 圆弧的两种输入变体。
 *
 * - `center-radius`：圆心 → 半径 → 起始角 → 终止角（M2 默认，四个点）；
 * - `three-point`：起点 → 弧上一点 → 终点（三个点，外接圆）。
 */
export const AXIS_ARC_VARIANTS = Object.freeze({
  centerRadius: 'center-radius',
  threePoint: 'three-point',
})

/** 三点共线的相对容差（叉积 / 两邻边长度乘积，无量纲）。 */
const AXIS_THREE_POINT_COLLINEAR_EPSILON = 1e-9

/** 状态机阶段。`committing` = 点已齐、正在等 write 结果（不接收新点）。 */
export const AXIS_DRAW_STAGES = Object.freeze({
  idle: 'idle',
  point: 'point',
  radius: 'radius',
  startAngle: 'start-angle',
  endAngle: 'end-angle',
  committing: 'committing',
})

/** 两条轴线点的合并容差（米），与文档 `NODE_SNAP_TOLERANCE` 同一量级。 */
export const AXIS_DRAW_TOLERANCE = 1e-6

/** 命令 id ↔ 绘制形态；兼容别名（大小写不敏感）。 */
const KIND_BY_COMMAND = Object.freeze({
  AX: AXIS_DRAW_MODES.line,
  AXIS: AXIS_DRAW_MODES.line,
  AXP: AXIS_DRAW_MODES.polyline,
  AXPOLYLINE: AXIS_DRAW_MODES.polyline,
  AXA: AXIS_DRAW_MODES.arc,
  AXARC: AXIS_DRAW_MODES.arc,
  AXD: null,
  AXLIST: null,
})

/** 轴网命令的稳定 id（`commands()` 与执行器都只认这张表）。 */
export const AXIS_COMMAND_IDS = Object.freeze({
  line: 'AX',
  polyline: 'AXP',
  arc: 'AXA',
  delete: 'AXD',
  list: 'AXLS',
})

/** 命令别名（注册表补全/帮助/解析共用；大小写不敏感）。 */
export const AXIS_COMMAND_ALIASES = Object.freeze({
  AX: Object.freeze(['axis']),
  AXP: Object.freeze(['axpolyline']),
  AXA: Object.freeze(['axarc']),
  AXD: Object.freeze(['axdelete']),
  AXLS: Object.freeze(['axlist']),
})

/** 把命令 id / 别名 / 绘制形态归一到 `AXIS_DRAW_MODES`；不认识的返回 null。 */
export function axisDrawModeOf(commandId) {
  if (typeof commandId !== 'string') return null
  const key = commandId.trim().toUpperCase()
  if (key === '') return null
  if (key === AXIS_DRAW_MODES.line || key === AXIS_DRAW_MODES.polyline || key === AXIS_DRAW_MODES.arc) {
    return key
  }
  const mode = KIND_BY_COMMAND[key]
  return mode === undefined ? null : mode
}

/** 把命令 id / 别名归一到稳定命令 id（`AX` / `AXP` / ...）；不认识的返回 null。 */
export function resolveAxisCommandId(token) {
  if (typeof token !== 'string') return null
  const key = token.trim().toUpperCase()
  if (key === '') return null
  for (const [id, aliases] of Object.entries(AXIS_COMMAND_ALIASES)) {
    if (id === key) return id
    if (aliases.includes(key.toLowerCase())) return id
  }
  return null
}

/** 三维有限坐标；畸形输入返回 undefined（鼠标/文本边界不能抛）。 */
export function normalizeAxisPoint(value) {
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    !value.every((component) => typeof component === 'number' && Number.isFinite(component))
  ) {
    return undefined
  }
  return [value[0], value[1], value[2]]
}

/** 三维距离；畸形输入返回 NaN。 */
export function axisDistance(a, b) {
  const left = normalizeAxisPoint(a)
  const right = normalizeAxisPoint(b)
  if (left === undefined || right === undefined) return Number.NaN
  return Math.hypot(right[0] - left[0], right[1] - left[1], right[2] - left[2])
}

/** 世界 XY 平面上的方位角（弧度，[0,2π)），与 `bio-geo` 的 normal=[0,0,1] 口径一致。 */
export function axisAzimuth(center, point) {
  const c = normalizeAxisPoint(center)
  const p = normalizeAxisPoint(point)
  if (c === undefined || p === undefined) return Number.NaN
  // 与圆心重合没有方位角：返回 NaN，让调用方按"非法角度点"拒绝，而不是
  // 静默把它当成 0°（那会画出一条用户没有指定的圆弧）。
  if (axisDistance(c, p) <= AXIS_DRAW_TOLERANCE) return Number.NaN
  const angle = Math.atan2(p[1] - c[1], p[0] - c[0])
  const twoPi = Math.PI * 2
  const wrapped = angle % twoPi
  const positive = wrapped < 0 ? wrapped + twoPi : wrapped
  // 屏幕像素反算会给出 -1e-9 这类"贴着 0/2π"的角度：归一到 0，避免同一个
  // 方向在文档里写成 2π-ε（显示/诊断/round-trip 都更难读）。
  if (twoPi - positive <= 1e-6) return 0
  return positive
}

/** 逆时针扫角 (0, 2π]，与 `bio-geo` 的 `positiveSweep` 同口径。 */
function positiveSweep(startAngle, endAngle) {
  const twoPi = Math.PI * 2
  const raw = endAngle - startAngle
  if (raw >= twoPi - 1e-9) return twoPi
  const sweep = raw % twoPi
  return sweep <= 0 ? sweep + twoPi : sweep
}

/**
 * 三点弧：由起点 / 弧上一点 / 终点求外接圆与**经过第二点**的起止角。
 *
 * - 三点重合、三点共线、三点 Z 不同（轴线圆弧只支持世界 XY 平面）→
 *   `{ok:false, reason}`，不写坏轴；
 * - 圆心是外接圆圆心（在 XY 平面内用平移后的坐标求，数值上比绝对坐标稳）；
 * - `bio-geo` 的圆弧方向口径是"绕 normal=[0,0,1] **逆时针**从 startAngle 到
 *   endAngle"，所以起止角不能简单取"起点角 → 终点角"：若第二点不在该逆时针
 *   扫角内，就把起止角**对调**（弧的几何点集不变，仍经过三点）。样例
 *   `(0,0),(1,1),(2,0)` 得到圆心 `(1,0)`、半径 1，起止角 `{0, π}`，中间点
 *   落在 π/2。
 *
 * @param {readonly (readonly number[])[]} points 三个世界点（米）
 * @returns {{ok:true, curve:object} | {ok:false, reason:string}}
 */
export function threePointArcCurve(points) {
  const list = Array.isArray(points) ? points.map((point) => normalizeAxisPoint(point)) : []
  if (list.length !== 3 || list.some((point) => point === undefined)) {
    return { ok: false, reason: t('struct.auto.5398f019d7') }
  }
  const [p1, p2, p3] = list
  if (
    axisDistance(p1, p2) <= AXIS_DRAW_TOLERANCE ||
    axisDistance(p2, p3) <= AXIS_DRAW_TOLERANCE ||
    axisDistance(p1, p3) <= AXIS_DRAW_TOLERANCE
  ) {
    return {
      ok: false,
      reason: t('struct.auto.8402d2b76a'),
    }
  }
  const zSpread = Math.max(p1[2], p2[2], p3[2]) - Math.min(p1[2], p2[2], p3[2])
  if (zSpread > AXIS_DRAW_TOLERANCE) {
    return {
      ok: false,
      reason: t('struct.auto.e42ed4bfa0'),
    }
  }

  // 以 p1 为原点求外接圆：|q|² = 2·(q·u)（u = 圆心相对 p1 的偏移）。
  const ax = p2[0] - p1[0]
  const ay = p2[1] - p1[1]
  const bx = p3[0] - p1[0]
  const by = p3[1] - p1[1]
  const cross = ax * by - ay * bx
  const scale = Math.hypot(ax, ay) * Math.hypot(bx, by)
  if (
    !(scale > 0) ||
    Math.abs(cross) <= AXIS_THREE_POINT_COLLINEAR_EPSILON * scale
  ) {
    return {
      ok: false,
      reason: t('struct.auto.f47e6c73b8'),
    }
  }
  const d = 2 * cross
  const a2 = ax * ax + ay * ay
  const b2 = bx * bx + by * by
  const ux = (by * a2 - ay * b2) / d
  const uy = (ax * b2 - bx * a2) / d
  const center = [p1[0] + ux, p1[1] + uy, p1[2]]
  const radius = Math.hypot(p1[0] - center[0], p1[1] - center[1])
  if (!(radius > AXIS_DRAW_TOLERANCE) || !Number.isFinite(radius)) {
    return { ok: false, reason: t('struct.auto.70ccdc2de0') }
  }

  const start = axisAzimuth(center, p1)
  const middle = axisAzimuth(center, p2)
  const end = axisAzimuth(center, p3)
  if (![start, middle, end].every(Number.isFinite)) {
    return { ok: false, reason: t('struct.auto.ab4e0c9600') }
  }
  const forwardSweep = positiveSweep(start, end)
  const middleSweep = positiveSweep(start, middle)
  // 第二点落在"起点 → 终点"的逆时针扫角内时保持输入顺序；否则对调起止角，
  // 让弧经过第二点（两条互补弧合起来是整圆，必有一条经过它）。
  const forward = middleSweep > 1e-12 && middleSweep < forwardSweep - 1e-12
  return {
    ok: true,
    curve: {
      kind: 'arc',
      center,
      normal: [0, 0, 1],
      radius,
      startAngle: forward ? start : end,
      endAngle: forward ? end : start,
    },
  }
}

/** 圆弧是否三点弧变体。 */
export function isThreePointArc(state) {
  return (
    state !== null &&
    typeof state === 'object' &&
    state.mode === AXIS_DRAW_MODES.arc &&
    state.variant === AXIS_ARC_VARIANTS.threePoint
  )
}

/** 空闲态（模块级模板；每次返回新对象）。 */
export function createAxisDrawState() {
  return {
    mode: null,
    stage: AXIS_DRAW_STAGES.idle,
    /** 已接受的点（世界坐标，米），按输入顺序。 */
    points: [],
    /** 最近一次鼠标/文本预览点（不参与 commit）；没有时为 null。 */
    cursor: null,
    /** 多段线是否闭合（`close()` / `闭合` 选项）。 */
    closed: false,
    /**
     * 圆弧输入变体（`center-radius` / `three-point`）；非圆弧命令为 null。
     * 只在**落第一个点之前**允许切换，切了之后已收点序不清空（本来也没有）。
     */
    variant: null,
    /** 最近一次失败的可操作消息（下一次合法输入时清空）。 */
    error: null,
  }
}

function withCallbacks(state, callbacks) {
  return callbacks === undefined ? state : { ...state, callbacks }
}

/**
 * 进入轴线绘制。
 *
 * @param {{
 *   kind?: string,                 // 命令 id / 别名 / 绘制形态
 *   variant?: string,              // 圆弧变体：center-radius（默认）/ three-point
 *   onCommit?: (curve: object) => Promise<{ok:boolean, message?:string}> | {ok:boolean, message?:string},
 *   onCancel?: () => void,
 *   onPrompt?: (text: string) => void,
 * }} [options]
 * @returns {object} 状态机快照（未知 kind 返回 `mode:null` + `error`，不抛异常）
 */
export function beginAxisDraw(options = {}) {
  const source = options !== null && typeof options === 'object' ? options : {}
  const mode = axisDrawModeOf(source.kind)
  if (mode === null) {
    return {
      ...createAxisDrawState(),
      error: t('struct.auto.140885082d', { p0: String(source.kind ?? '') }).trim(),
    }
  }
  const callbacks =
    typeof source.onCommit === 'function' ||
    typeof source.onCancel === 'function' ||
    typeof source.onPrompt === 'function'
      ? {
          ...(typeof source.onCommit === 'function' ? { onCommit: source.onCommit } : {}),
          ...(typeof source.onCancel === 'function' ? { onCancel: source.onCancel } : {}),
          ...(typeof source.onPrompt === 'function' ? { onPrompt: source.onPrompt } : {}),
        }
      : undefined
  const variant =
    mode !== AXIS_DRAW_MODES.arc
      ? null
      : source.variant === AXIS_ARC_VARIANTS.threePoint
        ? AXIS_ARC_VARIANTS.threePoint
        : AXIS_ARC_VARIANTS.centerRadius
  return withCallbacks(
    {
      ...createAxisDrawState(),
      mode,
      variant,
      stage: AXIS_DRAW_STAGES.point,
    },
    callbacks,
  )
}

/** 是否处于绘制态。 */
export function isAxisDrawActive(state) {
  return state !== null && typeof state === 'object' && state.mode !== null
}

/** 状态机阶段的"下一步"提示（视口据此写提示条；不在这里拼长文案）。 */
export function axisDrawStep(state) {
  if (!isAxisDrawActive(state)) return null
  if (state.stage === AXIS_DRAW_STAGES.committing) return { key: 'committing', step: 0 }
  if (state.mode === AXIS_DRAW_MODES.arc) {
    const count = Array.isArray(state.points) ? state.points.length : 0
    if (isThreePointArc(state)) {
      if (count === 0) return { key: 'start', step: 1 }
      if (count === 1) return { key: 'second', step: 2 }
      return { key: 'end', step: 3 }
    }
    if (count === 0) return { key: 'center', step: 1 }
    if (count === 1) return { key: 'radius', step: 2 }
    if (count === 2) return { key: 'start-angle', step: 3 }
    return { key: 'end-angle', step: 4 }
  }
  const count = Array.isArray(state.points) ? state.points.length : 0
  if (state.mode === AXIS_DRAW_MODES.line) {
    return count === 0 ? { key: 'start', step: 1 } : { key: 'end', step: 2 }
  }
  return count === 0 ? { key: 'start', step: 1 } : { key: 'next', step: count + 1 }
}

/**
 * 圆弧半径（由第二点与圆心的距离得到）；未到第二步时 undefined。
 *
 * 三点弧没有"圆心"这一步，半径要等三个点齐了才有；落点过程中返回
 * undefined，预览走折线而不是整圆。
 */
export function axisArcRadius(state) {
  if (
    state === null ||
    typeof state !== 'object' ||
    state.mode !== AXIS_DRAW_MODES.arc ||
    isThreePointArc(state)
  ) {
    return undefined
  }
  const points = Array.isArray(state.points) ? state.points : []
  if (points.length < 2) return undefined
  const radius = axisDistance(points[0], points[1])
  return Number.isFinite(radius) && radius > 0 ? radius : undefined
}

/**
 * 点 → `GeoCurveShape`。
 *
 * - line → `{kind:'line', start, end}`
 * - polyline → `{kind:'polyline', vertices, closed}`（`bio-geo` 的字段名是
 *   `vertices`；`points` 不是契约字段，服务端会按 `axis-curve-invalid` 拒绝）
 * - arc（`center-radius`）→ `{kind:'arc', center, radius, startAngle, endAngle, normal:[0,0,1]}`
 * - arc（`three-point`）→ 同形状，圆心 / 半径 / 起止角由 {@link threePointArcCurve}
 *   从三个点求外接圆得到
 *
 * @param {string} mode
 * @param {readonly (readonly number[])[]} points
 * @param {boolean} [closed]
 * @param {string} [variant] 圆弧变体（缺省 center-radius，兼容旧调用）
 * @returns {object|undefined} 点数不足/畸形/三点共线时 undefined
 */
export function axisCurveFromPoints(mode, points, closed = false, variant = AXIS_ARC_VARIANTS.centerRadius) {
  const list = Array.isArray(points) ? points.map((point) => normalizeAxisPoint(point)) : []
  if (list.some((point) => point === undefined)) return undefined
  if (mode === AXIS_DRAW_MODES.line) {
    if (list.length < 2) return undefined
    return { kind: 'line', start: list[0], end: list[1] }
  }
  if (mode === AXIS_DRAW_MODES.polyline) {
    if (list.length < 2) return undefined
    return { kind: 'polyline', vertices: list, closed: closed === true }
  }
  if (mode === AXIS_DRAW_MODES.arc) {
    if (variant === AXIS_ARC_VARIANTS.threePoint) {
      if (list.length < 3) return undefined
      const result = threePointArcCurve(list.slice(0, 3))
      return result.ok ? result.curve : undefined
    }
    if (list.length < 4) return undefined
    const center = list[0]
    const radius = axisDistance(center, list[1])
    if (!(radius > AXIS_DRAW_TOLERANCE)) return undefined
    return {
      kind: 'arc',
      center,
      normal: [0, 0, 1],
      radius,
      startAngle: axisAzimuth(center, list[2]),
      endAngle: axisAzimuth(center, list[3]),
    }
  }
  return undefined
}

function stageForPointCount(mode, count, variant) {
  if (mode !== AXIS_DRAW_MODES.arc) return AXIS_DRAW_STAGES.point
  // 三点弧的每一步都是"再点一个点"，没有半径/角度这类独立阶段。
  if (variant === AXIS_ARC_VARIANTS.threePoint) return AXIS_DRAW_STAGES.point
  if (count <= 0) return AXIS_DRAW_STAGES.point
  if (count === 1) return AXIS_DRAW_STAGES.radius
  if (count === 2) return AXIS_DRAW_STAGES.startAngle
  return AXIS_DRAW_STAGES.endAngle
}

function reject(state, message) {
  return {
    state: { ...state, error: message },
    effect: { type: 'reject', message },
  }
}

function commitEffect(state, curve) {
  return {
    state: { ...state, stage: AXIS_DRAW_STAGES.committing, error: null, closed: curve.closed === true },
    effect: { type: 'commit', curve },
  }
}

/**
 * 收一个点。
 *
 * @returns {{state: object, effect: {type: string, [key:string]: unknown}}}
 *   `effect.type`：`add-point`（继续收点）/ `commit`（点已齐，曲线在 `effect.curve`）
 *   / `reject`（`effect.message` 是给提示条的原话）。
 */
export function addAxisPoint(state, point) {
  if (!isAxisDrawActive(state)) return { state, effect: { type: 'none' } }
  if (state.stage === AXIS_DRAW_STAGES.committing) {
    return { state, effect: { type: 'none' } }
  }
  const normalized = normalizeAxisPoint(point)
  if (normalized === undefined) return reject(state, t('struct.auto.fa9c72830e'))
  const points = Array.isArray(state.points) ? [...state.points] : []
  const mode = state.mode

  if (mode === AXIS_DRAW_MODES.line) {
    if (points.length === 0) {
      return {
        state: { ...state, points: [normalized], cursor: normalized, error: null },
        effect: { type: 'add-point', point: normalized, next: 'end' },
      }
    }
    if (axisDistance(points[0], normalized) <= AXIS_DRAW_TOLERANCE) {
      return reject(state, t('struct.auto.d567792df8'))
    }
    const next = [points[0], normalized]
    return commitEffect(
      { ...state, points: next, cursor: normalized },
      { kind: 'line', start: next[0], end: next[1] },
    )
  }

  if (mode === AXIS_DRAW_MODES.polyline) {
    const last = points[points.length - 1]
    if (last !== undefined && axisDistance(last, normalized) <= AXIS_DRAW_TOLERANCE) {
      return reject(state, t('struct.auto.77cf3fae30'))
    }
    const next = [...points, normalized]
    return {
      state: { ...state, points: next, cursor: normalized, error: null },
      effect: { type: 'add-point', point: normalized, next: 'continue' },
    }
  }

  // 三点弧：起点 → 弧上一点 → 终点（三点齐时求外接圆并提交）。
  if (isThreePointArc(state)) {
    if (points.some((existing) => axisDistance(existing, normalized) <= AXIS_DRAW_TOLERANCE)) {
      return reject(state, t('struct.auto.7c5c72823b'))
    }
    const next = [...points, normalized]
    if (next.length < 3) {
      return {
        state: {
          ...state,
          points: next,
          cursor: normalized,
          stage: AXIS_DRAW_STAGES.point,
          error: null,
        },
        effect: {
          type: 'add-point',
          point: normalized,
          next: next.length === 1 ? 'second' : 'end',
        },
      }
    }
    const result = threePointArcCurve(next)
    if (!result.ok) return reject(state, result.reason)
    return commitEffect({ ...state, points: next, cursor: normalized }, result.curve)
  }

  // 圆弧：center → radius → start-angle → end-angle。
  const center = points[0]
  if (center === undefined) {
    return {
      state: {
        ...state,
        points: [normalized],
        cursor: normalized,
        stage: AXIS_DRAW_STAGES.radius,
        error: null,
      },
      effect: { type: 'add-point', point: normalized, next: 'radius' },
    }
  }
  if (points.length === 1) {
    const radius = axisDistance(center, normalized)
    if (!(radius > AXIS_DRAW_TOLERANCE)) {
      return reject(state, t('struct.auto.87e34b27c4'))
    }
    return {
      state: {
        ...state,
        points: [center, normalized],
        cursor: normalized,
        stage: AXIS_DRAW_STAGES.startAngle,
        error: null,
      },
      effect: { type: 'add-point', point: normalized, next: 'start-angle' },
    }
  }
  if (points.length === 2) {
    if (axisDistance(center, normalized) <= AXIS_DRAW_TOLERANCE) {
      return reject(state, t('struct.auto.74b8f15432'))
    }
    return {
      state: {
        ...state,
        points: [...points, normalized],
        cursor: normalized,
        stage: AXIS_DRAW_STAGES.endAngle,
        error: null,
      },
      effect: { type: 'add-point', point: normalized, next: 'end-angle' },
    }
  }
  if (axisDistance(center, normalized) <= AXIS_DRAW_TOLERANCE) {
    return reject(state, t('struct.auto.d406353884'))
  }
  const next = [...points, normalized]
  const curve = axisCurveFromPoints(mode, next, false)
  if (curve === undefined) return reject(state, t('struct.auto.f15eef2546'))
  return commitEffect({ ...state, points: next, cursor: normalized }, curve)
}

/** 预览点（鼠标移动）；不改变点序，只更新 cursor。 */
export function moveAxisCursor(state, point) {
  if (!isAxisDrawActive(state) || state.stage === AXIS_DRAW_STAGES.committing) return state
  const normalized = normalizeAxisPoint(point)
  if (normalized === undefined) return state
  return { ...state, cursor: normalized }
}

/**
 * 撤回上一个点。
 *
 * @returns {{state: object, effect: {type: string, [key:string]: unknown}}}
 */
export function undoAxisPoint(state) {
  if (!isAxisDrawActive(state)) return { state, effect: { type: 'none' } }
  if (state.stage === AXIS_DRAW_STAGES.committing) {
    return reject(state, t('struct.auto.dc33ac94ef'))
  }
  const points = Array.isArray(state.points) ? [...state.points] : []
  if (points.length === 0) return reject(state, t('struct.auto.28dd96657e'))
  points.pop()
  return {
    state: {
      ...state,
      points,
      closed: false,
      error: null,
      stage: stageForPointCount(state.mode, points.length, state.variant),
      cursor: points[points.length - 1] ?? null,
    },
    effect: { type: 'undo-point', remaining: points.length },
  }
}

/**
 * 结束命令（Enter / `完成`）。
 *
 * 直线在第二点已经自动 commit，走到这里说明是"提交失败后的重试"；多段线在
 * 收到 ≥2 点时提交；圆弧（center-radius）在四点齐时提交、三点弧在三点齐时
 * 提交（不齐则给出还缺什么）。
 */
export function finishAxisDraw(state) {
  if (!isAxisDrawActive(state)) return { state, effect: { type: 'none' } }
  if (state.stage === AXIS_DRAW_STAGES.committing) {
    return { state, effect: { type: 'none' } }
  }
  const points = Array.isArray(state.points) ? state.points : []
  if (state.mode === AXIS_DRAW_MODES.line) {
    if (points.length < 2) return reject(state, t('struct.auto.8fcb688a49'))
    const curve = axisCurveFromPoints(state.mode, points, false)
    if (curve === undefined) return reject(state, t('struct.auto.d9d2b5e17d'))
    return commitEffect(state, curve)
  }
  if (state.mode === AXIS_DRAW_MODES.polyline) {
    if (points.length < 2) return reject(state, t('struct.auto.5f16e3908c'))
    const curve = axisCurveFromPoints(state.mode, points, state.closed === true)
    if (curve === undefined) return reject(state, t('struct.auto.7ddd644772'))
    return commitEffect(state, curve)
  }
  if (isThreePointArc(state)) {
    if (points.length < 3) {
      return reject(state, t('struct.auto.23ca5178cb'))
    }
    const result = threePointArcCurve(points.slice(0, 3))
    if (!result.ok) return reject(state, result.reason)
    return commitEffect(state, result.curve)
  }
  if (points.length < 4) {
    return reject(state, t('struct.auto.a1fe1d32e3'))
  }
  const curve = axisCurveFromPoints(state.mode, points, false)
  if (curve === undefined) return reject(state, t('struct.auto.b8e8039917'))
  return commitEffect(state, curve)
}

/** 闭合多段线（`闭合` 选项）；不足三点拒绝。 */
export function closeAxisPolyline(state) {
  if (!isAxisDrawActive(state) || state.mode !== AXIS_DRAW_MODES.polyline) {
    return { state, effect: { type: 'none' } }
  }
  if (state.stage === AXIS_DRAW_STAGES.committing) return { state, effect: { type: 'none' } }
  const points = Array.isArray(state.points) ? state.points : []
  if (points.length < 3) {
    return reject(state, t('struct.auto.a9018c4976'))
  }
  const curve = axisCurveFromPoints(state.mode, points, true)
  if (curve === undefined) return reject(state, t('struct.auto.7ddd644772'))
  return commitEffect({ ...state, closed: true }, curve)
}

/** 取消整个绘制会话（Esc / 右键 / `取消`）。 */
export function cancelAxisDraw(state) {
  const callbacks = state !== null && typeof state === 'object' ? state.callbacks : undefined
  const effect = { type: 'cancel' }
  const next = withCallbacks(createAxisDrawState(), callbacks)
  return { state: next, effect }
}

/**
 * 写入失败：**保留已输入点**，只记错误并退回可继续/可重试的阶段。
 *
 * 直线/多段线/圆弧都退回 `point`（`finishAxisDraw` 会按点数重新提交）；
 * `commit` 失败后同一个曲线不会再被重复提交，除非用户按 Enter 或再点一次。
 */
export function failAxisDraw(state, message) {
  if (!isAxisDrawActive(state)) return state
  const text =
    typeof message === 'string' && message.trim() !== '' ? message.trim() : t('struct.auto.0aa6577b39')
  return {
    ...state,
    stage: AXIS_DRAW_STAGES.point,
    error: text,
  }
}

/** 清掉错误（用户继续操作时）。 */
export function clearAxisError(state) {
  if (!isAxisDrawActive(state) || state.error === null) return state
  return { ...state, error: null }
}

/**
 * 橡皮筋预览几何（不含 DOM / three）。
 *
 * - 直线/多段线：已收点 + 当前光标点，一条折线；
 * - 圆弧（center-radius）：圆心/半径已知时给出整圆采样（视口画成 LineLoop），
 *   另给圆心→光标的射线（角度输入时提示方向）；
 * - 圆弧（three-point）：三个点齐之前圆心未知，预览与直线一样是已收点 + 光标的
 *   折线（`kind` 是 `axis-arc-three-point`，视口据此走折线分支）。
 *
 * @returns {{
 *   kind: string,
 *   strip: number[][],
 *   circle?: number[][],
 *   rays?: number[][][],
 * }|undefined}
 */
export function axisDrawPreview(state) {
  if (!isAxisDrawActive(state) || state.stage === AXIS_DRAW_STAGES.committing) return undefined
  const points = Array.isArray(state.points) ? state.points.map((point) => [...point]) : []
  const cursor = normalizeAxisPoint(state.cursor)
  if (isThreePointArc(state)) {
    const strip = [...points]
    if (cursor !== undefined) {
      const last = strip[strip.length - 1]
      if (last === undefined || axisDistance(last, cursor) > AXIS_DRAW_TOLERANCE) strip.push(cursor)
    }
    if (strip.length === 0) return undefined
    return { kind: 'axis-arc-three-point', strip, points: strip }
  }
  if (state.mode === AXIS_DRAW_MODES.arc) {
    const center = points[0]
    const radius = axisArcRadius(state)
    const circle = []
    if (center !== undefined && radius !== undefined) {
      const segments = 64
      for (let index = 0; index <= segments; index += 1) {
        const angle = (index / segments) * Math.PI * 2
        circle.push([
          center[0] + radius * Math.cos(angle),
          center[1] + radius * Math.sin(angle),
          center[2],
        ])
      }
    }
    const rays = []
    if (center !== undefined) {
      for (const point of points.slice(1)) rays.push([[...center], [...point]])
      if (cursor !== undefined && circle.length > 0) rays.push([[...center], [...cursor]])
    }
    if (circle.length === 0 && rays.length === 0) return undefined
    return { kind: 'arc', strip: [], circle, rays }
  }
  const strip = [...points]
  if (cursor !== undefined) {
    const last = strip[strip.length - 1]
    if (last === undefined || axisDistance(last, cursor) > AXIS_DRAW_TOLERANCE) strip.push(cursor)
  }
  if (strip.length === 0) return undefined
  return { kind: state.mode, strip, points: strip }
}

/* ─────────────────────────── 文本坐标解析 ─────────────────────────── */

const NUMBER = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?`

function finiteNumber(text) {
  const value = Number(text)
  return Number.isFinite(value) ? value : undefined
}

/** 原点/起点上下文：`from` 是上一点，`direction` 是单位方向（直接距离用）。 */
function contextOf(context) {
  const source = context !== null && typeof context === 'object' ? context : {}
  const from = normalizeAxisPoint(source.from) ?? normalizeAxisPoint(source.lastPoint)
  const direction = normalizeAxisPoint(source.direction)
  let unitDirection
  if (direction !== undefined) {
    const length = Math.hypot(direction[0], direction[1], direction[2])
    if (length > AXIS_DRAW_TOLERANCE) {
      unitDirection = [direction[0] / length, direction[1] / length, direction[2] / length]
    }
  }
  const z =
    typeof source.z === 'number' && Number.isFinite(source.z)
      ? source.z
      : from === undefined
        ? 0
        : from[2]
  return { from, direction: unitDirection, z }
}

function parseFailure(reason) {
  return { ok: false, reason }
}

/**
 * 解析一行坐标文本。
 *
 * 支持（空白会被去掉；逗号兼容全角 `，`）：
 *  - 绝对：`x,y` / `x,y,z`（米；2 分量用上下文 z）
 *  - 相对：`@dx,dy` / `@dx,dy,dz`（相对上一点）
 *  - 极坐标：`距离<角度`（角度为**度**，从 +X 逆时针，在上一点的 XY 平面内）
 *  - 直接距离：纯数字（需要 `context.direction`；没有方向时给出可操作原因）
 *
 * @param {string} token
 * @param {{from?: number[], direction?: number[], z?: number}} [context]
 * @returns {{ok: true, point: number[], kind: string} | {ok: false, reason: string}}
 */
export function parseAxisAlignment(token, context = {}) {
  const raw = typeof token === 'string' ? token.trim() : ''
  if (raw === '') return parseFailure(t('struct.auto.6cb7603adb'))
  const text = raw.replace(/\s+/gu, '').replace(/，/gu, ',')
  const { from, direction, z } = contextOf(context)

  // 相对坐标
  if (text.startsWith('@')) {
    const body = text.slice(1)
    const parts = body.split(',')
    if (parts.length !== 2 && parts.length !== 3) {
      return parseFailure(t('struct.auto.add2619770'))
    }
    if (from === undefined) return parseFailure(t('struct.auto.6d070da523'))
    const deltas = parts.map((part) => finiteNumber(part))
    if (deltas.some((value) => value === undefined)) {
      return parseFailure(t('struct.auto.b399f5c12b'))
    }
    const delta = deltas
    return {
      ok: true,
      kind: 'relative',
      point: [from[0] + delta[0], from[1] + delta[1], from[2] + (delta[2] ?? 0)],
    }
  }

  // 极坐标：距离<角度（也接受全角＜）
  const polar = /^(.+?)[<＜](.+)$/u.exec(text)
  if (polar === null && /[<＜]/u.test(text)) {
    return parseFailure(t('struct.auto.9222ad3535'))
  }
  if (polar !== null) {
    const distance = finiteNumber(polar[1])
    const angleDegrees = finiteNumber(polar[2])
    if (distance === undefined || angleDegrees === undefined) {
      return parseFailure(t('struct.auto.9222ad3535'))
    }
    if (!(distance > 0)) return parseFailure(t('struct.auto.6c9a521f3f'))
    if (from === undefined) return parseFailure(t('struct.auto.81b666a791'))
    const radians = (angleDegrees * Math.PI) / 180
    return {
      ok: true,
      kind: 'polar',
      point: [
        from[0] + distance * Math.cos(radians),
        from[1] + distance * Math.sin(radians),
        from[2],
      ],
    }
  }

  // 直接距离
  if (!text.includes(',')) {
    const distance = finiteNumber(text)
    if (distance === undefined) {
      return parseFailure(t('struct.auto.5924407ba0', { p0: raw }))
    }
    if (distance === 0) return parseFailure(t('struct.auto.af8b4e69bf'))
    if (from === undefined) return parseFailure(t('struct.auto.7ca24fd29a'))
    if (direction === undefined) {
      return parseFailure(t('struct.auto.29c4889258'))
    }
    return {
      ok: true,
      kind: 'distance',
      point: [
        from[0] + direction[0] * distance,
        from[1] + direction[1] * distance,
        from[2] + direction[2] * distance,
      ],
    }
  }

  // 绝对坐标
  const parts = text.split(',')
  if (parts.length !== 2 && parts.length !== 3) {
    return parseFailure(t('struct.auto.b50f60a42e'))
  }
  const values = parts.map((part) => finiteNumber(part))
  if (values.some((value) => value === undefined)) {
    return parseFailure(t('struct.auto.e66cb4dd10'))
  }
  return {
    ok: true,
    kind: 'absolute',
    point: [values[0], values[1], values[2] ?? z],
  }
}

/* ─────────────────────────── 命令关键字 ─────────────────────────── */

const KEYWORDS = Object.freeze({
  闭合: 'close',
  close: 'close',
  c: 'close',
  放弃上一点: 'undo',
  放弃: 'undo',
  undo: 'undo',
  u: 'undo',
  完成: 'finish',
  finish: 'finish',
  done: 'finish',
  全部: 'all',
  all: 'all',
  取消: 'cancel',
  cancel: 'cancel',
  // 圆弧变体（只在 AXA 绘制态、落第一个点之前有效；`3` 不单列，避免和直接
  // 距离输入抢同一行文本）。
  '3p': 'three-point',
  '三点弧': 'three-point',
  '三点': 'three-point',
})

/** 命令输入里的选项关键字；不是关键字返回 null。 */
export function parseAxisKeyword(token) {
  if (typeof token !== 'string') return null
  const key = token.trim().toLowerCase()
  if (key === '') return null
  return KEYWORDS[key] ?? null
}
