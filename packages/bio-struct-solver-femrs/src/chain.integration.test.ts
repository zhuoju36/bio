/**
 * **续算链（P4）真机验收**（ADR-0024 §5 / §3）。
 *
 * 三个出口判据落在这里（真机 femrs 内核，不是替身）：
 *
 * 1. **线性链对拍**：`A(50%) → B(再 50%)` 与 `C(一次 100%)` 三条工况；`B` 与 `C` 的
 *    位移 / 反力**逐位一致**（`Object.is`）。线性链的实现是"累计荷载 + 一次线性求解"
 *    （见 `FemrsSolver.solveChain` 的 JSDoc），所以这不是"容差内的巧合"，而是
 *    **同一个荷载向量、同一条代码路径**；
 * 2. **塑性链对拍**：两阶段加载到同一终态 vs 一次性加载到同一终态，位移 / 反力 / 端力
 *    一致；并且证明这个模型**真的进了塑性**（否则"一致"只说明弹性也对）；
 * 3. **负例矩阵**：混链 / 断链 / 链头带续算 / 时程续算 / p-Δ 续算 / 非线性链带自重 /
 *    非线性链参数不一致 —— 全部**显式拒绝**，错误文案可操作。
 *
 * ## 为什么塑性链不是"逐位一致"
 *
 * 两条路径的**荷载路径**不同（50% → 100% 与 0 → 100%），Newton 的迭代点列不同；
 * 同一平衡态在浮点上只能一致到求解器容差量级（这里 tol=1e-10）。所以判据是
 * 相对误差，并如实报告实际值。若内核把材料状态丢了（阶段交界处 θp 从 0 重来），
 * 末态会明显偏向弹性解——那会**远超**容差，测试因此真的能失败。
 *
 * 找不到 WASM 产物时跳过（与其它真机测试同一口径）；`FEMRS_MODULE` 显式给了却
 * 找不到时**失败**，不是跳过。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  AnalysisCase,
  AnalysisElement,
  AnalysisModel,
  CaseOutcome,
  CaseResult,
  ElementLocalEndForces,
  LoadCase,
} from '@building-in-one/bio-struct-analysis'
import { staticResultOf } from '@building-in-one/bio-struct-analysis'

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

/* ─────────────────────────── 夹具 ─────────────────────────── */

const E = 200e9
const BEAM_PROPS = {
  E,
  b: 0.3,
  h: 0.6,
  bDir: [0, 1, 0],
  hDir: [0, 0, 1],
}

/** 线性静力工况的 spec（文档层判别联合，原样进 IR）。 */
const LINEAR_SPEC = { type: 'linear-static' } as const
/** 非线性静力工况的 spec：8 个增量步、容差 1e-10。 */
const NONLINEAR_SPEC = {
  type: 'nonlinear-static',
  numSteps: 8,
  tolerance: 1e-10,
  maxIterations: 80,
  loadApplication: 'full',
} as const

function solver(): FemrsSolver {
  if (FEMRS_PATH === undefined) throw new Error('未找到 femrs 产物')
  return new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH }) })
}

/**
 * 两段悬臂：`1(0,0,0)` 固定 — `2(2,0,0)` — `3(4,0,0)`。
 *
 * 同一根构件分两段是为了让"分布荷载"落到两个单元上：线性链的累计既覆盖结点力
 * 也覆盖单元分布荷载。
 */
function cantileverModel(
  elementType: string,
  props: Readonly<Record<string, unknown>>,
  cases: readonly AnalysisCase[],
): AnalysisModel {
  const elements: AnalysisElement[] = [
    { id: 1, type: elementType, nodes: [1, 2], props },
    { id: 2, type: elementType, nodes: [2, 3], props },
  ]
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [2, 0, 0] },
      { id: 3, coords: [4, 0, 0] },
    ],
    elements,
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases,
  }
}

/** 一条工况的荷载字段（不含 name / type / spec）。 */
type CaseLoads = Pick<LoadCase, 'forces' | 'elementLoads'>

