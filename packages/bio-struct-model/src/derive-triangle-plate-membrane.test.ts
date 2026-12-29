/**
 * P4.2b：**三角面** + 面行为 `plate` / `membrane` 的派生测试（ADR-0046）。
 *
 * 钉住三角板 / 三角膜的派生契约：
 *  - `plate` / `membrane` + 3 个 `corners` → `plate3` / `membrane3`（线性静力 / 模态）；
 *  - 非线性静力 / 弧长 → `plate3-corotational` / `membrane3-corotational`；
 *  - 三角**壳**行为：`shell` + 3 角点线性派生 `shell3`、非线性派生 `shell3-corotational`；
 *  - 三角面 + `none`（只导荷）允许，按 3 个角点记录结点；
 *  - 三角板只接受法向压力 + 温度梯度，三角膜只接受面内牵引 + 均匀升温；
 *    共旋三角版任何温度都拒绝；
 *  - P-Δ / 屈曲 / 时程 / 反应谱 / 施工阶段显式拒绝并点名替代；
 *  - 四角面旧路径逐位不变（`plate4` / `membrane4`）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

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
import { materialOf, rectSurfaceSection } from './test-support.ts'

const SLAB_SECTION: SurfaceSection = rectSurfaceSection('sec-7', '板 t=200', 'mat-6', 0.2)

const C30: StructMaterial = materialOf({ id: 'mat-6', name: 'C30', kind: 'concrete', E: 3.0e10 })

/** 水平三角面（沿周边 1→2→3）：法向 n = +Z。 */
const TRIANGLE: readonly [Point3, Point3, Point3] = [
  [0, 0, 0],
  [6, 0, 0],
  [0, 4, 0],
]

/** 绕 X 抬起 60° 的三角面：法向不沿全局轴（倾斜面由内核自动局部基处理）。 */
const INCLINED: readonly [Point3, Point3, Point3] = [
  [0, 0, 0],
  [6, 0, 0],
  [0, 2, 4 * Math.sin(Math.PI / 3)],
]

const QUAD: readonly [Point3, Point3, Point3, Point3] = [
  [0, 0, 0],
  [6, 0, 0],
  [6, 4, 0],
  [0, 4, 0],
]

