import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ElementTypeRegistry, checkTypeSupport, collectRequiredTypes } from './element-types.ts'
import type { ElementTypeSpec } from './element-types.ts'
import { validateAnalysisModel } from './validate.ts'
import type { AnalysisModel, ElementReleases } from './model.ts'

/** 一个两结点单单元的有效模型（门式刚架的最小形态）。 */
function validModel(): AnalysisModel {
  return {
    dofs: 3,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
      { id: 3, coords: [0, 4, 0] },
      { id: 4, coords: [6, 4, 0] },
    ],
    elements: [
      { id: 1, type: 'frame3d', nodes: [1, 2], material: 'C30', props: { section: '600x900' } },
      { id: 2, type: 'frame3d', nodes: [1, 3], material: 'C30', props: { section: '600x900' } },
      { id: 3, type: 'frame3d', nodes: [2, 4], material: 'C30', props: { section: '600x900' } },
      { id: 4, type: 'frame3d', nodes: [3, 4], material: 'C30', props: { section: '600x900' } },
    ],
    restraints: [
      { node: 1, fixed: 0b111 },
      { node: 2, fixed: 0b111 },
    ],
    loadCases: [
      {
        name: '恒载',
        forces: [{ node: 3, dof: 1, value: -1000 }],
        gravity: 1,
      },
      { name: '活载', forces: [{ node: 4, dof: 1, value: -500 }] },
    ],
    combinations: [{ name: '基本组合', factors: { 恒载: 1.2, 活载: 1.4 } }],
  }
}

function types(): ElementTypeRegistry {
  const registry = new ElementTypeRegistry()
  registry.register({
    id: 'frame3d',
    nodeCount: 2,
    loadComponents: 6,
    // 与 femrs 适配层的声明一致：只支持局部 y/z 两个横向分量。
    supportedLoadComponents: [1, 2],
    requiredProps: ['section'],
  })
  return registry
}

function codes(issues: readonly { code: string }[]): string[] {
  return issues.map((i) => i.code)
}

/** 在第一个单元上加端部释放；默认用 6 自由度模型（释放只对含转动的模型有意义）。 */
function withReleases(releases: ElementReleases, dofs = 6): AnalysisModel {
  const base: AnalysisModel = { ...validModel(), dofs }
  const first = base.elements[0]!
  return { ...base, elements: [{ ...first, releases }, ...base.elements.slice(1)] }
}

/** 把「恒载」换成单个单元的均布荷载，保留其余工况与组合（避免误报组合缺工况）。 */
function withElementLoad(components: readonly number[]): AnalysisModel {
  const base = validModel()
  return {
    ...base,
    loadCases: [
      { name: '恒载', elementLoads: [{ element: 1, components }] },
      base.loadCases![1]!,
    ],
  }
}

/**
 * 构造类型系统之外的数据，模拟 JSON / 插件的坏数据。
 *
 * 断言在这里是安全的：校验函数的职责就是拦住类型检查覆盖不到的运行时数据。
 */
function foreign<T>(value: unknown): T {
  return value as T
}

test('有效的模型通过校验', () => {
  const report = validateAnalysisModel(validModel(), types())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
})

test('不提供类型注册表时跳过类型相关检查', () => {
  const report = validateAnalysisModel(validModel())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
})

test('结点编号重复被检出', () => {
  const model = validModel()
  model.nodes.push({ id: 1, coords: [1, 1, 0] })
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, false)
  assert.ok(codes(report.issues).includes('node-duplicate'))
})

test('单元引用不存在的结点被检出', () => {
  const model = validModel()
  model.elements[0] = { id: 1, type: 'frame3d', nodes: [1, 99], material: 'C30', props: { section: '600x900' } }
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('node-missing'))
})

test('单元类型未登记被检出', () => {
  const model = validModel()
  model.elements[0] = { id: 1, type: 'shell4', nodes: [1, 2], material: 'C30', props: { section: '600x900' } }
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('element-type-unknown'))
})