/** 荷载：端部竖向 50% + 均布 50% + 单元 2 上的梯形 50%（每步都是这一份）。 */
function halfLoads(): CaseLoads {
  return {
    forces: [{ node: 3, dof: 2, value: -25_000 }],
    elementLoads: [
      { element: 1, components: [0, -2_500, 0, 0, 0, 0] },
      // 梯形：i 端 -2500、j 端 -1000（`ramp` 是同一分量的另一端集度）。
      { element: 2, components: [0, -2_500, 0, 0, 0, 0], ramp: [0, -1_000, 0, 0, 0, 0] },
    ],
  }
}

/** 荷载：端部竖向 100% + 均布 100% + 梯形 100%（"一次加载到终态"的对照）。 */
function fullLoads(): CaseLoads {
  return {
    forces: [{ node: 3, dof: 2, value: -50_000 }],
    elementLoads: [
      { element: 1, components: [0, -5_000, 0, 0, 0, 0] },
      { element: 2, components: [0, -5_000, 0, 0, 0, 0], ramp: [0, -2_000, 0, 0, 0, 0] },
    ],
  }
}

/** 线性链：A(50%) → B(再 50%)，对照 C(一次 100%)。 */
function linearChainModel(): AnalysisModel {
  return cantileverModel('frame3d', BEAM_PROPS, [
    { name: 'A', type: 'linear-static', spec: LINEAR_SPEC, ...halfLoads() },
    { name: 'B', type: 'linear-static', spec: LINEAR_SPEC, continuesFrom: 'A', ...halfLoads() },
    { name: 'C', type: 'linear-static', spec: LINEAR_SPEC, ...fullLoads() },
  ] as readonly AnalysisCase[])
}

/**
 * 塑性链夹具：一根集中塑性铰悬臂（一个单元，根部铰屈服）。
 *
 * `tipLoad` 是**总**荷载；链上的两步各施加一半。
 * 铰容量按 `capacity` 给（默认 1.0e5 / 1.2e5 N·m），根部弯矩 = tipLoad × 4 m。
 */
function plasticChainModel(options: {
  readonly capacity?: number
  readonly tipLoad: number
}): AnalysisModel {
  const capacity = options.capacity ?? 1.0e5
  const alpha = 0.02
  const props = {
    ...BEAM_PROPS,
    plastic: { myI: capacity, mzI: capacity * 1.2, myJ: capacity, mzJ: capacity * 1.2, alpha },
  }
  const half = options.tipLoad / 2
  const cases: readonly AnalysisCase[] = [
    {
      name: 'A',
      type: 'nonlinear-static',
      spec: NONLINEAR_SPEC,
      forces: [{ node: 3, dof: 2, value: -half }],
    },
    {
      name: 'B',
      type: 'nonlinear-static',
      spec: NONLINEAR_SPEC,
      continuesFrom: 'A',
      forces: [{ node: 3, dof: 2, value: -half }],
    },
    {
      name: 'C',
      type: 'nonlinear-static',
      spec: NONLINEAR_SPEC,
      forces: [{ node: 3, dof: 2, value: -options.tipLoad }],
    },
  ]
  return cantileverModel('frame3d-plastic', props, cases)
}

/* ─────────────────────────── 读数 ─────────────────────────── */

/** 逐位断言两个 Float64Array 完全相同（`Object.is`，不做容差）。 */
function assertSameBits(
  actual: Float64Array | undefined,
  expected: Float64Array | undefined,
  what: string,
): void {
  assert.ok(actual !== undefined && expected !== undefined, `${what}：两边都必须有数组`)
  assert.equal(actual.length, expected.length, `${what}：长度不同`)
  for (let index = 0; index < expected.length; index++) {
    assert.ok(
      Object.is(actual[index], expected[index]),
      `${what}[${index}]：${String(actual[index])} vs ${String(expected[index])}（逐位必须相同）`,
    )
  }
}

