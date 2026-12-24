import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid, runTool, validateValue } from '@building-in-one/bio-sdk'
import type { ToolDescriptor, ToolExecution, ToolOutcome } from '@building-in-one/bio-sdk'
import { CheckRegistry, CombinationGeneratorRegistryImpl, CONVENTIONS, FORMAT_VERSION_COORDINATE, LibraryRegistryImpl, MetricRegistry, StructSpecializationRegistry, StructSolverRegistryImpl } from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  ArcLengthOutcome,
  BucklingOutcome,
  CaseOutcome,
  CaseResult,
  CombinationGeneration,
  CombinationGeneratorSpec,
  ModalOutcome,
  NonlinearOutcome,
  PDeltaOutcome,
  CheckResult,
  CheckSpec,
  ElementLocalEndForces,
  EnvelopeCaseResult,
  Group,
  MaterialDef,
  ProjectDocument,
  FrameSectionDef,
  Point3,
  SolveResult,
  SpectrumOutcome,
  StructSolverService,
  TimeHistoryOutcome,
  ProjectDocumentV8,} from '@building-in-one/bio-struct-analysis'
import {
  PlasticHingeCapacityRegistryImpl,
  StructWorkbench,
} from '@building-in-one/bio-plugin-struct-workbench'
import type {
  AnalysisRun,
  PlasticHingeCapacityProposal,
  PlasticHingeCapacityProvider,
  StagedAnalysisRun,
  StagedStageResult,
  StructAnalysisService,
} from '@building-in-one/bio-plugin-struct-workbench'

import { structTools } from './tools.ts'
import { v8Fixture } from './test-support.ts'

/**
 * 工具层测试：**真实的编排实现 + 替身求解器**，不加载 wasm。
 *
 * 替身求解器只验证一件事：工具把编排层的结果**如实摘要**、把编排层的错误
 * **原样透传**。真实内核那一遍在 `femrs.integration.test.ts`（可跳过）。
 *
 * 用真实 `StructWorkbench` 而不是再写一个 `StructAnalysisService` 替身：
 * 过期判定、并发拒绝、零规格/全跳过这些语义全都住在编排层里，
 * 替身复制一遍只会测到替身自己。
 */

/* ────────────────────────────── 夹具 ────────────────────────────── */

const SECTION: FrameSectionDef = {
  id: 2,
  name: '梁 300×600',
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
}

const MATERIAL: MaterialDef = { id: 3, name: 'C30', kind: 'concrete', E: 3.0e10 }

/** 两个楼层分组（id 11/12）：用于验证 check 输出能回答"哪一层超限"。 */
const STOREY_1: Group = {
  id: 11,
  kind: 'storey',
  name: '1F',
  attributes: { elevation: 0, height: 3 },
}

const STOREY_2: Group = {
  id: 12,
  kind: 'storey',
  name: '2F',
  attributes: { elevation: 3, height: 3 },
}

/** 单跨梁 + 两个工况 + 一个跨工况组合（v6 坐标形状；构造输入）。 */
function beamDocumentV6(groups: readonly Group[] = []): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '悬臂梁（工具表测试）',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    // 分组 id 从 11 起（与工作台的实体编号不重叠），nextId 留够水位。
    nextId: 13,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'B1',
        sectionId: 2,
        materialId: 3,
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
    ],
    frameSections: [SECTION],
    surfaceSections: [],
    materials: [MATERIAL],
    groups,
    supports: [],
    patterns: [
      {
        id: 6,
        name: '恒载',
        kind: 'dead',
        loads: [{ kind: 'line', member: 1, direction: 'local-v', q: -10_000 }],
      },
      {
        id: 8,
        name: '风载',
        kind: 'wind',
        loads: [{ kind: 'nodal', member: 1, end: 'i', components: { fx: 20_000 } }],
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
  }
}

/** v7 文档（构造核心把坐标落成 joints）。 */
function beamDocument(groups: readonly Group[] = []): ProjectDocumentV8 {
  return v8Fixture(beamDocumentV6(groups))
}

/**
 * 替身结果的工况。
 *
 * 按 frame3d 的 6 自由度排布 `[ux,uy,uz,rx,ry,rz]`：
 * 平动（0–2）与转动（3–5）都给了不同量级的数，用来证明摘要**分开**取最大值、
 * 且各自带单位（m / rad、N / N·m）。
 */
const DEAD_CASE: CaseResult = {
  // 平动最大 1e-3（uz），转动最大 4e-4（rx）
  displacements: new Float64Array([0, 0, -0.001, 0.0004, 0, 0]),
  // 平动反力最大 90000（uz），转动反力最大 12000（ry）
  reactions: new Float64Array([0, 0, 90_000, 0, 12_000, 0]),
}

const WIND_CASE: CaseResult = {
  // 平动最大 2e-3（ux），转动最大 2e-4（rz）
  displacements: new Float64Array([0.002, 0, 0, 0, 0, 0.0002]),
  // 平动反力最大 -20000（ux），转动反力最大 7000（rz）
  reactions: new Float64Array([-20_000, 0, 0, 0, 0, 7_000]),
}

const DEFAULT_CASES: Readonly<Record<string, CaseResult>> = {
  恒载: DEAD_CASE,
  风载: WIND_CASE,
}

/** 可控制的替身求解器：`gate` 非空时 `solve` 挂起，用来制造"并发计算中"。 */
class FakeSolver implements StructSolverService {
  readonly solverId = 'fake'
  readonly solverVersion = '0.0.0-test'
  // 共旋单元也声明：本文件的替身要服务 nonlinear-static 的派生模型。
  readonly supportedTypes = ['frame3d', 'frame3d-corotational']
  // 八类都声明：本文件的替身既服务静力用例，也服务模态/屈曲/时程/非线性/弧长法/P-Δ/反应谱摘要用例。
  readonly supportedAnalysisTypes = [
    'linear',
    'nonlinear-static',
    'arc-length',
    'p-delta',
    'modal',
    'buckling',
    'time-history',
    'response-spectrum',
  ] as const
  calls = 0
  gate: Promise<void> | undefined = undefined
  result: SolveResult = makeResult()

  async solve(_model: AnalysisModel): Promise<SolveResult> {
    this.calls += 1
    if (this.gate !== undefined) await this.gate
    return this.result
  }
}

/**
 * 测试夹具：把 **v3 形状**的 SolveResult（顶层 modal / buckling / …）投影成
 * v4 的逐工况 `CaseOutcome`。
 *
 * 这些用例钉的是**工具摘要挑哪些字段、怎么报错**，不是数值；用一层显式投影
 * 避免在十几处重复手写 `kind` 标签。生产路径不读这些旧字段。
 */
interface LegacyResultShape {
  readonly cases?: Readonly<Record<string, CaseResult>>
  readonly modal?: ModalOutcome
  readonly buckling?: BucklingOutcome
  readonly timeHistory?: TimeHistoryOutcome
  readonly responseSpectrum?: SpectrumOutcome
  readonly nonlinear?: NonlinearOutcome
  readonly pDelta?: PDeltaOutcome
  readonly arcLength?: ArcLengthOutcome
  readonly combinations?: SolveResult['combinations']
  readonly provenance?: SolveResult['provenance']
}

const LEGACY_PROVENANCE: SolveResult['provenance'] = {
  solverId: 'fake',
  solverVersion: '0.0.0-test',
  inputHash: 'fake',
  elementTypes: ['frame3d'],
  timestamp: new Date(0).toISOString(),
}

function legacyResult(input: LegacyResultShape): SolveResult {
  const cases: Record<string, CaseOutcome> = {}
  for (const [name, result] of Object.entries(input.cases ?? {})) {
    if (input.nonlinear !== undefined) {
      cases[name] = { kind: 'nonlinear', result, nonlinear: input.nonlinear }
    } else if (input.pDelta !== undefined) {
      cases[name] = { kind: 'p-delta', result, pDelta: input.pDelta }
    } else if (input.arcLength !== undefined) {
      cases[name] = { kind: 'arc-length', result, arcLength: input.arcLength }
    } else {
      cases[name] = { kind: 'static', result }
    }
  }
  // 模态 / 屈曲 / 时程 / 反应谱不按工况出"位移场"：用一个专用键承载，
  // 工具用 `firstOutcomeOfKind` 取，不看键名。
  if (input.modal !== undefined) cases['__modal__'] = { kind: 'modal', modal: input.modal }
  if (input.buckling !== undefined) {
    cases['__buckling__'] = { kind: 'buckling', buckling: input.buckling }
  }
  if (input.timeHistory !== undefined) {
    cases['__time-history__'] = { kind: 'time-history', timeHistory: input.timeHistory }
  }
  if (input.responseSpectrum !== undefined) {
    cases['__response-spectrum__'] = {
      kind: 'response-spectrum',
      responseSpectrum: input.responseSpectrum,
    }
  }
  return {
    cases,
    combinations: input.combinations ?? {},
    statuses: {},
    problems: {},
    provenance: input.provenance ?? LEGACY_PROVENANCE,
  }
}

/** 一个 frame3d 单元的局部 12 元组端力表（幅值或带符号均可由调用方填值）。 */
function singleEndForceTable(values: readonly number[]): ElementLocalEndForces {
  return {
    values: Float64Array.from(values),
    offsets: Uint32Array.from([0, values.length]),
    elementIds: Uint32Array.from([1]),
    bases: ['local'],
    types: ['frame3d'],
  }
}

/** 一份带正幅值端力 / 反力的反应谱结果（幅值均非负）。 */
function spectrumWithAmplitude(): SpectrumOutcome {
  const amplitude = {
    endForces: {
      values: Float64Array.from([0, 0, 0, 0, 0, 0, 60, 10, 20, 30, 40, 50]),
      offsets: Uint32Array.from([0, 12]),
      elementIds: Uint32Array.from([1]),
      bases: ['local'] as const,
      types: ['frame3d'] as const,
    },
    reactions: Float64Array.from([0, 0, 1000, 0, 0, 500]),
    omissions: [] as { quantity: 'end-forces' | 'reactions'; reason: string }[],
  }
  return {
    method: 'CQC',
    dampingRatio: 0.05,
    modesUsed: 3,
    massRatioByDir: [0.93, 0.91, 0.4],
    targetMassRatio: 0.9,
    periodRange: { min: 0.05, max: 1.2 },
    byDirection: [
      {
        dir: 0,
        factor: 1,
        modesUsed: 3,
        massRatio: 0.93,
        spectrumMax: 2.1,
        modalResponses: [0.01, -0.004, 0.002],
        combinedScalar: 0.011,
        combos: Float64Array.from([0.005, 0, 0, 0, 0, 0]),
        maxDisplacement: 0.005,
        amplitude,
      },
    ],
    combined: Float64Array.from([0.005, 0, 0.003, 0, 0, 0]),
    directionalFactors: [{ dir: 0, factor: 1 }],
    warnings: ['方向 Y 用 3 阶的累计质量参与比 0.9100 < 目标 0.9000'],
    amplitude,
  }
}

/** 一份完整的三支包络：min/max/governing 的位移、反力、端力齐全。 */
function completeEnvelope(): EnvelopeCaseResult {
  const branch = (
    displacements: number[],
    reactions: number[],
    endForces: number[],
  ): CaseResult => ({
    displacements: Float64Array.from(displacements),
    reactions: Float64Array.from(reactions),
    localEndForces: singleEndForceTable(endForces),
  })
  return {
    kind: 'envelope',
    min: branch([-0.002, 0, 0, 0, 0, 0], [-100, 0, 0, 0, 0, 0], [
      0, 0, 0, 0, 0, 0, -50, 0, 0, 0, 0, 0,
    ]),
    max: branch([0.004, 0, 0, 0, 0, 0], [300, 0, 0, 0, 0, 0], [
      0, 0, 0, 0, 0, 0, 10, 0, 0, 0, 0, 0,
    ]),
    governing: branch([0.004, 0, 0, 0, 0, 0], [300, 0, 0, 0, 0, 0], [
      0, 0, 0, 0, 0, 0, -50, 0, 0, 0, 0, 0,
    ]),
    sources: [
      { name: '恒载', factor: 1.2, kind: 'static' },
      { name: '__response-spectrum__', factor: 1, kind: 'response-spectrum' },
    ],
    omissions: [],
  }
}

function makeResult(cases: Readonly<Record<string, CaseResult>> = DEFAULT_CASES): SolveResult {
  return {
    cases: Object.fromEntries(
      Object.entries(cases).map(([name, result]) => [name, { kind: 'static' as const, result }]),
    ),
    combinations: {},
    statuses: {},
    problems: {},
    provenance: {
      solverId: 'fake',
      solverVersion: '0.0.0-test',
      inputHash: 'fake',
      elementTypes: ['frame3d'],
      timestamp: new Date(0).toISOString(),
    },
  }
}

/** 手工构造一次成功的 AnalysisRun（用于测演练工作台 open 走不到的形状，如 dofs=3）。 */
function fakeRun(dofs: number, cases: Readonly<Record<string, CaseResult>>): AnalysisRun {
  return {
    solverId: 'fake',
    inputHash: 'deadbeef',
    dofs,
    derivedFingerprint: 'test/v1',
    result: makeResult(cases),
    elapsedMs: 1,
    ranAt: new Date(0).toISOString(),
  }
}

/**
 * 只实现 `struct.run` 用到的那几个方法的服务替身。
 *
 * 存在的理由：`StructWorkbench.open` 固定用默认派生规则（dofs=6），
 * 走不到 dofs=3 的分支；而"dofs=3 时不给 rotation、也不补 0"正是要钉住的决策点。
 * 替身只回答"结果长这样"，不复制任何编排语义。
 */
function fakeAnalysis(run: AnalysisRun): StructAnalysisService {
  const notUsed =
    (name: string) =>
    (): never => {
      throw new Error(`测试替身未实现 ${name}`)
    }
  return {
    open: notUsed('open'),
    // 服务面新增分析禁令查询：本替身只服务 struct.run，文档总是可分析。
    analysisBlocked: () => false,
    document: notUsed('document'),
    // 服务面新增只读派生出口：本替身只服务 struct.run，不读派生 IR。
    derivedModel: notUsed('derivedModel'),
    check: notUsed('check'),
    // 服务面新增 documentIssues()（T4e）：本替身只服务 struct.run，不读文档问题。
    documentIssues: notUsed('documentIssues'),
    run: async () => run,
    result: () => run,
    // P9：worker 结果登记入口；本替身只服务 struct.run，不登记外部结果。
    adoptRun: notUsed('adoptRun'),
    // 服务面新增删除工况结果（P3）：本替身只服务 struct.run，不删结果。
    deleteCaseResults: notUsed('deleteCaseResults'),
    // P73：解锁模型时清空全部结果缓存；本替身只服务 struct.run，不清结果。
    clearResults: notUsed('clearResults'),
    stale: false,
    checkSpecs: () => [],
    runChecks: () => [],
    importMaterial: notUsed('importMaterial'),
    importSection: notUsed('importSection'),
    // 服务面新增自动组合生成（T-auto）：本替身只服务 struct.run，不生成组合。
    combinationGenerators: () => [],
    generateCombinations: notUsed('generateCombinations'),
    // 服务面新增塑性铰容量提案（T-capacity）：本替身只服务 struct.run。
    plasticHingeCapacityProviders: () => [],
    plasticHingeProposals: notUsed('plasticHingeProposals'),
    fillPlasticHinges: notUsed('fillPlasticHinges'),
    edit: notUsed('edit'),
  }
}

interface Harness {
  readonly analysis: StructWorkbench
  readonly checks: CheckRegistry
  readonly combinationGenerators: CombinationGeneratorRegistryImpl
  readonly solver: FakeSolver
  readonly tools: readonly ToolDescriptor[]
}

/**
 * 建一套真实编排 + 替身求解器。
 *
 * 四张注册表都给真实的空实现：工具层不直接碰它们，但编排服务的依赖缺一件
 * 就会在装配期报错——那正是我们要保证的"工具表接在真实服务上"。
 */
function createHarness(
  capacityProviders: readonly PlasticHingeCapacityProvider[] = [],
): Harness {
  const solvers = new StructSolverRegistryImpl()
  const solver = new FakeSolver()
  solvers.register(solver)
  const checks = new CheckRegistry()
  const capacities = new PlasticHingeCapacityRegistryImpl()
  for (const provider of capacityProviders) capacities.register(provider)
  const combinationGenerators = new CombinationGeneratorRegistryImpl()

  const analysis = new StructWorkbench({
    solvers,
    specializations: new StructSpecializationRegistry(),
    metrics: new MetricRegistry(),
    checks,
    libraries: new LibraryRegistryImpl(),
    plasticHingeCapacities: capacities,
    combinationGenerators,
    emitDocumentChanged: () => {},
    emitResultChanged: () => {},
  })

  return { analysis, checks, combinationGenerators, solver, tools: structTools({ analysis }) }
}

/* ────────────────────────────── 工具调用 ────────────────────────────── */

const AGENT: ToolExecution = { callId: 'test-call', caller: 'agent' }

function toolNamed(tools: readonly ToolDescriptor[], name: string): ToolDescriptor {
  const found = tools.find((tool) => tool.name === name)
  assert.ok(found !== undefined, `工具表里没有 ${name}`)
  return found
}

async function call(
  tools: readonly ToolDescriptor[],
  name: string,
  args: unknown,
  execution: ToolExecution = AGENT,
): Promise<ToolOutcome> {
  return runTool(toolNamed(tools, name), args, execution)
}

/** 取出成功值；失败时把可读原因带进断言消息。 */
function okValue(outcome: ToolOutcome, label: string): unknown {
  if (!outcome.ok) assert.fail(`${label} 应成功，实际失败：${outcome.error}`)
  return outcome.value
}

/**
 * 测试侧的字段视图。
 *
 * 断言说明：`runTool` 已经用工具的 `output.schema` 校验过 `value`，
 * 下面这些接口只是让测试能按名字读字段，不是绕过输出校验的另一份真相。
 */
interface Extremum {
  readonly value: number
  readonly componentIndex: number
  readonly unit: string
}

/** 按量纲拆开的极值；某一类没有分量时省略。 */
interface ExtremumPair {
  readonly translation?: Extremum
  readonly rotation?: Extremum
}

/** 端力极值：值 + 12 元组下标 + 所属单元 + 单位。 */
interface EndForceExtremum {
  readonly value: number
  readonly componentIndex: number
  readonly elementId: number
  readonly unit: string
}

/** 六类内力里的一类：值（带符号）+ 12 元组下标（`component`）+ 所属单元 + 单位。 */
interface InternalForceExtremum {
  readonly value: number
  readonly component: number
  readonly elementId: number
  readonly unit: string
}

/** 六类内力的极值；某类缺省 = 该工况连一个可摘要单元都没有。 */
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

/** 弹簧反力极值：值（带符号）+ 结点 + 分量 + 单位。 */
interface SpringExtremum {
  readonly value: number
  readonly node?: number
  readonly component: number
  readonly unit: string
}

/** 弹簧反力摘要：参与受力的自由度个数 + 绝对值最大者（全 0 时没有 max）。 */
interface SpringSummary {
  readonly max?: SpringExtremum
  readonly activeCount: number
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
  readonly note?: string
  readonly elementForcesNote?: string
}

interface ModalSummary {
  readonly frequencies: readonly number[]
  readonly numModes: number
  readonly converged: boolean
}

