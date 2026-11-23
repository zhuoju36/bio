import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  buildResults,
  renderResults,
  splitMaxAbsComponent,
  summarizeChecks,
} from '../results.js'
import { createStubDocument, findByClass, vnodeText } from './dom-stub.js'
import { renderDom } from '../vdom.js'
import {
  sampleChecks,
  sampleDocument,
  sampleRun,
  sampleSpecs,
} from './fixtures.js'

function view(overrides = {}) {
  return {
    document: sampleDocument(),
    run: sampleRun(),
    stale: false,
    checks: sampleChecks(),
    checkSpecs: sampleSpecs(),
    ...overrides,
  }
}

function textOf(overrides = {}) {
  return vnodeText(renderResults(view(overrides)))
}

function mountOf(overrides = {}) {
  const document = createStubDocument()
  return renderDom(renderResults(view(overrides)), document)
}

test('结果：dofs=6 时平动与转动分开取绝对值最大分量（量纲不同，不混）', () => {
  const results = buildResults(view())
  const dead = results.cases.find((item) => item.name === '恒载')
  assert.equal(dead.displacement.translation, '0.075 mm（分量下标 2）')
  assert.equal(dead.displacement.rotation, '7.6e-4 rad（分量下标 5）')
  assert.equal(dead.reaction.translation, '90 kN（分量下标 2）')
  assert.equal(dead.reaction.rotation, '12 kN·m（分量下标 5）')

  const wind = results.cases.find((item) => item.name === '风载')
  assert.equal(wind.displacement.translation, '2.1 mm（分量下标 0）')
  assert.equal(wind.displacement.rotation, '1.2e-3 rad（分量下标 5）')
})

test('结果：面板文字里平动与转动是两行，不合成一个数', () => {
  const text = textOf()
  assert.match(text, /平动最大值/)
  assert.match(text, /转动最大值/)
  assert.match(text, /0\.075 mm/)
  assert.match(text, /7\.6e-4 rad/)
  assert.match(text, /90 kN/)
  assert.match(text, /12 kN·m/)
})

