import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { Context } from 'cordis'

import { newGuid } from '@zhuoju36/bio-sdk'
import { CONVENTIONS, FORMAT_VERSION } from '@zhuoju36/bio-struct-analysis'
import type {
  DocumentLoadCase,
  LoadPattern,
  MaterialDef,
  ProjectDocument,
  SectionDef,
  Support,
} from '@zhuoju36/bio-struct-analysis'
import { FemrsSolverPlugin } from '@zhuoju36/bio-struct-solver-femrs'

import structWorkbenchPlugin from './index.ts'

/**
 * 真机集成：**装配根 + 真实 femrs 内核**，走一遍
 * `open → run → 读结果`，断言反力平衡。
 *
 * 这是唯一不替身的用例：替身能证明编排顺序，证明不了
 * "编排接出来的这份 IR 真能被内核算对"。
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const ENV_MODULE = process.env['FEMRS_MODULE']
const ENV_MODULE_PATH =
  ENV_MODULE === undefined || ENV_MODULE === '' ? undefined : resolve(process.cwd(), ENV_MODULE)
if (ENV_MODULE_PATH !== undefined && !existsSync(ENV_MODULE_PATH)) {
  throw new Error(`FEMRS_MODULE 指向的 femrs 产物不存在: ${ENV_MODULE_PATH}`)
}

/**
 * 候选路径：环境变量优先，其次按仓库相对位置探测。
 *
 * 显式给了却找不到 → 直接失败（悄悄跳过会让"我明明指定了模块"变成没有测试）；
 * 完全没给且探测不到 → 跳过，因为 wasm 产物是构建物、不入库。
 */
const CANDIDATES = [
  ...(ENV_MODULE_PATH === undefined ? [] : [ENV_MODULE_PATH]),
  resolve(HERE, '../../../../../femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), 'femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../femrs/crates/fem-wasm/pkg/femrs.js'),
]

const FEMRS_PATH = CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP =
  FEMRS_PATH === undefined
    ? '未找到 femrs 的 WASM 产物（先在其仓库执行 wasm-pack build --target nodejs，或设 FEMRS_MODULE）'
    : false

/* ─────────────────────────── 门式刚架文档 ─────────────────────────── */

const COLUMN_SECTION: SectionDef = {
  id: 4,
  name: '柱 400×400',
  shape: 'rect',
  params: { b: 0.4, h: 0.4 },
}

const BEAM_SECTION: SectionDef = {
  id: 5,
  name: '梁 300×600',
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
}

/** 带质量密度的 C30：自重工况与质量源都要求 density（kg/m³）。 */
const C30: MaterialDef = { id: 6, name: 'C30', kind: 'concrete', E: 3.0e10, density: 2500 }

function support(id: number, member: number, end: 'i' | 'j'): Support {
  return { id, target: { kind: 'member-end', member, end }, preset: 'fixed' }
}

/**
 * 门式刚架：两根柱（1/2）+ 一根梁（3），柱脚固接。
 *
 * 恒载走**梁上均布荷载**（30 kN/m），风载走**柱顶结点荷载**（20 kN），
 * 两条映射链都进真实求解；基本组合 1.2 恒 + 1.4 风用于验证叠加。
 *
 * 期望（反力 = 支座对结构的作用力）：
 *  - 恒载：ΣRz = +30 kN/m × 6 m = 180 000 N，ΣRx = 0；
 *  - 风载：ΣRx = −20 000 N，ΣRz = 0；
 *  - 基本组合：ΣRz = 1.2 × 180 000 = 216 000 N，ΣRx = 1.4 × (−20 000) = −28 000 N。
 */
function portalFrameDocument(): ProjectDocument {
  const loadPatterns: readonly LoadPattern[] = [
    {
      id: 10,
      name: '恒载',
      kind: 'dead',
      loads: [{ kind: 'line', member: 3, direction: 'local-z', q: -30_000 }],
    },
    {
      id: 11,
      name: '风载',
      kind: 'wind',
      loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fx: 20_000 } }],
    },
  ]
  const loadCases: readonly DocumentLoadCase[] = [
    { id: 10, name: '恒载', patterns: [{ patternId: 10, factor: 1 }] },
    { id: 11, name: '风载', patterns: [{ patternId: 11, factor: 1 }] },
  ]

  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '门式刚架（workbench 真机集成）',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 12,
    members: [
      {
        id: 1,
        kind: 'column',
        name: 'C1',
        sectionId: 4,
        materialId: 6,
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
      {
        id: 2,
        kind: 'column',
        name: 'C2',
        sectionId: 4,
        materialId: 6,
        points: [
          [6, 0, 0],
          [6, 0, 4],
        ],
      },
      {
        id: 3,
        kind: 'beam',
        name: 'B1',
        sectionId: 5,
        materialId: 6,
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
    ],
    sections: [COLUMN_SECTION, BEAM_SECTION],
    materials: [C30],
    groups: [],
    supports: [support(7, 1, 'i'), support(8, 2, 'i')],
    patterns: loadPatterns,
    loadCases,
    loadCombinations: [
      {
        id: 9,
        name: '基本组合',
        kind: 'fundamental',
        factors: [
          { caseId: 10, factor: 1.2 },
          { caseId: 11, factor: 1.4 },
        ],
      },
    ],
    analysisConfig: {
      type: 'linear',
      discretization: { segmentsPerMember: 1 },
      assumptions: {
        rigidDiaphragm: false,
        planeSection: true,
        slabInplaneStiffness: false,
      },
    },
  }
}

