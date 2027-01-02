/**
 * 注释对象（P216 文档层）的**客户端纯函数层**：解析 / 显示文字 / 绘制线段 /
 * 只读测量。不 import three、不碰 DOM，Node 单测可以直接断言。
 *
 * 文档只保存引用与标注参数（见 `packages/bio-geo/src/types.ts` 的
 * `GeoAnnotationDef`），所以这里每次调用都从引用点重新解析——移动被引用点后，
 * 测量值、尺寸线、文字锚点自动跟随，不需要缓存，也不写文档。
 *
 * 与 `packages/bio-geo/src/query.ts` 的 `resolveAnnotation` 保持同一口径
 * （测量值、dimensionLine、precision 缺省 3、textOverride 优先）；客户端是
 * 纯 JS、不能直接 import bio-geo 的 TS 源，所以按既有曲线采样的做法复制一份
 * 并在 `geo-annotation.test.js` 里钉住数值。
 */

/** 注释对象族：四个 kind 共用 `an-` 前缀与计数器。 */
import { t } from './i18n.js'
export const GEO_ANNOTATION_KINDS = Object.freeze([
  'linear-dimension',
  'text',
  'leader',
  'level',
])

/** 注释类型 → 中文名（列表/属性面板/状态栏共用）。 */
export const GEO_ANNOTATION_LABELS = Object.freeze({
  get 'linear-dimension'() { return t('cad3d.dialog.linear-dimension') },
  get text() { return t('cad3d.ribbon.group.annotate-text') },
  get leader() { return t('cad3d.dialog.leader') },
  get level() { return t('cad3d.dialog.elevation') },
})

/** 文档 kind 是否是注释对象。 */
export function isAnnotationKind(kind) {
  return GEO_ANNOTATION_KINDS.includes(kind)
}

/** 缺省小数位（与文档层 `GEO_ANNOTATION_DEFAULT_PRECISION` 同值）。 */
export const GEO_ANNOTATION_DEFAULT_PRECISION = 3

/** precision 合法范围 0..6（与文档层写闸门同一口径）。 */
export const GEO_ANNOTATION_MAX_PRECISION = 6

/** 文字/引线文本与 textOverride 的长度上限。 */
export const GEO_ANNOTATION_MAX_TEXT_LENGTH = 512

/** 尺寸短斜线/标高三角/引线端点十字的世界尺寸（米）：MVP 固定值。 */
const ANNOTATION_MARKER_SIZE = 0.18

/** 引线末点相对标签的抬升比例（按字高）。 */
const LEADER_LABEL_LIFT = 0.7

/** 只读测量的三种 kind。 */
export const GEO_MEASUREMENT_KINDS = Object.freeze(['distance', 'angle', 'area'])

/** 测量类型 → 中文名。 */
export const GEO_MEASUREMENT_LABELS = Object.freeze({
  get distance() { return t('cad3d.command.annotate.measure-distance.title') },
  get angle() { return t('cad3d.panel.angle') },
  get area() { return t('cad3d.panel.area') },
})

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function isVec3(value) {
  return (
    Array.isArray(value) &&
    value.length >= 3 &&
    isFiniteNumber(value[0]) &&
    isFiniteNumber(value[1]) &&
    isFiniteNumber(value[2])
  )
}

function vec(value) {
  return isVec3(value) ? [value[0], value[1], value[2]] : undefined
}

