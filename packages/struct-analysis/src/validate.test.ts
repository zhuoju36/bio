import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ElementTypeRegistry, checkTypeSupport, collectRequiredTypes } from './element-types.ts'
import type { ElementTypeSpec } from './element-types.ts'
import { validateAnalysisModel } from './validate.ts'
import type { AnalysisModel } from './model.ts'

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
    requiredProps: ['section'],
  })
  return registry
}

function codes(issues: readonly { code: string }[]): string[] {
  return issues.map((i) => i.code)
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
  const handle = registry.register({ id: 'frame3d', nodeCount: 2, loadComponents: 6 })

  assert.throws(
    () => registry.register({ id: 'frame3d', nodeCount: 2, loadComponents: 6 }),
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
    { id: 'frame3d', nodeCount: 2, loadComponents: 6 },
    { id: 'truss3d', nodeCount: 2, loadComponents: 3 },
    { id: 'shell4', nodeCount: 4, loadComponents: 3 },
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
  registry.register({ id: 'truss3d', nodeCount: 2, loadComponents: 3 })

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
