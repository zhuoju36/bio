/**
 * 捕捉纯函数测试（M7/P197）：全类型候选、优先级、半径、设置、单次状态机。
 *
 * 决策点：
 *  - 曲线端点（endpoint）来自曲线采样；独立点对象才是 `point`（point 与
 *    endpoint 区分，曲线引用的点由曲线给出端点/顶点/节点/中心）；
 *  - 只捕捉可见对象、锁定点给坐标但不给 objectId；
 *  - 屏幕口径：二维/三维纯函数与投影矩阵固定为 10 px/世界单位（200×200 画布）；
 *  - 同屏多候选先按类型优先级（端点 > 交点 > 点 > … > 最近点），再按距离；
 *  - 半径 5–30 px（默认 10）、逐类型开关、单次捕捉命中/未命中后自动关闭。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encodeMeshGeometry, projectPointToScreen } from '../geo-model.js'
import {
  SNAP_GRID_SIZES,
  SNAP_RADIUS_DEFAULT,
  SNAP_RADIUS_MAX,
  SNAP_RADIUS_MIN,
  SNAP_THRESHOLD_PX,
  SNAP_TYPES,
  SNAP_TYPES_WITH_GRID,
  SNAP_TYPE_LABELS,
  SNAP_TYPE_PRIORITY,
  constrainScreenDelta,
  createSnapSettings,
  filterSnapTypes,
  nearestPointOnSegments,
  perpendicularFoot,
  pickSnapCandidate,
  quadrantPoints,
  segmentIntersections,
  snapCandidates,
  snapLabel,
  snapPointToGrid,
  snapRadius,
  tangentPointsFromPoint,
} from '../geo-snap.js'

const LAYER = { id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }

function makeDocument(objects) {
  return {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: [LAYER],
    currentLayerId: 'ly-1',
    counters: { point: 10, curve: 10, surface: 10, mesh: 0, layer: 1 },
    objects,
  }
}

/** 200×200 画布的正交投影：世界 (x,y) → 屏幕 (100+10x, 100−10y)。 */
const VIEW = [0.1, 0, 0, 0, 0, 0.1, 0, 0, 0, 0, 0.1, 0, 0, 0, 0, 1]
const WIDTH = 200
const HEIGHT = 200

/** 世界坐标 → 画布内 CSS 坐标（验收用同一口径）。 */
function screenOf(point) {
  return projectPointToScreen(point, VIEW, WIDTH, HEIGHT)
}

function point(id, position, style) {
  return { kind: 'point', id, layerId: 'ly-1', point: position, ...(style === undefined ? {} : { style }) }
}

function line(id, start, end) {
  return { kind: 'line', id, layerId: 'ly-1', start, end }
}

function candidatesByType(candidates, type) {
  return candidates.filter((candidate) => candidate.type === type)
}

function candidateAt(candidates, type, position) {
  return candidates.find(
    (candidate) => candidate.type === type && candidate.point.every((value, index) => Math.abs(value - position[index]) < 1e-6),
  )
}

/* ── 候选：原有类型的语义升级 ─────────────────────────── */

