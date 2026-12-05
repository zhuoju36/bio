/**
 * P5.1 实体单元（hex8 / tet4）：**真实 femrs 内核**的适配层 / 派生端到端验收
 * （ADR-0030 §D5–D7）。
 *
 * 与 `solver.test.ts`（替身模块）分工不同：这里验证"IR → 内核 → 结果"的数值，
 * 替身只能证明调用参数对。基准：
 *  - 单轴拉伸 patch：hex8 / tet4 的 σxx 与解析值相对误差 < 1e-9，横向应力 ≈ 0；
 *  - 悬臂：与 Timoshenko 梁理论对拍（细长比 4，16×4×4 网格，容差 6%）；
 *  - 模态：一阶弯曲频率与 Euler–Bernoulli 对拍（容差 3%）；
 *  - 混合模型：实体-框架共结点 = 铰接（框架提供转动刚度 ⇒ 该结点转动分量
 *    不出现在 `autoConstrained`）；
 *  - 自底向上：`deriveAnalysisModel` 派生 → 真机求解 → 自重反力对拍。
 *
 * 没有 femrs 产物时**跳过**（与既有集成测试同一约定）；设了 `FEMRS_MODULE`
 * 却找不到时直接失败。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  modalOf,
  staticResultOf,
  validateAnalysisModel,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisCase,
  AnalysisElement,
  AnalysisModel,
  AnalysisNode,
  Restraint,
} from '@building-in-one/bio-struct-analysis'
import { deriveAnalysisModel } from '@building-in-one/bio-struct-model'
import type { StructModel } from '@building-in-one/bio-struct-model'

import { createNodeLoader } from './node-loader.ts'
import { FemrsSolver } from './solver.ts'
import { materialOf, rectFrameSection, solidSection } from './test-support.ts'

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
const RHO = 7850

/** 标准单位立方体（结点顺序 = 内核 HEX_SIGNS，体积 +1）。 */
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

function linearCase(name = '恒载', patch: Partial<AnalysisCase> = {}): AnalysisCase {
  return {
    name,
    type: 'linear-static',
    spec: { type: 'linear-static' },
    ...patch,
  } as AnalysisCase
}

/** 立方体的对称面约束：x=0 → ux、y=0 → uy、z=0 → uz（不约束横向收缩）。 */
function symmetryRestraints(): Restraint[] {
  const restraints: Restraint[] = []
  for (let index = 0; index < CUBE.length; index += 1) {
    const point = CUBE[index]!
    let fixed = 0
    if (point[0] === 0) fixed |= 0b001
    if (point[1] === 0) fixed |= 0b010
    if (point[2] === 0) fixed |= 0b100
    if (fixed !== 0) restraints.push({ node: index + 1, fixed })
  }
  return restraints
}

/**
 * hex8 单轴拉伸 patch：对称面法向约束 + x=1 面 4 个结点各施加 t·A/4 的轴向力。
 *
 * 用**结点力**而不是指定位移：BiO 层对实体结点的强制位移是 fail-closed
 * （ADR-0030 D6），而真机数值验收要求走同一条 BiO 入口。均布拉力在单位面积上
 * 就是 σxx = t；hex8 对均匀应力场是精确的（patch test）。
 */
function hex8UniaxialModel(): { readonly model: AnalysisModel; readonly traction: number } {
  const traction = 1000 // N/m²（A = 1 m² ⇒ 总轴力 1000 N）
  const model: AnalysisModel = {
    dofs: 6,
    nodes: CUBE.map((point, index) => ({
      id: index + 1,
      coords: [...point] as [number, number, number],
    })),
    elements: [
      {
        id: 1,
        type: 'hex8',
        nodes: [1, 2, 3, 4, 5, 6, 7, 8],
        props: { E, nu: NU },
      },
    ],
    restraints: symmetryRestraints(),
    cases: [
      linearCase('拉伸', {
        forces: [2, 3, 6, 7].map((node) => ({ node, dof: 0, value: traction / 4 })),
      }),
    ],
  }
  return { model, traction }
}

/** 6 个四面体拼成的单位立方体（沿对角线 1–7 剖分，覆盖整个体积）。 */
const CUBE_TETS: readonly (readonly [number, number, number, number])[] = [
  [1, 2, 3, 7],
  [1, 3, 4, 7],
  [1, 4, 8, 7],
  [1, 8, 5, 7],
  [1, 5, 6, 7],
  [1, 6, 2, 7],
]