interface RunOutput {
  readonly solverId: string
  readonly inputHash: string
  readonly derivedFingerprint: string
  readonly elapsedMs: number
  readonly ranAt: string
  readonly stale: boolean
  readonly note: string
  readonly analysisType:
    | 'linear'
    | 'nonlinear-static'
    | 'arc-length'
    | 'p-delta'
    | 'modal'
    | 'buckling'
    | 'time-history'
    | 'response-spectrum'
  readonly caseName?: string
  readonly skippedCombinations?: readonly { readonly name: string; readonly reason: string }[]
  readonly cases: readonly RunCase[]
  readonly modal?: ModalSummary
  readonly buckling?: { readonly factors: readonly number[] }
  readonly timeHistory?: TimeHistorySummary
  readonly nonlinear?: NonlinearSummary
  readonly arcLength?: ArcLengthSummary
  readonly pDelta?: PDeltaSummary
  readonly responseSpectrum?: ResponseSpectrumSummary
  readonly responseSpectra?: readonly (ResponseSpectrumSummary & {
    readonly caseName: string
  })[]
  readonly envelopes?: readonly EnvelopeSummary[]
}

interface SpectrumAmplitudeSummary {
  readonly semantics: string
  readonly endForces?: InternalForceExtrema
  readonly endForcesNote?: string
  readonly reactions?: {
    readonly max?: { readonly value: number; readonly dof: number; readonly unit: string }
    readonly activeCount: number
    readonly validDofCount: number
  }
  readonly reactionsNote?: string
  readonly omissions: readonly {
    readonly quantity: 'end-forces' | 'reactions'
    readonly reason: string
    readonly elementId?: number
    readonly type?: string
  }[]
}

interface ResponseSpectrumSummary {
  readonly method: 'SRSS' | 'CQC' | 'ABS'
  readonly dampingRatio: number
  readonly modesUsed: number
  readonly massRatioByDir: readonly number[]
  readonly targetMassRatio: number
  readonly periodRange: { readonly min: number; readonly max: number }
  readonly combinedMax: number
  readonly combinedDof: number
  readonly amplitude: SpectrumAmplitudeSummary
  readonly warnings?: readonly string[]
}

interface EnvelopeSummary {
  readonly caseName: string
  readonly kind: 'envelope'
  readonly combinationKind: 'linear-add'
  readonly semantics: string
  readonly sources: readonly {
    readonly name: string
    readonly factor: number
    readonly kind: 'static' | 'response-spectrum'
  }[]
  readonly omissions: readonly {
    readonly quantity: 'displacements' | 'reactions' | 'end-forces'
    readonly reason: string
    readonly source?: string
  }[]
  readonly displacements?: {
    readonly min?: ExtremumPair
    readonly max?: ExtremumPair
    readonly governing?: ExtremumPair
  }
  readonly reactions?: {
    readonly min?: ExtremumPair
    readonly max?: ExtremumPair
    readonly governing?: ExtremumPair
  }
  readonly endForces?: {
    readonly min?: InternalForceExtrema
    readonly max?: InternalForceExtrema
    readonly governing?: InternalForceExtrema
  }
  readonly note?: string
}

interface ArcLengthSummary {
  readonly steps: number
  readonly converged: boolean
  readonly finalLoadFactor: number
  readonly limitPoint?: {
    readonly loadFactor: number
    readonly displacementNorm: number
  }
}

interface NonlinearSummary {
  readonly loadFactor: number
  readonly converged: boolean
  readonly iterations: number
  readonly loadSteps: number
  readonly residualTail: readonly number[]
  readonly instability?: {
    readonly detected: boolean
    readonly snapThrough: boolean
    readonly firstUnstableStep?: number
    readonly warning?: string
  }
}

interface PDeltaSummary {
  readonly iterations: number
  readonly converged: boolean
  readonly nearCritical: boolean
  readonly iterationTail: readonly number[]
}

interface TimeHistorySummary {
  readonly dt: number
  readonly steps: number
  readonly peak: readonly {
    readonly dof: number
    readonly value: number
    readonly time: number
    readonly unit: string
  }[]
}

interface CheckTarget {
  readonly kind: 'group' | 'member'
  readonly id: number
}

interface CheckItem {
  readonly checkId: string
  readonly criterion: string
  readonly verdict: 'pass' | 'fail' | 'skipped'
  readonly skipReason?: string
  readonly demand?: number
  readonly capacity?: number
  readonly unit?: string
  readonly caseName?: string
  readonly target?: CheckTarget
  readonly targetName?: string
}

interface CheckOutput {
  readonly verdict: 'none' | 'pass' | 'fail'
  readonly total: number
  readonly pass: number
  readonly fail: number
  readonly skipped: number
  readonly summary: string
  readonly checks: readonly CheckItem[]
}

interface QueryOutput {
  readonly hasResult: boolean
  readonly stale: boolean
  readonly analysisBlocked: boolean
  readonly errorCount: number
  readonly note: string
  readonly inputHash?: string
  readonly elapsedMs?: number
  readonly solverId?: string
  readonly ranAt?: string
  readonly caseName?: string
}

function asRun(value: unknown): RunOutput {
  return value as RunOutput
}

function asCheck(value: unknown): CheckOutput {
  return value as CheckOutput
}

function asQuery(value: unknown): QueryOutput {
  return value as QueryOutput
}

/* ────────────────────────────── 验算规格 ────────────────────────────── */

const CODE_VERSION = 'test-v1'

function baseResult(id: string): CheckResult {
  return {
    checkId: id,
    verdict: 'skipped',
    criterion: `判据 ${id}`,
    inputs: {},
    codeVersion: CODE_VERSION,
    unit: 'rad',
  }
}

/** 一条恒通过的验算规格。 */
function passSpec(id: string, demand: number, capacity: number, caseName?: string): CheckSpec {
  return {
    id,
    label: `通过 ${id}`,
    code: 'TEST',
    codeVersion: CODE_VERSION,
    requiresMetrics: [],
    evaluate: () => [
      {
        ...baseResult(id),
        verdict: 'pass',
        demand,
        capacity,
        ...(caseName === undefined ? {} : { caseName }),
      },
    ],
  }
}

/** 一条恒不通过的验算规格。 */
function failSpec(id: string, demand: number, capacity: number, caseName?: string): CheckSpec {
  return {
    id,
    label: `不通过 ${id}`,
    code: 'TEST',
    codeVersion: CODE_VERSION,
    requiresMetrics: [],
    evaluate: () => [
      {
        ...baseResult(id),
        verdict: 'fail',
        demand,
        capacity,
        ...(caseName === undefined ? {} : { caseName }),
      },
    ],
  }
}

/** 一条恒跳过的验算规格（缺指标场景的替身）。 */
function skippedSpec(id: string, reason: string): CheckSpec {
  return {
    id,
    label: `跳过 ${id}`,
    code: 'TEST',
    codeVersion: CODE_VERSION,
    requiresMetrics: ['missing.metric'],
    evaluate: () => [{ ...baseResult(id), verdict: 'skipped', skipReason: reason }],
  }
}

/* ────────────────────────────── 工具表 ────────────────────────────── */

test('工具表：按 id 提供服务端只读工具（含文档摘要）', () => {
  const { tools } = createHarness()

  assert.deepEqual(
    tools.map((tool) => tool.name),
    [
      'struct.get_document',
      'struct.get_document_sample',
      'struct.get_document_stats',
      'struct.query_document',
      'struct.run',
      'struct.check',
      'struct.query_result',
      'struct.capacity',
      'struct.run_staged',
      'struct.validate',
      'struct.list_combination_generators',
      'struct.generate_combinations',
    ],
    '顺序是稳定的：工具定义一变动，模型侧 KV 缓存从第一个变化处失效（ADR-0016 §七）',
  )
  for (const tool of tools) {
    assert.equal(tool.execution, 'server')
    assert.equal(
      tool.impact,
      tool.name === 'struct.generate_combinations' ? 'irreversible' : 'read',
      `${tool.name}：只有自动组合生成会写文档，必须走确认闸门；其余工具不改文档`,
    )
    assert.ok(tool.output !== undefined, `${tool.name} 应有输出声明`)
    assert.equal(typeof tool.description, 'string')
    assert.ok(tool.description.length > 0)
  }
  assert.deepEqual(toolNamed(tools, 'struct.query_result').parameters, {}, '查状态不需要参数')
  assert.deepEqual(toolNamed(tools, 'struct.validate').parameters, {}, '校验当前文档不需要参数')
})

test('工具表：读工具不需要用户确认（impact=read 时不走确认闸门）', async () => {
  const harness = createHarness()
  harness.analysis.open(beamDocument())

  // caller=agent 且没有 confirmed：read 工具必须直接执行；写工具的确认在下方单独断言。
  const outcome = await call(harness.tools, 'struct.run', {}, { callId: 'c1', caller: 'agent' })
  assert.equal(outcome.ok, true)
})

/* ────────────────────────── struct.run：成功路径 ────────────────────────── */

test('struct.run：返回 inputHash 与各工况极值摘要，不吐原始数组', async () => {
  const harness = createHarness()
  harness.analysis.open(beamDocument())

  const value = asRun(okValue(await call(harness.tools, 'struct.run', {}), 'struct.run'))
  const run = harness.analysis.result()
  assert.ok(run !== undefined, '跑完之后工作台应有结果')

  assert.equal(value.solverId, 'fake')
  assert.equal(value.inputHash, run.inputHash, '摘要必须绑定本次结果，不能自己另算一个哈希')
  assert.equal(value.derivedFingerprint, run.derivedFingerprint)
  assert.equal(run.dofs, 6, '默认派生规则是 frame3d 六自由度；dofs 随结果一起带出')
  assert.equal(value.stale, false)
  assert.ok(Number.isFinite(value.elapsedMs) && value.elapsedMs >= 0)
  assert.ok(Number.isFinite(Date.parse(value.ranAt)), `ranAt 应是可解析的 ISO 时刻：${value.ranAt}`)
  assert.match(value.note, /已求解 2 个工况/)
  assert.match(value.note, new RegExp(`inputHash ${run.inputHash}`))

  assert.deepEqual(
    value.cases.map((item) => item.caseName),
    ['恒载', '风载'],
    '工况顺序应原样保留求解结果的键序',
  )

  const dead = value.cases[0]
  assert.ok(dead !== undefined)
  // 平动（0–2）与转动（3–5）分开取最大值、各带自己的单位。
  assert.deepEqual(dead.maxDisplacement, {
    translation: { value: 0.001, componentIndex: 2, unit: 'm' },
    rotation: { value: 0.0004, componentIndex: 3, unit: 'rad' },
  })
  assert.deepEqual(dead.maxReaction, {
    translation: { value: 90_000, componentIndex: 2, unit: 'N' },
    rotation: { value: 12_000, componentIndex: 4, unit: 'N·m' },
  })
  assert.equal(dead.note, undefined, '两类都给出了极值时不该有 note')

  const wind = value.cases[1]
  assert.ok(wind !== undefined)
  assert.deepEqual(wind.maxDisplacement, {
    translation: { value: 0.002, componentIndex: 0, unit: 'm' },
    rotation: { value: 0.0002, componentIndex: 5, unit: 'rad' },
  })
  assert.deepEqual(wind.maxReaction, {
    translation: { value: 20_000, componentIndex: 0, unit: 'N' },
    rotation: { value: 7_000, componentIndex: 5, unit: 'N·m' },
  })

  // 摘要是摘要：原始数组一个都不许出现在输出里（否则模型上下文会被撑爆）。
  assert.equal('displacements' in dead, false)
  assert.equal('reactions' in dead, false)
  assert.equal('result' in value, false)
})

