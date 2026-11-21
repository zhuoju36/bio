import assert from 'node:assert/strict'
import { test } from 'node:test'

import { SHELL4_ELEMENT_TYPE, ElementTypeRegistry, checkTypeSupport, collectRequiredTypes } from './element-types.ts'
import type { AnalysisModel } from './model.ts'
import { validateAnalysisModel } from './validate.ts'

/**
 * 单元类型登记：`shell4`。
 *
 * 这里钉的是**声明与内核签名的一致性**——不是"能不能注册进 Map"。
 * `SHELL4_ELEMENT_TYPE` 是派生层（板/墙 → shell4）与适配层（注册进求解器）共用的
 * 唯一一份能力声明；它一旦和 `addShell4` 的签名漂移，症状会是
 * "派生写出了缺参数的单元"或"IR 里出现内核根本不吃的荷载分量"，两处都不会自己报错。
 */

/** 一个最小 shell4 模型；`props` 可按用例覆盖。 */
function shellModel(
  props: Readonly<Record<string, unknown>> = { E: 3.0e10, nu: 0.2, thickness: 0.2 },
): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
      { id: 3, coords: [1, 1, 0] },
      { id: 4, coords: [0, 1, 0] },
    ],
    elements: [{ id: 1, type: 'shell4', nodes: [1, 2, 3, 4], props }],
  }
}

function registryWithShell4(): ElementTypeRegistry {
  const registry = new ElementTypeRegistry()
  registry.register(SHELL4_ELEMENT_TYPE)
  return registry
}

test('单元类型：shell4 可登记、可查询，dispose 后注销', () => {
  const registry = new ElementTypeRegistry()
  assert.equal(registry.has('shell4'), false)

  const registration = registry.register(SHELL4_ELEMENT_TYPE)
  assert.equal(registry.has('shell4'), true)
  assert.equal(registry.get('shell4'), SHELL4_ELEMENT_TYPE)
  assert.deepEqual(
    registry.list().map((spec) => spec.id),
    ['shell4'],
  )

  registration.dispose()
  assert.equal(registry.has('shell4'), false)
})

test('单元类型：同一 id 重复登记显式失败（不允许两种定义被静默接管）', () => {
  const registry = registryWithShell4()
  assert.throws(
    () => registry.register({ ...SHELL4_ELEMENT_TYPE }),
    /单元类型已登记: shell4/,
  )
})

test('单元类型：shell4 声明与内核 addShell4 签名一致', () => {
  // 内核：addShell4(id, nodes[4], e, nu, thickness, density)
  assert.equal(SHELL4_ELEMENT_TYPE.nodeCount, 4, '四边形壳必须 4 个结点')
  assert.deepEqual(
    SHELL4_ELEMENT_TYPE.requiredProps,
    ['E', 'nu', 'thickness'],
    'E / nu / thickness 是内核 Shell4::new 的必填参数',
  )
  assert.match(SHELL4_ELEMENT_TYPE.id, /^shell4$/)
  assert.ok(
    (SHELL4_ELEMENT_TYPE.description ?? '').length > 0,
    '能力声明要有可读描述，界面与回退报告都靠它',
  )
})

test('单元类型：shell4 的 density 不进 requiredProps（只影响自重，缺省按 0）', () => {
  const required = SHELL4_ELEMENT_TYPE.requiredProps ?? []
  assert.equal(required.includes('density'), false)
})

test('单元类型：内核没有壳单元面荷载入口，因此不声明任何均布分量', () => {
  // 内核事实：addShell4 没有 q 参数，Shell4 未实现 equivalent_nodal_loads，
  // wasm 侧只有 addLoad（结点集中力）。声明非 0 分量会让面荷载看起来"能接进来"。
  assert.equal(SHELL4_ELEMENT_TYPE.loadComponents, 0)
  assert.deepEqual(SHELL4_ELEMENT_TYPE.supportedLoadComponents, [])
})

test('单元类型：checkTypeSupport 能判定模型是否需要 shell4', () => {
  const model = shellModel()
  assert.deepEqual(collectRequiredTypes(model), ['shell4'])

  const supported = checkTypeSupport(model, registryWithShell4())
  assert.equal(supported.ok, true)
  assert.deepEqual(supported.missing, [])

  const unsupported = checkTypeSupport(model, new ElementTypeRegistry())
  assert.equal(unsupported.ok, false)
  assert.deepEqual(unsupported.missing, ['shell4'])
})

test('单元类型：shell4 结点数不对时校验器报 element-node-count', () => {
  const model = shellModel()
  model.elements[0] = { ...model.elements[0]!, nodes: [1, 2, 3] }
  const report = validateAnalysisModel(model, registryWithShell4())

  assert.equal(report.ok, false)
  const issue = report.issues.find((candidate) => candidate.code === 'element-node-count')
  assert.match(issue?.message ?? '', /应有 4 个结点，实际 3/)
})

test('单元类型：shell4 缺 thickness 时校验器报 element-prop-missing 并点名该键', () => {
  const model = shellModel({ E: 3.0e10, nu: 0.2 })
  const report = validateAnalysisModel(model, registryWithShell4())

  assert.equal(report.ok, false)
  const issue = report.issues.find((candidate) => candidate.code === 'element-prop-missing')
  assert.match(issue?.message ?? '', /缺少必需属性 thickness/)
  assert.equal(issue?.subject, 1)
})

test('单元类型：shell4 上的非空 ElementLoad 被机械拒绝（loadComponents = 0）', () => {
  const model: AnalysisModel = {
    ...shellModel(),
    loadCases: [{ name: '面荷载', elementLoads: [{ element: 1, components: [0, 0, -1000] }] }],
  }
  const report = validateAnalysisModel(model, registryWithShell4())

  assert.equal(report.ok, false)
  const issue = report.issues.find((candidate) => candidate.code === 'element-load-components')
  assert.match(issue?.message ?? '', /应为 0 个，实际 3/)
})

test('单元类型：shell4 的零长度分量数组是合法空荷载（不施加任何分量）', () => {
  const model: AnalysisModel = {
    ...shellModel(),
    loadCases: [{ name: '空', elementLoads: [{ element: 1, components: [] }] }],
  }
  assert.deepEqual(validateAnalysisModel(model, registryWithShell4()), { ok: true, issues: [] })
})
