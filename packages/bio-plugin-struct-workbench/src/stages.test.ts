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
  documentV8FromCoordinates,
  hashAnalysisModel,
  hashCaseAnalysisModel,
  hashStagedAnalysis,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  AnalysisType,
  CheckSpec,
  StagedConstructionStage,
  DocumentV8CoordinateSource,
  ElementEndForceBasis,
  ElementLocalEndForces,
  FrameSection,
  ProjectDocumentV8,
  SolveOptions,
  SolveResult,
  StructMaterial,
  StructSolverService,
} from '@building-in-one/bio-struct-analysis'
import { deriveAnalysisModelV8 } from '@building-in-one/bio-struct-model'

import { StructWorkbench } from './workbench.ts'

/**
 * 施工阶段编排（T2）的**决策点**测试——全部用替身求解器。
 *
 * 数值（A–D 算例）在真机集成测试里；这里钉住的是编排语义：
 *  - 独立解每阶段子模型、再按 id 累加（含**新结点刚体延伸**与"增量 = 相对安装构形"）；
 *  - 端力按单元 id 累加，新单元只有本阶段起才有端力；
 *  - 阶段结果与一次性结果**分槽缓存**，互不顶替；
 *  - 阶段哈希：阶段顺序变 → 失效、阶段 id 变 → 不失效；
 *  - 纯激活阶段用空增量工况求零增量；
 *  - `runChecks()` 对阶段结果一律 `skipped` + 原因（ADR-0022 §五）。
 */

/* ─────────────────────────── 文档夹具 ─────────────────────────── */

/** 打开前把坐标形状夹具构造为 v8（打开只接受 v8）。 */
function openV8(document: DocumentV8CoordinateSource): ProjectDocumentV8 {
  return documentV8FromCoordinates(document).document
}

const SECTION: FrameSection = {
  id: 'sec-2',
  name: '梁 300×600',
  family: 'frame',
  kind: 'uniform',
  parts: [{ id: 'part-1', role: 'concrete', materialId: 'mat-3', shape: 'rect', width: 0.3, height: 0.6 }],
}
const MATERIAL: StructMaterial = {
  id: 'mat-3',
  name: 'C30',
  kind: 'concrete',
  elastic: { E: 3.0e7, nu: 0.2, density: 25 },
}

/**
 * 两根首尾相接的悬臂梁：结点 1（固定）— 2 — 3。
 *
 * 阶段 1 激活第一根、阶段 2 激活第二根；阶段 2 的新结点 3 必须靠**刚体延伸**
 * 从结点 2 上一阶段末的位移/转角得到，这是本文件要钉死的公式。
 */
