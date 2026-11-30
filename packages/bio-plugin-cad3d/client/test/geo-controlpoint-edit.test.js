/**
 * 控制点多选 / 批量编辑纯函数测试（P292）。
 *
 * 钉住的是“选中集合 → 补丁”的契约，不依赖 DOM/three/服务端：
 *  - 集合归一化/去重/坏序号丢弃、质心；
 *  - 窗口/交叉框选（页面坐标由视口投影后传入）；
 *  - 平移/旋转/缩放：虚拟控制点写曲线字段、点引用写 point 对象、半径约束；
 *  - 批量删除：跨曲线/跨组倒序、共享点只解引用、最小值保护；
 *  - 命令行坐标解析（dx,dy,dz / @dx,dy / w、a 绝对坐标）与方向键 nudge。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CONTROL_POINT_NUDGE_STEP,
  controlPointBounds,
  controlPointCentroid,
  controlPointMoveSpec,
  controlPointNudgeDelta,
  controlPointScreenBoxSelect,
  controlPointSelectionText,
  controlPointTransformPositions,
  controlPointTransformSpec,
  deleteControlPointsSpec,
  looksLikeControlPointCoordinates,
  normalizeControlPointSelectionSet,
  parseControlPointMoveInput,
  parseControlPointNudgeStep,
} from '../geo-controlpoint-edit.js'

const LAYER = { id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }

function makeDocument(objects, options = {}) {
  return {
    format: 'bio-arch',
    version: 4,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ ...LAYER }],
    currentLayerId: 'ly-1',
    counters: options.counters ?? { point: 10, curve: 10, surface: 10, mesh: 0, layer: 1 },
    objects,
  }
}

const point = (id, position) => ({ kind: 'point', id, layerId: 'ly-1', point: position })
const polyline = (id, points, closed = false) => ({
  kind: 'polyline',
  id,
  layerId: 'ly-1',
  points,
  closed,
})
const line = (id, start, end) => ({ kind: 'line', id, layerId: 'ly-1', start, end })
const circle = (id, center, radius, normal = [0, 0, 1]) => ({
  kind: 'circle',
  id,
  layerId: 'ly-1',
  center,
  radius,
  normal,
})

const entry = (curveId, pointIndex, groupIndex = 0) => ({
  curveId,
  groupIndex,
  pointIndex,
})

const approx = (actual, expected, tolerance = 1e-9) =>
  Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance

test('归一化：跨曲线保序、去重，坏曲线/组/序号静默丢弃', () => {
  const document = makeDocument([
    polyline('cv-1', [[0, 0, 0], [1, 0, 0], [2, 0, 0]]),
    line('cv-2', [0, 1, 0], [2, 1, 0]),
  ])
  const normalized = normalizeControlPointSelectionSet(document, [
    entry('cv-2', 1),
    entry('cv-1', 0),
    entry('cv-2', 1),
    entry('cv-1', 9),
    entry('cv-9', 0),
    entry('cv-1', 0, 3),
    { curveId: 'cv-1', groupIndex: 0, pointIndex: 2 },
  ])
  assert.deepEqual(normalized, [entry('cv-2', 1), entry('cv-1', 0), entry('cv-1', 2)])
  assert.deepEqual(normalizeControlPointSelectionSet(document, 'nope'), [])
  assert.deepEqual(normalizeControlPointSelectionSet(document, []), [])
})

test('质心与包围盒：多曲线平均、空集合返回可读原因', () => {
  const document = makeDocument([
    polyline('cv-1', [[0, 0, 0], [2, 0, 0]]),
    line('cv-2', [0, 2, 0], [0, 4, 0]),
  ])
  const entries = [entry('cv-1', 0), entry('cv-1', 1), entry('cv-2', 1)]
  const centroid = controlPointCentroid(document, entries)
  assert.equal(centroid.ok, true)
  assert.deepEqual(centroid.center, [2 / 3, 4 / 3, 0])
  assert.equal(centroid.count, 3)
  const bounds = controlPointBounds(document, entries)
  assert.deepEqual(bounds.min, [0, 0, 0])
  assert.deepEqual(bounds.max, [2, 4, 0])
  assert.deepEqual(bounds.center, [1, 2, 0])
  assert.equal(controlPointCentroid(document, []).ok, false)
  assert.equal(controlPointCentroid(document, [entry('cv-1', 7)]).ok, false)
})

test('框选：窗口严格在框内；交叉包含标记方块接触的点', () => {
  const markers = [
    { curveId: 'cv-1', groupIndex: 0, pointIndex: 0, x: 10, y: 10 },
    { curveId: 'cv-1', groupIndex: 0, pointIndex: 1, x: 24, y: 10 },
    { curveId: 'cv-1', groupIndex: 0, pointIndex: 2, x: 100, y: 100 },
  ]
  const window = controlPointScreenBoxSelect(markers, {
    start: { x: 0, y: 0 },
    end: { x: 20, y: 20 },
  })
  assert.equal(window.ok, true)
  assert.equal(window.mode, 'window')
  assert.deepEqual(window.entries, [entry('cv-1', 0)])

  // 右 → 左 = 交叉；x=24 在框外但方块（半宽 6px）与边界接触。
  const crossing = controlPointScreenBoxSelect(markers, {
    start: { x: 20, y: 0 },
    end: { x: 0, y: 20 },
  })
  assert.equal(crossing.mode, 'crossing')
  assert.deepEqual(crossing.entries, [entry('cv-1', 0), entry('cv-1', 1)])

  // 坏输入不抛异常。
  assert.equal(controlPointScreenBoxSelect([], null).ok, false)
  assert.equal(controlPointScreenBoxSelect([], { start: {}, end: {} }).ok, false)
})

test('平移：跨曲线虚拟控制点合并成每对象一条 patch', () => {
  const document = makeDocument([
    polyline('cv-1', [[0, 0, 0], [1, 0, 0], [2, 0, 0]]),
    line('cv-2', [0, 1, 0], [2, 1, 0]),
  ])
  const spec = controlPointMoveSpec(
    document,
    [entry('cv-1', 0), entry('cv-1', 2), entry('cv-2', 1)],
    [0.5, -1, 0],
  )
  assert.equal(spec.ok, true)
  assert.equal(spec.count, 3)
  const patches = Object.fromEntries(spec.patches.map((patch) => [patch.id, patch.patch]))
  assert.deepEqual(patches['cv-1'].points, [[0.5, -1, 0], [1, 0, 0], [2.5, -1, 0]])
  assert.deepEqual(patches['cv-2'].end, [2.5, 0, 0])
})

test('平移：圆=圆心+半径手柄同 delta 移动时半径不变', () => {
  const document = makeDocument([circle('cv-1', [5, 5, 0], 2)])
  const spec = controlPointMoveSpec(document, [entry('cv-1', 0), entry('cv-1', 1)], [1, 2, 0])
  assert.equal(spec.ok, true)
  assert.deepEqual(spec.patches[0].patch.center, [6, 7, 0])
  assert.ok(approx(spec.patches[0].patch.radius, 2))
  // 只动圆心：不产生 radius 字段（半径不变，避免无意义写入）。
  const centerOnly = controlPointMoveSpec(document, [entry('cv-1', 0)], [1, 0, 0])
  assert.equal(centerOnly.ok, true)
  assert.deepEqual(centerOnly.patches[0].patch.center, [6, 5, 0])
  assert.equal(centerOnly.patches[0].patch.radius, undefined)
})

test('缩放：半径手柄按质心缩放，圆半径同步', () => {
  const document = makeDocument([circle('cv-1', [5, 5, 0], 2)])
  const spec = controlPointTransformSpec(document, [entry('cv-1', 0), entry('cv-1', 1)], {
    kind: 'scale',
    factor: 2,
    center: [5, 5, 0],
  })
  assert.equal(spec.ok, true)
  assert.deepEqual(spec.patches[0].patch.center, [5, 5, 0])
  assert.ok(approx(spec.patches[0].patch.radius, 4), String(spec.patches[0].patch.radius))
  const positions = controlPointTransformPositions(
    document,
    [entry('cv-1', 1)],
    { kind: 'scale', factor: 2, center: [5, 5, 0] },
  )
  assert.equal(positions.ok, true)
  assert.ok(approx(positions.entries[0].position[0], 9))
})

test('旋转：折线顶点绕质心旋转 90°，预览与补丁同源', () => {
  const document = makeDocument([polyline('cv-1', [[0, 0, 0], [2, 0, 0]])])
  const op = { kind: 'rotate', angle: Math.PI / 2, axis: [0, 0, 1], center: [0, 0, 0] }
  const spec = controlPointTransformSpec(document, [entry('cv-1', 0), entry('cv-1', 1)], op)
  assert.equal(spec.ok, true)
  const points = spec.patches[0].patch.points
  assert.ok(approx(points[0][0], 0) && approx(points[0][1], 0))
  assert.ok(approx(points[1][0], 0) && approx(points[1][1], 2), JSON.stringify(points[1]))
  const preview = controlPointTransformPositions(
    document,
    [entry('cv-1', 1)],
    op,
  )
  assert.ok(approx(preview.entries[0].position[0], 0))
  assert.ok(approx(preview.entries[0].position[1], 2))
})

test('点引用控制点：平移变换写底层 point 对象（曲线随动）', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0]),
    point('pt-2', [2, 0, 0]),
    point('pt-3', [2, 2, 0]),
    polyline('cv-1', ['pt-1', 'pt-2', 'pt-3']),
  ])
  const spec = controlPointMoveSpec(document, [entry('cv-1', 1)], [0, 1, 0])
  assert.equal(spec.ok, true)
  assert.equal(spec.pointIds.length, 1)
  assert.deepEqual(spec.patches, [{ id: 'pt-2', patch: { point: [2, 1, 0] } }])
})

test('只读源链控制点：变换整批拒绝（不做部分写入）', () => {
  const document = makeDocument([
    circle('cv-1', [0, 0, 0], 2),
    { kind: 'trimmed-curve', id: 'cv-2', layerId: 'ly-1', source: 'cv-1', start: 0.1, end: 0.5 },
  ])
  const spec = controlPointMoveSpec(document, [entry('cv-2', 1)], [1, 0, 0])
  assert.equal(spec.ok, false)
  assert.match(spec.reason, /只读|源曲线/)
})

test('批量删除：虚拟折线一次删多个点，只产生一条 points 补丁', () => {
  const document = makeDocument([
    polyline('cv-1', [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]]),
  ])
  const spec = deleteControlPointsSpec(document, [
    entry('cv-1', 3),
    entry('cv-1', 1),
  ])
  assert.equal(spec.ok, true)
  assert.equal(spec.count, 2)
  assert.equal(spec.patches.length, 1)
  assert.deepEqual(spec.patches[0].patch.points, [[0, 0, 0], [2, 0, 0]])
  assert.deepEqual(spec.deleteIds, [])
})

test('批量删除：低于最小点数整批拒绝，零补丁', () => {
  const document = makeDocument([polyline('cv-1', [[0, 0, 0], [1, 0, 0], [2, 0, 0]])])
  const spec = deleteControlPointsSpec(document, [entry('cv-1', 0), entry('cv-1', 2)])
  assert.equal(spec.ok, false)
  assert.match(spec.reason, /最小值|至少/)
})

test('批量删除：跨曲线共享点先解引用、最后一条引用删掉才删点对象', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0]),
    point('pt-2', [1, 0, 0]),
    point('pt-3', [2, 0, 0]),
    point('pt-4', [1, 1, 0]),
    point('pt-5', [1, 2, 0]),
    polyline('cv-1', ['pt-1', 'pt-2', 'pt-3']),
    polyline('cv-2', ['pt-2', 'pt-4', 'pt-5']),
  ])
  const one = deleteControlPointsSpec(document, [entry('cv-1', 1)])
  assert.equal(one.ok, true)
  assert.deepEqual(one.deleteIds, [], '仍被 cv-2 引用，保留点对象')
  assert.deepEqual(one.patches[0].patch.points, ['pt-1', 'pt-3'])

  const both = deleteControlPointsSpec(document, [entry('cv-1', 1), entry('cv-2', 0)])
  assert.equal(both.ok, true)
  assert.deepEqual(both.deleteIds, ['pt-2'])
  assert.equal(both.patches.length, 2)
})

test('坐标输入：dx,dy,dz / @dx,dy 是相对增量，w/a 是绝对坐标', () => {
  const cplane = {
    origin: [10, 0, 0],
    xAxis: [0, 1, 0],
    yAxis: [-1, 0, 0],
    normal: [0, 0, 1],
  }
  const centroid = [1, 2, 0]
  const relative = parseControlPointMoveInput('0.5,-1,2', { cplane, centroid })
  assert.equal(relative.ok, true)
  assert.equal(relative.mode, 'delta')
  // 工作平面 X = 世界 +Y，工作平面 Y = 世界 −X。
  assert.ok(approx(relative.delta[0], 1))
  assert.ok(approx(relative.delta[1], 0.5))
  assert.ok(approx(relative.delta[2], 2))

  const at = parseControlPointMoveInput('@1,2', { cplane, centroid })
  assert.equal(at.ok, true)
  // 工作平面 X = 世界 +Y（×1），Y = 世界 −X（×2）→ (−2, 1)。
  assert.ok(approx(at.delta[0], -2))
  assert.ok(approx(at.delta[1], 1))

  const world = parseControlPointMoveInput('w 5,6,7', { cplane, centroid })
  assert.equal(world.ok, true)
  assert.equal(world.mode, 'absolute')
  assert.deepEqual(world.target, [5, 6, 7])
  assert.deepEqual(world.delta, [4, 4, 7])

  const plan = parseControlPointMoveInput('a 0,0,0', { cplane, centroid })
  assert.equal(plan.ok, true)
  assert.deepEqual(plan.target, [10, 0, 0])

  assert.equal(parseControlPointMoveInput('', { cplane, centroid }).ok, false)
  assert.equal(parseControlPointMoveInput('@x,1', { cplane, centroid }).ok, false)
  assert.equal(parseControlPointMoveInput('w 1', { cplane, centroid }).ok, false)
  assert.equal(parseControlPointMoveInput('w 1,2,3', { cplane, centroid: null }).ok, false)
  assert.equal(parseControlPointMoveInput('@1,2', { cplane, centroid }).relative, true)
})

test('looksLikeControlPointCoordinates：只认坐标形态，不抢命令名', () => {
  for (const text of ['1,2', '@1,2', 'w 1,2,3', 'w1,2,3', 'a0,0', ' -1.5 , 2 ']) {
    assert.equal(looksLikeControlPointCoordinates(text), true, text)
  }
  for (const text of ['', 'line', 'u', 'cp', 'cpmove', '?', 'layer list']) {
    assert.equal(looksLikeControlPointCoordinates(text), false, text)
  }
})

test('nudge：沿工作平面的 X/Y/法向，默认步长 0.1 m', () => {
  const world = { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0] }
  assert.deepEqual(controlPointNudgeDelta(world, 'ArrowRight', undefined), [
    CONTROL_POINT_NUDGE_STEP,
    0,
    0,
  ])
  assert.deepEqual(controlPointNudgeDelta(world, 'ArrowDown', 0.5), [0, -0.5, 0])
  assert.deepEqual(controlPointNudgeDelta(world, 'PageUp', 1), [0, 0, 1])
  const rotated = { origin: [0, 0, 0], xAxis: [0, 1, 0], yAxis: [-1, 0, 0] }
  assert.deepEqual(controlPointNudgeDelta(rotated, 'right', 0.1), [0, 0.1, 0])
  assert.deepEqual(controlPointNudgeDelta(rotated, 'up', 0.1), [-0.1, 0, 0])
  assert.equal(controlPointNudgeDelta(world, 'nope', 0.1), null)
})

test('nudge 步长解析：正有限数；0/负数/NaN/空串拒绝', () => {
  assert.equal(parseControlPointNudgeStep('0.25'), 0.25)
  assert.equal(parseControlPointNudgeStep(1), 1)
  for (const value of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, '', 'abc', null]) {
    assert.equal(parseControlPointNudgeStep(value), null, String(value))
  }
})

test('选中集合摘要：点数 + 曲线数', () => {
  assert.equal(controlPointSelectionText([]), '未选中控制点')
  assert.equal(
    controlPointSelectionText([
      entry('cv-1', 0),
      entry('cv-1', 1),
      entry('cv-2', 0),
    ]),
    '3 个控制点（2 条曲线）',
  )
})
