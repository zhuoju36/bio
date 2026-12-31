import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-sdk'
import {
  CheckRegistry,
  CONVENTIONS,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl,
  analysisOptionsOf,
  documentV8FromCoordinates,
  hashCaseAnalysisModel,
  staticResultOf,
  firstOutcomeOfKind,
  primaryAnalysisTypeOf,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  AnalysisType,
  ArcLengthOutcome,
  BucklingOutcome,
  CaseOutcome,
  CaseResult,
  CheckContext,
  CheckResult,
  CheckSpec,
  DocumentMemberV8,
  DocumentV8CoordinateSource,
  FrameSection,
  MetricResult,
  ModalOutcome,
  NonlinearOutcome,
  PDeltaOutcome,
  MetricValue,
  ProjectDocumentV8,
  SolveOptions,
  SolveResult,
  SpectrumOutcome,
  StructMaterial,
  StructSolverRegistry,
  StructSolverService,
  TimeHistoryOutcome,
} from '@building-in-one/bio-struct-analysis'

import { StructModelStore } from '@building-in-one/bio-struct-model'
import { toV6View } from '@building-in-one/bio-struct-analysis/test-only'

import type {
  AnalysisRun,
  OpenDocumentOptions,
  SolveLogEntry,
  StructDocumentChangedPayload,
} from './services.ts'
import { StructWorkbench } from './workbench.ts'

/**
 * 编排服务的状态机与决策点。
 *
 * 全部用**替身求解器**：这里验证的是"检查→派生→校验→选→算→缓存→通知"的
 * 编排语义，不验证 femrs 本身的数值（那是真机集成测试的事）。
 * 替身让"求解器被调用了几次""什么时候被调用""caseName 有没有透传"成为
 * 可断言的事实——真内核做不到这么细。
 */

/* ─────────────────────────── 夹具 ─────────────────────────── */

const SECTION_ID = 'sec-2'
const MATERIAL_ID = 'mat-3'

/** v8 材料定义（id 由夹具补）：E kPa、density kN/m³。 */
const MATERIAL: Omit<StructMaterial, 'id'> = {
  name: 'C30',
  kind: 'concrete',
  elastic: { E: 3.0e7, nu: 0.2, density: 25 },
}

/** 矩形框架截面（v8：uniform 单 part，材料由 part 承载）。 */
function rectSection(
  name = '梁 300×600',
  width = 0.3,
  height = 0.6,
  materialId: string = MATERIAL_ID,
): FrameSection {
  return {
    id: SECTION_ID,
    name,
    family: 'frame',
    kind: 'uniform',
    parts: [{ id: 'part-1', role: 'concrete', materialId, shape: 'rect', width, height }],
  }
}

const SECTION: FrameSection = rectSection()

/** 截面定义去掉 id（`updateFrameSection` 收 `Omit<FrameSection,'id'>`）。 */
function sectionUpdate(overrides: Partial<Omit<FrameSection, 'id'>> = {}): Omit<FrameSection, 'id'> {
  const { id: _id, ...rest } = SECTION
  return { ...rest, ...overrides }
}

/** 非法材料定义（E 为负）：用于验证"编辑允许、文档校验报 error"。 */
function invalidMaterial(): Omit<StructMaterial, 'id'> {
  return { ...MATERIAL, elastic: { ...MATERIAL.elastic, E: -1 } }
}

/** v8 文档（构造核心把坐标落成 joints）。 */
function beamDocument(overrides: Partial<DocumentV8CoordinateSource> = {}): ProjectDocumentV8 {
  return documentV8FromCoordinates(beamDocumentSource(overrides)).document
}

/**
 * 带两个工况与两个组合的文档：
 *  - `基本组合` 同时引用 恒载 + 风载（只解一个工况时必须被跳过并报告）；
 *  - `恒载组合` 只引用 恒载（单工况求解时仍成立，必须保留）。
 */
function loadedDocument(): ProjectDocumentV8 {
  return beamDocument({
    nextId: 9,
    patterns: [
      {
        id: 5,
        name: '恒载',
        kind: 'dead',
        loads: [{ kind: 'line', member: 1, direction: 'local-v', q: -30_000 }],
      },
      {
        id: 6,
        name: '风载',
        kind: 'wind',
        loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fx: 20_000 } }],
      },
    ],
    loadCases: [
      { name: '恒载', type: 'linear-static', loads: [{ pattern: '恒载', factor: 1  }], spec: { type: 'linear-static' } },
      { name: '风载', type: 'linear-static', loads: [{ pattern: '风载', factor: 1  }], spec: { type: 'linear-static' } },
    ],
    loadCombinations: [
      { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 风载: 1.4 } },
      { name: '恒载组合', kind: 'linear-add', factors: { 恒载: 1.0 } },
    ],
  })
}

/** 一根 6 m 悬臂梁（坐标构造输入）：能派生、能求解，但不含支座/荷载。 */
function beamDocumentSource(
  overrides: Partial<DocumentV8CoordinateSource> = {},
): DocumentV8CoordinateSource {
  const source: DocumentV8CoordinateSource = {
    guid: newGuid(),
    name: '悬臂梁',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 4,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'B1',
        sectionId: SECTION_ID,
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
    ],
    frameSections: [SECTION],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [{ ...MATERIAL, id: MATERIAL_ID }],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      
      discretization: {},
      assumptions: {
        rigidDiaphragm: false,
        planeSection: true,
        slabInplaneStiffness: false,
      },
    },
    ...overrides,
  }
  return source
}

/** 求解器收到的调用记录；`options` 存 `undefined` 本身，才能断言"没传"与"传了空对象"的差别。 */
interface SolverCall {
  readonly model: AnalysisModel
  readonly options: SolveOptions | undefined
}

interface FakeSolver extends StructSolverService {
  readonly calls: readonly SolverCall[]
}

interface FakeSolverOptions {
  readonly solverId?: string
  readonly supportedTypes?: readonly string[]
  /** 不传 = 不声明，契约按"只支持 linear"处理。 */
  readonly supportedAnalysisTypes?: readonly AnalysisType[]
  readonly solve?: (model: AnalysisModel, options?: SolveOptions) => Promise<SolveResult>
}

/** 替身求解器：记录每次调用，返回值可替换。 */
function fakeSolver(options: FakeSolverOptions = {}): FakeSolver {
  const solverId = options.solverId ?? 'fake'
  const calls: SolverCall[] = []
  return {
    solverId,
    solverVersion: '9.9.9-test',
    supportedTypes: options.supportedTypes ?? ['frame3d'],
    ...(options.supportedAnalysisTypes === undefined
      ? {}
      : { supportedAnalysisTypes: options.supportedAnalysisTypes }),
    solve: async (model, solveOptions) => {
      calls.push({ model, options: solveOptions })
      return options.solve === undefined
        ? fakeResult(solverId)
        : options.solve(model, solveOptions)
    },
    calls,
  }
}

/** 最小可用的求解结果：只要求 provenance 字段齐全。 */
function fakeResult(solverId: string): SolveResult {
  return legacyResult({
    cases: { 恒载: { displacements: new Float64Array([0, 0, 0]) } },
    provenance: {
      solverId,
      solverVersion: '9.9.9-test',
      inputHash: 'fake-input-hash',
      elementTypes: ['frame3d'],
      timestamp: new Date(0).toISOString(),
    },
  })
}

/**
 * 两条工况都完成的替身结果（位移互不相同，便于核对组合系数）。
 *
 * 不带 statuses：与旧求解器/测试替身一致，组合补算器按"结果里有该工况"判定完成。
 */
function twoCaseResult(): SolveResult {
  return legacyResult({
    cases: {
      恒载: { displacements: Float64Array.from([1, 2, 3, 0, 0, 0]) },
      风载: { displacements: Float64Array.from([10, 20, 30, 0, 0, 0]) },
    },
    provenance: {
      solverId: 'fake',
      solverVersion: '9.9.9-test',
      inputHash: 'fake-input-hash',
      elementTypes: ['frame3d'],
      timestamp: new Date(0).toISOString(),
    },
  })
}

/**
 * 测试夹具：v3 形状的 SolveResult（顶层 modal / buckling / …）→ v4 的逐工况
 * `CaseOutcome`。这些用例钉的是**编排语义**（缓存、过期、警告、跳过组合），
 * 不是数值；用一层显式投影避免在每个替身结果里重复写 `kind`。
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
  readonly provenance: SolveResult['provenance']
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
    combinations: {},
    statuses: {},
    problems: {},
    provenance: input.provenance,
  }
}

/** 结果里**静力类**工况名（有位移场的那些）；模态 / 屈曲 / 时程 / 反应谱不算。 */
function staticCases(result: SolveResult): readonly string[] {
  return Object.entries(result.cases)
    .filter(([, outcome]) => staticResultOf(outcome) !== undefined)
    .map(([name]) => name)
}

/** 取一条指定 kind 的工况结果；缺了就让断言给出可读原因（不返回 undefined 到调用方）。 */
function outcomeOf<K extends CaseOutcome['kind']>(
  result: SolveResult,
  kind: K,
  label: string,
): Extract<CaseOutcome, { kind: K }> {
  const outcome = firstOutcomeOfKind(result, kind)
  assert.ok(outcome !== undefined, label)
  return outcome as Extract<CaseOutcome, { kind: K }>
}

interface Harness {
  readonly workbench: StructWorkbench
  readonly solvers: StructSolverRegistry
  readonly checks: CheckRegistry
  readonly metrics: MetricRegistry
  readonly documentChanged: StructDocumentChangedPayload[]
  readonly resultChanged: AnalysisRun[]
  /** 推进注入的时钟。 */
  advance(ms: number): void
}

function createHarness(
  options: {
    solvers?: StructSolverRegistry
    specializations?: StructSpecializationRegistry
    checks?: CheckRegistry
    metrics?: MetricRegistry
  } = {},
): Harness {
  const solvers = options.solvers ?? new StructSolverRegistryImpl()
  const checks = options.checks ?? new CheckRegistry()
  const metrics = options.metrics ?? new MetricRegistry()
  const documentChanged: StructDocumentChangedPayload[] = []
  const resultChanged: AnalysisRun[] = []
  let time = 1_000

  const workbench = new StructWorkbench({
    solvers,
    specializations: options.specializations ?? new StructSpecializationRegistry(),
    metrics,
    checks,
    libraries: new LibraryRegistryImpl(),
    emitDocumentChanged: (payload) => {
      documentChanged.push(payload)
    },
    emitResultChanged: (run) => {
      resultChanged.push(run)
    },
    now: () => time,
  })

  return {
    workbench,
    solvers,
    checks,
    metrics,
    documentChanged,
    resultChanged,
    advance: (ms) => {
      time += ms
    },
  }
}

/**
 * 运行时边界：`ProjectDocument` 是类型承诺，磁盘/网络来的数据并不保证。
 *
 * 这类用例**必须**绕过类型检查直接构造畸形数据——
 * 用 `as unknown as ProjectDocument` 是有意的（与 `validate-document.test.ts` 同一手法），
 * 因为要验证的正是"类型承诺不成立时"的行为。
 */
function malformed(value: unknown): ProjectDocumentV8 {
  return value as ProjectDocumentV8
}

/* ─────────────────────────── open：严格打开 ─────────────────────────── */

test('open 拒绝畸形文档并给出 document-malformed', () => {
  const { workbench } = createHarness()
  assert.throws(() => workbench.open(malformed(null)), /document-malformed/)
  assert.throws(
    () => workbench.open(malformed({ ...beamDocument(), members: null })),
    /document-malformed/,
  )
})

test('open 拒绝不支持的格式版本与单位制', () => {
  const { workbench } = createHarness()
  assert.throws(
    () => workbench.open(malformed({ ...beamDocument(), formatVersion: 99 })),
    /format-version-unsupported/,
  )
  assert.throws(
    () => workbench.open(malformed({ ...beamDocument(), units: 'mm' })),
    /units-unsupported/,
  )
})

test('open 拒绝自相矛盾的文档（重复 id）', () => {
  const { workbench } = createHarness()
  const base = beamDocument()
  assert.throws(
    () => workbench.open(malformed({ ...base, members: [base.members[0], base.members[0]] })),
    /member-duplicate/,
  )
})

test('open 成功后 document() 返回等价快照（每次都是新对象）', () => {
  const { workbench } = createHarness()
  const document = beamDocument()
  workbench.open(document)

  // `document()` 是 v8 出口：打开坐标构造输入后，快照应与"同一份文档构造为 v8"
  // 逐字段一致（joint 发号 / 坐标只出现一次）。
  assert.deepEqual(workbench.document(), StructModelStore.from(document).documentV8())
  assert.notEqual(workbench.document(), workbench.document(), '每次返回新对象，避免调用方原地改到仓库')
})

test('document() 返回深副本：改返回值不影响 stale / result / store', async () => {
  const { workbench, solvers } = createHarness()
  solvers.register(fakeSolver())
  workbench.open(beamDocument())
  const run = await workbench.run()

  // 契约上的只读挡不住运行时的越界写法：按"调用方故意改坏返回值"来验。
  // 浅拷贝的话，这里改的就是仓库里的同一个实体——文档变了但失效标记没置，
  // stale 仍为 false、result() 继续返回基于旧输入的结果。
  const forged = workbench.document() as unknown as {
    frameSections: { parts: { width: number }[] }[]
    members: unknown[]
  }
  const section = forged.frameSections[0]
  const part = section?.parts[0] as { width: number } | undefined
  assert.ok(part)
  part.width = 0.5
  forged.members.length = 0

  assert.equal(workbench.stale, false, '改返回值不能让结果变过期')
  assert.equal(workbench.result(), run, '改返回值不能作废或换掉旧结果')

  // store 里的值必须原样（用新的副本核对，否则"没变"也可能是同一个共享对象）。
  const stored = workbench.document()
  assert.equal(
    (stored.frameSections[0]?.parts[0] as { width?: number } | undefined)?.width,
    0.3,
  )
  assert.equal(stored.members.length, 1)
})

test('derivedModel：纯读出口——现算、不发事件、不进命令栈、文档快照不变', () => {
  const { workbench, documentChanged, resultChanged } = createHarness()
  workbench.open(beamDocument())
  // 只为拿到 store 引用做基线观测：编辑回调本身不改变任何东西。
  let store: StructModelStore | undefined
  workbench.edit((captured) => {
    store = captured
  })
  assert.ok(store !== undefined)

  const commandsBefore = store.commands.size
  const storeDerivedBefore = store.derived
  const documentBefore = workbench.document()
  const documentEventsBefore = documentChanged.length
  const resultEventsBefore = resultChanged.length

  const derived = workbench.derivedModel()
  assert.ok(derived !== undefined, '打开且可派生的文档必须给出派生结果')
  assert.equal(derived.model.elements.length, 1, 'IR 与文档一致（一根梁）')
  assert.ok(derived.fingerprint.length > 0, '必须带派生规则指纹')
  // 结果层要把逐单元应力聚合回构件：映射必须一起转出（不是只给 model/fingerprint）。
  assert.deepEqual(
    [...(derived.memberToElements.get(1) ?? [])],
    derived.model.elements.map((element) => element.id),
    '构件 1 → 它派生出的单元（沿杆长顺序）',
  )

  assert.equal(store.commands.size, commandsBefore, '只读出口不得进命令栈')
  assert.equal(store.derived, storeDerivedBefore, '只读出口不得刷新 store 的派生缓存')
  assert.deepEqual(workbench.document(), documentBefore, '只读出口不得改文档')
  assert.equal(documentChanged.length, documentEventsBefore, '只读出口不得发文档事件')
  assert.equal(resultChanged.length, resultEventsBefore, '只读出口不得发结果事件')
  assert.equal(workbench.stale, false, '只读出口不得影响结果状态')

  // 每次调用都是现算：连续两次得到等价的派生结果（不是共享同一份缓存对象的承诺）。
  assert.deepEqual(workbench.derivedModel(), derived)
})

test('derivedModel：未打开 / 校验失败时返回 undefined，不抛异常', () => {
  const { workbench } = createHarness()
  assert.equal(workbench.derivedModel(), undefined, '未打开文档时没有派生结果')

  workbench.open(beamDocument())
  assert.ok(workbench.derivedModel() !== undefined)

  // 文档 error 级问题（负 E）：几何仍能派生，但没通过校验，不应从只读出口
  // "看起来可用"——与 run() 的文档检查同口径。
  workbench.edit((store) => store.updateMaterial(MATERIAL_ID, invalidMaterial()))
  assert.equal(workbench.derivedModel(), undefined)
  workbench.edit((store) => store.updateMaterial(MATERIAL_ID, MATERIAL))
  assert.ok(workbench.derivedModel() !== undefined, '修回输入后派生结果恢复')

  // 清掉截面引用 → 派生失败。
  workbench.edit((store) => store.setSection(1, undefined))
  assert.equal(workbench.derivedModel(), undefined)
})

test('open 换文档会作废上一份文档的结果', async () => {
  const { workbench, solvers } = createHarness()
  solvers.register(fakeSolver())
  workbench.open(beamDocument())
  const first = await workbench.run()

  // 换一份几何不同的文档：即使结果对象长得一样，也不是同一份输入的产物。
  workbench.open(
    beamDocument({
      members: [
        {
          id: 1,
          kind: 'frame',
          name: 'B1',
          sectionId: SECTION_ID,
          points: [
            [0, 0, 0],
            [8, 0, 0],
          ],
        },
      ],
    }),
  )
  assert.equal(workbench.result(), undefined, '结果属于上一份文档，不应跨 open 生效')
  assert.equal(workbench.stale, false, '没有可过期的结果')

  const second = await workbench.run()
  assert.equal(workbench.result(), second)
  assert.notEqual(second.inputHash, first.inputHash, '新文档必须得到新的输入哈希')
})

/* ─────────────────────────── 未打开文档 ─────────────────────────── */

test('未打开文档时所有入口都给出可操作错误', async () => {
  const { workbench } = createHarness()

  assert.throws(() => workbench.document(), /还没有打开文档/)
  assert.throws(() => workbench.check(), /还没有打开文档/)
  assert.throws(() => workbench.edit(() => {}), /还没有打开文档/)
  await assert.rejects(workbench.run(), /还没有打开文档/)

  assert.equal(workbench.result(), undefined)
  assert.equal(workbench.stale, false, '从未求解过就谈不上过期')
})

/* ─────────────────────────── check ─────────────────────────── */

test('check 如实报告 warning（缺特化插件）且不阻断打开', () => {
  const { workbench } = createHarness()
  workbench.open(beamDocument({ specializations: ['multistory'] }))

  const report = workbench.check()
  assert.equal(report.ok, true, '缺插件是 warning，不是 error')
  const warning = report.issues.find((issue) => issue.code === 'specialization-missing')
  assert.ok(warning, '必须显式报告缺失的特化，而不是静默当成已装')
  assert.equal(warning.severity, 'warning')
})

test('check 与打开路径同口径：内容层 error 打开时报、编辑后也报', () => {
  const { workbench } = createHarness()
  // v7 校验器不管组合；`combination-case-missing` 只有 v6 内容层规则会报。
  // 打开 / check 必须走同一条 `validateDocumentForOpen`，否则"打开时报、编辑后
  // 看不见"——那正是用户最难定位的一类问题。
  const bad = beamDocument({
    loadCombinations: [
      { name: '坏组合', kind: 'linear-add', factors: { 不存在的工况: 1 } },
    ],
  })
  workbench.open(bad, { mode: 'editable' })
  const signatureOf = (issue: { code: string; subject?: unknown; message: string }): string =>
    `${issue.code}\u0000${String(issue.subject ?? '')}\u0000${issue.message}`
  const openIssues = workbench.documentIssues()
  assert.ok(
    openIssues.some((issue) => issue.code === 'combination-case-missing'),
    '打开路径必须报告组合引用了不存在的工况',
  )
  assert.deepEqual(
    workbench.check().issues.map(signatureOf).sort(),
    openIssues.map(signatureOf).sort(),
    '同一 revision 下 check 与打开路径是同一份结论',
  )

  // 编辑一个与组合无关的字段：revision 换号后重新校验，问题集合必须不变。
  workbench.edit((store) => store.updateMaterial(MATERIAL_ID, { ...MATERIAL, name: 'C35' }))
  assert.deepEqual(
    workbench.check().issues.map(signatureOf).sort(),
    openIssues.map(signatureOf).sort(),
    '编辑后 check 仍报告打开时那条内容层 error（同一套口径）',
  )
})

/* ─────────────────────────── run：完整链 ─────────────────────────── */

test('run 走完整链：检查 → 派生 → 校验 IR → pick → 求解 → 缓存', async () => {
  const { workbench, solvers, advance } = createHarness()
  const solver = fakeSolver()
  solvers.register(solver)
  workbench.open(beamDocument())

  const running = workbench.run()
  advance(250)
  const run = await running

  assert.equal(solver.calls.length, 1, '求解器恰好被调用一次')
  assert.equal(run.solverId, 'fake')
  assert.match(
    run.inputHash,
    /^[0-9a-f]{8}$/,
    'inputHash 是 hashCaseAnalysisModel 的 8 位十六进制',
  )
  assert.ok(run.derivedFingerprint.length > 0, '派生规则指纹必须随结果带出')
  assert.equal(run.result.provenance.solverId, 'fake')
  assert.equal(run.elapsedMs, 250, 'elapsedMs 用注入的时钟算，不依赖真实耗时')
  assert.equal(run.ranAt, new Date(1_250).toISOString())
  assert.equal(workbench.result(), run)
  assert.equal(workbench.stale, false)
})

test('run 在文档有 error 时拒绝，列出全部 error，且不调用求解器', async () => {
  const { workbench, solvers } = createHarness()
  const solver = fakeSolver()
  solvers.register(solver)
  workbench.open(beamDocument())

  // 两条独立的 error：材料 elastic.E 为负、截面 part 的 width 非正。
  // 命令栈不校验物理量，这正是 run 必须重新 check() 的原因。
  workbench.edit((store) => {
    store.updateMaterial(MATERIAL_ID, invalidMaterial())
    store.updateFrameSection(SECTION_ID, {
      ...sectionUpdate(),
      parts: [{ id: 'part-1', role: 'concrete', materialId: MATERIAL_ID, shape: 'rect', width: -1, height: 0.6 }],
    })
  })
  assert.equal(workbench.check().ok, false)

  await assert.rejects(workbench.run(), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /2 项 error/)
    assert.match(error.message, /material-elastic-invalid/)
    assert.match(error.message, /part-geometry-invalid/)
    return true
  })
  assert.equal(solver.calls.length, 0, '检查没过就不该进入求解')
})

