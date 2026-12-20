/**
 * P6.2 **三角面 → `shell3`** 的派生测试（ADR-0038）。
 *
 * 锁的是"三角面进入 IR 之后到底长什么样、哪些路径必须 fail-closed"：
 *
 *  - 3 个 `corners` → `shell3`（3 结点、props = E / ν / thickness / density）；
 *  - 4 个 `corners` 仍走 `shell4`（旧四角面文档的 IR 逐位不变）；
 *  - 三角面 + `none`（只导荷）在派生层显式拒绝；`plate` / `membrane` 的
 *    三角版本（P4.2b）见 `derive-triangle-plate-membrane.test.ts`；
 *  - 面荷载 / 自重 / 温度 / 面内初应变写进 IR（与 shell4 同口径）；
 *  - linear / modal / 屈曲 / P-Δ / 时程 / 反应谱 → shell3；
 *    nonlinear-static / arc-length → shell3-corotational。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DEFAULT_RULES, deriveAnalysisModel } from './derive.ts'
import type { StructModel } from './model.ts'
import { rectSurfaceSection, materialOf } from './test-support.ts'

/* ───────────────────────────── 夹具 ───────────────────────────── */

const SLAB_SECTION = rectSurfaceSection('sec-7', '板 t=200', 'mat-6', 0.2)
const C30 = materialOf({ id: 'mat-6', name: 'C30', kind: 'concrete', E: 3.0e10, density: 2500 })

/** 三角面：corners[0] / corners[1] / corners[2]，锚点 = corners[0] / corners[2]。 */
const TRIANGLE = [
  [0, 0, 0],
  [6, 0, 0],
  [0, 4, 0],
] as const

const QUAD = [
  [0, 0, 0],
  [6, 0, 0],
  [6, 4, 0],
  [0, 4, 0],
] as const

function triangleModel(patch: Partial<StructModel> = {}): StructModel {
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
        points: [TRIANGLE[0], TRIANGLE[2]],
        corners: TRIANGLE,
      },
    ],
    ...patch,
  }
}

function quadModel(patch: Partial<StructModel> = {}): StructModel {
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
        points: [QUAD[0], QUAD[2]],
        corners: QUAD,
      },
    ],
    ...patch,
  }
}

/* ───────────────────────── 单元类型与属性 ───────────────────────── */

test('派生：三角面 → shell3（3 结点，结点坐标就是 corners 顺序）', () => {
  const result = deriveAnalysisModel(triangleModel())
  const element = result.model.elements[0]
  assert.equal(element?.type, 'shell3')
  assert.equal(element?.nodes.length, 3)
  const coords = element?.nodes.map((id) => result.model.nodes.find((node) => node.id === id)?.coords)
  assert.deepEqual(coords, [
    [0, 0, 0],
    [6, 0, 0],
    [0, 4, 0],
  ])
  assert.equal(result.memberToNodes.get(1)?.length, 3)
  assert.equal(result.memberToElements.get(1)?.length, 1)
  assert.equal(result.model.dofs, 6, '三角壳每结点 6 自由度')
})

test('派生：三角面 props = E / ν / thickness / density（与四角壳同口径）', () => {
  const element = deriveAnalysisModel(triangleModel()).model.elements[0]
  assert.equal(element?.props?.['E'], 3.0e10)
  assert.equal(element?.props?.['thickness'], 0.2)
  assert.equal(element?.props?.['nu'], 0.2, '材料没给 ν 时显式写 0.2（与壳同一口径）')
  assert.ok(
    Math.abs(Number(element?.props?.['density']) - 2500) < 1e-9,
    'shell3 的 density 必须写进 props（自重 / 质量装配用）',
  )
  assert.equal(element?.props?.['section'], '板 t=200', '截面名保留（计算书 / 溯源）')
})

test('派生：四角面的 IR 与 P6.1 逐位一致（shell4 + 4 结点 + density）', () => {
  const element = deriveAnalysisModel(quadModel()).model.elements[0]
  assert.equal(element?.type, 'shell4')
  assert.equal(element?.nodes.length, 4)
  assert.ok(Math.abs(Number(element?.props?.['density']) - 2500) < 1e-9, '四角壳照旧收密度（自重 / 质量）')
})

test('派生：三角面的两个锚点仍是 corners[0] / corners[2]（3 点时最后一点）', () => {
  // 锚点写错（例如用 corners[1]）必须被挡：支座 / 结点荷载会锚到不存在的结点。
  const base = triangleModel()
  const bad: StructModel = {
    ...base,
    members: [
      {
        ...base.members[0]!,
        points: [TRIANGLE[0], TRIANGLE[1]],
      },
    ],
  }
  assert.throws(() => deriveAnalysisModel(bad), /shell-corners-inconsistent[\s\S]*corners\[2\]/)
})

