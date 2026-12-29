/**
 * P4.1 / P4.2：面行为 `plate` / `membrane` 的**派生**测试。
 *
 * 钉住 ADR-0029 / ADR-0041 的派生契约：
 *  - `plate` / `membrane` → 线性 `plate4` / `membrane4`（线性静力 / 模态）；
 *  - 非线性静力 / 弧长 → 共旋 `plate4-corotational` / `membrane4-corotational`；
 *  - 几何仍是 `corners` 四角点，**倾斜 / 竖直平面现在允许**（P4.2 内核自动结点
 *    局部基），只有**翘曲（非平面）**四边形仍显式失败；
 *  - 荷载只投影到该类型支持的分量（板: 法向压力；膜: 面内牵引），
 *    非法分量**派生期**失败，不静默丢弃；
 *  - 温度分量受限（板只梯度、膜只均匀；共旋版任何温度都拒绝）；
 *  - P-Δ / 屈曲 / 时程 / 阶段派生期显式拒绝并点名替代；
 *  - 支座 `Support.axes` 与纯板 / 纯膜互斥（内核自动局部基）；
 *  - 混合模型（板 + 框架）不产生任何人工约束——自动约束是内核行为。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { hashAnalysisModel } from '@building-in-one/bio-struct-analysis'
import type {
  DocumentLoadCase,
  ElementLoad,
  Load,
  StructMaterial,
  Point3,
  SurfaceSection,
} from '@building-in-one/bio-struct-analysis'

import { deriveAnalysisModel } from './derive.ts'
import type { DerivationResult } from './derive.ts'
import type { StructModel } from './model.ts'
import { rectFrameSection, materialOf, rectSurfaceSection } from './test-support.ts'

const SLAB_SECTION: SurfaceSection = rectSurfaceSection('sec-7', '板 t=200', 'mat-6', 0.2)

const C30: StructMaterial = materialOf({ id: 'mat-6', name: 'C30', kind: 'concrete', E: 3.0e10 })

/** 水平板四角点（沿周边 1→2→3→4）：法向 n = +Z。 */
const HORIZONTAL: readonly [Point3, Point3, Point3, Point3] = [
  [0, 0, 0],
  [6, 0, 0],
  [6, 4, 0],
  [0, 4, 0],
]

/** 竖向墙（X–Z 平面）：法向 n = −Y（面内是 X / Z）。 */
const VERTICAL: readonly [Point3, Point3, Point3, Point3] = [
  [0, 0, 0],
  [4, 0, 0],
  [4, 0, 3],
  [0, 0, 3],
]

/** 绕 X 抬起 60° 的板：法向 `(0, −sin60°, cos60°)`，不沿全局轴。 */
const INCLINED: readonly [Point3, Point3, Point3, Point3] = [
  [0, 0, 0],
  [6, 0, 0],
  [6, 2, 4 * Math.sin(Math.PI / 3)],
  [0, 2, 4 * Math.sin(Math.PI / 3)],
]

function single(id: number, name: string, loads: readonly Load[]): Pick<StructModel, 'patterns' | 'loadCases'> {
  return {
    patterns: [{ id, name: `${name}样式`, kind: 'dead', loads }],
    loadCases: [
      {
        name,
        type: 'linear-static',
        loads: [{ pattern: `${name}样式` }],
        spec: { type: 'linear-static' },
      },
    ],
  }
}

function surfaceModel(
  behavior: 'shell' | 'plate' | 'membrane',
  corners: readonly [Point3, Point3, Point3, Point3] = HORIZONTAL,
  patch: Partial<StructModel> = {},
): StructModel {
  return {
    name: '板',
    frameSections: [],
    surfaceSections: [SLAB_SECTION],
    solidSections: [],
    materials: [C30],
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: 'sec-7',
        points: [corners[0], corners[2]],
        corners,
        surface: { behavior },
      },
    ],
    ...patch,
  }
}

function elementLoadsOf(result: DerivationResult, index = 0): readonly ElementLoad[] {
  return result.model.cases?.[index]?.elementLoads ?? []
}

function temperatureCase(
  load: { readonly dtUniform: number; readonly dtGradient?: number },
): Pick<StructModel, 'patterns' | 'loadCases'> {
  const temperature: Load = { kind: 'temperature', member: 1, alpha: 1.2e-5, ...load }
  return single(10, '温度', [temperature])
}