test('struct.run：dofs=3（无转动自由度）时 rotation 省略，不补 0', async () => {
  // 2 个结点 × 3 自由度：[ux,uy,uz, ux,uy,uz]
  const run = fakeRun(3, {
    恒载: {
      displacements: new Float64Array([0.001, 0, 0, 0, 0.002, 0]),
      reactions: new Float64Array([100, 0, 0, 0, 0, 0]),
    },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  // 先断言"没有转动"：`assert.deepEqual` 会把实际值收窄成字面量类型，
  // 之后再读 `.rotation` 会变成类型错误（不是数据错误）。
  assert.equal(item.maxDisplacement?.rotation, undefined, 'dofs=3 没有转动自由度')
  assert.deepEqual(item.maxDisplacement, {
    translation: { value: 0.002, componentIndex: 4, unit: 'm' },
  })
  assert.equal(item.maxReaction?.rotation, undefined)
  assert.deepEqual(item.maxReaction, {
    translation: { value: 100, componentIndex: 0, unit: 'N' },
  })
})

test('struct.run：数组长度不是 dofs 的整数倍时不给极值（会错位）', async () => {
  const run = fakeRun(6, {
    畸形: { displacements: new Float64Array([0.001, 0, 0, 0]), reactions: new Float64Array([]) },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)
  assert.equal(item.maxDisplacement, undefined)
  assert.match(item.note ?? '', /不是每结点自由度 dofs=6 的整数倍/)
})

test('struct.run：事故性的缺数组/非有限值给出 note，而不是抛出或假装为 0', async () => {
  const harness = createHarness()
  harness.solver.result = makeResult({
    异常: {
      displacements: new Float64Array([0, Number.NaN, 0.001, 0, 0, 0]),
      // 没有 reactions：求解器没返回反力
    },
    空数组: { displacements: new Float64Array([]), reactions: new Float64Array([]) },
  })
  harness.analysis.open(beamDocument())

  const value = asRun(okValue(await call(harness.tools, 'struct.run', {}), 'struct.run'))

  const abnormal = value.cases.find((item) => item.caseName === '异常')
  assert.ok(abnormal !== undefined)
  assert.equal(abnormal.maxDisplacement, undefined, '含 NaN 的数组不给最大值')
  assert.match(abnormal.note ?? '', /非有限值/)
  assert.match(abnormal.note ?? '', /没有反力结果/)

  const empty = value.cases.find((item) => item.caseName === '空数组')
  assert.ok(empty !== undefined)
  assert.match(empty.note ?? '', /数组为空/)
})

/* ────────────────────────── struct.run：弹簧反力摘要 ────────────────────────── */

/** 结果数组的零值夹具（只测弹簧时让位移/反力保持"有数组且为零"）。 */
function zeros(length: number): Float64Array {
  return new Float64Array(length)
}

test('struct.run：弹簧反力按 |k·u| 取最大（符号保留），带结点/分量/单位', async () => {
  // 3 个结点 × 6 自由度：node1/comp2 = 3000 N、node3/comp2 = −8000 N（结构→地面）。
  const springForces = zeros(18)
  springForces[2] = 3000
  springForces[14] = -8000
  const run = fakeRun(6, {
    恒载: { displacements: zeros(18), reactions: zeros(18), springForces },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  // 值保留符号（= k·u），位置换成"结点序号 + 结点内分量"，单位随分量走。
  assert.deepEqual(item.spring, {
    max: { value: -8000, node: 3, component: 2, unit: 'N' },
    activeCount: 2,
  })
  assert.equal(item.note, undefined, '有非零弹簧力时不该有 note')
})

test('struct.run：平动分量为 N、转动分量为 N·m（单位由结点内 component 决定）', async () => {
  const translation = zeros(12)
  translation[2] = 1000 // node1 / comp2（平动）
  translation[8] = -500 // node2 / comp2（平动）
  const rotation = zeros(12)
  rotation[2] = 1000 // node1 / comp2（平动）
  rotation[10] = -5000 // node2 / comp4（转动 ry）
  const run = fakeRun(6, {
    平动: { displacements: zeros(12), reactions: zeros(12), springForces: translation },
    转动: { displacements: zeros(12), reactions: zeros(12), springForces: rotation },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const translationCase = value.cases.find((item) => item.caseName === '平动')
  const rotationCase = value.cases.find((item) => item.caseName === '转动')
  assert.ok(translationCase !== undefined && rotationCase !== undefined)

  assert.deepEqual(translationCase.spring?.max, {
    value: 1000,
    node: 1,
    component: 2,
    unit: 'N',
  })
  // 转动自由度的力是力矩：component>=3 → N·m（与 Support.springs 的 6 分量约定一致）。
  assert.deepEqual(rotationCase.spring?.max, {
    value: -5000,
    node: 2,
    component: 4,
    unit: 'N·m',
  })
  assert.equal(translationCase.spring?.activeCount, 2)
  assert.equal(rotationCase.spring?.activeCount, 2)
})

test('struct.run：模型里没有弹簧（springForces 全 0）→ activeCount 0、不给 max', async () => {
  const run = fakeRun(6, {
    空弹簧: {
      displacements: zeros(12),
      reactions: zeros(12),
      springForces: zeros(12),
    },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  // 全 0 是**结论**（没有参与受力的弹簧自由度），不是"给不出"：给 activeCount、不给 max。
  assert.deepEqual(item.spring, { activeCount: 0 })
  assert.equal(item.spring?.max, undefined)
  assert.equal(item.note, undefined, '全 0 不需要 note')
  assert.equal(
    JSON.stringify(value).includes('没有弹簧'),
    false,
    '全 0 用 activeCount:0 表达；不能让"缺字段"与"没有弹簧"在文案上混掉',
  )
})

test('struct.run：缺 springForces → 没有 spring 字段，且 note 不提"没有弹簧"', async () => {
  // DEFAULT_CASES 来自替身求解器：它没有导出 springForces（旧产物/替身模块的缺省）。
  const harness = createHarness()
  harness.analysis.open(beamDocument())

  const value = asRun(okValue(await call(harness.tools, 'struct.run', {}), 'struct.run'))
  assert.ok(value.cases.length > 0)
  for (const item of value.cases) {
    // 缺字段 = 求解器没给：整个 spring 字段缺省（这样调用方能与 activeCount:0 区分）。
    assert.equal('spring' in item, false, `工况 ${item.caseName} 不应有 spring 字段`)
    assert.equal(
      (item.note ?? '').includes('弹簧'),
      false,
      `工况 ${item.caseName} 的 note 不能把"求解器没给"写成"没有弹簧"：${item.note}`,
    )
  }
  assert.equal(value.note.includes('没有弹簧'), false)
})

test('struct.run：springForces 长度不是 dofs 的整数倍时不给摘要并说明（不按错位下标标 node）', async () => {
  const run = fakeRun(6, {
    畸形: {
      displacements: zeros(6),
      reactions: zeros(6),
      springForces: new Float64Array([0, 100, 0, 0]),
    },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  assert.equal(item.spring, undefined, '分块会错位时整项不给')
  assert.match(item.note ?? '', /弹簧反力/)
  assert.match(item.note ?? '', /不是每结点自由度 dofs=6 的整数倍/)
  assert.equal(item.note?.includes('没有弹簧'), false)
})

test('struct.run：弹簧反力含 NaN 时不给摘要（不把坏结果洗成"最大值为 0"）', async () => {
  const springForces = zeros(12)
  springForces[2] = 5000
  springForces[8] = Number.NaN
  const run = fakeRun(6, {
    异常: { displacements: zeros(12), reactions: zeros(12), springForces },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  assert.equal(item.spring, undefined)
  assert.match(item.note ?? '', /非有限值/)
})

test('struct.run：组合结果按系数叠加后的 springForces 摘要正确', async () => {
  // 与适配层口径一致：springForces 按组合系数线性叠加（solver.ts 已实现）。
  const dead = zeros(12)
  dead[2] = 1000 // node1 / comp2
  const wind = zeros(12)
  wind[8] = -2000 // node2 / comp2
  wind[10] = 300 // node2 / comp4（转动）
  const combined = zeros(12)
  for (let position = 0; position < combined.length; position++) {
    combined[position] = 1.2 * (dead[position] ?? 0) + 1.4 * (wind[position] ?? 0)
  }
  const run = fakeRun(6, {
    恒载: { displacements: zeros(12), reactions: zeros(12), springForces: dead },
    风载: { displacements: zeros(12), reactions: zeros(12), springForces: wind },
    基本组合: { displacements: zeros(12), reactions: zeros(12), springForces: combined },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const combination = value.cases.find((item) => item.caseName === '基本组合')
  assert.ok(combination !== undefined)

  // 叠加后：node1/comp2=1200、node2/comp2=−2800、node2/comp4=420。
  assert.deepEqual(combination.spring, {
    max: { value: -2800, node: 2, component: 2, unit: 'N' },
    activeCount: 3,
  })
})

test('struct.run：dofs=3（只平动）的弹簧分量 2 单位仍是 N，不误判成转动', async () => {
  // 2 个结点 × 3 自由度：node1/comp2 = 100 N、node2/comp2 = −200 N。
  const springForces = new Float64Array([0, 0, 100, 0, 0, -200])
  const run = fakeRun(3, {
    恒载: { displacements: new Float64Array(6), reactions: new Float64Array(6), springForces },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  assert.deepEqual(item.spring, {
    max: { value: -200, node: 2, component: 2, unit: 'N' },
    activeCount: 2,
  })
})

test('struct.run：渲染文本带出弹簧反力（结点/分量/单位/参与自由度数）', async () => {
  const springForces = zeros(12)
  springForces[8] = -8000 // node2 / comp2
  springForces[2] = 1000 // node1 / comp2
  const run = fakeRun(6, {
    恒载: { displacements: zeros(12), reactions: zeros(12), springForces },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const outcome = await call(tools, 'struct.run', {})
  assert.equal(outcome.ok, true)
  if (!outcome.ok) return
  const text = outcome.content
    .map((content) => (content.type === 'text' ? content.text : ''))
    .join('\n')
  assert.match(text, /弹簧 -8000 N/)
  assert.match(text, /结点 2 分量 2/)
  assert.match(text, /参与 2 个自由度/)
})

/* ────────────────────────── struct.run：端力摘要 ────────────────────────── */

/** 端力夹具的一个切段；缺省是 frame3d 局部 12 元组的正常情形。 */
interface EndForceFixture {
  readonly id: number
  readonly values: readonly number[]
  /** 单元类型，缺省 `'frame3d'`。 */
  readonly type?: string
  /** 端力口径，缺省 `'local'`。 */
  readonly basis?: 'local' | 'global'
}

/** 由单元夹具生成 CSR 端力表（工具摘要测试用，不依赖求解器）。 */
function endForceTable(elements: readonly EndForceFixture[]): ElementLocalEndForces {
  const values: number[] = []
  const offsets: number[] = [0]
  for (const element of elements) {
    values.push(...element.values)
    offsets.push(values.length)
  }
  return {
    values: Float64Array.from(values),
    offsets: Uint32Array.from(offsets),
    elementIds: Uint32Array.from(elements.map((element) => element.id)),
    bases: elements.map((element) => element.basis ?? 'local'),
    types: elements.map((element) => element.type ?? 'frame3d'),
  }
}

test('struct.run：端力摘要按 |值| 取最大端弯矩/轴力，带单元 id 与分量下标', async () => {
  const run = fakeRun(6, {
    恒载: {
      displacements: new Float64Array(6),
      reactions: new Float64Array(6),
      localEndForces: endForceTable([
        // 单元 1：i 端绕局部 y 弯矩 −6000（|值| 最大）、j 端绕局部 y 弯矩 100。
        { id: 1, values: [0, 0, 0, 0, -6000, 0, 0, 0, 0, 0, 100, 0] },
        // 单元 2：j 端轴力 250000（拉正）、j 端绕局部 z 弯矩 900。
        { id: 2, values: [0, 0, 0, 0, 0, 0, 250_000, 0, 0, 0, 0, 900] },
      ]),
    },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  // 弯矩取 4/5/10/11 里绝对值最大者，符号保留原值；跨单元比较。
  assert.deepEqual(item.maxBendingMoment, {
    value: -6000,
    componentIndex: 4,
    elementId: 1,
    unit: 'N·m',
  })
  // 轴力取分量 6（内核约定 +local[6] 为拉力），带出单元 id。
  assert.deepEqual(item.maxAxialForce, {
    value: 250_000,
    componentIndex: 6,
    elementId: 2,
    unit: 'N',
  })
  assert.equal(item.elementForcesNote, undefined, '给出了端力极值时不该有原因说明')
  assert.equal('localEndForces' in item, false, '摘要是摘要：原始端力数组一个都不许出现')
})

test('struct.run：求解器不返回端力时省略端力极值并说明原因（不补 0）', async () => {
  const run = fakeRun(6, {
    恒载: { displacements: new Float64Array(6), reactions: new Float64Array(6) },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  assert.equal(item.maxBendingMoment, undefined)
  assert.equal(item.maxAxialForce, undefined)
  assert.match(item.elementForcesNote ?? '', /没有局部端力/)
  assert.equal(item.note, undefined, '端力缺失不该污染位移/反力的 note')
})

test('struct.run：组合端力被整条跳过时，把组合级原因带进 elementForcesNote', async () => {
  const run = fakeRun(6, {
    基本组合: {
      displacements: new Float64Array(6),
      reactions: new Float64Array(6),
      localEndForcesOmission: {
        reason: '组合「基本组合」的端力被整条跳过：工况「风载」没有局部端力。',
        sourceCases: ['风载'],
      },
    },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  assert.equal(item.maxBendingMoment, undefined)
  assert.equal(item.maxAxialForce, undefined)
  assert.match(item.elementForcesNote ?? '', /风载/, '要指出是哪个来源工况缺端力')
  assert.match(item.elementForcesNote ?? '', /整条跳过/)
})

test('struct.run：端力段长不是 frame3d 的 12 时不给端力极值（不按下标硬猜）', async () => {
  const run = fakeRun(6, {
    桁架: {
      localEndForces: endForceTable([{ id: 1, values: [1, 2, 3, 4, 5, 6] }]),
    },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  assert.equal(item.maxBendingMoment, undefined, '6 元组不能按 frame3d 的 4/5/10/11 读')
  assert.equal(item.maxAxialForce, undefined)
  assert.match(item.elementForcesNote ?? '', /6 个分量/)
  assert.match(item.elementForcesNote ?? '', /12/)
})

test('struct.run：端力含非有限值时不给极值，也不把它当 0', async () => {
  const run = fakeRun(6, {
    坏: {
      localEndForces: endForceTable([
        { id: 1, values: [0, 0, 0, 0, Number.NaN, 0, 0, 0, 0, 0, 0, 0] },
      ]),
    },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  assert.equal(item.maxBendingMoment, undefined)
  assert.equal(item.maxAxialForce, undefined)
  assert.match(item.elementForcesNote ?? '', /非有限值/)
})

test('struct.run：梁 + 板混合端力表只摘要局部 frame3d，板的全局分量跳过并写进 note', async () => {
  const run = fakeRun(6, {
    恒载: {
      localEndForces: endForceTable([
        { id: 1, values: [0, 0, 0, 0, -6000, 0, 0, 0, 0, 0, 100, 0] },
        // shell4 的 24 个全局节点分量：数字故意比梁的弯矩大得多，若被误当局部
        // 12 元组读，会把"最大端弯矩"错误地报成板的值。
        { id: 5, values: new Array<number>(24).fill(9e9), type: 'shell4', basis: 'global' },
      ]),
    },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  assert.deepEqual(item.maxBendingMoment, {
    value: -6000,
    componentIndex: 4,
    elementId: 1,
    unit: 'N·m',
  })
  assert.match(item.elementForcesNote ?? '', /已跳过 1 个不能按局部 12 元组解释的单元/)
  assert.match(item.elementForcesNote ?? '', /shell4/)
  assert.match(item.elementForcesNote ?? '', /global/)
  assert.match(item.elementForcesNote ?? '', /只统计局部坐标下的 frame3d/)
})

test('struct.run：塑性铰（globalEndForces + bases=local）给出 maxBendingMoment，不是 note', async () => {
  // 审计缺陷：塑性铰的端力在 globalEndForces，工具只读 localEndForces 时会
  // 误报"没有端力"。这里直接钉住"有值"。
  const caseResult: CaseResult = {
    globalEndForces: endForceTable([
      {
        id: 1,
        values: [0, 0, 0, 0, -12_000, 0, 250_000, 0, 0, 0, 100, 0],
        type: 'frame3d-plastic',
        basis: 'local',
      },
    ]),
  }
  const run: AnalysisRun = {
    ...fakeRun(6, { 塑性铰: caseResult }),
    analysisType: 'nonlinear-static',
    result: legacyResult({ cases: { 塑性铰: caseResult }, nonlinear: {
        loadSteps: 1,
        iterations: 3,
        converged: true,
        loadFactor: 1,
        residualHistory: [[1e-6]],
        stepIterations: [3],
        displacements: new Float64Array(6),
      } }),
  }
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)
  assert.deepEqual(item.maxBendingMoment, {
    value: -12_000,
    componentIndex: 4,
    elementId: 1,
    unit: 'N·m',
  })
  assert.deepEqual(item.maxAxialForce, {
    value: 250_000,
    componentIndex: 6,
    elementId: 1,
    unit: 'N',
  })
  assert.equal(item.elementForcesNote, undefined, '给出了极值就不该再挂"给不出原因"')
})

test('struct.run：同一 id 在 local 表标 global、在 global 表标 local 时仍摘要且不挂跳过原因', async () => {
  // 两表同时存在的理论边界：统一入口取 globalEndForces 的局部段；摘要要能给出值，
  // 且不能把同一个 id 同时说成"已跳过"。
  const caseResult: CaseResult = {
    localEndForces: endForceTable([
      { id: 1, values: new Array<number>(24).fill(0), type: 'shell4', basis: 'global' },
    ]),
    globalEndForces: endForceTable([
      { id: 1, values: [0, 0, 0, 0, -6000, 0, 0, 0, 0, 0, 100, 0], type: 'frame3d-plastic' },
    ]),
  }
  const run: AnalysisRun = {
    ...fakeRun(6, { 混合表: caseResult }),
    analysisType: 'nonlinear-static',
    result: legacyResult({ cases: { 混合表: caseResult }, nonlinear: {
        loadSteps: 1,
        iterations: 3,
        converged: true,
        loadFactor: 1,
        residualHistory: [[1e-6]],
        stepIterations: [3],
        displacements: new Float64Array(6),
      } }),
  }
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)
  assert.equal(item.maxBendingMoment?.value, -6000)
  assert.equal(item.maxBendingMoment?.elementId, 1)
  assert.equal(item.elementForcesNote, undefined, '已摘要的单元不能再挂"已跳过"的原因')
})

test('struct.run：同一非线性结果里塑性铰有值、共旋被跳过并给出原因', async () => {
  const caseResult: CaseResult = {
    globalEndForces: endForceTable([
      { id: 1, values: [0, 0, 0, 0, -6000, 0, 0, 0, 0, 0, 100, 0], type: 'frame3d-plastic', basis: 'local' },
      {
        id: 2,
        values: new Array<number>(12).fill(9e9),
        type: 'frame3d-corotational',
        basis: 'global',
      },
    ]),
  }
  const run: AnalysisRun = {
    ...fakeRun(6, { 混合: caseResult }),
    analysisType: 'nonlinear-static',
    result: legacyResult({ cases: { 混合: caseResult }, nonlinear: {
        loadSteps: 1,
        iterations: 3,
        converged: true,
        loadFactor: 1,
        residualHistory: [[1e-6]],
        stepIterations: [3],
        displacements: new Float64Array(6),
      } }),
  }
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)
  assert.equal(item.maxBendingMoment?.elementId, 1, '极值必须来自塑性铰的局部段')
  assert.equal(item.maxBendingMoment?.value, -6000)
  assert.match(item.elementForcesNote ?? '', /frame3d-corotational/)
  assert.match(item.elementForcesNote ?? '', /全局节点分量/)
})

test('struct.run：端力表的 bases 长度与 elementIds 不一致时显式给原因（不静默按错口径读）', async () => {
  const broken: ElementLocalEndForces = {
    values: Float64Array.from([0, 0, 0, 0, -6000, 0, 0, 0, 0, 0, 0, 0]),
    offsets: Uint32Array.from([0, 12, 12]),
    elementIds: Uint32Array.from([1, 2]),
    // 刻意坏：两个单元只给一个口径标记。
    bases: ['local'],
    types: ['frame3d', 'frame3d'],
  }
  const run = fakeRun(6, { 坏: { localEndForces: broken } })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  assert.equal(item.maxBendingMoment, undefined, '口径不可判定时不能给极值')
  assert.equal(item.maxAxialForce, undefined)
  assert.match(item.elementForcesNote ?? '', /bases 长度 1 与 elementIds 长度 2 不符/)
  assert.match(item.elementForcesNote ?? '', /每个单元必须恰好有一个口径标记/)
})

test('struct.run：端力表没有 bases/types（旧缓存形状）时给可读原因，不抛 TypeError', async () => {
  // 刻意构造"新契约之前的形状"：外部缓存/第三方求解器可能只给三件套。
  const legacy = {
    values: Float64Array.from([0, 0, 0, 0, -6000, 0, 0, 0, 0, 0, 0, 0]),
    offsets: Uint32Array.from([0, 12]),
    elementIds: Uint32Array.from([1]),
  } as unknown as ElementLocalEndForces
  const run = fakeRun(6, { 旧: { localEndForces: legacy } })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  assert.equal(item.maxBendingMoment, undefined, '口径未知时不能按局部元组取极值')
  assert.match(item.elementForcesNote ?? '', /bases 长度 undefined/)
  assert.match(item.elementForcesNote ?? '', /每个单元必须恰好有一个口径标记|types 长度/)
})

test('struct.run：只有全局分量的共旋端力被跳过并给原因，不说"当前不摘要"/"求解器未返回"', async () => {
  const caseResult: CaseResult = {
    displacements: new Float64Array(6),
    globalEndForces: endForceTable([
      {
        id: 1,
        values: Array.from({ length: 12 }, (_, index) => index + 1),
        type: 'frame3d-corotational',
        basis: 'global',
      },
    ]),
  }
  const run: AnalysisRun = {
    ...fakeRun(6, { 端部力: caseResult }),
    analysisType: 'nonlinear-static',
    result: legacyResult({ cases: { 端部力: caseResult }, nonlinear: {
        loadSteps: 1,
        iterations: 3,
        converged: true,
        loadFactor: 1,
        residualHistory: [[1e-6]],
        stepIterations: [3],
        displacements: new Float64Array(6),
      } }),
  }
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  assert.equal(item.maxBendingMoment, undefined, '全局节点分量不能按局部 12 元组取极值')
  assert.match(item.elementForcesNote ?? '', /全局节点分量/)
  assert.match(item.elementForcesNote ?? '', /frame3d-corotational/)
  assert.match(item.elementForcesNote ?? '', /变形后构形/)
  assert.equal(
    /求解器未返回|当前不摘要/.test(item.elementForcesNote ?? ''),
    false,
    '端力确实在 globalEndForces 里，不能写成"未返回/当前不摘要"',
  )
  // 顶层 note 要说清口径逐单元不同，而不是说整个工况没算端力。
  assert.match(value.note, /口径逐单元不同/)
  assert.match(value.note, /集中塑性铰/)
  assert.match(value.note, /已按局部元组摘要/)
})

/* ─────────────────────── struct.run：六类内力极值 ─────────────────────── */

/**
 * 一根 frame3d 单元的 12 元组，覆盖六类内力里**每一类**都用到的两个分量。
 *
 * 数值刻意让 i 端和 j 端互有大小：轴力 i 端大、剪力 y 是 j 端大、剪力 z 是
 * i 端大、扭矩 j 端大、弯矩 y 是 j 端大、弯矩 z 是 i 端大。
 */
const SIX_FORCE_VALUES = [
  // i 端：[u, v, w, rx, ry, rz]
  1_000, -3_000, 8_000, -700, 4_000, -9_000,
  // j 端：[u, v, w, rx, ry, rz]
  -800, 5_000, -2_000, 1_200, -6_000, 100,
] as const

test('struct.run：endForces 给全六类内力（轴力/剪力 y,z/扭矩/双向弯矩），各带分量下标与单元', async () => {
  const run = fakeRun(6, {
    恒载: { localEndForces: endForceTable([{ id: 7, values: SIX_FORCE_VALUES }]) },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  assert.deepEqual(item.endForces, {
    // |local[0]| = 1000 > |local[6]| = 800 → 用 i 端 0 号分量（并在 component 标明）。
    axial: { value: 1_000, component: 0, elementId: 7, unit: 'N' },
    // 剪力 y：|7 号| 5000 > |1 号| 3000 → j 端。
    shearY: { value: 5_000, component: 7, elementId: 7, unit: 'N' },
    // 剪力 z：|2 号| 8000 > |8 号| 2000 → i 端。
    shearZ: { value: 8_000, component: 2, elementId: 7, unit: 'N' },
    // 扭矩：|9 号| 1200 > |3 号| 700 → j 端，单位 N·m。
    torsion: { value: 1_200, component: 9, elementId: 7, unit: 'N·m' },
    // 弯矩 y：|10 号| 6000 > |4 号| 4000 → j 端，符号保留负号。
    momentY: { value: -6_000, component: 10, elementId: 7, unit: 'N·m' },
    // 弯矩 z：|5 号| 9000 > |11 号| 100 → i 端。
    momentZ: { value: -9_000, component: 5, elementId: 7, unit: 'N·m' },
  })
  // 向后兼容：旧字段仍在，口径不变（4/5/10/11 绝对最大、分量 6 拉正）。
  assert.deepEqual(item.maxBendingMoment, {
    value: -9_000,
    componentIndex: 5,
    elementId: 7,
    unit: 'N·m',
  })
  assert.deepEqual(item.maxAxialForce, {
    value: -800,
    componentIndex: 6,
    elementId: 7,
    unit: 'N',
  })
  assert.equal(item.elementForcesNote, undefined)
})

test('struct.run：剪力/扭矩按 i 端与 j 端的绝对最大值取（不是只读 i 端）', async () => {
  const run = fakeRun(6, {
    恒载: {
      localEndForces: endForceTable([
        // i 端剪力 1000，j 端 900 → 取 j 端；扭矩 i 端 −200、j 端 50 → 取 i 端。
        { id: 1, values: [0, 900, 0, -200, 0, 0, 0, -1_000, 0, 50, 0, 0] },
      ]),
    },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  assert.deepEqual(item.endForces?.shearY, {
    value: -1_000,
    component: 7,
    elementId: 1,
    unit: 'N',
  })
  assert.deepEqual(item.endForces?.torsion, {
    value: -200,
    component: 3,
    elementId: 1,
    unit: 'N·m',
  })
})

test('struct.run：跨单元比较六类内力的绝对最大值（不是只看第一个单元）', async () => {
  const run = fakeRun(6, {
    恒载: {
      localEndForces: endForceTable([
        { id: 1, values: [0, 100, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
        // 单元 2 的剪力 z 与扭矩都更大；单元 3 的弯矩 y 更大。
        { id: 2, values: [0, 0, -4_000, 800, 0, 0, 0, 0, 0, 0, 0, 0] },
        { id: 3, values: [0, 0, 0, 0, 7_500, 0, 0, 0, 0, 0, 0, 0] },
      ]),
    },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  assert.equal(item.endForces?.shearY?.elementId, 1)
  assert.deepEqual(item.endForces?.shearZ, { value: -4_000, component: 2, elementId: 2, unit: 'N' })
  assert.deepEqual(item.endForces?.torsion, { value: 800, component: 3, elementId: 2, unit: 'N·m' })
  assert.deepEqual(item.endForces?.momentY, { value: 7_500, component: 4, elementId: 3, unit: 'N·m' })
})

test('struct.run：轴力两端等值反号时取分量 6（拉正），与旧字段符号口径一致', async () => {
  const run = fakeRun(6, {
    恒载: {
      localEndForces: endForceTable([
        { id: 1, values: [-250_000, 0, 0, 0, 0, 0, 250_000, 0, 0, 0, 0, 0] },
      ]),
    },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  assert.deepEqual(item.endForces?.axial, {
    value: 250_000,
    component: 6,
    elementId: 1,
    unit: 'N',
  })
  assert.deepEqual(item.maxAxialForce, {
    value: 250_000,
    componentIndex: 6,
    elementId: 1,
    unit: 'N',
  })
})

test('struct.run：缺端力时不给 endForces（不补 0），原因进 elementForcesNote', async () => {
  const run = fakeRun(6, {
    恒载: { displacements: new Float64Array(6), reactions: new Float64Array(6) },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  assert.equal(item.endForces, undefined)
  assert.equal('endForces' in item, false, '缺端力不能补一个"0 内力"的分组')
  assert.match(item.elementForcesNote ?? '', /没有局部端力/)
})

test('struct.run：端力口径是 global 时不给 endForces，note 指出不是求解器没给', async () => {
  const run = fakeRun(6, {
    恒载: {
      localEndForces: endForceTable([
        { id: 1, values: new Array<number>(12).fill(9e9), type: 'shell4', basis: 'global' },
      ]),
    },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  assert.equal(item.endForces, undefined)
  assert.match(item.elementForcesNote ?? '', /全局节点分量/)
  assert.match(item.elementForcesNote ?? '', /frame3d/)
})

test('struct.run：局部基下的桁架端力（非 frame3d 类型）不给 endForces，并列出跳过原因', async () => {
  const run = fakeRun(6, {
    恒载: {
      localEndForces: endForceTable([
        { id: 1, values: [1, 2, 3, 0, 0, 0, 4, 5, 6, 0, 0, 0], type: 'bar' },
      ]),
    },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  assert.equal(item.endForces, undefined)
  assert.match(item.elementForcesNote ?? '', /bar/)
  assert.match(item.elementForcesNote ?? '', /不是 12 个|该单元类型的分量含义与 frame3d 不同/)
})

test('struct.run：六类内力里有一个分量非有限 → 整组 endForces 不给（不把坏值洗成极值）', async () => {
  const run = fakeRun(6, {
    坏: {
      localEndForces: endForceTable([
        { id: 1, values: [0, 0, 0, 0, 0, 0, 0, 0, 0, Number.NaN, 0, 0] },
      ]),
    },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  assert.equal(item.endForces, undefined)
  assert.equal(item.maxBendingMoment, undefined)
  assert.match(item.elementForcesNote ?? '', /非有限值/)
  assert.match(item.elementForcesNote ?? '', /9/, '要指出是 9 号分量坏了')
})

test('struct.run：梁 + 板混合时 endForces 只统计局部 frame3d，并在 note 里列出被跳过的单元', async () => {
  const run = fakeRun(6, {
    恒载: {
      localEndForces: endForceTable([
        { id: 1, values: SIX_FORCE_VALUES },
        { id: 5, values: new Array<number>(24).fill(9e9), type: 'shell4', basis: 'global' },
      ]),
    },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  assert.equal(item.endForces?.momentZ?.elementId, 1, '极值只能来自局部 frame3d 段')
  assert.match(item.elementForcesNote ?? '', /已跳过 1 个不能按局部 12 元组解释的单元/)
  assert.match(item.elementForcesNote ?? '', /shell4/)
})

/* ─────────────────────────── struct.run：质量摘要 ─────────────────────────── */

/** 4 结点 frame3d 的集中质量：平动 3 个方向各一份，转动为 0；总质量 5900 kg。 */
function portalMassArray(): Float64Array {
  const perNode = [800, 2150, 800, 2150]
  const mass = new Float64Array(4 * 6)
  for (let node = 0; node < perNode.length; node++) {
    for (let component = 0; component < 3; component++) {
      mass[node * 6 + component] = perNode[node]!
    }
  }
  return mass
}

test('struct.run：mass 摘要给总质量与有质量的自由度数（分量 0 求和，不按平动方向重复计数）', async () => {
  const run = fakeRun(6, {
    恒载: { displacements: zeros(24), reactions: zeros(24), mass: portalMassArray() },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  // 总质量 = 800 + 2150 + 800 + 2150 = 5900 kg；活跃自由度 = 4 结点 × 3 平动 = 12。
  assert.deepEqual(item.mass, { total: 5_900, activeCount: 12 })
  assert.equal(item.note, undefined)
  assert.deepEqual(Object.keys(item.mass ?? {}).sort(), ['activeCount', 'total'], '摘要不吐原始质量数组')
})

test('struct.run：mass 全 0 → total 0、activeCount 0（模型未赋质量，不是求解器没给）', async () => {
  const run = fakeRun(6, {
    恒载: { displacements: zeros(12), reactions: zeros(12), mass: new Float64Array(12) },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  assert.deepEqual(item.mass, { total: 0, activeCount: 0 })
  assert.equal(item.note, undefined, '全 0 是结论，不是"给不出"，不该写 note')
})

test('struct.run：缺 mass 字段 → 不给 mass，note 也不提"质量"', async () => {
  const run = fakeRun(6, {
    恒载: { displacements: new Float64Array(6), reactions: new Float64Array(6) },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))
  const item = value.cases[0]
  assert.ok(item !== undefined)

  assert.equal(item.mass, undefined)
  assert.equal('mass' in item, false)
  assert.equal(/质量/.test(item.note ?? ''), false, '缺字段 = 求解器没导出，不能写成"没有质量"')
  assert.equal(/mass|质量/.test(item.note ?? ''), false)
})

test('struct.run：质量数组长度不是 dofs 整数倍/含非有限值 → 不给 mass 并说明原因', async () => {
  const badLength = fakeRun(6, { 恒载: { mass: new Float64Array(7) } })
  const badLengthValue = asRun(
    okValue(await call(structTools({ analysis: fakeAnalysis(badLength) }), 'struct.run', {}), 'struct.run'),
  )
  const badLengthItem = badLengthValue.cases[0]
  assert.ok(badLengthItem !== undefined)
  assert.equal(badLengthItem.mass, undefined)
  assert.match(badLengthItem.note ?? '', /质量数组长度 7/)

  const nonFinite = new Float64Array(12)
  nonFinite[0] = 100
  nonFinite[7] = Number.NaN
  const badValue = fakeRun(6, { 恒载: { mass: nonFinite } })
  const badValueItem = asRun(
    okValue(await call(structTools({ analysis: fakeAnalysis(badValue) }), 'struct.run', {}), 'struct.run'),
  ).cases[0]
  assert.ok(badValueItem !== undefined)
  assert.equal(badValueItem.mass, undefined)
  assert.match(badValueItem.note ?? '', /非有限值/)
})

test('struct.run：组合结果的 mass.total 与单工况相同（摘要不按组合系数缩放质量）', async () => {
  // 求解器保证组合的 mass 是模型固有属性（同一模型各工况逐位相同，取任一来源）。
  // 摘要必须如实报同一个数，不能按组合系数再乘一次：1.2 + 1.4 = 2.6 × 5900 = 15340。
  const mass = portalMassArray()
  const run = fakeRun(6, {
    恒载: { displacements: zeros(24), reactions: zeros(24), mass },
    风载: { displacements: zeros(24), reactions: zeros(24), mass },
    基本组合: { displacements: zeros(24), reactions: zeros(24), mass },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const outcome = await call(tools, 'struct.run', {})
  assert.equal(outcome.ok, true)
  if (!outcome.ok) return
  const value = asRun(okValue(outcome, 'struct.run'))
  const byName = new Map(value.cases.map((item) => [item.caseName, item]))
  const single = byName.get('恒载')?.mass
  const combined = byName.get('基本组合')?.mass

  assert.deepEqual(single, { total: 5_900, activeCount: 12 })
  assert.deepEqual(combined, single, '组合的 mass 摘要必须与单工况完全一致')
  assert.notEqual(combined?.total, 5_900 * 2.6, '不得给出 2.6 × 的叠加值')

  const text = outcome.content
    .map((content) => (content.type === 'text' ? content.text : ''))
    .join('\n')
  assert.match(text, /基本组合：[^\n]*质量 5900 kg（12 个自由度有质量）/)
})

test('struct.run：渲染文本写明六类内力与质量（含分量/单元/参与自由度数）', async () => {
  const run = fakeRun(6, {
    恒载: {
      localEndForces: endForceTable([{ id: 1, values: SIX_FORCE_VALUES }]),
      mass: portalMassArray(),
    },
  })
  const tools = structTools({ analysis: fakeAnalysis(run) })

  const outcome = await call(tools, 'struct.run', {})
  assert.equal(outcome.ok, true)
  if (!outcome.ok) return
  const text = outcome.content
    .map((content) => (content.type === 'text' ? content.text : ''))
    .join('\n')
  assert.match(text, /内力（按绝对值取最大、符号保留）/)
  assert.match(text, /轴力 1000 N（分量 0，单元 1）/)
  assert.match(text, /剪力 y 5000 N（分量 7，单元 1）/)
  assert.match(text, /扭矩 1200 N·m（分量 9，单元 1）/)
  assert.match(text, /弯矩 z -9000 N·m（分量 5，单元 1）/)
  assert.match(text, /质量 5900 kg（12 个自由度有质量）/)
})

/* ────────────────────────── struct.run：错误语义 ────────────────────────── */

test('struct.run：未打开文档时返回可操作错误（指向 open）', async () => {
  const harness = createHarness()
  const outcome = await call(harness.tools, 'struct.run', {})

  assert.equal(outcome.ok, false)
  if (outcome.ok) return
  assert.match(outcome.error, /还没有打开文档/)
  assert.match(outcome.error, /open\(document\)/)
})

test('struct.run：并发计算时原样透传工作台的拒绝消息', async () => {
  const harness = createHarness()
  harness.analysis.open(beamDocument())

  const gate = deferred()
  harness.solver.gate = gate.promise

  // 第一次调用挂起的求解上；第二次必须被编排层拒绝，而不是排队或返回同一 Promise。
  const first = call(harness.tools, 'struct.run', {})
  await Promise.resolve()
  const second = await call(harness.tools, 'struct.run', {})

  assert.equal(second.ok, false)
  if (second.ok) return
  // 原文（含"同一时刻只跑一次求解"）必须保留：工具层不改写成"内部错误"。
  assert.match(second.error, /已有一次计算在进行/)
  assert.match(second.error, /同一时刻只跑一次求解/)
  assert.match(second.error, /需要同时算两份模型/)

  gate.resolve()
  assert.equal((await first).ok, true, '第一次调用应正常完成')
})

test('struct.run：caseName 不存在时透传可操作错误并列出可用工况', async () => {
  const harness = createHarness()
  harness.analysis.open(beamDocument())

  const outcome = await call(harness.tools, 'struct.run', { caseName: '雪载' })

  assert.equal(outcome.ok, false)
  if (outcome.ok) return
  assert.match(outcome.error, /工况 "雪载" 不存在/)
  assert.match(outcome.error, /恒载/, '错误里要列出可用工况，模型才改得对')
  assert.match(outcome.error, /风载/)
  assert.equal(harness.solver.calls, 0, '校验失败不应真的开始求解')
})

test('struct.run：solverId 未登记时透传求解器注册表的错误', async () => {
  const harness = createHarness()
  harness.analysis.open(beamDocument())

  const outcome = await call(harness.tools, 'struct.run', { solverId: '不存在' })

  assert.equal(outcome.ok, false)
  if (outcome.ok) return
  assert.match(outcome.error, /无法选定求解器/)
  assert.match(outcome.error, /未登记的求解器/)
  assert.match(outcome.error, /fake/, '列出可用求解器，调用方才改得对')
})

test('struct.run：只解一个工况时原样记录 caseName，被跳过的组合如实带出', async () => {
  const harness = createHarness()
  // 真实求解器在单工况时只返回那一个工况；替身也按这个行为来，避免测到替身的惰性。
  harness.solver.result = makeResult({ 恒载: DEAD_CASE })
  harness.analysis.open(beamDocument())

  const value = asRun(okValue(await call(harness.tools, 'struct.run', { caseName: '恒载' }), 'struct.run'))

  assert.equal(value.caseName, '恒载')
  assert.deepEqual(
    value.cases.map((item) => item.caseName),
    ['恒载'],
  )
  // 基本组合引用了未解的"风载"：编排层会滤掉它，工具必须原样带出（不静默丢弃）。
  assert.deepEqual(value.skippedCombinations, [
    { name: '基本组合', reason: '引用了未求解的工况：风载' },
  ])
  assert.match(value.note, /只解了工况「恒载」/)
  assert.match(value.note, /已跳过 1 个荷载组合/)
})

/* ────────────────────────── struct.check ────────────────────────── */

test('struct.check：零规格时 verdict=none，并明确写"未配置规范验算"', async () => {
  const harness = createHarness()
  harness.analysis.open(beamDocument())
  assert.equal((await call(harness.tools, 'struct.run', {})).ok, true)

  const value = asCheck(okValue(await call(harness.tools, 'struct.check', {}), 'struct.check'))

  assert.equal(value.verdict, 'none', '零规格不是通过')
  assert.equal(value.total, 0)
  assert.equal(value.pass, 0)
  assert.equal(value.fail, 0)
  assert.equal(value.skipped, 0)
  assert.deepEqual(value.checks, [])
  assert.match(value.summary, /未配置规范验算/, '必须说清"没配置"，而不是让模型读成通过')
  assert.match(value.summary, /不能得出"通过"结论/)
})

test('struct.check：全部跳过时 verdict=none，并列出原因', async () => {
  const harness = createHarness()
  harness.checks.register(skippedSpec('check.only', '缺少指标 storey.drift-ratio，请装配多高层特化插件'))
  harness.analysis.open(beamDocument())
  assert.equal((await call(harness.tools, 'struct.run', {})).ok, true)

  const value = asCheck(okValue(await call(harness.tools, 'struct.check', {}), 'struct.check'))

  assert.equal(value.verdict, 'none', '全部跳过不是通过')
  assert.equal(value.total, 1)
  assert.equal(value.skipped, 1)
  assert.match(value.summary, /全部跳过/)
  assert.match(value.summary, /缺少指标 storey\.drift-ratio/)
  assert.equal(value.checks[0]?.skipReason, '缺少指标 storey.drift-ratio，请装配多高层特化插件')
})

test('struct.check：三态计数与逐条字段（checkId/criterion/verdict/demand/capacity/unit/caseName）', async () => {
  const harness = createHarness()
  harness.checks.register(passSpec('check.pass', 0.001, 1 / 550, '恒载'))
  harness.checks.register(failSpec('check.fail', 0.003, 1 / 550, '风载'))
  harness.checks.register(skippedSpec('check.skip', '缺少指标'))
  harness.analysis.open(beamDocument())
  assert.equal((await call(harness.tools, 'struct.run', {})).ok, true)

  const value = asCheck(okValue(await call(harness.tools, 'struct.check', {}), 'struct.check'))

  assert.equal(value.verdict, 'fail')
  assert.equal(value.total, 3)
  assert.equal(value.pass, 1)
  assert.equal(value.fail, 1)
  assert.equal(value.skipped, 1)
  assert.deepEqual(
    value.checks.map((item) => item.checkId),
    ['check.pass', 'check.fail', 'check.skip'],
    '顺序必须按规格注册顺序（计算书章节顺序）',
  )

  const passing = value.checks[0]
  assert.ok(passing !== undefined)
  assert.equal(passing.criterion, '判据 check.pass')
  assert.equal(passing.verdict, 'pass')
  assert.equal(passing.demand, 0.001)
  assert.equal(passing.capacity, 1 / 550)
  assert.equal(passing.unit, 'rad')
  assert.equal(passing.caseName, '恒载')
  assert.equal(passing.skipReason, undefined)

  const failing = value.checks[1]
  assert.ok(failing !== undefined)
  assert.equal(failing.verdict, 'fail')
  assert.equal(failing.demand, 0.003)

  assert.match(value.summary, /3 项判据：1 通过、1 不通过、1 跳过/)
  assert.match(value.summary, /不通过：check\.fail/)
})

test('struct.check：同 checkId 的多条判据带出 target 与楼层名（回答"哪一层超限"）', async () => {
  const harness = createHarness()
  const spec: CheckSpec = {
    id: 'check.storey-drift',
    label: '层间位移角',
    code: 'TEST',
    codeVersion: CODE_VERSION,
    requiresMetrics: [],
    evaluate: () => [
      {
        ...baseResult('check.storey-drift'),
        verdict: 'fail',
        target: { kind: 'group', id: 11 },
        demand: 0.0025,
        capacity: 1 / 550,
        caseName: '风载',
      },
      {
        ...baseResult('check.storey-drift'),
        verdict: 'pass',
        target: { kind: 'group', id: 12 },
        demand: 0.0012,
        capacity: 1 / 550,
        caseName: '风载',
      },
    ],
  }
  harness.checks.register(spec)
  harness.analysis.open(beamDocument([STOREY_1, STOREY_2]))
  assert.equal((await call(harness.tools, 'struct.run', {})).ok, true)

  const value = asCheck(okValue(await call(harness.tools, 'struct.check', {}), 'struct.check'))

  assert.equal(value.total, 2)
  assert.equal(value.verdict, 'fail')
  assert.deepEqual(
    value.checks.map((item) => item.checkId),
    ['check.storey-drift', 'check.storey-drift'],
    '同一 checkId 按楼层各一条，不能合并',
  )
  assert.deepEqual(
    value.checks.map((item) => item.target),
    [
      { kind: 'group', id: 11 },
      { kind: 'group', id: 12 },
    ],
    'target.id 必须区分开——否则"哪一层超限"无法回答',
  )
  assert.deepEqual(
    value.checks.map((item) => item.targetName),
    ['1F', '2F'],
    '分组名从当前文档的 groups 查',
  )
  assert.equal(value.checks[0]?.demand, 0.0025)
  assert.equal(value.checks[1]?.verdict, 'pass')
  // 汇总也要点名实体，而不只是重复 checkId。
  assert.match(value.summary, /1F/)
  assert.match(value.summary, /check\.storey-drift（1F #11）/)

  // 嵌套必填：target 的 kind + id 缺一不可。
  const schema = toolNamed(harness.tools, 'struct.check').output?.schema
  assert.ok(schema !== undefined)
  assert.deepEqual(validateValue(schema, value), { ok: true })
  const missingTargetId = {
    ...value,
    checks: [{ ...value.checks[0], target: { kind: 'group' } }],
  }
  assert.equal(validateValue(schema, missingTargetId).ok, false)
})

test('struct.check：有通过项也有跳过项时 verdict=pass，但跳过数必须显示', async () => {
  const harness = createHarness()
  harness.checks.register(passSpec('check.pass', 0.001, 1 / 550))
  harness.checks.register(skippedSpec('check.skip', '缺少指标'))
  harness.analysis.open(beamDocument())
  assert.equal((await call(harness.tools, 'struct.run', {})).ok, true)

  const value = asCheck(okValue(await call(harness.tools, 'struct.check', {}), 'struct.check'))

  assert.equal(value.verdict, 'pass')
  assert.equal(value.skipped, 1)
  assert.match(value.summary, /1 项跳过/)
  assert.match(value.summary, /跳过不等于通过/)
})

test('struct.check：结果已过期时显式失败，要求重新 struct.run', async () => {
  const harness = createHarness()
  harness.analysis.open(beamDocument())
  assert.equal((await call(harness.tools, 'struct.run', {})).ok, true)

  // 改材料 E：派生出的 IR 变了，inputHash 不再匹配，旧结果必须失效（ADR-0017 §一）。
  harness.analysis.edit((store) => {
    store.updateMaterial('mat-3', { name: 'C30', kind: 'concrete', elastic: { E: 3.1e7, nu: 0.2, density: 2500 / 9.80665 } })
  })

  const outcome = await call(harness.tools, 'struct.check', {})
  assert.equal(outcome.ok, false)
  if (outcome.ok) return
  assert.match(outcome.error, /结果已过期/)
  assert.match(outcome.error, /struct\.run/)
})

test('struct.check：从未求解时给出"先 struct.run"的可操作错误', async () => {
  const harness = createHarness()
  harness.analysis.open(beamDocument())

  const outcome = await call(harness.tools, 'struct.check', {})
  assert.equal(outcome.ok, false)
  if (outcome.ok) return
  assert.match(outcome.error, /还没有成功求解过/)
  assert.match(outcome.error, /struct\.run/)
})

test('struct.check：未打开文档时透传可操作的打开提示', async () => {
  const harness = createHarness()

  const outcome = await call(harness.tools, 'struct.check', {})
  assert.equal(outcome.ok, false)
  if (outcome.ok) return
  assert.match(outcome.error, /还没有打开文档/)
  assert.match(outcome.error, /open\(document\)/)
})

test('struct.check：checkIds 只跑指定条目，且不改变规格顺序', async () => {
  const harness = createHarness()
  harness.checks.register(passSpec('check.first', 0.001, 1 / 550))
  harness.checks.register(failSpec('check.second', 0.003, 1 / 550))
  harness.analysis.open(beamDocument())
  assert.equal((await call(harness.tools, 'struct.run', {})).ok, true)

  const value = asCheck(
    okValue(await call(harness.tools, 'struct.check', { checkIds: ['check.second'] }), 'struct.check'),
  )

  assert.equal(value.total, 1)
  assert.equal(value.checks[0]?.checkId, 'check.second')
  assert.equal(value.verdict, 'fail')
})

test('struct.check：未知 checkIds 显式失败并列出可用 id', async () => {
  const harness = createHarness()
  harness.checks.register(passSpec('check.known', 0.001, 1 / 550))
  harness.analysis.open(beamDocument())
  assert.equal((await call(harness.tools, 'struct.run', {})).ok, true)

  const outcome = await call(harness.tools, 'struct.check', { checkIds: ['check.missing'] })

  assert.equal(outcome.ok, false)
  if (outcome.ok) return
  assert.match(outcome.error, /未登记的验算 id/)
  assert.match(outcome.error, /check\.known/)
})

test('struct.check：空 checkIds 表示显式一条都不跑，verdict=none 且不冒充通过', async () => {
  const harness = createHarness()
  harness.checks.register(passSpec('check.known', 0.001, 1 / 550))
  harness.analysis.open(beamDocument())
  assert.equal((await call(harness.tools, 'struct.run', {})).ok, true)

  const value = asCheck(okValue(await call(harness.tools, 'struct.check', { checkIds: [] }), 'struct.check'))

  assert.equal(value.verdict, 'none')
  assert.equal(value.total, 0)
  assert.deepEqual(value.checks, [])
  assert.match(value.summary, /没有执行任何验算/)
  assert.match(value.summary, /不等于"通过"/)
})

/* ────────────────────────── struct.query_result ────────────────────────── */

test('struct.query_result：没有结果时如实说"还没有"，不抛错', async () => {
  const harness = createHarness()

  const value = asQuery(
    okValue(await call(harness.tools, 'struct.query_result', {}), 'struct.query_result'),
  )

  assert.equal(value.hasResult, false)
  assert.equal(value.stale, false)
  // 未打开文档时：没有可分析的对象，也就谈不上禁止分析 / 文档问题。
  assert.equal(value.analysisBlocked, false)
  assert.equal(value.errorCount, 0)
  assert.match(value.note, /还没有可用结果/)
  assert.match(value.note, /struct\.run/)
  assert.equal(value.inputHash, undefined)
})

test('struct.query_result：editable 打开的坏文档 → analysisBlocked=true + error 数，不指引去 run', async () => {
  const harness = createHarness()
  const base = beamDocument()
  const member = base.members[0]
  assert.ok(member !== undefined)
  // 重复 id：内容层 error（文件层不可解释的错误会连 editable 都拒绝）。
  harness.analysis.open({ ...base, members: [member, member] }, { mode: 'editable' })
  assert.equal(harness.analysis.analysisBlocked(), true)

  const value = asQuery(
    okValue(await call(harness.tools, 'struct.query_result', {}), 'struct.query_result'),
  )

  assert.equal(value.hasResult, false)
  assert.equal(value.stale, false, '打开即禁止分析：没有"过期的旧结果"')
  assert.equal(value.analysisBlocked, true)
  assert.equal(value.errorCount, 1, '展示口径的 error 数（member-duplicate）')
  assert.match(value.note, /只能编辑/)
  assert.match(value.note, /重新打开/)
  assert.doesNotMatch(value.note, /请先调用 struct\.run/, '不要指引用户去 run——只会再被拒绝')
  assert.equal('inputHash' in value, false)
})

test('struct.query_result：有结果时给出 inputHash/elapsedMs/solverId', async () => {
  const harness = createHarness()
  harness.analysis.open(beamDocument())
  assert.equal((await call(harness.tools, 'struct.run', {})).ok, true)
  const run = harness.analysis.result()
  assert.ok(run !== undefined)

  const value = asQuery(
    okValue(await call(harness.tools, 'struct.query_result', {}), 'struct.query_result'),
  )

  assert.equal(value.hasResult, true)
  assert.equal(value.stale, false)
  assert.equal(value.analysisBlocked, false, '有结果就一定不在分析禁令下')
  assert.equal(value.errorCount, 0)
  assert.equal(value.inputHash, run.inputHash)
  assert.equal(value.elapsedMs, run.elapsedMs)
  assert.equal(value.solverId, run.solverId)
  assert.equal(value.ranAt, run.ranAt)
  assert.match(value.note, /有可用结果/)
})

test('struct.query_result：结果过期时 stale=true，且不给旧数值', async () => {
  const harness = createHarness()
  harness.analysis.open(beamDocument())
  assert.equal((await call(harness.tools, 'struct.run', {})).ok, true)
  harness.analysis.edit((store) => {
    store.updateMaterial('mat-3', { name: 'C30', kind: 'concrete', elastic: { E: 3.1e7, nu: 0.2, density: 2500 / 9.80665 } })
  })

  const value = asQuery(
    okValue(await call(harness.tools, 'struct.query_result', {}), 'struct.query_result'),
  )

  assert.equal(value.stale, true)
  assert.equal(value.hasResult, false)
  assert.equal(value.analysisBlocked, false, '过期不是分析禁令：文档仍可分析，只是结果旧了')
  assert.equal(value.errorCount, 0)
  assert.equal('inputHash' in value, false, '过期时不得给出旧结果的哈希/耗时/求解器')
  assert.equal('elapsedMs' in value, false)
  assert.equal('solverId' in value, false)
  assert.match(value.note, /已过期/)
  assert.match(value.note, /struct\.run/)
})

/* ────────────────────────── 输出 schema ────────────────────────── */

test('输出 schema：真实输出通过校验，删掉任何必填字段都会被判为不符合声明', async () => {
  const harness = createHarness()
  harness.checks.register(passSpec('check.pass', 0.001, 1 / 550, '恒载'))
  harness.analysis.open(beamDocument())
  const runOutcome = await call(harness.tools, 'struct.run', {})
  const checkOutcome = await call(harness.tools, 'struct.check', {})
  const queryOutcome = await call(harness.tools, 'struct.query_result', {})
  assert.equal(runOutcome.ok, true)
  assert.equal(checkOutcome.ok, true)
  assert.equal(queryOutcome.ok, true)
  if (!runOutcome.ok || !checkOutcome.ok || !queryOutcome.ok) return

  const cases: readonly [string, unknown, readonly string[]][] = [
    [
      'struct.run',
      runOutcome.value,
      [
        'solverId',
        'inputHash',
        'derivedFingerprint',
        'elapsedMs',
        'ranAt',
        'stale',
        'note',
        'analysisType',
        'cases',
      ],
    ],
    [
      'struct.check',
      checkOutcome.value,
      ['verdict', 'total', 'pass', 'fail', 'skipped', 'summary', 'checks'],
    ],
    [
      'struct.query_result',
      queryOutcome.value,
      ['hasResult', 'stale', 'analysisBlocked', 'errorCount', 'note'],
    ],
  ]

  for (const [name, value, requiredKeys] of cases) {
    const schema = toolNamed(harness.tools, name).output?.schema
    assert.ok(schema !== undefined, `${name} 应有输出 schema`)
    assert.deepEqual(validateValue(schema, value), { ok: true }, `${name} 的真实输出应通过自身 schema`)

    for (const key of requiredKeys) {
      // 断言说明：`value` 已过 schema 校验，是普通对象；展开只为构造"缺这个字段"的反例。
      const broken = { ...(value as Record<string, unknown>) }
      delete broken[key]
      const checked = validateValue(schema, broken)
      assert.equal(
        checked.ok,
        false,
        `${name}.${key} 必须声明 required，否则缺字段也会被当成合法输出（本仓踩过这个坑）`,
      )
    }
  }

  // 嵌套必填同样要查：工况缺 caseName、判据缺 verdict 都必须被拒。
  const runSchema = toolNamed(harness.tools, 'struct.run').output?.schema
  assert.ok(runSchema !== undefined)
  const missingCaseName = {
    ...(runOutcome.value as Record<string, unknown>),
    // 极值结构本身合法，只缺 caseName：命中"嵌套必填"而不是别的形状错误。
    cases: [{ maxDisplacement: { translation: { value: 1, componentIndex: 0, unit: 'm' } } }],
  }
  assert.equal(validateValue(runSchema, missingCaseName).ok, false)

  const checkSchema = toolNamed(harness.tools, 'struct.check').output?.schema
  assert.ok(checkSchema !== undefined)
  const missingCheckId = {
    ...(checkOutcome.value as Record<string, unknown>),
    checks: [{ criterion: '判据', verdict: 'pass' }],
  }
  assert.equal(validateValue(checkSchema, missingCheckId).ok, false)
})

test('输出 schema：缺 required 的反例确实被拒绝（参数.verdict: 必填）', () => {
  const { tools } = createHarness()
  const schema = toolNamed(tools, 'struct.check').output?.schema
  assert.ok(schema !== undefined)

  const counterexample = {
    total: 0,
    pass: 0,
    fail: 0,
    skipped: 0,
    summary: '未配置规范验算',
    checks: [],
    // 故意缺 verdict：若 schema 忘了 required，这里会被判合法。
  }

  const checked = validateValue(schema, counterexample)
  assert.equal(checked.ok, false)
  if (checked.ok) return
  assert.ok(
    checked.issues.includes('参数.verdict: 必填'),
    `实际问题清单：${checked.issues.join('；')}`,
  )
})

/* ────────────────────────── 参数校验 ────────────────────────── */

test('参数校验：类型不对时返回问题清单，而不是抛异常或带错执行', async () => {
  const harness = createHarness()
  harness.analysis.open(beamDocument())

  const badCaseName = await call(harness.tools, 'struct.run', { caseName: 42 })
  assert.equal(badCaseName.ok, false)
  if (!badCaseName.ok) {
    assert.match(badCaseName.error, /参数不合法/)
    assert.ok(badCaseName.issues?.some((issue) => issue.includes('caseName')))
  }

  const badCheckIds = await call(harness.tools, 'struct.check', { checkIds: 'check.one' })
  assert.equal(badCheckIds.ok, false)
  if (!badCheckIds.ok) {
    assert.ok(badCheckIds.issues?.some((issue) => issue.includes('checkIds')))
  }

  assert.equal(harness.solver.calls, 0, '参数不合法时不能真的开始求解')
})

/* ────────────────────────── 工具 ────────────────────────── */

interface Deferred {
  readonly promise: Promise<void>
  readonly resolve: () => void
}

/** 手控 Promise，用来把一次求解卡在"进行中"。 */
function deferred(): Deferred {
  let resolve: () => void = () => {}
  const promise = new Promise<void>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

/* ────────────────────── 模态 / 屈曲摘要（T-modal） ────────────────────── */

/** 分析类型不同的同一份梁文档（v4：分析类型按**工况**声明）。 */
function documentWithAnalysisType(type: string): ProjectDocumentV8 {
  const base = beamDocument()
  const firstCaseName = base.loadCases[0]?.name ?? '恒载'
  const baseConfig = {
    discretization: {},
    assumptions: {
      rigidDiaphragm: false,
      planeSection: true,
      slabInplaneStiffness: false,
    },
  } as const
  switch (type) {
    case 'modal':
      return {
        ...base,
        analysisConfig: baseConfig,
        loadCases: [
          ...base.loadCases,
          {
            name: '模态',
            type: 'modal',
            spec: { type: 'modal', numModes: 10, massSource: 'dead', method: 'eigen' },
          },
        ],
      }
    case 'buckling':
      return {
        ...base,
        analysisConfig: baseConfig,
        loadCases: [
          ...base.loadCases,
          {
            name: '屈曲',
            type: 'buckling',
            spec: { type: 'buckling', numModes: 10, referenceCase: firstCaseName },
          },
        ],
      }
    case 'response-spectrum': {
      // v7 只接受命名谱引用：夹具把点列提升成 responseSpectra 定义。
      const spectrumId = base.nextId ?? 100
      return {
        ...base,
        nextId: spectrumId + 1,
        responseSpectra: [
          ...(base.responseSpectra ?? []),
          {
            id: spectrumId,
            name: '夹具反应谱',
            points: [
              { period: 0.1, value: 2 },
              { period: 2, value: 0.5 },
            ],
            damping: 0.05,
            unit: 'm/s²',
            interpolation: 'linear',
          },
        ],
        analysisConfig: baseConfig,
        loadCases: [
          ...base.loadCases,
          {
            name: '模态',
            type: 'modal',
            spec: { type: 'modal', numModes: 10, massSource: 'dead', method: 'eigen' },
          },
          {
            name: '反应谱',
            type: 'response-spectrum',
            spec: {
              type: 'response-spectrum',
              modalCase: '模态',
              combination: 'srss',
              damping: 0.05,
              spectrumId,
            },
          },
        ],
      }
    }
    case 'time-history':
      return {
        ...base,
        analysisConfig: baseConfig,
        // 时程不能被 linear-add 组合引用（校验 error）；夹具只需要分析类型。
        loadCombinations: [],
        loadCases: [
          {
            name: firstCaseName,
            type: 'time-history',
            spec: {
              type: 'time-history',
              linearity: 'linear',
              method: 'direct',
              dt: 0.01,
              steps: 2,
              loads: [
                { target: { member: 1, end: 'j' }, dof: 2, kind: 'const', a: -1000 },
              ],
            },
          },
        ],
      }
    case 'nonlinear-static':
    case 'arc-length':
    case 'p-delta':
      return {
        ...base,
        analysisConfig: baseConfig,
        loadCombinations: [],
        loadCases: base.loadCases.map((loadCase) => ({
          ...loadCase,
          type: 'nonlinear-static' as const,
          spec: {
            type: 'nonlinear-static' as const,
            numSteps: 10,
            tolerance: 1e-6,
            maxIterations: 20,
            loadApplication: 'full' as const,
            ...(type === 'arc-length'
              ? { solution: 'arc-length' as const }
              : type === 'p-delta'
                ? { solution: 'p-delta' as const }
                : {}),
          },
        })),
      }
    default:
      return { ...base, analysisConfig: baseConfig }
  }
}

/**
 * 几何非线性静力可解的文档：**一条工况 + 只有结点集中力**。
 *
 * `beamDocument()` 的恒载是 line load → 派生成 `elementLoads`，而 nonlinear-static
 * 明确拒绝单元均布荷载（内核共旋单元没有 udl 入口）；另有两条工况也会被
 * "一次只跑一条工况"拦下。这里换成一份满足非线性前提的最小文档。
 */
function nonlinearDocument(): ProjectDocumentV8 {
  const base = beamDocumentV6()
  return v8Fixture({
    ...base,
    patterns: [
      {
        id: 6,
        name: '端部力',
        kind: 'dead',
        loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: -1000 } }],
      },
    ],
    loadCases: [
      {
        name: '端部力',
        type: 'nonlinear-static',
        loads: [{ pattern: '端部力', factor: 1 }],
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
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  })
}

test('struct.run：modal 只给频率/模态数/收敛，不吐振型数组', async () => {
  const harness = createHarness()
  harness.solver.result = legacyResult({ modal: {
      frequencies: [1.25, 5, 11.25],
      eigenvalues: [1.25, 5, 11.25].map((frequency) => (2 * Math.PI * frequency) ** 2),
      // 振型给「长度 = 总自由度数」的真实形状；摘要里绝不能出现它。
      modes: [
        new Float64Array([1, 0, 0, 0, 0, 0]),
        new Float64Array([0, 1, 0, 0, 0, 0]),
        new Float64Array([0, 0, 1, 0, 0, 0]),
      ],
      converged: true,
    }, provenance: {
      solverId: 'fake',
      solverVersion: '0.0.0-test',
      inputHash: 'modal-input',
      elementTypes: ['frame3d'],
      timestamp: new Date(0).toISOString(),
    } })
  harness.analysis.open(documentWithAnalysisType('modal'))

  const outcome = await call(harness.tools, 'struct.run', {})
  assert.equal(outcome.ok, true)
  if (!outcome.ok) return
  const value = asRun(outcome.value)

  assert.equal(value.analysisType, 'modal')
  assert.deepEqual(value.cases, [], '模态不按工况出结果')
  assert.ok(value.modal, '应给出模态摘要')
  assert.deepEqual([...value.modal.frequencies], [1.25, 5, 11.25])
  assert.equal(value.modal.numModes, 3)
  assert.equal(value.modal.converged, true)
  // 关键：不生吞振型数组（每阶长度 = 总自由度数，既塞不下也读不了）。
  assert.equal('modes' in value.modal, false)
  assert.equal('eigenvalues' in value.modal, false)
  assert.equal(value.buckling, undefined)
  assert.match(value.note, /模态分析/)
  assert.match(value.note, /1\.25/)
})

test('struct.run：buckling 给屈曲因子（临界荷载 = 因子 × 参考工况荷载）', async () => {
  const harness = createHarness()
  harness.solver.result = legacyResult({ buckling: {
      factors: [12.5, 40],
      modes: [new Float64Array([1, 0, 0, 0, 0, 0]), new Float64Array([0, 1, 0, 0, 0, 0])],
    }, provenance: {
      solverId: 'fake',
      solverVersion: '0.0.0-test',
      inputHash: 'buckling-input',
      elementTypes: ['frame3d'],
      timestamp: new Date(0).toISOString(),
    } })
  harness.analysis.open(documentWithAnalysisType('buckling'))

  const outcome = await call(harness.tools, 'struct.run', {})
  assert.equal(outcome.ok, true)
  if (!outcome.ok) return
  const value = asRun(outcome.value)

  assert.equal(value.analysisType, 'buckling')
  assert.deepEqual(value.cases, [])
  assert.deepEqual([...value.buckling!.factors], [12.5, 40])
  assert.equal('modes' in value.buckling!, false)
  assert.equal(value.modal, undefined)
  assert.match(value.note, /屈曲/)
  assert.match(value.note, /12\.5/)
})

test('struct.run：response-spectrum 只给用了多少阶/累计参与比/合成最大位移，不吐响应数组', async () => {
  const harness = createHarness()
  harness.solver.result = legacyResult({ responseSpectrum: {
      method: 'CQC',
      dampingRatio: 0.05,
      modesUsed: 3,
      massRatioByDir: [0.93, 0.91, 0.4],
      targetMassRatio: 0.9,
      periodRange: { min: 0.05, max: 1.2 },
      byDirection: [
        {
          dir: 0,
          factor: 1,
          modesUsed: 3,
          massRatio: 0.93,
          spectrumMax: 2.1,
          modalResponses: [0.01, -0.004, 0.002],
          combinedScalar: 0.011,
          combos: Float64Array.from([0.011, 0, 0, 0, 0, 0]),
          maxDisplacement: 0.011,
          amplitude: { omissions: [] },
        },
      ],
      directionalFactors: [{ dir: 0, factor: 1 }],
      combined: Float64Array.from([0.011, 0, 0.006, 0, 0, 0]),
      warnings: ['方向 Y 用 3 阶的累计质量参与比 0.9100 < 目标 0.9000'],
      amplitude: { omissions: [] },
    }, provenance: {
      solverId: 'fake',
      solverVersion: '0.0.0-test',
      inputHash: 'spectrum-input',
      elementTypes: ['frame3d'],
      timestamp: new Date(0).toISOString(),
    } })
  harness.analysis.open(documentWithAnalysisType('response-spectrum'))

  const outcome = await call(harness.tools, 'struct.run', {})
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
  if (!outcome.ok) return
  const value = asRun(outcome.value)

  assert.equal(value.analysisType, 'response-spectrum')
  assert.deepEqual(value.cases, [], '反应谱不按工况出结果')
  assert.equal(value.modal, undefined, '中间量不回填 modal')
  const spectrum = value.responseSpectrum
  assert.ok(spectrum, '应给出反应谱摘要')
  assert.equal(spectrum.method, 'CQC')
  assert.equal(spectrum.modesUsed, 3)
  assert.deepEqual([...spectrum.massRatioByDir], [0.93, 0.91, 0.4])
  assert.equal(spectrum.targetMassRatio, 0.9)
  assert.deepEqual(spectrum.periodRange, { min: 0.05, max: 1.2 })
  assert.equal(spectrum.combinedMax, 0.011, '取合成后 |位移| 的最大值')
  assert.equal(spectrum.combinedDof, 0, '最大值所在自由度下标')
  assert.deepEqual([...spectrum.warnings ?? []], [
    '方向 Y 用 3 阶的累计质量参与比 0.9100 < 目标 0.9000',
  ])

  // 关键：逐自由度响应 / 逐阶模态响应 / 振型都不得生吞。
  assert.equal('combined' in spectrum, false, '不得生吞逐自由度响应数组')
  assert.equal('byDirection' in spectrum, false, '不得生吞逐方向结果')
  assert.equal(JSON.stringify(value).includes('modalResponses'), false)
  assert.equal(JSON.stringify(value).includes('combos'), false)

  assert.match(value.note, /反应谱/)
  assert.match(value.note, /CQC/)
  assert.match(value.note, /3 阶/)
  assert.match(value.note, /合成最大位移/)
  assert.match(value.note, /累计质量参与比/)
})

test('struct.run：独立 RSA 摘要带幅值端力/反力与“幅值、无符号”语义', async () => {
  const harness = createHarness()
  harness.solver.result = legacyResult({ responseSpectrum: spectrumWithAmplitude() })
  harness.analysis.open(documentWithAnalysisType('response-spectrum'))

  const outcome = await call(harness.tools, 'struct.run', {})
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
  if (!outcome.ok) return
  const value = asRun(outcome.value)

  assert.equal(value.responseSpectra?.length, 1, 'responseSpectra 至少含本 RSA 工况')
  const caseSummary = value.responseSpectra?.[0]
  assert.equal(caseSummary?.caseName, '__response-spectrum__')
  assert.match(caseSummary?.amplitude.semantics ?? '', /幅值、无符号/)

  const spectrum = value.responseSpectrum
  assert.ok(spectrum, '应给出反应谱摘要')
  assert.match(spectrum.amplitude.semantics, /幅值、无符号/)
  // 端力幅值（无符号）：j 端轴力分量 6 的幅值最大（60），不是带符号内力。
  assert.equal(spectrum.amplitude.endForces?.axial?.value, 60)
  assert.equal(spectrum.amplitude.endForces?.axial?.component, 6)
  // 反力幅值（无符号）：最大 1000 N 在 dof 2，非零自由度 2 个、有效 6 个。
  assert.equal(spectrum.amplitude.reactions?.max?.value, 1000)
  assert.equal(spectrum.amplitude.reactions?.max?.dof, 2)
  assert.equal(spectrum.amplitude.reactions?.max?.unit, 'N')
  assert.equal(spectrum.amplitude.reactions?.activeCount, 2)
  assert.equal(spectrum.amplitude.reactions?.validDofCount, 6)

  assert.match(value.note, /幅值、无符号/)
  assert.match(value.note, /端力幅值极值/)
  assert.match(value.note, /反力最大幅值/)
})

test('struct.run：混合静力+RSA 模型仍给出 RSA 摘要与逐分量 min/max/governing 包络', async () => {
  const harness = createHarness()
  harness.solver.result = legacyResult({
    cases: DEFAULT_CASES,
    responseSpectrum: spectrumWithAmplitude(),
    combinations: { 包络: completeEnvelope() },
  })
  // 文档只有静力工况：主导分析类型是 linear，但结果里同时有 RSA 与包络组合。
  harness.analysis.open(beamDocument())

  const outcome = await call(harness.tools, 'struct.run', {})
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
  if (!outcome.ok) return
  const value = asRun(outcome.value)

  assert.equal(value.analysisType, 'linear')
  assert.deepEqual(
    value.cases.map((item) => item.caseName),
    ['恒载', '风载'],
    '静力摘要仍按原样给出',
  )
  assert.equal(value.responseSpectrum, undefined, '主分析类型不是 RSA 时不给单数 responseSpectrum')
  // 关键：不能被 staticCasesOf / analysisType 漏掉。
  assert.equal(value.responseSpectra?.length, 1)
  assert.equal(value.responseSpectra?.[0]?.caseName, '__response-spectrum__')
  assert.equal(value.responseSpectra?.[0]?.combinedMax, 0.005)
  assert.equal(value.responseSpectra?.[0]?.amplitude.endForces?.axial?.value, 60)

  assert.equal(value.envelopes?.length, 1)
  const envelope = value.envelopes?.[0]
  assert.ok(envelope)
  assert.equal(envelope.kind, 'envelope')
  assert.equal(envelope.combinationKind, 'linear-add')
  assert.match(envelope.semantics, /min = S − R/)
  assert.match(envelope.semantics, /逐分量/)
  assert.equal(envelope.displacements?.min?.translation?.value, -0.002)
  assert.equal(envelope.displacements?.max?.translation?.value, 0.004)
  assert.equal(envelope.displacements?.governing?.translation?.value, 0.004)
  assert.equal(envelope.reactions?.min?.translation?.value, -100)
  assert.equal(envelope.reactions?.max?.translation?.value, 300)
  assert.equal(envelope.reactions?.governing?.translation?.value, 300)
  assert.equal(envelope.endForces?.min?.axial?.value, -50)
  assert.equal(envelope.endForces?.max?.axial?.value, 10)
  assert.equal(envelope.endForces?.governing?.axial?.value, -50)

  assert.match(value.note, /反应谱工况「__response-spectrum__」/)
  assert.match(value.note, /幅值、无符号/)
  assert.match(value.note, /组合包络「包络」/)
  assert.match(value.note, /逐分量 min\/max\/governing/)
  assert.match(value.note, /不是普通静力组合/)
})

test('struct.run：response-spectrum 但求解器没返回 responseSpectrum → 显式失败', async () => {
  const harness = createHarness()
  harness.solver.result = legacyResult({ provenance: {
      solverId: 'fake',
      solverVersion: '0.0.0-test',
      inputHash: 'spectrum-missing',
      elementTypes: ['frame3d'],
      timestamp: new Date(0).toISOString(),
    } })
  harness.analysis.open(documentWithAnalysisType('response-spectrum'))

  const outcome = await call(harness.tools, 'struct.run', {})
  assert.equal(outcome.ok, false)
  if (outcome.ok) return
  assert.match(outcome.error, /responseSpectrum/)
})

test('struct.run：静力路径仍然 analysisType=linear、cases 有内容（形状与以前一致）', async () => {
  const harness = createHarness()
  harness.analysis.open(beamDocument())
  const outcome = await call(harness.tools, 'struct.run', {})
  assert.equal(outcome.ok, true)
  if (!outcome.ok) return
  const value = asRun(outcome.value)

  assert.equal(value.analysisType, 'linear')
  assert.ok(value.cases.length > 0, '静力路径仍按工况给摘要')
  assert.equal(value.modal, undefined)
  assert.equal(value.buckling, undefined)
})

/* ────────────────────── 时程摘要（T-timehistory） ────────────────────── */

test('struct.run：time-history 只给 dt/steps/峰值，不吐整条位移历史', async () => {
  const harness = createHarness()
  const peak = Array.from({ length: 12 }, (_, dof) => ({
    dof,
    value: dof === 8 ? -0.005 : dof === 11 ? 0.004 : dof === 2 ? -0.003 : 0,
    time: dof === 8 ? 0.02 : dof === 11 ? 0.015 : dof === 2 ? 0.01 : 0,
  }))
  harness.solver.result = legacyResult({ timeHistory: {
      dt: 0.01,
      steps: 2,
      times: [0, 0.01, 0.02],
      displacements: [
        new Float64Array(12),
        Float64Array.from({ length: 12 }, (_, index) => (index === 8 ? -0.005 : 0)),
        Float64Array.from({ length: 12 }, (_, index) => (index === 11 ? 0.004 : 0)),
      ],
      peak,
    }, provenance: {
      solverId: 'fake',
      solverVersion: '0.0.0-test',
      inputHash: 'time-history-input',
      elementTypes: ['frame3d'],
      timestamp: new Date(0).toISOString(),
    } })
  harness.analysis.open(documentWithAnalysisType('time-history'))

  const outcome = await call(harness.tools, 'struct.run', {})
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
  if (!outcome.ok) return
  const value = asRun(outcome.value)

  assert.equal(value.analysisType, 'time-history')
  assert.deepEqual(value.cases, [], '时程不按工况出结果')
  assert.equal(value.modal, undefined)
  assert.equal(value.buckling, undefined)
  const timeHistory = value.timeHistory
  assert.ok(timeHistory, '应给出时程摘要')
  assert.equal(timeHistory.dt, 0.01)
  assert.equal(timeHistory.steps, 2)

  // 峰值按绝对值降序、最多 10 条；带符号值与量纲（dof 11 是转动 → rad）。
  assert.equal(timeHistory.peak.length, 10, '12 个自由度只给前 10 个峰值')
  assert.deepEqual(timeHistory.peak[0], { dof: 8, value: -0.005, time: 0.02, unit: 'm' })
  assert.deepEqual(timeHistory.peak[1], { dof: 11, value: 0.004, time: 0.015, unit: 'rad' })
  assert.deepEqual(timeHistory.peak[2], { dof: 2, value: -0.003, time: 0.01, unit: 'm' })

  // 关键：整条位移历史（3 × 12 个数）不得出现在摘要里。
  assert.equal('displacements' in timeHistory, false, '不得生吞位移历史')
  assert.equal('times' in timeHistory, false, '不得生吞时刻数组')
  assert.equal(JSON.stringify(value).includes('displacements'), false)

  assert.match(value.note, /时程分析/)
  assert.match(value.note, /dt=1\.000e-2|dt=0\.01/)
})

test('struct.run：time-history 结果缺 timeHistory 字段时显式失败（不假装算了 0 步）', async () => {
  const run: AnalysisRun = {
    ...fakeRun(6, DEFAULT_CASES),
    analysisType: 'time-history',
  }
  const tools = structTools({ analysis: fakeAnalysis(run) })
  const outcome = await call(tools, 'struct.run', {})
  assert.equal(outcome.ok, false)
  if (outcome.ok) return
  assert.match(outcome.error, /没有 timeHistory/)
})

/* ───────────── 非线性摘要（nonlinear-static） ───────────── */

test('struct.run：nonlinear-static 只给载荷因子/收敛/迭代数与末 3 个残差', async () => {
  const harness = createHarness()
  harness.solver.result = legacyResult({ cases: { 端部力: {
        displacements: Float64Array.from({ length: 12 }, (_, index) => (index === 8 ? -0.05 : 0)),
      }, }, nonlinear: {
      loadSteps: 4,
      iterations: 23,
      converged: true,
      loadFactor: 1,
      residualHistory: [
        [1e-1, 1e-3, 1e-7],
        [1e-2, 1e-5],
        [1e-2, 1e-6],
        // 末步：只有最后 3 个应进摘要。
        [1e-1, 5e-2, 1e-4, 3e-8],
      ],
      stepIterations: [3, 2, 2, 4],
      displacements: Float64Array.from({ length: 12 }, (_, index) => (index === 8 ? -0.05 : 0)),
      reactions: new Float64Array(12),
    }, provenance: {
      solverId: 'fake',
      solverVersion: '0.0.0-test',
      inputHash: 'nonlinear-input',
      elementTypes: ['frame3d-corotational'],
      timestamp: new Date(0).toISOString(),
    } })
  harness.analysis.open(nonlinearDocument())

  const outcome = await call(harness.tools, 'struct.run', {})
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
  if (!outcome.ok) return
  const value = asRun(outcome.value)

  assert.equal(value.analysisType, 'nonlinear-static')
  assert.ok(value.nonlinear, '应给出非线性摘要')
  assert.deepEqual(value.nonlinear, {
    loadFactor: 1,
    converged: true,
    iterations: 23,
    loadSteps: 4,
    // 末步序列的最后 3 个（不是全部步拼起来、也不是全部点）。
    residualTail: [5e-2, 1e-4, 3e-8],
  })

  // 关键：完整残差历史（每步每迭代）与整条位移数组都不得进摘要。
  assert.equal(JSON.stringify(value).includes('residualHistory'), false)
  assert.equal(JSON.stringify(value).includes('displacements'), false)
  assert.equal('stepIterations' in value.nonlinear, false)
  assert.equal('residualHistory' in value.nonlinear, false)

  // 旧内核（缺稳定性字段）：摘要里不能给出 instability，也不能在 note 里
  // 把它说成"稳定"——只能如实说"未提供、无法确认"。
  // 显式取到局部变量：`assert.ok(value.nonlinear)` 对可选链的窄化在
  // exactOptionalPropertyTypes 下不传递到子属性访问，写局部变量更清楚。
  const nonlinearSummary: NonlinearSummary = value.nonlinear
  assert.equal(nonlinearSummary.instability, undefined)
  assert.match(value.note, /当前内核未提供 snapThroughSuspected/)

  // cases 只有一条参考工况（非线性不按工况叠加）。
  assert.deepEqual(
    value.cases.map((item) => item.caseName),
    ['端部力'],
  )
  assert.match(value.note, /几何非线性静力/)
  assert.match(value.note, /23/)
})

test('struct.run：nonlinear-static 不收敛时如实返回标记（是否失败由编排层决定）', async () => {
  // 工作台 run() 会直接抛错，但工具层面对一份"已经是结果"的对象要如实报告，
  // 不能把 converged=false 改写成 true，也不能假装没给这个字段。
  const run: AnalysisRun = {
    ...fakeRun(6, {
      端部力: {
        displacements: Float64Array.from({ length: 6 }, () => 0),
      },
    }),
    analysisType: 'nonlinear-static',
    result: legacyResult({ cases: { 端部力: { displacements: new Float64Array(6) }, }, nonlinear: {
        loadSteps: 2,
        iterations: 30,
        converged: false,
        loadFactor: 0.5,
        residualHistory: [[1e-1, 1e-2], [1e-1, 5e-2]],
        stepIterations: [2, 2],
        displacements: new Float64Array(6),
      } }),
  }
  const tools = structTools({ analysis: fakeAnalysis(run) })
  const outcome = await call(tools, 'struct.run', {})
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
  if (!outcome.ok) return
  const value = asRun(outcome.value)
  assert.equal(value.nonlinear?.converged, false)
  assert.equal(value.nonlinear?.loadFactor, 0.5)
  assert.deepEqual(value.nonlinear?.residualTail, [1e-1, 5e-2])
  assert.match(value.note, /未收敛/)
})

test('struct.run：nonlinear-static 摘要给稳定性结论，firstUnstableStep 由负主元首个 ≥1 的下标 +1', async () => {
  const run: AnalysisRun = {
    ...fakeRun(6, {
      端部力: { displacements: Float64Array.from({ length: 6 }, () => 0) },
    }),
    analysisType: 'nonlinear-static',
    result: legacyResult({ cases: { 端部力: { displacements: new Float64Array(6) } }, nonlinear: {
        loadSteps: 5,
        iterations: 20,
        converged: true,
        loadFactor: 1,
        residualHistory: [[1e-1, 1e-6], [1e-1, 1e-6], [1e-1, 1e-6], [1e-1, 1e-6], [1e-1, 1e-6]],
        stepIterations: [2, 2, 2, 2, 2],
        displacements: new Float64Array(6),
        // 第 1–3 步稳定、第 4 步起出现负主元：失稳发生在第 4 步。
        negativePivots: [0, 0, 0, 1, 1],
        instabilityDetected: true,
        snapThroughSuspected: true,
        instabilityWarning: '第 4 个成功增量步起切线刚度出现负主元',
      } }),
  }
  const tools = structTools({ analysis: fakeAnalysis(run) })
  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))

  assert.deepEqual(value.nonlinear?.instability, {
    detected: true,
    snapThrough: true,
    firstUnstableStep: 4,
    warning: '第 4 个成功增量步起切线刚度出现负主元',
  })
  // 不吐整条 negativePivots 数组，也不吐完整残差历史。
  assert.equal(JSON.stringify(value).includes('negativePivots'), false)
  assert.equal('negativePivots' in (value.nonlinear ?? {}), false)
  assert.match(value.note, /疑似落在跳跃后的分支/)
})

test('struct.run：nonlinear-static 稳定结果给 detected=false / snapThrough=false，不编 firstUnstableStep', async () => {
  const run: AnalysisRun = {
    ...fakeRun(6, {
      端部力: { displacements: Float64Array.from({ length: 6 }, () => 0) },
    }),
    analysisType: 'nonlinear-static',
    result: legacyResult({ cases: { 端部力: { displacements: new Float64Array(6) } }, nonlinear: {
        loadSteps: 3,
        iterations: 9,
        converged: true,
        loadFactor: 1,
        residualHistory: [[1e-1, 1e-6], [1e-1, 1e-6], [1e-1, 1e-6]],
        stepIterations: [3, 3, 3],
        displacements: new Float64Array(6),
        negativePivots: [0, 0, 0],
        instabilityDetected: false,
        snapThroughSuspected: false,
      } }),
  }
  const tools = structTools({ analysis: fakeAnalysis(run) })
  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))

  assert.deepEqual(value.nonlinear?.instability, { detected: false, snapThrough: false })
  assert.equal('firstUnstableStep' in (value.nonlinear?.instability ?? {}), false)
  assert.equal('warning' in (value.nonlinear?.instability ?? {}), false)
  // 明确诊断过稳定时，note 不应出现任何失稳/未知提示。
  assert.doesNotMatch(value.note, /跳跃后|已越过极限点|未提供 snapThroughSuspected/)
})

test('struct.run：nonlinear-static 峰后段（失稳但未跳支）在摘要与 note 中说明', async () => {
  const run: AnalysisRun = {
    ...fakeRun(6, {
      端部力: { displacements: Float64Array.from({ length: 6 }, () => 0) },
    }),
    analysisType: 'nonlinear-static',
    result: legacyResult({ cases: { 端部力: { displacements: new Float64Array(6) } }, nonlinear: {
        loadSteps: 4,
        iterations: 12,
        converged: true,
        loadFactor: 1,
        residualHistory: [[1e-1, 1e-6], [1e-1, 1e-6], [1e-1, 1e-6], [1e-1, 1e-6]],
        stepIterations: [3, 3, 3, 3],
        displacements: new Float64Array(6),
        negativePivots: [0, 0, 1, 1],
        instabilityDetected: true,
        snapThroughSuspected: false,
      } }),
  }
  const tools = structTools({ analysis: fakeAnalysis(run) })
  const value = asRun(okValue(await call(tools, 'struct.run', {}), 'struct.run'))

  assert.deepEqual(value.nonlinear?.instability, {
    detected: true,
    snapThrough: false,
    firstUnstableStep: 3,
  })
  assert.match(value.note, /已越过极限点/)
  assert.match(value.note, /峰后段/)
})

test('struct.run：nonlinear-static 结果缺 nonlinear 字段时显式失败（不编收敛标记）', async () => {
  const run: AnalysisRun = {
    ...fakeRun(6, DEFAULT_CASES),
    analysisType: 'nonlinear-static',
  }
  const tools = structTools({ analysis: fakeAnalysis(run) })
  const outcome = await call(tools, 'struct.run', {})
  assert.equal(outcome.ok, false)
  if (outcome.ok) return
  assert.match(outcome.error, /没有 nonlinear/)
})

/* ───────────── P-Δ 摘要（p-delta） ───────────── */

/** 一条 P-Δ 结果：iterations 5 轮、iterationHistory 5 项（摘要只取末 3）。 */
function pDeltaRun(overrides: {
  readonly converged?: boolean
  readonly nearCritical?: boolean
  readonly iterations?: number
  readonly history?: readonly number[]
} = {}): AnalysisRun {
  const iterations = overrides.iterations ?? 5
  return {
    ...fakeRun(6, {
      端部力: { displacements: Float64Array.from({ length: 6 }, () => 0) },
    }),
    analysisType: 'p-delta',
    result: legacyResult({ cases: { 端部力: { displacements: Float64Array.from({ length: 6 }, () => 0) }, }, pDelta: {
        iterations,
        converged: overrides.converged ?? true,
        nearCritical: overrides.nearCritical ?? false,
        iterationHistory:
          overrides.history ?? [2e-1, 5e-2, 1e-2, 1e-4, 1e-7],
      } }),
  }
}

test('struct.run：p-delta 摘要给迭代/收敛/近临界与末 3 个相对变化，不吐完整迭代史', async () => {
  const tools = structTools({ analysis: fakeAnalysis(pDeltaRun()) })
  const outcome = await call(tools, 'struct.run', {})
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
  if (!outcome.ok) return
  const value = asRun(outcome.value)

  assert.equal(value.analysisType, 'p-delta')
  assert.deepEqual(value.pDelta, {
    iterations: 5,
    converged: true,
    nearCritical: false,
    // 末 3 个（不是全部 5 个）：收敛性看最后一项是否降到容差量级。
    iterationTail: [1e-2, 1e-4, 1e-7],
  })
  assert.deepEqual(
    value.cases.map((item) => item.caseName),
    ['端部力'],
    'P-Δ 不按组合叠加，cases 只有一条参考工况',
  )
  // 完整迭代史不得进摘要（逐轮变化率读不出更多结论）。
  assert.equal(JSON.stringify(value).includes('iterationHistory'), false)
  assert.match(value.note, /P-Δ/)
  assert.match(value.note, /几何刚度回代 5 轮/)
  assert.match(value.note, /已收敛/)
})

test('struct.run：p-delta 近临界 → 摘要标记 nearCritical，note 要求做屈曲分析', async () => {
  const tools = structTools({ analysis: fakeAnalysis(pDeltaRun({ nearCritical: true })) })
  const outcome = await call(tools, 'struct.run', {})
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
  if (!outcome.ok) return
  const value = asRun(outcome.value)
  assert.equal(value.pDelta?.nearCritical, true)
  assert.match(value.note, /nearCritical=true/)
  assert.match(value.note, /位移放大接近临界/)
  assert.match(value.note, /屈曲分析确认临界荷载/)
})

test('struct.run：p-delta 不收敛时如实返回标记（是否失败由编排层决定）', async () => {
  const tools = structTools({
    analysis: fakeAnalysis(pDeltaRun({ converged: false, iterations: 20, history: [0.2, 0.4] })),
  })
  const outcome = await call(tools, 'struct.run', {})
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
  if (!outcome.ok) return
  const value = asRun(outcome.value)
  assert.equal(value.pDelta?.converged, false)
  assert.deepEqual(value.pDelta?.iterationTail, [0.2, 0.4])
  assert.match(value.note, /未收敛/)
})

test('struct.run：p-delta 结果缺 pDelta 字段时显式失败（不编收敛标记）', async () => {
  const run: AnalysisRun = {
    ...fakeRun(6, DEFAULT_CASES),
    analysisType: 'p-delta',
  }
  const tools = structTools({ analysis: fakeAnalysis(run) })
  const outcome = await call(tools, 'struct.run', {})
  assert.equal(outcome.ok, false)
  if (outcome.ok) return
  assert.match(outcome.error, /没有 pDelta/)
})

/* ───────────── 弧长法摘要（arc-length） ───────────── */

/**
 * 一条弧长法结果：路径 11 点（λ = 0 → 1 → 0.6，越过极限点）。
 *
 * `limitPoint=false` 时 λ 单调升到 1（无极限点）；`finalLoadFactor` 可覆盖末点。
 */
function arcLengthRun(overrides: {
  readonly converged?: boolean
  readonly limitPoint?: boolean
  readonly finalLoadFactor?: number
} = {}): AnalysisRun {
  const steps = 10
  const hasLimitPoint = overrides.limitPoint ?? true
  const peakIndex = 5
  const path = Array.from({ length: steps + 1 }, (_, index) => ({
    loadFactor: hasLimitPoint
      ? index <= peakIndex
        ? index / peakIndex
        : 1 - (0.5 * (index - peakIndex)) / (steps - peakIndex)
      : index / steps,
    displacementNorm: index * 0.02,
  }))
  if (overrides.finalLoadFactor !== undefined) {
    const last = path.at(-1)
    assert.ok(last !== undefined)
    path[path.length - 1] = {
      loadFactor: overrides.finalLoadFactor,
      displacementNorm: last.displacementNorm,
    }
  }
  const finalPoint = path.at(-1) ?? { loadFactor: 0, displacementNorm: 0 }
  const limitPoint = path[peakIndex]
  const finalDisplacements = Float64Array.from({ length: 6 }, (_, index) =>
    index === 2 ? -0.3 * finalPoint.loadFactor : 0,
  )
  return {
    ...fakeRun(6, { 顶点力: { displacements: finalDisplacements } }),
    analysisType: 'arc-length',
    result: legacyResult({ cases: { 顶点力: { displacements: finalDisplacements } }, arcLength: {
        steps,
        converged: overrides.converged ?? true,
        path,
        finalDisplacements,
        finalReactions: new Float64Array(6),
        limitPointDetected: hasLimitPoint,
        ...(hasLimitPoint && limitPoint !== undefined ? { limitPoint } : {}),
      } }),
  }
}

test('struct.run：arc-length 摘要只给步骤/收敛/极限点/末态载荷因子，不吐整条路径', async () => {
  const tools = structTools({ analysis: fakeAnalysis(arcLengthRun()) })
  const outcome = await call(tools, 'struct.run', {})
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
  if (!outcome.ok) return
  const value = asRun(outcome.value)

  assert.equal(value.analysisType, 'arc-length')
  assert.deepEqual(value.arcLength, {
    steps: 10,
    converged: true,
    // 路径先升到 λ=1（第 5 点）再降到 0.5（末点）：末态不是设计荷载，也不是峰值。
    finalLoadFactor: 0.5,
    limitPoint: { loadFactor: 1, displacementNorm: 0.1 },
  })
  assert.deepEqual(
    value.cases.map((item) => item.caseName),
    ['顶点力'],
    '弧长法不按组合叠加，cases 只有一条参考工况（末态）',
  )
  // 整条路径不得进摘要：只有极限点一个点带 displacementNorm。
  assert.equal(JSON.stringify(value).includes('"path"'), false)
  assert.match(value.note, /弧长法/)
  assert.match(value.note, /10 个增量步/)
  assert.match(value.note, /末态载荷因子/)
  assert.match(value.note, /载荷极限点/)
  assert.match(value.note, /极限荷载 = 该 λ × 参考工况荷载/)
})

test('struct.run：arc-length 未检测到极限点 → 摘要不编 limitPoint，note 说明可能是步数不够', async () => {
  const tools = structTools({
    analysis: fakeAnalysis(arcLengthRun({ limitPoint: false, finalLoadFactor: 1 })),
  })
  const outcome = await call(tools, 'struct.run', {})
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
  if (!outcome.ok) return
  const value = asRun(outcome.value)

  assert.equal(value.arcLength?.limitPoint, undefined, '缺省 = 没检测到，不是"极限点为零"')
  assert.equal(value.arcLength?.finalLoadFactor, 1)
  assert.match(value.note, /未检测到载荷极限点/)
  assert.match(value.note, /步数不够/)
})

test('struct.run：arc-length 不收敛时如实返回标记（是否失败由编排层决定）', async () => {
  const tools = structTools({
    analysis: fakeAnalysis(arcLengthRun({ converged: false, limitPoint: false })),
  })
  const outcome = await call(tools, 'struct.run', {})
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
  if (!outcome.ok) return
  const value = asRun(outcome.value)
  assert.equal(value.arcLength?.converged, false)
  assert.match(value.note, /未走完请求的步数/)
})

test('struct.run：arc-length 结果缺 arcLength 字段时显式失败（不编步骤数）', async () => {
  const run: AnalysisRun = {
    ...fakeRun(6, DEFAULT_CASES),
    analysisType: 'arc-length',
  }
  const tools = structTools({ analysis: fakeAnalysis(run) })
  const outcome = await call(tools, 'struct.run', {})
  assert.equal(outcome.ok, false)
  if (outcome.ok) return
  assert.match(outcome.error, /没有 arcLength/)
})

/* ────────────────────────── struct.capacity ────────────────────────── */

const CAPACITY_SECTION: FrameSectionDef = {
  id: 11,
  name: 'HW300×300',
  shape: 'h',
  params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 },
}

const CAPACITY_STEEL: MaterialDef = { id: 2, name: '结构钢', kind: 'steel', E: 2.06e11 }

/** 两根钢梁：容量提案的工具输出形状与排序都靠它。 */
function steelDocument(): ProjectDocumentV8 {
  return v8Fixture({
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '容量提案工具测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 20,
    members: [
      { id: 2, kind: 'frame', name: 'B2', sectionId: 11, materialId: 2, points: [[0, 3, 0], [6, 3, 0]] },
      { id: 1, kind: 'frame', name: 'B1', sectionId: 11, materialId: 2, points: [[0, 0, 0], [6, 0, 0]] },
    ],
    frameSections: [CAPACITY_SECTION],
    surfaceSections: [],
    materials: [CAPACITY_STEEL],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  })
}
function capacityProposal(
  memberId: number,
  status: PlasticHingeCapacityProposal['status'],
  existing?: PlasticHingeCapacityProposal['existing'],
): PlasticHingeCapacityProposal {
  return {
    memberId,
    memberName: `B${memberId}`,
    sectionName: CAPACITY_SECTION.name,
    grade: 'Q355',
    capacity: { myI: 519986.25, mzI: 242021.25, myJ: 519986.25, mzJ: 242021.25 },
    status,
    ...(existing === undefined ? {} : { existing }),
  }
}

function capacityProvider(
  proposals: readonly PlasticHingeCapacityProposal[],
  problems: readonly string[] = [],
  notes: readonly string[] = [],
): PlasticHingeCapacityProvider {
  return {
    id: 'gb-test.plastic-hinge-capacity',
    label: '测试容量提供者',
    code: 'GB TEST',
    codeVersion: '2026',
    propose: () => ({ proposals, notes, problems }),
  }
}

interface CapacityOutput {
  readonly ok: boolean
  readonly count: number
  readonly provider: string
  readonly summary: string
  readonly notes: readonly string[]
  readonly problems: readonly string[]
  readonly proposals: readonly {
    readonly memberId: number
    readonly memberName: string
    readonly sectionName: string
    readonly grade: string
    readonly status: string
    readonly myI: number
    readonly mzI: number
    readonly myJ: number
    readonly mzJ: number
    readonly existing?: { readonly myI?: number; readonly myJ?: number }
  }[]
}

test('struct.capacity：输出形状（ok/count/provider/两端容量/status/existing），按 memberId 升序', async () => {
  const harness = createHarness([
    capacityProvider(
      [
        capacityProposal(2, 'differs', { myI: 100000, mzI: 20000 }),
        capacityProposal(1, 'unset'),
      ],
      [],
      ['构件 3：材料是混凝土，本期不给'],
    ),
  ])
  harness.analysis.open(steelDocument())
  const before = harness.analysis.document()

  const outcome = await call(harness.tools, 'struct.capacity', {
    grades: [{ materialId: 2, grade: 'Q355' }],
  })
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
  if (!outcome.ok) return

  const value = outcome.value as CapacityOutput
  assert.equal(value.ok, true)
  assert.equal(value.count, 2)
  assert.equal(value.provider, 'gb-test.plastic-hinge-capacity')
  assert.match(value.summary, /2 根构件有容量提案/)
  assert.match(value.summary, /unset 1、differs 1、consistent 0/)
  assert.deepEqual(value.proposals.map((item) => item.memberId), [1, 2], '输出按 memberId 升序')
  assert.deepEqual(value.proposals[0], {
    memberId: 1,
    memberName: 'B1',
    sectionName: 'HW300×300',
    grade: 'Q355',
    status: 'unset',
    myI: 519986.25,
    mzI: 242021.25,
    myJ: 519986.25,
    mzJ: 242021.25,
  })
  assert.deepEqual(value.proposals[1]?.existing, { myI: 100000, mzI: 20000 })
  assert.deepEqual(value.notes, ['构件 3：材料是混凝土，本期不给'])

  assert.deepEqual(harness.analysis.document(), before, '只读工具不得改文档')
})

test('struct.capacity：problems 非空 → ok=false（不把坏数据当"没有提案"）', async () => {
  const harness = createHarness([
    capacityProvider([capacityProposal(1, 'unset')], ['构件 2 的 plasticHinge.i.my 不是正数']),
  ])
  harness.analysis.open(steelDocument())
  const outcome = await call(harness.tools, 'struct.capacity', {
    grades: [{ materialId: 2, grade: 'Q355' }],
  })
  assert.equal(outcome.ok, true, '工具本身执行成功，问题体现在 ok=false')
  if (!outcome.ok) return
  const value = outcome.value as CapacityOutput
  assert.equal(value.ok, false)
  assert.match(value.summary, /不应回填/)
  assert.deepEqual(value.problems, ['构件 2 的 plasticHinge.i.my 不是正数'])
})

test('struct.capacity：没有装配 provider → 可操作错误（指向 norm-cn），而不是 0 条提案', async () => {
  const harness = createHarness()
  harness.analysis.open(steelDocument())
  const outcome = await call(harness.tools, 'struct.capacity', {})
  assert.equal(outcome.ok, false)
  if (outcome.ok) return
  assert.match(outcome.error, /没有装配任何塑性铰容量提供者/)
  assert.match(outcome.error, /bio-plugin-norm-cn/)
})

test('struct.capacity：grades 里同一材料重复 → 显式失败（不替用户挑牌号）', async () => {
  const harness = createHarness([capacityProvider([capacityProposal(1, 'unset')])])
  harness.analysis.open(steelDocument())
  const outcome = await call(harness.tools, 'struct.capacity', {
    grades: [
      { materialId: 2, grade: 'Q355' },
      { materialId: 2, grade: 'Q235' },
    ],
  })
  assert.equal(outcome.ok, false)
  if (outcome.ok) return
  assert.match(outcome.error, /材料 id 重复：2/)
})

test('struct.capacity：render 给出逐构件容量与 notes（模型能直接读）', async () => {
  const harness = createHarness([
    capacityProvider([capacityProposal(1, 'consistent')], [], ['构件 2：没有显式牌号']),
  ])
  harness.analysis.open(steelDocument())
  const outcome = await call(harness.tools, 'struct.capacity', {
    grades: [{ materialId: 2, grade: 'Q355' }],
  })
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
  if (!outcome.ok) return
  const text = outcome.content
    .map((content) => (content.type === 'text' ? content.text : ''))
    .join('\n')
  assert.match(text, /构件 1（B1，HW300×300，Q355）/)
  assert.match(text, /status=consistent/)
  assert.match(text, /注意：构件 2：没有显式牌号/)
})

/* ──────────────────────── struct.run_staged ──────────────────────── */

/** 构造一个阶段结果（frame3d：1 结点 6 自由度，端力 12 元组）。 */
function stagedStage(overrides: Partial<StagedStageResult> = {}): StagedStageResult {
  const endForces: ElementLocalEndForces = {
    values: Float64Array.from([0, 0, 0, 0, 30_000, 0, 0, 0, 0, 0, 0, 0]),
    offsets: Uint32Array.from([0, 12]),
    elementIds: Uint32Array.from([1]),
    bases: ['local'],
    types: ['frame3d'],
  }
  return {
    stageId: 30,
    name: '阶段 1',
    inputHash: 'aaaa1111',
    members: [1],
    elements: [1],
    activeElements: [1],
    // 结果内容不参与工具摘要，但类型要完整。
    result: makeResult(),
    cumulative: {
      displacements: Float64Array.from([0, 0, -0.001, 0.0004, 0, 0]),
      reactions: Float64Array.from([0, 0, 90_000, 0, 12_000, 0]),
      endForces,
    },
    incremental: {
      displacements: Float64Array.from([0, 0, -0.001, 0.0004, 0, 0]),
    },
    warnings: [],
    ...overrides,
  }
}

function fakeStagedAnalysis(
  staged: StagedAnalysisRun,
  options: { readonly stale?: boolean; readonly withRunStaged?: boolean } = {},
): StructAnalysisService {
  const base = fakeAnalysis(fakeRun(6, DEFAULT_CASES))
  return {
    ...base,
    ...(options.withRunStaged === false
      ? {}
      : {
          runStaged: async () => staged,
          stagedResult: () => staged,
          stagedStale: options.stale ?? false,
        }),
  }
}

function stagedRun(): StagedAnalysisRun {
  return {
    solverId: 'femrs',
    inputHash: 'deadbeef',
    dofs: 6,
    derivedFingerprint: 'default/v31',
    stages: [
      stagedStage(),
      stagedStage({
        stageId: 31,
        name: '阶段 2',
        inputHash: 'bbbb2222',
        members: [2],
        elements: [2],
        activeElements: [1, 2],
        warnings: ['本阶段没有新荷载（纯激活）'],
      }),
    ],
    elapsedMs: 12,
    ranAt: new Date(0).toISOString(),
  }
}

test('struct.run_staged：返回阶段摘要（阶段数/累计最大位移/反力/弯矩/轴力），不吐原始数组', async () => {
  const staged = stagedRun()
  const tools = structTools({ analysis: fakeStagedAnalysis(staged) })
  const outcome = await call(tools, 'struct.run_staged', {})
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
  if (!outcome.ok) return
  const value = outcome.value as Record<string, unknown>
  assert.equal(value['stageCount'], 2)
  assert.equal(value['inputHash'], 'deadbeef')
  assert.equal(value['stale'], false)
  const stages = value['stages'] as Record<string, unknown>[]
  assert.equal(stages.length, 2)
  const first = stages[0]!
  assert.equal(first['name'], '阶段 1')
  assert.equal(first['activeMembers'], 1)
  assert.equal(first['newElementCount'], 1)
  assert.equal(first['activeElementCount'], 1)
  assert.equal((stages[1]!['activeElementCount'] as number), 2, '累计活动单元数含前序阶段')
  // 位移/反力最大值分平动、转动并带单位。
  const maxDisplacement = first['maxDisplacement'] as {
    translation?: { value: number; unit: string }
    rotation?: { value: number; unit: string }
  }
  assert.equal(Math.abs(maxDisplacement.translation?.value ?? 0), 0.001)
  assert.equal(maxDisplacement.translation?.unit, 'm')
  assert.equal(maxDisplacement.rotation?.unit, 'rad')
  const maxReaction = first['maxReaction'] as { translation?: { unit: string } }
  assert.equal(maxReaction.translation?.unit, 'N')
  // 端力：i 端分量 4 的 30 kN·m。
  const moment = first['maxBendingMoment'] as {
    value: number
    componentIndex: number
    elementId: number
    unit: string
  }
  assert.equal(moment.value, 30_000)
  assert.equal(moment.componentIndex, 4)
  assert.equal(moment.elementId, 1)
  assert.equal(moment.unit, 'N·m')
  // 原始数组不进摘要：JSON 里不应出现位移数组字段。
  assert.equal(JSON.stringify(value).includes('"displacements"'), false)
  assert.equal(JSON.stringify(value).includes('"endForces"'), false)

  const text = outcome.content
    .map((content) => (content.type === 'text' ? content.text : ''))
    .join('\n')
  assert.match(text, /2 个施工阶段已求解/)
  assert.match(text, /阶段 1（阶段 30，新增构件 1）/)
  assert.match(text, /阶段 2（阶段 31，新增构件 1）/)
})

test('struct.run_staged：阶段结果过期时如实报告 stale', async () => {
  const tools = structTools({ analysis: fakeStagedAnalysis(stagedRun(), { stale: true }) })
  const outcome = await call(tools, 'struct.run_staged', {})
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
  if (!outcome.ok) return
  const value = outcome.value as Record<string, unknown>
  assert.equal(value['stale'], true)
  assert.match(String(value['note']), /过期/)
})

test('struct.run_staged：装配没有阶段化能力时显式失败（不用一次性结果冒充）', async () => {
  const tools = structTools({
    analysis: fakeStagedAnalysis(stagedRun(), { withRunStaged: false }),
  })
  const outcome = await call(tools, 'struct.run_staged', {})
  assert.equal(outcome.ok, false)
  if (outcome.ok) return
  assert.match(outcome.error, /没有阶段化求解能力/)
  assert.match(outcome.error, /bio-plugin-struct-workbench/)
})

/* ────────────────────────── struct.validate ────────────────────────── */

/** 把单跨梁文档里所有构件改成引用不存在的截面/材料，制造内容层 error。 */
function brokenDocument(count = 1): ProjectDocumentV8 {
  const base = beamDocumentV6()
  const members = Array.from({ length: count }, (_, index) => ({
    id: 100 + index,
    kind: 'frame' as const,
    name: `B${index + 1}`,
    // 框架截面 / 材料都引用不存在的 id：每个构件必得 2 条 error。
    sectionId: 999,
    materialId: 999,
    points: [
      [index, 0, 0],
      [index + 1, 0, 0],
    ] satisfies [Point3, Point3],
  }))
  return v8Fixture({
    ...base,
    members,
    frameSections: [],
    materials: [],
    // 所有实体 id 都小于水位，校验只报"引用不存在"，不额外报 nextId 问题。
    nextId: 100 + count,
  })
}

test('struct.validate：文档自洽时返回 ok、0 条 error，且不改文档/不需要确认', async () => {
  const harness = createHarness()
  harness.analysis.open(beamDocument())
  const before = harness.analysis.document()

  // caller=agent 且**没有** confirmed：read 工具必须直接执行。
  const outcome = await call(
    harness.tools,
    'struct.validate',
    {},
    { callId: 'validate-ok', caller: 'agent' },
  )
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
  if (!outcome.ok) return
  const value = outcome.value as Record<string, unknown>
  assert.equal(value['ok'], true)
  assert.equal(value['errorCount'], 0)
  assert.equal(value['warningCount'], 0)
  assert.equal(value['total'], 0)
  assert.equal(value['truncated'], false)
  assert.equal(value['analysisBlocked'], false)
  assert.deepEqual(value['issues'], [])
  assert.match(String(value['note']), /文档自洽/)
  assert.match(String(value['note']), /struct\.check/)

  // 只读：文档逐字节不变，没有额外结果/历史副作用。
  assert.deepEqual(harness.analysis.document(), before)
})

test('struct.validate：坏文档列出 error、code 与 subject，且能定位到构件', async () => {
  const harness = createHarness()
  const document = brokenDocument()
  harness.analysis.open(document, { mode: 'editable' })
  // 打开时 v6→v7 迁移会丢掉锚在不存在构件上的旧荷载；只读断言以**打开后**
  // 的文档为基线（校验工具不得再改它）。
  const before = harness.analysis.document()

  const outcome = await call(harness.tools, 'struct.validate', {})
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
  if (!outcome.ok) return
  const value = outcome.value as Record<string, unknown>
  assert.equal(value['ok'], false)
  assert.equal(value['analysisBlocked'], true, '宽松打开时分析被禁止，校验结果必须如实带出')
  assert.equal(value['truncated'], false)

  const errorCount = Number(value['errorCount'])
  const warningCount = Number(value['warningCount'])
  const total = Number(value['total'])
  // 原夹具的荷载样式仍引用旧构件 id（2 条 error），加上截面/材料引用 error。
  assert.ok(errorCount >= 2, `应至少列出截面/荷载 error，实际 ${errorCount}`)
  assert.equal(warningCount, 0, '这几类引用失效都是 error，不是 warning')
  assert.equal(total, errorCount + warningCount)
  const issues = value['issues'] as Record<string, unknown>[]
  assert.equal(issues.length, total, '未截断时 issues 应列出全部问题')
  // v7 校验器接管截面 / 材料引用后，错误码是 `member-section-missing` /
  // `material-missing`（打开路径不再把 v6 投影的 `frame-section-missing` 混进来）。
  const sectionIssue = issues.find((issue) => issue['code'] === 'member-section-missing')
  assert.ok(sectionIssue !== undefined, '应保留校验器的稳定 code')
  assert.equal(sectionIssue['severity'], 'error')
  assert.equal(typeof sectionIssue['message'], 'string')
  assert.match(String(sectionIssue['subject']), /^#\d+$/u, '实体 id 以 #id 形式给出，便于定位构件')
  // v8：材料挂在截面 parts 上；截面不存在时**没有**可解析的材料引用，
  // 因此校验器只报 member-section-missing（不再有构件级 material-missing）。
  assert.match(String(value['note']), /先按 issues/)
  assert.match(String(value['note']), /重新 struct\.open/)

  // 只读：宽松打开后文档仍是打开时那份坏文档（校验不会顺手修）。
  assert.deepEqual(harness.analysis.document(), before)
})

test('struct.validate：issues 超过 200 条时截断，但计数仍是全量', async () => {
  const harness = createHarness()
  // v8：每个构件 1 条 error（截面不存在）；外加荷载样式引用旧构件 id 的 error。
  // 205 个构件 → 至少 205 条，超过 200 的展示上限。
  harness.analysis.open(brokenDocument(205), { mode: 'editable' })

  const outcome = await call(harness.tools, 'struct.validate', {})
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
  if (!outcome.ok) return
  const value = outcome.value as Record<string, unknown>
  assert.equal(value['truncated'], true)
  assert.equal((value['issues'] as unknown[]).length, 200)
  const total = Number(value['total'])
  assert.ok(total >= 205, `全量应至少 205 条，实际 ${total}`)
  assert.equal(Number(value['warningCount']), 0, '这些引用失效都是 error')
  assert.equal(
    Number(value['errorCount']) + Number(value['warningCount']),
    total,
    '计数覆盖全量，不受 issues 截断影响',
  )
  assert.match(String(value['note']), /只列前 200\/\d+ 条/)
})

test('struct.validate：没有打开文档时给出可操作错误，而不是"没有问题"', async () => {
  const harness = createHarness()
  const outcome = await call(harness.tools, 'struct.validate', {})
  assert.equal(outcome.ok, false)
  if (outcome.ok) return
  assert.match(outcome.error, /没有打开的结构文档/u)
  assert.match(outcome.error, /struct\.open/u)
})

/* ─────────────────── 自动组合生成（B-10） ─────────────────── */

/** 一个固定返回结果的组合生成器替身；生成逻辑本身的语义由 workbench 测试覆盖。 */
function stubCombinationGenerator(
  id: string,
  produce: CombinationGeneration,
): CombinationGeneratorSpec {
  return {
    id,
    label: 'GB 50068 自动组合',
    code: 'GB 50068-2018',
    codeVersion: '2018',
    generate: () => produce,
  }
}

const AUTO_COMBINATION = {
  name: '自动组合-1',
  kind: 'linear-add',
  factors: { 恒载: 1.3, 风载: 1.5 },
  category: 'fundamental',
} as const

function generationOf(
  overrides: Partial<CombinationGeneration> = {},
): CombinationGeneration {
  return { combinations: [], notes: [], problems: [], ...overrides }
}

test('struct.list_combination_generators：只读列出已登记生成器，空表说明缺插件', async () => {
  const harness = createHarness()
  harness.analysis.open(beamDocument())
  const before = harness.analysis.document()

  // 空表：不是"不需要组合"，而是没有装配提供生成器的规范插件。
  const empty = await call(harness.tools, 'struct.list_combination_generators', {})
  assert.equal(empty.ok, true, empty.ok ? '' : empty.error)
  if (!empty.ok) return
  const emptyValue = empty.value as Record<string, unknown>
  assert.equal(emptyValue['count'], 0)
  assert.deepEqual(emptyValue['generators'], [])
  assert.match(String(emptyValue['note']), /没有登记任何自动组合生成器/)
  assert.match(String(emptyValue['note']), /bio-plugin-norm-cn/)

  harness.combinationGenerators.register(
    stubCombinationGenerator('gb50068-auto', generationOf()),
  )
  // 生成器是活表：后登记后立刻可见（与 workbench 契约一致）。
  const listed = await call(harness.tools, 'struct.list_combination_generators', {})
  assert.equal(listed.ok, true, listed.ok ? '' : listed.error)
  if (!listed.ok) return
  const value = listed.value as Record<string, unknown>
  assert.equal(value['count'], 1)
  assert.deepEqual(value['generators'], [
    {
      id: 'gb50068-auto',
      label: 'GB 50068 自动组合',
      code: 'GB 50068-2018',
      codeVersion: '2018',
    },
  ])
  assert.match(String(value['note']), /已登记 1 个自动组合生成器/)
  // 只读：文档不变。
  assert.deepEqual(harness.analysis.document(), before)
})

test('struct.generate_combinations：未确认被确认闸门拦下，文档一条都不写', async () => {
  const harness = createHarness()
  harness.analysis.open(beamDocument())
  harness.combinationGenerators.register(
    stubCombinationGenerator(
      'gb50068-auto',
      generationOf({ combinations: [AUTO_COMBINATION] }),
    ),
  )
  const before = harness.analysis.document()

  // caller=agent 且没有 confirmed：写工具必须在确认闸门处拒绝。
  const outcome = await call(
    harness.tools,
    'struct.generate_combinations',
    { generatorId: 'gb50068-auto' },
    { callId: 'generate-unconfirmed', caller: 'agent' },
  )
  assert.equal(outcome.ok, false)
  if (outcome.ok) return
  assert.equal(outcome.requiresConfirmation, true)
  assert.equal(outcome.impact, 'irreversible')
  assert.match(outcome.error, /需要用户确认/)
  assert.deepEqual(harness.analysis.document(), before)
})

test('struct.generate_combinations：确认后写入，返回 added/notes，旧结果过期', async () => {
  const harness = createHarness()
  harness.analysis.open(beamDocument())
  harness.combinationGenerators.register(
    stubCombinationGenerator(
      'gb50068-auto',
      generationOf({
        combinations: [AUTO_COMBINATION],
        notes: ['未生成频遇组合：该生成器本期不支持'],
      }),
    ),
  )
  // 先有一份求解结果，才能断言"写入后旧结果过期"。
  await harness.analysis.run()
  const before = harness.analysis.document()
  assert.equal(harness.analysis.stale, false, '刚求解完的结果不应过期')

  const outcome = await call(
    harness.tools,
    'struct.generate_combinations',
    { generatorId: 'gb50068-auto' },
    { callId: 'generate-confirmed', caller: 'agent', confirmed: true },
  )
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
  if (!outcome.ok) return
  const value = outcome.value as Record<string, unknown>
  assert.equal(value['generatorId'], 'gb50068-auto')
  assert.deepEqual(value['added'], ['自动组合-1'])
  assert.deepEqual(value['skipped'], [])
  assert.deepEqual(value['notes'], ['未生成频遇组合：该生成器本期不支持'])
  assert.equal(value['resultStale'], true, '新增组合改变了派生输入，旧结果必须过期')
  assert.match(String(value['note']), /已写入 1 条荷载组合/)
  assert.match(String(value['note']), /旧结果已过期/)

  // 写入真的落到当前文档（不是只回一个成功值）。
  const after = harness.analysis.document()
  assert.equal(after.loadCombinations.length, before.loadCombinations.length + 1)
  const written = after.loadCombinations.find((item) => item.name === '自动组合-1')
  assert.ok(written !== undefined, '生成的组合应出现在文档里')
  assert.deepEqual(written.factors, { 恒载: 1.3, 风载: 1.5 })
})

test('struct.generate_combinations：已有同名组合跳过不覆盖，added 为空', async () => {
  const harness = createHarness()
  harness.analysis.open(beamDocument())
  harness.combinationGenerators.register(
    stubCombinationGenerator(
      'gb50068-auto',
      generationOf({
        combinations: [{ ...AUTO_COMBINATION, name: '基本组合' }],
      }),
    ),
  )
  const before = harness.analysis.document()

  const outcome = await call(
    harness.tools,
    'struct.generate_combinations',
    { generatorId: 'gb50068-auto' },
    { callId: 'generate-skip', caller: 'agent', confirmed: true },
  )
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
  if (!outcome.ok) return
  const value = outcome.value as Record<string, unknown>
  assert.deepEqual(value['added'], [])
  const skipped = value['skipped'] as { name: string; reason: string }[]
  assert.equal(skipped.length, 1)
  assert.equal(skipped[0]?.name, '基本组合')
  assert.match(skipped[0]?.reason ?? '', /已有同名组合/)
  assert.match(String(value['note']), /没有写入任何组合/)
  // 跳过 ≠ 失败，但文档确实没有变。
  assert.deepEqual(harness.analysis.document(), before)
})

test('struct.generate_combinations：generatorId 缺失/未登记都给出可操作错误', async () => {
  const harness = createHarness()
  harness.analysis.open(beamDocument())
  harness.combinationGenerators.register(
    stubCombinationGenerator('gb50068-auto', generationOf()),
  )
  const before = harness.analysis.document()

  const missing = await call(
    harness.tools,
    'struct.generate_combinations',
    {},
    { callId: 'generate-missing-arg', caller: 'agent', confirmed: true },
  )
  assert.equal(missing.ok, false)
  if (missing.ok) return
  assert.match(missing.error, /参数不合法/)
  // 参数问题以 issues 清单返回（模型靠它自我修正），顶层 error 只是概括。
  assert.match((missing.issues ?? []).join('\n'), /generatorId/)

  const unknown = await call(
    harness.tools,
    'struct.generate_combinations',
    { generatorId: 'gb50068-typo' },
    { callId: 'generate-unknown', caller: 'agent', confirmed: true },
  )
  assert.equal(unknown.ok, false)
  if (unknown.ok) return
  assert.match(unknown.error, /未登记/)
  assert.match(unknown.error, /gb50068-auto/)
  assert.match(unknown.error, /bio-plugin-norm-cn/)
  assert.deepEqual(harness.analysis.document(), before)
})

test('struct.generate_combinations：生成器 problems 非空时整批拒绝并透传原因', async () => {
  const harness = createHarness()
  harness.analysis.open(beamDocument())
  harness.combinationGenerators.register(
    stubCombinationGenerator(
      'gb50068-auto',
      generationOf({
        combinations: [AUTO_COMBINATION],
        problems: ['文档里没有任何恒载样式，无法确定恒载分项系数'],
      }),
    ),
  )
  const before = harness.analysis.document()

  const outcome = await call(
    harness.tools,
    'struct.generate_combinations',
    { generatorId: 'gb50068-auto' },
    { callId: 'generate-problems', caller: 'agent', confirmed: true },
  )
  assert.equal(outcome.ok, false)
  if (outcome.ok) return
  assert.match(outcome.error, /无法生成组合/)
  assert.match(outcome.error, /没有任何恒载样式/)
  assert.match(outcome.error, /未写入任何组合/)
  // 原子性：一条都不写。
  assert.deepEqual(harness.analysis.document(), before)
})
