import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { caseResultOf, combineCaseResults, frameAxes, staticResultOf } from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisCase,
  AnalysisElement,
  AnalysisModel,
  AnalysisNode,
  CaseOutcome,
  CaseResult,
  ElementReleases,
  LoadCase,
  Point3,
  Restraint,
  SolveResult,
  SpectrumDirectionInput,
  SpectrumOutcome,
  SurfaceLoad,
} from '@building-in-one/bio-struct-analysis'
import { StructModelStore, rectanglePrincipalMoments } from '@building-in-one/bio-struct-model'
import type { StructMember, StructModel } from '@building-in-one/bio-struct-model'

import type {
  FemrsArcLengthResult,
  FemrsBucklingResult,
  FemrsModeForces,
  FemrsModalResult,
  FemrsNonlinearResult,
  FemrsPDeltaResult,
  FemrsStaticResult,
  FemrsTransientResult,
} from './module.ts'
import { createNodeLoader } from './node-loader.ts'
import { createModelRecorder, createStagedModelRecorder, deriveFemrsRequirements } from './backend.ts'
import type { FemrsBackend, FemrsBackendInfo, FemrsOp } from './backend.ts'
import {
  FemrsSolver,
  caseDependencyClosureOf,
  gravityElementFilterOf,
} from './solver.ts'
import { materialOf, rectSurfaceSection, toLegacyResult } from './test-support.ts'
import type { LegacySolveResult } from './test-support.ts'

/** 容差比较向量（避免 -0 与 0 的深比较差异）。 */
function assertVector(actual: readonly number[], expected: readonly number[], message?: string): void {
  assert.equal(actual.length, expected.length, message)
  for (let i = 0; i < expected.length; i++) {
    assert.ok(Math.abs(actual[i]! - expected[i]!) < 1e-12, message ?? `第 ${i} 个分量不等`)
  }
}

/** 记录调用的 femrs 替身。 */
interface RecordedFrame {
  id: number
  n1: number
  n2: number
  e: number
  a: number
  iy: number
  iz: number
  j: number
  hinge1: boolean | undefined
  hinge2: boolean | undefined
  udlY: number | undefined
  udlZ: number | undefined
  density: number | undefined
  nu: number | undefined
  asY: number | undefined
  asZ: number | undefined
  /** 惯性积（`undefined` = 没传，内核走解耦旧路径）。 */
  iyz: number | undefined
  /** i 端刚臂偏移（全局坐标；`undefined` = 没传）。 */
  offI: readonly [number, number, number] | undefined
  /** j 端刚臂偏移（全局坐标；`undefined` = 没传）。 */
  offJ: readonly [number, number, number] | undefined
  /** i 端 6 位释放掩码（`undefined` = 旧调用没传该参数）。 */
  releaseI: number | undefined
  /** j 端 6 位释放掩码。 */
  releaseJ: number | undefined
}

/** 一次 `addFrame3DPlastic` 调用的记录（集中塑性铰）。 */
interface RecordedPlasticFrame {
  id: number
  n1: number
  n2: number
  e: number
  a: number
  iy: number
  iz: number
  j: number
  nu: number
  myI: number
  mzI: number
  myJ: number
  mzJ: number
  alpha: number
}

/** 一次 `addShell4` 调用的记录。 */
interface RecordedShell {
  id: number
  nodes: readonly number[]
  e: number
  nu: number
  thickness: number
  density: number
  /** 内核尾部的法向压力（N/m²）；`undefined` = 本工况没有面荷载。 */
  pressure: number | null | undefined
}

/** 一次 `addHex8` / `addTet4` 调用的记录（P5.1 实体单元）。 */
interface RecordedSolid {
  id: number
  nodes: readonly number[]
  e: number
  nu: number
  density: number
}

/** 一次 `setShellMembraneLoad` 调用的记录（面内牵引，N/m²）。 */
interface RecordedMembraneLoad {
  id: number
  q1: number
  q2: number
}

/** 一次 `addFrame3DCorotational` 调用的记录（共旋梁柱）。 */
interface RecordedCorotationalFrame {
  id: number
  n1: number
  n2: number
  e: number
  a: number
  iy: number
  iz: number
  j: number
  hinge1: boolean
  hinge2: boolean
  udlY: number | undefined
  udlZ: number | undefined
  density: number | undefined
  nu: number | undefined
  asY: number | undefined
  asZ: number | undefined
  /** 共旋单元若被误传惯性积/偏移，记录在这里供守卫测试断言。 */
  iyz: number | undefined
  offI: readonly [number, number, number] | undefined
  offJ: readonly [number, number, number] | undefined
}

/** 一次 `addTrussCorotational` 调用的记录（共旋桁架）。 */
interface RecordedCorotationalTruss {
  id: number
  n1: number
  n2: number
  e: number
  a: number
  density: number | undefined
}

/** 一次 `solveModalWithOptions` / `solveModalWithForcesWithOptions` 的参数记录。 */
interface RecordedModalOptionsCall {
  numModes: number
  tolerance: number
  maxIter: number
  subspaceExtra: number
}

/** 一次 `solveNonlinear` 调用的参数记录。 */
interface RecordedNonlinearCall {
  loadSteps: number
  maxIter: number
  tolerance: number
}

/** 一次 `solveArcLength` 调用的参数记录。 */
interface RecordedArcLengthCall {
  maxSteps: number
  maxIter: number
  tolerance: number
  psi: number
}

interface RecordedModel {
  ndf: number
  /** `addNodalMass` 收到的集中质量（按调用顺序）。 */
  nodalMasses: { node: number; comp: number; mass: number }[]
  frames: RecordedFrame[]
  corotationalFrames: RecordedCorotationalFrame[]
  corotationalTrusses: RecordedCorotationalTruss[]
  plasticFrames: RecordedPlasticFrame[]
  shells: RecordedShell[]
  /** `addShell3` 收到的线性三角壳（P6.2 荷载对齐后与 `shells` 同结构）。 */
  shells3: RecordedShell[]
  /** `addShell3Corotational` 收到的共旋三角壳。 */
  shells3Corotational: RecordedShell[]
  /** `addPlate4` 收到的纯板（P4.1）。 */
  plates: RecordedShell[]
  /** `addMembrane4` 收到的纯膜（P4.1）；没有 pressure 参数。 */
  membranes: RecordedShell[]
  /** `addPlate4Corotational` 收到的共旋纯板（P4.2）。 */
  corotationalPlates: RecordedShell[]
  /** `addMembrane4Corotational` 收到的共旋纯膜（P4.2）；没有 pressure 参数。 */
  corotationalMembranes: RecordedShell[]
  /** `addPlate3` 收到的三角纯板（P4.2b）。 */
  plates3: RecordedShell[]
  /** `addMembrane3` 收到的三角纯膜（P4.2b）；没有 pressure 参数。 */
  membranes3: RecordedShell[]
  /** `addPlate3Corotational` 收到的共旋三角纯板（P4.2b）。 */
  corotationalPlates3: RecordedShell[]
  /** `addMembrane3Corotational` 收到的共旋三角纯膜（P4.2b）；没有 pressure 参数。 */
  corotationalMembranes3: RecordedShell[]
  /** `addHex8` / `addTet4` 收到的实体单元（P5.1）。 */
  hex8s: RecordedSolid[]
  tet4s: RecordedSolid[]
  /** `addHex8TL` 收到的几何非线性实体（P5.2）。 */
  hex8tls: RecordedSolid[]
  /** `addHex8J2` 收到的材料非线性实体（P5.2b）：fy / hardening 逐位记录。 */
  hex8j2s: { id: number; nodes: number[]; e: number; nu: number; fy: number; hardening: number; density: number }[]
  /** `setHex8FacePressure` / `setTet4FacePressure` 收到的面压力（P5.2，按调用顺序）。 */
  facePressures: { id: number; face: number; q: number }[]
  /** `setSolidTemperature` 收到的实体温度（P5.2）。 */
  solidTemperatures: { id: number; dtUniform: number; alpha: number }[]
  /** `addMPC` 收到的约束（P5.2）：逐自由度一次调用。 */
  mpcs: {
    slave: number
    slaveComp: number
    masters: number[]
    masterComps: number[]
    coefs: number[]
    rhs: number
  }[]
  /** `solidStresses` 收到的位移向量长度（按调用顺序）。 */
  solidStressCalls: number[]
  /** `addShell4Corotational` 收到的共旋壳（与线性壳分开记录，避免混淆两条入口）。 */
  corotationalShells: RecordedShell[]
  /** `setShellMembraneLoad` 收到的面内牵引（按调用顺序）。 */
  membraneLoads: RecordedMembraneLoad[]
  /** 壳相关内核调用的顺序（`addShell4` / `setShellMembraneLoad`）。 */
  shellCallOrder: string[]
  links: { id: number; n1: number; n2: number; k: readonly number[] }[]
  /** `addLinkEx` 收到的扩展 Link（params 为解析后的 JSON）。 */
  linkExs: { id: number; n1: number; n2: number; params: unknown }[]
  /** `addNonlinearLink` 收到的非线性 Link。 */
  nonlinearLinks: { id: number; n1: number; n2: number; type: string; params: unknown }[]
  /** `solveNonlinearTransient` 收到的参数。 */
  nonlinearTransientCalls: {
    dt: number
    steps: number
    rayleighMass: number
    rayleighStiffness: number
    alpha: number
    maxIter: number
    tolerance: number
  }[]
  nodes: number[]
  fixed: Map<number, number[]>
  /** `setConstraint` 收到的指定位移（按调用顺序）。 */
  constraints: { node: number; comp: number; value: number }[]
  /** `addSpring` 收到的节点弹簧（按调用顺序）。 */
  springs: { node: number; comp: number; k: number }[]
  loads: { node: number; comp: number; value: number }[]
  /** `setFrameLoad` 收到的两端集度（按调用顺序）。 */
  frameLoads: { id: number; comp: string; q1: number; q2: number }[]
  /** `setElementTemperature` 收到的温度状态（按调用顺序）。 */
  temperatures: { id: number; dtUniform: number; dtGradient: number; alpha: number }[]
  /** `setElementInitialStrain` 收到的初始应变（按调用顺序）。 */
  initialStrains: { id: number; eps0: number }[]
  /** `setElementInitialStrain2D` 收到的面内初始应变（按调用顺序）。 */
  initialStrains2D: { id: number; ex: number; ey: number; gxy: number }[]
  /** `setFrameSectionDepth` 收到的截面高度（按调用顺序）。 */
  sectionDepths: { id: number; depth: number }[]
  gravity: number | undefined
  /** `solveModal` 收到的模态数（按调用顺序）。 */
  modalCalls: number[]
  /** `solveModalWithForces` 收到的模态数（按调用顺序；旧产物没有该入口）。 */
  modalWithForcesCalls: number[]
  /** `solveModalWithOptions` 收到的参数（按调用顺序；旧产物没有该入口）。 */
  modalWithOptionsCalls: RecordedModalOptionsCall[]
  /** `solveModalWithForcesWithOptions` 收到的参数（按调用顺序）。 */
  modalWithForcesWithOptionsCalls: RecordedModalOptionsCall[]
  /** `solveBuckling` 收到的模态数（按调用顺序）。 */
  bucklingCalls: number[]
  /** `solveNonlinear` 收到的参数（按调用顺序）。 */
  nonlinearCalls: RecordedNonlinearCall[]
  /** `solveArcLength` 收到的参数（按调用顺序）。 */
  arcLengthCalls: RecordedArcLengthCall[]
  /** `solvePDelta` 收到的参数（按调用顺序）。 */
  pDeltaCalls: { maxIter: number; tolerance: number }[]
  /** `addPattern` 收到的时程荷载（按调用顺序）。 */
  patterns: { node: number; comp: number; kind: string; a: number; b: number; c: number }[]
  /** `addPatternTable` 收到的表格时程荷载（Float64Array 按值快照）。 */
  patternTables: { node: number; comp: number; times: number[]; values: number[] }[]
  /** `setGroundMotion` 收到的闭式地面运动（按调用顺序）。 */
  groundMotions: { comp: number; kind: string; a: number; b: number; c: number }[]
  /** `setGroundMotionTable` 收到的表格地面运动（按值快照）。 */
  groundMotionTables: { comp: number; times: number[]; values: number[] }[]
  /** `solveTransient` 收到的参数（按调用顺序）。 */
  transientCalls: {
    dt: number
    steps: number
    rayleighMass: number
    rayleighStiffness: number
  }[]
}

/** 端力三件套：要么全给，要么全不给（模拟旧内核产物）。 */
interface FakeEndForces {
  readonly elementForces: Float64Array
  readonly elementForceOffsets: Uint32Array
  readonly elementIds: Uint32Array
}

/** 第 `caseIndex` 个求解的工况返回哪组端力；`undefined` = 旧内核没有端力字段。 */
type FakeEndForceSource = (caseIndex: number) => FakeEndForces | undefined

function makeFakeModule(
  options: {
    readonly endForces?: FakeEndForceSource
    /** `solveModal` 的返回值；缺省时调用会抛（说明适配层不该走那条路）。 */
    readonly modal?: FemrsModalResult
    /**
     * `solveModalWithForces` 的返回值。
     *
     * 提供时替身才暴露 `solveModalWithForces` 入口；缺省 = 模拟没有该入口的旧
     * WASM 产物（反应谱应回退 `solveModal` 并给出显式 omissions）。
     */
    readonly modalWithForces?: FemrsModalResult
    /**
     * 是否暴露可配置模态收敛参数的新入口（B-06）；缺省 `true`。
     *
     * `false` 模拟旧 femrs WASM 产物：`solveModalWithOptions` /
     * `solveModalWithForcesWithOptions` 不存在，用户请求参数时必须显式失败。
     */
    readonly withModalOptions?: boolean
    /** `solveBuckling` 的返回值；缺省时调用会抛。 */
    readonly buckling?: FemrsBucklingResult
    /** `solveTransient` 的返回值；缺省时调用会抛。 */
    readonly transient?: FemrsTransientResult
    /** `solveNonlinearTransient` 的返回值；缺省时调用会抛。 */
    readonly nonlinearTransient?: FemrsTransientResult
    /** 是否提供 `addLinkEx`；缺省 `true`（模拟 0.4.0+）。 */
    readonly withLinkEx?: boolean
    /** 是否提供 `addNonlinearLink`；缺省 `true`。 */
    readonly withNonlinearLink?: boolean
    /** 是否提供 `solveNonlinearTransient`；缺省 `true`。 */
    readonly withNonlinearTransient?: boolean
    /** `solveNonlinear` 的返回值；缺省时调用会抛（说明适配层不该走那条路）。 */
    readonly nonlinear?: FemrsNonlinearResult
    /** `solveArcLength` 的返回值；缺省时调用会抛（说明适配层不该走那条路）。 */
    readonly arcLength?: FemrsArcLengthResult
    /** `solvePDelta` 的返回值；缺省时调用会抛（说明适配层不该走那条路）。 */
    readonly pDelta?: FemrsPDeltaResult
    /** 静力结果的弹簧反力；缺省 = 旧产物没有该字段。 */
    readonly springForces?: Float64Array
    /**
     * `solidStresses(disp)` 的返回值（P5.1）；缺省 = 返回空数组。
     *
     * 用来验证适配层的映射 / 校验逻辑；真机数值对拍在 `solid.integration.test.ts`。
     */
    readonly solidStressResult?: readonly unknown[]
    /**
     * 是否提供 `solidStresses` 入口；缺省 `true`。
     * `false` 模拟"有 addHex8 / addTet4、但没有应力出口"的旧产物。
     */
    readonly withSolidStresses?: boolean
    /**
     * 是否提供 `addHex8` / `addTet4` 入口；缺省 `true`。
     * `false` 模拟早于 P5.1 的 femrs 产物。
     */
    readonly withSolidElements?: boolean
    /**
     * 是否提供 `addHex8J2` 入口；缺省 `true`。
     * `false` 模拟早于 P5.2b 的产物（适配层必须显式提示升级）。
     */
    readonly withJ2Element?: boolean
    /**
     * 是否提供三角板 / 三角膜的四个构造入口；缺省 `true`。
     * `false` 模拟早于 P4.2b 的 femrs 产物（适配层必须显式提示升级）。
     */
    readonly withTrianglePlateMembrane?: boolean
    /**
     * 静力 / 模态结果的**零刚度自动约束**（P4.1）；缺省 = 旧产物没有该字段。
     *
     * 同一个值同时给 `solveStatic` 与 `solveModal`：两条路径的诊断口径必须一致。
     */
    readonly autoConstrained?: Uint32Array
    /**
     * 静力 / 模态结果的**自动结点局部基**（P4.2）；缺省 = 旧产物没有该字段。
     *
     * 同一个值同时给 `solveStatic` 与 `solveModal`：两条路径的诊断口径必须一致。
     */
    readonly autoLocalAxes?: {
      readonly nodes: Uint32Array
      readonly axes: Float64Array
    }
    /**
     * 静力结果的**端部位移**三件套；缺省 = 旧产物没有该字段。
     *
     * 与端力表共用 `elementIds`，所以给这个字段时通常也通过 `endForces` 给
     * 一组同覆盖范围的端力（适配层要求端力表覆盖整个模型）。
     */
    readonly endDisplacements?: (caseIndex: number) => {
      readonly elementEndDisplacements: Float64Array
      readonly elementEndDisplacementOffsets: Uint32Array
      readonly elementIds: Uint32Array
    } | undefined
    /**
     * 静力结果的集中质量，按**第几个求解的工况**（`caseIndex`）给出。
     *
     * 缺省 = 每次返回全 0 的质量数组（与改造前一致）。
     * 返回 `undefined` 用来模拟"求解器没有导出 mass"（旧产物 / 替身），
     * 按工况返回不同数组用来模拟"各来源质量不一致"的坏结果。
     */
    readonly mass?: (caseIndex: number) => Float64Array | undefined
    /**
     * 位移 / 反力按工况给出；缺省全 0（改造前的行为）。
     *
     * 用来验证"位移的线性函数仍按组合系数叠加"——质量不再叠加之后，
     * 别的线性量不能被一起改错。
     */
    readonly linearResult?: (caseIndex: number) => {
      readonly displacements: Float64Array
      readonly reactions: Float64Array
    }
    /**
     * 是否提供 `setFrameLoad`（梯形分布荷载入口）；缺省 `true`。
     * `false` 用来模拟"内核产物没重建"的旧 femrs。
     */
    readonly withSetFrameLoad?: boolean
    /**
     * 是否提供 `setElementTemperature`（温度入口）；缺省 `true`。
     * `false` 用来模拟"没有温度入口"的旧 femrs 产物。
     */
    readonly withSetElementTemperature?: boolean
    /**
     * 是否提供 `setShellMembraneLoad`（壳面内牵引入口）；缺省 `true`。
     * `false` 用来模拟"没有膜荷载入口"的旧 femrs 产物：适配层必须显式失败，
     * 不能只算法向压力、把面内荷载静默丢掉。
     */
    readonly withSetShellMembraneLoad?: boolean
    /**
     * 是否提供 `setFrameSectionDepth`（温度梯度用的真实截面高度入口）；缺省 `true`。
     * `false` 用来模拟"有温度入口、但没有截面高度入口"的更早一版 femrs 产物。
     */
    readonly withSetFrameSectionDepth?: boolean
    /**
     * 是否提供 `setElementInitialStrain`（初应变入口）；缺省 `true`。
     * `false` 用来模拟没有初应变入口的旧 femrs 产物。
     */
    readonly withSetElementInitialStrain?: boolean
    /**
     * 是否提供 `setElementInitialStrain2D`（面内初应变入口）；缺省 `true`。
     * `false` 用来模拟没有面内初应变入口的旧 femrs 产物。
     */
    readonly withSetElementInitialStrain2D?: boolean
    /**
     * `setGroundMotion` 抛出的错误文本；缺省不抛。
     *
     * 模拟内核 `[INVALID_MODEL]`（例如无密度）：适配层必须**原样透传**，
     * 不能包装成"求解失败"。
     */
    readonly groundMotionError?: string
    /**
     * `solveStaticWithGravity` 抛出的错误文本；缺省不抛。
     *
     * 屈曲的自重等效结点力靠"全约束孪生模型 + `solveStaticWithGravity`"提取；
     * 提取失败时必须显式失败并点名 gravity（不能静默按"没有自重"继续）。
     */
    readonly gravityError?: string
  } = {},
): {
  module: { FemModel: new (ndf: number) => unknown; version(): string }
  models: RecordedModel[]
} {
  const models: RecordedModel[] = []

  class FakeModel implements RecordedModel {
    ndf: number
    frames: RecordedFrame[] = []
    corotationalFrames: RecordedCorotationalFrame[] = []
    corotationalTrusses: RecordedCorotationalTruss[] = []
    plasticFrames: RecordedPlasticFrame[] = []
    shells: RecordedShell[] = []
    shells3: RecordedShell[] = []
    shells3Corotational: RecordedShell[] = []
    plates: RecordedShell[] = []
    membranes: RecordedShell[] = []
    corotationalPlates: RecordedShell[] = []
    corotationalMembranes: RecordedShell[] = []
    plates3: RecordedShell[] = []
    membranes3: RecordedShell[] = []
    corotationalPlates3: RecordedShell[] = []
    corotationalMembranes3: RecordedShell[] = []
    hex8s: RecordedSolid[] = []
    tet4s: RecordedSolid[] = []
    hex8tls: RecordedSolid[] = []
    hex8j2s: { id: number; nodes: number[]; e: number; nu: number; fy: number; hardening: number; density: number }[] = []
    facePressures: { id: number; face: number; q: number }[] = []
    solidTemperatures: { id: number; dtUniform: number; alpha: number }[] = []
    mpcs: {
      slave: number
      slaveComp: number
      masters: number[]
      masterComps: number[]
      coefs: number[]
      rhs: number
    }[] = []
    solidStressCalls: number[] = []
    corotationalShells: RecordedShell[] = []
    membraneLoads: RecordedMembraneLoad[] = []
    shellCallOrder: string[] = []
    links: { id: number; n1: number; n2: number; k: readonly number[] }[] = []
    linkExs: { id: number; n1: number; n2: number; params: unknown }[] = []
    nonlinearLinks: { id: number; n1: number; n2: number; type: string; params: unknown }[] = []
    nonlinearTransientCalls: {
      dt: number
      steps: number
      rayleighMass: number
      rayleighStiffness: number
      alpha: number
      maxIter: number
      tolerance: number
    }[] = []
    nodes: number[] = []
    fixed = new Map<number, number[]>()
    constraints: { node: number; comp: number; value: number }[] = []
    springs: { node: number; comp: number; k: number }[] = []
    loads: { node: number; comp: number; value: number }[] = []
    nodalMasses: { node: number; comp: number; mass: number }[] = []
    frameLoads: { id: number; comp: string; q1: number; q2: number }[] = []
    temperatures: { id: number; dtUniform: number; dtGradient: number; alpha: number }[] = []
    initialStrains: { id: number; eps0: number }[] = []
    initialStrains2D: { id: number; ex: number; ey: number; gxy: number }[] = []
    sectionDepths: { id: number; depth: number }[] = []
    gravity: number | undefined
    modalCalls: number[] = []
    modalWithForcesCalls: number[] = []
    modalWithOptionsCalls: RecordedModalOptionsCall[] = []
    modalWithForcesWithOptionsCalls: RecordedModalOptionsCall[] = []
    bucklingCalls: number[] = []
    nonlinearCalls: RecordedNonlinearCall[] = []
    arcLengthCalls: RecordedArcLengthCall[] = []
    pDeltaCalls: { maxIter: number; tolerance: number }[] = []
    patterns: { node: number; comp: number; kind: string; a: number; b: number; c: number }[] = []
    patternTables: { node: number; comp: number; times: number[]; values: number[] }[] = []
    groundMotions: { comp: number; kind: string; a: number; b: number; c: number }[] = []
    groundMotionTables: { comp: number; times: number[]; values: number[] }[] = []
    transientCalls: {
      dt: number
      steps: number
      rayleighMass: number
      rayleighStiffness: number
    }[] = []
    /** 本模型在 `models` 里的位置 = 第几个求解的工况（构建顺序即求解顺序）。 */
    readonly caseIndex: number

    constructor(ndf: number) {
      this.ndf = ndf
      this.caseIndex = models.length
      models.push(this)
      if (options.withSetFrameLoad === false) {
        // 模拟"没重建的旧 femrs 产物"：方法不存在，而不是抛错。
        // 断言在这里是安全的：这是测试替身，故意构造与类型不完全一致的运行时对象。
        ;(this as unknown as { setFrameLoad?: unknown }).setFrameLoad = undefined
      }
      if (options.withSetElementTemperature === false) {
        // 同上：模拟没有温度入口的旧产物。
        ;(this as unknown as { setElementTemperature?: unknown }).setElementTemperature =
          undefined
      }
      if (options.withSetFrameSectionDepth === false) {
        // 同上：模拟"有温度入口、没有截面高度入口"的更早一版产物。
        ;(this as unknown as { setFrameSectionDepth?: unknown }).setFrameSectionDepth = undefined
      }
      if (options.withSetShellMembraneLoad === false) {
        // 同上：模拟没有膜荷载入口的旧产物。
        ;(this as unknown as { setShellMembraneLoad?: unknown }).setShellMembraneLoad = undefined
      }
      if (options.withSetElementInitialStrain === false) {
        // 同上：模拟没有初应变入口的旧产物。
        ;(this as unknown as { setElementInitialStrain?: unknown }).setElementInitialStrain =
          undefined
      }
      if (options.withSetElementInitialStrain2D === false) {
        // 同上：模拟没有面内初应变入口的旧产物。
        ;(this as unknown as { setElementInitialStrain2D?: unknown }).setElementInitialStrain2D =
          undefined
      }
      if (options.withSolidStresses === false) {
        // 模拟没有实体应力出口的旧产物。
        ;(this as unknown as { solidStresses?: unknown }).solidStresses = undefined
      }
      if (options.modalWithForces === undefined) {
        // 模拟没有 `solveModalWithForces` 的旧 WASM 产物（0.3.1 及更早）：
        // 方法不存在，而不是抛错；反应谱应回退 solveModal 并给出显式 omissions。
        ;(this as unknown as { solveModalWithForces?: unknown }).solveModalWithForces =
          undefined
      }
      if (options.withModalOptions === false) {
        // 模拟 B-06 之前的 WASM 产物：没有可配置模态参数的入口。
        const older = this as unknown as Record<string, unknown>
        older['solveModalWithOptions'] = undefined
        older['solveModalWithForcesWithOptions'] = undefined
      }
      if (options.withSolidElements === false) {
        // 模拟早于 P5.1、没有实体单元构造入口的产物。
        ;(this as unknown as { addHex8?: unknown }).addHex8 = undefined
        ;(this as unknown as { addTet4?: unknown }).addTet4 = undefined
      }
      if (options.withJ2Element === false) {
        // 模拟早于 P5.2b、没有 J2 构造入口的产物。
        ;(this as unknown as { addHex8J2?: unknown }).addHex8J2 = undefined
      }
      if (options.withLinkEx === false) {
        ;(this as unknown as { addLinkEx?: unknown }).addLinkEx = undefined
      }
      if (options.withNonlinearLink === false) {
        ;(this as unknown as { addNonlinearLink?: unknown }).addNonlinearLink = undefined
      }
      if (options.withNonlinearTransient === false) {
        ;(this as unknown as { solveNonlinearTransient?: unknown }).solveNonlinearTransient =
          undefined
      }
      if (options.withTrianglePlateMembrane === false) {
        // 模拟早于 P4.2b、没有三角板 / 膜构造入口的产物。
        const triangle = this as unknown as Record<string, unknown>
        triangle['addPlate3'] = undefined
        triangle['addMembrane3'] = undefined
        triangle['addPlate3Corotational'] = undefined
        triangle['addMembrane3Corotational'] = undefined
      }
    }
    addNode(id: number): void {
      this.nodes.push(id)
    }
    addTruss(): void {}
    addFrame3D(
      id: number,
      n1: number,
      n2: number,
      e: number,
      a: number,
      iy: number,
      iz: number,
      j: number,
      hinge1?: boolean,
      hinge2?: boolean,
      udlY?: number,
      udlZ?: number,
      density?: number,
      nu?: number,
      asY?: number,
      asZ?: number,
      iyz?: number,
      oiX?: number,
      oiY?: number,
      oiZ?: number,
      ojX?: number,
      ojY?: number,
      ojZ?: number,
      releaseI?: number,
      releaseJ?: number,
    ): void {
      this.frames.push({
        id,
        n1,
        n2,
        e,
        a,
        iy,
        iz,
        j,
        hinge1,
        hinge2,
        udlY,
        udlZ,
        density,
        nu,
        asY,
        asZ,
        iyz,
        offI: oiX === undefined ? undefined : [oiX, oiY ?? 0, oiZ ?? 0],
        offJ: ojX === undefined ? undefined : [ojX, ojY ?? 0, ojZ ?? 0],
        releaseI,
        releaseJ,
      })
    }
    setFrameLoad(id: number, comp: string, q1: number, q2: number): void {
      this.frameLoads.push({ id, comp, q1, q2 })
    }
    setElementTemperature(id: number, dtUniform: number, dtGradient: number, alpha: number): void {
      this.temperatures.push({ id, dtUniform, dtGradient, alpha })
    }
    setElementInitialStrain(id: number, eps0: number): void {
      this.initialStrains.push({ id, eps0 })
    }
    setElementInitialStrain2D(id: number, ex: number, ey: number, gxy: number): void {
      this.initialStrains2D.push({ id, ex, ey, gxy })
    }
    setFrameSectionDepth(id: number, depth: number): void {
      this.sectionDepths.push({ id, depth })
    }
    addFrame3DCorotational(
      id: number,
      n1: number,
      n2: number,
      e: number,
      a: number,
      iy: number,
      iz: number,
      j: number,
      hinge1: boolean,
      hinge2: boolean,
      udlY?: number,
      udlZ?: number,
      density?: number,
      nu?: number,
      asY?: number,
      asZ?: number,
      iyz?: number,
      oiX?: number,
      oiY?: number,
      oiZ?: number,
      ojX?: number,
      ojY?: number,
      ojZ?: number,
    ): void {
      this.corotationalFrames.push({
        id,
        n1,
        n2,
        e,
        a,
        iy,
        iz,
        j,
        hinge1,
        hinge2,
        udlY,
        udlZ,
        density,
        nu,
        asY,
        asZ,
        iyz,
        offI: oiX === undefined ? undefined : [oiX, oiY ?? 0, oiZ ?? 0],
        offJ: ojX === undefined ? undefined : [ojX, ojY ?? 0, ojZ ?? 0],
      })
    }
    addFrame3DPlastic(
      id: number,
      n1: number,
      n2: number,
      e: number,
      a: number,
      iy: number,
      iz: number,
      j: number,
      nu: number,
      myI: number,
      mzI: number,
      myJ: number,
      mzJ: number,
      alpha: number,
    ): void {
      this.plasticFrames.push({ id, n1, n2, e, a, iy, iz, j, nu, myI, mzI, myJ, mzJ, alpha })
    }
    addTrussCorotational(
      id: number,
      n1: number,
      n2: number,
      e: number,
      a: number,
      density?: number,
    ): void {
      this.corotationalTrusses.push({ id, n1, n2, e, a, density })
    }
    addShell4(
      id: number,
      nodes: readonly number[],
      e: number,
      nu: number,
      thickness: number,
      density: number,
      pressure?: number | null,
    ): void {
      this.shellCallOrder.push('addShell4')
      this.shells.push({ id, nodes: [...nodes], e, nu, thickness, density, pressure })
    }
    addShell3(
      id: number,
      nodes: readonly number[],
      e: number,
      nu: number,
      thickness: number,
      density: number,
      pressure?: number | null,
    ): void {
      this.shellCallOrder.push('addShell3')
      this.shells3.push({ id, nodes: [...nodes], e, nu, thickness, density, pressure })
    }
    addShell3Corotational(
      id: number,
      nodes: readonly number[],
      e: number,
      nu: number,
      thickness: number,
      density: number,
      pressure?: number | null,
    ): void {
      this.shellCallOrder.push('addShell3Corotational')
      this.shells3Corotational.push({ id, nodes: [...nodes], e, nu, thickness, density, pressure })
    }
    addPlate4(
      id: number,
      nodes: readonly number[],
      e: number,
      nu: number,
      thickness: number,
      density: number,
      pressure?: number | null,
    ): void {
      this.shellCallOrder.push('addPlate4')
      this.plates.push({ id, nodes: [...nodes], e, nu, thickness, density, pressure })
    }
    addMembrane4(
      id: number,
      nodes: readonly number[],
      e: number,
      nu: number,
      thickness: number,
      density: number,
    ): void {
      this.shellCallOrder.push('addMembrane4')
      // 纯膜没有 pressure 参数：记录成 undefined，测试据此区分两条内核入口。
      this.membranes.push({ id, nodes: [...nodes], e, nu, thickness, density, pressure: undefined })
    }
    addPlate4Corotational(
      id: number,
      nodes: readonly number[],
      e: number,
      nu: number,
      thickness: number,
      density: number,
      pressure?: number | null,
    ): void {
      this.shellCallOrder.push('addPlate4Corotational')
      this.corotationalPlates.push({ id, nodes: [...nodes], e, nu, thickness, density, pressure })
    }
    addMembrane4Corotational(
      id: number,
      nodes: readonly number[],
      e: number,
      nu: number,
      thickness: number,
      density: number,
    ): void {
      this.shellCallOrder.push('addMembrane4Corotational')
      this.corotationalMembranes.push({
        id,
        nodes: [...nodes],
        e,
        nu,
        thickness,
        density,
        pressure: undefined,
      })
    }
    addPlate3(
      id: number,
      nodes: readonly number[],
      e: number,
      nu: number,
      thickness: number,
      density: number,
      pressure?: number | null,
    ): void {
      this.shellCallOrder.push('addPlate3')
      this.plates3.push({ id, nodes: [...nodes], e, nu, thickness, density, pressure })
    }
    addMembrane3(
      id: number,
      nodes: readonly number[],
      e: number,
      nu: number,
      thickness: number,
      density: number,
    ): void {
      this.shellCallOrder.push('addMembrane3')
      this.membranes3.push({ id, nodes: [...nodes], e, nu, thickness, density, pressure: undefined })
    }
    addPlate3Corotational(
      id: number,
      nodes: readonly number[],
      e: number,
      nu: number,
      thickness: number,
      density: number,
      pressure?: number | null,
    ): void {
      this.shellCallOrder.push('addPlate3Corotational')
      this.corotationalPlates3.push({ id, nodes: [...nodes], e, nu, thickness, density, pressure })
    }
    addMembrane3Corotational(
      id: number,
      nodes: readonly number[],
      e: number,
      nu: number,
      thickness: number,
      density: number,
    ): void {
      this.shellCallOrder.push('addMembrane3Corotational')
      this.corotationalMembranes3.push({
        id,
        nodes: [...nodes],
        e,
        nu,
        thickness,
        density,
        pressure: undefined,
      })
    }
    addHex8(
      id: number,
      nodes: readonly number[],
      e: number,
      nu: number,
      density: number,
    ): void {
      this.hex8s.push({ id, nodes: [...nodes], e, nu, density })
    }
    addTet4(
      id: number,
      nodes: readonly number[],
      e: number,
      nu: number,
      density: number,
    ): void {
      this.tet4s.push({ id, nodes: [...nodes], e, nu, density })
    }
    addHex8TL(
      id: number,
      nodes: readonly number[],
      e: number,
      nu: number,
      density: number,
    ): void {
      this.hex8tls.push({ id, nodes: [...nodes], e, nu, density })
    }
    addHex8J2(
      id: number,
      nodes: readonly number[],
      e: number,
      nu: number,
      fy: number,
      h?: number | null,
      density?: number | null,
    ): void {
      this.hex8j2s.push({
        id,
        nodes: [...nodes],
        e,
        nu,
        fy,
        hardening: h ?? 0,
        density: density ?? 0,
      })
    }
    setHex8FacePressure(id: number, face: number, q: number): void {
      this.facePressures.push({ id, face, q })
    }
    setTet4FacePressure(id: number, face: number, q: number): void {
      this.facePressures.push({ id, face, q })
    }
    setSolidTemperature(id: number, dtUniform: number, alpha: number): void {
      this.solidTemperatures.push({ id, dtUniform, alpha })
    }
    addMPC(
      slave: number,
      slaveComp: number,
      masterNodes: readonly number[],
      masterComps: readonly number[],
      coefs: readonly number[],
      rhs: number,
    ): void {
      this.mpcs.push({
        slave,
        slaveComp,
        masters: [...masterNodes],
        masterComps: [...masterComps],
        coefs: [...coefs],
        rhs,
      })
    }
    solidStresses(disp: Float64Array | number[]): readonly unknown[] {
      this.solidStressCalls.push(disp.length)
      return options.solidStressResult ?? []
    }
    addShell4Corotational(
      id: number,
      nodes: readonly number[],
      e: number,
      nu: number,
      thickness: number,
      density: number,
      pressure?: number | null,
    ): void {
      this.shellCallOrder.push('addShell4Corotational')
      this.corotationalShells.push({ id, nodes: [...nodes], e, nu, thickness, density, pressure })
    }
    setShellMembraneLoad(id: number, q1: number, q2: number): void {
      this.shellCallOrder.push('setShellMembraneLoad')
      this.membraneLoads.push({ id, q1, q2 })
    }
    addLink(
      id: number,
      n1: number,
      n2: number,
      k1: number,
      k2: number,
      k3: number,
      k4: number,
      k5: number,
      k6: number,
    ): void {
      this.links.push({ id, n1, n2, k: [k1, k2, k3, k4, k5, k6] })
    }
    addLinkEx(id: number, n1: number, n2: number, paramsJson: string): void {
      this.linkExs.push({ id, n1, n2, params: JSON.parse(paramsJson) })
    }
    addNonlinearLink(
      id: number,
      n1: number,
      n2: number,
      type: string,
      paramsJson: string,
    ): void {
      this.nonlinearLinks.push({
        id,
        n1,
        n2,
        type,
        params: JSON.parse(paramsJson),
      })
    }
    fixNode(node: number, comps: number[]): void {
      this.fixed.set(node, comps)
    }
    setConstraint(node: number, comp: number, value: number): void {
      this.constraints.push({ node, comp, value })
    }
    addSpring(node: number, comp: number, k: number): void {
      this.springs.push({ node, comp, k })
    }
    addLoad(node: number, comp: number, value: number): void {
      this.loads.push({ node, comp, value })
    }
    #result(): FemrsStaticResult {
      const n = this.ndf * this.nodes.length
      const endForces = options.endForces?.(this.caseIndex)
      const endDisplacements = options.endDisplacements?.(this.caseIndex)
      const linear = options.linearResult?.(this.caseIndex)
      const mass =
        options.mass === undefined ? new Float64Array(n) : options.mass(this.caseIndex)
      const result = {
        displacements: linear?.displacements ?? new Float64Array(n),
        reactions: linear?.reactions ?? new Float64Array(n),
        nDofs: n,
        nSystemDofs: n,
        ...(mass === undefined ? {} : { mass }),
        ...(options.springForces === undefined ? {} : { springForces: options.springForces }),
        ...(options.autoConstrained === undefined
          ? {}
          : { autoConstrained: options.autoConstrained }),
        ...(options.autoLocalAxes === undefined
          ? {}
          : {
              autoLocalAxisNodes: options.autoLocalAxes.nodes,
              autoLocalAxes: options.autoLocalAxes.axes,
            }),
        ...(endForces === undefined ? {} : endForces),
        ...(endDisplacements === undefined ? {} : endDisplacements),
      }
      // 测试替身故意模拟"旧内核产物没有 mass"：契约里 `FemrsStaticResult.mass` 是
      // 必有字段，但运行时的旧产物没有它。断言只用于构造这个运行时形状。
      return result as unknown as FemrsStaticResult
    }
    addNodalMass(node: number, comp: number, mass: number): void {
      this.nodalMasses.push({ node, comp, mass })
    }
    solveStatic(): FemrsStaticResult {
      return this.#result()
    }
    solveStaticWithGravity(gravity: number): FemrsStaticResult {
      this.gravity = gravity
      if (options.gravityError !== undefined) throw new Error(options.gravityError)
      return this.#result()
    }
    solveModal(numModes: number): FemrsModalResult {
      this.modalCalls.push(numModes)
      if (options.modal === undefined) {
        throw new Error('替身模块没有配置模态结果：适配层不应在静力模型上调用 solveModal')
      }
      return options.autoLocalAxes === undefined
        ? options.modal
        : {
            ...options.modal,
            autoLocalAxisNodes: options.autoLocalAxes.nodes,
            autoLocalAxes: options.autoLocalAxes.axes,
          }
    }
    solveModalWithForces(numModes: number): FemrsModalResult {
      this.modalWithForcesCalls.push(numModes)
      if (options.modalWithForces === undefined) {
        throw new Error(
          '替身模块没有配置逐模力模态结果：适配层不应在旧产物上调用 solveModalWithForces',
        )
      }
      return options.autoLocalAxes === undefined
        ? options.modalWithForces
        : {
            ...options.modalWithForces,
            autoLocalAxisNodes: options.autoLocalAxes.nodes,
            autoLocalAxes: options.autoLocalAxes.axes,
          }
    }
    solveModalWithOptions(
      numModes: number,
      tolerance: number,
      maxIter: number,
      subspaceExtra: number,
    ): FemrsModalResult {
      this.modalWithOptionsCalls.push({ numModes, tolerance, maxIter, subspaceExtra })
      if (options.modal === undefined) {
        throw new Error('替身模块没有配置模态结果：适配层不应调用 solveModalWithOptions')
      }
      return options.autoLocalAxes === undefined
        ? options.modal
        : {
            ...options.modal,
            autoLocalAxisNodes: options.autoLocalAxes.nodes,
            autoLocalAxes: options.autoLocalAxes.axes,
          }
    }
    solveModalWithForcesWithOptions(
      numModes: number,
      tolerance: number,
      maxIter: number,
      subspaceExtra: number,
    ): FemrsModalResult {
      this.modalWithForcesWithOptionsCalls.push({
        numModes,
        tolerance,
        maxIter,
        subspaceExtra,
      })
      if (options.modalWithForces === undefined) {
        throw new Error(
          '替身模块没有配置逐模力模态结果：适配层不应调用 solveModalWithForcesWithOptions',
        )
      }
      return options.autoLocalAxes === undefined
        ? options.modalWithForces
        : {
            ...options.modalWithForces,
            autoLocalAxisNodes: options.autoLocalAxes.nodes,
            autoLocalAxes: options.autoLocalAxes.axes,
          }
    }
    solveBuckling(numModes: number): FemrsBucklingResult {
      this.bucklingCalls.push(numModes)
      if (options.buckling === undefined) {
        throw new Error('替身模块没有配置屈曲结果：适配层不应在静力模型上调用 solveBuckling')
      }
      return options.buckling
    }
    addPattern(node: number, comp: number, kind: string, a: number, b: number, c: number): void {
      this.patterns.push({ node, comp, kind, a, b, c })
    }
    addPatternTable(
      node: number,
      comp: number,
      times: Float64Array | number[],
      values: Float64Array | number[],
    ): void {
      this.patternTables.push({
        node,
        comp,
        times: Array.from(times),
        values: Array.from(values),
      })
    }
    setGroundMotion(comp: number, kind: string, a: number, b: number, c: number): void {
      this.groundMotions.push({ comp, kind, a, b, c })
      if (options.groundMotionError !== undefined) throw new Error(options.groundMotionError)
    }
    setGroundMotionTable(
      comp: number,
      times: Float64Array | number[],
      values: Float64Array | number[],
    ): void {
      this.groundMotionTables.push({ comp, times: Array.from(times), values: Array.from(values) })
    }
    solveTransient(
      dt: number,
      steps: number,
      rayleighMass: number,
      rayleighStiffness: number,
    ): FemrsTransientResult {
      this.transientCalls.push({ dt, steps, rayleighMass, rayleighStiffness })
      if (options.transient === undefined) {
        throw new Error(
          '替身模块没有配置时程结果：适配层不应在非时程模型上调用 solveTransient',
        )
      }
      return options.transient
    }
    solveNonlinearTransient(
      dt: number,
      steps: number,
      rayleighMass: number,
      rayleighStiffness: number,
      alpha: number,
      maxIter: number,
      tolerance: number,
    ): FemrsTransientResult {
      this.nonlinearTransientCalls.push({
        dt,
        steps,
        rayleighMass,
        rayleighStiffness,
        alpha,
        maxIter,
        tolerance,
      })
      if (options.nonlinearTransient === undefined) {
        throw new Error(
          '替身模块没有配置非线性时程结果：适配层不应调用 solveNonlinearTransient',
        )
      }
      return options.nonlinearTransient
    }
    solveNonlinear(
      loadSteps: number,
      maxIter: number,
      tolerance: number,
    ): FemrsNonlinearResult {
      this.nonlinearCalls.push({ loadSteps, maxIter, tolerance })
      if (options.nonlinear === undefined) {
        throw new Error(
          '替身模块没有配置非线性结果：适配层不应在非 nonlinear-static 模型上调用 solveNonlinear',
        )
      }
      return options.nonlinear
    }
    solvePDelta(maxIter: number, tolerance: number): FemrsPDeltaResult {
      this.pDeltaCalls.push({ maxIter, tolerance })
      if (options.pDelta === undefined) {
        throw new Error(
          '替身模块没有配置 P-Δ 结果：适配层不应在非 p-delta 模型上调用 solvePDelta',
        )
      }
      return options.pDelta
    }
    solveArcLength(
      maxSteps: number,
      maxIter: number,
      tolerance: number,
      psi: number,
    ): FemrsArcLengthResult {
      this.arcLengthCalls.push({ maxSteps, maxIter, tolerance, psi })
      if (options.arcLength === undefined) {
        throw new Error(
          '替身模块没有配置弧长法结果：适配层不应在非 arc-length 模型上调用 solveArcLength',
        )
      }
      return options.arcLength
    }
  }

  return {
    module: { FemModel: FakeModel, version: () => 'fake-1.0.0' },
    models,
  }
}

/** 一根沿全局 X 的梁，截面 300×600（宽 300 沿 Y，高 600 沿 Z）。 */
/**
 * 测试专用的**可变深拷贝**：求解器测试要把模型逐项改坏（换单元类型、改约束、
 * 塞非法工况），而 IR 契约全字段只读。断言说明：`structuredClone` 得到同形状的
 * 普通数据，`readonly` 只是编译期修饰符，不改变结构；只影响测试夹具。
 */
type MutableAnalysisModel = {
  -readonly [K in keyof AnalysisModel]: AnalysisModel[K] extends readonly (infer U)[]
    ? U[]
    : AnalysisModel[K]
}

function mutable(model: AnalysisModel): MutableAnalysisModel {
  return structuredClone(model) as MutableAnalysisModel
}

/** 把第一条工况换成带 `prescribedDisplacements` 的同一工况（IR 字段不可变，整条替换）。 */
function withPrescribed(
  model: AnalysisModel,
  prescribed: readonly { readonly node: number; readonly values: readonly number[] }[],
): AnalysisModel {
  const first = model.cases![0]!
  return {
    ...model,
    cases: [
      { ...first, prescribedDisplacements: prescribed } as AnalysisCase,
      ...(model.cases ?? []).slice(1),
    ],
  }
}

function beamAlongX(): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
    ],
    elements: [
      {
        id: 1,
        type: 'frame3d',
        nodes: [1, 2],
        props: {
          E: 3.0e10,
          b: 0.3,
          h: 0.6,
          bDir: [0, -1, 0],
          hDir: [0, 0, 1],
        },
      },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 2, dof: 2, value: -1000 }],
      },
    ],
  }
}

/** 一根沿全局 Z 的柱，截面 400×600（宽 400 沿 X，高 600 沿 Y）。 */
function columnAlongZ(): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [0, 0, 4] },
    ],
    elements: [
      {
        id: 1,
        type: 'frame3d',
        nodes: [1, 2],
        props: {
          E: 3.0e10,
          b: 0.4,
          h: 0.6,
          bDir: [0, 1, 0],
          hDir: [1, 0, 0],
        },
      },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 2, dof: 0, value: 100 }],
      },
    ],
  }
}

test('femrs 局部轴：水平杆件沿 X（SAP2000 u=+X, v=+Z, w=-Y）', () => {
  const { u, v, w } = frameAxes([0, 0, 0], [6, 0, 0])
  assertVector(u, [1, 0, 0])
  assertVector(v, [0, 0, 1])
  assertVector(w, [0, -1, 0])
})

test('femrs 局部轴：竖向杆件沿 Z（v=+X, w=+Y）', () => {
  const { u, v, w } = frameAxes([0, 0, 0], [0, 0, 4])
  assertVector(u, [0, 0, 1])
  assertVector(v, [1, 0, 0], '竖杆的局部 v（SAP 2 轴）取全局 +X')
  assertVector(w, [0, 1, 0], '竖杆的局部 w（SAP 3 轴）= u×v = +Y')
})

/**
 * 3-4-5 斜杆（0,0,0）→(3,0,4)：300×600 矩形，柱脚固接，端部竖向荷载。
 *
 * 默认截面方向取 SAP2000 正确基：`hDir = v = (-0.8, 0, 0.6)`、
 * `bDir = w = u × v = (0, -1, 0)`。用 `props` 可替换成"旧 IR"的坏基，
 * 专门测求解侧守卫。
 */
function inclinedBeam345(
  props: Readonly<Record<string, unknown>> = {},
): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [3, 0, 4] },
    ],
    elements: [
      {
        id: 1,
        type: 'frame3d',
        nodes: [1, 2],
        props: {
          E: 3.0e10,
          b: 0.3,
          h: 0.6,
          bDir: [0, -1, 0],
          hDir: [-0.8, 0, 0.6],
          ...props,
        },
      },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 2, dof: 2, value: -1000 }],
      },
    ],
  }
}

test('求解守卫：斜杆旧 IR（hDir=(0,0,1)）在投影前显式失败，不静默算错', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  // ADR §5.3 修复前派生的斜杆 hDir 是全局 Z，与杆轴不垂直（点积 = 0.8）。
  // 应力层早就 skipped；求解侧过去会照常投影、把绕局部 z 的刚度乘上 0.36。
  await assert.rejects(
    () => solver.solve(inclinedBeam345({ hDir: [0, 0, 1] })).then(toLegacyResult),
    /hDir（v）[\s\S]*不垂直[\s\S]*0\.8[\s\S]*拒绝投影[\s\S]*重新派生/,
  )
})

test('求解守卫：非单位 / 非正交的截面基同样显式失败', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () => solver.solve(inclinedBeam345({ bDir: [0, 2, 0] })).then(toLegacyResult),
    /bDir（w）[\s\S]*单位向量/,
  )
  // 两根轴都垂直于杆轴（沿 X）、但彼此不正交（|v·w| = 0.6）。
  await assert.rejects(
    () => solver.solve(withElementProps(beamAlongX(), { bDir: [0, -1, 0], hDir: [0, -0.6, 0.8] })).then(toLegacyResult),
    /不互相垂直/,
  )
})

test('求解守卫：水平 / 竖直 / 3-4-5 斜杆 / 带 beta 的斜杆全部放行', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  // 带 beta 的斜杆：u/v 绕 e1 转 30°，仍垂直于 e1、仍互相垂直。
  const beta = (30 * Math.PI) / 180
  const cos = Math.cos(beta)
  const sin = Math.sin(beta)
  const rotated = inclinedBeam345({
    bDir: [0 * cos + -0.8 * sin, 1 * cos + 0 * sin, 0 * cos + 0.6 * sin],
    hDir: [0 * -sin + -0.8 * cos, 1 * -sin + 0 * cos, 0 * -sin + 0.6 * cos],
  })

  await solver.solve(beamAlongX()).then(toLegacyResult)
  await solver.solve(columnAlongZ()).then(toLegacyResult)
  await solver.solve(inclinedBeam345()).then(toLegacyResult)
  await solver.solve(rotated).then(toLegacyResult)
  // 每次 solve 构造一个 FemModel（models 按求解顺序追加）；四个单元都要真正进内核。
  assert.equal(models.length, 4, '四种正常基都应真正进入求解')
  assert.deepEqual(models.map((model) => model.frames.length), [1, 1, 1, 1])
})


test('惯性矩投影：水平梁 300×600 的弱轴 Iv 落 femrs iy、强轴 Iw 落 femrs iz', () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  return solver.solve(beamAlongX()).then(toLegacyResult).then(() => {
    const frame = models[0]!.frames[0]!
    // SAP2000 弱轴 Iv = h·b³/12 = 0.6 × 0.3³ / 12 = 1.35e-3（femrs iy）
    assert.ok(Math.abs(frame.iy - 1.35e-3) < 1e-12, `iy = ${frame.iy}`)
    // SAP2000 强轴 Iw = b·h³/12 = 0.3 × 0.6³ / 12 = 5.4e-3（femrs iz）
    assert.ok(Math.abs(frame.iz - 5.4e-3) < 1e-12, `iz = ${frame.iz}`)
  })
})

test('惯性矩投影：竖向柱 400×600 的 Iv 落 femrs iy、Iw 落 femrs iz', () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  return solver.solve(columnAlongZ()).then(toLegacyResult).then(() => {
    const frame = models[0]!.frames[0]!
    // 竖柱 v=+X, w=+Y：Iv = h·b³/12 = 0.6 × 0.4³ / 12（femrs iy）
    assert.ok(Math.abs(frame.iy - (0.6 * 0.4 ** 3) / 12) < 1e-12, `iy = ${frame.iy}`)
    // Iw = b·h³/12 = 0.4 × 0.6³ / 12（femrs iz）
    assert.ok(Math.abs(frame.iz - (0.4 * 0.6 ** 3) / 12) < 1e-12, `iz = ${frame.iz}`)
  })
})

test('求解：结果带完整溯源信息', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({
    load: () => module as never,
    derivationFingerprint: 'default/v1',
  })

  // 溯源由 `solve()`（完整结果）给出；这条用例钉的是**求解器**的溯源口径。
  const result = await solver.solve(beamAlongX())

  assert.equal(result.provenance.solverId, 'femrs')
  assert.equal(result.provenance.solverVersion, 'fake-1.0.0')
  assert.equal(result.provenance.derivationFingerprint, 'default/v1')
  assert.ok(result.provenance.inputHash.length > 0, '必须有输入哈希')
  assert.deepEqual(result.provenance.elementTypes, ['frame3d'])
  assert.ok(caseResultOf(result, '恒载'), '应按工况名索引结果')
})

test('求解：相同输入得到相同的输入哈希', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const a = await solver.solve(beamAlongX()).then(toLegacyResult)
  const b = await solver.solve(beamAlongX()).then(toLegacyResult)
  assert.equal(a.provenance.inputHash, b.provenance.inputHash)
})

test('求解：不支持的单元类型显式失败', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = mutable(beamAlongX())
  // shell4 / hex8 都已支持，这里用一个真正未登记的类型验证同一道闸门。
  model.elements[0] = { id: 1, type: 'solid27', nodes: [1, 2], props: {} }
  await assert.rejects(() => solver.solve(model).then(toLegacyResult), /不支持这些单元类型/)
})

test('求解：模型不自洽时拒绝求解', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = mutable(beamAlongX())
  model.elements[0] = { ...model.elements[0]!, nodes: [1, 99] }
  await assert.rejects(() => solver.solve(model).then(toLegacyResult), /分析模型不自洽/)
})

test('求解：缺截面方向时显式失败，不猜惯性矩', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = mutable(beamAlongX())
  model.elements[0] = {
    ...model.elements[0]!,
    props: { E: 3.0e10, b: 0.3, h: 0.6 },
  }
  await assert.rejects(() => solver.solve(model).then(toLegacyResult), /缺少必需属性 bDir/)
})

/* ───────────── 截面特性来源：显式 A/Iu/Iv/J 与矩形 b/h 二选一 ───────────── */

const E_MODULUS = 3.0e10

/**
 * 与 300×600（宽 0.3 沿全局 Y、高 0.6 沿全局 Z）等价的显式截面特性。
 *
 * 用 `rectanglePrincipalMoments` 生成而不是手抄十进制常量：
 * 这里要证明的是"两条来源经过适配层后完全等价"，不是矩形特性公式本身
 * （公式在 `bio-struct-model` 的 `section.test.ts` 已单独测过）。
 * 手抄常量会引入 1 ulp 差异，让"逐位一致"的断言变成噪声。
 */
const EQUIVALENT_MOMENTS = rectanglePrincipalMoments({ b: 0.3, h: 0.6 })

/** 在 `beamAlongX` 的第一个单元上换一组 props（IR 只读，所以重新构造对象）。 */
function beamWithProps(props: Readonly<Record<string, unknown>>): AnalysisModel {
  const base = beamAlongX()
  return { ...base, elements: [{ ...base.elements[0]!, props }] }
}

test('截面来源：只给 properties 路径（无 b/h）可求解，J 原样传入、Iv/Iw 由 props 直接投影', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await solver.solve(beamWithProps({ E: E_MODULUS, ...EQUIVALENT_MOMENTS, bDir: [0, -1, 0], hDir: [0, 0, 1] })).then(toLegacyResult)

  const frame = models[0]!.frames[0]!
  // 这就是文档层 properties 路径派生出的 props 形状：只有 A/Iv/Iw/J，没有 b/h。
  assert.equal(frame.a, EQUIVALENT_MOMENTS.A, 'A 直接取 props.A')
  assert.equal(frame.j, EQUIVALENT_MOMENTS.J, 'J 直接取 props.J，不由 Iv/Iw 重算')
  // 沿 X 的梁：SAP2000 v = +Z = hDir（弱轴 Iv 落 femrs iy），w = -Y = bDir（强轴 Iw 落 femrs iz）。
  assert.equal(frame.iy, EQUIVALENT_MOMENTS.Iv, '弱轴 Iv 落在局部 v（femrs iy）')
  assert.equal(frame.iz, EQUIVALENT_MOMENTS.Iw, '强轴 Iw 落在局部 w（femrs iz）')
})

test('截面来源：properties 路径与等价矩形 b/h 路径的 addFrame3D 参数逐位一致', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await solver.solve(beamAlongX()).then(toLegacyResult)
  await solver.solve(beamWithProps({ E: E_MODULUS, ...EQUIVALENT_MOMENTS, bDir: [0, -1, 0], hDir: [0, 0, 1] })).then(toLegacyResult)

  const viaRect = models[0]!.frames[0]!
  const viaProperties = models[1]!.frames[0]!
  // 核心证据：两条来源必须在几何换算之后落到完全相同的刚度参数上。
  assert.deepEqual(
    [viaProperties.e, viaProperties.a, viaProperties.iy, viaProperties.iz, viaProperties.j],
    [viaRect.e, viaRect.a, viaRect.iy, viaRect.iz, viaRect.j],
  )
})

test('截面来源：properties 与 b/h 同时给出时以 properties 为准，故意不一致的 b/h 不参与', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  // b=h=0.9 是**故意**与 A/Iv/Iw/J 不一致的尺寸，用来抓"特性被尺寸覆盖"。
  await solver.solve(beamWithProps({
      E: E_MODULUS,
      ...EQUIVALENT_MOMENTS,
      b: 0.9,
      h: 0.9,
      bDir: [0, -1, 0],
      hDir: [0, 0, 1],
    })).then(toLegacyResult)

  const frame = models[0]!.frames[0]!
  const fromWrongDimensions = rectanglePrincipalMoments({ b: 0.9, h: 0.9 })
  assert.equal(frame.a, EQUIVALENT_MOMENTS.A)
  assert.equal(frame.iy, EQUIVALENT_MOMENTS.Iv)
  assert.equal(frame.iz, EQUIVALENT_MOMENTS.Iw)
  assert.equal(frame.j, EQUIVALENT_MOMENTS.J)
  assert.notEqual(frame.iy, fromWrongDimensions.Iv, '若用了 b/h，iy 会是另一个值')
})

test('截面来源：既无 properties 也无 b/h 时显式失败，消息含两类键名与实际键', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () => solver.solve(beamWithProps({ E: E_MODULUS, bDir: [0, -1, 0], hDir: [0, 0, 1] })).then(toLegacyResult),
    (error: unknown) => {
      assert.ok(error instanceof Error, '应抛 Error')
      assert.match(error.message, /properties\.A\/Iv\/Iw\/J/, '必须点名显式特性这条路')
      assert.match(error.message, /b\/h/, '必须点名矩形尺寸这条路')
      assert.match(
        error.message,
        /实际 props 键：\[E, bDir, hDir\]/,
        '必须列出实际拿到的键，用户才知道自己给了什么',
      )
      assert.match(error.message, /不猜截面/, '必须说明适配层不做猜测')
      return true
    },
  )
})

test('截面来源：A 为 0 且 b/h 有效时显式失败，不静默改走 b/h', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () =>
      solver.solve(beamWithProps({
          E: E_MODULUS,
          ...EQUIVALENT_MOMENTS,
          A: 0,
          // b/h 有效——如果实现"先看有效性再选路径"，就会静默用它们。
          b: 0.3,
          h: 0.6,
          bDir: [0, -1, 0],
          hDir: [0, 0, 1],
        })).then(toLegacyResult),
    /A\/Iv\/Iw\/J 不合法[\s\S]*A=0[\s\S]*不会退回 b\/h/,
  )
})

test('截面来源：A 为负数时显式失败', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () =>
      solver.solve(beamWithProps({
          E: E_MODULUS,
          ...EQUIVALENT_MOMENTS,
          A: -0.18,
          b: 0.3,
          h: 0.6,
          bDir: [0, -1, 0],
          hDir: [0, 0, 1],
        })).then(toLegacyResult),
    /A\/Iv\/Iw\/J 不合法[\s\S]*A=-0\.18/,
  )
})

test('截面来源：A 为 NaN 时显式失败', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () =>
      solver.solve(beamWithProps({
          E: E_MODULUS,
          ...EQUIVALENT_MOMENTS,
          A: Number.NaN,
          b: 0.3,
          h: 0.6,
          bDir: [0, -1, 0],
          hDir: [0, 0, 1],
        })).then(toLegacyResult),
    /A\/Iv\/Iw\/J 不合法[\s\S]*A=NaN/,
  )
})

test('截面来源：J 为 Infinity 时显式失败（任一特性键非法都不放行）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () =>
      solver.solve(beamWithProps({
          E: E_MODULUS,
          ...EQUIVALENT_MOMENTS,
          J: Number.POSITIVE_INFINITY,
          b: 0.3,
          h: 0.6,
          bDir: [0, -1, 0],
          hDir: [0, 0, 1],
        })).then(toLegacyResult),
    /J 缺失或不是正的有限数[\s\S]*J=Infinity/,
  )
})

test('截面来源：A/Iv/Iw/J 只给一部分时显式失败并点名缺项，不回退 b/h', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () =>
      solver.solve(beamWithProps({
          E: E_MODULUS,
          A: EQUIVALENT_MOMENTS.A,
          Iv: EQUIVALENT_MOMENTS.Iv,
          // 缺 Iw / J；b/h 有效，但特性键已经"认领"了这条路径。
          b: 0.3,
          h: 0.6,
          bDir: [0, -1, 0],
          hDir: [0, 0, 1],
        })).then(toLegacyResult),
    /Iw \/ J 缺失或不是正的有限数/,
  )
})

test('截面来源：properties 路径缺 bDir / hDir 仍显式失败（方向与特性来源无关）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () => solver.solve(beamWithProps({ E: E_MODULUS, ...EQUIVALENT_MOMENTS })).then(toLegacyResult),
    /缺少必需属性 bDir/,
  )
})

test('截面来源：矩形路径 b 为 0 时显式失败，不退化成零刚度', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () =>
      solver.solve(beamWithProps({ E: E_MODULUS, b: 0, h: 0.6, bDir: [0, -1, 0], hDir: [0, 0, 1] })).then(toLegacyResult),
    /b\/h[\s\S]*b=0/,
  )
})

test('截面来源：properties 路径的主轴与 femrs 局部轴不重合时按投影计算', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  // 绕 +X 轴把 (v=hDir, w=bDir) 转一个角度（u × hDir = bDir，单位正交）。
  const hDir = [0, 0.8, 0.6]
  const bDir = [0, -0.6, 0.8]
  await solver.solve(beamWithProps({ E: E_MODULUS, ...EQUIVALENT_MOMENTS, bDir, hDir })).then(toLegacyResult)

  const frame = models[0]!.frames[0]!
  // v_ref=(0,0,1), w_ref=(0,-1,0)：
  // Iw(ref) = Iw*0.36 + Iv*0.64, Iv(ref) = Iw*0.64 + Iv*0.36
  const expectedIy = EQUIVALENT_MOMENTS.Iw * 0.8 * 0.8 + EQUIVALENT_MOMENTS.Iv * 0.6 * 0.6
  const expectedIz = EQUIVALENT_MOMENTS.Iw * 0.6 * 0.6 + EQUIVALENT_MOMENTS.Iv * 0.8 * 0.8
  assert.ok(Math.abs(frame.iy - expectedIy) < 1e-15, `iy = ${frame.iy}，期望 ${expectedIy}`)
  assert.ok(Math.abs(frame.iz - expectedIz) < 1e-15, `iz = ${frame.iz}，期望 ${expectedIz}`)
  assert.notEqual(frame.iy, EQUIVALENT_MOMENTS.Iv, '投影必须真的发生，不能把 Iv 直接当 iy')
})

test('截面来源：E 不是正的有限数时显式失败，并列出实际 props 键', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  // 键存在（能过 IR 校验的 requiredProps），但值不是数字——只能由适配层挡住。
  await assert.rejects(
    () =>
      solver.solve(beamWithProps({
          E: '3e10',
          ...EQUIVALENT_MOMENTS,
          bDir: [0, 1, 0],
          hDir: [0, 0, 1],
        })).then(toLegacyResult),
    /弹性模量 E="3e10" 非法[\s\S]*实际 props 键/,
  )

  // NaN E 同样必须挡住：否则刚度矩阵整片 NaN，内核不会报错。
  await assert.rejects(
    () =>
      solver.solve(beamWithProps({
          E: Number.NaN,
          ...EQUIVALENT_MOMENTS,
          bDir: [0, 1, 0],
          hDir: [0, 0, 1],
        })).then(toLegacyResult),
    /弹性模量 E=NaN 非法/,
  )
})


/* ───────────── Timoshenko：ν 与主方向剪切面积 Asu/Asv 的接线 ───────────── */

/** 在给定模型的第一个单元 props 上补几个键（IR 只读，重新构造对象）。 */
function withElementProps(
  base: AnalysisModel,
  extra: Readonly<Record<string, unknown>>,
): AnalysisModel {
  return {
    ...base,
    elements: [{ ...base.elements[0]!, props: { ...base.elements[0]!.props, ...extra } }],
  }
}

test('材料 ν：作为 addFrame3D 尾部参数传给内核；没给时传 undefined', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await solver.solve(withElementProps(beamAlongX(), { nu: 0.2 })).then(toLegacyResult)
  await solver.solve(beamAlongX()).then(toLegacyResult)

  assert.equal(models[0]!.frames[0]!.nu, 0.2)
  // 缺省必须原样交给 wasm（它的兼容缺省是 0.3）；适配层补 0.3 会让
  // "材料没给 ν"与"材料给了 0.3"在结果里再也分不开。
  assert.equal(models[1]!.frames[0]!.nu, undefined)
})

test('剪切面积：水平梁 Asv→as_y、Asw→as_z（与 Iv→iy、Iw→iz 同一投影）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  // 沿 +X 的梁：hDir = 全局 +Z = v，bDir = 全局 -Y = w。
  await solver.solve(withElementProps(beamAlongX(), { Asv: 0.12, Asw: 0.2 })).then(toLegacyResult)

  const frame = models[0]!.frames[0]!
  assert.equal(frame.asY, 0.12, 'Asv 是剪力沿 v 的剪切面积，落在 femrs asY')
  assert.equal(frame.asZ, 0.2, 'Asw 是剪力沿 w 的剪切面积，落在 femrs asZ')
})

test('剪切面积：竖向柱 Asv→as_y、Asw→as_z（SAP 竖直杆 v=+X, w=+Y）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await solver.solve(withElementProps(columnAlongZ(), { Asv: 0.3, Asw: 0.4 })).then(toLegacyResult)

  const frame = models[0]!.frames[0]!
  assert.equal(frame.asY, 0.3)
  assert.equal(frame.asZ, 0.4)
})

test('剪切面积：截面主轴旋转时按平方权重投影（与 Iv/Iw 同一公式）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  const hDir = [0, 0.8, 0.6]
  const bDir = [0, -0.6, 0.8]
  await solver.solve(withElementProps(beamAlongX(), { bDir, hDir, Asv: 1, Asw: 4 })).then(toLegacyResult)

  const frame = models[0]!.frames[0]!
  const expectedAsY = 1 * 0.6 * 0.6 + 4 * 0.8 * 0.8
  const expectedAsZ = 1 * 0.8 * 0.8 + 4 * 0.6 * 0.6
  const asY = frame.asY
  const asZ = frame.asZ
  assert.ok(asY !== undefined, '求解器必须把投影后的 as_y 传给内核')
  assert.ok(asZ !== undefined, '求解器必须把投影后的 as_z 传给内核')
  assert.ok(Math.abs(asY - expectedAsY) < 1e-15, `asY = ${String(asY)}`)
  assert.ok(Math.abs(asZ - expectedAsZ) < 1e-15, `asZ = ${String(asZ)}`)
  assert.notEqual(asY, asZ, '投影必须真的发生，不能把 Asv 直接当 as_y')
})

test('剪切面积：都不给时 as_y/as_z 传 undefined（内核按 κ·A）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(beamAlongX()).then(toLegacyResult)
  const frame = models[0]!.frames[0]!
  assert.equal(frame.asY, undefined)
  assert.equal(frame.asZ, undefined)
})

test('剪切面积：Infinity 表示该方向忽略剪切，且不会变成 NaN', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  // 两向都 Infinity：退化 Euler–Bernoulli（内核 φ = 0）。
  await solver.solve(withElementProps(beamAlongX(), {
      Asv: Number.POSITIVE_INFINITY,
      Asw: Number.POSITIVE_INFINITY,
    })).then(toLegacyResult)
  // 只给一向 Infinity：另一方向的有限值不能被 Infinity×0 污染成 NaN。
  await solver.solve(withElementProps(beamAlongX(), { Asv: Number.POSITIVE_INFINITY, Asw: 0.15 })).then(toLegacyResult)

  const both = models[0]!.frames[0]!
  assert.equal(both.asY, Number.POSITIVE_INFINITY)
  assert.equal(both.asZ, Number.POSITIVE_INFINITY)

  const mixed = models[1]!.frames[0]!
  assert.equal(mixed.asY, Number.POSITIVE_INFINITY)
  assert.equal(mixed.asZ, 0.15, '权重为 0 的方向必须跳过 Infinity，而不是 Infinity×0=NaN')
})

test('剪切面积：只给一个主方向时显式失败（同一对主轴缺一不可）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () => solver.solve(withElementProps(beamAlongX(), { Asv: 0.15 })).then(toLegacyResult),
    /只给出了一个主方向剪切面积[\s\S]*必须成对给出/,
  )
})

test('剪切面积：非正 / NaN 时显式失败，不静默退化成零刚度', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  for (const bad of [0, -0.15, Number.NaN]) {
    await assert.rejects(
      () => solver.solve(withElementProps(beamAlongX(), { Asv: bad, Asw: 0.15 })).then(toLegacyResult),
      /Asv=.*非法[\s\S]*剪切面积必须是正的有限数/,
      `Asv=${String(bad)} 应被拒绝`,
    )
  }
})

test('材料 ν：≤ −1 或非有限时显式失败（G 会变负 / NaN）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  for (const bad of [-1, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
    await assert.rejects(
      () => solver.solve(withElementProps(beamAlongX(), { nu: bad })).then(toLegacyResult),
      /泊松比 nu=.*非法[\s\S]*G = E\/\(2\(1\+ν\)\)/,
      `nu=${String(bad)} 应被拒绝`,
    )
  }
})

test('求解：约束掩码正确展开为自由度列表', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = mutable(beamAlongX())
  model.restraints = [{ node: 1, fixed: 0b000111 }]
  await solver.solve(model).then(toLegacyResult)
  assert.deepEqual(models[0]!.fixed.get(1), [0, 1, 2])
})

test('求解：自重系数乘默认 g 后传给内核（内核要加速度，不是系数）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = mutable(beamAlongX())
  model.cases = [
    { name: '恒载', type: 'linear-static', spec: { type: 'linear-static' }, gravity: 1 },
  ]
  await solver.solve(model).then(toLegacyResult)
  // IR 的 gravity 是系数；内核 solveStaticWithGravity 要的是 m/s²。
  // 直接传系数会让 gravity: 1 的自重偏小约 9.8 倍，而且不会报错。
  assert.equal(models[0]!.gravity, 9.80665)
})

test('求解：自重加速度可由选项覆盖（系数 × 自定义 g）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never, gravity: 10 })
  const model = mutable(beamAlongX())
  model.cases = [
    { name: '恒载', type: 'linear-static', spec: { type: 'linear-static' }, gravity: 1.2 },
  ]
  await solver.solve(model).then(toLegacyResult)
  assert.equal(models[0]!.gravity, 12)
})

test('自重范围 gravityElementFilterOf：缺省 = 全部；空数组 = 一个都不施加（不是全部）', () => {
  const elements = new Set([1, 2, 3])
  // 缺省：undefined = 全部单元（旧行为逐位不变）。
  assert.equal(gravityElementFilterOf({ name: '恒载' }, elements), undefined)
  assert.equal(
    gravityElementFilterOf({ name: '恒载', gravity: 1 }, elements),
    undefined,
  )
  // 空数组：一个都不施加。**不能**理解成"全部"——那样会把自重整份加进去。
  const empty = gravityElementFilterOf({ name: '恒载', gravity: 1, gravityElements: [] }, elements)
  assert.ok(empty instanceof Set)
  assert.equal(empty.size, 0)
  // 子集：只保留列出的单元（重复 id 去重，按单元施加一次）。
  const subset = gravityElementFilterOf(
    { name: '恒载', gravity: 1, gravityElements: [2, 3, 3] },
    elements,
  )
  assert.deepEqual([...(subset ?? [])].sort(), [2, 3])
  // 没有自重系数时范围不参与计算：返回 undefined，避免把密度清零后 mass 变 0。
  assert.equal(
    gravityElementFilterOf({ name: '恒载', gravity: 0, gravityElements: [1] }, elements),
    undefined,
  )
})

test('自重范围 gravityElementFilterOf：非法 / 悬空 id 显式失败（不静默丢自重）', () => {
  const elements = new Set([1, 2])
  assert.throws(
    () => gravityElementFilterOf({ name: '恒载', gravity: 1, gravityElements: [1.5] }, elements),
    /含非法单元 id/,
  )
  assert.throws(
    () => gravityElementFilterOf({ name: '恒载', gravity: 1, gravityElements: [99] }, elements),
    /引用了不存在的单元 99/,
  )
  assert.throws(
    () =>
      gravityElementFilterOf(
        { name: '恒载', gravity: 1, gravityElements: '1' as unknown as readonly number[] },
        elements,
      ),
    /必须是单元 id 数组/,
  )
})

test('自重范围 gravityElements：只给列出的单元设密度，其它置 0（杆件）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const base = beamAlongX()
  // 两根平行杆：1 号列出、2 号不列；两根都带 density，只有 1 号该产生自重。
  const model: MutableAnalysisModel = {
    ...base,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
      { id: 3, coords: [0, 1, 0] },
      { id: 4, coords: [6, 1, 0] },
    ],
    elements: [
      { ...base.elements[0]!, id: 1, nodes: [1, 2], props: { ...base.elements[0]!.props, density: 2500 } },
      { ...base.elements[0]!, id: 2, nodes: [3, 4], props: { ...base.elements[0]!.props, density: 2500 } },
    ],
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        gravity: 1,
        gravityElements: [1],
      },
    ],
  }
  model.restraints = [
    { node: 1, fixed: 0b111111 },
    { node: 3, fixed: 0b111111 },
  ]
  await solver.solve(model).then(toLegacyResult)
  const fake = models[0]!
  const byId = new Map(fake.frames.map((frame) => [frame.id, frame]))
  assert.equal(byId.get(1)!.density, 2500, '列出的单元保留真实密度（由内核按 ρ·A·g 施加）')
  assert.equal(byId.get(2)!.density, 0, '未列出的单元密度置 0 = 不产生自重')
})

test('自重范围 gravityElements：壳的密度同样只留在列出的单元上', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const base = shellModel({ E: 3.0e10, nu: 0.2, thickness: 0.2, density: 2500 })
  const second = base.elements[0]!
  const model: AnalysisModel = {
    ...base,
    nodes: [
      ...base.nodes,
      { id: 5, coords: [0, 0, 1] },
      { id: 6, coords: [4, 0, 1] },
      { id: 7, coords: [4, 3, 1] },
      { id: 8, coords: [0, 3, 1] },
    ],
    elements: [
      base.elements[0]!,
      { ...second, id: 2, nodes: [5, 6, 7, 8] },
    ],
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b111111 },
      { node: 5, fixed: 0b111111 },
      { node: 6, fixed: 0b111111 },
    ],
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        gravity: 1,
        gravityElements: [2],
      },
    ],
  }
  await solver.solve(model).then(toLegacyResult)
  const shells = models[0]!.shells
  const byId = new Map(shells.map((shell) => [shell.id, shell]))
  assert.equal(byId.get(1)!.density, 0)
  assert.equal(byId.get(2)!.density, 2500)
})

test('自重范围 gravityElements：空数组被 IR 校验显式拒绝（不会静默按"全部"）', async () => {
  // T1 的 IR 契约把空数组定为 error：`gravityElements` 缺省 = 全部单元，空数组会被
  // 理解成"没有任何构件自重"。适配层在过滤函数里按"一个都不施加"兜底（绝不按
  // "全部"），但正常路径根本到不了那里——`solve` 先跑 IR 校验并拒绝。
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const base = beamAlongX()
  await assert.rejects(
    () => solver.solve({
      ...base,
      elements: [
        { ...base.elements[0]!, props: { ...base.elements[0]!.props, density: 2500 } },
      ],
      cases: [
        {
          name: '恒载',
          type: 'linear-static',
          spec: { type: 'linear-static' },
          gravity: 1,
          gravityElements: [],
        },
      ],
    }).then(toLegacyResult),
    /loadcase-gravity-elements-empty/,
    '空数组必须显式失败，而不是被悄悄当成"全部"',
  )
})

test('自重范围 gravityElements：部分覆盖时不导出 mass（局部质量不能冒充模型质量）', async () => {
  const { module, models } = makeFakeModule({ mass: () => new Float64Array([0, 0, 1, 0, 0, 0]) })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = beamAlongX()
  const element = { ...base.elements[0]!, props: { ...base.elements[0]!.props, density: 2500 } }
  // 第二根杆与第一根平行（局部轴相同），才能沿用同一份 bDir/hDir。
  const second = { ...element, id: 2, nodes: [3, 4] as const }
  const model: AnalysisModel = {
    ...base,
    nodes: [...base.nodes, { id: 3, coords: [0, 1, 0] }, { id: 4, coords: [6, 1, 0] }],
    elements: [element, second],
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 3, fixed: 0b111111 },
    ],
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        gravity: 1,
        gravityElements: [1],
      },
    ],
  }
  const result = await solver.solve(model).then(toLegacyResult)
  assert.equal(result.cases['恒载']?.mass, undefined, '部分单元密度被清零时 mass 不代表模型质量')
  void models

  // 全部列出时 mass 仍按内核给的原样导出。
  const complete = await solver.solve({
    ...model,
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        gravity: 1,
        gravityElements: [1, 2],
      },
    ],
  }).then(toLegacyResult)
  assert.ok(complete.cases['恒载']?.mass !== undefined, '全部单元都列出的范围不影响 mass')
})

test('自重范围 gravityElements：非法 / 悬空的单元 id 显式失败', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const base = beamAlongX()
  for (const bad of [[0], [-1], [1.5], ['1'] as unknown as number[]]) {
    await assert.rejects(
      () => solver.solve({
        ...base,
        cases: [
          {
            name: '恒载',
            type: 'linear-static',
            spec: { type: 'linear-static' },
            gravity: 1,
            gravityElements: bad,
          },
        ],
      }).then(toLegacyResult),
      /gravityElements 含非法单元 id/,
      `gravityElements=${JSON.stringify(bad)} 应被拒绝`,
    )
  }
  await assert.rejects(
    () => solver.solve({
      ...base,
      cases: [
        {
          name: '恒载',
          type: 'linear-static',
          spec: { type: 'linear-static' },
          gravity: 1,
          gravityElements: [99],
        },
      ],
    }).then(toLegacyResult),
    /gravityElements 引用了不存在的单元 99/,
  )
  await assert.rejects(
    () => solver.solve({
      ...base,
      cases: [
        {
          name: '恒载',
          type: 'linear-static',
          spec: { type: 'linear-static' },
          gravity: 1,
          gravityElements: '1' as unknown as number[],
        },
      ],
    }).then(toLegacyResult),
    /gravityElements=.*必须是单元 id 数组/,
  )
})

test('求解：单元 density 作为 addFrame3D 第 13 参传给内核', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const base = beamAlongX()
  const model: AnalysisModel = {
    ...base,
    elements: [
      { ...base.elements[0]!, props: { ...base.elements[0]!.props, density: 2500 } },
    ],
  }
  await solver.solve(model).then(toLegacyResult)
  assert.equal(models[0]!.frames[0]!.density, 2500, '缺这一参时内核把自重当 0')
})

test('求解：指定位移走 setConstraint，值原样传给内核（不翻转符号）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = mutable(beamAlongX())
  // 全局 Z 向上：向下沉降 0.01 m 在 IR 里就是 -0.01（派生不翻转，适配层也不翻转）。
  model.restraints = [{ node: 1, fixed: 0b111, settlement: [0, 0, -0.01, 0, 0, 0] }]
  await solver.solve(model).then(toLegacyResult)

  const fake = models[0]!
  assert.deepEqual(fake.fixed.get(1), [0, 1, 2], '固定掩码仍展开给 fixNode')
  assert.deepEqual(
    fake.constraints,
    [{ node: 1, comp: 2, value: -0.01 }],
    '只有非零沉降分量调用 setConstraint，且符号不变',
  )
  assert.deepEqual(fake.springs, [], '没给弹簧时不应调用 addSpring')
})

test('求解：工况级强制位移在模型级约束之后 setConstraint（非零分量）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = withPrescribed(beamAlongX(), [
    { node: 2, values: [0.01, 0, 0, 0, 0, -0.002] },
  ])
  await solver.solve(model).then(toLegacyResult)
  assert.deepEqual(
    models[0]!.constraints,
    [
      { node: 2, comp: 0, value: 0.01 },
      { node: 2, comp: 5, value: -0.002 },
    ],
    '只对非零分量调用 setConstraint，值原样传（不翻转符号）',
  )
})

test('求解：同一 (结点, 自由度) 多条强制位移先累加再 setConstraint', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = withPrescribed(beamAlongX(), [
    { node: 2, values: [0.01, 0, 0, 0, 0, 0] },
    { node: 2, values: [0.005, 0, 0, 0, 0, 0] },
    { node: 2, values: [-0.002, 0, 0, 0, 0, 0] },
  ])
  await solver.solve(model).then(toLegacyResult)
  assert.deepEqual(
    models[0]!.constraints,
    [{ node: 2, comp: 0, value: 0.013 }],
    '逐条 setConstraint 只会留下最后一条（覆盖语义），必须先求和',
  )
})

test('求解：工况强制位移覆盖模型级沉降（后写 setConstraint）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const base = mutable(beamAlongX())
  base.restraints = [{ node: 1, fixed: 0b111, settlement: [0, 0, -0.01, 0, 0, 0] }]
  const model = withPrescribed(base, [{ node: 1, values: [0, 0, 0.02, 0, 0, 0] }])
  await solver.solve(model).then(toLegacyResult)
  assert.deepEqual(
    models[0]!.constraints,
    [
      { node: 1, comp: 2, value: -0.01 },
      { node: 1, comp: 2, value: 0.02 },
    ],
    '模型级沉降先写、工况值后写，内核覆盖语义让工况值生效',
  )
})

test('求解：非零弹簧 + 工况强制位移 → 可读错误（不比内核 INVALID_MODEL 更晚）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const base = mutable(beamAlongX())
  base.restraints = [{ node: 2, fixed: 0, springs: [0, 0, 5e6, 0, 0, 0] }]
  const model = withPrescribed(base, [{ node: 2, values: [0, 0, 0.01, 0, 0, 0] }])
  await assert.rejects(
    () => solver.solve(model),
    /同时挂着弹簧/,
    '必须在 setConstraint 之前给可读原因',
  )
  assert.equal(models[0]?.constraints.length ?? 0, 0, '冲突时不应再施加任何约束位移')
})

test('求解：续算链遇到工况强制位移 → 显式拒绝（累计边界条件语义未实现）', async () => {
  const solver = new FemrsSolver({
    load: () => {
      throw new Error('链入口守卫应在加载内核之前拒绝')
    },
  })
  const base = beamAlongX()
  const model: AnalysisModel = {
    ...base,
    cases: [
      {
        ...base.cases![0]!,
        name: 'A',
        prescribedDisplacements: [{ node: 2, values: [0.01, 0, 0, 0, 0, 0] }],
      },
      { ...base.cases![0]!, name: 'B', continuesFrom: 'A' },
    ],
  }
  await assert.rejects(
    () => solver.solveChain({ model, caseNames: ['A', 'B'] }),
    /续算链.*强制位移/,
  )
})

test('求解：模态 / 非线性遇到工况强制位移 → 显式拒绝（不静默忽略）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const base = mutable(beamAlongX())
  for (const declared of [
    { type: 'modal' as const, spec: { type: 'modal' as const, numModes: 3, massSource: 'dead' as const, method: 'eigen' as const } },
    { type: 'nonlinear-static' as const, spec: { type: 'nonlinear-static' as const, numSteps: 5, tolerance: 1e-6, maxIterations: 10, loadApplication: 'full' as const } },
  ]) {
    const model: AnalysisModel = {
      ...base,
      cases: [
        {
          ...base.cases![0]!,
          ...declared,
          prescribedDisplacements: [{ node: 2, values: [0.01, 0, 0, 0, 0, 0] }],
        } as AnalysisCase,
      ],
    }
    await assert.rejects(
      () => solver.solveCase(model, '恒载'),
      /不支持按工况的强制节点位移/,
      `${declared.type} 必须显式拒绝`,
    )
  }
})

test('求解：弹簧刚度逐分量走 addSpring，0 分量跳过', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = mutable(beamAlongX())
  model.restraints = [
    { node: 1, fixed: 0, springs: [0, 0, 5e6, 0, 0, 1e5] },
  ]
  await solver.solve(model).then(toLegacyResult)

  assert.deepEqual(
    models[0]!.springs,
    [
      { node: 1, comp: 2, k: 5e6 },
      { node: 1, comp: 5, k: 1e5 },
    ],
    '0 = 不连接（不是无穷大刚度），必须跳过',
  )
})

test('求解：非线性 + 非零弹簧 → addSpring 在非线性路径被调用（不再拒绝）', async () => {
  const { module, models } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  // 固定 3 个平动、转动自由度挂弹簧：不是"约束 + 弹簧"冲突。
  const model = nonlinearCantileverModel({
    restraints: [{ node: 1, fixed: 0b111, springs: [0, 0, 0, 0, 0, 1e5] }],
  })
  await solver.solve(model).then(toLegacyResult)
  assert.deepEqual(
    models[0]!.springs,
    [{ node: 1, comp: 5, k: 1e5 }],
    '非线性装配已含节点弹簧，必须把非零分量传给 addSpring',
  )
})

test('求解：非线性结果透出 springForces；旧内核缺字段时缺省而不是补 0', async () => {
  const springForces = Float64Array.from([0, 0, 0, 0, 0, -250, 0, 0, 0, 0, 0, 0])
  const { module } = makeFakeModule({ nonlinear: fakeNonlinearResult({ springForces }) })
  const solver = new FemrsSolver({ load: () => module as never })
  const model = nonlinearCantileverModel({
    restraints: [{ node: 1, fixed: 0b111, springs: [0, 0, 0, 0, 0, 1e5] }],
  })
  const result = await solver.solve(model).then(toLegacyResult)
  assert.deepEqual(
    Array.from(result.cases['恒载']!.springForces ?? []),
    Array.from(springForces),
    '非线性结果必须透出弹簧反力（结构→地面，与位移同号）',
  )

  // 旧内核产物没有该字段：不能补一组 0（那会把"没算"写成"弹簧力为零"）。
  const old = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const oldResult = await new FemrsSolver({ load: () => old.module as never })
    .solve(model)
    .then(toLegacyResult)
  assert.equal(oldResult.cases['恒载']!.springForces, undefined)
})

test('求解：非线性下的指定位移允许（内核把指定位移与荷载一起按 λ 路径加载）', async () => {
  const { module, models } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const model = nonlinearCantileverModel({
    restraints: [{ node: 1, fixed: 0b111111, settlement: [0, 0, -0.01, 0, 0, 0] }],
  })
  await solver.solve(model).then(toLegacyResult)
  assert.deepEqual(models[0]!.constraints, [{ node: 1, comp: 2, value: -0.01 }])
})

test('求解：时程分析 + 指定位移显式拒绝（零初始构形会静默丢掉非零值）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const base = beamAlongX()
  const element = base.elements[0]!
  const model: AnalysisModel = {
    ...base,
    // 时程需要质量（缺密度会在更早的 #assertMass 失败，走不到约束检查）。
    elements: [{ ...element, props: { ...element.props, density: 2500 } }],
    restraints: [{ node: 1, fixed: 0b111, settlement: [0, 0, -0.01, 0, 0, 0] }],
    cases: [
      {
        name: '地震',
        type: 'time-history',
        spec: { type: 'time-history', linearity: 'linear', method: 'direct', dt: 0.01, steps: 2 },
        timeSeries: [{ node: 2, dof: 2, kind: 'const', a: 1000 }],
      },
    ],
  }
  await assert.rejects(
    () => solver.solve(model).then(toLegacyResult),
    /指定位移[\s\S]*无法在时程分析里施加|solveTransient[\s\S]*零初始构形/,
    '静默把非零沉降当成固定 0 是错误的结果',
  )
})

test('求解：弹簧反力透出到 CaseResult，并按组合系数叠加', async () => {
  const springForces = new Float64Array([0, 0, -1234, 0, 0, 0])
  const { module } = makeFakeModule({ springForces })
  const solver = new FemrsSolver({ load: () => module as never })
  const model = mutable(beamAlongX())
  // 只有弹簧支座（不固定任何自由度）：fake 模块不真的解方程，只验证接线。
  model.restraints = [{ node: 1, fixed: 0, springs: [0, 0, 5e6, 0, 0, 0] }]
  model.combinations = [{ name: '组合', kind: 'linear-add', factors: { 恒载: 2 } }]

  const result = await solver.solve(model).then(toLegacyResult)
  assert.deepEqual(
    Array.from(result.cases['恒载']!.springForces ?? []),
    Array.from(springForces),
    '弹簧反力（结构→地面，与 reactions 反号）必须透出',
  )
  assert.deepEqual(
    Array.from(result.cases['组合']!.springForces ?? []),
    Array.from(springForces).map((value) => value * 2),
    '弹簧反力是位移的线性函数，组合按系数叠加',
  )
})

test('求解：IR 里同一自由度既有固定掩码又有非零弹簧 → 适配层显式失败', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = mutable(beamAlongX())
  // 绕过文档校验直接解 IR 的情形：内核会报 INVALID_MODEL，适配层先给可操作说明。
  model.restraints = [{ node: 1, fixed: 0b100, springs: [0, 0, 5e6, 0, 0, 0] }]
  await assert.rejects(
    () => solver.solve(model).then(toLegacyResult),
    /自由度 2[\s\S]*同时被固定[\s\S]*弹簧/,
  )
})

test('求解：IR 里沉降与弹簧落在同一自由度 → 适配层显式失败', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = mutable(beamAlongX())
  model.restraints = [
    { node: 1, fixed: 0b111, springs: [0, 0, 5e6, 0, 0, 0], settlement: [0, 0, -0.01, 0, 0, 0] },
  ]
  await assert.rejects(
    () => solver.solve(model).then(toLegacyResult),
    /自由度 2[\s\S]*非零沉降[\s\S]*弹簧/,
  )
})

test('求解：工况名 __proto__ 不会污染结果对象', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = mutable(beamAlongX())
  model.cases = [
    {
      name: '__proto__',
      type: 'linear-static',
      spec: { type: 'linear-static' },
      forces: [{ node: 2, dof: 2, value: -1 }],
    },
  ]
  model.combinations = [
    { name: '含 __proto__ 的组合', kind: 'linear-add', factors: { ['__proto__']: 1.5 } },
  ]

  // 为隔离编排层（其状态表把 `__proto__` 当普通键写，见任务报告）这里直接解这条
  // 工况，再用公共 API 组合同一份静力结果，最后断言**结果表**不触发原型 setter。
  const outcome = await solver.solveCase(model, '__proto__')
  const staticResult = staticResultOf(outcome)
  assert.ok(staticResult !== undefined, '工况必须产出静力结果')

  const cases: Record<string, CaseOutcome> = {}
  Object.defineProperty(cases, '__proto__', {
    value: outcome,
    enumerable: true,
    writable: true,
    configurable: true,
  })
  const sources: Record<string, CaseResult> = {}
  Object.defineProperty(sources, '__proto__', {
    value: staticResult,
    enumerable: true,
    writable: true,
    configurable: true,
  })
  const combination = combineCaseResults(model.combinations![0]!, sources)
  const combinations: Record<string, CaseResult> = {}
  Object.defineProperty(combinations, '含 __proto__ 的组合', {
    value: combination,
    enumerable: true,
    writable: true,
    configurable: true,
  })
  const result = toLegacyResult({
    cases,
    combinations,
    statuses: { ['__proto__']: 'finished' },
    problems: {},
    provenance: {
      solverId: solver.solverId,
      solverVersion: solver.solverVersion,
      kernelVersion: solver.solverVersion,
      inputHash: 'proto',
      elementTypes: ['frame3d'],
      timestamp: new Date().toISOString(),
    },
  })

  assert.ok(Object.hasOwn(result.cases, '__proto__'), '工况名必须作为自有键存在')
  assert.ok(Object.hasOwn(result.cases, '含 __proto__ 的组合'), '组合结果也必须存在')
  assert.deepEqual(Object.keys(result.cases).sort(), ['__proto__', '含 __proto__ 的组合'].sort())
})

test('求解：荷载组合按线性叠加', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = mutable(beamAlongX())
  model.cases = [
    {
      name: '恒载',
      type: 'linear-static',
      spec: { type: 'linear-static' },
      forces: [{ node: 2, dof: 2, value: -100 }],
    },
    {
      name: '活载',
      type: 'linear-static',
      spec: { type: 'linear-static' },
      forces: [{ node: 2, dof: 2, value: -50 }],
    },
  ]
  model.combinations = [
    { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 活载: 1.4 } },
  ]

  const result = await solver.solve(model).then(toLegacyResult)

  assert.ok(result.cases['恒载'])
  assert.ok(result.cases['活载'])
  assert.ok(result.cases['基本组合'], '组合结果应出现')
})

test('求解：只解指定工况', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = mutable(beamAlongX())
  model.cases = [
    {
      name: '恒载',
      type: 'linear-static',
      spec: { type: 'linear-static' },
      forces: [{ node: 2, dof: 2, value: -100 }],
    },
    {
      name: '活载',
      type: 'linear-static',
      spec: { type: 'linear-static' },
      forces: [{ node: 2, dof: 2, value: -50 }],
    },
  ]

  const result = await solver.solve(model, { caseName: '活载' }).then(toLegacyResult)

  assert.equal(models.length, 1, '只应建一次模型')
  assert.deepEqual(Object.keys(result.cases), ['活载'])
})

test('求解：caseNames 批量只解所选工况', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = mutable(beamAlongX())
  model.cases = [
    {
      name: '恒载',
      type: 'linear-static',
      spec: { type: 'linear-static' },
      forces: [{ node: 2, dof: 2, value: -100 }],
    },
    {
      name: '活载',
      type: 'linear-static',
      spec: { type: 'linear-static' },
      forces: [{ node: 2, dof: 2, value: -50 }],
    },
    {
      name: '附加',
      type: 'linear-static',
      spec: { type: 'linear-static' },
      forces: [{ node: 2, dof: 2, value: -25 }],
    },
  ]

  const result = await solver.solve(model, { caseNames: ['恒载', '活载'] }).then(toLegacyResult)

  assert.deepEqual(Object.keys(result.cases).sort(), ['恒载', '活载'].sort())
})

test('求解：指定不存在的工况时显式失败', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    () => solver.solve(beamAlongX(), { caseName: '幽灵' }).then(toLegacyResult),
    /请求的工况不存在/,
  )
})

/** 在 beamAlongX 上换一个工况（IR 字段只读，所以重新构造对象）。 */
function beamWithLoadCase(loadCase: LoadCase): AnalysisModel {
  // 这个夹具只用于线性静力接线测试：工况类型显式写死为 linear-static。
  return {
    ...beamAlongX(),
    cases: [{ ...loadCase, type: 'linear-static', spec: { type: 'linear-static' } }],
  }
}

/** 在 beamAlongX 的第一个单元上加端部释放。 */
function beamWithReleases(releases: ElementReleases): AnalysisModel {
  const base = beamAlongX()
  return { ...base, elements: [{ ...base.elements[0]!, releases }] }
}

test('单元均布荷载：qy 映射到 udlY，qz 传 0', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(beamWithLoadCase({
      name: '恒载',
      elementLoads: [{ element: 1, components: [0, -8000, 0, 0, 0, 0] }],
    })).then(toLegacyResult)
  const frame = models[0]!.frames[0]!
  assert.equal(frame.udlY, -8000, 'qy 应原样映射到 udlY')
  assert.equal(frame.udlZ, 0, '未施加的 qz 应显式传 0，而不是留下未定义的方向')
})

test('单元均布荷载：qz 映射到 udlZ，qy 传 0', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(beamWithLoadCase({
      name: '恒载',
      elementLoads: [{ element: 1, components: [0, 0, -9000, 0, 0, 0] }],
    })).then(toLegacyResult)
  const frame = models[0]!.frames[0]!
  assert.equal(frame.udlY, 0)
  assert.equal(frame.udlZ, -9000)
})

test('单元均布荷载：qy 与 qz 同时施加', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(beamWithLoadCase({
      name: '恒载',
      elementLoads: [{ element: 1, components: [0, -1250, -2500, 0, 0, 0] }],
    })).then(toLegacyResult)
  const frame = models[0]!.frames[0]!
  assert.equal(frame.udlY, -1250)
  assert.equal(frame.udlZ, -2500)
})

test('单元均布荷载：同一单元多条荷载按分量求和，仍只调一次 addFrame3D', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(beamWithLoadCase({
      name: '恒载',
      elementLoads: [
        { element: 1, components: [0, -3000, 0, 0, 0, 0] },
        { element: 1, components: [0, 0, -4000, 0, 0, 0] },
        { element: 1, components: [0, -500, 0, 0, 0, 0] },
      ],
    })).then(toLegacyResult)
  assert.equal(models[0]!.frames.length, 1, '一个单元只应调用一次 addFrame3D')
  const frame = models[0]!.frames[0]!
  assert.equal(frame.udlY, -3500)
  assert.equal(frame.udlZ, -4000)
})

test('单元均布荷载：没有单元荷载时 udl 保持未定义', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(beamAlongX()).then(toLegacyResult)
  const frame = models[0]!.frames[0]!
  assert.equal(frame.udlY, undefined)
  assert.equal(frame.udlZ, undefined)
})

/* ── 梯形 / 三角形分布荷载：setFrameLoad 适配 ───────────────────── */

test('梯形荷载：两端集度不同时 addFrame3D 带 i 端、setFrameLoad 覆盖两端', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(beamWithLoadCase({
      name: '恒载',
      elementLoads: [
        { element: 1, components: [0, -8000, 0, 0, 0, 0], ramp: [0, -4000, 0, 0, 0, 0] },
      ],
    })).then(toLegacyResult)
  const model = models[0]!
  const frame = model.frames[0]!
  // i 端集度先作为 addFrame3D 的 udl 传入（j 端由 setFrameLoad 覆盖）。
  assert.equal(frame.udlY, -8000)
  assert.equal(frame.udlZ, 0)
  assert.deepEqual(model.frameLoads, [{ id: 1, comp: 'y', q1: -8000, q2: -4000 }])
})

test('三角形荷载：i 端为 0、j 端非零也走 setFrameLoad', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(beamWithLoadCase({
      name: '恒载',
      elementLoads: [{ element: 1, components: [0, 0, 0, 0, 0, 0], ramp: [0, 0, -9000, 0, 0, 0] }],
    })).then(toLegacyResult)
  const model = models[0]!
  assert.equal(model.frames[0]!.udlZ, 0, 'addFrame3D 拿到 i 端集度 0')
  assert.deepEqual(model.frameLoads, [{ id: 1, comp: 'z', q1: 0, q2: -9000 }])
})

test('梯形荷载：同一单元同方向多条荷载在适配层按两端分别叠加（内核 setFrameLoad 是覆盖语义）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(beamWithLoadCase({
      name: '恒载',
      elementLoads: [
        { element: 1, components: [0, -3000, 0, 0, 0, 0], ramp: [0, -1000, 0, 0, 0, 0] },
        { element: 1, components: [0, -500, 0, 0, 0, 0], ramp: [0, -2000, 0, 0, 0, 0] },
        // 无 ramp 的均布荷载：缺省语义是"两端都等于 components"，
        // 因此两端各加 −1000，混合叠加后仍是梯形。
        { element: 1, components: [0, -1000, 0, 0, 0, 0] },
      ],
    })).then(toLegacyResult)
  const model = models[0]!
  assert.equal(model.frames.length, 1, '一个单元只应调用一次 addFrame3D')
  assert.deepEqual(
    model.frameLoads,
    [{ id: 1, comp: 'y', q1: -4500, q2: -4000 }],
    'q1 与 q1 加、q2 与 q2 加（均布按两端相同参与），只有一次 setFrameLoad',
  )
})

test('梯形荷载：ramp 与 components 相同（均布）时不调用 setFrameLoad', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(beamWithLoadCase({
      name: '恒载',
      elementLoads: [
        { element: 1, components: [0, -8000, 0, 0, 0, 0], ramp: [0, -8000, 0, 0, 0, 0] },
      ],
    })).then(toLegacyResult)
  const model = models[0]!
  assert.deepEqual(model.frameLoads, [], '两端相同就是均布，保持 addFrame3D 路径（与改造前逐位一致）')
  assert.equal(model.frames[0]!.udlY, -8000)
})

test('梯形荷载：旧 femrs 产物没有 setFrameLoad 时显式失败，不静默退化成均布', async () => {
  const { module } = makeFakeModule({ withSetFrameLoad: false })
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    () =>
      solver.solve(beamWithLoadCase({
          name: '恒载',
          elementLoads: [
            { element: 1, components: [0, -8000, 0, 0, 0, 0], ramp: [0, -4000, 0, 0, 0, 0] },
          ],
        })).then(toLegacyResult),
    /setFrameLoad[\s\S]*均布/,
  )
})

test('单元均布荷载：qx 接 setFrameLoad("x")，分布力矩显式失败，不静默忽略', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await solver.solve(beamWithLoadCase({
      name: '恒载',
      elementLoads: [{ element: 1, components: [-1, 0, 0, 0, 0, 0] }],
    })).then(toLegacyResult)
  assert.deepEqual(
    models[0]!.frameLoads,
    [{ id: 1, comp: 'x', q1: -1, q2: -1 }],
    '均布轴向荷载也必须走 setFrameLoad("x")（addFrame3D 没有轴向参数）',
  )

  await assert.rejects(
    () =>
      solver.solve(beamWithLoadCase({
          name: '恒载',
          elementLoads: [{ element: 1, components: [0, 0, 0, 0, 0, 1] }],
        })).then(toLegacyResult),
    /下标 5/,
  )
})

test('端部释放：旧球铰 ["rv","rw"] 映射为掩码 0x30（与 hinge 逐位等价）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(beamWithReleases({ i: ['rv', 'rw'] })).then(toLegacyResult)
  const frame = models[0]!.frames[0]!
  // 内核 `hinge() = bend_y + bend_z = 0x30`；适配层统一传掩码、hinge 传 false，
  // 避免两套入口重复/歧义。旧调用语义靠掩码 0x30 保持等价。
  assert.equal(frame.releaseI, 0x30)
  assert.equal(frame.releaseJ, 0)
  assert.equal(frame.hinge1, false)
  assert.equal(frame.hinge2, false)
})

test('端部释放：6 个分量各自映射到正确的位（du=1 … rw=32）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  // 逐个分量单独释放 i 端：单端释放任意分量都合法。
  const cases = [
    ['du', 1],
    ['dv', 2],
    ['dw', 4],
    ['ru', 8],
    ['rv', 16],
    ['rw', 32],
  ] as const
  for (const [dof, bit] of cases) {
    await solver.solve(beamWithReleases({ i: [dof] })).then(toLegacyResult)
    const frame = models[models.length - 1]!.frames[0]!
    assert.equal(frame.releaseI, bit, `${dof} 应映射到位 ${bit}`)
    assert.equal(frame.releaseJ, 0, `${dof} 只释放 i 端时 j 端必须为 0`)
  }
})

test('端部释放：两端独立映射，弯曲两端释放允许', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  // i 端 du + rv（1|16 = 17），j 端 rw（32）：一端平动 + 另一端弯曲合法。
  await solver
    .solve(beamWithReleases({ i: ['du', 'rv'], j: ['rw'] }))
    .then(toLegacyResult)
  assert.deepEqual(
    [models[0]!.frames[0]!.releaseI, models[0]!.frames[0]!.releaseJ],
    [17, 32],
  )

  // 两端同时释放弯曲（rv/rw）是标准两端铰接：各自掩码为 0x30。
  await solver
    .solve(beamWithReleases({ i: ['rv', 'rw'], j: ['rw', 'rv'] }))
    .then(toLegacyResult)
  assert.deepEqual(
    [models[1]!.frames[0]!.releaseI, models[1]!.frames[0]!.releaseJ],
    [0x30, 0x30],
  )
})

test('端部释放：没有 releases 时两端掩码都为 0（刚接）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(beamAlongX()).then(toLegacyResult)
  const frame = models[0]!.frames[0]!
  assert.equal(frame.releaseI, 0)
  assert.equal(frame.releaseJ, 0)
})

test('端部释放：两端同名平动/扭转由 IR 校验拒绝，消息含单元与分量', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  for (const dof of ['du', 'ru'] as const) {
    await assert.rejects(
      () => solver.solve(beamWithReleases({ i: [dof], j: [dof] })).then(toLegacyResult),
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        return (
          /element-release-mechanism/.test(message) &&
          /单元 1/.test(message) &&
          new RegExp(dof).test(message) &&
          /机构/.test(message)
        )
      },
    )
  }
})

test('端部位移：模型有释放时映射为 CSR 表（12/单元、与 elementIds 对齐）', async () => {
  const local = [
    0.1, 0.2, -0.3, 0.01, 0.02, 0.03,
    -0.4, 0.5, -0.6, 0.04, 0.05, 0.06,
  ]
  const { module } = makeFakeModule({
    // 适配层要求端力/端位移共用同一套 elementIds，且端力表覆盖整个模型。
    endForces: () => ({
      elementForces: new Float64Array(12),
      elementForceOffsets: Uint32Array.from([0, 12]),
      elementIds: Uint32Array.from([1]),
    }),
    endDisplacements: () => ({
      elementEndDisplacements: Float64Array.from(local),
      elementEndDisplacementOffsets: Uint32Array.from([0, 12]),
      elementIds: Uint32Array.from([1]),
    }),
  })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(beamWithReleases({ i: ['rv', 'rw'] })).then(toLegacyResult)
  const table = result.cases['恒载']!.elementEndDisplacements
  assert.ok(table, '有释放时适配层必须把端位移接进结果')
  assert.deepEqual(Array.from(table.elementIds), [1], '与 elementIds 对齐')
  assert.deepEqual(Array.from(table.offsets), [0, 12], 'frame3d 每单元 12 个分量')
  assert.deepEqual(Array.from(table.values), local)
  assert.deepEqual(table.bases, ['local'], 'frame3d 的端位移是局部坐标')
  assert.deepEqual(table.types, ['frame3d'])
})

test('端部位移：模型没有释放时不下发（即使内核替身给了字段）', async () => {
  const { module } = makeFakeModule({
    endForces: () => ({
      elementForces: new Float64Array(12),
      elementForceOffsets: Uint32Array.from([0, 12]),
      elementIds: Uint32Array.from([1]),
    }),
    endDisplacements: () => ({
      elementEndDisplacements: new Float64Array(12),
      elementEndDisplacementOffsets: Uint32Array.from([0, 12]),
      elementIds: Uint32Array.from([1]),
    }),
  })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(beamAlongX()).then(toLegacyResult)
  const caseResult = result.cases['恒载']!
  // 无释放时节点位移就是端位移，不必多传 12×单元数：键必须真的不在。
  assert.equal(
    Object.hasOwn(caseResult, 'elementEndDisplacements'),
    false,
    '无释放时不能下发端位移表（控制响应体积）',
  )
  assert.equal(
    'elementEndDisplacements' in JSON.parse(JSON.stringify(caseResult)),
    false,
    'JSON 往返后也不能凭空出现这个键',
  )
})

test('端部位移：旧内核产物没有该字段时缺省（不补零表）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(beamWithReleases({ i: ['rv'] })).then(toLegacyResult)
  assert.equal(
    Object.hasOwn(result.cases['恒载']!, 'elementEndDisplacements'),
    false,
    '缺字段 = 求解器没导出，不是"端位移为零"',
  )
})

test('求解：无法规范化的 IR 在加载内核前就失败（inputHash 提前计算）', async () => {
  let loadCalls = 0
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({
    load: () => {
      loadCalls += 1
      return module as never
    },
  })
  const base = beamAlongX()
  const model: AnalysisModel = {
    ...base,
    elements: [
      {
        ...base.elements[0]!,
        props: {
          E: 3.0e10,
          b: 0.3,
          h: 0.6,
          bDir: [0, 1, 0],
          hDir: [0, 0, 1],
          section: new Date(0),
        },
      },
    ],
  }

  await assert.rejects(() => solver.solve(model).then(toLegacyResult), /无法规范化的对象/)
  assert.equal(loadCalls, 0, '哈希必须在加载内核之前完成，不能算完才发现模型不能哈希')
})

/* ───────────── 主轴转角的安全闸：非零 → 显式拒绝，绝不当 0 ───────────── */

test('主轴转角：缺省 / 0 / ±1e-10 都照常求解（对称截面与浮点噪声）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  // 缺省：矩形/H/箱形/圆管/槽钢/T 形等对称截面的派生形状本来就不写这个键。
  await solver.solve(beamAlongX()).then(toLegacyResult)
  // 派生层实际会写 0（"缺字段是不是 0"不用适配层猜）。
  await solver.solve(withElementProps(beamAlongX(), { principalAngle: 0 })).then(toLegacyResult)
  // 浮点噪声：atan2 半角可能给出 1e-17 量级的值，不能因此拒绝正常截面。
  await solver.solve(withElementProps(beamAlongX(), { principalAngle: 1e-10 })).then(toLegacyResult)
  await solver.solve(withElementProps(beamAlongX(), { principalAngle: -1e-10 })).then(toLegacyResult)

  assert.equal(models.length, 4, '四条模型都应真的求解（闸不能误伤零转角截面）')
  for (const model of models) {
    assert.equal(model.frames.length, 1)
    // 零转角时：弱轴 Iv = h·b³/12 = 1.35e-3 落在 femrs iy，强轴 Iw = b·h³/12 = 5.4e-3 落在 femrs iz。
    assert.ok(Math.abs(model.frames[0]!.iy - 1.35e-3) < 1e-12, `iy = ${model.frames[0]!.iy}`)
    assert.ok(Math.abs(model.frames[0]!.iz - 5.4e-3) < 1e-12, `iz = ${model.frames[0]!.iz}`)
  }
})

test('主轴转角：缺少 Ivw/sectionAngle 时 0.243 rad 仍显式失败（不把角度当 0）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  const angle = 0.243 // 冷弯 Z 檩条的典型主轴转角量级
  const degrees = (angle * 180) / Math.PI

  await assert.rejects(
    () =>
      solver.solve(withElementProps(beamAlongX(), {
          principalAngle: angle,
          section: 'Z200 檩条',
          sectionId: 9,
        })).then(toLegacyResult),
    (error: unknown) => {
      assert.ok(error instanceof Error, '应抛 Error')
      assert.match(error.message, /单元 1/, '必须点名是哪个单元')
      assert.match(error.message, /Z200 檩条/, '有截面名时应一并给出')
      assert.match(error.message, /截面 id 9/, '有截面 id 时应一并给出')
      assert.ok(error.message.includes(String(angle)), `必须给出弧度值 ${angle}`)
      assert.ok(error.message.includes(String(degrees)), `必须给出角度值 ${degrees}`)
      assert.match(error.message, /没有局部系的 Ivw\/sectionAngle/, '必须说明缺哪组键')
      assert.match(error.message, /Ivw/, '必须说明丢掉惯性积耦合项')
      assert.match(error.message, /重新派生/, '必须给出重新派生这条修法')
      return true
    },
  )
})

test('主轴转角：带 Iv/Iw/Ivw/sectionAngle 时照常求解，并把 Ivw 传给内核', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  const angle = 0.243
  const iv0 = 1.35e-3
  const iw0 = 5.4e-3
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const Iv = iv0 * cos * cos + iw0 * sin * sin
  const Iw = iw0 * cos * cos + iv0 * sin * sin
  const Ivw = (iw0 - iv0) * sin * cos

  await solver.solve(withElementProps(beamAlongX(), {
      ...EQUIVALENT_MOMENTS,
      principalAngle: angle,
      sectionAngle: angle,
      IvStar: iv0,
      IwStar: iw0,
      Iv,
      Iw,
      Ivw,
    })).then(toLegacyResult)

  const frame = models[0]!.frames[0]!
  assert.equal(frame.iy, Iv, '带 Ivw/sectionAngle 时 Iv 直接作为 femrs iy')
  assert.equal(frame.iz, Iw, '带 Ivw/sectionAngle 时 Iw 直接作为 femrs iz')
  assert.equal(frame.iyz, Ivw, '惯性积 Ivw 必须原样传给内核')
})

test('惯性积：省略 Ivw 与显式 Ivw=0 都不传（缺省 0 = 内核走解耦旧路径）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await solver.solve(beamAlongX()).then(toLegacyResult)
  await solver.solve(withElementProps(beamAlongX(), { ...EQUIVALENT_MOMENTS, Iv: 1.35e-3, Iw: 5.4e-3, Ivw: 0, sectionAngle: 0 })).then(toLegacyResult)

  for (const [index, model] of models.entries()) {
    assert.equal(model.frames[0]!.iyz, undefined, `第 ${index + 1} 个模型不应传 iyz`)
  }
  assert.equal(models[1]!.frames[0]!.iy, 1.35e-3)
  assert.equal(models[1]!.frames[0]!.iz, 5.4e-3)
})

test('惯性积：90° 的浮点残差（~1e-20）按 0 处理，不让内核误入耦合分支', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  const iv0 = 1.35e-3
  const iw0 = 5.4e-3
  const angle = Math.PI / 2
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const ivw = (iw0 - iv0) * sin * cos // ≈ 8e-19，不是精确 0
  assert.notEqual(ivw, 0, '测试前提：90° 的 cos(π/2) 带浮点残差')

  await solver.solve(withElementProps(beamAlongX(), {
      ...EQUIVALENT_MOMENTS,
      sectionAngle: angle,
      Iv: iv0 * cos * cos + iw0 * sin * sin,
      Iw: iw0 * cos * cos + iv0 * sin * sin,
      Ivw: ivw,
    })).then(toLegacyResult)

  assert.equal(models[0]!.frames[0]!.iyz, undefined, '相对量级低于阈值时按 0 传')
})

test('端部刚臂：offI/offJ 按全局坐标逐分量传给内核的 oi_* / oj_*', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await solver.solve(withElementProps(beamAlongX(), { offI: [0.25, 0, 0], offJ: [-0.1, 0.2, -0.3] })).then(toLegacyResult)

  const frame = models[0]!.frames[0]!
  assert.deepEqual(frame.offI, [0.25, 0, 0], 'offI 必须原样（全局坐标，不是局部）')
  assert.deepEqual(frame.offJ, [-0.1, 0.2, -0.3])
})

test('端部刚臂：显式零偏移与省略都传 undefined（内核走改造前逐位一致的分支）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await solver.solve(withElementProps(beamAlongX(), { offI: [0, 0, 0], offJ: [0, 0, 0] })).then(toLegacyResult)
  await solver.solve(beamAlongX()).then(toLegacyResult)

  for (const model of models) {
    assert.equal(model.frames[0]!.offI, undefined)
    assert.equal(model.frames[0]!.offJ, undefined)
  }
})

test('惯性积：非正定截面（Iv·Iw ≤ Ivw²）显式失败，不把可疑数值交给内核', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () => solver.solve(withElementProps(beamAlongX(), { ...EQUIVALENT_MOMENTS, Iv: 1e-3, Iw: 1e-3, Ivw: 2e-3 })).then(toLegacyResult),
    /惯性矩矩阵非正定/,
  )
})

test('共旋单元：IR 给了非零 Ivw / 偏移时在适配层显式拒绝（内核会报 NOT_IMPLEMENTED）', async () => {
  const { module } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const nonlinearModel = nonlinearCantileverModel()

  await assert.rejects(
    () =>
      solver.solve(withElementProps(nonlinearModel, { ...EQUIVALENT_MOMENTS, Iv: 1.35e-3, Iw: 5.4e-3, Ivw: 1e-4 })).then(toLegacyResult),
    /共旋单元.*非零惯性积 Ivw/su,
  )
  await assert.rejects(
    () => solver.solve(withElementProps(nonlinearModel, { offI: [0.1, 0, 0] })).then(toLegacyResult),
    /共旋单元.*刚臂偏移/su,
  )
})

test('主轴转角：等边角钢 π/4 显式失败（不同量级都拦）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  const angle = Math.PI / 4
  const degrees = (angle * 180) / Math.PI

  await assert.rejects(
    () => solver.solve(withElementProps(beamAlongX(), { principalAngle: angle })).then(toLegacyResult),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.ok(error.message.includes(String(angle)), `必须给出弧度值 ${angle}`)
      assert.ok(error.message.includes(String(degrees)), `必须给出角度值 ${degrees}`)
      return true
    },
  )
})

test('主轴转角：NaN / 非数值时显式失败，不当作 0 放行', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () => solver.solve(withElementProps(beamAlongX(), { principalAngle: Number.NaN })).then(toLegacyResult),
    /principalAngle=NaN 非法/,
  )
  await assert.rejects(
    () => solver.solve(withElementProps(beamAlongX(), { principalAngle: '0' })).then(toLegacyResult),
    /principalAngle="0" 非法/,
  )
})

/* ───────────────────── 壳单元（shell4）：适配层接线 ───────────────────── */

/** 一块水平壳（4 结点，XY 平面）；props 可按用例覆盖。 */
function shellModel(
  props: Readonly<Record<string, unknown>> = { E: 3.0e10, nu: 0.2, thickness: 0.2 },
): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [4, 0, 0] },
      { id: 3, coords: [4, 3, 0] },
      { id: 4, coords: [0, 3, 0] },
    ],
    elements: [{ id: 1, type: 'shell4', nodes: [1, 2, 3, 4], props }],
    // 两个角点固接：接线测试不关心位移数值，只要模型不是奇异的。
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b111111 },
    ],
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 3, dof: 2, value: -1000 }],
      },
    ],
  }
}

/** 一块三角壳（3 结点，corner 顺序 1→2→3）。 */
function triangleShellModel(
  props: Readonly<Record<string, unknown>> = { E: 3.0e10, nu: 0.2, thickness: 0.2 },
): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [4, 0, 0] },
      { id: 3, coords: [0, 3, 0] },
    ],
    elements: [{ id: 1, type: 'shell3', nodes: [1, 2, 3], props }],
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b111111 },
    ],
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 3, dof: 2, value: -1000 }],
      },
    ],
  }
}

test('求解：supportedTypes 声明线性/共旋/塑性梁柱、共旋桁架、只受拉索、三角壳/线性/共旋壳、三角与四边形纯板/纯膜（含共旋版）、实体与 Link', () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  assert.deepEqual(
    [...solver.supportedTypes],
    [
      'frame3d',
      'frame3d-corotational',
      'frame3d-plastic',
      'truss-corotational',
      'cable',
      'shell3',
      'shell3-corotational',
      'shell4',
      'shell4-corotational',
      'plate4',
      'membrane4',
      'plate3',
      'membrane3',
      'plate4-corotational',
      'membrane4-corotational',
      'plate3-corotational',
      'membrane3-corotational',
      'tension-membrane4',
      'hex8',
      'hex8-j2',
      'hex8-tl',
      'tet4',
      'link',
    ],
  )
})

test('求解：shell4 调用 addShell4（E / ν / 厚度 / 密度逐位正确），不调 addFrame3D', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await solver.solve(shellModel()).then(toLegacyResult)

  const model = models[0]!
  assert.equal(model.shells.length, 1)
  assert.equal(model.frames.length, 0, '壳不应走 frame3d 分支')
  const shell = model.shells[0]!
  assert.deepEqual(shell.nodes, [1, 2, 3, 4], '结点顺序必须原样传给内核')
  assert.equal(shell.e, 3.0e10)
  assert.equal(shell.nu, 0.2)
  assert.equal(shell.thickness, 0.2)
  assert.equal(shell.density, 0, 'IR 没给 density 时传 0（内核语义 = 不产生自重）')
})

test('求解：shell4 的 density 原样传给内核（自重要求密度）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await solver.solve(shellModel({ E: 3.0e10, nu: 0.2, thickness: 0.2, density: 2500 })).then(toLegacyResult)
  assert.equal(models[0]!.shells[0]!.density, 2500)
})

test('求解：shell4 缺 thickness 时由 IR 校验拒绝（requiredProps）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    () => solver.solve(shellModel({ E: 3.0e10, nu: 0.2 })).then(toLegacyResult),
    /缺少必需属性 thickness/,
  )
})

test('求解：shell4 的 E / 厚度非法时显式失败（不让 NaN 进刚度矩阵）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    () => solver.solve(shellModel({ E: '3e10', nu: 0.2, thickness: 0.2 })).then(toLegacyResult),
    /弹性模量 E="3e10" 非法/,
  )
  await assert.rejects(
    () => solver.solve(shellModel({ E: 3.0e10, nu: 0.2, thickness: 0 })).then(toLegacyResult),
    /壳厚 thickness=0 非法/,
  )
  await assert.rejects(
    () => solver.solve(shellModel({ E: 3.0e10, nu: 0.2, thickness: Number.NaN })).then(toLegacyResult),
    /壳厚 thickness=NaN 非法/,
  )
})

test('求解：shell4 的 ν 越界 / 非有限时显式失败（D 与 G 都要为正）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  for (const nu of [1, -1, Number.NaN, '0.2'] as const) {
    await assert.rejects(
      () => solver.solve(shellModel({ E: 3.0e10, nu, thickness: 0.2 })).then(toLegacyResult),
      /泊松比 nu=/,
      `ν=${String(nu)} 必须被拒绝`,
    )
  }
})

test('求解：shell4 的 components[2] 作为 pressure 逐位传给 addShell4', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const withLoad: AnalysisModel = {
    ...shellModel(),
    cases: [
      {
        name: '面荷载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads: [{ element: 1, components: [0, 0, -5000] }],
      },
    ],
  }
  await solver.solve(withLoad).then(toLegacyResult)
  assert.equal(
    models[0]!.shells[0]!.pressure,
    -5000,
    'IR 的局部 z 分量就是壳的法向压力，必须原样传给内核（负 = 沿 −n 压）',
  )
})

test('求解：没有单元荷载时 shell4 的 pressure 是 undefined（内核保持 None）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(shellModel()).then(toLegacyResult)
  assert.equal(
    models[0]!.shells[0]!.pressure,
    undefined,
    '没有面荷载不应编一个 q = 0 传给内核',
  )
})

test('求解：同一壳多条 ElementLoad 按分量线性叠加成一个 pressure', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const withLoad: AnalysisModel = {
    ...shellModel(),
    cases: [
      {
        name: '面荷载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads: [
          { element: 1, components: [0, 0, -5000] },
          { element: 1, components: [0, 0, 2000] },
        ],
      },
    ],
  }
  await solver.solve(withLoad).then(toLegacyResult)
  assert.equal(models[0]!.shells[0]!.pressure, -3000, '-5000 + 2000 = -3000')
})

test('求解：shell4 的 components[0]/[1] 作为面内牵引逐位传给 setShellMembraneLoad', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const withLoad: AnalysisModel = {
    ...shellModel(),
    cases: [
      {
        name: '面内荷载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads: [{ element: 1, components: [1200, -3400, 0] }],
      },
    ],
  }
  await solver.solve(withLoad).then(toLegacyResult)
  const model = models[0]!
  assert.deepEqual(model.membraneLoads, [{ id: 1, q1: 1200, q2: -3400 }], 'q1/q2 必须逐位透传')
  assert.equal(model.shells[0]!.pressure, undefined, '面内牵引不是法向压力，不能让 pressure 起变化')
})

test('求解：面内牵引入口在 addShell4 之后调用（内核要求单元先存在）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const withLoad: AnalysisModel = {
    ...shellModel(),
    cases: [
      {
        name: '面内荷载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads: [{ element: 1, components: [1000, 500, 0] }],
      },
    ],
  }
  await solver.solve(withLoad).then(toLegacyResult)
  assert.deepEqual(
    models[0]!.shellCallOrder,
    ['addShell4', 'setShellMembraneLoad'],
    'setShellMembraneLoad 必须在 addShell4 之后（否则内核报 UNKNOWN_ELEMENT）',
  )
})

test('求解：壳的面内牵引与法向压力同时存在时两个入口都传', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const withLoad: AnalysisModel = {
    ...shellModel(),
    cases: [
      {
        name: '风+楼面',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads: [{ element: 1, components: [-800, 250, -5000] }],
      },
    ],
  }
  await solver.solve(withLoad).then(toLegacyResult)
  const model = models[0]!
  assert.equal(model.shells[0]!.pressure, -5000, '法向压力走 addShell4 的 pressure')
  assert.deepEqual(
    model.membraneLoads,
    [{ id: 1, q1: -800, q2: 250 }],
    '面内分量走 setShellMembraneLoad，互不覆盖',
  )
})

test('求解：同一壳多条 ElementLoad 按分量分别累加（面内与法向各算各的）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const withLoad: AnalysisModel = {
    ...shellModel(),
    cases: [
      {
        name: '叠加',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads: [
          { element: 1, components: [1000, -200, -5000] },
          { element: 1, components: [-300, 700, 2000] },
        ],
      },
    ],
  }
  await solver.solve(withLoad).then(toLegacyResult)
  const model = models[0]!
  assert.deepEqual(model.membraneLoads, [{ id: 1, q1: 700, q2: 500 }], '1000−300、−200+700')
  assert.equal(model.shells[0]!.pressure, -3000, '−5000 + 2000 = −3000')
})

test('求解：没有面内分量时不调用 setShellMembraneLoad（不编一个 (0,0) 膜荷载）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const withLoad: AnalysisModel = {
    ...shellModel(),
    cases: [
      {
        name: '楼面',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads: [{ element: 1, components: [0, 0, -5000] }],
      },
    ],
  }
  await solver.solve(withLoad).then(toLegacyResult)
  assert.deepEqual(models[0]!.membraneLoads, [])
  assert.deepEqual(models[0]!.shellCallOrder, ['addShell4'])
})

test('求解：旧产物没有 setShellMembraneLoad 时显式失败（不静默丢掉面内荷载）', async () => {
  const { module } = makeFakeModule({ withSetShellMembraneLoad: false })
  const solver = new FemrsSolver({ load: () => module as never })
  const withLoad: AnalysisModel = {
    ...shellModel(),
    cases: [
      {
        name: '面内荷载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads: [{ element: 1, components: [1000, 0, 0] }],
      },
    ],
  }
  await assert.rejects(
    () => solver.solve(withLoad).then(toLegacyResult),
    /setShellMembraneLoad[\s\S]*重建[\s\S]*静默/,
    '缺入口时必须失败，不能只算法向压力',
  )
})

/* ─────────────── 三角壳（shell3）：荷载入口与 shell4 对齐 ─────────────── */

test('求解：shell3 调用 addShell3（E / ν / 厚度 / 密度逐位正确）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver
    .solve(triangleShellModel({ E: 3.0e10, nu: 0.2, thickness: 0.2, density: 2500 }))
    .then(toLegacyResult)
  const model = models[0]!
  assert.equal(model.shells3.length, 1)
  const shell = model.shells3[0]!
  assert.deepEqual(shell.nodes, [1, 2, 3])
  assert.equal(shell.e, 3.0e10)
  assert.equal(shell.nu, 0.2)
  assert.equal(shell.thickness, 0.2)
  assert.equal(shell.density, 2500, 'density 必须传给 addShell3')
  assert.equal(shell.pressure, undefined, '没有面荷载时不传压力')
})

test('求解：shell3 的 pressure 与 q1/q2 分别传给 addShell3 / setShellMembraneLoad', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const withLoad: AnalysisModel = {
    ...triangleShellModel({ E: 3.0e10, nu: 0.2, thickness: 0.2, density: 2500 }),
    cases: [
      {
        name: '风+楼面',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads: [{ element: 1, components: [-800, 250, -5000] }],
      },
    ],
  }
  await solver.solve(withLoad).then(toLegacyResult)
  const model = models[0]!
  assert.equal(model.shells3[0]!.pressure, -5000, '法向压力走 addShell3 的 pressure')
  assert.deepEqual(
    model.membraneLoads,
    [{ id: 1, q1: -800, q2: 250 }],
    '面内分量走 setShellMembraneLoad',
  )
  assert.deepEqual(
    model.shellCallOrder,
    ['addShell3', 'setShellMembraneLoad'],
    'setShellMembraneLoad 必须在 addShell3 之后（否则内核报 UNKNOWN_ELEMENT）',
  )
})

test('求解：shell3 自重工况把 density 传给 addShell3（不静默）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const withGravity: AnalysisModel = {
    ...triangleShellModel({ E: 3.0e10, nu: 0.2, thickness: 0.2, density: 7850 }),
    cases: [
      {
        name: '自重',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        gravity: 1,
      },
    ],
  }
  await solver.solve(withGravity).then(toLegacyResult)
  assert.equal(models[0]!.shells3[0]!.density, 7850)
  assert.equal(models[0]!.gravity, 9.80665, 'gravity=1 应按标准重力加速度传给内核')
})

test('求解：shell3-corotational 走 addShell3Corotational（压力 / 膜 / 密度），并调 setShellMembraneLoad', async () => {
  const { module, models } = makeFakeModule({
    nonlinear: fakeNonlinearResult({
      displacements: new Float64Array(18),
      elementForces: Float64Array.from(Array.from({ length: 18 }, (_, i) => i + 1)),
      elementForceOffsets: Uint32Array.from([0, 18]),
      elementIds: Uint32Array.from([1]),
    }),
  })
  const solver = new FemrsSolver({ load: () => module as never })
  const model: AnalysisModel = {
    ...triangleShellModel({ E: 3.0e10, nu: 0.2, thickness: 0.2, density: 2500 }),
    elements: [
      {
        id: 1,
        type: 'shell3-corotational',
        nodes: [1, 2, 3],
        props: { E: 3.0e10, nu: 0.2, thickness: 0.2, density: 2500 },
      },
    ],
    cases: [
      {
        name: '非线性',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-8,
          maxIterations: 50,
          loadApplication: 'full',
        },
        elementLoads: [{ element: 1, components: [800, -250, -5000] }],
      },
    ],
  }
  await solver.solve(model).then(toLegacyResult)
  const recorded = models[0]!
  assert.equal(recorded.shells3.length, 0, '共旋三角壳不能走 addShell3')
  assert.equal(recorded.shells3Corotational.length, 1)
  const shell = recorded.shells3Corotational[0]!
  assert.deepEqual(shell.nodes, [1, 2, 3])
  assert.equal(shell.density, 2500)
  assert.equal(shell.pressure, -5000, '压力走 addShell3Corotational 的 pressure')
  assert.deepEqual(recorded.membraneLoads, [{ id: 1, q1: 800, q2: -250 }])
  assert.deepEqual(
    recorded.shellCallOrder,
    ['addShell3Corotational', 'setShellMembraneLoad'],
    'setShellMembraneLoad 必须在单元加入之后调用',
  )
})

test('求解：shell3-corotational 在线性分析里显式失败', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model: AnalysisModel = {
    ...triangleShellModel({ E: 3.0e10, nu: 0.2, thickness: 0.2, density: 2500 }),
    elements: [
      {
        id: 1,
        type: 'shell3-corotational',
        nodes: [1, 2, 3],
        props: { E: 3.0e10, nu: 0.2, thickness: 0.2, density: 2500 },
      },
    ],
  }
  await assert.rejects(
    () => solver.solve(model).then(toLegacyResult),
    /共旋三角壳.*nonlinear-static|nonlinear-static.*共旋三角壳/s,
  )
})

/* ─────────────── 共旋壳（shell4-corotational）：适配层接线 ─────────────── */

/** 一块共旋壳 + 结点集中力；分析类型置 nonlinear-static（共旋壳唯一合法的路径）。 */
function corotationalShellModel(overrides: Partial<AnalysisModel> = {}): AnalysisModel {
  const base = shellModel()
  return {
    ...base,
    elements: base.elements.map((element) => ({
      ...element,
      type: 'shell4-corotational',
    })),
    // 共旋壳只在 nonlinear-static 下合法：夹具显式声明该工况的类型与参数。
    cases: [
      {
        name: '恒载',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-8,
          maxIterations: 50,
          loadApplication: 'full',
        },
        forces: [{ node: 3, dof: 2, value: -1000 }],
      },
    ],
    ...overrides,
  }
}

/** 共旋壳的非线性结果：4 节点 × 6 = 24 个全局端力分量。 */
function fakeNonlinearShellResult(
  overrides: Partial<FemrsNonlinearResult> = {},
): FemrsNonlinearResult {
  return fakeNonlinearResult({
    displacements: new Float64Array(24),
    elementForces: Float64Array.from(Array.from({ length: 24 }, (_, i) => i + 1)),
    elementForceOffsets: Uint32Array.from([0, 24]),
    elementIds: Uint32Array.from([1]),
    ...overrides,
  })
}

test('求解：共旋壳调用 addShell4Corotational（不误调 addShell4），参数与线性壳对齐', async () => {
  const { module, models } = makeFakeModule({ nonlinear: fakeNonlinearShellResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(corotationalShellModel({
      elements: [
        {
          id: 1,
          type: 'shell4-corotational',
          nodes: [1, 2, 3, 4],
          props: { E: 3.0e10, nu: 0.2, thickness: 0.2, density: 2500 },
        },
      ],
      cases: [
        {
          name: '恒载',
          type: 'nonlinear-static',
          spec: {
            type: 'nonlinear-static',
            numSteps: 10,
            tolerance: 1e-8,
            maxIterations: 50,
            loadApplication: 'full',
          },
          elementLoads: [{ element: 1, components: [0, 0, -5000] }],
        },
      ],
    })).then(toLegacyResult)
  const model = models[0]!
  assert.equal(model.shells.length, 0, '共旋壳不能走 addShell4（那样算的是线性壳）')
  assert.equal(model.corotationalShells.length, 1)
  const shell = model.corotationalShells[0]!
  assert.deepEqual(shell.nodes, [1, 2, 3, 4])
  assert.equal(shell.e, 3.0e10)
  assert.equal(shell.nu, 0.2)
  assert.equal(shell.thickness, 0.2)
  assert.equal(shell.density, 2500)
  assert.equal(shell.pressure, -5000, '法向压力走 addShell4Corotational 的 pressure')
  assert.deepEqual(model.shellCallOrder, ['addShell4Corotational'], '没有面内分量时不调膜荷载入口')
})

test('求解：共旋壳的面内牵引走 setShellMembraneLoad，且必在单元构造之后', async () => {
  const { module, models } = makeFakeModule({ nonlinear: fakeNonlinearShellResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(corotationalShellModel({
      cases: [
        {
          name: '面内',
          type: 'nonlinear-static',
          spec: {
            type: 'nonlinear-static',
            numSteps: 10,
            tolerance: 1e-8,
            maxIterations: 50,
            loadApplication: 'full',
          },
          elementLoads: [{ element: 1, components: [800, -250, 0] }],
        },
      ],
    })).then(toLegacyResult)
  const model = models[0]!
  assert.deepEqual(model.membraneLoads, [{ id: 1, q1: 800, q2: -250 }])
  assert.deepEqual(
    model.shellCallOrder,
    ['addShell4Corotational', 'setShellMembraneLoad'],
    '必须在单元加入模型之后调用（否则内核报 UNKNOWN_ELEMENT）',
  )
})

test('求解：共旋壳在 linear 分析里显式失败（solveStatic 等价于线性壳）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    () =>
      solver
        .solve({
          ...corotationalShellModel(),
          cases: [
            {
              name: '恒载',
              type: 'linear-static',
              spec: { type: 'linear-static' },
              forces: [{ node: 3, dof: 2, value: -1000 }],
            },
          ],
        })
        .then(toLegacyResult),
    /共旋壳[\s\S]*nonlinear-static[\s\S]*线性 MITC4/,
  )
})

test('求解：共旋壳在 p-delta 里也显式失败（P-Δ 走线性装配）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    () =>
      solver
        .solve({
          ...corotationalShellModel(),
          cases: [
            {
              name: '恒载',
              type: 'nonlinear-static',
              spec: {
                type: 'nonlinear-static',
                numSteps: 10,
                tolerance: 1e-8,
                maxIterations: 50,
                loadApplication: 'full',
                solution: 'p-delta',
                pDelta: { maxIterations: 20, tolerance: 1e-6 },
              },
              forces: [{ node: 3, dof: 2, value: -1000 }],
            },
          ],
        })
        .then(toLegacyResult),
    /共旋壳/,
  )
})

test('求解：共旋壳的非线性端力是 24 个全局分量，bases=global、types 标单元类型', async () => {
  const { module } = makeFakeModule({ nonlinear: fakeNonlinearShellResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(corotationalShellModel()).then(toLegacyResult)
  const endForces = result.cases['恒载']!.globalEndForces
  assert.ok(endForces, '非线性结果的端力必须进 globalEndForces')
  assert.equal(endForces.values.length, 24, '4 节点 × 6 分量')
  assert.deepEqual([...endForces.bases], ['global'])
  assert.deepEqual([...endForces.types], ['shell4-corotational'])
  assert.deepEqual([...endForces.elementIds], [1])
  assert.equal(
    result.cases['恒载']!.localEndForces,
    undefined,
    '共旋壳的全局端力不能混进可叠加的局部端力表',
  )
})

test('求解：共旋梁柱的 udl 折算成一致节点力（两个自由度各只 addLoad 一次）', async () => {
  const { module, models } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = nonlinearCantileverModel()
  const withLoad: AnalysisModel = {
    ...base,
    cases: [
      {
        name: '恒载',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-8,
          maxIterations: 50,
          loadApplication: 'full',
        },
        elementLoads: [{ element: 1, components: [0, -1000, 0, 0, 0, 0] }],
      },
    ],
  }
  await solver.solve(withLoad).then(toLegacyResult)
  const loads = models[0]!.loads
  // 折算是"死荷载"：均布 q 的两端剪力 qL/2 与端弯矩 qL²/12 进入 (node, dof)。
  // 关键不是具体数值，而是**每个 (node, dof) 只有一条 addLoad**——内核 addLoad
  // 是覆盖语义，逐条施加会静默丢力（曾实测反力 400 → 250）。
  const keys = loads.map((l) => `${l.node}:${l.comp}`)
  assert.equal(new Set(keys).size, keys.length, `重复的 (node,dof)：${keys.join(',')}`)
  assert.ok(loads.length > 0, '共旋梁柱的 udl 必须被折算施加，不能静默丢弃')
})

test('求解：共旋梁柱的轴向 udl（含 ramp[0]）折算成两端一致节点力', async () => {
  const { module, models } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = nonlinearCantileverModel()
  const withLoad: AnalysisModel = {
    ...base,
    cases: [
      {
        name: '恒载',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-8,
          maxIterations: 50,
          loadApplication: 'full',
        },
        // x 线性分布：q(0)=0 → q(L)=300 N/m，L=6 m。
        // 一致节点力 F_i=L(2q1+q2)/6=300、F_j=L(q1+2q2)/6=600。
        elementLoads: [
          { element: 1, components: [0, 0, 0, 0, 0, 0], ramp: [300, 0, 0, 0, 0, 0] },
        ],
      },
    ],
  }
  await solver.solve(withLoad).then(toLegacyResult)
  const axial = models[0]!.loads
    .filter((load) => load.comp === 0)
    .sort((left, right) => left.node - right.node)
  assert.deepEqual(
    axial.map((load) => [load.node, load.value]),
    [
      [1, 300],
      [2, 600],
    ],
    '轴向线性分布必须按参考构形折算到两端结点自由度',
  )
})

/* ─────────────── 真机对拍：壳单元（需 femrs 的 WASM 产物） ─────────────── */

/**
 * 真机测试放在本文件而不是 `femrs.integration.test.ts`：本任务的文件所有权
 * 只到 `solver.test.ts`，而这里验证的正是 `solver.ts` 的 shell4 接线。
 * 内核产物探测逻辑与集成测试相同（`FEMRS_MODULE` 优先，否则试常见相对路径）。
 */
const HERE = dirname(fileURLToPath(import.meta.url))
const ENV_MODULE = process.env['FEMRS_MODULE']
const ENV_MODULE_PATH =
  ENV_MODULE === undefined || ENV_MODULE === '' ? undefined : resolve(process.cwd(), ENV_MODULE)
if (ENV_MODULE_PATH !== undefined && !existsSync(ENV_MODULE_PATH)) {
  throw new Error(`FEMRS_MODULE 指向的 femrs 产物不存在: ${ENV_MODULE_PATH}`)
}
const SHELL_FEMRS_CANDIDATES = [
  ...(ENV_MODULE_PATH === undefined ? [] : [ENV_MODULE_PATH]),
  resolve(HERE, '../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(HERE, '../../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), 'fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../fem-rs/crates/fem-wasm/pkg/femrs.js'),
]
const SHELL_FEMRS_PATH = SHELL_FEMRS_CANDIDATES.find((candidate) => existsSync(candidate))
const SHELL_SKIP =
  SHELL_FEMRS_PATH === undefined
    ? '未找到 femrs 的 WASM 产物（先 wasm-pack build --target nodejs，或设 FEMRS_MODULE）'
    : false

/** 网格结点号：i 沿 X、j 沿 Y（或 Z），列数 `columns`；1 基编号。 */
function gridId(i: number, j: number, columns: number): number {
  return j * (columns + 1) + i + 1
}

/** 取某结点某自由度的位移；IC 结果缺失时显式失败而不是读出 undefined。 */
function displacement(
  caseResult: { readonly displacements?: Float64Array },
  node: number,
  dof: number,
): number {
  const value = caseResult.displacements?.[(node - 1) * 6 + dof]
  if (value === undefined) {
    throw new Error(`结点 ${node} 的自由度 ${dof} 位移缺失；内核结果长度与模型不一致`)
  }
  return value
}

interface PlateOptions {
  readonly n: number
  readonly side: number
  readonly thickness: number
  readonly E: number
  readonly nu: number
  readonly q: number
}

/**
 * 四边简支方板 + 均布压力。
 *
 * 压力走**真实的面荷载路径**：每个壳单元的 `ElementLoad.components[2] = -q`
 * （局部 z = 法向，向下压为负），由派生/适配层传给内核 `addShell4` 的 `pressure`。
 * 内核用 2×2 Gauss 积分折算一致节点力；矩形单元上恰好是四角点各 `q·A/4`。
 * 因此它同时验证了"压力路径本身"与"等价节点力与手工 q·A/4 逐位一致"。
 */
function simplySupportedPlate(options: PlateOptions): AnalysisModel {
  const { n, side, thickness, E, nu, q } = options
  const cell = side / n
  const nodes: AnalysisNode[] = []
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      nodes.push({ id: gridId(i, j, n), coords: [i * cell, j * cell, 0] })
    }
  }

  const elements: AnalysisElement[] = []
  let elementId = 0
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      elementId += 1
      elements.push({
        id: elementId,
        type: 'shell4',
        nodes: [
          gridId(i, j, n),
          gridId(i + 1, j, n),
          gridId(i + 1, j + 1, n),
          gridId(i, j + 1, n),
        ],
        props: { E, nu, thickness },
      })
    }
  }

  // 四边简支：边结点只约束 w（转动自由，等价于 M_n = 0）；
  // 再在一个角点约束 u/v，消除面内刚体位移（否则膜刚度块奇异）。
  const restraints: Restraint[] = []
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      const boundary = i === 0 || j === 0 || i === n || j === n
      if (!boundary) continue
      const corner = i === 0 && j === 0
      restraints.push({ node: gridId(i, j, n), fixed: corner ? 0b111 : 0b100 })
    }
  }

  // 面荷载：每个壳单元一条 ElementLoad，局部 z 分量 = -q（沿 −n 压）。
  // 派生层通常还会把同一壳的多条面荷载合并成一条；这里的 IR 由测试直接构造，
  // 适配层仍按 IR 契约把多条叠加成一个 pressure。
  const elementLoads = elements.map((element) => ({
    element: element.id,
    components: [0, 0, -q],
  }))

  return {
    dofs: 6,
    nodes,
    elements,
    restraints,
    cases: [
      {
        name: '均布压力',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads,
      },
    ],
  }
}

test(
  '真机：四边简支方板受均布压力的中心挠度与 Navier 解 0.00406·q·a⁴/D 对拍',
  { skip: SHELL_SKIP },
  async (t) => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: SHELL_FEMRS_PATH! }) })
    const options: PlateOptions = {
      // 6×6 实测约低 0.8%（4×4 约低 2.1%）。MITC4 是位移元，网格越粗越刚。
      n: 6,
      side: 1,
      thickness: 0.01,
      E: 2.0e11,
      nu: 0.3,
      q: 1000,
    }
    const result = await solver.solve(simplySupportedPlate(options)).then(toLegacyResult)
    const caseResult = result.cases['均布压力']
    assert.ok(caseResult !== undefined, '应有"均布压力"工况结果')

    const center = gridId(options.n / 2, options.n / 2, options.n)
    const computed = displacement(caseResult, center, 2)
    const D = (options.E * options.thickness ** 3) / (12 * (1 - options.nu ** 2))
    const analytic = (-0.00406 * options.q * options.side ** 4) / D
    const relativeError = Math.abs((computed - analytic) / analytic)
    t.diagnostic(
      `方板中心挠度：计算 ${computed.toExponential(6)} m，Navier ${analytic.toExponential(6)} m，` +
        `相对误差 ${(relativeError * 100).toFixed(3)}%（${options.n}×${options.n} 网格）`,
    )

    assert.ok(computed < 0, '压力向下，中心挠度应为负')
    assert.ok(
      relativeError < 0.02,
      `相对误差 ${(relativeError * 100).toFixed(2)}% 超出 2%（${options.n}×${options.n} 网格）`,
    )

    // 对称性：关于 x=y 对角对称的两个结点挠度必须一致（检验网格与边界条件对称）。
    const mirroredA = displacement(caseResult, gridId(2, 3, options.n), 2)
    const mirroredB = displacement(caseResult, gridId(3, 2, options.n), 2)
    assert.ok(
      Math.abs(mirroredA - mirroredB) <= Math.abs(mirroredA) * 1e-9,
      `对称点挠度不一致：${mirroredA} vs ${mirroredB}`,
    )
  },
)

/**
 * **文档层**方板：36 块 `slab` 构件 + 一个 `global-Z` 面荷载样式。
 *
 * 与 {@link simplySupportedPlate}（直接构造 IR）互补：这条路径走
 * 文档 → `deriveAnalysisModel`（global-Z 投影到壳法向）→ `FemrsSolver`
 * （pressure 传给内核）**整条链**，验证的是"接通"而不是"适配层能读一个标量"。
 */
function surfacePlateDocument(options: PlateOptions): StructModel {
  const { n, side, thickness, E, nu, q } = options
  const cell = side / n
  const members: StructMember[] = []
  const loads: SurfaceLoad[] = []
  for (let j = 0; j < n; j += 1) {
    for (let i = 0; i < n; i += 1) {
      // 从 +Z 看逆时针：法向 n = +Z、n_z = 1，于是 global-Z 的 q = p_z·1 = −q。
      const corners: [Point3, Point3, Point3, Point3] = [
        [i * cell, j * cell, 0],
        [(i + 1) * cell, j * cell, 0],
        [(i + 1) * cell, (j + 1) * cell, 0],
        [i * cell, (j + 1) * cell, 0],
      ]
      const id = j * n + i + 1
      members.push({
        id,
        kind: 'surface',
        sectionId: 'sec-1',
        points: [corners[0], corners[2]],
        corners,
      })
      loads.push({ kind: 'surface', member: id, direction: 'global-Z', q: -q })
    }
  }
  return {
    name: '方板（文档层）',
    frameSections: [],
    surfaceSections: [rectSurfaceSection('sec-1', `板 t=${thickness}`, 'mat-2', thickness)],
    materials: [materialOf({ id: 'mat-2', name: '钢', kind: 'steel', E, nu })],
    members,
    patterns: [{ id: 10, name: '均布压力', kind: 'live', loads }],
    loadCases: [{ name: '均布压力', type: 'linear-static', loads: [{ pattern: '均布压力' }], spec: { type: 'linear-static' } }],
  }
}

test(
  '真机端到端：文档层 global-Z 面荷载 → 派生 → 求解，中心挠度与 Navier 对拍',
  { skip: SHELL_SKIP },
  async (t) => {
    const options: PlateOptions = {
      n: 6,
      side: 1,
      thickness: 0.01,
      E: 2.0e11,
      nu: 0.3,
      q: 1000,
    }
    const derived = new StructModelStore(surfacePlateDocument(options)).derive()
    const cell = options.side / options.n

    // 派生检查：水平板 n_z = 1，因此每条面荷载都化成 components[2] = −q。
    const elementLoads = derived.model.cases?.[0]?.elementLoads ?? []
    assert.equal(elementLoads.length, options.n ** 2, '每块板一条合并后的面荷载')
    for (const load of elementLoads) {
      assert.equal(load.components.length, 3, 'shell4 分量是局部 [qx,qy,qz]')
      assert.ok(
        Math.abs((load.components[2] ?? 0) + options.q) < 1e-9,
        `水平板 n_z = 1，q 应为 −${options.q}，实际 ${load.components[2]}`,
      )
    }

    // 四边简支：边界结点只约束 w，一个角点再约束 u/v 消除面内刚体位移。
    const nodeIdAt = (x: number, y: number): number => {
      const node = derived.model.nodes.find(
        (candidate) =>
          Math.abs(candidate.coords[0] - x) < 1e-9 && Math.abs(candidate.coords[1] - y) < 1e-9,
      )
      if (node === undefined) throw new Error(`找不到坐标 (${x}, ${y}) 的派生结点`)
      return node.id
    }
    const restraints: Restraint[] = []
    for (let j = 0; j <= options.n; j += 1) {
      for (let i = 0; i <= options.n; i += 1) {
        const boundary = i === 0 || j === 0 || i === options.n || j === options.n
        if (!boundary) continue
        const corner = i === 0 && j === 0
        restraints.push({ node: nodeIdAt(i * cell, j * cell), fixed: corner ? 0b111 : 0b100 })
      }
    }

    const solver = new FemrsSolver({
      load: createNodeLoader({ modulePath: SHELL_FEMRS_PATH! }),
      derivationFingerprint: derived.fingerprint,
    })
    const result = await solver.solve({ ...derived.model, restraints }).then(toLegacyResult)
    const caseResult = result.cases['均布压力']
    assert.ok(caseResult !== undefined, '应有"均布压力"工况结果')

    const center = nodeIdAt(options.side / 2, options.side / 2)
    const computed = displacement(caseResult, center, 2)
    const D = (options.E * options.thickness ** 3) / (12 * (1 - options.nu ** 2))
    const analytic = (-0.00406 * options.q * options.side ** 4) / D
    const relativeError = Math.abs((computed - analytic) / analytic)
    t.diagnostic(
      `文档层 global-Z 面荷载端到端：计算 ${computed.toExponential(6)} m，` +
        `Navier ${analytic.toExponential(6)} m，相对误差 ${(relativeError * 100).toFixed(3)}%`,
    )
    assert.ok(computed < 0, '压力向下，中心挠度应为负')
    assert.ok(
      relativeError < 0.02,
      `相对误差 ${(relativeError * 100).toFixed(2)}% 超出 2%（${options.n}×${options.n} 网格）`,
    )
  },
)

test(
  '真机：面荷载压力路径的反力平衡 ΣR = q·A（相对误差 < 1e-9）',
  { skip: SHELL_SKIP },
  async (t) => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: SHELL_FEMRS_PATH! }) })
    const options: PlateOptions = {
      n: 6,
      side: 1,
      thickness: 0.01,
      E: 2.0e11,
      nu: 0.3,
      q: 1000,
    }
    const model = simplySupportedPlate(options)
    const caseResult = (await solver.solve(model).then(toLegacyResult)).cases['均布压力']
    assert.ok(caseResult !== undefined, '应有"均布压力"工况结果')
    const reactions = caseResult.reactions
    assert.ok(reactions !== undefined, '应有支座反力')

    // 压力 q_local = -q（沿 −n = 向下），结构受到的合力 = −q·A；
    // 支座反力是结构对支座的向上力，故 ΣR_z = +q·A。
    let total = 0
    for (const node of model.nodes) {
      total += reactions[(node.id - 1) * 6 + 2] ?? 0
    }
    const applied = options.q * options.side ** 2
    const relativeError = Math.abs((total - applied) / applied)
    t.diagnostic(
      `压力路径反力平衡：ΣR_z = ${total.toExponential(9)} N，q·A = ${applied.toExponential(9)} N，` +
        `相对误差 ${relativeError.toExponential(3)}`,
    )
    assert.ok(
      relativeError < 1e-9,
      `反力失衡：ΣR_z = ${total}，q·A = ${applied}（相对误差 ${relativeError}）——` +
        '面荷载没有被完整装配进 RHS。',
    )
  },
)

test(
  '真机：压力作用下壳的端力之和与反力一致（内核已扣掉 pressure 的等效节点力）',
  { skip: SHELL_SKIP },
  async (t) => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: SHELL_FEMRS_PATH! }) })
    const options: PlateOptions = {
      n: 6,
      side: 1,
      thickness: 0.01,
      E: 2.0e11,
      nu: 0.3,
      q: 1000,
    }
    const caseResult = (await solver.solve(simplySupportedPlate(options)).then(toLegacyResult)).cases['均布压力']
    assert.ok(caseResult !== undefined, '应有"均布压力"工况结果')
    const endForces = caseResult.localEndForces
    assert.ok(endForces !== undefined, '应有局部端力（壳的端力是全局节点分量，每结点 6 个）')

    // 壳的端力没有局部转角坐标：每个结点 6 个**全局**分量，故第 2 个分量（z 平动）
    // 就是竖向节点力。f_int = K·u − f_equiv，所有单元求和后支撑处正好等于反力，
    // 因此 Σ 端力_z = ΣR_z = +q·A。若内核在 tangent 里漏扣 pressure 的 f_equiv，
    // 这个和会趋近 0——位移仍"看起来正常"，是典型静默错误。
    let total = 0
    for (let e = 0; e < endForces.elementIds.length; e += 1) {
      const start: number = endForces.offsets[e]!
      const end: number = endForces.offsets[e + 1]!
      assert.equal(end - start, 24, '每个 shell4 有 4 结点 × 6 分量 = 24 个端力')
      for (let k = start; k < end; k += 6) {
        total += endForces.values[k + 2] ?? 0
      }
    }
    const applied = options.q * options.side ** 2
    const relativeError = Math.abs((total - applied) / applied)
    t.diagnostic(
      `压力路径端力平衡：Σ端力_z = ${total.toExponential(9)} N，q·A = ${applied.toExponential(9)} N，` +
        `相对误差 ${relativeError.toExponential(3)}`,
    )
    assert.ok(
      relativeError < 1e-9,
      `端力与反力不一致：Σ端力_z = ${total}，q·A = ${applied}`,
    )
  },
)

interface WallOptions {
  readonly nx: number
  readonly nz: number
  readonly width: number
  readonly height: number
  readonly thickness: number
  readonly E: number
  readonly nu: number
  readonly totalLoad: number
}

/** 悬臂剪力墙：墙平面 X–Z、厚度沿 Y；底边固接，顶边沿 X 侧推。 */
function shearWall(options: WallOptions): AnalysisModel {
  const { nx, nz, width, height, thickness, E, nu, totalLoad } = options
  const nodes: AnalysisNode[] = []
  for (let j = 0; j <= nz; j++) {
    for (let i = 0; i <= nx; i++) {
      nodes.push({
        id: gridId(i, j, nx),
        coords: [(i * width) / nx, 0, (j * height) / nz],
      })
    }
  }

  const elements: AnalysisElement[] = []
  let elementId = 0
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      elementId += 1
      elements.push({
        id: elementId,
        type: 'shell4',
        nodes: [
          gridId(i, j, nx),
          gridId(i + 1, j, nx),
          gridId(i + 1, j + 1, nx),
          gridId(i, j + 1, nx),
        ],
        props: { E, nu, thickness },
      })
    }
  }

  const restraints: Restraint[] = []
  for (let i = 0; i <= nx; i++) {
    restraints.push({ node: gridId(i, 0, nx), fixed: 0b111111 })
  }
  const forces = []
  for (let i = 0; i <= nx; i++) {
    forces.push({ node: gridId(i, nz, nx), dof: 0, value: totalLoad / (nx + 1) })
  }

  return {
    dofs: 6,
    nodes,
    elements,
    restraints,
    cases: [
      { name: '侧推', type: 'linear-static', spec: { type: 'linear-static' }, forces },
    ],
  }
}

test(
  '真机：悬臂剪力墙侧推的顶点位移与 Timoshenko 梁近似对拍（8×32 网格）',
  { skip: SHELL_SKIP },
  async (t) => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: SHELL_FEMRS_PATH! }) })
    const options: WallOptions = {
      nx: 8,
      nz: 32,
      width: 2,
      height: 6,
      thickness: 0.2,
      E: 3.0e10,
      nu: 0.2,
      totalLoad: 10000,
    }
    const result = await solver.solve(shearWall(options)).then(toLegacyResult)
    const caseResult = result.cases['侧推']
    assert.ok(caseResult !== undefined, '应有"侧推"工况结果')

    const topId = (i: number): number => gridId(i, options.nz, options.nx)
    let sum = 0
    for (let i = 0; i <= options.nx; i += 1) sum += displacement(caseResult, topId(i), 0)
    const tip = sum / (options.nx + 1)

    // 面内受弯的墙等价于"深梁"：绕出平面轴（Y）的惯性矩 I = t·b³/12。
    // Q4 平面应力收敛到**含剪切变形**的梁（不是 Euler–Bernoulli），
    // 剪切面积取与内核 frame3d 相同的 κ·A（κ = 5/6），否则会系统性高估约 7%。
    const I = (options.thickness * options.width ** 3) / 12
    const G = options.E / (2 * (1 + options.nu))
    const As = (5 / 6) * options.width * options.thickness
    const analytic =
      (options.totalLoad * options.height ** 3) / (3 * options.E * I) +
      (options.totalLoad * options.height) / (G * As)
    const relativeError = Math.abs((tip - analytic) / analytic)
    t.diagnostic(
      `剪力墙顶点位移：计算 ${tip.toExponential(6)} m，Timoshenko ${analytic.toExponential(6)} m，` +
        `相对误差 ${(relativeError * 100).toFixed(3)}%（${options.nx}×${options.nz} 网格）`,
    )

    assert.ok(tip > 0, '侧推沿 +X，顶点位移应为正')
    assert.ok(
      relativeError < 0.05,
      `相对误差 ${(relativeError * 100).toFixed(2)}% 超出 5%（${options.nx}×${options.nz} 网格）`,
    )

    // 对称性：关于墙宽中线对称的结点横向位移必须相同。
    const left = displacement(caseResult, topId(1), 0)
    const right = displacement(caseResult, topId(options.nx - 1), 0)
    assert.ok(
      Math.abs(left - right) <= Math.abs(tip) * 1e-9,
      `对称点位移不一致：${left} vs ${right}`,
    )
    // 纯面内推覆不产生面外挠度（弯曲块无荷载）。
    const outOfPlane = displacement(caseResult, topId(options.nx / 2), 2)
    assert.ok(
      Math.abs(outOfPlane) <= Math.abs(tip) * 1e-9,
      `纯面内推覆出现面外位移 ${outOfPlane}，说明膜/弯曲自由度被错误耦合`,
    )
  },
)

/* ─────────── 真机：壳面内牵引（膜荷载，setShellMembraneLoad）─────────── */

interface SurfacePlateOptions {
  readonly n: number
  readonly side: number
  readonly thickness: number
  readonly E: number
  readonly nu: number
  /** 沿局部 e1 的面内牵引（N/m²）。 */
  readonly q1: number
  /** 沿局部 e2 的面内牵引（N/m²）。 */
  readonly q2: number
  /** 沿局部 e3（法向）的压力（N/m²）。 */
  readonly pressure: number
}

/**
 * 四边固接（每结点 6 个自由度全约束）的方板，直接构造 IR。
 *
 * 面内块必须有足够的约束才能解：只约束 w（简支板）时膜刚度块有面内刚体转动，
 * 整体矩阵奇异。四边全约束同时给出"反力 = 负的等效节点力"这一可直接手算的口径。
 *
 * 三个分量由参数给：`q1/q2` → `setShellMembraneLoad`，`pressure` → `addShell4`。
 */
function surfaceLoadPlate(options: SurfacePlateOptions): AnalysisModel {
  const { n, side, thickness, E, nu, q1, q2, pressure } = options
  const cell = side / n
  const nodes: AnalysisNode[] = []
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      nodes.push({ id: gridId(i, j, n), coords: [i * cell, j * cell, 0] })
    }
  }
  const elements: AnalysisElement[] = []
  let elementId = 0
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      elementId += 1
      elements.push({
        id: elementId,
        type: 'shell4',
        nodes: [
          gridId(i, j, n),
          gridId(i + 1, j, n),
          gridId(i + 1, j + 1, n),
          gridId(i, j + 1, n),
        ],
        props: { E, nu, thickness },
      })
    }
  }
  const restraints: Restraint[] = []
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      if (i === 0 || j === 0 || i === n || j === n) {
        restraints.push({ node: gridId(i, j, n), fixed: 0b111111 })
      }
    }
  }
  const elementLoads = elements.map((element) => ({
    element: element.id,
    components: [q1, q2, pressure],
  }))
  return {
    dofs: 6,
    nodes,
    elements,
    restraints,
    cases: [
      {
        name: '面荷载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads,
      },
    ],
  }
}

/**
 * 文档层单块方板（XY 平面，4 m × 3 m）+ 一条面荷载。
 *
 * 水平板上 `e1 = +X`、`e2 = +Y`、`n = +Z`：`global-X` 的集度全部落进面内分量 0，
 * 正好用来验证"文档方向 → 膜荷载 → 内核一致节点力"整条链（不是只喂一个现成的
 * `components[0]`）。
 */
function plateDocumentWithSurfaceLoad(direction: 'global-X' | 'local-u', q: number): StructModel {
  const corners: [Point3, Point3, Point3, Point3] = [
    [0, 0, 0],
    [4, 0, 0],
    [4, 3, 0],
    [0, 3, 0],
  ]
  return {
    name: '方板',
    frameSections: [],
    surfaceSections: [rectSurfaceSection('sec-1', '板 t=100', 'mat-2', 0.1)],
    materials: [materialOf({ id: 'mat-2', name: '钢', kind: 'steel', E: 2.0e11, nu: 0.3 })],
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: 'sec-1',
        points: [corners[0], corners[2]],
        corners,
      },
    ],
    patterns: [
      {
        id: 10,
        name: '面内',
        kind: 'live',
        loads: [{ kind: 'surface', member: 1, direction, q } satisfies SurfaceLoad],
      },
    ],
    loadCases: [{ name: '面内', type: 'linear-static', loads: [{ pattern: '面内' }], spec: { type: 'linear-static' } }],
  }
}

test(
  { skip: SHELL_SKIP },
  async (t) => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: SHELL_FEMRS_PATH! }) })
    const q = 1000
    // 文档层 global-X：水平板 e1 = +X，该方向的荷载全部落进面内分量 0。
    // 这条覆盖"文档方向 → 派生 q1 → setShellMembraneLoad → 一致节点力"整条链，
    // 不是只验证适配层能读一个现成的 components[0]。
    const derived = new StructModelStore(plateDocumentWithSurfaceLoad('global-X', q)).derive()
    const loads = derived.model.cases?.[0]?.elementLoads ?? []
    assert.equal(loads.length, 1, '一块板一条合并后的面荷载')
    assert.deepEqual(
      [...loads[0]!.components],
      [q, 0, 0],
      '水平板 e1 = +X：global-X 应全部落进面内分量 0（不是压力）',
    )

    // 四边固定：单块壳的四个结点全部在边界上，逐结点反力可手算。
    const restraints: Restraint[] = derived.model.nodes.map((node) => ({
      node: node.id,
      fixed: 0b111111,
    }))
    assert.equal(restraints.length, 4, '单块方板恰好 4 个结点')
    const caseResult = (await solver.solve({ ...derived.model, restraints }).then(toLegacyResult)).cases['面内']
    assert.ok(caseResult !== undefined, '应有"面内"工况结果')
    const reactions = caseResult.reactions
    assert.ok(reactions !== undefined, '应有支座反力')

    // 荷载沿 +X 施加：结构受力 +q·A，支座反力（支座对结构）为 −q·A，
    // 平面矩形壳退化为四角点各 −q·A/4。若 setShellMembraneLoad 没被调用，
    // 反力会全是 0；若 q1/q2 接反，反力会出现在 Y 上。
    const area = 4 * 3
    const expected = -(q * area) / 4
    let total = 0
    for (const node of derived.model.nodes) {
      const base = (node.id - 1) * 6
      const rx = reactions[base] ?? Number.NaN
      const ry = reactions[base + 1] ?? Number.NaN
      const rz = reactions[base + 2] ?? Number.NaN
      t.diagnostic(
        `结点 ${node.id} 反力 (Fx, Fy, Fz) = (${rx.toExponential(6)}, ${ry.toExponential(3)}, ` +
          `${rz.toExponential(3)}) N；期望 Fx = ${expected}`,
      )
      assert.ok(
        Math.abs(rx - expected) <= Math.abs(expected) * 1e-9,
        `结点 ${node.id} 的 Fx=${rx} 与 −q·A/4=${expected} 不符`,
      )
      assert.ok(
        Math.abs(ry) <= Math.abs(expected) * 1e-12,
        `结点 ${node.id} 的 Fy=${ry} 应为 0（面内荷载沿 X，不应串到 Y）`,
      )
      assert.ok(
        Math.abs(rz) <= Math.abs(expected) * 1e-12,
        `结点 ${node.id} 的 Fz=${rz} 应为 0（膜荷载不产生面外反力）`,
      )
      total += rx
    }
    assert.ok(
      Math.abs(total - -q * area) <= q * area * 1e-9,
      `ΣR_x=${total} 应等于 −q·A=${-q * area}`,
    )
  },
)

test(
  '真机：面内牵引 + 法向压力同时作用 → 位移 = 两次单独求解之和（1e-12）',
  { skip: SHELL_SKIP },
  async (t) => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: SHELL_FEMRS_PATH! }) })
    const base = { n: 2, side: 1, thickness: 0.01, E: 2.0e11, nu: 0.3 } as const
    const membrane = (
      await solver.solve(surfaceLoadPlate({ ...base, q1: 500, q2: 0, pressure: 0 })).then(toLegacyResult)
    ).cases['面荷载']
    const bending = (
      await solver.solve(surfaceLoadPlate({ ...base, q1: 0, q2: 0, pressure: 1000 })).then(toLegacyResult)
    ).cases['面荷载']
    const both = (
      await solver.solve(surfaceLoadPlate({ ...base, q1: 500, q2: 0, pressure: 1000 })).then(toLegacyResult)
    ).cases['面荷载']
    assert.ok(membrane?.displacements !== undefined, '膜荷载工况必须有位移')
    assert.ok(bending?.displacements !== undefined, '压力工况必须有位移')
    assert.ok(both?.displacements !== undefined, '叠加工况必须有位移')

    // 膜刚度块与弯曲刚度块在平壳上**解耦**：两者同时作用时，位移向量应恰好是
    // 两个单独解的和（线性求解只差舍入）。内核把 setShellMembraneLoad 的等效节点力
    // 与 pressure 的等效节点力分别装进 RHS，这条就是它们没有互相覆盖/漏装的证据。
    let maxDiff = 0
    let maxValue = 0
    for (let index = 0; index < both.displacements.length; index += 1) {
      const separate = (membrane.displacements[index] ?? 0) + (bending.displacements[index] ?? 0)
      maxDiff = Math.max(
        maxDiff,
        Math.abs((both.displacements[index] ?? 0) - separate),
      )
      maxValue = Math.max(maxValue, Math.abs(separate))
    }
    t.diagnostic(
      `叠加残差 max|u_combined − (u_membrane + u_pressure)| = ${maxDiff.toExponential(3)} m，` +
        `位移量级 ${maxValue.toExponential(3)} m`,
    )
    assert.ok(maxValue > 0, '位移不能全为零（否则这条对拍没有意义）')
    assert.ok(
      maxDiff <= maxValue * 1e-12,
      `叠加残差 ${maxDiff} 超过位移量级的 1e-12（${maxValue * 1e-12}）：两个入口可能互相覆盖`,
    )

    // 各自确实产生了对应方向的位移：膜荷载 → 面内，压力 → 面外。
    const center = gridId(1, 1, 2)
    assert.ok(
      Math.abs(displacement(membrane, center, 0)) > 1e-12,
      '膜荷载必须产生面内位移（若 q1 被当压力，这里会是 0）',
    )
    assert.ok(
      Math.abs(displacement(bending, center, 2)) > 1e-12,
      '压力必须产生面外位移',
    )
  },
)

/**
 * 文档层竖墙：X–Z 平面、法向 −Y，底边两结点固接（悬臂墙），一条面荷载。
 *
 * 用**文档层**而不是直接构造 IR：这条测试要证明的是"方向映射表到内核"整条链，
 * 尤其是 `global-Y` 在法向为 −Y 的墙上会投影成**压力**（与 `local-z` 同大小）。
 */
function wallDocumentWithSurfaceLoad(
  direction: 'global-Y' | 'local-w',
  q: number,
): StructModel {
  const corners: [Point3, Point3, Point3, Point3] = [
    [0, 0, 0],
    [4, 0, 0],
    [4, 0, 3],
    [0, 0, 3],
  ]
  return {
    name: '竖墙',
    frameSections: [],
    surfaceSections: [rectSurfaceSection('sec-1', '墙 t=200', 'mat-2', 0.2)],
    materials: [materialOf({ id: 'mat-2', name: '混凝土', kind: 'concrete', E: 3.0e10, nu: 0.2 })],
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: 'sec-1',
        points: [corners[0], corners[2]],
        corners,
      },
    ],
    patterns: [
      {
        id: 10,
        name: '风压',
        kind: 'wind',
        loads: [{ kind: 'surface', member: 1, direction, q } satisfies SurfaceLoad],
      },
    ],
    loadCases: [{ name: '风压', type: 'linear-static', loads: [{ pattern: '风压' }], spec: { type: 'linear-static' } }],
  }
}

test(
  '真机端到端：竖墙用 global-Y 风压 ≡ local-z 同大小压力（位移与反力，1e-9）',
  { skip: SHELL_SKIP },
  async (t) => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: SHELL_FEMRS_PATH! }) })

    /** 派生 → 底边固接 → 求解；并断言派生的面荷载分量就是期望的压力。 */
    const solveWall = async (
      direction: 'global-Y' | 'local-w',
      q: number,
      expectedComponents: readonly number[],
    ): Promise<{ readonly displacements: Float64Array; readonly reactions: Float64Array }> => {
      const derived = new StructModelStore(wallDocumentWithSurfaceLoad(direction, q)).derive()
      const loads = derived.model.cases?.[0]?.elementLoads ?? []
      assert.equal(loads.length, 1, `${direction}：一块墙一条合并后的面荷载`)
      assert.deepEqual(
        [...loads[0]!.components],
        [...expectedComponents],
        `${direction} 的局部三分量`,
      )
      // 底边（z=0）两个结点固接：悬臂墙，面外压力有明确的弯曲变形。
      const restraints: Restraint[] = derived.model.nodes
        .filter((node) => Math.abs(node.coords[2]) < 1e-9)
        .map((node) => ({ node: node.id, fixed: 0b111111 }))
      assert.equal(restraints.length, 2, '竖墙底边应有 2 个结点')
      const caseResult = (await solver.solve({ ...derived.model, restraints }).then(toLegacyResult)).cases['风压']
      assert.ok(caseResult !== undefined, '应有"风压"工况结果')
      assert.ok(caseResult.displacements !== undefined, '应有位移')
      assert.ok(caseResult.reactions !== undefined, '应有反力')
      return { displacements: caseResult.displacements, reactions: caseResult.reactions }
    }

    // 墙法向 w = −Y：global-Y 的 q=−1000 → p=(0,−1000,0) → p·w = +1000（压力）。
    // local-w 给 +1000 直接就是同一分量。两条路径派生出**逐位相同**的 IR。
    const byGlobal = await solveWall('global-Y', -1000, [0, 0, 1000])
    const byLocal = await solveWall('local-w', 1000, [0, 0, 1000])

    let maxDiff = 0
    let maxValue = 0
    for (let index = 0; index < byLocal.displacements.length; index += 1) {
      const expected = byLocal.displacements[index] ?? 0
      const diff = Math.abs((byGlobal.displacements[index] ?? 0) - expected)
      maxDiff = Math.max(maxDiff, diff)
      maxValue = Math.max(maxValue, Math.abs(expected))
    }
    t.diagnostic(
      `竖墙位移：max|u_globalY − u_localZ| = ${maxDiff.toExponential(3)} m，` +
        `量级 ${maxValue.toExponential(3)} m`,
    )
    assert.ok(maxValue > 0, '竖墙必须产生非零位移（否则压力没施加上）')
    assert.ok(
      maxDiff <= maxValue * 1e-9,
      `global-Y 与 local-z 的位移不一致：max diff ${maxDiff}（量级 ${maxValue}）——` +
        '说明 global-Y 没有正确投影到墙法向',
    )

    const reactionDiff = byGlobal.reactions.reduce(
      (max, value, index) => Math.max(max, Math.abs(value - (byLocal.reactions[index] ?? 0))),
      0,
    )
    const maxReaction = byLocal.reactions.reduce((max, value) => Math.max(max, Math.abs(value)), 0)
    t.diagnostic(
      `竖墙反力：max|R_globalY − R_localZ| = ${reactionDiff.toExponential(3)} N，` +
        `反力量级 ${maxReaction.toExponential(3)} N`,
    )
    assert.ok(maxReaction > 0, '竖墙必须有非零反力（否则压力没施加上）')
    assert.ok(
      reactionDiff <= maxReaction * 1e-9,
      `global-Y 与 local-z 的反力不一致：max diff ${reactionDiff} N（量级 ${maxReaction} N）`,
    )
  },
)

/* ───────────── 端力：透传、组合叠加、缺端力的显式标记 ───────────── */

/** 单单元（id=1）的端力三件套，`values` 按 frame3d 的 12 元组排布。 */
function singleElementEndForces(values: readonly number[]): FakeEndForces {
  return {
    elementForces: Float64Array.from(values),
    elementForceOffsets: new Uint32Array([0, values.length]),
    elementIds: new Uint32Array([1]),
  }
}

/** 两个工况 + 一个组合（1×恒载 + 2×风载）的模型。 */
function twoCaseModel(): AnalysisModel {
  return {
    ...beamAlongX(),
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 2, dof: 2, value: -1000 }],
      },
      {
        name: '风载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 2, dof: 1, value: 500 }],
      },
    ],
    combinations: [{ name: '基本组合', kind: 'linear-add', factors: { 恒载: 1, 风载: 2 } }],
  }
}

test('线性批量：solve() 用一次 solveLinearBatch 取回多工况并保留组合', async () => {
  const base = twoCaseModel()
  const batchRequests: {
    readonly baseOps: readonly FemrsOp[]
    readonly caseIds: readonly string[]
    readonly caseLoadOps: readonly (readonly FemrsOp[])[]
    readonly gravity: readonly (number | undefined)[]
  }[] = []
  const backend: FemrsBackend = {
    kind: 'native',
    async ensureReady(): Promise<FemrsBackendInfo> {
      return {
        kind: 'native',
        kernelVersion: '0.4.1',
        capabilities: {
          analysis: ['linear'],
          elements: ['frame3d'],
          features: [
            'linear.batch-rhs',
            'result.element-forces',
            'result.mass',
            'result.auto-constrained',
            'result.auto-local-axes',
          ],
        },
      }
    },
    createModel: (ndf) => createModelRecorder(ndf),
    async solve() {
      throw new Error('满足批量条件时不应回退逐工况 solve')
    },
    async solveLinearBatch(request) {
      batchRequests.push({
        baseOps: request.program.ops,
        caseIds: request.cases.map((batchCase) => batchCase.caseId),
        caseLoadOps: request.cases.map((batchCase) => batchCase.loadProgram.ops),
        gravity: request.cases.map((batchCase) => batchCase.gravity),
      })
      return {
        cases: request.cases.map((batchCase, index) => {
          const dofs = base.nodes.length * base.dofs
          const displacements = new Float64Array(dofs)
          // 每个工况给一个不同的标记，确保按 caseId 回填时不会串结果。
          displacements[0] = index + 1
          return {
            caseId: batchCase.caseId,
            result: {
              analysis: 'linear' as const,
              result: {
                displacements,
                reactions: new Float64Array(dofs),
                mass: new Float64Array(dofs),
                nDofs: dofs,
                nSystemDofs: dofs,
              },
            },
          }
        }),
      }
    },
  }
  const solver = new FemrsSolver({ backends: [backend], backendPolicy: 'native' })
  const result = await solver.solve(base)

  assert.equal(batchRequests.length, 1, '整次 solve 只应发起一次批量请求')
  const request = batchRequests[0]!
  assert.deepEqual(request.caseIds, ['恒载', '风载'])
  assert.ok(
    request.baseOps.some((op) => op.op === 'addFrame3D') &&
      request.baseOps.some((op) => op.op === 'fixNode'),
    '基模型应包含结构与约束',
  )
  assert.ok(
    !request.baseOps.some((op) => op.op === 'addLoad'),
    '基模型不能带工况荷载，否则各 case 会从上一工况的荷载开始',
  )
  for (const loadOps of request.caseLoadOps) {
    assert.ok(loadOps.some((op) => op.op === 'addLoad'), '每个 case 的荷载程序应带自己的节点力')
  }
  assert.deepEqual(request.gravity, [0, 0])

  assert.equal(result.cases['恒载']?.kind, 'static')
  assert.equal(result.cases['风载']?.kind, 'static')
  assert.equal(result.cases['恒载']?.result.displacements?.[0], 1)
  assert.equal(result.cases['风载']?.result.displacements?.[0], 2)
  assert.ok(result.combinations['基本组合'] !== undefined, '编排层仍应基于批量结果合成组合')
})

test('端力：内核的三个数组原样搬进结果，并逐单元标好口径/类型', async () => {
  const values = [0, 0, 1000, 0, -6000, 0, 0, 0, -1000, 0, 0, 0]
  const { module } = makeFakeModule({ endForces: () => singleElementEndForces(values) })
  const solver = new FemrsSolver({ load: () => module as never })

  const result = await solver.solve(beamAlongX()).then(toLegacyResult)
  const endForces = result.cases['恒载']!.localEndForces

  assert.ok(endForces !== undefined, '内核给了端力，结果里就该有')
  assert.deepEqual(Array.from(endForces.elementIds), [1], '单元 id 必须与切段对应')
  assert.deepEqual(Array.from(endForces.offsets), [0, 12], 'CSR 偏移应原样透传')
  assert.deepEqual(Array.from(endForces.values), values, '端力分量不应被改写或排序')
  assert.deepEqual(endForces.bases, ['local'], '线性 frame3d 的端力口径是局部坐标')
  assert.deepEqual(endForces.types, ['frame3d'], '类型来自模型，不是猜出来的')
  assert.equal(endForces.bases.length, endForces.elementIds.length)
  assert.equal(endForces.types.length, endForces.elementIds.length)
})

test('端力：Link 按 SAP2000 局部 (u,v,w) 标 local（ADR-0076 F-06）', async () => {
  const model: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [3, 4, 0] },
    ],
    elements: [
      {
        id: 1,
        type: 'link',
        nodes: [1, 2],
        props: { k1: 1e6, k2: 0, k3: 0, k4: 0, k5: 0, k6: 0 },
      },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 2, dof: 0, value: 1000 }],
      },
    ],
  }
  const values = [-600, 0, 0, 0, 0, 0, 600, 0, 0, 0, 0, 0]
  const { module } = makeFakeModule({
    endForces: () => ({
      elementForces: Float64Array.from(values),
      elementForceOffsets: Uint32Array.from([0, 12]),
      elementIds: Uint32Array.from([1]),
    }),
  })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(model).then(toLegacyResult)
  const endForces = result.cases['恒载']!.localEndForces
  assert.ok(endForces !== undefined, '内核给了端力，结果里就该有')
  assert.deepEqual(endForces.bases, ['local'], 'Link 端力是 SAP2000 局部 (u,v,w)')
  assert.deepEqual(endForces.types, ['link'])
})

test('端部位移：Link 的端位移仍是全局节点分量（与端力不同口径）', async () => {
  const base = beamAlongX()
  const model: AnalysisModel = {
    ...base,
    elements: [
      { ...base.elements[0]!, releases: { i: ['rv', 'rw'] } },
      {
        id: 2,
        type: 'link',
        nodes: [1, 2],
        props: { k1: 1e6, k2: 0, k3: 0, k4: 0, k5: 0, k6: 0 },
      },
    ],
  }
  const { module } = makeFakeModule({
    endForces: () => ({
      elementForces: new Float64Array(24),
      elementForceOffsets: Uint32Array.from([0, 12, 24]),
      elementIds: Uint32Array.from([1, 2]),
    }),
    endDisplacements: () => ({
      elementEndDisplacements: new Float64Array(24),
      elementEndDisplacementOffsets: Uint32Array.from([0, 12, 24]),
      elementIds: Uint32Array.from([1, 2]),
    }),
  })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(model).then(toLegacyResult)
  const table = result.cases['恒载']!.elementEndDisplacements
  assert.ok(table, '有释放时适配层必须把端位移接进结果')
  assert.deepEqual(
    table.bases,
    ['local', 'global'],
    'frame3d 端位移局部；Link 端位移走默认实现 = 全局节点分量',
  )
  assert.deepEqual(table.types, ['frame3d', 'link'])
})

test('端力：梁 + 板混合模型逐单元给出 bases/types（frame3d=local、shell4=global）', async () => {
  // 两个 frame3d + 一个 shell4；内核按单元顺序返回 12 / 12 / 24 个分量。
  const model: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [3, 0, 0] },
      { id: 3, coords: [6, 0, 0] },
      { id: 4, coords: [6, 1, 0] },
      { id: 5, coords: [3, 1, 0] },
      { id: 6, coords: [0, 1, 0] },
    ],
    elements: [
      {
        id: 1,
        type: 'frame3d',
        nodes: [1, 2],
        props: { E: 3.0e10, b: 0.3, h: 0.6, bDir: [0, 1, 0], hDir: [0, 0, 1] },
      },
      {
        id: 2,
        type: 'frame3d',
        nodes: [2, 3],
        props: { E: 3.0e10, b: 0.3, h: 0.6, bDir: [0, 1, 0], hDir: [0, 0, 1] },
      },
      {
        id: 5,
        type: 'shell4',
        nodes: [1, 2, 5, 6],
        props: { E: 3.0e10, nu: 0.3, thickness: 0.01 },
      },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 3, dof: 2, value: -1000 }],
      },
    ],
  }
  const { module } = makeFakeModule({
    endForces: () => ({
      elementForces: Float64Array.from([
        ...new Array<number>(12).fill(1),
        ...new Array<number>(12).fill(2),
        ...new Array<number>(24).fill(3),
      ]),
      elementForceOffsets: Uint32Array.from([0, 12, 24, 48]),
      elementIds: Uint32Array.from([1, 2, 5]),
    }),
  })
  const solver = new FemrsSolver({ load: () => module as never })

  const endForces = (await solver.solve(model).then(toLegacyResult)).cases['恒载']!.localEndForces
  assert.ok(endForces !== undefined)
  assert.deepEqual(Array.from(endForces.elementIds), [1, 2, 5])
  assert.deepEqual(endForces.bases, ['local', 'local', 'global'], '板的端力是全局节点分量')
  assert.deepEqual(endForces.types, ['frame3d', 'frame3d', 'shell4'])
  assert.equal(endForces.bases.length, endForces.elementIds.length)
  assert.equal(endForces.types.length, endForces.elementIds.length)
})

test('端力：内核返回模型里不存在的单元 id 时显式失败（不能标口径）', async () => {
  const { module } = makeFakeModule({
    endForces: () => ({
      elementForces: new Float64Array(12),
      elementForceOffsets: Uint32Array.from([0, 12]),
      elementIds: Uint32Array.from([99]),
    }),
  })
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () => solver.solve(beamAlongX()).then(toLegacyResult),
    /端力表引用了模型里不存在的单元 99/,
  )
})

test('端力：端力表漏掉模型单元时显式失败（不能静默少一段）', async () => {
  // 模型有 2 个单元，内核只返回 1 段：结构上 CSR 自洽，但覆盖不完整。
  const model: AnalysisModel = {
    ...beamAlongX(),
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [3, 0, 0] },
      { id: 3, coords: [6, 0, 0] },
    ],
    elements: [
      ...beamAlongX().elements,
      {
        id: 2,
        type: 'frame3d',
        nodes: [2, 3],
        props: { E: 3.0e10, b: 0.3, h: 0.6, bDir: [0, 1, 0], hDir: [0, 0, 1] },
      },
    ],
  }
  const { module } = makeFakeModule({ endForces: () => singleElementEndForces(new Array(12).fill(0)) })
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () => solver.solve(model).then(toLegacyResult),
    /端力表覆盖 1 个单元，与模型单元数 2 不符/,
  )
})

test('端力：旧内核没有端力字段时结果里没有端力（不崩、也不补 0）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  const result = await solver.solve(beamAlongX()).then(toLegacyResult)

  assert.equal(result.cases['恒载']!.localEndForces, undefined, '缺省就是没有端力')
  assert.equal(
    result.cases['恒载']!.localEndForcesOmission,
    undefined,
    '单个工况没有端力不需要标记（缺省已经表达）；标记只用于"组合被迫整条跳过"',
  )
  assert.ok(result.cases['恒载']!.displacements instanceof Float64Array, '其余结果照常返回')
})

test('端力：三个字段只出现一部分时显式失败（不静默当成"没有端力"）', async () => {
  const { module } = makeFakeModule({
    // 故意只给两个字段：模拟绑定层/替身模块不一致。断言说明：这是刻意的坏输入，
    // 用断言绕过编译期必填，验的是运行期防线。
    endForces: () =>
      ({
        elementForces: new Float64Array(0),
        elementIds: new Uint32Array([]),
      }) as unknown as FakeEndForces,
  })
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(() => solver.solve(beamAlongX()).then(toLegacyResult), /端力字段不完整/)
})

test('端力：CSR 偏移不自洽时显式失败', async () => {
  const badOffsets = makeFakeModule({
    // 两个单元却只有一个偏移项：CSR 长度必须是 单元数 + 1。
    endForces: () => ({
      elementForces: new Float64Array(12),
      elementForceOffsets: new Uint32Array([0]),
      elementIds: new Uint32Array([1]),
    }),
  })
  await assert.rejects(
    () => new FemrsSolver({ load: () => badOffsets.module as never }).solve(beamAlongX()).then(toLegacyResult),
    /端力偏移长度 1 与单元数 1 不符/,
  )

  const badEnd = makeFakeModule({
    // 末元素比端力数组长：会有单元读到数组之外。
    endForces: () => ({
      elementForces: new Float64Array(6),
      elementForceOffsets: new Uint32Array([0, 12]),
      elementIds: new Uint32Array([1]),
    }),
  })
  await assert.rejects(
    () => new FemrsSolver({ load: () => badEnd.module as never }).solve(beamAlongX()).then(toLegacyResult),
    /端力在单元 1 处越界/,
  )
})

test('组合：端力按系数逐分量叠加（1×恒载 + 2×风载）', async () => {
  const dead = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
  const wind = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120]
  const { module } = makeFakeModule({
    endForces: (caseIndex) => singleElementEndForces(caseIndex === 0 ? dead : wind),
  })
  const solver = new FemrsSolver({ load: () => module as never })

  const result = await solver.solve(twoCaseModel()).then(toLegacyResult)
  const combined = result.cases['基本组合']!.localEndForces

  assert.ok(combined !== undefined, '两个来源都有端力时组合就该有端力')
  assert.deepEqual(Array.from(combined.elementIds), [1])
  assert.deepEqual(Array.from(combined.offsets), [0, 12])
  assert.deepEqual(combined.bases, ['local'], '组合结果必须带上来源的口径标记')
  assert.deepEqual(combined.types, ['frame3d'], '组合结果必须带上来源的单元类型')
  for (let i = 0; i < 12; i++) {
    assert.ok(
      Math.abs(combined.values[i]! - (dead[i]! + 2 * wind[i]!)) < 1e-12,
      `分量 ${i} 应为 ${dead[i]! + 2 * wind[i]!}，实际 ${combined.values[i]!}`,
    )
  }
  assert.equal(
    result.cases['基本组合']!.localEndForcesOmission,
    undefined,
    '端力齐全时不该出现缺失标记',
  )
})

test('组合：某工况缺端力时整条组合没有端力，并留下来源标记（不是全 0）', async () => {
  const dead = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
  const { module } = makeFakeModule({
    // 风载工况模拟"旧求解器/替身没返回端力"。
    endForces: (caseIndex) => (caseIndex === 0 ? singleElementEndForces(dead) : undefined),
  })
  const solver = new FemrsSolver({ load: () => module as never })

  const result = await solver.solve(twoCaseModel()).then(toLegacyResult)
  const combined = result.cases['基本组合']!

  assert.equal(
    combined.localEndForces,
    undefined,
    '缺端力时宁可整条不给，绝不产出"部分真实 + 部分为零"的假端力',
  )
  const omission = combined.localEndForcesOmission
  assert.ok(omission !== undefined, '必须留下可查询的标记')
  assert.deepEqual(omission.sourceCases, ['风载'], '要指出是哪个来源工况缺端力')
  assert.match(omission.reason, /风载/)
  assert.match(omission.reason, /不能按 0/)
  assert.ok(combined.displacements instanceof Float64Array, '位移叠加不受端力缺失影响')
})

test('组合：各工况端力布局不一致时显式失败，不按下标硬加', async () => {
  // 同一单元 id，但两个工况的切段长度不同（12 vs 13）：布局不一致。
  const { module } = makeFakeModule({
    endForces: (caseIndex) =>
      caseIndex === 0
        ? singleElementEndForces([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
        : singleElementEndForces([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
  })
  const solver = new FemrsSolver({ load: () => module as never })

  const failure = await combinationFailure(solver, twoCaseModel(), { 恒载: 1, 风载: 2 })
  assert.ok(failure !== undefined, '端力布局不一致时必须显式失败')
  assert.match(failure.message, /端力布局不一致/)
})


/* ───────────── 组合：质量是模型固有属性，不按组合系数叠加 ───────────── */

/**
 * `beamAlongX`（2 结点 × 6 自由度）的集中质量：每个平动方向各存一份、转动为 0。
 * 沿分量 0 逐结点求和 = 5900 kg（与 struct-tools 真机门式刚架同一口径）。
 */
function portalMassArray(totalMass = 5_900): Float64Array {
  const mass = new Float64Array(12)
  for (let node = 0; node < 2; node++) {
    for (let component = 0; component < 3; component++) {
      mass[node * 6 + component] = totalMass / 2
    }
  }
  return mass
}

/** 质量数组沿**分量 0**逐结点求和（与 `struct.run` 的 `mass.total` 同口径）。 */
function totalMassOf(mass: Float64Array | undefined, dofs = 6): number {
  if (mass === undefined) return Number.NaN
  let total = 0
  for (let i = 0; i < mass.length; i += dofs) total += mass[i]!
  return total
}

/** 两个工况 + 一条组合；系数可按用例改（默认沿用 `twoCaseModel` 的 1 / 2）。 */
function combinedModel(factors: Readonly<Record<string, number>>): AnalysisModel {
  return {
    ...twoCaseModel(),
    combinations: [{ name: '基本组合', kind: 'linear-add', factors }],
  }
}

/**
 * 取各来源工况的静力结果，直接交给组合函数并捕获错误。
 *
 * 编排层按 ADR-0024 §2 把组合失败记进 `problems` 而不抛出（一条失败不中断整批），
 * 所以"组合的显式失败口径"在这里直接对 `combineCaseResults` 断言。
 */
async function combinationFailure(
  solver: FemrsSolver,
  model: AnalysisModel,
  factors: Readonly<Record<string, number>>,
): Promise<Error | undefined> {
  const sources: Record<string, CaseResult> = {}
  for (const name of Object.keys(factors)) {
    const result = staticResultOf(await solver.solveCase(model, name))
    if (result === undefined) throw new Error(`工况 ${JSON.stringify(name)} 没有静力结果`)
    sources[name] = result
  }
  try {
    combineCaseResults({ name: '基本组合', kind: 'linear-add', factors }, sources)
    return undefined
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error))
  }
}

test('组合：mass 不按系数叠加，与单工况逐位相同（1.2+1.4 不再变成 2.6×）', async () => {
  const { module } = makeFakeModule({ mass: () => portalMassArray() })
  const solver = new FemrsSolver({ load: () => module as never })

  const result = await solver.solve(combinedModel({ 恒载: 1.2, 风载: 1.4 })).then(toLegacyResult)
  const dead = result.cases['恒载']!.mass
  const wind = result.cases['风载']!.mass
  const combined = result.cases['基本组合']!.mass

  assert.ok(dead !== undefined && wind !== undefined && combined !== undefined)
  assert.deepEqual(Array.from(combined), Array.from(dead), '组合质量必须与恒载逐位相同')
  assert.deepEqual(Array.from(combined), Array.from(wind), '组合质量必须与风载逐位相同')
  assert.equal(totalMassOf(combined), 5_900, '组合总质量仍是模型质量 5900 kg')
  assert.notEqual(
    totalMassOf(combined),
    5_900 * (1.2 + 1.4),
    '不再报 2.6 × 5900 kg 的假质量',
  )
  assert.notStrictEqual(combined, dead, '组合质量必须是独立副本，不与来源工况共享缓冲区')
})

test('组合：同一模型的各条组合质量相同（与组合系数无关）', async () => {
  const { module } = makeFakeModule({ mass: () => portalMassArray() })
  const solver = new FemrsSolver({ load: () => module as never })
  const model: AnalysisModel = {
    ...twoCaseModel(),
    combinations: [
      { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 风载: 1.4 } },
      { name: '标准组合', kind: 'linear-add', factors: { 恒载: 1, 风载: 1 } },
    ],
  }

  const result = await solver.solve(model).then(toLegacyResult)
  const basic = result.cases['基本组合']!.mass
  const standard = result.cases['标准组合']!.mass

  assert.ok(basic !== undefined && standard !== undefined)
  assert.deepEqual(Array.from(basic), Array.from(standard), '不同系数的组合必须给出同一份质量')
  assert.equal(totalMassOf(basic), 5_900)
  assert.equal(totalMassOf(standard), 5_900)
})

test('组合：系数取极端值也不缩放质量（固有属性与荷载无关）', async () => {
  const { module } = makeFakeModule({ mass: () => portalMassArray() })
  const solver = new FemrsSolver({ load: () => module as never })

  const result = await solver.solve(combinedModel({ 恒载: 100, 风载: 0.5 })).then(toLegacyResult)
  const combined = result.cases['基本组合']!.mass

  assert.ok(combined !== undefined)
  assert.equal(totalMassOf(combined), 5_900)
  assert.deepEqual(Array.from(combined), Array.from(portalMassArray()))
})

test('组合：各来源质量不一致时显式失败，并指出两个来源', async () => {
  // 第 0 个求解的工况（恒载）5900 kg，第 1 个（风载）6000 kg：不是同一模型。
  const { module } = makeFakeModule({
    mass: (caseIndex) => portalMassArray(caseIndex === 0 ? 5_900 : 6_000),
  })
  const solver = new FemrsSolver({ load: () => module as never })

  const failure = await combinationFailure(solver, combinedModel({ 恒载: 1.2, 风载: 1.4 }), {
    恒载: 1.2,
    风载: 1.4,
  })
  assert.ok(failure !== undefined, '各来源质量不一致时必须显式失败，不能挑一个来源凑合')
  assert.match(failure.message, /质量不一致/)
  assert.match(failure.message, /风载/)
  assert.match(failure.message, /恒载/)
  assert.match(failure.message, /同一模型不同工况的质量必须逐位相同/)
  assert.match(failure.message, /不会按组合系数叠加质量/)
})

test('组合：质量数组长度不一致时显式失败（来源不是同一模型）', async () => {
  const { module } = makeFakeModule({
    mass: (caseIndex) => (caseIndex === 0 ? portalMassArray() : new Float64Array(18)),
  })
  const solver = new FemrsSolver({ load: () => module as never })

  const failure = await combinationFailure(solver, combinedModel({ 恒载: 1, 风载: 2 }), {
    恒载: 1,
    风载: 2,
  })
  assert.ok(failure !== undefined, '质量数组长度不同时必须显式失败')
  assert.match(failure.message, /质量不一致/)
  assert.match(failure.message, /长度 18 ≠ 12/)
})

test('组合：所有来源都缺 mass → 组合也不给 mass（缺省，不补 0）', async () => {
  const { module } = makeFakeModule({ mass: () => undefined })
  const solver = new FemrsSolver({ load: () => module as never })

  const result = await solver.solve(combinedModel({ 恒载: 1.2, 风载: 1.4 })).then(toLegacyResult)
  const combined = result.cases['基本组合']!

  assert.equal(Object.hasOwn(combined, 'mass'), false, '全缺时组合不能带 mass 字段')
  assert.equal(combined.mass, undefined)
  assert.equal(result.cases['恒载']!.mass, undefined, '来源工况本身也没有 mass')
})

test('组合：部分来源缺 mass 时显式失败，不拿有值的那一份凑合', async () => {
  // 恒载有质量、风载没有：无法确认两者同属一个模型。
  const { module } = makeFakeModule({
    mass: (caseIndex) => (caseIndex === 0 ? portalMassArray() : undefined),
  })
  const solver = new FemrsSolver({ load: () => module as never })

  const failure = await combinationFailure(solver, combinedModel({ 恒载: 1.2, 风载: 1.4 }), {
    恒载: 1.2,
    风载: 1.4,
  })
  assert.ok(failure !== undefined, '部分来源缺 mass 时必须显式失败')
  assert.match(failure.message, /质量来源不一致/)
  assert.match(failure.message, /风载/)
  assert.match(failure.message, /没有 mass/)
  assert.match(failure.message, /不会拿有值的那一份凑成组合质量/)
})

test('组合：两侧同为一组 NaN 的质量按"一致"处理，把非有限值留给摘要判定', async () => {
  const withNaN = (): Float64Array => {
    const mass = portalMassArray()
    mass[0] = Number.NaN
    return mass
  }
  const { module } = makeFakeModule({ mass: () => withNaN() })
  const solver = new FemrsSolver({ load: () => module as never })

  const result = await solver.solve(combinedModel({ 恒载: 1, 风载: 2 })).then(toLegacyResult)
  const combined = result.cases['基本组合']!.mass

  assert.ok(combined !== undefined, '同一份坏结果应原样带到组合，而不是误报"来源不同"')
  assert.ok(Number.isNaN(combined[0]!), '组合摘要层会据此报"含非有限值"')
})

test('组合：单工况的 mass 原样透出（质量修复不影响单工况结果）', async () => {
  const { module } = makeFakeModule({ mass: () => portalMassArray() })
  const solver = new FemrsSolver({ load: () => module as never })

  const result = await solver.solve(combinedModel({ 恒载: 1.2, 风载: 1.4 })).then(toLegacyResult)
  assert.deepEqual(Array.from(result.cases['恒载']!.mass ?? []), Array.from(portalMassArray()))
  assert.deepEqual(Array.from(result.cases['风载']!.mass ?? []), Array.from(portalMassArray()))
})

test('组合：位移/反力仍按组合系数线性叠加（质量修复没有误伤线性量）', async () => {
  const first = new Float64Array(12)
  first[0] = 1
  const second = new Float64Array(12)
  second[0] = 10
  const { module } = makeFakeModule({
    mass: () => portalMassArray(),
    linearResult: (caseIndex) =>
      caseIndex === 0
        ? { displacements: first, reactions: Float64Array.from(first) }
        : { displacements: second, reactions: Float64Array.from(second) },
  })
  const solver = new FemrsSolver({ load: () => module as never })

  const result = await solver.solve(combinedModel({ 恒载: 1.2, 风载: 1.4 })).then(toLegacyResult)
  const combined = result.cases['基本组合']!

  // 位移与反力都是位移的线性函数：1.2 × 1 + 1.4 × 10 = 15.2。
  assert.equal(combined.displacements?.[0], 1.2 * 1 + 1.4 * 10)
  assert.equal(combined.reactions?.[0], 1.2 * 1 + 1.4 * 10)
  assert.equal(totalMassOf(combined.mass), 5_900, '同一组合里质量仍不缩放')
})


/* ────────────────── 模态 / 屈曲分派（替身模块） ────────────────── */

const FAKE_FREQUENCIES = [1.5, 6, 13.5] as const
/** 与频率自洽的特征值 λ = (2πf)²。 */
const FAKE_EIGENVALUES = FAKE_FREQUENCIES.map((frequency) => (2 * Math.PI * frequency) ** 2)

function fakeModalResult(): FemrsModalResult {
  return {
    frequencies: Float64Array.from(FAKE_FREQUENCIES),
    eigenvalues: Float64Array.from(FAKE_EIGENVALUES),
    modes: [
      new Float64Array([1, 0, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0]),
      new Float64Array([0, 1, 0, 0, 0, 0, 0, 0.5, 0, 0, 0, 0]),
      new Float64Array([0, 0, 1, 0, 0, 0, 0, 0, 0.5, 0, 0, 0]),
    ],
    iterations: 9,
    converged: true,
  }
}

function fakeBucklingResult(): FemrsBucklingResult {
  return {
    factors: Float64Array.from([2.5, 7.25]),
    modes: [
      new Float64Array([1, 0, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0]),
      new Float64Array([0, 1, 0, 0, 0, 0, 0, 0.5, 0, 0, 0, 0]),
    ],
    iterations: 4,
    converged: true,
  }
}

/** 在梁夹具上补质量密度（模态必需），并把工况显式改成模态。 */
function modalModel(overrides: Partial<AnalysisModel> = {}): AnalysisModel {
  const base = beamAlongX()
  return {
    ...base,
    cases: [
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 3, massSource: 'dead', method: 'eigen' },
      },
    ],
    elements: base.elements.map((element) => ({
      ...element,
      props: { ...element.props, density: 7850, material: '钢' },
    })),
    ...overrides,
  }
}

/** 模态夹具 + 显式的模态收敛参数（B-06）。 */
function modalModelWithSolverOptions(options: {
  readonly tolerance?: number
  readonly maxIter?: number
  readonly subspaceExtra?: number
}): AnalysisModel {
  const base = modalModel()
  const first = base.cases?.[0]
  if (first === undefined || first.type !== 'modal') throw new Error('modalModel 缺少模态工况')
  return {
    ...base,
    cases: [{ ...first, spec: { ...first.spec, ...options } }],
  }
}

/** 反应谱夹具 + 显式的模态收敛参数（挂在它所引用的模态工况上，B-06）。 */
function spectrumModelWithSolverOptions(options: {
  readonly tolerance?: number
  readonly maxIter?: number
  readonly subspaceExtra?: number
}): AnalysisModel {
  const base = spectrumModel()
  return {
    ...base,
    cases: (base.cases ?? []).map((loadCase) =>
      loadCase.type === 'modal'
        ? { ...loadCase, spec: { ...loadCase.spec, ...options } }
        : loadCase,
    ),
  }
}

/**
 * 在柱夹具上加一条屈曲工况：参考工况是同一个模型里的线性静力工况（显式名字）。
 *
 * 旧夹具把 `referenceCase` 猜成"第一条工况"（也就是屈曲工况自己，形成自环）；
 * v4 的依赖边要求参考工况真实存在，所以这里显式列出两条。
 */
function bucklingModel(overrides: Partial<AnalysisModel> = {}): AnalysisModel {
  const base = columnAlongZ()
  return {
    ...base,
    cases: [
      ...(base.cases ?? []),
      {
        name: '屈曲',
        type: 'buckling',
        spec: { type: 'buckling', numModes: 2, referenceCase: '恒载' },
      },
    ],
    ...overrides,
  }
}

test('求解：modal 分派到 solveModal，cases 为空，频率/特征值/振型/收敛如实映射', async () => {
  const { module, models } = makeFakeModule({ modal: fakeModalResult() })
  const solver = new FemrsSolver({ load: () => module as never })

  const result = await solver.solve(modalModel()).then(toLegacyResult)

  assert.deepEqual(Object.keys(result.cases), [], '模态不按工况叠加，cases 必须为空')
  assert.equal(result.buckling, undefined)
  assert.ok(result.modal, '应返回模态结果')
  assert.deepEqual([...result.modal.frequencies], [...FAKE_FREQUENCIES])
  assert.deepEqual([...result.modal.eigenvalues], FAKE_EIGENVALUES)
  assert.equal(result.modal.modes.length, 3)
  assert.equal(result.modal.converged, true)
  // 模态不施加荷载：addLoad 一次都不该被调用。
  assert.deepEqual(models[0]!.loads, [], '模态分析不应施加荷载')
  assert.ok(models[0]!.fixed.has(1), '模态分析仍要施加约束')
  assert.deepEqual(models[0]!.modalCalls, [3], 'numModes 应传给内核')
})

test('求解：massSource 按工况清零密度并逐分量调用 addNodalMass（替身断言）', async () => {
  const { module, models } = makeFakeModule({ modal: fakeModalResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = modalModel()
  const source = {
    selfWeight: false,
    nodalMasses: [{ node: 2, values: [100, 200, 300, 4, 5, 6] }],
  }
  const model: AnalysisModel = {
    ...base,
    cases: [{ ...base.cases![0]!, massSource: source }],
  }
  await solver.solve(model).then(toLegacyResult)

  // 按工况把密度清零：不改变共享 IR，只影响这次建模。
  assert.equal(models[0]!.frames[0]!.density, 0, 'selfWeight=false 时元素密度必须为 0')
  assert.deepEqual(
    models[0]!.nodalMasses,
    [
      { node: 2, comp: 0, mass: 100 },
      { node: 2, comp: 1, mass: 200 },
      { node: 2, comp: 2, mass: 300 },
      { node: 2, comp: 3, mass: 4 },
      { node: 2, comp: 4, mass: 5 },
      { node: 2, comp: 5, mass: 6 },
    ],
    '6 个分量都应通过 addNodalMass 交给内核（转动 mass 单位 kg·m²）',
  )
})

test('求解：结点属性 mass 不依赖质量源，模态也逐分量交给 addNodalMass', async () => {
  const { module, models } = makeFakeModule({ modal: fakeModalResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = modalModel()
  const model: AnalysisModel = {
    ...base,
    nodes: base.nodes.map((node) =>
      node.id === 2 ? { ...node, mass: [100, 200, 300, 4, 5, 6] as const } : node,
    ),
  }
  await solver.solve(model).then(toLegacyResult)
  assert.equal(models[0]!.frames[0]!.density, 7850, '没有 selfWeight=false 时保留材料密度')
  assert.deepEqual(models[0]!.nodalMasses, [
    { node: 2, comp: 0, mass: 100 },
    { node: 2, comp: 1, mass: 200 },
    { node: 2, comp: 2, mass: 300 },
    { node: 2, comp: 3, mass: 4 },
    { node: 2, comp: 4, mass: 5 },
    { node: 2, comp: 5, mass: 6 },
  ])
})

test('求解：selfWeight=false 只靠结点属性 mass 也能通过质量检查', async () => {
  const { module } = makeFakeModule({ modal: fakeModalResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = modalModel()
  const model: AnalysisModel = {
    ...base,
    nodes: base.nodes.map((node) =>
      node.id === 2 ? { ...node, mass: [1000, 0, 0, 0, 0, 0] as const } : node,
    ),
    cases: [
      {
        ...base.cases![0]!,
        massSource: { selfWeight: false, nodalMasses: [] },
      },
    ],
  }
  await solver.solve(model).then(toLegacyResult)
})

test('求解：massSource.selfWeight=true 保留密度，附加质量仍叠加', async () => {
  const { module, models } = makeFakeModule({ modal: fakeModalResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = modalModel()
  const model: AnalysisModel = {
    ...base,
    cases: [
      {
        ...base.cases![0]!,
        massSource: {
          selfWeight: true,
          nodalMasses: [{ node: 2, values: [1000, 0, 0, 0, 0, 0] }],
        },
      },
    ],
  }
  await solver.solve(model).then(toLegacyResult)
  assert.equal(models[0]!.frames[0]!.density, 7850, 'selfWeight=true 时应保留材料密度')
  assert.deepEqual(models[0]!.nodalMasses, [{ node: 2, comp: 0, mass: 1000 }])
})

test('求解：modal 缺 density 显式失败（说明哪个材料没有密度）', async () => {
  const { module } = makeFakeModule({ modal: fakeModalResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = modalModel()
  const model: AnalysisModel = {
    ...base,
    elements: base.elements.map((element) => ({
      ...element,
      props: { E: element.props!['E'], b: 0.3, h: 0.6, bDir: [0, 1, 0], hDir: [0, 0, 1], material: '钢' },
    })),
  }

  await assert.rejects(
    () => solver.solve(model).then(toLegacyResult),
    (error: unknown) =>
      /模态分析需要质量/.test(String(error)) &&
      /钢/.test(String(error)) &&
      /density/.test(String(error)),
  )
})

test('求解（B3-H4）：selfWeight 未关闭 + 节点集中质量 + 单元缺 density → 显式失败（不静默按 0 自重）；density=0 允许', async () => {
  const { module } = makeFakeModule({ modal: fakeModalResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = modalModel()
  const withNodalMass: AnalysisModel = {
    ...base,
    nodes: base.nodes.map((node) =>
      node.id === 2 ? { ...node, mass: [1000, 0, 0, 0, 0, 0] as const } : node,
    ),
  }

  // 缺 density（undefined）且 selfWeight !== false：即使有节点集中质量也不能静默跳过自重。
  const missingDensity: AnalysisModel = {
    ...withNodalMass,
    elements: withNodalMass.elements.map((element) => ({
      ...element,
      props: { E: element.props!['E'], b: 0.3, h: 0.6, bDir: [0, 1, 0], hDir: [0, 0, 1], material: '钢' },
    })),
  }
  await assert.rejects(
    () => solver.solve(missingDensity).then(toLegacyResult),
    (error: unknown) =>
      /模态分析需要质量/.test(String(error)) &&
      /钢/.test(String(error)) &&
      /density/.test(String(error)),
  )

  // 显式设 density: 0 + 有节点集中质量：合法的无自重单元，应通过检查并求解。
  const explicitZeroDensityWithNodalMass: AnalysisModel = {
    ...withNodalMass,
    elements: withNodalMass.elements.map((element) => ({
      ...element,
      props: { ...element.props, density: 0 },
    })),
  }
  await solver.solve(explicitZeroDensityWithNodalMass).then(toLegacyResult)

  // 显式设 density: 0 且没有任何节点质量 / Link 质量：总质量仍为零，必须显式失败。
  const zeroDensityNoMass: AnalysisModel = {
    ...base,
    elements: base.elements.map((element) => ({
      ...element,
      props: { ...element.props, density: 0 },
    })),
  }
  await assert.rejects(
    () => solver.solve(zeroDensityNoMass).then(toLegacyResult),
    /模型没有任何质量来源/,
  )
})


test('求解：modal 缺省模态数为 10', async () => {
  const { module, models } = makeFakeModule({ modal: fakeModalResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = modalModel()
  // 断言说明：v4 的 modal spec 要求 numModes 必填；这里故意构造运行时缺字段的
  // IR（外部调用方可能传坏数据），求解器必须按缺省 10 阶而不是崩掉。
  const model = {
    ...base,
    cases: base.cases!.map((loadCase) =>
      loadCase.type === 'modal'
        ? ({
            ...loadCase,
            spec: { ...loadCase.spec, numModes: undefined },
          } as unknown as AnalysisCase)
        : loadCase,
    ),
  }

  await solver.solve(model).then(toLegacyResult)
  assert.deepEqual(models[0]!.modalCalls, [10])
})

test('求解：buckling 单工况作为参考荷载，因子/模态如实映射', async () => {
  const { module, models } = makeFakeModule({ buckling: fakeBucklingResult() })
  const solver = new FemrsSolver({ load: () => module as never })

  const outcome = await solver.solveCase(bucklingModel(), '屈曲')

  assert.equal(outcome.kind, 'buckling', '屈曲工况应返回屈曲结果')
  const buckling = outcome.kind === 'buckling' ? outcome.buckling : undefined
  assert.ok(buckling)
  assert.deepEqual([...buckling.factors], [2.5, 7.25])
  assert.equal(buckling.modes.length, 2)
  // 参考工况的结点力必须被施加：屈曲的 K_g 来自这份荷载的内力状态。
  assert.deepEqual(models[0]!.loads, [{ node: 2, comp: 0, value: 100 }])
  assert.deepEqual(models[0]!.bucklingCalls, [2])
})

test('求解：buckling 的 spec.referenceCase 指向不存在的工况时显式失败并列出工况', async () => {
  // v4 里参考工况是**屈曲工况自己的 spec.referenceCase**（ADR-0024 §1），
  // 不存在"多工况未指定"这一态（判别联合要求必填）。悬空引用必须显式失败。
  const { module } = makeFakeModule({ buckling: fakeBucklingResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const normalized = bucklingModel()
  const broken = {
    ...normalized,
    cases: normalized.cases!.map((loadCase) =>
      loadCase.type === 'buckling'
        ? { ...loadCase, spec: { ...loadCase.spec, referenceCase: '幽灵工况' } }
        : loadCase,
    ),
  } as unknown as AnalysisModel

  const bucklingCaseName = normalized.cases!.find((loadCase) => loadCase.type === 'buckling')!.name
  await assert.rejects(
    () => solver.solveCase(broken, bucklingCaseName),
    (error: unknown) => {
      const message = String(error)
      assert.match(message, /幽灵工况/)
      assert.match(message, /恒载/)
      return true
    },
  )
})

test('求解：buckling 只施加 spec.referenceCase 那条工况的荷载', async () => {
  const { module, models } = makeFakeModule({ buckling: fakeBucklingResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = bucklingModel()
  const normalized = {
    ...base,
    cases: [
      ...(base.cases ?? []),
      {
        name: '风载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 2, dof: 1, value: 50 }],
      },
    ],
  }
  const model = {
    ...normalized,
    cases: normalized.cases!.map((loadCase) =>
      loadCase.type === 'buckling'
        ? { ...loadCase, spec: { ...loadCase.spec, referenceCase: '风载' } }
        : loadCase,
    ),
  } as unknown as AnalysisModel

  const bucklingCaseName = normalized.cases!.find((loadCase) => loadCase.type === 'buckling')!.name
  await solver.solveCase(model, bucklingCaseName)

  assert.deepEqual(models[0]!.loads, [{ node: 2, comp: 1, value: 50 }])
})

/**
 * 屈曲 + **带自重的参考工况**（复现日志工况「屈曲-恒+活标准」的输入形状）：
 * 参考工况是线性静力 + `gravity`，屈曲工况用 `spec.referenceCase` 引用它。
 *
 * 默认给单元加密度（自重的前提）；`withDensity=false` 用来构造"没有质量"的模型。
 */
function bucklingWithGravity(
  options: {
    readonly gravity?: number
    readonly gravityElements?: readonly number[]
    readonly forces?: readonly { node: number; dof: number; value: number }[]
    readonly withDensity?: boolean
  } = {},
): AnalysisModel {
  const base = columnAlongZ()
  return {
    ...base,
    elements: base.elements.map((element) => ({
      ...element,
      props:
        options.withDensity === false
          ? { ...element.props }
          : { ...element.props, density: 7850 },
    })),
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        ...(options.gravity === undefined ? {} : { gravity: options.gravity }),
        ...(options.gravityElements === undefined
          ? {}
          : { gravityElements: [...options.gravityElements] }),
        ...(options.forces === undefined ? {} : { forces: [...options.forces] }),
      },
      {
        name: '屈曲',
        type: 'buckling',
        spec: { type: 'buckling', numModes: 2, referenceCase: '恒载' },
      },
    ],
  }
}

/** 两个单元的竖向柱（用于验证 `gravityElements` 过滤同时作用于屈曲模型与孪生模型）。 */
function twoElementColumn(): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [0, 0, 2] },
      { id: 3, coords: [0, 0, 4] },
    ],
    elements: [1, 2].map((id) => ({
      id,
      type: 'frame3d' as const,
      nodes: [id, id + 1],
      props: {
        E: 3.0e10,
        b: 0.4,
        h: 0.6,
        bDir: [1, 0, 0],
        hDir: [0, 1, 0],
        density: 7850,
        nu: 0.3,
      },
    })),
    restraints: [{ node: 1, fixed: 0b111111 }],
  }
}

test('求解：buckling 参考工况带 gravity 时把自重折成等效结点力并入参考工况（不丢、不双计）', async () => {
  // 全约束孪生模型的支反力 R = −自重等效结点力（这里给一组可手算的值）。
  const reactions = Float64Array.from([
    0, 0, 1000, 0, 0, 0,
    50, 0, 1000, 0, 0, 0,
  ])
  const { module, models } = makeFakeModule({
    buckling: fakeBucklingResult(),
    // 只有孪生模型会调 solveStaticWithGravity；真实屈曲模型走 solveBuckling。
    linearResult: () => ({ displacements: new Float64Array(12), reactions }),
  })
  const solver = new FemrsSolver({ load: () => module as never })
  // 参考工况：恒载（gravity=1）+ 一个与自重**同一自由度**的结点力（node2/dof0=100），
  // 验证合并而不是覆盖（femrs 的 addLoad 是覆盖语义）。
  const model = bucklingWithGravity({
    gravity: 1,
    forces: [{ node: 2, dof: 0, value: 100 }],
  })

  const outcome = await solver.solveCase(model, '屈曲')
  assert.equal(outcome.kind, 'buckling', '屈曲工况应返回屈曲结果')

  assert.equal(models.length, 2, '屈曲模型 + 自重等效结点力孪生模型')
  // 真实屈曲模型：不调 solveStaticWithGravity（内核 solveBuckling 没有 gravity 参数），
  // 参考工况结点力与自重等效结点力**先合并**再 addLoad。
  assert.equal(models[0]!.gravity, undefined, '屈曲模型不应自己施加重力参数')
  assert.deepEqual(models[0]!.loads, [
    // 100（参考工况 forces）+（−50）（自重等效）= 50：同一 (结点, 自由度) 合并成一条。
    { node: 2, comp: 0, value: 50 },
    { node: 1, comp: 2, value: -1000 },
    { node: 2, comp: 2, value: -1000 },
  ])
  // 孪生模型：全约束 + 只解自重；不得把参考工况荷载再掺进来（否则双计）。
  assert.equal(models[1]!.gravity, 9.80665, 'IR 的 gravity 是系数，要乘重力加速度')
  assert.deepEqual(
    [...models[1]!.fixed.entries()],
    [
      [1, [0, 1, 2, 3, 4, 5]],
      [2, [0, 1, 2, 3, 4, 5]],
    ],
  )
  assert.deepEqual(models[1]!.loads, [], '孪生模型只解自重，不能再加参考工况的结点力')
  assert.deepEqual(models[0]!.bucklingCalls, [2])
})

test('求解：buckling 参考工况不带 gravity 时不做自重折算（保持旧路径）', async () => {
  const { module, models } = makeFakeModule({ buckling: fakeBucklingResult() })
  const solver = new FemrsSolver({ load: () => module as never })

  await solver.solveCase(
    bucklingWithGravity({ forces: [{ node: 2, dof: 2, value: -1000 }] }),
    '屈曲',
  )

  assert.equal(models.length, 1, '没有 gravity 就不应多建孪生模型')
  assert.equal(models[0]!.gravity, undefined)
  assert.deepEqual(models[0]!.loads, [{ node: 2, comp: 2, value: -1000 }])
})

test('求解：buckling 的 gravityElements 过滤同时传给屈曲模型与自重孪生模型', async () => {
  const { module, models } = makeFakeModule({ buckling: fakeBucklingResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = twoElementColumn()
  const model: AnalysisModel = {
    ...base,
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        gravity: 1,
        // 只让单元 1 产生自重：单元 2 的密度必须被置 0（与静力自重同一口径）。
        gravityElements: [1],
      },
      {
        name: '屈曲',
        type: 'buckling',
        spec: { type: 'buckling', numModes: 2, referenceCase: '恒载' },
      },
    ],
  }

  await solver.solveCase(model, '屈曲')

  assert.equal(models.length, 2)
  for (const [index, label] of [
    [0, '屈曲模型'],
    [1, '自重孪生模型'],
  ] as const) {
    assert.equal(models[index]!.frames[0]!.density, 7850, `${label}：列出的单元 1 保留密度`)
    assert.equal(models[index]!.frames[1]!.density, 0, `${label}：未列出的单元 2 密度置 0`)
  }
})

test('求解：buckling 的自重等效结点力提取失败时显式报错，不静默按无自重继续', async () => {
  const { module, models } = makeFakeModule({
    buckling: fakeBucklingResult(),
    gravityError: '内核不支持该单元的自重',
  })
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () => solver.solveCase(bucklingWithGravity({ gravity: 1 }), '屈曲'),
    (error: unknown) => {
      const message = String(error)
      assert.match(message, /恒载/)
      assert.match(message, /gravity=1/)
      assert.match(message, /提取自重等效结点力失败/)
      assert.match(message, /内核不支持该单元的自重/)
      assert.match(message, /不能静默丢弃/)
      return true
    },
  )
  assert.deepEqual(models[0]!.bucklingCalls, [], '提取失败后不应继续解屈曲')
})

test('求解：supportedAnalysisTypes 声明 linear / nonlinear-static / arc-length / p-delta / modal / buckling / time-history / response-spectrum', () => {
  const solver = new FemrsSolver({ load: () => Promise.reject(new Error('不加载')) })
  assert.deepEqual(
    [...solver.supportedAnalysisTypes!],
    [
      'linear',
      'nonlinear-static',
      'arc-length',
      'p-delta',
      'modal',
      'buckling',
      'time-history',
      'response-spectrum',
    ],
  )
})

/* ────────────────────────── 反应谱（T-spectrum） ────────────────────────── */

/**
 * 反应谱的模态结果替身：两阶、质量归一化（Γ=1）、只激励 X 向。
 *
 * 频率 1 / 2 Hz ⇒ 周期 1 / 0.5 s；逐阶累计参与比 0.6 → 1.0（X 向），
 * 因此 `targetMassRatio=0.9` 时自动截断为 2 阶。
 */
function fakeSpectrumModalResult(): FemrsModalResult {
  return {
    frequencies: Float64Array.from([1, 2]),
    eigenvalues: Float64Array.from([1, 2].map((f) => (2 * Math.PI * f) ** 2)),
    modes: [
      new Float64Array([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
      new Float64Array([0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    ],
    iterations: 5,
    converged: true,
    participation: {
      factors: Float64Array.from([1, 0, 0, 1, 0, 0]),
      effectiveMass: Float64Array.from([1, 0, 0, 1, 0, 0]),
      cumulativeRatio: Float64Array.from([1, 0, 0]),
      cumulativeRatios: Float64Array.from([0.6, 0, 0, 1, 0, 0]),
      totalMass: Float64Array.from([2, 0, 0]),
      numModes: 2,
      numDirs: 3,
    },
  }
}

/** 反应谱夹具的默认方向：X 向一条线性加速度谱。 */
const DEFAULT_SPECTRUM_DIRECTION: SpectrumDirectionInput = {
  dir: 0,
  spectrum: {
    points: [
      { period: 0.1, value: 2 },
      { period: 2, value: 0.5 },
    ],
    interpolation: 'linear',
    kind: 'acceleration',
  },
}

/**
 * 反应谱夹具：梁 + 质量密度 + 一条显式声明的反应谱工况。
 *
 * 振型来源用模型里的模态工况（`modalCase: '模态'`）；参数由调用方显式给出，
 * 不做任何缺省猜测（`maxModes` / `targetMassRatio` 缺省时不写进 spec）。
 */
function spectrumModel(
  options: {
    readonly maxModes?: number
    /** 不写 `maxModes`：用于验证缺省时会沿用 `modalCase` 的 `numModes`。 */
    readonly omitMaxModes?: boolean
    readonly targetMassRatio?: number
    readonly directions?: readonly SpectrumDirectionInput[]
  } = {},
): AnalysisModel {
  const base = modalModel()
  const directions = options.directions ?? [DEFAULT_SPECTRUM_DIRECTION]
  const first = directions[0]!
  return {
    ...base,
    cases: [
      ...(base.cases ?? []),
      {
        name: '反应谱',
        type: 'response-spectrum',
        spec: {
          type: 'response-spectrum',
          modalCase: '模态',
          spectrum: {
            kind: 'inline',
            points: first.spectrum.points,
            valueKind: first.spectrum.kind,
            ...(first.spectrum.interpolation === undefined
              ? {}
              : { interpolation: first.spectrum.interpolation }),
          },
          combination: 'srss',
          damping: 0.05,
          // 夹具缺省请求 2 阶（显式值，不是"按参与比自动截断"）；
          // `omitMaxModes` 用来构造"maxModes 缺省"的输入。
          ...(options.omitMaxModes === true ? {} : { maxModes: options.maxModes ?? 2 }),
          ...(options.targetMassRatio === undefined
            ? {}
            : { targetMassRatio: options.targetMassRatio }),
          directions,
        },
      },
    ],
  }
}

/**
 * 解反应谱工况并取出结果。
 *
 * 这些用例钉的是**求解器内部**（先解模态再组合），不走编排层的依赖图；
 * 模态工况仍显式写在模型里、由 `spec.modalCase` 指向（依赖边是真实存在的）。
 */
async function solveSpectrum(
  solver: FemrsSolver,
  model: AnalysisModel,
): Promise<SpectrumOutcome> {
  const outcome = await solver.solveCase(model, '反应谱')
  if (outcome.kind !== 'response-spectrum') {
    throw new Error(`期望 response-spectrum 结果，实际 ${outcome.kind}`)
  }
  return outcome.responseSpectrum
}

test('反应谱：先解模态再组合，cases 为空且不回填 modal', async () => {
  const { module, models } = makeFakeModule({ modal: fakeSpectrumModalResult() })
  const solver = new FemrsSolver({ load: () => module as never })

  const outcome = await solver.solveCase(spectrumModel(), '反应谱')
  assert.equal(outcome.kind, 'response-spectrum', '反应谱工况必须返回 response-spectrum 结果')
  if (outcome.kind !== 'response-spectrum') throw new Error('unreachable')
  const spectrum = outcome.responseSpectrum
  // 请求阶数 = maxModes（v4 的谱输入）。
  assert.deepEqual(models[0]!.modalCalls, [2])
  assert.equal(spectrum.modesUsed, 2, '两阶累计 0.6→1.0，目标 0.9 在第 2 阶达到')
  assert.deepEqual([...spectrum.massRatioByDir], [1, 0, 0])
  assert.equal(spectrum.byDirection.length, 1)
  assert.equal(spectrum.byDirection[0]?.dir, 0)

  // 手算：T=1 s & T=0.5 s 处的线性插值，q = Γ·S_a/ω²。
  const sa1 = 2 + (0.5 - 2) * ((1 - 0.1) / (2 - 0.1))
  const sa2 = 2 + (0.5 - 2) * ((0.5 - 0.1) / (2 - 0.1))
  const q1 = sa1 / (2 * Math.PI) ** 2
  const q2 = sa2 / (2 * Math.PI * 2) ** 2
  const first = spectrum.byDirection[0]!
  assert.ok(Math.abs((first.modalResponses[0] ?? Number.NaN) - q1) < 1e-12)
  assert.ok(Math.abs((first.modalResponses[1] ?? Number.NaN) - q2) < 1e-12)
  assert.ok(Math.abs((spectrum.combined[0] ?? Number.NaN) - q1) < 1e-12, 'DOF0 只被第 1 阶激励')
  assert.ok(Math.abs((spectrum.combined[1] ?? Number.NaN) - q2) < 1e-12, 'DOF1 只被第 2 阶激励')
})

test('反应谱：多方向 1.0X + 0.3Y，合成系数由用户给且与手算一致', async () => {
  // 对称结构的两个模态：第 1 阶只参与 X、第 2 阶只参与 Y（Γ 各自只有一个方向非零）。
  const base = fakeSpectrumModalResult()
  const symmetric: FemrsModalResult = {
    ...base,
    participation: {
      ...base.participation!,
      factors: Float64Array.from([1, 0, 0, 0, 1, 0]),
      effectiveMass: Float64Array.from([1, 0, 0, 0, 1, 0]),
      cumulativeRatio: Float64Array.from([0.95, 1, 0]),
      cumulativeRatios: Float64Array.from([0.95, 0.5, 0, 0.95, 1, 0]),
      totalMass: Float64Array.from([2, 2, 0]),
    },
  }
  const { module } = makeFakeModule({ modal: symmetric })
  const solver = new FemrsSolver({ load: () => module as never })
  const spectrum = {
    points: [
      { period: 0.1, value: 2 },
      { period: 2, value: 0.5 },
    ],
    interpolation: 'linear' as const,
    kind: 'acceleration' as const,
  }

  const outcome = await solveSpectrum(
    solver,
    spectrumModel({
      maxModes: 2,
      directions: [
        { dir: 0, spectrum, factor: 1 },
        { dir: 1, spectrum, factor: 0.3 },
      ],
    }),
  )
  assert.deepEqual(
    outcome.directionalFactors.map((entry) => [entry.dir, entry.factor]),
    [
      [0, 1],
      [1, 0.3],
    ],
    '系数原样回写（平台不内置规范组合）',
  )

  // 手算：T=1 / 0.5 s 的线性插值；X 向只有第 1 阶有 Γ，Y 向只有第 2 阶。
  const sa1 = 2 + (0.5 - 2) * ((1 - 0.1) / (2 - 0.1))
  const sa2 = 2 + (0.5 - 2) * ((0.5 - 0.1) / (2 - 0.1))
  const q1 = sa1 / (2 * Math.PI) ** 2
  const q2 = sa2 / (2 * Math.PI * 2) ** 2
  // DOF0 只在 X 向第 1 阶被激励：1.0×q1；DOF1 只在 Y 向第 2 阶：0.3×q2。
  assert.ok(Math.abs((outcome.combined[0] ?? Number.NaN) - q1) < 1e-12)
  assert.ok(Math.abs((outcome.combined[1] ?? Number.NaN) - 0.3 * q2) < 1e-12)
  // 两方向都有谱，参与比目标 0.9 在 Y 向需要第 2 阶（fake 的 Y 累计是 0 → 1）。
  assert.equal(outcome.modesUsed, 2)
})

test('反应谱：maxModes 决定请求阶数，超过 rank(M) 用 rank 并 warning', async () => {
  const { module, models } = makeFakeModule({ modal: fakeSpectrumModalResult() })
  const solver = new FemrsSolver({ load: () => module as never })

  const spectrum = await solveSpectrum(
    solver,
    spectrumModel({
      maxModes: 10,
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
    }),
  )

  assert.deepEqual(models[0]!.modalCalls, [10], 'maxModes 是请求阶数')
  assert.equal(spectrum.modesUsed, 2, '内核只返回 rank(M)=2 阶')
  assert.ok(
    spectrum.warnings.some((warning) => warning.includes('rank(M)')),
    spectrum.warnings.join(' | '),
  )
})

test('反应谱：maxModes 缺省时请求所引用模态工况的 numModes（不落回 DEFAULT_MODAL_COUNT）', async () => {
  const { module, models } = makeFakeModule({ modal: fakeSpectrumModalResult() })
  const solver = new FemrsSolver({ load: () => module as never })

  await solveSpectrum(solver, spectrumModel({ omitMaxModes: true }))

  assert.deepEqual(
    models[0]!.modalCalls,
    [3],
    'modalModel 的模态工况 numModes=3：maxModes 缺省应请求 3 阶，而不是缺省 10 阶',
  )
})

test('反应谱：旧内核没有 participation 时显式失败（不用 Γ=1 近似）', async () => {
  const legacy = fakeSpectrumModalResult()
  const withoutParticipation: FemrsModalResult = {
    frequencies: legacy.frequencies,
    eigenvalues: legacy.eigenvalues,
    modes: legacy.modes,
    iterations: legacy.iterations,
    converged: true,
  }
  const { module } = makeFakeModule({ modal: withoutParticipation })
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(() => solver.solveCase(spectrumModel(), '反应谱'), /参与系数/)
})


/**
 * 反应谱逐模力夹具：一单元 frame3d（局部 12 元组）、两阶，反力作用于前两个自由度。
 *
 * 端力 / 反力数值选得让两阶都有贡献，便于检查 SRSS 幅值确实来自逐模组合。
 */
function fakeSpectrumModeForces(
  overrides: Partial<FemrsModeForces> = {},
): FemrsModeForces {
  const mode1 = new Float64Array(12)
  mode1[0] = 1
  mode1[1] = 0.5
  mode1[6] = -1
  const mode2 = new Float64Array(12)
  mode2[0] = 2
  mode2[2] = 3
  mode2[6] = 1
  const forces = new Float64Array(24)
  forces.set(mode1, 0)
  forces.set(mode2, 12)
  const reactions = new Float64Array(24)
  reactions[0] = 10
  reactions[1] = 20
  reactions[12] = 5
  reactions[13] = -7
  return {
    included: true,
    elementForcesAvailable: true,
    reactionsAvailable: true,
    elementIds: Uint32Array.from([1]),
    elementForceOffsets: Uint32Array.from([0, 12]),
    modeElementForces: forces,
    modeElementForceOffsets: Uint32Array.from([0, 12, 24]),
    modeReactions: reactions,
    reactionDofs: Uint32Array.from([0, 1]),
    omittedReactionDofs: Uint32Array.from([]),
    omitted: [
      { quantity: 'element-stresses', reason: '壳 / 实体应力不在本轮逐模恢复范围' },
      { quantity: 'von-mises', reason: '等效应力本轮不提供' },
    ],
    ...overrides,
  }
}

test('反应谱：模块有 solveModalWithForces 时用真实逐模端力/反力，SRSS 幅值与手算一致', async () => {
  const modalWithForces: FemrsModalResult = {
    ...fakeSpectrumModalResult(),
    modeForces: fakeSpectrumModeForces(),
  }
  const { module, models } = makeFakeModule({
    modal: fakeSpectrumModalResult(),
    modalWithForces,
  })
  const solver = new FemrsSolver({ load: () => module as never })

  const spectrum = await solveSpectrum(solver, spectrumModel())
  assert.deepEqual(models[0]!.modalWithForcesCalls, [2], '应请求逐模力入口')
  assert.deepEqual(models[0]!.modalCalls, [], '有逐模力入口时不应退回 solveModal')

  const sa1 = 2 + (0.5 - 2) * ((1 - 0.1) / (2 - 0.1))
  const sa2 = 2 + (0.5 - 2) * ((0.5 - 0.1) / (2 - 0.1))
  const q1 = sa1 / (2 * Math.PI) ** 2
  const q2 = sa2 / (2 * Math.PI * 2) ** 2

  const amplitude = spectrum.byDirection[0]!.amplitude
  assert.equal(amplitude.omissions.length, 0, '内核只省略应力类量，不应污染 RSA omissions')
  assert.ok(amplitude.endForces, '应给出端力幅值')
  assert.deepEqual(Array.from(amplitude.endForces!.elementIds), [1])
  assert.deepEqual(Array.from(amplitude.endForces!.offsets), [0, 12])
  assert.deepEqual(amplitude.endForces!.bases, ['local'])
  assert.deepEqual(amplitude.endForces!.types, ['frame3d'])
  const values = amplitude.endForces!.values
  assert.equal(values.length, 12)
  assert.ok(Math.abs(values[0]! - Math.hypot(1 * q1, 2 * q2)) < 1e-12)
  assert.ok(Math.abs(values[1]! - Math.hypot(0.5 * q1, 0)) < 1e-12)
  assert.ok(Math.abs(values[2]! - Math.hypot(0, 3 * q2)) < 1e-12)
  assert.ok(Math.abs(values[6]! - Math.hypot(-1 * q1, 1 * q2)) < 1e-12)
  assert.ok(Array.from(values).some((value) => value !== 0), '真实端力幅值应非零')

  assert.ok(amplitude.reactions, '应给出反力幅值')
  assert.equal(amplitude.reactions!.length, 12)
  assert.ok(Math.abs(amplitude.reactions![0]! - Math.hypot(10 * q1, 5 * q2)) < 1e-12)
  assert.ok(Math.abs(amplitude.reactions![1]! - Math.hypot(20 * q1, 7 * q2)) < 1e-12)
  assert.ok(Array.from(amplitude.reactions!).some((value) => value !== 0))
  assert.deepEqual(Array.from(amplitude.reactionDofs ?? []), [0, 1])

  assert.ok(spectrum.amplitude.endForces, '多方向合成也应给出端力幅值')
  assert.ok(spectrum.amplitude.reactions, '多方向合成也应给出反力幅值')
  assert.equal(spectrum.amplitude.omissions.length, 0)
})

test('反应谱：旧模块没有 solveModalWithForces 时回退 solveModal 并显式省略逐模力', async () => {
  const { module, models } = makeFakeModule({ modal: fakeSpectrumModalResult() })
  const solver = new FemrsSolver({ load: () => module as never })

  const spectrum = await solveSpectrum(solver, spectrumModel())
  assert.deepEqual(models[0]!.modalCalls, [2], '旧产物应回退 solveModal')
  assert.deepEqual(models[0]!.modalWithForcesCalls, [])
  assert.equal(spectrum.modesUsed, 2, '缺逐模力不影响位移幅值组合')

  const amplitude = spectrum.byDirection[0]!.amplitude
  assert.equal(amplitude.endForces, undefined, '缺逐模力不得补空表或零表')
  assert.equal(amplitude.reactions, undefined)
  for (const quantity of ['end-forces', 'reactions'] as const) {
    const omission = amplitude.omissions.find((item) => item.quantity === quantity)
    assert.ok(omission, `应有 ${quantity} 的显式缺项`)
    assert.match(omission.reason, /未提供|未恢复/)
    assert.match(omission.reason, /不按 0 补|不能由位移幅值反推/)
  }
  // 位移幅值仍正常给出（降级只影响逐模力，不让整条 RSA 失败）。
  const sa1 = 2 + (0.5 - 2) * ((1 - 0.1) / (2 - 0.1))
  const q1 = sa1 / (2 * Math.PI) ** 2
  assert.ok(Math.abs(spectrum.combined[0]! - q1) < 1e-12)
})

test('反应谱：modeForces.included=false 同样降级并说明原因，不产生虚假力包络', async () => {
  const legacy: FemrsModalResult = {
    ...fakeSpectrumModalResult(),
    modeForces: {
      included: false,
      elementForcesAvailable: false,
      reactionsAvailable: false,
    },
  }
  const { module } = makeFakeModule({ modal: legacy })
  const solver = new FemrsSolver({ load: () => module as never })

  const spectrum = await solveSpectrum(solver, spectrumModel())
  const amplitude = spectrum.byDirection[0]!.amplitude
  assert.equal(amplitude.endForces, undefined)
  assert.equal(amplitude.reactions, undefined)
  for (const quantity of ['end-forces', 'reactions'] as const) {
    const omission = amplitude.omissions.find((item) => item.quantity === quantity)
    assert.ok(omission)
    assert.match(omission.reason, /included=false/)
  }
})

test('反应谱：内核标记逐模端力/反力不可用时原样透传原因，不补零', async () => {
  const unavailable: FemrsModeForces = {
    included: true,
    elementForcesAvailable: false,
    reactionsAvailable: false,
    omitted: [
      { quantity: 'mode-element-forces', reason: '逐模端力超过单表上限 2000000，整表省略' },
      { quantity: 'mode-reactions', reason: '模型含倾斜纯板/纯膜，本轮不恢复逐模反力' },
    ],
  }
  const modalWithForces: FemrsModalResult = {
    ...fakeSpectrumModalResult(),
    modeForces: unavailable,
  }
  const { module } = makeFakeModule({ modal: fakeSpectrumModalResult(), modalWithForces })
  const solver = new FemrsSolver({ load: () => module as never })

  const spectrum = await solveSpectrum(solver, spectrumModel())
  const amplitude = spectrum.byDirection[0]!.amplitude
  assert.equal(amplitude.endForces, undefined)
  assert.equal(amplitude.reactions, undefined)
  const reasons = amplitude.omissions.map((item) => `${item.quantity}:${item.reason}`).join(' | ')
  assert.match(reasons, /end-forces:逐模端力超过单表上限/)
  assert.match(reasons, /reactions:模型含倾斜纯板/)
})

test('反应谱：逐模端力单元顺序 / 模态偏移错位时显式失败', async () => {
  const badOrder: FemrsModalResult = {
    ...fakeSpectrumModalResult(),
    modeForces: fakeSpectrumModeForces({ elementIds: Uint32Array.from([2]) }),
  }
  const first = makeFakeModule({ modal: fakeSpectrumModalResult(), modalWithForces: badOrder })
  const firstSolver = new FemrsSolver({ load: () => first.module as never })
  await assert.rejects(
    () => firstSolver.solveCase(spectrumModel(), '反应谱'),
    /单元顺序不一致/,
  )

  const badOffsets: FemrsModalResult = {
    ...fakeSpectrumModalResult(),
    modeForces: fakeSpectrumModeForces({
      modeElementForceOffsets: Uint32Array.from([0, 12]),
    }),
  }
  const second = makeFakeModule({ modal: fakeSpectrumModalResult(), modalWithForces: badOffsets })
  const secondSolver = new FemrsSolver({ load: () => second.module as never })
  await assert.rejects(
    () => secondSolver.solveCase(spectrumModel(), '反应谱'),
    /modeElementForceOffsets/,
  )
})

test('反应谱：原生 meta.elementTypes / elementBases 与模型派生口径不一致时显式失败', async () => {
  const badMeta: FemrsModalResult = {
    ...fakeSpectrumModalResult(),
    modeForces: fakeSpectrumModeForces({
      elementTypes: ['shell4'],
      elementBases: ['global'],
    }),
  }
  const { module } = makeFakeModule({
    modal: fakeSpectrumModalResult(),
    modalWithForces: badMeta,
  })
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    () => solver.solveCase(spectrumModel(), '反应谱'),
    /elementTypes\[0\]=shell4/,
  )
})

test('模态：普通 modal 分析仍走 solveModal（不请求逐模力），旧行为不变', async () => {
  const { module, models } = makeFakeModule({
    modal: fakeModalResult(),
    modalWithForces: { ...fakeModalResult(), modeForces: fakeSpectrumModeForces() },
  })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(modalModel()).then(toLegacyResult)
  assert.deepEqual(models[0]!.modalCalls, [3], '普通模态仍走 solveModal')
  assert.deepEqual(models[0]!.modalWithForcesCalls, [], '普通模态不请求逐模力')
  // B-06：没有显式模态参数时，绝不能改走携带参数的新入口——默认调用逐位不变。
  assert.deepEqual(models[0]!.modalWithOptionsCalls, [])
  assert.deepEqual(models[0]!.modalWithForcesWithOptionsCalls, [])
  assert.ok(result.modal)
})

test('反应谱：模态的 massParticipation 由参与系数归一化得到', async () => {
  const { module } = makeFakeModule({ modal: fakeSpectrumModalResult() })
  const solver = new FemrsSolver({ load: () => module as never })

  const result = await solver.solve(modalModel()).then(toLegacyResult)
  const participation = result.modal?.participation
  assert.ok(participation, '模态结果必须带参与系数')
  assert.deepEqual([...participation.factors], [1, 0, 0, 1, 0, 0])
  assert.deepEqual([...participation.cumulativeRatios], [0.6, 0, 0, 1, 0, 0])
  const x = result.modal?.massParticipation?.find((entry) => entry.direction === 0)
  assert.deepEqual(x?.ratios, [0.5, 0.5], 'm_eff / totalMass = 1/2')
  const y = result.modal?.massParticipation?.find((entry) => entry.direction === 1)
  assert.deepEqual(y?.ratios, [0, 0], 'Y 向没有质量参与')
})

/* ────────────────────────── B-06 模态结果复用 ────────────────────────── */

function modeVector12(entries: readonly (readonly [number, number])[]): Float64Array {
  const values = new Float64Array(12)
  for (const [index, value] of entries) values[index] = value
  return values
}

function threeDirectionModeForces(): FemrsModeForces {
  const perMode = [
    modeVector12([[0, 1], [1, 0.5], [6, -1]]),
    modeVector12([[0, 2], [2, 3], [6, 1]]),
    modeVector12([[0, 0.5], [1, -1], [6, 2]]),
  ]
  const modeElementForces = new Float64Array(36)
  for (let mode = 0; mode < perMode.length; mode += 1) {
    modeElementForces.set(perMode[mode]!, mode * 12)
  }
  const modeReactions = new Float64Array(36)
  for (let mode = 0; mode < 3; mode += 1) {
    modeReactions[mode * 12 + mode] = 10 + mode
  }
  return {
    included: true,
    elementForcesAvailable: true,
    reactionsAvailable: true,
    elementIds: Uint32Array.from([1]),
    elementForceOffsets: Uint32Array.from([0, 12]),
    modeElementForces,
    modeElementForceOffsets: Uint32Array.from([0, 12, 24, 36]),
    modeReactions,
    reactionDofs: Uint32Array.from([0, 1, 2]),
    omittedReactionDofs: Uint32Array.from([]),
    omitted: [],
    numModes: 3,
  }
}

/**
 * 三个方向各有一阶参与的模态夹具：第 1/2/3 阶分别只在 X/Y/Z 方向有 Γ=1。
 *
 * 这样三个 RSA 工况各自应只在自己的方向上产生位移幅值，便于验证复用的
 * 模态结果仍按方向正确组合。
 */
function threeDirectionModalResult(includeModeForces = true): FemrsModalResult {
  const modeX = modeVector12([[0, 1]])
  const modeY = modeVector12([[1, 1]])
  const modeZ = modeVector12([[2, 1]])
  const base: FemrsModalResult = {
    frequencies: Float64Array.from([1, 2, 3]),
    eigenvalues: Float64Array.from(
      [1, 2, 3].map((frequency) => (2 * Math.PI * frequency) ** 2),
    ),
    modes: [modeX, modeY, modeZ],
    iterations: 4,
    converged: true,
    participation: {
      factors: Float64Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1]),
      effectiveMass: Float64Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1]),
      cumulativeRatio: Float64Array.from([1, 1, 1]),
      cumulativeRatios: Float64Array.from([1, 0, 0, 1, 1, 0, 1, 1, 1]),
      totalMass: Float64Array.from([1, 1, 1]),
      numModes: 3,
      numDirs: 3,
    },
  }
  return includeModeForces ? { ...base, modeForces: threeDirectionModeForces() } : base
}

interface SpectrumCaseEntry {
  readonly name: string
  readonly dir: 0 | 1 | 2
  readonly maxModes: number
  readonly massSource?: AnalysisCase['massSource']
}

function multiSpectrumModel(options: {
  readonly modalNumModes: number
  readonly cases: readonly SpectrumCaseEntry[]
  /** 显式模态收敛参数（B-06）；只写实际给出的字段。 */
  readonly modalSolverOptions?: {
    readonly tolerance?: number
    readonly maxIter?: number
    readonly subspaceExtra?: number
  }
}): AnalysisModel {
  const base = modalModel()
  const modalCase: AnalysisCase = {
    name: '模态',
    type: 'modal',
    spec: {
      type: 'modal',
      numModes: options.modalNumModes,
      massSource: 'dead',
      method: 'eigen',
      ...(options.modalSolverOptions ?? {}),
    },
  }
  const directionSpectrum = {
    points: DEFAULT_SPECTRUM_DIRECTION.spectrum.points,
    interpolation: 'linear' as const,
    kind: 'acceleration' as const,
  }
  return {
    ...base,
    cases: [
      modalCase,
      ...options.cases.map(
        (entry): AnalysisCase => ({
          name: entry.name,
          type: 'response-spectrum',
          spec: {
            type: 'response-spectrum',
            modalCase: '模态',
            spectrum: {
              kind: 'inline',
              points: DEFAULT_SPECTRUM_DIRECTION.spectrum.points,
              interpolation: 'linear',
              valueKind: 'acceleration',
            },
            combination: 'srss',
            damping: 0.05,
            maxModes: entry.maxModes,
            directions: [{ dir: entry.dir, spectrum: directionSpectrum, factor: 1 }],
          },
          ...(entry.massSource === undefined ? {} : { massSource: entry.massSource }),
        }),
      ),
    ],
  }
}

function threeDirectionExpectedQ(direction: 0 | 1 | 2): number {
  const frequency = direction + 1
  const period = 1 / frequency
  const sa = 2 + (0.5 - 2) * ((period - 0.1) / (2 - 0.1))
  return sa / (2 * Math.PI * frequency) ** 2
}

function assertDirectionResults(
  result: SolveResult,
  entries: readonly SpectrumCaseEntry[],
): void {
  for (const entry of entries) {
    const outcome = result.cases[entry.name]
    assert.equal(outcome?.kind, 'response-spectrum', `工况 ${entry.name} 应返回反应谱结果`)
    if (outcome?.kind !== 'response-spectrum') continue
    const spectrum = outcome.responseSpectrum
    assert.equal(spectrum.byDirection.length, 1)
    assert.equal(spectrum.byDirection[0]?.dir, entry.dir)
    const expected = threeDirectionExpectedQ(entry.dir)
    assert.ok(
      Math.abs((spectrum.combined[entry.dir] ?? Number.NaN) - expected) < 1e-12,
      `工况 ${entry.name} 方向 ${entry.dir} 的位移幅值应来自同一份模态结果`,
    )
  }
}

const threeDirectionCases: readonly SpectrumCaseEntry[] = [
  { name: 'RS-X', dir: 0, maxModes: 3 },
  { name: 'RS-Y', dir: 1, maxModes: 3 },
  { name: 'RS-Z', dir: 2, maxModes: 3 },
]

test('B-06 模态复用：模态工况 + 3 个同阶 RSA 只调 1 次内核 modal，结果与手算一致', async () => {
  const { module, models } = makeFakeModule({
    modalWithForces: threeDirectionModalResult(),
  })
  const solver = new FemrsSolver({ load: () => module as never })
  const model = multiSpectrumModel({
    modalNumModes: 3,
    cases: threeDirectionCases,
  })

  const result = await solver.solve(model)
  assert.equal(models.length, 1, '模态工况的结果被 3 个 RSA 复用，不再重建模型 / 调用内核')
  assert.deepEqual(models[0]!.modalCalls, [], '有逐模力入口时不应退回 solveModal')
  assert.deepEqual(models[0]!.modalWithForcesCalls, [3], '整次求解只解 1 次模态（带逐模力）')
  assertDirectionResults(result, threeDirectionCases)

  // 缓存是"一次顶层求解内"的：第二次 solve 不能复用上一次的结果。
  const replay = await solver.solve(model)
  assert.equal(models.length, 2, '缓存不得跨 solve() 调用残留')
  assert.deepEqual(models[1]!.modalWithForcesCalls, [3])
  assertDirectionResults(replay, threeDirectionCases)
})

test('B-06 模态复用：模态工况阶数不同不复用，3 个同阶 RSA 之间复用', async () => {
  const modalResult = threeDirectionModalResult()
  const { module, models } = makeFakeModule({
    modal: modalResult,
    modalWithForces: modalResult,
  })
  const solver = new FemrsSolver({ load: () => module as never })
  const model = multiSpectrumModel({
    modalNumModes: 5,
    cases: threeDirectionCases,
  })

  const result = await solver.solve(model)
  assert.equal(models.length, 2, '模态工况（5 阶）与 RSA（3 阶）之间不得复用')
  assert.deepEqual(models[0]!.modalCalls, [5], '阶数不同的模态工况保持普通 solveModal')
  assert.deepEqual(models[0]!.modalWithForcesCalls, [])
  assert.deepEqual(models[1]!.modalCalls, [])
  assert.deepEqual(models[1]!.modalWithForcesCalls, [3], '3 个同阶 RSA 共用 1 次带力模态')
  assertDirectionResults(result, threeDirectionCases)
})

test('B-06 模态复用：未收敛状态随缓存保留，每个复用它的 RSA 都给出未收敛 warning', async () => {
  const modalResult: FemrsModalResult = {
    ...threeDirectionModalResult(),
    converged: false,
  }
  const { module, models } = makeFakeModule({ modalWithForces: modalResult })
  const solver = new FemrsSolver({ load: () => module as never })
  const entries = threeDirectionCases.slice(0, 2)
  const model = multiSpectrumModel({ modalNumModes: 3, cases: entries })

  const result = await solver.solve(model)
  assert.equal(models.length, 1)
  assert.deepEqual(models[0]!.modalWithForcesCalls, [3])
  for (const entry of entries) {
    const outcome = result.cases[entry.name]
    assert.equal(outcome?.kind, 'response-spectrum')
    if (outcome?.kind !== 'response-spectrum') continue
    assert.ok(
      outcome.responseSpectrum.warnings.some((warning) => warning.includes('未收敛')),
      `工况 ${entry.name} 必须如实继承缓存的 converged=false`,
    )
  }
})

test('B-06 模态复用：有效质量源不同不复用，相同质量源仍复用', async () => {
  const addedMass: AnalysisCase['massSource'] = {
    selfWeight: false,
    nodalMasses: [{ node: 1, values: [1, 0, 0, 0, 0, 0] }],
  }
  const { module, models } = makeFakeModule({
    modalWithForces: threeDirectionModalResult(),
  })
  const solver = new FemrsSolver({ load: () => module as never })
  const entries: readonly SpectrumCaseEntry[] = [
    { name: 'RS-X', dir: 0, maxModes: 3 },
    { name: 'RS-Y-mass', dir: 1, maxModes: 3, massSource: addedMass },
    { name: 'RS-Z-mass', dir: 2, maxModes: 3, massSource: addedMass },
  ]
  const model = multiSpectrumModel({ modalNumModes: 3, cases: entries })

  const result = await solver.solve(model)
  // 模态工况与 RS-X 同源 → 带力模态可复用；RS-Y-mass 换了有效质量源必须
  // 重新装配 / 求模态；RS-Z-mass 与 RS-Y-mass 同源 → 再复用一次。
  assert.equal(models.length, 2)
  assert.deepEqual(models[0]!.modalWithForcesCalls, [3])
  assert.deepEqual(models[1]!.modalWithForcesCalls, [3])
  assertDirectionResults(result, entries)
})

test('B-06 模态复用：旧内核无逐模力结果不被缓存，omissions 语义保持不变', async () => {
  const { module, models } = makeFakeModule({
    modal: threeDirectionModalResult(false),
  })
  const solver = new FemrsSolver({ load: () => module as never })
  const model = multiSpectrumModel({
    modalNumModes: 3,
    cases: threeDirectionCases,
  })

  const result = await solver.solve(model)
  assert.equal(models.length, 4, '无逐模力的回退结果不能冒充带力结果复用')
  for (const modelRun of models) {
    assert.deepEqual(modelRun.modalCalls, [3])
    assert.deepEqual(modelRun.modalWithForcesCalls, [])
  }
  for (const entry of threeDirectionCases) {
    const outcome = result.cases[entry.name]
    assert.equal(outcome?.kind, 'response-spectrum')
    if (outcome?.kind !== 'response-spectrum') continue
    const amplitude = outcome.responseSpectrum.byDirection[0]?.amplitude
    assert.equal(amplitude?.endForces, undefined, '缺逐模力不得补空表或零表')
    assert.equal(amplitude?.reactions, undefined)
    for (const quantity of ['end-forces', 'reactions'] as const) {
      const omission = amplitude?.omissions.find((item) => item.quantity === quantity)
      assert.ok(omission, `工况 ${entry.name} 应有 ${quantity} 显式缺项`)
    }
  }
})

test('B-06 模态复用：只解模态且模型存在同阶 RSA 时，模态仍不请求逐模力', async () => {
  const { module, models } = makeFakeModule({
    modal: threeDirectionModalResult(false),
    modalWithForces: threeDirectionModalResult(),
  })
  const solver = new FemrsSolver({ load: () => module as never })
  const model = multiSpectrumModel({
    modalNumModes: 3,
    cases: threeDirectionCases,
  })

  const result = await solver.solve(model, { caseName: '模态' })
  assert.deepEqual(Object.keys(result.cases), ['模态'])
  assert.equal(models.length, 1)
  assert.deepEqual(models[0]!.modalCalls, [3], '只求模态时不应为同阶 RSA 预支逐模力')
  assert.deepEqual(models[0]!.modalWithForcesCalls, [])
})

test('B-06 模态复用：只解 RSA 时依赖闭包含模态工况，仍只调用 1 次带力 modal', async () => {
  const { module, models } = makeFakeModule({
    modal: threeDirectionModalResult(false),
    modalWithForces: threeDirectionModalResult(),
  })
  const solver = new FemrsSolver({ load: () => module as never })
  const model = multiSpectrumModel({
    modalNumModes: 3,
    cases: threeDirectionCases,
  })

  const result = await solver.solve(model, { caseName: 'RS-X' })
  assert.equal(result.cases['RS-X']?.kind, 'response-spectrum')
  assert.equal(models.length, 1, '闭合里的模态工况应带逐模力，供 RS-X 复用')
  assert.deepEqual(models[0]!.modalCalls, [])
  assert.deepEqual(models[0]!.modalWithForcesCalls, [3])
})

test('B-06 模态参数：模态工况与复用它的 RSA 使用同一组显式参数（参数确实到达内核调用）', async () => {
  const params = { tolerance: 1e-8, maxIter: 150, subspaceExtra: 20 }
  const { module, models } = makeFakeModule({
    modal: threeDirectionModalResult(false),
    modalWithForces: threeDirectionModalResult(),
  })
  const solver = new FemrsSolver({ load: () => module as never })
  const model = multiSpectrumModel({
    modalNumModes: 3,
    cases: threeDirectionCases,
    modalSolverOptions: params,
  })

  const result = await solver.solve(model)
  assert.equal(models.length, 1, '模态工况的带力结果被 3 个 RSA 复用，只解 1 次模态')
  assert.deepEqual(
    models[0]!.modalWithForcesWithOptionsCalls,
    [{ numModes: 3, ...params }],
    '模态工况（seed）必须经可配置入口、带完整参数求解',
  )
  assert.deepEqual(models[0]!.modalWithForcesCalls, [], '不得退回忽略参数的 solveModalWithForces')
  assert.deepEqual(models[0]!.modalCalls, [], '不得退回忽略参数的 solveModal')
  assertDirectionResults(result, threeDirectionCases)
})

test('B-06 模态参数：续算型 RSA 自行求模态时也继承同一组参数，参数不同不复用缓存', async () => {
  // 两个模态工况（阶数与容差都不同）+ 两条各自引用它们的 RSA：
  // 两条 RSA 的请求阶数（3）都不同于所引用模态工况（5 / 6），因此都必须
  // 自行内部求模态；此时缓存键若不包含容差，第二条 RSA 会错误复用第一条的
  // 模态结果，装配次数会少 1 次。
  const base = multiSpectrumModel({
    modalNumModes: 5,
    cases: [{ name: 'RS-A', dir: 0, maxModes: 3 }],
    modalSolverOptions: { tolerance: 1e-8 },
  })
  const rsaA = (base.cases ?? []).find((loadCase) => loadCase.name === 'RS-A')
  if (rsaA === undefined) throw new Error('夹具缺少 RS-A')
  const rsaSpec = rsaA.spec
  if (rsaSpec.type !== 'response-spectrum') throw new Error('夹具 RS-A 不是反应谱')
  const firstDirection = rsaSpec.directions?.[0]
  if (firstDirection === undefined) throw new Error('夹具 RS-A 缺少方向')
  const cases: AnalysisCase[] = [
    ...(base.cases ?? []),
    {
      name: '模态B',
      type: 'modal',
      spec: {
        type: 'modal',
        numModes: 6,
        massSource: 'dead',
        method: 'eigen',
        tolerance: 1e-6,
      },
    },
    {
      name: 'RS-B',
      type: 'response-spectrum',
      spec: {
        ...rsaSpec,
        modalCase: '模态B',
        maxModes: 3,
        directions: [{ ...firstDirection, dir: 1 }],
      },
    },
  ]
  const { module, models } = makeFakeModule({
    modal: threeDirectionModalResult(false),
    modalWithForces: threeDirectionModalResult(),
  })
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve({ ...base, cases })

  assert.equal(models.length, 4, '两个模态工况 + 两条 RSA 各自内部求模态，各建 1 次模型')
  const optionCalls = models.flatMap((modelRun) => modelRun.modalWithOptionsCalls)
  assert.deepEqual(
    optionCalls.map((call) => ({ numModes: call.numModes, tolerance: call.tolerance })).sort(
      (left, right) => left.numModes - right.numModes,
    ),
    [
      { numModes: 5, tolerance: 1e-8 },
      { numModes: 6, tolerance: 1e-6 },
    ],
    '两个模态工况各自带着自己的容差走可配置入口',
  )
  const rsaInternalCalls = models.flatMap(
    (modelRun) => modelRun.modalWithForcesWithOptionsCalls,
  )
  assert.deepEqual(
    rsaInternalCalls
      .map((call) => ({ numModes: call.numModes, tolerance: call.tolerance }))
      .sort((left, right) => left.tolerance - right.tolerance),
    [
      { numModes: 3, tolerance: 1e-8 },
      { numModes: 3, tolerance: 1e-6 },
    ],
    '两条 RSA 的内部模态求解分别继承所引用模态工况的参数，且不互相复用',
  )
})

test('B-06 模态参数：旧 WASM 缺可配置入口时显式失败（不静默忽略参数）', async () => {
  const { module } = makeFakeModule({
    modal: threeDirectionModalResult(false),
    modalWithForces: threeDirectionModalResult(),
    withModalOptions: false,
  })
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () => solver.solve(modalModelWithSolverOptions({ tolerance: 1e-8 })),
    /不支持模态求解参数（tolerance）.*solveModalWithOptions/s,
  )
  await assert.rejects(
    () => solver.solveCase(spectrumModelWithSolverOptions({ tolerance: 1e-8 }), '反应谱'),
    /不支持模态求解参数（tolerance）.*solveModalWithForcesWithOptions/s,
  )
})

test('模态 seed 依赖闭包：同一工况的多条依赖边（continuesFrom + modalCase）都保留', () => {
  const base = multiSpectrumModel({
    modalNumModes: 3,
    cases: threeDirectionCases,
  })
  const cases: AnalysisCase[] = (base.cases ?? []).map((loadCase) =>
    loadCase.name === 'RS-X'
      ? { ...loadCase, continuesFrom: 'RS-Y' }
      : loadCase,
  )
  const closure = caseDependencyClosureOf({ ...base, cases }, ['RS-X'])
  assert.deepEqual(
    [...closure].sort(),
    ['RS-X', 'RS-Y', '模态'].sort(),
    'RS-X 同时有 continuesFrom:RS-Y 与 modalCase:模态，两条边都必须进入闭包',
  )
})

test('并发：同一 solver 实例的 solve() 尚未结束时再次调用给出可操作错误', async () => {
  let failGate: ((reason: Error) => void) | undefined
  const gate = new Promise<FemrsBackendInfo>((_resolve, reject) => {
    failGate = reject
  })
  const backend: FemrsBackend = {
    kind: 'wasm',
    ensureReady: () => gate,
    createModel: () => {
      throw new Error('并发用例结束：不需要真正建模')
    },
    solve: () => {
      throw new Error('并发用例结束：不需要真正求解')
    },
  }
  const solver = new FemrsSolver({ backends: [backend], backendPolicy: 'wasm' })
  const first = solver.solve(beamAlongX())
  await assert.rejects(
    () => solver.solve(beamAlongX()),
    /不支持并发 solve\(\)/,
    '进行中的 solve() 必须显式拒绝并发调用，而不是共享实例级模态缓存 / 后端状态',
  )
  failGate?.(new Error('并发用例结束'))
  await assert.rejects(first, /并发用例结束/)
})

/* ────────────────────────── 时程分析（T-timehistory） ────────────────────────── */

/** 时程夹具：梁 + 质量密度 + 三条时间序列荷载（const / linear / trig）。 */
function timeHistoryModel(overrides: Partial<AnalysisModel> = {}): AnalysisModel {
  const base = beamAlongX()
  return {
    ...base,
    elements: base.elements.map((element) => ({
      ...element,
      props: { ...element.props, density: 7850, material: '钢' },
    })),
    cases: [
      {
        name: '地震',
        type: 'time-history',
        spec: {
          type: 'time-history',
          linearity: 'linear',
          method: 'direct',
          dt: 0.01,
          steps: 2,
          rayleigh: [0.5, 0.001],
        },
        timeSeries: [
          { node: 2, dof: 2, kind: 'const', a: -1000 },
          { node: 2, dof: 2, kind: 'linear', a: 0, b: 100 },
          { node: 2, dof: 2, kind: 'trig', a: 500, b: 0.5, c: 0.25 },
        ],
      },
    ],
    ...overrides,
  }
}

/** 3 步（steps = 2）× 12 自由度的替身瞬态结果；峰值刻意给成可手工核对的值。 */
function fakeTransient(): FemrsTransientResult {
  const row = (values: Readonly<Record<number, number>>): Float64Array => {
    const array = new Float64Array(12)
    for (const [index, value] of Object.entries(values)) array[Number(index)] = value
    return array
  }
  return {
    time: Float64Array.from([0, 0.01, 0.02]),
    displacements: [row({}), row({ 2: -0.003, 8: 0.002 }), row({ 2: 0.001, 8: -0.005 })],
    velocities: [row({}), row({ 8: 0.1 }), row({ 8: -0.2 })],
    accelerations: [row({}), row({}), row({ 8: -1 })],
    energy: Float64Array.from([0, 1, 2]),
  }
}

test('求解：time-history 分派到 solveTransient，cases 为空，参数与结果如实搬出', async () => {
  const { module, models } = makeFakeModule({ transient: fakeTransient() })
  const solver = new FemrsSolver({ load: () => module as never })

  const result = await solver.solve(timeHistoryModel()).then(toLegacyResult)

  assert.deepEqual(Object.keys(result.cases), [], '时程不按工况出结果')
  assert.equal(result.modal, undefined)
  assert.equal(result.buckling, undefined)
  const timeHistory = result.timeHistory
  assert.ok(timeHistory, '必须返回 timeHistory')

  assert.equal(timeHistory.dt, 0.01)
  assert.equal(timeHistory.steps, 2)
  assert.deepEqual([...timeHistory.times], [0, 0.01, 0.02])
  assert.equal(timeHistory.displacements.length, 3, '历史长度 = steps + 1')
  assert.equal(timeHistory.displacements[2]!.length, 12, '每步长度 = 总自由度数')
  assert.equal(timeHistory.velocities?.length, 3)
  assert.equal(timeHistory.accelerations?.length, 3)
  assert.equal(
    timeHistory.energy,
    undefined,
    '内核只导出总能量、不拆分动能/应变能/耗散 → 不提供，而不是编一个拆分',
  )

  // IR 的时间序列 → addPattern（b/c 按语义补缺省：linear 斜率 0、trig 相位 0）。
  assert.deepEqual(models[0]!.patterns, [
    { node: 2, comp: 2, kind: 'const', a: -1000, b: 0, c: 0 },
    { node: 2, comp: 2, kind: 'linear', a: 0, b: 100, c: 0 },
    { node: 2, comp: 2, kind: 'trig', a: 500, b: 0.5, c: 0.25 },
  ])
  // dt / steps / Rayleigh 原样传给内核。
  assert.deepEqual(models[0]!.transientCalls, [
    { dt: 0.01, steps: 2, rayleighMass: 0.5, rayleighStiffness: 0.001 },
  ])
  // 时程不做静力求解：不调 solveStatic，也不施加结点静力荷载 / 单元 udl。
  assert.equal(models[0]!.gravity, undefined)
  assert.deepEqual(models[0]!.loads, [])
  assert.equal(models[0]!.frames[0]!.udlY, undefined)
  assert.equal(models[0]!.frames[0]!.udlZ, undefined)
})

test('求解：peak 逐自由度取绝对值最大，保留带符号值与出现时刻（与手工扫历史一致）', async () => {
  const { module } = makeFakeModule({ transient: fakeTransient() })
  const solver = new FemrsSolver({ load: () => module as never })
  const timeHistory = (await solver.solve(timeHistoryModel()).then(toLegacyResult)).timeHistory!

  assert.equal(timeHistory.peak.length, 12, '每个自由度一条峰值（含被约束的 0）')
  assert.deepEqual(timeHistory.peak[2], { dof: 2, value: -0.003, time: 0.01 })
  assert.deepEqual(timeHistory.peak[8], { dof: 8, value: -0.005, time: 0.02 })
  assert.deepEqual(timeHistory.peak[0], { dof: 0, value: 0, time: 0 })

  // 手工按同一定义重扫：绝对值最大；并列时保留先出现的那一步。
  const expected: { dof: number; value: number; time: number }[] = []
  for (let dof = 0; dof < 12; dof++) {
    let best = { dof, value: 0, time: timeHistory.times[0] ?? 0 }
    for (let step = 0; step < timeHistory.displacements.length; step++) {
      const value = timeHistory.displacements[step]![dof]!
      if (Math.abs(value) > Math.abs(best.value)) {
        best = { dof, value, time: timeHistory.times[step] ?? 0 }
      }
    }
    expected.push(best)
  }
  assert.deepEqual(timeHistory.peak, expected)
})

test('求解：表格时程荷载走 addPatternTable（times/values 按值传出），不调 addPattern', async () => {
  const { module, models } = makeFakeModule({ transient: fakeTransient() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = timeHistoryModel()
  await solver.solve({
    ...base,
    cases: [
      {
        name: '地震',
        type: 'time-history',
        spec: {
          type: 'time-history',
          linearity: 'linear',
          method: 'direct',
          dt: 0.01,
          steps: 2,
        },
        timeSeries: [
          {
            node: 2,
            dof: 2,
            kind: 'table',
            points: [
              { t: 0, a: 0 },
              { t: 0.01, a: 100 },
              { t: 0.02, a: -100 },
            ],
          },
        ],
      },
    ],
  })
  assert.deepEqual(models[0]!.patternTables, [
    { node: 2, comp: 2, times: [0, 0.01, 0.02], values: [0, 100, -100] },
  ])
  assert.deepEqual(models[0]!.patterns, [], '表格波形不应再走闭式 addPattern')
})

test('求解：地面运动方向 UX/UY/UZ → comp 0/1/2，结果里带 groundMotion 字段', async () => {
  for (const [dof, comp] of [
    ['UX', 0],
    ['UY', 1],
    ['UZ', 2],
  ] as const) {
    const { module, models } = makeFakeModule({ transient: fakeTransient() })
    const solver = new FemrsSolver({ load: () => module as never })
    const base = timeHistoryModel()
    const result = await solver.solve({
      ...base,
      cases: [
        {
          name: '地震',
          type: 'time-history',
          spec: {
            type: 'time-history',
            linearity: 'linear',
            method: 'direct',
            dt: 0.01,
            steps: 2,
          },
          timeSeries: [{ node: 2, dof: 2, kind: 'const', a: -1000 }],
          groundMotion: { dof, kind: 'trig', a: 1, b: 0.4 },
        },
      ],
    }).then(toLegacyResult)
    assert.deepEqual(
      models[0]!.groundMotions,
      [{ comp, kind: 'trig', a: 1, b: 0.4, c: 0 }],
      `dof=${dof} 必须映射到 comp=${comp}`,
    )
    assert.deepEqual(
      models[0]!.groundMotionTables,
      [],
      '闭式地面运动不应调 setGroundMotionTable',
    )
    assert.deepEqual(result.timeHistory?.groundMotion, { dof, kind: 'trig' })
  }
})

test('求解：表格地面运动走 setGroundMotionTable，结果 groundMotion 带 pointCount', async () => {
  const { module, models } = makeFakeModule({ transient: fakeTransient() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = timeHistoryModel()
  const result = await solver.solve({
    ...base,
    cases: [
      {
        name: '地震',
        type: 'time-history',
        spec: {
          type: 'time-history',
          linearity: 'linear',
          method: 'direct',
          dt: 0.01,
          steps: 2,
        },
        groundMotion: {
          dof: 'UZ',
          kind: 'table',
          points: [
            { t: 0, a: 0 },
            { t: 0.5, a: 1 },
            { t: 1, a: 0 },
          ],
        },
      },
    ],
  }).then(toLegacyResult)
  assert.deepEqual(models[0]!.groundMotionTables, [
    { comp: 2, times: [0, 0.5, 1], values: [0, 1, 0] },
  ])
  assert.deepEqual(models[0]!.groundMotions, [], '表格地面运动不应调 setGroundMotion')
  // 只有地面运动、没有结点力时程：依然是合法的时程工况（不报"没有外载"）。
  assert.deepEqual(models[0]!.patterns, [])
  assert.equal(models[0]!.transientCalls.length, 1)
  assert.deepEqual(result.timeHistory?.groundMotion, {
    dof: 'UZ',
    kind: 'table',
    pointCount: 3,
  })
})

test('求解：内核的地面运动错误原文透传（不改写 [INVALID_MODEL] 文本）', async () => {
  const kernelMessage = '[INVALID_MODEL] 地面运动：模型没有质量（材料密度缺失），无法形成 -M·r·a_g'
  const { module } = makeFakeModule({
    transient: fakeTransient(),
    groundMotionError: kernelMessage,
  })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = timeHistoryModel()
  await assert.rejects(
    () =>
      solver.solve({
        ...base,
        cases: [
          {
            name: '地震',
            type: 'time-history',
            spec: { type: 'time-history', linearity: 'linear', method: 'direct', dt: 0.01, steps: 2 },
            groundMotion: { dof: 'UX', kind: 'const', a: 1 },
          },
        ],
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.equal(error.message, kernelMessage, '内核错误必须逐字透传，不能被改写成通用文案')
      return true
    },
  )
})

test('求解：没有地面运动 → 不调用任何地面运动入口（既有行为逐位不变）', async () => {
  const { module, models } = makeFakeModule({ transient: fakeTransient() })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(timeHistoryModel()).then(toLegacyResult)
  assert.deepEqual(models[0]!.patterns.length, 3, '原有三条时程荷载照常施加')
  assert.deepEqual(models[0]!.groundMotions, [])
  assert.deepEqual(models[0]!.groundMotionTables, [])
  assert.equal(result.timeHistory?.groundMotion, undefined, '缺省 ≠ 参与了但为 0')
})

test('求解：time-history 缺 density 显式失败（说明哪个材料没有密度）', async () => {
  const { module } = makeFakeModule({ transient: fakeTransient() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = timeHistoryModel()
  const noDensity: AnalysisModel = {
    ...base,
    elements: base.elements.map((element) => {
      const { density: _density, ...props } = element.props ?? {}
      return { ...element, props }
    }),
  }

  await assert.rejects(
    () => solver.solve(noDensity).then(toLegacyResult),
    /时程分析需要质量/,
  )
})

test('求解：多条时程工况各自独立求解（v4 每个工况自带类型，不再限制"只跑一条"）', async () => {
  const { module, models } = makeFakeModule({ transient: fakeTransient() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = timeHistoryModel()
  const result = await solver.solve({
    ...base,
    cases: [
      {
        name: '地震 A',
        type: 'time-history',
        spec: {
          type: 'time-history',
          linearity: 'linear',
          method: 'direct',
          dt: 0.01,
          steps: 2,
          rayleigh: [0.5, 0.001],
        },
        timeSeries: [{ node: 2, dof: 2, kind: 'const', a: -1000 }],
      },
      {
        name: '地震 B',
        type: 'time-history',
        spec: {
          type: 'time-history',
          linearity: 'linear',
          method: 'direct',
          dt: 0.01,
          steps: 2,
          rayleigh: [0.5, 0.001],
        },
        timeSeries: [{ node: 2, dof: 2, kind: 'const', a: -2000 }],
      },
    ],
  }).then(toLegacyResult)

  // 旧式视图只有一个 timeHistory 槽（v4 的逐工况结果为 CaseOutcome.time-history），
  // 所以这里断言"每条工况都调了一次内核"而不是 cases 键数。
  assert.equal(models.length, 2, '每条时程工况各调用一次内核瞬态入口')
  assert.ok(result.timeHistory !== undefined, '至少有一条时程结果被投影出来')
})

test('求解：没有带 timeSeries 的工况 → 显式失败（不跑成自由振动）', async () => {
  const { module } = makeFakeModule({ transient: fakeTransient() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = timeHistoryModel()

  await assert.rejects(
    () =>
      solver.solve({
        ...base,
        cases: [
          {
            name: '地震',
            type: 'time-history',
            spec: { type: 'time-history', linearity: 'linear', method: 'direct', dt: 0.01, steps: 2 },
          },
        ],
      }).then(toLegacyResult),
    /一个都没有/,
  )
})

test('求解：caseName 指定时程工况，多工况不再冲突且只用该工况的 timeSeries', async () => {
  const { module, models } = makeFakeModule({ transient: fakeTransient() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = timeHistoryModel()

  const result = await solver.solve({
      ...base,
      cases: [
        {
          name: '地震 A',
          type: 'time-history',
          spec: {
            type: 'time-history',
            linearity: 'linear',
            method: 'direct',
            dt: 0.01,
            steps: 2,
            rayleigh: [0.5, 0.001],
          },
          timeSeries: [{ node: 2, dof: 2, kind: 'const', a: -1000 }],
        },
        {
          name: '地震 B',
          type: 'time-history',
          spec: {
            type: 'time-history',
            linearity: 'linear',
            method: 'direct',
            dt: 0.01,
            steps: 2,
            rayleigh: [0.5, 0.001],
          },
          timeSeries: [{ node: 2, dof: 2, kind: 'trig', a: -2000, b: 0.4 }],
        },
      ],
    }, { caseName: '地震 B' }).then(toLegacyResult)

  assert.ok(result.timeHistory)
  assert.deepEqual(models[0]!.patterns, [
    { node: 2, comp: 2, kind: 'trig', a: -2000, b: 0.4, c: 0 },
  ])
})

test('求解：时程工况的静态 forces 不施加（校验已给出 warning，求解器不叠加）', async () => {
  const { module, models } = makeFakeModule({ transient: fakeTransient() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = timeHistoryModel()

  await solver.solve({
    ...base,
    cases: [
      {
        name: '地震',
        type: 'time-history',
        spec: {
          type: 'time-history',
          linearity: 'linear',
          method: 'direct',
          dt: 0.01,
          steps: 2,
          rayleigh: [0.5, 0.001],
        },
        forces: [{ node: 2, dof: 2, value: -9999 }],
        timeSeries: [{ node: 2, dof: 2, kind: 'const', a: -1000 }],
      },
    ],
  }).then(toLegacyResult)

  assert.deepEqual(models[0]!.loads, [], '静态 forces 不得进入瞬态分析')
})

test('求解：time-history gravity ≠ 0 在求解前拦下（内核没有重力入口）', async () => {
  const { module } = makeFakeModule({ transient: fakeTransient() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = timeHistoryModel()
  await assert.rejects(
    () =>
      solver.solve({
        ...base,
        cases: [
          {
            name: '地震',
            type: 'time-history',
            spec: {
              type: 'time-history',
              linearity: 'linear',
              method: 'direct',
              dt: 0.01,
              steps: 2,
              rayleigh: [0.5, 0.001],
            },
            gravity: 1,
            timeSeries: [{ node: 2, dof: 2, kind: 'const', a: -1000 }],
          },
        ],
      }).then(toLegacyResult),
    /loadcase-gravity-in-time-history/,
  )
})

test('求解：瞬态结果形状不符 / 含 NaN 时显式失败（不把坏历史当结果）', async () => {
  const wrongLength = fakeTransient()
  const badShape: FemrsTransientResult = {
    ...wrongLength,
    displacements: [new Float64Array(12)],
  }
  const first = makeFakeModule({ transient: badShape })
  await assert.rejects(
    () => new FemrsSolver({ load: () => first.module as never }).solve(timeHistoryModel()).then(toLegacyResult),
    /displacements 条数/,
  )

  const nanRow = new Float64Array(12)
  nanRow[2] = Number.NaN
  const nanResult: FemrsTransientResult = {
    time: Float64Array.from([0, 0.01]),
    displacements: [new Float64Array(12), nanRow],
    velocities: [new Float64Array(12), new Float64Array(12)],
    accelerations: [new Float64Array(12), new Float64Array(12)],
    energy: Float64Array.from([0, 1]),
  }
  const second = makeFakeModule({ transient: nanResult })
  await assert.rejects(
    () =>
      new FemrsSolver({ load: () => second.module as never }).solve(
        timeHistoryModel({
          cases: [
            {
              name: '地震',
              type: 'time-history',
              spec: {
                type: 'time-history',
                linearity: 'linear',
                method: 'direct',
                dt: 0.01,
                steps: 1,
              },
              timeSeries: [{ node: 2, dof: 2, kind: 'const', a: -1000 }],
            },
          ],
        }),
      ).then(toLegacyResult),
    /不是有限数/,
  )
})

/* ─────────────────── 几何非线性静力（nonlinear-static） ─────────────────── */

/**
 * 一根共旋悬臂梁（门式最小形态）：6 自由度，端部集中力。
 *
 * 截面 300×600（宽沿 Y、高沿 Z），与 `beamAlongX` 同一套属性；
 * 只把单元类型换成 `frame3d-corotational`、分析类型换成 nonlinear-static。
 */
function nonlinearCantileverModel(overrides: Partial<AnalysisModel> = {}): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
    ],
    elements: [
      {
        id: 1,
        type: 'frame3d-corotational',
        nodes: [1, 2],
        props: { E: 3.0e10, b: 0.3, h: 0.6, bDir: [0, 1, 0], hDir: [0, 0, 1] },
      },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [
      {
        name: '恒载',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-8,
          maxIterations: 50,
          loadApplication: 'full',
        },
        forces: [{ node: 2, dof: 2, value: -1000 }],
      },
    ],
    ...overrides,
  }
}

/** 替身的非线性结果：两步、每步若干迭代、残差逐级下降。 */
function fakeNonlinearResult(
  overrides: Partial<FemrsNonlinearResult> = {},
): FemrsNonlinearResult {
  const displacements = new Float64Array(12)
  displacements[2] = -0.5 // 结点 2 的 Z 向位移
  return {
    displacements,
    // 反力只用来验证"原样映射"：数值本身没有物理意义。
    reactions: Float64Array.from([0, 0, 0, 0, 0, 0, 0, 0, 1000, 0, 0, 0]),
    // 共旋单元给的是**变形后局部** 12 元组；这里放一对可辨认的数。
    elementForces: Float64Array.from(Array.from({ length: 12 }, (_, i) => i + 1)),
    elementForceOffsets: Uint32Array.from([0, 12]),
    elementIds: Uint32Array.from([1]),
    stepIterations: Uint32Array.from([3, 4]),
    residualHistory: Float64Array.from([1e-1, 1e-3, 1e-6, 1e-2, 1e-5]),
    residualOffsets: Uint32Array.from([0, 3, 5]),
    iterations: 7,
    steps: 2,
    loadFactor: 1,
    converged: true,
    // 缺省是"稳定"：要测旧内核缺字段时必须显式删掉（见下方旧内核用例）。
    negativePivots: Uint32Array.from([0, 0]),
    instabilityDetected: false,
    snapThroughSuspected: false,
    ...overrides,
  }
}

/**
 * 与非线性同一根悬臂，只把工况的 `solution` 换成 arc-length（单元仍是共旋）。
 *
 * 参数取契约缺省：100 步上限、50 次迭代、1e-8 容差、首个增量 λ=0.1。
 */
function arcLengthCantileverModel(overrides: Partial<AnalysisModel> = {}): AnalysisModel {
  return {
    ...nonlinearCantileverModel(),
    cases: [
      {
        name: '恒载',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-8,
          maxIterations: 50,
          loadApplication: 'full',
          solution: 'arc-length',
          arcLength: { steps: 100, maxIterations: 50, tolerance: 1e-8, firstLambda: 0.1 },
        },
        forces: [{ node: 2, dof: 2, value: -1000 }],
      },
    ],
    ...overrides,
  }
}

/**
 * 替身的弧长结果：3 个路径点（λ = 0 → 1 → 0.6）。
 *
 * 第 2 点（下标 1）λ 最大 = 1，之后下降到 0.6：模拟**越过极限点**的路径。
 * 末态 = 最后一点（λ=0.6），与"设计荷载下的静力解"理所当然不同——这正是
 * 契约要表达的东西（末态不是 λ=1）。
 */
function fakeArcLengthResult(
  overrides: Partial<FemrsArcLengthResult> = {},
): FemrsArcLengthResult {
  const finalDisplacements = new Float64Array(12)
  finalDisplacements[2] = -0.75 // 结点 2 的 Z 向位移（末态）
  return {
    steps: 2,
    converged: true,
    pointCount: 3,
    loadFactors: Float64Array.from([0, 1, 0.6]),
    displacementNorms: Float64Array.from([0, 0.5, 0.78]),
    // 完整位移路径：本适配层不读它（只投影 λ 与范数），但形状必须齐全。
    displacements: new Float64Array(36),
    dofsPerPoint: 12,
    finalDisplacements,
    finalReactions: Float64Array.from([0, 0, 0, 0, 0, 0, 0, 0, 600, 0, 0, 0]),
    // 载荷极限点是下标 1（λ=1）。
    limitPoints: Uint32Array.from([1]),
    ...overrides,
  }
}

/** 端力三件套与非线性同口径（共旋单元 → 变形后局部 12 元组），单独补以免上面太挤。 */
function fakeArcLengthWithEndForces(
  overrides: Partial<FemrsArcLengthResult> = {},
): FemrsArcLengthResult {
  return {
    ...fakeArcLengthResult(overrides),
    elementForces: Float64Array.from(Array.from({ length: 12 }, (_, i) => i + 1)),
    elementForceOffsets: Uint32Array.from([0, 12]),
    elementIds: Uint32Array.from([1]),
  }
}

test('非线性静力：用 addFrame3DCorotational 建模型，不传 udl / hinge / density / 剪切面积', async () => {
  const { module, models } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(nonlinearCantileverModel()).then(toLegacyResult)

  const model = models[0]!
  assert.equal(model.frames.length, 0, '非线性路径不应调用线性 addFrame3D')
  assert.equal(model.corotationalFrames.length, 1)
  const frame = model.corotationalFrames[0]!
  assert.equal(frame.hinge1, false)
  assert.equal(frame.hinge2, false)
  assert.equal(frame.udlY, undefined, '共旋单元不支持 udl（内核报 NOT_IMPLEMENTED）')
  assert.equal(frame.udlZ, undefined)
  assert.equal(frame.density, undefined, '非线性求解没有重力项，不能传 density')
  assert.equal(frame.asY, undefined, '共旋局部刚度是 Euler–Bernoulli，不传剪切面积')
  assert.equal(frame.asZ, undefined)

  // 参考荷载必须施加到内核（取唯一工况的结点集中力）。
  assert.deepEqual(
    model.loads.map((load) => [load.node, load.comp, load.value]),
    [[2, 2, -1000]],
    '参考荷载应通过 addLoad 施加',
  )
  assert.equal(result.cases['恒载']?.displacements, result.nonlinear?.displacements)
})

test('非线性静力：共旋单元的 iy/iz 与线性同口径（内核缺陷已修复的守卫）', async () => {
  // SAP2000 0.3(w) × 0.6(v)：弱轴 Iv = 1.35e-3（femrs iy），强轴 Iw = 5.4e-3（femrs iz）。
  const { module, models } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  await new FemrsSolver({ load: () => module as never }).solve(nonlinearCantileverModel()).then(toLegacyResult)
  const frame = models[0]!.corotationalFrames[0]!
  assert.ok(Math.abs(frame.iy - (0.6 * 0.3 ** 3) / 12) < 1e-15, `iy 槽应收到 Iv，实际 ${frame.iy}`)
  assert.ok(Math.abs(frame.iz - (0.3 * 0.6 ** 3) / 12) < 1e-15, `iz 槽应收到 Iw，实际 ${frame.iz}`)
})

test('非线性静力：结果映射到 NonlinearOutcome，cases 只放一条且端力进 globalEndForces', async () => {
  const { module } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(nonlinearCantileverModel()).then(toLegacyResult)

  const nonlinear = result.nonlinear
  assert.ok(nonlinear !== undefined, '必须返回 NonlinearOutcome')
  assert.equal(nonlinear.loadSteps, 2)
  assert.equal(nonlinear.iterations, 7)
  assert.equal(nonlinear.converged, true)
  assert.equal(nonlinear.loadFactor, 1)
  assert.deepEqual(
    nonlinear.stepIterations,
    [3, 4],
    '每步迭代数原样映射（长度 = 实际增量步数）',
  )
  assert.deepEqual(
    nonlinear.residualHistory,
    [
      [1e-1, 1e-3, 1e-6],
      [1e-2, 1e-5],
    ],
    'CSR 残差按步切开，不是拼成一条',
  )
  assert.equal(nonlinear.displacements, result.cases['恒载']!.displacements)
  assert.equal(nonlinear.reactions?.length, 12)

  assert.deepEqual(Object.keys(result.cases), ['恒载'], '非线性不按工况叠加，只保留参考工况')
  const caseResult = result.cases['恒载']!
  assert.equal(
    caseResult.localEndForces,
    undefined,
    '非线性参考工况的端力统一放进 globalEndForces 表（表内可含 local 段）',
  )
  assert.deepEqual(
    Array.from(caseResult.globalEndForces!.values),
    Array.from({ length: 12 }, (_, i) => i + 1),
  )
  assert.equal(caseResult.globalEndForces?.elementIds[0], 1)
  // 共旋梁柱导出的是变形后局部 12 元组；表名仍叫 globalEndForces，
  // 口径由 bases 逐单元给出（不能因为表名里有 global 就按全局分量解释）。
  assert.deepEqual(caseResult.globalEndForces?.bases, ['local'])
  assert.deepEqual(caseResult.globalEndForces?.types, ['frame3d-corotational'])
  assert.equal(
    caseResult.globalEndForces?.bases.length,
    caseResult.globalEndForces?.elementIds.length,
  )
  assert.equal(
    caseResult.globalEndForces?.types.length,
    caseResult.globalEndForces?.elementIds.length,
  )
  assert.equal(result.modal, undefined)
  assert.equal(result.buckling, undefined)
  assert.equal(result.timeHistory, undefined)
})

test('非线性静力：稳定性四字段原样透传（负主元 / 失稳 / 跳支 / 内核警告）', async () => {
  const { module } = makeFakeModule({
    nonlinear: fakeNonlinearResult({
      negativePivots: Uint32Array.from([0, 3]),
      instabilityDetected: true,
      snapThroughSuspected: true,
      warning: '载荷因子已达 1，但第 2 个成功增量步起切线刚度出现负主元',
    }),
  })
  const result = await new FemrsSolver({ load: () => module as never }).solve(nonlinearCantileverModel(),
  ).then(toLegacyResult)

  const nonlinear = result.nonlinear
  assert.ok(nonlinear !== undefined)
  assert.deepEqual(nonlinear.negativePivots, [0, 3], '负主元数按步原样映射为普通数组')
  assert.equal(nonlinear.instabilityDetected, true)
  assert.equal(nonlinear.snapThroughSuspected, true)
  assert.match(
    nonlinear.instabilityWarning ?? '',
    /第 2 个成功增量步/,
    '内核 warning 映射到 instabilityWarning，不丢文案',
  )
})

test('非线性静力：旧内核缺稳定性字段时保持缺省（不是 false，更不是"稳定"）', async () => {
  // 模拟稳定性诊断加入之前的 pkg：四个字段都不存在。
  const { negativePivots: _pivots, instabilityDetected: _detected, snapThroughSuspected: _snap, ...legacy } =
    fakeNonlinearResult()
  const { module } = makeFakeModule({ nonlinear: legacy })
  const result = await new FemrsSolver({ load: () => module as never }).solve(nonlinearCantileverModel(),
  ).then(toLegacyResult)

  const nonlinear = result.nonlinear
  assert.ok(nonlinear !== undefined)
  assert.equal(nonlinear.negativePivots, undefined, '缺字段 = 未知，不能补成全 0')
  assert.equal(nonlinear.instabilityDetected, undefined, '缺字段 = 未知，不能折成 false')
  assert.equal(nonlinear.snapThroughSuspected, undefined, '缺字段 = 未知，不能折成 false')
  assert.equal(nonlinear.instabilityWarning, undefined)
  // 关键区分：undefined 与"内核明确报告稳定"（false）是两件事。
  assert.notEqual(nonlinear.snapThroughSuspected, false)
})

test('非线性静力：negativePivots 长度与步数不符时显式失败（不能用错位步号定位失稳）', async () => {
  const bad = fakeNonlinearResult({ negativePivots: Uint32Array.from([0, 0, 1]) })
  await assert.rejects(
    () =>
      new FemrsSolver({ load: () => makeFakeModule({ nonlinear: bad }).module as never }).solve(nonlinearCantileverModel(),
      ).then(toLegacyResult),
    /negativePivots 长度 3 与步数 2 不符/,
  )
})

test('非线性静力：缺 analysisOptions.nonlinear 时用缺省 10 / 50 / 1e-8', async () => {
  const { module, models } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  // 断言说明：v4 的 nonlinear-static spec 三项必填；这里故意构造运行时缺字段的
  // IR（外部调用方可能传坏数据），求解器必须按契约缺省 10 / 50 / 1e-8 而不是崩掉。
  const base = nonlinearCantileverModel()
  const model = {
    ...base,
    cases: [
      {
        name: '恒载',
        type: 'nonlinear-static',
        spec: { type: 'nonlinear-static', loadApplication: 'full' },
        forces: [{ node: 2, dof: 2, value: -1000 }],
      } as unknown as AnalysisCase,
    ],
  }
  await new FemrsSolver({ load: () => module as never }).solve(model).then(toLegacyResult)
  assert.deepEqual(models[0]!.nonlinearCalls[0], {
    loadSteps: 10,
    maxIter: 50,
    tolerance: 1e-8,
  })
})

test('非线性静力：显式增量/收敛参数原样传给内核', async () => {
  const { module, models } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(
    nonlinearCantileverModel({
      cases: [
        {
          name: '恒载',
          type: 'nonlinear-static',
          spec: {
            type: 'nonlinear-static',
            numSteps: 30,
            tolerance: 1e-10,
            maxIterations: 80,
            loadApplication: 'full',
          },
          forces: [{ node: 2, dof: 2, value: -1000 }],
        },
      ],
    }),
  ).then(toLegacyResult)
  assert.deepEqual(models[0]!.nonlinearCalls[0], {
    loadSteps: 30,
    maxIter: 80,
    tolerance: 1e-10,
  })
})

test('非线性静力：非法增量/收敛参数显式失败（不替调用方猜）', async () => {
  const { module } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    () =>
      solver
        .solve(
          nonlinearCantileverModel({
            cases: [
              {
                name: '恒载',
                type: 'nonlinear-static',
                spec: {
                  type: 'nonlinear-static',
                  numSteps: 0,
                  tolerance: 1e-8,
                  maxIterations: 50,
                  loadApplication: 'full',
                },
                forces: [{ node: 2, dof: 2, value: -1000 }],
              },
            ],
          }),
        )
        .then(toLegacyResult),
    /loadSteps/,
  )
})

test('非线性静力：多条工况各自独立求解（不再要求"只跑一条"）', async () => {
  const { module } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const model = nonlinearCantileverModel({
    cases: [
      {
        name: '恒载',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-8,
          maxIterations: 50,
          loadApplication: 'full',
        },
        forces: [{ node: 2, dof: 2, value: -1000 }],
      },
      {
        name: '风载',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-8,
          maxIterations: 50,
          loadApplication: 'full',
        },
        forces: [{ node: 2, dof: 1, value: 500 }],
      },
    ],
  })
  const result = await solver.solve(model).then(toLegacyResult)
  assert.deepEqual(Object.keys(result.cases).sort(), ['恒载', '风载'].sort())
})

test('非线性静力：多工况时 caseName 指定参考工况', async () => {
  const { module, models } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const model = nonlinearCantileverModel({
    cases: [
      {
        name: '恒载',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-8,
          maxIterations: 50,
          loadApplication: 'full',
        },
        forces: [{ node: 2, dof: 2, value: -1000 }],
      },
      {
        name: '风载',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-8,
          maxIterations: 50,
          loadApplication: 'full',
        },
        forces: [{ node: 2, dof: 1, value: 500 }],
      },
    ],
  })
  const result = await solver.solve(model, { caseName: '风载' }).then(toLegacyResult)
  assert.deepEqual(
    models[0]!.loads.map((load) => [load.node, load.comp, load.value]),
    [[2, 1, 500]],
    '只施加被选中工况的参考荷载',
  )
  assert.deepEqual(Object.keys(result.cases), ['风载'])
})

test('非线性静力：converged=false 时结果仍然返回并带标记（交编排层判失败）', async () => {
  const { module } = makeFakeModule({
    nonlinear: fakeNonlinearResult({
      converged: false,
      loadFactor: 0.6,
      steps: 2,
      // 末步残差没有降下去：结果有诊断价值，不能被当成"算完了"。
      residualHistory: Float64Array.from([1e-1, 1e-1, 1e-1, 1e-1, 3e-2]),
    }),
  })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(nonlinearCantileverModel()).then(toLegacyResult)

  assert.equal(result.nonlinear?.converged, false)
  assert.equal(result.nonlinear?.loadFactor, 0.6)
  assert.ok((result.nonlinear?.displacements.length ?? 0) > 0, '不收敛也要返回位移供诊断')
  assert.deepEqual(result.nonlinear?.residualHistory.at(-1), [1e-1, 3e-2])
})

test('非线性静力：模型里混入线性 frame3d → 显式失败（端力口径不同，不静默混算）', async () => {
  const { module } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const model = mutable(nonlinearCantileverModel())
  model.elements[0] = { ...model.elements[0]!, type: 'frame3d' }
  await assert.rejects(() => solver.solve(model).then(toLegacyResult), /frame3d-corotational|线性 frame3d/)
})

test('非线性静力：共旋单元出现在线性分析里 → 显式失败（不按线性解偷算）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = mutable(nonlinearCantileverModel())
  // 分析类型改回 linear，但单元仍是共旋：校验不会拦（类型已登记），
  // 由建几何的分派显式拒绝。
  const linearDeclared: AnalysisModel = {
    ...model,
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 2, dof: 2, value: -1000 }],
      },
    ],
  }
  await assert.rejects(() => solver.solve(linearDeclared).then(toLegacyResult), /共旋单元/)
})

test('非线性静力：替身结果的 CSR 形状不符时显式失败（不按错位下标读残差）', async () => {
  const missing = fakeNonlinearResult({
    stepIterations: Uint32Array.from([3]),
  })
  await assert.rejects(
    () =>
      new FemrsSolver({ load: () => makeFakeModule({ nonlinear: missing }).module as never }).solve(nonlinearCantileverModel(),
      ).then(toLegacyResult),
    /stepIterations/,
  )

  const badOffsets = fakeNonlinearResult({
    residualOffsets: Uint32Array.from([0, 3]),
  })
  await assert.rejects(
    () =>
      new FemrsSolver({
        load: () => makeFakeModule({ nonlinear: badOffsets }).module as never,
      }).solve(nonlinearCantileverModel()).then(toLegacyResult),
    /残差偏移/,
  )
})

test('非线性静力：内核没导出端力时 cases 不给 globalEndForces（缺省 ≠ 零）', async () => {
  const base = fakeNonlinearResult()
  const withoutEndForces: FemrsNonlinearResult = {
    displacements: base.displacements,
    reactions: base.reactions,
    stepIterations: base.stepIterations,
    residualHistory: base.residualHistory,
    residualOffsets: base.residualOffsets,
    iterations: base.iterations,
    steps: base.steps,
    loadFactor: base.loadFactor,
    converged: base.converged,
  }
  const { module } = makeFakeModule({ nonlinear: withoutEndForces })
  const solved = await new FemrsSolver({ load: () => module as never }).solve(nonlinearCantileverModel(),
  ).then(toLegacyResult)
  assert.equal(solved.cases['恒载']!.globalEndForces, undefined)
})

/* ────────────────────────── 弧长法（arc-length） ────────────────────────── */

test('弧长法：用共旋单元建模型、只施加单条参考工况，缺省参数按 100/50/1e-8/0.1 传给内核', async () => {
  const { module, models } = makeFakeModule({ arcLength: fakeArcLengthWithEndForces() })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(arcLengthCantileverModel()).then(toLegacyResult)

  const model = models[0]!
  assert.equal(model.frames.length, 0, '弧长法与非线性共用共旋单元装配，不走线性 addFrame3D')
  assert.equal(model.corotationalFrames.length, 1)
  const frame = model.corotationalFrames[0]!
  assert.equal(frame.udlY, undefined, '共旋单元没有 udl 入口')
  assert.equal(frame.density, undefined, '弧长求解没有重力项')
  assert.deepEqual(
    model.loads.map((load) => [load.node, load.comp, load.value]),
    [[2, 2, -1000]],
    '参考荷载必须通过 addLoad 施加（路径点实际荷载 = λ·F_ref）',
  )
  assert.deepEqual(model.arcLengthCalls, [
    { maxSteps: 100, maxIter: 50, tolerance: 1e-8, psi: 0.1 },
  ])

  // cases 只放一条参考工况（弧长法不按工况叠加），且是**末态**。
  assert.deepEqual(Object.keys(result.cases), ['恒载'])
  const caseResult = result.cases['恒载']!
  assert.equal(caseResult.displacements, result.arcLength?.finalDisplacements)
  assert.equal(caseResult.reactions, result.arcLength?.finalReactions)
  assert.deepEqual(
    caseResult.globalEndForces?.bases,
    ['local'],
    '共旋梁柱端力是变形后局部 12 元组（与 nonlinear-static 同口径）',
  )
})

test('弧长法：显式路径参数原样传给内核（不替调用方归一化）', async () => {
  const { module, models } = makeFakeModule({ arcLength: fakeArcLengthWithEndForces() })
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(
    arcLengthCantileverModel({
      cases: [
        {
          name: '恒载',
          type: 'nonlinear-static',
          spec: {
            type: 'nonlinear-static',
            numSteps: 10,
            tolerance: 1e-8,
            maxIterations: 50,
            loadApplication: 'full',
            solution: 'arc-length',
            arcLength: { steps: 150, maxIterations: 40, tolerance: 1e-10, firstLambda: 0.05 },
          },
          forces: [{ node: 2, dof: 2, value: -1000 }],
        },
      ],
    }),
  ).then(toLegacyResult)
  assert.deepEqual(models[0]!.arcLengthCalls, [
    { maxSteps: 150, maxIter: 40, tolerance: 1e-10, psi: 0.05 },
  ])
})

test('弧长法：结果映射为 ArcLengthOutcome（路径 / 极限点 / 末态），不吐完整位移路径', async () => {
  const { module } = makeFakeModule({ arcLength: fakeArcLengthWithEndForces() })
  const result = await new FemrsSolver({ load: () => module as never }).solve(arcLengthCantileverModel(),
  ).then(toLegacyResult)
  const arcLength = result.arcLength
  assert.ok(arcLength !== undefined, '必须返回 ArcLengthOutcome')
  assert.equal(arcLength.steps, 2)
  assert.equal(arcLength.converged, true)
  assert.deepEqual(
    arcLength.path,
    [
      { loadFactor: 0, displacementNorm: 0 },
      { loadFactor: 1, displacementNorm: 0.5 },
      { loadFactor: 0.6, displacementNorm: 0.78 },
    ],
    'path 只投影 λ 与位移范数',
  )
  assert.equal(arcLength.limitPointDetected, true)
  assert.deepEqual(arcLength.limitPoint, { loadFactor: 1, displacementNorm: 0.5 })
  assert.equal(arcLength.finalDisplacements[2], -0.75)
  // 完整路径（36 个数）不在契约里；`path` 的每项只有两个字段。
  for (const point of arcLength.path) {
    assert.deepEqual(Object.keys(point).sort(), ['displacementNorm', 'loadFactor'])
  }
})

test('弧长法：内核没报极限点 → limitPointDetected=false 且 limitPoint 缺省（不是 0）', async () => {
  const { module } = makeFakeModule({
    arcLength: fakeArcLengthWithEndForces({ limitPoints: new Uint32Array() }),
  })
  const result = await new FemrsSolver({ load: () => module as never }).solve(arcLengthCantileverModel(),
  ).then(toLegacyResult)
  assert.equal(result.arcLength?.limitPointDetected, false)
  assert.equal(result.arcLength?.limitPoint, undefined, '缺省 = 没检测到，不是"极限点为零"')
})

test('弧长法：converged=false 时已走过的路径仍然返回（交编排层判失败）', async () => {
  const { module } = makeFakeModule({
    arcLength: fakeArcLengthWithEndForces({ converged: false }),
  })
  const result = await new FemrsSolver({ load: () => module as never }).solve(arcLengthCantileverModel(),
  ).then(toLegacyResult)
  assert.equal(result.arcLength?.converged, false)
  assert.equal(result.arcLength?.path.length, 3, '提前结束时已收敛的路径仍然有效')
})

test('弧长法：结果形状不符时显式失败（不按错位下标配 λ 与位移范数）', async () => {
  const badPointCount = fakeArcLengthWithEndForces({ pointCount: 4 })
  await assert.rejects(
    () =>
      new FemrsSolver({
        load: () => makeFakeModule({ arcLength: badPointCount }).module as never,
      }).solve(arcLengthCantileverModel()).then(toLegacyResult),
    /pointCount/,
  )

  const badFactors = fakeArcLengthWithEndForces({
    loadFactors: Float64Array.from([0, 1]),
  })
  await assert.rejects(
    () =>
      new FemrsSolver({
        load: () => makeFakeModule({ arcLength: badFactors }).module as never,
      }).solve(arcLengthCantileverModel()).then(toLegacyResult),
    /loadFactors/,
  )

  const badLimit = fakeArcLengthWithEndForces({ limitPoints: Uint32Array.from([9]) })
  await assert.rejects(
    () =>
      new FemrsSolver({
        load: () => makeFakeModule({ arcLength: badLimit }).module as never,
      }).solve(arcLengthCantileverModel()).then(toLegacyResult),
    /极限点下标/,
  )
})

test('弧长法：非零指定位移 → 显式失败（内核要求单一参考荷载比例加载）', async () => {
  const { module } = makeFakeModule({ arcLength: fakeArcLengthWithEndForces() })
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    () =>
      solver.solve(arcLengthCantileverModel({
          restraints: [
            { node: 1, fixed: 0b111111, settlement: [0, -0.01, 0, 0, 0, 0] },
          ],
        })).then(toLegacyResult),
    /solveArcLength|单一参考荷载/,
  )
})

test('弧长法：非零节点弹簧 → addSpring 被调用，末态 springForces 来自 finalSpringForces', async () => {
  const finalSpringForces = Float64Array.from([0, 0, 0, 0, 0, 250, 0, 0, 0, 0, 0, 0])
  const { module, models } = makeFakeModule({
    arcLength: fakeArcLengthWithEndForces({ finalSpringForces }),
  })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(arcLengthCantileverModel({
      restraints: [{ node: 1, fixed: 0b111, springs: [0, 0, 0, 0, 0, 1e5] }],
    })).then(toLegacyResult)
  assert.deepEqual(
    models[0]!.springs,
    [{ node: 1, comp: 5, k: 1e5 }],
    '弧长装配已含节点弹簧，必须把非零分量传给 addSpring',
  )
  assert.deepEqual(
    Array.from(result.cases['恒载']!.springForces ?? []),
    Array.from(finalSpringForces),
    '弧长法末态弹簧反力必须映射到 CaseResult.springForces',
  )
})

test('弧长法：多条工况各自独立求解；caseName 可只解其中一条', async () => {
  const { module } = makeFakeModule({ arcLength: fakeArcLengthWithEndForces() })
  const solver = new FemrsSolver({ load: () => module as never })
  const arcSpec = {
    type: 'nonlinear-static',
    numSteps: 10,
    tolerance: 1e-8,
    maxIterations: 50,
    loadApplication: 'full',
    solution: 'arc-length',
    arcLength: { steps: 100, maxIterations: 50, tolerance: 1e-8, firstLambda: 0.1 },
  } as const
  const twoCases = arcLengthCantileverModel({
    cases: [
      {
        name: '恒载',
        type: 'nonlinear-static',
        spec: arcSpec,
        forces: [{ node: 2, dof: 2, value: -1000 }],
      },
      {
        name: '活载',
        type: 'nonlinear-static',
        spec: arcSpec,
        forces: [{ node: 2, dof: 2, value: -500 }],
      },
    ],
  })
  const both = await solver.solve(twoCases).then(toLegacyResult)
  assert.deepEqual(Object.keys(both.cases).sort(), ['恒载', '活载'].sort())

  const result = await solver.solve(twoCases, { caseName: '活载' }).then(toLegacyResult)
  assert.deepEqual(Object.keys(result.cases), ['活载'], 'caseName 只解指定工况')
})

test('弧长法：非法路径参数显式失败（内核会静默退回缺省，必须在这里挡住）', async () => {
  const { module } = makeFakeModule({ arcLength: fakeArcLengthWithEndForces() })
  const solver = new FemrsSolver({ load: () => module as never })
  for (const [arcLength, pattern] of [
    [{ steps: 0 }, /arc-length-max-steps-invalid|steps/],
    [{ maxIterations: 0 }, /arc-length-max-iter-invalid|maxIterations/],
    [{ tolerance: 0 }, /arc-length-tolerance-invalid|tolerance/],
    [{ firstLambda: 0 }, /arc-length-psi-invalid|firstLambda/],
  ] as const) {
    await assert.rejects(
      () =>
        solver
          .solve(
            arcLengthCantileverModel({
              cases: [
                {
                  name: '恒载',
                  type: 'nonlinear-static',
                  spec: {
                    type: 'nonlinear-static',
                    numSteps: 10,
                    tolerance: 1e-8,
                    maxIterations: 50,
                    loadApplication: 'full',
                    solution: 'arc-length',
                    arcLength: {
                      steps: 100,
                      maxIterations: 50,
                      tolerance: 1e-8,
                      firstLambda: 0.1,
                      ...arcLength,
                    },
                  },
                  forces: [{ node: 2, dof: 2, value: -1000 }],
                },
              ],
            }),
          )
          .then(toLegacyResult),
      pattern,
      `arcLength=${JSON.stringify(arcLength)} 必须显式失败`,
    )
  }
})

/* ────────── 真机对拍：几何非线性静力（需 femrs 的 WASM 产物） ────────── */

/**
 * 真机非线性测试的内核产物探测：与壳单元那组共用同一份候选路径。
 *
 * 这里验证的仍是 `solver.ts` 的接线（单元类型、载荷路径、结果映射）与
 * **内核物理正确性**（小位移极限、大位移 elastica），所以放在本文件。
 */
const NONLINEAR_FEMRS_PATH = SHELL_FEMRS_PATH
const NONLINEAR_SKIP = SHELL_SKIP

/** 悬臂梁几何/材料：沿 +X、跨度 1 m、矩形截面（宽沿 Y = b，高沿 Z = h）。 */
const NL_E = 2.1e11
const NL_SPAN = 1
const NL_B = 0.02
const NL_H = 0.05
/** 绕局部 y 的惯性矩（z 向弯曲用）= b·h³/12。 */
const NL_IY = (NL_B * NL_H ** 3) / 12
/** 绕局部 z 的惯性矩（y 向弯曲用）= h·b³/12。 */
const NL_IZ = (NL_H * NL_B ** 3) / 12

/**
 * 一根沿 +X 的悬臂梁 IR。
 *
 * - `type = 'frame3d'` 时附 `Asu/Asv = Infinity`，把 Timoshenko 退化为
 *   **Euler–Bernoulli**——与共旋单元的模型假定一致，小位移对拍才只差几何非线性；
 * - `type = 'frame3d-corotational'` 时分析类型设为 nonlinear-static。
 */
function cantileverIr(options: {
  readonly segments: number
  readonly type: 'frame3d' | 'frame3d-corotational'
  readonly b: number
  readonly h: number
  readonly loadDof: 1 | 2
  readonly load: number
}): AnalysisModel {
  const { segments, type, b, h, loadDof, load } = options
  const nodes: AnalysisNode[] = []
  for (let i = 0; i <= segments; i++) {
    nodes.push({ id: i + 1, coords: [(NL_SPAN * i) / segments, 0, 0] })
  }
  const elements: AnalysisElement[] = []
  for (let i = 0; i < segments; i++) {
    elements.push({
      id: i + 1,
      type,
      nodes: [i + 1, i + 2],
      material: 'Q355',
      props: {
        E: NL_E,
        b,
        h,
        bDir: [0, -1, 0],
        hDir: [0, 0, 1],
        // 平面弯曲不激发扭转；J 由矩形形状公式给出。
        ...(type === 'frame3d' ? { Asv: Number.POSITIVE_INFINITY, Asw: Number.POSITIVE_INFINITY } : {}),
      },
    })
  }
  // 工况类型由单元类型决定，但**在夹具里显式写出**（不再有"由模型级分析类型推 spec"）。
  const cases: AnalysisCase[] =
    type === 'frame3d'
      ? [
          {
            name: '端部集中力',
            type: 'linear-static',
            spec: { type: 'linear-static' },
            forces: [{ node: segments + 1, dof: loadDof, value: load }],
          },
        ]
      : [
          {
            name: '端部集中力',
            type: 'nonlinear-static',
            spec: {
              type: 'nonlinear-static',
              numSteps: 10,
              tolerance: 1e-8,
              maxIterations: 50,
              loadApplication: 'full',
            },
            forces: [{ node: segments + 1, dof: loadDof, value: load }],
          },
        ]
  return {
    dofs: 6,
    nodes,
    elements,
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases,
  }
}

/* ────────── 真机：Williams 翻转架（稳定性诊断的关键算例） ────────── */

/**
 * Williams 翻转架几何（抄自 femrs `nonlinear_benchmarks.rs` 的同名基准）：
 * 半跨 1.5 m、矢高 0.15 m、矩形截面 80 mm × 30 mm、E = 200 GPa。
 *
 * 与内核基准的差别只有一处：内核 2D 模型用 `Frame2DCorotational`，BiO 的
 * 适配层只接 3D 共旋单元，所以这里用 `frame3d-corotational` + 平面外约束
 * （顶点 uX 对称固定、各中间结点 uZ/rX/rY 固定）。二者在平面内是同一问题。
 */
const WIL_HALF_SPAN = 1.5
const WIL_RISE = 0.15
const WIL_E = 200e9
const WIL_B = 0.08
const WIL_D = 0.03
const WIL_AREA = WIL_B * WIL_D
const WIL_I = (WIL_B * WIL_D ** 3) / 12
/** 半跨 4 段 → 全跨 8 个单元（与内核基准的 2D 细网格一致）。 */
const WIL_SEGMENTS_PER_HALF = 4
/**
 * 首个极限荷载（本仓真机实测，位移控制扫掠：P–u 峰值在 u ≈ 0.040 m）。
 *
 * 它只用于构造"1.5 × 极限荷载"的载荷控制工况；断言不依赖它的精确值——
 * 只要荷载确实超过极限点，内核就应置位 `snapThroughSuspected`。
 */
const WIL_P_FIRST = 136_618

/**
 * Williams 翻转架的生物 IR（8 个共旋单元、顶点竖向载荷控制）。
 *
 * 截面特性直接给出 `A/Iu/Iv/J/Iy/Iz`：内核基准令 `Iy = Iz = J = b·d³/12`
 * （弱轴惯性矩），以保证 2D/3D 两个模型在平面内完全一致。
 */
function williamsToggleIr(options: { readonly load: number }): {
  readonly model: AnalysisModel
  readonly apexNode: number
} {
  const nodes: AnalysisNode[] = []
  let id = 1
  for (let k = 0; k <= WIL_SEGMENTS_PER_HALF; k++) {
    const f = k / WIL_SEGMENTS_PER_HALF
    nodes.push({ id: id++, coords: [-WIL_HALF_SPAN * (1 - f), WIL_RISE * f, 0] })
  }
  const apexNode = nodes[nodes.length - 1]!.id
  for (let k = 1; k <= WIL_SEGMENTS_PER_HALF; k++) {
    const f = k / WIL_SEGMENTS_PER_HALF
    nodes.push({ id: id++, coords: [WIL_HALF_SPAN * f, WIL_RISE * (1 - f), 0] })
  }
  const rightNode = nodes[nodes.length - 1]!.id

  const elements: AnalysisElement[] = []
  for (let i = 0; i < nodes.length - 1; i++) {
    const from = nodes[i]!.coords
    const to = nodes[i + 1]!.coords
    const axis: [number, number, number] = [to[0] - from[0], to[1] - from[1], to[2] - from[2]]
    const length = Math.hypot(axis[0], axis[1], axis[2])
    const e1: [number, number, number] = [axis[0] / length, axis[1] / length, axis[2] / length]
    elements.push({
      id: i + 1,
      type: 'frame3d-corotational',
      nodes: [nodes[i]!.id, nodes[i + 1]!.id],
      props: {
        E: WIL_E,
        A: WIL_AREA,
        Iv: WIL_I,
        Iw: WIL_I,
        J: WIL_I,
        bDir: [0, 0, 1],
        hDir: [e1[1], -e1[0], 0],
      },
    })
  }

  // 平面外与对称约束：与内核 `build_toggle_3d` 同一套（顶点固定 uX/uZ/rX/rY，
  // 中间结点固定 uZ/rX/rY）。只保留平面内 uY 可动，避免三维模型出现面外分支。
  const planeOutMask = 0b011100
  const restraints = [
    { node: 1, fixed: 0b111111 },
    ...nodes
      .filter((node) => node.id !== 1 && node.id !== apexNode && node.id !== rightNode)
      .map((node) => ({ node: node.id, fixed: planeOutMask })),
    // 顶点：uX 对称 + uZ/rX/rY（0、2、3、4 位 = 0b011101）。
    { node: apexNode, fixed: 0b011101 },
    { node: rightNode, fixed: 0b111111 },
  ]

  return {
    apexNode,
    model: {
      dofs: 6,
      nodes,
      elements,
      restraints,
      cases: [
        {
          name: '顶点荷载',
          type: 'nonlinear-static',
          spec: {
            type: 'nonlinear-static',
            numSteps: 50,
            tolerance: 1e-10,
            maxIterations: 50,
            loadApplication: 'full',
          },
          forces: [{ node: apexNode, dof: 1, value: -options.load }],
        },
      ],
    },
  }
}

/**
 * **Bisshopp–Drucker 悬臂 elastica**（1945）的无量纲解。
 *
 * 控制方程（ψ = 切线下挠角，ξ = s/L）：
 *
 * ```text
 * ψ'' = −α·cos ψ,   ψ(0) = 0（固定端）,   ψ'(1) = 0（自由端弯矩为 0）
 * α = P·L²/(E·I)
 * ```
 *
 * 打靶 θ'(0) 后积分，得端部挠度 `δ/L = ∫sinψ dξ` 与水平投影 `x/L = ∫cosψ dξ`。
 * 这是与内核 `corotational_nonlinear_api.rs` 里 Bisshopp–Drucker 验收同一问题的
 * 独立数值实现（本轮另用 α=3 → δ/L≈0.6033、α=10 → δ/L≈0.8106 的Published 表值自检）。
 */
function elasticaCantilever(alpha: number): { delta: number; x: number } {
  const n = 4000
  const h = 1 / n
  const integrate = (c: number): { endSlope: number; delta: number; x: number } => {
    let psi = 0
    let dpsi = c
    let delta = 0
    let x = 0
    const f = (t: number, d: number): [number, number] => [d, -alpha * Math.cos(t)]
    for (let i = 0; i < n; i++) {
      const k1 = f(psi, dpsi)
      const k2 = f(psi + 0.5 * h * k1[0], dpsi + 0.5 * h * k1[1])
      const k3 = f(psi + 0.5 * h * k2[0], dpsi + 0.5 * h * k2[1])
      const k4 = f(psi + h * k3[0], dpsi + h * k3[1])
      const nextPsi = psi + (h / 6) * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0])
      const nextDpsi = dpsi + (h / 6) * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1])
      delta += 0.5 * h * (Math.sin(psi) + Math.sin(nextPsi))
      x += 0.5 * h * (Math.cos(psi) + Math.cos(nextPsi))
      psi = nextPsi
      dpsi = nextDpsi
    }
    return { endSlope: dpsi, delta, x }
  }
  // 打靶：endSlope 随 θ'(0) 单调增；两端夹住后二分。
  let lo = 0
  let hi = alpha * 1.2 + 0.1
  for (let i = 0; i < 200; i++) {
    const mid = 0.5 * (lo + hi)
    if (integrate(mid).endSlope > 0) hi = mid
    else lo = mid
  }
  const solved = integrate(0.5 * (lo + hi))
  return { delta: solved.delta, x: solved.x }
}

test('Bisshopp–Drucker 参考解自检：α=3 / α=10 与已发表表值一致', () => {
  // 这条测试证明上面的参考实现算的是**经典 elastica**，而不是一段自定义公式：
  // 两个特征点与 Bisshopp & Drucker (1945) 的表值一致（相对误差 < 1e-3）。
  const three = elasticaCantilever(3)
  assert.ok(Math.abs(three.delta - 0.6033) < 6e-4, `α=3 时 δ/L=${three.delta}`)
  assert.ok(Math.abs(three.x - 0.7456) < 1e-3, `α=3 时 x/L=${three.x}`)
  const ten = elasticaCantilever(10)
  assert.ok(Math.abs(ten.delta - 0.8106) < 6e-4, `α=10 时 δ/L=${ten.delta}`)
  assert.ok(Math.abs(ten.x - 0.4450) < 1e-3, `α=10 时 x/L=${ten.x}`)
})

test(
  '真机：极小荷载下非线性位移与线性解相对误差 < 1e-6',
  { skip: NONLINEAR_SKIP },
  async (t) => {
    const segments = 10
    // 取大位移算例荷载的 1e-3：端部挠度 ≈ 2.5e-4·L，二阶几何效应 O((δ/L)²) ≈ 6e-8。
    const alpha = 0.75
    const pLarge = (alpha * NL_E * NL_IY) / NL_SPAN ** 2
    const p = pLarge * 1e-3

    const solverFor = () =>
      new FemrsSolver({ load: createNodeLoader({ modulePath: NONLINEAR_FEMRS_PATH! }) })
    const nonlinear = await solverFor().solve(cantileverIr({ segments, type: 'frame3d-corotational', b: NL_B, h: NL_H, loadDof: 2, load: -p })).then(toLegacyResult)
    const linear = await solverFor().solve(cantileverIr({ segments, type: 'frame3d', b: NL_B, h: NL_H, loadDof: 2, load: -p })).then(toLegacyResult)

    const tipIndex = segments * 6 + 2
    const nonlinearTip = nonlinear.nonlinear?.displacements[tipIndex] ?? Number.NaN
    const linearTip = linear.cases['端部集中力']?.displacements?.[tipIndex] ?? Number.NaN
    assert.ok(Number.isFinite(nonlinearTip) && Number.isFinite(linearTip))

    const relative = Math.abs((nonlinearTip - linearTip) / linearTip)
    t.diagnostic(
      `极小荷载（P=${p.toExponential(4)} N，δ/L≈${Math.abs(nonlinearTip / NL_SPAN).toExponential(3)}）：` +
        `非线性 ${nonlinearTip.toExponential(9)} m，线性 ${linearTip.toExponential(9)} m，` +
        `相对误差 ${relative.toExponential(3)}。` +
        '残余差异来自真实的二阶几何效应 O((δ/L)²)，不是求解误差。',
    )
    assert.ok(relative < 1e-6, `相对误差 ${relative.toExponential(3)} 超过 1e-6`)
    // 非线性结果必须是收敛的完整载荷解；否则"小位移一致"没有意义。
    assert.equal(nonlinear.nonlinear?.converged, true)
    // 内核的载荷因子由 CFG 累加得到，收敛值是 0.9999999999999999 而不是逐位 1。
    assert.ok(Math.abs((nonlinear.nonlinear?.loadFactor ?? 0) - 1) < 1e-12)
  },
)

test(
  '真机：共旋梁柱非线性端力是变形后局部 12 元组（bases=local）',
  { skip: NONLINEAR_SKIP },
  async () => {
    const P = 1000
    const model = cantileverIr({
      segments: 1,
      type: 'frame3d-corotational',
      b: NL_B,
      h: NL_H,
      loadDof: 2,
      load: -P,
    })
    const solver = new FemrsSolver({
      load: createNodeLoader({ modulePath: NONLINEAR_FEMRS_PATH! }),
    })
    const result = await solver.solve(model).then(toLegacyResult)
    const table = result.cases['端部集中力']!.globalEndForces
    assert.ok(table !== undefined, '非线性结果必须导出端力表')
    assert.deepEqual(table.bases, ['local'], '共旋梁柱端力口径是变形后局部系')
    assert.deepEqual(table.types, ['frame3d-corotational'])
    const f = Array.from(table.values)
    assert.equal(f.length, 12)
    // 梁沿 +X、局部 v = 全局 Z、局部 w = 全局 −Y；端部荷载沿全局 −Z。
    // 固端（i 端）剪力应落在局部 v（index 1）、弯矩落在局部 rz（index 5）。
    // 如果适配层把局部数当全局分量，强轴弯矩会跑到 index 4（My）上。
    assert.ok(
      Math.abs(f[1]! - P) < 1e-3 * P,
      `固端局部 v 剪力应 ≈ +P，实际 ${f[1]}`,
    )
    assert.ok(
      Math.abs(f[5]! - P * NL_SPAN) < 1e-3 * P * NL_SPAN,
      `固端局部 rz 弯矩应 ≈ P·L，实际 ${f[5]}`,
    )
    assert.ok(
      Math.abs(f[4]!) < 1e-6 * P * NL_SPAN,
      `局部 ry 不应有强轴弯矩（否则数值是全局分量），实际 ${f[4]}`,
    )
  },
)

test(
  '真机：大位移悬臂双向与 Bisshopp–Drucker 对拍（δ/L 20–30%，误差 < 2%）',
  { skip: NONLINEAR_SKIP },
  async (t) => {
    const alpha = 0.75
    const segments = 10
    const reference = elasticaCantilever(alpha)
    // 目标挠度 20–30% 跨度：α=0.75 时 δ/L≈0.2356（先确认参考值落在区间内）。
    assert.ok(reference.delta > 0.2 && reference.delta < 0.3, `参考 δ/L=${reference.delta}`)

    const solverFor = () =>
      new FemrsSolver({ load: createNodeLoader({ modulePath: NONLINEAR_FEMRS_PATH! }) })

    /** 沿某一个方向加载，返回 (端部挠度/L, 相对误差)。 */
    const solveDirection = async (
      direction: 'y' | 'z',
    ): Promise<{ ratio: number; relative: number; outcome: NonNullable<LegacySolveResult['nonlinear']> }> => {
      // y 向弯曲绕局部 z（用 Iz），z 向弯曲绕局部 y（用 Iy）。
      const inertia = direction === 'y' ? NL_IZ : NL_IY
      const p = (alpha * NL_E * inertia) / NL_SPAN ** 2
      const loadDof = direction === 'y' ? 1 : 2
      const result = await solverFor().solve(cantileverIr({ segments, type: 'frame3d-corotational', b: NL_B, h: NL_H, loadDof, load: -p })).then(toLegacyResult)
      const outcome = result.nonlinear
      assert.ok(outcome !== undefined, '非线性分析必须返回 nonlinear 结果')
      const tipIndex = segments * 6 + loadDof
      const tip = Math.abs(outcome.displacements[tipIndex] ?? Number.NaN)
      return { ratio: tip / NL_SPAN, relative: Math.abs(tip / NL_SPAN - reference.delta) / reference.delta, outcome }
    }

    const z = await solveDirection('z')
    const y = await solveDirection('y')

    t.diagnostic(
      `Bisshopp–Drucker（α=${alpha}）参考 δ/L=${reference.delta.toFixed(6)}：\n` +
        `  z 向（绕局部 y，I=b·h³/12=${NL_IY.toExponential(3)}）：δ/L=${z.ratio.toFixed(6)}，` +
        `相对误差 ${z.relative.toExponential(3)}，${z.outcome.loadSteps} 步 / ${z.outcome.iterations} 次迭代；\n` +
        `  y 向（绕局部 z，I=h·b³/12=${NL_IZ.toExponential(3)}）：δ/L=${y.ratio.toFixed(6)}，` +
        `相对误差 ${y.relative.toExponential(3)}，${y.outcome.loadSteps} 步 / ${y.outcome.iterations} 次迭代。\n` +
        '差异来源：(1) 10 段折线离散（连续 elastica 是微分方程解），' +
        '(2) 共旋单元局部刚度是 Euler–Bernoulli（无剪切变形，elastica 同假定），' +
        '(3) Newton 收敛容差 1e-10。',
    )

    for (const [direction, item] of [['z', z], ['y', y]] as const) {
      assert.ok(item.ratio > 0.2 && item.ratio < 0.3, `${direction} 向 δ/L=${item.ratio} 不在 20–30%`)
      assert.ok(item.relative < 2e-2, `${direction} 向相对误差 ${item.relative.toExponential(3)} > 2%`)
      assert.equal(item.outcome.converged, true, `${direction} 向未收敛`)
      assert.ok(Math.abs(item.outcome.loadFactor - 1) < 1e-12, `${direction} 向载荷因子未到 1`)
      // 残差历史形状：每条序列的首项应大于末项（Newton 确实在下降）。
      assert.equal(item.outcome.residualHistory.length, item.outcome.loadSteps)
      const lastSeries = item.outcome.residualHistory.at(-1) ?? []
      assert.ok(lastSeries.length >= 1)
      assert.ok((lastSeries[0] ?? 0) > (lastSeries.at(-1) ?? 0), `${direction} 向末步残差未下降`)
    }
  },
)

test(
  '真机：对称截面（Iy=Iz）在交叉传参下同样与 elastica 一致（交叉只针对非对称）',
  { skip: NONLINEAR_SKIP },
  async (t) => {
    // 正方形截面 Iy=Iz：交叉传参与原样传参在数学上等价。
    // 这条与上面的矩形双向对拍合起来，证明"交叉"针对的是内核 iy/iz 互换，
    // 而不是掩盖别的问题（否则对称截面也会对不上）。
    const alpha = 0.75
    const segments = 8
    const side = 0.03
    const inertia = (side * side ** 3) / 12
    const p = (alpha * NL_E * inertia) / NL_SPAN ** 2
    const reference = elasticaCantilever(alpha)
    const solver = new FemrsSolver({
      load: createNodeLoader({ modulePath: NONLINEAR_FEMRS_PATH! }),
    })
    const result = await solver.solve(cantileverIr({ segments, type: 'frame3d-corotational', b: side, h: side, loadDof: 2, load: -p })).then(toLegacyResult)
    const tipIndex = segments * 6 + 2
    const ratio = Math.abs(result.nonlinear?.displacements[tipIndex] ?? Number.NaN) / NL_SPAN
    const relative = Math.abs(ratio - reference.delta) / reference.delta
    t.diagnostic(
      `正方形 ${side}×${side} m（Iy=Iz=${inertia.toExponential(3)}）：δ/L=${ratio.toFixed(6)}，` +
        `参考 ${reference.delta.toFixed(6)}，相对误差 ${relative.toExponential(3)}`,
    )
    assert.ok(relative < 2e-2, `对称截面相对误差 ${relative.toExponential(3)} > 2%`)
  },
)

test(
  '真机：Williams 翻转架 1.5×P_first → converged=true 但 snapThroughSuspected=true，位移落在远分支',
  { skip: NONLINEAR_SKIP },
  async (t) => {
    const solver = new FemrsSolver({
      load: createNodeLoader({ modulePath: NONLINEAR_FEMRS_PATH! }),
    })
    const { model, apexNode } = williamsToggleIr({ load: 1.5 * WIL_P_FIRST })
    const result = await solver.solve(model).then(toLegacyResult)
    const outcome = result.nonlinear
    assert.ok(outcome !== undefined, '非线性分析必须返回 nonlinear 结果')

    // 内核仍返回 Ok（向后兼容），但稳定性诊断必须把"这不是该荷载下的静力解"标出来。
    assert.equal(outcome.converged, true, '工况本身就是收敛的（问题不在收敛性）')
    assert.ok(
      Math.abs(outcome.loadFactor - 1) < 1e-12,
      `载荷因子应达到 1，实际 ${outcome.loadFactor}`,
    )
    assert.equal(outcome.instabilityDetected, true, '加载过程中应检测到负主元增加')
    assert.equal(
      outcome.snapThroughSuspected,
      true,
      '载荷控制越过极限点后必须标记疑似跳支，不能把结果当静力设计解返回',
    )
    assert.match(outcome.instabilityWarning ?? '', /跳跃后的分支/)
    assert.match(outcome.instabilityWarning ?? '', /位移控制|弧长法/)

    // 负主元逐增量步给出，长度 = 实际步数；首个 ≥1 的步号就是失稳步。
    const pivots = outcome.negativePivots
    assert.ok(pivots !== undefined, '新内核必须提供 negativePivots')
    assert.equal(pivots.length, outcome.loadSteps)
    const firstUnstable = pivots.findIndex((count) => count >= 1)
    assert.ok(firstUnstable >= 0, '应能从负主元序列定位失稳发生的增量步')

    // 位移落在远分支：远大于首个极限点位移（实测约 0.040 m，按 3 倍留裕量）。
    const apexIndex = (apexNode - 1) * 6 + 1
    const apexDisplacement = -outcome.displacements[apexIndex]!
    t.diagnostic(
      `Williams 翻转架 8 单元，载荷 ${(1.5 * WIL_P_FIRST).toExponential(4)} N ` +
        `（≈1.5×P_first，实测 P_first≈${WIL_P_FIRST.toExponential(4)} N @ u≈0.040 m）：\n` +
        `  收敛=${String(outcome.converged)}，λ=${outcome.loadFactor}，` +
        `顶点位移=${apexDisplacement.toFixed(6)} m，` +
        `首次失稳步=${firstUnstable + 1}/${outcome.loadSteps}，` +
        `instabilityDetected=${String(outcome.instabilityDetected)}，` +
        `snapThroughSuspected=${String(outcome.snapThroughSuspected)}。`,
    )
    assert.ok(
      apexDisplacement > 3 * 0.04,
      `位移应落在跳跃后的远分支（>0.12 m），实际 ${apexDisplacement.toFixed(6)} m；` +
        '若只回到极限点附近，说明内核把跳支算成了普通解',
    )
    assert.ok(apexDisplacement > 0.2, `位移量级应接近完整翻转（实际 ${apexDisplacement.toFixed(6)} m）`)
  },
)

test(
  '真机：稳定的大位移悬臂 → 三个稳定性标志全 false、负主元全 0，结果正常返回',
  { skip: NONLINEAR_SKIP },
  async (t) => {
    const alpha = 0.75
    const segments = 10
    const p = (alpha * NL_E * NL_IY) / NL_SPAN ** 2
    const solver = new FemrsSolver({
      load: createNodeLoader({ modulePath: NONLINEAR_FEMRS_PATH! }),
    })
    const result = await solver.solve(cantileverIr({ segments, type: 'frame3d-corotational', b: NL_B, h: NL_H, loadDof: 2, load: -p })).then(toLegacyResult)
    const outcome = result.nonlinear
    assert.ok(outcome !== undefined)

    const tip = Math.abs(outcome.displacements[segments * 6 + 2] ?? Number.NaN) / NL_SPAN
    t.diagnostic(
      `稳定大位移悬臂（δ/L=${tip.toFixed(6)}）：instabilityDetected=${String(outcome.instabilityDetected)}，` +
        `snapThroughSuspected=${String(outcome.snapThroughSuspected)}，` +
        `negativePivots 全 0=${String(outcome.negativePivots?.every((count) => count === 0))}`,
    )

    assert.equal(outcome.converged, true)
    assert.equal(outcome.instabilityDetected, false, '全程正主元，不应报失稳')
    assert.equal(outcome.snapThroughSuspected, false, '路径连续，不应报跳支')
    assert.equal(outcome.instabilityWarning, undefined, '稳定路径内核不给稳定性警告')
    assert.ok(outcome.negativePivots !== undefined)
    assert.equal(outcome.negativePivots.length, outcome.loadSteps)
    assert.ok(
      outcome.negativePivots.every((count) => count === 0),
      '稳定算例的每一步负主元数都必须是 0',
    )
    // 正常返回：位移仍是有限、量级正确的大位移解。
    assert.ok(tip > 0.2 && tip < 0.3, `端部 δ/L=${tip} 不在 20–30%`)
  },
)

/* ───── 真机：非线性 / 弧长法 + 节点弹簧（内核 ffa6890 起装配包含弹簧） ───── */

/** 端部横向弹簧刚度（N/m）。 */
const SPRING_NL_K = 5e5
/** 端部横向荷载（N）：取小位移量级，几何非线性误差远小于 1e-9。 */
const SPRING_NL_P = 20

/**
 * 悬臂梁 + 端部**竖向（dof 2）**弹簧的 IR。
 *
 * - `spring` 路径：额外一条 `Restraint`（`springs[2] = k`）；
 * - `linkInsteadOfSpring` 路径：把同一刚度换成"端点到固定地面结点"的
 *   `link` 单元（内核 Newton 装配按单元遍历，Link 是线性单元）。两者在单自由
 *   度上物理等价，用来交叉验证弹簧确实进入了非线性装配——如果弹簧被忽略，
 *   两条路径的位移会不同。
 */
function springCantileverIr(options: {
  readonly segments: number
  readonly stiffness: number
  readonly load: number
  readonly analysisType: 'nonlinear-static' | 'arc-length'
  readonly linkInsteadOfSpring?: boolean
}): { model: AnalysisModel; tipNode: number } {
  const { segments, stiffness, load, analysisType } = options
  const tipNode = segments + 1
  const groundNode = tipNode + 100
  const base = cantileverIr({
    segments,
    type: 'frame3d-corotational',
    b: NL_B,
    h: NL_H,
    loadDof: 2,
    load,
  })
  // 工况显式声明：弧长法参数（10 步 / 30 次 / 1e-8 / 0.2）与力控制缺省都在这里写死。
  const model: AnalysisModel = {
    ...base,
    cases: [
      analysisType === 'arc-length'
        ? {
            name: '端部集中力',
            type: 'nonlinear-static',
            spec: {
              type: 'nonlinear-static',
              numSteps: 10,
              tolerance: 1e-8,
              maxIterations: 50,
              loadApplication: 'full',
              solution: 'arc-length',
              arcLength: { steps: 10, maxIterations: 30, tolerance: 1e-8, firstLambda: 0.2 },
            },
            forces: [{ node: tipNode, dof: 2, value: load }],
          }
        : {
            name: '端部集中力',
            type: 'nonlinear-static',
            spec: {
              type: 'nonlinear-static',
              numSteps: 10,
              tolerance: 1e-8,
              maxIterations: 50,
              loadApplication: 'full',
            },
            forces: [{ node: tipNode, dof: 2, value: load }],
          },
    ],
    ...(options.linkInsteadOfSpring === true
      ? {
          nodes: [
            ...base.nodes,
            { id: groundNode, coords: [NL_SPAN, 0, 0] as const satisfies Point3 },
          ],
          elements: [
            ...base.elements,
            {
              id: segments + 1,
              type: 'link',
              nodes: [tipNode, groundNode],
              props: { k1: 0, k2: 0, k3: stiffness, k4: 0, k5: 0, k6: 0 },
            },
          ],
          restraints: [...(base.restraints ?? []), { node: groundNode, fixed: 0b111111 }],
        }
      : {
          restraints: [
            ...(base.restraints ?? []),
            { node: tipNode, fixed: 0, springs: [0, 0, stiffness, 0, 0, 0] },
          ],
        }),
  }
  return { model, tipNode }
}

/** 端部弹簧/荷载的解析位移：`δ = P/(k + 3EI/L³)`（小位移 Euler–Bernoulli）。 */
function springCantileverAnalyticDisplacement(stiffness: number, load: number): number {
  return -load / (stiffness + (3 * NL_E * NL_IY) / NL_SPAN ** 3)
}

test(
  '真机：非线性 + 端部弹簧 → δ = P/(k+3EI/L³)（1e-9），且与弹簧换 Link 一致（1e-9）',
  { skip: NONLINEAR_SKIP },
  async (t) => {
    const solver = new FemrsSolver({
      load: createNodeLoader({ modulePath: NONLINEAR_FEMRS_PATH! }),
    })
    const springCase = springCantileverIr({
      segments: 1,
      stiffness: SPRING_NL_K,
      load: -SPRING_NL_P,
      analysisType: 'nonlinear-static',
    })
    const springResult = await solver.solve(springCase.model).then(toLegacyResult)
    const tipDof = (springCase.tipNode - 1) * 6 + 2
    const computed = springResult.cases['端部集中力']!.displacements![tipDof]!
    const analytic = springCantileverAnalyticDisplacement(SPRING_NL_K, SPRING_NL_P)
    const relative = Math.abs((computed - analytic) / analytic)
    t.diagnostic(
      `非线性 + 端部弹簧：δ=${computed.toExponential(9)} m，` +
        `P/(k+3EI/L³)=${analytic.toExponential(9)} m，相对误差 ${relative.toExponential(3)}`,
    )
    assert.ok(relative < 1e-9, `端部位移与解析解不符（相对误差 ${relative.toExponential(3)}）`)

    const linkCase = springCantileverIr({
      segments: 1,
      stiffness: SPRING_NL_K,
      load: -SPRING_NL_P,
      analysisType: 'nonlinear-static',
      linkInsteadOfSpring: true,
    })
    const linkResult = await solver.solve(linkCase.model).then(toLegacyResult)
    const linkDisplacement = linkResult.cases['端部集中力']!.displacements![tipDof]!
    const crossCheck = Math.abs((computed - linkDisplacement) / linkDisplacement)
    t.diagnostic(
      `弹簧 vs Link：弹簧 ${computed.toExponential(12)} m，Link ${linkDisplacement.toExponential(12)} m，` +
        `相对差 ${crossCheck.toExponential(3)}`,
    )
    assert.ok(
      crossCheck < 1e-9,
      `弹簧与等效 Link 模型不一致（相对差 ${crossCheck.toExponential(3)}）：` +
        '若弹簧被非线性装配忽略，这里会差出数倍',
    )
  },
)

test(
  '真机：非线性 + 弹簧 → springForces = k·u 且 reactions = −springForces（1e-9）',
  { skip: NONLINEAR_SKIP },
  async (t) => {
    const solver = new FemrsSolver({
      load: createNodeLoader({ modulePath: NONLINEAR_FEMRS_PATH! }),
    })
    const { model, tipNode } = springCantileverIr({
      segments: 1,
      stiffness: SPRING_NL_K,
      load: -SPRING_NL_P,
      analysisType: 'nonlinear-static',
    })
    const caseResult = (await solver.solve(model).then(toLegacyResult)).cases['端部集中力']!
    const tipDof = (tipNode - 1) * 6 + 2
    const displacement = caseResult.displacements![tipDof]!
    const springForce = caseResult.springForces?.[tipDof]
    const reaction = caseResult.reactions?.[tipDof]
    assert.ok(springForce !== undefined, '非线性结果必须透出 springForces')
    assert.ok(reaction !== undefined, '非线性结果必须有 reactions')
    const springError = Math.abs((springForce - SPRING_NL_K * displacement) / (SPRING_NL_K * displacement))
    const reactionError = Math.abs((reaction + springForce) / springForce)
    t.diagnostic(
      `非线性弹簧反力：k·u=${(SPRING_NL_K * displacement).toExponential(9)} N，` +
        `springForces=${springForce.toExponential(9)} N（相对误差 ${springError.toExponential(3)}），` +
        `reactions=${reaction.toExponential(9)} N（与 springForces 相对误差 ${reactionError.toExponential(3)}）`,
    )
    assert.ok(springError < 1e-9, `springForces ≠ k·u（相对误差 ${springError.toExponential(3)}）`)
    assert.ok(
      reactionError < 1e-9,
      `reactions 应与 springForces 反号（相对误差 ${reactionError.toExponential(3)}）`,
    )
  },
)

test(
  '真机：弧长法 + 端部弹簧 → 能算、末态 springForces 有值且 = k·u、reactions 反号（1e-9）',
  { skip: NONLINEAR_SKIP },
  async (t) => {
    const load = -100
    const solver = new FemrsSolver({
      load: createNodeLoader({ modulePath: NONLINEAR_FEMRS_PATH! }),
    })
    const { model, tipNode } = springCantileverIr({
      segments: 4,
      stiffness: SPRING_NL_K,
      load,
      analysisType: 'arc-length',
    })
    const result = await solver.solve(model).then(toLegacyResult)
    const outcome = result.arcLength
    assert.ok(outcome !== undefined, '弧长法必须返回 arcLength 路径结果')
    assert.equal(outcome.converged, true, '带弹簧的弧长路径应能走完请求的步数')
    assert.ok(outcome.steps > 0, '路径至少应走出一步')

    const caseResult = result.cases['端部集中力']!
    const tipDof = (tipNode - 1) * 6 + 2
    const displacement = caseResult.displacements![tipDof]!
    const springForce = caseResult.springForces?.[tipDof]
    const reaction = caseResult.reactions?.[tipDof]
    assert.ok(springForce !== undefined, '弧长法末态必须透出 springForces')
    assert.ok(springForce !== 0, '末态弹簧力不应为 0（弹簧应真的进入了切线/残差）')
    assert.ok(reaction !== undefined)

    const expected = SPRING_NL_K * displacement
    const springError = Math.abs((springForce - expected) / expected)
    const reactionError = Math.abs((reaction + springForce) / springForce)
    t.diagnostic(
      `弧长法 + 弹簧：${outcome.steps} 步（converged=${String(outcome.converged)}），` +
        `末态 u=${displacement.toExponential(9)} m，k·u=${expected.toExponential(9)} N，` +
        `springForces=${springForce.toExponential(9)} N（相对误差 ${springError.toExponential(3)}），` +
        `reactions=${reaction.toExponential(9)} N（相对误差 ${reactionError.toExponential(3)}）`,
    )
    assert.ok(springError < 1e-9, `弧长法 springForces ≠ k·u（相对误差 ${springError.toExponential(3)}）`)
    assert.ok(
      reactionError < 1e-9,
      `弧长法 reactions 应与 springForces 反号（相对误差 ${reactionError.toExponential(3)}）`,
    )
  },
)

/* ───────────────── 真机对拍：弧长法（需 femrs 的 WASM 产物） ───────────────── */

/**
 * 两杆浅拱（与 femrs `tests/arc_length.rs::build_arch` 同一几何与材料）。
 *
 * 两根共旋桁架在顶点相会，每结点 3 自由度；顶点只放开竖向（y），其余全部固定，
 * 所以自由自由度只有 1 个——正好是一个"载荷因子 λ 与顶点位移 w"的单参数路径，
 * 便于与闭合解逐点对拍。
 *
 * 闭合解（对称失稳前的主路径）：
 * ```text
 * l0 = √(A² + H²)                     杆长
 * l(w) = √(A² + (H − w)²)             顶点下沉 w 后的杆长
 * P(w) = 2·E·A_sec·(l(w) − l0)·(H − w) / (l0·l(w))     （向下为正）
 * ```
 * 这条曲线在 `P_cr` 处取极大，`w_cr` 是极限点位移（见 {@link archCritical}）。
 */
const ARCH_A = 10
const ARCH_H = 1
const ARCH_E = 200e9
const ARCH_AREA = 0.01

function archL0(): number {
  return Math.hypot(ARCH_A, ARCH_H)
}

/** 闭合解临界点 `(P_cr, w_cr)`。 */
function archCritical(): { pCr: number; wCr: number } {
  const l0 = archL0()
  const lCr = Math.cbrt(l0 * ARCH_A * ARCH_A)
  const xCr = Math.sqrt(lCr * lCr - ARCH_A * ARCH_A)
  const pCr = ((2 * ARCH_E * ARCH_AREA) / l0) * xCr * (l0 / lCr - 1)
  return { pCr, wCr: ARCH_H - xCr }
}

/** 两杆浅拱的 IR：参考荷载 `pRef` 作用在顶点竖向（向下为负 y）。 */
function shallowArchIr(
  pRef: number,
  options: {
    readonly analysisType: 'arc-length' | 'nonlinear-static'
    readonly arcLength?: { maxSteps?: number; maxIter?: number; tolerance?: number; psi?: number }
    readonly nonlinear?: { loadSteps?: number; maxIter?: number; tolerance?: number }
  },
): AnalysisModel {
  const arcLength = options.arcLength
  const nonlinear = options.nonlinear
  // 工况**显式**声明类型与参数：旧式 `analysisOptions` 的缺省在这里就地展开成
  // 契约缺省值（弧长：100 步 / 50 次 / 1e-8 / 0.1；力控制：10 步 / 50 / 1e-8）。
  const forces = [{ node: 3, dof: 1, value: -pRef }]
  const cases: AnalysisCase[] =
    options.analysisType === 'arc-length'
      ? [
          {
            name: '顶点荷载',
            type: 'nonlinear-static',
            spec: {
              type: 'nonlinear-static',
              numSteps: nonlinear?.loadSteps ?? 10,
              tolerance: arcLength?.tolerance ?? 1e-8,
              maxIterations: arcLength?.maxIter ?? 50,
              loadApplication: 'full',
              solution: 'arc-length',
              arcLength: {
                steps: arcLength?.maxSteps ?? 100,
                maxIterations: arcLength?.maxIter ?? 50,
                tolerance: arcLength?.tolerance ?? 1e-8,
                firstLambda: arcLength?.psi ?? 0.1,
              },
            },
            forces,
          },
        ]
      : [
          {
            name: '顶点荷载',
            type: 'nonlinear-static',
            spec: {
              type: 'nonlinear-static',
              numSteps: nonlinear?.loadSteps ?? 10,
              tolerance: nonlinear?.tolerance ?? 1e-8,
              maxIterations: nonlinear?.maxIter ?? 50,
              loadApplication: 'full',
            },
            forces,
          },
        ]
  return {
    dofs: 3,
    nodes: [
      { id: 1, coords: [-ARCH_A, 0, 0] },
      { id: 2, coords: [ARCH_A, 0, 0] },
      { id: 3, coords: [0, ARCH_H, 0] },
    ],
    elements: [
      {
        id: 1,
        type: 'truss-corotational',
        nodes: [1, 3],
        props: { E: ARCH_E, A: ARCH_AREA },
      },
      {
        id: 2,
        type: 'truss-corotational',
        nodes: [2, 3],
        props: { E: ARCH_E, A: ARCH_AREA },
      },
    ],
    restraints: [
      // 两脚全固定；顶点只放开竖向（y），uX/uZ 固定（对称）。
      { node: 1, fixed: 0b111 },
      { node: 2, fixed: 0b111 },
      { node: 3, fixed: 0b101 },
    ],
    cases,
  }
}

test(
  '真机：共旋桁架非线性端力是变形后局部端力（bases=local，局部横向分量为 0）',
  { skip: NONLINEAR_SKIP },
  async () => {
    const { pCr } = archCritical()
    const model = shallowArchIr(0.1 * pCr, { analysisType: 'nonlinear-static' })
    const solver = new FemrsSolver({
      load: createNodeLoader({ modulePath: NONLINEAR_FEMRS_PATH! }),
    })
    const result = await solver.solve(model).then(toLegacyResult)
    const table = result.cases['顶点荷载']!.globalEndForces
    assert.ok(table !== undefined, '非线性结果必须导出端力表')
    assert.deepEqual(table.bases, ['local', 'local'], '共旋桁架端力口径是变形后局部系')
    assert.deepEqual(table.types, ['truss-corotational', 'truss-corotational'])
    for (let element = 0; element < 2; element++) {
      const start: number = table.offsets[element]!
      const end: number = table.offsets[element + 1]!
      assert.equal(end - start, 6, '3D 共旋桁架两端各 3 个平动分量 → 6 元组')
      const v = Array.from(table.values.slice(start, end))
      const scale = Math.max(Math.abs(v[0]!), Math.abs(v[3]!), 1)
      // 桁架只有轴向内力：旋到变形后局部系后，横向分量应只剩舍入噪声。
      for (const index of [1, 2, 4, 5]) {
        assert.ok(
          Math.abs(v[index]!) < 1e-6 * scale,
          `单元 ${element + 1} 的局部横向端力 ${v[index]} 应为 0（局部 x 才是轴力）`,
        )
      }
    }
  },
)

test(
  '真机：两杆浅拱的弧长路径跨过极限点，limitPoint 与闭合解 P_cr 对拍（< 1e-3）',
  { skip: NONLINEAR_SKIP },
  async (t) => {
    const { pCr } = archCritical()
    const solver = new FemrsSolver({
      load: createNodeLoader({ modulePath: NONLINEAR_FEMRS_PATH! }),
    })
    // 参考荷载 = 闭合解临界荷载 ⇒ 极限点的 λ 应 ≈ 1。
    const result = await solver.solve(shallowArchIr(pCr, {
        analysisType: 'arc-length',
        arcLength: { maxSteps: 150, maxIter: 40, psi: 0.05 },
      })).then(toLegacyResult)
    const outcome = result.arcLength
    assert.ok(outcome !== undefined, '弧长法必须返回 arcLength 结果')
    assert.equal(outcome.converged, true, '应走满请求的 150 步')
    assert.equal(outcome.path[0]?.loadFactor, 0, '路径首点必须是未变形状态（λ=0）')
    assert.equal(outcome.steps, outcome.path.length - 1)

    // 1) 极限点：首个 λ 局部极大 × 参考荷载 ≈ 闭合解 P_cr。
    assert.equal(outcome.limitPointDetected, true, '浅拱越过极限点，必须被识别')
    const limit = outcome.limitPoint
    assert.ok(limit !== undefined)
    const pLimit = limit.loadFactor * pCr
    const relative = Math.abs(pLimit - pCr) / pCr
    t.diagnostic(
      `浅拱闭合解 P_cr=${pCr.toExponential(6)} N，w_cr=${archCritical().wCr.toFixed(6)} m；` +
        `弧长法离散极限点 λ=${limit.loadFactor.toFixed(6)}（P=${pLimit.toExponential(6)} N），` +
        `相对误差 ${relative.toExponential(3)}，共 ${outcome.steps} 步`,
    )
    assert.ok(relative < 1e-3, `极限荷载相对误差 ${relative.toExponential(3)} 超过 1e-3`)
    // 极限点位移范数 = |w|（单自由度）；闭合解 w_cr 应落在同一量级（离散点略低）。
    assert.ok(limit.displacementNorm > 0, '极限点的位移范数必须为正')

    // 2) 越过极限点后 λ 必须下降（不换支），这是弧长法存在的意义。
    const after = outcome.path.slice(outcome.path.indexOf(limit) + 1)
    const minAfter = Math.min(...after.map((point) => point.loadFactor))
    t.diagnostic(`极限点之后 λ 最低 ${minAfter.toFixed(6)}（峰值的 ${(100 * minAfter / limit.loadFactor).toFixed(1)}%）`)
    assert.ok(minAfter < 0.5 * limit.loadFactor, '越过极限点后 λ 应显著下降')
  },
)

test(
  '真机：浅拱弧长末态与"同 λ 的载荷控制"解一致（< 1e-6）',
  { skip: NONLINEAR_SKIP },
  async (t) => {
    const { pCr } = archCritical()
    // 参考荷载取 P_cr/2：λ=1 远在极限点（λ=2）之前，载荷控制能稳定收敛。
    // psi=1 ⇒ 首步预测 Δλ=1，一步就走到 λ≈1（Newton 修正后略有偏差，读末态 λ）。
    const pRef = pCr / 2
    const solverFor = () =>
      new FemrsSolver({ load: createNodeLoader({ modulePath: NONLINEAR_FEMRS_PATH! }) })
    const arcResult = await solverFor().solve(shallowArchIr(pRef, {
        analysisType: 'arc-length',
        arcLength: { maxSteps: 1, maxIter: 50, tolerance: 1e-10, psi: 1 },
      })).then(toLegacyResult)
    const arc = arcResult.arcLength
    assert.ok(arc !== undefined)
    assert.equal(arc.converged, true)
    const lambdaLast = arc.path.at(-1)?.loadFactor
    assert.ok(lambdaLast !== undefined)
    // 顶点是结点 id 3 → 数组下标 (3−1)·dofs + 1 = 7（dofs=3，竖向是分量 1）。
    const apexDisplacement = arc.finalDisplacements[7]
    assert.ok(apexDisplacement !== undefined)
    t.diagnostic(
      `浅拱单步弧长：λ_last=${lambdaLast.toFixed(8)}（参考荷载 P_cr/2），` +
        `末态顶点位移 ${apexDisplacement.toExponential(9)} m`,
    )

    // 同一 λ 下的载荷控制解：两者解的是同一个平衡方程，差应只有 Newton 容差量级。
    const nonlinearResult = await solverFor().solve(shallowArchIr(lambdaLast * pRef, {
        analysisType: 'nonlinear-static',
        nonlinear: { loadSteps: 5, maxIter: 50, tolerance: 1e-10 },
      })).then(toLegacyResult)
    const controlled = nonlinearResult.nonlinear
    assert.ok(controlled !== undefined)
    assert.equal(controlled.converged, true)

    const scale = Math.max(
      ...[...controlled.displacements].map((value) => Math.abs(value)),
      1e-30,
    )
    let maxDiff = 0
    for (let index = 0; index < controlled.displacements.length; index++) {
      const lhs = arc.finalDisplacements[index]
      const rhs = controlled.displacements[index]
      assert.ok(lhs !== undefined && rhs !== undefined)
      maxDiff = Math.max(maxDiff, Math.abs(lhs - rhs))
    }
    t.diagnostic(
      `同 λ 下弧长末态 vs 载荷控制：max|Δu|=${maxDiff.toExponential(3)} m` +
        `（位移量级 ${scale.toExponential(3)}），相对 ${(maxDiff / scale).toExponential(3)}`,
    )
    assert.ok(
      maxDiff / scale < 1e-6,
      `弧长与载荷控制的相对差 ${(maxDiff / scale).toExponential(3)} 应 < 1e-6`,
    )
  },
)

/**
 * 无极限点的悬臂大挠度 IR（与非线性真机算例同一根梁，只换分析类型）。
 *
 * 悬臂的荷载-挠度曲线单调上升，不存在极限点——正好用来验证"`limitPointDetected`
 * 为 false 不是缺陷"，以及"末态与同 λ 的载荷控制解一致"。
 */
function arcLengthCantileverIr(
  load: number,
  options: {
    readonly analysisType: 'arc-length' | 'nonlinear-static'
    readonly arcLength?: { maxSteps?: number; maxIter?: number; tolerance?: number; psi?: number }
    readonly nonlinear?: { loadSteps?: number; maxIter?: number; tolerance?: number }
  },
): AnalysisModel {
  const base = cantileverIr({
    segments: 10,
    type: 'frame3d-corotational',
    b: NL_B,
    h: NL_H,
    loadDof: 2,
    load,
  })
  const arcLength = options.arcLength
  const nonlinear = options.nonlinear
  return {
    ...base,
    cases: [
      options.analysisType === 'arc-length'
        ? {
            name: '端部集中力',
            type: 'nonlinear-static',
            spec: {
              type: 'nonlinear-static',
              numSteps: nonlinear?.loadSteps ?? 10,
              tolerance: arcLength?.tolerance ?? 1e-8,
              maxIterations: arcLength?.maxIter ?? 50,
              loadApplication: 'full',
              solution: 'arc-length',
              arcLength: {
                steps: arcLength?.maxSteps ?? 100,
                maxIterations: arcLength?.maxIter ?? 50,
                tolerance: arcLength?.tolerance ?? 1e-8,
                firstLambda: arcLength?.psi ?? 0.1,
              },
            },
            forces: [{ node: 11, dof: 2, value: load }],
          }
        : {
            name: '端部集中力',
            type: 'nonlinear-static',
            spec: {
              type: 'nonlinear-static',
              numSteps: nonlinear?.loadSteps ?? 10,
              tolerance: nonlinear?.tolerance ?? 1e-8,
              maxIterations: nonlinear?.maxIter ?? 50,
              loadApplication: 'full',
            },
            forces: [{ node: 11, dof: 2, value: load }],
          },
    ],
  }
}

test(
  '真机：无极限点的 30% 悬臂 → limitPointDetected=false，末态与同 λ 的 nonlinear-static 一致（< 1e-6）',
  { skip: NONLINEAR_SKIP },
  async (t) => {
    // α = P·L²/(E·I) = 0.75 对应 δ/L ≈ 0.2356（20–30% 区间的强非线性悬臂）。
    const p = (0.75 * NL_E * NL_IY) / NL_SPAN ** 2
    const solverFor = () =>
      new FemrsSolver({ load: createNodeLoader({ modulePath: NONLINEAR_FEMRS_PATH! }) })

    const arcResult = await solverFor().solve(arcLengthCantileverIr(-p, {
        analysisType: 'arc-length',
        arcLength: { maxSteps: 6, maxIter: 50, tolerance: 1e-10, psi: 0.1 },
      })).then(toLegacyResult)
    const arc = arcResult.arcLength
    assert.ok(arc !== undefined)
    assert.equal(arc.converged, true)
    assert.equal(arc.limitPointDetected, false, '悬臂无极限点：不能因为走完了 6 步就报极限点')
    assert.equal(arc.limitPoint, undefined)

    // λ 单调不减（没有下降段）。
    for (let index = 1; index < arc.path.length; index++) {
      const previous = arc.path[index - 1]?.loadFactor
      const current = arc.path[index]?.loadFactor
      assert.ok(previous !== undefined && current !== undefined)
      assert.ok(current >= previous, `第 ${index} 点 λ 下降（${previous} → ${current}）：无极限点算例不应出现`)
    }

    const lastPoint = arc.path.at(-1)
    assert.ok(lastPoint !== undefined, '路径至少含未变形首点')
    const lambdaLast = lastPoint.loadFactor
    const tipDisplacement = arc.finalDisplacements[10 * 6 + 2]
    assert.ok(tipDisplacement !== undefined)
    t.diagnostic(
      `30% 悬臂弧长：${arc.steps} 步，λ_last=${lambdaLast.toFixed(8)}，` +
        `末态端部 u_z=${tipDisplacement.toExponential(9)} m`,
    )

    // 同一 λ 下用载荷控制再解一次：同一个平衡方程，差应只有容差量级。
    const nonlinearResult = await solverFor().solve(arcLengthCantileverIr(lambdaLast * -p, {
        analysisType: 'nonlinear-static',
        nonlinear: { loadSteps: 20, maxIter: 50, tolerance: 1e-10 },
      })).then(toLegacyResult)
    const controlled = nonlinearResult.nonlinear
    assert.ok(controlled !== undefined)
    assert.equal(controlled.converged, true)

    const scale = Math.max(
      ...[...controlled.displacements].map((value) => Math.abs(value)),
      1e-30,
    )
    let maxDiff = 0
    for (let index = 0; index < controlled.displacements.length; index++) {
      const lhs = arc.finalDisplacements[index]
      const rhs = controlled.displacements[index]
      assert.ok(lhs !== undefined && rhs !== undefined)
      maxDiff = Math.max(maxDiff, Math.abs(lhs - rhs))
    }
    t.diagnostic(
      `同 λ 下弧长末态 vs 载荷控制：max|Δu|=${maxDiff.toExponential(3)} m` +
        `（位移量级 ${scale.toExponential(3)}），相对 ${(maxDiff / scale).toExponential(3)}`,
    )
    assert.ok(
      maxDiff / scale < 1e-6,
      `弧长与载荷控制的相对差 ${(maxDiff / scale).toExponential(3)} 应 < 1e-6`,
    )
  },
)

/* ────────────────────── P-Δ（p-delta）适配层 ────────────────────── */

/** P-Δ 结果替身：默认一次两单元梁、3 轮收敛。 */
function fakePDeltaResult(
  overrides: {
    readonly iterations?: number
    readonly converged?: boolean
    readonly nearCritical?: boolean
    readonly iterationHistory?: readonly number[]
  } = {},
): FemrsPDeltaResult {
  const iterations = overrides.iterations ?? 3
  return {
    displacements: Float64Array.from({ length: 12 }, (_, index) => (index === 8 ? -0.05 : 0)),
    reactions: new Float64Array(12),
    springForces: new Float64Array(12),
    elementForces: Float64Array.from([0, 0, 0, 0, 0, 0, 1000, 0, 0, 0, 0, 0]),
    elementForceOffsets: Uint32Array.from([0, 12]),
    elementIds: Uint32Array.from([1]),
    iterations,
    converged: overrides.converged ?? true,
    nearCritical: overrides.nearCritical ?? false,
    iterationHistory: Float64Array.from(
      overrides.iterationHistory ?? Array.from({ length: iterations }, () => 1e-3),
    ),
  }
}

/**
 * `beamAlongX` 的 P-Δ 变体：工况显式改成 `nonlinear-static` + `solution: 'p-delta'`。
 *
 * P-Δ 的参数取契约缺省（10 步 / 50 次 / 1e-8；P-Δ 自身 20 次 / 1e-6）。
 */
function pDeltaBeam(): AnalysisModel {
  return {
    ...beamAlongX(),
    cases: [
      {
        name: '恒载',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-8,
          maxIterations: 50,
          loadApplication: 'full',
          solution: 'p-delta',
          pDelta: { maxIterations: 20, tolerance: 1e-6 },
        },
        forces: [{ node: 2, dof: 2, value: -1000 }],
      },
    ],
  }
}

test('P-Δ：分派到 solvePDelta，端力口径与线性相同（bases=local、types=frame3d）', async () => {
  const { module, models } = makeFakeModule({ pDelta: fakePDeltaResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const model: AnalysisModel = pDeltaBeam()

  const result = await solver.solve(model).then(toLegacyResult)

  assert.deepEqual(Object.keys(result.cases), ['恒载'], 'P-Δ 不按组合叠加，只保留一条参考工况')
  assert.equal(result.nonlinear, undefined, 'P-Δ 不是 nonlinear-static，不能混用结果字段')
  const outcome = result.pDelta
  assert.ok(outcome !== undefined)
  assert.equal(outcome.iterations, 3)
  assert.equal(outcome.converged, true)
  assert.equal(outcome.nearCritical, false)
  assert.deepEqual(outcome.iterationHistory, [1e-3, 1e-3, 1e-3])

  const caseResult = result.cases['恒载']!
  assert.ok(caseResult.displacements !== undefined)
  assert.ok(caseResult.reactions !== undefined)
  // 端力与线性路径同口径：frame3d 是**局部** 12 元组（不是非线性路径的全局分量）。
  assert.deepEqual(caseResult.localEndForces?.bases, ['local'])
  assert.deepEqual(caseResult.localEndForces?.types, ['frame3d'])
  assert.deepEqual(caseResult.localEndForces?.elementIds, Uint32Array.from([1]))
  assert.ok(caseResult.springForces !== undefined, '弹簧反力随 P-Δ 结果一起透传')

  // 参数缺省 = 20 / 1e-6（与内核 PDeltaOptions::default 同口径）。
  assert.deepEqual(models[0]!.pDeltaCalls, [{ maxIter: 20, tolerance: 1e-6 }])
  // 走线性装配：荷载与约束都按线性路径施加。
  assert.deepEqual(models[0]!.loads, [{ node: 2, comp: 2, value: -1000 }])
  assert.deepEqual([...(models[0]!.fixed.get(1) ?? [])], [0, 1, 2, 3, 4, 5])
  assert.equal(models[0]!.gravity, undefined, 'P-Δ 不得调用 solveStaticWithGravity')
})

test('P-Δ：节点弹簧不被误拒，addSpring 照常调用', async () => {
  const springForces = Float64Array.from([0, 0, -800, 0, 0, 0, 0, 0, 0, 0, 0, 0])
  const { module, models } = makeFakeModule({
    pDelta: { ...fakePDeltaResult(), springForces },
  })
  const solver = new FemrsSolver({ load: () => module as never })
  const model: AnalysisModel = {
    ...pDeltaBeam(),
    restraints: [
      { node: 1, fixed: 0b111 },
      { node: 2, fixed: 0, springs: [0, 0, 5e6, 0, 0, 0] },
    ],
  }
  const result = await solver.solve(model).then(toLegacyResult)
  assert.deepEqual(
    models[0]!.springs,
    [{ node: 2, comp: 2, k: 5e6 }],
    'P-Δ 走线性装配，节点弹簧必须传给 addSpring',
  )
  assert.deepEqual(Array.from(result.cases['恒载']!.springForces ?? []), Array.from(springForces))
})

test('P-Δ：analysisOptions.pDelta 传给内核（maxIter / tolerance 都生效）', async () => {
  const { module, models } = makeFakeModule({ pDelta: fakePDeltaResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve({
    ...pDeltaBeam(),
    cases: [
      {
        name: '恒载',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-8,
          maxIterations: 50,
          loadApplication: 'full',
          solution: 'p-delta',
          pDelta: { maxIterations: 30, tolerance: 1e-4 },
        },
        forces: [{ node: 2, dof: 2, value: -1000 }],
      },
    ],
  }).then(toLegacyResult)
  assert.deepEqual(models[0]!.pDeltaCalls, [{ maxIter: 30, tolerance: 1e-4 }])
})

test('P-Δ：不收敛时照常返回（诊断完整），由编排层决定是否失败', async () => {
  const { module } = makeFakeModule({
    pDelta: fakePDeltaResult({
      iterations: 20,
      converged: false,
      nearCritical: true,
      iterationHistory: Array.from({ length: 20 }, (_, index) => (index === 19 ? 0.4 : 0.1)),
    }),
  })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(pDeltaBeam()).then(toLegacyResult)
  assert.equal(result.pDelta?.converged, false)
  assert.equal(result.pDelta?.nearCritical, true)
  assert.equal(result.pDelta?.iterationHistory?.length, 20)
})

test('P-Δ：工况带 gravity ≠ 0 → 显式失败（自重轴力会被静默丢掉，不调用内核）', async () => {
  const { module, models } = makeFakeModule({ pDelta: fakePDeltaResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    solver.solve({
      ...pDeltaBeam(),
      cases: [
        {
          name: '恒载',
          type: 'nonlinear-static',
          spec: {
            type: 'nonlinear-static',
            numSteps: 10,
            tolerance: 1e-8,
            maxIterations: 50,
            loadApplication: 'full',
            solution: 'p-delta',
            pDelta: { maxIterations: 20, tolerance: 1e-6 },
          },
          gravity: 1,
          forces: [{ node: 2, dof: 2, value: -1000 }],
        },
      ],
    }).then(toLegacyResult),
    /没有重力入口/,
  )
  assert.equal(models.length, 0, '能力边界必须在构建内核模型之前拦下（连单元都不建）')
})

test('P-Δ：共旋单元 → 显式失败（P-Δ 只能用线性单元，不调用内核）', async () => {
  const { module, models } = makeFakeModule({ pDelta: fakePDeltaResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = pDeltaBeam()
  const model: AnalysisModel = {
    ...base,
    elements: base.elements.map((element) => ({ ...element, type: 'frame3d-corotational' })),
  }
  await assert.rejects(solver.solve(model).then(toLegacyResult), /共旋单元/)
  assert.equal(models.length, 0, '共旋单元必须在构建内核模型之前拦下')
})

test('P-Δ：迭代史长度与迭代数不符 → 显式失败（不能拿错位的末项判收敛）', async () => {
  const { module } = makeFakeModule({
    pDelta: fakePDeltaResult({ iterations: 3, iterationHistory: [1e-3, 1e-4] }),
  })
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    solver.solve(pDeltaBeam()).then(toLegacyResult),
    /迭代史长度/,
  )
})

test('P-Δ：全部自由度被约束（iterations=0、空迭代史）合法，不当作错误', async () => {
  const { module } = makeFakeModule({
    pDelta: fakePDeltaResult({ iterations: 0, iterationHistory: [] }),
  })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(pDeltaBeam()).then(toLegacyResult)
  assert.equal(result.pDelta?.iterations, 0)
  assert.equal(result.pDelta?.converged, true)
  assert.deepEqual(result.pDelta?.iterationHistory, [])
})

/* ───────────────── 真机对拍：P-Δ（需 femrs 的 WASM 产物） ───────────────── */

/**
 * 真机 P-Δ 算例：沿 +Z 的悬臂柱、柱底固结、柱顶轴压 P + 横向力 H。
 *
 * `P_cr = π²EI/(4L²)`（悬臂柱）。方形截面让两个弯曲方向的惯性矩相同，
 * 不必关心横向力落在哪个局部弯曲平面；`n` 段单元与原内核 P-Δ 验收算例同量级
 * （4 段已与精确梁柱解几乎重合，与工程近似 `1/(1−P/P_cr)` 的差才是近似来源）。
 */
const PD_E = 200e9
const PD_B = 0.3
const PD_L = 10
const PD_SEGMENTS = 4
/** 方形截面惯性矩 `b⁴/12`。 */
const PD_I = PD_B ** 4 / 12
const PD_PCR = (Math.PI ** 2 * PD_E * PD_I) / (4 * PD_L ** 2)

function pDeltaCantilever(pRatio: number): AnalysisModel {
  const nodes: AnalysisNode[] = []
  for (let k = 0; k <= PD_SEGMENTS; k++) {
    nodes.push({ id: k + 1, coords: [0, 0, (k * PD_L) / PD_SEGMENTS] })
  }
  const elements: AnalysisElement[] = []
  for (let k = 0; k < PD_SEGMENTS; k++) {
    elements.push({
      id: k + 1,
      type: 'frame3d',
      nodes: [k + 1, k + 2],
      props: { E: PD_E, b: PD_B, h: PD_B, bDir: [1, 0, 0], hDir: [0, 1, 0] },
    })
  }
  return {
    dofs: 6,
    nodes,
    elements,
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [
      {
        name: '柱顶荷载',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-8,
          maxIterations: 50,
          loadApplication: 'full',
          solution: 'p-delta',
          pDelta: { maxIterations: 20, tolerance: 1e-6 },
        },
        forces: [
          // 横向 H（+X）与轴压 P（−Z）。轴力驱动 K_g，产生 P-Δ 放大。
          { node: PD_SEGMENTS + 1, dof: 0, value: 1000 },
          { node: PD_SEGMENTS + 1, dof: 2, value: -pRatio * PD_PCR },
        ],
      },
    ],
  }
}

/** 精确梁柱放大系数 `3(tanλ−λ)/λ³`（λ = (π/2)√(P/P_cr)）。 */
function exactBeamColumnAmplification(pRatio: number): number {
  const lambda = 0.5 * Math.PI * Math.sqrt(pRatio)
  return (3 * (Math.tan(lambda) - lambda)) / lambda ** 3
}

test(
  '真机 P-Δ：悬臂柱 P/Pcr=0.5 → 侧移放大 ≈1.99（与精确梁柱解误差 < 2%），converged=true',
  { skip: SHELL_SKIP },
  async (t) => {
    const solver = new FemrsSolver({
      load: createNodeLoader({ modulePath: SHELL_FEMRS_PATH! }),
    })
    const model = pDeltaCantilever(0.5)
    const linear = await solver.solve({
      ...model,
      cases: [
        {
          name: '柱顶荷载',
          type: 'linear-static',
          spec: { type: 'linear-static' },
          forces: [
            { node: PD_SEGMENTS + 1, dof: 0, value: 1000 },
            { node: PD_SEGMENTS + 1, dof: 2, value: -0.5 * PD_PCR },
          ],
        },
      ],
    }).then(toLegacyResult)
    const pd = await solver.solve(model).then(toLegacyResult)

    const tipIndex = PD_SEGMENTS * 6
    const uLinear = Math.abs(linear.cases['柱顶荷载']!.displacements![tipIndex] ?? Number.NaN)
    const uPD = Math.abs(pd.cases['柱顶荷载']!.displacements![tipIndex] ?? Number.NaN)
    const ratio = uPD / uLinear
    const exact = exactBeamColumnAmplification(0.5)
    const error = Math.abs(ratio / exact - 1)

    t.diagnostic(
      `P/Pcr=0.5：u_linear=${uLinear.toExponential(4)} m，u_PΔ=${uPD.toExponential(4)} m，` +
        `放大 ${ratio.toFixed(6)}（精确梁柱解 ${exact.toFixed(6)}，误差 ${(error * 100).toFixed(3)}%）`,
    )

    assert.ok(pd.pDelta !== undefined)
    assert.equal(pd.pDelta.converged, true)
    assert.equal(pd.pDelta.nearCritical, false)
    // 端力是线性同口径：frame3d 局部 12 元组。
    assert.deepEqual(pd.cases['柱顶荷载']!.localEndForces?.types, Array(PD_SEGMENTS).fill('frame3d'))
    assert.deepEqual(pd.cases['柱顶荷载']!.localEndForces?.bases, Array(PD_SEGMENTS).fill('local'))
    assert.ok(
      Math.abs(ratio / 1.99 - 1) < 0.02,
      `放大比 ${ratio.toFixed(6)} 应接近 1.99（工程近似 1/(1−0.5)=2）`,
    )
    assert.ok(error < 0.02, `与精确梁柱解相对误差 ${(error * 100).toFixed(3)}% 应 < 2%`)
  },
)

test(
  '真机 P-Δ：P=1.05·Pcr → converged=false、nearCritical=true（结果照常返回）',
  { skip: SHELL_SKIP },
  async (t) => {
    const solver = new FemrsSolver({
      load: createNodeLoader({ modulePath: SHELL_FEMRS_PATH! }),
    })
    const result = await solver.solve(pDeltaCantilever(1.05)).then(toLegacyResult)
    const outcome = result.pDelta
    assert.ok(outcome !== undefined)
    assert.equal(outcome.converged, false)
    assert.equal(outcome.nearCritical, true)
    // 诊断完整：迭代史长度 = iterations。越过临界时内核可能在第 1 轮分解就
    // 发现负主元并停止（iterations = 0），也可能回代若干轮后放弃——两种都合法。
    t.diagnostic(`P=1.05·Pcr：iterations=${outcome.iterations}，converged=${String(outcome.converged)}`)
    assert.equal(outcome.iterationHistory?.length, outcome.iterations)
  },
)

/**
 * 含板的 P-Δ 模型：2×2 壳网格、四边固结、中心结点自由、面压力。
 *
 * 内核的壳单元提供几何刚度 `K_g`（由膜内力折减横向刚度），P-Δ 必须能算它，
 * 而不是像实体/共旋单元那样报 `NOT_IMPLEMENTED`。
 */
function pDeltaShellPlate(): AnalysisModel {
  const nodes: AnalysisNode[] = []
  for (let j = 0; j <= 2; j++) {
    for (let i = 0; i <= 2; i++) {
      nodes.push({ id: j * 3 + i + 1, coords: [i, j, 0] })
    }
  }
  const quads: readonly (readonly [number, number, number, number])[] = [
    [1, 2, 5, 4],
    [2, 3, 6, 5],
    [4, 5, 8, 7],
    [5, 6, 9, 8],
  ]
  const elements: AnalysisElement[] = quads.map(([n1, n2, n3, n4], index) => ({
    id: index + 1,
    type: 'shell4',
    nodes: [n1, n2, n3, n4] as [number, number, number, number],
    props: { E: 3.0e10, nu: 0.2, thickness: 0.1 },
  }))
  // 四周结点固结；中心结点（5）自由。
  const boundary = [1, 2, 3, 4, 6, 7, 8, 9]
  return {
    dofs: 6,
    nodes,
    elements,
    restraints: boundary.map((node) => ({ node, fixed: 0b111111 })),
    cases: [
      {
        name: '面荷载',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-8,
          maxIterations: 50,
          loadApplication: 'full',
          solution: 'p-delta',
          pDelta: { maxIterations: 20, tolerance: 1e-6 },
        },
        elementLoads: elements.map((element) => ({
          element: element.id,
          components: [0, 0, -1000],
        })),
      },
    ],
  }
}

test(
  '真机 P-Δ：含 shell4 的模型能算（不抛 NOT_IMPLEMENTED），壳端力标 global/24 元组',
  { skip: SHELL_SKIP },
  async () => {
    const solver = new FemrsSolver({
      load: createNodeLoader({ modulePath: SHELL_FEMRS_PATH! }),
    })
    const result = await solver.solve(pDeltaShellPlate()).then(toLegacyResult)
    const outcome = result.pDelta
    assert.ok(outcome !== undefined, '板模型的 P-Δ 结果必须返回')
    assert.equal(outcome.converged, true)
    assert.equal(outcome.nearCritical, false)

    const caseResult = result.cases['面荷载']!
    assert.deepEqual(caseResult.localEndForces?.types, Array(4).fill('shell4'))
    assert.deepEqual(caseResult.localEndForces?.bases, Array(4).fill('global'))
    assert.equal(caseResult.localEndForces?.offsets[4], 4 * 24, '每个壳单元 4 结点 × 6 分量')
  },
)

test('P-Δ：端部释放与 Link 都允许（线性单元的能力边界，按线性装配传参）', async () => {
  // 两个单元（frame3d + link）各 12 元组端力：替身结果要覆盖整个模型，
  // 否则 elementEndForcesOf 会按"端力表漏了单元"显式拒绝。
  const { module, models } = makeFakeModule({
    pDelta: {
      ...fakePDeltaResult(),
      elementForces: new Float64Array(24),
      elementForceOffsets: Uint32Array.from([0, 12, 24]),
      elementIds: Uint32Array.from([1, 2]),
    },
  })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = beamAlongX()
  const model: AnalysisModel = {
    ...pDeltaBeam(),
    elements: [
      { ...base.elements[0]!, releases: { i: ['rv', 'rw'] } },
      {
        id: 2,
        type: 'link',
        nodes: [1, 2],
        props: { k1: 1000, k2: 1000, k3: 1000, k4: 0, k5: 0, k6: 0 },
      },
    ],
  }
  const result = await solver.solve(model).then(toLegacyResult)

  // frame3d 的球铰（只释放 ry+rz）以位掩码 0x30 传给内核；Link 按全局 6 刚度传入。
  assert.equal(models[0]!.frames[0]!.releaseI, 0x30)
  assert.equal(models[0]!.frames[0]!.hinge1, false, '释放统一由掩码表达，不再同时传 hinge')
  assert.deepEqual(models[0]!.links, [
    { id: 2, n1: 1, n2: 2, k: [1000, 1000, 1000, 0, 0, 0] },
  ])
  assert.equal(result.pDelta?.converged, true)
})

/* ─────────────────── 集中塑性铰（frame3d-plastic） ─────────────────── */

/** 一根集中塑性铰悬臂梁；`plastic` 覆盖 4 个容量 + alpha 的部分字段。 */
function plasticCantileverModel(
  plastic: Readonly<Record<string, unknown>> = {},
  overrides: Partial<AnalysisElement> = {},
): AnalysisModel {
  return {
    ...nonlinearCantileverModel(),
    elements: [
      {
        id: 1,
        type: 'frame3d-plastic',
        nodes: [1, 2],
        props: {
          E: 3.0e10,
          b: 0.3,
          h: 0.6,
          bDir: [0, 1, 0],
          hDir: [0, 0, 1],
          plastic: { myI: 1.0e5, mzI: 1.2e5, myJ: 1.0e5, mzJ: 1.2e5, alpha: 0.02, ...plastic },
        },
        ...overrides,
      },
    ],
  }
}

test('塑性铰：调用 addFrame3DPlastic，参数顺序 = wasm 的 myI, mzI, myJ, mzJ, alpha', async () => {
  const { module, models } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const result = await new FemrsSolver({ load: () => module as never }).solve(plasticCantileverModel({ myI: 1.1e5, mzI: 1.2e5, myJ: 1.3e5, mzJ: 1.4e5, alpha: 0.03 }),
  ).then(toLegacyResult)

  const model = models[0]!
  assert.equal(model.frames.length, 0, '塑性铰不能走线性 addFrame3D')
  assert.equal(model.corotationalFrames.length, 0, '塑性铰不是共旋单元')
  assert.equal(model.plasticFrames.length, 1)
  const frame = model.plasticFrames[0]!
  assert.equal(frame.id, 1)
  assert.deepEqual([frame.n1, frame.n2], [1, 2])
  assert.equal(frame.e, 3.0e10)
  assert.ok(Math.abs(frame.a - 0.3 * 0.6) < 1e-15, 'A = b·h = 0.18')
  // 截面 0.3(w, Y) × 0.6(v, Z)：Iv = h·b³/12 = 1.35e-3（femrs iy），Iw = b·h³/12 = 5.4e-3（femrs iz）。
  assert.ok(Math.abs(frame.iy - (0.6 * 0.3 ** 3) / 12) < 1e-15)
  assert.ok(Math.abs(frame.iz - (0.3 * 0.6 ** 3) / 12) < 1e-15)
  assert.ok(frame.j > 0)
  // 材料没给 nu：addFrame3DPlastic 的 nu 是必传 f64，适配层按 wasm addFrame3D
  // 的兼容缺省 0.3 兜底（传 undefined 会变成 NaN）。
  assert.equal(frame.nu, 0.3)
  // ⚠️ 逐位断言参数顺序：内核内部是 [mz_i, my_i, mz_j, my_j]，wasm 是 [my, mz] 成对。
  assert.deepEqual(
    [frame.myI, frame.mzI, frame.myJ, frame.mzJ, frame.alpha],
    [1.1e5, 1.2e5, 1.3e5, 1.4e5, 0.03],
  )
  // 参考荷载照常施加（非线性路径的一条工况）。
  assert.deepEqual(
    model.loads.map((load) => [load.node, load.comp, load.value]),
    [[2, 2, -1000]],
  )
  assert.equal(result.cases['恒载']?.displacements, result.nonlinear?.displacements)
})

test('塑性铰：材料给了 nu 就原样传，不再用 0.3 兜底', async () => {
  const { module, models } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  await new FemrsSolver({ load: () => module as never }).solve(plasticCantileverModel({}, { props: {
      E: 3.0e10, b: 0.3, h: 0.6, bDir: [0, 1, 0], hDir: [0, 0, 1], nu: 0.25,
      plastic: { myI: 1e5, mzI: 1.2e5, myJ: 1e5, mzJ: 1.2e5, alpha: 0.02 },
    } }),
  ).then(toLegacyResult)
  assert.equal(models[0]!.plasticFrames[0]!.nu, 0.25)
})

test('塑性铰：端力是局部 12 元组 → 非线性表 bases 逐单元标 local', async () => {
  // 两个单元的模型：1 = 塑性铰（初始局部端力）、2 = 共旋梁柱（变形后局部端力）。
  const model: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [0, 0, 4] },
      { id: 3, coords: [6, 0, 4] },
    ],
    elements: [
      {
        id: 1,
        type: 'frame3d-plastic',
        nodes: [1, 2],
        props: {
          E: 3.0e10, b: 0.4, h: 0.4, bDir: [1, 0, 0], hDir: [0, 1, 0],
          plastic: { myI: 1e5, mzI: 1.2e5, myJ: 1e5, mzJ: 1.2e5, alpha: 0.02 },
        },
      },
      {
        id: 2,
        type: 'frame3d-corotational',
        nodes: [2, 3],
        props: { E: 3.0e10, b: 0.3, h: 0.6, bDir: [0, 1, 0], hDir: [0, 0, 1] },
      },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [
      {
        name: '恒载',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-8,
          maxIterations: 50,
          loadApplication: 'full',
        },
        forces: [{ node: 3, dof: 2, value: -1000 }],
      },
    ],
  }
  const nonlinear = fakeNonlinearResult({
    elementForces: Float64Array.from(Array.from({ length: 24 }, (_, i) => i + 1)),
    elementForceOffsets: Uint32Array.from([0, 12, 24]),
    elementIds: Uint32Array.from([1, 2]),
  })
  const { module } = makeFakeModule({ nonlinear })
  const result = await new FemrsSolver({ load: () => module as never }).solve(model).then(toLegacyResult)
  const table = result.cases['恒载']!.globalEndForces
  assert.ok(table !== undefined)
  // 非线性表**不是**整表 global：塑性铰沿用 frame3d 的局部 12 元组，
  // 共旋梁柱也导出变形后局部端力（两者轴系不同，但 bases 都是 local）。
  assert.deepEqual(table.bases, ['local', 'local'])
  assert.deepEqual(table.types, ['frame3d-plastic', 'frame3d-corotational'])
  assert.deepEqual(Array.from(table.values).slice(0, 12), Array.from({ length: 12 }, (_, i) => i + 1))
})

test('塑性铰：线性分析里出现 frame3d-plastic → 显式失败（不能按弹性冒充塑性）', async () => {
  const { module } = makeFakeModule()
  const plastic = plasticCantileverModel()
  const model: AnalysisModel = {
    ...plastic,
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 2, dof: 2, value: -1000 }],
      },
    ],
  }
  // 派生保证线性文档不会产出它；手写 IR 必须显式失败。
  await assert.rejects(
    () => new FemrsSolver({ load: () => module as never }).solve(model).then(toLegacyResult),
    /集中塑性铰单元[\s\S]*不是 nonlinear-static/,
  )
})

test('塑性铰：p-delta 里出现 frame3d-plastic → 显式失败（两条非线性路径不能混）', async () => {
  const { module } = makeFakeModule({ pDelta: fakePDeltaResult() })
  const plastic = plasticCantileverModel()
  const model: AnalysisModel = {
    ...plastic,
    cases: [
      {
        name: '恒载',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-8,
          maxIterations: 50,
          loadApplication: 'full',
          solution: 'p-delta',
          pDelta: { maxIterations: 20, tolerance: 1e-6 },
        },
        forces: [{ node: 2, dof: 2, value: -1000 }],
      },
    ],
  }
  await assert.rejects(
    () => new FemrsSolver({ load: () => module as never }).solve(model).then(toLegacyResult),
    /集中塑性铰单元[\s\S]*P-Δ/,
  )
})

test('塑性铰：同端同时有端部释放 → 显式失败（内核 INVALID_MODEL 的提前拦截）', async () => {
  const { module } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const model = plasticCantileverModel({}, { releases: { i: ['rv', 'rw'] } })
  // IR 校验（nonlinear 拒绝任何释放）先报；错误里点名 element-release-in-nonlinear。
  await assert.rejects(
    () => new FemrsSolver({ load: () => module as never }).solve(model).then(toLegacyResult),
    /element-release-in-nonlinear/,
  )
})

test('塑性铰：非零刚臂偏移 → 显式失败（wasm 签名没有偏移参数）', async () => {
  const { module } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const model = plasticCantileverModel()
  const element = model.elements[0]!
  const patched: AnalysisModel = {
    ...model,
    elements: [{ ...element, props: { ...element.props, offI: [0.1, 0, 0] } }],
  }
  await assert.rejects(
    () => new FemrsSolver({ load: () => module as never }).solve(patched).then(toLegacyResult),
    /集中塑性铰单元[\s\S]*端部刚臂偏移/,
  )
})

test('塑性铰：非零 Iyz → 显式失败（内核只做主轴弯曲）', async () => {
  const { module } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const model = plasticCantileverModel()
  const element = model.elements[0]!
  const patched: AnalysisModel = {
    ...model,
    elements: [
      {
        ...element,
        props: {
          ...element.props,
          A: 0.18,
          Iv: 1.35e-3,
          Iw: 5.4e-3,
          J: 2.0e-4,
          Ivw: 1.0e-4,
        },
      },
    ],
  }
  await assert.rejects(
    () => new FemrsSolver({ load: () => module as never }).solve(patched).then(toLegacyResult),
    /集中塑性铰单元[\s\S]*Ivw/,
  )
})

test('塑性铰：剪切面积与内核固定 κ·A 不等价时显式失败；等于 5/6·A 时接受', async () => {
  const A = 0.3 * 0.6
  const { module, models } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })

  // 矩形截面派生的 Asv=Asw=5/6·A：与内核缺省逐位同源，接受并照常建单元。
  await solver.solve(plasticCantileverModel({}, { props: {
      E: 3.0e10, b: 0.3, h: 0.6, bDir: [0, -1, 0], hDir: [0, 0, 1],
      Asv: (5 / 6) * A, Asw: (5 / 6) * A,
      plastic: { myI: 1e5, mzI: 1.2e5, myJ: 1e5, mzJ: 1.2e5, alpha: 0.02 },
    } })).then(toLegacyResult)
  assert.equal(models[0]!.plasticFrames.length, 1)

  // H 形等非矩形截面的剪切面积 ≠ 5/6·A：wasm 没有入口，静默丢会换刚度。
  await assert.rejects(
    () =>
      new FemrsSolver({ load: () => makeFakeModule({ nonlinear: fakeNonlinearResult() }).module as never }).solve(plasticCantileverModel({}, { props: {
          E: 3.0e10, A, Iv: 1.35e-3, Iw: 5.4e-3, J: 2e-4,
          Asv: 0.006, Asw: 0.005, bDir: [0, -1, 0], hDir: [0, 0, 1],
          plastic: { myI: 1e5, mzI: 1.2e5, myJ: 1e5, mzJ: 1.2e5, alpha: 0.02 },
        } }),
      ).then(toLegacyResult),
    /剪切面积[\s\S]*5\/6·A/,
  )
})

test('塑性铰：props.plastic 缺容量 / 0 容量 / alpha 越界 / 非对象 → 显式失败', async () => {
  const solverWith = (): FemrsSolver =>
    new FemrsSolver({ load: () => makeFakeModule({ nonlinear: fakeNonlinearResult() }).module as never })
  const cases: readonly [Readonly<Record<string, unknown>>, RegExp][] = [
    [{ myI: 0 }, /props\.plastic\.myI/],
    [{ mzJ: -1 }, /props\.plastic\.mzJ/],
    [{ myJ: Number.NaN }, /props\.plastic\.myJ/],
    [{ alpha: 0.5 }, /props\.plastic\.alpha/],
    [{ alpha: Number.NaN }, /props\.plastic\.alpha/],
  ]
  for (const [patch, pattern] of cases) {
    await assert.rejects(
      () => solverWith().solve(plasticCantileverModel(patch)).then(toLegacyResult),
      pattern,
      `plastic=${JSON.stringify(patch)} 必须显式失败`,
    )
  }
  // 整个 plastic 不是对象（手写 IR 常见错误）也要报清楚。
  const model = plasticCantileverModel()
  const element = model.elements[0]!
  await assert.rejects(
    () =>
      solverWith().solve({
        ...model,
        elements: [{ ...element, props: { ...element.props, plastic: 'big' } }],
      }).then(toLegacyResult),
    /props\.plastic="big"[\s\S]*非法/,
  )
})

test('塑性铰：无限大容量被接受并原样传给内核（= 该端永不屈服）', async () => {
  const { module, models } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  await new FemrsSolver({ load: () => module as never }).solve(plasticCantileverModel({
      myJ: Number.POSITIVE_INFINITY,
      mzJ: Number.POSITIVE_INFINITY,
    }),
  ).then(toLegacyResult)
  const frame = models[0]!.plasticFrames[0]!
  assert.equal(frame.myJ, Number.POSITIVE_INFINITY)
  assert.equal(frame.mzJ, Number.POSITIVE_INFINITY)
  assert.equal(frame.myI, 1.0e5)
  assert.equal(frame.mzI, 1.2e5)
})

/* ───────────────────── 温度荷载：setElementTemperature 接线 ───────────────────── */

/**
 * 给模型挂一个「温度工况」，分析种类由**必填**参数显式给出。
 *
 * 每种分析都写出完整的 spec（温度荷载同时挂在该工况上）：这样"哪种分析"
 * 不再由模型级字段推出来，而是测试自己声明。
 */
function withTemperature(
  base: AnalysisModel,
  temperatures: readonly unknown[],
  analysis:
    | 'linear'
    | 'p-delta'
    | 'modal'
    | 'buckling'
    | 'nonlinear-static'
    | 'arc-length'
    | 'time-history' = 'linear',
): AnalysisModel {
  const temperatureLoads = temperatures as never
  const name = '温度工况'
  switch (analysis) {
    case 'linear':
      return {
        ...base,
        cases: [
          { name, type: 'linear-static', spec: { type: 'linear-static' }, temperatureLoads },
        ],
      }
    case 'p-delta':
      return {
        ...base,
        cases: [
          {
            name,
            type: 'nonlinear-static',
            spec: {
              type: 'nonlinear-static',
              numSteps: 10,
              tolerance: 1e-8,
              maxIterations: 50,
              loadApplication: 'full',
              solution: 'p-delta',
              pDelta: { maxIterations: 20, tolerance: 1e-6 },
            },
            temperatureLoads,
          },
        ],
      }
    case 'modal':
      return {
        ...base,
        cases: [
          {
            name,
            type: 'modal',
            spec: { type: 'modal', numModes: 3, massSource: 'dead', method: 'eigen' },
            temperatureLoads,
          },
        ],
      }
    case 'buckling':
      // 屈曲的参考工况必须真实存在：加一条不带温度的线性工况，让依赖边可解析。
      return {
        ...base,
        cases: [
          {
            name: '参考',
            type: 'linear-static',
            spec: { type: 'linear-static' },
            forces: [{ node: 2, dof: 2, value: -1000 }],
          },
          {
            name,
            type: 'buckling',
            spec: { type: 'buckling', numModes: 2, referenceCase: '参考' },
            temperatureLoads,
          },
        ],
      }
    case 'nonlinear-static':
      return {
        ...base,
        cases: [
          {
            name,
            type: 'nonlinear-static',
            spec: {
              type: 'nonlinear-static',
              numSteps: 10,
              tolerance: 1e-8,
              maxIterations: 50,
              loadApplication: 'full',
            },
            temperatureLoads,
          },
        ],
      }
    case 'arc-length':
      return {
        ...base,
        cases: [
          {
            name,
            type: 'nonlinear-static',
            spec: {
              type: 'nonlinear-static',
              numSteps: 10,
              tolerance: 1e-8,
              maxIterations: 50,
              loadApplication: 'full',
              solution: 'arc-length',
              arcLength: {
                steps: 100,
                maxIterations: 50,
                tolerance: 1e-8,
                firstLambda: 0.1,
              },
            },
            temperatureLoads,
          },
        ],
      }
    case 'time-history':
      return {
        ...base,
        cases: [
          {
            name,
            type: 'time-history',
            spec: { type: 'time-history', linearity: 'linear', method: 'direct', dt: 0.01, steps: 10 },
            temperatureLoads,
          },
        ],
      }
  }
}

test('温度：frame3d 均匀升温 → setElementTemperature(dtUniform, 0, alpha)', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await solver.solve(withTemperature(beamAlongX(), [{ element: 1, dtUniform: 20, alpha: 1.2e-5 }])).then(toLegacyResult)
  assert.deepEqual(models[0]!.temperatures, [
    { id: 1, dtUniform: 20, dtGradient: 0, alpha: 1.2e-5 },
  ])
})

test('温度：没有温度荷载时不调用 setElementTemperature', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await solver.solve(beamAlongX()).then(toLegacyResult)
  assert.deepEqual(models[0]!.temperatures, [])
})

test('温度：frame3d 梯度 → setFrameSectionDepth(真实 h) + 原样 ΔTg（不再缩放）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  // 截面 300×600：内核矩形等效高度 h_eq = sqrt(12·Iy/A) = 0.6。
  // 真实高度写 0.5：旧补偿路径会把 ΔTg 乘 0.6/0.5 = 1.2；现在必须把真实 h
  // 设给内核、ΔTg 原样传（缩放已经删除，两条路径不能并存）。
  await solver.solve(withTemperature(beamAlongX(), [
      { element: 1, dtUniform: 0, dtGradient: 10, alpha: 1.2e-5, sectionDepth: 0.5 },
    ])).then(toLegacyResult)
  assert.deepEqual(models[0]!.sectionDepths, [{ id: 1, depth: 0.5 }], '必须把真实 h 设给内核')
  assert.deepEqual(
    models[0]!.temperatures,
    [{ id: 1, dtUniform: 0, dtGradient: 10, alpha: 1.2e-5 }],
    'ΔTg 必须原样传，不能乘 h_eq/h_真实',
  )
})

test('温度：矩形截面 sectionDepth 与内核等效高度一致 → 仍写真实 h、ΔTg 原样', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await solver.solve(withTemperature(beamAlongX(), [
      { element: 1, dtUniform: 5, dtGradient: 10, alpha: 1.2e-5, sectionDepth: 0.6 },
    ])).then(toLegacyResult)
  // 走的是同一条新路径（不是"scale==1 所以跳过"）：h 是物理输入，与数值是否
  // 恰好等于默认等效高度无关。
  assert.deepEqual(models[0]!.sectionDepths, [{ id: 1, depth: 0.6 }])
  assert.equal(models[0]!.temperatures[0]!.dtGradient, 10)
})

test('温度：均匀升温不调用 setFrameSectionDepth（ε0 = α·Δt 与 h 无关）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await solver.solve(withTemperature(beamAlongX(), [{ element: 1, dtUniform: 20, alpha: 1.2e-5 }])).then(toLegacyResult)
  assert.deepEqual(models[0]!.sectionDepths, [], '没有梯度就不该写截面高度')
  assert.deepEqual(models[0]!.temperatures, [
    { id: 1, dtUniform: 20, dtGradient: 0, alpha: 1.2e-5 },
  ])
})

test('温度：均匀 + 梯度 → 只设一次真实 h，均匀项仍原样', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await solver.solve(withTemperature(beamAlongX(), [
      { element: 1, dtUniform: 15, dtGradient: 10, alpha: 1.2e-5, sectionDepth: 0.5 },
    ])).then(toLegacyResult)
  assert.deepEqual(models[0]!.sectionDepths, [{ id: 1, depth: 0.5 }])
  assert.deepEqual(models[0]!.temperatures, [
    { id: 1, dtUniform: 15, dtGradient: 10, alpha: 1.2e-5 },
  ])
})

/* ───────────── 温度：双 α（组合截面）→ 内核单 α + 缩放温差 ───────────── */

test('温度（双 α）：均匀 + 梯度 → 内核收 α_ax + 缩放的 ΔTg', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const alphaAxial = 1e-5
  const alphaBending = 1.2e-5

  await solver.solve(withTemperature(beamAlongX(), [
      {
        element: 1,
        dtUniform: 15,
        dtGradient: 10,
        alpha: alphaAxial,
        alphaAxial,
        alphaBending,
        sectionDepth: 0.5,
      },
    ])).then(toLegacyResult)
  assert.deepEqual(models[0]!.sectionDepths, [{ id: 1, depth: 0.5 }])
  assert.deepEqual(models[0]!.temperatures, [
    {
      id: 1,
      dtUniform: 15,
      dtGradient: 10 * (alphaBending / alphaAxial),
      alpha: alphaAxial,
    },
  ])
})

test('温度（双 α）：α_ax = 0 且梯度非零 → 内核收 α_bend，均匀温差为 0', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const alphaBending = 1.2e-5

  await solver.solve(withTemperature(beamAlongX(), [
      {
        element: 1,
        dtUniform: 15,
        dtGradient: 10,
        alpha: 1e-5,
        alphaAxial: 0,
        alphaBending,
        sectionDepth: 0.5,
      },
    ])).then(toLegacyResult)
  assert.deepEqual(models[0]!.temperatures, [
    { id: 1, dtUniform: 0, dtGradient: 10, alpha: alphaBending },
  ])
})

test('温度（双 α）：α_bend = 0 → 梯度为 0，内核收 α_ax', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const alphaAxial = 1e-5

  await solver.solve(withTemperature(beamAlongX(), [
      {
        element: 1,
        dtUniform: 15,
        dtGradient: 10,
        alpha: alphaAxial,
        alphaAxial,
        alphaBending: 0,
        sectionDepth: 0.5,
      },
    ])).then(toLegacyResult)
  assert.deepEqual(models[0]!.temperatures, [
    { id: 1, dtUniform: 15, dtGradient: 0, alpha: alphaAxial },
  ])
})

test('温度（双 α）：两个 α 都为 0 → 不调用内核（不传 α = 0）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await solver.solve(withTemperature(beamAlongX(), [
      {
        element: 1,
        dtUniform: 15,
        dtGradient: 10,
        alpha: 1e-5,
        alphaAxial: 0,
        alphaBending: 0,
        sectionDepth: 0.5,
      },
    ])).then(toLegacyResult)
  assert.deepEqual(models[0]!.temperatures, [], '零温度效应不应调用 setElementTemperature')
  assert.deepEqual(models[0]!.sectionDepths, [], '零温度效应也不应设置截面高度')
})

test('温度（双 α）：shell4 走同一换算（壳没有组合截面，但 IR 可能来自外部）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const alphaAxial = 1e-5
  const alphaBending = 1.2e-5

  await solver.solve(withTemperature(shellModel(), [
      { element: 1, dtUniform: 10, dtGradient: 5, alpha: alphaAxial, alphaAxial, alphaBending },
    ])).then(toLegacyResult)
  assert.deepEqual(models[0]!.temperatures, [
    { id: 1, dtUniform: 10, dtGradient: 5 * (alphaBending / alphaAxial), alpha: alphaAxial },
  ])
})

test('温度：梯度 + sectionDepth 缺失 → 温度适配层再兜一次（显式失败）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () =>
      solver.solve(withTemperature(beamAlongX(), [
          { element: 1, dtUniform: 0, dtGradient: 10, alpha: 1.2e-5 },
        ])).then(toLegacyResult),
    /temperature-section-depth-missing/,
    '派生层已拒绝，适配层必须也拒绝，不能按内核矩形等效高度默默算',
  )
})

test('温度：旧内核没有 setFrameSectionDepth → 梯度显式失败，不退回 ΔTg 缩放', async () => {
  const { module } = makeFakeModule({ withSetFrameSectionDepth: false })
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () =>
      solver.solve(withTemperature(beamAlongX(), [
          { element: 1, dtUniform: 0, dtGradient: 10, alpha: 1.2e-5, sectionDepth: 0.5 },
        ])).then(toLegacyResult),
    /temperature-kernel-missing[\s\S]*setFrameSectionDepth[\s\S]*不会退回/,
    '缺新 API 时不能悄悄走旧缩放路径（两条路径长期并存必然漂移）',
  )
})

test('温度：旧内核没有 setFrameSectionDepth 也能算均匀温度（不需要 h）', async () => {
  const { module, models } = makeFakeModule({ withSetFrameSectionDepth: false })
  const solver = new FemrsSolver({ load: () => module as never })

  await solver.solve(withTemperature(beamAlongX(), [{ element: 1, dtUniform: 20, alpha: 1.2e-5 }])).then(toLegacyResult)
  // 均匀项不需要 h：旧产物应当正常工作，而不是被"缺新 API"一刀切拒绝。
  assert.deepEqual(models[0]!.sectionDepths, [])
  assert.deepEqual(models[0]!.temperatures, [
    { id: 1, dtUniform: 20, dtGradient: 0, alpha: 1.2e-5 },
  ])
})

test('温度：shell4 直接传 ΔT（梯度沿板厚，无需 sectionDepth）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await solver.solve(withTemperature(shellModel(), [
      { element: 1, dtUniform: 10, dtGradient: 5, alpha: 1e-5 },
    ])).then(toLegacyResult)
  assert.deepEqual(models[0]!.temperatures, [
    { id: 1, dtUniform: 10, dtGradient: 5, alpha: 1e-5 },
  ])
})

test('温度：p-delta 也施加温度（线性 frame3d + 几何刚度）', async () => {
  const { module, models } = makeFakeModule({
    pDelta: {
      displacements: new Float64Array(12),
      reactions: new Float64Array(12),
      springForces: new Float64Array(12),
      elementForces: new Float64Array(12),
      elementForceOffsets: Uint32Array.from([0, 12]),
      elementIds: Uint32Array.from([1]),
      iterations: 2,
      converged: true,
      nearCritical: false,
      iterationHistory: new Float64Array([0.1, 0.001]),
    },
  })
  const solver = new FemrsSolver({ load: () => module as never })

  await solver.solve(withTemperature(
      beamAlongX(),
      [{ element: 1, dtUniform: 20, alpha: 1.2e-5 }],
      'p-delta',
    )).then(toLegacyResult)
  assert.equal(models[0]!.temperatures.length, 1)
  assert.equal(models[0]!.temperatures[0]!.dtUniform, 20)
})

test('温度：modal / nonlinear-static / arc-length / buckling / time-history → IR 校验显式拒绝', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  for (const analysis of [
    'modal',
    'buckling',
    'nonlinear-static',
    'arc-length',
    'time-history',
  ] as const) {
    await assert.rejects(
      () =>
        solver
          .solve(
            withTemperature(beamAlongX(), [{ element: 1, dtUniform: 20, alpha: 1.2e-5 }], analysis),
          )
          .then(toLegacyResult),
      /temperature-analysis-unsupported/,
      `${analysis} 必须拒绝温度`,
    )
  }
})

test('温度：旧 femrs 产物没有 setElementTemperature → 显式失败，不按无温度求解', async () => {
  const { module } = makeFakeModule({ withSetElementTemperature: false })
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () =>
      solver.solve(withTemperature(beamAlongX(), [{ element: 1, dtUniform: 20, alpha: 1.2e-5 }])).then(toLegacyResult),
    /temperature-kernel-missing[\s\S]*setElementTemperature/,
  )
})

/* ───────────────────── 初始应变：setElementInitialStrain 接线 ───────────────────── */

/**
 * 给模型挂一个「应变工况」。分析类型默认 linear（线性 frame3d，初应变入口）；
 * 只用于验证适配层接线，不重复 IR 校验对"非线性不支持"的断言。
 */
function withInitialStrain(
  base: AnalysisModel,
  strains: readonly unknown[],
): AnalysisModel {
  return {
    ...base,
    cases: [
      {
        name: '应变工况',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        initialStrainLoads: strains as never,
      },
    ],
  }
}

test('初始应变：frame3d 均匀 ε0 → setElementInitialStrain(id, eps0)，原样不缩放', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(withInitialStrain(beamAlongX(), [{ element: 1, eps0: -5e-4 }]))
  assert.deepEqual(models[0]?.initialStrains, [{ id: 1, eps0: -5e-4 }])
})

test('初始应变：没有 initialStrainLoads 时不调用 setElementInitialStrain', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(beamAlongX())
  assert.deepEqual(models[0]?.initialStrains, [])
})

test('初始应变与温度并存：两个入口各自施加（ε_eff = α·Δt + ε0）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model: AnalysisModel = {
    ...beamAlongX(),
    cases: [
      {
        name: '温度 + 应变',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        temperatureLoads: [{ element: 1, dtUniform: 20, alpha: 1.2e-5 }],
        initialStrainLoads: [{ element: 1, eps0: -5e-4 }],
      },
    ],
  }
  await solver.solve(model)
  assert.deepEqual(models[0]?.temperatures, [
    { id: 1, dtUniform: 20, dtGradient: 0, alpha: 1.2e-5 },
  ])
  assert.deepEqual(models[0]?.initialStrains, [{ id: 1, eps0: -5e-4 }])
})

test('初始应变：旧 femrs 产物没有 setElementInitialStrain → 显式失败，不按无应变求解', async () => {
  const { module } = makeFakeModule({ withSetElementInitialStrain: false })
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    () =>
      solver
        .solve(withInitialStrain(beamAlongX(), [{ element: 1, eps0: -5e-4 }]))
        .then(toLegacyResult),
    /initial-strain-kernel-missing[\s\S]*setElementInitialStrain/,
  )
})

/* ───────────────────── 面内初始应变：setElementInitialStrain2D 接线 ───────────────────── */

/** 在纯膜上挂一个面内初始应变工况（linear-static）。 */
function withInitialStrain2D(
  base: AnalysisModel,
  strains: readonly unknown[],
): AnalysisModel {
  return {
    ...base,
    cases: [
      {
        name: '面应变工况',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        initialStrain2DLoads: strains as never,
      },
    ],
  }
}

test('面内初始应变：membrane4 三分量原样交给 setElementInitialStrain2D', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver
    .solve(
      withInitialStrain2D(plateMembraneModel('membrane4'), [
        { element: 1, ex: 1e-3, ey: -2e-4, gxy: 5e-5 },
      ]),
    )
    .then(toLegacyResult)
  assert.deepEqual(models[0]?.initialStrains2D, [
    { id: 1, ex: 1e-3, ey: -2e-4, gxy: 5e-5 },
  ])
  assert.deepEqual(models[0]?.initialStrains, [], '面形态不得走杆系入口')
})

test('面内初始应变：没有 initialStrain2DLoads 时不调用', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(plateMembraneModel('membrane4')).then(toLegacyResult)
  assert.deepEqual(models[0]?.initialStrains2D, [])
})

test('面内初始应变：温度与应变各自施加（互不覆盖）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model: AnalysisModel = {
    ...plateMembraneModel('membrane4'),
    cases: [
      {
        name: '温度 + 面应变',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        temperatureLoads: [{ element: 1, dtUniform: 20, alpha: 1.2e-5 }],
        initialStrain2DLoads: [{ element: 1, ex: 1e-3, ey: 0, gxy: 0 }],
      },
    ],
  }
  await solver.solve(model).then(toLegacyResult)
  assert.deepEqual(models[0]?.temperatures, [
    { id: 1, dtUniform: 20, dtGradient: 0, alpha: 1.2e-5 },
  ])
  assert.deepEqual(models[0]?.initialStrains2D, [{ id: 1, ex: 1e-3, ey: 0, gxy: 0 }])
})

test('面内初始应变：旧 femrs 产物没有入口 → 显式失败，不按无应变求解', async () => {
  const { module } = makeFakeModule({ withSetElementInitialStrain2D: false })
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    () =>
      solver
        .solve(
          withInitialStrain2D(plateMembraneModel('membrane4'), [
            { element: 1, ex: 1e-3, ey: 0, gxy: 0 },
          ]),
        )
        .then(toLegacyResult),
    /initial-strain-2d-kernel-missing[\s\S]*setElementInitialStrain2D/,
  )
})

test('面内初始应变：纯弯板 / 共旋壳 → 显式失败并点名原因', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  for (const type of ['plate4', 'membrane4-corotational'] as const) {
    await assert.rejects(
      () =>
        solver
          .solve(
            withInitialStrain2D(plateMembraneModel(type), [
              { element: 1, ex: 1e-3, ey: 0, gxy: 0 },
            ]),
          )
          .then(toLegacyResult),
      /initial-strain-2d-element-unsupported/,
    )
  }
})

test('面内初始应变：p-delta 是支持路径（线性单元 + 几何刚度迭代）', async () => {
  const { module, models } = makeFakeModule({ pDelta: fakePDeltaResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = plateMembraneModel('membrane4')
  const model: AnalysisModel = {
    ...base,
    // P-Δ 需要壳的几何刚度入口：纯膜没有 K_g 路径（IR 校验显式拒绝）。
    elements: [
      {
        id: 1,
        type: 'shell4',
        nodes: [1, 2, 3, 4],
        props: { E: 3.0e10, nu: 0.2, thickness: 0.2 },
      },
    ],
    cases: [
      {
        name: 'P-Δ',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-8,
          maxIterations: 50,
          loadApplication: 'full',
          solution: 'p-delta',
          pDelta: { maxIterations: 20, tolerance: 1e-6 },
        },
        initialStrain2DLoads: [{ element: 1, ex: 1e-3, ey: 0, gxy: 0 }],
      },
    ],
  }
  await solver.solve(model).then(toLegacyResult)
  assert.deepEqual(models[0]?.initialStrains2D, [{ id: 1, ex: 1e-3, ey: 0, gxy: 0 }])
})

/* ────────── 非线性 / 弧长：单元荷载（内核 fix/nl-load-double 之后） ────────── */

/** 非线性悬臂 + 全跨 qv 均布荷载（单个共旋单元，L=6，q=-1000）。 */
function nonlinearCantileverWithUdl(overrides: Partial<AnalysisModel> = {}): AnalysisModel {
  return nonlinearCantileverModel({
    cases: [
      {
        name: '恒载',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-8,
          maxIterations: 50,
          loadApplication: 'full',
        },
        forces: [{ node: 2, dof: 2, value: -1000 }],
        elementLoads: [{ element: 1, components: [0, -1000, 0, 0, 0, 0] }],
      },
    ],
    ...overrides,
  })
}

/**
 * 非线性路径上 qz=-1000、L=6 时预期的一致节点力（局部 = 全局，梁沿 X）。
 *
 * 注意结点 2 的 z 分量 = 折算的 -3000 **加** 工况自己的集中力 -1000 = -4000：
 * femrs 的 addLoad 是**覆盖**语义，两条力必须先合并再调一次，否则会静默丢荷载。
 */
const EXPECTED_UDL_NODAL_LOADS = [
  { node: 1, comp: 2, value: -3000 },
  { node: 1, comp: 4, value: 3000 },
  { node: 2, comp: 2, value: -4000 },
  { node: 2, comp: 4, value: -3000 },
] as const

test('非线性 + 共旋梁 udl：按参考构形折算成 Hermite 一致节点力（不传 udl 给内核）', async () => {
  const { module, models } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(nonlinearCantileverWithUdl()).then(toLegacyResult)

  const model = models[0]!
  const frame = model.corotationalFrames[0]!
  assert.equal(frame.udlY, undefined, '共旋单元没有 udl 入口，不能把荷载交给内核')
  assert.equal(frame.udlZ, undefined)

  // 折算产生的节点力必须逐项等于 Hermite 一致荷载（qL/2、±qL²/12），
  // 并与工况自己的 forces 在**同一 (结点, 自由度)** 上先求和（addLoad 是覆盖语义）。
  assert.equal(model.loads.length, 4, `每个自由度只应有一条合并后的 addLoad：${JSON.stringify(model.loads)}`)
  for (const expected of EXPECTED_UDL_NODAL_LOADS) {
    const found = model.loads.find(
      (load) => load.node === expected.node && load.comp === expected.comp,
    )
    assert.ok(found, `缺少结点 ${expected.node} 分量 ${expected.comp} 的折算荷载`)
    assert.equal(found.value, expected.value, `结点 ${expected.node} 分量 ${expected.comp}`)
  }
})

test('非线性 + 共旋梁 udl：端力扣掉固端力（自由端不再残留假端弯矩）', async () => {
  const { module } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(nonlinearCantileverWithUdl()).then(toLegacyResult)
  const endForces = result.cases['恒载']!.globalEndForces
  assert.ok(endForces, '非线性端力应存在')
  // 替身给的是局部 [1..12]；扣掉按参考构形局部轴折算的固端力
  // [0,-3000,0,0,0,-3000,0,-3000,0,0,0,3000]（q_y=-1000、L=6）。
  assert.deepEqual(
    Array.from(endForces.values),
    [1, 3002, 3, 4, 5, 3006, 7, 3008, 9, 10, 11, -2988],
  )
})

test('弧长法 + 共旋梁 udl：末态端力按末态 λ 扣固端力（替身路径末态 λ=0.6）', async () => {
  const { module, models } = makeFakeModule({
    arcLength: fakeArcLengthWithEndForces(),
  })
  const solver = new FemrsSolver({ load: () => module as never })
  const model: AnalysisModel = {
    ...nonlinearCantileverWithUdl(),
    cases: [
      {
        name: '恒载',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-8,
          maxIterations: 50,
          loadApplication: 'full',
          solution: 'arc-length',
          arcLength: { steps: 100, maxIterations: 50, tolerance: 1e-8, firstLambda: 0.1 },
        },
        forces: [{ node: 2, dof: 2, value: -1000 }],
        elementLoads: [{ element: 1, components: [0, -1000, 0, 0, 0, 0] }],
      },
    ],
  }
  const result = await solver.solve(model).then(toLegacyResult)
  assert.equal(models[0]!.arcLengthCalls.length, 1)
  const endForces = result.cases['恒载']!.globalEndForces
  assert.ok(endForces)
  assert.deepEqual(
    Array.from(endForces.values),
    [1, 1802, 3, 4, 5, 1806, 7, 1808, 9, 10, 11, -1788],
  )
})

test('非线性 + shell4 面荷载：pressure 走内核原生入口（与线性同一套调用）', async () => {
  const { module, models } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const model: AnalysisModel = {
    ...shellModel(),
    cases: [
      {
        name: '恒载',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-8,
          maxIterations: 50,
          loadApplication: 'full',
        },
        elementLoads: [{ element: 1, components: [0, 0, -5000] }],
      },
    ],
  }
  await solver.solve(model).then(toLegacyResult)
  assert.equal(models[0]!.shells[0]!.pressure, -5000)
  assert.equal(
    models[0]!.loads.length,
    0,
    '壳的 f_equiv 由内核处理，不应折算成 addLoad（否则会扣两次 / 加两次）',
  )
})

test('非线性 + shell4 膜荷载：setShellMembraneLoad(0 面内 q1, q2) 照常走内核', async () => {
  const { module, models } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const model: AnalysisModel = {
    ...shellModel(),
    cases: [
      {
        name: '恒载',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-8,
          maxIterations: 50,
          loadApplication: 'full',
        },
        elementLoads: [{ element: 1, components: [1200, -3400, 0] }],
      },
    ],
  }
  await solver.solve(model).then(toLegacyResult)
  assert.deepEqual(models[0]!.membraneLoads, [{ id: 1, q1: 1200, q2: -3400 }])
})

test('非线性 + 共旋梁 udl + 角点壳体：各自走各自的入口（杆件 addLoad、壳 pressure）', async () => {
  // 混合模型是真实工况：一块板 + 一根梁在同一 IR 里。折算只作用于杆件，
  // 壳的 pressure 仍走内核；两条路径不能互相污染。
  const beamOnly = nonlinearCantileverWithUdl()
  const shell = shellModel()
  const model: AnalysisModel = {
    ...beamOnly,
    nodes: [...beamOnly.nodes, ...shell.nodes.map((node) => ({ ...node, id: node.id + 100 }))],
    elements: [
      ...beamOnly.elements,
      {
        ...shell.elements[0]!,
        id: 2,
        nodes: shell.elements[0]!.nodes.map((id) => id + 100),
      },
    ],
    cases: [
      {
        name: '恒载',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-8,
          maxIterations: 50,
          loadApplication: 'full',
        },
        forces: [{ node: 2, dof: 2, value: -1000 }],
        elementLoads: [
          { element: 1, components: [0, -1000, 0, 0, 0, 0] },
          { element: 2, components: [0, 0, -5000] },
        ],
      },
    ],
  }
  // 混合模型有两个单元：替身端力表要逐单元覆盖（梁 12、壳 24），否则
  // `elementEndForcesOf` 会按"端力表漏单元"显式失败——这正是我们要验的契约。
  const nonlinear = fakeNonlinearResult({
    elementForces: Float64Array.from(Array.from({ length: 36 }, (_, i) => i + 1)),
    elementForceOffsets: Uint32Array.from([0, 12, 36]),
    elementIds: Uint32Array.from([1, 2]),
  })
  const { module, models } = makeFakeModule({ nonlinear })
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(model).then(toLegacyResult)
  const built = models[0]!
  assert.equal(built.shells[0]!.pressure, -5000)
  assert.equal(
    built.loads.filter((load) => load.node === 101).length,
    0,
    '壳的单元荷载不能被折算到 addLoad',
  )
  assert.ok(
    built.loads.some((load) => load.node === 1 && load.comp === 2 && load.value === -3000),
    '梁的 udl 仍需折算成节点力',
  )
})

test('非线性 + gravity ≠ 0 仍被 IR 校验拒绝（内核仍无重力入口）', async () => {
  const { module } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    () =>
      solver
        .solve(
          nonlinearCantileverModel({
            cases: [
              {
                name: '恒载',
                type: 'nonlinear-static',
                spec: {
                  type: 'nonlinear-static',
                  numSteps: 10,
                  tolerance: 1e-8,
                  maxIterations: 50,
                  loadApplication: 'full',
                },
                forces: [{ node: 2, dof: 2, value: -1000 }],
                gravity: 1,
              },
            ],
          }),
        )
        .then(toLegacyResult),
    /loadcase-gravity-in-nonlinear/,
  )
})

test('非线性 + udl：末态载荷因子非有限 → 端力修正显式失败（不静默跳过）', async () => {
  const { module } = makeFakeModule({
    nonlinear: fakeNonlinearResult({ loadFactor: Number.NaN }),
  })
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    () => solver.solve(nonlinearCantileverWithUdl()).then(toLegacyResult),
    /载荷因子 .* 不是有限数/,
  )
})

/* ───────────────────── 纯板 / 纯膜（plate4 / membrane4）：P4.1 接线 ───────────────────── */

/** 一块水平纯板 / 纯膜（4 结点，XY 平面，轴对齐）；props 可按用例覆盖。 */
function plateMembraneModel(
  type: 'plate4' | 'membrane4' | 'plate4-corotational' | 'membrane4-corotational',
  options: {
    readonly loads?: AnalysisCase['elementLoads']
    readonly cases?: AnalysisCase[]
    readonly props?: Readonly<Record<string, unknown>>
  } = {},
): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [4, 0, 0] },
      { id: 3, coords: [4, 3, 0] },
      { id: 4, coords: [0, 3, 0] },
    ],
    elements: [
      {
        id: 1,
        type,
        nodes: [1, 2, 3, 4],
        props: options.props ?? { E: 3.0e10, nu: 0.2, thickness: 0.2 },
      },
    ],
    // 两个角点固接：接线测试不关心位移，只要模型不是奇异的即可。轴对齐纯板
    // 的其它自由度由内核零刚度自动约束处理（替身不模拟求解，只验证调用）。
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b111111 },
    ],
    cases: options.cases ?? [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        ...(options.loads === undefined ? {} : { elementLoads: options.loads }),
      },
    ],
  }
}

test('求解：plate4 调用 addPlate4（参数逐位正确），不调 addShell4 / addFrame3D', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(plateMembraneModel('plate4')).then(toLegacyResult)

  const model = models[0]!
  assert.equal(model.plates.length, 1)
  assert.equal(model.shells.length, 0, '纯板不能静默走完整壳入口（那会带上膜刚度）')
  assert.equal(model.frames.length, 0)
  const plate = model.plates[0]!
  assert.deepEqual(plate.nodes, [1, 2, 3, 4])
  assert.equal(plate.e, 3.0e10)
  assert.equal(plate.nu, 0.2)
  assert.equal(plate.thickness, 0.2)
  assert.equal(plate.density, 0, 'IR 没给 density 时传 0')
})

test('求解：纯板的法向压力走 addPlate4 的 pressure；面内牵引在适配层显式失败', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver
    .solve(
      plateMembraneModel('plate4', {
        loads: [{ element: 1, components: [0, 0, -5000] }],
      }),
    )
    .then(toLegacyResult)
  assert.equal(models[0]!.plates[0]!.pressure, -5000)

  // 手写 IR 绕过 IR 校验：适配层仍必须显式失败，不能静默丢弃面内分量。
  await assert.rejects(
    () =>
      solver
        .solve(
          plateMembraneModel('plate4', {
            loads: [{ element: 1, components: [800, 0, 0] }],
          }),
        )
        .then(toLegacyResult),
    /纯板|plate4|element-load-component-unsupported|面内牵引/,
  )
})

test('求解：membrane4 调用 addMembrane4，面内牵引在单元加入之后走 setShellMembraneLoad', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver
    .solve(
      plateMembraneModel('membrane4', {
        loads: [{ element: 1, components: [800, 600, 0] }],
      }),
    )
    .then(toLegacyResult)

  const model = models[0]!
  assert.equal(model.membranes.length, 1)
  assert.equal(model.shells.length, 0, '纯膜不能静默走完整壳入口（那会带上弯曲刚度）')
  assert.deepEqual(model.membranes[0]!.nodes, [1, 2, 3, 4])
  assert.deepEqual(
    model.membraneLoads,
    [{ id: 1, q1: 800, q2: 600 }],
    '面内牵引 q1/q2 必须逐位传给内核',
  )
  assert.deepEqual(
    model.shellCallOrder,
    ['addMembrane4', 'setShellMembraneLoad'],
    '内核要求单元先存在',
  )
})

test('求解：纯膜的法向压力在适配层显式失败（不静默丢掉）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    () =>
      solver
        .solve(
          plateMembraneModel('membrane4', {
            loads: [{ element: 1, components: [0, 0, -5000] }],
          }),
        )
        .then(toLegacyResult),
    /纯膜|membrane4|element-load-component-unsupported|法向压力/,
  )
})

/* ───────────────── 三角板 / 三角膜（plate3 / membrane3）：P4.2b 接线 ───────────────── */

/** 一块水平三角纯板 / 纯膜（3 结点，XY 平面，轴对齐）。 */
function trianglePlateMembraneModel(
  type: 'plate3' | 'membrane3' | 'plate3-corotational' | 'membrane3-corotational',
  options: {
    readonly loads?: AnalysisCase['elementLoads']
    readonly cases?: AnalysisCase[]
    readonly props?: Readonly<Record<string, unknown>>
  } = {},
): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [4, 0, 0] },
      { id: 3, coords: [0, 3, 0] },
    ],
    elements: [
      {
        id: 1,
        type,
        nodes: [1, 2, 3],
        props: options.props ?? { E: 3.0e10, nu: 0.2, thickness: 0.2 },
      },
    ],
    // 两个角点固接：接线测试不关心位移，只要模型不是奇异的即可。
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b111111 },
    ],
    cases: options.cases ?? [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        ...(options.loads === undefined ? {} : { elementLoads: options.loads }),
      },
    ],
  }
}

test('求解：plate3 调用 addPlate3（3 结点 / 参数逐位正确），不调 addPlate4 / addShell3', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(trianglePlateMembraneModel('plate3')).then(toLegacyResult)

  const model = models[0]!
  assert.equal(model.plates3.length, 1)
  assert.equal(model.plates.length, 0, '三角板不能静默走四边形 plate4 入口')
  assert.equal(model.shells.length, 0)
  assert.equal(model.plates3[0]!.nodes.length, 3)
  assert.deepEqual(model.plates3[0]!.nodes, [1, 2, 3])
  assert.equal(model.plates3[0]!.e, 3.0e10)
  assert.equal(model.plates3[0]!.nu, 0.2)
  assert.equal(model.plates3[0]!.thickness, 0.2)
  assert.equal(model.plates3[0]!.density, 0, 'IR 没给 density 时传 0')
  assert.equal(model.plates3[0]!.pressure, undefined)
})

test('求解：plate3 法向压力走 pressure；面内牵引在适配层显式失败', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver
    .solve(
      trianglePlateMembraneModel('plate3', {
        loads: [{ element: 1, components: [0, 0, -5000] }],
      }),
    )
    .then(toLegacyResult)
  assert.equal(models[0]!.plates3[0]!.pressure, -5000)

  await assert.rejects(
    () =>
      solver
        .solve(
          trianglePlateMembraneModel('plate3', {
            loads: [{ element: 1, components: [800, 0, 0] }],
          }),
        )
        .then(toLegacyResult),
    /纯板|plate3|element-load-component-unsupported|面内牵引/,
  )
})

test('求解：membrane3 调用 addMembrane3，面内牵引在单元加入之后走 setShellMembraneLoad', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver
    .solve(
      trianglePlateMembraneModel('membrane3', {
        loads: [{ element: 1, components: [800, 600, 0] }],
      }),
    )
    .then(toLegacyResult)

  const model = models[0]!
  assert.equal(model.membranes3.length, 1)
  assert.equal(model.membranes.length, 0, '三角膜不能静默走四边形 membrane4 入口')
  assert.deepEqual(model.membranes3[0]!.nodes, [1, 2, 3])
  assert.deepEqual(model.membraneLoads, [{ id: 1, q1: 800, q2: 600 }])
  assert.deepEqual(model.shellCallOrder, ['addMembrane3', 'setShellMembraneLoad'], '内核要求单元先存在')

  // 法向压力：纯三角膜无横向刚度，适配层显式失败。
  await assert.rejects(
    () =>
      solver
        .solve(
          trianglePlateMembraneModel('membrane3', {
            loads: [{ element: 1, components: [0, 0, -5000] }],
          }),
        )
        .then(toLegacyResult),
    /纯膜|membrane3|element-load-component-unsupported|法向压力/,
  )
})

test('求解：plate3-corotational 走 addPlate3Corotational（参数逐位正确，含 pressure）', async () => {
  const { module, models } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  await solver
    .solve(
      trianglePlateMembraneModel('plate3-corotational', {
        cases: corotationalPlateCase([{ element: 1, components: [0, 0, -5000] }]),
        props: { E: 200e9, nu: 0.3, thickness: 0.2, density: 7850 },
      }),
    )
    .then(toLegacyResult)
  const model = models[0]!
  assert.equal(model.corotationalPlates3.length, 1)
  assert.equal(model.corotationalPlates.length, 0, '三角共旋板不能静默走四边形共旋入口')
  const plate = model.corotationalPlates3[0]!
  assert.deepEqual(plate.nodes, [1, 2, 3])
  assert.equal(plate.e, 200e9)
  assert.equal(plate.nu, 0.3)
  assert.equal(plate.thickness, 0.2)
  assert.equal(plate.density, 7850)
  assert.equal(plate.pressure, -5000)
})

test('求解：membrane3-corotational 走 addMembrane3Corotational + setShellMembraneLoad', async () => {
  const { module, models } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  await solver
    .solve(
      trianglePlateMembraneModel('membrane3-corotational', {
        cases: corotationalPlateCase([{ element: 1, components: [800, 600, 0] }]),
      }),
    )
    .then(toLegacyResult)
  const model = models[0]!
  assert.equal(model.corotationalMembranes3.length, 1)
  assert.equal(model.corotationalMembranes.length, 0)
  assert.deepEqual(model.corotationalMembranes3[0]!.nodes, [1, 2, 3])
  assert.deepEqual(model.membraneLoads, [{ id: 1, q1: 800, q2: 600 }])
})

test('求解：三角板 / 膜的路径门禁——线性版不进非线性、共旋版不进线性', async () => {
  const { module } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    () =>
      solver
        .solve(
          trianglePlateMembraneModel('plate3', {
            cases: corotationalPlateCase(),
          }),
        )
        .then(toLegacyResult),
    /线性三角纯板|非线性装配|NOT_IMPLEMENTED/,
  )
  await assert.rejects(
    () =>
      solver
        .solve(trianglePlateMembraneModel('plate3-corotational'))
        .then(toLegacyResult),
    /共旋三角纯板|本次分析不是|nonlinear-static/,
  )
})

test('求解：旧产物没有 addPlate3 / addMembrane3 时显式提示升级（不静默换入口）', async () => {
  const { module } = makeFakeModule({ withTrianglePlateMembrane: false })
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    () => solver.solve(trianglePlateMembraneModel('plate3')).then(toLegacyResult),
    /addPlate3|升级并重建/,
  )
  await assert.rejects(
    () =>
      solver
        .solve(
          trianglePlateMembraneModel('membrane3', {
            loads: [{ element: 1, components: [800, 0, 0] }],
          }),
        )
        .then(toLegacyResult),
    /addMembrane3|升级并重建/,
  )
})

test('求解：三角面结果的 autoLocalAxes 同样映射到 CaseResult（倾斜面 + 3 结点单元）', async () => {
  const axes = new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1])
  const autoLocalAxes = { nodes: Uint32Array.from([2]), axes }
  const { module } = makeFakeModule({ autoLocalAxes })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(trianglePlateMembraneModel('plate3')).then(toLegacyResult)
  assert.deepEqual(result.cases['恒载']?.autoLocalAxes, [{ node: 2, axes: Array.from(axes) }])
})

/** P4.2 非线性静力工况（共旋板 / 膜的合法路径）。 */
function corotationalPlateCase(
  loads?: AnalysisCase['elementLoads'],
): AnalysisCase[] {
  return [
    {
      name: '非线性',
      type: 'nonlinear-static',
      spec: {
        type: 'nonlinear-static',
        numSteps: 4,
        tolerance: 1e-6,
        maxIterations: 20,
        loadApplication: 'full',
      },
      ...(loads === undefined ? {} : { elementLoads: loads }),
    },
  ]
}

test('求解：plate4-corotational 走 addPlate4Corotational（参数逐位正确，含 pressure）', async () => {
  const { module, models } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  await solver
    .solve(
      plateMembraneModel('plate4-corotational', {
        cases: corotationalPlateCase([{ element: 1, components: [0, 0, -5000] }]),
        props: { E: 200e9, nu: 0.3, thickness: 0.2, density: 7850 },
      }),
    )
    .then(toLegacyResult)

  const model = models[0]!
  assert.equal(model.corotationalPlates.length, 1)
  assert.equal(model.plates.length, 0, '共旋纯板不能静默走线性 addPlate4（会丢掉大位移）')
  assert.equal(model.corotationalMembranes.length, 0)
  const plate = model.corotationalPlates[0]!
  assert.deepEqual(plate.nodes, [1, 2, 3, 4])
  assert.equal(plate.e, 200e9)
  assert.equal(plate.nu, 0.3)
  assert.equal(plate.thickness, 0.2)
  assert.equal(plate.density, 7850)
  assert.equal(plate.pressure, -5000, '法向压力必须传给共旋纯板（死荷载）')
})

test('求解：membrane4-corotational 走 addMembrane4Corotational + setShellMembraneLoad', async () => {
  const { module, models } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  await solver
    .solve(
      plateMembraneModel('membrane4-corotational', {
        cases: corotationalPlateCase([{ element: 1, components: [800, 600, 0] }]),
        props: { E: 200e9, nu: 0.3, thickness: 0.1, density: 7850 },
      }),
    )
    .then(toLegacyResult)

  const model = models[0]!
  assert.equal(model.corotationalMembranes.length, 1)
  assert.equal(model.membranes.length, 0, '共旋纯膜不能静默走线性 addMembrane4')
  assert.deepEqual(model.corotationalMembranes[0]!.nodes, [1, 2, 3, 4])
  assert.equal(model.corotationalMembranes[0]!.density, 7850)
  assert.deepEqual(
    model.membraneLoads,
    [{ id: 1, q1: 800, q2: 600 }],
    '面内牵引 q1/q2 必须逐位传给内核',
  )
  assert.deepEqual(
    model.shellCallOrder,
    ['addMembrane4Corotational', 'setShellMembraneLoad'],
    '内核要求单元先存在',
  )
})

test('求解：共旋纯板 / 纯膜出现在线性静力时显式失败（不静默当线性算）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  for (const type of ['plate4-corotational', 'membrane4-corotational'] as const) {
    await assert.rejects(
      () => solver.solve(plateMembraneModel(type)).then(toLegacyResult),
      /surface-element-analysis-unsupported|共旋/,
    )
  }
})

test('求解：线性纯板 / 膜出现在非线性路径时显式失败（派生应换共旋版）', async () => {
  const { module } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  for (const type of ['plate4', 'membrane4'] as const) {
    await assert.rejects(
      () =>
        solver
          .solve(plateMembraneModel(type, { cases: corotationalPlateCase() }))
          .then(toLegacyResult),
      /线性.*纯板|surface-element-analysis-unsupported|共旋版/,
    )
  }
})

test('求解：autoLocalAxes 映射到 CaseResult（逐结点 / 行主序 9 个数；非空才出现）', async () => {
  const axes = Float64Array.from([
    1, 0, 0,
    0, Math.SQRT1_2, Math.SQRT1_2,
    0, -Math.SQRT1_2, Math.SQRT1_2,
  ])
  const autoLocalAxes = { nodes: Uint32Array.from([2]), axes }
  const { module } = makeFakeModule({ autoLocalAxes })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(plateMembraneModel('plate4')).then(toLegacyResult)
  assert.deepEqual(
    result.cases['恒载']?.autoLocalAxes,
    [{ node: 2, axes: Array.from(axes) }],
    '自动局部基必须按结点合并、数组转普通数组',
  )
})

test('求解：autoLocalAxes 轴对齐模型（空数组）不写键，旧结果序列化不变', async () => {
  const autoLocalAxes = { nodes: new Uint32Array(0), axes: new Float64Array(0) }
  const { module } = makeFakeModule({ autoLocalAxes })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(plateMembraneModel('plate4')).then(toLegacyResult)
  assert.equal(
    Object.hasOwn(result.cases['恒载'] ?? {}, 'autoLocalAxes'),
    false,
    '轴对齐模型不得出现 autoLocalAxes 键',
  )
})

test('求解：autoLocalAxes 形状坏掉时显式失败（不把错位基交给诊断层）', async () => {
  const bad = {
    nodes: Uint32Array.from([1, 2]),
    axes: Float64Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1]),
  }
  const { module } = makeFakeModule({ autoLocalAxes: bad })
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    () => solver.solve(plateMembraneModel('plate4')).then(toLegacyResult),
    /自动局部基长度不一致/,
  )
})

test('求解：模态结果同样映射 autoLocalAxes（P4.2）', async () => {
  const axes = Float64Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1])
  const autoLocalAxes = { nodes: Uint32Array.from([3]), axes }
  const { module } = makeFakeModule({ autoLocalAxes, modal: fakeModalResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver
    .solve(
      plateMembraneModel('membrane4', {
        cases: [
          { name: '模态', type: 'modal', spec: { type: 'modal', numModes: 3, method: 'eigen' } },
        ],
        props: { E: 200e9, nu: 0.3, thickness: 0.1, density: 7850 },
      }),
    )
    .then(toLegacyResult)
  assert.deepEqual(result.modal?.autoLocalAxes, [{ node: 3, axes: Array.from(axes) }])
})

test('求解：纯板 / 纯膜 + 结点局部坐标系（nodeAxes）在装配前显式拒绝（P4.2）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  for (const type of ['plate4', 'membrane4'] as const) {
    const model = plateMembraneModel(type)
    await assert.rejects(
      () =>
        solver
          .solve({
            ...model,
            restraints: [
              { node: 1, fixed: 0b111111 },
              { node: 2, fixed: 0b111111 },
            ],
            nodeAxes: [{ node: 1, axes: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } }],
          })
          .then(toLegacyResult),
      /自动局部基与用户结点局部轴互斥；请去掉 nodeAxes 或改用 shell/,
    )
  }
})

test('求解：静力结果的 autoConstrained 映射到 CaseResult（非空才出现）', async () => {
  const autoConstrained = Uint32Array.from([2, 5, 8])
  const { module } = makeFakeModule({ autoConstrained })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(plateMembraneModel('plate4')).then(toLegacyResult)
  assert.deepEqual(
    [...(result.cases['恒载']?.autoConstrained ?? [])],
    [2, 5, 8],
    'autoConstrained 必须从内核结果转成普通数组交给结果契约',
  )
})

test('求解：模态结果的 autoConstrained 同样映射（P4.1 诊断）', async () => {
  const autoConstrained = Uint32Array.from([0, 1])
  const modal: FemrsModalResult = { ...fakeModalResult(), autoConstrained }
  const { module } = makeFakeModule({ modal })
  const solver = new FemrsSolver({ load: () => module as never })
  const model: AnalysisModel = {
    ...plateMembraneModel('plate4', {
      props: { E: 3.0e10, nu: 0.2, thickness: 0.2, density: 2500 },
    }),
    cases: [
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 3, method: 'eigen' },
      },
    ],
  }
  const result = await solver.solve(model).then(toLegacyResult)
  assert.deepEqual([...(result.modal?.autoConstrained ?? [])], [0, 1])
})

test('求解：纯板 / 纯膜进入非线性 / 时程路径时显式拒绝（IR 或适配层，不静默换 shell）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  const nonlinear: AnalysisModel = {
    ...plateMembraneModel('plate4'),
    cases: [
      {
        name: '非线性',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-6,
          maxIterations: 10,
          loadApplication: 'full',
        },
        forces: [{ node: 3, dof: 2, value: -1000 }],
      },
    ],
  }
  await assert.rejects(
    () => solver.solve(nonlinear).then(toLegacyResult),
    /surface-element-analysis-unsupported|NOT_IMPLEMENTED[\s\S]*纯板/,
  )

  const transient: AnalysisModel = {
    ...plateMembraneModel('membrane4'),
    cases: [
      {
        name: '时程',
        type: 'time-history',
        spec: {
          type: 'time-history',
          method: 'direct',
          linearity: 'linear',
          dt: 0.01,
          steps: 10,
          loads: [{ node: 3, dof: 0, kind: 'const', a: 1 }],
        },
      },
    ],
  }
  await assert.rejects(
    () => solver.solve(transient).then(toLegacyResult),
    /surface-element-analysis-unsupported|NOT_IMPLEMENTED[\s\S]*纯膜/,
  )
})

/* ───────────────── P5.1 实体单元（hex8 / tet4） ───────────────── */

/** 8 结点单位立方体（结点顺序 = 内核 HEX_SIGNS，Jacobian 为正）。 */
const HEX_CUBE_NODES: AnalysisModel['nodes'] = [
  { id: 1, coords: [0, 0, 0] },
  { id: 2, coords: [1, 0, 0] },
  { id: 3, coords: [1, 1, 0] },
  { id: 4, coords: [0, 1, 0] },
  { id: 5, coords: [0, 0, 1] },
  { id: 6, coords: [1, 0, 1] },
  { id: 7, coords: [1, 1, 1] },
  { id: 8, coords: [0, 1, 1] },
]

function hex8Model(
  props: Readonly<Record<string, unknown>> = { E: 200e9, nu: 0.3, density: 7850 },
): AnalysisModel {
  return {
    dofs: 6,
    nodes: HEX_CUBE_NODES,
    elements: [{ id: 1, type: 'hex8', nodes: [1, 2, 3, 4, 5, 6, 7, 8], props }],
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 7, dof: 2, value: -1000 }],
      },
    ],
  }
}

function tet4Model(): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
      { id: 3, coords: [0, 1, 0] },
      { id: 4, coords: [0, 0, 1] },
    ],
    elements: [
      { id: 1, type: 'tet4', nodes: [1, 2, 3, 4], props: { E: 200e9, nu: 0.3, density: 7850 } },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 2, dof: 0, value: 1000 }],
      },
    ],
  }
}

/** 两条 Gauss 点 + 重心的假应力结果（映射 / max 校验用，不追求物理一致）。 */
function fakeHexStress(): readonly unknown[] {
  return [
    {
      element: 1,
      kind: 'hex8',
      points: [
        { xi: -0.577, eta: -0.577, zeta: -0.577, sigma: [1e6, 0, 0, 0, 0, 0], vonMises: 1e6 },
        { xi: 0.577, eta: 0.577, zeta: 0.577, sigma: [3e6, 0, 0, 0, 0, 0], vonMises: 3e6 },
      ],
      centroid: { xi: 0, eta: 0, zeta: 0, sigma: [2e6, 0, 0, 0, 0, 0], vonMises: 2e6 },
    },
  ]
}

test('求解：hex8 调用 addHex8（E / ν / density 逐位），结果映射 solidStresses', async () => {
  const { module, models } = makeFakeModule({ solidStressResult: fakeHexStress() })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(hex8Model()).then(toLegacyResult)

  const model = models[0]!
  assert.equal(model.hex8s.length, 1, 'hex8 必须走 addHex8')
  assert.equal(model.frames.length, 0)
  assert.equal(model.tet4s.length, 0)
  const hex = model.hex8s[0]!
  assert.deepEqual(hex.nodes, [1, 2, 3, 4, 5, 6, 7, 8], '结点顺序必须原样传给内核')
  assert.equal(hex.e, 200e9)
  assert.equal(hex.nu, 0.3)
  assert.equal(hex.density, 7850, 'density 是 addHex8 的必填末位参数')
  assert.deepEqual(model.solidStressCalls, [48], '位移向量长度 = 8 结点 × 6 自由度')

  const stresses = result.cases['恒载']?.solidStresses
  assert.ok(stresses !== undefined, '实体模型必须给出应力结果')
  assert.equal(stresses.length, 1)
  assert.equal(stresses[0]!.element, 1)
  assert.equal(stresses[0]!.kind, 'hex8')
  assert.equal(stresses[0]!.maxVonMises, 3e6, 'maxVonMises = 积分点与重心的最大值')
  assert.equal(stresses[0]!.points.length, 2)
  assert.deepEqual([...stresses[0]!.points[1]!.sigma], [3e6, 0, 0, 0, 0, 0])
})

test('求解：tet4 调用 addTet4（4 结点、E / ν / density 逐位）', async () => {
  const { module, models } = makeFakeModule({
    solidStressResult: [
      {
        element: 1,
        kind: 'tet4',
        points: [{ xi: 0.25, eta: 0.25, zeta: 0.25, sigma: [1e6, 0, 0, 0, 0, 0], vonMises: 1e6 }],
        centroid: { xi: 0, eta: 0, zeta: 0, sigma: [1e6, 0, 0, 0, 0, 0], vonMises: 1e6 },
      },
    ],
  })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(tet4Model()).then(toLegacyResult)
  const model = models[0]!
  assert.equal(model.tet4s.length, 1, 'tet4 必须走 addTet4')
  assert.equal(model.hex8s.length, 0)
  assert.deepEqual(model.tet4s[0]!.nodes, [1, 2, 3, 4])
  assert.equal(model.tet4s[0]!.density, 7850)
  assert.equal(result.cases['恒载']?.solidStresses?.[0]?.kind, 'tet4')
})

test('求解：有实体单元但 wasm 缺 addHex8 / addTet4 → 显式提示升级', async () => {
  const { module } = makeFakeModule({ withSolidElements: false })
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    () => solver.solve(hex8Model()).then(toLegacyResult),
    /没有\s*`addHex8`\s*入口[\s\S]*升级/,
  )
  await assert.rejects(
    () => solver.solve(tet4Model()).then(toLegacyResult),
    /没有\s*`addTet4`\s*入口[\s\S]*升级/,
  )
})

test('求解：有实体单元但 wasm 缺 solidStresses → 显式提示升级（不静默不给应力）', async () => {
  const { module } = makeFakeModule({ withSolidStresses: false })
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    () => solver.solve(hex8Model()).then(toLegacyResult),
    /没有\s*`solidStresses`\s*入口[\s\S]*升级/,
  )
})

test('求解：solidStresses 结果缺单元 / 重复 / 类型不符 → 显式失败', async () => {
  const { module: missing } = makeFakeModule({ solidStressResult: [] })
  await assert.rejects(
    () => new FemrsSolver({ load: () => missing as never }).solve(hex8Model()),
    /没有返回实体单元 1[\s\S]*覆盖模型的全部可恢复应力实体单元/,
  )

  const duplicate = [...fakeHexStress(), ...fakeHexStress()]
  const { module: dup } = makeFakeModule({ solidStressResult: duplicate })
  await assert.rejects(
    () => new FemrsSolver({ load: () => dup as never }).solve(hex8Model()),
    /重复返回单元 1/,
  )

  const wrongKind = [
    {
      element: 1,
      kind: 'tet4',
      points: [{ xi: 0, eta: 0, zeta: 0, sigma: [0, 0, 0, 0, 0, 0], vonMises: 0 }],
      centroid: { xi: 0, eta: 0, zeta: 0, sigma: [0, 0, 0, 0, 0, 0], vonMises: 0 },
    },
  ]
  const { module: wrong } = makeFakeModule({ solidStressResult: wrongKind })
  await assert.rejects(
    () => new FemrsSolver({ load: () => wrong as never }).solve(hex8Model()),
    /标成 tet4[\s\S]*模型里它是 hex8/,
  )
})

test('求解：线性实体 + 非线性静力 → IR 校验显式拒绝（点名 hex8-tl / 不静默降级）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = mutable(hex8Model())
  model.cases = [
    {
      name: '非线性',
      type: 'nonlinear-static',
      spec: { type: 'nonlinear-static' },
    } as never,
  ]
  await assert.rejects(
    () => solver.solve(model).then(toLegacyResult),
    /solid-linear-element-in-nonlinear[\s\S]*hex8-tl/,
  )
})

test('求解：实体 + 分布荷载 / 实体结点转动荷载 → IR 校验显式拒绝', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  const hexForLoad = hex8Model()
  const withElementLoad: AnalysisModel = {
    ...hexForLoad,
    cases: [
      {
        ...hexForLoad.cases![0]!,
        elementLoads: [{ element: 1, components: [0, 0, -1000] }],
      } as never,
    ],
  }
  await assert.rejects(
    () => solver.solve(withElementLoad).then(toLegacyResult),
    /solid-element-load-unsupported[\s\S]*结点力/,
  )

  // 只有实体单元的结点上加转动分量（dof >= 3）。
  const hexForMoment = hex8Model()
  const withMoment: AnalysisModel = {
    ...hexForMoment,
    cases: [
      {
        ...hexForMoment.cases![0]!,
        forces: [{ node: 7, dof: 4, value: 1000 }],
      } as never,
    ],
  }
  await assert.rejects(
    () => solver.solve(withMoment).then(toLegacyResult),
    /solid-rotational-load-unsupported[\s\S]*平动/,
  )
})

test('求解：实体 E / ν 非法 → 显式失败（不让 NaN / 退化刚度进内核）', async () => {
  const { module } = makeFakeModule({ solidStressResult: fakeHexStress() })
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    () => solver.solve(hex8Model({ E: 0, nu: 0.3, density: 0 })).then(toLegacyResult),
    /弹性模量 E=0 非法/,
  )
  await assert.rejects(
    () => solver.solve(hex8Model({ E: 200e9, nu: 0.5, density: 0 })).then(toLegacyResult),
    /泊松比 nu=0\.5 非法/,
  )
})

test('求解：没有实体单元时不调用 solidStresses、结果不带该键', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(beamAlongX()).then(toLegacyResult)
  assert.equal(models[0]!.solidStressCalls.length, 0)
  assert.equal('solidStresses' in (result.cases['恒载'] ?? {}), false)
})

/* ─────────────── P5.2 适配层参数映射 ─────────────── */

test('求解 P5.2：hex8-tl 走 addHex8TL；面压力按面求和后逐面调用；MPC 逐自由度 addMPC', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model: AnalysisModel = {
    dofs: 6,
    nodes: HEX_CUBE_NODES,
    elements: [
      {
        id: 1,
        type: 'hex8-tl',
        nodes: [1, 2, 3, 4, 5, 6, 7, 8],
        props: { E: 200e9, nu: 0.3, density: 7850 },
      },
    ],
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 7, fixed: 0b000111 },
    ],
    // 只绑 3 平动；逐自由度展开成 3 条 addMPC。
    mpcs: [{ master: 1, slave: 2, dofs: [0, 1, 2] }],
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 7, dof: 2, value: -1000 }],
        // 同一面两条 → 覆盖语义的内核入口只能调一次（q 相加）。
        facePressures: [
          { element: 1, face: 6, q: 1e6 },
          { element: 1, face: 6, q: 0.5e6 },
          { element: 1, face: 3, q: -2e5 },
        ],
      },
    ],
  }
  await solver.solve(model)
  const recorded = models[0]!
  assert.equal(recorded.hex8tls.length, 1, 'hex8-tl 必须走 addHex8TL')
  assert.equal(recorded.hex8tls[0]?.e, 200e9)
  assert.equal(recorded.hex8tls[0]?.nu, 0.3)
  assert.equal(recorded.hex8tls[0]?.density, 7850)
  assert.equal(recorded.hex8s.length, 0, 'hex8-tl 不能误调 addHex8')
  // 面压力：面 6 两条求和成 1.5e6，面 3 一条；顺序按 IR。
  assert.deepEqual(
    [...recorded.facePressures].sort((left, right) => left.face - right.face),
    [
      { id: 1, face: 3, q: -2e5 },
      { id: 1, face: 6, q: 1.5e6 },
    ],
  )
  // MPC：每个自由度一条 addMPC，u_slave = u_master。
  assert.equal(recorded.mpcs.length, 3)
  for (const [index, dof] of [0, 1, 2].entries()) {
    const mpc = recorded.mpcs[index]!
    assert.equal(mpc.slave, 2)
    assert.equal(mpc.slaveComp, dof)
    assert.deepEqual(mpc.masters, [1])
    assert.deepEqual(mpc.masterComps, [dof])
    assert.deepEqual(mpc.coefs, [1])
    assert.equal(mpc.rhs, 0)
  }
})

test('求解 P5.2：线性实体温度走 setSolidTemperature(dtUniform, alpha)', async () => {
  const { module, models } = makeFakeModule({ solidStressResult: fakeHexStress() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = hex8Model()
  const model: AnalysisModel = {
    ...base,
    cases: [
      {
        ...base.cases![0]!,
        temperatureLoads: [{ element: 1, dtUniform: 20, alpha: 1.2e-5 }],
      } as AnalysisCase,
    ],
  }
  await solver.solve(model)
  assert.deepEqual(models[0]!.solidTemperatures, [
    { id: 1, dtUniform: 20, alpha: 1.2e-5 },
  ])
  // 不能误调通用的 setElementTemperature（实体只有 setSolidTemperature 入口）。
  assert.equal(models[0]!.temperatures.length, 0)
})

/* ────────────────── P5.2b：材料非线性 hex8-j2 ────────────────── */

/** 材料非线性实体的非线性结果：8 结点 × 6 自由度 = 48 个位移。 */
function fakeJ2NonlinearResult(
  overrides: Partial<FemrsNonlinearResult> = {},
): FemrsNonlinearResult {
  return fakeNonlinearResult({
    displacements: new Float64Array(48),
    ...overrides,
  })
}

/** 一个 hex8_j2 单元的应力结果：塑性点带 εp / plastic。 */
function fakeJ2Stress(): readonly unknown[] {
  return [
    {
      element: 1,
      kind: 'hex8_j2',
      points: [
        {
          xi: -0.577,
          eta: -0.577,
          zeta: -0.577,
          sigma: [-2.35e8, 0, 0, 0, 0, 0],
          vonMises: 2.35e8,
          equivalentPlasticStrain: 0.002,
          plastic: true,
        },
        {
          xi: 0.577,
          eta: 0.577,
          zeta: 0.577,
          sigma: [-1e8, 0, 0, 0, 0, 0],
          vonMises: 1e8,
          equivalentPlasticStrain: 0,
          plastic: false,
        },
      ],
      centroid: {
        xi: 0,
        eta: 0,
        zeta: 0,
        sigma: [-1.68e8, 0, 0, 0, 0, 0],
        vonMises: 1.68e8,
        equivalentPlasticStrain: 0.001,
        plastic: true,
      },
    },
  ]
}

/** 材料非线性模型：一个 hex8-j2 单元 + 一条 material nonlinear-static 工况。 */
function j2Model(patch: Partial<AnalysisModel> = {}): AnalysisModel {
  return {
    dofs: 6,
    nodes: HEX_CUBE_NODES,
    elements: [
      {
        id: 1,
        type: 'hex8-j2',
        nodes: [1, 2, 3, 4, 5, 6, 7, 8],
        props: { E: 200e9, nu: 0.3, fy: 235e6, hardening: 2e9, density: 7850 },
      },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [
      {
        name: '恒载',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-8,
          maxIterations: 50,
          loadApplication: 'full',
          nonlinearity: 'material',
        },
        forces: [{ node: 7, dof: 2, value: -1000 }],
      },
    ],
    ...patch,
  } as AnalysisModel
}

test('求解 P5.2b：hex8-j2 走 addHex8J2（E/ν/fy/H/density 逐位），不误调 hex8 / hex8-tl', async () => {
  const { module, models } = makeFakeModule({
    nonlinear: fakeJ2NonlinearResult(),
    solidStressResult: fakeJ2Stress(),
  })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(j2Model()).then(toLegacyResult)

  const model = models[0]!
  assert.equal(model.hex8j2s.length, 1, '材料非线性实体必须走 addHex8J2')
  assert.equal(model.hex8s.length, 0, 'hex8-j2 不能误调 addHex8')
  assert.equal(model.hex8tls.length, 0, 'hex8-j2 不能误调 addHex8TL')
  const j2 = model.hex8j2s[0]!
  assert.deepEqual(j2.nodes, [1, 2, 3, 4, 5, 6, 7, 8], '结点顺序必须原样传给内核')
  assert.equal(j2.e, 200e9)
  assert.equal(j2.nu, 0.3)
  assert.equal(j2.fy, 235e6)
  assert.equal(j2.hardening, 2e9)
  assert.equal(j2.density, 7850)
  // 非线性路径用收敛位移（48 = 8 结点 × 6 自由度）恢复塑性应力。
  assert.deepEqual(model.solidStressCalls, [48])

  const stresses = result.cases['恒载']?.solidStresses
  assert.ok(stresses !== undefined, '材料非线性结果必须给出应力')
  assert.equal(stresses[0]!.kind, 'hex8_j2')
  assert.equal(stresses[0]!.maxEquivalentPlasticStrain, 0.002)
  assert.equal(stresses[0]!.plastic, true)
  assert.equal(stresses[0]!.points[0]!.plastic, true)
  assert.equal(stresses[0]!.points[1]!.plastic, false)
  assert.equal(stresses[0]!.points[1]!.equivalentPlasticStrain, 0)
})

test('求解 P5.2b：hex8-j2 进线性静力 / 模态 → 显式拒绝（不静默按弹性 / 几何算）', async () => {
  const solver = () =>
    new FemrsSolver({ load: () => makeFakeModule().module as never })
  for (const loadCase of [
    { name: '恒载', type: 'linear-static', spec: { type: 'linear-static' } },
    { name: '模态', type: 'modal', spec: { type: 'modal', numModes: 3 } },
  ] as const) {
    await assert.rejects(
      solver().solve(
        j2Model({ cases: [loadCase as unknown as AnalysisCase] }),
      ),
      /hex8[-_]?j2|材料非线性/,
    )
  }
})

test('求解 P5.2b：hex8_tl 与 hex8_j2 混用 → 显式拒绝（几何 + 材料耦合未做）', async () => {
  const solver = new FemrsSolver({
    load: () => makeFakeModule({ nonlinear: fakeJ2NonlinearResult() }).module as never,
  })
  const mixed = j2Model({
    elements: [
      ...j2Model().elements,
      { id: 2, type: 'hex8-tl', nodes: [1, 2, 3, 4, 5, 6, 7, 8], props: { E: 200e9, nu: 0.3 } },
    ],
  })
  await assert.rejects(solver.solve(mixed), /几何 \+ 材料耦合|hex8-tl|hex8-j2/)
})

test('求解 P5.2b：wasm 产物缺 addHex8J2 → 显式提示升级（不静默退回其它实体）', async () => {
  const { module } = makeFakeModule({
    nonlinear: fakeJ2NonlinearResult(),
    withJ2Element: false,
  })
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    solver.solve(j2Model()),
    /addHex8J2[\s\S]*升级/,
  )
})

/* ───────────── Batch 3 回归：deriveFemrsRequirements / cable / staged / chain ───────────── */

test('deriveFemrsRequirements：query.catenary* 只在非阶段 linear / nonlinear / p-delta 要求', () => {
  const cableModel: AnalysisModel = {
    dofs: 3,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [10, 0, 0] },
    ],
    elements: [{ id: 1, type: 'cable', nodes: [1, 2], props: { E: 2e11, A: 1e-3, prestrain: -0.001 } }],
    restraints: [
      { node: 1, fixed: 0b111 },
      { node: 2, fixed: 0b111 },
    ],
    cases: [],
  }
  for (const [analyses, staged, expectQuery] of [
    [['nonlinear-static'], true, false],
    [['modal'], false, false],
    [['buckling'], false, false],
    [['time-history'], false, false],
    [['arc-length'], false, false],
    [['linear'], false, true],
    [['nonlinear-static'], false, true],
    [['p-delta'], false, true],
  ] as const) {
    const req = deriveFemrsRequirements(cableModel, [...analyses], { staged })
    assert.ok(req.features.includes('kernel-element.catenary-cable'))
    assert.equal(req.features.includes('query.catenary'), expectQuery, `${analyses.join(',')} staged=${staged}`)
    assert.equal(req.features.includes('query.catenary-shape'), expectQuery, `${analyses.join(',')} staged=${staged}`)
  }
})

function recordingCableBackend(
  recordedOps: FemrsOp[][],
  options: { readonly nNodes?: number; readonly nElements?: number; readonly withAdvancedStagedOps?: boolean } = {},
): FemrsBackend {
  const nNodes = options.nNodes ?? 2
  const nElements = options.nElements ?? 1
  const dofs = 3 * nNodes
  const fakeCatenaryTarget = {
    addNode() {},
    fixNode() {},
    beginStage() {},
    addFrame3DCorotational() {},
    addFrame3DPlastic() {},
    addTrussCorotational() {},
    addCatenaryCableFromStrain() {},
    setCatenaryDistributedLoad() {},
    addShell3() {},
    addShell4() {},
    setShellMembraneLoad() {},
    setFrameLoad() {},
    addLoad() {},
    ...(options.withAdvancedStagedOps
      ? {
          clearCatenaryLineLoads() {},
          addCatenaryLineLoad() {},
          clearCatenaryPointLoads() {},
          addCatenaryPointLoad() {},
          setCatenaryTemperature() {},
        }
      : {}),
  } as never
  return {
    kind: 'wasm',
    async ensureReady() {
      return {
        kind: 'wasm' as const,
        kernelVersion: '0.3.1',
        capabilities: {
          analysis: ['linear', 'nonlinear', 'pdelta', 'staged-nonlinear'],
          elements: ['cable', 'frame3d-corotational', 'shell3', 'shell4'],
          features: [
            'gravity',
            'staged',
            'result.element-forces',
            'result.staged',
            'kernel-element.catenary-cable',
            'query.catenary',
            'query.catenary-shape',
          ],
        },
      }
    },
    createModel: (ndf) => {
      const m = createModelRecorder(ndf)
      recordedOps.push(m.program.ops as FemrsOp[])
      return m
    },
    createStagedModel: (ndf) => {
      const s = createStagedModelRecorder(ndf, fakeCatenaryTarget)
      recordedOps.push(s.program.ops as FemrsOp[])
      return s
    },
    async solve(request) {
      if (request.call.analysis === 'staged-nonlinear') {
        const elementIds = new Uint32Array(nElements * 2)
        const elementForceOffsets = new Uint32Array(nElements * 2 + 1)
        const elementForceBases: ('local' | 'global')[] = []
        const elementForceTypes: string[] = []
        for (let stageIdx = 0; stageIdx < 2; stageIdx++) {
          for (let elemIdx = 0; elemIdx < nElements; elemIdx++) {
            const slot = stageIdx * nElements + elemIdx
            elementIds[slot] = elemIdx + 1
            elementForceOffsets[slot + 1] = (slot + 1) * 6
            elementForceBases.push('global')
            elementForceTypes.push('cable')
          }
        }
        return {
          analysis: 'staged-nonlinear',
          result: {
            dofs,
            stageCount: 2,
            displacements: new Float64Array(dofs * 2),
            reactions: new Float64Array(dofs * 2),
            finalDisplacements: new Float64Array(dofs),
            finalReactions: new Float64Array(dofs),
            iterations: new Uint32Array([1, 1]),
            activated: new Uint32Array(Array.from({ length: nElements }, (_, i) => i + 1)),
            activatedOffsets: new Uint32Array([0, nElements, nElements]),
            elementForces: new Float64Array(nElements * 2 * 6),
            elementForceOffsets,
            elementForceStageOffsets: new Uint32Array([0, nElements, nElements * 2]),
            elementIds,
            elementForceBases,
            elementForceTypes,
            converged: true,
          },
        }
      }
      if (request.call.analysis === 'p-delta') {
        return {
          analysis: 'p-delta',
          result: {
            displacements: new Float64Array(dofs),
            reactions: new Float64Array(dofs),
            springForces: new Float64Array(dofs),
            elementForces: new Float64Array(nElements * 6),
            elementForceOffsets: new Uint32Array(
              Array.from({ length: nElements + 1 }, (_, i) => i * 6),
            ),
            elementIds: new Uint32Array(Array.from({ length: nElements }, (_, i) => i + 1)),
            iterations: 1,
            converged: true,
            nearCritical: false,
            iterationHistory: new Float64Array([1e-12]),
          },
        }
      }
      return {
        analysis: 'linear',
        result: {
          displacements: new Float64Array(dofs),
          reactions: new Float64Array(dofs),
          mass: new Float64Array(dofs),
          nDofs: dofs,
          nSystemDofs: dofs,
          autoConstrained: new Uint32Array(0),
        },
      }
    },
    async query(request) {
      if (request.kind === 'catenary') {
        return {
          kind: 'catenary',
          values: [
            {
              element: 1,
              endForce1: [-100, 0, -50],
              endForce2: [100, 0, 50],
              tension1: 111.8,
              tension2: 111.8,
              minTension: 100,
              slack: false,
            },
          ],
        }
      }
      if (request.kind === 'catenary-shape') {
        const ids = request.catenaryElementIds ?? [1]
        const nPts = request.pointsPerElement ?? 21
        const pts = new Float64Array(nPts * 3)
        return {
          kind: 'catenary-shape',
          values: ids.map((id) => ({ element: id, points: pts })),
        }
      }
      throw new Error(`unexpected query ${request.kind}`)
    },
  }
}

test('linear 与 p-delta 路径含 cable 时填充 catenaryForces 与 catenaryShapes', async () => {
  const cableBase = {
    dofs: 3,
    nodes: [
      { id: 1, coords: [0, 0, 0] as const },
      { id: 2, coords: [10, 0, 0] as const },
    ],
    elements: [
      { id: 1, type: 'cable', nodes: [1, 2], props: { E: 2e11, A: 1e-3, prestrain: -0.001 } },
    ],
    restraints: [
      { node: 1, fixed: 0b111 },
      { node: 2, fixed: 0b111 },
    ],
  }
  for (const [name, type, spec] of [
    ['线性', 'linear-static', { type: 'linear-static' }],
    [
      '二阶',
      'nonlinear-static',
      {
        type: 'nonlinear-static',
        numSteps: 10,
        tolerance: 1e-8,
        maxIterations: 50,
        loadApplication: 'full',
        solution: 'p-delta',
        pDelta: { maxIterations: 10, tolerance: 1e-6 },
      },
    ],
  ] as const) {
    const ops: FemrsOp[][] = []
    const backend = recordingCableBackend(ops)
    const solver = new FemrsSolver({ backends: [backend] })
    const res = await solver.solve({
      ...cableBase,
      cases: [{ name, type, spec } as unknown as AnalysisCase],
    })
    const cr = staticResultOf(res.cases[name]!)!
    assert.equal(cr.catenaryForces?.length, 1, `${type} 必须带 catenaryForces`)
    assert.equal(cr.catenaryShapes?.length, 1, `${type} 必须带 catenaryShapes`)
  }
})

test('solveStaged 按 gravityElements 过滤新激活单元密度，并在全部排除时传 beginStage(0)', async () => {
  const ops: FemrsOp[][] = []
  const backend = recordingCableBackend(ops, { nNodes: 3, nElements: 2 })
  const solver = new FemrsSolver({ backends: [backend] })
  const stageModel: AnalysisModel = {
    dofs: 3,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [5, 0, 0] },
      { id: 3, coords: [10, 0, 0] },
    ],
    elements: [
      { id: 1, type: 'cable', nodes: [1, 2], props: { E: 2e11, A: 1e-3, prestrain: -0.001, density: 7850 } },
      { id: 2, type: 'cable', nodes: [2, 3], props: { E: 2e11, A: 1e-3, prestrain: -0.001, density: 7850 } },
    ],
    restraints: [
      { node: 1, fixed: 0b111 },
      { node: 3, fixed: 0b111 },
    ],
    cases: [
      {
        name: '阶段0',
        type: 'nonlinear-static',
        spec: { type: 'nonlinear-static', numSteps: 2, tolerance: 1e-8, maxIterations: 30, loadApplication: 'full' },
        gravity: 1,
        gravityElements: [1],
      } as unknown as AnalysisCase,
    ],
  }
  await solver.solveStaged({
    model: stageModel,
    stages: [
      { name: '阶段0', model: stageModel },
      { name: '阶段1', model: { ...stageModel, cases: [] } },
    ],
  })
  const cableAdds = ops[0]!.filter((op) => op.op === 'addCatenaryCableFromStrain')
  assert.equal(cableAdds.length, 2)
  assert.equal(cableAdds[0]!.args[6], 7850, '入列元素保留密度')
  assert.equal(cableAdds[1]!.args[6], 0, '未入列元素在阶段装配时密度必须置 0')
})

test('solveChain（nonlinear）正确传递链头索自重与分布荷载，并显式拒绝后续步增加索荷载', async () => {
  const ops: FemrsOp[][] = []
  const backend = recordingCableBackend(ops)
  const solver = new FemrsSolver({ backends: [backend] })
  const baseModel = {
    dofs: 3,
    nodes: [
      { id: 1, coords: [0, 0, 0] as const },
      { id: 2, coords: [10, 0, 0] as const },
    ],
    elements: [
      { id: 1, type: 'cable', nodes: [1, 2], props: { E: 2e11, A: 1e-3, prestrain: -0.001, density: 7850 } },
    ],
    restraints: [
      { node: 1, fixed: 0b111 },
      { node: 2, fixed: 0b111 },
    ],
  }
  const spec = { type: 'nonlinear-static', numSteps: 4, tolerance: 1e-8, maxIterations: 40, loadApplication: 'full' } as const

  // 1. 链头允许索自重 + 全局均布荷载（不经 frameDeadLoadOf 误折算）
  await solver.solveChain({
    model: {
      ...baseModel,
      cases: [
        {
          name: '恒载',
          type: 'nonlinear-static',
          spec,
          gravity: 1,
          elementLoads: [{ element: 1, components: [0, 0, -200] }],
        },
        {
          name: '工况2',
          type: 'nonlinear-static',
          spec,
          continuesFrom: '恒载',
          forces: [{ node: 2, dof: 2, value: -100 }],
        },
      ],
    },
    caseNames: ['恒载', '工况2'],
  })
  const beginStages = ops[0]!.filter((op) => op.op === 'beginStage')
  assert.ok((beginStages[0]!.args[0] as number) > 0, '链头索自重必须传给 stage 0 beginStage')
  assert.equal(beginStages[1]!.args[0], 0, '后续步 stage 1 beginStage 应为 0')
  const catLoads = ops[0]!.filter((op) => op.op === 'setCatenaryDistributedLoad')
  assert.equal(catLoads.length, 1)
  assert.deepEqual(catLoads[0]!.args, [1, 0, 0, -200, true])

  // 2. 后续步（index > 0）带 gravity / cable elementLoads / elementPointLoads / temperatureLoads 均显式拒绝
  for (const badStep of [
    { name: '后续步', type: 'nonlinear-static', spec, continuesFrom: '恒载', gravity: 1 },
    {
      name: '后续步',
      type: 'nonlinear-static',
      spec,
      continuesFrom: '恒载',
      elementLoads: [{ element: 1, components: [0, 0, -100] }],
    },
    {
      name: '后续步',
      type: 'nonlinear-static',
      spec,
      continuesFrom: '恒载',
      elementPointLoads: [{ element: 1, atFraction: 0.5, frame: 'global', components: [0, 0, -100] }],
    },
    {
      name: '后续步',
      type: 'nonlinear-static',
      spec,
      continuesFrom: '恒载',
      temperatureLoads: [{ element: 1, dtUniform: 10, alpha: 1.2e-5 }],
    },
  ]) {
    await assert.rejects(
      solver.solveChain({
        model: {
          ...baseModel,
          cases: [
            { name: '恒载', type: 'nonlinear-static', spec },
            badStep as unknown as AnalysisCase,
          ],
        },
        caseNames: ['恒载', '后续步'],
      }),
      /非线性续算链/,
    )
  }
})

test('非线性静力：stepLoadFactors / stepDisplacements 透传为逐荷载步 stepHistory', async () => {
  const row0 = new Float64Array(12)
  row0[2] = -0.25
  const row1 = new Float64Array(12)
  row1[2] = -0.5
  const flat = new Float64Array(24)
  flat.set(row0, 0)
  flat.set(row1, 12)
  const { module } = makeFakeModule({
    nonlinear: fakeNonlinearResult({
      stepLoadFactors: Float64Array.from([0.5, 1]),
      stepDisplacements: flat,
    }),
  })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(nonlinearCantileverModel()).then(toLegacyResult)
  const outcome = result.nonlinear
  assert.ok(outcome !== undefined)
  assert.equal(outcome.stepHistory?.length, 2)
  assert.deepEqual(outcome.stepHistory?.map((step) => step.loadFactor), [0.5, 1])
  assert.deepEqual(outcome.stepHistory?.map((step) => step.iterations), [3, 4])
  assert.deepEqual(Array.from(outcome.stepHistory?.[0]?.displacements ?? []), Array.from(row0))
  assert.deepEqual(Array.from(outcome.stepHistory?.[1]?.displacements ?? []), Array.from(row1))
})

test('非线性静力：旧内核没有逐步位移字段时 stepHistory 缺省（不伪造多步）', async () => {
  const { module } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const result = await solver.solve(nonlinearCantileverModel()).then(toLegacyResult)
  assert.equal(result.nonlinear?.stepHistory, undefined)
})

test('非线性静力：stepDisplacements 长度不符时显式失败', async () => {
  const { module } = makeFakeModule({
    nonlinear: fakeNonlinearResult({
      stepLoadFactors: Float64Array.from([0.5, 1]),
      stepDisplacements: new Float64Array(5),
    }),
  })
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    solver.solve(nonlinearCantileverModel()),
    /stepDisplacements[\s\S]*不符/,
  )
})

test('非线性静力：只有 stepLoadFactors 没有 stepDisplacements 时显式失败', async () => {
  const { module } = makeFakeModule({
    nonlinear: fakeNonlinearResult({ stepLoadFactors: Float64Array.from([0.5, 1]) }),
  })
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    solver.solve(nonlinearCantileverModel()),
    /stepLoadFactors \/ stepDisplacements 必须成对出现/,
  )
})

/* ─────────────────── v10 Link（addLinkEx / addNonlinearLink / 非线性时程） ─────────────────── */

function linkOnlyModel(props: Record<string, unknown>): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [0, 0, 1] },
    ],
    elements: [{ id: 1, type: 'link', nodes: [1, 2], props }],
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 2, dof: 2, value: 1000 }],
      },
    ],
  }
}

function extendedLinearLinkProps(): Record<string, unknown> {
  return {
    k1: 1e6,
    k2: 2e6,
    k3: 3e6,
    k4: 1e4,
    k5: 0,
    k6: 0,
    c1: 20,
    c2: 0,
    c3: 0,
    c4: 0,
    c5: 0,
    c6: 0,
    linkPropertyId: 'p',
    linkPropertyType: 'linear',
    directions: { U1: { effectiveStiffness: 1e6 } },
    beta: 0.2,
    axes: [
      [0, 1, 0],
      [0, 0, 1],
      [1, 0, 0],
    ],
    mass: 12,
    rotInertia: [1, 2, 3],
    pDelta: [0, 0, 0, 0],
    fixed: [false, true, false, false, false, false],
  }
}

function nonlinearLinkProps(): Record<string, unknown> {
  return {
    k1: 1e6,
    k2: 0,
    k3: 0,
    k4: 0,
    k5: 0,
    k6: 0,
    c1: 0,
    c2: 0,
    c3: 0,
    c4: 0,
    c5: 0,
    c6: 0,
    linkPropertyId: 'nl',
    linkPropertyType: 'multi-linear-plastic',
    directions: {
      U1: {
        effectiveStiffness: 1e6,
        nonlinear: true,
        stiffness: 1e6,
        curve: [
          { displacement: 0, force: 0 },
          { displacement: 0.01, force: 10000 },
        ],
      },
    },
  }
}

test('v10 Link：扩展属性走 addLinkEx（旧 addLink 不再被调用），参数原样进 JSON', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(linkOnlyModel(extendedLinearLinkProps())).then(toLegacyResult)
  assert.deepEqual(models[0]!.links, [], '扩展 Link 不能走旧 addLink')
  assert.equal(models[0]!.linkExs.length, 1)
  const call = models[0]!.linkExs[0]!
  assert.equal(call.id, 1)
  const params = call.params as Record<string, unknown>
  assert.deepEqual(params['k'], [1e6, 2e6, 3e6, 1e4, 0, 0])
  assert.deepEqual(params['c'], [20, 0, 0, 0, 0, 0])
  assert.equal(params['beta'], 0.2)
  assert.deepEqual(params['axes'], [
    [0, 1, 0],
    [0, 0, 1],
    [1, 0, 0],
  ])
  assert.equal(params['mass'], 12)
  assert.deepEqual(params['rotInertia'], [1, 2, 3])
  assert.deepEqual(params['pDelta'], [0, 0, 0, 0])
  assert.deepEqual(params['fixed'], [false, true, false, false, false, false])
})

test('v10 Link：非线性工况走 addNonlinearLink，送完整 directions', async () => {
  const { module, models } = makeFakeModule({ nonlinear: fakeNonlinearResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const model: AnalysisModel = {
    ...nonlinearCantileverModel(),
    elements: [{ id: 1, type: 'link', nodes: [1, 2], props: nonlinearLinkProps() }],
  }
  await solver.solve(model).then(toLegacyResult)
  assert.deepEqual(models[0]!.links, [], '非线性 Link 不能走旧 addLink')
  assert.deepEqual(models[0]!.linkExs, [], '非线性工况不能把本构降级成线性 addLinkEx')
  assert.equal(models[0]!.nonlinearLinks.length, 1)
  const call = models[0]!.nonlinearLinks[0]!
  assert.equal(call.type, 'multi-linear-plastic')
  assert.equal(call.n1, 1)
  assert.equal(call.n2, 2)
  const params = call.params as Record<string, unknown>
  const directions = params['directions'] as Record<string, Record<string, unknown>>
  assert.equal(directions['U1']!['nonlinear'], true)
  assert.deepEqual(directions['U1']!['curve'], [
    { displacement: 0, force: 0 },
    { displacement: 0.01, force: 10000 },
  ])
})

test('v10 Link：线性工况（含线性时程）对非线性属性用 effective 走 addLinkEx', async () => {
  // 线性静力：非线性属性但工况是 linear-static → effective 刚度。
  {
    const { module, models } = makeFakeModule()
    const solver = new FemrsSolver({ load: () => module as never })
    await solver.solve(linkOnlyModel(nonlinearLinkProps())).then(toLegacyResult)
    assert.deepEqual(models[0]!.nonlinearLinks, [])
    assert.equal(models[0]!.linkExs.length, 1)
    const params = models[0]!.linkExs[0]!.params as Record<string, unknown>
    assert.deepEqual(params['k'], [1e6, 0, 0, 0, 0, 0])
  }
  // 线性时程：含非线性 Link 仍走 solveTransient + effective（绝不进入本构）。
  {
    const base = timeHistoryModel()
    const model: AnalysisModel = {
      ...base,
      elements: [
        ...(base.elements ?? []),
        { id: 99, type: 'link', nodes: [1, 2], props: nonlinearLinkProps() },
      ],
    }
    const { module, models } = makeFakeModule({ transient: fakeTransient() })
    const solver = new FemrsSolver({ load: () => module as never })
    await solver.solve(model).then(toLegacyResult)
    assert.deepEqual(models[0]!.nonlinearLinks, [], '线性时程绝不能走 addNonlinearLink')
    assert.equal(models[0]!.linkExs.length, 1)
    assert.equal(models[0]!.transientCalls.length, 1)
    assert.deepEqual(models[0]!.nonlinearTransientCalls, [])
    const params = models[0]!.linkExs[0]!.params as Record<string, unknown>
    assert.deepEqual(params['k'], [1e6, 0, 0, 0, 0, 0])
  }
})

test('v10 Link：linearity=nonlinear 时程走 solveNonlinearTransient', async () => {
  const base = timeHistoryModel()
  const model: AnalysisModel = {
    ...base,
    cases: base.cases!.map((loadCase) =>
      loadCase.type === 'time-history'
        ? {
            ...loadCase,
            spec: { ...loadCase.spec, linearity: 'nonlinear' as const },
          }
        : loadCase,
    ),
  }
  const { module, models } = makeFakeModule({ nonlinearTransient: fakeTransient() })
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(model).then(toLegacyResult)
  assert.deepEqual(models[0]!.transientCalls, [], '非线性时程不能退回线性 solveTransient')
  assert.equal(models[0]!.nonlinearTransientCalls.length, 1)
  assert.equal(models[0]!.nonlinearTransientCalls[0]!.dt, 0.01)
  assert.equal(models[0]!.nonlinearTransientCalls[0]!.steps, 2)
  assert.equal(models[0]!.nonlinearTransientCalls[0]!.alpha, -0.05)
  assert.equal(models[0]!.nonlinearTransientCalls[0]!.maxIter, 30)
  assert.equal(models[0]!.nonlinearTransientCalls[0]!.tolerance, 1e-8)
})

test('v10 Link：内核缺 addLinkEx / solveNonlinearTransient 时显式失败并提示升级', async () => {
  {
    const { module } = makeFakeModule({ withLinkEx: false })
    const solver = new FemrsSolver({ load: () => module as never })
    await assert.rejects(
      solver.solve(linkOnlyModel(extendedLinearLinkProps())),
      /addLinkEx/,
    )
  }
  {
    const base = timeHistoryModel()
    const model: AnalysisModel = {
      ...base,
      cases: base.cases!.map((loadCase) =>
        loadCase.type === 'time-history'
          ? {
              ...loadCase,
              spec: { ...loadCase.spec, linearity: 'nonlinear' as const },
            }
          : loadCase,
      ),
    }
    const { module } = makeFakeModule({ withNonlinearTransient: false })
    const solver = new FemrsSolver({ load: () => module as never })
    await assert.rejects(solver.solve(model), /solveNonlinearTransient/)
  }
})

test('v10 Link：非线性时程触发自适应子步二分（time.length > steps + 1）时不报错', async () => {
  const base = timeHistoryModel()
  const model: AnalysisModel = {
    ...base,
    cases: base.cases!.map((loadCase) =>
      loadCase.type === 'time-history'
        ? {
            ...loadCase,
            spec: { ...loadCase.spec, linearity: 'nonlinear' as const },
          }
        : loadCase,
    ),
  }
  const nDofs = model.dofs * model.nodes.length
  const zeros = () => new Float64Array(nDofs)
  // 请求 steps=2（原期望 3 点），但模拟子步二分返回 5 个时间点
  const cutbackTransient = {
    time: new Float64Array([0, 0.005, 0.01, 0.015, 0.02]),
    displacements: [zeros(), zeros(), zeros(), zeros(), zeros()],
    velocities: [zeros(), zeros(), zeros(), zeros(), zeros()],
    accelerations: [zeros(), zeros(), zeros(), zeros(), zeros()],
    energy: new Float64Array([0, 0, 0, 0, 0]),
    cutbacks: 2,
  }
  const { module } = makeFakeModule({ nonlinearTransient: cutbackTransient })
  const solver = new FemrsSolver({ load: () => module as never })
  const res = await solver.solve(model)
  const outcome = res.cases['地震']
  assert.equal(outcome?.kind, 'time-history')
  assert.equal(outcome.timeHistory.times.length, 5)
  assert.equal(outcome.timeHistory.displacements.length, 5)
})
