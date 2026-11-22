import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { Context } from 'cordis'

import { BioService, newGuid, runTool } from '@zhuoju36/bio-sdk'
import type { ToolDescriptor, ToolExecution, ToolOutcome } from '@zhuoju36/bio-sdk'
import {
  CONVENTIONS,
  FORMAT_VERSION,
  elementStressExtremes,
  envelopeElementForces,
} from '@zhuoju36/bio-struct-analysis'
import type {
  AnalysisModel,
  CaseResult,
  DocumentLoadCase,
  ElementLocalEndForces,
  LoadPattern,
  MaterialDef,
  ProjectDocument,
  SectionDef,
  Support,
} from '@zhuoju36/bio-struct-analysis'
import structWorkbenchPlugin from '@zhuoju36/bio-plugin-struct-workbench'
import { FRAME_DRIFT_RATIO_CHECK_ID, NormCnPlugin } from '@zhuoju36/bio-plugin-norm-cn'
import { FemrsSolverPlugin } from '@zhuoju36/bio-struct-solver-femrs'

import StructToolsPlugin from './index.ts'

/**
 * 真机集成：**真实 femrs 内核 + 真实规范插件**，走完整条工具链
 *
 * ```
 * ctx.bio.tools['struct.run']  → workbench → femrs
 * ctx.bio.tools['struct.check'] → workbench → norm-cn（缺 multistory 指标）
 * ```
 *
 * 替身测试证明"摘要与错误语义接对了"，证明不了"工具接出来的这份 IR 真能被
 * 内核算对"。这一条只断言**工具输出与原始结果一致**，以及"全部跳过不许
 * 冒充通过"在真实插件组合下仍然成立。
 *
 * wasm 产物是构建物、不入库：找不到时整条跳过（显式给了却不存在 → 直接失败）。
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
 * 完全没给且探测不到 → 跳过。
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

/** 与 `bio-plugin-struct-workbench/src/femrs.integration.test.ts` 同一份门式刚架。 */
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

/** 两根柱（1/2）+ 一根梁（3），柱脚固接；恒载梁上均布、风载柱顶结点力。 */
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
    name: '门式刚架（struct-tools 真机集成）',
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

/* ─────────────────────────── 工具调用 ─────────────────────────── */

const AGENT: ToolExecution = { callId: 'femrs-integration', caller: 'agent' }

interface Extremum {
  readonly value: number
  readonly componentIndex: number
  readonly unit: string
}

interface ExtremumPair {
  readonly translation?: Extremum
  readonly rotation?: Extremum
}

interface RunCase {
  readonly caseName: string
  readonly maxDisplacement?: ExtremumPair
  readonly maxReaction?: ExtremumPair
  readonly maxBendingMoment?: EndForceExtremum
  readonly maxAxialForce?: EndForceExtremum
  /** 给不出端力极值时的原因（缺端力 / 全部单元都不能按局部 12 元组解释）。 */
  readonly elementForcesNote?: string
}

/** 工具输出的端力极值：值 + 12 元组下标 + 单元 id + 单位。 */
interface EndForceExtremum {
  readonly value: number
  readonly componentIndex: number
  readonly elementId: number
  readonly unit: string
}

interface RunOutput {
  readonly solverId: string
  readonly inputHash: string
  readonly stale: boolean
  readonly note: string
  readonly cases: readonly RunCase[]
}

interface CheckOutput {
  readonly verdict: 'none' | 'pass' | 'fail'
  readonly total: number
  readonly pass: number
  readonly fail: number
  readonly skipped: number
  readonly summary: string
  readonly checks: readonly {
    readonly checkId: string
    readonly verdict: 'pass' | 'fail' | 'skipped'
    readonly skipReason?: string
  }[]
}

interface QueryOutput {
  readonly hasResult: boolean
  readonly stale: boolean
  readonly inputHash?: string
}

function outcomeValue(outcome: ToolOutcome, label: string): unknown {
  if (!outcome.ok) assert.fail(`${label} 应成功，实际失败：${outcome.error}`)
  return outcome.value
}

/**
 * 独立重算"平动/转动各自绝对值最大的分量"——与工具实现无关的第二份算法，
 * 用来对拍摘要。`dofs` 来自本次求解的 IR，分类规则与契约一致：`下标 % dofs < 3` 是平动。
 */
