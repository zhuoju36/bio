/**
 * P4.2b 三角纯板 / 三角膜（`plate3` / `membrane3` 与共旋版）：**真实 femrs 内核**的
 * 适配层验收（ADR-0046）。
 *
 * 与 `solver.test.ts`（替身模块）分工不同：这里验证"IR → 内核 → 结果"的数值对拍。
 * 基准与 femrs 的 `tests/plate_membrane_tri.rs` / `plate_membrane_tri_corotational.rs`
 * 同一套几何与容差：
 *
 *  - 倾斜 `(1,1,1)/√3` 三角板线性挠度 = 水平参照（相对 < 1e-6）；
 *  - 倾斜三角板模态频率 = 水平参照（相对 < 1e-6），且 `autoLocalAxes` 透出；
 *  - 轴对齐三角板结果不出现 `autoLocalAxes`（旧结果逐位不变）；
 *  - 三角膜单轴拉伸 `σ = E·ε`；均匀升温全约束 `σ = −EαΔt/(1−ν)`（CST 解析力对拍）；
 *  - 共旋三角板悬臂大挠度 = 内核基准（8 段 `−1.942997 m`，相对 < 2e-3）；
 *  - 四边面 / 三角壳旧路径不受影响（回归探针）。
 *
 * 没有 femrs 产物时**跳过**（与其它集成测试同一约定）；设了 `FEMRS_MODULE`
 * 却找不到时直接失败。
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

const E = 200e9
const NU = 0.3
const THICKNESS = 0.2
const DENSITY = 7850
const PROPS: Readonly<Record<string, unknown>> = {
  E,
  nu: NU,
  thickness: THICKNESS,
  density: DENSITY,
}

/** 面局部基（行 = e1/e2/e3 在全局中的方向；右手正交）。 */
interface SurfaceFrame {
  readonly e1: readonly [number, number, number]
  readonly e2: readonly [number, number, number]
  readonly e3: readonly [number, number, number]
}

