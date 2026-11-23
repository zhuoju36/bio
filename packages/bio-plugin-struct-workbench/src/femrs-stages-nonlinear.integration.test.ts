import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { Context } from 'cordis'

import { newGuid } from '@zhuoju36/bio-sdk'
import { CONVENTIONS, FORMAT_VERSION } from '@zhuoju36/bio-struct-analysis'
import type {
  AnalysisModel,
  DocumentStage,
  LoadPattern,
  MaterialDef,
  ProjectDocument,
  SectionDef,
  Support,
} from '@zhuoju36/bio-struct-analysis'
import { FemrsSolverPlugin } from '@zhuoju36/bio-struct-solver-femrs'

import structWorkbenchPlugin from './index.ts'

/**
 * 真机验收：**施工阶段 + 非线性静力**（ADR-0022 §六 / §九 T3）的编排链路。
 *
 * 走装配根 + 真实 femrs 内核 + 真实派生链：`open → runStaged → 读累计/增量`。
 * 适配层自身的数值验收在 `bio-struct-solver-femrs` 的
 * `staged-nonlinear.integration.test.ts`；这里验证的是**编排**：
 *
 * 1. 单阶段非线性 `runStaged()` 与一次性 `run()` **逐位相同**（同一模型、同一参数）；
 * 2. 两阶段两层柱：非线性阶段解与**线性阶段解**（同一份文档改分析类型）不同且更大
 *    （几何 nonlinear 放大二阶效应），累计/增量口径自洽（增量 = 相邻累计相减）；
 * 3. 非线性阶段的端力**如实缺省 + 警告**（内核 wasm 还没导出 `element_forces`），
 *    不补 0；
 * 4. 文档层拒绝：阶段 + 壳 → `stage-nonlinear-shell-unsupported`；
 *    阶段 + p-Δ → `stage-analysis-type-unsupported`。
 *
 * 找不到 WASM 产物时跳过（与其它集成测试同一口径）。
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
  resolve(HERE, '../../../../../femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), 'femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../femrs/crates/fem-wasm/pkg/femrs.js'),
]
const FEMRS_PATH = CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP =
  FEMRS_PATH === undefined
    ? '未找到 femrs 的 WASM 产物（先在其仓库执行 wasm-pack build --target nodejs，或设 FEMRS_MODULE）'
    : false

/** 断言产物路径存在（`skip: false` 时它必然存在；这里把类型收窄成 string）。 */
function femrsModulePath(): string {
  if (FEMRS_PATH === undefined) throw new Error('未找到 femrs 产物')
  return FEMRS_PATH
}

const E = 200e9
/** 柱截面：A = 0.02 m²、Iu = Iv = 2e-4 m⁴、J = 1e-4 m⁴（与内核阶段测试同参数）。 */
const COLUMN_SECTION: SectionDef = {
  id: 2,
  name: '柱 0.02 / 2e-4',
  shape: 'rect',
  params: {},
  properties: { A: 0.02, Iu: 2e-4, Iv: 2e-4, J: 1e-4 },
}
const MATERIAL: MaterialDef = { id: 3, name: '钢', kind: 'steel', E }

function fixedSupport(id: number, member: number, end: 'i' | 'j'): Support {
  return { id, target: { kind: 'member-end', member, end }, preset: 'fixed' }
}

function baseDocument(args: {
  readonly name: string
  readonly members: ProjectDocument['members']
  readonly supports: readonly Support[]
  readonly patterns: readonly LoadPattern[]
  readonly loadCases: ProjectDocument['loadCases']
  readonly documentStages?: readonly DocumentStage[]
  readonly analysisType: 'linear' | 'nonlinear-static' | 'p-delta'
}): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: args.name,
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 100,
    members: args.members,
    sections: [COLUMN_SECTION],
    materials: [MATERIAL],
    groups: [],
    supports: args.supports,
    patterns: args.patterns,
    loadCases: args.loadCases,
    loadCombinations: [],
    ...(args.documentStages === undefined ? {} : { documentStages: args.documentStages }),
    analysisConfig: {
      
      discretization: { segmentsPerMember: 1 },
      assumptions: {
        rigidDiaphragm: false,
        planeSection: true,
        slabInplaneStiffness: false,
      },
    },
  }
}