test('结果：dofs=3（无转动自由度）不补 0，显式说明', () => {
  const run = sampleRun({
    dofs: 3,
    result: {
      cases: {
        恒载: {
          displacements: [0.002, 0, -0.001, 0, 0, 0, 0, 0, 0, 0, 0, 0],
          reactions: [30000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        },
      },
      provenance: sampleRun().result.provenance,
    },
  })
  const text = textOf({ run, checks: undefined, checkSpecs: undefined })
  assert.match(text, /2 mm（分量下标 0）/)
  assert.match(text, /没有转动自由度；不补 0/)
  assert.doesNotMatch(text, /rad/)
})

test('结果：数组长度不是 dofs 整数倍时不给最大值（不猜错位数据）', () => {
  const base = sampleRun()
  const run = sampleRun({
    result: {
      ...base.result,
      cases: {
        恒载: { displacements: new Array(23).fill(0), reactions: new Array(24).fill(0) },
      },
    },
  })
  const text = textOf({ run })
  assert.match(text, /数组长度 23 不是每结点自由度 dofs=6 的整数倍/)
  assert.doesNotMatch(text, /0\.075 mm/)
})

test('结果：数组含 NaN/Infinity 时不给最大值（坏结果不能被洗白）', () => {
  const base = sampleRun()
  const displacements = new Array(24).fill(0)
  displacements[2] = Number.NaN
  const run = sampleRun({
    result: {
      ...base.result,
      cases: {
        恒载: { displacements, reactions: new Array(24).fill(0) },
      },
    },
  })
  const text = textOf({ run })
  assert.match(text, /位移数组含 1 个非有限值/)
  assert.doesNotMatch(text, /NaN（/)
})

test('结果：求解器没返回位移数组时说明"没有结果"，不是 0', () => {
  const base = sampleRun()
  const run = sampleRun({
    result: {
      ...base.result,
      cases: { 恒载: { reactions: new Array(24).fill(0) } },
    },
  })
  const text = textOf({ run })
  assert.match(text, /该工况没有位移结果/)
  assert.doesNotMatch(text, /平动最大值/)
})

test('结果三态：尚未求解 → 可操作提示，不是"过期"', () => {
  const results = buildResults(view({ run: undefined, stale: false }))
  assert.equal(results.state, 'unsolved')
  assert.equal(results.message, '尚未求解')
  assert.match(results.detail, /点「求解」（F5）后这里显示结果/)
  const text = textOf({ run: undefined, stale: false })
  assert.match(text, /尚未求解/)
  assert.doesNotMatch(text, /结果已过期/)
  // F5 是按键名，不是结果数值：去掉它之后不能再出现任何数字。
  assert.equal(/\d/.test(text.replaceAll('F5', '')), false, `未求解面板不能出现数字：${text}`)
})

test('结果三态：有 run 但 stale → "结果已过期 / 模型已改，点求解重算"', () => {
  const results = buildResults(view({ stale: true }))
  assert.equal(results.state, 'expired')
  assert.equal(results.message, '结果已过期')
  assert.match(results.detail, /模型已改，点「求解」（F5）重算/)
  const text = textOf({ stale: true })
  assert.match(text, /结果已过期/)
  assert.doesNotMatch(text, /尚未求解/)
  assert.equal(/\d/.test(text.replaceAll('F5', '')), false, `过期面板不能出现数字：${text}`)
  assert.doesNotMatch(text, /mm|rad|kN/)
  assert.doesNotMatch(text, /不通过|通过/)
})

test('结果三态：run 可用 → "已求解"显示极值摘要（现有内容）', () => {
  const results = buildResults(view())
  assert.equal(results.state, 'ready')
  assert.match(textOf(), /平动最大值/)
  assert.match(textOf(), /0\.075 mm/)
})

test('结果：verdict none 且没有登记规格——显示"未配置规范验算"，绝不当成通过', () => {
  const results = buildResults(view({ checks: undefined, checkSpecs: undefined }))
  assert.equal(results.checks.status, 'unconfigured')
  assert.match(results.checks.text, /^未配置规范验算/)
  assert.doesNotMatch(results.checks.text, /^通过/)
  const text = textOf({ checks: undefined, checkSpecs: undefined })
  assert.match(text, /未配置规范验算/)
})

test('结果：全部跳过——显示"全部跳过——无法判断，不等于通过"', () => {
  const skipped = sampleChecks().map((check) => ({
    ...check,
    verdict: 'skipped',
    skipReason: '缺少指标提供者 storey.drift-ratio',
  }))
  const results = buildResults(view({ checks: skipped }))
  assert.equal(results.checks.status, 'none')
  assert.equal(results.checks.text, '全部跳过——无法判断，不等于通过')
  const text = textOf({ checks: skipped })
  assert.match(text, /全部跳过——无法判断，不等于通过/)
  assert.doesNotMatch(text, /^通过/)
})

test('结果：verdict=fail 高亮为 is-fail，作用/抗力/目标/工况都显示', () => {
  const root = mountOf()
  const failed = findByClass(root, 'is-fail')
  assert.equal(failed.length, 1, '只有失败的那条判据高亮')
  assert.equal(failed[0].dataset.verdict, 'fail')
  const text = root.textContent
  assert.match(text, /不通过：1 项判据不满足/)
  assert.match(text, /作用 3\.2e-3 rad/)
  assert.match(text, /抗力 1\.82e-3 rad/)
  assert.match(text, /目标：2层 #30/)
  assert.match(text, /工况：风载/)
  assert.match(text, /规范：GB 50011-2010（2016 修订版）/)
})

test('结果：跳过项显示原因，且不影响"有通过项"的总体结论', () => {
  const checks = sampleChecks().filter((check) => check.verdict !== 'fail')
  const results = buildResults(view({ checks }))
  assert.equal(results.checks.status, 'pass')
  assert.match(results.checks.text, /2 项判据中 1 项通过、1 项跳过（跳过不等于通过）/)
  const text = textOf({ checks })
  assert.match(text, /跳过原因：缺少指标提供者 storey\.drift-ratio/)
  assert.match(text, /结论：跳过/)
})

test('结果：全部通过时文案明确写"全部通过"', () => {
  const checks = sampleChecks().filter((check) => check.verdict === 'pass')
  const results = buildResults(view({ checks }))
  assert.equal(results.checks.status, 'pass')
  assert.equal(results.checks.text, '通过：1 项判据全部通过。')
})

test('结果：验算不可执行时如实报原因，不静默变成"未配置"或"通过"', () => {
  const results = buildResults(view({ checks: undefined, checksError: '无成功结果，请先运行分析' }))
  assert.equal(results.checks.status, 'unavailable')
  assert.match(results.checks.text, /规范验算未执行：无成功结果/)
  assert.doesNotMatch(results.checks.text, /^通过/)
})

test('结果：目标名从文档分组解析；查不到时退回 id，不显示 undefined', () => {
  const checks = [
    {
      checkId: 'x',
      verdict: 'pass',
      criterion: '某判据',
      target: { kind: 'group', id: 999 },
      inputs: {},
      codeVersion: 'v',
    },
  ]
  const text = textOf({ checks, checkSpecs: sampleSpecs() })
  assert.match(text, /目标：分组 #999/)
  assert.doesNotMatch(text, /undefined/)
})

test('结果：部分工况求解时如实标注 caseName 与被跳过的组合', () => {
  const run = sampleRun({
    caseName: '恒载',
    skippedCombinations: [{ name: '基本组合', reason: '引用了未求解的工况 风载' }],
  })
  const text = textOf({ run })
  assert.match(text, /本次只求解工况「恒载」/)
  assert.match(text, /荷载组合「基本组合」已跳过：引用了未求解的工况 风载/)
})

test('结果：没有任何工况结果时明确说"不能据此认为没有位移"，不显示 0', () => {
  const base = sampleRun()
  const run = sampleRun({ result: { ...base.result, cases: {} } })
  const text = textOf({ run, checks: undefined, checkSpecs: undefined })
  assert.match(text, /没有返回任何工况结果/)
  assert.doesNotMatch(text, /0 mm/)
})

test('结果：结果数据不完整时明确报错，不显示数字', () => {
  const run = sampleRun({ result: undefined })
  const text = textOf({ run })
  assert.match(text, /结果数据不完整/)
  assert.doesNotMatch(text, /mm/)
})

test('结果：summarizeChecks 与契约逐条同规则（空/全跳过/有通过/有失败）', () => {
  assert.deepEqual(summarizeChecks([]), { total: 0, pass: 0, fail: 0, skipped: 0, verdict: 'none' })
  assert.deepEqual(
    summarizeChecks([{ verdict: 'skipped' }, { verdict: 'skipped' }]),
    { total: 2, pass: 0, fail: 0, skipped: 2, verdict: 'none' },
  )
  assert.equal(
    summarizeChecks([{ verdict: 'pass' }, { verdict: 'skipped' }]).verdict,
    'pass',
    '跳过不否决通过，但计数必须保留',
  )
  assert.equal(
    summarizeChecks([{ verdict: 'pass' }, { verdict: 'fail' }]).verdict,
    'fail',
  )
})

test('结果：splitMaxAbsComponent 按 dof % dofs 分类，取绝对值最大', () => {
  const extrema = splitMaxAbsComponent([1, -3, 2, 0, 0, 9], 6, '位移')
  assert.deepEqual(extrema.translation, { value: 3, componentIndex: 1 })
  assert.deepEqual(extrema.rotation, { value: 9, componentIndex: 5 })

  const noRotation = splitMaxAbsComponent([1, -3, 2], 3, '位移')
  assert.deepEqual(noRotation.translation, { value: 3, componentIndex: 1 })
  assert.equal(noRotation.rotation, undefined)
})

test('结果：极小残差按 0.000 显示（2.9e-11 N 的水平反力不显示成 2.9e-14 kN）', () => {
  const base = sampleRun()
  const reactions = new Array(12).fill(0)
  reactions[0] = 2.9e-11
  const displacements = new Array(12).fill(0)
  displacements[0] = 2.9e-11
  const run = sampleRun({
    result: {
      ...base.result,
      cases: {
        恒载: { displacements, reactions },
      },
    },
  })
  const results = buildResults(view({ run }))
  const dead = results.cases[0]
  assert.equal(dead.reaction.translation, '0.000 kN（分量下标 0）')
  assert.equal(dead.displacement.translation, '0.000 mm（分量下标 0）')
  const text = textOf({ run })
  assert.match(text, /0\.000 kN/)
  assert.doesNotMatch(text, /e-1[0-9]/, '显示层不出现科学计数残差')
})
