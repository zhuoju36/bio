import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ElementTypeRegistry, checkTypeSupport, collectRequiredTypes } from './element-types.ts'
import {
  FRAME3D_COROTATIONAL_ELEMENT_TYPE,
  FRAME3D_PLASTIC_ELEMENT_TYPE,
  SHELL4_COROTATIONAL_ELEMENT_TYPE,
  SHELL4_ELEMENT_TYPE,
  TRUSS_COROTATIONAL_ELEMENT_TYPE,
} from './element-types.ts'
import type { ElementTypeSpec } from './element-types.ts'
import { validateAnalysisModel } from './validate.ts'
import type {
  AnalysisElement,
  AnalysisModel,
  AnalysisNode,
  AnalysisOptions,
  ElementReleases,
  LoadCase,
  LoadCombination,
  Restraint,
} from './model.ts'
import type { AnalysisType } from './document.ts'

/**
 * 测试专用的**可变**分析模型视图。
 *
 * 校验器测试要故意构造"坏模型"：加一个越界节点、改支座弹簧、塞一条悬空组合。
 * IR 契约的字段全是 `readonly`（文档层不可变），但这些测试需要逐项改坏输入——
 * 这里只放宽**测试夹具**的可变性，不改变 `validateAnalysisModel` 的只读契约，
 * 也不在其它测试里复用这个类型。
 */
type MutableAnalysisModel = {
  -readonly [K in keyof AnalysisModel]: AnalysisModel[K] extends readonly (infer U)[]
    ? U[]
    : AnalysisModel[K]
}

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

/**
 * 取一份**可变深拷贝**。校验器测试要逐项把模型改坏（越界结点、坏弹簧、悬空组合），
 * 而 IR 契约的字段都是 `readonly`。
 *
 * 断言说明：`structuredClone` 得到的是同形状的普通数据，`readonly` 只是编译期
 * 修饰符、不改变结构；这里把它断言成去掉只读的视图，**只改测试夹具**，
 * 不改变 `validateAnalysisModel` 的只读契约。
 */
function mutable(model: AnalysisModel): MutableAnalysisModel {
  return structuredClone(model) as MutableAnalysisModel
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
  const model = mutable(validModel())
  model.nodes.push({ id: 1, coords: [1, 1, 0] })
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, false)
  assert.ok(codes(report.issues).includes('node-duplicate'))
})

test('单元引用不存在的结点被检出', () => {
  const model = mutable(validModel())
  model.elements[0] = { id: 1, type: 'frame3d', nodes: [1, 99], material: 'C30', props: { section: '600x900' } }
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('node-missing'))
})

test('单元类型未登记被检出', () => {
  const model = mutable(validModel())
  model.elements[0] = { id: 1, type: 'shell4', nodes: [1, 2], material: 'C30', props: { section: '600x900' } }
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('element-type-unknown'))
})

test('单元结点个数与类型定义不符被检出', () => {
  const model = mutable(validModel())
  model.elements[0] = { id: 1, type: 'frame3d', nodes: [1, 2, 3], material: 'C30', props: { section: '600x900' } }
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('element-node-count'))
})

test('单元缺少必需属性被检出', () => {
  const model = mutable(validModel())
  model.elements[0] = { id: 1, type: 'frame3d', nodes: [1, 2], material: 'C30' }
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('element-prop-missing'))
  assert.equal(report.issues.length, 1, '只有被改动的那个单元缺 section')
  assert.equal(report.issues[0]!.subject, 1)
})

test('约束掩码位宽超出模型自由度被检出', () => {
  const model = mutable(validModel())
  model.restraints = [{ node: 1, fixed: 0b1111 }]
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('restraint-mask-out-of-range'))
})

test('弹簧刚度个数与自由度不符被检出', () => {
  const model = mutable(validModel())
  model.restraints = [{ node: 1, fixed: 0, springs: [1, 2] }]
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('restraint-springs-length'))
})

/* ────────────── 约束：弹簧 / 沉降的取值与"约束 + 弹簧"冲突 ────────────── */

test('弹簧刚度含非有限值报 restraint-springs-invalid', () => {
  for (const springs of [
    [100, Number.NaN, 0],
    [100, Number.POSITIVE_INFINITY, 0],
    [100, 'stiff' as unknown as number, 0],
  ]) {
    const model = mutable(validModel())
    model.restraints = [{ node: 1, fixed: 0, springs }]
    const report = validateAnalysisModel(model, types())
    assert.equal(report.ok, false, `springs=${JSON.stringify(springs)} 不应通过`)
    assert.ok(
      codes(report.issues).includes('restraint-springs-invalid'),
      `springs=${JSON.stringify(springs)}: ${JSON.stringify(codes(report.issues))}`,
    )
  }
})

test('弹簧刚度为负报 restraint-springs-invalid（自激失稳，不是 warning）', () => {
  const model = mutable(validModel())
  model.restraints = [{ node: 1, fixed: 0, springs: [100, -5, 0] }]
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, false)
  const issue = report.issues.find((item) => item.code === 'restraint-springs-invalid')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  assert.match(issue.message, /负刚度/)
  assert.match(issue.message, /自激失稳/)
})

test('弹簧刚度不是数组时报问题而不是抛 TypeError', () => {
  const model = foreign<AnalysisModel>({
    ...validModel(),
    restraints: [{ node: 1, fixed: 0, springs: 100 }],
  })
  assert.doesNotThrow(() => validateAnalysisModel(model, types()))
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('restraint-springs-invalid'))
})

test('沉降长度与自由度不符报 restraint-settlement-length', () => {
  const model = mutable(validModel())
  // dofs=3，只给两个分量：分量对不齐，内核会把沉降施加到错误的自由度上。
  model.restraints = [{ node: 1, fixed: 0, settlement: [0, 0] }]
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, false)
  const issue = report.issues.find((item) => item.code === 'restraint-settlement-length')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  assert.match(issue.message, /3/)
})

test('沉降含非有限值报 restraint-settlement-invalid，不是等适配层报错', () => {
  for (const settlement of [
    [0, Number.NaN, 0],
    [0, Number.POSITIVE_INFINITY, 0],
  ]) {
    const model = mutable(validModel())
    model.restraints = [{ node: 1, fixed: 0, settlement }]
    const report = validateAnalysisModel(model, types())
    assert.equal(report.ok, false, `settlement=${JSON.stringify(settlement)} 不应通过`)
    const issue = report.issues.find((item) => item.code === 'restraint-settlement-invalid')
    assert.ok(issue, JSON.stringify(codes(report.issues)))
    assert.match(issue.message, /NaN|Infinity/)
  }
})

test('同一自由度既在固定掩码里又有非零弹簧报 restraint-springs-conflict', () => {
  const model = mutable(validModel())
  // 第 0 个自由度被固定（0b001），同时给了 100 N/m 弹簧——物理矛盾。
  model.restraints = [{ node: 1, fixed: 0b001, springs: [100, 0, 0] }]
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, false)
  const issue = report.issues.find((item) => item.code === 'restraint-springs-conflict')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  assert.match(issue.message, /INVALID_MODEL/)
  assert.match(issue.message, /自由度 0/)
})

test('同一自由度既有非零沉降又有非零弹簧也报 restraint-springs-conflict', () => {
  const model = mutable(validModel())
  model.restraints = [{ node: 1, fixed: 0, settlement: [0, 0, -0.01], springs: [0, 0, 5000] }]
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, false)
  const issue = report.issues.find((item) => item.code === 'restraint-springs-conflict')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  assert.match(issue.message, /沉降/)
})

test('约束落在固定自由度、弹簧落在其它自由度是允许的（半刚性支座）', () => {
  const model = mutable(validModel())
  model.restraints = [{ node: 1, fixed: 0b001, springs: [0, 250, 0] }]
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
  assert.ok(!codes(report.issues).includes('restraint-springs-conflict'))
})

test('荷载自由度越界被检出', () => {
  const model = mutable(validModel())
  model.loadCases = [{ name: '恒载', forces: [{ node: 3, dof: 5, value: -1 }] }]
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('load-dof-out-of-range'))
})

test('单元荷载引用不存在的单元被检出', () => {
  const model = mutable(validModel())
  model.loadCases = [{ name: '恒载', elementLoads: [{ element: 99, components: [0, 0, 0, 0, 0, 0] }] }]
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('element-missing'))
})

test('单元荷载分量个数与类型定义不符被检出', () => {
  const model = mutable(validModel())
  model.loadCases = [{ name: '恒载', elementLoads: [{ element: 1, components: [0, 0] }] }]
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('element-load-components'))
})

test('荷载工况重名被检出', () => {
  const model = mutable(validModel())
  model.loadCases = [
    { name: '恒载', forces: [] },
    { name: '恒载', forces: [] },
  ]
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('loadcase-duplicate'))
})

test('荷载组合引用不存在的工况被检出', () => {
  const model = mutable(validModel())
  model.combinations = [{ name: '基本组合', factors: { 恒载: 1.2, 幽灵工况: 1.4 } }]
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('loadcase-missing'))
})

/* ────────────────── 荷载组合：系数 / 重名 / 空组合 ────────────────── */

test('组合系数为 NaN / ±Infinity 报 combination-factor-invalid', () => {
  for (const factor of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const model = mutable(validModel())
    model.combinations = [{ name: '基本组合', factors: { 恒载: factor, 活载: 1.4 } }]
    const report = validateAnalysisModel(model, types())
    assert.equal(report.ok, false, `factor=${String(factor)} 不应通过`)
    const issue = report.issues.find((item) => item.code === 'combination-factor-invalid')
    assert.ok(issue, JSON.stringify(codes(report.issues)))
    assert.match(issue.message, /不是有限数值/)
  }
})

