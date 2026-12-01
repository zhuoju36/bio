/**
 * P5.2b 实体**材料非线性**（`hex8-j2` / J2 等向硬化）：**真实 femrs 内核**的
 * 数值验收（ADR-0049）。
 *
 * 三个层次：
 *  1. **内核基准（位移控制）**：与 `femrs/scripts/smoke-solid-p52b.mjs` 同一组
 *     断言——理想塑性单轴压缩 `σzz = −fy`、`σ_vm = fy`、`εp = ε − fy/E`；
 *     BiO 的公开入口对实体强制位移是 fail-closed，所以这一条直接用内核
 *     `prescribeNode` 复现基准（仍是真的 wasm，不是替身）。
 *  2. **适配层路径（力控制）**：J2 单元的弹性段与线性 `hex8` 位移一致（< 1e-9）；
 *     等向硬化 `σ = fy + H·εp` 在结果应力里可读；应力字段 `equivalentPlasticStrain`
 *     / `plastic` 透出，线性 hex8 不带这两个键。
 *  3. **门禁**：`hex8-j2` 进线性静力 / 模态显式拒绝；与 `hex8-tl` 混用拒绝。
 *
 * 没有 femrs 产物时**跳过**；设了 `FEMRS_MODULE` 却找不到时直接失败。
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
const FY = 235e6
/** 单位立方体（结点顺序 = 内核 HEX_SIGNS，体积 +1）。 */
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

/**
 * 单轴压缩的约束（与内核 smoke 同一组）：
 *  - 底面 1–4 固定 z；node1 固定 x/y；node2 固定 y；node5 固定 x/y
 *    （消掉 3 个刚体转动与平动）。
 */
const CANTILEVER_RESTRAINTS: readonly Restraint[] = [
  // 位序 [ux, uy, uz]：仅 node2 约束 uy（与内核 smoke 逐位一致——
  // 多约束一个 ux 会在角点引入三向约束、让单轴应力场不再均匀）。
  { node: 1, fixed: 0b111 },
  { node: 2, fixed: 0b110 },
  { node: 3, fixed: 0b100 },
  { node: 4, fixed: 0b100 },
  { node: 5, fixed: 0b011 },
]

function nonlinearCase(): AnalysisCase {
  return {
    name: '压缩',
    type: 'nonlinear-static',
    spec: {
      type: 'nonlinear-static',
      numSteps: 8,
      tolerance: 1e-10,
      maxIterations: 50,
      loadApplication: 'full',
      nonlinearity: 'material',
    },
    forces: [5, 6, 7, 8].map((node) => ({ node, dof: 2, value: -FY / 4 })),
  } as unknown as AnalysisCase
}

function j2Model(patch: {
  readonly hardening?: number
  readonly elementType?: string
  readonly loadCase?: AnalysisCase
} = {}): AnalysisModel {
  const element: AnalysisElement = {
    id: 1,
    type: patch.elementType ?? 'hex8-j2',
    nodes: [1, 2, 3, 4, 5, 6, 7, 8],
    props: {
      E,
      nu: NU,
      ...(patch.elementType === 'hex8' ? {} : { fy: FY, hardening: patch.hardening ?? 0 }),
    },
  }
  return {
    dofs: 6,
    nodes: CUBE.map((point, index) => ({
      id: index + 1,
      coords: [...point] as [number, number, number],
    })),
    elements: [element],
    restraints: [...CANTILEVER_RESTRAINTS],
    cases: [patch.loadCase ?? nonlinearCase()],
  }
}

/** 线性静力工况：与 J2 的弹性段用同一组结点力。 */
function linearCaseWithForce(force: number): AnalysisCase {
  return {
    name: '拉伸',
    type: 'linear-static',
    spec: { type: 'linear-static' },
    forces: [5, 6, 7, 8].map((node) => ({ node, dof: 2, value: -force / 4 })),
  } as unknown as AnalysisCase
}

/** 与 J2 相同几何 / 约束的线性 hex8 模型（弹性段对拍基准）。 */
function linearHex8Model(force: number): AnalysisModel {
  return j2Model({
    elementType: 'hex8',
    loadCase: linearCaseWithForce(force),
  })
}

