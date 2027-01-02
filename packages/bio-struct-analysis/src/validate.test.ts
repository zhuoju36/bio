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
  AnalysisCase,
  AnalysisElement,
  AnalysisModel,
  ElementReleases,
  LoadCase,
} from './model.ts'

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

/**
 * 一条**线性静力** IR 工况。
 *
 * v4（ADR-0024 §1）里分析类型是**每条工况**的属性，荷载仍挂在同一条工况上；
 * 这套夹具让"只关心荷载"的用例不必重复写 type/spec。
 */
function linearCase(name: string, load: Omit<LoadCase, 'name'> = {}): AnalysisCase {
  return { name, type: 'linear-static', spec: { type: 'linear-static' }, ...load }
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
    cases: [
      linearCase('恒载', { forces: [{ node: 3, dof: 1, value: -1000 }], gravity: 1 }),
      linearCase('活载', { forces: [{ node: 4, dof: 1, value: -500 }] }),
    ],
    combinations: [
      { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 活载: 1.4 } },
    ],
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
    cases: [
      linearCase('恒载', { elementLoads: [{ element: 1, components }] }),
      base.cases![1]!,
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

/**
 * 测试夹具：v3 的 `analysisOptions` / `loadCases` → v4 的**逐工况 spec + cases**。
 *
 * 这些用例测的是**结构判定**（报哪个错误码、severity 是什么），不是数值；
 * 用一层显式适配把旧写法集中映射一次，比在每个用例里重复写 spec 更不容易漂移。
 * ⚠️ 只在这个文件里用：生产 IR 与派生都不读这些旧字段。
 */
type AnalysisOverrides = Partial<AnalysisModel> & {
  readonly analysisOptions?: Readonly<Record<string, unknown>>
  readonly loadCases?: readonly LoadCase[]
}

function withLegacyOverrides(base: AnalysisModel, overrides: AnalysisOverrides): AnalysisModel {
  const { analysisOptions, loadCases, ...rest } = overrides
  const first = base.cases![0]!
  const spec: Record<string, unknown> = { ...first.spec }
  if (analysisOptions !== undefined && analysisOptions !== null && typeof analysisOptions === 'object') {
    const nonlinear = analysisOptions['nonlinear']
    if (nonlinear !== undefined && nonlinear !== null && typeof nonlinear === 'object') {
      const record = nonlinear as Readonly<Record<string, unknown>>
      spec['numSteps'] = record['loadSteps'] ?? spec['numSteps']
      spec['maxIterations'] = record['maxIter'] ?? spec['maxIterations']
      spec['tolerance'] = record['tolerance'] ?? spec['tolerance']
    }
    const pDelta = analysisOptions['pDelta']
    if (pDelta !== undefined && pDelta !== null && typeof pDelta === 'object') {
      const record = pDelta as Readonly<Record<string, unknown>>
      spec['solution'] = 'p-delta'
      spec['pDelta'] = {
        maxIterations: record['maxIter'] ?? 20,
        tolerance: record['tolerance'] ?? 1e-6,
      }
    }
    const arcLength = analysisOptions['arcLength']
    if (arcLength !== undefined && arcLength !== null && typeof arcLength === 'object') {
      const record = arcLength as Readonly<Record<string, unknown>>
      spec['solution'] = 'arc-length'
      spec['arcLength'] = {
        steps: record['maxSteps'] ?? 100,
        maxIterations: record['maxIter'] ?? 50,
        tolerance: record['tolerance'] ?? 1e-8,
        firstLambda: record['psi'] ?? 0.1,
      }
    }
  }
  const cases = (loadCases ?? [first]).map((loadCase) => ({
    ...loadCase,
    type: first.type,
    spec: spec as never,
  }))
  return { ...base, ...rest, cases }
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
  model.cases = [linearCase('恒载', { forces: [{ node: 3, dof: 5, value: -1 }] })]
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('load-dof-out-of-range'))
})

test('单元荷载引用不存在的单元被检出', () => {
  const model = mutable(validModel())
  model.cases = [linearCase('恒载', { elementLoads: [{ element: 99, components: [0, 0, 0, 0, 0, 0] }] })]
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('element-missing'))
})

test('单元荷载分量个数与类型定义不符被检出', () => {
  const model = mutable(validModel())
  model.cases = [linearCase('恒载', { elementLoads: [{ element: 1, components: [0, 0] }] })]
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('element-load-components'))
})

test('荷载工况重名被检出', () => {
  const model = mutable(validModel())
  model.cases = [linearCase('恒载'), linearCase('恒载')]
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('loadcase-duplicate'))
})

test('荷载组合引用不存在的工况被检出', () => {
  const model = mutable(validModel())
  model.combinations = [{ name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 幽灵工况: 1.4 } }]
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('loadcase-missing'))
})

/* ────────────────── 荷载组合：系数 / 重名 / 空组合 ────────────────── */

test('组合系数为 NaN / ±Infinity 报 combination-factor-invalid', () => {
  for (const factor of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const model = mutable(validModel())
    model.combinations = [{ name: '基本组合', kind: 'linear-add', factors: { 恒载: factor, 活载: 1.4 } }]
    const report = validateAnalysisModel(model, types())
    assert.equal(report.ok, false, `factor=${String(factor)} 不应通过`)
    const issue = report.issues.find((item) => item.code === 'combination-factor-invalid')
    assert.ok(issue, JSON.stringify(codes(report.issues)))
    assert.match(issue.message, /不是有限数值/)
  }
})

test('组合系数为 0 报 combination-factor-invalid（等于静默少算一项）', () => {
  const model = mutable(validModel())
  model.combinations = [{ name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 活载: 0 } }]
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
    { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 活载: 1.4 } },
    { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.0, 活载: 0.7 } },
  ]
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, false)
  const issue = report.issues.find((item) => item.code === 'combination-duplicate')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  assert.match(issue.message, /静默覆盖/)
})

test('空组合（factors 为空对象）报 combination-factor-empty', () => {
  const model = mutable(validModel())
  model.combinations = [{ name: '空组合', kind: 'linear-add', factors: {} }]
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, false)
  const issue = report.issues.find((item) => item.code === 'combination-factor-empty')
  assert.ok(issue, JSON.stringify(codes(report.issues)))
  assert.match(issue.message, /空组合/)
})

test('组合 kind 非法报 combination-kind-unknown', () => {
  const model = mutable(validModel())
  model.combinations = [{ name: '坏组合', kind: 'bogus' as never, factors: { 恒载: 1 } }]
  const report = validateAnalysisModel(model, types())
  assert.ok(codes(report.issues).includes('combination-kind-unknown'), JSON.stringify(codes(report.issues)))
})

test('组合引用工况类型约束与文档层对齐：RSA 只能 linear-add、linear-add 拒绝非线性、srss 只接模态', () => {
  const spectrum = responseSpectrumModel()
  assert.ok(
    codes(
      validateAnalysisModel(
        {
          ...spectrum,
          combinations: [{ name: '错', kind: 'envelope', factors: { 反应谱: 1 } }],
        },
        types(),
      ).issues,
    ).includes('combination-response-spectrum-not-linear-add'),
  )

  const nonlinear = {
    name: '推覆',
    type: 'nonlinear-static',
    spec: {
      type: 'nonlinear-static',
      numSteps: 10,
      tolerance: 1e-6,
      maxIterations: 20,
      loadApplication: 'full',
    },
  } as AnalysisCase
  const base = validModel()
  const model = mutable({
    ...base,
    cases: [...(base.cases ?? []), nonlinear],
    combinations: [{ name: '错', kind: 'linear-add', factors: { 推覆: 1 } }],
  })
  assert.ok(
    codes(validateAnalysisModel(model, types()).issues).includes('combination-linear-add-nonlinear'),
  )

  const srssModel = mutable(validModel())
  srssModel.combinations = [{ name: '错', kind: 'srss', factors: { 恒载: 1 } }]
  assert.ok(
    codes(validateAnalysisModel(srssModel, types()).issues).includes(
      'combination-srss-non-conservative',
    ),
  )
})

