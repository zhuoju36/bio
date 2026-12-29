import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { Context } from 'cordis'

import { newGuid } from '@building-in-one/bio-sdk'
import {
  CONVENTIONS,
  documentV8FromCoordinates,
  caseResultOf,
  firstOutcomeOfKind,
  isEnvelopeCaseResult,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentLoadCase,
  DocumentV8CoordinateSource,
  FrameSection,
  LoadPattern,
  ProjectDocumentV8,
  SolveResult,
  StructMaterial,
  Support,
} from '@building-in-one/bio-struct-analysis'
import { FemrsSolverPlugin } from '@building-in-one/bio-struct-solver-femrs'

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
  resolve(HERE, '../../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), 'fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../fem-rs/crates/fem-wasm/pkg/femrs.js'),
]

const FEMRS_PATH = CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP =
  FEMRS_PATH === undefined
    ? '未找到 femrs 的 WASM 产物（先在其仓库执行 wasm-pack build --target nodejs，或设 FEMRS_MODULE）'
    : false

/* ─────────────────────────── 门式刚架文档 ─────────────────────────── */

const COLUMN_SECTION: FrameSection = {
  id: 'sec-4',
  name: '柱 400×400',
  family: 'frame',
  kind: 'uniform',
  parts: [{ id: 'part-1', role: 'concrete', materialId: 'mat-6', shape: 'rect', width: 0.4, height: 0.4 }],
}

const BEAM_SECTION: FrameSection = {
  id: 'sec-5',
  name: '梁 300×600',
  family: 'frame',
  kind: 'uniform',
  parts: [{ id: 'part-1', role: 'concrete', materialId: 'mat-6', shape: 'rect', width: 0.3, height: 0.6 }],
}

/** 带质量密度的 C30：自重工况与质量源都要求 density（v8：kg/m³ → kN/m³）。 */
const C30: StructMaterial = {
  id: 'mat-6',
  name: 'C30',
  kind: 'concrete',
  elastic: { E: 3.0e7, nu: 0.2, density: (2500 * 9.80665) / 1000 },
}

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
function portalFrameDocument(): ProjectDocumentV8 {
  return documentV8FromCoordinates(portalFrameSource()).document
}

