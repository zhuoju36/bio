/**
 * P4.1 纯板 / 纯膜（`plate4` / `membrane4`）的**契约层**测试。
 *
 * 这里钉的是 ADR-0029 的决策点，不是"能不能注册"：
 *  - 单元类型声明的结点数 / 分量语义 / 支持分量（板只收法向压力、膜只收面内牵引）；
 *  - 温度分量能力（板只收梯度、膜只收均匀升温）——非法组合必须显式拒绝；
 *  - 轴对齐平面校验（法向沿 ±X/±Y/±Z、平面性 ≤ 1e-9）——倾斜/翘曲 fail-closed；
 *  - 分析路径（仅线性静力 + 模态）——其它路径显式拒绝；
 *  - 畸形输入（缺坐标 / 非有限 / 退化）**报问题并继续**，不抛 TypeError。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  MEMBRANE4_ELEMENT_TYPE,
  PLATE4_ELEMENT_TYPE,
  ElementTypeRegistry,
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
  return types
}

function surfaceModel(
  type: 'plate4' | 'membrane4',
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
  for (const spec of [PLATE4_ELEMENT_TYPE, MEMBRANE4_ELEMENT_TYPE]) {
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
})

test('P4.1 温度能力：板只收梯度、膜只收均匀升温，其它类型没有温度状态量', () => {
  assert.deepEqual(temperatureCapabilityOf('plate4'), { uniform: false, gradient: true })
  assert.deepEqual(temperatureCapabilityOf('membrane4'), { uniform: true, gradient: false })
  assert.deepEqual(temperatureCapabilityOf('shell4'), { uniform: true, gradient: true })
  assert.equal(temperatureCapabilityOf('link'), undefined)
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

test('P4.1 倾斜面：IR 显式拒绝（inclined-surface-requires-p4-2 + 内核错误码）', () => {
  for (const type of ['plate4', 'membrane4'] as const) {
    const report = validateAnalysisModel(
      surfaceModel(type, { nodes: INCLINED }),
      registry(),
    )
    const issue = report.issues.find((candidate) => candidate.code === 'inclined-surface-requires-p4-2')
    assert.ok(issue, `${type} 的倾斜面必须被拒绝`)
    assert.match(issue.message, /INCLINED_SURFACE_NOT_SUPPORTED/)
    assert.match(issue.message, /P4\.2/)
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

test('P4.1 分析路径：非线性 / 屈曲 / P-Δ / 时程 / 施工阶段都被拒绝，模态允许', () => {
  // 每条用例只关心"类型是否允许"，spec 必须通过类型检查；参数合法性由别的
  // 测试覆盖（这里不重复断言）。
  const unsupported: readonly (readonly AnalysisCase[])[] = [
    [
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
  for (const cases of unsupported) {
    const report = validateAnalysisModel(surfaceModel('plate4', { cases }), registry())
    assert.ok(
      report.issues.some((issue) => issue.code === 'surface-element-analysis-unsupported'),
      `${String(cases[0]?.type)} 必须被拒绝`,
    )
  }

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
})
