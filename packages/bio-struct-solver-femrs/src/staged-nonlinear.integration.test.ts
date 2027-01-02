import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  AnalysisElement,
  AnalysisModel,
  ElementLocalEndForces,
  LoadCase,
} from '@building-in-one/bio-struct-analysis'

import { createNodeLoader } from './node-loader.ts'
import { FemrsSolver } from './solver.ts'
import { toLegacyResult } from './test-support.ts'

/**
 * 真机验收：**施工阶段 + 几何非线性**（ADR-0022 §六 / §九 T3）。
 *
 * 覆盖任务书五组验收里能落到适配层的部分：
 *
 * 1. **单阶段 = 一次性**：同一模型，`solveStaged`（1 个阶段）与 `solve`
 *    （`nonlinear-static`）的位移 / 反力 `to_bits` 完全相同；
 * 2. **几何非线性 + 阶段**：两层柱（ADR §三 的模型，内核
 *    `tests/staged_nonlinear.rs` 的同几何）——下柱顶弯矩
 *    `线性 15000 < 逐阶段非线性 < 一次性非线性`，并证明"静定平衡式"这个
 *    代理值与一次性路径的内核端力一致；该多阶段序列含 u_act 单元，Bio 暂不
 *    映射阶段端力（安装初始转动下内核阶段端力有已知偏差），因此仍用代理值；
 * 3. **出生无应力**：并联两柱 `150 / 50`（支座反力），而不是 `100 / 100`；
 *    第 2 阶段只加柱不加载时位移逐位不变、Newton **0 次迭代**、新柱支座反力 = 0；
 * 4. **拒绝路径**：壳 / Link / 弹簧 / 沉降 / 线性 frame3d / 端部释放 / 温度 /
 *    "给已建单元后期加分布荷载"一律显式失败，文案可操作。
 *
 * ## 为什么下柱顶弯矩还要用"静定平衡式"对拍
 *
 * 内核 Rust 侧的阶段端力现在由 wasm 导出；Bio 对单阶段 / 全悬链线索映射，但对
 * 含 u_act 单元的多阶段序列暂不映射（安装初始转动下内核阶段端力与实际安装几何
 * 有已知偏差）。两层柱是**静定悬臂**，B 截面弯矩仍可由"B 以上部分的外力对 B
 * 取矩"独立写出：
 *
 * ```text
 *   M_B = H·(z_C − z_B) + |P|·(u_C − u_B)      （变形后构形；一阶刚体转动下）
 * ```
 *
 * 本文件用一次性路径先证明这个代理值与内核端力相差 < 1e-4，再用它给逐阶段
 * 结论；阶段端力的映射边界见 `FemrsSolver.solveStaged` 的 `canMapStagedEndForces`。
 *
 * ## 找不到 WASM 产物时跳过
 *
 * 与其它集成测试同一口径：产物不入库，显式给了 `FEMRS_MODULE` 却找不到时**失败**。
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

/* ─────────────────────────── 通用夹具 ─────────────────────────── */

const E = 200e9
/** 截面：A = 0.02 m²、Iy = Iz = 2e-4 m⁴、J = 1e-4 m⁴（与内核阶段测试同参数）。 */
const SECTION_PROPS = { A: 0.02, Iv: 2e-4, Iw: 2e-4, J: 1e-4 }
/**
 * 阶段 / 一次性共用的非线性参数。
 *
 * 这是**显式的 v4 工况 spec**（不再有 `analysisOptions`→spec 的适配层）：
 * 4 个增量步、60 次迭代上限、1e-10 容差。
 */
const NONLINEAR_SPEC = {
  type: 'nonlinear-static',
  numSteps: 4,
  tolerance: 1e-10,
  maxIterations: 60,
  loadApplication: 'full',
} as const

/** 竖向构件（局部 x 沿 +z）：bDir ⟂ 杆轴，hDir = e1 × bDir（派生的同一规则）。 */
const COLUMN_PROPS = {
  E,
  ...SECTION_PROPS,
  bDir: [0, 1, 0],
  hDir: [-1, 0, 0],
}
/** 水平构件（局部 x 沿 +x）：bDir = +y，hDir = +z。 */
const BEAM_PROPS = {
  E,
  ...SECTION_PROPS,
  bDir: [0, 1, 0],
  hDir: [0, 0, 1],
}

function corotational(
  id: number,
  nodes: readonly [number, number],
  props: Readonly<Record<string, unknown>> = COLUMN_PROPS,
): AnalysisElement {
  return { id, type: 'frame3d-corotational', nodes, props }
}

function solver(): FemrsSolver {
  if (FEMRS_PATH === undefined) throw new Error('未找到 femrs 产物')
  return new FemrsSolver({
    load: createNodeLoader({ modulePath: FEMRS_PATH }),
  })
}