/** `max(|u|)`。 */
function maxAbs(values: Float64Array | undefined): number {
  assert.ok(values !== undefined, '结果必须带数组')
  let max = 0
  for (const value of values) {
    const magnitude = Math.abs(value)
    if (magnitude > max) max = magnitude
  }
  return max
}

/** 某分量在所有结点上的和（反力总和）。 */
function sumComponent(values: Float64Array | undefined, dofs: number, component: number): number {
  assert.ok(values !== undefined, '结果必须带数组')
  let total = 0
  for (let index = component; index < values.length; index += dofs) total += values[index] ?? 0
  return total
}

/** 相对差（用于"两条不同荷载路径走到同一终态"的判据）。 */
function relativeDifference(actual: number, expected: number): number {
  const scale = Math.max(Math.abs(actual), Math.abs(expected), 1e-30)
  return Math.abs(actual - expected) / scale
}

/** 两个数组的**范数**相对差 `‖a−b‖₂ / max(‖b‖₂, ε)`（FE 收敛判据口径）。 */
function relativeNorm(
  actual: Float64Array | readonly number[] | undefined,
  expected: Float64Array | readonly number[] | undefined,
): number {
  assert.ok(actual !== undefined && expected !== undefined, '两边都必须有数组')
  assert.equal(actual.length, expected.length)
  let differenceSquared = 0
  let referenceSquared = 0
  for (let index = 0; index < expected.length; index++) {
    const delta = (actual[index] ?? 0) - (expected[index] ?? 0)
    differenceSquared += delta * delta
    const reference = expected[index] ?? 0
    referenceSquared += reference * reference
  }
  return Math.sqrt(differenceSquared) / Math.max(Math.sqrt(referenceSquared), 1e-30)
}

/** 位移里某结点某分量（完整模型布局）。 */
function nodeComponent(
  values: Float64Array | undefined,
  model: AnalysisModel,
  nodeId: number,
  component: number,
): number {
  assert.ok(values !== undefined, '结果必须带位移数组')
  const index = model.nodes.findIndex((node) => node.id === nodeId)
  if (index < 0) throw new Error(`模型里没有结点 ${nodeId}`)
  return values[index * model.dofs + component] ?? 0
}

/** 端力表里某单元的整段元组（缺失即失败）。 */
function endForceVector(table: ElementLocalEndForces | undefined, elementId: number): number[] {
  if (table === undefined) throw new Error('结果没有端力表')
  const index = table.elementIds.indexOf(elementId)
  if (index < 0) throw new Error(`端力表里没有单元 ${elementId}`)
  const start = table.offsets[index]
  const end = table.offsets[index + 1]
  if (start === undefined || end === undefined) throw new Error(`端力表偏移缺少单元 ${elementId}`)
  return [...table.values.slice(start, end)]
}

/** 从"工况名 → CaseOutcome"的表里取一条**静力类**结果（缺失即失败）。 */
function staticOf(cases: Readonly<Record<string, CaseOutcome>>, name: string): CaseResult {
  const outcome = cases[name]
  assert.ok(outcome !== undefined, `结果里必须有工况 ${name}`)
  const result = staticResultOf(outcome)
  assert.ok(result !== undefined, `工况 ${name} 必须产出静力类结果（static / nonlinear）`)
  return result
}

/* ────────────────── 判据 1：线性链逐位对拍 ────────────────── */