test('候选：端点来自曲线、独立点=point、中点/中心仍按坐标给', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0]),
    point('pt-2', [2, 0, 0]),
    point('pt-3', [1, 0, 0]),
    point('pt-5', [2, 1, 0]),
    line('cv-1', 'pt-1', 'pt-2'),
    { kind: 'polyline', id: 'cv-2', layerId: 'ly-1', points: ['pt-1', 'pt-3', 'pt-2'] },
    {
      kind: 'circle',
      id: 'cv-3',
      layerId: 'ly-1',
      center: 'pt-1',
      normal: [0, 0, 1],
      radius: 1,
    },
    {
      kind: 'ellipse',
      id: 'cv-4',
      layerId: 'ly-1',
      center: 'pt-2',
      normal: [0, 0, 1],
      majorRadius: 2,
      minorRadius: 1,
      rotation: 0,
    },
    { kind: 'arc', id: 'cv-5', layerId: 'ly-1', start: 'pt-1', through: 'pt-5', end: 'pt-2' },
  ])
  const candidates = snapCandidates(document)
  // 所有点都被曲线引用 → 没有独立的 `point` 候选；端点只来自曲线首末点。
  assert.equal(candidatesByType(candidates, 'point').length, 0)
  assert.deepEqual(
    [...new Set(candidatesByType(candidates, 'endpoint').map((candidate) => candidate.objectId))].sort(),
    ['pt-1', 'pt-2'],
  )
  // 线中点 (1,0,0) 与折线顶点 pt-3 重合：顶点优先，中点不再单独出现。
  const midpoints = candidatesByType(candidates, 'midpoint')
  assert.equal(
    midpoints.filter((candidate) => candidate.point.join(',') === '1,0,0').length,
    0,
    '与顶点重合的中点被去重',
  )
  assert.ok(midpoints.some((candidate) => candidate.point.join(',') === '0.5,0,0'))
  assert.ok(midpoints.some((candidate) => candidate.point.join(',') === '1.5,0,0'))
  // 圆/椭圆中心与线端点重合（被端点去重）；弧中心是推导坐标，保留。
  const centers = candidatesByType(candidates, 'center')
  assert.equal(centers.length, 1, JSON.stringify(centers))
  assert.deepEqual(centers[0].point, [1, 0.5, 0])
  assert.equal(centers[0].objectId, undefined)
  // 折线顶点候选带 objectId（可直接拾取）。
  const vertex = candidateAt(candidates, 'vertex', [1, 0, 0])
  assert.ok(vertex !== undefined)
  assert.equal(vertex.objectId, 'pt-3')
  assert.equal(snapLabel('midpoint'), '中点')
  assert.equal(snapLabel('endpoint'), '端点')
})

test('候选：隐藏圆心点时，圆的中心候选仍然可用（坐标而非 objectId）', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0], { visible: false }),
    {
      kind: 'circle',
      id: 'cv-1',
      layerId: 'ly-1',
      center: 'pt-1',
      normal: [0, 0, 1],
      radius: 1,
    },
  ])
  const centers = candidatesByType(snapCandidates(document), 'center')
  assert.equal(centers.length, 1)
  assert.deepEqual(centers[0].point, [0, 0, 0])
  assert.equal(centers[0].objectId, undefined)
})

test('候选：隐藏对象不参与；锁定点=point 且不给 objectId', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0]),
    point('pt-2', [5, 0, 0], { visible: false }),
    point('pt-3', [9, 0, 0], { locked: true }),
  ])
  const candidates = snapCandidates(document)
  assert.equal(candidates.length, 2)
  const hidden = candidates.find((candidate) => candidate.point[0] === 5)
  assert.equal(hidden, undefined, '隐藏点不产生候选')
  const locked = candidates.find((candidate) => candidate.point[0] === 9)
  assert.ok(locked !== undefined)
  assert.equal(locked.type, 'point')
  assert.equal(locked.objectId, undefined, '锁定点不能直接当可拾取构造点')
  const base = candidates.find((candidate) => candidate.point[0] === 0)
  assert.equal(base.objectId, 'pt-1')
})

/* ── 命中 / 网格 / 开关 ───────────────────────────────── */

test('最近命中：屏幕阈值、无命中 null、同距端点优先', () => {
  const candidates = [
    { type: 'midpoint', point: [0, 0, 0] },
    { type: 'endpoint', point: [0, 0, 0], objectId: 'pt-1' },
    { type: 'center', point: [3, 0, 0] },
  ]
  // 世界 (0,0) → 屏幕 (100,100)；离 9 px 内命中。
  const hit = pickSnapCandidate(candidates, VIEW, WIDTH, HEIGHT, { x: 105, y: 100 })
  assert.ok(hit !== null)
  assert.equal(hit.type, 'endpoint')
  assert.equal(hit.objectId, 'pt-1')
  assert.ok(hit.distance <= SNAP_THRESHOLD_PX)
  assert.deepEqual(hit.screen, { x: 100, y: 100 })
  // 阈值外返回 null。
  assert.equal(pickSnapCandidate(candidates, VIEW, WIDTH, HEIGHT, { x: 116, y: 100 }), null)
  // 世界 (3,0) → 屏幕 (130,100)；中心候选命中。
  const center = pickSnapCandidate(candidates, VIEW, WIDTH, HEIGHT, { x: 128, y: 102 })
  assert.equal(center.type, 'center')
  // 相机后方的候选不参与（矩阵 w 取负）。
  const behind = VIEW.slice()
  behind[15] = -1
  assert.equal(pickSnapCandidate(candidates, behind, WIDTH, HEIGHT, { x: 100, y: 100 }), null)
  // 坏输入不抛异常。
  assert.equal(pickSnapCandidate(null, VIEW, WIDTH, HEIGHT, { x: 0, y: 0 }), null)
  assert.equal(pickSnapCandidate(candidates, VIEW, 0, HEIGHT, { x: 0, y: 0 }), null)
})