/** 相对误差断言（ADr 的口径：解析对照按相对误差，绝对量级差很多）。 */
function close(actual: number, expected: number, what: string, relative = 1e-9): void {
  const allowed = relative * Math.max(1, Math.abs(expected))
  assert.ok(
    Math.abs(actual - expected) <= allowed,
    `${what}：实际 ${actual}，期望 ${expected}（相对误差 ${Math.abs(actual - expected) / Math.max(1, Math.abs(expected))}）`,
  )
}

/** 位移里某结点的某分量（完整模型布局）。 */
function nodeComponent(
  values: Float64Array,
  model: AnalysisModel,
  nodeId: number,
  component: number,
): number {
  const index = model.nodes.findIndex((node) => node.id === nodeId)
  if (index < 0) throw new Error(`模型里没有结点 ${nodeId}`)
  return values[index * model.dofs + component] ?? 0
}

/** 端力表里某单元的分量（越界时显式失败，不静默读 0）。 */
function endForceComponent(
  table: ElementLocalEndForces | undefined,
  elementId: number,
  component: number,
): number {
  if (table === undefined) throw new Error('结果没有端力表')
  const index = table.elementIds.indexOf(elementId)
  if (index < 0) throw new Error(`端力表里没有单元 ${elementId}`)
  const start = table.offsets[index]
  const end = table.offsets[index + 1]
  if (start === undefined || end === undefined || end - start <= component) {
    throw new Error(`单元 ${elementId} 的端力元组没有分量 ${component}`)
  }
  return table.values[start + component] ?? 0
}

/* ───────────────────── 验收 1：单阶段 = 一次性 ───────────────────── */

/** 两段悬臂：A(0,0,0) 固定 — B(2,0,0) — C(4,0,0)，跨中 / 端部横向荷载。 */
function cantilever(): AnalysisModel {
  const nodes = [
    { id: 1, coords: [0, 0, 0] as const },
    { id: 2, coords: [2, 0, 0] as const },
    { id: 3, coords: [4, 0, 0] as const },
  ]
  const elements = [
    corotational(1, [1, 2], BEAM_PROPS),
    corotational(2, [2, 3], BEAM_PROPS),
  ]
  const forces = [
    { node: 2, dof: 2, value: -1000 },
    { node: 3, dof: 2, value: -1000 },
    { node: 3, dof: 0, value: 500 },
  ]
  const restraints = [{ node: 1, fixed: 0b111111 }]
  return {
    dofs: 6,
    nodes,
    elements,
    restraints,
    cases: [{ name: '全套', type: 'nonlinear-static', spec: NONLINEAR_SPEC, forces }],
  }
}

test('阶段非线性 1：单阶段 = 一次性（位移 / 反力 to_bits 相同）', { skip: SKIP }, async () => {
  const full = cantilever()
  const stageModel: AnalysisModel = {
    ...full,
    cases: [
      {
        name: '阶段 1',
        type: 'nonlinear-static',
        spec: NONLINEAR_SPEC,
        forces: full.cases?.[0]?.forces ?? [],
      },
    ],
  }
  const femrs = solver()
  const staged = await femrs.solveStaged({
    model: full,
    stages: [{ name: '阶段 1', model: stageModel }],
  })
  const oneShot = toLegacyResult(await femrs.solve(full))
  const oneCase = oneShot.cases['全套']
  assert.ok(oneCase?.displacements !== undefined, '一次性非线性必须返回位移')
  assert.ok(oneCase.reactions !== undefined, '一次性非线性必须返回反力')

  const stage = staged.stages[0]
  assert.ok(stage !== undefined)
  // 逐位相同：与内核 `single_stage_matches_one_shot_bitwise` 同一判据。
  assert.equal(stage.displacements.length, oneCase.displacements.length)
  for (let index = 0; index < stage.displacements.length; index++) {
    assert.equal(
      stage.displacements[index]?.toPrecision(17),
      oneCase.displacements[index]?.toPrecision(17),
      `位移[${index}] 不是逐位一致：staged ${stage.displacements[index]} vs one-shot ${oneCase.displacements[index]}`,
    )
  }
  assert.ok(stage.reactions !== undefined)
  for (let index = 0; index < stage.reactions.length; index++) {
    assert.equal(
      stage.reactions[index]?.toPrecision(17),
      oneCase.reactions[index]?.toPrecision(17),
      `反力[${index}] 不是逐位一致`,
    )
  }
  // 单阶段端力 = 一次性：阶段端力从内核逐阶段 element_forces 映射而来。
  assert.ok(stage.endForces !== undefined, '单阶段必须导出端力')
  assert.ok(oneCase.globalEndForces !== undefined, '一次性非线性必须导出端力')
  assert.deepEqual(
    Array.from(stage.endForces.elementIds),
    Array.from(oneCase.globalEndForces.elementIds),
    '阶段端力与一次性端力的单元顺序一致',
  )
  assert.deepEqual(stage.endForces.bases, oneCase.globalEndForces.bases)
  assert.deepEqual(stage.endForces.types, oneCase.globalEndForces.types)
  assert.equal(stage.endForces.values.length, oneCase.globalEndForces.values.length)
  for (let index = 0; index < stage.endForces.values.length; index++) {
    assert.equal(
      stage.endForces.values[index]?.toPrecision(17),
      oneCase.globalEndForces.values[index]?.toPrecision(17),
      `端力[${index}] 不是逐位一致`,
    )
  }
  assert.equal(stage.activated.length, 2, '本阶段新激活单元 = 全部 2 个')
  assert.deepEqual([...stage.activated], [1, 2])
  assert.equal(staged.converged, true)
  // 溯源哈希绑定的是**有序阶段序列**（与一次性哈希不同槽）。
  assert.match(staged.provenance.inputHash, /^[0-9a-f]{8}$/)
})