test('组合系数为 0 报 combination-factor-invalid（等于静默少算一项）', () => {
  const model = mutable(validModel())
  model.combinations = [{ name: '基本组合', factors: { 恒载: 1.2, 活载: 0 } }]
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, false)
  const issue = report.issues.find((item) => item.code === 'combination-factor-invalid')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  assert.match(issue.message, /系数是 0/)
  assert.match(issue.message, /少算一项/)
})

test('组合名重复报 combination-duplicate（结果键会静默覆盖）', () => {
  const model = mutable(validModel())
  model.combinations = [
    { name: '基本组合', factors: { 恒载: 1.2, 活载: 1.4 } },
    { name: '基本组合', factors: { 恒载: 1.0, 活载: 0.7 } },
  ]
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, false)
  const issue = report.issues.find((item) => item.code === 'combination-duplicate')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  assert.match(issue.message, /静默覆盖/)
})

test('空组合（factors 为空对象）报 combination-factor-empty', () => {
  const model = mutable(validModel())
  model.combinations = [{ name: '空组合', factors: {} }]
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, false)
  const issue = report.issues.find((item) => item.code === 'combination-factor-empty')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  assert.match(issue.message, /空组合/)
})

test('组合的 factors 不是对象时报问题而不是抛 TypeError', () => {
  const model = foreign<AnalysisModel>({
    ...validModel(),
    combinations: [{ name: '坏组合', factors: null }],
  })
  assert.doesNotThrow(() => validateAnalysisModel(model, types()))
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('combination-factors-invalid'))
})

test('自由度非正被检出', () => {
  const model = mutable(validModel())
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
  const model = mutable(validModel())
  model.elements[0] = { id: 1, type: 'truss3d', nodes: [1, 2], props: { section: '600x900' } }
  assert.deepEqual(collectRequiredTypes(model), ['truss3d', 'frame3d'])
})