test('真机：hex8 单轴拉伸 patch——σxx 相对误差 < 1e-9、横向应力 ≈ 0', { skip: SKIP }, async () => {
  const { model, traction } = hex8UniaxialModel()
  const result = await solver().solve(model)
  const cases = staticResultOf(result.cases['拉伸'])
  assert.ok(cases?.solidStresses !== undefined, '实体模型必须给出应力结果')
  const stress = cases.solidStresses[0]!
  assert.equal(stress.element, 1)
  assert.equal(stress.kind, 'hex8')
  assert.equal(stress.points.length, 8, 'hex8 是 2×2×2 Gauss：8 个积分点')

  const expected = traction
  const expectSigma = (actual: number, what: string): void => {
    const relative = Math.abs(actual - expected) / expected
    assert.ok(
      relative < 1e-9,
      `${what} = ${actual.toExponential(9)} Pa 与解析 ${expected.toExponential(9)} Pa 相差 ${relative.toExponential(1)}（容差 1e-9）`,
    )
  }
  expectSigma(stress.centroid.sigma[0], '重心 σxx')
  for (const [index, point] of stress.points.entries()) {
    expectSigma(point.sigma[0], `Gauss 点 ${index} σxx`)
    for (const [component, name] of [
      [1, 'σyy'],
      [2, 'σzz'],
      [3, 'τxy'],
      [4, 'τyz'],
      [5, 'τzx'],
    ] as const) {
      assert.ok(
        Math.abs(point.sigma[component]!) < 1e-6,
        `Gauss 点 ${index} ${name} = ${point.sigma[component]} Pa 应 ≈ 0`,
      )
    }
  }
  // 纯实体 6 DOF 模型：每个结点的 3 个转动分量都自动约束（8 × 3 = 24）。
  const expectedAuto = CUBE.flatMap((_, index) => [0, 1, 2].map((comp) => index * 6 + 3 + comp))
  assert.deepEqual([...(cases.autoConstrained ?? [])], expectedAuto)
})

test('真机：tet4 剪切畸变 patch（6 个非对角 Jacobian 的四面体）——σxx 精确、横向 ≈ 0', { skip: SKIP }, async () => {
  // 6 个四面体的 Jacobian 大多非对称（例如 (1,2,3,7)：J = [[1,1,1],[0,1,1],[0,0,1]]）。
  // 旧内核把 J 的转置关系用反时，这一组会立刻算错——这是本仓对内核修复的回归证据。
  const traction = 1000
  const model: AnalysisModel = {
    dofs: 6,
    nodes: CUBE.map((point, index) => ({
      id: index + 1,
      coords: [...point] as [number, number, number],
    })),
    elements: CUBE_TETS.map((nodes, index) => ({
      id: index + 1,
      type: 'tet4',
      nodes: [...nodes],
      props: { E, nu: NU },
    })),
    restraints: symmetryRestraints(),
    // x=1 面被对角线 2-7 分成两个三角形：一致结点力 = t·A_tri/3。
    // 节点 2、7 各属两个三角形（各 2×t/6 = t/3），节点 3、6 各属一个（t/6）。
    cases: [
      linearCase('拉伸', {
        forces: [
          { node: 2, dof: 0, value: traction / 3 },
          { node: 3, dof: 0, value: traction / 6 },
          { node: 6, dof: 0, value: traction / 6 },
          { node: 7, dof: 0, value: traction / 3 },
        ],
      }),
    ],
  }
  const result = await solver().solve(model)
  const cases = staticResultOf(result.cases['拉伸'])
  assert.ok(cases?.solidStresses !== undefined)
  assert.equal(cases.solidStresses.length, 6, '6 个四面体各一条应力结果')
  for (const stress of cases.solidStresses) {
    assert.equal(stress.kind, 'tet4')
    assert.equal(stress.points.length, 1, 'tet4 常应变：1 个积分点')
    const relative = Math.abs(stress.centroid.sigma[0] - traction) / traction
    assert.ok(
      relative < 1e-9,
      `单元 ${stress.element} σxx = ${stress.centroid.sigma[0]} Pa 与解析 ${traction} Pa 相差 ${relative.toExponential(1)}`,
    )
    for (const [component, name] of [
      [1, 'σyy'],
      [2, 'σzz'],
      [3, 'τxy'],
      [4, 'τyz'],
      [5, 'τzx'],
    ] as const) {
      assert.ok(
        Math.abs(stress.centroid.sigma[component]!) < 1e-6,
        `单元 ${stress.element} ${name} 应 ≈ 0`,
      )
    }
  }
  assert.equal(cases.autoConstrained?.length, 24)
})

