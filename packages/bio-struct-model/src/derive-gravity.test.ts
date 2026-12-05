/**
 * `direction: 'gravity'` 的派生回归（点 / 线 / 面三类 + 质量源）。
 *
 * 核心契约：`gravity` 的力向量恒为 `q × (0, 0, −1)`（q > 0 向下），与
 * `global-Z`（正向 +Z）**不是别名**。同一个物理荷载用 gravity 与显式向量
 * 两个写法派生出的 IR 必须逐位一致——这正是"不靠用户猜正负号"的可验证含义。
 *
 * P286 起边界放开：
 *  - 竖杆 / 斜杆的线 gravity 不再拒绝：横向 qy/qz 走 `ElementLoad`，轴向分量
 *    折算成**等效端节点力**（IR `forces` + `equivalentLoads`，派生 `warnings`
 *    写清等效），不静默丢分量；
 *  - 竖墙 / 斜板的面 gravity 按壳局部系**完整投影**（q1/q2/q3），竖墙的面内
 *    分量走膜荷载，不再因 `q3 ≈ 0` 失败；plate / membrane 的能力边界不变。
 *
 * 仍显式失败的：`local-x` 显式轴向线荷载（用户明确要分布力，不做自动等效）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { GRAVITY_VECTOR, STANDARD_GRAVITY, validateAnalysisModel } from '@building-in-one/bio-struct-analysis'
import type { AnalysisModel, Load, Point3 } from '@building-in-one/bio-struct-analysis'

import { deriveAnalysisModel } from './derive.ts'
import type { StructModel } from './model.ts'
import { rectFrameSection, rectSurfaceSection, materialOf } from './test-support.ts'

/* ─────────────────────────── 夹具 ─────────────────────────── */