test('类型支持性检查：求解器不支持某些类型时显式失败', () => {
  const model = mutable(validModel())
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

// ── 单元梯形荷载：ramp（j 端集度） ──────────────────────────────

/** 在「恒载」上加一条带 `ramp` 的单元分布荷载；`ramp` 故意用 unknown 以模拟坏 JSON。 */
function withRampLoad(components: readonly number[], ramp: unknown): AnalysisModel {
  const base = validModel()
  return {
    ...base,
    loadCases: [
      {
        name: '恒载',
        // 断言在这里是安全的：本文件测的就是运行时坏数据，`ramp` 可能不是数组。
        elementLoads: [{ element: 1, components, ramp: ramp as readonly number[] }],
      },
      base.loadCases![1]!,
    ],
  }
}

test('单元梯形荷载：两端集度合法时通过校验', () => {
  for (const ramp of [
    [0, -4000, 0, 0, 0, 0], // 梯形：j 端一半
    [0, 0, -8000, 0, 0, 0], // 三角形：i 端为 0、j 端有集度
    [0, -8000, 0, 0, 0, 0], // 与 components 相同 = 均布（等价缺省）
  ]) {
    const report = validateAnalysisModel(
      withRampLoad([0, -8000, 0, 0, 0, 0], ramp),
      types(),
    )
    assert.equal(report.ok, true, `${JSON.stringify(ramp)}: ${JSON.stringify(report.issues)}`)
  }
})

test('单元梯形荷载：ramp 长度与 components 不一致被拒绝', () => {
  const report = validateAnalysisModel(withRampLoad([0, -8000, 0, 0, 0, 0], [0, -4000]), types())
  assert.equal(report.ok, false)
  const issue = report.issues.find((i) => i.code === 'element-load-ramp-length')
  assert.ok(issue, `错误码不对: ${JSON.stringify(codes(report.issues))}`)
  assert.match(issue.message, /长度 2/)
  assert.match(issue.message, /长度 6/)
  assert.match(issue.message, /一一对应/)
})

test('单元梯形荷载：ramp 不是数组时报问题而不是抛 TypeError', () => {
  const report = validateAnalysisModel(withRampLoad([0, -8000, 0, 0, 0, 0], null), types())
  assert.equal(report.ok, false)
  const issue = report.issues.find((i) => i.code === 'element-load-ramp-invalid')
  assert.ok(issue, `错误码不对: ${JSON.stringify(codes(report.issues))}`)
  assert.match(issue.message, /j 端/)
  assert.match(issue.message, /均布/)
})

test('单元梯形荷载：ramp 含非有限值被拒绝', () => {
  const report = validateAnalysisModel(
    withRampLoad([0, -8000, 0, 0, 0, 0], [0, Number.POSITIVE_INFINITY, 0, 0, 0, 0]),
    types(),
  )
  assert.equal(report.ok, false)
  const issue = report.issues.find((i) => i.code === 'element-load-ramp-component-invalid')
  assert.ok(issue, `错误码不对: ${JSON.stringify(codes(report.issues))}`)
  assert.match(issue.message, /第 1 个分量/)
  assert.match(issue.message, /NaN/)
})

test('单元梯形荷载：只支持唯一有梯形入口的 frame3d', () => {
  const registry = new ElementTypeRegistry()
  registry.register({
    id: 'frame3d',
    nodeCount: 2,
    loadComponents: 6,
    supportedLoadComponents: [1, 2],
    requiredProps: ['section'],
  })
  registry.register({
    id: 'truss3d',
    nodeCount: 2,
    loadComponents: 6,
    supportedLoadComponents: [1, 2],
    requiredProps: ['section'],
  })
  const base = withRampLoad([0, -8000, 0, 0, 0, 0], [0, -4000, 0, 0, 0, 0])
  const model: AnalysisModel = {
    ...base,
    elements: base.elements.map((element) =>
      element.id === 1 ? { ...element, type: 'truss3d' } : element,
    ),
  }
  const report = validateAnalysisModel(model, registry)
  assert.equal(report.ok, false)
  const issue = report.issues.find((i) => i.code === 'element-load-ramp-unsupported')
  assert.ok(issue, `错误码不对: ${JSON.stringify(codes(report.issues))}`)
  assert.match(issue.message, /truss3d/)
  assert.match(issue.message, /frame3d/)
  assert.match(issue.message, /linear/) // 可操作：改回线性 frame3d
})

test('单元梯形荷载：只把 j 端写成非零也不放过未声明分量', () => {
  // components[0]（qx）为 0、ramp[0] 非零：这是「三角形」的轴向分量，
  // 同样不在 frame3d 的 supportedLoadComponents（1、2）里，必须拒绝。
  const report = validateAnalysisModel(
    withRampLoad([0, 0, -8000, 0, 0, 0], [-5, 0, -8000, 0, 0, 0]),
    types(),
  )
  assert.equal(report.ok, false)
  const issue = report.issues.find((i) => i.code === 'element-load-component-unsupported')
  assert.ok(issue, `错误码不对: ${JSON.stringify(codes(report.issues))}`)
  assert.match(issue.message, /下标 0/)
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
  // pushover 在 ANALYSIS_TYPES 里，但内核与派生都没接；
  // IR 校验必须明确拒绝，而不是按 linear 算出一个"看起来正常"的结果。
  // （time-history / p-delta / response-spectrum 自本期接通，见下面的专项用例。）
  const report = validateAnalysisModel({ ...validModel(), analysisType: 'pushover' }, types())
  assert.equal(report.ok, false, 'pushover 不应通过')
  const issue = report.issues.find((i) => i.code === 'analysis-type-unimplemented')
  assert.ok(issue, `错误码不对: ${JSON.stringify(codes(report.issues))}`)
  assert.match(issue.message, /未实现/)
  assert.match(issue.message, /modal/)
})

test('分析类型：response-spectrum 已实现，但缺频谱参数报 error', () => {
  // 接通 ≠ 什么都能算：没有谱（用户/规范插件的数据）就没有可算的量。
  // 不能按"SRSS + 缺省谱"编一条，也不能降级成 modal 结果。
  const report = validateAnalysisModel(
    { ...validModel(), analysisType: 'response-spectrum' },
    types(),
  )
  assert.equal(report.ok, false)
  const issue = report.issues.find((i) => i.code === 'analysis-options-response-spectrum-missing')
  assert.ok(issue, `错误码不对: ${JSON.stringify(codes(report.issues))}`)
  assert.match(issue.message, /SRSS/)
  assert.match(issue.message, /不内置任何规范谱/)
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

/* ───────────────────── 反应谱（response-spectrum） ───────────────────── */

/** 一条合法的加速度谱（linear，两点）。 */
function validSpectrum(): Record<string, unknown> {
  return {
    points: [
      { period: 0.1, value: 2 },
      { period: 2, value: 0.5 },
    ],
    interpolation: 'linear',
    kind: 'acceleration',
  }
}

/** 一个合法的反应谱模型（X 向一条谱，SRSS）。 */
function responseSpectrumModel(
  overrides: Record<string, unknown> = {},
): AnalysisModel {
  return {
    ...validModel(),
    analysisType: 'response-spectrum',
    analysisOptions: {
      numModes: 6,
      responseSpectrum: {
        method: 'SRSS',
        directions: [{ dir: 0, spectrum: validSpectrum() }],
        ...overrides,
      },
    },
  } as unknown as AnalysisModel
}

test('反应谱校验：合法输入通过，且不误报 warning', () => {
  const report = validateAnalysisModel(responseSpectrumModel(), types())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
  assert.deepEqual(codes(report.issues), [])
})

test('反应谱校验：组合方法 / 谱数据 / 方向 / 阶数 / 目标比的坏值都报 error 且不抛异常', () => {
  const cases: readonly { readonly label: string; readonly value: AnalysisModel; readonly code: string }[] = [
    {
      label: 'method 未知',
      value: responseSpectrumModel({ method: 'ABSS' }),
      code: 'analysis-options-response-spectrum-method-invalid',
    },
    {
      label: 'directions 不是数组',
      value: responseSpectrumModel({ directions: 'X' }),
      code: 'analysis-options-response-spectrum-directions-invalid',
    },
    {
      label: 'directions 为空',
      value: responseSpectrumModel({ directions: [] }),
      code: 'analysis-options-response-spectrum-directions-empty',
    },
    {
      label: 'dir 越界',
      value: responseSpectrumModel({ directions: [{ dir: 3, spectrum: validSpectrum() }] }),
      code: 'analysis-options-response-spectrum-dir-invalid',
    },
    {
      label: 'dir 重复',
      value: responseSpectrumModel({
        directions: [
          { dir: 0, spectrum: validSpectrum() },
          { dir: 0, spectrum: validSpectrum() },
        ],
      }),
      code: 'analysis-options-response-spectrum-dir-duplicate',
    },
    {
      label: '谱点不是数组',
      value: responseSpectrumModel({
        directions: [{ dir: 0, spectrum: { points: 3, kind: 'acceleration' } }],
      }),
      code: 'analysis-options-response-spectrum-points-invalid',
    },
    {
      label: '谱点为空',
      value: responseSpectrumModel({
        directions: [{ dir: 0, spectrum: { points: [], kind: 'acceleration' } }],
      }),
      code: 'analysis-options-response-spectrum-points-empty',
    },
    {
      label: '周期乱序',
      value: responseSpectrumModel({
        directions: [
          {
            dir: 0,
            spectrum: {
              points: [
                { period: 2, value: 1 },
                { period: 0.5, value: 2 },
              ],
              interpolation: 'linear',
              kind: 'acceleration',
            },
          },
        ],
      }),
      code: 'analysis-options-response-spectrum-period-order',
    },
    {
      label: '周期为负数',
      value: responseSpectrumModel({
        directions: [
          { dir: 0, spectrum: { points: [{ period: -1, value: 1 }], kind: 'acceleration' } },
        ],
      }),
      code: 'analysis-options-response-spectrum-period-invalid',
    },
    {
      label: 'log-log 下 0 周期',
      value: responseSpectrumModel({
        directions: [
          {
            dir: 0,
            spectrum: {
              points: [
                { period: 0, value: 1 },
                { period: 1, value: 2 },
              ],
              interpolation: 'log-log',
              kind: 'acceleration',
            },
          },
        ],
      }),
      code: 'analysis-options-response-spectrum-log-log-period',
    },
    {
      label: 'log-log 下 0 谱值',
      value: responseSpectrumModel({
        directions: [
          {
            dir: 0,
            spectrum: {
              points: [
                { period: 0.5, value: 0 },
                { period: 1, value: 2 },
              ],
              interpolation: 'log-log',
              kind: 'acceleration',
            },
          },
        ],
      }),
      code: 'analysis-options-response-spectrum-log-log-value',
    },
    {
      label: '谱值为负',
      value: responseSpectrumModel({
        directions: [
          { dir: 0, spectrum: { points: [{ period: 0.5, value: -1 }], kind: 'acceleration' } },
        ],
      }),
      code: 'analysis-options-response-spectrum-value-invalid',
    },
    {
      label: 'kind 未知',
      value: responseSpectrumModel({
        directions: [{ dir: 0, spectrum: { points: [{ period: 1, value: 1 }], kind: 'velocity' } }],
      }),
      code: 'analysis-options-response-spectrum-kind-invalid',
    },
    {
      label: 'factor 非有限',
      value: responseSpectrumModel({
        directions: [{ dir: 0, spectrum: validSpectrum(), factor: Number.NaN }],
      }),
      code: 'analysis-options-response-spectrum-factor-invalid',
    },
    {
      label: 'maxModes 非正整数',
      value: responseSpectrumModel({ maxModes: 1.5 }),
      code: 'analysis-options-response-spectrum-max-modes-invalid',
    },
    {
      label: 'targetMassRatio 越界',
      value: responseSpectrumModel({ targetMassRatio: 0 }),
      code: 'analysis-options-response-spectrum-target-invalid',
    },
    {
      label: 'dampingRatio 越界',
      value: responseSpectrumModel({ method: 'CQC', dampingRatio: 1.5 }),
      code: 'analysis-options-response-spectrum-damping-invalid',
    },
    {
      label: 'responseSpectrum 不是对象',
      value: {
        ...validModel(),
        analysisType: 'response-spectrum',
        analysisOptions: { responseSpectrum: 'SRSS' },
      } as unknown as AnalysisModel,
      code: 'analysis-options-response-spectrum-invalid',
    },
  ]
  for (const { label, value, code } of cases) {
    // 关键：畸形输入必须"报问题并继续"，不能抛 TypeError。
    const report = validateAnalysisModel(value, types())
    assert.equal(report.ok, false, `${label} 不应通过`)
    assert.ok(codes(report.issues).includes(code), `${label}: ${JSON.stringify(codes(report.issues))}`)
  }
})

test('反应谱校验：缺省 interpolation=linear，允许 T=0 锚点（log-log 才要求正周期）', () => {
  const model = responseSpectrumModel({
    directions: [
      {
        dir: 0,
        spectrum: {
          points: [
            { period: 0, value: 2 },
            { period: 2, value: 0.5 },
          ],
          kind: 'acceleration',
        },
      },
    ],
  })
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
  assert.deepEqual(codes(report.issues), [])
})

test('反应谱校验：与分析类型不匹配的配置只报 warning，不阻断', () => {
  // 谱参数给了但不是反应谱分析：不生效，用户需要看到。
  const linear = validateAnalysisModel(
    {
      ...validModel(),
      analysisType: 'linear',
      analysisOptions: { responseSpectrum: { method: 'SRSS', directions: [{ dir: 0, spectrum: validSpectrum() }] } },
    } as unknown as AnalysisModel,
    types(),
  )
  assert.equal(linear.ok, true)
  assert.equal(
    linear.issues.find((i) => i.code === 'analysis-options-response-spectrum-ignored')?.severity,
    'warning',
  )

  // SRSS 给阻尼比：只在 CQC 用得到，warning。
  const damping = validateAnalysisModel(responseSpectrumModel({ dampingRatio: 0.05 }), types())
  assert.equal(damping.ok, true)
  assert.equal(
    damping.issues.find((i) => i.code === 'analysis-options-response-spectrum-damping-unused')
      ?.severity,
    'warning',
  )

  // numModes 与 maxModes 同时给且不一致：以 maxModes 为准，warning。
  const conflict = validateAnalysisModel(responseSpectrumModel({ maxModes: 5 }), types())
  assert.equal(conflict.ok, true, JSON.stringify(conflict.issues))
  assert.equal(
    conflict.issues.find((i) => i.code === 'analysis-options-response-spectrum-mode-count-conflict')
      ?.severity,
    'warning',
  )

  // factor=0：该方向等于不参与，warning（不是 error）。
  const zeroFactor = validateAnalysisModel(
    responseSpectrumModel({
      directions: [{ dir: 0, spectrum: validSpectrum(), factor: 0 }],
    }),
    types(),
  )
  assert.equal(zeroFactor.ok, true)
  assert.equal(
    zeroFactor.issues.find((i) => i.code === 'analysis-options-response-spectrum-factor-zero')
      ?.severity,
    'warning',
  )
})

/* ────────────────────── 时程分析（time-history） ────────────────────── */

/** 时程分析的合法积分参数。 */
function timeHistoryOptions(): { timeHistory: { dt: number; steps: number } } {
  return { timeHistory: { dt: 0.01, steps: 100 } }
}

/** 一个合法的时程模型：dofs=3 的门式刚架 + 一个带时间序列荷载的工况。 */
function timeHistoryModel(
  overrides: Partial<AnalysisModel> = {},
): AnalysisModel {
  return {
    ...validModel(),
    analysisType: 'time-history',
    analysisOptions: timeHistoryOptions(),
    // 基准模型带引用「恒载 / 活载」的组合；时程用例换成单工况后必须把它们清掉，
    // 否则报的是组合引用坏工况，而不是时程本身的问题。
    combinations: [],
    loadCases: [
      {
        name: '时程',
        timeSeries: [{ node: 3, dof: 1, kind: 'const', a: -1000 }],
      },
    ],
    ...overrides,
  }
}

test('分析类型：time-history 带合法积分参数与时间序列荷载通过校验', () => {
  const report = validateAnalysisModel(timeHistoryModel(), types())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
})

test('时程参数：time-history 缺 timeHistory 报 error，消息说明缺什么', () => {
  const model = foreign<AnalysisModel>({
    ...validModel(),
    analysisType: 'time-history',
  })
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, false)
  const issue = report.issues.find((i) => i.code === 'analysis-options-time-history-missing')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  assert.equal(issue.severity, undefined, '缺参数必须是 error，不是 warning')
  assert.match(issue.message, /timeHistory/)
  assert.match(issue.message, /dt/)
  assert.match(issue.message, /steps/)
})

test('时程参数：dt 与 steps 非法各报 error', () => {
  for (const dt of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const model = foreign<AnalysisModel>({
      ...timeHistoryModel(),
      analysisOptions: { timeHistory: { dt, steps: 100 } },
    })
    const report = validateAnalysisModel(model, types())
    assert.equal(report.ok, false, `dt=${String(dt)} 不应通过`)
    assert.ok(
      codes(report.issues).includes('analysis-options-time-history-dt-invalid'),
      `dt=${String(dt)}: ${JSON.stringify(codes(report.issues))}`,
    )
  }
  for (const steps of [0, -3, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    const model = foreign<AnalysisModel>({
      ...timeHistoryModel(),
      analysisOptions: { timeHistory: { dt: 0.01, steps } },
    })
    const report = validateAnalysisModel(model, types())
    assert.equal(report.ok, false, `steps=${String(steps)} 不应通过`)
    assert.ok(
      codes(report.issues).includes('analysis-options-time-history-steps-invalid'),
      `steps=${String(steps)}: ${JSON.stringify(codes(report.issues))}`,
    )
  }
})

test('时程参数：Rayleigh 系数为负 / NaN 报 error', () => {
  for (const rayleighMass of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const model = foreign<AnalysisModel>({
      ...timeHistoryModel(),
      analysisOptions: { timeHistory: { dt: 0.01, steps: 100, rayleighMass } },
    })
    const report = validateAnalysisModel(model, types())
    assert.equal(report.ok, false, `rayleighMass=${String(rayleighMass)} 不应通过`)
    assert.ok(codes(report.issues).includes('analysis-options-time-history-rayleigh-invalid'))
  }
})

test('时程参数：非时程类型给 timeHistory 只报 warning，不阻断', () => {
  const report = validateAnalysisModel(
    {
      ...validModel(),
      analysisType: 'linear',
      analysisOptions: { timeHistory: { dt: 0.01, steps: 100 } },
    },
    types(),
  )
  assert.equal(report.ok, true, 'warning 不应让 ok 变成 false')
  const issue = report.issues.find((i) => i.code === 'analysis-options-time-history-ignored')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  assert.equal(issue.severity, 'warning')
  assert.match(issue.message, /time-history/)
})

/* ──────────────── 时程内存预算：3 × (steps + 1) × ndof × 8 B ──────────────── */

test('时程内存预算：超过 128 MB 报 warning（不阻断），文案给出估算与建议', () => {
  // dofs=3、4 结点 → ndof=12；500000 步 ≈ 3 × 500001 × 12 × 8 B ≈ 137 MB。
  const model = timeHistoryModel({
    analysisOptions: { timeHistory: { dt: 0.01, steps: 500_000 } },
  })
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, true, 'warning 不应让 ok 变成 false')
  const issue = report.issues.find((item) => item.code === 'time-history-memory-warning')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  assert.equal(issue.severity, 'warning')
  assert.match(issue.message, /137\.3 MB/, '必须给出实际估算值')
  assert.match(issue.message, /steps/, '必须给出可操作建议')
})

test('时程内存预算：超过 512 MB 报 error 并说明估算值', () => {
  // 2000000 步 ≈ 3 × 2000001 × 12 × 8 B ≈ 549 MB。
  const model = timeHistoryModel({
    analysisOptions: { timeHistory: { dt: 0.01, steps: 2_000_000 } },
  })
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, false)
  const issue = report.issues.find((item) => item.code === 'time-history-memory-exceeded')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  assert.equal(issue.severity, undefined, '超过 512 MB 必须是 error')
  assert.match(issue.message, /549\.3 MB/, '必须给出实际估算值')
  assert.match(issue.message, /512\.0 MB/, '必须说明超了哪个阈值')
})

test('时程内存预算：小模型不提示（128 MB 以下不产生噪声）', () => {
  // 默认 100 步 ≈ 29 KB。
  const report = validateAnalysisModel(timeHistoryModel(), types())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
  assert.ok(
    !codes(report.issues).some((code) => code.startsWith('time-history-memory')),
    JSON.stringify(codes(report.issues)),
  )
})

test('时间序列荷载：非时程类型给了 timeSeries 只报 warning（不施加，但不阻断）', () => {
  const report = validateAnalysisModel(
    {
      ...validModel(),
      analysisType: 'linear',
      combinations: [],
      loadCases: [
        { name: '恒载', forces: [{ node: 3, dof: 1, value: -1000 }] },
        { name: '时程', timeSeries: [{ node: 3, dof: 1, kind: 'const', a: -1000 }] },
      ],
    },
    types(),
  )
  assert.equal(report.ok, true)
  const issue = report.issues.find((i) => i.code === 'loadcase-timeseries-ignored')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  assert.equal(issue.severity, 'warning')
  assert.match(issue.message, /time-series|time-history/)
})

test('时间序列荷载：时程分析下 forces 与 timeSeries 并存 → warning，明说 forces 被忽略', () => {
  const model = timeHistoryModel({
    loadCases: [
      {
        name: '时程',
        forces: [{ node: 3, dof: 1, value: -500 }],
        timeSeries: [{ node: 3, dof: 1, kind: 'const', a: -1000 }],
      },
    ],
  })
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, true, 'warning 不阻断求解')
  const issue = report.issues.find((i) => i.code === 'loadcase-forces-in-time-history')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  assert.equal(issue.severity, 'warning')
  assert.match(issue.message, /忽略/)
  assert.match(issue.message, /forces/)
})

test('时间序列荷载：时程分析下 elementLoads 被明确提示忽略（warning）', () => {
  const model = timeHistoryModel({
    loadCases: [
      {
        name: '时程',
        elementLoads: [{ element: 1, components: [0, -1000, 0, 0, 0, 0] }],
        timeSeries: [{ node: 3, dof: 1, kind: 'const', a: -1000 }],
      },
    ],
  })
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, true)
  const issue = report.issues.find((i) => i.code === 'loadcase-element-loads-in-time-history')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  assert.equal(issue.severity, 'warning')
  assert.match(issue.message, /忽略/)
})

