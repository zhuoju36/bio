/**
 * **求解器插件入口转发真机验收**：`solveCase` / `solveChain`。
 *
 * 背景（P321）：`FemrsSolverPlugin` 曾经只转发 `solve` / `solveStaged`，
 * 漏了 `solveCase` / `solveChain`。注册进 `ctx.structSolvers` 的是插件实例，
 * 编排层（`runAnalysis`）只认实例上声明的方法——漏转发时真实装配下
 * 单工况会以 `case-solver-capability-missing` 失败、续算链会
 * `continuation-unsupported`；而所有直接 `new FemrsSolver(...)` 的测试仍会通过，
 * 恰好绕过插件层。本文件按**真实 cordis 装配 + 真实 femrs WASM** 钉住这两个入口。
 *
 * 找不到 WASM 产物时跳过（与其它真机测试同一口径）；`FEMRS_MODULE` 显式给了
 * 却找不到时失败，不是跳过。
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { Context } from 'cordis'

import { StructSolverRegistryImpl, staticResultOf } from '@building-in-one/bio-struct-analysis'
import type { AnalysisCase, AnalysisModel, CaseOutcome } from '@building-in-one/bio-struct-analysis'
import { FemrsSolverPlugin } from '@building-in-one/bio-struct-solver-femrs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ENV_MODULE = process.env['FEMRS_MODULE']
const ENV_MODULE_PATH =
  ENV_MODULE === undefined || ENV_MODULE === '' ? undefined : resolve(process.cwd(), ENV_MODULE)
if (ENV_MODULE_PATH !== undefined && !existsSync(ENV_MODULE_PATH)) {
  throw new Error(`FEMRS_MODULE 指向的 femrs 产物不存在: ${ENV_MODULE_PATH}`)
}
const CANDIDATES = [
  ...(ENV_MODULE_PATH === undefined ? [] : [ENV_MODULE_PATH]),
  resolve(HERE, '../../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), 'fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../fem-rs/crates/fem-wasm/pkg/femrs.js'),
]
const FEMRS_PATH = CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP =
  FEMRS_PATH === undefined
    ? '未找到 femrs 的 WASM 产物（先在其仓库执行 wasm-pack build --target nodejs，或设 FEMRS_MODULE）'
    : false

const LINEAR_SPEC = { type: 'linear-static' } as const

/** 悬臂：1 固定、2 自由端；A 加 10 kN、B 在 A 末态上再加 10 kN、C 一次加 20 kN。 */
function cantileverModel(): AnalysisModel {
  const cases: readonly AnalysisCase[] = [
    {
      name: 'A',
      type: 'linear-static',
      spec: LINEAR_SPEC,
      forces: [{ node: 2, dof: 2, value: -10_000 }],
    },
    {
      name: 'B',
      type: 'linear-static',
      spec: LINEAR_SPEC,
      continuesFrom: 'A',
      forces: [{ node: 2, dof: 2, value: -10_000 }],
    },
    {
      name: 'C',
      type: 'linear-static',
      spec: LINEAR_SPEC,
      forces: [{ node: 2, dof: 2, value: -20_000 }],
    },
  ]
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [4, 0, 0] },
    ],
    elements: [
      {
        id: 1,
        type: 'frame3d',
        nodes: [1, 2],
        props: { E: 2.06e11, b: 0.3, h: 0.6, bDir: [0, 1, 0], hDir: [0, 0, 1] },
      },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases,
  }
}

interface Assembly {
  readonly scope: { dispose(): Promise<void> }
  readonly solver: {
    solveCase(model: AnalysisModel, caseName: string): Promise<CaseOutcome>
    solveChain(input: { model: AnalysisModel; caseNames: readonly string[] }): Promise<{
      readonly cases: Readonly<Record<string, CaseOutcome>>
      readonly failure?: { readonly message: string }
    }>
  }
}

async function assemble(): Promise<Assembly> {
  if (FEMRS_PATH === undefined) throw new Error('未找到 femrs 产物')
  const ctx = new Context()
  const registry = new StructSolverRegistryImpl()
  ctx.provide('structSolvers', registry)
  const scope = await ctx.plugin(FemrsSolverPlugin, { femrsModule: FEMRS_PATH })
  const solver = registry.get('femrs')
  assert.ok(solver !== undefined, '插件应把自身登记为 femrs 求解器')
  return { scope, solver: solver as unknown as Assembly['solver'] }
}

/** 从工况结果里取静力结果；不是静力类就失败。 */
function staticOf(outcome: CaseOutcome | undefined) {
  const result = staticResultOf(outcome)
  assert.ok(result !== undefined, '工况必须产出静力类结果')
  return result
}

