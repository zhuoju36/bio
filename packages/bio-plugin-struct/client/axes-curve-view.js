import { t } from './i18n.js'
/**
 * 「编辑轴网」对话框的**只读曲线视图**纯函数（无 DOM、无 i18n、无网络）。
 *
 * 背景：NURBS / 复合曲线（polycurve）在对话框里**不提供参数编辑**，但用户仍
 * 需要看到"这条曲线到底是什么"——次数、控制点、节点、权重、周期性。本模块
 * 把 `GET /api/struct/axes` 返回的原始 `curve` 折成可直接渲染的摘要，避免
 * DOM 层散落字段判据。
 *
 * ## 为什么自成一模块
 *
 *  - 可单测：坏数据只返回 `{ error }`，**不抛**；对话框拿到 error 时退回只读
 *    JSON，而不是炸掉整个窗口；
 *  - 不碰 i18n 词条：`messages.js` 由并行任务持有，本模块只产出**数据**与
 *    渲染标签常量（`AXES_CURVE_VIEW_LABELS`），不注册 catalog；
 *  - 与 `curveToForm` 的分工：后者负责"可编辑曲线的输入框字符串"，本模块只
 *    负责"只读展示"；可编辑 kind 的现有表单行为不经过这里。
 *
 * ## 截断口径（单表上限 200）
 *
 * 控制点 / 节点 / 权重**各自**独立计数与截断，都只给**前 200 个**，并同时
 * 返回总数与 `*Truncated` 标志，由对话框注明「仅显示前 200 …（共 N …））。
 * 不在对话框里分页：只读参数表的目的是核对数据，不是浏览大数据。
 *
 * ## 容错口径
 *
 * 只做**展示所需**的判据：缺对象 / kind 非字符串 / 必需字段缺失 / 数值非有限
 * / 权重与点数不等长 / 复合曲线套复合曲线 → `{ error }`。几何是否真正合法
 * （节点口径、degree 上限、periodic 重数等）仍由服务端 `validateAxes` 判定，
 * 这里不复制一份会漂移的完整校验器。2 分量控制点视为老数据，z 按 0 展示。
 */

/** 只读视图单列表的显示上限（控制点 / 节点 / 权重各自独立计数）。 */
export const AXES_CURVE_VIEW_LIMIT = 200

/**
 * 只读视图的界面标签。
 *
 * 为什么不走 `t()`：本轮边界明确禁止改 `messages.js`（并行任务在改），而
 * `t()` 没有"调用点兜底文案"参数；把标签集中在这里，等词条任务合并后再
 * 一次性搬进 catalog 即可，不必改渲染逻辑。
 */
export const AXES_CURVE_VIEW_LABELS = Object.freeze({
  get readonlyHint() { return t('struct.auto.7510b2a256') },
  get tableIndex() { return t('struct.auto.01ff78e670') },
  tableX: 'x',
  tableY: 'y',
  tableZ: 'z',
  tableW: 'w',
  degree: 'degree',
  get controlPoint() { return t('struct.auto.4d99f0105c') },
  get knot() { return t('struct.auto.1a5ae7b3b0') },
  get weight() { return t('struct.auto.9a05a2ccb2') },
  periodic: 'periodic',
  closed: 'closed',
  get continuity() { return t('struct.auto.db08bf12ee') },
  get segmentCount() { return t('struct.auto.7ba36ee97c') },
  get yes() { return t('struct.auto.4984a26ccf') },
  get no() { return t('struct.auto.2de7a543d9') },
  get none() { return t('struct.auto.de7d7c172b') },
  get noWeights() { return t('struct.auto.2ca3c7e5ed') },
  get knotsBlock() { return t('struct.auto.fd19379f8e') },
  get weightsBlock() { return t('struct.auto.8195cace38') },
  pointsTruncated: (shown, total) => t('struct.auto.f26cc333ad', { p0: shown, p1: total }),
  knotsTruncated: (shown, total) => t('struct.auto.7bed7c3978', { p0: shown, p1: total }),
  weightsTruncated: (shown, total) => t('struct.auto.df24c6a1b9', { p0: shown, p1: total }),
  segment: (index) => t('struct.auto.dbf1cf45d0', { p0: Number(index) + 1 }),
  get expand() { return t('struct.auto.0ec62f506b') },
  get collapse() { return t('struct.auto.71c959d680') },
  get segmentNoTable() { return t('struct.auto.f861453305') },
  segmentError: (message) => t('struct.auto.2ab98133a8', { p0: message }),
  describeFailed: (message) => t('struct.auto.5fa7bb4de9', { p0: message }),
})

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 安全写出未知值：模板串对畸形对象（BigInt / 循环引用）可能抛。 */
function describeValue(value) {
  if (value === undefined) return 'undefined'
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用：退回类型名。
  }
  return `<${typeof value}>`
}