test('几何自相矛盾的截面在 v8 文档校验就报错，run 不进入派生/求解', async () => {
  const { workbench, solvers } = createHarness()
  const solver = fakeSolver()
  solvers.register(solver)
  workbench.open(beamDocument())

  // ADR-0059：v8 的截面几何即 part，几何约束（翼缘厚 > 截面高）由文档校验器
  // 直接报 part-geometry-invalid——不再"文档检查通过、派生才失败"。
  workbench.edit((store) =>
    store.updateFrameSection(SECTION_ID, {
      name: 'T 形（非法）',
      family: 'frame',
      kind: 'uniform',
      parts: [
        {
          id: 'part-1',
          role: 'concrete',
          materialId: MATERIAL_ID,
          shape: 'tee',
          height: 0.3,
          flangeWidth: 0.2,
          webThickness: 0.01,
          flangeThickness: 0.35,
        },
      ],
    }),
  )
  assert.equal(workbench.check().ok, false, '文档校验必须直接拦住非法几何')

  await assert.rejects(workbench.run(), /part-geometry-invalid/)
  assert.equal(solver.calls.length, 0)
})

/* ─────────────────────────── run：并发与编辑闸门 ─────────────────────────── */

/** 一个可以"卡住"的求解器：第一次求解等门开，之后立即返回。 */
function gatedSolver(gate: Promise<void>): FakeSolver {
  let invocations = 0
  return fakeSolver({
    solve: async () => {
      invocations += 1
      if (invocations === 1) await gate
      return fakeResult('fake')
    },
  })
}

function deferred(): { readonly promise: Promise<void>; release(): void } {
  let release: (() => void) | undefined
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return {
    promise,
    release: () => {
      release?.()
    },
  }
}

test('run 期间 edit 抛可操作错误，结束后恢复可编辑', async () => {
  const { workbench, solvers } = createHarness()
  const gate = deferred()
  solvers.register(gatedSolver(gate.promise))
  workbench.open(beamDocument())

  const running = workbench.run()
  assert.throws(
    () => workbench.edit((store) => store.setSection(1, undefined)),
    /正在计算（已 \d+ ms），请等它结束/,
  )
  assert.throws(() => workbench.open(beamDocument()), /被拒绝：正在计算/)

  gate.release()
  await running

  // 结束后闸门打开：编辑恢复正常。
  workbench.edit((store) => store.setSection(1, undefined))
  assert.equal(workbench.document().members[0]?.sectionId, undefined)
})

test('并发 run 显式拒绝（不返回同一个 Promise）', async () => {
  const { workbench, solvers } = createHarness()
  const gate = deferred()
  const solver = gatedSolver(gate.promise)
  solvers.register(solver)
  workbench.open(beamDocument())

  const first = workbench.run()
  await assert.rejects(workbench.run(), /已有一次计算在进行/)

  gate.release()
  await first

  // 结束后锁释放：可以再跑一次。
  const second = await workbench.run()
  assert.equal(second.solverId, 'fake')
  assert.equal(solver.calls.length, 2)
})

test('run 失败后也释放并发锁（失败不能把服务锁死）', async () => {
  const { workbench, solvers } = createHarness()
  let invocations = 0
  solvers.register(
    fakeSolver({
      solve: async () => {
        invocations += 1
        if (invocations === 1) throw new Error('内核崩了')
        return fakeResult('fake')
      },
    }),
  )
  workbench.open(beamDocument())

  await assert.rejects(workbench.run(), /求解失败（求解器 fake）：内核崩了/)
  assert.equal((await workbench.run()).solverId, 'fake')
})

/* ─────────────────────────── result / stale 绑定 ─────────────────────────── */

test('result 只在 inputHash 相同时返回；改文档即过期', async () => {
  const { workbench, solvers } = createHarness()
  solvers.register(fakeSolver())
  workbench.open(beamDocument())
  const run = await workbench.run()

  assert.equal(workbench.result(), run)
  assert.equal(workbench.stale, false)

  workbench.edit((store) =>
    store.updateFrameSection(SECTION_ID, rectSection('梁 300×700', 0.3, 0.7)),
  )
  assert.equal(workbench.result(), undefined, '不得返回过期结果')
  assert.equal(workbench.stale, true)
})

test('改回原样后旧结果重新可用（按哈希绑定，不按版本号）', async () => {
  const { workbench, solvers } = createHarness()
  solvers.register(fakeSolver())
  workbench.open(beamDocument())
  const run = await workbench.run()

  workbench.edit((store) =>
    store.updateFrameSection(SECTION_ID, rectSection('梁 300×700', 0.3, 0.7)),
  )
  assert.equal(workbench.stale, true)

  // 改回与结果绑定的那份输入完全一致：哈希一致，结果无需重算即可复用。
  workbench.edit((store) => store.updateFrameSection(SECTION_ID, rectSection()))
  assert.equal(workbench.result(), run)
  assert.equal(workbench.stale, false)
})

test('当前文档派生失败时视为过期（算不出哈希就不能声称结果有效）', async () => {
  const { workbench, solvers } = createHarness()
  solvers.register(fakeSolver())
  workbench.open(beamDocument())
  await workbench.run()

  // 清掉截面引用 → 派生失败。
  workbench.edit((store) => store.setSection(1, undefined))
  assert.equal(workbench.result(), undefined)
  assert.equal(workbench.stale, true)
})

test('run 失败不覆盖上一次成功结果；修回输入后旧结果重新可用', async () => {
  const { workbench, solvers } = createHarness()
  solvers.register(fakeSolver())
  workbench.open(beamDocument())
  const first = await workbench.run()

  workbench.edit((store) => store.updateMaterial(MATERIAL_ID, invalidMaterial()))
  await assert.rejects(workbench.run(), /material-elastic-invalid/)
  assert.equal(workbench.result(), undefined)
  assert.equal(workbench.stale, true)

  workbench.edit((store) => store.updateMaterial(MATERIAL_ID, MATERIAL))
  assert.equal(workbench.result(), first, '输入修回来了，原结果仍然可用')
  assert.equal(workbench.stale, false)
})

/* ─────────────────────────── pick 失败转成可操作错误 ─────────────────────────── */

test('pick 失败 no-solver：run 拒绝并说明装什么', async () => {
  const { workbench } = createHarness()
  workbench.open(beamDocument())

  await assert.rejects(workbench.run(), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /no-solver/)
    assert.match(error.message, /没有注册任何求解器/)
    return true
  })
})

test('pick 失败 ambiguous：两个求解器都能算时要求显式指定', async () => {
  const { workbench, solvers } = createHarness()
  solvers.register(fakeSolver({ solverId: 'a' }))
  solvers.register(fakeSolver({ solverId: 'b' }))
  workbench.open(beamDocument())

  await assert.rejects(workbench.run(), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /ambiguous/)
    assert.match(error.message, /preferredId/)
    return true
  })

  // 显式指定后即可求解——对拍场景不该被"多候选"永久挡住。
  assert.equal((await workbench.run({ solverId: 'b' })).solverId, 'b')
})

test('pick 失败 preferred-unsupported 与 unknown-preferred 显式区分', async () => {
  const { workbench, solvers } = createHarness()
  solvers.register(fakeSolver({ solverId: 'frame', supportedTypes: ['frame3d'] }))
  solvers.register(fakeSolver({ solverId: 'bar', supportedTypes: ['bar'] }))
  workbench.open(beamDocument())

  await assert.rejects(workbench.run({ solverId: 'bar' }), /preferred-unsupported/)
  await assert.rejects(workbench.run({ solverId: 'nope' }), /unknown-preferred/)
})

/* ─────────────────────────── 事件与选项透传 ─────────────────────────── */

test('编辑后 document-changed 的 invalidated 用依赖图命名且非空，且带编辑后的 issues', () => {
  const { workbench, documentChanged } = createHarness()
  workbench.open(beamDocument())
  assert.deepEqual(
    documentChanged.at(-1),
    { invalidated: [], issues: [], analysisBlocked: false },
    '刚打开的新文档没有任何已失效的派生/结果，且本身就是自洽的',
  )

  // 把材料 E 改成负数：命令栈允许（入口守卫管的是引用不悬空），
  // 但文档随之出现 material-elastic-invalid error——这正是要即时暴露的。
  workbench.edit((store) => store.updateMaterial(MATERIAL_ID, invalidMaterial()))
  const payload = documentChanged.at(-1)
  assert.ok(payload, '编辑必须发 document-changed')
  assert.ok(payload.invalidated.length > 0, '改了模型必须报告失效面')
  assert.ok(payload.invalidated.includes('member:1'), '构件级名字来自 store 依赖图')
  assert.ok(payload.invalidated.includes('result'), '结果结点必须在失效面里')
  assert.ok(
    payload.issues.some((issue) => issue.code === 'material-elastic-invalid'),
    '编辑制造的文档问题必须随事件发出，而不是等 run() 才暴露',
  )
})

test('编辑只改荷载：事件带 geometryChanged=false；改几何时不带该字段', () => {
  const { workbench, documentChanged } = createHarness()
  workbench.open(loadedDocument())
  documentChanged.length = 0

  workbench.edit((store) =>
    store.addLoadV7(5, { kind: 'line', member: 1, direction: 'local-v', q: -1000 }),
  )
  const loadEvent = documentChanged.at(-1)
  assert.equal(loadEvent?.geometryChanged, false, '只加荷载不应要求重拉三维几何')

  workbench.edit((store) => {
    const joint = store.joints()[0]
    assert.ok(joint !== undefined)
    store.moveJoint(joint.id, [joint.coords[0] + 0.1, joint.coords[1], joint.coords[2]])
  })
  const geometryEvent = documentChanged.at(-1)
  assert.equal(
    'geometryChanged' in (geometryEvent ?? {}),
    false,
    '移动节点改变了几何输入，不能声称 geometryChanged=false',
  )
})

test('runEditBatch：批次内多次 edit 只发一个事件，纯荷载批次 geometryChanged=false', async () => {
  const { workbench, documentChanged } = createHarness()
  workbench.open(loadedDocument())
  documentChanged.length = 0

  await workbench.runEditBatch(() => {
    for (const q of [-1000, -2000, -3000]) {
      workbench.edit((store) => store.addLoadV7(5, { kind: 'line', member: 1, direction: 'local-v', q }))
    }
  })
  assert.equal(documentChanged.length, 1, '3 次写入只能产生 1 个事件')
  assert.equal(documentChanged[0]?.geometryChanged, false)
  assert.equal(
    workbench.document().patterns.find((pattern) => pattern.id === 5)?.loads.length,
    4,
    '3 条新荷载与原有 1 条都在',
  )
})

test('runEditBatch：几何改动仍会发事件，且不标 geometryChanged=false', async () => {
  const { workbench, documentChanged } = createHarness()
  workbench.open(loadedDocument())
  documentChanged.length = 0

  await workbench.runEditBatch(() => {
    workbench.edit((store) => store.updateMaterial(MATERIAL_ID, { ...MATERIAL }))
    workbench.edit((store) => store.updateMaterial(MATERIAL_ID, { ...MATERIAL, name: 'C30改' }))
  })
  assert.equal(documentChanged.length, 1)
  assert.equal('geometryChanged' in (documentChanged[0] ?? {}), false)
  assert.equal(workbench.document().materials.find((m) => m.id === MATERIAL_ID)?.name, 'C30改')
})

test('runEditBatch：批次中读取 documentIssues() 会按需补算，不返回批次前的旧结论', async () => {
  const { workbench } = createHarness()
  workbench.open(loadedDocument())

  await workbench.runEditBatch(() => {
    workbench.edit((store) => store.updateMaterial(MATERIAL_ID, invalidMaterial()))
    assert.ok(
      workbench.documentIssues().some((issue) => issue.code === 'material-elastic-invalid'),
      '批次内工具若读取问题清单，必须看到刚编辑出的 error',
    )
  })
})

/* ────────────────── 文档校验结果随事件发出（T4e） ────────────────── */

/**
 * 两个平行构件：支座与结点荷载"编辑后撞进同一结点"用例的底座。
 *
 * 支座/荷载都锚在**构件端点**上，所以移动构件端点就能在不调用支座/荷载入口
 * （它们各自有结点唯一性守卫）的情况下制造出同一物理结点上的冲突。
 */
function parallelMembersDocument(
  overrides: Partial<DocumentV8CoordinateSource> = {},
): ProjectDocumentV8 {
  return beamDocument({
    nextId: 20,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'B1',
        sectionId: SECTION_ID,
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        name: 'B2',
        sectionId: SECTION_ID,
        points: [
          [0, 0, 1],
          [6, 0, 1],
        ],
      },
    ],
    ...overrides,
  })
}

/**
 * 把构件 2 的 j 端并入构件 1 的 j 端（同一结点）。
 *
 * v8 不允许两个 joint 坐标重合（"这个坐标属于哪个 joint"无法回答），所以
 * 测试用 `joinJoints` 合并身份——这也正是产品里"两根杆接上"的语义：引用
 * 全部重映射到目标 joint，于是两条支座 / 两条结点荷载落到同一结点。
 */
function moveSecondMemberEndOntoFirst(editable: StructModelStore): void {
  const members = editable.documentV8().members
  const first = members.find((candidate) => candidate.id === 1)
  const second = members.find((candidate) => candidate.id === 2)
  const target = first?.joints[first.joints.length - 1]
  const source = second?.joints[second.joints.length - 1]
  assert.ok(target !== undefined && source !== undefined, '两根构件都应有 j 端 joint')
  editable.joinJoints(target, source)
}

test('open 事件载荷：invalidated 为空集，issues 是打开后的校验结果', () => {
  const { workbench, documentChanged } = createHarness()
  workbench.open(beamDocument())

  assert.deepEqual(documentChanged.at(-1), { invalidated: [], issues: [], analysisBlocked: false })
  assert.deepEqual(workbench.documentIssues(), [], '打开的文档是自洽的')
})

test('open 的 issues 保留 warning：缺特化插件在打开时就可见', () => {
  const { workbench, documentChanged } = createHarness()
  workbench.open(beamDocument({ specializations: ['multistory'] }))

  const payload = documentChanged.at(-1)
  assert.ok(payload)
  assert.deepEqual(payload.invalidated, [], '换文档是整体替换，失效面为空集')
  const missing = payload.issues.find((issue) => issue.code === 'specialization-missing')
  assert.ok(missing, 'warning 也要出现在事件里，不能只给 error')
  assert.equal(missing.severity, 'warning')
  assert.deepEqual(workbench.documentIssues(), payload.issues)
})

test('干净的编辑 → issues 为空数组', () => {
  const { workbench, documentChanged } = createHarness()
  workbench.open(beamDocument())

  workbench.edit((store) =>
    store.updateFrameSection(SECTION_ID, rectSection('梁 300×650', 0.3, 0.65)),
  )

  assert.deepEqual(
    documentChanged.at(-1)?.issues,
    [],
    '改截面参数不会让文档不自洽，事件必须如实说"没问题"',
  )
  assert.deepEqual(workbench.documentIssues(), [])
})

test('核心缺口：把两个不同支座并进同一结点 → 命令层拒绝并给可操作原因，文档不动', () => {
  const { workbench, documentChanged } = createHarness()
  workbench.open(
    parallelMembersDocument({
      supports: [
        // 两个支座锚在两根构件的 j 端：初始分别落在 (6,0,0) 与 (6,0,1)。
        // 预设必须不同：ADR-0057 起"两个相同的支座"合并是合法的（视为同一个），
        // 只有**不同的**约束才会被拒绝——替用户选一个等于静默改模型。
        { id: 4, target: { kind: 'member-end', member: 1, end: 'j' }, preset: 'pinned' },
        { id: 5, target: { kind: 'member-end', member: 2, end: 'j' }, preset: 'fixed' },
      ],
    }),
  )
  assert.deepEqual(documentChanged.at(-1), { invalidated: [], issues: [], analysisBlocked: false }, '打开时文档自洽')

  // v8 的 `joinJoints` 在写入前就拦住"两个不同支座落到同一结点"：约束冲突不是
  // 一个可以先写进去、再靠 issues 提醒的状态。拒绝消息必须告诉用户怎么修。
  let store: StructModelStore | undefined
  assert.throws(
    () =>
      workbench.edit((editable) => {
        store = editable
        moveSecondMemberEndOntoFirst(editable)
      }),
    /支座/,
  )

  const payload = documentChanged.at(-1)
  assert.ok(payload)
  assert.equal(payload.issues.some((issue) => issue.code === 'support-target-duplicate'), false)
  // 失败零写入：几何、结点属性、命令栈都不变。支座是结点属性（ADR-0057），
  // 直接读两根构件的 j 端 joint，而不是 v6 的 supports 投影。
  const document = workbench.document()
  const supportAtEnd = (memberId: number): string | undefined => {
    const member = document.members.find((candidate) => candidate.id === memberId)
    const jointId = member?.joints.at(-1)
    return document.joints.find((joint) => joint.id === jointId)?.support?.preset
  }
  assert.deepEqual(
    [supportAtEnd(1), supportAtEnd(2)],
    ['pinned', 'fixed'],
    '两个支座仍各在自己的结点上',
  )
  const legacy = toV6View(document)
  assert.deepEqual(legacy.members[1]?.points.at(-1), [6, 0, 1], '端点没有被移动')
  assert.equal(store?.commands.size, 0, '被拒绝的合并不占撤销步')
})

test('编辑把两处结点荷载挪进同一结点 → issues 含 nodal-load-conflict', () => {
  const { workbench, documentChanged } = createHarness()
  workbench.open(
    parallelMembersDocument({
      patterns: [
        {
          id: 6,
          name: '活载',
          kind: 'live',
          loads: [
            { kind: 'nodal', member: 1, end: 'j', components: { fy: -1_000 } },
            { kind: 'nodal', member: 2, end: 'j', components: { fy: -1_000 } },
          ],
        },
      ],
    }),
  )
  assert.deepEqual(documentChanged.at(-1), { invalidated: [], issues: [], analysisBlocked: false }, '打开时两处荷载仍在不同结点')

  workbench.edit(moveSecondMemberEndOntoFirst)

  const conflict = documentChanged.at(-1)?.issues.find((issue) => issue.code === 'nodal-load-conflict')
  assert.ok(conflict, '同一结点上的两条结点荷载会让派生静默相加，必须在编辑后立刻报出来')
  assert.equal(conflict.severity, 'error')
})

test('编辑产生的 warning 也在 issues 里，severity 原样保留', () => {
  const { workbench, documentChanged } = createHarness()
  workbench.open(beamDocument())

  // v8 的 uniform 截面若带 composite 元信息，校验器只报 warning（不阻断分析）；
  // 这里要钉住的是"warning 也随事件发出，且级别不被抹平"。
  workbench.edit((store) =>
    store.updateFrameSection(SECTION_ID, { ...sectionUpdate(), composite: { type: 'SRC' } }),
  )

  const payload = documentChanged.at(-1)
  assert.ok(payload)
  const warning = payload.issues.find(
    (issue) => issue.code === 'section-composite-meta-not-applicable',
  )
  assert.ok(warning, 'warning 同样是"用户应该知道"的结论')
  assert.equal(warning.severity, 'warning')
  assert.ok(
    payload.issues.every((issue) => issue.severity === 'warning'),
    '这条编辑没有制造 error，不该把 warning 升格',
  )
})

test('校验器自身抛错时：编辑仍成功，事件如实报"无法判断"，不冒充文档没问题', () => {
  // 打开时注册表必须正常（B-05 起打开判定也使用它）；先正常打开，
  // 再让注册表开始抛错，验证编辑路径仍把异常折成"无法判断"。
  const specializations = new StructSpecializationRegistry()
  const { workbench } = createHarness({ specializations })
  workbench.open(
    beamDocument({
      nextId: 5,
      groups: [{ id: 4, name: '一层', kind: 'storey', attributes: {} }],
    }),
  )
  Object.defineProperty(specializations, 'findGroupKind', {
    value: () => {
      throw new Error('注册表计算失败')
    },
  })

  // 校验器坏了不能让"编辑成功"变成"编辑失败"：改动已经写进命令栈。
  assert.doesNotThrow(() => {
    workbench.edit((store) =>
      store.updateFrameSection(SECTION_ID, rectSection('梁 300×650', 0.3, 0.65)),
    )
  })
  assert.deepEqual(
    workbench.documentIssues().map((issue) => issue.code),
    ['document-validation-failed'],
    '返回 [] 会被界面当成绿色"没有问题"——不知道必须说成不知道',
  )
  // check() 是显式诊断入口：校验器违约在那里以异常暴露，而不是折成一条问题。
  assert.throws(() => workbench.check(), /注册表计算失败/)
})

test('一次编辑同时产生 error 与 warning：两条都在 issues 里', () => {
  const { workbench, documentChanged } = createHarness()
  workbench.open(beamDocument())

  workbench.edit((store) => {
    store.updateMaterial(MATERIAL_ID, invalidMaterial())
    store.updateFrameSection(SECTION_ID, { ...sectionUpdate(), composite: { type: 'SRC' } })
  })

  const issues = documentChanged.at(-1)?.issues ?? []
  const codes = issues.map((issue) => issue.code)
  assert.ok(codes.includes('material-elastic-invalid'), `实际 issues：${codes.join('、')}`)
  assert.ok(
    codes.includes('section-composite-meta-not-applicable'),
    `实际 issues：${codes.join('、')}`,
  )
  assert.equal(issues.find((issue) => issue.code === 'material-elastic-invalid')?.severity, 'error')
  assert.equal(
    issues.find((issue) => issue.code === 'section-composite-meta-not-applicable')?.severity,
    'warning',
  )
})

test('edit 在出现 error 时仍然成功：文档确实被改、命令栈 +1、可撤销、不回滚', () => {
  const { workbench, documentChanged } = createHarness()
  workbench.open(beamDocument())

  let store: StructModelStore | undefined
  assert.doesNotThrow(() => {
    workbench.edit((editable) => {
      store = editable
      editable.updateMaterial(MATERIAL_ID, invalidMaterial())
    })
  }, '文档校验出 error 不能反过来让 edit 失败或回滚')

  assert.equal(workbench.document().materials[0]?.elastic.E, -1, '编辑已经生效，不许被静默回滚')
  assert.equal(store?.commands.size, 1, '命令栈 +1：撤销仍是可预期的动作')
  assert.equal(workbench.check().ok, false, '文档确实不合法了')
  assert.ok(
    documentChanged.at(-1)?.issues.some((issue) => issue.code === 'material-elastic-invalid'),
    '不合法这件事要由事件说清楚',
  )

  store?.undo()
  assert.equal(workbench.document().materials[0]?.elastic.E, MATERIAL.elastic.E, '撤销能回到编辑前')
})

