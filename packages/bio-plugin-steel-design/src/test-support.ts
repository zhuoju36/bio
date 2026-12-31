/**
 * 测试夹具：一份最小但**结构正确**的钢框架文档 + 求解结果 + 派生模型。
 *
 * 只用于测试。刻意不调用 `StructModelStore` / 求解器：设计站要验证的是
 * 「读已有结果 → 采样 → 公式」，不是再派生一遍；用假结果可以把端力/组合
 * 钉到精确的手算输入上。
 *
 * 文档对象用 `as unknown as ProjectDocumentV8` 收窄：本夹具只填设计站真正读的
 * 字段，不复制整份 schema（那会让夹具随 schema 升版漂移，且与设计逻辑无关）。
 */

import {
  combineCaseResultsWithResponseSpectrum,
  FORMAT_VERSION,
  CONVENTIONS,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisElement,
  AnalysisModel,
  AnalysisNode,
  CaseResult,
  DocumentMemberV8,
  EnvelopeCaseResult,
  FrameSection,
  Joint,
  ProjectDocumentV8,
  SolveResult,
  SpectrumOutcome,
  StructMaterial,
} from '@building-in-one/bio-struct-analysis'

import type { SteelAnalysisPort, SteelAnalysisRun, SteelDerivedModel } from './design.ts'

/** 12 元组端力（局部坐标，i 端 + j 端）。 */
export type LocalTuple = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
]

/** 一根 H 柱 + 一根水平梁。 */
export function testDocument(): ProjectDocumentV8 {
  const frameSections: FrameSection[] = [
    {
      id: 'sec-10',
      name: 'H400×300×10×16',
      family: 'frame',
      kind: 'uniform',
      parts: [
        {
          id: 'part-1',
          role: 'steel',
          materialId: 'mat-20',
          shape: 'I',
          height: 0.4,
          flangeWidth: 0.3,
          webThickness: 0.01,
          flangeThickness: 0.016,
          bottomFlangeWidth: 0.3,
          bottomFlangeThickness: 0.016,
        },
      ],
    },
  ]
  const materials: StructMaterial[] = [
    {
      id: 'mat-20',
      name: 'Q355',
      kind: 'steel',
      grade: 'Q355',
      elastic: { E: 2.06e8, nu: 0.3, density: 7850 / 9.80665 },
    },
  ]
  // v7：几何唯一来源是 joints；构件只存 joint 引用。
  const joints: Joint[] = [
    { id: 1, coords: [0, 0, 0] },
    { id: 2, coords: [0, 0, 4] },
    { id: 3, coords: [6, 0, 4] },
  ]
  const members: DocumentMemberV8[] = [
    {
      id: 1,
      kind: 'frame',
      name: '柱-1',
      joints: [1, 2],
      sectionId: 'sec-10',
    },
    {
      id: 2,
      kind: 'frame',
      name: '梁-1',
      joints: [2, 3],
      sectionId: 'sec-10',
    },
  ]
  return {
    formatVersion: FORMAT_VERSION,
    guid: 'test-steel-doc',
    name: '钢结构手算例题',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: ['GB 50017-2017'],
    nextId: 30,
    nextJointId: 4,
    joints,
    members,
    frameSections,
    surfaceSections: [],
    materials,
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [
      { name: 'C1', kind: 'linear-add', factors: { L1: 1 } },
      { name: 'C2', kind: 'linear-add', factors: { L1: 1 } },
    ],
    analysisConfig: {
      discretization: { segmentsPerMember: 1 },
      assumptions: { shearDeformation: false, geometricallyNonlinear: false },
    },
  } as unknown as ProjectDocumentV8
}

/** 端力表（两个单元：柱 1、梁 2）。 */
function endForcesTable(column: LocalTuple, beam: LocalTuple): NonNullable<CaseResult['localEndForces']> {
  return {
    values: Float64Array.from([...column, ...beam]),
    offsets: Uint32Array.from([0, 12, 24]),
    elementIds: Uint32Array.from([1, 2]),
    bases: ['local', 'local'],
    types: ['frame3d', 'frame3d'],
  }
}

/**
 * 手算例题 1/3 的组合 C1：
 *  - 柱：N=−800 kN、Mx=+120 kN·m（两端同号，βmx=βtx=1）；
 *  - 梁：N=+300 kN、Mx=+100 kN·m（拉弯强度）。
 */