test('单元结点个数与类型定义不符被检出', () => {
  const model = validModel()
  model.elements[0] = { id: 1, type: 'frame3d', nodes: [1, 2, 3], material: 'C30', props: { section: '600x900' } }
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('element-node-count'))
})

test('单元缺少必需属性被检出', () => {
  const model = validModel()
  model.elements[0] = { id: 1, type: 'frame3d', nodes: [1, 2], material: 'C30' }
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('element-prop-missing'))
  assert.equal(report.issues.length, 1, '只有被改动的那个单元缺 section')
  assert.equal(report.issues[0]!.subject, 1)
})

test('约束掩码位宽超出模型自由度被检出', () => {
  const model = validModel()
  model.restraints = [{ node: 1, fixed: 0b1111 }]
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('restraint-mask-out-of-range'))
})

test('弹簧刚度个数与自由度不符被检出', () => {
  const model = validModel()
  model.restraints = [{ node: 1, fixed: 0, springs: [1, 2] }]
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('restraint-springs-length'))
})

test('荷载自由度越界被检出', () => {
  const model = validModel()
  model.loadCases = [{ name: '恒载', forces: [{ node: 3, dof: 5, value: -1 }] }]
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('load-dof-out-of-range'))
})

test('单元荷载引用不存在的单元被检出', () => {
  const model = validModel()
  model.loadCases = [{ name: '恒载', elementLoads: [{ element: 99, components: [0, 0, 0, 0, 0, 0] }] }]
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('element-missing'))
})

test('单元荷载分量个数与类型定义不符被检出', () => {
  const model = validModel()
  model.loadCases = [{ name: '恒载', elementLoads: [{ element: 1, components: [0, 0] }] }]
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('element-load-components'))
})

test('荷载工况重名被检出', () => {
  const model = validModel()
  model.loadCases = [
    { name: '恒载', forces: [] },
    { name: '恒载', forces: [] },
  ]
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('loadcase-duplicate'))
})

test('荷载组合引用不存在的工况被检出', () => {
  const model = validModel()
  model.combinations = [{ name: '基本组合', factors: { 恒载: 1.2, 幽灵工况: 1.4 } }]
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('loadcase-missing'))
})

test('自由度非正被检出', () => {
  const model = validModel()
  const report = validateAnalysisModel({ ...model, dofs: 0 }, types())
  assert.ok(codes(report.issues).includes('dofs-invalid'))
})

test('单元类型注册表：重复登记抛错，释放后消失', () => {
  const registry = new ElementTypeRegistry()
  const handle = registry.register({
    id: 'frame3d',
    nodeCount: 2,
    loadComponents: 6,
    supportedLoadComponents: [1, 2],
  })

  assert.throws(
    () =>
      registry.register({
        id: 'frame3d',
        nodeCount: 2,
        loadComponents: 6,
        supportedLoadComponents: [1, 2],
      }),
    /已登记/,
  )
  assert.equal(registry.has('frame3d'), true)
  assert.equal(registry.list().length, 1)

  handle.dispose()
  assert.equal(registry.has('frame3d'), false)
})

test('单元类型注册表：可登记多个类型', () => {
  const registry = new ElementTypeRegistry()
  const specs: ElementTypeSpec[] = [
    { id: 'frame3d', nodeCount: 2, loadComponents: 6, supportedLoadComponents: [1, 2] },
    { id: 'truss3d', nodeCount: 2, loadComponents: 3, supportedLoadComponents: [0, 1, 2] },
    { id: 'shell4', nodeCount: 4, loadComponents: 3, supportedLoadComponents: [0, 1, 2] },
  ]
  for (const spec of specs) registry.register(spec)
  assert.equal(registry.list().length, 3)
  assert.equal(registry.get('shell4')?.nodeCount, 4)
})