test('续算链①：线性 A(50%)→B(+50%) 与 C(100%) 的位移 / 反力逐位一致', { skip: SKIP }, async () => {
  const femrs = solver()
  const model = linearChainModel()

  const chain = await femrs.solveChain({ model, caseNames: ['A', 'B'] })
  assert.equal(chain.failure, undefined, '线性链不该有失败步')

  const a = staticOf(chain.cases, 'A')
  const b = staticOf(chain.cases, 'B')
  const cOutcome = await femrs.solveCase(model, 'C')
  assert.equal(cOutcome.kind, 'static')
  const c = staticOf({ C: cOutcome }, 'C')

  // ── 逐位一致（`Object.is`）─────────────────────────────────
  assertSameBits(b.displacements, c.displacements, 'B 的位移')
  assertSameBits(b.reactions, c.reactions, 'B 的反力')

  // A 是"50% 的累计荷载"，必须恰好是 C 的一半荷载下的解（同一线性系统，
  // 荷载向量逐位成 2:1 关系 → 位移也逐位成 2:1）。
  assert.ok(a.displacements !== undefined && c.displacements !== undefined)
  for (let index = 0; index < c.displacements.length; index++) {
    assert.ok(
      Object.is(a.displacements[index], c.displacements[index]! / 2),
      `A 的位移[${index}] 应逐位等于 C/2：${String(a.displacements[index])} vs ${String(c.displacements[index]! / 2)}`,
    )
  }

  // 报告数字（任务书要求"给实际数字"）。
  console.log(
    '[对拍①] C(100%): ΣRz =',
    sumComponent(c.reactions, model.dofs, 2),
    'max|u| =',
    maxAbs(c.displacements),
    '| B(链 50%+50%): ΣRz =',
    sumComponent(b.reactions, model.dofs, 2),
    'max|u| =',
    maxAbs(b.displacements),
    '| A(50%): ΣRz =',
    sumComponent(a.reactions, model.dofs, 2),
    'max|u| =',
    maxAbs(a.displacements),
  )
})

test('续算链①：0.3 + 0.7 这种"不精确"因子分配也落在 1e-12 相对差以内', { skip: SKIP }, async () => {
  // 0.3 + 0.7 在浮点上不等于 1.0（0.9999999999999999），荷载向量差 1 ulp。
  // 意图是钉住"判据不是靠 0.5+0.5 恰好等于 1.0 混过去的"。
  const femrs = solver()
  const base = linearChainModel()
  const cases: readonly AnalysisCase[] = [
    { name: 'A', type: 'linear-static', spec: LINEAR_SPEC, forces: [{ node: 3, dof: 2, value: -50_000 * 0.3 }] },
    { name: 'B', type: 'linear-static', spec: LINEAR_SPEC, continuesFrom: 'A', forces: [{ node: 3, dof: 2, value: -50_000 * 0.7 }] },
    { name: 'C', type: 'linear-static', spec: LINEAR_SPEC, forces: [{ node: 3, dof: 2, value: -50_000 }] },
  ]
  const model: AnalysisModel = { ...base, cases }
  const chain = await femrs.solveChain({ model, caseNames: ['A', 'B'] })
  const b = staticOf(chain.cases, 'B')
  const cOutcome = await femrs.solveCase(model, 'C')
  assert.equal(cOutcome.kind, 'static')
  const c = staticOf({ C: cOutcome }, 'C')
  const difference = relativeNorm(b.displacements, c.displacements)
  console.log('[对拍① 0.3+0.7] 位移最大相对差 =', difference)
  assert.ok(difference <= 1e-12, `0.3+0.7 的累计荷载应落在 1e-12 内，实际 ${difference}`)
})

/* ────────────────── 判据 2：塑性链对拍 ────────────────── */

