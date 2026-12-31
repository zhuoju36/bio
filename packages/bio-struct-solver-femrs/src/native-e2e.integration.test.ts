/**
 * 原生 `femrs --sidecar-v2` 真机 e2e（S2）：真实二进制 + 全部分析类型与派生查询。
 *
 * 找不到本地 femrs 二进制时跳过（CI 不依赖 Rust 构建产物）；显式设了
 * `FEMRS_SIDECAR_BIN` 但路径不存在时**失败**（与既有集成测试同一口径）。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { staticResultOf } from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisCase,
  AnalysisElement,
  AnalysisModel,
  AnalysisNode,
  CaseResult,
  ElementLoad,
  Restraint,
} from '@building-in-one/bio-struct-analysis'

import { FemrsNativeBackend } from './backend-native.ts'
import { FemrsSolver } from './solver.ts'
import type { FemrsBackend, FemrsBackendPolicy } from './backend.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const ENV = process.env['FEMRS_SIDECAR_BIN']
const ENV_PATH = ENV === undefined || ENV === '' ? undefined : resolve(process.cwd(), ENV)
if (ENV_PATH !== undefined && !existsSync(ENV_PATH)) {
  throw new Error(`FEMRS_SIDECAR_BIN 指向的 femrs 二进制不存在: ${ENV_PATH}`)
}
const CANDIDATES = [
  ...(ENV_PATH === undefined ? [] : [ENV_PATH]),
  resolve(HERE, '../../../../fem-rs/target/debug/femrs'),
  resolve(HERE, '../../../../../fem-rs/target/debug/femrs'),
  resolve(process.cwd(), 'fem-rs/target/debug/femrs'),
  resolve(process.cwd(), '../fem-rs/target/debug/femrs'),
]
const BINARY = CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP =
  BINARY === undefined
    ? '未找到原生 femrs 二进制（先构建 fem-rs，或设 FEMRS_SIDECAR_BIN）'
    : false

interface NativeHarness {
  readonly solver: FemrsSolver
  close(): Promise<void>
}

function nativeHarness(policy: FemrsBackendPolicy = 'native'): NativeHarness {
  if (BINARY === undefined) throw new Error('未找到原生 femrs 二进制')
  const native = new FemrsNativeBackend({ binaryPath: BINARY })
  const backends: FemrsBackend[] = [native]
  return {
    solver: new FemrsSolver({ backends, backendPolicy: policy }),
    close: () => native.close(),
  }
}

/** 递归逐位比较两个结果值：TypedArray 用字节，普通对象逐键，数字区分 -0。 */
function assertBitsEqual(actual: unknown, expected: unknown, where: string): void {
  if (ArrayBuffer.isView(actual) || ArrayBuffer.isView(expected)) {
    assert.ok(ArrayBuffer.isView(actual) && ArrayBuffer.isView(expected), `${where}: 类型不同`)
    const a = Buffer.from(actual.buffer, actual.byteOffset, actual.byteLength)
    const b = Buffer.from(expected.buffer, expected.byteOffset, expected.byteLength)
    assert.equal(a.toString('hex'), b.toString('hex'), `${where}: TypedArray 位模式不同`)
    return
  }
  if (Array.isArray(actual) || Array.isArray(expected)) {
    assert.ok(Array.isArray(actual) && Array.isArray(expected), `${where}: 类型不同`)
    assert.equal(actual.length, expected.length, `${where}: 长度不同`)
    for (let index = 0; index < actual.length; index += 1) {
      assertBitsEqual(actual[index], expected[index], `${where}[${index}]`)
    }
    return
  }
  if (
    actual !== null &&
    expected !== null &&
    typeof actual === 'object' &&
    typeof expected === 'object'
  ) {
    const a = actual as Readonly<Record<string, unknown>>
    const b = expected as Readonly<Record<string, unknown>>
    assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort(), `${where}: 键集合不同`)
    for (const key of Object.keys(a)) {
      assertBitsEqual(a[key], b[key], `${where}.${key}`)
    }
    return
  }
  assert.ok(Object.is(actual, expected), `${where}: 值不同（${String(actual)} vs ${String(expected)}）`)
}

/**
 * 结果对象是适配层直接构造的普通数据对象；这里按自有键递归比较，避免只比对
 * 已知字段而漏掉以后新增的结果字段。
 */
function assertSameCaseResultBits(actual: CaseResult, expected: CaseResult, where: string): void {
  assert.deepEqual(
    Object.keys(actual).sort(),
    Object.keys(expected).sort(),
    `${where}: CaseResult 键集合不同`,
  )
  assertBitsEqual(actual, expected, where)
}

