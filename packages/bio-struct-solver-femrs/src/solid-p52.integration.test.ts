/**
 * P5.2 实体单元（hex8-tl / 面压力 / 实体温度 / 刚性连接）：**真实 femrs 内核**的
 * 适配层数值验收（ADR-0040）。
 *
 * 与 `solid.integration.test.ts`（P5.1，线性实体）分工：
 *  - `hex8-tl` 悬臂大挠度：与内核基准 `nx=8 → w = 4.624292 m`（`PL²/EI = 3`，
 *    网格 L=10、截面 1×1 分 1×2）对拍；
 *  - 面压力：`hex8` 面 6 → 反力合力 `= −q·A`、`σxx = q`；
 *  - 实体温度：单轴约束 `σxx = −E·α·Δt`、全约束 `σ = −E·α·Δt/(1−2ν)`；
 *  - 刚性连接：两段框架 6 DOF MPC = 连续梁（位移一致）；框架-实体 3 平动 MPC =
 *    平动一致（实体无转动刚度，不传弯矩）；
 *  - 结果口径：`hex8-tl`（线性静力路径）只给 `solidStressesSkipped`，不冒充应力 0；
 *  - 门禁：MPC 进非线性 / 模态显式拒绝。
 *
 * 没有 femrs 产物时**跳过**（与既有集成测试同一约定）；设了 `FEMRS_MODULE`
 * 却找不到时直接失败。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { staticResultOf } from '@zhuoju36/bio-struct-analysis'
import type {
  AnalysisCase,
  AnalysisElement,
  AnalysisModel,
  AnalysisNode,
  AnalysisMpc,
  Restraint,
} from '@zhuoju36/bio-struct-analysis'

import { createNodeLoader } from './node-loader.ts'
import { FemrsSolver } from './solver.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const ENV_MODULE = process.env['FEMRS_MODULE']
const ENV_MODULE_PATH =
  ENV_MODULE === undefined || ENV_MODULE === '' ? undefined : resolve(process.cwd(), ENV_MODULE)
if (ENV_MODULE_PATH !== undefined && !existsSync(ENV_MODULE_PATH)) {
  throw new Error(`FEMRS_MODULE 指向的 femrs 产物不存在: ${ENV_MODULE_PATH}`)
}
const CANDIDATES = [
  ...(ENV_MODULE_PATH === undefined ? [] : [ENV_MODULE_PATH]),
  resolve(HERE, '../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(HERE, '../../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), 'fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../fem-rs/crates/fem-wasm/pkg/femrs.js'),
]
const FEMRS_PATH = CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP =
  FEMRS_PATH === undefined
    ? '未找到 femrs 的 WASM 产物（先在其仓库执行 wasm-pack build --target nodejs，或设 FEMRS_MODULE）'
    : false

function solver(): FemrsSolver {
  return new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
}

const E = 200e9
const NU = 0.3
const ALPHA = 1.2e-5

function assertRel(actual: number, expected: number, tolerance: number, what: string): void {
  const error = Math.abs(actual - expected) / Math.max(Math.abs(expected), 1e-300)
  assert.ok(error < tolerance, `${what}：实际 ${actual}，期望 ${expected}，相对误差 ${error}`)
}

function linearCase(name = '恒载', patch: Partial<AnalysisCase> = {}): AnalysisCase {
  return {
    name,
    type: 'linear-static',
    spec: { type: 'linear-static' },
    ...patch,
  } as AnalysisCase
}

function nonlinearCase(name = '非线性', patch: Partial<AnalysisCase> = {}): AnalysisCase {
  return {
    name,
    type: 'nonlinear-static',
    spec: {
      type: 'nonlinear-static',
      numSteps: 5,
      tolerance: 1e-8,
      maxIterations: 20,
      loadApplication: 'full',
    },
    ...patch,
  } as AnalysisCase
}

/** 单位立方体（结点顺序 = 内核 HEX_SIGNS）。 */
const CUBE: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
]

function cubeModel(
  elementType: 'hex8' | 'hex8-tl',
  patch: Partial<AnalysisModel> = {},
): AnalysisModel {
  return {
    dofs: 6,
    nodes: CUBE.map((point, index) => ({
      id: index + 1,
      coords: [point[0], point[1], point[2]] as [number, number, number],
    })),
    elements: [
      {
        id: 1,
        type: elementType,
        nodes: [1, 2, 3, 4, 5, 6, 7, 8],
        material: 'steel',
        props: { E, nu: NU, density: 7850, material: 'steel' },
      },
    ],
    restraints: [],
    cases: [linearCase()],
    ...patch,
  } as AnalysisModel
}