test('派生：plate → plate4，4 结点来自 corners，props 只含 E/ν/t', () => {
  const result = deriveAnalysisModel(surfaceModel('plate'))
  const element = result.model.elements[0]
  assert.ok(element)
  assert.equal(element.type, 'plate4')
  assert.equal(element.nodes.length, 4)
  assert.equal(element.props?.['thickness'], 0.2)
  assert.equal(element.props?.['nu'], 0.2, '材料没给 ν 时壳路径缺省 0.2')
  assert.equal(element.props?.['E'], 3.0e10, 'E 由 deriveAnalysisModel 统一补进 props')
})

test('派生：membrane → membrane4；plate / membrane 不再抛 not-implemented', () => {
  const result = deriveAnalysisModel(surfaceModel('membrane'))
  assert.equal(result.model.elements[0]?.type, 'membrane4')
})

test('派生：板的法向压力只写分量 2；膜的面内牵引只写分量 0/1', () => {
  const plate = deriveAnalysisModel(
    surfaceModel('plate', HORIZONTAL, single(10, '楼面', [{ kind: 'surface', member: 1, direction: 'local-w', q: -5000 }])),
  )
  assert.deepEqual([...elementLoadsOf(plate)[0]!.components], [0, 0, -5000])

  const membrane = deriveAnalysisModel(
    surfaceModel('membrane', HORIZONTAL, single(10, '面内', [{ kind: 'surface', member: 1, direction: 'local-u', q: 800 }])),
  )
  assert.deepEqual([...elementLoadsOf(membrane)[0]!.components], [800, 0, 0])
})

test('派生：倾斜 / 竖直面线性派生成功（P4.2 去掉轴对齐限制）', () => {
  for (const behavior of ['plate', 'membrane'] as const) {
    const inclined = deriveAnalysisModel(surfaceModel(behavior, INCLINED))
    assert.equal(
      inclined.model.elements[0]?.type,
      behavior === 'plate' ? 'plate4' : 'membrane4',
      `${behavior} 的倾斜面线性分析应派生线性单元（自动局部基由内核生成）`,
    )
    const vertical = deriveAnalysisModel(surfaceModel(behavior, VERTICAL))
    assert.ok(vertical.model.elements[0], `${behavior} 的竖直面也应派生成功`)
  }
})

test('派生：翘曲（非平面）四边形仍显式失败，点名构件与平面性', () => {
  // 第 3 个角点抬离平面：|e1·e3| > 1e-9。
  const warped: readonly [Point3, Point3, Point3, Point3] = [
    [0, 0, 0],
    [6, 0, 0],
    [6, 4, 1],
    [0, 4, 0],
  ]
  for (const behavior of ['plate', 'membrane'] as const) {
    assert.throws(
      () => deriveAnalysisModel(surfaceModel(behavior, warped)),
      new RegExp(
        `surface-warped-unsupported[\\s\\S]*构件 1[\\s\\S]*${behavior}[\\s\\S]*平面`,
      ),
      `${behavior} 的翘曲面必须在派生期失败`,
    )
  }
})

test('派生：板的面内牵引 / 膜的法向压力派生期显式失败（不静默丢弃）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        surfaceModel('plate', VERTICAL, single(10, '面内', [{ kind: 'surface', member: 1, direction: 'local-u', q: 1000 }])),
      ),
    /surface-load-plate-in-plane-unsupported[\s\S]*纯板[\s\S]*没有膜刚度/,
  )
  assert.throws(
    () =>
      deriveAnalysisModel(
        surfaceModel('membrane', HORIZONTAL, single(10, '法向', [{ kind: 'surface', member: 1, direction: 'local-w', q: -5000 }])),
      ),
    /surface-load-membrane-normal-unsupported[\s\S]*纯膜[\s\S]*没有弯曲刚度/,
  )
})

test('派生：纯板只接受温度梯度、纯膜只接受均匀升温；另一个分量自动忽略并警告', () => {
  // 板 + 梯度：合法（dtUniform = 0）。
  const plate = deriveAnalysisModel(
    surfaceModel('plate', HORIZONTAL, temperatureCase({ dtUniform: 0, dtGradient: 20 })),
  )
  assert.equal(plate.model.cases?.[0]?.temperatureLoads?.[0]?.dtGradient, 20)
  const plateUniform = deriveAnalysisModel(
    surfaceModel('plate', HORIZONTAL, temperatureCase({ dtUniform: 10 })),
  )
  const plateWarning = plateUniform.warnings.find(
    (candidate) => candidate.code === 'temperature-load-auto-ignored',
  )
  assert.ok(plateWarning !== undefined)
  assert.match(plateWarning.message, /纯弯板/)
  assert.equal(plateUniform.model.cases?.[0]?.temperatureLoads?.length ?? 0, 0)

  // 膜 + 均匀升温：合法（无梯度）。
  const membrane = deriveAnalysisModel(
    surfaceModel('membrane', HORIZONTAL, temperatureCase({ dtUniform: 10 })),
  )
  assert.equal(membrane.model.cases?.[0]?.temperatureLoads?.[0]?.dtUniform, 10)
  const membraneGradient = deriveAnalysisModel(
    surfaceModel('membrane', HORIZONTAL, temperatureCase({ dtUniform: 0, dtGradient: 20 })),
  )
  const membraneWarning = membraneGradient.warnings.find(
    (candidate) => candidate.code === 'temperature-load-auto-ignored',
  )
  assert.ok(membraneWarning !== undefined)
  assert.match(membraneWarning.message, /纯膜/)
  assert.equal(membraneGradient.model.cases?.[0]?.temperatureLoads?.length ?? 0, 0)
})

