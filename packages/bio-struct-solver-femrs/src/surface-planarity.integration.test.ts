/**
 * 面平面度边界的**真机内核**验收（P287）。
 *
 * 判据与阈值必须与 `@building-in-one/bio-struct-analysis` 的 `surface-quality.ts` 一致：
 *  - `|e1·e3| ≤ 1e-9`：纯板 / 纯膜可以进内核；
 *  - `|e1·e3| > 1e-9`：内核 `addPlate4` 直接报 `INCLINED_SURFACE_NOT_SUPPORTED`；
 *  - 完整壳（`shell4`）不受平面度约束：任何翘曲都按投影计算。
 *
 * 这里绕过适配层，**直接调 wasm 内核**：适配层会先用 IR 校验（同一判据）拦一道，
 * 只测适配层就证明不了"内核阈值也是 1e-9"。同一文件再补一条适配层用例，
 * 证明边界错误会以可操作消息提前暴露、且翘曲壳仍能求解。
 *
 * 没有 femrs 产物时**跳过**（与既有集成测试同一约定）；设了 `FEMRS_MODULE`
 * 却找不到时直接失败。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { AnalysisModel } from '@building-in-one/bio-struct-analysis'

import type { FemrsModule } from './module.ts'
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

/**
 * 直接调内核：1 m 方板第 4 个角点抬起 `height` 米（`|e1·e3| = height/2`）。
 * 四个结点全固定，只验证**装配期几何判定**与求解不崩，不关心数值。
 */
function kernelSolve(module: FemrsModule, type: 'plate4' | 'shell4', height: number): void {
  const points: readonly (readonly [number, number, number])[] = [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
    [0, 1, height],
  ]
  const model = new module.FemModel(6)
  points.forEach((point, index) => model.addNode(index + 1, point[0], point[1], point[2]))
  points.forEach((_, index) => model.fixNode(index + 1, [0, 1, 2, 3, 4, 5]))
  if (type === 'plate4') {
    model.addPlate4(1, [1, 2, 3, 4], 3e10, 0.2, 0.2, 7850, 0)
  } else {
    model.addShell4(1, [1, 2, 3, 4], 3e10, 0.2, 0.2, 7850, 0)
  }
  const result = model.solveStatic()
  assert.equal(result.displacements.length, 24, '求解必须返回 4 结点 × 6 自由度')
}

test(
  '真机内核：plate4 在 4e-10 / 6e-10 / 恰好 1e-9 通过，1.1e-9 报 INCLINED_SURFACE_NOT_SUPPORTED',
  { skip: SKIP },
  async () => {
    const module = await createNodeLoader({ modulePath: FEMRS_PATH! })()
    for (const height of [8e-10, 1.2e-9, 2e-9]) {
      assert.doesNotThrow(
        () => kernelSolve(module, 'plate4', height),
        `|e1·e3| = ${height / 2} 在内核 1e-9 以内，必须可装配`,
      )
    }
    assert.throws(
      () => kernelSolve(module, 'plate4', 2.2e-9),
      /INCLINED_SURFACE_NOT_SUPPORTED/,
      '|e1·e3| = 1.1e-9 > 1e-9：内核必须拒绝，与派生 / IR 校验同界',
    )
  },
)

test(
  '真机内核：shell4 仍允许投影——1.1e-9 与 0.5 m 级翘曲都能求解',
  { skip: SKIP },
  async () => {
    const module = await createNodeLoader({ modulePath: FEMRS_PATH! })()
    for (const height of [2.2e-9, 0.5]) {
      assert.doesNotThrow(
        () => kernelSolve(module, 'shell4', height),
        '完整壳把翘曲投影到自己的局部平面，既有近似面仍可求解',
      )
    }
  },
)

/** 四结点全固定的单面分析模型（走适配层入口）。 */
function singleQuadModel(type: 'plate4' | 'shell4', height: number): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
      { id: 3, coords: [1, 1, 0] },
      { id: 4, coords: [0, 1, height] },
    ],
    elements: [
      {
        id: 1,
        type,
        nodes: [1, 2, 3, 4],
        props: { E: 3e10, nu: 0.2, thickness: 0.2, density: 7850 },
      },
    ],
    restraints: [1, 2, 3, 4].map((node) => ({ node, fixed: 0b111111 })),
    cases: [{ name: '恒载', type: 'linear-static', spec: { type: 'linear-static' } }],
  }
}

test(
  '适配层：1.1e-9 纯板在进内核前就被 IR 校验拒绝；翘曲壳照常求解',
  { skip: SKIP },
  async () => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    await assert.rejects(
      () => solver.solve(singleQuadModel('plate4', 2.2e-9)),
      /surface-warped-unsupported[\s\S]*INCLINED_SURFACE_NOT_SUPPORTED/,
      '适配层的预检与内核同判据，错误要能直接指到几何',
    )
    const shell = await solver.solve(singleQuadModel('shell4', 2.2e-9))
    assert.ok(shell.cases['恒载'], '翘曲壳必须在全固定支座下正常返回')
  },
)