function portalFrameSource(): DocumentV8CoordinateSource {
  const loadPatterns: readonly LoadPattern[] = [
    {
      id: 10,
      name: '恒载',
      kind: 'dead',
      loads: [{ kind: 'line', member: 3, direction: 'local-v', q: -30_000 }],
    },
    {
      id: 11,
      name: '风载',
      kind: 'wind',
      loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fx: 20_000 } }],
    },
  ]
  const loadCases: readonly DocumentLoadCase[] = [
    { name: '恒载', type: 'linear-static', loads: [{ pattern: '恒载', factor: 1  }], spec: { type: 'linear-static' } },
    { name: '风载', type: 'linear-static', loads: [{ pattern: '风载', factor: 1  }], spec: { type: 'linear-static' } },
  ]

  return {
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
        kind: 'frame',
        name: 'C1',
        sectionId: COLUMN_SECTION.id,
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        name: 'C2',
        sectionId: COLUMN_SECTION.id,
        points: [
          [6, 0, 0],
          [6, 0, 4],
        ],
      },
      {
        id: 3,
        kind: 'frame',
        name: 'B1',
        sectionId: BEAM_SECTION.id,
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
    ],
    frameSections: [COLUMN_SECTION, BEAM_SECTION],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [C30],
    groups: [],
    supports: [support(7, 1, 'i'), support(8, 2, 'i')],
    patterns: loadPatterns,
    loadCases,
    loadCombinations: [
      { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 风载: 1.4 } },
    ],
    analysisConfig: {
      
      discretization: {},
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

function reactionsOf(run: { readonly result: SolveResult }, name: string): Float64Array {
  const combination = run.result.combinations[name]
  const reactions =
    caseResultOf(run.result, name)?.reactions ??
    (combination !== undefined && !isEnvelopeCaseResult(combination)
      ? combination.reactions
      : undefined)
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

    // ── 结果只覆盖工况；组合按需派生 ──────────────────────────
    assert.deepEqual(
      Object.keys(run.result.cases).sort(),
      ['恒载', '风载'].sort(),
      '求解阶段只产工况（组合在查看/验算时按需合成）',
    )
    assert.deepEqual(
      Object.keys(run.result.combinations),
      [],
      '求解结果不携带整批组合结果',
    )
    assert.equal(run.combinationsDeferred, true)

    // ── 反力平衡 ──────────────────────────────────────────────
    const dead = reactionsOf(run, '恒载')
    const wind = reactionsOf(run, '风载')
    const comboResult = ctx.structAnalysis.combinationResult?.('基本组合')
    assert.ok(comboResult !== undefined, '组合应按需合成')
    if (comboResult === undefined || isEnvelopeCaseResult(comboResult)) {
      throw new Error('测试组合应为普通线性叠加结果')
    }
    const combo = comboResult.reactions
    assert.ok(combo !== undefined, '按需组合应给出反力')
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

    // ── caseName 透传到真内核：组合改为按需，单工况求解不再报告"跳过组合" ──
    // 同一份文档（带组合）直接单工况求解：组合不会进求解阶段，查看时再按需
    // 合成（若来源工况未完成，届时显式报告）。
    const single = await ctx.structAnalysis.run({ caseName: '恒载' })
    assert.deepEqual(Object.keys(single.result.cases), ['恒载'])
    assert.ok(
      close(sumReactions(reactionsOf(single, '恒载'), 2), 180_000),
      '按工况单解的结果应与全量求解一致',
    )
    assert.equal(single.skippedCombinations, undefined)
    assert.equal(single.combinationsDeferred, true)
    t.diagnostic(
      `单工况求解：cases=${JSON.stringify(Object.keys(single.result.cases))}；` +
        `组合按需派生；` +
        `ΣRz=${sumReactions(reactionsOf(single, '恒载'), 2).toFixed(3)} N`,
    )
    // 一次性结果槽绑定**工况输入**（不含组合），所以单工况与全量求解相同；
    // 组合被求解阶段过滤不再改变哈希（组合本来就不参与工况结果的有效性）。
    assert.equal(single.inputHash, run.inputHash)
    assert.equal(single.result.provenance.inputHash, single.inputHash)
  } finally {
    await femrs.dispose()
    await workbench.dispose()
  }
})

/* ────────────────────── 真机：P-Δ（p-delta）端到端 ────────────────────── */

/**
 * 一根 4 m 悬臂柱（柱底固结）+ 柱顶轴压 P 与横向力 H。
 *
 * 方形 0.4 m 截面的 `I = 0.4⁴/12`，`P_cr = π²EI/(4L²)`（悬臂柱）；
 * `P = ratio·P_cr` 让放大系数落在 `1/(1−P/Pcr)` 的已知区间。
 * 分析类型按参数切换（同一几何分别跑 linear 与 p-delta，用于对拍）。
 */
function pDeltaColumnDocument(
  analysisType: 'linear' | 'p-delta',
  ratio: number,
): ProjectDocumentV8 {
  return documentV8FromCoordinates(pDeltaColumnSource(analysisType, ratio)).document
}

function pDeltaColumnSource(
  analysisType: 'linear' | 'p-delta',
  ratio: number,
): DocumentV8CoordinateSource {
  const E = 3.0e10
  const I = 0.4 ** 4 / 12
  const L = 4
  const pCr = (Math.PI ** 2 * E * I) / (4 * L ** 2)
  const p = ratio * pCr
  return {
    guid: newGuid(),
    name: '悬臂柱 P-Δ（workbench 真机集成）',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 12,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'C1',
        sectionId: COLUMN_SECTION.id,
        points: [
          [0, 0, 0],
          [0, 0, L],
        ],
      },
    ],
    frameSections: [COLUMN_SECTION],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [C30],
    groups: [],
    supports: [support(7, 1, 'i')],
    patterns: [
      {
        id: 10,
        name: '柱顶荷载',
        kind: 'dead',
        loads: [
          {
            kind: 'nodal',
            member: 1,
            end: 'j',
            components: { fx: 1000, fz: -p },
          },
        ],
      },
    ],
    loadCases: [
      // v4：分析类型按工况声明。p-delta 是 nonlinear-static 的求解策略。
      analysisType === 'p-delta'
        ? {
            name: '柱顶荷载',
            type: 'nonlinear-static',
            loads: [{ pattern: '柱顶荷载', factor: 1 }],
            spec: {
              type: 'nonlinear-static',
              numSteps: 10,
              tolerance: 1e-6,
              maxIterations: 20,
              loadApplication: 'full',
              solution: 'p-delta',
              // 显式参数只为覆盖"文档 → 派生 → IR → 内核"这条转写链。
              pDelta: { maxIterations: 30, tolerance: 1e-8 },
            },
          }
        : {
            name: '柱顶荷载',
            type: 'linear-static',
            loads: [{ pattern: '柱顶荷载', factor: 1 }],
            spec: { type: 'linear-static' },
          },
    ],
    // 组合存在但 P-Δ 不叠加：必须进 skippedCombinations（不能静默消失）。
    loadCombinations: [
      { name: '基本组合', kind: 'envelope', factors: { 柱顶荷载: 1.2 } },
    ],
    analysisConfig: {
      discretization: {},
      assumptions: {
        rigidDiaphragm: false,
        planeSection: true,
        slabInplaneStiffness: false,
      },
    },
  }
}