test('收集模型所需的单元类型（去重且保持顺序）', () => {
  const model = validModel()
  model.elements[0] = { id: 1, type: 'truss3d', nodes: [1, 2], props: { section: '600x900' } }
  assert.deepEqual(collectRequiredTypes(model), ['truss3d', 'frame3d'])
})

test('类型支持性检查：求解器不支持某些类型时显式失败', () => {
  const model = validModel()
  const registry = new ElementTypeRegistry()
  registry.register({
    id: 'truss3d',
    nodeCount: 2,
    loadComponents: 3,
    supportedLoadComponents: [0, 1, 2],
  })

  const report = checkTypeSupport(model, registry)
  assert.equal(report.ok, false)
  assert.deepEqual(report.missing, ['frame3d'])
  assert.deepEqual(report.required, ['frame3d'])
})

test('类型支持性检查：全部支持时通过', () => {
  const report = checkTypeSupport(validModel(), types())
  assert.equal(report.ok, true)
  assert.deepEqual(report.missing, [])
})

// ── 单元均布荷载：分量语义 ──────────────────────────────────────

test('单元均布荷载：qy / qz 通过校验', () => {
  for (const components of [
    [0, -8000, 0, 0, 0, 0],
    [0, 0, -8000, 0, 0, 0],
    [0, -800, -9000, 0, 0, 0],
  ]) {
    const report = validateAnalysisModel(withElementLoad(components), types())
    assert.equal(report.ok, true, `${JSON.stringify(components)}: ${JSON.stringify(report.issues)}`)
  }
})

test('单元均布荷载：非零 qx 被拒绝，并说明支持什么、怎么改', () => {
  const report = validateAnalysisModel(withElementLoad([-5, 0, 0, 0, 0, 0]), types())
  assert.equal(report.ok, false)
  const issue = report.issues.find((i) => i.code === 'element-load-component-unsupported')
  assert.ok(issue, `错误码不对: ${JSON.stringify(codes(report.issues))}`)
  assert.match(issue.message, /下标 0/, '必须指出是哪个分量')
  assert.match(issue.message, /下标 1、2/, '必须说明声明方支持哪些分量')
  assert.match(issue.message, /置 0|forces/, '必须给出可操作的改法')
})

test('单元均布荷载：非零分布力矩（mx/my/mz）被拒绝', () => {
  const report = validateAnalysisModel(withElementLoad([0, 0, 0, 0, 0, 1]), types())
  assert.equal(report.ok, false)
  assert.ok(codes(report.issues).includes('element-load-component-unsupported'))
  const issue = report.issues.find((i) => i.code === 'element-load-component-unsupported')!
  assert.match(issue.message, /下标 5/)
  assert.match(issue.message, /只声明支持下标 1、2/)
})

test('单元均布荷载：支持范围取自单元类型声明，而不是靠类型名硬编码', () => {
  // 同一个 frame3d 类型改成只声明下标 0：校验结果必须随之改变。
  const registry = new ElementTypeRegistry()
  registry.register({
    id: 'frame3d',
    nodeCount: 2,
    loadComponents: 6,
    supportedLoadComponents: [0],
    requiredProps: ['section'],
  })

  const axial = validateAnalysisModel(withElementLoad([-5, 0, 0, 0, 0, 0]), registry)
  assert.equal(axial.ok, true, `声明支持下标 0 时轴向荷载应通过: ${JSON.stringify(axial.issues)}`)

  const transverse = validateAnalysisModel(withElementLoad([0, -5, 0, 0, 0, 0]), registry)
  assert.equal(transverse.ok, false)
  assert.ok(codes(transverse.issues).includes('element-load-component-unsupported'))
})

