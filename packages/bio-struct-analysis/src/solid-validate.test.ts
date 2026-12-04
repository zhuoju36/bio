/**
 * P5.1 实体单元（hex8 / tet4）的 **IR 校验**：分析路径与荷载入口的能力边界
 * （ADR-0030 D5 / D6）。
 *
 * IR 是求解器的权威输入、可以由调用方直接构造（绕过派生层），所以这些门禁
 * 必须在 `validateAnalysisModel` 里再判一次：荷载 / 温度 / 强制位移落到实体上
 * 时给出点名单元或结点的 error，而不是等内核抛一条不知道来自哪个字段的错误。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  FRAME3D_ELEMENT_TYPE,
  HEX8_ELEMENT_TYPE,
  TET4_ELEMENT_TYPE,
  ElementTypeRegistry,
} from './element-types.ts'
import type { AnalysisCase, AnalysisElement, AnalysisModel } from './model.ts'
import { validateAnalysisModel } from './validate.ts'

/** 8 结点单位立方体（结点顺序 = 内核 HEX_SIGNS）。 */
const CUBE: AnalysisModel['nodes'] = [
  { id: 1, coords: [0, 0, 0] },
  { id: 2, coords: [1, 0, 0] },
  { id: 3, coords: [1, 1, 0] },
  { id: 4, coords: [0, 1, 0] },
  { id: 5, coords: [0, 0, 1] },
  { id: 6, coords: [1, 0, 1] },
  { id: 7, coords: [1, 1, 1] },
  { id: 8, coords: [0, 1, 1] },
]