test('真机：P-Δ 端到端（文档 → 派生 → 求解），放大系数与 1/(1−P/Pcr) 对拍', { skip: SKIP }, async (t) => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) {
    t.skip('未找到 femrs 产物')
    return
  }

  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  // 走**生产装配路径**：真实插件把自身登记进 ctx.structSolvers（含
  // supportedAnalysisTypes 转发——插件曾漏转发，导致非静力分析在真实装配下
  // 全部 no-solver；由 femrs-plugin-assembly.test.ts 守住）。
  const femrs = await ctx.plugin(FemrsSolverPlugin, { femrsModule: modulePath })

  try {
    // 先跑同一几何的线性解，作为放大系数的基准。
    ctx.structAnalysis.open(pDeltaColumnDocument('linear', 0.5))
    const linear = await ctx.structAnalysis.run()
    const uLinear = Math.abs(
      caseResultOf(linear.result, '柱顶荷载')?.displacements?.[6] ?? Number.NaN,
    )

    ctx.structAnalysis.open(pDeltaColumnDocument('p-delta', 0.5))
    const run = await ctx.structAnalysis.run()
    const pd = firstOutcomeOfKind(run.result, 'p-delta')?.pDelta
    assert.ok(pd !== undefined, 'P-Δ 结果必须带 pDelta 诊断')
    assert.equal(pd.converged, true)
    assert.equal(pd.nearCritical, false)
    assert.equal(firstOutcomeOfKind(run.result, 'nonlinear'), undefined)
    assert.equal(run.warnings, undefined)

    // 组合不叠加：文档里的基本组合必须如实记录为跳过。
    assert.deepEqual(run.skippedCombinations?.map((item) => item.name), ['基本组合'])
    assert.match(run.skippedCombinations?.[0]?.reason ?? '', /不按荷载组合叠加/)

    const uPD = Math.abs(caseResultOf(run.result, '柱顶荷载')?.displacements?.[6] ?? Number.NaN)
    const ratio = uPD / uLinear
    // 工程近似 1/(1−0.5) = 2；P-Δ 与精确梁柱解都略低于 2（1.99 量级），
    // 再加上 Timoshenko 剪切让有效 P/Pcr 略高，按 2% 容差对拍。
    const error = Math.abs(ratio / 2 - 1)
    t.diagnostic(
      `P/Pcr=0.5：u_linear=${uLinear.toExponential(4)} m，u_PΔ=${uPD.toExponential(4)} m，` +
        `放大=${ratio.toFixed(6)}（1/(1−x)=2，偏差 ${(error * 100).toFixed(3)}%），` +
        `iterations=${pd.iterations}`,
    )
    assert.ok(error < 0.02, `放大系数 ${ratio.toFixed(6)} 与 2 的偏差应 < 2%`)

    // 端力与线性同口径：frame3d 是局部 12 元组（types 与 bases 由求解器逐单元标注）。
    const endForces = caseResultOf(run.result, '柱顶荷载')?.localEndForces
    assert.ok(endForces !== undefined, 'P-Δ 应给出与线性同口径的端力表')
    assert.deepEqual(endForces.bases, ['local'])
    assert.deepEqual(endForces.types, ['frame3d'])
  } finally {
    await femrs.dispose()
    await workbench.dispose()
  }
})