test('单元均布荷载：未声明支持范围被拒绝，不 fail-open', () => {
  // 类型上字段必填，但插件/JSON 仍可能绕开类型检查少传——必须显式报错，
  // 而不是"未声明=全部支持"（那会把任何非零分量都放过去）。
  const incomplete = foreign<ElementTypeSpec>({
    id: 'frame3d',
    nodeCount: 2,
    loadComponents: 6,
    requiredProps: ['section'],
  })
  const registry = new ElementTypeRegistry()
  registry.register(incomplete)

  const report = validateAnalysisModel(withElementLoad([-5, -5, -5, 1, 1, 1]), registry)
  assert.equal(report.ok, false, '缺能力声明时模型不应通过')
  const issue = report.issues.find((i) => i.code === 'element-load-component-declaration-invalid')
  assert.ok(issue, `错误码不对: ${JSON.stringify(codes(report.issues))}`)
  assert.equal(issue.subject, 'frame3d')
  assert.match(issue.message, /supportedLoadComponents/)
})

test('单元均布荷载：支持范围下标越界被拒绝', () => {
  const registry = new ElementTypeRegistry()
  registry.register({
    id: 'frame3d',
    nodeCount: 2,
    loadComponents: 6,
    // 6 越界：合法下标只能是 0..5
    supportedLoadComponents: [1, 6],
    requiredProps: ['section'],
  })

  const report = validateAnalysisModel(withElementLoad([0, -5, 0, 0, 0, 0]), registry)
  assert.equal(report.ok, false)
  const issue = report.issues.find((i) => i.code === 'element-load-component-declaration-invalid')
  assert.ok(issue, `错误码不对: ${JSON.stringify(codes(report.issues))}`)
  assert.match(issue.message, /6/)
  assert.match(issue.message, /\[0, 6\)/)
})

test('单元均布荷载：非有限分量被拒绝', () => {
  const report = validateAnalysisModel(
    withElementLoad([0, Number.NaN, 0, 0, 0, 0]),
    types(),
  )
  assert.equal(report.ok, false)
  assert.ok(codes(report.issues).includes('element-load-component-invalid'))
})

// ── 端部释放 ────────────────────────────────────────────────────

test('端部释放：i/j 端合法组合通过校验', () => {
  const cases: readonly ElementReleases[] = [
    { i: ['ry', 'rz'] },
    { j: ['ry', 'rz'] },
    { i: ['ry', 'rz'], j: ['ry', 'rz'] },
    // rx（扭转）在 IR 层合法——femrs 表达不了是适配层的事，不在这里拦
    { i: ['rx'] },
    { i: [] },
  ]
  for (const releases of cases) {
    const report = validateAnalysisModel(withReleases(releases), types())
    assert.equal(report.ok, true, `${JSON.stringify(releases)}: ${JSON.stringify(report.issues)}`)
  }
})

test('端部释放：未知转动自由度被拒绝', () => {
  const releases = foreign<ElementReleases>({ i: ['rw'] })
  const report = validateAnalysisModel(withReleases(releases), types())
  assert.equal(report.ok, false)
  assert.ok(codes(report.issues).includes('element-release-invalid'))
})

test('端部释放：同一端重复释放被拒绝', () => {
  const report = validateAnalysisModel(withReleases({ i: ['ry', 'ry'] }), types())
  assert.equal(report.ok, false)
  assert.ok(codes(report.issues).includes('element-release-duplicate'))
})

test('端部释放：模型没有转动自由度时被拒绝', () => {
  const report = validateAnalysisModel(withReleases({ i: ['ry'] }, 3), types())
  assert.equal(report.ok, false)
  const issue = report.issues.find((i) => i.code === 'element-release-dof-unavailable')
  assert.ok(issue, `错误码不对: ${JSON.stringify(codes(report.issues))}`)
  assert.match(issue.message, /dofs/)
})

// ── 分析类型（IR 层） ──────────────────────────────────────────

test('分析类型：缺省（不写 analysisType）按线性静力，校验通过', () => {
  const report = validateAnalysisModel(validModel(), types())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
})