/** 沿全局 X 的悬臂梁（300×600 矩形截面）。 */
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
        props: { E: 3.0e10, b: 0.3, h: 0.6, bDir: [0, -1, 0], hDir: [0, 0, 1] },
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

function withDensity(model: AnalysisModel, density = 7850): AnalysisModel {
  return {
    ...model,
    elements: model.elements.map((element) => ({
      ...element,
      props: { ...element.props, density, material: '钢' },
    })),
  }
}

function modalModel(): AnalysisModel {
  return {
    ...withDensity(beamAlongX()),
    cases: [
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 3, massSource: 'dead', method: 'eigen' },
      },
    ],
  }
}

function spectrumModel(): AnalysisModel {
  const base = modalModel()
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
            points: [
              { period: 0.1, value: 2 },
              { period: 2, value: 0.5 },
            ],
            valueKind: 'acceleration',
            interpolation: 'linear',
          },
          combination: 'srss',
          damping: 0.05,
          maxModes: 2,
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
      } as AnalysisCase,
    ],
  }
}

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
        props: { E: 3.0e10, b: 0.4, h: 0.6, bDir: [0, 1, 0], hDir: [1, 0, 0] },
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

function bucklingModel(): AnalysisModel {
  const base = columnAlongZ()
  return {
    ...base,
    cases: [
      {
        ...(base.cases![0] as AnalysisCase),
        // 屈曲参考工况必须是压力：柱顶轴向压力（沿柱轴 -Z）。
        forces: [{ node: 2, dof: 2, value: -100000 }],
      },
      {
        name: '屈曲',
        type: 'buckling',
        spec: { type: 'buckling', numModes: 2, referenceCase: '恒载' },
      },
    ],
  }
}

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

function corotationalCantilever(): AnalysisModel {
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
  }
}

function arcLengthCantilever(): AnalysisModel {
  const base = corotationalCantilever()
  return {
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
          solution: 'arc-length',
          arcLength: { steps: 6, maxIterations: 30, tolerance: 1e-8, firstLambda: 0.1 },
        },
        forces: [{ node: 2, dof: 2, value: -1000 }],
      },
    ],
  }
}

function timeHistoryModel(): AnalysisModel {
  const base = withDensity(beamAlongX())
  return {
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
        timeSeries: [
          { node: 2, dof: 2, kind: 'const', a: -1000 },
          { node: 2, dof: 2, kind: 'linear', a: 0, b: 100 },
          { node: 2, dof: 2, kind: 'trig', a: 500, b: 0.5, c: 0.25 },
        ],
      },
    ],
  }
}

const HEX_CUBE_NODES: readonly AnalysisNode[] = [
  { id: 1, coords: [0, 0, 0] },
  { id: 2, coords: [1, 0, 0] },
  { id: 3, coords: [1, 1, 0] },
  { id: 4, coords: [0, 1, 0] },
  { id: 5, coords: [0, 0, 1] },
  { id: 6, coords: [1, 0, 1] },
  { id: 7, coords: [1, 1, 1] },
  { id: 8, coords: [0, 1, 1] },
]

