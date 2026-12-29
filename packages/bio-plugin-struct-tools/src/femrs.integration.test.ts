import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { Context } from 'cordis'

import { BioService, newGuid, runTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor, ToolExecution, ToolOutcome } from '@building-in-one/bio-sdk'
import { CONVENTIONS, FORMAT_VERSION, elementStressExtremes, envelopeElementForces, isEnvelopeCaseResult, staticResultOf } from '@building-in-one/bio-struct-analysis'
import type {
  CaseResult,
  DocumentLoadCase,
  ElementLocalEndForces,
  EnvelopeCaseResult,
  LoadPattern,
  MaterialDef,
  FrameSectionDef,
  SixDof,
  Support,
  ProjectDocumentV8,} from '@building-in-one/bio-struct-analysis'
import structWorkbenchPlugin from '@building-in-one/bio-plugin-struct-workbench'
import { FRAME_DRIFT_RATIO_CHECK_ID, NormCnPlugin } from '@building-in-one/bio-plugin-norm-cn'
import { FemrsSolverPlugin } from '@building-in-one/bio-struct-solver-femrs'

import StructToolsPlugin from './index.ts'
import { v8Fixture } from './test-support.ts'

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

/* ─────────────────────────── 门式刚架文档 ─────────────────────────── */

/** 与 `bio-plugin-struct-workbench/src/femrs.integration.test.ts` 同一份门式刚架。 */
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

/** 带质量密度的 C30：自重工况与质量源都要求 density（kg/m³）。 */
const C30: MaterialDef = { id: 6, name: 'C30', kind: 'concrete', E: 3.0e10, density: 2500 }

/**
 * 门式刚架的总质量 = density · ΣV（独立算一遍，用来对拍工具摘要）。
 *
 * 2 根柱 0.4×0.4×4 + 梁 0.3×0.6×6 = 2.36 m³；× 2500 kg/m³ = 5900 kg。
 */
const PORTAL_TOTAL_VOLUME = 2 * (0.4 * 0.4 * 4) + 0.3 * 0.6 * 6
const PORTAL_TOTAL_MASS = PORTAL_TOTAL_VOLUME * (C30.density ?? 0)

function support(id: number, member: number, end: 'i' | 'j'): Support {
  return { id, target: { kind: 'member-end', member, end }, preset: 'fixed' }
}

/** 两根柱（1/2）+ 一根梁（3），柱脚固接；恒载梁上均布、风载柱顶结点力。 */
function portalFrameDocument(): ProjectDocumentV8 {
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

  return v8Fixture({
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
  })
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
  readonly spring?: SpringSummary
  readonly endForces?: InternalForceExtrema
  readonly mass?: MassSummary
  readonly maxBendingMoment?: EndForceExtremum
  readonly maxAxialForce?: EndForceExtremum
  /** 给不出端力极值时的原因（缺端力 / 全部单元都不能按局部 12 元组解释）。 */
  readonly elementForcesNote?: string
}

/** 六类内力里的一类：值（带符号）+ 12 元组下标 + 所属单元 + 单位。 */
interface InternalForceExtremum {
  readonly value: number
  readonly component: number
  readonly elementId: number
  readonly unit: string
}

interface InternalForceExtrema {
  readonly axial?: InternalForceExtremum
  readonly shearY?: InternalForceExtremum
  readonly shearZ?: InternalForceExtremum
  readonly torsion?: InternalForceExtremum
  readonly momentY?: InternalForceExtremum
  readonly momentZ?: InternalForceExtremum
}

/** 质量摘要：总质量（kg）+ 有质量的自由度数。 */
interface MassSummary {
  readonly total: number
  readonly activeCount: number
}