/** 按自由度累加反力（`dof` = 0/1/2/3/4/5）；frame3d 每结点 6 个自由度。 */
function sumReactions(reactions: Float64Array, dof: number): number {
  let total = 0
  for (let index = dof; index < reactions.length; index += 6) {
    total += reactions[index] ?? 0
  }
  return total
}

function reactionsOf(run: { readonly result: { readonly cases: Readonly<Record<string, { readonly reactions?: Float64Array }>> } }, name: string): Float64Array {
  const reactions = run.result.cases[name]?.reactions
  if (reactions === undefined) throw new Error(`工况 ${name} 没有反力结果`)
  return reactions
}

test('真机：门式刚架经 workbench 求解，反力平衡', { skip: SKIP }, async (t) => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) {
    // 只为类型收窄：SKIP 已经保证走到这里时一定有路径。
    t.skip('未找到 femrs 产物')
    return
  }

  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const femrs = await ctx.plugin(FemrsSolverPlugin, { femrsModule: modulePath })

  try {
    ctx.structAnalysis.open(portalFrameDocument())

    const report = ctx.structAnalysis.check()
    assert.equal(report.ok, true, `打开文档不应有 error：${JSON.stringify(report.issues)}`)

    const run = await ctx.structAnalysis.run()

    // ── 编排层面的事实 ────────────────────────────────────────
    assert.equal(run.solverId, 'femrs')
    assert.match(run.inputHash, /^[0-9a-f]{8}$/)
    assert.equal(
      run.result.provenance.inputHash,
      run.inputHash,
      '求解器自己算的 inputHash 必须与编排层一致（同一个哈希函数、同一份 IR）',
    )
    assert.ok(run.elapsedMs >= 0)
    assert.ok(Number.isFinite(Date.parse(run.ranAt)), `ranAt 应是可解析的 ISO 时刻：${run.ranAt}`)
    assert.equal(ctx.structAnalysis.result(), run)
    assert.equal(ctx.structAnalysis.stale, false)

    // ── 结果覆盖全部工况与组合 ────────────────────────────────
    assert.deepEqual(
      Object.keys(run.result.cases).sort(),
      ['基本组合', '恒载', '风载'].sort(),
      '未指定 caseName 时应解全部工况与组合',
    )

    // ── 反力平衡 ──────────────────────────────────────────────
    const dead = reactionsOf(run, '恒载')
    const wind = reactionsOf(run, '风载')
    const combo = reactionsOf(run, '基本组合')
    // 反力数组按**全部结点**给出（4 个结点 × 6 自由度）；未约束结点的分量为 0，
    // 因此下面按自由度跨结点累加就是支座反力之和。
    assert.equal(dead.length, 24, '4 个结点 × 6 自由度')

    const deadZ = sumReactions(dead, 2)
    const deadX = sumReactions(dead, 0)
    const windX = sumReactions(wind, 0)
    const windZ = sumReactions(wind, 2)
    const comboZ = sumReactions(combo, 2)
    const comboX = sumReactions(combo, 0)

    const close = (actual: number, expected: number): boolean =>
      Math.abs(actual - expected) <= 1e-8 * Math.max(1, Math.abs(expected))

    t.diagnostic(
      `恒载 ΣRz=${deadZ.toFixed(3)} N（期望 180000）、ΣRx=${deadX.toExponential(3)} N；` +
        `风载 ΣRx=${windX.toFixed(3)} N（期望 -20000）、ΣRz=${windZ.toExponential(3)} N；` +
        `基本组合 ΣRz=${comboZ.toFixed(3)} N（期望 216000）、ΣRx=${comboX.toFixed(3)} N（期望 -28000）`,
    )

    assert.ok(close(deadZ, 180_000), `恒载竖向反力应平衡 180000 N，实际 ${deadZ}`)
    assert.ok(close(deadX, 0), `恒载不应产生水平反力，实际 ${deadX}`)
    assert.ok(close(windX, -20_000), `风载水平反力应平衡 -20000 N，实际 ${windX}`)
    assert.ok(close(windZ, 0), `风载不应产生竖向反力，实际 ${windZ}`)
    assert.ok(close(comboZ, 216_000), `基本组合竖向反力应为 1.2×180000 = 216000 N，实际 ${comboZ}`)
    assert.ok(close(comboX, -28_000), `基本组合水平反力应为 1.4×(-20000) = -28000 N，实际 ${comboX}`)

    // ── caseName 透传到真内核：引用未解工况的组合被跳过并如实记录 ──
    // 同一份文档（带组合）直接单工况求解：编排层过滤掉"基本组合"，
    // 而不是把整份模型交给内核去报"组合引用了未求解的工况"。
    const single = await ctx.structAnalysis.run({ caseName: '恒载' })
    assert.deepEqual(Object.keys(single.result.cases), ['恒载'])
    assert.ok(
      close(sumReactions(reactionsOf(single, '恒载'), 2), 180_000),
      '按工况单解的结果应与全量求解一致',
    )
    assert.deepEqual(single.skippedCombinations, [
      { name: '基本组合', reason: '引用了未求解的工况：风载' },
    ])
    t.diagnostic(
      `单工况求解：cases=${JSON.stringify(Object.keys(single.result.cases))}；` +
        `跳过组合=${JSON.stringify(single.skippedCombinations)}；` +
        `ΣRz=${sumReactions(reactionsOf(single, '恒载'), 2).toFixed(3)} N`,
    )
    // inputHash 绑定**完整**派生 IR（同一文档 → 与全量求解相同）；
    // 求解器的 provenance 记录的是过滤后子集的哈希，两者刻意不同（用途不同）。
    assert.equal(single.inputHash, run.inputHash)
    assert.notEqual(single.result.provenance.inputHash, single.inputHash)
  } finally {
    await femrs.dispose()
    await workbench.dispose()
  }
})
