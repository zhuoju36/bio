import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { Context } from 'cordis'

import { caseResultOf, isEnvelopeCaseResult } from '@building-in-one/bio-struct-analysis'
import type { SolveResult } from '@building-in-one/bio-struct-analysis'
import { newGuid } from '@building-in-one/bio-sdk'
import { CONVENTIONS, FORMAT_VERSION_COORDINATE } from '@building-in-one/bio-struct-analysis'
import type {
  DocumentLoadCase,
  LoadPattern,
  MaterialDef,
  ProjectDocumentV8,
  FrameSectionDef,
  Support,
} from '@building-in-one/bio-struct-analysis'
import { FemrsSolverPlugin } from '@building-in-one/bio-struct-solver-femrs'
import structWorkbenchPlugin from '@building-in-one/bio-plugin-struct-workbench'

import { GB50068_AUTO_GENERATOR_ID, NormCnCombinationPlugin } from './combinations.ts'
import { v8Fixture } from './test-support.ts'

/**
 * **真机端到端**：门式刚架 → `generateCombinations('gb50068-auto')` → `run()` →
 * 组合结果存在，且反力按生成器写下的系数逐项叠加。
 *
 * 这是唯一不替身的一环：替身能证明"写了哪几条组合"，证明不了
 * "生成器写下的系数真的被派发进内核、并被内核按组合叠加"。
 *
 * 没有 femrs 产物时跳过（wasm 是构建物、不入库）；显式给了 `FEMRS_MODULE`
 * 却找不到则**直接失败**——悄悄跳过会让"我明明指定了模块"变成没有测试。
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
  // 从包内 src 上溯 4 层 = software-automation（仓库与 fem-rs 同级）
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

/* ─────────────────────────── 门式刚架（恒 + 活 + 风） ─────────────────────────── */

const COLUMN_SECTION: FrameSectionDef = {
  id: 4,
  name: '柱 400×400',
  shape: 'rect',
  params: { b: 0.4, h: 0.4 },
}

const BEAM_SECTION: FrameSectionDef = {
  id: 5,
  name: '梁 300×600',
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
}

const C30: MaterialDef = { id: 6, name: 'C30', kind: 'concrete', E: 3.0e10, density: 2500 }

function support(id: number, member: number, end: 'i' | 'j'): Support {
  return { id, target: { kind: 'member-end', member, end }, preset: 'fixed' }
}

/**
 * 门式刚架：两根柱（1/2）+ 一根梁（3），柱脚固接。
 *
 * 三类荷载都走真实映射链：
 *  - 恒载：梁上均布线荷载 30 kN/m → ΣRz = +180 kN；
 *  - 活载：梁端竖向结点荷载 −10 kN → ΣRz = +10 kN；
 *  - 风载：柱顶水平结点荷载 +20 kN → ΣRx = −20 kN。
 *
 * 每个样式都配一个"只引用它、系数 1"的工况——这是自动组合生成的前置约定。
 */
function portalFrameDocument(): ProjectDocumentV8 {
  const patterns: readonly LoadPattern[] = [
    {
      id: 10,
      name: '恒载',
      kind: 'dead',
      loads: [{ kind: 'line', member: 3, direction: 'local-v', q: -30_000 }],
    },
    {
      id: 11,
      name: '活载',
      kind: 'live',
      loads: [{ kind: 'nodal', member: 3, end: 'j', components: { fz: -10_000 } }],
    },
    {
      id: 12,
      name: '风载',
      kind: 'wind',
      loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fx: 20_000 } }],
    },
  ]
  const loadCases: readonly DocumentLoadCase[] = [
    { name: '恒载', type: 'linear-static', loads: [{ pattern: '恒载', factor: 1  }], spec: { type: 'linear-static' } },
    { name: '活载', type: 'linear-static', loads: [{ pattern: '活载', factor: 1  }], spec: { type: 'linear-static' } },
    { name: '风载', type: 'linear-static', loads: [{ pattern: '风载', factor: 1  }], spec: { type: 'linear-static' } },
  ]

  return v8Fixture({
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '门式刚架（自动组合真机端到端）',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: ['GB 50068-2018'],
    nextId: 13,
    members: [
      {
        id: 1,
        kind: 'frame',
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
        kind: 'frame',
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
        kind: 'frame',
        name: 'B1',
        sectionId: 5,
        materialId: 6,
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
    ],
    frameSections: [COLUMN_SECTION, BEAM_SECTION],
    surfaceSections: [],
    materials: [C30],
    groups: [],
    supports: [support(7, 1, 'i'), support(8, 2, 'i')],
    patterns,
    loadCases,
    loadCombinations: [],
    analysisConfig: {
      
      discretization: {},
      assumptions: {
        rigidDiaphragm: false,
        planeSection: true,
        slabInplaneStiffness: false,
      },
    },
  })
}

