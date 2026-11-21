import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  AnalysisElement,
  AnalysisModel,
  AnalysisNode,
  ElementReleases,
  Point3,
  Restraint,
  SurfaceLoad,
} from '@zhuoju36/bio-struct-analysis'
import { StructModelStore, rectanglePrincipalMoments } from '@zhuoju36/bio-struct-model'
import type { StructMember, StructModel } from '@zhuoju36/bio-struct-model'

import type {
  FemrsBucklingResult,
  FemrsModalResult,
  FemrsStaticResult,
  FemrsTransientResult,
} from './module.ts'
import { createNodeLoader } from './node-loader.ts'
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
  nu: number | undefined
  asY: number | undefined
  asZ: number | undefined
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

interface RecordedModel {
  ndf: number
  frames: RecordedFrame[]
  shells: RecordedShell[]
  nodes: number[]
  fixed: Map<number, number[]>
  loads: { node: number; comp: number; value: number }[]
  gravity: number | undefined
  /** `solveModal` 收到的模态数（按调用顺序）。 */
  modalCalls: number[]
  /** `solveBuckling` 收到的模态数（按调用顺序）。 */
  bucklingCalls: number[]
  /** `addPattern` 收到的时程荷载（按调用顺序）。 */
  patterns: { node: number; comp: number; kind: string; a: number; b: number; c: number }[]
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
    /** `solveBuckling` 的返回值；缺省时调用会抛。 */
    readonly buckling?: FemrsBucklingResult
    /** `solveTransient` 的返回值；缺省时调用会抛。 */
    readonly transient?: FemrsTransientResult
  } = {},
): {
  module: { FemModel: new (ndf: number) => unknown; version(): string }
  models: RecordedModel[]
} {
  const models: RecordedModel[] = []

  class FakeModel implements RecordedModel {
    ndf: number
    frames: RecordedFrame[] = []
    shells: RecordedShell[] = []
    nodes: number[] = []
    fixed = new Map<number, number[]>()
    loads: { node: number; comp: number; value: number }[] = []
    gravity: number | undefined
    modalCalls: number[] = []
    bucklingCalls: number[] = []
    patterns: { node: number; comp: number; kind: string; a: number; b: number; c: number }[] = []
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
      })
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
      this.shells.push({ id, nodes: [...nodes], e, nu, thickness, density, pressure })
    }
    fixNode(node: number, comps: number[]): void {
      this.fixed.set(node, comps)
    }
    addLoad(node: number, comp: number, value: number): void {
      this.loads.push({ node, comp, value })
    }
    #result(): FemrsStaticResult {
      const n = this.ndf * this.nodes.length
      const endForces = options.endForces?.(this.caseIndex)
      return {
        displacements: new Float64Array(n),
        reactions: new Float64Array(n),
        mass: new Float64Array(n),
        nDofs: n,
        nSystemDofs: n,
        ...(endForces === undefined ? {} : endForces),
      }
    }
    solveStatic(): FemrsStaticResult {
      return this.#result()
    }
    solveStaticWithGravity(gravity: number): FemrsStaticResult {
      this.gravity = gravity
      return this.#result()
    }
    solveModal(numModes: number): FemrsModalResult {
      this.modalCalls.push(numModes)
      if (options.modal === undefined) {
        throw new Error('替身模块没有配置模态结果：适配层不应在静力模型上调用 solveModal')
      }
      return options.modal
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
  // shell4 自本任务起已支持，这里用内核有、适配层还没接的 hex8 验证同一道闸门。
  model.elements[0] = { id: 1, type: 'hex8', nodes: [1, 2], props: {} }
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

test('截面来源：只给 properties 路径（无 b/h）可求解，J 原样传入、Iy/Iz 由 Iu/Iv 投影', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await solver.solve(
    beamWithProps({ E: E_MODULUS, ...EQUIVALENT_MOMENTS, bDir: [0, 1, 0], hDir: [0, 0, 1] }),
  )

  const frame = models[0]!.frames[0]!
  // 这就是文档层 properties 路径派生出的 props 形状：只有 A/Iu/Iv/J，没有 b/h。
  assert.equal(frame.a, EQUIVALENT_MOMENTS.A, 'A 直接取 props.A')
  assert.equal(frame.j, EQUIVALENT_MOMENTS.J, 'J 直接取 props.J，不由 Iu/Iv 重算')
  // 沿 X 的梁：femrs 局部 y = 全局 Y = bDir，局部 z = 全局 Z = hDir。
  assert.equal(frame.iy, EQUIVALENT_MOMENTS.Iu, '强轴 Iu 落在局部 y')
  assert.equal(frame.iz, EQUIVALENT_MOMENTS.Iv, '弱轴 Iv 落在局部 z')
})

