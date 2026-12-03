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

import { hashAnalysisModel, modalOf, staticResultOf } from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisCase,
  AnalysisElement,
  AnalysisModel,
  AnalysisNode,
  ElementLoad,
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

const PLATE_PROPS: Readonly<Record<string, unknown>> = {
  E: 200e9,
  nu: 0.3,
  thickness: 0.2,
  density: 7850,
}

/** n×n 纯板网格（L×L，XY 平面）；返回模型与结点 id 函数。 */
/** 面局部基（行 = e1/e2/e3，在全局中的方向；右手正交）。 */
interface SurfaceFrame {
  readonly e1: readonly [number, number, number]
  readonly e2: readonly [number, number, number]
  readonly e3: readonly [number, number, number]
}

/**
 * 法向 `(1,1,1)/√3` 的倾斜面局部基（P4.2 基准 1/3 的朝向）。
 *
 * 构造方式与内核测试一致：先取 `e3`，再用与全局 Z 的叉积得到 `e1`，最后
 * `e2 = e3 × e1`。这样 `(x, y, 0)` 映射到倾斜平面，且该点坐标的 `e3` 分量恒为 0。
 */
const TILTED_FRAME: SurfaceFrame = (() => {
  const e3: [number, number, number] = [
    1 / Math.sqrt(3),
    1 / Math.sqrt(3),
    1 / Math.sqrt(3),
  ]
  const cross = (
    a: readonly [number, number, number],
    b: readonly [number, number, number],
  ): [number, number, number] => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
  const normalize = (v: readonly [number, number, number]): [number, number, number] => {
    const length = Math.hypot(v[0], v[1], v[2])
    return [v[0] / length, v[1] / length, v[2] / length]
  }
  const e1 = normalize(cross(e3, [0, 0, 1]))
  const e2 = normalize(cross(e3, e1))
  return { e1, e2, e3 }
})()

