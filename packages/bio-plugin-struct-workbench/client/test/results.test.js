/**
 * 结果面板的渲染层（P158）。
 *
 * 数据 / 规则由 `selected-result.test.js` 按决策点覆盖；这里只钉住"画出来的是
 * 选中目标的结果"以及"旧汇总 UI 确实不在了"：极值、模态频率表、时程曲线、
 * 规范验算判据一旦重新出现在面板里，用户又会把 A 的极值读成当前选中的 B。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { t } from '../i18n.js'
import { createResultsPanel, renderResults, splitMaxAbsComponent } from '../results.js'
import { createStubDocument, findByClass, findByTag } from './dom-stub.js'
import { renderDom } from '../vdom.js'

const tuple = [-100e3, 20e3, 30e3, -40e3, -50e3, -60e3, 110e3, -21e3, -31e3, 41e3, 51e3, 61e3]

function endForces() {
  return {
    values: tuple,
    offsets: [0, 12],
    elementIds: [101],
    bases: ['local'],
    types: ['frame3d'],
  }
}

function sampleRun() {
  return {
    dofs: 6,
    result: {
      cases: {
        恒载: {
          kind: 'static',
          localEndForces: endForces(),
          displacements: [0, 0, 0, 0, 0, 0, 0.001, 0.002, 0.003, 0.02, 0.03, 0.04],
          reactions: [0, 0, 0, 0, 0, 0, 1000, 2000, 3000, 4000, 5000, 6000],
        },
      },
      provenance: {},
    },
  }
}

function sampleView(overrides = {}) {
  return {
    document: { members: [{ id: 1, kind: 'frame', name: 'B1' }] },
    selectionSet: { members: [1], nodes: [] },
    run: sampleRun(),
    stale: false,
    memberToElements: new Map([[1, [101]]]),
    resultCase: '恒载',
    ...overrides,
  }
}

const mount = (overrides) => renderDom(renderResults(sampleView(overrides)), createStubDocument())

test('结果面板：没有选中 → 只画选择提示，不画旧汇总 / 验算 / 时程', () => {
  const root = mount({ selectionSet: { members: [], nodes: [] } })
  assert.equal(root.dataset.state, 'no-selection')
  assert.match(root.textContent, /选中一个构件或节点/)
  assert.deepEqual(findByClass(root, 'bio-result-checks'), [])
  assert.deepEqual(findByClass(root, 'bio-result-analysis'), [])
  assert.deepEqual(findByClass(root, 'bio-result-case'), [])
  assert.doesNotMatch(root.textContent, /平动最大值|规范验算|自振模态|时程/)
  assert.doesNotMatch(root.textContent, /mm|kN|rad/)
})

test('结果面板：单选构件 → 目标 + i/j 端力表；数值右对齐', () => {
  const root = mount()
  assert.equal(root.dataset.state, 'ready')
  assert.equal(root.dataset.mode, 'member')
  assert.match(root.textContent, /构件 #1 · B1/)
  assert.match(root.textContent, /工况「恒载」/)
  const tables = findByClass(root, 'bio-result-table')
  assert.equal(tables.length, 1)
  assert.match(tables[0].textContent, /100 kN/)
  assert.match(tables[0].textContent, /110 kN/)
  const cells = findByTag(tables[0], 'td')
  assert.ok(cells.length >= 18, '六分量 × i/j 两端 = 18 个数')
  for (const cell of cells) {
    assert.match(cell.style.cssText, /text-align:right/, '数字列必须右对齐')
  }
})

test('结果面板：单选结点 → 位移 / 反力两段', () => {
  const root = mount({ selectionSet: { members: [], nodes: [2] } })
  assert.equal(root.dataset.mode, 'node')
  assert.match(root.textContent, /结点 #2/)
  assert.match(root.textContent, /位移/)
  assert.match(root.textContent, /反力/)
  assert.match(root.textContent, /0\.001 m/)
  assert.match(root.textContent, /1 kN/)
})

test('结果面板：结果已过期 → 只说明过期（保留目标名），旧端力不画', () => {
  const root = mount({ stale: true })
  assert.equal(root.dataset.state, 'expired')
  assert.match(root.textContent, /构件 #1/)
  assert.match(root.textContent, /结果已过期/)
  assert.doesNotMatch(root.textContent, /100 kN|0\.001 m|平动最大值|规范验算/)
})

test('结果面板：多选时也不显示旧的规范验算判据', () => {
  const checks = [
    {
      checkId: 'gb50011-2010.5.5.1',
      verdict: 'fail',
      criterion: '层间位移角',
      demand: 0.0032,
      capacity: 0.0018,
      unit: 'rad',
      target: { kind: 'group', id: 30 },
    },
  ]
  const root = mount({
    selectionSet: { members: [1, 2], nodes: [] },
    checks,
    checkSpecs: [{ id: 'gb50011-2010.5.5.1' }],
  })
  assert.equal(root.dataset.state, 'multi-selection')
  assert.match(root.textContent, /当前选中 2 个对象/)
  assert.doesNotMatch(root.textContent, /规范验算|不通过|层间位移角/)
  assert.deepEqual(findByClass(root, 'bio-result-checks'), [])
})

test('结果面板：面板描述符的标题 / 槽位 / 组合点保持不变', () => {
  const panel = createResultsPanel(undefined)
  assert.equal(panel.id, 'struct-workbench.results')
  assert.equal(panel.title, t('workbench.results'))
  assert.equal(panel.slot, 'right')
  assert.equal(panel.group, 'results')
  assert.deepEqual(panel.regions, ['results.sections', 'results.columns'])
})

test('splitMaxAbsComponent：仍供底栏结果表使用，按 dof % dofs 分类', () => {
  const extrema = splitMaxAbsComponent([1, -3, 2, 0, 0, 9], 6, t('workbench.displacement'))
  assert.deepEqual(extrema.translation, { value: 3, componentIndex: 1 })
  assert.deepEqual(extrema.rotation, { value: 9, componentIndex: 5 })

  const noRotation = splitMaxAbsComponent([1, -3, 2], 3, t('workbench.displacement'))
  assert.deepEqual(noRotation.translation, { value: 3, componentIndex: 1 })
  assert.equal(noRotation.rotation, undefined)
})

test('结果面板：正常结果也不画 h3（段标题已经写着「结果」）', () => {
  const root = mount()
  assert.deepEqual(findByTag(root, 'h3'), [], '内容区不重复右栏段标题')
})
