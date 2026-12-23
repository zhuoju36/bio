/**
 * 测试夹具：一份最小但**结构正确**的木框架文档 + 求解结果 + 派生模型。
 *
 * 只用于测试。刻意不调用 `StructModelStore` / 求解器：设计站要验证的是
 * 「读已有结果 → 采样 → 公式」，用假结果可以把端力/组合钉到精确的手算输入上。
 *
 * 算例：
 *  - 柱 1（L=4m，200×400，TC17）：N=-300 kN、Mx=40 kN·m（恒弯矩）；
 *  - 梁 2（L=6m，200×400，TC17）：简支、局部 v 向均布 10 kN/m，跨中 Mx=45 kN·m；
 *  - C1 = 基本组合，C2 = 标准组合（用于挠度）；两条组合端力相同。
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

import type { TimberAnalysisPort, TimberAnalysisRun, TimberDerivedModel } from './design.ts'

/** 12 元组端力（局部坐标，i 端 + j 端）。 */
export type LocalTuple = readonly [
  number, number, number, number, number, number,
  number, number, number, number, number, number,
]

/** 柱 1：N=-300 kN、Mx=+40 kN·m（i/j 两端同号）。 */
export const COLUMN: LocalTuple = [300e3, 0, 0, 0, 0, -40e3, -300e3, 0, 0, 0, 0, 40e3]
/** 梁 2：简支梁、局部 v 向均布 10 kN/m（i/j 端剪力 ±30 kN、端弯矩 0）。 */
export const BEAM: LocalTuple = [0, 30e3, 0, 0, 0, 0, 0, 30e3, 0, 0, 0, 0]

export interface TestDocumentOptions {
  readonly guid?: string
  readonly materialDesign?: Readonly<Record<string, number>>
  readonly materialGrade?: string
  readonly materialKind?: 'timber' | 'steel'
  readonly sectionWidth?: number
  readonly sectionHeight?: number
  readonly materialE?: number
}