test('时间序列荷载：时程分析下 gravity ≠ 0 是 error（内核瞬态没有重力入口）', () => {
  const model = timeHistoryModel({
    loadCases: [
      {
        name: '时程',
        gravity: 1,
        timeSeries: [{ node: 3, dof: 1, kind: 'const', a: -1000 }],
      },
    ],
  })
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, false)
  const issue = report.issues.find((i) => i.code === 'loadcase-gravity-in-time-history')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  assert.equal(issue.severity, undefined, '自重丢失必须是 error')
  assert.match(issue.message, /自重/)
})

test('时间序列荷载：结点缺失 / 自由度越界 / kind 非法 / a 非有限 / trig 周期非正 → error', () => {
  const cases: { load: unknown; code: string }[] = [
    { load: { node: 99, dof: 1, kind: 'const', a: 1 }, code: 'node-missing' },
    { load: { node: 3, dof: 9, kind: 'const', a: 1 }, code: 'load-dof-out-of-range' },
    { load: { node: 3, dof: 1, kind: 'ramp', a: 1 }, code: 'timeseries-kind-invalid' },
    { load: { node: 3, dof: 1, kind: 'const', a: Number.NaN }, code: 'timeseries-a-invalid' },
    { load: { node: 3, dof: 1, kind: 'trig', a: 1, b: 0 }, code: 'timeseries-period-invalid' },
    { load: { node: 3, dof: 1, kind: 'trig', a: 1, b: -2 }, code: 'timeseries-period-invalid' },
    { load: { node: 3, dof: 1, kind: 'linear', a: 1, b: Number.NaN }, code: 'timeseries-slope-invalid' },
  ]
  for (const { load, code } of cases) {
    const model = foreign<AnalysisModel>({
      ...timeHistoryModel(),
      loadCases: [{ name: '时程', timeSeries: [load] }],
    })
    const report = validateAnalysisModel(model, types())
    assert.equal(report.ok, false, `${code} 应导致 error`)
    assert.ok(
      codes(report.issues).includes(code),
      `${code}: ${JSON.stringify(codes(report.issues))}`,
    )
  }
})

test('时间序列荷载：合法的 linear / trig 通过校验', () => {
  const model = timeHistoryModel({
    loadCases: [
      {
        name: '时程',
        timeSeries: [
          { node: 3, dof: 1, kind: 'linear', a: 0, b: 100 },
          { node: 4, dof: 1, kind: 'trig', a: 500, b: 0.5, c: 0.25 },
        ],
      },
    ],
  })
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
})

test('时间序列荷载：畸形输入不抛异常，报问题并继续', () => {
  const notArray = foreign<AnalysisModel>({
    ...timeHistoryModel(),
    loadCases: [{ name: '时程', timeSeries: 'const' }],
  })
  assert.doesNotThrow(() => validateAnalysisModel(notArray, types()))
  assert.ok(
    codes(validateAnalysisModel(notArray, types()).issues).includes('loadcase-timeseries-invalid'),
  )

  const nullEntry = foreign<AnalysisModel>({
    ...timeHistoryModel(),
    loadCases: [
      {
        name: '时程',
        timeSeries: [null, { node: 3, dof: 1, kind: 'const', a: 1 }],
      },
    ],
  })
  assert.doesNotThrow(() => validateAnalysisModel(nullEntry, types()))
  const report = validateAnalysisModel(nullEntry, types())
  assert.ok(codes(report.issues).includes('timeseries-invalid'))
})

/* ────────────────── 几何非线性静力（nonlinear-static） ────────────────── */

/** 带共旋单元类型登记的注册表：非线性模型派生出的就是 `frame3d-corotational`。 */
function corotationalTypes(): ElementTypeRegistry {
  const registry = types()
  registry.register(FRAME3D_COROTATIONAL_ELEMENT_TYPE)
  registry.register(TRUSS_COROTATIONAL_ELEMENT_TYPE)
  return registry
}

/** 同时登记集中塑性铰单元的注册表：用来验证释放文案按 `element.type` 归因。 */
function plasticNonlinearTypes(): ElementTypeRegistry {
  const registry = corotationalTypes()
  registry.register(FRAME3D_PLASTIC_ELEMENT_TYPE)
  return registry
}

/**
 * 一份合法的几何非线性静力模型（6 自由度、共旋单元、端部集中力）。
 *
 * 不用 `validModel()`：它带 `gravity: 1` 与小位移假设下的门架荷载，
 * 恰好会撞上"非线性静力不支持自重"这条规则，掩盖掉要测的那一条。
 */