test(
  '真机基准：理想塑性单轴压缩 σzz=−fy、σ_vm=fy、εp=ε−fy/E（内核位移控制）',
  { skip: SKIP },
  async (t) => {
    const module = await createNodeLoader({ modulePath: FEMRS_PATH! })()
    const model = new module.FemModel(3)
    for (let index = 0; index < CUBE.length; index += 1) {
      model.addNode(index + 1, ...CUBE[index]!)
    }
    assert.ok(model.addHex8J2 !== undefined, '产物必须有 addHex8J2')
    model.addHex8J2.call(model, 1, [1, 2, 3, 4, 5, 6, 7, 8], E, NU, FY, 0, 0)
    for (let node = 1; node <= 4; node += 1) model.fixNode(node, [2])
    model.fixNode(1, [0, 1])
    model.fixNode(2, [1])
    model.fixNode(5, [0, 1])
    const strain = 1e-2
    assert.ok(model.prescribeNode !== undefined, '产物必须有 prescribeNode')
    for (let node = 5; node <= 8; node += 1) model.prescribeNode.call(model, node, 2, -strain)
    const result = model.solveNonlinear(5, 30, 1e-8)
    assert.equal(result.converged, true)

    const readStresses = model.solidStresses
    assert.ok(readStresses !== undefined, '产物必须有 solidStresses')
    const stresses = readStresses.call(model, result.displacements)
    assert.equal(stresses.length, 1)
    const stress = stresses[0]!
    assert.equal(stress.kind, 'hex8_j2')
    assert.equal(stress.points.length, 8, 'hex8_j2 是 2×2×2 Gauss：8 个积分点')
    const point = stress.points[0]!
    t.diagnostic(
      `理想塑性：σzz=${point.sigma[2]!.toExponential(6)} Pa（−fy）、` +
        `σ_vm=${point.vonMises.toExponential(6)} Pa、εp=${point.equivalentPlasticStrain}`,
    )
    const relative = (actual: number, expected: number): number =>
      Math.abs(actual - expected) / Math.abs(expected)
    assert.ok(relative(point.sigma[2]!, -FY) < 1e-6, 'σzz 应等于 −fy')
    assert.ok(relative(point.vonMises, FY) < 1e-6, 'σ_vm 应等于 fy')
    assert.ok(
      relative(point.equivalentPlasticStrain!, strain - FY / E) < 1e-4,
      'εp 应等于 ε − fy/E',
    )
    assert.equal(point.plastic, true)
    assert.ok((stress.centroid.equivalentPlasticStrain ?? 0) > 0, '重心也应给出 εp')
  },
)

test(
  '真机 J2：弹性段与线性 hex8 位移一致（< 1e-9）',
  { skip: SKIP },
  async (t) => {
    // 0.4·fy：完全在弹性范围内（远低于屈服）。
    const force = 0.4 * FY
    const j2 = await solver().solve(
      j2Model({
        loadCase: {
          ...nonlinearCase(),
          forces: [5, 6, 7, 8].map((node) => ({ node, dof: 2, value: -force / 4 })),
        } as AnalysisCase,
      }),
    )
    const linear = await solver().solve(linearHex8Model(force))

    const j2Outcome = j2.cases['压缩']
    assert.ok(j2Outcome !== undefined)
    assert.equal(j2Outcome.kind, 'nonlinear', 'J2 结果必须是 nonlinear outcome')
    const nonlinear = j2Outcome.kind === 'nonlinear' ? j2Outcome.nonlinear : undefined
    assert.ok(nonlinear !== undefined)
    assert.equal(nonlinear.converged, true)
    const linearResult = staticResultOf(linear.cases['拉伸'])
    assert.ok(linearResult !== undefined)
    assert.ok(linearResult.displacements !== undefined)

    let maxDiff = 0
    for (let index = 0; index < nonlinear.displacements.length; index += 1) {
      const difference = Math.abs(
        (nonlinear.displacements[index] ?? 0) - (linearResult.displacements[index] ?? 0),
      )
      if (difference > maxDiff) maxDiff = difference
    }
    const scale = Math.max(...[...nonlinear.displacements].map((value) => Math.abs(value)))
    t.diagnostic(
      `J2 弹性段 vs 线性 hex8：max|Δu|=${maxDiff.toExponential(3)} m（量级 ${scale.toExponential(3)}）`,
    )
    assert.ok(maxDiff < 1e-9, `弹性段位移应与线性 hex8 一致（实际 max|Δu|=${maxDiff}）`)
  },
)