test('documentIssues() 与最近一次事件一致，并随每次编辑更新', () => {
  const { workbench, documentChanged } = createHarness()
  workbench.open(beamDocument({ specializations: ['multistory'] }))

  assert.deepEqual(workbench.documentIssues(), documentChanged.at(-1)?.issues)
  assert.equal(workbench.documentIssues()[0]?.code, 'specialization-missing')

  workbench.edit((store) =>
    store.updateFrameSection(SECTION_ID, rectSection('梁 300×650', 0.3, 0.65)),
  )
  assert.deepEqual(workbench.documentIssues(), documentChanged.at(-1)?.issues)
  assert.equal(
    workbench.documentIssues().length,
    1,
    '改截面不会消掉"缺特化插件"这条 warning：缓存不能被无关编辑清空',
  )

  workbench.edit((store) => store.updateMaterial(MATERIAL_ID, invalidMaterial()))
  assert.deepEqual(workbench.documentIssues(), documentChanged.at(-1)?.issues)
  assert.ok(workbench.documentIssues().some((issue) => issue.code === 'material-elastic-invalid'))
})

test('未打开文档时 documentIssues() 给出可操作错误，而不是空数组', () => {
  const { workbench } = createHarness()
  assert.throws(
    () => workbench.documentIssues(),
    /还没有打开文档/,
    '没有文档时返回 [] 会被误读成"文档没问题"',
  )
})

test('run 后 result-changed 带完整 AnalysisRun（含 inputHash）', async () => {
  const { workbench, solvers, resultChanged } = createHarness()
  solvers.register(fakeSolver())
  workbench.open(beamDocument())

  const run = await workbench.run()
  assert.equal(resultChanged.length, 1)
  assert.equal(resultChanged[0], run, '事件里就是缓存的那个对象')
  assert.match(run.inputHash, /^[0-9a-f]{8}$/)
  assert.equal(run.ranAt, new Date(1_000).toISOString())
})

test('clearResults：删掉全部已完成工况结果并丢掉结果槽，幂等', async () => {
  const { workbench, solvers, resultChanged } = createHarness()
  const solver = fakeSolver({
    solve: async () => {
      const base = fakeResult('fake')
      return {
        ...base,
        cases: {
          恒载: { kind: 'static', result: { displacements: new Float64Array([0, 0, 0]) } },
          风载: { kind: 'static', result: { displacements: new Float64Array([0, 0, 0]) } },
        },
        statuses: { 恒载: 'finished', 风载: 'finished' },
      }
    },
  })
  solvers.register(solver)
  workbench.open(loadedDocument())
  const run = await workbench.run()
  const cached = workbench.result()
  assert.ok(cached !== undefined)
  assert.deepEqual(
    Object.keys(cached.result.cases).sort(),
    Object.keys(run.result.cases).sort(),
    '缓存保留本批次计算出的工况',
  )

  const eventsBefore = resultChanged.length
  assert.equal(workbench.clearResults(), 2, '两条已完成工况都应计入 cleared')
  assert.equal(workbench.result(), undefined, '清空后 result() 必须回到"没有结果"')
  assert.equal(workbench.stale, false, '从未求解与过期是两件事：清槽后不应再报过期')
  assert.equal(resultChanged.length, eventsBefore + 1, '删工况结果仍发 result-changed，面板才会刷新')
  assert.deepEqual(Object.keys(resultChanged.at(-1)!.result.cases), [])

  // 幂等：第二次没有任何东西可删，仍返回 0 而不是抛错。
  assert.equal(workbench.clearResults(), 0)
  assert.equal(workbench.clearResults(), 0)
  assert.throws(() => workbench.runChecks(), /还没有成功求解过/)
})

test('clearResults：模态结果没有工况名也能清空（丢槽），cleared 0', async () => {
  const { workbench, solvers } = createHarness()
  solvers.register(
    fakeSolver({
      solverId: 'modal-solver',
      supportedAnalysisTypes: ['linear', 'modal'],
      solve: async () => modalResult('modal-solver'),
    }),
  )
  workbench.open(withLegacyAnalysis(beamDocument(), MODAL_ANALYSIS_CONFIG))
  const run = await workbench.run()
  assert.ok(outcomeOf(run.result, 'modal', '应缓存模态结果').modal)

  // 模态没有工况结果可数；但"结果全部消失"必须连模态表一起消失。
  assert.equal(workbench.clearResults(), 0)
  assert.equal(workbench.result(), undefined)
})

test('clearResults：过期结果也一并丢掉缓存槽（不再出现"结果已过期"）', async () => {
  const { workbench, solvers } = createHarness()
  solvers.register(fakeSolver())
  workbench.open(beamDocument())
  await workbench.run()

  // 改文档 → inputHash 不再匹配；result() 当场变成 undefined，但缓存槽还在。
  workbench.edit((store) =>
    store.updateFrameSection(SECTION_ID, rectSection(SECTION.name, 0.4, 0.6)),
  )
  assert.equal(workbench.result(), undefined)
  assert.equal(workbench.stale, true)

  assert.equal(workbench.clearResults(), 0, '过期结果没有"可用结果"可数')
  assert.equal(workbench.stale, false, '缓存槽已丢，锁定/解锁状态不再背着过期提示')
  assert.equal(workbench.result(), undefined)
})

test('clearResults：未打开文档时报可操作错误（不是静默 0）', () => {
  const { workbench } = createHarness()
  assert.throws(() => workbench.clearResults(), /还没有打开文档/)
})

test('run 的 caseName 原样透传；未指定时不伪造空选项', async () => {
  const { workbench, solvers } = createHarness()
  const solver = fakeSolver()
  solvers.register(solver)
  // 用带工况的文档：caseName 必须是真实存在的工况，否则编排层会先拒绝。
  workbench.open(loadedDocument())

  await workbench.run({ caseName: '恒载' })
  assert.deepEqual(solver.calls[0]?.options, {
    caseName: '恒载',
    includeCombinations: false,
  })

  await workbench.run()
  assert.deepEqual(solver.calls[1]?.options, { includeCombinations: false })
})

test('run 的 caseNames 一次批量透传：工况表不裁剪，组合按所选工况过滤', async () => {
  const { workbench, solvers } = createHarness()
  const solver = fakeSolver({
    solve: async () => ({
      ...twoCaseResult(),
      statuses: { 恒载: 'finished', 风载: 'finished' },
    }),
  })
  solvers.register(solver)
  workbench.open(loadedDocument())

  const run = await workbench.run({ caseNames: ['恒载', '风载'] })

  assert.deepEqual(solver.calls[0]?.options, {
    caseNames: ['恒载', '风载'],
    includeCombinations: false,
  })
  const input = solver.calls[0]?.model
  assert.ok(input)
  assert.deepEqual(
    input.cases?.map((loadCase) => loadCase.name),
    ['恒载', '风载'],
    '批量选择也不能裁剪工况表：前置工况必须随模型一起交给编排层',
  )
  assert.deepEqual(
    input.combinations?.map((combination) => combination.name),
    ['基本组合', '恒载组合'],
    '引用已选工况的组合交给求解器，但 includeCombinations=false 时仍不预计算',
  )
  assert.equal(run.combinationsDeferred, true)
  assert.deepEqual(Object.keys(run.result.combinations), [])
})

test('run 的 caseNames 校验：空数组 / 重复 / 与 caseName 冲突 / 不存在都在求解前拒绝', async () => {
  const { workbench, solvers } = createHarness()
  const solver = fakeSolver()
  solvers.register(solver)
  workbench.open(loadedDocument())

  await assert.rejects(
    workbench.run({ caseNames: [] }),
    /caseNames 不能为空/,
  )
  await assert.rejects(
    workbench.run({ caseNames: ['恒载', '恒载'] }),
    /重复工况/,
  )
  await assert.rejects(
    workbench.run({ caseName: '恒载', caseNames: ['风载'] }),
    /不能同时指定 caseName 和 caseNames/,
  )
  await assert.rejects(
    workbench.run({ caseNames: ['雪载'] }),
    /不存在，无法只解该工况/,
  )
  assert.equal(solver.calls.length, 0, '参数校验失败时不调用求解器')
})

/* ────────────────── 只解部分工况：组合按需，不写进主结果 ────────────────── */

test('caseName 只解指定工况：求解输入过滤组合，但主结果不报告组合跳过', async () => {
  const { workbench, solvers } = createHarness()
  const solver = fakeSolver()
  solvers.register(solver)
  workbench.open(loadedDocument())

  const run = await workbench.run({ caseName: '恒载' })

  // v4 的 `cases` **不裁剪**：请求工况的前置（屈曲的 referenceCase、反应谱的
  // modalCase、续算链）必须一起交给求解层。本次只解哪一条由 `options.caseName`
  // 表达；求解输入里的组合仍按"是否只引用被解工况"过滤，避免求解器报
  // "组合引用未解工况"。按需模式下跳过不写进 AnalysisRun（查看时再判定）。
  const input = solver.calls[0]?.model
  assert.ok(input)
  assert.deepEqual(
    input.cases?.map((loadCase) => loadCase.name),
    ['恒载', '风载'],
    '工况表不裁剪：前置工况必须随模型一起交给求解层',
  )
  assert.equal(solver.calls[0]?.options?.caseName, '恒载', '选哪个工况由 options.caseName 表达')
  assert.deepEqual(
    input.combinations?.map((combination) => combination.name),
    ['恒载组合'],
  )

  // 组合不再在求解阶段合成/报告跳过：它们是按需派生结果。
  assert.equal(run.skippedCombinations, undefined)
  assert.equal(run.combinationsDeferred, true)
  assert.deepEqual(run.result.combinations, {})
  // 单工况求解必须自报"只解了哪个"：仅仅看其余字段区分不出来。
  assert.equal(run.caseName, '恒载')

  // 未指定 caseName 时完整模型；组合同样不在求解阶段合成。
  const full = await workbench.run()
  assert.equal(full.skippedCombinations, undefined, '完整求解不得出现 skippedCombinations')
  assert.equal(full.combinationsDeferred, true)
  assert.deepEqual(
    solver.calls[1]?.model.combinations?.map((combination) => combination.name),
    ['基本组合', '恒载组合'],
  )
  // inputHash 绑定**工况输入**：单工况与完整求解是同一份工况输入的两种算法。
  assert.equal(full.inputHash, run.inputHash)
  assert.equal(full.caseName, undefined, '完整求解不记 caseName')
})

test('adoptRun 与磁盘同口径合并：局部结果不丢旧工况，组合按需再算（B-03）', async () => {
  const { workbench, solvers } = createHarness()
  const solver = fakeSolver({
    solve: async (_model, options) => ({
      cases: { 恒载: { kind: 'static', result: { displacements: new Float64Array([1]) } } },
      combinations: {},
      statuses: { 恒载: 'finished', 风载: 'not-run' },
      problems: {},
      provenance: {
        solverId: 'fake',
        solverVersion: '9.9.9-test',
        inputHash: 'partial-input',
        elementTypes: ['frame3d'],
        timestamp: new Date(0).toISOString(),
      },
    }),
  })
  solvers.register(solver)
  workbench.open(loadedDocument())
  const first = await workbench.run({ caseName: '恒载' })

  // 模拟 worker 回传的局部结果：只含风载，恒载被标成 not-run。
  const partial: AnalysisRun = {
    solverId: 'worker',
    inputHash: first.inputHash,
    dofs: first.dofs,
    derivedFingerprint: first.derivedFingerprint,
    result: {
      cases: { 风载: { kind: 'static', result: { displacements: new Float64Array([3]) } } },
      combinations: {},
      statuses: { 恒载: 'not-run', 风载: 'finished' },
      problems: {},
      provenance: { ...first.result.provenance, solverId: 'worker' },
    },
    combinationsDeferred: true,
    elapsedMs: 5,
    ranAt: new Date(1_000).toISOString(),
  }
  const adopted = workbench.adoptRun(partial)

  assert.deepEqual(Object.keys(adopted.result.cases).sort(), ['恒载', '风载'])
  assert.equal(adopted.result.statuses['恒载'], 'finished')
  assert.deepEqual(
    Object.keys(adopted.result.combinations),
    [],
    '登记局部结果不自动合成整批组合',
  )
  assert.equal(adopted.complete, true)
  assert.equal(adopted.combinationsDeferred, true)
  // 查看/验算时按需物化：跨批次补齐的工况能让两条组合都可合成。
  const enriched = workbench.resultWithCombinations()
  assert.deepEqual(
    Object.keys(enriched.result.combinations).sort(),
    ['基本组合', '恒载组合'],
    '按需物化应补齐跨批次组合',
  )
  assert.deepEqual(
    Object.keys(workbench.result()?.result.combinations ?? {}),
    [],
    '临时物化不得污染主结果',
  )
  // 顶层字段描述最近一次求解，取新结果。
  assert.equal(adopted.elapsedMs, 5)
  assert.equal(workbench.result()?.result.statuses['恒载'], 'finished')
})

test('recomputeCombinations 用已有工况结果手动补算组合（B-03）', async () => {
  const { workbench, solvers, resultChanged } = createHarness()
  const solver = fakeSolver()
  solvers.register(solver)
  workbench.open(loadedDocument())
  const run = await workbench.run()
  // 替身求解器不返回状态表，因此编排层不会自动补算（避免把未知状态当完成）。
  assert.deepEqual(Object.keys(run.result.combinations), [])

  const eventsBefore = resultChanged.length
  const recomputed = workbench.recomputeCombinations()
  assert.deepEqual(recomputed.added, ['恒载组合'])
  assert.deepEqual(Object.keys(recomputed.run.result.combinations), ['恒载组合'])
  assert.equal(recomputed.changed, true)
  assert.equal(resultChanged.length, eventsBefore + 1, '有变化才发一次结果事件')
  assert.deepEqual(
    recomputed.skipped.map((item) => item.name),
    ['基本组合'],
    '缺风载的组合必须跳过并留下原因',
  )

  // 连续第二次：仍然缺风载（skipped 列表相同）、没有新增组合 → changed=false，
  // 不发事件（server 也不会重复落盘）。
  const again = workbench.recomputeCombinations()
  assert.deepEqual(again.added, [])
  assert.equal(again.changed, false)
  assert.equal(resultChanged.length, eventsBefore + 1, '无变化不发结果事件')
})

test('主结果槽只含工况：显式补算后再 run 裁剪；删除组合后临时物化也不带旧组合', async () => {
  const { workbench, solvers } = createHarness()
  solvers.register(fakeSolver())
  workbench.open(loadedDocument())
  await workbench.run()

  // 显式全量补算会写入组合（兼容旧端点），但主结果槽仍应只含工况。
  const recomputed = workbench.recomputeCombinations()
  assert.deepEqual(Object.keys(recomputed.run.result.combinations), ['恒载组合'])

  workbench.edit((store) => store.removeCombination('恒载组合'))
  const materialized = workbench.resultWithCombinations()
  assert.equal(
    Object.hasOwn(materialized.result.combinations, '恒载组合'),
    false,
    '当前模型已删除的组合不得由临时物化重新带出',
  )

  await workbench.run()
  assert.deepEqual(
    Object.keys(workbench.result()?.result.combinations ?? {}),
    [],
    '再次求解后主结果槽必须是纯工况视图',
  )
})

test('combinationResult：只合成请求的一条且不写回；改组合不使工况结果过期', async () => {
  const { workbench, solvers } = createHarness()
  solvers.register(fakeSolver({ solve: async () => twoCaseResult() }))
  workbench.open(loadedDocument())
  const run = await workbench.run()

  const combo = workbench.combinationResult('基本组合')
  assert.notEqual((combo as { readonly kind?: string }).kind, 'envelope')
  const displacements = (combo as CaseResult).displacements
  assert.ok(displacements !== undefined)
  assert.equal(displacements[0], 15.2, '1.2×1 + 1.4×10 = 15.2')
  assert.deepEqual(
    Object.keys(workbench.result()?.result.combinations ?? {}),
    [],
    '按需取单条组合不得写回主结果',
  )

  // 只改组合定义：工况输入哈希不变，已经算好的工况结果仍然有效。
  workbench.edit((store) => {
    store.addCombination({ name: '不应计算', kind: 'srss', factors: { 恒载: 1 } })
    store.updateCombination('基本组合', {
      name: '基本组合',
      kind: 'linear-add',
      factors: { 恒载: 2 },
    })
  })
  assert.equal(workbench.result(), run, '改组合不应使工况结果过期')
  assert.equal(workbench.stale, false)

  const updated = workbench.combinationResult('基本组合') as CaseResult
  assert.equal(updated.displacements?.[0], 2, '按当前组合定义重算：2×1 + 0×10 = 2')
  // 只请求"基本组合"时，模型里另一条不可合成的 srss 组合不应连累它。
  assert.throws(() => workbench.combinationResult('不应计算'), /srss|SRSS|跳过/)
  assert.deepEqual(
    Object.keys(workbench.result()?.result.combinations ?? {}),
    [],
    '改组合与按需读取都不改变主结果缓存',
  )
})

test('resultWithCombinations 临时物化当前全部组合，不污染主结果', async () => {
  const { workbench, solvers } = createHarness()
  solvers.register(fakeSolver({ solve: async () => twoCaseResult() }))
  workbench.open(loadedDocument())
  await workbench.run()

  const run = workbench.result()
  assert.ok(run !== undefined)
  const materialized = workbench.resultWithCombinations()
  assert.deepEqual(
    Object.keys(materialized.result.combinations).sort(),
    ['基本组合', '恒载组合'],
  )
  assert.equal(materialized.inputHash, run.inputHash)
  assert.notEqual(materialized, run, '物化返回临时视图，不替换缓存对象')
  assert.deepEqual(Object.keys(run.result.combinations), [], '主结果不被污染')
  assert.equal(workbench.result(), run)
})

test('combinationResult 支持字段裁剪：只合成请求字段且不写回', async () => {
  const { workbench, solvers } = createHarness()
  solvers.register(fakeSolver({ solve: async () => twoCaseResult() }))
  workbench.open(loadedDocument())
  await workbench.run()

  const projected = workbench.combinationResult('基本组合', ['displacements'])
  assert.deepEqual(Object.keys(projected).sort(), ['displacements'])
  assert.equal((projected as CaseResult).displacements?.[0], 15.2)
  assert.deepEqual(
    Object.keys(workbench.result()?.result.combinations ?? {}),
    [],
    '字段裁剪的按需结果不得写回主结果',
  )
})

test('resultWithCombinations 按 run/model 缓存；改组合定义后自动失效', async () => {
  const { workbench, solvers } = createHarness()
  solvers.register(fakeSolver({ solve: async () => twoCaseResult() }))
  workbench.open(loadedDocument())
  await workbench.run()

  const first = workbench.resultWithCombinations()
  const second = workbench.resultWithCombinations()
  assert.equal(second, first, '同一 run + 同一派生模型应复用缓存视图')

  workbench.edit((store) => {
    store.updateCombination('基本组合', {
      name: '基本组合',
      kind: 'linear-add',
      factors: { 恒载: 2 },
    })
  })
  const third = workbench.resultWithCombinations()
  assert.notEqual(third, first, '组合定义变化后必须重建，不能返回旧模型的结果')
  assert.equal(
    (third.result.combinations['基本组合'] as CaseResult).displacements?.[0],
    2,
    '新视图按当前组合定义合成',
  )
})

test('caseName 不存在时显式失败，列出可用工况且不调用求解器', async () => {
  const { workbench, solvers } = createHarness()
  const solver = fakeSolver()
  solvers.register(solver)
  workbench.open(loadedDocument())

  await assert.rejects(workbench.run({ caseName: '雪载' }), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /工况 "雪载" 不存在/)
    assert.match(error.message, /恒载/)
    assert.match(error.message, /风载/)
    return true
  })
  assert.equal(solver.calls.length, 0, '工况名都不对，不该进求解器')
})

/* ────────────────── 特化注册表：构造注入 ────────────────── */

test('注入特化注册表后，已装配的特化不再报 specialization-missing', () => {
  const specializations = new StructSpecializationRegistry()
  specializations.register({ id: 'multistory', label: '多高层' })

  const { workbench } = createHarness({ specializations })
  workbench.open(beamDocument({ specializations: ['multistory'] }))

  assert.equal(
    workbench.check().issues.some((issue) => issue.code === 'specialization-missing'),
    false,
    '注入了对应特化后不应再声称"没装"',
  )
})

/* ────────────────── 规范验算：checkSpecs / runChecks ────────────────── */

/** 一条契约合规的验算规格；只覆盖要验的那个字段。 */
function checkSpec(
  id: string,
  evaluate: CheckSpec['evaluate'],
  overrides: Partial<CheckSpec> = {},
): CheckSpec {
  return {
    id,
    label: id,
    code: 'TEST-CODE',
    codeVersion: 'v1',
    requiresMetrics: [],
    evaluate,
    ...overrides,
  }
}

function checkResult(checkId: string, overrides: Partial<CheckResult> = {}): CheckResult {
  return {
    checkId,
    verdict: 'pass',
    criterion: '层间位移角 ≤ 1/550',
    inputs: { limit: 1 / 550 },
    codeVersion: 'v1',
    ...overrides,
  }
}

/** 取指标结果里第一条有值的（跳过 skipped）；没有就 undefined。 */
function firstMetricValue(results: readonly MetricResult[]): MetricValue | undefined {
  for (const result of results) {
    if (result.kind === 'value') return result
  }
  return undefined
}

test('checkSpecs 反映后登记的规格：注册表是活的，不是快照', () => {
  const { workbench, checks } = createHarness()
  assert.deepEqual(workbench.checkSpecs(), [], '未装规范插件时一条验算都没有')

  const first = checks.register(checkSpec('b.2', () => [checkResult('b.2')]))
  checks.register(checkSpec('a.1', () => [checkResult('a.1')]))

  assert.deepEqual(
    workbench.checkSpecs().map((spec) => spec.id),
    ['b.2', 'a.1'],
    '编排服务构造之后登记的规格必须立刻可见，且保持注册顺序',
  )

  first.dispose()
  assert.deepEqual(workbench.checkSpecs().map((spec) => spec.id), ['a.1'], '注销也要立刻可见')
})

test('runChecks 在没有成功结果时显式拒绝，并说明先 run()', () => {
  const { workbench, checks } = createHarness()
  checks.register(checkSpec('a.1', () => [checkResult('a.1')]))
  workbench.open(beamDocument())

  assert.throws(() => workbench.runChecks(), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /还没有成功求解过，无法验算/)
    assert.match(error.message, /先调用 run\(\)/)
    return true
  })
})

test('runChecks 在结果过期后拒绝：不许用旧结果算新模型的判据', async () => {
  const { workbench, solvers, checks } = createHarness()
  solvers.register(fakeSolver())
  checks.register(checkSpec('a.1', () => [checkResult('a.1')]))
  workbench.open(beamDocument())
  await workbench.run()

  // 改模型 → inputHash 不再匹配，result() 返回 undefined。
  workbench.edit((store) =>
    store.updateFrameSection(SECTION_ID, rectSection('梁 300×700', 0.3, 0.7)),
  )

  assert.throws(() => workbench.runChecks(), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /已过期/)
    assert.match(error.message, /重新 run\(\)/)
    return true
  })
})

