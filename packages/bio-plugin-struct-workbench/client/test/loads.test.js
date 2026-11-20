import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildLoads, describeLoad, renderLoads } from '../loads.js'
import { createStubDocument, findByClass, vnodeText } from './dom-stub.js'
import { renderDom } from '../vdom.js'
import { sampleDocument } from './fixtures.js'

function patternNamed(loads, name) {
  return loads.patterns.find((entry) => entry.pattern.name === name)
}

function caseNamed(loads, name) {
  return loads.cases.find((entry) => entry.loadCase.name === name)
}

test('荷载：三级结构都在——样式 2、工况 3、组合 2', () => {
  const loads = buildLoads({ document: sampleDocument() })
  assert.equal(loads.patterns.length, 2)
  assert.equal(loads.cases.length, 3)
  assert.equal(loads.combinations.length, 2)
  const text = vnodeText(renderLoads({ document: sampleDocument() }))
  assert.match(text, /① 荷载样式（2）/)
  assert.match(text, /② 荷载工况（3）/)
  assert.match(text, /③ 荷载组合（2）/)
})

test('荷载：同一批样式被多个工况复用——反向索引必须看得出来', () => {
  const loads = buildLoads({ document: sampleDocument() })
  const dead = patternNamed(loads, '恒载样式')
  assert.equal(dead.reusedBy.length, 2, '恒载样式被恒载工况与恒载+风载工况复用')
  assert.deepEqual(
    dead.reusedBy.map((item) => [item.caseName, item.factor]),
    [
      ['恒载', 1],
      ['恒载+风载', 1],
    ],
  )

  const wind = patternNamed(loads, '风载样式')
  assert.deepEqual(
    wind.reusedBy.map((item) => [item.caseName, item.factor]),
    [
      ['风载', 1],
      ['恒载+风载', 0.6],
    ],
  )

  const text = vnodeText(renderLoads({ document: sampleDocument() }))
  assert.match(text, /被 2 个工况引用：恒载 ×1、恒载\+风载 ×1/)
  assert.match(text, /风载 ×1、恒载\+风载 ×0\.6/)
})

test('荷载：引用数为 2 以上时样式带 is-reused 标记', () => {
  const document = createStubDocument()
  const root = renderDom(renderLoads({ document: sampleDocument() }), document)
  const reused = findByClass(root, 'is-reused')
  assert.equal(reused.length, 2, '恒载样式与风载样式都被 2 个工况引用')

  const once = sampleDocument({
    loadCases: [{ id: 50, name: '只有一个工况', patterns: [{ patternId: 40, factor: 1 }] }],
  })
  const single = renderDom(renderLoads({ document: once }), document)
  assert.equal(findByClass(single, 'is-reused').length, 0)
  assert.equal(findByClass(single, 'bio-load-pattern').length, 2)
})