function nonlinearModel(overrides: Partial<AnalysisModel> = {}): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
    ],
    elements: [
      {
        id: 1,
        type: 'frame3d-corotational',
        nodes: [1, 2],
        material: 'C30',
        props: { E: 3.0e10, b: 0.3, h: 0.6, bDir: [0, 1, 0], hDir: [0, 0, 1] },
      },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
    loadCases: [{ name: '恒载', forces: [{ node: 2, dof: 2, value: -1000 }] }],
    analysisType: 'nonlinear-static',
    ...overrides,
  }
}

/** 一份合法的 P-Δ 模型：线性 frame3d、端部集中力、无自重。 */
function pDeltaModel(overrides: Partial<AnalysisModel> = {}): AnalysisModel {
  const base = nonlinearModel()
  return {
    ...base,
    elements: base.elements.map((element) => ({
      ...element,
      type: 'frame3d',
      // types() 的 frame3d 声明 requiredProps: ['section']；这里补上，避免
      // 测试被无关的"缺属性"错误干扰。
      props: { ...element.props, section: '300×600' },
    })),
    analysisType: 'p-delta',
    ...overrides,
  }
}

test('分析类型：p-delta 不再报"未实现"，缺省迭代参数合法', () => {
  // 内核 solvePDelta 已具备 P-Δ 入口：IR 校验必须放行，而不是继续拒绝一个能算的类型。
  const report = validateAnalysisModel(pDeltaModel(), types())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
  assert.ok(!codes(report.issues).includes('analysis-type-unimplemented'))
  // 缺省参数不是配置错误：由 DEFAULT_PDELTA（20 / 1e-6）给出。
  assert.deepEqual(
    report.issues.filter((item) => item.severity !== 'warning'),
    [],
    '缺省 pDelta 参数不应报 error',
  )
})

test('P-Δ：maxIter / tolerance 非法各报 error（4 类坏值）', () => {
  // 值按 unknown 写：这些用例**故意**给非法形状（标量 / 数组），校验器必须报问题而不是崩溃。
  const cases: readonly [unknown, string][] = [
    [{ maxIter: 0 }, 'analysis-options-pdelta-max-iter-invalid'],
    [{ maxIter: 2.5 }, 'analysis-options-pdelta-max-iter-invalid'],
    [{ tolerance: 0 }, 'analysis-options-pdelta-tolerance-invalid'],
    [{ tolerance: Number.NaN }, 'analysis-options-pdelta-tolerance-invalid'],
    // 非对象：外部 JSON / 手写 IR 都可能给出标量，校验器要报问题而不是 TypeError。
    [42, 'analysis-options-pdelta-invalid'],
  ]
  for (const [pDelta, code] of cases) {
    const report = validateAnalysisModel(
      foreign<AnalysisModel>({ ...pDeltaModel(), analysisOptions: { pDelta } }),
      types(),
    )
    assert.equal(report.ok, false, `${JSON.stringify(pDelta)} 不应通过`)
    assert.ok(
      codes(report.issues).includes(code),
      `${JSON.stringify(pDelta)}: ${JSON.stringify(codes(report.issues))}`,
    )
  }
})

test('P-Δ：pDelta 参数给在非 p-delta 模型上只报 warning（参数无作用，但模型能算）', () => {
  const report = validateAnalysisModel(
    foreign<AnalysisModel>({
      ...validModel(),
      analysisOptions: { pDelta: { maxIter: 30 } },
    }),
    types(),
  )
  assert.equal(report.ok, true, JSON.stringify(report.issues))
  const issue = report.issues.find((item) => item.code === 'analysis-options-pdelta-ignored')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  assert.equal(issue.severity, 'warning')
})

test('P-Δ：工况带 gravity ≠ 0 报 error（solvePDelta 没有重力入口，自重轴力会被静默丢掉）', () => {
  const report = validateAnalysisModel(
    pDeltaModel({
      loadCases: [
        {
          name: '恒载',
          forces: [{ node: 2, dof: 2, value: -1000 }],
          gravity: 1,
        },
      ],
    }),
    types(),
  )
  assert.equal(report.ok, false)
  const issue = report.issues.find((item) => item.code === 'loadcase-gravity-in-pdelta')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  assert.match(issue.message, /自重/)
  assert.match(issue.message, /等效结点力/)
})

test('P-Δ：允许端部释放与单元均布荷载（线性单元的能力边界比非线性宽）', () => {
  const base = pDeltaModel({
    elements: [
      {
        id: 1,
        type: 'frame3d',
        nodes: [1, 2],
        material: 'C30',
        props: { E: 3.0e10, b: 0.3, h: 0.6, bDir: [0, 1, 0], hDir: [0, 0, 1], section: '300×600' },
        releases: { i: ['ry', 'rz'] },
      },
    ],
  })
  const withUdl: AnalysisModel = {
    ...base,
    loadCases: [
      {
        name: '恒载',
        elementLoads: [{ element: 1, components: [0, -1000, -2000, 0, 0, 0] }],
      },
    ],
  }
  const report = validateAnalysisModel(withUdl, types())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
  assert.ok(!codes(report.issues).includes('element-release-in-nonlinear'))
  assert.ok(!codes(report.issues).includes('loadcase-element-loads-in-nonlinear'))
})

test('几何非线性静力：缺 analysisOptions.nonlinear 合法（用缺省值），不报 error', () => {
  const report = validateAnalysisModel(nonlinearModel(), corotationalTypes())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
  assert.deepEqual(
    report.issues.filter((item) => item.severity !== 'warning'),
    [],
    '缺省参数不是配置错误：缺省值由 DEFAULT_NONLINEAR 给出',
  )
})

test('几何非线性静力：loadSteps / maxIter / tolerance 非法各报 error', () => {
  // 值按 unknown 写：这些用例**故意**给非法形状（标量 / 数组），校验器必须报问题而不是崩溃。
  const cases: readonly [unknown, string][] = [
    [{ loadSteps: 0 }, 'analysis-options-nonlinear-load-steps-invalid'],
    [{ loadSteps: -3 }, 'analysis-options-nonlinear-load-steps-invalid'],
    [{ loadSteps: 2.5 }, 'analysis-options-nonlinear-load-steps-invalid'],
    [{ loadSteps: Number.NaN }, 'analysis-options-nonlinear-load-steps-invalid'],
    [{ maxIter: 0 }, 'analysis-options-nonlinear-max-iter-invalid'],
    [{ maxIter: -5 }, 'analysis-options-nonlinear-max-iter-invalid'],
    [{ maxIter: 1.5 }, 'analysis-options-nonlinear-max-iter-invalid'],
    [{ tolerance: 0 }, 'analysis-options-nonlinear-tolerance-invalid'],
    [{ tolerance: -1e-8 }, 'analysis-options-nonlinear-tolerance-invalid'],
    [{ tolerance: Number.NaN }, 'analysis-options-nonlinear-tolerance-invalid'],
    [{ tolerance: Number.POSITIVE_INFINITY }, 'analysis-options-nonlinear-tolerance-invalid'],
    [42, 'analysis-options-nonlinear-invalid'],
    [[], 'analysis-options-nonlinear-invalid'],
    ['loadSteps=10', 'analysis-options-nonlinear-invalid'],
  ]
  for (const [nonlinear, code] of cases) {
    const model = foreign<AnalysisModel>({
      ...nonlinearModel(),
      analysisOptions: { nonlinear },
    })
    const report = validateAnalysisModel(model, corotationalTypes())
    assert.equal(report.ok, false, `${JSON.stringify(nonlinear)} 不应通过`)
    assert.ok(
      codes(report.issues).includes(code),
      `${JSON.stringify(nonlinear)}: ${JSON.stringify(codes(report.issues))}`,
    )
  }
})

test('几何非线性静力：nonlinear=null 视为"未指定"（与 undefined 同义，用缺省值）', () => {
  // JSON 存盘很自然会把"没有值"写成 null；把 null 当"配置非法"会逼调用方
  // 为"没特别要求"编一个值。与 DerivedValue.manual 的 null 语义保持一致。
  const model = foreign<AnalysisModel>({
    ...nonlinearModel(),
    analysisOptions: { nonlinear: null },
  })
  const report = validateAnalysisModel(model, corotationalTypes())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
})

test('几何非线性静力：合法的非线性参数通过校验', () => {
  const report = validateAnalysisModel(
    {
      ...nonlinearModel(),
      analysisOptions: { nonlinear: { loadSteps: 20, maxIter: 80, tolerance: 1e-10 } },
    },
    corotationalTypes(),
  )
  assert.equal(report.ok, true, JSON.stringify(report.issues))
})

test('几何非线性静力：非本类型却给 nonlinear 参数只报 warning（不阻断）', () => {
  const report = validateAnalysisModel(
    {
      ...nonlinearModel({ analysisType: 'linear' }),
      analysisOptions: { nonlinear: { loadSteps: 3 } },
    },
    corotationalTypes(),
  )
  assert.equal(report.ok, true, '参数不会被用到，但模型仍可求解')
  const warning = report.issues.find((item) => item.code === 'analysis-options-nonlinear-ignored')
  assert.ok(warning, JSON.stringify(codes(report.issues)))
  assert.equal(warning.severity, 'warning')
})

test('几何非线性静力：工况带 gravity ≠ 0 报 error（内核非线性路径没有重力项）', () => {
  const model = nonlinearModel({
    loadCases: [
      { name: '恒载', forces: [{ node: 2, dof: 2, value: -1000 }], gravity: 1 },
    ],
  })
  const report = validateAnalysisModel(model, corotationalTypes())
  assert.equal(report.ok, false)
  const issue = report.issues.find((item) => item.code === 'loadcase-gravity-in-nonlinear')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  assert.match(issue.message, /静默丢弃|静默/)
  assert.match(issue.message, /等效结点力/)
})