test('命中：距离优先，同距时才按类型优先级（端点 > 最近点）', () => {
  // 光标正下方 1 px 的最近点胜过 10 px 外的端点——避免“吸附到旁边”。
  const near = [
    { type: 'nearest', point: [1, 0, 0] },
    { type: 'endpoint', point: [0, 0, 0], objectId: 'pt-1' },
  ]
  const nearHit = pickSnapCandidate(near, VIEW, WIDTH, HEIGHT, { x: 109, y: 100 })
  assert.equal(nearHit.type, 'nearest')
  // 同一位置（同距）时端点优先。
  const tie = [
    { type: 'midpoint', point: [1, 0, 0] },
    { type: 'endpoint', point: [1, 0, 0], objectId: 'pt-2' },
  ]
  const tieHit = pickSnapCandidate(tie, VIEW, WIDTH, HEIGHT, { x: 110, y: 100 })
  assert.equal(tieHit.type, 'endpoint')
  assert.equal(tieHit.objectId, 'pt-2')
})

test('网格吸附：1 m / 0.1 m 取整，非法间距 null', () => {
  assert.deepEqual(snapPointToGrid([1.24, 2.76, 0.5], 1), [1, 3, 0.5])
  assert.deepEqual(snapPointToGrid([1.24, 2.76, 0], 0.1), [1.2, 2.8, 0])
  assert.deepEqual(snapPointToGrid([-0.04, -0.96, 2], 1), [0, -1, 2])
  assert.equal(snapPointToGrid([1, 2], 1), null)
  assert.equal(snapPointToGrid([1, 2, 3], 0), null)
  assert.equal(snapPointToGrid([1, 2, 3], Number.NaN), null)
  assert.deepEqual(SNAP_GRID_SIZES, [0.1, 1])
})

test('Shift 约束：屏幕位移取主导方向（水平/垂直）', () => {
  assert.deepEqual(constrainScreenDelta(30, 5, true), [30, 0])
  assert.deepEqual(constrainScreenDelta(4, -30, true), [0, -30])
  assert.deepEqual(constrainScreenDelta(4, -30, false), [4, -30])
  assert.deepEqual(constrainScreenDelta(Number.NaN, 1, true), [0, 0])
})

test('捕捉开关：默认开、toggle、网格 1↔0.1 循环、订阅与文案', () => {
  const settings = createSnapSettings()
  const initial = settings.get()
  assert.equal(initial.enabled, true)
  assert.equal(initial.gridSize, 1)
  assert.equal(initial.radiusPx, SNAP_RADIUS_DEFAULT)
  assert.equal(initial.oneShot, false)
  assert.ok(initial.text.startsWith('捕捉：开'), initial.text)
  assert.ok(initial.text.includes('半径 10 px'), '状态栏显示当前半径')
  assert.equal(initial.types.grid, false, '网格格点捕捉默认关')
  assert.equal(
    Object.entries(initial.types).every(([type, value]) => type === 'grid' ? value === false : value === true),
    true,
    '除网格外类型默认开',
  )
  const seen = []
  const unsubscribe = settings.subscribe((value) => seen.push(value.enabled))
  const off = settings.toggle()
  assert.equal(off.enabled, false)
  assert.equal(off.text, '捕捉：关')
  assert.deepEqual(seen, [false])
  settings.toggle()
  assert.deepEqual(seen, [false, true], '订阅者收到两次切换')
  const beforeCycles = seen.length
  settings.setType('grid', true)
  const grid1 = settings.cycleGridSize()
  assert.equal(grid1.gridSize, 0.1)
  assert.ok(grid1.detail.includes('0.1 m'))
  settings.cycleGridSize()
  assert.equal(settings.get().gridSize, 1)
  assert.equal(seen.length, beforeCycles + 3, '开网格 + 两次改间距都通知订阅者')
  // 非法间距不生效（也不通知）。
  assert.equal(settings.setGridSize(0.5).gridSize, 1)
  assert.equal(settings.setGridSize(0.1).gridSize, 0.1)
  unsubscribe()
  const afterUnsubscribe = seen.length
  settings.toggle()
  assert.equal(seen.length, afterUnsubscribe, '取消订阅后不再回调')
  settings.release()
})