/** 某结点某分量的位移（完整模型布局）。 */
function nodeComponent(
  values: Float64Array | undefined,
  model: AnalysisModel,
  nodeId: number,
  component: number,
): number {
  assert.ok(values !== undefined, '结果必须带位移数组')
  const index = model.nodes.findIndex((node) => node.id === nodeId)
  assert.ok(index >= 0, `模型里没有结点 ${nodeId}`)
  return values[index * model.dofs + component] ?? 0
}

test('插件真机：登记实例声明 solveCase / solveChain（漏转发回归）', { skip: SKIP }, async () => {
  const { solver, scope } = await assemble()
  try {
    assert.equal(typeof solver.solveCase, 'function', '插件必须实现 solveCase')
    assert.equal(typeof solver.solveChain, 'function', '插件必须实现 solveChain')
  } finally {
    await scope.dispose()
  }
})

test('插件真机：solveCase 单工况入口算出悬臂端部挠度与反力', { skip: SKIP }, async () => {
  const { solver, scope } = await assemble()
  try {
    const model = cantileverModel()
    const outcome = await solver.solveCase(model, 'A')
    const result = staticOf(outcome)
    // 端部竖向集中力 10 kN，L=4 m：Timoshenko 悬臂
    // δ = PL³/(3EI) + PL/(G·As)，矩形 As=5/6·A、G=E/(2(1+ν))、ν=0.3。
    const E = 2.06e11
    const I = (0.3 * 0.6 ** 3) / 12
    const G = E / (2 * (1 + 0.3))
    const As = (5 / 6) * (0.3 * 0.6)
    const expected = (-10_000 * 4 ** 3) / (3 * E * I) + (-10_000 * 4) / (G * As)
    const actual = nodeComponent(result.displacements, model, 2, 2)
    // 内核用同一 Timoshenko 闭式；留 0.5% 相对容差覆盖数值求解误差。
    assert.ok(
      Math.abs(actual - expected) / Math.abs(expected) < 0.005,
      `端部挠度 ${actual} vs ${expected}`,
    )
    // 反力：Z 向 +10 kN（支座对结构）。
    assert.ok(
      Math.abs((result.reactions?.[2] ?? 0) - 10_000) < 1e-6,
      `Z 反力 = ${String(result.reactions?.[2])}`,
    )
  } finally {
    await scope.dispose()
  }
})

test('插件真机：solveChain 续算链 A→B 与一次性 C(100%) 的位移逐位一致', { skip: SKIP }, async () => {
  const { solver, scope } = await assemble()
  try {
    const model = cantileverModel()
    const chain = await solver.solveChain({ model, caseNames: ['A', 'B'] })
    assert.equal(chain.failure, undefined, '线性链不该有失败步')
    const b = staticOf(chain.cases['B'])
    const c = staticOf(await solver.solveCase(model, 'C'))
    const a = staticOf(chain.cases['A'])
    assert.ok(b.displacements !== undefined && c.displacements !== undefined, '两边都要有位移')
    assert.equal(b.displacements.length, c.displacements.length)
    for (let index = 0; index < b.displacements.length; index++) {
      assert.ok(
        Object.is(b.displacements[index], c.displacements[index]),
        `位移[${index}]：${String(b.displacements[index])} vs ${String(c.displacements[index])}`,
      )
    }
    // 链是累积的：B 的端部挠度应约为 A 的两倍。
    const ua = Math.abs(nodeComponent(a.displacements, model, 2, 2))
    const ub = Math.abs(nodeComponent(b.displacements, model, 2, 2))
    assert.ok(ub > 1.9 * ua && ub < 2.1 * ua, `A=${ua}、B=${ub}`)
  } finally {
    await scope.dispose()
  }
})

test('插件真机：solveCase 对带 continuesFrom 的工况显式拒绝（绝不从零算）', { skip: SKIP }, async () => {
  const { solver, scope } = await assemble()
  try {
    await assert.rejects(
      () => solver.solveCase(cantileverModel(), 'B'),
      (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.match(error.message, /continuesFrom/)
        assert.match(error.message, /solveChain/)
        return true
      },
    )
  } finally {
    await scope.dispose()
  }
})

test('插件真机：solveCase 对不存在的工况给可操作错误', { skip: SKIP }, async () => {
  const { solver, scope } = await assemble()
  try {
    await assert.rejects(
      () => solver.solveCase(cantileverModel(), '不存在'),
      /模型中没有工况/,
    )
  } finally {
    await scope.dispose()
  }
})