test('截面来源：properties 路径与等价矩形 b/h 路径的 addFrame3D 参数逐位一致', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await solver.solve(beamAlongX())
  await solver.solve(
    beamWithProps({ E: E_MODULUS, ...EQUIVALENT_MOMENTS, bDir: [0, 1, 0], hDir: [0, 0, 1] }),
  )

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

  // b=h=0.9 是**故意**与 A/Iu/Iv/J 不一致的尺寸，用来抓"特性被尺寸覆盖"。
  await solver.solve(
    beamWithProps({
      E: E_MODULUS,
      ...EQUIVALENT_MOMENTS,
      b: 0.9,
      h: 0.9,
      bDir: [0, 1, 0],
      hDir: [0, 0, 1],
    }),
  )

  const frame = models[0]!.frames[0]!
  const fromWrongDimensions = rectanglePrincipalMoments({ b: 0.9, h: 0.9 })
  assert.equal(frame.a, EQUIVALENT_MOMENTS.A)
  assert.equal(frame.iy, EQUIVALENT_MOMENTS.Iu)
  assert.equal(frame.iz, EQUIVALENT_MOMENTS.Iv)
  assert.equal(frame.j, EQUIVALENT_MOMENTS.J)
  assert.notEqual(frame.iy, fromWrongDimensions.Iu, '若用了 b/h，iy 会是另一个值')
})

test('截面来源：既无 properties 也无 b/h 时显式失败，消息含两类键名与实际键', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () => solver.solve(beamWithProps({ E: E_MODULUS, bDir: [0, 1, 0], hDir: [0, 0, 1] })),
    (error: unknown) => {
      assert.ok(error instanceof Error, '应抛 Error')
      assert.match(error.message, /properties\.A\/Iu\/Iv\/J/, '必须点名显式特性这条路')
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
      solver.solve(
        beamWithProps({
          E: E_MODULUS,
          ...EQUIVALENT_MOMENTS,
          A: 0,
          // b/h 有效——如果实现"先看有效性再选路径"，就会静默用它们。
          b: 0.3,
          h: 0.6,
          bDir: [0, 1, 0],
          hDir: [0, 0, 1],
        }),
      ),
    /A\/Iu\/Iv\/J 不合法[\s\S]*A=0[\s\S]*不会退回 b\/h/,
  )
})

test('截面来源：A 为负数时显式失败', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () =>
      solver.solve(
        beamWithProps({
          E: E_MODULUS,
          ...EQUIVALENT_MOMENTS,
          A: -0.18,
          b: 0.3,
          h: 0.6,
          bDir: [0, 1, 0],
          hDir: [0, 0, 1],
        }),
      ),
    /A\/Iu\/Iv\/J 不合法[\s\S]*A=-0\.18/,
  )
})

test('截面来源：A 为 NaN 时显式失败', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () =>
      solver.solve(
        beamWithProps({
          E: E_MODULUS,
          ...EQUIVALENT_MOMENTS,
          A: Number.NaN,
          b: 0.3,
          h: 0.6,
          bDir: [0, 1, 0],
          hDir: [0, 0, 1],
        }),
      ),
    /A\/Iu\/Iv\/J 不合法[\s\S]*A=NaN/,
  )
})

test('截面来源：J 为 Infinity 时显式失败（任一特性键非法都不放行）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () =>
      solver.solve(
        beamWithProps({
          E: E_MODULUS,
          ...EQUIVALENT_MOMENTS,
          J: Number.POSITIVE_INFINITY,
          b: 0.3,
          h: 0.6,
          bDir: [0, 1, 0],
          hDir: [0, 0, 1],
        }),
      ),
    /J 缺失或不是正的有限数[\s\S]*J=Infinity/,
  )
})

test('截面来源：A/Iu/Iv/J 只给一部分时显式失败并点名缺项，不回退 b/h', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () =>
      solver.solve(
        beamWithProps({
          E: E_MODULUS,
          A: EQUIVALENT_MOMENTS.A,
          Iu: EQUIVALENT_MOMENTS.Iu,
          // 缺 Iv / J；b/h 有效，但特性键已经"认领"了这条路径。
          b: 0.3,
          h: 0.6,
          bDir: [0, 1, 0],
          hDir: [0, 0, 1],
        }),
      ),
    /Iv \/ J 缺失或不是正的有限数/,
  )
})

test('截面来源：properties 路径缺 bDir / hDir 仍显式失败（方向与特性来源无关）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () => solver.solve(beamWithProps({ E: E_MODULUS, ...EQUIVALENT_MOMENTS })),
    /缺少必需属性 bDir/,
  )
})

