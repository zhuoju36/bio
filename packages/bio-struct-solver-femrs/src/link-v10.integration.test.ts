/**
 * v10 Link 能力套件真机集成（fem-rs 0.4.0）。
 *
 * 覆盖 Bio IR → 适配层 → 内核的完整调用链：
 *  - `LinkEx` 显式局部轴（零长双身份节点）；
 *  - `fixed` 方向通过内核 MPC 约束；
 *  - 非线性 Link（`plastic-wen`）走非线性静力；
 *  - 非线性 Link + `time-history linearity='nonlinear'` 走 HHT-α 积分入口。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { AnalysisModel } from '@building-in-one/bio-struct-analysis'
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

function solver(): FemrsSolver {
  return new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
}

const ZERO6 = { c1: 0, c2: 0, c3: 0, c4: 0, c5: 0, c6: 0 } as const

test(
  '真机 v10：LinkEx 显式局部轴（零长双身份节点）→ ux = F/k',
  { skip: SKIP },
  async () => {
    const model: AnalysisModel = {
      dofs: 6,
      nodes: [
        { id: 1, coords: [0, 0, 0] },
        { id: 2, coords: [0, 0, 0] },
      ],
      elements: [
        {
          id: 1,
          type: 'link',
          nodes: [1, 2],
          props: {
            k1: 1000,
            k2: 0,
            k3: 0,
            k4: 0,
            k5: 0,
            k6: 0,
            ...ZERO6,
            axes: [
              [1, 0, 0],
              [0, 1, 0],
              [0, 0, 1],
            ],
          },
        },
      ],
      restraints: [
        { node: 1, fixed: 63 },
        { node: 2, fixed: 62 },
      ],
      cases: [
        {
          name: 'F',
          type: 'linear-static',
          spec: { type: 'linear-static' },
          forces: [{ node: 2, dof: 0, value: 10 }],
        },
      ],
    }
    const outcome = await solver().solveCase(model, 'F')
    const stat = staticResultOf(outcome)
    assert.ok(stat !== undefined)
    const displacements = stat.displacements
    assert.ok(displacements !== undefined)
    assert.ok(Math.abs(displacements[6]! - 0.01) < 1e-12, `ux 应为 0.01，实际 ${displacements[6]}`)
  },
)

test(
  '真机 v10：LinkEx fixed 方向通过 MPC 约束，相对位移为 0',
  { skip: SKIP },
  async () => {
    const model: AnalysisModel = {
      dofs: 6,
      nodes: [
        { id: 1, coords: [0, 0, 0] },
        { id: 2, coords: [0, 0, 0] },
      ],
      elements: [
        {
          id: 1,
          type: 'link',
          nodes: [1, 2],
          props: {
            k1: 0,
            k2: 0,
            k3: 0,
            k4: 0,
            k5: 0,
            k6: 0,
            ...ZERO6,
            fixed: [true, false, false, false, false, false],
          },
        },
      ],
      restraints: [
        { node: 1, fixed: 63 },
        { node: 2, fixed: 62 },
      ],
      cases: [
        {
          name: 'F',
          type: 'linear-static',
          spec: { type: 'linear-static' },
          forces: [{ node: 2, dof: 0, value: 10 }],
        },
      ],
    }
    const outcome = await solver().solveCase(model, 'F')
    const stat = staticResultOf(outcome)
    assert.ok(stat !== undefined)
    const displacements = stat.displacements
    assert.ok(displacements !== undefined)
    assert.equal(displacements[6], 0, 'fixed U1 应使 u2x − u1x = 0')
  },
)

test(
  '真机 v10：非线性 Link plastic-wen 走非线性静力，位移进入屈服后',
  { skip: SKIP },
  async () => {
    const directions = {
      U1: {
        effectiveStiffness: 1000,
        effectiveDamping: 0,
        nonlinear: true,
        stiffness: 1000,
        yieldStrength: 10,
        postYieldStiffnessRatio: 0.1,
        yieldExponent: 1,
      },
    }
    const model: AnalysisModel = {
      dofs: 6,
      nodes: [
        { id: 1, coords: [0, 0, 0] },
        { id: 2, coords: [1, 0, 0] },
      ],
      elements: [
        {
          id: 1,
          type: 'link',
          nodes: [1, 2],
          props: {
            k1: 1000,
            k2: 0,
            k3: 0,
            k4: 0,
            k5: 0,
            k6: 0,
            ...ZERO6,
            linkPropertyId: 'lp1',
            linkPropertyType: 'plastic-wen',
            directions,
          },
        },
      ],
      restraints: [
        { node: 1, fixed: 63 },
        { node: 2, fixed: 62 },
      ],
      cases: [
        {
          name: 'F',
          type: 'nonlinear-static',
          spec: {
            type: 'nonlinear-static',
            numSteps: 10,
            tolerance: 1e-8,
            maxIterations: 50,
            loadApplication: 'full',
          },
          forces: [{ node: 2, dof: 0, value: 15 }],
        },
      ],
    }
    const outcome = await solver().solveCase(model, 'F')
    assert.equal(outcome.kind, 'nonlinear')
    const stat = staticResultOf(outcome)
    assert.ok(stat !== undefined)
    const displacements = stat.displacements
    assert.ok(displacements !== undefined)
    const ux = displacements[6]!
    assert.ok(ux > 0.01, `进入屈服后应大于弹性位移 0.01，实际 ${ux}`)
    assert.ok(Math.abs(ux - 0.060952) < 0.002, `Wen 15N 位移约 0.061，实际 ${ux}`)
  },
)

test(
  '真机 v10：非线性 Link + time-history linearity=nonlinear 走 HHT-α 积分入口',
  { skip: SKIP },
  async () => {
    const directions = {
      U1: {
        effectiveStiffness: 1000,
        effectiveDamping: 0,
        nonlinear: true,
        stiffness: 1000,
        curve: [
          { displacement: 0, force: 0 },
          { displacement: 0.01, force: 10 },
        ],
      },
    }
    const model: AnalysisModel = {
      dofs: 6,
      nodes: [
        { id: 1, coords: [0, 0, 0] },
        { id: 2, coords: [1, 0, 0] },
      ],
      elements: [
        {
          id: 1,
          type: 'link',
          nodes: [1, 2],
          props: {
            k1: 1000,
            k2: 0,
            k3: 0,
            k4: 0,
            k5: 0,
            k6: 0,
            ...ZERO6,
            mass: 1,
            linkPropertyId: 'lp2',
            linkPropertyType: 'multi-linear-elastic',
            directions,
          },
        },
      ],
      restraints: [
        { node: 1, fixed: 63 },
        { node: 2, fixed: 62 },
      ],
      cases: [
        {
          name: 'TH',
          type: 'time-history',
          spec: {
            type: 'time-history',
            linearity: 'nonlinear',
            method: 'direct',
            dt: 0.01,
            steps: 5,
          },
          timeSeries: [{ node: 2, dof: 0, kind: 'const', a: 10 }],
        },
      ],
    }
    const outcome = await solver().solveCase(model, 'TH')
    assert.equal(outcome.kind, 'time-history')
    assert.ok(outcome.kind === 'time-history' && outcome.timeHistory !== undefined, '应返回 timeHistory 结果')
  },
)