/** 按自由度累加反力（`dof` = 0/1/2/3/4/5）；frame3d 每结点 6 个自由度。 */
function sumReactions(reactions: Float64Array, dof: number): number {
  let total = 0
  for (let index = dof; index < reactions.length; index += 6) {
    total += reactions[index] ?? 0
  }
  return total
}

function reactionsOf(run: { readonly result: SolveResult }, name: string): Float64Array {
  // v4：组合结果在 `combinations`，工况在 `cases`（按 kind 判别）。
  const combination = run.result.combinations[name]
  const reactions =
    caseResultOf(run.result, name)?.reactions ??
    (combination !== undefined && !isEnvelopeCaseResult(combination)
      ? combination.reactions
      : undefined)
  if (reactions === undefined) throw new Error(`工况 ${name} 没有反力结果`)
  return reactions
}

test('真机：自动组合 → run()，组合结果存在且系数被内核按组合叠加', { skip: SKIP }, async (t) => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) {
    t.skip('未找到 femrs 产物')
    return
  }

  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const femrs = await ctx.plugin(FemrsSolverPlugin, { femrsModule: modulePath })
  const combinations = await ctx.plugin(NormCnCombinationPlugin)

  try {
    ctx.structAnalysis.open(portalFrameDocument())
    assert.equal(ctx.structAnalysis.check().ok, true)

    // ── 生成 ──────────────────────────────────────────────────
    assert.deepEqual(
      ctx.structAnalysis.combinationGenerators().map((item) => item.id),
      [GB50068_AUTO_GENERATOR_ID],
      '规范插件已把生成器登记进活表',
    )
    const generated = ctx.structAnalysis.generateCombinations(GB50068_AUTO_GENERATOR_ID)
    assert.equal(generated.added.length, 4, `应生成 4 条组合：${JSON.stringify(generated.skipped)}`)
    assert.deepEqual(
      ctx.structAnalysis.document().loadCombinations.map((item) => item.name),
      [
        '基本组合：活载 主导',
        '基本组合：风载 主导',
        '标准组合：恒+活（+0.6 风）',
        '准永久组合：恒+活',
      ],
    )
    t.diagnostic(
      `生成组合 ${generated.added.length} 条（id ${generated.added.join('、')}）；` +
        `notes ${generated.notes.length} 条（系数声明：${generated.notes[0] ?? ''}）`,
    )

    // ── 求解 ──────────────────────────────────────────────────
    const solved = await ctx.structAnalysis.run()
    assert.deepEqual(
      Object.keys(solved.result.combinations),
      [],
      '求解阶段只产工况，不预置组合结果',
    )
    // 查看/验算场景：按需物化当前组合后再对拍数值。
    const run = ctx.structAnalysis.resultWithCombinations?.()
    assert.ok(run !== undefined, '工作台应提供 resultWithCombinations')
    assert.equal(run.solverId, 'femrs')

    const expectedNames = [
      '恒载',
      '活载',
      '风载',
      '基本组合：活载 主导',
      '基本组合：风载 主导',
      '标准组合：恒+活（+0.6 风）',
      '准永久组合：恒+活',
    ]
    assert.deepEqual(
      [...Object.keys(run.result.cases), ...Object.keys(run.result.combinations)].sort(),
      [...expectedNames].sort(),
      '3 个工况 + 4 个生成的组合（按需物化后在 combinations 里）',
    )

    // ── 反力按组合系数叠加 ────────────────────────────────────
    const dead = reactionsOf(run, '恒载')
    const live = reactionsOf(run, '活载')
    const wind = reactionsOf(run, '风载')
    const deadZ = sumReactions(dead, 2)
    const liveZ = sumReactions(live, 2)
    const windZ = sumReactions(wind, 2)
    const windX = sumReactions(wind, 0)
    const deadX = sumReactions(dead, 0)
    assert.equal(dead.length, 24, '4 个结点 × 6 自由度')

    const close = (actual: number, expected: number): boolean =>
      Math.abs(actual - expected) <= 1e-8 * Math.max(1, Math.abs(expected))

    // 先确认单工况本身是预期的量级（组合断言建立在它们之上）。
    assert.ok(close(deadZ, 180_000), `恒载 ΣRz 应平衡 180000 N，实际 ${deadZ}`)
    assert.ok(close(liveZ, 10_000), `活载 ΣRz 应平衡 10000 N，实际 ${liveZ}`)
    assert.ok(close(windX, -20_000), `风载 ΣRx 应平衡 -20000 N，实际 ${windX}`)
    assert.ok(close(windZ, 0), `风载不应产生竖向反力，实际 ${windZ}`)
    assert.ok(close(deadX, 0), `恒载不应产生水平反力，实际 ${deadX}`)

    const cases = [
      {
        name: '基本组合：活载 主导',
        // 1.3 恒 + 1.5 活 + 0.9 风
        expectedZ: 1.3 * deadZ + 1.5 * liveZ + 0.9 * windZ,
        expectedX: 1.3 * deadX + 1.5 * 0 + 0.9 * windX,
      },
      {
        name: '基本组合：风载 主导',
        // 1.3 恒 + 1.5 风 + 1.05 活
        expectedZ: 1.3 * deadZ + 1.05 * liveZ + 1.5 * windZ,
        expectedX: 1.3 * deadX + 1.05 * 0 + 1.5 * windX,
      },
      {
        name: '标准组合：恒+活（+0.6 风）',
        // 1.0 恒 + 1.0 活 + 0.6 风
        expectedZ: deadZ + liveZ + 0.6 * windZ,
        expectedX: deadX + 0 + 0.6 * windX,
      },
      {
        name: '准永久组合：恒+活',
        // 1.0 恒 + 0.6 活
        expectedZ: deadZ + 0.6 * liveZ,
        expectedX: deadX + 0.6 * 0,
      },
    ]

    for (const expected of cases) {
      const reactions = reactionsOf(run, expected.name)
      const actualZ = sumReactions(reactions, 2)
      const actualX = sumReactions(reactions, 0)
      assert.ok(
        close(actualZ, expected.expectedZ),
        `${expected.name}：ΣRz 期望 ${expected.expectedZ}，实际 ${actualZ}`,
      )
      assert.ok(
        close(actualX, expected.expectedX),
        `${expected.name}：ΣRx 期望 ${expected.expectedX}，实际 ${actualX}`,
      )
      t.diagnostic(
        `${expected.name}：ΣRz=${actualZ.toFixed(3)} N（期望 ${expected.expectedZ}）、` +
          `ΣRx=${actualX.toFixed(3)} N（期望 ${expected.expectedX}）`,
      )
    }

    t.diagnostic(
      `单工况：恒 ΣRz=${deadZ.toFixed(3)} N、活 ΣRz=${liveZ.toFixed(3)} N、` +
        `风 ΣRx=${windX.toFixed(3)} N；inputHash=${run.inputHash}`,
    )
  } finally {
    await combinations.dispose()
    await femrs.dispose()
    await workbench.dispose()
  }
})