function plateSquareModel(
  n: number,
  options: {
    readonly cases: AnalysisModel['cases']
    readonly pressure?: number
    /** 倾斜面局部基；缺省 = 水平面（旧轴对齐模型）。 */
    readonly frame?: SurfaceFrame
  },
): { readonly model: AnalysisModel; readonly id: (i: number, j: number) => number } {
  const length = 10
  const nodes: AnalysisNode[] = []
  const id = (i: number, j: number): number => j * (n + 1) + i + 1
  const frame = options.frame
  for (let j = 0; j <= n; j += 1) {
    for (let i = 0; i <= n; i += 1) {
      const x = (i * length) / n
      const y = (j * length) / n
      nodes.push({
        id: id(i, j),
        coords:
          frame === undefined
            ? [x, y, 0]
            : [0, 1, 2].map(
                (k) => x * frame.e1[k]! + y * frame.e2[k]!,
              ) as [number, number, number],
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

test('真机：倾斜（1,1,1）/√3 纯板线性挠度 = 水平参照（相对 < 1e-6），autoLocalAxes 透出', { skip: SKIP }, async () => {
  const n = 4
  const flat = plateSquareModel(n, { cases: linearCase(), pressure: -1000 })
  const tilted = plateSquareModel(n, {
    cases: linearCase(),
    pressure: -1000,
    frame: TILTED_FRAME,
  })
  assert.notEqual(
    hashAnalysisModel(flat.model),
    hashAnalysisModel(tilted.model),
    '倾斜面与水平面必须是不同 IR（坐标参与哈希）',
  )

  const flatResult = staticResultOf((await solver().solve(flat.model)).cases['恒载'])
  const tiltedResult = staticResultOf((await solver().solve(tilted.model)).cases['恒载'])
  assert.ok(flatResult?.displacements && tiltedResult?.displacements)
  const center = flat.id(n / 2, n / 2) - 1
  const wFlat = flatResult.displacements[center * 6 + 2]!
  // 倾斜面的局部法向挠度 = 全局位移 · e3。
  let wTilted = 0
  for (let k = 0; k < 3; k += 1) {
    wTilted += tiltedResult.displacements[center * 6 + k]! * TILTED_FRAME.e3[k]!
  }
  const relative = Math.abs((wTilted - wFlat) / wFlat)
  assert.ok(wFlat < 0, '压力向下时中心挠度应为负')
  assert.ok(
    relative < 1e-6,
    `倾斜法向挠度 ${wTilted.toExponential(9)} m 与水平 ${wFlat.toExponential(9)} m 相差 ${relative.toExponential(3)}（容差 1e-6）`,
  )

  // 自动局部基：倾斜模型 25 个结点（5×5），轴对齐模型为空/缺省。
  const axes = tiltedResult.autoLocalAxes
  assert.ok(axes !== undefined, '倾斜纯板必须透出 autoLocalAxes')
  assert.equal(axes.length, (n + 1) ** 2, '倾斜纯板每个结点都有一条自动局部基')
  assert.equal(flatResult.autoLocalAxes, undefined, '轴对齐纯板不得出现 autoLocalAxes')
  for (const entry of axes) {
    assert.equal(entry.axes.length, 9, `结点 ${entry.node} 的局部基必须是 9 个数`)
    // 行主序 e1/e2/e3：每行单位、两两正交、右手（e1×e2=e3）。
    const rows = [0, 1, 2].map((row) => entry.axes.slice(row * 3, row * 3 + 3))
    for (const row of rows) {
      assert.ok(
        Math.abs(Math.hypot(row[0]!, row[1]!, row[2]!) - 1) < 1e-12,
        '局部基每行必须是单位向量',
      )
    }
    const dot = (a: readonly number[], b: readonly number[]): number =>
      a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!
    assert.ok(Math.abs(dot(rows[0]!, rows[1]!)) < 1e-12, 'e1 ⊥ e2')
    assert.ok(Math.abs(dot(rows[0]!, rows[2]!)) < 1e-12, 'e1 ⊥ e3')
    // e3 必须等于倾斜面法向（同一列结点共享同一朝向）。
    for (let k = 0; k < 3; k += 1) {
      assert.ok(
        Math.abs(rows[2]![k]! - TILTED_FRAME.e3[k]!) < 1e-12,
        `结点 ${entry.node} 的 e3 必须等于面法向 (1,1,1)/√3`,
      )
    }
  }
})

test('真机：倾斜（1,1,1）/√3 纯板模态频率 = 水平参照（相对 < 1e-6）', { skip: SKIP }, async () => {
  const flat = plateSquareModel(4, { cases: modalCase() })
  const tilted = plateSquareModel(4, { cases: modalCase(), frame: TILTED_FRAME })
  const flatModal = modalOf(await solver().solve(flat.model), '模态')
  const tiltedModal = modalOf(await solver().solve(tilted.model), '模态')
  assert.ok(flatModal?.frequencies[0] !== undefined, '水平参照必须给出一阶频率')
  assert.ok(tiltedModal?.frequencies[0] !== undefined, '倾斜模型必须给出一阶频率')
  for (let mode = 0; mode < flatModal.frequencies.length; mode += 1) {
    const flatFrequency = flatModal.frequencies[mode]!
    const tiltedFrequency = tiltedModal.frequencies[mode]!
    const relative = Math.abs((tiltedFrequency - flatFrequency) / flatFrequency)
    assert.ok(
      relative < 1e-6,
      `第 ${mode + 1} 阶频率 倾斜 ${tiltedFrequency} vs 水平 ${flatFrequency}，相对 ${relative.toExponential(3)}（容差 1e-6）`,
    )
  }
  assert.equal(
    tiltedModal.autoLocalAxes?.length,
    25,
    '倾斜纯板模态结果也要透出 25 个结点自动局部基（振型已旋回全局）',
  )
  assert.equal(flatModal.autoLocalAxes, undefined, '轴对齐模态不得出现 autoLocalAxes')
})

/** 悬臂板条（与 femrs `tests/plate_membrane_corotational.rs` 同一几何 / 荷载）。 */
function cantileverStripModel(nx: number): AnalysisModel {
  const l = 10
  const b = 1
  const nodes: AnalysisNode[] = []
  const id = (i: number, j: number): number => j * (nx + 1) + i + 1
  for (let j = 0; j <= 1; j += 1) {
    for (let i = 0; i <= nx; i += 1) {
      nodes.push({ id: id(i, j), coords: [(i * l) / nx, j * b, 0] })
    }
  }
  const elements: AnalysisElement[] = []
  const elementLoads: ElementLoad[] = []
  for (let i = 0; i < nx; i += 1) {
    elements.push({
      id: i + 1,
      type: 'plate4-corotational',
      nodes: [id(i, 0), id(i + 1, 0), id(i + 1, 1), id(i, 1)],
      props: { E: 200e9, nu: 0.3, thickness: 0.2, density: 7850 },
    })
    elementLoads.push({ element: i + 1, components: [0, 0, -2.0e5] })
  }
  return {
    dofs: 6,
    nodes,
    elements,
    restraints: [
      { node: id(0, 0), fixed: 0b111111 },
      { node: id(0, 1), fixed: 0b111111 },
    ],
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
        },
        elementLoads,
      },
    ],
  }
}

test('真机：共旋悬臂板大挠度 = 内核基准（8 段 −1.965699 m，相对 < 2e-3）', { skip: SKIP }, async () => {
  const nx = 8
  const model = cantileverStripModel(nx)
  const result = await solver().solve(model)
  const caseResult = staticResultOf(result.cases['非线性'])
  assert.ok(caseResult?.displacements)
  const tip = nx + 1 + nx + 1 // j=1, i=nx
  const w = caseResult.displacements[(tip - 1) * 6 + 2]!
  const expected = -1.965699
  const relative = Math.abs((w - expected) / expected)
  assert.ok(
    relative < 2e-3,
    `共旋悬臂板 tip 挠度 ${w.toExponential(9)} m 与内核基准 ${expected} m 相差 ${relative.toExponential(3)}（容差 2e-3）`,
  )
  // 网格收敛：16 段应比 8 段再刚一点（内核基准 −1.9769286）。
  const fine = staticResultOf(
    (await solver().solve(cantileverStripModel(16))).cases['非线性'],
  )
  assert.ok(fine?.displacements !== undefined, '16 段模型必须给出位移')
  const wFine = fine.displacements[((16 + 1 + 16 + 1 - 1) * 6) + 2] ?? Number.NaN
  assert.ok(
    Math.abs((wFine + 1.9769286) / 1.9769286) < 2e-3,
    `16 段 tip 挠度 ${wFine} 与内核基准 −1.9769286 不符`,
  )
  assert.ok(wFine < w, '网格加密应更刚（挠度绝对值更小）')
})

test('真机：纯膜均匀升温全约束应力 = −EαΔt/(1−ν)（相对 < 1e-9）', { skip: SKIP }, async () => {
  const n = 2
  const l = 2
  const t = 0.1
  const e = 200e9
  const nu = 0.3
  const alpha = 1.2e-5
  const dt = 30
  const id = (i: number, j: number): number => j * (n + 1) + i + 1
  const nodes: AnalysisNode[] = []
  for (let j = 0; j <= n; j += 1) {
    for (let i = 0; i <= n; i += 1) {
      nodes.push({ id: id(i, j), coords: [(i * l) / n, (j * l) / n, 0] })
    }
  }
  const elements: AnalysisElement[] = []
  for (let j = 0; j < n; j += 1) {
    for (let i = 0; i < n; i += 1) {
      elements.push({
        id: j * n + i + 1,
        type: 'membrane4',
        nodes: [id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1)],
        props: { E: e, nu, thickness: t, density: 7850 },
      })
    }
  }
  const model: AnalysisModel = {
    dofs: 6,
    nodes,
    elements,
    restraints: nodes.map((node) => ({ node: node.id, fixed: 0b111111 })),
    cases: [
      {
        name: '温度',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        temperatureLoads: elements.map((element) => ({
          element: element.id,
          dtUniform: dt,
          alpha,
        })),
      },
    ],
  }
  const caseResult = staticResultOf((await solver().solve(model)).cases['温度'])
  assert.ok(caseResult?.reactions)
  let fx = 0
  for (let j = 0; j <= n; j += 1) fx += caseResult.reactions[(id(n, j) - 1) * 6]!
  const sigma = fx / (t * l)
  const expected = (-e * alpha * dt) / (1 - nu)
  const relative = Math.abs((sigma - expected) / expected)
  assert.ok(
    relative < 1e-9,
    `纯膜均匀升温全约束应力 ${sigma} Pa 与解析 ${expected} Pa 相差 ${relative.toExponential(3)}（容差 1e-9）`,
  )
})

test('真机：轴对齐纯板旧结果逐位不变（autoLocalAxes 缺省 + 位移探针 + inputHash 冻结）', { skip: SKIP }, async () => {
  const { model } = plateSquareModel(4, { cases: linearCase(), pressure: -1000 })
  // 冻结的 IR 哈希：P4.2 不得改变轴对齐纯板的 IR（坐标 / 单元 / 荷载都未变）。
  assert.equal(hashAnalysisModel(model), 'a2f1dc31', '轴对齐纯板 IR 哈希必须不变')
  const caseResult = staticResultOf((await solver().solve(model)).cases['恒载'])
  assert.ok(caseResult?.displacements)
  assert.equal(
    Object.hasOwn(caseResult, 'autoLocalAxes'),
    false,
    '轴对齐纯板结果不得新增 autoLocalAxes 键（旧结果逐位不变）',
  )
  // 位移探针：冻结中心 / 边中 / 角点的 Z 位移（与 P4.1 逐位一致）。
  const probes: readonly (readonly [number, number])[] = [
    [13, -0.000271915880315396], // 中心结点（i=j=2）
    [7, -0.00013775963723416173], // 左边界中点
    [8, -0.00019338679505128412], // 内部结点
  ]
  for (const [nodeId, expected] of probes) {
    assert.equal(
      caseResult.displacements[(nodeId - 1) * 6 + 2],
      expected,
      `结点 ${nodeId} 的 Z 位移必须与 P4.1 逐位一致`,
    )
  }
})

/* ─────────────── 面内初始应变：setElementInitialStrain2D（真机） ─────────────── */

/**
 * n×n 纯膜网格（L×L，XY 平面），可挂面内初始应变 / 均匀升温。
 *
 * 全部结点固接 → 约束应变：σ = −D·ε0（平面应力）；只约束刚体模态 →
 * 自由变形：u = ε0·x（应力为零）。两种工况用同一个网格，便于对拍。
 */
function membraneGridModel(options: {
  readonly initialStrain2D?: readonly [number, number, number]
  readonly dtUniform?: number
  readonly fixAll: boolean
}): {
  readonly model: AnalysisModel
  readonly id: (i: number, j: number) => number
  readonly n: number
  readonly length: number
  readonly thickness: number
} {
  const n = 2
  const length = 2
  const thickness = 0.1
  const e = 200e9
  const nu = 0.3
  const alpha = 1.2e-5
  const id = (i: number, j: number): number => j * (n + 1) + i + 1
  const nodes: AnalysisNode[] = []
  for (let j = 0; j <= n; j += 1) {
    for (let i = 0; i <= n; i += 1) {
      nodes.push({ id: id(i, j), coords: [(i * length) / n, (j * length) / n, 0] })
    }
  }
  const elements: AnalysisElement[] = []
  for (let j = 0; j < n; j += 1) {
    for (let i = 0; i < n; i += 1) {
      elements.push({
        id: j * n + i + 1,
        type: 'membrane4',
        nodes: [id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1)],
        props: { E: e, nu, thickness, density: 7850 },
      })
    }
  }
  // fixAll：四个边界结点全固定（面内约束应变）；否则只约束刚体模态
  // （u(0,0)=v(0,0)=0、v(l,0)=0），剩余自由度由内核零刚度自动约束。
  const restraints: Restraint[] = options.fixAll
    ? nodes.map((node) => ({ node: node.id, fixed: 0b111111 }))
    : [
        { node: id(0, 0), fixed: 0b11 },
        { node: id(n, 0), fixed: 0b10 },
      ]
  const model: AnalysisModel = {
    dofs: 6,
    nodes,
    elements,
    restraints,
    cases: [
      {
        name: '面应变',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        ...(options.initialStrain2D === undefined
          ? {}
          : {
              initialStrain2DLoads: elements.map((element) => ({
                element: element.id,
                ex: options.initialStrain2D![0],
                ey: options.initialStrain2D![1],
                gxy: options.initialStrain2D![2],
              })),
            }),
        ...(options.dtUniform === undefined
          ? {}
          : {
              temperatureLoads: elements.map((element) => ({
                element: element.id,
                dtUniform: options.dtUniform!,
                alpha,
              })),
            }),
      },
    ],
  }
  return { model, id, n, length, thickness }
}

