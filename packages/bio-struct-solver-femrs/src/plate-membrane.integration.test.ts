/**
 * P4.1 纯板 / 纯膜：**真实 femrs 内核**的适配层验收（ADR-0029 §4）。
 *
 * 与 `solver.test.ts`（替身模块）分工不同：这里验证"IR → 内核 → 结果"的数值
 * 对拍，替身只能证明调用参数对。基准与 femrs 的 `tests/plate_membrane.rs`
 * 同一套（10×10 MITC4，简支方板），容差按 ADR §4。
 *
 * 没有 femrs 产物时**跳过**（与既有集成测试同一约定）；设了
 * `FEMRS_MODULE` 却找不到时直接失败。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { modalOf, staticResultOf } from '@zhuoju36/bio-struct-analysis'
import type {
  AnalysisCase,
  AnalysisElement,
  AnalysisModel,
  AnalysisNode,
  ElementLoad,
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
  resolve(HERE, '../../../../femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(HERE, '../../../../../femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), 'femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../femrs/crates/fem-wasm/pkg/femrs.js'),
]
const FEMRS_PATH = CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP =
  FEMRS_PATH === undefined
    ? '未找到 femrs 的 WASM 产物（先在其仓库执行 wasm-pack build --target nodejs，或设 FEMRS_MODULE）'
    : false

function solver(): FemrsSolver {
  return new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
}

const PLATE_PROPS: Readonly<Record<string, unknown>> = {
  E: 200e9,
  nu: 0.3,
  thickness: 0.2,
  density: 7850,
}

/** n×n 纯板网格（L×L，XY 平面）；返回模型与结点 id 函数。 */
function plateSquareModel(
  n: number,
  options: { readonly cases: AnalysisModel['cases']; readonly pressure?: number },
): { readonly model: AnalysisModel; readonly id: (i: number, j: number) => number } {
  const length = 10
  const nodes: AnalysisNode[] = []
  const id = (i: number, j: number): number => j * (n + 1) + i + 1
  for (let j = 0; j <= n; j += 1) {
    for (let i = 0; i <= n; i += 1) {
      nodes.push({
        id: id(i, j),
        coords: [(i * length) / n, (j * length) / n, 0],
      })
    }
  }
  const elements: AnalysisElement[] = []
  const elementLoads: ElementLoad[] = []
  let elementId = 0
  for (let j = 0; j < n; j += 1) {
    for (let i = 0; i < n; i += 1) {
      elementId += 1
      elements.push({
        id: elementId,
        type: 'plate4',
        nodes: [id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1)],
        props: PLATE_PROPS,
      })
      if (options.pressure !== undefined) {
        elementLoads.push({ element: elementId, components: [0, 0, options.pressure] })
      }
    }
  }
  // 四边简支：边结点 w = 0（自由转动）；u/v/θz 由内核自动约束。
  const restraints: Restraint[] = []
  for (let j = 0; j <= n; j += 1) {
    for (let i = 0; i <= n; i += 1) {
      if (i === 0 || j === 0 || i === n || j === n) restraints.push({ node: id(i, j), fixed: 0b100 })
    }
  }
  const cases = (options.cases ?? []).map((loadCase) =>
    elementLoads.length === 0 ? loadCase : { ...loadCase, elementLoads },
  )
  return { model: { dofs: 6, nodes, elements, restraints, cases }, id }
}

function linearCase(): readonly AnalysisCase[] {
  return [{ name: '恒载', type: 'linear-static', spec: { type: 'linear-static' } }]
}

function modalCase(): readonly AnalysisCase[] {
  return [{ name: '模态', type: 'modal', spec: { type: 'modal', numModes: 1, method: 'eigen' } }]
}

test('真机：简支纯板中心挠度 = 0.00406 qL⁴/D（10×10，6%）', { skip: SKIP }, async () => {
  const n = 10
  const { model, id } = plateSquareModel(n, { cases: linearCase(), pressure: -1000 })
  const result = await solver().solve(model)
  const center = staticResultOf(result.cases['恒载'])
  assert.ok(center?.displacements)
  const nodeIndex = id(n / 2, n / 2) - 1
  const w = center.displacements[nodeIndex * 6 + 2]!
  const d = (200e9 * 0.2 ** 3) / (12 * (1 - 0.3 ** 2))
  const expect = (-0.00406 * 1000 * 10 ** 4) / d
  const relative = Math.abs((w - expect) / expect)
  assert.ok(w < 0, '压力向下时中心挠度应为负')
  assert.ok(
    relative <= 0.06,
    `中心挠度 ${w.toExponential(6)} m 与解析 ${expect.toExponential(6)} m 相差 ${(relative * 100).toFixed(2)}%（容差 6%）`,
  )
})

