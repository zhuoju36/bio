/**
 * P6.2 三角壳 `shell3`：**真实 femrs 内核**的适配层验收（ADR-0038）。
 *
 * 与 `solver.test.ts`（替身模块）分工不同：这里验证"IR → 内核 → 结果"的数值，
 * 替身只能证明调用参数对。
 *
 * 覆盖的决策点：
 *
 *  - 三角壳能真正求解，且**反力之和 = 施加的结点荷载**（平衡）；
 *  - **常应变 patch 对拍**：同样的均匀拉伸，用 2 个三角壳（CST）与 1 个四角壳
 *    （MITC4 膜）算出的位移一致——两者对常应变都是精确的，不一致就说明三角壳
 *    的局部系 / 刚度装反了；
 *  - 面荷载 / 自重 / 模态 **显式拒绝**（内核 addShell3 没有压力 / 密度入口）；
 *  - 端力口径是**全局 18 分量**（3 结点 × 6）。
 *
 * 没有 femrs 产物时**跳过**（与既有集成测试同一约定）；设了 `FEMRS_MODULE`
 * 却找不到时直接失败。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { staticResultOf } from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisCase,
  AnalysisElement,
  AnalysisModel,
  AnalysisNode,
  Restraint,
} from '@building-in-one/bio-struct-analysis'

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

const SHELL_PROPS: Readonly<Record<string, unknown>> = {
  E: 200e9,
  nu: 0.3,
  thickness: 0.2,
}
const DENSITY_PROPS: Readonly<Record<string, unknown>> = { ...SHELL_PROPS, density: 7850 }

function linearCase(patch: Partial<AnalysisCase> = {}): AnalysisCase {
  return {
    name: '恒载',
    type: 'linear-static',
    spec: { type: 'linear-static' },
    ...patch,
  } as AnalysisCase
}

/** 方形板（L×L，XY 平面）的结点；id 从 1 开始，按 i + j·(n+1) + 1 编号。 */
function squareNodes(n: number, length = 1): { nodes: AnalysisNode[]; id: (i: number, j: number) => number } {
  const nodes: AnalysisNode[] = []
  const id = (i: number, j: number): number => j * (n + 1) + i + 1
  for (let j = 0; j <= n; j += 1) {
    for (let i = 0; i <= n; i += 1) {
      nodes.push({ id: id(i, j), coords: [(i * length) / n, (j * length) / n, 0] })
    }
  }
  return { nodes, id }
}

/** 一块 4 结点方形壳（MITC4），用于常应变对拍。 */
function quadPatchModel(): AnalysisModel {
  const { nodes, id } = squareNodes(1, 1)
  const elements: AnalysisElement[] = [
    { id: 1, type: 'shell4', nodes: [id(0, 0), id(1, 0), id(1, 1), id(0, 1)], props: SHELL_PROPS },
  ]
  // 均匀单轴拉伸 σx = 1 MPa（板厚方向 0）：右边缘一致结点力 = σ·t·H/2。
  const traction = 1e6 * 0.2 * 1
  const forces = [
    { node: id(1, 0), dof: 0, value: traction / 2 },
    { node: id(1, 1), dof: 0, value: traction / 2 },
  ]
  // 左边缘：ux = 0；下边缘：uy = 0（去掉刚体位移）；原点：uz = 0（去掉离面刚体位移）。
  const restraints: Restraint[] = [
    { node: id(0, 0), fixed: 0b010011 },
    { node: id(0, 1), fixed: 0b000001 },
  ]
  return {
    dofs: 6,
    nodes,
    elements,
    restraints,
    cases: [linearCase({ forces })],
  }
}

/** 同一块方形用两个三角壳划分（对角线 1–3）。 */
function trianglePatchModel(): AnalysisModel {
  const { nodes, id } = squareNodes(1, 1)
  const elements: AnalysisElement[] = [
    { id: 1, type: 'shell3', nodes: [id(0, 0), id(1, 0), id(1, 1)], props: SHELL_PROPS },
    { id: 2, type: 'shell3', nodes: [id(0, 0), id(1, 1), id(0, 1)], props: SHELL_PROPS },
  ]
  const traction = 1e6 * 0.2 * 1
  // 与四角壳**同一组**结点力：右边缘两端各一半（一致结点力只取决于边缘长度，
  // 与内部怎么划分无关）。
  const forces = [
    { node: id(1, 0), dof: 0, value: traction / 2 },
    { node: id(1, 1), dof: 0, value: traction / 2 },
  ]
  const restraints: Restraint[] = [
    { node: id(0, 0), fixed: 0b010011 },
    { node: id(0, 1), fixed: 0b000001 },
  ]
  return {
    dofs: 6,
    nodes,
    elements,
    restraints,
    cases: [linearCase({ forces })],
  }
}

/** 一块悬臂三角板：结点 1–2 固定，结点 3 受竖向下压（用于平衡 / 反力检查）。 */
function cantileverTriangleModel(): AnalysisModel {
  const nodes: AnalysisNode[] = [
    { id: 1, coords: [0, 0, 0] },
    { id: 2, coords: [4, 0, 0] },
    { id: 3, coords: [2, 3, 0] },
  ]
  return {
    dofs: 6,
    nodes,
    elements: [{ id: 1, type: 'shell3', nodes: [1, 2, 3], props: DENSITY_PROPS }],
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b111111 },
    ],
    cases: [linearCase({ forces: [{ node: 3, dof: 2, value: -10_000 }] })],
  }
}