/* ───────────────── 验收 2：几何非线性 + 阶段（两层柱） ───────────────── */

/**
 * 两层柱：A(0,0,0) 固定 — B(0,0,3) — C(0,0,6)。
 *
 * - 阶段 1：下柱 + B 处水平力 H；
 * - 阶段 2：上柱 + C 处水平力 H 与轴力 P（压力）。
 *
 * 一次性对照把三条荷载都加在完整模型上。这是 ADR-0022 §三 的"施工过程 vs
 * 一次性"模型在几何非线性下的版本。
 */
const H = 5000
const P = -200_000

function twoStoryStages(): { full: AnalysisModel; stages: AnalysisModel[] } {
  const nodes = [
    { id: 1, coords: [0, 0, 0] as const },
    { id: 2, coords: [0, 0, 3] as const },
    { id: 3, coords: [0, 0, 6] as const },
  ]
  const restraints = [{ node: 1, fixed: 0b111111 }]
  const fullLoads: LoadCase = {
    name: '全套',
    forces: [
      { node: 2, dof: 0, value: H },
      { node: 3, dof: 0, value: H },
      { node: 3, dof: 2, value: P },
    ],
  }
  const full: AnalysisModel = {
    dofs: 6,
    nodes,
    elements: [corotational(1, [1, 2]), corotational(2, [2, 3])],
    restraints,
    cases: [
      {
        name: fullLoads.name,
        type: 'nonlinear-static',
        spec: NONLINEAR_SPEC,
        forces: fullLoads.forces ?? [],
      },
    ],
  }
  const stageOne: AnalysisModel = {
    dofs: 6,
    nodes: nodes.slice(0, 2),
    elements: [corotational(1, [1, 2])],
    restraints,
    cases: [
      {
        name: '第 1 阶段',
        type: 'nonlinear-static',
        spec: NONLINEAR_SPEC,
        forces: [{ node: 2, dof: 0, value: H }],
      },
    ],
  }
  const stageTwo: AnalysisModel = {
    dofs: 6,
    nodes,
    elements: [corotational(1, [1, 2]), corotational(2, [2, 3])],
    restraints,
    cases: [
      {
        name: '第 2 阶段',
        type: 'nonlinear-static',
        spec: NONLINEAR_SPEC,
        forces: [
          { node: 3, dof: 0, value: H },
          { node: 3, dof: 2, value: P },
        ],
      },
    ],
  }
  return { full, stages: [stageOne, stageTwo] }
}

/**
 * 静定悬臂在 **B 截面处**的弯矩（变形后构形的一阶刚体转动近似）。
 *
 * 对 B 以上部分取矩：水平力 H 在 C 点，轴力 P 在 C 点。
 * `M_B = H·(z_C − z_B) + |P|·(u_C − u_B)`。
 */
function sectionMomentAtB(model: AnalysisModel, displacements: Float64Array): number {
  const zC = 6
  const zB = 3
  const uB = nodeComponent(displacements, model, 2, 0)
  const uC = nodeComponent(displacements, model, 3, 0)
  return H * (zC - zB) + Math.abs(P) * (uC - uB)
}

