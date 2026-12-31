/**
 * 测试夹具：最小但结构正确的铝合金框架文档 + 求解结果 + 派生模型。
 * 只用于测试（假结果把端力钉到精确输入上）。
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

import type { AluminumAnalysisPort, AluminumAnalysisRun, AluminumDerivedModel } from './design.ts'

export type LocalTuple = readonly [
  number, number, number, number, number, number,
  number, number, number, number, number, number,
]

/**
 * H 200×150×10×12、6061-T6、全截面有效（弱硬化：翼缘 (150-10)/2/12=5.83<6ε，
 * 腹板 (200-24)/10=17.6<21.5ε）。柱 4 m、梁 6 m。
 */
export function testDocument(): ProjectDocumentV8 {
  const frameSections: FrameSection[] = [
    {
      id: 'sec-10',
      name: 'H200×150×10×12',
      family: 'frame',
      kind: 'uniform',
      parts: [
        {
          id: 'part-1',
          role: 'other',
          materialId: 'mat-20',
          shape: 'I',
          height: 0.2,
          flangeWidth: 0.15,
          webThickness: 0.01,
          flangeThickness: 0.012,
          bottomFlangeWidth: 0.15,
          bottomFlangeThickness: 0.012,
        },
      ],
    },
  ]
  const materials: StructMaterial[] = [
    {
      id: 'mat-20',
      name: '6061-T6',
      kind: 'aluminum',
      grade: '6061-T6',
      elastic: { E: 7e7, nu: 0.3, density: 2700 / 9.80665 },
      design: { fy: 240000, fu: 265000 },
    },
  ]
  const joints: Joint[] = [
    { id: 1, coords: [0, 0, 0] },
    { id: 2, coords: [0, 0, 4] },
    { id: 3, coords: [6, 0, 4] },
  ]
  const members: DocumentMemberV8[] = [
    { id: 1, kind: 'frame', name: '柱-1', joints: [1, 2], sectionId: 'sec-10' },
    { id: 2, kind: 'frame', name: '梁-1', joints: [2, 3], sectionId: 'sec-10' },
  ]
  return {
    formatVersion: FORMAT_VERSION,
    guid: 'test-aluminum-doc',
    name: '铝合金手算例题',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: ['GB 50429-2007'],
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

function endForcesTable(column: LocalTuple, beam: LocalTuple): NonNullable<CaseResult['localEndForces']> {
  return {
    values: Float64Array.from([...column, ...beam]),
    offsets: Uint32Array.from([0, 12, 24]),
    elementIds: Uint32Array.from([1, 2]),
    bases: ['local', 'local'],
    types: ['frame3d', 'frame3d'],
  }
}

/** C1：柱 N=−200 kN、Mx=20 kN·m；梁 N=+100 kN、Mx=30 kN·m（拉弯）。 */
export const C1_COLUMN: LocalTuple = [200e3, 0, 0, 0, 0, -20e3, -200e3, 0, 0, 0, 0, 20e3]
export const C1_BEAM: LocalTuple = [-100e3, 0, 0, 0, 0, -30e3, 100e3, 0, 0, 0, 0, 30e3]
/** C2：柱 N=−150 kN、My=10 kN·m（仅绕弱轴）；梁零内力。 */
export const C2_COLUMN: LocalTuple = [150e3, 0, 0, 0, -10e3, 0, -150e3, 0, 0, 0, 10e3, 0]
export const C2_BEAM: LocalTuple = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]

export function testRun(
  inputHash = 'hash-aluminum-1',
  column: LocalTuple = C1_COLUMN,
  beam: LocalTuple = C1_BEAM,
): AluminumAnalysisRun {
  const result: SolveResult = {
    cases: {},
    combinations: {
      C1: { localEndForces: endForcesTable(column, beam) },
      C2: { localEndForces: endForcesTable(C2_COLUMN, C2_BEAM) },
    },
    provenance: { solverId: 'test', inputHash, elapsedMs: 1, ranAt: new Date(0).toISOString() },
    statuses: {},
    problems: {},
  } as unknown as SolveResult
  return { inputHash, result }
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
 * `min` / `max` 传 `null` 表示该支**没有局部端力**。缺省 min=C1、max=C2。
 */
export function testEnvelopeRun(
  options: {
    readonly inputHash?: string
    readonly min?: EnvelopeTuples | null
    readonly max?: EnvelopeTuples | null
  } = {},
): AluminumAnalysisRun {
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
 * 用真实 `combineCaseResultsWithResponseSpectrum` 生成含 RSA 的包络组合。
 * min/max 由静力结果与反应谱正幅值在原始 12 元组上逐分量 S±R 生成；
 * 它们本身不是静力平衡状态，设计插件必须先拆 S/R 再采样。
 */
export function testAmplitudeEnvelopeRun(options: {
  readonly staticTuples?: EnvelopeTuples
  readonly amplitude: EnvelopeTuples
  readonly inputHash?: string
}): AluminumAnalysisRun {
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

export function testDerived(): AluminumDerivedModel {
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

export function fakeAnalysis(options: {
  readonly document?: ProjectDocumentV8
  readonly run?: AluminumAnalysisRun | undefined
  readonly derived?: AluminumDerivedModel | undefined
} = {}): AluminumAnalysisPort & {
  documentValue: ProjectDocumentV8
  runValue: AluminumAnalysisRun | undefined
  derivedValue: AluminumDerivedModel | undefined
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