test('几何非线性静力：阶段子模型（staged）允许工况带 gravity（走 beginStage）', () => {
  // 同一个 IR 在两条路径上语义相反：一次性非线性没有重力入口，必须拒绝；
  // 施工阶段子模型的自重由适配层翻成内核 `beginStage(gravity)`，必须放行。
  const model = nonlinearModel({
    loadCases: [
      { name: '恒载', forces: [{ node: 2, dof: 2, value: -1000 }], gravity: 1 },
    ],
  })
  const report = validateAnalysisModel(model, corotationalTypes(), { staged: true })
  assert.equal(
    codes(report.issues).includes('loadcase-gravity-in-nonlinear'),
    false,
    JSON.stringify(codes(report.issues)),
  )
  // 其余规则不因 staged 而放宽：端部释放仍被非线性路径拒绝。
  const withRelease = nonlinearModel({
    elements: [
      {
        id: 1,
        type: 'frame3d-corotational',
        nodes: [1, 2],
        material: 'C30',
        props: { E: 3.0e10, b: 0.3, h: 0.6, bDir: [0, 1, 0], hDir: [0, 0, 1] },
        releases: { i: ['rz'] },
      },
    ],
    loadCases: [{ name: '恒载', forces: [{ node: 2, dof: 2, value: -1000 }], gravity: 1 }],
  })
  assert.ok(
    codes(validateAnalysisModel(withRelease, corotationalTypes(), { staged: true }).issues).includes(
      'element-release-in-nonlinear',
    ),
    'staged 只放宽 gravity，不放宽端部释放',
  )
})

test('几何非线性静力：允许单元分布荷载（内核已修 2×；梁按参考构形折算成死荷载）', () => {
  // 修复前这里报 `loadcase-element-loads-in-nonlinear`（非线性 / 弧长的 f_equiv 被
  // 算了两遍）。内核 `fix/nl-load-double` 修好后，壳走原生 pressure / 膜入口、
  // 共旋梁柱的 udl 由适配层按参考构形折算成节点力，IR 校验不再拦。
  const model = nonlinearModel({
    loadCases: [
      {
        name: '恒载',
        elementLoads: [{ element: 1, components: [0, -1000, 0, 0, 0, 0] }],
      },
    ],
  })
  const report = validateAnalysisModel(model, corotationalTypes())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
  assert.ok(
    !codes(report.issues).includes('loadcase-element-loads-in-nonlinear'),
    '已修复的 2× 缺陷不应再阻断单元荷载',
  )
})

test('几何非线性静力：单元荷载的分量能力边界仍然保留（未声明分量照常 error）', () => {
  // 放开的是"非线性能不能施加单元荷载"，不是"任意分量都能施加"：
  // frame3d / 共旋单元只声明了局部 y / z（下标 1 / 2），qx 没有内核入口。
  const model = nonlinearModel({
    loadCases: [
      { name: '恒载', elementLoads: [{ element: 1, components: [100, 0, 0, 0, 0, 0] }] },
    ],
  })
  const report = validateAnalysisModel(model, corotationalTypes())
  assert.equal(report.ok, false)
  assert.ok(
    codes(report.issues).includes('element-load-component-unsupported'),
    JSON.stringify(codes(report.issues)),
  )
})

test('几何非线性静力：空 elementLoads 数组不算"有均布荷载"', () => {
  const model = nonlinearModel({
    loadCases: [
      { name: '恒载', forces: [{ node: 2, dof: 2, value: -1000 }], elementLoads: [] },
    ],
  })
  const report = validateAnalysisModel(model, corotationalTypes())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
})

/**
 * 一块共旋壳（4 结点、6 自由度）的几何非线性模型。
 *
 * 与 `nonlinearModel()` 同一份 IR 形状，只是单元换成 `shell4-corotational`：
 * 面荷载走 `ElementLoad.components = [q1, q2, q3]`（膜荷载 + 压力）。
 */
function nonlinearShellModel(overrides: Partial<AnalysisModel> = {}): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [4, 0, 0] },
      { id: 3, coords: [4, 4, 0] },
      { id: 4, coords: [0, 4, 0] },
    ],
    elements: [
      {
        id: 1,
        type: 'shell4-corotational',
        nodes: [1, 2, 3, 4],
        material: 'C30',
        props: { E: 3.0e10, nu: 0.2, thickness: 0.2 },
      },
    ],
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b111111 },
      { node: 3, fixed: 0b111111 },
      { node: 4, fixed: 0b111111 },
    ],
    loadCases: [
      { name: '面荷载', elementLoads: [{ element: 1, components: [0, 0, -1000] }] },
    ],
    analysisType: 'nonlinear-static',
    ...overrides,
  }
}

/** 同时登记共旋壳的注册表（与 femrs 适配层注册的集合一致的那一部分）。 */
function shellCorotationalTypes(): ElementTypeRegistry {
  const registry = corotationalTypes()
  registry.register(SHELL4_COROTATIONAL_ELEMENT_TYPE)
  registry.register(SHELL4_ELEMENT_TYPE)
  return registry
}

test('几何非线性静力：共旋壳的面荷载（膜 + 压力）不报"单元荷载"error', () => {
  const report = validateAnalysisModel(nonlinearShellModel(), shellCorotationalTypes())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
  assert.ok(
    !codes(report.issues).includes('loadcase-element-loads-in-nonlinear'),
    '共旋壳有膜荷载与压力入口：按"共旋单元没有 udl"一刀切会让板墙大位移算不了',
  )
})

test('几何非线性静力：梁上的 udl 也已放开（适配层按参考构形折算成死荷载）', () => {
  const base = nonlinearShellModel()
  const report = validateAnalysisModel(
    {
      ...base,
      elements: [
        {
          id: 1,
          type: 'frame3d-corotational',
          nodes: [1, 2],
          material: 'C30',
          props: { E: 3.0e10, b: 0.3, h: 0.6, bDir: [0, 1, 0], hDir: [0, 0, 1] },
        },
        {
          id: 2,
          type: 'shell4-corotational',
          nodes: [1, 2, 3, 4],
          material: 'C30',
          props: { E: 3.0e10, nu: 0.2, thickness: 0.2 },
        },
      ],
      loadCases: [
        {
          name: '混合',
          elementLoads: [
            { element: 1, components: [0, -1000, 0, 0, 0, 0] },
            { element: 2, components: [0, 0, -1000] },
          ],
        },
      ],
    },
    shellCorotationalTypes(),
  )
  // 历史上这里报 error：内核非线性装配把 f_equiv 同时加进外载与内力，udl 被算两遍。
  // 内核 fix/nl-load-double 修好后，梁 udl 由适配层按参考构形折算成一致节点力
  // （死荷载）并在端力恢复时扣掉固端力，所以派生/校验层不再拦。
  assert.equal(report.ok, true, JSON.stringify(codes(report.issues)))
  assert.ok(
    !codes(report.issues).includes('loadcase-element-loads-in-nonlinear'),
    '共旋梁的 udl 已由适配层折算成死荷载，不应再在 IR 校验层拦截',
  )
})

test('几何非线性静力：端部释放报 error，给出可行的铰接做法（不是"同坐标拆结点"）', () => {
  const model = mutable(nonlinearModel())
  model.elements[0] = {
    ...model.elements[0]!,
    releases: { j: ['ry', 'rz'] },
  }
  const report = validateAnalysisModel(model, corotationalTypes())
  assert.equal(report.ok, false)
  const issue = report.issues.find((item) => item.code === 'element-release-in-nonlinear')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  // 同坐标的两个结点会被派生按 nodeKey 容差合并，不能表达铰——文案必须
  // 要求坐标错开，并说明用 Link 单元连接，否则用户按提示做仍然失败。
  assert.match(issue.message, /错开大于结点容差/)
  assert.match(issue.message, /Link 单元/)
  assert.match(issue.message, /会被派生合并/)
  assert.doesNotMatch(issue.message, /同一坐标的结点相连/)
})

test('几何非线性静力：塑性铰单元的端部释放按 frame3d-plastic 归因（不是共旋）', () => {
  const model = mutable(nonlinearModel())
  model.elements[0] = {
    ...model.elements[0]!,
    type: FRAME3D_PLASTIC_ELEMENT_TYPE.id,
    props: {
      ...model.elements[0]!.props,
      // frame3d-plastic 的 requiredProps 含 plastic；给一组合法值，
      // 让本用例只剩"释放"这一个能力问题。
      plastic: { myI: 1e5, mzI: 1e5, myJ: 1e5, mzJ: 1e5, alpha: 0.02 },
    },
    releases: { j: ['ry', 'rz'] },
  }
  const report = validateAnalysisModel(model, plasticNonlinearTypes())
  assert.equal(report.ok, false)
  const issue = report.issues.find((item) => item.code === 'element-release-in-nonlinear')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  // 塑性铰单元拒绝释放的原因与共旋单元不同：不能说成"走的是共旋单元"，
  // 否则用户会去调共旋相关的东西，而真正要做的是拆节点 / 去掉释放。
  assert.match(issue.message, /集中塑性铰单元/)
  assert.match(issue.message, /INVALID_MODEL/)
  assert.match(issue.message, /释放把该端弯矩强制为零/)
  assert.doesNotMatch(issue.message, /走的是共旋单元/)
  // 可行的改法仍然要给全。
  assert.match(issue.message, /错开大于结点容差/)
  assert.match(issue.message, /Link 单元/)
})

