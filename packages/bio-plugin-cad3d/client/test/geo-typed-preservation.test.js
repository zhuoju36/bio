/**
 * R4 保型回归：每种曲线 ≥10 条随机尺寸，执行变换/拆分/修剪/连接/反转/偏移，
 * 统计**类型直方图 + 几何误差**与 3dm 导出→重导入类型计数。
 *
 * 规则（与任务书一致，不伪造保型）：
 *  - line/polyline/polycurve 在任意仿射下保型；
 *  - arc/ellipse 在移动/旋转/等比缩放/镜像下保型；**非等比缩放显式降级
 *    NURBS 并 warning**，计入 `downgraded`（不计入保型率分母）；
 *  - split/trim/reverse/edit 保持原类型；join（同端点）结果是一条 polycurve；
 *  - offset：圆弧解析保型；非圆椭圆显式近似（offset-curve）；其它类型明确拒绝
 *    （计入 `refused`，不计入分母）；
 *  - 几何误差 = 两条密度采样折线双向最大点—折线距离；类型/误差任一失败都计数。
 *
 * 结果写 `os.tmpdir()/r4-preservation-results.json`（真机报告取这份数字）。
 */

import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { test } from 'node:test'

import { GeoStore } from '../../../bio-geo-model/src/store.ts'
import { export3dm, import3dm } from '../../../bio-3dm/src/index.ts'

import {
  curveShapeEndpoints,
  curveShapeHistogram,
  curveShapeIsClosed,
  curveShapeLength,
  curveShapeSubRange,
  editCurveShape,
  joinCurveShapes,
  offsetCurveShape,
  planeBasisOf,
  reverseCurveShape,
  sampleCurveShape,
  splitCurveShape,
  transformCurveShape,
} from '../geo-typed-curve.js'

/* ─────────────────────────── 随机夹具 ─────────────────────────── */

/** mulberry32：固定种子 = 可复现的随机尺寸。 */
function createRandom(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const random = createRandom(0x5eed1234)
const between = (min, max) => min + (max - min) * random()
const point3 = (scale = 6) => [between(-scale, scale), between(-scale, scale), between(-scale, scale)]

/** 随机平面法向（避免极端接近 ±Z 时基退化，直接按球面取）。 */
function randomNormal() {
  const theta = between(0, Math.PI * 2)
  const z = between(-0.9, 0.9)
  const r = Math.sqrt(1 - z * z)
  return [r * Math.cos(theta), r * Math.sin(theta), z]
}

function makeLine() {
  let start = point3()
  let end = point3()
  while (Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2]) < 0.5) {
    end = point3()
  }
  return { kind: 'line', start, end }
}

function makeArc(full = false) {
  const center = point3()
  const normal = randomNormal()
  const basis = planeBasisOf(normal)
  const startAngle = between(0, Math.PI * 2)
  const sweep = full ? Math.PI * 2 : between(0.2, Math.PI * 1.6)
  return {
    kind: 'arc',
    center,
    normal,
    xAxis: basis.u,
    radius: between(0.3, 4),
    startAngle,
    endAngle: startAngle + sweep,
  }
}

function makeEllipse(full = false) {
  const center = point3()
  const normal = randomNormal()
  const basis = planeBasisOf(normal)
  const rotation = between(0, Math.PI * 2)
  const xAxis = [
    basis.u[0] * Math.cos(rotation) + basis.v[0] * Math.sin(rotation),
    basis.u[1] * Math.cos(rotation) + basis.v[1] * Math.sin(rotation),
    basis.u[2] * Math.cos(rotation) + basis.v[2] * Math.sin(rotation),
  ]
  const majorRadius = between(0.6, 4)
  const minorRadius = majorRadius * between(0.3, 0.95)
  const startAngle = between(0, Math.PI * 2)
  const sweep = full ? Math.PI * 2 : between(0.3, Math.PI * 1.4)
  return {
    kind: 'ellipse',
    center,
    normal,
    xAxis,
    majorRadius,
    minorRadius,
    startAngle,
    endAngle: startAngle + sweep,
  }
}

function makePolyline() {
  const vertices = []
  let cursor = point3()
  const count = Math.floor(between(3, 7))
  for (let index = 0; index < count; index += 1) {
    cursor = [cursor[0] + between(-2, 2), cursor[1] + between(-2, 2), cursor[2] + between(-2, 2)]
    vertices.push([...cursor])
  }
  return { kind: 'polyline', vertices, closed: random() < 0.3 }
}