/* ── 新增：类型表 / 半径 / 类型开关 ───────────────────── */

test('类型表：中文标签、14 类顺序与优先级固定', () => {
  assert.deepEqual(SNAP_TYPES, [
    'endpoint',
    'intersection',
    'point',
    'vertex',
    'knot',
    'quadrant',
    'center',
    'midpoint',
    'perpendicular',
    'tangent',
    'nearest',
  ])
  assert.deepEqual(SNAP_TYPES_WITH_GRID, [...SNAP_TYPES, 'grid'])
  for (const type of SNAP_TYPES_WITH_GRID) {
    assert.equal(typeof SNAP_TYPE_LABELS[type], 'string')
    assert.equal(snapLabel(type), SNAP_TYPE_LABELS[type])
  }
  assert.deepEqual(
    SNAP_TYPES_WITH_GRID.map((type) => SNAP_TYPE_PRIORITY[type]),
    SNAP_TYPES_WITH_GRID.map((_, index) => index),
    '优先级与顺序表一一对应（端点最高、网格最低）',
  )
  assert.equal(snapLabel('perpendicular'), '垂足')
  assert.equal(snapLabel('tangent'), '切点')
  assert.equal(snapLabel('quadrant'), '象限')
  assert.equal(snapLabel('knot'), '节点')
  assert.equal(snapLabel('vertex'), '顶点')
  assert.equal(snapLabel('point'), '点')
  assert.equal(snapLabel('intersection'), '交点')
  assert.equal(snapLabel('nearest'), '最近点')
  assert.equal(snapLabel('grid'), '网格')
})

test('snapRadius：5–30 钳制、四舍五入、非法值回默认 10', () => {
  assert.equal(snapRadius(undefined), SNAP_RADIUS_DEFAULT)
  assert.equal(snapRadius(null), SNAP_RADIUS_DEFAULT)
  assert.equal(snapRadius(''), SNAP_RADIUS_DEFAULT)
  assert.equal(snapRadius('abc'), SNAP_RADIUS_DEFAULT)
  assert.equal(snapRadius(Number.NaN), SNAP_RADIUS_DEFAULT)
  assert.equal(snapRadius(3), SNAP_RADIUS_MIN)
  assert.equal(snapRadius(99), SNAP_RADIUS_MAX)
  assert.equal(snapRadius(7.4), 7)
  assert.equal(snapRadius(7.6), 8)
  assert.equal(snapRadius('12'), 12)
  assert.equal(snapRadius({ radiusPx: 20 }), 20)
  assert.equal(SNAP_RADIUS_MIN, 5)
  assert.equal(SNAP_RADIUS_MAX, 30)
  assert.equal(SNAP_RADIUS_DEFAULT, 10)
})

test('filterSnapTypes：关闭的类型丢弃、未知类型保留、非法输入安全', () => {
  const candidates = [
    { type: 'endpoint', point: [0, 0, 0] },
    { type: 'midpoint', point: [1, 0, 0] },
    { type: 'perpendicular', point: [2, 0, 0] },
  ]
  assert.deepEqual(
    filterSnapTypes(candidates, { endpoint: false }).map((candidate) => candidate.type),
    ['midpoint', 'perpendicular'],
  )
  assert.deepEqual(filterSnapTypes(candidates, undefined), candidates)
  assert.deepEqual(filterSnapTypes(candidates, null), candidates)
  assert.deepEqual(
    filterSnapTypes(candidates, { unknownType: false }).map((candidate) => candidate.type),
    ['endpoint', 'midpoint', 'perpendicular'],
    '未知类型键不影响候选',
  )
  assert.deepEqual(filterSnapTypes(null, { endpoint: false }), [])
})