/** 调用点可以限一个更小的上限，但不会超过模块口径，且至少 1。 */
function clampLimit(value) {
  if (!Number.isInteger(value) || value < 1) return AXES_CURVE_VIEW_LIMIT
  return Math.min(value, AXES_CURVE_VIEW_LIMIT)
}

/**
 * 控制点 / 顶点 → `{x, y, z}`。
 *
 * 接受 2 分量（老数据按 z = 0 展示）或 3 分量；其余长度与任何非有限分量都拒绝。
 */
function pointOf(value) {
  if (!Array.isArray(value)) return null
  if (value.length !== 2 && value.length !== 3) return null
  const x = value[0]
  const y = value[1]
  const z = value.length === 3 ? value[2] : 0
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) return null
  return { x, y, z }
}

function samePoint(left, right) {
  if (left === null || right === null) return false
  return (
    Math.abs(left.x - right.x) <= 1e-9 &&
    Math.abs(left.y - right.y) <= 1e-9 &&
    Math.abs(left.z - right.z) <= 1e-9
  )
}

/** 只取前 `limit` 个，同时保留总数与截断标志。 */
function take(list, limit) {
  if (list.length <= limit) {
    return { items: [...list], truncated: false, total: list.length }
  }
  return { items: list.slice(0, limit), truncated: true, total: list.length }
}

/** `parameterization.domain`（合法的 `[from, to]`，from < to）或 `null`。 */
function parameterizationDomain(curve) {
  const domain = curve?.parameterization?.domain
  if (
    Array.isArray(domain) &&
    domain.length === 2 &&
    isFiniteNumber(domain[0]) &&
    isFiniteNumber(domain[1]) &&
    domain[0] < domain[1]
  ) {
    return [domain[0], domain[1]]
  }
  return null
}

/**
 * 曲线自然参数域（文档口径，见 `GeoParameterization` 注释）：
 * line / polyline `[0, 1]`；arc / ellipse 起止角；nurbs 取首末节点。
 */
function naturalDomain(curve) {
  const explicit = parameterizationDomain(curve)
  if (explicit !== null) return explicit
  const kind = curve?.kind
  if (kind === 'line' || kind === 'polyline') return [0, 1]
  if (
    (kind === 'arc' || kind === 'ellipse') &&
    isFiniteNumber(curve.startAngle) &&
    isFiniteNumber(curve.endAngle) &&
    curve.startAngle < curve.endAngle
  ) {
    return [curve.startAngle, curve.endAngle]
  }
  if (kind === 'nurbs-curve' && Array.isArray(curve.knots) && curve.knots.length >= 2) {
    const first = curve.knots[0]
    const last = curve.knots[curve.knots.length - 1]
    if (isFiniteNumber(first) && isFiniteNumber(last) && first < last) return [first, last]
  }
  return null
}

/* ─────────────────────────── 可编辑曲线的简短摘要 ─────────────────────────── */