test('续算链②：塑性两阶段（50%+50%）与一次性 100% 的末态一致，且真的进了塑性', { skip: SKIP }, async () => {
  const femrs = solver()
  const tipLoad = 80_000
  const model = plasticChainModel({ tipLoad })

  const chain = await femrs.solveChain({ model, caseNames: ['A', 'B'] })
  assert.equal(chain.failure, undefined, '塑性链不该有失败步')
  const b = staticOf(chain.cases, 'B')
  const cOutcome = await femrs.solveCase(model, 'C')
  assert.equal(cOutcome.kind, 'nonlinear')
  const c = staticOf({ C: cOutcome }, 'C')

  // ── 位移 / 反力 ────────────────────────────────────────────
  const displacementDifference = relativeNorm(b.displacements, c.displacements)
  const reactionDifference = relativeNorm(b.reactions, c.reactions)
  console.log(
    '[对拍②] 位移范数相对差 =',
    displacementDifference,
    '反力范数相对差 =',
    reactionDifference,
    '| B max|u| =',
    maxAbs(b.displacements),
    'C max|u| =',
    maxAbs(c.displacements),
  )
  assert.ok(
    displacementDifference < 1e-6,
    `两阶段与一次性的末态位移必须一致（相对差 < 1e-6），实际 ${displacementDifference}`,
  )
  assert.ok(
    reactionDifference < 1e-6,
    `两阶段与一次性的末态反力必须一致（相对差 < 1e-6），实际 ${reactionDifference}`,
  )

  // ── 端力（塑性铰是**局部** 12 元组）：根部弯矩是屈服与否的直接证据 ──
  // 端力 12 元组 = [N, Vy, Vz, T, My, Mz]×2。竖向荷载绕 y 弯曲，根部弯矩落在
  // i 端的 My（下标 4）；下面同时打印整段，便于核对口径。
  const rootForceB = endForceVector(b.globalEndForces, 1)
  const rootForceC = endForceVector(c.globalEndForces, 1)
  const rootMomentB = Math.abs(rootForceB[4] ?? 0)
  const rootMomentC = Math.abs(rootForceC[4] ?? 0)
  console.log('[对拍②] 单元 1 端力 B =', rootForceB.map((value) => Number(value.toPrecision(8))))
  console.log('[对拍②] 单元 1 端力 C =', rootForceC.map((value) => Number(value.toPrecision(8))))
  console.log('[对拍②] 根部端弯矩 |My| B =', rootMomentB, 'C =', rootMomentC, '（铰容量 1.0e5）')
  assert.ok(
    relativeDifference(rootMomentB, rootMomentC) < 1e-6,
    `两阶段与一次性的根部端弯矩必须一致，实际 ${rootMomentB} vs ${rootMomentC}`,
  )

  // ── 真的进了塑性：把铰容量放大到 1e12（同一模型、同一荷载路径）应给出
  //    **更小**的端部挠度；如果本模型其实还是弹性的，两者会相同。──────────
  const elasticModel = plasticChainModel({ tipLoad, capacity: 1e12 })
  const elasticOutcome = await femrs.solveCase(elasticModel, 'C')
  assert.equal(elasticOutcome.kind, 'nonlinear')
  const elastic = staticOf({ C: elasticOutcome }, 'C')
  const plasticTip = Math.abs(nodeComponent(b.displacements, model, 3, 2))
  const elasticTip = Math.abs(nodeComponent(elastic.displacements, model, 3, 2))
  console.log('[对拍②] 端部挠度：塑性模型 =', plasticTip, '纯弹性模型 =', elasticTip, '（比值', plasticTip / elasticTip, '）')
  assert.ok(
    plasticTip > elasticTip * 1.5,
    `模型必须真的进入塑性（端部挠度应明显大于纯弹性解），实际 ${plasticTip} vs ${elasticTip}`,
  )
})

test('续算链②：三步链（25%+25%+50%）与一次性的末态也一致', { skip: SKIP }, async () => {
  const femrs = solver()
  const tipLoad = 80_000
  const capacities = { capacity: 1.0e5 }
  const oneElement = (name: string, load: number, continuesFrom?: string): AnalysisCase => ({
    name,
    type: 'nonlinear-static',
    spec: NONLINEAR_SPEC,
    forces: [{ node: 3, dof: 2, value: -load }],
    ...(continuesFrom === undefined ? {} : { continuesFrom }),
  })
  const base = plasticChainModel({ tipLoad, ...capacities })
  const model: AnalysisModel = {
    ...base,
    cases: [
      oneElement('S1', tipLoad * 0.25),
      oneElement('S2', tipLoad * 0.25, 'S1'),
      oneElement('S3', tipLoad * 0.5, 'S2'),
      oneElement('一次性', tipLoad),
    ],
  }
  const chain = await femrs.solveChain({ model, caseNames: ['S1', 'S2', 'S3'] })
  assert.equal(chain.failure, undefined)
  const s3 = staticOf(chain.cases, 'S3')
  const oneShotOutcome = await femrs.solveCase(model, '一次性')
  assert.equal(oneShotOutcome.kind, 'nonlinear')
  const oneShot = staticOf({ 一次性: oneShotOutcome }, '一次性')
  const difference = relativeNorm(s3.displacements, oneShot.displacements)
  console.log('[对拍② 三步] 位移范数相对差 =', difference)
  assert.ok(difference < 1e-6, `三步链与一次性的末态位移必须一致，实际 ${difference}`)
})

