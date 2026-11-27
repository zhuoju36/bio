/**
 * P4.1 / P4.2 纯板 / 纯膜（`plate4` / `membrane4` / 共旋版）的**契约层**测试。
 *
 * 这里钉的是 ADR-0029 / ADR-0041 的决策点：
 *  - 单元类型声明的结点数 / 分量语义 / 支持分量（板只收法向压力、膜只收面内牵引）；
 *  - 温度分量能力（板只收梯度、膜只收均匀升温；共旋版无温度）——非法组合显式拒绝；
 *  - 平面性校验（翘曲 ≤ 1e-9 拒绝）——**倾斜 / 竖直平面现在允许**（P4.2）；
 *  - 分析路径：线性静力 / 模态只允许线性版，非线性 / 弧长只允许共旋版；
 *  - 支座局部轴（axes）与纯板 / 纯膜互斥；
 *  - 畸形输入（缺坐标 / 非有限 / 退化）**报问题并继续**，不抛 TypeError。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  MEMBRANE3_COROTATIONAL_ELEMENT_TYPE,
  MEMBRANE3_ELEMENT_TYPE,
  MEMBRANE4_COROTATIONAL_ELEMENT_TYPE,
  MEMBRANE4_ELEMENT_TYPE,
  PLATE3_COROTATIONAL_ELEMENT_TYPE,
  PLATE3_ELEMENT_TYPE,
  PLATE4_COROTATIONAL_ELEMENT_TYPE,
  PLATE4_ELEMENT_TYPE,
  ElementTypeRegistry,
  isCorotationalPlateMembraneElementType,
  isLinearPlateMembraneElementType,
  isPlateMembraneElementType,
  isQuadSurfaceElementType,
  isTrianglePlateMembraneElementType,
  isSurfaceElementType,
  temperatureCapabilityOf,
} from './element-types.ts'
import type { AnalysisCase, AnalysisModel, AnalysisNode } from './model.ts'
import { validateAnalysisModel } from './validate.ts'

const HORIZONTAL: readonly AnalysisNode[] = [
  { id: 1, coords: [0, 0, 0] },
  { id: 2, coords: [1, 0, 0] },
  { id: 3, coords: [1, 1, 0] },
  { id: 4, coords: [0, 1, 0] },
]

/** 绕 X 轴抬起 45° 的板：法向 `(0, −sin45°, cos45°)`，不沿任何全局轴。 */
const INCLINED: readonly AnalysisNode[] = [
  { id: 1, coords: [0, 0, 0] },
  { id: 2, coords: [1, 0, 0] },
  { id: 3, coords: [1, Math.SQRT1_2, Math.SQRT1_2] },
  { id: 4, coords: [0, Math.SQRT1_2, Math.SQRT1_2] },
]

function registry(): ElementTypeRegistry {
  const types = new ElementTypeRegistry()
  types.register(PLATE4_ELEMENT_TYPE)
  types.register(MEMBRANE4_ELEMENT_TYPE)
  types.register(PLATE4_COROTATIONAL_ELEMENT_TYPE)
  types.register(MEMBRANE4_COROTATIONAL_ELEMENT_TYPE)
  return types
}

function surfaceModel(
  type: 'plate4' | 'membrane4' | 'plate4-corotational' | 'membrane4-corotational',
  options: {
    readonly nodes?: readonly AnalysisNode[]
    readonly cases?: AnalysisModel['cases']
    readonly props?: Readonly<Record<string, unknown>>
  } = {},
): AnalysisModel {
  return {
    dofs: 6,
    nodes: options.nodes ?? HORIZONTAL,
    elements: [
      {
        id: 1,
        type,
        nodes: [1, 2, 3, 4],
        props: options.props ?? { E: 3.0e10, nu: 0.2, thickness: 0.2 },
      },
    ],
    cases: options.cases ?? [
      { name: '恒载', type: 'linear-static', spec: { type: 'linear-static' } },
    ],
  }
}

function codes(model: AnalysisModel): readonly string[] {
  return validateAnalysisModel(model, registry()).issues.map((issue) => issue.code)
}