function registry(): ElementTypeRegistry {
  const types = new ElementTypeRegistry()
  types.register(HEX8_ELEMENT_TYPE)
  types.register(TET4_ELEMENT_TYPE)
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

function hexModel(patch: {
  readonly cases?: readonly AnalysisCase[]
  readonly elements?: readonly AnalysisElement[]
  readonly restraints?: AnalysisModel['restraints']
} = {}): AnalysisModel {
  return {
    dofs: 6,
    nodes: CUBE,
    elements: patch.elements ?? [
      {
        id: 1,
        type: 'hex8',
        nodes: [1, 2, 3, 4, 5, 6, 7, 8],
        props: { E: 200e9, nu: 0.3, density: 7850 },
      },
    ],
    restraints: patch.restraints ?? [{ node: 1, fixed: 0b111111 }],
    cases: patch.cases ?? [linearCase()],
  }
}

function codes(model: AnalysisModel): readonly string[] {
  return validateAnalysisModel(model, registry()).issues.map((issue) => issue.code)
}

function find(model: AnalysisModel, code: string): { message: string; severity?: string } | undefined {
  return validateAnalysisModel(model, registry()).issues.find((issue) => issue.code === code)
}

test('IR 实体：合法的线性静力 hex8 / tet4 模型不报问题', () => {
  assert.deepEqual(codes(hexModel()), [])
  const tet = hexModel({
    elements: [
      {
        id: 1,
        type: 'tet4',
        nodes: [1, 2, 4, 5],
        props: { E: 200e9, nu: 0.3 },
      },
    ],
  })
  assert.deepEqual(codes(tet), [])
})

test('IR 实体：线性 hex8 进非线性 → solid-linear-element-in-nonlinear（点名 hex8-tl）', () => {
  const issue = find(
    hexModel({
      cases: [{ name: 'x', type: 'nonlinear-static', spec: { type: 'nonlinear-static' } } as unknown as AnalysisCase],
    }),
    'solid-linear-element-in-nonlinear',
  )
  assert.ok(issue)
  assert.match(issue.message, /hex8-tl/)
  assert.match(issue.message, /重新派生|线性静力/)
})

test('IR 实体：tet4 进非线性 → 明确"没有 TL 四面体"并给替代', () => {
  const model = hexModel({
    elements: [
      {
        id: 1,
        type: 'tet4',
        nodes: [1, 2, 4, 5],
        props: { E: 200e9, nu: 0.3 },
      },
    ],
    cases: [
      { name: 'x', type: 'nonlinear-static', spec: { type: 'nonlinear-static' } } as unknown as AnalysisCase,
    ],
  })
  const issue = find(model, 'solid-linear-element-in-nonlinear')
  assert.ok(issue)
  assert.match(issue.message, /tet4 没有几何非线性版本/)
  assert.match(issue.message, /六面体/)
})

test('IR 实体：hex8-tl 进屈曲 / 时程 / 阶段 → solid-geometric-element-analysis-unsupported', () => {
  for (const type of ['buckling', 'time-history', 'staged-construction']) {
    const model = hexModel({
      elements: [
        {
          id: 1,
          type: 'hex8-tl',
          nodes: [1, 2, 3, 4, 5, 6, 7, 8],
          props: { E: 200e9, nu: 0.3 },
        },
      ],
      cases: [{ name: 'x', type, spec: { type } } as unknown as AnalysisCase],
    })
    const issue = find(model, 'solid-geometric-element-analysis-unsupported')
    assert.ok(issue, `${type} 必须拒绝 hex8-tl`)
    assert.match(issue.message, /hex8-tl/)
  }
})

test('IR 实体：hex8-tl 进模态 → 拒绝（无 TL 一致质量）', () => {
  const model = hexModel({
    elements: [
      {
        id: 1,
        type: 'hex8-tl',
        nodes: [1, 2, 3, 4, 5, 6, 7, 8],
        props: { E: 200e9, nu: 0.3 },
      },
    ],
    cases: [
      { name: 'x', type: 'modal', spec: { type: 'modal', numModes: 3 } } as unknown as AnalysisCase,
    ],
  })
  const issue = find(model, 'solid-geometric-element-analysis-unsupported')
  assert.ok(issue)
  assert.match(issue.message, /模态/)
})

test('IR 实体：单元分布荷载 → solid-element-load-unsupported（不报"分量个数应为 0"）', () => {
  const model = hexModel({
    cases: [linearCase({ elementLoads: [{ element: 1, components: [0, 0, -1000] }] })],
  })
  const all = validateAnalysisModel(model, registry()).issues
  const issue = all.find((candidate) => candidate.code === 'solid-element-load-unsupported')
  assert.ok(issue)
  assert.match(issue.message, /面压力.*P5\.2|P5\.2/)
  assert.match(issue.message, /结点力/)
  // 不能在"分量个数"层面再报一条机械错误（同一件事只报一次）。
  assert.equal(all.some((candidate) => candidate.code === 'element-load-components'), false)
})

test('IR 实体：线性实体的均匀升温合法；梯度 / hex8-tl 温度显式拒绝', () => {
  // P5.2：线性 hex8 / tet4 支持**均匀升温**（setSolidTemperature）。
  const uniform = hexModel({
    cases: [
      linearCase({ temperatureLoads: [{ element: 1, dtUniform: 10, alpha: 1.2e-5 }] }),
    ],
  })
  const uniformCodes = codes(uniform)
  assert.equal(uniformCodes.includes('solid-temperature-unsupported'), false)
  assert.equal(uniformCodes.includes('temperature-element-unsupported'), false)

  // 梯度对实体没有定义 → 显式拒绝。
  const gradient = hexModel({
    cases: [
      linearCase({
        temperatureLoads: [{ element: 1, dtUniform: 10, dtGradient: 5, alpha: 1.2e-5 }],
      }),
    ],
  })
  assert.ok(find(gradient, 'temperature-solid-gradient-unsupported'))

  // hex8-tl 没有温度入口。
  const tl = hexModel({
    elements: [
      {
        id: 1,
        type: 'hex8-tl',
        nodes: [1, 2, 3, 4, 5, 6, 7, 8],
        props: { E: 200e9, nu: 0.3 },
      },
    ],
    cases: [
      linearCase({ temperatureLoads: [{ element: 1, dtUniform: 10, alpha: 1.2e-5 }] }),
    ],
  })
  assert.ok(find(tl, 'solid-temperature-unsupported'))

  const strain = hexModel({
    cases: [linearCase({ initialStrainLoads: [{ element: 1, eps0: -1e-3 }] })],
  })
  const strainIssues = validateAnalysisModel(strain, registry()).issues
  const strainIssue = strainIssues.find(
    (candidate) => candidate.code === 'solid-initial-strain-unsupported',
  )
  assert.ok(strainIssue)
  assert.match(strainIssue.message, /P5\.2/)
  assert.equal(
    strainIssues.some((candidate) => candidate.code === 'initial-strain-element-unsupported'),
    false,
  )
})

test('IR 实体：实体结点上的转动荷载 → solid-rotational-load-unsupported', () => {
  const model = hexModel({
    cases: [linearCase({ forces: [{ node: 7, dof: 4, value: 1000 }] })],
  })
  const issue = find(model, 'solid-rotational-load-unsupported')
  assert.ok(issue)
  assert.match(issue.message, /没有转动自由度/)
  assert.match(issue.message, /平动|刚接|MPC/)
})

test('IR 实体：与框架共结点的转动荷载是合法的（铰接节点）', () => {
  const elements: AnalysisElement[] = [
    {
      id: 1,
      type: 'hex8',
      nodes: [1, 2, 3, 4, 5, 6, 7, 8],
      props: { E: 200e9, nu: 0.3 },
    },
    {
      id: 2,
      type: 'frame3d',
      nodes: [1, 9],
      props: { E: 200e9, b: 0.3, h: 0.3, bDir: [0, 1, 0], hDir: [0, 0, 1] },
    },
  ]
  const nodes: AnalysisModel['nodes'] = [...CUBE, { id: 9, coords: [-1, 0, 0] }]
  const model: AnalysisModel = {
    dofs: 6,
    nodes,
    elements,
    restraints: [{ node: 9, fixed: 0b111111 }],
    cases: [linearCase({ forces: [{ node: 1, dof: 4, value: 1000 }] })],
  }
  assert.equal(codes(model).includes('solid-rotational-load-unsupported'), false)
})

test('IR 实体：实体结点上的强制位移 → solid-prescribed-displacement-unsupported', () => {
  const model = hexModel({
    cases: [
      linearCase({
        prescribedDisplacements: [{ node: 7, values: [1e-3, 0, 0, 0, 0, 0] }],
      }),
    ],
  })
  const issue = find(model, 'solid-prescribed-displacement-unsupported')
  assert.ok(issue)
  assert.match(issue.message, /支座|结点力/)
})

test('IR 实体：结点局部坐标轴与实体互斥 → solid-restraint-axes-unsupported', () => {
  const axes = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } as const
  const model: AnalysisModel = {
    ...hexModel({ restraints: [{ node: 1, fixed: 0b111 }] }),
    nodeAxes: [{ node: 1, axes: { x: [...axes.x], y: [...axes.y], z: [...axes.z] } }],
  }
  const issue = find(model, 'solid-restraint-axes-unsupported')
  assert.ok(issue)
  assert.match(issue.message, /自动约束/)
  assert.match(issue.message, /全局分量/)
  assert.match(issue.message, /P5\.2/)
})
