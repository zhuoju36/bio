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
 *  - 面荷载（压力 / 膜牵引）与自重的真实求解：反力之和与外荷载 / 自重平衡；
 *  - 密度质量支持模态、温度 / 面内 2D 初应变、共旋三角壳非线性求解；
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

import { modalOf, staticResultOf } from '@building-in-one/bio-struct-analysis'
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

/* ───────────────────────── 面荷载 / 自重（真机求解） ───────────────────────── */

const TRIANGLE_AREA = 0.5 * 4 * 3

test('真机 shell3：法向压力产生非零响应，反力之和 = q·A', { skip: SKIP }, async () => {
  const base = cantileverTriangleModel()
  const model: AnalysisModel = {
    ...base,
    cases: [
      linearCase({
        elementLoads: [{ element: 1, components: [0, 0, -5000] }],
      }),
    ],
  }
  const result = await solver().solve(model)
  const run = staticResultOf(result.cases['恒载'])
  assert.ok(run !== undefined)
  const w3 = run.displacements?.[2 * 6 + 2]
  assert.ok(w3 !== undefined && Number.isFinite(w3) && w3 < 0, `结点 3 应有向下挠度，实际 ${String(w3)}`)
  const rz = (run.reactions?.[0 * 6 + 2] ?? 0) + (run.reactions?.[1 * 6 + 2] ?? 0)
  const expected = 5000 * TRIANGLE_AREA
  assert.ok(Math.abs(rz - expected) <= 1e-6 * expected, `反力 z 之和应 = ${expected}，实际 ${rz}`)
})

test('真机 shell3：面内牵引产生非零响应，反力之和 = q·A', { skip: SKIP }, async () => {
  const base = cantileverTriangleModel()
  const model: AnalysisModel = {
    ...base,
    cases: [
      linearCase({
        elementLoads: [{ element: 1, components: [5000, 0, 0] }],
      }),
    ],
  }
  const result = await solver().solve(model)
  const run = staticResultOf(result.cases['恒载'])
  assert.ok(run !== undefined)
  const ux3 = run.displacements?.[2 * 6]
  assert.ok(ux3 !== undefined && Number.isFinite(ux3) && ux3 > 0, `结点 3 应有 +x 位移，实际 ${String(ux3)}`)
  const rx = (run.reactions?.[0 * 6] ?? 0) + (run.reactions?.[1 * 6] ?? 0)
  const expected = -5000 * TRIANGLE_AREA
  assert.ok(Math.abs(rx - expected) <= 1e-6 * Math.abs(expected), `反力 x 之和应 = ${expected}，实际 ${rx}`)
})

test('真机 shell3：自重产生非零响应，反力之和 = ρ·t·A·g', { skip: SKIP }, async () => {
  const base = cantileverTriangleModel()
  const model: AnalysisModel = { ...base, cases: [linearCase({ gravity: 1 })] }
  const result = await solver().solve(model)
  const run = staticResultOf(result.cases['恒载'])
  assert.ok(run !== undefined)
  const w3 = run.displacements?.[2 * 6 + 2]
  assert.ok(w3 !== undefined && Number.isFinite(w3) && w3 < 0, `结点 3 应有向下挠度，实际 ${String(w3)}`)
  const rz = (run.reactions?.[0 * 6 + 2] ?? 0) + (run.reactions?.[1 * 6 + 2] ?? 0)
  const expected = 7850 * 0.2 * TRIANGLE_AREA * 9.80665
  assert.ok(Math.abs(rz - expected) <= 1e-6 * expected, `反力 z 之和应 = ${expected}，实际 ${rz}`)
})

/* ───────────────────────── 模态 / 温度 / 初应变 / 共旋 ───────────────────────── */

test('真机 shell3：密度质量支持模态（与 shell4 同口径）', { skip: SKIP }, async () => {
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
  const result = await solver().solve(model)
  const modal = modalOf(result, '模态')
  assert.ok(modal !== undefined, 'shell3 模态必须产出结果')
  assert.ok(modal.frequencies.length >= 1)
  assert.ok(
    modal.frequencies.every((frequency) => Number.isFinite(frequency) && frequency > 0),
    `shell3 频率应为正有限值：${modal.frequencies.join(', ')}`,
  )
})