test('派生：ignored 的温度 / 应变荷载不参与计算（不静默丢，文档保留 ignored 状态）', () => {
  const ignoredTemperature: Load = {
    kind: 'temperature',
    member: 1,
    dtUniform: 10,
    alpha: 1.2e-5,
    ignored: true,
  }
  const plateTemperature = deriveAnalysisModel(
    surfaceModel('plate', HORIZONTAL, single(10, '温度', [ignoredTemperature])),
  )
  assert.equal(plateTemperature.model.cases?.[0]?.temperatureLoads, undefined)

  const ignoredStrain: Load = {
    kind: 'strain',
    member: 1,
    eps: [1e-3, 0, 0],
    ignored: true,
  }
  const plateStrain = deriveAnalysisModel(
    surfaceModel('plate', HORIZONTAL, single(10, '应变', [ignoredStrain])),
  )
  assert.equal(plateStrain.model.cases?.[0]?.initialStrain2DLoads, undefined)
})

test('派生：壳（shell4）同时接受均匀升温与梯度，写进 IR temperatureLoads', () => {
  // 面构件的默认行为是 shell：均匀升温 → 面内约束应变；梯度 → 沿板厚曲率。
  // 两者内核 setElementTemperature 都已实现，派生不得把它们误拒。
  const uniform = deriveAnalysisModel(
    surfaceModel('shell', HORIZONTAL, temperatureCase({ dtUniform: 20 })),
  )
  assert.equal(uniform.model.elements[0]?.type, 'shell4')
  assert.deepEqual(uniform.model.cases?.[0]?.temperatureLoads, [
    { element: 1, dtUniform: 20, alpha: 1.2e-5 },
  ])

  const gradient = deriveAnalysisModel(
    surfaceModel('shell', HORIZONTAL, temperatureCase({ dtUniform: 0, dtGradient: 12 })),
  )
  assert.deepEqual(gradient.model.cases?.[0]?.temperatureLoads, [
    { element: 1, dtUniform: 0, dtGradient: 12, alpha: 1.2e-5 },
  ])
})

/** 面应变荷载的样式 + 工况（可带样式系数）。 */
function strainCase(
  eps: readonly [number, number, number],
  factor = 1,
): Pick<StructModel, 'patterns' | 'loadCases'> {
  const strain: Load = { kind: 'strain', member: 1, eps }
  return {
    patterns: [{ id: 10, name: '应变样式', kind: 'dead', loads: [strain] }],
    loadCases: [
      {
        name: '应变',
        type: 'linear-static',
        loads: [{ pattern: '应变样式', factor }],
        spec: { type: 'linear-static' },
      },
    ],
  }
}

test('派生：面应变荷载按 memberToElements 展开到壳 / 膜，写进 initialStrain2DLoads', () => {
  for (const behavior of ['shell', 'membrane'] as const) {
    const result = deriveAnalysisModel(surfaceModel(behavior, HORIZONTAL, strainCase([1e-3, -2e-4, 5e-5])))
    const element = result.model.elements[0]
    assert.ok(element)
    assert.deepEqual(result.model.cases?.[0]?.initialStrain2DLoads, [
      { element: element.id, ex: 1e-3, ey: -2e-4, gxy: 5e-5 },
    ])
    // 与杆系标量初应变分属两个字段，互不覆盖。
    assert.equal(result.model.cases?.[0]?.initialStrainLoads, undefined)
  }
})