/** 弹簧反力摘要：参与受力的自由度个数 + 绝对值最大者（全 0 时没有 max）。 */
interface SpringSummary {
  readonly max?: {
    readonly value: number
    readonly node?: number
    readonly component: number
    readonly unit: string
  }
  readonly activeCount: number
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
 * 只统计 `bases[i] === 'local'` 且 `types[i] ∈ {frame3d, frame3d-plastic}` 的段：
 * frame3d 的 12 元组里端弯矩在 4/5/10/11、轴力取 6（内核约定 `+local[6]` 为拉力）；
 * 其它口径/类型的段跳过（与工具规则一致）。跨单元、跨分量都按 |值| 取最大，
 * `>` 保留先出现者。
 *
 * 六类内力的分组规则同样独立写一遍（不从工具实现 import）：
 *  - 轴力 [6, 0]、剪力 y [1, 7]、剪力 z [2, 8]、扭矩 [3, 9]、
 *    弯矩 y [4, 10]、弯矩 z [5, 11]；每类按 |值| 取最大、并列保留先出现者。
 */
function expectedEndForceExtrema(endForces: ElementLocalEndForces | undefined): {
  readonly maxBendingMoment?: EndForceExtremum
  readonly maxAxialForce?: EndForceExtremum
  readonly endForces?: InternalForceExtrema
} {
  if (endForces === undefined) return {}
  const { values, offsets, elementIds, bases, types } = endForces
  let maxBendingMoment: EndForceExtremum | undefined
  let maxAxialForce: EndForceExtremum | undefined
  const groups: Record<string, { value: number; component: number; elementId: number; unit: string }> =
    {}
  const groupTable: readonly (readonly [string, readonly number[], 'N' | 'N·m'])[] = [
    ['axial', [6, 0], 'N'],
    ['shearY', [1, 7], 'N'],
    ['shearZ', [2, 8], 'N'],
    ['torsion', [3, 9], 'N·m'],
    ['momentY', [4, 10], 'N·m'],
    ['momentZ', [5, 11], 'N·m'],
  ]

  for (let elementIndex = 0; elementIndex < elementIds.length; elementIndex++) {
    const start = offsets[elementIndex]!
    const end = offsets[elementIndex + 1]!
    const type = types[elementIndex]!
    if (bases[elementIndex] !== 'local' || (type !== 'frame3d' && type !== 'frame3d-plastic')) continue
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
    for (const [key, components, unit] of groupTable) {
      for (const componentIndex of components) {
        const value = values[start + componentIndex]!
        const best = groups[key]
        if (best === undefined || Math.abs(value) > Math.abs(best.value)) {
          groups[key] = { value, component: componentIndex, elementId, unit }
        }
      }
    }
  }

  return {
    ...(maxBendingMoment === undefined ? {} : { maxBendingMoment }),
    ...(maxAxialForce === undefined ? {} : { maxAxialForce }),
    ...(Object.keys(groups).length === 0 ? {} : { endForces: groups as InternalForceExtrema }),
  }
}

/**
 * 独立重算质量摘要（第二份算法）：总量 = 分量 0 逐结点求和；活跃 = 非 0 分量数。
 * 缺质量数组时返回 undefined（不给摘要）。
 */
function expectedMassSummary(
  mass: Float64Array | undefined,
  dofs: number,
): MassSummary | undefined {
  if (mass === undefined) return undefined
  let total = 0
  let activeCount = 0
  for (let position = 0; position < mass.length; position++) {
    const value = mass[position]!
    if (value !== 0) activeCount += 1
    if (position % dofs === 0) total += value
  }
  return { total, activeCount }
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
    const materialized = ctx.structAnalysis.resultWithCombinations?.()
    assert.ok(materialized !== undefined, '工作台应提供 resultWithCombinations')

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
      const combination: CaseResult | EnvelopeCaseResult | undefined =
        materialized.result.combinations[item.caseName]
      const raw: CaseResult | undefined =
        staticResultOf(run.result.cases[item.caseName]) ??
        (combination !== undefined && !isEnvelopeCaseResult(combination) ? combination : undefined)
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
      // 六类内力、旧的两个兼容字段、质量摘要分别对拍"独立重算"的第二份算法。
      const expectedEndForces = expectedEndForceExtrema(raw.localEndForces)
      assert.ok(raw.localEndForces !== undefined, `真机结果应带端力（${item.caseName}）`)
      assert.deepEqual(item.maxBendingMoment, expectedEndForces.maxBendingMoment)
      assert.deepEqual(item.maxAxialForce, expectedEndForces.maxAxialForce)
      assert.deepEqual(item.endForces, expectedEndForces.endForces)
      assert.deepEqual(item.mass, expectedMassSummary(raw.mass, run.dofs))
      assert.equal(item.elementForcesNote, undefined, `真机结果的端力应全部可摘要（${item.caseName}）`)
      t.diagnostic(
        `struct.run/${item.caseName}: ` +
          `端弯矩 ${item.maxBendingMoment?.value ?? '（无）'} N·m（单元 ${item.maxBendingMoment?.elementId ?? '-'} 分量 ${item.maxBendingMoment?.componentIndex ?? '-'}），` +
          `轴力 ${item.maxAxialForce?.value ?? '（无）'} N（拉正）`,
      )
      const forces = item.endForces
      t.diagnostic(
        `struct.run/${item.caseName} 六类内力：` +
          `轴力 ${forces?.axial?.value ?? '-'} N（分量 ${forces?.axial?.component ?? '-'}）、` +
          `剪力 y ${forces?.shearY?.value ?? '-'} N、剪力 z ${forces?.shearZ?.value ?? '-'} N、` +
          `扭矩 ${forces?.torsion?.value ?? '-'} N·m、` +
          `弯矩 y ${forces?.momentY?.value ?? '-'} N·m、弯矩 z ${forces?.momentZ?.value ?? '-'} N·m`,
      )
      // 质量：**所有**工况（含组合）的 total 都必须等于 density·ΣV。
      // 质量是模型固有属性，不参与组合系数（1.2 + 1.4）的线性叠加：组合仍是
      // 5900 kg，而不是 15340 kg。集中质量按每个平动方向各存一份，摘要取分量 0
      // 求和；误差只应该是浮点求和。
      const totalMass = item.mass?.total
      assert.ok(totalMass !== undefined, `${item.caseName} 应给出质量摘要`)
      {
        const relative = Math.abs((totalMass - PORTAL_TOTAL_MASS) / PORTAL_TOTAL_MASS)
        assert.ok(
          relative < 1e-9,
          `${item.caseName} 的总质量应为 density·ΣV = ${PORTAL_TOTAL_MASS} kg（实际 ${totalMass}，` +
            `相对误差 ${relative.toExponential(3)}）——组合也不例外，质量不随组合系数缩放`,
        )
      }
      assert.equal(item.mass?.activeCount, 12, '4 结点 × 3 个平动方向 = 12 个有质量的自由度')
      t.diagnostic(
        `struct.run/${item.caseName}: mass.total=${totalMass} kg、activeCount=${item.mass?.activeCount}`,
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
function plasticHingeColumnDocument(): ProjectDocumentV8 {
  return v8Fixture({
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
        kind: 'frame',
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
    frameSections: [
      { id: 2, name: '柱 400×400', shape: 'rect', params: { b: PLASTIC_STORY_SIDE, h: PLASTIC_STORY_SIDE } },
    ],
    surfaceSections: [],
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
    loadCases: [
      {
        name: PLASTIC_STORY_CASE,
        type: 'nonlinear-static',
        loads: [{ pattern: PLASTIC_STORY_CASE, factor: 1 }],
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-6,
          maxIterations: 20,
          loadApplication: 'full',
        },
      },
    ],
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
      const caseResult = staticResultOf(run.result.cases[PLASTIC_STORY_CASE])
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

      // 应力需要派生 IR：走只读出口直接拿，不再借 edit() 的回调（读不该伪装成写）。
      const derivedModel = ctx.structAnalysis.derivedModel()?.model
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

/* ───────────────────── 真机：弹簧支座反力 → struct.run 摘要 ───────────────────── */

/** 悬臂梁端部弹簧支座（文档层 `preset: 'spring'`）。 */
function springSupport(
  id: number,
  member: number,
  end: 'i' | 'j',
  springs: SixDof,
): Support {
  return { id, target: { kind: 'member-end', member, end }, preset: 'spring', springs }
}

/** 端部竖向弹簧的悬臂梁（L=6 m，固定端在 i、弹簧在 j）。 */
const SPRING_CANTILEVER_L = 6
const SPRING_CANTILEVER_KZ = 2e5
const SPRING_CANTILEVER_KTHETA = 1e6

/**
 * 悬臂梁 + 端部弹簧支座：两个工况 + 一个跨工况组合。
 *
 * 与 `bio-struct-solver-femrs` 的弹簧真机用例同一份力学模型，但走完整文档链路
 * （文档 → 检查 → 派生 → 求解 → 工具摘要），证明 `springForces` 真能流到工具输出。
 */
function springCantileverDocument(springs: SixDof): ProjectDocumentV8 {
  return v8Fixture({
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '悬臂梁端部弹簧（struct-tools 真机集成）',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 12,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'B1',
        sectionId: 2,
        materialId: 3,
        points: [
          [0, 0, 0],
          [SPRING_CANTILEVER_L, 0, 0],
        ],
      },
    ],
    frameSections: [{ id: 2, name: '梁 300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } }],
    surfaceSections: [],
    materials: [{ id: 3, name: 'C30', kind: 'concrete', E: 3.0e10, density: 2500 }],
    groups: [],
    supports: [support(4, 1, 'i'), springSupport(5, 1, 'j', springs)],
    patterns: [
      {
        id: 10,
        name: '恒载',
        kind: 'dead',
        loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: -1000 } }],
      },
      {
        id: 11,
        name: '风载',
        kind: 'wind',
        loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: -500 } }],
      },
    ],
    loadCases: [
      { name: '恒载', type: 'linear-static', loads: [{ pattern: '恒载', factor: 1  }], spec: { type: 'linear-static' } },
      { name: '风载', type: 'linear-static', loads: [{ pattern: '风载', factor: 1  }], spec: { type: 'linear-static' } },
    ],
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
  })
}