test('真机：固定纯膜面内初始应变 → σ = −D·ε0（三面内分量，相对 < 1e-9）', { skip: SKIP }, async () => {
  const eps = [1e-3, -2e-4, 5e-5] as const
  const { model, id, n, length, thickness } = membraneGridModel({
    fixAll: true,
    initialStrain2D: eps,
  })
  const caseResult = staticResultOf((await solver().solve(model)).cases['面应变'])
  assert.ok(caseResult?.reactions)

  const e = 200e9
  const nu = 0.3
  const d11 = e / (1 - nu * nu)
  const d12 = (nu * e) / (1 - nu * nu)
  const d33 = e / (2 * (1 + nu))
  const expectedSigmaX = -(d11 * eps[0] + d12 * eps[1])
  const expectedSigmaY = -(d12 * eps[0] + d11 * eps[1])
  const expectedTau = -(d33 * eps[2])

  let fxRight = 0
  let fyTop = 0
  let fxTop = 0
  for (let k = 0; k <= n; k += 1) {
    fxRight += caseResult.reactions[(id(n, k) - 1) * 6] ?? 0
    fyTop += caseResult.reactions[(id(k, n) - 1) * 6 + 1] ?? 0
    fxTop += caseResult.reactions[(id(k, n) - 1) * 6] ?? 0
  }
  const area = thickness * length
  const sigmaX = fxRight / area
  const sigmaY = fyTop / area
  const tau = fxTop / area
  const relative = (actual: number, expected: number): number =>
    Math.abs((actual - expected) / expected)
  assert.ok(relative(sigmaX, expectedSigmaX) < 1e-9, `σx=${sigmaX} vs ${expectedSigmaX}`)
  assert.ok(relative(sigmaY, expectedSigmaY) < 1e-9, `σy=${sigmaY} vs ${expectedSigmaY}`)
  assert.ok(relative(tau, expectedTau) < 1e-9, `τxy=${tau} vs ${expectedTau}`)
})