/* ───────────────────────── 行为限制 ───────────────────────── */

test('派生：三角面 + none（只导荷）仍显式拒绝（P4.2b 只补了板 / 膜）', () => {
  // 三角板 / 三角膜（plate3 / membrane3 与共旋版）见
  // `derive-triangle-plate-membrane.test.ts`；只导荷的 45° 屈服线按矩形四边
  // 推导，三角面仍没有对应规则，必须 fail-closed。
  const base = triangleModel()
  const model: StructModel = {
    ...base,
    members: [{ ...base.members[0]!, surface: { behavior: 'none' } }],
  }
  assert.throws(
    () => deriveAnalysisModel(model),
    (error: unknown) =>
      error instanceof Error &&
      /surface-triangle-behavior-unsupported|surface-behavior-none/.test(error.message),
    'none 在三角面上必须 fail-closed',
  )
})

test('派生：三角面 + 分析类型选型（非线性 / 弧长 → shell3-corotational，其余 → shell3）', () => {
  const cases = {
    // 分析类型取自**工况**（ADR-0024），不是 analysisConfig.type。
    'nonlinear-static': {
      name: '非线性',
      type: 'nonlinear-static' as const,
      spec: {
        type: 'nonlinear-static' as const,
        numSteps: 10,
        tolerance: 1e-6,
        maxIterations: 20,
        loadApplication: 'full',
        solution: 'standard',
      },
      elementType: 'shell3-corotational',
    },
    // 弧长法在文档层是 `nonlinear-static` + `spec.solution='arc-length'`
    // （ADR-0024：工况类型只有一个 nonlinear-static，求解器由 spec 选）。
    'arc-length': {
      name: '弧长',
      type: 'nonlinear-static' as const,
      spec: {
        type: 'nonlinear-static' as const,
        numSteps: 10,
        tolerance: 1e-6,
        maxIterations: 20,
        loadApplication: 'full',
        solution: 'arc-length' as const,
      },
      elementType: 'shell3-corotational',
    },
    modal: {
      name: '模态',
      type: 'modal' as const,
      spec: { type: 'modal' as const, numModes: 6, massSource: 'dead' as const, method: 'eigen' as const },
      elementType: 'shell3',
    },
    'p-delta': {
      name: 'P-Δ',
      type: 'nonlinear-static' as const,
      spec: {
        type: 'nonlinear-static' as const,
        numSteps: 10,
        tolerance: 1e-6,
        maxIterations: 20,
        loadApplication: 'full',
        solution: 'p-delta' as const,
      },
      elementType: 'shell3',
    },
  }
  for (const [label, loadCase] of Object.entries(cases)) {
    const model = triangleModel({
      patterns: [
        {
          id: 40,
          name: '恒载样式',
          kind: 'dead',
          loads: [{ kind: 'nodal', member: 1, end: 'i', components: { fz: -1000 } }],
        },
      ],
      loadCases: [{ ...loadCase, loads: [{ pattern: '恒载样式', factor: 1 }] } as never],
    })
    const result = deriveAnalysisModel(model)
    assert.equal(result.model.elements[0]?.type, loadCase.elementType, `${label} 的三角壳选型`)
  }
})

/* ───────────────────────── 荷载边界 ───────────────────────── */

test('派生：三角面上的面荷载写进 IR（全局 Z 投影为局部法向压力）', () => {
  const model = triangleModel({
    patterns: [
      {
        id: 40,
        name: '恒载样式',
        kind: 'dead',
        loads: [{ kind: 'surface', member: 1, direction: 'global-Z', q: -5000 }],
      },
    ],
    loadCases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        loads: [{ pattern: '恒载样式', factor: 1 }],
      },
    ],
  })
  const result = deriveAnalysisModel(model)
  const elementLoad = result.model.cases?.[0]?.elementLoads?.[0]
  assert.ok(elementLoad !== undefined, '面荷载必须保留在 IR 中，不能静默丢掉')
  assert.equal(elementLoad.element, result.model.elements[0]?.id)
  assert.deepEqual(elementLoad.components, [0, 0, -5000])
})