/** 一键生成测试文档。 */
export function testDocument(options: TestDocumentOptions = {}): ProjectDocumentV8 {
  const frameSections: FrameSection[] = [
    {
      id: 'sec-10',
      name: `木梁 ${((options.sectionWidth ?? 0.2) * 1000).toFixed(0)}×${((options.sectionHeight ?? 0.4) * 1000).toFixed(0)}`,
      family: 'frame',
      kind: 'uniform',
      parts: [
        {
          id: 'part-1',
          role: 'other',
          materialId: 'mat-20',
          shape: 'rect',
          width: options.sectionWidth ?? 0.2,
          height: options.sectionHeight ?? 0.4,
        },
      ],
    },
  ]
  const materials: StructMaterial[] = [
    {
      id: 'mat-20',
      name: 'TC17 木材',
      kind: options.materialKind ?? 'timber',
      grade: options.materialGrade ?? 'TC17',
      elastic: { E: options.materialE ?? 1.0e7, nu: 0.3, density: 5.0 },
      ...(options.materialDesign === undefined
        ? {}
        : { design: options.materialDesign as never }),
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
    guid: options.guid ?? 'test-timber-doc',
    name: '木结构手算例题',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: ['GB 50005-2017'],
    nextId: 30,
    nextJointId: 4,
    joints,
    members,
    frameSections,
    surfaceSections: [],
    materials,
    groups: [],
    patterns: [
      {
        id: 1,
        name: '恒载',
        kind: 'dead',
        loads: [{ kind: 'line', member: 2, direction: 'local-v', q: -10e3 }],
      },
    ],
    loadCases: [
      { name: 'D', type: 'linear-static', loads: [{ pattern: '恒载' }], spec: { type: 'linear-static' } },
    ],
    loadCombinations: [
      { name: 'C1', kind: 'linear-add', category: 'fundamental', factors: { D: 1 } },
      { name: 'C2', kind: 'linear-add', category: 'characteristic', factors: { D: 1 } },
    ],
    analysisConfig: {
      discretization: { segmentsPerMember: 1 },
      assumptions: { shearDeformation: false, geometricallyNonlinear: false },
    },
  } as unknown as ProjectDocumentV8
}

function endForcesTable(column: LocalTuple = COLUMN, beam: LocalTuple = BEAM): NonNullable<CaseResult['localEndForces']> {
  return {
    values: Float64Array.from([...column, ...beam]),
    offsets: Uint32Array.from([0, 12, 24]),
    elementIds: Uint32Array.from([1, 2]),
    bases: ['local', 'local'],
    types: ['frame3d', 'frame3d'],
  }
}

/** 假求解结果：C1/C2 两条组合。 */
export function testRun(
  inputHash = 'hash-timber-1',
  column: LocalTuple = COLUMN,
  beam: LocalTuple = BEAM,
): TimberAnalysisRun {
  const result: SolveResult = {
    cases: {},
    combinations: {
      C1: { localEndForces: endForcesTable(column, beam) },
      C2: { localEndForces: endForcesTable(column, beam) },
    },
    provenance: { solverId: 'test', inputHash, elapsedMs: 1, ranAt: new Date(0).toISOString() },
    statuses: {},
    problems: {},
  } as unknown as SolveResult
  return { inputHash, result }
}

/** 带一条含反应谱包络组合 E1 的文档（C1/C2 仍保留，用于对比普通静力组合）。 */
export function testDocumentWithEnvelope(
  category: 'fundamental' | 'characteristic' = 'fundamental',
): ProjectDocumentV8 {
  const document = testDocument()
  return {
    ...document,
    loadCombinations: [
      ...document.loadCombinations,
      { name: 'E1', kind: 'linear-add', category, factors: { D: 1, RSA1: 1 } },
    ],
  } as ProjectDocumentV8
}

export interface EnvelopeTuples {
  readonly column: LocalTuple
  readonly beam: LocalTuple
}

/**
 * 假求解结果：C1/C2 + 含反应谱的包络组合 E1。
 * `min` / `max` 传 `null` 表示该支**没有局部端力**。缺省两支相同（当前夹具端力）。
 */
export function testEnvelopeRun(
  options: {
    readonly inputHash?: string
    readonly min?: EnvelopeTuples | null
    readonly max?: EnvelopeTuples | null
  } = {},
): TimberAnalysisRun {
  const run = testRun(options.inputHash)
  const min = options.min === undefined ? { column: COLUMN, beam: BEAM } : options.min
  const max = options.max === undefined ? { column: COLUMN, beam: BEAM } : options.max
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
      { name: 'D', factor: 1, kind: 'static' },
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

/** 假派生模型：两个 frame3d 单元，共享中间结点。 */
/**
 * 用真实 `combineCaseResultsWithResponseSpectrum` 生成含 RSA 的包络组合。
 * min/max 由静力结果与反应谱正幅值在原始 12 元组上逐分量 S±R 生成；
 * 它们本身不是静力平衡状态，设计插件必须先拆 S/R 再采样。
 */
export function testAmplitudeEnvelopeRun(options: {
  readonly category?: 'fundamental' | 'characteristic'
  readonly staticTuples?: EnvelopeTuples
  readonly amplitude: EnvelopeTuples
  readonly inputHash?: string
}): TimberAnalysisRun {
  const run = testRun(options.inputHash)
  const staticTuples = options.staticTuples ?? { column: COLUMN, beam: BEAM }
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
    { name: 'E1', kind: 'linear-add', factors: { D: 1, RSA1: 1 } },
    { staticResults: { D: staticResult }, spectra: { RSA1: spectrum } },
  )
  return {
    inputHash: run.inputHash,
    result: {
      ...run.result,
      combinations: { ...run.result.combinations, E1: envelope },
    },
  }
}

export function testDerived(): TimberDerivedModel {
  const nodes: AnalysisNode[] = [
    { id: 1, coords: [0, 0, 0] },
    { id: 2, coords: [0, 0, 4] },
    { id: 3, coords: [6, 0, 4] },
  ]
  const elements: AnalysisElement[] = [
    { id: 1, type: 'frame3d', nodes: [1, 2] },
    { id: 2, type: 'frame3d', nodes: [2, 3] },
  ]
  // 文档 D 工况在梁 2 上施加局部 v 向 10 kN/m；派生模型给出求解时真正
  // 施加的 elementLoads（由文档线荷载派生而来）。E1 含反应谱工况 RSA1。
  const model: AnalysisModel = {
    dofs: 6,
    nodes,
    elements,
    cases: [
      {
        name: 'D',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads: [{ element: 2, components: [0, -10e3, 0, 0, 0, 0] }],
      },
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
  readonly run?: TimberAnalysisRun | undefined
  readonly derived?: TimberDerivedModel | undefined
} = {}): TimberAnalysisPort & {
  documentValue: ProjectDocumentV8
  runValue: TimberAnalysisRun | undefined
  derivedValue: TimberDerivedModel | undefined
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