function twoStageDocument(overrides: {
  readonly includeSecondStage?: boolean
} = {}): DocumentV8CoordinateSource {
  const stages: readonly StagedConstructionStage[] = [
    { name: '阶段 1', activates: [1], loads: [{ pattern: 'w1', factor: 1 }] },
    { name: '阶段 2', activates: [2], loads: [{ pattern: 'w2', factor: 1 }] },
  ]
  const usedStages = overrides.includeSecondStage === false ? stages.slice(0, 1) : stages
  return {
    guid: newGuid(),
    name: '阶段化悬臂',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 50,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'S1',
        sectionId: SECTION.id,
        points: [
          [0, 0, 0],
          [3, 0, 0],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        name: 'S2',
        sectionId: SECTION.id,
        points: [
          [3, 0, 0],
          [6, 0, 0],
        ],
      },
    ],
    frameSections: [SECTION],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [MATERIAL],
    groups: [],
    supports: [{ id: 5, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' }],
    patterns: [
      {
        id: 10,
        name: 'w1',
        kind: 'dead',
        loads: [{ kind: 'line', member: 1, direction: 'local-v', q: -10_000 }],
      },
      {
        id: 11,
        name: 'w2',
        kind: 'dead',
        loads: [{ kind: 'line', member: 2, direction: 'local-v', q: -10_000 }],
      },
    ],
    loadCases: [
      {
        name: '全套',
        type: 'linear-static',
        loads: [
          { pattern: 'w1', factor: 1 },
          { pattern: 'w2', factor: 1 },
        ],
        spec: { type: 'linear-static' },
      },
      {
        name: '施工阶段',
        type: 'staged-construction',
        spec: { type: 'staged-construction', stages: usedStages },
      },
    ],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

/** 取/替换文档里的阶段序列（v4：staged-construction 工况的 spec.stages）。 */
function stagesOf(document: DocumentV8CoordinateSource): readonly StagedConstructionStage[] {
  const staged = document.loadCases.find((candidate) => candidate.type === 'staged-construction')
  return staged !== undefined && staged.type === 'staged-construction' ? staged.spec.stages : []
}

function withStages(
  document: DocumentV8CoordinateSource,
  stages: readonly StagedConstructionStage[],
): DocumentV8CoordinateSource {
  return {
    ...document,
    loadCases: document.loadCases.map((candidate) =>
      candidate.type === 'staged-construction'
        ? { ...candidate, spec: { type: 'staged-construction' as const, stages } }
        : candidate,
    ),
  }
}

/** 去掉施工阶段：没有任何 staged-construction 工况。 */
function withoutStages(document: DocumentV8CoordinateSource): DocumentV8CoordinateSource {
  return {
    ...document,
    loadCases: document.loadCases.filter((candidate) => candidate.type !== 'staged-construction'),
  }
}

/* ─────────────────────────── 替身求解器 ─────────────────────────── */

interface Call {
  readonly model: AnalysisModel
  readonly options: SolveOptions | undefined
}

/**
 * 阶段替身：按**本次模型里的工况名**返回一个位移场与端力表（顺序由 `script` 决定）。
 *
 * `script` 接收的是"第几次求解"（0-based），返回该次求解该返回的值——这样
 * "阶段 1 的位移"与"阶段 2 的位移"是可控的、可手算的。
 */
function stagedFakeSolver(args: {
  readonly dofs: number
  readonly script: (callIndex: number, model: AnalysisModel) => {
    readonly displacements: readonly number[]
    readonly reactions?: readonly number[]
    readonly endForces?: (model: AnalysisModel) => ElementLocalEndForces
  }
  readonly supportedAnalysisTypes?: readonly AnalysisType[]
}): StructSolverService & { readonly calls: readonly Call[] } {
  const calls: Call[] = []
  return {
    solverId: 'fake-staged',
    solverVersion: '9.9.9-test',
    // 同时声明共旋单元：非线性阶段子模型派生的是 frame3d-corotational，
    // 类型不支持会让 `pick` 先失败，掩盖掉要测的"没有 solveStaged"。
    supportedTypes: ['frame3d', 'frame3d-corotational'],
    ...(args.supportedAnalysisTypes === undefined
      ? {}
      : { supportedAnalysisTypes: args.supportedAnalysisTypes }),
    solve: async (model, options) => {
      const index = calls.length
      calls.push({ model, options })
      const caseName = model.cases?.[0]?.name
      if (caseName === undefined) {
        throw new Error('替身求解器：收到的模型没有工况（阶段提取应该总会给一个增量工况）')
      }
      const scripted = args.script(index, model)
      assert.equal(
        scripted.displacements.length,
        model.nodes.length * model.dofs,
        '替身位移数组长度必须匹配本次模型',
      )
      const result: SolveResult = {
        cases: {
          [caseName]: {
            kind: 'static',
            result: {
              displacements: Float64Array.from(scripted.displacements),
              ...(scripted.reactions === undefined
                ? {}
                : { reactions: Float64Array.from(scripted.reactions) }),
              ...(scripted.endForces === undefined
                ? {}
                : { localEndForces: scripted.endForces(model) }),
            },
          },
        },
        combinations: {},
        statuses: {},
        problems: {},
        provenance: {
          solverId: 'fake-staged',
          solverVersion: '9.9.9-test',
          inputHash: hashAnalysisModel(model),
          elementTypes: ['frame3d'],
          timestamp: new Date(0).toISOString(),
        },
      }
      return result
    },
    calls,
  }
}

function createWorkbench(
  solver: StructSolverService,
  options: { readonly checks?: CheckRegistry } = {},
): StructWorkbench {
  const solvers = new StructSolverRegistryImpl()
  solvers.register(solver)
  return new StructWorkbench({
    solvers,
    specializations: new StructSpecializationRegistry(),
    metrics: new MetricRegistry(),
    checks: options.checks ?? new CheckRegistry(),
    libraries: new LibraryRegistryImpl(),
    emitDocumentChanged: () => {},
    emitResultChanged: () => {},
    now: () => 1_000,
  })
}

/** 构造一张端力表（frame3d 12 元组；按 `model.elements` 顺序）。 */
function frame3dEndForces(
  model: AnalysisModel,
  valuesByElement: ReadonlyMap<number, readonly number[]>,
): ElementLocalEndForces {
  const values: number[] = []
  const offsets: number[] = [0]
  const elementIds: number[] = []
  const bases: ElementEndForceBasis[] = []
  const types: string[] = []
  for (const element of model.elements) {
    const tuple = valuesByElement.get(element.id)
    if (tuple === undefined) throw new Error(`替身端力缺单元 ${element.id}`)
    values.push(...tuple)
    offsets.push(values.length)
    elementIds.push(element.id)
    bases.push('local')
    types.push(element.type)
  }
  return {
    values: Float64Array.from(values),
    offsets: Uint32Array.from(offsets),
    elementIds: Uint32Array.from(elementIds),
    bases,
    types,
  }
}

/* ─────────────────────────── 编排语义 ─────────────────────────── */

test('阶段求解：独立解每阶段子模型，位移按 id 累加并给新结点补刚体延伸', async () => {
  const document = twoStageDocument()
  const derived = deriveAnalysisModelV8(openV8(document))
  const full = derived.model
  const solver = stagedFakeSolver({
    dofs: full.dofs,
    script: (callIndex, model) => {
      if (callIndex === 0) {
        // 阶段 1：结点 1 固定、结点 2 的 uz = −0.01 m、ry = +0.002 rad。
        assert.deepEqual(model.nodes.map((node) => node.id), [1, 2])
        return { displacements: [0, 0, 0, 0, 0, 0, 0, 0, -0.01, 0, 0.002, 0] }
      }
      // 阶段 2：结点 1/2/3 都参与；增量位移给一组非零值。
      assert.deepEqual(model.nodes.map((node) => node.id), [1, 2, 3])
      return {
        displacements: [
          0, 0, 0, 0, 0, 0,
          0, 0, -0.001, 0, 0.0001, 0,
          0, 0, -0.02, 0, 0.0003, 0,
        ],
      }
    },
  })
  const workbench = createWorkbench(solver)
  workbench.open(openV8(document))
  const run = await workbench.runStaged()
  assert.equal(run.stages.length, 2)

  const [stage1, stage2] = run.stages
  assert.ok(stage1 !== undefined && stage2 !== undefined)
  // 增量 = 子模型解本身（对新结点是相对安装构形的变形）。
  assert.ok(Math.abs((stage2.incremental.displacements[2 * 6 + 2] ?? 0) - -0.02) < 1e-15)
  // 累计：结点 2 = 两阶段增量之和。
  assert.ok(Math.abs((stage2.cumulative.displacements[1 * 6 + 2] ?? 0) - -0.011) < 1e-15)
  // 新结点 3 的安装位移 = 上一阶段末结点 2 的刚体延伸：
  //   uz = −0.01 + θ_y·3 = −0.01 − 0.002×3 = −0.016；ry = 0.002
  // 累计 = 安装位移 + 本阶段增量 = −0.016 − 0.02 = −0.036。
  assert.ok(
    Math.abs((stage2.cumulative.displacements[2 * 6 + 2] ?? 0) - -0.036) < 1e-15,
    `新结点累计位移应为 −0.036，实际 ${stage2.cumulative.displacements[2 * 6 + 2]}`,
  )
  assert.ok(Math.abs((stage2.cumulative.displacements[2 * 6 + 4] ?? 0) - 0.0023) < 1e-15)
})

test('阶段求解：端力按单元 id 累加，新单元只有本阶段起才有端力', async () => {
  const document = twoStageDocument()
  const derived = deriveAnalysisModelV8(openV8(document))
  const full = derived.model
  const solver = stagedFakeSolver({
    dofs: full.dofs,
    script: (callIndex, model) => ({
      displacements: new Array<number>(model.nodes.length * model.dofs).fill(0),
      endForces: (stageModel) =>
        frame3dEndForces(
          stageModel,
          callIndex === 0
            ? new Map<number, readonly number[]>([
                [1, Array.from({ length: 12 }, (_, index) => (index === 4 ? 45_000 : 0))],
              ])
            : new Map<number, readonly number[]>([
                [1, Array.from({ length: 12 }, (_, index) => (index === 4 ? 135_000 : 0))],
                [2, Array.from({ length: 12 }, (_, index) => (index === 4 ? 180_000 : 0))],
              ]),
        ),
    }),
  })
  const workbench = createWorkbench(solver)
  workbench.open(openV8(document))
  const run = await workbench.runStaged()
  const [stage1, stage2] = run.stages
  assert.ok(stage1 !== undefined && stage2 !== undefined)

  assert.deepEqual(stage1.elements, [1], '本阶段新增激活的单元')
  assert.deepEqual(stage1.activeElements, [1], '阶段末累计活动单元')
  assert.deepEqual(Array.from(stage1.incremental.endForces?.elementIds ?? []), [1])
  assert.deepEqual(Array.from(stage1.cumulative.endForces?.elementIds ?? []), [1])
  assert.equal(stage1.cumulative.endForces?.values[4], 45_000)

  // 阶段 2：单元 1 累加（45 000 + 135 000），单元 2 只有本阶段（180 000）。
  assert.deepEqual(stage2.elements, [2])
  assert.deepEqual(stage2.activeElements, [1, 2], '累计活动单元只增不减')
  assert.deepEqual(Array.from(stage2.incremental.endForces?.elementIds ?? []), [1, 2])
  assert.deepEqual(Array.from(stage2.cumulative.endForces?.elementIds ?? []), [1, 2])
  const cumulative = stage2.cumulative.endForces
  assert.ok(cumulative !== undefined)
  const firstSegment = cumulative.offsets[0]
  const secondSegment = cumulative.offsets[1]
  assert.ok(firstSegment !== undefined && secondSegment !== undefined)
  assert.equal(cumulative.values[firstSegment + 4], 180_000)
  assert.equal(cumulative.values[secondSegment + 4], 180_000)
})

test('纯激活阶段（无荷载）：用空增量工况求零增量，不把"没荷载"当成"没结果"', async () => {
  const document = twoStageDocument({ includeSecondStage: true })
  // 把阶段 2 的荷载去掉：本阶段只有"激活"，没有新增荷载。
  const stages = stagesOf(document).map((stage) =>
    stage.name === '阶段 2' ? { ...stage, loads: [] } : stage,
  )
  const pureActivationDocument = withStages(document, stages)
  const derived = deriveAnalysisModelV8(openV8(pureActivationDocument))
  assert.equal(derived.stages?.[1]?.model.cases, undefined, '派生的纯激活阶段不生成工况')
  const full = derived.model
  const solver = stagedFakeSolver({
    dofs: full.dofs,
    script: (_callIndex, model) => ({
      displacements: new Array<number>(model.nodes.length * model.dofs).fill(0),
    }),
  })
  const workbench = createWorkbench(solver)
  workbench.open(openV8(pureActivationDocument))
  const run = await workbench.runStaged()
  // 编排层给纯激活阶段补了一条空增量工况（名字 = 阶段名），求解器能看到它。
  assert.deepEqual(
    solver.calls.map((call) => call.model.cases?.[0]?.name),
    ['阶段 1', '阶段 2'],
  )
  const stage2 = run.stages[1]
  assert.ok(stage2 !== undefined)
  assert.equal(stage2.incremental.displacements.every((value) => value === 0), true)
})

test('阶段缓存：与一次性结果分槽，两种运行模式互不顶替', async () => {
  const document = twoStageDocument()
  const derived = deriveAnalysisModelV8(openV8(document))
  const full = derived.model
  const solver = stagedFakeSolver({
    dofs: full.dofs,
    script: (_callIndex, model) => ({
      displacements: new Array<number>(model.nodes.length * model.dofs).fill(0),
    }),
  })
  const workbench = createWorkbench(solver)
  workbench.open(openV8(document))

  const staged = await workbench.runStaged()
  // 阶段结果只写阶段槽：一次性槽仍是空的。
  assert.equal(workbench.result(), undefined)
  assert.equal(workbench.stagedResult(), staged)
  assert.equal(workbench.stagedStale, false)
  assert.equal(staged.inputHash, hashStagedAnalysis(derived.stages ?? []))
  assert.notEqual(staged.inputHash, hashAnalysisModel(full), '阶段哈希与一次性哈希不是同一个槽')

  // 再跑一次性：两个槽都有结果，各自绑定自己的哈希。
  const oneShot = await workbench.run()
  assert.equal(workbench.result(), oneShot)
  assert.equal(workbench.stagedResult(), staged)
  // 一次性结果槽绑定工况输入（组合按需派生，不参与过期判定）。
  assert.equal(oneShot.inputHash, hashCaseAnalysisModel(full))
  assert.notEqual(oneShot.inputHash, staged.inputHash)

  // 反过来再跑一次阶段化：**不覆盖**一次性结果槽。
  const stagedAgain = await workbench.runStaged()
  assert.equal(workbench.result(), oneShot, '阶段化运行不能顶替一次性结果')
  assert.equal(workbench.stagedResult(), stagedAgain)
  // 确定性：同一输入重复运行 → 同一个阶段哈希、同一份增量结果。
  assert.equal(stagedAgain.inputHash, staged.inputHash)
  const firstStageAgain = stagedAgain.stages[0]
  const firstStageBefore = staged.stages[0]
  assert.ok(firstStageAgain !== undefined && firstStageBefore !== undefined)
  assert.deepEqual(
    Array.from(firstStageAgain.cumulative.displacements),
    Array.from(firstStageBefore.cumulative.displacements),
    '同一输入重复运行必须逐位相同（结果确定性）',
  )
})

test('阶段缓存：文档编辑后阶段结果过期（stagedResult 为空、stagedStale 为 true）', async () => {
  const document = twoStageDocument()
  const derived = deriveAnalysisModelV8(openV8(document))
  const full = derived.model
  const solver = stagedFakeSolver({
    dofs: full.dofs,
    script: (_callIndex, model) => ({
      displacements: new Array<number>(model.nodes.length * model.dofs).fill(0),
    }),
  })
  const workbench = createWorkbench(solver)
  workbench.open(openV8(document))
  const staged = await workbench.runStaged()
  assert.equal(workbench.stagedStale, false)

  // 改截面（影响阶段子 IR 的 props → 阶段哈希变化）。
  workbench.edit((store) => {
    store.updateFrameSection(SECTION.id, {
      ...SECTION,
      parts: [{ id: 'part-1', role: 'concrete', materialId: 'mat-3', shape: 'rect', width: 0.3, height: 0.7 }],
    })
  })
  assert.equal(workbench.stagedResult(), undefined, '过期结果绝不返回')
  assert.equal(workbench.stagedStale, true)

  // 改回去：哈希回到原值，结果重新可用（撤销不需要重算）。
  workbench.edit((store) => {
    store.updateFrameSection(SECTION.id, SECTION)
  })
  assert.equal(workbench.stagedResult(), staged)
  assert.equal(workbench.stagedStale, false)
})

test('阶段求解：文档没有施工阶段时显式失败（不存在"0 个阶段"的运行）', async () => {
  const document = twoStageDocument()
  const derived = deriveAnalysisModelV8(openV8(document))
  const full = derived.model
  const solver = stagedFakeSolver({
    dofs: full.dofs,
    script: (_callIndex, model) => ({
      displacements: new Array<number>(model.nodes.length * model.dofs).fill(0),
    }),
  })
  const workbench = createWorkbench(solver)
  workbench.open(openV8(withoutStages(document)))
  await assert.rejects(() => workbench.runStaged(), /documentStages-missing/)
})

test('阶段求解：没有阶段语义的分析类型（arc-length）+ 阶段仍在打开时被拒绝', () => {
  const document = twoStageDocument()
  // v4：弧长法是 nonlinear-static 的求解策略，与 staged-construction 是两个
  // 分析主体 → 派生投影显式拒绝（P2 才会表达"非线性阶段"）。
  const arcLength: DocumentV8CoordinateSource = {
    ...document,
    loadCases: [
      ...document.loadCases,
      {
        name: '弧长法校核',
        type: 'nonlinear-static',
        loads: [{ pattern: 'w1', factor: 1 }],
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-6,
          maxIterations: 20,
          loadApplication: 'full',
          solution: 'arc-length',
        },
      },
    ],
  }
  const derived = deriveAnalysisModelV8(openV8(twoStageDocument()))
  const solver = stagedFakeSolver({ dofs: derived.model.dofs, script: () => ({ displacements: [] }) })
  const workbench = createWorkbench(solver)
  assert.throws(() => workbench.open(openV8(arcLength)), /多种分析主体|stage-analysis-type-unsupported/)
})

test('阶段限制：rigidDiaphragm + 阶段在打开时拒绝（不按全模型隔板算）', () => {
  const document = twoStageDocument()
  const withDiaphragm: DocumentV8CoordinateSource = {
    ...document,
    analysisConfig: {
      ...document.analysisConfig!,
      assumptions: {
        rigidDiaphragm: true,
        planeSection: true,
        slabInplaneStiffness: false,
      },
    },
  }
  const derived = deriveAnalysisModelV8(openV8(twoStageDocument()))
  const solver = stagedFakeSolver({ dofs: derived.model.dofs, script: () => ({ displacements: [] }) })
  const workbench = createWorkbench(solver)
  assert.throws(() => workbench.open(openV8(withDiaphragm)), /stage-with-rigid-diaphragm/)
})

test('阶段限制：宽松打开后 runStaged 仍被分析禁令拒绝（不会悄悄按全模型算）', async () => {
  const document = twoStageDocument()
  const withDiaphragm: DocumentV8CoordinateSource = {
    ...document,
    analysisConfig: {
      ...document.analysisConfig!,
      assumptions: {
        rigidDiaphragm: true,
        planeSection: true,
        slabInplaneStiffness: false,
      },
    },
  }
  const derived = deriveAnalysisModelV8(openV8(twoStageDocument()))
  const solver = stagedFakeSolver({ dofs: derived.model.dofs, script: () => ({ displacements: [] }) })
  const workbench = createWorkbench(solver)
  workbench.open(openV8(withDiaphragm), { mode: 'editable' })
  await assert.rejects(() => workbench.runStaged(), /只能编辑/)
  assert.equal(workbench.stagedResult(), undefined)
})

test('阶段结果：同时存在一次性结果时 runChecks 用一次性（阶段结果不参与）', async () => {
  const checks = new CheckRegistry()
  const spec: CheckSpec = {
    id: 'test.one-shot-check',
    label: '测试用条文',
    code: 'TEST',
    codeVersion: '2026',
    requiresMetrics: [],
    evaluate: () => [
      {
        checkId: 'test.one-shot-check',
        verdict: 'pass',
        criterion: '测试判据',
        inputs: {},
        codeVersion: '2026',
      },
    ],
  }
  checks.register(spec)
  const document = twoStageDocument()
  const derived = deriveAnalysisModelV8(openV8(document))
  const full = derived.model
  const solver = stagedFakeSolver({
    dofs: full.dofs,
    script: (_callIndex, model) => ({
      displacements: new Array<number>(model.nodes.length * model.dofs).fill(0),
    }),
  })
  const workbench = createWorkbench(solver, { checks })
  workbench.open(openV8(document))
  await workbench.run()
  await workbench.runStaged()
  const results = workbench.runChecks()
  assert.equal(results.length, 1)
  assert.equal(results[0]?.verdict, 'pass', '一次性结果可用时按它验算，而不是因为存在阶段结果就跳过')
})

test('阶段结果：runChecks 全部 skipped + 原因（施工阶段结果不喂使用阶段验算）', async () => {
  const checks = new CheckRegistry()
  const spec: CheckSpec = {
    id: 'test.stage-check',
    label: '测试用条文',
    code: 'TEST',
    codeVersion: '2026',
    requiresMetrics: [],
    evaluate: () => {
      throw new Error('阶段结果不该调用 spec.evaluate')
    },
  }
  checks.register(spec)
  const document = twoStageDocument()
  const derived = deriveAnalysisModelV8(openV8(document))
  const full = derived.model
  const solver = stagedFakeSolver({
    dofs: full.dofs,
    script: (_callIndex, model) => ({
      displacements: new Array<number>(model.nodes.length * model.dofs).fill(0),
    }),
  })
  const workbench = createWorkbench(solver, { checks })
  workbench.open(openV8(document))

  // 只有阶段结果、还没有一次性结果：不能算使用阶段验算，也不能静默空数组。
  await workbench.runStaged()
  const results = workbench.runChecks()
  assert.equal(results.length, 1)
  const result = results[0]
  assert.ok(result !== undefined)
  assert.equal(result.checkId, spec.id)
  assert.equal(result.verdict, 'skipped')
  assert.match(result.skipReason ?? '', /施工阶段结果不喂使用阶段验算/)
  assert.match(result.skipReason ?? '', /run\(\)/)
  assert.equal(result.inputs['inputHash'], workbench.stagedResult()?.inputHash)
})

test('阶段求解：deactivateGroups 在分析入口被显式拒绝（拆除不得静默忽略）', async () => {
  // 回归：`case-stage-deactivation-not-implemented` 曾只写在 `validateForAnalysis`
  // 里且没有生产调用方，`runStaged` 只跑文档级 `check()`——含拆除的阶段会"求解成功"
  // 而拆除被忽略（inputHash 与无拆除相同）。这里钉住"求解入口真的拒绝"。
  const base = twoStageDocument()
  const grouped: DocumentV8CoordinateSource = {
    ...base,
    groups: [
      { id: 40, kind: 'user', name: '已建部分', membership: 'explicit', attributes: {} },
    ],
    members: base.members.map((member) =>
      member.id === 1 ? { ...member, groupIds: [40] } : member,
    ),
  }
  const document = withStages(grouped, [
    { name: '阶段 1', activates: [1], loads: [{ pattern: 'w1', factor: 1 }] },
    { name: '阶段 2', activates: [2], deactivateGroups: [40] },
  ])
  const dofs = deriveAnalysisModelV8(openV8(document)).model.dofs
  const solver = stagedFakeSolver({
    dofs,
    script: () => {
      throw new Error('拆除门禁应在调用求解器之前失败')
    },
  })
  const workbench = createWorkbench(solver)
  workbench.open(openV8(document))
  await assert.rejects(workbench.runStaged(), /拆除|deactivation/i)
  assert.equal(solver.calls.length, 0, '门禁失败时不应调用求解器')
})