test('真机 shell3：屈曲路径使用膜内力几何刚度求解', { skip: SKIP }, async () => {
  const nLen = 4
  const b = 0.2
  const span = 10
  const E = 200e9
  const nu = 0.3
  const thickness = 0.02
  const nodes: AnalysisNode[] = []
  const id = (i: number, j: number): number => i * 2 + j + 1
  for (let i = 0; i <= nLen; i += 1) {
    for (let j = 0; j <= 1; j += 1) {
      nodes.push({ id: id(i, j), coords: [b * j, (span * i) / nLen, 0] })
    }
  }
  const elements: AnalysisElement[] = []
  let eid = 0
  for (let i = 0; i < nLen; i += 1) {
    for (const corners of [
      [id(i, 0), id(i, 1), id(i + 1, 1)],
      [id(i, 0), id(i + 1, 1), id(i + 1, 0)],
    ]) {
      eid += 1
      elements.push({ id: eid, type: 'shell3', nodes: corners, props: { E, nu, thickness } })
    }
  }
  const pRef = 1000
  const model: AnalysisModel = {
    dofs: 6,
    nodes,
    elements,
    restraints: [
      { node: id(0, 0), fixed: 0b111111 },
      { node: id(0, 1), fixed: 0b111111 },
    ],
    cases: [
      linearCase({
        name: '轴压',
        forces: [
          { node: id(nLen, 0), dof: 1, value: -pRef / 2 },
          { node: id(nLen, 1), dof: 1, value: -pRef / 2 },
          { node: id(nLen, 0), dof: 2, value: 0.5 },
          { node: id(nLen, 1), dof: 2, value: 0.5 },
        ],
      }),
      {
        name: '屈曲',
        type: 'buckling',
        spec: { type: 'buckling', numModes: 1, referenceCase: '轴压' },
      } as AnalysisCase,
    ],
  }
  const result = await solver().solve(model)
  const outcome = result.cases['屈曲']
  assert.equal(outcome?.kind, 'buckling')
  if (outcome?.kind !== 'buckling') return
  assert.ok(outcome.buckling.factors.length >= 1)
  assert.ok(outcome.buckling.factors.every((factor) => Number.isFinite(factor) && factor > 0))
})

test('真机 shell3：时程路径使用 density 质量求解', { skip: SKIP }, async () => {
  const base = cantileverTriangleModel()
  const model: AnalysisModel = {
    ...base,
    cases: [
      {
        name: '时程',
        type: 'time-history',
        timeSeries: [{ node: 3, dof: 2, kind: 'const', a: -1000 }],
        spec: {
          type: 'time-history',
          linearity: 'linear',
          method: 'direct',
          dt: 1e-5,
          steps: 20,
        },
      } as AnalysisCase,
    ],
  }
  const result = await solver().solve(model)
  const outcome = result.cases['时程']
  assert.equal(outcome?.kind, 'time-history')
  if (outcome?.kind !== 'time-history') return
  assert.equal(outcome.timeHistory.steps, 20)
  assert.ok(
    outcome.timeHistory.displacements.some((u) =>
      Array.from(u).some((value) => Number.isFinite(value) && Math.abs(value) > 0),
    ),
    'shell3 时程应产生非零位移',
  )
})

test('真机 shell3：模态 + 反应谱路径可求解', { skip: SKIP }, async () => {
  const base = cantileverTriangleModel()
  const model: AnalysisModel = {
    ...base,
    cases: [
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 3, massSource: 'dead', method: 'eigen' },
      } as AnalysisCase,
      {
        name: '反应谱',
        type: 'response-spectrum',
        spec: {
          type: 'response-spectrum',
          modalCase: '模态',
          combination: 'srss',
          damping: 0.05,
          spectrum: {
            kind: 'inline',
            valueKind: 'acceleration',
            points: [
              { period: 0.1, value: 2 },
              { period: 2, value: 0.5 },
            ],
          },
        },
      } as AnalysisCase,
    ],
  }
  const result = await solver().solve(model)
  assert.equal(result.cases['模态']?.kind, 'modal')
  assert.equal(result.cases['反应谱']?.kind, 'response-spectrum')
})