function expectedExtrema(
  values: Float64Array | undefined,
  dofs: number,
): { readonly translation?: { value: number; componentIndex: number }; readonly rotation?: { value: number; componentIndex: number } } | undefined {
  if (values === undefined || values.length === 0) return undefined
  let translation: { value: number; componentIndex: number } | undefined
  let rotation: { value: number; componentIndex: number } | undefined
  for (let position = 0; position < values.length; position++) {
    const value = values[position]
    if (value === undefined || !Number.isFinite(value)) continue
    const magnitude = Math.abs(value)
    if (position % dofs < 3) {
      if (translation === undefined || magnitude > translation.value) {
        translation = { value: magnitude, componentIndex: position }
      }
    } else if (rotation === undefined || magnitude > rotation.value) {
      rotation = { value: magnitude, componentIndex: position }
    }
  }
  if (translation === undefined && rotation === undefined) return undefined
  return {
    ...(translation === undefined ? {} : { translation }),
    ...(rotation === undefined ? {} : { rotation }),
  }
}

/** 给独立算出的极值补上单位，便于与工具输出直接 deepEqual。 */
function withUnits(
  extrema:
    | {
        readonly translation?: { value: number; componentIndex: number }
        readonly rotation?: { value: number; componentIndex: number }
      }
    | undefined,
  units: { readonly translation: string; readonly rotation: string },
): ExtremumPair | undefined {
  if (extrema === undefined) return undefined
  return {
    ...(extrema.translation === undefined
      ? {}
      : { translation: { ...extrema.translation, unit: units.translation } }),
    ...(extrema.rotation === undefined
      ? {}
      : { rotation: { ...extrema.rotation, unit: units.rotation } }),
  }
}

/**
 * 独立重算"端力里绝对值最大的端弯矩/轴力"——与工具实现无关的第二份算法。
 *
 * 只统计 `bases[i] === 'local' && types[i] === 'frame3d'` 的段：frame3d 的
 * 12 元组里端弯矩在 4/5/10/11、轴力取 6（内核约定 `+local[6]` 为拉力）；
 * 其它口径/类型的段跳过（与工具规则一致）。跨单元、跨分量都按 |值| 取最大，
 * `>` 保留先出现者。
 */
function expectedEndForceExtrema(endForces: ElementLocalEndForces | undefined): {
  readonly maxBendingMoment?: EndForceExtremum
  readonly maxAxialForce?: EndForceExtremum
} {
  if (endForces === undefined) return {}
  const { values, offsets, elementIds, bases, types } = endForces
  let maxBendingMoment: EndForceExtremum | undefined
  let maxAxialForce: EndForceExtremum | undefined

  for (let elementIndex = 0; elementIndex < elementIds.length; elementIndex++) {
    const start = offsets[elementIndex]!
    const end = offsets[elementIndex + 1]!
    if (bases[elementIndex] !== 'local' || types[elementIndex] !== 'frame3d') continue
    if (end - start !== 12) continue
    const elementId = elementIds[elementIndex]!
    for (const componentIndex of [4, 5, 10, 11]) {
      const value = values[start + componentIndex]!
      if (maxBendingMoment === undefined || Math.abs(value) > Math.abs(maxBendingMoment.value)) {
        maxBendingMoment = { value, componentIndex, elementId, unit: 'N·m' }
      }
    }
    const axial = values[start + 6]!
    if (maxAxialForce === undefined || Math.abs(axial) > Math.abs(maxAxialForce.value)) {
      maxAxialForce = { value: axial, componentIndex: 6, elementId, unit: 'N' }
    }
  }

  return {
    ...(maxBendingMoment === undefined ? {} : { maxBendingMoment }),
    ...(maxAxialForce === undefined ? {} : { maxAxialForce }),
  }
}

/* ─────────────────────────── 真机 ─────────────────────────── */

