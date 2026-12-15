import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Context } from 'cordis'

import { newGuid } from '@building-in-one/bio-sdk'
import { CONVENTIONS, FORMAT_VERSION_COORDINATE, runChecks } from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  DocumentLoadCase,
  LoadPattern,
  MaterialDef,
  ProjectDocument,
  ProjectDocumentV8,
  FrameSectionDef,
  SolveResult,
  StructSolverService,
} from '@building-in-one/bio-struct-analysis'
import { MultistoryPlugin, STOREY_DRIFT_RATIO_METRIC_ID as MULTISTORY_DRIFT_METRIC_ID } from '@building-in-one/bio-plugin-struct-multistory'
import structWorkbenchPlugin from '@building-in-one/bio-plugin-struct-workbench'

import {
  BENDING_STRENGTH_CHECK_ID,
  CN_BUILDING_CHECKS,
  FRAME_DRIFT_RATIO_CHECK_ID,
  FRAME_DRIFT_RATIO_LIMIT,
  NormCnPlugin,
  PLASTIC_HINGE_CHECK_ID,
  STOREY_DRIFT_RATIO_METRIC_ID,
  storeyDriftRatioLimitCheck,
} from './index.ts'
import { v8Fixture } from './test-support.ts'

/**
 * 装配与**确定性端到端**：cordis 槽位 + 真实编排 + 真实多高层指标，
 * 只把 femrs 换成替身求解器（真机的数值见 `femrs.e2e.test.ts`）。
 *
 * 这样 "层间位移角 → 判据" 的整条链是确定性的：替身按
 * `uX(z) = ratio × z` 造位移，指标再除回层高，得到可手算的 `ratio`。
 *
 * 注意本文件在**测试里** import 了多高层插件，只为装配与对拍常量；
 * `src/checks.ts` 生产代码没有这个依赖（ADR-0018 §四：依赖是数据）。
 */

/* ─────────────────────────── 门式刚架夹具 ─────────────────────────── */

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

/**
 * 门式刚架：两根柱 + 一根梁，柱脚固接，一个 0–4 m 的楼层分组。
 *
 * 楼层分组是判据的必要输入：没有它，层间位移角指标给不出任何结果，
 * 判据会（正确地）整体跳过。
 */