test('截面来源：矩形路径 b 为 0 时显式失败，不退化成零刚度', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(
    () =>
      solver.solve(
        beamWithProps({ E: E_MODULUS, b: 0, h: 0.6, bDir: [0, 1, 0], hDir: [0, 0, 1] }),
      ),
    /b\/h[\s\S]*b=0/,
  )
})

test('截面来源：properties 路径的主轴与 femrs 局部轴不重合时按投影计算', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  // 绕 X 轴把截面主轴转一个角度（两组方向单位正交）。
  const bDir = [0, 0.6, 0.8]
  const hDir = [0, -0.8, 0.6]
  await solver.solve(beamWithProps({ E: E_MODULUS, ...EQUIVALENT_MOMENTS, bDir, hDir }))

  const frame = models[0]!.frames[0]!
  // ey = (0,1,0)：Iy = Iu·(ey·u)² + Iv·(ey·v)² = Iu·0.36 + Iv·0.64
  // ez = (0,0,1)：Iz = Iu·0.64 + Iv·0.36
  const expectedIy = EQUIVALENT_MOMENTS.Iu * 0.6 * 0.6 + EQUIVALENT_MOMENTS.Iv * 0.8 * 0.8
  const expectedIz = EQUIVALENT_MOMENTS.Iu * 0.8 * 0.8 + EQUIVALENT_MOMENTS.Iv * 0.6 * 0.6
  assert.ok(Math.abs(frame.iy - expectedIy) < 1e-15, `iy = ${frame.iy}，期望 ${expectedIy}`)
  assert.ok(Math.abs(frame.iz - expectedIz) < 1e-15, `iz = ${frame.iz}，期望 ${expectedIz}`)
  assert.notEqual(frame.iy, EQUIVALENT_MOMENTS.Iu, '投影必须真的发生，不能把 Iu 直接当 iy')
})

test('截面来源：E 不是正的有限数时显式失败，并列出实际 props 键', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  // 键存在（能过 IR 校验的 requiredProps），但值不是数字——只能由适配层挡住。
  await assert.rejects(
    () =>
      solver.solve(
        beamWithProps({
          E: '3e10',
          ...EQUIVALENT_MOMENTS,
          bDir: [0, 1, 0],
          hDir: [0, 0, 1],
        }),
      ),
    /弹性模量 E="3e10" 非法[\s\S]*实际 props 键/,
  )

  // NaN E 同样必须挡住：否则刚度矩阵整片 NaN，内核不会报错。
  await assert.rejects(
    () =>
      solver.solve(
        beamWithProps({
          E: Number.NaN,
          ...EQUIVALENT_MOMENTS,
          bDir: [0, 1, 0],
          hDir: [0, 0, 1],
        }),
      ),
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

  await solver.solve(withElementProps(beamAlongX(), { nu: 0.2 }))
  await solver.solve(beamAlongX())

  assert.equal(models[0]!.frames[0]!.nu, 0.2)
  // 缺省必须原样交给 wasm（它的兼容缺省是 0.3）；适配层补 0.3 会让
  // "材料没给 ν"与"材料给了 0.3"在结果里再也分不开。
  assert.equal(models[1]!.frames[0]!.nu, undefined)
})

test('剪切面积：水平梁 Asu→as_y、Asv→as_z（与 Iu→iy、Iv→iz 同一投影）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  // 沿 +X 的梁：bDir = 全局 Y = 局部 y，hDir = 全局 Z = 局部 z。
  await solver.solve(withElementProps(beamAlongX(), { Asu: 0.12, Asv: 0.2 }))

  const frame = models[0]!.frames[0]!
  assert.equal(frame.asY, 0.12, 'Asu 是剪力沿 u 的剪切面积，落在局部 y')
  assert.equal(frame.asZ, 0.2, 'Asv 是剪力沿 v 的剪切面积，落在局部 z')
})

test('剪切面积：竖向柱 u→局部 y、v→局部 z（两种杆件的局部轴退化不同）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  // 竖杆：局部 y = 全局 x = bDir，局部 z = 全局 y = hDir。
  await solver.solve(withElementProps(columnAlongZ(), { Asu: 0.3, Asv: 0.4 }))

  const frame = models[0]!.frames[0]!
  assert.equal(frame.asY, 0.3)
  assert.equal(frame.asZ, 0.4)
})

