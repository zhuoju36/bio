import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  ElementTypeRegistry,
  cableAxialForceReport,
  staticResultOf,
  validateAnalysisModel,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisCase,
  AnalysisModel,
  CaseOutcome,
  CaseResult,
} from '@building-in-one/bio-struct-analysis'

import { createNodeLoader } from './node-loader.ts'
import { FemrsSolver } from './solver.ts'

/**
 * P4-A 索（`cable`）真机集成：现在由内核弹性悬链线索 `CatenaryCable` 实现。
 *
 * 三条判据：
 *  1. **线性路径显式拒绝**：IR 校验报 `cable-requires-nonlinear`，求解器不把它
 *     当桁架 / 框架静默算；
 *  2. **预应力解析对拍**：两端固定 + ε0 的悬链线张力
 *     `N = EA·(L0/L_s − 1) = EA·(−ε0/(1+ε0))`（有限应变口径，L_s=L0(1+ε0)）；
 *  3. **几何非线性解析对拍**：水平两段索 + 中点竖向荷载，解一个标量方程
 *     `EA(r−1) = P·r / (2·√(r²−1))`，与内核的顶点位移 / 轴力对拍；
 *  4. **自重口径**：内核密度不自重，适配层以恒定 dead distributed load
 *     `[0,0,−ρAg]` 施加；总反力 = 总自重、中点下垂为正。
 */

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

const E = 200e9
const AREA = 0.002
const EA = E * AREA

const NONLINEAR_SPEC = {
  type: 'nonlinear-static',
  numSteps: 20,
  tolerance: 1e-12,
  maxIterations: 100,
  loadApplication: 'full',
} as const

function solver(): FemrsSolver {
  if (FEMRS_PATH === undefined) throw new Error('未找到 femrs 产物')
  return new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH }) })
}

function cableProps(overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return { E, A: AREA, ...overrides }
}

function cableCase(
  name: string,
  extra: Partial<AnalysisCase> = {},
): AnalysisCase {
  return {
    name,
    type: 'nonlinear-static',
    spec: NONLINEAR_SPEC,
    ...extra,
  } as AnalysisCase
}

function nonlinearCaseResult(
  result: { readonly cases?: Readonly<Record<string, CaseOutcome>> },
  name: string,
): CaseResult {
  const entry = result.cases?.[name]
  assert.ok(entry !== undefined, `结果里必须包含工况 ${name}`)
  const caseResult = staticResultOf(entry)
  assert.ok(caseResult !== undefined, `工况 ${name} 必须产出静力类结果`)
  return caseResult
}

test('线性静力遇到 cable：IR 校验显式 cable-requires-nonlinear，求解器不静默算', { skip: SKIP }, async () => {
  const model: AnalysisModel = {
    dofs: 3,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [10, 0, 0] },
    ],
    elements: [{ id: 1, type: 'cable', nodes: [1, 2], props: cableProps({ prestrain: -0.001 }) }],
    restraints: [
      { node: 1, fixed: 0b111 },
      { node: 2, fixed: 0b111 },
    ],
    cases: [
      {
        name: '线性',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 2, dof: 0, value: 1000 }],
      } as AnalysisCase,
    ],
  }
  const registry = new ElementTypeRegistry()
  // 只登记 cable 类型，确认校验器走到的是**路径**判定而不是"类型未登记"。
  registry.register({ id: 'cable', nodeCount: 2, loadComponents: 0, supportedLoadComponents: [], requiredProps: ['E', 'A'] })
  const report = validateAnalysisModel(model, registry)
  assert.ok(
    report.issues.some((issue) => issue.code === 'cable-requires-nonlinear'),
    '线性静力 + cable 必须报 cable-requires-nonlinear',
  )
  await assert.rejects(
    () => solver().solve(model),
    /cable-requires-nonlinear|cable.*nonlinear-static|只受拉索/,
  )
})