function portalFrameDocument(): ProjectDocumentV8 {
  const patterns: readonly LoadPattern[] = [
    {
      id: 10,
      name: '风载',
      kind: 'wind',
      loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fx: 300_000 } }],
    },
  ]
  const loadCases: readonly DocumentLoadCase[] = [
    { name: '风载', type: 'linear-static', loads: [{ pattern: '风载', factor: 1  }], spec: { type: 'linear-static' } },
  ]

  // 夹具仍用 v6 坐标 / 支座写法（可读性最好），进产品前由构造核心 `v8Fixture` 落成 v7（不经过打开迁移入口）。
  const document: ProjectDocument = {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '门式刚架（规范验算样板）',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: ['multistory'],
    codes: [],
    nextId: 30,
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
    groups: [
      // 1 层：0–4 m。层间位移角按层顶/层底标高上的结点取位移。
      { id: 20, kind: 'storey', name: '1层', order: 0, attributes: { elevation: 0, height: 4 } },
    ],
    supports: [
      { id: 7, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
      { id: 8, target: { kind: 'member-end', member: 2, end: 'i' }, preset: 'fixed' },
    ],
    patterns,
    loadCases,
    loadCombinations: [],
    analysisConfig: {
      
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
  return v8Fixture(document)
}

/**
 * 替身求解器：造一个**已知层间位移角**的位移场。
 *
 * 每个结点的水平位移取 `uX = ratio × z`，于是任意楼层的
 * `|u(顶) − u(底)| / 层高 = ratio`，指标与判据都能被手算核对。
 */
function driftRatioSolver(state: { ratio: number }): StructSolverService {
  return {
    solverId: 'fake-drift',
    solverVersion: '0.0.0-test',
    supportedTypes: ['frame3d'],
    async solve(model: AnalysisModel): Promise<SolveResult> {
      const displacements = new Float64Array(model.nodes.length * model.dofs)
      for (let index = 0; index < model.nodes.length; index++) {
        const node = model.nodes[index]
        const z = node?.coords[2] ?? 0
        displacements[index * model.dofs] = state.ratio * z
      }
      return {
        // v4：结果按 kind 判别（ADR-0024 §1）。
        cases: { 风载: { kind: 'static', result: { displacements } } },
        combinations: {},
        statuses: {},
        problems: {},
        provenance: {
          solverId: 'fake-drift',
          solverVersion: '0.0.0-test',
          inputHash: 'fake-drift-input',
          elementTypes: ['frame3d'],
          timestamp: new Date(0).toISOString(),
        },
      }
    },
  }
}

function closeTo(actual: number | undefined, expected: number): boolean {
  return actual !== undefined && Math.abs(actual - expected) <= 1e-9
}

/* ─────────────────────────── 装配 ─────────────────────────── */

test('规范插件只 inject structChecks：指标是运行时按 id 取的', () => {
  assert.deepEqual(NormCnPlugin.inject, ['structChecks'])
  assert.deepEqual(
    CN_BUILDING_CHECKS.map((spec) => spec.id),
    [FRAME_DRIFT_RATIO_CHECK_ID, BENDING_STRENGTH_CHECK_ID, PLASTIC_HINGE_CHECK_ID],
    '清单按计算书顺序：位移角 → 抗弯强度 → 塑性铰复核',
  )
  assert.equal(CN_BUILDING_CHECKS[0], storeyDriftRatioLimitCheck, '导出的清单必须是同一份规格对象')
})

test('跨包对拍：本插件声明的指标 id 与多高层注册的完全一致', () => {
  // 生产代码不 import 多高层（依赖是数据）；这条用例是唯一的对拍点，
  // 防"两边字面量慢慢漂移"——漂移的表现是判据永远 skipped，而且看起来像没装插件。
  assert.equal(STOREY_DRIFT_RATIO_METRIC_ID, MULTISTORY_DRIFT_METRIC_ID)
})

test('装载后登记进 ctx.structChecks，dispose 时注销', async () => {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)

  assert.equal(ctx.structChecks.has(FRAME_DRIFT_RATIO_CHECK_ID), false)
  const norm = await ctx.plugin(NormCnPlugin)

  assert.equal(ctx.structChecks.get(FRAME_DRIFT_RATIO_CHECK_ID)?.label, '多高层层间位移角限值')
  assert.deepEqual(
    ctx.structAnalysis.checkSpecs().map((spec) => spec.id),
    [FRAME_DRIFT_RATIO_CHECK_ID, BENDING_STRENGTH_CHECK_ID, PLASTIC_HINGE_CHECK_ID],
    '编排层立刻可见（注册表是活的）',
  )

  await norm.dispose()
  assert.equal(ctx.structChecks.has(FRAME_DRIFT_RATIO_CHECK_ID), false)
  assert.deepEqual(ctx.structAnalysis.checkSpecs(), [])

  await workbench.dispose()
})

test('规范插件先于特化装载也正常：判据只是缺指标，不是装载失败', async () => {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  // 先规范、后特化：注册表是活的，顺序不该成为坑。
  const norm = await ctx.plugin(NormCnPlugin)
  assert.deepEqual(
    ctx.structAnalysis.checkSpecs().map((spec) => spec.id),
    [FRAME_DRIFT_RATIO_CHECK_ID, BENDING_STRENGTH_CHECK_ID, PLASTIC_HINGE_CHECK_ID],
  )

  await norm.dispose()
  await workbench.dispose()
})

/* ───────────────────── 无特化：整体跳过（不静默） ───────────────────── */

test('没装 multistory 特化：runChecks 给一条整体 skipped，并说明装哪个插件', async () => {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  ctx.structSolvers.register(driftRatioSolver({ ratio: 0.001 }))
  const norm = await ctx.plugin(NormCnPlugin)

  try {
    // 文档声明了 multistory 但没装插件：check() 只有 warning，run 照常可跑。
    ctx.structAnalysis.open(portalFrameDocument())
    assert.equal(
      ctx.structAnalysis.check().issues.some((issue) => issue.code === 'specialization-missing'),
      true,
      '缺特化必须如实报告',
    )
    await ctx.structAnalysis.run()

    // 只取位移角条文：另外两条（抗弯、塑性铰）在同一份文档上也会产出结论，
    // 本条用例只为验证位移角的 skipped 口径。
    const results = ctx.structAnalysis.runChecks({ checkIds: [FRAME_DRIFT_RATIO_CHECK_ID] })
    assert.equal(results.length, 1)
    assert.equal(results[0]?.verdict, 'skipped')
    assert.match(results[0]?.skipReason ?? '', /bio-plugin-struct-multistory/)
    assert.match(results[0]?.skipReason ?? '', /重新 run\(\)/)
  } finally {
    await norm.dispose()
    await workbench.dispose()
  }
})

/* ─────────────── 确定性端到端：真实指标 + 真实编排 ─────────────── */

test('装上 multistory 后：0.001 rad 判通过，0.003 rad 判不通过（走真实指标与编排）', async () => {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const state = { ratio: 0.001 }
  ctx.structSolvers.register(driftRatioSolver(state))
  const multistory = await ctx.plugin(MultistoryPlugin)
  const norm = await ctx.plugin(NormCnPlugin)

  try {
    ctx.structAnalysis.open(portalFrameDocument())
    assert.equal(ctx.structAnalysis.check().ok, true, '缺特化的问题已随 multistory 装载消失')

    const run = await ctx.structAnalysis.run()
    const passing = ctx.structAnalysis.runChecks({ checkIds: [FRAME_DRIFT_RATIO_CHECK_ID] })

    assert.equal(passing.length, 1, '一个楼层 × 一个工况 = 一条判据')
    const [pass] = passing
    assert.equal(pass?.verdict, 'pass')
    assert.ok(closeTo(pass?.demand, 0.001), `demand 应为 0.001 rad，实际 ${String(pass?.demand)}`)
    assert.equal(pass?.capacity, FRAME_DRIFT_RATIO_LIMIT)
    assert.equal(pass?.unit, 'rad')
    assert.deepEqual(pass?.target, { kind: 'group', id: 20 }, '判据指向楼层分组，不是结点下标')
    assert.equal(pass?.caseName, '风载')
    assert.equal(pass?.inputs['inputHash'], run.inputHash, '判据绑定到这一次求解')
    assert.match(String(pass?.inputs['inputHash']), /^[0-9a-f]{8}$/)

    // 同一份文档、更大的位移：结论必须翻转（判据确实在用指标值，而不是缓存了通过）。
    state.ratio = 0.003
    const second = await ctx.structAnalysis.run()
    const [fail] = ctx.structAnalysis.runChecks({ checkIds: [FRAME_DRIFT_RATIO_CHECK_ID] })
    assert.equal(fail?.verdict, 'fail')
    assert.ok(closeTo(fail?.demand, 0.003), `demand 应为 0.003 rad，实际 ${String(fail?.demand)}`)
    assert.equal(fail?.inputs['inputHash'], second.inputHash)
    // 文档没变，两次求解的输入哈希相同（改的是求解结果本身，不是模型）。
    assert.equal(second.inputHash, run.inputHash)
  } finally {
    await norm.dispose()
    await multistory.dispose()
    await workbench.dispose()
  }
})

test('契约执行边界直接用真实规格也通过（spec 产出满足 checkId/codeVersion/skipReason 约束）', () => {
  const results = runChecks([storeyDriftRatioLimitCheck], {
    document: portalFrameDocument(),
    model: { dofs: 6, nodes: [], elements: [] },
    result: {
      cases: {},
      combinations: {},
      statuses: {},
      problems: {},
      provenance: {
        solverId: 'none',
        solverVersion: '0',
        inputHash: 'none',
        elementTypes: [],
        timestamp: new Date(0).toISOString(),
      },
    },
    metric: () => [],
  })

  assert.equal(results.length, 1)
  assert.equal(results[0]?.verdict, 'skipped')
})
