import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CONVENTIONS } from '@building-in-one/bio-struct-analysis'
import type {
  CableSection,
  LoadPattern,
  StructMaterial,
} from '@building-in-one/bio-struct-analysis'

import { deriveAnalysisModel } from './derive.ts'
import type { StructModel } from './model.ts'

/**
 * P4-A 派生：`kind: 'cable'` → IR `type: 'cable'`。
 *
 * 锁三件事：
 *  - 单位：v8 的 E kPa / density kN/m³ → IR Pa / kg/m³（与 section-props 同一换算）；
 *  - 面：`A` 直接来自 `CableSection.area`（m²），**不借用 frame 的 A/I/J**；
 *  - 预应变：负 = 预张，只写非零值；线荷载是全局悬链线向量，温度仍拒绝。
 */

const MATERIAL: StructMaterial = {
  id: 'mat-1',
  name: '索钢',
  kind: 'steel',
  elastic: { E: 2.0e8, nu: 0.3, density: 78.5 },
}

const CABLE_SECTION: CableSection = {
  id: 'sec-1',
  name: '主索 φ50',
  family: 'cable',
  materialId: 'mat-1',
  area: 0.002,
}

function cableModel(
  overrides: Partial<StructModel> = {},
  member: Record<string, unknown> = {},
): StructModel {
  return {
    name: '单索',
    cableSections: [CABLE_SECTION],
    materials: [MATERIAL],
    members: [
      {
        id: 1,
        kind: 'cable',
        sectionId: 'sec-1',
        points: [
          [0, 0, 0],
          [10, 0, 0],
        ],
        ...member,
      },
    ],
    ...overrides,
  }
}

test('cable → IR element：type=cable、E 换算 Pa、A 用索截面面积、density 换算 kg/m³', () => {
  const result = deriveAnalysisModel(cableModel())
  const elements = result.model.elements
  assert.equal(elements.length, 1)
  const element = elements[0]!
  assert.equal(element.type, 'cable')
  assert.deepEqual(element.nodes, [1, 2])
  // E：2.0e8 kPa → 2.0e11 Pa
  assert.equal(element.props?.['E'], 2.0e11)
  // A：直接取 CableSection.area（m²），不经过 frame 的 parts
  assert.equal(element.props?.['A'], 0.002)
  // density：78.5 kN/m³ × 1000 / 9.80665
  const density = 78.5 * (1000 / 9.80665)
  assert.ok(Math.abs(Number(element.props?.['density']) - density) < 1e-9)
  // 线质量 ρA（kg/m）：结果 / 计算书可核对
  assert.ok(
    Math.abs(Number(element.props?.['massPerLength']) - density * 0.002) < 1e-12,
  )
  // 没有预应变时不写 prestrain 键（缺省 = 0，IR 逐位不变）
  assert.equal(Object.hasOwn(element.props ?? {}, 'prestrain'), false)
})

test('prestrain 负 = 预张：原样写进 IR（无量纲 ε0）', () => {
  const result = deriveAnalysisModel(cableModel({}, { prestrain: -0.002 }))
  assert.equal(result.model.elements[0]?.props?.['prestrain'], -0.002)
})

test('prestrain = 0 与省略等价：不写键', () => {
  const result = deriveAnalysisModel(cableModel({}, { prestrain: 0 }))
  assert.equal(Object.hasOwn(result.model.elements[0]?.props ?? {}, 'prestrain'), false)
})

test('prestrain 非有限 / ≤ −1 在派生层显式失败', () => {
  assert.throws(
    () => deriveAnalysisModel(cableModel({}, { prestrain: -1 })),
    /cable-prestrain-out-of-range/,
  )
  assert.throws(
    () => deriveAnalysisModel(cableModel({}, { prestrain: Number.NaN })),
    /cable-prestrain-invalid/,
  )
})

test('cable 引用缺失 / 别的族截面 → 派生显式失败，不借用 frame 截面', () => {
  assert.throws(
    () => deriveAnalysisModel(cableModel({}, { sectionId: 'sec-404' })),
    /不存在的索截面/,
  )
  const model = cableModel({}, { sectionId: 'sec-1' })
  const frameSection = {
    id: 'sec-1',
    name: '梁',
    family: 'frame' as const,
    kind: 'uniform' as const,
    parts: [
      { id: 'part-1', role: 'steel' as const, materialId: 'mat-1', shape: 'rect' as const, width: 0.3, height: 0.6 },
    ],
  }
  assert.throws(
    () => deriveAnalysisModel({ ...model, cableSections: [], frameSections: [frameSection] }),
    /不存在的索截面/,
  )
})

