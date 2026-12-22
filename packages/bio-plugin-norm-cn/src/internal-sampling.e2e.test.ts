import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { Context } from 'cordis'

import { newGuid } from '@building-in-one/bio-sdk'
import {
  combineCaseResultsWithResponseSpectrum,
  CONVENTIONS,
  FORMAT_VERSION_COORDINATE,
  caseResultOf,
  runChecks,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisCase,
  AnalysisModel,
  CaseOutcome,
  CaseResult,
  CheckContext,
  DocumentLoadCase,
  DocumentLoadCombination,
  ElementLocalEndForces,
  LoadPattern,
  MaterialDef,
  ProjectDocument,
  ProjectDocumentV8,
  FrameSectionDef,
  SolveResult,
  SpectrumOutcome,
  StructSolverService,
  Support,
} from '@building-in-one/bio-struct-analysis'
import { FemrsSolverPlugin } from '@building-in-one/bio-struct-solver-femrs'
import structWorkbenchPlugin from '@building-in-one/bio-plugin-struct-workbench'

import {
  BENDING_STRENGTH_CHECK_ID,
  NormCnPlugin,
  steelBendingStrengthCheck,
} from './index.ts'
import { v8Fixture } from './test-support.ts'

/**
 * **沿杆长（跨内）弯矩极值**：`segments=1` 的框架也必须抓到跨中/集中荷载处
 * 的临界截面，不能只读两端端力。
 *
 * 两层：
 *  1. 真机（femrs）端到端：简支均布、悬臂端部荷载、门式刚架、自重、工况/组合，
 *     数值与解析解 / `segments` 细分结果对拍；
 *  2. 判据级 fail-closed：缺工况表、端力与荷载不平衡、含分布力矩、连续加载链
 *     一律 `skipped` + 原因；`runChecks` 不重新求解（solve 只调用一次）。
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

const Q355: MaterialDef = { id: 2, name: 'Q355', kind: 'steel', E: 2.06e11, nu: 0.3, density: 7850 }

/** 6 m 简支梁截面：W = 0.09×0.21²/6 = 6.615e-4 m³，厚 90 mm → f=270 MPa，M_e≈178.6 kN·m。 */
const BEAM_SECTION: FrameSectionDef = { id: 11, name: '梁 90×210', shape: 'rect', params: { b: 0.09, h: 0.21 } }
const COLUMN_SECTION: FrameSectionDef = { id: 12, name: '柱 90×200', shape: 'rect', params: { b: 0.09, h: 0.2 } }

const SPAN = 6
const UDL = 50_000
/** 简支梁均布荷载跨中弯矩 qL²/8（N·m）。 */
const SIMPLE_MIDSPAN = (UDL * SPAN * SPAN) / 8

function relative(actual: number | undefined, expected: number, tolerance: number, label: string): void {
  assert.ok(actual !== undefined && Number.isFinite(actual), `${label}：实际 ${String(actual)} 不是有限数`)
  const error = Math.abs((actual - expected) / expected)
  assert.ok(
    error <= tolerance,
    `${label}：实际 ${actual}、期望 ${expected}，相对误差 ${error.toExponential(3)} > ${tolerance}`,
  )
}

function closeRelative(left: number | undefined, right: number | undefined, tolerance: number, label: string): void {
  assert.ok(left !== undefined && right !== undefined && Number.isFinite(left) && Number.isFinite(right))
  const scale = Math.max(Math.abs(left), Math.abs(right), 1e-30)
  const error = Math.abs(left - right) / scale
  assert.ok(error <= tolerance, `${label}：${left} 与 ${right} 相对差 ${error.toExponential(3)} > ${tolerance}`)
}

function baseDocument(
  members: ProjectDocument['members'],
  supports: readonly Support[],
  patterns: readonly LoadPattern[],
  loadCases: readonly DocumentLoadCase[],
  loadCombinations: readonly DocumentLoadCombination[] = [],
  frameSections: readonly FrameSectionDef[] = [BEAM_SECTION],
): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '跨内弯矩极值测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 60,
    members,
    frameSections,
    surfaceSections: [],
    materials: [Q355],
    groups: [],
    supports,
    patterns,
    loadCases,
    loadCombinations,
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

function beamMember(segments = 1): ProjectDocument['members'][number] {
  return {
    id: 1,
    kind: 'frame',
    name: 'B1',
    sectionId: BEAM_SECTION.id,
    materialId: Q355.id,
    points: [[0, 0, 0], [SPAN, 0, 0]],
    ...(segments > 1 ? { segments } : {}),
    // 简支：两端固接支座 + 两端释放弯曲，端弯矩恒为 0；跨中弯矩必须由跨内重建抓到。
    releases: { i: ['rv', 'rw'], j: ['rv', 'rw'] },
  }
}