function describeLine(curve) {
  const start = pointOf(curve.start)
  if (start === null) return { error: t('struct.auto.a5096f8299') }
  const end = pointOf(curve.end)
  if (end === null) return { error: t('struct.auto.5e81f2ab48') }
  return {
    kind: 'line',
    start,
    end,
    controlPointCount: 2,
    domain: naturalDomain(curve),
  }
}

function describeArc(curve) {
  const center = pointOf(curve.center)
  if (center === null) return { error: t('struct.auto.40d848c597') }
  const radius = curve.radius
  if (!isFiniteNumber(radius)) return { error: t('struct.auto.3ebcd78610', { p0: describeValue(radius) }) }
  const startAngle = curve.startAngle
  const endAngle = curve.endAngle
  if (!isFiniteNumber(startAngle) || !isFiniteNumber(endAngle)) {
    return { error: t('struct.auto.c6037e760d') }
  }
  return {
    kind: 'arc',
    center,
    radius,
    startAngle,
    endAngle,
    controlPointCount: null,
    domain: naturalDomain(curve),
  }
}

function describeEllipse(curve) {
  const center = pointOf(curve.center)
  if (center === null) return { error: t('struct.auto.909ff7f48a') }
  const majorRadius = curve.majorRadius
  const minorRadius = curve.minorRadius
  if (!isFiniteNumber(majorRadius) || !isFiniteNumber(minorRadius)) {
    return { error: t('struct.auto.7c6da2a6a4') }
  }
  return {
    kind: 'ellipse',
    center,
    majorRadius,
    minorRadius,
    controlPointCount: null,
    domain: naturalDomain(curve),
  }
}

function describePolyline(curve) {
  const vertices = curve.vertices
  if (!Array.isArray(vertices) || vertices.length === 0) {
    return { error: t('struct.auto.4af5bbe871') }
  }
  for (const [index, vertex] of vertices.entries()) {
    if (pointOf(vertex) === null) {
      return { error: t('struct.auto.8a13e6d88b', { p0: index }) }
    }
  }
  if (curve.closed !== undefined && typeof curve.closed !== 'boolean') {
    return { error: t('struct.auto.6702ba0417') }
  }
  return {
    kind: 'polyline',
    vertexCount: vertices.length,
    controlPointCount: vertices.length,
    closed: curve.closed === true,
    domain: naturalDomain(curve),
  }
}

/* ─────────────────────────────── NURBS ─────────────────────────────── */