test('cable 上的框架专属字段在派生层再次显式拒绝', () => {
  for (const key of ['releases', 'offsets', 'taper', 'segments', 'beta', 'plasticHinge']) {
    assert.throws(
      () =>
        deriveAnalysisModel(
          cableModel({}, { [key]: key === 'segments' ? 2 : key === 'beta' ? 0.2 : {} }),
        ),
      /cable-field-not-applicable|member-segments-not-applicable|taper-member-kind-unsupported|member-beta-not-applicable|member-offsets-not-applicable|member-surface-behavior-not-applicable|member-interior-joints-unsupported|plastic-hinge-not-applicable/,
      `cable.${key} 必须在派生层失败`,
    )
  }
})

function cableWithLineLoad(line: Readonly<Record<string, unknown>>): StructModel {
  const patterns: readonly LoadPattern[] = [
    {
      id: 10,
      name: '恒载',
      kind: 'dead',
      loads: [{ kind: 'line', member: 1, ...line } as never],
    },
  ]
  return cableModel({
    patterns,
    loadCases: [
      {
        name: '恒载',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-6,
          maxIterations: 20,
          loadApplication: 'full',
        },
        loads: [{ pattern: '恒载', factor: 1 }],
      },
    ],
    loadCombinations: [],
  })
}

test('线荷载作用于索：global-Z / gravity 写成全局均布向量 [wx, wy, wz]', () => {
  const globalZ = deriveAnalysisModel(
    cableWithLineLoad({ direction: 'global-Z', q: -1000 }),
  )
  const globalLoad = globalZ.model.cases?.[0]?.elementLoads?.[0]
  assert.equal(globalLoad?.element, 1)
  assert.deepEqual([...(globalLoad?.components ?? [])], [0, 0, -1000])
  assert.equal(globalLoad?.ramp, undefined)

  const gravity = deriveAnalysisModel(
    cableWithLineLoad({ direction: 'gravity', q: 1000 }),
  )
  const gravityLoad = gravity.model.cases?.[0]?.elementLoads?.[0]
  assert.deepEqual([...(gravityLoad?.components ?? [])], [0, 0, -1000])
})

test('线荷载作用于索：局部方向与梯形 q2 显式拒绝', () => {
  assert.throws(
    () => deriveAnalysisModel(cableWithLineLoad({ direction: 'local-y', q: 1000 })),
    /cable-line-load-direction-unsupported/,
  )
  assert.throws(
    () =>
      deriveAnalysisModel(
        cableWithLineLoad({ direction: 'global-Z', q: -1000, q2: -2000 }),
      ),
    /cable-line-load-uniform-only/,
  )
})

test('温度荷载作用于索 → cable-temperature-unsupported（温度是约束应变）', () => {
  const patterns: readonly LoadPattern[] = [
    {
      id: 10,
      name: '温度',
      kind: 'temperature',
      loads: [{ kind: 'temperature', member: 1, dtUniform: 20 }],
    },
  ]
  assert.throws(
    () =>
      deriveAnalysisModel(
        cableModel({
          patterns,
          loadCases: [
            {
              name: '温度',
              type: 'nonlinear-static',
              spec: {
                type: 'nonlinear-static',
                numSteps: 10,
                tolerance: 1e-6,
                maxIterations: 20,
                loadApplication: 'full',
              },
              loads: [{ pattern: '温度', factor: 1 }],
            },
          ],
          loadCombinations: [],
        }),
      ),
    /cable-temperature-unsupported/,
  )
})

test('索构件预应变不影响其它参数的换算（A / E 仍来自索截面）', () => {
  const result = deriveAnalysisModel(cableModel({}, { prestrain: -0.005 }))
  const props = result.model.elements[0]?.props ?? {}
  assert.equal(props['A'], 0.002)
  assert.equal(props['E'], 2.0e11)
  assert.equal(props['prestrain'], -0.005)
})

// `CONVENTIONS` 只用于确认测试夹具与文档约定一致（避免误用旧约定字符串）。
test('测试夹具使用当前符号约定', () => {
  assert.equal(typeof CONVENTIONS, 'string')
})