test('真机：自由纯膜面内初始应变 → u = ε0·x、v = ε0·y、应力为零', { skip: SKIP }, async () => {
  const eps = [1e-3, -2e-4, 0] as const
  const { model, id, n, length } = membraneGridModel({
    fixAll: false,
    initialStrain2D: eps,
  })
  const caseResult = staticResultOf((await solver().solve(model)).cases['面应变'])
  assert.ok(caseResult?.displacements && caseResult.reactions)

  for (let j = 0; j <= n; j += 1) {
    for (let i = 0; i <= n; i += 1) {
      const x = (i * length) / n
      const y = (j * length) / n
      const at = (id(i, j) - 1) * 6
      assert.ok(
        Math.abs(caseResult.displacements[at]! - eps[0] * x) < 1e-15,
        `结点 (${i},${j}) 的 u 应等于 ${eps[0] * x}`,
      )
      assert.ok(
        Math.abs(caseResult.displacements[at + 1]! - eps[1] * y) < 1e-15,
        `结点 (${i},${j}) 的 v 应等于 ${eps[1] * y}`,
      )
    }
  }
  // 自由变形不产生内力：反力应全部为 0（只保留约束反力的数值噪声容差）。
  for (let index = 0; index < caseResult.reactions.length; index += 1) {
    assert.ok(
      Math.abs(caseResult.reactions[index]!) < 1e-6,
      `自由膜的反力第 ${index} 个分量不是 0：${caseResult.reactions[index]}`,
    )
  }
})