function makePolycurve() {
  const line = makeLine()
  const arc = makeArc(false)
  return {
    kind: 'polycurve',
    segments: [line, arc],
    continuity: 'g0',
    closed: false,
  }
}

/** clamped uniform 的 3 次 NURBS（5 极点）：knots [0,1,2]、mult [4,1,4]。 */
function makeNurbs() {
  return {
    kind: 'nurbs-curve',
    degree: 3,
    controlPoints: Array.from({ length: 5 }, () => point3()),
    knots: [0, 1, 2],
    multiplicities: [4, 1, 4],
    periodic: false,
  }
}

function makeFixtures(perType = 12, { fullEllipse = false } = {}) {
  const fixtures = []
  for (let index = 0; index < perType; index += 1) {
    fixtures.push({ type: 'line', shape: makeLine() })
    fixtures.push({ type: 'arc', shape: makeArc(false) })
    fixtures.push({ type: 'circle', shape: makeArc(true) })
    fixtures.push({ type: 'ellipse', shape: makeEllipse(fullEllipse) })
    fixtures.push({ type: 'polyline', shape: makePolyline() })
    fixtures.push({ type: 'polycurve', shape: makePolycurve() })
    fixtures.push({ type: 'nurbs', shape: makeNurbs() })
  }
  return fixtures
}

/* ─────────────────────────── 几何误差 ─────────────────────────── */

const SAMPLE_COUNT = 512

function sampleOf(shape) {
  return sampleCurveShape(shape, SAMPLE_COUNT).points
}

/** 点到折线的最近距离（线段投影）。 */
function pointToPolyline(point, points) {
  if (points.length === 0) return Infinity
  if (points.length === 1) {
    return Math.hypot(point[0] - points[0][0], point[1] - points[0][1], point[2] - points[0][2])
  }
  let best = Infinity
  for (let index = 0; index + 1 < points.length; index += 1) {
    const a = points[index]
    const b = points[index + 1]
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
    const ap = [point[0] - a[0], point[1] - a[1], point[2] - a[2]]
    const denominator = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2]
    const t =
      denominator > 0
        ? Math.min(1, Math.max(0, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / denominator))
        : 0
    const q = [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t]
    const gap = Math.hypot(point[0] - q[0], point[1] - q[1], point[2] - q[2])
    if (gap < best) best = gap
  }
  return best
}

/** 两组折线的双向最大点—折线距离。 */
function maxDeviationOfPointSets(left, right) {
  let worst = 0
  for (const point of left) worst = Math.max(worst, pointToPolyline(point, right))
  for (const point of right) worst = Math.max(worst, pointToPolyline(point, left))
  return worst
}

/* ─────────────────────────── 操作定义 ─────────────────────────── */

const MOVE_DELTA = [3.5, -2.25, 1.75]
const MOVE_MAPPER = {
  mapPoint: (point) => [point[0] + MOVE_DELTA[0], point[1] + MOVE_DELTA[1], point[2] + MOVE_DELTA[2]],
  mapVector: (vector) => [...vector],
  uniform: true,
  scale: 1,
}

const ROTATE_ANGLE = 0.7
const ROTATE_CENTER = [1.25, -0.5, 0.75]
const ROTATE_MAPPER = (() => {
  const cos = Math.cos(ROTATE_ANGLE)
  const sin = Math.sin(ROTATE_ANGLE)
  const rotate = (vector) => [
    vector[0] * cos - vector[1] * sin,
    vector[0] * sin + vector[1] * cos,
    vector[2],
  ]
  return {
    mapPoint: (point) => {
      const local = [
        point[0] - ROTATE_CENTER[0],
        point[1] - ROTATE_CENTER[1],
        point[2] - ROTATE_CENTER[2],
      ]
      const rotated = rotate(local)
      return [
        rotated[0] + ROTATE_CENTER[0],
        rotated[1] + ROTATE_CENTER[1],
        rotated[2] + ROTATE_CENTER[2],
      ]
    },
    mapVector: rotate,
    uniform: true,
    scale: 1,
  }
})()

