import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { StructModelStore } from '@zhuoju36/bio-struct-model'
import type { StructModel } from '@zhuoju36/bio-struct-model'

import { createNodeLoader } from './node-loader.ts'
import { FemrsSolver } from './solver.ts'

/**
 * femrs WASM 产物的路径。
 *
 * 它是 femrs 的**构建产物**（不入库），因此这里探测多个位置；
 * 找不到就**跳过**集成测试，而不是让整套测试失败——
 * 单元测试用替身模块已覆盖适配层逻辑，这里验证的是与真实内核的联调。
 */
const HERE = dirname(fileURLToPath(import.meta.url))
const CANDIDATES = [
  resolve(HERE, '../../../../femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(HERE, '../../../../../femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), 'femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../femrs/crates/fem-wasm/pkg/femrs.js'),
]

const FEMRS_PATH = CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP = FEMRS_PATH === undefined
  ? '未找到 femrs 的 WASM 产物（先在其仓库执行 wasm-pack build --target nodejs）'
  : false

/** 悬臂梁：6 m 长，端部竖向集中力 1000 N。 */
function cantilever(): StructModel {
  return {
    name: '悬臂梁',
    members: [
      {
        id: 1,
        kind: 'beam',
        section: '300x600',
        material: 'C30',
        props: { E: 3.0e10 },
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
    ],
  }
}

test('集成：悬臂梁端部挠度与解析解一致（δ = FL³/3EI）', { skip: SKIP }, async () => {
  const store = new StructModelStore(cantilever())
  const derived = store.derive()

  // 补上约束与荷载（最小可用模型）
  const model = {
    ...derived.model,
    restraints: [{ node: 1, fixed: 0b111111 }],
    loadCases: [
      {
        name: '端部荷载',
        forces: [{ node: 2, dof: 2, value: -1000 }],
      },
    ],
  }

  const solver = new FemrsSolver({
    load: createNodeLoader({ modulePath: FEMRS_PATH! }),
    derivationFingerprint: derived.fingerprint,
  })

  const result = await solver.solve(model)
  const caseResult = result.cases['端部荷载']!
  assert.ok(caseResult.displacements, '应有位移结果')

  // 解析解：δ = F·L³ / (3·E·I)
  //   F = 1000 N, L = 6 m, E = 3.0e10 Pa
  //   强轴 I = b·h³/12 = 0.3 × 0.6³ / 12 = 5.4e-3 m⁴
  const I = (0.3 * 0.6 ** 3) / 12
  const analytic = -(1000 * 6 ** 3) / (3 * 3.0e10 * I)

  // 结点 2 的第 2 自由度（竖向，z 平动）：
  // femrs 的位移数组按结点依次排列，每结点 dofs 个
  const dofs = derived.model.dofs
  const index = (2 - 1) * dofs + 2 // 结点编号从 1 开始
  const computed = caseResult.displacements![index]!

  const relativeError = Math.abs((computed - analytic) / analytic)
  assert.ok(
    relativeError < 1e-9,
    `相对误差 ${relativeError.toExponential(3)} 超限：计算 ${computed} vs 解析 ${analytic}`,
  )
})

test('集成：结果带真实内核版本', { skip: SKIP }, async () => {
  const store = new StructModelStore(cantilever())
  const derived = store.derive()
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })

  const result = await solver.solve({
    ...derived.model,
    restraints: [{ node: 1, fixed: 0b111111 }],
    loadCases: [{ name: '空', forces: [] }],
  })

  assert.equal(result.provenance.solverId, 'femrs')
  assert.match(result.provenance.solverVersion, /^\d+\.\d+\.\d+/)
  assert.equal(result.provenance.derivationFingerprint ?? undefined, undefined)
})