test('几何非线性静力：非零弹簧不再报 error（内核 Newton 装配已含节点弹簧）', () => {
  // 固定平动、只在转动自由度挂弹簧：没有"约束 + 弹簧"冲突，也不是全 0 弹簧。
  const model = nonlinearModel({
    restraints: [{ node: 1, fixed: 0b111, springs: [0, 0, 0, 0, 0, 1e5] }],
  })
  const report = validateAnalysisModel(model, corotationalTypes())
  assert.equal(report.ok, true, JSON.stringify(codes(report.issues)))
  // 过时的 `restraint-springs-in-nonlinear` 必须完全消失，而不是降级成 warning。
  assert.ok(!codes(report.issues).includes('restraint-springs-in-nonlinear'))
})

test('几何非线性静力：约束 + 弹簧同自由度仍报 error（内核仍拒绝）', () => {
  const model = nonlinearModel({
    restraints: [{ node: 1, fixed: 0b100, springs: [0, 0, 5e6, 0, 0, 0] }],
  })
  const report = validateAnalysisModel(model, corotationalTypes())
  assert.equal(report.ok, false)
  const issue = report.issues.find((item) => item.code === 'restraint-springs-conflict')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  assert.match(issue.message, /INVALID_MODEL/)
  assert.match(issue.message, /自由度 2/)
})

test('几何非线性静力：全 0 弹簧等价于没有弹簧，不报能力问题', () => {
  const model = nonlinearModel({
    restraints: [{ node: 1, fixed: 0b111111, springs: [0, 0, 0, 0, 0, 0] }],
  })
  const report = validateAnalysisModel(model, corotationalTypes())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
})

test('几何非线性静力：空释放数组不报 error（等价于没有释放）', () => {
  const model = mutable(nonlinearModel())
  model.elements[0] = { ...model.elements[0]!, releases: { i: [], j: [] } }
  const report = validateAnalysisModel(model, corotationalTypes())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
})

test('几何非线性静力：畸形输入不抛异常（loadCases 缺字段 / 释放不是数组）', () => {
  const badCases = foreign<AnalysisModel>({
    ...nonlinearModel(),
    loadCases: [{ name: '恒载', gravity: 'self' }],
  })
  assert.doesNotThrow(() => validateAnalysisModel(badCases, corotationalTypes()))

  const badRelease = mutable(nonlinearModel())
  badRelease.elements[0] = foreign<AnalysisElement>({
    ...badRelease.elements[0],
    releases: { i: 'ry' },
  })
  assert.doesNotThrow(() => validateAnalysisModel(badRelease, corotationalTypes()))
})

/* ────────────────────── 弧长法（arc-length） ────────────────────── */

/**
 * 一份合法的弧长法 IR：与 {@link nonlinearModel} 同一套共旋单元与荷载。
 *
 * 弧长法与非线性静力共用共旋单元路径，能力边界也相同（无自重 / 无单元荷载 /
 * 无释放），**额外**不接受非零指定位移。节点弹簧自内核 `ffa6890` 起进入弧长
 * 切线 / 残差，不再报错。
 */
function arcLengthModel(overrides: Partial<AnalysisModel> = {}): AnalysisModel {
  return { ...nonlinearModel(), analysisType: 'arc-length', ...overrides }
}

test('分析类型：arc-length 不再报"未实现"，缺省路径参数合法', () => {
  const report = validateAnalysisModel(arcLengthModel(), corotationalTypes())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
  assert.ok(!codes(report.issues).includes('analysis-type-unimplemented'))
  assert.ok(!codes(report.issues).includes('analysis-type-unknown'))
})

test('弧长法：maxSteps / maxIter / tolerance / psi 非法各报 error（4 类坏值）', () => {
  // 值按 unknown 写：这些用例**故意**给非法形状（标量 / 数组），校验器必须报问题而不是崩溃。
  const cases: readonly [unknown, string][] = [
    [{ maxSteps: 0 }, 'analysis-options-arc-length-max-steps-invalid'],
    [{ maxSteps: 2.5 }, 'analysis-options-arc-length-max-steps-invalid'],
    [{ maxIter: 0 }, 'analysis-options-arc-length-max-iter-invalid'],
    [{ maxIter: -1 }, 'analysis-options-arc-length-max-iter-invalid'],
    [{ tolerance: 0 }, 'analysis-options-arc-length-tolerance-invalid'],
    [{ tolerance: Number.NaN }, 'analysis-options-arc-length-tolerance-invalid'],
    [{ psi: 0 }, 'analysis-options-arc-length-psi-invalid'],
    [{ psi: Number.POSITIVE_INFINITY }, 'analysis-options-arc-length-psi-invalid'],
  ]
  for (const [settings, expected] of cases) {
    // 断言说明：`settings` 是**故意**畸形的运行时值（标量 / 非有限数），
    // 这里把它按 unknown 塞进 IR 只为驱动校验器；校验器承诺不抛异常。
    const report = validateAnalysisModel(
      arcLengthModel(foreign<Partial<AnalysisModel>>({ analysisOptions: { arcLength: settings } })),
      corotationalTypes(),
    )
    assert.equal(report.ok, false, `arcLength=${JSON.stringify(settings)} 必须报 error`)
    assert.ok(
      codes(report.issues).includes(expected),
      `arcLength=${JSON.stringify(settings)} 应报 ${expected}：${codes(report.issues).join(', ')}`,
    )
  }
})

test('弧长法：合法的四项参数通过校验；null / 缺省视为"未指定"', () => {
  const legal = validateAnalysisModel(
    arcLengthModel({
      analysisOptions: { arcLength: { maxSteps: 150, maxIter: 40, tolerance: 1e-10, psi: 0.05 } },
    }),
    corotationalTypes(),
  )
  assert.equal(legal.ok, true, JSON.stringify(legal.issues))

  for (const arcLength of [undefined, null]) {
    const report = validateAnalysisModel(
      foreign<AnalysisModel>({
        ...arcLengthModel(),
        analysisOptions: { arcLength },
      }),
      corotationalTypes(),
    )
    assert.equal(report.ok, true, `arcLength=${String(arcLength)} 应视为未指定`)
  }
})

test('弧长法：arcLength 不是对象 → error（报问题并继续，不抛异常）', () => {
  const report = validateAnalysisModel(
    foreign<AnalysisModel>({
      ...arcLengthModel(),
      analysisOptions: { arcLength: 42 },
    }),
    corotationalTypes(),
  )
  assert.equal(report.ok, false)
  const issue = report.issues.find((item) => item.code === 'analysis-options-arc-length-invalid')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
})

test('弧长法：参数给在非 arc-length 模型上只报 warning（参数无作用，但模型能算）', () => {
  const report = validateAnalysisModel(
    nonlinearModel({ analysisOptions: { arcLength: { maxSteps: 150 } } }),
    corotationalTypes(),
  )
  const issue = report.issues.find((item) => item.code === 'analysis-options-arc-length-ignored')
  assert.equal(issue?.severity, 'warning')
  assert.equal(report.ok, true)
})

test('弧长法：工况带 gravity ≠ 0 报 error（内核弧长路径没有重力项）', () => {
  const report = validateAnalysisModel(
    arcLengthModel({
      loadCases: [{ name: '恒载', gravity: 1, forces: [{ node: 2, dof: 2, value: -1000 }] }],
    }),
    corotationalTypes(),
  )
  assert.equal(report.ok, false)
  const issue = report.issues.find((item) => item.code === 'loadcase-gravity-in-nonlinear')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  assert.match(issue.message, /弧长法（arc-length）/, '文案要写明是弧长法，不能误称几何非线性静力')
})

test('弧长法：允许单元分布荷载（比例加载的参考荷载含单元荷载）', () => {
  const report = validateAnalysisModel(
    arcLengthModel({
      loadCases: [
        { name: '恒载', elementLoads: [{ element: 1, components: [0, -1000, 0, 0, 0, 0] }] },
      ],
    }),
    corotationalTypes(),
  )
  assert.equal(report.ok, true, JSON.stringify(report.issues))
  assert.ok(
    !codes(report.issues).includes('loadcase-element-loads-in-nonlinear'),
    '弧长法同样已放开单元荷载（内核 fix/nl-load-double）',
  )
})

test('弧长法：非零弹簧不再报 error（弧长装配已含节点弹簧）', () => {
  // 平动固定、转动自由度挂弹簧：既不是全 0 弹簧，也没有约束冲突。
  const report = validateAnalysisModel(
    arcLengthModel({
      restraints: [{ node: 1, fixed: 0b111, springs: [0, 0, 0, 0, 0, 1e5] }],
    }),
    corotationalTypes(),
  )
  assert.equal(report.ok, true, JSON.stringify(codes(report.issues)))
  assert.ok(!codes(report.issues).includes('restraint-springs-in-nonlinear'))
})

test('弧长法：约束 + 弹簧同自由度仍报 error（内核仍拒绝）', () => {
  const report = validateAnalysisModel(
    arcLengthModel({
      restraints: [{ node: 1, fixed: 0b100, springs: [0, 0, 5e6, 0, 0, 0] }],
    }),
    corotationalTypes(),
  )
  assert.equal(report.ok, false)
  const issue = report.issues.find((item) => item.code === 'restraint-springs-conflict')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  assert.match(issue.message, /自由度 2/)
})

test('弧长法：端部释放报 error（共旋单元没有 hinge 入口）', () => {
  const model = mutable(arcLengthModel())
  model.elements[0] = { ...model.elements[0]!, releases: { i: ['ry'] } }
  const report = validateAnalysisModel(model, corotationalTypes())
  assert.equal(report.ok, false)
  const issue = report.issues.find((item) => item.code === 'element-release-in-nonlinear')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  assert.match(issue.message, /弧长法（arc-length）/)
})

