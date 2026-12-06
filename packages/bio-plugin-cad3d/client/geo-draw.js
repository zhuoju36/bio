/**
 * 交互式绘制 Line/Polyline/点/圆/椭圆/弧/样条/NURBS（P236 + P267）：
 * **纯逻辑 + 命令会话**。
 *
 * 与旧点选命令（`cad3d.geo.line` / `cad3d.geo.polyline` / 先建点再选点）的区别：
 *  - 旧命令要求先建两个/多个点对象，再点选那些点；
 *  - 本命令直接在视口点击或输入坐标取点，创建的是 v4 曲线的**坐标直写**
 *    形态（line/polyline 的坐标数组、circle/arc/ellipse/spline/nurbs-curve 的
 *    中心/法向/半径/拟合点/极点），不产生点对象。
 *
 * 分工：
 *  - 文本/数值层是纯函数（坐标解析、payload 组装、提示文案、轴锁），可以在
 *    Node 里单测；
 *  - 会话层只依赖几何会话、视口与 dock 的**注入接口**（不 import three/DOM），
 *    视口负责橡皮筋与捕捉，dock 负责提示/选项，本文件负责状态机；
 *  - 写入只在命令结束时走一次 `geoSession.create`——服务端一条 create 就是
 *    一条 undo；Esc/取消/取点失败都**零写入**。
 *
 * 坐标口径（与 Rhino/AutoCAD 一致）：
 *  - `x,y,z` 是**当前工作平面**坐标（u,v,w），默认 World XY 下就是世界坐标；
 *  - `@dx,dy` / `@dx,dy,dz` 相对上一点，方向沿当前工作平面的 X/Y/法向；
 *  - 视口点击用光标射线与工作平面求交（捕捉命中时优先用捕捉点），因此切到
 *    Front/Right 时点出来的线落在竖起来的平面上。
 */

import {
  arcPrimitiveFromPoints,
  distance,
  planeBasis,
  sampleCurveObject,
} from './geo-model.js'
import { curveCreateSpec } from './geo-curve-primitive.js'
import { typedCurveCreateSpec } from './geo-typed-curve.js'
import { normalizeCPlane } from './geo-cplane.js'
import { clampedUniformKnots, sampleNurbsPoints } from './geo-nurbs.js'

/** 两个取点之间的最小距离（m）：重合点会让 line/closed polyline 退化。 */
export const DRAW_MIN_POINT_DISTANCE = 1e-6

/** 支持的命令模式（P267：点/圆/椭圆/弧/样条/NURBS 与 line/polyline 同一状态机）。 */
export const DRAW_MODES = Object.freeze([
  'line',
  'polyline',
  'point',
  'circle',
  'ellipse',
  'arc',
  'spline',
  'nurbs',
])

/** 每个模式的固定取点数（连续模式不在表里）；取满即提交。 */
const FIXED_POINT_MODES = Object.freeze({
  point: 1,
  line: 2,
  circle: 2,
  ellipse: 3,
  arc: 3,
})

/** 连续取点、Enter 结束的模式。 */
const CONTINUOUS_MODES = Object.freeze(['polyline', 'spline', 'nurbs'])

function isPoint3(value) {
  return (
    Array.isArray(value) &&
    value.length >= 3 &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    Number.isFinite(value[2])
  )
}

function copyPoint(point) {
  return [point[0], point[1], point[2]]
}

function clean(value) {
  return Object.is(value, -0) || Math.abs(value) < 1e-12 ? 0 : value
}

const MODE_LABELS = Object.freeze({
  line: '直线',
  polyline: '多段线',
  point: '点',
  circle: '圆',
  ellipse: '椭圆',
  arc: '弧',
  spline: '样条',
  nurbs: '控制点曲线',
})

function modeLabel(mode) {
  return MODE_LABELS[mode] ?? '曲线'
}

/** 三点弧 / 圆心-起点-终点（P267）：圆心模式提交前换算成文档要求的三点弧。 */
export const ARC_MODES = Object.freeze(['three-point', 'center'])

/** 焦点在输入框/对话框里时，键盘属于文本编辑，绘制快捷键不抢。 */
function isEditableTarget(target) {
  if (target === null || target === undefined || typeof target !== 'object') return false
  const tag = typeof target.tagName === 'string' ? target.tagName.toLowerCase() : ''
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true
  return target.isContentEditable === true
}

/**
 * 坐标文本 → 世界点。
 *
 * 接受 2–3 个用逗号/空白分隔的有限数；`@` 前缀表示相对上一点。解析失败返回
 * `{ok:false,message}`（**不抛异常**）——命令行会原样显示这句可操作提示。
 *
 * @param {unknown} text
 * @param {{lastPoint?:unknown, cplane?:unknown}} [options]
 * @returns {{ok:true, point:[number,number,number], relative:boolean, values:number[]}
 *   | {ok:false, message:string}}
 */
export function parseDrawPoint(text, options = {}) {
  const raw = typeof text === 'string' ? text.trim() : ''
  if (raw === '') {
    return { ok: false, message: '请输入坐标：x,y,z 或相对坐标 @dx,dy。' }
  }
  const relative = raw.startsWith('@')
  const body = (relative ? raw.slice(1) : raw).trim()
  if (body === '') {
    return { ok: false, message: '「@」后面要跟 dx,dy（相对上一点的增量）。' }
  }
  const tokens = body.split(/[\s,]+/).filter((token) => token !== '')
  if (tokens.length < 2 || tokens.length > 3) {
    return {
      ok: false,
      message: `坐标需要 2–3 个数（当前 ${tokens.length} 个）；写法：x,y,z 或 @dx,dy。`,
    }
  }
  const values = []
  for (const token of tokens) {
    const value = Number(token)
    if (!Number.isFinite(value)) {
      return { ok: false, message: `「${token}」不是有效数字；坐标只接受有限数值。` }
    }
    values.push(clean(value))
  }
  const plane = normalizeCPlane(options.cplane)
  const u = values[0]
  const v = values[1]
  const w = values[2] ?? 0
  if (relative) {
    if (!isPoint3(options.lastPoint)) {
      return {
        ok: false,
        message: '当前没有上一点，不能用 @ 相对坐标；请先输入绝对坐标 x,y,z。',
      }
    }
    const point = [
      clean(options.lastPoint[0] + plane.xAxis[0] * u + plane.yAxis[0] * v + plane.normal[0] * w),
      clean(options.lastPoint[1] + plane.xAxis[1] * u + plane.yAxis[1] * v + plane.normal[1] * w),
      clean(options.lastPoint[2] + plane.xAxis[2] * u + plane.yAxis[2] * v + plane.normal[2] * w),
    ]
    return { ok: true, point, relative: true, values }
  }
  const point = [
    clean(plane.origin[0] + plane.xAxis[0] * u + plane.yAxis[0] * v + plane.normal[0] * w),
    clean(plane.origin[1] + plane.xAxis[1] * u + plane.yAxis[1] * v + plane.normal[1] * w),
    clean(plane.origin[2] + plane.xAxis[2] * u + plane.yAxis[2] * v + plane.normal[2] * w),
  ]
  return { ok: true, point, relative: false, values }
}