/**
 * 独立重算弹簧反力摘要（第二份算法，与工具实现无关），用来对拍。
 *
 * 规则与契约一致：绝对值最大者保留符号；结点 = `⌊下标 / dofs⌋ + 1`、
 * 分量 = `下标 % dofs`；分量 < 3 单位 N、否则 N·m；全 0 → activeCount 0 且无 max。
 */
function expectedSpringSummary(
  values: Float64Array | undefined,
  dofs: number,
): SpringSummary | undefined {
  if (values === undefined) return undefined
  let max: { value: number; position: number } | undefined
  let activeCount = 0
  for (let position = 0; position < values.length; position++) {
    const value = values[position]
    if (value === undefined || !Number.isFinite(value) || value === 0) continue
    activeCount += 1
    if (max === undefined || Math.abs(value) > Math.abs(max.value)) {
      max = { value, position }
    }
  }
  if (max === undefined) return { activeCount: 0 }
  const component = max.position % dofs
  return {
    max: {
      value: max.value,
      node: Math.floor(max.position / dofs) + 1,
      component,
      unit: component < 3 ? 'N' : 'N·m',
    },
    activeCount,
  }
}

test(
  '真机：平动弹簧支座 → struct.run 的 spring.max = k·u（N），node/component 指向端部',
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
      ctx.structAnalysis.open(springCantileverDocument([0, 0, SPRING_CANTILEVER_KZ, 0, 0, 0]))
      assert.equal(ctx.structAnalysis.check().ok, true, '弹簧悬臂梁文档不应有 error 级问题')

      const runValue = outcomeValue(
        await runTool(ctx.bio.tools.get('struct.run')!, {}, AGENT),
        'struct.run',
      ) as RunOutput
      const run = ctx.structAnalysis.result()
      assert.ok(run !== undefined, 'struct.run 之后应有结果')
      assert.equal(run.dofs, 6)

      const derived = ctx.structAnalysis.derivedModel()?.model
      assert.ok(derived !== undefined, '应能拿到派生 IR')
      // 端部结点：坐标 (L, 0, 0)。不用"数组下标反推结点"来断言，避免自证。
      const tip = derived.nodes.find(
        (node) =>
          Math.abs(node.coords[0] - SPRING_CANTILEVER_L) < 1e-9 &&
          Math.abs(node.coords[1]) < 1e-9 &&
          Math.abs(node.coords[2]) < 1e-9,
      )
      assert.ok(tip !== undefined, '派生模型应有端部结点')
      const tipPosition = (tip.id - 1) * run.dofs + 2

      for (const caseName of ['恒载', '风载']) {
        const raw = staticResultOf(run.result.cases[caseName])
        assert.ok(raw !== undefined, `结果里应有工况 ${caseName}`)
        const rawSpring = raw.springForces
        assert.ok(rawSpring !== undefined, `${caseName} 必须透出 springForces（真机）`)
        const displacement = raw.displacements?.[tipPosition]
        assert.ok(displacement !== undefined, `${caseName} 应有端部竖向位移`)
        const expected = SPRING_CANTILEVER_KZ * displacement
        assert.ok(Math.abs(expected) > 0, '弹簧力不应为 0（否则这条用例证明不了 k·u）')

        const item = runValue.cases.find((candidate) => candidate.caseName === caseName)
        assert.ok(item !== undefined)
        const max = item.spring?.max
        assert.ok(max !== undefined, `${caseName} 应给出 spring.max，实际 ${JSON.stringify(item.spring)}`)
        const relative = Math.abs((max.value - expected) / expected)
        t.diagnostic(
          `struct.run/${caseName}: u=${displacement.toExponential(9)} m，` +
            `k·u=${expected.toExponential(9)} N，spring.max=${max.value.toExponential(9)} N` +
            `（相对误差 ${relative.toExponential(3)}）`,
        )
        assert.ok(relative < 1e-9, `${caseName} 的 spring.max 应 = k·u（相对误差 ${relative.toExponential(3)}）`)
        assert.equal(max.node, tip.id, 'node 应是端部结点编号')
        assert.equal(max.component, 2, '竖向平动是分量 2')
        assert.equal(max.unit, 'N', '平动弹簧力的单位是 N')
        assert.equal(item.spring?.activeCount, 1, '只有一个弹簧自由度参与受力')

        // 反号口径：springForces = k·u（结构→地面），reactions 同位置 = −k·u。
        const reaction = raw.reactions?.[tipPosition]
        assert.ok(reaction !== undefined)
        assert.ok(
          Math.abs(reaction + max.value) < 1e-6 * Math.abs(max.value),
          `reactions(${reaction}) 应与 springForces(${max.value}) 反号`,
        )
      }
    } finally {
      await toolsPlugin.dispose()
      await femrs.dispose()
      await workbench.dispose()
    }
  },
)