function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function subtract(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function scale(a, factor) {
  return [a[0] * factor, a[1] * factor, a[2] * factor]
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function magnitude(a) {
  return Math.hypot(a[0], a[1], a[2])
}

function normalize(a) {
  const length = magnitude(a)
  return length > 1e-12 ? scale(a, 1 / length) : null
}

/** 固定小数位，消掉 `-0.000`（与 geo-model 的 formatNumber 同口径）。 */
export function formatAnnotationNumber(value, digits = GEO_ANNOTATION_DEFAULT_PRECISION) {
  if (!isFiniteNumber(value)) return '—'
  const places = Number.isInteger(digits) && digits >= 0 && digits <= 6 ? digits : 3
  const text = value.toFixed(places)
  return text === `-${(0).toFixed(places)}` ? (0).toFixed(places) : text
}

/** 解析文档里的一个点引用；引用缺失/坏字段返回 undefined（坏文档不抛异常）。 */
export function resolveAnnotationPoint(document, id) {
  if (!isRecord(document) || !Array.isArray(document.objects)) return undefined
  if (typeof id !== 'string' || id === '') return undefined
  for (const object of document.objects) {
    if (isRecord(object) && object.id === id && object.kind === 'point') {
      return vec(object.point)
    }
  }
  return undefined
}

function resolveRefs(document, ids) {
  if (!Array.isArray(ids)) return undefined
  const points = []
  for (const id of ids) {
    const point = resolveAnnotationPoint(document, id)
    if (point === undefined) return undefined
    points.push(point)
  }
  return points
}

/** `precision` 的显示值：缺省 3、非法值回落 3（与文档层一致）。 */
export function annotationPrecision(def) {
  return Number.isInteger(def?.precision) && def.precision >= 0 && def.precision <= 6
    ? def.precision
    : GEO_ANNOTATION_DEFAULT_PRECISION
}

/** 注释引用的点 id 列表（删除保护/变换拒绝/面板展示共用）。 */
export function annotationPointIds(def) {
  if (!isRecord(def)) return []
  switch (def.kind) {
    case 'linear-dimension':
      return [def.start, def.end].filter((id) => typeof id === 'string' && id !== '')
    case 'text':
      return typeof def.position === 'string' ? [def.position] : []
    case 'leader':
      return Array.isArray(def.points)
        ? def.points.filter((id) => typeof id === 'string' && id !== '')
        : []
    case 'level':
      return typeof def.point === 'string' ? [def.point] : []
    default:
      return []
  }
}

/**
 * 解析一条注释：与 `bio-geo` 的 `resolveAnnotation` 同字段。
 *
 * 返回 `undefined` 表示引用缺失（坏文档）或不是注释对象；调用方跳过它而不是
 * 整片空白。
 *
 * @returns {undefined | {
 *   kind: string,
 *   points: number[][],
 *   dimensionLine?: [number[], number[]],
 *   measurement?: number,
 *   text: string,
 * }}
 */
export function resolveAnnotation(document, def) {
  if (!isRecord(def)) return undefined
  switch (def.kind) {
    case 'linear-dimension': {
      const start = resolveAnnotationPoint(document, def.start)
      const end = resolveAnnotationPoint(document, def.end)
      if (start === undefined || end === undefined) return undefined
      const offset = vec(def.offset) ?? [0, 0, 0]
      const measurement = magnitude(subtract(end, start))
      return {
        kind: def.kind,
        points: [start, end],
        dimensionLine: [add(start, offset), add(end, offset)],
        measurement,
        text:
          typeof def.textOverride === 'string' && def.textOverride !== ''
            ? def.textOverride
            : formatAnnotationNumber(measurement, annotationPrecision(def)),
      }
    }
    case 'text': {
      const position = resolveAnnotationPoint(document, def.position)
      if (position === undefined) return undefined
      return {
        kind: def.kind,
        points: [position],
        text: typeof def.text === 'string' ? def.text : '',
      }
    }
    case 'leader': {
      const points = resolveRefs(document, def.points)
      if (points === undefined) return undefined
      return {
        kind: def.kind,
        points,
        text: typeof def.text === 'string' ? def.text : '',
      }
    }
    case 'level': {
      const point = resolveAnnotationPoint(document, def.point)
      if (point === undefined) return undefined
      const precision = annotationPrecision(def)
      return {
        kind: def.kind,
        points: [point],
        text:
          typeof def.textOverride === 'string' && def.textOverride !== ''
            ? def.textOverride
            : formatAnnotationNumber(point[2], precision),
      }
    }
    default:
      return undefined
  }
}

/**
 * 注释实际画出的线段（世界坐标的 `[[a,b], ...]`）。
 *
 * 这些线段同时用于 three 的 LineSegments 与无 three 的屏幕空间拾取/框选，
 * 因此“画出来的”和“点得中的”是同一份几何：
 *  - 线性尺寸：两条尺寸界线（测量点 → 尺寸线端点）、尺寸线、两端 45° 短斜线；
 *  - 文字：无（只靠标签命中）；
 *  - 引线：相邻顶点连线 + 首点小十字（端点更醒目，也更好点）；
 *  - 标高：锚点处的小三角（XY 平面内，正/俯视都能看到）。
 */
export function annotationSegments(document, def) {
  const resolved = resolveAnnotation(document, def)
  if (resolved === undefined) return []
  const segments = []
  if (def.kind === 'linear-dimension') {
    const [start, end] = resolved.points
    const [dimensionStart, dimensionEnd] = resolved.dimensionLine
    segments.push([start, dimensionStart], [end, dimensionEnd], [dimensionStart, dimensionEnd])
    const direction = normalize(subtract(dimensionEnd, dimensionStart))
    if (direction !== null) {
      const offset = vec(def.offset) ?? [0, 0, 0]
      // 短斜线方向：沿尺寸线 + 垂直方向（offset 在尺寸线上的垂足；offset 为 0
      // 时用世界 Z/ Y 兜底，保证总有一个可用法向）。
      let perpendicular = subtract(offset, scale(direction, dot(offset, direction)))
      if (magnitude(perpendicular) < 1e-9) {
        perpendicular = cross(direction, [0, 0, 1])
        if (magnitude(perpendicular) < 1e-9) perpendicular = cross(direction, [0, 1, 0])
      }
      const slash = normalize(add(direction, normalize(perpendicular) ?? [0, 1, 0]))
      if (slash !== null) {
        const half = scale(slash, ANNOTATION_MARKER_SIZE / 2)
        segments.push(
          [subtract(dimensionStart, half), add(dimensionStart, half)],
          [subtract(dimensionEnd, half), add(dimensionEnd, half)],
        )
      }
    }
    return segments
  }
  if (def.kind === 'leader') {
    for (let index = 1; index < resolved.points.length; index += 1) {
      segments.push([resolved.points[index - 1], resolved.points[index]])
    }
    const first = resolved.points[0]
    const half = ANNOTATION_MARKER_SIZE / 3
    segments.push(
      [subtract(first, [half, 0, 0]), add(first, [half, 0, 0])],
      [subtract(first, [0, half, 0]), add(first, [0, half, 0])],
    )
    return segments
  }
  if (def.kind === 'level') {
    const point = resolved.points[0]
    const half = ANNOTATION_MARKER_SIZE / 2
    const triangle = [
      point,
      add(point, [-half, 0, ANNOTATION_MARKER_SIZE]),
      add(point, [half, 0, ANNOTATION_MARKER_SIZE]),
      point,
    ]
    for (let index = 1; index < triangle.length; index += 1) {
      segments.push([triangle[index - 1], triangle[index]])
    }
    return segments
  }
  return segments
}

/** 标签锚点（世界坐标）：视口的文字精灵、`project(id)` 与点选容差都对准这里。 */
export function annotationLabelAnchor(document, def) {
  const resolved = resolveAnnotation(document, def)
  if (resolved === undefined) return undefined
  if (resolved.dimensionLine !== undefined) {
    const [start, end] = resolved.dimensionLine
    return [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2, (start[2] + end[2]) / 2]
  }
  if (def.kind === 'leader') {
    const last = resolved.points[resolved.points.length - 1]
    const height = annotationLabelWorldHeight(def)
    return [last[0], last[1], last[2] + height * LEADER_LABEL_LIFT]
  }
  if (def.kind === 'level') {
    const point = resolved.points[0]
    // 标签放在小三角右上方，避免三角边穿过“=”；数值仍贴着锚点。
    return [point[0] + ANNOTATION_MARKER_SIZE * 2, point[1], point[2] + ANNOTATION_MARKER_SIZE * 2.5]
  }
  // 文字锚点：文档 position 是文字基线的锚点，标签中心抬起 0.7×字高（与引线
  // 末端同一视觉规则）。这样文字不会正好压在引用点上，点选标签时点对象
  // （优先级更高）也不会把标签整个挡住。
  const point = resolved.points[0]
  const height = annotationLabelWorldHeight(def) ?? 0
  return [point[0], point[1], point[2] + height * LEADER_LABEL_LIFT]
}

/**
 * 标签显示文字。
 *
 * 标高按建筑习惯补成 `Z=2.500 m`（`textOverride` 存在时原样显示，方便
 * “±0.000”这类本地写法）；尺寸/文字/引线直接用解析文字。
 */
export function annotationLabelText(def, resolved) {
  const value = resolved ?? undefined
  if (value === undefined) return ''
  if (def?.kind === 'level' && !(typeof def.textOverride === 'string' && def.textOverride !== '')) {
    // 精度已在 resolveAnnotation 里格式化过，这里只补单位与 Z= 前缀。
    return `Z=${value.text} m`
  }
  return value.text
}

/** 字高（米）：文字/引线来自文档；尺寸/标高没有该字段，返回 null（按屏幕像素）。 */
export function annotationLabelWorldHeight(def) {
  if (def?.kind === 'text' || def?.kind === 'leader') {
    return isFiniteNumber(def.height) && def.height > 0 ? def.height : 0.25
  }
  return null
}

/** 屏幕像素字高：尺寸/标高没有 height 字段，固定 14 px 保证任何缩放下可读。 */
export const ANNOTATION_LABEL_PIXELS = 14

/** 屏幕像素字高的下限：文字/引线的世界字高在缩得很远时不小于 10 px。 */
export const ANNOTATION_LABEL_MIN_PIXELS = 10

/** 文字旋转（弧度）：文档字段绕文字平面法向；MVP 映射为屏幕内旋转。 */
export function annotationLabelRotation(def) {
  return def?.kind === 'text' && isFiniteNumber(def.rotation) ? def.rotation : 0
}

/** 注释的“值”文案（属性面板/状态栏）：尺寸/标高带单位，文字/引线是原文。 */
export function annotationValueText(document, def) {
  const resolved = resolveAnnotation(document, def)
  if (resolved === undefined) return '—'
  if (def.kind === 'linear-dimension') {
    return `${formatAnnotationNumber(resolved.measurement, annotationPrecision(def))} m`
  }
  if (def.kind === 'level') {
    const point = resolved.points[0]
    return `Z=${formatAnnotationNumber(point[2], annotationPrecision(def))} m`
  }
  return resolved.text
}

/** 状态栏一句话：`线性尺寸 · 3.00 m`。 */
export function annotationStatusText(document, def) {
  const label = GEO_ANNOTATION_LABELS[def?.kind] ?? t('cad3d.controlpoints.annotation')
  const value = annotationValueText(document, def)
  if (def?.kind === 'text' || def?.kind === 'leader') {
    const clipped = value.length > 24 ? `${value.slice(0, 24)}…` : value
    return `${label} · ${clipped === '' ? t('cad3d.controlpoints.empty-text') : clipped}`
  }
  return `${label} · ${value}`
}

/* ─────────────────────────── 只读测量 ─────────────────────────── */

/** 两点距离（m）。 */
export function measurePointDistance(start, end) {
  if (!isVec3(start) || !isVec3(end)) return undefined
  return magnitude(subtract(end, start))
}

/**
 * 三点夹角（度）：`points[1]` 是顶点，返回 ∠(p0, p1, p2)，范围 0..180。
 * 任一边退化（重合点）返回 undefined——不把 NaN 当成 0° 显示。
 */
export function measurePointAngle(first, vertex, last) {
  if (!isVec3(first) || !isVec3(vertex) || !isVec3(last)) return undefined
  const u = normalize(subtract(first, vertex))
  const v = normalize(subtract(last, vertex))
  if (u === null || v === null) return undefined
  const cosine = Math.min(1, Math.max(-1, dot(u, v)))
  return (Math.acos(cosine) * 180) / Math.PI
}

/**
 * 三维多边形面积（m²）：Newell 法向的模/2。
 *
 * 支持不共线但共面的顶点序列；顶点顺序不影响结果（取绝对值）。少于 3 点
 * 返回 0，重复点/自交由 Newell 自然退化，调用方按 0 处理。
 */
export function measurePolygonArea(points) {
  if (!Array.isArray(points) || points.length < 3) return 0
  let nx = 0
  let ny = 0
  let nz = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    const next = points[(index + 1) % points.length]
    if (!isVec3(current) || !isVec3(next)) return 0
    nx += (current[1] - next[1]) * (current[2] + next[2])
    ny += (current[2] - next[2]) * (current[0] + next[0])
    nz += (current[0] - next[0]) * (current[1] + next[1])
  }
  return Math.hypot(nx, ny, nz) / 2
}

/** 测量值 + 单位文案：`4.000 m` / `90.000°` / `8.000 m²`。 */
export function formatMeasurement(kind, value) {
  if (!isFiniteNumber(value)) return '—'
  if (kind === 'angle') return `${formatAnnotationNumber(value, 3)}°`
  if (kind === 'area') return `${formatAnnotationNumber(value, 3)} m²`
  return `${formatAnnotationNumber(value, 3)} m`
}

/**
 * 按点引用做一次只读测量（三个测量命令共用的纯函数）。
 *
 * @returns {{ok:true, kind:string, value:number, unit:string, text:string, points:number[][]}
 *   | {ok:false, message:string}}
 */
export function measurementFromPointRefs(document, kind, ids) {
  const label = GEO_MEASUREMENT_LABELS[kind] ?? t('cad3d.ribbon.group.annotate-measure')
  if (!Array.isArray(ids) || ids.length === 0) {
    return { ok: false, message: t('cad3d.controlpoints.p0-requires-picking-point-objects-first', { p0: label }) }
  }
  const points = []
  for (const id of ids) {
    const point = resolveAnnotationPoint(document, id)
    if (point === undefined) {
      return { ok: false, message: t('cad3d.controlpoints.point-p0-does-not-exist-or-has-been-deleted', { p0: id, p1: label }) }
    }
    points.push(point)
  }
  if (kind === 'distance') {
    if (points.length < 2) return { ok: false, message: t('cad3d.controlpoints.distance-measurement-requires-2-points') }
    const value = measurePointDistance(points[0], points[1])
    return { ok: true, kind, value, unit: 'm', text: t('cad3d.controlpoints.distance-p0', { p0: formatMeasurement(kind, value) }), points }
  }
  if (kind === 'angle') {
    if (points.length < 3) return { ok: false, message: t('cad3d.controlpoints.angle-measurement-requires-3-points-the-second') }
    const value = measurePointAngle(points[0], points[1], points[2])
    if (value === undefined) {
      return { ok: false, message: t('cad3d.controlpoints.angle-measurement-failed-coincident-points') }
    }
    return { ok: true, kind, value, unit: '°', text: t('cad3d.controlpoints.angle-p0', { p0: formatMeasurement(kind, value) }), points }
  }
  if (kind === 'area') {
    if (points.length < 3) return { ok: false, message: t('cad3d.controlpoints.area-measurement-requires-at-least-3-points') }
    const value = measurePolygonArea(points)
    return { ok: true, kind, value, unit: 'm²', text: t('cad3d.controlpoints.area-p0', { p0: formatMeasurement(kind, value) }), points }
  }
  return { ok: false, message: t('cad3d.controlpoints.unknown-measurement-type-p0', { p0: String(kind) }) }
}

/**
 * 只读测量状态（客户端偏好，不进文档、不进 undo）。
 *
 * 命令完成后写一份结果；面板与状态提示订阅它显示“最近一次测量”。空文档/新
 * 测量失败时保留上一份结果（用户还能看到刚才的数字），`clear()` 显式清空。
 */
export function createAnnotationMeasurementState() {
  let state = null
  const listeners = new Set()

  function snapshot() {
    return state === null
      ? null
      : {
          ...state,
          points: state.points.map((point) => [...point]),
        }
  }

  function emit() {
    const value = snapshot()
    for (const listener of listeners) {
      try {
        listener(value)
      } catch (error) {
        console.warn('[bio-plugin-cad3d] 测量状态订阅者失败', error)
      }
    }
  }

  function set(result) {
    if (result === null || typeof result !== 'object' || Array.isArray(result)) {
      return clear()
    }
    state = {
      kind: result.kind,
      value: result.value,
      unit: result.unit,
      text: result.text,
      points: Array.isArray(result.points) ? result.points.map((point) => [...point]) : [],
      at: Date.now(),
    }
    emit()
    return snapshot()
  }

  function clear() {
    state = null
    emit()
    return null
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  return { get: snapshot, set, clear, subscribe }
}
