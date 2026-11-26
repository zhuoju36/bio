import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  FRAME3D_COROTATIONAL_ELEMENT_TYPE,
  FRAME3D_ELEMENT_TYPE,
  HEX8_ELEMENT_TYPE,
  HEX8_NODE_ORDER,
  LINK_ELEMENT_TYPE,
  SHELL4_ELEMENT_TYPE,
  SHELL4_LOAD_COMPONENTS,
  SHELL4_MEMBRANE_Q1_COMPONENT,
  SHELL4_MEMBRANE_Q2_COMPONENT,
  SHELL4_PRESSURE_COMPONENT,
  TET4_ELEMENT_TYPE,
  TET4_NODE_ORDER,
  TRUSS_COROTATIONAL_ELEMENT_TYPE,
  ElementTypeRegistry,
  checkTypeSupport,
  isSolidElementType,
  collectRequiredTypes,
} from './element-types.ts'
import { LINK_STIFFNESS_KEYS } from './model.ts'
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

test('单元类型：shell4 的分量是局部 [qx,qy,qz]，面内（0/1）与法向（2）都声明支持', () => {
  // 内核事实：`addShell4` 尾部的 pressure 承载**沿单元法向的标量**
  // （局部 z = 法向）；`setShellMembraneLoad(id, q1, q2)` 承载**面内牵引**
  // （沿局部 e1 / e2）。三个分量都有入口，所以能力声明必须是 [0, 1, 2]：
  // 少声明一个会让派生层产出的面内荷载在 IR 校验处被拒，多声明一个不存在的
  // 分量则会让适配层静默丢掉它。
  assert.equal(SHELL4_ELEMENT_TYPE.loadComponents, SHELL4_LOAD_COMPONENTS.length)
  assert.equal(SHELL4_ELEMENT_TYPE.loadComponents, 3, '局部 [qx,qy,qz]')
  assert.deepEqual(SHELL4_ELEMENT_TYPE.supportedLoadComponents, [0, 1, 2])
  assert.equal(SHELL4_MEMBRANE_Q1_COMPONENT, 0, 'q1 沿局部 e1（1→2 边）')
  assert.equal(SHELL4_MEMBRANE_Q2_COMPONENT, 1, 'q2 沿局部 e2 = e3×e1')
  assert.equal(SHELL4_PRESSURE_COMPONENT, 2, '局部 z 就是壳法向')
  assert.deepEqual([...SHELL4_LOAD_COMPONENTS], ['qx', 'qy', 'qz'])
  // 三个下标互不重叠：否则一种荷载会在适配层被当成两种。
  assert.equal(
    new Set(SHELL4_ELEMENT_TYPE.supportedLoadComponents).size,
    SHELL4_ELEMENT_TYPE.supportedLoadComponents.length,
  )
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
  // 只改第一个单元的结点数：不改契约（`elements` 是 readonly），构造一份新模型。
  const base = shellModel()
  const model: AnalysisModel = {
    ...base,
    elements: [{ ...base.elements[0]!, nodes: [1, 2, 3] }, ...base.elements.slice(1)],
  }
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

test('单元类型：shell4 的 components[2]（法向压力）通过校验', () => {
  const model: AnalysisModel = {
    ...shellModel(),
    cases: [{ name: '面荷载', type: 'linear-static', spec: { type: 'linear-static' }, elementLoads: [{ element: 1, components: [0, 0, -1000] }] }],
  }
  assert.deepEqual(validateAnalysisModel(model, registryWithShell4()), { ok: true, issues: [] })
})

test('单元类型：shell4 的面内分量（0/1）通过校验（膜荷载已接通）', () => {
  // 与"分量个数"测试互补：这三个下标都必须在 `supportedLoadComponents` 里，
  // 否则派生层的 local-x / global-X 荷载会在 IR 校验处被拒——那是**假失败**，
  // 内核明明有 setShellMembraneLoad 入口。
  for (const index of [0, 1, 2] as const) {
    const components = [0, 0, 0]
    components[index] = 1000
    const model: AnalysisModel = {
      ...shellModel(),
      cases: [{ name: '面荷载', type: 'linear-static', spec: { type: 'linear-static' }, elementLoads: [{ element: 1, components }] }],
    }
    const report = validateAnalysisModel(model, registryWithShell4())
    assert.deepEqual(report, { ok: true, issues: [] }, `分量 ${index} 应被接受`)
  }
})

test('单元类型：shell4 的面内 + 法向三个分量同时非零也通过校验', () => {
  // 膜荷载与压力是**两个独立入口**，可以同时存在（内核等效节点力线性相加）。
  const model: AnalysisModel = {
    ...shellModel(),
    cases: [
      { name: '风+楼面', type: 'linear-static', spec: { type: 'linear-static' }, elementLoads: [{ element: 1, components: [-800, 250, -5000] }] },
    ],
  }
  assert.deepEqual(validateAnalysisModel(model, registryWithShell4()), { ok: true, issues: [] })
})

test('单元类型：shell4 的分量个数不对时校验器报 element-load-components', () => {
  const model: AnalysisModel = {
    ...shellModel(),
    cases: [{ name: '长度不对', type: 'linear-static', spec: { type: 'linear-static' }, elementLoads: [{ element: 1, components: [0, 0] }] }],
  }
  const report = validateAnalysisModel(model, registryWithShell4())

  assert.equal(report.ok, false)
  const issue = report.issues.find((candidate) => candidate.code === 'element-load-components')
  assert.match(issue?.message ?? '', /应为 3 个，实际 2/)
})

/* ──────────────────── 线性 frame3d（能力声明迁移闸门） ──────────────────── */

test('单元类型：frame3d 的声明逐字段不变（迁移闸门）', () => {
  // 迁移前这段字面量内联在 femrs 适配层的构造器里：
  //   { id: 'frame3d', nodeCount: 2, loadComponents: 6,
  //     supportedLoadComponents: [1, 2], requiredProps: ['E', 'bDir', 'hDir'] }
  // 这里把**改造前的旧值**原样硬编码成期望值：迁移只搬位置、不改能力。
  // 任何"顺手调整"（例如以为 qx 已接通把 0 加进去）都会让这条测试变红。
  assert.deepEqual(
    {
      id: FRAME3D_ELEMENT_TYPE.id,
      nodeCount: FRAME3D_ELEMENT_TYPE.nodeCount,
      loadComponents: FRAME3D_ELEMENT_TYPE.loadComponents,
      supportedLoadComponents: [...FRAME3D_ELEMENT_TYPE.supportedLoadComponents],
      requiredProps: [...(FRAME3D_ELEMENT_TYPE.requiredProps ?? [])],
    },
    {
      id: 'frame3d',
      nodeCount: 2,
      loadComponents: 6,
      supportedLoadComponents: [1, 2],
      requiredProps: ['E', 'bDir', 'hDir'],
    },
  )
})

/* ────────────────── 共旋单元类型（几何非线性静力） ────────────────── */

test('单元类型：共旋梁柱声明与线性 frame3d 的分量语义一致（6 分量、支持 1/2）', () => {
  // 分量语义必须一致：非线性派生只换单元类型，不换 IR 的荷载分量约定；
  // 能不能施加 udl 由**分析类型**（nonlinear-static）决定，不由类型声明决定。
  assert.equal(FRAME3D_COROTATIONAL_ELEMENT_TYPE.id, 'frame3d-corotational')
  assert.equal(FRAME3D_COROTATIONAL_ELEMENT_TYPE.nodeCount, 2)
  assert.equal(FRAME3D_COROTATIONAL_ELEMENT_TYPE.loadComponents, 6)
  assert.deepEqual(FRAME3D_COROTATIONAL_ELEMENT_TYPE.supportedLoadComponents, [1, 2])
  assert.deepEqual(FRAME3D_COROTATIONAL_ELEMENT_TYPE.requiredProps, ['E', 'bDir', 'hDir'])
})

test('单元类型：共旋桁架声明 2 结点 / 3 分量 / 不支持任何分布荷载', () => {
  assert.equal(TRUSS_COROTATIONAL_ELEMENT_TYPE.id, 'truss-corotational')
  assert.equal(TRUSS_COROTATIONAL_ELEMENT_TYPE.nodeCount, 2)
  assert.equal(TRUSS_COROTATIONAL_ELEMENT_TYPE.loadComponents, 3)
  assert.deepEqual(
    TRUSS_COROTATIONAL_ELEMENT_TYPE.supportedLoadComponents,
    [],
    '内核 addTrussCorotational 没有 udl 入口，声明为空才是如实表达',
  )
  assert.deepEqual(TRUSS_COROTATIONAL_ELEMENT_TYPE.requiredProps, ['E', 'A'])
})

test('单元类型：共旋类型可登记进注册表，且能力声明本身合法', () => {
  const registry = new ElementTypeRegistry()
  registry.register(FRAME3D_COROTATIONAL_ELEMENT_TYPE)
  registry.register(TRUSS_COROTATIONAL_ELEMENT_TYPE)
  const model: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
    ],
    elements: [
      {
        id: 1,
        type: 'frame3d-corotational',
        nodes: [1, 2],
        props: { E: 3.0e10, b: 0.3, h: 0.6, bDir: [0, 1, 0], hDir: [0, 0, 1] },
      },
      { id: 2, type: 'truss-corotational', nodes: [1, 2], props: { E: 3.0e10, A: 0.01 } },
    ],
  }
  const report = validateAnalysisModel(model, registry)
  assert.equal(report.ok, true, JSON.stringify(report.issues))
  const support = checkTypeSupport(model, registry)
  assert.deepEqual(support.required, ['frame3d-corotational', 'truss-corotational'])
  assert.equal(support.ok, true)
})