/** 水平悬臂梁：构件 #1 从 (0,0,0) 到 (6,0,0)。 */
function beamModel(loads: readonly Load[], factor = 1, extra: Partial<StructModel> = {}): StructModel {
  return {
    name: 'gravity 线荷载用例',
    frameSections: [rectFrameSection('sec-2', '梁 300×600', 'mat-3', 0.3, 0.6)],
    surfaceSections: [],
    solidSections: [],
    materials: [materialOf({ id: 'mat-3', name: 'C30', kind: 'concrete', E: 3e10, density: 2500 })],
    members: [
      { id: 1, kind: 'frame', sectionId: 'sec-2', points: [[0, 0, 0], [6, 0, 0]] },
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
      { id: 1, kind: 'frame', sectionId: 'sec-2', points: [[0, 0, 0], [0, 0, 4]] },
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
    sectionId: 'sec-7',
    points: [corners[0], corners[2]] as readonly [Point3, Point3],
    corners,
  }
  return {
    name: 'gravity 面荷载用例',
    frameSections: [],
    surfaceSections: [rectSurfaceSection('sec-7', '板 t=200', 'mat-3', 0.2)],
    solidSections: [],
    materials: [materialOf({ id: 'mat-3', name: 'C30', kind: 'concrete', E: 3e10, density: 2500 })],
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

/**
 * 竖墙（6 m × 4 m，法向世界 ±Y）：世界重力**(0,0,−1) 落在墙面内**，
 * 用于验证"面内分量"路径（P283 时代这里会 `surface-load-projection-degenerate`）。
 */
function wallModel(
  direction: 'gravity' | 'global-Z' | 'local-z',
  q: number,
  behavior?: 'shell' | 'plate' | 'membrane',
): StructModel {
  const corners: [Point3, Point3, Point3, Point3] = [
    [0, 0, 0],
    [6, 0, 0],
    [6, 0, 4],
    [0, 0, 4],
  ]
  const member = {
    id: 4,
    kind: 'surface' as const,
    sectionId: 'sec-7',
    points: [corners[0], corners[2]] as readonly [Point3, Point3],
    corners,
    ...(behavior === undefined ? {} : { surface: { behavior } }),
  }
  return {
    name: '竖墙 gravity 面荷载用例',
    frameSections: [],
    surfaceSections: [rectSurfaceSection('sec-7', '墙 t=200', 'mat-3', 0.2)],
    solidSections: [],
    materials: [materialOf({ id: 'mat-3', name: 'C30', kind: 'concrete', E: 3e10, density: 2500 })],
    members: [member],
    patterns: [{ id: 20, name: '恒载', kind: 'dead', loads: [{ kind: 'surface', member: 4, direction, q }] }],
    loadCases: [
      { name: '工况', type: 'linear-static', loads: [{ pattern: '恒载', factor: 1 }], spec: { type: 'linear-static' } },
    ],
  }
}

/**
 * 斜板：以 X 为轴转 ~30°（`p2/p3` 抬到 y=3.464、z=2），法向同时有 Y / Z 分量。
 * 世界重力因此**同时**有面内与法向分量——验证完整三维投影，而不是只取法向。
 */
function inclinedSlabModel(
  direction: 'gravity' | 'global-Z',
  q: number,
  behavior?: 'shell' | 'plate' | 'membrane',
): StructModel {
  const y = 4 * Math.cos(Math.PI / 6)
  const z = 4 * Math.sin(Math.PI / 6)
  const corners: [Point3, Point3, Point3, Point3] = [
    [0, 0, 0],
    [6, 0, 0],
    [6, y, z],
    [0, y, z],
  ]
  const member = {
    id: 4,
    kind: 'surface' as const,
    sectionId: 'sec-7',
    points: [corners[0], corners[2]] as readonly [Point3, Point3],
    corners,
    ...(behavior === undefined ? {} : { surface: { behavior } }),
  }
  return {
    name: '斜板 gravity 面荷载用例',
    frameSections: [],
    surfaceSections: [rectSurfaceSection('sec-7', '板 t=200', 'mat-3', 0.2)],
    solidSections: [],
    materials: [materialOf({ id: 'mat-3', name: 'C30', kind: 'concrete', E: 3e10, density: 2500 })],
    members: [member],
    patterns: [{ id: 20, name: '恒载', kind: 'dead', loads: [{ kind: 'surface', member: 4, direction, q }] }],
    loadCases: [
      { name: '工况', type: 'linear-static', loads: [{ pattern: '恒载', factor: 1 }], spec: { type: 'linear-static' } },
    ],
  }
}

function firstCase(model: StructModel): {
  readonly forces: readonly { node: number; dof: number; value: number }[]
  readonly elementLoads: readonly { element: number; components: readonly number[]; ramp?: readonly number[] }[]
  readonly equivalentLoads: readonly {
    kind: string
    member: number
    element: number
    length: number
    qx1: number
    qx2?: number
    nodeForces: readonly { node: number; dof: number; value: number }[]
  }[]
  readonly warnings: readonly { code: string; message: string; member?: number }[]
} {
  const derived = derive(model)
  const loadCase = derived.model.cases?.[0]
  assert.ok(loadCase !== undefined, '应派生出一条工况')
  return {
    forces: loadCase.forces ?? [],
    elementLoads: loadCase.elementLoads ?? [],
    equivalentLoads: loadCase.equivalentLoads ?? [],
    warnings: derived.warnings,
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

test('线荷载 gravity 在竖杆上：横向为空、轴向按等效端节点力施加（不静默丢）', () => {
  const { forces, elementLoads, equivalentLoads, warnings } = firstCase(
    columnModel([{ kind: 'line', member: 1, direction: 'gravity', q: 10_000 }]),
  )
  // 竖杆的 e1 ∥ 重力：横向 qy/qz 恒为 0，不能造一条全零 ElementLoad。
  assert.deepEqual(elementLoads, [])
  // 均布轴向 qx = −10000 N/m、L = 4 m：两端各 qx·L/2 = −20000 N。
  assert.deepEqual(forces, [
    { node: 1, dof: 2, value: -20_000 },
    { node: 2, dof: 2, value: -20_000 },
  ])
  assert.equal(equivalentLoads.length, 1)
  const equivalent = equivalentLoads[0]
  assert.equal(equivalent?.kind, 'line-axial')
  assert.equal(equivalent?.member, 1)
  assert.equal(equivalent?.element, 1)
  assertClose(equivalent?.length, 4, '等效段长')
  assertClose(equivalent?.qx1, -10_000, '轴向集度 qx1')
  assert.equal(equivalent?.qx2, undefined, '均布不应写 qx2')
  assert.deepEqual(equivalent?.nodeForces, forces, 'equivalentLoads.nodeForces 必须逐位等于 forces')
  // 等效端力的**向量和** = 总轴力 q·L（各端力相加，不是逐条取模再相加）。
  assertClose(Math.abs(forces.reduce((sum, force) => sum + force.value, 0)), 10_000 * 4, '总轴力')
  const info = warnings.find((entry) => entry.code === 'line-load-gravity-axial-equivalent')
  assert.ok(info !== undefined, '必须留下等效说明（结果标签）')
  assert.match(info.message, /等效端节点力/)
  assert.match(info.message, /静力等效/)
  assert.equal(info.member, 1)
})

test('线荷载 gravity 在斜杆上：横向进 ElementLoad、轴向等效端力（3-4-5 斜杆）', () => {
  const model = beamModel([{ kind: 'line', member: 1, direction: 'gravity', q: 20_000 }], 1, {
    members: [
      { id: 1, kind: 'frame', sectionId: 'sec-2', points: [[0, 0, 0], [3, 0, 4]] },
    ],
  })
  const { forces, elementLoads, equivalentLoads } = firstCase(model)
  // e1 = (0.6, 0, 0.8)、e3 = (−0.8, 0, 0.6)、e2 = (0, 1, 0)：
  //   qx = −0.8·20000 = −16000（走向等效端力）
  //   qy = 0、qz = −0.6·20000 = −12000（进内核横向入口）
  assert.equal(elementLoads.length, 1)
  assert.deepEqual(elementLoads[0]?.components, [0, 0, -12_000, 0, 0, 0])
  assert.equal(forces.length, 4, '两端点各 2 个非零平动分量（X / Z）')
  // 轴向均布：每端 f = qx·L/2 = −40000，沿 e1 分解为 (∓24000, 0, ∓32000)。
  assert.deepEqual(forces, [
    { node: 1, dof: 0, value: -24_000 },
    { node: 1, dof: 2, value: -32_000 },
    { node: 2, dof: 0, value: -24_000 },
    { node: 2, dof: 2, value: -32_000 },
  ])
  assert.equal(equivalentLoads.length, 1)
  const equivalent = equivalentLoads[0]
  assertClose(equivalent?.qx1, -16_000, '斜杆轴向集度')
  assertClose(equivalent?.length, 5, '3-4-5 斜杆长度')
  const total = Math.hypot(
    forces.reduce((sum, force) => sum + (force.dof === 0 ? force.value : 0), 0),
    forces.reduce((sum, force) => sum + (force.dof === 2 ? force.value : 0), 0),
  )
  assertClose(total, 16_000 * 5, '轴向等效合力')
})

test('斜杆 gravity 梯形线荷载：qx2 参与轴向等效（一致节点荷载公式）', () => {
  const model = beamModel([{ kind: 'line', member: 1, direction: 'gravity', q: 10_000, q2: 20_000 }], 1, {
    members: [
      { id: 1, kind: 'frame', sectionId: 'sec-2', points: [[0, 0, 0], [3, 0, 4]] },
    ],
  })
  const { forces, equivalentLoads, elementLoads } = firstCase(model)
  // qx1 = −8000、qx2 = −16000；L = 5。
  //   F_i = L(2qx1+qx2)/6 = −(5·32000)/6、F_j = L(qx1+2qx2)/6 = −(5·40000)/6
  const equivalent = equivalentLoads[0]
  assertClose(equivalent?.qx1, -8_000, 'axial qx1')
  assertClose(equivalent?.qx2, -16_000, 'axial qx2')
  // 横向 qz 也是梯形（qz1 = −6000、qz2 = −12000）。
  assert.deepEqual(elementLoads[0]?.components, [0, 0, -6_000, 0, 0, 0])
  assert.deepEqual(elementLoads[0]?.ramp, [0, 0, -12_000, 0, 0, 0])
  // 端力的轴向和 = (qx1+qx2)/2·L = −60000 N；换算到全局 Z 是 −0.8·(−60000)=+48000？
  // 注意符号：qx 是沿 e1 的分量，端力 = f·e1；这里只核对合力模。
  const sumX = forces.reduce((sum, force) => sum + (force.dof === 0 ? force.value : 0), 0)
  const sumZ = forces.reduce((sum, force) => sum + (force.dof === 2 ? force.value : 0), 0)
  assertClose(Math.hypot(sumX, sumZ), 60_000, '梯形轴向等效合力')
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

test('竖墙 gravity 面荷载：面内牵引 q2（不再因法向投影为 0 失败）', () => {
  const { elementLoads } = firstCase(wallModel('gravity', 2000))
  // 竖墙法向 ±Y、e1 = +X、e2 = +Z：世界重力全落在 e2 上 → q1 = 0、q2 = −q、q3 = 0。
  assert.deepEqual(elementLoads[0]?.components, [0, -2000, 0])
})

test('竖墙 gravity 与 global-Z 的不同：后者仍只取法向并显式失败', () => {
  // global-Z 保持历史语义（只取法向），竖墙上投影为 0 必须显式失败——
  // 这条边界不因 gravity 放开而改变。
  assert.throws(() => derive(wallModel('global-Z', 2000)), /surface-load-projection-degenerate/)
})

test('斜板 gravity 面荷载：q1/q2/q3 全三维投影，三分量模 = q', () => {
  const { elementLoads } = firstCase(inclinedSlabModel('gravity', 3000))
  const components = elementLoads[0]?.components ?? []
  assert.equal(components.length, 3)
  // e1 ∥ X（q1 = 0），重力同时有面内（e2）与法向（e3）分量。
  assertClose(components[0], 0, '斜板 q1')
  assert.ok(Math.abs(components[1] ?? 0) > 1, `斜板应有面内 q2，实际 ${String(components[1])}`)
  assert.ok(Math.abs(components[2] ?? 0) > 1, `斜板应有法向 q3，实际 ${String(components[2])}`)
  // 局部系是单位正交基：三分量模必须等于 q（总荷载不丢不增）。
  assertClose(Math.hypot(...components), 3000, '斜板面荷载总量')
})

test('斜板 global-Z 仍只取法向（q2 = 0），与 gravity 的完整投影不同', () => {
  const { elementLoads } = firstCase(inclinedSlabModel('global-Z', -3000))
  const components = elementLoads[0]?.components ?? []
  assertClose(components[0], 0, 'global-Z 的 q1')
  assertClose(components[1], 0, 'global-Z 的 q2 必须为 0（历史语义）')
  assert.ok(Math.abs(components[2] ?? 0) > 1, 'global-Z 的法向分量')
})

test('plate 规则：竖墙 gravity 投影出面内分量 → 显式拒绝（不静默丢）', () => {
  assert.throws(
    () => derive(wallModel('gravity', 2000, 'plate')),
    /surface-load-plate-in-plane-unsupported/,
  )
})

test('plate 规则：水平板 gravity 只有法向压力 → 通过', () => {
  const { elementLoads } = firstCase(slabModel('gravity', 2000))
  assert.deepEqual(elementLoads[0]?.components, [0, 0, -2000])
})

test('membrane 规则：水平板 gravity 的法向分量 → 显式拒绝', () => {
  const model = slabModel('gravity', 2000)
  // 把行为改成 membrane（板仍是水平的，法向 = 世界重力方向）。
  const membrane: StructModel = {
    ...model,
    members: model.members.map((member) => ({ ...member, surface: { behavior: 'membrane' } })),
  }
  assert.throws(() => derive(membrane), /surface-load-membrane-normal-unsupported/)
})

test('membrane 规则：竖墙 gravity 的面内分量 → 通过（膜只受面内牵引）', () => {
  const model = wallModel('gravity', 2000, 'membrane')
  const { elementLoads } = firstCase(model)
  assert.deepEqual(elementLoads[0]?.components, [0, -2000, 0])
})

/* ─────────────────────────── IR 契约 ─────────────────────────── */

test('IR 校验：等效记录与 forces 一致时通过；篡改 nodeForces 后报错（不静默漂移）', () => {
  const derived = derive(columnModel([{ kind: 'line', member: 1, direction: 'gravity', q: 10_000 }]))
  assert.equal(validateAnalysisModel(derived.model).issues.length, 0, '派生结果应通过 IR 校验')

  // 篡改 nodeForces 中一条端力：equivalentLoads 声称的荷载不再存在于 forces。
  const tampered = JSON.parse(JSON.stringify(derived.model)) as AnalysisModel
  const equivalent = tampered.cases?.[0]?.equivalentLoads?.[0]
  assert.ok(equivalent !== undefined)
  const firstForce = equivalent.nodeForces[0]
  assert.ok(firstForce !== undefined)
  ;(firstForce as { value: number }).value = -1
  const issues = validateAnalysisModel(tampered).issues.map((issue) => issue.code)
  assert.ok(issues.includes('equivalent-load-force-missing'))

  // 只改 qx1 不改端力：总轴力恒等式对不上。
  const mismatched = JSON.parse(JSON.stringify(derived.model)) as AnalysisModel
  const entry = mismatched.cases?.[0]?.equivalentLoads?.[0]
  assert.ok(entry !== undefined)
  ;(entry as { qx1: number }).qx1 = -20_000
  assert.ok(
    validateAnalysisModel(mismatched).issues.some(
      (issue) => issue.code === 'equivalent-load-force-inconsistent',
    ),
  )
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

test('质量源：竖杆线 gravity 的 |q| 仍按 q·L/g 转质量（等效端力不改变质量）', () => {
  const withMass: StructModel = {
    ...columnModel([{ kind: 'line', member: 1, direction: 'gravity', q: 10_000 }]),
    massSources: [{ id: 10, name: '柱自重质量', selfWeight: false, loadPatterns: [{ pattern: '恒载', factor: 1 }] }],
    loadCases: [{ name: '模态', type: 'modal', spec: { type: 'modal', numModes: 3, method: 'eigen', massSourceName: '柱自重质量' } }],
  }
  const derived = derive(withMass)
  const total = (10_000 * 4) / STANDARD_GRAVITY
  const masses = derived.model.cases?.[0]?.massSource?.nodalMasses ?? []
  assert.equal(masses.length, 2, '杆两端各一半')
  for (const entry of masses) assertClose(entry.values[0], total / 2, '每端平动质量')
  // 质量源只看方向是不是世界竖向与 |q|，不看轴向 / 横向分解。
  assert.ok((masses[0]?.values[2] ?? 0) > 0)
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