test('剪切面积：截面主轴旋转时按平方权重投影（与 Iu/Iv 同一公式）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  const bDir = [0, 0.6, 0.8]
  const hDir = [0, -0.8, 0.6]
  await solver.solve(withElementProps(beamAlongX(), { bDir, hDir, Asu: 1, Asv: 4 }))

  const frame = models[0]!.frames[0]!
  // ey = (0,1,0)：as_y = Asu·(ey·u)² + Asv·(ey·v)² = 1×0.36 + 4×0.64
  // ez = (0,0,1)：as_z = Asu·(ez·u)² + Asv·(ez·v)² = 1×0.64 + 4×0.36
  const expectedAsY = 1 * 0.6 * 0.6 + 4 * 0.8 * 0.8
  const expectedAsZ = 1 * 0.8 * 0.8 + 4 * 0.6 * 0.6
  assert.ok(Math.abs(frame.asY - expectedAsY) < 1e-15, `asY = ${frame.asY}`)
  assert.ok(Math.abs(frame.asZ - expectedAsZ) < 1e-15, `asZ = ${frame.asZ}`)
  assert.notEqual(frame.asY, frame.asZ, '投影必须真的发生，不能把 Asu 直接当 as_y')
})

test('剪切面积：都不给时 as_y/as_z 传 undefined（内核按 κ·A）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(beamAlongX())
  const frame = models[0]!.frames[0]!
  assert.equal(frame.asY, undefined)
  assert.equal(frame.asZ, undefined)
})

test('剪切面积：Infinity 表示该方向忽略剪切，且不会变成 NaN', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  // 两向都 Infinity：退化 Euler–Bernoulli（内核 φ = 0）。
  await solver.solve(
    withElementProps(beamAlongX(), {
      Asu: Number.POSITIVE_INFINITY,
      Asv: Number.POSITIVE_INFINITY,
    }),
  )
  // 只给一向 Infinity：另一方向的有限值不能被 Infinity×0 污染成 NaN。
  await solver.solve(
    withElementProps(beamAlongX(), { Asu: Number.POSITIVE_INFINITY, Asv: 0.15 }),
  )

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
    () => solver.solve(withElementProps(beamAlongX(), { Asu: 0.15 })),
    /只给出了一个主方向剪切面积[\s\S]*必须成对给出/,
  )
})

test('剪切面积：非正 / NaN 时显式失败，不静默退化成零刚度', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  for (const bad of [0, -0.15, Number.NaN]) {
    await assert.rejects(
      () => solver.solve(withElementProps(beamAlongX(), { Asu: bad, Asv: 0.15 })),
      /Asu=.*非法[\s\S]*剪切面积必须是正的有限数/,
      `Asu=${String(bad)} 应被拒绝`,
    )
  }
})

test('材料 ν：≤ −1 或非有限时显式失败（G 会变负 / NaN）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  for (const bad of [-1, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
    await assert.rejects(
      () => solver.solve(withElementProps(beamAlongX(), { nu: bad })),
      /泊松比 nu=.*非法[\s\S]*G = E\/\(2\(1\+ν\)\)/,
      `nu=${String(bad)} 应被拒绝`,
    )
  }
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

/* ───────────── 主轴转角的安全闸：非零 → 显式拒绝，绝不当 0 ───────────── */

test('主轴转角：缺省 / 0 / ±1e-10 都照常求解（对称截面与浮点噪声）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  // 缺省：矩形/H/箱形/圆管/槽钢/T 形等对称截面的派生形状本来就不写这个键。
  await solver.solve(beamAlongX())
  // 派生层实际会写 0（"缺字段是不是 0"不用适配层猜）。
  await solver.solve(withElementProps(beamAlongX(), { principalAngle: 0 }))
  // 浮点噪声：atan2 半角可能给出 1e-17 量级的值，不能因此拒绝正常截面。
  await solver.solve(withElementProps(beamAlongX(), { principalAngle: 1e-10 }))
  await solver.solve(withElementProps(beamAlongX(), { principalAngle: -1e-10 }))

  assert.equal(models.length, 4, '四条模型都应真的求解（闸不能误伤零转角截面）')
  for (const model of models) {
    assert.equal(model.frames.length, 1)
    // 零转角时仍走原来的投影：强轴 Iu 落在局部 y 上。
    assert.ok(Math.abs(model.frames[0]!.iy - 5.4e-3) < 1e-12, `iy = ${model.frames[0]!.iy}`)
  }
})