function hex8Model(): AnalysisModel {
  return {
    dofs: 6,
    nodes: HEX_CUBE_NODES,
    elements: [
      {
        id: 1,
        type: 'hex8',
        nodes: [1, 2, 3, 4, 5, 6, 7, 8],
        props: { E: 200e9, nu: 0.3, density: 7850 },
      },
    ],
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

/** 4×4 张拉膜网格（四边固定，预张 + 压力）。 */
function tensionMembraneModel(): AnalysisModel {
  const n = 4
  const span = 4
  const id = (i: number, j: number): number => j * (n + 1) + i + 1
  const nodes: AnalysisNode[] = []
  for (let j = 0; j <= n; j += 1) {
    for (let i = 0; i <= n; i += 1) {
      nodes.push({ id: id(i, j), coords: [(i * span) / n, (j * span) / n, 0] })
    }
  }
  const elements: AnalysisElement[] = []
  const elementLoads: ElementLoad[] = []
  let elementId = 0
  for (let j = 0; j < n; j += 1) {
    for (let i = 0; i < n; i += 1) {
      elementId += 1
      elements.push({
        id: elementId,
        type: 'tension-membrane4',
        nodes: [id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1)],
        props: { E: 1.0e9, nu: 0.3, thickness: 1.0e-3, prestrainX: -0.01, prestrainY: -0.01 },
      })
      elementLoads.push({ element: elementId, components: [0, 0, -200] })
    }
  }
  const restraints: Restraint[] = []
  for (let j = 0; j <= n; j += 1) {
    for (let i = 0; i <= n; i += 1) {
      if (i === 0 || j === 0 || i === n || j === n) restraints.push({ node: id(i, j), fixed: 0b111 })
    }
  }
  const loadCase: AnalysisCase = {
    name: '恒载',
    type: 'nonlinear-static',
    spec: {
      type: 'nonlinear-static',
      numSteps: 4,
      tolerance: 1e-8,
      maxIterations: 30,
      loadApplication: 'incremental',
      solution: 'standard',
    },
    elementLoads,
  }
  return { dofs: 6, nodes, elements, restraints, cases: [loadCase] }
}

/**
 * 两段水平悬链线索 + 中点竖向荷载：非零真实垂度（不是直线索），
 * 用于验证 `query.catenary` 与 `query.catenary-shape` 的 native 路径。
 */
function cableSagModel(): AnalysisModel {
  const halfSpan = 5
  const load = 10_000
  const props = { E: 200e9, A: 0.002 }
  return {
    dofs: 3,
    nodes: [
      { id: 1, coords: [-halfSpan, 0, 0] },
      { id: 2, coords: [halfSpan, 0, 0] },
      { id: 3, coords: [0, 0, 0] },
    ],
    elements: [
      { id: 1, type: 'cable', nodes: [1, 3], props },
      { id: 2, type: 'cable', nodes: [3, 2], props },
    ],
    restraints: [
      { node: 1, fixed: 0b111 },
      { node: 2, fixed: 0b111 },
    ],
    cases: [
      {
        name: '中点荷载',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 20,
          tolerance: 1e-10,
          maxIterations: 100,
          loadApplication: 'full',
        },
        // 每段索上的竖向均布荷载：索内部也要弯曲（不只是结点处的折线）。
        elementLoads: [
          { element: 1, components: [0, 0, -500] },
          { element: 2, components: [0, 0, -500] },
        ],
        forces: [{ node: 3, dof: 2, value: -load }],
      },
    ],
  }
}