test('真机：门式刚架经 struct.run 求解、struct.check 全跳过（不冒充通过）', { skip: SKIP }, async (t) => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) {
    // 只为类型收窄：SKIP 已经保证走到这里时一定有路径。
    t.skip('未找到 femrs 产物')
    return
  }

  const ctx = new Context()
  await ctx.plugin(BioService)
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const femrs = await ctx.plugin(FemrsSolverPlugin, { femrsModule: modulePath })
  const norm = await ctx.plugin(NormCnPlugin)
  const toolsPlugin = await ctx.plugin(StructToolsPlugin)

  const requireTool = (name: string): ToolDescriptor => {
    const tool = ctx.bio.tools.get(name)
    assert.ok(tool !== undefined, `ctx.bio.tools 里应有 ${name}`)
    return tool
  }

  try {
    const document = portalFrameDocument()
    ctx.structAnalysis.open(document)
    assert.equal(ctx.structAnalysis.check().ok, true, '门式刚架不应有 error 级问题')

    /* ── struct.run：真实内核 ── */
    const runOutcome = await runTool(requireTool('struct.run'), {}, AGENT)
    const runValue = outcomeValue(runOutcome, 'struct.run') as RunOutput
    const run = ctx.structAnalysis.result()
    assert.ok(run !== undefined, 'struct.run 之后工作台应有结果')

    assert.equal(runValue.solverId, 'femrs')
    assert.match(runValue.inputHash, /^[0-9a-f]{8}$/)
    assert.equal(runValue.inputHash, run.inputHash)
    assert.equal(runValue.stale, false)
    assert.equal(run.dofs, 6, '门式刚架是 frame3d：每结点 6 自由度，平动/转动都该有')
    assert.deepEqual(
      runValue.cases.map((item) => item.caseName).sort(),
      ['基本组合', '恒载', '风载'].sort(),
      '未指定 caseName 时应覆盖全部工况与组合',
    )

    // 摘要必须与原始数组一致：工具不得自己造数，也不得错位读取。
    for (const item of runValue.cases) {
      const raw: CaseResult | undefined = run.result.cases[item.caseName]
      assert.ok(raw !== undefined, `原始结果里应有工况 ${item.caseName}`)
      assert.deepEqual(
        item.maxDisplacement,
        withUnits(expectedExtrema(raw.displacements, run.dofs), { translation: 'm', rotation: 'rad' }),
      )
      assert.deepEqual(
        item.maxReaction,
        withUnits(expectedExtrema(raw.reactions, run.dofs), { translation: 'N', rotation: 'N·m' }),
      )

      // 端力摘要同样必须与原始端力数组一致（工具不得自己造数或错位读取）。
      const expectedEndForces = expectedEndForceExtrema(raw.localEndForces)
      assert.ok(raw.localEndForces !== undefined, `真机结果应带端力（${item.caseName}）`)
      assert.deepEqual(item.maxBendingMoment, expectedEndForces.maxBendingMoment)
      assert.deepEqual(item.maxAxialForce, expectedEndForces.maxAxialForce)
      t.diagnostic(
        `struct.run/${item.caseName}: ` +
          `端弯矩 ${item.maxBendingMoment?.value ?? '（无）'} N·m（单元 ${item.maxBendingMoment?.elementId ?? '-'} 分量 ${item.maxBendingMoment?.componentIndex ?? '-'}），` +
          `轴力 ${item.maxAxialForce?.value ?? '（无）'} N（拉正）`,
      )
      t.diagnostic(
        `struct.run/${item.caseName}: ` +
          `max|u|=${item.maxDisplacement?.translation?.value ?? '（无平动）'} m / ` +
          `${item.maxDisplacement?.rotation?.value ?? '（无转动）'} rad；` +
          `max|R|=${item.maxReaction?.translation?.value ?? '（无平动）'} N / ` +
          `${item.maxReaction?.rotation?.value ?? '（无转动）'} N·m`,
      )
    }
    t.diagnostic(`struct.run: inputHash=${runValue.inputHash} note=${runValue.note}`)
    // 报告用的真实摘要片段（一条工况的 JSON）。
    t.diagnostic(`struct.run 摘要片段: ${JSON.stringify(runValue.cases[0])}`)

    /* ── struct.query_result：与刚刚的结果同源 ── */
    const query = outcomeValue(
      await runTool(requireTool('struct.query_result'), {}, AGENT),
      'struct.query_result',
    ) as QueryOutput
    assert.equal(query.hasResult, true)
    assert.equal(query.stale, false)
    assert.equal(query.inputHash, runValue.inputHash)

    /* ── struct.check：缺 multistory 指标 → 真实规范插件给出全部跳过 ── */
    // 规范插件会登记多条判据（层间位移角 + 钢梁抗弯 + 塑性铰复核），
    // 所以这里**不硬编码 total/skipped**（那样每加一条判据就得改测试），
    // 而是按 checkId 精确取那条"缺 multistory 指标"的结论，
    // 并另断言整体"全部跳过不能读成通过"。
    const checkOutcome = await runTool(
      requireTool('struct.check'),
      { checkIds: [FRAME_DRIFT_RATIO_CHECK_ID] },
      AGENT,
    )
    const checkValue = outcomeValue(checkOutcome, 'struct.check') as CheckOutput

    assert.equal(checkValue.verdict, 'none', '全部跳过不能读成通过')
    assert.equal(checkValue.pass, 0)
    assert.equal(checkValue.fail, 0)
    assert.equal(checkValue.total, 1, '按 checkId 过滤后只应有这一条结论')
    assert.equal(checkValue.skipped, 1)
    assert.match(checkValue.summary, /全部跳过/)
    assert.equal(checkValue.checks[0]?.checkId, FRAME_DRIFT_RATIO_CHECK_ID)
    assert.equal(checkValue.checks[0]?.verdict, 'skipped', '缺数据必须是 skipped，不是 pass')
    assert.match(
      checkValue.checks[0]?.skipReason ?? '',
      /multistory/,
      '跳过原因要指向缺哪个插件，而不是一条没有解释的"跳过"',
    )

    // 不过滤时：新增的判据也各自给出结论（同样不冒充通过），
    // 且报告里能同时看到三条 checkId——但不硬编码条数。
    const allOutcome = await runTool(requireTool('struct.check'), {}, AGENT)
    const allValue = outcomeValue(allOutcome, 'struct.check') as CheckOutput
    assert.equal(allValue.verdict, 'none')
    assert.equal(allValue.pass, 0)
    assert.equal(allValue.fail, 0)
    const allIds = allValue.checks.map((item) => item.checkId)
    assert.ok(allIds.includes(FRAME_DRIFT_RATIO_CHECK_ID))
    assert.ok(allIds.length >= 1)
    t.diagnostic(`struct.check: verdict=${checkValue.verdict} summary=${checkValue.summary}`)

    /* ── 参数解析到真实工具：未知 checkId 显式失败 ── */
    const badCheck = await runTool(requireTool('struct.check'), { checkIds: ['不存在'] }, AGENT)
    assert.equal(badCheck.ok, false)
    if (!badCheck.ok) {
      assert.match(badCheck.error, /未登记的验算 id/)
      assert.ok(
        badCheck.error.includes(FRAME_DRIFT_RATIO_CHECK_ID),
        `错误里应列出已登记的验算 id，实际：${badCheck.error}`,
      )
    }
  } finally {
    await toolsPlugin.dispose()
    await norm.dispose()
    await femrs.dispose()
    await workbench.dispose()
  }
})

