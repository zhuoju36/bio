/**
 * 真机验收：**按工况的强制节点位移**（`LoadCase.prescribedDisplacements`）。
 *
 * 覆盖真实的 femrs 内核（不是替身）：
 *  - 两端轴向固定的轴杆，一端强制 δ → N = EAδ/L，反力平衡；
 *  - 一端轴向自由的轴杆，一端强制 δ → 刚体平动 δ、端力 0；
 *  - 两工况不同 δ → 各自内力不同，linear-add 组合按叠加；
 *  - 与模型级 `Support.settlement` 同结点 → 工况值覆盖；
 *  - 非零弹簧冲突 / 不支持的分析类型 → 显式拒绝。
 *
 * 与其它集成测试一样：找不到 femrs 的 WASM 产物时跳过（`FEMRS_MODULE` 优先）。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { AnalysisCase, AnalysisModel, Restraint } from '@building-in-one/bio-struct-analysis'

import { createNodeLoader } from './node-loader.ts'
import { FemrsSolver } from './solver.ts'
import { toLegacyResult } from './test-support.ts'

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
    ? '未找到 femrs 的 WASM 产物（先在其仓库 wasm-pack build --target nodejs，或设 FEMRS_MODULE）'
    : false

const E = 210e9 // Pa
const A = 0.02 // m²
const L = 6 // m
const DELTA = 0.01 // m
const EXPECTED_AXIAL = (E * A * DELTA) / L // 7.0e6 N

/** 一根沿全局 X 的轴杆（6 m，E=210 GPa，A=0.02 m²），两结点。 */
function axialBarModel(): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [L, 0, 0] },
    ],
    elements: [
      {
        id: 1,
        type: 'frame3d',
        nodes: [1, 2],
        material: 'steel',
        props: {
          E,
          b: 0.2,
          h: 0.1,
          bDir: [0, 1, 0],
          hDir: [0, 0, 1],
        },
      },
    ],
    restraints: [],
    cases: [],
  }
}

function modelWith(
  restraints: readonly Restraint[],
  cases: readonly AnalysisCase[],
): AnalysisModel {
  return { ...axialBarModel(), restraints, cases }
}

function linearCase(
  name: string,
  prescribed: readonly { readonly node: number; readonly values: readonly number[] }[],
): AnalysisCase {
  return {
    name,
    type: 'linear-static',
    spec: { type: 'linear-static' },
    prescribedDisplacements: prescribed,
  }
}

function nonlinearCase(
  name: string,
  prescribed: readonly { readonly node: number; readonly values: readonly number[] }[],
): AnalysisCase {
  return {
    name,
    type: 'nonlinear-static',
    spec: {
      type: 'nonlinear-static',
      numSteps: 1,
      tolerance: 1e-9,
      maxIterations: 50,
      loadApplication: 'full',
      solution: 'p-delta',
    },
    prescribedDisplacements: prescribed,
  }
}

function solverFor(): FemrsSolver {
  return new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
}

function reactionAt(reactions: ArrayLike<number>, node: number, dof: number): number {
  return reactions[(node - 1) * 6 + dof] ?? Number.NaN
}

function displacementAt(displacements: ArrayLike<number>, node: number, dof: number): number {
  return displacements[(node - 1) * 6 + dof] ?? Number.NaN
}

/** 单元 1 的端力 12 元组（frame3d 局部，i 端 0–5 / j 端 6–11）。 */
function endForcesOf(caseResult: {
  readonly localEndForces?: { readonly values: ArrayLike<number>; readonly offsets: ArrayLike<number> }
}): readonly number[] {
  const table = caseResult.localEndForces
  assert.ok(table !== undefined, '真机内核必须返回端力')
  const values = Array.from(table.values)
  return values.slice(0, 12)
}

/** 相对误差断言（与既有集成测试同口径）。 */
function near(actual: number, expected: number, label: string, tolerance = 1e-9): void {
  const denominator = Math.max(Math.abs(expected), 1e-12)
  const relative = Math.abs(actual - expected) / denominator
  assert.ok(
    relative < tolerance,
    `${label}：计算 ${actual}，解析 ${expected}（相对误差 ${relative.toExponential(3)}）`,
  )
}