test('分析类型：linear / modal / buckling 通过校验', () => {
  for (const analysisType of ['linear', 'modal', 'buckling'] as const) {
    const report = validateAnalysisModel({ ...validModel(), analysisType }, types())
    assert.equal(report.ok, true, `${analysisType}: ${JSON.stringify(report.issues)}`)
  }
})

test('分析类型：未知类型报 error 并列出可用值', () => {
  const model = foreign<AnalysisModel>({ ...validModel(), analysisType: 'eigen' })
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, false)
  const issue = report.issues.find((i) => i.code === 'analysis-type-unknown')
  assert.ok(issue, `错误码不对: ${JSON.stringify(codes(report.issues))}`)
  assert.match(issue.message, /linear/)
  assert.match(issue.message, /modal/)
})

test('分析类型：尚未实现的类型报 error，不静默降级成静力', () => {
  // p-delta / response-spectrum / time-history / pushover 都在 ANALYSIS_TYPES 里，
  // 但内核与派生都没接；IR 校验必须明确拒绝，而不是按 linear 算出一个"看起来正常"的结果。
  for (const analysisType of ['p-delta', 'response-spectrum', 'time-history', 'pushover'] as const) {
    const report = validateAnalysisModel({ ...validModel(), analysisType }, types())
    assert.equal(report.ok, false, `${analysisType} 不应通过`)
    const issue = report.issues.find((i) => i.code === 'analysis-type-unimplemented')
    assert.ok(issue, `${analysisType}: ${JSON.stringify(codes(report.issues))}`)
    assert.match(issue.message, /未实现/)
    assert.match(issue.message, /modal/)
  }
})

test('分析选项：非对象 / numModes 非正整数报 error', () => {
  const badOptions = foreign<AnalysisModel>({ ...validModel(), analysisOptions: 'numModes=3' })
  const badReport = validateAnalysisModel(badOptions, types())
  assert.equal(badReport.ok, false)
  assert.ok(codes(badReport.issues).includes('analysis-options-invalid'))

  for (const numModes of [0, -2, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    const model = foreign<AnalysisModel>({
      ...validModel(),
      analysisType: 'modal',
      analysisOptions: { numModes },
    })
    const report = validateAnalysisModel(model, types())
    assert.equal(report.ok, false, `numModes=${String(numModes)} 不应通过`)
    assert.ok(
      codes(report.issues).includes('analysis-options-num-modes-invalid'),
      `numModes=${String(numModes)}: ${JSON.stringify(codes(report.issues))}`,
    )
  }
})

test('分析选项：模态 / 屈曲的 numModes 合法时通过', () => {
  for (const analysisType of ['modal', 'buckling'] as const) {
    const report = validateAnalysisModel(
      { ...validModel(), analysisType, analysisOptions: { numModes: 3 } },
      types(),
    )
    assert.equal(report.ok, true, `${analysisType}: ${JSON.stringify(report.issues)}`)
  }
})

test('分析选项：linear 给了 numModes 只报 warning，不阻断', () => {
  const report = validateAnalysisModel(
    { ...validModel(), analysisType: 'linear', analysisOptions: { numModes: 3 } },
    types(),
  )
  assert.equal(report.ok, true, 'warning 不应让 ok 变成 false')
  const issue = report.issues.find((i) => i.code === 'analysis-options-num-modes-ignored')
  assert.ok(issue, `错误码不对: ${JSON.stringify(codes(report.issues))}`)
  assert.equal(issue.severity, 'warning')
  assert.match(issue.message, /linear/)
  assert.match(issue.message, /modal/)
})

test('分析选项：error 与 warning 并存时 ok 仍为 false（error 优先）', () => {
  const model = foreign<AnalysisModel>({
    ...validModel(),
    analysisType: 'linear',
    analysisOptions: { numModes: 3 },
    dofs: 0,
  })
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, false)
  assert.ok(codes(report.issues).includes('dofs-invalid'))
  assert.ok(report.issues.some((i) => i.severity === 'warning'))
})