const SCALE_FACTOR = 1.6
const UNIFORM_SCALE_MAPPER = {
  mapPoint: (point) => [point[0] * SCALE_FACTOR, point[1] * SCALE_FACTOR, point[2] * SCALE_FACTOR],
  mapVector: (vector) => [
    vector[0] * SCALE_FACTOR,
    vector[1] * SCALE_FACTOR,
    vector[2] * SCALE_FACTOR,
  ],
  uniform: true,
  scale: SCALE_FACTOR,
}

const NONUNIFORM_FACTOR = 2.2
const NONUNIFORM_SCALE_MAPPER = {
  mapPoint: (point) => [point[0] * NONUNIFORM_FACTOR, point[1], point[2]],
  mapVector: (vector) => [vector[0] * NONUNIFORM_FACTOR, vector[1], vector[2]],
  uniform: false,
  scale: NONUNIFORM_FACTOR,
}

const MIRROR_MAPPER = {
  mapPoint: (point) => [-point[0], point[1], point[2]],
  mapVector: (vector) => [-vector[0], vector[1], vector[2]],
  uniform: true,
  reversed: true,
  scale: 1,
}

/** 每种操作对原 shape 的期望类型（null = 明确不支持/内核路径，不计入）。 */
function expectedKindFor(operation, type) {
  if (operation === 'move' || operation === 'rotate' || operation === 'uniform-scale') {
    return type === 'circle' ? 'arc' : type
  }
  if (operation === 'nonuniform-scale') {
    // arc/circle/ellipse 显式降级；其余保型。
    return ['arc', 'circle', 'ellipse'].includes(type) ? 'nurbs-curve' : type
  }
  if (operation === 'mirror' || operation === 'reverse' || operation === 'edit') {
    return type === 'circle' ? 'arc' : type
  }
  if (operation === 'join') return 'polycurve'
  return null
}

function resultShapesOf(operation, shape) {
  if (operation === 'move') {
    const result = transformCurveShape(shape, MOVE_MAPPER)
    return result.ok === true ? { shapes: [result.shape] } : { error: result.message }
  }
  if (operation === 'rotate') {
    const result = transformCurveShape(shape, ROTATE_MAPPER)
    return result.ok === true ? { shapes: [result.shape] } : { error: result.message }
  }
  if (operation === 'uniform-scale') {
    const result = transformCurveShape(shape, UNIFORM_SCALE_MAPPER)
    return result.ok === true ? { shapes: [result.shape] } : { error: result.message }
  }
  if (operation === 'nonuniform-scale') {
    const result = transformCurveShape(shape, NONUNIFORM_SCALE_MAPPER)
    return result.ok === true
      ? { shapes: [result.shape], downgraded: result.downgraded, warnings: result.warnings }
      : { error: result.message }
  }
  if (operation === 'mirror') {
    const result = transformCurveShape(shape, MIRROR_MAPPER)
    return result.ok === true ? { shapes: [result.shape] } : { error: result.message }
  }
  if (operation === 'split') {
    if (shape.kind === 'nurbs-curve') return { refused: 'NURBS 按参数拆分由内核 trimmed-curve 表达' }
    if (curveShapeIsClosed(shape) && shape.kind !== 'arc' && shape.kind !== 'ellipse') {
      return { refused: '闭合折线/复合曲线不在参数中点拆分（避免跨接缝）' }
    }
    const result = splitCurveShape(shape, [0.5])
    if (result.ok !== true) return { refused: result.message }
    return { shapes: result.shapes }
  }
  if (operation === 'trim') {
    if (shape.kind === 'nurbs-curve') return { refused: 'NURBS 修剪由内核 trimmed-curve 表达' }
    const piece = curveShapeSubRange(shape, 0.25, 0.75)
    return piece === undefined ? { refused: '子区间不可表达' } : { shapes: [piece] }
  }
  if (operation === 'reverse') {
    const reversed = reverseCurveShape(shape)
    return reversed === undefined ? { refused: '该类型不支持反转' } : { shapes: [reversed] }
  }
  if (operation === 'edit') {
    if (shape.kind === 'polycurve') return { refused: '复合曲线逐段由 split/join 管理' }
    let patch
    if (shape.kind === 'line') {
      patch = { end: [shape.end[0] + 1, shape.end[1], shape.end[2]] }
    } else if (shape.kind === 'arc') {
      patch = { radius: shape.radius * 1.1 }
    } else if (shape.kind === 'ellipse') {
      patch = { majorRadius: shape.majorRadius * 1.05 }
    } else if (shape.kind === 'polyline') {
      patch = { addVertexAfter: 1, vertex: [shape.vertices[1][0] + 0.1, shape.vertices[1][1], shape.vertices[1][2]] }
    } else {
      patch = { weights: shape.controlPoints.map((_, index) => (index === 1 ? 1.5 : 1)) }
    }
    const edited = editCurveShape(shape, patch)
    return edited.ok === true ? { shapes: [edited.shape] } : { error: edited.message }
  }
  if (operation === 'join') {
    if (curveShapeIsClosed(shape)) return { refused: '闭合曲线没有自由端点' }
    const ends = curveShapeEndpoints(shape)
    if (ends === undefined) return { refused: '端点无法计算' }
    const partner = {
      kind: 'line',
      start: [...ends.end],
      end: [ends.end[0] + 1, ends.end[1] + 0.5, ends.end[2]],
    }
    const joined = joinCurveShapes([shape, partner])
    return joined.ok === true ? { shapes: [joined.shape] } : { error: joined.message }
  }
  if (operation === 'offset') {
    const offset = offsetCurveShape(shape, 0.5)
    if (offset.ok === true) {
      return {
        shapes: [offset.shape],
        warnings: offset.warning === undefined ? [] : [offset.warning],
      }
    }
    if (offset.approximate === true) {
      return { approximate: true, warnings: [offset.message], refused: offset.message }
    }
    return { refused: offset.message }
  }
  return { refused: `未知操作 ${operation}` }
}