test('阶段非线性 2：几何非线性 + 阶段——下柱顶弯矩 线性 < 逐阶段 < 一次性', { skip: SKIP }, async (t) => {
  const { full, stages } = twoStoryStages()
  const femrs = solver()

  // ── 一次性**线性**基准：静定悬臂的 B 截面弯矩 = H·(z_C − z_B) = 15000（不随非线性变） ──
  const linearMoment = H * 3
  assert.equal(linearMoment, 15_000)

  // ── 逐阶段非线性 ────────────────────────────────────────────
  const staged = await femrs.solveStaged({
    model: full,
    stages: [
      { name: '第 1 阶段', model: stages[0]! },
      { name: '第 2 阶段', model: stages[1]! },
    ],
  })
  assert.equal(staged.converged, true)
  const last = staged.stages[1]
  assert.ok(last !== undefined)
  const stagedMoment = sectionMomentAtB(full, last.displacements)
  const stagedTip = nodeComponent(last.displacements, full, 3, 0)

  // ── 一次性非线性（内核导出端力，可作"静定平衡式"的校验基准） ──
  const oneShot = toLegacyResult(await femrs.solve(full))
  const oneCase = oneShot.cases['全套']
  assert.ok(oneCase?.displacements !== undefined)
  assert.ok(
    oneCase.globalEndForces !== undefined,
    '共旋单元的非线性端力应给出（变形后局部端力；表名仍是 globalEndForces）',
  )
  // 竖向柱的局部 x 沿 +Z、局部 v = 全局 X、局部 w = 全局 Y；水平力沿局部 v，
  // 弯矩在局部 rz（j 端 index 11）。index 10 是局部 ry（绕竖向轴），本工况为 0。
  const oneShotKernelMoment = Math.abs(
    endForceComponent(oneCase.globalEndForces, 1, 11),
  )
  const oneShotMoment = sectionMomentAtB(full, oneCase.displacements)
  const oneShotTip = nodeComponent(oneCase.displacements, full, 3, 0)

  // ① 代理值可信：与内核端力相差 < 1e-4（实测 ≈5e-5，来源于变形后力臂的高阶项）。
  const proxyError = Math.abs(oneShotMoment - oneShotKernelMoment) / oneShotKernelMoment
  assert.ok(
    proxyError < 1e-4,
    `静定平衡式与内核端力不一致：代理 ${oneShotMoment} vs 内核 ${oneShotKernelMoment}（相对 ${proxyError}）`,
  )
  // ② 几何非线性放大二阶效应：逐阶段非线性 > 线性。
  assert.ok(
    stagedMoment > linearMoment,
    `共旋应放大下柱顶弯矩：逐阶段 ${stagedMoment} 应 > 线性 ${linearMoment}`,
  )
  // ③ 路径相关：几何非线性下逐阶段 ≠ 一次性（ADR-0022 §三：叠加原理失效）。
  assert.ok(
    stagedMoment < oneShotMoment,
    `逐阶段弯矩应小于一次性（${stagedMoment} < ${oneShotMoment}）：` +
      '一次性把全部荷载按最终构形平衡，逐阶段沿路径累积',
  )
  const pathDifference = Math.abs(oneShotMoment - stagedMoment) / oneShotMoment
  assert.ok(
    pathDifference > 1e-4,
    `逐阶段与一次性应有可观测差异（实测相对差 ${pathDifference}），否则说明阶段没有被逐步推进`,
  )

  // ④ 柱顶侧移同向放大（内核导出的量，不依赖代理）：线性 < 逐阶段 < 一次性。
  assert.ok(
    stagedTip > 0 && oneShotTip > stagedTip,
    `柱顶侧移应逐阶段小于一次性：staged ${stagedTip} vs one-shot ${oneShotTip}`,
  )

  t.diagnostic(
    `下柱顶弯矩（B 截面）：线性 ${linearMoment.toFixed(6)} N·m；` +
      `逐阶段几何非线性 ${stagedMoment.toFixed(6)} N·m（代理值）；` +
      `一次性几何非线性 ${oneShotMoment.toFixed(6)} N·m（代理值）/ ` +
      `${oneShotKernelMoment.toFixed(6)} N·m（内核端力）；` +
      `代理误差 ${(proxyError * 100).toExponential(3)}%；` +
      `逐阶段 vs 一次性相对差 ${(pathDifference * 100).toFixed(4)}%`,
  )
  t.diagnostic(
    `柱顶侧移 u_C：逐阶段 ${stagedTip.toExponential(9)} m；一次性 ${oneShotTip.toExponential(9)} m`,
  )
})

/* ────────────────── 验收 4：出生无应力（并联两柱） ────────────────── */