const FIXED_LEFT: Support = { id: 7, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' }
const FIXED_RIGHT: Support = { id: 8, target: { kind: 'member-end', member: 1, end: 'j' }, preset: 'fixed' }

function linePattern(id: number, name: string, q: number): LoadPattern {
  return { id, name, kind: 'live', loads: [{ kind: 'line', member: 1, direction: 'local-v', q }] }
}

function staticCase(name: string, pattern: string, factor = 1): DocumentLoadCase {
  return { name, type: 'linear-static', loads: [{ pattern, factor }], spec: { type: 'linear-static' } }
}

function simplySupportedDocument(options: {
  readonly segments?: number
  readonly patterns: readonly LoadPattern[]
  readonly loadCases: readonly DocumentLoadCase[]
  readonly loadCombinations?: readonly DocumentLoadCombination[]
}): ProjectDocumentV8 {
  // 夹具仍用 v6 的坐标写法（可读性最好），进产品前由构造核心 `v8Fixture` 落成 v7（不经过打开迁移入口）：
  // 被测路径必须是 v7 文档（ADR-0056），而不是测试里再投影回 v6。
  return v8Fixture(baseDocument(
    [beamMember(options.segments ?? 1)],
    [FIXED_LEFT, FIXED_RIGHT],
    options.patterns,
    options.loadCases,
    options.loadCombinations ?? [],
  ))
}

/** 跑一次真机求解 + 抗弯验算；调用方负责释放插件。 */
async function solveAndCheck(
  ctx: Context,
  document: ProjectDocumentV8,
): Promise<readonly import('@building-in-one/bio-struct-analysis').CheckResult[]> {
  ctx.structAnalysis.open(document)
  const check = ctx.structAnalysis.check()
  assert.equal(check.ok, true, `文档不应有 error：${JSON.stringify(check.issues)}`)
  const run = await ctx.structAnalysis.run()
  assert.equal(run.solverId, 'femrs')
  return ctx.structAnalysis.runChecks({ checkIds: [BENDING_STRENGTH_CHECK_ID] })
}

/* ─────────────────────────── 真机：简支梁跨中 ─────────────────────────── */

test('真机：6 m 简支均布 50 kN/m、segments=1 → 跨中 |M|=qL²/8、ratio≈1.25 fail，与 segments=4 一致', { skip: SKIP }, async (t) => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) return
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const femrs = await ctx.plugin(FemrsSolverPlugin, { femrsModule: modulePath })
  const norm = await ctx.plugin(NormCnPlugin)
  try {
    const patterns = [linePattern(10, '均布', -UDL)]
    const cases = [staticCase('均布', '均布')]
    const single = await solveAndCheck(ctx, simplySupportedDocument({ patterns, loadCases: cases }))
    assert.equal(single.length, 1)
    const [result] = single
    assert.ok(result)
    assert.equal(result.verdict, 'fail', '跨中 225 kN·m 超过 W·f≈178.6 kN·m，必须 fail')
    relative(result.demand, SIMPLE_MIDSPAN, 1e-9, '跨中 |M| = qL²/8')
    assert.equal(result.inputs['segmentCount'], 1)
    assert.equal(result.inputs['controllingSegmentIndex'], 0)
    relative(result.inputs['controllingAt'] as number | undefined, 0.5, 1e-9, '控制位置 at=L/2')
    relative(result.inputs['controllingX'] as number | undefined, SPAN / 2, 1e-9, '控制位置 x=3 m')
    assert.equal(result.inputs['momentInterpolation'], 'internal', '跨内极值必须由端力+分布荷载重建')
    assert.equal(result.inputs['spanLoadIncluded'], true)
    const ratio = result.inputs['controllingSegmentRatio'] as number
    assert.ok(ratio > 1.2 && ratio < 1.3, `ratio 应≈1.25（实际 ${ratio}）`)
    t.diagnostic(`segments=1：verdict=${result.verdict}、|M|max=${String(result.demand)}、ratio=${ratio}、at=${String(result.inputs['controllingAt'])}`)

    const four = await solveAndCheck(ctx, simplySupportedDocument({ segments: 4, patterns, loadCases: cases }))
    assert.equal(four.length, 1)
    const [segmented] = four
    assert.ok(segmented)
    assert.equal(segmented.verdict, 'fail')
    assert.equal(segmented.inputs['segmentCount'], 4)
    closeRelative(segmented.demand, result.demand, 1e-6, 'segments=1 与 segments=4 的 |M|max')
    closeRelative(
      segmented.inputs['controllingAt'] as number | undefined,
      result.inputs['controllingAt'] as number | undefined,
      1e-6,
      'segments=1 与 segments=4 的控制位置',
    )
    t.diagnostic(`segments=4：|M|max=${String(segmented.demand)}、at=${String(segmented.inputs['controllingAt'])}`)
  } finally {
    await norm.dispose()
    await femrs.dispose()
    await workbench.dispose()
  }
})

/* ─────────────────────────── 真机：悬臂（无跨内荷载） ─────────────────────────── */