test('派生：面应变乘以样式系数；eps 全 0 / 非有限仍失败，纯弯板自动忽略并警告', () => {
  const scaled = deriveAnalysisModel(surfaceModel('shell', HORIZONTAL, strainCase([1e-3, 0, 0], 2)))
  assert.equal(scaled.model.cases?.[0]?.initialStrain2DLoads?.[0]?.ex, 2e-3)
  assert.equal(scaled.model.cases?.[0]?.initialStrain2DLoads?.[0]?.ey, 0)

  assert.throws(
    () => deriveAnalysisModel(surfaceModel('shell', HORIZONTAL, strainCase([0, 0, 0]))),
    /strain-eps-empty/,
  )
  assert.throws(
    () =>
      deriveAnalysisModel(
        surfaceModel('shell', HORIZONTAL, strainCase([Number.NaN, 0, 0])),
      ),
    /strain-eps-invalid/,
  )
  // 纯弯板没有膜自由度：整条自动忽略并警告，不静默当"没有应变"。
  const plate = deriveAnalysisModel(
    surfaceModel('plate', HORIZONTAL, strainCase([1e-3, 0, 0])),
  )
  const plateWarning = plate.warnings.find(
    (candidate) => candidate.code === 'strain-load-auto-ignored',
  )
  assert.ok(plateWarning !== undefined)
  assert.match(plateWarning.message, /纯弯板/)
  assert.equal(plate.model.cases?.[0]?.initialStrain2DLoads?.length ?? 0, 0)
})

test('派生：面应变进 inputHash（换分量 = 换输入）', () => {
  const first = deriveAnalysisModel(surfaceModel('shell', HORIZONTAL, strainCase([1e-3, 0, 0])))
  const second = deriveAnalysisModel(surfaceModel('shell', HORIZONTAL, strainCase([1e-3, 0, 1e-5])))
  assert.notEqual(hashAnalysisModel(first.model), hashAnalysisModel(second.model))
  assert.equal(
    hashAnalysisModel(first.model),
    hashAnalysisModel(deriveAnalysisModel(surfaceModel('shell', HORIZONTAL, strainCase([1e-3, 0, 0]))).model),
    '同一输入两次派生哈希必须一致',
  )
})

test('派生：非线性 / 弧长派生共旋板 / 膜（P4.2 选型）', () => {
  const nonlinearCase: DocumentLoadCase = {
    name: '非线性',
    type: 'nonlinear-static',
    loads: [{ pattern: '非线性样式' }],
    spec: {
      type: 'nonlinear-static',
      numSteps: 10,
      tolerance: 1e-6,
      maxIterations: 10,
      loadApplication: 'full',
    },
  }
  for (const behavior of ['plate', 'membrane'] as const) {
    const model = surfaceModel(behavior, INCLINED, {
      patterns: [{ id: 10, name: '非线性样式', kind: 'dead', loads: [] }],
      loadCases: [nonlinearCase],
    })
    const result = deriveAnalysisModel(model)
    assert.equal(
      result.model.elements[0]?.type,
      behavior === 'plate' ? 'plate4-corotational' : 'membrane4-corotational',
      `${behavior} 的非线性分析应派生共旋版`,
    )
    assert.equal(result.model.elements[0]?.props?.['thickness'], 0.2)
  }

  // 弧长法同样派共旋版。
  const arcLength = surfaceModel('plate', HORIZONTAL, {
    patterns: [{ id: 10, name: '非线性样式', kind: 'dead', loads: [] }],
    loadCases: [
      {
        name: '弧长',
        type: 'nonlinear-static',
        loads: [{ pattern: '非线性样式' }],
        spec: {
          type: 'nonlinear-static',
          solution: 'arc-length',
          numSteps: 10,
          tolerance: 1e-6,
          maxIterations: 10,
          loadApplication: 'full',
        },
      },
    ],
  })
  assert.equal(deriveAnalysisModel(arcLength).model.elements[0]?.type, 'plate4-corotational')
})