test('P4.1 单元声明：plate4 / membrane4 都是 4 结点、6 自由度、3 个面荷载分量', () => {
  for (const spec of [
    PLATE4_ELEMENT_TYPE,
    MEMBRANE4_ELEMENT_TYPE,
    PLATE4_COROTATIONAL_ELEMENT_TYPE,
    MEMBRANE4_COROTATIONAL_ELEMENT_TYPE,
  ]) {
    assert.equal(spec.nodeCount, 4, `${spec.id} 必须是四边形（4 结点）`)
    assert.equal(spec.loadComponents, 3, `${spec.id} 复用壳的局部 [qx,qy,qz] 三分量语义`)
    assert.deepEqual([...(spec.requiredProps ?? [])].sort(), ['E', 'nu', 'thickness'])
  }
  assert.deepEqual([...PLATE4_ELEMENT_TYPE.supportedLoadComponents], [2], '纯板只收法向压力 q3')
  assert.deepEqual(
    [...MEMBRANE4_ELEMENT_TYPE.supportedLoadComponents],
    [0, 1],
    '纯膜只收面内牵引 q1/q2',
  )
  // 共旋版与线性版同一套分量语义：板只收压力、膜只收面内牵引。
  assert.deepEqual([...PLATE4_COROTATIONAL_ELEMENT_TYPE.supportedLoadComponents], [2])
  assert.deepEqual([...MEMBRANE4_COROTATIONAL_ELEMENT_TYPE.supportedLoadComponents], [0, 1])
  for (const type of [
    PLATE4_ELEMENT_TYPE.id,
    MEMBRANE4_ELEMENT_TYPE.id,
    PLATE4_COROTATIONAL_ELEMENT_TYPE.id,
    MEMBRANE4_COROTATIONAL_ELEMENT_TYPE.id,
  ]) {
    assert.equal(isPlateMembraneElementType(type), true, `${type} 属于纯板 / 纯膜`)
  }
  assert.equal(isCorotationalPlateMembraneElementType('plate4-corotational'), true)
  assert.equal(isCorotationalPlateMembraneElementType('plate4'), false)
})

test('P4.1 温度能力：板只收梯度、膜只收均匀升温，其它类型没有温度状态量', () => {
  assert.deepEqual(temperatureCapabilityOf('plate4'), { uniform: false, gradient: true })
  assert.deepEqual(temperatureCapabilityOf('membrane4'), { uniform: true, gradient: false })
  assert.deepEqual(temperatureCapabilityOf('shell4'), { uniform: true, gradient: true })
  assert.equal(temperatureCapabilityOf('link'), undefined)
  // P4.2：共旋版**任何温度分量都不支持**（内核 NOT_IMPLEMENTED）。
  assert.equal(temperatureCapabilityOf('plate4-corotational'), undefined)
  assert.equal(temperatureCapabilityOf('membrane4-corotational'), undefined)
})

test('P4.1 轴对齐板 / 膜：IR 校验通过', () => {
  for (const type of ['plate4', 'membrane4'] as const) {
    const report = validateAnalysisModel(surfaceModel(type), registry())
    assert.equal(
      report.ok,
      true,
      report.issues.map((issue) => `${issue.code}: ${issue.message}`).join('; '),
    )
  }
})

test('P4.2 倾斜面：IR 校验通过（倾斜 / 竖直平面不再拒绝）', () => {
  // 线性版走线性静力、共旋版走非线性静力（同一份倾斜几何）。
  const nonlinearCase: AnalysisCase = {
    name: '非线性',
    type: 'nonlinear-static',
    spec: {
      type: 'nonlinear-static',
      numSteps: 10,
      maxIterations: 10,
      tolerance: 1e-6,
      loadApplication: 'full',
    },
  }
  for (const type of [
    'plate4',
    'membrane4',
    'plate4-corotational',
    'membrane4-corotational',
  ] as const) {
    const corotational = isCorotationalPlateMembraneElementType(type)
    const report = validateAnalysisModel(
      surfaceModel(type, {
        nodes: INCLINED,
        ...(corotational ? { cases: [nonlinearCase] } : {}),
      }),
      registry(),
    )
    assert.equal(
      report.ok,
      true,
      `${type} 的倾斜面必须通过：` + report.issues.map((issue) => `${issue.code}: ${issue.message}`).join('; '),
    )
  }
})