/**
 * 操作后的几何误差。变换类用**独立映射后的原采样点**作期望；split/trim/
 * reverse/join 用原采样点集合（split/reverse 覆盖同一几何，trim 只比较
 * result→原曲线），保证不是“自己和自己比”。
 */
function geometryErrorOf(operation, originalShape, resultShapes) {
  const originalPoints = sampleOf(originalShape)
  const resultPoints = resultShapes.flatMap((shape) => sampleOf(shape))
  if (operation === 'move') {
    return maxDeviationOfPointSets(originalPoints.map((point) => MOVE_MAPPER.mapPoint(point)), resultPoints)
  }
  if (operation === 'rotate') {
    return maxDeviationOfPointSets(originalPoints.map((point) => ROTATE_MAPPER.mapPoint(point)), resultPoints)
  }
  if (operation === 'uniform-scale') {
    return maxDeviationOfPointSets(
      originalPoints.map((point) => UNIFORM_SCALE_MAPPER.mapPoint(point)),
      resultPoints,
    )
  }
  if (operation === 'nonuniform-scale') {
    return maxDeviationOfPointSets(
      originalPoints.map((point) => NONUNIFORM_SCALE_MAPPER.mapPoint(point)),
      resultPoints,
    )
  }
  if (operation === 'mirror') {
    return maxDeviationOfPointSets(originalPoints.map((point) => MIRROR_MAPPER.mapPoint(point)), resultPoints)
  }
  if (operation === 'reverse') {
    return maxDeviationOfPointSets(originalPoints, resultPoints)
  }
  if (operation === 'join') {
    // 加入的 partner 线是结果的一部分；期望点集 = 原曲线 + partner。
    const ends = curveShapeEndpoints(originalShape)
    if (ends === undefined) return 0
    const partner = {
      kind: 'line',
      start: [...ends.end],
      end: [ends.end[0] + 1, ends.end[1] + 0.5, ends.end[2]],
    }
    return maxDeviationOfPointSets([...originalPoints, ...sampleOf(partner)], resultPoints)
  }
  if (operation === 'split') {
    return maxDeviationOfPointSets(originalPoints, resultPoints)
  }
  if (operation === 'trim') {
    let worst = 0
    for (const point of resultPoints) worst = Math.max(worst, pointToPolyline(point, originalPoints))
    return worst
  }
  if (operation === 'offset') {
    if (originalShape.kind === 'arc') {
      // 圆弧偏移的期望几何：同圆心/法向/参考轴、半径 +0.5 的原类型曲线。
      const expectedShape = { ...originalShape, radius: originalShape.radius + 0.5 }
      return maxDeviationOfPointSets(sampleOf(expectedShape), resultPoints)
    }
    return 0
  }
  return 0
}

/* ─────────────────────────── 回归执行 ─────────────────────────── */