/* ── 小向量工具（预览与坐标直写 payload 共用；不引入 three） ────── */

const PREVIEW_DOCUMENT = Object.freeze({ tolerance: 1e-9 })

function vecSub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function vecAdd(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function vecScale(vector, factor) {
  return [vector[0] * factor, vector[1] * factor, vector[2] * factor]
}

function vecDot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function vecCross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function vecLength(vector) {
  return Math.hypot(vector[0], vector[1], vector[2])
}

function vecNormalize(vector) {
  const length = vecLength(vector)
  if (!(length > 0)) return undefined
  return [vector[0] / length, vector[1] / length, vector[2] / length]
}

function normalOf(options) {
  const plane = normalizeCPlane(options?.cplane)
  return vecNormalize(plane.normal) ?? [0, 0, 1]
}

/** 平面内半径：去掉沿法向的分量，点略微离面也能得到正确半径。 */
function planarRadius(center, point, normal) {
  const delta = vecSub(point, center)
  const along = vecDot(delta, normal)
  return vecLength(vecSub(delta, vecScale(normal, along)))
}

/**
 * 圆心 + 起点 + 终点 → 三点弧的 `through`（中点）。
 *
 * 以当前工作平面法向为弧平面；从起点到终点取归一化正扫角（0 < sweep < 2π）。
 * 退化（半径为零、起终点重合）返回 undefined，由调用方报内联错误。
 */
function arcThroughFromCenter(center, start, end, normal) {
  const basis = planeBasis(normal)
  const radius = planarRadius(center, start, normal)
  if (!(radius > DRAW_MIN_POINT_DISTANCE)) return undefined
  const startVector = vecSub(start, center)
  const endVector = vecSub(end, center)
  const startAngle = Math.atan2(vecDot(startVector, basis.v), vecDot(startVector, basis.u))
  const endAngle = Math.atan2(vecDot(endVector, basis.v), vecDot(endVector, basis.u))
  let sweep = (endAngle - startAngle) % (Math.PI * 2)
  if (sweep < 0) sweep += Math.PI * 2
  if (sweep <= 1e-9 || Math.PI * 2 - sweep <= 1e-9) return undefined
  const angle = startAngle + sweep / 2
  return vecAdd(
    center,
    vecAdd(
      vecScale(basis.u, radius * Math.cos(angle)),
      vecScale(basis.v, radius * Math.sin(angle)),
    ),
  )
}

/** 圆/椭圆的采样点（首尾重复，供预览去尾后闭合）；预览对象只带提示。 */
function sampleEllipsePath(center, normal, majorRadius, minorRadius, rotation) {
  return sampleCurveObject(PREVIEW_DOCUMENT, {
    kind: 'nurbs-curve',
    primitive: {
      kind: 'ellipse',
      center,
      normal,
      majorRadius,
      minorRadius,
      rotation,
    },
  }).points
}

/** 椭圆创建参数（中心 + 长轴端点 + 短轴端点）；退化返回 message。 */
function ellipseGeometry(points, options) {
  const normal = normalOf(options)
  const center = points[0]
  const majorPoint = points[1]
  const minorPoint = points[2]
  const majorVector = vecSub(majorPoint, center)
  const majorAlong = vecDot(majorVector, normal)
  const planarMajor = vecSub(majorVector, vecScale(normal, majorAlong))
  const majorRadius = vecLength(planarMajor)
  if (!(majorRadius > DRAW_MIN_POINT_DISTANCE)) {
    return { ok: false, message: '长轴端点与中心重合，请换一个位置。' }
  }
  const majorDirection = vecNormalize(planarMajor)
  const minorDirection = vecNormalize(vecCross(normal, majorDirection))
  if (majorDirection === undefined || minorDirection === undefined) {
    return { ok: false, message: '无法确定椭圆平面，请换一个工作平面。' }
  }
  const minorAlong = vecDot(vecSub(minorPoint, center), minorDirection)
  let major = majorRadius
  let minor = Math.abs(minorAlong)
  const basis = planeBasis(normal)
  let rotation = Math.atan2(vecDot(majorDirection, basis.v), vecDot(majorDirection, basis.u))
  if (!(minor > DRAW_MIN_POINT_DISTANCE)) {
    return { ok: false, message: '短轴端点落在长轴上（短半轴为 0），请换一个位置。' }
  }
  // 文档约束 majorRadius ≥ minorRadius：用户先点长轴、后点短轴只是习惯，
  // 若短轴反而更长就交换半轴并转 90°，曲线形状不变。
  if (minor > major) {
    const swap = major
    major = minor
    minor = swap
    rotation += Math.PI / 2
  }
  return {
    ok: true,
    geometry: {
      center: copyPoint(center),
      normal,
      majorRadius: major,
      minorRadius: minor,
      rotation,
    },
  }
}

/** NURBS 自动次数：2 极点为 1 次，3 极点 2 次，≥4 极点 3 次（clamped uniform 节点）。 */
export function autoNurbsDegree(poleCount) {
  if (!Number.isInteger(poleCount) || poleCount < 2) return 0
  return Math.min(3, poleCount - 1)
}

/** 连续模式的 NURBS 文档 payload（极点坐标直写 + 自动 clamped 节点）。 */
export function buildNurbsPayload(points) {
  const list = Array.isArray(points) ? points : []
  if (list.length < 2 || !list.every(isPoint3)) {
    return { ok: false, message: `控制点曲线至少需要 2 个极点（当前 ${list.length} 个）。` }
  }
  const degree = autoNurbsDegree(list.length)
  const knots = clampedUniformKnots(degree, list.length)
  if (knots === null) {
    return { ok: false, message: `无法为 ${list.length} 个极点生成 ${degree} 次节点。` }
  }
  return {
    ok: true,
    payload: {
      kind: 'nurbs-curve',
      degree,
      controlPoints: list.map(copyPoint),
      knots: knots.knots,
      multiplicities: knots.multiplicities,
      periodic: false,
    },
  }
}

/**
 * 绘制用的初等提示 → R4 类型化创建 payload。
 *
 * line/polyline/circle/arc/ellipse 直接落成 v6 的 typed kind（圆是扫角 2π 的
 * arc，椭圆带 xAxis）；spline 没有 typed kind，仍走 `nurbs-curve + primitive`
 * 由服务端构造精确 NURBS。返回 undefined 时调用方回退旧路径。
 */
export function typedDrawSpec(primitive) {
  if (primitive === null || typeof primitive !== 'object') return undefined
  if (primitive.kind === 'line') {
    return typedCurveCreateSpec({
      kind: 'line',
      start: [...primitive.start],
      end: [...primitive.end],
    })
  }
  if (primitive.kind === 'polyline') {
    return typedCurveCreateSpec({
      kind: 'polyline',
      vertices: primitive.vertices.map((point) => [...point]),
      closed: primitive.closed === true,
    })
  }
  if (primitive.kind === 'circle') {
    return typedCurveCreateSpec({
      kind: 'arc',
      center: [...primitive.center],
      normal: [...primitive.normal],
      radius: primitive.radius,
      startAngle: 0,
      endAngle: Math.PI * 2,
    })
  }
  if (primitive.kind === 'arc') {
    return typedCurveCreateSpec({
      kind: 'arc',
      center: [...primitive.center],
      normal: [...primitive.normal],
      radius: primitive.radius,
      startAngle: primitive.startAngle,
      endAngle: primitive.endAngle,
    })
  }
  if (primitive.kind === 'ellipse') {
    const normal = primitive.normal
    const basis = planeBasis(normal)
    const rotation = Number.isFinite(primitive.rotation) ? primitive.rotation : 0
    const xAxis = [
      basis.u[0] * Math.cos(rotation) + basis.v[0] * Math.sin(rotation),
      basis.u[1] * Math.cos(rotation) + basis.v[1] * Math.sin(rotation),
      basis.u[2] * Math.cos(rotation) + basis.v[2] * Math.sin(rotation),
    ]
    return typedCurveCreateSpec({
      kind: 'ellipse',
      center: [...primitive.center],
      normal: [...normal],
      xAxis,
      majorRadius: primitive.majorRadius,
      minorRadius: primitive.minorRadius,
      startAngle: 0,
      endAngle: Math.PI * 2,
    })
  }
  return undefined
}

/**
 * 状态 → 创建请求体。commit 前最后一道校验：点数/闭合/退化都拦在客户端，
 * 避免把一条必然 422 的请求发出去。
 *
 * `options.cplane` 决定圆/椭圆/弧/控制点曲线落在哪个平面；`options.arcMode`
 * 选择弧的三点/圆心起终点换算。旧调用（两个参数）行为不变。
 *
 * @param {unknown} mode
 * @param {unknown} points
 * @param {unknown} closed
 * @param {{cplane?:unknown, arcMode?:unknown}} [options]
 * @returns {{ok:true, payload:object} | {ok:false, message:string}}
 */
export function buildDrawPayload(mode, points, closed = false, options = {}) {
  const list = Array.isArray(points) ? points : []
  if (mode === 'line') {
    if (list.length !== 2 || !list.every(isPoint3)) {
      return { ok: false, message: `直线需要起点和终点（当前 ${list.length} 个点）。` }
    }
    if (distance(list[0], list[1]) <= DRAW_MIN_POINT_DISTANCE) {
      return { ok: false, message: '直线起点与终点重合，请换一个位置。' }
    }
    return {
      ok: true,
      payload: typedCurveCreateSpec({
        kind: 'line',
        start: copyPoint(list[0]),
        end: copyPoint(list[1]),
      }),
    }
  }
  if (mode === 'polyline') {
    if (list.length < 2 || !list.every(isPoint3)) {
      return { ok: false, message: `多段线至少需要 2 个点（当前 ${list.length} 个）。` }
    }
    for (let index = 1; index < list.length; index += 1) {
      if (distance(list[index - 1], list[index]) <= DRAW_MIN_POINT_DISTANCE) {
        return { ok: false, message: '相邻两个点重合，请删除重复点后再结束。' }
      }
    }
    const closing = closed === true
    if (closing && list.length < 3) {
      return { ok: false, message: '闭合多段线至少需要 3 个点。' }
    }
    return {
      ok: true,
      payload: typedCurveCreateSpec({
        kind: 'polyline',
        vertices: list.map(copyPoint),
        closed: closing,
      }),
    }
  }
  if (mode === 'point') {
    if (list.length !== 1 || !isPoint3(list[0])) {
      return { ok: false, message: `点需要 1 个位置（当前 ${list.length} 个）。` }
    }
    return { ok: true, payload: { kind: 'point', point: copyPoint(list[0]) } }
  }
  if (mode === 'circle') {
    if (list.length !== 2 || !list.every(isPoint3)) {
      return { ok: false, message: `圆需要圆心和半径点（当前 ${list.length} 个点）。` }
    }
    const normal = normalOf(options)
    const radius = planarRadius(list[0], list[1], normal)
    if (!(radius > DRAW_MIN_POINT_DISTANCE)) {
      return { ok: false, message: '半径点与圆心重合，请换一个位置。' }
    }
    return {
      ok: true,
      payload: typedCurveCreateSpec({
        kind: 'arc',
        center: copyPoint(list[0]),
        normal,
        radius,
        startAngle: 0,
        endAngle: Math.PI * 2,
      }),
    }
  }
  if (mode === 'ellipse') {
    if (list.length !== 3 || !list.every(isPoint3)) {
      return { ok: false, message: `椭圆需要中心和长轴、短轴三个点（当前 ${list.length} 个点）。` }
    }
    const built = ellipseGeometry(list, options)
    if (built.ok !== true) return built
    const geometry = built.geometry
    const basis = planeBasis(geometry.normal)
    const rotation = geometry.rotation
    const xAxis = [
      basis.u[0] * Math.cos(rotation) + basis.v[0] * Math.sin(rotation),
      basis.u[1] * Math.cos(rotation) + basis.v[1] * Math.sin(rotation),
      basis.u[2] * Math.cos(rotation) + basis.v[2] * Math.sin(rotation),
    ]
    return {
      ok: true,
      payload: typedCurveCreateSpec({
        kind: 'ellipse',
        center: geometry.center,
        normal: geometry.normal,
        xAxis,
        majorRadius: geometry.majorRadius,
        minorRadius: geometry.minorRadius,
        startAngle: 0,
        endAngle: Math.PI * 2,
      }),
    }
  }
  if (mode === 'arc') {
    if (list.length !== 3 || !list.every(isPoint3)) {
      return { ok: false, message: `弧需要三个点（当前 ${list.length} 个点）。` }
    }
    let start = list[0]
    let through = list[1]
    const end = list[2]
    if (options.arcMode === 'center') {
      const normal = normalOf(options)
      const middle = arcThroughFromCenter(list[0], list[1], list[2], normal)
      if (middle === undefined) {
        return { ok: false, message: '圆心、起点、终点无法确定一段弧（起终点重合？）。' }
      }
      start = list[1]
      through = middle
    }
    const degenerate = vecLength(vecCross(vecSub(through, start), vecSub(end, start)))
    if (!(degenerate > DRAW_MIN_POINT_DISTANCE)) {
      return { ok: false, message: '三点共线或重合，无法确定弧，请换一个经过点。' }
    }
    const primitive = arcPrimitiveFromPoints(
      copyPoint(start),
      copyPoint(through),
      copyPoint(end),
      DRAW_MIN_POINT_DISTANCE,
    )
    if (primitive === undefined) {
      return { ok: false, message: '三点共线或重合，无法确定弧，请换一个经过点。' }
    }
    return { ok: true, payload: typedDrawSpec(primitive) ?? curveCreateSpec(primitive) }
  }
  if (mode === 'spline') {
    if (list.length < 2 || !list.every(isPoint3)) {
      return { ok: false, message: `样条至少需要 2 个拟合点（当前 ${list.length} 个）。` }
    }
    for (let index = 1; index < list.length; index += 1) {
      if (distance(list[index - 1], list[index]) <= DRAW_MIN_POINT_DISTANCE) {
        return { ok: false, message: '相邻两个拟合点重合，请删除重复点后再结束。' }
      }
    }
    return {
      ok: true,
      payload: curveCreateSpec({
        kind: 'spline',
        fitPoints: list.map(copyPoint),
        closed: false,
      }),
    }
  }
  if (mode === 'nurbs') return buildNurbsPayload(list)
  return { ok: false, message: `未知绘制模式「${String(mode)}」。` }
}

/**
 * 预览形状（纯函数，验收可直接断言，不依赖 three）。
 *
 * 返回 `markers`（已取点 + 光标点，画成小方块）与 `path`（实际橡皮筋折线）。
 * 圆/椭圆/弧/样条/NURBS 的 path 是采样折线；point 没有 path；line/polyline
 * 的 path 就是 markers。closed 为 true 时视口自动补回边。
 *
 * @param {unknown} mode
 * @param {unknown} points
 * @param {unknown} cursor
 * @param {{cplane?:unknown, arcMode?:unknown}} [options]
 * @returns {{path:number[][], markers:number[][], closed:boolean}}
 */
export function drawPreviewShape(mode, points, cursor, options = {}) {
  const list = Array.isArray(points) ? points.filter(isPoint3).map(copyPoint) : []
  const markers = list.map(copyPoint)
  if (isPoint3(cursor)) {
    const last = markers[markers.length - 1]
    if (last === undefined || distance(last, cursor) > 1e-9) markers.push(copyPoint(cursor))
  }
  const fallback = { path: markers.map(copyPoint), markers, closed: false }
  if (mode === 'point') return { path: [], markers, closed: false }
  if (mode === 'line' || mode === 'polyline') return fallback
  if (mode === 'circle') {
    const center = list[0]
    const radiusPoint = list[1] ?? (isPoint3(cursor) ? cursor : undefined)
    if (center === undefined || radiusPoint === undefined) return fallback
    const normal = normalOf(options)
    const radius = planarRadius(center, radiusPoint, normal)
    if (!(radius > DRAW_MIN_POINT_DISTANCE)) return fallback
    const sampled = sampleEllipsePath(center, normal, radius, radius, 0)
    return {
      path: sampled.slice(0, Math.max(0, sampled.length - 1)),
      markers,
      closed: true,
    }
  }
  if (mode === 'ellipse') {
    const center = list[0]
    if (center === undefined) return fallback
    const normal = normalOf(options)
    if (list.length >= 3) {
      const built = ellipseGeometry(list, options)
      if (built.ok !== true) return fallback
      const sampled = sampleEllipsePath(
        built.geometry.center,
        built.geometry.normal,
        built.geometry.majorRadius,
        built.geometry.minorRadius,
        built.geometry.rotation,
      )
      return {
        path: sampled.slice(0, Math.max(0, sampled.length - 1)),
        markers,
        closed: true,
      }
    }
    // 只有中心 + 光标：先给一个以长轴半径为半径的圆作量取参考，第三点落位后
    // 再显示真正椭圆。
    const guidePoint = list[1] ?? (isPoint3(cursor) ? cursor : undefined)
    if (guidePoint === undefined) return fallback
    const radius = planarRadius(center, guidePoint, normal)
    if (!(radius > DRAW_MIN_POINT_DISTANCE)) return fallback
    const sampled = sampleEllipsePath(center, normal, radius, radius, 0)
    return {
      path: sampled.slice(0, Math.max(0, sampled.length - 1)),
      markers,
      closed: true,
    }
  }
  if (mode === 'arc') {
    const normal = normalOf(options)
    const source =
      options.arcMode === 'center'
        ? markers.length >= 3
          ? { start: markers[1], through: undefined, end: markers[2], center: markers[0] }
          : null
        : markers.length >= 3
          ? { start: markers[0], through: markers[1], end: markers[2] }
          : null
    if (source === null) return fallback
    const through =
      source.center === undefined
        ? source.through
        : arcThroughFromCenter(source.center, source.start, source.end, normal)
    if (through === undefined) return fallback
    const primitive = arcPrimitiveFromPoints(source.start, through, source.end)
    if (primitive === undefined) return fallback
    const sampled = sampleCurveObject(PREVIEW_DOCUMENT, {
      kind: 'nurbs-curve',
      primitive,
    })
    if (sampled.points.length < 2) return fallback
    return { path: sampled.points, markers, closed: false }
  }
  if (mode === 'spline') {
    if (markers.length < 2) return fallback
    const sampled = sampleCurveObject(PREVIEW_DOCUMENT, {
      kind: 'nurbs-curve',
      primitive: { kind: 'spline', fitPoints: markers, closed: false },
    })
    if (sampled.points.length < 2) return fallback
    return { path: sampled.points, markers, closed: false }
  }
  if (mode === 'nurbs') {
    if (markers.length < 2) return fallback
    const degree = autoNurbsDegree(markers.length)
    const knots = clampedUniformKnots(degree, markers.length)
    if (knots === null) return fallback
    const sampled = sampleNurbsPoints(
      {
        // 采样层字段名是 `poles`（与 geo-nurbs 的 de Boor 实现一致）；文档
        // payload 才叫 `controlPoints`。
        poles: markers,
        degree,
        knots: knots.knots,
        multiplicities: knots.multiplicities,
      },
      64,
    )
    if (sampled.points.length < 2) return fallback
    return { path: sampled.points, markers, closed: false }
  }
  return fallback
}

/**
 * 当前步骤提示（dock 提示行）。错误提示由会话层另外拼，不在这里混入。
 *
 * @param {unknown} mode
 * @param {unknown} points
 * @param {{arcMode?:unknown}} [options]
 */
export function drawPromptText(mode, points, options = {}) {
  const count = Array.isArray(points) ? points.length : 0
  if (mode === 'line') {
    return count === 0
      ? '直线：指定起点（点击视口或输入 x,y,z / @dx,dy；Esc 取消）'
      : '直线：指定终点（点击视口或输入坐标；Esc 取消）'
  }
  if (mode === 'polyline') {
    if (count === 0) {
      return '多段线：指定起点（点击视口或输入 x,y,z / @dx,dy；Esc 取消）'
    }
    return (
      `多段线：已取 ${count} 点，指定下一点` +
      '（Enter 结束 / Backspace 撤上一点 / C 闭合 / Esc 取消）'
    )
  }
  if (mode === 'point') {
    return '点：点击视口或输入 x,y,z 放置（Esc 取消）'
  }
  if (mode === 'circle') {
    return count === 0
      ? '圆：指定圆心（点击视口或输入 x,y,z；Esc 取消）'
      : '圆：指定半径点（点击视口或输入坐标；半径 = 圆心到该点距离；Esc 取消）'
  }
  if (mode === 'ellipse') {
    if (count === 0) return '椭圆：指定中心（点击视口或输入 x,y,z；Esc 取消）'
    if (count === 1) return '椭圆：指定长轴端点（点击视口或输入坐标；Esc 取消）'
    return '椭圆：指定短轴端点（点击视口或输入坐标；Esc 取消）'
  }
  if (mode === 'arc') {
    const center = options.arcMode === 'center'
    if (count === 0) {
      return center
        ? '弧：指定圆心（点击视口或输入 x,y,z；Esc 取消）'
        : '弧：指定起点（点击视口或输入 x,y,z；输入 C 切换为圆心起终点；Esc 取消）'
    }
    if (count === 1) return center ? '弧：指定起点坐标' : '弧：指定经过点'
    return center ? '弧：指定终点' : '弧：指定终点'
  }
  if (mode === 'spline') {
    if (count === 0) return '样条：指定第一个拟合点（点击视口或输入 x,y,z；Esc 取消）'
    return (
      `样条：已取 ${count} 点，指定下一点` +
      '（Enter 结束 / Backspace 撤上一点 / Esc 取消）'
    )
  }
  if (mode === 'nurbs') {
    if (count === 0) return '控制点曲线：指定第一个极点（点击视口或输入 x,y,z；Esc 取消）'
    return (
      `控制点曲线：已取 ${count} 个极点，指定下一点` +
      '（Enter 结束 / Backspace 撤上一点 / Esc 取消；次数按极点数自动取 1–3）'
    )
  }
  return ''
}

/**
 * 轴锁：Shift 时把光标点约束到相对上一点**位移最大**的世界轴。
 *
 * 与 Gumball 的 `lockControlPointAxis` 同一口径（屏幕轴向锁的简单近似）：
 * 轴锁只是“这次取点”的约束，不改上一点，也不进文档。
 *
 * @param {unknown} point
 * @param {unknown} lastPoint
 * @returns {[number,number,number]}
 */
export function lockDrawAxis(point, lastPoint) {
  const target = isPoint3(point) ? point : lastPoint
  if (!isPoint3(target) || !isPoint3(lastPoint)) return isPoint3(point) ? copyPoint(point) : [0, 0, 0]
  const delta = [
    target[0] - lastPoint[0],
    target[1] - lastPoint[1],
    target[2] - lastPoint[2],
  ]
  let axis = 0
  for (let index = 1; index < 3; index += 1) {
    if (Math.abs(delta[index]) > Math.abs(delta[axis])) axis = index
  }
  const locked = copyPoint(lastPoint)
  locked[axis] = target[axis]
  return locked
}

/** 坐标 → 一行紧凑显示（提示/结果/测试共用）。 */
export function formatDrawPoint(point) {
  if (!isPoint3(point)) return '—'
  return `(${point.map((value) => value.toFixed(3)).join(', ')}) m`
}

/**
 * 创建绘制会话。
 *
 * @param {object} options
 * @param {object} options.session `createGeoSession` 返回值（create/select/getState）
 * @param {() => object|null} [options.getViewport] 当前视口覆盖层（setDrawActive/
 *   setDrawPreview/setHint/setPicking）
 * @param {(prompt:object|null) => void} [options.setPrompt] dock 提示/选项
 * @param {() => void} [options.clearPrompt] 清除 dock 提示
 * @param {(message:string, kind?:string) => void} [options.notify]
 * @param {() => void} [options.refreshRibbon]
 * @param {() => object} [options.getCPlane] 当前工作平面
 */
export function createGeoDrawController(options = {}) {
  const session = options.session
  const viewportGetter = typeof options.getViewport === 'function' ? options.getViewport : () => null
  const setDockPrompt = typeof options.setPrompt === 'function' ? options.setPrompt : () => {}
  const clearDockPrompt = typeof options.clearPrompt === 'function' ? options.clearPrompt : () => {}
  const say = typeof options.notify === 'function' ? options.notify : () => {}
  const refresh = typeof options.refreshRibbon === 'function' ? options.refreshRibbon : () => {}
  const getCPlane = typeof options.getCPlane === 'function' ? options.getCPlane : () => null

  let mode = null
  /** 弧的取点口径：三点（默认）或圆心-起点-终点。 */
  let arcMode = 'three-point'
  /** 已确认的取点（世界坐标，坐标直写；不建点对象）。 */
  let points = []
  let closed = false
  /** 最近一次光标位置（橡皮筋终点）；没有移动过时为 null。 */
  let cursor = null
  let committing = false
  let lastError = ''
  let promptText = ''

  const viewport = () => {
    try {
      return viewportGetter()
    } catch {
      return null
    }
  }

  const lastPoint = () => (points.length > 0 ? points[points.length - 1] : null)

  const isActive = () => mode !== null

  /**
   * 绘制中的全局键盘（Esc/Enter/Backspace）。
   *
   * 用户在视口里点完点后焦点常常落在 canvas/body 上，这时只靠 dock 输入框的
   * keydown 收不到 Enter/Backspace/Esc；拾取控制器也是用全局监听解决同一个
   * 问题。输入框聚焦时这里跳过，避免和 dock 的处理重复触发。
   */
  function onGlobalKeyDown(event) {
    if (!isActive() || event?.defaultPrevented === true) return
    if (isEditableTarget(event?.target)) return
    const key = event?.key
    if (key === 'Escape') {
      event.preventDefault?.()
      event.stopPropagation?.()
      cancel()
      return
    }
    if (key === 'Enter') {
      event.preventDefault?.()
      event.stopPropagation?.()
      submitEnter()
      return
    }
    if (key === 'Backspace') {
      event.preventDefault?.()
      event.stopPropagation?.()
      backspace()
    }
  }

  function listenGlobalKeys(on) {
    try {
      // 捕获阶段：绘制会话激活时 Esc/Enter/Backspace 属于绘制，不能被
      // AI 面板/抽屉的 document 监听先 preventDefault 后吞掉（P267 实测：
      // 焦点在 body 时 Esc 只关了抽屉，绘制没取消）。输入框聚焦仍提前返回。
      if (on === true) globalThis.addEventListener?.('keydown', onGlobalKeyDown, true)
      else globalThis.removeEventListener?.('keydown', onGlobalKeyDown, true)
    } catch {
      // Node 测试/无 window 环境：没有全局键盘也照样能通过 dock 输入。
    }
  }

  function setPicking(on) {
    try {
      viewport()?.setPicking?.(on === true)
    } catch {
      // 视口未挂载（脚本/测试）时不阻塞状态机。
    }
  }

  function setHint(text) {
    try {
      viewport()?.setHint?.(typeof text === 'string' ? text : '')
    } catch {
      // 同上：提示只是反馈，不参与状态。
    }
  }

  /**
   * 橡皮筋/实时预览：已取点 + 光标点作为标记，曲线形状由 `drawPreviewShape`
   * 采样。圆/椭圆/弧/样条/NURBS 的 path 是真实采样折线，不是直线段。
   */
  function updatePreview() {
    const shape = drawPreviewShape(mode, points, cursor, {
      cplane: getCPlane(),
      arcMode,
    })
    try {
      viewport()?.setDrawPreview?.(
        shape.markers.length === 0 && shape.path.length === 0
          ? null
          : {
              mode,
              points: shape.markers,
              path: shape.path,
              closed: shape.closed,
              cursor: cursor === null ? null : copyPoint(cursor),
            },
      )
    } catch {
      // 预览失败不影响取点/提交。
    }
  }

  function clearPreview() {
    try {
      viewport()?.setDrawPreview?.(null)
    } catch {
      // 同 updatePreview。
    }
  }

  function promptOptions() {
    const rows = []
    if (mode === 'arc' && points.length === 0) {
      // 弧有两种取点口径（P267）：三点定弧 / 圆心-起点-终点。命令优先，
      // 所以切换按钮也放在命令提示行，不另开对话框。
      rows.push({
        label: arcMode === 'three-point' ? '改圆心起终点' : '改三点弧',
        value: '',
        title:
          arcMode === 'three-point'
            ? '切换为圆心 + 起点 + 终点三击'
            : '切换为起点 + 经过点 + 终点三击',
        run: () => setArcMode(arcMode === 'three-point' ? 'center' : 'three-point'),
      })
    }
    if (CONTINUOUS_MODES.includes(mode) && points.length >= 2) {
      rows.push({
        label: '结束 Enter',
        value: '',
        title: `结束${modeLabel(mode)}并创建（一条 undo）`,
        run: () => finishContinuous(),
      })
    }
    if (mode === 'polyline' && points.length >= 2) {
      rows.push({
        label: '闭合 C',
        value: 'close',
        title: '首尾闭合后创建（至少 3 点）',
        run: () => closePolyline(),
      })
    }
    if (points.length > 0) {
      rows.push({
        label: '撤上一点 ⌫',
        value: '',
        title: '撤销最近取点（Backspace）',
        run: () => backspace(),
      })
    }
    rows.push({ label: '取消 Esc', value: '', title: '取消本次绘制（不写文档）', run: () => cancel() })
    return rows
  }

  function renderPrompt(errorText = '') {
    promptText =
      errorText === '' ? drawPromptText(mode, points, { arcMode }) : errorText
    try {
      setDockPrompt({
        text: promptText,
        options: promptOptions(),
      })
    } catch {
      // dock 未挂载（纯 Node 测试）时不阻塞。
    }
  }

  function showError(message) {
    lastError = typeof message === 'string' ? message : String(message)
    setHint(lastError)
    renderPrompt(lastError)
    return lastError
  }

  /** 结束会话（成功/取消共用）：清预览、关拾取、清 dock 提示。 */
  function reset() {
    mode = null
    points = []
    closed = false
    cursor = null
    committing = false
    lastError = ''
    promptText = ''
    setHint('')
    clearPreview()
    setPicking(false)
    // 关键：绘制结束后必须同时关掉视口的“绘制态”。只清 picking class 会让
    // 视口继续把所有 pointermove/pointerup 当成取点，框选/空白取消选择被
    // 永久抢占（P267 实测根因）。
    try {
      viewport()?.setDrawActive?.(false)
    } catch {
      // 视口未挂载。
    }
    listenGlobalKeys(false)
    try {
      clearDockPrompt()
    } catch {
      // dock 未挂载。
    }
  }

  function start(nextMode) {
    if (!DRAW_MODES.includes(nextMode)) {
      return { ok: false, message: `未知绘制命令「${String(nextMode)}」。` }
    }
    const state = session?.getState?.() ?? {}
    if (state.busy === true) {
      return { ok: false, message: '正在执行其它几何操作，请稍候。' }
    }
    if (state.loaded !== true) {
      return { ok: false, message: '几何文档尚未加载。' }
    }
    if (isActive()) reset()
    mode = nextMode
    arcMode = 'three-point'
    points = []
    closed = false
    cursor = null
    committing = false
    lastError = ''
    setPicking(true)
    listenGlobalKeys(true)
    try {
      viewport()?.setDrawActive?.(true)
    } catch {
      // 视口未挂载。
    }
    renderPrompt()
    updatePreview()
    refresh()
    return { ok: true, mode, prompt: promptText }
  }

  /**
   * 视口光标移动：更新橡皮筋、轴锁与视口提示。
   *
   * @param {{point?:unknown, snap?:object, shiftKey?:boolean}} move
   */
  function handleMove(move) {
    if (!isActive() || committing) return { ok: false, active: false }
    const incoming = isPoint3(move?.point) ? copyPoint(move.point) : null
    const reference = lastPoint()
    cursor =
      incoming !== null && move?.shiftKey === true && reference !== null
        ? lockDrawAxis(incoming, reference)
        : incoming
    updatePreview()
    if (cursor !== null && reference !== null) {
      const length = distance(reference, cursor)
      const snapLabel = typeof move?.snap?.label === 'string' ? `［捕捉：${move.snap.label}］` : ''
      setHint(
        `${modeLabel(mode)}：${formatDrawPoint(reference)} → ${formatDrawPoint(cursor)}` +
          `（长 ${length.toFixed(3)} m${move?.shiftKey === true ? '，轴锁' : ''}）${snapLabel}`,
      )
    } else if (cursor !== null) {
      setHint(`${modeLabel(mode)}：${formatDrawPoint(cursor)}`)
    }
    return { ok: true, cursor: cursor === null ? null : copyPoint(cursor) }
  }

  function addPoint(point, meta = {}) {
    if (!isPoint3(point)) {
      say('没有取到有效点：请点击视口空白处或输入坐标。', 'warn')
      showError('没有取到有效点：请点击视口空白处或输入坐标。')
      return { ok: false, message: '没有取到有效点。' }
    }
    const reference = lastPoint()
    const candidate =
      meta.shiftKey === true && reference !== null ? lockDrawAxis(point, reference) : copyPoint(point)
    if (reference !== null && distance(reference, candidate) <= DRAW_MIN_POINT_DISTANCE) {
      const message = '与上一点重合，请换一个位置。'
      say(message, 'warn')
      showError(message)
      return { ok: false, message }
    }
    points.push(candidate)
    cursor = copyPoint(candidate)
    closed = false
    lastError = ''
    updatePreview()
    const fixed = FIXED_POINT_MODES[mode]
    if (fixed !== undefined && points.length === fixed) {
      void commit(modeLabel(mode))
      return { ok: true, count: points.length, committing: true }
    }
    renderPrompt()
    const suffix =
      mode === 'polyline'
        ? '（Enter 结束 / Backspace 撤上一点 / C 闭合）'
        : CONTINUOUS_MODES.includes(mode)
          ? '（Enter 结束 / Backspace 撤上一点）'
          : ''
    setHint(`${modeLabel(mode)}：已取 ${points.length} 点，${formatDrawPoint(candidate)}${suffix}`)
    return { ok: true, count: points.length }
  }

  /** 视口点击取点（index.js 把覆盖层的 onDrawPick 接到这里）。 */
  function handlePick(point, meta = {}) {
    if (!isActive()) return { ok: false, active: false }
    if (committing) return { ok: false, busy: true }
    return addPoint(point, meta)
  }

  /**
   * 命令行输入（dock 的 beforeSubmit/调试钩子）。
   *
   * 返回 `null` 表示“当前没有绘制会话，交回普通命令解析”；否则返回
   * `{ok, output, close:false, executed:false}`——取点/结束/选项都**不**记入
   * “重复上一命令”，空 Enter 也不会重复上一条命令。
   */
  function submitInput(text) {
    if (!isActive()) return null
    if (committing) {
      return { ok: false, output: '正在写入曲线，请稍候…', close: false, executed: false }
    }
    const raw = typeof text === 'string' ? text.trim() : ''
    if (raw === '') return submitEnter()
    const lower = raw.toLowerCase()
    // 弧的取点口径切换（P267）：还没取点时输入 C/圆心 才生效，取点后 C
    // 没有意义，交给下面的无效坐标提示。
    if (mode === 'arc' && points.length === 0 && (lower === 'c' || lower === 'center' || raw === '圆心')) {
      setArcMode('center')
      return {
        ok: true,
        output: '弧：已切换为「圆心 → 起点 → 终点」；点击视口或输入坐标继续。',
        close: false,
        executed: false,
      }
    }
    if (lower === 'c' || lower === 'close' || raw === '闭合') return submitClose()
    if (lower === 'e' || lower === 'end' || raw === '结束') return submitEnter()
    if (lower === 'x' || lower === 'esc' || lower === 'cancel' || raw === '取消') {
      cancel()
      return { ok: true, output: '已取消绘制（未写入文档）。', close: false, executed: false }
    }
    const parsed = parseDrawPoint(raw, { lastPoint: lastPoint(), cplane: getCPlane() })
    if (parsed.ok !== true) {
      showError(parsed.message)
      return { ok: false, output: parsed.message, close: false, executed: false }
    }
    const added = addPoint(parsed.point, {})
    if (added.ok !== true) {
      return { ok: false, output: added.message, close: false, executed: false }
    }
    if (added.committing === true) {
      return {
        ok: true,
        output: `已取点 ${formatDrawPoint(points[points.length - 1])}，正在创建${modeLabel(mode)}…`,
        close: false,
        executed: false,
      }
    }
    const point = points[points.length - 1]
    const nextStep =
      mode === 'polyline'
        ? '；继续输入坐标，或 Enter 结束 / C 闭合 / Backspace 撤上一点。'
        : CONTINUOUS_MODES.includes(mode)
          ? '；继续输入坐标，或 Enter 结束 / Backspace 撤上一点。'
          : mode === 'point'
            ? '；点击/输入后立即创建。'
            : `；请继续输入${mode === 'circle' ? '半径点' : mode === 'ellipse' ? '长轴/短轴端点' : mode === 'arc' ? '下一点' : '下一点'}坐标。`
    return {
      ok: true,
      output:
        `已取点 ${points.length}：${formatDrawPoint(point)}（${parsed.relative ? '相对' : '绝对'}坐标）` +
        nextStep,
      close: false,
      executed: false,
    }
  }

  /** 切换弧的取点口径（仅取点前；已取点时返回 false，避免半途改语义）。 */
  function setArcMode(next) {
    if (mode !== 'arc' || points.length > 0) return false
    arcMode = next === 'center' ? 'center' : 'three-point'
    renderPrompt()
    updatePreview()
    return true
  }

  function submitEnter() {
    if (CONTINUOUS_MODES.includes(mode)) {
      if (points.length < 2) {
        const message = `${modeLabel(mode)}至少需要 2 个点（当前 ${points.length} 个）。`
        say(message, 'warn')
        showError(message)
        return { ok: false, output: message, close: false, executed: false }
      }
      const started = finishContinuous()
      return {
        ok: true,
        output: started.output ?? `正在创建${modeLabel(mode)}…`,
        close: false,
        executed: false,
      }
    }
    if (mode === 'line') {
      const message = '直线需要起点和终点：请继续取点，或按 Esc 取消。'
      say(message, 'warn')
      showError(message)
      return { ok: false, output: message, close: false, executed: false }
    }
    const needed = FIXED_POINT_MODES[mode] ?? 1
    const message = `${modeLabel(mode)}需要 ${needed} 个点（当前 ${points.length} 个）：请继续取点，或按 Esc 取消。`
    say(message, 'warn')
    showError(message)
    return { ok: false, output: message, close: false, executed: false }
  }

  function submitClose() {
    if (mode !== 'polyline') {
      const message = '只有多段线支持闭合（C）。'
      showError(message)
      return { ok: false, output: message, close: false, executed: false }
    }
    if (points.length < 3) {
      const message = `闭合多段线至少需要 3 个点（当前 ${points.length} 个）。`
      say(message, 'warn')
      showError(message)
      return { ok: false, output: message, close: false, executed: false }
    }
    const started = closePolyline()
    return {
      ok: true,
      output: started.output ?? '正在创建闭合多段线…',
      close: false,
      executed: false,
    }
  }

  function finishPolyline() {
    if (mode !== 'polyline') return { ok: false, message: '当前不在多段线绘制模式。' }
    return finishContinuous()
  }

  /** 连续模式（多段线/样条/控制点曲线）的 Enter 结束：先校验再一条 create。 */
  function finishContinuous() {
    if (!CONTINUOUS_MODES.includes(mode)) {
      return { ok: false, message: `当前不在连续取点模式（${modeLabel(mode)}）。` }
    }
    const built = buildDrawPayload(mode, points, false, { cplane: getCPlane(), arcMode })
    if (built.ok !== true) {
      say(built.message, 'warn')
      showError(built.message)
      return { ok: false, message: built.message, output: built.message }
    }
    return commit(modeLabel(mode))
  }

  function closePolyline() {
    if (mode !== 'polyline') return { ok: false, message: '当前不在多段线绘制模式。' }
    const built = buildDrawPayload(mode, points, true, { cplane: getCPlane(), arcMode })
    if (built.ok !== true) {
      say(built.message, 'warn')
      showError(built.message)
      return { ok: false, message: built.message, output: built.message }
    }
    closed = true
    renderPrompt()
    return commit('闭合多段线')
  }

  /** 一次 create = 一条 undo；成功后清会话并保留服务端选中新曲线。 */
  async function commit(label) {
    if (committing) return { ok: false, busy: true }
    const built = buildDrawPayload(mode, points, closed, { cplane: getCPlane(), arcMode })
    if (built.ok !== true) {
      say(built.message, 'warn')
      showError(built.message)
      return { ok: false, message: built.message }
    }
    committing = true
    renderPrompt()
    let result
    try {
      result = await session.create(built.payload)
    } catch (error) {
      result = { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
    committing = false
    if (result?.ok !== true) {
      const message =
        typeof result?.message === 'string' && result.message !== ''
          ? result.message
          : '创建曲线失败。'
      say(message, 'error')
      showError(`创建失败：${message}`)
      refresh()
      return { ok: false, message }
    }
    const id = typeof result.id === 'string' && result.id !== '' ? result.id : null
    if (id !== null) {
      try {
        session.select(id)
      } catch {
        // create 已经选中服务端返回的新 id；重复选中失败不改变成功事实。
      }
    }
    const countText = mode === 'point' ? '1 个点' : `${points.length} 点`
    const output = `已创建${label}${id === null ? '' : ` ${id}`}（${countText}，坐标直写；一条 undo）。`
    reset()
    say(output, 'info')
    refresh()
    return { ok: true, id, output }
  }

  /**
   * Backspace：撤掉最近取点。返回 true 表示事件已被消费（dock 据此拦默认删除）。
   */
  function backspace() {
    if (!isActive() || committing) return false
    if (points.length === 0) {
      showError(`${modeLabel(mode)}还没有取点，没有可撤的点。`)
      return true
    }
    points.pop()
    closed = false
    cursor = lastPoint()
    lastError = ''
    updatePreview()
    renderPrompt()
    setHint(
      points.length === 0
        ? `${modeLabel(mode)}：已撤到起点之前，请重新指定起点。`
        : `${modeLabel(mode)}：已撤销最后一个点（剩余 ${points.length} 点）。`,
    )
    return true
  }

  /**
   * 取消：零写入。`silent:true` 时由调用方（dock）负责提示，避免 toast + 历史
   * 两条同义反馈。
   */
  function cancel(cancelOptions = {}) {
    if (!isActive()) return false
    const hadPoints = points.length
    const label = modeLabel(mode)
    reset()
    refresh()
    if (cancelOptions?.silent !== true) {
      say(`已取消${label}绘制（${hadPoints} 个取点，未写入文档）。`, 'info')
    }
    return true
  }

  /** 视口重挂/重绘后重新挂上预览与拾取状态。 */
  function refreshPreview() {
    if (!isActive()) return false
    setPicking(true)
    try {
      viewport()?.setDrawActive?.(true)
    } catch {
      // 视口未挂载。
    }
    updatePreview()
    renderPrompt()
    return true
  }

  function state() {
    const shape = drawPreviewShape(mode, points, cursor, { cplane: getCPlane(), arcMode })
    return {
      active: isActive(),
      mode,
      arcMode,
      points: points.map(copyPoint),
      closed,
      cursor: cursor === null ? null : copyPoint(cursor),
      preview: shape.markers,
      previewPath: shape.path,
      committing,
      prompt: promptText,
      error: lastError,
    }
  }

  function dispose() {
    reset()
  }

  return {
    start,
    handleMove,
    handlePick,
    submitInput,
    backspace,
    cancel,
    finishPolyline,
    closePolyline,
    refreshPreview,
    isActive,
    getMode: () => mode,
    getPicked: () => points.map(copyPoint),
    getLastPoint: () => (lastPoint() === null ? null : copyPoint(lastPoint())),
    state,
    dispose,
  }
}
