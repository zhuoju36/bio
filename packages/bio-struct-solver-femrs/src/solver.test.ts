import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { AnalysisModel } from '@zhuoju36/bio-struct-analysis'

import type { FemrsStaticResult } from './module.ts'
import { FemrsSolver, femrsLocalAxes } from './solver.ts'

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
}

interface RecordedModel {
  ndf: number
  frames: RecordedFrame[]
  nodes: number[]
  fixed: Map<number, number[]>
  loads: { node: number; comp: number; value: number }[]
  gravity: number | undefined
}

function makeFakeModule(): {
  module: { FemModel: new (ndf: number) => unknown; version(): string }
  models: RecordedModel[]
} {
  const models: RecordedModel[] = []

  class FakeModel implements RecordedModel {
    ndf: number
    frames: RecordedFrame[] = []
    nodes: number[] = []
    fixed = new Map<number, number[]>()
    loads: { node: number; comp: number; value: number }[] = []
    gravity: number | undefined

    constructor(ndf: number) {
      this.ndf = ndf
      models.push(this)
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
    ): void {
      this.frames.push({ id, n1, n2, e, a, iy, iz, j })
    }
    fixNode(node: number, comps: number[]): void {
      this.fixed.set(node, comps)
    }
    addLoad(node: number, comp: number, value: number): void {
      this.loads.push({ node, comp, value })
    }
    #result(): FemrsStaticResult {
      const n = this.ndf * this.nodes.length
      return {
        displacements: new Float64Array(n),
        reactions: new Float64Array(n),
        mass: new Float64Array(n),
        nDofs: n,
        nSystemDofs: n,
      }
    }
    solveStatic(): FemrsStaticResult {
      return this.#result()
    }
    solveStaticWithGravity(gravity: number): FemrsStaticResult {
      this.gravity = gravity
      return this.#result()
    }
  }

  return {
    module: { FemModel: FakeModel, version: () => 'fake-1.0.0' },
    models,
  }
}

/** 一根沿全局 X 的梁，截面 300×600（宽 300 沿 Y，高 600 沿 Z）。 */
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
          bDir: [0, 1, 0],
          hDir: [0, 0, 1],
        },
      },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
    loadCases: [{ name: '恒载', forces: [{ node: 2, dof: 2, value: -1000 }] }],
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
          bDir: [1, 0, 0],
          hDir: [0, 1, 0],
        },
      },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
    loadCases: [{ name: '恒载', forces: [{ node: 2, dof: 0, value: 100 }] }],
  }
}

test('femrs 局部轴：水平杆件沿 X', () => {
  const { ex, ey, ez } = femrsLocalAxes([0, 0, 0], [6, 0, 0])
  assertVector(ex, [1, 0, 0])
  assertVector(ey, [0, 1, 0])
  assertVector(ez, [0, 0, 1])
})

test('femrs 局部轴：竖向杆件沿 Z（局部 y 退化为全局 x）', () => {
  const { ex, ey, ez } = femrsLocalAxes([0, 0, 0], [0, 0, 4])
  assertVector(ex, [0, 0, 1])
  assertVector(ey, [1, 0, 0], '竖杆的局部 y 取全局 x')
  assertVector(ez, [0, 1, 0])
})

test('惯性矩投影：水平梁 300×600 的强轴惯性矩落在 femrs 局部 y 上', () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  return solver.solve(beamAlongX()).then(() => {
    const frame = models[0]!.frames[0]!
    // 强轴 I = b·h³/12 = 0.3 × 0.6³ / 12 = 5.4e-3
    assert.ok(Math.abs(frame.iy - 5.4e-3) < 1e-12, `iy = ${frame.iy}`)
    // 弱轴 I = h·b³/12 = 0.6 × 0.3³ / 12 = 1.35e-3
    assert.ok(Math.abs(frame.iz - 1.35e-3) < 1e-12, `iz = ${frame.iz}`)
  })
})