test('真机：生成组合后可撤销，撤销后组合按需消失但工况结果仍有效', { skip: SKIP }, async (t) => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) {
    t.skip('未找到 femrs 产物')
    return
  }

  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const femrs = await ctx.plugin(FemrsSolverPlugin, { femrsModule: modulePath })
  const combinations = await ctx.plugin(NormCnCombinationPlugin)

  try {
    ctx.structAnalysis.open(portalFrameDocument())
    ctx.structAnalysis.generateCombinations(GB50068_AUTO_GENERATOR_ID)
    const run = await ctx.structAnalysis.run()
    assert.equal(ctx.structAnalysis.stale, false)
    const combinationCount = ctx.structAnalysis.document().loadCombinations.length
    assert.equal(combinationCount, 4)

    const before = ctx.structAnalysis.resultWithCombinations?.()
    assert.ok(before !== undefined, '工作台应提供 resultWithCombinations')
    assert.equal(
      Object.keys(before.result.combinations).length,
      4,
      '撤销前按需物化应得到 4 条组合',
    )

    // 一次撤销把整套组合撤掉。组合是按需派生的，不参与工况结果的有效性哈希：
    // 工况结果仍有效，只是当前文档里已没有组合可合成。
    let undo: (() => boolean) | undefined
    ctx.structAnalysis.edit((editable) => {
      undo = () => editable.undo()
    })
    assert.equal(undo?.(), true)
    assert.equal(ctx.structAnalysis.document().loadCombinations.length, 0, '一次撤销全撤')
    assert.equal(ctx.structAnalysis.stale, false, '组合定义变化不使工况结果过期')
    assert.equal(ctx.structAnalysis.result()?.inputHash, run.inputHash)
    const after = ctx.structAnalysis.resultWithCombinations?.()
    assert.ok(after !== undefined, '工作台应提供 resultWithCombinations')
    assert.deepEqual(
      Object.keys(after.result.combinations),
      [],
      '撤销后没有组合定义，按需物化也不再产生组合',
    )
    assert.throws(
      () => ctx.structAnalysis.combinationResult?.('准永久组合：恒+活'),
      /不存在/,
    )
    t.diagnostic(`撤销前组合 ${combinationCount} 条；撤销后 ${ctx.structAnalysis.document().loadCombinations.length} 条，stale=${String(ctx.structAnalysis.stale)}（inputHash=${run.inputHash}）`)
  } finally {
    await combinations.dispose()
    await femrs.dispose()
    await workbench.dispose()
  }
})