test('荷载：工况行显示引用的样式名与系数（不是 id 堆）', () => {
  const loads = buildLoads({ document: sampleDocument() })
  const mixed = caseNamed(loads, '恒载+风载')
  assert.deepEqual(
    mixed.references.map((item) => [item.pattern?.name, item.factor]),
    [
      ['恒载样式', 1],
      ['风载样式', 0.6],
    ],
  )
  const text = vnodeText(renderLoads({ document: sampleDocument() }))
  assert.match(text, /恒载\+风载 #52/)
  assert.match(text, /恒载样式 #40 ×1/)
  assert.match(text, /风载样式 #41 ×0\.6/)
})

test('荷载：组合行显示引用的工况与分项系数', () => {
  const loads = buildLoads({ document: sampleDocument() })
  const fundamental = loads.combinations.find((entry) => entry.combination.name === '基本组合')
  assert.deepEqual(
    fundamental.factors.map((item) => [item.loadCase?.name, item.value]),
    [
      ['恒载', 1.2],
      ['风载', 1.4],
    ],
  )
  const text = vnodeText(renderLoads({ document: sampleDocument() }))
  assert.match(text, /基本组合 · 基本组合 #60/)
  assert.match(text, /恒载 #50 ×1\.2/)
  assert.match(text, /风载 #51 ×1\.4/)
})

test('荷载：工况引用不存在的样式时显式标"不在文档中"，不静默丢', () => {
  const document = sampleDocument({
    loadCases: [{ id: 50, name: '悬空工况', patterns: [{ patternId: 99, factor: 1 }] }],
    loadCombinations: [],
  })
  const loads = buildLoads({ document })
  assert.equal(loads.cases[0].references[0].pattern, undefined)
  const text = vnodeText(renderLoads({ document }))
  assert.match(text, /样式 #99（不在文档中） ×1/)
})

test('荷载：组合引用不存在的工况时显式标"不在文档中"', () => {
  const document = sampleDocument({
    loadCombinations: [
      { id: 60, name: '坏组合', kind: 'fundamental', factors: [{ caseId: 88, factor: 1.2 }] },
    ],
  })
  const text = vnodeText(renderLoads({ document }))
  assert.match(text, /工况 #88（不在文档中） ×1\.2/)
})

test('荷载：引用缺省系数按契约视为 1，不显示 undefined', () => {
  const document = sampleDocument({
    loadCases: [{ id: 50, name: '默认系数', patterns: [{ patternId: 40 }] }],
    loadCombinations: [],
  })
  const loads = buildLoads({ document })
  assert.equal(loads.cases[0].references[0].factor, 1)
  const text = vnodeText(renderLoads({ document }))
  assert.match(text, /恒载样式 #40 ×1/)
  assert.doesNotMatch(text, /undefined|NaN/)
})

test('荷载：空文档不崩，三级各自说"没有"，不是空白', () => {
  const document = sampleDocument({ patterns: [], loadCases: [], loadCombinations: [] })
  assert.doesNotThrow(() => renderLoads({ document }))
  const text = vnodeText(renderLoads({ document }))
  assert.match(text, /没有荷载样式/)
  assert.match(text, /没有荷载工况/)
  assert.match(text, /没有荷载组合/)
})

test('荷载：未打开文档时显示等待提示', () => {
  const text = vnodeText(renderLoads({ document: null }))
  assert.match(text, /尚未打开项目文档/)
})

test('荷载：结点/线/面荷载按界面单位显示，换算只在 units.js', () => {
  assert.equal(
    describeLoad({ kind: 'nodal', member: 2, end: 'j', components: { fz: -60000 } }),
    '构件 #2 j 端 · fz=-60 kN',
  )
  assert.equal(
    describeLoad({ kind: 'line', member: 1, direction: 'global-Z', q: 5000 }),
    '构件 #1 · 整体 Z · 5 kN/m',
  )
  assert.equal(
    describeLoad({ kind: 'surface', member: 3, direction: 'global-Z', q: 2000 }),
    '构件 #3 · 整体 Z · 2 kN/m²',
  )
  assert.match(describeLoad({ kind: 'nodal', member: 1, end: 'i', components: { mx: 12000 } }), /mx=12 kN·m/)
  assert.match(describeLoad({ kind: '外星荷载' }), /未知荷载类型/)
})

test('荷载：每个样式是独立 section，带 dataset 便于定位', () => {
  const document = createStubDocument()
  const root = renderDom(renderLoads({ document: sampleDocument() }), document)
  const patterns = findByClass(root, 'bio-load-pattern')
  assert.equal(patterns.length, 2)
  assert.deepEqual(
    patterns.map((element) => element.dataset.patternId),
    ['40', '41'],
  )
  assert.match(root.textContent, /自重系数 1/)
})

test('荷载：非法系数显示破折号，不被洗成"合法的 1 倍"', () => {
  const document = sampleDocument({
    loadCases: [
      { id: 50, name: '坏工况', patterns: [{ patternId: 40, factor: Number.NaN }] },
    ],
    loadCombinations: [
      { id: 60, name: '坏组合', kind: 'fundamental', factors: [{ caseId: 50 }] },
    ],
  })
  const text = vnodeText(renderLoads({ document }))
  assert.match(text, /恒载样式 #40 ×—/, '工况引用里的 NaN 系数不能显示成 ×1')
  assert.match(text, /坏工况 #50 ×—/, '组合分项系数缺失不能显示成 ×1')
  assert.doesNotMatch(text, /NaN|undefined/)
})