test(
  '真机：转动弹簧支座 → spring.max 单位是 N·m（component>=3），值 = kθ·θ',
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
      // 只给绕全局 Y 的转动弹簧（分量 4）；竖向荷载在悬臂梁端引起 θy。
      ctx.structAnalysis.open(
        springCantileverDocument([0, 0, 0, 0, SPRING_CANTILEVER_KTHETA, 0]),
      )
      assert.equal(ctx.structAnalysis.check().ok, true, '转动弹簧悬臂梁文档不应有 error 级问题')

      const runValue = outcomeValue(
        await runTool(ctx.bio.tools.get('struct.run')!, {}, AGENT),
        'struct.run',
      ) as RunOutput
      const run = ctx.structAnalysis.result()
      assert.ok(run !== undefined)

      const derived = ctx.structAnalysis.derivedModel()?.model
      assert.ok(derived !== undefined)
      const tip = derived.nodes.find(
        (node) =>
          Math.abs(node.coords[0] - SPRING_CANTILEVER_L) < 1e-9 &&
          Math.abs(node.coords[1]) < 1e-9 &&
          Math.abs(node.coords[2]) < 1e-9,
      )
      assert.ok(tip !== undefined)
      const tipPosition = (tip.id - 1) * run.dofs + 4

      const raw = staticResultOf(run.result.cases['恒载'])
      assert.ok(raw !== undefined)
      const rotation = raw.displacements?.[tipPosition]
      assert.ok(rotation !== undefined, '端部应有绕 Y 的转角')
      const expected = SPRING_CANTILEVER_KTHETA * rotation
      assert.ok(Math.abs(expected) > 0, '转动弹簧力不应为 0')

      const item = runValue.cases.find((candidate) => candidate.caseName === '恒载')
      assert.ok(item !== undefined)
      const max = item.spring?.max
      assert.ok(max !== undefined, `应给出 spring.max，实际 ${JSON.stringify(item.spring)}`)
      const relative = Math.abs((max.value - expected) / expected)
      t.diagnostic(
        `struct.run/恒载（转动弹簧）: θ=${rotation.toExponential(9)} rad，` +
          `kθ·θ=${expected.toExponential(9)} N·m，spring.max=${max.value.toExponential(9)} N·m` +
          `（相对误差 ${relative.toExponential(3)}）`,
      )
      assert.ok(relative < 1e-9, `转动弹簧的 spring.max 应 = kθ·θ（相对误差 ${relative.toExponential(3)}）`)
      assert.equal(max.component, 4, '绕全局 Y 的转动是分量 4')
      assert.equal(max.unit, 'N·m', '转动弹簧力的单位是 N·m')
      assert.equal(max.node, tip.id)
      assert.equal(item.spring?.activeCount, 1)
    } finally {
      await toolsPlugin.dispose()
      await femrs.dispose()
      await workbench.dispose()
    }
  },
)