test('真机：6 m 悬臂端部 100 kN、segments=1 → 根部 |M|=600 kN·m（无跨内荷载，行为与旧一致）', { skip: SKIP }, async (t) => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) return
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const femrs = await ctx.plugin(FemrsSolverPlugin, { femrsModule: modulePath })
  const norm = await ctx.plugin(NormCnPlugin)
  try {
    const tipLoad = 100_000
    const document = v8Fixture(baseDocument(
      [
        {
          id: 1,
          kind: 'frame',
          name: 'B1',
          sectionId: BEAM_SECTION.id,
          materialId: Q355.id,
          points: [[0, 0, 0], [SPAN, 0, 0]],
        },
      ],
      [FIXED_LEFT],
      [{ id: 10, name: '端部荷载', kind: 'live', loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: -tipLoad } }] }],
      [staticCase('端部荷载', '端部荷载')],
    ))
    const results = await solveAndCheck(ctx, document)
    assert.equal(results.length, 1)
    const [result] = results
    assert.ok(result)
    relative(result.demand, tipLoad * SPAN, 1e-9, '根部 |M| = P·L')
    assert.ok(
      Math.abs((result.inputs['controllingAt'] as number) - 0) <= 1e-9,
      `控制位置应在固定端（at=0，实际 ${String(result.inputs['controllingAt'])}）`,
    )
    assert.equal(result.inputs['momentInterpolation'], 'end-forces', '无跨内荷载时不引入跨内重建')
    assert.equal(result.inputs['spanLoadIncluded'], false)
    assert.equal(result.verdict, 'fail')
    t.diagnostic(`悬臂：|M|max=${String(result.demand)}、at=${String(result.inputs['controllingAt'])}、interp=end-forces`)
  } finally {
    await norm.dispose()
    await femrs.dispose()
    await workbench.dispose()
  }
})

/* ─────────────────────────── 真机：门式刚架 ─────────────────────────── */

function portalFrameDocument(segments: number): ProjectDocumentV8 {
  const members: ProjectDocument['members'] = [
    { id: 1, kind: 'frame', name: 'C1', sectionId: COLUMN_SECTION.id, materialId: Q355.id, points: [[0, 0, 0], [0, 0, 4]] },
    { id: 2, kind: 'frame', name: 'C2', sectionId: COLUMN_SECTION.id, materialId: Q355.id, points: [[SPAN, 0, 0], [SPAN, 0, 4]] },
    {
      id: 3,
      kind: 'frame',
      name: 'B1',
      sectionId: BEAM_SECTION.id,
      materialId: Q355.id,
      points: [[0, 0, 4], [SPAN, 0, 4]],
      ...(segments > 1 ? { segments } : {}),
    },
  ]
  return v8Fixture(baseDocument(
    members,
    [
      { id: 7, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
      { id: 8, target: { kind: 'member-end', member: 2, end: 'i' }, preset: 'fixed' },
    ],
    [{ id: 10, name: '恒载', kind: 'dead', loads: [{ kind: 'line', member: 3, direction: 'local-v', q: -30_000 }] }],
    [staticCase('恒载', '恒载')],
    [],
    [BEAM_SECTION, COLUMN_SECTION],
  ))
}

test('真机：门式刚架梁跨中极值（segments=1 与 4 一致），柱无跨内荷载仍按端弯矩', { skip: SKIP }, async (t) => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) return
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const femrs = await ctx.plugin(FemrsSolverPlugin, { femrsModule: modulePath })
  const norm = await ctx.plugin(NormCnPlugin)
  try {
    const single = await solveAndCheck(ctx, portalFrameDocument(1))
    const four = await solveAndCheck(ctx, portalFrameDocument(4))
    const beamOf = (results: readonly import('@building-in-one/bio-struct-analysis').CheckResult[]) =>
      results.find((result) => result.target?.kind === 'member' && result.target.id === 3)
    const beamSingle = beamOf(single)
    const beamFour = beamOf(four)
    assert.ok(beamSingle && beamFour)
    assert.equal(beamSingle.verdict, 'pass')
    assert.equal(beamSingle.inputs['momentInterpolation'], 'internal')
    const at = beamSingle.inputs['controllingAt'] as number
    assert.ok(at > 0.2 && at < 0.8, `门式刚架梁的控制位置应在跨内（实际 at=${at}）`)
    closeRelative(beamFour.demand, beamSingle.demand, 1e-6, '门式刚架梁 segments=1 与 4 的 |M|max')
    // 柱只有端部节点力（无跨内分布荷载）：跨内不重建，保持旧行为。
    const column = single.find((result) => result.target?.kind === 'member' && result.target.id === 1)
    assert.ok(column)
    assert.equal(column.inputs['momentInterpolation'], 'end-forces')
    t.diagnostic(`门式刚架梁：segments=1 |M|max=${String(beamSingle.demand)} at=${at}；segments=4 |M|max=${String(beamFour.demand)}`)
  } finally {
    await norm.dispose()
    await femrs.dispose()
    await workbench.dispose()
  }
})