const C1_COLUMN: LocalTuple = [800e3, 0, 0, 0, 0, -120e3, -800e3, 0, 0, 0, 0, 120e3]
const C1_BEAM: LocalTuple = [-300e3, 0, 0, 0, 0, -100e3, 300e3, 0, 0, 0, 0, 100e3]

/**
 * 手算例题 2 的组合 C2：柱 N=−600 kN、Mx=+80 kN·m、My=+30 kN·m（双向压弯）。
 * 梁在该组合下零内力（避免把梁的 D/C 混进柱的控制项）。
 */
const C2_COLUMN: LocalTuple = [600e3, 0, 0, 0, -30e3, -80e3, -600e3, 0, 0, 0, 30e3, 80e3]
const C2_BEAM: LocalTuple = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]

/** 假求解结果：两条组合。 */
export function testRun(
  inputHash = 'hash-steel-1',
  column: LocalTuple = C1_COLUMN,
  beam: LocalTuple = C1_BEAM,
  beamC2: LocalTuple = C2_BEAM,
): SteelAnalysisRun {
  const result: SolveResult = {
    cases: {},
    combinations: {
      C1: { localEndForces: endForcesTable(column, beam) },
      C2: { localEndForces: endForcesTable(C2_COLUMN, beamC2) },
    },
    provenance: { solverId: 'test', inputHash, elapsedMs: 1, ranAt: new Date(0).toISOString() },
    statuses: {},
    problems: {},
  } as unknown as SolveResult
  return { inputHash, result }
}

/**
 * 规模夹具：`memberCount` 根 frame 构件（全部复用最小模型的两结点与同一截面）
 * × `combinationCount` 条组合。只用于触发默认范围保护（B-13），不真的求解。
 */
export function testScaledDocument(memberCount: number, combinationCount: number): ProjectDocumentV8 {
  const base = testDocument()
  const template = base.members[0]
  if (template === undefined) throw new Error('testDocument 必须至少有一根构件')
  const members: DocumentMemberV8[] = Array.from({ length: memberCount }, (_, index) => ({
    ...template,
    id: index + 1,
    name: `构件-${index + 1}`,
  }))
  return {
    ...base,
    members,
    loadCombinations: Array.from({ length: combinationCount }, (_, index) => ({
      name: `C${index + 1}`,
      kind: 'linear-add' as const,
      factors: { L1: 1 },
    })),
  } as unknown as ProjectDocumentV8
}

/** 带一条含反应谱包络组合 E1 的文档（C1/C2 仍保留，用于对比普通静力组合）。 */
export function testDocumentWithEnvelope(): ProjectDocumentV8 {
  const document = testDocument()
  return {
    ...document,
    loadCombinations: [
      ...document.loadCombinations,
      { name: 'E1', kind: 'linear-add', factors: { L1: 1, RSA1: 1 } },
    ],
  } as ProjectDocumentV8
}

export interface EnvelopeTuples {
  readonly column: LocalTuple
  readonly beam: LocalTuple
}

/**
 * 假求解结果：C1/C2 + 含反应谱的包络组合 E1。
 *
 * `min` / `max` 可分别指定端力元组；传 `null` 表示该支**没有局部端力**
 * （用于验证缺项显式跳过、不补零）。缺省 min=C1 支、max=C2 支。
 */
export function testEnvelopeRun(
  options: {
    readonly inputHash?: string
    readonly min?: EnvelopeTuples | null
    readonly max?: EnvelopeTuples | null
  } = {},
): SteelAnalysisRun {
  const run = testRun(options.inputHash)
  const min = options.min === undefined ? { column: C1_COLUMN, beam: C1_BEAM } : options.min
  const max = options.max === undefined ? { column: C2_COLUMN, beam: C2_BEAM } : options.max
  const minResult: CaseResult =
    min === null ? {} : { localEndForces: endForcesTable(min.column, min.beam) }
  const maxResult: CaseResult =
    max === null ? {} : { localEndForces: endForcesTable(max.column, max.beam) }
  const envelope: EnvelopeCaseResult = {
    kind: 'envelope',
    min: minResult,
    max: maxResult,
    governing: maxResult,
    sources: [
      { name: 'L1', factor: 1, kind: 'static' },
      { name: 'RSA1', factor: 1, kind: 'response-spectrum' },
    ],
    omissions: [],
  }
  return {
    inputHash: run.inputHash,
    result: {
      ...run.result,
      combinations: { ...run.result.combinations, E1: envelope },
    },
  }
}