test(
  '真机 J2：等向硬化 σ = fy + H·εp，应力结果带 εp / plastic（线性 hex8 不带）',
  { skip: SKIP },
  async (t) => {
    const hardening = 2e9
    // 力控制：σ = 1.2·fy（低于 fy + H·εp 任意大应变，收敛良好）。
    const targetStress = 1.2 * FY
    const force = targetStress
    const result = await solver().solve(
      j2Model({
        hardening,
        loadCase: {
          ...nonlinearCase(),
          forces: [5, 6, 7, 8].map((node) => ({ node, dof: 2, value: -force / 4 })),
        } as AnalysisCase,
      }),
    )
    const outcome = result.cases['压缩']
    assert.ok(outcome !== undefined)
    assert.equal(outcome.kind, 'nonlinear')
    const nonlinear = outcome.kind === 'nonlinear' ? outcome.nonlinear : undefined
    assert.ok(nonlinear !== undefined)
    assert.equal(nonlinear.converged, true)
    const staticResult = staticResultOf(outcome)
    assert.ok(staticResult?.solidStresses !== undefined, '材料非线性结果必须给出应力')
    const stress = staticResult.solidStresses[0]!
    assert.equal(stress.kind, 'hex8_j2')
    assert.equal(stress.plastic, true)
    assert.ok((stress.maxEquivalentPlasticStrain ?? 0) > 0)
    const centroid = stress.centroid
    assert.equal(centroid.plastic, true)
    const epsP = centroid.equivalentPlasticStrain!
    t.diagnostic(
      `硬化：σzz=${centroid.sigma[2]!.toExponential(6)} Pa、` +
        `εp=${epsP.toExponential(6)}、σ_vm=${centroid.vonMises.toExponential(6)} Pa`,
    )
    // σ = fy + H·εp ⇒ |σzz| = fy + H·εp（压为负）。
    const expected = FY + hardening * epsP
    assert.ok(
      Math.abs(Math.abs(centroid.sigma[2]!) - expected) / expected < 1e-5,
      `硬化屈服面应满足 σ = fy + H·εp（|σzz|=${Math.abs(centroid.sigma[2]!)}，期望 ${expected}）`,
    )
    assert.ok(Math.abs(centroid.vonMises - expected) / expected < 1e-5, 'σ_vm = fy + H·εp')

    // 线性 hex8 的应力结果不带塑性字段（旧结果形状逐位不变）。
    const linear = await solver().solve(linearHex8Model(0.4 * FY))
    const linearOutcome = staticResultOf(linear.cases['拉伸'])
    assert.ok(linearOutcome?.solidStresses !== undefined)
    const linearStress = linearOutcome.solidStresses[0]!
    assert.equal('maxEquivalentPlasticStrain' in linearStress, false)
    assert.equal('plastic' in linearStress, false)
    assert.equal('equivalentPlasticStrain' in linearStress.points[0]!, false)
  },
)

test(
  '真机 J2：hex8-j2 进线性静力 / 模态 / 与 hex8-tl 混用 → 显式拒绝',
  { skip: SKIP },
  async () => {
    const linear = await solver()
      .solve(
        j2Model({
          loadCase: {
            name: '恒载',
            type: 'linear-static',
            spec: { type: 'linear-static' },
            forces: [{ node: 7, dof: 2, value: -1000 }],
          } as unknown as AnalysisCase,
        }),
      )
      .then(
        () => undefined,
        (error: unknown) => error as Error,
      )
    assert.ok(linear instanceof Error, 'hex8-j2 + 线性静力必须拒绝')
    assert.match(linear.message, /hex8[-_]?j2|材料非线性/)

    const modal = await solver()
      .solve(
        j2Model({
          loadCase: {
            name: '模态',
            type: 'modal',
            spec: { type: 'modal', numModes: 3 },
          } as unknown as AnalysisCase,
        }),
      )
      .then(
        () => undefined,
        (error: unknown) => error as Error,
      )
    assert.ok(modal instanceof Error, 'hex8-j2 + 模态必须拒绝')
    assert.match(modal.message, /hex8-j2|模态/)

    // 阳性对照：单独 j2 模型本身合法（上面的拒绝不是"模型本来就坏"）。
    await solver().solve(j2Model())

    const mixedBase = j2Model()
    const mixed = await solver()
      .solve({
        ...mixedBase,
        elements: [
          ...mixedBase.elements,
          {
            id: 2,
            type: 'hex8-tl',
            nodes: [1, 2, 3, 4, 5, 6, 7, 8],
            props: { E, nu: NU },
          },
        ],
      })
      .then(
        () => undefined,
        (error: unknown) => error as Error,
      )
    assert.ok(mixed instanceof Error, 'hex8_tl 与 hex8_j2 混用必须拒绝')
    assert.match(mixed.message, /混用|几何 \+ 材料耦合/)
  },
)