/* ───────────────────────── 基本求解 / 平衡 ───────────────────────── */

test('真机 shell3：悬臂三角板受结点荷载可求解，反力之和 = 施加荷载', { skip: SKIP }, async () => {
  const result = await solver().solve(cantileverTriangleModel())
  const run = staticResultOf(result.cases['恒载'])
  assert.ok(run !== undefined, '必须有恒载工况的静力结果')
  const displacements = run.displacements
  assert.ok(displacements !== undefined, '静力结果必须带位移')
  assert.equal(displacements.length, 18, '3 结点 × 6 自由度')

  const w3 = displacements[2 * 6 + 2]!
  assert.ok(Number.isFinite(w3) && w3 < 0, `结点 3 的挠度应为负（向下），实际 ${w3}`)

  // 反力：两个固定结点的 uz 之和 = +10000 N（平衡）。
  const reactionSum = (i: number): number => run.reactions?.[i * 6 + 2] ?? 0
  assert.ok(run.reactions !== undefined, '静力结果必须带反力')
  const total = reactionSum(0) + reactionSum(1)
  assert.ok(
    Math.abs(total - 10_000) <= 1e-6 * 10_000,
    `反力之和应为 +10000 N，实际 ${total}`,
  )
})

test('真机 shell3：常应变 patch 对拍——2 个三角壳与 1 个四角壳位移一致', { skip: SKIP }, async () => {
  const quad = await solver().solve(quadPatchModel())
  const triangle = await solver().solve(trianglePatchModel())
  const quadRun = staticResultOf(quad.cases['恒载'])
  const triangleRun = staticResultOf(triangle.cases['恒载'])
  assert.ok(quadRun !== undefined && triangleRun !== undefined)

  // 4 个角点的 ux：两种离散都对常应变精确，差值应在舍入量级。
  const ux = (run: typeof quadRun, index: number): number => run?.displacements?.[index * 6] ?? Number.NaN
  const pairs = [
    ['左下', 0],
    ['右下', 1],
    ['右上', 3],
    ['左上', 2],
  ] as const
  for (const [label, index] of pairs) {
    const a = ux(triangleRun, index)
    const b = ux(quadRun, index)
    assert.ok(
      Math.abs(a - b) <= Math.max(1e-12, Math.abs(b) * 1e-6),
      `${label} 的 ux：shell3 ${a} vs shell4 ${b}`,
    )
  }
  // 均匀拉伸：右边缘伸、左边缘缩，且左下点 ux = 0。
  assert.ok(ux(triangleRun, 1) > 0, '右下角应被拉伸')
  assert.ok(Math.abs(ux(triangleRun, 0)) < 1e-15, '左下角 ux 固定为 0')
})

/* ───────────────────────── 端力口径 ───────────────────────── */

test('真机 shell3：端力是全局 18 分量（bases = global），可与应力链路区分', { skip: SKIP }, async () => {
  const result = await solver().solve(cantileverTriangleModel())
  const run = staticResultOf(result.cases['恒载'])
  const table = run?.localEndForces
  assert.ok(table !== undefined, '静力结果必须带端力表')
  assert.deepEqual(table.types, ['shell3'])
  assert.deepEqual(table.bases, ['global'], 'shell3 的 local_end_forces 是全局节点分量')
  const start = table.offsets[0]!
  const end = table.offsets[1]!
  assert.equal(end - start, 18, '3 结点 × 6 个全局分量')
  // 端力是单元**内力**：三个结点的 z 向分量自平衡（之和为 0），
  // 施加的 -10000 N 由支座反力承担（见上一条用例）。
  let sumZ = 0
  for (let node = 0; node < 3; node += 1) {
    sumZ += table.values[start + node * 6 + 2] ?? 0
  }
  assert.ok(Math.abs(sumZ) <= 1e-6, `端力 z 分量应自平衡（之和为 0），实际 ${sumZ}`)
})

/* ───────────────────────── 能力边界（IR 校验拦） ───────────────────────── */

test('真机 shell3：面荷载被拒（内核没有压力入口，结果不会静默丢弃）', { skip: SKIP }, async () => {
  const base = cantileverTriangleModel()
  const model: AnalysisModel = {
    ...base,
    cases: [
      linearCase({
        elementLoads: [{ element: 1, components: [0, 0, -5000] }],
      }),
    ],
  }
  await assert.rejects(
    () => solver().solve(model),
    /shell3-element-load-unsupported|面荷载/,
  )
})

test('真机 shell3：自重工况被拒（addShell3 没有 density）', { skip: SKIP }, async () => {
  const base = cantileverTriangleModel()
  const model: AnalysisModel = { ...base, cases: [linearCase({ gravity: 1 })] }
  await assert.rejects(() => solver().solve(model), /shell3-gravity-unsupported/)
})

test('真机 shell3：模态被拒（质量恒为 0，频率会偏高）', { skip: SKIP }, async () => {
  const base = cantileverTriangleModel()
  const model: AnalysisModel = {
    ...base,
    cases: [
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 3, massSource: 'dead', method: 'eigen' },
      } as AnalysisCase,
    ],
  }
  await assert.rejects(() => solver().solve(model), /shell3-case-type-unsupported/)
})