test('设置：半径/类型立即生效、单次状态与文案、订阅通知', () => {
  const settings = createSnapSettings({ radiusPx: 50, types: { tangent: false } })
  assert.equal(settings.get().radiusPx, SNAP_RADIUS_MAX, '初始半径越界被钳制')
  assert.equal(settings.get().types.tangent, false)
  assert.ok(settings.get().detail.includes('30 px'))
  assert.equal(settings.get().detail.includes('切点'), false, '关闭的类型不出现在说明里')

  const seen = []
  const unsubscribe = settings.subscribe((value) => seen.push(value.radiusPx))
  assert.equal(settings.setRadiusPx(4).radiusPx, SNAP_RADIUS_MIN)
  assert.equal(settings.setRadiusPx(20).radiusPx, 20)
  assert.ok(settings.get().text.includes('半径 20 px'), '状态栏同步显示半径')
  assert.deepEqual(seen, [5, 20], '每次生效都通知订阅者')
  assert.equal(settings.setRadiusPx(20).radiusPx, 20)
  assert.equal(seen.length, 2, '相同值不重复通知')

  settings.setType('endpoint', false)
  assert.equal(settings.get().types.endpoint, false)
  assert.equal(settings.get().detail.includes('端点'), false)
  settings.setTypes({ endpoint: true, grid: false })
  assert.equal(settings.get().types.endpoint, true)
  assert.equal(settings.get().types.grid, false)
  assert.equal(settings.get().detail.includes('网格'), false)
  assert.equal(settings.setType('nope', false).types.nope, undefined, '未知类型忽略')
  unsubscribe()
  settings.release()
})

test('单次状态机：arm → 「单次」→ consume → 关；toggle 清除单次', () => {
  const settings = createSnapSettings()
  const armed = settings.armOneShot()
  assert.equal(armed.enabled, true)
  assert.equal(armed.oneShot, true)
  assert.ok(armed.text.includes('单次') && armed.text.includes('半径 10 px'), armed.text)
  const consumed = settings.consumeOneShot()
  assert.equal(consumed.enabled, false, '消费后自动关闭')
  assert.equal(consumed.oneShot, false)
  assert.equal(consumed.text, '捕捉：关')
  assert.equal(settings.consumeOneShot().enabled, false, '重复消费是幂等的')

  // 关闭状态下 arm 会强制开启（否则单次捕捉不可用）。
  assert.equal(settings.get().enabled, false)
  assert.equal(settings.armOneShot().enabled, true)
  // 全局开关切换会清除单次状态。
  const toggled = settings.toggle()
  assert.equal(toggled.enabled, false)
  assert.equal(toggled.oneShot, false)
  assert.equal(toggled.text, '捕捉：关')
  settings.release()
})

/* ── 新增：纯几何函数 ─────────────────────────────────── */

test('nearestPointOnSegments：最近点/参数/端点夹紧/坏输入', () => {
  const segments = [
    [[0, 0], [10, 0]],
    [[10, 0], [10, 10]],
  ]
  const nearest = nearestPointOnSegments([5, 3], segments)
  assert.deepEqual(nearest.point, [5, 0])
  assert.equal(nearest.distance, 3)
  assert.equal(nearest.segmentIndex, 0)
  assert.equal(nearest.t, 0.5)
  // 落在第一段延长线之外：夹紧到端点，由第二段比较距离。
  const clamped = nearestPointOnSegments([-4, 0], segments)
  assert.deepEqual(clamped.point, [0, 0])
  assert.equal(clamped.t, 0)
  // 3D 同样适用（维度无关）。
  const inSpace = nearestPointOnSegments([1, 2, 3], [[[0, 0, 0], [0, 0, 10]]])
  assert.deepEqual(inSpace.point, [0, 0, 3])
  assert.equal(nearestPointOnSegments([0, 0], []), null)
  assert.equal(nearestPointOnSegments([0, Number.NaN], segments), null)
  assert.equal(nearestPointOnSegments([0, 0], [['a', 'b']]), null)
})

test('segmentIntersections：相交/延长线外/平行/退化', () => {
  const crossing = segmentIntersections([0, 0], [10, 10], [0, 10], [10, 0])
  assert.equal(crossing.length, 1)
  assert.deepEqual(crossing[0].point.map((value) => Number(value.toFixed(6))), [5, 5])
  assert.equal(crossing[0].t, 0.5)
  assert.equal(crossing[0].u, 0.5)
  // 线段不相交（交点在线段外）。
  assert.deepEqual(segmentIntersections([0, 0], [1, 0], [2, -1], [2, 1]), [])
  // 平行/共线/退化。
  assert.deepEqual(segmentIntersections([0, 0], [10, 0], [0, 1], [10, 1]), [])
  assert.deepEqual(segmentIntersections([0, 0], [0, 0], [0, 0], [1, 1]), [])
  // 也接受 {x,y} 对象。
  const objects = segmentIntersections({ x: 0, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 2 }, { x: 2, y: 0 })
  assert.deepEqual(objects[0].point, [1, 1])
})