test('原生 e2e：linear / modal / buckling / p-delta / nonlinear / arc-length / time-history / staged', { skip: SKIP }, async () => {
  const harness = nativeHarness()
  try {
    // linear
    const linear = await harness.solver.solve(beamAlongX())
    assert.equal(linear.provenance.backend, 'native')
    assert.match(linear.provenance.kernelVersion ?? '', /^\d/)
    const linearOutcome = linear.cases['恒载']
    assert.equal(linearOutcome?.kind, 'static')
    const linearResult = staticResultOf(linearOutcome)
    assert.ok(linearResult?.displacements !== undefined)
    assert.equal(linearResult.displacements.length, 12)
    assert.ok(linearResult.displacements[8]! < 0, '端部竖向位移应为负')
    assert.ok(Math.abs((linearResult.reactions?.[2] ?? 0) - 1000) < 1e-6, '竖向反力应为 1000')
    assert.equal(linearResult.localEndForces?.elementIds[0], 1)
    assert.equal(linearResult.localEndForces?.values.length, 12)

    // modal（含 participation）
    const modal = await harness.solver.solve(modalModel())
    const modalOutcome = modal.cases['模态']
    assert.equal(modalOutcome?.kind, 'modal')
    if (modalOutcome?.kind === 'modal') {
      assert.equal(modalOutcome.modal.frequencies.length, 3)
      assert.ok(modalOutcome.modal.frequencies.every((frequency) => frequency > 0))
      assert.equal(modalOutcome.modal.modes.length, 3)
      assert.ok(modalOutcome.modal.participation !== undefined, 'native modal 必须带参与系数')
      assert.equal(modalOutcome.modal.participation!.factors.length, 9)
      assert.equal(modalOutcome.modal.participation!.numModes, 3)
      assert.equal(modalOutcome.modal.participation!.numDirs, 3)
    }

    // response-spectrum：TS 侧用 native modal 的 participation 组合
    const spectrum = await harness.solver.solve(spectrumModel())
    const spectrumOutcome = spectrum.cases['反应谱']
    assert.equal(spectrumOutcome?.kind, 'response-spectrum')
    if (spectrumOutcome?.kind === 'response-spectrum') {
      assert.equal(spectrumOutcome.responseSpectrum.byDirection.length, 1)
      assert.ok(spectrumOutcome.responseSpectrum.modesUsed >= 1)
    }

    // buckling
    const buckling = await harness.solver.solve(bucklingModel())
    const bucklingOutcome = buckling.cases['屈曲']
    assert.equal(bucklingOutcome?.kind, 'buckling')
    if (bucklingOutcome?.kind === 'buckling') {
      assert.equal(bucklingOutcome.buckling.factors.length, 2)
      assert.ok(bucklingOutcome.buckling.factors.every((factor) => factor > 0))
      assert.equal(bucklingOutcome.buckling.modes.length, 2)
    }

    // p-delta
    const pdelta = await harness.solver.solve(pDeltaBeam())
    const pdeltaOutcome = pdelta.cases['恒载']
    assert.equal(pdeltaOutcome?.kind, 'p-delta')
    if (pdeltaOutcome?.kind === 'p-delta') {
      assert.equal(pdeltaOutcome.pDelta.converged, true)
      assert.equal(typeof pdeltaOutcome.pDelta.nearCritical, 'boolean')
      assert.ok((pdeltaOutcome.pDelta.iterationHistory?.length ?? 0) >= 1)
      assert.ok(pdeltaOutcome.result.displacements !== undefined)
    }

    // nonlinear-static
    const nonlinear = await harness.solver.solve(corotationalCantilever())
    const nonlinearOutcome = nonlinear.cases['恒载']
    assert.equal(nonlinearOutcome?.kind, 'nonlinear')
    if (nonlinearOutcome?.kind === 'nonlinear') {
      assert.equal(nonlinearOutcome.nonlinear.converged, true)
      assert.ok((nonlinearOutcome.nonlinear.displacements[8] ?? 0) < 0)
      assert.ok(nonlinearOutcome.nonlinear.stepIterations.length >= 1)
      assert.ok(
        Array.isArray(nonlinearOutcome.nonlinear.stepHistory) &&
          nonlinearOutcome.nonlinear.stepHistory.length === nonlinearOutcome.nonlinear.loadSteps,
        '原生侧车必须导出逐荷载步位移（stepHistory）',
      )
      assert.equal(
        nonlinearOutcome.nonlinear.stepHistory?.at(-1)?.displacements.length,
        nonlinearOutcome.nonlinear.displacements.length,
      )
      assert.ok(nonlinearOutcome.result.globalEndForces !== undefined)
    }

    // arc-length
    const arcLength = await harness.solver.solve(arcLengthCantilever())
    const arcOutcome = arcLength.cases['恒载']
    assert.equal(arcOutcome?.kind, 'arc-length')
    if (arcOutcome?.kind === 'arc-length') {
      assert.ok(arcOutcome.arcLength.path.length >= 2)
      assert.ok(arcOutcome.arcLength.finalDisplacements !== undefined)
      assert.equal(arcOutcome.arcLength.finalDisplacements.length, 12)
      assert.equal(typeof arcOutcome.arcLength.converged, 'boolean')
    }

    // time-history
    const transient = await harness.solver.solve(timeHistoryModel())
    const transientOutcome = transient.cases['地震']
    assert.equal(transientOutcome?.kind, 'time-history')
    if (transientOutcome?.kind === 'time-history') {
      assert.equal(transientOutcome.timeHistory.times.length, 3)
      assert.equal(transientOutcome.timeHistory.displacements.length, 3)
    }

    // staged
    const full = corotationalCantilever()
    const stageModel: AnalysisModel = {
      ...full,
      cases: [
        {
          ...(full.cases?.[0] as AnalysisCase),
          name: '阶段 1',
          forces: full.cases?.[0]?.forces ?? [],
        },
      ],
    }
    const staged = await harness.solver.solveStaged({
      model: full,
      stages: [{ name: '阶段 1', model: stageModel }],
    })
    assert.equal(staged.provenance.backend, 'native')
    assert.equal(staged.stages.length, 1)
    assert.equal(staged.converged, true)
    assert.equal(staged.stages[0]?.displacements.length, 12)
    assert.deepEqual([...staged.stages[0]!.activated], [1])

    // 非线性续算链（同样走 staged 程序）
    const chainSpec = (full.cases![0] as AnalysisCase).spec
    const chainModel: AnalysisModel = {
      ...full,
      cases: [
        {
          name: 'A',
          type: 'nonlinear-static',
          spec: chainSpec,
          forces: [{ node: 2, dof: 2, value: -600 }],
        } as AnalysisCase,
        {
          name: 'B',
          type: 'nonlinear-static',
          spec: chainSpec,
          continuesFrom: 'A',
          forces: [{ node: 2, dof: 2, value: -400 }],
        } as AnalysisCase,
      ],
    }
    const chain = await harness.solver.solveChain({ model: chainModel, caseNames: ['A', 'B'] })
    assert.equal(chain.provenance.backend, 'native')
    assert.equal(chain.failure, undefined)
    assert.deepEqual(Object.keys(chain.cases), ['A', 'B'])
    assert.ok(staticResultOf(chain.cases['A'])?.displacements !== undefined)
    assert.ok(staticResultOf(chain.cases['B'])?.displacements !== undefined)
  } finally {
    await harness.close()
  }
})

