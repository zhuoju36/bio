import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { caseResultOf } from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'
import type { StructModel } from '@building-in-one/bio-struct-model'
import { createNodeLoader, FemrsSolver } from '@building-in-one/bio-struct-solver-femrs'

/**
 * 端到端：门式刚架的柱改用 **T 形**截面（只给 params，特性由形状公式算），
 * 经派生 + 真机 femrs 内核解出结果。
 *
 * 这条用例同时验证三件事：
 *  1. 库/文档里没有写死的 `properties` 时，派生能按形状公式给出 A/Iu/Iv/J；
 *  2. 这些 props 能被求解器适配层接受（不再有 `shape === 'rect'` 的硬编码）；
 *  3. 真机内核能解出有限、量级合理的结果（位移 + 反力平衡）。
 *
 * femrs 的 WASM 产物是构建物、不入库，找不到就**跳过**（与
 * `bio-struct-solver-femrs` 的集成测试同一策略）；显式设了 `FEMRS_MODULE`
 * 却找不到时直接失败——"我明明指定了模块"变成没有测试是最糟的结果。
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

/** 柱：T 形（bf=250、tf=20、h=400、tw=12）。梁：H 型钢（h=400、b=200、tw=8、tf=13）。 */
const TEE_PARAMS = { bf: 0.25, tf: 0.02, h: 0.4, tw: 0.012 }
const H_PARAMS = { h: 0.4, b: 0.2, tw: 0.008, tf: 0.013 }

/** 跨度 6 m、柱高 4 m 的门式刚架；柱脚固定，梁顶受竖向结点荷载。 */
function portalFrame(): StructModel {
  return {
    name: '门式刚架（T 形柱）',
    frameSections: [
      // v8：几何在 parts 里，材料由 part 的 materialId 引用。
      {
        id: 'sec-1',
        name: '柱 T250×400',
        family: 'frame',
        kind: 'uniform',
        parts: [
          {
            id: 'part-1',
            role: 'steel',
            materialId: 'mat-1',
            shape: 'tee',
            height: TEE_PARAMS.h,
            flangeWidth: TEE_PARAMS.bf,
            webThickness: TEE_PARAMS.tw,
            flangeThickness: TEE_PARAMS.tf,
          },
        ],
      },
      {
        id: 'sec-2',
        name: '梁 H400×200',
        family: 'frame',
        kind: 'uniform',
        parts: [
          {
            id: 'part-1',
            role: 'steel',
            materialId: 'mat-1',
            shape: 'I',
            height: H_PARAMS.h,
            flangeWidth: H_PARAMS.b,
            webThickness: H_PARAMS.tw,
            flangeThickness: H_PARAMS.tf,
            bottomFlangeWidth: H_PARAMS.b,
            bottomFlangeThickness: H_PARAMS.tf,
          },
        ],
      },
    ],
    surfaceSections: [],
    materials: [
      {
        id: 'mat-1',
        name: 'Q355',
        kind: 'steel',
        grade: 'Q355',
        elastic: { E: 2.06e8, nu: 0.3, density: 78.5 },
      },
    ],
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: 'sec-1',
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        sectionId: 'sec-1',
        points: [
          [6, 0, 0],
          [6, 0, 4],
        ],
      },
      {
        id: 3,
        kind: 'frame',
        sectionId: 'sec-2',
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
    ],
    supports: [
      { id: 4, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
      { id: 5, target: { kind: 'member-end', member: 2, end: 'i' }, preset: 'fixed' },
    ],
    patterns: [
      {
        id: 6,
        name: '梁端竖向荷载',
        kind: 'dead',
        // 不做自重（内核按 density 施重会叠加进来，干扰反力平衡的干净断言）。
        selfWeightMultiplier: 0,
        loads: [{ kind: 'nodal', member: 3, end: 'j', components: { fz: -50000 } }],
      },
    ],
    loadCases: [{ name: '恒载', type: 'linear-static', loads: [{ pattern: '梁端竖向荷载', factor: 1  }], spec: { type: 'linear-static' } }],
  }
}

/** T 形截面面积的手算值：bf·tf + (h − tf)·tw = 0.25×0.02 + 0.38×0.012 = 0.00956 m²。 */
const TEE_AREA = 0.25 * 0.02 + (0.4 - 0.02) * 0.012

test('端到端：T 形柱的派生 props 来自形状公式，且真机 femrs 能解出结果', { skip: SKIP }, async () => {
  const store = new StructModelStore(portalFrame())
  const derived = store.derive()

  // ① 派生按形状公式算出特性（没有 properties、没有 b/h）。
  const columnProps = derived.model.elements[0]!.props ?? {}
  assert.ok(
    Math.abs(Number(columnProps['A']) - TEE_AREA) < 1e-15,
    `T 形柱面积应由 compute 算出：${String(columnProps['A'])} vs ${TEE_AREA}`,
  )
  assert.ok(Number(columnProps['Iw']) > 0)
  assert.ok(Number(columnProps['J']) > 0)
  assert.equal(columnProps['b'], undefined)
  assert.equal(columnProps['h'], undefined)
  assert.ok(Array.isArray(columnProps['centroidOffset']), 'T 形柱的形心偏移应写进 props')

  // ② 真机求解。
  const solver = new FemrsSolver({
    load: createNodeLoader({ modulePath: FEMRS_PATH! }),
    derivationFingerprint: derived.fingerprint,
  })
  const result = await solver.solve(derived.model)
  const caseResult = caseResultOf(result, '恒载')
  assert.ok(caseResult !== undefined, '应有「恒载」工况结果')
  const displacements = caseResult.displacements
  assert.ok(displacements !== undefined && displacements.length > 0, '应有位移结果')
  assert.ok(
    [...displacements].every((value) => Number.isFinite(value)),
    '位移必须全部是有限数（NaN 说明刚度矩阵已坏）',
  )
  const maxDisplacement = Math.max(...[...displacements].map(Math.abs))
  assert.ok(maxDisplacement > 0, '有荷载就必须有非零位移')
  assert.ok(maxDisplacement < 1, `门式刚架在 50 kN 下的位移应在米级以下，实际 ${maxDisplacement}`)

  // ③ 反力平衡：两个固定柱脚的竖向反力之和 = 施加的 50 kN（自重系数 0）。
  const reactions = caseResult.reactions
  assert.ok(reactions !== undefined, '应有反力结果')
  // 反力数组按结点顺序排列，每结点 `dofs` 个分量；竖向是第 3 个（下标 2）。
  // 非柱脚结点的反力为 0，直接按自由度求和即可，不必依赖结点编号顺序。
  const dofs = derived.model.dofs
  let totalVertical = 0
  for (let index = 2; index < reactions.length; index += dofs) totalVertical += reactions[index]!
  assert.ok(
    Math.abs(totalVertical - 50000) / 50000 < 1e-9,
    `竖向反力之和应等于 50 kN，实际 ${totalVertical} N`,
  )
})