test('P4.2 翘曲面：IR 显式拒绝（surface-warped-unsupported + 内核错误码）', () => {
  // 第 3 个角点抬离平面：四个角点不共面。
  const warped: readonly AnalysisNode[] = [
    { id: 1, coords: [0, 0, 0] },
    { id: 2, coords: [1, 0, 0] },
    { id: 3, coords: [1, 1, 0.2] },
    { id: 4, coords: [0, 1, 0] },
  ]
  for (const type of ['plate4', 'membrane4'] as const) {
    const report = validateAnalysisModel(surfaceModel(type, { nodes: warped }), registry())
    const issue = report.issues.find((candidate) => candidate.code === 'surface-warped-unsupported')
    assert.ok(issue, `${type} 的翘曲面必须被拒绝`)
    assert.match(issue.message, /INCLINED_SURFACE_NOT_SUPPORTED/)
    assert.match(issue.message, /翘曲/)
  }
})

test('P4.1 畸形几何：缺坐标 / 退化 / 非有限都报问题，不抛异常', () => {
  const cases: readonly (readonly AnalysisNode[])[] = [
    // 缺结点坐标
    [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
      { id: 3, coords: [1, 1, 0] },
    ],
    // 四点共线（法向长度为零）
    [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
      { id: 3, coords: [2, 0, 0] },
      { id: 4, coords: [3, 0, 0] },
    ],
    // 非有限坐标
    [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
      { id: 3, coords: [1, Number.NaN, 0] },
      { id: 4, coords: [0, 1, 0] },
    ],
  ]
  for (const nodes of cases) {
    const validate = () => validateAnalysisModel(surfaceModel('plate4', { nodes }), registry())
    // 契约要求：校验器对畸形输入**报问题并继续**，不能抛 TypeError。
    assert.doesNotThrow(validate)
    const report = validate()
    assert.equal(report.ok, false, '畸形几何不能让校验器静默通过')
    assert.ok(
      report.issues.some(
        (issue) =>
          issue.code === 'node-missing' ||
          issue.code === 'surface-orientation-unverifiable' ||
          issue.code === 'surface-orientation-degenerate',
      ),
      report.issues.map((issue) => issue.code).join(', '),
    )
  }
})

test('P4.1 荷载分量：板给面内牵引 / 膜给法向压力都被显式拒绝', () => {
  const plate = surfaceModel('plate4', {
    cases: [
      {
        name: '面内',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads: [{ element: 1, components: [100, 0, 0] }],
      },
    ],
  })
  const plateCodes = codes(plate)
  assert.ok(plateCodes.includes('element-load-component-unsupported'), plateCodes.join(', '))

  const membrane = surfaceModel('membrane4', {
    cases: [
      {
        name: '法向',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads: [{ element: 1, components: [0, 0, -5000] }],
      },
    ],
  })
  const membraneCodes = codes(membrane)
  assert.ok(
    membraneCodes.includes('element-load-component-unsupported'),
    membraneCodes.join(', '),
  )
})

test('P4.1 温度：板只允许梯度、膜只允许均匀升温', () => {
  const plate = (temperature: { readonly dtUniform: number; readonly dtGradient?: number }) =>
    surfaceModel('plate4', {
      cases: [
        {
          name: '温度',
          type: 'linear-static',
          spec: { type: 'linear-static' },
          temperatureLoads: [{ element: 1, alpha: 1.2e-5, ...temperature }],
        },
      ],
    })

  assert.ok(
    codes(plate({ dtUniform: 0, dtGradient: 20 })).every(
      (code) => !code.startsWith('temperature-'),
    ),
    '纯板 + 梯度必须合法',
  )
  assert.ok(
    codes(plate({ dtUniform: 10 })).includes('temperature-plate-uniform-unsupported'),
    '纯板 + 均匀升温必须拒绝',
  )

  const membrane = (temperature: { readonly dtUniform: number; readonly dtGradient?: number }) =>
    surfaceModel('membrane4', {
      cases: [
        {
          name: '温度',
          type: 'linear-static',
          spec: { type: 'linear-static' },
          temperatureLoads: [{ element: 1, alpha: 1.2e-5, ...temperature }],
        },
      ],
    })
  assert.ok(
    codes(membrane({ dtUniform: 10 })).every((code) => !code.startsWith('temperature-')),
    '纯膜 + 均匀升温必须合法',
  )
  assert.ok(
    codes(membrane({ dtUniform: 0, dtGradient: 20 })).includes(
      'temperature-membrane-gradient-unsupported',
    ),
    '纯膜 + 梯度必须拒绝',
  )
})