test('原生 e2e：staged shell3 / shell4（压力 / 膜荷载 / 自重）', { skip: SKIP }, async () => {
  const harness = nativeHarness()
  const close = (actual: number, expected: number, label: string, tolerance = 1e-9): void => {
    const allowed = tolerance * Math.max(1, Math.abs(expected))
    assert.ok(
      Math.abs(actual - expected) <= allowed,
      `${label}：实际 ${actual}，期望 ${expected}`,
    )
  }
  const spec = {
    type: 'nonlinear-static',
    numSteps: 4,
    tolerance: 1e-8,
    maxIterations: 60,
    loadApplication: 'full',
  } as const
  const reactionSum = (
    reactions: Float64Array | undefined,
    component: number,
  ): number => {
    assert.ok(reactions !== undefined)
    let total = 0
    for (let index = component; index < reactions.length; index += 6) {
      total += reactions[index] ?? 0
    }
    return total
  }
  try {
    const q1 = 800
    const q3 = -5_000
    const thickness = 0.2
    const density = 7850
    const area = 6
    const shell3Full: AnalysisModel = {
      dofs: 6,
      nodes: [
        { id: 1, coords: [0, 0, 0] },
        { id: 2, coords: [4, 0, 0] },
        { id: 3, coords: [0, 3, 0] },
      ],
      elements: [
        {
          id: 1,
          type: 'shell3',
          nodes: [1, 2, 3],
          props: { E: 200e9, nu: 0.3, thickness, density },
        },
      ],
      restraints: [
        { node: 1, fixed: 0b111111 },
        { node: 2, fixed: 0b111111 },
      ],
      cases: [{ name: '全套', type: 'nonlinear-static', spec }],
    }
    const shell3Stage: AnalysisModel = {
      ...shell3Full,
      cases: [
        {
          name: '阶段 1',
          type: 'nonlinear-static',
          spec,
          elementLoads: [{ element: 1, components: [q1, 0, q3] }],
          gravity: 1,
        },
      ],
    }
    const shell3 = await harness.solver.solveStaged({
      model: shell3Full,
      stages: [{ name: '阶段 1', model: shell3Stage }],
    })
    assert.equal(shell3.provenance.backend, 'native')
    assert.equal(shell3.converged, true)
    assert.equal(shell3.stages[0]?.activated.length, 1)
    const weight = density * thickness * area * 9.80665
    close(reactionSum(shell3.stages[0]?.reactions, 0), -q1 * area, 'native staged shell3 ΣRx', 1e-7)
    close(
      reactionSum(shell3.stages[0]?.reactions, 2),
      -(q3 * area - weight),
      'native staged shell3 ΣRz',
      1e-7,
    )

    const q4 = -4_000
    const shell4Area = 12
    const shell4Full: AnalysisModel = {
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
          type: 'shell4',
          nodes: [1, 2, 3, 4],
          props: { E: 200e9, nu: 0.3, thickness, density: 0 },
        },
      ],
      restraints: [
        { node: 1, fixed: 0b111111 },
        { node: 2, fixed: 0b111111 },
      ],
      cases: [{ name: '全套', type: 'nonlinear-static', spec }],
    }
    const shell4Stage: AnalysisModel = {
      ...shell4Full,
      cases: [
        {
          name: '阶段 1',
          type: 'nonlinear-static',
          spec,
          elementLoads: [{ element: 1, components: [-300, 500, q4] }],
        },
      ],
    }
    const shell4 = await harness.solver.solveStaged({
      model: shell4Full,
      stages: [{ name: '阶段 1', model: shell4Stage }],
    })
    assert.equal(shell4.provenance.backend, 'native')
    assert.equal(shell4.converged, true)
    close(reactionSum(shell4.stages[0]?.reactions, 0), 300 * shell4Area, 'native staged shell4 ΣRx', 1e-7)
    close(reactionSum(shell4.stages[0]?.reactions, 1), -500 * shell4Area, 'native staged shell4 ΣRy', 1e-7)
    close(
      reactionSum(shell4.stages[0]?.reactions, 2),
      -q4 * shell4Area,
      'native staged shell4 ΣRz',
      1e-7,
    )

  } finally {
    await harness.close()
  }
})

