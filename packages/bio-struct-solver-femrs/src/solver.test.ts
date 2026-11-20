import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { AnalysisModel, ElementReleases } from '@zhuoju36/bio-struct-analysis'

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
  hinge1: boolean | undefined
  hinge2: boolean | undefined
  udlY: number | undefined
  udlZ: number | undefined
  density: number | undefined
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
      hinge1?: boolean,
      hinge2?: boolean,
      udlY?: number,
      udlZ?: number,
      density?: number,
    ): void {
      this.frames.push({ id, n1, n2, e, a, iy, iz, j, hinge1, hinge2, udlY, udlZ, density })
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

test('求解：自重系数乘默认 g 后传给内核（内核要加速度，不是系数）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = beamAlongX()
  model.loadCases = [{ name: '恒载', gravity: 1 }]
  await solver.solve(model)
  // IR 的 gravity 是系数；内核 solveStaticWithGravity 要的是 m/s²。
  // 直接传系数会让 gravity: 1 的自重偏小约 9.8 倍，而且不会报错。
  assert.equal(models[0]!.gravity, 9.80665)
})

test('求解：自重加速度可由选项覆盖（系数 × 自定义 g）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never, gravity: 10 })
  const model = beamAlongX()
  model.loadCases = [{ name: '恒载', gravity: 1.2 }]
  await solver.solve(model)
  assert.equal(models[0]!.gravity, 12)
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
  await solver.solve(model)
  assert.equal(models[0]!.frames[0]!.density, 2500, '缺这一参时内核把自重当 0')
})

test('求解：非零弹簧支座显式失败，不静默忽略', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = beamAlongX()
  model.restraints = [{ node: 1, fixed: 0, springs: [1e6, 0, 0, 0, 0, 0] }]
  await assert.rejects(() => solver.solve(model), /弹簧支座尚未支持|尚未支持弹簧支座/)
})

test('求解：工况名 __proto__ 不会污染结果对象', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  const model = beamAlongX()
  model.loadCases = [{ name: '__proto__', forces: [{ node: 2, dof: 2, value: -1 }] }]
  model.combinations = [{ name: '含 __proto__ 的组合', factors: { ['__proto__']: 1.5 } }]

  const result = await solver.solve(model)

  assert.ok(Object.hasOwn(result.cases, '__proto__'), '工况名必须作为自有键存在')
  assert.ok(Object.hasOwn(result.cases, '含 __proto__ 的组合'), '组合结果也必须存在')
  assert.deepEqual(Object.keys(result.cases).sort(), ['__proto__', '含 __proto__ 的组合'].sort())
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

/** 在 beamAlongX 上换一个工况（IR 字段只读，所以重新构造对象）。 */
function beamWithLoadCase(
  loadCase: NonNullable<AnalysisModel['loadCases']>[number],
): AnalysisModel {
  return { ...beamAlongX(), loadCases: [loadCase] }
}

/** 在 beamAlongX 的第一个单元上加端部释放。 */
function beamWithReleases(releases: ElementReleases): AnalysisModel {
  const base = beamAlongX()
  return { ...base, elements: [{ ...base.elements[0]!, releases }] }
}

test('单元均布荷载：qy 映射到 udlY，qz 传 0', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(
    beamWithLoadCase({
      name: '恒载',
      elementLoads: [{ element: 1, components: [0, -8000, 0, 0, 0, 0] }],
    }),
  )
  const frame = models[0]!.frames[0]!
  assert.equal(frame.udlY, -8000, 'qy 应原样映射到 udlY')
  assert.equal(frame.udlZ, 0, '未施加的 qz 应显式传 0，而不是留下未定义的方向')
})

test('单元均布荷载：qz 映射到 udlZ，qy 传 0', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(
    beamWithLoadCase({
      name: '恒载',
      elementLoads: [{ element: 1, components: [0, 0, -9000, 0, 0, 0] }],
    }),
  )
  const frame = models[0]!.frames[0]!
  assert.equal(frame.udlY, 0)
  assert.equal(frame.udlZ, -9000)
})