/* ─────────────────────────── 真机：自重 ─────────────────────────── */

test('真机：自重（selfWeightMultiplier=1）简支梁跨中 |M|=wL²/8，w=ρ·A·g', { skip: SKIP }, async (t) => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) return
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const femrs = await ctx.plugin(FemrsSolverPlugin, { femrsModule: modulePath })
  const norm = await ctx.plugin(NormCnPlugin)
  try {
    const document = simplySupportedDocument({
      patterns: [{ id: 12, name: '自重', kind: 'dead', selfWeightMultiplier: 1, loads: [] }],
      loadCases: [staticCase('自重', '自重')],
    })
    const results = await solveAndCheck(ctx, document)
    assert.equal(results.length, 1)
    const [result] = results
    assert.ok(result)
    const area = BEAM_SECTION.params['b']! * BEAM_SECTION.params['h']!
    const expected = (Q355.density! * area * 9.80665 * SPAN * SPAN) / 8
    relative(result.demand, expected, 1e-9, '自重跨中 |M| = ρ·A·g·L²/8')
    relative(result.inputs['controllingAt'] as number | undefined, 0.5, 1e-9, '自重跨中位置')
    assert.equal(result.inputs['selfWeightIncluded'], true)
    t.diagnostic(`自重：|M|max=${String(result.demand)} N·m（解析 ${expected}）、自检=${String(result.inputs['selfWeightIncluded'])}`)
  } finally {
    await norm.dispose()
    await femrs.dispose()
    await workbench.dispose()
  }
})

/* ─────────────────────────── 真机：工况 / 组合 ─────────────────────────── */

test('真机：逐工况 + 线性组合的跨中极值各自取自己的控制位置', { skip: SKIP }, async (t) => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) return
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const femrs = await ctx.plugin(FemrsSolverPlugin, { femrsModule: modulePath })
  const norm = await ctx.plugin(NormCnPlugin)
  try {
    const dead = 30_000
    const live = 20_000
    const document = simplySupportedDocument({
      patterns: [linePattern(10, '恒载', -dead), linePattern(11, '活载', -live)],
      loadCases: [staticCase('恒载', '恒载'), staticCase('活载', '活载')],
      loadCombinations: [{ name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 活载: 1.4 } }],
    })
    const results = await solveAndCheck(ctx, document)
    const byCase = new Map(results.map((result) => [result.caseName, result]))
    relative(byCase.get('恒载')?.demand, (dead * SPAN * SPAN) / 8, 1e-9, '恒载跨中 |M|')
    relative(byCase.get('活载')?.demand, (live * SPAN * SPAN) / 8, 1e-9, '活载跨中 |M|')
    relative(byCase.get('基本组合')?.demand, (1.2 * dead * SPAN * SPAN) / 8 + (1.4 * live * SPAN * SPAN) / 8, 1e-9, '组合跨中 |M|')
    for (const [, result] of byCase) {
      relative(result.inputs['controllingAt'] as number | undefined, 0.5, 1e-9, `${String(result.caseName)} 控制位置`)
    }
    t.diagnostic(
      `工况/组合：${[...byCase.values()].map((r) => `${String(r.caseName)}=${String(r.demand)}@${String(r.inputs['controllingAt'])}`).join('；')}`,
    )
  } finally {
    await norm.dispose()
    await femrs.dispose()
    await workbench.dispose()
  }
})

test('真机：envelope / absolute-add 组合按分项工况重建跨内极值', { skip: SKIP }, async (t) => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) return
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const femrs = await ctx.plugin(FemrsSolverPlugin, { femrsModule: modulePath })
  const norm = await ctx.plugin(NormCnPlugin)
  try {
    const dead = 30_000
    const live = 20_000
    const document = simplySupportedDocument({
      patterns: [linePattern(10, '恒载', -dead), linePattern(11, '活载', -live)],
      loadCases: [staticCase('恒载', '恒载'), staticCase('活载', '活载')],
      loadCombinations: [
        { name: '包络组合', kind: 'envelope', factors: { 恒载: 1, 活载: 1 } },
        { name: '绝对组合', kind: 'absolute-add', factors: { 恒载: 1, 活载: 1 } },
      ],
    })
    const results = await solveAndCheck(ctx, document)
    const byCase = new Map(results.map((result) => [result.caseName, result]))
    // envelope：逐点取 |M| 最大的一支 ⇒ 跨中 = max(135, 90) = 135 kN·m。
    relative(byCase.get('包络组合')?.demand, (dead * SPAN * SPAN) / 8, 1e-9, 'envelope 组合跨中 |M|')
    // absolute-add：Σ|Mᵢ(x)| ⇒ 跨中 = 135 + 90 = 225 kN·m。
    relative(byCase.get('绝对组合')?.demand, ((dead + live) * SPAN * SPAN) / 8, 1e-9, 'absolute-add 组合跨中 |M|')
    assert.equal(byCase.get('包络组合')?.inputs['demandSource'], 'combination')
    assert.equal(byCase.get('绝对组合')?.inputs['demandSource'], 'combination')
    relative(byCase.get('包络组合')?.inputs['controllingAt'] as number | undefined, 0.5, 1e-9, 'envelope 控制位置')
    relative(byCase.get('绝对组合')?.inputs['controllingAt'] as number | undefined, 0.5, 1e-9, 'absolute-add 控制位置')
    t.diagnostic(
      `组合：包络=${String(byCase.get('包络组合')?.demand)}、绝对相加=${String(byCase.get('绝对组合')?.demand)}（均 @0.5）`,
    )
  } finally {
    await norm.dispose()
    await femrs.dispose()
    await workbench.dispose()
  }
})