test('runChecks 把 inputHash 补进每条结果的 inputs，且保留 spec 自己的输入', async () => {
  const { workbench, solvers, checks } = createHarness()
  solvers.register(fakeSolver())
  checks.register(
    checkSpec('a.1', () => [
      checkResult('a.1', {
        target: { kind: 'group', id: 1 },
        caseName: '恒载',
        demand: 1 / 600,
        capacity: 1 / 550,
        unit: 'rad',
      }),
      checkResult('a.1', {
        verdict: 'skipped',
        skipReason: '该层顶部没有结点',
      }),
    ]),
  )
  workbench.open(beamDocument())
  const run = await workbench.run()

  const results = workbench.runChecks()

  assert.equal(results.length, 2)
  for (const result of results) {
    assert.equal(
      result.inputs['inputHash'],
      run.inputHash,
      '每条判据都要绑定到具体那一次求解（模型一变即失效）',
    )
    assert.equal(result.inputs['limit'], 1 / 550, 'spec 自己的输入不能被覆盖掉')
    assert.equal(result.codeVersion, 'v1')
  }
  assert.equal(results[0]?.demand, 1 / 600)
  assert.equal(results[1]?.skipReason, '该层顶部没有结点')
})

test('runChecks 在进入验算时临时合成组合，不写回主结果', async () => {
  const { workbench, solvers, checks } = createHarness()
  solvers.register(fakeSolver({ solve: async () => twoCaseResult() }))
  let seen: SolveResult | undefined
  checks.register(
    checkSpec('a.1', (ctx) => {
      seen = ctx.result
      return [checkResult('a.1', { caseName: '基本组合' })]
    }),
  )
  workbench.open(loadedDocument())
  const run = await workbench.run()

  const results = workbench.runChecks()
  assert.ok(seen !== undefined, '验算应拿到 SolveResult')
  assert.deepEqual(
    Object.keys(seen!.combinations).sort(),
    ['基本组合', '恒载组合'],
    '验算入口应按需合成当前全部组合',
  )
  assert.deepEqual(Object.keys(run.result.combinations), [], '求解结果仍只含工况')
  assert.deepEqual(
    Object.keys(workbench.result()?.result.combinations ?? {}),
    [],
    '验算的临时物化不得写回主结果',
  )
  assert.equal(results[0]?.checkId, 'a.1')
})

test('checkIds 过滤按注册顺序输出，与清单顺序无关', async () => {
  const { workbench, solvers, checks } = createHarness()
  solvers.register(fakeSolver())
  checks.register(checkSpec('b.2', () => [checkResult('b.2')]))
  checks.register(checkSpec('a.1', () => [checkResult('a.1')]))
  checks.register(checkSpec('c.3', () => [checkResult('c.3')]))
  workbench.open(beamDocument())
  await workbench.run()

  assert.deepEqual(
    workbench.runChecks({ checkIds: ['a.1', 'b.2'] }).map((result) => result.checkId),
    ['b.2', 'a.1'],
    '过滤不改变条文顺序：计算书条目顺序不能随查询顺序漂移',
  )
  assert.deepEqual(workbench.runChecks({ checkIds: ['c.3'] }).map((r) => r.checkId), ['c.3'])
})

test('checkIds 有未登记 id 时显式失败，并列出已登记的条文', async () => {
  const { workbench, solvers, checks } = createHarness()
  solvers.register(fakeSolver())
  checks.register(checkSpec('a.1', () => [checkResult('a.1')]))
  workbench.open(beamDocument())
  await workbench.run()

  assert.throws(() => workbench.runChecks({ checkIds: ['a.1', 'a.2'] }), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /未登记的验算 id："a\.2"/)
    assert.match(error.message, /已登记的验算：a\.1/)
    return true
  })
})

test('checkIds 给空数组表示一条都不跑（不解释成跑全部）', async () => {
  const { workbench, solvers, checks } = createHarness()
  solvers.register(fakeSolver())
  checks.register(checkSpec('a.1', () => [checkResult('a.1')]))
  workbench.open(beamDocument())
  await workbench.run()

  assert.deepEqual(workbench.runChecks({ checkIds: [] }), [])
})

test('runChecks 把已登记指标按 id 交给 spec，同一 id 只算一次', async () => {
  const { workbench, solvers, checks, metrics } = createHarness()
  solvers.register(fakeSolver())
  checks.register(
    checkSpec('a.1', (ctx) => [
      checkResult('a.1', {
        demand: firstMetricValue(ctx.metric('storey.drift-ratio'))?.value ?? 0,
      }),
    ]),
  )
  checks.register(
    checkSpec('b.2', (ctx) => [
      checkResult('b.2', {
        demand: firstMetricValue(ctx.metric('storey.drift-ratio'))?.value ?? 0,
      }),
    ]),
  )

  let computes = 0
  metrics.register({
    id: 'storey.drift-ratio',
    label: '层间位移角',
    compute(doc, model, result) {
      computes += 1
      // 断言编排层交进来的是"同一次求解"的三件套，而不是随便一个模型。
      assert.equal(doc.name, '悬臂梁')
      assert.ok(model.nodes.length > 0)
      assert.equal(result.provenance.solverId, 'fake')
      return [
        { kind: 'value', target: { kind: 'group', id: 1 }, caseName: '恒载', value: 1 / 600 },
      ]
    },
  })

  workbench.open(beamDocument())
  await workbench.run()

  const results = workbench.runChecks()
  assert.equal(computes, 1, '两条条文依赖同一个指标时不该重复计算')
  assert.deepEqual(results.map((result) => result.demand), [1 / 600, 1 / 600])
})

test('未登记的指标给空数组，由 spec 自己写成 skipped（编排层不代造原因）', async () => {
  const { workbench, solvers, checks } = createHarness()
  solvers.register(fakeSolver())
  checks.register(
    checkSpec(
      'a.1',
      (ctx) => [
        ctx.metric('storey.drift-ratio').length === 0
          ? checkResult('a.1', {
              verdict: 'skipped',
              skipReason: '缺少指标提供者 storey.drift-ratio，请装配 bio-plugin-struct-multistory',
            })
          : checkResult('a.1'),
      ],
      { requiresMetrics: ['storey.drift-ratio'] },
    ),
  )
  workbench.open(beamDocument())
  await workbench.run()

  const [only] = workbench.runChecks()
  assert.equal(only?.verdict, 'skipped')
  assert.match(only?.skipReason ?? '', /bio-plugin-struct-multistory/)
})

test('runChecks 把派生的 memberToElements 填进 ctx.memberElements（顺序 i→j）', async () => {
  const { workbench, solvers, checks } = createHarness()
  solvers.register(fakeSolver())
  let received: CheckContext | undefined
  checks.register(
    checkSpec('a.1', (ctx) => {
      received = ctx
      return [checkResult('a.1')]
    }),
  )
  workbench.open(
    beamDocument({
      members: [
        {
          id: 1,
          kind: 'frame',
          name: 'B1',
          sectionId: SECTION_ID,
          points: [
            [0, 0, 0],
            [6, 0, 0],
          ],
          segments: 3,
        },
      ],
    }),
  )
  await workbench.run()
  workbench.runChecks()

  assert.ok(received !== undefined, 'spec 必须被调用')
  const ctx = received
  const mapping = ctx.memberElements
  assert.ok(mapping !== undefined, '真实装配下必须传入派生映射（否则多段判据只能显式跳过）')
  const elementIds = mapping.get(1)
  assert.ok(elementIds !== undefined, '构件 1 必须出现在映射里')
  assert.equal(elementIds.length, 3, 'segments=3 → 派生 3 个单元')
  const startXs = elementIds.map((elementId) => {
    const element = ctx.model.elements.find((candidate) => candidate.id === elementId)
    assert.ok(element, `memberElements 指向的单元 ${elementId} 必须在 model.elements 里`)
    const node = ctx.model.nodes.find((candidate) => candidate.id === element.nodes[0])
    assert.ok(node, `单元 ${elementId} 的起点结点必须有坐标`)
    return node.coords[0]
  })
  assert.deepEqual(startXs, [0, 2, 4], '顺序必须是沿杆长 i→j（不能倒序或按 id 碰运气）')
})

test('未打开文档时 runChecks / checkSpecs 都给出可操作错误或空清单', () => {
  const { workbench } = createHarness()
  assert.throws(() => workbench.runChecks(), /还没有打开文档/)
  // 注册表归装配根，不依赖是否打开了文档：列出已装条文是纯查询。
  assert.deepEqual(workbench.checkSpecs(), [])
})

/* ───────────── 测试夹具：v3 分析设置 → v4 工况 ───────────── */

/**
 * 测试夹具仍在用 v3 的"模型级分析设置"描述"要哪种分析"。v4 里分析类型是
 * **工况**属性，这个 helper 把测试的配置形状转成 v4 工况——它不是生产投影
 * （生产派生只读文档里的 `loadCases`），只是让既有夹具配置保持可读。
 */
interface LegacyAnalysisConfig {
  readonly type?: string
  readonly modal?: { readonly numModes?: number }
  readonly buckling?: { readonly numModes?: number; readonly referenceCase?: string }
  readonly timeHistory?: { readonly dt?: number; readonly steps?: number }
  readonly responseSpectrum?: {
    readonly method?: string
    readonly dampingRatio?: number
    readonly directions?: readonly {
      readonly spectrum?: {
        readonly points?: readonly { readonly period: number; readonly value: number }[]
        readonly interpolation?: string
        readonly kind?: string
      }
    }[]
  }
}

function withLegacyAnalysis(
  document: ProjectDocumentV8,
  config: LegacyAnalysisConfig,
): ProjectDocumentV8 {
  const baseConfig: ProjectDocumentV8['analysisConfig'] = {
    discretization: document.analysisConfig.discretization,
    assumptions: document.analysisConfig.assumptions,
  }
  const type = config.type ?? 'linear'
  const firstCaseName = document.loadCases[0]?.name

  const appendCase = (loadCase: ProjectDocumentV8['loadCases'][number]): ProjectDocumentV8 => ({
    ...document,
    analysisConfig: baseConfig,
    loadCases: [...document.loadCases, loadCase],
  })

  switch (type) {
    case 'linear':
      return { ...document, analysisConfig: baseConfig }
    case 'modal':
      return appendCase({
        name: '模态',
        type: 'modal',
        spec: {
          type: 'modal',
          numModes: config.modal?.numModes ?? 10,
          massSource: 'dead',
          method: 'eigen',
        },
      })
    case 'buckling':
      return appendCase({
        name: '屈曲',
        type: 'buckling',
        spec: {
          type: 'buckling',
          numModes: config.buckling?.numModes ?? 10,
          referenceCase: config.buckling?.referenceCase ?? firstCaseName ?? '恒载',
        },
      })
    case 'response-spectrum': {
      const spectrumConfig = config.responseSpectrum
      const direction = spectrumConfig?.directions?.[0]?.spectrum
      const method = spectrumConfig?.method ?? 'SRSS'
      const damping = spectrumConfig?.dampingRatio ?? 0.05
      // v7 只接受命名谱引用：夹具把点列提升成 `responseSpectra` 定义，工况按 id 引用。
      // 迁移层删除后，内联 `spec.spectrum` 会被 v7 校验器显式拒绝。
      const spectrumId = document.nextId ?? 100
      const namedSpectrum = {
        id: spectrumId,
        name: '测试反应谱',
        points: direction?.points ?? [],
        damping,
        unit: direction?.kind === 'displacement' ? ('m' as const) : ('m/s²' as const),
        ...(direction?.interpolation === 'log-log'
          ? { interpolation: 'log-log' as const }
          : {}),
      }
      return {
        ...document,
        nextId: spectrumId + 1,
        responseSpectra: [...(document.responseSpectra ?? []), namedSpectrum],
        analysisConfig: baseConfig,
        loadCases: [
          ...document.loadCases,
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
              combination: method === 'CQC' ? 'cqc' : method === 'ABS' ? 'abs' : 'srss',
              damping,
              spectrumId,
            },
          },
        ],
      }
    }
    case 'nonlinear-static':
    case 'arc-length':
    case 'p-delta': {
      const solution =
        type === 'arc-length' ? 'arc-length' : type === 'p-delta' ? 'p-delta' : 'standard'
      return {
        ...document,
        analysisConfig: baseConfig,
        // 非线性 / 弧长 / P-Δ 不能被 linear-add 组合引用（校验 error）；
        // 夹具里的组合只用于验证 skippedCombinations，改成 envelope 即可。
        loadCombinations: document.loadCombinations.map((combination) => ({
          ...combination,
          kind: 'envelope' as const,
        })),
        loadCases: document.loadCases.map((loadCase) => ({
          name: loadCase.name,
          type: 'nonlinear-static' as const,
          ...(loadCase.loads === undefined ? {} : { loads: loadCase.loads }),
          spec: {
            type: 'nonlinear-static' as const,
            numSteps: 10,
            tolerance: 1e-6,
            maxIterations: 20,
            loadApplication: 'full' as const,
            ...(solution === 'standard' ? {} : { solution }),
          },
        })),
      }
    }
    case 'time-history': {
      const settings = config.timeHistory ?? { dt: 0.01, steps: 100 }
      // 保留第一条工况的名字（组合仍按名字引用它），把它换成时程工况；
      // 其余工况原样保留——与 v3 夹具"一条时程 + 一条线性"的形状一致。
      const [first, ...rest] = document.loadCases
      if (first === undefined) throw new Error('时程夹具需要至少一条工况')
      return {
        ...document,
        analysisConfig: baseConfig,
        loadCombinations: document.loadCombinations.map((combination) => ({
          ...combination,
          kind: 'envelope' as const,
        })),
        loadCases: [
          {
            name: first.name,
            type: 'time-history',
            spec: {
              type: 'time-history',
              linearity: 'linear',
              method: 'direct',
              dt: settings.dt ?? 0.01,
              steps: settings.steps ?? 100,
              loads: [
                { target: { member: 1, end: 'j' }, dof: 2, kind: 'const', a: -30_000 },
              ],
            },
          },
          ...rest,
        ],
      }
    }
    default:
      return { ...document, analysisConfig: baseConfig }
  }
}

/* ────────────────────── 模态 / 屈曲编排（T-modal） ────────────────────── */

const MODAL_ANALYSIS_CONFIG = {
  type: 'modal',
  discretization: {},
  assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
}

/** 模态结果替身：模态/屈曲是整体分析，cases 为空。 */
function modalResult(solverId: string): SolveResult {
  return legacyResult({
    cases: {},
    modal: {
      frequencies: [1.25, 5, 11.25],
      eigenvalues: [1.25, 5, 11.25].map((frequency) => (2 * Math.PI * frequency) ** 2),
      modes: [new Float64Array([1, 0, 0]), new Float64Array([0, 1, 0]), new Float64Array([0, 0, 1])],
      converged: true,
    },
    provenance: {
      solverId,
      solverVersion: '9.9.9-test',
      inputHash: 'modal-input',
      elementTypes: ['frame3d'],
      timestamp: new Date(0).toISOString(),
    },
  })
}

function bucklingResult(solverId: string): SolveResult {
  return legacyResult({
    cases: {},
    buckling: {
      factors: [12.5, 40],
      modes: [new Float64Array([1, 0, 0]), new Float64Array([0, 1, 0])],
    },
    provenance: {
      solverId,
      solverVersion: '9.9.9-test',
      inputHash: 'buckling-input',
      elementTypes: ['frame3d'],
      timestamp: new Date(0).toISOString(),
    },
  })
}

test('run：modal 模型走同一条管线，返回模态结果、cases 为空、analysisType=modal', async () => {
  const { workbench, solvers } = createHarness()
  const solver = fakeSolver({
    solverId: 'modal-solver',
    supportedAnalysisTypes: ['linear', 'modal'],
    solve: async () => modalResult('modal-solver'),
  })
  solvers.register(solver)
  workbench.open(withLegacyAnalysis(beamDocument(), MODAL_ANALYSIS_CONFIG))

  const run = await workbench.run()

  assert.equal(run.analysisType, 'modal')
  assert.deepEqual(staticCases(run.result), [], '模态不按工况叠加（没有静力位移场）')
  assert.ok(outcomeOf(run.result, 'modal', '应缓存模态结果').modal, '应缓存模态结果')
  assert.deepEqual([...outcomeOf(run.result, 'modal', '应缓存模态结果').modal.frequencies], [1.25, 5, 11.25])
  assert.equal(firstOutcomeOfKind(run.result, 'buckling'), undefined)
  // 派生出的 IR 必须带分析类型：否则 linear → modal 的输入哈希不变，旧结果不会过期。
  assert.equal(primaryAnalysisTypeOf(solver.calls[0]!.model), 'modal')
})

test('run：只支持 linear 的求解器遇到 modal 模型显式失败（no-solver，消息含 modal）', async () => {
  const { workbench, solvers } = createHarness()
  solvers.register(fakeSolver({ solverId: 'static-only', supportedTypes: ['frame3d'] }))
  workbench.open(withLegacyAnalysis(beamDocument(), MODAL_ANALYSIS_CONFIG))

  await assert.rejects(workbench.run(), (error: unknown) => {
    assert.match(String(error), /no-solver/)
    assert.match(String(error), /modal/)
    return true
  })
})

test('run：rigidDiaphragm=true（非阶段）求解摘要带出未实现假定 warning', async () => {
  const { workbench, solvers } = createHarness()
  solvers.register(fakeSolver({ solverId: 'static-solver' }))
  const document = beamDocument()
  workbench.open({
    ...document,
    analysisConfig: {
      ...document.analysisConfig,
      assumptions: { ...document.analysisConfig.assumptions, rigidDiaphragm: true },
    },
  })

  const run = await workbench.run()

  assert.ok(
    run.warnings?.some((warning) => warning.includes('rigidDiaphragm')),
    `求解摘要必须提示刚性楼板假定未实现：${JSON.stringify(run.warnings)}`,
  )
  assert.ok(
    run.warnings?.some((warning) => warning.includes('非刚性楼板')),
    '必须说明结果实际按非刚性楼板计算',
  )
})

test('run：只解某条工况时，请求的工况必须存在且类型与主导分析类型一致', async () => {
  // ADR-0024 之后分析类型在**工况**上："运行某一条模态工况"是合法请求
  // （编排层只跑它）。保留的只有这条可操作校验：请求的工况必须存在、且
  // 不能拿一条线性工况去顶一个模态分析。
  const { workbench, solvers } = createHarness()
  const solver = fakeSolver({
    solverId: 'modal-solver',
    supportedAnalysisTypes: ['linear', 'modal'],
    solve: async () => modalResult('modal-solver'),
  })
  solvers.register(solver)
  workbench.open(withLegacyAnalysis(beamDocument(), MODAL_ANALYSIS_CONFIG))

  // 该夹具里只有一条「模态」工况：请求别的名字 → 可操作的"不存在"错误。
  await assert.rejects(workbench.run({ caseName: '不存在的工况' }), /不存在，无法只解该工况/)
  assert.equal(solver.calls.length, 0, '校验必须在调用求解器之前拒绝')
})

/** 反应谱文档的分析设置：谱由用户/规范插件给数据（平台不内置规范谱）。 */
const RESPONSE_SPECTRUM_ANALYSIS_CONFIG = {
  type: 'response-spectrum',
  discretization: {},
  assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
  responseSpectrum: {
    method: 'SRSS',
    directions: [
      {
        dir: 0,
        spectrum: {
          points: [
            { period: 0.1, value: 2 },
            { period: 2, value: 0.5 },
          ],
          interpolation: 'linear',
          kind: 'acceleration',
        },
      },
    ],
  },
}

/** 反应谱结果替身：cases 为空，结果在 responseSpectrum。 */
function spectrumResult(
  solverId: string,
  warnings: readonly string[] = [],
): SolveResult {
  return legacyResult({
    cases: {},
    responseSpectrum: {
      method: 'SRSS',
      dampingRatio: 0.05,
      modesUsed: 3,
      massRatioByDir: [0.95, 0.91, 0.2],
      targetMassRatio: 0.9,
      periodRange: { min: 0.1, max: 1.2 },
      byDirection: [
        {
          dir: 0,
          factor: 1,
          modesUsed: 3,
          massRatio: 0.95,
          spectrumMax: 2,
          modalResponses: [0.01, 0.004, 0.002],
          combinedScalar: 0.011,
          combos: Float64Array.from([0.011, 0, 0]),
          maxDisplacement: 0.011,
          amplitude: { omissions: [] },
        },
      ],
      directionalFactors: [{ dir: 0, factor: 1 }],
      combined: Float64Array.from([0.011, 0, 0]),
      warnings,
      amplitude: { omissions: [] },
    },
    provenance: {
      solverId,
      solverVersion: '9.9.9-test',
      inputHash: 'spectrum-input',
      elementTypes: ['frame3d'],
      timestamp: new Date(0).toISOString(),
    },
  })
}

test('run：response-spectrum 不再先摘掉组合（ADR-0075）；混合静力+RSA 也交给求解器', async () => {
  const { workbench, solvers } = createHarness()
  const solver = fakeSolver({
    solverId: 'spectrum-solver',
    supportedAnalysisTypes: ['linear', 'response-spectrum'],
    solve: async () => spectrumResult('spectrum-solver'),
  })
  solvers.register(solver)
  // loadedDocument 的 type 是 linear；用同内容文档替换分析设置（文档不可变，不能打开后改）。
  workbench.open(withLegacyAnalysis(loadedDocument(), RESPONSE_SPECTRUM_ANALYSIS_CONFIG))

  const run = await workbench.run()

  assert.equal(run.analysisType, 'response-spectrum')
  assert.deepEqual(staticCases(run.result), [], '反应谱不按工况叠加（没有静力位移场）')
  assert.ok(outcomeOf(run.result, 'response-spectrum', '应缓存反应谱结果').responseSpectrum, '应缓存反应谱结果')
  assert.deepEqual(
    [...outcomeOf(run.result, 'response-spectrum', '应缓存反应谱结果').responseSpectrum.massRatioByDir],
    [0.95, 0.91, 0.2],
  )
  // ADR-0075：RSA 可以参与 linear-add；反应谱不再是"不按组合叠加"的特例，
  // 组合必须原样交给求解器（由编排层按 kind 处理 / 拒绝），不能在 workbench
  // 先摘掉。该文档本身是混合静力+RSA（恒载/风载 + 模态 + 反应谱）。
  const passed = solver.calls[0]!.model
  assert.deepEqual(
    passed.combinations?.map((combination) => combination.name),
    ['基本组合', '恒载组合'],
    '组合必须交给求解器，不能被 NON_STACKING 特例提前摘掉',
  )
  assert.equal(run.skippedCombinations, undefined, '没有组合被 workbench 提前跳过')
  assert.ok(
    passed.cases?.some((loadCase) => loadCase.type === 'linear-static'),
    '混合模型里的静力工况也应一并交给求解器',
  )
  assert.equal(primaryAnalysisTypeOf(passed), 'response-spectrum')
})