test('原生 e2e：派生查询 solid-stresses 与 tension-membrane', { skip: SKIP }, async () => {
  const harness = nativeHarness()
  try {
    // solid-stresses（linear hex8）
    const solid = await harness.solver.solve(hex8Model())
    const solidCase = solid.cases['恒载']
    assert.equal(solidCase?.kind, 'static')
    const solidResult = staticResultOf(solidCase)
    const stresses = solidResult?.solidStresses
    assert.ok(stresses !== undefined, 'native linear hex8 必须返回应力')
    assert.equal(stresses.length, 1)
    assert.equal(stresses[0]?.element, 1)
    assert.equal(stresses[0]?.kind, 'hex8')
    assert.ok((stresses[0]?.maxVonMises ?? 0) > 0, '应力不应全为零')
    assert.ok(stresses[0]?.points.length !== undefined && stresses[0].points.length > 0)

    // tension-membrane（nonlinear）
    const membrane = await harness.solver.solve(tensionMembraneModel())
    const membraneCase = membrane.cases['恒载']
    assert.equal(membraneCase?.kind, 'nonlinear')
    const membraneResult = staticResultOf(membraneCase)
    const forces = membraneResult?.tensionMembraneForces
    assert.ok(forces !== undefined, 'native nonlinear tension-membrane4 必须返回膜力')
    assert.equal(forces.length, 16)
    assert.ok(forces.every((force) => Number.isFinite(force.nx) && Number.isFinite(force.area)))
    assert.ok(forces.some((force) => force.area > 0))
  } finally {
    await harness.close()
  }
})

test('原生 e2e：悬链线索端力与真实索形（catenary / catenary-shape，非零垂度）', { skip: SKIP }, async () => {
  const harness = nativeHarness('native')
  try {
    const result = await harness.solver.solve(cableSagModel())
    assert.equal(result.provenance.backend, 'native')
    assert.equal(result.provenance.backendFallback, undefined)
    const caseResult = staticResultOf(result.cases['中点荷载'])
    assert.ok(caseResult !== undefined, '工况必须产出静力类结果')
    assert.ok(caseResult.displacements !== undefined)
    // 中点自由结点（node 3）竖向位移非零（真实垂度）。
    const dz = caseResult.displacements[2 * 3 + 2]!
    assert.ok(dz < -0.01, `中点应下垂（实际 z=${dz}）`)

    const forces = caseResult.catenaryForces
    assert.ok(forces !== undefined, '原生后端必须返回 catenaryForces')
    assert.equal(forces.length, 2)
    for (const force of forces) {
      assert.equal(force.slack, false)
      assert.ok(force.tension1 > 0 && force.tension2 > 0 && force.minTension > 0)
      assert.ok(force.endForce1.every(Number.isFinite))
      assert.ok(force.endForce2.every(Number.isFinite))
    }

    const shapes = caseResult.catenaryShapes
    assert.ok(shapes !== undefined, '原生后端必须返回 catenaryShapes')
    assert.equal(shapes.length, 2)
    for (const shape of shapes) {
      assert.equal(shape.points.length, 21)
      assert.ok(shape.points.every((point) => point.length === 3 && point.every(Number.isFinite)))
    }
    // 采样点必须沿真实悬链线（不是两端点之间的直线）。
    const shape = shapes[0]!
    const mid = shape.points[10]!
    const chordZ = 0.5 * (shape.points[0]![2] + shape.points[20]![2])
    assert.ok(mid[2] < chordZ, `索形中点 z=${mid[2]} 应低于弦线中点 ${chordZ}`)
  } finally {
    await harness.close()
  }
})

test('原生 e2e：auto 策略对悬链线索模型选择 native（查询能力已声明）', { skip: SKIP }, async () => {
  const harness = nativeHarness('auto')
  try {
    const result = await harness.solver.solve(cableSagModel())
    assert.equal(result.provenance.backend, 'native')
    assert.equal(result.provenance.backendFallback, undefined)
    const caseResult = staticResultOf(result.cases['中点荷载'])
    assert.ok(caseResult !== undefined)
    assert.ok(caseResult.catenaryForces !== undefined)
    assert.ok(caseResult.catenaryShapes !== undefined)
  } finally {
    await harness.close()
  }
})