/** 一维并联两柱：1 固定、2 自由、3 固定；单元 10 = (1,2)、11 = (2,3)。 */
function parallelColumns(): { e: number; a: number; length: number; model: AnalysisModel } {
  const e = 200e9
  const a = 0.01
  const length = 3
  const nodes = [
    { id: 1, coords: [0, 0, 0] as const },
    { id: 2, coords: [length, 0, 0] as const },
    { id: 3, coords: [0, 0, 0] as const },
  ]
  return {
    e,
    a,
    length,
    model: {
      dofs: 1,
      nodes,
      elements: [{ id: 10, type: 'truss-corotational', nodes: [1, 2], props: { E: e, A: a } }],
      restraints: [
        { node: 1, fixed: 0b1 },
        { node: 3, fixed: 0b1 },
      ],
      cases: [
        {
          name: '第 1 阶段',
          type: 'nonlinear-static',
          spec: {
            type: 'nonlinear-static',
            numSteps: 1,
            tolerance: 1e-10,
            maxIterations: 30,
            loadApplication: 'full',
          },
          forces: [{ node: 2, dof: 0, value: 100 }],
        },
      ],
    },
  }
}

test('阶段非线性 4：出生无应力——并联两柱 150 / 50（不是 100 / 100）', { skip: SKIP }, async () => {
  const { e, a, length, model } = parallelColumns()
  const k = (e * a) / length
  const stageOne = model
  const stageTwo: AnalysisModel = {
    ...model,
    elements: [
      ...model.elements,
      { id: 11, type: 'truss-corotational', nodes: [2, 3], props: { E: e, A: a } },
    ],
    cases: [
      {
        name: '第 2 阶段',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 1,
          tolerance: 1e-10,
          maxIterations: 30,
          loadApplication: 'full',
        },
        forces: [{ node: 2, dof: 0, value: 100 }],
      },
    ],
  }
  const femrs = solver()
  const staged = await femrs.solveStaged({
    model: stageTwo,
    stages: [
      { name: '第 1 阶段', model: stageOne },
      { name: '第 2 阶段', model: stageTwo },
    ],
  })
  const first = staged.stages[0]
  const second = staged.stages[1]
  assert.ok(first !== undefined && second !== undefined)

  // 阶段 1：柱顶位移 F/k，支座反力 −100（地面作用在结构上的力）。
  const u1 = nodeComponent(first.displacements, stageTwo, 2, 0)
  close(u1, 100 / k, '阶段 1 柱顶位移')
  const base1 = first.reactions?.[0] ?? 0
  close(base1, -100, '阶段 1 反力', 1e-8)

  // 阶段 2：新柱出生无应力 ⇒ 反力 150 / 50（不是 100 / 100）。
  const u2 = nodeComponent(second.displacements, stageTwo, 2, 0)
  close(u2, 150 / k, '阶段 2 柱顶位移')
  assert.ok(second.reactions !== undefined)
  const base2 = Math.abs(second.reactions[0] ?? 0)
  const base3 = Math.abs(second.reactions[2] ?? 0)
  close(base2, 150, '阶段 2 支座 1 反力', 1e-8)
  close(base3, 50, '阶段 2 支座 2 反力', 1e-8)
  // 反向对照：若新柱"出生即受力"（u_act = 0），反力会是 100/100。
  assert.ok(Math.abs(base2 - 100) > 1, '150/50 而不是 100/100')
  assert.ok(second.iterations !== undefined && second.iterations > 0)
})

test('阶段非线性 4b：只激活不加载——位移逐位不变、0 次迭代、新柱支座反力 0', { skip: SKIP }, async () => {
  const { e, a, model } = parallelColumns()
  const stageTwo: AnalysisModel = {
    ...model,
    elements: [
      ...model.elements,
      { id: 11, type: 'truss-corotational', nodes: [2, 3], props: { E: e, A: a } },
    ],
    // 第 2 阶段没有任何荷载：不是"施加了 0 荷载"，而是缺省。
    cases: [],
  }
  // 完整模型仍要显式声明"这次做什么分析"（solveStaged 用它判定入口类型），
  // 阶段子模型才是"只激活、不加载"的空工况。
  const full: AnalysisModel = {
    ...stageTwo,
    cases: [
      {
        name: '第 1 阶段',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 1,
          tolerance: 1e-10,
          maxIterations: 30,
          loadApplication: 'full',
        },
        forces: [{ node: 2, dof: 0, value: 100 }],
      },
    ],
  }
  const femrs = solver()
  const staged = await femrs.solveStaged({
    model: full,
    stages: [
      { name: '第 1 阶段', model },
      { name: '第 2 阶段', model: stageTwo },
    ],
  })
  const first = staged.stages[0]
  const second = staged.stages[1]
  assert.ok(first !== undefined && second !== undefined)
  for (let index = 0; index < first.displacements.length; index++) {
    assert.equal(
      first.displacements[index]?.toPrecision(17),
      second.displacements[index]?.toPrecision(17),
      `加柱不加载时位移必须逐位不变 [${index}]`,
    )
  }
  assert.equal(second.iterations, 0, '残差为零 ⇒ 不应有 Newton 迭代')
  assert.ok(second.reactions !== undefined)
  // 新柱的支座反力恰好 0：出生瞬间内力 = K·(u − u_act)，而 u == u_act。
  close(second.reactions[2] ?? Number.NaN, 0, '新柱出生瞬间支座反力', 1e-12)
  close(Math.abs(second.reactions[0] ?? 0), 100, '原有柱仍承担全部荷载', 1e-8)
})