test('主轴转角：Z 檩条 0.243 rad 显式失败，消息含角度、原因与绕过办法', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  const angle = 0.243 // 冷弯 Z 檩条的典型主轴转角量级
  const degrees = (angle * 180) / Math.PI

  await assert.rejects(
    () =>
      solver.solve(
        withElementProps(beamAlongX(), {
          principalAngle: angle,
          section: 'Z200 檩条',
          sectionId: 9,
        }),
      ),
    (error: unknown) => {
      assert.ok(error instanceof Error, '应抛 Error')
      assert.match(error.message, /单元 1/, '必须点名是哪个单元')
      assert.match(error.message, /Z200 檩条/, '有截面名时应一并给出')
      assert.match(error.message, /截面 id 9/, '有截面 id 时应一并给出')
      assert.ok(error.message.includes(String(angle)), `必须给出弧度值 ${angle}`)
      assert.ok(error.message.includes(String(degrees)), `必须给出角度值 ${degrees}`)
      assert.match(error.message, /frame3d/, '必须说明内核限制')
      assert.match(error.message, /局部轴由杆件几何决定/, '必须说明为什么不能旋转')
      assert.match(error.message, /弯曲刚度落到错误方向/, '必须说明忽略转角的后果')
      assert.match(error.message, /Iyz/, '必须说明丢掉惯性积耦合项')
      assert.match(error.message, /properties/, '必须给出 properties 绕过办法')
      assert.match(error.message, /T16/, '必须指出完整支持的排期')
      return true
    },
  )
})

test('主轴转角：等边角钢 π/4 显式失败（不同量级都拦）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  const angle = Math.PI / 4
  const degrees = (angle * 180) / Math.PI

  await assert.rejects(
    () => solver.solve(withElementProps(beamAlongX(), { principalAngle: angle })),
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
    () => solver.solve(withElementProps(beamAlongX(), { principalAngle: Number.NaN })),
    /principalAngle=NaN 非法/,
  )
  await assert.rejects(
    () => solver.solve(withElementProps(beamAlongX(), { principalAngle: '0' })),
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
    loadCases: [{ name: '恒载', forces: [{ node: 3, dof: 2, value: -1000 }] }],
  }
}

test('求解：supportedTypes 同时声明 frame3d 与 shell4', () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  assert.deepEqual([...solver.supportedTypes], ['frame3d', 'shell4'])
})

test('求解：shell4 调用 addShell4（E / ν / 厚度 / 密度逐位正确），不调 addFrame3D', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  await solver.solve(shellModel())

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

  await solver.solve(shellModel({ E: 3.0e10, nu: 0.2, thickness: 0.2, density: 2500 }))
  assert.equal(models[0]!.shells[0]!.density, 2500)
})

test('求解：shell4 缺 thickness 时由 IR 校验拒绝（requiredProps）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    () => solver.solve(shellModel({ E: 3.0e10, nu: 0.2 })),
    /缺少必需属性 thickness/,
  )
})

test('求解：shell4 的 E / 厚度非法时显式失败（不让 NaN 进刚度矩阵）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    () => solver.solve(shellModel({ E: '3e10', nu: 0.2, thickness: 0.2 })),
    /弹性模量 E="3e10" 非法/,
  )
  await assert.rejects(
    () => solver.solve(shellModel({ E: 3.0e10, nu: 0.2, thickness: 0 })),
    /壳厚 thickness=0 非法/,
  )
  await assert.rejects(
    () => solver.solve(shellModel({ E: 3.0e10, nu: 0.2, thickness: Number.NaN })),
    /壳厚 thickness=NaN 非法/,
  )
})

test('求解：shell4 的 ν 越界 / 非有限时显式失败（D 与 G 都要为正）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  for (const nu of [1, -1, Number.NaN, '0.2'] as const) {
    await assert.rejects(
      () => solver.solve(shellModel({ E: 3.0e10, nu, thickness: 0.2 })),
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
    loadCases: [
      { name: '面荷载', elementLoads: [{ element: 1, components: [0, 0, -5000] }] },
    ],
  }
  await solver.solve(withLoad)
  assert.equal(
    models[0]!.shells[0]!.pressure,
    -5000,
    'IR 的局部 z 分量就是壳的法向压力，必须原样传给内核（负 = 沿 −n 压）',
  )
})

test('求解：没有单元荷载时 shell4 的 pressure 是 undefined（内核保持 None）', async () => {
  const { module, models } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  await solver.solve(shellModel())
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
    loadCases: [
      {
        name: '面荷载',
        elementLoads: [
          { element: 1, components: [0, 0, -5000] },
          { element: 1, components: [0, 0, 2000] },
        ],
      },
    ],
  }
  await solver.solve(withLoad)
  assert.equal(models[0]!.shells[0]!.pressure, -3000, '-5000 + 2000 = -3000')
})