test('run：反应谱的求解器警告原样带进 AnalysisRun.warnings（阶数不够不报错）', async () => {
  const { workbench, solvers } = createHarness()
  const warning =
    '方向 Y 用 3 阶的累计质量参与比 0.8800 < 目标 0.9000：结果可能明显偏小'
  const solver = fakeSolver({
    solverId: 'spectrum-solver',
    supportedAnalysisTypes: ['linear', 'response-spectrum'],
    solve: async () => spectrumResult('spectrum-solver', [warning]),
  })
  solvers.register(solver)
  workbench.open(withLegacyAnalysis(loadedDocument(), RESPONSE_SPECTRUM_ANALYSIS_CONFIG))

  const run = await workbench.run()

  assert.deepEqual(run.warnings, [warning], '结果仍要返回；警告必须随摘要带出')
  assert.ok(outcomeOf(run.result, 'response-spectrum', '应缓存反应谱结果').responseSpectrum, '警告不阻止缓存结果')
})

test('run：求解器没给参与比警告时，编排层自己核对累计参与比并补 warning', async () => {
  const { workbench, solvers } = createHarness()
  // 结果是"已经算完但阶数不够"：没有 warnings，但 byDirection.massRatio 低于目标。
  const result = spectrumResult('spectrum-solver')
  const spectrum = outcomeOf(result, 'response-spectrum', '替身应带反应谱结果').responseSpectrum
  const low = {
    ...spectrum,
    byDirection: [{ ...spectrum.byDirection[0]!, massRatio: 0.72 }],
  }
  const solver = fakeSolver({
    solverId: 'spectrum-solver',
    supportedAnalysisTypes: ['linear', 'response-spectrum'],
    solve: async () =>
      legacyResult({ responseSpectrum: low, provenance: result.provenance }),
  })
  solvers.register(solver)
  workbench.open(withLegacyAnalysis(loadedDocument(), RESPONSE_SPECTRUM_ANALYSIS_CONFIG))

  const run = await workbench.run()

  assert.equal(run.warnings?.length, 1, '编排层必须自己补一条警告，而不是静默返回')
  assert.match(run.warnings![0]!, /累计质量参与比未达目标/)
  assert.match(run.warnings![0]!, /X 向 0\.72/)
  assert.ok(outcomeOf(run.result, 'response-spectrum', '应缓存反应谱结果').responseSpectrum, '阶数不够是精度问题：结果仍要返回')
})

test('run：response-spectrum 但求解器没返回 responseSpectrum 字段 → 显式失败', async () => {
  const { workbench, solvers } = createHarness()
  const solver = fakeSolver({
    solverId: 'spectrum-solver',
    supportedAnalysisTypes: ['linear', 'response-spectrum'],
    solve: async () => fakeResult('spectrum-solver'),
  })
  solvers.register(solver)
  workbench.open(withLegacyAnalysis(loadedDocument(), RESPONSE_SPECTRUM_ANALYSIS_CONFIG))

  await assert.rejects(workbench.run(), /没有返回 responseSpectrum/)
})

test('run：response-spectrum 传 caseName 显式失败（谱与荷载工况无关）', async () => {
  const { workbench, solvers } = createHarness()
  const solver = fakeSolver({
    solverId: 'spectrum-solver',
    supportedAnalysisTypes: ['linear', 'response-spectrum'],
    solve: async () => spectrumResult('spectrum-solver'),
  })
  solvers.register(solver)
  workbench.open(withLegacyAnalysis(loadedDocument(), RESPONSE_SPECTRUM_ANALYSIS_CONFIG))

  await assert.rejects(workbench.run({ caseName: '不存在的工况' }), /不存在，无法只解该工况/)
  assert.equal(solver.calls.length, 0, '校验必须在调用求解器之前拒绝')
})

test('run：buckling 的 caseName 作为参考工况，其余工况被过滤且组合如实报告跳过', async () => {
  const { workbench, solvers } = createHarness()
  const solver = fakeSolver({
    solverId: 'buckling-solver',
    supportedAnalysisTypes: ['linear', 'buckling'],
    solve: async () => bucklingResult('buckling-solver'),
  })
  solvers.register(solver)
  workbench.open(
    withLegacyAnalysis(loadedDocument(), { ...MODAL_ANALYSIS_CONFIG, type: 'buckling' }),
  )

  const run = await workbench.run({ caseName: '恒载' })

  assert.equal(run.analysisType, 'buckling')
  assert.deepEqual(staticCases(run.result), [], '屈曲不按工况叠加（没有静力位移场）')
  assert.deepEqual([...outcomeOf(run.result, 'buckling', '应缓存屈曲结果').buckling!.factors], [12.5, 40])
  assert.equal(run.caseName, '恒载')
  // v4 的工况表不裁剪（前置工况随模型一起交给求解层）；"屈曲参考哪条静力工况"
  // 由 `options.caseName` 表达。屈曲**不按组合叠加**，所以组合一条都不交给求解器
  // ——包括只引用参考工况的「恒载组合」，它同样不会被计算。
  const passed = solver.calls[0]!.model
  assert.equal(solver.calls[0]?.options?.caseName, '恒载', '参考工况由 options.caseName 表达')
  assert.ok(
    passed.cases?.some((loadCase) => loadCase.type === 'buckling'),
    '屈曲工况本身必须随模型交给求解层',
  )
  assert.deepEqual(passed.combinations, [])
  // v4 的派生不再按参考工况裁剪 `cases`：IR 里所有组合都在，屈曲**一条都不叠加**，
  // 所以两条组合都要如实报告"被跳过"（少报一条 = 结果缺项没有解释）。
  assert.deepEqual(run.skippedCombinations?.map((item) => item.name), ['基本组合', '恒载组合'])
  for (const skipped of run.skippedCombinations ?? []) {
    assert.match(skipped.reason, /不按荷载组合叠加/)
  }
})

/* ────────────────────── 时程分析编排（T-timehistory） ────────────────────── */

const TIME_HISTORY_ANALYSIS_CONFIG = {
  type: 'time-history',
  discretization: {},
  assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
  // 时程分析必须由文档显式给出积分参数（派生不再有代码里的权宜缺省）。
  timeHistory: { dt: 0.01, steps: 100 },
}

/**
 * 时程文档：类型 + 积分参数 + 一条带 `timeSeries` 的工况。
 *
 * 文档校验要求 time-history 必须给出 `timeHistory` 参数、且至少一条工况带
 * `timeSeries`；workbench 是**严格打开**（有 error 就抛），所以夹具必须满足契约。
 * 恒载工况同时保留 patterns 只是让"静态部分被忽略"这条 warning 有来源。
 */
function timeHistoryDocument(): ProjectDocumentV8 {
  return withLegacyAnalysis(loadedDocument(), TIME_HISTORY_ANALYSIS_CONFIG)
}

/** 时程结果替身：时程不按工况叠加，cases 为空。 */
function timeHistoryResult(solverId: string): SolveResult {
  return legacyResult({
    cases: {},
    timeHistory: {
      dt: 0.01,
      steps: 2,
      times: [0, 0.01, 0.02],
      displacements: [
        new Float64Array(12),
        Float64Array.from({ length: 12 }, (_, index) => (index === 8 ? -0.003 : 0)),
        Float64Array.from({ length: 12 }, (_, index) => (index === 8 ? 0.001 : 0)),
      ],
      peak: Array.from({ length: 12 }, (_, dof) => ({
        dof,
        value: dof === 8 ? -0.003 : 0,
        time: dof === 8 ? 0.01 : 0,
      })),
    },
    provenance: {
      solverId,
      solverVersion: '9.9.9-test',
      inputHash: 'time-history-input',
      elementTypes: ['frame3d'],
      timestamp: new Date(0).toISOString(),
    },
  })
}

test('run：time-history 模型走同一条管线，返回时程结果、cases 为空、analysisType=time-history', async () => {
  const { workbench, solvers } = createHarness()
  const solver = fakeSolver({
    solverId: 'time-history-solver',
    supportedAnalysisTypes: ['linear', 'time-history'],
    solve: async () => timeHistoryResult('time-history-solver'),
  })
  solvers.register(solver)
  workbench.open(timeHistoryDocument())

  const run = await workbench.run()

  assert.equal(run.analysisType, 'time-history')
  assert.deepEqual(staticCases(run.result), [], '时程不按工况叠加（没有静力位移场）')
  assert.ok(outcomeOf(run.result, 'time-history', '应缓存时程结果').timeHistory, '应缓存时程结果')
  assert.equal(outcomeOf(run.result, 'time-history', '应缓存时程结果').timeHistory.dt, 0.01)
  assert.equal(outcomeOf(run.result, 'time-history', '应缓存时程结果').timeHistory.steps, 2)
  assert.equal(outcomeOf(run.result, 'time-history', '应缓存时程结果').timeHistory.peak[8]!.value, -0.003)
  assert.equal(firstOutcomeOfKind(run.result, 'modal'), undefined)
  assert.equal(firstOutcomeOfKind(run.result, 'buckling'), undefined)

  // 派生出的 IR 必须带分析类型与积分参数：否则 linear → time-history 的输入哈希
  // 可能不变，旧结果不会被判为过期（静默降级）。
  const passed = solver.calls[0]!.model
  assert.equal(primaryAnalysisTypeOf(passed), 'time-history')
  assert.deepEqual(analysisOptionsOf(passed.cases![0]!), {
    timeHistory: { dt: 0.01, steps: 100 },
  })
})

test('run：time-history 传 caseName 只把该工况交给求解器，组合如实报告跳过', async () => {
  const { workbench, solvers } = createHarness()
  const solver = fakeSolver({
    solverId: 'time-history-solver',
    supportedAnalysisTypes: ['linear', 'time-history'],
    solve: async () => timeHistoryResult('time-history-solver'),
  })
  solvers.register(solver)
  workbench.open(timeHistoryDocument())

  const run = await workbench.run({ caseName: '恒载' })

  assert.equal(run.analysisType, 'time-history')
  assert.equal(run.caseName, '恒载')
  assert.deepEqual(staticCases(run.result), [])
  // 时程不按组合叠加：组合一条都不交给求解器；两条组合都必须如实报告跳过
  //（包括只引用被解工况的那条——时程同样不会计算组合）。
  const passed = solver.calls[0]!.model
  assert.equal(solver.calls[0]?.options?.caseName, '恒载', '只解哪条工况由 options.caseName 表达')
  assert.ok(
    passed.cases?.some((loadCase) => loadCase.type === 'time-history'),
    '时程工况本身必须随模型交给求解层（前置 / 选哪条由 options 表达）',
  )
  assert.deepEqual(passed.combinations, [])
  assert.deepEqual(run.skippedCombinations?.map((item) => item.name), ['基本组合', '恒载组合'])
  for (const skipped of run.skippedCombinations ?? []) {
    assert.match(skipped.reason, /不按荷载组合叠加/)
  }
})

test('run：只支持 linear 的求解器遇到 time-history 模型显式失败（no-solver，消息含分析类型）', async () => {
  const { workbench, solvers } = createHarness()
  solvers.register(fakeSolver({ solverId: 'static-only', supportedTypes: ['frame3d'] }))
  workbench.open(timeHistoryDocument())

  await assert.rejects(workbench.run(), (error: unknown) => {
    assert.match(String(error), /no-solver/)
    assert.match(String(error), /time-history/)
    return true
  })
})

/* ──────────────── 几何非线性静力编排（nonlinear-static） ──────────────── */

const NONLINEAR_ANALYSIS_CONFIG = {
  type: 'nonlinear-static',
  discretization: {},
  assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
}

/**
 * 一份能通过非线性 IR 校验的文档：**一条工况、只有结点集中力**。
 *
 * 不能用 `loadedDocument()`：它的 line load 会派生成 `elementLoads`、
 * 且有两个工况——两者都是 nonlinear-static 的 error 级问题（内核共旋单元
 * 不支持 udl、非线性一次只跑一条工况），会在到达求解器之前就被拦下。
 */
function nonlinearDocument(): ProjectDocumentV8 {
  return withLegacyAnalysis(
    beamDocument({
      nextId: 6,
      patterns: [
        {
          id: 5,
          name: '端部力',
          kind: 'dead',
          loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: -1000 } }],
        },
      ],
      loadCases: [
        {
          name: '端部力',
          type: 'linear-static',
          loads: [{ pattern: '端部力', factor: 1 }],
          spec: { type: 'linear-static' },
        },
      ],
      loadCombinations: [],
    }),
    NONLINEAR_ANALYSIS_CONFIG,
  )
}

/**
 * 同一份非线性文档，但带**两条**荷载组合。
 *
 * 组合只是文档里的正常内容：非线性静力不按组合叠加，所以它们既不能交给
 * 求解器算出一个"看起来有组合"的结果，也不能静默消失——必须出现在
 * `AnalysisRun.skippedCombinations` 里。
 */
function nonlinearDocumentWithCombinations(): ProjectDocumentV8 {
  return {
    ...nonlinearDocument(),
    nextId: 8,
    loadCombinations: [
      { name: '基本组合', kind: 'envelope', factors: { '端部力': 1.2 } },
      { name: '标准组合', kind: 'envelope', factors: { '端部力': 1.0 } },
    ],
  }
}

/** 非线性结果替身：一条参考工况 + 增量/收敛信息（可带稳定性诊断）。 */
function nonlinearResult(
  solverId: string,
  overrides: {
    readonly converged?: boolean
    readonly iterations?: number
    readonly lastResidual?: number
    readonly snapThroughSuspected?: boolean
    readonly instabilityDetected?: boolean
    readonly negativePivots?: readonly number[]
    readonly instabilityWarning?: string
    /** true = 模拟稳定性诊断之前的旧内核：四个稳定性字段全缺。 */
    readonly legacyKernel?: boolean
    /** true = 模拟"只给了部分诊断"的内核：有 snapThroughSuspected，缺 instabilityDetected。 */
    readonly partialStability?: boolean
  } = {},
): SolveResult {
  const converged = overrides.converged ?? true
  const iterations = overrides.iterations ?? 42
  const lastResidual = overrides.lastResidual ?? 1e-9
  const stepIterations = Array.from({ length: 10 }, () => 4)
  const residualHistory = Array.from({ length: 10 }, (_, step) =>
    step === 9 ? [1e-1, 1e-4, lastResidual] : [1e-1, 1e-6],
  )
  const stability =
    overrides.legacyKernel === true
      ? {}
      : {
          negativePivots:
            overrides.negativePivots ?? Array.from({ length: 10 }, () => 0),
          // partialStability 时故意**不给** instabilityDetected：模拟内核只提供
          // 部分稳定性诊断（snapThroughSuspected 有、instabilityDetected 缺）。
          ...(overrides.partialStability === true
            ? {}
            : { instabilityDetected: overrides.instabilityDetected ?? false }),
          snapThroughSuspected: overrides.snapThroughSuspected ?? false,
          ...(overrides.instabilityWarning === undefined
            ? {}
            : { instabilityWarning: overrides.instabilityWarning }),
        }
  return legacyResult({
    cases: {
      端部力: {
        displacements: Float64Array.from({ length: 12 }, (_, index) => (index === 8 ? -0.05 : 0)),
      },
    },
    nonlinear: {
      // 请求 10 步、内核实际完成 10 步；每步 4 次迭代（总数是替身编的，只验证映射）。
      loadSteps: 10,
      iterations,
      converged,
      loadFactor: converged ? 1 : 0.6,
      residualHistory,
      stepIterations,
      displacements: Float64Array.from({ length: 12 }, (_, index) => (index === 8 ? -0.05 : 0)),
      reactions: new Float64Array(12),
      ...stability,
    },
    provenance: {
      solverId,
      solverVersion: '9.9.9-test',
      inputHash: 'nonlinear-input',
      elementTypes: ['frame3d-corotational'],
      timestamp: new Date(0).toISOString(),
    },
  })
}

test('run：nonlinear-static 走同一条管线，返回 nonlinear、cases 只有一条参考工况', async () => {
  const { workbench, solvers, resultChanged } = createHarness()
  const solver = fakeSolver({
    solverId: 'nonlinear-solver',
    supportedTypes: ['frame3d-corotational'],
    supportedAnalysisTypes: ['linear', 'nonlinear-static'],
    solve: async () => nonlinearResult('nonlinear-solver'),
  })
  solvers.register(solver)
  workbench.open(nonlinearDocument())

  const run = await workbench.run()

  assert.equal(run.analysisType, 'nonlinear-static')
  assert.ok(outcomeOf(run.result, 'nonlinear', '应缓存非线性结果').nonlinear, '应缓存非线性结果')
  assert.equal(outcomeOf(run.result, 'nonlinear', '应缓存非线性结果').nonlinear.converged, true)
  assert.equal(outcomeOf(run.result, 'nonlinear', '应缓存非线性结果').nonlinear.loadFactor, 1)
  assert.equal(outcomeOf(run.result, 'nonlinear', '应缓存非线性结果').nonlinear.iterations, 42)
  assert.deepEqual(
    Object.keys(run.result.cases),
    ['端部力'],
    '非线性不按工况叠加，只保留一条参考工况',
  )
  assert.equal(firstOutcomeOfKind(run.result, 'modal'), undefined)
  assert.equal(firstOutcomeOfKind(run.result, 'buckling'), undefined)
  assert.equal(firstOutcomeOfKind(run.result, 'time-history'), undefined)
  assert.equal(resultChanged.length, 1, '成功求解后应发一次 result-changed')
  assert.equal(run.warnings, undefined, '稳定路径不应凭空产生警告（缺省 ≠ 空数组）')

  // 派生：单元类型必须已换成共旋单元、分析类型与参数写进 IR。
  const passed = solver.calls[0]!.model
  assert.equal(primaryAnalysisTypeOf(passed), 'nonlinear-static')
  assert.deepEqual(
    passed.elements.map((element) => element.type),
    ['frame3d-corotational'],
    'nonlinear-static 必须派生共旋单元（线性 frame3d 会把大位移算成线性解）',
  )
  // 指纹已升到 v25：v19 = 塑性铰进入派生，v20 = 塑性截面模量进入 props，
  // v21 = P-Δ 缺省参数归一化，v22 = 双向板虚面导荷改为真实折线（折点切分 + ramp），
  // v23 = 斜杆截面轴修正，v24 = 弧长法分析类型（arc-length 派生共旋单元），
  // v25 = 温度荷载进入 IR（LoadCase.temperatureLoads）。
  assert.equal(run.derivedFingerprint, 'default/v34')
})

test('run：nonlinear-static 带 2 条组合且不传 caseName → skippedCombinations 两条、不交给求解器', async () => {
  const { workbench, solvers } = createHarness()
  const solver = fakeSolver({
    solverId: 'nonlinear-solver',
    supportedTypes: ['frame3d-corotational'],
    supportedAnalysisTypes: ['linear', 'nonlinear-static'],
    solve: async () => nonlinearResult('nonlinear-solver'),
  })
  solvers.register(solver)
  workbench.open(nonlinearDocumentWithCombinations())

  const run = await workbench.run()

  assert.equal(run.analysisType, 'nonlinear-static')
  assert.equal(run.caseName, undefined, '完整求解不写 caseName')
  // 审计发现 3 的回归用例：非线性模型带组合、不传 caseName 时，组合既没有被计算，
  // 也必须**不再是静默的**——每一条都要带原因出现在结果里。
  assert.equal(run.skippedCombinations?.length, 2)
  assert.deepEqual(run.skippedCombinations?.map((item) => item.name), ['基本组合', '标准组合'])
  for (const skipped of run.skippedCombinations ?? []) {
    assert.match(skipped.reason, /不按荷载组合叠加/)
    assert.match(skipped.reason, /非线性/)
  }
  // 组合对非线性没有入口：不交给求解器，避免"组合看起来参与了计算"。
  assert.deepEqual(solver.calls[0]!.model.combinations, [])
  // 参考工况本身仍然照常计算。
  assert.deepEqual(Object.keys(run.result.cases), ['端部力'])
})

test('run：nonlinear-static 不收敛 → 显式失败（消息含残差与迭代数，不缓存结果）', async () => {
  const { workbench, solvers, resultChanged } = createHarness()
  const solver = fakeSolver({
    solverId: 'nonlinear-solver',
    supportedTypes: ['frame3d-corotational'],
    supportedAnalysisTypes: ['linear', 'nonlinear-static'],
    solve: async () => nonlinearResult('nonlinear-solver', { converged: false, iterations: 77, lastResidual: 3.2e-2 }),
  })
  solvers.register(solver)
  workbench.open(nonlinearDocument())

  await assert.rejects(workbench.run(), (error: unknown) => {
    const message = String(error)
    assert.match(message, /未收敛/)
    assert.match(message, /77/, '消息必须含迭代数')
    assert.match(message, /3\.200e-2/, '消息必须含末步残差')
    assert.match(message, /loadSteps/, '消息应给出可操作的调整方向')
    return true
  })
  assert.equal(workbench.result(), undefined, '不收敛的结果不得缓存')
  assert.equal(resultChanged.length, 0)
})

test('run：nonlinear-static 收敛但疑似跳支 → 显式失败（消息含可操作建议，不缓存、不发事件）', async () => {
  const { workbench, solvers, resultChanged } = createHarness()
  const solver = fakeSolver({
    solverId: 'nonlinear-solver',
    supportedTypes: ['frame3d-corotational'],
    supportedAnalysisTypes: ['linear', 'nonlinear-static'],
    // 载荷控制越过极限点后，内核返回 converged=true 但结果落在跳跃后的分支。
    solve: async () =>
      nonlinearResult('nonlinear-solver', {
        snapThroughSuspected: true,
        instabilityDetected: true,
        negativePivots: [0, 0, 0, 0, 0, 0, 0, 1, 1, 1],
        instabilityWarning: '第 8 个成功增量步起切线刚度出现负主元',
      }),
  })
  solvers.register(solver)
  workbench.open(nonlinearDocument())

  await assert.rejects(workbench.run(), (error: unknown) => {
    const message = String(error)
    assert.match(message, /跳跃后的分支/)
    assert.match(message, /不是该荷载下的静力解/)
    // 可操作建议：位移控制 / 屈曲分析确认临界荷载 / 减小荷载。
    assert.match(message, /位移控制/)
    assert.match(message, /屈曲分析/)
    assert.match(message, /减小荷载/)
    // 内核说明也要带到用户面前，而不是只给一句"结果不可用"。
    assert.match(message, /第 8 个成功增量步/)
    return true
  })
  assert.equal(workbench.result(), undefined, '跳支结果不得缓存')
  assert.equal(resultChanged.length, 0, '失败路径不得发 result-changed')
})