/* ───────────────────── 真机：塑性铰端力 → 应力 / 包络 / 工具 ───────────────────── */

/** 塑性铰悬臂柱：柱底 i 端绕局部 z 的容量 M_y，柱顶沿全局 X 推。 */
const PLASTIC_STORY_L = 4
const PLASTIC_STORY_SIDE = 0.4
const PLASTIC_STORY_E = 2.0e11
const PLASTIC_STORY_NU = 0.3
const PLASTIC_STORY_MY = 1.0e5
const PLASTIC_STORY_ALPHA = 0.02
/** 柱底弯矩 = P·L = 1.01·M_y ⇒ P = 1.01·M_y/L。
 *
 * 取略高于屈服：铰确实出铰（柱底 M > M_y），同时避开 workbench 的稳定性闸门。
 * 取 1.1 / 1.5 倍时内核报 snapThroughSuspected=true，`struct.run` 会按设计拒绝
 * 返回结果（不缓存、不发事件）——那属于"结果可用性"判定，不是端力接线问题；
 * 这里要钉的是"塑性铰的段能从 globalEndForces 流到应力/包络/工具"。
 */
const PLASTIC_STORY_LOAD_FACTOR = 1.01
const PLASTIC_STORY_P = (PLASTIC_STORY_LOAD_FACTOR * PLASTIC_STORY_MY) / PLASTIC_STORY_L
const PLASTIC_STORY_CASE = '柱顶推出'