/* ───────────────────── 判据级 fail-closed（不依赖 wasm） ───────────────────── */

const UNIT_MODEL: AnalysisModel = {
  dofs: 6,
  nodes: [
    { id: 1, coords: [0, 0, 0] },
    { id: 2, coords: [SPAN, 0, 0] },
  ],
  elements: [
    { id: 1, type: 'frame3d', nodes: [1, 2], material: 'Q355', props: { sectionId: `sec-${BEAM_SECTION.id}` } },
  ],
}

const UNIT_DOCUMENT: ProjectDocumentV8 = v8Fixture(
  baseDocument([beamMember()], [FIXED_LEFT, FIXED_RIGHT], [], []),
)

function unitResult(cases: Record<string, CaseResult>): SolveResult {
  const solved: Record<string, CaseOutcome> = {}
  for (const [name, value] of Object.entries(cases)) solved[name] = { kind: 'static', result: value }
  return {
    cases: solved,
    combinations: {},
    statuses: {},
    problems: {},
    provenance: {
      solverId: 'unit',
      solverVersion: '0',
      inputHash: 'unit',
      elementTypes: ['frame3d'],
      timestamp: '2026-11-26T00:00:00+08:00',
    },
  }
}

/** 12 元组端力：i 端弯矩取负、j 端取正；`vzI`/`vyI` 是 i 端局部剪力。 */
function unitEndForces(options: {
  myI?: number
  myJ?: number
  mzI?: number
  mzJ?: number
  vzI?: number
  vyI?: number
}): ElementLocalEndForces {
  const values = new Float64Array(12)
  values[4] = -(options.myI ?? 0)
  values[10] = options.myJ ?? 0
  values[5] = -(options.mzI ?? 0)
  values[11] = options.mzJ ?? 0
  values[2] = options.vzI ?? 0
  values[1] = options.vyI ?? 0
  return {
    values,
    offsets: Uint32Array.from([0, 12]),
    elementIds: Uint32Array.from([1]),
    bases: ['local'],
    types: ['frame3d'],
  }
}

function rsaSpectrumOf(amplitude: ElementLocalEndForces): SpectrumOutcome {
  return {
    method: 'SRSS',
    dampingRatio: 0.05,
    modesUsed: 1,
    massRatioByDir: [1, 0, 0],
    targetMassRatio: 0.9,
    periodRange: { min: 1, max: 1 },
    byDirection: [],
    combined: Float64Array.from(Array.from(amplitude.values)),
    directionalFactors: [{ dir: 0, factor: 1 }],
    warnings: [],
    amplitude: { endForces: amplitude, omissions: [] },
  }
}

function unitContext(model: AnalysisModel, result: SolveResult): CheckContext {
  return { document: UNIT_DOCUMENT, model, result, metric: () => [] }
}

function spanCase(name: string, overrides: Partial<AnalysisCase> = {}): AnalysisCase {
  const base = {
    name,
    type: 'linear-static' as const,
    spec: { type: 'linear-static' as const },
    elementLoads: [{ element: 1, components: [0, -UDL, 0, 0, 0, 0] }],
    ...overrides,
  }
  return base as AnalysisCase
}