test('run：nonlinear-static 越过极限点但未跳支（峰后段）→ 返回结果并带 warnings', async () => {
  const { workbench, solvers, resultChanged } = createHarness()
  const solver = fakeSolver({
    solverId: 'nonlinear-solver',
    supportedTypes: ['frame3d-corotational'],
    supportedAnalysisTypes: ['linear', 'nonlinear-static'],
    // 位移控制下的峰后段：路径连续、无换支，但切线刚度已有负主元。
    solve: async () =>
      nonlinearResult('nonlinear-solver', {
        instabilityDetected: true,
        snapThroughSuspected: false,
        negativePivots: [0, 0, 0, 0, 0, 0, 0, 1, 1, 1],
        instabilityWarning: '第 8 个成功增量步起切线刚度出现负主元（峰后段）',
      }),
  })
  solvers.register(solver)
  workbench.open(nonlinearDocument())

  const run = await workbench.run()

  assert.ok(outcomeOf(run.result, 'nonlinear', '应缓存非线性结果').nonlinear !== undefined, '峰后段结果仍然返回（路径连续）')
  assert.equal(outcomeOf(run.result, 'nonlinear', '应缓存非线性结果').nonlinear.snapThroughSuspected, false)
  assert.equal(outcomeOf(run.result, 'nonlinear', '应缓存非线性结果').nonlinear.instabilityDetected, true)
  assert.equal(run.warnings?.length, 2, '一条编排层说明 + 一条内核 warning')
  assert.match(run.warnings?.[0] ?? '', /已越过极限点/)
  assert.match(run.warnings?.[0] ?? '', /峰后段/)
  assert.match(run.warnings?.[0] ?? '', /未换支/)
  assert.match(run.warnings?.[1] ?? '', /第 8 个成功增量步/)
  assert.equal(resultChanged.length, 1, '峰后段结果可用，照常缓存并发事件')
  assert.equal(workbench.result(), run)
})

test('run：nonlinear-static 旧内核缺 snapThroughSuspected → warnings 显式说明"无法确认"，不静默当安全', async () => {
  const { workbench, solvers, resultChanged } = createHarness()
  const solver = fakeSolver({
    solverId: 'nonlinear-solver',
    supportedTypes: ['frame3d-corotational'],
    supportedAnalysisTypes: ['linear', 'nonlinear-static'],
    // 旧内核：四个稳定性字段全缺；converged=true 只说明载荷加到了 1。
    solve: async () => nonlinearResult('nonlinear-solver', { legacyKernel: true }),
  })
  solvers.register(solver)
  workbench.open(nonlinearDocument())

  const run = await workbench.run()

  assert.ok(outcomeOf(run.result, 'nonlinear', '应缓存非线性结果').nonlinear !== undefined)
  assert.equal(
    outcomeOf(run.result, 'nonlinear', '应缓存非线性结果').nonlinear.snapThroughSuspected,
    undefined,
    '缺字段保持未知，不能折成 false',
  )
  assert.equal(run.warnings?.length, 1)
  assert.match(run.warnings?.[0] ?? '', /当前内核不提供稳定性诊断/)
  assert.match(run.warnings?.[0] ?? '', /无法确认结果是否落在跳跃后分支/)
  // 未知不是失败：旧内核仍返回结果，但警告必须随结果一起出现。
  assert.equal(resultChanged.length, 1)
})

test('run：nonlinear-static 只给部分稳定性诊断 → warning 说明"无法确认是否越过极限点"', async () => {
  const { workbench, solvers, resultChanged } = createHarness()
  const solver = fakeSolver({
    solverId: 'nonlinear-solver',
    supportedTypes: ['frame3d-corotational'],
    supportedAnalysisTypes: ['linear', 'nonlinear-static'],
    // 部分诊断：snapThroughSuspected=false（未换支）但缺 instabilityDetected
    //（不知道切线刚度有没有出现负主元）。不能把"没换支"当成"没越过极限点"。
    solve: async () => nonlinearResult('nonlinear-solver', { partialStability: true }),
  })
  solvers.register(solver)
  workbench.open(nonlinearDocument())

  const run = await workbench.run()

  assert.ok(outcomeOf(run.result, 'nonlinear', '应缓存非线性结果').nonlinear !== undefined)
  assert.equal(outcomeOf(run.result, 'nonlinear', '应缓存非线性结果').nonlinear.snapThroughSuspected, false)
  assert.equal(
    outcomeOf(run.result, 'nonlinear', '应缓存非线性结果').nonlinear.instabilityDetected,
    undefined,
    '缺字段保持未知，不能折成 false',
  )
  assert.equal(run.warnings?.length, 1)
  assert.match(run.warnings?.[0] ?? '', /部分稳定性诊断/)
  assert.match(run.warnings?.[0] ?? '', /无法确认是否越过极限点/)
  assert.match(run.warnings?.[0] ?? '', /instabilityDetected/)
  // 不能把"未知"写成峰后/越过极限点的结论，也不能静默当安全。
  assert.doesNotMatch(run.warnings?.[0] ?? '', /已越过极限点/)
  // 未知不是失败：结果仍返回并缓存，但警告必须随结果一起出现。
  assert.equal(resultChanged.length, 1)
})

test('run：nonlinear-static 但求解器没返回 nonlinear 字段 → 显式失败（契约不一致）', async () => {
  const { workbench, solvers } = createHarness()
  const solver = fakeSolver({
    solverId: 'nonlinear-solver',
    supportedTypes: ['frame3d-corotational'],
    supportedAnalysisTypes: ['linear', 'nonlinear-static'],
    // 只给一条工况结果、缺 nonlinear：求解器没有按契约报告收敛性。
    solve: async () => legacyResult({
      cases: { 端部力: { displacements: new Float64Array(12) } },
      provenance: {
        solverId: 'nonlinear-solver',
        solverVersion: '9.9.9-test',
        inputHash: 'nonlinear-input',
        elementTypes: ['frame3d-corotational'],
        timestamp: new Date(0).toISOString(),
      },
    }),
  })
  solvers.register(solver)
  workbench.open(nonlinearDocument())

  await assert.rejects(workbench.run(), /没有返回 nonlinear/)
})

/* ────────────────── 弧长法编排（arc-length） ────────────────── */

const ARC_LENGTH_ANALYSIS_CONFIG = {
  type: 'arc-length',
  discretization: {},
  assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
}

/**
 * 一份能通过弧长法 IR 校验的文档：**一条工况、只有结点集中力**。
 *
 * 与非线性同一套限制（无自重、无单元荷载、无释放/弹簧/指定位移），所以不能复用
 * `loadedDocument()`（它的 line load 会派生 `elementLoads`、且有两个工况）。
 */
function arcLengthDocument(): ProjectDocumentV8 {
  return withLegacyAnalysis(
    beamDocument({
      nextId: 6,
      patterns: [
        {
          id: 5,
          name: '顶点力',
          kind: 'dead',
          loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: -1000 } }],
        },
      ],
      loadCases: [
        {
          name: '顶点力',
          type: 'linear-static',
          loads: [{ pattern: '顶点力', factor: 1 }],
          spec: { type: 'linear-static' },
        },
      ],
      loadCombinations: [],
    }),
    ARC_LENGTH_ANALYSIS_CONFIG,
  )
}

/** 同一份弧长法文档，但带**两条**荷载组合（必须进 skippedCombinations）。 */
function arcLengthDocumentWithCombinations(): ProjectDocumentV8 {
  return {
    ...arcLengthDocument(),
    nextId: 8,
    loadCombinations: [
      { name: '基本组合', kind: 'envelope', factors: { '顶点力': 1.2 } },
      { name: '标准组合', kind: 'envelope', factors: { '顶点力': 1.0 } },
    ],
  }
}

/**
 * 弧长法结果替身：一条参考工况 + 整条路径（λ 与位移范数）。
 *
 * `limitPoint=true` 时路径先升到 λ=1（第 `steps/2` 点）再下降到 0.5 —— 模拟
 * 越过载荷极限点后的峰后段；`finalLoadFactor` 默认由末点决定（不是 1）。
 */
function arcLengthResult(
  solverId: string,
  overrides: {
    readonly converged?: boolean
    readonly steps?: number
    readonly limitPoint?: boolean
    readonly finalLoadFactor?: number
  } = {},
): SolveResult {
  const converged = overrides.converged ?? true
  const steps = overrides.steps ?? 20
  const hasLimitPoint = overrides.limitPoint ?? true
  const peakIndex = Math.floor(steps / 2)
  const path: { loadFactor: number; displacementNorm: number }[] = []
  for (let index = 0; index <= steps; index++) {
    const loadFactor = hasLimitPoint
      ? index <= peakIndex
        ? index / peakIndex
        : 1 - (0.5 * (index - peakIndex)) / Math.max(1, steps - peakIndex)
      : index / steps
    path.push({ loadFactor, displacementNorm: index * 0.01 })
  }
  if (overrides.finalLoadFactor !== undefined) {
    const last = path.at(-1)
    if (last !== undefined) {
      path[path.length - 1] = { ...last, loadFactor: overrides.finalLoadFactor }
    }
  }
  const finalPoint = path.at(-1) ?? { loadFactor: 0, displacementNorm: 0 }
  return legacyResult({
    cases: {
      顶点力: {
        displacements: Float64Array.from({ length: 12 }, (_, index) =>
          index === 8 ? -0.2 * finalPoint.loadFactor : 0,
        ),
      },
    },
    arcLength: {
      steps,
      converged,
      path,
      finalDisplacements: Float64Array.from({ length: 12 }, (_, index) =>
        index === 8 ? -0.2 * finalPoint.loadFactor : 0,
      ),
      finalReactions: new Float64Array(12),
      limitPointDetected: hasLimitPoint,
      ...(hasLimitPoint
        ? { limitPoint: path[peakIndex] ?? { loadFactor: 0, displacementNorm: 0 } }
        : {}),
    },
    provenance: {
      solverId,
      solverVersion: '9.9.9-test',
      inputHash: 'arc-length-input',
      elementTypes: ['frame3d-corotational'],
      timestamp: new Date(0).toISOString(),
    },
  })
}

test('run：arc-length 走同一条管线，返回路径摘要、cases 只有一条参考工况、单元为共旋', async () => {
  const { workbench, solvers, resultChanged } = createHarness()
  const solver = fakeSolver({
    solverId: 'arc-solver',
    supportedTypes: ['frame3d-corotational'],
    supportedAnalysisTypes: ['linear', 'arc-length'],
    // 无极限点的路径：这条用例只验证管线与单元选型，不引入 warning。
    solve: async () => arcLengthResult('arc-solver', { limitPoint: false, finalLoadFactor: 1 }),
  })
  solvers.register(solver)
  workbench.open(arcLengthDocument())

  const run = await workbench.run()

  assert.equal(run.analysisType, 'arc-length')
  assert.ok(outcomeOf(run.result, 'arc-length', '应缓存弧长法结果').arcLength, '应缓存弧长法结果')
  assert.equal(outcomeOf(run.result, 'arc-length', '应缓存弧长法结果').arcLength.converged, true)
  assert.equal(outcomeOf(run.result, 'arc-length', '应缓存弧长法结果').arcLength.steps, 20)
  assert.deepEqual(
    Object.keys(run.result.cases),
    ['顶点力'],
    '弧长法不按工况叠加，cases 只保留一条参考工况（末态）',
  )
  assert.equal(firstOutcomeOfKind(run.result, 'nonlinear'), undefined, '不能把弧长法结果塞进 nonlinear（形状不同）')
  assert.equal(run.warnings, undefined, '未越过极限点时不凭空产生警告（缺省 ≠ 空数组）')
  assert.equal(resultChanged.length, 1)

  const passed = solver.calls[0]!.model
  assert.equal(primaryAnalysisTypeOf(passed), 'arc-length')
  assert.deepEqual(
    passed.elements.map((element) => element.type),
    ['frame3d-corotational'],
    'arc-length 必须派生共旋单元（弧长法用的是共旋切线）',
  )
  assert.equal(run.derivedFingerprint, 'default/v34')
})

test('run：arc-length 越过极限点 → 返回结果 + warning（末态不是设计荷载下的静力解）', async () => {
  const { workbench, solvers, resultChanged } = createHarness()
  const solver = fakeSolver({
    solverId: 'arc-solver',
    supportedTypes: ['frame3d-corotational'],
    supportedAnalysisTypes: ['linear', 'arc-length'],
    solve: async () => arcLengthResult('arc-solver', { limitPoint: true }),
  })
  solvers.register(solver)
  workbench.open(arcLengthDocument())

  const run = await workbench.run()

  // 越过极限点不是失败：那正是弧长法要回答的问题；但结果必须带警告。
  assert.equal(outcomeOf(run.result, 'arc-length', '应缓存弧长法结果').arcLength?.limitPointDetected, true)
  assert.ok(run.warnings !== undefined && run.warnings.length > 0, '越过极限点必须给 warning')
  const warning = run.warnings.join('\n')
  assert.match(warning, /越过极限点/)
  assert.match(warning, /末态不是设计荷载下的静力解/)
  assert.match(warning, /极限荷载/, '警告要说明极限荷载怎么由极限点换算')
  assert.equal(resultChanged.length, 1, '警告不阻断缓存与事件')
})

test('run：arc-length 未走完请求的步数 → 显式失败（消息含步数 / 末态 λ / 可操作建议），不缓存', async () => {
  const { workbench, solvers, resultChanged } = createHarness()
  const solver = fakeSolver({
    solverId: 'arc-solver',
    supportedTypes: ['frame3d-corotational'],
    supportedAnalysisTypes: ['linear', 'arc-length'],
    solve: async () =>
      arcLengthResult('arc-solver', { converged: false, steps: 7, limitPoint: false }),
  })
  solvers.register(solver)
  workbench.open(arcLengthDocument())

  await assert.rejects(workbench.run(), (error: unknown) => {
    const message = String(error)
    assert.match(message, /弧长法分析未走完/)
    assert.match(message, /已完成 7 步/, '消息必须含实际完成的步数')
    assert.match(message, /maxSteps/, '消息应给出可操作的调整方向')
    assert.match(message, /psi/, '消息应提示首步载荷因子也能影响路径')
    return true
  })
  assert.equal(workbench.result(), undefined, '不完整路径不得缓存')
  assert.equal(resultChanged.length, 0)
})

test('run：arc-length 带 2 条组合 → skippedCombinations 两条、不交给求解器', async () => {
  const { workbench, solvers } = createHarness()
  const solver = fakeSolver({
    solverId: 'arc-solver',
    supportedTypes: ['frame3d-corotational'],
    supportedAnalysisTypes: ['linear', 'arc-length'],
    solve: async () => arcLengthResult('arc-solver', { limitPoint: false, finalLoadFactor: 1 }),
  })
  solvers.register(solver)
  workbench.open(arcLengthDocumentWithCombinations())

  const run = await workbench.run()

  assert.equal(run.caseName, undefined, '完整求解不写 caseName')
  assert.equal(run.skippedCombinations?.length, 2)
  assert.deepEqual(run.skippedCombinations?.map((item) => item.name), ['基本组合', '标准组合'])
  for (const skipped of run.skippedCombinations ?? []) {
    assert.match(skipped.reason, /不按荷载组合叠加/)
    assert.match(skipped.reason, /弧长法/)
  }
  // 组合对弧长法没有入口：不交给求解器，避免"组合看起来参与了计算"。
  assert.deepEqual(solver.calls[0]!.model.combinations, [])
})

test('run：arc-length 但求解器没返回 arcLength 字段 → 显式失败（契约不一致）', async () => {
  const { workbench, solvers } = createHarness()
  const solver = fakeSolver({
    solverId: 'arc-solver',
    supportedTypes: ['frame3d-corotational'],
    supportedAnalysisTypes: ['linear', 'arc-length'],
    solve: async () => legacyResult({
      cases: { 顶点力: { displacements: new Float64Array(12) } },
      provenance: {
        solverId: 'arc-solver',
        solverVersion: '9.9.9-test',
        inputHash: 'arc-input',
        elementTypes: ['frame3d-corotational'],
        timestamp: new Date(0).toISOString(),
      },
    }),
  })
  solvers.register(solver)
  workbench.open(arcLengthDocument())

  await assert.rejects(workbench.run(), /没有返回 arcLength/)
})

/* ────────────────── P-Δ（p-delta）编排 ────────────────── */

const PDELTA_ANALYSIS_CONFIG = {
  type: 'p-delta',
  discretization: {},
  assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
}

/** 一份能通过 P-Δ IR 校验的文档：一条工况、只有结点集中力、无自重。 */
function pDeltaDocument(): ProjectDocumentV8 {
  return withLegacyAnalysis(
    beamDocument({
      nextId: 6,
      patterns: [
        {
          id: 5,
          name: '端部力',
          kind: 'dead',
          loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: -1000 } }],
        },
      ],
      loadCases: [
        {
          name: '端部力',
          type: 'linear-static',
          loads: [{ pattern: '端部力', factor: 1 }],
          spec: { type: 'linear-static' },
        },
      ],
      loadCombinations: [],
    }),
    PDELTA_ANALYSIS_CONFIG,
  )
}

/** 同一份 P-Δ 文档，但带两条组合（P-Δ 不叠加，必须进 skippedCombinations）。 */
function pDeltaDocumentWithCombinations(): ProjectDocumentV8 {
  return {
    ...pDeltaDocument(),
    nextId: 8,
    loadCombinations: [
      { name: '基本组合', kind: 'envelope', factors: { '端部力': 1.2 } },
      { name: '标准组合', kind: 'envelope', factors: { '端部力': 1.0 } },
    ],
  }
}

/** P-Δ 结果替身：一条参考工况 + 几何刚度回代诊断。 */
function pDeltaSolveResult(
  solverId: string,
  overrides: {
    readonly converged?: boolean
    readonly iterations?: number
    readonly nearCritical?: boolean
    readonly lastChange?: number
  } = {},
): SolveResult {
  const converged = overrides.converged ?? true
  const iterations = overrides.iterations ?? 3
  const lastChange = overrides.lastChange ?? 1e-7
  return legacyResult({
    cases: {
      端部力: {
        displacements: Float64Array.from({ length: 12 }, (_, index) => (index === 8 ? -0.02 : 0)),
      },
    },
    pDelta: {
      iterations,
      converged,
      nearCritical: overrides.nearCritical ?? false,
      iterationHistory: Array.from({ length: iterations }, (_, index) =>
        index === iterations - 1 ? lastChange : 0.05,
      ),
    },
    provenance: {
      solverId,
      solverVersion: '9.9.9-test',
      inputHash: 'pdelta-input',
      elementTypes: ['frame3d'],
      timestamp: new Date(0).toISOString(),
    },
  })
}

function pDeltaSolver(
  solve: () => Promise<SolveResult>,
  supportedTypes: readonly string[] = ['frame3d'],
): ReturnType<typeof fakeSolver> {
  return fakeSolver({
    solverId: 'pdelta-solver',
    supportedTypes,
    supportedAnalysisTypes: ['linear', 'p-delta'],
    solve,
  })
}

test('run：p-delta 走同一条管线，返回 pDelta、cases 只有一条参考工况，派生仍用线性 frame3d', async () => {
  const { workbench, solvers, resultChanged } = createHarness()
  const solver = pDeltaSolver(async () => pDeltaSolveResult('pdelta-solver'))
  solvers.register(solver)
  workbench.open(pDeltaDocument())

  const run = await workbench.run()

  assert.equal(run.analysisType, 'p-delta')
  assert.ok(outcomeOf(run.result, 'p-delta', '应缓存 P-Δ 诊断').pDelta, '应缓存 P-Δ 诊断')
  assert.equal(outcomeOf(run.result, 'p-delta', '应缓存 P-Δ 诊断').pDelta.iterations, 3)
  assert.equal(outcomeOf(run.result, 'p-delta', '应缓存 P-Δ 诊断').pDelta.converged, true)
  assert.equal(outcomeOf(run.result, 'p-delta', '应缓存 P-Δ 诊断').pDelta.nearCritical, false)
  assert.equal(firstOutcomeOfKind(run.result, 'nonlinear'), undefined, 'P-Δ 不是 nonlinear-static')
  assert.deepEqual(Object.keys(run.result.cases), ['端部力'], 'P-Δ 不按工况叠加')
  assert.equal(resultChanged.length, 1)
  assert.equal(run.warnings, undefined, '稳定且远离临界时不应凭空产生警告')

  // 派生：p-delta 仍用线性单元（不是共旋单元），参数缺省时不写 analysisOptions。
  const passed = solver.calls[0]!.model
  assert.equal(primaryAnalysisTypeOf(passed), 'p-delta')
  assert.deepEqual(
    passed.elements.map((element) => element.type),
    ['frame3d'],
    'P-Δ 的几何刚度由求解器迭代，不派生共旋单元',
  )
  assert.equal(
    analysisOptionsOf(passed.cases![0]!).pDelta,
    undefined,
    '缺省参数由求解器按 DEFAULT_PDELTA 给',
  )
  assert.equal(run.derivedFingerprint, 'default/v34')
})

test('run：p-delta 带 2 条组合 → skippedCombinations 两条、组合不交给求解器', async () => {
  const { workbench, solvers } = createHarness()
  const solver = pDeltaSolver(async () => pDeltaSolveResult('pdelta-solver'))
  solvers.register(solver)
  workbench.open(pDeltaDocumentWithCombinations())

  const run = await workbench.run()

  assert.deepEqual(
    run.skippedCombinations?.map((item) => item.name),
    ['基本组合', '标准组合'],
  )
  for (const skipped of run.skippedCombinations ?? []) {
    assert.match(skipped.reason, /不按荷载组合叠加/)
  }
  assert.deepEqual(
    solver.calls[0]!.model.combinations,
    [],
    '不叠加的类型不能把组合交给求解器（否则会被误以为算了组合）',
  )
})

