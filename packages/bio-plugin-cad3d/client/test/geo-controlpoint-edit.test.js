/**
 * 控制点多选变换（曲线统一 Stage 3c）：nurbs-curve 极点带坐标，变换直接写
 * `controlPoints`；点引用控制点仍变换 point 对象（此处只覆盖曲线路径）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  controlPointBounds,
  controlPointCentroid,
  controlPointMoveSpec,
  controlPointSelectionText,
  controlPointTransformSpec,
  deleteControlPointsSpec,
  normalizeControlPointSelectionSet,
  resolveControlPointEntry,
} from '../geo-controlpoint-edit.js'

const LAYER = { id: 'ly-1', name: '默认', visible: true, locked: false, order: 0 }

function makeDocument() {
  return {
    format: 'bio-arch',
    version: 5,
    units: 'm',
    tolerance: 1e-6,
    layers: [LAYER],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: 1, surface: 0, mesh: 0, layer: 1 },
    objects: [
      {
        kind: 'nurbs-curve',
        id: 'cv-1',
        layerId: 'ly-1',
        degree: 1,
        controlPoints: [
          [0, 0, 0],
          [2, 0, 0],
        ],
        knots: [0, 1],
        multiplicities: [2, 2],
        periodic: false,
        primitive: { kind: 'line', start: [0, 0, 0], end: [2, 0, 0] },
      },
    ],
  }
}

const ENTRIES = [
  { curveId: 'cv-1', groupIndex: 0, pointIndex: 0 },
  { curveId: 'cv-1', groupIndex: 0, pointIndex: 1 },
]

test('解析控制点：指向 nurbs-curve 极点，带坐标/字段/序号', () => {
  const document = makeDocument()
  const resolved = resolveControlPointEntry(document, ENTRIES[1])
  assert.equal(resolved.ok, true)
  assert.equal(resolved.virtual, true)
  assert.equal(resolved.object.id, 'cv-1')
  assert.deepEqual(resolved.position, [2, 0, 0])
  assert.equal(resolved.point.field, 'controlPoints')
  assert.equal(resolved.point.index, 1)

  const normalized = normalizeControlPointSelectionSet(
    document,
    [ENTRIES[1], ENTRIES[0], ENTRIES[1]],
  )
  assert.deepEqual(normalized, [ENTRIES[1], ENTRIES[0]])
})

test('质心/包围盒：按极点坐标计算', () => {
  const document = makeDocument()
  assert.deepEqual(controlPointCentroid(document, ENTRIES).center, [1, 0, 0])
  assert.deepEqual(controlPointBounds(document, ENTRIES).min, [0, 0, 0])
  assert.deepEqual(controlPointBounds(document, ENTRIES).max, [2, 0, 0])
  assert.match(controlPointSelectionText(document, ENTRIES), /控制点/)
})

test('移动控制点：一次曲线补丁，未选中的极点不变', () => {
  const document = makeDocument()
  const result = controlPointTransformSpec(document, ENTRIES, {
    kind: 'move',
    delta: [1, 2, 0],
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.patches, [
    {
      id: 'cv-1',
      patch: {
        controlPoints: [
          [1, 2, 0],
          [3, 2, 0],
        ],
      },
    },
  ])

  const moved = controlPointMoveSpec(document, [ENTRIES[1]], [0, 5, 0])
  assert.equal(moved.ok, true)
  assert.deepEqual(moved.patches[0].patch.controlPoints, [
    [0, 0, 0],
    [2, 5, 0],
  ])
})

test('旋转/缩放控制点：直接对极点做仿射变换', () => {
  const document = makeDocument()
  const rotated = controlPointTransformSpec(document, [ENTRIES[1]], {
    kind: 'rotate',
    angle: Math.PI / 2,
    axis: [0, 0, 1],
    center: [0, 0, 0],
  })
  assert.equal(rotated.ok, true)
  assert.deepEqual(rotated.patches[0].patch.controlPoints, [
    [0, 0, 0],
    [0, 2, 0],
  ])
})

test('删除控制点：NURBS 极点不能直接删，指向节点删除命令', () => {
  const document = makeDocument()
  const result = deleteControlPointsSpec(document, ENTRIES)
  assert.equal(result.ok, false)
  assert.match(result.reason, /节点插入\/删除|极点增删/)
})