function single(
  id: number,
  name: string,
  loads: readonly Load[],
): Pick<StructModel, 'patterns' | 'loadCases'> {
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

function triangleModel(
  behavior: 'shell' | 'plate' | 'membrane' | 'none',
  corners: readonly [Point3, Point3, Point3] = TRIANGLE,
  patch: Partial<StructModel> = {},
): StructModel {
  return {
    name: '三角面',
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

function quadModel(
  behavior: 'plate' | 'membrane',
  corners: readonly [Point3, Point3, Point3, Point3] = QUAD,
  patch: Partial<StructModel> = {},
): StructModel {
  return {
    name: '四角面',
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

function nonlinearCase(solution?: 'arc-length' | 'p-delta'): Pick<StructModel, 'patterns' | 'loadCases'> {
  return {
    patterns: [{ id: 10, name: '非线性样式', kind: 'dead', loads: [] }],
    loadCases: [
      {
        name: '非线性',
        type: 'nonlinear-static',
        loads: [{ pattern: '非线性样式' }],
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-6,
          maxIterations: 10,
          loadApplication: 'full',
          ...(solution === undefined ? {} : { solution }),
        },
      },
    ],
  }
}

/* ───────────────────────── 单元选型 ───────────────────────── */

test('派生：三角面 + plate → plate3（3 结点，props = E/ν/t/density）', () => {
  const result = deriveAnalysisModel(triangleModel('plate'))
  const element = result.model.elements[0]
  assert.ok(element)
  assert.equal(element.type, 'plate3')
  assert.equal(element.nodes.length, 3)
  assert.deepEqual(element.nodes, [1, 2, 3])
  assert.equal(element.props?.['thickness'], 0.2)
  assert.equal(element.props?.['nu'], 0.2)
  assert.equal(element.props?.['E'], 3.0e10)
})

test('派生：三角面 + membrane → membrane3（3 结点）', () => {
  const result = deriveAnalysisModel(triangleModel('membrane'))
  assert.equal(result.model.elements[0]?.type, 'membrane3')
  assert.equal(result.model.elements[0]?.nodes.length, 3)
})

test('派生：三角面 + shell 仍是 shell3（P6.2 路径不变）', () => {
  const result = deriveAnalysisModel(triangleModel('shell'))
  assert.equal(result.model.elements[0]?.type, 'shell3')
  assert.equal(result.model.elements[0]?.nodes.length, 3)
})

test('派生：三角面 + none（只导荷）允许，孤立角点结点在没有结构连接时被剔除', () => {
  const result = deriveAnalysisModel(triangleModel('none'))
  assert.equal(result.model.elements.length, 0)
  assert.equal(result.memberToNodes.get(1)?.length ?? 0, 0)
})

test('派生：四角面旧路径逐位不变（plate4 / membrane4）', () => {
  assert.equal(deriveAnalysisModel(quadModel('plate')).model.elements[0]?.type, 'plate4')
  assert.equal(deriveAnalysisModel(quadModel('membrane')).model.elements[0]?.type, 'membrane4')
  assert.equal(deriveAnalysisModel(quadModel('plate')).model.elements[0]?.nodes.length, 4)
})

test('派生：倾斜三角面线性 / 模态派生线性三角板 / 膜（任意平面）', () => {
  const linear = deriveAnalysisModel(triangleModel('plate', INCLINED))
  assert.equal(linear.model.elements[0]?.type, 'plate3', '倾斜面由内核自动局部基处理，类型不变')
  const modal = deriveAnalysisModel(
    triangleModel('membrane', INCLINED, {
      loadCases: [
        {
          name: '模态',
          type: 'modal',
          spec: { type: 'modal', numModes: 6, method: 'eigen' },
        },
      ],
    }),
  )
  assert.equal(modal.model.elements[0]?.type, 'membrane3', '模态派生线性三角膜')
})

test('派生：非线性静力 / 弧长派生共旋三角板 / 膜', () => {
  const standard = deriveAnalysisModel(triangleModel('plate', TRIANGLE, nonlinearCase()))
  assert.equal(standard.model.elements[0]?.type, 'plate3-corotational')
  const arcLength = deriveAnalysisModel(
    triangleModel('membrane', TRIANGLE, nonlinearCase('arc-length')),
  )
  assert.equal(arcLength.model.elements[0]?.type, 'membrane3-corotational')
  assert.equal(arcLength.model.elements[0]?.props?.['thickness'], 0.2)
})

test('派生：三角面 + P-Δ 显式失败（点名分析类型与替代路径）', () => {
  assert.throws(
    () => deriveAnalysisModel(triangleModel('plate', TRIANGLE, nonlinearCase('p-delta'))),
    /surface-behavior-plate-analysis-unsupported[\s\S]*p-delta[\s\S]*plate3/,
  )
})

test('派生：三角板 / 膜 + 屈曲 / 时程 / 施工阶段显式拒绝（不静默按线性算）', () => {
  const cases: readonly DocumentLoadCase[] = [
    {
      name: '屈曲',
      type: 'buckling',
      spec: { type: 'buckling', numModes: 1, referenceCase: '恒载' },
    },
    {
      name: '时程',
      type: 'time-history',
      spec: {
        type: 'time-history',
        linearity: 'linear',
        method: 'direct',
        dt: 0.01,
        steps: 10,
      },
    },
    {
      name: '施工',
      type: 'staged-construction',
      spec: { type: 'staged-construction', stages: [{ name: 'S1', activates: [1] }] },
    },
  ]
  for (const behavior of ['plate', 'membrane'] as const) {
    for (const loadCase of cases) {
      assert.throws(
        () =>
          deriveAnalysisModel(
            triangleModel(behavior, TRIANGLE, {
              patterns: [{ id: 10, name: '样式', kind: 'dead', loads: [] }],
              loadCases: [loadCase],
            }),
          ),
        /surface-behavior-analysis-unsupported/,
        `${behavior} + ${loadCase.type} 必须 fail-closed`,
      )
    }
  }
})

test('派生：三角面 + shell 行为支持模态 / 非线性（shell3 与 shell3-corotational）', () => {
  const modal = deriveAnalysisModel(
    triangleModel('shell', TRIANGLE, {
      loadCases: [
        {
          name: '模态',
          type: 'modal',
          spec: { type: 'modal', numModes: 3, method: 'eigen' },
        },
      ],
    }),
  )
  assert.equal(modal.model.elements[0]?.type, 'shell3')

  const nonlinear = deriveAnalysisModel(triangleModel('shell', TRIANGLE, nonlinearCase()))
  assert.equal(nonlinear.model.elements[0]?.type, 'shell3-corotational')
  assert.equal(nonlinear.model.elements[0]?.nodes.length, 3)
  assert.ok(Math.abs(Number(nonlinear.model.elements[0]?.props?.['density']) - 2500) < 1e-9)
})

/* ───────────────────────── 面荷载 ───────────────────────── */

test('派生：三角板的法向压力只写分量 2；面内牵引显式失败', () => {
  const plate = deriveAnalysisModel(
    triangleModel(
      'plate',
      TRIANGLE,
      single(10, '楼面', [{ kind: 'surface', member: 1, direction: 'local-w', q: -5000 }]),
    ),
  )
  assert.deepEqual([...elementLoadsOf(plate)[0]!.components], [0, 0, -5000])

  assert.throws(
    () =>
      deriveAnalysisModel(
        triangleModel(
          'plate',
          TRIANGLE,
          single(10, '面内', [{ kind: 'surface', member: 1, direction: 'local-u', q: 800 }]),
        ),
      ),
    /surface-load-plate-in-plane-unsupported[\s\S]*纯板[\s\S]*没有膜刚度/,
  )
})

test('派生：三角膜的面内牵引只写分量 0/1；法向压力显式失败', () => {
  const membrane = deriveAnalysisModel(
    triangleModel(
      'membrane',
      TRIANGLE,
      single(10, '面内', [{ kind: 'surface', member: 1, direction: 'local-u', q: 800 }]),
    ),
  )
  assert.deepEqual([...elementLoadsOf(membrane)[0]!.components], [800, 0, 0])

  assert.throws(
    () =>
      deriveAnalysisModel(
        triangleModel(
          'membrane',
          TRIANGLE,
          single(10, '法向', [{ kind: 'surface', member: 1, direction: 'local-w', q: -5000 }]),
        ),
      ),
    /surface-load-membrane-normal-unsupported[\s\S]*纯膜[\s\S]*没有弯曲刚度/,
  )
})

/* ───────────────────────── 温度 ───────────────────────── */

test('派生：三角板只接受温度梯度、三角膜只接受均匀升温；不支持的分量自动忽略并警告', () => {
  const plate = deriveAnalysisModel(
    triangleModel('plate', TRIANGLE, temperatureCase({ dtUniform: 0, dtGradient: 20 })),
  )
  assert.equal(plate.model.cases?.[0]?.temperatureLoads?.[0]?.dtGradient, 20)
  const plateUniform = deriveAnalysisModel(
    triangleModel('plate', TRIANGLE, temperatureCase({ dtUniform: 10 })),
  )
  const plateWarning = plateUniform.warnings.find(
    (candidate) => candidate.code === 'temperature-load-auto-ignored',
  )
  assert.ok(plateWarning !== undefined)
  assert.match(plateWarning.message, /纯弯板/)
  assert.equal(plateUniform.model.cases?.[0]?.temperatureLoads?.length ?? 0, 0)

  const membrane = deriveAnalysisModel(
    triangleModel('membrane', TRIANGLE, temperatureCase({ dtUniform: 10 })),
  )
  assert.equal(membrane.model.cases?.[0]?.temperatureLoads?.[0]?.dtUniform, 10)
  const membraneGradient = deriveAnalysisModel(
    triangleModel('membrane', TRIANGLE, temperatureCase({ dtUniform: 0, dtGradient: 20 })),
  )
  const membraneWarning = membraneGradient.warnings.find(
    (candidate) => candidate.code === 'temperature-load-auto-ignored',
  )
  assert.ok(membraneWarning !== undefined)
  assert.match(membraneWarning.message, /纯膜/)
  assert.equal(membraneGradient.model.cases?.[0]?.temperatureLoads?.length ?? 0, 0)
})

test('派生：共旋三角板 / 膜任何温度自动忽略并警告（共旋版温度未实现）', () => {
  const temperatureLoad = (load: { readonly dtUniform: number; readonly dtGradient?: number }): Load => ({
    kind: 'temperature',
    member: 1,
    alpha: 1.2e-5,
    ...load,
  })
  for (const behavior of ['plate', 'membrane'] as const) {
    for (const load of [{ dtUniform: 10 }, { dtUniform: 0, dtGradient: 20 }]) {
      const result = deriveAnalysisModel(
        triangleModel(behavior, TRIANGLE, {
          patterns: [
            { id: 10, name: '非线性样式', kind: 'dead', loads: [] },
            { id: 11, name: '温度样式', kind: 'dead', loads: [temperatureLoad(load)] },
          ],
          loadCases: [
            {
              name: '非线性',
              type: 'nonlinear-static',
              loads: [{ pattern: '非线性样式' }, { pattern: '温度样式' }],
              spec: {
                type: 'nonlinear-static',
                numSteps: 10,
                tolerance: 1e-6,
                maxIterations: 10,
                loadApplication: 'full',
              },
            },
          ],
        }),
      )
      const warning = result.warnings.find(
        (candidate) => candidate.code === 'temperature-load-auto-ignored',
      )
      assert.ok(warning !== undefined, `${behavior} + 共旋 + 温度应产生自动忽略警告`)
      assert.match(warning.message, /共旋纯板 \/ 膜/)
      assert.equal(result.model.cases?.[0]?.temperatureLoads?.length ?? 0, 0)
    }
  }
})

/* ───────────────────────── 旧路径 inputHash 冻结 ───────────────────────── */

/**
 * 旧四角面 / 三角壳的派生 IR 哈希（P4.2b **之前**，HEAD 1970095 计算）。
 *
 * 三角板 / 三角膜的接入只应影响"三角面 + plate/membrane"这一类模型：
 * 四边壳 / 四边纯板 / 四边纯膜必须逐位不变。三角壳的哈希因荷载对齐（density
 * 写入 props）按预期更新；其余三个仍是 P4.2b 之前的冻结值。
 */
test('派生：旧四角面 IR 哈希冻结，三角壳哈希随 density 对齐更新', async () => {
  const { hashAnalysisModel } = await import('@building-in-one/bio-struct-analysis')
  const cases = {
    patterns: [{ id: 10, name: '恒载样式', kind: 'dead' as const, loads: [] }],
    loadCases: [
      {
        name: '恒载',
        type: 'linear-static' as const,
        spec: { type: 'linear-static' as const },
        loads: [{ pattern: '恒载样式' }],
      },
    ],
  }
  // 与冻结值对应的夹具：材料带 density（否则 props 里没有 density）。
  const materialWithDensity: StructMaterial = materialOf({ id: 'mat-6', name: 'C30', kind: 'concrete', E: 3.0e10, density: 2500 })
  const surface = (
    corners: readonly [Point3, Point3, Point3, Point3] | readonly [Point3, Point3, Point3],
    behavior?: 'plate' | 'membrane',
  ): StructModel => ({
    name: 'legacy',
    frameSections: [],
    surfaceSections: [SLAB_SECTION],
    solidSections: [],
    materials: [materialWithDensity],
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: 'sec-7',
        points: [corners[0], corners[2]],
        corners,
        ...(behavior === undefined ? {} : { surface: { behavior } }),
      },
    ],
    ...cases,
  })
  const quad = QUAD
  const triangle = TRIANGLE
  const probes: readonly {
    readonly label: string
    readonly model: StructModel
    readonly hash: string
  }[] = [
    { label: 'shell4', model: surface(quad), hash: '7deaf2a8' },
    { label: 'plate4', model: surface(quad, 'plate'), hash: '1b83d8ba' },
    { label: 'membrane4', model: surface(quad, 'membrane'), hash: '526c56d3' },
    // 三角壳荷载入口与 shell4 对齐后 props 多了 density（有意的 IR 变更）。
    { label: 'shell3', model: surface(triangle), hash: 'd3ac8e9e' },
  ]
  for (const probe of probes) {
    const result = deriveAnalysisModel(probe.model)
    assert.equal(
      hashAnalysisModel(result.model),
      probe.hash,
      `${probe.label} 的派生 IR 哈希必须与 P4.2b 之前逐位一致`,
    )
  }
})