test('P4.2 分析路径：线性静力 / 模态只允许线性版；非线性 / 弧长只允许共旋版', () => {
  const nonlinearCase: AnalysisCase = {
    name: '非线性',
    type: 'nonlinear-static',
    spec: {
      type: 'nonlinear-static',
      numSteps: 10,
      maxIterations: 10,
      tolerance: 1e-6,
      loadApplication: 'full',
    },
  }
  // 线性版 + 非线性：拒绝（内核 ensure_no_linear_plate_or_membrane）。
  const linearInNonlinear = validateAnalysisModel(
    surfaceModel('plate4', { cases: [nonlinearCase] }),
    registry(),
  )
  assert.ok(
    linearInNonlinear.issues.some((issue) => issue.code === 'surface-element-analysis-unsupported'),
    '线性纯板出现在非线性路径必须被拒绝',
  )
  // 共旋版 + 非线性：通过。
  for (const type of ['plate4-corotational', 'membrane4-corotational'] as const) {
    const report = validateAnalysisModel(surfaceModel(type, { cases: [nonlinearCase] }), registry())
    assert.equal(
      report.ok,
      true,
      report.issues.map((issue) => `${issue.code}: ${issue.message}`).join('; '),
    )
  }
  // 共旋版 + 线性静力：拒绝（共旋切线只对 Newton 大位移路径有意义）。
  const corotationalInLinear = validateAnalysisModel(surfaceModel('plate4-corotational'), registry())
  assert.ok(
    corotationalInLinear.issues.some(
      (issue) => issue.code === 'surface-element-analysis-unsupported',
    ),
    '共旋纯板出现在线性静力必须被拒绝',
  )
  // 共旋版 + 模态：拒绝。
  const corotationalInModal = validateAnalysisModel(
    surfaceModel('membrane4-corotational', {
      cases: [{ name: '模态', type: 'modal', spec: { type: 'modal', numModes: 6, method: 'eigen' } }],
    }),
    registry(),
  )
  assert.ok(
    corotationalInModal.issues.some(
      (issue) => issue.code === 'surface-element-analysis-unsupported',
    ),
    '共旋纯膜出现在模态必须被拒绝',
  )

  // 线性版 + 模态：允许。
  const modal = validateAnalysisModel(
    surfaceModel('membrane4', {
      cases: [
        {
          name: '模态',
          type: 'modal',
          spec: { type: 'modal', numModes: 6, method: 'eigen' },
        },
      ],
    }),
    registry(),
  )
  assert.equal(modal.ok, true, modal.issues.map((issue) => issue.message).join('; '))

  // 屈曲 / P-Δ / 时程 / 阶段：两种版本都不支持。
  const unsupported: readonly (readonly AnalysisCase[])[] = [
    [
      {
        name: '屈曲',
        type: 'buckling',
        spec: { type: 'buckling', numModes: 3, referenceCase: '恒载' },
      },
    ],
    [
      {
        name: '二阶',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          solution: 'p-delta',
          numSteps: 10,
          maxIterations: 10,
          tolerance: 1e-6,
          loadApplication: 'full',
        },
      },
    ],
    [
      {
        name: '时程',
        type: 'time-history',
        spec: {
          type: 'time-history',
          method: 'direct',
          linearity: 'linear',
          dt: 0.01,
          steps: 10,
        },
      },
    ],
    [
      {
        name: '阶段',
        type: 'staged-construction',
        spec: { type: 'staged-construction', stages: [{ name: '阶段 1' }] },
      },
    ],
  ]
  for (const type of ['plate4', 'plate4-corotational'] as const) {
    for (const cases of unsupported) {
      const report = validateAnalysisModel(surfaceModel(type, { cases }), registry())
      assert.ok(
        report.issues.some((issue) => issue.code === 'surface-element-analysis-unsupported'),
        `${String(cases[0]?.type)} + ${type} 必须被拒绝`,
      )
    }
  }
})

