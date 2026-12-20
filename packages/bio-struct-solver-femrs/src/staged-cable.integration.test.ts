import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { staticResultOf } from '@building-in-one/bio-struct-analysis'
import type { AnalysisCase, AnalysisModel } from '@building-in-one/bio-struct-analysis'

import { createNodeLoader } from './node-loader.ts'
import { FemrsSolver } from './solver.ts'

/**
 * 悬链线索（`cable`）的施工阶段真机接线。
 *
 * 验证的是**适配层 + 内核**的边界：
 * 1. 阶段 0 只有第一根索，阶段 1 新增第二根索；阶段 0 与一次性非线性静力
 *    结果一致，阶段 1 内核正常接受 CatenaryCable；
 * 2. 阶段工况的 `gravity` 经 `beginStage` 变成索的恒定自重死荷载；
 * 3. 索的全局线荷载经 `setCatenaryDistributedLoad` 写入阶段模型。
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

const E = 2.0e11
const AREA = 1.2e-3
const RHO_DEFAULT = 0
const GRAV_DEFAULT = 9.80665
const NONLINEAR_SPEC = {
  type: 'nonlinear-static',
  numSteps: 20,
  tolerance: 1e-11,
  maxIterations: 80,
  loadApplication: 'full',
} as const

function solver(): FemrsSolver {
  if (FEMRS_PATH === undefined) throw new Error('未找到 femrs 产物')
  return new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH }) })
}

function cableCase(name: string, extra: Partial<AnalysisCase> = {}): AnalysisCase {
  return {
    name,
    type: 'nonlinear-static',
    spec: NONLINEAR_SPEC,
    ...extra,
  } as AnalysisCase
}

function cableProps(overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return { E, A: AREA, ...overrides }
}

function assertRel(actual: number, expected: number, tol: number, what: string): void {
  const scale = Math.abs(expected) > 0 ? Math.abs(expected) : 1
  assert.ok(
    Math.abs(actual - expected) / scale <= tol,
    `${what}: 实际 ${actual}，期望 ${expected}`,
  )
}

function sumDof(values: ArrayLike<number>, dofs: number, comp: number, offset = 0): number {
  let sum = 0
  const nodes = Math.floor(values.length / dofs)
  for (let node = 0; node < nodes; node++) sum += values[offset + node * dofs + comp] ?? 0
  return sum
}

test('施工阶段 cable：阶段 0 与一次性非线性一致；阶段 1 新增索可求解', { skip: SKIP }, async () => {
  const base = {
    dofs: 3,
    nodes: [
      { id: 1, coords: [0, 0, 0] as const },
      { id: 2, coords: [5, 0, 0] as const },
      { id: 3, coords: [10, 0, 0] as const },
    ],
    restraints: [
      { node: 1, fixed: 0b111 },
      { node: 3, fixed: 0b111 },
    ],
  }
  const element1 = { id: 1, type: 'cable', nodes: [1, 2] as const, props: cableProps({ density: RHO_DEFAULT }) }
  // 第二根索带预张（ε0 = −0.1%）：阶段 1 以「实际安装弦长」为无应力基准重算
  // 长度后仍保持预张，才会真实改变节点 2 的平衡位置。
  const element2 = {
    id: 2,
    type: 'cable',
    nodes: [2, 3] as const,
    props: cableProps({ density: RHO_DEFAULT, prestrain: -0.001 }),
  }
  const full: AnalysisModel = {
    ...base,
    elements: [element1, element2],
    cases: [cableCase('全套')],
  }
  const stage0: AnalysisModel = {
    ...base,
    elements: [element1],
    cases: [cableCase('阶段 1', { forces: [{ node: 2, dof: 2, value: -2_000 }] })],
  }
  const stage1: AnalysisModel = {
    ...base,
    elements: [element1, element2],
    cases: [cableCase('阶段 2')],
  }

  const femrs = solver()
  const staged = await femrs.solveStaged({
    model: full,
    stages: [
      { name: '阶段 1', model: stage0 },
      { name: '阶段 2', model: stage1 },
    ],
  })
  assert.equal(staged.converged, true)
  const first = staged.stages[0]
  const second = staged.stages[1]
  assert.ok(first !== undefined && second !== undefined)
  assert.equal(first.displacements.length, 3 * base.dofs)
  assert.equal(second.displacements.length, 3 * base.dofs)
  assert.deepEqual([...first.activated], [1])
  assert.deepEqual([...second.activated], [2])

  const oneShot = staticResultOf((await femrs.solve(stage0)).cases['阶段 1'])
  assert.ok(oneShot?.displacements !== undefined)
  for (let i = 0; i < first.displacements.length; i++) {
    assertRel(first.displacements[i]!, oneShot.displacements[i]!, 1e-8, `阶段 0 位移[${i}]`)
  }
  // 阶段 1 新增了一根索；如果它真的按安装构形加入，节点 2 的位置应发生变化。
  assert.notEqual(
    second.displacements[1 * base.dofs + 2],
    first.displacements[1 * base.dofs + 2],
    '阶段 1 新增索应改变节点 2 的竖向位移',
  )
})

test('施工阶段 cable：重力经 beginStage 转成索的恒定自重', { skip: SKIP }, async () => {
  const span = 10
  const base = {
    dofs: 3,
    nodes: [
      { id: 1, coords: [0, 0, 0] as const },
      { id: 2, coords: [span, 0, 0] as const },
      { id: 3, coords: [0, 20, 0] as const },
      { id: 4, coords: [span, 20, 0] as const },
    ],
    restraints: [
      { node: 1, fixed: 0b111 },
      { node: 2, fixed: 0b111 },
      { node: 3, fixed: 0b111 },
      { node: 4, fixed: 0b111 },
    ],
  }
  const element1 = { id: 1, type: 'cable', nodes: [1, 2] as const, props: cableProps({ density: 7_850 }) }
  const element2 = { id: 2, type: 'cable', nodes: [3, 4] as const, props: cableProps({ density: 7_850 }) }
  const full: AnalysisModel = {
    ...base,
    elements: [element1, element2],
    cases: [cableCase('全套')],
  }
  const stage0: AnalysisModel = {
    ...base,
    elements: [element1],
    cases: [cableCase('阶段 1', { gravity: 1 })],
  }
  const stage1: AnalysisModel = {
    ...base,
    elements: [element1, element2],
    cases: [cableCase('阶段 2', { gravity: 1 })],
  }
  const staged = await solver().solveStaged({
    model: full,
    stages: [
      { name: '阶段 1', model: stage0 },
      { name: '阶段 2', model: stage1 },
    ],
  })
  assert.equal(staged.converged, true)
  const first = staged.stages[0]
  const second = staged.stages[1]
  assert.ok(first?.reactions !== undefined && second?.reactions !== undefined)
  const weight = 7_850 * AREA * span * GRAV_DEFAULT
  assertRel(sumDof(first.reactions, base.dofs, 2), weight, 1e-8, '阶段 1 索自重反力')
  assertRel(sumDof(second.reactions, base.dofs, 2), 2 * weight, 1e-8, '阶段 2 索自重反力')
})

test('施工阶段 cable：全局线荷载写入阶段悬链线索', { skip: SKIP }, async () => {
  const span = 10
  const q = 1_000
  const base = {
    dofs: 3,
    nodes: [
      { id: 1, coords: [0, 0, 0] as const },
      { id: 2, coords: [span, 0, 0] as const },
    ],
    restraints: [
      { node: 1, fixed: 0b111 },
      { node: 2, fixed: 0b111 },
    ],
  }
  const element = { id: 1, type: 'cable', nodes: [1, 2] as const, props: cableProps({ density: 0 }) }
  const loadedCase = cableCase('阶段 1', { elementLoads: [{ element: 1, components: [0, 0, -q] }] })
  const model: AnalysisModel = {
    ...base,
    elements: [element],
    cases: [cableCase('全套', { elementLoads: [{ element: 1, components: [0, 0, -q] }] })],
  }
  const stage: AnalysisModel = { ...base, elements: [element], cases: [loadedCase] }
  const staged = await solver().solveStaged({
    model,
    stages: [{ name: '阶段 1', model: stage }],
  })
  assert.equal(staged.converged, true)
  const reactions = staged.stages[0]?.reactions
  assert.ok(reactions !== undefined)
  assertRel(sumDof(reactions, base.dofs, 2), q * span, 1e-8, '线荷载总反力')
})