test('B-09 IR 校验：组合级 RSA 合成规则与来源方向在同一套判定里', () => {
  const base = responseSpectrumModel({
    directions: [{ dir: 0, factor: 1, spectrum: validSpectrum() }],
  })
  const xCase = (base.cases ?? [])[0]!
  const yCase = {
    ...xCase,
    name: '反应谱Y',
    spec: { ...xCase.spec, directions: [{ dir: 1, factor: 1, spectrum: validSpectrum() }] },
  }
  const multiCase = {
    ...xCase,
    name: '反应谱XY',
    spec: {
      ...xCase.spec,
      directions: [
        { dir: 0, factor: 1, spectrum: validSpectrum() },
        { dir: 1, factor: 1, spectrum: validSpectrum() },
      ],
    },
  }
  const withCases = (combinations: readonly unknown[], extra: readonly unknown[] = []) =>
    ({
      ...base,
      cases: [xCase, yCase, ...extra, ...(base.cases ?? [])],
      combinations,
    }) as unknown as AnalysisModel
  const ruleCodesOf = (model: AnalysisModel) =>
    codes(validateAnalysisModel(model, types()).issues).filter((code) =>
      code.startsWith('combination-response-spectrum-rule'),
    )

  assert.deepEqual(
    ruleCodesOf(
      withCases([
        { name: '正交', kind: 'linear-add', factors: { 反应谱: 1, 反应谱Y: 1 }, responseSpectrumRule: 'srss' },
        { name: '双向', kind: 'linear-add', factors: { 反应谱: 1.4, 反应谱Y: 1.4 }, responseSpectrumRule: 'srss-0.85' },
      ]),
    ),
    [],
  )
  const unknown = withCases([
    { name: '未知', kind: 'linear-add', factors: { 反应谱: 1 }, responseSpectrumRule: 'magic' },
  ])
  assert.ok(ruleCodesOf(unknown).includes('combination-response-spectrum-rule-unknown'))
  const sameDir = withCases([
    { name: '同向', kind: 'linear-add', factors: { 反应谱: 1, 反应谱2: 1 }, responseSpectrumRule: 'srss-0.85' },
  ], [{ ...xCase, name: '反应谱2' }])
  assert.ok(ruleCodesOf(sameDir).includes('combination-response-spectrum-rule-direction-pair'))
  const multi = withCases([
    { name: '多方向', kind: 'linear-add', factors: { 反应谱XY: 1 }, responseSpectrumRule: 'srss' },
  ], [multiCase])
  assert.ok(ruleCodesOf(multi).includes('combination-response-spectrum-rule-direction-multi'))
  const count = withCases([
    { name: '三个', kind: 'linear-add', factors: { 反应谱: 1, 反应谱Y: 1, 反应谱Z: 1 }, responseSpectrumRule: 'srss-0.85' },
  ], [{ ...yCase, name: '反应谱Z' }])
  assert.ok(ruleCodesOf(count).includes('combination-response-spectrum-rule-source-count'))
  const noRsa = mutable(validModel())
  noRsa.combinations = [
    { name: '静力', kind: 'linear-add', factors: { 恒载: 1 }, responseSpectrumRule: 'srss' },
  ]
  assert.ok(ruleCodesOf(noRsa).includes('combination-response-spectrum-rule-without-response-spectrum'))
  const preReduced = withCases([
    { name: '预折减', kind: 'linear-add', factors: { 反应谱: 1.4, 反应谱Y: 1.19 }, responseSpectrumRule: 'srss-0.85' },
  ])
  assert.ok(ruleCodesOf(preReduced).includes('combination-response-spectrum-rule-factor-pair'))
})

test('B-09 IR 校验：组合规范类别枚举与文档层对齐（频遇合法、未知拒绝）', () => {
  const valid = mutable(validModel())
  valid.combinations = [
    { name: '频遇', kind: 'linear-add', category: 'frequent', factors: { 恒载: 1 } },
    { name: '未知类别', kind: 'linear-add', category: 'ultimate' as never, factors: { 恒载: 1 } },
  ]
  const codesOf = codes(validateAnalysisModel(valid, types()).issues)
  assert.ok(codesOf.includes('combination-category-unknown'), JSON.stringify(codesOf))
  assert.equal(
    validateAnalysisModel(
      { ...valid, combinations: valid.combinations.filter((item) => item.name === '频遇') },
      types(),
    ).issues.some((issue) => issue.code === 'combination-category-unknown'),
    false,
    'frequent 是合法类别，不能误报',
  )
})