test('判据：含 RSA 包络 + 跨中均布荷载只对 S 做平衡重建，再叠加 |M| 幅值 R（F-03）', () => {
  const staticResult: CaseResult = {
    localEndForces: unitEndForces({ mzI: 0, mzJ: 0, vyI: (UDL * SPAN) / 2 }),
  }
  // 幅值表逐分量非负：原始下标 5（−mzI）与 11（mzJ）各 10 kN·m，i 端剪力下标 1 为 20 kN。
  const amplitude = unitEndForces({ mzI: -10_000, mzJ: 10_000, vyI: 20_000 })
  const envelope = combineCaseResultsWithResponseSpectrum(
    { name: 'E1', kind: 'linear-add', factors: { 恒载: 1, RSA1: 1 } },
    { staticResults: { 恒载: staticResult }, spectra: { RSA1: rsaSpectrumOf(amplitude) } },
  )
  const model: AnalysisModel = {
    ...UNIT_MODEL,
    cases: [
      spanCase('恒载'),
      {
        name: 'RSA1',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads: [],
      } as AnalysisCase,
    ],
    combinations: [
      { name: 'E1', kind: 'linear-add', factors: { 恒载: 1, RSA1: 1 } },
    ] as readonly DocumentLoadCombination[],
  }
  const result: SolveResult = {
    ...unitResult({ 恒载: staticResult }),
    combinations: { E1: envelope },
  }
  const results = runChecks([steelBendingStrengthCheck], {
    document: UNIT_DOCUMENT,
    model,
    result,
    metric: () => [],
  })
  const envelopeResult = results.find((item) => item.caseName?.startsWith('E1'))
  assert.ok(envelopeResult !== undefined, '含 RSA 的包络组合应产出抗弯验算结论')
  assert.notEqual(envelopeResult.verdict, 'skipped', 'S 是平衡静力状态，不得因 min/max 端力不闭合而跳过')
  // 静力均值 S 的跨中 |M|=qL²/8，再叠加 R 的端弯矩幅值 10 kN·m。
  relative(envelopeResult.demand, SIMPLE_MIDSPAN + 10_000, 1e-9, 'S 跨中弯矩 + R 幅值')
})

test('判据：模型没有工况表 → skipped（不假设荷载为零）', () => {
  // 用**没有两端弯曲释放**的构件：否则会先命中"只受轴力"跳过，测不到荷载表缺失。
  const [sourceMember] = UNIT_DOCUMENT.members
  assert.ok(sourceMember !== undefined)
  const { releases: _releases, ...withoutReleases } = sourceMember
  const document: ProjectDocumentV8 = { ...UNIT_DOCUMENT, members: [withoutReleases] }
  const result = unitResult({ 恒载: { localEndForces: unitEndForces({ mzI: 0, mzJ: 0 }) } })
  const [first] = runChecks([steelBendingStrengthCheck], {
    document,
    model: UNIT_MODEL,
    result,
    metric: () => [],
  })
  assert.equal(first?.verdict, 'skipped')
  assert.match(first?.skipReason ?? '', /没有工况表/)
})

test('判据：端力与重建的分布荷载不平衡 → skipped（不自带过时/错误荷载）', () => {
  // 模型说施加了 50 kN/m 均布，但端力剪力是 0：M(L)=0 与另一端 0 的平衡对不上。
  const model: AnalysisModel = { ...UNIT_MODEL, cases: [spanCase('恒载')] }
  const result = unitResult({ 恒载: { localEndForces: unitEndForces({ mzI: 0, mzJ: 0, vyI: 0 }) } })
  const [first] = runChecks([steelBendingStrengthCheck], unitContext(model, result))
  assert.equal(first?.verdict, 'skipped')
  assert.match(first?.skipReason ?? '', /不平衡/)
})

test('判据：单元荷载含分布弯矩 my → skipped（重建公式没有该分量）', () => {
  const model: AnalysisModel = {
    ...UNIT_MODEL,
    cases: [spanCase('恒载', {
      elementLoads: [{ element: 1, components: [0, -UDL, 0, 0, 1_000, 0] }],
    } as Partial<AnalysisCase>)],
  }
  const result = unitResult({ 恒载: { localEndForces: unitEndForces({ vyI: (UDL * SPAN) / 2 }) } })
  const [first] = runChecks([steelBendingStrengthCheck], unitContext(model, result))
  assert.equal(first?.verdict, 'skipped')
  assert.match(first?.skipReason ?? '', /不重建的分量/)
})

test('判据：连续加载链（continuesFrom）→ skipped（端力含累计荷载）', () => {
  const model: AnalysisModel = {
    ...UNIT_MODEL,
    cases: [spanCase('非线性', { continuesFrom: '前序工况' } as Partial<AnalysisCase>)],
  }
  const result = unitResult({ 非线性: { localEndForces: unitEndForces({ mzI: 0, mzJ: 0 }) } })
  const [first] = runChecks([steelBendingStrengthCheck], unitContext(model, result))
  assert.equal(first?.verdict, 'skipped')
  assert.match(first?.skipReason ?? '', /连续加载链/)
})

test('判据：结果里有工况、模型工况表里没有它 → skipped（不猜荷载）', () => {
  const model: AnalysisModel = { ...UNIT_MODEL, cases: [spanCase('另一个工况')] }
  const result = unitResult({ 恒载: { localEndForces: unitEndForces({ mzI: 0, mzJ: 0 }) } })
  const [first] = runChecks([steelBendingStrengthCheck], unitContext(model, result))
  assert.equal(first?.verdict, 'skipped')
  assert.match(first?.skipReason ?? '', /没有名为「恒载」的工况/)
})