test('续算链②：非线性链带分布荷载（折算死荷载）时，两阶段与一次性的端力也一致', { skip: SKIP }, async () => {
  // 共旋单元没有 udl 入口，分布荷载由适配层折算成一致节点力（`frameDeadLoadOf`）。
  // 链上第 2 步的增量分布荷载同样要折算；端力还要按**累计**固端力修正——
  // 这条用例就是钉住"折算 + 累计修正"这两件事，漏了会残留假端弯矩。
  const femrs = solver()
  const cases = (half: boolean): readonly AnalysisCase[] => [
    {
      name: 'A',
      type: 'nonlinear-static',
      spec: NONLINEAR_SPEC,
      forces: [{ node: 3, dof: 2, value: half ? -10_000 : -20_000 }],
      elementLoads: [{ element: 2, components: [0, half ? -2_500 : -5_000, 0, 0, 0, 0] }],
    },
    {
      name: 'B',
      type: 'nonlinear-static',
      spec: NONLINEAR_SPEC,
      continuesFrom: 'A',
      forces: [{ node: 3, dof: 2, value: -10_000 }],
      elementLoads: [{ element: 2, components: [0, -2_500, 0, 0, 0, 0] }],
    },
  ]
  const base = cantileverModel('frame3d-corotational', BEAM_PROPS, cases(true))
  const model: AnalysisModel = {
    ...base,
    cases: [
      ...(base.cases ?? []),
      {
        name: 'C',
        type: 'nonlinear-static',
        spec: NONLINEAR_SPEC,
        forces: [{ node: 3, dof: 2, value: -20_000 }],
        elementLoads: [{ element: 2, components: [0, -5_000, 0, 0, 0, 0] }],
      },
    ],
  }
  const chain = await femrs.solveChain({ model, caseNames: ['A', 'B'] })
  assert.equal(chain.failure, undefined)
  const b = staticOf(chain.cases, 'B')
  const cOutcome = await femrs.solveCase(model, 'C')
  assert.equal(cOutcome.kind, 'nonlinear')
  const c = staticOf({ C: cOutcome }, 'C')
  const displacementDifference = relativeNorm(b.displacements, c.displacements)
  const forceDifference = relativeNorm(
    b.globalEndForces?.values,
    c.globalEndForces?.values,
  )
  console.log(
    '[对拍② 分布荷载] 位移范数相对差 =',
    displacementDifference,
    '端力范数相对差 =',
    forceDifference,
  )
  assert.ok(displacementDifference < 1e-6, `位移应一致，实际 ${displacementDifference}`)
  assert.ok(forceDifference < 1e-6, `端力（含累计固端力修正）应一致，实际 ${forceDifference}`)
})