test(
  '真机：组合按系数叠加 springForces → 摘要与叠加后的数组一致',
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
      ctx.structAnalysis.open(springCantileverDocument([0, 0, SPRING_CANTILEVER_KZ, 0, 0, 0]))
      assert.equal(ctx.structAnalysis.check().ok, true)

      const runValue = outcomeValue(
        await runTool(ctx.bio.tools.get('struct.run')!, {}, AGENT),
        'struct.run',
      ) as RunOutput
      const run = ctx.structAnalysis.result()
      assert.ok(run !== undefined)
      assert.equal(run.dofs, 6)

      const dead = staticResultOf(run.result.cases['恒载'])?.springForces
      const wind = staticResultOf(run.result.cases['风载'])?.springForces
      const materialized = ctx.structAnalysis.resultWithCombinations?.()
      assert.ok(materialized !== undefined, '工作台应提供 resultWithCombinations')
      const combinedCombination = materialized.result.combinations['基本组合']
      const combined =
        combinedCombination !== undefined && !isEnvelopeCaseResult(combinedCombination)
          ? combinedCombination.springForces
          : undefined
      assert.ok(dead !== undefined, '恒载必须透出 springForces')
      assert.ok(wind !== undefined, '风载必须透出 springForces')
      assert.ok(combined !== undefined, '组合必须透出 springForces（按系数叠加）')
      assert.equal(combined.length, dead.length)

      // 叠加口径：springForces 是位移的线性函数，按组合系数线性叠加。
      for (let position = 0; position < combined.length; position++) {
        const expected = 1.2 * (dead[position] ?? 0) + 1.4 * (wind[position] ?? 0)
        const actual = combined[position] ?? 0
        assert.ok(
          Math.abs(actual - expected) <= 1e-12 * Math.max(1, Math.abs(expected)),
          `组合 springForces[${position}] 应为 1.2·恒载 + 1.4·风载：期望 ${expected}，实际 ${actual}`,
        )
      }

      const combinationCase = runValue.cases.find((candidate) => candidate.caseName === '基本组合')
      assert.ok(combinationCase !== undefined)
      assert.deepEqual(
        combinationCase.spring,
        expectedSpringSummary(combined, run.dofs),
        '组合摘要必须与"对叠加后的数组独立重算"一致',
      )
      t.diagnostic(
        `struct.run/基本组合: spring=${JSON.stringify(combinationCase.spring)}`,
      )
    } finally {
      await toolsPlugin.dispose()
      await femrs.dispose()
      await workbench.dispose()
    }
  },
)