test('真机：两端轴向固定轴杆一端强制 δ → N = EAδ/L = 7.0e6 N，反力平衡', { skip: SKIP }, async () => {
  const model = modelWith(
    [
      { node: 1, fixed: 0b111111 },
      // 结点 2 固定除 ux 外的全部自由度；ux 由工况强制到位移 δ。
      { node: 2, fixed: 0b111110 },
    ],
    [linearCase('强制位移', [{ node: 2, values: [DELTA, 0, 0, 0, 0, 0] }])],
  )

  const result = await solverFor().solve(model).then(toLegacyResult)
  const caseResult = result.cases['强制位移']!
  near(displacementAt(caseResult.displacements!, 2, 0), DELTA, '自由端（受指定）位移')
  const local = endForcesOf(caseResult)
  // 拉为正：i 端轴力 = −local[0]，j 端轴力 = +local[6]。
  near(-local[0]!, EXPECTED_AXIAL, 'i 端轴力 N')
  near(local[6]!, EXPECTED_AXIAL, 'j 端轴力 N')
  // 反力：两端轴向外力应平衡（±N）。
  near(reactionAt(caseResult.reactions!, 1, 0), -EXPECTED_AXIAL, '结点 1 轴向反力')
  near(reactionAt(caseResult.reactions!, 2, 0), EXPECTED_AXIAL, '结点 2 轴向反力')
  assert.ok(
    Math.abs(reactionAt(caseResult.reactions!, 1, 0) + reactionAt(caseResult.reactions!, 2, 0)) <
      1e-6,
    '两端轴向反力必须平衡',
  )
})

test('真机：一端轴向自由、一端强制 δ → 刚体平动 δ、端力 0', { skip: SKIP }, async () => {
  const model = modelWith(
    [
      // 结点 1 只约束横向 / 转动，轴向自由：整根杆可沿 X 刚体平动。
      { node: 1, fixed: 0b111110 },
      // 结点 2 也约束横向 / 转动，轴向由工况强制 δ。
      { node: 2, fixed: 0b111110 },
    ],
    [linearCase('刚体平动', [{ node: 2, values: [DELTA, 0, 0, 0, 0, 0] }])],
  )

  const result = await solverFor().solve(model).then(toLegacyResult)
  const caseResult = result.cases['刚体平动']!
  near(displacementAt(caseResult.displacements!, 1, 0), DELTA, '自由端位移 = δ')
  near(displacementAt(caseResult.displacements!, 2, 0), DELTA, '指定端位移 = δ')
  const local = endForcesOf(caseResult)
  near(local[0]!, 0, 'i 端轴力（无约束应变）')
  near(local[6]!, 0, 'j 端轴力（无约束应变）')
  near(reactionAt(caseResult.reactions!, 1, 0), 0, '自由端轴向反力 = 0')
  near(reactionAt(caseResult.reactions!, 2, 0), 0, '指定端轴向反力 = 0')
})

test('真机：两工况不同 δ → 各自内力不同；linear-add 组合按叠加', { skip: SKIP }, async () => {
  const base = modelWith(
    [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b111110 },
    ],
    [
      linearCase('δ=0.01', [{ node: 2, values: [0.01, 0, 0, 0, 0, 0] }]),
      linearCase('δ=0.02', [{ node: 2, values: [0.02, 0, 0, 0, 0, 0] }]),
    ],
  )
  const model: AnalysisModel = { ...base, combinations: [
    { name: '叠加', kind: 'linear-add', factors: { 'δ=0.01': 1, 'δ=0.02': 1 } },
  ] }

  const result = await solverFor().solve(model).then(toLegacyResult)
  const small = result.cases['δ=0.01']!
  const large = result.cases['δ=0.02']!
  const combined = result.cases['叠加']!
  near(-endForcesOf(small)[0]!, EXPECTED_AXIAL, 'δ=0.01 轴力')
  near(-endForcesOf(large)[0]!, 2 * EXPECTED_AXIAL, 'δ=0.02 轴力')
  near(displacementAt(small.displacements!, 2, 0), 0.01, 'δ=0.01 位移')
  near(displacementAt(large.displacements!, 2, 0), 0.02, 'δ=0.02 位移')
  near(displacementAt(combined.displacements!, 2, 0), 0.03, '组合位移 = 两者之和')
  near(-endForcesOf(combined)[0]!, 3 * EXPECTED_AXIAL, '组合轴力 = 两者之和')
})