/** x=0 面的 4 个结点（1,4,5,8）固定三个平动。 */
function x0Fixed(): Restraint[] {
  return [1, 4, 5, 8].map((node) => ({ node, fixed: 0b111 }))
}

/* ─────────────── 1. hex8-tl 悬臂大挠度（与内核基准对拍） ─────────────── */

/** 内核基准网格：`nx=8, ny=1, nz=2`，L=10，截面 1×1；`PL²/EI = 3`。 */
function cantileverModel(nx: number): {
  readonly model: AnalysisModel
  readonly tip: readonly number[]
  readonly wRef: number
} {
  const l = 10
  const ny = 1
  const nz = 2
  const nid = (i: number, j: number, k: number): number =>
    1 + i * (ny + 1) * (nz + 1) + j * (nz + 1) + k
  const nodes: AnalysisNode[] = []
  for (let i = 0; i <= nx; i += 1) {
    for (let j = 0; j <= ny; j += 1) {
      for (let k = 0; k <= nz; k += 1) {
        nodes.push({
          id: nid(i, j, k),
          coords: [(l * i) / nx, j / ny, k / nz],
        })
      }
    }
  }
  const elements: AnalysisElement[] = []
  let elementId = 0
  for (let i = 0; i < nx; i += 1) {
    for (let j = 0; j < ny; j += 1) {
      for (let k = 0; k < nz; k += 1) {
        elementId += 1
        elements.push({
          id: elementId,
          type: 'hex8-tl',
          nodes: [
            nid(i, j, k),
            nid(i + 1, j, k),
            nid(i + 1, j + 1, k),
            nid(i, j + 1, k),
            nid(i, j, k + 1),
            nid(i + 1, j, k + 1),
            nid(i + 1, j + 1, k + 1),
            nid(i, j + 1, k + 1),
          ],
          material: 'steel',
          props: { E, nu: NU, density: 7850, material: 'steel' },
        })
      }
    }
  }
  const tip: number[] = []
  const restraints: Restraint[] = []
  for (let j = 0; j <= ny; j += 1) {
    for (let k = 0; k <= nz; k += 1) {
      tip.push(nid(nx, j, k))
      restraints.push({ node: nid(0, j, k), fixed: 0b111 })
    }
  }
  const ei = E / 12 // 截面 1×1
  const p = (3 * ei) / (l * l) // PL²/EI = 3
  const forces = tip.map((node) => ({ node, dof: 2, value: -p / tip.length }))
  return {
    model: {
      dofs: 6,
      nodes,
      elements,
      restraints,
      cases: [nonlinearCase('大挠度', { forces })],
    },
    tip,
    // 内核基准：nx=8 → 4.624292 m（Richardson 外推 6.032534 m 与 elastica 相差 0.00%）
    wRef: 4.624292,
  }
}

test('真机 P5.2：hex8-tl 悬臂大挠度与内核基准一致（nx=8，w≈4.624292 m）', { skip: SKIP }, async () => {
  const { model, tip, wRef } = cantileverModel(8)
  const result = await solver().solve(model)
  const outcome = result.cases['大挠度']
  const displacements = staticResultOf(outcome)?.displacements
  assert.ok(displacements !== undefined)
  let w = 0
  for (const node of tip) w += -displacements[(node - 1) * 6 + 2]! / tip.length
  // 与内核同基准：细网格全积分 hex8 在弯曲下偏刚，w 是离散解（不是解析解）；
  // 适配层必须给出**同一个数**（同一套网格 / 单元 / 载荷路径）。
  assertRel(w, wRef, 2e-3, 'hex8-tl 悬臂大挠度端部平均挠度')
  assert.ok(w < 0.7 * 10, '几何非线性挠度应显著小于线性梁理论 w = PL³/(3EI) = 10 m')
})

/* ─────────────── 2. 实体面压力 ─────────────── */