test('判据：跨内极值与端力一致（简支均布手算 qL²/8），不依赖求解器', () => {
  const model: AnalysisModel = { ...UNIT_MODEL, cases: [spanCase('恒载')] }
  const result = unitResult({
    恒载: { localEndForces: unitEndForces({ mzI: 0, mzJ: 0, vyI: (UDL * SPAN) / 2 }) },
  })
  const [first] = runChecks([steelBendingStrengthCheck], unitContext(model, result))
  assert.ok(first)
  assert.notEqual(first.verdict, 'skipped', '完整的端力 + 荷载应能给出结论')
  relative(first.demand, SIMPLE_MIDSPAN, 1e-12, '手算简支跨中 |M|')
  relative(first.inputs['controllingAt'] as number | undefined, 0.5, 1e-12, '控制位置 at=0.5')
})

test('判据：梯形荷载（ramp）的跨内极值 x=L/√3、|M|=q₀L²/(9√3)', () => {
  const q0 = 40_000
  const model: AnalysisModel = {
    ...UNIT_MODEL,
    cases: [spanCase('三角荷载', {
      elementLoads: [{ element: 1, components: [0, 0, 0, 0, 0, 0], ramp: [0, -q0, 0, 0, 0, 0] }],
    } as Partial<AnalysisCase>)],
  }
  // 三角度荷载（i 端 0 → j 端 q₀）的简支反力：i 端 R=q₀L/6（向上）。
  const result = unitResult({
    三角荷载: { localEndForces: unitEndForces({ mzI: 0, mzJ: 0, vyI: (q0 * SPAN) / 6 }) },
  })
  const [first] = runChecks([steelBendingStrengthCheck], unitContext(model, result))
  assert.ok(first)
  assert.notEqual(first.verdict, 'skipped')
  relative(first.demand, (q0 * SPAN * SPAN) / (9 * Math.sqrt(3)), 1e-12, '三角度荷载 |M|max')
  relative(first.inputs['controllingAt'] as number | undefined, 1 / Math.sqrt(3), 1e-12, '三角度荷载控制位置 x=L/√3')
})

test('判据：弱轴弯曲（局部 w 荷载、My/Mv 控制）同样取跨内极值', () => {
  const q = 20_000
  const model: AnalysisModel = {
    ...UNIT_MODEL,
    cases: [spanCase('弱轴均布', {
      elementLoads: [{ element: 1, components: [0, 0, -q, 0, 0, 0] }],
    } as Partial<AnalysisCase>)],
  }
  const result = unitResult({
    弱轴均布: { localEndForces: unitEndForces({ myI: 0, myJ: 0, vzI: (q * SPAN) / 2 }) },
  })
  const [first] = runChecks([steelBendingStrengthCheck], unitContext(model, result))
  assert.ok(first)
  assert.notEqual(first.verdict, 'skipped')
  assert.equal(first.inputs['controllingAxis'], 'my', '弱轴截面模量更小，My 控制')
  relative(first.demand, (q * SPAN * SPAN) / 8, 1e-12, '弱轴跨中 |M|=qL²/8')
  relative(first.inputs['controllingAt'] as number | undefined, 0.5, 1e-12, '弱轴控制位置 at=0.5')
})

test('判据：二阶（p-delta）结果没有跨内荷载也不能按端弯矩直线插值 → 平衡自检失败则 skipped', () => {
  // 二阶结果的内力含几何刚度：端力通常不满足参考构形静力（这里用一段
  // "端弯矩与剪力对不上"的端力模拟），不能退化成两端弯矩直线。
  const pDeltaCase = {
    name: '二阶',
    type: 'nonlinear-static' as const,
    spec: {
      type: 'nonlinear-static' as const,
      numSteps: 10,
      maxIterations: 20,
      tolerance: 1e-6,
      loadApplication: 'full' as const,
      solution: 'p-delta' as const,
    },
    elementLoads: [],
  }
  // 用没有端部弯曲释放的构件（否则会先命中"只受轴力"跳过）。
  const [sourceMember] = UNIT_DOCUMENT.members
  assert.ok(sourceMember !== undefined)
  const { releases: _releases, ...withoutReleases } = sourceMember
  const document: ProjectDocumentV8 = { ...UNIT_DOCUMENT, members: [withoutReleases] }
  const model: AnalysisModel = { ...UNIT_MODEL, cases: [pDeltaCase as AnalysisCase] }
  const result = unitResult({ 二阶: { localEndForces: unitEndForces({ mzI: 1_000, mzJ: 2_000, vyI: 0 }) } })
  const [first] = runChecks([steelBendingStrengthCheck], { document, model, result, metric: () => [] })
  assert.equal(first?.verdict, 'skipped')
  assert.match(first?.skipReason ?? '', /不平衡/)
})

