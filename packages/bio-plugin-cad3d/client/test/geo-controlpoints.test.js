/**
 * 控制点纯函数层（曲线统一 Stage 3c）：nurbs-curve 的极点是自带坐标的
 * 虚拟控制点；增删仍走「节点插入/删除」，控制点模式只选中/拖拽。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  controlNetSegments,
  controlPointDragSpec,
  controlPointFocus,
  controlPointGroups,
  controlPointPanelInfo,
  createControlPointState,
  deleteControlPointSpec,
  formatControlPointState,
  groupPositions,
  insertControlPointSpec,
} from '../geo-controlpoints.js'

const LAYER = { id: 'ly-1', name: '默认', visible: true, locked: false, order: 0 }

function makeDocument() {
  return {
    format: 'bio-arch',
    version: 5,
    units: 'm',
    tolerance: 1e-6,
    layers: [LAYER],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: 2, surface: 0, mesh: 0, layer: 1 },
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
      {
        kind: 'trimmed-curve',
        id: 'cv-2',
        layerId: 'ly-1',
        source: 'cv-1',
        start: 0,
        end: 0.5,
      },
    ],
  }
}

test('控制点组：nurbs-curve 一组虚拟极点，控制网按顺序连接', () => {
  const document = makeDocument()
  const info = controlPointGroups(document, 'cv-1')
  assert.equal(info.groups.length, 1)
  const group = info.groups[0]
  assert.equal(group.label, '极点')
  assert.equal(group.virtual, true)
  assert.equal(group.pointCount, 2)
  assert.deepEqual(
    group.points.map((point) => point.position),
    [
      [0, 0, 0],
      [2, 0, 0],
    ],
  )
  assert.equal(info.editable, false)
  assert.match(info.reason, /节点插入/)

  assert.deepEqual(groupPositions(document, group), [
    [0, 0, 0],
    [2, 0, 0],
  ])
  assert.deepEqual(controlNetSegments(document, 'cv-1'), [
    [
      [0, 0, 0],
      [2, 0, 0],
    ],
  ])
})

test('控制点增删：NURBS 极点只读，指向节点插入/删除命令', () => {
  const document = makeDocument()
  const insert = insertControlPointSpec(document, 'cv-1', 0, 0)
  assert.equal(insert.ok, false)
  assert.match(insert.reason, /节点插入|knots\/mults/)
  const remove = deleteControlPointSpec(document, 'cv-1', 0, 1)
  assert.equal(remove.ok, false)
  assert.match(remove.reason, /节点插入|knots\/mults/)
})

test('拖动控制点：改对应极点，其余极点不变', () => {
  const document = makeDocument()
  const drag = controlPointDragSpec(
    document,
    'cv-1',
    { curveId: 'cv-1', groupIndex: 0, pointIndex: 1 },
    [3, 1, 0],
  )
  assert.equal(drag.ok, true)
  assert.deepEqual(drag.patch, {
    controlPoints: [
      [0, 0, 0],
      [3, 1, 0],
    ],
  })
  assert.deepEqual(drag.position, [3, 1, 0])
})

test('trimmed/offset：只读显示源曲线的极点', () => {
  const document = makeDocument()
  const info = controlPointGroups(document, 'cv-2')
  assert.equal(info.editable, false)
  assert.equal(info.groups.length, 1)
  assert.equal(info.groups[0].readOnly, true)
  assert.equal(info.groups[0].sourceId, 'cv-1')
  assert.match(info.reason, /只显示源链控制点/)
  const drag = controlPointDragSpec(
    document,
    'cv-2',
    { curveId: 'cv-2', groupIndex: 0, pointIndex: 0 },
    [5, 0, 0],
  )
  assert.equal(drag.ok, false)
  assert.match(drag.reason, /只读/)
})

test('焦点/面板：控制点选中态能定位到曲线与序号', () => {
  const document = makeDocument()
  const focus = controlPointFocus(document, ['cv-1'], {
    curveId: 'cv-1',
    groupIndex: 0,
    pointIndex: 1,
  })
  assert.equal(focus.ok, true)
  assert.equal(focus.objectId, 'cv-1')
  assert.deepEqual(focus.point.position, [2, 0, 0])

  const panel = controlPointPanelInfo(document, ['cv-1'], true, {
    curveId: 'cv-1',
    groupIndex: 0,
    pointIndex: 1,
  })
  assert.equal(panel.enabled, true)
  assert.ok(JSON.stringify(panel).includes('极点'))

  const closed = controlPointPanelInfo(document, ['cv-1'], false)
  assert.equal(closed.enabled, false)

  assert.equal(formatControlPointState(true), '控制点：开')
  const state = createControlPointState(true)
  assert.equal(state.get().enabled, true)
})