// 采样 512 段后，弦高误差 ≈ r(π/512)²/2；6 m 场景下 < 3e-4 m。
// 保型断言用 1e-3 留 3 倍余量，报告里另列实测最大几何误差。
const GEOMETRY_TOLERANCE = 1e-3
const OPERATIONS = [
  'move',
  'rotate',
  'uniform-scale',
  'nonuniform-scale',
  'mirror',
  'split',
  'trim',
  'reverse',
  'edit',
  'join',
  'offset',
]

function typeOfShape(shape) {
  return shape.kind === 'arc' && Math.abs(shape.endAngle - shape.startAngle) >= Math.PI * 2 - 1e-9
    ? 'arc'
    : shape.kind
}

function expectedTypeForFixture(fixture, operation) {
  const base = fixture.type === 'nurbs' ? 'nurbs-curve' : fixture.type
  if (operation === 'join') return 'polycurve'
  if (operation === 'nonuniform-scale' && ['arc', 'circle', 'ellipse'].includes(fixture.type)) {
    return 'nurbs-curve'
  }
  if (fixture.type === 'circle') return 'arc'
  if (operation === 'offset') {
    if (fixture.type === 'arc' || fixture.type === 'circle') return 'arc'
    if (fixture.type === 'ellipse') return 'ellipse'
    return null
  }
  return base
}

test('保型回归：每类 12 条随机曲线 × 11 种操作，保型率 ≥95%，几何误差 ≤1e-3（采样分辨率）', () => {
  const fixtures = makeFixtures(12)
  const stats = {
    total: 0,
    applied: 0,
    preserved: 0,
    failed: 0,
    downgraded: 0,
    approximated: 0,
    refused: 0,
    maxGeometryError: 0,
    failures: [],
    byType: {},
    byOperation: {},
  }
  for (const fixture of fixtures) {
    for (const operation of OPERATIONS) {
      stats.total += 1
      const typeStats = (stats.byType[fixture.type] ??= {
        total: 0,
        applied: 0,
        preserved: 0,
        failed: 0,
        downgraded: 0,
        refused: 0,
      })
      const opStats = (stats.byOperation[operation] ??= {
        total: 0,
        applied: 0,
        preserved: 0,
        failed: 0,
        downgraded: 0,
        refused: 0,
      })
      typeStats.total += 1
      opStats.total += 1
      const outcome = resultShapesOf(operation, fixture.shape)
      if (outcome.approximate === true) {
        // 非圆椭圆的精确偏移不是椭圆：显式走内核近似（UI 落 offset-curve +
        // warning），不计入保型率分母，必须带 warning 文案。
        stats.approximated += 1
        typeStats.approximated = (typeStats.approximated ?? 0) + 1
        opStats.approximated = (opStats.approximated ?? 0) + 1
        if (!Array.isArray(outcome.warnings) || outcome.warnings.length === 0) {
          stats.failures.push({
            fixture: fixture.type,
            operation,
            reason: '近似偏移没有 warning',
          })
          stats.failed += 1
        }
        continue
      }
      if (outcome.refused !== undefined) {
        stats.refused += 1
        typeStats.refused += 1
        opStats.refused += 1
        continue
      }
      if (outcome.error !== undefined) {
        stats.failed += 1
        typeStats.failed += 1
        opStats.failed += 1
        stats.failures.push({ fixture: fixture.type, operation, reason: outcome.error })
        continue
      }
      stats.applied += 1
      typeStats.applied += 1
      opStats.applied += 1
      const downgraded = outcome.downgraded === true
      if (downgraded) {
        stats.downgraded += 1
        typeStats.downgraded += 1
        opStats.downgraded += 1
        if (!Array.isArray(outcome.warnings) || outcome.warnings.length === 0) {
          stats.failures.push({
            fixture: fixture.type,
            operation,
            reason: '显式降级却没有 warning',
          })
          stats.failed += 1
          typeStats.failed += 1
          opStats.failed += 1
          continue
        }
        // 降级不计入保型率分母，但几何仍必须正确。
      }
      const expected = expectedTypeForFixture(fixture, operation)
      const actualKinds = outcome.shapes.map(typeOfShape)
      const typeOk = expected !== null && actualKinds.every((kind) => kind === expected)
      if (!typeOk) {
        stats.failed += 1
        typeStats.failed += 1
        opStats.failed += 1
        stats.failures.push({
          fixture: fixture.type,
          operation,
          reason: `类型 ${actualKinds.join('/')} ≠ 期望 ${String(expected)}`,
        })
        continue
      }
      const error = geometryErrorOf(operation, fixture.shape, outcome.shapes)
      stats.maxGeometryError = Math.max(stats.maxGeometryError, error)
      if (!(error <= GEOMETRY_TOLERANCE)) {
        stats.failed += 1
        typeStats.failed += 1
        opStats.failed += 1
        stats.failures.push({
          fixture: fixture.type,
          operation,
          reason: `几何误差 ${error} > ${GEOMETRY_TOLERANCE}`,
        })
        continue
      }
      if (!downgraded) {
        stats.preserved += 1
        typeStats.preserved += 1
        opStats.preserved += 1
      }
    }
  }
  // 任务口径：保型率分母不含显式降级（非等比缩放 arc/ellipse）。
  const rate = stats.preserved / (stats.applied - stats.downgraded)
  const result = {
    generatedAt: new Date().toISOString(),
    perType: 12,
    operations: OPERATIONS,
    totalRuns: stats.total,
    totalRunsExpected: fixtures.length * OPERATIONS.length,
    applied: stats.applied,
    preserved: stats.preserved,
    downgraded: stats.downgraded,
    approximated: stats.approximated,
    refused: stats.refused,
    failed: stats.failed,
    maxGeometryError: stats.maxGeometryError,
    geometryTolerance: GEOMETRY_TOLERANCE,
    preservationRate: rate,
    failures: stats.failures,
    byType: stats.byType,
    byOperation: stats.byOperation,
  }
  writeFileSync(join(tmpdir(), 'r4-preservation-results.json'), JSON.stringify(result, null, 2))
  console.log('R4 preservation summary', JSON.stringify({
    applied: stats.applied,
    preserved: stats.preserved,
    downgraded: stats.downgraded,
    approximated: stats.approximated,
    refused: stats.refused,
    failed: stats.failed,
    maxGeometryError: stats.maxGeometryError,
    rate,
  }))
  assert.equal(stats.failed, 0, JSON.stringify(stats.failures.slice(0, 5), null, 2))
  assert.ok(rate >= 0.95, `保型率 ${rate} < 0.95`)
  assert.ok(stats.downgraded > 0, '非等比缩放 arc/ellipse 必须产生显式降级')
  assert.ok(stats.approximated > 0, '非圆椭圆的 offset 必须显式近似并 warning')
})

