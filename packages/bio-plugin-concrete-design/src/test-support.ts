/**
 * 测试夹具：一份最小但**结构正确**的混凝土框架文档 + 求解结果 + 派生模型。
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

import type { ConcreteAnalysisPort, ConcreteAnalysisRun, ConcreteDerivedModel } from './design.ts'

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

/** 夹具选项。 */
export interface TestDocumentOptions {
  readonly columnSection?: FrameSection
  readonly beamSection?: FrameSection
  readonly material?: StructMaterial
  readonly columnLength?: number
  readonly beamLength?: number
  readonly combinations?: readonly string[]
}

function rectSection(id: string, name: string, materialId: string, b: number, h: number): FrameSection {
  return {
    id,
    name,
    family: 'frame',
    kind: 'uniform',
    parts: [{ id: 'part-1', role: 'concrete', materialId, shape: 'rect', width: b, height: h }],
  }
}

const RECT_COLUMN: FrameSection = rectSection('sec-10', '矩形 500×500', 'mat-20', 0.5, 0.5)
const RECT_BEAM: FrameSection = rectSection('sec-11', '矩形 300×600', 'mat-20', 0.3, 0.6)
const CONCRETE_C30: StructMaterial = {
  id: 'mat-20',
  name: 'C30',
  kind: 'concrete',
  grade: 'C30',
  elastic: { E: 3e7, nu: 0.2, density: 2500 / 9.80665 },
}

/** 一根竖向柱 + 一根水平梁。 */
export function testDocument(options: TestDocumentOptions = {}): ProjectDocumentV8 {
  const columnLength = options.columnLength ?? 3
  const beamLength = options.beamLength ?? 6
  const frameSections: FrameSection[] = [
    options.columnSection ?? RECT_COLUMN,
    options.beamSection ?? RECT_BEAM,
  ]
  const materials: StructMaterial[] = [options.material ?? CONCRETE_C30]
  // v7：几何唯一来源是 joints；构件只存 joint 引用。
  const joints: Joint[] = [
    { id: 1, coords: [0, 0, 0] },
    { id: 2, coords: [0, 0, columnLength] },
    { id: 3, coords: [beamLength, 0, columnLength] },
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
      sectionId: 'sec-11',
    },
  ]
  return {
    formatVersion: FORMAT_VERSION,
    guid: 'test-concrete-doc',
    name: '混凝土手算例题',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: ['GB 50010-2010'],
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
    loadCombinations: (options.combinations ?? ['C1', 'C2']).map((name) => ({
      name,
      kind: 'linear-add' as const,
      factors: {},
    })),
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

/**
 * 组合 C1：
 *  - 柱：N=−800 kN、强轴 Mx 从 i 端 +300 kN·m 线性变到 j 端 +150 kN·m
 *    （两端同号 = 单曲率，M1/M2=0.5；3m 柱 lc/i=20.8 ≤ 34−12×0.5=28，
 *    μ=0.224 ≤ 0.9，满足 6.2.3 全部条件 → 二阶系数=1）；
 *  - 梁：Mx=+200 kN·m（两端同号、无剪力，M 沿杆长常量）。
 *
 * 端力元组 → 截面内力：i 端 N=−tuple[0]、Vv=tuple[1]、Mv=−tuple[4]、Mw=−tuple[5]；
 * j 端 N=tuple[6]、Vv=−tuple[7]、Mv=tuple[10]、Mw=tuple[11]。设计 Mx=Mw、My=Mv。
 * 柱 C1：tuple[0]=+800e3、tuple[1]=−50e3（Vz=−50 kN）、tuple[5]=−300e3、
 * tuple[6]=−800e3、tuple[7]=+50e3、tuple[11]=+150e3；无跨间荷载时
 * Mw_j=Mw_i+Vv·L=300−50×3=150 kN·m，闭合。
 * 梁取 Mx=+200，故 i 端 tuple[5]=−200e3、j 端 tuple[11]=+200e3（同号）。
 */
export const C1_COLUMN: LocalTuple = [
  800e3,
  -50e3,
  0,
  0,
  0,
  -300e3,
  -800e3,
  50e3,
  0,
  0,
  0,
  150e3,
]
export const C1_BEAM: LocalTuple = [0, 0, 0, 0, 0, -200e3, 0, 0, 0, 0, 0, 200e3]

/** 组合 C2：柱 N=−600 kN、Mx 200→100 kN·m（M1/M2=0.5，同样满足 6.2.3）；梁弯矩更小。 */
export const C2_COLUMN: LocalTuple = [
  600e3,
  -100e3 / 3,
  0,
  0,
  0,
  -200e3,
  -600e3,
  100e3 / 3,
  0,
  0,
  0,
  100e3,
]
export const C2_BEAM: LocalTuple = [0, 0, 0, 0, 0, -100e3, 0, 0, 0, 0, 0, 100e3]

/** 假求解结果：两条组合。 */
export function testRun(inputHash = 'hash-concrete-1', column: LocalTuple = C1_COLUMN, beam: LocalTuple = C1_BEAM): ConcreteAnalysisRun {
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

export interface EnvelopeTuples {
  readonly column: LocalTuple
  readonly beam: LocalTuple
}

/**
 * 假求解结果：C1/C2 + 含反应谱的包络组合 E1。
 *
 * `min` / `max` 传 `null` 表示该支**没有局部端力**（验证缺项显式跳过）。
 * 缺省 min=C1 支、max=C2 支。
 */
export function testEnvelopeRun(
  options: {
    readonly inputHash?: string
    readonly column?: LocalTuple
    readonly beam?: LocalTuple
    readonly min?: EnvelopeTuples | null
    readonly max?: EnvelopeTuples | null
  } = {},
): ConcreteAnalysisRun {
  const run = testRun(options.inputHash, options.column, options.beam)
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

/**
 * 用真实 `combineCaseResultsWithResponseSpectrum` 生成含 RSA 的包络组合。
 * min/max 由静力结果与反应谱正幅值在原始 12 元组上逐分量 S±R 生成；
 * 它们本身不是静力平衡状态，设计插件必须先拆 S/R 再采样。
 */
export function testAmplitudeEnvelopeRun(options: {
  readonly staticTuples?: EnvelopeTuples
  readonly amplitude: EnvelopeTuples
  readonly inputHash?: string
}): ConcreteAnalysisRun {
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

/** 假派生模型：两个 frame3d 单元，共享中间结点。 */
export function testDerived(columnLength = 3, beamLength = 6): ConcreteDerivedModel {
  const nodes: AnalysisNode[] = [
    { id: 1, coords: [0, 0, 0] },
    { id: 2, coords: [0, 0, columnLength] },
    { id: 3, coords: [beamLength, 0, columnLength] },
  ]
  const elements: AnalysisElement[] = [
    { id: 1, type: 'frame3d', nodes: [1, 2] },
    { id: 2, type: 'frame3d', nodes: [2, 3] },
  ]
  // 默认夹具的组合（C1/C2）没有引用工况；需要按工况取 elementLoads 的测试
  // 自行替换 cases。
  const model: AnalysisModel = { dofs: 6, nodes, elements, cases: [] }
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
  readonly run?: ConcreteAnalysisRun | undefined
  readonly derived?: ConcreteDerivedModel | undefined
} = {}): ConcreteAnalysisPort & {
  documentValue: ProjectDocumentV8
  runValue: ConcreteAnalysisRun | undefined
  derivedValue: ConcreteDerivedModel | undefined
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
