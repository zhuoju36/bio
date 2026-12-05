/**
 * P4-B：面行为 `tension-membrane`（**张拉膜**：只拉 + 预张力 + 几何非线性）的派生测试。
 *
 * 钉住契约：
 *  - `tension-membrane` → `tension-membrane4`（4 结点；3 平动 / 结点由内核单元声明）；
 *  - **只允许 nonlinear-static**：linear / modal / p-delta / arc-length / 其它全部
 *    派生期显式失败并点名替代（不静默按线弹膜算）；
 *  - **三角面显式拒绝**：内核只有四边形 TL 膜（`tension-membrane4`），三角张拉膜未实现；
 *  - 预张力来自**面截面** `prestrainX / prestrainY`（无量纲、**负值 = 预张**）：
 *    张拉膜写进单元 props（零值不写键）；其它面行为引用带预张力的截面显式失败；
 *  - 面荷载与壳同一套分量（q1/q2/q3）：张拉膜**可以**承法向压力（预张力几何刚度），
 *    这是它与 `membrane`（无横向刚度）最关键的差别。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type {
  DocumentLoadCase,
  Load,
  Point3,
  StructMaterial,
  SurfaceSection,
} from '@building-in-one/bio-struct-analysis'

import { deriveAnalysisModel } from './derive.ts'
import type { StructModel } from './model.ts'
import { materialOf, rectSurfaceSection } from './test-support.ts'

/** nonlinear-static 的完整 spec（力控制 standard）。 */
const NONLINEAR_SPEC = {
  type: 'nonlinear-static' as const,
  numSteps: 10,
  tolerance: 1e-8,
  maxIterations: 30,
  loadApplication: 'incremental' as const,
  solution: 'standard' as const,
}

const MAT: StructMaterial = materialOf({
  id: 'mat-1',
  name: '膜材 PVC',
  kind: 'other',
  E: 1.0e9,
})

const MEMBRANE_SECTION: SurfaceSection = {
  ...rectSurfaceSection('sec-9', '张拉膜 t=1mm', 'mat-1', 0.001, 'other'),
  prestrainX: -0.01,
  prestrainY: -0.01,
}

/** 10×10 m 水平方膜（四角点逆时针，法向 +Z）。 */
const SQUARE: readonly [Point3, Point3, Point3, Point3] = [
  [0, 0, 0],
  [10, 0, 0],
  [10, 10, 0],
  [0, 10, 0],
]

/** 三角面（3 角点）。 */
const TRIANGLE: readonly Point3[] = [
  [0, 0, 0],
  [10, 0, 0],
  [0, 10, 0],
]

function nonlinearCase(name: string): Pick<StructModel, 'patterns' | 'loadCases'> {
  const loadCase: DocumentLoadCase = {
    name,
    type: 'nonlinear-static',
    loads: [{ pattern: `${name}样式` }],
    spec: NONLINEAR_SPEC,
  }
  return {
    // 派生不允许空工况（`case-loads-empty`）：给一个小结点力，只为让工况成立。
    patterns: [
      {
        id: 7,
        name: `${name}样式`,
        kind: 'dead',
        loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: 1000 } }],
      },
    ],
    loadCases: [loadCase],
  }
}

function surfaceModel(
  behavior: string,
  corners: readonly Point3[] = SQUARE,
  patch: Partial<StructModel> = {},
): StructModel {
  return {
    name: '张拉膜',
    frameSections: [],
    surfaceSections: [MEMBRANE_SECTION],
    solidSections: [],
    materials: [MAT],
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: 'sec-9',
        points: [corners[0]!, corners[2]!],
        corners: corners as readonly [Point3, Point3, Point3, Point3],
        surface: { behavior: behavior as never },
      },
    ],
    ...patch,
  }
}

function surfaceLoadCase(load: Load): Pick<StructModel, 'patterns' | 'loadCases'> {
  return {
    patterns: [{ id: 10, name: '风', kind: 'wind', loads: [load] }],
    loadCases: [
      {
        name: '风压',
        type: 'nonlinear-static',
        loads: [{ pattern: '风' }],
        spec: NONLINEAR_SPEC,
      },
    ],
  }
}