/** 悬臂网格：x ∈ [0,4] 长、截面 1×1（16×4×4）。 */
function cantileverModel(
  options: { readonly modal?: boolean },
): { readonly model: AnalysisModel; readonly L: number } {
  const L = 4
  const nx = 16
  const ny = 4
  const nz = 4
  const id = (i: number, j: number, k: number): number =>
    k * (nx + 1) * (ny + 1) + j * (nx + 1) + i + 1
  const nodes: AnalysisNode[] = []
  for (let k = 0; k <= nz; k += 1) {
    for (let j = 0; j <= ny; j += 1) {
      for (let i = 0; i <= nx; i += 1) {
        nodes.push({ id: id(i, j, k), coords: [(i * L) / nx, j / ny, k / nz] })
      }
    }
  }
  const elements: AnalysisElement[] = []
  let elementId = 0
  for (let k = 0; k < nz; k += 1) {
    for (let j = 0; j < ny; j += 1) {
      for (let i = 0; i < nx; i += 1) {
        elementId += 1
        elements.push({
          id: elementId,
          type: 'hex8',
          nodes: [
            id(i, j, k),
            id(i + 1, j, k),
            id(i + 1, j + 1, k),
            id(i, j + 1, k),
            id(i, j, k + 1),
            id(i + 1, j, k + 1),
            id(i + 1, j + 1, k + 1),
            id(i, j + 1, k + 1),
          ],
          props: { E, nu: NU, density: RHO },
        })
      }
    }
  }
  const restraints: Restraint[] = []
  for (let k = 0; k <= nz; k += 1) {
    for (let j = 0; j <= ny; j += 1) {
      restraints.push({ node: id(0, j, k), fixed: 0b111 })
    }
  }
  const cases: AnalysisCase[] = options.modal
    ? [{ name: '模态', type: 'modal', spec: { type: 'modal', numModes: 3, method: 'eigen' } }]
    : [
        linearCase('悬臂', {
          forces: Array.from({ length: (ny + 1) * (nz + 1) }, (_, index) => {
            const j = index % (ny + 1)
            const k = Math.floor(index / (ny + 1))
            return { node: id(nx, j, k), dof: 2, value: -1000 / ((ny + 1) * (nz + 1)) }
          }),
        }),
      ]
  return {
    model: { dofs: 6, nodes, elements, restraints, cases },
    L,
  }
}

test('真机：hex8 悬臂立方体顶点位移——与 Timoshenko 梁理论相差 < 6%', { skip: SKIP }, async () => {
  const { model, L } = cantileverModel({})
  const result = await solver().solve(model)
  const tip = staticResultOf(result.cases['悬臂'])
  assert.ok(tip?.displacements)
  // 读出 x = L 面全部结点的 uz（总荷载 −1000 N 均分到 25 个结点）。
  const nx = 16
  const ny = 4
  const nz = 4
  let sum = 0
  let count = 0
  for (let k = 0; k <= nz; k += 1) {
    for (let j = 0; j <= ny; j += 1) {
      const nodeId = k * (nx + 1) * (ny + 1) + j * (nx + 1) + nx + 1
      sum += tip.displacements[(nodeId - 1) * 6 + 2]!
      count += 1
    }
  }
  const average = sum / count
  const I = 1 / 12 // 1×1 截面绕 y 的惯性矩（m⁴）
  const A = 1
  const G = E / (2 * (1 + NU))
  const shearFactor = 5 / 6
  const expect = -(1000 * L ** 3) / (3 * E * I) - (1000 * L) / (shearFactor * G * A)
  const relative = Math.abs((average - expect) / expect)
  assert.ok(average < 0, '向下荷载：顶点挠度应为负')
  assert.ok(
    relative <= 0.06,
    `顶点平均 uz = ${average.toExponential(6)} m，Timoshenko 解析 ${expect.toExponential(6)} m，相差 ${(relative * 100).toFixed(2)}%（容差 6%）`,
  )
})

test('真机：hex8 悬臂一阶模态频率——与 Euler–Bernoulli 相差 < 3%', { skip: SKIP }, async () => {
  const { model, L } = cantileverModel({ modal: true })
  const result = await solver().solve(model)
  const modal = modalOf(result, '模态')
  assert.ok(modal?.frequencies[0] !== undefined, '模态结果必须给出一阶频率')
  const I = 1 / 12
  const A = 1
  const f1 = ((1.8751 ** 2) / (2 * Math.PI * L ** 2)) * Math.sqrt((E * I) / (RHO * A))
  const relative = Math.abs((modal.frequencies[0]! - f1) / f1)
  assert.ok(
    relative <= 0.03,
    `一阶频率 ${modal.frequencies[0]!.toFixed(3)} Hz 与解析 ${f1.toFixed(3)} Hz 相差 ${(relative * 100).toFixed(2)}%（容差 3%）`,
  )
  assert.ok(modal.autoConstrained !== undefined, '模态结果同样要报告自动约束自由度')
})