/** 两层柱：C1 = (0,0,0)-(0,0,3)、C2 = (0,0,3)-(0,0,6)；柱底固定。 */
function twoStoryMembers(): ProjectDocument['members'] {
  return [
    { id: 1, kind: 'column', name: '下柱', sectionId: 2, materialId: 3, points: [[0, 0, 0], [0, 0, 3]] },
    { id: 2, kind: 'column', name: '上柱', sectionId: 2, materialId: 3, points: [[0, 0, 3], [0, 0, 6]] },
  ]
}

/** 下柱顶水平力 H（5 kN）。 */
const H = 5000
/** 上柱顶轴力 P（−200 kN，压力）。 */
const P = -200_000

function nodalPattern(id: number, name: string, member: number, end: 'i' | 'j', components: { fx?: number; fz?: number }): LoadPattern {
  return {
    id,
    name,
    kind: 'dead',
    loads: [{ kind: 'nodal', member, end, components }],
  }
}

/* ───────────────── 验收 1：单阶段 = 一次性（编排层逐位） ───────────────── */

function singleStageDocument(): ProjectDocument {
  const patterns: readonly LoadPattern[] = [
    nodalPattern(10, 'H@B', 1, 'j', { fx: H }),
    nodalPattern(11, 'H@C+P', 2, 'j', { fx: H, fz: P }),
  ]
  return baseDocument({
    name: '单阶段非线性（两层柱）',
    members: twoStoryMembers(),
    supports: [fixedSupport(5, 1, 'i')],
    patterns,
    // 使用阶段工况：与阶段荷载**同一批**（同样式、同系数）——这是"单阶段 = 一次性"
    // 的对拍前提；阶段工况名与使用阶段工况名不同，哈希不同但物理相同。
    loadCases: [
      {
        id: 20,
        name: '全套',
        patterns: [
          { patternId: 10, factor: 1 },
          { patternId: 11, factor: 1 },
        ],
      },
    ],
    documentStages: [
      {
        id: 30,
        name: '一次建成',
        activates: [1, 2],
        loads: [
          { patternId: 10, factor: 1 },
          { patternId: 11, factor: 1 },
        ],
      },
    ],
    analysisType: 'nonlinear-static',
  })
}

test('编排验收 1：单阶段非线性 runStaged 与一次性 run 逐位相同', { skip: SKIP }, async () => {
  const document = singleStageDocument()
  const harness = await openHarness(document)
  try {
    const staged = await harness.runStaged()
    const oneShot = await harness.run()
    assert.equal(staged.stages.length, 1)
    const stage = staged.stages[0]
    assert.ok(stage !== undefined)
    const oneCase = oneShot.result.cases['全套']
    assert.ok(oneCase?.displacements !== undefined)

    // 阶段累计位移 = 一次性位移（同一模型、同一非线性参数）。
    assert.equal(stage.cumulative.displacements.length, oneCase.displacements.length)
    for (let index = 0; index < oneCase.displacements.length; index++) {
      assert.equal(
        (stage.cumulative.displacements[index] ?? 0).toPrecision(17),
        (oneCase.displacements[index] ?? 0).toPrecision(17),
        `位移[${index}] 逐位不同：${stage.cumulative.displacements[index]} vs ${oneCase.displacements[index]}`,
      )
    }
    assert.ok(stage.cumulative.reactions !== undefined && oneCase.reactions !== undefined)
    for (let index = 0; index < oneCase.reactions.length; index++) {
      assert.equal(
        (stage.cumulative.reactions[index] ?? 0).toPrecision(17),
        (oneCase.reactions[index] ?? 0).toPrecision(17),
        `反力[${index}] 逐位不同`,
      )
    }
    // 单阶段时增量 = 累计（上一阶段全零）。
    for (let index = 0; index < stage.cumulative.displacements.length; index++) {
      assert.equal(
        (stage.incremental.displacements[index] ?? 0).toPrecision(17),
        (stage.cumulative.displacements[index] ?? 0).toPrecision(17),
      )
    }
    // 内核端力未导出：如实缺省 + 警告（不补 0）。
    assert.equal(stage.cumulative.endForces, undefined)
    assert.ok(stage.warnings.some((warning) => /端力/.test(warning)))
    assert.equal(stage.iterations !== undefined && stage.iterations > 0, true)
    // 阶段哈希绑定阶段序列；与一次性哈希不同槽。
    assert.match(staged.inputHash, /^[0-9a-f]{8}$/)
    assert.notEqual(staged.inputHash, oneShot.result.provenance.inputHash)
    // 结果槽独立：两种运行模式不互相顶替。
    const service = harness.ctx.structAnalysis
    const stagedResult = service.stagedResult
    assert.ok(stagedResult !== undefined, 'workbench 插件应提供 stagedResult')
    assert.equal(stagedResult.call(service)?.inputHash, staged.inputHash)
  } finally {
    await harness.dispose()
  }
})