test('单元类型：共旋梁柱缺 bDir 时报 element-prop-missing（与 frame3d 同一套属性要求）', () => {
  const registry = new ElementTypeRegistry()
  registry.register(FRAME3D_COROTATIONAL_ELEMENT_TYPE)
  const model: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
    ],
    elements: [{ id: 1, type: 'frame3d-corotational', nodes: [1, 2], props: { E: 3.0e10 } }],
  }
  const report = validateAnalysisModel(model, registry)
  assert.equal(report.ok, false)
  const issue = report.issues.find((candidate) => candidate.code === 'element-prop-missing')
  assert.match(issue?.message ?? '', /缺少必需属性 bDir/)
})

/* ──────────────────── Link 单元类型（两结点线性连接） ──────────────────── */

/** 一个最小 link 模型；`props` 可按用例覆盖。 */
function linkModel(props: Readonly<Record<string, unknown>>): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      // 两个结点坐标重合：内核不使用坐标，零长度 Link 就是这样表达的。
      { id: 2, coords: [0, 0, 0] },
    ],
    elements: [{ id: 1, type: 'link', nodes: [1, 2], props }],
  }
}

test('单元类型：link 声明 2 结点 / 0 个荷载分量 / 6 个刚度属性', () => {
  // 这里钉的是**声明与内核 addLink 签名的一致性**：参数是 6 个刚度，
  // 没有 udl 入口，也不会产生面荷载。声明漂移的症状是"派生写了内核不吃的荷载"
  // 或"适配层传错刚度分量"，两处都不会自己报错。
  assert.equal(LINK_ELEMENT_TYPE.id, 'link')
  assert.equal(LINK_ELEMENT_TYPE.nodeCount, 2)
  assert.equal(LINK_ELEMENT_TYPE.loadComponents, 0, '内核 Link 没有任何分布荷载入口')
  assert.deepEqual(LINK_ELEMENT_TYPE.supportedLoadComponents, [])
  assert.deepEqual(LINK_ELEMENT_TYPE.requiredProps, [...LINK_STIFFNESS_KEYS])
  assert.deepEqual(LINK_STIFFNESS_KEYS, ['k1', 'k2', 'k3', 'k4', 'k5', 'k6'])
})