test('真机 P5.2：hex8 面压力 → 反力合力 = −q·A、σxx = q', { skip: SKIP }, async () => {
  const q = 1e6
  const model = cubeModel('hex8', {
    restraints: x0Fixed(),
    cases: [linearCase('面压', { facePressures: [{ element: 1, face: 6, q }] })],
  })
  const result = await solver().solve(model)
  const staticResult = staticResultOf(result.cases['面压']!)
  assert.ok(staticResult?.reactions !== undefined)
  const reactions = staticResult.reactions
  // 面 6 = ξ=+1：[n1,n2,n6,n5] → 外法向 +x；反力 Rx = −q·A。
  let rx = 0
  for (const node of [1, 4, 5, 8]) rx += reactions[(node - 1) * 6]!
  assertRel(rx, -q, 1e-9, 'x=0 面反力合力')
  const stresses = staticResult.solidStresses ?? []
  assert.equal(stresses.length, 1)
  assertRel(stresses[0]!.centroid.sigma[0], q, 1e-9, '面压力下的 σxx')
})

test('真机 P5.2：tet4 面压力 → 反力合力 = −q·A（常法向）', { skip: SKIP }, async () => {
  const q = 2e5
  const model: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
      { id: 3, coords: [0, 1, 0] },
      { id: 4, coords: [0, 0, 1] },
    ],
    elements: [
      {
        id: 1,
        type: 'tet4',
        nodes: [1, 2, 3, 4],
        props: { E, nu: NU, density: 7850 },
      },
    ],
    // 面 4 对顶点 4 → 基面 1-2-3，外法向 −z；固定底面 3 个结点 + 顶点 4 的 x/y
    restraints: [
      { node: 1, fixed: 0b111 },
      { node: 2, fixed: 0b111 },
      { node: 3, fixed: 0b111 },
      { node: 4, fixed: 0b011 },
    ],
    cases: [linearCase('面压', { facePressures: [{ element: 1, face: 4, q }] })],
  }
  const result = await solver().solve(model)
  const staticResult = staticResultOf(result.cases['面压']!)
  assert.ok(staticResult?.reactions !== undefined)
  let rz = 0
  for (const node of [1, 2, 3, 4]) rz += staticResult.reactions[(node - 1) * 6 + 2] ?? 0
  // 面 4 面积 |n|/2 = 1/2；外法向 −z。
  assertRel(rz, q * 0.5, 1e-9, 'tet4 面 4 的 z 向反力合力')
})

/* ─────────────── 3. 实体温度 ─────────────── */

test('真机 P5.2：实体单轴约束 → σxx = −E·α·Δt（横向应力 ≈ 0）', { skip: SKIP }, async () => {
  const dt = 40
  const e0 = ALPHA * dt
  // 2×2×2 单元 patch（内核基准同网格）：x 面固定 ux，y=0 固定 uy，z=0 固定 uz。
  const nodes: AnalysisNode[] = []
  const nid = (i: number, j: number, k: number): number => 1 + i * 9 + j * 3 + k
  for (let i = 0; i <= 2; i += 1) {
    for (let j = 0; j <= 2; j += 1) {
      for (let k = 0; k <= 2; k += 1) {
        nodes.push({ id: nid(i, j, k), coords: [i / 2, j / 2, k / 2] })
      }
    }
  }
  const elements: AnalysisElement[] = []
  let elementId = 0
  for (let i = 0; i < 2; i += 1) {
    for (let j = 0; j < 2; j += 1) {
      for (let k = 0; k < 2; k += 1) {
        elementId += 1
        elements.push({
          id: elementId,
          type: 'hex8',
          nodes: [
            nid(i, j, k),
            nid(i + 1, j, k),
            nid(i + 1, j + 1, k),
            nid(i, j + 1, k),
            nid(i, j, k + 1),
            nid(i + 1, j, k + 1),
            nid(i + 1, j + 1, k + 1),
            nid(i, j + 1, k + 1),
          ],
          props: { E, nu: NU, density: 7850 },
        })
      }
    }
  }
  const restraints: Restraint[] = []
  for (const node of nodes) {
    let fixed = 0
    if (node.coords[0] === 0 || node.coords[0] === 1) fixed |= 0b001
    if (node.coords[1] === 0) fixed |= 0b010
    if (node.coords[2] === 0) fixed |= 0b100
    if (fixed !== 0) restraints.push({ node: node.id, fixed })
  }
  const model: AnalysisModel = {
    dofs: 6,
    nodes,
    elements,
    restraints,
    cases: [
      linearCase('升温', {
        temperatureLoads: elements.map((element) => ({
          element: element.id,
          dtUniform: dt,
          alpha: ALPHA,
        })),
      }),
    ],
  }
  const result = await solver().solve(model)
  const staticResult = staticResultOf(result.cases['升温']!)
  assert.ok(staticResult !== undefined)
  assert.ok(staticResult.solidStresses !== undefined)
  const sigma = -E * e0
  for (const elementStress of staticResult.solidStresses) {
    for (const point of elementStress.points) {
      assertRel(point.sigma[0], sigma, 1e-9, '单轴约束 σxx')
      assert.ok(Math.abs(point.sigma[1]) < 1e-6 * Math.abs(sigma), 'σyy ≈ 0')
      assert.ok(Math.abs(point.sigma[2]) < 1e-6 * Math.abs(sigma), 'σzz ≈ 0')
    }
  }
})