/* ───────── 验收 3（编排层）：非线性阶段 vs 线性阶段（同几何、同荷载） ───────── */

function stagedDocument(analysisType: 'linear' | 'nonlinear-static'): ProjectDocument {
  const patterns: readonly LoadPattern[] = [
    nodalPattern(10, 'H@B', 1, 'j', { fx: H }),
    nodalPattern(11, 'H@C+P', 2, 'j', { fx: H, fz: P }),
  ]
  return baseDocument({
    name: `两层柱（${analysisType}）`,
    members: twoStoryMembers(),
    supports: [fixedSupport(5, 1, 'i')],
    patterns,
    loadCases: [{ name: '全套', type: 'linear-static', loads: [{ patternId: 10 }, { patternId: 11 }], spec: { type: 'linear-static' } }],
    documentStages: [
      { id: 30, name: '第 1 阶段（下柱）', activates: [1], loads: [{ patternId: 10, factor: 1 }] },
      { id: 31, name: '第 2 阶段（上柱）', activates: [2], loads: [{ patternId: 11, factor: 1 }] },
    ],
    analysisType,
  })
}

/** 阶段累计反力里某结点的转动分量（按完整模型布局；nodeId → 位置）。 */
function nodeComponent(
  values: Float64Array,
  fullModel: AnalysisModel,
  nodeId: number,
  component: number,
): number {
  const index = fullModel.nodes.findIndex((node) => node.id === nodeId)
  if (index < 0) throw new Error(`完整模型里没有结点 ${nodeId}`)
  return values[index * fullModel.dofs + component] ?? 0
}

test('编排验收 3：非线性阶段与线性阶段不同（二阶放大），且累计/增量自洽', { skip: SKIP }, async () => {
  const nonlinear = await openHarness(stagedDocument('nonlinear-static'))
  const linear = await openHarness(stagedDocument('linear'))
  try {
    const gn = await nonlinear.runStaged()
    const lin = await linear.runStaged()
    assert.equal(gn.stages.length, 2)
    assert.equal(lin.stages.length, 2)

    const gnLast = gn.stages[1]
    const linLast = lin.stages[1]
    assert.ok(gnLast !== undefined && linLast !== undefined)

    // 柱顶（y=6 的结点 = 最后派生的结点）水平位移：非线性 > 线性（P-Δ 放大）。
    const gnDerived = nonlinear.ctx.structAnalysis.derivedModel()
    const linDerived = linear.ctx.structAnalysis.derivedModel()
    assert.ok(gnDerived !== undefined && linDerived !== undefined)
    const gnModel = gnDerived.model
    const linModel = linDerived.model
    const topNodeGn = gnModel.nodes.at(-1)
    const topNodeLin = linModel.nodes.at(-1)
    assert.ok(topNodeGn !== undefined && topNodeLin !== undefined)
    const gnTip = nodeComponent(gnLast.cumulative.displacements, gnModel, topNodeGn.id, 0)
    const linTip = nodeComponent(linLast.cumulative.displacements, linModel, topNodeLin.id, 0)
    assert.ok(
      gnTip > linTip,
      `非线性阶段柱顶侧移应大于线性：gn ${gnTip} vs linear ${linTip}`,
    )

    // 增量 = 相邻阶段累计相减（非线性路径的口径；见 StagedStageQuantities 的说明）。
    const first = gn.stages[0]
    assert.ok(first !== undefined)
    for (let index = 0; index < first.cumulative.displacements.length; index++) {
      const expected =
        (gnLast.cumulative.displacements[index] ?? 0) - (first.cumulative.displacements[index] ?? 0)
      assert.ok(
        Math.abs((gnLast.incremental.displacements[index] ?? 0) - expected) <=
          1e-15 * Math.max(1, Math.abs(expected)),
        `第 2 阶段增量[${index}] 应等于两阶段累计之差`,
      )
    }
    // 阶段 1 的增量 = 它的累计（初始构形为 0）。
    assert.equal(first.incremental.displacements.length, first.cumulative.displacements.length)

    // 线性路径仍然可用（T2 回归）：线性阶段的增量**不含**新结点刚体延伸。
    assert.equal(linLast.cumulative.endForces !== undefined, true, '线性阶段应有端力')
    // 非线性端力缺省 + 警告：不补 0、不拿线性端力顶替。
    assert.equal(gnLast.cumulative.endForces, undefined)
    assert.ok(gnLast.warnings.some((warning) => /端力/.test(warning)))
    assert.ok(gn.warnings !== undefined && gn.warnings.length > 0)
  } finally {
    await nonlinear.dispose()
    await linear.dispose()
  }
})

