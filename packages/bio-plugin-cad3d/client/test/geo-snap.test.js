/**
 * 捕捉纯函数测试（M7）：候选、最近命中、网格吸附、开关状态。
 *
 * 决策点：只捕捉可见对象、端点是点对象（带 objectId）、中点/中心只给坐标、
 * 屏幕 10 px 阈值、网格 0.1/1 m 取整、Shift 屏幕约束。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  constrainScreenDelta,
  createSnapSettings,
  pickSnapCandidate,
  snapCandidates,
  snapLabel,
  snapPointToGrid,
  SNAP_GRID_SIZES,
  SNAP_THRESHOLD_PX,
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

/** x/y 各缩放 0.1 的正交投影（世界 (0,0) → 屏幕 (100,50)）。 */
const ORTHO = [0.1, 0, 0, 0, 0, 0.1, 0, 0, 0, 0, 0.1, 0, 0, 0, 0, 1]
const WIDTH = 200
const HEIGHT = 100

function point(id, position, style) {
  return { kind: 'point', id, layerId: 'ly-1', point: position, ...(style === undefined ? {} : { style }) }
}

function candidatesByType(candidates, type) {
  return candidates.filter((candidate) => candidate.type === type)
}

test('候选：点=端点（带 objectId）、线/折线中点、圆/椭圆/弧中心', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0]),
    point('pt-2', [2, 0, 0]),
    point('pt-3', [1, 0, 0]),
    point('pt-5', [2, 1, 0]),
    { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', end: 'pt-2' },
    { kind: 'polyline', id: 'cv-2', layerId: 'ly-1', points: ['pt-1', 'pt-3', 'pt-2'] },
    {
      kind: 'circle',
      id: 'cv-3',
      layerId: 'ly-1',
      center: 'pt-1',
      normal: [0, 0, 1],
      radius: 1,
    },
    { kind: 'ellipse', id: 'cv-4', layerId: 'ly-1', center: 'pt-2', normal: [0, 0, 1], majorRadius: 2, minorRadius: 1, rotation: 0 },
    { kind: 'arc', id: 'cv-5', layerId: 'ly-1', start: 'pt-1', through: 'pt-5', end: 'pt-2' },
  ])
  const candidates = snapCandidates(document)
  const endpoints = candidatesByType(candidates, 'endpoint')
  assert.deepEqual(
    endpoints.map((candidate) => candidate.objectId).sort(),
    ['pt-1', 'pt-2', 'pt-3', 'pt-5'],
  )
  const midpoints = candidatesByType(candidates, 'midpoint')
  // 线中点 (1,0,0) 与 pt-3 重合：端点优先，中点不再单独出现。
  assert.equal(
    midpoints.filter((candidate) => candidate.point.join(',') === '1,0,0').length,
    0,
    '与点对象重合的中点被端点去重',
  )
  // 折线两段中点 (0.5,0,0) / (1.5,0,0) 保留。
  assert.ok(midpoints.some((candidate) => candidate.point.join(',') === '0.5,0,0'))
  assert.ok(midpoints.some((candidate) => candidate.point.join(',') === '1.5,0,0'))
  // 圆/椭圆中心就是它们的圆心点对象 → 被端点去重；弧中心是推导坐标，保留。
  const centers = candidatesByType(candidates, 'center')
  assert.equal(centers.length, 1, JSON.stringify(centers))
  assert.deepEqual(centers[0].point, [1, 0.5, 0])
  assert.equal(centers[0].objectId, undefined)
  // 候选都带 type 标签。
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

test('候选：隐藏对象不参与；锁定点给坐标但不给 objectId', () => {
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
  assert.equal(locked.type, 'endpoint')
  assert.equal(locked.objectId, undefined, '锁定点不能直接当可拾取构造点')
  const base = candidates.find((candidate) => candidate.point[0] === 0)
  assert.equal(base.objectId, 'pt-1')
})

test('最近命中：屏幕 10 px 阈值、无命中 null、同距端点优先', () => {
  const candidates = [
    { type: 'midpoint', point: [0, 0, 0] },
    { type: 'endpoint', point: [0, 0, 0], objectId: 'pt-1' },
    { type: 'center', point: [3, 0, 0] },
  ]
  // 世界 (0,0) → 屏幕 (100,50)；离 9 px 内命中。
  const hit = pickSnapCandidate(candidates, ORTHO, WIDTH, HEIGHT, { x: 105, y: 50 })
  assert.ok(hit !== null)
  assert.equal(hit.type, 'endpoint')
  assert.equal(hit.objectId, 'pt-1')
  assert.ok(hit.distance <= SNAP_THRESHOLD_PX)
  assert.deepEqual(hit.screen, { x: 100, y: 50 })
  // 阈值外返回 null。
  assert.equal(pickSnapCandidate(candidates, ORTHO, WIDTH, HEIGHT, { x: 116, y: 50 }), null)
  // 世界 (3,0) → 屏幕 (130,50)；中心候选命中。
  const center = pickSnapCandidate(candidates, ORTHO, WIDTH, HEIGHT, { x: 128, y: 52 })
  assert.equal(center.type, 'center')
  // 相机后方的候选不参与（矩阵 w 取负）。
  const behind = ORTHO.slice()
  behind[15] = -1
  assert.equal(pickSnapCandidate(candidates, behind, WIDTH, HEIGHT, { x: 100, y: 50 }), null)
  // 坏输入不抛异常。
  assert.equal(pickSnapCandidate(null, ORTHO, WIDTH, HEIGHT, { x: 0, y: 0 }), null)
  assert.equal(pickSnapCandidate(candidates, ORTHO, 0, HEIGHT, { x: 0, y: 0 }), null)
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
  assert.equal(settings.get().enabled, true)
  assert.equal(settings.get().gridSize, 1)
  assert.equal(settings.get().text, '捕捉：开')
  const seen = []
  const unsubscribe = settings.subscribe((value) => seen.push(value.enabled))
  const off = settings.toggle()
  assert.equal(off.enabled, false)
  assert.equal(off.text, '捕捉：关')
  assert.deepEqual(seen, [false])
  settings.toggle()
  assert.deepEqual(seen, [false, true], '订阅者收到两次切换')
  const beforeCycles = seen.length
  const grid1 = settings.cycleGridSize()
  assert.equal(grid1.gridSize, 0.1)
  assert.ok(grid1.detail.includes('0.1 m'))
  settings.cycleGridSize()
  assert.equal(settings.get().gridSize, 1)
  assert.equal(seen.length, beforeCycles + 2, '改网格间距也通知订阅者')
  // 非法间距不生效（也不通知）。
  assert.equal(settings.setGridSize(0.5).gridSize, 1)
  assert.equal(settings.setGridSize(0.1).gridSize, 0.1)
  unsubscribe()
  const afterUnsubscribe = seen.length
  settings.toggle()
  assert.equal(seen.length, afterUnsubscribe, '取消订阅后不再回调')
  settings.release()
})
