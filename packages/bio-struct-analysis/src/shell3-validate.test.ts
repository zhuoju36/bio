/**
 * P6.2 三角壳（`shell3`）的 **IR 校验**：分析路径与荷载入口的能力边界（ADR-0038）。
 *
 * IR 是求解器的权威输入、可以由调用方直接构造（绕过派生层）。三角壳现在与
 * shell4 同口径：面荷载 / 自重 / 温度 / 面内初应变 / 模态 / 屈曲 / P-Δ / 时程 /
 * 反应谱 / 非线性都按通用规则校验；共旋三角壳仍拒绝温度与面内初应变。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  FRAME3D_ELEMENT_TYPE,
  SHELL3_COROTATIONAL_ELEMENT_TYPE,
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
  types.register(SHELL3_COROTATIONAL_ELEMENT_TYPE)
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

test('IR 三角壳：面荷载被接受（压力 / 膜荷载与 shell4 同一套分量）', () => {
  const model = triangleModel({
    cases: [
      linearCase({
        elementLoads: [{ element: 1, components: [0, 0, -5000] }],
      }),
    ],
  })
  assert.deepEqual(codes(model), [], '三角壳压力分量应通过 IR 校验')
})

test('IR 三角壳：带 gravity 的工况被接受（density 由 props 提供）', () => {
  const model = triangleModel({
    elements: [
      {
        id: 1,
        type: SHELL3_ELEMENT_TYPE.id,
        nodes: [1, 2, 3],
        props: { E: 3e10, nu: 0.2, thickness: 0.2, density: 2500 },
      },
    ],
    cases: [linearCase({ gravity: 1 })],
  })
  assert.deepEqual(codes(model), [], '三角壳自重应通过 IR 校验')
})

test('IR 三角壳：线性 shell3 支持模态 / 屈曲 / 时程 / 非线性等分析类型', () => {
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
      spec: { type: 'time-history', dt: 0.02, steps: 100, method: 'direct', linearity: 'linear' },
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
    assert.deepEqual(
      codes(model),
      [],
      `${loadCase.type} 的三角壳应与 shell4 一样通过 IR 校验，实际 ${codes(model).join(',')}`,
    )
  }
})

test('IR 三角壳：P-Δ 工况不触发 shell3 专属路径门禁', () => {
  const model = triangleModel({
    cases: [
      {
        name: 'P-Δ',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-6,
          maxIterations: 20,
          loadApplication: 'full',
          solution: 'p-delta',
        },
      } as AnalysisCase,
    ],
  })
  assert.ok(
    !codes(model).some((code) => code.startsWith('shell3-')),
    `P-Δ 不应命中已移除的 shell3 专属门禁，实际 ${codes(model).join(',')}`,
  )
})

test('IR 三角壳：模态 + 反应谱工况被接受（与 shell4 同口径）', () => {
  const model = triangleModel({
    cases: [
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 3, massSource: 'dead', method: 'eigen' },
      } as AnalysisCase,
      {
        name: '反应谱',
        type: 'response-spectrum',
        spec: {
          type: 'response-spectrum',
          modalCase: '模态',
          combination: 'srss',
          damping: 0.05,
          spectrum: {
            kind: 'inline',
            valueKind: 'acceleration',
            points: [
              { period: 0.1, value: 2 },
              { period: 2, value: 0.5 },
            ],
          },
        },
      } as AnalysisCase,
    ],
  })
  assert.deepEqual(codes(model), [], '三角壳的反应谱工况应通过 IR 校验')
})

test('IR 三角壳：线性 shell3 接受温度荷载（均匀与梯度）', () => {
  const model = triangleModel({
    cases: [
      linearCase({
        temperatureLoads: [{ element: 1, dtUniform: 20, dtGradient: 5, alpha: 1.2e-5 }],
      }),
    ],
  })
  assert.deepEqual(codes(model), [], '线性 shell3 温度荷载应通过 IR 校验')
})

test('IR 共旋三角壳：温度荷载仍显式拒绝', () => {
  const model = triangleModel({
    elements: [
      {
        id: 1,
        type: SHELL3_COROTATIONAL_ELEMENT_TYPE.id,
        nodes: [1, 2, 3],
        props: { E: 3e10, nu: 0.2, thickness: 0.2 },
      },
    ],
    cases: [
      linearCase({
        temperatureLoads: [{ element: 1, dtUniform: 20, alpha: 1.2e-5 }],
      }),
    ],
  })
  assert.ok(
    codes(model).includes('temperature-element-unsupported'),
    `共旋三角壳温度应报 temperature-element-unsupported，实际 ${codes(model).join(',')}`,
  )
})

test('IR 三角壳：标量初始应变仍拒绝（shell3 只支持面内 2D 初应变）', () => {
  const model = triangleModel({
    cases: [
      linearCase({
        initialStrainLoads: [{ element: 1, eps0: 1e-3 }],
      }),
    ],
  })
  assert.ok(
    codes(model).includes('initial-strain-element-unsupported'),
    `标量初始应变应被拒绝，实际 ${codes(model).join(',')}`,
  )
})

test('IR 三角壳：面内 2D 初始应变被接受（与 shell4 同口径）', () => {
  const model = triangleModel({
    cases: [
      linearCase({
        initialStrain2DLoads: [{ element: 1, ex: 1e-4, ey: -2e-4, gxy: 1e-5 }],
      }),
    ],
  })
  assert.deepEqual(codes(model), [], '线性 shell3 的 2D 初始应变应通过 IR 校验')
})

test('IR 共旋三角壳：面内 2D 初始应变仍显式拒绝', () => {
  const model = triangleModel({
    elements: [
      {
        id: 1,
        type: SHELL3_COROTATIONAL_ELEMENT_TYPE.id,
        nodes: [1, 2, 3],
        props: { E: 3e10, nu: 0.2, thickness: 0.2 },
      },
    ],
    cases: [
      linearCase({
        initialStrain2DLoads: [{ element: 1, ex: 1e-4, ey: 0, gxy: 0 }],
      }),
    ],
  })
  assert.ok(
    codes(model).includes('initial-strain-2d-element-unsupported'),
    `共旋三角壳初始应变应被拒绝，实际 ${codes(model).join(',')}`,
  )
})

test('IR 三角壳：能力声明与 shell4 同口径（支持全部分量）', () => {
  assert.equal(SHELL3_ELEMENT_TYPE.nodeCount, 3)
  assert.deepEqual(SHELL3_ELEMENT_TYPE.requiredProps, ['E', 'nu', 'thickness'])
  assert.equal(SHELL3_ELEMENT_TYPE.loadComponents, 3)
  assert.deepEqual(SHELL3_ELEMENT_TYPE.supportedLoadComponents, [0, 1, 2])
  assert.match(SHELL3_ELEMENT_TYPE.description ?? '', /压力|膜荷载|自重/)
  assert.equal(SHELL3_COROTATIONAL_ELEMENT_TYPE.nodeCount, 3)
  assert.equal(SHELL3_COROTATIONAL_ELEMENT_TYPE.loadComponents, 3)
  assert.deepEqual(SHELL3_COROTATIONAL_ELEMENT_TYPE.supportedLoadComponents, [0, 1, 2])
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
