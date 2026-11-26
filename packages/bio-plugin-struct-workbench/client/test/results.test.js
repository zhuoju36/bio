import assert from 'node:assert/strict'
import { test } from 'node:test'

import { t } from '../i18n.js'

import {
  buildResults,
  renderResults,
  splitMaxAbsComponent,
  summarizeChecks,
} from '../results.js'
import { collectElements, createStubDocument, findByClass, findByTag, vnodeText } from './dom-stub.js'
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
  const dead = results.cases.find((item) => item.name === t('workbench.dead'))
  assert.equal(dead.displacement.translation, '0.075 mm（结点 1 · uZ）')
  assert.equal(dead.displacement.rotation, '7.6e-4 rad（结点 1 · rZ）')
  assert.equal(dead.reaction.translation, '90 kN（结点 1 · uZ）')
  assert.equal(dead.reaction.rotation, '12 kN·m（结点 1 · rZ）')

  const wind = results.cases.find((item) => item.name === t('workbench.wind'))
  assert.equal(wind.displacement.translation, '2.1 mm（结点 1 · uX）')
  assert.equal(wind.displacement.rotation, '1.2e-3 rad（结点 1 · rZ）')
})

test('结果：内容区不重复段标题——ready 与未求解都没有 h3「结果」（审计条目 ③）', () => {
  for (const overrides of [{}, { run: undefined }]) {
    const root = mountOf(overrides)
    assert.deepEqual(
      findByTag(root, 'h3'),
      [],
      '右栏段标题已经写着「结果」，内容区不再重复；三态提示也不该补一个',
    )
  }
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

test('结果：位置读成"结点 + 分量"，不是求解器的分量下标（审计条目 ⑦）', () => {
  // 用户给的验收样本：下标 14、dofs=6 → 结点 3 · uZ。
  const displacements = new Array(18).fill(0)
  displacements[14] = 1.07432e-3
  const base = sampleRun()
  const run = sampleRun({
    result: {
      ...base.result,
      cases: { 恒载: { displacements, reactions: new Array(18).fill(0) } },
    },
  })
  const results = buildResults(view({ run }))
  assert.equal(results.cases[0].displacement.translation, '1.07432 mm（结点 3 · uZ）')
  assert.doesNotMatch(results.cases[0].displacement.translation, /分量下标/)
})

test('结果：元信息写"每结点 N 自由度"，输入哈希保留（审计条目 ⑦）', () => {
  const text = textOf()
  assert.match(text, /每结点 6 自由度/)
  assert.doesNotMatch(text, /dofs=/)
  // 哈希是排障信息，右栏保留一处（状态栏不再重复）。
  assert.match(text, /输入哈希 hash-abc/)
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
  assert.match(text, /2 mm（结点 1 · uX）/)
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
  assert.equal(results.message, t('workbench.not-solved'))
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
  assert.equal(results.message, t('workbench.results-expired'))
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
  assert.equal(results.checks.text, t('workbench.results.checks-all-skipped'))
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
    caseName: t('workbench.dead'),
    skippedCombinations: [{ name: t('workbench.fundamental'), reason: '引用了未求解的工况 风载' }],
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
  const extrema = splitMaxAbsComponent([1, -3, 2, 0, 0, 9], 6, t('workbench.displacement'))
  assert.deepEqual(extrema.translation, { value: 3, componentIndex: 1 })
  assert.deepEqual(extrema.rotation, { value: 9, componentIndex: 5 })

  const noRotation = splitMaxAbsComponent([1, -3, 2], 3, t('workbench.displacement'))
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
  assert.equal(dead.reaction.translation, '0.000 kN（结点 1 · uX）')
  assert.equal(dead.displacement.translation, '0.000 mm（结点 1 · uX）')
  const text = textOf({ run })
  assert.match(text, /0\.000 kN/)
  assert.doesNotMatch(text, /e-1[0-9]/, '显示层不出现科学计数残差')
})

/* ────────────────────── 模态 / 屈曲：按分析类型分支 ────────────────────── */

/** 一份模态 run（无工况，结果在 modal 里；与 /api/solve 的序列化形状一致）。 */
function modalRun(overrides = {}) {
  const base = sampleRun()
  return {
    ...base,
    ...overrides,
    result: {
      cases: {},
      modal: {
        frequencies: [1.5, 4.25],
        eigenvalues: [88.83, 713.7],
        modes: [
          [0.1, -0.2, 0.3],
          [-0.4, 0.5, -0.6],
        ],
        massParticipation: [
          { direction: 0, ratios: [0.6, 0.25] },
          { direction: 1, ratios: [0.7, 0.15] },
          { direction: 2, ratios: [0.01, 0.02] },
        ],
        converged: true,
        ...overrides.modal,
      },
      provenance: base.result.provenance,
    },
  }
}

/** 一份屈曲 run（同样没有工况）。 */
function bucklingRun(overrides = {}) {
  const base = sampleRun()
  return {
    ...base,
    result: {
      cases: {},
      buckling: { factors: [3.2, 7.5], ...overrides.buckling },
      provenance: base.result.provenance,
    },
  }
}

test('结果分支：模态结果渲染频率/周期/参与质量表，不套静力工况极值', () => {
  const results = buildResults(view({ run: modalRun() }))
  assert.equal(results.state, 'ready')
  assert.equal(results.analysis.kind, 'modal')
  assert.deepEqual(results.cases, [])
  assert.equal(results.analysis.rows.length, 2)
  assert.deepEqual(results.analysis.rows[0], {
    order: '1',
    frequency: '1.5',
    period: '0.667',
    ratioX: '0.6',
    ratioY: '0.7',
    ratioZ: '0.01',
  })

  const text = textOf({ run: modalRun() })
  assert.match(text, /自振模态/)
  assert.match(text, /阶次/)
  assert.match(text, /频率 f \(Hz\)/)
  assert.match(text, /周期 T \(s\)/)
  assert.match(text, /参与质量比 X/)
  assert.match(text, /0\.667/)
  assert.doesNotMatch(text, /平动最大值/)
  assert.doesNotMatch(text, /没有返回任何工况结果/, '模态本来就没有工况，不能报成"求解器漏了"')
})

test('结果分支：模态缺参与质量时显示"—"并说明"内核没有返回"，不显示 0', () => {
  const run = modalRun()
  delete run.result.modal.massParticipation
  const text = textOf({ run })
  assert.match(text, /参与质量比 X/)
  assert.match(text, /内核没有返回振型参与质量/)
  assert.match(text, /不补 0/)
  // 表格单元格里不能出现参与质量 0（0.000 只可能来自频率/周期列，这里断言列标题后的内容）
  assert.doesNotMatch(text, /1 \| 1\.5 \| 0\.667 \| 0\.000/)
})

test('结果分支：模态频率极小残差按 displayNumber 归零（1e-9 阈值）', () => {
  const run = modalRun()
  run.result.modal.frequencies = [2.9e-11, 0]
  run.result.modal.eigenvalues = [0, 0]
  const results = buildResults(view({ run }))
  // 2.9e-11 Hz 是数值残差：按 1e-9 阈值显示成 0.000（但周期仍可由它算出，
  // 那是真实的倒数关系——不能为了"好看"把周期也归零）。
  assert.equal(results.analysis.rows[0].frequency, '0.000')
  assert.notEqual(results.analysis.rows[0].period, '—')
  // 频率严格为 0 时周期无定义：给"—"，不编一个 Infinity。
  assert.equal(results.analysis.rows[1].frequency, '0.000')
  assert.equal(results.analysis.rows[1].period, '—')
})

test('结果分支：模态缺频率时不给数字，并说明缺的是什么', () => {
  const run = modalRun()
  delete run.result.modal.frequencies
  const results = buildResults(view({ run }))
  assert.deepEqual(results.analysis.rows, [])
  assert.match(textOf({ run }), /内核没有返回固有频率/)
})

test('结果分支：振型过大被截断时说明原因（频率仍照常显示）', () => {
  const run = modalRun()
  delete run.result.modal.modes
  run.result.modal.modesOmitted = true
  run.result.modal.modesOmittedReason = '振型数据过大（2001 阶共 2001000 个数，上限 2000000）：暂不传输。'
  const text = textOf({ run })
  assert.match(text, /振型未随结果传输/)
  assert.match(text, /振型数据过大/)
  assert.match(text, /1\.5/)
})

test('结果分支：模态未收敛时明确标注（频率不是可信最终解）', () => {
  const run = modalRun()
  run.result.modal.converged = false
  assert.match(textOf({ run }), /未收敛/)
})

test('结果分支：模态的序列化问题原样显示在面板上', () => {
  const run = modalRun()
  run.result.modal.problems = ['参与系数（participation.factors）不是有限数值数组，未随响应传输。']
  assert.match(textOf({ run }), /participation\.factors/)
})

test('结果分支：屈曲结果渲染因子表，并说明参考工况与"不给临界荷载"的原因', () => {
  const run = bucklingRun()
  run.result.buckling.referenceCase = t('workbench.dead')
  const results = buildResults(view({ run }))
  assert.equal(results.analysis.kind, 'buckling')
  assert.deepEqual(results.analysis.rows, [
    { order: '1', factor: '3.2' },
    { order: '2', factor: '7.5' },
  ])
  const text = textOf({ run })
  assert.match(text, /弹性屈曲/)
  assert.match(text, /屈曲因子/)
  assert.match(text, /参考工况：恒载/)
  assert.match(text, /不含参考工况的构件轴力/)
  assert.doesNotMatch(text, /平动最大值/)
  assert.doesNotMatch(text, /没有返回任何工况结果/)
})

test('结果分支：屈曲没有登记参考工况时不猜第一条，明确说"未登记"', () => {
  const text = textOf({ run: bucklingRun() })
  assert.match(text, /参考工况未登记/)
  assert.doesNotMatch(text, /参考工况：恒载/)
})

test('结果分支：屈曲因子缺省时不给数字，说明缺的是哪一项', () => {
  const run = bucklingRun()
  delete run.result.buckling.factors
  const results = buildResults(view({ run }))
  assert.deepEqual(results.analysis.rows, [])
  assert.match(textOf({ run }), /没有返回屈曲因子/)
})

test('结果分支：modal 形状坏掉时明确报"无法读取"，不显示数字也不崩', () => {
  const run = {
    ...sampleRun(),
    result: { cases: {}, modal: 'bad', provenance: sampleRun().result.provenance },
  }
  const results = buildResults(view({ run }))
  assert.equal(results.analysis.kind, 'modal')
  assert.match(results.analysis.problems[0], /modal 不是对象/)
  assert.doesNotMatch(textOf({ run }), /mm/)
})

test('结果分支：切回线性静力仍显示工况极值（模态字段缺省 → 静力布局）', () => {
  const text = textOf()
  assert.match(text, /平动最大值/)
  assert.doesNotMatch(text, /自振模态/)
  assert.doesNotMatch(text, /弹性屈曲/)
})

test('结果：autoConstrained 非空时显示诊断——结点/分量摘要，最多前 10 个', () => {
  const run = sampleRun()
  run.result.cases['恒载'].autoConstrained = [0, 1, 5, 6, 7, 11]
  const root = mountOf({ run })
  const notice = collectElements(
    root,
    (element) => element.dataset?.role === 'auto-constrained',
  )[0]
  assert.ok(notice, '纯板 / 纯膜的自动约束必须显示，不能静默')
  assert.match(notice.textContent, /自动约束 6 个自由度/)
  assert.match(notice.textContent, /结点 1 · UX/)
  assert.match(notice.textContent, /结点 1 · RZ/)
  assert.match(notice.textContent, /结点 2 · UX/)
})

test('结果：autoConstrained 超过 10 个时只列前 10 个并注明其余略', () => {
  const run = sampleRun()
  run.result.cases['恒载'].autoConstrained = Array.from({ length: 12 }, (_, index) => index)
  const root = mountOf({ run })
  const notice = collectElements(
    root,
    (element) => element.dataset?.role === 'auto-constrained',
  )[0]
  assert.ok(notice)
  assert.match(notice.textContent, /…/)
  assert.doesNotMatch(notice.textContent, /结点 3 ·/, '第 11 个不应逐条列出')
})

test('结果：没有 autoConstrained（shell / frame 模型）时不显示自动约束提示', () => {
  const text = textOf()
  assert.doesNotMatch(text, /自动约束/)
})