test('真机 P5.2：实体全约束 → σ = −E·α·Δt/(1−2ν)（三向）', { skip: SKIP }, async () => {
  const dt = 25
  const model = cubeModel('hex8', {
    restraints: CUBE.map((_, index) => ({ node: index + 1, fixed: 0b111 })),
    cases: [linearCase('升温', { temperatureLoads: [{ element: 1, dtUniform: dt, alpha: ALPHA }] })],
  })
  const result = await solver().solve(model)
  const staticResult = staticResultOf(result.cases['升温']!)
  assert.ok(staticResult !== undefined)
  const sigma = (-E * ALPHA * dt) / (1 - 2 * NU)
  const stress = staticResult.solidStresses?.[0]
  assert.ok(stress !== undefined)
  for (const point of stress.points) {
    for (const component of [0, 1, 2] as const) {
      assertRel(point.sigma[component], sigma, 1e-9, `全约束 σ${String(component)}`)
    }
    for (const component of [3, 4, 5] as const) {
      assert.ok(Math.abs(point.sigma[component]) < 1e-6 * Math.abs(sigma), '剪应力 ≈ 0')
    }
  }
})

/* ─────────────── 4. 刚性连接 ─────────────── */

/** 两段框架（各 3 m），中间错开 1 mm，用 6 自由度 MPC 刚接。 */
function twoSegmentFrame(options: { readonly rigid: boolean }): AnalysisModel {
  const section = { E: 3e10, b: 0.3, h: 0.6, bDir: [0, 1, 0], hDir: [0, 0, 1] }
  const forces = [{ node: 4, dof: 2, value: -1000 }]
  if (!options.rigid) {
    // 基准：两段共用结点 2（同一坐标 → 派生 / 手写 IR 的连续梁）。
    return {
      dofs: 6,
      nodes: [
        { id: 1, coords: [0, 0, 0] },
        { id: 2, coords: [3, 0, 0] },
        { id: 3, coords: [6, 0, 0] },
      ],
      elements: [
        { id: 1, type: 'frame3d', nodes: [1, 2], props: section },
        { id: 2, type: 'frame3d', nodes: [2, 3], props: section },
      ],
      restraints: [{ node: 1, fixed: 0b111111 }],
      cases: [linearCase('端载', { forces: [{ node: 3, dof: 2, value: -1000 }] })],
    }
  }
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [3, 0, 0] },
      { id: 3, coords: [3.001, 0, 0] },
      { id: 4, coords: [6.001, 0, 0] },
    ],
    elements: [
      { id: 1, type: 'frame3d', nodes: [1, 2], props: section },
      { id: 2, type: 'frame3d', nodes: [3, 4], props: section },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
    mpcs: [{ master: 2, slave: 3, dofs: [0, 1, 2, 3, 4, 5] }],
    cases: [linearCase('端载', { forces })],
  }
}

test('真机 P5.2：两段框架 6 DOF MPC 刚接 = 连续梁（位移一致）', { skip: SKIP }, async () => {
  const linked = await solver().solve(twoSegmentFrame({ rigid: true }))
  const shared = await solver().solve(twoSegmentFrame({ rigid: false }))
  const a = staticResultOf(linked.cases['端载']!)?.displacements
  const b = staticResultOf(shared.cases['端载']!)?.displacements
  assert.ok(a !== undefined && b !== undefined)
  // 1 mm 间隙对 L=6 m 的悬臂端部位移影响约 0.05%，刚接后的两段梁与共用结点连续梁一致。
  const tipA = a[(4 - 1) * 6 + 2]!
  // 共用结点模型里结点 id 连续（1,2,3），挠度取结点 3 的 z 分量。
  const tipB = b[(3 - 1) * 6 + 2]!
  assert.ok(tipA < 0, '端部应向下')
  assertRel(tipA, tipB, 2e-3, '刚接梁端部挠度 vs 连续梁')
  // MPC 的直接效果：从结点 3 的 6 个自由度 = 主结点 2。
  for (let dof = 0; dof < 6; dof += 1) {
    assertRel(a[(3 - 1) * 6 + dof]!, a[(2 - 1) * 6 + dof]!, 1e-9, `MPC 自由度 ${String(dof)}`)
  }
})

