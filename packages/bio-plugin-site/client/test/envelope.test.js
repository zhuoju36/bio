/**
 * `envelope.js`（控高包络与超界判定纯逻辑）的测试（ADR-0065 M1）。
 *
 * 钉住口径：
 *
 *  1. 包络棱柱是**自建**的 `BufferGeometry` 数据：正方形 → 12 个三角形 / 36 个
 *     顶点（顶底盖 2×(n−2) + 侧壁 2n），顶面 Z = 底面 Z + 控高；
 *  2. `maxZ > maxHeight` 判高度超界，**正好等于**不算超界；
 *  3. 水平射线法：顶点落在退界线外 → 水平超界；**落在边界上算不超界**；
 *  4. 空网格（`meshes: []`）是合法的"没有超界"，不抛错；没有快照返回
 *     `{ok:false}`（"没数据"与"检查过没超"必须能区分）；
 *  5. 顶点抽样上限会如实标 `truncated`。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFAULT_MAX_SAMPLES,
  bodyBoundsOfPositions,
  buildEnvelopePrism,
  evaluateEnvelope,
  pointInPolygon2d,
  triangulateSimplePolygon2d,
} from '../envelope.js'

const SQUARE = [
  [0, 0],
  [1000, 0],
  [1000, 1000],
  [0, 1000],
]

const L_SHAPE = [
  [0, 0],
  [1000, 0],
  [1000, 400],
  [400, 400],
  [400, 1000],
  [0, 1000],
]

/** 棱柱所有顶点的 Z 去重排序（只断言高度，不受 X/Y 影响）。 */
function zValuesOf(positions) {
  const values = new Set()
  for (let index = 2; index < positions.length; index += 3) values.add(positions[index])
  return [...values].sort((a, b) => a - b)
}

/** 一条 body 的顶点（`positions` 只要顶点坐标，不需要拓扑）。 */
function meshEntry(bodyId, points) {
  const flat = []
  for (const point of points) flat.push(point[0], point[1], point[2])
  return { bodyId, positions: new Float32Array(flat), indices: new Uint32Array([0, 1, 0]) }
}

test('包络棱柱：正方形挤出 → 12 三角形 / 36 顶点，顶面 = baseZ + height', () => {
  const prism = buildEnvelopePrism(SQUARE, { baseZ: 0, height: 3000 })
  assert.equal(prism.ok, true)
  assert.equal(prism.triangleCount, 12)
  assert.equal(prism.pointCount, 36)
  assert.equal(prism.positions.length, 36 * 3)
  assert.equal(prism.baseZ, 0)
  assert.equal(prism.topZ, 3000)
  assert.equal(prism.footprint, 1_000_000)
  // 所有顶点的 Z 只有两个值：底面 0 / 顶面 3000（侧壁把高度差闭合）。
  assert.deepEqual(zValuesOf(prism.positions), [0, 3000])

  const raised = buildEnvelopePrism(SQUARE, { baseZ: 500, height: 3000 })
  assert.equal(raised.ok, true)
  assert.equal(raised.topZ, 3500)
  assert.deepEqual(zValuesOf(raised.positions), [500, 3500])
})

test('包络棱柱：凹多边形（L 形）也能三角化（ear clipping），共线点被清理', () => {
  const prism = buildEnvelopePrism(L_SHAPE, { height: 1000 })
  assert.equal(prism.ok, true)
  // n = 6 → 2×(6−2) + 2×6 = 20 三角形
  assert.equal(prism.triangleCount, 20)

  const withCollinear = [
    [0, 0],
    [500, 0],
    [1000, 0],
    [1000, 1000],
    [0, 1000],
  ]
  const cleaned = buildEnvelopePrism(withCollinear, { height: 1000 })
  assert.equal(cleaned.ok, true)
  assert.equal(cleaned.triangleCount, 12, '共线的中间点应被清掉（回到 4 边形）')

  const degenerate = buildEnvelopePrism(
    [
      [0, 0],
      [100, 0],
      [200, 0],
    ],
    { height: 1000 },
  )
  assert.equal(degenerate.ok, false)
  assert.match(degenerate.reason, /面积为零|不足 3 个/)

  const badHeight = buildEnvelopePrism(SQUARE, { height: 0 })
  assert.equal(badHeight.ok, false)
  assert.match(badHeight.reason, /height/)
})

test('三角化：自交多边形被拒绝，不做静默近似', () => {
  const bowtie = [
    [0, 0],
    [1000, 1000],
    [1000, 0],
    [0, 1000],
  ]
  const result = triangulateSimplePolygon2d(bowtie)
  assert.equal(result.ok, false)
  assert.match(result.reason, /面积为零|无法三角化|自交/)
})

test('高度超界：maxZ > maxHeight 才报；正好等于不报', () => {
  const snapshot = {
    lengthUnit: 'mm',
    meshes: [
      meshEntry('ok', [
        [100, 100, 0],
        [500, 500, 3000],
      ]),
      meshEntry('tall', [
        [100, 100, 0],
        [500, 500, 3001],
      ]),
    ],
  }
  const result = evaluateEnvelope({ snapshot, polygon: SQUARE, maxHeight: 3000 })
  assert.equal(result.ok, true)
  assert.equal(result.checkedBodyCount, 2)
  assert.equal(result.violations.length, 1)
  const [violation] = result.violations
  assert.equal(violation.bodyId, 'tall')
  assert.deepEqual(violation.reasons, ['height'])
  assert.equal(violation.maxZ, 3001)
  assert.equal(violation.heightExcess, 1)
  assert.equal(result.lengthUnit, 'mm')
})