test('真机：同一膜单元温度 + 面内初始应变线性叠加（u = (αΔt + ε0)·x）', { skip: SKIP }, async () => {
  const eps = [1e-3, -2e-4, 0] as const
  const dt = 25
  const alpha = 1.2e-5
  const thermal = membraneGridModel({ fixAll: false, dtUniform: dt })
  const strain = membraneGridModel({ fixAll: false, initialStrain2D: eps })
  const combined = membraneGridModel({ fixAll: false, dtUniform: dt, initialStrain2D: eps })

  const thermalResult = staticResultOf((await solver().solve(thermal.model)).cases['面应变'])
  const strainResult = staticResultOf((await solver().solve(strain.model)).cases['面应变'])
  const combinedResult = staticResultOf((await solver().solve(combined.model)).cases['面应变'])
  assert.ok(
    thermalResult?.displacements && strainResult?.displacements && combinedResult?.displacements,
  )
  // 线性叠加：combined = thermal + strain（逐自由度）。
  for (let index = 0; index < combinedResult.displacements.length; index += 1) {
    const expected = thermalResult.displacements[index]! + strainResult.displacements[index]!
    const actual = combinedResult.displacements[index]!
    assert.ok(
      Math.abs(actual - expected) < 1e-15,
      `自由度 ${index} 的组合位移 ${actual} 应等于 ${expected}`,
    )
  }
  // 与解析场一致：u = (αΔt + ε0x)·x。
  const { id, n, length } = combined
  const totalX = alpha * dt + eps[0]
  for (let j = 0; j <= n; j += 1) {
    for (let i = 0; i <= n; i += 1) {
      const x = (i * length) / n
      const at = (id(i, j) - 1) * 6
      assert.ok(
        Math.abs(combinedResult.displacements[at]! - totalX * x) < 1e-15,
        `组合工况 uv 场与 (αΔt + ε0)·x 不一致（结点 ${id(i, j)}）`,
      )
    }
  }
})