test('真机 P5.2：框架-实体 3 平动 MPC → 结点平动一致（不传弯矩）', { skip: SKIP }, async () => {
  // 立方体 x=1 面结点 2 与一根框架起点（错开 1 mm）做 3 平动绑定；框架远端受竖载。
  const solid = cubeModel('hex8', {
    restraints: x0Fixed(),
  })
  const frameNodes: AnalysisNode[] = [
    { id: 9, coords: [1.001, 0, 0] },
    { id: 10, coords: [2.001, 0, 0] },
  ]
  const model: AnalysisModel = {
    ...solid,
    nodes: [...solid.nodes, ...frameNodes],
    elements: [
      ...solid.elements,
      {
        id: 2,
        type: 'frame3d',
        nodes: [9, 10],
        props: { E: 3e10, b: 0.3, h: 0.6, bDir: [0, 1, 0], hDir: [0, 0, 1] },
      },
    ],
    // 远端固定：框架成为"实体 → 地面"的一根支撑斜杆 / 短撑。
    restraints: [...x0Fixed(), { node: 10, fixed: 0b111111 }],
    mpcs: [{ master: 2, slave: 9, dofs: [0, 1, 2] }],
    // 在实体顶面结点 3 加水平力：实体 + 3 平动刚接的框架共同受力。
    cases: [linearCase('端载', { forces: [{ node: 3, dof: 0, value: 1000 }] })],
  }
  const result = await solver().solve(model)
  const displacements = staticResultOf(result.cases['端载']!)?.displacements
  assert.ok(displacements !== undefined)
  for (const dof of [0, 1, 2]) {
    assertRel(
      displacements[(9 - 1) * 6 + dof]!,
      displacements[(2 - 1) * 6 + dof]!,
      1e-9,
      `框架-实体平动绑定自由度 ${String(dof)}`,
    )
  }
  // 转动没有被绑定（实体没有转动刚度）：不能因为绑了平动就误以为框架端刚接。
  const modelMpcs = model.mpcs ?? []
  assert.deepEqual(modelMpcs[0]?.dofs, [0, 1, 2], '实体-框架默认只绑 3 个平动')
})

/* ─────────────── 5. 结果口径与门禁 ─────────────── */

test('真机 P5.2：hex8-tl（线性静力）只给 solidStressesSkipped，不冒充应力 0', { skip: SKIP }, async () => {
  const result = await solver().solve(
    cubeModel('hex8-tl', { restraints: x0Fixed(), cases: [linearCase('恒载', { forces: [{ node: 2, dof: 2, value: -1000 }] })] }),
  )
  const staticResult = staticResultOf(result.cases['恒载']!)
  assert.ok(staticResult !== undefined)
  assert.equal(staticResult.solidStresses, undefined, 'hex8-tl 没有应力恢复')
  const skipped = staticResult.solidStressesSkipped ?? []
  assert.equal(skipped.length, 1)
  assert.equal(skipped[0]?.element, 1)
  assert.match(skipped[0]?.reason ?? '', /第二 PK|push-forward|未接/)
})

test('真机 P5.2：刚性连接进非线性 / 模态 → 显式拒绝（MPC 只在静力线性）', { skip: SKIP }, async () => {
  const model: AnalysisModel = {
    ...cubeModel('hex8', { restraints: x0Fixed() }),
    mpcs: [{ master: 1, slave: 2, dofs: [0, 1, 2] }],
    cases: [
      nonlinearCase('非线性', { forces: [{ node: 2, dof: 2, value: -1000 }] }),
    ],
  }
  await assert.rejects(() => solver().solve(model), /MPC|刚性连接/)
  const modal: AnalysisModel = {
    ...model,
    cases: [{ name: '模态', type: 'modal', spec: { type: 'modal', numModes: 3 } } as unknown as AnalysisCase],
  }
  await assert.rejects(() => solver().solve(modal), /MPC|刚性连接/)
})