/**
 * 用真实 `combineCaseResultsWithResponseSpectrum` 生成的包络组合结果。
 *
 * 与 `testEnvelopeRun` 的手写 min/max 不同，这里的 min/max 由静力结果与
 * 反应谱正幅值在**原始 12 元组**上逐分量 S±R 生成，min/max 本身不是平衡状态。
 * 设计插件必须拆 S/R 后才能通过静力闭合检查。
 */
export function testAmplitudeEnvelopeRun(options: {
  readonly staticTuples?: EnvelopeTuples
  readonly amplitude: EnvelopeTuples
  readonly inputHash?: string
}): SteelAnalysisRun {
  const run = testRun(options.inputHash)
  const staticTuples = options.staticTuples ?? { column: C1_COLUMN, beam: C1_BEAM }
  const staticResult: CaseResult = {
    localEndForces: endForcesTable(staticTuples.column, staticTuples.beam),
  }
  const amplitudeTable = endForcesTable(options.amplitude.column, options.amplitude.beam)
  const spectrum: SpectrumOutcome = {
    method: 'SRSS',
    dampingRatio: 0.05,
    modesUsed: 1,
    massRatioByDir: [1, 0, 0],
    targetMassRatio: 0.9,
    periodRange: { min: 1, max: 1 },
    byDirection: [],
    combined: Float64Array.from(Array.from(amplitudeTable.values)),
    directionalFactors: [{ dir: 0, factor: 1 }],
    warnings: [],
    amplitude: { endForces: amplitudeTable, omissions: [] },
  }
  const envelope = combineCaseResultsWithResponseSpectrum(
    { name: 'E1', kind: 'linear-add', factors: { L1: 1, RSA1: 1 } },
    { staticResults: { L1: staticResult }, spectra: { RSA1: spectrum } },
  )
  return {
    inputHash: run.inputHash,
    result: {
      ...run.result,
      combinations: { ...run.result.combinations, E1: envelope },
    },
  }
}

/** 假派生模型：两个 frame3d 单元，共享中间结点。 */
export function testDerived(): SteelDerivedModel {
  const nodes: AnalysisNode[] = [
    { id: 1, coords: [0, 0, 0] },
    { id: 2, coords: [0, 0, 4] },
    { id: 3, coords: [6, 0, 4] },
  ]
  const elements: AnalysisElement[] = [
    { id: 1, type: 'frame3d', nodes: [1, 2] },
    { id: 2, type: 'frame3d', nodes: [2, 3] },
  ]
  // 文档里 C1/C2 引用 L1、E1（含反应谱）引用 L1+RSA1；派生模型必须能按
  // 工况名给出它们真正施加的 elementLoads。夹具没有荷载，L1 为空。
  const model: AnalysisModel = {
    dofs: 6,
    nodes,
    elements,
    cases: [
      { name: 'L1', type: 'linear-static', spec: { type: 'linear-static' }, elementLoads: [] },
      { name: 'RSA1', type: 'response-spectrum', spec: { type: 'response-spectrum' } },
    ] as unknown as NonNullable<AnalysisModel['cases']>,
  }
  return {
    model,
    memberToElements: new Map([
      [1, [1]],
      [2, [2]],
    ]),
  }
}

/** 可变分析端口：测试里可以替换结果/文档以验证过期与错误路径。 */
export function fakeAnalysis(options: {
  readonly document?: ProjectDocumentV8
  readonly run?: SteelAnalysisRun | undefined
  readonly derived?: SteelDerivedModel | undefined
} = {}): SteelAnalysisPort & {
  documentValue: ProjectDocumentV8
  runValue: SteelAnalysisRun | undefined
  derivedValue: SteelDerivedModel | undefined
} {
  const port = {
    documentValue: options.document ?? testDocument(),
    runValue: 'run' in options ? options.run : testRun(),
    derivedValue: 'derived' in options ? options.derived : testDerived(),
    document() {
      return port.documentValue
    },
    result() {
      return port.runValue
    },
    derivedModel() {
      return port.derivedValue
    },
  }
  return port
}