test('tangentPointsFromPoint：圆外 2 个 / 圆上 1 个 / 圆内 0 个、椭圆 2 个', () => {
  const center = [0, 0, 0]
  const normal = [0, 0, 1]
  const external = tangentPointsFromPoint([0, 4, 0], center, normal, 2, 2, 0)
  assert.equal(external.length, 2)
  for (const point of external) {
    assert.ok(Math.abs(Math.hypot(point[0], point[1]) - 2) < 1e-9, '切点在圆上')
    const radius = [point[0], point[1], 0]
    const fromReference = [point[0] - 0, point[1] - 4, 0]
    assert.ok(Math.abs(radius[0] * fromReference[0] + radius[1] * fromReference[1]) < 1e-9, '切线与半径垂直')
  }
  // 参考点在圆上：只有 1 个切点（它自己）。
  const onCircle = tangentPointsFromPoint([2, 0, 0], center, normal, 2, 2, 0)
  assert.equal(onCircle.length, 1)
  assert.ok(Math.abs(onCircle[0][0] - 2) < 1e-9)
  // 参考点在圆内：没有切线。
  assert.deepEqual(tangentPointsFromPoint([1, 0, 0], center, normal, 2, 2, 0), [])
  // 椭圆：切点满足椭圆方程。
  const ellipseTangents = tangentPointsFromPoint([0, 5, 0], center, normal, 2, 1, 0)
  assert.equal(ellipseTangents.length, 2)
  for (const point of ellipseTangents) {
    assert.ok(Math.abs((point[0] / 2) ** 2 + point[1] ** 2 - 1) < 1e-9, '切点在椭圆上')
  }
  // 非法输入返回空数组。
  assert.deepEqual(tangentPointsFromPoint(null, center, normal, 2, 2, 0), [])
  assert.deepEqual(tangentPointsFromPoint([0, 4, 0], center, [0, 0, 0], 2, 2, 0), [])
})

test('perpendicularFoot：线段内/外参数、3D 斜线、退化输入', () => {
  const inside = perpendicularFoot([1, 2, 0], [0, 0, 0], [4, 0, 0])
  assert.deepEqual(inside.point, [1, 0, 0])
  assert.equal(inside.t, 0.25)
  assert.equal(inside.distance, 2)
  const outside = perpendicularFoot([10, 1, 0], [0, 0, 0], [4, 0, 0])
  assert.equal(outside.t, 2.5)
  assert.deepEqual(outside.point, [10, 0, 0])
  // 3D：参考点 (1,1,1) 到 X 轴。
  const space = perpendicularFoot([1, 1, 1], [0, 0, 0], [5, 0, 0])
  assert.deepEqual(space.point, [1, 0, 0])
  assert.ok(Math.abs(space.distance - Math.SQRT2) < 1e-9)
  // 退化/坏输入。
  assert.equal(perpendicularFoot([1, 1, 1], [0, 0, 0], [0, 0, 0]), null)
  assert.equal(perpendicularFoot([1, 1], [0, 0, 0], [1, 0, 0]), null)
})

test('quadrantPoints：圆的四个象限点、椭圆旋转后长短轴端点', () => {
  const circle = quadrantPoints([1, 2, 0], [0, 0, 1], 2)
  assert.deepEqual(
    circle.map((point) => point.map((value) => Number(value.toFixed(6)))),
    [
      [3, 2, 0],
      [1, 4, 0],
      [-1, 2, 0],
      [1, 0, 0],
    ],
  )
  // 旋转 90°：长轴沿 +Y，短轴沿 −X。
  const rotated = quadrantPoints([0, 0, 0], [0, 0, 1], 3, 1, Math.PI / 2)
  assert.ok(Math.abs(rotated[0][1] - 3) < 1e-9)
  assert.ok(Math.abs(rotated[1][0] + 1) < 1e-9)
  assert.deepEqual(quadrantPoints([0, 0, 0], [0, 0, 0], 2), [])
  assert.deepEqual(quadrantPoints([0, 0, 0], [0, 0, 1], 0), [])
})

/* ── 新增：投影模式下的动态候选 ───────────────────────── */