test('单元类型：link 的 6 个刚度齐全时通过 IR 校验', () => {
  const registry = new ElementTypeRegistry()
  registry.register(LINK_ELEMENT_TYPE)
  const report = validateAnalysisModel(
    linkModel({ k1: 1e7, k2: 0, k3: 2e7, k4: 0, k5: 3e6, k6: 0 }),
    registry,
  )
  assert.equal(report.ok, true, JSON.stringify(report.issues))
  assert.deepEqual(checkTypeSupport(linkModel({ k1: 1, k2: 0, k3: 0, k4: 0, k5: 0, k6: 0 }), registry).missing, [])
})

test('单元类型：link 缺 k4 时报 element-prop-missing 并点名该键', () => {
  const registry = new ElementTypeRegistry()
  registry.register(LINK_ELEMENT_TYPE)
  const report = validateAnalysisModel(
    linkModel({ k1: 1e7, k2: 0, k3: 0, k5: 0, k6: 0 }),
    registry,
  )
  assert.equal(report.ok, false)
  const issue = report.issues.find((candidate) => candidate.code === 'element-prop-missing')
  assert.match(issue?.message ?? '', /缺少必需属性 k4/)
})

test('单元类型：给 link 挂均布荷载时被分量个数（0）机械拒绝，不静默丢掉', () => {
  const registry = new ElementTypeRegistry()
  registry.register(LINK_ELEMENT_TYPE)
  const model: AnalysisModel = {
    ...linkModel({ k1: 1e7, k2: 0, k3: 0, k4: 0, k5: 0, k6: 0 }),
    cases: [{ name: '试图给连接加 udl', type: 'linear-static', spec: { type: 'linear-static' }, elementLoads: [{ element: 1, components: [0, 1e3] }] }],
  }
  const report = validateAnalysisModel(model, registry)
  assert.equal(report.ok, false)
  const issue = report.issues.find((candidate) => candidate.code === 'element-load-components')
  assert.match(issue?.message ?? '', /应为 0 个，实际 2/)
})

