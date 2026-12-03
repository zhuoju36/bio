/**
 * 测试夹具：一份最小但**结构正确**的钢框架文档 + 求解结果 + 派生模型。
 *
 * 只用于测试。刻意不调用 `StructModelStore` / 求解器：设计站要验证的是
 * 「读已有结果 → 采样 → 公式」，不是再派生一遍；用假结果可以把端力/组合
 * 钉到精确的手算输入上。
 *
 * 文档对象用 `as unknown as ProjectDocumentV7` 收窄：本夹具只填设计站真正读的
 * 字段，不复制整份 schema（那会让夹具随 schema 升版漂移，且与设计逻辑无关）。
 */

import { FORMAT_VERSION_V7, CONVENTIONS } from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisElement,
  AnalysisModel,
  AnalysisNode,
  CaseResult,
  DocumentMemberV7,
  FrameSectionDef,
  Joint,
  MaterialDef,
  ProjectDocumentV7,
  SolveResult,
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
export function testDocument(): ProjectDocumentV7 {
  const frameSections: FrameSectionDef[] = [
    { id: 10, name: 'H400×300×10×16', shape: 'h', params: { h: 0.4, b: 0.3, tw: 0.01, tf: 0.016 } },
  ]
  const materials: MaterialDef[] = [{ id: 20, name: 'Q355', kind: 'steel', E: 2.06e11 }]
  // v7：几何唯一来源是 joints；构件只存 joint 引用。
  const joints: Joint[] = [
    { id: 1, coords: [0, 0, 0] },
    { id: 2, coords: [0, 0, 4] },
    { id: 3, coords: [6, 0, 4] },
  ]
  const members: DocumentMemberV7[] = [
    {
      id: 1,
      kind: 'frame',
      name: '柱-1',
      joints: [1, 2],
      sectionId: 10,
      materialId: 20,
    },
    {
      id: 2,
      kind: 'frame',
      name: '梁-1',
      joints: [2, 3],
      sectionId: 10,
      materialId: 20,
    },
  ]
  return {
    formatVersion: FORMAT_VERSION_V7,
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
    supports: [],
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
  } as unknown as ProjectDocumentV7
}

/** 端力表（两个单元：柱 1、梁 2）。 */
function endForcesTable(column: LocalTuple, beam: LocalTuple): CaseResult['localEndForces'] {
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
const C1_COLUMN: LocalTuple = [800e3, 0, 0, 0, -120e3, 0, -800e3, 0, 0, 0, 120e3, 0]
const C1_BEAM: LocalTuple = [-300e3, 0, 0, 0, -100e3, 0, 300e3, 0, 0, 0, 100e3, 0]

/**
 * 手算例题 2 的组合 C2：柱 N=−600 kN、Mx=+80 kN·m、My=+30 kN·m（双向压弯）。
 * 梁在该组合下零内力（避免把梁的 D/C 混进柱的控制项）。
 */
const C2_COLUMN: LocalTuple = [600e3, 0, 0, 0, -80e3, -30e3, -600e3, 0, 0, 0, 80e3, 30e3]
const C2_BEAM: LocalTuple = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]

/** 假求解结果：两条组合。 */
export function testRun(inputHash = 'hash-steel-1'): SteelAnalysisRun {
  const result: SolveResult = {
    cases: {},
    combinations: {
      C1: { localEndForces: endForcesTable(C1_COLUMN, C1_BEAM) },
      C2: { localEndForces: endForcesTable(C2_COLUMN, C2_BEAM) },
    },
    provenance: { solverId: 'test', inputHash, elapsedMs: 1, ranAt: new Date(0).toISOString() },
    statuses: {},
    problems: {},
  } as unknown as SolveResult
  return { inputHash, result }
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
  const model: AnalysisModel = { dofs: 6, nodes, elements }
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
  readonly document?: ProjectDocumentV7
  readonly run?: SteelAnalysisRun | undefined
  readonly derived?: SteelDerivedModel | undefined
} = {}): SteelAnalysisPort & {
  documentValue: ProjectDocumentV7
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