test('预应变解析对拍：N = EA·(−ε0/(1+ε0))（两端固定、无外荷载，L_s=L0(1+ε0)）', { skip: SKIP }, async () => {
  const eps0 = -0.002
  const model: AnalysisModel = {
    dofs: 3,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [10, 0, 0] },
    ],
    elements: [{ id: 1, type: 'cable', nodes: [1, 2], props: cableProps({ prestrain: eps0 }) }],
    restraints: [
      { node: 1, fixed: 0b111 },
      // 结点 2 的**横向**（uy）留一个自由自由度：索张紧时几何刚度 N/L > 0，
      // 方程可解；轴向固定 ⇒ 预应变不会被位移释放，轴力可精确对拍。
      { node: 2, fixed: 0b101 },
    ],
    cases: [cableCase('预张')],
  }
  const result = await solver().solve(model)
  const caseResult = nonlinearCaseResult(result, '预张')
  const report = cableAxialForceReport(caseResult)
  assert.equal(report.forces.length, 1, '必须有一根索的轴力结果')
  const force = report.forces[0]!
  assert.equal(force.elementId, 1)
  // 预张：L_s=L0(1+ε0)、几何长度仍是 L0，所以悬链线张力
  // N = EA·(L0/L_s − 1) = EA·(−ε0/(1+ε0))；为负 ε0 时拉为正。
  const expected = EA * (-eps0 / (1 + eps0))
  assert.ok(
    Math.abs(force.force - expected) < 1e-6 * expected,
    `轴力 ${force.force} 与解析 ${expected} 不符（L_s=L0(1+ε0) 的有限应变口径）`,
  )
  assert.equal(force.state, 'taut')
})

/** 水平两段索 + 中点竖向荷载的解析解（标量方程二分）。 */
function vCableAnalytic(options: {
  readonly halfSpan: number
  readonly ea: number
  readonly load: number
}): { readonly sag: number; readonly tension: number; readonly lengthRatio: number } {
  const { halfSpan: a, ea, load } = options
  // r = l / a（l 为单段当前长度）；方程 ea·(r−1) = P·r / (2·√(r²−1))
  const residual = (r: number): number =>
    ea * (r - 1) - (load * r) / (2 * Math.sqrt(r * r - 1))
  let low = 1 + 1e-12
  let high = 2
  // residual 在 low 处为负、high 处为正（大拉伸时材料项占优）。
  assert.ok(residual(low) < 0, '解析区间下界必须为负残差')
  assert.ok(residual(high) > 0, '解析区间上界必须为正残差')
  for (let i = 0; i < 200; i += 1) {
    const mid = (low + high) / 2
    if (residual(mid) < 0) low = mid
    else high = mid
  }
  const r = (low + high) / 2
  const sag = a * Math.sqrt(r * r - 1)
  return { sag, tension: ea * (r - 1), lengthRatio: r }
}

test('几何非线性解析对拍：两段索 + 中点竖向荷载的垂度与轴力', { skip: SKIP }, async () => {
  const halfSpan = 5
  const load = 10_000
  const analytic = vCableAnalytic({ halfSpan, ea: EA, load })
  const model: AnalysisModel = {
    dofs: 3,
    nodes: [
      { id: 1, coords: [-halfSpan, 0, 0] },
      { id: 2, coords: [halfSpan, 0, 0] },
      { id: 3, coords: [0, 0, 0] },
    ],
    elements: [
      { id: 1, type: 'cable', nodes: [1, 3], props: cableProps() },
      { id: 2, type: 'cable', nodes: [3, 2], props: cableProps() },
    ],
    restraints: [
      { node: 1, fixed: 0b111 },
      { node: 2, fixed: 0b111 },
    ],
    cases: [
      cableCase('中点荷载', { forces: [{ node: 3, dof: 2, value: -load }] }),
    ],
  }
  const result = await solver().solve(model)
  const caseResult = nonlinearCaseResult(result, '中点荷载')
  const report = cableAxialForceReport(caseResult)
  assert.equal(report.forces.length, 2, '两段索都有轴力')
  for (const force of report.forces) {
    assert.equal(force.state, 'taut')
    assert.ok(
      Math.abs(force.force - analytic.tension) < 1e-6 * analytic.tension,
      `索 ${force.elementId} 轴力 ${force.force} 与解析 ${analytic.tension} 不符`,
    )
  }
  // 中点位移：全局位移向量按 nodeIndex * dofs + comp，结点 3 的 z 分量（comp 2）。
  const node3Index = 2
  const dz = caseResult.displacements![node3Index * 3 + 2]!
  assert.ok(
    Math.abs(-dz - analytic.sag) < 1e-6 * analytic.sag,
    `中点垂度 ${-dz} 与解析 ${analytic.sag} 不符`,
  )
  // 平衡校核：2·N·sinθ = P，sinθ = sag / l。
  const length = halfSpan * analytic.lengthRatio
  assert.ok(
    Math.abs((2 * analytic.tension * analytic.sag) / length - load) < 1e-9 * load,
     '解析解自身必须满足竖向平衡',
  )
})