/* ────────────────── 真机：悬臂梁端部荷载 → 六类内力 + 质量 ────────────────── */

/** 悬臂梁沿全局 X，长 4 m、截面 0.3×0.5 m、钢密度 7850 kg/m³。 */
const FORCE_CANTILEVER_L = 4
const FORCE_CANTILEVER_B = 0.3
const FORCE_CANTILEVER_H = 0.5
const FORCE_CANTILEVER_DENSITY = 7850
const FORCE_CANTILEVER_CASE = '端部荷载'
/** 端部结点荷载（全局分量）：轴力、两个方向的剪力/弯矩、扭矩一次给全。 */
const FORCE_CANTILEVER_FX = 100_000
const FORCE_CANTILEVER_FY = 20_000
const FORCE_CANTILEVER_FZ = -30_000
const FORCE_CANTILEVER_MX = 5_000
const FORCE_CANTILEVER_MASS =
  FORCE_CANTILEVER_DENSITY * FORCE_CANTILEVER_B * FORCE_CANTILEVER_H * FORCE_CANTILEVER_L

/**
 * 悬臂梁 + 端部六分量结点荷载：一次把六类内力全部激发出来。
 *
 * 为什么不用门式刚架那根梁：门式刚架的恒载是竖向线荷载，扭矩与剪力 z 恒为 0，
 * 无法证明 `endForces.torsion` / `shearZ` 真的接上了。这里在端部同时施加
 * `fx（轴力）、fy / fz（两个方向剪力与弯矩）、mx（绕构件轴的扭矩）`。
 */