/* ───────────────────── 验收 5：拒绝路径（显式） ───────────────────── */

/** 一个"合法"的单阶段非线性输入，测试按需覆盖其中一个字段。 */
function baseStagedInput(): {
  full: AnalysisModel
  stages: { name: string; model: AnalysisModel }[]
} {
  const full = cantilever()
  const stage: { name: string; model: AnalysisModel } = {
    name: '阶段 1',
    model: {
      ...full,
      cases: [
        {
          name: '阶段 1',
          type: 'nonlinear-static',
          spec: NONLINEAR_SPEC,
          forces: full.cases?.[0]?.forces ?? [],
        },
      ],
    },
  }
  return { full, stages: [stage] }
}

async function rejection(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof Error, '必须抛 Error')
    assert.match(error.message, pattern)
    return true
  })
}

test('阶段非线性：线性 shell3 出生阶段承载压力 / 膜荷载 / 自重', { skip: SKIP }, async () => {
  const q1 = 800
  const q3 = -5_000
  const thickness = 0.2
  const density = 7850
  const area = (4 * 3) / 2
  const full: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [4, 0, 0] },
      { id: 3, coords: [0, 3, 0] },
    ],
    elements: [
      {
        id: 1,
        type: 'shell3',
        nodes: [1, 2, 3],
        props: { E, nu: 0.3, thickness, density },
      },
    ],
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b111111 },
    ],
    cases: [{ name: '全套', type: 'nonlinear-static', spec: NONLINEAR_SPEC }],
  }
  const stageModel: AnalysisModel = {
    ...full,
    cases: [
      {
        name: '阶段 1',
        type: 'nonlinear-static',
        spec: NONLINEAR_SPEC,
        elementLoads: [{ element: 1, components: [q1, 0, q3] }],
        gravity: 1,
      },
    ],
  }
  const staged = await solver().solveStaged({
    model: full,
    stages: [{ name: '阶段 1', model: stageModel }],
  })
  assert.equal(staged.converged, true)
  const stage = staged.stages[0]
  assert.ok(stage?.reactions !== undefined)
  const sumReaction = (component: number): number => {
    let total = 0
    for (let index = component; index < stage.reactions!.length; index += 6) {
      total += stage.reactions![index] ?? 0
    }
    return total
  }
  const weight = density * thickness * area * 9.80665
  close(sumReaction(0), -q1 * area, '阶段 shell3 ΣRx')
  close(sumReaction(2), -(q3 * area - weight), '阶段 shell3 ΣRz（压力 + 自重）')
})

test('阶段非线性：线性 shell4 出生阶段承载压力 / 膜荷载', { skip: SKIP }, async () => {
  const q1 = 600
  const q2 = -200
  const q3 = -5_000
  const area = 4 * 3
  const full: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [4, 0, 0] },
      { id: 3, coords: [4, 3, 0] },
      { id: 4, coords: [0, 3, 0] },
    ],
    elements: [
      {
        id: 1,
        type: 'shell4',
        nodes: [1, 2, 3, 4],
        props: { E, nu: 0.3, thickness: 0.2, density: 0 },
      },
    ],
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b111111 },
    ],
    cases: [{ name: '全套', type: 'nonlinear-static', spec: NONLINEAR_SPEC }],
  }
  const stageModel: AnalysisModel = {
    ...full,
    cases: [
      {
        name: '阶段 1',
        type: 'nonlinear-static',
        spec: NONLINEAR_SPEC,
        elementLoads: [{ element: 1, components: [q1, q2, q3] }],
      },
    ],
  }
  const staged = await solver().solveStaged({
    model: full,
    stages: [{ name: '阶段 1', model: stageModel }],
  })
  assert.equal(staged.converged, true)
  const stage = staged.stages[0]
  assert.ok(stage?.reactions !== undefined)
  const sumReaction = (component: number): number => {
    let total = 0
    for (let index = component; index < stage.reactions!.length; index += 6) {
      total += stage.reactions![index] ?? 0
    }
    return total
  }
  close(sumReaction(0), -q1 * area, '阶段 shell4 ΣRx')
  close(sumReaction(1), -q2 * area, '阶段 shell4 ΣRy')
  close(sumReaction(2), -q3 * area, '阶段 shell4 ΣRz')
})

