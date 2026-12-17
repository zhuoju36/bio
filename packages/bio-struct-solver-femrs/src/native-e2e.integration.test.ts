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
  ElementLoad,
  Restraint,
} from '@building-in-one/bio-struct-analysis'

import { FemrsNativeBackend } from './backend-native.ts'
import { FemrsSolver } from './solver.ts'
import type { FemrsBackend } from './backend.ts'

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

function nativeHarness(): NativeHarness {
  if (BINARY === undefined) throw new Error('未找到原生 femrs 二进制')
  const native = new FemrsNativeBackend({ binaryPath: BINARY })
  const backends: FemrsBackend[] = [native]
  return {
    solver: new FemrsSolver({ backends, backendPolicy: 'native' }),
    close: () => native.close(),
  }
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

test('原生 e2e：无泄漏——close 后子进程退出、句柄释放无错误', { skip: SKIP }, async () => {
  const harness = nativeHarness()
  await harness.solver.solve(beamAlongX())
  await harness.close()
  // 再次 close 幂等（插件 dispose 可能重复调用）。
  await harness.close()
})