test('原生 e2e：悬链线索梯形线荷载 / 索内集中荷载 / 温度 / 初应变', { skip: SKIP }, async () => {
  const harness = nativeHarness('native')
  try {
    const span = 10
    const model: AnalysisModel = {
      dofs: 3,
      nodes: [
        { id: 1, coords: [0, 0, 0] },
        { id: 2, coords: [span, 0, 0] },
      ],
      elements: [
        { id: 1, type: 'cable', nodes: [1, 2], props: { E: 2.0e11, A: 1.2e-3 } },
      ],
      restraints: [
        { node: 1, fixed: 0b111 },
        { node: 2, fixed: 0b111 },
      ],
      cases: [
        {
          name: '高级荷载',
          type: 'linear-static',
          spec: { type: 'linear-static' },
          elementLoads: [
            { element: 1, components: [0, 0, -1000], ramp: [0, 0, -2000] },
          ],
          elementPointLoads: [
            { element: 1, atFraction: 0.5, components: [0, 0, -5000] },
          ],
          temperatureLoads: [{ element: 1, dtUniform: -50, alpha: 1.2e-5 }],
          initialStrainLoads: [{ element: 1, eps0: -1e-4 }],
        } as AnalysisCase,
      ],
    }
    const result = await harness.solver.solve(model)
    assert.equal(result.provenance.backend, 'native')
    assert.equal(result.provenance.backendFallback, undefined)
    const caseResult = staticResultOf(result.cases['高级荷载'])
    assert.ok(caseResult !== undefined)
    const reactions = caseResult.reactions
    assert.ok(reactions !== undefined)
    assert.ok([...reactions].every((value) => Number.isFinite(value)))
    // 两端全固定：竖向反力之和 = 梯形线荷载总量 + 索内集中力。
    const totalZ = ((1000 + 2000) / 2) * span + 5000
    const sumZ = reactions[2]! + reactions[5]!
    assert.ok(
      Math.abs(sumZ - totalZ) < 1e-6 * totalZ,
      `竖向反力之和 ${sumZ} 应等于总荷载 ${totalZ}`,
    )
  } finally {
    await harness.close()
  }
})

test('原生 e2e：施工阶段悬链线索（阶段 0 与一次性非线性一致；阶段 1 新增索）', { skip: SKIP }, async () => {
  const harness = nativeHarness()
  try {
    const base = {
      dofs: 3,
      nodes: [
        { id: 1, coords: [0, 0, 0] as const },
        { id: 2, coords: [5, 0, 0] as const },
        { id: 3, coords: [10, 0, 0] as const },
      ],
      restraints: [
        { node: 1, fixed: 0b111 },
        { node: 3, fixed: 0b111 },
      ],
    }
    const spec = {
      type: 'nonlinear-static',
      numSteps: 20,
      tolerance: 1e-11,
      maxIterations: 80,
      loadApplication: 'full',
    } as const
    const cableCase = (
      name: string,
      extra: Partial<AnalysisCase> = {},
    ): AnalysisCase => ({ name, type: 'nonlinear-static', spec, ...extra }) as AnalysisCase
    const cableProps = (overrides: Readonly<Record<string, unknown>> = {}) => ({
      E: 2.0e11,
      A: 1.2e-3,
      ...overrides,
    })
    const element1 = { id: 1, type: 'cable', nodes: [1, 2] as const, props: cableProps() }
    const element2 = {
      id: 2,
      type: 'cable',
      nodes: [2, 3] as const,
      props: cableProps({ prestrain: -0.001 }),
    }
    const full: AnalysisModel = {
      ...base,
      elements: [element1, element2],
      cases: [cableCase('全套')],
    }
    const stage0: AnalysisModel = {
      ...base,
      elements: [element1],
      cases: [cableCase('阶段 1', { forces: [{ node: 2, dof: 2, value: -2_000 }] })],
    }
    const stage1: AnalysisModel = {
      ...base,
      elements: [element1, element2],
      cases: [cableCase('阶段 2')],
    }
    const staged = await harness.solver.solveStaged({
      model: full,
      stages: [
        { name: '阶段 1', model: stage0 },
        { name: '阶段 2', model: stage1 },
      ],
    })
    assert.equal(staged.provenance.backend, 'native')
    assert.equal(staged.converged, true)
    const first = staged.stages[0]
    const second = staged.stages[1]
    assert.ok(first !== undefined && second !== undefined)
    assert.equal(first.displacements.length, 3 * base.dofs)
    assert.equal(second.displacements.length, 3 * base.dofs)
    assert.deepEqual([...first.activated], [1])
    assert.deepEqual([...second.activated], [2])
    // 阶段 0 与一次性非线性静力一致。
    const oneShot = staticResultOf((await harness.solver.solve(stage0)).cases['阶段 1'])
    assert.ok(oneShot?.displacements !== undefined)
    for (let index = 0; index < first.displacements.length; index += 1) {
      const expected = oneShot.displacements[index]!
      const actual = first.displacements[index]!
      const scale = Math.max(1, Math.abs(expected))
      assert.ok(Math.abs(actual - expected) <= 1e-8 * scale, `阶段 0 位移[${index}]`)
    }
    assert.notEqual(
      second.displacements[1 * base.dofs + 2],
      first.displacements[1 * base.dofs + 2],
      '阶段 1 新增索应改变节点 2 的竖向位移',
    )
  } finally {
    await harness.close()
  }
})