test('判据：跨内有分布荷载 + 端部刚臂 → skipped（按结点距离重建会算错跨度）', () => {
  const model: AnalysisModel = {
    ...UNIT_MODEL,
    elements: [
      {
        id: 1,
        type: 'frame3d',
        nodes: [1, 2],
        material: 'Q355',
        props: { sectionId: `sec-${BEAM_SECTION.id}`, offI: [0.1, 0, 0] },
      },
    ],
    cases: [spanCase('恒载')],
  }
  const result = unitResult({
    恒载: { localEndForces: unitEndForces({ mzI: 0, mzJ: 0, vyI: (UDL * SPAN) / 2 }) },
  })
  const [first] = runChecks([steelBendingStrengthCheck], unitContext(model, result))
  assert.equal(first?.verdict, 'skipped')
  assert.match(first?.skipReason ?? '', /刚臂/)
})

/* ─────────────────── 不重复求解（性能 / 架构约束） ─────────────────── */

test('runChecks 不重新求解：solve() 只被 run() 调用一次（跨内重建是纯后处理）', async () => {
  const state = { solveCalls: 0 }
  const fakeSolver: StructSolverService = {
    solverId: 'fake-noresolve',
    solverVersion: '0',
    supportedTypes: ['frame3d'],
    async solve(model: AnalysisModel): Promise<SolveResult> {
      state.solveCalls += 1
      const result: CaseResult = {
        localEndForces: unitEndForces({ mzI: 0, mzJ: 0, vyI: (UDL * SPAN) / 2 }),
      }
      const cases: Record<string, CaseOutcome> = {}
      for (const loadCase of model.cases ?? []) cases[loadCase.name] = { kind: 'static', result }
      return {
        cases,
        combinations: {},
        statuses: {},
        problems: {},
        provenance: {
          solverId: 'fake-noresolve',
          solverVersion: '0',
          inputHash: 'fake',
          elementTypes: ['frame3d'],
          timestamp: '2026-11-26T00:00:00+08:00',
        },
      }
    },
  }
  const document = simplySupportedDocument({
    patterns: [linePattern(10, '均布', -UDL)],
    loadCases: [staticCase('均布', '均布')],
  })
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const registration = ctx.structSolvers.register(fakeSolver)
  const norm = await ctx.plugin(NormCnPlugin)
  try {
    ctx.structAnalysis.open(document)
    await ctx.structAnalysis.run()
    assert.equal(state.solveCalls, 1, 'run() 只求解一次')
    const results = ctx.structAnalysis.runChecks({ checkIds: [BENDING_STRENGTH_CHECK_ID] })
    assert.equal(state.solveCalls, 1, 'runChecks() 不得为了跨内采样重新求解')
    assert.equal(results.length, 1)
    relative(results[0]?.demand, SIMPLE_MIDSPAN, 1e-12, '替身求解器下的手算跨中 |M|')
  } finally {
    registration.dispose()
    await norm.dispose()
    await workbench.dispose()
  }
})

/* ─────────────────── 两端释放但跨内无荷载：仍跳过 ─────────────────── */

test('判据：两端释放 rv+rw 且跨内无横向荷载 → 仍按只受轴力 skipped（不是 0 弯矩通过）', () => {
  const model: AnalysisModel = { ...UNIT_MODEL, cases: [spanCase('恒载', { elementLoads: [] } as Partial<AnalysisCase>)] }
  const result = unitResult({ 恒载: { localEndForces: unitEndForces({ mzI: 0, mzJ: 0 }) } })
  const [first] = runChecks([steelBendingStrengthCheck], unitContext(model, result))
  assert.equal(first?.verdict, 'skipped')
  assert.match(first?.skipReason ?? '', /只受轴力/)
})

test('判据：两端释放但跨内有横向荷载 → 按简支梁验算（不再当成只受轴力）', () => {
  const model: AnalysisModel = { ...UNIT_MODEL, cases: [spanCase('恒载')] }
  const result = unitResult({
    恒载: { localEndForces: unitEndForces({ mzI: 0, mzJ: 0, vyI: (UDL * SPAN) / 2 }) },
  })
  const [first] = runChecks([steelBendingStrengthCheck], unitContext(model, result))
  assert.ok(first)
  assert.notEqual(first.verdict, 'skipped')
})

/* 让 `caseResultOf` 的 import 被使用（同时钉住真实求解结果可被按名取出）。 */
test('测试辅助：caseResultOf 能按工况名取出真机结果', { skip: SKIP }, async () => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) return
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const femrs = await ctx.plugin(FemrsSolverPlugin, { femrsModule: modulePath })
  try {
    const document = simplySupportedDocument({
      patterns: [linePattern(10, '均布', -UDL)],
      loadCases: [staticCase('均布', '均布')],
    })
    ctx.structAnalysis.open(document)
    const run = await ctx.structAnalysis.run()
    const result = caseResultOf(run.result, '均布')
    assert.ok(result?.localEndForces)
  } finally {
    await femrs.dispose()
    await workbench.dispose()
  }
})