test('真机：简支纯板一阶频率 = （π²(1/a²+1/b²)√(D/ρt)）/2π（10×10，3%）', { skip: SKIP }, async () => {
  const { model } = plateSquareModel(10, { cases: modalCase() })
  const result = await solver().solve(model)
  const modal = modalOf(result, '模态')
  assert.ok(modal?.frequencies[0] !== undefined, '模态结果必须给出一阶频率')
  const d = (200e9 * 0.2 ** 3) / (12 * (1 - 0.3 ** 2))
  const omega = Math.PI ** 2 * (2 / 100) * Math.sqrt(d / (7850 * 0.2))
  const expect = omega / (2 * Math.PI)
  const relative = Math.abs((modal.frequencies[0]! - expect) / expect)
  assert.ok(
    relative <= 0.03,
    `一阶频率 ${modal.frequencies[0]!.toFixed(3)} Hz 与解析 ${expect.toFixed(3)} Hz 相差 ${(relative * 100).toFixed(2)}%（容差 3%）`,
  )
})

test('真机：纯板自动约束有诊断（u/v/θz 被隐式固定，数量 = 3×(n+1)²）', { skip: SKIP }, async () => {
  const n = 10
  const { model } = plateSquareModel(n, { cases: linearCase(), pressure: -1000 })
  const result = await solver().solve(model)
  const center = staticResultOf(result.cases['恒载'])
  assert.ok(center?.autoConstrained !== undefined, '纯板必须报告自动约束自由度')
  assert.equal(
    center.autoConstrained.length,
    3 * (n + 1) ** 2,
    '简支纯板的自动约束数应为 3×(n+1)²（每结点 u/v/θz）',
  )
  assert.ok(
    center.autoConstrained.every((dof) => Number.isInteger(dof) && dof >= 0),
    '自动约束必须是合法的全局自由度编号',
  )

  const modalResult = await solver().solve({ ...model, cases: modalCase() })
  const modal = modalOf(modalResult, '模态')
  assert.ok(
    modal?.autoConstrained !== undefined,
    '模态结果也要给出自动约束诊断（零刚度自由度上的质量被消去）',
  )
})

test('真机：纯膜面内 patch（均匀应变场）——位移 / 反力与解析一致', { skip: SKIP }, async () => {
  // 把正方形平移到 [1,2]²：均匀应变场的四个结点位移都非零，避开
  // `prescribedDisplacements` 对"全零指定位移"的显式拒绝。
  const coords: readonly [number, number][] = [
    [1, 1],
    [2, 1],
    [2, 2],
    [1, 2],
  ]
  const sigma = 1e6
  const e = 2e11
  const nu = 0.3
  const thickness = 0.1
  const strainX = sigma / e
  const values = (x: number, y: number): readonly number[] => [
    strainX * x,
    -nu * strainX * y,
    0,
    0,
    0,
    0,
  ]
  const model: AnalysisModel = {
    dofs: 6,
    nodes: coords.map(([x, y], index) => ({ id: index + 1, coords: [x, y, 0] })),
    elements: [
      {
        id: 1,
        type: 'membrane4',
        nodes: [1, 2, 3, 4],
        props: { E: e, nu, thickness, density: 7850 },
      },
    ],
    // 纯膜的 w/θ 由内核自动约束；u/v 全部由指定位移给出（均匀应变场）。
    cases: [
      {
        name: '面内 patch',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        prescribedDisplacements: coords.map(([x, y], index) => ({
          node: index + 1,
          values: values(x, y),
        })),
      },
    ],
  }
  const result = await solver().solve(model)
  const caseResult = staticResultOf(result.cases['面内 patch'])
  assert.ok(caseResult?.displacements && caseResult.reactions)
  // 位移与指定场逐位一致（线性静力 + 全部自由度被指定）。
  for (let index = 0; index < coords.length; index += 1) {
    const [x, y] = coords[index]!
    assert.ok(
      Math.abs(caseResult.displacements[index * 6]! - strainX * x) < 1e-15,
      `结点 ${index + 1} 的 u 应等于 ${strainX * x}`,
    )
    assert.ok(
      Math.abs(caseResult.displacements[index * 6 + 1]! - -nu * strainX * y) < 1e-15,
      `结点 ${index + 1} 的 v 应等于 ${-nu * strainX * y}`,
    )
  }
  // 反力 = 均匀应力在边界上的合力：x=2 侧 +σ·t·b/2，x=1 侧 −σ·t·b/2。
  const edgeForce = (sigma * thickness * 1) / 2
  for (const index of [1, 2]) {
    assert.ok(
      Math.abs(caseResult.reactions[index * 6]! - edgeForce) / edgeForce < 1e-10,
      `结点 ${index + 1} 的 x 反力应为 ${edgeForce}，实际 ${caseResult.reactions[index * 6]}`,
    )
  }
  for (const index of [0, 3]) {
    assert.ok(
      Math.abs(caseResult.reactions[index * 6]! - -edgeForce) / edgeForce < 1e-10,
      `结点 ${index + 1} 的 x 反力应为 ${-edgeForce}，实际 ${caseResult.reactions[index * 6]}`,
    )
  }
})