test('真机：实体-框架共结点 = 铰接——框架结点转动不被自动约束', { skip: SKIP }, async () => {
  // 立方体 vertices[0] 上再接一根框架（另一个端点全固定）：框架提供转动刚度，
  // 该共结点的 rx/ry/rz 不应出现在 autoConstrained；其余 7 个实体结点仍然出现。
  const nodes: AnalysisNode[] = [
    ...CUBE.map((point, index) => ({
      id: index + 1,
      coords: [...point] as [number, number, number],
    })),
    { id: 9, coords: [-1, 0, 0] },
  ]
  const model: AnalysisModel = {
    dofs: 6,
    nodes,
    elements: [
      {
        id: 1,
        type: 'hex8',
        nodes: [1, 2, 3, 4, 5, 6, 7, 8],
        props: { E: 3e10, nu: 0.2, density: 2500 },
      },
      {
        id: 2,
        type: 'frame3d',
        nodes: [1, 9],
        props: {
          E: 3e10,
          b: 0.3,
          h: 0.3,
          bDir: [0, 1, 0],
          hDir: [0, 0, 1],
        },
      },
    ],
    restraints: [
      { node: 9, fixed: 0b111111 },
      { node: 7, fixed: 0b111 },
    ],
    cases: [linearCase('恒载', { forces: [{ node: 6, dof: 2, value: -1000 }] })],
  }
  const result = await solver().solve(model)
  const cases = staticResultOf(result.cases['恒载'])
  assert.ok(cases?.autoConstrained !== undefined)
  const auto = new Set(cases.autoConstrained)
  // 共结点 1（索引 0）：转动分量 3/4/5 由框架提供刚度 ⇒ 不自动约束。
  for (const dof of [3, 4, 5]) {
    assert.equal(auto.has(dof), false, `共结点 1 的转动分量 ${dof} 不应被自动约束（铰接）`)
  }
  // 其余实体结点（2..8，索引 1..7）的转动分量全部自动约束。
  const expected = [1, 2, 3, 4, 5, 6, 7].flatMap((index) => [3, 4, 5].map((comp) => index * 6 + comp))
  assert.deepEqual([...cases.autoConstrained].sort((a, b) => a - b), expected)
})

test('真机：失败路径消息——非线性 / 分布荷载 / 实体结点转动荷载 / 局部轴', { skip: SKIP }, async () => {
  const { model } = hex8UniaxialModel()

  // 1) 非线性工况：IR 校验在调用内核之前就拒绝。
  const nonlinear: AnalysisModel = {
    ...model,
    cases: [
      {
        name: '非线性',
        type: 'nonlinear-static',
        spec: { type: 'nonlinear-static', numSteps: 10, tolerance: 1e-6, maxIterations: 20, loadApplication: 'uniform' },
      } as unknown as AnalysisCase,
    ],
  }
  await assert.rejects(
    () => solver().solve(nonlinear),
    /solid-linear-element-in-nonlinear[\s\S]*hex8-tl/,
  )
  // 2) 分布荷载指向实体：没有入口，显式拒绝（不静默丢掉）。
  const elementLoad: AnalysisModel = {
    ...model,
    cases: [
      linearCase('恒载', {
        prescribedDisplacements: [],
        forces: [],
        elementLoads: [{ element: 1, components: [0, 0, -1000] }],
      }),
    ],
  }
  await assert.rejects(
    () => solver().solve(elementLoad),
    /solid-element-load-unsupported[\s\S]*结点力/,
  )

  // 3) 实体结点转动荷载：无传力路径。
  const rotational: AnalysisModel = {
    ...model,
    cases: [linearCase('恒载', { prescribedDisplacements: [], forces: [{ node: 7, dof: 4, value: 1000 }] })],
  }
  await assert.rejects(
    () => solver().solve(rotational),
    /solid-rotational-load-unsupported[\s\S]*平动/,
  )

  // 4) 实体 + 结点局部坐标系（nodeAxes）：自动约束按全局分量判定，互斥。
  const axes: AnalysisModel = {
    ...model,
    restraints: [{ node: 1, fixed: 0b111 }],
    nodeAxes: [
      {
        node: 1,
        axes: {
          x: [1, 0, 0],
          y: [0, 1, 0],
          z: [0, 0, 1],
        },
      },
    ],
  }
  const report = validateAnalysisModel(axes)
  assert.ok(
    report.issues.some((issue) => issue.code === 'solid-restraint-axes-unsupported'),
    'IR 校验必须报 solid-restraint-axes-unsupported（数据源改为 model.nodeAxes）',
  )
  await assert.rejects(
    () => solver().solve(axes),
    /solid-restraint-axes-unsupported|solid-node-axes-unsupported/,
  )
})