/** 法向 `(1,1,1)/√3` 的倾斜面局部基（与 P4.2 / P4.2b 内核基准同一朝向）。 */
const TILTED_FRAME: SurfaceFrame = (() => {
  const e3: [number, number, number] = [1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3)]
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

/**
 * n×n 三角网格方板（每格 2 个三角形，法向 +Z 或倾斜面）。
 *
 * 结点 / 单元顺序与 femrs `tests/plate_membrane_tri.rs` 的 `tri_square` 逐位一致：
 * 结点 `j*(n+1)+i+1`；每格三角形 `[n1,n2,n3]`、`[n1,n3,n4]`。
 */
function triangleSquareModel(
  n: number,
  options: {
    readonly cases: AnalysisModel['cases']
    readonly pressure?: number
    readonly frame?: SurfaceFrame
    readonly elementType?: 'plate3' | 'membrane3'
    readonly membraneInPlane?: number
  },
): { readonly model: AnalysisModel; readonly id: (i: number, j: number) => number } {
  const length = 10
  const nodes: AnalysisNode[] = []
  const id = (i: number, j: number): number => j * (n + 1) + i + 1
  for (let j = 0; j <= n; j += 1) {
    for (let i = 0; i <= n; i += 1) {
      const x = (i * length) / n
      const y = (j * length) / n
      nodes.push({
        id: id(i, j),
        coords:
          options.frame === undefined
            ? [x, y, 0]
            : ([0, 1, 2].map(
                (k) => x * options.frame!.e1[k]! + y * options.frame!.e2[k]!,
              ) as [number, number, number]),
      })
    }
  }
  const elementType = options.elementType ?? 'plate3'
  const elements: AnalysisElement[] = []
  const elementLoads: ElementLoad[] = []
  let elementId = 0
  for (let j = 0; j < n; j += 1) {
    for (let i = 0; i < n; i += 1) {
      const n1 = id(i, j)
      const n2 = id(i + 1, j)
      const n3 = id(i + 1, j + 1)
      const n4 = id(i, j + 1)
      for (const triangle of [
        [n1, n2, n3],
        [n1, n3, n4],
      ]) {
        elementId += 1
        elements.push({ id: elementId, type: elementType, nodes: triangle, props: PROPS })
        if (options.pressure !== undefined) {
          elementLoads.push({ element: elementId, components: [0, 0, options.pressure] })
        }
        if (options.membraneInPlane !== undefined) {
          elementLoads.push({ element: elementId, components: [options.membraneInPlane, 0, 0] })
        }
      }
    }
  }
  // 四边简支：边结点 w = 0（自由转动）；板 / 膜的 u/v/θz 由内核自动约束。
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

function linearCase(): AnalysisCase[] {
  return [{ name: '恒载', type: 'linear-static', spec: { type: 'linear-static' } }]
}

function modalCase(numModes = 6): AnalysisCase[] {
  return [
    { name: '模态', type: 'modal', spec: { type: 'modal', numModes, method: 'eigen' } },
  ]
}

/* ───────────── 1. 倾斜三角板：挠度 / 模态 / autoLocalAxes ───────────── */

test('真机：倾斜 (1,1,1)/√3 三角板线性挠度 = 水平参照（相对 < 1e-6）', { skip: SKIP }, async () => {
  const n = 4
  const flat = triangleSquareModel(n, { cases: linearCase(), pressure: -1000 })
  const tilted = triangleSquareModel(n, {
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
  const flatDisplacements = flatResult?.displacements
  const tiltedDisplacements = tiltedResult?.displacements
  assert.ok(flatDisplacements !== undefined && tiltedDisplacements !== undefined)
  const center = flat.id(n / 2, n / 2) - 1
  const wFlat = flatDisplacements[center * 6 + 2]!
  let wTilted = 0
  for (let k = 0; k < 3; k += 1) {
    wTilted += tiltedDisplacements[center * 6 + k]! * TILTED_FRAME.e3[k]!
  }
  assert.ok(wFlat < 0, '压力向下时中心挠度应为负')
  const relative = Math.abs((wTilted - wFlat) / wFlat)
  assert.ok(
    relative < 1e-6,
    `倾斜三角板法向挠度 ${wTilted.toExponential(9)} m 与水平 ${wFlat.toExponential(9)} m ` +
      `相差 ${relative.toExponential(3)}（容差 1e-6）`,
  )

  // 面内位移应约为 0（自动局部基把被抑制方向固定住）。
  const centerDisplacement = [0, 1, 2].map(
    (k) => tiltedDisplacements[center * 6 + k]!,
  )
  const dot = (a: readonly number[], b: readonly number[]): number =>
    a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!
  const inPlane = Math.hypot(
    dot(centerDisplacement, TILTED_FRAME.e1),
    dot(centerDisplacement, TILTED_FRAME.e2),
  )
  assert.ok(
    inPlane <= 1e-6 * Math.abs(wTilted),
    `倾斜三角板中心面内位移应约为 0，实际 ${inPlane.toExponential(3)}`,
  )

  // 自动局部基：倾斜 5×5 = 25 个结点；轴对齐模型不得出现该键。
  assert.equal(tiltedResult?.autoLocalAxes?.length, (n + 1) ** 2, '每个结点一条自动局部基')
  assert.equal(flatResult?.autoLocalAxes, undefined, '轴对齐三角板不得出现 autoLocalAxes')
  for (const entry of tiltedResult?.autoLocalAxes ?? []) {
    assert.equal(entry.axes.length, 9)
    for (let k = 0; k < 3; k += 1) {
      assert.ok(
        Math.abs(entry.axes[6 + k]! - TILTED_FRAME.e3[k]!) < 1e-12,
        `结点 ${entry.node} 的 e3 必须等于面法向 (1,1,1)/√3`,
      )
    }
  }
})

test('真机：倾斜三角板模态频率 = 水平参照（相对 < 1e-6）+ autoLocalAxes 透出', { skip: SKIP }, async () => {
  const flat = triangleSquareModel(4, { cases: modalCase() })
  const tilted = triangleSquareModel(4, { cases: modalCase(), frame: TILTED_FRAME })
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
      `第 ${mode + 1} 阶频率 倾斜 ${tiltedFrequency} vs 水平 ${flatFrequency}，` +
        `相对 ${relative.toExponential(3)}（容差 1e-6）`,
    )
  }
  assert.equal(tiltedModal.autoLocalAxes?.length, 25, '倾斜三角板模态结果也要透出自动局部基')
  assert.equal(flatModal.autoLocalAxes, undefined, '轴对齐三角板模态不得出现 autoLocalAxes')
})

/* ───────────── 2. 三角膜：单轴 σ=Eε / 均匀升温 −EαΔt/(1−ν) ───────────── */

/**
 * 单三角膜（局部系 = 全局系）上 CST 的节点内力 `f_i = (tA/3)·Bᵀσ`。
 *
 * 这是常应变三角形的闭式：`B` 是常数、`∫N_i dA = A/3`。用来把"内核算出来的
 * 反力"翻译成"隐含的应力"，从而直接验证 `σ = E·ε` / `σ = −EαΔt/(1−ν)`。
 */
function cstNodalForces(
  coords: readonly (readonly [number, number])[],
  thickness: number,
  sigmaX: number,
  sigmaY: number,
): { readonly fx: number; readonly fy: number }[] {
  const [p1, p2, p3] = coords as readonly [
    readonly [number, number],
    readonly [number, number],
    readonly [number, number],
  ]
  const b = [p2[1] - p3[1], p3[1] - p1[1], p1[1] - p2[1]]
  const c = [p3[0] - p2[0], p1[0] - p3[0], p2[0] - p1[0]]
  // 常应变三角形：`f_i = ∫B_iᵀσ dA = A·B_iᵀσ = (t/2)·(b_i·σx, c_i·σy)`
  // （B_i = [b_i,0; 0,c_i; c_i,b_i]/(2A)，乘 A 后 2A 约掉）。
  return [0, 1, 2].map((index) => ({
    fx: (thickness / 2) * b[index]! * sigmaX,
    fy: (thickness / 2) * c[index]! * sigmaY,
  }))
}

/**
 * 单三角形膜 + 全自由度指定位移（避开自动约束与刚体模态）。
 *
 * 顶点平移到 `[1,2]²`：均匀应变场的三个结点位移都非零，避开
 * `prescribed-displacement-empty`（"全零指定位移"是显式拒绝的）。
 */
function triangleMembranePatch(valuesAt: (
  point: readonly [number, number],
) => readonly number[]): AnalysisModel {
  const coords: readonly [number, number][] = [
    [1, 1],
    [3, 1],
    [1, 2],
  ]
  return {
    dofs: 6,
    nodes: coords.map(([x, y], index) => ({ id: index + 1, coords: [x, y, 0] })),
    elements: [
      { id: 1, type: 'membrane3', nodes: [1, 2, 3], props: PROPS },
    ],
    cases: [
      {
        name: '膜',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        prescribedDisplacements: coords.map((point, index) => ({
          node: index + 1,
          values: valuesAt(point),
        })),
      },
    ],
  }
}

test('真机：三角膜单轴拉伸 σ = E·ε（反力与 CST 解析节点力相对 < 1e-9）', { skip: SKIP }, async () => {
  const sigma = 1e6
  const strainX = sigma / E
  const coords: readonly [number, number][] = [
    [1, 1],
    [3, 1],
    [1, 2],
  ]
  const model = triangleMembranePatch(([x, y]) => [
    strainX * x,
    -NU * strainX * y,
    0,
    0,
    0,
    0,
  ])
  const caseResult = staticResultOf((await solver().solve(model)).cases['膜'])
  assert.ok(caseResult?.displacements && caseResult.reactions)
  // 位移与指定场逐位一致（全部自由度被指定）。
  for (const [index, [x, y]] of coords.entries()) {
    assert.ok(Math.abs(caseResult.displacements[index * 6]! - strainX * x) < 1e-15)
    assert.ok(Math.abs(caseResult.displacements[index * 6 + 1]! - -NU * strainX * y) < 1e-15)
  }
  // 反力 = CST 在 σ = (Eε, 0) 下的解析节点内力，反证 σ = E·ε。
  const expected = cstNodalForces(coords, THICKNESS, sigma, 0)
  for (const [index, force] of expected.entries()) {
    const fx = caseResult.reactions[index * 6]!
    const fy = caseResult.reactions[index * 6 + 1]!
    const scale = Math.max(Math.abs(force.fx), Math.abs(force.fy), 1e-3)
    assert.ok(
      Math.abs(fx - force.fx) / scale < 1e-9,
      `结点 ${index + 1} 的 x 反力 ${fx} 与解析 ${force.fx} 不符（σ ≠ E·ε）`,
    )
    assert.ok(
      Math.abs(fy - force.fy) / scale < 1e-9,
      `结点 ${index + 1} 的 y 反力 ${fy} 与解析 ${force.fy} 不符（σ ≠ E·ε）`,
    )
  }
})

test('真机：三角膜均匀升温全约束 σ = −EαΔt/(1−ν)（反力与 CST 解析节点力相对 < 1e-9）', { skip: SKIP }, async () => {
  const alpha = 1.2e-5
  const deltaT = 30
  const coords: readonly [number, number][] = [
    [1, 1],
    [3, 1],
    [1, 2],
  ]
  const base = triangleMembranePatch(() => [0, 0, 0, 0, 0, 0])
  // 全约束（不是"指定位移 0"——全零 prescribedDisplacement 是显式拒绝的）。
  const model: AnalysisModel = {
    ...base,
    restraints: coords.map((_point, index) => ({ node: index + 1, fixed: 0b111111 })),
    cases: [
      {
        name: '温度',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        temperatureLoads: [{ element: 1, dtUniform: deltaT, alpha }],
      },
    ],
  }
  const caseResult = staticResultOf((await solver().solve(model)).cases['温度'])
  assert.ok(caseResult?.reactions)
  const expectedSigma = (-E * alpha * deltaT) / (1 - NU)
  const expected = cstNodalForces(coords, THICKNESS, expectedSigma, expectedSigma)
  for (const [index, force] of expected.entries()) {
    const fx = caseResult.reactions[index * 6]!
    const fy = caseResult.reactions[index * 6 + 1]!
    const scale = Math.max(Math.abs(force.fx), Math.abs(force.fy), 1e-3)
    assert.ok(
      Math.abs(fx - force.fx) / scale < 1e-9,
      `结点 ${index + 1} 的 x 反力 ${fx} 与解析 ${force.fx} 不符（σ ≠ −EαΔt/(1−ν)）`,
    )
    assert.ok(
      Math.abs(fy - force.fy) / scale < 1e-9,
      `结点 ${index + 1} 的 y 反力 ${fy} 与解析 ${force.fy} 不符（σ ≠ −EαΔt/(1−ν)）`,
    )
  }
})

/* ───────────── 3. 共旋三角板悬臂大挠度 ───────────── */

/**
 * 共旋三角板条（与 femrs `tests/plate_membrane_tri_corotational.rs` 同一几何 / 荷载）。
 *
 * `nx` 段 × 1 个单元宽，每段 2 个三角形，结点 `j*(nx+1)+i+1`、三角形
 * `[n1,n2,n3]` / `[n1,n3,n4]`；根（x=0 两结点）全固定，均布压力 `−2e5`。
 */
function triangleCantileverModel(nx: number): AnalysisModel {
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
  let elementId = 0
  for (let i = 0; i < nx; i += 1) {
    const n1 = id(i, 0)
    const n2 = id(i + 1, 0)
    const n3 = id(i + 1, 1)
    const n4 = id(i, 1)
    for (const triangle of [
      [n1, n2, n3],
      [n1, n3, n4],
    ]) {
      elementId += 1
      elements.push({
        id: elementId,
        type: 'plate3-corotational',
        nodes: triangle,
        props: PROPS,
      })
      elementLoads.push({ element: elementId, components: [0, 0, -2.0e5] })
    }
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

test('真机：共旋三角板悬臂大挠度 = 内核基准（8 段 −1.942997 m，相对 < 2e-3）', { skip: SKIP }, async () => {
  const nx = 8
  const model = triangleCantileverModel(nx)
  const caseResult = staticResultOf((await solver().solve(model)).cases['非线性'])
  assert.ok(caseResult?.displacements)
  const tip = 2 * (nx + 1)
  const w = caseResult.displacements[(tip - 1) * 6 + 2]!
  const expected = -1.942997
  const relative = Math.abs((w - expected) / expected)
  assert.ok(
    relative < 2e-3,
    `共旋三角板 tip 挠度 ${w.toExponential(9)} m 与内核基准 ${expected} m 相差 ` +
      `${relative.toExponential(3)}（容差 2e-3）`,
  )
})

/** 同几何的**线性**三角板（用于确认大挠度解不是把线性解照抄一遍）。 */
function triangleCantileverLinearModel(nx: number): AnalysisModel {
  const model = triangleCantileverModel(nx)
  const nonlinearCase = model.cases?.[0]
  return {
    ...model,
    elements: model.elements.map((element) => ({ ...element, type: 'plate3' })),
    cases: [
      {
        name: '线性',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads: nonlinearCase?.elementLoads ?? [],
      },
    ],
  }
}

test('真机：共旋三角板大挠度与线性解显著不同（几何非线性确实生效）', { skip: SKIP }, async () => {
  const nx = 8
  const linear = staticResultOf(
    (await solver().solve(triangleCantileverLinearModel(nx))).cases['线性'],
  )
  assert.ok(linear?.displacements)
  const tip = 2 * (nx + 1)
  const wLinear = linear.displacements[(tip - 1) * 6 + 2]!
  const nonlinear = staticResultOf(
    (await solver().solve(triangleCantileverModel(nx))).cases['非线性'],
  )
  assert.ok(nonlinear?.displacements)
  const wNonlinear = nonlinear.displacements[(tip - 1) * 6 + 2]!
  // 内核基准：linear −1.842962 / corotational −1.942997（比值约 1.054）。
  const ratio = wNonlinear / wLinear
  assert.ok(
    ratio > 1.02 && ratio < 1.10,
    `共旋 / 线性挠度比 ${ratio.toFixed(4)} 应在 1.02–1.10（内核基准 1.054）`,
  )
})

/* ───────────── 4. 旧路径回归探针 ───────────── */