test('run：p-delta 不收敛 → 显式失败（消息含迭代数 / 末轮变化 / 可操作建议，不缓存）', async () => {
  const { workbench, solvers, resultChanged } = createHarness()
  const solver = pDeltaSolver(async () =>
    pDeltaSolveResult('pdelta-solver', {
      converged: false,
      iterations: 20,
      nearCritical: true,
      lastChange: 0.4,
    }),
  )
  solvers.register(solver)
  workbench.open(pDeltaDocument())

  await assert.rejects(workbench.run(), (error: unknown) => {
    const message = String(error)
    assert.match(message, /P-Δ（二阶）分析未收敛/)
    assert.match(message, /20 轮/)
    assert.match(message, /4\.000e-1/, '末轮相对位移变化是诊断收敛的关键')
    assert.match(message, /maxIter/)
    assert.match(message, /屈曲分析/)
    return true
  })
  assert.equal(resultChanged.length, 0, '失败不得发 result-changed')
  assert.equal(workbench.result(), undefined, '失败不得缓存结果')
})

test('run：p-delta converged=true 但 nearCritical=true → 返回结果 + warnings', async () => {
  const { workbench, solvers, resultChanged } = createHarness()
  const solver = pDeltaSolver(async () =>
    pDeltaSolveResult('pdelta-solver', { nearCritical: true, iterations: 6, lastChange: 1e-5 }),
  )
  solvers.register(solver)
  workbench.open(pDeltaDocument())

  const run = await workbench.run()

  assert.equal(outcomeOf(run.result, 'p-delta', '应缓存 P-Δ 诊断').pDelta?.converged, true)
  assert.equal(outcomeOf(run.result, 'p-delta', '应缓存 P-Δ 诊断').pDelta?.nearCritical, true)
  assert.equal(run.warnings?.length, 1)
  assert.match(run.warnings?.[0] ?? '', /位移放大接近临界/)
  assert.match(run.warnings?.[0] ?? '', /结果精度不足/)
  assert.match(run.warnings?.[0] ?? '', /屈曲分析确认临界荷载/)
  assert.equal(resultChanged.length, 1, '近临界仍返回结果（供查看放大后的位移）并发事件')
  assert.equal(workbench.result(), run)
})

test('run：p-delta 但求解器没返回 pDelta 字段 → 显式失败（契约不一致）', async () => {
  const { workbench, solvers } = createHarness()
  const solver = pDeltaSolver(async () => legacyResult({
    cases: { 端部力: { displacements: new Float64Array(12) } },
    provenance: {
      solverId: 'pdelta-solver',
      solverVersion: '9.9.9-test',
      inputHash: 'pdelta-input',
      elementTypes: ['frame3d'],
      timestamp: new Date(0).toISOString(),
    },
  }))
  solvers.register(solver)
  workbench.open(pDeltaDocument())

  await assert.rejects(workbench.run(), /没有返回 pDelta/)
})

/* ────────────────────── open：editable 宽松打开（分析禁令） ────────────────────── */

/** 取第 index 个构件；夹具缺数据时显式失败，不用非空断言。 */
function memberAt(doc: ProjectDocumentV8, index: number): DocumentMemberV8 {
  const member = doc.members[index]
  if (member === undefined) throw new Error(`测试夹具缺少第 ${index} 个构件`)
  return member
}

function materialAt(
  doc: ProjectDocumentV8,
  index: number,
): StructMaterial {
  const material = doc.materials[index]
  if (material === undefined) throw new Error(`测试夹具缺少第 ${index} 个材料`)
  return material
}

/** 只有 `member-duplicate` 一项 error 的文档：strict 拒绝消息的固定输入。 */
function duplicateMemberDocument(): ProjectDocumentV8 {
  const base = beamDocument()
  const member = memberAt(base, 0)
  return { ...base, members: [member, member] }
}

/**
 * 两项内容层 error 的文档：`member-duplicate` + `material-elastic-invalid`。
 * 用于验证"打开决策"与"编辑照常可用、禁令不自动解除"。
 */
function multiErrorDocument(): ProjectDocumentV8 {
  const base = beamDocument()
  const member = memberAt(base, 0)
  const material = materialAt(base, 0)
  return {
    ...base,
    members: [member, member],
    materials: [{ ...material, elastic: { ...material.elastic, E: -1 } }],
  }
}

/** 把 {@link multiErrorDocument} 修好（用于"重新打开才恢复分析"）。 */
function repairedDocument(doc: ProjectDocumentV8): ProjectDocumentV8 {
  const member = doc.members[0]
  if (member === undefined) throw new Error('测试夹具缺少第 0 个构件')
  const material = materialAt(doc, 0)
  return {
    ...doc,
    nextId: 4,
    members: [member],
    materials: [{ ...material, elastic: { ...material.elastic, E: MATERIAL.elastic.E } }],
  }
}

/** 调一次 open 并返回拒绝消息；没抛就断言失败。 */
function openErrorMessage(
  workbench: StructWorkbench,
  document: ProjectDocumentV8,
  options?: OpenDocumentOptions,
): string {
  try {
    workbench.open(document, options)
  } catch (error) {
    assert.ok(error instanceof Error, 'open 应抛 Error')
    return error.message
  }
  assert.fail('open 应当拒绝这份文档')
}

test('open strict：缺省模式的拒绝消息与旧行为逐字一致', () => {
  const { workbench } = createHarness()

  assert.equal(
    openErrorMessage(workbench, duplicateMemberDocument()),
    '文档不可自洽，拒绝打开（1 项 error）：\n- member-duplicate: 构件 id 重复: 1',
  )
  // 拒绝后不留下半开状态：store 仍是"未打开"。
  assert.throws(() => workbench.document(), /还没有打开文档/)
  assert.equal(workbench.analysisBlocked(), false)
})

test('open strict：显式 { mode: "strict" } 与缺省模式逐字相同', () => {
  const { workbench } = createHarness()
  const document = duplicateMemberDocument()

  const defaultMessage = openErrorMessage(workbench, document)
  const explicitMessage = openErrorMessage(workbench, document, { mode: 'strict' })

  assert.equal(explicitMessage, defaultMessage, 'strict 的两条入口不得产生不同文案')
})

test('open editable：含 2 项 error 的文档能打开，analysisBlocked=true 且事件载荷如实', () => {
  const { workbench, documentChanged } = createHarness()
  workbench.open(multiErrorDocument(), { mode: 'editable' })

  assert.equal(workbench.analysisBlocked(), true)
  const payload = documentChanged.at(-1)
  assert.ok(payload !== undefined)
  assert.equal(payload.analysisBlocked, true, '事件必须带上"只能编辑"的决策字段')
  assert.deepEqual(
    payload.issues
      .filter((issue) => issue.severity === 'error')
      .map((issue) => issue.code)
      .sort(),
    ['material-elastic-invalid', 'member-duplicate'],
    '展示清单如实列出打开时的全部 error',
  )
  // 展示口径与最近一次事件同源（不是 result.issues 的翻版）。
  assert.deepEqual(workbench.documentIssues(), payload.issues)
  // 宽松打开不做任何补齐/改写：待修的内容原样保留，编辑器才能修。
  assert.equal(workbench.document().members.length, 2)
  assert.equal(materialAt(workbench.document(), 0).elastic.E, -1)
})

test('open editable：文档本身无 error 时与 strict 等价（analysisBlocked=false、可求解）', async () => {
  const { workbench, solvers, documentChanged } = createHarness()
  solvers.register(fakeSolver())
  workbench.open(beamDocument(), { mode: 'editable' })

  assert.equal(workbench.analysisBlocked(), false)
  assert.equal(documentChanged.at(-1)?.analysisBlocked, false)
  const run = await workbench.run()
  assert.equal(workbench.result(), run, '无 error 的 editable 打开不应损失任何分析能力')
})

test('blocked：run 抛出可操作消息（列出全部 error），不产生部分结果、不发事件', async () => {
  const { workbench, solvers, documentChanged, resultChanged } = createHarness()
  const solver = fakeSolver()
  solvers.register(solver)
  workbench.open(multiErrorDocument(), { mode: 'editable' })
  const documentEventsBefore = documentChanged.length

  await assert.rejects(workbench.run(), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.match(
      error.message,
      /^这份文档目前只能编辑（打开时有 2 项 error），修好后再分析：/,
      '消息要直接说清状态与数量，而不是通用的"文档存在问题"',
    )
    assert.match(error.message, /\[member-duplicate\]/)
    assert.match(error.message, /\[member-duplicate\]/)
    assert.match(error.message, /\[material-elastic-invalid\]/)
    assert.match(error.message, /重新 open/)
    assert.match(error.message, /编辑本身不会解除分析禁令/)
    return true
  })

  assert.equal(solver.calls.length, 0, '被拦时不得进入求解器')
  assert.equal(workbench.result(), undefined, '不得留下部分结果')
  assert.equal(workbench.stale, false, '打开即禁止分析，不存在"过期"')
  assert.equal(resultChanged.length, 0, '不得发 result-changed')
  assert.equal(documentChanged.length, documentEventsBefore, '失败的 run 不得再发 document-changed')
})

test('blocked：runChecks 同样拒绝（不是"还没有成功求解过"的错误指引）', () => {
  const { workbench, resultChanged, documentChanged } = createHarness()
  workbench.open(multiErrorDocument(), { mode: 'editable' })
  const documentEventsBefore = documentChanged.length

  assert.throws(
    () => workbench.runChecks(),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /^这份文档目前只能编辑（打开时有 2 项 error），修好后再分析：/)
      assert.doesNotMatch(
        error.message,
        /还没有成功求解过/,
        '根因不是"没 run"，不能让用户去 run（run 只会再被拒）',
      )
      return true
    },
  )
  assert.equal(resultChanged.length, 0)
  assert.equal(documentChanged.length, documentEventsBefore)
})

test('blocked：derivedModel/result/stale 提前短路，不把异常当控制流', () => {
  const { workbench, resultChanged } = createHarness()
  workbench.open(multiErrorDocument(), { mode: 'editable' })

  assert.equal(workbench.derivedModel(), undefined)
  assert.equal(workbench.result(), undefined)
  assert.equal(workbench.stale, false)
  assert.equal(resultChanged.length, 0, '查询不得产生结果事件')
})

test('blocked：从一份已求解文档换到坏文档，上一份结果不再可用', async () => {
  const { workbench, solvers } = createHarness()
  solvers.register(fakeSolver())
  workbench.open(beamDocument())
  const run = await workbench.run()
  assert.equal(workbench.result(), run)

  workbench.open(multiErrorDocument(), { mode: 'editable' })

  assert.equal(workbench.result(), undefined, '旧文档的结果不能跨 open 生效')
  assert.equal(workbench.stale, false, '打开即禁止分析：没有可过期的结果')
  assert.equal(workbench.derivedModel(), undefined)
})

test('editable 下 edit 照常可用：issues 更新、analysisBlocked 保持 true、事件带 true', () => {
  const { workbench, documentChanged } = createHarness()
  workbench.open(multiErrorDocument(), { mode: 'editable' })

  // 修好材料：编辑入口只要求引用不悬空，负 E 这类"物理量不合法"允许被改成合法值。
  workbench.edit((store) => {
    store.updateMaterial(MATERIAL_ID, MATERIAL)
  })

  const payload = documentChanged.at(-1)
  assert.ok(payload !== undefined)
  assert.equal(payload.analysisBlocked, true, '编辑不会解除打开时的分析禁令')
  assert.equal(workbench.analysisBlocked(), true)
  assert.equal(
    payload.issues.some((issue) => issue.code === 'material-elastic-invalid'),
    false,
    '展示清单随编辑更新：修好的那一项必须消失',
  )
  assert.deepEqual(
    payload.issues
      .filter((issue) => issue.severity === 'error')
      .map((issue) => issue.code)
      .sort(),
    ['member-duplicate'],
    '未修的两项仍在',
  )
  assert.equal(workbench.documentIssues(), payload.issues, '事件与查询是同一份值')
})

test('editable 下修好 error 也不会自动恢复分析；重新 open 修好的文档才恢复', async () => {
  const { workbench, solvers } = createHarness()
  solvers.register(fakeSolver())
  workbench.open(multiErrorDocument(), { mode: 'editable' })

  // 把材料修好——文档里只剩两项 error，但分析禁令是打开时的快照。
  workbench.edit((store) => {
    store.updateMaterial(MATERIAL_ID, MATERIAL)
  })
  await assert.rejects(
    workbench.run(),
    /\[material-elastic-invalid\]/,
    '拒绝清单取打开时的快照：不能出现"编辑后已修好"的第二套结论',
  )

  // 重新打开修好的文档（editable）：重新判定，恢复分析。
  workbench.open(repairedDocument(workbench.document()), { mode: 'editable' })
  assert.equal(workbench.analysisBlocked(), false)
  const run = await workbench.run()
  assert.equal(workbench.result(), run)
  assert.equal(workbench.stale, false)
})

test('open editable：文件层 error（结构 / 格式版本 / 单位制）仍拒绝', () => {
  const { workbench } = createHarness()
  const base = beamDocument()

  assert.throws(
    () => workbench.open(malformed({ ...base, members: null }), { mode: 'editable' }),
    /document-malformed/,
  )
  assert.throws(
    () => workbench.open(malformed({ ...base, formatVersion: 99 }), { mode: 'editable' }),
    /format-version-unsupported/,
  )
  assert.throws(
    () => workbench.open(malformed({ ...base, units: 'mm' }), { mode: 'editable' }),
    /units-unsupported/,
  )
  assert.throws(() => workbench.document(), /还没有打开文档/, '三次拒绝都不得留下半开状态')
})

test('open editable：校验器报出的 document-malformed 也在文件层白名单里（按 code 而非 severity）', () => {
  const { workbench } = createHarness()
  const withoutConfig = { ...beamDocument() } as Record<string, unknown>
  delete withoutConfig['analysisConfig']

  // `analysisConfig` 缺失不是 assertOpenable 挡的，而是 validateProjectDocument
  // 报的 document-malformed；按 code 白名单判断，它在 editable 下同样不可编辑。
  assert.throws(
    () => workbench.open(malformed(withoutConfig), { mode: 'editable' }),
    /document-malformed/,
  )
})

test('open 决策与展示使用同一注册表：插件特有的 error 也禁止分析', () => {
  const specializations = new StructSpecializationRegistry()
  specializations.register({
    id: 'multistory',
    label: '多高层',
    groupKinds: [
      {
        kind: 'storey',
        label: '楼层',
        attributes: { elevation: { type: 'number', description: '层标高（米）' } },
        resolve: () => [],
      },
    ],
  })
  const { workbench, documentChanged } = createHarness({ specializations })
  const base = beamDocument()
  // 注入特化后，attributes 的类型不符成为 error；B-05 起打开判定也用它，
  // 因此 editable 打开必须记录 analysisBlocked。
  const document: ProjectDocumentV8 = {
    ...base,
    // 分组 id 10 高于默认 nextId=4；水位太低本身就是内容层 error，会污染本用例。
    nextId: 11,
    specializations: ['multistory'],
    groups: [
      {
        id: 10,
        kind: 'storey',
        name: '1F',
        attributes: { elevation: '不是数字' },
      },
    ],
  }

  workbench.open(document, { mode: 'editable' })

  assert.equal(
    workbench.analysisBlocked(),
    true,
    '打开决策用同一张特化注册表：插件特有的内容层 error 必须禁止分析',
  )
  assert.equal(documentChanged.at(-1)?.analysisBlocked, true)
  assert.ok(
    workbench.openIssues().some((issue) => issue.code === 'group-attributes-invalid'),
    '打开时的决策清单也必须看到插件特有的 error',
  )
  assert.equal(
    workbench.documentIssues().some((issue) => issue.code === 'group-attributes-invalid'),
    true,
    '装了插件才暴露的 error 必须在展示清单里如实列出',
  )
})

test('打开时注册表自身抛错：open 显式失败，不静默退回空表', () => {
  const specializations = new StructSpecializationRegistry()
  Object.defineProperty(specializations, 'findGroupKind', {
    value: () => {
      throw new Error('注册表计算失败')
    },
  })
  const { workbench } = createHarness({ specializations })
  assert.throws(
    () =>
      workbench.open(
        beamDocument({
          nextId: 5,
          groups: [{ id: 4, name: '一层', kind: 'storey', attributes: {} }],
        }),
      ),
    /注册表计算失败/,
  )
})

test('打开决策是快照：后装特化改变 check()，但不改 analysisBlocked/openIssues', () => {
  const specializations = new StructSpecializationRegistry()
  const { workbench } = createHarness({ specializations })
  workbench.open(
    {
      ...beamDocument(),
      nextId: 11,
      specializations: ['multistory'],
      groups: [
        {
          id: 10,
          kind: 'storey',
          name: '1F',
          attributes: { elevation: '不是数字' },
        },
      ],
    },
    { mode: 'editable' },
  )

  assert.equal(workbench.analysisBlocked(), false)
  assert.ok(workbench.openIssues().some((issue) => issue.code === 'specialization-missing'))

  specializations.register({
    id: 'multistory',
    label: '多高层',
    groupKinds: [
      {
        kind: 'storey',
        label: '楼层',
        attributes: { elevation: { type: 'number', description: '层标高（米）' } },
        resolve: () => [],
      },
    ],
  })

  // 打开时已冻结的判定不随注册表变化；check() 用当前注册表。
  assert.equal(workbench.analysisBlocked(), false)
  assert.ok(workbench.openIssues().some((issue) => issue.code === 'specialization-missing'))
  assert.ok(
    workbench.check().issues.some((issue) => issue.code === 'group-attributes-invalid'),
    '当前注册表能让后装插件特有的 error 出现在 check()',
  )
})

test('analysisBlocked：未打开文档时为 false，但 documentIssues() 仍显式失败', () => {
  const { workbench } = createHarness()

  assert.equal(workbench.analysisBlocked(), false, '没有文档就没有"被禁止分析"')
  assert.throws(() => workbench.documentIssues(), /还没有打开文档/)
})

test('open：非法 mode 透传 store 的可操作错误，不静默按 strict 处理', () => {
  const { workbench } = createHarness()

  assert.throws(
    () => workbench.open(beamDocument(), { mode: 'loose' } as unknown as OpenDocumentOptions),
    /打开模式 .* 不受支持/,
  )
  assert.equal(workbench.analysisBlocked(), false)
})

test('strict 打开后编辑出 error：analysisBlocked 仍为 false（编辑不改变打开判定）', async () => {
  const { workbench, solvers, documentChanged } = createHarness()
  solvers.register(fakeSolver())
  workbench.open(beamDocument())

  workbench.edit((store) => {
    store.updateMaterial(MATERIAL_ID, invalidMaterial())
  })

  assert.equal(workbench.analysisBlocked(), false, 'strict 打开的文档不是"只能编辑"')
  assert.equal(documentChanged.at(-1)?.analysisBlocked, false)
  // 文档确实坏了：run 由已有的"文档存在问题"关卡拦下（不是分析禁令）。
  await assert.rejects(workbench.run(), /文档存在问题.*material-elastic-invalid/s)
})

/* ───────────────── open({ preserveResults })：撤销/重做的结果过期判定 ───────────────── */

test('open preserveResults：结果缓存保留，由 inputHash 判定是否过期', async () => {
  const { workbench, solvers } = createHarness()
  solvers.register(fakeSolver())
  const solved = beamDocument()
  workbench.open(solved)
  const run = await workbench.run()
  assert.equal(workbench.stale, false)
  assert.equal(workbench.result(), run)

  // 撤销/重做把文档换回去时用 preserveResults：缓存不丢，判定交给 inputHash。
  // 换成一份几何不同的文档 → 哈希对不上 → stale；旧数字一个都不返回。
  const modified = beamDocument({
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'B1',
        sectionId: SECTION_ID,
        points: [
          [0, 0, 0],
          [8, 0, 0],
        ],
      },
    ],
  })
  workbench.open(modified, { mode: 'editable', preserveResults: true })
  assert.equal(workbench.result(), undefined, '哈希不一致时绝不返回旧结果')
  assert.equal(workbench.stale, true, '有旧结果但对不上 → 过期（不是"从未求解"）')

  // 再换回求解时的那份文档：哈希一致，结果重新可用（撤销回求解态不必重算）。
  workbench.open(solved, { mode: 'editable', preserveResults: true })
  assert.equal(workbench.stale, false)
  assert.equal(workbench.result(), run)
})

test('open 默认（不带 preserveResults）仍丢弃结果：普通打开不会被旧结果冒充', async () => {
  const { workbench, solvers } = createHarness()
  solvers.register(fakeSolver())
  const solved = beamDocument()
  workbench.open(solved)
  await workbench.run()

  workbench.open(solved)
  assert.equal(workbench.result(), undefined)
  assert.equal(workbench.stale, false, '换文档不产生"过期"，只是没有结果可显示')
})


/* ─────────────── P93：求解日志（onLog 观测回调） ─────────────── */

/** 求解日志夹具：两条工况 + 一条组合结果，风载显式 not-run。 */
function loggedResult(solverId: string): SolveResult {
  const base = legacyResult({
    cases: { 恒载: { displacements: new Float64Array([0, 0, 0]) } },
    provenance: {
      solverId,
      solverVersion: '9.9.9-test',
      inputHash: 'fake-input-hash',
      elementTypes: ['frame3d'],
      timestamp: new Date(0).toISOString(),
    },
  })
  return {
    ...base,
    statuses: { 恒载: 'finished', 风载: 'not-run' },
    problems: {
      风载: { status: 'not-run', code: 'solve-failed', message: '工况「风载」没有荷载' },
    },
    combinations: { 恒载组合: { displacements: new Float64Array([0, 0, 0]) } },
  }
}