test('惯性矩投影：竖向柱 400×600 的强轴惯性矩落在 femrs 局部 y 上', () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  return solver.solve(columnAlongZ()).then(() => {
    const frame = models[0]!.frames[0]!
    // 绕全局 x（femrs 局部 y）的惯性矩 = b·h³/12 = 0.4 × 0.6³ / 12
    assert.ok(Math.abs(frame.iy - (0.4 * 0.6 ** 3) / 12) < 1e-12, `iy = ${frame.iy}`)
    // 绕全局 y（femrs 局部 z）的惯性矩 = h·b³/12 = 0.6 × 0.4³ / 12
    assert.ok(Math.abs(frame.iz - (0.6 * 0.4 ** 3) / 12) < 1e-12, `iz = ${frame.iz}`)
  })
})

test('求解：结果带完整溯源信息', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({
    load: () => module as never,
    derivationFingerprint: 'default/v1',
    standards: ['GB50009-2012'],
  })

  const result = await solver.solve(beamAlongX())

  assert.equal(result.provenance.solverId, 'femrs')
  assert.equal(result.provenance.solverVersion, 'fake-1.0.0')
  assert.equal(result.provenance.derivationFingerprint, 'default/v1')
  assert.deepEqual(result.provenance.standards, ['GB50009-2012'])
  assert.ok(result.provenance.inputHash.length > 0, '必须有输入哈希')
  assert.deepEqual(result.provenance.elementTypes, ['frame3d'])
  assert.ok(result.cases['恒载'], '应按工况名索引结果')
})

test('求解：相同输入得到相同的输入哈希', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const a = await solver.solve(beamAlongX())
  const b = await solver.solve(beamAlongX())
  assert.equal(a.provenance.inputHash, b.provenance.inputHash)
})

test('求解：不支持的单元类型显式失败', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = beamAlongX()
  model.elements[0] = { id: 1, type: 'shell4', nodes: [1, 2], props: {} }
  await assert.rejects(() => solver.solve(model), /不支持这些单元类型/)
})

test('求解：模型不自洽时拒绝求解', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = beamAlongX()
  model.elements[0] = { ...model.elements[0]!, nodes: [1, 99] }
  await assert.rejects(() => solver.solve(model), /分析模型不自洽/)
})

test('求解：缺截面方向时显式失败，不猜惯性矩', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = beamAlongX()
  model.elements[0] = {
    ...model.elements[0]!,
    props: { E: 3.0e10, b: 0.3, h: 0.6 },
  }
  await assert.rejects(() => solver.solve(model), /缺少必需属性 bDir/)
})

test('求解：约束掩码正确展开为自由度列表', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = beamAlongX()
  model.restraints = [{ node: 1, fixed: 0b000111 }]
  await solver.solve(model)
  assert.deepEqual(models[0]!.fixed.get(1), [0, 1, 2])
})

test('求解：自重系数传给内核', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = beamAlongX()
  model.loadCases = [{ name: '恒载', gravity: 1 }]
  await solver.solve(model)
  assert.equal(models[0]!.gravity, 1)
})

test('求解：荷载组合按线性叠加', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = beamAlongX()
  model.loadCases = [
    { name: '恒载', forces: [{ node: 2, dof: 2, value: -100 }] },
    { name: '活载', forces: [{ node: 2, dof: 2, value: -50 }] },
  ]
  model.combinations = [{ name: '基本组合', factors: { 恒载: 1.2, 活载: 1.4 } }]

  const result = await solver.solve(model)

  assert.ok(result.cases['恒载'])
  assert.ok(result.cases['活载'])
  assert.ok(result.cases['基本组合'], '组合结果应出现')
})

test('求解：只解指定工况', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = beamAlongX()
  model.loadCases = [
    { name: '恒载', forces: [{ node: 2, dof: 2, value: -100 }] },
    { name: '活载', forces: [{ node: 2, dof: 2, value: -50 }] },
  ]

  const result = await solver.solve(model, { caseName: '活载' })

  assert.equal(models.length, 1, '只应建一次模型')
  assert.deepEqual(Object.keys(result.cases), ['活载'])
})

test('求解：指定不存在的工况时显式失败', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(() => solver.solve(beamAlongX(), { caseName: '幽灵' }), /没有工况/)
})

test('求解：单元均布荷载暂不支持时显式拒绝', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = beamAlongX()
  model.loadCases = [
    { name: '恒载', elementLoads: [{ element: 1, components: [0, 0, 0, 0, 0, 0] }] },
  ]
  await assert.rejects(() => solver.solve(model), /暂不支持单元上的均布荷载/)
})