test('P4.2 温度：共旋板 / 膜 + 任意温度都显式拒绝（共旋版温度未实现）', () => {
  for (const type of ['plate4-corotational', 'membrane4-corotational'] as const) {
    for (const temperature of [
      { dtUniform: 10 },
      { dtUniform: 0, dtGradient: 20 },
    ] as const) {
      const report = validateAnalysisModel(
        surfaceModel(type, {
          cases: [
            {
              name: '温度',
              type: 'linear-static',
              spec: { type: 'linear-static' },
              temperatureLoads: [{ element: 1, alpha: 1.2e-5, ...temperature }],
            },
          ],
        }),
        registry(),
      )
      const issue = report.issues.find(
        (candidate) =>
          candidate.code === 'temperature-element-unsupported' &&
          /共旋版温度未实现/.test(candidate.message),
      )
      assert.ok(
        issue,
        `${type} 的温度必须被拒绝并点名"共旋版温度未实现"：` +
          report.issues.map((candidate) => candidate.code).join(', '),
      )
    }
  }
})

test('P4.2 支座局部轴（axes）与纯板 / 纯膜互斥（IR 层显式拒绝）', () => {
  for (const type of ['plate4', 'plate4-corotational'] as const) {
    const model: AnalysisModel = {
      ...surfaceModel(type, { nodes: INCLINED }),
      restraints: [
        {
          node: 1,
          fixed: 0b111111,
          axes: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] },
        },
      ],
    }
    const report = validateAnalysisModel(model, registry())
    const issue = report.issues.find(
      (candidate) => candidate.code === 'plate-membrane-restraint-axes-unsupported',
    )
    assert.ok(issue, `${type} + axes 必须被拒绝`)
    assert.match(issue.message, /自动局部基与用户结点局部轴互斥；请去掉 axes 或改用 shell/)
  }
  // 壳 + axes 不受影响（自动基只由纯板 / 纯膜生成）。
  const shellModel: AnalysisModel = {
    ...surfaceModel('plate4'),
    elements: [
      {
        id: 1,
        type: 'shell4',
        nodes: [1, 2, 3, 4],
        props: { E: 3.0e10, nu: 0.2, thickness: 0.2 },
      },
    ],
    restraints: [
      {
        node: 1,
        fixed: 0b111111,
        axes: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] },
      },
    ],
  }
  const shellReport = validateAnalysisModel(shellModel, registry())
  assert.ok(
    !shellReport.issues.some((issue) =>
      issue.code.startsWith('plate-membrane-restraint-axes'),
    ),
    '壳 + axes 必须仍允许',
  )
})

test('P4.2 共旋单元荷载分量：与线性版同一套拒绝规则', () => {
  const plate = surfaceModel('plate4-corotational', {
    cases: [
      {
        name: '面内',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          maxIterations: 10,
          tolerance: 1e-6,
          loadApplication: 'full',
        },
        elementLoads: [{ element: 1, components: [100, 0, 0] }],
      },
    ],
  })
  const plateCodes = codes(plate)
  assert.ok(plateCodes.includes('element-load-component-unsupported'), plateCodes.join(', '))
  assert.match(
    validateAnalysisModel(plate, registry()).issues.find(
      (issue) => issue.code === 'element-load-component-unsupported',
    )?.message ?? '',
    /共旋|plate4-corotational/,
  )

  const membrane = surfaceModel('membrane4-corotational', {
    cases: [
      {
        name: '法向',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          maxIterations: 10,
          tolerance: 1e-6,
          loadApplication: 'full',
        },
        elementLoads: [{ element: 1, components: [0, 0, -5000] }],
      },
    ],
  })
  const membraneCodes = codes(membrane)
  assert.ok(
    membraneCodes.includes('element-load-component-unsupported'),
    membraneCodes.join(', '),
  )
})

/* ──────────────── P4.2b 三角纯板 / 三角膜（plate3 / membrane3） ──────────────── */

/** 三角面结点（XY 平面，1→2→3 逆时针）。 */
const TRIANGLE_NODES: readonly AnalysisNode[] = [
  { id: 1, coords: [0, 0, 0] },
  { id: 2, coords: [2, 0, 0] },
  { id: 3, coords: [0, 1, 0] },
]