test('派生：tension-membrane → tension-membrane4，props 带厚度 / ν / 预张力', () => {
  const result = deriveAnalysisModel(surfaceModel('tension-membrane', SQUARE, nonlinearCase('预张')))
  const element = result.model.elements[0]
  assert.ok(element)
  assert.equal(element.type, 'tension-membrane4')
  assert.deepEqual([...element.nodes].sort((a, b) => a - b), [1, 2, 3, 4])
  assert.equal(element.props?.['E'], 1.0e9)
  assert.equal(element.props?.['thickness'], 0.001)
  assert.equal(element.props?.['nu'], 0.2, '材料没给 ν 时与壳同一缺省')
  assert.equal(element.props?.['prestrainX'], -0.01, '预张力来自面截面（负值 = 预张）')
  assert.equal(element.props?.['prestrainY'], -0.01)
})

test('派生：预张力为 0 时不写键（IR 逐位不变）', () => {
  const zeroSection: SurfaceSection = rectSurfaceSection('sec-9', '张拉膜', 'mat-1', 0.001, 'other')
  const result = deriveAnalysisModel(
    surfaceModel('tension-membrane', SQUARE, {
      ...nonlinearCase('预张'),
      surfaceSections: [zeroSection],
    }),
  )
  const props = result.model.elements[0]?.props ?? {}
  assert.equal(props['prestrainX'], undefined)
  assert.equal(props['prestrainY'], undefined)
})

test('派生：非 nonlinear-static 显式失败（linear / modal / arc-length）', () => {
  for (const type of ['linear-static', 'modal', 'arc-length'] as const) {
    assert.throws(
      () =>
        deriveAnalysisModel(
          surfaceModel('tension-membrane', SQUARE, {
            ...nonlinearCase('预张'),
            loadCases: [
              {
                name: '工况',
                type,
                loads: [{ pattern: '预张样式' }],
                spec:
                  type === 'linear-static'
                    ? { type: 'linear-static' }
                    : type === 'modal'
                      ? { type: 'modal', numModes: 3 }
                      : { ...NONLINEAR_SPEC, solution: 'arc-length' as const },
              } as never,
            ],
          }),
        ),
      /surface-behavior-tension-membrane-analysis-unsupported[\s\S]*nonlinear-static/,
      `${type} 下张拉膜必须派生期失败`,
    )
  }
})

test('派生：三角面张拉膜显式失败（内核只有四边形 TL 膜）', () => {
  assert.throws(
    () => deriveAnalysisModel(surfaceModel('tension-membrane', TRIANGLE, nonlinearCase('预张'))),
    /surface-behavior-tension-membrane-triangle-unsupported[\s\S]*四边形/,
  )
})

test('派生：非张拉膜行为引用带预张力的面截面显式失败（不静默忽略预张力）', () => {
  for (const behavior of ['shell', 'membrane'] as const) {
    assert.throws(
      () => deriveAnalysisModel(surfaceModel(behavior, SQUARE, nonlinearCase('预张'))),
      /surface-prestrain-requires-tension-membrane[\s\S]*tension-membrane/,
      `${behavior} + 预张力截面必须派生期失败`,
    )
  }
})

test('派生：张拉膜接受法向压力与面内牵引（q1/q2/q3 全支持）', () => {
  const pressure = deriveAnalysisModel(
    surfaceModel('tension-membrane', SQUARE, surfaceLoadCase({ kind: 'surface', member: 1, direction: 'local-z', q: 800 })),
  )
  assert.deepEqual([...pressure.model.cases![0]!.elementLoads![0]!.components], [0, 0, 800])
  const inPlane = deriveAnalysisModel(
    surfaceModel('tension-membrane', SQUARE, surfaceLoadCase({ kind: 'surface', member: 1, direction: 'local-x', q: 500 })),
  )
  assert.deepEqual([...inPlane.model.cases![0]!.elementLoads![0]!.components], [500, 0, 0])
})

test('派生：倾斜平面张拉膜允许（TL 膜只要求平面，不要求轴对齐）', () => {
  const inclined: readonly [Point3, Point3, Point3, Point3] = [
    [0, 0, 0],
    [10, 0, 0],
    [10, 5, 5 * Math.sin(Math.PI / 6) * 2],
    [0, 5, 5 * Math.sin(Math.PI / 6) * 2],
  ]
  const result = deriveAnalysisModel(surfaceModel('tension-membrane', inclined, nonlinearCase('预张')))
  assert.equal(result.model.elements[0]?.type, 'tension-membrane4')
})
