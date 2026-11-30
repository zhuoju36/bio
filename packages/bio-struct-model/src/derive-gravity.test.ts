/**
 * `direction: 'gravity'` 的派生回归（点 / 线 / 面三类 + 质量源）。
 *
 * 核心契约：`gravity` 的力向量恒为 `q × (0, 0, −1)`（q > 0 向下），与
 * `global-Z`（正向 +Z）**不是别名**。同一个物理荷载用 gravity 与显式向量
 * 两个写法派生出的 IR 必须逐位一致——这正是"不靠用户猜正负号"的可验证含义。
 *
 * 也钉住两类失败：竖墙的面法向投影为 0（`surface-load-projection-degenerate`）
 * 与竖杆 / 斜杆的线荷载轴向分量（`line-load-gravity-axial-unsupported`）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { GRAVITY_VECTOR, STANDARD_GRAVITY } from '@zhuoju36/bio-struct-analysis'
import type { Load, Point3 } from '@zhuoju36/bio-struct-analysis'

import { deriveAnalysisModel } from './derive.ts'
import type { StructModel } from './model.ts'

/* ─────────────────────────── 夹具 ─────────────────────────── */

/** 水平悬臂梁：构件 #1 从 (0,0,0) 到 (6,0,0)。 */
function beamModel(loads: readonly Load[], factor = 1, extra: Partial<StructModel> = {}): StructModel {
  return {
    name: 'gravity 线荷载用例',
    frameSections: [{ id: 2, name: '梁 300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } }],
    surfaceSections: [],
    materials: [{ id: 3, name: 'C30', kind: 'concrete', E: 3e10, density: 2500 }],
    members: [
      { id: 1, kind: 'frame', sectionId: 2, materialId: 3, points: [[0, 0, 0], [6, 0, 0]] },
    ],
    patterns: [{ id: 20, name: '恒载', kind: 'dead', loads }],
    loadCases: [
      { name: '工况', type: 'linear-static', loads: [{ pattern: '恒载', factor }], spec: { type: 'linear-static' } },
    ],
    ...extra,
  }
}

/** 竖杆：构件 #2 从 (0,0,0) 到 (0,0,4)（重力沿杆轴）。 */
function columnModel(loads: readonly Load[]): StructModel {
  return beamModel(loads, 1, {
    members: [
      { id: 1, kind: 'frame', sectionId: 2, materialId: 3, points: [[0, 0, 0], [0, 0, 4]] },
    ],
  })
}

/**
 * 一块 6 m × 4 m 的板。默认角点沿 1→2→3→4 逆时针（e3 = +Z）；`reverseCorners`
 * 反转角点顺序（e3 = −Z），用来验证 gravity 在两种绕序下都产生**物理向下**压力。
 */
function slabModel(
  direction: 'gravity' | 'global-Z' | 'local-z',
  q: number,
  options: { readonly reverseCorners?: boolean } = {},
): StructModel {
  const corners: [Point3, Point3, Point3, Point3] = options.reverseCorners === true
    ? ([[0, 4, 0], [6, 4, 0], [6, 0, 0], [0, 0, 0]] as const)
    : ([[0, 0, 0], [6, 0, 0], [6, 4, 0], [0, 4, 0]] as const)
  const member = {
    id: 4,
    kind: 'surface' as const,
    sectionId: 7,
    materialId: 3,
    points: [corners[0], corners[2]] as readonly [Point3, Point3],
    corners,
  }
  return {
    name: 'gravity 面荷载用例',
    frameSections: [],
    surfaceSections: [{ id: 7, name: '板 t=200', params: { thickness: 0.2 } }],
    materials: [{ id: 3, name: 'C30', kind: 'concrete', E: 3e10, density: 2500 }],
    members: [member],
    patterns: [{ id: 20, name: '恒载', kind: 'dead', loads: [{ kind: 'surface', member: 4, direction, q }] }],
    loadCases: [
      { name: '工况', type: 'linear-static', loads: [{ pattern: '恒载', factor: 1 }], spec: { type: 'linear-static' } },
    ],
  }
}

function derive(model: StructModel) {
  return deriveAnalysisModel(model)
}

function firstCase(model: StructModel): {
  readonly forces: readonly { node: number; dof: number; value: number }[]
  readonly elementLoads: readonly { element: number; components: readonly number[]; ramp?: readonly number[] }[]
} {
  const loadCase = derive(model).model.cases?.[0]
  assert.ok(loadCase !== undefined, '应派生出一条工况')
  return {
    forces: loadCase.forces ?? [],
    elementLoads: loadCase.elementLoads ?? [],
  }
}

/** 一元二次比较中的“同一物理荷载”容差（仅浮点尾差）。 */
function assertClose(actual: number | undefined, expected: number, label: string): void {
  assert.ok(actual !== undefined, `${label} 应存在`)
  assert.ok(Math.abs(actual - expected) <= 1e-12 * Math.max(1, Math.abs(expected)), `${label}: ${String(actual)} ≠ ${expected}`)
}

/* ─────────────────────────── 点荷载 ─────────────────────────── */

test('gravity 常量：世界重力 = (0,0,-1)，与 global-Z 正向相反', () => {
  assert.deepEqual([...GRAVITY_VECTOR], [0, 0, -1])
})

test('结点荷载 gravity q=1000 与显式 fz=-1000 派生出的 IR 逐位一致', () => {
  const gravity = firstCase(
    beamModel([{ kind: 'nodal', member: 1, end: 'j', direction: 'gravity', q: 1000 }]),
  )
  const explicit = firstCase(
    beamModel([{ kind: 'nodal', member: 1, end: 'j', components: { fz: -1000 } }]),
  )
  assert.deepEqual(gravity.forces, explicit.forces)
  assert.deepEqual(gravity.forces, [{ node: 2, dof: 2, value: -1000 }])
})

test('结点荷载 gravity 乘样式系数：q 与系数都参与，符号仍向下', () => {
  const { forces } = firstCase(
    beamModel([{ kind: 'nodal', member: 1, end: 'i', direction: 'gravity', q: 250 }], 4),
  )
  assert.deepEqual(forces, [{ node: 1, dof: 2, value: -1000 }])
})

test('结点荷载 gravity q<0 = 向上（负集度不许当 0，也不许翻方向）', () => {
  const { forces } = firstCase(
    beamModel([{ kind: 'nodal', member: 1, end: 'i', direction: 'gravity', q: -300 }]),
  )
  assert.deepEqual(forces, [{ node: 1, dof: 2, value: 300 }])
})

/* ─────────────────────────── 线荷载 ─────────────────────────── */

test('水平梁 gravity 线荷载 = local-z 的负集度（q>0 向下，本地 z 向上）', () => {
  const gravity = firstCase(
    beamModel([{ kind: 'line', member: 1, direction: 'gravity', q: 10_000 }]),
  )
  const localZ = firstCase(
    beamModel([{ kind: 'line', member: 1, direction: 'local-z', q: -10_000 }]),
  )
  assert.deepEqual(gravity.elementLoads, localZ.elementLoads)
  assert.deepEqual(gravity.elementLoads[0]?.components, [0, 0, -10_000, 0, 0, 0])
})

test('水平梁 gravity 线荷载的两端集度：q2 同样按重力方向投影', () => {
  const gravity = firstCase(
    beamModel([{ kind: 'line', member: 1, direction: 'gravity', q: 10_000, q2: 20_000 }]),
  )
  const load = gravity.elementLoads[0]
  assert.deepEqual(load?.components, [0, 0, -10_000, 0, 0, 0])
  assert.deepEqual(load?.ramp, [0, 0, -20_000, 0, 0, 0])
})

test('线荷载 gravity 在竖杆上显式失败（轴向分量没有内核入口）', () => {
  assert.throws(
    () => derive(columnModel([{ kind: 'line', member: 1, direction: 'gravity', q: 10_000 }])),
    /line-load-gravity-axial-unsupported/,
  )
})

test('线荷载 gravity 在斜杆上显式失败（轴向 + 横向混合不静默丢轴向）', () => {
  const model = beamModel([{ kind: 'line', member: 1, direction: 'gravity', q: 10_000 }], 1, {
    members: [
      { id: 1, kind: 'frame', sectionId: 2, materialId: 3, points: [[0, 0, 0], [3, 0, 4]] },
    ],
  })
  assert.throws(() => derive(model), /line-load-gravity-axial-unsupported/)
})

/* ─────────────────────────── 面荷载 ─────────────────────────── */

test('水平板 gravity q>0 产生向下法向压力（e3 朝上 → q3 = -q）', () => {
  const { elementLoads } = firstCase(slabModel('gravity', 2000))
  // 壳的 IR 载荷是局部分量 [q1, q2, q3]（SHELL4_LOAD_COMPONENTS）。
  assert.deepEqual(elementLoads[0]?.components, [0, 0, -2000])
})

test('水平板 gravity 与 global-Z 负集度是同一物理荷载（逐位一致）', () => {
  const gravity = firstCase(slabModel('gravity', 2000)).elementLoads
  const globalZ = firstCase(slabModel('global-Z', -2000)).elementLoads
  assert.deepEqual(gravity, globalZ)
})

test('反转角点顺序（e3 朝下）时 gravity 仍产生物理向下压力（q3 反号）', () => {
  const reversed = firstCase(slabModel('gravity', 2000, { reverseCorners: true })).elementLoads
  assert.deepEqual(reversed[0]?.components, [0, 0, 2000])
  // 局部 e3 朝下，正 q3 即向下；与未反转板的 −q3 是同一个世界方向。
  const normal = firstCase(slabModel('gravity', 2000)).elementLoads
  assert.equal((reversed[0]?.components[2] ?? 0) * (normal[0]?.components[2] ?? 0), -(2000 * 2000))
})

test('竖墙上的 gravity 面荷载显式失败（法向投影为 0）', () => {
  const model: StructModel = {
    name: '竖墙 gravity',
    frameSections: [],
    surfaceSections: [{ id: 7, name: '墙 t=200', params: { thickness: 0.2 } }],
    materials: [{ id: 3, name: 'C30', kind: 'concrete', E: 3e10 }],
    members: [
      {
        id: 4,
        kind: 'surface',
        sectionId: 7,
        materialId: 3,
        points: [[0, 0, 0], [6, 0, 4]],
        corners: [[0, 0, 0], [6, 0, 0], [6, 0, 4], [0, 0, 4]],
      },
    ],
    patterns: [{ id: 20, name: '恒载', kind: 'dead', loads: [{ kind: 'surface', member: 4, direction: 'gravity', q: 2000 }] }],
    loadCases: [{ name: '工况', type: 'linear-static', loads: [{ pattern: '恒载', factor: 1 }], spec: { type: 'linear-static' } }],
  }
  assert.throws(() => derive(model), /surface-load-projection-degenerate/)
})

/* ─────────────────────────── 质量源 ─────────────────────────── */

test('质量源：结点 gravity 按 |q|/g 转质量（与分量 fz 同值）', () => {
  const gravity = derive(
    beamModel([{ kind: 'nodal', member: 1, end: 'j', direction: 'gravity', q: -(STANDARD_GRAVITY * 1000) }], 1, {
      massSources: [{ id: 10, name: '设备', selfWeight: false, loadPatterns: [{ pattern: '恒载', factor: 1 }] }],
      loadCases: [{ name: '模态', type: 'modal', spec: { type: 'modal', numModes: 3, method: 'eigen', massSourceName: '设备' } }],
    }),
  )
  assert.deepEqual(gravity.model.cases?.[0]?.massSource?.nodalMasses, [
    { node: 2, values: [1000, 1000, 1000, 0, 0, 0] },
  ])
})

test('质量源：线荷载 gravity 的 |q| 参与（与 global-Z 同质量，方向无关）', () => {
  const gravity = derive(
    beamModel([{ kind: 'line', member: 1, direction: 'gravity', q: -10_000 }], 1, {
      massSources: [{ id: 10, name: '恒载质量', selfWeight: false, loadPatterns: [{ pattern: '恒载', factor: 1 }] }],
      loadCases: [{ name: '模态', type: 'modal', spec: { type: 'modal', numModes: 3, method: 'eigen', massSourceName: '恒载质量' } }],
    }),
  )
  const globalZ = derive(
    beamModel([{ kind: 'line', member: 1, direction: 'global-Z', q: -10_000 }], 1, {
      massSources: [{ id: 10, name: '恒载质量', selfWeight: false, loadPatterns: [{ pattern: '恒载', factor: 1 }] }],
      loadCases: [{ name: '模态', type: 'modal', spec: { type: 'modal', numModes: 3, method: 'eigen', massSourceName: '恒载质量' } }],
    }),
  )
  const total = 10_000 * 6 / STANDARD_GRAVITY
  const masses = gravity.model.cases?.[0]?.massSource?.nodalMasses ?? []
  assert.equal(masses.length, 2, '线荷载两端各一半')
  for (const entry of masses) assertClose(entry.values[0], total / 2, '每个结点平动质量')
  assert.deepEqual(gravity.model.cases?.[0]?.massSource?.nodalMasses, globalZ.model.cases?.[0]?.massSource?.nodalMasses)
})

test('质量源：面荷载 gravity 的 |q| 参与（角点均分，与 global-Z 同质量）', () => {
  const withMass: StructModel = {
    ...slabModel('gravity', 2000),
    massSources: [{ id: 10, name: '恒载质量', selfWeight: false, loadPatterns: [{ pattern: '恒载', factor: 1 }] }],
    loadCases: [{ name: '模态', type: 'modal', spec: { type: 'modal', numModes: 3, method: 'eigen', massSourceName: '恒载质量' } }],
  }
  const derived = derive(withMass)
  const total = 2000 * 24 / STANDARD_GRAVITY
  const masses = derived.model.cases?.[0]?.massSource?.nodalMasses ?? []
  assert.equal(masses.length, 4, '板四角均分')
  for (const entry of masses) assertClose(entry.values[0], total / 4, '每个角点平动质量')
  // 与 global-Z 显式负集度的质量逐位一致：质量源只认 |q|，方向不参与换算。
  const globalZ: StructModel = {
    ...slabModel('global-Z', -2000),
    massSources: [{ id: 10, name: '恒载质量', selfWeight: false, loadPatterns: [{ pattern: '恒载', factor: 1 }] }],
    loadCases: [{ name: '模态', type: 'modal', spec: { type: 'modal', numModes: 3, method: 'eigen', massSourceName: '恒载质量' } }],
  }
  assert.deepEqual(derived.model.cases?.[0]?.massSource?.nodalMasses, derive(globalZ).model.cases?.[0]?.massSource?.nodalMasses)
})

/* ─────────────────────────── 非法方向 ─────────────────────────── */

test('结点 gravity 与 components 同时给出 → nodal-load-form-conflict', () => {
  assert.throws(
    () =>
      derive(
        beamModel([
          { kind: 'nodal', member: 1, end: 'i', direction: 'gravity', q: 100, components: { fz: -100 } },
        ]),
      ),
    /nodal-load-form-conflict/,
  )
})

test('结点 q 没有 direction → nodal-load-magnitude-invalid（不猜它是重力）', () => {
  assert.throws(
    () => derive(beamModel([{ kind: 'nodal', member: 1, end: 'i', q: 100 } as unknown as Load])),
    /nodal-load-magnitude-invalid/,
  )
})

test('结点 direction 不是 gravity → nodal-load-direction-unsupported', () => {
  assert.throws(
    () =>
      derive(
        beamModel([
          { kind: 'nodal', member: 1, end: 'i', direction: 'local-z', q: 100 } as unknown as Load,
        ]),
      ),
    /nodal-load-direction-unsupported/,
  )
})