test('弧长法：非零指定位移报 error（内核要求单一参考荷载比例加载）', () => {
  const report = validateAnalysisModel(
    arcLengthModel({
      restraints: [
        { node: 1, fixed: 0b111111, settlement: [0, 0, 0, 0, 0, 0] },
        { node: 1, fixed: 0b111111, settlement: [0, -0.01, 0, 0, 0, 0] },
      ],
    }),
    corotationalTypes(),
  )
  assert.equal(report.ok, false)
  const issues = report.issues.filter(
    (item) => item.code === 'restraint-settlement-in-arc-length',
  )
  assert.equal(issues.length, 1, '只有非零分量才报：全 0 沉降等价于固定')
  assert.match(issues[0]!.message, /单一参考荷载/)
  assert.match(issues[0]!.message, /nonlinear-static/)
})

test('弧长法：全 0 沉降等价于固定，不报能力问题', () => {
  const report = validateAnalysisModel(
    arcLengthModel({
      restraints: [{ node: 1, fixed: 0b111111, settlement: [0, 0, 0, 0, 0, 0] }],
    }),
    corotationalTypes(),
  )
  assert.equal(report.ok, true, JSON.stringify(report.issues))
})

test('弧长法：畸形输入不抛异常（loadCases 缺字段 / arcLength 是数组）', () => {
  assert.doesNotThrow(() =>
    validateAnalysisModel(
      foreign<AnalysisModel>({
        ...arcLengthModel(),
        loadCases: [{ name: '恒载', gravity: 'self' }],
      }),
      corotationalTypes(),
    ),
  )
  assert.doesNotThrow(() =>
    validateAnalysisModel(
      foreign<AnalysisModel>({
        ...arcLengthModel(),
        analysisOptions: { arcLength: [] },
      }),
      corotationalTypes(),
    ),
  )
})

/* ─────────────────────────── 温度荷载（IR 层） ─────────────────────────── */

/** 在「恒载」里挂温度荷载；其余工况/组合保留以避开无关报错。 */
function withTemperature(
  entries: readonly unknown[],
  patch: Partial<AnalysisModel> = {},
): AnalysisModel {
  const base = validModel()
  return {
    ...base,
    ...patch,
    loadCases: [
      { name: '恒载', temperatureLoads: entries as never },
      base.loadCases![1]!,
    ],
  }
}

test('IR 温度荷载：均匀升温（frame3d）合法，不需要 sectionDepth', () => {
  const issues = validateAnalysisModel(
    withTemperature([{ element: 1, dtUniform: 20, alpha: 1.2e-5 }]),
  ).issues
  assert.equal(
    issues.some((issue) => issue.code.startsWith('temperature-')),
    false,
    `不应有温度问题，实际：${codes(issues).join(', ')}`,
  )
})

test('IR 温度荷载：frame3d 梯度带正 sectionDepth 合法', () => {
  const issues = validateAnalysisModel(
    withTemperature([
      { element: 1, dtUniform: 0, dtGradient: 10, alpha: 1.2e-5, sectionDepth: 0.6 },
    ]),
  ).issues
  assert.equal(issues.some((issue) => issue.code.startsWith('temperature-')), false)
})

test('IR 温度荷载：frame3d 梯度缺 sectionDepth → error（不依赖内核的矩形等效）', () => {
  const issue = validateAnalysisModel(
    withTemperature([{ element: 1, dtUniform: 0, dtGradient: 10, alpha: 1.2e-5 }]),
  ).issues.find((candidate) => candidate.code === 'temperature-section-depth-missing')
  assert.equal(issue?.severity, undefined, '缺省 severity = error')
  assert.match(issue?.message ?? '', /sqrt\(12·Iy\/A\)/)
})

test('IR 温度荷载：dt / alpha 非正或非有限 → error；两者同时为 0 → error', () => {
  const issues = validateAnalysisModel(
    withTemperature([
      { element: 1, dtUniform: Number.NaN, alpha: 1e-5 },
      { element: 2, dtUniform: 20, alpha: 0 },
      { element: 3, dtUniform: 0, dtGradient: 0, alpha: 1e-5 },
    ]),
  ).issues
  // 每一项各报一条；element 3 还带上"两者为 0"。
  assert.ok(issues.some((issue) => issue.code === 'temperature-dt-invalid'))
  assert.ok(issues.some((issue) => issue.code === 'temperature-alpha-invalid'))
  assert.ok(issues.some((issue) => issue.code === 'temperature-empty'))
})

test('IR 温度荷载：同一单元重复 → error（内核是覆盖语义）', () => {
  const issue = validateAnalysisModel(
    withTemperature([
      { element: 1, dtUniform: 10, alpha: 1e-5 },
      { element: 1, dtUniform: 20, alpha: 1e-5 },
    ]),
  ).issues.find((candidate) => candidate.code === 'temperature-load-duplicate')
  assert.match(issue?.message ?? '', /覆盖/)
})

test('IR 温度荷载：不存在的单元 / 不支持的单元类型 → error', () => {
  const missing = validateAnalysisModel(
    withTemperature([{ element: 99, dtUniform: 10, alpha: 1e-5 }]),
  ).issues
  assert.ok(missing.some((issue) => issue.code === 'element-missing'))

  const linkModel = withTemperature([{ element: 1, dtUniform: 10, alpha: 1e-5 }])
  const linkTyped: AnalysisModel = {
    ...linkModel,
    elements: [
      { id: 1, type: 'link', nodes: [1, 2], props: {} },
      ...linkModel.elements.slice(1),
    ],
  }
  const unsupported = validateAnalysisModel(linkTyped).issues
  assert.ok(unsupported.some((issue) => issue.code === 'temperature-element-unsupported'))
})

test('IR 温度荷载：shell4 不需要 sectionDepth；给了 → error（口径混淆）', () => {
  const shellBase = withTemperature([
    { element: 5, dtUniform: 10, dtGradient: 5, alpha: 1e-5 },
  ])
  const shellModel: AnalysisModel = {
    ...shellBase,
    elements: [
      ...shellBase.elements,
      { id: 5, type: 'shell4', nodes: [1, 2, 3, 4], props: {} },
    ],
  }
  assert.equal(
    validateAnalysisModel(shellModel).issues.some((issue) =>
      issue.code.startsWith('temperature-'),
    ),
    false,
    'shell4 的温度梯度沿板厚，不需要 sectionDepth',
  )

  const shellWithDepth: AnalysisModel = {
    ...shellModel,
    loadCases: [
      {
        name: '恒载',
        temperatureLoads: [
          { element: 5, dtUniform: 10, dtGradient: 5, alpha: 1e-5, sectionDepth: 0.2 },
        ],
      },
      shellModel.loadCases![1]!,
    ],
  }
  const issues = validateAnalysisModel(shellWithDepth).issues
  assert.ok(issues.some((issue) => issue.code === 'temperature-section-depth-not-applicable'))
})

test('IR 温度荷载：共旋壳 → error，文案点名"共旋壳不支持温度"（不是笼统的"没有温度状态量"）', () => {
  const base = withTemperature([{ element: 5, dtUniform: 20, alpha: 1e-5 }])
  const model: AnalysisModel = {
    ...base,
    elements: [
      ...base.elements,
      { id: 5, type: 'shell4-corotational', nodes: [1, 2, 3, 4], props: {} },
    ],
  }
  const issue = validateAnalysisModel(model).issues.find(
    (item) => item.code === 'temperature-element-unsupported',
  )
  assert.ok(issue, JSON.stringify(codes(validateAnalysisModel(model).issues)))
  assert.match(issue.message, /共旋壳/)
  assert.match(issue.message, /NOT_IMPLEMENTED/)
  assert.match(issue.message, /linear/, '文案要给出解除条件（改用 linear 分析）')
})

test('IR 温度荷载：modal / buckling / time-history / nonlinear 路径 → error（没有温度状态量）', () => {
  for (const analysisType of ['modal', 'buckling', 'nonlinear-static', 'arc-length', 'time-history'] as const) {
    const issues = validateAnalysisModel(
      withTemperature(
        [{ element: 1, dtUniform: 20, alpha: 1e-5 }],
        {
          analysisType,
          ...(analysisType === 'time-history'
            ? { analysisOptions: { timeHistory: { dt: 0.01, steps: 10 } } }
            : {}),
        },
      ),
    ).issues
    assert.ok(
      issues.some((issue) => issue.code === 'temperature-analysis-unsupported'),
      `${analysisType} 必须显式拒绝温度，实际：${codes(issues).join(', ')}`,
    )
  }
})

test('IR 温度荷载：p-delta 是支持路径（线性 frame3d + 几何刚度）', () => {
  const issues = validateAnalysisModel(
    withTemperature([{ element: 1, dtUniform: 20, alpha: 1e-5 }], {
      analysisType: 'p-delta',
      dofs: 6,
    }),
  ).issues
  assert.equal(
    issues.some((issue) => issue.code === 'temperature-analysis-unsupported'),
    false,
  )
})

test('IR 温度荷载：畸形输入（非数组 / 非对象 / 坏 id）→ 报问题而不是抛 TypeError', () => {
  let issues: readonly { code: string }[] = []
  assert.doesNotThrow(() => {
    issues = validateAnalysisModel(
      foreign<AnalysisModel>({
        ...validModel(),
        loadCases: [{ name: '恒载', temperatureLoads: { element: 1 } }],
      }),
    ).issues
  })
  assert.ok(issues.some((issue) => issue.code === 'temperature-loads-invalid'))

  assert.doesNotThrow(() => {
    issues = validateAnalysisModel(
      withTemperature([null, 5, { element: 'one', dtUniform: 1, alpha: 1e-5 }]),
    ).issues
  })
  assert.ok(issues.some((issue) => issue.code === 'temperature-load-invalid'))
})