test('非线性自重：悬链线 dead load [0,0,−ρAg]，总反力 = 总自重、中点下垂', { skip: SKIP }, async () => {
  const density = 7850
  const span = 10
  const elementCount = 4
  const segment = span / elementCount
  const totalWeight = density * AREA * span * 9.80665
  const nodes = Array.from({ length: elementCount + 1 }, (_, index) => ({
    id: index + 1,
    coords: [index * segment, 0, 0] as const,
  }))
  const elements = Array.from({ length: elementCount }, (_, index) => ({
    id: index + 1,
    type: 'cable',
    nodes: [index + 1, index + 2],
    props: cableProps({ density }),
  }))
  const model: AnalysisModel = {
    dofs: 3,
    nodes,
    elements,
    restraints: [
      { node: 1, fixed: 0b111 },
      { node: elementCount + 1, fixed: 0b111 },
    ],
    cases: [cableCase('自重', { gravity: 1, forces: [] })],
  }
  const result = await solver().solve(model)
  const caseResult = nonlinearCaseResult(result, '自重')
  // 反力长度 = 结点数 × dofs；固定端反力竖向之和 = 总自重（向上为正）。
  let verticalReaction = 0
  for (const [index, node] of nodes.entries()) {
    if (node.id !== 1 && node.id !== elementCount + 1) continue
    verticalReaction += caseResult.reactions![index * 3 + 2]!
  }
  assert.ok(
    Math.abs(verticalReaction - totalWeight) < 1e-6 * totalWeight,
    `总反力 ${verticalReaction} 与总自重 ${totalWeight} 不符`,
  )
  // 中点（结点 3）下垂为负 Z；水平方向由于对称应接近 0。
  const midZ = caseResult.displacements![2 * 3 + 2]!
  assert.ok(midZ < 0, `中点应下垂（实际 z=${midZ}）`)
  assert.ok(Math.abs(midZ) < 0.5, `小垂度应远小于跨度（实际 ${midZ}）`)
  const report = cableAxialForceReport(caseResult)
  assert.equal(report.forces.length, elementCount)
  for (const force of report.forces) {
    assert.ok(force.force > 0, '自重垂度下索必须张紧')
  }
})