test('真机：派生 → 求解端到端——体块 + 3 根支撑框架，反力 = 外荷载、结果带应力', { skip: SKIP }, async () => {
  const material = materialOf({
    id: 'mat-1',
    name: 'C30',
    kind: 'concrete',
    E: 3e10,
    nu: 0.2,
    density: 2500,
  })
  const section = rectFrameSection('sec-1', '柱 300×300', 'mat-1', 0.3, 0.3)
  // 体块 + 3 根框架：框架从立方体的 2/3/4 号顶点伸出、远端全固定，给体块提供
  // 平动与转动约束（体块自身只有 i/j 两个锚点，两个点不足以消除绕两点连线的
  // 刚体转动——这是 P5.1 文档层锚点的边界，见交付文档）。
  const solid: StructModel = {
    name: '体块 + 支撑框架',
    members: [
      { id: 1, kind: 'solid', sectionId: 'sec-solid-1', vertices: CUBE },
      {
        id: 2,
        kind: 'frame',
        sectionId: 'sec-1',
        points: [
          [1, 0, 0],
          [2, 0, 0],
        ],
      },
      {
        id: 3,
        kind: 'frame',
        sectionId: 'sec-1',
        points: [
          [1, 1, 0],
          [2, 1, 0],
        ],
      },
      {
        id: 4,
        kind: 'frame',
        sectionId: 'sec-1',
        points: [
          [0, 1, 0],
          [0, 2, 0],
        ],
      },
    ],
    frameSections: [section],
    surfaceSections: [],
    solidSections: [solidSection('sec-solid-1', '体块 C30', 'mat-1')],
    materials: [material],
    supports: [
      { id: 1, target: { kind: 'member-end', member: 2, end: 'j' }, preset: 'fixed', fixed: 0b111111 },
      { id: 2, target: { kind: 'member-end', member: 3, end: 'j' }, preset: 'fixed', fixed: 0b111111 },
      { id: 3, target: { kind: 'member-end', member: 4, end: 'j' }, preset: 'fixed', fixed: 0b111111 },
    ],
    patterns: [
      {
        id: 1,
        name: '顶端力',
        kind: 'live',
        loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: -1000 } }],
      },
    ],
    loadCases: [
      {
        name: '恒载',
        type: 'linear-static',
        loads: [{ pattern: '顶端力', factor: 1 }],
        spec: { type: 'linear-static' },
      },
    ],
  } as unknown as StructModel

  const derived = deriveAnalysisModel(solid)
  assert.deepEqual(
    derived.model.elements.map((element) => element.type),
    ['hex8', 'frame3d', 'frame3d', 'frame3d'],
  )
  const hinged = derived.warnings.find((warning) => warning.code === 'solid-frame-connection-hinged')
  assert.ok(hinged, '实体与框架共结点必须提示按铰接连接')
  assert.match(hinged.message, /铰接/)

  const result = await solver().solve(derived.model)
  const cases = staticResultOf(result.cases['恒载'])
  assert.ok(cases?.displacements !== undefined)
  assert.ok(cases.solidStresses !== undefined && cases.solidStresses.length === 1)
  assert.equal(cases.solidStresses[0]!.element, 1)
  assert.ok(cases.solidStresses[0]!.maxVonMises > 0, '体块必须有非零应力')

  // 竖向反力之和 = 外荷载 1000 N（向上为正）。
  let reactionZ = 0
  for (let dof = 2; dof < cases.reactions!.length; dof += 6) reactionZ += cases.reactions![dof]!
  assert.ok(
    Math.abs(reactionZ - 1000) / 1000 < 1e-9,
    `竖向反力之和 ${reactionZ} N 应等于外荷载 1000 N`,
  )

  // 共结点 2/3/4 的转动由框架提供刚度 ⇒ 不自动约束；其余 5 个实体结点 × 3 = 15。
  const auto = new Set(cases.autoConstrained ?? [])
  for (const index of [1, 2, 3]) {
    for (const comp of [3, 4, 5]) {
      assert.equal(auto.has(index * 6 + comp), false, `共结点 ${index + 1} 的转动不应自动约束`)
    }
  }
  const expected = [0, 4, 5, 6, 7].flatMap((index) => [3, 4, 5].map((comp) => index * 6 + comp))
  assert.deepEqual([...auto].sort((a, b) => a - b), expected)
})