function describeNurbs(curve, limit) {
  const degree = curve.degree
  if (!Number.isInteger(degree) || degree < 1) {
    return { error: t('struct.auto.16506ccb46', { p0: describeValue(degree) }) }
  }

  const rawPoints = curve.controlPoints
  if (!Array.isArray(rawPoints) || rawPoints.length === 0) {
    return { error: t('struct.auto.60897f7fa0') }
  }
  const points = []
  for (const [index, raw] of rawPoints.entries()) {
    const point = pointOf(raw)
    if (point === null) {
      return { error: t('struct.auto.a4fcc5bedf', { p0: index }) }
    }
    points.push(point)
  }

  const rawKnots = curve.knots
  if (!Array.isArray(rawKnots) || rawKnots.length < 2) {
    return { error: t('struct.auto.845ed0fd2b') }
  }
  const knots = []
  for (const [index, knot] of rawKnots.entries()) {
    if (!isFiniteNumber(knot)) {
      return { error: t('struct.auto.2ccbe2d190', { p0: index, p1: describeValue(knot) }) }
    }
    knots.push(knot)
  }

  // 节点重数不展示，但它在文档里是必需字段；坏值让参数表整体报错，避免
  // "看起来正常、实际口径不成立"的只读表。
  if (curve.multiplicities !== undefined) {
    const multiplicities = curve.multiplicities
    const valid =
      Array.isArray(multiplicities) &&
      multiplicities.every((value) => Number.isInteger(value) && value >= 1) &&
      multiplicities.length === knots.length
    if (!valid) {
      return { error: t('struct.auto.106bedd566') }
    }
  }

  let weights = null
  if (curve.weights !== undefined) {
    if (!Array.isArray(curve.weights)) {
      return { error: t('struct.auto.96efd7cef0') }
    }
    if (curve.weights.length !== points.length) {
      return {
        error: t('struct.auto.3a14db587d', { p0: curve.weights.length, p1: points.length }),
      }
    }
    weights = []
    for (const [index, weight] of curve.weights.entries()) {
      if (!isFiniteNumber(weight)) {
        return { error: t('struct.auto.00939cb0ba', { p0: index, p1: describeValue(weight) }) }
      }
      weights.push(weight)
    }
  }

  let periodic = false
  if (curve.periodic !== undefined) {
    if (typeof curve.periodic !== 'boolean') {
      return { error: t('struct.auto.15102c0001', { p0: describeValue(curve.periodic) }) }
    }
    periodic = curve.periodic
  }

  const closed =
    periodic || (points.length > 1 && samePoint(points[0], points[points.length - 1]))

  const shownPoints = take(points, limit)
  const shownKnots = take(knots, limit)
  const shownWeights = weights === null ? null : take(weights, limit)

  const controlPoints = shownPoints.items.map((point, index) =>
    weights === null
      ? point
      : { ...point, w: weights[index] },
  )

  const result = {
    kind: 'nurbs-curve',
    degree,
    controlPointCount: points.length,
    shownControlPointCount: shownPoints.items.length,
    controlPointsTruncated: shownPoints.truncated,
    controlPoints,
    knotCount: knots.length,
    shownKnotCount: shownKnots.items.length,
    knotsTruncated: shownKnots.truncated,
    knots: shownKnots.items,
    hasWeights: weights !== null,
    periodic,
    closed,
  }
  if (shownWeights !== null) {
    result.weightCount = weights.length
    result.shownWeightCount = shownWeights.items.length
    result.weightsTruncated = shownWeights.truncated
    result.weights = shownWeights.items
  }
  return result
}

/* ────────────────────────────── polycurve ────────────────────────────── */

/** 复合曲线第 `index` 段的参数域：显式 `segmentDomains` 优先，其次自然域。 */
function segmentDomainAt(curve, index, segment) {
  const domains = curve.segmentDomains
  if (Array.isArray(domains) && Array.isArray(domains[index])) {
    const domain = domains[index]
    if (
      domain.length === 2 &&
      isFiniteNumber(domain[0]) &&
      isFiniteNumber(domain[1]) &&
      domain[0] < domain[1]
    ) {
      return [domain[0], domain[1]]
    }
  }
  return naturalDomain(segment)
}

function describePolycurve(curve, limit) {
  const segments = curve.segments
  if (!Array.isArray(segments) || segments.length === 0) {
    return { error: t('struct.auto.45a916fb98') }
  }
  if (curve.continuity !== undefined && curve.continuity !== 'g0' && curve.continuity !== 'g1') {
    return {
      error: t('struct.auto.3f539ff0f6', { p0: describeValue(curve.continuity) }),
    }
  }
  if (curve.closed !== undefined && typeof curve.closed !== 'boolean') {
    return { error: t('struct.auto.f19977440f') }
  }
  if (curve.segmentDomains !== undefined) {
    const domains = curve.segmentDomains
    if (!Array.isArray(domains) || domains.length !== segments.length) {
      return { error: t('struct.auto.575877f4db') }
    }
    for (const [index, domain] of domains.entries()) {
      const valid =
        Array.isArray(domain) &&
        domain.length === 2 &&
        isFiniteNumber(domain[0]) &&
        isFiniteNumber(domain[1]) &&
        domain[0] < domain[1]
      if (!valid) {
        return { error: t('struct.auto.3512d5884a', { p0: index }) }
      }
    }
  }

  const summaries = []
  for (const [index, segment] of segments.entries()) {
    if (!isRecord(segment)) {
      return { error: t('struct.auto.8e420e0bba', { p0: index }) }
    }
    if (segment.kind === 'polycurve') {
      return { error: t('struct.auto.48b8c952ac', { p0: index }) }
    }
    // 复用同一份判据：只取摘要所需的头部，limit=1 避免为摘要展开全部点。
    const detail = describeCurve(segment, { limit: 1 })
    if (detail.error !== undefined) {
      return { error: `polycurve.segments[${index}].${detail.error}` }
    }
    summaries.push({
      index,
      kind: detail.kind,
      degree: detail.kind === 'nurbs-curve' ? detail.degree : null,
      controlPointCount:
        typeof detail.controlPointCount === 'number' ? detail.controlPointCount : null,
      domain: segmentDomainAt(curve, index, segment),
    })
  }

  return {
    kind: 'polycurve',
    segmentCount: segments.length,
    continuity: typeof curve.continuity === 'string' ? curve.continuity : null,
    closed: curve.closed === true,
    segments: summaries,
  }
}