test('run onLog：开始→模型→每工况开始→结束条目，顺序与级别稳定', async () => {
  const { workbench, solvers, advance } = createHarness()
  const solver = fakeSolver({ solve: async () => loggedResult('fake') })
  solvers.register(solver)
  workbench.open(loadedDocument())

  const logs: SolveLogEntry[] = []
  const running = workbench.run({ onLog: (entry) => logs.push(entry) })
  advance(40)
  await running

  assert.ok(logs.length > 0)
  assert.equal(logs[0]?.scope, 'run')
  assert.equal(logs[0]?.level, 'info')
  assert.match(logs[0]?.message ?? '', /开始求解/)
  assert.match(logs[0]?.message ?? '', /恒载|全部/)
  // `at` 是 ISO-8601，且与编排层同一个注入时钟。
  assert.equal(logs[0]?.at, new Date(1_000).toISOString())

  // 模型检查/派生条目：元素数、工况数、耗时。
  const model = logs.find((entry) => entry.scope === 'model')
  assert.ok(model)
  assert.match(model.message, /个节点/)
  assert.match(model.message, /个单元/)
  assert.match(model.message, /个工况/)

  // 每工况开始：两条工况各一条，且在求解器条目之前。
  const caseStarts = logs.filter((entry) => entry.message.startsWith('工况「') && entry.message.endsWith('开始。'))
  assert.deepEqual(
    caseStarts.map((entry) => entry.scope),
    ['case:恒载', 'case:风载'],
  )
  const solveEntry = logs.find((entry) => entry.scope === 'solve')
  assert.ok(solveEntry)
  const caseStartAt = logs.indexOf(caseStarts[0]!)
  assert.ok(caseStartAt < logs.indexOf(solveEntry), '逐工况开始必须早于"交给求解器"')

  // 逐工况结束：恒载完成 info、风载 not-run warn 且带原因。
  const done = logs.find((entry) => entry.scope === 'case:恒载' && entry.message.includes('完成'))
  assert.equal(done?.level, 'info')
  const notRun = logs.find(
    (entry) => entry.scope === 'case:风载' && entry.message.includes('未运行'),
  )
  assert.equal(notRun?.level, 'warn')
  assert.match(notRun?.message ?? '', /未运行/)
  assert.match(notRun?.message ?? '', /没有荷载/)

  // 组合不在求解阶段计算：求解日志不为组合产生开始/结束条目，也不在流水里
  // 解释内部派生策略。
  assert.equal(
    logs.some((entry) => entry.scope.startsWith('combination:')),
    false,
    '组合不应在求解日志里伪装成已求解工况',
  )
  assert.doesNotMatch(solveEntry.message, /按需派生/)

  // 结束条目：含耗时/未运行数与 warning 计数，但不向用户播报内部哈希或
  // 组合派生策略；级别升为 warn。
  const final = logs.at(-1)
  assert.equal(final?.scope, 'run')
  assert.equal(final?.level, 'warn')
  assert.match(final?.message ?? '', /求解完成/)
  assert.match(final?.message ?? '', /总耗时 40 ms/)
  assert.match(final?.message ?? '', /未运行 1/)
  assert.doesNotMatch(final?.message ?? '', /inputHash/)
  assert.doesNotMatch(final?.message ?? '', /按需派生/)
})

test('run onLog：部分求解时未选中的 not-run 工况不刷警告，也不计入未运行数', async () => {
  const { workbench, solvers, advance } = createHarness()
  const solver = fakeSolver({
    solve: async () => ({
      ...loggedResult('fake'),
      problems: {},
      combinations: {},
    }),
  })
  solvers.register(solver)
  workbench.open(loadedDocument())

  const logs: SolveLogEntry[] = []
  const running = workbench.run({
    caseNames: ['恒载'],
    onLog: (entry) => logs.push(entry),
  })
  advance(40)
  await running

  // 未选中的风载在状态表里是 not-run，但本次根本没有请求它：不生成结束警告。
  assert.equal(logs.some((entry) => entry.scope === 'case:风载'), false)
  const final = logs.at(-1)
  assert.equal(final?.scope, 'run')
  assert.equal(final?.level, 'info')
  assert.match(final?.message ?? '', /未运行 0/)
  assert.doesNotMatch(final?.message ?? '', /求解器未给出原因/)
})

test('run onLog：回调抛错不影响求解（观测层失败不改结论）', async () => {
  const { workbench, solvers } = createHarness()
  solvers.register(fakeSolver())
  workbench.open(beamDocument())

  const run = await workbench.run({
    onLog: () => {
      throw new Error('日志通道已断开')
    },
  })
  assert.equal(run.solverId, 'fake')
  assert.ok(workbench.result() !== undefined, '回调抛错不能阻止结果缓存')
})

test('run onLog：失败时最后一条 error 带服务端完整原文', async () => {
  const { workbench, solvers } = createHarness()
  solvers.register(
    fakeSolver({
      solve: async () => {
        throw new Error('构件 #7 的截面不存在：请先在定义页补上截面。')
      },
    }),
  )
  workbench.open(beamDocument())

  const logs: SolveLogEntry[] = []
  await assert.rejects(
    workbench.run({ onLog: (entry) => logs.push(entry) }),
    /构件 #7/,
  )
  const errorEntry = logs.find((entry) => entry.level === 'error')
  assert.ok(errorEntry)
  assert.match(errorEntry.message, /构件 #7 的截面不存在/)
})


test('solving 观测位：run 期间 true，edit / 并发 run 用同一类"正在计算"原文拒绝', async () => {
  const { workbench, solvers } = createHarness()
  const gate = deferred()
  solvers.register(gatedSolver(gate.promise))
  workbench.open(beamDocument())

  const running = workbench.run()
  // 让 #execute 跑到 solver.solve 的 await 上：此时 pending 已经挂上。
  await Promise.resolve()
  assert.equal(workbench.solving, true)

  assert.throws(() => workbench.edit(() => {}), /正在计算（已/) 
  await assert.rejects(workbench.run(), /已有一次计算在进行/)
  await assert.rejects(workbench.runStaged(), /已有一次计算在进行/)

  gate.release()
  await running
  assert.equal(workbench.solving, false)
  assert.doesNotThrow(() => workbench.edit(() => {}))
})

/* ─────────────── 按 revision 缓存的派生出口（P4 Phase 0） ─────────────── */

test('revision：未打开为 undefined；打开后有号；编辑换号；换文档再换号', () => {
  const { workbench } = createHarness()
  assert.equal(workbench.revision(), undefined, '没有文档就没有版本号')

  workbench.open(beamDocument())
  const opened = workbench.revision()
  assert.ok(typeof opened === 'number' && opened > 0, '打开文档后必须给出正整数修订号')

  workbench.edit((store) => store.addJoint([9, 9, 9]))
  const edited = workbench.revision()
  assert.ok(edited !== undefined && edited > opened, '编辑后修订号必须前进')

  // 打开另一份文档 = 换仓库：修订号来自进程级发号器，不会与旧仓库相同。
  workbench.open(beamDocument())
  const reopened = workbench.revision()
  assert.ok(reopened !== undefined && reopened > edited, '换文档后修订号必须前进（全局唯一）')
})

test('derivation / derivedModel：同一 revision 共用同一份 IR 缓存，编辑后必换新 IR', () => {
  const { workbench } = createHarness()
  workbench.open(beamDocument())

  const first = workbench.derivedModel()
  assert.ok(first !== undefined)
  const firstDerivation = workbench.derivation()
  assert.equal(first.model, firstDerivation.model, 'derivedModel 与 derivation 共用同一次派生')

  const second = workbench.derivedModel()
  assert.ok(second !== undefined)
  assert.equal(second.model, first.model, '同一 revision 的第二次读必须命中缓存（同一 IR 对象）')
  assert.equal(workbench.derivation(), firstDerivation, '完整派生结果也只算一次')

  // 编辑换号 → 缓存必须失效；不能返回编辑前的 IR 对象。
  workbench.edit((store) => store.addJoint([9, 9, 9]))
  const afterEdit = workbench.derivedModel()
  assert.ok(afterEdit !== undefined)
  assert.notEqual(afterEdit.model, first.model, '编辑后不得复用旧 IR')
  assert.notEqual(workbench.derivation(), firstDerivation)

  // 换文档同样换号；即使两份文档形状相同，也不能把旧仓库的 IR 当答案。
  workbench.open(beamDocument())
  const afterOpen = workbench.derivedModel()
  assert.ok(afterOpen !== undefined)
  assert.notEqual(afterOpen.model, afterEdit.model)
})

test('derivation：打开时复用 store 构造派生，编辑后只读出口再派生一次', () => {
  const { workbench } = createHarness()
  workbench.open(beamDocument())

  // 计数桩：打开时 store 的构造函数已经派生过一次（依赖图需要），`open()`
  // 把那份结果接到本服务的缓存；首次读路径不应再跑一遍 `deriveReadOnly`。
  const originalDeriveReadOnly = StructModelStore.prototype.deriveReadOnly
  let readOnlyDerivations = 0
  StructModelStore.prototype.deriveReadOnly = function (
    this: StructModelStore,
    rules?: Parameters<StructModelStore['deriveReadOnly']>[0],
  ) {
    readOnlyDerivations += 1
    return originalDeriveReadOnly.call(this, rules)
  }
  try {
    const opened = workbench.derivation()
    assert.equal(readOnlyDerivations, 0, '打开时已有的派生结果不得重算')
    assert.ok((opened.model.elements ?? []).length > 0)

    // 编辑换 revision 后缓存失效；首次读路径必须重新派生，且仍直接消费 v8
    //（`snapshot()` 已删除，不可能再投影一份 v6 文档）。
    workbench.edit((store) => store.addJoint([9, 9, 9]))
    workbench.derivation()
    assert.equal(readOnlyDerivations, 1, '编辑后的首次只读派生恰好一次')
  } finally {
    StructModelStore.prototype.deriveReadOnly = originalDeriveReadOnly
  }
})

test('derivation：analysisBlocked 时抛可操作错误；derivedModel 仍折成 undefined', () => {
  const { workbench } = createHarness()
  // 负 E 是内容层 error：editable 打开 → 只能编辑、不能分析。
  workbench.open(
    beamDocument({
      materials: [
        { ...MATERIAL, id: MATERIAL_ID, elastic: { ...MATERIAL.elastic, E: -1 } },
      ],
    }),
    { mode: 'editable' },
  )
  assert.equal(workbench.analysisBlocked(), true)
  assert.equal(workbench.derivedModel(), undefined, '只读查询不抛异常')
  assert.throws(() => workbench.derivation(), /analysis-blocked|不能分析|只能编辑/)
})

test('resultCacheBinding：返回 guid 与当前 inputHash，与读路径同一判据', () => {
  const { workbench } = createHarness()
  const document = beamDocument()
  workbench.open(document)

  const binding = workbench.resultCacheBinding()
  const derived = workbench.derivedModel()
  assert.ok(binding !== undefined)
  assert.ok(derived !== undefined)
  assert.equal(binding.guid, document.guid)
  assert.equal(binding.inputHash, hashCaseAnalysisModel(derived.model))

  // 编辑换 revision：绑定必须跟着换，不能继续用旧 IR 的哈希。
  workbench.edit((store) =>
    store.updateMaterial(MATERIAL_ID, { ...MATERIAL, name: 'C35-改名' }),
  )
  const afterEdit = workbench.resultCacheBinding()
  assert.ok(afterEdit !== undefined)
  assert.notEqual(afterEdit.inputHash, binding.inputHash)
})

test('openIssues：返回打开决策清单；未打开时显式失败', () => {
  const { workbench } = createHarness()
  assert.throws(() => workbench.openIssues(), /还没有打开文档/)

  workbench.open(beamDocument({ specializations: ['multistory'] }))
  assert.ok(
    workbench.openIssues().some((issue) => issue.code === 'specialization-missing'),
    '未注入特化的打开决策清单必须点名缺特化',
  )
})

/* ─────────────── 校验缓存：同一 revision 只校验一次（P6 Phase 0b） ─────────────── */

test('校验缓存（ADR-0097 双槽）：open 走编辑快速槽，首次 check 走完整槽一次，随后同 revision 全命中完整槽', () => {
  const { workbench } = createHarness()
  workbench.open(beamDocument())

  // 打开时事件校验走编辑快速槽（deferLoadTransferGeometry: true）：文档校验 1 次、IR 还没校验过。
  const opened = workbench.validationCacheStats()
  assert.equal(opened.document.validations, 1, 'open 的事件校验在快速槽算 1 次')
  assert.equal(opened.analysis.validations, 0, '还没派生就不该校验 IR')

  // 第一次 check() 必须进独立完整校验槽重算（绝不借用跳过导荷预检的快速槽结论）。
  assert.equal(workbench.check().ok, true)
  const afterFirstCheck = workbench.validationCacheStats()
  assert.equal(afterFirstCheck.document.validations, 2, '首次 check() 在完整校验槽独立计算一次')
  assert.equal(afterFirstCheck.document.hits, opened.document.hits, '完整槽首次计算是 miss 而非 hit')

  // 同一 revision 再次 check() 命中完整槽缓存。
  assert.equal(workbench.check().ok, true)
  const afterSecondCheck = workbench.validationCacheStats()
  assert.equal(afterSecondCheck.document.validations, 2, '第二次 check() 命中完整槽不重算')
  assert.equal(afterSecondCheck.document.hits, afterFirstCheck.document.hits + 1)

  const first = workbench.derivedModel()
  assert.ok(first !== undefined)
  const afterFirst = workbench.validationCacheStats()
  assert.equal(afterFirst.document.validations, 2, 'derivedModel 复用完整槽校验结论，不重跑文档校验')
  assert.equal(afterFirst.analysis.validations, 1, 'IR 校验恰好一次')

  // 第二次读：两级都命中，`validations` 一个都不增加。
  const second = workbench.derivedModel()
  assert.ok(second !== undefined)
  assert.equal(second.model, first.model, '同一 revision 复用同一份 IR')
  const afterSecond = workbench.validationCacheStats()
  assert.equal(afterSecond.document.validations, 2, '文档完整校验不得重跑')
  assert.equal(afterSecond.analysis.validations, 1, 'IR 校验不得重跑')
  assert.equal(afterSecond.document.hits, afterFirst.document.hits + 1)
  assert.equal(afterSecond.analysis.hits, afterFirst.analysis.hits + 1)
})

test('校验缓存：编辑换 revision 后快速槽与完整槽各自对新 revision 重算一次', () => {
  const { workbench } = createHarness()
  workbench.open(beamDocument())
  workbench.derivedModel()
  const before = workbench.validationCacheStats()

  workbench.edit((store) => store.addJoint([9, 9, 9]))
  const afterEditEvent = workbench.validationCacheStats()
  assert.equal(
    afterEditEvent.document.validations,
    before.document.validations + 1,
    'edit 事件本身在快速校验槽对新 revision 只算 1 次（不跑导荷几何预检）',
  )

  const afterEditDerived = workbench.derivedModel()
  assert.ok(afterEditDerived !== undefined)
  const after = workbench.validationCacheStats()
  assert.equal(
    after.document.validations,
    before.document.validations + 2,
    '新 revision 首次分析读取在完整槽再算 1 次（快速槽 +1、完整槽 +1）',
  )
  assert.equal(
    after.analysis.validations,
    before.analysis.validations + 1,
    '新 revision 的 IR 必须重新校验',
  )

  // 完整槽已为当前 revision 算过：紧接着 check() 直接命中完整槽，不再重算。
  workbench.check()
  assert.equal(workbench.validationCacheStats().document.validations, after.document.validations)
})

test('校验缓存：坏文档（error）结论在完整槽也被缓存，derivedModel 始终 undefined', () => {
  const { workbench } = createHarness()
  workbench.open(beamDocument())
  // 负 E 是内容层 error：编辑本身成功，新 revision 的结论是"不能分析"。
  workbench.edit((store) => store.updateMaterial(MATERIAL_ID, invalidMaterial()))

  assert.equal(workbench.derivedModel(), undefined, '文档 error → 只读出口没有可分析模型')
  const first = workbench.validationCacheStats()
  assert.equal(
    first.document.validations,
    3,
    'open 快速槽 1 次 + edit 快速槽 1 次 + 当前 revision 完整槽 1 次 = 3 次',
  )

  assert.equal(workbench.check().ok, false, '完整槽的结论仍然是"文档不合法"')
  assert.equal(workbench.derivedModel(), undefined)
  const second = workbench.validationCacheStats()
  assert.equal(second.document.validations, 3, '坏文档的完整槽 error 结论命中缓存，不得重算')
  assert.equal(second.document.hits, first.document.hits + 2, 'check() 与 derivedModel 都命中完整槽')
  assert.equal(second.analysis.validations, 0, '文档层就失败了，IR 校验不该被调用')

  // 修回输入 → 新 revision → 快速槽与完整槽各重算一次并恢复可分析模型。
  workbench.edit((store) => store.updateMaterial(MATERIAL_ID, MATERIAL))
  assert.ok(workbench.derivedModel() !== undefined)
  const fixed = workbench.validationCacheStats()
  assert.equal(fixed.document.validations, 5)
  assert.equal(fixed.analysis.validations, 1)
})

test('校验缓存：撤销 / 重做（换新 revision）后快速槽与完整槽都重新校验', () => {
  const { workbench } = createHarness()
  workbench.open(beamDocument())
  // 撤销栈里保存的是**快照**，这也是 `struct-undo.ts` 恢复文档的方式。
  const beforeEdit = workbench.document()
  workbench.derivedModel()
  const afterOpen = workbench.validationCacheStats()

  workbench.edit((store) => store.addJoint([9, 9, 9]))
  const afterChanged = workbench.document()
  workbench.derivedModel()
  const afterEdit = workbench.validationCacheStats()

  // 撤销 = 用上一版快照重新 open（preserveResults 对应 struct-undo 的恢复口径）。
  workbench.open(beforeEdit, { mode: 'editable', preserveResults: true })
  assert.ok(workbench.derivedModel() !== undefined)
  const afterUndo = workbench.validationCacheStats()
  assert.equal(
    afterUndo.document.validations,
    afterEdit.document.validations + 2,
    '撤销换新 revision：open 快速槽算 1 次、derivedModel 完整槽算 1 次',
  )
  assert.equal(
    afterUndo.analysis.validations,
    afterEdit.analysis.validations + 1,
    '撤销换新 revision，IR 只重新校验 1 次',
  )
  assert.ok(afterUndo.document.validations > afterOpen.document.validations)

  // 重做 = 用编辑后的快照重新 open。
  workbench.open(afterChanged, { mode: 'editable', preserveResults: true })
  assert.ok(workbench.derivedModel() !== undefined)
  const afterRedo = workbench.validationCacheStats()
  assert.equal(afterRedo.document.validations, afterUndo.document.validations + 2)
  assert.equal(afterRedo.analysis.validations, afterUndo.analysis.validations + 1)
})

test('校验分层安全底线（ADR-0097）：导荷切分冲突不进编辑快速校验，但 check()/derivedModel() 完整门禁照样拦截', () => {
  const virtualSection = {
    id: 'sec-u2f-v',
    name: '虚面 t=0.1mm',
    family: 'surface' as const,
    kind: 'uniform' as const,
    parts: [
      { id: 'part-1', role: 'concrete' as const, materialId: MATERIAL_ID, shape: 'rect' as const, width: 0.0001, height: 0.0001 },
    ],
    thickness: 0.0001,
  }
  const frameAt = (id: number, x0: number, y0: number, x1: number, y1: number, segments?: number) => ({
    id,
    kind: 'frame' as const,
    sectionId: SECTION_ID,
    points: [
      [x0, y0, 0],
      [x1, y1, 0],
    ] as [number, number, number][],
    ...(segments === undefined ? {} : { segments }),
  })
  const doc = beamDocument({
    nextId: 40,
    members: [
      frameAt(10, 0, 0, 4, 0, 2), // 边梁显式 segments=2，与双向导荷切分冲突
      frameAt(11, 4, 0, 4, 4),
      frameAt(12, 4, 4, 0, 4),
      frameAt(13, 0, 4, 0, 0),
      {
        id: 20,
        kind: 'surface' as const,
        sectionId: 'sec-u2f-v',
        surface: { behavior: 'none' as const },
        points: [
          [0, 0, 0],
          [4, 4, 0],
        ] as [number, number, number][],
        corners: [
          [0, 0, 0],
          [4, 0, 0],
          [4, 4, 0],
          [0, 4, 0],
        ] as [number, number, number][],
      },
    ],
    surfaceSections: [virtualSection],
    patterns: [
      {
        id: 30,
        name: '双向虚面荷载',
        kind: 'dead',
        loads: [
          {
            kind: 'surface',
            member: 20,
            direction: 'gravity',
            q: 10000,
            transfer: { target: 'frames', distribution: 'two-way' },
          },
        ],
      },
    ],
    loadCases: [], // 尚未被任何工况引用 → 导荷切分预检本就不触发
  })

  const { workbench } = createHarness()
  workbench.open(doc)
  assert.equal(workbench.check().ok, true, '未引用荷载样式时完整校验通过')

  // 模拟 AI / 用户新增一条引用该双向虚面荷载的工况：编辑本身成功，快速校验不跑导荷切分几何预检。
  workbench.edit((store) =>
    store.addCase({
      name: 'D',
      type: 'linear-static',
      loads: [{ pattern: '双向虚面荷载', factor: 1 }],
      spec: { type: 'linear-static' },
    } as Parameters<typeof store.addCase>[0]),
  )
  assert.ok(
    !workbench.documentIssues().some((issue) => issue.code === 'member-segments-load-only-split-conflict'),
    '编辑事件的快速校验槽不应报告导荷切分几何冲突（ADR-0097 延迟到分析前）',
  )

  // 分析门禁完整校验槽独立重跑完整 validateDocumentForOpen：必须如实抓到导荷切分冲突！
  const fullReport = workbench.check()
  assert.equal(fullReport.ok, false, 'check() 必须走完整校验槽报告导荷切分冲突，绝不能借用编辑快速槽缓存')
  assert.ok(
    fullReport.issues.some(
      (issue) => issue.code === 'member-segments-load-only-split-conflict' && issue.severity === 'error',
    ),
    'check() 完整报告应包含 member-segments-load-only-split-conflict',
  )
  assert.equal(workbench.derivedModel(), undefined, '完整门禁有 error 时 derivedModel() 必须返回 undefined')
})

test('校验缓存：后装载特化插件使文档校验失效（活表契约不变）', () => {
  const specializations = new StructSpecializationRegistry()
  const { workbench } = createHarness({ specializations })
  workbench.open(beamDocument({ specializations: ['multistory'] }))

  assert.ok(
    workbench.check().issues.some((issue) => issue.code === 'specialization-missing'),
    '没装特化时如实报告',
  )
  const before = workbench.validationCacheStats()

  // 后装载特化：revision 不变，但注册表指纹变了 → 文档校验必须重跑。
  const dispose = specializations.register({ id: 'multistory', label: '多高层' })
  const afterInstall = workbench.check()
  assert.equal(
    afterInstall.issues.some((issue) => issue.code === 'specialization-missing'),
    false,
    '后装的特化必须立即被 check() 看见',
  )
  const after = workbench.validationCacheStats()
  assert.equal(
    after.document.validations,
    before.document.validations + 1,
    '注册表变化必须使缓存失效',
  )
  dispose()
})

test('closeDocument：清空当前文档与缓存，未打开时幂等，可重新 open（ADR-0078 M3）', async () => {
  const { workbench } = createHarness()
  // 未打开文档时幂等
  workbench.closeDocument()
  assert.equal(workbench.revision(), undefined)

  workbench.open(beamDocument())
  assert.ok(workbench.revision() !== undefined)
  assert.ok(workbench.derivedModel() !== undefined)

  workbench.closeDocument()
  assert.equal(workbench.revision(), undefined)
  assert.equal(workbench.derivedModel(), undefined)
  assert.equal(workbench.result(), undefined)
  assert.equal(workbench.analysisBlocked(), false)
  assert.throws(() => workbench.document(), /尚未打开|没有打开/)

  // 关闭后可以再次正常打开新文档
  workbench.open(beamDocument())
  assert.ok(workbench.revision() !== undefined)
})