test('派生：施工阶段 + nonlinear-static → 完整模型保持 shell3-corotational，阶段子模型显式线性化并给出 warning', () => {
  const model = triangleModel({
    patterns: [
      {
        id: 40,
        name: '面载样式',
        kind: 'dead',
        loads: [{ kind: 'surface', member: 1, direction: 'global-Z', q: -5000 }],
      },
    ],
    loadCases: [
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
        loads: [{ pattern: '面载样式', factor: 1 }],
      },
      {
        name: '施工阶段',
        type: 'staged-construction',
        spec: {
          type: 'staged-construction',
          stages: [
            { name: '阶段 1', activates: [1], loads: [{ pattern: '面载样式', factor: 1 }] },
          ],
        },
      },
    ],
  })
  const result = deriveAnalysisModel(model)
  assert.equal(result.model.elements[0]?.type, 'shell3-corotational')
  const stage = result.stages?.[0]
  assert.ok(stage !== undefined)
  assert.equal(stage.model.elements[0]?.type, 'shell3')
  assert.ok(
    result.warnings.some((warning) => warning.code === 'stage-shell-linearized'),
    '阶段壳降为线性必须有可追溯 warning，不能静默',
  )
})

test('派生：三角面支持自重（density 进入 props，工况保留 gravity）', () => {
  const model = triangleModel({
    patterns: [{ id: 40, name: '自重样式', kind: 'dead', selfWeightMultiplier: 1, loads: [] }],
    loadCases: [
      {
        name: '自重',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        loads: [{ pattern: '自重样式', factor: 1 }],
      },
    ],
  })
  const result = deriveAnalysisModel(model)
  assert.ok(Math.abs(Number(result.model.elements[0]?.props?.['density']) - 2500) < 1e-9)
  assert.equal(result.model.cases?.[0]?.gravity, 1)
})

test('派生：三角面上的面膜牵引写进 IR（local-u → q1）', () => {
  const model = triangleModel({
    patterns: [
      {
        id: 40,
        name: '恒载样式',
        kind: 'dead',
        loads: [{ kind: 'surface', member: 1, direction: 'local-u', q: 500 }],
      },
    ],
    loadCases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        loads: [{ pattern: '恒载样式', factor: 1 }],
      },
    ],
  })
  const result = deriveAnalysisModel(model)
  const elementLoad = result.model.cases?.[0]?.elementLoads?.[0]
  assert.ok(elementLoad !== undefined, '膜荷载必须保留在 IR 中')
  assert.deepEqual(elementLoad.components, [500, 0, 0])
})

test('派生：三角面上的温度荷载写进 IR（与 shell4 同口径）', () => {
  const model = triangleModel({
    patterns: [
      {
        id: 40,
        name: '温度样式',
        kind: 'temperature',
        loads: [{ kind: 'temperature', member: 1, dtUniform: 20, dtGradient: 5, alpha: 1.2e-5 }],
      },
    ],
    loadCases: [
      {
        name: '温度',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        loads: [{ pattern: '温度样式', factor: 1 }],
      },
    ],
  })
  const result = deriveAnalysisModel(model)
  assert.equal(result.model.cases?.[0]?.temperatureLoads?.[0]?.dtUniform, 20)
  assert.equal(result.model.cases?.[0]?.temperatureLoads?.[0]?.dtGradient, 5)
})

test('派生：三角面上的面内 2D 初始应变写进 IR（与 shell4 同口径）', () => {
  const model = triangleModel({
    patterns: [
      {
        id: 40,
        name: '应变样式',
        kind: 'dead',
        loads: [{ kind: 'strain', member: 1, eps: [1e-4, -2e-4, 1e-5] }],
      },
    ],
    loadCases: [
      {
        name: '应变',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        loads: [{ pattern: '应变样式', factor: 1 }],
      },
    ],
  })
  const result = deriveAnalysisModel(model)
  assert.deepEqual(
    result.model.cases?.[0]?.initialStrain2DLoads?.[0],
    { element: result.model.elements[0]?.id, ex: 1e-4, ey: -2e-4, gxy: 1e-5 },
  )
})

/* ───────────────────────── 指纹 ───────────────────────── */

test('派生：规则指纹随三角壳荷载对齐升版（default/v34），四角面文档的 IR 数值不变', () => {
  assert.equal(DEFAULT_RULES.fingerprint, 'default/v34')
  const quad = deriveAnalysisModel(quadModel())
  assert.equal(quad.fingerprint, 'default/v34')
  // 四角面的单元类型 / 结点数 / props 与 P6.1 一致（只有指纹升版）。
  assert.equal(quad.model.elements[0]?.type, 'shell4')
  assert.equal(quad.model.elements[0]?.nodes.length, 4)
})