function forceCantileverDocument(): ProjectDocumentV8 {
  return v8Fixture({
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '悬臂梁端部荷载（struct-tools 六类内力真机）',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 12,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'B1',
        sectionId: 2,
        materialId: 3,
        points: [
          [0, 0, 0],
          [FORCE_CANTILEVER_L, 0, 0],
        ],
      },
    ],
    frameSections: [
      {
        id: 2,
        name: '梁 300×500',
        shape: 'rect',
        params: { b: FORCE_CANTILEVER_B, h: FORCE_CANTILEVER_H },
      },
    ],
    surfaceSections: [],
    materials: [
      { id: 3, name: 'Q345', kind: 'steel', E: 2.1e11, nu: 0.3, density: FORCE_CANTILEVER_DENSITY },
    ],
    groups: [],
    supports: [support(4, 1, 'i')],
    patterns: [
      {
        id: 10,
        name: FORCE_CANTILEVER_CASE,
        kind: 'live',
        loads: [
          {
            kind: 'nodal',
            member: 1,
            end: 'j',
            components: {
              fx: FORCE_CANTILEVER_FX,
              fy: FORCE_CANTILEVER_FY,
              fz: FORCE_CANTILEVER_FZ,
              mx: FORCE_CANTILEVER_MX,
            },
          },
        ],
      },
    ],
    loadCases: [
      {
        name: FORCE_CANTILEVER_CASE,
        type: 'linear-static',
        loads: [{ pattern: FORCE_CANTILEVER_CASE, factor: 1 }],
        spec: { type: 'linear-static' },
      },
    ],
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

test(
  '真机：悬臂梁端部荷载 → endForces 六类内力全部有值，且与原始端力独立重算一致',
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
      ctx.structAnalysis.open(forceCantileverDocument())
      assert.equal(ctx.structAnalysis.check().ok, true, '悬臂梁文档不应有 error 级问题')

      const runValue = outcomeValue(
        await runTool(ctx.bio.tools.get('struct.run')!, {}, AGENT),
        'struct.run',
      ) as RunOutput
      const run = ctx.structAnalysis.result()
      assert.ok(run !== undefined, 'struct.run 之后应有结果')
      assert.equal(run.dofs, 6)

      const raw = staticResultOf(run.result.cases[FORCE_CANTILEVER_CASE])
      assert.ok(raw !== undefined, `结果里应有工况「${FORCE_CANTILEVER_CASE}」`)
      assert.ok(raw.localEndForces !== undefined, '真机线性结果应带局部端力')

      const item = runValue.cases.find((candidate) => candidate.caseName === FORCE_CANTILEVER_CASE)
      assert.ok(item !== undefined)
      const expected = expectedEndForceExtrema(raw.localEndForces)
      assert.deepEqual(item.endForces, expected.endForces, '六类内力必须与独立重算一致')
      assert.deepEqual(item.maxBendingMoment, expected.maxBendingMoment)
      assert.deepEqual(item.maxAxialForce, expected.maxAxialForce)

      const forces = item.endForces
      assert.ok(forces !== undefined)
      // 六类全部非 0：这条用例的存在意义就是证明"每一类都有出口"。
      for (const key of [
        'axial',
        'shearY',
        'shearZ',
        'torsion',
        'momentY',
        'momentZ',
      ] as const) {
        const extremum = forces[key]
        assert.ok(extremum !== undefined, `${key} 必须有值（真机端力里对应分量非 0）`)
        assert.ok(
          Math.abs(extremum.value) > 0,
          `${key} 不能是 0：这条荷载组合专门让它非 0（实际 ${extremum.value}）`,
        )
      }

      // 轴力：端部轴力荷载 N = 100 kN（拉），两端等值反号 → 取 6 号分量（拉正）。
      assert.equal(forces.axial?.component, 6)
      const axialRelative = Math.abs((forces.axial!.value - FORCE_CANTILEVER_FX) / FORCE_CANTILEVER_FX)
      assert.ok(axialRelative < 1e-9, `轴力应 = ${FORCE_CANTILEVER_FX} N（相对误差 ${axialRelative}）`)

      // 扭矩：端部绕构件轴力矩 T = 5 kN·m，沿杆长不变。
      const torsionRelative = Math.abs(
        (Math.abs(forces.torsion!.value) - FORCE_CANTILEVER_MX) / FORCE_CANTILEVER_MX,
      )
      assert.ok(
        torsionRelative < 1e-9,
        `扭矩应 = ${FORCE_CANTILEVER_MX} N·m（实际 ${forces.torsion!.value}）`,
      )

      // 两个方向的剪力/弯矩：局部 y/z 的分配取决于截面定向，因此比较**幅值集合**
      // （fy → 一个方向的剪力，fz → 另一个方向；弯矩 = 力 × 悬臂长）。
      const shearMagnitudes = [Math.abs(forces.shearY!.value), Math.abs(forces.shearZ!.value)].sort(
        (a, b) => a - b,
      )
      const expectedShears = [Math.abs(FORCE_CANTILEVER_FY), Math.abs(FORCE_CANTILEVER_FZ)].sort(
        (a, b) => a - b,
      )
      assert.deepEqual(
        shearMagnitudes.map((value) => Number(value.toFixed(6))),
        expectedShears.map((value) => Number(value.toFixed(6))),
        `剪力幅值应为 {${expectedShears.join(', ')}} N，实际 {${shearMagnitudes.join(', ')}} N`,
      )
      const momentMagnitudes = [
        Math.abs(forces.momentY!.value),
        Math.abs(forces.momentZ!.value),
      ].sort((a, b) => a - b)
      const expectedMoments = [
        Math.abs(FORCE_CANTILEVER_FY) * FORCE_CANTILEVER_L,
        Math.abs(FORCE_CANTILEVER_FZ) * FORCE_CANTILEVER_L,
      ].sort((a, b) => a - b)
      for (let index = 0; index < expectedMoments.length; index++) {
        const relative = Math.abs((momentMagnitudes[index]! - expectedMoments[index]!) / expectedMoments[index]!)
        assert.ok(
          relative < 1e-9,
          `端弯矩幅值应为 ${expectedMoments[index]} N·m（实际 ${momentMagnitudes[index]}，相对误差 ${relative}）`,
        )
      }

      // 质量：total = density · b · h · L，两个结点各 3 个平动方向有质量。
      const expectedMass = expectedMassSummary(raw.mass, run.dofs)
      assert.deepEqual(item.mass, expectedMass)
      const massRelative = Math.abs((item.mass!.total - FORCE_CANTILEVER_MASS) / FORCE_CANTILEVER_MASS)
      assert.ok(
        massRelative < 1e-9,
        `总质量应为 density·V = ${FORCE_CANTILEVER_MASS} kg（实际 ${item.mass!.total}，相对误差 ${massRelative}）`,
      )
      assert.equal(item.mass?.activeCount, 6, '2 结点 × 3 个平动方向 = 6 个有质量的自由度')

      t.diagnostic(
        `真机六类内力：axial=${JSON.stringify(forces.axial)}、shearY=${JSON.stringify(forces.shearY)}、` +
          `shearZ=${JSON.stringify(forces.shearZ)}、torsion=${JSON.stringify(forces.torsion)}、` +
          `momentY=${JSON.stringify(forces.momentY)}、momentZ=${JSON.stringify(forces.momentZ)}`,
      )
      t.diagnostic(
        `真机质量：total=${item.mass?.total} kg（density·V=${FORCE_CANTILEVER_MASS}）、` +
          `activeCount=${item.mass?.activeCount}`,
      )
    } finally {
      await toolsPlugin.dispose()
      await femrs.dispose()
      await workbench.dispose()
    }
  },
)