test('组合的 factors 不是对象时报问题而不是抛 TypeError', () => {
  const model = foreign<AnalysisModel>({
    ...validModel(),
    combinations: [{ name: '坏组合', kind: 'linear-add', factors: null }],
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
    cases: [
      {
        ...linearCase('恒载'),
        // 断言在这里是安全的：本文件测的就是运行时坏数据，`ramp` 可能不是数组。
        elementLoads: [{ element: 1, components, ramp: ramp as readonly number[] }],
      },
      base.cases![1]!,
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

test('端部释放：i/j 端合法组合通过校验（12 个分量）', () => {
  const cases: readonly ElementReleases[] = [
    { i: ['rv', 'rw'] },
    { j: ['rv', 'rw'] },
    // 两端同时释放弯曲 = 标准两端铰接，允许
    { i: ['rv', 'rw'], j: ['rv', 'rw'] },
    // 单端释放任意分量（含全部 6 个）都合法；另一端不动就没有机构
    { i: ['du'] },
    { i: ['dv'] },
    { i: ['dw'] },
    { i: ['ru'] },
    { i: ['du', 'dv', 'dw', 'ru', 'rv', 'rw'] },
    // 同端内顺序不构成语义
    { i: ['rw', 'rv'] },
    { i: [] },
  ]
  for (const releases of cases) {
    const report = validateAnalysisModel(withReleases(releases), types())
    assert.equal(report.ok, true, `${JSON.stringify(releases)}: ${JSON.stringify(report.issues)}`)
  }
})

test('端部释放：未知自由度被拒绝（平动/转动共用同一张可用值表）', () => {
  const releases = foreign<ElementReleases>({ i: ['rz'] })
  const report = validateAnalysisModel(withReleases(releases), types())
  assert.equal(report.ok, false)
  assert.ok(codes(report.issues).includes('element-release-invalid'))
})

test('端部释放：同一端重复释放被拒绝', () => {
  const report = validateAnalysisModel(withReleases({ i: ['rv', 'rv'] }), types())
  assert.equal(report.ok, false)
  assert.ok(codes(report.issues).includes('element-release-duplicate'))
})

test('端部释放：两端同时释放同名平动/扭转 → 机构（element-release-mechanism）', () => {
  for (const dof of ['du', 'dv', 'dw', 'ru'] as const) {
    const report = validateAnalysisModel(withReleases({ i: [dof], j: [dof] }), types())
    assert.equal(report.ok, false, `${dof} 两端释放必须被拒绝`)
    const issue = report.issues.find((item) => item.code === 'element-release-mechanism')
    assert.ok(issue, `${dof}: 错误码不对 ${JSON.stringify(codes(report.issues))}`)
    // 可操作性：点名分量与原因（机构），并给出改法（只释放一端 / 拆节点）
    assert.match(issue.message, new RegExp(dof))
    assert.match(issue.message, /机构/)
    assert.match(issue.message, /一端|拆结点/)
  }
})

test('端部释放：两端同时释放弯曲（rv/rw）允许——不是机构', () => {
  for (const dof of ['rv', 'rw'] as const) {
    const report = validateAnalysisModel(withReleases({ i: [dof], j: [dof] }), types())
    assert.equal(report.ok, true, `${dof} 两端释放应允许: ${JSON.stringify(report.issues)}`)
  }
})

test('端部释放：单元类型不是 frame3d 时显式拒绝', () => {
  const registry = types()
  registry.register(SHELL4_ELEMENT_TYPE)
  const base = validModel()
  const model: AnalysisModel = {
    ...base,
    elements: [
      {
        id: 9,
        type: 'shell4',
        nodes: [1, 2, 4, 3],
        props: { thickness: 0.2 },
        releases: { i: ['rv'] },
      },
      ...base.elements,
    ],
  }
  const report = validateAnalysisModel(model, registry)
  assert.equal(report.ok, false)
  const issue = report.issues.find((item) => item.code === 'element-release-type-unsupported')
  assert.ok(issue, `错误码不对: ${JSON.stringify(codes(report.issues))}`)
  assert.match(issue.message, /frame3d/)
})

test('端部释放：模型没有转动自由度时被拒绝（消息说明 frame3d 每端 6 个）', () => {
  const report = validateAnalysisModel(withReleases({ i: ['rv'] }, 3), types())
  assert.equal(report.ok, false)
  const issue = report.issues.find((i) => i.code === 'element-release-dof-unavailable')
  assert.ok(issue, `错误码不对: ${JSON.stringify(codes(report.issues))}`)
  assert.match(issue.message, /dofs/)
  assert.match(issue.message, /frame3d 每端有 6 个/)
})

// ── 工况类型与参数（IR 层） ──────────────────────────────────

test('工况类型：没有工况（cases 缺省）时校验通过——空分析没有可校验的类型', () => {
  const report = validateAnalysisModel(
    { ...validModel(), cases: [], combinations: [] },
    types(),
  )
  assert.equal(report.ok, true, JSON.stringify(report.issues))
})

test('工况类型：linear-static / modal / buckling 的合法 spec 通过校验', () => {
  const cases: readonly AnalysisCase[] = [
    linearCase('恒载'),
    {
      name: '模态',
      type: 'modal',
      spec: { type: 'modal', numModes: 10, massSource: 'dead', method: 'eigen' },
    },
    {
      name: '屈曲',
      type: 'buckling',
      spec: { type: 'buckling', numModes: 10, referenceCase: '恒载' },
    },
  ]
  const report = validateAnalysisModel({ ...validModel(), cases, combinations: [] }, types())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
})

test('工况类型：未知类型报 error 并列出可用值（v4 类型在工况上）', () => {
  const model = foreign<AnalysisModel>({
    ...validModel(),
    cases: [foreign({ name: '坏工况', type: 'eigen', spec: {} })],
  })
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, false)
  const issue = report.issues.find((i) => i.code === 'case-type-unknown')
  assert.ok(issue, `错误码不对: ${JSON.stringify(codes(report.issues))}`)
  assert.match(issue.message, /linear-static/)
  assert.match(issue.message, /modal/)
})

test('工况类型：尚未实现的类型只报 warning，不阻断其余工况（ADR-0024 §2"失败不中断整批"）', () => {
  // 移动荷载在 CASE_TYPES 里，但内核与派生都没接；IR 允许表达它，
  // 执行时由编排层给 could-not-start + NOT_IMPLEMENTED。
  const model = foreign<AnalysisModel>({
    ...validModel(),
    // 基准模型的组合引用「恒载 / 活载」；换成单工况后必须清掉，否则报的是
    // 组合悬空（loadcase-missing），而不是"未实现类型只报 warning"。
    combinations: [],
    cases: [foreign({ name: '移动', type: 'moving-load', spec: { type: 'moving-load' } })],
  })
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, true, 'warning 不应让 ok 变成 false')
  const issue = report.issues.find((i) => i.code === 'case-type-unimplemented')
  assert.ok(issue, `错误码不对: ${JSON.stringify(codes(report.issues))}`)
  assert.equal(issue.severity, 'warning')
  assert.match(issue.message, /NOT_IMPLEMENTED/)
})

test('工况类型：spec.type 与 type 不一致报 error（判别联合会指错参数块）', () => {
  const model = foreign<AnalysisModel>({
    ...validModel(),
    cases: [foreign({ name: '错配', type: 'modal', spec: { type: 'linear-static' } })],
  })
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, false)
  assert.ok(
    codes(report.issues).includes('case-spec-type-mismatch'),
    JSON.stringify(codes(report.issues)),
  )
})

test('工况类型：response-spectrum 用未接通的具名谱 → 缺频谱参数报 error（不内置任何规范谱）', () => {
  // 接通 ≠ 什么都能算：具名谱需要谱函数注册表（P2 未落地）。派生阶段会显式拒绝，
  // IR 校验也必须报"缺谱数据"，而不能按 SRSS + 缺省谱编一条。
  const model = foreign<AnalysisModel>({
    ...validModel(),
    cases: [
      {
        name: '反应谱',
        type: 'response-spectrum',
        spec: {
          type: 'response-spectrum',
          modalCase: '模态',
          combination: 'srss',
          damping: 0.05,
          spectrum: { kind: 'reference', name: '未注册的谱' },
        },
      },
    ],
    combinations: [],
  })
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, false)
  const issue = report.issues.find((i) => i.code === 'analysis-options-response-spectrum-missing')
  assert.ok(issue, `错误码不对: ${JSON.stringify(codes(report.issues))}`)
  assert.match(issue.message, /SRSS/)
  assert.match(issue.message, /不内置任何规范谱/)
})

test('分析选项：模态 / 屈曲的 numModes 非正整数报 error', () => {
  for (const numModes of [0, -2, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    const model = foreign<AnalysisModel>({
      ...validModel(),
      cases: [
        foreign({
          name: '模态',
          type: 'modal',
          spec: { type: 'modal', numModes, massSource: 'dead', method: 'eigen' },
        }),
      ],
      combinations: [],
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
  const modal: AnalysisCase = {
    name: '模态',
    type: 'modal',
    spec: { type: 'modal', numModes: 3, massSource: 'dead', method: 'eigen' },
  }
  const buckling: AnalysisCase = {
    name: '屈曲',
    type: 'buckling',
    spec: { type: 'buckling', numModes: 3, referenceCase: '恒载' },
  }
  for (const [label, loadCase] of [
    ['modal', modal],
    ['buckling', buckling],
  ] as const) {
    const report = validateAnalysisModel(
      { ...validModel(), cases: [linearCase('恒载'), loadCase], combinations: [] },
      types(),
    )
    assert.equal(report.ok, true, `${label}: ${JSON.stringify(report.issues)}`)
  }
})

test('分析选项：error 与 warning 并存时 ok 仍为 false（error 优先）', () => {
  const model = foreign<AnalysisModel>({
    ...validModel(),
    cases: [foreign({ name: '移动', type: 'moving-load', spec: { type: 'moving-load' } })],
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

/**
 * 一个合法的反应谱模型（X 向一条谱，SRSS）。
 *
 * v4 把谱数据与组合方式搬进**工况的 `spec`**（ADR-0024 §1）；`overrides` 故意
 * 收 `unknown`，用来构造"外部 JSON / 手写 IR"那种类型检查覆盖不到的坏值。
 */
function responseSpectrumModel(overrides: {
  readonly combination?: unknown
  readonly damping?: unknown
  readonly directions?: unknown
  readonly spectrum?: unknown
  readonly modalCase?: unknown
  readonly maxModes?: unknown
  readonly targetMassRatio?: unknown
} = {}): AnalysisModel {
  return {
    ...validModel(),
    cases: [
      {
        name: '反应谱',
        type: 'response-spectrum',
        spec: {
          type: 'response-spectrum',
          modalCase: overrides.modalCase ?? '模态',
          combination: overrides.combination ?? 'srss',
          damping: overrides.damping ?? 0.05,
          // 注意顺序：v4 的谱来源判别式是 `kind: 'inline'`，必须放在
          // `validSpectrum()` 之后，否则会被它里面的 `kind: 'acceleration'` 覆盖，
          // 被当成"没有谱数据"。
          spectrum: overrides.spectrum ?? {
            ...validSpectrum(),
            kind: 'inline',
            valueKind: 'acceleration',
          },
          ...(overrides.directions === undefined ? {} : { directions: overrides.directions }),
          ...(overrides.maxModes === undefined ? {} : { maxModes: overrides.maxModes }),
          ...(overrides.targetMassRatio === undefined
            ? {}
            : { targetMassRatio: overrides.targetMassRatio }),
        },
      },
    ],
    combinations: [],
  } as unknown as AnalysisModel
}

test('反应谱校验：合法输入通过，且不误报 warning', () => {
  const report = validateAnalysisModel(responseSpectrumModel(), types())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
  assert.deepEqual(codes(report.issues), [])
})

test('反应谱校验：maxModes 缺省时沿用引用模态工况的 numModes，不误报阶数冲突', () => {
  const model = mutable(responseSpectrumModel())
  model.cases = [
    {
      name: '模态',
      type: 'modal',
      spec: { type: 'modal', numModes: 20, massSource: 'dead', method: 'eigen' },
    },
    ...(model.cases ?? []),
  ]
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
  assert.deepEqual(codes(report.issues), [])
})

test('反应谱校验：组合方法 / 谱数据 / 方向 / 阶数 / 目标比的坏值都报 error 且不抛异常', () => {
  const cases: readonly { readonly label: string; readonly value: AnalysisModel; readonly code: string }[] = [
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
      // 模型层（analysisOptionsOf）对坏条目原样透传，合法性由 IR 校验在此兜底。
      label: 'directions 含 null 条目',
      value: responseSpectrumModel({ directions: [null] }),
      code: 'analysis-options-response-spectrum-direction-invalid',
    },
    {
      label: 'directions 含非对象条目',
      value: responseSpectrumModel({ directions: [42] }),
      code: 'analysis-options-response-spectrum-direction-invalid',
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
      // v4：这两个是**谱的输入**（进 spec / 哈希），非法值必须报 error。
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
      label: 'factor 非有限',
      value: responseSpectrumModel({
        directions: [{ dir: 0, spectrum: validSpectrum(), factor: Number.NaN }],
      }),
      code: 'analysis-options-response-spectrum-factor-invalid',
    },
    {
      label: 'factor 为负（RSA 必须正幅值）',
      value: responseSpectrumModel({
        directions: [{ dir: 0, spectrum: validSpectrum(), factor: -1 }],
      }),
      code: 'analysis-options-response-spectrum-factor-negative',
    },
    {
      label: 'damping 越界（CQC 用得到）',
      value: responseSpectrumModel({ combination: 'cqc', damping: 1.5 }),
      code: 'analysis-options-response-spectrum-damping-invalid',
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

/* ────────────────────── 时程分析（time-history） ────────────────────── */

/** 时程工况的合法 spec 参数（坏值用 `unknown` 传入，模拟外部 JSON / 手写 IR）。 */
function timeHistorySpec(
  overrides: {
    readonly dt?: unknown
    readonly steps?: unknown
    readonly rayleigh?: unknown
  } = {},
): Record<string, unknown> {
  return {
    type: 'time-history',
    linearity: 'linear',
    method: 'direct',
    dt: overrides.dt ?? 0.01,
    steps: overrides.steps ?? 100,
    ...(overrides.rayleigh === undefined ? {} : { rayleigh: overrides.rayleigh }),
  }
}

/** 一个合法的时程模型：dofs=3 的门式刚架 + 一条带时间序列荷载的工况。 */
function timeHistoryModel(
  overrides: {
    readonly spec?: Record<string, unknown>
    readonly load?: Omit<LoadCase, 'name'>
  } = {},
): AnalysisModel {
  return {
    ...validModel(),
    // 基准模型带引用「恒载 / 活载」的组合；时程用例换成单工况后必须把它们清掉，
    // 否则报的是组合引用坏工况，而不是时程本身的问题。
    combinations: [],
    cases: [
      {
        name: '时程',
        type: 'time-history',
        // 断言说明：spec 的类型由 `time-history` 判别联合限定；这里按 `unknown`
        // 构造畸形值，只为驱动校验器的运行时守卫（它会逐字段报问题、不抛异常）。
        spec: (overrides.spec ?? timeHistorySpec()) as never,
        ...(overrides.load ?? { timeSeries: [{ node: 3, dof: 1, kind: 'const', a: -1000 }] }),
      },
    ],
  }
}

test('工况类型：time-history 带合法 spec 与时间序列荷载通过校验', () => {
  const report = validateAnalysisModel(timeHistoryModel(), types())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
})

test('时程参数：缺 dt / steps 报 error，消息说明缺什么', () => {
  const model = timeHistoryModel({
    spec: { type: 'time-history', linearity: 'linear', method: 'direct' },
  })
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, false)
  const dtIssue = report.issues.find((i) => i.code === 'analysis-options-time-history-dt-invalid')
  const stepsIssue = report.issues.find(
    (i) => i.code === 'analysis-options-time-history-steps-invalid',
  )
  assert.ok(dtIssue, JSON.stringify(codes(report.issues)))
  assert.ok(stepsIssue, JSON.stringify(codes(report.issues)))
  assert.equal(dtIssue.severity, undefined, '缺参数必须是 error，不是 warning')
  assert.match(dtIssue.message, /dt/)
  assert.match(stepsIssue.message, /steps/)
})

test('时程参数：dt 与 steps 非法各报 error', () => {
  for (const dt of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const report = validateAnalysisModel(timeHistoryModel({ spec: timeHistorySpec({ dt }) }), types())
    assert.equal(report.ok, false, `dt=${String(dt)} 不应通过`)
    assert.ok(
      codes(report.issues).includes('analysis-options-time-history-dt-invalid'),
      `dt=${String(dt)}: ${JSON.stringify(codes(report.issues))}`,
    )
  }
  for (const steps of [0, -3, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    const report = validateAnalysisModel(
      timeHistoryModel({ spec: timeHistorySpec({ steps }) }),
      types(),
    )
    assert.equal(report.ok, false, `steps=${String(steps)} 不应通过`)
    assert.ok(
      codes(report.issues).includes('analysis-options-time-history-steps-invalid'),
      `steps=${String(steps)}: ${JSON.stringify(codes(report.issues))}`,
    )
  }
})

test('时程参数：Rayleigh 系数为负 / NaN 报 error', () => {
  for (const rayleighMass of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const report = validateAnalysisModel(
      timeHistoryModel({ spec: timeHistorySpec({ rayleigh: [rayleighMass, 0] }) }),
      types(),
    )
    assert.equal(report.ok, false, `rayleighMass=${String(rayleighMass)} 不应通过`)
    assert.ok(codes(report.issues).includes('analysis-options-time-history-rayleigh-invalid'))
  }
})

/* ──────────────── 时程内存预算：3 × (steps + 1) × ndof × 8 B ──────────────── */

test('时程内存预算：超过 128 MB 报 warning（不阻断），文案给出估算与建议', () => {
  // dofs=3、4 结点 → ndof=12；500000 步 ≈ 3 × 500001 × 12 × 8 B ≈ 137 MB。
  const model = timeHistoryModel({ spec: timeHistorySpec({ steps: 500_000 }) })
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
  const model = timeHistoryModel({ spec: timeHistorySpec({ steps: 2_000_000 }) })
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

test('时间序列荷载：线性静力工况给了 timeSeries 只报 warning（不施加，但不阻断）', () => {
  const report = validateAnalysisModel(
    {
      ...validModel(),
      combinations: [],
      cases: [
        linearCase('恒载', { forces: [{ node: 3, dof: 1, value: -1000 }] }),
        linearCase('时程', { timeSeries: [{ node: 3, dof: 1, kind: 'const', a: -1000 }] }),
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
    load: {
      forces: [{ node: 3, dof: 1, value: -500 }],
      timeSeries: [{ node: 3, dof: 1, kind: 'const', a: -1000 }],
    },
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
    load: {
      elementLoads: [{ element: 1, components: [0, -1000, 0, 0, 0, 0] }],
      timeSeries: [{ node: 3, dof: 1, kind: 'const', a: -1000 }],
    },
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
    load: {
      gravity: 1,
      timeSeries: [{ node: 3, dof: 1, kind: 'const', a: -1000 }],
    },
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
    const model = foreign<AnalysisModel>(
      timeHistoryModel({ load: { timeSeries: [foreign(load)] } }),
    )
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
    load: {
      timeSeries: [
        { node: 3, dof: 1, kind: 'linear', a: 0, b: 100 },
        { node: 4, dof: 1, kind: 'trig', a: 500, b: 0.5, c: 0.25 },
      ],
    },
  })
  const report = validateAnalysisModel(model, types())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
})

test('时间序列荷载：畸形输入不抛异常，报问题并继续', () => {
  const notArray = foreign<AnalysisModel>({
    ...timeHistoryModel(),
    cases: [{ name: '时程', type: 'time-history', spec: timeHistorySpec(), timeSeries: 'const' }],
  })
  assert.doesNotThrow(() => validateAnalysisModel(notArray, types()))
  assert.ok(
    codes(validateAnalysisModel(notArray, types()).issues).includes('loadcase-timeseries-invalid'),
  )

  const nullEntry = foreign<AnalysisModel>({
    ...timeHistoryModel(),
    cases: [
      {
        name: '时程',
        type: 'time-history',
        spec: timeHistorySpec(),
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

/** 一条 nonlinear-static 工况的合法 spec（力控制 Newton 增量）。 */
function nonlinearStaticSpec(): Record<string, unknown> {
  return {
    type: 'nonlinear-static',
    numSteps: 10,
    tolerance: 1e-6,
    maxIterations: 20,
    loadApplication: 'full',
  }
}

/**
 * 一份合法的几何非线性静力模型（6 自由度、共旋单元、端部集中力）。
 *
 * 不用 `validModel()`：它带 `gravity: 1` 与小位移假设下的门架荷载，
 * 恰好会撞上"非线性静力不支持自重"这条规则，掩盖掉要测的那一条。
 */
function nonlinearModel(overrides: AnalysisOverrides = {}): AnalysisModel {
  return withLegacyOverrides({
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
    cases: [
      {
        name: '恒载',
        type: 'nonlinear-static',
        spec: nonlinearStaticSpec() as never,
        forces: [{ node: 2, dof: 2, value: -1000 }],
      },
    ],
  }, overrides)
}

/** 一份合法的 P-Δ 模型：线性 frame3d、端部集中力、无自重。 */
function pDeltaModel(overrides: AnalysisOverrides = {}): AnalysisModel {
  const base = nonlinearModel()
  return withLegacyOverrides({
    ...base,
    elements: base.elements.map((element) => ({
      ...element,
      type: 'frame3d',
      // types() 的 frame3d 声明 requiredProps: ['section']；这里补上，避免
      // 测试被无关的"缺属性"错误干扰。
      props: { ...element.props, section: '300×600' },
    })),
    cases: [
      {
        name: '恒载',
        type: 'nonlinear-static',
        spec: { ...nonlinearStaticSpec(), solution: 'p-delta' } as never,
        forces: [{ node: 2, dof: 2, value: -1000 }],
      },
    ],
  }, overrides)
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
  ]
  for (const [pDelta, code] of cases) {
    const report = validateAnalysisModel(pDeltaModel({ analysisOptions: { pDelta } }), types())
    assert.equal(report.ok, false, `${JSON.stringify(pDelta)} 不应通过`)
    assert.ok(
      codes(report.issues).includes(code),
      `${JSON.stringify(pDelta)}: ${JSON.stringify(codes(report.issues))}`,
    )
  }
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
        releases: { i: ['rv', 'rw'] },
      },
    ],
  })
  const withUdl = withLegacyOverrides(base, {
    loadCases: [
      {
        name: '恒载',
        elementLoads: [{ element: 1, components: [0, -1000, -2000, 0, 0, 0] }],
      },
    ],
  })
  const report = validateAnalysisModel(withUdl, types())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
  assert.ok(!codes(report.issues).includes('element-release-in-nonlinear'))
  assert.ok(!codes(report.issues).includes('loadcase-element-loads-in-nonlinear'))
})

test('几何非线性静力：工况 spec 缺省参数合法（用 DEFAULT_NONLINEAR），不报 error', () => {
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
  ]
  for (const [nonlinear, code] of cases) {
    const model = nonlinearModel({ analysisOptions: { nonlinear } })
    const report = validateAnalysisModel(model, corotationalTypes())
    assert.equal(report.ok, false, `${JSON.stringify(nonlinear)} 不应通过`)
    assert.ok(
      codes(report.issues).includes(code),
      `${JSON.stringify(nonlinear)}: ${JSON.stringify(codes(report.issues))}`,
    )
  }
})

test('几何非线性静力：合法的非线性参数通过校验', () => {
  const report = validateAnalysisModel(
    nonlinearModel({ analysisOptions: { nonlinear: { loadSteps: 20, maxIter: 80, tolerance: 1e-10 } } }),
    corotationalTypes(),
  )
  assert.equal(report.ok, true, JSON.stringify(report.issues))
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
        releases: { i: ['rw'] },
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
  // frame3d / 共旋单元声明局部 x/y/z（下标 0 / 1 / 2）；分布力矩 3/4/5
  // 仍没有内核入口，也不能由适配层折算成一致节点力。
  const model = nonlinearModel({
    loadCases: [
      { name: '恒载', elementLoads: [{ element: 1, components: [0, 0, 0, 0, 0, 1] }] },
    ],
  })
  const report = validateAnalysisModel(model, corotationalTypes())
  assert.equal(report.ok, false)
  assert.ok(
    codes(report.issues).includes('element-load-component-unsupported'),
    JSON.stringify(codes(report.issues)),
  )
  assert.match(
    report.issues.find((issue) => issue.code === 'element-load-component-unsupported')?.message ?? '',
    /下标 5/,
  )
})

test('几何非线性静力：共旋框架的轴向分量 0 允许进入适配层等效折算', () => {
  const model = nonlinearModel({
    loadCases: [
      { name: '恒载', elementLoads: [{ element: 1, components: [100, 0, 0, 0, 0, 0] }] },
    ],
  })
  const report = validateAnalysisModel(model, corotationalTypes())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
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
function nonlinearShellModel(overrides: AnalysisOverrides = {}): AnalysisModel {
  return withLegacyOverrides({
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
    cases: [
      {
        name: '面荷载',
        type: 'nonlinear-static',
        spec: nonlinearStaticSpec() as never,
        elementLoads: [{ element: 1, components: [0, 0, -1000] }],
      },
    ],
  }, overrides)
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
    withLegacyOverrides(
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
      },
      {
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
    ),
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
    releases: { j: ['rv', 'rw'] },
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
    releases: { j: ['rv', 'rw'] },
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

test('几何非线性静力：畸形输入不抛异常（工况缺字段 / 释放不是数组）', () => {
  const badCases = foreign<AnalysisModel>({
    ...nonlinearModel(),
    cases: [{ name: '恒载', type: 'nonlinear-static', spec: nonlinearStaticSpec() as never, gravity: 'self' }],
  })
  assert.doesNotThrow(() => validateAnalysisModel(badCases, corotationalTypes()))

  const badRelease = mutable(nonlinearModel())
  badRelease.elements[0] = foreign<AnalysisElement>({
    ...badRelease.elements[0],
    releases: { i: 'rv' },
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
function arcLengthModel(overrides: AnalysisOverrides = {}): AnalysisModel {
  const base = nonlinearModel()
  const first = base.cases![0]!
  return withLegacyOverrides(
    {
      ...base,
      cases: [
        {
          ...first,
          spec: { ...nonlinearStaticSpec(), solution: 'arc-length' } as never,
        },
      ],
    },
    overrides,
  )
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
      arcLengthModel({ analysisOptions: { arcLength: settings } }),
      corotationalTypes(),
    )
    assert.equal(report.ok, false, `arcLength=${JSON.stringify(settings)} 必须报 error`)
    assert.ok(
      codes(report.issues).includes(expected),
      `arcLength=${JSON.stringify(settings)} 应报 ${expected}：${codes(report.issues).join(', ')}`,
    )
  }
})

test('弧长法：合法的四项参数通过校验；整块缺省用 DEFAULT_ARCLENGTH', () => {
  const legal = validateAnalysisModel(
    arcLengthModel({
      analysisOptions: { arcLength: { maxSteps: 150, maxIter: 40, tolerance: 1e-10, psi: 0.05 } },
    }),
    corotationalTypes(),
  )
  assert.equal(legal.ok, true, JSON.stringify(legal.issues))

  // 整块缺省 = 用 DEFAULT_ARCLENGTH；这一条与"显式抄一遍缺省值"必须同样合法。
  const withoutBlock = validateAnalysisModel(nonlinearModel(), corotationalTypes())
  assert.equal(withoutBlock.ok, true, JSON.stringify(withoutBlock.issues))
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
  model.elements[0] = { ...model.elements[0]!, releases: { i: ['rv'] } }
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

test('弧长法：畸形输入不抛异常（工况缺字段 / arcLength 是数组）', () => {
  assert.doesNotThrow(() =>
    validateAnalysisModel(
      foreign<AnalysisModel>({
        ...arcLengthModel(),
        cases: [{ name: '恒载', type: 'nonlinear-static', spec: nonlinearStaticSpec() as never, gravity: 'self' }],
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

/** 一个按类型构造的 IR 工况（温度用例只关心"声明的分析类型"这一件事）。 */
function caseOfType(
  type:
    | 'linear-static'
    | 'nonlinear-static'
    | 'arc-length'
    | 'p-delta'
    | 'modal'
    | 'buckling'
    | 'time-history',
  name = '恒载',
): AnalysisCase {
  switch (type) {
    case 'linear-static':
      return { name, type, spec: { type } }
    case 'modal':
      return { name, type, spec: { type, numModes: 10, massSource: 'dead', method: 'eigen' } }
    case 'buckling':
      return { name, type, spec: { type, numModes: 10, referenceCase: '活载' } }
    case 'time-history':
      return {
        name,
        type,
        spec: { type, linearity: 'linear', method: 'direct', dt: 0.01, steps: 10 },
      }
    case 'nonlinear-static':
      return { name, type, spec: nonlinearStaticSpec() as never }
    case 'arc-length':
      return {
        name,
        type: 'nonlinear-static',
        spec: { ...nonlinearStaticSpec(), solution: 'arc-length' } as never,
      }
    case 'p-delta':
      return {
        name,
        type: 'nonlinear-static',
        spec: { ...nonlinearStaticSpec(), solution: 'p-delta' } as never,
      }
  }
}

/** 在「恒载」里挂温度荷载；分析类型按 v4 写在工况上（ADR-0024 §1）。 */
function withTemperature(
  entries: readonly unknown[],
  options: { readonly analysis?: Parameters<typeof caseOfType>[0]; readonly dofs?: number } = {},
): AnalysisModel {
  const base = validModel()
  const analysis = options.analysis ?? 'linear-static'
  return {
    ...base,
    ...(options.dofs === undefined ? {} : { dofs: options.dofs }),
    cases: [
      { ...caseOfType(analysis), temperatureLoads: entries as never },
      linearCase('活载', { forces: [{ node: 4, dof: 1, value: -500 }] }),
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

test('IR 温度荷载：双 α（alphaAxial / alphaBending）合法，允许 0（该分量无热应变）', () => {
  const issues = validateAnalysisModel(
    withTemperature([
      {
        element: 1,
        dtUniform: 15,
        dtGradient: 10,
        alpha: 1e-5,
        alphaAxial: 1e-5,
        alphaBending: 1.2e-5,
        sectionDepth: 0.6,
      },
      // 只有梯度、轴向 α = 0：均匀项没有热应变，适配层会跳过它。
      { element: 2, dtUniform: 0, dtGradient: 10, alpha: 1e-5, alphaAxial: 0, sectionDepth: 0.6 },
    ]),
  ).issues
  assert.equal(
    issues.some((issue) => issue.code.startsWith('temperature-')),
    false,
    `双 α 合法值不应报温度问题，实际：${codes(issues).join(', ')}`,
  )
})

test('IR 温度荷载：双 α 负值 / 非有限 → error（0 合法，负值与 NaN 不合法）', () => {
  const issues = validateAnalysisModel(
    withTemperature([
      { element: 1, dtUniform: 20, alpha: 1e-5, alphaAxial: -1e-5 },
      { element: 2, dtUniform: 20, alpha: 1e-5, alphaBending: Number.NaN },
      { element: 3, dtUniform: 20, alpha: 1e-5, alphaBending: Number.POSITIVE_INFINITY },
    ]),
  ).issues
  const invalid = issues.filter((issue) => issue.code === 'temperature-alpha-invalid')
  assert.equal(invalid.length, 3, `三项双 α 非法值各报一条，实际：${codes(issues).join(', ')}`)
  assert.match(invalid[0]?.message ?? '', /alphaAxial/)
  assert.match(invalid[1]?.message ?? '', /alphaBending/)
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
    cases: [
      {
        ...caseOfType('linear-static'),
        temperatureLoads: [
          { element: 5, dtUniform: 10, dtGradient: 5, alpha: 1e-5, sectionDepth: 0.2 },
        ],
      },
      linearCase('活载', { forces: [{ node: 4, dof: 1, value: -500 }] }),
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
  for (const analysis of ['modal', 'buckling', 'nonlinear-static', 'arc-length', 'time-history'] as const) {
    const issues = validateAnalysisModel(
      withTemperature([{ element: 1, dtUniform: 20, alpha: 1e-5 }], { analysis }),
    ).issues
    assert.ok(
      issues.some((issue) => issue.code === 'temperature-analysis-unsupported'),
      `${analysis} 必须显式拒绝温度，实际：${codes(issues).join(', ')}`,
    )
  }
})

test('IR 温度荷载：p-delta 是支持路径（线性 frame3d + 几何刚度）', () => {
  const issues = validateAnalysisModel(
    withTemperature([{ element: 1, dtUniform: 20, alpha: 1e-5 }], {
      analysis: 'p-delta',
      dofs: 6,
    }),
  ).issues
  assert.equal(
    issues.some((issue) => issue.code === 'temperature-analysis-unsupported'),
    false,
  )
})

/** 在「恒载」里挂初始应变；分析类型按 v4 写在工况上。 */
function withInitialStrain(
  entries: readonly unknown[],
  options: { readonly analysis?: Parameters<typeof caseOfType>[0]; readonly dofs?: number } = {},
): AnalysisModel {
  const base = validModel()
  const analysis = options.analysis ?? 'linear-static'
  return {
    ...base,
    ...(options.dofs === undefined ? {} : { dofs: options.dofs }),
    cases: [
      { ...caseOfType(analysis), initialStrainLoads: entries as never },
      linearCase('活载', { forces: [{ node: 4, dof: 1, value: -500 }] }),
    ],
  }
}

test('IR 初始应变：frame3d 均匀 ε0 合法（负值 = 预张）', () => {
  const issues = validateAnalysisModel(
    withInitialStrain([{ element: 1, eps0: -5e-4 }]),
  ).issues
  assert.equal(
    issues.some((issue) => issue.code.startsWith('initial-strain-')),
    false,
    `不应有初始应变问题，实际：${codes(issues).join(', ')}`,
  )
})

test('IR 初始应变：同一单元重复 → error（内核 setElementInitialStrain 是覆盖语义）', () => {
  const issue = validateAnalysisModel(
    withInitialStrain([
      { element: 1, eps0: -1e-4 },
      { element: 1, eps0: -2e-4 },
    ]),
  ).issues.find((candidate) => candidate.code === 'initial-strain-load-duplicate')
  assert.match(issue?.message ?? '', /覆盖/)
})

test('IR 初始应变：不存在的单元 / 非 frame3d 单元 → error', () => {
  const missing = validateAnalysisModel(withInitialStrain([{ element: 99, eps0: -1e-4 }])).issues
  assert.ok(missing.some((issue) => issue.code === 'element-missing'))

  const base = withInitialStrain([{ element: 1, eps0: -1e-4 }])
  const linkTyped: AnalysisModel = {
    ...base,
    elements: [
      { id: 1, type: 'link', nodes: [1, 2], props: {} },
      ...base.elements.slice(1),
    ],
  }
  const issues = validateAnalysisModel(linkTyped).issues
  assert.ok(issues.some((issue) => issue.code === 'initial-strain-element-unsupported'))
})

test('IR 初始应变：eps0 非有限 / 0 → error', () => {
  const issues = validateAnalysisModel(
    withInitialStrain([
      { element: 1, eps0: Number.NaN },
      { element: 2, eps0: 0 },
    ]),
  ).issues
  assert.ok(issues.some((issue) => issue.code === 'initial-strain-eps0-invalid'))
  assert.ok(issues.some((issue) => issue.code === 'initial-strain-empty'))
})

test('IR 初始应变：非线性 / 模态 / 屈曲 / 时程路径 → error；linear / p-delta 允许', () => {
  for (const analysis of ['modal', 'buckling', 'nonlinear-static', 'arc-length', 'time-history'] as const) {
    const issues = validateAnalysisModel(
      withInitialStrain([{ element: 1, eps0: -1e-4 }], { analysis }),
    ).issues
    assert.ok(
      issues.some((issue) => issue.code === 'initial-strain-analysis-unsupported'),
      `${analysis} 必须显式拒绝初始应变，实际：${codes(issues).join(', ')}`,
    )
  }
  for (const analysis of ['linear-static', 'p-delta'] as const) {
    const issues = validateAnalysisModel(
      withInitialStrain([{ element: 1, eps0: -1e-4 }], { analysis, dofs: 6 }),
    ).issues
    assert.equal(
      issues.some((issue) => issue.code === 'initial-strain-analysis-unsupported'),
      false,
      `${analysis} 是支持路径`,
    )
  }
})

test('IR 初始应变：与温度并存互不覆盖，无 duplicate/empty', () => {
  const base = validModel()
  const model: AnalysisModel = {
    ...base,
    cases: [
      {
        ...caseOfType('linear-static'),
        temperatureLoads: [{ element: 1, dtUniform: 20, alpha: 1.2e-5 }],
        initialStrainLoads: [{ element: 1, eps0: -5e-4 }],
      },
      linearCase('活载', { forces: [{ node: 4, dof: 1, value: -500 }] }),
    ],
  }
  const issues = validateAnalysisModel(model).issues
  assert.equal(
    issues.some((issue) => issue.code.startsWith('initial-strain-') || issue.code.startsWith('temperature-')),
    false,
    `温度与应变可共存，实际：${codes(issues).join(', ')}`,
  )
})

test('IR 初始应变：畸形输入（非数组 / 非对象 / 坏 id）→ 报问题而不是抛 TypeError', () => {
  let issues: readonly { code: string }[] = []
  assert.doesNotThrow(() => {
    issues = validateAnalysisModel(
      foreign<AnalysisModel>({
        ...validModel(),
        cases: [
          { ...caseOfType('linear-static'), initialStrainLoads: { element: 1 } },
          linearCase('活载', { forces: [{ node: 4, dof: 1, value: -500 }] }),
        ],
      }),
    ).issues
  })
  assert.ok(issues.some((issue) => issue.code === 'initial-strain-loads-invalid'))

  assert.doesNotThrow(() => {
    issues = validateAnalysisModel(
      withInitialStrain([null, 5, { element: 'one', eps0: -1e-4 }]),
    ).issues
  })
  assert.ok(issues.some((issue) => issue.code === 'initial-strain-load-invalid'))
})

test('IR 温度荷载：畸形输入（非数组 / 非对象 / 坏 id）→ 报问题而不是抛 TypeError', () => {
  let issues: readonly { code: string }[] = []
  assert.doesNotThrow(() => {
    issues = validateAnalysisModel(
      foreign<AnalysisModel>({
        ...validModel(),
        cases: [
          { ...caseOfType('linear-static'), temperatureLoads: { element: 1 } },
          linearCase('活载', { forces: [{ node: 4, dof: 1, value: -500 }] }),
        ],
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

/* ────────────────────── 强制节点位移（IR 层） ────────────────────── */

/** 在「恒载」里挂工况级强制位移；默认 3 自由度（validModel 的 dofs）。 */
function withPrescribed(
  entries: readonly unknown[],
  options: { readonly analysis?: Parameters<typeof caseOfType>[0]; readonly dofs?: number } = {},
): AnalysisModel {
  const base = validModel()
  const analysis = options.analysis ?? 'linear-static'
  return {
    ...base,
    ...(options.dofs === undefined ? {} : { dofs: options.dofs }),
    cases: [
      { ...caseOfType(analysis), prescribedDisplacements: entries as never },
      linearCase('活载', { forces: [{ node: 4, dof: 1, value: -500 }] }),
    ],
  }
}

/** 在一条**面单元**工况上挂面内初始应变；分析类型按 v4 写在工况上。 */
function withInitialStrain2D(
  entries: readonly unknown[],
  options: {
    readonly analysis?: Parameters<typeof caseOfType>[0]
    readonly elementType?: string
  } = {},
): AnalysisModel {
  const base = validModel()
  const analysis = options.analysis ?? 'linear-static'
  return {
    ...base,
    dofs: 6,
    elements: [
      {
        id: 1,
        type: options.elementType ?? 'membrane4',
        nodes: [1, 2, 4, 3],
        props: { E: 2e11, nu: 0.3, thickness: 0.1, density: 7850 },
      },
    ],
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b111111 },
      { node: 4, fixed: 0b111111 },
      { node: 3, fixed: 0b111111 },
    ],
    cases: [
      { ...caseOfType(analysis), initialStrain2DLoads: entries as never },
      linearCase('活载', { forces: [{ node: 4, dof: 1, value: -500 }] }),
    ],
  }
}

test('IR 面内初始应变：shell / membrane 四种单元合法，纯弯板显式拒绝', () => {
  for (const type of ['shell4', 'shell3', 'membrane4', 'membrane3'] as const) {
    const issues = validateAnalysisModel(
      withInitialStrain2D([{ element: 1, ex: 1e-3, ey: -2e-4, gxy: 0 }], {
        elementType: type,
      }),
    ).issues
    assert.equal(
      issues.some((issue) => issue.code.startsWith('initial-strain-2d-')),
      false,
      `${type} 应接受面内初始应变，实际：${codes(issues).join(', ')}`,
    )
  }
  for (const type of ['plate4', 'plate3'] as const) {
    const issue = validateAnalysisModel(
      withInitialStrain2D([{ element: 1, ex: 1e-3, ey: 0, gxy: 0 }], { elementType: type }),
    ).issues.find((candidate) => candidate.code === 'initial-strain-2d-element-unsupported')
    assert.match(issue?.message ?? '', /纯弯板/, `${type} 的拒绝理由必须点名纯弯板`)
  }
  // 共旋壳 / 膜没有本入口。
  for (const type of ['shell4-corotational', 'membrane4-corotational'] as const) {
    const issues = validateAnalysisModel(
      withInitialStrain2D([{ element: 1, ex: 1e-3, ey: 0, gxy: 0 }], { elementType: type }),
    ).issues
    assert.ok(
      issues.some((issue) => issue.code === 'initial-strain-2d-element-unsupported'),
      `${type} 必须显式拒绝`,
    )
  }
})

test('IR 面内初始应变：重复 / 分量非有限 / 全零 / 坏 id → 各自可操作 error', () => {
  const duplicate = validateAnalysisModel(
    withInitialStrain2D([
      { element: 1, ex: 1e-3, ey: 0, gxy: 0 },
      { element: 1, ex: 1e-3, ey: 0, gxy: 0 },
    ]),
  ).issues
  assert.match(
    duplicate.find((issue) => issue.code === 'initial-strain-2d-load-duplicate')?.message ?? '',
    /覆盖/,
  )

  const invalid = validateAnalysisModel(
    withInitialStrain2D([
      { element: 1, ex: Number.NaN, ey: 0, gxy: 0 },
      { element: 1, ex: 0, ey: 0, gxy: 0 },
      { element: 99, ex: 1e-3, ey: 0, gxy: 0 },
    ]),
  ).issues
  assert.ok(invalid.some((issue) => issue.code === 'initial-strain-2d-component-invalid'))
  assert.ok(invalid.some((issue) => issue.code === 'initial-strain-2d-empty'))
  assert.ok(invalid.some((issue) => issue.code === 'element-missing'))
})

test('IR 面内初始应变：非线性 / 模态 / 屈曲 / 时程路径 → error；linear / p-delta 允许', () => {
  for (const analysis of [
    'modal',
    'buckling',
    'nonlinear-static',
    'arc-length',
    'time-history',
  ] as const) {
    const issues = validateAnalysisModel(
      withInitialStrain2D([{ element: 1, ex: 1e-3, ey: 0, gxy: 0 }], { analysis }),
    ).issues
    assert.ok(
      issues.some((issue) => issue.code === 'initial-strain-2d-analysis-unsupported'),
      `${analysis} 必须显式拒绝面内初始应变，实际：${codes(issues).join(', ')}`,
    )
  }
  for (const analysis of ['linear-static', 'p-delta'] as const) {
    const issues = validateAnalysisModel(
      withInitialStrain2D([{ element: 1, ex: 1e-3, ey: 0, gxy: 0 }], { analysis }),
    ).issues
    assert.equal(
      issues.some((issue) => issue.code === 'initial-strain-2d-analysis-unsupported'),
      false,
      `${analysis} 是支持路径`,
    )
  }
})

test('IR 面内初始应变：畸形输入（非数组 / 非对象 / 坏 id）→ 报问题而不是抛 TypeError', () => {
  for (const raw of [null, 'x', { element: 1 }, [null], [{ element: 'a' }]] as const) {
    const model = withInitialStrain2D([raw] as readonly unknown[])
    assert.doesNotThrow(() => validateAnalysisModel(model), `畸形输入 ${JSON.stringify(raw)}`)
    const issues = validateAnalysisModel(model).issues
    assert.ok(
      issues.some((issue) => issue.code.startsWith('initial-strain-2d-')),
      `畸形输入 ${JSON.stringify(raw)} 必须报问题`,
    )
  }
})

test('IR 强制位移：linear-static / p-delta 合法（长度 = dofs、全部有限）', () => {
  for (const analysis of ['linear-static', 'p-delta'] as const) {
    const issues = validateAnalysisModel(
      withPrescribed([{ node: 3, values: [0.01, 0, -0.002] }], { analysis }),
    ).issues
    assert.equal(
      issues.some((issue) => issue.code.startsWith('prescribed-displacement-')),
      false,
      `${analysis} 的合法强制位移不应报问题，实际：${codes(issues).join(', ')}`,
    )
  }
})

test('IR 强制位移：模态 / 屈曲 / 时程 / 非线性 → 显式 error（不静默忽略）', () => {
  for (const analysis of ['modal', 'buckling', 'time-history', 'nonlinear-static', 'arc-length'] as const) {
    const issues = validateAnalysisModel(
      withPrescribed([{ node: 3, values: [0.01, 0, 0] }], { analysis }),
    ).issues
    assert.ok(
      issues.some((issue) => issue.code === 'prescribed-displacement-analysis-unsupported'),
      `${analysis} 应拒绝强制位移，实际：${codes(issues).join(', ')}`,
    )
  }
})

test('IR 强制位移：长度 / 非有限 / 全零 / 缺结点 / 弹簧冲突 → 各自可操作 error', () => {
  const lengthIssues = validateAnalysisModel(
    withPrescribed([{ node: 3, values: [0.01, 0, 0, 0.001, 0, 0] }]),
  ).issues
  const lengthIssue = lengthIssues.find(
    (issue) => issue.code === 'prescribed-displacement-length',
  )
  assert.ok(lengthIssue, '缺长度错误码')
  assert.match(lengthIssue?.message ?? '', /3 个自由度/)

  const invalidValue = validateAnalysisModel(
    withPrescribed([{ node: 3, values: [0.01, Number.NaN, 0] }]),
  ).issues.find((issue) => issue.code === 'prescribed-displacement-value-invalid')
  assert.ok(invalidValue, '缺非有限分量错误码')

  const empty = validateAnalysisModel(
    withPrescribed([{ node: 3, values: [0, 0, 0] }]),
  ).issues.find((issue) => issue.code === 'prescribed-displacement-empty')
  assert.ok(empty, '缺全零错误码')

  const missing = validateAnalysisModel(
    withPrescribed([{ node: 999, values: [0.01, 0, 0] }]),
  ).issues.find((issue) => issue.code === 'node-missing')
  assert.ok(missing, '缺结点不存在错误码')

  // 同一自由度非零弹簧 + 强制位移 → 物理矛盾（内核会报 INVALID_MODEL）。
  const base = validModel()
  const springConflict = validateAnalysisModel({
    ...base,
    restraints: [
      ...(base.restraints ?? []),
      { node: 3, fixed: 0, springs: [0, 1000, 0] },
    ],
    cases: [
      {
        ...caseOfType('linear-static'),
        prescribedDisplacements: [{ node: 3, values: [0, 0.01, 0] }],
      },
      linearCase('活载', { forces: [{ node: 4, dof: 1, value: -500 }] }),
    ],
  }).issues.filter((issue) => issue.code === 'prescribed-displacement-springs-conflict')
  assert.equal(springConflict.length, 1)
  assert.match(springConflict[0]?.message ?? '', /弹簧/)
})

test('IR 强制位移：多条同 (结点, 自由度) 不判重（按自由度累加），畸形输入不抛 TypeError', () => {
  const allowed = validateAnalysisModel(
    withPrescribed([
      { node: 3, values: [0.01, 0, 0] },
      { node: 3, values: [0.005, 0, 0] },
    ]),
  ).issues
  assert.equal(
    allowed.some((issue) => issue.code.includes('duplicate')),
    false,
    '强制位移的重复应由适配层累加，IR 校验不判重',
  )

  let issues: readonly { code: string }[] = []
  assert.doesNotThrow(() => {
    issues = validateAnalysisModel(
      foreign<AnalysisModel>({
        ...validModel(),
        cases: [
          { ...caseOfType('linear-static'), prescribedDisplacements: { node: 3 } },
          linearCase('活载', { forces: [{ node: 4, dof: 1, value: -500 }] }),
        ],
      }),
    ).issues
  })
  assert.ok(issues.some((issue) => issue.code === 'prescribed-displacements-invalid'))

  assert.doesNotThrow(() => {
    issues = validateAnalysisModel(
      withPrescribed([null, 5, { node: 'three', values: [0.01] }]),
    ).issues
  })
  assert.ok(issues.some((issue) => issue.code === 'prescribed-displacement-invalid'))
})

/* ───────────────────── IR 质量源（派生产出 / 手写 IR）───────────────────── */

function modalWithMassSource(massSource: unknown): AnalysisModel {
  return {
    ...validModel(),
    dofs: 6,
    cases: [
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 3, massSourceName: '设备', method: 'eigen' },
        // 运行时坏输入：类型断言只为构造坏 IR。
        massSource: massSource as never,
      },
    ],
  }
}

test('IR 质量源：合法 selfWeight + 6 分量节点质量不报问题', () => {
  const report = validateAnalysisModel(
    modalWithMassSource({
      selfWeight: false,
      nodalMasses: [{ node: 2, values: [1000, 1000, 1000, 0, 0, 0] }],
    }),
    types(),
  )
  assert.equal(report.issues.filter((issue) => issue.code.startsWith('masssource')).length, 0)
})

test('IR 质量源：结点不存在 / 分量负数 / 6 分量个数不对 → 各自可操作 error', () => {
  const missingNode = validateAnalysisModel(
    modalWithMassSource({
      selfWeight: true,
      nodalMasses: [{ node: 999, values: [1, 0, 0, 0, 0, 0] }],
    }),
    types(),
  )
  assert.ok(missingNode.issues.some((issue) => issue.code === 'masssource-node-missing'))

  const negative = validateAnalysisModel(
    modalWithMassSource({
      selfWeight: true,
      nodalMasses: [{ node: 2, values: [1, -1, 0, 0, 0, 0] }],
    }),
    types(),
  )
  assert.ok(negative.issues.some((issue) => issue.code === 'masssource-values-invalid'))

  const wrongLength = validateAnalysisModel(
    modalWithMassSource({
      selfWeight: true,
      nodalMasses: [{ node: 2, values: [1, 0, 0] }],
    }),
    types(),
  )
  assert.ok(wrongLength.issues.some((issue) => issue.code === 'masssource-values-invalid'))
})

test('IR 质量源：selfWeight=false 且没有质量 → error；3 自由度给转动 → error', () => {
  const empty = validateAnalysisModel(
    modalWithMassSource({ selfWeight: false, nodalMasses: [] }),
    types(),
  )
  assert.ok(empty.issues.some((issue) => issue.code === 'masssource-empty'))

  const rotationModel = modalWithMassSource({
    selfWeight: true,
    nodalMasses: [{ node: 2, values: [0, 0, 0, 5, 0, 0] }],
  })
  const rotation = validateAnalysisModel({ ...rotationModel, dofs: 3 }, types())
  assert.ok(rotation.issues.some((issue) => issue.code === 'masssource-rotation-unsupported'))
})

test('IR 质量源：静力 / 屈曲工况带 massSource → warning（不参与求解，但不静默）', () => {
  const model = validModel()
  const report = validateAnalysisModel(
    {
      ...model,
      cases: [
        {
          ...linearCase('恒载'),
          massSource: { selfWeight: true, nodalMasses: [] },
        },
      ],
    },
    types(),
  )
  const issue = report.issues.find((candidate) => candidate.code === 'masssource-not-applicable')
  assert.equal(issue?.severity, 'warning')
})

test('IR 结点附加质量：合法 6 分量不报问题；坏分量 / 全零 / 3 自由度转动各自报错', () => {
  const base = validModel()
  const withMass = (mass: unknown, dofs = 6): AnalysisModel => ({
    ...base,
    dofs,
    nodes: base.nodes.map((node) =>
      node.id === 2 ? { ...node, mass: mass as never } : node,
    ),
  })
  const valid = validateAnalysisModel(withMass([1000, 0, 0, 0, 5, 0]), types())
  assert.equal(valid.issues.some((issue) => issue.code.startsWith('node-mass-')), false)

  const negative = validateAnalysisModel(withMass([1, -1, 0, 0, 0, 0]), types())
  assert.ok(negative.issues.some((issue) => issue.code === 'joint-mass-invalid'))
  const zero = validateAnalysisModel(withMass([0, 0, 0, 0, 0, 0]), types())
  assert.ok(zero.issues.some((issue) => issue.code === 'joint-mass-zero'))
  const rotation = validateAnalysisModel(withMass([0, 0, 0, 5, 0, 0], 3), types())
  assert.ok(rotation.issues.some((issue) => issue.code === 'node-mass-rotation-unsupported'))
})

test('IR 质量源：selfWeight=false 时结点属性 mass 可避免 masssource-empty', () => {
  const base = validModel()
  const model: AnalysisModel = {
    ...base,
    dofs: 6,
    nodes: base.nodes.map((node) =>
      node.id === 2 ? { ...node, mass: [1000, 0, 0, 0, 0, 0] as const } : node,
    ),
    cases: [
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 3, massSourceName: '设备', method: 'eigen' },
        massSource: { selfWeight: false, nodalMasses: [] },
      },
    ],
  }
  assert.equal(
    validateAnalysisModel(model, types()).issues.some((issue) => issue.code === 'masssource-empty'),
    false,
  )
})

/* ─────────────────── 结点局部坐标系（IR / ADR-0057）─────────────────── */

/** R45 基：绕全局 Z 转 45° 的右手单位正交基。 */
function r45Axes() {
  return {
    x: [Math.SQRT1_2, Math.SQRT1_2, 0],
    y: [-Math.SQRT1_2, Math.SQRT1_2, 0],
    z: [0, 0, 1],
  } as const
}

function withNodeAxes(nodeAxes: readonly unknown[]): AnalysisModel {
  return { ...validModel(), nodeAxes: nodeAxes as NonNullable<AnalysisModel['nodeAxes']> }
}

test('IR nodeAxes：合法的结点局部基不报 node-axes-*', () => {
  const report = validateAnalysisModel(withNodeAxes([{ node: 1, axes: r45Axes() }]), types())
  assert.deepEqual(
    report.issues.filter((issue) => issue.code.startsWith('node-axes-')).map((issue) => issue.code),
    [],
  )
})

test('IR nodeAxes：形状错 / 结点不存在 / 同一 node 重复 → 各自可操作错误码', () => {
  const malformed = withNodeAxes([{ node: 1, axes: { x: [1, 0], y: [0, 1, 0], z: [0, 0, 1] } }])
  assert.ok(codes(validateAnalysisModel(malformed, types()).issues).includes('node-axes-invalid'))

  const dangling = withNodeAxes([{ node: 99, axes: r45Axes() }])
  const missing = validateAnalysisModel(dangling, types()).issues.find(
    (issue) => issue.code === 'node-axes-node-missing',
  )
  assert.ok(missing, '结点不存在的 nodeAxes 必须报 node-axes-node-missing')
  assert.equal(missing.subject, 99)

  const duplicate = withNodeAxes([
    { node: 1, axes: r45Axes() },
    { node: 1, axes: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } },
  ])
  assert.ok(codes(validateAnalysisModel(duplicate, types()).issues).includes('node-axes-duplicate'))
})

test('IR nodeAxes：非单位 / 非正交 / 左手 → 三个几何错误码（与文档层同容差）', () => {
  const axes = r45Axes()
  const scaled = { ...axes, x: [axes.x[0] * (1 + 1e-6), axes.x[1] * (1 + 1e-6), axes.x[2]] }
  const notUnit = validateAnalysisModel(withNodeAxes([{ node: 1, axes: scaled }]), types())
  assert.ok(codes(notUnit.issues).includes('node-axes-not-unit'))

  const skewed = { ...axes, y: [0, 1, 0] }
  const notOrthogonal = validateAnalysisModel(withNodeAxes([{ node: 1, axes: skewed }]), types())
  assert.ok(codes(notOrthogonal.issues).includes('node-axes-not-orthogonal'))
  assert.equal(codes(notOrthogonal.issues).includes('node-axes-not-unit'), false)

  const leftHanded = { ...axes, y: [Math.SQRT1_2, -Math.SQRT1_2, 0] }
  const left = validateAnalysisModel(withNodeAxes([{ node: 1, axes: leftHanded }]), types())
  assert.ok(codes(left.issues).includes('node-axes-left-handed'))
  assert.equal(codes(left.issues).includes('node-axes-not-orthogonal'), false)
})

/* ─────────────── B-06 模态收敛参数（IR / analysisOptions） ─────────────── */

test('分析选项：模态收敛参数非法逐项报 error（tolerance / maxIter / subspaceExtra）', () => {
  const badCases: readonly [Record<string, unknown>, string][] = [
    [{ tolerance: 0 }, 'analysis-options-modal-tolerance-invalid'],
    [{ tolerance: -1e-8 }, 'analysis-options-modal-tolerance-invalid'],
    [{ tolerance: Number.NaN }, 'analysis-options-modal-tolerance-invalid'],
    [{ tolerance: Number.POSITIVE_INFINITY }, 'analysis-options-modal-tolerance-invalid'],
    [{ maxIter: 0 }, 'analysis-options-modal-max-iter-invalid'],
    [{ maxIter: 1.5 }, 'analysis-options-modal-max-iter-invalid'],
    [{ maxIter: 10_001 }, 'analysis-options-modal-max-iter-invalid'],
    [{ subspaceExtra: -1 }, 'analysis-options-modal-subspace-extra-invalid'],
    [{ subspaceExtra: 1.5 }, 'analysis-options-modal-subspace-extra-invalid'],
    [{ subspaceExtra: 1_001 }, 'analysis-options-modal-subspace-extra-invalid'],
  ]
  for (const [options, expectedCode] of badCases) {
    const model = foreign<AnalysisModel>({
      ...validModel(),
      cases: [
        foreign({
          name: '模态',
          type: 'modal',
          spec: { type: 'modal', numModes: 3, method: 'eigen', ...options },
        }),
      ],
      combinations: [],
    })
    const report = validateAnalysisModel(model, types())
    assert.equal(report.ok, false, `${JSON.stringify(options)} 不应通过`)
    assert.ok(
      codes(report.issues).includes(expectedCode),
      `${JSON.stringify(options)}: ${JSON.stringify(codes(report.issues))}`,
    )
  }
})

test('分析选项：模态收敛参数合法时通过', () => {
  const valid = foreign<AnalysisModel>({
    ...validModel(),
    cases: [
      foreign({
        name: '模态',
        type: 'modal',
        spec: {
          type: 'modal',
          numModes: 3,
          method: 'eigen',
          tolerance: 1e-8,
          maxIter: 120,
          subspaceExtra: 12,
        },
      }),
    ],
    combinations: [],
  })
  const report = validateAnalysisModel(valid, types())
  assert.equal(report.ok, true, `合法参数不应报 error: ${JSON.stringify(codes(report.issues))}`)
  assert.equal(
    codes(report.issues).some((code) => code.startsWith('analysis-options-modal-')),
    false,
    `合法参数不应产生 modal 选项问题: ${JSON.stringify(codes(report.issues))}`,
  )
})
