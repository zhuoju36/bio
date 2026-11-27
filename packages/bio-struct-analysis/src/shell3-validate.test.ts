/**
 * P6.2 三角壳（`shell3`）的 **IR 校验**：分析路径与荷载入口的能力边界（ADR-0038）。
 *
 * IR 是求解器的权威输入、可以由调用方直接构造（绕过派生层），所以这些门禁
 * 必须在 `validateAnalysisModel` 里再判一次：面荷载 / 温度 / 自重 / 非线性路径
 * 落到三角壳上时给出点名单元或工况的 error，而不是等内核抛一条不知道来自
 * 哪个字段的错误。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  FRAME3D_ELEMENT_TYPE,
  SHELL3_ELEMENT_TYPE,
  SHELL4_ELEMENT_TYPE,
  ElementTypeRegistry,
} from './element-types.ts'
import type { AnalysisCase, AnalysisElement, AnalysisModel } from './model.ts'
import { validateAnalysisModel } from './validate.ts'

/** 一块三角形（3 结点，每结点 6 自由度）。 */
const TRIANGLE: AnalysisModel['nodes'] = [
  { id: 1, coords: [0, 0, 0] },
  { id: 2, coords: [6, 0, 0] },
  { id: 3, coords: [0, 4, 0] },
]

function registry(): ElementTypeRegistry {
  const types = new ElementTypeRegistry()
  types.register(SHELL3_ELEMENT_TYPE)
  types.register(SHELL4_ELEMENT_TYPE)
  types.register(FRAME3D_ELEMENT_TYPE)
  return types
}

function linearCase(patch: Partial<AnalysisCase> = {}): AnalysisCase {
  return {
    name: '恒载',
    type: 'linear-static',
    spec: { type: 'linear-static' },
    ...patch,
  } as AnalysisCase
}

function triangleModel(patch: {
  readonly cases?: readonly AnalysisCase[]
  readonly elements?: readonly AnalysisElement[]
} = {}): AnalysisModel {
  return {
    dofs: 6,
    nodes: TRIANGLE,
    elements: patch.elements ?? [
      {
        id: 1,
        type: SHELL3_ELEMENT_TYPE.id,
        nodes: [1, 2, 3],
        props: { E: 3e10, nu: 0.2, thickness: 0.2 },
      },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: patch.cases ?? [linearCase()],
  }
}

function issuesOf(model: AnalysisModel) {
  return validateAnalysisModel(model, registry()).issues
}

function codes(model: AnalysisModel): readonly string[] {
  return issuesOf(model).map((issue) => issue.code)
}

test('IR 三角壳：合法的线性静力模型（只有结点荷载）不报问题', () => {
  const model = triangleModel({
    cases: [
      linearCase({
        forces: [
          { node: 2, dof: 2, value: -1000 },
          { node: 3, dof: 2, value: -1000 },
        ],
      }),
    ],
  })
  assert.deepEqual(codes(model), [])
})

test('IR 三角壳：面荷载显式拒绝（内核 addShell3 没有压力 / 膜荷载入口）', () => {
  const model = triangleModel({
    cases: [
      linearCase({
        elementLoads: [{ element: 1, components: [0, 0, -5000] }],
      }),
    ],
  })
  const issue = issuesOf(model).find((entry) => entry.code === 'shell3-element-load-unsupported')
  assert.ok(issue !== undefined, `应报 shell3-element-load-unsupported，实际 ${codes(model).join(',')}`)
  assert.match(issue.message, /forces/)
  assert.match(issue.message, /4 个角点/)
})

test('IR 三角壳：带 gravity 的工况显式拒绝（没有 density ⇒ 自重恒为 0）', () => {
  const model = triangleModel({
    cases: [linearCase({ gravity: 1 })],
  })
  const issue = issuesOf(model).find((entry) => entry.code === 'shell3-gravity-unsupported')
  assert.ok(issue !== undefined, `应报 shell3-gravity-unsupported，实际 ${codes(model).join(',')}`)
  assert.match(issue.message, /没有 density/)
})

test('IR 三角壳：非 linear-static 工况显式拒绝（模态 / 屈曲 / 时程 / 非线性）', () => {
  for (const loadCase of [
    {
      name: '模态',
      type: 'modal',
      spec: { type: 'modal', numModes: 6, massSource: 'dead', method: 'eigen' },
    },
    {
      name: '屈曲',
      type: 'buckling',
      spec: { type: 'buckling', numModes: 4, referenceCase: '恒载' },
    },
    {
      name: '时程',
      type: 'time-history',
      spec: { type: 'time-history', dt: 0.02, duration: 2, method: 'direct', linearity: 'linear' },
    },
    {
      name: '非线性',
      type: 'nonlinear-static',
      spec: {
        type: 'nonlinear-static',
        numSteps: 10,
        tolerance: 1e-6,
        maxIterations: 20,
        loadApplication: 'full',
        solution: 'standard',
      },
    },
  ] as const) {
    const model = triangleModel({ cases: [loadCase as unknown as AnalysisCase] })
    const issue = issuesOf(model).find((entry) => entry.code === 'shell3-case-type-unsupported')
    assert.ok(
      issue !== undefined,
      `${loadCase.type} 应报 shell3-case-type-unsupported，实际 ${codes(model).join(',')}`,
    )
    assert.match(issue.message, /linear-static/)
  }
})

test('IR 三角壳：温度荷载显式拒绝（内核没有温度状态量）', () => {
  const model = triangleModel({
    cases: [
      linearCase({
        temperatureLoads: [{ element: 1, dtUniform: 20, alpha: 1.2e-5 }],
      }),
    ],
  })
  const issue = issuesOf(model).find((entry) => entry.code === 'shell3-temperature-unsupported')
  assert.ok(issue !== undefined, `应报 shell3-temperature-unsupported，实际 ${codes(model).join(',')}`)
  assert.match(issue.message, /NOT_IMPLEMENTED/)
})

test('IR 三角壳：初始应变显式拒绝（内核只对杆件实现）', () => {
  const model = triangleModel({
    cases: [
      linearCase({
        initialStrainLoads: [{ element: 1, eps0: 1e-3 }],
      }),
    ],
  })
  const issue = issuesOf(model).find((entry) => entry.code === 'shell3-initial-strain-unsupported')
  assert.ok(issue !== undefined, `应报 shell3-initial-strain-unsupported，实际 ${codes(model).join(',')}`)
})

test('IR 三角壳：能力声明是"分量语义 3、支持 0"（没有静默放行的洞）', () => {
  assert.equal(SHELL3_ELEMENT_TYPE.nodeCount, 3)
  assert.deepEqual(SHELL3_ELEMENT_TYPE.requiredProps, ['E', 'nu', 'thickness'])
  assert.equal(SHELL3_ELEMENT_TYPE.loadComponents, 3)
  assert.deepEqual(SHELL3_ELEMENT_TYPE.supportedLoadComponents, [])
  assert.match(SHELL3_ELEMENT_TYPE.description ?? '', /没有压力|结点荷载/)
})

test('IR 三角壳：结点数不是 3 时报 element-node-count（与能力声明一致）', () => {
  const model = triangleModel({
    elements: [
      {
        id: 1,
        type: SHELL3_ELEMENT_TYPE.id,
        nodes: [1, 2, 3, 1],
        props: { E: 3e10, nu: 0.2, thickness: 0.2 },
      },
    ],
  })
  assert.ok(codes(model).includes('element-node-count'))
})