test('阶段非线性：后续阶段激活 shell3 按 u_act 出生无应力，膜荷载随阶段重放', { skip: SKIP }, async () => {
  const shellProps = { E, nu: 0.3, thickness: 0.2, density: 0 }
  const base: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [4, 0, 0] },
      { id: 3, coords: [0, 3, 0] },
      { id: 4, coords: [4, 3, 0] },
    ],
    elements: [
      { id: 1, type: 'shell3', nodes: [1, 2, 3], props: shellProps },
      { id: 2, type: 'shell3', nodes: [2, 4, 3], props: shellProps },
    ],
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b111111 },
    ],
    cases: [{ name: '全套', type: 'nonlinear-static', spec: NONLINEAR_SPEC }],
  }
  const stage1: AnalysisModel = {
    ...base,
    nodes: base.nodes.filter((node) => node.id <= 3),
    elements: base.elements.filter((element) => element.id === 1),
    cases: [
      {
        name: '阶段 1',
        type: 'nonlinear-static',
        spec: NONLINEAR_SPEC,
        elementLoads: [{ element: 1, components: [800, 0, -5_000] }],
      },
    ],
  }
  const stage2: AnalysisModel = {
    ...base,
    cases: [{ name: '阶段 2', type: 'nonlinear-static', spec: NONLINEAR_SPEC }],
  }
  const staged = await solver().solveStaged({
    model: base,
    stages: [
      { name: '阶段 1', model: stage1 },
      { name: '阶段 2', model: stage2 },
    ],
  })
  assert.equal(staged.converged, true)
  const first = staged.stages[0]
  const second = staged.stages[1]
  assert.ok(first?.displacements !== undefined && second?.displacements !== undefined)
  assert.deepEqual([...second.activated], [2])
  // 阶段 2 只新生壳单元（无新增外荷载）：旧结点位移不应变化；新单元带 u_act
  // 出生无应力，所以第二单元的刚度虽已加入，残差仍为零。
  for (let index = 0; index < 18; index += 1) {
    const before = first.displacements[index] ?? 0
    const after = second.displacements[index] ?? 0
    assert.ok(
      Math.abs(after - before) <= 1e-9 * Math.max(1, Math.abs(before)),
      `阶段 2 旧结点位移分量 ${index} 应保持不变：${before} → ${after}`,
    )
  }
  // 新结点 4 由阶段 1 的已建构形刚体延伸定位，不能是未求解的 NaN。
  for (let component = 0; component < 6; component += 1) {
    assert.ok(Number.isFinite(second.displacements[18 + component]))
  }
})

