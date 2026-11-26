/**
 * P4.1：面行为 `plate` / `membrane` 的**派生**测试。
 *
 * 钉住 ADR-0029 的派生契约：
 *  - `plate` → `plate4`、`membrane` → `membrane4`（独立 IR 类型，不再 fail-closed）；
 *  - 几何仍是 `corners` 四角点，但**仅轴对齐平面**（倾斜 / 翘曲显式失败，
 *    错误点名构件 id、行为、法向）；
 *  - 荷载只投影到该类型支持的分量（板: 法向压力；膜: 面内牵引），
 *    非法分量**派生期**失败，不静默丢弃；
 *  - 温度分量受限（板只梯度、膜只均匀）；
 *  - 非线性 / 弧长 / P-Δ 派生期拒绝（纯板 / 纯膜只有线性刚度，P4.2 才有共旋）；
 *  - 混合模型（板 + 框架）不产生任何人工约束——自动约束是内核行为。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type {
  DocumentLoadCase,
  ElementLoad,
  Load,
  LoadPattern,
  MaterialDef,
  Point3,
  SectionDef,
} from '@zhuoju36/bio-struct-analysis'

import { deriveAnalysisModel } from './derive.ts'
import type { DerivationResult } from './derive.ts'
import type { StructModel } from './model.ts'

const SLAB_SECTION: SectionDef = {
  id: 7,
  name: '板 t=200',
  shape: 'rect',
  params: { thickness: 0.2 },
}

const C30: MaterialDef = { id: 6, name: 'C30', kind: 'concrete', E: 3.0e10 }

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
  behavior: 'plate' | 'membrane',
  corners: readonly [Point3, Point3, Point3, Point3] = HORIZONTAL,
  patch: Partial<StructModel> = {},
): StructModel {
  return {
    name: '板',
    sections: [SLAB_SECTION],
    materials: [C30],
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: 7,
        materialId: 6,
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
    surfaceModel('plate', HORIZONTAL, single(10, '楼面', [{ kind: 'surface', member: 1, direction: 'local-z', q: -5000 }])),
  )
  assert.deepEqual([...elementLoadsOf(plate)[0]!.components], [0, 0, -5000])

  const membrane = deriveAnalysisModel(
    surfaceModel('membrane', HORIZONTAL, single(10, '面内', [{ kind: 'surface', member: 1, direction: 'local-x', q: 800 }])),
  )
  assert.deepEqual([...elementLoadsOf(membrane)[0]!.components], [800, 0, 0])
})

test('派生：倾斜面显式失败，点名构件 / 行为 / 法向（inclined-surface-requires-p4-2）', () => {
  for (const behavior of ['plate', 'membrane'] as const) {
    assert.throws(
      () => deriveAnalysisModel(surfaceModel(behavior, INCLINED)),
      new RegExp(
        `inclined-surface-requires-p4-2[\\s\\S]*构件 1[\\s\\S]*${behavior}[\\s\\S]*法向 e3[\\s\\S]*P4\\.2`,
      ),
      `${behavior} 的倾斜面必须在派生期失败`,
    )
  }
})

test('派生：板的面内牵引 / 膜的法向压力派生期显式失败（不静默丢弃）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        surfaceModel('plate', VERTICAL, single(10, '面内', [{ kind: 'surface', member: 1, direction: 'local-x', q: 1000 }])),
      ),
    /surface-load-plate-in-plane-unsupported[\s\S]*纯板[\s\S]*没有膜刚度/,
  )
  assert.throws(
    () =>
      deriveAnalysisModel(
        surfaceModel('membrane', HORIZONTAL, single(10, '法向', [{ kind: 'surface', member: 1, direction: 'local-z', q: -5000 }])),
      ),
    /surface-load-membrane-normal-unsupported[\s\S]*纯膜[\s\S]*没有弯曲刚度/,
  )
})

test('派生：纯板只接受温度梯度、纯膜只接受均匀升温，另一个分量显式失败', () => {
  // 板 + 梯度：合法（dtUniform = 0）。
  const plate = deriveAnalysisModel(
    surfaceModel('plate', HORIZONTAL, temperatureCase({ dtUniform: 0, dtGradient: 20 })),
  )
  assert.equal(plate.model.cases?.[0]?.temperatureLoads?.[0]?.dtGradient, 20)
  assert.throws(
    () =>
      deriveAnalysisModel(
        surfaceModel('plate', HORIZONTAL, temperatureCase({ dtUniform: 10 })),
      ),
    /temperature-plate-uniform-unsupported/,
  )

  // 膜 + 均匀升温：合法（无梯度）。
  const membrane = deriveAnalysisModel(
    surfaceModel('membrane', HORIZONTAL, temperatureCase({ dtUniform: 10 })),
  )
  assert.equal(membrane.model.cases?.[0]?.temperatureLoads?.[0]?.dtUniform, 10)
  assert.throws(
    () =>
      deriveAnalysisModel(
        surfaceModel('membrane', HORIZONTAL, temperatureCase({ dtUniform: 0, dtGradient: 20 })),
      ),
    /temperature-membrane-gradient-unsupported/,
  )
})

test('派生：非线性 / 弧长 / P-Δ 下纯板 / 纯膜的单元选型显式拒绝', () => {
  const cases: readonly DocumentLoadCase[] = [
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
      },
    },
  ]
  const model = surfaceModel('plate', HORIZONTAL, {
    patterns: [{ id: 10, name: '非线性样式', kind: 'dead', loads: [] }],
    loadCases: cases,
  })
  assert.throws(
    () => deriveAnalysisModel(model),
    /surface-behavior-plate-analysis-unsupported[\s\S]*nonlinear-static[\s\S]*线性静力/,
  )
})

test('派生：板 + 框架混合模型不产生任何人工约束 / 不改结点集', () => {
  const mixed: StructModel = {
    name: '板 + 框架',
    sections: [SLAB_SECTION, { id: 8, name: '梁 300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } }],
    materials: [C30],
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: 7,
        materialId: 6,
        points: [HORIZONTAL[0], HORIZONTAL[2]],
        corners: HORIZONTAL,
        surface: { behavior: 'plate' },
      },
      {
        id: 2,
        kind: 'frame',
        sectionId: 8,
        materialId: 6,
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