test('3dm 导出→重导入：类型计数一致率 ≥99%（整椭圆；椭圆弧为已知降级）', () => {
  const fixtures = makeFixtures(12, { fullEllipse: true })
  const store = new GeoStore()
  store.createObjects(fixtures.map((fixture) => fixture.shape))
  const before = curveShapeHistogram(
    store.documentRef.objects.map((object) => {
      const { id: _id, layerId: _layerId, style: _style, ...shape } = object
      return shape
    }),
  )
  const exported = export3dm(store.documentRef)
  const imported = import3dm(exported.bytes)
  const importedShapes = imported.document.objects
    .filter((object) =>
      ['line', 'arc', 'ellipse', 'polyline', 'polycurve', 'nurbs-curve'].includes(object.kind),
    )
    .map((object) => {
      const { id: _id, layerId: _layerId, style: _style, ...shape } = object
      return shape
    })
  const after = curveShapeHistogram(importedShapes)
  const total = Object.values(before).reduce((sum, count) => sum + count, 0)
  const matched = Object.keys(before).reduce(
    (sum, kind) => sum + Math.min(before[kind], after[kind] ?? 0),
    0,
  )
  const rate = matched / total
  const result = {
    before,
    after,
    total,
    matched,
    rate,
    exportWarnings: exported.warnings,
    importWarnings: imported.warnings,
  }
  writeFileSync(join(tmpdir(), 'r4-preservation-3dm.json'), JSON.stringify(result, null, 2))
  console.log('R4 3dm round-trip', JSON.stringify(result))
  assert.ok(rate >= 0.99, `3dm 类型计数一致率 ${rate} < 0.99：${JSON.stringify({ before, after })}`)
  assert.deepEqual(after, before)
  // 二次往返稳定：不出现“第一次丢类型、第二次又变回来”。
  const second = import3dm(export3dm(imported.document).bytes)
  const third = curveShapeHistogram(
    second.document.objects.map((object) => {
      const { id: _id, layerId: _layerId, style: _style, ...shape } = object
      return shape
    }),
  )
  assert.deepEqual(third, after)
})