test('阶段非线性 5：拒绝路径——共旋壳 / Link / 弹簧 / 沉降 / frame3d / 释放 / 温度', { skip: SKIP }, async () => {
  const femrs = solver()

  // ① 共旋壳：阶段求解器只支持线性 Shell3 / Shell4，不能悄悄降级。
  for (const type of ['shell3-corotational', 'shell4-corotational'] as const) {
    const { full, stages } = baseStagedInput()
    const shell = {
      id: 9,
      type,
      nodes: type === 'shell3-corotational' ? [1, 2, 3] : [1, 2, 3, 1],
      props: { E, nu: 0.3, thickness: 0.2 },
    } as const
    const model = { ...stages[0]!.model, elements: [...stages[0]!.model.elements, shell] }
    await rejection(
      femrs.solveStaged({ model: full, stages: [{ name: '阶段 1', model }] }),
      /共旋壳.*只支持\*\*线性\*\*壳/s,
    )
  }

  // ② Link
  {
    const { full, stages } = baseStagedInput()
    const link = {
      id: 9,
      type: 'link',
      nodes: [1, 2],
      props: { kx: 1e6, ky: 1e6, kz: 1e6, krx: 0, kry: 0, krz: 0 },
    }
    const model = { ...stages[0]!.model, elements: [...stages[0]!.model.elements, link] }
    await rejection(
      femrs.solveStaged({ model: full, stages: [{ name: '阶段 1', model }] }),
      /Link.*不支持 Link 的阶段化/s,
    )
  }

  // ③ 节点弹簧
  {
    const { full, stages } = baseStagedInput()
    // 弹簧挂在**转动**自由度上（平移固定）：同一自由度"既固定又加弹簧"会被
    // IR 校验以 restraint-springs-conflict 先拦下，测的就不是阶段化的拒绝了。
    const model: AnalysisModel = {
      ...stages[0]!.model,
      restraints: [{ node: 1, fixed: 0b000111, springs: [0, 0, 0, 1e6, 1e6, 1e6] }],
    }
    await rejection(
      femrs.solveStaged({ model: full, stages: [{ name: '阶段 1', model }] }),
      /节点弹簧/s,
    )
  }

  // ④ 非零沉降
  {
    const { full, stages } = baseStagedInput()
    const model: AnalysisModel = {
      ...stages[0]!.model,
      restraints: [{ node: 1, fixed: 0b111111, settlement: [0, 0, -0.01, 0, 0, 0] }],
    }
    await rejection(
      femrs.solveStaged({ model: full, stages: [{ name: '阶段 1', model }] }),
      /沉降|强制位移/s,
    )
  }

  // ⑤ 线性 frame3d（非线性分析里不接受"线性单元"）
  {
    const { full, stages } = baseStagedInput()
    const model = {
      ...stages[0]!.model,
      elements: [
        { id: 1, type: 'frame3d', nodes: [1, 2], props: BEAM_PROPS },
        { id: 2, type: 'frame3d', nodes: [2, 3], props: BEAM_PROPS },
      ] as AnalysisElement[],
    }
    await rejection(
      femrs.solveStaged({ model: full, stages: [{ name: '阶段 1', model }] }),
      /线性 frame3d/s,
    )
  }

  // ⑥ 端部释放（阶段建模器没有铰参数）
  {
    const { full, stages } = baseStagedInput()
    const model = {
      ...stages[0]!.model,
      elements: [
        { ...corotational(1, [1, 2], BEAM_PROPS), releases: { i: ['ry', 'rz'] } },
        corotational(2, [2, 3], BEAM_PROPS),
      ] as AnalysisElement[],
    }
    await rejection(
      femrs.solveStaged({ model: full, stages: [{ name: '阶段 1', model }] }),
      /释放|铰参数/s,
    )
  }

  // ⑦ 温度荷载（阶段建模器没有温度入口）
  {
    const { full, stages } = baseStagedInput()
    const model: AnalysisModel = {
      ...stages[0]!.model,
      cases: [
        {
          name: '阶段 1',
          type: 'nonlinear-static',
          spec: NONLINEAR_SPEC,
          temperatureLoads: [{ element: 1, dtUniform: 10, alpha: 1.2e-5, sectionDepth: 0.3 }],
        },
      ],
    }
    await rejection(
      femrs.solveStaged({ model: full, stages: [{ name: '阶段 1', model }] }),
      /温度/s,
    )
  }
})

test('阶段非线性 5b：拒绝"给已建单元后期加分布荷载"（内核只能按出生阶段计入）', { skip: SKIP }, async () => {
  const femrs = solver()
  const { full, stages } = baseStagedInput()
  const first = stages[0]!.model
  const second: AnalysisModel = {
    ...first,
    cases: [
      {
        name: '阶段 2',
        type: 'nonlinear-static',
        spec: NONLINEAR_SPEC,
        elementLoads: [{ element: 1, components: [0, 0, -1000, 0, 0, 0] }],
      },
    ],
  }
  await rejection(
    femrs.solveStaged({
      model: full,
      stages: [
        { name: '阶段 1', model: first },
        { name: '阶段 2', model: second },
      ],
    }),
    /前序阶段已建成的单元 1 施加了分布荷载|出生阶段/s,
  )
})

test('阶段非线性 5d：完整模型里有单元一次也没被阶段激活 → 显式失败', { skip: SKIP }, async () => {
  // 静默漏一个单元比报错危险：它一次也不进刚度矩阵，结果里却没有它的内力，
  // 用户会以为它算过了（派生层 stage-member-unassigned 本该拦下，这里对直接调
  // `solveStaged` 的调用方再兜一层）。
  const femrs = solver()
  const { full, stages } = baseStagedInput()
  const partial: AnalysisModel = { ...stages[0]!.model, elements: [corotational(1, [1, 2], BEAM_PROPS)] }
  await rejection(
    femrs.solveStaged({ model: full, stages: [{ name: '阶段 1', model: partial }] }),
    /没有被任何施工阶段激活/,
  )
})

test('阶段非线性 5c：solveStaged 只接受 nonlinear-static（线性阶段走 T2 的逐阶段 solve）', { skip: SKIP }, async () => {
  const femrs = solver()
  const { full, stages } = baseStagedInput()
  const linear: AnalysisModel = {
    ...full,
    cases: [
      {
        name: '阶段 1',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: full.cases?.[0]?.forces ?? [],
      },
    ],
  }
  await rejection(
    femrs.solveStaged({
      model: linear,
      stages: [
        {
          name: '阶段 1',
          model: {
            ...stages[0]!.model,
            cases: [
              {
                name: '阶段 1',
                type: 'linear-static',
                spec: { type: 'linear-static' },
                forces: full.cases?.[0]?.forces ?? [],
              },
            ],
          },
        },
      ],
    }),
    /只处理「施工阶段 \+ nonlinear-static」/,
  )
})