test('求解：shell4 的面内分量（下标 0/1）由 IR 校验显式拒绝', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })
  for (const index of [0, 1] as const) {
    const components = [0, 0, 0]
    components[index] = 1000
    const withLoad: AnalysisModel = {
      ...shellModel(),
      loadCases: [{ name: '面内荷载', elementLoads: [{ element: 1, components }] }],
    }
    await assert.rejects(
      () => solver.solve(withLoad),
      /element-load-component-unsupported/,
      `下标 ${index} 是面内牵引，内核没有膜荷载入口`,
    )
  }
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
  resolve(HERE, '../../../../femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(HERE, '../../../../../femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), 'femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../femrs/crates/fem-wasm/pkg/femrs.js'),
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
    loadCases: [{ name: '均布压力', elementLoads }],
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
    const result = await solver.solve(simplySupportedPlate(options))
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
        kind: 'slab',
        sectionId: 1,
        materialId: 2,
        points: [corners[0], corners[2]],
        corners,
      })
      loads.push({ kind: 'surface', member: id, direction: 'global-Z', q: -q })
    }
  }
  return {
    name: '方板（文档层）',
    sections: [{ id: 1, name: `板 t=${thickness}`, shape: 'rect', params: { thickness } }],
    materials: [{ id: 2, name: '钢', kind: 'steel', E, nu }],
    members,
    patterns: [{ id: 10, name: '均布压力', kind: 'live', loads }],
    loadCases: [{ id: 20, name: '均布压力', patterns: [{ patternId: 10 }] }],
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
    const elementLoads = derived.model.loadCases?.[0]?.elementLoads ?? []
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
    const result = await solver.solve({ ...derived.model, restraints })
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
    const caseResult = (await solver.solve(model)).cases['均布压力']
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
    const caseResult = (await solver.solve(simplySupportedPlate(options))).cases['均布压力']
    assert.ok(caseResult !== undefined, '应有"均布压力"工况结果')
    const endForces = caseResult.localEndForces
    assert.ok(endForces !== undefined, '应有局部端力（壳的端力是全局节点分量，每结点 6 个）')

    // 壳的端力没有局部转角坐标：每个结点 6 个**全局**分量，故第 2 个分量（z 平动）
    // 就是竖向节点力。f_int = K·u − f_equiv，所有单元求和后支撑处正好等于反力，
    // 因此 Σ 端力_z = ΣR_z = +q·A。若内核在 tangent 里漏扣 pressure 的 f_equiv，
    // 这个和会趋近 0——位移仍"看起来正常"，是典型静默错误。
    let total = 0
    for (let e = 0; e < endForces.elementIds.length; e += 1) {
      const start = endForces.offsets[e]!
      const end = endForces.offsets[e + 1]!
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

  return { dofs: 6, nodes, elements, restraints, loadCases: [{ name: '侧推', forces }] }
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
    const result = await solver.solve(shearWall(options))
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
    loadCases: [
      { name: '恒载', forces: [{ node: 2, dof: 2, value: -1000 }] },
      { name: '风载', forces: [{ node: 2, dof: 1, value: 500 }] },
    ],
    combinations: [{ name: '基本组合', factors: { 恒载: 1, 风载: 2 } }],
  }
}

test('端力：内核的三个数组原样搬进结果（values / offsets / elementIds）', async () => {
  const values = [0, 0, 1000, 0, -6000, 0, 0, 0, -1000, 0, 0, 0]
  const { module } = makeFakeModule({ endForces: () => singleElementEndForces(values) })
  const solver = new FemrsSolver({ load: () => module as never })

  const result = await solver.solve(beamAlongX())
  const endForces = result.cases['恒载']!.localEndForces

  assert.ok(endForces !== undefined, '内核给了端力，结果里就该有')
  assert.deepEqual(Array.from(endForces.elementIds), [1], '单元 id 必须与切段对应')
  assert.deepEqual(Array.from(endForces.offsets), [0, 12], 'CSR 偏移应原样透传')
  assert.deepEqual(Array.from(endForces.values), values, '端力分量不应被改写或排序')
})