test('续算链①：线性链的自重（gravity）按系数累加，B 与 C 逐位一致', { skip: SKIP }, async () => {
  // 自重是"荷载样式"而不是特殊状态：链上 0.5 + 0.5 的累计系数恰好等于 1.0，
  // 所以 B 与 C 调的是同一个 `solveStaticWithGravity(1.0·g)`——逐位一致。
  const femrs = solver()
  const props = { ...BEAM_PROPS, density: 7850 }
  const half = (name: string, gravity: number, continuesFrom?: string): AnalysisCase => ({
    name,
    type: 'linear-static',
    spec: LINEAR_SPEC,
    gravity,
    ...(continuesFrom === undefined ? {} : { continuesFrom }),
  })
  const model = cantileverModel('frame3d', props, [
    half('A', 0.5),
    half('B', 0.5, 'A'),
    half('C', 1),
  ] as readonly AnalysisCase[])
  const chain = await femrs.solveChain({ model, caseNames: ['A', 'B'] })
  assert.equal(chain.failure, undefined)
  const a = staticOf(chain.cases, 'A')
  const b = staticOf(chain.cases, 'B')
  const cOutcome = await femrs.solveCase(model, 'C')
  assert.equal(cOutcome.kind, 'static')
  const c = staticOf({ C: cOutcome }, 'C')
  assertSameBits(b.displacements, c.displacements, 'B 的位移')
  assertSameBits(b.reactions, c.reactions, 'B 的反力')
  assertSameBits(a.displacements, Float64Array.from([...(c.displacements ?? new Float64Array())].map((value) => value / 2)), 'A 的位移 = C/2')
  console.log(
    '[对拍① 自重] C: ΣRz =',
    sumComponent(c.reactions, model.dofs, 2),
    'max|u| =',
    maxAbs(c.displacements),
    '| B: ΣRz =',
    sumComponent(b.reactions, model.dofs, 2),
    'max|u| =',
    maxAbs(b.displacements),
  )
})

test('续算链负例：线性链上自重作用范围不同 → 显式拒绝（一对 (gravity, 范围) 表达不了）', { skip: SKIP }, async () => {
  const femrs = solver()
  const props = { ...BEAM_PROPS, density: 7850 }
  const model = cantileverModel('frame3d', props, [
    { name: 'A', type: 'linear-static', spec: LINEAR_SPEC, gravity: 1, gravityElements: [1] },
    { name: 'B', type: 'linear-static', spec: LINEAR_SPEC, gravity: 1, continuesFrom: 'A', gravityElements: [2] },
  ] as readonly AnalysisCase[])
  await assert.rejects(
    () => femrs.solveChain({ model, caseNames: ['A', 'B'] }),
    /自重.*作用范围不一致/,
  )
})

/* ─────────────────────────── 负例矩阵 ─────────────────────────── */

/** 把工况列表塞进一个两段悬臂（负例只需要"拒绝"，数值无关）。 */
function negativeModel(cases: readonly AnalysisCase[]): AnalysisModel {
  return cantileverModel('frame3d', BEAM_PROPS, cases)
}

test('续算链负例：断链（相邻两条没接上）→ 显式拒绝', { skip: SKIP }, async () => {
  const femrs = solver()
  const model = negativeModel([
    { name: 'A', type: 'linear-static', spec: LINEAR_SPEC, forces: [{ node: 3, dof: 2, value: -1 }] },
    {
      name: 'B',
      type: 'linear-static',
      spec: LINEAR_SPEC,
      continuesFrom: 'A',
      forces: [{ node: 3, dof: 2, value: -1 }],
    },
    // D 续算的是 B，不是 A：传 ['A','D'] 时链在第 2 条断开。
    {
      name: 'D',
      type: 'linear-static',
      spec: LINEAR_SPEC,
      continuesFrom: 'B',
      forces: [{ node: 3, dof: 2, value: -1 }],
    },
  ])
  await assert.rejects(() => femrs.solveChain({ model, caseNames: ['A', 'D'] }), /在第 2 条断开/)
})

test('续算链负例：链头带 continuesFrom → 显式拒绝（初始状态无从确定）', { skip: SKIP }, async () => {
  const femrs = solver()
  const model = negativeModel([
    { name: 'A', type: 'linear-static', spec: LINEAR_SPEC, forces: [{ node: 3, dof: 2, value: -1 }] },
    {
      name: 'B',
      type: 'linear-static',
      spec: LINEAR_SPEC,
      continuesFrom: 'A',
      forces: [{ node: 3, dof: 2, value: -1 }],
    },
  ])
  await assert.rejects(() => femrs.solveChain({ model, caseNames: ['B'] }), /链必须从\*\*链头/)
})