test('真机：混合板 + 框架共享结点不被过度约束（共享结点的 u/v/θz 不自动固定）', { skip: SKIP }, async () => {
  const model: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
      { id: 3, coords: [1, 1, 0] },
      { id: 4, coords: [0, 1, 0] },
      { id: 5, coords: [0, 0, 1] },
    ],
    elements: [
      {
        id: 1,
        type: 'plate4',
        nodes: [1, 2, 3, 4],
        props: { E: 200e9, nu: 0.3, thickness: 0.2, density: 7850 },
      },
      {
        id: 2,
        type: 'frame3d',
        nodes: [1, 5],
        props: {
          E: 3.0e10,
          A: 0.09,
          Iu: 6.75e-4,
          Iv: 6.75e-4,
          J: 1.14e-3,
          bDir: [1, 0, 0],
          hDir: [0, 1, 0],
          nu: 0.3,
        },
      },
    ],
    // 柱顶固定；板另外三个角点只约束 w（简支），共享结点由柱提供刚度。
    restraints: [
      { node: 5, fixed: 0b111111 },
      { node: 2, fixed: 0b100 },
      { node: 3, fixed: 0b100 },
      { node: 4, fixed: 0b100 },
    ],
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads: [{ element: 1, components: [0, 0, -1000] }],
      },
    ],
  }
  const result = await solver().solve(model)
  const caseResult = staticResultOf(result.cases['恒载'])
  assert.ok(caseResult?.autoConstrained !== undefined, '仍是纯板模型，必须有自动约束诊断')
  // 共享结点 1 的 u/v/θz（dof 0/1/5）由框架提供刚度，不能被内核隐式固定。
  for (const dof of [0, 1, 5]) {
    assert.ok(
      !caseResult.autoConstrained.includes(dof),
      `共享结点的 dof ${dof} 被过度约束了（框架已提供刚度）`,
    )
  }
})

test('真机：倾斜纯板 fail-closed（IR 层显式拒绝，不静默求解）', { skip: SKIP }, async () => {
  const model: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
      { id: 3, coords: [1, Math.SQRT1_2, Math.SQRT1_2] },
      { id: 4, coords: [0, Math.SQRT1_2, Math.SQRT1_2] },
    ],
    elements: [
      {
        id: 1,
        type: 'plate4',
        nodes: [1, 2, 3, 4],
        props: PLATE_PROPS,
      },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: linearCase(),
  }
  await assert.rejects(
    () => solver().solve(model),
    /inclined-surface-requires-p4-2|INCLINED_SURFACE_NOT_SUPPORTED/,
  )
})

test('真机：纯板面内牵引 / 均匀升温、纯膜法向压力 / 梯度都被显式拒绝', { skip: SKIP }, async () => {
  const plate: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
      { id: 3, coords: [1, 1, 0] },
      { id: 4, coords: [0, 1, 0] },
    ],
    elements: [
      { id: 1, type: 'plate4', nodes: [1, 2, 3, 4], props: PLATE_PROPS },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [
      {
        name: '面内',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads: [{ element: 1, components: [800, 0, 0] }],
      },
    ],
  }
  await assert.rejects(
    () => solver().solve(plate),
    /element-load-component-unsupported|纯板/,
  )

  const plateTemperature: AnalysisModel = {
    ...plate,
    cases: [
      {
        name: '均匀升温',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        temperatureLoads: [{ element: 1, dtUniform: 10, alpha: 1.2e-5 }],
      },
    ],
  }
  await assert.rejects(
    () => solver().solve(plateTemperature),
    /temperature-plate-uniform-unsupported|纯板/,
  )

  const membrane: AnalysisModel = {
    ...plate,
    elements: [{ id: 1, type: 'membrane4', nodes: [1, 2, 3, 4], props: PLATE_PROPS }],
    cases: [
      {
        name: '法向',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads: [{ element: 1, components: [0, 0, -5000] }],
      },
    ],
  }
  await assert.rejects(
    () => solver().solve(membrane),
    /element-load-component-unsupported|纯膜/,
  )

  const membraneTemperature: AnalysisModel = {
    ...membrane,
    cases: [
      {
        name: '梯度',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        temperatureLoads: [{ element: 1, dtUniform: 0, dtGradient: 20, alpha: 1.2e-5 }],
      },
    ],
  }
  await assert.rejects(
    () => solver().solve(membraneTemperature),
    /temperature-membrane-gradient-unsupported|纯膜/,
  )
})