test('候选（投影）：nearest 最近点与 perpendicular 垂足按参考点计算', () => {
  const document = makeDocument([point('pt-1', [0, 0, 0]), point('pt-2', [4, 0, 0]), line('cv-1', 'pt-1', 'pt-2')])
  const reference = [1, 2, 0]
  // 指针在 (1,0)：垂足 (1,0) 与最近点 (1,0) 重合，垂足优先级更高。
  const atFoot = snapCandidates(document, VIEW, WIDTH, HEIGHT, screenOf([1, 0, 0]), {
    radiusPx: 10,
    reference,
  })
  const foot = candidateAt(atFoot, 'perpendicular', [1, 0, 0])
  assert.ok(foot !== undefined, JSON.stringify(atFoot))
  assert.equal(candidateAt(atFoot, 'nearest', [1, 0, 0]), undefined, '同坐标最近点被垂足去重')

  // 指针在 (3,0)：最近点名称为 nearest，垂足仍在 (1,0)（候选不按距离裁剪）。
  const atNearest = snapCandidates(document, VIEW, WIDTH, HEIGHT, screenOf([3, 0, 0]), {
    radiusPx: 10,
    reference,
  })
  const nearest = candidateAt(atNearest, 'nearest', [3, 0, 0])
  assert.ok(nearest !== undefined)
  assert.ok(candidateAt(atNearest, 'perpendicular', [1, 0, 0]) !== undefined)
  // 没有参考点时不算垂足/切点。
  const withoutReference = snapCandidates(document, VIEW, WIDTH, HEIGHT, screenOf([1, 0, 0]), {
    radiusPx: 10,
  })
  assert.equal(withoutReference.filter((candidate) => candidate.type === 'perpendicular').length, 0)
})

test('候选（投影）：两条线的交点（精确线段）', () => {
  const document = makeDocument([
    point('pt-1', [0, 1, 0]),
    point('pt-2', [2, 1, 0]),
    point('pt-3', [1, 0, 0]),
    point('pt-4', [1, 2, 0]),
    line('cv-1', 'pt-1', 'pt-2'),
    line('cv-2', 'pt-3', 'pt-4'),
  ])
  const candidates = snapCandidates(document, VIEW, WIDTH, HEIGHT, screenOf([1, 1, 0]), {
    radiusPx: 10,
  })
  const intersection = candidateAt(candidates, 'intersection', [1, 1, 0])
  assert.ok(intersection !== undefined, JSON.stringify(candidates))
  // 平行线没有交点候选。
  const parallel = makeDocument([
    point('pt-1', [0, 0, 0]),
    point('pt-2', [2, 0, 0]),
    point('pt-3', [0, 1, 0]),
    point('pt-4', [2, 1, 0]),
    line('cv-1', 'pt-1', 'pt-2'),
    line('cv-2', 'pt-3', 'pt-4'),
  ])
  const noIntersection = snapCandidates(parallel, VIEW, WIDTH, HEIGHT, screenOf([1, 0.5, 0]), {
    radiusPx: 10,
  })
  assert.equal(noIntersection.filter((candidate) => candidate.type === 'intersection').length, 0)
})

test('候选（投影）：圆象限点 + 两点切线', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0]),
    {
      kind: 'circle',
      id: 'cv-1',
      layerId: 'ly-1',
      center: 'pt-1',
      normal: [0, 0, 1],
      radius: 2,
    },
  ])
  const candidates = snapCandidates(document, VIEW, WIDTH, HEIGHT, screenOf([2, 0, 0]), {
    radiusPx: 10,
    reference: [0, 4, 0],
  })
  assert.ok(candidateAt(candidates, 'quadrant', [2, 0, 0]) !== undefined)
  const tangents = candidatesByType(candidates, 'tangent')
  assert.equal(tangents.length, 2)
  for (const tangent of tangents) {
    assert.ok(Math.abs(Math.hypot(tangent.point[0], tangent.point[1]) - 2) < 1e-6, '切点在圆上')
    assert.ok(Math.abs(tangent.point[1] - 1) < 1e-6, 'y=1（由参考点 (0,4) 对称得到）')
  }
  // 关闭切点类型后候选里不再出现。
  const filtered = snapCandidates(document, VIEW, WIDTH, HEIGHT, screenOf([2, 0, 0]), {
    radiusPx: 10,
    reference: [0, 4, 0],
    types: { tangent: false },
  })
  assert.equal(filtered.filter((candidate) => candidate.type === 'tangent').length, 0)
})