test('原生 e2e：线性静力批量（frame3d）与逐工况逐位一致', { skip: SKIP }, async () => {
  if (BINARY === undefined) throw new Error('未找到原生 femrs 二进制')
  const native = new FemrsNativeBackend({ binaryPath: BINARY })
  let batchCalls = 0
  const original = native.solveLinearBatch.bind(native)
  native.solveLinearBatch = async (request) => {
    batchCalls += 1
    return original(request)
  }
  const solver = new FemrsSolver({ backends: [native], backendPolicy: 'native' })
  const base = withDensity(beamAlongX())
  const model: AnalysisModel = {
    ...base,
    cases: [
      {
        name: 'A',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 2, dof: 2, value: -1000 }],
        elementLoads: [{ element: 1, components: [0, -100, 0, 0, 0, 0] }],
      },
      {
        name: 'B',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        gravity: 1,
        forces: [{ node: 2, dof: 1, value: 500 }],
        elementLoads: [
          { element: 1, components: [0, -300, 0, 0, 0, 0], ramp: [0, -100, 0, 0, 0, 0] },
        ],
        temperatureLoads: [{ element: 1, dtUniform: 50, alpha: 1.2e-5 }],
      },
    ],
  }
  try {
    const batched = await solver.solve(model, { caseNames: ['A', 'B'] })
    assert.equal(batchCalls, 1, '两个线性静力工况应走一次 solve.batch')
    for (const name of ['A', 'B']) {
      const batchOutcome = batched.cases[name]
      assert.equal(batchOutcome?.kind, 'static', `${name} 应有静力结果`)
      const single = await solver.solveCase(model, name)
      assert.equal(single.kind, 'static', `${name} 单工况应有静力结果`)
      if (batchOutcome?.kind !== 'static' || single.kind !== 'static') {
        throw new Error(`${name} 的结果不是静力结果`)
      }
      assertSameCaseResultBits(batchOutcome.result, single.result, `frame3d/${name}`)
    }
  } finally {
    await native.close()
  }
})

test('原生 e2e：线性静力批量（shell3）与逐工况逐位一致', { skip: SKIP }, async () => {
  if (BINARY === undefined) throw new Error('未找到原生 femrs 二进制')
  const native = new FemrsNativeBackend({ binaryPath: BINARY })
  let batchCalls = 0
  const original = native.solveLinearBatch.bind(native)
  native.solveLinearBatch = async (request) => {
    batchCalls += 1
    return original(request)
  }
  const solver = new FemrsSolver({ backends: [native], backendPolicy: 'native' })
  const model: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [4, 0, 0] },
      { id: 3, coords: [0, 3, 0] },
    ],
    elements: [
      {
        id: 1,
        type: 'shell3',
        nodes: [1, 2, 3],
        props: { E: 200e9, nu: 0.3, thickness: 0.2, density: 7850 },
      },
    ],
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b111111 },
    ],
    cases: [
      {
        name: 'S1',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads: [{ element: 1, components: [800, 0, -5000] }],
      },
      {
        name: 'S2',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        gravity: 1,
        forces: [{ node: 3, dof: 2, value: -1000 }],
        elementLoads: [{ element: 1, components: [-300, 500, -4000] }],
      },
    ],
  }
  try {
    const batched = await solver.solve(model, { caseNames: ['S1', 'S2'] })
    assert.equal(batchCalls, 1, '两个线性静力工况应走一次 solve.batch')
    for (const name of ['S1', 'S2']) {
      const batchOutcome = batched.cases[name]
      assert.equal(batchOutcome?.kind, 'static', `${name} 应有静力结果`)
      const single = await solver.solveCase(model, name)
      assert.equal(single.kind, 'static', `${name} 单工况应有静力结果`)
      if (batchOutcome?.kind !== 'static' || single.kind !== 'static') {
        throw new Error(`${name} 的结果不是静力结果`)
      }
      assertSameCaseResultBits(batchOutcome.result, single.result, `shell3/${name}`)
    }
  } finally {
    await native.close()
  }
})

test('原生 e2e：无泄漏——close 后子进程退出、句柄释放无错误', { skip: SKIP }, async () => {
  const harness = nativeHarness()
  await harness.solver.solve(beamAlongX())
  await harness.close()
  // 再次 close 幂等（插件 dispose 可能重复调用）。
  await harness.close()
})