/* ───────────────── P5.1 实体单元（hex8 / tet4） ───────────────── */

test('单元类型：hex8 / tet4 的声明与内核 addHex8 / addTet4 签名一致', () => {
  assert.equal(HEX8_ELEMENT_TYPE.id, 'hex8')
  assert.equal(HEX8_ELEMENT_TYPE.nodeCount, 8, '六面体必须 8 个结点')
  assert.deepEqual(HEX8_ELEMENT_TYPE.requiredProps, ['E', 'nu'])
  assert.equal(TET4_ELEMENT_TYPE.id, 'tet4')
  assert.equal(TET4_ELEMENT_TYPE.nodeCount, 4, '四面体必须 4 个结点')
  assert.deepEqual(TET4_ELEMENT_TYPE.requiredProps, ['E', 'nu'])

  // 实体没有分布荷载入口（面压力 / 体荷载归 P5.2）：声明 0 个分量让 IR 校验
  // 机械拒绝任何 ElementLoad，而不是静默丢掉。
  for (const spec of [HEX8_ELEMENT_TYPE, TET4_ELEMENT_TYPE]) {
    assert.equal(spec.loadComponents, 0)
    assert.deepEqual(spec.supportedLoadComponents, [])
    assert.ok((spec.description ?? '').length > 0)
    // density 只影响自重 / 质量，不进 requiredProps（缺省由适配层传 0）。
    assert.equal(spec.requiredProps?.includes('density'), false)
  }
})

test('单元类型：isSolidElementType 只认 hex8 / tet4', () => {
  assert.equal(isSolidElementType('hex8'), true)
  assert.equal(isSolidElementType('tet4'), true)
  assert.equal(isSolidElementType('shell4'), false)
  assert.equal(isSolidElementType('frame3d'), false)
  assert.equal(isSolidElementType('solid'), false)
})

test('单元类型：实体结点顺序常量写清右手法则（文案可检索）', () => {
  assert.match(HEX8_NODE_ORDER, /底面 1-2-3-4/)
  assert.match(HEX8_NODE_ORDER, /顶面 5-6-7-8/)
  assert.match(TET4_NODE_ORDER, /基面 1-2-3/)
  assert.match(TET4_NODE_ORDER, /顶点 4/)
})

test('单元类型：实体类型可登记，IR 校验按 nodeCount / requiredProps 拒绝缺项', () => {
  const registry = new ElementTypeRegistry()
  registry.register(HEX8_ELEMENT_TYPE)
  registry.register(TET4_ELEMENT_TYPE)
  assert.equal(registry.has('hex8'), true)
  assert.equal(registry.has('tet4'), true)

  const model: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
    ],
    elements: [{ id: 1, type: 'hex8', nodes: [1, 2], props: { E: 1 } }],
  }
  const codes = validateAnalysisModel(model, registry).issues.map((issue) => issue.code)
  assert.ok(codes.includes('element-node-count'))
  assert.ok(codes.includes('element-prop-missing'))
})