test('派生：P-Δ / 屈曲 / 时程 / 施工阶段显式拒绝纯板 / 纯膜（点名替代）', () => {
  const pDelta: DocumentLoadCase = {
    name: '二阶',
    type: 'nonlinear-static',
    loads: [{ pattern: '样式' }],
    spec: {
      type: 'nonlinear-static',
      solution: 'p-delta',
      numSteps: 10,
      tolerance: 1e-6,
      maxIterations: 10,
      loadApplication: 'full',
    },
  }
  const unsupportedCases: readonly {
    readonly label: string
    readonly loadCase: DocumentLoadCase
    readonly expected: RegExp
  }[] = [
    {
      label: 'p-delta',
      loadCase: pDelta,
      expected: /surface-behavior-plate-analysis-unsupported[\s\S]*p-delta/,
    },
    {
      label: 'buckling',
      loadCase: {
        name: '屈曲',
        type: 'buckling',
        loads: [{ pattern: '样式' }],
        spec: { type: 'buckling', numModes: 1, method: 'eigen', referenceCase: '样式' },
      } as DocumentLoadCase,
      expected: /surface-behavior-analysis-unsupported[\s\S]*buckling/,
    },
    {
      label: 'time-history',
      loadCase: {
        name: '时程',
        type: 'time-history',
        loads: [{ pattern: '样式' }],
        spec: { type: 'time-history', method: 'direct', linearity: 'linear', dt: 0.01, steps: 10 },
      } as DocumentLoadCase,
      expected: /surface-behavior-analysis-unsupported[\s\S]*time-history/,
    },
    {
      label: 'staged-construction',
      loadCase: {
        name: '阶段',
        type: 'staged-construction',
        loads: [{ pattern: '样式' }],
        spec: { type: 'staged-construction', stages: [{ name: '阶段 1' }] },
      } as DocumentLoadCase,
      expected: /surface-behavior-analysis-unsupported[\s\S]*staged-construction/,
    },
  ]
  for (const { label, loadCase, expected } of unsupportedCases) {
    const model = surfaceModel('plate', HORIZONTAL, {
      patterns: [{ id: 10, name: '样式', kind: 'dead', loads: [] }],
      loadCases: [loadCase],
    })
    assert.throws(() => deriveAnalysisModel(model), expected, `${label} 必须在派生期显式失败`)
  }
})

test('派生：共旋板 / 膜 + 任意温度自动忽略并警告（共旋版温度未实现）', () => {
  const nonlinearCase: DocumentLoadCase = {
    name: '非线性温度',
    type: 'nonlinear-static',
    loads: [{ pattern: '温度样式' }],
    spec: {
      type: 'nonlinear-static',
      numSteps: 10,
      tolerance: 1e-6,
      maxIterations: 10,
      loadApplication: 'full',
    },
  }
  for (const load of [
    { dtUniform: 10 },
    { dtUniform: 0, dtGradient: 20 },
  ] as const) {
    const model = surfaceModel('plate', HORIZONTAL, {
      patterns: [
        {
          id: 10,
          name: '温度样式',
          kind: 'temperature',
          loads: [{ kind: 'temperature', member: 1, alpha: 1.2e-5, ...load }],
        },
      ],
      loadCases: [nonlinearCase],
    })
    const result = deriveAnalysisModel(model)
    const warning = result.warnings.find(
      (candidate) => candidate.code === 'temperature-load-auto-ignored',
    )
    assert.ok(warning !== undefined)
    assert.match(warning.message, /共旋纯板 \/ 膜/)
    assert.equal(result.model.cases?.[0]?.temperatureLoads?.length ?? 0, 0)
  }
})

test('派生：支座 axes 与纯板 / 纯膜互斥（点名去掉 axes 或改用 shell）', () => {
  const model = surfaceModel('plate', INCLINED, {
    supports: [
      {
        id: 1,
        target: { kind: 'member-end', member: 1, end: 'i' },
        preset: 'fixed',
        axes: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] },
      },
    ],
  })
  assert.throws(
    () => deriveAnalysisModel(model),
    /plate-membrane-restraint-axes-unsupported[\s\S]*自动局部基[\s\S]*去掉 axes（csys）或改用 shell/,
  )
})

test('派生：板 + 框架混合模型不产生任何人工约束 / 不改结点集', () => {
  const mixed: StructModel = {
    name: '板 + 框架',
    frameSections: [rectFrameSection('sec-8', '梁 300×600', 'mat-6', 0.3, 0.6)],
    surfaceSections: [SLAB_SECTION],
    solidSections: [],
    materials: [C30],
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: 'sec-7',
        points: [HORIZONTAL[0], HORIZONTAL[2]],
        corners: HORIZONTAL,
        surface: { behavior: 'plate' },
      },
      {
        id: 2,
        kind: 'frame',
        sectionId: 'sec-8',
        // 梁与板共享左上角点（0,0,0）→ 派生结点合并，混合节点由内核处理。
        points: [
          [0, 0, 0],
          [0, 4, 0],
        ],
      },
    ],
  }
  const result = deriveAnalysisModel(mixed)
  assert.deepEqual(result.model.restraints ?? [], [], '派生层不得替纯板/纯膜加任何约束')
  const plate = result.model.elements.find((element) => element.type === 'plate4')
  const beam = result.model.elements.find((element) => element.type === 'frame3d')
  assert.ok(plate && beam)
  assert.ok(
    plate.nodes.filter((node) => beam.nodes.includes(node)).length >= 1,
    '板与框架必须共享结点（否则"混合模型"用例没有意义）',
  )
})