/** 倾斜三角面（绕 X 抬起 45°）：法向不沿任何全局轴。 */
const TRIANGLE_INCLINED: readonly AnalysisNode[] = [
  { id: 1, coords: [0, 0, 0] },
  { id: 2, coords: [2, 0, 0] },
  { id: 3, coords: [0, Math.SQRT1_2, Math.SQRT1_2] },
]

function triangleRegistry(): ElementTypeRegistry {
  const types = new ElementTypeRegistry()
  types.register(PLATE3_ELEMENT_TYPE)
  types.register(MEMBRANE3_ELEMENT_TYPE)
  types.register(PLATE3_COROTATIONAL_ELEMENT_TYPE)
  types.register(MEMBRANE3_COROTATIONAL_ELEMENT_TYPE)
  return types
}

function triangleModel(
  type: 'plate3' | 'membrane3' | 'plate3-corotational' | 'membrane3-corotational',
  options: {
    readonly nodes?: readonly AnalysisNode[]
    readonly cases?: AnalysisModel['cases']
  } = {},
): AnalysisModel {
  return {
    dofs: 6,
    nodes: options.nodes ?? TRIANGLE_NODES,
    elements: [
      {
        id: 1,
        type,
        nodes: [1, 2, 3],
        props: { E: 3.0e10, nu: 0.2, thickness: 0.2 },
      },
    ],
    cases: options.cases ?? [
      { name: '恒载', type: 'linear-static', spec: { type: 'linear-static' } },
    ],
  }
}

function triangleCodes(model: AnalysisModel): readonly string[] {
  return validateAnalysisModel(model, triangleRegistry()).issues.map((issue) => issue.code)
}

test('P4.2b 单元声明：plate3 / membrane3 是 3 结点、与四边形版同一套分量 / 温度规则', () => {
  for (const spec of [
    PLATE3_ELEMENT_TYPE,
    MEMBRANE3_ELEMENT_TYPE,
    PLATE3_COROTATIONAL_ELEMENT_TYPE,
    MEMBRANE3_COROTATIONAL_ELEMENT_TYPE,
  ]) {
    assert.equal(spec.nodeCount, 3, `${spec.id} 必须是三角形（3 结点）`)
    assert.equal(spec.loadComponents, 3)
    assert.deepEqual([...(spec.requiredProps ?? [])].sort(), ['E', 'nu', 'thickness'])
  }
  assert.deepEqual([...PLATE3_ELEMENT_TYPE.supportedLoadComponents], [2], '纯三角板只收法向压力 q3')
  assert.deepEqual(
    [...MEMBRANE3_ELEMENT_TYPE.supportedLoadComponents],
    [0, 1],
    '纯三角膜只收面内牵引 q1/q2',
  )
  for (const type of [
    PLATE3_ELEMENT_TYPE.id,
    MEMBRANE3_ELEMENT_TYPE.id,
    PLATE3_COROTATIONAL_ELEMENT_TYPE.id,
    MEMBRANE3_COROTATIONAL_ELEMENT_TYPE.id,
  ]) {
    assert.equal(isPlateMembraneElementType(type), true, `${type} 属于纯板 / 纯膜`)
    assert.equal(isTrianglePlateMembraneElementType(type), true, `${type} 是三角纯板 / 膜`)
    assert.equal(isSurfaceElementType(type), true, `${type} 是面单元`)
    assert.equal(isQuadSurfaceElementType(type), false, `${type} 不是四边形面单元`)
  }
  assert.equal(isLinearPlateMembraneElementType('plate3'), true)
  assert.equal(isCorotationalPlateMembraneElementType('plate3-corotational'), true)
  assert.equal(isQuadSurfaceElementType('shell3'), false, 'shell3 仍是三角壳，不属于四边形')
  assert.equal(isSurfaceElementType('shell3'), true)
})

test('P4.2b 温度能力：三角板只收梯度、三角膜只收均匀升温；共旋三角版无温度', () => {
  assert.deepEqual(temperatureCapabilityOf('plate3'), { uniform: false, gradient: true })
  assert.deepEqual(temperatureCapabilityOf('membrane3'), { uniform: true, gradient: false })
  assert.equal(temperatureCapabilityOf('plate3-corotational'), undefined)
  assert.equal(temperatureCapabilityOf('membrane3-corotational'), undefined)
})