test('水平超界：射线法判内/外；退界线边界上的点算不超界', () => {
  const snapshot = {
    lengthUnit: 'mm',
    meshes: [
      meshEntry('inside', [
        [100, 100, 0],
        [900, 900, 500],
      ]),
      meshEntry('boundary', [
        [0, 500, 0],
        [1000, 900, 1000],
      ]),
      meshEntry('outside', [
        [100, 100, 0],
        [1500, 500, 0],
      ]),
      meshEntry('corner', [
        [1000, 1000, 0],
      ]),
    ],
  }
  const result = evaluateEnvelope({ snapshot, polygon: SQUARE, maxHeight: 3000 })
  assert.equal(result.ok, true)
  assert.deepEqual(
    result.violations.map((violation) => violation.bodyId),
    ['outside'],
  )
  assert.deepEqual(result.violations[0].reasons, ['horizontal'])
  assert.deepEqual(result.violations[0].outsideVertex, [1500, 500])
  assert.equal(result.horizontalChecked, true)
})

test('高度与水平同时超界：两条原因都列出（面板据此显示两种原因）', () => {
  const snapshot = {
    lengthUnit: 'mm',
    meshes: [
      meshEntry('both', [
        [100, 100, 0],
        [1500, 500, 4000],
      ]),
    ],
  }
  const result = evaluateEnvelope({ snapshot, polygon: SQUARE, maxHeight: 3000 })
  assert.equal(result.ok, true)
  assert.equal(result.violations.length, 1)
  assert.deepEqual(result.violations[0].reasons, ['height', 'horizontal'])
})

test('空网格 / 没有快照 / 没有控高：不崩，且区分"没数据"与"检查过没超"', () => {
  const empty = evaluateEnvelope({
    snapshot: { lengthUnit: 'mm', meshes: [] },
    polygon: SQUARE,
    maxHeight: 3000,
  })
  assert.equal(empty.ok, true)
  assert.deepEqual(empty.violations, [])
  assert.equal(empty.checkedBodyCount, 0)

  const noSnapshot = evaluateEnvelope({ snapshot: null, polygon: SQUARE, maxHeight: 3000 })
  assert.equal(noSnapshot.ok, false)
  assert.match(noSnapshot.reason, /快照/)

  const noHeight = evaluateEnvelope({
    snapshot: { meshes: [] },
    polygon: SQUARE,
    maxHeight: 0,
  })
  assert.equal(noHeight.ok, false)
  assert.match(noHeight.reason, /maxHeight/)

  // 没有边界多边形：只检查高度，并如实标注 horizontalChecked=false。
  const noPolygon = evaluateEnvelope({
    snapshot: { meshes: [meshEntry('tall', [[0, 0, 0], [0, 0, 5000]])] },
    maxHeight: 3000,
  })
  assert.equal(noPolygon.ok, true)
  assert.equal(noPolygon.horizontalChecked, false)
  assert.equal(noPolygon.violations.length, 1)
  assert.deepEqual(noPolygon.violations[0].reasons, ['height'])
  assert.match(noPolygon.note, /只检查高度/)
})

test('顶点抽样上限：抽稀时标 truncated 并写 note（不假装全量检查）', () => {
  const points = []
  for (let index = 0; index < 500; index += 1) {
    points.push([100 + (index % 10), 100 + Math.floor(index / 10), index])
  }
  const snapshot = { meshes: [meshEntry('many', points)] }
  const result = evaluateEnvelope({ snapshot, polygon: SQUARE, maxHeight: 10000, maxSamples: 10 })
  assert.equal(result.ok, true)
  assert.equal(result.truncated, true)
  assert.ok(result.sampledVertexCount <= 10 * 12)
  assert.match(result.note, /抽稀|上限/)
  assert.equal(evaluateEnvelope({ snapshot, maxHeight: 10000, maxSamples: DEFAULT_MAX_SAMPLES }).truncated, false)
})

test('bodyBoundsOfPositions：跳过非有限坐标，全坏返回 null', () => {
  const bounds = bodyBoundsOfPositions(new Float32Array([0, 0, 0, 10, 20, 30, Number.NaN, 5, 5]))
  assert.deepEqual(bounds.min, [0, 0, 0])
  assert.deepEqual(bounds.max, [10, 20, 30])
  assert.equal(bounds.vertexCount, 2)
  assert.equal(bodyBoundsOfPositions(new Float32Array([Number.NaN])), null)
  assert.equal(bodyBoundsOfPositions(null), null)
  assert.equal(bodyBoundsOfPositions([]), null)
})

test('pointInPolygon2d：内部/边界/外部与凹多边形的凹口', () => {
  assert.equal(pointInPolygon2d(500, 500, SQUARE), true)
  assert.equal(pointInPolygon2d(0, 500, SQUARE), true, '边界上的点算内部')
  assert.equal(pointInPolygon2d(1000, 1000, SQUARE), true, '顶点算内部')
  assert.equal(pointInPolygon2d(1000.5, 500, SQUARE), false)
  assert.equal(pointInPolygon2d(-0.5, 500, SQUARE), false)
  // L 形的右上凹口：在包围盒内但在多边形外。
  assert.equal(pointInPolygon2d(700, 700, L_SHAPE), false)
  assert.equal(pointInPolygon2d(100, 100, L_SHAPE), true)
})