test('续算链负例：线性 ↔ 非线性混链 → 显式拒绝（不是续算）', { skip: SKIP }, async () => {
  const femrs = solver()
  const model = negativeModel([
    { name: 'A', type: 'linear-static', spec: LINEAR_SPEC, forces: [{ node: 3, dof: 2, value: -1 }] },
    {
      name: 'B',
      type: 'nonlinear-static',
      spec: NONLINEAR_SPEC,
      continuesFrom: 'A',
      forces: [{ node: 3, dof: 2, value: -1 }],
    },
  ])
  await assert.rejects(() => femrs.solveChain({ model, caseNames: ['A', 'B'] }), /混了不同类别/)
})

test('续算链负例：时程续算 / p-Δ 续算 → 显式拒绝（内核没有该入口）', { skip: SKIP }, async () => {
  const femrs = solver()
  const timeHistoryModel = negativeModel([
    { name: 'A', type: 'linear-static', spec: LINEAR_SPEC, forces: [{ node: 3, dof: 2, value: -1 }] },
    {
      name: 'B',
      type: 'time-history',
      spec: {
        type: 'time-history',
        linearity: 'nonlinear',
        method: 'direct',
        dt: 0.01,
        steps: 10,
        loads: [{ node: 3, dof: 2, kind: 'const', a: -1000 }],
      },
      continuesFrom: 'A',
    },
  ])
  await assert.rejects(
    () => femrs.solveChain({ model: timeHistoryModel, caseNames: ['A', 'B'] }),
    /没有"从某工况末态续算"的内核入口/,
  )

  const pDeltaModel = negativeModel([
    { name: 'A', type: 'linear-static', spec: LINEAR_SPEC, forces: [{ node: 3, dof: 2, value: -1 }] },
    {
      name: 'B',
      type: 'nonlinear-static',
      spec: {
        ...NONLINEAR_SPEC,
        solution: 'p-delta',
        pDelta: { maxIterations: 20, tolerance: 1e-6 },
      },
      continuesFrom: 'A',
    },
  ])
  await assert.rejects(
    () => femrs.solveChain({ model: pDeltaModel, caseNames: ['A', 'B'] }),
    /没有"从某工况末态续算"的内核入口/,
  )
})

test('续算链负例：非线性链带自重 → 显式拒绝（IR 校验先拦：非线性没有重力项）', { skip: SKIP }, async () => {
  const femrs = solver()
  const base = plasticChainModel({ tipLoad: 80_000 })
  const cases = (base.cases ?? []).map((loadCase) => ({ ...loadCase, gravity: 1 })) as readonly AnalysisCase[]
  const model: AnalysisModel = { ...base, cases }
  // `#preflight` 的 IR 校验先拦（比链级判定更早、且点名每条工况）。
  await assert.rejects(
    () => femrs.solveChain({ model, caseNames: ['A', 'B'] }),
    /loadcase-gravity-in-nonlinear/,
  )
})

test('续算链负例：非线性链各步增量参数不一致 → 显式拒绝（选项是整条链一份）', { skip: SKIP }, async () => {
  const femrs = solver()
  const base = plasticChainModel({ tipLoad: 80_000 })
  const cases = (base.cases ?? []).map((loadCase, index) =>
    index === 1
      ? { ...loadCase, spec: { ...NONLINEAR_SPEC, numSteps: 3 } }
      : loadCase,
  ) as readonly AnalysisCase[]
  const model: AnalysisModel = { ...base, cases }
  await assert.rejects(
    () => femrs.solveChain({ model, caseNames: ['A', 'B'] }),
    /增量参数不一致/,
  )
})

test('续算工况的单工况入口仍显式拒绝（不走链就从零算 = 偷换）', { skip: SKIP }, async () => {
  const femrs = solver()
  const model = linearChainModel()
  await assert.rejects(() => femrs.solveCase(model, 'B'), /单工况入口拿不到前置工况的末态/)
})