test('P4.2b 轴对齐 / 倾斜三角板 / 膜：IR 校验通过', () => {
  for (const type of ['plate3', 'membrane3'] as const) {
    const report = validateAnalysisModel(triangleModel(type), triangleRegistry())
    assert.equal(
      report.ok,
      true,
      report.issues.map((issue) => `${issue.code}: ${issue.message}`).join('; '),
    )
    const inclined = validateAnalysisModel(
      triangleModel(type, { nodes: TRIANGLE_INCLINED }),
      triangleRegistry(),
    )
    assert.equal(
      inclined.ok,
      true,
      `倾斜三角${type === 'plate3' ? '板' : '膜'}的 IR 校验必须通过（自动局部基）：` +
        inclined.issues.map((issue) => `${issue.code}: ${issue.message}`).join('; '),
    )
  }
})

test('P4.2b 三角面退化：三点共线 / 零面积在 IR 层报问题并继续（不抛异常）', () => {
  const degenerate = triangleModel('plate3', {
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
      { id: 3, coords: [2, 0, 0] },
    ],
  })
  const codes = triangleCodes(degenerate)
  assert.ok(codes.includes('surface-orientation-degenerate'), codes.join(', '))
})

test('P4.2b 分量能力：三角板给面内牵引 / 三角膜给法向压力显式拒绝', () => {
  const plate = triangleModel('plate3', {
    cases: [
      {
        name: '面内',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads: [{ element: 1, components: [800, 0, 0] }],
      },
    ],
  })
  assert.ok(triangleCodes(plate).includes('element-load-component-unsupported'))

  const membrane = triangleModel('membrane3', {
    cases: [
      {
        name: '法向',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads: [{ element: 1, components: [0, 0, -5000] }],
      },
    ],
  })
  assert.ok(triangleCodes(membrane).includes('element-load-component-unsupported'))
})

test('P4.2b 温度分量：三角板均匀升温 / 三角膜梯度显式拒绝', () => {
  const plate = triangleModel('plate3', {
    cases: [
      {
        name: '均匀',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        temperatureLoads: [{ element: 1, dtUniform: 10, alpha: 1.2e-5 }],
      },
    ],
  })
  assert.ok(triangleCodes(plate).includes('temperature-plate-uniform-unsupported'))

  const membrane = triangleModel('membrane3', {
    cases: [
      {
        name: '梯度',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        temperatureLoads: [{ element: 1, dtUniform: 0, dtGradient: 20, alpha: 1.2e-5 }],
      },
    ],
  })
  assert.ok(triangleCodes(membrane).includes('temperature-membrane-gradient-unsupported'))
})

test('P4.2b 分析路径：线性 / 模态只允许线性三角版、非线性 / 弧长只允许共旋三角版', () => {
  const linearInNonlinear = triangleModel('plate3', {
    cases: [
      {
        name: '非线性',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          maxIterations: 10,
          tolerance: 1e-6,
          loadApplication: 'full',
        },
      },
    ],
  })
  assert.ok(triangleCodes(linearInNonlinear).includes('surface-element-analysis-unsupported'))

  const corotInModal = triangleModel('membrane3-corotational', {
    cases: [{ name: '模态', type: 'modal', spec: { type: 'modal', numModes: 3, method: 'eigen' } }],
  })
  assert.ok(triangleCodes(corotInModal).includes('surface-element-analysis-unsupported'))

  const corotInBuckling = triangleModel('plate3-corotational', {
    cases: [
      {
        name: '屈曲',
        type: 'buckling',
        spec: { type: 'buckling', numModes: 1, referenceCase: '恒载' },
      },
    ],
  })
  assert.ok(triangleCodes(corotInBuckling).includes('surface-element-analysis-unsupported'))
})

test('P4.2b 三角纯板 / 膜 + 支座局部轴互斥（自动局部基）', () => {
  const model = triangleModel('plate3')
  const withAxes: AnalysisModel = {
    ...model,
    restraints: [
      {
        node: 1,
        fixed: 0b111111,
        axes: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] },
      },
    ],
  }
  assert.ok(triangleCodes(withAxes).includes('plate-membrane-restraint-axes-unsupported'))
})
