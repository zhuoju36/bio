/**
 * P6.2 **三角面 → `shell3`** 的派生测试（ADR-0038）。
 *
 * 锁的是"三角面进入 IR 之后到底长什么样、哪些路径必须 fail-closed"：
 *
 *  - 3 个 `corners` → `shell3`（3 结点、props = E / ν / thickness）；
 *  - 4 个 `corners` 仍走 `shell4`（旧四角面文档的 IR 逐位不变）；
 *  - 三角面 + `none`（只导荷）在派生层显式拒绝；`plate` / `membrane` 的
 *    三角版本（P4.2b）见 `derive-triangle-plate-membrane.test.ts`；
 *  - 面荷载 / 温度 / 自重 / 非线性分析路径对 `shell3` 显式拒绝；
 *  - `density` **不写进 props**（内核 addShell3 没有这个参数，写进去就是假承诺）。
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

test('派生：三角面 props = E / ν / thickness，**不带 density**（内核没有该参数）', () => {
  const element = deriveAnalysisModel(triangleModel()).model.elements[0]
  assert.equal(element?.props?.['E'], 3.0e10)
  assert.equal(element?.props?.['thickness'], 0.2)
  assert.equal(element?.props?.['nu'], 0.2, '材料没给 ν 时显式写 0.2（与壳同一口径）')
  assert.equal(
    'density' in (element?.props ?? {}),
    false,
    'shell3 的 density 必须不写：内核 addShell3 没有这个参数，写进 props 是假承诺',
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

test('派生：三角面 + 分析类型 nonlinear-static / arc-length / modal 都拒绝（内核没有这些路径）', () => {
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
    },
    modal: {
      name: '模态',
      type: 'modal' as const,
      spec: { type: 'modal' as const, numModes: 6, massSource: 'dead' as const, method: 'eigen' as const },
    },
  }
  for (const [label, loadCase] of Object.entries(cases)) {
    // 一条引用了样式的工况（空工况会在"分析类型门禁"之前就被拒，测不到本意）。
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
    assert.throws(
      () => deriveAnalysisModel(model),
      /surface-triangle-analysis-unsupported[\s\S]*shell3/,
      `${label} 不能派生出 shell3`,
    )
  }
})

/* ───────────────────────── 荷载边界 ───────────────────────── */

test('派生：三角面上的面荷载显式拒绝，并给出两条替代路径', () => {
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
  assert.throws(
    () => deriveAnalysisModel(model),
    (error: unknown) =>
      error instanceof Error &&
      /surface-load-triangle-unsupported/.test(error.message) &&
      /forces/.test(error.message) &&
      /4 个角点/.test(error.message),
  )
})

test('派生：带 gravity 的工况 + 三角面显式拒绝（addShell3 没有 density）', () => {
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
  assert.throws(
    () => deriveAnalysisModel(model),
    (error: unknown) =>
      error instanceof Error &&
      /shell3-self-weight-unsupported/.test(error.message) &&
      /没有 density/.test(error.message),
  )
})

test('派生：三角面上的温度荷载显式拒绝（温度是约束应变，不能折算）', () => {
  const model = triangleModel({
    patterns: [
      {
        id: 40,
        name: '温度样式',
        kind: 'temperature',
        loads: [{ kind: 'temperature', member: 1, dtUniform: 20, alpha: 1.2e-5 }],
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
  assert.throws(
    () => deriveAnalysisModel(model),
    /temperature-triangle-unsupported[\s\S]*NOT_IMPLEMENTED|temperature-triangle-unsupported/,
  )
})

/* ───────────────────────── 指纹 ───────────────────────── */

test('派生：规则指纹随 SAP2000 u/v/w 对齐升版（default/v32），四角面文档的 IR 数值不变', () => {
  assert.equal(DEFAULT_RULES.fingerprint, 'default/v32')
  const quad = deriveAnalysisModel(quadModel())
  assert.equal(quad.fingerprint, 'default/v32')
  // 四角面的单元类型 / 结点数 / props 与 P6.1 一致（只有指纹升版）。
  assert.equal(quad.model.elements[0]?.type, 'shell4')
  assert.equal(quad.model.elements[0]?.nodes.length, 4)
})