/**
 * 文档层塑性铰柱（`nonlinear-static` + `plasticHinge`）。
 *
 * 与 `bio-struct-solver-femrs` 的真机用例同一份力学模型，但走**完整文档链路**
 * （文档 → 检查 → 派生 → 求解），用来验证"塑性铰的端力在下游三个消费方都能用"。
 */
function plasticHingeColumnDocument(): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '塑性铰悬臂柱（struct-tools 真机集成）',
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
        sectionId: 2,
        materialId: 3,
        points: [
          [0, 0, 0],
          [0, 0, PLASTIC_STORY_L],
        ],
        plasticHinge: {
          // 只让柱底绕局部 z 出铰；其余方向容量取足够大（不屈服）。
          i: { my: 1.0e12, mz: PLASTIC_STORY_MY },
          j: { my: 1.0e12, mz: 1.0e12 },
          alpha: PLASTIC_STORY_ALPHA,
        },
      },
    ],
    sections: [
      { id: 2, name: '柱 400×400', shape: 'rect', params: { b: PLASTIC_STORY_SIDE, h: PLASTIC_STORY_SIDE } },
    ],
    materials: [
      { id: 3, name: 'Q235', kind: 'steel', E: PLASTIC_STORY_E, nu: PLASTIC_STORY_NU },
    ],
    groups: [],
    supports: [support(4, 1, 'i')],
    patterns: [
      {
        id: 10,
        name: PLASTIC_STORY_CASE,
        kind: 'live',
        loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fx: PLASTIC_STORY_P } }],
      },
    ],
    loadCases: [{ id: 10, name: PLASTIC_STORY_CASE, patterns: [{ patternId: 10, factor: 1 }] }],
    loadCombinations: [],
    analysisConfig: {
      type: 'nonlinear-static',
      discretization: { segmentsPerMember: 1 },
      assumptions: {
        rigidDiaphragm: false,
        planeSection: true,
        slabInplaneStiffness: false,
      },
    },
  }
}