test('端力：旧内核没有端力字段时结果里没有端力（不崩、也不补 0）', async () => {
  const { module } = makeFakeModule()
  const solver = new FemrsSolver({ load: () => module as never })

  const result = await solver.solve(beamAlongX())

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

  await assert.rejects(() => solver.solve(beamAlongX()), /端力字段不完整/)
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
    () => new FemrsSolver({ load: () => badOffsets.module as never }).solve(beamAlongX()),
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
    () => new FemrsSolver({ load: () => badEnd.module as never }).solve(beamAlongX()),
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

  const result = await solver.solve(twoCaseModel())
  const combined = result.cases['基本组合']!.localEndForces

  assert.ok(combined !== undefined, '两个来源都有端力时组合就该有端力')
  assert.deepEqual(Array.from(combined.elementIds), [1])
  assert.deepEqual(Array.from(combined.offsets), [0, 12])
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

  const result = await solver.solve(twoCaseModel())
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
  const { module } = makeFakeModule({
    endForces: (caseIndex) =>
      caseIndex === 0
        ? singleElementEndForces([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
        : { ...singleElementEndForces([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), elementIds: new Uint32Array([2]) },
  })
  const solver = new FemrsSolver({ load: () => module as never })

  await assert.rejects(() => solver.solve(twoCaseModel()), /端力布局不一致/)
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

/** 在梁夹具上补质量密度（模态必需），并切换分析类型。 */
function modalModel(overrides: Partial<AnalysisModel> = {}): AnalysisModel {
  const base = beamAlongX()
  return {
    ...base,
    analysisType: 'modal',
    analysisOptions: { numModes: 3 },
    elements: base.elements.map((element) => ({
      ...element,
      props: { ...element.props, density: 7850, material: '钢' },
    })),
    ...overrides,
  }
}

/** 在柱夹具上切换为屈曲分析。 */
function bucklingModel(overrides: Partial<AnalysisModel> = {}): AnalysisModel {
  return {
    ...columnAlongZ(),
    analysisType: 'buckling',
    analysisOptions: { numModes: 2 },
    ...overrides,
  }
}

test('求解：modal 分派到 solveModal，cases 为空，频率/特征值/振型/收敛如实映射', async () => {
  const { module, models } = makeFakeModule({ modal: fakeModalResult() })
  const solver = new FemrsSolver({ load: () => module as never })

  const result = await solver.solve(modalModel())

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
    () => solver.solve(model),
    (error: unknown) =>
      /模态分析需要质量/.test(String(error)) &&
      /钢/.test(String(error)) &&
      /density/.test(String(error)),
  )
})

test('求解：modal 传 caseName 显式失败（不静默忽略一个无意义的参数）', async () => {
  const { module } = makeFakeModule({ modal: fakeModalResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  await assert.rejects(
    () => solver.solve(modalModel(), { caseName: '恒载' }),
    /不使用荷载工况/,
  )
})

test('求解：modal 缺省模态数为 10', async () => {
  const { module, models } = makeFakeModule({ modal: fakeModalResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = modalModel()
  const model: AnalysisModel = { ...base, analysisOptions: undefined }

  await solver.solve(model)
  assert.deepEqual(models[0]!.modalCalls, [10])
})

test('求解：buckling 单工况作为参考荷载，因子/模态如实映射', async () => {
  const { module, models } = makeFakeModule({ buckling: fakeBucklingResult() })
  const solver = new FemrsSolver({ load: () => module as never })

  const result = await solver.solve(bucklingModel())

  assert.deepEqual(Object.keys(result.cases), [], '屈曲不按工况叠加，cases 必须为空')
  assert.equal(result.modal, undefined)
  assert.ok(result.buckling)
  assert.deepEqual([...result.buckling.factors], [2.5, 7.25])
  assert.equal(result.buckling.modes.length, 2)
  // 参考工况的结点力必须被施加：屈曲的 K_g 来自这份荷载的内力状态。
  assert.deepEqual(models[0]!.loads, [{ node: 2, comp: 0, value: 100 }])
  assert.deepEqual(models[0]!.bucklingCalls, [2])
})

test('求解：buckling 多工况且未指定参考工况时显式失败并列出工况', async () => {
  const { module } = makeFakeModule({ buckling: fakeBucklingResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = bucklingModel()
  const model: AnalysisModel = {
    ...base,
    loadCases: [
      ...(base.loadCases ?? []),
      { name: '风载', forces: [{ node: 2, dof: 1, value: 50 }] },
    ],
  }

  await assert.rejects(
    () => solver.solve(model),
    (error: unknown) =>
      /唯一的参考荷载工况/.test(String(error)) &&
      /恒载/.test(String(error)) &&
      /风载/.test(String(error)),
  )
})

test('求解：buckling 用 caseName 指定参考工况，只施加该工况的荷载', async () => {
  const { module, models } = makeFakeModule({ buckling: fakeBucklingResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = bucklingModel()

  await solver.solve(
    {
      ...base,
      loadCases: [
        ...(base.loadCases ?? []),
        { name: '风载', forces: [{ node: 2, dof: 1, value: 50 }] },
      ],
    },
    { caseName: '风载' },
  )

  assert.deepEqual(models[0]!.loads, [{ node: 2, comp: 1, value: 50 }])
})

test('求解：buckling 的参考工况带 gravity 时显式失败（内核不施加重力）', async () => {
  const { module } = makeFakeModule({ buckling: fakeBucklingResult() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = bucklingModel()

  await assert.rejects(
    () =>
      solver.solve({
        ...base,
        loadCases: [{ name: '恒载', gravity: 1, forces: [{ node: 2, dof: 2, value: -1000 }] }],
      }),
    /不施加重力/,
  )
})

test('求解：supportedAnalysisTypes 声明 linear / modal / buckling / time-history', () => {
  const solver = new FemrsSolver({ load: () => Promise.reject(new Error('不加载')) })
  assert.deepEqual(
    [...solver.supportedAnalysisTypes!],
    ['linear', 'modal', 'buckling', 'time-history'],
  )
})

/* ────────────────────────── 时程分析（T-timehistory） ────────────────────────── */

/** 时程夹具：梁 + 质量密度 + 三条时间序列荷载（const / linear / trig）。 */
function timeHistoryModel(overrides: Partial<AnalysisModel> = {}): AnalysisModel {
  const base = beamAlongX()
  return {
    ...base,
    analysisType: 'time-history',
    analysisOptions: {
      timeHistory: { dt: 0.01, steps: 2, rayleighMass: 0.5, rayleighStiffness: 0.001 },
    },
    elements: base.elements.map((element) => ({
      ...element,
      props: { ...element.props, density: 7850, material: '钢' },
    })),
    loadCases: [
      {
        name: '地震',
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

  const result = await solver.solve(timeHistoryModel())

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
  const timeHistory = (await solver.solve(timeHistoryModel())).timeHistory!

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
    () => solver.solve(noDensity),
    /时程分析需要质量/,
  )
})

test('求解：多个工况带 timeSeries → 显式失败（一次只跑一条工况）', async () => {
  const { module, models } = makeFakeModule({ transient: fakeTransient() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = timeHistoryModel()

  await assert.rejects(
    () =>
      solver.solve({
        ...base,
        loadCases: [
          { name: '地震 A', timeSeries: [{ node: 2, dof: 2, kind: 'const', a: -1000 }] },
          { name: '地震 B', timeSeries: [{ node: 2, dof: 2, kind: 'const', a: -2000 }] },
        ],
      }),
    /一次只跑一条工况/,
  )
  assert.equal(models.length, 0, '工况选择必须在建模型/调用内核之前失败')
})

test('求解：没有带 timeSeries 的工况 → 显式失败（不跑成自由振动）', async () => {
  const { module } = makeFakeModule({ transient: fakeTransient() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = timeHistoryModel()

  await assert.rejects(
    () =>
      solver.solve({
        ...base,
        loadCases: [{ name: '恒载', forces: [{ node: 2, dof: 2, value: -1000 }] }],
      }),
    /一个都没有/,
  )
})

test('求解：caseName 指定时程工况，多工况不再冲突且只用该工况的 timeSeries', async () => {
  const { module, models } = makeFakeModule({ transient: fakeTransient() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = timeHistoryModel()

  const result = await solver.solve(
    {
      ...base,
      loadCases: [
        { name: '地震 A', timeSeries: [{ node: 2, dof: 2, kind: 'const', a: -1000 }] },
        { name: '地震 B', timeSeries: [{ node: 2, dof: 2, kind: 'trig', a: -2000, b: 0.4 }] },
      ],
    },
    { caseName: '地震 B' },
  )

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
    loadCases: [
      {
        name: '地震',
        forces: [{ node: 2, dof: 2, value: -9999 }],
        timeSeries: [{ node: 2, dof: 2, kind: 'const', a: -1000 }],
      },
    ],
  })

  assert.deepEqual(models[0]!.loads, [], '静态 forces 不得进入瞬态分析')
})

test('求解：time-history 缺积分参数 / gravity ≠ 0 都由 IR 校验在求解前拦下', async () => {
  const { module } = makeFakeModule({ transient: fakeTransient() })
  const solver = new FemrsSolver({ load: () => module as never })
  const base = timeHistoryModel()

  await assert.rejects(
    () => solver.solve({ ...base, analysisOptions: undefined }),
    /analysis-options-time-history-missing/,
  )
  await assert.rejects(
    () =>
      solver.solve({
        ...base,
        analysisOptions: { timeHistory: { dt: 0, steps: 2 } },
      }),
    /analysis-options-time-history-dt-invalid/,
  )
  await assert.rejects(
    () =>
      solver.solve({
        ...base,
        loadCases: [
          {
            name: '地震',
            gravity: 1,
            timeSeries: [{ node: 2, dof: 2, kind: 'const', a: -1000 }],
          },
        ],
      }),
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
    () => new FemrsSolver({ load: () => first.module as never }).solve(timeHistoryModel()),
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
          analysisOptions: { timeHistory: { dt: 0.01, steps: 1 } },
        }),
      ),
    /不是有限数/,
  )
})
