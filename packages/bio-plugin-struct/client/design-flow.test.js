/**
 * 通用验算流程图布局（P337）的单测。
 *
 * 钉住：4 列坐标、节点数/高度随文本增长、实路径边高亮、同列竖向边、
 * 文本折行（渲染与布局共用一份，防止 SVG 文字重叠）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  FLOW_COLUMN_GAP,
  FLOW_NODE_WIDTH,
  FLOW_PADDING,
  layoutDesignFlow,
  flowNodeLines,
  wrapFlowText,
} from './design-flow.js'

function flowOf() {
  const nodes = [
    { id: 'input', kind: 'input', label: '设计输入', condition: null, provision: null, status: null, dc: null, active: true },
    { id: 'forces', kind: 'forces', label: '控制站 / 组合内力', condition: null, provision: null, status: null, dc: null, active: true },
    {
      id: 'check:pass',
      kind: 'check',
      label: '强度',
      condition: 'σ ≤ f（D/C ≤ 1.0）',
      provision: 'GB 50017-2017 8.1.1-1',
      status: 'pass',
      dc: 0.4,
      active: true,
    },
    {
      id: 'check:fail',
      kind: 'check',
      label: '整体稳定',
      condition: 'N/(φ·A) + 弯矩项 ≤ f',
      provision: 'GB 50017-2017 8.2.5-2',
      status: 'fail',
      dc: 1.12,
      active: true,
    },
    {
      id: 'check:not-run',
      kind: 'check',
      label: '截面分类',
      condition: 'b/t ≤ 表 3.5.1',
      provision: 'GB 50017-2017 3.5.1',
      status: 'not-run',
      dc: null,
      active: false,
    },
    { id: 'control', kind: 'control', label: '控制 D/C', condition: 'D/C ≤ 1.00', provision: null, status: 'fail', dc: 1.12, active: true },
    { id: 'conclusion', kind: 'conclusion', label: '结论：不通过', condition: null, provision: null, status: 'fail', dc: null, active: true },
  ]
  const edges = []
  edges.push({ from: 'input', to: 'forces', active: true })
  edges.push({ from: 'forces', to: 'check:pass', active: true })
  edges.push({ from: 'forces', to: 'check:fail', active: true })
  edges.push({ from: 'forces', to: 'check:not-run', active: false })
  edges.push({ from: 'check:pass', to: 'control', active: true })
  edges.push({ from: 'check:fail', to: 'control', active: true })
  edges.push({ from: 'check:not-run', to: 'control', active: false })
  edges.push({ from: 'control', to: 'conclusion', active: true })
  return {
    nodes,
    edges,
    path: ['input', 'forces', 'check:pass', 'check:fail', 'control', 'conclusion'],
  }
}

test('布局：4 列固定宽度，节点按 path 高亮，边 active 与两端一致', () => {
  const layout = layoutDesignFlow(flowOf())
  assert.equal(layout.width, FLOW_PADDING * 2 + FLOW_NODE_WIDTH * 4 + FLOW_COLUMN_GAP * 3)
  assert.equal(layout.nodes.length, 7)
  assert.equal(layout.byId.get('input').column, 0)
  assert.equal(layout.byId.get('forces').column, 0)
  assert.equal(layout.byId.get('check:pass').column, 1)
  assert.equal(layout.byId.get('control').column, 2)
  assert.equal(layout.byId.get('conclusion').column, 3)
  // 同列：input 在 forces 上方，竖向边。
  assert.ok(layout.byId.get('input').y < layout.byId.get('forces').y)
  const sameColumn = layout.edges.find((edge) => edge.from === 'input' && edge.to === 'forces')
  assert.equal(sameColumn.active, true)
  assert.equal(sameColumn.points.length, 2)
  assert.equal(sameColumn.points[0][0], sameColumn.points[1][0])
  // 跨列：至少 4 个点（正交折线），active 跟着 path。
  const toNotRun = layout.edges.find((edge) => edge.to === 'check:not-run')
  assert.equal(toNotRun.active, false)
  assert.ok(toNotRun.points.length >= 4)
  const toFail = layout.edges.find((edge) => edge.to === 'check:fail')
  assert.equal(toFail.active, true)
  // 所有坐标都非负且在画布内。
  for (const entry of layout.nodes) {
    assert.ok(entry.x >= 0 && entry.y >= 0)
    assert.ok(entry.x + entry.width <= layout.width)
    assert.ok(entry.y + entry.height <= layout.height)
  }
})

test('文本折行：中英文按字符数切分；条件/条文行数影响节点高度', () => {
  assert.deepEqual(wrapFlowText('abcdef', 2), ['ab', 'cd', 'ef'])
  assert.deepEqual(wrapFlowText('', 10), [])
  const short = flowNodeLines({ label: '强度', condition: null, provision: null })
  assert.equal(short.label.length, 1)
  const long = flowNodeLines({
    label: '双向压弯整体稳定（平面外）',
    condition: 'N/(φy·A) + βtx·Mx/(φb·Wx) + βmy·My/(γy·Wy) ≤ f（D/C ≤ 1.0）',
    provision: 'GB 50017-2017 8.2.5-2',
  })
  assert.ok(long.label.length >= 1)
  assert.ok(long.condition.length >= 2)
  const layoutShort = layoutDesignFlow({ nodes: [{ id: 'a', kind: 'check', label: '强度' }], edges: [] })
  const layoutLong = layoutDesignFlow({
    nodes: [{ id: 'a', kind: 'check', label: '双向压弯整体稳定（平面外）', condition: long.condition.join(''), provision: long.provision.join('') }],
    edges: [],
  })
  assert.ok(layoutLong.byId.get('a').height > layoutShort.byId.get('a').height)
})