test(
  '真机：塑性铰端力（globalEndForces）经工具/应力/包络各消费一次',
  { skip: SKIP },
  async (t) => {
    const modulePath = FEMRS_PATH
    if (modulePath === undefined) {
      t.skip('未找到 femrs 产物')
      return
    }

    const ctx = new Context()
    await ctx.plugin(BioService)
    const workbench = await ctx.plugin(structWorkbenchPlugin)
    const femrs = await ctx.plugin(FemrsSolverPlugin, { femrsModule: modulePath })
    const toolsPlugin = await ctx.plugin(StructToolsPlugin)

    try {
      ctx.structAnalysis.open(plasticHingeColumnDocument())
      assert.equal(ctx.structAnalysis.check().ok, true, '塑性铰柱文档不应有 error 级问题')

      const runOutcome = await runTool(ctx.bio.tools.get('struct.run')!, {}, AGENT)
      const runValue = outcomeValue(runOutcome, 'struct.run') as RunOutput
      const run = ctx.structAnalysis.result()
      assert.ok(run !== undefined, 'struct.run 之后应有结果')
      assert.equal(run.analysisType, 'nonlinear-static')
      const caseResult = run.result.cases[PLASTIC_STORY_CASE]
      assert.ok(caseResult !== undefined, `结果里应有一条工况「${PLASTIC_STORY_CASE}」`)

      /* ── 端力确实在 globalEndForces（数值本身与下游口径无关，先取出来） ── */
      assert.equal(caseResult.localEndForces, undefined, '塑性铰端力不放 localEndForces')
      const table = caseResult.globalEndForces
      assert.ok(table !== undefined, '塑性铰的端力必须导出')
      const start = table.offsets[0]!
      // 柱底绕局部 z 的端弯矩在 5 号分量。
      const baseMz = table.values[start + 5]!
      assert.ok(
        Math.abs(Math.abs(baseMz) - PLASTIC_STORY_LOAD_FACTOR * PLASTIC_STORY_MY) < 1e-6,
        `柱底 |Mz| 应 = ${PLASTIC_STORY_LOAD_FACTOR}·M_y = ${PLASTIC_STORY_LOAD_FACTOR * PLASTIC_STORY_MY}，实际 ${baseMz}`,
      )

      // 应力需要派生 IR；workbench 的 edit 回调给出 store（文档未改，只借用派生）。
      let captured: AnalysisModel | undefined
      ctx.structAnalysis.edit((store) => {
        captured = store.derive().model
      })
      const derivedModel = captured
      assert.ok(derivedModel !== undefined, '应能拿到派生 IR')

      // 三个消费方各用一条子测试：改坏 bases=global 时三条各自变红，
      // 不会因为"第一条先失败"掩盖另外两条是否经过塑性铰端力。
      await t.test('工具摘要：塑性铰的 maxBendingMoment 有值（不是 elementForcesNote）', () => {
        const toolCase = runValue.cases.find((item) => item.caseName === PLASTIC_STORY_CASE)
        assert.ok(toolCase !== undefined)
        assert.ok(
          toolCase.maxBendingMoment !== undefined,
          `塑性铰的端力必须摘要成 maxBendingMoment，而不是 note：${toolCase.elementForcesNote ?? ''}`,
        )
        assert.equal(toolCase.maxBendingMoment.elementId, 1)
        assert.equal(toolCase.maxBendingMoment.componentIndex, 5)
        assert.equal(toolCase.elementForcesNote, undefined, '塑性铰能被摘要时不该挂"给不出"的原因')
        t.diagnostic(
          `工具：maxBendingMoment=${toolCase.maxBendingMoment.value} N·m` +
            `（单元 ${toolCase.maxBendingMoment.elementId} 分量 ${toolCase.maxBendingMoment.componentIndex}）`,
        )
      })

      await t.test('包络：塑性铰的局部段出逐分量包络（skipped 为空）', () => {
        const envelope = envelopeElementForces({ [PLASTIC_STORY_CASE]: caseResult })
        assert.equal(
          envelope.skipped.length,
          0,
          `塑性铰不该被包络跳过：${JSON.stringify(envelope.skipped)}`,
        )
        assert.equal(envelope.envelopes.length, 1)
        const envelopeElement = envelope.envelopes[0]
        assert.ok(envelopeElement !== undefined)
        assert.equal(envelopeElement.elementId, 1)
        assert.equal(envelopeElement.components.length, 12)
        const baseMzEnvelope = envelopeElement.components[5]
        assert.ok(baseMzEnvelope !== undefined)
        assert.equal(baseMzEnvelope.max, baseMz, '单来源包络的 max 必须等于原始端力')
        assert.equal(baseMzEnvelope.min, baseMz)
        t.diagnostic(
          `包络：分量 5 = [${baseMzEnvelope.min}, ${baseMzEnvelope.max}] N·m`,
        )
      })

      await t.test('应力：塑性铰的端力能恢复截面应力（σ_max 与 M/W 对拍）', () => {
        const stress = elementStressExtremes(derivedModel, caseResult)
        assert.equal(stress.length, 1)
        const elementStress = stress[0]
        assert.ok(elementStress !== undefined)
        assert.equal(
          elementStress.skipped,
          undefined,
          `塑性铰的应力必须能算，实际跳过原因：${elementStress.skipped ?? ''}`,
        )
        // 方截面 400×400：W = b·h²/6 = 0.4³/6；σ = M/W（M = 1.01·M_y）。
        const sectionModulus = (PLASTIC_STORY_SIDE ** 3) / 6
        const expectedBendingStress =
          (PLASTIC_STORY_LOAD_FACTOR * PLASTIC_STORY_MY) / sectionModulus
        assert.ok(
          Math.abs(Math.abs(elementStress.normalMax) - expectedBendingStress) <
            1e-6 * expectedBendingStress,
          `|σ_max| 应 ≈ M/W = ${expectedBendingStress}，实际 ${elementStress.normalMax}`,
        )
        assert.ok(elementStress.shearMax > 0)
        t.diagnostic(
          `应力：σ_max=${elementStress.normalMax} Pa、τ_max=${elementStress.shearMax} Pa`,
        )
      })

    } finally {
      await toolsPlugin.dispose()
      await femrs.dispose()
      await workbench.dispose()
    }
  },
)