test('显式线荷载：cable 的全局均布向量走比例荷载（不作为结点力，也不被拒绝）', { skip: SKIP }, async () => {
  const span = 10
  const q = 1000
  const model: AnalysisModel = {
    dofs: 3,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [span, 0, 0] },
    ],
    elements: [{ id: 1, type: 'cable', nodes: [1, 2], props: cableProps() }],
    restraints: [
      { node: 1, fixed: 0b111 },
      // 留一个竖向自由度，避免"全固定 = 没有自由自由度"被内核拒绝；
      // 这里只保留 x/z 固定，i 端竖向支座反力应等于整根索的总线荷载。
      { node: 2, fixed: 0b101 },
    ],
    cases: [
      cableCase('线荷载', {
        elementLoads: [{ element: 1, components: [0, 0, -q] }],
      }),
    ],
  }
  const result = await solver().solve(model)
  const caseResult = nonlinearCaseResult(result, '线荷载')
  let verticalReaction = 0
  for (const [index, node] of model.nodes.entries()) {
    if (node.id !== 1 && node.id !== 2) continue
    verticalReaction += caseResult.reactions![index * 3 + 2]!
  }
  assert.ok(
    Math.abs(verticalReaction - q * span) < 1e-6 * q * span,
    `竖向总反力 ${verticalReaction} 应等于总比例线荷载 ${q * span}（N）`,
  )
  const report = cableAxialForceReport(caseResult)
  assert.equal(report.forces.length, 1)
  assert.ok(report.forces[0]!.force > 0, '垂度下索必须张紧')
  assert.equal(caseResult.catenaryForces?.length, 1, '悬链线索必须给出专用结果')
  assert.equal(caseResult.catenaryForces?.[0]?.slack, false)
  assert.ok((caseResult.catenaryForces?.[0]?.tension1 ?? 0) > 0)
  assert.ok((caseResult.catenaryForces?.[0]?.tension2 ?? 0) > 0)
  assert.ok((caseResult.catenaryForces?.[0]?.minTension ?? 0) > 0)
  const shape = caseResult.catenaryShapes?.[0]
  assert.ok(shape !== undefined, '悬链线索必须给出真实索形采样')
  assert.equal(shape.points.length, 21)
  assert.ok(
    shape.points.every((point) => point.length === 3 && point.every(Number.isFinite)),
    '索形采样点必须是有限的全局三维坐标',
  )
})

test('斜拉小框架：frame3d-corotational + cable 混合装配，线性单元不参与', { skip: SKIP }, async () => {
  const frameProps = {
    E,
    A: 0.01,
    Iv: 1e-4,
    Iw: 1e-4,
    J: 2e-4,
    nu: 0.3,
    density: 7850,
  }
  // SAP2000 截面朝向：柱（沿 Z）v=+X, w=+Y；梁（沿 X）v=+Z, w=-Y。
  const columnProps = { ...frameProps, bDir: [0, 1, 0], hDir: [1, 0, 0] }
  const beamProps = { ...frameProps, bDir: [0, -1, 0], hDir: [0, 0, 1] }
  const model: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [0, 0, 3] },
      { id: 3, coords: [6, 0, 3] },
      { id: 4, coords: [6, 0, 0] },
    ],
    elements: [
      { id: 1, type: 'frame3d-corotational', nodes: [1, 2], props: columnProps },
      { id: 2, type: 'frame3d-corotational', nodes: [2, 3], props: beamProps },
      { id: 3, type: 'frame3d-corotational', nodes: [3, 4], props: columnProps },
      // 斜拉索：左上角 → 右下角，预张 -0.1%（保证一开始就张紧）。
      {
        id: 4,
        type: 'cable',
        nodes: [2, 4],
        props: cableProps({ prestrain: -0.001 }),
      },
    ],
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 4, fixed: 0b111111 },
    ],
    cases: [
      cableCase('侧向', {
        forces: [
          { node: 2, dof: 0, value: 10_000 },
          { node: 3, dof: 2, value: -5_000 },
        ],
      }),
    ],
  }
  const result = await solver().solve(model)
  const caseResult = nonlinearCaseResult(result, '侧向')
  assert.ok(caseResult.globalEndForces !== undefined, '非线性结果必须导出端力')
  const types = caseResult.globalEndForces!.types
  assert.deepEqual([...types].sort(), [
    'cable',
    'frame3d-corotational',
    'frame3d-corotational',
    'frame3d-corotational',
  ])
  const report = cableAxialForceReport(caseResult)
  assert.equal(report.forces.length, 1)
  assert.ok(report.forces[0]!.force > 0, '预张索在侧向荷载下应保持张紧')
  // 索不产生弯矩 / 剪力：报告只给一个标量轴力（没有 12 元组可读）。
  assert.equal(report.forces[0]!.state, 'taut')
})