/* ─────────────────────────────── 入口 ─────────────────────────────── */

/**
 * 曲线 → 只读视图描述（纯函数，坏数据返回 `{ error }`，不抛）。
 *
 * - `nurbs-curve`：`{ kind, degree, controlPointCount, controlPoints, knotCount,
 *   knots, hasWeights, weights?, periodic, closed, …截断元数据 }`；
 *   控制点带 `w` 当且仅当文档给出 weights。
 * - `polycurve`：`{ kind, segmentCount, continuity, closed, segments }`，
 *   每段只有 `{ index, kind, degree, controlPointCount, domain }` 数字摘要；
 *   展开单段用 `describeCurveSegment(curve, index)`。
 * - `line` / `arc` / `ellipse` / `polyline`：简短摘要（供对话框其它分支复用，
 *   不改变现有可编辑表单）。
 *
 * @param {unknown} curve 文档里的原始曲线
 * @param {{ limit?: number }} [options] 单列表显示上限（≤200，默认 200）
 * @returns {object} 描述对象或 `{ error: string }`
 */
export function describeCurve(curve, options = {}) {
  const limit = clampLimit(options !== null && typeof options === 'object' ? options.limit : undefined)
  if (!isRecord(curve)) return { error: t('struct.auto.71e60dffdc') }
  const kind = curve.kind
  if (typeof kind !== 'string' || kind === '') {
    return { error: t('struct.auto.2e1c663c66') }
  }
  if (kind === 'nurbs-curve') return describeNurbs(curve, limit)
  if (kind === 'polycurve') return describePolycurve(curve, limit)
  if (kind === 'line') return describeLine(curve)
  if (kind === 'arc') return describeArc(curve)
  if (kind === 'ellipse') return describeEllipse(curve)
  if (kind === 'polyline') return describePolyline(curve)
  return { error: t('struct.auto.1f98209f3a', { p0: kind }) }
}

/**
 * 展开复合曲线的一段（`describeCurve` 的便捷入口，仍返回 error 而非抛）。
 *
 * @param {unknown} curve `polycurve` 原始曲线
 * @param {number} index 段序号（0 起）
 * @param {{ limit?: number }} [options]
 * @returns {object}
 */
export function describeCurveSegment(curve, index, options = {}) {
  if (!isRecord(curve) || curve.kind !== 'polycurve') {
    return { error: t('struct.auto.55748bbaea') }
  }
  const segments = curve.segments
  if (!Array.isArray(segments)) return { error: t('struct.auto.b6fa6872bd') }
  if (!Number.isInteger(index) || index < 0 || index >= segments.length) {
    return { error: t('struct.auto.298b40ef0b', { p0: describeValue(index) }) }
  }
  return describeCurve(segments[index], options)
}