test('真机 shell3：温度荷载产生非零响应（均匀 + 梯度）', { skip: SKIP }, async () => {
  const base = cantileverTriangleModel()
  const model: AnalysisModel = {
    ...base,
    cases: [
      linearCase({
        temperatureLoads: [{ element: 1, dtUniform: 20, dtGradient: 10, alpha: 1.2e-5 }],
      }),
    ],
  }
  const result = await solver().solve(model)
  const run = staticResultOf(result.cases['恒载'])
  assert.ok(run?.displacements !== undefined)
  assert.ok(
    run.displacements.some((value) => Number.isFinite(value) && Math.abs(value) > 0),
    'shell3 温度荷载应产生非零位移',
  )
})

test('真机 shell3：面内 2D 初始应变产生非零响应', { skip: SKIP }, async () => {
  const base = cantileverTriangleModel()
  const model: AnalysisModel = {
    ...base,
    cases: [
      linearCase({
        initialStrain2DLoads: [{ element: 1, ex: 1e-3, ey: -5e-4, gxy: 2e-4 }],
      }),
    ],
  }
  const result = await solver().solve(model)
  const run = staticResultOf(result.cases['恒载'])
  assert.ok(run?.displacements !== undefined)
  assert.ok(
    run.displacements.some((value) => Number.isFinite(value) && Math.abs(value) > 0),
    'shell3 面内初始应变应产生非零位移',
  )
})

test('真机 shell3：P-Delta 路径使用几何刚度求解', { skip: SKIP }, async () => {
  const base = cantileverTriangleModel()
  const model: AnalysisModel = {
    ...base,
    cases: [
      {
        name: 'PΔ',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-8,
          maxIterations: 50,
          loadApplication: 'full',
          solution: 'p-delta',
        },
        forces: [{ node: 3, dof: 2, value: -1000 }],
      } as AnalysisCase,
    ],
  }
  const result = await solver().solve(model)
  const outcome = result.cases['PΔ']
  const run = staticResultOf(outcome)
  assert.ok(run?.displacements !== undefined)
  const w3 = run.displacements[2 * 6 + 2]
  assert.ok(w3 !== undefined && Number.isFinite(w3) && w3 < 0)
  assert.equal(outcome?.kind, 'p-delta')
  assert.equal(outcome.kind === 'p-delta' && outcome.pDelta.converged, true)
})

test('真机 shell3-corotational：弧长法路径可求解', { skip: SKIP }, async () => {
  const base = cantileverTriangleModel()
  const model: AnalysisModel = {
    ...base,
    elements: [{ id: 1, type: 'shell3-corotational', nodes: [1, 2, 3], props: DENSITY_PROPS }],
    cases: [
      {
        name: '弧长',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 5,
          maxIterations: 50,
          tolerance: 1e-6,
          loadApplication: 'full',
          solution: 'arc-length',
        },
        elementLoads: [{ element: 1, components: [0, 0, -5000] }],
      } as AnalysisCase,
    ],
  }
  const result = await solver().solve(model)
  const outcome = result.cases['弧长']
  assert.equal(outcome?.kind, 'arc-length')
  if (outcome?.kind !== 'arc-length') return
  assert.ok(outcome.arcLength !== undefined)
  assert.ok(
    Array.from(outcome.result.displacements ?? []).some((value) => Number.isFinite(value) && value !== 0),
    'shell3-corotational 弧长路径应产生非零位移',
  )
})

test('真机 shell3-corotational：压力 / 膜荷载进入非线性装配并产生非零响应', { skip: SKIP }, async () => {
  const base = cantileverTriangleModel()
  const model: AnalysisModel = {
    ...base,
    elements: [{ id: 1, type: 'shell3-corotational', nodes: [1, 2, 3], props: DENSITY_PROPS }],
    cases: [
      {
        name: '非线性',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 4,
          maxIterations: 50,
          tolerance: 1e-6,
          loadApplication: 'full',
          solution: 'standard',
        },
        elementLoads: [{ element: 1, components: [200, 0, -5000] }],
      } as AnalysisCase,
    ],
  }
  const result = await solver().solve(model)
  const run = staticResultOf(result.cases['非线性'])
  assert.ok(run?.displacements !== undefined)
  const w3 = run.displacements[2 * 6 + 2]
  assert.ok(w3 !== undefined && Number.isFinite(w3) && w3 < 0, `共旋三角壳应有向下挠度，实际 ${String(w3)}`)
})