/* ───────────────────── 验收 5（文档层）：拒绝路径 ───────────────────── */

test('编排验收 5：阶段 + 壳（非线性）在打开文档时就被拒绝，文案可操作', { skip: SKIP }, async () => {
  const document = stagedDocument('nonlinear-static')
  const withShell: ProjectDocument = {
    ...document,
    sections: [
      ...document.sections,
      { id: 9, name: '墙 200', shape: 'rect', params: { b: 0.2, h: 0.2, thickness: 0.2 } },
    ],
    members: [
      ...document.members,
      {
        id: 7,
        kind: 'wall',
        sectionId: 9,
        materialId: 3,
        points: [[0, 0, 0], [3, 0, 0]],
        corners: [[0, 0, 0], [3, 0, 0], [3, 0, 3], [0, 0, 3]],
      },
    ],
    documentStages: [
      { id: 30, name: '第 1 阶段（下柱+墙）', activates: [1, 7], loads: [{ patternId: 10, factor: 1 }] },
      { id: 31, name: '第 2 阶段（上柱）', activates: [2], loads: [{ patternId: 11, factor: 1 }] },
    ],
  }
  const harness = await openHarnessExpectingFailure(withShell)
  await harness.dispose()
})

async function openHarnessExpectingFailure(document: ProjectDocument): Promise<{
  dispose: () => Promise<void>
}> {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const femrs = await ctx.plugin(FemrsSolverPlugin, { femrsModule: femrsModulePath() })
  const dispose = async (): Promise<void> => {
    await femrs.dispose()
    await workbench.dispose()
  }
  try {
    assert.throws(
      () => ctx.structAnalysis.open(document),
      (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.match(error.message, /stage-nonlinear-shell-unsupported/)
        assert.match(error.message, /不支持壳的阶段化/)
        assert.match(error.message, /linear/)
        return true
      },
    )
  } catch (error) {
    await dispose()
    throw error
  }
  return { dispose }
}

test('编排验收 5b：阶段 + p-Δ（无阶段语义）仍被文档层拒绝', { skip: SKIP }, async () => {
  const document = stagedDocument('nonlinear-static')
  const withPDelta: ProjectDocument = {
    ...document,
    analysisConfig: { ...document.analysisConfig!, type: 'p-delta' },
  }
  const harness = await openHarnessExpectingFailure2(withPDelta)
  await harness.dispose()
})

async function openHarnessExpectingFailure2(document: ProjectDocument): Promise<{
  dispose: () => Promise<void>
}> {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const femrs = await ctx.plugin(FemrsSolverPlugin, { femrsModule: femrsModulePath() })
  const dispose = async (): Promise<void> => {
    await femrs.dispose()
    await workbench.dispose()
  }
  try {
    assert.throws(
      () => ctx.structAnalysis.open(document),
      (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.match(error.message, /stage-analysis-type-unsupported/)
        assert.match(error.message, /nonlinear-static/)
        return true
      },
    )
  } catch (error) {
    await dispose()
    throw error
  }
  return { dispose }
}

/* ─────────────────────────── 装配根 ─────────────────────────── */

interface Harness {
  readonly ctx: Context
  readonly runStaged: () => Promise<import('./services.ts').StagedAnalysisRun>
  readonly run: () => Promise<import('./services.ts').AnalysisRun>
  readonly dispose: () => Promise<void>
}

async function openHarness(document: ProjectDocument): Promise<Harness> {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const femrs = await ctx.plugin(FemrsSolverPlugin, { femrsModule: femrsModulePath() })
  const dispose = async (): Promise<void> => {
    await femrs.dispose()
    await workbench.dispose()
  }
  try {
    ctx.structAnalysis.open(document)
    const service = ctx.structAnalysis
    const runStaged = service.runStaged
    if (runStaged === undefined) throw new Error('本次装配没有 runStaged 能力')
    // 非线性静力的一次性 run() 需要一条参考工况；`runStaged` 与它各自独立。
    return {
      ctx,
      runStaged: () => runStaged.call(service),
      run: () => service.run(),
      dispose,
    }
  } catch (error) {
    await dispose()
    throw error
  }
}