test('真机：模型级沉降与工况强制位移同结点 → 工况值覆盖（不是相加）', { skip: SKIP }, async () => {
  const model = modelWith(
    [
      { node: 1, fixed: 0b111111 },
      // 模型级沉降 0.005 m；工况再指定 0.01 m：内核 setConstraint 覆盖。
      { node: 2, fixed: 0b111110, settlement: [0.005, 0, 0, 0, 0, 0] },
    ],
    [linearCase('覆盖', [{ node: 2, values: [0.01, 0, 0, 0, 0, 0] }])],
  )

  const result = await solverFor().solve(model).then(toLegacyResult)
  const caseResult = result.cases['覆盖']!
  near(displacementAt(caseResult.displacements!, 2, 0), 0.01, '工况值覆盖模型级 0.005')
  near(-endForcesOf(caseResult)[0]!, EXPECTED_AXIAL, '轴力对应 0.01 而不是 0.015')
})

test('真机：p-delta 支持按工况强制位移（同一线性单元装配）', { skip: SKIP }, async () => {
  const model = modelWith(
    [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b111110 },
    ],
    [nonlinearCase('P-Δ 强制位移', [{ node: 2, values: [DELTA, 0, 0, 0, 0, 0] }])],
  )

  const result = await solverFor().solve(model).then(toLegacyResult)
  const caseResult = result.cases['P-Δ 强制位移']!
  near(displacementAt(caseResult.displacements!, 2, 0), DELTA, 'p-delta 位移')
  near(-endForcesOf(caseResult)[0]!, EXPECTED_AXIAL, 'p-delta 轴力')
})

test('真机：非零弹簧 + 强制位移 / 模态 / 时程 / 弧长 / 阶段 → 显式拒绝', { skip: SKIP }, async () => {
  const solver = solverFor()

  // 弹簧冲突：在 setConstraint 之前给可读原因（不是内核 INVALID_MODEL）。
  const springModel = modelWith(
    [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b111110, springs: [1e6, 0, 0, 0, 0, 0] },
    ],
    [linearCase('弹簧冲突', [{ node: 2, values: [DELTA, 0, 0, 0, 0, 0] }])],
  )
  await assert.rejects(() => solver.solve(springModel), /同时挂着弹簧/)

  // 不支持的分析类型：入口守卫在 preflight（加载内核）之前就拒绝。
  for (const makeCase of [
    () =>
      ({
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 3, massSource: 'dead', method: 'eigen' },
        prescribedDisplacements: [{ node: 2, values: [DELTA, 0, 0, 0, 0, 0] }],
      }) as AnalysisCase,
    () =>
      ({
        name: '时程',
        type: 'time-history',
        spec: { type: 'time-history', linearity: 'linear', method: 'direct', dt: 0.01, steps: 10 },
        prescribedDisplacements: [{ node: 2, values: [DELTA, 0, 0, 0, 0, 0] }],
      }) as AnalysisCase,
    () =>
      ({
        name: '弧长',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-6,
          maxIterations: 20,
          loadApplication: 'full',
          solution: 'arc-length',
        },
        prescribedDisplacements: [{ node: 2, values: [DELTA, 0, 0, 0, 0, 0] }],
      }) as AnalysisCase,
  ]) {
    const model = modelWith([{ node: 1, fixed: 0b111111 }], [makeCase()])
    await assert.rejects(
      () => solver.solveCase(model, model.cases![0]!.name),
      /不支持按工况的强制节点位移/,
    )
  }

  // 施工阶段：在构造任何阶段模型之前拒绝。
  const stagedModel = modelWith(
    [{ node: 1, fixed: 0b111111 }],
    [
      {
        name: '阶段工况',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 1,
          tolerance: 1e-6,
          maxIterations: 10,
          loadApplication: 'full',
        },
        prescribedDisplacements: [{ node: 2, values: [DELTA, 0, 0, 0, 0, 0] }],
      },
    ],
  )
  await assert.rejects(
    () =>
      solver.solveStaged({
        model: stagedModel,
        stages: [{ name: '阶段 1', model: stagedModel }],
      }),
    /不支持按工况的强制节点位移/,
  )
})