test('单元均布荷载：qy 与 qz 同时施加', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(
    beamWithLoadCase({
      name: '恒载',
      elementLoads: [{ element: 1, components: [0, -1250, -2500, 0, 0, 0] }],
    }),
  )
  const frame = models[0]!.frames[0]!
  assert.equal(frame.udlY, -1250)
  assert.equal(frame.udlZ, -2500)
})

test('单元均布荷载：同一单元多条荷载按分量求和，仍只调一次 addFrame3D', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(
    beamWithLoadCase({
      name: '恒载',
      elementLoads: [
        { element: 1, components: [0, -3000, 0, 0, 0, 0] },
        { element: 1, components: [0, 0, -4000, 0, 0, 0] },
        { element: 1, components: [0, -500, 0, 0, 0, 0] },
      ],
    }),
  )
  assert.equal(models[0]!.frames.length, 1, '一个单元只应调用一次 addFrame3D')
  const frame = models[0]!.frames[0]!
  assert.equal(frame.udlY, -3500)
  assert.equal(frame.udlZ, -4000)
})

test('单元均布荷载：没有单元荷载时 udl 保持未定义', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(beamAlongX())
  const frame = models[0]!.frames[0]!
  assert.equal(frame.udlY, undefined)
  assert.equal(frame.udlZ, undefined)
})

test('单元均布荷载：非零 qx / 分布力矩显式失败，不静默忽略', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () =>
      solver.solve(
        beamWithLoadCase({
          name: '恒载',
          elementLoads: [{ element: 1, components: [-1, 0, 0, 0, 0, 0] }],
        }),
      ),
    /下标 0/,
  )

  await assert.rejects(
    () =>
      solver.solve(
        beamWithLoadCase({
          name: '恒载',
          elementLoads: [{ element: 1, components: [0, 0, 0, 0, 0, 1] }],
        }),
      ),
    /下标 5/,
  )
})

test('端部释放：i 端 ["ry", "rz"] 映射为 hinge1', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(beamWithReleases({ i: ['ry', 'rz'] }))
  const frame = models[0]!.frames[0]!
  assert.equal(frame.hinge1, true)
  assert.equal(frame.hinge2, false)
})

test('端部释放：j 端映射为 hinge2，两端都释放则两个都为 true', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await solver.solve(beamWithReleases({ j: ['ry', 'rz'] }))
  assert.deepEqual(
    [models[0]!.frames[0]!.hinge1, models[0]!.frames[0]!.hinge2],
    [false, true],
  )

  await solver.solve(beamWithReleases({ i: ['ry', 'rz'], j: ['rz', 'ry'] }))
  assert.deepEqual(
    [models[1]!.frames[0]!.hinge1, models[1]!.frames[0]!.hinge2],
    [true, true],
  )
})

test('端部释放：没有 releases 时两端都是刚接', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(beamAlongX())
  const frame = models[0]!.frames[0]!
  assert.equal(frame.hinge1, false)
  assert.equal(frame.hinge2, false)
})

test('端部释放：femrs 表达不了的组合显式失败（rx / 单轴铰）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  // 扭转释放：femrs 的 hinge 不释放 rx
  await assert.rejects(
    () => solver.solve(beamWithReleases({ i: ['rx'] })),
    /无法用 femrs 表达/,
  )
  // 只释放一个弯曲方向：femrs 只有"同时释放 ry+rz"的球铰
  await assert.rejects(
    () => solver.solve(beamWithReleases({ i: ['ry'] })),
    /无法用 femrs 表达/,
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

  await assert.rejects(() => solver.solve(model), /无法规范化的对象/)
  assert.equal(loadCalls, 0, '哈希必须在加载内核之前完成，不能算完才发现模型不能哈希')
})