test('候选（投影）：样条节点 / 多段线顶点 / 独立点 / 网格顶点', () => {
  const mesh = encodeMeshGeometry(
    new Float32Array([10, 0, 0, 11, 0, 0, 10, 1, 0, 10, 0, 1]),
    new Uint32Array([0, 1, 2, 0, 1, 3]),
  )
  const document = makeDocument([
    point('pt-10', [5, 5, 0]),
    point('pt-11', [0, 0, 0]),
    point('pt-12', [2, 0, 0]),
    point('pt-13', [4, 0, 0]),
    { kind: 'polyline', id: 'cv-1', layerId: 'ly-1', points: ['pt-11', 'pt-12', 'pt-13'] },
    point('pt-20', [0, 2, 0]),
    point('pt-21', [1, 3, 0]),
    point('pt-22', [2, 2, 0]),
    { kind: 'spline', id: 'cv-2', layerId: 'ly-1', fitPoints: ['pt-20', 'pt-21', 'pt-22'], closed: false },
    { kind: 'mesh', id: 'ms-1', layerId: 'ly-1', ...mesh },
  ])
  const candidates = snapCandidates(document)
  // 独立点：pt-10 没有被任何曲线引用。
  assert.ok(candidateAt(candidates, 'point', [5, 5, 0]) !== undefined)
  assert.equal(candidateAt(candidates, 'point', [0, 0, 0]), undefined, '曲线端点不是独立点')
  // 多段线内部顶点；端点由 endpoint 覆盖。
  assert.ok(candidateAt(candidates, 'vertex', [2, 0, 0]) !== undefined)
  assert.ok(candidateAt(candidates, 'endpoint', [0, 0, 0]) !== undefined)
  assert.ok(candidateAt(candidates, 'endpoint', [4, 0, 0]) !== undefined)
  // 样条拟合点：内部点=节点，首末=端点。
  assert.ok(candidateAt(candidates, 'knot', [1, 3, 0]) !== undefined)
  assert.ok(candidateAt(candidates, 'endpoint', [0, 2, 0]) !== undefined)
  assert.ok(candidateAt(candidates, 'endpoint', [2, 2, 0]) !== undefined)
  // 网格顶点。
  assert.ok(candidateAt(candidates, 'vertex', [11, 0, 0]) !== undefined)
  assert.ok(candidateAt(candidates, 'vertex', [10, 1, 0]) !== undefined)
})

test('候选（投影）：只对屏幕包围盒在半径内的对象算候选', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0]),
    point('pt-2', [2, 0, 0]),
    point('pt-3', [50, 0, 0]),
    point('pt-4', [52, 0, 0]),
    line('cv-1', 'pt-1', 'pt-2'),
    line('cv-2', 'pt-3', 'pt-4'),
  ])
  const candidates = snapCandidates(document, VIEW, WIDTH, HEIGHT, screenOf([0, 0, 0]), {
    radiusPx: 10,
  })
  assert.ok(candidates.length > 0)
  assert.equal(
    candidates.every((candidate) => candidate.point[0] < 40),
    true,
    '远端对象（屏幕包围盒在半径外）不产生候选',
  )
  // 指针移到远线附近后远端对象才出现。
  const far = snapCandidates(document, VIEW, WIDTH, HEIGHT, screenOf([50, 0, 0]), {
    radiusPx: 10,
  })
  assert.ok(far.some((candidate) => candidate.point[0] >= 50))
})

test('候选（投影）：半径 5/10/20 的命中边界（pick 阈值）', () => {
  // 中点世界 (1,0) → 屏幕 (110,100)；指针在 8 px 外。
  const candidates = [{ type: 'midpoint', point: [1, 0, 0] }]
  const pointer = { x: 118, y: 100 }
  assert.equal(pickSnapCandidate(candidates, VIEW, WIDTH, HEIGHT, pointer, snapRadius(5)), null)
  assert.ok(pickSnapCandidate(candidates, VIEW, WIDTH, HEIGHT, pointer, snapRadius(10)) !== null)
  assert.ok(pickSnapCandidate(candidates, VIEW, WIDTH, HEIGHT, pointer, snapRadius(20)) !== null)
  // 指针在 18 px 外：只有 20 px 半径命中。
  const farPointer = { x: 128, y: 100 }
  assert.equal(pickSnapCandidate(candidates, VIEW, WIDTH, HEIGHT, farPointer, snapRadius(10)), null)
  assert.ok(pickSnapCandidate(candidates, VIEW, WIDTH, HEIGHT, farPointer, snapRadius(20)) !== null)
})
